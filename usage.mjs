import os from 'node:os';
import path from 'node:path';
import {currentSession, observations} from './bin/history.mjs';
import {captureUsage} from './bin/capture-output.mjs';
import {baselineFile} from './bin/subagent-baseline.mjs';

const count = n => Number.isSafeInteger(n) && n >= 0;

// Native subagent runs recorded by the opt-in SubagentStop hook: Claude usage, reported for comparison only.
function summarizeSubagents(runs) {
  const total = {runs:0, modelCalls:0, inputTokens:0, cacheReadTokens:0, outputTokens:0, byType:[]};
  const types = new Map();
  for (const r of runs) {
    const t = r.tokens ?? {};
    const n = v => count(v) ? v : 0;
    const input = n(t.input) + n(t.cacheWrite) + n(t.cacheRead);
    const type = typeof r.agentType === 'string' ? r.agentType : 'unknown';
    if (!types.has(type)) types.set(type, {agentType:type, runs:0, modelCalls:0, inputTokens:0, cacheReadTokens:0, outputTokens:0});
    for (const row of [total, types.get(type)]) {
      row.runs++;
      row.modelCalls += n(r.modelCalls);
      row.inputTokens += input;
      row.cacheReadTokens += n(t.cacheRead);
      row.outputTokens += n(t.output);
    }
  }
  total.byType = [...types.values()].sort((a,b)=>b.runs-a.runs || a.agentType.localeCompare(b.agentType));
  return total;
}

function summarize(events, captures, price, subagents = []) {
  const turns = new Map(), models = new Map();
  const measured = {delegations:0, completed:0, failed:0, cancelled:0, unknownOutcome:0,
    attempts:0, workerInputTokens:0, workerOutputTokens:0, attemptsWithIncompleteUsage:0,
    openCodeReportedCostUsd:null, openCodeAttemptsWithoutCost:0, captures:captures.length, captureOriginalBytes:0,
    captureReplacementBytes:0, captureBytesRemoved:0, models:[]};
  const setup = new Set();
  for (const e of events) {
    if (!e.delegationId || (e.kind && !['route_cancelled','route_start','turn_failed'].includes(e.kind))) continue;
    // Workspace challenges and connect probes verify setup; they are not work the user delegated.
    if (e.purpose === 'setup') { setup.add(JSON.stringify([e.delegationId,e.turn ?? 1])); continue; }
    const key = JSON.stringify([e.delegationId,e.turn ?? 1]);
    if (!turns.has(key)) turns.set(key,'unknownOutcome');
    if (e.kind === 'turn_failed') { turns.set(key,'failed'); continue; }
    if (e.kind === 'route_start') continue;
    if (e.kind === 'route_cancelled') turns.set(key,'cancelled');
    else if (!e.error && !e.reason) turns.set(key,'completed');
    const provider = e.platform ?? 'unknown', model = e.model ?? 'unknown';
    const modelKey = JSON.stringify([provider,model]);
    if (!models.has(modelKey)) models.set(modelKey,{provider,model,attempts:0,
      workerInputTokens:0,workerOutputTokens:0,attemptsWithIncompleteUsage:0});
    // Older receipts could mark a failed HTTP round complete after recording only earlier responses.
    const incomplete = e.usageComplete !== true || !count(e.inputTokens) || !count(e.outputTokens) ||
      (count(e.httpAttempts) && count(e.requests) && e.httpAttempts > e.requests);
    for (const row of [measured,models.get(modelKey)]) {
      row.attempts++;
      if (count(e.inputTokens)) row.workerInputTokens += e.inputTokens;
      if (count(e.outputTokens)) row.workerOutputTokens += e.outputTokens;
      if (incomplete) row.attemptsWithIncompleteUsage++;
    }
    if (provider === 'opencode') {
      if (Number.isFinite(e.openCodeReportedCost) && e.openCodeReportedCost >= 0)
        measured.openCodeReportedCostUsd = (measured.openCodeReportedCostUsd ?? 0) + e.openCodeReportedCost;
      else measured.openCodeAttemptsWithoutCost++;
    }
  }
  measured.delegations = turns.size;
  measured.setupChecks = setup.size;
  for (const outcome of turns.values()) measured[outcome]++;
  measured.models = [...models.values()].sort((a,b)=>b.attempts-a.attempts || a.model.localeCompare(b.model));
  for (const c of captures) {
    measured.captureOriginalBytes += c.originalBytes;
    measured.captureReplacementBytes += c.replacementBytes;
  }
  measured.captureBytesRemoved = measured.captureOriginalBytes - measured.captureReplacementBytes;
  const tokens = Math.round(measured.captureBytesRemoved / 4);
  measured.nativeSubagents = summarizeSubagents(subagents);
  return {measured, estimated:{parentInputTokensEquivalent:tokens,
    parentInputCostEquivalentUsd:price === null ? null : tokens * price / 1e6}};
}

export async function usageSummary({workspace=process.env.SIDEKICK_ROOT || process.cwd(),memory=process.env.SIDEKICK_MEMORY || path.join(os.homedir(),'.free-sidekick','observations.ndjson'),
  sessionId=currentSession(),since='7d',now=Date.now()}={}) {
  const midnight = new Date(now);
  midnight.setHours(0,0,0,0);
  const starts = {session:0,today:+midnight,'7d':now-7*86400000,'30d':now-30*86400000,all:0};
  if (!Object.hasOwn(starts,since)) throw Error('Expected session, today, 7d, 30d, or all');
  const [events,captures,subagents] = await Promise.all([observations(memory,{strict:true}),captureUsage(workspace),
    observations(baselineFile(memory)).then(rows => rows.filter(r => r.kind === 'native_subagent'))]);
  const rate = process.env.MINIONS_PARENT_INPUT_USD_PER_MILLION?.trim();
  const price = rate && Number.isFinite(Number(rate)) && Number(rate)>=0 ? Number(rate) : null;
  const periods = {};
  for (const [period,start] of Object.entries(starts)) {
    const include = e => Date.parse(e.time)>=start && Date.parse(e.time)<=now && (period!=='session' || e.sessionId===sessionId);
    periods[period] = period==='session' && !sessionId ? null : summarize(events.filter(include),captures.filter(include),price,subagents.filter(include));
  }
  return {schemaVersion:1,defaultPeriod:since,periods};
}

export function formatUsage(report) {
  const period = report.periods[report.defaultPeriod];
  if (!period) return 'Minions usage · session attribution unavailable';
  const {measured:m,estimated:e} = period;
  const n = m.nativeSubagents;
  if (!m.delegations && !m.captures && !n?.runs) return `Minions usage · ${report.defaultPeriod} · no recorded activity`;
  const lines = [`Minions usage · ${report.defaultPeriod}`,
    `${m.delegations} delegation turns · ${m.attempts} attempts · ${m.completed} completed · ${m.failed} failed · ${m.cancelled} cancelled · ${m.unknownOutcome} without a recorded outcome` +
      (m.setupChecks ? ` · ${m.setupChecks} setup checks not counted` : ''),
    `Worker tokens reported: ${m.workerInputTokens} input / ${m.workerOutputTokens} output (${m.attemptsWithIncompleteUsage} attempts with incomplete usage)`,
    `OpenCode reported cost subtotal (USD): ${m.openCodeReportedCostUsd ?? 'unknown'} (${m.openCodeAttemptsWithoutCost} attempts without a cost report)`,
    `Capture payload bytes removed: ${m.captureBytesRemoved} across ${m.captures} measured captures`];
  for (const model of m.models.slice(0,5)) lines.push(`${model.provider}/${model.model} · ${model.attempts} attempts · ${model.workerInputTokens} in / ${model.workerOutputTokens} out`);
  if (n?.runs) lines.push(`Native subagents (Claude usage, for comparison): ${n.runs} runs · ${n.modelCalls} model calls · ${n.inputTokens} input tokens (${n.cacheReadTokens} cache reads) / ${n.outputTokens} output` +
    ' · ' + n.byType.slice(0,4).map(t => `${t.agentType} ${t.runs}`).join(', '));
  lines.push(`Estimated parent input equivalent: ${e.parentInputTokensEquivalent} tokens`);
  if (e.parentInputCostEquivalentUsd !== null) lines.push(`Estimated input cost equivalent: USD ${e.parentInputCostEquivalentUsd}`);
  return lines.join('\n');
}

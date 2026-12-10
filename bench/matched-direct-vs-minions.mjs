#!/usr/bin/env node
// Matched direct versus Minions comparison on the fixed request trace, with one Claude Code host model.
//
//   node bench/matched-direct-vs-minions.mjs run    --out DIR [--sizes small,large,late] [--repeats 6]
//   node bench/matched-direct-vs-minions.mjs report --out DIR [--receipts FILE]
//
// Every run starts a fresh headless Claude Code session in a new temporary workspace holding only a copy of the
// fixture. Arms (the prompts differ only in how the investigation is requested):
//   direct    no Minions in the workspace; the task prompt only.
//   neutral   Minions installed with the project installer (skill, instructions, MCP); the same task prompt.
//   explicit  Minions installed; the prompt also asks for the free-sidekick delegate tool and a citation check.
// The same host model, tool allow-list, strict citation scorer (bench/request-trace-score.mjs) and token accounting
// (scripts/Summarize-Benchmark.mjs) apply to every run. Arm order rotates across repeats. Transcripts stay in --out;
// the compact receipts written by `report` hold no prompts, paths or file content beyond the fixed task.
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {isDeepStrictEqual, parseArgs} from 'node:util';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {fixtureNames, lineOffset, paddedTrace} from './fixtures/padded-trace.mjs';
import {prompt as scorerPrompt, score} from './request-trace-score.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODEL = 'claude-sonnet-5-5';
const ARMS = ['direct', 'neutral', 'explicit'];
const TIMEOUT_MS = 10 * 60 * 1000;

const direct = scorerPrompt + ' Reply with only that JSON object and no other text.';
const explicit = scorerPrompt +
  ' Use the free-sidekick delegate tool for the investigation (pass request-trace.txt in files) and check the line numbers it cites yourself. Reply with only the JSON object and no other text.';
export const prompts = {direct, neutral: direct, explicit};

const localTools = ['Read', 'Grep', 'Glob', 'Bash(cat:*)', 'Bash(grep:*)', 'Bash(head:*)', 'Bash(tail:*)', 'Bash(wc:*)',
  'Bash(sed:*)', 'Bash(awk:*)', 'Bash(ls:*)', 'Bash(sort:*)', 'PowerShell(Get-Content:*)', 'PowerShell(Select-String:*)',
  'PowerShell(Get-ChildItem:*)'];
const minionsTools = ['mcp__free-sidekick__delegate', 'mcp__free-sidekick__wait_many', 'mcp__free-sidekick__follow_up',
  'mcp__free-sidekick__review_answer'];
const allowed = arm => arm === 'direct' ? localTools : [...localTools, ...minionsTools];

function option(args, name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

// Rotate the arm order by repeat so every arm holds every position once per three repeats.
export const order = repeat => ARMS.map((_, i) => ARMS[(i + repeat) % ARMS.length]);

function runClaude(cwd, prompt, tools, transcript) {
  return new Promise(resolve => {
    const child = spawn('claude', ['-p', prompt, '--model', MODEL, '--output-format', 'stream-json', '--verbose',
      '--allowedTools', ...tools], {cwd, stdio: ['ignore', 'pipe', 'pipe']});
    const file = createWriteStream(transcript);
    child.stdout.pipe(file);
    child.stderr.resume();
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
    child.on('close', code => { clearTimeout(timer); file.end(() => resolve(code)); });
    child.on('error', () => { clearTimeout(timer); file.end(() => resolve(-1)); });
  });
}

async function run(args) {
  if (!option(args, '--out')) throw Error('Pass --out DIR for the transcripts');
  const out = path.resolve(option(args, '--out'));
  const wanted = option(args, '--sizes', fixtureNames.join(',')).split(',');
  const repeats = Number(option(args, '--repeats', '3'));
  mkdirSync(out, {recursive: true});
  const manifest = [];
  for (const size of wanted) for (let repeat = 0; repeat < repeats; repeat++) {
    for (const [position, arm] of order(repeat).entries()) {
      const name = `${size}-${arm}-r${repeat + 1}`;
      const transcript = path.join(out, name + '.jsonl');
      manifest.push({name, size, arm, repeat: repeat + 1, position: position + 1});
      if (existsSync(transcript) && readFileSync(transcript, 'utf8').includes('"type":"result"')) continue;
      const workspace = mkdtempSync(path.join(tmpdir(), 'minions-matched-'));
      try {
        writeFileSync(path.join(workspace, 'request-trace.txt'), paddedTrace(size));
        if (arm !== 'direct') {
          const install = spawnSync(process.execPath, [path.join(root, 'bin', 'free-sidekick.mjs'), 'install',
            '--workspace', workspace, '--host', 'claude', '--scope', 'project', '--fallback', 'FreeOnly'], {encoding: 'utf8'});
          if (install.status !== 0) throw Error('install failed: ' + install.stderr);
        }
        const started = Date.now();
        const code = await runClaude(workspace, prompts[arm], allowed(arm), transcript);
        console.log(`${name}: exit ${code} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
      } finally {
        rmSync(workspace, {recursive: true, force: true});
      }
    }
  }
  // Merge with earlier invocations so a later run of another fixture keeps the whole matrix in one manifest.
  const file = path.join(out, 'manifest.json');
  const earlier = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  const merged = [...earlier.filter(entry => !manifest.some(next => next.name === entry.name)), ...manifest];
  writeFileSync(file, JSON.stringify(merged, null, 2));
}

const sum = list => list.reduce((a, b) => a + b, 0);
const median = list => { const s = [...list].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// The shared scorer knows lines 7-9 of the original trace; a fixture that moves the trace shifts cited lines back.
export function scoreAt(answer, size) {
  const offset = lineOffset[size] ?? 0;
  if (!offset || !Array.isArray(answer?.lines)) return score(answer);
  return score({...answer, lines: answer.lines.map(line => Number.isInteger(line) ? line - offset : line)});
}

function lenient(text) {
  const match = /\{[^{}]*\}/.exec(text ?? '');
  try { return match ? JSON.parse(match[0]) : undefined; } catch { return undefined; }
}

export function gradeReply(rawAnswer, size) {
  let strictAnswer;
  try { strictAnswer = JSON.parse(rawAnswer); } catch { /* malformed JSON fails the strict check */ }
  const extracted = lenient(rawAnswer);
  return {strict: scoreAt(strictAnswer, size), lenient: scoreAt(extracted, size), answer: extracted ?? null};
}

// Compact receipts omit per-attempt tokens, so worker usage is joined from the local routing history by delegation ID.
const history = process.env.SIDEKICK_MEMORY || path.join(homedir(), '.free-sidekick', 'observations.ndjson');

function summarize(file, size) {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'Summarize-Benchmark.mjs'),
    ...(existsSync(history) ? ['--worker-history', history] : []), file], {encoding: 'utf8', maxBuffer: 64 << 20});
  const events = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const end = events.findLast(event => event.type === 'result');
  const init = events.find(event => event.type === 'system' && event.subtype === 'init');
  const hostVersion = typeof init?.claude_code_version === 'string' && init.claude_code_version.trim()
    ? init.claude_code_version : null;
  if (result.status !== 0 || !end) return {incomplete: true, reason: (result.stderr || 'no result event').split('\n')[0].slice(0, 160)};
  const [report] = JSON.parse(result.stdout);
  if (report.results.length !== 1) return {
    incomplete: true, reason: 'Expected one host result for the matched task, found '+report.results.length
  };
  const [turn] = report.results;
  const usage = end.usage ?? {};
  const tokens = {input: usage.input_tokens ?? null, cacheCreation: usage.cache_creation_input_tokens ?? null,
    cacheRead: usage.cache_read_input_tokens ?? null, output: usage.output_tokens ?? null};
  tokens.total = hostTokenSum(tokens) ?? null;
  const tools = {};
  for (const call of turn.calls) if (!call.insideChild) tools[call.tool] = (tools[call.tool] ?? 0) + 1;
  const workerCalls = turn.calls.filter(call => /^mcp__free-sidekick__(delegate|spawn|follow_up)$/.test(call.tool));
  const receipts = turn.calls.flatMap(call => call.workerReceipts ?? []);
  const served = [...new Set(receipts.filter(r => r.served).map(r => `${r.served.provider}/${r.served.model}`))];
  return {
    hostVersion, status: turn.status, tokens, turns: end.num_turns ?? null, durationMs: turn.durationMs, cliCostUsd: end.total_cost_usd ?? null,
    rawAnswer: turn.answer, ...gradeReply(turn.answer, size),
    parentToolResultBytes: turn.parentToolTraffic.resultTextBytes, parentToolTrafficBytes: turn.parentToolTraffic.totalBytes,
    parentMaxToolResultBytes: turn.parentToolTraffic.maxResultTextBytes,
    trafficComplete: turn.parentToolTraffic.complete, tools,
    ...(turn.parentToolTraffic.incompleteReasons && {trafficIncompleteReasons: turn.parentToolTraffic.incompleteReasons}),
    workerCalls: workerCalls.length, worker: {inputTokens: report.workerUsage.reportedInputTokens, outputTokens: report.workerUsage.reportedOutputTokens,
      turns: report.workerUsage.observedTurns, incompleteUsageTurns: report.workerUsage.turnsWithIncompleteUsage, unmatchedCalls: report.workerUsage.unmatchedCalls, served},
    permissionDenials: (end.permission_denials ?? []).length
  };
}

function reportedWorkerTokens(run) {
  const worker = run.worker;
  const counts = [worker?.inputTokens, worker?.outputTokens, worker?.turns, run.workerCalls];
  if (!counts.every(value => Number.isSafeInteger(value) && value >= 0) ||
      worker.incompleteUsageTurns !== 0 || worker.turns !== run.workerCalls ||
      (worker.unmatchedCalls !== undefined && worker.unmatchedCalls !== 0)) return undefined;
  const total = worker.inputTokens + worker.outputTokens;
  if (worker.turns === 0 && total > 0) return undefined;
  return Number.isSafeInteger(total) ? total : undefined;
}

function hostTokenSum(tokens) {
  const counts = [tokens?.input, tokens?.cacheCreation, tokens?.cacheRead, tokens?.output];
  if (!counts.every(value => Number.isSafeInteger(value) && value >= 0)) return undefined;
  const total = sum(counts);
  return Number.isSafeInteger(total) ? total : undefined;
}

function reportedHostTokens(run) {
  const total = hostTokenSum(run.tokens);
  return total === run.tokens?.total ? total : undefined;
}

function combinedReportedTokens(run) {
  const host = reportedHostTokens(run);
  const worker = reportedWorkerTokens(run);
  if (host === undefined || worker === undefined) return undefined;
  const total = host + worker;
  return Number.isSafeInteger(total) ? total : undefined;
}

export function strictPairOutcomes(runs, size, arm, expectedRepeats) {
  if (expectedRepeats !== undefined && (!Number.isSafeInteger(expectedRepeats) || expectedRepeats < 1))
    throw Error('Expected a positive repeat count');
  const repeats = new Map();
  for (const run of runs) {
    if (run.size !== size) continue;
    if (Object.hasOwn(run, 'rawAnswer')) {
      if (run.rawAnswer !== null && typeof run.rawAnswer !== 'string')
        throw Error('Expected saved answer text for '+JSON.stringify([size,run.arm,run.repeat]));
      const graded = gradeReply(run.rawAnswer, size);
      for (const field of ['strict','lenient','answer']) {
        if (!isDeepStrictEqual(graded[field],run[field]))
          throw Error('Saved '+field+' differs from replay for '+JSON.stringify([size,run.arm,run.repeat]));
      }
    } else if (Object.hasOwn(run,'answer') && Object.hasOwn(run,'lenient') &&
               !isDeepStrictEqual(scoreAt(run.answer,size),run.lenient)) {
      throw Error('Saved lenient grade differs from decoded answer for '+JSON.stringify([size,run.arm,run.repeat]));
    }
    if (expectedRepeats !== undefined && (!Number.isSafeInteger(run.repeat) || run.repeat < 1 || run.repeat > expectedRepeats))
      throw Error('Repeat outside planned range for '+size+': '+run.repeat);
    const pair = repeats.get(run.repeat) ?? new Map();
    if (pair.has(run.arm)) throw Error('Duplicate run: ' + JSON.stringify([size, run.arm, run.repeat]));
    pair.set(run.arm, run);
    repeats.set(run.repeat, pair);
  }
  const pairs = [];
  const counts = {explicitOnly: 0, baselineOnly: 0, bothFailed: 0, unscored: (expectedRepeats ?? repeats.size) - repeats.size};
  for (const pair of repeats.values()) {
    const explicitRun = pair.get('explicit');
    const baselineRun = pair.get(arm);
    const worker = explicitRun?.strict?.passed;
    const baseline = baselineRun?.strict?.passed;
    if (typeof worker !== 'boolean' || typeof baseline !== 'boolean') counts.unscored++;
    else if (worker && baseline) pairs.push([explicitRun, baselineRun]);
    else if (worker) counts.explicitOnly++;
    else if (baseline) counts.baselineOnly++;
    else counts.bothFailed++;
  }
  return {pairs, counts};
}

function fixtureIdentity(size) {
  const text = paddedTrace(size);
  return {lines: text.trimEnd().split('\n').length, evidenceLines: [7,8,9].map(n => n + lineOffset[size]),
    bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex')};
}

function tokenDelta(baselineTokens, delegatedTokens) {
  const savedTokens = baselineTokens === null || delegatedTokens === null ? null : baselineTokens - delegatedTokens;
  return {baselineTokens, delegatedTokens, savedTokens,
    savedPercent:savedTokens !== null && baselineTokens > 0 ? 100 * savedTokens / baselineTokens : null};
}

function pairTokenDelta(delegated, baseline) {
  return tokenDelta(combinedReportedTokens(baseline) ?? null, combinedReportedTokens(delegated) ?? null);
}

function pooledTokenDelta(entries) {
  if (!entries.length || entries.some(entry => entry.savedTokens === null)) return null;
  const baseline = sum(entries.map(entry => entry.baselineTokens));
  const delegated = sum(entries.map(entry => entry.delegatedTokens));
  return Number.isSafeInteger(baseline) && Number.isSafeInteger(delegated) ? tokenDelta(baseline, delegated) : null;
}

function measuredToolResultBytes(entries) {
  const pairs = entries.map(entry => entry.toolResultBytes).filter(pair => pair !== null);
  const total = side => {
    const bytes = sum(pairs.map(pair => pair[side]));
    return pairs.length && Number.isSafeInteger(bytes) ? bytes : null;
  };
  return {measured:pairs.length, missing:entries.length - pairs.length,
    fewer:pairs.filter(pair => pair.delegated < pair.baseline).length,
    equal:pairs.filter(pair => pair.delegated === pair.baseline).length,
    more:pairs.filter(pair => pair.delegated > pair.baseline).length,
    baselineBytes:total('baseline'), delegatedBytes:total('delegated')};
}

export function comparePairs(args) {
  const {values, tokens} = parseArgs({args, tokens:true, options:{
    receipts:{type:'string'}, 'expected-repeats':{type:'string'}, 'verify-fixtures':{type:'boolean'},
    'token-deltas':{type:'boolean'}, 'elapsed-deltas':{type:'boolean'}, 'tool-result-bytes':{type:'boolean'}, 'same-host-version':{type:'boolean'}
  }});
  const seen = new Set();
  for (const token of tokens) {
    if (seen.has(token.name)) throw Error('Repeated pair option: --'+token.name);
    seen.add(token.name);
  }
  const file = values.receipts;
  if (!file) throw Error('Pass --receipts FILE holding the scored runs');
  const {runs, fixtures} = JSON.parse(readFileSync(file, 'utf8'));
  const expected = values['expected-repeats'] === undefined ? undefined : Number(values['expected-repeats']);
  if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 1))
    throw Error('--expected-repeats requires a positive integer');
  if (values['verify-fixtures']) {
    for (const size of new Set([...fixtureNames,...runs.map(run => run.size)])) {
      const expected = fixtureIdentity(size);
      for (const [field,value] of Object.entries(expected)) {
        if (!isDeepStrictEqual(fixtures?.[size]?.[field],value))
          throw Error('Fixture '+size+' differs from the saved '+field);
      }
    }
  }
  const toolBytes = values['tool-result-bytes'];
  if (toolBytes && !values['token-deltas']) throw Error('--tool-result-bytes requires --token-deltas');
  const elapsed = values['elapsed-deltas'];
  if (elapsed && !values['token-deltas']) throw Error('--elapsed-deltas requires --token-deltas');
  const sameHost = values['same-host-version'];
  if (sameHost && !values['token-deltas']) throw Error('--same-host-version requires --token-deltas');
  const sizes = new Set(runs.map(run => run.size));
  if (expected !== undefined) for (const size of Object.keys(fixtures ?? {})) sizes.add(size);
  if (values['token-deltas']) {
    const comparisons = [];
    for (const size of sizes) {
      for (const arm of ['direct', 'neutral']) {
        const {pairs, counts} = strictPairOutcomes(runs, size, arm, expected);
        const excludedByHostVersion = [];
        const entries = [];
        for (const [delegated, baseline] of pairs) {
          if (sameHost) {
            const versions = [baseline.hostVersion, delegated.hostVersion].map(
              version => typeof version === 'string' && version.trim() ? version : null);
            if (versions.includes(null) || versions[0] !== versions[1]) {
              excludedByHostVersion.push({repeat:delegated.repeat, baselineVersion:versions[0], delegatedVersion:versions[1]});
              continue;
            }
          }
          const entry = {repeat:delegated.repeat, ...pairTokenDelta(delegated, baseline)};
          if (toolBytes) {
            const complete = [baseline, delegated].every(run => run.trafficComplete === true
              && Number.isSafeInteger(run.parentToolResultBytes) && run.parentToolResultBytes >= 0);
            entry.toolResultBytes = complete
              ? {baseline:baseline.parentToolResultBytes, delegated:delegated.parentToolResultBytes} : null;
          }
          if (elapsed) {
            const times = [delegated.durationMs,baseline.durationMs];
            entry.extraElapsedMs = times.every(ms => Number.isFinite(ms) && ms >= 0)
              ? delegated.durationMs - baseline.durationMs : null;
          }
          entries.push(entry);
        }
        entries.sort((a,b) => a.repeat - b.repeat);
        if (sameHost) excludedByHostVersion.sort((a,b) => a.repeat - b.repeat);
        comparisons.push({size, baseline:arm, bothPassed:pairs.length, ...counts,
          ...(sameHost && {excludedByHostVersion}), pooled:pooledTokenDelta(entries), entries});
      }
    }
    const baselineTotals = ['direct', 'neutral'].map(baseline => {
      const groups = comparisons.filter(group => group.baseline === baseline);
      const entries = groups.flatMap(group => group.entries);
      const measured = entries.filter(entry => entry.savedTokens !== null);
      const outcome = field => sum(groups.map(group => group[field]));
      return {baseline, bothPassed:outcome('bothPassed'), explicitOnly:outcome('explicitOnly'),
        baselineOnly:outcome('baselineOnly'), bothFailed:outcome('bothFailed'), unscored:outcome('unscored'),
        ...(toolBytes && {toolResultBytes:measuredToolResultBytes(entries)}),
        included:entries.length, measured:measured.length,
        fewerTokens:measured.filter(entry => entry.savedTokens > 0).length,
        equalTokens:measured.filter(entry => entry.savedTokens === 0).length,
        moreTokens:measured.filter(entry => entry.savedTokens < 0).length,
        pooled:pooledTokenDelta(entries)};
    });
    console.log(JSON.stringify({billingMeasured:false, comparisons, baselineTotals}, null, 2));
    return;
  }
  const byBaseline = {direct: [], neutral: []};
  console.log('| Fixture | Baseline | Both passed | Explicit only passed | Baseline only passed | Both failed | Missing or unscored | Fewer host tokens | Lower CLI estimate | Faster | Fewer fresh input tokens | Fewer cache-read tokens | Fewer reported host + worker tokens | Faster with fewer combined tokens |');
  console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const size of sizes) {
    for (const arm of ['direct', 'neutral']) {
      const {pairs, counts} = strictPairOutcomes(runs, size, arm, expected);
      for (const [delegated, baseline] of pairs) byBaseline[arm].push(pairTokenDelta(delegated, baseline));
      function wins(...metrics) {
        let measured = 0, better = 0;
        for (const pair of pairs) {
          const values = metrics.map(metric => pair.map(metric));
          if (!values.every(valuesForPair => valuesForPair.every(Number.isFinite))) continue;
          measured++;
          if (values.every(([worker, baseline]) => worker < baseline)) better++;
        }
        return better + '/' + measured;
      }
      console.log('| ' + [size, arm, pairs.length, counts.explicitOnly, counts.baselineOnly,
        counts.bothFailed, counts.unscored, wins(reportedHostTokens),
        wins(r => r.cliCostUsd), wins(r => r.durationMs),
        wins(({tokens}) => Number.isFinite(tokens?.input) && Number.isFinite(tokens?.cacheCreation)
          ? tokens.input + tokens.cacheCreation : undefined),
        wins(r => r.tokens?.cacheRead), wins(combinedReportedTokens),
        wins(r => r.durationMs, combinedReportedTokens)].join(' | ') + ' |');
    }
  }
  console.log('\nCombined reported host and worker tokens across pairs where both passed:');
  for (const [arm, entries] of Object.entries(byBaseline)) {
    const pooled = pooledTokenDelta(entries);
    if (!pooled) {
      console.log(arm + ': ' + (entries.length ? 'complete usage unavailable' : 'no qualifying pairs'));
      continue;
    }
    const format = n => n.toLocaleString('en-US');
    const percent = pooled.savedPercent;
    const change = percent === null ? 'percentage unavailable (zero baseline)'
      : percent === 0 ? 'equal totals'
      : Math.abs(percent).toFixed(1) + '% ' + (percent > 0 ? 'fewer' : 'more') + ' with delegation';
    console.log(arm + ' (' + entries.length + ' pairs): ' + format(pooled.delegatedTokens)
      + ' delegated vs ' + format(pooled.baselineTokens) + ' baseline, ' + change);
  }
}

function report(args) {
  if (!option(args, '--out')) throw Error('Pass --out DIR holding the transcripts');
  const out = path.resolve(option(args, '--out'));
  const manifest = JSON.parse(readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const trialIds = new Set();
  const transcriptPaths = new Set();
  for (const {name, size, arm, repeat} of manifest) {
    const id = JSON.stringify([size, arm, repeat]);
    if (trialIds.has(id)) throw Error('Duplicate run: ' + id);
    trialIds.add(id);
    const file = path.resolve(out, name + '.jsonl');
    if (transcriptPaths.has(file)) throw Error('Repeated transcript path: ' + name);
    transcriptPaths.add(file);
  }
  const runs = manifest.map(entry => ({...entry, ...summarize(path.join(out, entry.name + '.jsonl'), entry.size)}));
  const groups = new Map();
  for (const run of runs) {
    const key = `${run.size}/${run.arm}`;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  const rows = [];
  for (const [key, list] of groups) {
    const ok = list.filter(run => !run.incomplete);
    const stat = pick => {
      const values = ok.map(pick).filter(Number.isFinite);
      if (!values.length) return 'n/a';
      const coverage = values.length === ok.length ? '' : ` [${values.length}/${ok.length} reported]`;
      return `${median(values).toLocaleString('en-US')} (${Math.min(...values).toLocaleString('en-US')}–${Math.max(...values).toLocaleString('en-US')})${coverage}`;
    };
    rows.push(`| ${key.replace('/', ' · ')} | ${ok.length}/${list.length} | ${ok.filter(r => r.strict.passed).length} / ${ok.filter(r => r.lenient.passed).length} | ${stat(r => r.tokens.total)} | ${stat(r => r.tokens.output)} | ${stat(r => r.trafficComplete ? r.parentToolResultBytes : null)} | ${stat(r => r.turns)} | ${stat(r => Number.isFinite(r.durationMs) ? Math.round(r.durationMs / 100) / 10 : null)} | ${ok.filter(r => r.workerCalls > 0).length} | ${stat(reportedWorkerTokens)} |`);
  }
  console.log('| Size · arm | Runs finished | Strict / lenient pass | Host tokens, median (range) | Output | Tool-result bytes | Host turns | Seconds | Runs with a worker call | Worker tokens |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  console.log(rows.join('\n'));
  for (const [key, list] of groups) {
    const excluded = list.filter(run => !run.incomplete && run.trafficComplete === false);
    if (!excluded.length) continue;
    const counts = new Map();
    for (const run of excluded) {
      for (const reason of run.trafficIncompleteReasons ?? ['unspecified']) {
        counts.set(reason, (counts.get(reason) ?? 0) + 1);
      }
    }
    const details = [...counts.keys()].sort().map(reason => `${reason} (${counts.get(reason)})`);
    console.log(`Tool-result bytes unavailable for ${excluded.length} finished run(s) in ${key}: ${details.join(', ')}.`);
  }
  const receiptFile = option(args, '--receipts');
  if (receiptFile) {
    const versions = new Set(runs.map(run => run.hostVersion ?? null));
    const version = versions.size === 1 ? versions.values().next().value : null;
    const fixtures = Object.fromEntries(fixtureNames.map(size => [size, fixtureIdentity(size)]));
    const receipts = {
      description: 'Compact sanitized receipts for the matched direct-versus-Minions comparison. See BENCHMARK.md.',
      host: version, model: MODEL, scorer: 'bench/request-trace-score.mjs', fixtures, prompts,
      allowedTools: {direct: allowed('direct'), minions: allowed('neutral')}, runs: '@@RUNS@@'
    };
    // One run per line keeps the file compact and easy to diff.
    const lines = runs.map(({name, ...run}) => '  ' + JSON.stringify(run)).join(',\n');
    writeFileSync(receiptFile, JSON.stringify(receipts, null, 1).replace('"@@RUNS@@"', () => '[\n' + lines + '\n ]') + '\n');
    console.log('\nwrote ' + receiptFile);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'run') await run(args);
    else if (command === 'report') report(args);
    else if (command === 'pairs') comparePairs(args);
    else throw Error('Usage: run|report --out DIR or pairs --receipts FILE');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

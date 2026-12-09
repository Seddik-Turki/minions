import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {score} from './request-trace-score.mjs';

function summarizeArm(report) {
  const turns = report.results;
  if (!Array.isArray(turns) || !turns.length) throw Error('Expected a run with at least one turn');
  const host = turns[0].parentToolTraffic ? 'claude' : 'codex';
  const metric = host === 'claude' ? 'parentToolTraffic' : 'codexItemTraffic';
  const otherMetric = host === 'claude' ? 'codexItemTraffic' : 'parentToolTraffic';
  if (turns.some(turn => !turn[metric] || turn[otherMetric])) throw Error('Missing or mixed host traffic fields');
  const completed = turns.every(turn => turn.status === 'success');
  const sum = values => {
    if (!values.every(n => Number.isSafeInteger(n) && n >= 0)) return null;
    const total = values.reduce((a, b) => a + b, 0);
    return Number.isSafeInteger(total) ? total : null;
  };
  const completeTraffic = completed && turns.every(turn => turn[metric].complete === true);
  const hasPeaks = completeTraffic && turns.every(turn => {
    const {maxResultTextBytes, resultTextBytes} = turn[metric];
    return Number.isSafeInteger(maxResultTextBytes) && maxResultTextBytes >= 0 &&
      Number.isSafeInteger(resultTextBytes) && maxResultTextBytes <= resultTextBytes &&
      (maxResultTextBytes > 0 || resultTextBytes === 0);
  });
  let answer;
  try { answer = JSON.parse(turns.at(-1).answer); } catch { /* Unparseable answers fail scoring. */ }
  const tokens = field => completed ? sum(turns.map(turn => turn[field])) : null;
  const input = tokens('inputTokens'), output = tokens('outputTokens');
  const usage = report.workerUsage;
  let workerTokenBreakdown = null;
  if (completeTraffic && turns.every(turn => Array.isArray(turn.calls)) &&
      usage?.turnsWithIncompleteUsage === 0 && usage.unmatchedCalls === 0) {
    const calls = turns.flatMap(turn => turn.calls).filter(call =>
      /^mcp__free-sidekick__(delegate|spawn|wait|wait_many|follow_up|cancel)$/.test(call.tool));
    const receipts = calls.flatMap(call => call.workerReceipts ?? []);
    const hasId = id => typeof id === 'string' && id.trim().length > 0;
    const identified = receipts.every(r => r && (hasId(r.delegationId) || hasId(r.legacyCallId)));
    const distinctTurns = new Set(receipts.map(r => JSON.stringify([r?.delegationId,r?.turn,r?.legacyCallId])));
    if (identified && calls.every(call => Array.isArray(call.workerReceipts) && call.workerReceipts.length) && usage.observedTurns === distinctTurns.size &&
        (receipts.length || (usage.reportedInputTokens === 0 && usage.reportedOutputTokens === 0))) {
      const total = sum([usage.reportedInputTokens, usage.reportedOutputTokens]);
      if (total !== null) workerTokenBreakdown = {input:usage.reportedInputTokens, output:usage.reportedOutputTokens, total};
    }
  }
  const combinedReportedTokens = sum([input, output, workerTokenBreakdown?.total]);
  const cacheReadTokens = tokens('cacheReadTokens');
  const cacheCreationTokens = tokens('cacheCreationTokens');
  const hostCacheInclusiveTokens = host === 'claude'
    ? sum([input, output, cacheReadTokens, cacheCreationTokens]) : sum([input, output]);
  const combinedCacheInclusiveTokens = sum([hostCacheInclusiveTokens, workerTokenBreakdown?.total]);
  return {
    host, completed, quality: score(answer), workerTokenBreakdown,
    maxToolResultTextBytes: hasPeaks ? turns.reduce((peak, turn) => Math.max(peak, turn[metric].maxResultTextBytes), 0) : null,
    toolResultTextBytes: completeTraffic ? sum(turns.map(turn => turn[metric].resultTextBytes)) : null,
    toolTrafficBytes: completeTraffic ? sum(turns.map(turn => turn[metric].totalBytes)) : null,
    reportedInputTokens: input, reportedOutputTokens: output, combinedReportedTokens, hostCacheInclusiveTokens, combinedCacheInclusiveTokens,
    ...(host === 'codex' && {uncachedInputTokens: completed ? sum(turns.map(turn => {
      const {inputTokens, cacheReadTokens} = turn;
      return Number.isSafeInteger(inputTokens) && Number.isSafeInteger(cacheReadTokens) && cacheReadTokens >= 0
        ? inputTokens - cacheReadTokens : null;
    })) : null}),
    cacheReadTokens, cacheCreationTokens,
    workerCallObserved: turns.some(turn => turn.calls?.some(call =>
      /^mcp__free-sidekick__(delegate|spawn|follow_up)$/.test(call.tool))) ? true
      : completed && turns.every(turn => Array.isArray(turn.calls) && turn[metric].complete === true) ? false : null,
    workerUsage: report.workerUsage
  };
}

function difference(baseline, capture) {
  const delta = key => baseline[key] === null || capture[key] === null ? null : baseline[key] - capture[key];
  return {
    hostCacheInclusiveTokens: delta('hostCacheInclusiveTokens'),
    combinedReportedTokens: delta('combinedReportedTokens'),
    combinedCacheInclusiveTokens: delta('combinedCacheInclusiveTokens'),
    maxToolResultTextBytes: delta('maxToolResultTextBytes'),
    toolResultTextBytes: delta('toolResultTextBytes'), toolTrafficBytes: delta('toolTrafficBytes'),
    reportedInputTokens: delta('reportedInputTokens'), reportedOutputTokens: delta('reportedOutputTokens'),
    ...(baseline.host === 'codex' && {uncachedInputTokens: delta('uncachedInputTokens')}),
    cacheReadTokens: delta('cacheReadTokens'), cacheCreationTokens: delta('cacheCreationTokens')
  };
}

export function compareCapture(reports) {
  if (![2, 3].includes(reports.length)) throw Error('Supply two or three runs, baseline first');
  const arms = reports.map(summarizeArm);
  if (arms.some(arm => arm.host !== arms[0].host)) throw Error('Compare runs from the same host');
  const initialTexts = reports.map(report => report.initialUserTextSha256);
  const known = initialTexts.filter(hash => hash != null);
  if (known.some(hash => typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))) {
    throw Error('Invalid initial user text digest');
  }
  if (new Set(known).size > 1) throw Error('Initial user text differs between the supplied runs');
  const initialUserTextMatch = known.length === arms.length ? true : null;
  const passed = arms.every(arm => arm.completed && arm.quality.passed);
  if (arms.length === 2) {
    const [baseline, capture] = arms;
    return {baseline, capture, initialUserTextMatch, bothPassed: passed, baselineMinusCapture: difference(baseline, capture)};
  }
  const [ordinary, local, enabled] = arms;
  return {ordinary, local, enabled, initialUserTextMatch, allPassed: passed,
    ordinaryMinusLocal: difference(ordinary, local), localMinusEnabled: difference(local, enabled),
    ordinaryMinusEnabled: difference(ordinary, enabled)};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const reports = JSON.parse(readFileSync(process.argv[2] ?? 0, 'utf8').replace(/^\uFEFF/, ''));
    console.log(JSON.stringify(compareCapture(reports), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

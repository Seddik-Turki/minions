import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {score} from './request-trace-score.mjs';

function summarizeArm(report) {
  const turns = report.results;
  if (!Array.isArray(turns) || !turns.length) throw Error('Expected a run with at least one turn');
  const host = turns[0].parentToolTraffic ? 'claude' : 'codex';
  const metric = host === 'claude' ? 'parentToolTraffic' : 'codexItemTraffic';
  if (turns.some(turn => !turn[metric])) throw Error('Missing or mixed host traffic fields');
  const completed = turns.every(turn => turn.status === 'success');
  const sum = values => values.every(n => Number.isSafeInteger(n) && n >= 0)
    ? values.reduce((a, b) => a + b, 0) : null;
  const completeTraffic = completed && turns.every(turn => turn[metric].complete === true);
  let answer;
  try { answer = JSON.parse(turns.at(-1).answer); } catch { /* Unparseable answers fail scoring. */ }
  const tokens = field => completed ? sum(turns.map(turn => turn[field])) : null;
  return {
    host, completed, quality: score(answer),
    toolResultTextBytes: completeTraffic ? sum(turns.map(turn => turn[metric].resultTextBytes)) : null,
    toolTrafficBytes: completeTraffic ? sum(turns.map(turn => turn[metric].totalBytes)) : null,
    reportedInputTokens: tokens('inputTokens'),
    reportedOutputTokens: tokens('outputTokens'),
    ...(host === 'codex' && {uncachedInputTokens: completed ? sum(turns.map(turn => {
      const {inputTokens, cacheReadTokens} = turn;
      return Number.isSafeInteger(inputTokens) && Number.isSafeInteger(cacheReadTokens) && cacheReadTokens >= 0
        ? inputTokens - cacheReadTokens : null;
    })) : null}),
    cacheReadTokens: tokens('cacheReadTokens'),
    cacheCreationTokens: tokens('cacheCreationTokens'),
    workerCallObserved: turns.some(turn => turn.calls?.some(call =>
      /^mcp__free-sidekick__(delegate|spawn|follow_up)$/.test(call.tool))) ? true
      : completed && turns.every(turn => Array.isArray(turn.calls) && turn[metric].complete === true) ? false : null,
    workerUsage: report.workerUsage
  };
}

function difference(baseline, capture) {
  const delta = key => baseline[key] === null || capture[key] === null ? null : baseline[key] - capture[key];
  return {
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
  const passed = arms.every(arm => arm.completed && arm.quality.passed);
  if (arms.length === 2) {
    const [baseline, capture] = arms;
    return {baseline, capture, bothPassed: passed, baselineMinusCapture: difference(baseline, capture)};
  }
  const [ordinary, local, enabled] = arms;
  return {ordinary, local, enabled, allPassed: passed,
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

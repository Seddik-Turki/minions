import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const trial = JSON.parse(readFileSync(new URL('./receipts/subtitle-meaning.json', import.meta.url)));
const lexical = trial.rows.filter(([,before,after]) => before !== after).map(([id]) => id);
assert.deepEqual(trial.input, ['cue | approved transcript | draft caption', ...trial.rows.map(row => row.join(' | '))].join('\n'));
assert.equal(new Set(lexical).size, 8);
assert.equal(trial.truth.length, 4);
assert.ok(trial.truth.every(id => lexical.includes(id)));
console.log('Literal comparison: 4 correct flags, 4 false positives.');
for (const run of trial.runs) {
  const text = run.answer.trim();
  const fence = /^```json\r?\n([\s\S]*?)\r?\n```$/.exec(text);
  const flagged = JSON.parse(fence ? fence[1] : text);
  assert.deepEqual(flagged, trial.truth);
  console.log(run.route, '4 correct flags, 0 false positives.');
}

const holdout = trial.holdout;
const positives = new Set(holdout.rows.filter(row => row.changed).map(row => row.id));
assert.equal(holdout.rows.length, 16);
assert.equal(new Set(holdout.rows.map(row => row.id)).size, 16);
assert.equal(positives.size, 8);
for (const run of holdout.runs) {
  if (run.status === 'unavailable') {
    assert.equal(run.answer, null);
    console.log(run.route, 'unavailable:', run.reason);
    continue;
  }
  assert.equal(run.status, 'completed');
  const text = run.answer.trim();
  const fence = /^```json\r?\n([\s\S]*?)\r?\n```$/.exec(text);
  const ids = JSON.parse(fence ? fence[1] : text);
  assert.deepEqual(holdout.rows.filter(row => ids.includes(row.id)).map(row => row.id), ids);
  const falsePositives = ids.filter(id => !positives.has(id));
  const missed = [...positives].filter(id => !ids.includes(id));
  console.log(run.route, 'correct flags:', ids.length - falsePositives.length,
    'false positives:', falsePositives, 'missed:', missed);
}

for (const run of trial.hostPair.runs) {
  assert.equal(run.isError, false);
  const arrays = [...run.answer.matchAll(/\[[^\[\]]*\]/g)];
  assert.deepEqual(JSON.parse(arrays.at(-1)[0]), [...positives]);
  const pureJson = (() => { try { return Array.isArray(JSON.parse(run.answer)); } catch { return false; } })();
  assert.ok(run.tools.includes('Read'));
  assert.equal(run.tools.includes('mcp__free-sidekick__delegate'), run.arm === 'delegate');
  if (run.arm === 'delegate') assert.equal(run.served[0].model, 'gemini-3.5-flash-lite');
  const usage = run.modelUsage['claude-sonnet-5-5'];
  const tokens = usage.inputTokens + usage.outputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens;
  console.log(run.arm, 'final array matches labels; strict JSON:', pureJson,
    'host tokens including cache:', tokens, 'duration ms:', run.durationMs, 'list USD:', usage.costUSD);
}

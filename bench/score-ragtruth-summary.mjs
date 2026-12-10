import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const trial = JSON.parse(readFileSync(new URL('./receipts/ragtruth-summary.json', import.meta.url)));
const source = process.argv[2] && new Map(readFileSync(process.argv[2], 'utf8').trim()
  .split(/\r?\n/).map(line => { const row = JSON.parse(line); return [String(row.id), row]; }));
let caught = 0, missed = 0, extra = 0, clean = 0;
for (const batch of trial.batches) {
  const fence = /^```json\s*([\s\S]*?)\s*```$/.exec(batch.answer.trim());
  const pairs = JSON.parse(fence ? fence[1] : batch.answer);
  assert.ok(pairs.every(pair => Array.isArray(pair) && pair.length === 2 && [0, 1].includes(pair[1])));
  const predictions = new Map(pairs);
  assert.equal(predictions.size, pairs.length);
  assert.deepEqual([...predictions.keys()].sort(), batch.rows.map(r => r.id).sort());
  for (const row of batch.rows) {
    if (source) {
      const original = source.get(row.id);
      assert.equal(original.source_id, batch.source);
      assert.equal(original.split, 'test');
      assert.equal(original.quality, 'good');
      assert.equal(original.labels.length > 0, row.flag);
    }
    if (row.flag && predictions.get(row.id)) caught++;
    else if (row.flag) missed++;
    else if (predictions.get(row.id)) extra++;
    else clean++;
  }
}
console.log({caught, missed, extra, clean, correct: caught + clean, alwaysAcceptCorrect: extra + clean});

const host = JSON.parse(readFileSync(new URL('./receipts/ragtruth-host-pair.json', import.meta.url)));
const rows = trial.batches.find(batch => batch.source === host.source).rows;
for (const run of host.runs) {
  const flags = JSON.parse(run.finalArray);
  assert.deepEqual(rows.filter(row => flags.includes(row.id)).map(row => row.id), flags);
  const correct = rows.filter(row => flags.includes(row.id) === row.flag).length;
  const usage = run.modelUsage['claude-sonnet-5-5'];
  const tokens = usage.inputTokens + usage.outputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens;
  if (run.run === 'connected-delegate') assert.equal(run.served[0].model, 'gemini-3.5-flash-lite');
  console.log(run.run, {correct, total: rows.length, tokens, durationMs: run.durationMs, listUsd: usage.costUSD});
}

for (const route of new Set(trial.routeChecks.map(run => run.onlyRoute))) {
  let completed = 0, caught = 0, missed = 0, extra = 0, clean = 0;
  for (const run of trial.routeChecks.filter(run => run.onlyRoute === route)) {
    if (run.status !== 'completed') {
      assert.equal(run.status, 'unavailable');
      assert.ok(run.reasonCode);
      continue;
    }
    const batch = trial.batches.find(batch => batch.source === run.source);
    const pairs = JSON.parse(run.answer);
    assert.deepEqual(pairs.map(([id]) => id).sort(), batch.rows.map(row => row.id).sort());
    const predictions = new Map(pairs);
    for (const row of batch.rows) {
      const vote = predictions.get(row.id);
      assert.ok(vote === 0 || vote === 1);
      if (row.flag && vote) caught++;
      else if (row.flag) missed++;
      else if (vote) extra++;
      else clean++;
    }
    completed++;
  }
  console.log(route, completed ? {completed, caught, missed, extra, clean} : {completed});
}

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../', import.meta.url);
const load = path => readFile(new URL(path, root), 'utf8');
const source = await load('demo/retry.cjs');
const helper = await load('demo/units.cjs');
const require = createRequire(new URL('package.json', root));
let originalDelay;
require('./demo/retry.cjs').scheduleRetry(() => {}, 25, (_, delay) => { originalDelay = delay; });
assert.equal(originalDelay, 25000);
assert.equal(require('./demo/units.cjs').delayMicroseconds(25), 25000);

async function replay(edit) {
  const lines = source.split(/\r?\n/);
  if (edit.file !== 'retry.cjs' || !Number.isInteger(edit.line) ||
      edit.line < 1 || edit.line > lines.length || lines[edit.line - 1] !== edit.before) {
    return 'original line differs';
  }
  const commentOnly = edit.after.startsWith(edit.before + ' // ') && !/[\r\n\u2028\u2029]/u.test(edit.after);
  assert.ok(commentOnly || edit.after === '  return schedule(callback, delayMs);', 'Unexpected saved replacement');
  lines[edit.line - 1] = edit.after;
  const dir = await mkdtemp(join(tmpdir(), 'minions-timer-'));
  try {
    await writeFile(join(dir, 'retry.cjs'), lines.join('\n'));
    await writeFile(join(dir, 'units.cjs'), helper);
    let scheduled;
    require(join(dir, 'retry.cjs')).scheduleRetry(() => {}, 25, (_, delay) => { scheduled = delay; });
    const converted = require(join(dir, 'units.cjs')).delayMicroseconds(25);
    return `scheduler ${scheduled} ms, helper ${converted} us`;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function checkedCount(value, field) {
  assert.ok(Number.isSafeInteger(value) && value >= 0, `Invalid token count for ${field}`);
  return value;
}

const args = process.argv.slice(2);
const compare = args.length === 1 && args[0] === '--compare';
assert.ok(args.length === 0 || compare, 'Usage: node bench/replay-retry-timer.mjs [--compare]');
const output = [];
const pilots = [
  ['Claude Code', 'retry-edit-pilot.json', ['free', 'direct', 'native']],
  ['Codex', 'codex-retry-edit-pilot.json', ['direct', 'free', 'inline', 'inline-numbered']],
];
for (const [host, file, arms] of pilots) {
  const pending = new Set(arms);
  const observations = new Map();
  for (const run of JSON.parse(await load(file))) {
    const arm = /retry-edit-(.+?)-[0-9a-f]{8}/.exec(run.run)?.[1];
    assert.ok(arm && pending.delete(arm), `Unexpected or repeated arm for ${host}: ${arm ?? run.run}`);
    const label = `${host} / ${arm}`;
    const expectedResults = host === 'Claude Code' && arm === 'native' ? 2 : 1;
    assert.ok(Array.isArray(run.results) && run.results.length === expectedResults, `Unexpected result count for ${label}`);
    const hostResults = expectedResults === 1 ? run.results : run.results.filter(candidate =>
      candidate.calls?.some(call => call.tool === 'Agent' && call.insideChild === false));
    assert.equal(hostResults.length, 1, `Expected one orchestrator result for ${label}`);
    const [result] = hostResults;
    assert.equal(result.status, 'success', `Unsuccessful result for ${label}`);
    const receipts = result.calls.flatMap(call => call.workerReceipts ?? []);
    const hostTokens = checkedCount(
      checkedCount(result.inputTokens, label + ' inputTokens') +
      checkedCount(result.outputTokens, label + ' outputTokens'), label + ' host total');
    // Independently recounted attempts in the two saved free-arm runs, in receipt order.
    // A zero-token attempt can disappear without changing either usage total.
    const expectedAttempts = arm === 'free' ? (host === 'Codex' ? [5, 3] : [3]) : [];
    assert.deepEqual(receipts.map(receipt => receipt.attemptCount), expectedAttempts,
      `Recorded attempt counts differ for ${label}`);
    let input = 0, outputTokens = 0;
    for (const receipt of receipts) {
      assert.ok(Array.isArray(receipt.attempts) && receipt.attempts.length > 0 &&
        receipt.attemptCount === receipt.attempts.length, `Incomplete attempt list for ${label}`);
      const last = receipt.attempts.at(-1);
      assert.ok(receipt.served?.provider && receipt.served?.model &&
        last.provider === receipt.served.provider && last.model === receipt.served.model,
        `Final attempt differs from the serving route for ${label}`);
      for (const attempt of receipt.attempts) {
        const route = `${label} / ${attempt.provider}`;
        assert.equal(attempt.usageComplete, true, `Incomplete usage for ${route}`);
        input += checkedCount(attempt.inputTokens, route + ' inputTokens');
        outputTokens += checkedCount(attempt.outputTokens, route + ' outputTokens');
      }
    }
    const worker = checkedCount(input + outputTokens, label + ' worker total');
    const usage = run.workerUsage;
    assert.ok(usage && usage.turnsWithIncompleteUsage === 0 && usage.unmatchedCalls === 0 &&
      usage.observedTurns === receipts.length, `Incomplete worker summary for ${label}`);
    assert.equal(input, usage.reportedInputTokens, `Worker input total differs for ${label}`);
    assert.equal(outputTokens, usage.reportedOutputTokens, `Worker output total differs for ${label}`);
    if (arm === 'free') assert.ok(receipts.length > 0, `Missing worker receipt for ${label}`);
    const outcome = await replay(JSON.parse(result.answer));
    observations.set(arm, { outcome, total: checkedCount(hostTokens + worker, label + ' combined total') });
    output.push(`${label}: ${outcome}; host ${hostTokens}, worker ${worker} tokens`);
    for (const receipt of receipts) {
      output.push(`  ${receipt.served.provider} worker proposal: ${await replay(receipt.proposedEdit)}`);
    }
  }
  assert.equal(pending.size, 0, `Missing timer arm for ${host}: ${[...pending].join(', ')}`);
  if (compare) {
    const free = observations.get('free');
    for (const baseline of arms.filter(arm => arm !== 'free')) {
      const other = observations.get(baseline);
      const label = `${host} / free vs ${baseline}`;
      if ([free, other].some(run => run.outcome !== 'scheduler 25 ms, helper 25000 us')) {
        output.push(`${label}: excluded because a final edit failed the fixture`);
        continue;
      }
      assert.ok(other.total > 0, `Missing positive baseline for ${label}`);
      const difference = free.total - other.total;
      const percent = (100 * Math.abs(difference) / other.total).toFixed(1);
      const change = difference === 0 ? 'equal totals' : `${percent}% ${difference < 0 ? 'fewer' : 'more'} tokens`;
      output.push(`${label}: ${free.total} vs ${other.total} recorded tokens, ${change}`);
    }
  }
}

console.log(output.join('\n'));

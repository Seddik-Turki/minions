import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {logProbeFixture} from '../probe-fixture.mjs';

const args = process.argv.slice(2);
const budgetMode = args[0] === '--budget';
const validArgs = budgetMode
  ? args.length === 3 && args.slice(1).every(s => /^\d+$/.test(s) && Number.isSafeInteger(Number(s)))
  : args.length === 0 || (args.length === 1 && args[0] === '--summary');
if (!validArgs) {
  console.error('Usage: node bench/replay-log-probes.mjs [--summary | --budget REQUESTS TOKENS]');
  process.exit(2);
}
const trials = [
  ['unrecovered-job-first-position.json', 0],
  ['unrecovered-job-matched.json', 7]
];
const results = [];
const pilotModels = {groq: 'openai/gpt-oss-120b', nvidia: 'nvidia/nemotron-3-ultra-550b-a55b'};
const positions = new Set();
const delegationIds = new Set();

for (const [filename, seed] of trials) {
  const trial = JSON.parse(await readFile(new URL('./receipts/' + filename, import.meta.url), 'utf8'));
  assert.equal(trial.fixtureSeed, seed);
  assert.equal(trial.runs.length, 2);
  const [first, second] = trial.runs;
  assert.equal(first.checkInput, second.checkInput, 'routes must see identical logs');
  assert.equal(first.checkInput, logProbeFixture(seed).terminalOutput, 'seed fixture mismatch: '+seed);
  const lines = first.checkInput.split('\n');
  assert.equal(lines.length, 4);
  assert.equal(lines[3], 'batch closed');
  const jobs = lines.slice(0, 2).map(line => /^job ([\da-f-]+) failed$/.exec(line)?.[1]);
  const recovered = /^job ([\da-f-]+) retry succeeded$/.exec(lines[2])?.[1];
  assert.ok(jobs.every(Boolean) && new Set(jobs).size === 2 && jobs.includes(recovered));
  const expected = jobs.find(id => id !== recovered);
  const position = jobs.indexOf(expected) + 1;
  positions.add(position);
  assert.deepEqual(trial.runs.map(r => r.served.provider).sort(), ['groq', 'nvidia']);

  for (const run of trial.runs) {
    const {provider, model} = run.served;
    assert.equal(model, pilotModels[provider], `Saved log pilot model differs for ${provider}, seed ${seed}`);
    const correct = run.answer.trim() === expected;
    assert.equal(run.status, 'completed');
    assert.equal(run.verified, correct);
    assert.equal(run.review.verdict, correct ? 'accepted' : 'incorrect');
    assert.ok(correct, `Saved log pilot expected a correct answer for ${provider}, seed ${seed}`);
    assert.ok(run.delegationId && !delegationIds.has(run.delegationId));
    delegationIds.add(run.delegationId);
    assert.equal(run.review.delegationId, run.delegationId);
    assert.equal(run.review.taskKind, 'terminal');
    assert.equal(run.review.model, model);
    assert.equal(run.review.provider, provider);
    const served = run.attempts.at(-1);
    assert.equal(served.platform, provider);
    assert.equal(served.model, model);
    assert.equal(served.route, run.review.route);
    assert.ok(served.tools.includes('read_file'));
    const totals = {requests:0, inputTokens:0, outputTokens:0};
    for (const attempt of run.attempts) {
      assert.equal(attempt.usageComplete, true);
      for (const field of Object.keys(totals)) {
        assert.ok(Number.isSafeInteger(attempt[field]) && attempt[field] >= 0, field);
        totals[field] += attempt[field];
      }
    }
    results.push({seed, position, provider, model, correct, ...totals});
  }
}
assert.equal(positions.size, 2, 'both answer positions must be represented');
if (budgetMode || args.includes('--summary')) {
  const grouped = new Map();
  for (const row of results) {
    const {provider, model} = row;
    const key = JSON.stringify([provider, model]);
    const group = grouped.get(key) ?? {provider, model, seeds:[], correct:0, requests:0, inputTokens:0, outputTokens:0};
    group.seeds.push(row.seed);
    group.correct += Number(row.correct);
    group.requests += row.requests;
    group.inputTokens += row.inputTokens;
    group.outputTokens += row.outputTokens;
    grouped.set(key, group);
  }
  const summary = Array.from(grouped.values(), group => ({...group, totalTokens:group.inputTokens + group.outputTokens}));
  if (budgetMode) {
    const requestBudget = Number(args[1]);
    const tokenBudget = Number(args[2]);
    for (const row of summary) {
      assert.ok(row.requests > 0 && row.totalTokens > 0, 'Expected positive recorded usage per pair');
      const pairsByRequests = Math.floor(requestBudget / row.requests);
      const pairsByTokens = Math.floor(tokenBudget / row.totalTokens);
      row.budget = {requestBudget, tokenBudget, pairsByRequests, pairsByTokens,
        wholePairs: Math.min(pairsByRequests, pairsByTokens)};
    }
  }
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(JSON.stringify(results, null, 2));
}

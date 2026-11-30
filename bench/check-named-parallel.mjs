import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const compare = process.argv.includes('--compare-batch');
const onlyRoute = process.argv.find(arg => arg.startsWith('--route='))?.slice(8);
if (compare && !onlyRoute) throw Error('--compare-batch requires --route=<free route id>');
const question = 'Read the entire short terminal capture once. Return only a JSON object mapping each bracketed reader name to the trace identifier on its DONE line.';
function checkMapping(answer, assignments) {
  const json = answer.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1');
  assert.deepEqual(JSON.parse(json), Object.fromEntries(assignments.map(a => [a.name, a.marker])));
}
const inputFor = a => '[' + a.name + ']\n' + a.input;

const workspace = await mkdtemp(path.join(tmpdir(), 'minions-parallel-check-'));
const cli = fileURLToPath(new URL('../bin/free-sidekick.mjs', import.meta.url));
const child = spawn(process.execPath, [cli, 'serve', '--workspace', workspace], {
  stdio: ['pipe', 'pipe', 'inherit'], env: {...process.env, SIDEKICK_TOOLS: 'lean'},
});
const exited = once(child, 'exit');
const output = createInterface({input: child.stdout})[Symbol.asyncIterator]();
let id = 0;
async function rpc(method, params) {
  const request = {jsonrpc:'2.0', id:++id, method, params};
  child.stdin.write(JSON.stringify(request) + '\n');
  for (;;) {
    const {value, done} = await output.next();
    if (done) throw Error('MCP server closed before replying');
    const reply = JSON.parse(value);
    if (reply.id !== request.id) continue;
    if (reply.error) throw Error(reply.error.message);
    return reply.result;
  }
}
async function call(name, args) {
  const result = await rpc('tools/call', {name, arguments:args});
  if (result.isError) throw Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}

try {
  await rpc('initialize', {protocolVersion:'2025-06-18', capabilities:{}, clientInfo:{name:'parallel-check',version:'1'}});
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  const assignments = [
    {name:'ci-reader', input:'compile RUNNING\ncompile DONE trace=CI-819', marker:'CI-819'},
    {name:'docs-reader', input:'docs SKIPPED\ndocs DONE trace=DOC-247', marker:'DOC-247'},
  ];
  const started = performance.now();
  const pending = new Map();
  for (const assignment of assignments) {
    const handle = await call('delegate', {name:assignment.name, background:true, nativeFallback:false,
      onlyRoute, task:compare ? question : 'Identify the trace identifier on the DONE line. You may cite the source line.', terminalOutput:compare ? inputFor(assignment) : assignment.input});
    assert.equal(handle.name, assignment.name);
    assert.equal(handle.status, 'running');
    assert.ok(!pending.has(handle.delegationId));
    pending.set(handle.delegationId, assignment);
  }
  const receipts = [];
  while (pending.size) {
    const requested = [...pending.keys()].reverse();
    const {workers:results} = await call('wait_many', {delegationIds:requested, timeoutMs:50000, compact:true});
    assert.deepEqual(results.map(r=>r.delegationId), requested);
    for (const result of results) {
      const expected = pending.get(result.delegationId);
      assert.equal(result.name, expected.name);
      if (result.status === 'running') continue;
      assert.equal(result.status, 'completed', JSON.stringify(result));
      if (compare) checkMapping(result.answer, [expected]);
      else assert.deepEqual([...new Set(result.answer.match(/\b[A-Z]+-\d+\b/g) ?? [])], [expected.marker]);
      receipts.push({name:result.name, answer:result.answer, served:result.served,
        attempts:result.attemptCount, usage:result.servedAttemptUsage ?? null});
      pending.delete(result.delegationId);
    }
  }
  if (compare) {
    const parallelMs = Math.round(performance.now() - started);
    // Give each arm a fresh per-minute provider quota window. Exclude the wait from latency.
    await new Promise(resolve => setTimeout(resolve, 61000));
    const batchStarted = performance.now();
    const handle = await call('delegate', {name:'batch-reader', background:true, onlyRoute,
      nativeFallback:false, task:question, terminalOutput:assignments.map(inputFor).join('\n')});
    let batch;
    do {
      const result = await call('wait_many', {delegationIds:[handle.delegationId], timeoutMs:50000, compact:true});
      [batch] = result.workers;
    } while (batch.status === 'running');
    assert.equal(batch.status, 'completed', JSON.stringify(batch));
    checkMapping(batch.answer, assignments);
    console.log(JSON.stringify({onlyRoute, parallelMs, parallel:receipts,
      batchMs:Math.round(performance.now() - batchStarted), batch}, null, 2));
  } else {
    console.log(JSON.stringify(receipts, null, 2));
  }
} finally {
  child.stdin.end();
  await exited;
  await rm(workspace, {recursive:true, force:true});
}

import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import assert from 'node:assert/strict';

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
  const pending = new Map();
  for (const assignment of assignments) {
    const handle = await call('delegate', {name:assignment.name, background:true, nativeFallback:false,
      task:'Identify the trace identifier on the DONE line. You may cite the source line.', terminalOutput:assignment.input});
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
      assert.deepEqual([...new Set(result.answer.match(/\b[A-Z]+-\d+\b/g) ?? [])], [expected.marker]);
      receipts.push({name:result.name, answer:result.answer, served:result.served,
        attempts:result.attemptCount, usage:result.servedAttemptUsage ?? null});
      pending.delete(result.delegationId);
    }
  }
  console.log(JSON.stringify(receipts, null, 2));
} finally {
  child.stdin.end();
  await exited;
  await rm(workspace, {recursive:true, force:true});
}

import './test-support/isolated-profile.mjs';
// Fault injection: failures in a free provider, the history file or the protocol
// stream must never stall or break the host (Claude Code / Codex) session.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp, writeFile, mkdir, readFile, rm} from 'node:fs/promises';
import {existsSync, realpathSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = await mkdtemp(path.join(tmpdir(), 'sidekick-resilience-'));
Object.assign(process.env, {SIDEKICK_ROOT: root, SIDEKICK_ROUTES: '', SIDEKICK_OVH_ANONYMOUS: '0', SIDEKICK_OPENCODE_CLI: '0',
  SIDEKICK_GROQ_FREE_KEY: 'synthetic-groq', SIDEKICK_NVIDIA_FREE_KEY: 'synthetic-nvidia'});
delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;
await writeFile(path.join(root, 'build.log'), 'step 1 ok\nERROR E42 disk full\n');
const server = fileURLToPath(new URL('./server.mjs', import.meta.url));
let fixture = 0;
// First lines of every fake OpenCode CLI: answer the worker's "run --help" preflight with the options it
// requires, before the fake records a run or reads a prompt.
const openCodeHelp = "if (process.argv.includes('--help')) { console.log(" +
  JSON.stringify('Usage: opencode run [message..]\n  --standalone\n  --model, -m\n  --agent\n  --format\n  --archived') + "); process.exit(0); }\n";
async function freshWorker(memoryName) {
  process.env.SIDEKICK_MEMORY = path.join(root, memoryName);
  return import('./worker.mjs?resilience=' + (++fixture));
}
// A provider that answers correctly: one read_file call, then a cited answer.
function goodReply(body) {
  const last = body.messages.at(-1);
  const message = body.tools && last.role !== 'tool'
    ? {role: 'assistant', tool_calls: [{id: 'c1', type: 'function', function: {name: 'read_file', arguments: JSON.stringify({file: 'build.log'})}}]}
    : {role: 'assistant', content: 'build.log:2 ERROR E42 disk full'};
  return Response.json({model: body.model, choices: [{message, finish_reason: 'stop'}], usage: {prompt_tokens: 3, completion_tokens: 2}});
}
function withFetch(t, impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  t.after(() => { globalThis.fetch = original; });
}

test('a provider returning HTML or broken tool calls fails over to the next model', async t => {
  const worker = await freshWorker('broken-provider');
  withFetch(t, async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (String(url).includes('groq')) {
      if (body.tools && body.messages.at(-1).role !== 'tool')
        return Response.json({model: body.model, choices: [{message: {role: 'assistant', tool_calls: [{id: 'x', type: 'function', function: {name: 'read_file', arguments: '{not json'}}]}}]});
      return new Response('<html>Bad gateway</html>', {status: 200, headers: {'content-type': 'text/html'}});
    }
    return goodReply(body);
  });
  const result = await worker.delegate({task: 'First error?', files: ['build.log'], prefer: 'groq', nativeFallback: false});
  assert.equal(result.status, 'completed');
  assert.equal(result.served.provider, 'nvidia');
  assert.equal(result.attempts[0].reason, 'worker_error');
});

test('two rejected read rounds hand off to a worker that succeeds with a mixed tool batch', async t => {
  const worker = await freshWorker('tool-failover');
  const read = (id, file) => ({id, type: 'function',
    function: {name: 'read_file', arguments: JSON.stringify({file})}});
  const providers = [];
  withFetch(t, async (url, options) => {
    const {model, messages} = JSON.parse(options.body);
    const provider = {'api.groq.com': 'groq', 'integrate.api.nvidia.com': 'nvidia'}[new URL(url).hostname];
    assert.ok(provider, 'unexpected provider endpoint');
    providers.push(provider);
    const last = messages.at(-1);
    let message;
    if (last.role !== 'tool') {
      message = {role: 'assistant', tool_calls: [read('initial', 'missing.log')]};
    } else if (last.tool_call_id === 'initial') {
      assert.match(last.content, /Tool error/);
      const calls = [read('retry', 'missing.log')];
      if (provider === 'nvidia') calls.push(read('hit', 'build.log'));
      message = {role: 'assistant', tool_calls: calls};
    } else {
      assert.equal(last.tool_call_id, 'hit');
      assert.match(last.content, /ERROR E42 disk full/);
      assert.equal(messages.at(-2).tool_call_id, 'retry');
      assert.match(messages.at(-2).content, /Tool error/);
      message = {role: 'assistant', content: 'build.log:2 ERROR E42 disk full'};
    }
    return Response.json({model, choices: [{message}]});
  });
  const result = await worker.delegate({task: 'Find the error', files: ['build.log'], prefer: 'groq', nativeFallback: false});
  assert.equal(result.status, 'completed');
  assert.equal(result.switched, true);
  assert.equal(result.served.provider, 'nvidia');
  assert.deepEqual(providers, ['groq','groq','nvidia','nvidia','nvidia']);
  const [rejected, completed] = result.attempts;
  assert.equal(rejected.reason, 'tool_calls_failed');
  assert.equal(rejected.failedToolCalls, 2);
  assert.equal(completed.failedToolCalls, 2);
  assert.deepEqual(completed.tools, ['read_file']);
  assert.deepEqual(result.sourceLines, [{file:'build.log',line:2,text:'ERROR E42 disk full'}]);

  const review = {delegationId:result.delegationId, turn:1};
  for (const verdict of ['incorrect','accepted']) {
    const saved = await worker.reviewAnswer({...review, verdict});
    assert.equal(saved.model, result.served.model);
    assert.equal(saved.taskKind, 'terminal');
    const catalog = await worker.catalog();
    for (const [attempt, reviewed, accepted] of [[rejected, 0, 0], [completed, 1, Number(verdict === 'accepted')]]) {
      const route = catalog.find(r => r.profile === attempt.route && r.model === attempt.model);
      assert.ok(route);
      assert.equal(route.performance.terminal.reviewed, reviewed);
      assert.equal(route.performance.terminal.accepted, accepted);
    }
  }
});
test('a recorded unsupported capability removes its fit and summary from the capability summary and both rosters', async t => {
  const worker = await freshWorker('vision-fit');
  // Offline: nothing here may need the network.
  withFetch(t, async () => { throw Error('offline'); });
  const route = worker.routes.find(r => r.id === 'groq-vision');
  assert.ok(route?.fits?.includes('image'), 'fixture route recommends images');
  const original = route.card.summary;
  const note = supported => JSON.stringify({time: new Date().toISOString(), route: route.profile, model: route.model,
    kind: 'capability', capability: 'vision', supported, source: route.source}) + '\n';
  const views = async () => {
    const summary = await worker.capabilityReport({view: 'summary'});
    const row = summary.providers.flatMap(p => p.models).find(m => m.id === 'groq-vision');
    const compact = await worker.modelRoster({compact: true});
    const full = await worker.modelRoster();
    return {row, compactTag: /(?:^|\s)groq-vision\(([^)]*)\)/.exec(compact)?.[1] ?? null,
      fullEntry: full.split(' | ').find(entry => /(?:^|\s)groq-vision = /.test(entry)) ?? null};
  };

  await writeFile(process.env.SIDEKICK_MEMORY, note(false));
  let seen = await views();
  assert.ok(seen.row, 'the route stays configured');
  assert.ok(!(seen.row.bestFor ?? []).includes('image'), JSON.stringify(seen.row.bestFor));
  assert.equal(seen.row.card?.summary, 'Unavailable: vision.');
  if (seen.compactTag !== null) assert.doesNotMatch(seen.compactTag, /image|vision/);
  if (seen.fullEntry !== null) assert.doesNotMatch(seen.fullEntry, /image|screenshot/i);

  // A later supported note restores the curated fit and summary.
  await writeFile(process.env.SIDEKICK_MEMORY, note(false) + note(true));
  seen = await views();
  assert.ok(seen.row.bestFor.includes('image'));
  assert.equal(seen.row.card.summary, original);
  assert.match(seen.compactTag ?? '', /image/);
  assert.match(seen.fullEntry ?? '', /suggested for image/);
  assert.ok((seen.fullEntry ?? '').includes(original));
});
test('an unreadable history file does not fail a delegation', async t => {
  const dir = path.join(root, 'history-is-a-directory');
  await mkdir(dir);
  process.env.SIDEKICK_MEMORY = dir; // appendFile/readFile on a directory both fail
  const worker = await import('./worker.mjs?resilience=history-dir');
  withFetch(t, async (url, opts) => goodReply(JSON.parse(opts.body)));
  const result = await worker.delegate({task: 'First error?', files: ['build.log'], nativeFallback: false});
  assert.equal(result.status, 'completed');
  assert.match(result.answer, /E42/);
  assert.ok((await worker.modelRoster()).startsWith('Free models now:'));
});

test('a Retry-After longer than six hours is honored while another route serves', async t => {
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const t0 = clock, hour = 3600000;
  const worker = await freshWorker('long-retry');
  let groqCalls = 0;
  withFetch(t, async (url, opts) => {
    if (!String(url).includes('groq')) return goodReply(JSON.parse(opts.body));
    groqCalls++;
    return groqCalls === 1 ? Response.json({}, {status: 429, headers: {'Retry-After': String(12 * 3600)}}) : goodReply(JSON.parse(opts.body));
  });
  const ask = () => worker.delegate({task: 'First error?', files: ['build.log'], prefer: 'groq', nativeFallback: false});
  const first = await ask();
  assert.equal(first.status, 'completed');
  const limited = first.attempts.find(a => a.reason === 'rate_limited');
  assert.equal(limited.cooldown, t0 + 12 * hour);
  assert.equal(limited.cooldownBasis, 'retry-after');
  assert.notEqual(first.served.provider, 'groq');
  // Past the old six-hour cap, Groq is still waiting and an alternative route serves without calling it.
  for (const at of [7, 11.9]) {
    clock = t0 + at * hour;
    assert.equal((await worker.catalog()).find(r => r.id === 'groq').cooldownBasis, 'retry-after', `${at}h`);
    const result = await ask();
    assert.equal(result.status, 'completed', `${at}h`);
    assert.notEqual(result.served.provider, 'groq', `${at}h`);
    assert.equal(result.attempts[0].error, 'cooldown', `${at}h`);
    assert.equal(groqCalls, 1, `${at}h`);
  }
  // Once the provider's time has passed, Groq is tried again and answers.
  clock = t0 + 12 * hour + 1000;
  const after = await ask();
  assert.equal(after.status, 'completed');
  assert.ok(groqCalls > 1);
  assert.deepEqual(after.attempts.map(a => [a.route, a.ok ?? !a.reason]), [['groq', true]]);
});

test('when every model is briefly rate-limited the worker waits once and retries', async t => {
  const worker = await freshWorker('short-reset');
  let rejected = 0;
  withFetch(t, async (url, opts) => {
    if (rejected < 4) { rejected++; return Response.json({}, {status: 429, headers: {'Retry-After': '1'}}); }
    return goodReply(JSON.parse(opts.body));
  });
  const started = Date.now();
  const result = await worker.delegate({task: 'First error?', files: ['build.log'], nativeFallback: false});
  assert.equal(result.status, 'completed', JSON.stringify(result.attempts));
  assert.ok(Date.now() - started < 15000);
});

test('hanging providers end within the time budget with a clear status', async t => {
  const worker = await freshWorker('budget');
  process.env.SIDEKICK_DELEGATE_BUDGET_MS = '6000';
  t.after(() => { delete process.env.SIDEKICK_DELEGATE_BUDGET_MS; });
  withFetch(t, (url, opts) => new Promise((_, reject) => {
    // Like a pending network socket, keep Node alive until the request aborts.
    const pending = setTimeout(() => reject(new Error('Mock provider missed its deadline')), 15000);
    opts.signal.addEventListener('abort', () => {
      clearTimeout(pending);
      reject(opts.signal.reason);
    }, {once: true});
  }));
  const started = Date.now();
  const result = await worker.delegate({task: 'First error?', files: ['build.log'], nativeFallback: false});
  assert.ok(Date.now() - started < 12000, 'returned promptly');
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reasonCode, 'time_budget');
});

test('the MCP stream stays valid: errors keep their id, garbage is rejected, stray logs go to stderr', async () => {
  const mock = path.join(root, 'noisy-provider.mjs');
  await writeFile(mock, `globalThis.fetch=async(url,options)=>{
    console.log('provider noise that must not reach stdout');
    const body=JSON.parse(options.body);
    return Response.json({model:body.model,choices:[{message:{role:'assistant',content:'done'}}]});
  };`);
  const lines = [
    'this is not json',
    JSON.stringify({jsonrpc: '2.0', id: 7, method: 'initialize'}), // missing params throws inside the handler
    JSON.stringify({jsonrpc: '2.0', id: 8, method: 'tools/call', params: {name: 'delegate', arguments: {task: 'Reply done', nativeFallback: false}}}),
    JSON.stringify({jsonrpc: '2.0', id: 9, method: 'ping'})
  ];
  const stdout = execFileSync(process.execPath, ['--import', pathToFileURL(mock).href, server], {
    input: lines.join('\n') + '\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    env: {...process.env, SIDEKICK_MEMORY: path.join(root, 'stream-memory')}});
  const messages = stdout.trim().split('\n').map(line => JSON.parse(line)); // every stdout line is JSON-RPC
  assert.equal(messages.find(m => m.id === null).error.code, -32700);
  assert.equal(messages.find(m => m.id === 7).error.code, -32603);
  assert.equal(JSON.parse(messages.find(m => m.id === 8).result.content[0].text).status, 'completed');
  assert.deepEqual(messages.find(m => m.id === 9).result, {});
});

test('confidential work only reaches providers documented not to train on inputs', async t => {
  const worker = await freshWorker('confidential');
  const urls = [];
  withFetch(t, async (url, opts) => { urls.push(String(url)); return goodReply(JSON.parse(opts.body)); });
  const result = await worker.delegate({task: 'First error?', files: ['build.log'], confidential: true, nativeFallback: false});
  assert.equal(result.status, 'completed');
  assert.equal(result.served.provider, 'groq');
  assert.ok(urls.every(u => u.startsWith('https://api.groq.com/')));
  process.env.SIDEKICK_GROQ_FREE_KEY = '';
  t.after(() => { process.env.SIDEKICK_GROQ_FREE_KEY = 'synthetic-groq'; });
  const none = await worker.delegate({task: 'First error?', files: ['build.log'], confidential: true, nativeFallback: false});
  assert.equal(none.status, 'unavailable');
  assert.equal(none.reasonCode, 'no_confidential_route');
});

test('account-scoped providers need their account ID and build the request URL from it', async t => {
  const worker = await freshWorker('cloudflare');
  t.after(() => { delete process.env.SIDEKICK_CLOUDFLARE_FREE_KEY; delete process.env.SIDEKICK_CLOUDFLARE_ACCOUNT_ID; });
  process.env.SIDEKICK_CLOUDFLARE_FREE_KEY = 'synthetic-cf';
  assert.equal((await worker.catalog()).find(r => r.id === 'cf-gptoss').enabled, false, 'no account ID yet');
  process.env.SIDEKICK_CLOUDFLARE_ACCOUNT_ID = 'abc123';
  const urls = [];
  withFetch(t, async (url, opts) => { urls.push({url: String(url), auth: opts.headers.Authorization}); return goodReply(JSON.parse(opts.body)); });
  const result = await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'cf-gptoss'});
  assert.equal(result.status, 'completed');
  assert.equal(urls[0].url, 'https://api.cloudflare.com/client/v4/accounts/abc123/ai/v1/chat/completions');
  assert.equal(urls[0].auth, 'Bearer synthetic-cf');
});
test('a consent-gated free model is reported clearly and not retried for hours; a renamed model still passes', async t => {
  const worker = await freshWorker('consent');
  process.env.SIDEKICK_UNOROUTER_FREE_KEY = 'synthetic-uno';
  t.after(() => { delete process.env.SIDEKICK_UNOROUTER_FREE_KEY; });
  withFetch(t, async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.model === 'minimax-m3.1-flash:free')
      return Response.json({error: {code: 'consent_required', message: 'needs your consent'}}, {status: 403});
    // UnoRouter reports owner/name without the :free suffix.
    const reply = await goodReply(body).json();
    return Response.json({...reply, model: 'openai/gpt-oss-120b'});
  });
  const gated = await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'uno-minimax'});
  assert.equal(gated.status, 'unavailable');
  assert.equal(gated.attempts[0].reason, 'consent_required');
  assert.match(gated.attempts[0].error, /approve it once/);
  assert.ok(gated.attempts[0].cooldown - Date.now() > 5 * 3600000);
  const renamed = await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'uno-gptoss'});
  assert.equal(renamed.status, 'completed');
});

test('a provider that substitutes a different model is rejected', async t => {
  const worker = await freshWorker('substitution');
  process.env.SIDEKICK_UNOROUTER_FREE_KEY = 'synthetic-uno';
  t.after(() => { delete process.env.SIDEKICK_UNOROUTER_FREE_KEY; });
  withFetch(t, async (url, opts) => {
    const reply = await goodReply(JSON.parse(opts.body)).json();
    return Response.json({...reply, model: 'some-paid/other-model'});
  });
  const result = await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'uno-gptoss'});
  assert.equal(result.status, 'unavailable');
  assert.match(result.attempts[0].error, /receipt mismatch/);
});
test('direct Groq can follow a small-file overview with a read before its final answer', async t => {
  const worker = await freshWorker('groq-small-followup');
  process.env.SIDEKICK_WORKER_ROUNDS = '3';
  t.after(() => { delete process.env.SIDEKICK_WORKER_ROUNDS; });
  await writeFile(path.join(root, 'diagnostic.md'), 'step 1 ok\nERROR E42 disk full\n');
  const choices = [];
  withFetch(t, async (url, opts) => {
    const body = JSON.parse(opts.body);
    choices.push(body.tool_choice ?? 'auto');
    if (choices.length > 1) assert.equal(body.max_tokens, 2500);
    if (choices.length === 3) return Response.json({model:body.model, choices:[{message:{role:'assistant',content:'diagnostic.md:2 ERROR E42 disk full'}}]});
    if (body.tool_choice === 'none') return Response.json({error:{code:'tool_use_failed'}}, {status:400});
    const name = choices.length === 1 ? 'overview' : 'read_file';
    assert.ok(body.tools.some(tool => tool.function.name === name));
    const tool = {id:'c'+choices.length, type:'function', function:{name, arguments:JSON.stringify({file:'diagnostic.md'})}};
    return Response.json({model:body.model, choices:[{message:{role:'assistant',tool_calls:[tool]}}]});
  });
  const result = await worker.delegate({task:'First error?', files:['diagnostic.md'], onlyRoute:'groq'});
  assert.equal(result.status, 'completed');
  assert.deepEqual(choices, ['auto','auto','none']);
  assert.deepEqual(result.attempts[0].tools, ['overview','read_file']);
  assert.match(result.answer, /E42/);
});
test('empty answers after a successful read distinguish an output limit from an empty stop', async t => {
  const worker = await freshWorker('empty-final-answer');
  let finishReason = 'length', content = null;
  withFetch(t, async (_url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.messages.at(-1).role !== 'tool') return goodReply(body);
    return Response.json({model:body.model, choices:[{message:{role:'assistant',content},finish_reason:finishReason}]});
  });
  for (const [finish,text,reason] of [['length',null,'output_limit'],['length','Partial sentence','output_limit'],['stop',null,'empty_answer']]) {
    finishReason = finish;
    content = text;
    const result = await worker.delegate({task:'First error?', files:['build.log'], onlyRoute:'groq'});
    assert.equal(result.status, 'unavailable');
    assert.equal(result.attemptReason, reason);
    if (reason === 'output_limit') assert.match(result.reason, /Request fewer findings/);
    assert.equal(result.attempts[0].reason, reason);
    assert.ok(result.attempts[0].tools.includes('read_file'));
    assert.equal(result.answer, undefined);
  }
});
test('the answer round keeps tool definitions with tool_choice none and recovers from text-form tool calls', async t => {
  const worker = await freshWorker('text-tool-call');
  const bodies = [];
  let markupSent = false;
  withFetch(t, async (url, opts) => {
    const body = JSON.parse(opts.body);
    bodies.push(body);
    if (!String(url).includes('nvidia')) return Response.json({}, {status: 503});
    const last = body.messages.at(-1);
    if (body.tool_choice !== 'none' && last.role !== 'tool')
      return goodReply(body);
    if (!markupSent) { // A model that ignores the instruction and writes a tool call as text.
      markupSent = true;
      return Response.json({model: body.model, choices: [{message: {role: 'assistant', content: '<tool_call>{"name":"read_file"}</tool_call>'}, finish_reason: 'stop'}]});
    }
    return Response.json({model: body.model, choices: [{message: {role: 'assistant', content: 'build.log:2 ERROR E42 disk full'}, finish_reason: 'stop'}]});
  });
  process.env.SIDEKICK_WORKER_ROUNDS = '3';
  t.after(() => { delete process.env.SIDEKICK_WORKER_ROUNDS; });
  const result = await worker.delegate({task: 'First error?', files: ['build.log', 'build.log'], onlyRoute: 'nemotron'});
  assert.equal(result.status, 'completed', JSON.stringify(result.attempts));
  assert.match(result.answer, /E42/);
  const answerRounds = bodies.filter(b => b.tool_choice === 'none');
  assert.ok(answerRounds.length >= 1);
  assert.ok(answerRounds.every(b => Array.isArray(b.tools) && b.max_tokens > 1000));
});
test('repeated ERNIE tool markup cannot complete a delegation', async t => {
  const worker = await freshWorker('ernie-text-tool-call');
  let finalRequests = 0;
  withFetch(t, async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.tool_choice !== 'none' && body.messages.at(-1).role !== 'tool') return goodReply(body);
    if (body.tool_choice === 'none') finalRequests++;
    const content = '<ernie:tool_call>\n<invoke name="search_text"></invoke>\n</ernie:tool_call>';
    return Response.json({model:body.model, choices:[{message:{role:'assistant', content}, finish_reason:'stop'}]});
  });
  const result = await worker.delegate({task:'First error?', files:['build.log'], onlyRoute:'nemotron'});
  assert.ok(finalRequests >= 1);
  assert.equal(result.status, 'unavailable');
  assert.ok(!result.answer);
});

test('the OpenCode worker runs standalone in a folder with only the authorized inputs and a deny-all config', async t => {
  const fakeDir = path.join(root, 'fake-opencode');
  await mkdir(fakeDir, {recursive: true});
  const report = path.join(fakeDir, 'report.json');
  // Fake CLI: records what it was given, then emits OpenCode-style JSON events.
  await writeFile(path.join(fakeDir, 'fake.mjs'), `${openCodeHelp}import {readdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
const args=process.argv.slice(2);
const cfg=JSON.parse(readFileSync('opencode.json','utf8'));
writeFileSync(${JSON.stringify(report)}, JSON.stringify({args, files: readdirSync('.'), inputs: readdirSync('inputs').sort().map(n=>readFileSync('inputs/'+n,'utf8')), cwd: realpathSync(process.cwd()), home: process.env.HOME, resolvedHome: realpathSync(process.env.HOME), dataHome: process.env.XDG_DATA_HOME, inheritedKey: Boolean(process.env.SIDEKICK_GROQ_FREE_KEY), cfg}));
const e=o=>console.log(JSON.stringify(o));
e({type:'step_start'}); e({type:'tool_use',part:{tool:'read'}}); e({type:'step_finish',part:{reason:'tool-calls',cost:0,tokens:{input:10,output:args.at(-1).includes('partial usage')?undefined:2,cache:{read:12,write:0}}}});
if(args.at(-1).includes('fail after step')) {e({type:'tool_use',part:{tool:'grep',state:{status:'error'}}});e({type:'error',error:{message:'synthetic failure'}});process.exitCode=1;} else {
e({type:'step_start'}); e({type:'text',part:{text:'inputs/1.txt:2 ERROR E42 disk full'}}); process.stdout.write(JSON.stringify({type:'step_finish',part:{reason:'stop',cost:args.at(-1).includes('final charge')?0.125:args.at(-1).includes('partial usage')?undefined:0,tokens:{input:5,output:3,cache:{read:4,write:'unknown'}}}}));}`);
  const bin = path.join(fakeDir, 'fake.mjs');
  process.env.SIDEKICK_OPENCODE_BIN = bin;
  process.env.SIDEKICK_OPENCODE_CLI = '1';
  t.after(() => { delete process.env.SIDEKICK_OPENCODE_BIN; process.env.SIDEKICK_OPENCODE_CLI = '0'; });
  await writeFile(path.join(root, 'secret-notes.txt'), 'do not send');
  await writeFile(path.join(root, 'opencode.json'), 'project data');
  const worker = await freshWorker('opencode-cli');
  const result = await worker.delegate({task: 'First error?', files: ['build.log','opencode.json'], onlyRoute: 'oc-deepseek'});
  assert.equal(result.status, 'completed', JSON.stringify(result.attempts));
  assert.match(result.answer, /E42/);
  const seen = JSON.parse(await (await import('node:fs/promises')).readFile(report, 'utf8'));
  assert.match(seen.args.at(-1), /only valid JSON matching the requested structure/);
  assert.ok(seen.args.includes('--standalone'), 'private server so our config applies');
  assert.equal(seen.args[seen.args.indexOf('--agent') + 1], 'sidekick');
  assert.deepEqual(seen.files.sort(), ['inputs', 'opencode.json'], 'only authorized inputs are copied');
  assert.ok(seen.inputs.includes('project data'));
  assert.deepEqual(result.sourceLines,[{file:'build.log',line:2,text:'ERROR E42 disk full'}]);
  assert.equal(seen.inheritedKey, false);
  assert.equal(seen.resolvedHome, path.join(path.dirname(seen.cwd), 'profile'));
  assert.equal(seen.dataHome, seen.home);
  assert.equal((await import('node:fs')).existsSync(seen.home), false);
  assert.equal(seen.cfg.permission.bash, 'deny');
  assert.equal(seen.cfg.permission.external_directory, 'deny');
  assert.equal(seen.cfg.agent.sidekick.tools.bash, false);
  assert.equal(seen.cfg.agent.sidekick.tools.execute, false);
  assert.equal((await import('node:fs')).existsSync(seen.cwd), false, 'temporary folder removed');
  assert.equal(result.attempts.at(-1).inputTokens, 15);
  assert.equal(result.attempts.at(-1).modelIdentitySource,'requested_route');
  assert.equal(result.attempts.at(-1).openCodeReportedCost,0);
  const {createJobs}=await import('./jobs.mjs');
  const jobs=createJobs(worker.delegate);
  const args={task:'First error? partial usage',files:['build.log'],onlyRoute:'oc-deepseek'};
  const partial=await jobs.delegate(args);
  assert.equal(partial.attempts[0].usageComplete,false);
  assert.equal(partial.attempts[0].openCodeReportedCost,null);
  assert.deepEqual(partial.attempts[0].openCodeCache,{read:{tokens:16,reportedSteps:2},write:{tokens:0,reportedSteps:1}});
  assert.deepEqual(jobs.session_usage().total,{responses:2,inputTokens:15,outputTokens:3,inputReportedResponses:2,outputReportedResponses:1,incompleteResponses:1});
  const failed=await jobs.delegate({...args,task:'partial usage; fail after step'});
  assert.equal(failed.status,'unavailable');
  assert.equal(failed.attempts[0].inputTokens,10);
  assert.deepEqual(failed.attempts[0].openCodeCache,{read:{tokens:12,reportedSteps:1},write:{tokens:0,reportedSteps:1}});
  assert.deepEqual(failed.attempts[0].tools,['read']);
  assert.deepEqual(jobs.session_usage().total,{responses:3,inputTokens:25,outputTokens:3,inputReportedResponses:3,outputReportedResponses:1,incompleteResponses:2});
  const charged=await jobs.delegate({...args,task:'final charge'});
  assert.equal(charged.status,'unavailable');
  assert.equal(charged.attempts[0].reason,'paid_usage_reported');
  assert.equal(charged.attempts[0].openCodeReportedCharge,0.125);
  assert.equal(charged.attempts[0].inputTokens,15);
  const blocked=await jobs.delegate({...args,task:'check blocked route'});
  assert.equal(blocked.attempts[0].error,'blocked_until_reset');

  await worker.resetCooldown('oc-deepseek');
  const controller=new AbortController();
  await assert.rejects(worker.delegate({...args,task:'final charge'},{
    signal:controller.signal,onUsage(_platform,_model,inputTokens) {
      if(inputTokens===5) controller.abort();
    }
  }),{name:'AbortError'});
  const records=(await readFile(process.env.SIDEKICK_MEMORY,'utf8')).trim().split('\n').map(JSON.parse);
  const saved=records.findLast(row=>row.kind==='route_cancelled');
  assert.equal(saved.reason,'paid_usage_reported');
  assert.equal(saved.openCodeReportedCharge,0.125);
  const restarted=await import('./worker.mjs?fixture=cancelled-charge-restart');
  assert.ok((await restarted.catalog()).find(row=>row.id==='oc-deepseek').blockedUntilReset);
  assert.deepEqual(saved.openCodeCache,{read:{tokens:16,reportedSteps:2},write:{tokens:0,reportedSteps:1}});

});
test('OpenCode terminal ranges quote each cited inventory row', async t => {
  const bin = path.join(root, 'inventory-opencode.mjs');
  const events = [
    {type:'tool_use',part:{tool:'read'}},
    {type:'text',part:{text:'The range is 7 to 10 (inputs/1.txt:1\u20133).'}},
    {type:'step_finish',part:{reason:'stop',cost:0,tokens:{input:10,output:3}}}
  ];
  await writeFile(bin, openCodeHelp + 'for (const e of ' + JSON.stringify(events) + ') console.log(JSON.stringify(e));');
  const before = process.env.SIDEKICK_OPENCODE_BIN;
  const enabled = process.env.SIDEKICK_OPENCODE_CLI;
  process.env.SIDEKICK_OPENCODE_BIN = bin;
  process.env.SIDEKICK_OPENCODE_CLI = '1';
  t.after(() => {
    if (before === undefined) delete process.env.SIDEKICK_OPENCODE_BIN;
    else process.env.SIDEKICK_OPENCODE_BIN = before;
    if (enabled === undefined) delete process.env.SIDEKICK_OPENCODE_CLI;
    else process.env.SIDEKICK_OPENCODE_CLI = enabled;
  });
  const worker = await freshWorker('opencode-terminal-range');
  const rows = ['Fleet: 10', 'Category A: 7', 'Category B: 6', 'Identities stay local'];
  const result = await worker.delegate({task:'Check the inventory bounds',terminalOutput:rows.join('\n'),onlyRoute:'oc-nemotron'});
  assert.equal(result.status, 'completed', JSON.stringify(result.attempts));
  assert.equal(result.answer, 'The range is 7 to 10 (<terminal>:1\u20133).');
  assert.deepEqual(result.sourceLines,rows.slice(0,3).map((text,i)=>({file:'<terminal>',line:i+1,text})));
});

test('OpenCode restores JSON citations without changing numeric literals', async t => {
  const {runCliWorker} = await import('./cli-worker.mjs');
  const bin = path.join(root, 'json-citation-opencode.mjs');
  const previous = process.env.SIDEKICK_OPENCODE_BIN;
  process.env.SIDEKICK_OPENCODE_BIN = bin;
  t.after(() => {
    if (previous === undefined) delete process.env.SIDEKICK_OPENCODE_BIN;
    else process.env.SIDEKICK_OPENCODE_BIN = previous;
  });
  const name = 'folder\\source "A".txt';
  const body = '{"citation":"inputs/1.txt:3","count":9007199254740993}';
  const wrappers = [s => s,
    ...[['```json','```'],['```','```'],['~~~JSON','~~~'],['````json','`````']]
      .map(([open,close]) => s => [open,s,close].join('\r\n'))];
  for (const wrap of wrappers) {
    const events = [{type:'text',part:{text:wrap(body)}},{type:'step_finish',part:{reason:'stop'}}];
    await writeFile(bin, openCodeHelp + 'for (const e of ' + JSON.stringify(events) + ') console.log(JSON.stringify(e));');
    const result = await runCliWorker({model:'fixture',task:'Return JSON',items:[[name,'fixture']]});
    assert.equal(result.answer,wrap(body.replace('"inputs/1.txt:3"',JSON.stringify(name + ':3'))));
  }
});

test('OpenCode classifies provider error events by status and diagnostic fields', async t => {
  const {runCliWorker} = await import('./cli-worker.mjs');
  const bin = path.join(root, 'error-opencode.mjs');
  await writeFile(bin, openCodeHelp + "const error=JSON.parse(process.argv.at(-1).split(String.fromCharCode(10))[0]); console.log(JSON.stringify({type:'error',error}));");
  const previous = process.env.SIDEKICK_OPENCODE_BIN;
  process.env.SIDEKICK_OPENCODE_BIN = bin;
  t.after(() => {
    if (previous === undefined) delete process.env.SIDEKICK_OPENCODE_BIN;
    else process.env.SIDEKICK_OPENCODE_BIN = previous;
  });
  for (const [event, reason] of [
    [{data:{statusCode:429, message:'temporarily unavailable'}}, 'rate_limited'],
    [{data:{message:'Failed to generate response'}, rateLimitRemaining:10}, 'upstream_error'],
    [{data:{statusCode:503, message:'Service Unavailable'}}, 'upstream_error'],
    [{data:{statusCode:404, message:'Model example not found'}}, 'model_unavailable'],
    [{data:{message:'context limit exceeded: 200000 tokens'}}, 'context_too_large'],
    [{message:'Quota exhausted'}, 'rate_limited']
  ]) {
    await assert.rejects(runCliWorker({model:'fixture',task:JSON.stringify(event),items:[]}),
      error => error.reason === reason && error.message.includes(event.data?.message ?? event.message));
  }
});
test('an OpenCode quota response cools only that route across jobs', async t => {
  const bin = path.join(root, 'limited-opencode.mjs');
  const marker = path.join(root, 'limited-opencode-runs');
  await writeFile(bin, openCodeHelp + "import {appendFileSync} from 'node:fs'; appendFileSync("+JSON.stringify(marker)+",'run');"+
    "console.log(JSON.stringify({type:'error',error:{data:{statusCode:429,responseHeaders:{'Retry-After':'120'}}}}));");
  const previous = process.env.SIDEKICK_OPENCODE_BIN;
  process.env.SIDEKICK_OPENCODE_BIN = bin;
  process.env.SIDEKICK_OPENCODE_CLI = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.SIDEKICK_OPENCODE_BIN;
    else process.env.SIDEKICK_OPENCODE_BIN = previous;
    process.env.SIDEKICK_OPENCODE_CLI = '0';
  });
  const worker = await freshWorker('opencode-quota');
  const task = {task:'Find the error', files:['build.log']};
  const start = Date.now();
  const first = await worker.delegate({...task, onlyRoute:'oc-deepseek'});
  const attempt = first.attempts[0];
  assert.equal(attempt.reason,'rate_limited');
  assert.equal(attempt.cooldownBasis,'retry-after');
  assert.ok(attempt.cooldown >= start+120000 && attempt.cooldown <= Date.now()+120000);
  const again = await worker.delegate({...task, onlyRoute:'oc-deepseek'});
  assert.equal(again.reasonCode,'retry_after_reset');
  assert.equal(again.attempts[0].error,'cooldown');
  assert.equal(again.retryAt,first.retryAt);
  const restarted = await freshWorker('opencode-quota');
  const persisted = await restarted.delegate({...task, onlyRoute:'oc-deepseek'});
  assert.equal(persisted.attempts[0].error,'cooldown');
  assert.equal(persisted.retryAt,first.retryAt);
  withFetch(t, async (url,opts) => goodReply(JSON.parse(opts.body)));
  const other = await worker.delegate({...task, prefer:'groq'});
  assert.equal(other.served.provider,'groq');
  assert.equal(await (await import('node:fs/promises')).readFile(marker,'utf8'),'run');
  await writeFile(bin,openCodeHelp + "console.log(JSON.stringify({type:'error',error:{data:{statusCode:429}}}));");
  const beforeRecheck = Date.now();
  const noHeader = await restarted.delegate({...task, onlyRoute:'oc-nemotron'});
  const recheck = noHeader.attempts[0];
  assert.equal(recheck.cooldownBasis,'provider-recheck');
  assert.ok(recheck.cooldown >= beforeRecheck+60000 && recheck.cooldown <= Date.now()+60000);
});
test('replayed tool-call messages carry string content, and tool_choice is omitted where unsupported', async t => {
  const worker = await freshWorker('message-shape');
  process.env.SIDEKICK_COHERE_FREE_KEY = 'synthetic-cohere';
  t.after(() => { delete process.env.SIDEKICK_COHERE_FREE_KEY; });
  const bodies = [];
  withFetch(t, async (url, opts) => {
    const body = JSON.parse(opts.body);
    bodies.push(body);
    const last = body.messages.at(-1);
    const message = last.role !== 'tool'
      ? {role: 'assistant', content: null, tool_calls: [{id: 'c1', type: 'function', function: {name: 'read_file', arguments: JSON.stringify({file: 'build.log'})}}]}
      : {role: 'assistant', content: 'build.log:2 ERROR E42 disk full'};
    return Response.json({model: body.model, choices: [{message, finish_reason: 'stop'}]});
  });
  const result = await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'cohere-command'});
  assert.equal(result.status, 'completed', JSON.stringify(result.attempts));
  const replayed = bodies.at(-1).messages.find(m => m.role === 'assistant' && m.tool_calls);
  assert.equal(replayed.content, '');
  assert.ok(bodies.every(b => !('tool_choice' in b)), 'Cohere rejects tool_choice');
});
test('reset clears a recorded cooldown such as a consent wait', async t => {
  const worker = await freshWorker('reset-cooldown');
  process.env.SIDEKICK_UNOROUTER_FREE_KEY = 'synthetic-uno';
  t.after(() => { delete process.env.SIDEKICK_UNOROUTER_FREE_KEY; });
  withFetch(t, async () => Response.json({error: {code: 'consent_required'}}, {status: 403}));
  await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'uno-minimax'});
  const before = (await worker.catalog()).find(r => r.id === 'uno-minimax').cooldownUntil;
  assert.ok(before > Date.now() + 3600000);
  await new Promise(r => setTimeout(r, 5));
  await worker.resetCooldown('uno-minimax');
  assert.equal((await worker.catalog()).find(r => r.id === 'uno-minimax').cooldownUntil, 0);
  await assert.rejects(worker.resetCooldown('no-such-route'), /Unknown route/);
});
test('Ollama requires numeric weight metadata and an explicit tools capability', async t => {
  const {inspectLocalModel} = await import('./ollama.mjs');
  let metadata;
  t.mock.method(globalThis, 'fetch', async () => Response.json(metadata));
  for (const count of ['1500000000', true, [1], 0, -1, 1.5]) {
    metadata = {model_info:{'general.parameter_count':count}, capabilities:['tools']};
    await assert.rejects(inspectLocalModel('fixture:alias'), /locally installed model weights/);
  }
  metadata = {model_info:{'general.parameter_count':1500000000}, capabilities:'no-tools'};
  await assert.rejects(inspectLocalModel('fixture:alias'), /does not advertise tool calls/);
  metadata.capabilities = ['tools', 'vision'];
  assert.deepEqual(await inspectLocalModel('fixture:alias'), ['text','code','tools','vision']);
});

test('a selected Ollama worker stays on loopback, reads evidence and rejects a cloud alias', async t => {
  const tag = 'fixture:local';
  const old = process.env.SIDEKICK_OLLAMA_MODEL;
  process.env.SIDEKICK_OLLAMA_MODEL = tag;
  t.after(() => { if (old === undefined) delete process.env.SIDEKICK_OLLAMA_MODEL; else process.env.SIDEKICK_OLLAMA_MODEL = old; });
  let starting = true;
  let remote = false;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const {pathname,origin} = new URL(url);
    assert.equal(origin, 'http://127.0.0.1:11434');
    assert.equal(options.redirect, 'error');
    if (pathname === '/api/show' && starting) return new Response(null,{status:503});
    if (pathname === '/api/show') return Response.json({
      capabilities:['completion','tools'], model_info:{'general.parameter_count':1500000000},
      ...(remote ? {remote_host:'https://example.invalid'} : {})
    });
    assert.equal(pathname, '/v1/chat/completions');
    assert.equal(new Headers(options.headers).has('authorization'), false);
    const {model,messages} = JSON.parse(options.body);
    calls++;
    const evidence = messages.find(m => m.role === 'tool');
    const message = evidence ? {role:'assistant',content:evidence.content} : {role:'assistant',tool_calls:[{
      id:'capture',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}
    }]};
    return Response.json({model,choices:[{message,finish_reason:evidence?'stop':'tool_calls'}], usage:{prompt_tokens:10,completion_tokens:5}});
  });
  const worker = await freshWorker('ollama');
  assert.ok(!worker.routes.some(r=>r.id==='ollama'));
  starting=false;
  const args = {task:'Read the code',terminalOutput:'code 777',onlyRoute:'ollama',confidential:true};
  const result = await worker.delegate(args);
  assert.equal(result.served?.model, tag);
  assert.match(result.answer, /777/);
  remote = true;
  const refused = await worker.delegate(args);
  assert.equal(refused.status,'unavailable');
  assert.equal(calls,2);
});

test('Antigravity rejects missing reads and handles depleted plan quota',async()=>{
  const {parseAccountRun}=await import('./bin/antigravity-worker.mjs');
  const result=JSON.stringify({event:'result',result:{status:'SUCCESS',response:'unverified'}});
  assert.throws(()=>parseAccountRun(result,'',true,true),/no verified file read/);
  const limited=JSON.stringify({event:'result',result:{status:'ERROR',error:'RESOURCE_EXHAUSTED'}});
  assert.throws(()=>parseAccountRun(limited,'',false,true),e=>e.reason==='rate_limited' && e.cooldown>Date.now());
});
test('a pinned OpenCode route explains an explicit opt-out separately from a missing CLI', async t => {
  const keys = ['SIDEKICK_OPENCODE_CLI', 'SIDEKICK_OPENCODE_BIN', 'PATH', 'HOME', 'USERPROFILE', 'LOCALAPPDATA'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => { for (const key of keys) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; });
  const home = path.join(root, 'opencode-state-home');
  await mkdir(home, {recursive: true});
  const installed = path.join(home, 'opencode.mjs');
  await writeFile(installed, 'process.exit(1);');
  // No PATH entries and an empty profile, so only SIDEKICK_OPENCODE_BIN can locate a CLI.
  Object.assign(process.env, {PATH: '', HOME: home, USERPROFILE: home, LOCALAPPDATA: home});
  const pinned = worker => worker.delegate({onlyRoute: 'oc-nemotron', task: 'Find a marker', terminalOutput: 'fixture'});

  // Installed but explicitly turned off: name the setting, never advise installing.
  Object.assign(process.env, {SIDEKICK_OPENCODE_CLI: '0', SIDEKICK_OPENCODE_BIN: installed});
  const off = await pinned(await freshWorker('opencode-disabled'));
  assert.equal(off.status, 'unavailable');
  assert.equal(off.reasonCode, 'route_disabled');
  assert.deepEqual(off.attempts, []);
  assert.match(off.reason, /turned off by SIDEKICK_OPENCODE_CLI=0\. Remove that setting to use route oc-nemotron/);
  assert.doesNotMatch(off.reason, /Install|not found/);

  // Enabled but no binary anywhere: say it is missing, without blaming the setting.
  Object.assign(process.env, {SIDEKICK_OPENCODE_CLI: '1', SIDEKICK_OPENCODE_BIN: path.join(home, 'missing-opencode')});
  const missing = await pinned(await freshWorker('opencode-missing'));
  assert.equal(missing.status, 'unavailable');
  assert.equal(missing.reasonCode, 'route_disabled');
  assert.deepEqual(missing.attempts, []);
  assert.match(missing.reason, /OpenCode CLI not found\. Install it, or set SIDEKICK_OPENCODE_BIN to its path, to use route oc-nemotron/);
  assert.doesNotMatch(missing.reason, /SIDEKICK_OPENCODE_CLI=0/);
});
test('a follow-up on an exactly pinned hosted route stays on that route when the provider fails', async t => {
  const worker = await freshWorker('pinned-follow-up');
  const {createJobs} = await import('./jobs.mjs');
  const jobs = createJobs(worker.delegate);
  const hosts = [];
  let groqDown = false;
  withFetch(t, async (url, options) => {
    const host = new URL(url).hostname;
    hosts.push(host);
    if (host === 'api.groq.com' && groqDown) return new Response('{"error":{"code":"rate_limit_exceeded"}}', {status: 429});
    return goodReply(JSON.parse(options.body));
  });
  const first = await jobs.delegate({task: 'Find the error', files: ['build.log'], onlyRoute: 'groq', compact: false});
  assert.equal(first.status, 'completed');
  assert.equal(first.served.provider, 'groq');
  assert.ok(hosts.length > 0 && hosts.every(h => h === 'api.groq.com'));

  // The provider fails on the follow-up; another configured route (NVIDIA) would answer, but must not be used.
  groqDown = true;
  hosts.length = 0;
  const question = {delegationId: first.delegationId, afterTurn: first.turn, task: 'Which line has the error?'};
  const handle = jobs.follow_up(question);
  const second = await jobs.wait({...handle, compact: false});
  assert.equal(second.turn, 2);
  assert.equal(second.status, 'unavailable');
  assert.equal(second.onlyRoute, 'groq');
  assert.ok(second.attempts.length > 0 && second.attempts.every(a => a.platform === 'groq' || a.route === 'groq'));
  assert.ok(second.attempts.some(a => a.reason === 'rate_limited'));
  assert.ok(hosts.every(h => h === 'api.groq.com'), hosts.join(', '));

  // A lost-response replay returns the retained turn without another provider request.
  const requests = hosts.length;
  assert.deepEqual(jobs.follow_up(question).turn, 2);
  assert.equal(hosts.length, requests);
  // The constraint cannot be dropped or changed on a later turn.
  assert.throws(() => jobs.follow_up({...question, afterTurn: 2, onlyRoute: 'nemotron'}), /Start a new delegation/);
});
test('compact receipts name the earliest retry time, its route and whether the provider sent it', async t => {
  const worker = await freshWorker('retry-visibility');
  const {createJobs} = await import('./jobs.mjs');
  const jobs = createJobs(worker.delegate);
  const nvidiaRoutes = new Set(worker.routes.filter(r => r.platform === 'nvidia').map(r => r.profile));
  // Groq sends Retry-After: 120 s; NVIDIA sends a bare 429, so its time is Minions' 60 s recheck estimate.
  withFetch(t, async url => new URL(url).hostname === 'api.groq.com'
    ? new Response('{}', {status: 429, headers: {'retry-after': '120'}})
    : new Response('{}', {status: 429}));
  const seconds = iso => (Date.parse(iso) - Date.now()) / 1000;
  const check = (result, skipped) => {
    assert.equal(result.reasonCode, 'retry_after_reset');
    assert.ok(seconds(result.retryAt) > 50 && seconds(result.retryAt) <= 60, result.retryAt);
    assert.ok(nvidiaRoutes.has(result.retryAtRoute), result.retryAtRoute);
    assert.equal(result.retryAtBasis, 'provider-recheck');
    assert.match(result.reason, /does not promise restored quota/);
    for (const attempt of result.attempts) {
      if (skipped) assert.equal(attempt.error, 'cooldown');
      assert.equal(attempt.cooldownBasis, nvidiaRoutes.has(attempt.route) ? 'provider-recheck' : 'retry-after', attempt.route);
    }
  };
  const first = await jobs.delegate({task: 'Find the error', files: ['build.log'], compact: true});
  check(first, false);
  // The immediate next request skips every cooling route and still reports the same time and its basis.
  const second = await jobs.delegate({task: 'Find the error again', files: ['build.log'], compact: true});
  check(second, true);
  assert.equal(second.retryAt, first.retryAt);
  assert.equal(second.retryAtRoute, first.retryAtRoute);
  // Pinned to the route that sent Retry-After, the receipt reports that provider time.
  const pinned = await jobs.delegate({task: 'Find the error', files: ['build.log'], onlyRoute: 'groq', compact: true});
  assert.equal(pinned.retryAtRoute, 'groq');
  assert.equal(pinned.retryAtBasis, 'retry-after');
  assert.ok(seconds(pinned.retryAt) > 110 && seconds(pinned.retryAt) <= 120, pinned.retryAt);
});
test('retry receipts use selectable route IDs and keep a 30-day Retry-After exactly', async t => {
  const saved = {groq: process.env.SIDEKICK_GROQ_FREE_KEY, nvidia: process.env.SIDEKICK_NVIDIA_FREE_KEY};
  t.after(() => {
    process.env.SIDEKICK_GROQ_FREE_KEY = saved.groq; process.env.SIDEKICK_NVIDIA_FREE_KEY = saved.nvidia;
    delete process.env.SIDEKICK_CEREBRAS_FREE_KEY;
  });
  // Cerebras routes have a profile name that differs from the route ID the parent can select.
  delete process.env.SIDEKICK_GROQ_FREE_KEY; delete process.env.SIDEKICK_NVIDIA_FREE_KEY;
  process.env.SIDEKICK_CEREBRAS_FREE_KEY = 'synthetic-cerebras';
  const worker = await freshWorker('retry-route-ids');
  const route = worker.routes.find(r => r.id === 'cerebras-gptoss');
  assert.notEqual(route.profile, route.id);
  const {createJobs} = await import('./jobs.mjs');
  const jobs = createJobs(worker.delegate);
  // Thirty days requested; the provider's minimum wait is kept, not shortened.
  let calls = 0;
  withFetch(t, async () => { calls++; return new Response('{}', {status: 429, headers: {'retry-after': String(30 * 24 * 3600)}}); });
  const hours = iso => (Date.parse(iso) - Date.now()) / 3600000;
  for (const label of ['first', 'skipped']) {
    const result = await jobs.delegate({task: 'Find the error', files: ['build.log'], onlyRoute: route.id, compact: true});
    assert.equal(result.reasonCode, 'retry_after_reset', label);
    assert.equal(result.retryAtRoute, route.id, label);
    assert.equal(result.attempts[0].route, route.profile, label);
    assert.equal(result.retryAtBasis, 'retry-after', label);
    assert.ok(hours(result.retryAt) > 719.9 && hours(result.retryAt) <= 720, label + ' ' + result.retryAt);
    if (label === 'skipped') assert.equal(result.attempts[0].error, 'cooldown');
  }
  assert.equal(calls, 1, 'the skipped call never reached the provider');
});
test('the catalog takes the cooldown basis from the record that sets the time', async () => {
  const now = Date.now();
  const iso = ms => new Date(ms).toISOString();
  const memory = 'cooldown-basis-memory';
  process.env.SIDEKICK_MEMORY = path.join(root, memory);
  const records = [
    // groq: an older provider time is superseded by a longer record that carries no basis.
    {route: 'groq', model: 'openai/gpt-oss-120b', time: iso(now - 1000), cooldown: now + 60000, cooldownBasis: 'retry-after'},
    {route: 'groq', model: 'openai/gpt-oss-120b', time: iso(now - 500), cooldown: now + 120000},
    // laguna: a 30-day Retry-After saved by this release is a provider minimum and is honored in full.
    {route: 'laguna', time: iso(now - 1000), cooldown: now + 30 * 86400000, cooldownBasis: 'retry-after', providerDeadline: true},
    // uno-gptoss: an unmarked older 30-day record keeps its stored time; its provenance is uncertain.
    {route: 'sidekick-uno-gptoss', time: iso(now - 1000), cooldown: now + 30 * 86400000, cooldownBasis: 'retry-after'},
    // nemotron: an inferred recheck is still bounded to six hours.
    {route: 'nemotron', time: iso(now - 1000), cooldown: now + 30 * 86400000, cooldownBasis: 'provider-recheck'},
    // cohere-command: a gateway recheck is bounded the same way.
    {route: 'sidekick-cohere-command', time: iso(now - 1000), cooldown: now + 30 * 86400000, cooldownBasis: 'gateway-recheck'},
    // An unmarked six-hour record is not proof of truncation: the header may really have said six hours.
    {route: 'sidekick-cerebras-gptoss', time: iso(now - 1000), cooldown: now - 1000 + 6 * 3600000, cooldownBasis: 'retry-after'},
    // Only a record saved as capped is known to have been shortened.
    {route: 'sidekick-cerebras-qwen', time: iso(now - 1000), cooldown: now + 3 * 86400000, cooldownBasis: 'retry-after-capped'},
    // A six-hour header saved by this release carries the marker and stays an exact provider time.
    {route: 'sidekick-cf-gptoss', time: iso(now - 1000), cooldown: now - 1000 + 6 * 3600000, cooldownBasis: 'retry-after', providerDeadline: true},
    // deepseek (anonymous): a legacy record with a far longer timestamp is limited to a one-minute recheck.
    {route: 'sidekick-ovh-ds', time: iso(now - 1000), cooldown: now + 30000, cooldownBasis: 'retry-after'},
    {route: 'sidekick-ovh-ds', time: iso(now - 500), cooldown: now + 30 * 86400000, requests: 2}
  ];
  const worker = await freshWorker(memory);
  const routes = worker.routes;
  for (const record of records) record.model ??= routes.find(r => r.profile === record.route).model;
  await writeFile(process.env.SIDEKICK_MEMORY, records.map(r => JSON.stringify(r)).join('\n') + '\n');
  const catalog = await worker.catalog();
  const of = id => catalog.find(r => r.id === id);
  assert.equal(of('groq').cooldownBasis, 'unknown');
  assert.ok(Math.abs(of('groq').cooldownUntil - (now + 120000)) < 5);
  assert.equal(of('laguna').cooldownBasis, 'retry-after');
  assert.equal(of('laguna').cooldownUntil, now + 30 * 86400000);
  for (const id of ['nemotron', 'cohere-command']) {
    assert.equal(of(id).cooldownUntil, now - 1000 + 6 * 3600000, id);
    assert.match(of(id).cooldownBasis, /recheck$/, id);
  }
  assert.equal(of('uno-gptoss').cooldownBasis, 'retry-after-legacy');
  assert.equal(of('uno-gptoss').cooldownUntil, now + 30 * 86400000);
  assert.equal(of('cerebras-gptoss').cooldownBasis, 'retry-after-legacy');
  assert.equal(of('cerebras-gptoss').cooldownUntil, now - 1000 + 6 * 3600000);
  assert.equal(of('cerebras-qwen').cooldownBasis, 'retry-after-truncated');
  assert.equal(of('cerebras-qwen').cooldownUntil, now + 3 * 86400000);
  assert.equal(of('cf-gptoss').cooldownBasis, 'retry-after');
  assert.equal(of('deepseek').cooldownBasis, 'legacy-recheck');
  assert.ok(of('deepseek').cooldownUntil - now <= 60000 && of('deepseek').cooldownUntil > now + 30000);
});
test('image bytes reach only routes whose current capabilities include vision', async t => {
  await writeFile(path.join(root, 'panel.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  // Gemini adds two more vision routes beside groq-vision; groq and nemotron are text-only.
  process.env.SIDEKICK_GEMINI_FREE_KEY = 'synthetic-gemini';
  t.after(() => { delete process.env.SIDEKICK_GEMINI_FREE_KEY; });
  const worker = await freshWorker('vision-eligibility');
  const route = id => worker.routes.find(r => r.id === id);
  const sent = [];
  let onGroqVision;
  withFetch(t, async (url, opts) => {
    const body = JSON.parse(opts.body);
    const image = JSON.stringify(body.messages).includes('data:image/');
    sent.push({model: body.model, image});
    if (body.model === route('groq-vision').model && onGroqVision) {
      await onGroqVision();
      return Response.json({}, {status: 429, headers: {'Retry-After': '120'}});
    }
    return Response.json({model: body.model, choices: [{message: {role: 'assistant', content: 'red'}, finish_reason: 'stop'}], usage: {prompt_tokens: 3, completion_tokens: 1}});
  });
  const visionModels = new Set(worker.routes.filter(r => r.capabilities.includes('vision')).map(r => r.model));
  const imageTo = () => sent.filter(s => s.image).map(s => s.model);
  // Automatic routing and a text-only prefer both stay on vision routes.
  for (const prefer of [undefined, 'groq']) {
    const result = await worker.delegate({task: 'Colors?', images: ['panel.png'], prefer, nativeFallback: false});
    assert.equal(result.status, 'completed', String(prefer));
    assert.ok(visionModels.has(result.served.model), String(prefer));
  }
  assert.ok(sent.length > 0 && imageTo().every(m => visionModels.has(m)), JSON.stringify(sent));
  assert.ok(!sent.some(s => s.model === route('groq').model));
  // An exact text-only route is refused before any request.
  const before = sent.length;
  const pinned = await worker.delegate({task: 'Colors?', images: ['panel.png'], onlyRoute: 'groq'});
  assert.equal(pinned.reasonCode, 'capability_mismatch', JSON.stringify(pinned));
  assert.deepEqual(pinned.missingCapabilities, ['vision']);
  assert.equal(sent.length, before);
  // A capability note recorded while this delegation runs removes vision from the remaining candidates.
  const others = [...new Set(worker.routes.filter(r => r.id !== 'groq-vision' && r.capabilities.includes('vision')).map(r => r.id))];
  onGroqVision = async () => {
    onGroqVision = null;
    for (const id of others) await worker.remember({model: id, capability: 'vision', supported: false, source: route(id).source});
  };
  sent.length = 0;
  const changed = await worker.delegate({task: 'Colors?', images: ['panel.png'], prefer: 'groq-vision', nativeFallback: false});
  assert.ok(others.length >= 2, others.join());
  assert.notEqual(changed.status, 'completed');
  assert.deepEqual(imageTo(), [route('groq-vision').model], JSON.stringify(changed.attempts));
  const withdrawn = changed.attempts.filter(a => a.error === 'capability_mismatch');
  assert.ok(withdrawn.length >= 2, JSON.stringify(changed.attempts));
  for (const a of withdrawn) assert.deepEqual(a.missingCapabilities, ['vision']);
});
// Retry timing when cooling routes are mixed with routes that cannot take this input.
async function visionWithdrawalRun(t, memory, retryAfter) {
  await writeFile(path.join(root, 'panel.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  process.env.SIDEKICK_GEMINI_FREE_KEY = 'synthetic-gemini';
  t.after(() => { delete process.env.SIDEKICK_GEMINI_FREE_KEY; });
  const worker = await freshWorker(memory);
  const route = id => worker.routes.find(r => r.id === id);
  const others = worker.routes.filter(r => r.id !== 'groq-vision' && r.capabilities.includes('vision')).map(r => r.id);
  const calls = new Map();
  let withdraw = true;
  withFetch(t, async (url, opts) => {
    const {model} = JSON.parse(opts.body);
    calls.set(model, (calls.get(model) ?? 0) + 1);
    if (model === route('groq-vision').model && withdraw) {
      withdraw = false;
      for (const id of others) await worker.remember({model: id, capability: 'vision', supported: false, source: route(id).source});
    }
    // A list gives one Retry-After per call to the same model; the last value repeats.
    const headers = [retryAfter].flat();
    return new Response('{}', {status: 429, headers: {'retry-after': headers[Math.min(calls.get(model), headers.length) - 1]}});
  });
  const {createJobs} = await import('./jobs.mjs');
  const result = await createJobs(worker.delegate).delegate({task: 'Colors?', images: ['panel.png'], prefer: 'groq-vision', nativeFallback: false, compact: true});
  return {result, calls, groqVision: route('groq-vision').model, others: others.map(id => route(id).model)};
}
test('a route withdrawn mid-delegation does not cancel the short wait or hide retryAt', async t => {
  // groq-vision first asks for 1 s, then for 120 s after the short wait; the Gemini routes lose vision meanwhile.
  const {result, calls, groqVision, others} = await visionWithdrawalRun(t, 'withdrawn-short', ['1', '120']);
  assert.equal(calls.get(groqVision), 2, 'waited once and retried the cooling vision route');
  for (const model of others) assert.equal(calls.get(model), undefined, model);
  const limits = result.attempts.filter(a => a.model === groqVision);
  assert.deepEqual(limits.map(a => a.reason), ['rate_limited', 'rate_limited']);
  assert.ok(limits[1].cooldown - limits[0].cooldown > 100000, 'the second receipt carries the 120 s limit');
  const mismatches = result.attempts.filter(a => a.error === 'capability_mismatch');
  // The two enabled Gemini vision routes, each skipped exactly once and not again after the wait.
  assert.deepEqual(mismatches.map(a => a.route).sort(), ['sidekick-gemini-flash', 'sidekick-gemini-lite']);
  for (const a of mismatches) assert.deepEqual(a.missingCapabilities, ['vision']);
  assert.equal(result.reasonCode, 'retry_after_reset', JSON.stringify(result));
  assert.equal(result.retryAtRoute, 'groq-vision');
  assert.equal(result.retryAtBasis, 'retry-after');
  assert.equal(Date.parse(result.retryAt), limits[1].cooldown);
});
test('a withdrawn route beside an hours-long cooldown still yields retryAt without waiting', async t => {
  const started = Date.now();
  const {result, calls, groqVision} = await visionWithdrawalRun(t, 'withdrawn-long', '3600');
  assert.equal(calls.get(groqVision), 1);
  assert.ok(Date.now() - started < 5000);
  assert.equal(result.reasonCode, 'retry_after_reset', JSON.stringify(result));
  assert.equal(result.retryAtRoute, 'groq-vision');
  assert.ok(Math.abs(Date.parse(result.retryAt) - (started + 3600000)) < 10000, result.retryAt);
});
test('a route limited again after the short wait still reports its retry time', async t => {
  const worker = await freshWorker('limited-twice');
  let calls = 0;
  withFetch(t, async () => { calls++; return new Response('{}', {status: 429, headers: {'retry-after': '1'}}); });
  const result = await worker.delegate({task: 'Summarize the plan', onlyRoute: 'groq'});
  assert.equal(calls, 2);
  assert.equal(result.reasonCode, 'retry_after_reset', JSON.stringify(result));
  assert.equal(result.retryAtRoute, 'groq');
  assert.ok(Date.parse(result.retryAt) > Date.now());
});
test('an oversized input on one route does not cancel the short wait, and is not resent', async t => {
  const worker = await freshWorker('sized-short');
  const sized = worker.routes.find(r => r.id === 'groq').model;
  const calls = new Map();
  withFetch(t, async (url, opts) => {
    const {model} = JSON.parse(opts.body);
    calls.set(model, (calls.get(model) ?? 0) + 1);
    return model === sized ? Response.json({error: {code: 'context_length_exceeded'}}, {status: 400})
      : new Response('{}', {status: 429, headers: {'retry-after': '1'}});
  });
  const result = await worker.delegate({task: 'Summarize the plan', prefer: 'groq', nativeFallback: false});
  assert.equal(calls.get(sized), 1);
  // Limited routes reset at slightly different times, so some may still be cooling after the wait.
  // Required: the wait happened (some limited route was tried again) and nothing was tried more than twice.
  const limited = [...calls].filter(([model]) => model !== sized);
  assert.ok(limited.some(([, n]) => n === 2) && limited.every(([, n]) => n <= 2), JSON.stringify([...calls]));
  assert.equal(result.reasonCode, 'retry_after_reset', JSON.stringify(result.attempts));
});
// A direct non-Groq 403 context_length_exceeded receipt is both oversized and cooling; it must count once.
async function contextOverlapRun(t, memory, groqReply) {
  const worker = await freshWorker(memory);
  const platformOf = new Map(worker.routes.map(r => [r.model, r.platform]));
  withFetch(t, async (url, opts) => platformOf.get(JSON.parse(opts.body).model) === 'groq' ? groqReply()
    : Response.json({error: {code: 'context_length_exceeded'}}, {status: 403}));
  const result = await worker.delegate({task: 'Summarize the plan', nativeFallback: false});
  const overlap = result.attempts.filter(a => a.reason === 'context_too_large' && a.cooldown > Date.now());
  assert.ok(overlap.length > 0, 'a receipt carries both an oversize reason and a cooldown');
  return {worker, result};
}
test('an oversized receipt with a cooldown does not mask a hard error as retryable', async t => {
  const {result} = await contextOverlapRun(t, 'overlap-hard',
    () => Response.json({error: {code: 'invalid_request_error'}}, {status: 400}));
  assert.ok(result.attempts.some(a => a.reason === 'request_rejected' && !a.cooldown));
  assert.equal(result.reasonCode, 'routes_exhausted', JSON.stringify(result.attempts));
  assert.equal(result.retryAt, undefined);
});
test('an oversized receipt with a cooldown neither hides nor replaces a cooling route', async t => {
  const {worker, result} = await contextOverlapRun(t, 'overlap-live',
    () => new Response('{}', {status: 429, headers: {'retry-after': '600'}}));
  const limited = result.attempts.filter(a => a.reason === 'rate_limited');
  assert.ok(limited.length > 0);
  assert.equal(result.reasonCode, 'retry_after_reset', JSON.stringify(result.attempts));
  const idOf = profile => worker.routes.find(r => r.profile === profile).id;
  assert.ok(limited.map(a => idOf(a.route)).includes(result.retryAtRoute), result.retryAtRoute);
  assert.equal(Date.parse(result.retryAt), Math.min(...limited.map(a => a.cooldown)));
  assert.equal(result.retryAtBasis, 'retry-after');
});
test('an OpenCode step that reports a charge stops the CLI and blocks the route until an explicit reset', async t => {
  const fakeDir = path.join(root, 'charged-opencode');
  await mkdir(fakeDir, {recursive: true});
  const runs = path.join(fakeDir, 'runs.txt'), pidFile = path.join(fakeDir, 'pid.txt'), continued = path.join(fakeDir, 'continued.txt');
  // The first step omits its cost; the second reports a charge, then the CLI would keep working for 20 s.
  await writeFile(path.join(fakeDir, 'fake.mjs'), `${openCodeHelp}import {appendFileSync, writeFileSync} from 'node:fs';
appendFileSync(${JSON.stringify(runs)}, 'x'); writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const charged=process.argv.at(-1).includes('charged');
const e=o=>console.log(JSON.stringify(o));
e({type:'step_start'}); e({type:'tool_use',part:{tool:'read'}}); e({type:'step_finish',part:{reason:'tool-calls',tokens:{input:10,output:2}}});
const finish=()=>{e({type:'step_start'}); e({type:'text',part:{text:'inputs/1.txt:2 ERROR E42 disk full'}}); e({type:'step_finish',part:{reason:'stop',cost:0,tokens:{input:5,output:3}}});};
if(charged) { e({type:'step_finish',part:{reason:'tool-calls',cost:0.002,tokens:{input:4,output:1}}});
  setTimeout(()=>{writeFileSync(${JSON.stringify(continued)}, 'kept running'); finish();}, 20000); } else finish();`);
  process.env.SIDEKICK_OPENCODE_BIN = path.join(fakeDir, 'fake.mjs');
  process.env.SIDEKICK_OPENCODE_CLI = '1';
  t.after(() => { delete process.env.SIDEKICK_OPENCODE_BIN; process.env.SIDEKICK_OPENCODE_CLI = '0'; });
  const fs = await import('node:fs');
  const runCount = () => fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').length : 0;
  const worker = await freshWorker('opencode-charge');
  const started = Date.now();
  const charged = await worker.delegate({task: 'First error? charged', files: ['build.log'], onlyRoute: 'oc-deepseek'});
  assert.ok(Date.now() - started < 10000, 'the run ended at the charged step, not after the CLI finished');
  assert.equal(charged.status, 'unavailable');
  assert.equal(charged.answer, undefined, 'a charged answer is not returned as free work');
  const attempt = charged.attempts[0];
  assert.equal(attempt.reason, 'paid_usage_reported');
  assert.equal(attempt.openCodeReportedCharge, 0.002, 'positive evidence survives an earlier step without a cost');
  assert.equal(attempt.openCodeReportedCost, null);
  assert.match(attempt.error, /after a completed step\. This is the CLI's report, not a billing record\..*free-sidekick reset oc-deepseek/);
  assert.equal(attempt.cooldown, undefined, 'the block has no expiry time');
  assert.equal(charged.retryAt, undefined);
  // The child was stopped at that step.
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 30 && alive(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(alive(), false, 'the OpenCode process was stopped');
  assert.equal(fs.existsSync(continued), false);
  // No expiry: still blocked two years later in this process.
  const realNow = Date.now();
  t.mock.method(Date, 'now', () => realNow + 2 * 365 * 86400000);
  assert.equal((await worker.catalog()).find(r => r.id === 'oc-deepseek').blockedUntilReset.reason, 'paid_usage_reported');
  t.mock.restoreAll();
  // The running worker skips the route without saving anything, and never presents it as ready.
  const skipped = await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'oc-deepseek'});
  assert.equal(skipped.attempts[0].error, 'blocked_until_reset');
  const ocModels = (await worker.capabilityReport({view: 'summary'})).providers.find(p => p.provider === 'opencode').models;
  const summary = ocModels.find(m => m.id === 'oc-deepseek');
  assert.deepEqual([summary.status, summary.remediation, summary.retryAt], ['blocked_until_reset', 'free-sidekick reset oc-deepseek', undefined]);
  assert.doesNotMatch(await worker.modelRoster({compact: true}), /oc-deepseek/);
  assert.doesNotMatch(await worker.modelRoster(), /oc-deepseek/);
  const charges = () => fs.readFileSync(process.env.SIDEKICK_MEMORY, 'utf8').split('\n').filter(line => line.includes('"paid_usage_reported"')).length;
  assert.equal(charges(), 1, 'only the charged attempt is saved; skips do not renew the block');
  // A fresh process reads the block from history, skips the route and says how to lift it.
  const probe = path.join(fakeDir, 'delegate.mjs');
  await writeFile(probe, `const worker = await import(${JSON.stringify(pathToFileURL(path.resolve('worker.mjs')).href)});
console.log(JSON.stringify(await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'oc-deepseek'})));`);
  const fresh = () => JSON.parse(execFileSync(process.execPath, [probe], {encoding: 'utf8', env: process.env}).trim().split('\n').at(-1));
  const blocked = fresh();
  assert.deepEqual([blocked.attempts[0].error, blocked.attempts[0].remediation], ['blocked_until_reset', 'free-sidekick reset oc-deepseek']);
  assert.match(blocked.reason, /positive cost at .*Run free-sidekick reset oc-deepseek to use it again/);
  assert.equal(blocked.retryAt, undefined);
  assert.equal(runCount(), 1, 'the blocked route was not started');
  // The real reset command, run as a separate process, lifts the block for this running worker too.
  assert.equal(fs.readFileSync(process.env.SIDEKICK_MEMORY, 'utf8').includes('cooldown_reset'), false);
  execFileSync(process.execPath, [path.resolve('bin/free-sidekick.mjs'), 'reset', 'oc-deepseek'], {encoding: 'utf8', env: process.env});
  assert.ok(fs.readFileSync(process.env.SIDEKICK_MEMORY, 'utf8').includes('cooldown_reset'), 'the external reset was saved');
  assert.equal((await worker.catalog()).find(r => r.id === 'oc-deepseek').blockedUntilReset, undefined);
  assert.equal((await worker.capabilityReport({view: 'summary'})).providers.find(p => p.provider === 'opencode').models
    .find(m => m.id === 'oc-deepseek').status, 'ready_to_try');
  assert.match(await worker.modelRoster({compact: true}), /oc-deepseek/);
  const same = await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'oc-deepseek'});
  assert.equal(same.status, 'completed', JSON.stringify(same.attempts));
  assert.equal(runCount(), 2, 'the running worker started the CLI again after the external reset');
  // And after a restart.
  const free = fresh();
  assert.equal(free.status, 'completed', JSON.stringify(free.attempts));
  assert.equal(free.attempts[0].openCodeReportedCharge, undefined);
  assert.equal(runCount(), 3);
});
test('a reset run as a separate CLI process clears a rate-limit cooldown in the running worker; newer limits still apply', async t => {
  const fs = await import('node:fs');
  const worker = await freshWorker('external-reset');
  let calls = 0, retryAfter = '3600';
  withFetch(t, async () => { calls++; return new Response('{}', {status: 429, headers: {'retry-after': retryAfter}}); });
  const ask = () => worker.delegate({task: 'Summarize the plan', onlyRoute: 'groq'});
  const first = await ask();
  assert.equal(first.reasonCode, 'retry_after_reset');
  const hourDeadline = Date.parse(first.retryAt);
  assert.equal((await ask()).attempts[0].error, 'cooldown');
  assert.equal(calls, 1);
  // The real CLI, in its own process, saves a reset. The cooldown deadline (an hour away) is after the reset time,
  // but the limit was observed before it, so the reset applies.
  const saved = () => fs.readFileSync(process.env.SIDEKICK_MEMORY, 'utf8');
  assert.doesNotMatch(saved(), /cooldown_reset/);
  execFileSync(process.execPath, [path.resolve('bin/free-sidekick.mjs'), 'reset', 'groq'], {encoding: 'utf8', env: process.env});
  const resetTime = Date.parse(saved().split('\n').filter(Boolean).map(line => JSON.parse(line)).findLast(e => e.kind === 'cooldown_reset').time);
  assert.ok(hourDeadline > resetTime, 'the stale deadline lies after the reset');
  assert.equal((await worker.catalog()).find(r => r.id === 'groq').cooldownUntil, 0, 'the running worker observed the external reset');
  // The same process calls the provider again, and a newer, shorter limit replaces the stale hour.
  retryAfter = '120';
  const after = await ask();
  assert.equal(calls, 2, 'the provider was called again after the external reset');
  assert.equal(after.reasonCode, 'retry_after_reset');
  assert.ok(Date.parse(after.retryAt) < hourDeadline - 3000000 && Date.parse(after.retryAt) > Date.now() + 100000, after.retryAt);
  const skipped = await ask();
  assert.equal(skipped.attempts[0].error, 'cooldown');
  assert.equal(skipped.attempts[0].until, Date.parse(after.retryAt), 'the newer limit, not the stale one, is in force');
  assert.equal(calls, 2);
});
test('without readable history, an in-memory rate-limit cooldown still applies', async t => {
  const dir = path.join(root, 'cooldown-history-dir');
  await mkdir(dir, {recursive: true});
  process.env.SIDEKICK_MEMORY = dir; // reads and writes both fail
  const worker = await import('./worker.mjs?resilience=history-dir-cooldown');
  let calls = 0;
  withFetch(t, async () => { calls++; return new Response('{}', {status: 429, headers: {'retry-after': '3600'}}); });
  const first = await worker.delegate({task: 'Summarize the plan', onlyRoute: 'groq'});
  assert.equal(first.reasonCode, 'retry_after_reset');
  const second = await worker.delegate({task: 'Summarize the plan', onlyRoute: 'groq'});
  assert.equal(second.attempts[0].error, 'cooldown');
  assert.equal(calls, 1);
});
// Job A is mid-run on groq. While its first request is in flight, a sibling job B is limited for an hour.
// `between` then runs (e.g. an external reset), and `replyA` gives A's own first response.
async function inFlightRun(t, worker, between, replyA = body => goodReply(body)) {
  const events = [];
  let aCalls = 0;
  withFetch(t, async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (JSON.stringify(body.messages).includes('job B')) return new Response('{}', {status: 429, headers: {'retry-after': '3600'}});
    aCalls++;
    events.push('A fetch ' + aCalls);
    if (aCalls === 1) {
      assert.equal((await worker.delegate({task: 'job B', onlyRoute: 'groq'})).reasonCode, 'retry_after_reset');
      await between(events);
      return replyA(body);
    }
    return goodReply(body);
  });
  const jobA = await worker.delegate({task: 'job A: first error?', files: ['build.log'], onlyRoute: 'groq'});
  return {jobA, events, aCalls: () => aCalls};
}
const cliReset = events => {
  execFileSync(process.execPath, [path.resolve('bin/free-sidekick.mjs'), 'reset', 'groq'], {encoding: 'utf8', env: process.env});
  events.push('external reset');
};
test('an in-flight job continues to its next request after an external reset clears a sibling limit', async t => {
  const worker = await freshWorker('external-reset-inflight');
  const {jobA, events} = await inFlightRun(t, worker, cliReset);
  assert.equal(jobA.status, 'completed', JSON.stringify(jobA.attempts));
  assert.deepEqual(events, ['A fetch 1', 'external reset', 'A fetch 2'], 'the same job reached its next request after the reset');
  assert.equal(jobA.attempts.length, 1);
  assert.equal((await worker.catalog()).find(r => r.id === 'groq').cooldownUntil, 0);
});
test('without readable history an in-flight job still honors a sibling limit', async t => {
  const dir = path.join(root, 'sibling-history-dir');
  await mkdir(dir, {recursive: true});
  process.env.SIDEKICK_MEMORY = dir; // shared reset state cannot be read
  const worker = await import('./worker.mjs?resilience=sibling-history-dir');
  const {jobA, aCalls} = await inFlightRun(t, worker, async () => {});
  assert.equal(jobA.attempts[0].cooldownBasis, 'parallel-worker', JSON.stringify(jobA.attempts));
  assert.equal(aCalls(), 1, 'job A stopped instead of sending its next request');
});
test('a newer, shorter limit seen after an external reset replaces the stale sibling limit in memory', async t => {
  const fs = await import('node:fs');
  const worker = await freshWorker('external-reset-shorter');
  t.after(() => fs.chmodSync(process.env.SIDEKICK_MEMORY, 0o644));
  let savedResetTime;
  const {jobA} = await inFlightRun(t, worker, events => {
    cliReset(events);
    const records = fs.readFileSync(process.env.SIDEKICK_MEMORY,'utf8').trim().split('\n').map(JSON.parse);
    savedResetTime = Date.parse(records.findLast(row => row.kind === 'cooldown_reset').time);
    // The CLI and test process can disagree by several milliseconds on Windows.
    // Place the synthetic response strictly after both the reset and the earlier rate limit.
    const firstLimit = records.findLast(row => row.reason === 'rate_limited').cooldownObservedAt;
    t.mock.timers.enable({apis:['Date'], now: Math.max(savedResetTime,firstLimit) + 1});
    // Saving fails from here on, so only the in-memory entry can hold job A's new limit.
    fs.chmodSync(process.env.SIDEKICK_MEMORY, 0o444);
  }, () => new Response('{}', {status: 429, headers: {'retry-after': '120'}}));
  const limited = jobA.attempts[0];
  assert.equal(limited.reason, 'rate_limited');
  assert.ok(limited.cooldownObservedAt > savedResetTime, 'observed after the reset');
  const groq = (await worker.catalog()).find(r => r.id === 'groq');
  assert.equal(groq.cooldownUntil, limited.cooldown, 'the newer 120 s limit is kept, not lost behind the stale hour');
  assert.ok(groq.cooldownUntil < Date.now() + 200000);
});
test('history orders limits against resets by the saved observation time, falling back to the record time', async () => {
  const now = Date.now(), iso = ms => new Date(ms).toISOString();
  const memory = 'observed-at-memory';
  process.env.SIDEKICK_MEMORY = path.join(root, memory);
  const worker = await freshWorker(memory);
  const of = id => worker.routes.find(r => r.id === id);
  const lines = [];
  for (const id of ['groq', 'laguna']) {
    const {profile: route, model} = of(id);
    // Each limit was written after the reset; only groq's says it was observed before it.
    lines.push({route, model, time: iso(now - 3000), kind: 'cooldown_reset'},
      {route, model, time: iso(now - 2000), cooldown: now + 3600000, cooldownBasis: 'retry-after', providerDeadline: true,
        ...(id === 'groq' ? {cooldownObservedAt: now - 4000} : {})});
  }
  await writeFile(process.env.SIDEKICK_MEMORY, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  const catalog = await worker.catalog();
  assert.equal(catalog.find(r => r.id === 'groq').cooldownUntil, 0, 'observed before the reset, so cleared');
  assert.equal(catalog.find(r => r.id === 'laguna').cooldownUntil, now + 3600000, 'a legacy record falls back to its time');
});
test('a compact receipt keeps a genuine OpenCode charge after another route succeeds, on every retained path', async t => {
  const fakeDir = path.join(root, 'charge-then-success');
  await mkdir(fakeDir, {recursive: true});
  // Every OpenCode step reports a cost; the CLI would keep running, but is stopped at the step.
  await writeFile(path.join(fakeDir, 'fake.mjs'), `${openCodeHelp}const e=o=>console.log(JSON.stringify(o));
e({type:'step_start'}); e({type:'step_finish',part:{reason:'tool-calls',cost:0.002,tokens:{input:4,output:1}}});
setTimeout(()=>{}, 20000);`);
  process.env.SIDEKICK_OPENCODE_BIN = path.join(fakeDir, 'fake.mjs');
  process.env.SIDEKICK_OPENCODE_CLI = '1';
  t.after(() => { delete process.env.SIDEKICK_OPENCODE_BIN; process.env.SIDEKICK_OPENCODE_CLI = '0'; });
  const worker = await freshWorker('charge-then-success-memory');
  const modelOf = id => worker.routes.find(r => r.id === id).model;
  // Direct routes fail with HTTP 500 until a fourth distinct model, which answers, so the first
  // charge ends up more than three attempts before the success, outside the previousAttempts window.
  const seen = new Set();
  let providerCalls = 0, workerRuns = 0;
  withFetch(t, async (url, opts) => {
    const body = JSON.parse(opts.body);
    providerCalls++;
    seen.add(body.model);
    return seen.size >= 4 ? goodReply(body) : new Response('{}', {status: 500});
  });
  const {createJobs} = await import('./jobs.mjs');
  const jobs = createJobs((...call) => { workerRuns++; return worker.delegate(...call); });
  const args = {task: 'First error?', files: ['build.log'], prefer: 'oc-deepseek', nativeFallback: false, compact: true, requestKey: 'charge-replay'};
  const reopen = async () => { seen.clear(); for (const id of ['oc-deepseek', 'oc-nemotron', 'nemotron', 'groq', 'groq-vision', 'laguna']) await worker.resetCooldown(id); };
  const evidence = result => {
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.attempts, undefined, 'compact');
    const charge = result.openCodeReportedCharges?.find(c => c.route === 'oc-deepseek');
    assert.deepEqual(charge, {route: 'oc-deepseek', model: modelOf('oc-deepseek'), reportedCost: 0.002}, JSON.stringify(result));
    assert.match(result.openCodeChargeNote, /not a billing record.*review it with the user before free-sidekick reset <route>/);
    return result.openCodeReportedCharges;
  };
  // Synchronous delegate: the first charge lies outside the three-attempt window but is kept.
  const done = await jobs.delegate(args);
  const charges = evidence(done);
  assert.ok(done.attemptCount > 4 && !done.previousAttempts.some(a => a.route === 'sidekick-oc-deepseek'), 'beyond the window');
  // A duplicate request with the same requestKey (a host replay after a lost response) returns the same
  // compact receipt, charge evidence included, without running the worker or calling a provider again.
  const counts = [workerRuns, providerCalls];
  const replay = await jobs.delegate(args);
  assert.deepEqual(replay, done);
  assert.deepEqual(replay.openCodeReportedCharges, charges);
  assert.deepEqual([workerRuns, providerCalls], counts, 'no extra worker run or provider request');
  assert.equal(workerRuns, 1);
  // Retained paths on the finished job: wait and wait_many.
  assert.deepEqual((await jobs.wait({delegationId: done.delegationId, compact: true})).openCodeReportedCharges, charges);
  assert.deepEqual((await jobs.wait_many({delegationIds: [done.delegationId], compact: true}))[0].openCodeReportedCharges, charges);
  // A follow-up turn that reports a charge again: collected with wait_many.
  await reopen();
  const next = jobs.follow_up({delegationId: done.delegationId, afterTurn: 1, task: 'And the step before it?'});
  evidence((await jobs.wait_many({delegationIds: [next.delegationId], timeoutMs: 30000, compact: true}))[0]);
  // A background job (delegate with background: true on the lean surface).
  await reopen();
  const spawned = jobs.spawn({...args, task: 'First error? again', requestKey: 'charge-spawn'});
  evidence((await jobs.wait_many({delegationIds: [spawned.delegationId], timeoutMs: 30000, compact: true}))[0]);
  // A later delegation only skips the blocked routes: no new charge, and the skip is labelled as such.
  // Only the direct routes' HTTP 500 cooldowns are cleared; the OpenCode blocks stay.
  seen.clear();
  for (const id of ['nemotron', 'groq', 'groq-vision', 'laguna']) await worker.resetCooldown(id);
  const later = await jobs.delegate({...args, task: 'First error? later', requestKey: 'charge-later'});
  assert.equal(later.status, 'completed');
  assert.equal(later.openCodeReportedCharges, undefined, JSON.stringify(later));
  assert.equal(later.openCodeChargeNote, undefined);
  assert.ok(!JSON.stringify(later.previousAttempts ?? []).includes('paid_usage_reported'), JSON.stringify(later.previousAttempts));
  const full = await jobs.wait({delegationId: later.delegationId, compact: false});
  assert.ok(full.attempts.some(a => a.error === 'blocked_until_reset'), 'the skip happened');
  assert.equal(full.openCodeReportedCharges, undefined, 'full results keep their attempts unchanged');
});
test('a skipped blocked route reads blocked_until_reset in compact previousAttempts', async () => {
  const {createJobs} = await import('./jobs.mjs');
  const skip = {route: 'sidekick-oc-deepseek', model: 'm', error: 'blocked_until_reset', reason: 'paid_usage_reported', remediation: 'free-sidekick reset oc-deepseek'};
  const charged = {route: 'sidekick-oc-nemotron', model: 'n', error: 'OpenCode reported a positive cost (0.5)', reason: 'paid_usage_reported', openCodeReportedCharge: 0.5, routeId: 'oc-nemotron'};
  const jobs = createJobs(async () => ({status: 'completed', switched: true, answer: 'ok', attempts: [skip, charged, {route: 'groq', model: 'g', requests: 2}]}));
  const result = await jobs.delegate({task: 'x', compact: true});
  assert.deepEqual(result.previousAttempts.map(a => a.reason), ['blocked_until_reset', 'paid_usage_reported']);
  assert.deepEqual(result.openCodeReportedCharges, [{route: 'oc-nemotron', model: 'n', reportedCost: 0.5}]);
  assert.doesNotMatch(JSON.stringify(result), /OpenCode reported a positive cost \(/, 'no raw error text');
  // Every observed charge is kept, with no cap of its own; unrelated reasons keep their precedence.
  const charges = [1, 2, 3, 4].map(n => ({route: 'p' + n, model: 'm' + n, error: 'x', reason: 'paid_usage_reported', openCodeReportedCharge: n / 10, routeId: 'r' + n}));
  const others = [{route: 'a', model: 'a', error: 'time_budget'}, {route: 'b', model: 'b', error: 'cooldown', until: 1},
    {route: 'c', model: 'c', error: 'cooldown', reason: 'rate_limited'}, {route: 'd', model: 'd', error: 'Provider HTTP 500', reason: 'upstream_error'}];
  const many = await createJobs(async () => ({status: 'completed', switched: true, answer: 'ok',
    attempts: [...charges, {route:'flint',model:'f:free',reason:'paid_usage_reported',openRouterReportedCostCredits:0.01}, skip, ...others, {route: 'w', model: 'w', requests: 1}]})).delegate({task: 'z', compact: true});
  assert.deepEqual(many.openRouterReportedCharges,[{route:'flint',model:'f:free',reportedCredits:0.01}]);
  assert.deepEqual(many.openCodeReportedCharges.map(c => c.route), ['r1', 'r2', 'r3', 'r4']);
  assert.deepEqual(many.previousAttempts.map(a => a.reason), ['cooldown', 'rate_limited', 'upstream_error']);
  const skips = await createJobs(async () => ({status: 'completed', switched: true, answer: 'ok',
    attempts: [others[0], others[1], skip, {route: 'w', model: 'w', requests: 1}]})).delegate({task: 'v', compact: true});
  assert.deepEqual(skips.previousAttempts.map(a => a.reason), ['time_budget', 'cooldown', 'blocked_until_reset']);
  // A normal receipt stays lean.
  const plain = await createJobs(async () => ({status: 'completed', switched: false, answer: 'ok', attempts: [{route: 'groq', model: 'g'}]}))
    .delegate({task: 'y', compact: true});
  assert.deepEqual(Object.keys(plain).sort(), ['answer', 'attemptCount', 'status', 'switched', 'turn']);
});
test('a compact follow_up and its replay keep charge notices and run the worker once per turn', async () => {
  const {createJobs} = await import('./jobs.mjs');
  let runs = 0;
  const charged = {route: 'sidekick-oc-deepseek', model: 'm', error: 'raw provider text', reason: 'paid_usage_reported', openCodeReportedCharge: 0.002, routeId: 'oc-deepseek'};
  const jobs = createJobs(async (assignment, {delegationId}) => {
    runs++;
    return {delegationId, status: 'completed', switched: true, answer: 'answer ' + runs, served: {provider: 'groq', model: 'g'},
      attempts: [charged, {route: 'groq', model: 'g', requests: 2}]};
  });
  const first = await jobs.delegate({task: 'x', compact: true});
  const question = {delegationId: first.delegationId, afterTurn: 1, task: 'y'};
  const started = jobs.follow_up({...question, compact: true});
  assert.equal(started.attempts, undefined);
  const [done] = await jobs.wait_many({delegationIds: [first.delegationId], timeoutMs: 5000, compact: true});
  const replay = jobs.follow_up({...question, compact: true});
  assert.deepEqual(replay, done, 'a compact replay matches the compact result of that turn');
  assert.deepEqual(replay.openCodeReportedCharges, [{route: 'oc-deepseek', model: 'm', reportedCost: 0.002}]);
  assert.match(replay.openCodeChargeNote, /not a billing record/);
  assert.doesNotMatch(JSON.stringify(replay), /raw provider text/);
  assert.equal(runs, 2, 'the replay started no worker');
  // Without compact the replay keeps the full stored result.
  assert.equal(jobs.follow_up(question).attempts[0].error, 'raw provider text');
  assert.equal(runs, 2);
  // Restrictions are still inherited; compact is not one of them.
  assert.throws(() => jobs.follow_up({...question, afterTurn: 2, task: 'z', confidential: true, compact: true}), /inherits confidential/);
});
test('a cancel between failover attempts ends as cancelled, without skip receipts or another request', async t => {
  const memory = 'cancel-between-attempts';
  const worker = await freshWorker(memory);
  const now = Date.now();
  // Every route except nemotron is already cooling, so after nemotron fails the loop would only skip routes.
  await writeFile(process.env.SIDEKICK_MEMORY, ['groq', 'groq-vision', 'laguna'].map(id => worker.routes.find(r => r.id === id))
    .map(r => JSON.stringify({time: new Date(now - 1000).toISOString(), route: r.profile, model: r.model, reason: 'rate_limited',
      error: 'Provider HTTP 429', cooldown: now + 600000, cooldownBasis: 'retry-after', providerDeadline: true, cooldownObservedAt: now - 1000}))
    .join('\n') + '\n');
  let fetches = 0;
  withFetch(t, async () => { fetches++; return new Response('{}', {status: 500}); });
  const {createJobs} = await import('./jobs.mjs');
  let cancel, cancelled = false;
  const reportedAfterCancel = [];
  const jobs = createJobs((args, context) => worker.delegate(args, {...context, onAttempt: attempt => {
    if (cancelled) reportedAfterCancel.push(attempt.reason ?? attempt.error);
    context.onAttempt(attempt);
    // Cancel as soon as the first attempt is reported, before the loop reaches the cooling routes.
    if (!cancelled) { cancelled = true; cancel(); }
  }}));
  const job = jobs.spawn({task: 'First error?', files: ['build.log'], prefer: 'nemotron'});
  cancel = () => jobs.cancel({delegationId: job.delegationId});
  const [result] = await jobs.wait_many({delegationIds: [job.delegationId], timeoutMs: 10000, compact: false});
  assert.equal(result.status, 'cancelled', JSON.stringify(result));
  assert.equal(result.reason, 'Cancelled by parent');
  assert.deepEqual(result.attempts.map(a => a.reason), ['upstream_error']);
  assert.deepEqual(reportedAfterCancel, [], 'no skip receipt after the cancel');
  assert.equal(fetches, 1);
});
test('a cancel before an OpenCode CLI run starts never launches the CLI', async t => {
  const fakeDir = path.join(root, 'cancel-before-cli');
  await mkdir(fakeDir, {recursive: true});
  const marker = path.join(fakeDir, 'started.txt');
  await writeFile(path.join(fakeDir, 'fake.mjs'), `${openCodeHelp}import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(marker)}, 'started'); setTimeout(() => {}, 8000);`);
  process.env.SIDEKICK_OPENCODE_BIN = path.join(fakeDir, 'fake.mjs');
  process.env.SIDEKICK_OPENCODE_CLI = '1';
  t.after(() => { delete process.env.SIDEKICK_OPENCODE_BIN; process.env.SIDEKICK_OPENCODE_CLI = '0'; });
  const worker = await freshWorker('cancel-before-cli-memory');
  const controller = new AbortController();
  const started = Date.now();
  // Cancel when the route is announced: runCliWorker then still has its setup to do before spawning.
  await assert.rejects(worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'oc-deepseek'},
    {signal: controller.signal, onRoute: route => { if (route) controller.abort(Error('Cancelled by parent')); }}), /Cancelled by parent/);
  assert.ok(Date.now() - started < 5000, 'settled without waiting for a CLI process');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await import('node:fs')).existsSync(marker), false, 'the CLI was never started');
});
test('capability notes recorded for a discovered OpenRouter free model still apply after it becomes a curated route', async t => {
  const memory = path.join(root, 'promoted-model-notes');
  process.env.SIDEKICK_OPENROUTER_FREE_KEY = 'synthetic-openrouter';
  t.after(() => { delete process.env.SIDEKICK_OPENROUTER_FREE_KEY; });
  const model = 'cohere/north-mini-code:free';
  const source = `https://openrouter.ai/api/v1/models/${model}/endpoints`;
  const now = Date.now(), at = ms => new Date(now - ms).toISOString();
  const note = (route, noteModel, capability, supported, ago) => ({time: at(ago), route, model: noteModel, kind: 'capability', capability, supported, source});
  await writeFile(memory, [
    // Discovery stored notes under the exact model as its own profile; the curated route uses sidekick-or-cohere.
    note(model, model, 'code', false, 50000),
    note('sidekick-or-cohere', model, 'tools', false, 40000),
    note(model, model, 'tools', true, 30000), // latest wins across both namespaces: tools stays
    // Other discovery history (a rate limit) and look-alikes stay isolated.
    {time: at(20000), route: model, model, error: 'Provider HTTP 429', reason: 'rate_limited', cooldown: now + 3600000,
      cooldownBasis: 'retry-after', providerDeadline: true, cooldownObservedAt: now - 20000},
    note('cohere/north-mini-code', 'cohere/north-mini-code', 'text', false, 10000), // non-free sibling
    note('openai/gpt-oss-120b', 'openai/gpt-oss-120b', 'tools', false, 10000),       // not OpenRouter: the Groq model
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  const worker = await freshWorker('promoted-model-notes');
  const catalog = await worker.catalog();
  const cohere = catalog.find(r => r.id === 'cohere');
  assert.equal(cohere.model, model);
  assert.deepEqual(cohere.effectiveCapabilities, ['text', 'tools'], 'the discovery note removes code; the latest tools note keeps tools');
  assert.equal(cohere.cooldownUntil, 0, 'a rate limit recorded under the discovery namespace is not inherited');
  assert.equal(cohere.performance.text.attempts, 0);
  assert.deepEqual(catalog.find(r => r.id === 'groq').effectiveCapabilities, worker.routes.find(r => r.id === 'groq').capabilities,
    'a note under a non-OpenRouter model name does not apply to that provider');
  const summary = await worker.capabilityReport({view: 'summary'});
  assert.deepEqual(summary.providers.flatMap(p => p.models).find(m => m.id === 'cohere').capabilities, ['text', 'tools']);
  // Exact pinned routing honours the note without contacting anyone.
  withFetch(t, async () => { throw Error('no provider may be contacted'); });
  await writeFile(path.join(root, 'promoted-fix.mjs'), 'export const unit = 1;\n');
  const pinned = await worker.delegate({task: 'Propose a fix', files: ['promoted-fix.mjs'], proposeEdit: true, onlyRoute: 'cohere'});
  assert.equal(pinned.reasonCode, 'capability_mismatch', JSON.stringify(pinned));
  assert.deepEqual(pinned.missingCapabilities, ['code']);
});
test('an OpenCode CLI without the isolation options is refused before any input or prompt reaches it', async t => {
  const {openCodePreflight} = await import('./cli-worker.mjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-old-opencode-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const ran = path.join(dir, 'ran.txt');
  // Like npm opencode-ai 1.19.6: "run --help" lacks --standalone and --archived. A longer look-alike does not count.
  const bin = path.join(dir, 'old-opencode.mjs');
  const help = 'Usage: opencode run [message..]\n  --model, -m\n  --agent\n  --format\n  --standalone-mode';
  await writeFile(bin, "if (process.argv.includes('--help')) { console.log(" + JSON.stringify(help) + '); process.exit(0); }\n' +
    "import {appendFileSync} from 'node:fs'; appendFileSync(" + JSON.stringify(ran) + ", process.argv.slice(2).join(' '));");
  const check = await openCodePreflight(bin);
  assert.equal(check.ok, false);
  assert.deepEqual(check.missing, ['--standalone', '--archived']);
  process.env.SIDEKICK_OPENCODE_BIN = bin;
  process.env.SIDEKICK_OPENCODE_CLI = '1';
  t.after(() => { delete process.env.SIDEKICK_OPENCODE_BIN; process.env.SIDEKICK_OPENCODE_CLI = '0'; });
  const {runCliWorker} = await import('./cli-worker.mjs');
  await assert.rejects(
    runCliWorker({model:'test-model', task:'First error?', items:new Map([['build.log','private fixture']])}),
    error => error.reason === 'model_unavailable' && /does not list --standalone, --archived/.test(error.message)
  );
  assert.equal(existsSync(ran), false, 'only --help ever ran: no prompt or input reached the CLI');
});
test('a refused OpenCode CLI is not ready, not offered and not selected; a pinned request explains why', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-refused-opencode-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const log = path.join(dir, 'runs.txt');
  // Like npm opencode-ai 1.19.6. Every start is logged, so "--help" checks and real runs can be counted apart.
  const bin = path.join(dir, 'old-opencode.mjs');
  await writeFile(bin, "import {appendFileSync} from 'node:fs'; appendFileSync(" + JSON.stringify(log) +
    ", (process.argv.includes('--help') ? 'help' : 'run') + String.fromCharCode(10));\n" +
    "if (process.argv.includes('--help')) console.log(" + JSON.stringify('Usage: opencode run [message..]\n  --model\n  --agent\n  --format') + ');');
  process.env.SIDEKICK_OPENCODE_BIN = bin;
  process.env.SIDEKICK_OPENCODE_CLI = '1';
  t.after(() => { delete process.env.SIDEKICK_OPENCODE_BIN; process.env.SIDEKICK_OPENCODE_CLI = '0'; });
  const worker = await freshWorker('refused-opencode-memory');
  withFetch(t, async (url, opts) => goodReply(JSON.parse(opts.body)));
  const catalog = await worker.catalog();
  for (const id of ['oc-deepseek', 'oc-nemotron']) {
    const route = catalog.find(r => r.id === id);
    assert.equal(route.enabled, false, id);
    assert.match(route.unavailableReason, /does not list --standalone, --archived/, id);
  }
  const summary = await worker.capabilityReport({view: 'summary'});
  assert.equal(summary.providers.some(p => p.provider === 'opencode'), false, 'no OpenCode route is reported ready');
  assert.doesNotMatch(await worker.modelRoster({compact: true}), /oc-/);
  assert.doesNotMatch(await worker.modelRoster(), /oc-/);
  // Automatic selection never tries it, even when it is preferred.
  const automatic = await worker.delegate({task: 'First error?', files: ['build.log'], prefer: 'oc-deepseek', nativeFallback: false});
  assert.equal(automatic.status, 'completed');
  assert.ok(automatic.attempts.every(a => a.platform !== 'opencode' && !String(a.route).includes('-oc-')), JSON.stringify(automatic.attempts));
  // A pinned request gets the reason, without any attempt.
  const pinned = await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'oc-deepseek'});
  assert.deepEqual([pinned.status, pinned.reasonCode, pinned.attempts.length], ['unavailable', 'route_disabled', 0]);
  assert.match(pinned.reason, /does not list --standalone, --archived in "opencode run --help".*Route oc-deepseek is unavailable\./s);
  // One shared check for all of it, and never a real run.
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), ['help']);
});
test('a turned-off OpenCode CLI is never started, not even for the check', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-off-opencode-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const log = path.join(dir, 'runs.txt');
  const bin = path.join(dir, 'opencode.mjs');
  await writeFile(bin, "import {appendFileSync} from 'node:fs'; appendFileSync(" + JSON.stringify(log) + ", 'started');");
  process.env.SIDEKICK_OPENCODE_BIN = bin;
  process.env.SIDEKICK_OPENCODE_CLI = '0';
  t.after(() => { delete process.env.SIDEKICK_OPENCODE_BIN; });
  const worker = await freshWorker('off-opencode-memory');
  const route = (await worker.catalog()).find(r => r.id === 'oc-deepseek');
  assert.equal(route.enabled, false);
  assert.equal(route.unavailableReason, undefined);
  const pinned = await worker.delegate({task: 'First error?', files: ['build.log'], onlyRoute: 'oc-deepseek'});
  assert.match(pinned.reason, /turned off by SIDEKICK_OPENCODE_CLI=0/);
  assert.equal(existsSync(log), false);
});
test('POSIX discovery skips an unexecutable native launcher', {skip: process.platform === 'win32'}, async () => {
  const first = path.join(root, 'first-bin'), second = path.join(root, 'second-bin');
  await mkdir(first);
  await mkdir(second);
  const unavailable = path.join(first, 'opencode'), runnable = path.join(second, 'opencode');
  await writeFile(unavailable, '#!/bin/sh\nexit 1\n', {mode: 0o644});
  await writeFile(runnable, '#!/bin/sh\nexit 0\n', {mode: 0o755});
  const moduleUrl = new URL('./cli-worker.mjs', import.meta.url).href;
  const script = `import {findOpenCode} from ${JSON.stringify(moduleUrl)}; console.log(findOpenCode());`;
  const env = {...process.env, HOME: root, PATH: [first, second].join(path.delimiter)};
  for (const configured of ['', unavailable]) {
    const found = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: {...env, SIDEKICK_OPENCODE_BIN: configured}, encoding: 'utf8',
    }).trim();
    assert.equal(found, runnable);
  }
});
test('a configured relative OpenCode launcher survives the isolated preflight cwd', async () => {
  const file = 'relative-opencode.mjs';
  await writeFile(path.join(root, file), openCodeHelp);
  const moduleUrl = new URL('./cli-worker.mjs', import.meta.url).href;
  const script = `import {findOpenCode, openCodePreflight} from ${JSON.stringify(moduleUrl)};
    console.log(JSON.stringify(await openCodePreflight(findOpenCode())));`;
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root, env: {...process.env, SIDEKICK_OPENCODE_BIN: file}, encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(result), {ok: true, missing: []});
});
test('a failed OpenCode help command can recover without replacing the executable', async t => {
  const {openCodePreflight, requiredRunFlags} = await import('./cli-worker.mjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-recover-opencode-'));
  t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5}));
  const ready = path.join(dir, 'ready');
  const bin = path.join(dir, 'opencode.mjs');
  await writeFile(bin, `import {existsSync} from 'node:fs';
    if (!existsSync(${JSON.stringify(ready)})) process.exit(1);
    console.log(${JSON.stringify(requiredRunFlags.join(' '))});`);
  const first = await openCodePreflight(bin);
  assert.equal(first.ok, false);
  assert.equal(first.transient, true);
  assert.match(first.reason, /exit 1.*Retry the original command/);
  await writeFile(ready, '');
  assert.equal((await openCodePreflight(bin)).ok, true);
});
test('the OpenCode preflight is bounded, stops a hung CLI and does not cache a timeout', async t => {
  const {openCodePreflight} = await import('./cli-worker.mjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-hung-opencode-'));
  t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5}));
  const pids = path.join(dir, 'pids.txt');
  const bin = path.join(dir, 'hung-opencode.mjs');
  await writeFile(bin, "import {appendFileSync} from 'node:fs'; appendFileSync(" + JSON.stringify(pids) +
    ", process.pid + String.fromCharCode(10)); setInterval(() => {}, 1000);");
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let attempt = 1; attempt <= 2; attempt++) {
    const started = Date.now();
    // Long enough for a cold Node start on Windows to record its pid; bounded by the timeout plus 2 s.
    const check = await openCodePreflight(bin, {timeoutMs: 1500});
    assert.ok(Date.now() - started < 8000, 'bounded');
    assert.equal(check.ok, false);
    assert.equal(check.transient, true);
    assert.match(check.reason, /did not answer "run --help"/);
    assert.match(check.reason, /Retry the original command/);
    const runs = (await readFile(pids, 'utf8')).trim().split('\n').map(Number);
    assert.equal(runs.length, attempt, 'a timeout is not cached: the check runs again');
    for (let i = 0; i < 30 && alive(runs.at(-1)); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(alive(runs.at(-1)), false, 'the hung CLI was stopped');
  }
});
test('a Windows npm global install is found through its package executable, never a script shim', {skip: process.platform !== 'win32'}, async t => {
  const {findOpenCode} = await import('./cli-worker.mjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-npm-opencode-'));
  const saved = Object.fromEntries(['PATH', 'SIDEKICK_OPENCODE_BIN', 'LOCALAPPDATA', 'USERPROFILE', 'HOME'].map(key => [key, process.env[key]]));
  t.after(async () => {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(dir, {recursive: true, force: true});
  });
  const prefix = path.join(dir, 'npm prefix'), empty = path.join(dir, 'empty');
  await mkdir(path.join(prefix, 'node_modules', 'opencode-ai', 'bin'), {recursive: true});
  await mkdir(empty);
  for (const shim of ['opencode.cmd', 'opencode.ps1', 'opencode']) await writeFile(path.join(prefix, shim), 'shim');
  const exe = path.join(prefix, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe');
  await writeFile(exe, 'stand-in for the package executable');
  Object.assign(process.env, {PATH: prefix, LOCALAPPDATA: empty, USERPROFILE: empty, HOME: empty});
  delete process.env.SIDEKICK_OPENCODE_BIN;
  assert.equal(findOpenCode(), realpathSync(exe));
  const desktop=path.join(empty,'Programs','ai.opencode.desktop','resources','opencode-cli.exe');
  await mkdir(path.dirname(desktop),{recursive:true});
  await writeFile(desktop,'desktop CLI placeholder');
  assert.equal(findOpenCode(),desktop,'discover a desktop installation without an override');
  process.env.LOCALAPPDATA=path.relative(process.cwd(),empty);
  if (!path.isAbsolute(process.env.LOCALAPPDATA)) {
    assert.equal(findOpenCode(),realpathSync(exe),'a relative profile location is unusable for desktop lookup');
  }
  delete process.env.LOCALAPPDATA;
  assert.equal(findOpenCode(),realpathSync(exe));
  process.env.LOCALAPPDATA=empty;
  await rm(desktop);
  process.env.PATH = [empty, '"' + prefix + '"'].join(path.delimiter);
  assert.equal(findOpenCode(), realpathSync(exe), 'quoted Windows PATH entries may contain spaces');
  const shadow = path.join(empty, 'opencode.exe');
  await mkdir(shadow);
  process.env.PATH = [empty, prefix].join(path.delimiter);
  assert.equal(findOpenCode(), realpathSync(exe), 'a directory earlier in PATH must not mask a launcher');
  process.env.SIDEKICK_OPENCODE_BIN = shadow;
  assert.equal(findOpenCode(), realpathSync(exe), 'a configured directory must not mask a launcher');
  process.env.PATH = empty;
  for (const shim of ['opencode.cmd', 'opencode.ps1']) {
    process.env.SIDEKICK_OPENCODE_BIN = path.join(prefix, shim);
    assert.equal(findOpenCode(), realpathSync(exe), 'an explicit shim locates its off-PATH package executable');
  }
  await writeFile(path.join(prefix, 'other.cmd'), 'unrelated shim');
  process.env.SIDEKICK_OPENCODE_BIN = path.join(prefix, 'other.cmd');
  assert.equal(findOpenCode(), null);
  process.env.SIDEKICK_OPENCODE_BIN = path.join(prefix, 'opencode.cmd');
  await rm(exe);
  assert.equal(findOpenCode(), null, 'shims alone are not an OpenCode CLI');
  const scopedBin = path.join(prefix, 'node_modules', '@opencode', 'cli', 'bin');
  await mkdir(scopedBin, {recursive: true});
  const scopedExe = path.join(scopedBin, 'opencode.exe');
  await writeFile(scopedExe, 'stand-in for the v2 executable');
  assert.equal(findOpenCode(), realpathSync(scopedExe), 'the official v2 package resolves from an off-PATH shim');
  delete process.env.SIDEKICK_OPENCODE_BIN;
  process.env.PATH = prefix;
  assert.equal(findOpenCode(), realpathSync(scopedExe), 'the official v2 package resolves from PATH');
  await rm(scopedExe);
  // A folder where the executable should be is not accepted either.
  await mkdir(exe);
  assert.equal(findOpenCode(), null);
});

test('task latency averages only successful attempts with a recorded duration',async()=>{
  const memory='partial-route-latency';
  const worker=await freshWorker(memory);
  const route=worker.routes.find(r=>r.id==='groq');
  const base={route:route.profile,model:route.model,time:new Date().toISOString(),taskKind:'source'};
  const records=[{}, {elapsedMs:null}, {elapsedMs:'100'}, {elapsedMs:-10},
    {elapsedMs:0}, {elapsedMs:200}, {elapsedMs:900,error:'failed'}];
  await writeFile(path.join(root,memory),records.map(record=>JSON.stringify({...base,...record})).join('\n')+'\n');
  const row=(await worker.catalog()).find(r=>r.id===route.id).performance.source;
  assert.equal(row.completed,6);
  assert.equal(row.timedCompletions,2);
  assert.equal(row.meanSuccessMs,100);
});

test('a curated OpenRouter route keeps backed exact-model verdicts and its own operating history', async () => {
  const worker = await freshWorker('promoted-model-verdicts');
  const route = worker.routes.find(r => r.id === 'cohere');
  const model = route.model;
  const id = '7a69f294-201d-4d7e-b001-a9da377b2162';
  const attempt = {model, route:model, platform:'openrouter', delegationId:id, turn:1, taskKind:'source',
    requests:2, elapsedMs:700, tools:['propose_line_edit'], cooldown:Date.now()+60000,
    rateLimits:{observedAt:new Date().toISOString()}};
  const review = {model, route:model, kind:'answer_review', delegationId:id, turn:1, taskKind:'source', verdict:'accepted'};
  const records = [
    attempt, review,
    {...attempt, turn:2, tools:['read_file']}, {...review, turn:2, verdict:'incorrect'},
    {...attempt, turn:3, error:'failed'}, {...review, turn:3},
    {...attempt, turn:4, platform:'other'}, {...review, turn:4},
    {...review, turn:5},
    {...attempt, turn:6, model:'different/model:free'}, {...review, turn:6}
  ].map((e,i) => ({...e,time:new Date(Date.now()-12000+i).toISOString()}));
  await writeFile(path.join(root,'promoted-model-verdicts'),records.map(e=>JSON.stringify(e)).join('\n')+'\n');
  async function current() {
    return (await worker.catalog()).find(r=>r.id===route.id);
  }
  const row = await current();
  assert.deepEqual([row.performance.edit.reviewed,row.performance.edit.accepted],[1,1]);
  assert.deepEqual([row.performance.source.reviewed,row.performance.source.accepted],[1,0]);
  assert.equal(row.performance.source.attempts,0);
  assert.equal(row.performance.edit.meanSuccessMs,null);
  assert.equal(row.cooldownUntil,0);
  assert.equal(row.lastObservedQuota,undefined);
  assert.equal(row.lastAnswerReview.verdict,'incorrect');
  await worker.reviewAnswer({delegationId:id,turn:2,verdict:'accepted'});
  const revised = await current();
  assert.equal(revised.performance.source.reviewed,1);
  assert.equal(revised.performance.source.accepted,1);
  assert.equal(revised.lastAnswerReview.verdict,'accepted');
});

test('a discovered model retains sourced research across restarts before its first attempt', async t => {
  const memory='discovery-note-before-first-run';
  const model='fixture/researched:free';
  const source='https://openrouter.ai/api/v1/models/'+model+'/endpoints';
  const writer=await freshWorker(memory);
  t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network access')});
  const before=await writer.capabilityReport({view:'summary'});
  await writer.remember({model,capability:'vision',supported:false,source});
  const reader=await freshWorker(memory);
  const report=await reader.capabilityReport({view:'summary'});
  assert.equal(report.readyRoutes,before.readyRoutes);
  assert.equal(report.enabledRoutes,before.enabledRoutes);
  assert.equal(report.discoveredModelHistory.total,1);
  const [row]=report.discoveredModelHistory.models;
  assert.equal(row.model,model);
  assert.equal(row.lastObservedAt,null);
  assert.equal(row.performance,undefined);
  assert.equal(row.lastAnswerReview,undefined);
  assert.equal(row.capabilityNotes.length,1);
  const [note]=row.capabilityNotes;
  assert.ok(Number.isFinite(Date.parse(note.recordedAt)));
  assert.deepEqual(note,{capability:'vision',supported:false,source,recordedAt:note.recordedAt});
});

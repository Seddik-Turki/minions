import './test-support/isolated-profile.mjs';
// LM Studio and llama.cpp workers, exercised against independent loopback HTTP fixtures.
// No model, provider or other network host is contacted: any non-loopback request fails the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';

const bin = fileURLToPath(new URL('./bin/free-sidekick.mjs', import.meta.url));
let counter = 0;

// A fake OpenAI-compatible runtime. `kind` only changes the shape of its model list and the way it refuses
// a tool request it cannot serve (llama.cpp without a tool-capable chat template answers HTTP 500).
// `hang` ('models' or 'chat') sends the response headers and a partial body, then never finishes.
async function startRuntime(t, {kind, models = ['fixture-model'], toolCalls = true, wrongMarker = false, objectArguments = false, invalidArguments = false, chatStatus = 0, hang = '', beforeProbeReply}) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : null;
    seen.push({method: req.method, url: req.url, authorization: req.headers.authorization, body});
    const send = (status, value) => { res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(value)); };
    if ((hang === 'models' && req.url === '/v1/models') || (hang === 'chat' && req.url === '/v1/chat/completions')) {
      res.writeHead(200, {'Content-Type': 'application/json'});
      return res.write('{"data":[');
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      const data = models.map(id => ({id, object: 'model', owned_by: kind}));
      return send(200, kind === 'llamacpp' ? {object: 'list', data, models: models.map(name => ({name, model: name}))} : {object: 'list', data});
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return send(404, {error: {message: 'not found'}});
    const probe = body.tools?.some(tool => tool.function.name === 'record_marker');
    if (!probe && chatStatus) return send(chatStatus, {error: {message: 'busy'}});
    const message = (content, call) => send(200, {model: body.model, usage: {prompt_tokens: 12, completion_tokens: 6},
      choices: [{finish_reason: call ? 'tool_calls' : 'stop', message: call ? {role: 'assistant', content: null, tool_calls: [call]} : {role: 'assistant', content}}]});
    if (probe) {
      if (beforeProbeReply) await beforeProbeReply();
      if (!(typeof toolCalls === 'function' ? toolCalls(body.model) : toolCalls)) return kind === 'llamacpp' ? send(500, {error: {message: 'tools param requires --jinja flag'}}) : message('I will not call tools.');
      const marker = /value "([^"]+)"/.exec(body.messages.at(-1).content)[1];
      const args = {value: wrongMarker ? 'other' : marker};
      return message(null, {id: 'p1', type: 'function', function: {name: 'record_marker', arguments: invalidArguments ? '{' : objectArguments ? args : JSON.stringify(args)}});
    }
    const evidence = body.messages.findLast(m => m.role === 'tool');
    return evidence
      ? message(evidence.content)
      : message(null, {id: 'r1', type: 'function', function: {name: 'read_file', arguments: objectArguments ? {file:'<terminal>'} : '{"file":"<terminal>"}'}});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return {url: 'http://127.0.0.1:' + server.address().port, seen, chats: () => seen.filter(r => r.url === '/v1/chat/completions' && !r.body.tools?.some(tool => tool.function.name === 'record_marker'))};
}

function setEnv(t, values) {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, {SIDEKICK_ROOT: tmpdir(), SIDEKICK_ROUTES: '', SIDEKICK_OVH_ANONYMOUS: '0', SIDEKICK_OPENCODE_CLI: '0',
    SIDEKICK_GROQ_FREE_KEY: 'synthetic-groq', SIDEKICK_NVIDIA_FREE_KEY: 'synthetic-nvidia'}, values);
  t.after(() => { for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value; });
}
// Hosted providers are configured, so any request that is not to a loopback fixture is a leak.
function forbidHosted(t) {
  const real = globalThis.fetch, hosted = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (new URL(String(url)).hostname !== '127.0.0.1') { hosted.push(String(url)); throw Error('unexpected non-loopback request'); }
    return real(url, options);
  });
  return hosted;
}
async function freshWorker() {
  process.env.SIDEKICK_MEMORY = path.join(tmpdir(), 'local-runtimes-memory-' + process.pid + '-' + (++counter));
  return import('./worker.mjs?local-runtimes=' + counter);
}
const ask = {task: 'Read the code', terminalOutput: 'code 777', confidential: true};

test('an LM Studio route passes a real tool-use probe, then reads evidence over loopback only', async t => {
  const lm = await startRuntime(t, {kind: 'lmstudio', models: ['qwen/qwen3-4b', 'text-embedding-nomic']});
  setEnv(t, {SIDEKICK_LMSTUDIO_MODEL: 'qwen/qwen3-4b', SIDEKICK_LMSTUDIO_URL: lm.url});
  const hosted = forbidHosted(t);
  const worker = await freshWorker();
  const route = worker.routes.find(r => r.id === 'lmstudio');
  assert.deepEqual([route.tier, route.platform, route.transport, route.model], ['local', 'lmstudio', 'direct', 'qwen/qwen3-4b']);
  assert.deepEqual(route.capabilities, ['text', 'code', 'tools']);
  // Startup lists the model but runs no inference, so it cannot delay MCP initialization.
  const isProbe = r => r.body?.tools?.[0]?.function.name === 'record_marker';
  assert.deepEqual(lm.seen.map(r => r.method + ' ' + r.url), ['GET /v1/models']);
  assert.equal((await worker.catalog()).find(r => r.id === 'lmstudio').toolProbe, 'pending');
  const result = await worker.delegate({...ask, onlyRoute: 'lmstudio'});
  // The first delegation proves tool use with one probe before any task evidence is sent.
  const probes = lm.seen.filter(isProbe);
  assert.equal(probes.length, 1);
  assert.equal(probes[0].body.stream, false);
  assert.ok(lm.seen.indexOf(probes[0]) < lm.seen.findIndex(r => r.url === '/v1/chat/completions' && !isProbe(r)));
  assert.equal((await worker.catalog()).find(r => r.id === 'lmstudio').toolProbe, 'passed');
  await worker.delegate({...ask, onlyRoute: 'lmstudio'});
  assert.equal(lm.seen.filter(isProbe).length, 1, 'a passed probe is not repeated');
  assert.equal(result.status, 'completed');
  assert.equal(result.served.provider, 'lmstudio');
  assert.equal(result.served.model, 'qwen/qwen3-4b');
  assert.match(result.answer, /777/);
  assert.ok(lm.chats().length >= 2);
  assert.ok(lm.seen.every(r => r.authorization === undefined), 'a local runtime receives no credential');
  assert.deepEqual(hosted, []);
});

test('a llama.cpp route with object tool arguments connects and serves a delegation', async t => {
  const llama = await startRuntime(t, {kind: 'llamacpp', models: ['qwen2.5-coder-3b.gguf'], objectArguments:true});
  setEnv(t, {SIDEKICK_LLAMACPP_MODEL: 'qwen2.5-coder-3b.gguf', SIDEKICK_LLAMACPP_URL: llama.url});
  const hosted = forbidHosted(t);
  const worker = await freshWorker();
  assert.ok(worker.routes.some(r => r.id === 'llamacpp'));
  const result = await worker.delegate({...ask, onlyRoute: 'llamacpp'});
  assert.equal(result.status, 'completed');
  assert.deepEqual([result.served.provider, result.served.model], ['llamacpp', 'qwen2.5-coder-3b.gguf']);
  assert.match(result.answer, /777/);
  assert.deepEqual(hosted, []);
  const summary = await worker.capabilityReport({view: 'summary'});
  assert.equal(summary.providers.find(p => p.provider === 'llamacpp').models[0].tier, 'local');
});

test('a model that fails the probe tool call never receives task evidence and is withdrawn', async t => {
  const cases = [
    ['lmstudio', {toolCalls: false}, /did not make the requested tool call/],
    ['llamacpp', {toolCalls: false}, /rejected the tool-use probe with HTTP 500.*--jinja/],
    ['lmstudio', {wrongMarker: true}, /called record_marker without the expected marker value/],
    ['llamacpp', {invalidArguments: true}, /called record_marker with invalid JSON arguments/]
  ];
  for (const [kind, options, reason] of cases) {
    const fixture = await startRuntime(t, {kind, ...options});
    const prefix = kind === 'lmstudio' ? 'LMSTUDIO' : 'LLAMACPP';
    setEnv(t, {['SIDEKICK_' + prefix + '_MODEL']: 'fixture-model', ['SIDEKICK_' + prefix + '_URL']: fixture.url});
    const hosted = forbidHosted(t);
    const worker = await freshWorker();
    assert.ok(worker.routes.some(r => r.id === kind), 'listed at startup, but not yet verified');
    const result = await worker.delegate({...ask, onlyRoute: kind, nativeFallback: true});
    assert.equal(result.status, 'unavailable');
    assert.match(result.reason, new RegExp('Pinned route ' + kind + ' failed: .*' + reason.source));
    assert.equal(fixture.chats().length, 0, 'no evidence is sent to a runtime that failed the probe');
    assert.ok(!worker.routes.some(r => r.id === kind), 'the route is withdrawn');
    assert.match(worker.localSetupErrors[kind], reason);
    assert.deepEqual(hosted, []);
    t.mock.restoreAll();
    delete process.env['SIDEKICK_' + prefix + '_MODEL'];
    delete process.env['SIDEKICK_' + prefix + '_URL'];
  }
});

test('concurrent local delegations wait for the same tool probe before sending evidence', async t => {
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  const lm = await startRuntime(t, {kind:'lmstudio', toolCalls:false, beforeProbeReply:async ()=>{
    arrived.resolve();
    await release.promise;
  }});
  setEnv(t, {SIDEKICK_LMSTUDIO_MODEL:'fixture-model', SIDEKICK_LMSTUDIO_URL:lm.url});
  const hosted = forbidHosted(t);
  const worker = await freshWorker();
  const first = worker.delegate({...ask, onlyRoute:'lmstudio'});
  try {
    await arrived.promise;
    assert.equal((await worker.catalog()).find(r=>r.id==='lmstudio').toolProbe,'pending');
    const waiting = Promise.withResolvers();
    const signal = AbortSignal.timeout(5000);
    const subscribe = signal.addEventListener.bind(signal);
    t.mock.method(signal,'addEventListener',(type,listener,options)=>{
      subscribe(type,listener,options);
      if (type === 'abort') waiting.resolve();
    });
    const second = worker.delegate({...ask, onlyRoute:'lmstudio'}, {signal});
    await Promise.race([waiting.promise, second.then(()=>{ throw Error('Second delegation bypassed the probe'); })]);
    release.resolve();
    for (const result of await Promise.all([first, second])) assert.equal(result.status,'unavailable');
    assert.equal(lm.seen.filter(r=>r.body?.tools?.[0]?.function.name==='record_marker').length,1);
    assert.equal(lm.chats().length,0);
    assert.deepEqual(hosted,[]);
  } finally {
    release.resolve();
    await first;
  }
});

test('a model the runtime does not list is not registered at all', async t => {
  const fixture = await startRuntime(t, {kind: 'llamacpp', models: ['other']});
  setEnv(t, {SIDEKICK_LLAMACPP_MODEL: 'fixture-model', SIDEKICK_LLAMACPP_URL: fixture.url});
  const worker = await freshWorker();
  assert.ok(!worker.routes.some(r => r.id === 'llamacpp'));
  assert.match(worker.localSetupErrors.llamacpp, /does not list model fixture-model/);
  const result = await worker.delegate({...ask, onlyRoute: 'llamacpp'});
  assert.equal(result.reasonCode, 'route_disabled');
  assert.equal(fixture.chats().length, 0);
});

test('a runtime that stalls after sending headers times out instead of hanging', async t => {
  const stalled = await startRuntime(t, {kind: 'lmstudio', hang: 'chat'});
  const lists = await startRuntime(t, {kind: 'llamacpp', hang: 'models'});
  setEnv(t, {SIDEKICK_LMSTUDIO_URL: stalled.url, SIDEKICK_LLAMACPP_URL: lists.url, SIDEKICK_LOCAL_PROBE_MS: '300'});
  const runtimes = await import('./local-runtimes.mjs');
  // The probe's deadline covers reading the body, not only the headers.
  let started = Date.now();
  await assert.rejects(runtimes.probeToolUse('lmstudio', 'fixture-model'), /did not answer the tool-use probe \(timed out\)/);
  assert.ok(Date.now() - started < 3000, 'probe returned within its deadline');
  // The caller's own signal cancels a body read that never completes.
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error('cancelled by caller')), 150);
  started = Date.now();
  await assert.rejects(runtimes.listLocalModels('llamacpp', controller.signal), /cancelled by caller/);
  assert.ok(Date.now() - started < 3000);
  // A delegation to a stalling runtime fails over or ends quickly, with no evidence sent.
  setEnv(t, {SIDEKICK_LMSTUDIO_MODEL: 'fixture-model'});
  const worker = await freshWorker();
  started = Date.now();
  const result = await worker.delegate({...ask, onlyRoute: 'lmstudio'});
  assert.equal(result.status, 'unavailable');
  assert.match(result.reason, /did not answer the tool-use probe \(timed out\)/);
  assert.ok(Date.now() - started < 5000);
  assert.equal(stalled.chats().length, 0);
});

test('a runtime URL must be a plain loopback origin, and nothing is requested otherwise', async t => {
  for (const url of ['http://example.invalid:1234', 'https://127.0.0.1:1234', 'http://127.0.0.1.evil.example:1234', 'http://user:pass@127.0.0.1:1234', 'http://127.0.0.1:1234/v1', 'http://0.0.0.0:1234']) {
    setEnv(t, {SIDEKICK_LMSTUDIO_MODEL: 'qwen/qwen3-4b', SIDEKICK_LMSTUDIO_URL: url});
    const requests = [];
    t.mock.method(globalThis, 'fetch', async target => { requests.push(String(target)); throw Error('no request expected'); });
    const worker = await freshWorker();
    assert.ok(!worker.routes.some(r => r.id === 'lmstudio'), url);
    assert.match(worker.localSetupErrors.lmstudio, /SIDEKICK_LMSTUDIO_URL (must be a plain|is not a valid)/, url);
    const result = await worker.delegate({...ask, onlyRoute: 'lmstudio'});
    assert.equal(result.status, 'unavailable');
    assert.deepEqual(requests, [], url);
    t.mock.restoreAll();
  }
});

test('onlyRoute local fails over between local runtimes and never reaches a hosted provider', async t => {
  const lm = await startRuntime(t, {kind: 'lmstudio', chatStatus: 503});
  const llama = await startRuntime(t, {kind: 'llamacpp'});
  setEnv(t, {SIDEKICK_LMSTUDIO_MODEL: 'fixture-model', SIDEKICK_LMSTUDIO_URL: lm.url,
    SIDEKICK_LLAMACPP_MODEL: 'fixture-model', SIDEKICK_LLAMACPP_URL: llama.url, SIDEKICK_OPENROUTER_DISCOVERY: '1'});
  const hosted = forbidHosted(t);
  const worker = await freshWorker();
  assert.deepEqual(worker.routes.filter(r => r.tier === 'local').map(r => r.id).sort(), ['llamacpp', 'lmstudio']);
  const result = await worker.delegate({...ask, onlyRoute: 'local', prefer: undefined, nativeFallback: true});
  assert.equal(result.status, 'completed');
  // LM Studio refuses every request, so the answer must come from llama.cpp, whichever was tried first.
  assert.equal(result.served.provider, 'llamacpp');
  assert.match(result.answer, /777/);
  assert.ok(result.attempts.every(a => ['lmstudio', 'llamacpp'].includes(a.route)));
  assert.deepEqual(hosted, []);

  // With every local runtime failing the request ends unavailable: no native fallback, no hosted request.
  const failing = await startRuntime(t, {kind: 'llamacpp', chatStatus: 503});
  process.env.SIDEKICK_LLAMACPP_URL = failing.url;
  const worker2 = await freshWorker();
  const failed = await worker2.delegate({...ask, onlyRoute: 'local', nativeFallback: true});
  assert.equal(failed.status, 'unavailable');
  assert.notEqual(failed.status, 'native_fallback');
  assert.deepEqual(hosted, []);
});

test('onlyRoute local explains when no local runtime is connected, without any request to a hosted provider', async t => {
  setEnv(t, {SIDEKICK_LMSTUDIO_MODEL: '', SIDEKICK_LLAMACPP_MODEL: '', SIDEKICK_OLLAMA_MODEL: ''});
  const hosted = forbidHosted(t);
  const worker = await freshWorker();
  const result = await worker.delegate({...ask, onlyRoute: 'local'});
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reasonCode, 'route_disabled');
  assert.match(result.reason, /No local runtime is connected.*--runtime ollama\|lmstudio\|llamacpp/);
  assert.deepEqual(hosted, []);
  const unselected = await worker.delegate({...ask, onlyRoute: 'llamacpp'});
  assert.match(unselected.reason, /free-sidekick local use <model> --runtime llamacpp/);
});

// ---- CLI and MCP entry points ----
async function runCli(home, args, extra = {}) {
  const env = {...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home,
    SIDEKICK_ENV_FILE: path.join(home, 'absent.env'), SIDEKICK_OPENCODE_CLI: '0', SIDEKICK_OVH_ANONYMOUS: '0',
    SIDEKICK_GROQ_FREE_KEY: 'synthetic-groq', SIDEKICK_NVIDIA_FREE_KEY: 'synthetic-nvidia', SIDEKICK_OPENROUTER_FREE_KEY: '',
    FREELLMAPI_URL: '', SIDEKICK_MEMORY: path.join(home, 'memory'), ...extra};
  for (const key of ['SIDEKICK_LMSTUDIO_MODEL', 'SIDEKICK_LLAMACPP_MODEL', 'SIDEKICK_OLLAMA_MODEL', 'SIDEKICK_LMSTUDIO_URL', 'SIDEKICK_LLAMACPP_URL'])
    if (!(key in extra)) delete env[key];
  const child = spawn(process.execPath, [bin, ...args, '--workspace', home], {env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
  child.stdin.end();
  let stdout = '', stderr = '';
  child.stdout.on('data', d => stdout += d);
  child.stderr.on('data', d => stderr += d);
  const status = await new Promise(resolve => child.on('close', resolve));
  return {status, stdout, stderr};
}
async function profile(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'minions-local-runtime-'));
  t.after(() => rm(home, {recursive: true, force: true, maxRetries: 3}));
  return home;
}

test('connect local --runtime verifies a real delegation and saves the selection', async t => {
  for (const [kind, id, prefix] of [['lmstudio', 'lmstudio', 'LMSTUDIO'], ['llamacpp', 'llamacpp', 'LLAMACPP']]) {
    const fixture = await startRuntime(t, {kind, models: ['text-embedding-x', 'tool-model']});
    const home = await profile(t);
    const run = await runCli(home, ['connect', 'local', '--runtime', id], {['SIDEKICK_' + prefix + '_URL']: fixture.url});
    assert.equal(run.status, 0, run.stderr);
    const receipt = JSON.parse(run.stdout.slice(run.stdout.indexOf('{')));
    assert.equal(receipt.verified, true);
    assert.deepEqual([receipt.worker.provider, receipt.worker.model], [id, 'tool-model']);
    assert.deepEqual(receipt.servedAttemptTools, ['read_file']);
    const settings = JSON.parse(await readFile(path.join(home, '.free-sidekick', 'settings.json'), 'utf8'));
    assert.deepEqual(settings, {['SIDEKICK_' + prefix + '_MODEL']: 'tool-model', ['SIDEKICK_' + prefix + '_URL']: fixture.url});
    // The embedding model is skipped, and the probe plus the worker run reached only the fixture.
    assert.ok(!fixture.seen.some(r => r.body?.model === 'text-embedding-x'));
    assert.ok(fixture.chats().length >= 2);
  }
});

test('automatic selection skips unsupported IDs before spending the local probe budget', async t => {
  const models=['has spaces','x'.repeat(201),'name?','org/worker:v1'];
  for (const kind of ['lmstudio','llamacpp']) {
    const fixture=await startRuntime(t,{kind,models,toolCalls:id=>id==='org/worker:v1'});
    const home=await profile(t);
    const run=await runCli(home,['connect','local','--runtime',kind],{['SIDEKICK_'+kind.toUpperCase()+'_URL']:fixture.url});
    assert.equal(run.status,0,run.stderr);
    const receipt=JSON.parse(run.stdout.slice(run.stdout.indexOf('{')));
    assert.equal(receipt.verified,true);
    assert.equal(receipt.worker.model,'org/worker:v1');
    assert.deepEqual([...new Set(fixture.seen.filter(r=>r.body).map(r=>r.body.model))],['org/worker:v1']);
  }
});

test('duplicate inventory rows spend only one automatic probe per exact model ID', async t => {
  const fixture=await startRuntime(t,{kind:'lmstudio',models:['embed-1','plain','plain','plain','Plain'],
    toolCalls:model=>model==='Plain'});
  const home=await profile(t);
  const run=await runCli(home,['connect','local','--runtime','lmstudio'],{SIDEKICK_LMSTUDIO_URL:fixture.url});
  assert.equal(run.status,0,run.stderr);
  const receipt=JSON.parse(run.stdout.slice(run.stdout.indexOf('{')));
  assert.equal(receipt.verified,true);
  assert.equal(receipt.worker.model,'Plain');
  assert.equal(fixture.seen.filter(r=>r.body?.model==='plain').length,1);
});

test('connect local identifies the first untested model after the automatic probe limit', async t => {
  const fixture = await startRuntime(t, {kind:'lmstudio', models:['embed-1','one','two','three','four'],
    toolCalls: model => model === 'four'});
  const home = await profile(t);
  const args = ['connect','local','--runtime','lmstudio'];
  const env = {SIDEKICK_LMSTUDIO_URL:fixture.url};
  const first = await runCli(home,args,env);
  assert.equal(first.status,1);
  assert.match(first.stderr,/Tried 3 of 4 candidates. Next untested model: four/);
  assert.deepEqual(fixture.seen.filter(r=>r.body).map(r=>r.body.model),['one','two','three']);
  const retry = await runCli(home,[...args,'--model','four'],env);
  assert.equal(retry.status,0,retry.stderr);
  const receipt = JSON.parse(retry.stdout.slice(retry.stdout.indexOf('{')));
  assert.equal(receipt.verified,true);
  assert.equal(receipt.worker.model,'four');
});

test('connect local reports each failing runtime and saves nothing', async t => {
  const fixture = await startRuntime(t, {kind: 'lmstudio', toolCalls: false, models: ['plain']});
  const home = await profile(t);
  const run = await runCli(home, ['connect', 'local', '--runtime', 'lmstudio'], {SIDEKICK_LMSTUDIO_URL: fixture.url});
  assert.equal(run.status, 1, run.stderr + run.stdout);
  assert.match(run.stderr, /No local runtime passed.*did not make the requested tool call/s);
  await assert.rejects(readFile(path.join(home, '.free-sidekick', 'settings.json')), {code: 'ENOENT'});
  const empty = await startRuntime(t, {kind:'lmstudio', models:[]});
  const emptyRun = await runCli(home, ['connect','local','--runtime','lmstudio'], {SIDEKICK_LMSTUDIO_URL:empty.url});
  assert.equal(emptyRun.status, 1);
  assert.match(emptyRun.stderr, /LM Studio is reachable but lists no models/);
  assert.deepEqual(empty.seen.map(request => request.url), ['/v1/models']);
  await assert.rejects(readFile(path.join(home, '.free-sidekick', 'settings.json')), {code:'ENOENT'});
  const wrong = await runCli(home, ['connect', '--runtime', 'lmstudio']);
  assert.match(wrong.stderr, /Usage: free-sidekick connect local --runtime/);
  const bad = await runCli(home, ['local', 'list', '--runtime', 'lmstudio'], {SIDEKICK_LMSTUDIO_URL: 'http://example.invalid:1'});
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /plain http:\/\/127\.0\.0\.1:PORT origin/);
});

test('local list reads one inventory for many compatible models', async t => {
  const models = Array.from({length:64},(_,i)=>'model-'+i);
  models.splice(12,0,'invalid model id');
  for (const kind of ['lmstudio','llamacpp']) {
    const fixture = await startRuntime(t,{kind,models});
    const home = await profile(t);
    const listed = await runCli(home,['local','list','--runtime',kind],{['SIDEKICK_'+kind.toUpperCase()+'_URL']:fixture.url});
    assert.equal(listed.status,0,listed.stderr);
    const lines = listed.stdout.trimEnd().split(/\r?\n/);
    assert.deepEqual(lines.map(line=>line.split('  ')[0]),models);
    assert.match(lines[12],/unavailable: Select a/);
    assert.match(lines[13],/text, code, tools/);
    assert.deepEqual(fixture.seen.map(r=>r.url),['/v1/models']);
  }
});

test('local list and use select a runtime model only after it calls a tool', async t => {
  const good = await startRuntime(t, {kind: 'llamacpp', models: ['m1.gguf']});
  const home = await profile(t);
  const empty = await startRuntime(t, {kind: 'llamacpp', models: []});
  const emptyList = await runCli(home, ['local', 'list', '--runtime', 'llamacpp'], {SIDEKICK_LLAMACPP_URL: empty.url});
  assert.equal(emptyList.status, 0, emptyList.stderr);
  assert.equal(emptyList.stdout, '');
  assert.match(emptyList.stderr, /reachable but lists no models/);
  const urlEnv = {SIDEKICK_LLAMACPP_URL: good.url};
  const listed = await runCli(home, ['local', 'list', '--runtime', 'llamacpp'], urlEnv);
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /^m1\.gguf\s+text, code, tools/m);
  const used = await runCli(home, ['local', 'use', 'm1.gguf', '--runtime', 'llamacpp'], urlEnv);
  assert.equal(used.status, 0, used.stderr);
  assert.deepEqual(JSON.parse(await readFile(path.join(home, '.free-sidekick', 'settings.json'), 'utf8')),
    {SIDEKICK_LLAMACPP_MODEL: 'm1.gguf', SIDEKICK_LLAMACPP_URL: good.url});
  const refused = await runCli(home, ['local', 'use', 'unlisted', '--runtime', 'llamacpp'], urlEnv);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /does not list model unlisted/);
  assert.equal(JSON.parse(await readFile(path.join(home, '.free-sidekick', 'settings.json'), 'utf8')).SIDEKICK_LLAMACPP_MODEL, 'm1.gguf');
  const cleared = await runCli(home, ['local', 'off', '--runtime', 'llamacpp']);
  assert.equal(cleared.status, 0, cleared.stderr);
  assert.equal(JSON.parse(await readFile(path.join(home, '.free-sidekick', 'settings.json'), 'utf8')).SIDEKICK_LLAMACPP_MODEL, '');
});

// Starts `serve` and returns a JSON-RPC caller. Model and origin settings come from the files in `home` unless given.
function startServe(t, home, extra = {}) {
  const env = {...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, SIDEKICK_TOOLS: 'lean',
    SIDEKICK_ENV_FILE: path.join(home, 'absent.env'), SIDEKICK_OPENCODE_CLI: '0', SIDEKICK_OVH_ANONYMOUS: '0',
    SIDEKICK_GROQ_FREE_KEY: 'synthetic-groq', SIDEKICK_MEMORY: path.join(home, 'memory'), ...extra};
  for (const key of ['SIDEKICK_LMSTUDIO_MODEL', 'SIDEKICK_LLAMACPP_MODEL', 'SIDEKICK_OLLAMA_MODEL', 'SIDEKICK_LMSTUDIO_URL', 'SIDEKICK_LLAMACPP_URL'])
    if (!(key in extra)) delete env[key];
  const child = spawn(process.execPath, [bin, 'serve', '--workspace', home], {env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true});
  t.after(() => child.kill());
  const pending = new Map();
  let buffer = '';
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let i; (i = buffer.indexOf('\n')) >= 0;) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      pending.get(message.id)?.(message); pending.delete(message.id);
    }
  });
  let id = 0;
  return (method, params = {}) => new Promise((resolve, reject) => {
    const mine = ++id;
    const timer = setTimeout(() => reject(Error('no reply to ' + method)), 30000);
    pending.set(mine, message => { clearTimeout(timer); resolve(message); });
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: mine, method, params}) + '\n');
  });
}

test('the MCP server lists a connected LM Studio route and honors a local-only delegation', async t => {
  const lm = await startRuntime(t, {kind: 'lmstudio'});
  const home = await profile(t);
  const call = startServe(t, home, {SIDEKICK_LMSTUDIO_MODEL: 'fixture-model', SIDEKICK_LMSTUDIO_URL: lm.url});
  const list = await call('tools/list');
  const delegate = list.result.tools.find(tool => tool.name === 'delegate');
  assert.match(delegate.description, /Models \(route IDs for onlyRoute or prefer\): .*lmstudio\(/);
  assert.match(delegate.inputSchema.properties.onlyRoute.description, /ID local means any connected local runtime.*never reaches a hosted provider/s);
  assert.ok(!lm.seen.some(r => r.url === '/v1/chat/completions'), 'listing the tools ran no inference');
  const reply = await call('tools/call', {name: 'delegate', arguments: {task: 'Read the marker', terminalOutput: 'marker 4242', onlyRoute: 'local'}});
  const result = JSON.parse(reply.result.content[0].text);
  assert.equal(result.status, 'completed');
  assert.equal(result.served.provider, 'lmstudio');
  assert.match(result.answer, /4242/);
});

test('saved selections, including an aliased llama.cpp model, are routes in a later session', async t => {
  const llama = await startRuntime(t, {kind: 'llamacpp', models: ['my-alias']});
  const lm = await startRuntime(t, {kind: 'lmstudio', models: ['vendor/model-a']});
  const home = await profile(t);
  assert.equal((await runCli(home, ['local', 'use', 'my-alias', '--runtime', 'llamacpp'], {SIDEKICK_LLAMACPP_URL: llama.url})).status, 0);
  assert.equal((await runCli(home, ['local', 'use', 'vendor/model-a', '--runtime', 'lmstudio'], {SIDEKICK_LMSTUDIO_URL: lm.url})).status, 0);
  // A new session with no environment settings reads only the saved file.
  const call = startServe(t, home);
  const delegate = (await call('tools/list')).result.tools.find(tool => tool.name === 'delegate');
  assert.match(delegate.description, /llamacpp\(/);
  assert.match(delegate.description, /lmstudio\(/);
  const reply = await call('tools/call', {name: 'delegate', arguments: {task: 'Read the marker', terminalOutput: 'marker 99', onlyRoute: 'llamacpp'}});
  const result = JSON.parse(reply.result.content[0].text);
  assert.deepEqual([result.status, result.served.provider, result.served.model], ['completed', 'llamacpp', 'my-alias']);
  const local = JSON.parse((await call('tools/call', {name: 'delegate', arguments: {task: 'Read the marker', terminalOutput: 'marker 7', onlyRoute: 'local'}})).result.content[0].text);
  assert.equal(local.status, 'completed');
  assert.ok(['llamacpp', 'lmstudio'].includes(local.served.provider));
});

// Fetch calls to Ollama's default port fail and every request is logged, so a developer's real Ollama is never used.
async function blockOllama(home) {
  const log = path.join(home, 'requests.log'), mock = path.join(home, 'block-ollama.mjs');
  await writeFile(mock, [
    "import {appendFileSync} from 'node:fs';",
    'const real = globalThis.fetch;',
    'globalThis.fetch = async (url, options) => {',
    "  appendFileSync(process.env.TEST_LOG, String(url) + '\\n');",
    "  if (new URL(String(url)).port === '11434') throw Error('ollama is not running');",
    '  return real(url, options);',
    '};'].join('\n'));
  return {log, NODE_OPTIONS: '--import=' + pathToFileURL(mock).href};
}

test('connect local explains an inventory containing only embedding models without probing them', async t => {
  const lm = await startRuntime(t, {kind:'lmstudio', models:['text-embedding-x']});
  const home = await profile(t);
  const run = await runCli(home, ['connect','local','--runtime','lmstudio'], {SIDEKICK_LMSTUDIO_URL:lm.url});
  assert.equal(run.status,1);
  assert.match(run.stderr,/automatic selection skipped every ID.*tool-capable chat model.*--runtime lmstudio --model ID/);
  assert.ok(lm.seen.length > 0);
  assert.ok(lm.seen.every(request => !request.body?.model));
  await assert.rejects(readFile(path.join(home,'.free-sidekick','settings.json')), {code:'ENOENT'});
});

test('connect local reports why the installed Ollama candidate failed inspection', async t => {
  const home=await profile(t);
  const mock=path.join(home,'ollama-inventory.mjs');
  await writeFile(mock,`globalThis.fetch=async url=>{
    switch(new URL(url).pathname) {
      case '/api/tags': return Response.json({models:[{name:'plain:v1',size:20}]});
      case '/api/show': return Response.json({model_info:{'general.parameter_count':100},capabilities:['completion']});
      default: throw Error('Unexpected request');
    }
  };`);
  const run=await runCli(home,['connect','local','--runtime','ollama'],{NODE_OPTIONS:'--import='+pathToFileURL(mock).href});
  assert.equal(run.status,1,run.stdout);
  assert.match(run.stderr,/Model plain:v1: Ollama model does not advertise tool calls/);
  await assert.rejects(readFile(path.join(home,'.free-sidekick','settings.json')),{code:'ENOENT'});
});

test('connect local --model without --runtime means an Ollama model and never selects another runtime', async t => {
  const lm = await startRuntime(t, {kind: 'lmstudio', models: ['fixture-model']});
  const home = await profile(t);
  const blocked = await blockOllama(home);
  const extra = {SIDEKICK_LMSTUDIO_URL: lm.url, SIDEKICK_LMSTUDIO_MODEL: 'fixture-model', NODE_OPTIONS: blocked.NODE_OPTIONS, TEST_LOG: blocked.log};
  // Both the exact name LM Studio serves and a name nobody serves must fail: the flag is scoped to Ollama.
  for (const model of ['fixture-model', 'ghost:1']) {
    const run = await runCli(home, ['connect', 'local', '--model', model], extra);
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stderr, /No local runtime passed/);
    if (model === 'fixture-model') {
      assert.match(run.stderr, /explicit tag/);
    } else {
      assert.match(run.stderr, /Ollama is not reachable at http:\/\/127\.0\.0\.1:11434\. Start Ollama/);
    }
    assert.ok(run.stderr.includes('connect local --model '+model));
    assert.doesNotMatch(run.stderr, /lmstudio|LM Studio/);
  }
  assert.deepEqual(lm.seen, [], 'no request reached LM Studio');
  await assert.rejects(readFile(path.join(home, '.free-sidekick', 'settings.json')), {code: 'ENOENT'});
  const urls = (await readFile(blocked.log, 'utf8')).trim().split('\n');
  assert.ok(urls.every(url => new URL(url).port === '11434'), urls.join(', '));
});

test('connect local --runtime --model keeps that exact model and does not try another', async t => {
  const lm = await startRuntime(t, {kind: 'lmstudio', models: ['alpha', 'beta']});
  const home = await profile(t);
  const run = await runCli(home, ['connect', 'local', '--runtime', 'lmstudio', '--model', 'beta'], {SIDEKICK_LMSTUDIO_URL: lm.url});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout.slice(run.stdout.indexOf('{'))).worker.model, 'beta');
  assert.ok(lm.seen.every(r => r.body?.model === undefined || r.body.model === 'beta'), 'alpha was never requested');
  const missing = await runCli(home, ['connect', 'local', '--runtime', 'lmstudio', '--model', 'gamma'], {SIDEKICK_LMSTUDIO_URL: lm.url});
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /does not list model gamma/);
  assert.ok(!lm.seen.some(r => r.body?.model === 'alpha'));
});

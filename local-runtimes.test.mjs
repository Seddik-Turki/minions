import './test-support/isolated-profile.mjs';
// LM Studio and llama.cpp workers, exercised against independent loopback HTTP fixtures.
// No model, provider or other network host is contacted: any non-loopback request fails the test.
import {createJobs} from './jobs.mjs';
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
async function startRuntime(t, {kind, models = ['fixture-model'], toolCalls = true, wrongMarker = false, chatStatus = 0, hang = ''}) {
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
      const supportsTools = typeof toolCalls === 'function' ? toolCalls(body.model) : toolCalls;
      if (!supportsTools) return kind === 'llamacpp' ? send(500, {error: {message: 'tools param requires --jinja flag'}}) : message('I will not call tools.');
      const marker = /value "([^"]+)"/.exec(body.messages.at(-1).content)[1];
      return message(null, {id: 'p1', type: 'function', function: {name: 'record_marker', arguments: JSON.stringify({value: wrongMarker ? 'other' : marker})}});
    }
    const evidence = body.messages.findLast(m => m.role === 'tool');
    return evidence
      ? message(evidence.content)
      : message(null, {id: 'r1', type: 'function', function: {name: 'read_file', arguments: '{"file":"<terminal>"}'}});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return {url: 'http://127.0.0.1:' + server.address().port, setChatStatus(status) { chatStatus = status; }, seen, chats: () => seen.filter(r => r.url === '/v1/chat/completions' && !r.body.tools?.some(tool => tool.function.name === 'record_marker'))};
}

function setEnv(t, values) {
  const overrides = {SIDEKICK_ROOT: tmpdir(), SIDEKICK_ROUTES: '', SIDEKICK_OVH_ANONYMOUS: '0', SIDEKICK_OPENCODE_CLI: '0',
    SIDEKICK_GROQ_FREE_KEY: 'synthetic-groq', SIDEKICK_NVIDIA_FREE_KEY: 'synthetic-nvidia', ...values};
  const saved = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
  Object.assign(process.env, overrides);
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

test('a llama.cpp route with an aliased model ID connects and serves a delegation', async t => {
  const llama = await startRuntime(t, {kind: 'llamacpp', models: ['qwen2.5-coder-3b.gguf']});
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

test('a model that does not call the probe tool never receives task evidence and is withdrawn', async t => {
  const cases = [
    ['lmstudio', {toolCalls: false}, /did not make the requested tool call/],
    ['llamacpp', {toolCalls: false}, /rejected the tool-use probe with HTTP 500.*--jinja/],
    ['lmstudio', {wrongMarker: true}, /did not make the requested tool call/]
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

test('a model the runtime does not list is not registered at all', async t => {
  const fixture = await startRuntime(t, {kind: 'llamacpp', models: ['other']});
  setEnv(t, {SIDEKICK_LLAMACPP_MODEL: 'fixture-model', SIDEKICK_LLAMACPP_URL: fixture.url});
  const worker = await freshWorker();
  assert.ok(!worker.routes.some(r => r.id === 'llamacpp'));
  assert.match(worker.localSetupErrors.llamacpp, /does not list model fixture-model/);
  const result = await worker.delegate({...ask, onlyRoute: 'llamacpp'});
  assert.equal(result.reasonCode, 'route_disabled');
  assert.match(result.reason, /does not list model fixture-model/);
  assert.match(result.reason, /free-sidekick connect local --runtime llamacpp/);
  assert.equal(fixture.chats().length, 0);
});

test('ordinary delegation reports why its only configured local worker is unavailable', async t => {
  for (const listed of [false, true]) {
    const fixture = await startRuntime(t, {kind:'lmstudio', models:listed ? ['selected'] : [], toolCalls:false});
    setEnv(t, {SIDEKICK_LMSTUDIO_MODEL:'selected', SIDEKICK_LMSTUDIO_URL:fixture.url});
    const worker = await freshWorker();
    // Keep the fixture's configured runtime and remove unrelated hosted routes.
    worker.routes.splice(0, worker.routes.length, ...worker.routes.filter(r => r.platform === 'lmstudio'));
    const result = await worker.delegate({task:'Read the code', terminalOutput:'code 777'});
    assert.equal(result.reasonCode, listed ? 'routes_exhausted' : 'no_routes_configured');
    assert.match(result.reason, listed ? /did not make the requested tool call/ : /does not list model selected/);
    assert.match(result.reason, /free-sidekick connect local --runtime lmstudio/);
    assert.equal(fixture.chats().length, 0);
  }
});

test('two missing local models share a reconnect command and each names its runtime', async t => {
  const lmstudio = await startRuntime(t, {kind: 'lmstudio', models: ['other-lm']});
  const llamacpp = await startRuntime(t, {kind: 'llamacpp', models: ['other-cpp']});
  setEnv(t, {
    SIDEKICK_LMSTUDIO_MODEL: 'missing-lm', SIDEKICK_LMSTUDIO_URL: lmstudio.url,
    SIDEKICK_LLAMACPP_MODEL: 'missing-cpp', SIDEKICK_LLAMACPP_URL: llamacpp.url
  });
  const worker = await freshWorker();
  worker.routes.splice(0, worker.routes.length);
  const result = await worker.delegate({task: 'Read the code', terminalOutput: 'code 777'});
  assert.equal(result.reasonCode, 'no_routes_configured');
  assert.match(result.reason, /does not list model missing-lm/);
  assert.match(result.reason, /does not list model missing-cpp/);
  assert.match(result.reason, /run free-sidekick connect local\.$/);
  assert.deepEqual(result.attempts, []);
  assert.equal(lmstudio.chats().length + llamacpp.chats().length, 0);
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
  const task = {task: ask.task, terminalOutput: ask.terminalOutput, onlyRoute: 'local', nativeFallback: true};
  const result = await worker.delegate(task);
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
  const failed = await worker2.delegate(task);
  assert.equal(failed.status, 'unavailable');
  assert.notEqual(failed.status, 'native_fallback');
  assert.deepEqual(hosted, []);
});

test('a follow-up stays local when its previously successful runtime stops serving tasks', async t => {
  const lm = await startRuntime(t, {kind:'lmstudio'});
  setEnv(t, {SIDEKICK_LMSTUDIO_MODEL:'fixture-model', SIDEKICK_LMSTUDIO_URL:lm.url,
    SIDEKICK_LLAMACPP_MODEL:'', SIDEKICK_OLLAMA_MODEL:'', SIDEKICK_OPENROUTER_DISCOVERY:'1'});
  const hosted = forbidHosted(t);
  const worker = await freshWorker();
  const jobs = createJobs(worker.delegate);
  const first = await jobs.delegate({task:'Read the marker', terminalOutput:'marker 777', onlyRoute:'local', nativeFallback:true});
  assert.equal(first.status, 'completed');
  assert.equal(first.served.provider, 'lmstudio');
  assert.match(first.answer, /777/);

  lm.setChatStatus(503);
  const next = jobs.follow_up({delegationId:first.delegationId, afterTurn:1, task:'Check the marker again', reuseModel:true});
  const failed = await jobs.wait(next);
  assert.equal(failed.status, 'unavailable');
  assert.ok(failed.attempts.length > 0);
  assert.ok(failed.attempts.every(attempt => attempt.route === 'lmstudio'));
  assert.deepEqual(hosted, []);
});

test('a local-only follow-up can complete on the other connected runtime', async t => {
  const lm = await startRuntime(t, {kind:'lmstudio'});
  const cpp = await startRuntime(t, {kind:'llamacpp'});
  setEnv(t, {SIDEKICK_LMSTUDIO_MODEL:'fixture-model', SIDEKICK_LMSTUDIO_URL:lm.url,
    SIDEKICK_LLAMACPP_MODEL:'fixture-model', SIDEKICK_LLAMACPP_URL:cpp.url,
    SIDEKICK_OLLAMA_MODEL:'', SIDEKICK_OPENROUTER_DISCOVERY:'1'});
  const hosted = forbidHosted(t);
  const worker = await freshWorker();
  const jobs = createJobs(worker.delegate);
  const first = await jobs.delegate({task:'Read the marker', terminalOutput:'marker 777', onlyRoute:'local', nativeFallback:true});
  assert.equal(first.status,'completed');
  const runtimes = {lmstudio:lm, llamacpp:cpp};
  runtimes[first.served.provider].setChatStatus(503);

  const turn = jobs.follow_up({delegationId:first.delegationId, afterTurn:1, task:'Read the marker again', reuseModel:true});
  const reply = await jobs.wait(turn);
  assert.equal(reply.status,'completed');
  assert.equal(reply.served.provider,first.served.provider === 'lmstudio' ? 'llamacpp' : 'lmstudio');
  assert.match(reply.answer,/777/);
  assert.deepEqual(hosted, []);
});

test('onlyRoute local explains when no local runtime is connected, without any request to a hosted provider', async t => {
  setEnv(t, {SIDEKICK_LMSTUDIO_MODEL: '', SIDEKICK_LLAMACPP_MODEL: '', SIDEKICK_OLLAMA_MODEL: ''});
  const hosted = forbidHosted(t);
  const worker = await freshWorker();
  const result = await worker.delegate({...ask, onlyRoute: 'local'});
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reasonCode, 'route_disabled');
  assert.match(result.reason, /No local runtime is connected\. Run free-sidekick connect local to find a working model\./);
  assert.deepEqual(hosted, []);
  const unselected = await worker.delegate({...ask, onlyRoute: 'llamacpp'});
  assert.match(unselected.reason, /free-sidekick connect local --runtime llamacpp/);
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
    assert.equal(receipt.registered, true);
    assert.deepEqual([...receipt.registeredHosts].sort(), ['claude', 'codex']);
    const claude = JSON.parse(await readFile(path.join(home, '.mcp.json'), 'utf8'));
    assert.equal(claude.mcpServers['free-sidekick'].command, process.execPath);
    const codex = await readFile(path.join(home, '.codex', 'config.toml'), 'utf8');
    assert.match(codex, /\[mcp_servers\.free-sidekick\]/);
    assert.equal(await readFile(path.join(home, '.sidekick', 'fallback-policy'), 'utf8'), 'FreeOnly');
    const settings = JSON.parse(await readFile(path.join(home, '.free-sidekick', 'settings.json'), 'utf8'));
    assert.deepEqual(settings, {['SIDEKICK_' + prefix + '_MODEL']: 'tool-model', ['SIDEKICK_' + prefix + '_URL']: fixture.url});
    // The embedding model is skipped, and the probe plus the worker run reached only the fixture.
    assert.ok(!fixture.seen.some(r => r.body?.model === 'text-embedding-x'));
    assert.ok(fixture.chats().length >= 2);
  }
});

test('local reconnect recovers from a removed model using the saved endpoint', async t => {
  const models = ['old-model'];
  const fixture = await startRuntime(t, {kind: 'lmstudio', models});
  const home = await profile(t);
  const args = ['connect', 'local', '--runtime', 'lmstudio'];
  const first = await runCli(home, args, {SIDEKICK_LMSTUDIO_URL: fixture.url});
  assert.equal(first.status, 0, first.stderr);
  const settingsPath = path.join(home, '.free-sidekick', 'settings.json');
  const original = await readFile(settingsPath, 'utf8');

  models.length = 0;
  fixture.seen.length = 0;
  const empty = await runCli(home, args);
  assert.equal(empty.status, 1, empty.stderr);
  assert.match(empty.stderr, /LM Studio returned an empty model list/);
  assert.match(empty.stderr, /Load a chat model that supports tool calls/);
  assert.equal(await readFile(settingsPath, 'utf8'), original);
  assert.ok(fixture.seen.some(r => r.url === '/v1/models'));
  assert.ok(fixture.seen.every(r => r.method === 'GET'));

  models.push('text-embedding-only');
  const embeddings = await runCli(home, args);
  assert.equal(embeddings.status, 1, embeddings.stderr);
  assert.match(embeddings.stderr, /listed models, but none qualified for an automatic chat probe/);
  assert.ok(fixture.seen.every(r => r.method === 'GET'));
  assert.equal(await readFile(settingsPath, 'utf8'), original);

  models.push('new-model');
  fixture.seen.length = 0;
  const recovered = await runCli(home, args);
  assert.equal(recovered.status, 0, recovered.stderr);
  const receipt = JSON.parse(recovered.stdout.slice(recovered.stdout.indexOf('{')));
  assert.equal(receipt.verified, true);
  assert.equal(receipt.worker.model, 'new-model');
  const selected = JSON.parse(await readFile(settingsPath, 'utf8'));
  assert.equal(selected.SIDEKICK_LMSTUDIO_URL, fixture.url);
  assert.equal(selected.SIDEKICK_LMSTUDIO_MODEL, 'new-model');
  assert.ok(fixture.chats().length > 0);
  assert.ok(fixture.seen.filter(r => r.body).every(r => r.body.model === 'new-model'));
});

test('local reconnect checks the saved model first and replaces it after a failed tool probe', async t => {
  let working = 'beta';
  const fixture = await startRuntime(t, {kind: 'lmstudio', models: ['alpha', 'beta'], toolCalls: model => model === working});
  const home = await profile(t);
  const args = ['connect', 'local', '--runtime', 'lmstudio'];
  const first = await runCli(home, args, {SIDEKICK_LMSTUDIO_URL: fixture.url});
  assert.equal(first.status, 0, first.stderr);
  fixture.seen.length = 0;
  const reconnect = await runCli(home, args);
  assert.equal(reconnect.status, 0, reconnect.stderr);
  assert.ok(fixture.seen.filter(r => r.body).every(r => r.body.model === 'beta'));
  working = 'alpha';
  const pinned = await runCli(home, [...args, '--model', 'beta']);
  assert.equal(pinned.status, 1, pinned.stderr);
  fixture.seen.length = 0;
  const replacement = await runCli(home, args);
  assert.equal(replacement.status, 0, replacement.stderr);
  const probes = fixture.seen.filter(r => r.body?.tools?.some(tool => tool.function.name === 'record_marker'));
  assert.deepEqual(probes.slice(0, 2).map(r => r.body.model), ['beta', 'alpha']);
  const settings = JSON.parse(await readFile(path.join(home, '.free-sidekick', 'settings.json'), 'utf8'));
  assert.equal(settings.SIDEKICK_LMSTUDIO_MODEL, 'alpha');
});

test('connect local reports the bounded model search when candidates remain', async t => {
  const models = ['text-embedding-only', 'first', 'first', 'second', 'third', 'fourth'];
  const fixture = await startRuntime(t, {kind: 'lmstudio', toolCalls: false, models});
  const home = await profile(t);
  const run = await runCli(home, ['connect', 'local', '--runtime', 'lmstudio'], {
    SIDEKICK_LMSTUDIO_URL: fixture.url
  });
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(fixture.seen.filter(r => r.body?.tools).map(r => r.body.model), ['first', 'second', 'third']);
  assert.match(run.stderr, /Tried 3 of 4 candidates/);
  assert.match(run.stderr, /Candidate outside this batch: fourth/);
  assert.match(run.stderr, /did not make the requested tool call/);
  fixture.seen.length = 0;
  const retry = await runCli(home, ['connect', 'local', '--runtime', 'lmstudio'], {SIDEKICK_LMSTUDIO_URL:fixture.url});
  assert.equal(retry.status, 1, retry.stderr);
  const retried = fixture.seen.filter(r => r.body?.tools).map(r => r.body.model);
  assert.equal(retried.length, 3);
  assert.equal(retried[0], 'fourth');
  const skipped = ['first', 'second', 'third'].find(model => !retried.includes(model));
  assert.ok(retry.stderr.includes('Previously failed candidate available to retry: ' + skipped + '.'));
});

for (const [kind, outcome] of [['lmstudio', 'missing_tool_call'], ['llamacpp', 'probe_error']]) {
  test(kind + ' probe failures leave slots for untested models on reconnect', async t => {
    const models = ['a', 'b', 'c', 'd'];
    const fixture = await startRuntime(t, {kind, models, toolCalls:model => model === 'd'});
    const home = await profile(t);
    const args = ['connect', 'local', '--runtime', kind];
    const urlEnv = kind === 'lmstudio' ? 'SIDEKICK_LMSTUDIO_URL' : 'SIDEKICK_LLAMACPP_URL';
    const env = {[urlEnv]:fixture.url};
    const first = await runCli(home, args, env);
    assert.equal(first.status, 1);
    const readProbes = async () => (await readFile(path.join(home, 'memory'), 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line)).filter(row => row.kind === 'local_probe');
    const failures = await readProbes();
    assert.deepEqual(failures.map(row => row.model), ['a', 'b', 'c']);
    assert.ok(failures.every(row => row.runtime === kind && row.endpoint === fixture.url &&
      row.check === 'record_marker' && row.outcome === outcome && Number.isFinite(Date.parse(row.time))));
    // A second runtime with the same model names has its own probe history.
    const other = await startRuntime(t, {kind, models, toolCalls:false});
    assert.equal((await runCli(home, args, {[urlEnv]:other.url})).status, 1);
    assert.deepEqual(other.seen.filter(r => r.body).map(r => r.body.model), ['a', 'b', 'c']);
    fixture.seen.length = 0;
    const retry = await runCli(home, args, env);
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(fixture.seen.find(r => r.body)?.body.model, 'd');
    const last = (await readProbes()).at(-1);
    assert.deepEqual([last.model, last.endpoint, last.outcome], ['d', fixture.url, 'passed']);
  });
}

test('automatic local discovery skips IDs that explicit selection cannot use', async t => {
  const invalid = ['contains a space', 'x'.repeat(201), 'has=a'];
  const fixture = await startRuntime(t, {kind: 'lmstudio', models: [...invalid, 'local/model:1']});
  const home = await profile(t);
  const run = await runCli(home, ['connect', 'local', '--runtime', 'lmstudio'], {SIDEKICK_LMSTUDIO_URL: fixture.url});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout.slice(run.stdout.indexOf('{'))).worker.model, 'local/model:1');
  assert.ok(fixture.seen.filter(r => r.body?.model).every(r => r.body.model === 'local/model:1'));
});

test('a repeated model ID leaves a probe slot for a working local model', async t => {
  const fixture = await startRuntime(t, {kind: 'llamacpp', models: ['plain', 'plain', 'other', 'tools'],
    toolCalls: model => model === 'tools'});
  const home = await profile(t);
  const run = await runCli(home, ['connect', 'local', '--runtime', 'llamacpp'], {SIDEKICK_LLAMACPP_URL: fixture.url});
  assert.equal(run.status, 0, run.stderr);
  const receipt = JSON.parse(run.stdout.slice(run.stdout.indexOf('{')));
  assert.equal(receipt.worker.model, 'tools');
  assert.equal(receipt.verified, true);
  assert.equal(fixture.seen.filter(r => r.body?.model === 'plain').length, 1);
});

test('connect local reports each failing runtime and saves nothing', async t => {
  const fixture = await startRuntime(t, {kind: 'lmstudio', toolCalls: false, models: ['plain']});
  const home = await profile(t);
  const run = await runCli(home, ['connect', 'local', '--runtime', 'lmstudio'], {SIDEKICK_LMSTUDIO_URL: fixture.url});
  assert.equal(run.status, 1, run.stderr + run.stdout);
  assert.match(run.stderr, /No local runtime passed.*did not make the requested tool call/s);
  for (const file of ['.mcp.json', '.codex/config.toml', '.sidekick/fallback-policy']) {
    await assert.rejects(readFile(path.join(home, file)), {code: 'ENOENT'});
  }
  await assert.rejects(readFile(path.join(home, '.free-sidekick', 'settings.json')), {code: 'ENOENT'});
  const wrong = await runCli(home, ['connect', '--runtime', 'lmstudio']);
  assert.match(wrong.stderr, /Usage: free-sidekick connect local --runtime/);
  const bad = await runCli(home, ['local', 'list', '--runtime', 'lmstudio'], {SIDEKICK_LMSTUDIO_URL: 'http://example.invalid:1'});
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /plain http:\/\/127\.0\.0\.1:PORT origin/);
});

test('local list and use select a runtime model only after it calls a tool', async t => {
  const good = await startRuntime(t, {kind: 'llamacpp', models: ['m1.gguf']});
  const home = await profile(t);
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
  const settingsPath = path.join(home, '.free-sidekick', 'settings.json');
  const saved = await readFile(settingsPath, 'utf8');
  for (const args of [['off','lmstudio'], ['list','llamacpp'], ['use','m1.gguf','extra','--runtime','llamacpp'],
    ['off','--runtim','llamacpp'], ['off','--runtim=llamacpp'], ['off','--runtime=llamacpp','--runtime','ollama']]) {
    const invalid = await runCli(home, ['local', ...args], urlEnv);
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /--runtime/);
    assert.equal(await readFile(settingsPath, 'utf8'), saved);
  }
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

test('Ollama reconnect keeps a working selection and replaces a removed saved model', async t => {
  const home = await profile(t);
  const fixture = await startRuntime(t, {kind:'ollama'});
  const mock = path.join(home, 'ollama-reconnect.mjs');
  await writeFile(mock, `
    const real = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const target = new URL(url);
      if (target.origin !== 'http://127.0.0.1:11434') throw Error('Unexpected provider');
      const models = JSON.parse(process.env.TEST_MODELS);
      if (target.pathname === '/api/tags') return Response.json({models});
      if (target.pathname === '/api/show') {
        const found = models.some(m => m.name === JSON.parse(options.body).model);
        return found ? Response.json({model_info:{'general.parameter_count':10}, capabilities:['tools']})
          : new Response(null, {status:404});
      }
      if (target.pathname === '/v1/chat/completions') return real(process.env.TEST_SERVER + target.pathname, options);
      throw Error('Unexpected Ollama request');
    };
  `);
  const base = {NODE_OPTIONS:'--import='+pathToFileURL(mock).href, TEST_SERVER:fixture.url};
  const args = ['connect', 'local', '--runtime', 'ollama'];
  const saved = {name:'original:1',size:10}, smaller = {name:'replacement:1',size:5};
  for (const [models, expected] of [[[saved],saved], [[saved,smaller],saved], [[smaller],smaller]]) {
    const run = await runCli(home,args,{...base,TEST_MODELS:JSON.stringify(models)});
    assert.equal(run.status,0,run.stderr);
    assert.equal(JSON.parse(run.stdout.slice(run.stdout.indexOf('{'))).worker.model,expected.name);
  }
  const pinned = await runCli(home,[...args,'--model',saved.name],{...base,TEST_MODELS:JSON.stringify([smaller])});
  assert.equal(pinned.status,1);
  assert.match(pinned.stderr,/HTTP 404/);
  const settings = JSON.parse(await readFile(path.join(home,'.free-sidekick','settings.json'),'utf8'));
  assert.equal(settings.SIDEKICK_OLLAMA_MODEL,smaller.name);
});

test('connect local names the inspected Ollama model and its missing tool capability', async t => {
  const home = await profile(t);
  const mock = path.join(home, 'tool-less-ollama.mjs');
  await writeFile(mock, `globalThis.fetch = async url => {
    if (String(url) === 'http://127.0.0.1:11434/api/tags') {
      return Response.json({models: [{name: 'plain:1', size: 4}]});
    }
    if (String(url) === 'http://127.0.0.1:11434/api/show') {
      return Response.json({model_info: {'general.parameter_count': 4}, capabilities: ['completion']});
    }
    throw Error('Unexpected request in Ollama fixture');
  };`);
  const run = await runCli(home, ['connect', 'local', '--runtime', 'ollama'], {
    NODE_OPTIONS: '--import=' + pathToFileURL(mock).href
  });
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /plain:1.*does not advertise tool calls/);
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
  for (const extra of [['--runtim=lmstudio'], ['lmstudio'], ['--runtime=llamacpp','--runtime=lmstudio'],
    ['--model=alpha','--model=beta'], ['--model']]) {
    const refused = await runCli(home, ['connect','local',...extra], {SIDEKICK_LMSTUDIO_URL:lm.url});
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /--runtime|--model/);
    assert.equal(lm.seen.length, 0);
    await assert.rejects(readFile(path.join(home,'.free-sidekick','settings.json')), {code:'ENOENT'});
    await assert.rejects(readFile(path.join(home,'.mcp.json')), {code:'ENOENT'});
  }
  const run = await runCli(home, ['connect', 'local', '--runtime', 'lmstudio', '--model', 'beta'], {SIDEKICK_LMSTUDIO_URL: lm.url});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout.slice(run.stdout.indexOf('{'))).worker.model, 'beta');
  assert.ok(lm.seen.every(r => r.body?.model === undefined || r.body.model === 'beta'), 'alpha was never requested');
  const missing = await runCli(home, ['connect', 'local', '--runtime', 'lmstudio', '--model', 'gamma'], {SIDEKICK_LMSTUDIO_URL: lm.url});
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /does not list model gamma/);
  assert.ok(!lm.seen.some(r => r.body?.model === 'alpha'));
});

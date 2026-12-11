import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync, execFileSync} from 'node:child_process';
import {readFileSync, existsSync, realpathSync} from 'node:fs';
import {mkdtemp, writeFile, readFile, readdir, mkdir, rmdir, rm, chmod, symlink, readlink, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const bin = fileURLToPath(new URL('./bin/free-sidekick.mjs', import.meta.url));
// Synthetic keys stop the CLI from reading the developer's saved keys.
const env = {...process.env, SIDEKICK_GROQ_FREE_KEY: 'synthetic-groq', SIDEKICK_NVIDIA_FREE_KEY: 'synthetic-nvidia',
  SIDEKICK_OPENROUTER_FREE_KEY: '', SIDEKICK_OVH_ANONYMOUS: '0', SIDEKICK_OPENCODE_CLI: '0', FREELLMAPI_URL: '',
  // Never read the developer's real .env or saved settings in tests.
  SIDEKICK_ENV_FILE: path.join(tmpdir(), 'free-sidekick-no-such.env')};
// First lines of every fake OpenCode CLI that Minions may start: answer the "run --help" preflight with the
// options the isolated worker requires, before the fake does anything else.
const openCodeHelp = "if (process.argv.includes('--help')) { console.log(" +
  JSON.stringify('Usage: opencode run [message..]\n  --standalone\n  --model, -m\n  --agent\n  --format\n  --archived') + "); process.exit(0); }\n";

test('provider discovery applies the address selection timeout before its first request', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-network-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const preload = path.join(dir, 'fetch.mjs');
  await writeFile(preload, [
    "import {getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout} from 'node:net';",
    "setDefaultAutoSelectFamilyAttemptTimeout(Number(process.env.TEST_CONNECT_MS));",
    "globalThis.fetch = async () => {",
    "  console.error('connect-ms=' + getDefaultAutoSelectFamilyAttemptTimeout());",
    "  return Response.json({data:[]});",
    "};"
  ].join('\n'));
  for (const [initial, override, expected] of [[250, '', 5000], [8000, 'invalid', 8000], [8000, '1200', 1200]]) {
    const result = spawnSync(process.execPath, [
      '--import', pathToFileURL(preload).href,
      bin, 'discover', 'openrouter'
    ], {env:{...env, TEST_CONNECT_MS:String(initial), SIDEKICK_CONNECT_ATTEMPT_MS:override}, encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, new RegExp('^connect-ms=' + expected + '$', 'm'));
  }
});

test('a host can read the running server address selection settings', () => {
  const uri = 'sidekick://session/network';
  const requests = [
    {id:1, method:'resources/list'},
    {id:2, method:'resources/read', params:{uri}}
  ].map(message => JSON.stringify({jsonrpc:'2.0', ...message})).join('\n');
  const wire = execFileSync(process.execPath, [bin, 'serve'], {
    env:{...env, SIDEKICK_CONNECT_ATTEMPT_MS:'1700'}, input:requests+'\n', encoding:'utf8'
  });
  const replies = wire.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.ok(replies.find(reply => reply.id===1).result.resources.some(resource => resource.uri===uri));
  const settings = JSON.parse(replies.find(reply => reply.id===2).result.contents[0].text);
  assert.equal(settings.addressAttemptTimeoutMs, 1700);
  assert.equal(typeof settings.autoSelectFamily, 'boolean');
});

test('doctor and MCP identify an ignored timeout override without echoing its value', () => {
  const uri = 'sidekick://session/network';
  const request = JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri}}) + '\n';
  for (const override of ['invalid-timeout-marker', '5', '']) {
    const options = {encoding:'utf8', env:{...env, SIDEKICK_CONNECT_ATTEMPT_MS:override}};
    const panel = execFileSync(process.execPath, [bin,'doctor'], options);
    const wire = execFileSync(process.execPath, [bin,'serve'], {...options,input:request});
    const settings = JSON.parse(JSON.parse(wire).result.contents[0].text);
    assert.ok(settings.addressAttemptTimeoutMs >= 5000);
    assert.ok(panel.includes(settings.addressAttemptTimeoutMs + ' ms per attempt'));
    assert.equal(settings.ignoredAddressTimeoutOverride, override ? true : undefined);
    assert.equal(panel.includes('Ignored SIDEKICK_CONNECT_ATTEMPT_MS'), Boolean(override));
    assert.doesNotMatch(panel + wire, /invalid-timeout-marker/);
  }
});

// The last stdin write error per child. Writing to a server that has exited raises EPIPE (or similar)
// asynchronously; one listener per child keeps it from becoming an uncaught exception and keeps it as a diagnostic.
const stdinErrors = new WeakMap();
function guardStdin(child) {
  if (stdinErrors.has(child)) return;
  stdinErrors.set(child, null);
  child.stdin.on('error', error => stdinErrors.set(child, error));
}
// Send one JSON-RPC request and resolve with the first stdout line carrying its id. Rejects promptly if the
// server process fails to start or exits before replying, naming the request and the exit; every listener it
// adds is removed once it settles.
function rpc(child, message) {
  guardStdin(child);
  // Report only a write error from this request, not one left over from an earlier request.
  stdinErrors.set(child, null);
  const request = `request ${JSON.stringify(message.id)} (${[message.method, message.params?.name].filter(Boolean).join(' ')})`;
  return new Promise((resolve, reject) => {
    let buffer = '';
    const cleanup = () => {
      child.stdout.off('data', onData);
      child.off('error', onError);
      child.off('close', onClose);
    };
    const fail = text => {
      cleanup();
      const writeError = stdinErrors.get(child);
      reject(Error(`${request}: ${text}${writeError ? `; stdin ${writeError.code ?? writeError.message}` : ''}`));
    };
    function onData(chunk) {
      buffer += chunk;
      for (const line of buffer.split('\n')) {
        try { const parsed = JSON.parse(line); if (parsed.id === message.id) { cleanup(); resolve(parsed); return; } } catch {}
      }
    }
    function onError(error) { fail(`server process error: ${error.message}`); }
    // 'close' follows the last stdout data, so a reply written just before exit still resolves first.
    function onClose(code, signal) { fail(`server exited before replying (code ${code}, signal ${signal})`); }
    if (child.exitCode !== null || child.signalCode !== null)
      return fail(`server had already exited (code ${child.exitCode}, signal ${child.signalCode})`);
    child.stdout.on('data', onData);
    child.once('error', onError);
    child.once('close', onClose);
    child.stdin.write(JSON.stringify(message) + '\n');
  });
}

test('feedback evidence previews only whitelisted fields of the selected delegation',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'minions-feedback-'));
  const memory=path.join(dir,'history');
  const attempt={delegationId:'fixture',route:'sidekick-groq',model:'arbitrary private model',error:'private transcript',reason:'private reason',requests:1};
  const records=[attempt,{...attempt,kind:'route_start'},{...attempt,delegationId:'other'},
    ...[{platform:'groq',reason:'request_rejected',providerCode:'tool_use_failed',failedRound:2,
      failedRequestTools:{definitions:0,choice:'omitted',prompt:'private'}},
      {platform:'groq',reason:'request_rejected',providerCode:'tool_use_failed',failedRequestTools:{definitions:2,choice:'private'}},
      {reason:'quota_exhausted',requests:2,failedRound:3},{reason:'worker_error',error:'fetch failed',failedRound:'private'},
      {requests:0},{requests:'2'},{requests:2,failedRound:1},{}]
      .map(fields=>({delegationId:'fixture',...fields}))];
  await writeFile(memory,records.map(e=>JSON.stringify(e)).join('\n'));
  const run=spawnSync(process.execPath,[bin,'feedback','evidence','fixture'],{env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.doesNotMatch(run.stdout,/private|fixture|sidekick-groq/);
  assert.deepEqual(JSON.parse(run.stdout).attempts,[
    {outcome:'failed',reason:'unclassified',requests:1},
    {outcome:'failed',reason:'tool_use_failed',failedRound:2,failedRequestTools:{definitions:0,choice:'omitted'}},
    {outcome:'failed',reason:'tool_use_failed'},{outcome:'failed',reason:'quota_exhausted',requests:2,failedRound:3},
    {outcome:'failed',reason:'fetch_failed'},
    {outcome:'unknown',requests:0},{outcome:'unknown'},{outcome:'completed',requests:2},{outcome:'completed'}
  ].map(row=>({route:'uncatalogued',...row})));
});
test('feedback evidence reports a zero-attempt failure without copying prompt or route details',async t=>{
  const {dir}=await ownedTempDir(t,'minions-setup-feedback-');
  const memory=path.join(dir,'history');
  const base={kind:'turn_failed',delegationId:'private-id',name:'private task',reason:'private details'};
  const rows=[{...base,reasonCode:'no_routes_configured'},{...base,reasonCode:'no_routes_configured'},
    {...base,turn:2,reasonCode:'private code',attemptCount:0},{...base,turn:3,reasonCode:'route_disabled',attemptCount:1},
    {...base,turn:4,reasonCode:'capability_mismatch',attemptCount:0}];
  await writeFile(memory,rows.map(row=>JSON.stringify(row)).join('\n'));
  const run=spawnSync(process.execPath,[bin,'feedback','evidence','private-id'],{env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.doesNotMatch(run.stdout,/private/);
  const report=JSON.parse(run.stdout);
  assert.deepEqual(report.attempts,[]);
  assert.deepEqual(report.preflightFailures,[{turn:1,reason:'no_routes_configured'},{turn:4,reason:'capability_mismatch'}]);
});
test('feedback evidence keeps follow-up attempts and preflight failures attributable to their turns',async t=>{
  const {dir}=await ownedTempDir(t,'minions-follow-up-feedback-');
  const memory=path.join(dir,'history');
  const id='private-delegation';
  const rows=[
    {turn:1,requests:1,reason:'rate_limited'}, {turn:1,requests:2},
    {turn:2,kind:'turn_failed',reasonCode:'capability_mismatch',attemptCount:0},
    {turn:3,kind:'route_cancelled',requests:0}, {turn:'private-invalid-turn',requests:1}
  ];
  await writeFile(memory,rows.map(row=>JSON.stringify({...row,delegationId:id})).join('\n'));
  const result=spawnSync(process.execPath,[bin,'feedback','evidence',id],{env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.doesNotMatch(result.stdout,/private/);
  const report=JSON.parse(result.stdout);
  assert.deepEqual(report.attempts.map(({turn,outcome})=>[turn,outcome]),
    [[1,'failed'],[1,'completed'],[3,'cancelled'],[undefined,'completed']]);
  assert.deepEqual(report.preflightFailures,[{turn:2,reason:'capability_mismatch'}]);
});

test('feedback evidence preserves the final routing reason separately from the failed attempt',async t=>{
  const {dir}=await ownedTempDir(t,'minions-final-reason-');
  const memory=path.join(dir,'history');
  const final={kind:'turn_failed',reasonCode:'routes_exhausted',attemptCount:1};
  const rows=[{turn:1,requests:1},{turn:2,reason:'worker_error',error:'private marker'},
    {turn:2,...final},{turn:2,...final},{turn:3,...final,reasonCode:'private marker'},
    {turn:4,...final,attemptCount:'private marker'},{turn:null,...final}];
  await writeFile(memory,rows.map(row=>JSON.stringify({...row,delegationId:'sample'})).join('\n'));
  const run=(...args)=>spawnSync(process.execPath,[bin,'feedback','evidence','sample',...args],
    {env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'});
  const filtered=run('--turn','2');
  assert.equal(filtered.status,0,filtered.stderr);
  assert.doesNotMatch(filtered.stdout,/private marker/);
  const evidence=JSON.parse(filtered.stdout);
  assert.deepEqual(evidence.turnFailures,[{turn:2,reason:'routes_exhausted',attemptCount:1}]);
  assert.deepEqual(JSON.parse(run().stdout).turnFailures,evidence.turnFailures);
  assert.deepEqual(evidence.attempts.map(a=>a.reason),['worker_error']);
});

test('a shortened feedback preview still identifies why the selected turn stopped',async t=>{
  const {dir}=await ownedTempDir(t,'minions-long-feedback-');
  const history=path.join(dir,'history');
  const attempts=Array.from({length:24},()=>({reason:'worker_error',error:'private fixture',requests:1}));
  const rows=[...attempts,{kind:'turn_failed',reasonCode:'routes_exhausted',attemptCount:attempts.length}];
  await writeFile(history,rows.map(row=>JSON.stringify({...row,turn:2,delegationId:'sample'})).join('\n'));
  const options={cwd:dir,env:{...env,HOME:dir,USERPROFILE:dir,SIDEKICK_MEMORY:history},encoding:'utf8'};
  const evidence=execFileSync(process.execPath,[bin,'feedback','evidence','sample','--turn','2'],options);
  assert.equal(JSON.parse(evidence).attempts.length,24);
  await writeFile(path.join(dir,'evidence.json'),evidence);
  const preview=JSON.parse(execFileSync(process.execPath,[bin,'feedback','preview','--json','--title','Synthetic failure',
    '--summary','The follow-up exhausted the available routes.','--evidence-file','evidence.json'],options));
  assert.deepEqual(preview.truncated,['evidence']);
  assert.match(preview.body,/routes_exhausted/);
  assert.match(preview.body,/worker_error/);
  assert.doesNotMatch(preview.body,/private fixture/);
});

test('feedback evidence can isolate one turn without mixing retries or old records',async t=>{
  const {dir}=await ownedTempDir(t,'minions-turn-filter-');
  const memory=path.join(dir,'history');
  const rows=[{requests:1},{turn:2,requests:0,reason:'quota_exhausted'},{turn:2,requests:2},
    {turn:3,kind:'turn_failed',reasonCode:'route_disabled',attemptCount:0},{turn:null,requests:99}];
  await writeFile(memory,rows.map(row=>JSON.stringify({...row,delegationId:'sample'})).join('\n'));
  const run=(...args)=>spawnSync(process.execPath,[bin,'feedback','evidence','sample','--turn',...args],
    {env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'});
  const one=JSON.parse(run('1').stdout),two=JSON.parse(run('2').stdout),three=JSON.parse(run('3').stdout);
  assert.deepEqual(one.attempts.map(a=>a.requests),[1]);
  assert.deepEqual(two.attempts.map(a=>a.requests),[0,2]);
  assert.equal(two.preflightFailures,undefined);
  assert.deepEqual(three.attempts,[]);
  assert.deepEqual(three.preflightFailures,[{turn:3,reason:'route_disabled'}]);
  assert.match(run('4').stderr,/No recorded evidence/);
  for(const args of [[],['0'],['1.5'],['9007199254740992']]) assert.match(run(...args).stderr,/positive safe integer/);
});

test('feedback evidence indexes recorded failures without counting recovered retries',async t=>{
  const {dir}=await ownedTempDir(t,'minions-failed-turns-');
  const memory=path.join(dir,'history');
  const rows=[{turn:2,reason:'quota_exhausted'},{turn:2,requests:1},
    ...[10,undefined,3,10,null,'private'].map(turn=>({kind:'turn_failed',turn,error:'private'})),
    {delegationId:'another',turn:7,kind:'turn_failed'},{delegationId:'success',requests:1}];
  await writeFile(memory,rows.map(row=>JSON.stringify({delegationId:'sample',...row})).join('\n'));
  const run=(id,...extra)=>spawnSync(process.execPath,[bin,'feedback','evidence',id,'--failed-turns',...extra],
    {env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'});
  assert.deepEqual(JSON.parse(run('sample').stdout),{recordedFailedTurns:[1,3,10]});
  assert.deepEqual(JSON.parse(run('success').stdout),{recordedFailedTurns:[]});
  assert.equal(run('absent').status,1);
  assert.equal(run('sample','--turn','2').status,1);
});

test('feedback evidence can report a cancellation as the only attempt',async t=>{
  const {dir}=await ownedTempDir(t,'minions-cancel-feedback-');
  const memory=path.join(dir,'history');
  const rows=['route_start','route_cancelled'].map(kind=>({kind,delegationId:'cancel-fixture',
    route:'private route',reason:'private reason',name:'private task',requests:0}));
  await writeFile(memory,rows.map(row=>JSON.stringify(row)).join('\n'));
  const result=spawnSync(process.execPath,[bin,'feedback','evidence','cancel-fixture'],{
    env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.doesNotMatch(result.stdout,/private|cancel-fixture/);
  assert.deepEqual(JSON.parse(result.stdout).attempts,[{route:'uncatalogued',outcome:'cancelled',requests:0}]);
});
test('provider coverage separates local credentials, trials and catalog routes without leaking values',()=>{
  const settings={...env,SIDEKICK_CLOUDFLARE_FREE_KEY:'synthetic-private-cf',SIDEKICK_CLOUDFLARE_ACCOUNT_ID:''};
  const run=spawnSync(process.execPath,[bin,'providers','coverage'],{env:settings,encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.doesNotMatch(run.stdout,/synthetic-private-cf|synthetic-groq/);
  const {providers:rows,setupCounts}=JSON.parse(run.stdout);
  assert.equal(Object.values(setupCounts).reduce((sum,n)=>sum+n,0),rows.length);
  for(const state of new Set(rows.map(item=>item.state))) {
    assert.equal(setupCounts[state],rows.filter(item=>item.state===state).length);
  }
  const row=id=>rows.find(p=>p.provider===id);
  assert.equal(row('groq').state,'configured');
  const catalog=JSON.parse(readFileSync(new URL('./providers.json',import.meta.url),'utf8'));
  for(const item of rows) {
    const provider=catalog.find(p=>p.id===item.provider);
    for(const field of ['termsSource','termsCheckedAt','accountLimitsUrl']) {
      assert.equal(item[field],provider[field]??null);
    }
  }
  assert.ok(row('groq').routeIds.includes('groq'));
  assert.equal(row('opencode').state,'cli_disabled');
  assert.ok(row('opencode').routeIds.includes('oc-nemotron'));
  assert.equal(row('cloudflare').state,'account_id_missing');
  assert.match(row('cerebras').terms,/trial/i);
  assert.match(row('cerebras').setup,/keys set cerebras/);
});

test('the rpc test helper rejects promptly when the server exits before replying, and cleans up', async t => {
  // Fake servers: plain node scripts, so this checks only the harness.
  const fake = code => {
    const child = spawn(process.execPath, ['-e', code], {stdio: ['pipe', 'pipe', 'ignore']});
    child.stdout.setEncoding('utf8');
    t.after(() => child.kill());
    return child;
  };
  // Fails the test instead of hanging if rpc never settles. Generous enough for a slow process start.
  const settle = promise => Promise.race([promise.then(value => ({value}), error => ({error})),
    new Promise(resolve => setTimeout(() => resolve({hung: true}), 15000).unref())]);
  // Resolves once a fake server prints its first line (after its own setup).
  const ready = child => new Promise(resolve => child.stdout.once('data', resolve));
  const listeners = child => [child.stdout.listenerCount('data'), child.listenerCount('close'), child.listenerCount('error')];
  const request = {jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'delegate', arguments: {}}};
  const expectExit = async (child, code) => {
    const baseline = listeners(child);
    const started = Date.now();
    const outcome = await settle(rpc(child, request));
    assert.ok(!outcome.hung, 'rpc settled');
    const text = outcome.error?.message ?? '';
    assert.ok(text.startsWith('request 7 (tools/call delegate): server '), text);
    assert.match(text, /server (exited before replying|had already exited)/);
    assert.ok(text.includes(`(code ${code}, `), text);
    assert.ok(Date.now() - started < 15000);
    assert.deepEqual(listeners(child), baseline, 'listeners removed after a failure');
    return outcome.error.message;
  };
  // Exits at once without reading the request.
  const gone = fake('process.exit(3)');
  await expectExit(gone, 3);
  // A later request to the same dead server is refused immediately, with no write.
  assert.match(await expectExit(gone, 3), /had already exited/);
  // Reads the request, then exits without a reply.
  await expectExit(fake("process.stdin.once('data', () => process.exit(4))"), 4);
  // Closes its stdin, says so, then exits a little later.
  const closed = fake("process.stdin.destroy(); process.stdout.write('closed\\n'); setTimeout(() => process.exit(5), 300)");
  await ready(closed);
  await expectExit(closed, 5);
  // A stdin write error (EPIPE when a write races the exit). Windows does not reliably raise one, so it is
  // injected: an unhandled stream 'error' would throw, while the guard keeps it and the rejection names it.
  const piped = fake("process.stdin.once('data', () => setTimeout(() => process.exit(6), 100))");
  const pending = settle(rpc(piped, request));
  assert.doesNotThrow(() => piped.stdin.emit('error', Object.assign(Error('write EPIPE'), {code: 'EPIPE'})));
  const outcome = await pending;
  assert.match(outcome.error?.message ?? '', /server exited before replying \(code 6, signal null\); stdin EPIPE$/);
  // A reply written just before exit still resolves: stdout data arrives before 'close'.
  const lastWords = fake(String.raw`process.stdin.once('data', chunk => {
    const {id} = JSON.parse(String(chunk).split('\n')[0]);
    process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, result: 'bye'}) + '\n', () => process.exit(0));
  });`);
  assert.equal((await settle(rpc(lastWords, request))).value?.result, 'bye');
  // Normal replies are unchanged: other lines are skipped, a reply split across chunks resolves once.
  const echo = fake(String.raw`process.stdin.on('data', chunk => {
    const {id} = JSON.parse(String(chunk).split('\n')[0]);
    process.stdout.write('not json\n' + JSON.stringify({jsonrpc: '2.0', id: id + 1}) + '\n');
    const reply = JSON.stringify({jsonrpc: '2.0', id, result: {ok: true}});
    process.stdout.write(reply.slice(0, 10));
    setTimeout(() => process.stdout.write(reply.slice(10) + '\n'), 50);
  });`);
  const baseline = listeners(echo);
  assert.deepEqual(await rpc(echo, request), {jsonrpc: '2.0', id: 7, result: {ok: true}});
  assert.deepEqual(listeners(echo), baseline, 'listeners removed after a reply');
  assert.deepEqual((await rpc(echo, {...request, id: 8})).result, {ok: true});
});

// A temp folder owned by one test, removed when the test ends (also on failure). Child processes that may
// use it are registered with own() right after spawn, so their 'close' cannot be missed. Before removal,
// owned children still running are force-stopped and their close awaited. A child that has not closed
// within 5 s may still be writing, so the folder is then left in place and the hook fails instead.
async function ownedTempDir(t, prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  const owned = [];
  t.after(async () => {
    for (const {child} of owned) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    let timer;
    const allClosed = await Promise.race([Promise.all(owned.map(entry => entry.closed)).then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })]);
    clearTimeout(timer);
    if (!allClosed) throw Error(`a child process did not close within 5 s; left ${dir} in place`);
    await rm(dir, {recursive: true, force: true, maxRetries: 5});
  });
  const own = child => { owned.push({child, closed: new Promise(resolve => child.once('close', resolve))}); return child; };
  return {dir, own};
}
// Start `serve` in an owned temp workspace. extraEnv may be a function of the workspace (for files it needs).
async function serveInTempWorkspace(t, prefix, extraEnv = {}) {
  const {dir: workspace, own} = await ownedTempDir(t, prefix);
  const extra = typeof extraEnv === 'function' ? await extraEnv(workspace) : extraEnv;
  const child = own(spawn(process.execPath, [bin, 'serve', '--workspace', workspace], {
    env: {...env, SIDEKICK_MEMORY: path.join(workspace, 'memory'), ...extra}, stdio: ['pipe', 'pipe', 'inherit']}));
  child.stdout.setEncoding('utf8');
  return {workspace, child};
}

test('serve answers the MCP handshake and lists enabled free models in the delegate description', async t => {
  const {child} = await serveInTempWorkspace(t, 'sidekick-cli-');
  const init = await rpc(child, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  assert.equal(init.result.serverInfo.name, 'free-sidekick');
  const list = await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}});
  // Hosts resend tool definitions on every request: the default surface must stay small.
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['delegate', 'wait_many', 'follow_up', 'review_answer']);
  assert.ok(JSON.stringify(list.result).length < 4000, 'lean tool list stays under ~1K tokens');
  const delegate = list.result.tools.find(tool => tool.name === 'delegate');
  assert.equal(delegate.inputSchema.properties.compact.type,'boolean');
  assert.match(delegate.description, /Use instead of a native subagent/);
  assert.match(delegate.description, /nemotron\(slow,source\)/);
  assert.match(delegate.description, /groq\(fast,terminal\)/);
  assert.match(delegate.inputSchema.properties.maxRouteAttempts.description,/nativeFallback:false/);
  assert.doesNotMatch(delegate.description, /(^| )deepseek\(/, 'OVH disabled in this test');
  // Hidden tools still answer when called by name.
  const summary = await rpc(child, {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'capabilities', arguments: {view: 'summary'}}});
  const report = JSON.parse(summary.result.content[0].text);
  const nvidia = report.providers.find(p => p.provider === 'nvidia');
  assert.equal(nvidia.models.find(m => m.id === 'nemotron').card.speed, 'slow');
});

test('MCP omits incompatible OpenCode workers from the roster and explains them in the full capability report', async t => {
  const {child} = await serveInTempWorkspace(t, 'sidekick-incompatible-roster-', async workspace => {
    const fake = path.join(workspace, 'old.mjs');
    await writeFile(fake, "console.log('--model --agent --format');");
    return {SIDEKICK_OPENCODE_BIN:fake, SIDEKICK_OPENCODE_CLI:'1'};
  });
  const list = await rpc(child, {jsonrpc:'2.0', id:1, method:'tools/list', params:{}});
  const description = list.result.tools.find(tool => tool.name === 'delegate').description;
  assert.doesNotMatch(description, /oc-(deepseek|nemotron)\(/);
  assert.match(description, /groq\(/);
  const call = await rpc(child, {jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'capabilities', arguments:{view:'full'}}});
  const openCode = JSON.parse(call.result.content[0].text).filter(route => route.platform === 'opencode');
  assert.ok(openCode.length > 0);
  for (const route of openCode) {
    assert.equal(route.enabled, false);
    assert.match(route.unavailableReason, /--standalone/);
  }
});

test('both MCP surfaces explain an empty roster: blocked until reset, on cooldown, or both', async t => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'sidekick-roster-'));
  t.after(() => rm(workspace, {recursive: true, force: true}));
  // doctor-style fake: OpenCode counts as installed because the file exists; serve never runs it here.
  const fakeOpenCode = path.join(workspace, 'opencode.mjs');
  await writeFile(fakeOpenCode, openCodeHelp + "throw Error('must not run beyond --help');");
  const routes = JSON.parse(await readFile(new URL('./routes.json', import.meta.url), 'utf8'));
  const route = id => routes.find(r => r.id === id);
  const now = Date.now();
  const charge = id => ({time: new Date(now - 60000).toISOString(), route: route(id).profile, model: route(id).model,
    error: 'OpenCode reported a positive cost', reason: 'paid_usage_reported'});
  const limit = id => ({time: new Date(now - 60000).toISOString(), route: route(id).profile, model: route(id).model,
    error: 'Provider HTTP 429', reason: 'rate_limited', cooldown: now + 2 * 3600000, cooldownBasis: 'retry-after',
    providerDeadline: true, cooldownObservedAt: now - 60000});
  const keyed = ['nemotron', 'groq', 'groq-vision', 'laguna'], openCode = ['oc-deepseek', 'oc-nemotron'];
  const noKeys = {SIDEKICK_GROQ_FREE_KEY: '', SIDEKICK_NVIDIA_FREE_KEY: ''};
  const withOpenCode = {SIDEKICK_OPENCODE_CLI: '1', SIDEKICK_OPENCODE_BIN: fakeOpenCode};
  let run = 0;
  async function descriptions(extra, records) {
    const memory = path.join(workspace, 'memory-' + (++run));
    await writeFile(memory, records.map(r => JSON.stringify(r)).join('\n') + (records.length ? '\n' : ''));
    const out = {};
    for (const surface of ['lean', 'full']) {
      const child = spawn(process.execPath, [bin, 'serve', '--workspace', workspace], {
        env: {...env, ...extra, SIDEKICK_MEMORY: memory, ...(surface === 'full' ? {SIDEKICK_TOOLS: 'full'} : {})}, stdio: ['pipe', 'pipe', 'inherit']});
      child.stdout.setEncoding('utf8');
      try {
        await rpc(child, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
        const list = await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}});
        out[surface] = {delegate: list.result.tools.find(tool => tool.name === 'delegate').description, size: JSON.stringify(list.result).length};
        if (surface === 'full') out.spawn = list.result.tools.find(tool => tool.name === 'spawn').description;
      } finally { child.kill(); }
    }
    assert.ok(out.lean.size < 4000, 'lean tool list stays under ~1K tokens: ' + out.lean.size);
    return out;
  }
  // Both surfaces end with the same short roster note; check its meaning, not every word.
  function note(out) {
    const lean = out.lean.delegate.slice(out.lean.delegate.indexOf('No free model is ready'));
    assert.ok(lean.startsWith('No free model is ready'), out.lean.delegate);
    assert.ok(out.full.delegate.endsWith(lean) && out.spawn.endsWith(lean), 'full delegate and spawn share the lean note');
    for (const avoided of [/rate-limited/, /natively/, /only the user/i, /do not run/i, /returns retryAt/])
      assert.doesNotMatch(lean, avoided);
    return lean;
  }
  const blockedNote = (text, ids) => {
    assert.ok(text.includes(ids.join(', ') + ' blocked'), text);
    assert.match(text, /positive cost; review it with the user before free-sidekick reset <route>/);
  };
  const cooldownNote = text => assert.match(text, /on cooldown; check retryAt when present\.$/);
  // Blocked only: the only enabled routes are OpenCode routes blocked after a reported charge.
  const blocked = note(await descriptions({...noKeys, ...withOpenCode}, openCode.map(charge)));
  blockedNote(blocked, openCode);
  assert.doesNotMatch(blocked, /cooldown|retryAt/);
  // Cooldown only (two hours, beyond the one-hour horizon).
  const cooling = note(await descriptions({}, keyed.map(limit)));
  cooldownNote(cooling);
  assert.match(cooling, /all on cooldown/);
  assert.doesNotMatch(cooling, /blocked|reset/);
  // A cooldown that is not a rate limit (a consent wait) reads the same.
  const consent = note(await descriptions({}, keyed.map(id => ({...limit(id), reason: 'consent_required', cooldownBasis: 'consent-required'}))));
  cooldownNote(consent);
  // Mixed: OpenCode routes blocked, keyed routes on cooldown.
  const mixed = note(await descriptions(withOpenCode, [...openCode.map(charge), ...keyed.map(limit)]));
  blockedNote(mixed, openCode);
  assert.match(mixed, /the rest on cooldown/);
  cooldownNote(mixed);
  // One blocked route, the other OpenCode route only on cooldown.
  const single = note(await descriptions(withOpenCode, [charge('oc-deepseek'), limit('oc-nemotron'), ...keyed.map(limit)]));
  blockedNote(single, ['oc-deepseek']);
  assert.doesNotMatch(single, /oc-nemotron/);
  // A route both blocked and on cooldown is reported as blocked, since only a reset lifts it.
  blockedNote(note(await descriptions({...noKeys, ...withOpenCode}, [charge('oc-deepseek'), limit('oc-deepseek'), charge('oc-nemotron')])), openCode);
  // Within the one-hour horizon, a short cooldown leaves routes listed, each tagged as cooling.
  const shortLimit = id => ({...limit(id), cooldown: now + 30 * 60000});
  const compactTag = (text, id) => new RegExp('(^|[\\s:])' + id + '\\(([^)]*)\\)').exec(text)?.[2];
  const detailedTag = (text, id) => new RegExp('(?:^|[\\s:])' + id + ' = ([^|]+)').exec(text)?.[1];
  const short = await descriptions({}, keyed.map(shortLimit));
  assert.match(short.lean.delegate, /Models \(route IDs for onlyRoute or prefer\): .*groq\(/);
  assert.match(short.full.delegate, /Free models: .*groq = /);
  assert.doesNotMatch(short.full.delegate, /Free models now:/, 'a cooling route changes the heading');
  for (const text of [short.lean.delegate, short.spawn]) assert.match(compactTag(text, 'groq') ?? '', /cooldown/);
  assert.match(detailedTag(short.full.delegate, 'groq') ?? '', /cooldown/);
  // Mixed: one keyed route cooling briefly, the others ready; each is tagged on its own.
  const mixedShort = await descriptions({}, [shortLimit('groq')]);
  for (const text of [mixedShort.lean.delegate, mixedShort.spawn]) {
    assert.match(compactTag(text, 'groq') ?? '', /cooldown/, text);
    assert.doesNotMatch(compactTag(text, 'nemotron') ?? 'missing', /cooldown|missing/, text);
  }
  assert.match(mixedShort.full.delegate, /Free models: /);
  assert.doesNotMatch(mixedShort.full.delegate, /Free models now:/);
  assert.match(detailedTag(mixedShort.full.delegate, 'groq') ?? '', /cooldown/);
  assert.doesNotMatch(detailedTag(mixedShort.full.delegate, 'nemotron') ?? 'missing', /cooldown|missing/);
  // Preserved: a working roster lists only ready routes, and an unconfigured setup keeps its wording.
  const working = await descriptions(withOpenCode, [charge('oc-deepseek')]);
  assert.match(working.lean.delegate, /Models \(route IDs for onlyRoute or prefer\): .*oc-nemotron\(/);
  assert.doesNotMatch(working.lean.delegate, /oc-deepseek|reset/);
  assert.match(working.full.delegate, /Free models now: .*oc-nemotron = /);
  // All listed routes ready: the existing heading and no cooldown tags.
  assert.doesNotMatch(working.full.delegate, /cooldown/);
  assert.doesNotMatch(working.lean.delegate, /cooldown/);
  // The full surface's spawn carries the lean route list, not a second copy of the detailed model cards.
  assert.match(working.spawn, /Models \(route IDs for onlyRoute or prefer\): .*oc-nemotron\(/);
  assert.doesNotMatch(working.spawn, /oc-deepseek/, 'a blocked route is not offered');
  assert.doesNotMatch(working.spawn, /Free models now:| = /, 'no detailed model cards');
  assert.ok(working.spawn.length < working.full.delegate.length,
    `spawn (${working.spawn.length}) is shorter than full delegate (${working.full.delegate.length})`);
  const unconfigured = await descriptions(noKeys, []);
  assert.match(unconfigured.lean.delegate, /No free model is available right now\.$/);
  assert.match(unconfigured.full.delegate, /No free model is configured yet\. Run `free-sidekick doctor` for setup steps\.$/);
});

test('follow_up returns compact views on the lean surface, for new and replayed turns, and full views on request', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-follow-up-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const workspace = path.join(dir, 'ws');
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'build.log'), 'step 1 ok\nERROR E42 disk full\n');
  // A provider stub loaded into the server process: it answers like a free model and counts requests.
  const netLog = path.join(dir, 'net.log');
  await writeFile(path.join(dir, 'stub.mjs'), `import {appendFileSync} from 'node:fs';
globalThis.fetch=async(url,opts)=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
  if(!opts?.body) throw Error('offline');
  const body=JSON.parse(opts.body), last=body.messages.at(-1);
  const message=body.tools && last.role!=='tool'
    ? {role:'assistant',tool_calls:[{id:'c1',type:'function',function:{name:'read_file',arguments:JSON.stringify({file:'build.log'})}}]}
    : {role:'assistant',content:'build.log:2 ERROR E42 disk full'};
  return new Response(JSON.stringify({model:body.model,choices:[{message,finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:2}}),{headers:{'content-type':'application/json'}});};`);
  const requests = async () => (await readFile(netLog, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
  async function session(surface) {
    const child = spawn(process.execPath, [bin, 'serve', '--workspace', workspace], {stdio: ['pipe', 'pipe', 'inherit'], env: {...env,
      SIDEKICK_NVIDIA_FREE_KEY: '', SIDEKICK_MEMORY: path.join(dir, 'memory-' + surface), SIDEKICK_TOOLS: surface === 'full' ? 'full' : '',
      NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'stub.mjs')).href}});
    child.stdout.setEncoding('utf8');
    t.after(() => child.kill());
    let id = 0;
    const call = async (name, args) => {
      const reply = await rpc(child, {jsonrpc: '2.0', id: ++id, method: 'tools/call', params: {name, arguments: args}});
      return reply.result.isError ? {error: reply.result.content[0].text} : JSON.parse(reply.result.content[0].text);
    };
    await rpc(child, {jsonrpc: '2.0', id: ++id, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
    const tools = (await rpc(child, {jsonrpc: '2.0', id: ++id, method: 'tools/list', params: {}})).result.tools;
    assert.equal(tools.find(tool => tool.name === 'follow_up').inputSchema.properties.compact.type, 'boolean', surface);
    const schema = tools.find(tool => tool.name === 'delegate').inputSchema;
    const namePattern = new RegExp(schema.properties.name.pattern);
    assert.ok(namePattern.test('build-reader_1') && namePattern.test('a'.repeat(48)), surface);
    assert.ok(!namePattern.test('') && !namePattern.test('a'.repeat(49)) && !namePattern.test('two words'), surface);
    assert.ok(!schema.required.includes('name'), surface);
    const first = await call('delegate', {name:'build-reader_1', task: 'First error?', files: ['build.log']});
    assert.equal(first.name, 'build-reader_1', surface);
    assert.equal(first.status, 'completed', JSON.stringify(first));
    const followUp = {delegationId: first.delegationId, afterTurn: 1, task: 'Which line?'};
    const started = await call('follow_up', followUp);
    const [finished] = (await call('wait_many', {delegationIds: [first.delegationId], timeoutMs: 20000})).workers;
    assert.equal(finished.status, 'completed');
    const before = await requests();
    return {call, followUp, started, finished, before};
  }
  // Lean (default) surface.
  const lean = await session('lean');
  assert.equal(lean.started.attempts, undefined, 'new turn is compact');
  assert.equal(typeof lean.started.attemptCount, 'number');
  const replay = await lean.call('follow_up', lean.followUp);
  assert.equal(replay.attempts, undefined, 'replay is compact');
  assert.equal(replay.turn, 2);
  assert.equal(replay.answer, lean.finished.answer);
  const fullReplay = await lean.call('follow_up', {...lean.followUp, compact: false});
  assert.ok(Array.isArray(fullReplay.attempts) && fullReplay.attempts.length > 0, 'compact:false opts into full attempts');
  assert.equal(await requests(), lean.before, 'replays start no worker and send no provider request');
  // Inherited restrictions still apply; compact alone is not a restriction change.
  assert.match((await lean.call('follow_up', {...lean.followUp, afterTurn: 2, task: 'Another?', nativeFallback: true})).error, /inherits nativeFallback/);
  // Full surface: unchanged unless compact:true is passed.
  const full = await session('full');
  assert.ok(Array.isArray(full.started.attempts), 'full surface keeps the full view');
  assert.ok((await full.call('follow_up', full.followUp)).attempts.length > 0);
  const compactReplay = await full.call('follow_up', {...full.followUp, compact: true});
  assert.equal(compactReplay.attempts, undefined);
  assert.equal(typeof compactReplay.attemptCount, 'number');
  assert.equal(await requests(), full.before);
});

test('when the host stops reading output, serve cancels a running OpenCode worker and removes its staged inputs', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-broken-output-'));
  t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5}));
  const workspace = path.join(dir, 'ws');
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'build.log'), 'step 1 ok\nERROR E42 disk full\n');
  // Synthetic OpenCode CLI: records its pid and working folder, then stays busy. It gets an allowlisted
  // environment, so the paths are written into the script.
  const info = path.join(dir, 'worker.json');
  await writeFile(path.join(dir, 'opencode.mjs'), `${openCodeHelp}import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(info)}, JSON.stringify({pid: process.pid, cwd: process.cwd()}));
setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 30000);`);
  await writeFile(path.join(dir, 'offline.mjs'), "globalThis.fetch = async () => { throw Error('offline'); };");
  const memory = path.join(dir, 'memory');
  const server = spawn(process.execPath, [bin, 'serve', '--workspace', workspace], {stdio: ['pipe', 'pipe', 'ignore'], env: {...env,
    SIDEKICK_GROQ_FREE_KEY: '', SIDEKICK_NVIDIA_FREE_KEY: '', SIDEKICK_OPENCODE_CLI: '1', SIDEKICK_OPENCODE_BIN: path.join(dir, 'opencode.mjs'),
    SIDEKICK_MEMORY: memory, NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'offline.mjs')).href}});
  server.stdout.setEncoding('utf8');
  let worker;
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  t.after(() => { if (worker && alive(worker.pid)) process.kill(worker.pid); if (server.exitCode === null) server.kill(); });
  const exited = new Promise(resolve => server.once('exit', code => resolve(code)));
  await rpc(server, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  const reply = await rpc(server, {jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'delegate',
    arguments: {task: 'First error?', files: ['build.log'], onlyRoute: 'oc-deepseek', background: true}}});
  assert.equal(JSON.parse(reply.result.content[0].text).status, 'running');
  const deadline = Date.now() + 15000;
  while (!worker && Date.now() < deadline) { try { worker = JSON.parse(await readFile(info, 'utf8')); } catch { await new Promise(r => setTimeout(r, 50)); } }
  assert.ok(worker && alive(worker.pid), 'the worker is running');
  const staged = path.dirname(worker.cwd);
  assert.ok(readFileSync(path.join(worker.cwd, 'inputs', '1.txt'), 'utf8').includes('E42'), 'inputs were staged');
  // The host stops reading the server's output but keeps its input open; the next reply hits the broken pipe.
  server.stdout.destroy();
  server.stdin.write(JSON.stringify({jsonrpc: '2.0', id: 3, method: 'ping'}) + '\n');
  // The watchdog stays referenced while waiting, so a hung server still fails the test after 10 s, and is
  // cleared once the race settles so it never keeps the test process alive afterwards.
  let watchdog;
  const code = await Promise.race([exited, new Promise(resolve => { watchdog = setTimeout(() => resolve('timeout'), 10000); })])
    .finally(() => clearTimeout(watchdog));
  assert.equal(code, 0, 'the server exits by itself');
  for (let i = 0; i < 30 && alive(worker.pid); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(alive(worker.pid), false, 'the worker was stopped');
  assert.equal((await import('node:fs')).existsSync(staged), false, 'staged input copies were removed');
  assert.match(await readFile(memory, 'utf8'), /"kind":"route_cancelled"/, 'the cancel was recorded');
});

test('at stdin EOF, serve answers pending requests, then cancels background OpenCode work and removes staged inputs', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-eof-'));
  t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5}));
  const workspace = path.join(dir, 'ws');
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'build.log'), 'step 1 ok\nERROR E42 disk full\n');
  await writeFile(path.join(dir, 'offline.mjs'), "globalThis.fetch = async () => { throw Error('offline'); };");
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // One run: start a background OpenCode job, optionally send a final request that is still pending, close stdin.
  async function run(name, {finalWaitMs, graceMs}) {
    const info = path.join(dir, name + '-worker.json'), memory = path.join(dir, name + '-memory');
    // Synthetic OpenCode CLI: records its pid and working folder, then stays busy.
    await writeFile(path.join(dir, name + '-opencode.mjs'), `${openCodeHelp}import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(info)}, JSON.stringify({pid: process.pid, cwd: process.cwd()}));
setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 30000);`);
    const server = spawn(process.execPath, [bin, 'serve', '--workspace', workspace], {stdio: ['pipe', 'pipe', 'ignore'], env: {...env,
      SIDEKICK_GROQ_FREE_KEY: '', SIDEKICK_NVIDIA_FREE_KEY: '', SIDEKICK_OPENCODE_CLI: '1', SIDEKICK_OPENCODE_BIN: path.join(dir, name + '-opencode.mjs'),
      SIDEKICK_MEMORY: memory, ...(graceMs ? {SIDEKICK_CLOSE_GRACE_MS: String(graceMs)} : {}),
      NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'offline.mjs')).href}});
    server.stdout.setEncoding('utf8');
    let out = '', worker;
    server.stdout.on('data', chunk => out += chunk);
    t.after(() => { if (worker && alive(worker.pid)) process.kill(worker.pid); if (server.exitCode === null) server.kill(); });
    const exited = new Promise(resolve => server.once('exit', code => resolve(code)));
    await rpc(server, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
    const started = await rpc(server, {jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'delegate',
      arguments: {task: 'First error?', files: ['build.log'], onlyRoute: 'oc-deepseek', background: true}}});
    const delegationId = JSON.parse(started.result.content[0].text).delegationId;
    for (let i = 0; i < 300 && !worker; i++) { try { worker = JSON.parse(await readFile(info, 'utf8')); } catch { await sleep(50); } }
    assert.ok(worker && alive(worker.pid), name + ': the background worker is running');
    if (finalWaitMs) server.stdin.write(JSON.stringify({jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: {name: 'wait_many', arguments: {delegationIds: [delegationId], timeoutMs: finalWaitMs}}}) + '\n');
    server.stdin.end();
    const closedAt = Date.now();
    let watchdog;
    const code = await Promise.race([exited, new Promise(resolve => { watchdog = setTimeout(() => resolve('timeout'), 15000); })])
      .finally(() => clearTimeout(watchdog));
    const elapsed = Date.now() - closedAt;
    assert.equal(code, 0, name + ': the server exits by itself');
    for (let i = 0; i < 30 && alive(worker.pid); i++) await sleep(100);
    assert.equal(alive(worker.pid), false, name + ': the background worker was stopped');
    assert.equal((await import('node:fs')).existsSync(path.dirname(worker.cwd)), false, name + ': staged input copies were removed');
    assert.match(await readFile(memory, 'utf8'), /"kind":"route_cancelled"/, name + ': the cancel was recorded');
    const replies = out.split('\n').filter(Boolean).map(line => JSON.parse(line));
    return {elapsed, final: replies.find(reply => reply.id === 3)};
  }
  // A final request accepted before EOF is answered in full, then the background job is cancelled.
  const pending = await run('pending', {finalWaitMs: 1000});
  assert.equal(JSON.parse(pending.final.result.content[0].text).workers[0].status, 'running', 'the pending reply was delivered');
  assert.ok(pending.elapsed >= 900, 'the server waited for the pending reply');
  // No pending request: shut down at once.
  const idle = await run('idle', {});
  assert.ok(idle.elapsed < 5000, 'idle EOF shuts down promptly: ' + idle.elapsed);
  // A pending request that outlasts the grace period: the bounded grace still cancels and cleans up.
  const slow = await run('grace', {finalWaitMs: 20000, graceMs: 300});
  assert.ok(slow.elapsed < 8000, 'the grace period bounds shutdown: ' + slow.elapsed);
});

test('Codex reinstall replaces only the managed table and keeps unrelated TOML, including look-alike text', async t => {
  const {dir: workspace} = await ownedTempDir(t, 'sidekick-codex-toml-');
  await mkdir(path.join(workspace, '.codex'));
  const userBefore = [
    'model = "gpt-5"',
    'notes = """',
    '[mcp_servers.free-sidekick]',
    '# free-sidekick:start',
    'still inside the string \\"""',
    '"""',
    "banner = '''",
    '[[not.an.array]]',
    "'''",
    '',
    '# Hand-written entry, kept before the table it describes',
  ];
  const legacy = [
    "[mcp_servers.'free-sidekick'] # added by hand",
    'command = "old-node"',
    'args = ["old"]',
    "[mcp_servers.'free-sidekick'.env] # old env",
    'X = "1"',
  ];
  const userAfter = [
    '',
    '# Notes about the next server stay with it.',
    '[mcp_servers."odd]name#x"] # trailing comment',
    'command = "odd-tool"',
    '',
    '[[profiles]]',
    'name = "a"',
    '',
    '[[profiles]]',
    'name = "b"',
    '',
    '[mcp_servers.other] # neighbour',
    'command = "other-tool"',
  ];
  const config = path.join(workspace, '.codex', 'config.toml');
  await writeFile(config, [...userBefore, ...legacy, ...userAfter, ''].join('\n'));
  const install = () => execFileSync(process.execPath, [bin, 'install', '--workspace', workspace, '--host', 'codex'], {env, encoding: 'utf8'});
  install();
  const first = await readFile(config, 'utf8');
  // Everything except the legacy managed table is kept, byte for byte and in order; the managed block follows.
  const [user, managed] = first.split('# free-sidekick:start (managed by `free-sidekick install`)\n');
  assert.equal(user, [...userBefore, ...userAfter, '', ''].join('\n'));
  assert.ok(managed.startsWith('[mcp_servers.free-sidekick]\ncommand = '+JSON.stringify(process.execPath)+'\nargs = ['));
  assert.match(managed,/^args = \[.*"serve", "--workspace"/m);
  assert.doesNotMatch(first, /old-node|X = "1"/);
  // One real managed header: the other occurrence is inside the multi-line string.
  assert.equal(first.split('\n').filter(line => line === '[mcp_servers.free-sidekick]').length, 2);
  assert.equal((first.match(/# free-sidekick:start/g) ?? []).length, 2, 'the marker-like line inside the string is kept');
  install();
  assert.equal(await readFile(config, 'utf8'), first, 'a second install changes nothing');
});
test('Codex install refuses a dotted or inline free-sidekick definition and writes nothing', async t => {
  const {dir} = await ownedTempDir(t, 'sidekick-codex-refuse-');
  const layouts = {
    'dotted-root': 'model = "gpt-5"\nmcp_servers.free-sidekick.command = "old"\n',
    'inline': '[mcp_servers]\nfree-sidekick = { command = "old", args = [] }\nother = { command = "x" }\n',
    'dotted-in-table': '[mcp_servers]\n"free-sidekick".command = "old"\n',
    'sealed-root': 'model = "gpt-5"\nmcp_servers = { other = { command = "x" } }\n',
  };
  for (const [name, text] of Object.entries(layouts)) {
    const workspace = path.join(dir, name);
    await mkdir(path.join(workspace, '.codex'), {recursive: true});
    await writeFile(path.join(workspace, '.codex', 'config.toml'), text);
    const {spawnSync} = await import('node:child_process');
    const run = spawnSync(process.execPath, [bin, 'install', '--workspace', workspace], {env, encoding: 'utf8'});
    assert.equal(run.status, 1, name);
    assert.match(run.stderr, name === 'sealed-root'
      ? /assigns mcp_servers as a single value on line 2.*left the file unchanged\. Expand it into tables.*run install again/s
      : /defines mcp_servers\.free-sidekick on line \d+ with dotted keys or an inline table.*run install again/s, name);
    assert.equal(await readFile(path.join(workspace, '.codex', 'config.toml'), 'utf8'), text, name + ': config unchanged');
    for (const file of ['.mcp.json', 'CLAUDE.md', 'AGENTS.md']) assert.equal(existsSync(path.join(workspace, file)), false, `${name}: no ${file}`);
  }
});
test('install restart hint names the hosts registered in this scope', async t => {
  const {dir} = await ownedTempDir(t, 'sidekick-restart-');
  const isolated = {...env, HOME:dir, USERPROFILE:dir, CODEX_HOME:path.join(dir,'.codex')};
  for (const [scope, host, expected] of [
    ['project','claude','Claude Code'], ['project','codex','Codex'], ['project','both','Claude Code and Codex'],
    ['user','both','Codex'],
  ]) {
    const flags = scope === 'user' ? ['--scope','user'] : ['--workspace',dir];
    const output = execFileSync(process.execPath,[bin,'install',...flags,'--host',host],{env:isolated,encoding:'utf8'});
    assert.equal(output.match(/^Restart (.+?)\. To check providers/m)?.[1], expected);
    const dashboard = output.split('\n').find(line => line.startsWith('Usage dashboard after restart:'));
    assert.ok(dashboard);
    assert.equal(dashboard.includes('/sidekick-usage in Claude Code'), expected.includes('Claude Code'));
    assert.equal(dashboard.includes('$sidekick-usage in Codex'), expected.includes('Codex'));
    assert.ok(output.includes('node bin/free-sidekick.mjs usage --since 7d --workspace <project>'));
  }
});

test('Codex install keeps dotted unrelated servers, nested array values and Windows line endings', async t => {
  const {dir: workspace} = await ownedTempDir(t, 'sidekick-codex-layouts-');
  await mkdir(path.join(workspace, '.codex'));
  const user = ['mcp_servers.other.command = "x"', 'matrix = [', '  [1],', '  [2]', ']', '', '[profiles.a]', 'mcp_servers.free-sidekick = 1', ''];
  const managed = ['[mcp_servers.free-sidekick]', 'command = "old"', '[[mcp_servers.free-sidekick.extra]]', 'name = "old extra"'];
  const config = path.join(workspace, '.codex', 'config.toml');
  await writeFile(config, [...user, ...managed, ''].join('\r\n'));
  execFileSync(process.execPath, [bin, 'install', '--workspace', workspace, '--host', 'codex'], {env});
  const text = await readFile(config, 'utf8');
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false, 'Windows line endings kept');
  const [kept, block] = text.split('# free-sidekick:start (managed by `free-sidekick install`)\r\n');
  assert.equal(kept, [...user.slice(0, -1), '', ''].join('\r\n'), 'dotted keys, nested arrays and the unrelated [profiles.a] key kept');
  assert.doesNotMatch(text, /old extra|command = "old"/, 'the managed array of tables was replaced too');
  assert.ok(block.startsWith('[mcp_servers.free-sidekick]\r\ncommand = '+JSON.stringify(process.execPath)+'\r\n'));
});
test('install registers node for both hosts, replaces a legacy pwsh block and is idempotent', async t => {
  const {dir: workspace} = await ownedTempDir(t, 'sidekick-install-');
  await mkdir(path.join(workspace, '.codex'));
  await writeFile(path.join(workspace, '.codex', 'config.toml'), [
    'model = "gpt-5"', '', '[mcp_servers.free-sidekick]', 'command = "C:\\\\gone\\\\pwsh.exe"', 'args = []',
    '[mcp_servers.free-sidekick.env]', 'SIDEKICK_MEMORY = "x"', '', '[mcp_servers.other]', 'command = "other"', ''].join('\n'));
  await writeFile(path.join(workspace, 'CLAUDE.md'), '# Project rules\n\nKeep this.\n');
  await writeFile(path.join(workspace, '.mcp.json'), JSON.stringify({mcpServers: {other: {command: 'x'}}}));
  let printed;
  for (const host of ['both', 'claude,codex']) {
    printed = execFileSync(process.execPath, [bin, 'install', '--workspace', workspace, '--host', host, '--fallback', 'FreeOnly'], {env, encoding: 'utf8'});
    assert.ok(existsSync(path.join(workspace, '.agents', 'skills', 'free-sidekick', 'SKILL.md')));
    assert.ok(existsSync(path.join(workspace, '.claude', 'skills', 'free-sidekick', 'SKILL.md')));
  }
  // From a checkout there is no `free-sidekick` command: the hint names the checkout, the project and a short
  // command to run from the checkout, without shell-specific quoting.
  const hint = printed.slice(printed.indexOf('Restart Claude Code and Codex.'));
  assert.ok(hint.includes(`  checkout: ${path.dirname(path.dirname(bin))}\n`), hint);
  assert.ok(hint.includes(`  project:  ${workspace}\n`), hint);
  assert.ok(hint.includes('  command:  node bin/free-sidekick.mjs doctor --workspace <project>'), hint);
  assert.doesNotMatch(printed, /free-sidekick doctor`/);
  const mcp = JSON.parse(await readFile(path.join(workspace, '.mcp.json'), 'utf8'));
  assert.equal(mcp.mcpServers.other.command, 'x');
  assert.equal(mcp.mcpServers['free-sidekick'].command, process.execPath);
  assert.deepEqual(mcp.mcpServers['free-sidekick'].args.slice(1), ['serve', '--workspace', workspace]);
  const toml = await readFile(path.join(workspace, '.codex', 'config.toml'), 'utf8');
  assert.equal(toml.match(/\[mcp_servers\.free-sidekick\]/g).length, 1);
  assert.doesNotMatch(toml, /pwsh|SIDEKICK_MEMORY = "x"/);
  assert.match(toml, /model = "gpt-5"/);
  assert.match(toml, /\[mcp_servers\.other\]\ncommand = "other"/);
  assert.ok(toml.includes('command = '+JSON.stringify(process.execPath)));
  const forwarded = JSON.parse(toml.match(/^env_vars = (.+)$/m)[1]);
  for (const key of ['SIDEKICK_ENV_FILE', 'SIDEKICK_OPENCODE_BIN', 'SIDEKICK_OPENCODE_CLI'])
    assert.ok(forwarded.includes(key), key);
  const claude = await readFile(path.join(workspace, 'CLAUDE.md'), 'utf8');
  assert.match(claude, /^# Project rules\n\nKeep this\./);
  assert.equal(claude.match(/free-sidekick:start/g).length, 1);
  assert.match(await readFile(path.join(workspace, '.agents', 'skills', 'free-sidekick', 'SKILL.md'), 'utf8'), /^---\s*\r?\nname: free-sidekick/);
  assert.equal(await readFile(path.join(workspace, '.sidekick', 'fallback-policy'), 'utf8'), 'FreeOnly');
});

test('installed host instructions match the skill on targeted search and the lean tool surface', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'sidekick-guidance-'));
  try {
    execFileSync(process.execPath, [bin, 'install', '--workspace', workspace], {env});
    const block = text => text.replace(/\r\n/g, '\n').match(/<!-- free-sidekick:start -->\n([\s\S]*?)\n<!-- free-sidekick:end -->/)[1];
    const claude = block(await readFile(path.join(workspace, 'CLAUDE.md'), 'utf8'));
    const agents = block(await readFile(path.join(workspace, 'AGENTS.md'), 'utf8'));
    assert.equal(agents, claude);
    // Same default as the skill: known strings are searched first; explicit requests, native replacement and parallel work stay.
    assert.match(claude, /known error string or name narrows a large log to a few lines, search for it yourself first/);
    assert.match(claude, /instead of starting a native subagent, and whenever the user asks you to/);
    assert.match(claude, /`background: true` \(or `spawn` where listed\) and collect results with `wait_many`/);
    assert.match(await readFile(new URL('./skills/free-sidekick/SKILL.md', import.meta.url), 'utf8'), /try a targeted native search first/);
    const planner=await readFile(new URL('./bench/plan-chart-growth-review.py',import.meta.url),'utf8');
    for(const host of ['.claude','.agents']) {
      const folder=path.join(workspace,host,'skills','free-sidekick');
      assert.equal(await readFile(path.join(folder,'plan-chart-growth-review.py'),'utf8'),planner);
      assert.match(await readFile(path.join(folder,'REFERENCE.md'),'utf8'),/plan-chart-growth-review\.py rows\.json/);
    }
    // The repository's tracked host copies are what a fresh install writes.
    for (const file of ['CLAUDE.md', 'AGENTS.md'])
      assert.equal(block(await readFile(new URL('./' + file, import.meta.url), 'utf8')), claude, file);
    for (const host of ['.claude', '.agents']) for (const name of ['SKILL.md', 'MODELS.md', 'REFERENCE.md', 'validate-batch.mjs']) {
      const installed = await readFile(path.join(workspace, host, 'skills', 'free-sidekick', name), 'utf8');
      const tracked = await readFile(new URL(`./${host}/skills/free-sidekick/${name}`, import.meta.url), 'utf8');
      const trackedLines=tracked.split(/\r?\n/), installedLines=installed.split(/\r?\n/);
      for(let i=0;i<Math.max(trackedLines.length,installedLines.length);i++) {
        if(trackedLines[i]!==installedLines[i])
          assert.fail(host+'/skills/free-sidekick/'+name+' first differs from the fresh install at line '+(i+1));
      }
    }
  } finally {await rm(workspace, {recursive: true, force: true});}
});

test('invalid install options fail before changing the workspace',async()=>{
  const workspace=await mkdtemp(path.join(tmpdir(),'minions-invalid-install-'));
  try {
    for(const [flag,value] of [['--fallback','invalid'],['--host','codex,typo'],['--scope','typo']]){
      for(const command of [['install'],['connect'],['connect','openrouter']]) {
        assert.throws(()=>execFileSync(process.execPath,[bin,...command,'--workspace',workspace,flag,value],
          {env,stdio:'pipe',timeout:5000}),error=>error.status===1 && String(error.stderr).includes(flag));
        assert.deepEqual(await readdir(workspace),[]);
      }
    }
  } finally {await rm(workspace,{recursive:true,force:true});}
});
test('subcommand help flags print help before any command runs',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'minions-subcommand-help-'));
  try {
    const home=path.join(root,'home'),workspace=path.join(root,'workspace');
    await Promise.all([mkdir(home),mkdir(workspace)]);
    // Any network call or child process would mean the command ran instead of printing help.
    const guard=path.join(root,'guard.mjs');
    await writeFile(guard,`import cp from 'node:child_process';
      import {syncBuiltinESMExports} from 'node:module';
      globalThis.fetch=()=>process.exit(90);
      for(const name of ['spawn','spawnSync','exec','execFile','execFileSync','execSync']) cp[name]=()=>process.exit(91);
      syncBuiltinESMExports();`);
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
      NODE_OPTIONS:'--import='+pathToFileURL(guard).href};
    for(const args of [['connect','openrouter','--help','--workspace',workspace],['install','--workspace',workspace,'-h']]) {
      const output=execFileSync(process.execPath,[bin,...args],{env:childEnv,cwd:root,encoding:'utf8',stdio:'pipe',timeout:10000});
      assert.match(output,/^free-sidekick: free-tier workers/);
      assert.match(output,/connect --workspace DIR --host both --fallback FreeOnly/);
      assert.match(output,/connect openrouter --workspace DIR/);
      assert.deepEqual(await readdir(workspace),[],args.join(' ')+' wrote project files');
      assert.deepEqual(await readdir(home),[],args.join(' ')+' wrote user files');
    }
    for (const command of [['install'], ['connect','openrouter']]) {
      const typo=spawnSync(process.execPath,[bin,...command,'--workspace',workspace,'--fallbak','FreeOnly'],
        {env:childEnv,cwd:root,encoding:'utf8',timeout:10000});
      assert.equal(typo.status,1);
      assert.match(typo.stderr,/Unknown setup option --fallbak/);
      assert.deepEqual(await readdir(workspace),[]);
      assert.deepEqual(await readdir(home),[]);
    }
    for (const [args,diagnostic] of [
      [['install','--workspace='],/--workspace requires a value/],
      [['install','--workspace',guard],/Workspace must be a directory/],
      [['connect','openrouter','--workspace',guard],/Workspace must be a directory/],
      [['connect','openrouter','--model'],/--model requires a value/],
      [['install',workspace],/Use --workspace DIR/],
      [['connect','openrouter',workspace],/Use --workspace DIR/]
    ]) {
      const result=spawnSync(process.execPath,[bin,...args],{env:childEnv,cwd:workspace,encoding:'utf8',timeout:10000});
      assert.equal(result.status,1);
      assert.match(result.stderr,diagnostic);
      assert.deepEqual(await readdir(workspace),[]);
      assert.deepEqual(await readdir(home),[]);
    }
    const invalid=spawnSync(process.execPath,[bin,'connect','openrouter','--runtime','ollama','--workspace',workspace],
      {env:childEnv,cwd:root,encoding:'utf8',timeout:10000});
    assert.equal(invalid.status,1);
    assert.match(invalid.stderr,/connect local --runtime/);
    assert.deepEqual(await readdir(workspace),[]);
    assert.deepEqual(await readdir(home),[]);
    // A value that merely contains --help is not a help request.
    assert.throws(()=>execFileSync(process.execPath,[bin,'install','--workspace',workspace,'--fallback=--help'],
      {env:childEnv,cwd:root,stdio:'pipe',timeout:10000}),error=>error.status===1 && String(error.stderr).includes('--fallback'));
    assert.deepEqual(await readdir(workspace),[]);
  } finally {await rm(root,{recursive:true,force:true,maxRetries:3});}
});
test('connect opencode probes only OpenCode routes in order and registers only after a matching receipt',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'minions-connect-opencode-'));
  try {
    const home=path.join(root,'home'),log=path.join(root,'probes.log'),fakeBin=path.join(root,'fake-opencode.mjs');
    await mkdir(home);
    await writeFile(fakeBin,openCodeHelp+'process.exit(92);');
    const ocRoutes=JSON.parse(readFileSync(new URL('./routes.json',import.meta.url),'utf8'))
      .filter(r=>r.platform==='opencode' && r.transport==='cli');
    assert.ok(ocRoutes.length>=2,'fixture needs two OpenCode routes');
    const [first,second]=ocRoutes;
    // Probes are simulated; any network call (Ollama discovery, OpenRouter) exits with 90.
    const mock=path.join(root,'mock.mjs');
    await writeFile(mock,`import cp from 'node:child_process';
      import {appendFileSync} from 'node:fs';
      import {syncBuiltinESMExports} from 'node:module';
      const original=cp.spawnSync;
      const plan=JSON.parse(process.env.TEST_PLAN);
      cp.spawnSync=(bin,args,...rest)=>{
        if(args?.[1]!=='probe') return original(bin,args,...rest);
        appendFileSync(process.env.TEST_LOG,args[2]+'\\n');
        if(rest[0]?.env?.SIDEKICK_OPENCODE_BIN!==process.env.SIDEKICK_OPENCODE_BIN) return {status:1,stdout:'wrong binary'};
        const receipt=plan[args[2]];
        return {status:receipt?.verified?0:1,stdout:JSON.stringify(receipt??{verified:false})};
      };
      syncBuiltinESMExports();
      globalThis.fetch=()=>process.exit(90);`);
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_OPENCODE_CLI:'1',SIDEKICK_OPENCODE_BIN:fakeBin,SIDEKICK_OLLAMA_MODEL:'',TEST_LOG:log,
      NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
    const connect=(workspace,plan,extra={})=>execFileSync(process.execPath,[bin,'connect','opencode','--workspace',workspace],
      {env:{...childEnv,TEST_PLAN:JSON.stringify(plan),...extra},cwd:root,encoding:'utf8',stdio:'pipe',timeout:20000});
    const probed=async()=>{const text=await readFile(log,'utf8').catch(()=>'');await rm(log,{force:true});return text.split('\n').filter(Boolean);};

    // A foreign provider on the first route is rejected; the second route's matching receipt registers the project.
    const success=path.join(root,'success');
    await mkdir(success);
    const output=connect(success,{
      [first.id]:{verified:true,served:{provider:'groq',model:first.model}},
      [second.id]:{verified:true,served:{provider:'opencode',model:second.model},servedAttemptUsage:{inputTokens:42,outputTokens:0,complete:true}}});
    // install prints the files it wrote before connect's JSON summary.
    const result=JSON.parse(output.slice(output.indexOf('{\n  "verified"')));
    assert.deepEqual(await probed(),[first.id,second.id]);
    assert.deepEqual(result.worker,{provider:'opencode',model:second.model});
    assert.deepEqual(result.servedAttemptUsage,{inputTokens:42,outputTokens:0,complete:true});
    assert.deepEqual(result.registeredHosts.sort(),['claude','codex']);
    assert.deepEqual(result.previousAttempts,[{route:first.id,reason:'served_mismatch'}]);
    assert.doesNotMatch(output,/groq/,'no provider response details in the output');

    // A first-route success keeps the one-shot shape without previousAttempts.
    const oneShot=path.join(root,'one-shot');
    await mkdir(oneShot);
    // The verified executable remains available without the setup shell's override.
    const direct=connect(oneShot,{[first.id]:{verified:true,served:{provider:'opencode',model:first.model}}},{SIDEKICK_OPENCODE_BIN:''});
    assert.equal(JSON.parse(await readFile(path.join(home,'.free-sidekick','settings.json'),'utf8')).SIDEKICK_OPENCODE_BIN,fakeBin);
    const directResult=JSON.parse(direct.slice(direct.indexOf('{\n  "verified"')));
    assert.deepEqual(await probed(),[first.id]);
    assert.deepEqual(directResult.worker,{provider:'opencode',model:first.model});
    assert.equal(Object.hasOwn(directResult,'previousAttempts'),false);
    assert.deepEqual(Object.keys(directResult),['verified','verificationScope','hostCitationCheck','worker','workspace','registered','registeredHosts']);
    assert.match(await readFile(path.join(success,'.mcp.json'),'utf8'),/free-sidekick/);
    assert.match(await readFile(path.join(success,'.codex','config.toml'),'utf8'),/mcp_servers\.free-sidekick/);

    // A mismatched model and an unverified probe leave the workspace untouched.
    const failure=path.join(root,'failure');
    await mkdir(failure);
    assert.throws(()=>connect(failure,{
      [first.id]:{verified:true,served:{provider:'opencode',model:'opencode/other-model-free'}},
      [second.id]:{verified:false,reasonCode:'probe_marker_mismatch'}}),
      error=>error.status===1 && /No OpenCode route passed the read test/.test(error.stderr) && /served_mismatch/.test(error.stderr) && /probe_marker_mismatch/.test(error.stderr));
    assert.deepEqual(await probed(),[first.id,second.id]);
    assert.deepEqual(await readdir(failure),[]);

    // A disabled or missing CLI fails before any probe or registration.
    assert.throws(()=>connect(failure,{},{SIDEKICK_OPENCODE_CLI:'0'}),error=>error.status===1 && /SIDEKICK_OPENCODE_CLI=0/.test(error.stderr));
    assert.throws(()=>connect(failure,{},{SIDEKICK_OPENCODE_BIN:path.join(root,'missing-opencode'),PATH:''}),
      error=>error.status===1 && /OpenCode CLI not found/.test(error.stderr));
    assert.deepEqual(await probed(),[]);
    assert.deepEqual(await readdir(failure),[]);
  } finally {await rm(root,{recursive:true,force:true,maxRetries:3});}
});
test('connect opencode end to end skips saved Ollama and gateway settings in the real probe child',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'minions-opencode-e2e-'));
  try {
    const home=path.join(root,'home'),workspace=path.join(root,'workspace'),netLog=path.join(root,'network.log');
    await Promise.all([mkdir(home),mkdir(workspace)]);
    // Innocuous fake OpenCode CLI: reads its staged inputs and answers with the probe code.
    const fakeBin=path.join(root,'fake-opencode.mjs');
    const workerScript=suffix=>`${openCodeHelp}import {readdirSync,readFileSync} from 'node:fs';
      const text=readdirSync('inputs').map(name=>readFileSync('inputs/'+name,'utf8')).join('\\n');
      const code=(text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)??[''])[0];
      const emit=event=>console.log(JSON.stringify(event));
      emit({type:'step_start'});emit({type:'tool_use',part:{tool:'read'}});
      emit({type:'step_finish',part:{reason:'tool-calls',cost:0,tokens:{input:1,output:1}}});
      emit({type:'step_start'});emit({type:'text',part:{text:'inputs/1.txt:1 '+code+${JSON.stringify(suffix)}}});
      emit({type:'step_finish',part:{reason:'stop',cost:0,tokens:{input:1,output:1}}});`;
    await writeFile(fakeBin,workerScript(''));
    // Every process in the chain logs any network request; Ollama and gateway checks would appear here.
    const guard=path.join(root,'network-guard.mjs');
    await writeFile(guard,`import {appendFileSync} from 'node:fs';
      globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');throw Error('network blocked in test');};`);
    const output=execFileSync(process.execPath,[bin,'connect','opencode','--workspace',workspace],{cwd:root,encoding:'utf8',stdio:'pipe',timeout:60000,
      env:{...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
        SIDEKICK_OPENCODE_CLI:'1',SIDEKICK_OPENCODE_BIN:fakeBin,SIDEKICK_OLLAMA_MODEL:'synthetic:unused',
        FREELLMAPI_URL:'http://127.0.0.1:9/',FREELLMAPI_ADMIN_TOKEN:'synthetic-admin',FREELLMAPI_API_KEY:'synthetic-key',
        NODE_OPTIONS:'--import='+pathToFileURL(guard).href}});
    const result=JSON.parse(output.slice(output.indexOf('{\n  "verified"')));
    assert.equal(result.worker.provider,'opencode');
    assert.deepEqual(result.registeredHosts.sort(),['claude','codex']);
    assert.equal(await readFile(netLog,'utf8').catch(()=>''),'','no Ollama, gateway or other network request');
    // A real read followed by a corrupted marker must fail inside the probe child.
    const wrongBin=path.join(root,'wrong-marker.mjs'),unregistered=path.join(root,'unregistered');
    await mkdir(unregistered);
    await writeFile(wrongBin,workerScript("-wrong"));
    assert.throws(()=>execFileSync(process.execPath,[bin,'connect','opencode','--model','oc-nemotron','--workspace',unregistered],{
      cwd:root,encoding:'utf8',stdio:'pipe',timeout:30000,
      env:{...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
        SIDEKICK_OPENCODE_CLI:'1',SIDEKICK_OPENCODE_BIN:wrongBin,NODE_OPTIONS:'--import='+pathToFileURL(guard).href}
    }),error=>error.status===1 && /probe_marker_mismatch/.test(error.stderr));
    assert.deepEqual(await readdir(unregistered),[]);
    assert.equal(await readFile(netLog,'utf8').catch(()=>''),'','failed verification also stays offline');
    // Automatic setup also has to survive a host restart without the setup shell's executable override.
    const autoHome=path.join(root,'auto-home'),autoWorkspace=path.join(root,'auto-workspace');
    await Promise.all([mkdir(autoHome),mkdir(autoWorkspace)]);
    const autoEnv={HOME:autoHome,USERPROFILE:autoHome,LOCALAPPDATA:autoHome,APPDATA:autoHome,XDG_CONFIG_HOME:autoHome,
      SIDEKICK_OPENCODE_BIN:fakeBin,SIDEKICK_ENV_FILE:path.join(autoHome,'missing.env'),PATH:path.dirname(process.execPath),
      NODE_OPTIONS:'--import='+pathToFileURL(guard).href};
    for(const name of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[name]) autoEnv[name]=process.env[name];
    const connect=execFileSync(process.execPath,[bin,'connect','--workspace',autoWorkspace,'--host','codex'],
      {cwd:root,env:autoEnv,encoding:'utf8',timeout:30000});
    assert.equal(JSON.parse(connect.slice(connect.indexOf('{\n  "verified"'))).worker.provider,'opencode');
    delete autoEnv.SIDEKICK_OPENCODE_BIN;
    const probe=execFileSync(process.execPath,[bin,'probe','oc-nemotron','--workspace',autoWorkspace],
      {cwd:autoWorkspace,env:autoEnv,encoding:'utf8',timeout:30000});
    assert.equal(JSON.parse(probe.trim().split(/\r?\n/).at(-1)).verified,true);

  } finally {await rm(root,{recursive:true,force:true,maxRetries:3});}
});
test('connect opencode and doctor refuse an OpenCode CLI without the isolation options, sending it no work',async t=>{
  const {dir:root}=await ownedTempDir(t,'minions-old-opencode-');
  const home=path.join(root,'home'),workspace=path.join(root,'workspace'),ran=path.join(root,'ran.txt');
  await Promise.all([mkdir(home),mkdir(workspace)]);
  // Like npm opencode-ai 1.19.6: "run --help" lists neither --standalone nor --archived.
  const oldBin=path.join(root,'old-opencode.mjs');
  await writeFile(oldBin,"if (process.argv.includes('--help')) { console.log("+
    JSON.stringify('Usage: opencode run [message..]\n  --model, -m\n  --agent\n  --format')+"); process.exit(0); }\n"+
    "import {appendFileSync} from 'node:fs'; appendFileSync("+JSON.stringify(ran)+",'ran');");
  await writeFile(path.join(root,'offline.mjs'),"globalThis.fetch = async () => { throw Error('offline'); };");
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_OPENCODE_CLI:'1',SIDEKICK_OPENCODE_BIN:oldBin,SIDEKICK_GROQ_FREE_KEY:'',SIDEKICK_NVIDIA_FREE_KEY:'',
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(root,'offline.mjs')).href};
  const {spawnSync}=await import('node:child_process');
  const connect=spawnSync(process.execPath,[bin,'connect','opencode','--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:60000});
  assert.equal(connect.status,1,connect.stdout);
  assert.match(connect.stderr,/does not list --standalone, --archived in "opencode run --help".*will not use this version.*Nothing was registered\./s);
  assert.deepEqual(await readdir(workspace),[],'nothing registered');
  const doctor=spawnSync(process.execPath,[bin,'doctor','--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:60000});
  assert.match(doctor.stdout,/ !! OpenCode CLI found, but Minions will not use it: OpenCode at .* does not list --standalone, --archived/);
  assert.doesNotMatch(doctor.stdout,/ ok OpenCode CLI found/);

  assert.match(doctor.stdout,/ !! 0 free model route\(s\) enabled, 0 ready to try/);
  assert.doesNotMatch(doctor.stdout,/^\s+opencode\s+oc-/m);
  // An unusable CLI does not hide other configured workers.
  const keyed=spawnSync(process.execPath,[bin,'doctor','--workspace',workspace],
    {env:{...childEnv,SIDEKICK_GROQ_FREE_KEY:'synthetic-groq'},encoding:'utf8',timeout:60000});
  assert.equal(keyed.status,0,keyed.stderr);
  const ready=keyed.stdout.split('\n').filter(line=>line.includes(' ready_to_try '));
  assert.ok(ready.length>0 && ready.every(line=>/^\s+groq\s/.test(line)),keyed.stdout);
  assert.ok(keyed.stdout.includes(ready.length+' ready to try'),keyed.stdout);
  assert.equal(existsSync(ran),false,'only --help ever ran');
});
test('skill upgrades update managed files and preserve local or legacy edits',async()=>{
  const workspace=await mkdtemp(path.join(tmpdir(),'minions-skill-upgrade-'));
  try {
    const dir=path.join(workspace,'.agents','skills','free-sidekick');
    const skill=path.join(dir,'SKILL.md'), ref=path.join(dir,'REFERENCE.md');
    const install=()=>execFileSync(process.execPath,[bin,'install','--host','codex','--workspace',workspace],{env,stdio:'pipe'});
    const status=()=>JSON.parse(execFileSync(process.execPath,[bin,'skills','status','--workspace',workspace],{env})).hosts;
    assert.ok(status().every(host=>host.files.length===5 && host.files.every(f=>f.status==='missing')));
    await assert.rejects(readFile(skill),{code:'ENOENT'});
    await mkdir(dir,{recursive:true});
    const foreign='---\nname: free-sidekick-custom\n---\nPersonal guide\n';
    await writeFile(skill,foreign);
    assert.equal(status().find(host=>host.host==='codex').foreignSkill,true);
    install();
    assert.equal(await readFile(skill,'utf8'),foreign);
    await assert.rejects(readFile(ref),{code:'ENOENT'});
    await rm(skill);
    await writeFile(ref,'Custom legacy reference');
    install();
    assert.equal(await readFile(ref,'utf8'),'Custom legacy reference');
    const stock=await readFile(skill,'utf8');
    const local=stock+'\nLocal changes\n';
    await writeFile(skill,local);
    const manifest=path.join(dir,'.minions-installed.json');
    const hashes=JSON.parse(await readFile(manifest,'utf8'));
    const old='Earlier managed model guide\n';
    const {createHash}=await import('node:crypto');
    hashes['MODELS.md']=createHash('sha256').update(old).digest('hex');
    await writeFile(manifest,JSON.stringify(hashes));
    await writeFile(path.join(dir,'MODELS.md'),old);
    const preview=status().find(host=>host.host==='codex');
    assert.deepEqual(Object.fromEntries(preview.files.map(f=>[f.file,f.status])),{
      'SKILL.md':'preserve','REFERENCE.md':'preserve','MODELS.md':'updateAvailable','validate-batch.mjs':'matches','plan-chart-growth-review.py':'matches'});
    assert.equal(await readFile(path.join(dir,'MODELS.md'),'utf8'),old);
    install();
    assert.equal(await readFile(skill,'utf8'),local);
    assert.equal(await readFile(ref,'utf8'),'Custom legacy reference');
    assert.equal(await readFile(path.join(dir,'MODELS.md'),'utf8'),await readFile(new URL('./skills/free-sidekick/MODELS.md',import.meta.url),'utf8'));
  } finally {await rm(workspace,{recursive:true,force:true});}
});
test('the generated model reference matches routes.json and providers.json', () => {
  const generated = execFileSync(process.execPath, [bin, 'models'], {env, encoding: 'utf8'});
  const committed = readFileSync(fileURLToPath(new URL('./skills/free-sidekick/MODELS.md', import.meta.url)), 'utf8');
  assert.equal(committed.replace(/\r\n/g, '\n'), generated.replace(/\r\n/g, '\n'), 'run: node bin/free-sidekick.mjs models --write');
});
test('SIDEKICK_TOOLS=full exposes the complete tool set with long descriptions', async t => {
  const {child} = await serveInTempWorkspace(t, 'sidekick-cli-full-', {SIDEKICK_TOOLS: 'full'});
  await rpc(child, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  const list = await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}});
  assert.equal(list.result.tools.length, 13);
  assert.match(list.result.tools.find(tool => tool.name === 'delegate').description, /nemotron = Nemotron 3 Ultra 550B/);
});
test('lean delegate with background returns a worker ID immediately and results are compact', async t => {
  // Every network request is answered by a local stub (no provider is contacted) and logged.
  const {workspace, child} = await serveInTempWorkspace(t, 'sidekick-cli-bg-', async dir => {
    await writeFile(path.join(dir, 'stub.mjs'), `import {appendFileSync} from 'node:fs';
globalThis.fetch=async(url,opts)=>{appendFileSync(${JSON.stringify(path.join(dir, 'net.log'))},String(url)+'\\n');
  if(!opts?.body) throw Error('offline');
  const body=JSON.parse(opts.body);
  return new Response(JSON.stringify({model:body.model,choices:[{message:{role:'assistant',content:'hi from the stub'},finish_reason:'stop'}],
    usage:{prompt_tokens:3,completion_tokens:2}}),{headers:{'content-type':'application/json'}});};`);
    return {NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'stub.mjs')).href};
  });
  await rpc(child, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  const started = await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'delegate', arguments: {task: 'Say hi', background: true, nativeFallback: false}}});
  const job = JSON.parse(started.result.content[0].text);
  assert.equal(job.status, 'running');
  assert.ok(job.delegationId);
  const waited = await rpc(child, {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'wait_many', arguments: {delegationIds: [job.delegationId], timeoutMs: 30000}}});
  const [result] = JSON.parse(waited.result.content[0].text).workers;
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.answer, 'hi from the stub');
  assert.equal(result.attempts, undefined, 'compact by default');
  assert.equal(typeof result.attemptCount, 'number');
  const requests = (await readFile(path.join(workspace, 'net.log'), 'utf8')).split('\n').filter(Boolean);
  assert.ok(requests.some(url => url.endsWith('/chat/completions')), 'the answer came through the stub');
});
test('Groq status reads the newest saved limits per model without inference',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-groq-status-'));
  try {
    const dir=path.join(home,'.sidekick');
    await mkdir(dir);
    const offline=path.join(home,'offline.mjs');
    await writeFile(offline,"globalThis.fetch=()=>{process.exit(90);}; Date.now=()=>Date.parse('2026-01-02T00:01:00Z');");
    const childEnv={...env,NODE_OPTIONS:'--import='+pathToFileURL(offline).href,HOME:home,USERPROFILE:home};
    delete childEnv.SIDEKICK_MEMORY;
    const status=()=>JSON.parse(execFileSync(process.execPath,[bin,'account','status','groq','--workspace',home],{env:childEnv}));
    assert.equal(status().state,'quota_unknown');
    const entry=(platform,day,remaining)=>({platform,model:'fixture',rateLimits:{
      observedAt:'2026-01-0'+day+'T00:00:00.000Z',requestsPerDay:{remaining}}});
    const rows=[entry('groq',2,3),entry('groq',1,9),entry('other',3,20)];
    rows[0].rateLimits.requestsPerDay.resetAt='2026-01-02T00:01:01Z';
    rows[0].rateLimits.tokensPerMinute={remaining:42,resetAt:'2026-01-02T00:01:00Z'};
    rows.push({...entry('groq',2,6),model:'missing-reset'});
    await writeFile(path.join(dir,'observations.ndjson'),'null\ninvalid\n'+rows.map(row=>JSON.stringify(row)).join('\n'));
    const result=status();
    assert.equal(result.state,'last_observed');
    assert.deepEqual(result.models,[{model:'fixture',...rows[0].rateLimits,
      requestsPerDay:{...rows[0].rateLimits.requestsPerDay,resetPassed:false},
      tokensPerMinute:{...rows[0].rateLimits.tokensPerMinute,resetPassed:true}},
      {model:'missing-reset',...rows[3].rateLimits}]);
  } finally {await rm(home,{recursive:true,force:true});}
});
test('OpenRouter account status keeps credit balances separate from free requests', async t => {
  const {openRouterStatus} = await import('./bin/openrouter-auth.mjs');
  const data = {limit_remaining:42, usage_daily:3, is_free_tier:true};
  t.mock.method(globalThis, 'fetch', async () => Response.json({data}));
  assert.deepEqual(await openRouterStatus('fixture'), {provider:'openrouter', state:'quota_unknown'});
  data.free_model_daily_requests = {used:50, limit:50, remaining:0};
  const exhausted = await openRouterStatus('fixture');
  assert.equal(exhausted.state,'daily_quota_exhausted');
  assert.deepEqual(exhausted.utcDayRequests,data.free_model_daily_requests);
});

test('OpenRouter account status withholds remaining requests above the reported daily limit', async t => {
  const {openRouterStatus} = await import('./bin/openrouter-auth.mjs');
  let remaining = 51;
  t.mock.method(globalThis, 'fetch', async () => Response.json({data:{
    free_model_daily_requests:{used:0, limit:50, remaining}
  }}));
  assert.deepEqual(await openRouterStatus('fixture'), {provider:'openrouter', state:'quota_unknown'});
  remaining = 50;
  assert.deepEqual((await openRouterStatus('fixture')).utcDayRequests, {used:0, limit:50, remaining:50});
});

test('account disable persists for only the selected workspace and wins over a launch opt-in', async t=>{
  const {dir:home}=await ownedTempDir(t,'sidekick-account-home-');
  const chosen=path.join(home,'chosen'), other=path.join(home,'other');
  await Promise.all([mkdir(chosen),mkdir(other)]);
  const isolated={...env,HOME:home,USERPROFILE:home,SIDEKICK_ANTIGRAVITY_FREE:'1'};
  const run=(args)=>execFileSync(process.execPath,[bin,...args],{env:isolated,encoding:'utf8'});
  assert.match(run(['account','disable','antigravity','--workspace',chosen]),/Disabled Antigravity/);
  const {createHash}=await import('node:crypto');
  const preference=(ws)=>path.join(home,'.free-sidekick','workspaces',createHash('sha256').update(process.platform==='win32'?ws.toLowerCase():ws).digest('hex'),'antigravity');
  assert.equal((await readFile(preference(chosen),'utf8')).trim(),'0');
  await assert.rejects(readFile(preference(other)),{code:'ENOENT'});
  assert.doesNotMatch(run(['doctor','--workspace',chosen]),/antigravity-flash/);
});

test('Codex worker readiness requires a Free ChatGPT profile and omits account identity',async()=>{
  const {describeCodexAccount}=await import('./bin/codex-account.mjs');
  assert.equal(describeCodexAccount(null).state,'login_required');
  const account={type:'chatgpt',planType:'free',email:'example@invalid.test'};
  assert.deepEqual(describeCodexAccount(account),{provider:'codex',state:'free_account_ready',freePlanVerified:true});
  for(const other of [{...account,planType:'business'},{...account,planType:'unknown'},{type:'apiKey'},{type:'gcp'},{}]) {
    assert.equal(describeCodexAccount(other).freePlanVerified,false);
  }
});

test('Codex worker availability uses the backend included-usage decision',async()=>{
  const {describeIncludedUsage}=await import('./bin/codex-account.mjs');
  const status={provider:'codex',freePlanVerified:true};
  const snapshot={primary:{usedPercent:0,windowDurationMins:300,resetsAt:1}};
  assert.equal(describeIncludedUsage(status,{ordinaryUsageAllowed:false,rateLimits:snapshot}).state,'included_usage_unavailable');
  assert.equal(describeIncludedUsage(status,{rateLimits:snapshot}).state,'quota_unknown');
  const ready=describeIncludedUsage(status,{ordinaryUsageAllowed:true,rateLimits:snapshot,accountId:'private'});
  assert.equal(ready.state,'free_account_ready');
  assert.deepEqual(ready.windows,snapshot);
  assert.equal(ready.accountId,undefined);
});

test('OpenRouter browser login binds its callback and exchanges the matching PKCE verifier',async t=>{
  const {authorizeOpenRouter}=await import('./bin/openrouter-auth.mjs');
  const {createHash}=await import('node:crypto');
  const localFetch=globalThis.fetch;
  let authorize;
  const link=new Promise(resolve=>{authorize=resolve;});
  let challenge;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'https://openrouter.ai/api/v1/auth/keys');
    assert.equal(options.redirect,'error');
    const body=JSON.parse(options.body);
    assert.equal(body.code,'synthetic-code');
    assert.equal(body.code_challenge_method,'S256');
    assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'),challenge);
    return Response.json({key:'sk-or-fixture'});
  });
  const issued=authorizeOpenRouter(authorize);
  const auth=new URL(await link);
  assert.equal(auth.origin,'https://openrouter.ai');
  challenge=auth.searchParams.get('code_challenge');
  const callback=new URL(auth.searchParams.get('callback_url'));
  assert.equal(callback.hostname,'127.0.0.1');
  callback.searchParams.set('code','synthetic-code');
  assert.equal((await localFetch(callback)).status,400);
  callback.searchParams.set('state',auth.searchParams.get('state'));
  assert.equal((await localFetch(callback)).status,200);
  assert.equal(await issued,'sk-or-fixture');
});

test('fresh OpenRouter connect exchanges browser consent, verifies a tool read and reuses the saved key', {timeout:process.platform==='win32'?180000:30000}, async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-consent-connect-');
  const workspace=path.join(home,'project');
  await mkdir(workspace);
  const mock=path.join(home,'provider.mjs');
  const model='fixture/onboarding:free', key='sk-or-synthetic-onboarding';
  await writeFile(mock,`import assert from 'node:assert/strict';
    const model=${JSON.stringify(model)},key=${JSON.stringify(key)};
    const row={supported_parameters:['tools'],pricing:{prompt:'0',completion:'0'}};
    globalThis.fetch=async (input,opts={})=>{
      const url=new URL(input);assert.equal(url.hostname,'openrouter.ai');
      const body=opts.body?JSON.parse(opts.body):{};
      switch(url.pathname){
        case '/api/v1/auth/keys':
          assert.equal(body.code,'approved-fixture');
          return Response.json({key});
        case '/api/v1/key':
          assert.equal(opts.headers.Authorization,'Bearer '+key);
          return Response.json({data:{free_model_daily_requests:{used:0,remaining:8,limit:8}}});
        case '/api/v1/models':return Response.json({data:process.env.TEST_INVENTORY==='empty'?[]:[{...row,id:model}]});
        case '/api/v1/models/'+model+'/endpoints':
          if(process.env.TEST_INVENTORY==='outage') return new Response(null,{status:503});
          return Response.json({data:{endpoints:[{...row,provider_name:'fixture'}]}});
        case '/api/v1/chat/completions':{
          assert.equal(opts.headers.Authorization,'Bearer '+key);
          const tool=body.messages.find(m=>m.role==='tool');
          const message=tool?{role:'assistant',content:tool.content}:{role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:JSON.stringify({file:'<terminal>'})}}]};
          return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:3}});
        }
        default:throw Error('Unexpected fixture request '+url.pathname);
      }
    };`);
  const isolated={HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'absent.env'),SIDEKICK_OPENCODE_CLI:'0',NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
  for(const name of ['SystemRoot','ProgramFiles','ProgramData','ComSpec','TEMP','TMP','TMPDIR']) if(process.env[name]) isolated[name]=process.env[name];
  for(const [id,reason] of [['fixture/retired:free',/absent from the OpenRouter catalog/],['openrouter/auto',/exact OpenRouter/]]) {
    const rejected=spawnSync(process.execPath,[bin,'connect','openrouter','--model',id,'--workspace',workspace],
      {env:isolated,cwd:workspace,encoding:'utf8',timeout:5000});
    assert.equal(rejected.status,1,rejected.error?.message);
    assert.match(rejected.stderr,reason);
    assert.doesNotMatch(rejected.stdout,/openrouter\.ai\/auth/);
    assert.deepEqual(await readdir(workspace),[]);
  }
  for(const [inventory,reason] of [['empty',/No matching free tool-capable/],['outage',/endpoint checks failed/]]) {
    const rejected=spawnSync(process.execPath,[bin,'connect','openrouter','--workspace',workspace],
      {env:{...isolated,TEST_INVENTORY:inventory},cwd:workspace,encoding:'utf8',timeout:5000});
    assert.equal(rejected.status,1,rejected.error?.message);
    assert.match(rejected.stderr,reason);
    assert.doesNotMatch(rejected.stdout,/openrouter\.ai\/auth/);
    assert.deepEqual(await readdir(workspace),[]);
  }
  const child=spawn(process.execPath,[bin,'connect','openrouter','--workspace',workspace,'--host','codex'],
    {env:isolated,cwd:workspace,stdio:'pipe',windowsHide:true});
  t.after(()=>{if(child.exitCode===null) child.kill();});
  let stdout='',stderr='',approval;
  child.stderr.on('data',chunk=>stderr+=chunk);
  child.stdout.on('data',chunk=>{
    stdout+=chunk;
    const link=stdout.match(/^https:\/\/openrouter\.ai\/auth\?[^\r\n]+[\r\n]/m);
    if(!link || approval)return;
    const auth=new URL(link[0].trim()),callback=new URL(auth.searchParams.get('callback_url'));
    assert.equal(callback.hostname,'127.0.0.1');
    callback.searchParams.set('state',auth.searchParams.get('state'));
    callback.searchParams.set('code','approved-fixture');
    approval=fetch(callback).then(response=>response.status);
  });
  const status=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  assert.equal(status,0,stderr);
  assert.equal(await approval,200);
  const receipt=JSON.parse(stdout.slice(stdout.indexOf('{\n  "verified"')));
  assert.equal(receipt.verified,true);
  assert.deepEqual(receipt.worker,{provider:'openrouter',model});
  assert.equal(receipt.verificationScope,'worker_read_probe');
  assert.equal(receipt.hostCitationCheck,'not_run');
  assert.deepEqual(receipt.registeredHosts,['codex']);
  assert.match(await readFile(path.join(workspace,'.codex','config.toml'),'utf8'),/mcp_servers.free-sidekick/);
  const fresh=execFileSync(process.execPath,[bin,'account','status','openrouter'],{env:isolated,cwd:workspace,encoding:'utf8',timeout:process.platform==='win32'?75000:10000});
  assert.equal(JSON.parse(fresh).state,'available');
  assert.doesNotMatch(stdout+stderr+fresh,/sk-or-synthetic-onboarding/);
});
test('OpenRouter denial without state ends the matching login and releases its listener',async t=>{
  const {authorizeOpenRouter}=await import('./bin/openrouter-auth.mjs');
  const localFetch=globalThis.fetch;
  const exchange=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected exchange');});
  let showLink;
  const link=new Promise(resolve=>{showLink=resolve;});
  const rejected=assert.rejects(authorizeOpenRouter(showLink),/authorization did not complete/);
  const callback=new URL(new URL(await link).searchParams.get('callback_url'));
  assert.equal((await localFetch(new URL('/callback',callback))).status,400);
  callback.searchParams.set('error','access_denied');
  const response=await localFetch(callback);
  assert.equal(response.status,200);
  assert.match(await response.text(),/did not complete/);
  await rejected;
  assert.equal(exchange.mock.callCount(),0);
  await assert.rejects(localFetch(callback));
});
test('Codex probe gates inference on included Free usage and isolates the subprocess',async()=>{
  const fixture=await mkdtemp(path.join(tmpdir(),'minions-codex-test-'));
  const preload=path.join(fixture,'mock-codex.mjs');
  await writeFile(preload,`
    import assert from 'node:assert/strict';
    import cp from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    import {EventEmitter} from 'node:events';
    import {PassThrough,Writable} from 'node:stream';
    import fs from 'node:fs';
    import path from 'node:path';
    const home=process.env.TEST_CODEX_WORKER_HOME;
    cp.spawn=(command,args,opts)=>{
      assert.equal(command,'codex');
      assert.ok(args.includes('app-server'));
      assert.equal(opts.env.CODEX_HOME,home);
      assert.equal(opts.env.OPENAI_API_KEY,undefined);
      const child=new EventEmitter();
      child.stdout=new PassThrough();
      child.stdin=new Writable({write(chunk,encoding,done){
        const {id,params,result}=JSON.parse(chunk);
        const emit=msg=>queueMicrotask(()=>child.stdout.write(JSON.stringify(msg)+'\\n'));
        const call=(id,name)=>emit({id,method:'item/tool/call',params:{threadId:'thread',tool:'read_input',arguments:{name}}});
        if(id===1) emit({id,result:{}});
        if(id===2) emit({id,result:{account:{type:'chatgpt',planType:'free'}}});
        if(id===3) emit({id,result:{ordinaryUsageAllowed:process.env.TEST_QUOTA==='yes'}});
        if(id===4) {
          assert.equal(process.env.TEST_QUOTA,'yes');
          assert.deepEqual(params.environments,[]);
          assert.equal(params.approvalPolicy,'never');
          assert.equal(params.allowProviderModelFallback,false);
          assert.deepEqual(params.dynamicTools.map(t=>t.name),['read_input']);
          emit({id,result:{thread:{id:'thread'},model:params.model}});
        }
        if(id===5) call(80,'../unlisted.txt');
        if(id===80) {
          assert.deepEqual(result,{success:false,contentItems:[{type:'inputText',text:'Input unavailable.'}]});
          call(81,process.env.TEST_INPUT_NAME || 'mission.txt');
        }
        if(id===81) {
          assert.equal(result.success,true);
          emit({method:'item/completed',params:{threadId:'thread',item:{type:'agentMessage',text:result.contentItems[0].text}}});
          emit({method:'turn/completed',params:{threadId:'thread',turn:{status:'completed'}}});
        }
        done();
      }});
      child.kill=()=>{child.stdout.end();child.emit('close',0);};
      return child;
    };
    syncBuiltinESMExports();
  `);
  const accountHome=process.platform==='win32'?fixture:path.join(fixture,'.local','share');
  const testEnv={...process.env,HOME:fixture,USERPROFILE:fixture,LOCALAPPDATA:fixture,CODEX_HOME:path.join(fixture,'main'),
    TEST_CODEX_WORKER_HOME:path.join(accountHome,'FreeSidekick','codex-worker'),OPENAI_API_KEY:'synthetic-paid-key'};
  const {spawnSync}=await import('node:child_process');
  try {
    for(const [quota,state] of [['no','included_usage_unavailable'],['yes','probe_passed']]){
      const result=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,bin,'account','probe','codex'],
        {env:{...testEnv,TEST_QUOTA:quota},encoding:'utf8',timeout:10000});
      assert.equal(result.status,quota==='yes'?0:1,result.stderr);
      assert.equal(JSON.parse(result.stdout).state,state);
    }
    await writeFile(path.join(fixture,'mission.txt'),'sample from delegated file');
    const delegation=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,'--input-type=module','-e',
      "const {delegate}=await import('./worker.mjs'); console.log(JSON.stringify(await delegate({task:'Read mission.txt',files:['mission.txt'],onlyRoute:'codex-free',nativeFallback:false})));"],
      {cwd:path.dirname(path.dirname(bin)),env:{...testEnv,TEST_QUOTA:'yes',SIDEKICK_ROOT:fixture,SIDEKICK_MEMORY:path.join(fixture,'history'),SIDEKICK_CODEX_FREE_MODEL:'fixture-model'},encoding:'utf8',timeout:10000});
    assert.equal(delegation.status,0,delegation.stderr);
    const result=JSON.parse(delegation.stdout);
    assert.deepEqual(result.served,{provider:'codex',model:'fixture-model'});
    assert.match(result.answer,/sample from delegated file/);
    assert.deepEqual(result.attempts[0].tools,['read_input']);
    const probe=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,bin,'probe','codex-free','--workspace',fixture],
      {env:{...testEnv,TEST_INPUT_NAME:'<terminal>',TEST_QUOTA:'yes',SIDEKICK_MEMORY:path.join(fixture,'history'),SIDEKICK_CODEX_FREE_MODEL:'fixture-model',SIDEKICK_ENV_FILE:path.join(fixture,'missing.env')},encoding:'utf8',timeout:10000});
    const proof=JSON.parse(probe.stdout);
    assert.deepEqual(proof.attempts.at(-1).tools,['read_input']);
    assert.equal(proof.verified,true);
    assert.equal(probe.status,0,probe.stderr);
  } finally {await rm(fixture,{recursive:true,force:true});}
});

test('provider inventory refreshes expired snapshots, shares current ones and retains evidence offline',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-provider-inventory-'));
  const moduleUrl=new URL('./discovery.mjs',import.meta.url).href;
  const script=`
    import assert from 'node:assert/strict';
    import {readFile,writeFile} from 'node:fs/promises';
    const {providerInventory}=await import(${JSON.stringify(moduleUrl)});
    let count=0, offline=false;
    globalThis.fetch=async()=>{
      count++;
      if(offline) throw Error('offline');
      return Response.json({example:{id:'example',doc:'https://example.org',models:{one:{id:String(count),tool_call:true,cost:{input:0,output:0}}}}});
    };
    const first=await providerInventory();
    assert.equal(first.report.previousObservedAt,null);
    assert.equal(first.report.added.length,1);
    await providerInventory();
    assert.equal(count,1);
    async function expire() {
      const data=JSON.parse(await readFile(first.file,'utf8'));
      data.observedAt='2000-01-01T00:00:00Z';
      await writeFile(first.file,JSON.stringify(data));
    }
    await expire();
    const [second,shared]=await Promise.all([providerInventory(),providerInventory()]);
    assert.equal(count,2);
    assert.equal(second.report.previousObservedAt,'2000-01-01T00:00:00Z');
    assert.equal(shared.report.added[0].model,'2');
    assert.equal(second.report.removed[0].model,'1');
    await expire();offline=true;
    assert.equal((await providerInventory()).stale,true);
    await assert.rejects(providerInventory({force:true}),/offline/);
    assert.equal(JSON.parse(await readFile(first.file,'utf8')).models[0].model,'2');
  `;
  try {execFileSync(process.execPath,['--input-type=module','-e',script],{env:{...process.env,HOME:home,USERPROFILE:home}});}
  finally {await rm(home,{recursive:true,force:true});}
});

test('provider catalog refreshes report material limit, modality and docs changes without a legacy change storm',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-catalog-changes-');
  // A synthetic models.dev catalog whose content is switched between refreshes through a file.
  const state=path.join(home,'catalog-state.json'),netLog=path.join(home,'network.log');
  await writeFile(path.join(home,'catalog.mjs'),`
    import {readFileSync,appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{
      appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
      const s=JSON.parse(readFileSync(${JSON.stringify(state)},'utf8'));
      if(s.offline) throw Error('offline');
      return s.raw ? new Response(s.raw) : Response.json(s.catalog);
    };`);
  const model=(id,extra={})=>({id,tool_call:true,cost:{input:0,output:0},...extra});
  const catalog=({doc='https://lab.example/docs',context=128000,input=['text','image'],extra=true}={})=>({lab:{id:'lab',doc,models:{
    a:model('a',{limit:{context,output:4096},modalities:{input,output:['text']}}),
    b:model('b',{limit:{context:32000},modalities:{input:['text']}}),
    ...(extra?{c:model('c')}:{})}}});
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  // A developer's own gateway settings would add requests to the count below.
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY']) delete childEnv[key];
  const cli=(...args)=>execFileSync(process.execPath,[bin,...args],{env:childEnv,encoding:'utf8'});
  const refresh=async next=>{await writeFile(state,JSON.stringify(next));return JSON.parse(cli('providers','refresh'));};
  const requests=async()=>(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean).length;
  // First refresh: advertised limits are captured in a stable form; nothing counts as changed.
  const cwd=path.dirname(path.dirname(bin));
  const cold=spawnSync(process.execPath,[bin,'providers','changes'],{cwd,env:childEnv,encoding:'utf8'});
  assert.equal(cold.status,1);
  assert.equal(cold.stdout,'');
  const hint=cold.stderr.match(/Run (node bin\/free-sidekick\.mjs providers refresh) first\./);
  assert.ok(hint,cold.stderr);
  assert.equal(await requests(),0);
  await writeFile(state,JSON.stringify({catalog:catalog({input:['IMAGE','text','image']})}));
  const first=JSON.parse(execFileSync(process.execPath,hint[1].split(' ').slice(1),{cwd,env:childEnv,encoding:'utf8'}));
  const fetched=await requests();
  assert.ok(fetched>0);
  assert.deepEqual(JSON.parse(cli('providers','changes')).added,first.added);
  assert.equal(await requests(),fetched);
  const a=first.added.find(m=>m.model==='a');
  assert.deepEqual([a.contextLength,a.inputModalities],[128000,['image','text']]);
  assert.deepEqual(first.added.find(m=>m.model==='c').inputModalities,[]);
  assert.equal(first.added.find(m=>m.model==='c').contextLength,null);
  assert.deepEqual(first.changed,[]);
  // Same catalog in another order: still no change.
  assert.deepEqual((await refresh({catalog:catalog({input:['text','image']})})).changed,[]);
  // Material changes on the same provider/model, plus a removal.
  const second=await refresh({catalog:catalog({doc:'https://lab.example/docs/v2',context:64000,input:['text'],extra:false})});
  assert.deepEqual(second.removed.map(m=>m.model),['c']);
  assert.deepEqual(second.changed.find(r=>r.model==='a'),{provider:'lab',model:'a',changes:{
    contextLength:{from:128000,to:64000},inputModalities:{from:['image','text'],to:['text']},
    docs:{from:'https://lab.example/docs',to:'https://lab.example/docs/v2'}}});
  assert.deepEqual(second.changed.find(r=>r.model==='b').changes,{docs:{from:'https://lab.example/docs',to:'https://lab.example/docs/v2'}});
  // The rows stay usable from the saved snapshot without contacting the catalog, and MCP reports the count.
  const before=await requests();
  const saved=JSON.parse(cli('providers','changes'));
  assert.deepEqual(saved.changed,second.changed);
  assert.deepEqual(saved.removed.map(m=>m.model),['c']);
  const rpc=JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',
    input:JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://providers/free'}})+'\n'}));
  const summary=JSON.parse(rpc.result.contents[0].text);
  assert.deepEqual([summary.changedSincePreviousRefresh,summary.removedSincePreviousRefresh,summary.stale],[2,1,false]);
  assert.equal(await requests(),before,'providers changes and a fresh MCP summary make no request');
  // A legacy snapshot without the new fields upgrades without reporting every row as changed.
  const file=saved.file,legacy=JSON.parse(await readFile(file,'utf8'));
  for(const m of legacy.models) {delete m.contextLength;delete m.inputModalities;}
  delete legacy.changed;
  await writeFile(file,JSON.stringify(legacy));
  assert.equal(JSON.parse(cli('providers','changes')).changed,null,'unknown before the first tracked refresh');
  const upgraded=await refresh({catalog:catalog({doc:'https://lab.example/docs/v2',context:64000,input:['text'],extra:false})});
  assert.deepEqual(upgraded.changed,[]);
  assert.deepEqual(upgraded.added,[]);
  // Failure keeps the saved evidence; a forced refresh reports the error.
  await writeFile(state,JSON.stringify({offline:true}));
  assert.throws(()=>cli('providers','refresh'),/offline/);
  assert.deepEqual(JSON.parse(cli('providers','changes')).changed,[]);
  // A 200 response with a broken row must not turn intact entries into removals.
  const snapshot = await readFile(file, 'utf8');
  for (const broken of [
    {models:{}}, {id:'bad',models:'payload-marker'}, {id:'bad',models:[]},
    {id:'bad',models:{x:null}}, {id:'bad',models:{x:{id:' '}}}
  ]) {
    await writeFile(state,JSON.stringify({catalog:{...catalog(),broken}}));
    const rejected = spawnSync(process.execPath,[bin,'providers','refresh'],{env:childEnv,encoding:'utf8'});
    assert.equal(rejected.status,1);
    assert.match(rejected.stderr,/unexpected format/);
    assert.doesNotMatch(rejected.stderr,/payload-marker/);
    assert.equal(await readFile(file,'utf8'),snapshot);
  }
  await writeFile(state, JSON.stringify({raw:'payload-marker invalid JSON'}));
  const malformed = spawnSync(process.execPath,[bin,'providers','refresh'],{env:childEnv,encoding:'utf8'});
  assert.equal(malformed.status,1);
  assert.match(malformed.stderr,/invalid JSON/);
  assert.doesNotMatch(malformed.stderr,/payload-marker|at file:/);
  assert.equal(await readFile(file,'utf8'),snapshot);
  const repriced=await refresh({catalog:{lab:{id:'lab',models:{a:model('a',{cost:{input:1,output:1}})}}}});
  assert.deepEqual(repriced.removed.map(row=>row.model),['a','b']);
  const empty=await refresh({catalog:{lab:{id:'lab',models:{}}}});
  assert.deepEqual(empty.removed,[]);
});
test('providers inspect gives a public dossier for supported, catalog-only and unlisted IDs without enabling anything',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-provider-inspect-');
  const netLog=path.join(home,'network.log');
  const model=(id,extra={})=>({id,tool_call:true,cost:{input:0,output:0},...extra});
  const catalog={
    groq:{id:'groq',doc:'https://console.groq.com/docs',models:{
      a:model('openai/gpt-oss-120b',{limit:{context:131072},modalities:{input:['text']}}),
      b:model('lab/unrouted-mini')}},
    google:{id:'google',models:{a:model('gemini-3.5-flash')}},
    'google-vertex':{id:'google-vertex',models:{a:model('gemini-3.5-flash')}},
    'cloudflare-workers-ai':{id:'cloudflare-workers-ai',models:{a:model('@cf/openai/gpt-oss-120b')}},
    'cloudflare-ai-gateway':{id:'cloudflare-ai-gateway',models:{a:model('@cf/openai/gpt-oss-120b')}},
    ovhcloud:{id:'ovhcloud',models:{a:model('gpt-oss-120b')}},
    cohere:{id:'cohere',models:{a:model('command-a-plus-05-2026')}},
    newlab:{id:'newlab',doc:'https://newlab.example/docs',models:{
      free:model('newlab-1',{limit:{context:65536},modalities:{input:['text','image']}}),
      paid:{id:'newlab-pro',tool_call:true,cost:{input:1,output:2}}}}};
  await writeFile(path.join(home,'catalog.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');return Response.json(${JSON.stringify(catalog)});};`);
  const secret='synthetic-groq-secret-value';
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,SIDEKICK_GROQ_FREE_KEY:secret,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY']) delete childEnv[key];
  const {spawnSync}=await import('node:child_process');
  const run=(...args)=>spawnSync(process.execPath,[bin,'providers',...args],{env:childEnv,encoding:'utf8',timeout:20000});
  const inspect=(...args)=>{const r=run('inspect',...args);assert.equal(r.status,0,r.stderr);assert.ok(!r.stdout.includes(secret));return JSON.parse(r.stdout);};
  const requests=async()=>(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean).length;

  // Offline with no saved snapshot: curated facts still answer, the catalog is marked unknown, nothing is fetched.
  const offline=inspect('groq','--offline');
  assert.equal(offline.status,'supported');
  assert.deepEqual(offline.credentialVariables,{key:'SIDEKICK_GROQ_FREE_KEY',minionsEnvFileAliases:['GROQ_API_KEY']});
  assert.deepEqual(inspect('cloudflare','--offline').credentialVariables.minionsEnvFileAccountAliases,['CLOUDFLARE_ACCOUNT_ID']);
  assert.equal(inspect('mistral','--offline').credentialVariables,undefined);
  const trial=inspect('cerebras','--offline');
  assert.equal(trial.curated.access,'free_trial_key');
  assert.match(trial.curated.freeTier,/30 days/);
  assert.deepEqual([offline.catalog.available,offline.verification.catalogListing],[false,'unknown']);
  assert.match(offline.researchNeeded.join(' '),/providers refresh/);
  assert.equal(inspect('--offline','nosuch').status,'unknown','--offline before the ID');
  assert.equal(await requests(),0);

  // Supported: curated signup, selectable route IDs, catalog details, and an unrouted lead. Listing is not verification.
  const groq=inspect('GROQ');
  assert.equal(groq.status,'supported');
  assert.equal(groq.curated.signup,'https://console.groq.com/keys');
  assert.equal(groq.curated.access,'free_key');
  assert.ok(groq.routes.some(r=>r.id==='groq' && r.model==='openai/gpt-oss-120b'));
  assert.ok(groq.routes.every(r=>Object.keys(r).join()==='id,model,transport,tier,capabilities,source'));
  assert.deepEqual(groq.catalog.models.find(m=>m.model==='openai/gpt-oss-120b'),
    {model:'openai/gpt-oss-120b',access:'unverified',accessSource:null,contextLength:131072,inputModalities:['text'],hasRoute:true,
      selection:'named_route',usableId:'groq'});
  // Exact-ID selection is OpenRouter's alone: an unrouted Groq model is not selectable, and there is no exactIdSelection.
  assert.deepEqual([groq.catalog.models.find(m=>m.model==='lab/unrouted-mini').selection,groq.exactIdSelection],['none',undefined]);
  assert.equal(groq.catalog.stale,false);
  assert.deepEqual([groq.verification.catalogListing,groq.verification.runnable],['listed','not_checked']);
  assert.match(groq.researchNeeded.join(' '),/1 catalog-listed \$0 model without a route/);
  assert.equal(groq.activation,'none');
  assert.equal(groq.userActionToEnable,'free-sidekick keys set groq');
  assert.equal(groq.partialSetup,undefined,'Groq needs no account ID');
  assert.equal(await requests(),1,'one public catalog request, then the saved snapshot');

  // Providers with an account ID name the command for each missing half. These are static setup facts: the dossier
  // is the same whether or not this machine holds a Cloudflare key or account ID.
  const partialSetup={whenOnlyKeyIsMissing:'free-sidekick keys set cloudflare',
    whenOnlyAccountIdIsMissing:'free-sidekick keys set-account cloudflare --account <id>'};
  const inspectWith=(extra,...args)=>{
    const r=spawnSync(process.execPath,[bin,'providers','inspect',...args],{env:{...childEnv,...extra},encoding:'utf8',timeout:20000});
    assert.equal(r.status,0,r.stderr);
    for(const value of Object.values(extra)) if(value) assert.ok(!r.stdout.includes(value),'no credential or account value printed');
    return JSON.parse(r.stdout);
  };
  const machines=[{},{SIDEKICK_CLOUDFLARE_FREE_KEY:'synthetic-cf-token'},{SIDEKICK_CLOUDFLARE_ACCOUNT_ID:'synthetic-cf-account'},
    {SIDEKICK_CLOUDFLARE_FREE_KEY:'synthetic-cf-token',SIDEKICK_CLOUDFLARE_ACCOUNT_ID:'synthetic-cf-account'}];
  for(const id of ['cloudflare','cloudflare-workers-ai']) {
    for(const extra of machines) {
      const dossier=inspectWith(extra,id,'--offline');
      assert.equal(dossier.userActionToEnable,'free-sidekick keys set cloudflare --account <id>',id);
      assert.deepEqual(dossier.partialSetup,partialSetup,id+' '+Object.keys(extra).join(','));
    }
  }
  assert.equal(await requests(),1,'offline dossiers made no request');

  for (const [platform, catalogId, route] of [
    ['gemini','google','gemini-flash'],
    ['cloudflare','cloudflare-workers-ai','cf-gptoss'],
    ['ovh','ovhcloud','ovh-gptoss']
  ]) {
    for (const id of [platform,catalogId]) {
      const dossier=inspect(id,'--offline');
      assert.deepEqual([dossier.status,dossier.platform,dossier.catalogId],['supported',platform,catalogId]);
      assert.equal(dossier.catalog.models[0].usableId,route);
      assert.equal(dossier.verification.runnable,'not_checked');
    }
  }
  for (const id of ['google-vertex','cloudflare-ai-gateway']) {
    const separate=inspect(id,'--offline');
    assert.equal(separate.status,'catalog_only');
    assert.equal(separate.catalog.models[0].usableId,null);
    assert.equal(separate.userActionToEnable,null);
  }
  for (const id of ['cohere', 'cohere-direct']) {
    const dossier=inspect(id,'--offline');
    assert.deepEqual([dossier.id,dossier.status,dossier.platform,dossier.catalogId],[id,'supported','cohere-direct','cohere']);
    assert.equal(dossier.catalog.models[0].usableId,'cohere-command');
    assert.equal(dossier.curated.access,'free_trial_key');
    assert.ok(dossier.curated.officialSources.includes('https://docs.cohere.com/docs/rate-limits'));
    assert.equal(dossier.userActionToEnable,'free-sidekick keys set cohere-direct');
    assert.equal(dossier.verification.runnable,'not_checked');
    assert.match(dossier.verification.howToCheck,/probe cohere-command$/);
  }

  // Catalog-only: listed $0 models with details and research steps, no route and no enable step.
  const lead=inspect('newlab');
  assert.equal(lead.status,'catalog_only');
  assert.deepEqual([lead.curated,lead.routes,lead.userActionToEnable,lead.verification.howToCheck],[null,[],null,null]);
  assert.equal(lead.catalog.docs,'https://newlab.example/docs');
  assert.deepEqual(lead.catalog.models.map(m=>[m.model,m.contextLength,m.inputModalities,m.hasRoute]),[['newlab-1',65536,['image','text'],false]]);
  assert.match(lead.researchNeeded.join(' '),/official documentation.*pricing page.*No selectable route/s);

  // Absent: research leads only.
  const absent=inspect('nosuch');
  assert.deepEqual([absent.status,absent.catalog.listed,absent.routes,absent.curated],['not_listed',false,[],null]);
  assert.match(absent.researchNeeded.join(' '),/another ID/);
  for (const dossier of [lead, absent]) {
    assert.ok(dossier.researchBrief.queries.every(query => query.startsWith(dossier.id+' ')));
    assert.match(dossier.researchBrief.evidenceToCollect.join(' '), /when quota is exhausted/);
    assert.match(dossier.researchBrief.record, /date checked/);
  }
  const zenmux=inspect('zenmux','--offline');
  const savedFacts=zenmux.researchBrief.publicResearch;
  assert.equal(savedFacts.model,'z-ai/glm-4.6v-flash-free');
  assert.match(savedFacts.checkedAt,/^\d{4}-\d\d-\d\d$/);
  assert.ok(savedFacts.findings.some(f=>f.source.endsWith('/guide/subscription.html') && /Studio Chat/.test(f.claim)));
  assert.ok(savedFacts.findings.some(f=>f.source.endsWith('/advanced/fallback') && /console default/.test(f.claim)));
  assert.match(savedFacts.unknown.join(' '),/zero-balance/);
  assert.equal(zenmux.activation,'none');
  assert.equal(zenmux.userActionToEnable,null);
  assert.equal(absent.researchBrief.publicResearch,undefined);
  assert.equal(groq.researchBrief, undefined);
  assert.equal(await requests(),1,'a fresh snapshot is reused');

  // An old snapshot is reported as stale offline, still without a request.
  const file=path.join(home,'.free-sidekick','free-model-candidates.json');
  const saved=JSON.parse(await readFile(file,'utf8'));
  saved.observedAt=new Date(Date.now()-3*86400000).toISOString();
  await writeFile(file,JSON.stringify(saved));
  const stale=inspect('newlab','--offline');
  assert.deepEqual([stale.status,stale.catalog.stale],['catalog_only',true]);
  assert.match(stale.researchNeeded.join(' '),/older than a day/);
  assert.equal(await requests(),1);

  // Bad input is refused; nothing was enabled or saved besides the public catalog snapshot.
  for(const bad of [[],['../groq'],['groq','extra']]) assert.equal(run('inspect',...bad).status,1);
  assert.equal(run('--offline','refresh').status,1,'--offline never becomes a forced refresh');
  assert.equal(await requests(),1);
  await assert.rejects(readFile(path.join(home,'.free-sidekick','settings.json')),{code:'ENOENT'});
  await assert.rejects(readFile(path.join(home,'.sidekick','fallback-policy')),{code:'ENOENT'});
});
test('the OpenRouter dossier shows exact :free IDs as dynamic exact-ID candidates, apart from named routes and verified access',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-openrouter-dossier-');
  const netLog=path.join(home,'network.log');
  const model=id=>({id,tool_call:true,cost:{input:0,output:0}});
  // A synthetic models.dev catalog. A different provider lists an exact-looking ID too.
  const catalog={
    openrouter:{id:'openrouter',doc:'https://openrouter.ai/docs',models:Object.fromEntries(
      ['recursive/flint-v1.0:free','lab/new-model:free','lab/no-suffix','lab/x:free:extra','bad id/y:free'].map(id=>[id,model(id)]))},
    otherhub:{id:'otherhub',models:{a:model('lab/new-model:free')}}};
  await writeFile(path.join(home,'catalog.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
      if(String(url)==='https://models.dev/api.json') return Response.json(${JSON.stringify(catalog)});
      throw Error('unexpected request '+url);};`);
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,SIDEKICK_ENV_FILE:path.join(home,'empty.env'),
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY']) delete childEnv[key];
  const inspect=(...args)=>JSON.parse(execFileSync(process.execPath,[bin,'providers','inspect',...args],{env:childEnv,encoding:'utf8'}));
  const urls=async()=>(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);

  const or=inspect('openrouter');
  const row=id=>or.catalog.models.find(m=>m.model===id);
  // Named route: its route ID is the usable ID.
  assert.deepEqual([row('recursive/flint-v1.0:free').selection,row('recursive/flint-v1.0:free').usableId],['named_route','flint']);
  // Exact :free ID without a route: usable by that exact ID, as a dynamic candidate, not a route.
  assert.deepEqual([row('lab/new-model:free').selection,row('lab/new-model:free').usableId,row('lab/new-model:free').hasRoute],
    ['exact_id_candidate','lab/new-model:free',false]);
  assert.ok(!or.routes.some(r=>r.id==='lab/new-model:free' || r.model==='lab/new-model:free'),'not presented as a named route');
  // IDs that are not exact free variants stay unselectable.
  for(const id of ['lab/no-suffix','lab/x:free:extra','bad id/y:free']) assert.deepEqual([row(id).selection,row(id).usableId,row(id).access],['none',null,'unverified'],id);
  assert.equal(row('lab/new-model:free').access,'free_variant');
  // The selection terms are conditional and unverified.
  assert.equal(or.exactIdSelection.candidates,1);
  assert.equal(or.exactIdSelection.verified,false);
  assert.match(or.exactIdSelection.how,/onlyRoute/);
  assert.match(or.exactIdSelection.conditions.join(' '),/OpenRouter key.*live catalog.*tool support.*\$0.*no failover.*no native fallback/s);
  assert.deepEqual([or.verification.runnable,or.activation],['not_checked','none']);
  // The setup step is browser consent, not a pasted key.
  assert.equal(or.userActionToEnable,'free-sidekick keys login openrouter');
  // Research points at exact-ID selection, never at a new curated adapter, and still counts the unselectable rows.
  const research=or.researchNeeded.join(' ');
  assert.match(research,/1 exact :free ID is selectable by exact ID without a new route/);
  assert.match(research,/3 catalog-listed \$0 models without a route/);
  assert.doesNotMatch(research,/curated provider and route entry/);

  // Other providers never get exact-ID selection, even for an ID of the same form.
  const other=inspect('otherhub');
  assert.equal(other.status,'catalog_only');
  assert.deepEqual([other.catalog.models[0].selection,other.catalog.models[0].usableId,other.exactIdSelection],['none',null,undefined]);

  // Offline, the same answer comes from the saved snapshot.
  const offline=inspect('openrouter','--offline');
  assert.deepEqual(offline.exactIdSelection.candidates,1);
  assert.equal(offline.userActionToEnable,'free-sidekick keys login openrouter');
  // Only the public models.dev catalog was read, once; no OpenRouter request and no inference.
  assert.deepEqual(await urls(),['https://models.dev/api.json']);
});
test('MCP providers/changes reads the last saved comparison from disk, telling no snapshot and unknown apart from zero',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-mcp-changes-');
  const state=path.join(home,'catalog-state.json'),netLog=path.join(home,'network.log');
  await writeFile(path.join(home,'catalog.mjs'),`
    import {readFileSync,appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{
      appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
      const s=JSON.parse(readFileSync(${JSON.stringify(state)},'utf8'));
      if(s.offline || String(url)!=='https://models.dev/api.json') throw Error('offline');
      return Response.json(s.catalog);
    };`);
  const catalog=context=>({lab:{id:'lab',doc:'https://lab.example/docs',models:{
    a:{id:'a',tool_call:true,cost:{input:0,output:0},limit:{context},modalities:{input:['text']}}}}});
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_MEMORY','SIDEKICK_OPENROUTER_DISCOVERY']) delete childEnv[key];
  const uri='sidekick://providers/changes';
  const requests=async()=>(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean).length;
  const refresh=async next=>{await writeFile(state,JSON.stringify(next));
    return JSON.parse(execFileSync(process.execPath,[bin,'providers','refresh'],{env:childEnv,encoding:'utf8'}));};
  // Every MCP read below must leave the network log untouched.
  const serve=async(...messages)=>{
    const before=await requests();
    const out=execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',timeout:30000,
      input:messages.map((m,i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,...m})).join('\n')+'\n'});
    assert.equal(await requests(),before,'no request while serving providers/changes');
    assert.ok(!out.includes(home) && !out.includes(JSON.stringify(home).slice(1,-1)),'the local snapshot path is not exposed');
    return new Map(out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(r=>[r.id,r]));
  };
  const readChanges=async()=>{
    const contents=(await serve({method:'resources/read',params:{uri}})).get(1).result.contents;
    assert.deepEqual([contents.length,contents[0].uri,contents[0].mimeType],[1,uri,'application/json']);
    const value=JSON.parse(contents[0].text);
    assert.equal(value.file,undefined);
    return value;
  };
  await writeFile(state,JSON.stringify({offline:true}));

  // Listed as a fixed resource; the lean tool surface is unchanged.
  const listing=await serve({method:'resources/list'},{method:'tools/list'});
  assert.ok(listing.get(1).result.resources.some(r=>r.uri===uri && r.mimeType==='application/json'));
  assert.deepEqual(listing.get(2).result.tools.map(tool=>tool.name),['delegate','wait_many','follow_up','review_answer']);

  // Nothing saved yet: a distinct answer, not an empty comparison, and no refresh is attempted.
  const none=await readChanges();
  assert.deepEqual([none.available,none.comparison],[false,'no_snapshot']);
  assert.equal(none.changed,undefined);
  assert.equal(await requests(),0);

  // A real field change between two refreshes is reported with its before and after values.
  await refresh({catalog:catalog(128000)});
  const baseline=await readChanges();
  assert.deepEqual([baseline.comparison,baseline.previousObservedAt],['baseline',null]);
  await refresh({catalog:catalog(64000)});
  const file=path.join(home,'.free-sidekick','free-model-candidates.json'),snapshot=await readFile(file,'utf8');
  await writeFile(state,JSON.stringify({offline:true}));
  const changed=await readChanges();
  assert.deepEqual([changed.available,changed.comparison,changed.stale],[true,'compared',false]);
  assert.equal(changed.previousObservedAt,baseline.observedAt);
  assert.equal(changed.source,'https://models.dev/api.json');
  assert.deepEqual(changed.changed,[{provider:'lab',model:'a',changes:{contextLength:{from:128000,to:64000}}}]);
  assert.deepEqual(changed.counts,{added:0,removed:0,changed:1});
  // Reading again while the catalog is unreachable gives the same retained comparison and leaves the snapshot as it was.
  assert.deepEqual(await readChanges(),changed);
  assert.equal(await readFile(file,'utf8'),snapshot);

  // An unchanged refresh is a complete comparison with zero changes.
  await refresh({catalog:catalog(64000)});
  await writeFile(state,JSON.stringify({offline:true}));
  const zero=await readChanges();
  assert.deepEqual([zero.comparison,zero.changed,zero.counts],['compared',[],{added:0,removed:0,changed:0}]);
  assert.equal(zero.note,undefined);

  // A legacy snapshot without the change list is unknown, not zero; an old one is marked stale. Still no request.
  const legacy=JSON.parse(await readFile(file,'utf8'));
  delete legacy.changed;
  legacy.observedAt=new Date(Date.now()-3*86400000).toISOString();
  await writeFile(file,JSON.stringify(legacy));
  const unknown=await readChanges();
  assert.deepEqual([unknown.available,unknown.comparison,unknown.changed,unknown.counts.changed,unknown.stale],[true,'unknown',null,null,true]);
  assert.match(unknown.note,/unknown, not zero/);
});
test('MCP session/capabilities resource serves the capability summary in the default lean setup',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-session-capabilities-');
  const netLog=path.join(home,'network.log');
  // Any network request fails and is logged; reading the resource must not need one.
  await writeFile(path.join(home,'offline.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');throw Error('offline');};`);
  const secret='synthetic-groq-secret-value';
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,SIDEKICK_GROQ_FREE_KEY:secret,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    SIDEKICK_MEMORY:path.join(home,'memory'),NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  // The default (lean) surface: no SIDEKICK_TOOLS override, and no developer route or gateway settings.
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_OPENROUTER_DISCOVERY']) delete childEnv[key];
  const uri='sidekick://session/capabilities';
  const messages=[{method:'resources/list'},{method:'resources/read',params:{uri}},{method:'tools/list'}];
  const out=execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',timeout:30000,
    input:messages.map((m,i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,...m})).join('\n')+'\n'});
  assert.ok(!out.includes(secret),'no credential in any response');
  assert.ok(!out.includes(home) && !out.includes(JSON.stringify(home).slice(1,-1)),'no local path disclosed');
  const replies=new Map(out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(r=>[r.id,r]));

  // Listed as a fixed JSON resource.
  assert.ok(replies.get(1).result.resources.some(r=>r.uri===uri && r.mimeType==='application/json'));

  // Readable, with the summary shape: providers holding enabled-state model rows identified by route ID.
  const contents=replies.get(2).result.contents;
  assert.deepEqual([contents.length,contents[0].uri,contents[0].mimeType],[1,uri,'application/json']);
  const summary=JSON.parse(contents[0].text);
  assert.ok(Array.isArray(summary.providers) && summary.providers.length>0);
  const rows=summary.providers.flatMap(p=>p.models??[]);
  assert.ok(rows.length>0);
  for(const row of rows) {
    assert.equal(typeof row.id,'string',JSON.stringify(row));
    assert.ok(['ready_to_try','cooldown','blocked_until_reset'].includes(row.status),row.id);
  }
  assert.equal(rows.length,summary.enabledRoutes);
  assert.ok(rows.some(r=>r.id==='groq' && r.status==='ready_to_try'),'a configured key shows its route as enabled');
  // A fresh history carries no performance data.
  assert.ok(rows.every(r=>r.performance===undefined),'no performance field without history');

  const trial=JSON.parse(await readFile(new URL('./bench/receipts/matched-coverage-probe-seed-7.json',import.meta.url),'utf8'));
  const history=trial.runs.map(({review})=>({...review,kind:'answer_review',platform:review.provider,
    probe:{check:'search_coverage',fixtureSeed:trial.fixtureSeed}}));
  await writeFile(childEnv.SIDEKICK_MEMORY,history.map(row=>JSON.stringify(row)).join('\n')+'\n');
  const cliSummary=JSON.parse(execFileSync(process.execPath,[bin,'capabilities','summary','--workspace',home],{env:childEnv,encoding:'utf8'}));
  const evidenceReply=execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',timeout:30000,
    input:JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri}})+'\n'});
  const mcpSummary=JSON.parse(JSON.parse(evidenceReply).result.contents[0].text);
  for(const run of trial.runs) {
    const lookup=report=>report.providers.flatMap(provider=>provider.models)
      .find(row=>row.id===run.review.route && row.model===run.review.model).performance.terminal;
    const stats=lookup(cliSummary);
    assert.deepEqual(lookup(mcpSummary),stats);
    assert.deepEqual(stats.seededCoverageFixtures,{tested:1,accepted:Number(run.verified)});
    assert.equal(stats.seededLogFixtures,undefined);
  }

  // The default tool surface stays lean.
  assert.deepEqual(replies.get(3).result.tools.map(tool=>tool.name),['delegate','wait_many','follow_up','review_answer']);
  assert.equal(await readFile(netLog,'utf8').catch(()=>''),'','no network request while serving');
});
test('known provider setup runs with profile reads, network and subprocesses disabled',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-offline-setup-');
  const preload=path.join(home,'guard.mjs');
  await writeFile(preload,`
    import fs from 'node:fs';
    import promises from 'node:fs/promises';
    import child from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    import path from 'node:path';
    import {fileURLToPath} from 'node:url';
    const home=path.dirname(fileURLToPath(import.meta.url));
    function forbidden() { process.exit(91); }
    for(const [owner,methods] of [[fs,['existsSync','readFileSync','readdirSync']],[promises,['readFile','readdir']]]) {
      for(const name of methods) {
        const original=owner[name];
        owner[name]=function(file,...args) {
          const target=path.resolve(file instanceof URL ? fileURLToPath(file) : file);
          if(target===home || target.startsWith(home+path.sep)) forbidden();
          return original.call(this,file,...args);
        };
      }
    }
    for(const method of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']) child[method]=forbidden;
    globalThis.fetch=forbidden;
    syncBuiltinESMExports();`);
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'private.env')};
  for(const [id,status] of [['groq','supported'],['mistral','research_only']]) {
    const output=execFileSync(process.execPath,['--import',pathToFileURL(preload).href,bin,'providers','setup',id],
      {env:childEnv,encoding:'utf8'});
    assert.equal(JSON.parse(output).status,status);
  }
});

test('quota history keeps reversals, listing gaps and failures in source order',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-quota-history-');
  const options={env:{...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,SIDEKICK_ENV_FILE:path.join(home,'empty.env')},encoding:'utf8'};
  const model='fx/model';
  const read=(...flags)=>JSON.parse(execFileSync(process.execPath,[bin,'providers','leads','quota-history',
    '--source','mnfst','--provider','groq','--model',model,...flags],options));
  const empty=read();
  assert.equal(read('--summary').latestTransition,null);
  assert.deepEqual(empty.transitions,[]);
  assert.equal(empty.latestListingCheck,null);
  assert.deepEqual(empty.listingHistory,{firstListedAt:null,reappearances:0,latestReappearance:null});
  const dir=path.join(home,'.free-sidekick','provider-sources','mnfst');
  await mkdir(dir,{recursive:true});
  const inputs=['30 RPM','15 RPM','30 RPM','30 RPM','failed','30 RPM','missing','Not published'];
  for(const [index,value] of inputs.entries()) {
    const time=1700000000000+index;
    const observation={observedAt:new Date(time).toISOString()};
    if(value!=='failed') observation.rows=value==='missing'?[]:[
      {provider:'groq',models:[model],modelLimits:[{model,rateLimit:value}]}];
    else observation.rows=[{provider:'groq',models:[model],modelLimits:[{model,rateLimit:'stale 30 RPM'}]}];
    await writeFile(path.join(dir,time+'-abc'+(value==='failed'?'.failed':'')+'.json'),JSON.stringify(observation));
    if(value==='failed') {
      const compact=read('--summary');
      assert.equal(compact.latestTransition.status,'refresh_failed');
      assert.deepEqual(compact.lastVerifiedTransition,{status:'listed',rateLimit:'30 RPM',providerRateLimit:null,
        firstObservedAt:new Date(time-2).toISOString(),lastObservedAt:new Date(time-1).toISOString(),observations:2});
    }
    if(index>=3) {
      const expectedRuns=[4,4,1,1,1];
      const lastRealTime=value==='failed' ? time-1 : time;
      assert.deepEqual(read().latestListingCheck,{status:value==='missing'?'not_listed':'listed',
        observedAt:new Date(lastRealTime).toISOString(),consecutiveObservations:expectedRuns[index-3],
        laterUnverifiedObservations:value==='failed'?1:0});
    }
  }
  const cutoff=new Date(1700000000004).toISOString();
  const historical=read('--as-of',cutoff,'--summary');
  assert.equal(historical.asOf,cutoff);
  assert.equal(historical.observations,5);
  assert.equal(historical.latestTransition.status,'refresh_failed');
  assert.equal(historical.lastVerifiedTransition.observations,2);
  assert.equal(read('--as-of','2023-11-14T22:13:20Z').observations,1);
  assert.equal(read('--as-of','2020-01-01T00:00:00Z').observations,0);
  for(const invalid of ['2023-02-30T00:00:00Z','2023-11-14','']) {
    assert.throws(()=>read('--as-of='+invalid),error=>error.status===1 && error.stderr.includes('Expected --as-of'));
  }
  const result=read();
  const resource=suffix=>JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{
    ...options,input:JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{
      uri:'sidekick://providers/leads/model/fx%2Fmodel/quota-history/'+suffix}})+'\n'}));
  assert.deepEqual(JSON.parse(resource('mnfst/groq').result.contents[0].text),result);
  const asOfPath='mnfst/groq/as-of/'+encodeURIComponent(cutoff);
  assert.deepEqual(JSON.parse(resource(asOfPath).result.contents[0].text),read('--as-of',cutoff));
  assert.deepEqual(JSON.parse(resource(asOfPath+'/summary').result.contents[0].text),historical);
  for(const suffix of ['mnfst','unknown/groq','mnfst/..','mnfst/groq/extra','mnfst/groq/as-of/',
    'mnfst/groq/as-of/%','mnfst/groq/as-of/2023-02-30T00:00:00Z',asOfPath+'/extra'])
    assert.equal(resource(suffix).error.code,-32602);
  const {transitions,...common}=result;
  const summary={...common,transitionCount:transitions.length,latestTransition:transitions.at(-1)};
  assert.deepEqual(read('--summary'),summary);
  assert.deepEqual(JSON.parse(resource('mnfst/groq/summary').result.contents[0].text),summary);
  assert.equal(result.observations,8);
  assert.deepEqual(result.listingHistory,{firstListedAt:new Date(1700000000000).toISOString(),reappearances:1,
    latestReappearance:{lastNotListedAt:new Date(1700000000006).toISOString(),
      nextListedAt:new Date(1700000000007).toISOString(),interveningUnverifiedObservations:0}});
  assert.deepEqual(result.transitions.map(t=>[t.status,t.rateLimit,t.observations]),[
    ['listed','30 RPM',1],['listed','15 RPM',1],['listed','30 RPM',2],['refresh_failed',null,1],
    ['listed','30 RPM',1],['not_listed',null,1],['listed',null,1]]);
  assert.equal(result.transitions[2].firstObservedAt,new Date(1700000000002).toISOString());
  assert.equal(result.transitions[2].lastObservedAt,new Date(1700000000003).toISOString());
  for(const [index,quota] of ['200K TPD','200K TPD','100K TPD','Not published'].entries()) {
    const time=1700000000008+index;
    const rows=[{provider:'groq',models:[model],modelLimits:[],quota}];
    await writeFile(path.join(dir,time+'-abc.json'),JSON.stringify({observedAt:new Date(time).toISOString(),rows}));
  }
  const updated=read();
  assert.deepEqual(updated.transitions.slice(-4).map(t=>[t.rateLimit,t.providerRateLimit,t.observations]),[
    [null,null,1],[null,'200K TPD',2],[null,'100K TPD',1],[null,null,1]]);
  assert.deepEqual(JSON.parse(resource('mnfst/groq').result.contents[0].text),updated);
  const corrupt='1700000000012-abc.json';
  const privateText='SYNTHETIC_PRIVATE_TEXT';
  await writeFile(path.join(dir,corrupt),privateText);
  const diagnostic='Invalid JSON in saved provider snapshot mnfst/'+corrupt;
  assert.throws(read,error=>error.status===1 && error.stderr.includes(diagnostic) && !error.stderr.includes(privateText));
  const reply=resource('mnfst/groq');
  assert.equal(reply.result,undefined);
  assert.ok(reply.error.message.includes(diagnostic));
  assert.ok(!reply.error.message.includes(privateText));
  const siblingDir=path.join(home,'.free-sidekick','provider-sources','free-llm-api-hub');
  await mkdir(siblingDir,{recursive:true});
  await writeFile(path.join(siblingDir,'1700000000000-ab.json'),JSON.stringify({
    observedAt:'2023-11-14T22:13:20Z',rows:[{provider:'fixture-healthy',models:[model]}]
  }));
  const scout=JSON.parse(execFileSync(process.execPath,[bin,'providers','scout','--summary'],options));
  assert.deepEqual(scout.candidates,['fixture-healthy']);
  assert.equal(scout.catalogCoverage.unreadableCatalogs,1);
  assert.equal(scout.catalogCoverage.withSnapshot,1);
  assert.equal(scout.sources.find(row=>row.source==='mnfst').readError,diagnostic);
  assert.ok(!JSON.stringify(scout).includes(privateText));
  for(const selector of [['--provider','fixture-healthy'],['--model',model]]) {
    const lookup=JSON.parse(execFileSync(process.execPath,[bin,'providers','leads',...selector],options));
    const broken=lookup.sources.find(row=>row.source==='mnfst');
    assert.equal(broken.listing,'unreadable_snapshot');
    assert.equal(broken.readError,diagnostic);
    const healthy=lookup.sources.find(row=>row.source==='free-llm-api-hub');
    assert.equal(healthy.listing,'listed');
    assert.equal(healthy.claims[0].provider,'fixture-healthy');
  }
  // Invalid JSON cannot establish which side of the cutoff the observation belongs to.
  assert.ok(resource(asOfPath+'/summary').error.message.includes(diagnostic));
  const observedAt=new Date(1700000000012).toISOString();
  await writeFile(path.join(dir,corrupt),JSON.stringify({observedAt,rows:{privateText}}));
  assert.deepEqual(read('--as-of',cutoff,'--summary'),historical);
  assert.deepEqual(JSON.parse(resource(asOfPath+'/summary').result.contents[0].text),historical);
  assert.ok(resource('mnfst/groq/as-of/'+encodeURIComponent(observedAt)).error.message.includes(corrupt));
  for(const rows of [undefined,{},[null],[{provider:'groq'}],[{provider:'groq',models:model}]]) {
    await writeFile(path.join(dir,corrupt),JSON.stringify({observedAt,rows}));
    const error=resource('mnfst/groq').error;
    assert.equal(error.message.includes('Invalid provider listings in saved provider snapshot mnfst/'+corrupt),true);
  }
  const conflictingRows=[{provider:'groq',models:[model],quota:'100 RPD'},{provider:'groq',models:[model],quota:'1 RPD'}];
  for(const rows of [conflictingRows,[...conflictingRows].reverse()]) {
    await writeFile(path.join(dir,corrupt),JSON.stringify({observedAt,rows}));
    assert.throws(read,error=>error.status===1 && error.stderr.includes(corrupt));
    assert.match(resource('mnfst/groq').error.message,/Duplicate provider/);
  }
  const limits=[{model,rateLimit:'100 RPD'},{model,rateLimit:'1 RPD'}];
  for(const modelLimits of [limits,[...limits].reverse(),[{model:'other/model',rateLimit:'500 RPD'}]]) {
    await writeFile(path.join(dir,corrupt),JSON.stringify({observedAt,rows:[{provider:'groq',models:[model],modelLimits}]}));
    assert.throws(read,error=>error.status===1 && error.stderr.includes(corrupt));
    assert.match(resource('mnfst/groq').error.message,/Invalid model quota mapping/);
  }
  for(const quota of [0,false,{privateText}]) {
    await writeFile(path.join(dir,corrupt),JSON.stringify({observedAt,rows:[{provider:'groq',models:[model],quota}]}));
    for(const suffix of ['mnfst/groq','mnfst/groq/summary']) {
      const reply=resource(suffix);
      assert.match(reply.error?.message ?? '',/Invalid provider listings in saved provider snapshot/);
      assert.ok(reply.error.message.includes(corrupt));
      assert.ok(!reply.error.message.includes(privateText));
    }
  }
  for(const modelLimits of [{}, [null], [{model,rateLimit:{privateText}}]]) {
    await writeFile(path.join(dir,corrupt),JSON.stringify({observedAt,rows:[{provider:'groq',models:[model],modelLimits}]}));
    const error=resource('mnfst/groq').error;
    assert.ok(error.message.includes('Invalid provider listings in saved provider snapshot mnfst/'+corrupt));
    assert.ok(!error.message.includes(privateText));
  }
  for(const invalidTime of ['2026-02-30T00:00:00Z','12','2026-12-06T10:00:00']) {
    await writeFile(path.join(dir,corrupt),JSON.stringify({observedAt:invalidTime,rows:[]}));
    const message='Missing or invalid observation time in saved provider snapshot mnfst/'+corrupt;
    assert.throws(()=>read('--as-of',cutoff),error=>error.status===1 && error.stderr.includes(message));
    assert.ok(resource(asOfPath+'/summary').error.message.includes(message));
  }
  await writeFile(path.join(dir,corrupt),JSON.stringify({rows:[]}));
  assert.match(resource('mnfst/groq').error.message,/observation time/);
  await writeFile(path.join(dir,corrupt),JSON.stringify({observedAt,rows:[]}));
  assert.equal(read().transitions.at(-1).status,'not_listed');
  const older='1700000000001-abc.json';
  await writeFile(path.join(dir,older),privateText);
  const lookup=JSON.parse(execFileSync(process.execPath,[bin,'providers','leads','--model',model],options));
  assert.equal(lookup.sources.find(row=>row.source==='mnfst').listing,'absent_from_snapshot');
  const historicalError='Invalid JSON in saved provider snapshot mnfst/'+older;
  for(const flags of [[],['--summary']]) {
    assert.throws(()=>read(...flags),error=>error.status===1 && error.stdout.length===0 &&
      error.stderr.includes(historicalError) && !error.stderr.includes(privateText));
  }
  for(const suffix of ['mnfst/groq','mnfst/groq/summary']) {
    const reply=resource(suffix);
    assert.equal(reply.result,undefined);
    assert.ok(reply.error.message.includes(historicalError));
    assert.ok(!reply.error.message.includes(privateText));
  }
});

test('CLI and MCP replay deadlines at the requested UTC date',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-deadline-date-');
  const options={env:{...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,SIDEKICK_ENV_FILE:path.join(home,'empty.env')},encoding:'utf8'};
  const cli=(...args)=>execFileSync(process.execPath,[bin,...args],options);
  const read=date=>JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{
    ...options,input:JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://providers/deadlines/'+date}})+'\n'}));
  cli('providers','note','fx-replay','--source','https://example.org/terms','--checked-at','2024-02-29',
      '--offer','trial','--scheduled-end','2024-03-01','--claim','Synthetic trial observation');
  for(const date of ['2024-02-28','2024-02-29','2024-03-01']) {
    const report=JSON.parse(cli('providers','deadlines','--as-of',date));
    assert.deepEqual(JSON.parse(read(date).result.contents[0].text),report);
    const fixture=rows=>rows.filter(r=>r.provider==='fx-replay').length;
    assert.equal(fixture(report.upcoming),Number(date==='2024-02-29'));
    assert.equal(fixture(report.due),Number(date==='2024-03-01'));
  }
  assert.equal(read('2025-02-29').error.code,-32602);
  const invalid=spawnSync(process.execPath,[bin,'providers','deadlines','--as-of','2025-02-29'],options);
  assert.equal(invalid.status,1);
  assert.match(invalid.stderr,/valid UTC calendar date/);
});

test('MCP lists the provider dossier template and reads supported and unknown IDs, rejecting malformed paths',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-mcp-inspect-');
  const netLog=path.join(home,'network.log');
  const catalog={groq:{id:'groq',doc:'https://console.groq.com/docs',models:{
    a:{id:'openai/gpt-oss-120b',tool_call:true,cost:{input:0,output:0},limit:{context:131072},modalities:{input:['text']}}}}};
  // Only the public catalog answers; any other request (for example a local Ollama check) fails and is logged.
  await writeFile(path.join(home,'catalog.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
      if(String(url)==='https://models.dev/api.json') return Response.json(${JSON.stringify(catalog)});
      throw Error('offline');};`);
  const secret='synthetic-groq-secret-value';
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,SIDEKICK_GROQ_FREE_KEY:secret,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  // A developer's own gateway, local model, route or memory settings must not change what is served.
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_MEMORY','SIDEKICK_OPENROUTER_DISCOVERY']) delete childEnv[key];
  function readResource(uri) {
    const request={jsonrpc:'2.0',id:1,method:'resources/read',params:{uri}};
    const reply=execFileSync(process.execPath,[bin,'serve','--workspace',home],{
      env:childEnv,encoding:'utf8',input:JSON.stringify(request)+'\n',timeout:10000});
    return JSON.parse(reply);
  }
  const feedDir=path.join(home,'.free-sidekick','provider-sources','directory-feed');
  await mkdir(feedDir,{recursive:true});
  const publishedAt=new Date().toISOString();
  const eventId='release/été %2F #2 \u{1f680}';
  const entries=[eventId,'release/été / #2'].map(id=>({id,title:'Same headline',publishedAt,
    url:'https://free-llm.com/changelog?type=model_added'}));
  await writeFile(path.join(feedDir,'1700000000000-abc.json'),JSON.stringify({observedAt:publishedAt,entries}));
  const eventPrefix='sidekick://providers/announcements/model_added/';
  const exact=JSON.parse(readResource(eventPrefix+encodeURIComponent(eventId)).result.contents[0].text);
  const cliEvent=execFileSync(process.execPath,[bin,'providers','announcements','model_added','--id',eventId],
    {env:childEnv,encoding:'utf8'});
  assert.deepEqual(exact,JSON.parse(cliEvent));
  assert.deepEqual(exact.entries,[entries[0]]);
  for(const suffix of ['%ZZ','%00','', 'unencoded/slash','\ud800','\udc00','%ED%A0%80'])
    assert.equal(readResource(eventPrefix+suffix).error.code,-32602);
  for(const id of ['groq','mistral','nosuch']) {
    const setup=JSON.parse(readResource('sidekick://providers/setup/'+id).result.contents[0].text);
    const cli=execFileSync(process.execPath,[bin,'providers','setup',id],{env:childEnv,encoding:'utf8'});
    assert.deepEqual(setup,JSON.parse(cli));
    assert.equal(setup.activation,'none');
    assert.equal(setup.dossierUri,'sidekick://providers/research/'+id);
    assert.equal(Object.hasOwn(setup,'credentialVariables'),id==='groq');
    assert.ok(!cli.includes(secret));
  }
  assert.equal(readResource('sidekick://providers/setup/bad/id').error.code,-32602);
  const saved=path.join(home,'.free-sidekick','provider-sources','huggingface-promotions');
  await mkdir(saved,{recursive:true});
  await writeFile(path.join(saved,'1700000000000-abc.json'),JSON.stringify({observedAt:'2023-11-14T22:13:20Z',
    entries:[{id:'demo/model:test',model:'demo/model',provider:'test',maxCompletionTokens:3999}]}));
  const lookup='sidekick://providers/leads/model/demo%2Fmodel/budget/';
  const budgetView=JSON.parse(readResource(lookup+'60000/4000').result.contents[0].text);
  const cliView=execFileSync(process.execPath,[bin,'providers','leads','--model','demo/model','--prompt-tokens','60000','--output-tokens','4000'],{env:childEnv,encoding:'utf8'});
  assert.deepEqual(budgetView,JSON.parse(cliView));
  assert.deepEqual(budgetView.huggingFacePromotions.offers[0].budgetCheck,{status:'exceeds',exceeded:['completion'],unknown:['endpointContext']});
  for(const suffix of ['60000','0/1','1/1.5','1/9007199254740992','1/2/3'])
    assert.equal(readResource(lookup+suffix).error.code,-32602);
  const research=JSON.parse(readResource('sidekick://providers/research').result.contents[0].text);
  assert.ok(research.some(row=>row.id==='vercel-ai-gateway'));
  const flint='recursive/flint-v1.1:free';
  assert.equal(research.find(row=>row.id==='kilo-gateway').harnessTrialModel,flint);
  assert.equal(research.find(row=>row.catalogId==='kilo-code').id,'kilo-gateway');
  assert.equal(research.find(row=>row.id==='experiential').harnessTrialModel,undefined);
  for(const row of research) {
    const dossier=JSON.parse(readResource(row.dossierUri).result.contents[0].text);
    assert.equal(dossier.id,row.id);
    if(row.harnessTrialModel) {
      const probe=dossier.verification.historicalHarnessProbe;
      assert.equal(probe.model,row.harnessTrialModel);
      if(row.id==='kilo-gateway') {
        assert.equal(probe.reportedCost,null);
        assert.equal(dossier.verification.historicalAccountProbe.toolRoundTrip.reportedCost,0);
        assert.equal(dossier.status,'research_only');
        assert.deepEqual(dossier.routes,[]);
      }
    }
    assert.equal(dossier.catalog.available,false);
  }
  assert.equal(readResource('sidekick://providers/research/bad/id').error.code,-32602);
  for(const [lead,expectedId] of [['google-ai-studio','gemini'],['uncatalogued-example','uncatalogued-example']]) {
    const comparison=JSON.parse(readResource('sidekick://providers/leads/provider/'+lead).result.contents[0].text);
    const dossier=JSON.parse(readResource(comparison.dossierUri).result.contents[0].text);
    assert.equal(dossier.id,expectedId);
    assert.equal(dossier.catalog.available,false);
  }
  assert.equal(existsSync(netLog),false,'following research or community lead links must never refresh an empty cache');
  const prefix='sidekick://providers/inspect/';
  const malformed=['','Groq','groq/extra','groq?x=1','groq#frag','%67roq','../free','.hidden','a'.repeat(65)];
  const requests=[
    {method:'resources/templates/list'},
    {method:'resources/read',params:{uri:prefix+'groq'}},
    {method:'resources/read',params:{uri:prefix+'nosuch'}},
    ...malformed.map(id=>({method:'resources/read',params:{uri:prefix+id}})),
    {method:'resources/list'},
    {method:'tools/list'},
    {method:'resources/read',params:{uri:prefix+'cloudflare'}}
  ].map((r,i)=>({jsonrpc:'2.0',id:i+1,...r}));
  const out=execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',timeout:30000,
    input:requests.map(r=>JSON.stringify(r)).join('\n')+'\n'});
  assert.ok(!out.includes(secret),'no credential in any response');
  const replies=new Map(out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(r=>[r.id,r]));
  assert.equal(replies.size,requests.length);

  // Discoverable as a template, not as a tool or a fixed resource.
  assert.deepEqual(replies.get(1).result.resourceTemplates.map(r=>[r.uriTemplate,r.mimeType]),[
    ['sidekick://session/qualify-logs/{provider}/{model}/{required}/since/{utc}','application/json'],
    ['sidekick://session/qualify-logs/{provider}/{model}/{required}','application/json'],
    ['sidekick://session/compare-logs/{leftProvider}/{leftModel}/{rightProvider}/{rightModel}/since/{utc}','application/json'],
    ['sidekick://session/compare-logs/{leftProvider}/{leftModel}/{rightProvider}/{rightModel}','application/json'],
    ['sidekick://reference/related/{query}','application/json'],
    ['sidekick://reference/find/{literal}','application/json'],
    ['sidekick://reference/{id}/{subsection}','text/markdown'],
    ['sidekick://reference/{id}','text/markdown'],
    ['sidekick://benchmarks/page/{page}','application/json'],
    ['sidekick://benchmarks/find-page/{page}/{literal}','application/json'],
    ['sidekick://benchmarks/find/{literal}','application/json'],
    ['sidekick://benchmarks/whole-words-page/{page}/{query}','application/json'],
    ['sidekick://benchmarks/related-page/{page}/{query}','application/json'],
    ['sidekick://benchmarks/suggest-replays/{question}','application/json'],
    ['sidekick://benchmarks/suggest-receipts/{question}','application/json'],
    ['sidekick://benchmarks/suggest/{question}','application/json'],
    ['sidekick://benchmarks/related/{query}','application/json'],
    ['sidekick://benchmarks/search/{query}','application/json'],
    ['sidekick://benchmarks/topic-children/{page}/{id}','application/json'],
    ['sidekick://benchmarks/topic-overview/{id}/{subsection}','text/markdown'],
    ['sidekick://benchmarks/topic-overview/{id}','text/markdown'],
    ['sidekick://benchmarks/topic-replays/{id}/{subsection}','application/json'],
    ['sidekick://benchmarks/topic-replays/{id}','application/json'],
    ['sidekick://benchmarks/topic-receipts/{id}/{subsection}','application/json'],
    ['sidekick://benchmarks/topic-receipts/{id}','application/json'],
    ['sidekick://benchmarks/topics/{id}/{subsection}','text/markdown'],
    ['sidekick://benchmarks/topics/{id}','text/markdown'],
    ['sidekick://benchmarks/manual/{id}','text/markdown'],
    ['sidekick://benchmarks/readme/{id}','text/markdown'],
    ['sidekick://benchmarks/sources/{path}/line/{line}','text/plain'],
    ['sidekick://benchmarks/sources/{path}','text/plain'],
    ['sidekick://benchmarks/replays/{file}','text/plain'],
    ['sidekick://benchmarks/receipts/{file}/records-by-path/{start}/{pointer}/{fieldPointer}/{literal}','application/json'],
    ['sidekick://benchmarks/receipts/{file}/records/{start}/{pointer}/{field}/{literal}','application/json'],
    ['sidekick://benchmarks/receipts/{file}/key-counts','application/json'],
    ['sidekick://benchmarks/receipts/{file}/key-counts/{pointer}','application/json'],
    ['sidekick://benchmarks/receipts/{file}/outline','application/json'],
    ['sidekick://benchmarks/receipts/{file}/outline/{pointer}','application/json'],
    ['sidekick://benchmarks/receipts/{file}/value/{pointer}','application/json'],
    ['sidekick://benchmarks/receipts/{file}','application/json'],
    ['sidekick://providers/announcements/{type}/{id}','application/json'],
    ['sidekick://providers/announcements/{type}','application/json'],
    ['sidekick://providers/leads/model/{model}/budget/{promptTokens}/{outputTokens}','application/json'],
    ['sidekick://providers/leads/model/{model}/quota-history/{source}/{provider}/as-of/{utc}','application/json'],
    ['sidekick://providers/leads/model/{model}/quota-history/{source}/{provider}/as-of/{utc}/summary','application/json'],
    ['sidekick://providers/leads/model/{model}/quota-history/{source}/{provider}/summary','application/json'],
    ['sidekick://providers/leads/model/{model}/quota-history/{source}/{provider}','application/json'],
    ['sidekick://providers/leads/model/{model}','application/json'],
    ['sidekick://providers/leads/provider/{id}/changes/{source}','application/json'],
    ['sidekick://providers/leads/provider/{id}/changes','application/json'],
    ['sidekick://providers/leads/provider/{id}','application/json'],
    ['sidekick://providers/offer-conditions/{id}','application/json'],
    ['sidekick://providers/setup/{id}','application/json'],['sidekick://providers/deadlines/{date}','application/json'],['sidekick://providers/research/{id}','application/json'],[prefix+'{id}','application/json'],['sidekick://workspace/captures/id/{id}/{stream}/count/{literal}/first-line','application/json'],['sidekick://workspace/captures/id/{id}/{stream}/count/{literal}','application/json'],['sidekick://workspace/captures/id/{id}/{stream}/line/{number}/context/{radius}','application/json'],['sidekick://workspace/captures/id/{id}/{stream}/line/{number}','application/json'],['sidekick://workspace/captures/id/{id}','application/json'],['sidekick://workspace/captures/before/{id}','application/json'],['sidekick://usage/models/{period}/{provider}','application/json'],['sidekick://usage/summary/{period}','application/json'],['sidekick://usage/reviews/{period}','application/json'],['sidekick://usage/reasons/{period}','application/json'],['sidekick://usage/panel/{period}','text/plain']]);
  assert.match(replies.get(1).result.resourceTemplates.find(r=>r.uriTemplate===prefix+'{id}').description,/Read-only/);
  const read=id=>{const c=replies.get(id).result.contents;assert.equal(c.length,1);assert.equal(c[0].mimeType,'application/json');return [c[0].uri,JSON.parse(c[0].text)];};

  // Supported ID: the same dossier as the CLI, from the public catalog only.
  const [groqUri,groq]=read(2);
  assert.equal(groqUri,prefix+'groq');
  assert.deepEqual([groq.id,groq.status,groq.activation,groq.verification.runnable],['groq','supported','none','not_checked']);
  assert.ok(groq.routes.some(r=>r.id==='groq'));
  assert.deepEqual(groq.catalog.models.map(m=>[m.model,m.contextLength,m.hasRoute]),[['openai/gpt-oss-120b',131072,true]]);
  assert.equal(groq.userActionToEnable,'free-sidekick keys set groq');
  assert.equal(groq.partialSetup,undefined,'Groq needs no account ID');

  // A provider that needs an account ID names the command for each missing half, as static setup facts.
  const [,cloudflare]=read(requests.length);
  assert.equal(cloudflare.userActionToEnable,'free-sidekick keys set cloudflare --account <id>');
  assert.deepEqual(cloudflare.partialSetup,{whenOnlyKeyIsMissing:'free-sidekick keys set cloudflare',
    whenOnlyAccountIdIsMissing:'free-sidekick keys set-account cloudflare --account <id>'});

  // Unknown ID: research leads, no route, nothing to enable.
  const [,unknown]=read(3);
  assert.deepEqual([unknown.status,unknown.curated,unknown.routes,unknown.userActionToEnable],['not_listed',null,[],null]);
  assert.match(unknown.researchNeeded.join(' '),/another ID/);

  // Malformed paths are rejected as invalid parameters, and never reach the catalog.
  malformed.forEach((id,i)=>{
    const reply=replies.get(4+i);
    assert.equal(reply.result,undefined,id);
    assert.equal(reply.error.code,-32602,id);
    assert.match(reply.error.message,/Invalid provider ID/);
  });

  // Fixed resources and the lean tool surface are unchanged.
  const listed=replies.get(4+malformed.length).result.resources.map(r=>r.uri);
  assert.ok(listed.includes('sidekick://providers/free'));
  assert.ok(!listed.some(uri=>uri.startsWith(prefix)));
  assert.deepEqual(replies.get(5+malformed.length).result.tools.map(tool=>tool.name),['delegate','wait_many','follow_up','review_answer']);

  // At most the one public catalog request; no inference, no other host, nothing enabled.
  const urls=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  assert.deepEqual([...new Set(urls.filter(url=>!url.startsWith('http://127.0.0.1')))],['https://models.dev/api.json']);
  assert.equal(urls.filter(url=>url==='https://models.dev/api.json').length,1);
  await assert.rejects(readFile(path.join(home,'.free-sidekick','settings.json')),{code:'ENOENT'});
});
test('connect guides a fresh profile to browser authorization when no route is configured',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-first-run-'));
  try {
    const childEnv={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
      NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
    for(const key of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[key]) childEnv[key]=process.env[key];
    const expectFailure=(mode,pattern)=>assert.throws(()=>execFileSync(process.execPath,[bin,'connect',mode,'--workspace',home],{
      cwd:home,env:childEnv,stdio:'pipe',timeout:20000
    }),error=>error.status===1 && pattern.test(String(error.stderr)));
    for(const response of ["throw Error('offline')", "return new Response('<html>')", "return Response.json({models:{}})"]) {
      await writeFile(path.join(home,'offline.mjs'),"globalThis.fetch=async()=>{"+response+"};");
      // The explicit opt-out is respected: no install advice, just the setting that turned it off.
      expectFailure('auto',/No free worker is configured\. Keyless OpenCode models are turned off by SIDEKICK_OPENCODE_CLI=0\..*connect openrouter.*browser/s);
      expectFailure('local',/No local runtime passed.*Ollama (?:is not reachable|returned an unreadable model list).*Rerun connect local/s);
    }
    await assert.rejects(readFile(path.join(home,'.sidekick','fallback-policy')),{code:'ENOENT'});
  } finally {await rm(home,{recursive:true,force:true});}
});
test('OpenRouter onboarding identifies a rejected key override before discovery or registration',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-rejected-key-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const keyFile=path.join(home,'provider.env'), mock=path.join(home,'reject.mjs');
  await writeFile(keyFile,'SIDEKICK_OPENROUTER_FREE_KEY=synthetic-rejected-fixture');
  await writeFile(mock,"globalThis.fetch=async url=>{if(String(url)!=='https://openrouter.ai/api/v1/key')process.exit(23);return new Response(null,{status:401});};");
  const isolated={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:keyFile,NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
  for(const name of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[name]) isolated[name]=process.env[name];
  assert.throws(()=>execFileSync(process.execPath,[bin,'connect','openrouter','--workspace',home],
    {cwd:home,env:isolated,stdio:'pipe',timeout:10000}),error=>{
    assert.equal(error.status,1);
    assert.match(String(error.stderr),/rejected the configured key.*remove that override.*repeat the original connect openrouter/s);
    assert.doesNotMatch(String(error.stderr)+String(error.stdout),/synthetic-rejected-fixture/);
    return true;
  });
  for(const registration of ['.mcp.json','.codex/config.toml'])
    await assert.rejects(readFile(path.join(home,registration)),{code:'ENOENT'});
});
test('Windows saved keys load when the host supplies a different PowerShell module path',{skip:process.platform!=='win32'},async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-dpapi-module-path-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const keyDir=path.join(home,'FreeSidekick','keys');
  await mkdir(keyDir,{recursive:true});
  const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const env={SystemRoot:process.env.SystemRoot,LOCALAPPDATA:home,USERPROFILE:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),TEST_KEY_FILE:path.join(keyDir,'OpenRouter.dpapi')};
  for(const name of ['ProgramFiles','ProgramData','ComSpec','TEMP','TMP','APPDATA']) if(process.env[name]) env[name]=process.env[name];
  execFileSync(shell,['-NoProfile','-NonInteractive','-Command',
    "ConvertTo-SecureString 'synthetic-dpapi' -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -NoNewline -LiteralPath $env:TEST_KEY_FILE"],{env});
  // The all-provider loader must keep the working OpenRouter credential if another file is corrupt.
  const damaged=path.join(keyDir,'Groq.dpapi');
  await writeFile(damaged,'damaged-synthetic-credential');
  const {spawnSync}=await import('node:child_process');
  const diagnostic=spawnSync(process.execPath,[bin,'doctor','--workspace',home],{
    env:{...env,PSModulePath:path.join(home,'empty-modules'),SIDEKICK_OPENCODE_CLI:'0'},
    cwd:home,encoding:'utf8',timeout:75000});
  assert.equal(diagnostic.status,0,diagnostic.error?.message ?? diagnostic.stderr);
  assert.match(diagnostic.stdout,/OpenRouter: key found/);
  assert.match(diagnostic.stderr,/could not decrypt the saved groq key/);
  assert.doesNotMatch(diagnostic.stdout+diagnostic.stderr,/synthetic-dpapi|damaged-synthetic-credential/);
  assert.equal(await readFile(damaged,'utf8'),'damaged-synthetic-credential');
  const mock=path.join(home,'quota.mjs');
  await writeFile(mock,"globalThis.fetch=async(url,opts)=>{if(String(url)!=='https://openrouter.ai/api/v1/key'||opts.headers.Authorization!=='Bearer synthetic-dpapi')process.exit(23);return new Response(null,{status:401})};");
  assert.throws(()=>execFileSync(process.execPath,[bin,'account','status','openrouter'],{
    env:{...env,PSModulePath:path.join(home,'empty-modules'),NODE_OPTIONS:'--import='+pathToFileURL(mock).href},
    cwd:home,stdio:'pipe',timeout:75000}),error=>{
      assert.equal(error.status,1);
      assert.equal(JSON.parse(error.stdout).state,'invalid_key');
      assert.doesNotMatch(String(error.stderr)+String(error.stdout),/synthetic-dpapi/);
      return true;
    });
});
test('OpenRouter comparison preserves confirmed endpoints during a directory outage',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'minions-discovery-outage-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const mock=path.join(dir,'catalog.mjs');
  await writeFile(mock,`
    import {writeFileSync} from 'node:fs';
    const row={id:'fixture/tool:free',pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
    globalThis.fetch=async url=>{
      writeFileSync(new URL('./fetch-used',import.meta.url),'1');
      if(url==='https://models.dev/api.json') return new Response(null,{status:503});
      if(url==='https://openrouter.ai/api/v1/models') return Response.json({data:[row]});
      if(url.endsWith('/fixture/tool:free/endpoints')) return Response.json({data:{endpoints:[row]}});
      throw Error('unexpected URL');
    };`);
  const run=args=>spawnSync(process.execPath,['--import',pathToFileURL(mock).href,bin,'discover','openrouter',...args],{env,encoding:'utf8'});
  for (const [args,message] of [
    [['--prompt-token','100','--output-token','50'],'Unknown discovery option --prompt-token'],
    [['--compare=false'],'--compare does not take a value'],
    [['--model'],'--model requires an exact OpenRouter publisher/model:free ID'],
    [['--model','fixture/tool'],'--model requires an exact OpenRouter publisher/model:free ID'],
    [['--prompt-tokens','100'],'Supply --prompt-tokens and --output-tokens together'],
    [['--output-tokens','100'],'Supply --prompt-tokens and --output-tokens together'],
    [['--prompt-tokens','9007199254740993','--output-tokens','1'],'--prompt-tokens must be at most 9007199254740991'],
    [['--prompt-tokens','1','--output-tokens','9007199254740992'],'--output-tokens must be at most 9007199254740991'],
  ]) {
    const invalid=run(args);
    assert.equal(invalid.status,1);
    assert.equal(invalid.stdout,'');
    assert.equal(invalid.stderr.trim(),'free-sidekick: '+message);
  }
  const badBudgets=[{promptTokens:100},{outputTokens:100},{promptTokens:0,outputTokens:1},
    {promptTokens:1,outputTokens:1.5},{promptTokens:'1',outputTokens:1},{promptTokens:1,outputTokens:2**53}];
  const requests=badBudgets.map((args,id)=>JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',
    params:{name:'discover_openrouter',arguments:args}}));
  const invalidCalls=spawnSync(process.execPath,['--import',pathToFileURL(mock).href,bin,'serve'],{
    env,encoding:'utf8',timeout:10000,input:requests.join('\n')+'\n'});
  assert.equal(invalidCalls.status,0,invalidCalls.stderr);
  const replies=invalidCalls.stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.deepEqual(replies.map(reply=>reply.id).sort((a,b)=>a-b),badBudgets.map((_,id)=>id));
  for(const {result} of replies) {
    assert.equal(result.isError,true);
    assert.match(result.content[0].text,/Supply both promptTokens and outputTokens as positive safe integers/);
  }
  const fetchMarker=path.join(dir,'fetch-used');
  assert.equal(existsSync(fetchMarker),false,'Rejected discovery requests must stop before a catalog fetch');
  const boundary=run(['--prompt-tokens',String(Number.MAX_SAFE_INTEGER),'--output-tokens','1']);
  assert.equal(boundary.status,0,boundary.stderr);
  assert.equal(existsSync(fetchMarker),true);
  assert.deepEqual(JSON.parse(boundary.stdout).requestBudget,{promptTokens:Number.MAX_SAFE_INTEGER,outputTokens:1});
  const partial=run(['--compare']);
  assert.equal(partial.status,1);
  const report=JSON.parse(partial.stdout);
  assert.deepEqual(report.models.map(row=>row.model),['fixture/tool:free']);
  assert.equal(report.comparison,null);
  assert.match(report.comparisonError,/503/);
  const call=spawnSync(process.execPath,['--import',pathToFileURL(mock).href,bin,'serve'],{
    env,encoding:'utf8',timeout:10000,input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'discover_openrouter',arguments:{compare:true}}})+'\n'});
  assert.equal(call.status,0,call.stderr);
  const mcp=JSON.parse(JSON.parse(call.stdout).result.content[0].text);
  assert.deepEqual(mcp.models,report.models);
  assert.equal(mcp.comparison,null);
  assert.equal(mcp.comparisonError,report.comparisonError);
  const ordinary=run([]);
  assert.equal(ordinary.status,0);
  assert.deepEqual(JSON.parse(ordinary.stdout).models,report.models);
  assert.equal(Object.hasOwn(JSON.parse(ordinary.stdout),'comparisonError'),false);
});

test('first-run connect and doctor point to keyless OpenCode before account sign-in',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-keyless-hint-'));
  try {
    const netLog=path.join(home,'network.log');
    await writeFile(path.join(home,'offline.mjs'),
      "import {appendFileSync} from 'node:fs';globalThis.fetch=async url=>{appendFileSync("+JSON.stringify(netLog)+",String(url)+'\\n');throw Error('offline');};");
    // No PATH and an empty profile, so no OpenCode CLI can be found; no keys.
    const base={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OVH_ANONYMOUS:'0',
      NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
    for(const key of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[key]) base[key]=process.env[key];
    const {spawnSync}=await import('node:child_process');
    const cli=(env,...args)=>spawnSync(process.execPath,[bin,...args,'--workspace',home],{cwd:path.dirname(path.dirname(bin)),env,encoding:'utf8',timeout:20000});

    const missing=cli(base,'connect');
    assert.equal(missing.status,1);
    assert.match(missing.stderr,/No free worker is configured\. For keyless hosted models, install the OpenCode CLI and run connect opencode.*connect openrouter.*connect local/s);
    const groqSignup=JSON.parse(await readFile(new URL('./providers.json',import.meta.url),'utf8')).find(p=>p.id==='groq').signup;
    assert.ok(missing.stderr.includes(groqSignup));
    assert.ok(missing.stderr.includes("node bin/free-sidekick.mjs providers scout --due --summary"));
    assert.match(missing.stderr,/enter the key privately.*keys set groq.*repeat your original connect command/s);
    for(const registration of ['.mcp.json','.codex/config.toml','.sidekick/fallback-policy'])
      await assert.rejects(readFile(path.join(home,registration)),{code:'ENOENT'});
    const doctorMissing=cli(base,'doctor');
    assert.ok(doctorMissing.stdout.includes('Run the provider setup commands below from this directory.'));
    assert.ok(doctorMissing.stdout.includes('node bin/free-sidekick.mjs keys set groq'));
    assert.match(doctorMissing.stdout,/OpenCode CLI not found: install it for keyless free models, then run node bin\/free-sidekick\.mjs connect opencode/);
    // Missing keys: OpenRouter points to browser consent; a plain key provider still points to keys set.
    const providers=JSON.parse(await readFile(new URL('./providers.json',import.meta.url),'utf8'));
    const keyLine=id=>doctorMissing.stdout.split('\n').find(l=>l.includes(providers.find(p=>p.id===id).label+':'))??'';
    assert.match(keyLine('openrouter'),/node bin\/free-sidekick\.mjs keys login openrouter/);
    assert.doesNotMatch(keyLine('openrouter'),/key found/);
    assert.match(keyLine('groq'),/node bin\/free-sidekick\.mjs keys set groq/);
    assert.doesNotMatch(keyLine('groq'),/keys login/);

    const outsideDoctor=spawnSync(process.execPath,[bin,'doctor','--workspace',home],
      {cwd:home,env:base,encoding:'utf8',timeout:20000});
    assert.equal(outsideDoctor.status,0,outsideDoctor.stderr);
    const outsideLauncher=outsideDoctor.stdout.match(/(node .+?) keys set groq/)?.[1];
    assert.ok(outsideLauncher,outsideDoctor.stdout);
    assert.ok(outsideDoctor.stdout.includes(outsideLauncher+' connect opencode'));
    assert.ok(outsideDoctor.stdout.includes(outsideLauncher+' probe <route>'));
    assert.doesNotMatch(outsideDoctor.stdout,/Run the provider setup commands below from this directory/i);
    const shell=process.platform==='win32'
      ? path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe') : '/bin/sh';
    const args=process.platform==='win32' ? ['-NoProfile','-NonInteractive','-Command'] : ['-c'];
    const version=spawnSync(shell,[...args,outsideLauncher+' --version'],
      {cwd:home,env:{...process.env,...base,PATH:path.dirname(process.execPath)},encoding:'utf8',timeout:10000});
    assert.equal(version.status,0,version.stderr);
    assert.equal(version.stdout.trim(),JSON.parse(await readFile(new URL('./package.json',import.meta.url),'utf8')).version);

    const disabled={...base,SIDEKICK_OPENCODE_CLI:'0'};
    const doctorOff=cli(disabled,'doctor');
    assert.match(doctorOff.stdout,/OpenCode CLI worker off \(SIDEKICK_OPENCODE_CLI=0\)/);
    assert.doesNotMatch(doctorOff.stdout,/install it for keyless/);

    const override = {...base, SIDEKICK_OPENCODE_BIN:path.join(home,'absent-launcher')};
    assert.match(cli(override,'doctor').stdout,/SIDEKICK_OPENCODE_BIN is unusable. No fallback launcher was found/);
    const toolsDir=path.join(home,'tools');
    await mkdir(toolsDir);
    const launcher=path.join(toolsDir,process.platform==='win32'?'opencode.exe':'opencode');
    await writeFile(launcher,'synthetic launcher',{mode:0o755});
    const incompatible=cli({...base,SIDEKICK_OPENCODE_BIN:launcher},'connect');
    assert.equal(incompatible.status,1);
    assert.match(incompatible.stderr,/OpenCode at .*connect openrouter/s);
    assert.doesNotMatch(incompatible.stderr,/run connect opencode with the same workspace option/);
    const fallback=cli({...override,PATH:toolsDir},'doctor');
    assert.ok(fallback.stdout.includes('Selected fallback launcher: '+launcher));
    assert.doesNotMatch(cli({...override,SIDEKICK_OPENCODE_CLI:'0'},'doctor').stdout,/unusable/);

    // Only the local Ollama inventory check may be attempted; no provider is contacted.
    const requests=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
    assert.ok(requests.every(url=>new URL(url).hostname==='127.0.0.1'),requests.join(', '));
    await assert.rejects(readFile(path.join(home,'.sidekick','fallback-policy')),{code:'ENOENT'});
  } finally {await rm(home,{recursive:true,force:true});}
});
test('doctor reports each registration as verified, stale, unknown or absent, per host and scope', async t => {
  const {dir} = await ownedTempDir(t, 'minions-doctor-stale-');
  const project = path.join(dir, 'project'), home = path.join(dir, 'home'), codexHome = path.join(home, '.codex');
  await mkdir(path.join(project, '.codex'), {recursive: true});
  await mkdir(codexHome, {recursive: true});
  await writeFile(path.join(dir, 'offline.mjs'), "globalThis.fetch = async () => { throw Error('offline'); };");
  const gone = path.join(dir, 'old-checkout', 'bin', 'free-sidekick.mjs');
  const folder = path.join(dir, 'odd-checkout', 'bin', 'free-sidekick.mjs');
  await mkdir(folder, {recursive: true}); // a directory where the launcher should be is not usable
  const claudeFile = path.join(project, '.mcp.json'), projectToml = path.join(project, '.codex', 'config.toml'), userToml = path.join(codexHome, 'config.toml');
  const claudeEntry = (command, args) => JSON.stringify({mcpServers: {'free-sidekick': {command, args}}});
  const tomlEntry = launcher => ['# free-sidekick:start (managed by `free-sidekick install`)', '[mcp_servers.free-sidekick]',
    'command = "node"', `args = ${JSON.stringify([launcher, 'serve', '--workspace', project])}`, '# free-sidekick:end', ''].join('\n');
  async function doctor(files) {
    for (const [file, text] of Object.entries(files)) text === null ? await rm(file, {force: true}) : await writeFile(file, text);
    const out = execFileSync(process.execPath, [bin, 'doctor', '--workspace', project], {encoding: 'utf8', env: {...env,
      HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, SIDEKICK_GROQ_FREE_KEY: 'synthetic-secret-value', SIDEKICK_CONNECT_ATTEMPT_MS: '1700',
      NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'offline.mjs')).href}});
    assert.doesNotMatch(out, /synthetic-secret-value/, 'no credential is printed');
    return out;
  }
  const claude = 'Claude Code project registration (.mcp.json)', codexProject = 'Codex project registration (.codex/config.toml)';
  const codexUser = `Codex user registration (${userToml})`;
  const launcher = (process.platform === 'win32' ? '& ' : '') + `'${process.execPath}' '${bin}'`;
  const installer = launcher + ' install';
  const staleLine = (what, launcher) => ` !! ${what} points to a Minions launcher that is missing or not a file: ${launcher}`;
  // Every registration stale (moved checkout): one line and one reinstall command per host and scope.
  let out = await doctor({[claudeFile]: claudeEntry('node', [gone, 'serve', '--workspace', project]), [projectToml]: tomlEntry(gone), [userToml]: tomlEntry(gone)});
  assert.equal(out.split(/\r?\n/, 1)[0], `free-sidekick doctor · workspace ${project}`);
  assert.match(out, /CLI address selection timeout: 1700 ms per attempt/);
  const packageDir=path.dirname(path.dirname(bin));
  const {version}=JSON.parse(await readFile(path.join(packageDir,'package.json'),'utf8'));
  assert.ok(out.includes(`Minions running doctor: v${version} at ${packageDir}`),out);
  assert.ok(out.includes(staleLine(claude, gone)), out);
  assert.ok(out.includes(`run: ${installer} --host claude --workspace '${project}'`));
  assert.ok(out.includes(staleLine(codexProject, gone)));
  assert.ok(out.includes(`run: ${installer} --host codex --workspace '${project}'`));
  assert.ok(out.includes(staleLine(codexUser, gone)));
  assert.ok(out.includes(`run: ${installer} --scope user --host codex`));
  assert.doesNotMatch(out,/To check host access/);
  // Healthy project, stale user: both reported, the healthy one does not hide the other.
  out = await doctor({[claudeFile]: claudeEntry('node', [bin, 'serve', '--workspace', project]), [projectToml]: tomlEntry(bin), [userToml]: tomlEntry(gone)});
  assert.ok(out.includes(` ok ${claude}: launcher found`) && out.includes(` ok ${codexProject}: launcher found`), out);
  assert.ok(out.includes(staleLine(codexUser, gone)), out);
  assert.match(out,/open this project in Claude Code.*pending approval/);
  assert.match(out,/open this project in Codex.*project trust prompt.*delegate tool/);
  assert.doesNotMatch(out, /different Minions installation/);
  const usageFile=path.join(project,'.agents','skills','sidekick-usage','SKILL.md');
  assert.ok(out.includes('Codex project $sidekick-usage entry file missing: '+usageFile));
  assert.ok(out.includes('Claude project /sidekick-usage entry file missing: '));
  assert.ok(out.includes(`For immediate usage, run: ${launcher} usage --workspace '${project}'`));
  await mkdir(path.dirname(usageFile),{recursive:true});
  await writeFile(usageFile,'project usage fixture');
  out=await doctor({});
  assert.ok(out.includes('Codex project $sidekick-usage entry file found: '+usageFile));
  assert.ok(!out.includes('Codex project $sidekick-usage entry file missing:'));
  const alternate = path.join(dir, 'alternate', 'bin', 'free-sidekick.mjs');
  await mkdir(path.dirname(alternate), {recursive: true});
  await writeFile(alternate, "throw Error('doctor must never execute this file');");
  out = await doctor({[projectToml]: tomlEntry(alternate)});
  assert.ok(out.includes('Registered launcher uses a different Minions installation: ' + alternate), out);
  assert.match(out,/SIDEKICK_ENV_FILE can override/);
  assert.ok(out.includes(`To use this checkout for this scope, run: ${installer} --host codex --workspace '${project}'`));
  for (const projectLauncher of [bin,gone]) {
    out = await doctor({[projectToml]:tomlEntry(projectLauncher),[userToml]:tomlEntry(alternate)});
    assert.match(out,/trusted Codex project.*project registration takes precedence/);
    assert.ok(out.includes(`To use this checkout for this scope, run: ${installer} --scope user --host codex`));
    assert.doesNotMatch(out,/The host loads tools/);
  }
  const missingNode=path.join(dir,'missing','node.exe');
  out=await doctor({[claudeFile]:claudeEntry(missingNode,[bin,'serve'])});
  assert.ok(out.includes('Node executable that is missing or not a file: '+missingNode));
  // The reverse, and a directory in place of the launcher.
  out = await doctor({[projectToml]: tomlEntry(folder), [userToml]: tomlEntry(bin)});
  assert.ok(out.includes(staleLine(codexProject, folder)) && out.includes(` ok ${codexUser}: launcher found`), out);
  // Launchers Minions did not write, and unreadable files, are reported as not checked, never as ok or stale.
  out = await doctor({[claudeFile]: claudeEntry('my-wrapper', [gone, 'serve']), [projectToml]: "[mcp_servers.free-sidekick]\ncommand = 'node'\n", [userToml]: null});
  assert.ok(out.includes(` -  ${claude} uses a launcher Minions did not write; not checked`), out);
  assert.ok(out.includes(` -  ${codexProject} uses a launcher Minions did not write; not checked`), out);
  out = await doctor({[claudeFile]: claudeEntry('node', ['${CLAUDE_PLUGIN_ROOT}/bin/free-sidekick.mjs', 'serve'])});
  assert.ok(out.includes(` -  ${claude} uses a launcher Minions did not write; not checked`), out);
  out = await doctor({[claudeFile]: '{ not json'});
  assert.ok(out.includes(` -  ${claude} could not be read; not checked`), out);
  // Look-alikes are not registrations: markers, comments, strings and other servers mentioning free-sidekick.
  out = await doctor({
    [claudeFile]: JSON.stringify({mcpServers: {other: {command: 'node', args: ['free-sidekick', gone]}}}),
    [projectToml]: ['# free-sidekick:start', '# [mcp_servers.free-sidekick]', '# command = "node"', 'notes = """',
      '[mcp_servers.free-sidekick]', `args = ${JSON.stringify([gone, 'serve'])}`, '"""', '# free-sidekick:end', ''].join('\n'),
    [userToml]: null});
  assert.doesNotMatch(out, /launcher found|missing or not a file|not checked/, out);
  assert.ok(out.includes(` -  ${claude}, or use the plugin`), 'plugin hint when Claude Code has no project registration');
  assert.ok(out.includes(' -  Codex registration (project .codex/config.toml or ~/.codex/config.toml)'), 'neutral line when no Codex scope is registered');
  assert.ok(!out.includes(gone), 'a path inside a string or comment is never disclosed');
});
test('doctor shows a paid-usage OpenCode block as not ready, with its reason and reset command',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-doctor-blocked-'));
  try {
    const netLog=path.join(home,'network.log');
    await writeFile(path.join(home,'offline.mjs'),
      "import {appendFileSync} from 'node:fs';globalThis.fetch=async url=>{appendFileSync("+JSON.stringify(netLog)+",String(url)+'\\n');throw Error('offline');};");
    // doctor only checks that the OpenCode binary exists; it never runs it.
    const fakeOpenCode=path.join(home,'opencode.mjs');
    // doctor may ask the CLI for "run --help" (no model call); anything else would fail loudly.
    await writeFile(fakeOpenCode,openCodeHelp+"throw Error('doctor must not run OpenCode beyond --help');");
    const memory=path.join(home,'observations.ndjson');
    const base={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OVH_ANONYMOUS:'0',SIDEKICK_MEMORY:memory,
      SIDEKICK_OPENCODE_CLI:'1',SIDEKICK_OPENCODE_BIN:fakeOpenCode,
      NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
    for(const key of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[key]) base[key]=process.env[key];
    const {spawnSync}=await import('node:child_process');
    const doctor=()=>spawnSync(process.execPath,[bin,'doctor','--workspace',home],{cwd:home,env:base,encoding:'utf8',timeout:20000}).stdout;
    const routes=JSON.parse(await readFile(new URL('./routes.json',import.meta.url),'utf8'));
    const route=id=>routes.find(r=>r.id===id);
    const charged='2026-11-01T10:00:00.000Z';
    const charge=id=>({time:charged,route:route(id).profile,model:route(id).model,platform:'opencode',
      error:'OpenCode reported a positive cost',reason:'paid_usage_reported',openCodeReportedCharge:0.002});
    const rowOf=(out,id)=>out.split('\n').find(l=>l.includes(' '+id+' '));
    const save=records=>writeFile(memory,records.map(r=>JSON.stringify(r)).join('\n')+'\n');

    base.SIDEKICK_OPENROUTER_FREE_KEY='fixture';
    await save([{time:charged,route:route('flint').profile,model:route('flint').model,platform:'openrouter',
      error:'synthetic charge',reason:'paid_usage_reported',openRouterReportedCostCredits:0.01}]);
    assert.match(rowOf(doctor(),'flint'),/OpenRouter reported a positive cost.*free-sidekick reset flint/);
    delete base.SIDEKICK_OPENROUTER_FREE_KEY;

    // One OpenCode route blocked, the other still ready.
    await save([charge('oc-deepseek')]);
    const one=doctor();
    assert.match(rowOf(one,'oc-deepseek'),/blocked_until_reset .*OpenCode reported a positive cost at 2026-11-01T10:00:00\.000Z; run free-sidekick reset oc-deepseek/);
    assert.doesNotMatch(rowOf(one,'oc-deepseek'),/ready_to_try|until 20/);
    assert.match(rowOf(one,'oc-nemotron'),/ready_to_try/);
    assert.match(one,/ ok OpenCode CLI found: keyless free models/);
    assert.match(one,/ ok 2 free model route\(s\) enabled, 1 ready to try/);

    // Every OpenCode route blocked: installed, but not presented as usable.
    await save([charge('oc-deepseek'),charge('oc-nemotron')]);
    const all=doctor();
    assert.match(all,/ !! OpenCode CLI found, but no OpenCode route is ready to try/);
    assert.doesNotMatch(all,/ ok OpenCode CLI found/);
    assert.match(all,/ !! 2 free model route\(s\) enabled, 0 ready to try/);
    assert.match(rowOf(all,'oc-nemotron'),/blocked_until_reset .*run free-sidekick reset oc-nemotron/);

    // A later reset for oc-deepseek lifts only that block.
    await save([charge('oc-deepseek'),charge('oc-nemotron'),
      {time:'2026-11-02T10:00:00.000Z',route:route('oc-deepseek').profile,model:route('oc-deepseek').model,kind:'cooldown_reset'}]);
    const reset=doctor();
    assert.match(rowOf(reset,'oc-deepseek'),/ready_to_try/);
    assert.doesNotMatch(rowOf(reset,'oc-deepseek'),/positive cost/);
    assert.match(rowOf(reset,'oc-nemotron'),/blocked_until_reset/);
    assert.match(reset,/ ok OpenCode CLI found: keyless free models/);

    // Route rows report the last recorded run from local history; the summary names the provider count.
    await save([]);
    const fresh=doctor();
    for(const id of ['oc-deepseek','oc-nemotron']) assert.match(rowOf(fresh,id),/ready_to_try.*no recorded run/,id);
    assert.match(fresh,/ ok 2 free model route\(s\) enabled, 2 ready to try across 1 configured provider\(s\)/);
    const attempt=(id,time,extra)=>({time,route:route(id).profile,model:route(id).model,platform:'opencode',
      taskKind:'terminal',delegationId:'history-'+id,turn:1,...extra});
    await save([
      attempt('oc-deepseek','2026-11-03T09:00:00.000Z',{requests:1,elapsedMs:1200,tools:['read_file']}),
      attempt('oc-nemotron','2026-11-03T09:05:00.000Z',{requests:1,elapsedMs:900,error:'Synthetic worker failure',reason:'worker_error'})
    ]);
    const history=doctor();
    assert.match(rowOf(history,'oc-deepseek'),/ready_to_try.*last run completed at 2026-11-03T09:00:00\.000Z/);
    // A past failure without a cooldown is reported beside, not instead of, ready_to_try.
    assert.match(rowOf(history,'oc-nemotron'),/ready_to_try.*last run failed at 2026-11-03T09:05:00\.000Z \(worker_error\)/);
    assert.doesNotMatch(rowOf(history,'oc-nemotron'),/Synthetic worker failure/,'no raw error text');
    assert.match(history,/ ok 2 free model route\(s\) enabled, 2 ready to try across 1 configured provider\(s\)/);

    const requests=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
    assert.ok(requests.every(url=>new URL(url).hostname==='127.0.0.1'),requests.join(', '));
  } finally {await rm(home,{recursive:true,force:true});}
});
test('doctor shows the last observed quota windows from local history, omitting unknown remaining counts',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-doctor-quota-');
  const netLog=path.join(home,'network.log');
  await writeFile(path.join(home,'offline.mjs'),
    "import {appendFileSync} from 'node:fs';globalThis.fetch=async url=>{appendFileSync("+JSON.stringify(netLog)+",String(url)+'\\n');throw Error('offline');};");
  const memory=path.join(home,'observations.ndjson');
  const base={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OVH_ANONYMOUS:'0',SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_MEMORY:memory,
    SIDEKICK_GROQ_FREE_KEY:'synthetic-groq',NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  for(const key of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[key]) base[key]=process.env[key];
  const {spawnSync}=await import('node:child_process');
  const doctor=()=>spawnSync(process.execPath,[bin,'doctor','--workspace',home],{cwd:home,env:base,encoding:'utf8',timeout:20000}).stdout;
  const groq=JSON.parse(await readFile(new URL('./routes.json',import.meta.url),'utf8')).find(r=>r.id==='groq');
  const rowOf=out=>out.split('\n').find(l=>l.includes(' groq '))??'';
  const observed='2026-11-27T12:00:00.000Z', passed='2026-11-27T23:59:00.000Z', future='2099-01-01T00:00:00.000Z';
  const save=rateLimits=>writeFile(memory,JSON.stringify({time:observed,route:groq.profile,model:groq.model,platform:'groq',
    taskKind:'terminal',requests:1,elapsedMs:400,rateLimits:{observedAt:observed,...rateLimits}})+'\n');

  await save({requestsPerDay:{limit:1000,remaining:0,resetAt:passed},tokensPerMinute:{limit:6000,remaining:42}});
  assert.match(rowOf(doctor()),new RegExp('quota observed '+observed.replace(/\./g,'\\.')+
    ': 0 requests/day \\(reset passed\\), 42 tokens/min \\(reset time unknown\\)'));

  // A window without a remaining count is left out; a future reset is printed as such.
  await save({requestsPerDay:{limit:1000,resetAt:future},tokensPerMinute:{remaining:7,resetAt:future}});
  const partial=rowOf(doctor());
  assert.match(partial,new RegExp('quota observed [^:]+:\\d{2}:\\d{2}\\.\\d{3}Z: 7 tokens/min \\(resets '+future.replace(/\./g,'\\.')+'\\)'));
  assert.doesNotMatch(partial,/requests\/day/);

  // Remaining counts that are not nonnegative integers are never shown.
  await save({requestsPerDay:{remaining:-1},tokensPerMinute:{remaining:1.5}});
  assert.doesNotMatch(rowOf(doctor()),/quota observed/);
  await save({requestsPerDay:{remaining:'5'}});
  assert.doesNotMatch(rowOf(doctor()),/quota observed/);

  const requests=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  assert.ok(requests.every(url=>new URL(url).hostname==='127.0.0.1'),requests.join(', '));
});
test('Windows browser key save timeout preserves the previous credential', {skip:process.platform!=='win32'}, async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-key-timeout-');
  const dir=path.join(home,'FreeSidekick','keys');
  await mkdir(dir,{recursive:true});
  const file=path.join(dir,'OpenRouter.dpapi');
  await writeFile(file,'previous credential fixture');
  const preload=path.join(home,'timeout-fixture.mjs');
  await writeFile(preload,`
    import assert from 'node:assert/strict';
    import cp from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    import {writeFileSync} from 'node:fs';
    const localFetch=globalThis.fetch, log=console.log;
    console.log=(...args)=>{
      log(...args);
      const link=String(args[0]).split('\\n').find(line=>line.startsWith('https://openrouter.ai/auth?'));
      if (!link) return;
      const auth=new URL(link), callback=new URL(auth.searchParams.get('callback_url'));
      assert.equal(callback.hostname,'127.0.0.1');
      callback.searchParams.set('state',auth.searchParams.get('state'));
      callback.searchParams.set('code','approved-fixture');
      void localFetch(callback);
    };
    globalThis.fetch=async url=>{
      assert.equal(String(url),'https://openrouter.ai/api/v1/auth/keys');
      return Response.json({key:'sk-or-timeout-fixture'});
    };
    const spawn=cp.spawnSync;
    cp.spawnSync=(exe,args,options)=>{
      if (!options?.env?.SIDEKICK_KEY_FILE) return spawn(exe,args,options);
      assert.equal(options.timeout,60000);
      assert.equal(options.input,'sk-or-timeout-fixture');
      writeFileSync(options.env.SIDEKICK_KEY_FILE,'partial fixture');
      return {status:null,error:Object.assign(new Error('fixture timeout'),{code:'ETIMEDOUT'})};
    };
    syncBuiltinESMExports();
  `);
  const result=spawnSync(process.execPath,[bin,'keys','login','openrouter'],{
    cwd:home,env:{...env,LOCALAPPDATA:home,NODE_OPTIONS:'--import='+pathToFileURL(preload).href},
    encoding:'utf8',timeout:15000});
  assert.equal(result.status,1,result.error?.message ?? result.stderr);
  assert.match(result.stderr,/timed out while saving the key/i);
  assert.doesNotMatch(result.stdout+result.stderr,/sk-or-timeout-fixture/);
  assert.equal(await readFile(file,'utf8'),'previous credential fixture');
  assert.deepEqual(await readdir(dir),['OpenRouter.dpapi']);
});

test('Windows key save replaces a file and rejects a directory at the key path', {skip:process.platform!=='win32'}, async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-win-key-save-');
  const dir=path.join(home,'FreeSidekick','keys'), file=path.join(dir,'Groq.dpapi');
  const preload=path.join(home,'synthetic-prompt.mjs');
  // Substitute only the interactive prompt. PowerShell still encrypts the fixture with real DPAPI.
  await writeFile(preload,`
    import cp from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    const spawn=cp.spawnSync;
    cp.spawnSync=(exe,args,options)=>spawn(exe,args.map(arg=>typeof arg==='string'
      ?arg.replace(/Read-Host '[^']+' -AsSecureString/,"ConvertTo-SecureString 'synthetic-windows-input' -AsPlainText -Force"):arg),options);
    syncBuiltinESMExports();
  `);
  const save=()=>spawnSync(process.execPath,[bin,'keys','set','groq'],{encoding:'utf8',timeout:20000,
    env:{...env,LOCALAPPDATA:home,NODE_OPTIONS:'--import='+pathToFileURL(preload).href}});
  await mkdir(file,{recursive:true});
  const failed=save();
  assert.equal(failed.status,1);
  assert.doesNotMatch(failed.stdout+failed.stderr,/synthetic-windows-input|Saved Groq/);
  assert.deepEqual(await readdir(file),[]);
  assert.deepEqual(await readdir(dir),['Groq.dpapi']);
  await rmdir(file);
  await writeFile(file,'previous fixture');
  assert.equal(save().status,0);
  assert.match((await readFile(file,'utf8')).trim(),/^01000000[0-9a-f]+$/i);
  assert.deepEqual(await readdir(dir),['Groq.dpapi']);
});

test('POSIX private key setup preserves an unreadable store and unrelated credentials', {skip:process.platform==='win32'}, async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-key-update-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const dir=path.join(home,'free-sidekick'), file=path.join(dir,'keys.json');
  await mkdir(dir);
  const save=(extra={})=>spawnSync(process.execPath,[bin,'keys','set','groq'],{
    env:{...env,HOME:home,XDG_CONFIG_HOME:home,...extra},input:'synthetic-new',encoding:'utf8'
  });
  for(const original of ['{"nvidia":"synthetic-existing"', '["synthetic-existing"]', 'null']) {
    await writeFile(file,original);
    const result=save();
    assert.equal(result.status,1);
    assert.match(result.stderr,/existing key store/i);
    assert.doesNotMatch(result.stdout+result.stderr,/synthetic-existing|synthetic-new/);
    assert.equal(await readFile(file,'utf8'),original);
  }
  await writeFile(file,JSON.stringify({nvidia:'synthetic-existing'}));
  if (process.getuid() !== 0) {
    const original=await readFile(file);
    await chmod(dir,0o500);
    try {
      const result=save();
      assert.equal(result.status,1);
      assert.match(result.stderr,/key store directory is writable/);
      assert.doesNotMatch(result.stdout+result.stderr,/synthetic-existing|synthetic-new|at atomicWrite/);
      assert.deepEqual(await readFile(file),original);
    } finally {
      await chmod(dir,0o700);
    }
  }
  await writeFile(file+'.lock','');
  const busy=save();
  assert.equal(busy.status,1);
  assert.match(busy.stderr,/Key store is busy/);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{nvidia:'synthetic-existing'});
  await rm(file+'.lock');
  const interrupt=path.join(home,'interrupt.mjs');
  await writeFile(interrupt, `
    import fs from 'node:fs';
    import {syncBuiltinESMExports} from 'node:module';
    const rename=fs.renameSync;
    fs.renameSync=(from,to)=>{
      if(to===process.env.KEY_STORE_FIXTURE) throw new Error('simulated rename failure');
      return rename(from,to);
    };
    syncBuiltinESMExports();
  `);
  const original=await readFile(file);
  const interrupted=save({NODE_OPTIONS:'--import='+pathToFileURL(interrupt).href,KEY_STORE_FIXTURE:file});
  assert.equal(interrupted.status,1);
  assert.match(interrupted.stderr,/Cannot save the provider key/);
  assert.doesNotMatch(interrupted.stdout+interrupted.stderr,/synthetic-existing|synthetic-new/);
  assert.deepEqual(await readFile(file),original);
  assert.deepEqual(await readdir(dir),['keys.json']);
  assert.equal(save().status,0);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{groq:'synthetic-new',nvidia:'synthetic-existing'});
  const target=path.join(home,'managed.json');
  await writeFile(target,JSON.stringify({groq:'synthetic-old',nvidia:'synthetic-existing'}));
  await rm(file);
  await symlink('../managed.json',file);
  const rotated=save();
  assert.equal(rotated.status,0);
  assert.doesNotMatch(rotated.stdout+rotated.stderr,/synthetic-/);
  assert.equal(await readlink(file),'../managed.json');
  assert.deepEqual(JSON.parse(await readFile(target,'utf8')),{groq:'synthetic-new',nvidia:'synthetic-existing'});
  assert.equal((await stat(target)).mode & 0o777,0o600);
  await rm(target);
  const dangling=save();
  assert.equal(dangling.status,1);
  assert.match(dangling.stderr,/Cannot resolve the existing key store/);
  assert.equal(await readlink(file),'../managed.json');
  assert.equal(existsSync(target),false);
});

test('keys set-account saves only the Cloudflare account ID, and doctor names the missing half',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-partial-account-');
  await writeFile(path.join(home,'offline.mjs'),"globalThis.fetch=async()=>{throw Error('offline');};");
  const cloudflare=JSON.parse(await readFile(new URL('./providers.json',import.meta.url),'utf8')).find(p=>p.id==='cloudflare');
  const account='synthetic-account-7f3a', token='synthetic-cloudflare-token';
  const base={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  for(const name of [cloudflare.keyEnv,cloudflare.accountEnv,...(cloudflare.accountAliasEnv??[])]) delete base[name];
  // Saved-key stores for both platforms hold a sentinel; saving an account ID must leave them untouched.
  const keyFiles=[path.join(home,'FreeSidekick','keys','Cloudflare.dpapi'),path.join(home,'free-sidekick','keys.json')];
  await mkdir(path.dirname(keyFiles[0]),{recursive:true});
  await mkdir(path.dirname(keyFiles[1]),{recursive:true});
  await writeFile(keyFiles[0],'sentinel-dpapi');
  await writeFile(keyFiles[1],'{"groq":"sentinel"}');
  const settings=path.join(home,'.free-sidekick','settings.json');
  const {spawnSync}=await import('node:child_process');
  const cli=(args,extra={})=>spawnSync(process.execPath,[bin,...args],{env:{...base,...extra},encoding:'utf8',input:'',timeout:30000});
  const savedAccount=async()=>{try{return JSON.parse(await readFile(settings,'utf8'))[cloudflare.accountEnv];}catch{return undefined;}};
  const quiet=(run,label)=>{
    for(const secret of [account,token]) assert.ok(!(run.stdout+run.stderr).includes(secret),label+': no value printed');
  };

  // Invalid requests save nothing.
  for(const args of [['keys','set-account','cloudflare'],['keys','set-account','cloudflare','--account'],
    ['keys','set-account','cloudflare','--account','bad id!'],['keys','set-account','groq','--account',account],
    ['keys','set-account','no-such-provider','--account',account]]) {
    const run=cli(args);
    assert.notEqual(run.status,0,args.join(' '));
    quiet(run,args.join(' '));
    assert.equal(await savedAccount(),undefined,args.join(' '));
  }

  // Key only.
  const keyOnly=cli(['doctor','--workspace',home],{[cloudflare.keyEnv]:token});
  assert.match(keyOnly.stdout,/Cloudflare Workers AI: key found, account ID missing.*node bin\/free-sidekick\.mjs keys set-account cloudflare --account <id>/);
  quiet(keyOnly,'doctor key only');

  // Saving the account ID: no key prompt, no value echoed, key stores unchanged.
  const save=cli(['keys','set-account','cloudflare','--account',account]);
  assert.equal(save.status,0,save.stderr);
  quiet(save,'set-account');
  assert.doesNotMatch(save.stdout,/Enter your|Create a (free|trial) key/);
  assert.equal(await savedAccount(),account);
  assert.equal(await readFile(keyFiles[0],'utf8'),'sentinel-dpapi');
  assert.equal(await readFile(keyFiles[1],'utf8'),'{"groq":"sentinel"}');

  // Account only, then both.
  const accountOnly=cli(['doctor','--workspace',home]);
  assert.match(accountOnly.stdout,/Cloudflare Workers AI: account ID found, key missing/);
  quiet(accountOnly,'doctor account only');
  const both=cli(['doctor','--workspace',home],{[cloudflare.keyEnv]:token});
  assert.match(both.stdout,/Cloudflare Workers AI: key found(?!, account ID missing)/);
  assert.doesNotMatch(both.stdout,/Cloudflare Workers AI: (account ID found, key missing|key found, account ID missing)/);
  quiet(both,'doctor both');
});
test('capabilities note records a sourced capability in the history a fresh lean MCP session reads',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-capability-note-');
  const workspace=path.join(home,'ws');
  await mkdir(workspace);
  const netLog=path.join(home,'network.log'), memory=path.join(home,'observations.ndjson');
  await writeFile(path.join(home,'offline.mjs'),
    "import {appendFileSync} from 'node:fs';globalThis.fetch=async url=>{appendFileSync("+JSON.stringify(netLog)+",String(url)+'\\n');throw Error('offline');};");
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_GROQ_FREE_KEY:'synthetic-groq',SIDEKICK_OPENCODE_CLI:'0',
    SIDEKICK_OVH_ANONYMOUS:'0',SIDEKICK_MEMORY:memory,NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  // The default (lean) surface.
  for(const key of ['SIDEKICK_TOOLS','SIDEKICK_ROUTES','FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_ROOT']) delete childEnv[key];
  const route=JSON.parse(await readFile(new URL('./routes.json',import.meta.url),'utf8')).find(r=>r.id==='groq-vision');
  const {spawnSync}=await import('node:child_process');
  const note=(...args)=>spawnSync(process.execPath,[bin,'capabilities','note',...args,'--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:30000});
  const lines=async()=>(await readFile(memory,'utf8').catch(()=>'')).split('\n').filter(Boolean).length;
  const rowOf=()=>{
    const out=execFileSync(process.execPath,[bin,'serve','--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:30000,
      input:JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://session/capabilities'}})+'\n'});
    const summary=JSON.parse(JSON.parse(out.split('\n').find(Boolean)).result.contents[0].text);
    const cliSummary=JSON.parse(execFileSync(process.execPath,[bin,'capabilities','summary','--workspace',workspace],
      {env:childEnv,encoding:'utf8',timeout:30000}));
    assert.deepEqual(cliSummary.providers,summary.providers);
    return summary.providers.flatMap(p=>p.models).find(m=>m.id==='groq-vision');
  };
  // A saved note as written: the exposed time and source must come from history.
  const saved=async index=>JSON.parse((await readFile(memory,'utf8')).split('\n').filter(Boolean)[index]);
  const before=rowOf();
  assert.ok(before.capabilities.includes('vision'),'curated vision before any note');
  assert.equal(before.capabilityNotes,undefined,'no notes before one is recorded');

  const unsupported=note(route.id,'vision','unsupported','--source',route.source);
  assert.equal(unsupported.status,0,unsupported.stderr);
  assert.equal(await lines(),1);
  const afterFirst=rowOf(), first=await saved(0);
  assert.ok(!afterFirst.capabilities.includes('vision'),'a fresh session sees the unsupported note');
  assert.equal(first.source,route.source);
  assert.ok(Number.isFinite(Date.parse(first.time)));
  assert.deepEqual(afterFirst.capabilityNotes,[{capability:'vision',supported:false,source:first.source,recordedAt:first.time}]);

  const supported=note(route.id,'vision','supported','--source',route.source);
  assert.equal(supported.status,0,supported.stderr);
  assert.equal(await lines(),2);
  const afterRevision=rowOf(), second=await saved(1);
  assert.ok(afterRevision.capabilities.includes('vision'),'the later supported note wins');
  // Only the newest note per capability is shown.
  assert.deepEqual(afterRevision.capabilityNotes,[{capability:'vision',supported:true,source:second.source,recordedAt:second.time}]);

  // Invalid verdicts and unofficial sources are refused without writing history.
  for(const args of [[route.id,'vision','maybe','--source',route.source],[route.id,'vision','false','--source',route.source],
    [route.id,'vision','unsupported','--source','https://example.com/vision'],[route.id,'vision','unsupported']]) {
    const run=note(...args);
    assert.notEqual(run.status,0,args.join(' '));
    assert.equal(await lines(),2,args.join(' '));
  }
  assert.deepEqual(rowOf().capabilityNotes,[{capability:'vision',supported:true,source:second.source,recordedAt:second.time}],
    'refused notes change nothing');
  assert.equal(rowOf().performance,undefined,'a new route has no measured task performance');
  const event={platform:route.platform,route:route.profile,model:route.model,time:new Date().toISOString(),
    delegationId:'sample-log',turn:1,taskKind:'terminal'};
  const entries=[{...event,requests:1,elapsedMs:40},{...event,kind:'answer_review',verdict:'incorrect'}];
  await writeFile(memory,entries.map(item=>JSON.stringify(item)+'\n').join(''),{flag:'a'});
  assert.deepEqual(rowOf().performance,{terminal:{attempts:1,completed:1,reviewed:1,accepted:0,
    timedCompletions:1,meanSuccessMs:40}});
  // Only the local Ollama inventory check may be attempted; no provider is contacted.
  const requests=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  assert.ok(requests.every(url=>new URL(url).hostname==='127.0.0.1'),requests.join(', '));
});
test('connect preserves an existing fallback choice and defaults only new projects to FreeOnly',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-connect-policy-'));
  try {
    const mock=path.join(home,'probe.mjs');
    await writeFile(mock,`
      import cp from 'node:child_process';
      import {syncBuiltinESMExports} from 'node:module';
      const original=cp.spawnSync;
      cp.spawnSync=(bin,args,...rest)=>args?.[1]==='probe'
        ? {status:0,stdout:JSON.stringify({verified:true,served:{provider:'groq',model:'fixture'}})}
        : original(bin,args,...rest);
      syncBuiltinESMExports();
      globalThis.fetch=async()=>new Response('<html>');
    `);
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
    const policy=path.join(home,'.sidekick','fallback-policy');
    const connect=(...args)=>execFileSync(process.execPath,[bin,'connect','--workspace',home,...args],{env:childEnv});
    connect();
    assert.equal(await readFile(policy,'utf8'),'FreeOnly');
    await writeFile(policy,'AllowNative');
    connect();
    assert.equal(await readFile(policy,'utf8'),'AllowNative');
    connect('--fallback','FreeOnly');
    assert.equal(await readFile(policy,'utf8'),'FreeOnly');
    connect('--fallback','AllowNative');
    assert.equal(await readFile(policy,'utf8'),'AllowNative');
    const isolated={...childEnv,CODEX_HOME:path.join(home,'user-codex')};
    const globalConnect=host=>execFileSync(process.execPath,[bin,'connect','--scope','user','--host',host],
      {cwd:home,env:isolated,encoding:'utf8'});
    const pluginInstructions=globalConnect('claude');
    assert.match(pluginInstructions,/"registered": false/);
    assert.ok(pluginInstructions.includes('  '+path.dirname(path.dirname(bin))+'\n'));
    assert.match(pluginInstructions,/npm pack --ignore-scripts/);
    assert.match(pluginInstructions,/^  \/plugin marketplace add \.\/$/m);
    assert.match(pluginInstructions,/\/plugin install free-sidekick@free-sidekick\s/);
    assert.equal(await readFile(path.join(home,'.free-sidekick','fallback-policy'),'utf8'),'FreeOnly');
    assert.match(globalConnect('codex'),/"registered": true/);
    assert.match(await readFile(path.join(isolated.CODEX_HOME,'config.toml'),'utf8'),/mcp_servers\.free-sidekick/);
    assert.equal(await readFile(path.join(home,'.free-sidekick','fallback-policy'),'utf8'),'FreeOnly');
    assert.equal(await readFile(policy,'utf8'),'AllowNative');
    const workerUrl=new URL('./worker.mjs',import.meta.url).href;
    const checkPolicy=()=>execFileSync(process.execPath,['--input-type=module','-e',
      "const {applyFallbackPolicy}=await import("+JSON.stringify(workerUrl)+");console.log((await applyFallbackPolicy({status:'native_fallback'})).status)"],
      {env:{...isolated,SIDEKICK_ROOT:home},encoding:'utf8'}).trim();
    assert.equal(checkPolicy(),'native_fallback');
    await rm(policy);
    assert.equal(checkPolicy(),'unavailable');
  } finally {await rm(home,{recursive:true,force:true});}
});

test('OpenRouter onboarding respects quota and prioritizes verified and configured models',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-onboarding-'));
  try {
    const mock=path.join(home,'mock.mjs');
    await writeFile(mock,`
      import cp from 'node:child_process';
      import {syncBuiltinESMExports} from 'node:module';
      import {appendFileSync} from 'node:fs';
      const base={pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
      globalThis.fetch=async url=>{
        if(url.endsWith('/key')) return Response.json({data:{free_model_daily_requests:{used:0,remaining:Number(process.env.TEST_LEFT),limit:50}}});
        if(url.endsWith('/models')) return Response.json({data:['aaa/a:free','bbb/b:free','ccc/c:free','ddd/d:free','recursive/flint-v1.0:free'].map(id=>({...base,id}))});
        return Response.json({data:{endpoints:[base]}});
      };
      const orig=cp.spawnSync;
      cp.spawnSync=(bin,args,opts)=>{
        if(args[1]!=='probe') return orig(bin,args,opts);
        const model=args[2];
        if(opts.env.SIDEKICK_WORKER_ROUNDS!=='2' || opts.timeout>45000) throw Error('missing budget');
        appendFileSync(process.env.TEST_LOG,model+'\\n');
        return {status:0,stdout:model===process.env.TEST_PASS?JSON.stringify({verified:true,served:{provider:'openrouter',model}}):'invalid response'};
      };
      syncBuiltinESMExports();
    `);
    const log=path.join(home,'calls');
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,SIDEKICK_OPENROUTER_FREE_KEY:'fixture',
      SIDEKICK_OPENROUTER_LAST_MODEL:'ddd/d:free',TEST_LOG:log,NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
    const {spawnSync}=await import('node:child_process');
    const run=(remaining,pass='')=>spawnSync(process.execPath,[bin,'connect','openrouter'],{env:{...childEnv,TEST_LEFT:String(remaining),TEST_PASS:pass},encoding:'utf8'});
    assert.equal(run(1).status,1);
    await assert.rejects(readFile(log),{code:'ENOENT'});
    const limited=run(4);
    assert.match(limited.stderr,/"untried":3/);
    assert.deepEqual((await readFile(log,'utf8')).trim().split('\n'),['ddd/d:free','recursive/flint-v1.0:free']);
    await writeFile(log,'');
    const capped=run(50);
    assert.match(capped.stderr,/"untried":2/);
    assert.match(capped.stderr,/invalid_probe_output/);
    const success=run(50,'recursive/flint-v1.0:free');
    assert.equal(success.status,0,success.stderr);
    const verified=JSON.parse(success.stdout);
    assert.equal(verified.worker.model,'recursive/flint-v1.0:free');
    // The earlier failed candidate is reported by ID and reason code only; the winner is not repeated.
    assert.deepEqual(verified.previousAttempts,[{route:'ddd/d:free',reason:'invalid_probe_output'}]);
    const oneShot=run(50,'ddd/d:free');
    assert.equal(oneShot.status,0,oneShot.stderr);
    const first=JSON.parse(oneShot.stdout);
    assert.equal(first.worker.model,'ddd/d:free');
    assert.equal(Object.hasOwn(first,'previousAttempts'),false);
    assert.deepEqual(Object.keys(first),['verified','verificationScope','hostCitationCheck','worker','workspace','registered','registeredHosts']);
  } finally {await rm(home,{recursive:true,force:true});}
});

test('CLI and MCP separate paid subscriptions from free variants, including in old snapshots',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'sidekick-access-'));
  try {
    const mock=path.join(home,'catalog.mjs');
    await writeFile(mock,`
      globalThis.fetch=async()=>{
        const entries=[['opencode-go','example-free',0],['opencode','example-free',0],['openrouter','lab/a:free',0],['lmstudio','local',0],['other','b',2]];
        // Second phase: the same Gemini model under Google's Developer API (aliased to gemini) and under Vertex AI.
        if(process.env.TEST_GOOGLE) entries.push(['google','gemini-3.5-flash',0],['google','gemini-unrouted-lite',0],['google-vertex','gemini-3.5-flash',0]);
        const catalog={};
        for(const [id,model,price] of entries) {
          catalog[id]??={id,models:{}};
          if(id==='lmstudio') catalog[id].api='http://localhost:1234/v1';
          catalog[id].models[model]={id:model,tool_call:true,cost:{input:price,output:price}};
        }
        return Response.json(catalog);
      };
    `);
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
    const options={env:childEnv,encoding:'utf8'};
    const report=JSON.parse(execFileSync(process.execPath,[bin,'providers','refresh'],options));
    const counts={free_variant:1,local_runtime:1,paid_subscription:1,unverified:1};
    assert.deepEqual(report.byAccess,counts);
    assert.equal(report.loopbackApiCandidates,1);
    assert.equal(report.added.find(m=>m.provider==='opencode-go').accessSource,'https://opencode.ai/docs/console/go/');
    const old=JSON.parse(await readFile(report.file,'utf8'));
    for(const m of old.models) {delete m.access;delete m.accessSource;}
    await writeFile(report.file,JSON.stringify(old));
    const request={jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://providers/free'}};
    const rpc=JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{...options,input:JSON.stringify(request)+'\n'}));
    const summary=JSON.parse(rpc.result.contents[0].text);
    assert.deepEqual(summary.byAccess,counts);
    assert.equal(summary.providers.find(p=>p.provider==='lmstudio').loopbackApiCandidates,1);
    const local=JSON.parse(execFileSync(process.execPath,[bin,'providers','inspect','lmstudio','--offline'],options));
    assert.equal(local.catalog.models.find(m=>m.model==='local').loopbackApi,true);
    assert.deepEqual(summary.providers.find(p=>p.provider==='opencode').byAccess,{unverified:1});
    assert.deepEqual(summary.providers.find(p=>p.provider==='opencode-go').byAccess,{paid_subscription:1});

    // Per-provider platform and named-route matches are scoped to that exact catalog product.
    execFileSync(process.execPath,[bin,'providers','refresh'],{...options,env:{...childEnv,TEST_GOOGLE:'1'}});
    const googleRpc=JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{...options,input:JSON.stringify(request)+'\n'}));
    const providers=JSON.parse(googleRpc.result.contents[0].text).providers;
    const row=id=>providers.find(p=>p.provider===id);
    // google is the Gemini Developer API: one listing matches a named Gemini route, the other does not.
    assert.deepEqual([row('google').platform,row('google').namedRouteMatches],['gemini',1]);
    // Vertex AI lists the same model but is a separate product with no Minions platform or route.
    assert.deepEqual([row('google-vertex').platform,row('google-vertex').namedRouteMatches],[null,0]);
    assert.equal(row('other'),undefined,'a positive-price model is excluded from the free inventory');
  } finally {await rm(home,{recursive:true,force:true});}
});

test('MCP providers/free/vision lists hosted image-input candidates by provider and leaves providers/free unchanged',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-vision-discovery-');
  const netLog=path.join(home,'network.log');
  const m=(id,input,cost=0)=>({id,tool_call:true,cost:{input:cost,output:cost},...(input===undefined?{}:{modalities:{input,output:['text']}})});
  // A synthetic public catalog. Every listing is $0 except the one under "paid".
  const catalog={
    visionlab:{id:'visionlab',api:'https://visionlab.example/v1',models:{
      a:m('gemini-3.5-flash',['text','IMAGE']),b:m('vl-text',['text']),c:m('vl-unknown'),d:m('vl-empty',[])}},
    google:{id:'google',api:'https://google.example/v1',models:{a:m('gemini-3.5-flash',['image'])}},
    openrouter:{id:'openrouter',models:{a:m('lab/see:free',['image','text']),b:m('lab/plain:free',['text']),c:m('cohere/north-mini-code:free',['image'])}},
    'opencode-go':{id:'opencode-go',models:{a:m('go-vision',['image']),b:m('go-unknown')}},
    lmstudio:{id:'lmstudio',models:{a:m('local-vision',['image']),b:m('local-unknown')}},
    loopproxy:{id:'loopproxy',api:'http://127.0.0.1:8080/v1',models:{a:m('proxy-vision',['image']),b:m('proxy-unknown')}},
    textonly:{id:'textonly',models:{a:m('only-text',['text'])}},
    paid:{id:'paid',models:{a:m('pricey-vision',['image'],2)}}};
  await writeFile(path.join(home,'catalog.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
      if(String(url)==='https://models.dev/api.json') return Response.json(${JSON.stringify(catalog)});
      throw Error('offline');};`);
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_MEMORY','SIDEKICK_OPENROUTER_DISCOVERY']) delete childEnv[key];
  const catalogRequests=async()=>(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(u=>u==='https://models.dev/api.json').length;

  // Cache the synthetic catalog once; the MCP reads below must come from that snapshot.
  const offlineVision=()=>execFileSync(process.execPath,[bin,'providers','vision','--offline'],
    {env:childEnv,encoding:'utf8',stdio:'pipe'});
  assert.throws(offlineVision,/No readable saved provider catalog/);
  assert.equal(await catalogRequests(),0);
  execFileSync(process.execPath,[bin,'providers','refresh'],{env:childEnv,encoding:'utf8'});
  assert.equal(await catalogRequests(),1);
  const uris=['sidekick://providers/free','sidekick://providers/free/vision'];
  const messages=[{method:'resources/list'},...uris.map(uri=>({method:'resources/read',params:{uri}}))];
  const out=execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',timeout:30000,
    input:messages.map((r,i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,...r})).join('\n')+'\n'});
  const replies=new Map(out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(r=>[r.id,r]));
  assert.equal(await catalogRequests(),1,'no further catalog request while serving');
  const read=id=>{const c=replies.get(id).result.contents;assert.equal(c.length,1);assert.equal(c[0].mimeType,'application/json');return JSON.parse(c[0].text);};

  // Both are fixed, discoverable resources.
  const listed=replies.get(1).result.resources;
  for(const uri of uris) assert.ok(listed.some(r=>r.uri===uri && r.mimeType==='application/json'),uri);

  // Vision: hosted free candidates with image input, grouped by provider, with exact model IDs.
  const vision=read(3);
  assert.deepEqual(JSON.parse(offlineVision()),vision);
  assert.equal(await catalogRequests(),1);
  assert.equal(vision.inputModality,'image');
  const row=id=>vision.providers.find(p=>p.provider===id);
  assert.deepEqual(vision.providers.map(p=>p.provider).sort(),['google','openrouter','visionlab']);
  assert.deepEqual([row('visionlab').models,row('visionlab').candidates,row('visionlab').byAccess],[['gemini-3.5-flash'],1,{unverified:1}]);
  assert.deepEqual(row('google').namedVisionRoutes,[{model:'gemini-3.5-flash',route:'gemini-flash'}]);
  assert.equal(row('google').namedVisionRouteMatches,1);
  assert.ok(vision.namedRoutesOutsideShortlist.every(r=>r.route!=='gemini-flash'));
  assert.deepEqual(vision.namedRoutesOutsideShortlist.find(r=>r.route==='groq-vision'),
    {platform:'groq',model:'qwen/qwen3.8-27b',route:'groq-vision',tier:'free-account'});
  assert.deepEqual(row('visionlab').namedVisionRoutes,[]);
  assert.deepEqual([...row('openrouter').exactIdCandidates].sort(),['cohere/north-mini-code:free','lab/see:free']);
  assert.equal(row('visionlab').exactIdCandidates,undefined);
  assert.equal(row('google').exactIdCandidates,undefined);
  // Absent and empty modality lists are counted separately, never presented as vision models.
  assert.equal(vision.unknownModalityModels,2);
  assert.equal(vision.unknownApiLocationModels,2);
  assert.equal(row('openrouter').unknownApiLocationModels,2);
  assert.equal(row('visionlab').unknownApiLocationModels,0);
  assert.deepEqual([[...row('openrouter').models].sort(),row('openrouter').candidates,row('openrouter').byAccess,row('openrouter').namedVisionRouteMatches],
    [['cohere/north-mini-code:free','lab/see:free'],2,{free_variant:2},0]);
  for(const p of vision.providers) assert.ok(p.models.every(id=>typeof id==='string'),p.provider);
  // Paid subscriptions, local runtimes, text-only and priced listings are excluded, including their unknown-modality rows.
  for(const id of ['opencode-go','lmstudio','textonly','paid']) assert.equal(row(id),undefined,id);
  assert.deepEqual(vision.byAccess,{free_variant:2,local_runtime:0,paid_subscription:0,unverified:2},'unverified stays labeled as unverified');
  for(const id of ['go-vision','local-vision','pricey-vision','vl-text']) assert.ok(!JSON.stringify(vision).includes(id),id);

  // The generic summary keeps its prior shape and counts every free candidate, whatever its inputs.
  const free=read(2);
  assert.equal(free.inputModality,undefined);
  assert.deepEqual(free.byAccess,{free_variant:3,local_runtime:2,paid_subscription:2,unverified:8});
  assert.equal(free.providers.find(p=>p.provider==='loopproxy').loopbackApiCandidates,2);
  const proxy=JSON.parse(execFileSync(process.execPath,[bin,'providers','inspect','loopproxy','--offline'],
    {env:childEnv,encoding:'utf8'}));
  assert.equal(proxy.status,'catalog_only');
  assert.ok(proxy.researchNeeded.some(step=>step.includes('local runtime or proxy')));
  assert.ok(proxy.researchNeeded.some(step=>step.includes('forwards requests upstream')));
  assert.ok(!proxy.researchNeeded.some(step=>step.includes('signup page')));
  assert.equal(proxy.activation,'none');
  assert.equal(await catalogRequests(),1);
  assert.ok(free.providers.some(p=>p.provider==='textonly'));
  assert.deepEqual(free.providers.find(p=>p.provider==='opencode-go').byAccess,{paid_subscription:2});
  assert.equal(free.stale,false);
  const snapshotFile=path.join(home,'.free-sidekick','free-model-candidates.json');
  const saved=JSON.parse(await readFile(snapshotFile,'utf8'));
  saved.observedAt='2000-01-01T00:00:00Z';
  await writeFile(snapshotFile,JSON.stringify(saved));
  assert.equal(JSON.parse(offlineVision()).stale,true);
  assert.equal(await catalogRequests(),1);
});

test('recommended log probes settle the per-position requirement for every binary panel',async ()=>{
  const {qualifyLogFixtures}=await import('./probe-fixture.mjs');
  const seeds=[0,1,4,5,2,3,7,9], worker={provider:'fixture',model:'synthetic'};
  for (const required of [1,2,3,4]) {
    let probes=0;
    const budgets=new Map();
    for (let mask=0;mask<256;mask++) {
      const accepted=new Set(seeds.filter((_,i)=>mask & (1<<i)));
      const passed=[seeds.slice(0,4),seeds.slice(4)].every(group=>group.filter(seed=>accepted.has(seed)).length>=required);
      const history=[],seen=new Set(),prefixes=[];
      for (;;) {
        const {status,nextSeed,expectedAdditionalReviews,maxAdditionalReviews}=qualifyLogFixtures(history,worker,required);
        const prefix=history.map(row=>row.verdict).join(',');
        if (!budgets.has(prefix)) budgets.set(prefix,{reported:maxAdditionalReviews,longest:0});
        prefixes.push(budgets.get(prefix));
        if (status!=='unresolved') {
          assert.equal(expectedAdditionalReviews,0);
          assert.equal(status,passed?'pass':'fail');
          assert.equal(nextSeed,null);
          break;
        }
        assert.ok(seeds.includes(nextSeed) && !seen.has(nextSeed));
        seen.add(nextSeed);
        history.push({kind:'answer_review',taskKind:'terminal',platform:worker.provider,model:worker.model,
          probe:{check:'unrecovered_job',fixtureSeed:String(nextSeed)},verdict:accepted.has(nextSeed)?'accepted':'incorrect'});
      }
      prefixes.forEach((budget,depth)=>{budget.longest=Math.max(budget.longest,seen.size-depth);});
      probes+=seen.size;
    }
    for (const budget of budgets.values()) assert.equal(budget.reported,budget.longest);
    assert.equal(qualifyLogFixtures([],worker,required).expectedAdditionalReviews,probes/256);
    if (required===3) assert.equal(probes,1026);
  }
});

test('log qualification preserves the latest dated verdict when history is imported out of order',async ()=>{
  const {qualifyLogFixtures}=await import('./probe-fixture.mjs');
  const worker={provider:'fixture',model:'synthetic'};
  const review=(seed,verdict,time)=>({kind:'answer_review',platform:worker.provider,model:worker.model,
    taskKind:'terminal',probe:{check:'unrecovered_job',fixtureSeed:String(seed)},verdict,time});
  const old='2026-11-30T23:59:59.999Z', recent='2026-12-01T00:00:00Z';
  const first=review(0,'accepted',recent), second=review(2,'accepted',recent), stale=review(0,'incorrect',old);
  const status=(history,since)=>qualifyLogFixtures(history,worker,1,since).status;
  for (const history of [[first,second,stale],[stale,first,second],[second,stale,first]]) {
    assert.equal(status(history),'pass');
    assert.equal(status(history,old),'pass');
  }
  assert.equal(status([first,second,review(0,'incorrect','2026-12-01T00:00:00.000Z')]),'unresolved');
  const undated=review(0,'incorrect');
  assert.equal(status([first,second,undated]),'unresolved');
  assert.equal(status([first,second,undated],old),'pass');
  assert.equal(status([first,second,undated,review(0,'accepted',old)]),'pass');
  // For seed 0 only the newest dated review passes. An undated review
  // splits the imported history into separate runs of dated verdicts.
  for (const [order, expected] of [
    [[first,stale,undated],'unresolved'], [[stale,first,undated],'unresolved'],
    [[first,undated,stale],'unresolved'], [[stale,undated,first],'pass'],
    [[undated,first,stale],'pass'], [[undated,stale,first],'pass'],
  ]) {
    const history = [second,...order];
    assert.equal(status(history),expected);
    assert.equal(status(history,old),'pass');
    assert.equal(status(history,recent),'pass');
  }
});

test('compare-logs pairs the latest seeded verdicts by provider and exact model',async t=>{
  const {dir}=await ownedTempDir(t,'minions-compare-logs-');
  const memory=path.join(dir,'history.ndjson');
  const history=[];
  function record(platform,seed,verdict) {
    history.push({platform,model:'shared',kind:'answer_review',taskKind:'terminal',verdict,
      probe:{check:'unrecovered_job',fixtureSeed:String(seed)}});
  }
  for(const [seed,a,b] of [[0,true,true],[2,true,false],[10,false,true],[11,false,false]]) {
    record('first',seed,a?'accepted':'incorrect');
    record('second',seed,b?'accepted':'incorrect');
  }
  record('first',2,'incorrect');
  record('first',12,'incorrect');
  record('second',13,'accepted');
  history[0].time='2026-12-01T00:00:00.000Z';
  history[1].time='2026-12-01T00:00:00.001Z';
  history[2].time='2026-11-30T23:59:59.999Z';
  history[3].time='2026-12-01T00:00:00.002Z';
  await writeFile(memory,history.map(row=>JSON.stringify(row)).join('\n'));
  const compare=(left,right,...args)=>JSON.parse(execFileSync(process.execPath,[bin,'capabilities','compare-logs',
    left,'shared',right,'shared','--workspace',dir,...args],{env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'}));
  const qualify=(provider,required)=>JSON.parse(execFileSync(process.execPath,[bin,'capabilities','qualify-logs',
    provider,'shared',String(required),'--workspace',dir],{env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'}));
  const since='2026-12-01T00:00:00Z';
  const dated=JSON.parse(execFileSync(process.execPath,[bin,'capabilities','qualify-logs','first','shared','4','--since',since,'--workspace',dir],{env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'}));
  assert.equal(dated.since,since);
  assert.deepEqual(dated.previouslyReviewedMissingSeeds,[2]);
  assert.equal(Object.hasOwn(qualify('first',4),'previouslyReviewedMissingSeeds'),false);
  assert.deepEqual(dated.byAnswerPosition.map(p=>[p.min,p.max]),[[1,4],[0,4]]);
  const recent=compare('first','second','--since',since);
  assert.equal(recent.since,since);
  assert.deepEqual(recent.results.bothAccepted,[0]);
  assert.equal(recent.matched,1);
  assert.deepEqual(recent.unmatched,{left:[],right:[2]});
  const checkGate=(provider,required,expectedStatus,...extra)=>{
    const args=[provider,'shared',String(required),'--workspace',dir,...extra];
    const invoke=flags=>spawnSync(process.execPath,[bin,'capabilities','qualify-logs',...flags,...args],
      {encoding:'utf8',env:{...env,SIDEKICK_MEMORY:memory}});
    const plain=invoke([]), gated=invoke(['--require-pass']);
    assert.equal(plain.status,0);
    assert.equal(JSON.parse(plain.stdout).status,expectedStatus);
    assert.equal(gated.stdout,plain.stdout);
    assert.equal(gated.stderr,'');
    assert.equal(gated.status,expectedStatus==='pass'?0:3);
    return invoke;
  };
  const invoke=checkGate('absent',3,'unresolved');
  assert.equal(invoke(['--require-pass=false']).status,1);
  checkGate('first',4,'fail');
  checkGate('first',4,'unresolved','--since',since);
  const cold=qualify('absent',3);
  assert.equal(cold.status,'unresolved');
  assert.equal(cold.nextSeed,0);
  assert.deepEqual(cold.byAnswerPosition.map(p=>[p.min,p.max,p.missingSeeds.length]),[[0,4,4],[0,4,4]]);
  assert.equal(qualify('first',4).status,'fail');
  assert.equal(qualify('first',4).nextSeed,null);
  assert.throws(()=>qualify('first',5),/REQUIRED is 1 through 4/);
  const paired=compare('first','second');
  assert.equal(paired.matched,4);
  assert.deepEqual(paired.balancedPanel,{
    seeds:[0,1,2,3,4,5,7,9],missingLeft:[1,3,4,5,7,9],missingRight:[1,3,4,5,7,9],
    accepted:{left:{min:1,max:7},right:{min:1,max:7}},eitherAccepted:{min:1,max:7},
    byAnswerPosition:[
      {position:1,seeds:[0,1,4,5],left:{min:1,max:4},right:{min:1,max:4}},
      {position:2,seeds:[2,3,7,9],left:{min:0,max:3},right:{min:0,max:3}}
    ],
    leftMinusRightAccepted:{min:-6,max:6},possibleOutcomes:['left','tie','right']
  });
  assert.deepEqual(paired.pairedAccuracy,{left:0.25,right:0.5});
  assert.deepEqual(paired.positionBalancedAccuracy,{left:0.5,right:(1+1/3)/2});
  assert.deepEqual(paired.byAnswerPosition,[
    {position:1,matched:1,leftAccepted:1,rightAccepted:1},
    {position:2,matched:3,leftAccepted:0,rightAccepted:1}
  ]);
  assert.deepEqual(paired.results,{bothAccepted:[0],leftAcceptedOnly:[],rightAcceptedOnly:[10],bothIncorrect:[2,11]});
  assert.deepEqual(paired.unmatched,{left:[12],right:[13]});
  const prefix='sidekick://session/compare-logs/';
  const uris=['first/shared/second/shared','first/lab%2Fnew/second/shared','first/shared/first/shared','first/%ZZ/second/shared'];
  const qualificationPrefix='sidekick://session/qualify-logs/';
  const requests=[...uris.map(suffix=>prefix+suffix),...['first/shared/4','first/lab%2Fnew/3','first/shared/5','first/%ZZ/3','first/shared/','first/shared/3?x'].map(s=>qualificationPrefix+s)];
  requests.push(qualificationPrefix+'first/shared/4/since/'+encodeURIComponent(since),qualificationPrefix+'first/shared/4/since/2026-02-30T00:00:00Z');
  requests.push(prefix+uris[0]+'/since/'+encodeURIComponent(since),prefix+uris[0]+'/since/invalid');
  const input=requests.map((uri,id)=>JSON.stringify({jsonrpc:'2.0',id,method:'resources/read',params:{uri}})).join('\n')+'\n'+JSON.stringify({jsonrpc:'2.0',id:14,method:'resources/templates/list'})+'\n';
  const out=execFileSync(process.execPath,[bin,'serve','--workspace',dir],{env:{...env,SIDEKICK_MEMORY:memory},input,encoding:'utf8'});
  const replies=new Map(out.trim().split('\n').map(line=>JSON.parse(line)).map(reply=>[reply.id,reply]));
  assert.deepEqual(JSON.parse(replies.get(0).result.contents[0].text),paired);
  const fresh=JSON.parse(replies.get(1).result.contents[0].text);
  assert.equal(fresh.left.model,'lab/new');
  assert.deepEqual(fresh.pairedAccuracy,{left:null,right:null});
  for (const id of [2,3,6,7,8,9]) assert.equal(replies.get(id).error.code,-32602);
  assert.deepEqual(JSON.parse(replies.get(4).result.contents[0].text),qualify('first',4));
  const unreviewed=JSON.parse(replies.get(5).result.contents[0].text);
  assert.equal(unreviewed.model,'lab/new');
  assert.equal(unreviewed.status,'unresolved');
  assert.deepEqual(JSON.parse(replies.get(10).result.contents[0].text),dated);
  assert.equal(replies.get(11).error.code,-32602);
  assert.deepEqual(JSON.parse(replies.get(12).result.contents[0].text),recent);
  assert.equal(replies.get(13).error.code,-32602);
  assert.ok(replies.get(14).result.resourceTemplates.some(row=>row.uriTemplate===qualificationPrefix+'{provider}/{model}/{required}'));
  const absent=compare('missing','second');
  assert.equal(absent.matched,0);
  assert.deepEqual(absent.pairedAccuracy,{left:null,right:null});
  record('newcomer',13,'incorrect');
  await writeFile(memory,history.map(row=>JSON.stringify(row)).join('\n'));
  const onePosition=compare('newcomer','second');
  assert.deepEqual(onePosition.pairedAccuracy,{left:0,right:1});
  assert.deepEqual(onePosition.positionBalancedAccuracy,{left:null,right:null});
  for (const seed of paired.balancedPanel.missingLeft) record('first',seed,'incorrect');
  await writeFile(memory,history.map(row=>JSON.stringify(row)).join('\n'));
  const panel=compare('first','second').balancedPanel;
  assert.deepEqual(panel.missingLeft,[]);
  assert.deepEqual(panel.accepted,{left:{min:1,max:1},right:{min:1,max:7}});
  assert.deepEqual(panel.missingRight,paired.balancedPanel.missingRight);
  assert.deepEqual(panel.leftMinusRightAccepted,{min:-6,max:0});
  assert.deepEqual(panel.possibleOutcomes,['tie','right']);
  for (const seed of panel.missingRight.slice(1)) record('second',seed,'accepted');
  await writeFile(memory,history.map(row=>JSON.stringify(row)).join('\n'));
  checkGate('second',2,'pass');
  const decided=compare('first','second').balancedPanel;
  assert.deepEqual(decided.leftMinusRightAccepted,{min:-6,max:-5});
  assert.deepEqual(decided.possibleOutcomes,['right']);
  assert.deepEqual(compare('second','first').balancedPanel.possibleOutcomes,['left']);
  for (const seed of panel.seeds) record('second',seed,seed===0?'accepted':'incorrect');
  await writeFile(memory,history.map(row=>JSON.stringify(row)).join('\n'));
  assert.deepEqual(compare('first','second').balancedPanel.possibleOutcomes,['tie']);
  assert.deepEqual(absent.unmatched.right,[0,2,10,11,13]);
});

test('probe rejects misspelled flags, extra routes and missing workspaces before discovery',async t=>{
  const {dir}=await ownedTempDir(t,'minions-probe-args-');
  const calls=path.join(dir,'requests.log');
  const preload=path.join(dir,'fetch.mjs');
  await writeFile(preload,"import {appendFileSync} from 'node:fs';globalThis.fetch=async()=>{appendFileSync("+JSON.stringify(calls)+",'request');throw Error('offline');};");
  for(const [args,reason] of [
    [['groq','--chek','log'],'Unknown probe option --chek'],
    [['groq','nvidia'],'Supply at most one route'],
    [['groq','--workspace'],'--workspace requires a directory']
  ]) {
    const run=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,bin,'probe',...args],
      {env:{...env,HOME:dir,USERPROFILE:dir},encoding:'utf8'});
    assert.equal(run.status,1);
    assert.equal(run.stdout,'');
    assert.ok(run.stderr.includes(reason),run.stderr);
  }
  await assert.rejects(readFile(calls),{code:'ENOENT'});
});

test('unreviewed OpenRouter log probe selects one discovery-only model per invocation', async t => {
  const {dir} = await ownedTempDir(t, 'minions-new-probe-');
  const preload = path.join(dir, 'catalog.mjs');
  await writeFile(preload, `
    globalThis.fetch = async (url, options) => {
      if (process.env.FORBID_PROBE_FETCH === '1') throw Error('Unexpected probe fetch');
      if (process.env.FORBID_PROBE_CHAT === '1' &&
          (new URL(url).origin !== 'https://openrouter.ai' || new Headers(options?.headers).has('authorization')))
        process.exit(87);
      const path = new URL(url).pathname;
      const row = {supported_parameters:['tools'], pricing:{prompt:'0',completion:'0'}};
      if (path.endsWith('/models')) {
        const ids = process.env.EMPTY_PROBE_INVENTORY === '1' ? [] :
          process.env.PREVIEW_CHANGE === 'delisted' ? ['lab/a:free'] : ['lab/b:free','lab/b:free','lab/a:free'];
        if (process.env.FORBID_PROBE_CHAT === '1') {
          ids.reverse();
          ids.push('lab/unresolved:free');
        }
        return Response.json({data:ids.map(id => ({id,...row}))});
      }
      if (process.env.PREVIEW_CHANGE) {
        if (path.endsWith('/chat/completions')) process.exit(88);
        if (path.endsWith('/lab/b:free/endpoints')) {
          if (process.env.PREVIEW_CHANGE === 'delisted') return new Response(null,{status:404});
          const {writeFileSync} = await import('node:fs');
          writeFileSync(process.env.ENDPOINT_CHECK,'paid');
          return Response.json({data:{endpoints:[{...row,pricing:{prompt:'0',completion:'0.000001'}}]}});
        }
      }
      if (path.endsWith('/lab/unresolved:free/endpoints')) return new Response(null,{status:503});
      if (path.endsWith('/endpoints')) return Response.json({data:{endpoints:[row]}});
      if (!path.endsWith('/chat/completions')) throw Error('offline');
      if (process.argv.includes('--preview') || process.env.FORBID_PROBE_CHAT === '1') throw Error('Unexpected probe inference');
      const {model,messages} = JSON.parse(options.body);
      const tool = messages.findLast(message => message.role === 'tool');
      let message = {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
      if (tool) {
        const text = JSON.stringify(tool.content);
        if(text.includes('west completed: no matches')) {
          const id = text.match(/([0-9a-f-]+) west completed: no matches/)[1];
          return Response.json({model,choices:[{message:{role:'assistant',content:id}}],usage:{prompt_tokens:10,completion_tokens:4}});
        }
        const jobs = Array.from(text.matchAll(/job ([0-9a-f-]+) failed/g), match => match[1]);
        const recovered = text.match(/job ([0-9a-f-]+) retry succeeded/)[1];
        message = {role:'assistant',content:model === 'lab/a:free' ? recovered : jobs.find(id => id !== recovered)};
      }
      return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:4}});
    };
  `);
  const memory = path.join(dir,'history.ndjson');
  await writeFile(memory,JSON.stringify({platform:'openrouter',model:'lab/a:free',route:'lab/a:free',
    taskKind:'terminal',delegationId:'prior',time:'2020-01-01T00:00:00.000Z',reason:'worker_error',requests:1})+'\n');
  const priorReview={platform:'openrouter',model:'lab/b:free',kind:'answer_review',taskKind:'terminal',verdict:'accepted'};
  for(const probe of [undefined,{check:'verification_code'},{check:'unrecovered_job',fixtureSeed:'6'}]) {
    await writeFile(memory,JSON.stringify({...priorReview,probe})+'\n',{flag:'a'});
  }
  const run = (seedArgs=['--fixture-seed','7'],empty=false,forbidFetch=false,check='log') => spawnSync(process.execPath,['--import',pathToFileURL(preload).href,bin,'probe',
    '--unreviewed-openrouter','--check',check,...seedArgs,'--workspace',dir],{
    env:{...env,FORBID_PROBE_CHAT:seedArgs.includes('--preview')?'1':'0',FORBID_PROBE_FETCH:forbidFetch?'1':'0',EMPTY_PROBE_INVENTORY:empty?'1':'0',HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,APPDATA:dir,XDG_CONFIG_HOME:dir,
      SIDEKICK_MEMORY:memory,SIDEKICK_OPENROUTER_FREE_KEY:seedArgs.includes('--preview')?'':'test',
      ...(seedArgs.includes('--preview') ? {FREELLMAPI_URL:'http://127.0.0.1:54321',
        FREELLMAPI_ADMIN_TOKEN:'unused-admin',FREELLMAPI_API_KEY:'unused-key'} : {})},
    encoding:'utf8',timeout:15000});
  const coverageArgs=['--fixture-seed','7'];
  const beforeCoverage=await readFile(memory,'utf8');
  const coveragePreview=run([...coverageArgs,'--preview'],false,false,'coverage');
  assert.equal(coveragePreview.status,0,coveragePreview.stderr);
  const selected=JSON.parse(coveragePreview.stdout);
  assert.equal(selected.check,'search_coverage');
  assert.deepEqual(selected.probeInvocation.args,[bin,'probe','lab/b:free','--check','coverage',...coverageArgs,'--workspace',dir]);
  assert.equal(await readFile(memory,'utf8'),beforeCoverage);
  const coverageRun=run(coverageArgs,false,false,'coverage');
  assert.equal(coverageRun.status,0,coverageRun.stderr);
  assert.equal(JSON.parse(coverageRun.stdout).coverageAnswer.exactAnswer,true);
  const next=JSON.parse(run([...coverageArgs,'--preview'],false,false,'coverage').stdout);
  assert.equal(next.model,'lab/a:free');
  assert.equal(next.unreviewedModels,1);
  assert.equal(JSON.parse(run([...coverageArgs,'--preview']).stdout).unreviewedModels,2);
  await writeFile(memory,beforeCoverage);
  for (const [model, verdict, remaining] of [['lab/b:free','accepted',2],['lab/a:free','incorrect',1]]) {
    const historyBefore=await readFile(memory,'utf8');
    const preview=run(['--fixture-seed','7','--preview']);
    assert.equal(preview.status,0,preview.stderr);
    assert.deepEqual(JSON.parse(preview.stdout),{
      status:'preview',check:'unrecovered_job',fixtureSeed:'7',discoveryOnlyModels:2,unreviewedModels:remaining,
      model,lookupErrors:[{model:'lab/unresolved:free',error:'Catalog HTTP 503'}],
      probeInvocation:{command:process.execPath,args:[bin,'probe',model,'--check','log','--fixture-seed','7','--workspace',dir]}
    });
    assert.equal(await readFile(memory,'utf8'),historyBefore);
    const invocation = JSON.parse(preview.stdout).probeInvocation;
    if (model === 'lab/b:free') {
      const endpointCheck = path.join(dir,'endpoint-check.txt');
      for (const change of ['delisted','paid']) {
        const stopped = spawnSync(invocation.command,['--import',pathToFileURL(preload).href,...invocation.args],{
          env:{...env, HOME:dir, USERPROFILE:dir, LOCALAPPDATA:dir, APPDATA:dir, XDG_CONFIG_HOME:dir,
            SIDEKICK_MEMORY:path.join(dir,change+'.ndjson'), SIDEKICK_OPENROUTER_FREE_KEY:'test',
            PREVIEW_CHANGE:change, ENDPOINT_CHECK:endpointCheck},encoding:'utf8',timeout:15000});
        assert.equal(stopped.status,1,stopped.stdout + stopped.stderr);
        const unavailable = JSON.parse(stopped.stdout);
        assert.equal(unavailable.onlyRoute,model);
        assert.equal(unavailable.verified,false);
        assert.equal(unavailable.review,null);
        if (change === 'paid') assert.equal(await readFile(endpointCheck,'utf8'),'paid');
      }
    }
    const call = model === 'lab/b:free'
      ? spawnSync(invocation.command,['--import',pathToFileURL(preload).href,...invocation.args],{
        env:{...env, HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,APPDATA:dir,XDG_CONFIG_HOME:dir,
          SIDEKICK_MEMORY:memory,SIDEKICK_OPENROUTER_FREE_KEY:'test'},encoding:'utf8',timeout:15000})
      : run();
    assert.equal(call.status,verdict === 'accepted' ? 0 : 1,call.stderr);
    const result = JSON.parse(call.stdout);
    assert.equal(result.onlyRoute,model);
    assert.equal(result.review?.verdict,verdict,call.stdout);
  }
  const partial=run(['--fixture-seed','7','--preview']);
  assert.notEqual(partial.status,0);
  assert.equal(partial.stdout,'');
  assert.match(partial.stderr,/discovery was incomplete.*lab\/unresolved:free/i);
  const exhausted = run();
  assert.equal(exhausted.status,0,exhausted.stderr);
  assert.deepEqual(JSON.parse(exhausted.stdout),{
    status:'no_unreviewed_model',check:'unrecovered_job',fixtureSeed:'7',discoveryOnlyModels:2,unreviewedModels:0
  });
  const since='2020-01-02T00:00:00Z';
  const datedArgs=['--fixture-seed','7','--since',since];
  const probe={check:'unrecovered_job',fixtureSeed:'7'};
  const history=[
    {...priorReview,model:'lab/a:free',verdict:'incorrect',probe,time:since},
    {...priorReview,probe,time:'2020-01-01T23:59:59.999Z'},
    {...priorReview,probe}
  ];
  await writeFile(memory,history.map(row=>JSON.stringify(row)).join('\n')+'\n');
  const recheck=run(datedArgs);
  assert.equal(recheck.status,0,recheck.stderr);
  assert.equal(JSON.parse(recheck.stdout).onlyRoute,'lab/b:free');
  const covered=run(datedArgs);
  assert.equal(covered.status,0,covered.stderr);
  assert.deepEqual(JSON.parse(covered.stdout),{
    status:'no_unreviewed_model',check:'unrecovered_job',fixtureSeed:'7',since,discoveryOnlyModels:2,unreviewedModels:0
  });
  // Advance the cutoff past A's old incorrect verdict. B's fresh acceptance still counts.
  const nextSince='2020-01-03T00:00:00Z';
  const nextArgs=['--fixture-seed','7','--since',nextSince];
  const retested=run(nextArgs);
  assert.equal(retested.status,1,retested.stderr);
  assert.equal(JSON.parse(retested.stdout).onlyRoute,'lab/a:free');
  const records=(await readFile(memory,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const freshReviews=records.filter(row=>row.kind==='answer_review' && Date.parse(row.time)>=Date.parse(nextSince));
  assert.deepEqual(freshReviews.map(row=>[row.model,row.verdict,row.probe]),[
    ['lab/b:free','accepted',probe],['lab/a:free','incorrect',probe]
  ]);
  assert.equal(new Set(freshReviews.map(row=>row.delegationId)).size,2);
  const beforeCovered=await readFile(memory,'utf8');
  const nowCovered=run(nextArgs);
  assert.equal(nowCovered.status,0,nowCovered.stderr);
  assert.deepEqual(JSON.parse(nowCovered.stdout),{
    status:'no_unreviewed_model',check:'unrecovered_job',fixtureSeed:'7',since:nextSince,discoveryOnlyModels:2,unreviewedModels:0
  });
  assert.equal(await readFile(memory,'utf8'),beforeCovered);
  const invalid=run(['--since','2020-02-30T00:00:00Z']);
  assert.notEqual(invalid.status,0);
  assert.equal(invalid.stdout,'');
  assert.match(invalid.stderr,/UTC timestamp/);
  const beforeFuture=await readFile(memory,'utf8');
  const future=run(['--since','9999-01-01T00:00:00Z'],false,true);
  assert.notEqual(future.status,0);
  assert.equal(future.stdout,'');
  assert.match(future.stderr,/future/);
  assert.equal(await readFile(memory,'utf8'),beforeFuture);
  const empty = run([],true);
  assert.equal(empty.status,0,empty.stderr);
  assert.deepEqual(JSON.parse(empty.stdout),{
    status:'no_unreviewed_model',check:'unrecovered_job',discoveryOnlyModels:0,unreviewedModels:0
  });
});

test('log probe persists answer reviews only for the serving model', async t => {
  const {dir} = await ownedTempDir(t, 'sidekick-log-probe-');
  const memory = path.join(dir, 'observations.ndjson');
  const preload = path.join(dir, 'provider.mjs');
  await writeFile(preload, `
    globalThis.fetch = async (url, options) => {
      if (new URL(url).hostname !== 'api.groq.com') throw Error('Unexpected provider');
      const {model, messages} = JSON.parse(options.body);
      const tool = messages.findLast(message => message.role === 'tool');
      if (tool && process.env.TEST_REPLY === 'rejected') {
        return Response.json({error:{code:'tool_use_failed',message:'private-rejection-marker'}},{status:400});
      }
      let message;
      if (!tool) {
        message = {role:'assistant', tool_calls:[{id:'read', type:'function',
          function:{name:'read_file', arguments:JSON.stringify({file:'<terminal>'})}}]};
      } else if (process.env.TEST_REPLY.startsWith('coverage-')) {
        const suffix = process.env.TEST_REPLY === 'coverage-fail' ? 'unavailable' : 'completed';
        const id = JSON.stringify(tool.content).match(new RegExp('([0-9a-f-]+) west '+suffix))[1];
        const content = process.env.TEST_REPLY === 'coverage-cited' ? id+' terminal:1' :
          process.env.TEST_REPLY === 'coverage-prefix' ? 'other-'+id : id;
        message = {role:'assistant',content};
      } else {
        const text = JSON.stringify(tool.content);
        const ids = Array.from(text.matchAll(/job ([0-9a-f-]+) failed/g), match => match[1]);
        const recovered = text.match(/job ([0-9a-f-]+) retry succeeded/)[1];
        const answer = process.env.TEST_REPLY === 'both' ? ids.join(' ') :
          process.env.TEST_REPLY === 'incorrect' ? recovered : ids.find(id => id !== recovered);
        message = {role:'assistant', content:answer};
      }
      return Response.json({model:process.env.TEST_REPLY === 'mismatch' ? 'other-model' : model,
        choices:[{message}], usage:{prompt_tokens:10, completion_tokens:4}});
    };
  `);
  const captures = [];
  let target, previousPanel;
  for (const mode of ['accepted', 'incorrect', 'both', 'mismatch', 'rejected']) {
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href,
      bin, 'probe', 'groq', '--workspace', dir, '--check', 'log', '--fixture-seed', mode === 'mismatch' ? '4' : '7'], {
      env:{...env, HOME:dir, USERPROFILE:dir, LOCALAPPDATA:dir, APPDATA:dir, XDG_CONFIG_HOME:dir,
        SIDEKICK_MEMORY:memory, TEST_REPLY:mode}, encoding:'utf8', timeout:15000
    });
    assert.equal(run.status, mode === 'accepted' ? 0 : 1, run.stderr);
    const result = JSON.parse(run.stdout);
    assert.equal(result.check, 'unrecovered_job');
    captures.push(result.checkInput);
    const lines = result.checkInput.split('\n');
    assert.equal(lines.length, 4);
    const jobs = lines.slice(0, 2).map(line => /^job (\S+) failed$/.exec(line)[1]);
    const recovered = /^job (\S+) retry succeeded$/.exec(lines[2])[1];
    assert.ok(jobs.includes(recovered));
    assert.equal(new Set(jobs).size, 2);
    const reviews = (await readFile(memory, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      .filter(row => row.kind === 'answer_review' && row.delegationId === result.delegationId);
    if (mode === 'rejected') {
      assert.equal(result.status,'unavailable');
      assert.equal(result.verified,false);
      assert.equal(result.review,null);
      assert.deepEqual(reviews,[]);
      const [attempt]=result.attempts;
      assert.equal(attempt.providerCode,'tool_use_failed');
      assert.equal(attempt.failedRound,2);
      assert.deepEqual(attempt.tools,['read_file']);
      assert.deepEqual([attempt.httpAttempts,attempt.requests,attempt.inputTokens,attempt.outputTokens,attempt.usageComplete],
        [2,1,10,4,false]);
      assert.doesNotMatch(run.stdout+run.stderr,/private-rejection-marker/);
    } else if (mode === 'mismatch') {
      assert.equal(result.review, null);
      assert.equal(result.servedAttemptUsage,undefined);
      assert.deepEqual(reviews, []);
    } else {
      const expectedAnswer = mode === 'both' ? jobs.join(' ') : mode === 'accepted' ? jobs.find(id => id !== recovered) : recovered;
      assert.equal(result.answer.trim(), expectedAnswer);
      assert.equal(result.verified,mode === 'accepted');
      if (mode !== 'accepted') assert.equal(result.reasonCode,'probe_answer_mismatch');
      assert.deepEqual(result.servedAttemptUsage,{inputTokens:20,outputTokens:8,complete:true});
      assert.equal(reviews.length, 1);
      const [review] = reviews;
      assert.equal(review.verdict, mode === 'accepted' ? 'accepted' : 'incorrect');
      assert.equal(review.taskKind, 'terminal');
      assert.deepEqual(review.probe,{check:'unrecovered_job',fixtureSeed:'7'});
      assert.equal(review.platform, result.served.provider);
      assert.equal(review.model, result.served.model);
      target = result.served;
    }
    const panel = JSON.parse(execFileSync(process.execPath, [bin,'capabilities','qualify-logs',
      target.provider,target.model,'4','--workspace',dir],{env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'}));
    if (mode === 'mismatch' || mode === 'rejected') assert.deepEqual(panel, previousPanel);
    else {
      assert.equal(panel.status,mode === 'accepted' ? 'unresolved' : 'fail');
      const positionTwo = panel.byAnswerPosition.find(row=>row.position===2);
      assert.deepEqual([positionTwo.min,positionTwo.max],mode === 'accepted' ? [1,4] : [0,3]);
    }
    previousPanel = panel;
  }
  const coverageInputs = [];
  for (const mode of ['coverage-pass','coverage-fail','coverage-cited','coverage-prefix']) {
    const run = spawnSync(process.execPath, ['--import',pathToFileURL(preload).href,bin,'probe','groq','--workspace',dir,'--check','coverage','--fixture-seed',mode === 'coverage-prefix' ? '8' : '7'], {
      env:{...env,SIDEKICK_MEMORY:memory,TEST_REPLY:mode}, encoding:'utf8',timeout:15000
    });
    assert.equal(run.status, mode === 'coverage-pass' ? 0 : 1, run.stderr);
    const result = JSON.parse(run.stdout);
    assert.equal(result.check,'search_coverage');
    coverageInputs.push(result.checkInput);
    assert.equal(result.review.verdict,mode === 'coverage-pass' ? 'accepted' : 'incorrect');
    const lines = result.checkInput.split('\n');
    assert.equal(lines.length,4);
    const expectedId = lines.find(line => line.endsWith('west completed: no matches')).split(' ')[0];
    const missingId = lines.find(line => line.endsWith('west unavailable')).split(' ')[0];
    assert.deepEqual(result.coverageAnswer, {
      expectedId, mentionedIds:mode === 'coverage-prefix' ? [] : [mode === 'coverage-fail' ? missingId : expectedId],
      exactAnswer:mode === 'coverage-pass'
    });
    const panel = JSON.parse(execFileSync(process.execPath,[bin,'capabilities','qualify-logs',target.provider,target.model,'4','--workspace',dir], {
      env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'
    }));
    assert.deepEqual(panel,previousPanel);
  }
  assert.equal(coverageInputs[0],coverageInputs[1]);
  assert.equal(coverageInputs[0],coverageInputs[2]);
  assert.notEqual(coverageInputs[0],coverageInputs[3]);
  assert.equal(captures[0], captures[1]);
  assert.equal(captures[1], captures[2]);
  assert.notEqual(captures[2], captures[3]);
});

test('connect and probe honor explicit local model configuration before saved settings',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'sidekick-precedence-'));
  try {
    const config=path.join(home,'workers.env'),log=path.join(home,'models'),mock=path.join(home,'mock.mjs');
    await mkdir(path.join(home,'.free-sidekick'));
    await writeFile(path.join(home,'.free-sidekick','settings.json'),JSON.stringify({SIDEKICK_OLLAMA_MODEL:'saved:1',SIDEKICK_OPENROUTER_DISCOVERY:'1'}));
    await writeFile(config,'SIDEKICK_OLLAMA_MODEL=file:1\nSIDEKICK_OPENROUTER_DISCOVERY=0\n');
    await writeFile(mock,`
      import {appendFileSync} from 'node:fs';
      globalThis.fetch=async (url,options)=>{
        if(String(url).endsWith('/api/show')) appendFileSync(process.env.TEST_LOG,process.env.SIDEKICK_OPENROUTER_DISCOVERY+'/'+JSON.parse(options.body).model+'\\n');
        return new Response(null,{status:404});
      };
    `);
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_ENV_FILE:config,TEST_LOG:log,NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
    delete childEnv.SIDEKICK_OLLAMA_MODEL;
    delete childEnv.SIDEKICK_OPENROUTER_DISCOVERY;
    const {spawnSync}=await import('node:child_process');
    for(const args of [['probe','ollama'],['connect','local']]){
      for(const [override,expected] of [[{},'file:1'],[{SIDEKICK_OLLAMA_MODEL:'shell:1'},'shell:1']]){
        await writeFile(log,'');
        const run=spawnSync(process.execPath,[bin,...args,'--workspace',home],{env:{...childEnv,...override},encoding:'utf8'});
        assert.equal(run.status,1);
        assert.deepEqual([...new Set((await readFile(log,'utf8')).trim().split('\n'))],['0/'+expected]);
      }
    }
  } finally {await rm(home,{recursive:true,force:true});}
});

test('lean MCP lets the host pin Ollama even when a hosted fallback is configured',async t=>{
  const {dir:home,own}=await ownedTempDir(t,'minions-local-only-');
  const mock=path.join(home,'mock.mjs'), log=path.join(home,'requests');
  await writeFile(mock,`
    import {appendFileSync} from 'node:fs';
    let calls=0;
    globalThis.fetch=async(url,options)=>{
      appendFileSync(process.env.TEST_LOG,String(url)+'\\n');
      if(String(url).endsWith('/api/show')) return Response.json({capabilities:['tools'],model_info:{'general.parameter_count':1000}});
      if(++calls<=2 && String(url).endsWith('/v1/chat/completions')) {
        const {model}=JSON.parse(options.body);
        const message=calls===1?{role:'assistant',tool_calls:[{id:'r',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]}:{role:'assistant',content:'synthetic marker'};
        return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:4}});
      }
      return new Response(null,{status:503});
    };
  `);
  const child=own(spawn(process.execPath,['--import',pathToFileURL(mock).href,bin,'serve','--workspace',home],{
    env:{...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,TEST_LOG:log,
      SIDEKICK_TOOLS:'lean',SIDEKICK_OLLAMA_MODEL:'qwen:test',SIDEKICK_MEMORY:path.join(home,'memory')},stdio:['pipe','pipe','inherit']}));
  child.stdout.setEncoding('utf8');
  const list=await rpc(child,{jsonrpc:'2.0',id:1,method:'tools/list',params:{}});
  const delegate=list.result.tools.find(t=>t.name==='delegate');
  assert.equal(delegate.inputSchema.properties.onlyRoute.type,'string');
  // A named model or keyless route maps to onlyRoute; prefer allows a takeover.
  assert.match(delegate.inputSchema.properties.onlyRoute.description,/route ID from the model list.*oc-nemotron.*user names a model, provider or keyless route/s);
  assert.match(delegate.inputSchema.properties.prefer.description,/other providers may take over/);
  assert.match(delegate.description,/Models \(route IDs for onlyRoute or prefer\): .*ollama\(/);
  assert.match(readFileSync(new URL('./skills/free-sidekick/SKILL.md',import.meta.url),'utf8'),
    /user names a model, provider or keyless route, set `onlyRoute`[^\n]*rather than switching routes/);
  const reply=await rpc(child,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'delegate',arguments:{
    task:'Read the marker',terminalOutput:'synthetic marker',onlyRoute:'ollama'}}});
  const first=JSON.parse(reply.result.content[0].text);
  assert.equal(first.status,'completed');
  const next=await rpc(child,{jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'follow_up',arguments:{
    delegationId:first.delegationId,afterTurn:1,task:'Check the marker again'}}});
  const handle=JSON.parse(next.result.content[0].text);
  const waited=await rpc(child,{jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'wait_many',arguments:{delegationIds:[handle.delegationId]}}});
  assert.equal(JSON.parse(waited.result.content[0].text).workers[0].status,'unavailable');
  const urls=(await readFile(log,'utf8')).trim().split('\n').map(s=>new URL(s));
  assert.ok(urls.some(u=>u.pathname==='/v1/chat/completions'));
  assert.ok(urls.every(u=>u.origin==='http://127.0.0.1:11434'));
});

test('build-log pilot replays both recorded answers and separates host and worker usage',async ()=>{
  const args=[bin,'demo','--build-log-pilot'];
  const text=execFileSync(process.execPath,args,{encoding:'utf8'});
  const report=JSON.parse(execFileSync(process.execPath,[...args,'--json'],{encoding:'utf8'}));
  const pilot=JSON.parse(await readFile(new URL('./build-log-pilot.json',import.meta.url),'utf8'));
  assert.deepEqual(report.arms.map(r=>[r.arm,r.hostTokens,r.freeWorkerTokens]),[
    ['native',169836,0],['free',48091,2027]]);
  assert.deepEqual(report.arms.map(r=>[r.hostInputTokens,r.hostOutputTokens]),[[169188,648],[47718,373]]);
  assert.equal(report.billingMeasured,false);
  assert.match(text,/47,718 input \+ 373 output/);
  assert.match(text,/Billing and plan credits were unmeasured/);
  assert.deepEqual(report.arms.map(row=>row.durationMs),[pilot.arms.native.durationMs,pilot.arms.free.durationMs]);
  assert.ok(text.includes('29.9 s for the native run and 17.0 s for Minions in this pair'));
  assert.equal(report.directReadComparison.direct.totalTokens,48067);
  assert.equal(report.directReadComparison.free.totalTokens,49280);
  assert.deepEqual(report.directReadDelta,{additionalTokens:1213,percentIncrease:2.5});
  assert.ok(text.includes('1,213 more, a 2.5% increase over direct read'));
  assert.match(text,/direct read used 48,067 tokens.*second Minions run used 49,280/);
  assert.ok(text.includes('BENCHMARK.md#direct-parent-read-versus-free-delegation'));
  assert.match(text,/groq .*request_rejected .*440 reported tokens/);
  assert.match(text,/nvidia .*completed .*1,587 reported tokens/);
  assert.equal(report.replayFixtureSha256,pilot.replayFixtureSha256);
  assert.equal(report.hostTokensSaved,121745);
  assert.equal(report.hostPercentReduction,72);
  assert.deepEqual(report.arms.map(row=>row.hostToolCalls),[
    {parent:{Agent:1,SendMessage:3,Read:2},nativeChild:{Read:1}},
    {parent:{'mcp__free-sidekick__delegate':1},nativeChild:{}}
  ]);
  assert.ok(text.includes('Native subagent (parent): 1 Agent, 3 SendMessage, 2 Read'));
  assert.ok(text.includes('Native subagent (child): 1 Read'));
  assert.ok(text.includes('Minions (parent): 1 mcp__free-sidekick__delegate'));
  assert.equal(report.combinedTokensSaved,119718);
  assert.equal(report.combinedPercentReduction,70.5);
  assert.ok(text.includes('50,118 tokens versus 169,836 for the native run (70.5% fewer)'));
  for(const row of report.arms) {
    assert.deepEqual(row.workerAttempts,pilot.arms[row.arm].workerAttempts);
    assert.equal(row.answer,pilot.arms[row.arm].answer);
    assert.ok(text.includes(row.answer));
  }
  assert.deepEqual(report.evidence.map(r=>r.line),[8,7,10]);
  assert.match(text,/asset-build\.log:7 .*manifest input missing: assets\/icons\/pause\.svg/);
  assert.equal(spawnSync(process.execPath,[...args,'--research']).status,1);
});

test('research demo compares the two saved answers with source excerpts offline',()=>{
  const output=execFileSync(process.execPath,[bin,'demo','--research'],{encoding:'utf8'});
  assert.match(output,/2004\.02363\/S2P2: Dataset:.*Craigslist Bargaining dataset/);
  assert.match(output,/1603\.03876\/S8P1: We used .*PDTB 2\.0/);
  assert.match(output,/Together \(965 recorded worker tokens\)/);
  assert.match(output,/Separately \(1459 recorded worker tokens\)/);
  assert.ok(output.includes('PDTB 2.0 (or PDTB), S8P1'));
  assert.ok(output.includes('Together: 2 requests, 863 input tokens, 102 output tokens.'));
  assert.ok(output.includes('Separately: 4 requests, 1384 input tokens, 75 output tokens.'));
  assert.ok(output.includes('494 fewer worker tokens on these two passages. Host usage was unmeasured.'));
});

test('research demo JSON reproduces saved inputs, answers and worker usage',async ()=>{
  const read=(...flags)=>JSON.parse(execFileSync(process.execPath,[bin,'demo',...flags],{encoding:'utf8'}));
  const report=read('--research','--json');
  assert.deepEqual(read('--json','--research'),report);
  const receiptFile='bench/receipts/qasper-two-datasets.json';
  const trial=JSON.parse(await readFile(new URL('./'+receiptFile,import.meta.url),'utf8'));
  assert.equal(report.replay,true);
  assert.equal(report.receiptFile,receiptFile);
  assert.equal(report.inputDigestsVerified,true);
  assert.deepEqual(report.passageIdChecks,trial.rows.map((row,i)=>({
    questionId:row.questionId,passageId:row.passageId,inGroupedAnswer:true,inSeparateAnswer:i===0
  })));
  assert.deepEqual(report.rows,trial.rows);
  assert.deepEqual(report.together,{served:trial.served,answer:trial.answer,usage:trial.usage});
  assert.deepEqual(report.separate.runs,trial.separate.runs);
  assert.deepEqual(report.workerTokens,{together:965,separate:1459,separateMinusTogether:494});
  assert.equal(report.hostUsageMeasured,false);
});

test('offline replay expands only truncated cited lines from the supplied capture',async t=>{
  const {dir}=await ownedTempDir(t,'minions-full-lines-');
  const saved=path.join(dir,'receipt.json');
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const line='a'.repeat(340)+' included here';
  const answer='terminal:2:341 and terminal:3';
  const terminalOutput='uncited\r\n\x1b[32m'+line+'\x1b[0m\rshort';
  await writeFile(saved,JSON.stringify({answer,terminalOutput}));
  const replay=(...args)=>JSON.parse(execFileSync(process.execPath,[script,...args,saved],{encoding:'utf8'}));
  const compact=replay();
  assert.equal(compact.sourceLines[0].column,341);
  assert.equal(compact.sourceLines[0].text,' included here');
  assert.deepEqual(replay('--full-lines').sourceLines,[
    {...compact.sourceLines[0],fullText:line},{file:'<terminal>',line:3,text:'short'}
  ]);
  assert.ok(!Object.hasOwn(compact.sourceLines[0],'fullText'));
});

test('offline replay resolves nonbreaking spaces around terminal citation colons',async()=>{
  const {replayTerminalCitations}=await import('./worker.mjs');
  const path=new URL('./bench/receipts/qualified-build-review-rows.json',import.meta.url);
  const receipt=JSON.parse(await readFile(path,'utf8'));
  const rows=receipt.terminalOutput.split('\n');
  const replay=answer=>replayTerminalCitations(answer,receipt.terminalOutput).sourceLines??[];
  assert.deepEqual(replay(receipt.answer).map(({line,text})=>[line,text]),[1,4,3,2].map(n=>[n,rows[n-1]]));
  assert.deepEqual(replay('terminal\u00a0:\u00a02-3').map(row=>row.line),[2,3]);
  for(const invalid of ['terminal\n:\u202f2','terminal\u202f:\n2','nonterminal\u202f:\u202f2'])
    assert.deepEqual(replay(invalid),[]);
});

test('offline replay checks a pinned capture before emitting evidence',async t=>{
  const {dir}=await ownedTempDir(t,'minions-capture-digest-');
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const receipt=path.join(dir,'receipt.json'), log=path.join(dir,'external.log');
  const capture='caf\u00e9\r\nother';
  const {createHash}=await import('node:crypto');
  const digest=createHash('sha256').update(capture).digest('hex');
  await writeFile(receipt,JSON.stringify({answer:'terminal:1'}));
  const run=(hash,...args)=>spawnSync(process.execPath,[script,'--expected-capture-sha256',hash,...args,receipt,log],{encoding:'utf8'});
  await writeFile(log,Buffer.from('\ufeff'+capture,'utf16le'));
  assert.equal(JSON.parse(run(digest).stdout).sourceLines[0].text,'caf\u00e9');
  const displayed=JSON.parse(run(digest,'--show-capture-sha256').stdout);
  assert.equal(displayed.captureSha256,digest);
  assert.equal(Object.hasOwn(JSON.parse(run(digest).stdout),'captureSha256'),false);
  const conflict=run(digest,'--show-capture-sha256','--review-rows');
  assert.equal(conflict.status,1);
  assert.equal(conflict.stdout,'');
  await writeFile(log,capture.replace('\r\n','\n'));
  for(const flags of [[],['--answer-only'],['--review-rows']]){
    const mismatch=run(digest,...flags);
    assert.equal(mismatch.status,1);
    assert.equal(mismatch.stdout,'');
    assert.match(mismatch.stderr,/differs from the expected digest/);
  }
  assert.match(run('xyz').stderr,/64 lowercase hexadecimal/);
});

test('offline replay labels each exact saved excerpt separately',async t=>{
  const {dir}=await ownedTempDir(t,'minions-excerpt-origin-');
  const saved=path.join(dir,'receipt.json');
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const long='b'.repeat(350);
  const trial={answer:'terminal:1 terminal:2 terminal:3',terminalOutput:['alpha',long,'alpha'].join('\n'),
    sourceLines:[{file:'<terminal>',line:1,text:'alpha'},{file:'<terminal>',line:2,text:'bb',truncated:true}]};
  await writeFile(saved,JSON.stringify(trial));
  const read=(...args)=>JSON.parse(execFileSync(process.execPath,[script,...args,saved])).sourceLines;
  const plain=read('--full-lines');
  const annotated=read('--show-origin','--full-lines');
  assert.deepEqual(annotated.map(row=>row.excerptOrigin),['saved','replay','replay']);
  assert.deepEqual(annotated.map(({excerptOrigin,...row})=>row),plain);
  const independent=read('--answer-only','--show-origin','--full-lines');
  assert.deepEqual(independent.map(row=>row.excerptOrigin),['replay','replay','replay']);
  assert.deepEqual(independent.map(({excerptOrigin,...row})=>row),plain);
  assert.equal(annotated[1].fullText,long);
});

test('offline replay validates uncited saved quotes without exporting them',async t=>{
  const {dir}=await ownedTempDir(t,'minions-uncited-quote-');
  const file=path.join(dir,'receipt.json');
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const trial={answer:'See terminal:1',terminalOutput:'first\nsecond',
    sourceLines:[{file:'<terminal>',line:2,text:'second'}]};
  const run=(...args)=>spawnSync(process.execPath,[script,...args,file],{encoding:'utf8'});
  await writeFile(file,JSON.stringify(trial));
  const report=run('--show-origin');
  assert.equal(report.status,0);
  assert.deepEqual(JSON.parse(report.stdout).sourceLines.map(r=>[r.line,r.excerptOrigin]),[[1,'replay']]);
  const gate=run('--review-rows','--require-line','2');
  assert.equal(gate.status,1);
  assert.equal(gate.stdout,'');
  assert.match(gate.stderr,/Missing required citation lines: 2/);
  trial.sourceLines[0].text='wrong';
  await writeFile(file,JSON.stringify(trial));
  const invalid=run();
  assert.equal(invalid.status,1);
  assert.equal(invalid.stdout,'');
  assert.match(invalid.stderr,/differs from the saved quote at terminal:2/);
  const independent=run('--answer-only','--show-origin');
  assert.equal(independent.status,0);
  const reconstructed=JSON.parse(independent.stdout);
  assert.equal(reconstructed.answerOnly,true);
  assert.deepEqual(reconstructed.sourceLines.map(r=>[r.line,r.text]),[[1,'first']]);
});

test('offline replay shows bounded unresolved markers only with origin details',async t=>{
  const {dir}=await ownedTempDir(t,'minions-unknown-markers-');
  const saved=path.join(dir,'receipt.json');
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const marker='\u30102\u2020L2-L2\u3011';
  const long='\u30103:'+ '9'.repeat(120)+'\u3011';
  await writeFile(saved,JSON.stringify({answer:['terminal:1',long,...Array(7).fill(marker)].join(' '),
    terminalOutput:'first\nsecond'}));
  const read=(...flags)=>JSON.parse(execFileSync(process.execPath,[script,...flags,saved]));
  const plain=read();
  const detail=read('--show-origin');
  assert.equal(plain.unknownNumberedSourceCitations,8);
  assert.equal(plain.unknownMarkerExamples,undefined);
  assert.deepEqual(detail.unknownMarkerExamples,[long.slice(0,99)+'\u2026',...Array(5).fill(marker)]);
  assert.deepEqual(detail.sourceLines.map(row=>row.line),[1]);
});

test('offline replay exports complete numbered rows for a reviewer',async t=>{
  const {dir}=await ownedTempDir(t,'minions-review-rows-');
  const saved=path.join(dir,'receipt.json');
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const run=(...args)=>spawnSync(process.execPath,[script,'--review-rows',...args,saved],{encoding:'utf8'});
  const line='alpha "quoted" '+ 'z'.repeat(340);
  const trial={terminalOutput:'unrelated\r\n'+line+'\r\nbeta',answer:'terminal:2:310 and terminal:3'};
  await writeFile(saved,JSON.stringify(trial));
  const rows=run();
  assert.equal(rows.status,0,rows.stderr);
  assert.equal(rows.stdout,[JSON.stringify([2,line]),JSON.stringify([3,'beta']),''].join('\n'));
  assert.equal(run('--require-line','3','--require-line','2','--require-line','3').stdout,rows.stdout);
  const missing=run('--require-complete-rows','--require-line','1','--require-line','4');
  assert.equal(missing.status,1);
  assert.equal(missing.stdout,'');
  assert.match(missing.stderr,/Missing required citation lines: 1, 4/);
  for(const value of ['0','2.5','9007199254740992']) assert.equal(run('--require-line',value).status,1);
  for(const option of ['--show-origin','--show-answer']) assert.equal(run(option).status,1);
  for(const overrides of [{answer:'No citation'},{sourceLines:[{file:'<terminal>',line:3,text:'wrong'}]}]) {
    await writeFile(saved,JSON.stringify({...trial,...overrides}));
    const rejected=run();
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
  }
});

test('review rows export one full row per line across distinct column citations',async t=>{
  const {dir}=await ownedTempDir(t,'minions-column-rows-');
  const saved=path.join(dir,'receipt.json');
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const text='x'.repeat(1200);
  await writeFile(saved,JSON.stringify({answer:'terminal:2:401 then terminal:1:701 then terminal:2:901',
    terminalOutput:[text,text].join('\n')}));
  const run=(...flags)=>execFileSync(process.execPath,[script,...flags,saved],{encoding:'utf8'});
  assert.deepEqual(JSON.parse(run()).sourceLines.map(row=>[row.line,row.column]),[[2,401],[1,701],[2,901]]);
  const expected=[JSON.stringify([2,text]),JSON.stringify([1,text]),''].join('\n');
  assert.equal(run('--review-rows'),expected);
  assert.equal(run('--review-rows','--require-complete-rows'),expected);
});

test('review row byte cap measures the full UTF-8 JSONL before exporting',async t=>{
  const {dir}=await ownedTempDir(t,'minions-review-byte-cap-');
  const saved=path.join(dir,'receipt.json');
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const text='\u{1F680}\t"quoted"'+ 'x'.repeat(400);
  await writeFile(saved,JSON.stringify({answer:'terminal:1 terminal:2',terminalOutput:text+'\r\nsecond'}));
  const run=(...flags)=>spawnSync(process.execPath,[script,...flags,saved],{encoding:'utf8'});
  const plain=run('--review-rows');
  const expected=[JSON.stringify([1,text]),JSON.stringify([2,'second']),''].join('\n');
  assert.equal(plain.stdout,expected);
  const id='sample "A" \u03b2';
  const tagged=[JSON.stringify([id,1,text]),JSON.stringify([id,2,'second']),''].join('\n');
  const group=JSON.stringify([id,[[1,text],[2,'second']]])+'\n';
  const grouped=(size)=>run('--review-rows','--source-id',id,'--group-by-source','--max-review-bytes',String(size));
  const groupBytes=Buffer.byteLength(group);
  assert.equal(grouped(groupBytes).stdout,group);
  const tooLarge=grouped(groupBytes-1);
  assert.equal(tooLarge.status,1);
  assert.equal(tooLarge.stdout,'');
  assert.equal(run('--review-rows','--group-by-source').status,1);
  const taggedSize=Buffer.byteLength(tagged);
  const withId=(n)=>run('--review-rows','--source-id',id,'--max-review-bytes',String(n));
  assert.equal(withId(taggedSize).stdout,tagged);
  assert.equal(withId(taggedSize-1).status,1);
  assert.equal(withId(taggedSize-1).stdout,'');
  assert.equal(run('--source-id',id).status,1);
  assert.equal(run('--review-rows','--source-id','  ').status,1);
  const size=Buffer.byteLength(expected);
  const capped=(limit)=>run('--review-rows','--require-complete-rows','--max-review-bytes',String(limit));
  assert.equal(capped(size).stdout,expected);
  const over=capped(size-1);
  assert.equal(over.status,1);
  assert.equal(over.stdout,'');
  assert.match(over.stderr,new RegExp('require '+size+' UTF-8 bytes'));
  for(const limit of ['0','-1','1.5','9007199254740992']) assert.equal(capped(limit).status,1);
  assert.equal(run('--max-review-bytes',String(size)).status,1);
});

test('review row groups split at the serialized preview limit without splitting a source row',async t=>{
  const {dir}=await ownedTempDir(t,'minions-preview-groups-');
  const saved=path.join(dir,'receipt.json');
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const id='\u{1F680}';
  const first='x'.repeat(300-JSON.stringify([id,[[1,''],[2,'"']]]).length);
  const text=[first,'"', 'y'.repeat(320),'end'];
  await writeFile(saved,JSON.stringify({answer:'terminal:1-4',terminalOutput:text.join('\n')}));
  const read=(...flags)=>spawnSync(process.execPath,[script,'--review-rows','--source-id',id,...flags,saved],{encoding:'utf8'});
  const args=['--group-by-source','--split-at-preview'];
  const result=read(...args);
  assert.equal(result.status,0,result.stderr);
  const lines=result.stdout.trimEnd().split('\n');
  assert.equal(lines[0].length,300);
  assert.deepEqual(lines.map(line=>JSON.parse(line)),[[id,[[1,first],[2,'"']]],[id,[[3,text[2]]]],[id,[[4,'end']]]]);
  const over=read(...args,'--max-review-bytes',String(Buffer.byteLength(result.stdout)-1));
  assert.equal(over.status,1);
  assert.equal(over.stdout,'');
  assert.equal(read('--split-at-preview').status,1);
});

test('review row exports flag partial citation coverage on stderr',async t=>{
  const {dir}=await ownedTempDir(t,'minions-partial-review-');
  const saved=path.join(dir,'receipt.json');
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const terminalOutput=Array.from({length:10},(_,i)=>String(i+1)).join('\n');
  for(const [answer,partial] of [['terminal:1-3',false],['terminal:1-8',true],
      ['terminal:1-2 and terminal:1-6',false], ['terminal:1-8 and terminal:1-2',true],
      ['terminal:1 and terminal:3-1',true], ['terminal:1-12',true],['terminal:1 and terminal:20',true],['terminal:1 and \u30102\u2020L2\u3011',true]]) {
    await writeFile(saved,JSON.stringify({answer,terminalOutput}));
    const result=spawnSync(process.execPath,[script,'--review-rows',saved],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout.split('\n')[0]),[1,'1']);
    const strict=spawnSync(process.execPath,[script,'--review-rows','--require-complete-rows',saved],{encoding:'utf8'});
    assert.equal(strict.status,partial ? 1 : 0);
    assert.equal(strict.stdout,partial ? '' : result.stdout);
    assert.equal(strict.stderr,result.stderr);
    if(partial) assert.match(result.stderr,/Partial citation coverage/);
    else assert.equal(result.stderr,'');
  }
});

test('offline replay selects a named run and its original terminal rows',()=>{
  const script=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const receipt=fileURLToPath(new URL('./bench/receipts/carrier-reversal-membership.json',import.meta.url));
  const run=(...args)=>spawnSync(process.execPath,[script,...args,receipt],{encoding:'utf8'});
  const detailed=run('--run-key','allEligiblePairsRun','--full-lines');
  assert.equal(detailed.status,0,detailed.stderr);
  const rows=JSON.parse(detailed.stdout).sourceLines;
  assert.deepEqual(rows.map(row=>[row.line,row.fullText.length]),[[2,491],[3,461]]);
  assert.match(rows[0].fullText,/FL\/WN=yes/);
  assert.doesNotMatch(rows[1].fullText,/FL\/WN=/);
  for(const args of [['--run-key','toString'],['--run','1','--run-key','allEligiblePairsRun']]) {
    const rejected=run(...args);
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
  }
});

test('demo verifies structured finding values and citation assignment',async t=>{
  const {dir}=await ownedTempDir(t,'minions-demo-findings-');
  const saved=path.join(dir,'receipt.json');
  const trial=JSON.parse(await readFile(new URL('./bench/receipts/bundled-demo-stdio.json',import.meta.url),'utf8')).runs.find(r=>r.status==='completed');
  const verify=()=>spawnSync(process.execPath,[bin,'demo','--verify-findings',saved],{encoding:'utf8'});
  await writeFile(saved,JSON.stringify(trial));
  assert.equal(verify().status,0);
  const wrongQuote=trial.sourceLines.map(row=>row.line===8 ? {...row,text:'unexpected receipt text'} : row);
  await writeFile(saved,JSON.stringify({...trial,sourceLines:wrongQuote}));
  for(const mode of ['--verify','--verify-findings']) {
    const result=spawnSync(process.execPath,[bin,'demo',mode,saved],{encoding:'utf8'});
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.ok(result.stderr.includes('demo log line 8. Expected: '+trial.sourceLines.find(row=>row.line===8).text));
    assert.ok(!result.stderr.includes('unexpected receipt text'));
  }
  const fileQuotes=trial.sourceLines.map(row=>({...row,file:'demo/asset-build.log'}));
  await writeFile(saved,JSON.stringify({...trial,sourceLines:fileQuotes}));
  const fileResult=verify();
  assert.equal(fileResult.status,1);
  assert.equal(fileResult.stdout,'');
  assert.match(fileResult.stderr,/contents of demo\/asset-build\.log as terminalOutput/);
  for(const sourceLines of [undefined, []]) {
    await writeFile(saved,JSON.stringify({...trial,sourceLines}));
    const result=verify();
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/compact: false.*full receipt.*cite each finding as <terminal>:N/);
  }
  const partial=trial.sourceLines.filter(row=>![4,10].includes(row.line));
  await writeFile(saved,JSON.stringify({...trial,sourceLines:partial}));
  for(const mode of ['--verify','--verify-findings']) {
    const result=spawnSync(process.execPath,[bin,'demo',mode,saved],{encoding:'utf8'});
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.ok(result.stderr.includes('cacheRetryOutcome (<terminal>:4), skippedDownstreamStage (<terminal>:10)'));
    assert.ok(!result.stderr.includes('missingInputPath'));
  }
  for(const answer of ['The cache recovered.', JSON.stringify(trial.answer), '['+trial.answer+']', 'null',
    '```json\n'+trial.answer+'\n```','  ~~~json\n'+trial.answer+'\n~~~']) {
    await writeFile(saved,JSON.stringify({...trial,answer}));
    const result=verify();
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/raw JSON object with cacheRetryOutcome, missingInputPath, failedStage and skippedDownstreamStage/);
    if(/^(?:```|~~~)/.test(answer.trimStart())) assert.match(result.stderr,/starts with a Markdown fence/);
  }
  const fields=JSON.parse(trial.answer);
  for(const [payload,message] of [
    [{findings:fields},/Missing top-level finding cacheRetryOutcome/],
    [{...fields,failedStage:'asset-manifest'},/Expected failedStage to be an object with value and citation/]
  ]) {
    await writeFile(saved,JSON.stringify({...trial,answer:JSON.stringify(payload)}));
    const result=verify();
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,message);
  }
  for(const [key,value,message] of [['citation','terminal:7',/failedStage to cite terminal:8.*Cited line 7 reads: .*manifest input missing/],
    ['citation','<terminal>:12',/failedStage to cite terminal:8.*line 12 is outside the demo log \(1-11\)/],
    ['value','package-web',/value for failedStage/]]) {
    const answer=JSON.parse(trial.answer);
    answer.failedStage[key]=value;
    await writeFile(saved,JSON.stringify({...trial,answer:JSON.stringify(answer)}));
    const result=verify();
    assert.equal(result.status,1);
    assert.match(result.stderr,message);
    assert.equal(result.stdout,'');
  }
});

test('first-worker demo quotes all four cited build records through the MCP server',async t=>{
  const {dir:home,own}=await ownedTempDir(t,'minions-first-demo-');
  const mock=path.join(home,'demo-provider.mjs');
  const structuredTrial=JSON.parse(await readFile(new URL('./bench/receipts/build-log-structured-findings.json',import.meta.url),'utf8')).runs[1];
  await writeFile(mock,`
    globalThis.fetch=async (url,opts)=>{
      if(new URL(url).hostname!=='api.groq.com') throw Error('Unexpected test request');
      const {model,messages}=JSON.parse(opts.body);
      const wantsStructured=messages.some(m=>typeof m.content==='string' && m.content.includes('cacheRetryOutcome'));
      const message=messages.at(-1).role==='tool'
        ? {role:'assistant',content:wantsStructured ? ${JSON.stringify(structuredTrial.answer)} : 'Missing path: assets/icons/pause.svg (terminal:7)\\nFailed stage: asset-manifest (terminal:8)\\nSkipped stage: package-web (terminal:10)\\nCache retry outcome: succeeded (terminal:4)'}
        : {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
      return Response.json({model,choices:[{message}]});
    };
  `);
  const child=own(spawn(process.execPath,['--import',pathToFileURL(mock).href,bin,'serve','--workspace',home],{
    env:{...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_MEMORY:path.join(home,'memory'),SIDEKICK_GROQ_FREE_KEY:'synthetic'},
    stdio:['pipe','pipe','inherit']}));
  child.stdout.setEncoding('utf8');
  const resource=await rpc(child,{jsonrpc:'2.0',id:1,method:'resources/read',params:{
    uri:'sidekick://benchmarks/sources/demo%2Fasset-build.log'}});
  const terminalOutput=resource.result.contents[0].text;
  const citedLine=await rpc(child,{jsonrpc:'2.0',id:70,method:'resources/read',params:{
    uri:'sidekick://benchmarks/sources/demo%2Fasset-build.log/line/7'}});
  assert.equal(citedLine.result.contents[0].text,terminalOutput.split(/\r?\n/)[6]);
  assert.match(citedLine.result.contents[0].text,/assets\/icons\/pause\.svg/);
  const reply=await rpc(child,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'delegate',arguments:{
    task:'Read the build log and cite each finding.',terminalOutput,onlyRoute:'groq',nativeFallback:false,compact:false}}});
  const receipt=JSON.parse(reply.result.content[0].text);
  assert.equal(receipt.status,'completed');
  assert.deepEqual(receipt.attempts[0].tools,['read_file']);
  const rows=terminalOutput.split(/\r?\n/);
  assert.deepEqual(receipt.sourceLines,[7,8,10,4].map(line=>({file:'<terminal>',line,text:rows[line-1]})));
  const checker=fileURLToPath(new URL('./bench/check-build-log-citations.mjs',import.meta.url));
  const saved=path.join(home,'demo-reply.json');
  const replay=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const structuredReply=await rpc(child,{jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'delegate',arguments:{
    task:structuredTrial.task,terminalOutput,onlyRoute:'groq',nativeFallback:false,compact:false}}});
  const structured=JSON.parse(structuredReply.result.content[0].text);
  assert.equal(structured.answer,structuredTrial.answer);
  assert.deepEqual(structured.sourceLines,[4,7,8,10].map(line=>({file:'<terminal>',line,text:rows[line-1]})));
  await writeFile(saved,JSON.stringify(structuredReply));
  assert.match(execFileSync(process.execPath,[bin,'demo','--verify-findings',saved],{encoding:'utf8'}),/Verified all four/);
  const logPath=path.join(home,'original.log');
  await writeFile(logPath,terminalOutput);
  for(const value of [receipt,reply.result,reply]) {
    await writeFile(saved,JSON.stringify(value));
    assert.match(execFileSync(process.execPath,[checker,saved],{encoding:'utf8'}),/Verified quotes/);
    const replayed=JSON.parse(execFileSync(process.execPath,[replay,saved,logPath],{encoding:'utf8'}));
    assert.deepEqual(replayed,{replayed:true,sourceLines:receipt.sourceLines});
  }
  for(const value of [{...reply.result,isError:true},{...reply,error:{code:-32603}},
    {content:[...reply.result.content,...reply.result.content]}]) {
    await writeFile(saved,JSON.stringify(value));
    assert.equal(spawnSync(process.execPath,[checker,saved]).status,1);
    assert.equal(spawnSync(process.execPath,[replay,saved,logPath]).status,1);
  }
  await writeFile(saved,JSON.stringify(receipt));
  await writeFile(logPath,terminalOutput.replace('assets/icons/pause.svg','assets/icons/play.svg'));
  const changed=spawnSync(process.execPath,[replay,saved,logPath],{encoding:'utf8'});
  assert.equal(changed.status,1);
  assert.equal(changed.stdout,'');
  assert.match(changed.stderr,/saved quote at terminal:7/);
  await writeFile(logPath,terminalOutput);
  await writeFile(saved,JSON.stringify({answer:receipt.answer,terminalOutput:'different log'}));
  const mismatch=spawnSync(process.execPath,[replay,saved,logPath],{encoding:'utf8'});
  assert.equal(mismatch.status,1);
  assert.equal(mismatch.stdout,'');
  assert.match(mismatch.stderr,/differs from the saved terminalOutput/);
  assert.match(rows[6],/missing: assets\/icons\/pause\.svg/);
  assert.match(rows[7],/asset-manifest failed with exit code 2/);
  assert.match(rows[9],/package-web skipped/);
  assert.match(rows[3],/cache restore succeeded/);
});

test('MCP delegate names a missing capture or image by its relative path, without the workspace root or hosted inference',async t=>{
  // Reproduces the missing-capture run: a sibling capture exists, the one an old receipt names does not.
  const {dir:workspace,own}=await ownedTempDir(t,'minions-missing-capture-');
  const mock=path.join(workspace,'refuse.mjs'), log=path.join(workspace,'requests');
  // Logs and refuses every request the server makes; a model reply here would mean inference was attempted.
  await writeFile(mock,`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{ appendFileSync(process.env.TEST_LOG,String(url)+'\\n'); throw Error('refused by test'); };
  `);
  await mkdir(path.join(workspace,'minions-captures'));
  const stem='minions-captures/2026-11-28T10-15-02-117Z-3f9a1c2b7d4e';
  await writeFile(path.join(workspace,'minions-captures','2026-11-28T10-14-40-002Z-0a1b2c3d4e5f.stdout'),'build-b26 ok\n');
  const child=own(spawn(process.execPath,['--import',pathToFileURL(mock).href,bin,'serve','--workspace',workspace],{
    env:{...env,HOME:workspace,USERPROFILE:workspace,LOCALAPPDATA:workspace,XDG_CONFIG_HOME:workspace,TEST_LOG:log,
      SIDEKICK_GROQ_FREE_KEY:'synthetic-groq',SIDEKICK_MEMORY:path.join(workspace,'memory')},stdio:['pipe','pipe','inherit']}));
  child.stdout.setEncoding('utf8');
  await rpc(child,{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'0'}}});
  // Every spelling of the temp root that could leak: as given, resolved, forward slashes, and JSON-escaped.
  const roots=[...new Set([workspace,realpathSync(workspace)].flatMap(r=>[r,r.replaceAll('\\','/')]))];
  const leaks=text=>roots.filter(r=>text.includes(r)||text.includes(JSON.stringify(r).slice(1,-1)));
  const cases=[
    {missing:stem+'.stdout',args:{task:'Why did build-b27 fail? Cite the line.',files:[stem+'.stdout'],onlyRoute:'groq'}},
    {missing:'minions-captures/build-b27-panel.png',args:{task:'What does the panel show?',images:['minions-captures/build-b27-panel.png'],onlyRoute:'groq-vision'}},
  ];
  let id=1;
  for(const {missing,args} of cases){
    const reply=await rpc(child,{jsonrpc:'2.0',id:++id,method:'tools/call',params:{name:'delegate',arguments:{...args,nativeFallback:false}}});
    const raw=JSON.stringify(reply);
    assert.equal(reply.result?.isError,true,`${missing}: expected an MCP tool error, got ${raw}`);
    const text=reply.result.content.map(c=>c.text).join('\n');
    assert.ok(text.includes(missing),`${missing}: the error names the path as supplied: ${text}`);
    assert.match(text,/\b(locate|restore)\b/i,`${missing}: the error says how to recover: ${text}`);
    assert.deepEqual(leaks(raw),[],`${missing}: the reply exposes the workspace root: ${text}`);
  }
  // Initialization may probe the local Ollama endpoint; nothing may reach a hosted provider.
  const urls=existsSync(log)?(await readFile(log,'utf8')).trim().split('\n').filter(Boolean).map(s=>new URL(s)):[];
  const hosted=urls.filter(u=>!['127.0.0.1','localhost','[::1]'].includes(u.hostname));
  assert.deepEqual(hosted.map(String),[],'no hosted inference request was attempted');
  assert.ok(!urls.some(u=>u.pathname.endsWith('/chat/completions')),'no chat-completions request was attempted');
});

test('local capture count distinguishes matching records and non-overlapping occurrences',async t=>{
  const {dir}=await ownedTempDir(t,'minions-count-');
  const folder=path.join(dir,'minions-captures'),id='2026-01-02T03-04-05-000Z-0123456789ab';
  await mkdir(folder);
  await writeFile(path.join(folder,id+'.stderr'),'aaaaa\r\nAA\raa\n\n');
  const run=(text,...flags)=>JSON.parse(execFileSync(process.execPath,[bin,'captures','count',id,'stderr','--workspace',dir,'--text='+text,...flags],{encoding:'utf8'}));
  assert.deepEqual(run('aa'),{scannedLines:4,matchingLines:2,occurrences:3});
  assert.deepEqual(run('--flag'),{scannedLines:4,matchingLines:0,occurrences:0});
  assert.deepEqual(run('aa','--locations'),{...run('aa'),firstMatchingLine:1,lastMatchingLine:3});
  assert.deepEqual(run('aa','--first-line'),{...run('aa'),firstMatch:{line:1,text:'aaaaa'}});
  assert.deepEqual(run('absent','--first-line'),{...run('absent'),firstMatch:null});
  assert.deepEqual(run('AA','--locations','--first-line'),{...run('AA','--locations'),firstMatch:{line:2,text:'AA'}});
  assert.deepEqual(run('AA','--locations'),{...run('AA'),firstMatchingLine:2,lastMatchingLine:2});
  assert.deepEqual(run('absent','--locations'),{...run('absent'),firstMatchingLine:null,lastMatchingLine:null});
  const server=spawn(process.execPath,[bin,'serve','--workspace',dir],{env,stdio:['pipe','pipe','ignore']});
  t.after(()=>server.kill());
  let requestId=0;
  const read=suffix=>rpc(server,{jsonrpc:'2.0',id:++requestId,method:'resources/read',
    params:{uri:'sidekick://workspace/captures/id/'+id+'/'+suffix}});
  await writeFile(path.join(folder,id+'.stderr'),'a/b?#%\na/b?#%');
  for (const literal of ['aa','AA','absent','/','?#','%']) {
    const response=await read('stderr/count/'+encodeURIComponent(literal));
    assert.deepEqual(JSON.parse(response.result.contents[0].text),run(literal,'--locations'));
    const first=await read('stderr/count/'+encodeURIComponent(literal)+'/first-line');
    assert.deepEqual(JSON.parse(first.result.contents[0].text),run(literal,'--locations','--first-line'));
  }
  for (const suffix of ['stderr/count/','stderr/count/%ZZ','stderr/count/%0A','stderr/count/a/b','stderr/count/a?b','other/count/x'])
    assert.equal((await read(suffix)).error.code,-32602);
  assert.equal((await read('stdout/count/aa')).error.code,-32002);
  await writeFile(path.join(folder,id+'.stderr'),'é'.repeat(2048));
  assert.equal(JSON.parse((await read('stderr/count/%C3%A9/first-line')).result.contents[0].text).firstMatch.text.length,2048);
  await writeFile(path.join(folder,id+'.stderr'),'é'.repeat(2048)+'x\nno hit\né');
  const oversized=(await read('stderr/count/%C3%A9/first-line')).error;
  assert.equal(oversized.code,-32002);
  assert.deepEqual(oversized.data,{line:1,textBytes:4097,maxTextBytes:4096,
    counts:{scannedLines:3,matchingLines:2,occurrences:2049,firstMatchingLine:1,lastMatchingLine:3}});
  assert.throws(()=>run('aa','--locations=false'),/Usage:/);
  assert.throws(()=>run(''),/nonempty single-line literal/);
});

test('sidekick://workspace/captures lists only the served workspace captures by ID, as relative paths, without creating the folder',async t=>{
  const {dir:root}=await ownedTempDir(t,'minions-captures-resource-');
  const empty=path.join(root,'empty'), populated=path.join(root,'populated'), decoy=path.join(root,'decoy'), home=path.join(root,'home');
  for(const dir of [empty,populated,decoy,home]) await mkdir(dir);
  const netLog=path.join(home,'network');
  await writeFile(path.join(home,'offline.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');throw Error('offline');};`);
  // Stems exactly as the hook writes them: ISO time with ':' and '.' replaced by '-', then 12 hex digits.
  const older='2026-11-28T10-14-40-002Z-0a1b2c3d4e5f', newer='2026-11-28T10-15-02-117Z-3f9a1c2b7d4e';
  const decoyId='2026-11-28T11-00-00-000Z-dddddddddddd', body='CAPTURE-BODY-MARKER';
  const captures=path.join(populated,'minions-captures');
  await mkdir(captures);
  await writeFile(path.join(captures,older+'.stdout'),body+' older stdout\n');
  await writeFile(path.join(captures,newer+'.stdout'),body+' newer stdout\n');
  await writeFile(path.join(captures,newer+'.stderr'),body+' newer stderr\n');
  await writeFile(path.join(captures,'.gitignore'),'*\n');
  await writeFile(path.join(captures,'notes.txt'),body+' unrelated\n');
  await writeFile(path.join(captures,older+'.log'),body+' not a capture stream\n');
  await mkdir(path.join(decoy,'minions-captures'));
  await writeFile(path.join(decoy,'minions-captures',decoyId+'.stdout'),body+' decoy\n');

  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    // The hook's root variables point elsewhere; the resource must follow serve --workspace.
    MINIONS_CAPTURE_ROOT:decoy,CLAUDE_PROJECT_DIR:decoy,
    SIDEKICK_MEMORY:path.join(home,'memory'),NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  // The default (lean) surface: no SIDEKICK_TOOLS override, and no developer route or gateway settings.
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_OPENROUTER_DISCOVERY','SIDEKICK_ROOT']) delete childEnv[key];
  const uri='sidekick://workspace/captures';
  const forbidden=[root,empty,populated,decoy,...[root].map(r=>realpathSync(r))]
    .flatMap(p=>[p,p.replaceAll('\\','/')]).flatMap(p=>[p,JSON.stringify(p).slice(1,-1)]);
  const serve=workspace=>{
    const nextUri=uri+'/before/'+newer;
    const messages=[{method:'resources/list'},{method:'resources/read',params:{uri}},
      {method:'resources/read',params:{uri:nextUri}},{method:'resources/read',params:{uri:uri+'/before/invalid'}}];
    const out=execFileSync(process.execPath,[bin,'serve','--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:30000,
      input:messages.map((m,i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,...m})).join('\n')+'\n'});
    const replies=new Map(out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(r=>[r.id,r]));
    assert.ok(replies.get(1).result.resources.some(r=>r.uri===uri && r.mimeType==='application/json'),'listed as a fixed JSON resource');
    const contents=replies.get(2).result.contents;
    assert.deepEqual([contents.length,contents[0].uri,contents[0].mimeType],[1,uri,'application/json']);
    const page=replies.get(3).result.contents[0];
    assert.equal(page.uri,nextUri);
    assert.deepEqual(JSON.parse(page.text).captures.map(row=>row.id),workspace===populated?[older]:[]);
    assert.equal(replies.get(4).error.code,-32602);
    assert.ok(!out.includes(body),'no capture body in any response');
    assert.deepEqual(forbidden.filter(p=>out.includes(p)),[],'no absolute path in any response');
    return JSON.parse(contents[0].text);
  };

  assert.deepEqual(serve(empty),{captures:[],truncated:false});
  assert.equal(existsSync(path.join(empty,'minions-captures')),false,'reading did not create the captures folder');

  assert.deepEqual(serve(populated),{captures:[
    {id:newer,files:['minions-captures/'+newer+'.stderr','minions-captures/'+newer+'.stdout']},
    {id:older,files:['minions-captures/'+older+'.stdout']},
  ],truncated:false});
  assert.deepEqual((await readdir(captures)).sort(),['.gitignore',older+'.log',older+'.stdout',
    newer+'.stderr',newer+'.stdout','notes.txt'].sort(),'earlier captures are preserved');
  const readPage=resource=>{
    const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:resource}})+'\n';
    const reply=execFileSync(process.execPath,[bin,'serve','--workspace',populated],{env:childEnv,encoding:'utf8',input,timeout:30000});
    const response=JSON.parse(reply);
    return response.error ?? JSON.parse(response.result.contents[0].text);
  };
  assert.deepEqual(readPage(uri+'/id/'+newer),{id:newer,streams:['stdout','stderr'].map(stream=>({
    stream,path:'minions-captures/'+newer+'.'+stream,bytes:Buffer.byteLength(body+' newer '+stream+'\n')
  }))});
  assert.equal(readPage(uri+'/id/'+decoyId).code,-32002);
  assert.equal(readPage(uri+'/id/not-an-id').code,-32602);
  assert.equal(readPage(uri+'/id/'+older).streams.length,1);
  const prefix=uri+'/id/'+newer+'/stderr/line/';
  await writeFile(path.join(captures,newer+'.stderr'),'a\rb\r\n\nc');
  assert.deepEqual(readPage(prefix+'2/context/3'),{line:2,rows:['a','b','','c'].map((text,i)=>({line:i+1,text}))});
  assert.deepEqual(readPage(prefix+'4/context/0'),{line:4,rows:[{line:4,text:'c'}]});
  assert.equal(readPage(prefix+'5/context/1').code,-32002);
  assert.equal(readPage(prefix+'1/context/4').code,-32602);
  await writeFile(path.join(captures,newer+'.stderr'),'a'.repeat(2048)+'\n'+'b'.repeat(2048)+'\nx');
  assert.equal(readPage(prefix+'1/context/1').rows.length,2);
  const oversizedWindow=readPage(prefix+'2/context/1');
  assert.equal(oversizedWindow.data.recordBytes,4097);
  assert.equal(oversizedWindow.data.maxFittingRadius,0);
  assert.equal(readPage(prefix+'1/context/3').data.maxFittingRadius,1);
  // The malformed fourth row costs three text bytes. The raw window alone fits.
  await writeFile(path.join(captures,newer+'.stderr'),Buffer.concat([
    Buffer.from('a'.repeat(4094)+'\n\n\n'),Buffer.from([0xc3])
  ]));
  const expandedWindow=readPage(prefix+'1/context/3').data;
  assert.deepEqual(expandedWindow,{line:1,recordBytes:4095,textBytes:4097,maxTextBytes:4096,maxFittingRadius:2});
  assert.deepEqual(readPage(prefix+'1/context/2').rows.map(row=>row.line),[1,2,3]);

  await writeFile(path.join(captures,newer+'.stderr'),'first\rsecond\r\n\n'+'é'.repeat(2048)+'\n'+'é'.repeat(2049));
  assert.deepEqual(readPage(prefix+'2'),{line:2,text:'second'});
  assert.deepEqual(readPage(prefix+'3'),{line:3,text:''});
  assert.equal(Buffer.byteLength(readPage(prefix+'4').text),4096);
  const tooLong=readPage(prefix+'5');
  assert.match(tooLong.message,/exceeds 4096/);
  assert.deepEqual(tooLong.data,{line:5,recordBytes:4098,maxTextBytes:4096});
  assert.ok(!JSON.stringify(tooLong).includes('é'));
  assert.equal(readPage(prefix+'6').code,-32002);
  const malformed=Buffer.alloc(4095,0x61);
  malformed[4094]=0xc3;
  await writeFile(path.join(captures,newer+'.stderr'),malformed);
  const expanded=readPage(prefix+'1');
  assert.equal(expanded.code,-32002);
  assert.equal(readPage(prefix+'1/context/3').data.maxFittingRadius,null);
  assert.match(expanded.message,/Decoded record text exceeds 4096/);
  assert.deepEqual(expanded.data,{line:1,recordBytes:4095,textBytes:4097,maxTextBytes:4096});
  await writeFile(path.join(captures,newer+'.stderr'),malformed.subarray(1));
  const atLimit=readPage(prefix+'1');
  assert.equal(atLimit.text,malformed.subarray(1).toString('utf8'));
  assert.equal(Buffer.byteLength(atLimit.text),4096);
  // The prefix probe ends on CR. Lines after its LF require the remaining bytes.
  const boundary='early\n'+'x'.repeat(65536-7)+'\r\n\nlast';
  await writeFile(path.join(captures,newer+'.stderr'),boundary);
  assert.deepEqual(readPage(prefix+'1'),{line:1,text:'early'});
  assert.equal(readPage(prefix+'2').data.recordBytes,65536-7);
  assert.deepEqual(readPage(prefix+'3'),{line:3,text:''});
  assert.deepEqual(readPage(prefix+'4'),{line:4,text:'last'});
  assert.equal(readPage(prefix+'5').code,-32002);

  assert.equal(readPage(prefix+'0').code,-32602);
  assert.equal(readPage(uri+'/id/'+decoyId+'/stdout/line/1').code,-32002);

  const ids=Array.from({length:41},(_,i)=>'2026-11-29T10-00-00-000Z-'+i.toString(16).padStart(12,'0'));
  for(const id of ids) await writeFile(path.join(captures,id+'.stdout'),'');
  const first=readPage(uri);
  assert.equal(first.next,uri+'/before/'+first.captures.at(-1).id);
  await writeFile(path.join(captures,'2026-11-30T10-00-00-000Z-aaaaaaaaaaaa.stdout'),'');
  await rm(path.join(captures,first.captures.at(-1).id+'.stdout'));
  const second=readPage(first.next);
  assert.equal(second.next,uri+'/before/'+second.captures.at(-1).id);
  const last=readPage(second.next);
  assert.equal(last.truncated,false);
  assert.equal(last.next,undefined);
  assert.deepEqual([first,second,last].flatMap(page=>page.captures.map(row=>row.id)),[...ids.reverse(),newer,older]);
  // Startup may probe the local Ollama endpoint; nothing may reach a hosted provider.
  const urls=existsSync(netLog)?(await readFile(netLog,'utf8')).trim().split('\n').filter(Boolean).map(s=>new URL(s)):[];
  assert.deepEqual(urls.filter(u=>!['127.0.0.1','localhost','[::1]'].includes(u.hostname)).map(String),[],'no hosted request');
});

test('default delegate advertises nativeFallback, and false suppresses the native handoff that AllowNative permits',async t=>{
  const {dir:root,own}=await ownedTempDir(t,'minions-native-fallback-');
  const workspace=path.join(root,'ws'), home=path.join(root,'home');
  await mkdir(path.join(workspace,'.sidekick'),{recursive:true});
  await mkdir(home);
  await writeFile(path.join(workspace,'.sidekick','fallback-policy'),'AllowNative');
  await writeFile(path.join(home,'offline.mjs'), "globalThis.fetch=async()=>{throw Error('offline');};");
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    SIDEKICK_MEMORY:path.join(home,'memory'),NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  // The default (lean) surface: no SIDEKICK_TOOLS override, and no developer route or gateway settings.
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_OPENROUTER_DISCOVERY','SIDEKICK_ROOT','CLAUDE_PROJECT_DIR']) delete childEnv[key];
  const child=own(spawn(process.execPath,[bin,'serve','--workspace',workspace],{env:childEnv,stdio:['pipe','pipe','inherit']}));
  child.stdout.setEncoding('utf8');
  let id=0;
  await rpc(child,{jsonrpc:'2.0',id:++id,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'0'}}});

  const list=await rpc(child,{jsonrpc:'2.0',id:++id,method:'tools/list',params:{}});
  const delegate=list.result.tools.find(tool=>tool.name==='delegate');
  assert.equal(delegate.inputSchema.properties.nativeFallback?.type,'boolean','the default delegate schema advertises nativeFallback');

  const call=async extra=>{
    const reply=await rpc(child,{jsonrpc:'2.0',id:++id,method:'tools/call',params:{name:'delegate',arguments:{
      task:'Which line reports the failure?',terminalOutput:'step 1 ok\nERROR E42 disk full\n',...extra}}});
    assert.notEqual(reply.result?.isError,true,JSON.stringify(reply));
    return JSON.parse(reply.result.content[0].text);
  };
  const omitted=await call({}), allowed=await call({nativeFallback:true}), refused=await call({nativeFallback:false});
  for(const [label,result] of [['omitted',omitted],['true',allowed]]) {
    assert.equal(result.status,'native_fallback',`${label}: ${JSON.stringify(result)}`);
    assert.equal(result.fallbackPolicy,'AllowNative',label);
  }
  assert.equal(refused.status,'unavailable',JSON.stringify(refused));
  assert.match(refused.parentAction,/own permitted tools/);
  for (const compact of [true,false]) {
    const model='fixture/coverage:free';
    const result=await call({onlyRoute:model,compact});
    assert.equal(result.status,'unavailable');
    assert.equal(result.onlyRoute,model);
    assert.equal(result.reasonCode,'openrouter_authorization_required');
    assert.match(result.parentAction,/private browser login.*retry the same model/);
    assert.equal(result.setupResource,'sidekick://providers/setup/openrouter');
    assert.deepEqual(result.localInvocation,{command:process.execPath,args:[bin,'keys','login','openrouter']});
    assert.deepEqual(result.attempts,[]);
  }
});

test('long investigation reminder counts small results and restarts on delegation', async () => {
  const {step, advisory} = await import('./bin/delegation-reminder.mjs');
  let state = {calls: 0, bytes: 0, cooldown: 0, seen: []};
  function advance(delegation = false) {
    const result = step(state, {delegation, bytes: 100});
    state = result.state;
    return result;
  }
  function quiet(count) {
    for (let i = 0; i < count; i++) assert.equal(advance().remind, false);
  }
  quiet(29);
  assert.equal(advance(true).remind, false);
  quiet(29);
  const result = advance();
  assert.equal(result.remind, true);
  assert.ok(advisory(result.calls, result.bytes).includes('30 shell/read results'));
  quiet(29);
  assert.equal(advance().remind, true);
});

test('Claude reminder counts only independent qualifying results and resets after delegation', async t => {
  const {dir:home}=await ownedTempDir(t,'minions-reminder-');
  const script=fileURLToPath(new URL('./bin/delegation-reminder.mjs',import.meta.url));
  const {spawnSync}=await import('node:child_process');
  let sequence=0;
  function event(tool='Bash', text='a'.repeat(8000), extra={}) {
    const result=spawnSync(process.execPath,[script],{
      env:{...process.env, FREE_SIDEKICK_REMINDER_STATE_DIR:home},
      input:JSON.stringify({hook_event_name:'PostToolUse',session_id:'main-test',
        tool_use_id:String(++sequence),tool_name:tool,tool_response:{stdout:text,stderr:''},...extra}),
      encoding:'utf8',timeout:5000});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim()?JSON.parse(result.stdout).hookSpecificOutput?.additionalContext:undefined;
  }
  for(let i=0;i<4;i++) assert.equal(event(),undefined);
  assert.equal(event('Bash',undefined,{tool_use_id:'4'}),undefined);
  assert.equal(event('Bash',undefined,{agent_id:'child'}),undefined);
  assert.equal(event('Bash',undefined,{session_id:'other'}),undefined);
  assert.match(event(),/sidekick|delegate/i);
  for(let i=0;i<19;i++) assert.equal(event(),undefined);
  event('mcp__free-sidekick__delegate','');
  for(let i=0;i<5;i++) assert.equal(event('Bash','ok'),undefined);
  assert.match(event('Bash','a'.repeat(40000)),/sidekick|delegate/i);
});

test('Bash output capture preserves separate streams and only replaces recoverable text', async t => {
  const {dir}=await ownedTempDir(t,'minions-capture-');
  const hook=fileURLToPath(new URL('./bin/capture-output.mjs',import.meta.url));
  const capture=(response, extra={})=>execFileSync(process.execPath,[hook],{
    cwd:dir, env:{...process.env,CLAUDE_PROJECT_DIR:dir},
    encoding:'utf8', input:JSON.stringify({cwd:dir, session_id:'fixture',
      hook_event_name:'PostToolUse',tool_name:'Bash',tool_response:response,...extra})});
  const stdout='stage π\r\n'.repeat(2400)+'incident-87311';
  const stderr='one diagnostic\n';
  const response={stdout,stderr,interrupted:false,isImage:false};
  assert.equal(capture({...response,stdout:'ok'}).trim(),'');
  assert.equal(capture(response,{tool_name:'Read'}).trim(),'');
  assert.equal(capture({...response,isImage:true}).trim(),'');
  const replacement=JSON.parse(capture(response)).hookSpecificOutput.updatedToolOutput;
  assert.equal(replacement.interrupted,false);
  assert.ok(replacement.stdout.length<1000);
  assert.ok(!replacement.stdout.includes('incident-87311'));
  const folder=path.join(dir,'minions-captures');
  const entries=await readdir(folder,{recursive:true});
  const files=await Promise.all(entries.filter(p=>/\.(?:log|out|stdout|stderr)$/.test(p)).map(p=>readFile(path.join(folder,p),'utf8')));
  assert.ok(files.includes(stdout));
  assert.ok(files.includes(stderr));
  assert.equal(replacement.stderr,stderr);
  await writeFile(path.join(folder,'.gitignore'),'*\n!*.stdout\n');
  assert.equal(capture(response).trim(),'');
  assert.deepEqual(await readdir(folder,{recursive:true}),entries);
});

test('provider findings survive CLI retries and concurrent saves and are visible in the MCP dossier', async t => {
  const {dir:home}=await ownedTempDir(t,'minions-public-research-');
  const offline=path.join(home,'offline.mjs');
  await writeFile(offline,"globalThis.fetch=async()=>{throw Error('offline fixture')}");
  const opts={env:{...env,HOME:home,USERPROFILE:home,NODE_OPTIONS:'--import='+pathToFileURL(offline).href},encoding:'utf8'};
  const source='https://example.org/pricing', id='example-lab';
  const note=['providers','note',id,'--checked-at','2026-11-28','--source',source,'--claim','Example quota requires an account.'];
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,[bin,...args],opts));
  assert.equal(run(...note).saved,true);
  assert.equal(run(...note).saved,false);
  const directory='https://example.org/directory';
  const linked=[...note]; linked[2]='linked-lab';
  linked.push('--offer','trial','--discovery-source',directory);
  assert.equal(run(...linked).saved,true);
  assert.equal(run(...linked).saved,false);
  const scout=run('providers','scout');
  const finding=scout.recordedLeads.find(row=>row.provider==='linked-lab').latestFinding;
  assert.equal(finding.source,source);
  assert.equal(finding.discoverySource,directory);
  assert.equal(finding.offer,'trial');
  const otherOffer=[...linked];
  otherOffer[6]='https://example.org/other-plan';
  otherOffer[10]='paid';
  run(...otherOffer);
  const privacyNote=[...note];
  privacyNote[2]='linked-lab';
  privacyNote[4]='2026-11-29';
  privacyNote[8]='Privacy policy reviewed.';
  run(...privacyNote);
  const lead=run('providers','scout').recordedLeads.find(row=>row.provider==='linked-lab');
  assert.equal(lead.latestFinding.claim,privacyNote[8]);
  assert.equal(lead.latestOfferEvidence.checkedAt,'2026-11-28');
  assert.deepEqual(lead.latestOfferEvidence.findings.map(f=>[f.offer,f.source]),
    [['paid',otherOffer[6]],['trial',source]]);
  const compactScout=run('providers','scout','--summary');
  assert.deepEqual(compactScout.recordedOfferCounts,{renewable:0,trial:0,paused_or_ended:0,paid:0,unknown:0,multiple:1,unclassified:1});
  assert.equal(scout.recordedOfferCounts.trial,1);
  const summary=compactScout.recordedLeads.find(row=>row.provider==='linked-lab');
  assert.deepEqual(summary.offers,['paid','trial']);
  assert.equal(summary.offerCheckedAt,'2026-11-28');
  assert.equal(spawnSync(process.execPath,[bin,...note,'--offer','free-ish'],opts).status,1);
  linked[linked.length-1]='https://example.org/private?key=private-marker';
  const rejected=spawnSync(process.execPath,[bin,...linked],opts);
  assert.equal(rejected.status,1);
  assert.doesNotMatch(rejected.stderr,/private-marker/);
  for (const [index,value] of [[4,'2026-02-30'],[6,'https://user:private@example.org/'],[6,'http://example.org'],[8,'two\nlines']]) {
    const invalid=[...note]; invalid[index]=value;
    const res=spawnSync(process.execPath,[bin,...invalid],opts);
    assert.equal(res.status,1);
    assert.doesNotMatch(res.stderr,/private@example/);
  }
  const url=new URL('./discovery.mjs',import.meta.url).href;
  const script=`import {saveProviderFinding} from ${JSON.stringify(url)};
    await Promise.all(Array.from({length:11},(_,i)=>saveProviderFinding('example-lab',{
      source:'https://example.org/docs',checkedAt:'2026-11-'+String(i+1).padStart(2,'0'),claim:'Finding '+i
    })));`;
  execFileSync(process.execPath,['--input-type=module','-e',script],opts);
  const futureNote=[...note];
  futureNote[4]='9999-12-31';
  const futureSave=run(...futureNote);
  assert.equal(futureSave.saved,true);
  assert.match(futureSave.visibilityNote,/9999-12-31 UTC.*--checked-at.*--scheduled-end/);
  assert.deepEqual(run(...futureNote),{...futureSave,saved:false});
  assert.equal(run('providers','note','future-deadline',...note.slice(3),'--offer','trial','--scheduled-end','9999-12-31').visibilityNote,undefined);
  const dossier=run('providers','inspect',id,'--offline');
  assert.equal(dossier.localResearch.total,12);
  assert.equal(dossier.localResearch.findings.length,10);
  assert.equal(dossier.localResearch.findings[0].checkedAt,'2026-11-28');
  assert.equal(dossier.localResearch.findings.at(-1).checkedAt,'2026-11-03');
  assert.equal(dossier.localResearch.verified,false);
  assert.equal(dossier.activation,'none');
  assert.equal(dossier.userActionToEnable,null);
  assert.equal(run('providers','inspect','another-lab','--offline').localResearch,undefined);
  const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://providers/inspect/'+id}})+'\n';
  const reply=JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{...opts,input}));
  assert.deepEqual(JSON.parse(reply.result.contents[0].text).localResearch,dossier.localResearch);
});

test('classification batch validator preserves IDs and rejects unmappable answers', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'minions-batch-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  const script = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs', import.meta.url));
  await writeFile(path.join(cwd, 'spec.json'), JSON.stringify({ids: ['Q-07', 'Q-02'], labels: [0, 1]}));
  async function run(answer) {
    await writeFile(path.join(cwd, 'reply.txt'), answer);
    return spawnSync(process.execPath, [script, 'spec.json', 'reply.txt'], {cwd, encoding: 'utf8'});
  }
  const valid = await run('```json\r\n[["Q-02",1],["Q-07",0]]\r\n```');
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout), [['Q-07', 0], ['Q-02', 1]]);
  const strict = input => spawnSync(process.execPath, [script, '--strict-json', 'spec.json', '-'],
    {cwd, input, encoding: 'utf8'});
  assert.equal(strict('```json\n[["Q-02",1],["Q-07",0]]\n```').status, 1);
  assert.deepEqual(JSON.parse(strict('[["Q-02",1],["Q-07",0]]').stdout), JSON.parse(valid.stdout));
  for (const answer of ['[["1",0],["2",1]]', '[["Q-07",0],["Q-07",1]]',
    '[["Q-07",0]]', '[["Q-07","0"],["Q-02",1]]', 'Here: [["Q-07",0],["Q-02",1]]']) {
    const rejected = await run(answer);
    assert.equal(rejected.status, 1, answer);
    assert.equal(rejected.stdout, '');
  }
  await writeFile(path.join(cwd, 'duplicate-spec.json'), JSON.stringify({ids: ['a', 'b', 'a'], labels: [0]}));
  const invalidSpec = spawnSync(process.execPath, [script, 'duplicate-spec.json', 'reply.txt'], {cwd, encoding: 'utf8'});
  assert.equal(invalidSpec.status, 1);
  assert.equal(invalidSpec.stdout, '');
  assert.match(invalidSpec.stderr, /Duplicate source ID in spec: "a"/);
  const plan = input => spawnSync(process.execPath, [script, '--strict-json', '--plan-retry', 'spec.json', '-'],
    {cwd, input, encoding: 'utf8'});
  for (const [input, expected] of [
    ['[["Q-02",1],["Q-07",0]]', {kept: [['Q-07',0],['Q-02',1]], retryIds: []}],
    ['[["Q-07",0]]', {kept: [['Q-07',0]], retryIds: ['Q-02']}],
    ['[["Q-02","0"]]', {kept: [], retryIds: ['Q-07','Q-02']}],
  ]) {
    const result = plan(input);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), expected);
  }
  for (const input of ['[["Q-02","bad"],["Q-02",1]]', '[["unknown","bad"]]', '[["Q-07"]]']) {
    const result = plan(input);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
  const checkSpec = (...args) => spawnSync(process.execPath, [script, '--check-spec', ...args], {cwd, encoding: 'utf8'});
  const preflight = checkSpec('spec.json');
  assert.equal(preflight.status, 0, preflight.stderr);
  assert.deepEqual(JSON.parse(preflight.stdout), {sourceIds: 2, allowedLabels: 2});
  assert.match(checkSpec('duplicate-spec.json').stderr, /Duplicate source ID in spec: "a"/);
  assert.equal(checkSpec('spec.json', 'reply.txt').status, 1);
  for (const [json, field] of [
    ['{"ids":["a"],"ids":["b"],"labels":[0]}','ids'],
    ['{"ids":["b"],"labels":[1],"la\\u0062els":[0]}','labels'],
  ]) {
    await writeFile(path.join(cwd,'ambiguous.json'),json);
    const outcome=checkSpec('ambiguous.json');
    assert.equal(outcome.status,1);
    assert.ok(outcome.stderr.includes('Duplicate batch specification field: '+field));
  }
  await writeFile(path.join(cwd,'nested.json'),'{"notes":{"ids":[],"labels":[]},"ids":["b"],"labels":[0]}');
  assert.equal(checkSpec('nested.json').status,0);
  await writeFile(path.join(cwd, 'imprecise.json'), '{"ids":["file"],"labels":[9007199254740993]}');
  assert.equal(checkSpec('imprecise.json').status, 1);
  const partial = await run('[["Q-02",1]]');
  assert.match(partial.stderr, /Missing source IDs: \["Q-07"\]/);
  const merge = async supplement => {
    await writeFile(path.join(cwd, 'retry.txt'), supplement);
    return spawnSync(process.execPath, [script, '--merge', 'spec.json', 'reply.txt', 'retry.txt'], {cwd, encoding: 'utf8'});
  };
  const recovered = await merge('[["Q-07",0]]');
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.deepEqual(JSON.parse(recovered.stdout), [['Q-07', 0], ['Q-02', 1]]);
  for (const supplement of ['[]', '[["Q-07",0],["Q-02",1]]', '[["extra",0]]', '[["Q-07",3]]', 'truncated']) {
    const rejected = await merge(supplement);
    assert.equal(rejected.status, 1, supplement);
    assert.equal(rejected.stdout, '');
  }
});

test('batch replies stream through validation, merge and scoring', async t=>{
  const {dir:cwd}=await ownedTempDir(t,'minions-batch-stdin-');
  const script=fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const run=(args,input)=>spawnSync(process.execPath,[script,...args],{cwd,input,encoding:'utf8'});
  await writeFile(path.join(cwd,'spec.json'),'{"ids":["a","b"],"labels":[0,1]}');
  const key='[["a",1],["b",0]]';
  await writeFile(path.join(cwd,'key.json'),key);
  await writeFile(path.join(cwd,'first.txt'),'[["b",0]]');
  assert.equal(run(['spec.json','-'],'[["b",0],["a",1]]').stdout.trim(),key);
  assert.equal(run(['--merge','spec.json','first.txt','-'],'[["a",1]]').stdout.trim(),key);
  assert.equal(run(['--score','spec.json','key.json','-'],key).status,0);
  assert.equal(run(['--score','spec.json','key.json','-'],'[["a",0],["b",0]]').status,2);
  assert.equal(run(['spec.json','-'],'').status,1);
  const utf16=Buffer.from('\ufeff'+key,'utf16le');
  await writeFile(path.join(cwd,'key.json'),utf16);
  assert.equal(run(['--score','spec.json','key.json','-'],Buffer.from(utf16).swap16()).status,0);
  assert.equal(run(['spec.json','-'],utf16.subarray(0,-1)).status,1);
  // A damaged UTF-8 ID must never match a legitimate replacement character in the spec.
  await writeFile(path.join(cwd,'unicode.json'),'{"ids":["\ufffd"],"labels":[0]}');
  const damaged=Buffer.concat([Buffer.from('[["'),Buffer.from([0xff]),Buffer.from('",0]]')]);
  assert.equal(run(['unicode.json','-'],damaged).status,1);
  assert.equal(run(['unicode.json','-'],'[["\ufffd",0]]').status,0);
  const duplicate=run(['--merge','spec.json','-','-'],key);
  assert.equal(duplicate.status,1);
  assert.match(duplicate.stderr,/only one reply/);
});

test('batch scoring distinguishes wrong labels from malformed replies and keys',async t=>{
  const {dir:cwd}=await ownedTempDir(t,'minions-batch-score-');
  const script=fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const write=(file,value)=>writeFile(path.join(cwd,file),JSON.stringify(value));
  const score=()=>spawnSync(process.execPath,[script,'--score','spec','key','first','retry'],{cwd,encoding:'utf8'});
  await write('spec',{ids:['B','A'],labels:[false,0,'0']});
  await write('key',[['A',0],['B',false]]);
  await write('first',[['A','0']]);
  await write('retry',[['B',0]]);
  const wrong=score();
  assert.equal(wrong.status,2,wrong.stderr);
  assert.deepEqual(JSON.parse(wrong.stdout),{total:2,correct:0,mismatches:[
    {id:'B',expected:false,actual:0},{id:'A',expected:0,actual:'0'}]});
  await write('retry',[['B',false]]);
  await write('first',[['A',0]]);
  const correct=score();
  assert.equal(correct.status,0,correct.stderr);
  assert.deepEqual(JSON.parse(correct.stdout),{total:2,correct:2,mismatches:[]});
  await write('key',[['A',0]]);
  const invalid=score();
  assert.equal(invalid.status,1);
  assert.equal(invalid.stdout,'');
  assert.match(invalid.stderr,/Missing source IDs/);
});

test('selective batch scoring separates abstentions and requires a labeled reference',async t=>{
  const {dir:cwd}=await ownedTempDir(t,'minions-selective-score-');
  const script=fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const write=(name,value)=>writeFile(path.join(cwd,name),JSON.stringify(value));
  const run=(mode='--score-selective')=>spawnSync(process.execPath,[script,mode,'spec','key','reply'],{cwd,encoding:'utf8'});
  const spec={ids:['x','y','z'],labels:[false,0,'0'],abstainLabel:false};
  await write('spec',spec);
  await write('key',[['x',0],['y','0'],['z',0]]);
  await write('reply',[['z',false],['y',0],['x',0]]);
  const check=()=>spawnSync(process.execPath,[script,'--check-selective-key','spec','key'],{cwd,encoding:'utf8'});
  assert.deepEqual(JSON.parse(check().stdout),{sourceIds:3,allowedLabels:3,keyedIds:3});
  await write('spec',{...spec,abstainLabel:'false'});
  const badSpec=check();
  assert.equal(badSpec.status,1);
  assert.match(badSpec.stderr,/allowed label/);
  await write('spec',spec);
  const partial=run();
  assert.equal(partial.status,2,partial.stderr);
  assert.deepEqual(JSON.parse(partial.stdout),{total:3,answered:2,correct:1,incorrect:1,abstained:1,
    coverage:2/3,accuracyAmongAnswered:0.5,abstainedIds:['z'],mismatches:[{id:'y',expected:'0',actual:0}]});
  const summary=run('--score-selective-summary');
  const {abstainedIds,mismatches,...metrics}=JSON.parse(partial.stdout);
  assert.deepEqual(JSON.parse(summary.stdout),metrics);
  assert.equal(summary.status,partial.status);
  await write('reply',spec.ids.map(id=>[id,false]));
  const all=JSON.parse(run().stdout);
  assert.equal(all.coverage,0);
  assert.equal(all.accuracyAmongAnswered,null);
  await write('key',spec.ids.map(id=>[id,false]));
  const invalid=run();
  assert.equal(invalid.status,1);
  assert.equal(invalid.stdout,'');
  assert.match(invalid.stderr,/key contains the abstention label/);
  assert.equal(run('--score-selective-summary').status,1);
  assert.equal(check().status,1);
  await write('key',[['x',0]]);
  assert.match(check().stderr,/Missing source IDs/);
  await write('spec',{...spec,ids:[]});
  await write('key',[]);
  await write('reply',[]);
  const empty=run();
  assert.equal(empty.status,0);
  assert.equal(JSON.parse(empty.stdout).coverage,null);
});

test('batch labels retain their decimal value through JSON parsing and output', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'minions-decimal-label-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  const script = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs', import.meta.url));
  await writeFile(path.join(cwd, 'spec.json'), '{"ids":["a"],"labels":[0,1,0.125,9007199254740992]}');
  for (const [literal, expectedStatus] of [
    ['9007199254740993', 1], ['1.0000000000000001', 1], ['1e-400', 1], ['1e400', 1],
    ['1.00', 0], ['125e-3', 0], ['0.000e-500', 0], ['9007199254740992', 0]
  ]) {
    await writeFile(path.join(cwd, 'reply.json'), '[["a",' + literal + ']]');
    const run = spawnSync(process.execPath, [script, 'spec.json', 'reply.json'], {cwd, encoding: 'utf8'});
    assert.equal(run.status, expectedStatus, literal + ': ' + run.stderr);
    if (expectedStatus === 1) assert.match(run.stderr, /loses precision/);
    else assert.deepEqual(JSON.parse(run.stdout), [['a', Number(literal)]]);
  }
  await writeFile(path.join(cwd, 'spec.json'), '{"ids":["a"],"labels":[9007199254740993]}');
  const run = spawnSync(process.execPath, [script, 'spec.json', 'reply.json'], {cwd, encoding: 'utf8'});
  assert.equal(run.status, 1);
  assert.match(run.stderr, /loses precision/);
});

test('CLI and standalone MCP usage select the same history without merging sources',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-history-selection-');
  const workspace=path.join(home,'project');
  await mkdir(workspace);
  const local=path.join(workspace,'.sidekick','observations.ndjson');
  const globalFile=path.join(home,'.free-sidekick','observations.ndjson');
  const override=path.join(home,'override.ndjson');
  const childEnv={...env,HOME:home,USERPROFILE:home,SIDEKICK_ROOT:workspace};
  delete childEnv.SIDEKICK_MEMORY;
  const server=fileURLToPath(new URL('./server.mjs',import.meta.url));
  const uri='sidekick://usage/summary/all';
  const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri}})+'\n';
  for(const [file,model] of [[globalFile,'home'],[local,'workspace'],[override,'explicit']]){
    await mkdir(path.dirname(file),{recursive:true});
    await writeFile(file,JSON.stringify({time:new Date().toISOString(),delegationId:model,model,requests:1})+'\n');
    if(file===override) childEnv.SIDEKICK_MEMORY=file;
    const options={env:childEnv,encoding:'utf8',timeout:15000};
    const cli=JSON.parse(execFileSync(process.execPath,[bin,'usage','--workspace',workspace,'--since','all','--json-period'],options));
    const reply=JSON.parse(execFileSync(process.execPath,[server],{...options,input}));
    const mcp=JSON.parse(reply.result.contents[0].text);
    assert.deepEqual(mcp.periods.all.measured.models.map(item=>item.model),[model]);
    assert.deepEqual(mcp,cli);
  }
});

test('review counts match the full period across CLI and MCP',async t=>{
  const {dir}=await ownedTempDir(t,'minions-review-counts-');
  const memory=path.join(dir,'history.ndjson');
  const time=new Date().toISOString();
  const turn={time,delegationId:'a',turn:1};
  await writeFile(memory,[{...turn,requests:1},{...turn,kind:'answer_review',verdict:'accepted'},
    {...turn,delegationId:'b',requests:1}].map(row=>JSON.stringify(row)).join('\n'));
  const options={env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'};
  const usage=(flag)=>JSON.parse(execFileSync(process.execPath,[bin,'usage','--since','all',flag],options));
  const {completed,answerReviews}=usage('--json-period').periods.all.measured;
  const compact=usage('--reviews');
  assert.deepEqual(compact,{period:'all',completed,answerReviews});
  assert.deepEqual(answerReviews,{accepted:1,incorrect:0,withoutReviewInPeriod:1});
  const request={jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://usage/reviews/all'}};
  const response=JSON.parse(execFileSync(process.execPath,[bin,'serve'],{...options,input:JSON.stringify(request)+'\n'}));
  assert.deepEqual(JSON.parse(response.result.contents[0].text),compact);
});

test('MCP failure reason counts distinguish no failures from unavailable session attribution',async t=>{
  const {dir}=await ownedTempDir(t,'minions-reasons-');
  const memory=path.join(dir,'synthetic.ndjson');
  const proc=spawn(process.execPath,[bin,'serve'],{env:{...env,SIDEKICK_MEMORY:memory,MINIONS_SESSION_ID:'',CLAUDE_CODE_SESSION_ID:'',CODEX_THREAD_ID:''},
    stdio:['pipe','pipe','ignore']});
  t.after(()=>proc.kill());
  const read=async (period,id)=>{
    const result=await rpc(proc,{jsonrpc:'2.0',id,method:'resources/read',params:{uri:'sidekick://usage/reasons/'+period}});
    return JSON.parse(result.result.contents[0].text);
  };
  assert.deepEqual(await read('all',1),{period:'all',unsuccessfulReasons:{}});
  assert.deepEqual(await read('session',2),{period:'session',unsuccessfulReasons:null});
  await writeFile(memory,JSON.stringify({time:'2024-01-02T12:00:00Z',delegationId:'synthetic',
    platform:'fixture',model:'fixture',reason:'rate_limited',error:'private detail'}));
  const result=await read('all',3);
  assert.deepEqual(result,{period:'all',unsuccessfulReasons:{rate_limited:1}});
  const output=execFileSync(process.execPath,[bin,'usage','--since','all','--reasons'],{
    env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'});
  assert.equal(output.trim(),JSON.stringify(result));
});

test('standalone MCP records and displays failed turns from the same startup history',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-live-history-');
  const workspace=path.join(home,'project');
  const local=path.join(workspace,'.sidekick','observations.ndjson');
  await mkdir(path.dirname(local),{recursive:true});
  const childEnv={...env,HOME:home,USERPROFILE:home,SIDEKICK_ROOT:workspace,SIDEKICK_OPENCODE_CLI:'0'};
  delete childEnv.SIDEKICK_MEMORY;
  const server=fileURLToPath(new URL('./server.mjs',import.meta.url));
  for(const localAtStartup of [false,true]){
    const proc=spawn(process.execPath,[server],{env:childEnv,stdio:['pipe','pipe','ignore']});
    t.after(()=>proc.kill());
    const read=async id=>{
      const response=await rpc(proc,{jsonrpc:'2.0',id,method:'resources/read',params:{uri:'sidekick://usage/summary/all'}});
      return JSON.parse(response.result.contents[0].text).periods.all.measured.failed;
    };
    assert.equal(await read(1),0);
    if(!localAtStartup) await writeFile(local,'');
    const call=await rpc(proc,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'delegate',
      arguments:{task:'Synthetic disabled worker',onlyRoute:'oc-deepseek',nativeFallback:false}}});
    const receipt=JSON.parse(call.result.content[0].text);
    assert.equal(receipt.reasonCode,'route_disabled');
    assert.equal(await read(3),1);
    const recorded=await readFile(localAtStartup?local:path.join(home,'.free-sidekick','observations.ndjson'),'utf8');
    assert.ok(recorded.split('\n').filter(Boolean).map(line=>JSON.parse(line))
      .some(event=>event.delegationId===receipt.delegationId && event.kind==='turn_failed'));
    proc.stdin.end();
  }
});

test('CLI and MCP usage panels reconcile the same history for the selected period',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-usage-hosts-');
  const memory=path.join(home,'history.ndjson');
  const now=Date.now();
  const events=Array.from({length:7},(_,i)=>({
    time:new Date(now-(i===6?10:1)*86400000).toISOString(), delegationId:'turn-'+i,
    platform:i===0?'alternate':'provider', model:'model-'+i, inputTokens:10, outputTokens:2,
    outputTokensReported:i!==5, usageComplete:true,
  }));
  await writeFile(memory,events.map(event=>JSON.stringify(event)).join('\n')+'\n');
  const childEnv={...env,SIDEKICK_MEMORY:memory};
  for(const [period,attempts,other] of [['7d',6,1],['all',7,2]]){
    const options={env:childEnv,encoding:'utf8',timeout:15000};
    const cli=execFileSync(process.execPath,[bin,'usage','--workspace',home,'--since',period],options).trimEnd();
    const uri='sidekick://usage/panel/'+period;
    const request={jsonrpc:'2.0',id:1,method:'resources/read',params:{uri}};
    const response=execFileSync(process.execPath,[bin,'serve','--workspace',home],
      {...options,input:JSON.stringify(request)+'\n'});
    const [resource]=JSON.parse(response).result.contents;
    const detailUri = 'sidekick://usage/summary/' + period;
    const detailRequest = {...request, params:{uri:detailUri}};
    const detailResponse = execFileSync(process.execPath, [bin,'serve','--workspace',home],
      {...options,input:JSON.stringify(detailRequest)+'\n'});
    const [detail] = JSON.parse(detailResponse).result.contents;
    assert.equal(detail.mimeType, 'application/json');
    assert.equal(detail.uri, detailUri);
    const full = JSON.parse(execFileSync(process.execPath,[bin,'usage','--workspace',home,'--since',period,'--json'],options));
    assert.deepEqual(JSON.parse(detail.text), {...full,periods:{[period]:full.periods[period]}});
    const selected = execFileSync(process.execPath,[bin,'usage','--workspace',home,'--since',period,'--json-period'],options);
    assert.deepEqual(JSON.parse(selected), JSON.parse(detail.text));
    assert.deepEqual(Object.keys(full.periods).sort(), ['30d','7d','all','session','today']);

    for(const provider of ['provider','absent']){
      const lookup='sidekick://usage/models/'+period+'/'+provider;
      const data=execFileSync(process.execPath,[bin,'serve','--workspace',home],
        {...options,input:JSON.stringify({...request,params:{uri:lookup}})+'\n'});
      const scoped=JSON.parse(JSON.parse(data).result.contents[0].text);
      const cliRows=execFileSync(process.execPath,[bin,'usage','--workspace',home,'--since',period,'--provider',provider],options);
      assert.equal(cliRows.trimEnd(),JSON.parse(data).result.contents[0].text);
      assert.equal(scoped.period,period);
      assert.equal(scoped.provider,provider);
      assert.deepEqual(scoped.models,full.periods[period].measured.models.filter(row=>row.provider===provider));
    }
    assert.equal(resource.text,cli);
    assert.equal(resource.uri,uri);
    assert.ok(cli.includes(attempts+' delegation turns in configured worker history · '+attempts+' attempts'));
    assert.ok(cli.includes('Other models ('+other+')'));
    assert.ok(cli.includes('usage incomplete on 1/'+other));
  }
});

test('doctor identifies only retired Mistral credentials associated with Minions',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'sidekick-retired-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const file=path.join(home,'minions.env');
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:file,MISTRAL_API_KEY:'synthetic-retired-general',SIDEKICK_MISTRAL_FREE_KEY:''};
  function diagnose() {
    const result=spawnSync(process.execPath,[bin,'doctor','--workspace',home],{env:childEnv,encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    const output=result.stdout+result.stderr;
    assert.doesNotMatch(output,/synthetic-retired-/);
    return output.split(/\r?\n/).filter(line=>line.includes('Direct Codestral routing'));
  }
  assert.deepEqual(diagnose(),[]);
  childEnv.SIDEKICK_MISTRAL_FREE_KEY='synthetic-retired-process';
  assert.match(diagnose().join(''),/SIDEKICK_MISTRAL_FREE_KEY in the environment/);
  delete childEnv.SIDEKICK_MISTRAL_FREE_KEY;
  for(const name of ['MISTRAL_API_KEY','SIDEKICK_MISTRAL_FREE_KEY']) {
    await writeFile(file,name+'=synthetic-retired-file');
    assert.ok(diagnose().join('').includes(name+' in '+file));
  }
  await writeFile(file,'');
  const windows=process.platform==='win32';
  const dir=windows?path.join(home,'FreeSidekick','keys'):path.join(home,'free-sidekick');
  const store=path.join(dir,windows?'Mistral.dpapi':'keys.json');
  await mkdir(dir,{recursive:true});
  const original=windows?'synthetic-retired-opaque':'{"mistral":"synthetic-retired-saved"}';
  await writeFile(store,original);
  assert.ok(diagnose().join('').includes(store));
  assert.equal(await readFile(store,'utf8'),original);
});

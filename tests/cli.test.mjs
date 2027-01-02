import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync, execFileSync} from 'node:child_process';
import {readFileSync, existsSync, realpathSync, symlinkSync} from 'node:fs';
import {mkdtemp, writeFile, readFile, readdir, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const bin = fileURLToPath(new URL('../bin/free-sidekick.mjs', import.meta.url));
// Synthetic keys stop the CLI from reading the developer's saved keys.
const env = {...process.env, SIDEKICK_GROQ_FREE_KEY: 'synthetic-groq', SIDEKICK_NVIDIA_FREE_KEY: 'synthetic-nvidia',
  SIDEKICK_OPENROUTER_FREE_KEY: '', SIDEKICK_OVH_ANONYMOUS: '0', SIDEKICK_OPENCODE_CLI: '0', FREELLMAPI_URL: '',
  // Never read the developer's real .env or saved settings in tests.
  SIDEKICK_ENV_FILE: path.join(tmpdir(), 'free-sidekick-no-such.env')};
// First lines of every fake OpenCode CLI that Minions may start: answer the "run --help" preflight with the
// options the isolated worker requires, before the fake does anything else.
const openCodeHelp = "if (process.argv.includes('--help')) { console.log(" +
  JSON.stringify('Usage: opencode run [message..]\n  --standalone\n  --model, -m\n  --agent\n  --format\n  --archived') + "); process.exit(0); }\n";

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
  await writeFile(memory,[attempt,{...attempt,kind:'route_start'},{...attempt,delegationId:'other'}].map(e=>JSON.stringify(e)).join('\n'));
  const run=spawnSync(process.execPath,[bin,'feedback','evidence','fixture'],{env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.doesNotMatch(run.stdout,/private|fixture|sidekick-groq/);
  assert.deepEqual(JSON.parse(run.stdout).attempts,[{route:'uncatalogued',outcome:'failed',reason:'unclassified',requests:1}]);
});
test('provider coverage separates local credentials, trials and catalog routes without leaking values',()=>{
  const settings={...env,SIDEKICK_CLOUDFLARE_FREE_KEY:'synthetic-private-cf',SIDEKICK_CLOUDFLARE_ACCOUNT_ID:''};
  const run=spawnSync(process.execPath,[bin,'providers','coverage'],{env:settings,encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.doesNotMatch(run.stdout,/synthetic-private-cf|synthetic-groq/);
  const rows=JSON.parse(run.stdout).providers;
  const row=id=>rows.find(p=>p.provider===id);
  assert.equal(row('groq').state,'configured');
  assert.ok(row('groq').routeIds.includes('groq'));
  assert.equal(row('opencode').state,'cli_disabled');
  assert.ok(row('opencode').routeIds.includes('oc-nemotron'));
  assert.equal(row('cloudflare').state,'account_id_missing');
  assert.match(row('cerebras').terms,/trial/i);
  assert.match(row('cerebras').setup,/keys set cerebras/);
  assert.equal(row('groq').freeTierCheck.limitsPage,'https://console.groq.com/settings/limits');
  assert.match(row('mistral').setup,/confirms free Codestral API quota/);
  assert.match(row('mistral').termsSource,/docs\.mistral\.ai/);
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
  // Child processes and workspace receipts can expand macOS /var and Windows short paths.
  const dir = await mkdtemp(path.join(realpathSync.native(tmpdir()), prefix));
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

test('terraform-changes preserves planned replacement order and omits raw plan data',()=>{
  const secret='private-fixture-value';
  const row=(actions,extra={})=>({mode:'managed',address:secret,change:{actions,before:{secret},after:{secret}},...extra});
  const plan={format_version:'1.2',configuration:{},complete:false,errored:false,applyable:true,
    resource_changes:[row(['create','delete']),row(['delete','create']),row(['delete'],{action_reason:'delete_because_no_resource_config'}),
      row(['update'],{previous_address:'old.'+secret}),row(['no-op'],{previous_address:'moved.'+secret}),
      row(['delete'],{mode:'data'})],resource_drift:[row(['delete'])],deferred_changes:[{reason:secret,resource_change:row(['create'])}]};
  const run=(body,...args)=>spawnSync(process.execPath,[bin,'terraform-changes',...args],{input:JSON.stringify(body),encoding:'utf8'});
  const result=run(plan);
  assert.equal(result.status,0,result.stderr);
  assert.ok(!result.stdout.includes(secret));
  const report=JSON.parse(result.stdout);
  assert.deepEqual(report.counts,{create:0,update:1,delete:1,replace:2,forget:0,createAndForget:0,read:0,unchanged:1,moved:2,imported:0,unclassified:0});
  assert.equal(report.deferredChanges,1); assert.equal(report.complete,false);
  assert.deepEqual(report.changes.map(c=>c.actions),plan.resource_changes.slice(0,5).map(r=>r.change.actions));
  assert.equal(report.changes[2].reason,'delete_because_no_resource_config');
  assert.equal(JSON.parse(run(plan,'--addresses').stdout).changes[3].previousAddress,'old.'+secret);
  const paths=[['node_config',0,'oauth_scopes'],['labels','private-map-key']];
  plan.resource_changes[0].change.replace_paths=paths;
  for(const flags of [[],['--addresses'],['--replace-paths'],['--addresses','--replace-paths'],['--replace-paths','--addresses']]) {
    const output=run(plan,...flags);
    assert.equal(output.status,0,output.stderr);
    const changes=JSON.parse(output.stdout).changes;
    assert.deepEqual(changes[0].replacePaths,flags.includes('--replace-paths') ? paths : undefined);
    assert.equal(changes[1].replacePaths,undefined);
    assert.equal(changes[0].address,flags.includes('--addresses') ? secret : undefined);
    assert.equal(output.stdout.includes('private-map-key'),flags.includes('--replace-paths'));
  }
  for(const actions of [['create','forget'],['forget','create']]) {
    const forgotten={...plan,resource_changes:[{...row(actions),change:{actions,replace_paths:paths}}]};
    const review=JSON.parse(run(forgotten,'--replace-paths').stdout);
    assert.deepEqual(review.changes[0].replacePaths,paths);
    assert.equal(review.counts.createAndForget,1); assert.equal(review.counts.delete,0);
    assert.ok(!run(forgotten).stdout.includes('private-map-key'));
  }
  plan.resource_changes[0].change.replace_paths=[[{invalid:secret}]];
  const malformed=run(plan,'--replace-paths');
  assert.equal(malformed.status,1); assert.equal(malformed.stdout,''); assert.ok(!malformed.stderr.includes(secret));
  const partial=run({...plan,resource_changes:[row([secret]),{...row(['no-op']),change:{actions:['no-op'],importing:{id:secret}}}]});
  assert.equal(partial.status,0,partial.stderr); assert.ok(!partial.stdout.includes(secret));
  assert.equal(JSON.parse(partial.stdout).counts.unclassified,1);
  assert.equal(JSON.parse(partial.stdout).counts.imported,1);
  for(const bad of [{format_version:'1.0',values:{}},{...plan,format_version:'2.0'},{...plan,resource_changes:[row([null])]},
    {...plan,deferred_changes:null},{...plan,deferred_changes:[null]},
    {...plan,resource_changes:[{address:'data.test.example',mode:'data',change:null}]},{...plan,errored:'false'}]) {
    const failed=run(bad); assert.equal(failed.status,1); assert.equal(failed.stdout,''); assert.ok(!failed.stderr.includes(secret));
  }
});

test('session-check binds a full worker receipt to the fresh marker in this workspace',async t=>{
  const {dir}=await ownedTempDir(t,'minions-chat-check-');
  const run=(args,input='')=>spawnSync(process.execPath,[bin,'session-check',...args],{cwd:dir,input,env,encoding:'utf8'});
  const start=run([]);
  assert.equal(start.status,0,start.stderr);
  const [file]=await readdir(dir);
  const content=await readFile(path.join(dir,file),'utf8');
  const marker=content.split('\n')[1];
  assert.ok(start.stdout.includes(file)); assert.ok(!start.stdout.includes(marker));
  const receipt={delegationId:'fixture',turn:1,status:'completed',served:{provider:'lmstudio',model:'fixture'},answer:file+':2 '+marker,
    attempts:[{delegationId:'fixture',turn:1,platform:'lmstudio',model:'fixture',requests:2,tools:['read_file']}],
    sourceLines:[{file,line:2,text:marker}]};
  const check=reply=>run(['verify',file],JSON.stringify(reply));
  for(const patch of [{status:'unavailable'},{answer:'line 2'},{turn:2},{turn:undefined},{attempts:[{...receipt.attempts[0],turn:undefined}]},
    {served:{provider:'',model:''},attempts:[{...receipt.attempts[0],platform:'',model:''}]},{attempts:[]},{sourceLines:[{file,line:1,text:marker}]},
    {sourceLines:[{file,line:2,text:'other workspace'}]},{served:{provider:'groq',model:'fixture'}}]) {
    assert.equal(check({...receipt,...patch}).status,3);
  }
  const other=content.replace(marker,'00000000-0000-4000-8000-000000000001');
  await writeFile(path.join(dir,file),other);
  assert.equal(check(receipt).status,3);
  assert.equal(await readFile(path.join(dir,file),'utf8'),other);
  await writeFile(path.join(dir,file),content);
  const success=check(receipt);
  assert.equal(success.status,0,success.stderr);
  assert.equal(JSON.parse(success.stdout).sessionDelegation,'verified');
  assert.deepEqual(await readdir(dir),[]);
  assert.equal(check(receipt).status,1);
});

test('a local session check verifies every route attempt and retains its local policy',async t=>{
  const {dir}=await ownedTempDir(t,'minions-local-chat-check-');
  const run=(args,input='')=>spawnSync(process.execPath,[bin,'session-check',...args],{cwd:dir,input,env,encoding:'utf8'});
  for(const args of [['--local','--local'],['--local=false']]) assert.equal(run(args).status,1);
  const start=run(['--local']);
  assert.equal(start.status,0,start.stderr); assert.match(start.stdout,/onlyRoute:"local"/);
  const [file]=await readdir(dir);
  const marker=(await readFile(path.join(dir,file),'utf8')).split('\n')[1];
  assert.ok(!start.stdout.includes(marker));
  const attempt={delegationId:'test',turn:1,platform:'lmstudio',model:'fixture',requests:2,tools:['read_file']};
  const check=attempts=>run(['verify',file],JSON.stringify({delegationId:'test',turn:1,status:'completed',
    served:{provider:attempts.at(-1).platform,model:'fixture'},answer:marker,
    sourceLines:[{file,line:2,text:marker}],attempts}));
  assert.equal(check([{...attempt,platform:'groq'}]).status,3);
  assert.equal(check([{...attempt,platform:'groq',error:'no response'},attempt]).status,3);
  assert.equal(check([null,attempt]).status,3);
  const unavailable=run(['verify',file],JSON.stringify({onlyRoute:'local',status:'unavailable',reasonCode:'route_disabled',attempts:[]}));
  assert.equal(unavailable.status,3);
  assert.match(JSON.parse(unavailable.stdout).nextCheck,/connect local/);
  assert.ok(existsSync(path.join(dir,file)));
  assert.equal(check([{...attempt,platform:'ollama',error:'unavailable'},attempt]).status,0);
  assert.ok(!existsSync(path.join(dir,file)));
});

test('an exact runtime session check rejects fallback to another local worker',async t=>{
  const {dir}=await ownedTempDir(t,'minions-runtime-chat-check-');
  const run=(args,input='')=>spawnSync(process.execPath,[bin,'session-check',...args],{cwd:dir,input,env,encoding:'utf8'});
  assert.equal(run(['--runtime','unknown']).status,1);
  const runtime='docker-model-runner';
  const start=run(['--runtime',runtime]);
  assert.equal(start.status,0,start.stderr);
  assert.match(start.stdout,/onlyRoute:"docker-model-runner"/);
  const [file]=await readdir(dir);
  const marker=(await readFile(path.join(dir,file),'utf8')).split('\n')[1];
  assert.ok(!start.stdout.includes(marker));
  const attempt={delegationId:'test',turn:1,platform:runtime,model:'fixture',requests:2,tools:['read_file']};
  const check=attempts=>run(['verify',file],JSON.stringify({delegationId:'test',turn:1,status:'completed',
    served:{provider:attempts.at(-1).platform,model:'fixture'},answer:marker,sourceLines:[{file,line:2,text:marker}],attempts}));
  assert.equal(check([{...attempt,platform:'ollama'}]).status,3);
  assert.equal(check([{...attempt,platform:'ollama',error:'unavailable'},attempt]).status,3);
  assert.equal(check([attempt]).status,0);
  assert.ok(!existsSync(path.join(dir,file)));
});

test('host-status checks the Copilot launcher and its delegation tool filter',()=>{
  const entry={enabled:true,command:process.execPath,args:[bin,'serve','--workspace',process.cwd()],tools:['delegate'],env:{key:'private-sentinel'}};
  const cases=[
    [{mcpServers:{'free-sidekick':entry}},0,'project-launcher-listed'],
    [{mcpServers:{'free-sidekick':{...entry,tools:['*']}}},0,'project-launcher-listed'],
    [{mcpServers:{'free-sidekick':{...entry,tools:[]}}},3,'delegate-not-enabled'],
    [{mcpServers:{'free-sidekick':{...entry,url:'private-sentinel'}}},3,'different-launcher'],
    [{mcpServers:{'free-sidekick':{...entry,enabled:false}}},3,'disabled'],
    [{mcpServers:{}},3,'missing'],[{mcpServers:{'free-sidekick':null}},1], [[],1]
  ];
  for(const [data,code,status] of cases) {
    const result=spawnSync(process.execPath,[bin,'host-status','copilot'],{env,input:JSON.stringify(data),encoding:'utf8'});
    assert.equal(result.status,code,result.stderr);
    assert.doesNotMatch(result.stdout+result.stderr,/private-sentinel/);
    if(status) {
      const report=JSON.parse(result.stdout);
      assert.equal(report.status,status);
      assert.equal(report.sessionDelegation,'unchecked');
    } else assert.equal(result.stdout,'');
  }
});

test('host-status reads the Claude Code server report without repeating it', () => {
  const report = ({status = '✔ Connected', issue, command = process.execPath, args = [bin, 'serve', '--workspace', process.cwd()], type = 'stdio'} = {}) =>
    `free-sidekick:\n  Scope: Project config (shared via .mcp.json)\n  Status: ${status}\n${issue ? `  Issue: ${issue}\n` : ''}  Type: ${type}\n  Command: ${command}\n  Args: ${args.join(' ')}\n  Environment:\n    TOKEN=fixture-secret-value\n\nTo remove this server, run: claude mcp remove free-sidekick -s project\n`;
  const check = input => {
    const result = spawnSync(process.execPath, [bin, 'host-status', 'claude'], {input, env, encoding: 'utf8'});
    assert.ok(!(result.stdout + result.stderr).includes('fixture-secret-value'), 'server settings are never repeated');
    return result;
  };
  for (const [input, status, code] of [
    [report(), 'project-launcher-listed', 0],
    [report().replace(/\n/g, '\r\n'), 'project-launcher-listed', 0],
    [report({args: [bin, 'serve']}), 'unscoped-launcher-listed', 0],
    [report({status: '⏸ Pending approval (run `claude` here and approve when asked)'}), 'pending-approval', 3],
    // A PowerShell 5.1 pipe replaces symbols it cannot encode.
    [report({status: '? Pending approval (run `claude` here and approve when asked)'}), 'pending-approval', 3],
    [report({status: '✘ Failed to connect'}), 'connection-failed', 3],
    // The handshake worked but Claude Code has no Minions tools, so this must not count as success.
    [report({status: '! Connected · tools fetch failed', issue: 'boom'}), 'connection-failed', 3],
    [report({status: '? Connected ? tools fetch failed', issue: 'boom'}), 'connection-failed', 3],
    [report({status: '✘ Rejected (see disabledMcpjsonServers in settings)'}), 'rejected', 3],
    [report({status: '⊘ Disabled for this project (re-enable via /mcp)'}), 'disabled', 3],
    [report({status: 'Not checked (folder not trusted; run `claude` here)'}), 'connection-unknown', 3],
    [report({status: '✔ Connected with a new caveat'}), 'connection-unknown', 3],
    [report({status: 'Not Connected'}), 'connection-unknown', 3],
    [report({status: 'Something new'}), 'connection-unknown', 3],
    [report({args: ['/elsewhere/free-sidekick.mjs', 'serve']}), 'different-launcher', 3],
    [report({command: 'other-node'}), 'different-launcher', 3],
    [report({type: 'http'}), 'different-launcher', 3],
    ['No MCP server named "free-sidekick". Configured servers: other\n', 'missing', 3],
    ['', 'no-report', 3]
  ]) {
    const result = check(input);
    assert.equal(result.status, code, status + ': ' + result.stderr);
    const value = JSON.parse(result.stdout);
    assert.equal(value.host, 'claude');
    assert.equal(value.status, status);
    assert.equal(value.sessionDelegation, 'unchecked');
    assert.ok(value.nextCheck);
  }
  // Plugin installs use another server name, so the advice must not lead to a second registration.
  for (const input of ['', 'No MCP server named "free-sidekick". Configured servers: plugin:free-sidekick:free-sidekick\n'])
    assert.match(JSON.parse(check(input).stdout).nextCheck, /plugin:free-sidekick:free-sidekick.*\/mcp/);
  const unrelated = check('some other command output\n');
  assert.equal(unrelated.status, 1);
  assert.match(unrelated.stderr, /claude mcp get free-sidekick/);
});
test('host-status claude explains a path that the shell pipe garbled and ignores drive-letter case', async t => {
  const {dir} = await ownedTempDir(t, 'minions-host-José-');
  const check = (args, cwd = dir) => {
    const input = `free-sidekick:\n  Status: ✔ Connected\n  Type: stdio\n  Command: ${process.execPath}\n  Args: ${args}\n`;
    const result = spawnSync(process.execPath, [bin, 'host-status', 'claude'], {cwd, input, env, encoding: 'utf8'});
    return [JSON.parse(result.stdout).status, result.status];
  };
  const args = [bin, 'serve', '--workspace', dir].join(' ');
  assert.deepEqual(check(args), ['project-launcher-listed', 0]);
  for (const garbled of ['?', '??', 'Ã©', '├⌐']) assert.deepEqual(check(args.replace('é', garbled)), ['path-unreadable', 3], garbled);
  assert.deepEqual(check(args.replace('José', 'Jane')), ['different-launcher', 3]);
  const swapped = args.replace(/\b[A-Za-z]:/g, drive => drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase());
  if (process.platform === 'win32') assert.deepEqual(check(swapped), ['project-launcher-listed', 0]);
});
test('host-status distinguishes a listed launcher from a verified delegation', () => {
  const check = input => spawnSync(process.execPath, [bin, 'host-status', 'codex'], {input, env, encoding:'utf8'});
  const entry = {name:'free-sidekick',enabled:true,transport:{type:'stdio',command:process.execPath,
    args:[bin,'serve','--workspace',process.cwd()],env:{TOKEN:'private-sentinel'}}};
  function expect(rows, code, status) {
    const result = check(JSON.stringify(rows));
    assert.equal(result.status, code, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, status);
    assert.equal(report.sessionDelegation, 'unchecked');
    assert.doesNotMatch(result.stdout + result.stderr, /private-sentinel/);
  }
  expect([entry], 0, 'project-launcher-listed');
  expect([{...entry, transport:{...entry.transport,args:[bin,'serve']}}], 0, 'unscoped-launcher-listed');
  expect([{...entry, transport:{...entry.transport,command:'different-node'}}], 3, 'different-launcher');
  expect([{...entry,enabled:false}], 3, 'disabled');
  expect([], 3, 'missing');
  for (const invalid of ['', '{}', '[null]', JSON.stringify([entry,entry])]) {
    const result = check(invalid);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});

test('po-entry selects one active gettext message with context and plural citations',async t=>{
  const {dir}=await ownedTempDir(t,'minions-po-');
  const file=path.join(dir,'messages.po');
  await writeFile(file,['#~ msgid "thing"','#~ msgstr "obsolete"','msgid "thing"','msgstr "plain"',
    '#: src/menu.js:10','#, fuzzy','msgctxt "menu"','msgid ""','"thing"','msgid_plural "things"',
    'msgstr[0] "un"','msgstr[1] ""','"deux"','msgid "other"','msgstr "private-neighbor"'].join('\r\n'));
  const run=(...args)=>spawnSync(process.execPath,[bin,'po-entry',file,...args],{env,encoding:'utf8'});
  for (const args of [['thing'],['missing'],['thing','--context','wrong']]) {
    const result=run(...args);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
  }
  const result=run('thing','--context','menu');
  assert.equal(result.status,0,result.stderr);
  const packet=JSON.parse(result.stdout);
  assert.deepEqual(packet.fields.msgid,{line:8,endLine:9,text:'thing'});
  assert.deepEqual(packet.fields['msgstr[1]'],{line:12,endLine:13,text:'deux'});
  assert.deepEqual(packet.comments,[{line:5,text:'#: src/menu.js:10'},{line:6,text:'#, fuzzy'}]);
  assert.doesNotMatch(result.stdout,/obsolete|private-neighbor/);
  assert.equal(JSON.parse(run('thing','--no-context').stdout).fields.msgstr.text,'plain');
  await writeFile(file,'msgid "Open"\nmsgstr "Open\tCtrl+O"\nmsgid "Save"\nmsgstr "Enregistrer"');
  const withTab=JSON.parse(run('Open').stdout);
  assert.deepEqual(withTab.fields.msgstr,{line:2,endLine:2,text:'Open\tCtrl+O'});
  const afterTab=run('Save');
  assert.equal(afterTab.status,0,afterTab.stderr);
  assert.equal(JSON.parse(afterTab.stdout).fields.msgstr.line,4);
  assert.doesNotMatch(afterTab.stdout,/Ctrl\+O/);
  for (const invalid of ['msgstr "private"\nmsgid "thing"', 'msgid "thing"\nmsgstr[0] "private"',
    'msgid "thing"\nmsgid_plural "things"\nmsgstr "private"']) {
    await writeFile(file,invalid);
    const bad=run('thing');
    assert.equal(bad.status,1);
    assert.equal(bad.stdout,'');
    assert.doesNotMatch(bad.stderr,/private/);
  }
});

test('locale-entries-in selects the named object and keeps original source lines',async t=>{
  const {dir}=await ownedTempDir(t,'minions-locale-module-');
  const file=path.join(dir,'messages.json');
  await writeFile(file,'{\r\n"other":{"open":"neighbor"},\r"contents":\n{\n"a/b~c":{\n"open":\n["one",\n"two"],\n"--help":"value"\n}}}');
  const run=(pointer,...keys)=>spawnSync(process.execPath,[bin,'locale-entries-in',file,pointer,...keys],{env,encoding:'utf8'});
  const pointer='/contents/a~1b~0c';
  const result=run(pointer,'open','--help','missing');
  assert.equal(result.status,0,result.stderr);
  const packet=JSON.parse(result.stdout);
  assert.equal(packet.modulePointer,pointer);
  assert.deepEqual(packet.entries,[
    {key:'open',keyLine:6,valueLine:7,endLine:8,formLines:[7,8],value:['one','two']},
    {key:'--help',keyLine:9,valueLine:9,endLine:9,value:'value'},
    {key:'missing',missing:true}
  ]);
  assert.doesNotMatch(result.stdout,/neighbor/);
  for (const invalid of ['/absent','/other/open','/contents/a~3','contents']) {
    const bad=run(invalid,'open');
    assert.equal(bad.status,1);
    assert.equal(bad.stdout,'');
  }
  await writeFile(file,'{"a":{"x":"first"},"\\u0061":{"x":"second"}}');
  assert.equal(run('/a','x').status,1);
});

test('locale-entries returns only selected strings and original physical line ranges',async t=>{
  const {dir}=await ownedTempDir(t,'minions-locale-');
  const file=path.join(dir,'messages.json');
  const run=(...keys)=>spawnSync(process.execPath,[bin,'locale-entries',file,...keys],{env,encoding:'utf8'});
  await writeFile(file,'\uFEFF{\r\n"other":{"a.b":"unrelated"},\r"a.b":\n[\n"}\\\"[",\r"two"\r\n],\n"__proto__":"ok"}');
  const result=run('__proto__','absent','a.b');
  assert.equal(result.status,0,result.stderr);
  const {entries,sha256}=JSON.parse(result.stdout);
  assert.deepEqual(entries,[
    {key:'__proto__',keyLine:8,valueLine:8,endLine:8,value:'ok'},
    {key:'absent',missing:true},
    {key:'a.b',keyLine:3,valueLine:4,endLine:7,formLines:[5,6],value:['}"[','two']}
  ]);
  const {createHash}=await import('node:crypto');
  assert.equal(sha256,createHash('sha256').update(await readFile(file)).digest('hex'));
  assert.doesNotMatch(result.stdout,/unrelated/);
  const flagKeys = ['--help','-h','--_','another'];
  await writeFile(file, JSON.stringify(Object.fromEntries(flagKeys.map(key=>[key,'literal']))));
  const literal = run(...flagKeys);
  assert.equal(literal.status,0,literal.stderr);
  assert.deepEqual(JSON.parse(literal.stdout).entries.map(entry=>entry.key),flagKeys);
  for(const invalid of ['{"x":"one","\\u0078":"two"}','{"x":{"private":"unrelated"}}','{"x":"unrelated",}']) {
    await writeFile(file,invalid);
    const bad=run('x');
    assert.equal(bad.status,1);
    assert.equal(bad.stdout,'');
    assert.doesNotMatch(bad.stderr,/unrelated/);
  }
});

test('npm-lock distinguishes declarations from recorded install locations', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'minions-npm-lock-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  const name = '@demo/linux-x64';
  const packages = {
    '': {},
    'node_modules/tool': {optionalDependencies:{[name]:'1'}},
    ['node_modules/' + name]: {version:'1', optional:true},
    ['workspaces/app/node_modules/' + name]: {link:true},
    ['workspaces/' + name]: {version:'2'}
  };
  const check = (...args) => spawnSync(process.execPath, [bin, 'npm-lock', name, ...args], {cwd, env, encoding:'utf8'});
  const file = path.join(cwd, 'package-lock.json');
  await writeFile(file, JSON.stringify({lockfileVersion:3, packages}));
  let result = check();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {package:name, optionalDeclarations:1, recordedLocations:2, linkedLocations:1});
  for (const scoped of ['@team/_adapter', '@team/-adapter']) {
    const lock = {lockfileVersion:3, packages:{'':{optionalDependencies:{[scoped]:'1'}}, ['node_modules/' + scoped]:{version:'1'}}};
    await writeFile(file, JSON.stringify(lock));
    result = spawnSync(process.execPath, [bin, 'npm-lock', scoped], {cwd, env, encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {package:scoped, optionalDeclarations:1, recordedLocations:1, linkedLocations:0});
  }
  delete packages['node_modules/' + name];
  delete packages['workspaces/app/node_modules/' + name];
  await writeFile(file, JSON.stringify({lockfileVersion:2, packages, dependencies:{[name]:{version:'1'}}}));
  result = check('package-lock.json');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {package:name, optionalDeclarations:1, recordedLocations:0, linkedLocations:0});
  await writeFile(file, JSON.stringify({lockfileVersion:1, dependencies:{}}));
  result = check();
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
});

test('compose-env reports only the requested service variable state',()=>{
  const run=(input,key='TOKEN',service='api')=>spawnSync(process.execPath,[bin,'compose-env',service,key],{input,encoding:'utf8'});
  const secret='private-fixture-value';
  const config=JSON.stringify({services:{api:{environment:{TOKEN:secret,EMPTY:'',UNRESOLVED:null,'discovery.type':'single-node'}},other:{environment:{ELSEWHERE:secret}}}});
  for(const [key,status] of [['TOKEN','set'],['discovery.type','set'],['EMPTY','empty'],['UNRESOLVED','unresolved'],['ELSEWHERE','absent'],['constructor','absent']]) {
    const result=run(config,key);
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout),{service:'api',variable:key,status});
    assert.equal(result.stderr,'');
  }
  for(const result of [run(secret),run(config,'TOKEN='+secret),run(config,'TOKEN','missing'),run('{"services":{"api":{"environment":[]}}}')]) {
    assert.equal(result.status,1); assert.equal(result.stdout,''); assert.ok(!result.stderr.includes(secret));
  }
});

test('match-issue binds the verdict to the cited shortlist entry or abstains',async t=>{
  const {dir}=await ownedTempDir(t,'minions-issue-');
  const files=['incoming.md','one.md','two.md'];
  for(const [i,file] of files.entries()) await writeFile(path.join(dir,file),'issue detail '+i+'\n');
  const mock=path.join(dir,'mock.mjs');
  await writeFile(mock,`globalThis.fetch=async(url,opts)=>{
    if(process.env.TEST_REQUEST_MARKER) (await import('node:fs')).writeFileSync(process.env.TEST_REQUEST_MARKER,'requested');
    if(!String(url).includes('groq.com')) throw Error('unexpected URL');
    const {model,messages}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:process.env.TEST_REPORT} :
      {role:'assistant',tool_calls:${JSON.stringify(files)}.map((file,i)=>({id:'r'+i,type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}}))};
    return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:4}});
  }`);
  const quotes=files.map((file,i)=>({location:file+':1',quote:'issue detail '+i}));
  const run=(candidate,evidence)=>spawnSync(process.execPath,[bin,'match-issue',...files],{cwd:dir,
    env:{...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,SIDEKICK_NVIDIA_FREE_KEY:'',
      TEST_REPORT:JSON.stringify({candidate,evidence,finding:'Finding',nextCheck:'Check the version.'}),
      NODE_OPTIONS:'--import='+pathToFileURL(mock).href},encoding:'utf8'});
  const matched=run(2,[quotes[0],quotes[2]]);
  assert.equal(matched.status,0,matched.stderr);
  assert.equal(JSON.parse(matched.stdout).candidate,'two.md');
  const abstained=run(null,[quotes[0]]);
  assert.equal(abstained.status,0,abstained.stderr);
  assert.equal(JSON.parse(abstained.stdout).candidate,null);
  for(const rejected of [run(1,[quotes[0],quotes[2]]),run(2,[quotes[2]]),run(null,[quotes[1]]),
    run(2,[quotes[0],{...quotes[2],quote:'wrong'}]),run('2',quotes),run(3,quotes),run(undefined,quotes)]) {
    assert.equal(rejected.status,1); assert.equal(rejected.stdout,'');
  }
  const project=path.join(dir,'project'), marker=path.join(dir,'requests');
  await mkdir(project); await writeFile(path.join(project,'ticket.md'),'ticket');
  const outside=spawnSync(process.execPath,[bin,'match-issue','ticket.md','../one.md'],{cwd:project,encoding:'utf8',
    env:{...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,SIDEKICK_NVIDIA_FREE_KEY:'',
      TEST_REQUEST_MARKER:marker,NODE_OPTIONS:'--import='+pathToFileURL(mock).href}});
  assert.equal(outside.status,1); assert.equal(outside.stdout,'');
  assert.match(outside.stderr.trim(),/^free-sidekick: File outside permitted source scope$/);
  await assert.rejects(readFile(marker),{code:'ENOENT'});
});

test('check-command requires two distinct sources, a known verdict and verified excerpts',async t=>{
  const {dir}=await ownedTempDir(t,'minions-runbook-');
  await writeFile(path.join(dir,'deploy.md'),'widget publish --force\n');
  await writeFile(path.join(dir,'help.txt'),'--force was replaced by --confirm\n');
  const mock=path.join(dir,'worker.mjs');
  await writeFile(mock,`globalThis.fetch=async(url,opts)=>{
    if(!String(url).includes('groq.com')) throw Error('unexpected URL');
    const {model,messages}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:process.env.TEST_REPORT} :
      {role:'assistant',tool_calls:['deploy.md','help.txt'].map((file,i)=>({id:'r'+i,type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}}))};
    return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:4}});
  };`);
  const evidence=[{location:'deploy.md:1',quote:'publish --force'},{location:'help.txt:1',quote:'replaced by --confirm'}];
  const run=(changes={},help='help.txt')=>spawnSync(process.execPath,[bin,'check-command','deploy.md',help],{cwd:dir,
    env:{...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,SIDEKICK_NVIDIA_FREE_KEY:'',
      TEST_REPORT:JSON.stringify({verdict:'conflict',finding:'The runbook uses a replaced flag.',nextCheck:'Check the installed version.',evidence,...changes}),
      NODE_OPTIONS:'--import='+pathToFileURL(mock).href},encoding:'utf8'});
  const ok=run();
  assert.equal(ok.status,0,ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout).sourceLines.map(row=>row.text),['widget publish --force','--force was replaced by --confirm']);
  for(const bad of [run({verdict:'yes'}),run({evidence:[evidence[0]]}),run({evidence:[evidence[0],{...evidence[1],quote:'invented'}]}),run({},'./deploy.md')]) {
    assert.equal(bad.status,1); assert.equal(bad.stdout,'');
  }
});

test('upgrade-check verifies every quoted line and requires both the local file and pinned guide',async t=>{
  const {dir}=await ownedTempDir(t,'minions-upgrade-');
  await writeFile(path.join(dir,'config.yaml'),'version: legacy\nselector: {}\n');
  const guide='https://github.com/example/project/blob/'+'a'.repeat(40)+'/migration.md#L2-L3';
  const mock=path.join(dir,'worker.mjs');
  await writeFile(mock,`globalThis.fetch=async(url,opts)=>{
    if(String(url)===process.env.TEST_GUIDE.replace('github.com','raw.githubusercontent.com').replace('/blob/','/').split('#')[0])
      return new Response('Guide header\\nLegacy is removed.\\nEmpty selectors change meaning.\\n');
    if(!String(url).includes('groq.com')) throw Error('unexpected URL');
    const {model,messages}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:process.env.TEST_REPORT} :
      {role:'assistant',tool_calls:['config.yaml',process.env.TEST_GUIDE].map((file,i)=>({id:'r'+i,type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}}))};
    return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:4}});
  };`);
  const local={location:'config.yaml:1',quote:'version: legacy'};
  const rule={location:guide+':2',quote:'Legacy is removed.'};
  const run=(evidence,url=guide)=>spawnSync(process.execPath,[bin,'upgrade-check','config.yaml','v2',...[url].flat()],{cwd:dir,
    env:{...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,SIDEKICK_NVIDIA_FREE_KEY:'',TEST_GUIDE:Array.isArray(url)?url[1]:guide,
      TEST_REPORT:JSON.stringify({finding:'Legacy setting',behaviorChange:'Selector may broaden',nextCheck:'Inspect selector',evidence}),
      NODE_OPTIONS:'--import='+pathToFileURL(mock).href},encoding:'utf8'});
  const good=run([local,rule]);
  assert.equal(good.status,0,good.stderr);
  assert.deepEqual(JSON.parse(good.stdout).sourceLines,[{file:'config.yaml',line:1,text:local.quote},{file:guide,line:2,text:rule.quote}]);
  await writeFile(path.join(dir,'guide.md'),'Header\nLegacy is removed.\n');
  const saved=run([local,{...rule,location:'guide.md:2'}],['--guide-file','guide.md']);
  assert.equal(saved.status,0,saved.stderr);
  assert.deepEqual(JSON.parse(saved.stdout).sourceLines[1],{file:'guide.md',line:2,text:rule.quote});
  const missing=run([],['--guide-file','missing.md']);
  assert.equal(missing.status,1); assert.equal(missing.stdout,'');
  assert.match(missing.stderr.trim(),/^free-sidekick: Cannot inspect input 2: missing\.md$/);
  const alias=run([],['--guide-file','./config.yaml']);
  assert.equal(alias.status,1); assert.equal(alias.stdout,''); assert.match(alias.stderr,/separate/);
  for(const [evidence,message] of [
    [[local],/Missing verified evidence for input 2/],
    [[rule],/Missing verified evidence for input 1/],
    [[local,rule,{...rule,location:guide+':3'}],/Evidence item 3 quote does not match/],
    [[local,{...rule,quote:'fabricated'}],/Evidence item 2 quote does not match/],
    [[local,{...rule,location:'invented.txt:3'}],/Evidence item 2 does not identify a verified source line/],
    [[local,{...rule,quote:' '}],/Evidence item 2 requires a nonblank quote/],
    [[],/nonempty evidence array/]
  ]) {
    const bad=run(evidence);
    assert.equal(bad.status,1); assert.equal(bad.stdout,''); assert.match(bad.stderr,message); assert.doesNotMatch(bad.stderr,/fabricated|invented.txt/);
  }
  for(const url of [guide.replace('a'.repeat(40),'main'),guide.replace('/migration.md','/%2e%2e/main/migration.md')]) {
    const floating=run([local,rule],url);
    assert.equal(floating.status,1); assert.equal(floating.stdout,''); assert.match(floating.stderr,/full commit SHA/);
  }
});

test('CI triage requires a source-backed finding and prints the served model',async t=>{
  const {dir}=await ownedTempDir(t,'minions-triage-');
  await writeFile(path.join(dir,'build.log'),'setup\nERROR expected 2, got 3\nexit 1\n');
  const mock=path.join(dir,'worker.mjs');
  await writeFile(mock,`globalThis.fetch=async(url,opts)=>{
    if(!String(url).includes('groq.com')) throw Error('unexpected URL');
    const {model,messages,tools,tool_choice}=JSON.parse(opts.body);
    if(model!=='openai/gpt-oss-120b') throw Error('unexpected model');
    if(messages.at(-1).role==='tool') {
      const paged=messages.at(-1).content.includes('[Continue read_file');
      if(paged!==Boolean(tools) || (!paged && tool_choice!==undefined)) throw Error('unexpected answer tool settings');
    }
    const message=messages.at(-1).role==='tool' ?
      {role:'assistant',content:process.env.TEST_FINDING} :
      {role:'assistant',tool_calls:[{id:'r',type:'function',function:{name:'read_file',arguments:JSON.stringify({file:process.env.TEST_LOG})}}]};
    return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:4}});
  };`);
  const run=(finding,...args)=>spawnSync(process.execPath,[bin,'triage',...args],{cwd:dir,
    env:{...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,SIDEKICK_NVIDIA_FREE_KEY:'',TEST_FINDING:finding,TEST_LOG:args[0],
      NODE_OPTIONS:'--import='+pathToFileURL(mock).href},encoding:'utf8'});
  const answer={finding:'The counter exceeded its limit.',location:'line 2',quote:'expected 2, got 3',nextCheck:'Inspect the counter.'};
  const good=run(JSON.stringify(answer),'build.log');
  assert.equal(good.status,0,good.stderr);
  const receipt=JSON.parse(good.stdout);
  assert.deepEqual(receipt.sourceLines,[{file:'build.log',line:2,text:'ERROR expected 2, got 3'}]);
  assert.equal(receipt.served.provider,'groq');
  assert.equal(receipt.finding,answer.finding);
  assert.equal(receipt.quote,answer.quote);
  assert.equal(receipt.nextCheck,answer.nextCheck);
  const review=(turn,verdict)=>spawnSync(process.execPath,[bin,'review-answer',receipt.delegationId,turn,verdict,'--workspace',dir],
    {env:{...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir},encoding:'utf8'});
  const memoryFile=env.SIDEKICK_MEMORY || path.join(dir,'.free-sidekick','observations.ndjson');
  const originalHistory=await readFile(memoryFile,'utf8');
  await writeFile(memoryFile,originalHistory.trimEnd());
  for(const verdict of ['accepted','accepted','incorrect']) {
    const checked=review('1',verdict);
    assert.equal(checked.status,0,checked.stderr);
    assert.equal(JSON.parse(checked.stdout).verdict,verdict);
  }
  const invalid=review('2','accepted');
  assert.equal(invalid.status,1); assert.equal(invalid.stdout,''); assert.match(invalid.stderr,/No completed worker receipt/);
  for(const finding of ['see build.log:4','uncited diagnosis',...[
    {location:'line 3'},{quote:'expected 3'},{quote:' '},{nextCheck:''},{finding:''}
  ].map(change=>JSON.stringify({...answer,...change}))]) {
    const bad=run(finding,'build.log');
    assert.equal(bad.status,1); assert.equal(bad.stdout,''); assert.match(bad.stderr,/no verifiable/);
  }
  await writeFile(path.join(dir,'paged.log'),'setup\nERROR expected 2, got 3\n'+'progress\n'.repeat(81));
  const paged=run(JSON.stringify(answer),'paged.log');
  assert.equal(paged.status,0,paged.stderr);
  const tapFile='unit results.TAP';
  await writeFile(path.join(dir,tapFile),'TAP version 13\nnot ok 1 - pending # TODO upstream\nnot ok 2 - counter expected 2, got 3\n1..2\n');
  const tap=run(JSON.stringify({...answer,location:'line 3'}),tapFile);
  assert.equal(tap.status,0,tap.stderr);
  assert.deepEqual(JSON.parse(tap.stdout).sourceLines,[{file:tapFile,line:3,text:'not ok 2 - counter expected 2, got 3'}]);
  for(const [input,diagnostic] of [['missing.tap',/Workspace input not found/],['../outside.tap',/File outside permitted source scope/]]){
    const rejected=run(JSON.stringify(answer),input);
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
    assert.match(rejected.stderr.trim(),diagnostic);
    assert.equal(rejected.stderr.trim().split(/\r?\n/).length,1);
  }
  const textFile='build output.txt';
  await writeFile(path.join(dir,textFile),'setup\nERROR expected 2, got 3\nexit 1\n');
  const text=run(JSON.stringify(answer),textFile);
  assert.equal(text.status,0,text.stderr);
  assert.deepEqual(JSON.parse(text.stdout).sourceLines,[{file:textFile,line:2,text:'ERROR expected 2, got 3'}]);
  const local=run('','build.log','--local');
  assert.equal(local.status,1); assert.equal(local.stdout,''); assert.match(local.stderr,/local/i);
});

async function workspaceCheckFixture(dir) {
  const stub=path.join(dir,'stub.mjs');
  await writeFile(stub,`let failedModel;
globalThis.fetch=async (url,options)=>{
    if (String(url).endsWith('/models')) return Response.json({data:[{id:'fixture'}]});
    if (!String(url).endsWith('/chat/completions')) throw Error('offline');
    const body=JSON.parse(options.body);
    if(body.tools?.some(tool=>tool.function.name==='record_marker')){
      failedModel ??= String(url);
      const value=/value "([^"]+)"/.exec(body.messages.at(-1).content)[1];
      const message=String(url)===failedModel ? {role:'assistant',content:'No tool support.'}
        : {role:'assistant',tool_calls:[{id:'p',type:'function',function:{name:'record_marker',arguments:JSON.stringify({value})}}]};
      return Response.json({model:body.model,choices:[{message}]});
    }
    const file=JSON.stringify(body.messages).match(/minions-session-[a-f0-9-]+\\.txt/)?.[0];
    const read=body.messages.find(message=>message.role==='tool');
    const marker=read?.content.match(/2: ([a-f0-9-]{36})/)?.[1];
    const message=read ? {role:'assistant',content:file+':2 '+marker}
      : {role:'assistant',tool_calls:[{id:'r',type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}}]};
    return Response.json({model:body.model,choices:[{message,finish_reason:read?'stop':'tool_calls'}],usage:{prompt_tokens:1,completion_tokens:1}});
  };`);
  return {NODE_OPTIONS:'--import='+pathToFileURL(stub).href};
}

test('verify_workspace checks the active root and a fresh tool-backed read', async t => {
  const {workspace,child}=await serveInTempWorkspace(t,'minions-workspace-check-',workspaceCheckFixture);
  const check=async(id,args)=>{
    const reply=await rpc(child,{jsonrpc:'2.0',id,method:'tools/call',params:{name:'verify_workspace',arguments:args}});
    assert.ok(!reply.result.isError,reply.result.content[0].text);
    return JSON.parse(reply.result.content[0].text);
  };
  const requested = path.dirname(workspace);
  const mismatch = await check(1,{workspace:requested});
  assert.equal(mismatch.sessionDelegation,'unverified');
  assert.equal(mismatch.reason,'workspace_mismatch');
  assert.equal(mismatch.boundWorkspace,realpathSync(workspace));
  assert.equal(mismatch.requestedWorkspace,realpathSync(requested));
  assert.equal(mismatch.workspace,mismatch.boundWorkspace);
  assert.equal(mismatch.expected,mismatch.requestedWorkspace);
  const first=await check(2,{workspace});
  assert.equal(first.sessionDelegation,'verified',JSON.stringify(first));
  assert.equal(first.line,2);
  assert.equal(first.workspace,realpathSync(workspace));
  const usage=await rpc(child,{jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'session_usage',arguments:{}}});
  assert.equal(JSON.parse(usage.result.content[0].text).total.responses,2);
  const missingRuntime=await check(8,{workspace,runtime:'docker-model-runner'});
  assert.equal(missingRuntime.sessionDelegation,'unverified');
  assert.equal(missingRuntime.reason,'route_disabled');
  for(const args of [{runtime:'groq'},{runtime:'ollama',local:false}]){
    const invalid=await rpc(child,{jsonrpc:'2.0',id:9,method:'tools/call',params:{name:'verify_workspace',arguments:{workspace,...args}}});
    assert.equal(invalid.result.isError,true);
  }
  const second=await check(3,{workspace});
  assert.equal(second.sessionDelegation,'verified');
  assert.notEqual(first.file,second.file);
  assert.equal((await check(4,{workspace,local:true})).sessionDelegation,'unverified');
  assert.deepEqual((await readdir(workspace)).filter(name=>name.startsWith('minions-session-')),[]);
});

test('verify_workspace accepts a skipped local probe followed by a verified local read',async t=>{
  const {workspace,child}=await serveInTempWorkspace(t,'minions-check-local-skip-',async dir=>({
    ...await workspaceCheckFixture(dir),SIDEKICK_LMSTUDIO_MODEL:'fixture',SIDEKICK_LLAMACPP_MODEL:'fixture'
  }));
  const call=async(id,name,args)=>{
    const reply=await rpc(child,{jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}});
    assert.ok(!reply.result.isError,reply.result.content[0].text);
    return JSON.parse(reply.result.content[0].text);
  };
  const verified=await call(1,'verify_workspace',{workspace,local:true});
  assert.equal(verified.sessionDelegation,'verified',JSON.stringify(verified));
  const full=await call(2,'wait',{delegationId:verified.delegationId,compact:false});
  assert.equal(full.attempts.length,2);
  assert.equal(full.attempts[0].reason,'tool_probe_failed');
  assert.deepEqual(full.attempts.map(attempt=>attempt.platform).sort(),['llamacpp','lmstudio']);
  const exact=await call(3,'verify_workspace',{workspace,runtime:verified.served.provider});
  assert.equal(exact.sessionDelegation,'verified');
  assert.deepEqual(exact.served,verified.served);
});

test('verify_workspace shares worker capacity and cleans the challenge after admission failure',async t=>{
  const {workspace,child}=await serveInTempWorkspace(t,'minions-check-capacity-',async dir=>{
    const stub=path.join(dir,'pending.mjs');
    await writeFile(stub,"globalThis.fetch=(url,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));");
    return {NODE_OPTIONS:'--import='+pathToFileURL(stub).href};
  });
  for(let id=1;id<=8;id++){
    const reply=await rpc(child,{jsonrpc:'2.0',id,method:'tools/call',params:{name:'spawn',arguments:{task:'Wait for the fixture.'}}});
    assert.equal(JSON.parse(reply.result.content[0].text).status,'running');
  }
  const reply=await rpc(child,{jsonrpc:'2.0',id:9,method:'tools/call',params:{name:'verify_workspace',arguments:{workspace}}});
  assert.equal(reply.result.isError,true);
  assert.match(reply.result.content[0].text,/Eight workers are active/);
  assert.deepEqual((await readdir(workspace)).filter(name=>name.startsWith('minions-session-')),[]);
});

test('serve answers the MCP handshake and lists enabled free models in the delegate description', async t => {
  const {child} = await serveInTempWorkspace(t, 'sidekick-cli-');
  const init = await rpc(child, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  assert.equal(init.result.serverInfo.name, 'free-sidekick');
  assert.equal(init.result.serverInfo.title, 'Minions');
  assert.match(init.result.instructions,/Minions.*delegate/);
  const list = await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}});
  // Hosts resend tool definitions on every request: the default surface must stay small.
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['delegate', 'wait_many', 'follow_up', 'review_answer', 'verify_workspace']);
  assert.ok(JSON.stringify(list.result).length < 4000, 'lean tool list stays under ~1K tokens');
  const delegate = list.result.tools.find(tool => tool.name === 'delegate');
  assert.equal(delegate.inputSchema.properties.compact.type,'boolean');
  assert.match(delegate.description, /Minions.*onlyRoute to local/);
  assert.match(delegate.description, /Use instead of a native subagent/);
  assert.match(delegate.description, /nemotron\(slow,source\)/);
  assert.match(delegate.description, /groq\(fast,terminal\)/);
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
  const routes = JSON.parse(await readFile(new URL('../routes.json', import.meta.url), 'utf8'));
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

test('full MCP discovery exposes and applies the image filter', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-vision-discovery-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const stub = path.join(dir, 'catalog.mjs');
  await writeFile(stub, `const base = {pricing:{prompt:'0',completion:'0'}, supported_parameters:['tools']};
globalThis.fetch = async url => {
  if(url.endsWith('/models')) return Response.json({data:['image','text'].map(input=>({...base,
    id:'test/'+input+':free', context_length:12, architecture:{input_modalities:[input]}}))});
  if(url.endsWith('/endpoints')) return Response.json({data:{endpoints:[
    {...base,provider_name:'exact',context_length:12,max_prompt_tokens:10,max_completion_tokens:2},
    {...base,provider_name:'short',context_length:11,max_prompt_tokens:10,max_completion_tokens:2},
    {...base,provider_name:'unknown',context_length:12,max_prompt_tokens:10}
  ]}});
  throw Error('Unexpected URL '+url);
};`);
  const child = spawn(process.execPath, ['--import', pathToFileURL(stub).href, bin, 'serve', '--workspace', dir],
    {env:{...env, SIDEKICK_TOOLS:'full'}, stdio:['pipe','pipe','inherit']});
  t.after(() => child.kill());
  let id = 0;
  const send = async (method,params) => (await rpc(child,{jsonrpc:'2.0', id:++id, method, params})).result;
  const listed = await send('tools/list',{});
  const tool = listed.tools.find(row=>row.name==='discover_openrouter');
  assert.equal(tool.inputSchema.properties.vision.type,'boolean');
  const call = args => send('tools/call',{name:tool.name,arguments:args});
  for (const [args,expected] of [[{vision:true},['test/image:free']], [{},['test/image:free','test/text:free']]]) {
    const result = await call(args);
    assert.deepEqual(JSON.parse(result.content[0].text).models.map(row=>row.model),expected);
  }
  for(const vision of [false,true]) {
    const result=await call({vision,promptTokens:10,completionTokens:2});
    const {budget}=JSON.parse(result.content[0].text);
    const modality=vision?'image':'text';
    const cli=JSON.parse(execFileSync(process.execPath,['--import',pathToFileURL(stub).href,bin,'discover','openrouter',
      ...(vision?['--vision']:[]),'--prompt-tokens','10','--completion-tokens','2'],{env,encoding:'utf8'}));
    assert.deepEqual(budget,cli.budget);
    assert.equal(budget.inputModality,modality);
    assert.deepEqual(budget.fittingHosts,['exact']);
    assert.deepEqual(budget.possibleOnlyHosts,['unknown']);
    assert.deepEqual(budget.fits.map(row=>[row.model,row.provider]),[['test/'+modality+':free','exact']]);
    assert.deepEqual(budget.unknown.map(row=>[row.provider,row.missing]),[['unknown',['maxCompletionTokens']]]);
  }
  for(const args of [{promptTokens:1},{promptTokens:1,completionTokens:-1},
    {promptTokens:Number.MAX_SAFE_INTEGER,completionTokens:1}]) assert.equal((await call(args)).isError,true);
  const invalid = await call({vision:'false'});
  assert.equal(invalid.isError,true);
  assert.match(invalid.content[0].text,/boolean/);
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
    const first = await call('delegate', {task: 'First error?', files: ['build.log']});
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
  for (let run = 0; run < 2; run++) printed = execFileSync(process.execPath, [bin, 'install', '--workspace', workspace, '--fallback', 'FreeOnly'], {env, encoding: 'utf8'});
  // From a checkout there is no `free-sidekick` command: the hint names the checkout, the project and a short
  // command to run from the checkout, without shell-specific quoting.
  const hint = printed.slice(printed.indexOf('Restart Claude Code / Codex.'));
  for (const [host,label] of [['claude','Claude Code'],['codex','Codex']]) {
    const output = execFileSync(process.execPath,[bin,'install','--workspace',workspace,'--host',host],{env,encoding:'utf8'});
    assert.ok(output.includes('Restart '+label+'. To check providers'),output);
  }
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
    assert.match(await readFile(new URL('../skills/free-sidekick/SKILL.md', import.meta.url), 'utf8'), /try a targeted native search first/);
    const planner=await readFile(new URL('../skills/free-sidekick/plan-chart-growth-review.py',import.meta.url),'utf8');
    for(const host of ['.claude','.agents']) {
      assert.equal(await readFile(path.join(workspace,host,'skills','free-sidekick','plan-chart-growth-review.py'),'utf8'),planner);
    }
    // The repository's tracked host copies are what a fresh install writes.
    for (const file of ['CLAUDE.md', 'AGENTS.md'])
      assert.equal(block(await readFile(new URL('../' + file, import.meta.url), 'utf8')), claude, file);
    for (const host of ['.claude', '.agents']) for (const name of ['SKILL.md', 'MODELS.md', 'REFERENCE.md']) {
      const installed = await readFile(path.join(workspace, host, 'skills', 'free-sidekick', name), 'utf8');
      const tracked = await readFile(new URL(`../${host}/skills/free-sidekick/${name}`, import.meta.url), 'utf8');
      assert.equal(tracked.replace(/\r\n/g, '\n'), installed.replace(/\r\n/g, '\n'), host + '/' + name);
    }
  } finally {await rm(workspace, {recursive: true, force: true});}
});

test('project install checks all selected host destinations before writing',async t=>{
  const {dir}=await ownedTempDir(t,'minions-install-preflight-');
  await mkdir(path.join(dir,'AGENTS.md'));
  const install=host=>spawnSync(process.execPath,[bin,'install','--workspace',dir,'--host',host],{env,encoding:'utf8'});
  const both=install('claude,codex');
  assert.equal(both.status,1); assert.match(both.stderr,/Expected a regular file at project install path/);
  assert.deepEqual(await readdir(dir),['AGENTS.md']);
  for(const original of ['{','null','[]','{"mcpServers":["custom"]}']) {
    const config=path.join(dir,'.mcp.json');
    await writeFile(config,original);
    const rejected=install('claude');
    assert.equal(rejected.status,1); assert.match(rejected.stderr,/fix it and rerun install/);
    assert.equal(await readFile(config,'utf8'),original);
    assert.deepEqual((await readdir(dir)).sort(),['.mcp.json','AGENTS.md']);
    await rm(config);
  }
  const claude=install('claude');
  assert.equal(claude.status,0,claude.stderr);
  assert.ok(await readFile(path.join(dir,'.mcp.json'),'utf8'));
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
      assert.match(output,/^Minions command reference/);
      assert.match(output,/connect openrouter --workspace DIR/);
      assert.deepEqual(await readdir(workspace),[],args.join(' ')+' wrote project files');
      assert.deepEqual(await readdir(home),[],args.join(' ')+' wrote user files');
    }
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
    const ocRoutes=JSON.parse(readFileSync(new URL('../routes.json',import.meta.url),'utf8'))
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
      [second.id]:{verified:true,served:{provider:'opencode',model:second.model}}});
    // install prints the files it wrote before connect's JSON summary.
    const result=JSON.parse(output.slice(output.indexOf('{\n  "verified"')));
    assert.deepEqual(await probed(),[first.id,second.id]);
    assert.deepEqual(result.worker,{provider:'opencode',model:second.model});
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
    assert.deepEqual(Object.keys(directResult),['verified','worker','workspace','registered','registeredHosts']);
    assert.match(await readFile(path.join(success,'.mcp.json'),'utf8'),/free-sidekick/);
    assert.match(await readFile(path.join(success,'.codex','config.toml'),'utf8'),/mcp_servers\.free-sidekick/);

    // A mismatched model and an unverified probe leave the workspace untouched.
    const failure=path.join(root,'failure');
    await mkdir(failure);
    assert.throws(()=>connect(failure,{
      [first.id]:{verified:true,served:{provider:'opencode',model:'opencode/other-model-free'}},
      [second.id]:{verified:false}}),
      error=>error.status===1 && /No OpenCode route passed the read test/.test(error.stderr) && /served_mismatch/.test(error.stderr));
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
    await writeFile(fakeBin,`${openCodeHelp}import {readdirSync,readFileSync} from 'node:fs';
      const text=readdirSync('inputs').map(name=>readFileSync('inputs/'+name,'utf8')).join('\\n');
      const code=(text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)??[''])[0];
      const emit=event=>console.log(JSON.stringify(event));
      emit({type:'step_start'});emit({type:'tool_use',part:{tool:'read'}});
      emit({type:'step_finish',part:{reason:'tool-calls',cost:0,tokens:{input:1,output:1}}});
      emit({type:'step_start'});emit({type:'text',part:{text:'inputs/1.txt:1 '+code}});
      emit({type:'step_finish',part:{reason:'stop',cost:0,tokens:{input:1,output:1}}});`);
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
  const connectArgs=[bin,'connect','opencode','--model','oc-deepseek','--workspace',workspace,'--host','claude','--fallback','FreeOnly'];
  const connect=spawnSync(process.execPath,connectArgs,{cwd:root,env:childEnv,encoding:'utf8',timeout:60000});
  assert.deepEqual(JSON.parse(connect.stderr.split('After setup, resume with ').at(-1)).resume,
    {command:process.execPath,cwd:root,args:connectArgs});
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
    await mkdir(dir,{recursive:true});
    const foreign='---\nname: free-sidekick-custom\n---\nPersonal guide\n';
    await writeFile(skill,foreign);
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
    install();
    assert.equal(await readFile(skill,'utf8'),local);
    assert.equal(await readFile(ref,'utf8'),'Custom legacy reference');
    assert.equal(await readFile(path.join(dir,'MODELS.md'),'utf8'),await readFile(new URL('../skills/free-sidekick/MODELS.md',import.meta.url),'utf8'));
  } finally {await rm(workspace,{recursive:true,force:true});}
});
test('the generated model reference matches routes.json and providers.json', () => {
  const generated = execFileSync(process.execPath, [bin, 'models'], {env, encoding: 'utf8'});
  const committed = readFileSync(fileURLToPath(new URL('../skills/free-sidekick/MODELS.md', import.meta.url)), 'utf8');
  assert.equal(committed.replace(/\r\n/g, '\n'), generated.replace(/\r\n/g, '\n'), 'run: node bin/free-sidekick.mjs models --write');
});
test('SIDEKICK_TOOLS=full exposes the complete tool set with long descriptions', async t => {
  const {child} = await serveInTempWorkspace(t, 'sidekick-cli-full-', {SIDEKICK_TOOLS: 'full'});
  await rpc(child, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  const list = await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}});
  assert.equal(list.result.tools.length, 14);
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
  const {describeCodexAccount}=await import('../bin/codex-account.mjs');
  assert.equal(describeCodexAccount(null).state,'login_required');
  const account={type:'chatgpt',planType:'free',email:'example@invalid.test'};
  assert.deepEqual(describeCodexAccount(account),{provider:'codex',state:'free_account_ready',freePlanVerified:true});
  for(const other of [{...account,planType:'business'},{...account,planType:'unknown'},{type:'apiKey'},{type:'gcp'},{}]) {
    assert.equal(describeCodexAccount(other).freePlanVerified,false);
  }
});

test('Codex worker availability uses the backend included-usage decision',async()=>{
  const {describeIncludedUsage}=await import('../bin/codex-account.mjs');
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
  const {authorizeOpenRouter}=await import('../bin/openrouter-auth.mjs');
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

test('fresh OpenRouter connect exchanges browser consent, verifies a tool read and reuses the saved key', {timeout:process.platform==='win32' ? 180000 : 30000}, async t=>{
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
        case '/api/v1/models':return Response.json({data:[{...row,id:model}]});
        case '/api/v1/models/'+model+'/endpoints':return Response.json({data:{endpoints:[{...row,provider_name:'fixture'}]}});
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
  for(const name of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[name]) isolated[name]=process.env[name];
  const child=spawn(process.execPath,[bin,'connect','openrouter','--model',model,'--workspace',workspace,'--host','codex'],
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
  assert.deepEqual(receipt.registeredHosts,['codex']);
  assert.match(await readFile(path.join(workspace,'.codex','config.toml'),'utf8'),/mcp_servers.free-sidekick/);
  const fresh=execFileSync(process.execPath,[bin,'account','status','openrouter'],{env:isolated,cwd:workspace,encoding:'utf8',timeout:process.platform==='win32' ? 75000 : 10000});
  assert.equal(JSON.parse(fresh).state,'available');
  assert.doesNotMatch(stdout+stderr+fresh,/sk-or-synthetic-onboarding/);
});
test('OpenRouter denial without state ends the matching login and releases its listener',async t=>{
  const {authorizeOpenRouter}=await import('../bin/openrouter-auth.mjs');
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
      "const {delegate}=await import('./src/worker.mjs'); console.log(JSON.stringify(await delegate({task:'Read mission.txt',files:['mission.txt'],onlyRoute:'codex-free',nativeFallback:false})));"],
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
  const moduleUrl=new URL('../src/discovery.mjs',import.meta.url).href;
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
  const first=await refresh({catalog:catalog({input:['IMAGE','text','image']})});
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
    {id:'bad',models:{x:null}}, {id:'bad',models:{x:{id:' '}}},
    {id:'bad',models:{first:model('shared'),second:model('shared',{cost:{input:1,output:0}})}},
    {id:'bad',models:{first:model('shared',{tool_call:false}),second:model('shared')}}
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
    'github-models':{id:'github-models',models:{a:model('old-model')}},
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

  for(const args of [['groq','--offlien'],['--offlien','groq'],['groq','--offline=false'],
    ['--offline','groq','--offline'],['groq','extra']]) {
    const result=run('inspect',...args);
    assert.equal(result.status,1,args.join(' '));
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/Usage: free-sidekick providers inspect/);
  }
  assert.equal(await requests(),0);
  assert.equal(inspect('--offline','groq').id,'groq');

  // Offline with no saved snapshot: curated facts still answer, the catalog is marked unknown, nothing is fetched.
  const offline=inspect('groq','--offline');
  assert.equal(inspect('Google AI Studio','--offline').id,'gemini');
  assert.equal(inspect('Vertex AI','--offline').id,'google-vertex');
  const dotted=inspect('watsonx.ai','--offline');
  assert.equal(dotted.id,'watsonx.ai');
  assert.deepEqual(dotted.researchBrief.publicResearch,inspect('ibm-watsonx','--offline').researchBrief.publicResearch);
  assert.deepEqual(dotted.researchBrief.inspectArgs,['providers','inspect','ibm-watsonx','--offline']);
  assert.notEqual(run('inspect','Unknown Company','--offline').status,0);
  assert.equal(offline.status,'supported');
  const trial=inspect('cerebras','--offline');
  assert.equal(trial.curated.access,'free_trial_key');
  assert.match(trial.curated.freeTier,/30 days/);
  assert.deepEqual([offline.catalog.available,offline.verification.catalogListing],[false,'unknown']);
  assert.match(offline.researchNeeded.join(' '),/providers refresh/);
  assert.equal(inspect('--offline','nosuch').status,'unknown','--offline before the ID');
  const retired=inspect('GitHub Models','--offline');
  assert.equal(retired.status,'retired');
  assert.deepEqual(retired.researchBrief.queries,[]);
  assert.deepEqual(retired.researchNeeded,[]);
  assert.match(retired.researchBrief.publicResearch.caution,/compare --guided/);
  assert.equal(await requests(),0);

  // Supported: curated signup, selectable route IDs, catalog details, and an unrouted lead. Listing is not verification.
  const groq=inspect('GROQ');
  const staleListing=inspect('github-models','--offline');
  assert.equal(staleListing.verification.catalogListing,'listed');
  assert.equal(staleListing.status,'retired');
  assert.equal(staleListing.userActionToEnable,null);
  assert.equal(groq.status,'supported');
  assert.equal(groq.curated.signup,'https://console.groq.com/keys');
  assert.equal(groq.curated.access,'free_key');
  assert.equal(groq.curated.freeTierCheck.limitsPage,'https://console.groq.com/settings/limits');
  const mistral=inspect('mistral');
  assert.equal(mistral.curated.access,'account_specific_key');
  assert.match(mistral.userActionToEnable,/confirms free Codestral API quota/);
  assert.equal(mistral.afterEligibilityConfirmed,'free-sidekick keys set mistral');
  assert.equal(mistral.verification.runnable,'not_checked');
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
  assert.deepEqual(listing.get(2).result.tools.map(tool=>tool.name),['delegate','wait_many','follow_up','review_answer','verify_workspace']);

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

  // The default tool surface stays lean.
  assert.deepEqual(replies.get(3).result.tools.map(tool=>tool.name),['delegate','wait_many','follow_up','review_answer','verify_workspace']);
  assert.equal(await readFile(netLog,'utf8').catch(()=>''),'','no network request while serving');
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
  assert.deepEqual(replies.get(1).result.resourceTemplates.map(r=>[r.uriTemplate,r.mimeType]),[[prefix+'{id}','application/json'],['sidekick://workspace/captures/before/{id}','application/json'],['sidekick://usage/panel/{period}','text/plain']]);
  assert.match(replies.get(1).result.resourceTemplates[0].description,/Read-only/);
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
  assert.deepEqual(replies.get(5+malformed.length).result.tools.map(tool=>tool.name),['delegate','wait_many','follow_up','review_answer','verify_workspace']);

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
      expectFailure('local',/Start Ollama|Ollama returned an unreadable model list/);
    }
    childEnv.SIDEKICK_LMSTUDIO_MODEL='saved-worker';
    expectFailure('auto',/Local runtimes checked: Ollama, LM Studio\. To use a local worker/);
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
  for(const name of ['TEMP','TMP','APPDATA']) if(process.env[name]) env[name]=process.env[name];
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
  const coverage=spawnSync(process.execPath,[bin,'providers','coverage','--workspace',home],{
    env:{...env,SIDEKICK_OPENCODE_CLI:'0'},cwd:home,encoding:'utf8',timeout:75000});
  assert.equal(coverage.status,0,coverage.stderr);
  const rows=JSON.parse(coverage.stdout).providers;
  assert.equal(rows.find(row=>row.provider==='openrouter').state,'configured');
  const unreadable=rows.find(row=>row.provider==='groq');
  assert.equal(unreadable.state,'key_unreadable');
  assert.doesNotMatch(unreadable.setup,/keys set/);
  assert.doesNotMatch(coverage.stdout+coverage.stderr,/synthetic-dpapi|damaged-synthetic-credential/);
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
  // Stop at the helper boundary so this probe selection test cannot contact a provider.
  const spy=path.join(home,'probe-key-selection.mjs');
  await writeFile(spy,`import cp from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    cp.spawnSync=(_exe,_args,options)=>{
      console.log(JSON.stringify(options.env.SIDEKICK_KEY_FILES.split('|').map(row=>row.split('>')[0])));
      process.exit(0);
    };
    syncBuiltinESMExports();
    globalThis.fetch=()=>{throw Error('unexpected request')};`);
  for (const route of ['cohere','flint','cohere/north-mini-code:free']) {
    const selection=execFileSync(process.execPath,[bin,'probe',route,'--workspace',home],{
      env:{...env,NODE_OPTIONS:'--import='+pathToFileURL(spy).href},cwd:home,encoding:'utf8'});
    assert.deepEqual(JSON.parse(selection),['openrouter']);
  }
  await writeFile(path.join(keyDir,'OpenRouter.dpapi'),'damaged-synthetic-credential');
  for (const args of [['account','status','openrouter'],['connect','openrouter','--workspace',home]]) {
    const trial=spawnSync(process.execPath,[bin,...args],{env:{...env,NODE_OPTIONS:'--import='+pathToFileURL(mock).href},
      cwd:home,encoding:'utf8',timeout:75000});
    assert.equal(trial.status,1,trial.error?.message ?? trial.stderr);
    if (args[0]==='account') assert.equal(JSON.parse(trial.stdout).state,'key_unreadable');
    else assert.match(trial.stderr,/Saved OpenRouter key could not be read/);
    assert.doesNotMatch(trial.stderr+trial.stdout,/synthetic-dpapi|damaged-synthetic-credential/);
  }
});
test('first-run connect and doctor point to keyless OpenCode before account sign-in',async()=>{
  const home=await mkdtemp(path.join(realpathSync.native(tmpdir()),'minions-keyless-hint-'));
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
    const cli=(env,...args)=>spawnSync(process.execPath,[bin,...args,'--workspace',home],{cwd:home,env,encoding:'utf8',timeout:20000});

    const missing=cli(base,'connect','--host','codex','--fallback','FreeOnly');
    assert.equal(missing.status,1);
    assert.match(missing.stderr,/No free worker is configured\. For keyless hosted models, install the OpenCode CLI and run connect opencode.*connect openrouter.*connect local/s);
    const commands = result => JSON.parse(result.stderr.split('use the matching command: ').at(-1)).setupCommands;
    const {onboarding} = JSON.parse(missing.stderr.split('use the matching command: ').at(-1));
    assert.match(onboarding.question,/Would you like me to guide you through keyless OpenCode setup/);
    assert.match(onboarding.openrouter.terms,/no purchased credits.*50 per UTC day.*Failed attempts count/);
    assert.equal(onboarding.openrouter.termsSource,'https://openrouter.ai/collections/free-models');
    const installGuide = 'https://opencode.ai/docs/';
    assert.ok(missing.stderr.includes(installGuide));
    const explicit = cli(base,'connect','opencode');
    assert.equal(explicit.status,1);
    assert.ok(explicit.stderr.includes(installGuide));
    assert.deepEqual(JSON.parse(explicit.stderr.split('After setup, resume with ').at(-1)).resume,
      {command:process.execPath,cwd:home,args:[bin,'connect','opencode','--workspace',home]});
    assert.deepEqual(onboarding.resume,{command:process.execPath,cwd:home,
      args:[bin,'connect','--workspace',home,'--host','codex','--fallback','FreeOnly']});
    assert.deepEqual(onboarding.keyProviders.map(p=>p.id),['nvidia','groq','gemini','zai','cloudflare','cerebras','cohere-direct']);
    const routes=JSON.parse(await readFile(new URL('../routes.json',import.meta.url),'utf8'));
    const opencodeTerms=JSON.parse(await readFile(new URL('../providers.json',import.meta.url),'utf8')).find(p=>p.id==='opencode');
    assert.equal(onboarding.opencode.terms,opencodeTerms.freeTier);
    assert.equal(onboarding.opencode.termsSource,opencodeTerms.termsSource);
    const ocRoutes=routes.filter(r=>r.platform==='opencode' && r.tier==='free-model');
    assert.ok(ocRoutes.length);
    assert.deepEqual(onboarding.opencode.models,ocRoutes.map(r=>({model:r.model,resume:{command:process.execPath,cwd:home,
      args:[bin,'connect','opencode','--model',r.id,'--workspace',home,'--host','codex','--fallback','FreeOnly']}})));
    for (const provider of onboarding.keyProviders) {
      assert.ok(onboarding.question.includes(provider.name));
      assert.ok(provider.accessBasis);
      assert.deepEqual(provider.models,routes.filter(route=>route.platform===provider.id).map(route=>route.model));
      assert.ok(provider.signup.startsWith('https://'));
      assert.match(provider.freeTierCheck.instruction,{nvidia:/Developer Program.*Free Endpoint/,groq:/organization/,gemini:/project/,cloudflare:/Workers Free.*account ID/,zai:/exact Flash model/,cerebras:/trial.*payment method.*PayGo/,'cohere-direct':/noncommercial.*Trial key/}[provider.id]);
      assert.equal(provider.freeTierCheck.limitsPage,{groq:'https://console.groq.com/settings/limits',
        gemini:'https://aistudio.google.com/rate-limit','cohere-direct':'https://docs.cohere.com/v2/docs/rate-limits'}[provider.id]);
      if (provider.id === 'nvidia') assert.equal(provider.freeTierCheck.accessPage,'https://build.nvidia.com/explore/discover');
      assert.match(provider.freeTierCheck.billingGuide,/^https:/);
      assert.deepEqual(provider.resume,{command:process.execPath,cwd:home,
        args:[bin,'connect',provider.id,'--workspace',home,'--host','codex','--fallback','FreeOnly']});
      assert.deepEqual(provider.privateEntry,{command:process.execPath,cwd:home,args:[bin,'keys','set',provider.id]});
    }
    for (const mode of ['opencode','openrouter','local']) {
      assert.deepEqual(commands(missing)[mode], {command:process.execPath, cwd:home,
        args:[bin,'connect',mode,'--workspace',home,'--host','codex','--fallback','FreeOnly']});
    }
    for (const provider of onboarding.keyProviders) {
      const model = provider.models.at(-1);
      const args = ['connect',provider.id,'--model',model,'--host','claude','--fallback','FreeOnly'];
      const missingKey = cli(base,...args);
      assert.equal(missingKey.status,1);
      assert.equal(missingKey.stdout,'');
      const {reason,setup} = JSON.parse(missingKey.stderr.slice(missingKey.stderr.indexOf('{"reason":')));
      assert.equal(reason,'key_missing');
      assert.deepEqual(setup.models,[model]);
      assert.equal(setup.signup,provider.signup);
      assert.deepEqual(setup.privateEntry,provider.privateEntry);
      assert.deepEqual(setup.resume,{command:process.execPath,cwd:home,
        args:[bin,'connect',provider.id,'--model',model,'--workspace',home,'--host','claude','--fallback','FreeOnly']});
    }
    const off = cli({...base,SIDEKICK_OPENCODE_CLI:'0'},'connect','--host','claude');
    assert.deepEqual(Object.keys(commands(off)), ['openrouter','local']);
    assert.equal(JSON.parse(off.stderr.split('use the matching command: ').at(-1)).onboarding.opencode,undefined);
    assert.doesNotMatch(off.stderr,/keyless OpenCode setup/i);
    const groqSignup=JSON.parse(await readFile(new URL('../providers.json',import.meta.url),'utf8')).find(p=>p.id==='groq').signup;
    assert.ok(missing.stderr.includes(groqSignup));
    assert.match(missing.stderr,/enter the key privately.*keys set groq.*resume command/s);
    for(const registration of ['.mcp.json','.codex/config.toml','.sidekick/fallback-policy'])
      await assert.rejects(readFile(path.join(home,registration)),{code:'ENOENT'});
    const doctorMissing=cli(base,'doctor');
    assert.ok(doctorMissing.stdout.includes(installGuide));
    assert.match(doctorMissing.stdout,/OpenCode CLI not found: install it for keyless free models, then run connect opencode/);
    // Missing keys: OpenRouter points to browser consent; a plain key provider still points to keys set.
    const providers=JSON.parse(await readFile(new URL('../providers.json',import.meta.url),'utf8'));
    const keyLine=id=>doctorMissing.stdout.split('\n').find(l=>l.includes(providers.find(p=>p.id===id).label+':'))??'';
    assert.match(keyLine('openrouter'),/free-sidekick keys login openrouter/);
    assert.doesNotMatch(keyLine('openrouter'),/key found/);
    assert.match(keyLine('groq'),/free-sidekick keys set groq/);
    assert.doesNotMatch(keyLine('groq'),/keys login/);
    assert.match(keyLine('mistral'),/confirms free Codestral API quota.*402/);

    const disabled={...base,SIDEKICK_OPENCODE_CLI:'0'};
    const doctorOff=cli(disabled,'doctor');
    assert.match(doctorOff.stdout,/OpenCode CLI worker off \(SIDEKICK_OPENCODE_CLI=0\)/);
    assert.doesNotMatch(doctorOff.stdout,/install it for keyless/);

    // Only the local Ollama inventory check may be attempted; no provider is contacted.
    const requests=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
    assert.ok(requests.every(url=>new URL(url).hostname==='127.0.0.1'),requests.join(', '));
    await assert.rejects(readFile(path.join(home,'.sidekick','fallback-policy')),{code:'ENOENT'});
  } finally {await rm(home,{recursive:true,force:true});}
});
test('a named provider quota failure guides the user back to the same model and project', async t => {
  const {dir} = await ownedTempDir(t, 'minions-key-quota-');
  const mock = path.join(dir, 'offline.mjs');
  await writeFile(mock, "globalThis.fetch = async () => new Response('synthetic provider response', {status:Number(process.env.TEST_STATUS)});");
  for (const [status, reason] of [[402,'quota_exhausted'], [429,'rate_limited'], [401,'credentials_rejected']]) {
    const project = path.join(dir, String(status));
    await mkdir(project);
    const args = ['connect','groq','--model','groq','--workspace',project,'--host','claude','--fallback','FreeOnly'];
    const run = spawnSync(process.execPath, [bin,...args], {cwd:dir,encoding:'utf8',env:{
      ...env, HOME:project, USERPROFILE:project, LOCALAPPDATA:project, SIDEKICK_MEMORY:path.join(project,'memory'),
      NODE_OPTIONS:'--import='+pathToFileURL(mock).href, TEST_STATUS:String(status)
    }});
    assert.equal(run.status, 1, run.stderr);
    assert.equal(run.stdout, '');
    const report = JSON.parse(run.stderr.slice(run.stderr.indexOf('{"tried":')));
    assert.deepEqual(report.tried, [{route:'groq',reason}]);
    if (status === 401) assert.equal(report.quotaRecovery, undefined);
    else {
      assert.equal(report.quotaRecovery.limitsPage, 'https://console.groq.com/settings/limits');
      assert.deepEqual(report.quotaRecovery.resume, {command:process.execPath,args:[bin,...args],cwd:dir});
    }
    assert.equal(existsSync(path.join(project,'.mcp.json')), false);
  }
});
test('probe and connect identify an observations directory before runtime discovery',async t=>{
  const {dir}=await ownedTempDir(t,'minions-history-directory-');
  const guard=path.join(dir,'offline.mjs');
  await writeFile(guard,'globalThis.fetch=()=>process.exit(93);');
  for(const args of [['probe'],['connect','local','--runtime','lmstudio']]) {
    const run=spawnSync(process.execPath,['--import',pathToFileURL(guard).href,bin,...args,'--workspace',dir],
      {cwd:dir,encoding:'utf8',env:{...env,HOME:dir,USERPROFILE:dir,SIDEKICK_MEMORY:dir}});
    assert.equal(run.status,1);
    assert.equal(run.stdout,'');
    assert.match(run.stderr.trim(),/^free-sidekick: Expected a regular observations file\. Set SIDEKICK_MEMORY to a file path[^\r\n]+$/);
  }
  assert.deepEqual(await readdir(dir),['offline.mjs']);
});
test('invalid guided selections list alternatives before reading credentials or starting consent',async t=>{
  const {dir}=await ownedTempDir(t,'minions-invalid-selection-');
  const envFile=path.join(dir,'private.env');
  await writeFile(envFile,'');
  const guard=path.join(dir,'guard.mjs');
  await writeFile(guard,`import fs from 'node:fs';
    import {syncBuiltinESMExports} from 'node:module';
    const original=fs.readFileSync;
    fs.readFileSync=(file,...args)=>file===process.env.SIDEKICK_ENV_FILE ? process.exit(92) : original(file,...args);
    syncBuiltinESMExports();`);
  for(const [args,expected] of [
    [['zai','--model','glm-4.7-flashx'],/Available models: .*glm-4\.5-flash/],
    [['opencode','--model','unlisted'],/Available models: .*opencode/],
    [['openrouter','--runtime','lmstudio'],/connect local --runtime/],
    [['openrouter','--model','example/paid-model'],/publisher\/model:free.*discover openrouter --offline/],
    [['openrouter','--model','model:free'],/publisher\/model:free/],
    [['openrouter','--model'],/publisher\/model:free/]
  ]) {
    const result=spawnSync(process.execPath,['--import',pathToFileURL(guard).href,bin,'connect',...args],{cwd:dir,encoding:'utf8',
      env:{...env,SIDEKICK_ENV_FILE:envFile,HOME:dir,USERPROFILE:dir}});
    assert.equal(result.status,1,result.stderr);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,expected);
  }
  assert.deepEqual((await readdir(dir)).sort(),['guard.mjs','private.env']);
});
test('Z.AI Flash overload keeps the chosen model and key for a later retry', async t=>{
  const {dir}=await ownedTempDir(t,'minions-zai-overload-');
  const mock=path.join(dir,'overload.mjs');
  await writeFile(mock,"globalThis.fetch=async()=>Response.json({error:{code:'1305',message:'private-sentinel'}},{status:429});");
  const args=['connect','zai','--model','glm-4.5-flash','--workspace',dir,'--host','claude','--fallback','FreeOnly'];
  const run=spawnSync(process.execPath,[bin,...args],{cwd:dir,encoding:'utf8',env:{
    ...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,SIDEKICK_MEMORY:path.join(dir,'history'),
    SIDEKICK_ZAI_FREE_KEY:'synthetic',NODE_OPTIONS:'--import='+pathToFileURL(mock).href
  }});
  assert.equal(run.status,1);
  assert.equal(run.stdout,'');
  assert.doesNotMatch(run.stderr,/private-sentinel/);
  const report=JSON.parse(run.stderr.slice(run.stderr.indexOf('{"tried":')));
  assert.deepEqual(report.tried,[{route:'glm-45-flash',reason:'rate_limited',providerCode:'1305'}]);
  assert.match(report.quotaRecovery.nextStep,/temporary overload/);
  assert.deepEqual(report.quotaRecovery.resume,{command:process.execPath,args:[bin,...args],cwd:dir});
  assert.equal(report.credentialRecovery,undefined);
  assert.equal(existsSync(path.join(dir,'.mcp.json')),false);
});
test('Cloudflare access denial points to account and token scope before retrying the selected model', async t => {
  const {dir} = await ownedTempDir(t,'minions-cloudflare-denial-');
  const guard = path.join(dir,'denied.mjs');
  await writeFile(guard,"globalThis.fetch = async () => new Response('private-denial-sentinel',{status:403});");
  const args = ['connect','cloudflare','--model','cf-glm','--workspace',dir,'--host','claude','--fallback','FreeOnly'];
  const run = spawnSync(process.execPath,[bin,...args],{cwd:dir,encoding:'utf8',env:{
    ...env, HOME:dir, USERPROFILE:dir, LOCALAPPDATA:dir, XDG_CONFIG_HOME:dir, SIDEKICK_MEMORY:path.join(dir,'memory'),
    SIDEKICK_CLOUDFLARE_ACCOUNT_ID:'private-account-sentinel', SIDEKICK_CLOUDFLARE_FREE_KEY:'private-token-sentinel',
    NODE_OPTIONS:'--import='+pathToFileURL(guard).href
  }});
  assert.equal(run.status,1);
  assert.equal(run.stdout,'');
  assert.doesNotMatch(run.stderr,/private-(account|token|denial)-sentinel/);
  const report = JSON.parse(run.stderr.slice(run.stderr.indexOf('{"tried":')));
  assert.deepEqual(report.tried,[{route:'cf-glm',reason:'access_denied'}]);
  assert.equal(report.credentialRecovery,undefined);
  assert.equal(report.accessRecovery.guide,'https://developers.cloudflare.com/workers-ai/get-started/rest-api/');
  assert.match(report.accessRecovery.nextStep,/account.*Workers AI - Read.*Workers AI - Edit/);
  assert.deepEqual(report.accessRecovery.resume,{command:process.execPath,args:[bin,...args],cwd:dir});
  assert.equal(existsSync(path.join(dir,'.mcp.json')),false);
});

test('rejected keys identify the active source and preserve private retry and registration options', async t => {
  const {dir} = await ownedTempDir(t, 'minions-key-rejection-');
  const secret = 'synthetic-secret-rejection-check';
  const mock = path.join(dir, 'offline.mjs');
  await writeFile(mock, `import cp from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    const spawn = cp.spawnSync;
    cp.spawnSync = (cmd,args,options) => options?.env?.SIDEKICK_KEY_FILES
      ? {status:0,stdout:JSON.stringify({groq:'${secret}'})} : spawn(cmd,args,options);
    syncBuiltinESMExports();
    globalThis.fetch = async () => new Response('private-response-sentinel',{status:401});`);
  for (const source of ['environment','env_file','settings','saved_key']) {
    const home = path.join(dir,source);
    const config = path.join(home,'.free-sidekick');
    await mkdir(config,{recursive:true});
    const envFile = path.join(home,'minions.env');
    if (source === 'environment' || source === 'env_file') await writeFile(envFile,'SIDEKICK_GROQ_FREE_KEY='+secret);
    if (source !== 'saved_key') await writeFile(path.join(config,'settings.json'),JSON.stringify({SIDEKICK_GROQ_FREE_KEY:secret}));
    if (process.platform === 'win32') {
      const keys = path.join(home,'FreeSidekick','keys');
      await mkdir(keys,{recursive:true});
      await writeFile(path.join(keys,'Groq.dpapi'),'mock helper input');
    } else {
      const keys = path.join(home,'free-sidekick');
      await mkdir(keys,{recursive:true});
      await writeFile(path.join(keys,'keys.json'),JSON.stringify({groq:secret}),{mode:0o600});
    }
    const args = ['connect','groq','--model','groq','--workspace',home,'--host','codex','--fallback','FreeOnly'];
    const run = spawnSync(process.execPath,[bin,...args],{cwd:dir,encoding:'utf8',env:{
      ...env, HOME:home, USERPROFILE:home, LOCALAPPDATA:home, XDG_CONFIG_HOME:home,
      SIDEKICK_GROQ_FREE_KEY:source === 'environment' ? secret : '', SIDEKICK_ENV_FILE:envFile,
      SIDEKICK_MEMORY:path.join(home,'memory'), NODE_OPTIONS:'--import='+pathToFileURL(mock).href
    }});
    assert.equal(run.status,1,run.stderr);
    assert.equal(run.stdout,'');
    assert.ok(!run.stderr.includes(secret) && !run.stderr.includes('private-response-sentinel'));
    const {credentialRecovery:recovery} = JSON.parse(run.stderr.slice(run.stderr.indexOf('{"tried":')));
    assert.equal(recovery.source,source);
    assert.deepEqual(recovery.resume,{command:process.execPath,cwd:dir,args:[bin,...args]});
    if (['settings','saved_key'].includes(source)) {
      assert.deepEqual(recovery.privateEntry,{command:process.execPath,cwd:dir,args:[bin,'keys','set','groq']});
    } else assert.equal(recovery.privateEntry,undefined);
    assert.equal(existsSync(path.join(home,'.codex','config.toml')),false);
  }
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
      HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, SIDEKICK_GROQ_FREE_KEY: 'synthetic-secret-value',
      NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'offline.mjs')).href}});
    assert.doesNotMatch(out, /synthetic-secret-value/, 'no credential is printed');
    return out;
  }
  const claude = 'Claude Code project registration (.mcp.json)', codexProject = 'Codex project registration (.codex/config.toml)';
  const codexUser = `Codex user registration (${userToml})`;
  const staleLine = (what, launcher) => ` !! ${what} points to a Minions launcher that is missing or not a file: ${launcher}`;
  // Every registration stale (moved checkout): one line and one reinstall command per host and scope.
  let out = await doctor({[claudeFile]: claudeEntry('node', [gone, 'serve', '--workspace', project]), [projectToml]: tomlEntry(gone), [userToml]: tomlEntry(gone)});
  assert.ok(out.includes(staleLine(claude, gone)), out);
  assert.ok(out.includes(`run: node bin/free-sidekick.mjs install --host claude --workspace <project>   (project: ${project})`));
  assert.ok(out.includes(staleLine(codexProject, gone)));
  assert.ok(out.includes(`run: node bin/free-sidekick.mjs install --host codex --workspace <project>   (project: ${project})`));
  assert.ok(out.includes(staleLine(codexUser, gone)));
  assert.ok(out.includes('run: node bin/free-sidekick.mjs install --scope user --host codex'));
  // Healthy project, stale user: both reported, the healthy one does not hide the other.
  out = await doctor({[claudeFile]: claudeEntry('node', [bin, 'serve', '--workspace', project]), [projectToml]: tomlEntry(bin), [userToml]: tomlEntry(gone)});
  assert.ok(out.includes(`${claude}: launcher found\n     From the project, run claude mcp get free-sidekick`), out);
  assert.match(out, /codex mcp list --json/);
  assert.ok(out.includes(` ok ${claude}: launcher found`) && out.includes(` ok ${codexProject}: launcher found`), out);
  assert.ok(out.includes(staleLine(codexUser, gone)), out);
  // The reverse, and a directory in place of the launcher.
  out = await doctor({[projectToml]: tomlEntry(folder), [userToml]: tomlEntry(bin)});
  assert.ok(out.includes(staleLine(codexProject, folder)) && out.includes(` ok ${codexUser}: launcher found`), out);
  assert.match(out, /codex mcp list --json in the Codex profile/);
  assert.doesNotMatch(out, /project trust is required/);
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
    const routes=JSON.parse(await readFile(new URL('../routes.json',import.meta.url),'utf8'));
    const route=id=>routes.find(r=>r.id===id);
    const charged='2026-11-01T10:00:00.000Z';
    const charge=id=>({time:charged,route:route(id).profile,model:route(id).model,platform:'opencode',
      error:'OpenCode reported a positive cost',reason:'paid_usage_reported',openCodeReportedCharge:0.002});
    const rowOf=(out,id)=>out.split('\n').find(l=>l.includes(' '+id+' '));
    const save=records=>writeFile(memory,records.map(r=>JSON.stringify(r)).join('\n')+'\n');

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
  const groq=JSON.parse(await readFile(new URL('../routes.json',import.meta.url),'utf8')).find(r=>r.id==='groq');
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
test('keys set-account saves only the Cloudflare account ID, and doctor names the missing half',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-partial-account-');
  await writeFile(path.join(home,'offline.mjs'),"globalThis.fetch=async()=>{throw Error('offline');};");
  const cloudflare=JSON.parse(await readFile(new URL('../providers.json',import.meta.url),'utf8')).find(p=>p.id==='cloudflare');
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
  const missingAccount=cli(['keys','set','cloudflare']);
  assert.equal(missingAccount.status,1);
  assert.equal(missingAccount.stdout,'');
  assert.ok(missingAccount.stderr.includes(cloudflare.setupGuide));
  assert.ok(missingAccount.stderr.includes(cloudflare.freeTier));
  assert.match(missingAccount.stderr,/--account <id>/);
  assert.equal(await savedAccount(),undefined);
  for(const args of [['keys','set-account','cloudflare'],['keys','set-account','cloudflare','--account'],
    ['keys','set-account','cloudflare','--account','bad id!'],['keys','set-account','groq','--account',account],
    ['keys','set-account','no-such-provider','--account',account]]) {
    const run=cli(args);
    assert.notEqual(run.status,0,args.join(' '));
    quiet(run,args.join(' '));
    assert.equal(await savedAccount(),undefined,args.join(' '));
  }

  // Key only.
  const connect=cli(['connect','cloudflare','--model','cf-glm','--workspace',home,'--host','claude'],{[cloudflare.keyEnv]:token});
  assert.equal(connect.status,1);
  assert.equal(connect.stdout,'');
  quiet(connect,'connect key only');
  const recovery=JSON.parse(connect.stderr.slice(connect.stderr.indexOf('{"reason":')));
  assert.equal(recovery.reason,'account_id_missing');
  assert.deepEqual(recovery.privateEntry.args,[bin,'keys','set-account','cloudflare']);
  assert.deepEqual(recovery.resume.args,[bin,'connect','cloudflare','--model','cf-glm','--workspace',home,'--host','claude']);
  assert.equal(existsSync(path.join(home,'.mcp.json')),false);
  const keyOnly=cli(['doctor','--workspace',home],{[cloudflare.keyEnv]:token});
  assert.match(keyOnly.stdout,/Cloudflare Workers AI: key found, account ID missing.*free-sidekick keys set-account cloudflare --account <id>/);
  quiet(keyOnly,'doctor key only');

  // Saving the account ID: no key prompt, no value echoed, key stores unchanged.
  const save=cli(['keys','set-account','cloudflare','--account',account]);
  assert.equal(save.status,0,save.stderr);
  quiet(save,'set-account');
  assert.doesNotMatch(save.stdout,/Enter your|Create a (free|trial) key/);
  assert.equal(await savedAccount(),account);
  assert.equal(await readFile(keyFiles[0],'utf8'),'sentinel-dpapi');
  assert.equal(await readFile(keyFiles[1],'utf8'),'{"groq":"sentinel"}');

  // Remove the deliberately invalid preservation sentinel to exercise a genuinely absent key.
  await rm(keyFiles[0]);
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
  const route=JSON.parse(await readFile(new URL('../routes.json',import.meta.url),'utf8')).find(r=>r.id==='groq-vision');
  const {spawnSync}=await import('node:child_process');
  const note=(...args)=>spawnSync(process.execPath,[bin,'capabilities','note',...args,'--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:30000});
  const lines=async()=>(await readFile(memory,'utf8').catch(()=>'')).split('\n').filter(Boolean).length;
  const rowOf=()=>{
    const out=execFileSync(process.execPath,[bin,'serve','--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:30000,
      input:JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://session/capabilities'}})+'\n'});
    const summary=JSON.parse(JSON.parse(out.split('\n').find(Boolean)).result.contents[0].text);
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
  const show=spawnSync(process.execPath,[bin,'capabilities','show','--workspace',workspace],{env:childEnv,encoding:'utf8'});
  assert.equal(show.status,0,show.stderr);
  for(const args of [['--workspace','--workspace='+workspace],['--workspace',memory]]) {
    const bad=spawnSync(process.execPath,[bin,'capabilities','show',...args],{env:childEnv,encoding:'utf8'});
    assert.equal(bad.status,1); assert.equal(bad.stdout,'');
  }
  const report=JSON.parse(show.stdout);
  assert.deepEqual(report.providers.flatMap(p=>p.models).find(m=>m.id==='groq-vision'),afterFirst);
  assert.equal(await lines(),1,'reading the report does not append observations');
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
    assert.match(pluginInstructions,/\/plugin marketplace add Seddik-Turki\/minions\s/);
    assert.match(pluginInstructions,/\/plugin install free-sidekick@free-sidekick\s/);
    assert.equal(await readFile(path.join(home,'.free-sidekick','fallback-policy'),'utf8'),'FreeOnly');
    assert.match(globalConnect('codex'),/"registered": true/);
    assert.match(await readFile(path.join(isolated.CODEX_HOME,'config.toml'),'utf8'),/mcp_servers\.free-sidekick/);
    assert.equal(await readFile(path.join(home,'.free-sidekick','fallback-policy'),'utf8'),'FreeOnly');
    assert.equal(await readFile(policy,'utf8'),'AllowNative');
    const workerUrl=new URL('../src/worker.mjs',import.meta.url).href;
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
        if(url.endsWith('/key')) return Response.json({data:{free_model_daily_requests:{used:50-Number(process.env.TEST_LEFT),remaining:Number(process.env.TEST_LEFT),limit:50}}});
        if(Number(process.env.TEST_LEFT)<2) throw Error('catalog request before enough free requests were available');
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
    const run=(remaining,pass='',...args)=>spawnSync(process.execPath,[bin,'connect','openrouter',...args],{env:{...childEnv,TEST_LEFT:String(remaining),TEST_PASS:pass},encoding:'utf8'});
    let lowBudgetRetry;
    for (const remaining of [0,1]) {
      const low=run(remaining,'','--workspace',home,'--host','claude','--fallback','FreeOnly','--model','bbb/b:free');
      assert.equal(low.status,1);
      assert.equal(low.stdout,'');
      const report=JSON.parse(low.stderr.slice(low.stderr.indexOf('{"reason":')));
      assert.equal(report.reason,'insufficient_daily_requests');
      assert.equal(report.required,2);
      assert.equal(report.utcDayRequests.remaining,remaining);
      lowBudgetRetry=report.retry;
      assert.deepEqual(report.retry,{command:process.execPath,cwd:process.cwd(),args:[
        bin,'connect','openrouter','--model','bbb/b:free','--workspace',home,'--host','claude','--fallback','FreeOnly'
      ]});
      assert.equal(existsSync(path.join(home,'.mcp.json')),false);
    }
    await assert.rejects(readFile(log),{code:'ENOENT'});
    const atThreshold=spawnSync(lowBudgetRetry.command,lowBudgetRetry.args,{cwd:lowBudgetRetry.cwd,
      env:{...childEnv,TEST_LEFT:'2',TEST_PASS:'bbb/b:free'},encoding:'utf8'});
    assert.equal(atThreshold.status,0,atThreshold.stderr);
    assert.deepEqual(JSON.parse(atThreshold.stdout.slice(atThreshold.stdout.indexOf('{'))).registeredHosts,['claude']);
    assert.deepEqual((await readFile(log,'utf8')).trim().split('\n'),['bbb/b:free']);
    await writeFile(log,'');
    const limited=run(4);
    assert.match(limited.stderr,/"untried":3/);
    assert.deepEqual((await readFile(log,'utf8')).trim().split('\n'),['ddd/d:free','recursive/flint-v1.0:free']);
    await writeFile(log,'');
    const capped=run(50,'','--workspace',home,'--host','codex','--fallback','FreeOnly');
    assert.match(capped.stderr,/"untried":2/);
    assert.match(capped.stderr,/invalid_probe_output/);
    const retry = JSON.parse(capped.stderr.match(/OpenRouter onboarding stopped\. (.+) When ready/)[1]).retry;
    assert.deepEqual(retry,{command:process.execPath,cwd:process.cwd(),args:[
      bin,'connect','openrouter','--model','bbb/b:free','--workspace',home,'--host','codex','--fallback','FreeOnly'
    ]});
    const resumed=spawnSync(retry.command,retry.args,{cwd:retry.cwd,env:{...childEnv,TEST_LEFT:'50',TEST_PASS:'bbb/b:free'},encoding:'utf8'});
    assert.equal(resumed.status,0,resumed.stderr);
    const resumedReceipt=JSON.parse(resumed.stdout.trim().slice(resumed.stdout.indexOf('{')));
    assert.deepEqual(resumedReceipt.registeredHosts,['codex']);
    assert.equal(resumedReceipt.worker.model,'bbb/b:free');
    const exhausted=run(50,'','--model','bbb/b:free');
    assert.match(exhausted.stderr,/All matching candidates were tried/);
    assert.doesNotMatch(exhausted.stderr,/"retry":/);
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
    assert.deepEqual(Object.keys(first),['verified','worker','workspace','registered','registeredHosts']);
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
    assert.equal(report.added.find(m=>m.provider==='opencode-go').accessSource,'https://opencode.ai/docs/console/go/');
    const old=JSON.parse(await readFile(report.file,'utf8'));
    for(const m of old.models) {delete m.access;delete m.accessSource;}
    await writeFile(report.file,JSON.stringify(old));
    const request={jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://providers/free'}};
    const rpc=JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{...options,input:JSON.stringify(request)+'\n'}));
    const summary=JSON.parse(rpc.result.contents[0].text);
    assert.deepEqual(summary.byAccess,counts);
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
    visionlab:{id:'visionlab',models:{
      a:m('vl-image',['text','IMAGE']),b:m('vl-text',['text']),c:m('vl-unknown'),d:m('vl-empty',[])}},
    openrouter:{id:'openrouter',models:{a:m('lab/see:free',['image','text']),b:m('lab/plain:free',['text'])}},
    'opencode-go':{id:'opencode-go',models:{a:m('go-vision',['image']),b:m('go-unknown')}},
    lmstudio:{id:'lmstudio',models:{a:m('local-vision',['image']),b:m('local-unknown')}},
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
  assert.equal(vision.inputModality,'image');
  const row=id=>vision.providers.find(p=>p.provider===id);
  assert.deepEqual(vision.providers.map(p=>p.provider).sort(),['openrouter','visionlab']);
  assert.deepEqual([row('visionlab').models,row('visionlab').candidates,row('visionlab').byAccess],[['vl-image'],1,{unverified:1}]);
  // Absent and empty modality lists are counted separately, never presented as vision models.
  assert.equal(vision.unknownModalityModels,2);
  assert.deepEqual([row('openrouter').models,row('openrouter').candidates,row('openrouter').byAccess,row('openrouter').namedVisionRouteMatches],
    [['lab/see:free'],1,{free_variant:1},0]);
  for(const p of vision.providers) assert.ok(p.models.every(id=>typeof id==='string'),p.provider);
  // Paid subscriptions, local runtimes, text-only and priced listings are excluded, including their unknown-modality rows.
  for(const id of ['opencode-go','lmstudio','textonly','paid']) assert.equal(row(id),undefined,id);
  assert.deepEqual(vision.byAccess,{free_variant:1,local_runtime:0,paid_subscription:0,unverified:1},'unverified stays labeled as unverified');
  for(const id of ['go-vision','local-vision','pricey-vision','vl-text']) assert.ok(!JSON.stringify(vision).includes(id),id);

  // The generic summary keeps its prior shape and counts every free candidate, whatever its inputs.
  const free=read(2);
  assert.equal(free.inputModality,undefined);
  assert.deepEqual(free.byAccess,{free_variant:2,local_runtime:2,paid_subscription:2,unverified:5});
  assert.ok(free.providers.some(p=>p.provider==='textonly'));
  assert.deepEqual(free.providers.find(p=>p.provider==='opencode-go').byAccess,{paid_subscription:2});
  assert.equal(free.stale,false);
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
  assert.match(readFileSync(new URL('../skills/free-sidekick/SKILL.md',import.meta.url),'utf8'),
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
});

test('long investigation reminder counts small results and restarts on delegation', async () => {
  const {step, advisory} = await import('../bin/delegation-reminder.mjs');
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
  const script=fileURLToPath(new URL('../bin/delegation-reminder.mjs',import.meta.url));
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
  const hook=fileURLToPath(new URL('../bin/capture-output.mjs',import.meta.url));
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
  for (const [index,value] of [[4,'2026-02-30'],[6,'https://user:private@example.org/'],[6,'http://example.org'],[8,'two\nlines']]) {
    const invalid=[...note]; invalid[index]=value;
    const res=spawnSync(process.execPath,[bin,...invalid],opts);
    assert.equal(res.status,1);
    assert.doesNotMatch(res.stderr,/private@example/);
  }
  const url=new URL('../src/discovery.mjs',import.meta.url).href;
  const script=`import {saveProviderFinding} from ${JSON.stringify(url)};
    await Promise.all(Array.from({length:11},(_,i)=>saveProviderFinding('example-lab',{
      source:'https://example.org/docs',checkedAt:'2026-11-'+String(i+1).padStart(2,'0'),claim:'Finding '+i
    })));`;
  execFileSync(process.execPath,['--input-type=module','-e',script],opts);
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

test('connect explains catalog-only, research and manual providers before setup', async t => {
  const {dir} = await ownedTempDir(t,'minions-connect-guidance-');
  const guard = path.join(dir,'offline.mjs');
  await writeFile(guard,'globalThis.fetch=()=>process.exit(92);');
  for (const [id,expected] of [
    ['kilo',/no Minions worker route.*discover kilo.*probe kilo.*compare --guided/],
    ['openai',/no Minions worker route.*providers compare openai/],
    ['scaleway',/one million free tokens.*scaleway\.com.*organization.*providers compare --guided/i],
    ['perplexity',/without complimentary API credits.*perplexity\.ai.*providers compare --guided/],
    ['unorouter',/manual setup.*providers compare unorouter/],
    ['Google AI Studio',/enter the key privately with keys set gemini/],
    ['Arena.ai',/discover arena --prompt-key/],
    ['Mistral La Plateforme',/manual setup.*providers compare mistral/],
    [['Scaleway','Generative','APIs'],/providers compare scaleway/],
    [['groq','gemini'],/Usage: free-sidekick connect/],
    ['unlisted-example',/Usage: free-sidekick connect/]
  ]) {
    const operands = Array.isArray(id) ? id : [id];
    const result = spawnSync(process.execPath,[bin,'connect',...operands,'--workspace',dir],{cwd:dir,encoding:'utf8',
      env:{...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,XDG_CONFIG_HOME:dir,SIDEKICK_GEMINI_FREE_KEY:'',NODE_OPTIONS:'--import='+pathToFileURL(guard).href}});
    assert.equal(result.status,1,id);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,expected);
  }
  assert.deepEqual(await readdir(dir),['offline.mjs']);
});

test('Arena guides new users and accepts a private one-time catalog key', async t => {
  const {dir} = await ownedTempDir(t,'minions-arena-key-');
  const stub = path.join(dir,'catalog.mjs');
  await writeFile(stub,`globalThis.fetch = async (url,opts) => {
    if (url !== 'https://api.arena.ai/v1/models' || opts.headers.Authorization !== 'Bearer synthetic-one-use') process.exit(90);
    return Response.json({data:[{id:'fixture-model'}]});
  };`);
  const cli = (args,input='') => spawnSync(process.execPath,[bin,...args],{cwd:dir,input,encoding:'utf8',
    env:{...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,XDG_CONFIG_HOME:dir,ARENA_API_KEY:'environment-sentinel',
      NODE_OPTIONS:'--import='+pathToFileURL(stub).href}});
  const guidance = cli(['connect','arena','--workspace',dir]);
  assert.equal(guidance.status,1);
  assert.match(guidance.stderr,/waitlist.*discover arena --prompt-key.*providers compare --guided/);
  for (const flags of [['--prompt-key'],['--json','--prompt-key'],['--prompt-key','--json']]) {
    const lookup = cli(['discover','arena',...flags],'synthetic-one-use\n');
    assert.equal(lookup.status,0,lookup.stderr);
    assert.deepEqual(JSON.parse(lookup.stdout).models,['fixture-model']);
    assert.doesNotMatch(lookup.stdout+lookup.stderr,/synthetic-one-use|environment-sentinel/);
  }
  for (const flags of [['--prompt-key'],['--prompt-key','--prompt-key'],['--prompt-key=invalid']]) {
    const invalid = cli(['discover','arena',...flags]);
    assert.equal(invalid.status,1);
    assert.equal(invalid.stdout,'');
  }
  assert.deepEqual(await readdir(dir),['catalog.mjs']);
});
test('providers compare describes new-user access before consulting a profile', async t => {
  const {dir} = await ownedTempDir(t,'minions-compare-');
  const guard = path.join(dir,'offline.mjs');
  await writeFile(guard,"globalThis.fetch = () => process.exit(92);");
  const compare = (...ids) => spawnSync(process.execPath,[bin,'providers','compare',...ids],{
    cwd:dir,encoding:'utf8',env:{...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,XDG_CONFIG_HOME:dir,
      SIDEKICK_ENV_FILE:path.join(dir,'missing'),NODE_OPTIONS:'--import='+pathToFileURL(guard).href}
  });
  const selected = compare('gemini','cerebras','arena','openai');
  assert.equal(selected.status,0,selected.stderr);
  const {providers,accountEligibility} = JSON.parse(selected.stdout);
  assert.equal(accountEligibility,'unchecked');
  assert.deepEqual(providers.map(p=>p.id),['gemini','cerebras','arena','openai']);
  assert.deepEqual(providers.map(p=>p.workerSetup),['guided','guided','no_worker_route','no_worker_route']);
  assert.deepEqual(providers[1].guidedSetup.connectArgs,['connect','cerebras']);
  const [manual] = JSON.parse(compare('unorouter').stdout).providers;
  assert.equal(manual.workerSetup,'manual');
  assert.equal(manual.manualSetup.enableStep,'free-sidekick keys set unorouter');
  assert.ok(manual.manualSetup.probeRoutes.length);
  assert.match(providers[0].freeTierCheck.instruction,/Free Tier project/);
  assert.match(providers[0].freeTierCheck.dataUse,/human review.*EEA, Switzerland or UK/);
  assert.equal(providers[0].freeTierCheck.dataUseSource,'https://aistudio.google.com/docs/terms');
  assert.match(providers[1].terms,/payment method is required/);
  assert.ok(providers[1].namedWorkerModels.length);
  for (const p of providers.slice(2)) {
    assert.deepEqual(p.namedWorkerModels,[]);
    assert.ok(p.publicResearch.findings.every(item=>item.source.startsWith('https://')));
  }
  const checks = compare('Arena.ai','Kilo Gateway');
  assert.equal(checks.status,0,checks.stderr);
  const entries = JSON.parse(checks.stdout).providers;
  assert.deepEqual(entries.map(p=>p.publicResearch.catalogCheck),[
    {args:['discover','arena','--prompt-key'],access:'private_key_entry'},
    {args:['discover','kilo'],access:'anonymous'}
  ]);
  assert.ok(entries.every(p=>p.workerSetup==='no_worker_route' && !p.guidedSetup));
  const all = compare();
  assert.equal(all.status,0,all.stderr);
  assert.ok(JSON.parse(all.stdout).providers.length > providers.length);
  const retired = compare('github-models');
  assert.equal(retired.status,0,retired.stderr);
  const [github] = JSON.parse(retired.stdout).providers;
  assert.equal(github.publicResearch.status,'retired');
  assert.deepEqual(github.namedWorkerModels,[]);
  assert.equal(github.guidedSetup,undefined);
  const google = compare('Google AI Studio','Vertex AI','Gemini Enterprise Agent Platform');
  assert.equal(google.status,0,google.stderr);
  const [studio,vertex,previousName] = JSON.parse(google.stdout).providers;
  assert.deepEqual(studio.guidedSetup.connectArgs,['connect','gemini']);
  assert.deepEqual(vertex,previousName);
  assert.equal(vertex.id,'google-vertex');
  assert.equal(vertex.guidedSetup,undefined);
  assert.deepEqual(vertex.namedWorkerModels,[]);
  const cf = compare('cloudflare-workers-ai');
  assert.equal(cf.status,0,cf.stderr);
  const [cloudflare] = JSON.parse(cf.stdout).providers;
  assert.equal(cloudflare.manualSetup.privateEntry,'free-sidekick keys set cloudflare --account <id>');
  assert.equal(cloudflare.manualSetup.interactiveEntry,'free-sidekick keys set cloudflare');
  assert.equal(cloudflare.manualSetup.guide,'https://developers.cloudflare.com/workers-ai/get-started/rest-api/');
  assert.deepEqual(cloudflare.manualSetup.probeRoutes,['cf-gptoss','cf-glm']);
  assert.deepEqual(cloudflare.guidedSetup.connectArgs,['connect','cloudflare']);
  const byName = compare('  ARENA.AI ', 'tOgEtHeR aI', 'Google AI Studio', 'Google AI Studio (Gemini API)', 'NVIDIA Build');
  const byId = compare('arena','togetherai','gemini','gemini','nvidia');
  assert.equal(byName.status,0,byName.stderr);
  assert.equal(byName.stdout,byId.stdout);
  const mistral = compare('Mistral La Plateforme');
  assert.equal(mistral.status,0,mistral.stderr);
  const [codestral] = JSON.parse(mistral.stdout).providers;
  assert.match(codestral.existingKeyNotice,/402 \(2314\).*organization billing/);
  assert.equal(codestral.guidedSetup,undefined);
  const trial = compare('Alibaba Cloud Model Studio');
  assert.equal(trial.status,0,trial.stderr);
  const [alibaba] = JSON.parse(trial.stdout).providers;
  assert.equal(alibaba.id,'alibaba');
  assert.match(alibaba.publicResearch.findings[1].claim,/Free Quota Only defaults to off/);
  assert.deepEqual(alibaba.namedWorkerModels,[]);
  assert.equal(alibaba.guidedSetup,undefined);
  const claudeCredits = compare('Anthropic','OpenAI');
  assert.equal(claudeCredits.status,0,claudeCredits.stderr);
  const [anthropic] = JSON.parse(claudeCredits.stdout).providers;
  assert.deepEqual(anthropic.namedWorkerModels,[]);
  assert.equal(anthropic.guidedSetup,undefined);
  assert.match(anthropic.publicResearch.findings[0].claim,/no included credits/);
  const creditOffers = compare('Fireworks','togetherai');
  assert.equal(creditOffers.status,0,creditOffers.stderr);
  const [fireworks,together] = JSON.parse(creditOffers.stdout).providers;
  assert.equal(fireworks.id,'fireworks-ai');
  assert.match(fireworks.publicResearch.findings[0].claim,/\$1 starter credit/);
  assert.match(fireworks.publicResearch.findings[1].claim,/pauses at zero with Auto Reload off/);
  assert.match(together.publicResearch.findings[0].claim,/purchase of at least \$5/);
  for (const row of [fireworks,together]) {
    assert.deepEqual(row.namedWorkerModels,[]);
    assert.equal(row.guidedSetup,undefined);
  }
  const hf = compare('huggingface');
  assert.equal(hf.status,0,hf.stderr);
  const [hfRow] = JSON.parse(hf.stdout).providers;
  assert.deepEqual(hfRow.namedWorkerModels,[]);
  assert.equal(hfRow.guidedSetup,undefined);
  assert.match(hfRow.publicResearch.findings[0].claim,/zero included monthly/);
  const guided = compare('--guided');
  assert.equal(guided.status,0,guided.stderr);
  const shortlist = JSON.parse(guided.stdout);
  assert.equal(shortlist.accountEligibility,'unchecked');
  assert.deepEqual(Object.fromEntries(shortlist.providers.map(p=>[p.id,p.guidedSetup.method])),{
    nvidia:'private_key_entry',groq:'private_key_entry',gemini:'private_key_entry',zai:'private_key_entry',cloudflare:'private_key_entry',cerebras:'private_key_entry','cohere-direct':'private_key_entry',
    openrouter:'browser_consent',opencode:'keyless_cli'
  });
  for (const p of shortlist.providers) assert.deepEqual(p.guidedSetup.connectArgs,['connect',p.id]);
  const imageSetup = JSON.parse(compare('--guided','--vision').stdout);
  assert.equal(imageSetup.accountEligibility,'unchecked');
  assert.equal(imageSetup.capability,'vision');
  assert.deepEqual(imageSetup.providers.map(p=>p.id),['groq','gemini','zai']);
  assert.deepEqual(imageSetup.providers.map(p=>p.guidedSetup.onlyRoute),['groq-vision','gemini-flash','glm-vision']);
  for (const p of imageSetup.providers) {
    assert.deepEqual(p.guidedSetup.connectArgs,['connect',p.id,'--model',p.namedWorkerModels[0]]);
    assert.ok(p.namedWorkerModels.length);
  }
  assert.deepEqual(JSON.parse(compare('--vision','--guided').stdout),imageSetup);
  for (const p of shortlist.providers) {
    assert.ok(p.accessBasis, p.id);
    assert.match(p.termsSource,/^https:/,p.id);
  }
  for (const p of providers.slice(2)) assert.equal(p.guidedSetup,undefined);
  for (const unknown of ['--guided','--vision','--paid','toString','missing']) {
    const bad = compare('groq',unknown);
    assert.equal(bad.status,1);
    assert.equal(bad.stdout,'');
  }
  assert.deepEqual(await readdir(dir),['offline.mjs']);
});
test('provider search separates model and host matches from unverified catalog leads',async t=>{
  const {searchProviderCatalog}=await import('../src/discovery.mjs');
  const snapshot={openRouterFreeEndpoints:[{model:'example/model:free',providers:['Blue Host','Green Host'],source:'fixture'}],
    candidatesRequiringAccessVerification:{'blue-api':{docs:'fixture',models:['chat','green-model']}}};
  const blue=searchProviderCatalog(' BLUE ',snapshot);
  assert.deepEqual(blue.openRouterEndpoints[0].providers,['Blue Host']);
  assert.deepEqual(blue.unverifiedProviders,[{provider:'blue-api',models:['chat','green-model'],docs:'fixture'}]);
  const green=searchProviderCatalog('green',snapshot);
  assert.deepEqual(green.unverifiedProviders[0].models,['green-model']);
  assert.deepEqual(searchProviderCatalog('model:free',snapshot).openRouterEndpoints[0].providers,['Blue Host','Green Host']);
  const {dir}=await ownedTempDir(t,'minions-provider-search-');
  const guard=path.join(dir,'offline.mjs');
  await writeFile(guard,"globalThis.fetch=()=>{throw Error('unexpected catalog request')};");
  const run=(...args)=>spawnSync(process.execPath,['--import',pathToFileURL(guard).href,bin,'providers','search',...args],{cwd:dir,env,encoding:'utf8'});
  const report=JSON.parse(run('Google AI Studio').stdout);
  assert.ok(report.namedRoutes.some(r=>r.provider==='gemini'));
  assert.equal(report.availability,'unchecked');
  const raw=await readFile(new URL('../docs/free-provider-catalog.json',import.meta.url));
  const {createHash}=await import('node:crypto');
  assert.equal(report.snapshotSha256,createHash('sha256').update(raw).digest('hex'));
  for (const [query,id] of [['  TOGETHER AI ','togetherai'],['Arena.ai','arena'],['coding-router-preview','arena'],['github-models','github-models']]) {
    const {research} = JSON.parse(run(query).stdout);
    assert.deepEqual(research.map(row=>row.provider),[id]);
    assert.deepEqual(research[0].inspectArgs,['providers','inspect',id,'--offline']);
    assert.match(research[0].checkedAt,/^\d{4}-\d{2}-\d{2}$/);
  }
  const none=JSON.parse(run('nonexistent-search-fixture').stdout);
  for(const key of ['namedRoutes','openRouterEndpoints','unverifiedProviders','research']) assert.deepEqual(none[key],[]);
  for(const args of [[],['  '],['alpha','beta'],['--workspace=x']]) {
    const invalid=run(...args);
    assert.equal(invalid.status,1); assert.equal(invalid.stdout,'');
  }
});

test('offline OpenRouter discovery uses the bundled snapshot under a network ban', async t => {
  const {createHash} = await import('node:crypto');
  const dir = await mkdtemp(path.join(tmpdir(), 'minions-offline-discovery-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const guard = path.join(dir, 'offline.mjs');
  await writeFile(guard, "globalThis.fetch = () => { throw Error('unexpected catalog request'); };");
  const raw = await readFile(new URL('../docs/free-provider-catalog.json', import.meta.url));
  const args = ['--import', pathToFileURL(guard).href, bin, 'discover', 'openrouter', '--offline'];
  const run = (...extra) => JSON.parse(execFileSync(process.execPath, [...args, ...extra], {cwd: dir}));
  const plain = run();
  assert.equal(plain.source, 'bundled-catalog');
  assert.equal(plain.snapshotSha256, createHash('sha256').update(raw).digest('hex'));
  assert.deepEqual(plain.models, JSON.parse(raw).openRouterFreeEndpoints);
  assert.equal(plain.budget, undefined);
  const report = run('--prompt-tokens', '32768', '--completion-tokens', '4096', '--input-modality', 'image');
  const {assessOpenRouterBudget} = await import('../src/discovery.mjs');
  assert.deepEqual(report.budget, assessOpenRouterBudget(plain.models, 32768, 4096, 'image'));
});

test('ambiguous discovery flags fail before any catalog request', () => {
  const guard = 'data:text/javascript,' + encodeURIComponent("globalThis.fetch = () => {throw Error('NETWORK_SENTINEL')};");
  for (const [flags, message] of [
    [['--offlien'], 'Unknown discovery option: --offlien'],
    [['--offline', '--offline'], 'Repeated discovery option: --offline'],
    [['--prompt-tokens=8', '--prompt-tokens', '12'], 'Repeated discovery option: --prompt-tokens'],
    [['--json=false'], '--json takes no value'],
    [['--_=bad'], 'Unknown discovery option: --_']
  ]) {
    const result = spawnSync(process.execPath, ['--import', guard, bin, 'discover', 'openrouter', ...flags], {encoding: 'utf8'});
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes(message), result.stderr);
    assert.ok(!result.stderr.includes('NETWORK_SENTINEL'));
  }
});

test('misplaced Kilo probe selector cannot dispatch an OpenRouter probe',()=>{
  const guard='data:text/javascript,'+encodeURIComponent("globalThis.fetch=()=>{throw Error('unexpected network access')}");
  const result=spawnSync(process.execPath,['--import',guard,bin,'probe','--json','kilo','org/model:free'],{env,encoding:'utf8'});
  assert.equal(result.status,1);
  assert.equal(result.stdout,'');
  assert.match(result.stderr,/Usage: free-sidekick probe/);
  const workspace=spawnSync(process.execPath,['--import',guard,bin,'probe','unconfigured-test-route','--workspace','kilo'],{env,encoding:'utf8'});
  assert.doesNotMatch(workspace.stderr,/Usage: free-sidekick probe/);
});

test('guided key-provider connect reads the marker only through the chosen provider', async t => {
  const root=await mkdtemp(path.join(tmpdir(),'minions-keyed-connect-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const stub=path.join(root,'fetch.mjs');
  const log=path.join(root,'requests.jsonl');
  await writeFile(stub,`import {appendFileSync} from 'node:fs';
    globalThis.fetch=async(url,options)=>{
      appendFileSync(process.env.REQUEST_LOG,JSON.stringify(String(url))+'\\n');
      if(process.env.REJECT_PROBE) return new Response('{}',{status:401});
      const body=JSON.parse(options.body);
      const read=body.messages.find(m=>m.role==='tool');
      const marker=read?.content.match(/Worker verification code: ([a-f0-9-]+)/)?.[1];
      const message=read ? {role:'assistant',content:marker}
        : {role:'assistant',tool_calls:[{id:'r',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
      return Response.json({model:body.model,choices:[{message,finish_reason:read?'stop':'tool_calls'}]});
    };`);
  const providers=JSON.parse(await readFile(new URL('../providers.json',import.meta.url),'utf8'));
  for(const [provider,reject,model] of [['nvidia',false,'poolside/laguna-xs-2.1'],['nvidia',true],['groq',false],['gemini',false],['gemini',true],['zai',false,'glm-4.5-flash'],['zai',true,'glm-4.5-flash'],['cloudflare',false,'@cf/openai/gpt-oss-120b'],['cloudflare',true],['cerebras',false,'gpt-oss-120b'],['cerebras',true],['cohere-direct',false],['cohere-direct',true]]) {
    const project=await mkdtemp(path.join(root,'project-'));
    await writeFile(log,'');
    const run=spawnSync(process.execPath,[bin,'connect',provider,...(model?['--model',model]:[]),'--workspace',project,'--host','claude','--fallback','FreeOnly'],{
      cwd:project,encoding:'utf8',timeout:20000,env:{...env,HOME:project,USERPROFILE:project,
        APPDATA:project,LOCALAPPDATA:project,XDG_CONFIG_HOME:project,SIDEKICK_MEMORY:path.join(project,'history'),
        SIDEKICK_CEREBRAS_FREE_KEY:'synthetic-cerebras',SIDEKICK_ZAI_FREE_KEY:'synthetic-zai',SIDEKICK_CLOUDFLARE_FREE_KEY:'synthetic-cf',SIDEKICK_CLOUDFLARE_ACCOUNT_ID:'test-account',SIDEKICK_COHERE_FREE_KEY:'synthetic-cohere',SIDEKICK_GEMINI_FREE_KEY:'synthetic-gemini',REJECT_PROBE:reject?'1':'',REQUEST_LOG:log,
        NODE_OPTIONS:'--import='+pathToFileURL(stub).href}});
    assert.equal(run.status,reject?1:0,run.stderr);
    const urls=(await readFile(log,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
    assert.ok(urls.length >= (reject ? 1 : 2));
    assert.deepEqual([...new Set(urls)],[providers.find(p=>p.id===provider).url.replace('{account}','test-account')]);
    assert.equal(existsSync(path.join(project,'.mcp.json')),!reject);
    if(!reject){
      const receipt=JSON.parse(run.stdout.slice(run.stdout.indexOf('{\n  "verified"')));
      assert.equal(receipt.worker.provider,provider);
      if (model) assert.equal(receipt.worker.model,model);
      assert.deepEqual(receipt.registeredHosts,['claude']);
    }
  }
});

test('fcc isolates the project, disables native handoff and forwards the launcher exit status', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'minions-fcc-'));
  try {
    const project = path.join(root, 'space & project');
    await mkdir(path.join(project, '.sidekick'), {recursive:true});
    await writeFile(path.join(project, '.sidekick', 'fallback-policy'), 'AllowNative');
    const name = process.platform === 'win32' ? 'fcc-claude.exe' : 'fcc-claude';
    await writeFile(path.join(project, name), '', {mode:0o755});
    const nested = path.join(project, '.sidekick');
    await writeFile(path.join(nested, name), '', {mode:0o755});
    const run = (...args) => spawnSync(process.execPath, [bin, 'fcc', '--workspace', project, ...args],
      {env:{...env, UV_TOOL_BIN_DIR:nested, PATH: [nested, project, root].join(path.delimiter)}, cwd:root, encoding:'utf8'});
    assert.match(run().stderr, /Install fcc-claude/);
    assert.deepEqual(JSON.parse(run('--results').stdout),[]);
    assert.equal(run('--results','--free-parent').status,1);
    const {sessionPrefix,saveResults}=await import('../bin/free-parent.mjs');
    const results=await mkdtemp(path.join(tmpdir(),sessionPrefix(project)));
    try {
      const receipt={delegationId:'123e4567-e89b-12d3-a456-426614174000',turn:1,answer:'PRIVATE_ANS',
        proposedEdit:{file:'retry.js',line:1,before:'old',after:'new'}};
      saveResults(results)(receipt);
      const listing=run('--results');
      assert.equal(listing.status,0);
      assert.doesNotMatch(listing.stdout,/PRIVATE_ANS/);
      assert.deepEqual(JSON.parse(listing.stdout).map(r=>[r.directory,r.count]),[[results,1]]);
      const [id]=JSON.parse(listing.stdout)[0].ids;
      assert.equal(id,receipt.delegationId+'-1');
      assert.deepEqual(JSON.parse(run('--result',id).stdout),receipt);
      const tests={...receipt,turn:2,proposedEdit:{...receipt.proposedEdit,file:'retry.test.js'}};
      const review={delegationId:receipt.delegationId,turn:3,answer:'Review only'};
      saveResults(results)(tests);
      saveResults(results)(review);
      assert.deepEqual(JSON.parse(run('--result','latest').stdout),review);
      assert.deepEqual(JSON.parse(run('--result','latest-edit').stdout),tests);
      const testId=receipt.delegationId+'-2';
      const batch=run('--edits',testId+','+id);
      assert.equal(batch.status,0,batch.stderr);
      assert.deepEqual(JSON.parse(batch.stdout),[tests.proposedEdit,receipt.proposedEdit]);
      assert.doesNotMatch(batch.stdout,/PRIVATE_ANS/);
      const another=await mkdtemp(path.join(tmpdir(),sessionPrefix(project)));
      try {
        saveResults(another)({...receipt,turn:4});
        for(const args of [['--edits',id+','+receipt.delegationId+'-4'],['--edits',id+','+receipt.delegationId+'-3'],
          ['--edits',id+',missing'],['--edits',id+','+id],['--edits',id+','],['--edits',id,'--edits',testId],
          ['--edits',id,'--results'],['--edits',id,'--result','latest'],['--edits',id,'--free-parent'],
          ['--edits',id,'--dry-run'],['--edits'],['--edits','../outside']]){
          const result=run(...args);
          assert.equal(result.status,1,args.join(' '));
          assert.equal(result.stdout,'');
          assert.doesNotMatch(result.stderr,/PRIVATE_ANS/);
        }
      } finally { await rm(another,{recursive:true,force:true}); }
      const recent=run('--result','latest-edit','--file','retry.js');
      assert.deepEqual(JSON.parse(recent.stdout),receipt);
      await writeFile(path.join(root,'retry.js'),'old');
      const check=spawnSync(process.execPath,[bin,'check-edit','retry.js','--preview'],
        {cwd:root,env,input:recent.stdout,encoding:'utf8'});
      assert.deepEqual(JSON.parse(check.stdout),{status:'current',preview:'new'});
      for(const args of [['--result','latest-edit','--file','Retry.js'],['--result','latest-edit','--file'],
        ['--file','retry.js'],['--result','latest','--file','retry.js'],['--result'],['--result','../other'],['--result','latest','--dry-run'],
        ['--result',id,'--results'],['--result',id,'--free-parent']]){
        const failed=run(...args);
        assert.equal(failed.status,1);
        assert.equal(failed.stdout,'');
        assert.doesNotMatch(failed.stderr,/PRIVATE_ANS/);
      }
      await writeFile(path.join(results,id+'.json'),'PRIVATE_ANS invalid');
      const invalid=run('--result',id);
      assert.equal(invalid.status,1);
      assert.doesNotMatch(invalid.stdout+invalid.stderr,/PRIVATE_ANS/);
    } finally { await rm(results,{recursive:true,force:true}); }
    assert.match(run('--fallback', 'AllowNative').stderr, /Usage:/);
    const preview = JSON.parse(run('--dry-run').stdout);
    assert.equal(preview.launcher, null);
    assert.equal(preview.parentModels,undefined);
    assert.deepEqual(JSON.parse(run('--free-parent','--dry-run').stdout).parentModels,
      ['zai_api/glm-4.7-flash','zai_api/glm-4.5-flash']);
    assert.notEqual(run('--free-parent','paid','--dry-run').status,0);
    assert.deepEqual(preview.args.slice(0,2), ['--strict-mcp-config','--mcp-config']);
    const servers = JSON.parse(preview.args[2]).mcpServers;
    assert.deepEqual(Object.keys(servers), ['free-sidekick']);
    const server = servers['free-sidekick'];
    assert.deepEqual(server.args, [bin,'serve','--workspace',project]);
    const check = "import {applyFallbackPolicy} from " + JSON.stringify(new URL('../src/worker.mjs',import.meta.url).href) +
      ";console.log((await applyFallbackPolicy({status:'native_fallback'})).status)";
    assert.equal(execFileSync(server.command, ['--input-type=module','-e',check],
      {env:{...env,...server.env,SIDEKICK_ROOT:project},cwd:project,encoding:'utf8'}).trim(), 'unavailable');
    await writeFile(path.join(root, name), '', {mode:0o755});
    const stale = spawnSync(process.execPath, [bin,'fcc','--workspace',project,'--dry-run'],
      {env:{...env,PATH:nested,UV_TOOL_BIN_DIR:root},cwd:root,encoding:'utf8'});
    assert.equal(JSON.parse(stale.stdout).launcher, path.join(root,name));
    const mock = path.join(root,'mock.mjs');
    await writeFile(mock, `import cp from 'node:child_process';
      import {syncBuiltinESMExports} from 'node:module';
      cp.spawnSync = (file,args,options) => {
        console.log(JSON.stringify({file,args,options}));
        return {status:17};
      };
      syncBuiltinESMExports();`);
    const launched = spawnSync(process.execPath, ['--import',pathToFileURL(mock).href,bin,'fcc','--workspace',project],
      {env:{...env,PATH:[nested,root].join(path.delimiter)},cwd:root,encoding:'utf8'});
    assert.equal(launched.status, 17, launched.stderr);
    assert.deepEqual(JSON.parse(launched.stdout), {file:path.join(root,name),args:preview.args,options:{cwd:project,stdio:'inherit'}});
    assert.deepEqual((await readdir(project)).sort(), ['.sidekick',name]);
  } finally { await rm(root, {recursive:true, force:true}); }
});

test('short help leads with setup and keeps the full reference accessible', () => {
  const help = (...args) => execFileSync(process.execPath,[bin,...args],{env,encoding:'utf8'});
  const brief = help('--help');
  assert.ok(brief.split('\n').length <= 12);
  assert.match(brief, /connect --workspace/);
  assert.equal(help('help'), brief);
  assert.match(help('help','all'), /terraform-changes/);
  assert.match(help('fcc','--help'), /--dry-run/);
  assert.equal(help('help','fcc'), help('fcc','-h'));
});

test('OpenCode block edits require a completed read of the exact staged target',async t=>{
  const file='retry.js', before='function delay() {\n  return 0;\n}', after='function delay() {\n  return 1;\n}';
  const {workspace,child}=await serveInTempWorkspace(t,'minions-cli-edit-',async dir=>{
    const mock=path.join(dir,'opencode.mjs');
    await writeFile(mock,openCodeHelp+`import path from 'node:path';
      const emit=(type,part)=>console.log(JSON.stringify({type,part}));
      const wrong=process.argv.at(-1).startsWith('Wrong');
      emit('step_start',{});
      emit('tool_use',{tool:'read',state:{status:'completed',input:{path:path.resolve('inputs',wrong?'2.txt':'1.txt')}}});
      emit('text',{text:${JSON.stringify(JSON.stringify({file,line:1,before,after}))}});
      emit('step_finish',{reason:'stop',cost:0,tokens:{input:12,output:15}});`);
    return {SIDEKICK_OPENCODE_CLI:'1',SIDEKICK_OPENCODE_BIN:mock};
  });
  await writeFile(path.join(workspace,file),before);
  await writeFile(path.join(workspace,'other.js'),before);
  for(const [id,task] of [[1,'Implement delay'],[2,'Wrong file']]){
    const reply=await rpc(child,{jsonrpc:'2.0',id,method:'tools/call',params:{name:'delegate',
      arguments:{task,files:[file,'other.js'],onlyRoute:'oc-deepseek',proposeEdit:'block',editFile:file,nativeFallback:false}}});
    const value=JSON.parse(reply.result.content[0].text);
    if(id===1) assert.deepEqual(value.proposedEdit,{file,line:1,endLine:3,before,after});
    else assert.equal(value.status,'unavailable');
  }
  assert.equal(await readFile(path.join(workspace,file),'utf8'),before);
});

test('check-edit verifies the named project file without writing it', async t => {
  const {dir}=await ownedTempDir(t,'minions-check-edit-');
  const file='retry.js', target=path.join(dir,file);
  const edit={file,line:1,endLine:2,before:'a\nb',after:'c'};
  const run=(value,name=file,...flags)=>spawnSync(process.execPath,[bin,'check-edit',name,...flags],
    {cwd:dir,env,encoding:'utf8',input:JSON.stringify(value)});
  await writeFile(target,'a\r\nb\r\n');
  const ok=run({proposedEdit:edit});
  assert.equal(ok.status,0,ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout),{status:'current'});
  assert.deepEqual(JSON.parse(run(edit,file,'--preview').stdout),{status:'current',preview:'c\r\n'});
  assert.equal(run(edit,file,'--apply').status,1);
  assert.equal(await readFile(target,'utf8'),'a\r\nb\r\n');
  await writeFile(target,'x\na\nb\n');
  const stale=run(edit);
  assert.equal(stale.status,3);
  assert.deepEqual(JSON.parse(stale.stdout),{status:'stale'});
  assert.equal(run({...edit,file:'other.js'}).status,1);
  assert.equal(run({...edit,line:0}).status,1);
  assert.equal(run({...edit,file:target},target).status,1);
  assert.equal(run({...edit,file:'../retry.js'},'../retry.js').status,1);
  assert.deepEqual(JSON.parse(run(edit,file,'--preview').stdout),{status:'stale'});
  assert.deepEqual(JSON.parse(run({...edit,line:0},file,'--preview').stdout),{status:'invalid'});
  await writeFile(target,Buffer.from([0xff]));
  assert.equal(run(edit,file,'--preview').status,1);
});

test('check-edit --patch exports an applicable change only for a current receipt', async t => {
  const {dir}=await ownedTempDir(t,'minions-patch-');
  const file='retry helper.js';
  const target=path.join(dir,file);
  const edit={file,line:2,endLine:3,before:'a\nb',after:'x\ny\nz'};
  const run=value=>spawnSync(process.execPath,[bin,'check-edit',value.file,'--patch'],
    {cwd:dir,env,encoding:'utf8',input:JSON.stringify({proposedEdit:value})});
  const original='head\r\na\r\nb\r\nlast';
  await writeFile(target,original);
  const malformed=run({...edit,after:'\ud800'});
  assert.equal(malformed.status,1);
  assert.equal(malformed.stdout,'');
  const patch=run(edit);
  assert.equal(patch.status,0,patch.stderr);
  assert.equal(await readFile(target,'utf8'),original);
  for(const args of [['--check'],[]]) {
    const git=spawnSync('git',['-c','core.autocrlf=false','apply',...args,'-'],
      {cwd:dir,env,input:patch.stdout,encoding:'utf8'});
    assert.equal(git.status,0,git.stderr);
  }
  assert.equal(await readFile(target,'utf8'),'head\r\nx\r\ny\r\nz\r\nlast');
  const stale=run(edit);
  assert.equal(stale.status,3);
  assert.equal(stale.stdout,'');
  for(const invalid of [{...edit,line:0},{...edit,file:'../evil'},{...edit,file:'.git/config'}]){
    const result=run(invalid);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
  }
});

test('apply-edit atomically applies verified proposals and preserves encoding and endings', async t => {
  const {dir}=await ownedTempDir(t,'minions-apply-edit-');
  const file='retry.js', target=path.join(dir,file);
  const original='\uFEFFhead\r\na\r\nb\r\nlast';
  await writeFile(target,original);
  const edit={file,line:2,endLine:3,before:'a\nb',after:'x\ny\nz'};
  const run=(value,name=file,extra=[])=>spawnSync(process.execPath,[bin,'apply-edit',name,...extra],
    {cwd:dir,env,encoding:'utf8',input:JSON.stringify(value)});
  const dry=run({proposedEdit:edit},file,['--dry-run']);
  assert.equal(dry.status,0,dry.stderr);
  assert.deepEqual(JSON.parse(dry.stdout),{status:'would_apply',file,line:2,endLine:3,bytesBefore:Buffer.byteLength(original),bytesAfter:Buffer.byteLength('\uFEFFhead\r\nx\r\ny\r\nz\r\nlast')});
  assert.equal(await readFile(target,'utf8'),original);
  const applied=run({proposedEdit:edit});
  assert.equal(applied.status,0,applied.stderr);
  assert.equal(JSON.parse(applied.stdout).status,'applied');
  assert.equal(await readFile(target,'utf8'),'\uFEFFhead\r\nx\r\ny\r\nz\r\nlast');
  const stale=run(edit);
  assert.equal(stale.status,3);
  assert.equal(stale.stdout,'');
  for(const invalid of [{...edit,line:0},{...edit,file:'other.js'},{...edit,file:'../evil'},{...edit,file:'.git/config'}]){
    const result=run(invalid,invalid.file);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
  }
  const real=path.join(dir,'real.js'), link=path.join(dir,'link.js');
  await writeFile(real,'a\nb\n');
  let linked=false;
  try { symlinkSync(real,link); linked=true; } catch(error) { if(!['EPERM','EACCES'].includes(error.code)) throw error; }
  if(linked) {
    const refused=run({file:'link.js',line:1,before:'a',after:'c'},'link.js');
    assert.equal(refused.status,1);
    assert.equal(await readFile(real,'utf8'),'a\nb\n');
  }
});

test('apply-edits validates all hunks upfront, applies bottom-to-top, and stays atomic on failure', async t => {
  const {dir}=await ownedTempDir(t,'minions-apply-edits-');
  const a=path.join(dir,'a.js'), b=path.join(dir,'b.js');
  await writeFile(a,'l1\nl2\nl3\nl4\n');
  await writeFile(b,'one\ntwo\n');
  const run=(payload,extra=[])=>spawnSync(process.execPath,[bin,'apply-edits',...extra],
    {cwd:dir,env,encoding:'utf8',input:JSON.stringify(payload)});
  const good=[
    {proposedEdit:{file:'a.js',line:1,endLine:1,before:'l1',after:'L1_A\nL1_B'}},
    {file:'a.js',line:3,endLine:4,before:'l3\nl4',after:'L34'},
    {file:'b.js',line:2,before:'two',after:'TWO'}
  ];
  const badOverlap=[
    {file:'a.js',line:1,endLine:2,before:'l1\nl2',after:'x'},
    {file:'a.js',line:2,before:'l2',after:'y'}
  ];
  assert.equal(run(badOverlap).status,1);
  assert.equal(await readFile(a,'utf8'),'l1\nl2\nl3\nl4\n');
  const staleBatch=[
    {file:'a.js',line:1,before:'l1',after:'changed'},
    {file:'b.js',line:1,before:'wrong',after:'nope'}
  ];
  const staleResult=run(staleBatch);
  assert.equal(staleResult.status,3);
  assert.equal(await readFile(a,'utf8'),'l1\nl2\nl3\nl4\n');
  assert.equal(await readFile(b,'utf8'),'one\ntwo\n');
  const dry=run({edits:good},['--dry-run']);
  assert.equal(dry.status,0,dry.stderr);
  assert.equal(JSON.parse(dry.stdout).status,'would_apply');
  assert.equal(await readFile(a,'utf8'),'l1\nl2\nl3\nl4\n');
  const applied=run(good);
  assert.equal(applied.status,0,applied.stderr);
  assert.deepEqual(JSON.parse(applied.stdout).status,'applied');
  assert.equal(await readFile(a,'utf8'),'L1_A\nL1_B\nl2\nL34\n');
  assert.equal(await readFile(b,'utf8'),'one\nTWO\n');
});

test('doctor --json reports providers and Gemini/Antigravity registrations without leaking keys', async t => {
  const {dir}=await ownedTempDir(t,'minions-doctor-json-');
  const launcher={command:process.execPath,args:[bin,'serve','--workspace',dir]};
  await mkdir(path.join(dir,'.gemini'),{recursive:true});
  await mkdir(path.join(dir,'.agents'),{recursive:true});
  await writeFile(path.join(dir,'.gemini','settings.json'),JSON.stringify({mcpServers:{'free-sidekick':launcher}}));
  await writeFile(path.join(dir,'.agents','mcp_config.json'),JSON.stringify({mcpServers:{'free-sidekick':launcher}}));
  const out=execFileSync(process.execPath,[bin,'doctor','--workspace',dir,'--json'],{env,encoding:'utf8'});
  assert.ok(!out.includes('synthetic-groq') && !out.includes('synthetic-nvidia'));
  const report=JSON.parse(out);
  assert.equal(report.node.ok,true);
  assert.equal(report.providers.find(p=>p.id==='groq').state,'ready');
  assert.equal(report.registrations.geminiProject.state,'verified');
  assert.equal(report.registrations.antigravityProject.state,'verified');
  assert.equal(report.registrations.claude.state,'absent');
});

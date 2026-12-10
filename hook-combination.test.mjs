// Integration test for the combined PostToolUse hook: `node bin/capture-output.mjs --remind`.
// One process both captures large Bash output and runs the delegation reminder, so the reminder must count
// what the model actually sees (the capture receipt) rather than the raw output it replaced.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {appendFile, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(here, 'bin', 'capture-output.mjs');
const BIG = 50 * 1024; // above both the 16 KiB capture threshold and, over five calls, the 40,000-byte reminder threshold

async function tempDir(t, prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

function runHook(event, env) {
  const childEnv = {...process.env, ...env};
  delete childEnv.CLAUDE_PROJECT_DIR;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK, '--remind'], {env: childEnv, stdio: ['pipe', 'pipe', 'pipe']});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      let output = null;
      if (stdout.trim()) output = JSON.parse(stdout);
      resolve({code, output, stderr});
    });
    child.stdin.end(JSON.stringify(event));
  });
}

let sequence = 0;
function bashEvent(session, cwd, stdout, stderr = '') {
  sequence += 1;
  return {
    session_id: session,
    transcript_path: path.join(cwd, 'transcript.jsonl'),
    cwd,
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_use_id: 'toolu_combined_' + sequence,
    tool_input: {command: 'cat sample.log'},
    tool_response: {stdout, stderr, interrupted: false, isImage: false},
  };
}

const bigOutput = marker => ('line ' + marker + ' ' + 'x'.repeat(70) + '\n').repeat(Math.ceil(BIG / 80));
const specific = output => output?.hookSpecificOutput ?? {};

test('five large captured results are replaced and do not trigger a reminder', async t => {
  const workspace = await tempDir(t, 'minions-combined-ws-');
  const state = await tempDir(t, 'minions-combined-state-');
  const env = {MINIONS_CAPTURE_ROOT: workspace, FREE_SIDEKICK_REMINDER_STATE_DIR: state};

  for (let i = 1; i <= 5; i++) {
    const stdout = bigOutput('captured-' + i);
    const {code, output, stderr} = await runHook(bashEvent('session-captured', workspace, stdout), env);
    assert.equal(code, 0, stderr);
    const hook = specific(output);
    assert.equal(hook.hookEventName, 'PostToolUse');
    assert.ok(hook.updatedToolOutput, 'call ' + i + ' should replace the output');
    assert.match(hook.updatedToolOutput.stdout, /minions-captures\//);
    assert.doesNotMatch(hook.updatedToolOutput.stdout, /Stream interleaving/);
    assert.ok(hook.updatedToolOutput.stdout.length < 2048, 'receipt stays bounded');
    assert.equal(hook.updatedToolOutput.interrupted, false, 'result status metadata is preserved');
    assert.equal(hook.additionalContext, undefined, 'call ' + i + ' must not remind: the model only saw receipts');

    const saved = /minions-captures\/\S+\.stdout/.exec(hook.updatedToolOutput.stdout)[0];
    assert.equal(await readFile(path.join(workspace, saved), 'utf8'), stdout, 'capture is byte-exact');
  }
  const files = (await readdir(path.join(workspace, 'minions-captures'))).filter(name => name.endsWith('.stdout'));
  assert.equal(files.length, 5);
});

test('when capture fails open the original output counts and the fifth result reminds', async t => {
  const workspace = await tempDir(t, 'minions-combined-ws-');
  const state = await tempDir(t, 'minions-combined-state-');
  const unusableRoot = path.join(workspace, 'not-a-directory');
  await writeFile(unusableRoot, 'a file, so it cannot hold minions-captures');
  const env = {MINIONS_CAPTURE_ROOT: unusableRoot, FREE_SIDEKICK_REMINDER_STATE_DIR: state};

  for (let i = 1; i <= 5; i++) {
    const {code, output, stderr} = await runHook(bashEvent('session-uncaptured', workspace, bigOutput('raw-' + i)), env);
    assert.equal(code, 0, stderr);
    const hook = specific(output);
    assert.equal(hook.updatedToolOutput, undefined, 'call ' + i + ' keeps the original output');
    if (i < 5) assert.equal(hook.additionalContext, undefined, 'call ' + i + ' is below the five-result threshold');
    else assert.match(hook.additionalContext ?? '', /free-sidekick advisory/);
  }
});

test('a reminder state failure leaves the capture receipt intact', async t => {
  const workspace = await tempDir(t, 'minions-combined-ws-');
  const scratch = await tempDir(t, 'minions-combined-state-');
  const brokenState = path.join(scratch, 'state-is-a-file');
  await writeFile(brokenState, 'a file, so no per-session state directory can be made inside it');
  const env = {MINIONS_CAPTURE_ROOT: workspace, FREE_SIDEKICK_REMINDER_STATE_DIR: brokenState};

  const stdout = bigOutput('state-failure');
  const {code, output, stderr} = await runHook(bashEvent('session-broken-state', workspace, stdout, 'warning: small stderr\n'), env);
  assert.equal(code, 0, stderr);
  const hook = specific(output);
  assert.ok(hook.updatedToolOutput, 'capture still replaces the output');
  assert.match(hook.updatedToolOutput.stdout, /minions-captures\//);
  assert.equal(hook.updatedToolOutput.stderr, 'warning: small stderr\n', 'small stderr stays inline');
  assert.equal(hook.additionalContext, undefined);
  const saved = /minions-captures\/\S+\.stdout/.exec(hook.updatedToolOutput.stdout)[0];
  assert.equal(await readFile(path.join(workspace, saved), 'utf8'), stdout);
});

test('a native PowerShell result is captured with exact Unicode multiline stdout and stderr kept inline', async t => {
  const workspace = await tempDir(t, 'minions-combined-ws-');
  const state = await tempDir(t, 'minions-combined-state-');
  const env = {MINIONS_CAPTURE_ROOT: workspace, FREE_SIDEKICK_REMINDER_STATE_DIR: state};

  // CRLF line endings, multi-byte characters (accented Latin, CJK, emoji) and a trailing line without a newline.
  const row = i => 'Ligne ' + i + ' — café ✓ 東京 🚀 état=OK\r\n';
  const stdout = Array.from({length: 600}, (_, i) => row(i + 1)).join('') + 'Fin: été 💾';
  const stderr = 'AVERTISSEMENT : délai dépassé — nouvel essai ⚠\r\n';
  assert.ok(Buffer.byteLength(stdout, 'utf8') > 16 * 1024, 'fixture is above the capture threshold');

  const event = bashEvent('session-powershell', workspace, stdout, stderr);
  event.tool_name = 'PowerShell';
  event.tool_input = {command: 'Get-Content sample.log'};

  const {code, output, stderr: hookStderr} = await runHook(event, env);
  assert.equal(code, 0, hookStderr);
  const hook = specific(output);
  assert.equal(hook.hookEventName, 'PostToolUse');
  assert.ok(hook.updatedToolOutput, 'PowerShell output is replaced');
  const receipt = hook.updatedToolOutput.stdout;
  assert.match(receipt, /Stream interleaving was not recorded/);
  assert.match(receipt, /minions-captures\/\S+\.stdout/);
  assert.ok(receipt.length < 2048, 'receipt stays compact');
  assert.ok(!receipt.includes('Ligne 300'), 'raw output is not echoed into the receipt');
  assert.equal(hook.updatedToolOutput.stderr, stderr, 'small Unicode stderr is preserved exactly');
  assert.equal(hook.updatedToolOutput.interrupted, false);
  assert.equal(hook.updatedToolOutput.isImage, false);
  assert.equal(hook.additionalContext, undefined);

  const saved = /minions-captures\/\S+\.stdout/.exec(receipt)[0];
  const recovered = await readFile(path.join(workspace, saved));
  assert.ok(recovered.equals(Buffer.from(stdout, 'utf8')), 'recovered stdout is byte-exact, including CRLF and multi-byte characters');
});

test('native persisted output is passed through untouched with no workspace capture', async t => {
  const workspace = await tempDir(t, 'minions-combined-ws-');
  const state = await tempDir(t, 'minions-combined-state-');
  const env = {MINIONS_CAPTURE_ROOT: workspace, FREE_SIDEKICK_REMINDER_STATE_DIR: state};

  // Claude keeps a 30,000-byte preview inline and the full result in its own file. The path is fictitious
  // and never created, so any attempt to read or copy it would fail rather than pass silently.
  const hostFile = path.join(tmpdir(), 'minions-fictitious-host-' + process.pid, 'tool-results', 'toolu_persisted.txt');
  const preview = ('preview line ' + 'p'.repeat(60) + '\n').repeat(Math.ceil(30000 / 74)).slice(0, 30000);
  const event = bashEvent('session-persisted', workspace, preview);
  event.tool_response = {...event.tool_response, persistedOutputPath: hostFile, persistedOutputSize: 276075};

  const {code, output, stderr} = await runHook(event, env);
  assert.equal(code, 0, stderr);
  const hook = specific(output);
  assert.equal(hook.updatedToolOutput, undefined, 'native persisted output is not replaced');
  assert.ok(!(await readdir(workspace)).includes('minions-captures'), 'no workspace capture folder is created');
  await assert.rejects(readFile(hostFile), {code: 'ENOENT'}, 'the host path is never created');
});

// `free-sidekick hooks claude <mode>` prints Claude Code settings JSON for one PostToolUse handler.
const CLI = path.join(here, 'bin', 'free-sidekick.mjs');
function runCli(args, env = {}) {
  const childEnv = {...process.env, ...env};
  delete childEnv.CLAUDE_PROJECT_DIR;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {env: childEnv, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({code, stdout, stderr}));
  });
}
// Claude Code treats the matcher as a regular expression over the tool name; check whole-name matches.
const matches = (matcher, tool) => new RegExp('^(?:' + matcher + ')$').test(tool);

async function generatedHook(mode) {
  const {code, stdout, stderr} = await runCli(['hooks', 'claude', mode]);
  assert.equal(code, 0, stderr);
  const settings = JSON.parse(stdout);
  const groups = settings?.hooks?.PostToolUse;
  assert.ok(Array.isArray(groups) && groups.length === 1, mode + ': exactly one PostToolUse group');
  assert.deepEqual(Object.keys(settings.hooks), ['PostToolUse'], mode + ': no other hook events');
  const [group] = groups;
  assert.equal(typeof group.matcher, 'string');
  assert.ok(Array.isArray(group.hooks) && group.hooks.length === 1, mode + ': exactly one handler');
  const [handler] = group.hooks;
  assert.equal(handler.type, 'command');
  assert.equal(handler.command, process.execPath, mode + ': runs the current Node executable');
  assert.ok(Array.isArray(handler.args) && handler.args.length >= 1);
  assert.ok(path.isAbsolute(handler.args[0]), mode + ': script path is absolute');
  await readFile(handler.args[0]); // the installed script exists
  return {matcher: group.matcher, handler};
}

const DELEGATE_TOOLS = ['mcp__free-sidekick__delegate', 'mcp__plugin_free-sidekick_free-sidekick__delegate'];

test('captures list recovers paired paths from a real capture without reading stream contents', async t => {
  const ws = await tempDir(t, 'minions recall ');
  const state = await tempDir(t, 'minions-recall-state-');
  const list = async (...extra) => {
    const result = await runCli(['captures', 'list', '--workspace', ws, ...extra]);
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(await list(), {captures: [], truncated: false});
  assert.deepEqual(await readdir(ws), []);
  const result = await runHook(bashEvent('recall', ws, bigOutput('private-marker'), 'stderr-marker'), {
    MINIONS_CAPTURE_ROOT: ws, FREE_SIDEKICK_REMINDER_STATE_DIR: state
  });
  assert.ok(specific(result.output).updatedToolOutput);
  const dir = path.join(ws, 'minions-captures');
  const paths = (await readdir(dir)).filter(name => /\.(stdout|stderr)$/.test(name)).sort();
  assert.equal(paths.length, 2);
  const id = paths[0].split('.')[0];
  const show = await runCli(['captures', 'show', id, '--workspace', ws]);
  assert.equal(show.code, 0, show.stderr);
  assert.deepEqual(JSON.parse(show.stdout), {id, streams:['stdout','stderr'].map((stream,index)=>({
    stream, path:'minions-captures/'+id+'.'+stream,
    bytes:Buffer.byteLength([bigOutput('private-marker'),'stderr-marker'][index])
  }))});
  for (const missing of ['2020-01-01T00-00-00-000Z-aabbcc001122','bad']) {
    const failed=await runCli(['captures','show',missing,'--workspace',ws]);
    assert.notEqual(failed.code,0);
    assert.equal(failed.stdout,'');
  }
  const older = '2020-01-01T00-00-00-000Z-aabbcc001122';
  await writeFile(path.join(dir, older + '.stdout'), 'older output');
  await writeFile(path.join(dir, 'unrelated.stdout'), 'unrelated');
  const latest = {id, files: paths.map(name => 'minions-captures/' + name)};
  assert.deepEqual(await list('--limit', '1'), {captures: [latest], truncated: true});
  const next = await list('--limit','1','--before',id);
  assert.deepEqual(next.captures.map(c=>c.id),[older]);
  assert.equal(next.truncated,false);
  assert.deepEqual(await list('--before',older),{captures:[],truncated:false});
  assert.deepEqual(await list(), {captures: [latest, {id: older, files: ['minions-captures/' + older + '.stdout']}], truncated: false});
  assert.notEqual((await runCli(['captures', 'list', '--workspace', ws, '--limit', '0'])).code, 0);
});

test('captures raw writes exact stream bytes and leaves stdout empty on errors', async t => {
  const ws = await tempDir(t, 'minions raw workspace ');
  const state = await tempDir(t, 'minions raw state ');
  const stdout = bigOutput('🌱').replaceAll('\n','\r\n') + 'final record';
  const stderr = 'é\r\n東\r\rfinal\n';
  const {output} = await runHook(bashEvent('raw', ws, stdout, stderr), {
    MINIONS_CAPTURE_ROOT: ws, FREE_SIDEKICK_REMINDER_STATE_DIR: state
  });
  assert.ok(specific(output).updatedToolOutput);
  const [file] = (await readdir(path.join(ws, 'minions-captures'))).filter(name => name.endsWith('.stdout'));
  const id = file.slice(0, -'.stdout'.length);
  const raw = (workspace, capture, stream) => spawnSync(process.execPath, [
    CLI, 'captures', 'raw', capture, stream, '--workspace', workspace
  ]);
  for (const [stream, expected] of [['stdout',stdout], ['stderr',stderr]]) {
    const result = raw(ws, id, stream);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.deepEqual(result.stdout, Buffer.from(expected));
  }
  const numbered = (n,...args) => spawnSync(process.execPath,[CLI,'captures','line',id,'stderr',n,'--workspace',ws,...args]);
  for (const [i,text] of ['é','東','','final'].entries()) {
    const result = numbered(String(i+1));
    assert.equal(result.status,0,result.stderr.toString());
    assert.deepEqual(JSON.parse(result.stdout),{line:i+1,text});
  }
  const records=['é','東','','final'].map((text,i)=>({line:i+1,text}));
  for (const [line,radius,expected] of [[1,1,records.slice(0,2)],[3,1,records.slice(1)],[4,3,records],[2,0,records.slice(1,2)]]) {
    const result=numbered(String(line),'--context',String(radius));
    assert.equal(result.status,0,result.stderr.toString());
    assert.deepEqual(JSON.parse(result.stdout),{line,rows:expected});
  }
  assert.notEqual(numbered('5','--context','3').status,0);
  assert.notEqual(numbered('1','--context','4').status,0);
  for (const n of ['5','0','1.2','9007199254740992']) {
    const result = numbered(n);
    assert.notEqual(result.status,0);
    assert.equal(result.stdout.length,0);
  }
  const empty = await tempDir(t, 'minions raw empty ');
  for (const [workspace, capture, stream] of [[empty,id,'stdout'],[ws,'../'+id,'stdout'],[ws,id,'other']]) {
    const result = raw(workspace, capture, stream);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.length > 0);
    assert.ok(!result.stderr.toString().includes(workspace));
  }
  assert.deepEqual(await readdir(empty), []);
  await symlink(path.join(ws, 'minions-captures'), path.join(empty, 'minions-captures'), process.platform==='win32'?'junction':'dir');
  const linked = raw(empty,id,'stdout');
  assert.notEqual(linked.status,0);
  assert.equal(linked.stdout.length,0);
});

test('hooks claude capture|remind|combined print one command handler with the right tools and arguments', async () => {
  const capture = await generatedHook('capture');
  assert.equal(path.basename(capture.handler.args[0]), 'capture-output.mjs');
  assert.deepEqual(capture.handler.args.slice(1), [], 'capture mode has no --remind');
  for (const tool of ['Bash', 'PowerShell']) assert.ok(matches(capture.matcher, tool), 'capture matches ' + tool);
  for (const tool of ['Read', ...DELEGATE_TOOLS]) assert.ok(!matches(capture.matcher, tool), 'capture must not match ' + tool);

  const remind = await generatedHook('remind');
  assert.equal(path.basename(remind.handler.args[0]), 'delegation-reminder.mjs');
  assert.ok(!remind.handler.args.includes('--remind'), 'remind mode runs the reminder directly');

  const combined = await generatedHook('combined');
  assert.equal(path.basename(combined.handler.args[0]), 'capture-output.mjs');
  assert.deepEqual(combined.handler.args.slice(1), ['--remind'], 'only combined mode passes --remind');

  for (const [mode, {matcher}] of [['remind', remind], ['combined', combined]]) {
    for (const tool of ['Bash', 'PowerShell', 'Read', ...DELEGATE_TOOLS]) assert.ok(matches(matcher, tool), mode + ' matches ' + tool);
    assert.ok(!matches(matcher, 'Write'), mode + ' must not match unrelated tools');
  }
});

test('hooks claude rejects an unknown mode without printing settings', async () => {
  const {code, stdout} = await runCli(['hooks', 'claude', 'everything']);
  assert.notEqual(code, 0);
  assert.ok(!stdout.includes('PostToolUse'), 'no settings JSON on an invalid mode');
});

test('the generated capture handler captures synthetic output in a workspace path with spaces', async t => {
  const workspace = await tempDir(t, 'minions ws with spaces ');
  const state = await tempDir(t, 'minions state with spaces ');
  const {handler} = await generatedHook('capture');

  const stdout = bigOutput('generated-handler');
  const event = bashEvent('session-generated', workspace, stdout, 'note: generated handler\n');
  const childEnv = {...process.env, MINIONS_CAPTURE_ROOT: workspace, FREE_SIDEKICK_REMINDER_STATE_DIR: state};
  delete childEnv.CLAUDE_PROJECT_DIR;
  const result = await new Promise((resolve, reject) => {
    const child = spawn(handler.command, handler.args, {env: childEnv, stdio: ['pipe', 'pipe', 'pipe']});
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({code, out, err}));
    child.stdin.end(JSON.stringify(event));
  });
  assert.equal(result.code, 0, result.err);
  const hook = specific(JSON.parse(result.out));
  assert.ok(hook.updatedToolOutput, 'generated handler replaces the output');
  assert.equal(hook.updatedToolOutput.stderr, 'note: generated handler\n');
  const saved = /minions-captures\/\S+\.stdout/.exec(hook.updatedToolOutput.stdout)[0];
  assert.equal(await readFile(path.join(workspace, saved), 'utf8'), stdout);
});

test('large stderr exposes a numbered earlier error and keeps the complete stream recoverable', async t => {
  const workspace = await tempDir(t, 'minions-stderr-excerpt-');
  const env = {MINIONS_CAPTURE_ROOT: workspace, FREE_SIDEKICK_REMINDER_STATE_DIR: workspace};
  const decisive = 'ERROR café database timeout after 35s';
  const noise = 'INFO cleanup completed without error\r\n';
  const stderr = noise.repeat(180) + 'ERROR ' + '東'.repeat(2000) + '\r\n' +
    decisive + '\r\nFATAL later symptom\r\n' + noise.repeat(400) + 'shutdown done\r\n';
  const event = bashEvent('buried-error', workspace, '', stderr);
  const {output} = await runHook(event, env);
  const visible = specific(output).updatedToolOutput.stderr;
  assert.match(visible, /\b182\b/);
  assert.ok(visible.includes(decisive));
  assert.ok(visible.endsWith('shutdown done\r\n'));
  assert.ok(visible.includes('--- earlier stderr line 183 ---\nFATAL later symptom\n'));
  assert.ok(!visible.includes('東'));
  assert.ok(Buffer.byteLength(visible) < 4096);
  const dir = path.join(workspace, 'minions-captures');
  const file = (await readdir(dir)).find(name => name.endsWith('.stderr'));
  assert.equal(await readFile(path.join(dir, file), 'utf8'), stderr);
});

test('a severity line already visible in the stderr tail appears only once', async t => {
  const workspace = await tempDir(t, 'minions-stderr-tail-');
  const stderr = 'INFO healthy\n'.repeat(1600) + 'FATAL final diagnostic\n';
  const {output} = await runHook(bashEvent('tail-error', workspace, '', stderr), {
    MINIONS_CAPTURE_ROOT: workspace, FREE_SIDEKICK_REMINDER_STATE_DIR: workspace
  });
  const visible = specific(output).updatedToolOutput.stderr;
  assert.equal(visible.split('FATAL final diagnostic').length, 2);
});

test('stderr tail keeps a full first line at the byte boundary', async () => {
  const {tail}=await import('./bin/capture-output.mjs');
  for (const separator of ['\n','\r\n','\r']) {
    const suffix='ERROR: caf\u00e9'+separator+'last';
    const stderr='previous'+separator+suffix;
    const limit=Buffer.byteLength(suffix);
    assert.equal(tail(stderr,limit),suffix);
    assert.equal(tail(stderr,limit-1),'last');
  }
});

test('large stderr keeps the first and last earlier diagnostics and leaves the tail intact', async () => {
  const {stderrExcerpt}=await import('./bin/capture-output.mjs');
  const tail='progress\n'.repeat(2500)+'ERROR cleanup failed\n';
  const result=stderrExcerpt('ERROR retrying\r\nERROR transient\rFATAL build failed\n'+tail,'build.stderr');
  assert.ok(result.includes('--- earlier stderr line 1 ---\nERROR retrying\n--- omitted matching stderr lines: 1 ---\n--- earlier stderr line 3 ---\nFATAL build failed\n'));
  assert.ok(!result.includes('ERROR transient'));
  const repeats=stderrExcerpt('ERROR start\n'+'ERROR repeated\n'.repeat(100)+'INFO no error\nFATAL stop\n'+tail,'build.stderr');
  assert.ok(repeats.includes('--- omitted matching stderr lines: 100 ---'));
  assert.ok(!stderrExcerpt('ERROR first\nFATAL second\n'+tail,'build.stderr').includes('omitted matching'));
  assert.equal(result.split('ERROR cleanup failed').length,2);
  assert.equal(stderrExcerpt('ERROR one\n'+tail,'build.stderr').split('--- earlier stderr line').length,2);
});

test('Blue Gene/L diagnostics use the severity field, including when the message mentions another level', async () => {
  const {firstSevereLine}=await import('./bin/capture-output.mjs');
  const header='- 1117838570 2005.06.03 R02 2005-06-03-15.42.50.675872 R02 RAS KERNEL ';
  const shortHeader=header.replace('675872 R02','675872');
  assert.deepEqual(firstSevereLine(shortHeader+'FATAL timed out\n'),{number:1,line:shortHeader+'FATAL timed out'});
  assert.equal(firstSevereLine(shortHeader+'INFO FATAL in previous job\n'),null);
  const log=header+'INFO ERROR in previous run\n'+header+'ERROR_WARNING still running\n';
  for(const level of ['ERROR','FATAL']) {
    const line=header+level+' synthetic failure';
    assert.deepEqual(firstSevereLine(log+line+'\n'),{number:3,line});
  }
});

test('a carriage-return progress stream keeps its earlier error and original record number', async t => {
  const workspace = await tempDir(t, 'minions-progress-');
  const stderr = 'start\r\nworking\rERROR cache digest mismatch\r' + 'working\r'.repeat(3000);
  const {output} = await runHook(bashEvent('progress', workspace, '', stderr), {
    MINIONS_CAPTURE_ROOT: workspace, FREE_SIDEKICK_REMINDER_STATE_DIR: workspace
  });
  const visible = specific(output).updatedToolOutput.stderr;
  assert.ok(visible.includes('--- earlier stderr line 3 ---\nERROR cache digest mismatch\n'));
  const dir = path.join(workspace, 'minions-captures');
  const file = (await readdir(dir)).find(name => name.endsWith('.stderr'));
  assert.equal(await readFile(path.join(dir, file), 'utf8'), stderr);
});

test('colored severity labels match the visible level while retaining the exact source line', async () => {
  const {firstSevereLine,stderrExcerpt}=await import('./bin/capture-output.mjs');
  const reset='\x1b[0m';
  const actual='[build] \x1b[38;2;255;0;0mERROR'+reset+': icon missing';
  const prefix='\x1b[33mINFO'+reset+' expected ERROR in sample\n' +
    '\x1b[31mERROR'+reset+' '+ 'x'.repeat(510)+'\n';
  const log=prefix+actual+'\n'+'done\n'.repeat(4000);
  assert.deepEqual(firstSevereLine(log),{number:3,line:actual});
  assert.ok(stderrExcerpt(log,'build.stderr').includes('--- earlier stderr line 3 ---\n'+actual+'\n'));
});

test('progress redraws expose the original diagnostic after a leading erase-line', async t => {
  const workspace=await tempDir(t,'minions-erase-line-');
  const error='\x1b[31m\x1b[2KERROR cache digest mismatch\x1b[0m';
  const stderr='working\rER\x1b[2KROR: joined fragments\rER\x1b[3DROR: moved cursor\r'+error+'\r'+'\x1b[2Kworking\r'.repeat(3000);
  const {output}=await runHook(bashEvent('erase',workspace,'',stderr),{
    MINIONS_CAPTURE_ROOT:workspace,FREE_SIDEKICK_REMINDER_STATE_DIR:workspace
  });
  const visible=specific(output).updatedToolOutput.stderr;
  assert.ok(visible.includes('--- earlier stderr line 4 ---\n'+error+'\n'));
  const dir=path.join(workspace,'minions-captures');
  const file=(await readdir(dir)).find(name=>name.endsWith('.stderr'));
  assert.equal(await readFile(path.join(dir,file),'utf8'),stderr);
});

test('leading redraw and title controls preserve the original diagnostic', async () => {
  const {firstSevereLine}=await import('./bin/capture-output.mjs');
  for(const prefix of ['\x1b[2K\x1b[G','\x1b[1G\x1b[0K','\x1b[1A\x1b[K','\x1b[?25l\x1b[2K','\x1b[2K\x1b[?25h','\x1b]0;build\x07','\x1b]2;build\x1b\\']) {
    const line=prefix+'ERROR: failed';
    assert.deepEqual(firstSevereLine(line+'\n'),{number:1,line});
    assert.equal(firstSevereLine('ER'+prefix+'ROR: joined\n'),null);
  }
  assert.equal(firstSevereLine('\x1b]0;unfinished ERROR: x\n'),null);
});

test('timestamp-delimited severity uses the level field in a Java service log', async () => {
  const {firstSevereLine}=await import('./bin/capture-output.mjs');
  const prefix='2026-12-03 19:13:24,282 - ';
  const error=prefix+'ERROR [job] - failed';
  const lines=[prefix+'INFO [job] - got ERROR in sample',prefix+'WARN [job] - FATAL: retrying',error];
  assert.deepEqual(firstSevereLine(lines.join('\n')+'\n'),{number:3,line:error});
});

test('npm stderr keeps the first error with a message outside the progress tail', async () => {
  const {stderrExcerpt}=await import('./bin/capture-output.mjs');
  for (const level of ['error','ERR!']) {
    const message='npm '+level+' Missing script: "missing-task"';
    const stream=['npm warn example mentions npm error','npm '+level,message,'working\r'.repeat(3000)].join('\n');
    assert.ok(stderrExcerpt(stream,'stderr.log').includes('--- earlier stderr line 3 ---\n'+message+'\n'));
  }
});

test('earlier stderr diagnostics respect the UTF-8 byte limit with CRLF', async () => {
  const {firstSevereLine} = await import('./bin/capture-output.mjs');
  const limit = 'ERROR ' + 'é'.repeat(253);
  const log = ['Error handling is fine', limit + '!', limit, ''].join('\r\n');
  assert.equal(Buffer.byteLength(limit), 512);
  assert.deepEqual(firstSevereLine(log), {number: 3, line: limit});
});

// Once-per-session usage notice: counts completed worker turns and capture bytes this session actually saw.
function mcpEvent(session, cwd, tool, receipt) {
  sequence += 1;
  return {session_id: session, cwd, hook_event_name: 'PostToolUse', tool_name: 'mcp__free-sidekick__' + tool,
    tool_use_id: 'toolu_usage_' + sequence, tool_input: {},
    tool_response: [{type: 'text', text: JSON.stringify(receipt)}]};
}

test('the usage notice appears once per session after three completed delegations, with measured figures only', async t => {
  const workspace = await tempDir(t, 'minions-usage-ws-');
  const state = await tempDir(t, 'minions-usage-state-');
  const env = {MINIONS_CAPTURE_ROOT: workspace, FREE_SIDEKICK_REMINDER_STATE_DIR: state};
  const notices = [];
  const run = async event => {
    const {code, output, stderr} = await runHook(event, env);
    assert.equal(code, 0, stderr);
    const context = specific(output).additionalContext ?? '';
    if (/free-sidekick usage:/.test(context)) notices.push(context);
    return specific(output);
  };
  const done = (delegationId, turn = 1) => ({delegationId, turn, status: 'completed', answer: 'ok'});

  // Raw stdout can quote an old receipt. Only the hook's own replacement counts.
  await run(bashEvent('usage-a', workspace, '[minions capture] 9000000 bytes of stdout and 0 bytes of stderr in local capture.'));
  // One captured command: the receipt replaces most of the output.
  const captured = await run(bashEvent('usage-a', workspace, bigOutput('usage')));
  assert.ok(captured.updatedToolOutput, 'the output was captured');

  await run(mcpEvent('usage-a', workspace, 'delegate', done('d1')));
  await run(mcpEvent('usage-a', workspace, 'spawn', {delegationId: 'd2', turn: 1, status: 'running'}));
  await run(mcpEvent('usage-a', workspace, 'delegate', {delegationId: 'd3', turn: 1, status: 'unavailable'}));
  // A replayed receipt for the same turn is not counted twice.
  await run(mcpEvent('usage-a', workspace, 'delegate', done('d1')));
  await run(mcpEvent('usage-a', workspace, 'wait_many', {workers: [done('d2'), {delegationId: 'd4', status: 'running'}]}));
  assert.equal(notices.length, 0, 'two completed turns so far');

  // A different session never sees this session's count.
  await run(mcpEvent('usage-b', workspace, 'delegate', done('d9')));
  await run(mcpEvent('usage-a', workspace, 'follow_up', done('d1', 2)));
  assert.equal(notices.length, 1, 'the third completed turn in session usage-a triggers the notice');
  assert.match(notices[0], /completed 3 delegations in this session/);
  assert.match(notices[0], /capture receipts kept \d+ KiB of command output out of this context/);
  assert.match(notices[0], /\/sidekick-usage/);
  assert.match(notices[0], /estimate, not measured savings/);
  assert.doesNotMatch(notices[0], /saved \$|\d+%/, 'no money or percentage claim');

  // Never again in the same session.
  await run(mcpEvent('usage-a', workspace, 'delegate', done('d5')));
  await run(mcpEvent('usage-a', workspace, 'delegate', done('d6')));
  assert.equal(notices.length, 1);
});

test('usage notice helpers read only finished turns and receipt sizes', async () => {
  const {completedTurns, captureBytesRemoved, savingsStep, SAVINGS_NOTICE_AFTER} = await import('./bin/delegation-reminder.mjs');
  const text = value => [{type: 'text', text: JSON.stringify(value)}];
  assert.equal(completedTurns(text({delegationId: 'a', status: 'completed'})).length, 1);
  assert.deepEqual(completedTurns(text({delegationId: 'a', turn: 1, status: 'completed'})), completedTurns(text({delegationId: 'a', status: 'completed'})),
    'a missing turn means turn 1');
  assert.equal(completedTurns(text({workers: [{delegationId: 'a', status: 'completed'}, {delegationId: 'b', status: 'failed'}]})).length, 1);
  for (const bad of ['not json', text({status: 'completed'}), text({delegationId: 'a', status: 'running'}), null, {content: 'x'}])
    assert.deepEqual(completedTurns(bad), []);

  const receipt = '[minions capture] 50000 bytes of stdout and 1000 bytes of stderr in local capture.\nstdout: minions-captures/x.stdout';
  assert.equal(captureBytesRemoved({stdout: receipt, stderr: 'tail'}), 51000 - Buffer.byteLength(receipt) - 4);
  assert.equal(captureBytesRemoved({stdout: 'plain output'}), 0);
  assert.equal(captureBytesRemoved({stdout: '[minions capture] 10 bytes of stdout and 0 bytes of stderr in local capture.'}), 0,
    'never negative');

  let state = {completed: 0, completedSeen: [], captureBytesRemoved: 0, noticed: false};
  for (let i = 1; i < SAVINGS_NOTICE_AFTER; i++) {
    const step = savingsStep(state, {completedKeys: ['k' + i]});
    assert.equal(step.notice, false);
    state = step.state;
  }
  const third = savingsStep(state, {completedKeys: ['k1', 'k' + SAVINGS_NOTICE_AFTER], removed: 2048});
  assert.deepEqual([third.notice, third.completed, third.removed], [true, SAVINGS_NOTICE_AFTER, 2048]);
  assert.equal(savingsStep(third.state, {completedKeys: ['k99']}).notice, false, 'once per session');
});

test('usage summary contract: measured figures from history and capture metadata, estimates labelled and gated', async t => {
  const {usageSummary, formatUsage} = await import('./usage.mjs');
  const {captureBytesRemoved} = await import('./bin/delegation-reminder.mjs');
  const workspace = await tempDir(t, 'minions-usage-contract-ws-');
  const state = await tempDir(t, 'minions-usage-contract-state-');
  // A real capture through the combined hook writes the capture's size record for session S.
  const {output} = await runHook(bashEvent('S', workspace, bigOutput('contract')), {MINIONS_CAPTURE_ROOT: workspace, FREE_SIDEKICK_REMINDER_STATE_DIR: state});
  const visible = specific(output).updatedToolOutput;
  assert.ok(visible, 'captured');

  // Anchor the report to its capture. Parent and hook process clocks can differ by milliseconds.
  const {captureUsage} = await import('./bin/capture-output.mjs');
  const captures = await captureUsage(workspace);
  assert.equal(captures.length, 1);
  const now = Date.parse(captures[0].time), at = ago => new Date(now - ago).toISOString();
  const rec = (sessionId, ago, delegationId, extra) => ({time: at(ago), sessionId, route: 'r', delegationId, turn: 1, ...extra});
  const memory = path.join(workspace, 'observations.ndjson');
  const history = [
    rec('S', 60000, 'A', {kind: 'route_start', platform: 'opencode', model: 'oc/m'}),
    rec('S', 50000, 'A', {platform: 'opencode', model: 'oc/m', inputTokens: 100, outputTokens: 10, usageComplete: true, openCodeReportedCost: 0}),
    rec('S', 40000, 'B', {platform: 'groq', model: 'g/m', error: 'HTTP 429', reason: 'rate_limited', httpAttempts: 1, requests: 0, inputTokens: 0, outputTokens: 0, usageComplete: true}),
    rec('S', 39000, 'B', {platform: 'openrouter', model: 'or/free', openRouterReportedCostCredits: 0, openRouterResponsesWithCost: 1, inputTokens: 200, outputTokens: 20, usageComplete: true}),
    rec('S', 30000, 'C', {kind: 'turn_failed'}),
    rec('other', 20000, 'D', {kind: 'route_cancelled', platform: 'opencode', model: 'oc/m'}),
    rec('other', 10000, 'E', {kind: 'route_start', platform: 'groq', model: 'g/m'}),
    rec('S', 5000, 'A', {kind: 'answer_review', verdict: 'accepted'}),
    rec('old-session', 10 * 86400000, 'OLD', {platform: 'nvidia', model: 'n/m', inputTokens: 999, outputTokens: 9, usageComplete: true})
  ];
  await writeFile(memory, history.map(r => JSON.stringify(r)).join('\n') + '\n');

  const previous = process.env.MINIONS_PARENT_INPUT_USD_PER_MILLION;
  t.after(() => { if (previous === undefined) delete process.env.MINIONS_PARENT_INPUT_USD_PER_MILLION; else process.env.MINIONS_PARENT_INPUT_USD_PER_MILLION = previous; });
  delete process.env.MINIONS_PARENT_INPUT_USD_PER_MILLION;

  const report = await usageSummary({workspace, memory, sessionId: 'S', since: '7d', now});
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.defaultPeriod, '7d');
  assert.deepEqual(Object.keys(report.periods).sort(), ['30d', '7d', 'all', 'session', 'today']);
  for (const period of Object.values(report.periods)) {
    assert.deepEqual(Object.keys(period.measured).sort(), ['attempts', 'attemptsWithInputTokens', 'attemptsWithOutputTokens', 'attemptsWithIncompleteUsage', 'cancelled', 'captureBytesRemoved',
      'captureOriginalBytes', 'captureReplacementBytes', 'captures', 'completed', 'completedWithUnsuccessfulAttempts', 'completedAfterOtherProviderFailed', 'answerReviews', 'crossProviderRecoveryReviews', 'delegations', 'failed', 'failedTurnsWithoutKnownReason', 'inferenceHttpAttempts', 'models',
      'openRouterReportedCostCredits', 'openRouterResponsesWithCost', 'openCodeReportedCostUsd', 'openCodeAttemptsWithoutCost', 'reviewedFollowUps', 'reviewedFollowUpsWithBothCompletions', 'unknownOutcome', 'turnsWithUnsuccessfulAttempts', 'unsuccessfulAttempts', 'unsuccessfulAttemptsByTurnOutcome', 'unsuccessfulReasons', 'workerInputTokens', 'workerOutputTokens'].sort());
    assert.deepEqual(Object.keys(period.estimated).sort(), ['parentInputCostEquivalentUsd', 'parentInputTokensEquivalent']);
  }

  const week = report.periods['7d'].measured;
  // One delegation turn counts once across retries; reviews are not turns; the 10-day-old run is outside 7d.
  assert.deepEqual([week.delegations, week.completed, week.failed, week.cancelled, week.unknownOutcome], [5, 2, 1, 1, 1]);
  assert.deepEqual([week.workerInputTokens, week.workerOutputTokens], [300, 30]);
  assert.deepEqual(week.unsuccessfulAttempts,{attempts:2,workerInputTokens:0,workerOutputTokens:0,attemptsWithInputTokens:0,attemptsWithOutputTokens:0,attemptsWithIncompleteUsage:2});
  assert.deepEqual(week.unsuccessfulAttemptsByTurnOutcome,{completed:1,failed:0,cancelled:1,unknownOutcome:0});
  assert.equal(week.completedWithUnsuccessfulAttempts, 1);
  assert.equal(week.openRouterReportedCostCredits, 0);
  assert.equal(week.openRouterResponsesWithCost, 1);
  assert.equal(week.openCodeReportedCostUsd, 0);
  assert.equal(week.openCodeAttemptsWithoutCost, 1);
  assert.equal(week.attemptsWithIncompleteUsage, 2, 'cancelled and legacy unreported HTTP attempts');
  assert.equal(week.models.find(row => row.provider === 'groq').attemptsWithIncompleteUsage, 1);
  assert.equal(report.periods.all.measured.workerInputTokens, 1299);

  // Capture figures come from the size record, and agree with what the receipt itself shows.
  assert.equal(week.captures, 1);
  assert.equal(week.captureBytesRemoved, week.captureOriginalBytes - week.captureReplacementBytes);
  assert.equal(week.captureBytesRemoved, captureBytesRemoved(visible));
  assert.ok(week.captureBytesRemoved > 40000);
  assert.equal(report.periods['7d'].estimated.parentInputTokensEquivalent, Math.round(week.captureBytesRemoved / 4));
  assert.equal(report.periods['7d'].estimated.parentInputCostEquivalentUsd, null, 'no price, no money figure');

  // Session S: only its own turns and capture.
  const session = report.periods.session.measured;
  assert.deepEqual([session.delegations, session.completed, session.failed, session.cancelled, session.unknownOutcome], [3, 2, 1, 0, 0]);
  assert.equal(session.captures, 1);
  // Without attribution the session period is null, never an empty-looking zero.
  assert.equal((await usageSummary({workspace, memory, sessionId: null, now})).periods.session, null);

  // A user-supplied parent price adds the labelled money estimate.
  process.env.MINIONS_PARENT_INPUT_USD_PER_MILLION = '3';
  const priced = await usageSummary({workspace, memory, sessionId: 'S', now});
  assert.equal(priced.periods['7d'].estimated.parentInputCostEquivalentUsd, Math.round(week.captureBytesRemoved / 4) * 3 / 1e6);
  const otherWorkspace=await tempDir(t,'minions-usage-other-project-');
  const otherReport=await usageSummary({workspace:otherWorkspace,memory,sessionId:'S',now});
  const otherWeek=otherReport.periods['7d'].measured;
  assert.deepEqual(otherWeek.models,week.models);
  assert.equal(otherWeek.delegations,week.delegations);
  assert.ok(week.captureBytesRemoved>0);
  assert.equal(otherWeek.captureBytesRemoved,0);
  assert.equal(otherWeek.captures,0);
  assert.deepEqual(otherReport.periods['7d'].estimated,
    {parentInputTokensEquivalent:null, parentInputCostEquivalentUsd:null});
  const otherText = formatUsage(otherReport);
  assert.match(otherText, /Estimated parent input equivalent: no measured captures in this workspace for this period/);
  assert.doesNotMatch(otherText, /Estimated input cost equivalent/);
  const text = formatUsage(priced);
  assert.match(text,/delegation turns in configured worker history/);
  assert.match(text,/measured captures in this workspace/);
  assert.ok(text.includes('OpenCode reported cost subtotal (USD): 0 (1 of 2 OpenCode attempts reported cost, 4 worker attempts overall)'));
  assert.match(text, /Completed turns with an unsuccessful attempt in this period: 1 of 2/);
  assert.match(text, /unsuccessful attempts reported unknown input \/ unknown output/);
  assert.ok(text.includes(`Estimated parent input equivalent: ${Math.round(week.captureBytesRemoved / 4)} tokens (capture bytes removed / 4 bytes per token)`));
  assert.match(text, /Net token savings require a comparison run of the same task/);
  assert.ok(text.includes(`Estimated input cost equivalent: USD ${priced.periods['7d'].estimated.parentInputCostEquivalentUsd} (capture estimate at your configured parent input price)`));
  assert.doesNotMatch(text, /\bsaved\b|\d+%/i, 'the panel never claims measured savings or a percentage');
});

test('usage pairs only consecutive reviewed turns from one delegation in the selected period', async t => {
  const {usageSummary,formatUsage} = await import('./usage.mjs');
  const workspace = await tempDir(t,'minions-reviewed-follow-ups-');
  const memory = path.join(workspace,'history.ndjson');
  const now = Date.now(), today = new Date(now).toISOString(), older = new Date(now-9*86400000).toISOString();
  const review = (delegationId,turn,verdict,time=today) => ({kind:'answer_review',delegationId,turn,verdict,time});
  const events = [review('a',1,'incorrect'),review('a',2,'incorrect'),review('a',2,'accepted'),
    review('b',1,'incorrect'),review('b',2,'incorrect'),review('b',4,'accepted'),
    review('c',1,'incorrect',older),review('c',2,'accepted'),review('d',2,'accepted')];
  await writeFile(memory,events.map(e=>JSON.stringify(e)).join('\n'));
  const report = await usageSummary({workspace,memory,now});
  assert.deepEqual(report.periods['7d'].measured.reviewedFollowUps,{acceptedAfterIncorrect:1,incorrectAfterIncorrect:1});
  assert.deepEqual(report.periods.all.measured.reviewedFollowUps,{acceptedAfterIncorrect:2,incorrectAfterIncorrect:1});
  assert.equal(report.periods.all.measured.attempts,0);
  assert.deepEqual(report.periods.all.measured.reviewedFollowUpsWithBothCompletions,
    {acceptedAfterIncorrect:0,incorrectAfterIncorrect:0});
  const attempts = [
    ['a',1,today,1], ['a',2,today,0], ['b',1,today,1], ['b',2,today,1],
    ['c',1,older,1], ['c',2,today,1]
  ].map(([delegationId,turn,time,requests])=>({delegationId,turn,time,requests,platform:'test',model:'fixture'}));
  await writeFile(memory,[...events,...attempts].map(e=>JSON.stringify(e)).join('\n'));
  const backed = await usageSummary({workspace,memory,now});
  assert.deepEqual(backed.periods['7d'].measured.reviewedFollowUpsWithBothCompletions,
    {acceptedAfterIncorrect:0,incorrectAfterIncorrect:1});
  assert.deepEqual(backed.periods.all.measured.reviewedFollowUpsWithBothCompletions,
    {acceptedAfterIncorrect:1,incorrectAfterIncorrect:1});
  assert.match(formatUsage(backed),/Both turns recorded as completed in period: 0 accepted, 1 incorrect/);
  assert.match(formatUsage(report),/after an incorrect answer: 1 accepted, 1 incorrect/);
});

test('usage shows unsuccessful route tokens within a completed turn', async t => {
  const {usageSummary, formatUsage} = await import('./usage.mjs');
  const workspace = await tempDir(t, 'minions-retry-usage-');
  const memory = path.join(workspace, 'history.ndjson');
  const fixture = JSON.parse(await readFile(new URL('./bench/receipts/surefire-retries.json',import.meta.url),'utf8'));
  const now = Date.now();
  const events = fixture.attempts.map(a=>({...a,time:new Date(now).toISOString(),delegationId:'ci'}));
  await writeFile(memory, events.map(e=>JSON.stringify(e)).join('\n'));
  const report = await usageSummary({workspace,memory,now});
  const totals = report.periods['7d'].measured;
  assert.deepEqual([totals.completed,totals.failed,totals.attempts],[1,0,7]);
  assert.deepEqual([totals.workerInputTokens,totals.workerOutputTokens],[74295,3593]);
  assert.equal(totals.turnsWithUnsuccessfulAttempts,new Set(events.filter(e=>e.error || e.reason || e.kind==='route_cancelled').map(e=>e.turn ?? 1)).size);
  assert.deepEqual(totals.unsuccessfulAttempts,{attempts:6,workerInputTokens:26822,workerOutputTokens:2129,attemptsWithInputTokens:6,attemptsWithOutputTokens:6,attemptsWithIncompleteUsage:6});
  assert.equal(totals.unsuccessfulAttemptsByTurnOutcome.completed,6);
  assert.match(formatUsage(report),/6 on completed turns/);
  const groq = totals.models.find(row => row.provider === 'groq').unsuccessfulAttempts;
  assert.deepEqual([groq.attempts, groq.workerInputTokens, groq.workerOutputTokens], [1, 1069, 147]);
  assert.equal(totals.models.find(row => row.provider === 'nvidia').unsuccessfulAttempts.attempts, 0);
  assert.match(formatUsage(report),/unsuccessful attempts reported 26822 input \/ 2129 output/);
});

test('usage panel distinguishes a reported zero from a missing count', async t => {
  const {usageSummary, formatUsage} = await import('./usage.mjs');
  const workspace = await tempDir(t, 'minions-usage-zero-');
  const memory = path.join(workspace, 'history.ndjson');
  const event = {time:new Date().toISOString(), delegationId:'example', platform:'p', model:'m',
    inputTokens:0, inputTokensReported:true, outputTokens:0, outputTokensReported:false, requests:1};
  await writeFile(memory, JSON.stringify(event));
  const report = await usageSummary({workspace,memory});
  assert.match(formatUsage(report), /OpenCode reported cost: no OpenCode attempts in this period/);
  assert.match(formatUsage(report), /0 input \/ unknown output/);
  assert.match(formatUsage(report), /0 in \/ unknown out/);
  const m = report.periods['7d'].measured;
  assert.deepEqual([m.attemptsWithInputTokens,m.attemptsWithOutputTokens],[1,0]);
});

test('usage counts cross-provider recovery once, within the same turn and period',async t=>{
  const {usageSummary,formatUsage}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-recovered-turns-');
  const memory=path.join(workspace,'history.ndjson');
  const time=new Date().toISOString();
  const failed={error:'failed'};
  const rows=[
    ['a',1,'first',failed],['a',1,'second',failed],['a',1,'third',{}],
    ['b',1,'first',failed],['b',1,'first',{}],
    ['c',1,'first',failed],['c',2,'second',{}],
    ['d',1,null,failed],['d',1,'third',{}],
    ['e',1,'first',{...failed,time:new Date(Date.now()-10*86400000).toISOString()}],['e',1,'second',{}],
    ['f',1,'first',{}],['f',1,'second',failed]
  ];
  await writeFile(memory,rows.map(([delegationId,turn,platform,extra])=>
    JSON.stringify({time,delegationId,turn,platform,...extra})).join('\n'));
  const review=(delegationId,turn,verdict)=>JSON.stringify({kind:'answer_review',time,delegationId,turn,verdict});
  await writeFile(memory,'\n'+[review('a',1,'incorrect'),review('a',1,'accepted'),review('a',2,'incorrect')].join('\n'),{flag:'a'});
  const report=await usageSummary({workspace,memory});
  const models=report.periods['7d'].measured.models;
  assert.deepEqual(report.periods['7d'].measured.answerReviews,{accepted:1,incorrect:0,withoutReviewInPeriod:5});
  assert.match(formatUsage(report),/1\/6 completed turns reviewed · 1 accepted · 0 incorrect · 5 unreviewed/);
  assert.deepEqual(models.find(row=>row.provider==='third').answerReviews,{accepted:1,incorrect:0,withoutReviewInPeriod:1});
  assert.deepEqual(models.find(row=>row.provider==='first').answerReviews,{accepted:0,incorrect:0,withoutReviewInPeriod:2});
  assert.match(formatUsage(report),/third\/unknown .*served answers: 1 accepted, 0 incorrect, 1 unreviewed in period/);
  assert.deepEqual(report.periods['7d'].measured.crossProviderRecoveryReviews,{accepted:1,incorrect:0,withoutReviewInPeriod:0});
  assert.deepEqual(report.periods.all.measured.crossProviderRecoveryReviews,{accepted:1,incorrect:0,withoutReviewInPeriod:1});
  assert.equal(report.periods['7d'].measured.completedAfterOtherProviderFailed,1);
  assert.equal(report.periods.all.measured.completedAfterOtherProviderFailed,2);
  assert.deepEqual(models.find(row=>row.provider==='third').crossProviderRecoveryReviews,{accepted:1,incorrect:0,withoutReviewInPeriod:0});
  assert.equal(models.find(row=>row.provider==='third').completedAfterOtherProviderFailed,1);
  assert.equal(models.find(row=>row.provider==='first').completedAfterOtherProviderFailed,undefined);
  assert.match(formatUsage(report),/third\/unknown .*served after another provider failed: 1/);
  const total=report.periods.all.measured.models.reduce((n,m)=>n+(m.completedAfterOtherProviderFailed ?? 0),0);
  assert.equal(total,2);
  assert.match(formatUsage(report),/different provider after a recorded failure: 1/);
});

test('usage attributes legacy attempts by profile and ignores zero-request attempts as serving evidence',async t=>{
  const {usageSummary}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-serving-provider-');
  const memory=path.join(workspace,'history.ndjson');
  const base={time:new Date().toISOString(),model:'gpt-oss-120b',turn:1};
  const rows=[
    {delegationId:'legacy',route:'sidekick-ovh-gptoss',requests:1},
    {delegationId:'legacy',kind:'answer_review',verdict:'accepted'},
    {delegationId:'failover',platform:'cerebras',error:'429',requests:0},
    {delegationId:'failover',route:'sidekick-ovh-gptoss',requests:1},
    {delegationId:'failover',platform:'cerebras',requests:0,httpAttempts:1},
    {delegationId:'failover',kind:'answer_review',verdict:'accepted'},
    {delegationId:'failover',kind:'answer_review',verdict:'incorrect'},
    {delegationId:'zero',platform:'cerebras',requests:0,httpAttempts:1},
    {delegationId:'no-profile',requests:1},
  ];
  await writeFile(memory,rows.map(row=>JSON.stringify({...base,...row})).join('\n'));
  const {measured}= (await usageSummary({workspace,memory})).periods.all;
  const provider=id=>measured.models.find(row=>row.provider===id);
  assert.deepEqual(provider('ovh').answerReviews,{accepted:1,incorrect:1,withoutReviewInPeriod:0});
  assert.deepEqual(provider('ovh').crossProviderRecoveryReviews,{accepted:0,incorrect:1,withoutReviewInPeriod:0});
  assert.equal(provider('cerebras').crossProviderRecoveryReviews,undefined);
  assert.equal(provider('cerebras').attempts,3);
  assert.deepEqual(provider('cerebras').answerReviews,{accepted:0,incorrect:0,withoutReviewInPeriod:0});
  assert.equal(provider('unknown').answerReviews.withoutReviewInPeriod,1);
  assert.equal(measured.unknownOutcome,1);
  assert.equal(measured.crossProviderRecoveryReviews.incorrect,1);
});

test('malformed request counters leave token coverage incomplete and preserve reported usage',async t=>{
  const {usageSummary}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-invalid-counters-');
  const memory=path.join(workspace,'history.ndjson');
  const base={time:new Date().toISOString(),inputTokens:0,outputTokens:0,usageComplete:true};
  const rows=[{requests:'2'}, {requests:1,httpAttempts:true,inputTokens:14,outputTokensReported:true},
    {requests:null,inputTokensReported:true,outputTokens:3}, {}];
  await writeFile(memory,rows.map((row,i)=>JSON.stringify({...base,delegationId:String(i),...row})).join('\n'));
  const {measured}= (await usageSummary({workspace,memory})).periods.all;
  assert.equal(measured.attemptsWithIncompleteUsage,3);
  assert.deepEqual([measured.workerInputTokens,measured.attemptsWithInputTokens],[14,3]);
  assert.deepEqual([measured.workerOutputTokens,measured.attemptsWithOutputTokens],[3,3]);
});

test('older cancellations with ambiguous zeros do not inflate token reporting coverage',async t=>{
  const {usageSummary}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-cancel-coverage-');
  const memory=path.join(workspace,'history.ndjson');
  const base={time:new Date().toISOString(),kind:'route_cancelled',platform:'sample',model:'m',
    inputTokens:0,outputTokens:0};
  const rows=[{}, {inputTokens:9}, {inputTokensReported:true,outputTokensReported:false}];
  await writeFile(memory,rows.map((row,i)=>JSON.stringify({...base,delegationId:String(i),...row})).join('\n'));
  const m=(await usageSummary({workspace,memory})).periods['7d'].measured;
  assert.deepEqual([m.cancelled,m.workerInputTokens,m.attemptsWithInputTokens,m.attemptsWithOutputTokens],[3,9,2,0]);
});

test('usage separates OpenCode cache measurements from ordinary input and older attempts',async t=>{
  const {usageSummary,formatUsage}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-cache-usage-');
  const memory=path.join(workspace,'history.ndjson');
  const base={time:new Date().toISOString(),platform:'opencode',model:'sample',inputTokens:10};
  const rows=[{}, {openCodeCache:{read:{tokens:8,reportedSteps:2},write:{tokens:0,reportedSteps:1}}},
    {error:'failed',openCodeCache:{read:{tokens:3,reportedSteps:1}}},
    {platform:'other',openCodeCache:{read:{tokens:999,reportedSteps:1}}}];
  await writeFile(memory,rows.map((row,i)=>JSON.stringify({...base,delegationId:String(i),...row})).join('\n'));
  const report=await usageSummary({workspace,memory});
  const measured=report.periods['7d'].measured;
  assert.equal(measured.workerInputTokens,40);
  assert.deepEqual(measured.openCodeCache,{read:{tokens:11,reportedSteps:3,reportingAttempts:2},
    write:{tokens:0,reportedSteps:1,reportingAttempts:1}});
  assert.match(formatUsage(report),/read 11 .*2\/3 attempts.*write 0 .*1\/3 attempts/);
});

test('usage counts final stop reasons once per failed turn with a recorded route attempt',async t=>{
  const {usageSummary,formatUsage}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-turn-stops-');
  const memory=path.join(workspace,'history.ndjson');
  const failure={kind:'turn_failed',reasonCode:'routes_exhausted',attemptCount:2};
  const rows=[{turn:1,...failure},{turn:1,...failure},{turn:2,...failure,reasonCode:'route_attempt_limit'},
    {turn:3,...failure},{turn:3,requests:1},{turn:4,...failure,reasonCode:'private-marker'},
    {turn:5,...failure,reasonCode:'route_disabled',attemptCount:0}];
  await writeFile(memory,rows.map(row=>JSON.stringify({time:new Date().toISOString(),delegationId:'sample',...row})).join('\n'));
  const report=await usageSummary({workspace,memory});
  const m=report.periods.all.measured;
  assert.deepEqual(m.attemptedTurnFailureReasons,{routes_exhausted:1,route_attempt_limit:1});
  assert.equal(m.disabledRouteTurns,1);
  assert.equal(m.failed,4);
  assert.equal(m.failedTurnsWithoutKnownReason,1);
  const text=formatUsage(report);
  assert.match(text,/Recorded stop reasons after route attempts: route_attempt_limit 1, routes_exhausted 1/);
  assert.doesNotMatch(text,/private-marker/);
});

test('usage separates recorded inference HTTP requests, zero requests and unknown counts',async t=>{
  const {usageSummary,formatUsage}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-http-coverage-');
  const memory=path.join(workspace,'history.ndjson');
  const time=new Date().toISOString();
  const rows=[
    {platform:'a',httpAttempts:2,requests:1,reason:'rate_limited'},
    {platform:'a',httpAttempts:0,requests:0,reason:'worker_error'},
    {platform:'b',requests:3}, {platform:'b',httpAttempts:null}, {platform:'b',httpAttempts:'2'}
  ];
  await writeFile(memory,rows.map((r,i)=>JSON.stringify({time,delegationId:String(i),model:'fixture',...r})).join('\n'));
  const report=await usageSummary({workspace,memory,since:'all',selectedOnly:true});
  const measured=report.periods.all.measured;
  assert.deepEqual(measured.inferenceHttpAttempts,{reportedTotal:2,reportingAttempts:2,attemptsWithZero:1});
  assert.deepEqual(measured.models.find(r=>r.provider==='a').inferenceHttpAttempts,measured.inferenceHttpAttempts);
  assert.deepEqual(measured.models.find(r=>r.provider==='b').inferenceHttpAttempts,
    {reportedTotal:null,reportingAttempts:0,attemptsWithZero:0});
  assert.match(formatUsage(report),/2 across 2\/5 worker attempts with counters \(1 recorded zero\)/);
});

test('provider usage attributes only sanitized unsuccessful reasons to each model',async t=>{
  const {usageSummary,providerModelUsage,readProviderModelUsage}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-provider-reasons-');
  const memory=path.join(workspace,'history.ndjson');
  const time=new Date().toISOString();
  const events=[
    {platform:'a',model:'shared',reason:'rate_limited'},
    {platform:'a',model:'shared',reason:'rate_limited'},
    {platform:'b',model:'shared',reason:'private-marker',error:'private-marker'},
    {platform:'a',model:'other',kind:'route_cancelled'},
    {platform:'a',model:'served',requests:1}
  ];
  await writeFile(memory,events.map((event,i)=>JSON.stringify({time,delegationId:String(i),...event})).join('\n'));
  const report=await usageSummary({workspace,memory,since:'all',selectedOnly:true});
  const reasons=provider=>Object.fromEntries(providerModelUsage(report,provider).models
    .map(row=>[row.model,row.unsuccessfulReasons]));
  assert.deepEqual(reasons('a'),{shared:{rate_limited:2},other:{route_cancelled:1},served:{}});
  assert.deepEqual(reasons('b'),{shared:{unclassified:1}});
  for(const provider of ['a','b','unknown']) {
    assert.deepEqual(await readProviderModelUsage(provider,{workspace,memory,since:'all'}),providerModelUsage(report,provider));
  }
  assert.doesNotMatch(JSON.stringify(report),/private-marker/);
});

test('usage locates Groq tool rejections only when a valid round was recorded',async t=>{
  const {usageSummary,formatUsage}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-tool-failure-rounds-');
  const memory=path.join(workspace,'history.ndjson');
  const rows=[1,2,8,undefined,0,'2'].map((failedRound,i)=>({time:new Date().toISOString(),
    delegationId:'turn-'+i,platform:'groq',model:'sample',reason:'request_rejected',providerCode:'tool_use_failed',failedRound}));
  rows.push({...rows[0],platform:'other'});
  await writeFile(memory,rows.map(row=>JSON.stringify(row)).join('\n'));
  const report=await usageSummary({workspace,memory});
  const m=report.periods.all.measured;
  assert.deepEqual(m.toolUseFailureRounds,{first:1,later:2,unknown:3});
  assert.deepEqual(m.models.find(row=>row.provider==='groq').toolUseFailureRounds,m.toolUseFailureRounds);
  assert.equal(m.models.find(row=>row.provider==='other').toolUseFailureRounds,undefined);
  assert.match(formatUsage(report),/Groq tool-call rejections by model round: 1 first, 2 later, 3 unknown/);
});

test('usage distinguishes a generic fetch failure without inferring a timeout or a quota', async t => {
  const {usageSummary,formatUsage}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-fetch-history-');
  const memory=path.join(workspace,'history.ndjson');
  const attempts=[
    {reason:'worker_error',error:'fetch failed'},
    {reason:'worker_error',error:'upstream text mentions fetch failed'},
    {reason:'transient_network',error:'fetch failed'},
    {kind:'route_cancelled',reason:'worker_error',error:'fetch failed'}
  ];
  await writeFile(memory,attempts.map((attempt,i)=>JSON.stringify({...attempt,time:new Date().toISOString(),
    delegationId:'attempt-'+i,platform:'fixture',model:'example'})).join('\n'));
  const report=await usageSummary({workspace,memory});
  assert.deepEqual(report.periods.all.measured.unsuccessfulReasons,
    {fetch_failed:1,worker_error:1,transient_network:1,route_cancelled:1});
  assert.match(formatUsage(report),/by reason: fetch_failed 1, route_cancelled 1, transient_network 1, worker_error 1/);
  await appendFile(memory,'\n'+JSON.stringify({reason:'rate_limited',time:new Date().toISOString(),
    delegationId:'attempt-extra',platform:'fixture',model:'example'}));
  const panel=formatUsage(await usageSummary({workspace,memory}));
  assert.match(panel,/by reason: fetch_failed 1, rate_limited 1, route_cancelled 1, other 2 across 2 reasons/);
  assert.ok(panel.includes('sidekick://usage/reasons/7d'));
  assert.ok(!formatUsage(report).includes('Full reason counts:'));
});

test('usage panel distinguishes reported zero from absent and null token counts', async t => {
  const {usageSummary,formatUsage}=await import('./usage.mjs');
  const workspace=await tempDir(t,'minions-token-coverage-');
  const memory=path.join(workspace,'history.ndjson');
  const now=Date.now();
  const counts=[{inputTokens:0,outputTokens:7},{reason:'rate_limited',inputTokens:null,outputTokens:9},{reason:'unrecognized_fixture_value',outputTokens:null}];
  const events=counts.map((tokens,i)=>({...tokens,delegationId:'trial-'+i,model:'example',platform:'fixture',
    requests:1,time:new Date(now).toISOString()}));
  await writeFile(memory,events.map(event=>JSON.stringify(event)).join('\n'));
  const text=formatUsage(await usageSummary({workspace,memory,now}));
  assert.match(text,/Worker tokens reported: 0 input \/ 16 output/);
  assert.match(text,/Token reporting coverage: input on 1\/3 attempts, output on 2\/3 attempts/);
  assert.ok(text.includes('Unsuccessful attempts by reason: rate_limited 1, unclassified 1'));
  assert.ok(!text.includes('unrecognized_fixture_value'));
  assert.match(text,/Unsuccessful attempt token coverage: input on 0\/2 attempts, output on 1\/2 attempts/);
});

test('usage panel accounts for every model when more than five have activity', async t => {
  const {usageSummary, formatUsage} = await import('./usage.mjs');
  const workspace = await tempDir(t, 'minions-usage-overflow-');
  const memory = path.join(workspace, 'history.ndjson');
  const now = Date.now();
  const events = [];
  for (let index = 0; index < 7; index++) {
    for (let attempt = 0; attempt < (index < 5 ? 2 : 1); attempt++) {
      events.push({time: new Date(now).toISOString(), delegationId: index + '-' + attempt,
        platform: 'provider', model: 'm' + index, inputTokens: index + 1, outputTokens: 1,
        outputTokensReported: index !== 0, usageComplete: index !== 6, reason: index === 6 ? 'rate_limited' : undefined});
    }
  }
  await writeFile(memory, events.map(e => JSON.stringify(e)).join('\n') + '\n');
  const report = await usageSummary({workspace, memory, now});
  const panel = formatUsage(report);
  assert.equal(report.periods['7d'].measured.models.length, 7);
  assert.match(panel, /Five models with the most attempts/);
  assert.match(panel, /Other models \(2\) · 2 attempts · 13 in \/ 2 out · usage incomplete on 1\/2/);
  assert.match(panel, /Other models [^\n]+unsuccessful: 1 \(7 in \/ 1 out reported\)/);
  assert.match(panel, /43 input \/ 10 output/);
  assert.match(panel, /provider\/m0 · 2 attempts · 2 in \/ unknown out · usage incomplete on 2\/2/);
  assert.equal(report.periods['7d'].measured.attemptsWithIncompleteUsage, 3);
  assert.doesNotMatch(panel, /provider\/m[56]/);
  events[0].delegationId='5-0';
  events[0].reason='rate_limited';
  events.find(event=>event.model==='m5').platform='fallback';
  await writeFile(memory,events.map(e=>JSON.stringify(e)).join('\n'));
  const afterRecovery=formatUsage(await usageSummary({workspace,memory,now}));
  assert.match(afterRecovery,/Other models [^\n]+served after another provider failed: 1 \(0 accepted, 0 incorrect, 1 unreviewed in period\)/);
});

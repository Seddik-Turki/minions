// Integration test for the combined PostToolUse hook: `node bin/capture-output.mjs --remind`.
// One process both captures large Bash output and runs the delegation reminder, so the reminder must count
// what the model actually sees (the capture receipt) rather than the raw output it replaced.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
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
  const stderr = 'é\r\n東\n';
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
  assert.ok(!visible.includes('later symptom'));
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

test('earlier stderr diagnostics respect the UTF-8 byte limit with CRLF', async () => {
  const {firstSevereLine} = await import('./bin/capture-output.mjs');
  const limit = 'ERROR ' + 'é'.repeat(253);
  const log = ['Error handling is fine', limit + '!', limit, ''].join('\r\n');
  assert.equal(Buffer.byteLength(limit), 512);
  assert.deepEqual(firstSevereLine(log), {number: 3, line: limit});
});

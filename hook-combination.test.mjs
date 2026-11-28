// Integration test for the combined PostToolUse hook: `node bin/capture-output.mjs --remind`.
// One process both captures large Bash output and runs the delegation reminder, so the reminder must count
// what the model actually sees (the capture receipt) rather than the raw output it replaced.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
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

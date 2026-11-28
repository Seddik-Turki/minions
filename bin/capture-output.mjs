#!/usr/bin/env node
// Claude Code PostToolUse hook for Bash and PowerShell, installed only by an explicit opt-in. When a command's text output
// totals at least 16 KiB, it saves stdout and stderr verbatim to separate files in <workspace>/minions-captures
// and replaces the output the model sees with a bounded receipt naming those files for delegate.files.
//
// Fails open: on any doubt (unknown response shape, non-text output, oversize stream, unsafe directory, any
// error) it prints nothing and exits 0, so Claude keeps the original output. No network, no provider calls.
//
// Workspace root: MINIONS_CAPTURE_ROOT (set it in the hook command or config), else CLAUDE_PROJECT_DIR,
// else the event's cwd. It must be an absolute path to an existing directory.
import {reminderFor} from './delegation-reminder.mjs';
import {randomBytes} from 'node:crypto';
import {lstat, mkdir, open, readdir, readFile, realpath, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const KIB = 1024;
const CAPTURE_MIN_BYTES = 16 * KIB;          // combined stdout+stderr at or above this is captured
const STREAM_MAX_BYTES = 16 * KIB * KIB;     // either stream above this: leave the output untouched
const INLINE_STDERR_MAX = 4 * KIB;
const TAIL_BYTES = 2 * KIB;                  // tail excerpt of each saved stream in the receipt
const MAX_INPUT_BYTES = 40 * KIB * KIB;
const DIR_NAME = 'minions-captures';
const GITIGNORE = '*\n';

const bytesOf = text => Buffer.byteLength(text, 'utf8');
const isText = text => !text.includes('\0');

export function tail(text, limit = TAIL_BYTES) {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= limit) return text;
  let start = buffer.length - limit;
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++; // do not split a UTF-8 character
  const cut = buffer.subarray(start).toString('utf8');
  const newline = cut.indexOf('\n');
  return newline >= 0 && newline < cut.length - 1 ? cut.slice(newline + 1) : cut;
}

// Decide what to do with a shell tool_response. Returns null to leave it untouched.
export function plan(response) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) return null;
  if (typeof response.stdout !== 'string') return null;
  if (response.stderr !== undefined && typeof response.stderr !== 'string') return null;
  // Claude keeps the full result in its own artifact. Its stdout here may contain only a preview.
  if (response.isImage || response.persistedOutputPath) return null;
  const stdout = response.stdout, stderr = response.stderr ?? '';
  if (!isText(stdout) || !isText(stderr)) return null;
  const out = bytesOf(stdout), err = bytesOf(stderr);
  if (out > STREAM_MAX_BYTES || err > STREAM_MAX_BYTES) return null;
  if (out + err < CAPTURE_MIN_BYTES) return null;
  return {stdout, stderr, out, err, saveStdout: out > 0, saveStderr: err > 0};
}

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_INPUT_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Returns the real path of a safe captures directory, or null.
async function capturesDirectory(root) {
  if (!path.isAbsolute(root)) return null;
  const realRoot = await realpath(root);
  if (!(await lstat(realRoot)).isDirectory()) return null;
  const dir = path.join(realRoot, DIR_NAME);
  try { await mkdir(dir, {mode: 0o700}); } catch (error) { if (error?.code !== 'EEXIST') return null; }
  const info = await lstat(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) return null;
  if (await realpath(dir) !== dir) return null; // e.g. a junction or a link in the path
  const ignore = path.join(dir, '.gitignore');
  try {
    const handle = await open(ignore, 'wx', 0o600);
    try { await handle.writeFile(GITIGNORE); } finally { await handle.close(); }
  } catch (error) { if (error?.code !== 'EEXIST') return null; }
  const ignoreInfo = await lstat(ignore);
  if (ignoreInfo.isSymbolicLink() || !ignoreInfo.isFile()) return null;
  if (ignoreInfo.size > 8 || (await readFile(ignore, 'utf8')).trim() !== '*') return null;
  return {realRoot, dir};
}

// A capture file name: the hook's timestamp stem (ISO time with ':' and '.' replaced by '-') plus 12 hex digits.
const CAPTURE_FILE = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{12})\.(stdout|stderr)$/;
export const LIST_DEFAULT = 20, LIST_MAX = 100;

// Read-only listing of saved captures under <workspace>/minions-captures, newest first. Never creates, changes or
// removes anything (unlike capturesDirectory). A missing directory is an empty list. A captures directory that is a
// symlink or junction, or reached through one, is refused; linked files and unrelated names inside it are skipped.
export async function listCaptures(workspace, {limit = LIST_DEFAULT} = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX) throw RangeError(`limit must be an integer from 1 to ${LIST_MAX}`);
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) throw TypeError('workspace must be an absolute path');
  const realRoot = await realpath(workspace);
  if (!(await lstat(realRoot)).isDirectory()) throw Error('workspace is not a directory');
  const dir = path.join(realRoot, DIR_NAME);
  let info;
  try { info = await lstat(dir); }
  catch (error) { if (error?.code === 'ENOENT') return {captures: [], truncated: false}; throw error; }
  if (info.isSymbolicLink() || !info.isDirectory() || await realpath(dir) !== dir) {
    throw Error(`${DIR_NAME} is not a plain directory in this workspace; refusing to list it`);
  }
  const byId = new Map();
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const match = CAPTURE_FILE.exec(entry.name);
    if (!match || !entry.isFile()) continue; // readdir does not follow links, so a linked entry is never a file here
    if (!byId.has(match[1])) byId.set(match[1], []);
    byId.get(match[1]).push(DIR_NAME + '/' + entry.name);
  }
  const ids = [...byId.keys()].sort().reverse(); // the stem sorts chronologically
  return {captures: ids.slice(0, limit).map(id => ({id, files: byId.get(id).sort()})), truncated: ids.length > limit};
}

async function saveExclusive(file, text, created) {
  const handle = await open(file, 'wx', 0o600); // fails if anything, including a symlink, already exists
  created.push(file);
  try { await handle.writeFile(text, 'utf8'); } finally { await handle.close(); }
}

export function receipt({out, err, stdoutPath, stderrPath}) {
  const lines = ['[minions capture] ' + out + ' bytes of stdout and ' + err + ' bytes of stderr in local capture.'];
  if (stdoutPath) lines.push('stdout: ' + stdoutPath);
  if (stderrPath) lines.push('stderr: ' + stderrPath);
  lines.push('To inspect the full output, pass these workspace-relative paths in mcp__free-sidekick__delegate files ' +
    '(or read a narrow range) rather than reprinting it.');

  return lines.join('\n');
}

async function capture(event) {
  if (!event || typeof event !== 'object') return;
  if (event.hook_event_name !== 'PostToolUse') return;
  if (!['Bash', 'PowerShell'].includes(event.tool_name) || event.agent_id || event.agent_type) return;
  const decided = plan(event.tool_response);
  if (!decided) return;

  const root = process.env.MINIONS_CAPTURE_ROOT || process.env.CLAUDE_PROJECT_DIR || event.cwd;
  if (typeof root !== 'string' || !root) return;
  const safe = await capturesDirectory(root);
  if (!safe) return;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = stamp + '-' + randomBytes(6).toString('hex');
  const created = [];
  const relative = file => path.relative(safe.realRoot, file).split(path.sep).join('/');
  let stdoutPath, stderrPath;
  try {
    if (decided.saveStdout) {
      const file = path.join(safe.dir, base + '.stdout');
      await saveExclusive(file, decided.stdout, created);
      stdoutPath = relative(file);
    }
    if (decided.saveStderr) {
      const file = path.join(safe.dir, base + '.stderr');
      await saveExclusive(file, decided.stderr, created);
      stderrPath = relative(file);
    }
  } catch {
    for (const file of created) await rm(file, {force: true}).catch(() => {}); // only files this run created
    return;
  }

  // Keep every other field (interrupted, return-code interpretation, etc.) exactly as Claude reported it.
  const updated = {...event.tool_response,
    stdout: receipt({...decided, stdoutPath, stderrPath}),
    // Small stderr stays inline in full; large stderr keeps its tail so failure details stay visible.
    stderr: decided.err > INLINE_STDERR_MAX ? '[saved to ' + stderrPath + ']\n--- stderr tail ---\n' + tail(decided.stderr) : decided.stderr};
  return updated;
}

async function main() {
  const raw = await readStdin();
  if (!raw) return;
  let event;
  try { event = JSON.parse(raw); } catch { return; }
  const updatedToolOutput = await capture(event).catch(() => undefined);
  let additionalContext;
  if (process.argv.includes('--remind')) {
    const visibleEvent = updatedToolOutput ? {...event, tool_response: updatedToolOutput} : event;
    additionalContext = await reminderFor(visibleEvent).catch(() => undefined);
  }
  if (updatedToolOutput || additionalContext) {
    console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PostToolUse', updatedToolOutput, additionalContext}}));
  }
}

const entry = process.argv[1] && path.resolve(process.argv[1]);
if (entry && entry.toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()) {
  main().catch(() => {}).finally(() => { process.exitCode = 0; });
}

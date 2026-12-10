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
import {constants as fsConstants} from 'node:fs';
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
  const previous = buffer[start - 1];
  if (previous === 0x0a || (previous === 0x0d && buffer[start] !== 0x0a)) return cut;
  const boundary = /\r\n|[\r\n]/.exec(cut);
  if (!boundary) return cut;
  const next = boundary.index + boundary[0].length;
  return next < cut.length ? cut.slice(next) : cut;
}

const SEVERE_LINE_MAX = 512; // bytes; a longer severe line is skipped, never truncated
// A clearly severity-marked line: ERROR or FATAL in capitals as a level token, optionally after up to two timestamp
// or bracketed prefix tokens ("2026-11-28T10:15:02Z [ERROR] ...", "FATAL: ..."), or a line that starts with a
// compiler/tool style "error:" / "fatal:" / "error[E0308]:". Prose such as "no error was found" does not match.
const SEVERE = /^(?:(?:\[[^\]\s]{1,40}\]|[\d][\d:.\-T+Z/,]{0,39})\s+){0,2}[[(<]?(?:ERROR|FATAL)(?:[\])>:]|\s|$)|^(?:error|Error|fatal|FATAL|ERROR)(?:\[[A-Za-z0-9]{1,16}\])?:\s/;

// Apache error logs put the timestamp, including spaces, in a separate bracketed field.
const APACHE_ERROR = /^\[[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d\d:\d\d:\d\d(?:\.\d+)? \d{4}\] \[(?:[\w-]+:)?(?:error|crit|alert|emerg)\](?:\s|$)/;

// Java service logs can delimit the timestamp and level with a spaced hyphen.
const DATED_LEVEL = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:[,.]\d+)? - (?:ERROR|FATAL)(?:\s|$)/;

// Blue Gene/L places severity after the component. Short RAS KERNEL headers omit the repeated node.
const BGL_ERROR = /^\S+\s+\d{10}\s+\d{4}\.\d{2}\.\d{2}\s+\S+\s+\d{4}-\d{2}-\d{2}-\d{2}\.\d{2}\.\d{2}\.\d+\s+(?:RAS\s+KERNEL|(?!RAS\s+KERNEL\s)\S+\s+\S+\s+\S+)\s+(?:ERROR|FATAL)(?:\s|$)/;

// npm writes its log level before the diagnostic; empty separator records carry no detail.
const NPM_ERROR = /^npm (?:error|ERR!)\s+\S/;

// Complete severe lines ending before the supplied string index, with original 1-based record numbers.
// Scans line by line without splitting the whole text, so extra memory stays bounded by SEVERE_LINE_MAX.
function* severeLines(text, before) {
  const breaks = /\r\n|[\r\n]/g;
  let start = 0, number = 1;
  while (start < before) {
    const boundary = breaks.exec(text);
    if (!boundary || breaks.lastIndex > before) break;
    // UTF-16 length never exceeds the UTF-8 byte count.
    if (boundary.index - start <= SEVERE_LINE_MAX) {
      const line = text.slice(start, boundary.index);
      // Match the visible severity label but keep its original text for exact source comparison.
      const visible = line.includes('\x1b') ? line.replace(/\x1b\[[0-9;:]*m/g, '').replace(/^(?:\x1b\[[0-9;]*[A-HJK]|\x1b\[\?25[hl]|\x1b\][012];[^\x07\x1b]*(?:\x07|\x1b\\))+/, '') : line;
      if ((SEVERE.test(visible) || APACHE_ERROR.test(visible) || DATED_LEVEL.test(visible) || NPM_ERROR.test(visible) || BGL_ERROR.test(visible)) && bytesOf(line) <= SEVERE_LINE_MAX) yield {number, line};
    }
    start = breaks.lastIndex;
    number++;
  }
}

export function firstSevereLine(text, before = text.length) {
  return severeLines(text, before).next().value ?? null;
}

// Preserve the endpoints of the matching records outside the tail.
export function stderrExcerpt(stderr, stderrPath) {
  const ending = tail(stderr);
  let first, last, matches = 0;
  for (const record of severeLines(stderr, stderr.length - ending.length)) {
    matches++;
    first ??= record;
    last = record;
  }
  const excerpt = record => `--- earlier stderr line ${record.number} ---\n${record.line}\n`;
  return '[saved to ' + stderrPath + ']\n' +
    (first ? excerpt(first) : '') +
    (matches > 2 ? `--- omitted matching stderr lines: ${matches - 2} ---\n` : '') +
    (matches > 1 ? excerpt(last) : '') +
    '--- stderr tail ---\n' + ending;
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
// The one strict capture ID check, shared by listing cursors, raw reads and the MCP handler.
export const validCaptureId = id => typeof id === 'string' && CAPTURE_FILE.test(id + '.stdout');

// Errors whose message is safe to show: it names only workspace-relative identifiers.
export class CaptureError extends Error {}

// The real path of <workspace>/minions-captures, or null when it does not exist. Read-only: creates nothing.
// Refuses a captures directory that is a symlink or junction, or is reached through one.
async function existingCapturesDirectory(workspace, action) {
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) throw TypeError('workspace must be an absolute path');
  const realRoot = await realpath(workspace);
  if (!(await lstat(realRoot)).isDirectory()) throw Error('workspace is not a directory');
  const dir = path.join(realRoot, DIR_NAME);
  let info;
  try { info = await lstat(dir); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
  if (info.isSymbolicLink() || !info.isDirectory() || await realpath(dir) !== dir) {
    throw new CaptureError(`${DIR_NAME} is not a plain directory in this workspace; refusing to ${action} it`);
  }
  return dir;
}

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

// The exact bytes of one saved stream, read through a single file handle. The ID and stream are validated before
// anything is read; the file must be a regular file (not a link) whose identity matches the handle that is read,
// and no larger than the hook's own maximum stream size. Messages name only minions-captures/<id>.<stream>.
export async function readCaptureStream(workspace, id, stream) {
  return readSavedStream(workspace, id, stream);
}

export async function countCaptureText(workspace, id, stream, text, {locations = false, firstLine = false} = {}) {
  if (typeof text !== 'string' || !text.length || /[\r\n]/.test(text))
    throw new CaptureError('expected a nonempty single-line literal');
  const bytes = await readSavedStream(workspace, id, stream);
  let scannedLines = 0, matchingLines = 0, occurrences = 0;
  let firstMatchingLine = null, lastMatchingLine = null, firstMatch = null;
  for (const record of captureRecords(bytes, 1, Infinity)) {
    scannedLines++;
    const line = record.bytes.toString('utf8');
    let index = line.indexOf(text);
    if (index < 0) continue;
    matchingLines++;
    if (firstLine && firstMatchingLine === null) firstMatch = {line:record.line, text:line};
    firstMatchingLine ??= record.line;
    lastMatchingLine = record.line;
    while (index >= 0) {
      occurrences++;
      index = line.indexOf(text, index + text.length);
    }
  }
  return {scannedLines, matchingLines, occurrences, ...(locations ? {firstMatchingLine, lastMatchingLine} : {}),
    ...(firstLine ? {firstMatch} : {})};
}

export async function readCaptureRecord(workspace, id, stream, line) {
  if (!Number.isSafeInteger(line) || line < 1) throw new CaptureError('line must be a positive safe integer');
  const bytes = await readSavedStream(workspace, id, stream, line);
  return captureLineBytes(bytes, line);
}

export async function readCaptureContext(workspace, id, stream, line, radius) {
  const rows = await readCaptureRows(workspace, id, stream, line, radius);
  if (rows) return {line, rows:rows.map(row => ({line:row.line, text:row.bytes.toString('utf8')}))};
}

export async function readCaptureRows(workspace, id, stream, line, radius) {
  if (!Number.isSafeInteger(line) || line < 1) throw new CaptureError('line must be a positive safe integer');
  if (!Number.isInteger(radius) || radius < 0 || radius > 3) throw new CaptureError('context must be 0, 1, 2 or 3');
  const bytes = await readSavedStream(workspace, id, stream, line + radius);
  return captureRows(bytes, line, radius);
}

function captureRows(bytes, line, radius) {
  const rows = Array.from(captureRecords(bytes, Math.max(1, line - radius), line + radius));
  if (rows.some(row => row.line === line)) return rows;
}

async function readSavedStream(workspace, id, stream, line) {
  if (!validCaptureId(id)) throw new CaptureError('invalid capture ID; use an ID from free-sidekick captures list');
  if (stream !== 'stdout' && stream !== 'stderr') throw new CaptureError('stream must be stdout or stderr');
  return readCaptureFile(workspace, id, stream, STREAM_MAX_BYTES, line);
}

// Treat CRLF as one separator. A final separator terminates the last record.
function* captureRecords(bytes, first, last) {
  let start = 0, number = 1;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 10 && bytes[i] !== 13) continue;
    if (number >= first) yield {line:number, bytes:bytes.subarray(start, i)};
    if (number >= last) return;
    if (bytes[i] === 13 && bytes[i+1] === 10) i++;
    start = i + 1;
    number++;
  }
  if (number >= first && start < bytes.length) yield {line:number, bytes:bytes.subarray(start)};
}

export function captureLineBytes(bytes, target) {
  return captureRecords(bytes, target, target).next().value?.bytes;
}

export function captureLineContext(bytes, target, radius) {
  const rows = captureRows(bytes, target, radius);
  if (rows) return {line:target, rows:rows.map(row => ({line:row.line, text:row.bytes.toString('utf8')}))};
}

export function captureLine(bytes, target) {
  return captureLineBytes(bytes, target)?.toString('utf8');
}

async function readCaptureFile(workspace, id, stream, maxBytes, line) {
  const relative = `${DIR_NAME}/${id}.${stream}`;
  const dir = await existingCapturesDirectory(workspace, 'read');
  if (!dir) throw new CaptureError(`${relative} not found: this workspace has no ${DIR_NAME} directory`);
  const file = path.join(dir, `${id}.${stream}`);
  let before;
  try { before = await lstat(file, {bigint: true}); }
  catch (error) { if (error?.code === 'ENOENT') throw new CaptureError(`${relative} not found`); throw error; }
  if (before.isSymbolicLink() || !before.isFile()) throw new CaptureError(`${relative} is not a regular file; refusing to read it`);
  const limitError = () => new CaptureError(`${relative} is larger than ${maxBytes} bytes; refusing to read it`);
  if (before.size > BigInt(maxBytes)) throw limitError();
  // O_NOFOLLOW where the platform has it; elsewhere the identity check below catches a swapped-in link.
  const handle = await open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({bigint: true});
    if (!opened.isFile() || !sameFile(before, opened) || await realpath(file) !== file) throw new CaptureError(`${relative} changed while opening; refusing to read it`);
    if (opened.size > BigInt(maxBytes)) throw limitError();
    const size = Number(opened.size);
    const fullLength = size + 1;
    const probePrefix = line !== undefined && fullLength > 64 * KIB;
    let buffer = Buffer.alloc(probePrefix ? 64 * KIB : fullLength);
    let length = 0;
    let completePrefix;
    while (length < buffer.length) {
      const {bytesRead} = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
      if (length === buffer.length && length < fullLength) {
        // A line ending at the prefix boundary is complete even if LF follows CR.
        const end = Math.max(buffer.lastIndexOf(10), buffer.lastIndexOf(13)) + 1;
        const prefix = buffer.subarray(0, end);
        if (captureLineBytes(prefix, line) !== undefined) {
          completePrefix = prefix;
          break;
        }
        // Doubling bounds total rescanning and copying, including for very late lines.
        const next = Buffer.alloc(Math.min(2 * length, fullLength));
        buffer.copy(next);
        buffer = next;
      }
    }
    if (completePrefix === undefined && length !== size) throw new CaptureError(`${relative} changed while reading; refusing to use it`);
    const after = await lstat(file, {bigint: true}).catch(() => null);
    if (!after || !sameFile(opened, after) || await realpath(file) !== file) throw new CaptureError(`${relative} was replaced while reading; refusing to use it`);
    if (after.size !== opened.size) throw new CaptureError(`${relative} changed while reading; refusing to use it`);
    return completePrefix ?? buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

// Read-only listing of saved captures under <workspace>/minions-captures, newest first. Never creates, changes or
// removes anything (unlike capturesDirectory). A missing directory is an empty list. A captures directory that is a
// symlink or junction, or reached through one, is refused; linked files and unrelated names inside it are skipped.
// `before` is an exclusive cursor: only IDs that sort below it are listed. When `truncated` is true, continue with
// the last listed ID. The cursor need not still exist; it is validated even when there is nothing to list.
export async function listCaptures(workspace, {limit = LIST_DEFAULT, before} = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX) throw RangeError(`limit must be an integer from 1 to ${LIST_MAX}`);
  if (before !== undefined && !validCaptureId(before)) throw new CaptureError('invalid --before capture ID; use an ID from free-sidekick captures list');
  const dir = await existingCapturesDirectory(workspace, 'list');
  if (!dir) return {captures: [], truncated: false};
  const byId = new Map();
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const match = CAPTURE_FILE.exec(entry.name);
    if (!match || !entry.isFile()) continue; // readdir does not follow links, so a linked entry is never a file here
    if (!byId.has(match[1])) byId.set(match[1], []);
    byId.get(match[1]).push(DIR_NAME + '/' + entry.name);
  }
  const ids = [...byId.keys()].filter(id => before === undefined || id < before).sort().reverse(); // stems sort chronologically
  return {captures: ids.slice(0, limit).map(id => ({id, files: byId.get(id).sort()})), truncated: ids.length > limit};
}

export async function captureMetadata(workspace, id) {
  if (!validCaptureId(id)) throw new CaptureError('invalid capture ID');
  const dir = await existingCapturesDirectory(workspace, 'inspect');
  if (!dir) return null;
  const streams = [];
  for (const stream of ['stdout', 'stderr']) {
    const name = id + '.' + stream;
    try {
      const info = await lstat(path.join(dir, name));
      if (info.isFile()) streams.push({stream, path: DIR_NAME + '/' + name, bytes: info.size});
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return streams.length ? {id, streams} : null;
}

export async function captureUsage(workspace) {
  const dir = await existingCapturesDirectory(workspace, 'read');
  const records = [];
  if (!dir) return records;
  for (const entry of await readdir(dir, {withFileTypes:true})) {
    if (!entry.isFile() || !entry.name.endsWith('.usage.json')) continue;
    const id = entry.name.slice(0, -'.usage.json'.length);
    if (!validCaptureId(id)) continue;
    try {
      const raw = await readCaptureFile(workspace, id, 'usage.json', 1024);
      const record = JSON.parse(raw.toString('utf8'));
      if (record?.version === 1 && [record.originalBytes, record.replacementBytes].every(n =>
        Number.isSafeInteger(n) && n >= 0 && n <= 2 * STREAM_MAX_BYTES)) records.push(record);
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof CaptureError || error.code === 'ENOENT')) throw error;
    }
  }
  return records;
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
  const order = stdoutPath && stderrPath ? 'Stream interleaving was not recorded. ' : '';
  lines.push(order + 'These files are copies of command output. Known job ID or error? Search the relevant stream locally. For broader questions, pass the relevant paths in ' +
    'mcp__free-sidekick__delegate files and ask for file and line citations.');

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
    stderr: decided.err > INLINE_STDERR_MAX ? stderrExcerpt(decided.stderr, stderrPath) : decided.stderr};
  const metadata = {version:1, time:new Date().toISOString(),
    originalBytes:decided.out + decided.err, replacementBytes:bytesOf(updated.stdout) + bytesOf(updated.stderr)};
  if (typeof event.session_id === 'string' && event.session_id.length <= 128) metadata.sessionId = event.session_id;
  // A measurement failure must never interfere with the successful capture.
  const sidecars = [];
  try { await saveExclusive(path.join(safe.dir, base + '.usage.json'), JSON.stringify(metadata), sidecars); }
  catch { for (const file of sidecars) await rm(file, {force:true}).catch(() => {}); }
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
    additionalContext = await reminderFor(visibleEvent, {captured: Boolean(updatedToolOutput)}).catch(() => undefined);
  }
  if (updatedToolOutput || additionalContext) {
    console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PostToolUse', updatedToolOutput, additionalContext}}));
  }
}

const entry = process.argv[1] && path.resolve(process.argv[1]);
if (entry && entry.toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()) {
  main().catch(() => {}).finally(() => { process.exitCode = 0; });
}

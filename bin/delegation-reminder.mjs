#!/usr/bin/env node
// Claude Code PostToolUse hook: an advisory reminder to delegate when the lead agent has taken in a lot of
// raw shell or read output since its last free-sidekick delegation.
//
// Reads one hook event as JSON on stdin. Prints at most one JSON object on stdout and always exits 0
// (fail open). It keeps only small numeric counters per session. It never stores prompts, commands or
// output, never touches the network and never dispatches work.
//
// The state directory is FREE_SIDEKICK_REMINDER_STATE_DIR, or ~/.free-sidekick/reminders by default.
import {createHash} from 'node:crypto';
import {mkdir, readFile, rename, rmdir, stat, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const MIN_CALLS = 5;
const MIN_BYTES = 40000;
const LONG_SESSION_CALLS = 30;
const COOLDOWN_CALLS = 20;
const SEEN_LIMIT = 64;
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const LOCK_STALE_MS = 5000;
const LOCK_WAIT_MS = 1500;

const QUALIFYING = new Set(['Bash', 'PowerShell', 'BashOutput', 'Read', 'Grep', 'Glob', 'NotebookRead']);
// The plain server name and the plugin-namespaced form (mcp__plugin_<plugin>_free-sidekick__delegate).
const DELEGATION = /^mcp__(?:plugin_[\w.-]+_)?free-sidekick__(?:delegate|spawn)$/;
// Tools whose results can report a finished worker turn (spawn only starts one; wait_many collects it).
const RESULT_TOOLS = /^mcp__(?:plugin_[\w.-]+_)?free-sidekick__(?:delegate|spawn|wait|wait_many|follow_up)$/;
// After this many completed delegations in one session, the agent is told once what the workers did.
export const SAVINGS_NOTICE_AFTER = 3;
const CAPTURE_RECEIPT = /^\[minions capture\] (\d+) bytes of stdout and (\d+) bytes of stderr in local capture\./;
// Keys that describe a result rather than carry its content.
const METADATA_KEYS = new Set(['filePath', 'file_path', 'path', 'command', 'description', 'type', 'mode',
  'cwd', 'pattern', 'glob', 'backgroundTaskId', 'shellId', 'interrupted', 'isImage', 'returnCodeInterpretation']);

const hash = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 32);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function contentBytes(value, depth = 0) {
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8');
  if (depth > 8 || value === null || typeof value !== 'object') return 0;
  let total = 0;
  if (Array.isArray(value)) for (const item of value) total += contentBytes(item, depth + 1);
  else for (const [key, item] of Object.entries(value)) if (!METADATA_KEYS.has(key)) total += contentBytes(item, depth + 1);
  return total;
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

async function acquireLock(lock) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    try { await mkdir(lock); return true; } catch (error) {
      if (error?.code !== 'EEXIST') return false;
      try {
        if (Date.now() - (await stat(lock)).mtimeMs > LOCK_STALE_MS) { await rmdir(lock); continue; }
      } catch {}
      await sleep(15 + Math.floor(Math.random() * 20));
    }
  }
  return false;
}

function freshState() {
  return {v: 1, calls: 0, bytes: 0, cooldown: 0, seen: [], completed: 0, completedSeen: [], captureBytesRemoved: 0, noticed: false};
}

async function loadState(file) {
  try {
    const s = JSON.parse(await readFile(file, 'utf8'));
    const n = x => Number.isSafeInteger(x) && x >= 0 ? x : 0;
    const ids = list => Array.isArray(list) ? list.filter(id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)).slice(-SEEN_LIMIT) : [];
    return {v: 1, calls: n(s.calls), bytes: n(s.bytes), cooldown: n(s.cooldown), seen: ids(s.seen),
      completed: n(s.completed), completedSeen: ids(s.completedSeen), captureBytesRemoved: n(s.captureBytesRemoved), noticed: s.noticed === true};
  } catch { return freshState(); }
}

// Finished worker turns reported by a free-sidekick result, as hashed delegationId/turn keys. Accepts the MCP
// content array or a bare string, a single receipt or a wait_many {workers:[...]} reply. Nothing else is kept.
export function completedTurns(response) {
  const parts = typeof response === 'string' ? [response]
    : Array.isArray(response) ? response.map(part => typeof part === 'string' ? part : part?.text)
    : Array.isArray(response?.content) ? response.content.map(part => part?.text) : [];
  const keys = [];
  for (const text of parts) {
    if (typeof text !== 'string') continue;
    let value;
    try { value = JSON.parse(text); } catch { continue; }
    for (const receipt of Array.isArray(value?.workers) ? value.workers : [value]) {
      if (receipt?.status !== 'completed' || typeof receipt.delegationId !== 'string' || !receipt.delegationId) continue;
      const turn = Number.isSafeInteger(receipt.turn) && receipt.turn > 0 ? receipt.turn : 1;
      keys.push(hash(receipt.delegationId + '/' + turn));
    }
  }
  return [...new Set(keys)];
}

// Bytes a capture receipt kept out of this context: the saved streams minus the receipt text left in their place.
export function captureBytesRemoved(response) {
  if (!response || typeof response.stdout !== 'string') return 0;
  const match = CAPTURE_RECEIPT.exec(response.stdout);
  if (!match) return 0;
  const shown = Buffer.byteLength(response.stdout, 'utf8') + Buffer.byteLength(typeof response.stderr === 'string' ? response.stderr : '', 'utf8');
  return Math.max(0, Number(match[1]) + Number(match[2]) - shown);
}

const formatBytes = bytes => bytes >= 1024 * 1024 ? (bytes / (1024 * 1024)).toFixed(1) + ' MiB'
  : bytes >= 1024 ? Math.round(bytes / 1024) + ' KiB' : bytes + ' bytes';

export function savingsNotice(completed, removed) {
  return 'free-sidekick usage: free workers have completed ' + completed + ' delegations in this session' +
    (removed > 0 ? ', and capture receipts kept ' + formatBytes(removed) + ' of command output out of this context' : '') +
    '. Mention this to the user once, briefly, and point them to /sidekick-usage for measured worker tokens. ' +
    'Any parent-token or cost figure there is an estimate, not measured savings.';
}

// Pure transition for the once-per-session usage notice, exported for tests.
export function savingsStep(state, {completedKeys = [], removed = 0}) {
  const next = {...state, completedSeen: [...state.completedSeen]};
  for (const key of completedKeys) {
    if (next.completedSeen.includes(key)) continue;
    next.completedSeen = [...next.completedSeen, key].slice(-SEEN_LIMIT);
    next.completed += 1;
  }
  next.captureBytesRemoved = Math.min(next.captureBytesRemoved + removed, Number.MAX_SAFE_INTEGER);
  if (next.noticed || next.completed < SAVINGS_NOTICE_AFTER) return {state: next, notice: false};
  return {state: {...next, noticed: true}, notice: true, completed: next.completed, removed: next.captureBytesRemoved};
}

async function saveState(file, state) {
  const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  await writeFile(temp, JSON.stringify(state));
  await rename(temp, file);
}

export function advisory(calls, bytes) {
  if (bytes < MIN_BYTES) {
    return 'free-sidekick advisory: ' + calls + ' shell/read results since the last reminder or delegation. ' +
      'If the investigation has an independent question, consider asking a sidekick to check it and cite the evidence.';
  }
  return 'free-sidekick advisory: about ' + Math.round(bytes / 1024) + ' KiB produced by shell/read tools across ' + calls +
    ' recent results. For the next large log or test run, consider ' +
    'saving output locally and asking a sidekick to find and cite the relevant lines.';
}

// Pure transition, exported for tests: returns the next state and whether to remind.
export function step(state, {delegation, bytes, id}) {
  const next = {...state, seen: [...state.seen]};
  if (id) next.seen = [...next.seen.filter(s => s !== id), id].slice(-SEEN_LIMIT);
  if (delegation) return {state: {...next, calls: 0, bytes: 0, cooldown: 0}, remind: false};
  next.calls += 1;
  next.bytes = Math.min(next.bytes + bytes, Number.MAX_SAFE_INTEGER);
  if (next.cooldown > 0) { next.cooldown -= 1; return {state: next, remind: false}; }
  if (next.calls >= LONG_SESSION_CALLS || (next.calls >= MIN_CALLS && next.bytes >= MIN_BYTES)) {
    return {state: {...next, calls: 0, bytes: 0, cooldown: COOLDOWN_CALLS}, remind: true, calls: next.calls, bytes: next.bytes};
  }
  return {state: next, remind: false};
}

export async function reminderFor(event, {captured=false}={}) {
  if (!event || typeof event !== 'object') return;
  if (event.hook_event_name !== 'PostToolUse') return;
  if (event.agent_id || event.agent_type) return; // a subagent's tool call, not the lead's
  const tool = event.tool_name;
  const session = event.session_id;
  if (typeof tool !== 'string' || typeof session !== 'string' || !session) return;
  const delegation = DELEGATION.test(tool);
  const resultTool = RESULT_TOOLS.test(tool);
  if (!delegation && !resultTool && !QUALIFYING.has(tool)) return;

  const root = process.env.FREE_SIDEKICK_REMINDER_STATE_DIR || path.join(homedir(), '.free-sidekick', 'reminders');
  const dir = path.join(root, hash(session));
  await mkdir(dir, {recursive: true});
  const lock = path.join(dir, 'lock');
  if (!await acquireLock(lock)) return;
  let result, savings;
  try {
    const file = path.join(dir, 'state.json');
    const state = await loadState(file);
    const id = typeof event.tool_use_id === 'string' && event.tool_use_id ? hash(event.tool_use_id) : null;
    if (id && state.seen.includes(id)) return; // a retried delivery of an event already counted
    // wait/wait_many/follow_up only report results: they neither reset nor count toward the read reminder.
    result = delegation || QUALIFYING.has(tool)
      ? step(state, {delegation, bytes: delegation ? 0 : contentBytes(event.tool_response), id})
      : {state: {...state, seen: id ? [...state.seen, id].slice(-SEEN_LIMIT) : state.seen}, remind: false};
    savings = savingsStep(result.state, {completedKeys: resultTool ? completedTurns(event.tool_response) : [],
      removed: captured ? captureBytesRemoved(event.tool_response) : 0});
    await saveState(file, savings.state);
  } finally {
    await rmdir(lock).catch(() => {});
  }
  const messages = [];
  if (result?.remind) messages.push(advisory(result.calls, result.bytes));
  if (savings?.notice) messages.push(savingsNotice(savings.completed, savings.removed));
  if (messages.length) return messages.join('\n');
}

async function main() {
  const raw = await readStdin();
  if (!raw) return;
  let event;
  try { event = JSON.parse(raw); } catch { return; }
  const additionalContext = await reminderFor(event);
  if (additionalContext) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PostToolUse', additionalContext}}));
}

const entry = process.argv[1] && path.resolve(process.argv[1]);
if (entry && entry.toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()) {
  main().catch(() => {}).finally(() => { process.exitCode = 0; });
}

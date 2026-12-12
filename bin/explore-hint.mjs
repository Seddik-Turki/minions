#!/usr/bin/env node
// Claude Code PreToolUse hook for the Agent tool. When Claude starts a read-only Explore subagent,
// it adds a short advisory that a free Minions worker can take read-only evidence work (logs, test
// output, large files, screenshots, public docs) without Claude tokens. Advisory only: it never
// returns a permission decision and never changes the tool input, so the subagent runs as planned.
//
// Local only: it reads one event on stdin and keeps a small per-session counter in the reminder
// state directory (FREE_SIDEKICK_REMINDER_STATE_DIR or ~/.free-sidekick/reminders). It never stores
// prompts. Any error prints nothing and exits 0.
import {createHash} from 'node:crypto';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const REPEAT_EVERY = 5;  // Hint on the first Explore start, then on every fifth.
const READ_ONLY_TYPES = new Set(['Explore']);

export const HINT = 'Minions hint: this Explore subagent is read-only and is billed as Claude usage. ' +
  'If its job is to read long logs, test output, large files, screenshots or public docs and return evidence, ' +
  'a free Minions worker can do it instead: use the free-sidekick delegate tool with the relevant files and ask for cited lines. ' +
  'Keep the subagent when the task needs broad code search or judgment across many files. This is advisory; nothing was blocked.';

const stateDir = () => process.env.FREE_SIDEKICK_REMINDER_STATE_DIR || path.join(homedir(), '.free-sidekick', 'reminders');
const sessionFile = sessionId => path.join(stateDir(), 'explore-' + createHash('sha256').update(String(sessionId)).digest('hex').slice(0, 32) + '.json');

export async function hintFor(event) {
  if (event?.hook_event_name !== 'PreToolUse' || !['Agent', 'Task'].includes(event.tool_name)) return null;
  if (!READ_ONLY_TYPES.has(event.tool_input?.subagent_type)) return null;
  const session = typeof event.session_id === 'string' && event.session_id ? event.session_id : 'unknown';
  const file = sessionFile(session);
  let starts = 0;
  try { starts = JSON.parse(await readFile(file, 'utf8')).exploreStarts ?? 0; } catch {}
  if (!Number.isSafeInteger(starts) || starts < 0) starts = 0;
  try {
    await mkdir(stateDir(), {recursive: true});
    const temp = file + '.' + process.pid + '.tmp';
    await writeFile(temp, JSON.stringify({exploreStarts: starts + 1}));
    await rename(temp, file);
  } catch {}
  if (starts % REPEAT_EVERY !== 0) return null;
  return {hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: HINT}};
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)).toLowerCase() === path.resolve(process.argv[1]).toLowerCase()) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { raw += chunk; });
  process.stdin.on('end', async () => {
    try { const out = await hintFor(JSON.parse(raw)); if (out) process.stdout.write(JSON.stringify(out) + '\n'); } catch {}
  });
}

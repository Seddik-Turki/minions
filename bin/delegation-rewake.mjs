#!/usr/bin/env node
// Claude Code PostToolUse hook for background delegations, installed only by an explicit opt-in
// (free-sidekick hooks claude rewake). It must run with "asyncRewake": true. When delegate returns a running background
// delegation, the hook waits in the background for that delegation's final receipt and then exits with code 2, which
// wakes Claude (even an idle session) with a short note to collect the result with wait_many.
//
// It reads only the local receipt history the server writes, never calls the network, never includes the worker's
// answer, and gives up quietly before Claude Code's hook timeout. Claude Code ends async hooks when a `claude -p`
// run finishes, so the wake-up applies to sessions that stay open.
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const GIVE_UP_MS = 540_000; // below Claude Code's default 600 s hook timeout
const POLL_MS = 1500;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DELEGATE = /^mcp__(?:plugin_[\w.-]+_)?free-sidekick__delegate$/;

// The same receipt file the server uses: SIDEKICK_MEMORY, else <project>/.sidekick when it exists, else the home default.
export function receiptFile(event, {memory, env = process.env, home = os.homedir()} = {}) {
  if (memory) return memory;
  if (env.SIDEKICK_MEMORY) return env.SIDEKICK_MEMORY;
  const project = env.CLAUDE_PROJECT_DIR || event?.cwd;
  const local = project ? path.join(project, '.sidekick', 'observations.ndjson') : null;
  return local && existsSync(local) ? local : path.join(home, '.free-sidekick', 'observations.ndjson');
}

// The running background delegation this tool call started, or null.
export function startedDelegation(event) {
  if (event?.hook_event_name !== 'PostToolUse' || !DELEGATE.test(event.tool_name ?? '') || event.tool_input?.background !== true) return null;
  const blocks = Array.isArray(event.tool_response) ? event.tool_response : [];
  for (const block of blocks) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue;
    try {
      const receipt = JSON.parse(block.text);
      if (ID.test(receipt?.delegationId ?? '') && receipt.status === 'running') return {delegationId: receipt.delegationId, turn: receipt.turn ?? 1};
    } catch {}
  }
  return null;
}

// The final outcome for this delegation turn, or null while it is still running. A failed attempt that falls back to
// another route is not final; a successful attempt, a failed turn or a cancellation is.
export function outcome(text, {delegationId, turn}) {
  let final = null;
  for (const line of text.split('\n')) {
    if (!line.includes(delegationId)) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.delegationId !== delegationId || (e.turn ?? 1) !== turn) continue;
    if (e.kind === 'turn_failed') final = {status: 'failed'};
    else if (e.kind === 'route_cancelled') final = {status: 'cancelled'};
    else if (!e.kind && !e.error && !e.reason) final = {status: 'completed', model: typeof e.model === 'string' ? e.model : null};
  }
  return final;
}

export function wakeMessage({delegationId, turn}, result) {
  return `Minions: background delegation ${delegationId} turn ${turn} ${result.status}` + (result.model ? ` (${result.model})` : '') +
    `. Collect it with mcp__free-sidekick__wait_many {"delegationIds":["${delegationId}"]}` +
    (result.status === 'completed' ? ' and verify its cited lines before relying on them.' : ' and decide whether to retry or continue without it.');
}

export async function waitForOutcome(file, started, {giveUpMs = GIVE_UP_MS, pollMs = POLL_MS, now = Date.now} = {}) {
  const deadline = now() + giveUpMs;
  while (now() < deadline) {
    let text = '';
    try { text = await readFile(file, 'utf8'); } catch {}
    const result = outcome(text, started);
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
  return null;
}

const entry = process.argv[1] && path.resolve(process.argv[1]);
if (entry && entry.toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { raw += chunk; });
  process.stdin.on('end', async () => {
    try {
      const event = JSON.parse(raw);
      const started = startedDelegation(event);
      if (!started) return;
      const at = process.argv.indexOf('--memory');
      const file = receiptFile(event, {memory: at > 0 ? process.argv[at + 1] : undefined});
      const result = await waitForOutcome(file, started);
      if (!result) return;
      process.stderr.write(wakeMessage(started, result) + '\n');
      process.exitCode = 2;
    } catch {}
  });
}

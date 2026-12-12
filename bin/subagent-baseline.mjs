#!/usr/bin/env node
// Claude Code SubagentStop hook: records what a native subagent cost in Claude tokens, so Minions usage can show a
// measured baseline next to free-worker delegations instead of an assumed one.
//
// It reads the finished subagent's own transcript (agent_transcript_path) and appends one line with the agent type,
// model, token counts, model calls and tool-call counts to native-subagents.ndjson beside the Minions receipts.
// It never stores prompts, answers, file names or tool inputs, makes no network calls, never blocks the subagent
// and prints nothing. Any error is ignored.
import {createHash} from 'node:crypto';
import {createReadStream, existsSync, statSync} from 'node:fs';
import {appendFile, mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';

const MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;

export const baselineFile = memory => path.join(path.dirname(memory), 'native-subagents.ndjson');
export const defaultMemory = () => process.env.SIDEKICK_MEMORY || path.join(os.homedir(), '.free-sidekick', 'observations.ndjson');

// Sum usage per assistant message. Claude Code can write one message over several rows; the last row holds its final usage.
export async function measureTranscript(file) {
  const messages = new Map(), tools = {};
  let model = null, first = null, last = null;
  const lines = readline.createInterface({input: createReadStream(file, {encoding: 'utf8'}), crlfDelay: Infinity});
  for await (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const time = Date.parse(row?.timestamp);
    if (Number.isFinite(time)) { first ??= time; last = time; }
    const message = row?.message;
    if (row?.type !== 'assistant' || !message || typeof message !== 'object') continue;
    if (typeof message.model === 'string' && message.model !== '<synthetic>') model = message.model;
    const id = typeof message.id === 'string' ? message.id : `row-${messages.size}`;
    if (message.usage && typeof message.usage === 'object') messages.set(id, message.usage);
    for (const part of Array.isArray(message.content) ? message.content : [])
      if (part?.type === 'tool_use' && typeof part.name === 'string' && /^[\w.-]{1,128}$/.test(part.name)) tools[part.name] = (tools[part.name] ?? 0) + 1;
  }
  const tokens = {input: 0, cacheWrite: 0, cacheRead: 0, output: 0};
  for (const usage of messages.values()) {
    tokens.input += count(usage.input_tokens);
    tokens.cacheWrite += count(usage.cache_creation_input_tokens);
    tokens.cacheRead += count(usage.cache_read_input_tokens);
    tokens.output += count(usage.output_tokens);
  }
  return {model, modelCalls: messages.size, tokens, toolCalls: tools,
    durationMs: first !== null && last !== null ? last - first : null};
}

export async function recordSubagent(event, {memory = defaultMemory(), now = new Date()} = {}) {
  if (event?.hook_event_name !== 'SubagentStop') return null;
  const file = event.agent_transcript_path;
  if (typeof file !== 'string' || !path.isAbsolute(file) || !existsSync(file)) return null;
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > MAX_TRANSCRIPT_BYTES) return null;
  const measured = await measureTranscript(file);
  if (!measured.modelCalls) return null;
  const entry = {time: now.toISOString(), kind: 'native_subagent',
    sessionId: typeof event.session_id === 'string' ? event.session_id : null,
    // Hashed so repeated stops of one subagent can be told apart without keeping Claude Code's identifier.
    agent: typeof event.agent_id === 'string' ? createHash('sha256').update(event.agent_id).digest('hex').slice(0, 16) : null,
    agentType: typeof event.agent_type === 'string' && /^[\w :.-]{1,64}$/.test(event.agent_type) ? event.agent_type : 'unknown',
    ...measured};
  const target = baselineFile(memory);
  await mkdir(path.dirname(target), {recursive: true});
  await appendFile(target, JSON.stringify(entry) + '\n');
  return entry;
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)).toLowerCase() === path.resolve(process.argv[1]).toLowerCase()) {
  const at = process.argv.indexOf('--memory');
  const memory = at > 0 && process.argv[at + 1] ? path.resolve(process.argv[at + 1]) : defaultMemory();
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { raw += chunk; });
  process.stdin.on('end', async () => { try { await recordSubagent(JSON.parse(raw), {memory}); } catch {} });
}

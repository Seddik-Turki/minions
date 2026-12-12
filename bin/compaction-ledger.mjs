#!/usr/bin/env node
// Claude Code PreCompact and SessionStart(compact) hook. It rebuilds the Minions references a chat
// has seen (delegation IDs and turns, serving model, cited file:line, capture file names) from
// the local transcript. Before compaction it asks the summary to keep them verbatim; after
// compaction it adds them back as context. Local and read-only: no network, no model calls,
// nothing written. Any failure exits 0 silently so compaction is never blocked.
import {createReadStream, statSync, existsSync} from 'node:fs';
import os from 'node:os';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const workerTool = /^mcp__(?:plugin_[A-Za-z0-9_.-]+_)?free-sidekick__(delegate|follow_up|wait|wait_many|spawn)$/;
const capturePath = /minions-captures[\\/][A-Za-z0-9._-]+?\.(?:stdout|stderr)(?:\.txt)?/g;
const MAX_CHARS = 9000;          // Claude Code caps hook context at 10,000 characters.
const MAX_DELEGATIONS = 25, MAX_CAPTURES = 20, MAX_CITES = 5;
const TAIL_BYTES = 64 * 1024 * 1024;  // Only the most recent part of very long transcripts is scanned.

const textOf = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map(part => typeof part?.text === 'string' ? part.text : '').join('\n') : '';

function receiptsIn(text) {
  let value;
  try { value = JSON.parse(text); } catch { return []; }
  const list = Array.isArray(value) ? value : Array.isArray(value?.results) ? value.results : [value];
  return list.filter(r => r && typeof r.delegationId === 'string' && r.delegationId.length <= 128);
}

export async function collect(transcriptPath) {
  const delegations = new Map(), captures = new Map(), toolNames = new Map();
  const size = statSync(transcriptPath).size;
  const lines = createInterface({input: createReadStream(transcriptPath, {encoding: 'utf8', start: Math.max(0, size - TAIL_BYTES)}), crlfDelay: Infinity});
  let order = 0;
  for await (const line of lines) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part?.type === 'tool_use' && typeof part.id === 'string') toolNames.set(part.id, part.name);
      if (part?.type !== 'tool_result') continue;
      const text = textOf(part.content);
      for (const match of text.matchAll(capturePath)) captures.set(match[0].replace(/\\/g, '/'), ++order);
      if (!workerTool.test(toolNames.get(part.tool_use_id) ?? '')) continue;
      for (const r of receiptsIn(text)) {
        const turn = Number.isSafeInteger(r.turn) ? r.turn : 1;
        const cites = (Array.isArray(r.sourceLines) ? r.sourceLines : [])
          .filter(s => typeof s?.file === 'string' && Number.isSafeInteger(s.line)).slice(0, MAX_CITES).map(s => `${s.file}:${s.line}`);
        const answer = typeof r.answer === 'string' ? r.answer.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
        delegations.set(`${r.delegationId}#${turn}`, {delegationId: r.delegationId, turn, status: r.status ?? 'unknown',
          model: typeof r.served?.model === 'string' ? r.served.model : null, cites, answer, order: ++order});
      }
    }
  }
  const recent = (map, n) => [...map.entries()].sort((a, b) => (a[1].order ?? a[1]) - (b[1].order ?? b[1])).slice(-n);
  return {delegations: recent(delegations, MAX_DELEGATIONS).map(([, v]) => v), captures: recent(captures, MAX_CAPTURES).map(([k]) => k)};
}

export function formatLedger({delegations, captures}) {
  const rows = [];
  for (const d of delegations) {
    let row = `- ${d.delegationId} turn ${d.turn} · ${d.status}` + (d.model ? ` · ${d.model}` : '');
    if (d.cites.length) row += ` · cites ${d.cites.join(', ')}`;
    if (d.answer) row += ` · "${d.answer}"`;
    rows.push(row);
  }
  for (const c of captures) rows.push(`- capture ${c}`);
  let text = '';
  for (const row of rows.reverse()) {  // Newest first, so truncation drops the oldest.
    if (text.length + row.length + 1 > MAX_CHARS) break;
    text += row + '\n';
  }
  return text.trimEnd();
}

// Fallback when the transcript is not on disk yet (Claude Code writes it asynchronously, and a
// forked chat's file can appear only after compaction): this chat's own receipts. They carry
// delegation IDs, turns, models and outcomes, but no answers or cited lines.
async function fromReceipts(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return {delegations: [], captures: []};
  const memory = process.env.SIDEKICK_MEMORY || path.join(os.homedir(), '.free-sidekick', 'observations.ndjson');
  const {observations} = await import('./history.mjs');
  const turns = new Map();
  let order = 0;
  for (const e of await observations(memory)) {
    if (e.sessionId !== sessionId || !e.delegationId || e.purpose === 'setup' || (e.kind && e.kind !== 'turn_failed')) continue;
    const turn = Number.isSafeInteger(e.turn) ? e.turn : 1;
    turns.set(`${e.delegationId}#${turn}`, {delegationId: e.delegationId, turn, status: e.kind === 'turn_failed' ? 'failed' : e.error ? 'attempt failed' : 'completed',
      model: e.kind ? null : e.model ?? null, cites: [], answer: '', order: ++order});
  }
  return {delegations: [...turns.values()].slice(-MAX_DELEGATIONS), captures: []};
}

export async function hookOutput(input) {
  const event = input?.hook_event_name;
  if (event === 'SessionStart' && input.source !== 'compact') return '';
  if (event !== 'PreCompact' && event !== 'SessionStart') return '';
  const onDisk = typeof input?.transcript_path === 'string' && existsSync(input.transcript_path);
  const ledger = formatLedger(onDisk ? await collect(input.transcript_path) : await fromReceipts(input?.session_id));
  if (!ledger) return '';
  if (event === 'PreCompact')
    return 'In the summary, keep these Minions references verbatim: delegation IDs with their turn numbers, ' +
      'serving models, cited file:line locations and capture file names. They are needed to ask follow_up ' +
      'questions and to reopen saved output after compaction.\n' + ledger;
  return JSON.stringify({hookSpecificOutput: {hookEventName: 'SessionStart', additionalContext:
    'Minions references from before compaction, rebuilt from the local transcript (newest first). ' +
    'Use follow_up with a delegationId and turn to ask a related question; read a capture file to recover saved output.\n' + ledger}});
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)).toLowerCase() === path.resolve(process.argv[1]).toLowerCase()) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { raw += chunk; });
  process.stdin.on('end', async () => {
    try { const out = await hookOutput(JSON.parse(raw)); if (out) process.stdout.write(out + '\n'); } catch {}
  });
}

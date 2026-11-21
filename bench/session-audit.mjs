// Audits a long Codex Desktop rollout: per-day requests, average context per request, raw tool output
// entering the context, free-worker invocations (script runners or free-sidekick MCP), native subagents.
// Usage: node bench/session-audit.mjs <rollout.jsonl> [out.json]
import {createReadStream, writeFileSync} from 'node:fs';
import readline from 'node:readline';
const [file, outFile] = process.argv.slice(2);
const days = {};
const bucket = d => days[d] ??= {requests: 0, contextSum: 0, outputTokens: 0, toolOutputChars: 0, bigOutputs: 0,
  freeWorkerRuns: 0, freeWorkerOutputChars: 0, sidekickMcp: 0, nativeSpawns: 0, compactions: 0, tasks: 0};
const workerPattern = /Invoke-FreeRouterWorkers|Invoke-OpenCodeWorkers|Invoke-NvidiaNim|free-sidekick/;
const calls = new Map();
const rl = readline.createInterface({input: createReadStream(file), crlfDelay: Infinity});
for await (const line of rl) {
  let e; try { e = JSON.parse(line); } catch { continue; }
  const b = bucket((e.timestamp ?? '').slice(0, 10) || 'unknown');
  const p = e.payload ?? {};
  if (e.type === 'event_msg' && p.type === 'token_count' && p.info?.last_token_usage) {
    b.requests++; b.contextSum += p.info.last_token_usage.input_tokens ?? 0; b.outputTokens += p.info.last_token_usage.output_tokens ?? 0;
  }
  if (e.type === 'event_msg' && p.type === 'task_started') b.tasks++;
  if (e.type === 'compacted') b.compactions++;
  if (e.type === 'response_item' && (p.type === 'custom_tool_call' || p.type === 'function_call')) {
    const text = (p.input ?? '') + (p.arguments ?? '');
    const worker = workerPattern.test(text) || /sidekick/i.test(p.namespace ?? '');
    calls.set(p.call_id, {name: p.name, worker});
    if (worker) b.freeWorkerRuns++;
    if (/sidekick/i.test(p.namespace ?? '') || /free.?sidekick/i.test(p.name ?? '')) b.sidekickMcp++;
    if (p.name === 'spawn_agent') b.nativeSpawns++;
  }
  if (e.type === 'response_item' && (p.type === 'custom_tool_call_output' || p.type === 'function_call_output')) {
    const out = Array.isArray(p.output) ? p.output.map(x => x.text ?? '').join('') : typeof p.output === 'string' ? p.output : JSON.stringify(p.output ?? '');
    b.toolOutputChars += out.length;
    if (out.length > 20000) b.bigOutputs++;
    if (calls.get(p.call_id)?.worker) b.freeWorkerOutputChars += out.length;
  }
}
const rows = Object.entries(days).filter(([, v]) => v.requests).sort();
if (outFile) writeFileSync(outFile, JSON.stringify(Object.fromEntries(rows), null, 2));
console.log('day         tasks reqs  avgCtx  billedIn(M) toolOut(MB) >20KB  freeWorkerRuns workerOut(KB) spawn compact');
for (const [d, v] of rows)
  console.log(`${d} ${String(v.tasks).padStart(5)} ${String(v.requests).padStart(5)} ${String(Math.round(v.contextSum / v.requests / 1000) + 'K').padStart(7)} ` +
    `${(v.contextSum / 1e6).toFixed(1).padStart(10)} ${(v.toolOutputChars / 1e6).toFixed(2).padStart(10)} ${String(v.bigOutputs).padStart(6)} ` +
    `${String(v.freeWorkerRuns).padStart(14)} ${String(Math.round(v.freeWorkerOutputChars / 1024)).padStart(13)} ${String(v.nativeSpawns).padStart(5)} ${String(v.compactions).padStart(7)}`);

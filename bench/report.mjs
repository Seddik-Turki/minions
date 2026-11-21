// Combines run metrics with SWE-bench harness verdicts into bench/RESULTS.md.
import {readdirSync, readFileSync, existsSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const bench = path.dirname(fileURLToPath(import.meta.url));
const runsDir = path.join(bench, 'runs');
const verdicts = {};
// Harness writes <model_name>.<run_id>.json in the directory it ran from.
for (const f of readdirSync(bench).filter(f => /^(claude|codex)-(native|free)(-[\w-]+)?\..+\.json$/.test(f))) {
  const r = JSON.parse(readFileSync(path.join(bench, f), 'utf8'));
  const arm = f.split('.')[0];
  verdicts[arm] ??= {};
  for (const id of r.resolved_ids ?? []) verdicts[arm][id] = 'resolved';
  for (const id of [...(r.unresolved_ids ?? []), ...(r.error_ids ?? []), ...(r.empty_patch_ids ?? [])]) verdicts[arm][id] ??= 'unresolved';
}
const rows = [];
for (const arm of existsSync(runsDir) ? readdirSync(runsDir) : []) for (const id of readdirSync(path.join(runsDir, arm))) {
  const file = path.join(runsDir, arm, id, 'metrics.json');
  if (existsSync(file)) rows.push({...JSON.parse(readFileSync(file, 'utf8')), verdict: verdicts[arm]?.[id] ?? 'not graded'});
}
const fmt = n => n === null || n === undefined ? '-' : Number(n).toLocaleString('en-US');
const parentTokens = r => r.host === 'claude' ? r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens
  : r.inputTokens + r.outputTokens; // Codex input_tokens already include cached tokens
const lines = ['# Free Sidekick on a SWE-bench Verified subset', '',
  `Generated ${new Date().toISOString()}. One run per task and arm; treat differences as indicative, not significant.`, '',
  'Parent tokens = everything the paid model processed (Claude: input + cache reads + cache writes + output; Codex: input incl. cached + output). Claude cost is the CLI\'s API-equivalent `total_cost_usd`; it depends on prompt-cache state, so compare tokens too.', '',
  '| Task | Subset | Host | Arm | Verdict | Parent tokens | Cache writes | Cost (USD) | Wall time | Tool calls | Sidekick calls | Native subagents | Worker tokens |',
  '|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|'];
for (const r of rows.sort((a, b) => a.instance_id.localeCompare(b.instance_id) || a.host.localeCompare(b.host) || a.arm.localeCompare(b.arm)))
  lines.push(`| ${r.instance_id} | ${r.subset ?? 'easy'} | ${r.host} | ${r.arm} | ${r.verdict} | ${fmt(parentTokens(r))} | ${r.host === 'claude' ? fmt(r.cacheWriteTokens) : '-'} | ${r.costUsd != null ? '$' + r.costUsd.toFixed(2) : '-'} | ${Math.round(r.wallMs / 1000)} s | ${r.toolCalls} | ${r.sidekickCalls} | ${r.nativeSubagents} | ${fmt((r.workerInputTokens ?? 0) + (r.workerOutputTokens ?? 0))} |`);
lines.push('', '## Totals by host and arm', '', '| Subset | Host | Arm | Resolved | Parent tokens | Cost (USD) | Wall time | Sidekick calls | Worker tokens |', '|---|---|---|---:|---:|---:|---:|---:|---:|');
const groups = {};
for (const r of rows) (groups[`${r.subset ?? 'easy'}|${r.host}|${r.arm}`] ??= []).push(r);
for (const [key, list] of Object.entries(groups).sort()) {
  const [s, h, a] = key.split('|');
  const sum = f => list.reduce((t, r) => t + (f(r) ?? 0), 0);
  lines.push(`| ${s} | ${h} | ${a} | ${list.filter(r => r.verdict === 'resolved').length}/${list.length} | ${fmt(sum(parentTokens))} | ${h === 'claude' ? '$' + sum(r => r.costUsd).toFixed(2) : '-'} | ${Math.round(sum(r => r.wallMs) / 60000)} min | ${sum(r => r.sidekickCalls)} | ${fmt(sum(r => (r.workerInputTokens ?? 0) + (r.workerOutputTokens ?? 0)))} |`);
}
writeFileSync(path.join(bench, 'RESULTS.md'), lines.join('\n') + '\n');
console.log(lines.join('\n'));

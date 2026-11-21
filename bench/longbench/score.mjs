// Aggregates LongBench v2 runs into bench/longbench/RESULTS.md.
import {readdirSync, readFileSync, existsSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const rows = [];
for (const label of readdirSync(path.join(here, 'runs'))) for (const id of readdirSync(path.join(here, 'runs', label))) {
  const f = path.join(here, 'runs', label, id, 'metrics.json');
  if (existsSync(f)) rows.push(JSON.parse(readFileSync(f, 'utf8')));
}
const K = n => n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : Math.round(n / 1000) + 'K';
const order = new Proxy({native: 0, free: 1, explicit: 2, 'free-v2': 3, 'explicit-v2': 4}, {get: (o, k) => o[k] ?? 9});
const groups = {};
for (const r of rows) (groups[`${r.host}|${r.arm}`] ??= []).push(r);
const lines = ['# LongBench v2 subset: Free Sidekick on Claude Code and Codex', '',
  `${new Set(rows.map(r => r.id)).size} questions (4 code repositories, 4 long tables, 4 academic papers; 230-920 KB documents). One run per question and arm.`,
  'Parent tokens = what the paid model processed (Claude: input + cache reads/writes + output; Codex: input incl. cached + output). Claude cost = CLI `total_cost_usd` (API-equivalent).', '',
  '| Host | Arm | Correct | Parent tokens | Cost | Avg time | Sidekick calls | Worker tokens (free) |', '|---|---|---:|---:|---:|---:|---:|---:|'];
for (const [key, list] of Object.entries(groups).sort((a, b) => a[0].split('|')[0].localeCompare(b[0].split('|')[0]) || order[a[0].split('|')[1]] - order[b[0].split('|')[1]])) {
  const [host, arm] = key.split('|');
  const sum = f => list.reduce((t, r) => t + (f(r) ?? 0), 0);
  lines.push(`| ${host} | ${arm} | ${list.filter(r => r.correct).length}/${list.length} | ${K(sum(r => r.parentTokens))} | ${host === 'claude' ? '$' + sum(r => r.costUsd).toFixed(2) : '-'} | ${Math.round(sum(r => r.wallMs) / list.length / 1000)} s | ${sum(r => r.sidekickCalls)} | ${K(sum(r => r.workerTokens))} |`);
}
lines.push('', '## Per question', '', '| Question | Domain | Host | Arm | Answer / gold | Parent tokens | Cost | Sidekick calls |', '|---|---|---|---|---|---:|---:|---:|');
for (const r of rows.sort((a, b) => a.id.localeCompare(b.id) || a.host.localeCompare(b.host) || order[a.arm] - order[b.arm]))
  lines.push(`| ${r.id.slice(-6)} | ${r.domain.split(' ')[0]} | ${r.host} | ${r.arm} | ${r.answer ?? '-'} / ${r.gold} ${r.correct ? 'OK' : 'X'} | ${K(r.parentTokens)} | ${r.costUsd != null ? '$' + r.costUsd.toFixed(2) : '-'} | ${r.sidekickCalls} |`);
writeFileSync(path.join(here, 'RESULTS.md'), lines.join('\n') + '\n');
console.log(lines.slice(0, 12).join('\n'));

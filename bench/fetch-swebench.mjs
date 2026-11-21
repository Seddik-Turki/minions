// Downloads SWE-bench Verified metadata (public dataset) into bench/swebench-verified.json.
import {writeFileSync, mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const rows = [];
for (let offset = 0; offset < 500; offset += 100) {
  const url = `https://datasets-server.huggingface.co/rows?dataset=princeton-nlp%2FSWE-bench_Verified&config=default&split=test&offset=${offset}&length=100`;
  const response = await fetch(url, {signal: AbortSignal.timeout(60000)});
  if (!response.ok) throw Error(`HTTP ${response.status} for offset ${offset}`);
  const body = await response.json();
  rows.push(...body.rows.map(r => r.row));
  if (body.rows.length < 100) break;
}
mkdirSync(here, {recursive: true});
writeFileSync(path.join(here, 'swebench-verified.json'), JSON.stringify(rows));
const byRepo = {};
for (const r of rows) {
  const key = `${r.repo} [${r.difficulty}]`;
  byRepo[key] = (byRepo[key] ?? 0) + 1;
}
console.log(rows.length, 'tasks');
console.log(Object.entries(byRepo).sort().map(([k, v]) => `${k}: ${v}`).join('\n'));

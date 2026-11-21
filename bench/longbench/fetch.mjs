// Downloads LongBench v2 metadata (and contexts) into bench/longbench/data.jsonl and prints the distribution.
import {writeFileSync, mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
mkdirSync(here, {recursive: true});
const rows = [];
for (let offset = 0; offset < 600; offset += 25) {
  const url = `https://datasets-server.huggingface.co/rows?dataset=THUDM%2FLongBench-v2&config=default&split=train&offset=${offset}&length=25`;
  let body;
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(url, {signal: AbortSignal.timeout(120000)});
    if (r.ok) { body = await r.json(); break; }
    await new Promise(res => setTimeout(res, 3000 * (attempt + 1)));
  }
  if (!body) throw Error('failed at offset ' + offset);
  rows.push(...body.rows.map(r => r.row));
  if (body.rows.length < 25) break;
}
writeFileSync(path.join(here, 'data.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
const count = {};
for (const r of rows) { const k = `${r.domain} | ${r.length} | ${r.difficulty}`; count[k] = (count[k] ?? 0) + 1; }
console.log(rows.length, 'questions; fields:', Object.keys(rows[0]).join(','));
console.log(Object.entries(count).sort().map(([k, v]) => `${k}: ${v}`).join('\n'));

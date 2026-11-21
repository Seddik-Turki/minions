// Lists event shapes and tool names in a Codex rollout (to adapt the audit to its schema).
import {createReadStream} from 'node:fs';
import readline from 'node:readline';
const shapes = new Map(), names = new Map(), samples = [];
const rl = readline.createInterface({input: createReadStream(process.argv[2]), crlfDelay: Infinity});
for await (const line of rl) {
  let e; try { e = JSON.parse(line); } catch { continue; }
  const p = e.payload ?? {};
  const key = `${e.type}/${p.type ?? '-'}`;
  shapes.set(key, (shapes.get(key) ?? 0) + 1);
  const n = p.name ?? p.tool ?? p.invocation?.tool;
  if (n) { const k = `${key}:${p.namespace ?? p.invocation?.server ?? ''}:${n}`; names.set(k, (names.get(k) ?? 0) + 1); }
  if (/sidekick/i.test(line) && samples.length < 4 && line.length < 4000) samples.push(line.slice(0, 700));
}
console.log([...shapes].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v}\t${k}`).join('\n'));
console.log('--- tool names');
console.log([...names].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => `${v}\t${k}`).join('\n'));
console.log('--- sidekick samples');
console.log(samples.join('\n\n'));

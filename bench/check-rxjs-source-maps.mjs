import {readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(process.argv[2] ?? '.');
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
assert.equal(manifest.name, 'rxjs');
assert.equal(manifest.version, '7.8.2');
function* files(dir) {
  for (const entry of readdirSync(dir, {withFileTypes:true})) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(file);
    else if (entry.isFile()) yield file;
  }
}
const inventory = new Set(files(root));
const sources = new Set();
const rows = [];
const counts = {};
const examples = [];
const relative = file => path.relative(root, file).split(path.sep).join('/');
function discrepancy(kind, from, target) {
  counts[kind] = (counts[kind] ?? 0) + 1;
  if (examples.length < 20) examples.push({kind, from:relative(from), target:relative(target)});
}
for (const format of ['cjs','esm','esm5','types']) {
  const dir = path.join(root, 'dist', format) + path.sep;
  const row = {format, maps:0, linkedOutputs:0, sourceReferences:0, packagedSources:0, embeddedSources:0};
  for (const file of inventory) {
    if (!file.startsWith(dir)) continue;
    if (!file.endsWith('.map')) {
      if (file.endsWith('.js') || file.endsWith('.d.ts')) {
        const tail = readFileSync(file, 'utf8').trimEnd().split(/\r?\n/).at(-1);
        const link = /^\/\/# sourceMappingURL=([^\s:]+)$/.exec(tail);
        if (link) {
          const target = path.resolve(path.dirname(file), link[1]);
          if (!inventory.has(target)) discrepancy('missingMap', file, target);
        }
      }
      continue;
    }
    const map = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(map.version, 3);
    row.maps++;
    const output = path.resolve(path.dirname(file), map.file);
    if (inventory.has(output)) {
      const tail = readFileSync(output, 'utf8').trimEnd().split(/\r?\n/).at(-1);
      if (tail === '//# sourceMappingURL=' + path.basename(file)) row.linkedOutputs++;
      else discrepancy('backlinkMismatch', output, file);
    }
    if (!inventory.has(output)) discrepancy('missingOutput', file, output);
    for (const [index, reference] of map.sources.entries()) {
      row.sourceReferences++;
      const target = path.resolve(path.dirname(file), map.sourceRoot || '.', reference);
      if (inventory.has(target)) { row.packagedSources++; sources.add(target); }
      else discrepancy('missingPackagedSource', file, target);
      if (typeof map.sourcesContent?.[index] === 'string') row.embeddedSources++;
    }
  }
  assert.ok(row.maps > 0);
  rows.push(row);
}
console.log(JSON.stringify({rows, distinctPackagedSources:sources.size, discrepancyCounts:counts, examples}, null, 2));

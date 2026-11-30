import {execFileSync} from 'node:child_process';

const [root] = process.argv.slice(2);
if (!root) throw Error('Pass a python/peps checkout.');
const git = (...args) => execFileSync('git', ['-C', root, ...args], {encoding:'utf8'});
const revision = git('rev-parse', 'HEAD').trim();
const files = git('ls-tree', '--name-only', revision + ':peps').trimEnd().split(/\r?\n/)
  .filter(file => /^pep-\d{4}\.rst$/.test(file));
const candidates = git('grep', '-liE', '^(Replaces|Superseded-By):', revision, '--',
  ':(top,glob)peps/pep-[0-9][0-9][0-9][0-9].rst').trimEnd().split(/\r?\n/);
const edges = new Map();
for (const object of candidates) {
  const file = object.slice(object.indexOf(':') + 1);
  const id = Number(/pep-(\d+)\.rst$/.exec(file)[1]);
  const header = git('show', object).split(/\r?\n\r?\n/, 1)[0];
  const lines = header.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = /^(Replaces|Superseded-By):\s*(.*)$/i.exec(lines[i]);
    if (!match) continue;
    const line = i + 1;
    let value = match[2];
    while (/^[ \t]/.test(lines[i + 1] ?? '')) value += ' ' + lines[++i].trim();
    if (!/^\d+(?:\s*,\s*\d+)*$/.test(value.trim())) throw Error('Unexpected value in ' + file + ':' + line);
    const outgoing = match[1].toLowerCase() === 'superseded-by';
    for (const number of value.split(',').map(Number)) {
      const [older, newer] = outgoing ? [id, number] : [number, id];
      const key = older + '-' + newer;
      const edge = edges.get(key) ?? {older, newer};
      edge[outgoing ? 'supersededByLine' : 'replacesLine'] = line;
      edges.set(key, edge);
    }
  }
}
const links = [...edges.values()].sort((a,b) => a.older-b.older || a.newer-b.newer);
const reciprocal = links.filter(edge => edge.supersededByLine && edge.replacesLine).length;
console.log(JSON.stringify({revision, documents:files.length, pairs:links.length, reciprocal,
  oneSided:links.length-reciprocal, links}, null, 2));

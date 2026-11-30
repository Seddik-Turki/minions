import {execFileSync} from 'node:child_process';

const root = process.argv[2];
if (!root) throw Error('Pass a checkout of json-schema-org/JSON-Schema-Test-Suite.');
const git = (...args) => execFileSync('git', ['-C', root, ...args], {encoding:'utf8'});
const revision = git('rev-parse', 'HEAD').trim();
const directory = 'validation/tests';
const files = git('ls-tree', '--name-only', revision + ':' + directory).trimEnd().split(/\r?\n/)
  .filter(name => name.endsWith('.json'));

function compatible(expression, draft) {
  let applies = true;
  for (const constraint of expression.split(',')) {
    const match = /^(<=|=)?(\d+)$/.exec(constraint.trim());
    if (!match) throw Error('Unknown compatibility syntax: ' + constraint);
    const version = Number(match[2]);
    applies = match[1] === '=' ? draft === version : match[1] === '<=' ? draft <= version : draft >= version;
    if (draft <= version) break;
  }
  return applies;
}

// Sort object keys without changing array order. Preserve numeric literals as
// written so a rounded JavaScript number cannot create a spurious match.
class NumericLiteral { constructor(text) { this.text = text; } }
function key(value) {
  if (value instanceof NumericLiteral) return ['number', value.text];
  if (Array.isArray(value)) return ['array', value.map(key)];
  if (value && typeof value === 'object') return ['object', Object.keys(value).sort().map(k => [k,key(value[k])])];
  return value;
}
const groups = new Map();
let cases = 0;
for (const file of files) {
  const source = git('show', revision + ':' + directory + '/' + file);
  const document = JSON.parse(source, (_, v, ctx) => typeof v === 'number' ? new NumericLiteral(ctx.source) : v);
  for (const [i, group] of document.tests.entries()) {
    if (group.tags?.length || group.registry || JSON.stringify(group.schema).includes('"$ref"')) continue;
    for (const [j, item] of group.tests.entries()) {
      if (typeof item.valid !== 'boolean') continue;
      cases++;
      const id = JSON.stringify([key(group.schema),key(item.data)]);
      const rows = groups.get(id) ?? [[],[]];
      for (const [index,draft] of [2019,2020].entries()) {
        if (compatible(group.compatibility ?? '0',draft)) rows[index].push({file,group:i,test:j,valid:item.valid});
      }
      groups.set(id,rows);
    }
  }
}
const changes = [];
const pairs = process.argv[3] === '--pairs' ? [] : undefined;
let comparable = 0, ambiguous = 0;
for (const [older,newer] of groups.values()) {
  if (!older.length || !newer.length) continue;
  if ([older,newer].some(rows => new Set(rows.map(row=>row.valid)).size > 1)) { ambiguous++; continue; }
  comparable++;
  pairs?.push({older:older[0],newer:newer[0]});
  if (older[0].valid !== newer[0].valid) changes.push({older:older[0],newer:newer[0]});
}
console.log(JSON.stringify({revision,files:files.length,cases,comparable,ambiguous,changes,pairs},null,2));

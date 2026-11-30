import {spawnSync} from 'node:child_process';

const [root, option, pep, ...extra] = process.argv.slice(2);
const filterPep = option === '--pep' && /^\d{1,4}$/.test(pep ?? '');
if (!root || extra.length || !(filterPep || (!pep && (!option || option === '--locations')))) {
  throw Error('Usage: node bench/survey-pep-decisions.mjs PEP_CHECKOUT [--locations | --pep NUMBER]');
}

function git(args, allowNoMatches = false) {
  const result = spawnSync('git', ['-C', root, ...args], {encoding:'utf8'});
  if (result.error) throw result.error;
  if (result.status === 1 && allowNoMatches && !result.stderr) return '';
  if (result.status !== 0) throw Error(result.stderr || 'Git command failed');
  return result.stdout;
}

const revision = git(['rev-parse', 'HEAD']).trim();
const files = git(['ls-tree', '--name-only', revision + ':peps']).trimEnd().split(/\r?\n/)
  .filter(file => /^pep-\d{4}\.rst$/.test(file));
const target = filterPep ? 'pep-' + pep.padStart(4, '0') + '.rst' : undefined;
if (target && !files.includes(target)) throw Error('No numbered PEP file named ' + target);

// Read the commit rather than local edits so the links reproduce the lines we counted.
const pathspec = target ? 'peps/' + target : ':(top,glob)peps/pep-[0-9][0-9][0-9][0-9].rst';
const output = git(['grep', '--no-color', '--no-heading', '-n', '-i', '-A1', '-E',
  '^Rejected (ideas|alternatives|options|proposals)[[:space:]]*$', revision, '--', pathspec], true);
const lines = output.split(/\r?\n/);
const locations = [];
const headings = {};
const documents = new Set();
for (let i = 0; i + 1 < lines.length; i++) {
  const match = /^[0-9a-f]+:(peps\/pep-\d{4}\.rst):(\d+):(.+)$/.exec(lines[i]);
  if (!match) continue;
  const [, file, number, title] = match;
  const line = Number(number);
  const prefix = revision + ':' + file + '-' + (line + 1) + '-';
  if (!lines[i + 1].startsWith(prefix) || !/^([=~*-])\1{3,}$/.test(lines[i + 1].slice(prefix.length).trimEnd())) continue;
  const heading = title.trimEnd().toLowerCase();
  headings[heading] = (headings[heading] ?? 0) + 1;
  documents.add(file);
  locations.push({file, line, title:title.trimEnd(), url:'https://github.com/python/peps/blob/' + revision + '/' + file + '#L' + line});
}
const result = {revision, documents:target ? 1 : files.length, matchedDocuments:documents.size, headings};
if (option) result.locations = locations;
console.log(JSON.stringify(result, null, 2));

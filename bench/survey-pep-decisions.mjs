import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const root = process.argv[2];
if (!root) throw Error('Pass the path to a checkout of python/peps.');
const directory = path.join(root, 'peps');
const files = (await readdir(directory)).filter(name => /^pep-\d{4}\.rst$/.test(name));
const headings = {};
let matchedDocuments = 0;
for (const file of files) {
  const lines = (await readFile(path.join(directory, file), 'utf8')).split(/\r?\n/);
  let matched = false;
  for (let i = 0; i + 1 < lines.length; i++) {
    const heading = lines[i].trimEnd().toLowerCase();
    if (!/^rejected (ideas|alternatives|options|proposals)$/.test(heading)) continue;
    if (!/^([=~*-])\1{3,}$/.test(lines[i + 1].trimEnd())) continue;
    headings[heading] = (headings[heading] ?? 0) + 1;
    matched = true;
  }
  if (matched) matchedDocuments++;
}
const revision = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim();
console.log(JSON.stringify({revision, documents:files.length, matchedDocuments, headings}, null, 2));

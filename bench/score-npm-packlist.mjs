import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execSync} from 'node:child_process';
import assert from 'node:assert/strict';

const receipt = JSON.parse(readFileSync(new URL('./receipts/npm-packlist.json', import.meta.url)));
const root = mkdtempSync(path.join(tmpdir(), 'minions-packlist-'));
try {
  const fixture = receipt.fixture;
  writeFileSync(path.join(root,'package.json'), JSON.stringify(fixture.manifest));
  for (const [name, text] of Object.entries(fixture.files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), {recursive:true});
    writeFileSync(file, text);
  }
  const list = () => {
    const output = execSync('npm pack --dry-run --ignore-scripts --offline --json', {cwd:root,encoding:'utf8'});
    return JSON.parse(output)[0].files.map(file => file.path).sort();
  };
  const paths = list();
  writeFileSync(path.join(root,receipt.controlFile),'ordinary dotfile');
  assert.deepEqual(list(), [...paths,receipt.controlFile].sort());
  if (process.argv.includes('--expected')) console.log(JSON.stringify(paths));
  else {
    assert.deepEqual(paths, receipt.expected);
    console.log(paths.length + ' package paths reproduced');
  }
} finally {
  rmSync(root,{recursive:true,force:true});
}


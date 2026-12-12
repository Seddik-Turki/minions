import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

// npm supplies the path to its own CLI when running a package script or npm exec.
// An explicit path also works from an unrelated checkout.
const npmCli = process.argv[2] || process.env.npm_execpath;
if (!npmCli) throw Error('Run npm --prefix demo/npm-pack-review run replay or supply the path to npm-cli.js.');
const root = mkdtempSync(path.join(tmpdir(), 'minions-pack-review-'));
const npm = (cwd, ...args) => execFileSync(process.execPath, [npmCli, ...args], {cwd, encoding:'utf8'});
try {
  for (const [revision, files] of [['before',['lib']], ['after',['bin']]]) {
    const source = path.join(root, revision);
    const consumer = path.join(root, revision+'-consumer');
    mkdirSync(consumer);
    for (const folder of ['bin','lib']) mkdirSync(path.join(source,folder), {recursive:true});
    const manifest = {name:'fixture-pack-review', version:'1.0.0', bin:{greet:'bin/greet.mjs'}, files};
    writeFileSync(path.join(source,'package.json'), JSON.stringify(manifest));
    writeFileSync(path.join(source,'bin/greet.mjs'), "#!/usr/bin/env node\nimport {greet} from '../lib/message.mjs';\nconsole.log(greet);\n");
    writeFileSync(path.join(source,'lib/message.mjs'), "export const greet = 'hello';\n");
    const sourceOutput = execFileSync(process.execPath,['bin/greet.mjs'],{cwd:source,encoding:'utf8'}).trim();
    assert.equal(sourceOutput,'hello');

    const [packed] = JSON.parse(npm(source,'pack','--offline','--ignore-scripts','--json'));
    const paths = packed.files.map(file => file.path);
    assert.ok(paths.includes('bin/greet.mjs'));
    assert.equal(paths.includes('lib/message.mjs'), revision==='before');
    writeFileSync(path.join(consumer,'package.json'),'{"name":"fixture-consumer","private":true}');
    npm(consumer,'install','--offline','--ignore-scripts','--no-audit','--no-fund',path.join(source,packed.filename));
    const installed = path.join(consumer,'node_modules',manifest.name);
    const {bin} = JSON.parse(readFileSync(path.join(installed,'package.json'),'utf8'));
    const result = spawnSync(process.execPath,[path.join(installed,bin.greet)],{cwd:consumer,encoding:'utf8'});
    if (revision==='before') {
      assert.equal(result.status,0,result.stderr);
      assert.equal(result.stdout.trim(),'hello');
    } else {
      assert.equal(result.status,1,result.stderr);
      assert.match(result.stderr,/ERR_MODULE_NOT_FOUND/);
      assert.match(result.stderr,/message\.mjs/);
    }
    console.log(JSON.stringify({revision,files,paths,sourceOutput,installedExit:result.status,
      installedResult:revision==='before'?'hello':'ERR_MODULE_NOT_FOUND for lib/message.mjs'}));
  }
} finally {
  rmSync(root,{recursive:true,force:true});
}

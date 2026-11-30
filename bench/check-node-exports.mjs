import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const exportsMap = {
  ".": {
    "node": "./common.cjs",
    "import": "./esm.mjs",
    "require": "./cjs.cjs"
  },
  "./mode": {
    "development": {
      "import": "./dev.mjs"
    },
    "require": "./cjs.cjs",
    "default": "./fallback.cjs"
  },
  "./feature": {
    "development": null,
    "default": "./feature.cjs"
  }
};
const root = mkdtempSync(path.join(tmpdir(), 'minions-exports-'));
try {
  const pkg = path.join(root, 'node_modules', 'fixture');
  mkdirSync(pkg, {recursive:true});
  writeFileSync(path.join(pkg,'package.json'), JSON.stringify({name:'fixture', exports:exportsMap}));
  for (const file of ['common.cjs','esm.mjs','cjs.cjs','dev.mjs','fallback.cjs','feature.cjs']) {
    const statement = file.endsWith('.mjs') ? 'export default ' : 'module.exports = ';
    writeFileSync(path.join(pkg,file), statement + JSON.stringify('./' + file));
  }
  const result = {};
  for (const key of Object.keys(exportsMap)) {
    const specifier = JSON.stringify('fixture' + key.slice(1));
    const row = [];
    for (const development of [false, true]) {
      for (const mode of ['module','commonjs']) {
        const expression = mode === 'module' ? '(await import(' + specifier + ')).default' : 'require(' + specifier + ')';
        const probe = 'try { console.log(' + expression + ') } catch (e) { console.log(e.code) }';
        const args = development ? ['--conditions=development'] : [];
        row.push(execFileSync(process.execPath, [...args, '--input-type=' + mode, '-e', probe],
          {cwd:root, env:{...process.env, NODE_OPTIONS:''}, encoding:'utf8'}).trim());
      }
    }
    result[key] = row;
  }
  console.log(JSON.stringify({node:process.version, result}, null, 2));
  assert.deepEqual(result, {
    '.':Array(4).fill('./common.cjs'),
    './mode':['./fallback.cjs','./cjs.cjs','./dev.mjs','./cjs.cjs'],
    './feature':['./feature.cjs','./feature.cjs','ERR_PACKAGE_PATH_NOT_EXPORTED','ERR_PACKAGE_PATH_NOT_EXPORTED'],
  });
} finally {
  rmSync(root,{recursive:true,force:true});
}

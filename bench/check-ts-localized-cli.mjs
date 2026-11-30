import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const pkg = path.resolve(process.argv[2] ?? '');
const cli = path.join(pkg, 'bin', 'tsc');
const lib = path.join(pkg, 'lib');
assert.equal(JSON.parse(readFileSync(path.join(pkg, 'package.json'))).version, '5.9.3');
const locales = readdirSync(lib).filter(name => existsSync(path.join(lib, name, 'diagnosticMessages.generated.json')));
assert.equal(locales.length, 13);
const workspace = mkdtempSync(path.join(tmpdir(), 'minions-ts-locales-'));
function compile(locale, flags, expected) {
  const run = spawnSync(process.execPath, [cli, '--locale', locale, '--pretty', 'false',
    '--noEmit', '--skipLibCheck', ...flags, 'main.ts'], {cwd:workspace, encoding:'utf8'});
  if (run.error) throw run.error;
  assert.ok([1, 2].includes(run.status), run.stderr);
  const messages = new Map();
  for (const match of run.stdout.matchAll(/error TS(\d+): ([^\r\n]+)/g)) {
    messages.set(Number(match[1]), match[2]);
  }
  for (const code of expected) assert.ok(messages.has(code), locale + ' missing TS' + code + '\n' + run.stdout);
  return messages;
}
try {
  writeFileSync(path.join(workspace, 'package.json'), '{"type":"commonjs"}');
  writeFileSync(path.join(workspace, 'shared.cts'), "export const n = 1;\n");
  writeFileSync(path.join(workspace, 'explicit.cts'), "import {n} from './shared.cjs';\nconsole.log(n);\nconst bad: number = 'x';\n");
  writeFileSync(path.join(workspace, 'main.ts'), "import './explicit.cjs';\nimport {n} from './shared.cjs';\nconsole.log(n);\n");
  const modes = [
    {flags:['--module','node16','--verbatimModuleSyntax'], codes:[1286,1295]},
    {flags:['--module','preserve','--isolatedModules'], codes:[1293]},
  ];
  for (const {flags, codes} of modes) {
    const baseline = compile('en', flags, [...codes, 2322]);
    for (const locale of locales) {
      const messages = compile(locale, flags, [...codes, 2322]);
      for (const code of codes) assert.equal(messages.get(code), baseline.get(code), locale + ' TS' + code);
      assert.notEqual(messages.get(2322), baseline.get(2322), locale + ' TS2322');
    }
    console.log(JSON.stringify({codes, locales, control:2322}));
  }
} finally {
  rmSync(workspace, {recursive:true, force:true});
}

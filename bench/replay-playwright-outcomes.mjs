import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

if (process.argv.length !== 3) throw Error('Pass the installed @playwright/test package directory');
const pkg = resolve(process.argv[2]);
const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
assert.equal(manifest.name, '@playwright/test');
assert.equal(manifest.version, '1.56.1');

const dir = mkdtempSync(join(tmpdir(), 'minions-playwright-'));
function run(label, flags, exitCode, counts) {
  const output = join(dir, label + '.json');
  const result = spawnSync(process.execPath, [
    join(pkg, 'cli.js'), 'test', '--workers=1', '--retries=1', '--reporter=json', ...flags,
  ], {
    cwd: dir, env: {...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: output},
    stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', timeout: 90000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, exitCode, result.stderr);
  const raw = readFileSync(output);
  const {stats, suites, errors} = JSON.parse(raw);
  assert.deepEqual(errors, []);
  assert.deepEqual([stats.expected, stats.unexpected, stats.flaky, stats.skipped], counts);
  const rows = suites.flatMap(suite => suite.specs.flatMap(spec => spec.tests.map(test =>
    [test.projectId, spec.title, test.expectedStatus, test.status, test.results.map(attempt => attempt.status)]
  )));
  assert.equal(rows.length, counts.reduce((sum, n) => sum + n, 0));
  console.log(JSON.stringify({label, exitCode: result.status, cases: rows.length, reportBytes: raw.length}));
  return rows;
}

try {
  const fixture = [
    'const {test, expect} = require(' + JSON.stringify(pkg) + ');',
    "for (let i=0; i<128; i++) test('roundtrip '+i, () => console.log('x'.repeat(1024)));",
    "test('legacy', () => {test.fail(); expect(1).toBe(2)});",
    "test('retry', ({}, info) => expect(info.retry).toBe(1));",
    "test('marker', () => {test.fail(); expect(1).toBe(1)});",
  ];
  writeFileSync(join(dir, 'sample.spec.cjs'), fixture.join('\n'));
  const all = run('with-marker', [], 1, [129, 1, 1, 0]);
  const ordinary = ['--grep-invert', 'marker$'];
  const defaults = run('without-marker', ordinary, 0, [129, 0, 1, 0]);
  const strict = run('fail-on-flaky', [...ordinary, '--fail-on-flaky-tests'], 1, [129, 0, 1, 0]);
  assert.deepEqual(all.slice(-3), [
    ['', 'legacy', 'failed', 'expected', ['failed']],
    ['', 'retry', 'passed', 'flaky', ['failed', 'passed']],
    ['', 'marker', 'failed', 'unexpected', ['passed', 'passed']],
  ]);
  assert.deepEqual(defaults, all.slice(0, -1));
  assert.deepEqual(strict, defaults);

  // Both projects run the same source test. Only the project setting changes its outcome.
  writeFileSync(join(dir, 'matrix.spec.cjs'), [
    fixture[0],
    "test('export', ({}, info) => expect(info.project.name).toBe('desktop'));",
  ].join('\n'));
  for (const projects of [['mobile', 'desktop'], ['desktop', 'mobile']]) {
    const config = {projects: projects.map(name => ({name}))};
    writeFileSync(join(dir, 'playwright.config.cjs'), 'module.exports = ' + JSON.stringify(config));
    const rows = run('matrix-' + projects[0], ['matrix.spec.cjs'], 1, [1, 1, 0, 0]);
    const byProject = Object.fromEntries(rows.map(([project, ...fields]) => [project, fields]));
    assert.deepEqual(byProject, {
      mobile: ['export', 'passed', 'unexpected', ['failed', 'failed']],
      desktop: ['export', 'passed', 'expected', ['passed']],
    });
    const byTitle = Object.fromEntries(rows.map(([project, title, expected, outcome]) => [title, outcome]));
    console.log(JSON.stringify({projectOrder: projects, titleOnly: byTitle}));
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}

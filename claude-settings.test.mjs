import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, writeFile, readFile, symlink, lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {withoutMinions, writeSettings} from './bin/claude-settings.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(root, 'bin', 'free-sidekick.mjs');
const temp = async t => { const dir = await mkdtemp(path.join(tmpdir(), 'minions-hooks-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5})); return dir; };
const cli = (...args) => spawnSync(process.execPath, [bin, 'hooks', 'claude', ...args], {encoding: 'utf8'});
const read = async file => JSON.parse(await readFile(file, 'utf8'));
const scripts = settings => (settings.hooks?.PostToolUse ?? []).flatMap(g => g.hooks.map(h => [h.command, ...(h.args ?? [])].join(' ')));

const existing = {model: 'opus', hooks: {
  PostToolUse: [
    {matcher: 'Write', hooks: [{type: 'command', command: 'prettier --write'}]},
    {matcher: '^(Bash|PowerShell)$', hooks: [{type: 'command', command: 'node "/old/place/free-sidekick/bin/capture-output.mjs"'}]}],
  Stop: [{hooks: [{type: 'command', command: 'say done'}]}]}};

test('preview shows the change and writes nothing', async t => {
  const dir = await temp(t);
  const file = path.join(dir, 'settings.json');
  await writeFile(file, JSON.stringify(existing));
  const run = cli('combined', '--preview', '--settings', file);
  assert.equal(run.status, 0, run.stderr);
  const plan = JSON.parse(run.stdout);
  assert.equal(plan.action, 'install');
  assert.deepEqual(plan.replaced.map(r => r.script), ['capture-output.mjs'], 'the entry from a moved install is replaced');
  assert.equal(plan.next, undefined, 'the full settings are not printed');
  assert.deepEqual(await read(file), existing);
});

test('install replaces Minions entries from any path, keeps other hooks and settings, and is idempotent', async t => {
  const dir = await temp(t);
  const file = path.join(dir, 'settings.json');
  await writeFile(file, JSON.stringify(existing));
  assert.equal(JSON.parse(cli('combined', '--install', '--settings', file).stdout).action, 'installed');
  const after = await read(file);
  assert.equal(after.model, 'opus');
  assert.deepEqual(after.hooks.Stop, existing.hooks.Stop);
  const installed = scripts(after);
  assert.equal(installed[0], 'prettier --write');
  assert.equal(installed.length, 2);
  assert.match(installed[1], /capture-output\.mjs --remind$/);
  assert.doesNotMatch(installed.join('\n'), /old\/place/);
  assert.deepEqual(await read(file + '.minions-backup'), existing);
  assert.equal(JSON.parse(cli('combined', '--install', '--settings', file).stdout).action, 'none');
});

test('capture, remind and combined replace each other so the reminder never runs twice', async t => {
  const dir = await temp(t);
  const file = path.join(dir, 'settings.json');
  cli('combined', '--install', '--settings', file);
  cli('remind', '--install', '--settings', file);
  const installed = scripts(await read(file));
  assert.equal(installed.length, 1);
  assert.match(installed[0], /delegation-reminder\.mjs$/);
});

test('uninstall removes only Minions handlers and drops emptied entries', async t => {
  const dir = await temp(t);
  const file = path.join(dir, 'settings.json');
  await writeFile(file, JSON.stringify(existing));
  assert.equal(JSON.parse(cli('capture', '--uninstall', '--settings', file).stdout).action, 'uninstalled');
  const after = await read(file);
  assert.deepEqual(after.hooks.PostToolUse, [existing.hooks.PostToolUse[0]]);
  assert.deepEqual(after.hooks.Stop, existing.hooks.Stop);
  assert.equal(JSON.parse(cli('capture', '--uninstall', '--settings', file).stdout).action, 'none');
  const empty = path.join(dir, 'only-minions.json');
  await writeFile(empty, JSON.stringify({hooks: {PostToolUse: [existing.hooks.PostToolUse[1]]}}));
  cli('capture', '--uninstall', '--settings', empty);
  assert.deepEqual(await read(empty), {});
});

test('settings that are not valid JSON, or whose hooks are not an object, are never written', async t => {
  const dir = await temp(t);
  for (const text of ['{bad', '{"hooks":[]}', '[]']) {
    const file = path.join(dir, 'settings.json');
    await writeFile(file, text);
    const run = cli('capture', '--install', '--settings', file);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Nothing was changed/);
    assert.equal(await readFile(file, 'utf8'), text);
  }
});

test('invalid flag combinations are refused, and the plain form still only prints', () => {
  for (const args of [['capture', '--install', '--uninstall'], ['capture', '--settings', 'x.json'], ['capture', '--bogus']])
    assert.equal(cli(...args).status, 1, args.join(' '));
  const printed = cli('capture');
  assert.equal(printed.status, 0);
  assert.ok(JSON.parse(printed.stdout).hooks.PostToolUse);
});

test('handler detection covers string commands and command plus args forms, and nothing else', () => {
  const hooks = {PostToolUse: [{matcher: 'x', hooks: [
    {type: 'command', command: 'node C:\\tools\\minions\\bin\\delegation-reminder.mjs'},
    {type: 'command', command: 'node', args: ['/opt/minions/bin/compaction-ledger.mjs']},
    {type: 'command', command: 'node /home/me/my-capture-output.mjs.bak'},
    {type: 'command', command: 'echo capture-output.mjs is great'}]}]};
  const {hooks: kept, removed} = withoutMinions(hooks);
  assert.deepEqual(removed.map(r => r.script), ['delegation-reminder.mjs', 'compaction-ledger.mjs']);
  assert.equal(kept.PostToolUse[0].hooks.length, 2);
});

test('combined, compact and explore install side by side, and each uninstalls on its own', async t => {
  const dir = await temp(t);
  const file = path.join(dir, 'settings.json');
  for (const mode of ['combined', 'compact', 'explore']) assert.equal(JSON.parse(cli(mode, '--install', '--settings', file).stdout).action, 'installed', mode);
  let hooks = (await read(file)).hooks;
  assert.deepEqual(Object.keys(hooks).sort(), ['PostToolUse', 'PreCompact', 'PreToolUse', 'SessionStart']);
  assert.equal(hooks.SessionStart[0].matcher, 'compact');
  assert.equal(hooks.PreToolUse[0].matcher, '^(Agent|Task)$');
  assert.equal(JSON.parse(cli('compact', '--install', '--settings', file).stdout).action, 'none');
  cli('compact', '--uninstall', '--settings', file);
  hooks = (await read(file)).hooks;
  assert.deepEqual(Object.keys(hooks).sort(), ['PostToolUse', 'PreToolUse']);
  cli('explore', '--uninstall', '--settings', file);
  assert.deepEqual(Object.keys((await read(file)).hooks), ['PostToolUse']);
});

test('a reinstall keeps the Minions entry in its place among other tools, so nothing changes', async t => {
  const dir = await temp(t);
  const file = path.join(dir, 'settings.json');
  cli('capture', '--install', '--settings', file);
  const settings = await read(file);
  settings.hooks.PostToolUse.push({matcher: 'Write', hooks: [{type: 'command', command: 'prettier --write'}]});
  await writeFile(file, JSON.stringify(settings));
  assert.equal(JSON.parse(cli('capture', '--install', '--settings', file).stdout).action, 'none');
  cli('combined', '--install', '--settings', file);
  const after = scripts(await read(file));
  assert.match(after[0], /capture-output\.mjs --remind$/);
  assert.equal(after[1], 'prettier --write');
});

test('user hooks that only share a script name are never treated as Minions hooks', () => {
  const user = [
    {type: 'command', command: 'node ~/my-hooks/capture-output.mjs'},
    {type: 'command', command: 'bash /home/me/bin/explore-hint.mjs.sh'},
    {type: 'command', command: 'python3 x.py --log /tmp/bin/compaction-ledger.mjs'},
    {type: 'command', command: 'node', args: ['/home/me/tools/capture-output.mjs']}];
  const ours = {type: 'command', command: process.execPath, args: [path.join(root, 'bin', 'capture-output.mjs'), '--remind']};
  const manual = {type: 'command', command: `node "${path.join(root, 'bin', 'delegation-reminder.mjs')}"`};
  const {hooks, removed} = withoutMinions({PostToolUse: [{matcher: 'x', hooks: [...user, ours, manual]}]});
  assert.equal(removed.length, 2);
  assert.deepEqual(hooks.PostToolUse[0].hooks, user);
});

test('writes keep the pre-Minions original, follow a symlinked settings file and refuse a concurrent edit', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'minions-settings-write-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'settings.json');
  await writeFile(file, '{"model":"opus"}');
  writeSettings(file, {model: 'opus', a: 1}, {source: '{"model":"opus"}'});
  writeSettings(file, {model: 'opus', a: 2}, {source: await readFile(file, 'utf8')});
  assert.equal(await readFile(file + '.minions-original', 'utf8'), '{"model":"opus"}', 'the first backup is never overwritten');
  assert.deepEqual(JSON.parse(await readFile(file + '.minions-backup', 'utf8')), {model: 'opus', a: 1});
  assert.throws(() => writeSettings(file, {x: 1}, {source: '{"stale":true}'}), /changed while Minions was editing/);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {model: 'opus', a: 2}, 'a refused write changes nothing');

  const target = path.join(dir, 'dotfiles-settings.json'), link = path.join(dir, 'linked.json');
  await writeFile(target, '{}');
  try { await symlink(target, link, 'file'); } catch { t.diagnostic('symlinks unavailable here; skipped the link check'); return; }
  writeSettings(link, {theme: 'dark'}, {source: '{}'});
  assert.equal((await lstat(link)).isSymbolicLink(), true, 'the link stays a link');
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), {theme: 'dark'}, 'the change reaches the link target');
});

test('a first write to a settings file that did not exist records that there was no original', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'minions-settings-absent-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'settings.json');
  writeSettings(file, {a: 1}, {source: null});
  writeSettings(file, {a: 2}, {source: await readFile(file, 'utf8')});
  assert.equal(await readFile(file + '.minions-original-absent', 'utf8'), '');
  await assert.rejects(readFile(file + '.minions-original', 'utf8'), 'no original is invented from a later version');
});

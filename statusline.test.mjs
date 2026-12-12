import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, writeFile, readFile, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {existsSync} from 'node:fs';
import {formatSegment, planInstall, install, uninstall, renderStatusLine, settingsKey, previousFile} from './bin/statusline.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(root, 'bin', 'free-sidekick.mjs');
const temp = async t => { const dir = await mkdtemp(path.join(tmpdir(), 'minions-statusline-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5})); return dir; };
const now = () => new Date().toISOString();
const receipt = (sessionId, delegationId, extra = {}) => [
  {time: now(), sessionId, route: 'r', model: 'm', kind: 'route_start', delegationId, turn: 1, platform: 'gemini', ...extra},
  {time: now(), sessionId, route: 'r', model: 'm', delegationId, turn: 1, platform: 'gemini', inputTokens: 1200, outputTokens: 34, usageComplete: true, ...extra}];
const ndjson = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

test('the segment counts only this chat and keeps setup checks out of the delegation count', async t => {
  const dir = await temp(t);
  const memory = path.join(dir, 'observations.ndjson');
  await writeFile(memory, ndjson([...receipt('chat-A', 'setup-1', {purpose: 'setup'}), ...receipt('chat-A', 'work-1'), ...receipt('chat-B', 'work-2'), ...receipt('chat-B', 'work-3')]));
  const render = session => spawnSync(process.execPath, [bin, 'statusline'], {input: JSON.stringify({session_id: session, workspace: {current_dir: dir}}),
    env: {...process.env, SIDEKICK_MEMORY: memory}, encoding: 'utf8'}).stdout.trim();
  assert.equal(render('chat-A'), 'Minions · this chat: 1 delegation · 1.2k worker tokens · 1 setup check');
  assert.equal(render('chat-B'), 'Minions · this chat: 2 delegations · 2.5k worker tokens');
  assert.equal(render('chat-C'), 'Minions · this chat: no delegations yet', 'a new chat in the same project starts at zero');
});

test('rendering never fails the host: bad input, a missing history and no session all print one line', async t => {
  const dir = await temp(t);
  const env = {...process.env, SIDEKICK_MEMORY: path.join(dir, 'absent.ndjson')};
  for (const input of ['', 'not json', '[]', JSON.stringify({workspace: {current_dir: dir}})]) {
    const run = spawnSync(process.execPath, [bin, 'statusline'], {input, env, encoding: 'utf8'});
    assert.equal(run.status, 0);
    assert.equal(run.stdout.trim(), 'Minions · chat not identified');
  }
  const run = spawnSync(process.execPath, [bin, 'statusline'], {input: JSON.stringify({session_id: 's'}), env, encoding: 'utf8'});
  assert.equal(run.stdout.trim(), 'Minions · this chat: no delegations yet');
});

test('formatSegment reports failures and capture bytes kept out of the chat', () => {
  const measured = {delegations: 3, failed: 1, workerInputTokens: 2_400_000, workerOutputTokens: 100_000, captureBytesRemoved: 3 * 1048576, setupChecks: 0};
  assert.equal(formatSegment({measured}), 'Minions · this chat: 3 delegations (1 failed) · 2.5M worker tokens · 3.0 MB kept out');
  assert.equal(formatSegment(null), 'Minions · chat not identified');
});

test('install previews first, wraps an existing status line, is idempotent, and uninstall restores the original', async t => {
  const dir = await temp(t);
  const home = path.join(dir, 'home');
  const settingsFile = path.join(home, '.claude', 'settings.json');
  await mkdir(path.dirname(settingsFile), {recursive: true});
  const original = {model: 'opus', statusLine: {type: 'command', command: 'echo user-line', padding: 1}};
  await writeFile(settingsFile, JSON.stringify(original));

  const plan = planInstall(settingsFile, {home});
  assert.equal(plan.action, 'install');
  assert.equal(plan.wrap, true);
  assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')), original, 'preview writes nothing');

  assert.equal(install(settingsFile, {home}).action, 'installed');
  const installed = JSON.parse(await readFile(settingsFile, 'utf8'));
  assert.equal(installed.model, 'opus', 'other settings are preserved');
  assert.match(installed.statusLine.command, new RegExp('free-sidekick\\.mjs" statusline --wrap ' + settingsKey(settingsFile) + '$'));
  assert.equal(installed.statusLine.padding, 1);
  assert.deepEqual(JSON.parse(await readFile(settingsFile + '.minions-backup', 'utf8')), original);
  assert.equal(install(settingsFile, {home}).action, 'none', 'a second install changes nothing');

  const memory = path.join(dir, 'obs.ndjson');
  await writeFile(memory, ndjson(receipt('chat-A', 'work-1')));
  process.env.SIDEKICK_MEMORY = memory;
  t.after(() => { delete process.env.SIDEKICK_MEMORY; });
  assert.equal(await renderStatusLine(JSON.stringify({session_id: 'chat-A', workspace: {current_dir: dir}}), {wrap: settingsKey(settingsFile), home}),
    'user-line\nMinions · this chat: 1 delegation · 1.2k worker tokens', 'the previous status line output comes first, unchanged');

  assert.equal(uninstall(settingsFile, {home}).action, 'uninstalled');
  assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')), original);
  assert.equal(existsSync(previousFile(home, settingsKey(settingsFile))), false, 'the saved status line is removed after it is restored');
});

test('user and project settings each keep and restore their own status line', async t => {
  const dir = await temp(t);
  const home = path.join(dir, 'home');
  const user = path.join(home, '.claude', 'settings.json'), project = path.join(dir, 'proj', '.claude', 'settings.json');
  await mkdir(path.dirname(user), {recursive: true}); await mkdir(path.dirname(project), {recursive: true});
  const lineA = {type: 'command', command: 'echo A'}, lineB = {type: 'command', command: 'echo B'};
  await writeFile(user, JSON.stringify({statusLine: lineA}));
  await writeFile(project, JSON.stringify({statusLine: lineB}));
  install(user, {home}); install(project, {home});
  process.env.SIDEKICK_MEMORY = path.join(dir, 'absent.ndjson');
  t.after(() => { delete process.env.SIDEKICK_MEMORY; });
  const userCommand = JSON.parse(await readFile(user, 'utf8')).statusLine.command;
  const key = userCommand.match(/--wrap ([a-f0-9]{16})$/)[1];
  assert.match(await renderStatusLine(JSON.stringify({session_id: 's'}), {wrap: key, home}), /^A\n/, 'the user status line still runs A');
  uninstall(user, {home});
  assert.deepEqual(JSON.parse(await readFile(user, 'utf8')).statusLine, lineA);
  uninstall(project, {home});
  assert.deepEqual(JSON.parse(await readFile(project, 'utf8')).statusLine, lineB);
});

test('a status line removed by the user never comes back on a later install and uninstall', async t => {
  const dir = await temp(t);
  const settingsFile = path.join(dir, 'settings.json');
  await writeFile(settingsFile, JSON.stringify({statusLine: {type: 'command', command: 'echo old'}}));
  install(settingsFile, {home: dir}); uninstall(settingsFile, {home: dir});
  await writeFile(settingsFile, JSON.stringify({theme: 'dark'}));
  install(settingsFile, {home: dir}); uninstall(settingsFile, {home: dir});
  assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')), {theme: 'dark'});
});

test('install without an existing status line does not wrap, and uninstall removes the key', async t => {
  const dir = await temp(t);
  const settingsFile = path.join(dir, 'settings.json');
  await writeFile(settingsFile, JSON.stringify({theme: 'dark'}));
  const result = install(settingsFile, {home: dir});
  assert.equal(result.wrap, false);
  assert.doesNotMatch(JSON.parse(await readFile(settingsFile, 'utf8')).statusLine.command, /--wrap/);
  uninstall(settingsFile, {home: dir});
  assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')), {theme: 'dark'});
});

test('an unreadable settings file is left untouched', async t => {
  const dir = await temp(t);
  const settingsFile = path.join(dir, 'settings.json');
  await writeFile(settingsFile, '{bad');
  const run = spawnSync(process.execPath, [bin, 'statusline', 'install', '--settings', settingsFile], {encoding: 'utf8'});
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Nothing was changed/);
  assert.equal(await readFile(settingsFile, 'utf8'), '{bad');
});

test('workspace challenge delegations are recorded with purpose setup, ordinary ones are not', async t => {
  const dir = await temp(t);
  const memory = path.join(dir, 'observations.ndjson');
  const challenge = 'minions-session-0123abcd-0123-4abc-8abc-0123456789ab.txt';
  await writeFile(path.join(dir, challenge), 'Minions workspace check\nmarker\n');
  await writeFile(path.join(dir, 'build.log'), 'ERROR E42\n');
  await writeFile(path.join(dir, 'offline.mjs'), "globalThis.fetch = async () => { throw Error('offline'); };");
  const script = `const {delegate, asSetupCheck} = await import(${JSON.stringify(pathToFileURL(path.join(root, 'worker.mjs')).href)});
const ask = files => delegate({task: 'Read it.', files, onlyRoute: 'groq', nativeFallback: false}).catch(() => {});
await ask([${JSON.stringify(challenge)}]);
await ask(['build.log']);
await asSetupCheck(() => delegate({task: 'Return the code.', terminalOutput: 'code 1', onlyRoute: 'groq', nativeFallback: false}).catch(() => {}));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {cwd: dir, encoding: 'utf8', timeout: 60000,
    env: {...process.env, SIDEKICK_ROOT: dir, SIDEKICK_MEMORY: memory, SIDEKICK_GROQ_FREE_KEY: 'gsk_synthetic', GROQ_API_KEY: 'gsk_synthetic',
      NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'offline.mjs')).href}});
  assert.equal(run.status, 0, run.stderr);
  const rows = (await readFile(memory, 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(row => row.delegationId);
  const ids = [...new Set(rows.map(row => row.delegationId))];
  assert.equal(ids.length, 3, 'each delegation left receipts');
  const purposes = ids.map(id => [...new Set(rows.filter(row => row.delegationId === id).map(row => row.purpose ?? 'work'))]);
  assert.deepEqual(purposes, [['setup'], ['work'], ['setup']]);
});

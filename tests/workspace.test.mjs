import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import readline from 'node:readline';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {resolveWorkspace} from '../src/workspace.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
  '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', ...args], {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});

// A project with one linked worktree inside .claude/worktrees, as Claude Code creates them.
async function project(t) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'minions-worktree-')));
  t.after(() => rm(base, {recursive: true, force: true, maxRetries: 3}));
  const main = path.join(base, 'main project');
  await mkdir(path.join(main, 'packages', 'app'), {recursive: true});
  git(main, 'init', '-q');
  await writeFile(path.join(main, 'notes.txt'), 'header\nmain copy\n');
  await writeFile(path.join(main, 'packages', 'app', 'a.txt'), 'app\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  const linked = path.join(main, '.claude', 'worktrees', 'feature');
  git(main, 'worktree', 'add', '-q', '-b', 'feature', linked);
  await writeFile(path.join(linked, 'notes.txt'), 'header\nworktree copy\n');
  return {base, main, linked};
}

test('a linked worktree of the registered project is accepted from either side', async t => {
  const {main, linked} = await project(t);
  assert.deepEqual(await resolveWorkspace(linked, main), {root: linked, otherWorktrees: false});
  assert.equal((await resolveWorkspace(main, linked)).root, main);
  assert.equal((await resolveWorkspace(main, main)).root, main);
});

test('without a request the registered folder is used and other worktrees are reported', async t => {
  const {base, main} = await project(t);
  assert.deepEqual(await resolveWorkspace(undefined, main), {root: main, otherWorktrees: true});
  const plain = path.join(base, 'plain');
  await mkdir(plain);
  assert.deepEqual(await resolveWorkspace(undefined, plain), {root: plain, otherWorktrees: false});
});

test('unrelated, forged, stale and nested folders are refused', async t => {
  const {base, main, linked} = await project(t);
  const refused = /not this project or one of its Git worktrees/;
  const other = path.join(base, 'other');
  await mkdir(other);
  git(other, 'init', '-q');
  await assert.rejects(resolveWorkspace(other, main), refused);
  // A folder that merely claims to be a worktree is not in the project's own list.
  const forged = path.join(base, 'forged');
  await mkdir(forged);
  await writeFile(path.join(forged, '.git'), await readFile(path.join(linked, '.git')));
  await assert.rejects(resolveWorkspace(forged, main), refused);
  await assert.rejects(resolveWorkspace(path.join(linked, 'packages'), main), refused);
  await assert.rejects(resolveWorkspace(path.join(base, 'missing'), main), refused);
  for (const bad of ['notes', '', 7]) await assert.rejects(resolveWorkspace(bad, main), /absolute path/);
  // Git still lists this worktree, but the folder is now something else.
  await rm(linked, {recursive: true, force: true});
  await mkdir(linked, {recursive: true});
  await assert.rejects(resolveWorkspace(linked, main), refused);
});

test('a registered folder whose Git files point at another repository opens nothing there', async t => {
  const {base, main: victim, linked} = await project(t);
  const gitDir = path.join(victim, '.git');
  const unpacked = async (name, build) => {
    const folder = path.join(base, name);
    await mkdir(folder);
    await build(folder);
    for (const target of [victim, linked])
      await assert.rejects(resolveWorkspace(target, folder), /not this project or one of its Git worktrees/, name);
    assert.deepEqual(await resolveWorkspace(undefined, folder), {root: folder, otherWorktrees: false}, 'the folder itself still works');
  };
  await unpacked('forged-commondir', async folder => {
    git(folder, 'init', '-q');
    await writeFile(path.join(folder, '.git', 'commondir'), gitDir + '\n');
  });
  await unpacked('forged-pointer', async folder => {
    await mkdir(path.join(folder, 'meta'));
    await writeFile(path.join(folder, 'meta', 'commondir'), gitDir + '\n');
    await writeFile(path.join(folder, '.git'), 'gitdir: meta\n');
  });
  await unpacked('direct-pointer', folder => writeFile(path.join(folder, '.git'), 'gitdir: ' + gitDir + '\n'));
});

test('the folder around a bare repository is not a worktree', async t => {
  const {base, main} = await project(t);
  const container = path.join(base, 'container');
  await mkdir(container);
  git(base, 'clone', '-q', '--bare', main, path.join(container, '.git'));
  const [first, second] = ['a', 'b'].map(name => path.join(container, name));
  git(path.join(container, '.git'), 'worktree', 'add', '-q', '-b', 'a', first);
  git(path.join(container, '.git'), 'worktree', 'add', '-q', '-b', 'b', second);
  await assert.rejects(resolveWorkspace(container, first), /not this project/);
  assert.equal((await resolveWorkspace(second, first)).root, second);
  assert.equal((await resolveWorkspace(first, container)).root, first, 'a registered container still reaches its worktrees');
});

test('a network folder is refused without being opened when the project is local', {skip: process.platform !== 'win32'}, async t => {
  const {main} = await project(t);
  for (const share of ['\\\\minions.invalid\\share', '//minions.invalid/share', '\\\\?\\UNC\\minions.invalid\\share'])
    await assert.rejects(resolveWorkspace(share, main), /network folder/);
  const {call} = await serve(t, main);
  const check = await call('verify_workspace', {workspace: '//minions.invalid/share'});
  assert.match(check.content[0].text, /network folder/);
});

test('Git files that name a network folder are never followed', {skip: process.platform !== 'win32'}, async t => {
  const {base} = await project(t);
  const share = '//minions.invalid/share/.git';
  const cases = {
    pointer: folder => writeFile(path.join(folder, '.git'), 'gitdir: ' + share + '\n'),
    commondir: async folder => { git(folder, 'init', '-q'); await writeFile(path.join(folder, '.git', 'commondir'), share + '\n'); },
    worktree: async folder => {
      git(folder, 'init', '-q');
      await mkdir(path.join(folder, '.git', 'worktrees', 'x'), {recursive: true});
      await writeFile(path.join(folder, '.git', 'worktrees', 'x', 'gitdir'), share + '\n');
    }
  };
  const probe = path.join(base, 'probe.mjs');
  await writeFile(probe, `import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
const opened = [];
for (const name of ['realpath', 'stat', 'readFile', 'readdir']) {
  const real = fs[name];
  fs[name] = async (file, ...rest) => { if (/^[\\\\/]{2}/.test(file)) { opened.push(file); throw Error('blocked'); } return real(file, ...rest); };
}
syncBuiltinESMExports();
const {resolveWorkspace} = await import(${JSON.stringify(new URL('../src/workspace.mjs', import.meta.url).href)});
await resolveWorkspace(undefined, process.argv[2]);
console.log(JSON.stringify(opened));`);
  for (const [name, build] of Object.entries(cases)) {
    const folder = path.join(base, 'share-' + name);
    await mkdir(folder);
    await build(folder);
    assert.equal(execFileSync(process.execPath, [probe, folder], {encoding: 'utf8'}).trim(), '[]', name);
  }
});

test('a project registered as a subfolder keeps that scope in the worktree', async t => {
  const {main, linked} = await project(t);
  const registered = path.join(main, 'packages', 'app');
  const scoped = path.join(linked, 'packages', 'app');
  assert.equal((await resolveWorkspace(linked, registered)).root, scoped);
  assert.equal((await resolveWorkspace(scoped, registered)).root, scoped);
  assert.equal((await resolveWorkspace(main, registered)).root, registered, 'the main folder never widens the scope');
});

async function serve(t, main, env = {}) {
  const bin = fileURLToPath(new URL('../bin/free-sidekick.mjs', import.meta.url));
  const stub = path.join(path.dirname(main), 'stub.mjs');
  const calls = path.join(path.dirname(main), 'calls.log');
  await writeFile(stub, `import {appendFileSync} from 'node:fs';
globalThis.fetch = async (url, options) => {
  if (!String(url).endsWith('/chat/completions')) throw Error('offline');
  const body = JSON.parse(options.body);
  appendFileSync(${JSON.stringify(calls)}, options.body + '\\n');
  const read = body.messages.findLast(message => message.role === 'tool');
  const text = read?.content.match(/2: ([^\\n"\\\\]+)/)?.[1];
  const message = read ? {role: 'assistant', content: 'notes.txt:2 says ' + text}
    : {role: 'assistant', tool_calls: [{id: 'r', type: 'function', function: {name: 'read_file', arguments: '{"file":"notes.txt"}'}}]};
  return Response.json({model: body.model, choices: [{message, finish_reason: read ? 'stop' : 'tool_calls'}], usage: {prompt_tokens: 1, completion_tokens: 1}});
};`);
  const child = spawn(process.execPath, [bin, 'serve', '--workspace', main], {stdio: ['pipe', 'pipe', 'ignore'], env: {...process.env,
    NODE_OPTIONS: '--import=' + pathToFileURL(stub).href, GROQ_API_KEY: 'fixture', SIDEKICK_GROQ_FREE_KEY: 'fixture', SIDEKICK_OPENCODE_CLI: '0',
    SIDEKICK_MEMORY: path.join(path.dirname(main), 'history.ndjson'), ...env}});
  t.after(async () => { if (child.exitCode === null) { child.stdin.end(); await once(child, 'exit'); } });
  const waiting = new Map();
  readline.createInterface({input: child.stdout}).on('line', line => { const m = JSON.parse(line); waiting.get(m.id)?.(m); });
  let id = 0;
  const call = (name, args) => new Promise(resolve => {
    waiting.set(++id, message => resolve(message.result));
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method: 'tools/call', params: {name, arguments: args}}) + '\n');
  });
  return {calls, call, json: async (name, args) => {
    const result = await call(name, args);
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }};
}

test('delegate reads the named worktree, shows the folder and keeps it for follow-ups', async t => {
  const {base, main, linked} = await project(t);
  const {json, call, calls} = await serve(t, main);
  const ask = {task: 'Quote line 2.', files: ['notes.txt'], onlyRoute: 'groq'};

  const named = await json('delegate', {...ask, workspace: linked});
  assert.match(named.answer, /worktree copy/);
  assert.equal(named.workspace, linked);
  assert.equal(named.workspaceNote, undefined);

  const unnamed = await json('delegate', ask);
  assert.match(unnamed.answer, /main copy/);
  assert.equal(unnamed.workspace, main);
  assert.match(unnamed.workspaceNote, /worktree/);

  const started = await json('follow_up', {delegationId: named.delegationId, afterTurn: 1, task: 'Quote it again.'});
  const {workers: [again]} = await json('wait_many', {delegationIds: [started.delegationId], timeoutMs: 30000});
  assert.match(again.answer, /worktree copy/);
  assert.equal(again.workspace, linked);

  const before = await readFile(calls, 'utf8');
  assert.ok(!before.includes('.claude'), 'the local folder path is not sent to the worker');
  const refused = await call('delegate', {...ask, workspace: base});
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /not this project/);
  assert.equal(await readFile(calls, 'utf8'), before, 'a refused folder makes no worker request');

  const missing = await call('delegate', {...ask, files: ['absent.txt']});
  assert.match(missing.content[0].text, /input not found: "absent\.txt".*another Git worktree/);
  assert.ok(!missing.content[0].text.includes(base), 'the error keeps local paths out');
});

test('the main project fallback policy still governs work in a worktree', async t => {
  const {main, linked} = await project(t);
  await mkdir(path.join(main, '.sidekick'));
  await writeFile(path.join(main, '.sidekick', 'fallback-policy'), 'FreeOnly');
  const {json} = await serve(t, main, {SIDEKICK_GROQ_FREE_KEY: '', GROQ_API_KEY: ''});
  const result = await json('delegate', {task: 'Describe it.', images: [], requires: ['no-such-capability'], workspace: linked});
  assert.equal(result.status, 'unavailable');
  assert.equal(result.fallbackPolicy, 'FreeOnly');
  assert.equal(result.workspace, linked);
  const unnamed = await json('delegate', {task: 'Describe it.', files: ['notes.txt'], requires: ['no-such-capability']});
  assert.equal(unnamed.status, 'unavailable');
  assert.equal(unnamed.workspaceNote, undefined, 'nothing was read');
});

test('verify_workspace verifies a worktree of the registered project', async t => {
  const {main, linked} = await project(t);
  const {json} = await serve(t, main);
  const check = await json('verify_workspace', {workspace: linked});
  assert.notEqual(check.reason, 'workspace_mismatch');
  assert.equal(check.workspace, linked);
});

test('verify_workspace reports a server registered for only a subfolder of the requested project', async t => {
  const {main} = await project(t);
  const registered = path.join(main, 'packages', 'app');
  const {json, calls} = await serve(t, registered);
  const check = await json('verify_workspace', {workspace: main});
  assert.equal(check.reason, 'workspace_mismatch');
  assert.equal(check.boundWorkspace, registered);
  assert.equal(check.requestedWorkspace, main);
  await assert.rejects(readFile(calls), {code: 'ENOENT'});
});

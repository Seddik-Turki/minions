import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {claudeProjectName, pathPatterns, resolveInputs} from '../src/claude-output.mjs';

const session = '11111111-2222-4333-8444-555555555555';
async function fixture(t) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'minions-saved-')));
  t.after(() => rm(base, {recursive: true, force: true, maxRetries: 3}));
  const root = path.join(base, 'my project');
  await mkdir(root);
  const config = path.join(base, 'claude config');
  const results = name => path.join(config, 'projects', name, session, 'tool-results');
  const own = results(claudeProjectName(root));
  await mkdir(own, {recursive: true});
  const saved = path.join(own, 'toolu_01Ab.txt');
  await writeFile(saved, 'setup\nERROR expected 2, got 3\n');
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  t.after(() => { if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous; });
  return {base, root, config, results, own, saved};
}

test('project names follow the folder naming Claude Code uses', () => {
  assert.equal(claudeProjectName('C:\\Users\\me\\My App (v2)\\.claude\\worktrees\\x'), 'C--Users-me-My-App--v2---claude-worktrees-x');
  assert.equal(claudeProjectName('/home/me/app.js'), '-home-me-app-js');
});

test('a saved output of this project gets a local alias and ordinary paths are untouched', async t => {
  const {root, saved} = await fixture(t);
  const {files, sources} = await resolveInputs(['src/a.js', saved], root);
  assert.deepEqual(files, ['src/a.js', 'claude-output/toolu_01Ab.log']);
  assert.deepEqual([...sources], [['claude-output/toolu_01Ab.log', saved]]);
});

test('transcripts, other projects, nested, linked and unusual files are refused', async t => {
  const {base, root, config, results, own, saved} = await fixture(t);
  const other = results(claudeProjectName(path.join(base, 'another project')));
  await mkdir(other, {recursive: true});
  await mkdir(path.join(own, 'deep'));
  const project = path.join(config, 'projects', claudeProjectName(root));
  const blocked = [
    path.join(project, session + '.jsonl'),
    path.join(project, 'memory', 'MEMORY.md'),
    path.join(config, 'settings.json'),
    path.join(other, 'toolu_01Ab.txt'),
    path.join(own, 'deep', 'a.txt'),
    path.join(own, 'notes.pdf'),
    path.join(own, 'missing.txt'),
    path.join(base, 'outside.txt')
  ];
  await mkdir(path.join(project, 'memory'));
  for (const file of blocked.filter(file => !file.endsWith('missing.txt'))) await writeFile(file, 'private\n');
  for (const file of blocked) await assert.rejects(resolveInputs([file], root), error => {
    assert.match(error.message, /saved Claude Code output|relative workspace file/, file);
    assert.ok(!error.message.includes(base), 'the error keeps local paths out');
    return true;
  });
  // ".." cannot climb out after the folder check.
  await assert.rejects(resolveInputs([own + path.sep + '..' + path.sep + '..' + path.sep + session + '.jsonl'], root), /relative workspace file|saved Claude Code output/);
  const link = path.join(own, 'toolu_link.txt');
  const linked = await symlink(path.join(config, 'settings.json'), link).then(() => true, () => false);
  if (linked) await assert.rejects(resolveInputs([link], root), /saved Claude Code output/);
  await assert.doesNotReject(resolveInputs([saved], root));
});

test('a saved output whose session ran in another project is refused, even when the folder names match', async t => {
  const {base, root, own, saved} = await fixture(t);
  // Claude Code gives "my project" and "my.project" the same folder name.
  const other = path.join(base, 'my.project');
  await mkdir(other);
  assert.equal(claudeProjectName(other), claudeProjectName(root));
  const transcript = path.join(path.dirname(path.dirname(own)), session + '.jsonl');
  const record = cwd => writeFile(transcript, JSON.stringify({type: 'mode', note: '"cwd":"' + other + '"'}) + '\n' + JSON.stringify({type: 'user', cwd}) + '\n');
  await record(other);
  await assert.rejects(resolveInputs([saved], root), /saved Claude Code output/);
  await record(root);
  assert.equal((await resolveInputs([saved], root)).files[0], 'claude-output/toolu_01Ab.log');
  await writeFile(transcript, JSON.stringify({type: 'x', nested: {cwd: root}}) + '\n' + JSON.stringify({type: 'user', cwd: other}) + '\n');
  await assert.rejects(resolveInputs([saved], root), /saved Claude Code output/, 'only the record\'s own folder counts');
  await record(path.join(root, 'src'));
  await assert.doesNotReject(resolveInputs([saved], root));
});

test('an alias never hides a project file, and a linked Claude folder still works', async t => {
  const {base, root, config, saved} = await fixture(t);
  await assert.rejects(resolveInputs(['claude-output/toolu_01Ab.log', saved], root), /share a name/);
  await assert.rejects(resolveInputs([saved, './claude-output/toolu_01Ab.log'], root), /share a name/);
  const link = path.join(base, 'linked config');
  await symlink(config, link, 'junction');
  process.env.CLAUDE_CONFIG_DIR = link;
  const reported = path.join(link, path.relative(config, saved));
  assert.deepEqual([...(await resolveInputs([reported], root)).sources.values()], [saved]);
});

test('text sent to a worker names the alias in place of every spelling of the saved path', async t => {
  const {root, saved} = await fixture(t);
  const {hidePaths} = await resolveInputs([saved], root);
  const spellings = [saved, saved.replaceAll('\\', '/'), JSON.stringify(saved).slice(1, -1)];
  if (process.platform === 'win32') spellings.push(saved.toUpperCase(), saved.replace(/^([A-Z]):/i, (_, drive) => '/' + drive.toLowerCase()).replaceAll('\\', '/'));
  for (const spelling of spellings) assert.equal(hidePaths('Read ' + spelling + ', then stop.'), 'Read claude-output/toolu_01Ab.log, then stop.');
  const tail = [claudeProjectName(root), session, 'tool-results', 'toolu_01Ab.txt'].join('/');
  for (const spelling of ['~/.claude/projects/' + tail, '$HOME/.claude/projects/' + tail, tail, 'file:///C:/Users/a%20b/.claude/projects/' + tail,
    ...(process.platform === 'win32' ? ['/mnt/' + saved[0].toLowerCase() + saved.slice(2).replaceAll('\\', '/')] : [])])
    assert.equal(hidePaths('Read "' + spelling + '":2 now'), 'Read "claude-output/toolu_01Ab.log":2 now', spelling);
  assert.equal(hidePaths('Look in ' + path.dirname(saved) + ' please'), 'Look in claude-output please');
  const started = performance.now();
  for (const unit of ['x', '/', 'a/']) hidePaths(unit.repeat(250_000 / unit.length));
  assert.ok(performance.now() - started < 3000, 'long output without spaces stays fast');
  for (const ordinary of ['Compare $& and $1 in tool-results/toolu_01Ab.txt', 'What is in ~/.claude/projects?']) assert.equal(hidePaths(ordinary), ordinary);
  assert.equal((await resolveInputs(['a.txt'], root)).hidePaths('Read ' + saved), 'Read ' + saved);
});

test('path patterns stay fast and exact for Linux, network and drive paths on every system', () => {
  const tail = '/.claude/projects/-home-p/' + session + '/tool-results/a.txt';
  const hide = (file, value) => pathPatterns(file, 4).reduce((out, pattern) => out.replace(pattern, () => 'ALIAS'), value);
  const network = '\\\\server\\share' + tail.replaceAll('/', '\\');
  for (const [file, spellings] of [
    ['/home/a b' + tail, ['/home/a b' + tail, 'file:///home/a b' + tail, ('/home/a b' + tail).replaceAll('/', '//')]],
    [network, [network, network.replaceAll('\\', '/'), JSON.stringify(network).slice(1, -1), 'file:' + network.replaceAll('\\', '/')]],
    ['C:\\a b' + tail.replaceAll('/', '\\'), ['C:/a b' + tail, 'file:///C:/a b' + tail, '/mnt/C/a b' + tail]]
  ]) {
    for (const spelling of spellings) assert.equal(hide(file, '(' + spelling + ') x'), '(ALIAS) x', spelling);
    const started = performance.now();
    for (const unit of ['/', '\\', 'a/', 'file:/', 'x']) {
      const long = unit.repeat(250_000 / unit.length);
      for (const value of [long, 'file:' + long, file.slice(0, 7) + long]) assert.equal(hide(file, value), value);
    }
    assert.ok(performance.now() - started < 3000, 'long separator runs stay fast for ' + file);
  }
});

test('a worker reads a saved output through its alias without receiving the real path', async t => {
  const {base, root, saved} = await fixture(t);
  Object.assign(process.env, {SIDEKICK_ROOT: root, SIDEKICK_GROQ_FREE_KEY: 'fixture', SIDEKICK_OPENCODE_CLI: '0', SIDEKICK_MEMORY: path.join(base, 'history')});
  const worker = await import('../src/worker.mjs?fixture=saved-output');
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!String(url).endsWith('/chat/completions')) throw Error('offline');
    bodies.push(options.body);
    const {model, messages} = JSON.parse(options.body);
    const message = messages.some(m => m.role === 'tool') ? {role: 'assistant', content: 'claude-output/toolu_01Ab.log:2 ERROR expected 2, got 3'}
      : {role: 'assistant', tool_calls: [{id: 'r', type: 'function', function: {name: 'read_file', arguments: JSON.stringify({file: options.body.includes('<terminal>') ? '<terminal>' : 'claude-output/toolu_01Ab.log'})}}]};
    return Response.json({model, choices: [{message}], usage: {prompt_tokens: 1, completion_tokens: 1}});
  });
  const result = await worker.delegate({task: 'First error in ' + saved + '?', files: [saved], onlyRoute: 'groq'});
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.deepEqual(result.sourceLines, [{file: 'claude-output/toolu_01Ab.log', line: 2, text: 'ERROR expected 2, got 3'}]);
  assert.equal(result.workspaceNote, undefined);
  const context = {originalTask: 'Read ' + saved, previousQuestion: 'In ' + saved + '?', previousAnswer: 'x'};
  const again = await worker.delegate({task: 'And now?', files: [saved], terminalOutput: 'Full output saved to: ' + saved, onlyRoute: 'groq'}, {context, turn: 2});
  assert.equal(again.status, 'completed', JSON.stringify(again));
  // Seen in a real chat: the path was only in the question, so a worker received it and could not open the file.
  const sent = bodies.length;
  for (const named of [saved, '~/.claude/projects/' + path.relative(path.join(base, 'claude config', 'projects'), saved).replaceAll('\\', '/')])
    await assert.rejects(worker.delegate({task: 'First error in ' + named + '?', onlyRoute: 'groq'}), error => /saved output.*in files/.test(error.message) && !error.message.includes(session));
  assert.equal(bodies.length, sent, 'nothing was sent');
  const json = path.join(path.dirname(saved), 'toolu_02.json');
  await writeFile(json, '{}\n');
  const edit = await worker.delegate({task: 'Change it.', files: [json], proposeEdit: true, onlyRoute: 'groq'});
  assert.equal(edit.status, 'needs_input', 'saved output is not an editable project file');
  assert.ok(bodies.length && bodies.every(body => !body.includes('tool-results') && !body.includes(session)), 'no local path reaches the provider');
});

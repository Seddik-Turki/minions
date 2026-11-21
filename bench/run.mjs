// SWE-bench Verified subset: run Claude Code / Codex with and without Free Sidekick.
// Usage: node bench/run.mjs --host claude|codex --arm native|free [--task <instance_id>] [--concurrency 2]
// Outputs bench/runs/<host>-<arm>/<instance>/{transcript.jsonl,patch.diff,metrics.json,...}
// and bench/predictions/<host>-<arm>.jsonl for the official harness.
import {spawn, execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, appendFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const bench = path.dirname(fileURLToPath(import.meta.url));
const project = path.dirname(bench);
const opts = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]] : acc, []));
const host = opts.host, arm = opts.arm;
if (!['claude', 'codex'].includes(host) || !['native', 'free'].includes(arm)) throw Error('Usage: --host claude|codex --arm native|free');
const CLAUDE = process.env.BENCH_CLAUDE ?? 'C:\\Users\\seddi\\AppData\\Local\\Claude-Data\\claude_pzs8sxrjxfjjc\\claude-code\\2.1.328\\23e64dd91c09\\claude.exe';
const CODEX = process.env.BENCH_CODEX ?? 'C:\\Users\\seddi\\AppData\\Local\\OpenAI\\Codex\\bin\\c38161ad8494f88c\\codex.exe';
const MODEL = {claude: 'claude-opus-5-5', codex: 'gpt-6.2-sol'}[host];
const TIMEOUT_MS = Number(opts.timeout ?? 30) * 60000;
const tasks = JSON.parse(readFileSync(path.join(bench, opts.subset ?? 'subset.json'), 'utf8')).filter(t => !opts.task || t.instance_id === opts.task);
const specs = opts.specs ? JSON.parse(readFileSync(path.join(bench, opts.specs), 'utf8')) : null;
const label = `${host}-${arm}${opts.tag ? '-' + opts.tag : ''}`;
const sidekickFiles = ['CLAUDE.md', 'AGENTS.md', '.mcp.json', '.claude', '.agents', '.codex', '.sidekick', 'run_tests.mjs', 'test-logs'];
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe']});

function prompt(task) {
  return `You are working in a checkout of ${task.repo}. Resolve the following GitHub issue by editing the repository's source code.\n\n` +
    `<issue>\n${task.problem_statement.trim()}\n</issue>\n\n` +
    'Make the smallest correct change to non-test source files. Do not modify existing tests. ' +
    (specs ? testHelp(task) : 'The repository\'s full test environment may not be installed on this Windows machine; reason from the code if tests cannot run. ') +
    (opts.explicit && arm === 'free' ? 'Use the free sidekicks for reading: whenever you run tests or need to go through a long log or a large file, ' +
      'hand it to the free-sidekick `delegate` tool (pass the test-logs/run-N.log path or the file path in `files`) instead of reading it yourself, ' +
      'then check only the specific lines it cites. ' : '') +
    'When you are done, reply with a one-paragraph summary of the change.';
}

function ensureWorktree(task, dir) {
  const cache = path.join(bench, 'cache', task.repo.replace('/', '__') + '.git');
  if (!existsSync(cache)) {
    mkdirSync(path.dirname(cache), {recursive: true});
    execFileSync('git', ['clone', '--bare', '--filter=blob:none', `https://github.com/${task.repo}.git`, cache], {stdio: 'inherit'});
  }
  if (existsSync(dir)) { try { git(cache, 'worktree', 'remove', '--force', dir); } catch {} rmSync(dir, {recursive: true, force: true}); }
  // Tests run in Linux containers: keep LF line endings (CRLF breaks shebang scripts like runtests.py).
  git(cache, 'config', 'core.autocrlf', 'false');
  git(cache, 'config', 'core.eol', 'lf');
  // Claude and Codex chains may touch the same cache at once; retry on git lock contention.
  for (let attempt = 1; ; attempt++) {
    try { git(cache, 'worktree', 'prune'); git(cache, 'worktree', 'add', '--detach', dir, task.base_commit); break; }
    catch (error) {
      if (attempt >= 5) throw error;
      execFileSync(process.execPath, ['-e', 'setTimeout(()=>{}, 4000)']);
      rmSync(dir, {recursive: true, force: true});
    }
  }
  // Keep sidekick files out of the agent's own `git status` noise.
  const infoDir = path.join(path.resolve(dir, git(dir, 'rev-parse', '--git-common-dir').trim()), 'info');
  mkdirSync(infoDir, {recursive: true});
  const exclude = path.join(infoDir, 'exclude');
  if (!existsSync(exclude) || !readFileSync(exclude, 'utf8').includes('.sidekick'))
    appendFileSync(exclude, '\n' + sidekickFiles.join('\n') + '\n');
}

function run(command, args, cwd, outFile, env) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(command, args, {cwd, env: {...process.env, ...env}, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {stdio: 'ignore'}); }, TIMEOUT_MS);
    child.on('close', code => {
      clearTimeout(timer);
      writeFileSync(outFile, out);
      writeFileSync(outFile.replace(/\.jsonl$/, '.stderr.txt'), err);
      resolve({code, wallMs: Date.now() - started, timedOut: Date.now() - started >= TIMEOUT_MS});
    });
  });
}

function claudeMetrics(lines) {
  const m = {costUsd: null, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, turns: null, sidekickCalls: 0, nativeSubagents: 0, toolCalls: 0};
  for (const line of lines) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.type === 'assistant') for (const c of e.message?.content ?? []) if (c.type === 'tool_use') {
      m.toolCalls++;
      if (c.name?.startsWith('mcp__free-sidekick__') && ['delegate', 'spawn', 'follow_up'].some(t => c.name.endsWith('__' + t))) m.sidekickCalls++;
      if (['Agent', 'Task'].includes(c.name)) m.nativeSubagents++;
    }
    if (e.type === 'result') {
      m.costUsd = e.total_cost_usd ?? null; m.turns = e.num_turns ?? null; m.resultSubtype = e.subtype;
      const u = e.usage ?? {};
      m.inputTokens = u.input_tokens ?? 0; m.cacheReadTokens = u.cache_read_input_tokens ?? 0;
      m.cacheWriteTokens = u.cache_creation_input_tokens ?? 0; m.outputTokens = u.output_tokens ?? 0;
      m.modelUsage = e.modelUsage;
    }
  }
  return m;
}

function codexMetrics(lines) {
  const m = {inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, turns: 0, sidekickCalls: 0, nativeSubagents: 0, toolCalls: 0};
  for (const line of lines) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.type === 'turn.completed') {
      m.turns++;
      m.inputTokens += e.usage?.input_tokens ?? 0; m.cachedInputTokens += e.usage?.cached_input_tokens ?? 0;
      m.outputTokens += e.usage?.output_tokens ?? 0; m.reasoningTokens += e.usage?.reasoning_output_tokens ?? 0;
    }
    if (e.type === 'item.completed' && e.item) {
      const it = e.item;
      if (['command_execution', 'mcp_tool_call', 'file_change', 'web_search', 'collab_tool_call'].includes(it.type)) m.toolCalls++;
      if (it.type === 'mcp_tool_call' && it.server === 'free-sidekick' && ['delegate', 'spawn', 'follow_up'].includes(it.tool)) m.sidekickCalls++;
      if (it.type === 'collab_tool_call' || /spawn_agent/.test(it.tool ?? '')) m.nativeSubagents++;
    }
  }
  return m;
}

function sidekickUsage(memoryFile, seedLines) {
  if (!existsSync(memoryFile)) return {workerRequests: 0, workerInputTokens: 0, workerOutputTokens: 0, workerAttempts: 0, workerCompleted: 0};
  const lines = readFileSync(memoryFile, 'utf8').trim().split('\n').slice(seedLines);
  const u = {workerRequests: 0, workerInputTokens: 0, workerOutputTokens: 0, workerAttempts: 0, workerCompleted: 0, models: {}};
  for (const line of lines) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.kind || e.requests === undefined) continue;
    u.workerAttempts++; if (!e.error) u.workerCompleted++;
    u.workerRequests += e.requests; u.workerInputTokens += e.inputTokens ?? 0; u.workerOutputTokens += e.outputTokens ?? 0;
    u.models[e.model] = (u.models[e.model] ?? 0) + 1;
  }
  return u;
}


// --- Executable tests (hard subset): official image + setup from the SWE-bench eval script.
function testSetup(task) {
  const lines = specs[task.instance_id].eval_script.split('\n');
  const setup = [];
  for (const line of lines.slice(1)) {
    if (line.startsWith('git config')) break;
    if (!line.startsWith('set -')) setup.push(line);
  }
  const start = lines.findIndex(l => l.includes('>>>>> Start Test Output'));
  const tokens = lines[start + 1].trim().split(/\s+/);
  // Drop the hidden target tests at the end; keep the runner and its flags.
  while (tokens.length > 1 && /[\/:]|\.py$|^[A-Za-z_][\w]*(\.[A-Za-z_]\w*)+$/.test(tokens.at(-1))) tokens.pop();
  return {setup: setup.join('\n'), runner: tokens.join(' ')};
}
function testHelp(task) {
  const {runner} = testSetup(task);
  return `You can run the project's tests in its Linux test environment: \`node run_tests.mjs "<command>"\` runs <command> inside the test container with this checkout mounted at /testbed. ` +
    `The test runner is \`${runner}\` (append the tests you want). Each run's full output is also saved under test-logs/. `;
}
function installTestRunner(task, repo) {
  const {setup, runner} = testSetup(task);
  const template = readFileSync(path.join(bench, 'run_tests.template.mjs'), 'utf8');
  writeFileSync(path.join(repo, 'run_tests.mjs'), template.replace('__IMAGE__', specs[task.instance_id].image)
    .replace('__SETUP__', JSON.stringify(setup)).replace('__EXAMPLE__', JSON.stringify(`node run_tests.mjs "${runner} <tests>"`)));
}
async function runTask(task) {
  const runDir = path.join(bench, 'runs', label, task.instance_id);
  const repo = path.join(runDir, 'repo');
  mkdirSync(runDir, {recursive: true});
  ensureWorktree(task, repo);
  let broker = null;
  if (specs) {
    installTestRunner(task, repo);
    // The broker runs tests in Docker outside the agent's sandbox; the agent only writes request files.
    const setupFile = path.join(runDir, 'test-setup.sh');
    writeFileSync(setupFile, testSetup(task).setup);
    broker = spawn(process.execPath, [path.join(bench, 'test-broker.mjs'), repo, specs[task.instance_id].image, setupFile], {windowsHide: true, stdio: 'ignore'});
  }
  const memoryFile = path.join(runDir, 'sidekick.ndjson');
  const seed = path.join(project, '.sidekick', 'observations.ndjson');
  let seedLines = 0;
  if (arm === 'free') {
    // Start from the project's routing history so the router knows today's cooldowns and quality.
    if (existsSync(seed)) { copyFileSync(seed, memoryFile); seedLines = readFileSync(seed, 'utf8').trim().split('\n').length; }
    execFileSync(process.execPath, [path.join(project, 'bin', 'free-sidekick.mjs'), 'install', '--workspace', repo, '--host', host], {stdio: 'ignore'});
  }
  const serverArgs = [path.join(project, 'bin', 'free-sidekick.mjs'), 'serve', '--workspace', repo];
  const transcript = path.join(runDir, 'transcript.jsonl');
  let result;
  if (host === 'claude') {
    const args = ['-p', prompt(task), '--model', MODEL, '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
      '--setting-sources', 'project', '--permission-mode', 'acceptEdits', '--max-budget-usd', String(opts.budget ?? 8),
      '--allowedTools', 'Bash,Read,Edit,Write,MultiEdit,Grep,Glob,Agent,Task,TodoWrite,BashOutput,KillShell,mcp__free-sidekick',
      '--strict-mcp-config'];
    if (arm === 'free') {
      const mcp = path.join(runDir, 'mcp.json');
      writeFileSync(mcp, JSON.stringify({mcpServers: {'free-sidekick': {type: 'stdio', command: 'node', args: serverArgs, env: {SIDEKICK_MEMORY: memoryFile}}}}));
      args.push('--mcp-config', mcp);
    }
    result = await run(CLAUDE, args, repo, transcript, {});
  } else {
    const args = ['exec', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '--cd', repo, '--sandbox', 'workspace-write',
      // --ignore-user-config drops the user's [windows] sandbox setting; without it every shell call is rejected.
      '-m', MODEL, '-c', 'model_reasoning_effort="medium"', '-c', 'approval_policy="never"', '-c', 'windows.sandbox="unelevated"', '--json'];
    if (arm === 'free') {
      args.push('-c', `mcp_servers.free-sidekick.command="node"`,
        '-c', `mcp_servers.free-sidekick.args=${JSON.stringify(serverArgs)}`,
        '-c', `mcp_servers.free-sidekick.env={SIDEKICK_MEMORY=${JSON.stringify(memoryFile)}}`,
        '-c', 'mcp_servers.free-sidekick.startup_timeout_sec=30', '-c', 'mcp_servers.free-sidekick.tool_timeout_sec=360');
      for (const tool of ['delegate', 'spawn', 'wait', 'wait_many', 'follow_up', 'cancel', 'capabilities', 'session_usage', 'list_workspace', 'review_answer', 'discover_docs', 'discover_openrouter', 'remember_capability'])
        args.push('-c', `mcp_servers.free-sidekick.tools.${tool}.approval_mode="approve"`);
    }
    args.push('--', prompt(task));
    result = await run(CODEX, args, repo, transcript, {});
  }
  if (broker) { try { execFileSync('taskkill', ['/PID', String(broker.pid), '/T', '/F'], {stdio: 'ignore'}); } catch {} }
  // Patch: everything the agent changed, minus sidekick files and files the official test patch touches.
  git(repo, 'add', '-A');
  const testFiles = [...task.test_patch.matchAll(/^diff --git a\/(\S+)/gm)].map(m => m[1]);
  const excludes = [...sidekickFiles, ...testFiles].map(f => `:(exclude)${f}`);
  const patch = git(repo, 'diff', '--cached', task.base_commit, '--', '.', ...excludes);
  writeFileSync(path.join(runDir, 'patch.diff'), patch);
  const lines = readFileSync(transcript, 'utf8').split('\n');
  const metrics = {instance_id: task.instance_id, host, arm, subset: opts.tag ?? 'easy', model: MODEL, ...result, patchBytes: patch.length,
    ...(host === 'claude' ? claudeMetrics(lines) : codexMetrics(lines)), ...(arm === 'free' ? sidekickUsage(memoryFile, seedLines) : {})};
  writeFileSync(path.join(runDir, 'metrics.json'), JSON.stringify(metrics, null, 2));
  console.log(`${host}-${arm} ${task.instance_id}: exit=${result.code} ${Math.round(result.wallMs / 1000)}s patch=${patch.length}B ` +
    (host === 'claude' ? `cost=$${metrics.costUsd}` : `in=${metrics.inputTokens} out=${metrics.outputTokens}`) +
    ` sidekick=${metrics.sidekickCalls} native=${metrics.nativeSubagents}`);
  return {instance_id: task.instance_id, model_name_or_path: label, model_patch: patch};
}

const concurrency = Number(opts.concurrency ?? 2);
const predictions = [];
const queue = [...tasks];
await Promise.all(Array.from({length: concurrency}, async () => {
  while (queue.length) {
    const task = queue.shift();
    try { predictions.push(await runTask(task)); }
    catch (error) { console.error(`${host}-${arm} ${task.instance_id}: FAILED ${error.message}`); }
  }
}));
if (opts['no-predictions']) process.exit(0);
mkdirSync(path.join(bench, 'predictions'), {recursive: true});
const predFile = path.join(bench, 'predictions', `${label}.jsonl`);
const existing = existsSync(predFile) ? readFileSync(predFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const merged = new Map(existing.map(p => [p.instance_id, p]));
for (const p of predictions) merged.set(p.instance_id, p);
writeFileSync(predFile, [...merged.values()].map(p => JSON.stringify(p)).join('\n') + '\n');
console.log(`wrote ${predFile} (${merged.size} predictions)`);

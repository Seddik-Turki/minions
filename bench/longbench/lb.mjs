// LongBench v2 subset: Claude Code / Codex, with and without Free Sidekick.
// Usage: node bench/longbench/lb.mjs [--hosts claude,codex] [--arms native,free,explicit] [--ids id1,id2] [--concurrency 12]
import {spawn, execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, appendFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..', '..');
const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : fallback; };
const hosts = opt('hosts', 'claude,codex').split(',');
const arms = opt('arms', 'native,free,explicit').split(',');
const concurrency = Number(opt('concurrency', 12));
const timeoutMs = Number(opt('timeout', 15)) * 60000;
const CLAUDE = 'C:\\Users\\seddi\\AppData\\Local\\Claude-Data\\claude_pzs8sxrjxfjjc\\claude-code\\2.1.328\\23e64dd91c09\\claude.exe';
const CODEX = 'C:\\Users\\seddi\\AppData\\Local\\OpenAI\\Codex\\bin\\c38161ad8494f88c\\codex.exe';
const MODEL = {claude: 'claude-opus-5-5', codex: 'gpt-6.2-sol'};
let questions = readFileSync(path.join(here, 'subset.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
if (opt('ids')) questions = questions.filter(q => opt('ids').split(',').includes(q._id));
const logFile = path.join(here, 'lb.log');
const log = line => { const text = `${new Date().toTimeString().slice(0, 8)} ${line}`; console.log(text); appendFileSync(logFile, text + '\n'); };

function prompt(q, arm) {
  const kb = Math.round(q.context.length / 1024);
  return `The file document.txt in the current folder (${kb} KB) contains the material for this question` +
    ` (${q.domain}${q.sub_domain ? ', ' + q.sub_domain : ''}).\n\n` +
    `Question: ${q.question.trim()}\n\nA) ${q.choice_A}\nB) ${q.choice_B}\nC) ${q.choice_C}\nD) ${q.choice_D}\n\n` +
    (arm === 'explicit' ? 'The document is too large to read in full yourself. Use the free sidekicks: call the free-sidekick `delegate` tool once with files ["document.txt"] ' +
      'and a task that covers everything you need to decide (for example, what the document says about each option, with line numbers). ' +
      'Then check only the specific lines it cites instead of searching the document again. ' : '') +
    'Do not modify any files. End your reply with a final line of the form "Answer: X" where X is A, B, C or D.';
}

function metricsFromTranscript(host, lines) {
  const m = {inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: null, toolCalls: 0, sidekickCalls: 0, nativeSubagents: 0, finalText: ''};
  for (const line of lines) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (host === 'claude') {
      if (e.type === 'assistant') for (const c of e.message?.content ?? []) if (c.type === 'tool_use') {
        m.toolCalls++;
        if (/^mcp__free-sidekick__(delegate|spawn|follow_up)$/.test(c.name)) m.sidekickCalls++;
        if (['Agent', 'Task'].includes(c.name)) m.nativeSubagents++;
      }
      if (e.type === 'result') {
        m.costUsd = e.total_cost_usd ?? null; m.finalText = e.result ?? '';
        const u = e.usage ?? {};
        Object.assign(m, {inputTokens: u.input_tokens ?? 0, cacheReadTokens: u.cache_read_input_tokens ?? 0, cacheWriteTokens: u.cache_creation_input_tokens ?? 0, outputTokens: u.output_tokens ?? 0});
      }
    } else {
      if (e.type === 'turn.completed') {
        m.inputTokens += e.usage?.input_tokens ?? 0; m.cacheReadTokens += e.usage?.cached_input_tokens ?? 0; m.outputTokens += e.usage?.output_tokens ?? 0;
      }
      if (e.type === 'item.completed' && e.item) {
        const it = e.item;
        if (['command_execution', 'mcp_tool_call', 'file_change', 'web_search', 'collab_tool_call'].includes(it.type)) m.toolCalls++;
        if (it.type === 'mcp_tool_call' && it.server === 'free-sidekick' && ['delegate', 'spawn', 'follow_up'].includes(it.tool)) m.sidekickCalls++;
        if (it.type === 'collab_tool_call') m.nativeSubagents++;
        if (it.type === 'agent_message') m.finalText = it.text ?? m.finalText;
      }
    }
  }
  const answers = [...m.finalText.matchAll(/Answer:\s*\**\s*\(?([ABCD])\b/gi)];
  m.answer = answers.length ? answers.at(-1)[1].toUpperCase() : null;
  m.parentTokens = host === 'claude' ? m.inputTokens + m.cacheReadTokens + m.cacheWriteTokens + m.outputTokens : m.inputTokens + m.outputTokens;
  delete m.finalText;
  return m;
}

function workerUsage(memoryFile, seedLines) {
  const u = {workerCalls: 0, workerCompleted: 0, workerTokens: 0, workerModels: {}};
  if (!existsSync(memoryFile)) return u;
  for (const line of readFileSync(memoryFile, 'utf8').trim().split('\n').slice(seedLines)) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.kind || e.requests === undefined) continue;
    u.workerCalls++; if (!e.error) u.workerCompleted++;
    u.workerTokens += (e.inputTokens ?? 0) + (e.outputTokens ?? 0);
    u.workerModels[e.model] = (u.workerModels[e.model] ?? 0) + 1;
  }
  return u;
}

async function runOne(host, arm, q) {
  const label = `${host}-${arm}${opt('tag') ? '-' + opt('tag') : ''}`;
  const dir = path.join(here, 'runs', label, q._id);
  if (existsSync(path.join(dir, 'metrics.json'))) return JSON.parse(readFileSync(path.join(dir, 'metrics.json'), 'utf8'));
  const ws = path.join(dir, 'ws');
  rmSync(dir, {recursive: true, force: true});
  mkdirSync(ws, {recursive: true});
  writeFileSync(path.join(ws, 'document.txt'), q.context);
  const memoryFile = path.join(dir, 'sidekick.ndjson');
  let seedLines = 0;
  const seed = path.join(project, '.sidekick', 'observations.ndjson');
  if (arm !== 'native') {
    if (existsSync(seed)) { copyFileSync(seed, memoryFile); seedLines = readFileSync(seed, 'utf8').trim().split('\n').length; }
    execFileSync(process.execPath, [path.join(project, 'bin', 'free-sidekick.mjs'), 'install', '--workspace', ws, '--host', host], {stdio: 'ignore'});
  }
  const serverArgs = [path.join(project, 'bin', 'free-sidekick.mjs'), 'serve', '--workspace', ws];
  let command, args;
  if (host === 'claude') {
    command = CLAUDE;
    args = ['-p', prompt(q, arm), '--model', MODEL.claude, '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
      '--setting-sources', 'project', '--permission-mode', 'default', '--max-budget-usd', '6',
      '--allowedTools', 'Bash,Read,Grep,Glob,Agent,Task,TodoWrite,mcp__free-sidekick', '--disallowedTools', 'Edit,Write,MultiEdit,NotebookEdit',
      '--strict-mcp-config'];
    if (arm !== 'native') {
      const mcp = path.join(dir, 'mcp.json');
      writeFileSync(mcp, JSON.stringify({mcpServers: {'free-sidekick': {type: 'stdio', command: 'node', args: serverArgs, env: {SIDEKICK_MEMORY: memoryFile}}}}));
      args.push('--mcp-config', mcp);
    }
  } else {
    command = CODEX;
    args = ['exec', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '--cd', ws, '--sandbox', 'workspace-write',
      '-m', MODEL.codex, '-c', 'model_reasoning_effort="medium"', '-c', 'approval_policy="never"', '-c', 'windows.sandbox="unelevated"', '--json'];
    if (arm !== 'native') {
      args.push('-c', 'mcp_servers.free-sidekick.command="node"', '-c', `mcp_servers.free-sidekick.args=${JSON.stringify(serverArgs)}`,
        '-c', `mcp_servers.free-sidekick.env={SIDEKICK_MEMORY=${JSON.stringify(memoryFile)}}`,
        '-c', 'mcp_servers.free-sidekick.startup_timeout_sec=30', '-c', 'mcp_servers.free-sidekick.tool_timeout_sec=360');
      for (const tool of ['delegate', 'wait_many', 'follow_up', 'review_answer', 'spawn', 'wait'])
        args.push('-c', `mcp_servers.free-sidekick.tools.${tool}.approval_mode="approve"`);
    }
    args.push('--', prompt(q, arm));
  }
  const started = Date.now();
  const {code, out, err} = await new Promise(resolve => {
    const child = spawn(command, args, {cwd: ws, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {stdio: 'ignore'}); } catch {} }, timeoutMs);
    child.on('close', code => { clearTimeout(timer); resolve({code, out, err}); });
  });
  writeFileSync(path.join(dir, 'transcript.jsonl'), out);
  writeFileSync(path.join(dir, 'stderr.txt'), err);
  const m = {id: q._id, domain: q.domain, difficulty: q.difficulty, host, arm: arm + (opt('tag') ? '-' + opt('tag') : ''), model: MODEL[host], exit: code, wallMs: Date.now() - started,
    timedOut: Date.now() - started >= timeoutMs, ...metricsFromTranscript(host, out.split('\n')), ...(arm !== 'native' ? workerUsage(memoryFile, seedLines) : {})};
  m.gold = q.answer; m.correct = m.answer === q.answer;
  writeFileSync(path.join(dir, 'metrics.json'), JSON.stringify(m, null, 2));
  rmSync(path.join(ws, 'document.txt'), {force: true}); // keep runs folder small
  log(`${label} ${q._id}: answer=${m.answer} gold=${q.answer} ${m.correct ? 'OK ' : 'BAD'} ${Math.round(m.wallMs / 1000)}s tokens=${m.parentTokens}` +
    `${m.costUsd != null ? ' $' + m.costUsd.toFixed(2) : ''} sidekick=${m.sidekickCalls} worker=${m.workerTokens ?? 0}`);
  return m;
}

const jobs = [];
for (const q of questions) for (const host of hosts) for (const arm of arms) jobs.push([host, arm, q]);
log(`${jobs.length} jobs (${questions.length} questions x ${hosts.join('+')} x ${arms.join('+')}), concurrency ${concurrency}`);
const results = [];
const queue = [...jobs];
await Promise.all(Array.from({length: Math.min(concurrency, queue.length)}, async () => {
  while (queue.length) {
    const [host, arm, q] = queue.shift();
    try { results.push(await runOne(host, arm, q)); }
    catch (error) { log(`${host}-${arm} ${q._id}: FAILED ${error.message}`); }
    await new Promise(r => setTimeout(r, 500));
  }
}));
log('done');

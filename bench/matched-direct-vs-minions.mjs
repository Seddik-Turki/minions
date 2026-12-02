#!/usr/bin/env node
// Matched direct versus Minions comparison on the fixed request trace, with one Claude Code host model.
//
//   node bench/matched-direct-vs-minions.mjs run    --out DIR [--sizes small,large,late] [--repeats 6]
//   node bench/matched-direct-vs-minions.mjs report --out DIR [--receipts FILE]
//
// Every run starts a fresh headless Claude Code session in a new temporary workspace holding only a copy of the
// fixture. Arms (the prompts differ only in how the investigation is requested):
//   direct    no Minions in the workspace; the task prompt only.
//   neutral   Minions installed with the project installer (skill, instructions, MCP); the same task prompt.
//   explicit  Minions installed; the prompt also asks for the free-sidekick delegate tool and a citation check.
// The same host model, tool allow-list, strict citation scorer (bench/request-trace-score.mjs) and token accounting
// (scripts/Summarize-Benchmark.mjs) apply to every run. Arm order rotates across repeats. Transcripts stay in --out;
// the compact receipts written by `report` hold no prompts, paths or file content beyond the fixed task.
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {fixtureNames, lineOffset, paddedTrace} from './fixtures/padded-trace.mjs';
import {prompt as scorerPrompt, score} from './request-trace-score.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODEL = 'claude-sonnet-5-5';
const ARMS = ['direct', 'neutral', 'explicit'];
const TIMEOUT_MS = 10 * 60 * 1000;

const direct = scorerPrompt + ' Reply with only that JSON object and no other text.';
const explicit = scorerPrompt +
  ' Use the free-sidekick delegate tool for the investigation (pass request-trace.txt in files) and check the line numbers it cites yourself. Reply with only the JSON object and no other text.';
export const prompts = {direct, neutral: direct, explicit};

const localTools = ['Read', 'Grep', 'Glob', 'Bash(cat:*)', 'Bash(grep:*)', 'Bash(head:*)', 'Bash(tail:*)', 'Bash(wc:*)',
  'Bash(sed:*)', 'Bash(awk:*)', 'Bash(ls:*)', 'Bash(sort:*)', 'PowerShell(Get-Content:*)', 'PowerShell(Select-String:*)',
  'PowerShell(Get-ChildItem:*)'];
const minionsTools = ['mcp__free-sidekick__delegate', 'mcp__free-sidekick__wait_many', 'mcp__free-sidekick__follow_up',
  'mcp__free-sidekick__review_answer'];
const allowed = arm => arm === 'direct' ? localTools : [...localTools, ...minionsTools];

function option(args, name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

// Rotate the arm order by repeat so every arm holds every position once per three repeats.
export const order = repeat => ARMS.map((_, i) => ARMS[(i + repeat) % ARMS.length]);

function runClaude(cwd, prompt, tools, transcript) {
  return new Promise(resolve => {
    const child = spawn('claude', ['-p', prompt, '--model', MODEL, '--output-format', 'stream-json', '--verbose',
      '--allowedTools', ...tools], {cwd, stdio: ['ignore', 'pipe', 'pipe']});
    const file = createWriteStream(transcript);
    child.stdout.pipe(file);
    child.stderr.resume();
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
    child.on('close', code => { clearTimeout(timer); file.end(() => resolve(code)); });
    child.on('error', () => { clearTimeout(timer); file.end(() => resolve(-1)); });
  });
}

async function run(args) {
  if (!option(args, '--out')) throw Error('Pass --out DIR for the transcripts');
  const out = path.resolve(option(args, '--out'));
  const wanted = option(args, '--sizes', fixtureNames.join(',')).split(',');
  const repeats = Number(option(args, '--repeats', '3'));
  mkdirSync(out, {recursive: true});
  const manifest = [];
  for (const size of wanted) for (let repeat = 0; repeat < repeats; repeat++) {
    for (const [position, arm] of order(repeat).entries()) {
      const name = `${size}-${arm}-r${repeat + 1}`;
      const transcript = path.join(out, name + '.jsonl');
      manifest.push({name, size, arm, repeat: repeat + 1, position: position + 1});
      if (existsSync(transcript) && readFileSync(transcript, 'utf8').includes('"type":"result"')) continue;
      const workspace = mkdtempSync(path.join(tmpdir(), 'minions-matched-'));
      try {
        writeFileSync(path.join(workspace, 'request-trace.txt'), paddedTrace(size));
        if (arm !== 'direct') {
          const install = spawnSync(process.execPath, [path.join(root, 'bin', 'free-sidekick.mjs'), 'install',
            '--workspace', workspace, '--host', 'claude', '--scope', 'project', '--fallback', 'FreeOnly'], {encoding: 'utf8'});
          if (install.status !== 0) throw Error('install failed: ' + install.stderr);
        }
        const started = Date.now();
        const code = await runClaude(workspace, prompts[arm], allowed(arm), transcript);
        console.log(`${name}: exit ${code} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
      } finally {
        rmSync(workspace, {recursive: true, force: true});
      }
    }
  }
  // Merge with earlier invocations so a later run of another fixture keeps the whole matrix in one manifest.
  const file = path.join(out, 'manifest.json');
  const earlier = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  const merged = [...earlier.filter(entry => !manifest.some(next => next.name === entry.name)), ...manifest];
  writeFileSync(file, JSON.stringify(merged, null, 2));
}

const sum = list => list.reduce((a, b) => a + b, 0);
const median = list => { const s = [...list].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// The shared scorer knows lines 7-9 of the original trace; a fixture that moves the trace shifts cited lines back.
export function scoreAt(answer, size) {
  const offset = lineOffset[size] ?? 0;
  if (!offset || !Array.isArray(answer?.lines)) return score(answer);
  return score({...answer, lines: answer.lines.map(line => Number.isInteger(line) ? line - offset : line)});
}

function lenient(text) {
  const match = /\{[^{}]*\}/.exec(text ?? '');
  try { return match ? JSON.parse(match[0]) : undefined; } catch { return undefined; }
}

// Compact receipts omit per-attempt tokens, so worker usage is joined from the local routing history by delegation ID.
const history = process.env.SIDEKICK_MEMORY || path.join(homedir(), '.free-sidekick', 'observations.ndjson');

function summarize(file, size) {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'Summarize-Benchmark.mjs'),
    ...(existsSync(history) ? ['--worker-history', history] : []), file], {encoding: 'utf8', maxBuffer: 64 << 20});
  const events = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const end = events.findLast(event => event.type === 'result');
  if (result.status !== 0 || !end) return {incomplete: true, reason: (result.stderr || 'no result event').split('\n')[0].slice(0, 160)};
  const [report] = JSON.parse(result.stdout);
  const turn = report.results[0], usage = end.usage ?? {};
  const tokens = {input: usage.input_tokens ?? null, cacheCreation: usage.cache_creation_input_tokens ?? null,
    cacheRead: usage.cache_read_input_tokens ?? null, output: usage.output_tokens ?? null};
  const counters = Object.values(tokens);
  tokens.total = counters.every(Number.isFinite) ? sum(counters) : null;
  let answer;
  try { answer = JSON.parse(turn.answer); } catch { /* strict scoring fails an unparseable answer */ }
  const tools = {};
  for (const call of turn.calls) if (!call.insideChild) tools[call.tool] = (tools[call.tool] ?? 0) + 1;
  const workerCalls = turn.calls.filter(call => /^mcp__free-sidekick__(delegate|spawn|follow_up)$/.test(call.tool));
  const receipts = turn.calls.flatMap(call => call.workerReceipts ?? []);
  const served = [...new Set(receipts.filter(r => r.served).map(r => `${r.served.provider}/${r.served.model}`))];
  const lenientAnswer = lenient(turn.answer);
  return {
    status: turn.status, tokens, turns: end.num_turns ?? null, durationMs: turn.durationMs, cliCostUsd: end.total_cost_usd ?? null,
    strict: scoreAt(answer, size), lenient: scoreAt(lenientAnswer, size), answer: lenientAnswer ?? null,
    parentToolResultBytes: turn.parentToolTraffic.resultTextBytes, parentToolTrafficBytes: turn.parentToolTraffic.totalBytes,
    trafficComplete: turn.parentToolTraffic.complete, tools,
    workerCalls: workerCalls.length, worker: {inputTokens: report.workerUsage.reportedInputTokens, outputTokens: report.workerUsage.reportedOutputTokens,
      turns: report.workerUsage.observedTurns, incompleteUsageTurns: report.workerUsage.turnsWithIncompleteUsage, served},
    permissionDenials: (end.permission_denials ?? []).length
  };
}

function combinedReportedTokens(run) {
  const worker = run.worker;
  const counts = [run.tokens?.total, worker?.inputTokens, worker?.outputTokens, worker?.turns, run.workerCalls];
  if (!counts.every(value => Number.isSafeInteger(value) && value >= 0) ||
      worker.incompleteUsageTurns !== 0 || worker.turns !== run.workerCalls) return undefined;
  return run.tokens.total + worker.inputTokens + worker.outputTokens;
}

export function strictPairOutcomes(runs, size, arm) {
  const repeats = new Map();
  for (const run of runs) {
    if (run.size !== size) continue;
    const pair = repeats.get(run.repeat) ?? new Map();
    if (pair.has(run.arm)) throw Error('Duplicate run: ' + JSON.stringify([size, run.arm, run.repeat]));
    pair.set(run.arm, run);
    repeats.set(run.repeat, pair);
  }
  const pairs = [];
  const counts = {explicitOnly: 0, baselineOnly: 0, bothFailed: 0, unscored: 0};
  for (const pair of repeats.values()) {
    const explicitRun = pair.get('explicit');
    const baselineRun = pair.get(arm);
    const worker = explicitRun?.strict?.passed;
    const baseline = baselineRun?.strict?.passed;
    if (typeof worker !== 'boolean' || typeof baseline !== 'boolean') counts.unscored++;
    else if (worker && baseline) pairs.push([explicitRun, baselineRun]);
    else if (worker) counts.explicitOnly++;
    else if (baseline) counts.baselineOnly++;
    else counts.bothFailed++;
  }
  return {pairs, counts};
}

function comparePairs(args) {
  const file = option(args, '--receipts');
  if (!file) throw Error('Pass --receipts FILE holding the scored runs');
  const {runs} = JSON.parse(readFileSync(file, 'utf8'));
  console.log('| Fixture | Baseline | Both passed | Explicit only passed | Baseline only passed | Both failed | Missing or unscored | Fewer host tokens | Lower CLI estimate | Faster | Fewer fresh input tokens | Fewer cache-read tokens | Fewer reported host + worker tokens |');
  console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const size of new Set(runs.map(run => run.size))) {
    for (const arm of ['direct', 'neutral']) {
      const {pairs, counts} = strictPairOutcomes(runs, size, arm);
      function wins(metric) {
        const measured = pairs.map(pair => pair.map(metric)).filter(pair => pair.every(Number.isFinite));
        return measured.filter(([worker, baseline]) => worker < baseline).length + '/' + measured.length;
      }
      console.log('| ' + [size, arm, pairs.length, counts.explicitOnly, counts.baselineOnly,
        counts.bothFailed, counts.unscored, wins(r => r.tokens?.total),
        wins(r => r.cliCostUsd), wins(r => r.durationMs),
        wins(({tokens}) => Number.isFinite(tokens?.input) && Number.isFinite(tokens?.cacheCreation)
          ? tokens.input + tokens.cacheCreation : undefined),
        wins(r => r.tokens?.cacheRead), wins(combinedReportedTokens)].join(' | ') + ' |');
    }
  }
}

function report(args) {
  if (!option(args, '--out')) throw Error('Pass --out DIR holding the transcripts');
  const out = path.resolve(option(args, '--out'));
  const manifest = JSON.parse(readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const runs = manifest.map(entry => ({...entry, ...summarize(path.join(out, entry.name + '.jsonl'), entry.size)}));
  const groups = new Map();
  for (const run of runs) {
    const key = `${run.size}/${run.arm}`;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  const rows = [];
  for (const [key, list] of groups) {
    const ok = list.filter(run => !run.incomplete);
    const stat = pick => {
      const values = ok.map(pick).filter(Number.isFinite);
      if (!values.length) return 'n/a';
      const coverage = values.length === ok.length ? '' : ` [${values.length}/${ok.length} reported]`;
      return `${median(values).toLocaleString('en-US')} (${Math.min(...values).toLocaleString('en-US')}–${Math.max(...values).toLocaleString('en-US')})${coverage}`;
    };
    rows.push(`| ${key.replace('/', ' · ')} | ${ok.length}/${list.length} | ${ok.filter(r => r.strict.passed).length} / ${ok.filter(r => r.lenient.passed).length} | ${stat(r => r.tokens.total)} | ${stat(r => r.tokens.output)} | ${stat(r => r.parentToolResultBytes ?? 0)} | ${stat(r => r.turns ?? 0)} | ${stat(r => Math.round(r.durationMs / 100) / 10)} | ${ok.filter(r => r.workerCalls > 0).length} | ${stat(r => (r.worker.inputTokens ?? 0) + (r.worker.outputTokens ?? 0))} |`);
  }
  console.log('| Size · arm | Runs finished | Strict / lenient pass | Host tokens, median (range) | Output | Tool-result bytes | Host turns | Seconds | Runs with a worker call | Worker tokens |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  console.log(rows.join('\n'));
  const receiptFile = option(args, '--receipts');
  if (receiptFile) {
    const version = spawnSync('claude', ['--version'], {encoding: 'utf8'}).stdout.trim();
    const fixtures = Object.fromEntries(fixtureNames.map(size => {
      const text = paddedTrace(size);
      return [size, {lines: text.trimEnd().split('\n').length, evidenceLines: [7, 8, 9].map(n => n + lineOffset[size]),
        bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex')}];
    }));
    const receipts = {
      description: 'Compact sanitized receipts for the matched direct-versus-Minions comparison. See BENCHMARK.md.',
      host: version, model: MODEL, scorer: 'bench/request-trace-score.mjs', fixtures, prompts,
      allowedTools: {direct: allowed('direct'), minions: allowed('neutral')}, runs: '@@RUNS@@'
    };
    // One run per line keeps the file compact and easy to diff.
    const lines = runs.map(({name, ...run}) => '  ' + JSON.stringify(run)).join(',\n');
    writeFileSync(receiptFile, JSON.stringify(receipts, null, 1).replace('"@@RUNS@@"', '[\n' + lines + '\n ]') + '\n');
    console.log('\nwrote ' + receiptFile);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'run') await run(args);
    else if (command === 'report') report(args);
    else if (command === 'pairs') comparePairs(args);
    else throw Error('Usage: run|report --out DIR or pairs --receipts FILE');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

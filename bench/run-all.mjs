// Runs every remaining benchmark job in parallel, then grades and reports. Safe to re-run: finished runs are skipped.
// Usage: node bench/run-all.mjs [--concurrency 8] [--per-host 4] [--per-repo 2]
import {spawn, execFileSync} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, appendFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const bench = path.dirname(fileURLToPath(import.meta.url));
const project = path.dirname(bench);
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i > 0 ? Number(process.argv[i + 1]) : fallback; };
const limits = {total: arg('concurrency', 8), host: arg('per-host', 4), repo: arg('per-repo', 2)};
const logFile = path.join(bench, 'logs', 'run-all.log');
mkdirSync(path.dirname(logFile), {recursive: true});
const log = line => { const text = `${new Date().toISOString().slice(11, 19)} ${line}`; console.log(text); appendFileSync(logFile, text + '\n'); };

const hard = JSON.parse(readFileSync(path.join(bench, 'subset-hard.json'), 'utf8'));
const easy = JSON.parse(readFileSync(path.join(bench, 'subset.json'), 'utf8'));
const jobs = [];
for (const host of ['claude', 'codex']) {
  for (const task of hard) {
    jobs.push({host, arm: 'native', tag: 'hard', task, extra: []});
    jobs.push({host, arm: 'free', tag: 'hard', task, extra: []});
    jobs.push({host, arm: 'free', tag: 'hard-explicit', task, extra: ['--explicit']});
  }
  for (const task of easy) jobs.push({host, arm: 'free', tag: 'lean', task, extra: []});
}
const label = j => `${j.host}-${j.arm}-${j.tag}`;
const done = j => existsSync(path.join(bench, 'runs', label(j), j.task.instance_id, 'metrics.json'));
const queue = jobs.filter(j => !done(j));
// Interleave hosts and repos so the first wave spreads load.
queue.sort((a, b) => (a.tag === 'lean') - (b.tag === 'lean') || hard.indexOf(a.task) - hard.indexOf(b.task) || a.host.localeCompare(b.host));
log(`${jobs.length} jobs, ${jobs.length - queue.length} already done, ${queue.length} to run; limits ${JSON.stringify(limits)}`);

const running = [];
function canStart(j) {
  if (running.length >= limits.total) return false;
  if (running.filter(r => r.host === j.host).length >= limits.host) return false;
  return running.filter(r => r.task.repo === j.task.repo).length < limits.repo;
}
function start(j) {
  running.push(j);
  const args = [path.join(bench, 'run.mjs'), '--host', j.host, '--arm', j.arm, '--task', j.task.instance_id, '--tag', j.tag,
    '--concurrency', '1', '--timeout', String(arg('timeout', 40)), '--budget', '15', '--no-predictions', ...j.extra];
  if (j.tag.startsWith('hard')) args.push('--subset', 'subset-hard.json', '--specs', 'test-specs-hard.json');
  log(`start ${label(j)} ${j.task.instance_id}`);
  const child = spawn(process.execPath, args, {cwd: project, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  return new Promise(resolve => child.on('close', code => {
    running.splice(running.indexOf(j), 1);
    const summary = out.split('\n').find(l => l.includes(j.task.instance_id) && (l.includes('exit=') || l.includes('FAILED')));
    log(`end   ${label(j)} ${j.task.instance_id}: ${summary?.trim() ?? 'code ' + code}`);
    resolve();
  }));
}
const active = new Set();
while (queue.length || active.size) {
  const next = queue.findIndex(canStart);
  if (next >= 0) {
    const j = queue.splice(next, 1)[0];
    const p = start(j).then(() => active.delete(p));
    active.add(p);
    await new Promise(r => setTimeout(r, 1000)); // stagger git worktree creation
    continue;
  }
  await Promise.race([...active, new Promise(r => setTimeout(r, 5000))]);
}

// Predictions from saved patches (one writer, no races).
mkdirSync(path.join(bench, 'predictions'), {recursive: true});
const labels = readdirSync(path.join(bench, 'runs'));
for (const l of labels) {
  const preds = readdirSync(path.join(bench, 'runs', l))
    .filter(id => existsSync(path.join(bench, 'runs', l, id, 'metrics.json')))
    .map(id => JSON.stringify({instance_id: id, model_name_or_path: l, model_patch: readFileSync(path.join(bench, 'runs', l, id, 'patch.diff'), 'utf8')}));
  writeFileSync(path.join(bench, 'predictions', `${l}.jsonl`), preds.join('\n') + '\n');
}
log(`grading ${labels.length} prediction files in WSL`);
try {
  execFileSync('wsl', ['-d', 'Ubuntu-24.04', '-e', 'bash', '-lc', `cd '/mnt/c/Users/seddi/Documents/ChatGPT/Minions (Side-Kicks)/bench' && sed -i 's/\\r$//' evaluate.sh && bash evaluate.sh ${labels.filter(l => /-(hard|hard-explicit|lean)$/.test(l)).map(l => 'predictions/' + l + '.jsonl').join(' ')}`],
    {stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28, timeout: 3 * 3600000});
} catch (error) { log(`grading error: ${error.message.slice(0, 300)}`); }
execFileSync(process.execPath, [path.join(bench, 'report.mjs')], {stdio: 'ignore'});
log('all done: bench/RESULTS.md written');

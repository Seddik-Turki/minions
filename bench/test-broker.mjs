// Test broker: watches <repo>/test-logs for request-<n>.json files written by run_tests.mjs,
// runs each command in the task's SWE-bench image via WSL Docker (checkout mounted at /testbed),
// and writes run-<n>.log and run-<n>.done. Started by bench/run.mjs outside the agent's sandbox.
// Usage: node test-broker.mjs <repoDir> <image> <setupScriptFile>
import {spawn} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, writeFileSync, createWriteStream, mkdirSync} from 'node:fs';
import path from 'node:path';
const [repo, image, setupFile] = process.argv.slice(2);
const setup = readFileSync(setupFile, 'utf8');
const logs = path.join(repo, 'test-logs');
mkdirSync(logs, {recursive: true});
const wslPath = '/mnt/' + repo[0].toLowerCase() + repo.slice(2).replace(/\\/g, '/');
const handled = new Set();
function runOne(n, command) {
  return new Promise(resolve => {
    const log = createWriteStream(path.join(logs, `run-${n}.log`));
    const child = spawn('wsl', ['-d', 'Ubuntu-24.04', '-e', 'docker', 'run', '--rm', '-v', `${wslPath}:/testbed`, image, 'bash', '-c', `${setup}\ncd /testbed\n${command}`],
      {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    child.stdout.pipe(log, {end: false});
    child.stderr.pipe(log, {end: false});
    const timer = setTimeout(() => { child.kill(); log.write('\n[test broker: killed after 15 minutes]\n'); }, 15 * 60000);
    child.on('close', code => {
      clearTimeout(timer);
      log.end(() => { writeFileSync(path.join(logs, `run-${n}.done`), String(code ?? 1)); resolve(); });
    });
  });
}
for (;;) {
  for (const f of readdirSync(logs)) {
    const m = /^request-(\d+)\.json$/.exec(f);
    if (!m || handled.has(m[1])) continue;
    handled.add(m[1]);
    let command;
    try { command = JSON.parse(readFileSync(path.join(logs, f), 'utf8')).command; } catch { command = null; }
    if (typeof command !== 'string' || !command.trim()) { writeFileSync(path.join(logs, `run-${m[1]}.log`), 'Invalid request\n'); writeFileSync(path.join(logs, `run-${m[1]}.done`), '2'); continue; }
    await runOne(m[1], command);
  }
  await new Promise(r => setTimeout(r, 400));
}

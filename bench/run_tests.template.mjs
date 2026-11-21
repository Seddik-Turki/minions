// Runs a shell command in this task's official SWE-bench test container (Linux), with this
// checkout mounted at /testbed. Usage: node run_tests.mjs "<command>"
// It writes a request file; the benchmark's test broker (outside your sandbox) runs it and
// writes test-logs/run-<n>.log. Output is printed when the run finishes.
import {mkdirSync, readdirSync, writeFileSync, existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const command = process.argv.slice(2).join(' ');
if (!command) { console.error('Usage: node run_tests.mjs "<test command>"  e.g. ' + __EXAMPLE__); process.exit(2); }
const logs = path.join(here, 'test-logs');
mkdirSync(logs, {recursive: true});
const n = readdirSync(logs).filter(f => f.startsWith('request-')).length + 1;
writeFileSync(path.join(logs, `request-${n}.json.tmp`), JSON.stringify({command}));
// Rename makes the request appear atomically to the broker.
(await import('node:fs')).renameSync(path.join(logs, `request-${n}.json.tmp`), path.join(logs, `request-${n}.json`));
const done = path.join(logs, `run-${n}.done`);
const deadline = Date.now() + 16 * 60000;
while (!existsSync(done)) {
  if (Date.now() > deadline) { console.log('[run_tests: no result after 16 minutes]'); process.exit(124); }
  await new Promise(r => setTimeout(r, 500));
}
const code = Number(readFileSync(done, 'utf8')) || 0;
process.stdout.write(readFileSync(path.join(logs, `run-${n}.log`), 'utf8'));
console.log(`\n[run_tests: exit code ${code}; full output saved to test-logs/run-${n}.log]`);
process.exit(code);

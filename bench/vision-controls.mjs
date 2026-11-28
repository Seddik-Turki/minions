import {spawnSync} from 'node:child_process';
import {randomInt} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {visionPng} from './vision-fixture.mjs';

const routes = JSON.parse(await readFile(new URL('../routes.json', import.meta.url), 'utf8'));
const route = routes.find(candidate => candidate.id === process.argv[2] && candidate.capabilities?.includes('vision'));
if (!route || process.argv.length !== 3) {
  console.error('Usage: node bench/vision-controls.mjs <named-vision-route>');
  console.error('Available routes: ' + routes.filter(r => r.capabilities?.includes('vision')).map(r => r.id).join(', '));
  process.exit(2);
}

const cli = fileURLToPath(new URL('../bin/free-sidekick.mjs', import.meta.url));
const workspace = await mkdtemp(path.join(tmpdir(), 'minions-vision-'));
const code = String(randomInt(100000, 1000000));
const task = 'Inspect the image. Return exactly the six visible digits, or NONE if there are no digits. Do not guess.';
try {
  for (const expected of [code, 'NONE']) {
    await writeFile(path.join(workspace, 'sample.png'), visionPng(expected === 'NONE' ? '' : expected));
    const args = {task, images: ['sample.png'], onlyRoute: route.id, compact: false};
    const request = {jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'delegate', arguments: args}};
    const child = spawnSync(process.execPath, [cli, 'serve', '--workspace', workspace], {
      env: {...process.env, SIDEKICK_MEMORY: path.join(workspace, 'history.ndjson')},
      input: JSON.stringify(request) + '\n', encoding: 'utf8', timeout: 150000, maxBuffer: 1024 * 1024
    });
    if (child.error) throw child.error;
    if (child.status !== 0) throw Error('MCP server exited with ' + (child.status ?? child.signal));
    const reply = JSON.parse(child.stdout);
    if (reply.error || reply.result?.isError) throw Error('MCP delegation failed: ' + JSON.stringify(reply.error ?? reply.result.content));
    const result = JSON.parse(reply.result.content[0].text);
    const attempts = result.attempts ?? [];
    const pinned = attempts.length === 1 && [route.id, route.profile].includes(attempts[0].route) &&
      result.served?.model === route.model && result.served?.provider === route.platform;
    const exact = result.answer?.trim() === expected;
    const passed = result.status === 'completed' && pinned && exact;
    console.log(JSON.stringify({fixture: expected === 'NONE' ? 'blank' : 'digits', expected, onlyRoute: route.id,
      served: result.served ?? null, status: result.status, attemptCount: attempts.length, pinned, exact, passed,
      reason: result.reasonCode ?? null, retryAt: result.retryAt ?? null}));
    if (!passed) process.exitCode = 1;
  }
} finally {
  await rm(workspace, {recursive: true, force: true, maxRetries: 3});
}

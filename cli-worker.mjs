// Runs a free model through an agent CLI (OpenCode) as a read-only worker.
//
// Safety (verified against OpenCode 2.3.1 on 2026-11-21):
// - `opencode run` normally talks to a background service that ignores the caller's config
//   and environment; without --standalone a "denied" shell still ran and files outside the
//   folder were read. --standalone starts a private server that reads our opencode.json.
// - The worker runs in a fresh temporary folder holding copies of only the authorized inputs,
//   with a dedicated agent whose write/shell/web/meta tools are off and external reads denied.
import {spawn, execFile} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const denied = {edit: 'deny', bash: 'deny', webfetch: 'deny', external_directory: 'deny'};
const lockedConfig = {
  $schema: 'https://opencode.ai/config.json',
  permission: denied,
  agent: {sidekick: {mode: 'primary', description: 'Read-only research worker',
    tools: {bash: false, shell: false, write: false, edit: false, patch: false, webfetch: false, websearch: false,
      task: false, todowrite: false, todoread: false, execute: false},
    permission: denied}}
};

export function findOpenCode() {
  const candidates = [process.env.SIDEKICK_OPENCODE_BIN,
    process.platform === 'win32' && path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe'),
    path.join(os.homedir(), '.opencode', 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode')];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter))
    candidates.push(path.join(dir, process.platform === 'win32' ? 'opencode.exe' : 'opencode'));
  return candidates.find(file => file && existsSync(file)) ?? null;
}

// Map harness input names to safe file names inside the worker folder.
function localName(name) {
  if (name === '<terminal>') return 'terminal-output.log';
  if (/^https?:\/\//.test(name)) {
    const url = new URL(name);
    return 'docs/' + (url.pathname.split('/').filter(Boolean).slice(-2).join('-') || 'document').replace(/[^\w.-]/g, '_') + '.txt';
  }
  const safe = path.normalize(name).replace(/^(\.\.[\\/])+/, '');
  if (path.isAbsolute(safe) || safe.startsWith('..')) throw Error('Unsafe input name');
  return safe;
}

function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
  else child.kill('SIGKILL');
}

export async function runCliWorker({model, task, items, signal, onStepUsage, timeoutMs = 120000}) {
  const bin = findOpenCode();
  if (!bin) throw Object.assign(Error('OpenCode CLI not found'), {reason: 'model_unavailable'});
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sidekick-cli-'));
  const names = [];
  try {
    await writeFile(path.join(dir, 'opencode.json'), JSON.stringify(lockedConfig));
    for (const [name, content] of items) {
      const local = localName(name);
      await mkdir(path.dirname(path.join(dir, local)), {recursive: true});
      await writeFile(path.join(dir, local), content);
      names.push(local + (local !== name ? ` (supplied as ${name})` : ''));
    }
    const prompt = `${task}\n\nInputs in this folder: ${names.join(', ') || 'none'}.\n` +
      'Read only these files with your read/search tools. Cite file:line for every claim. You cannot run commands or change files; just answer.';
    const args = ['run', '--standalone', '--model', model, '--agent', 'sidekick', '--format', 'json', '--archived', prompt];
    const receipt = {tools: [], inputTokens: 0, outputTokens: 0, texts: []};
    await new Promise((resolve, reject) => {
      // Never use a shell: the prompt is an argument. A .mjs/.js "binary" (tests, wrappers) runs via node.
      const [command, argv] = /\.[cm]?js$/i.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args];
      const child = spawn(command, argv, {cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: {...process.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(lockedConfig)}});
      const timer = setTimeout(() => { killTree(child); reject(Object.assign(Error('CLI worker timed out'), {name: 'TimeoutError'})); }, timeoutMs);
      const onAbort = () => { killTree(child); reject(signal.reason ?? Error('Cancelled')); };
      signal?.addEventListener('abort', onAbort, {once: true});
      let buffer = '', stepTexts = [], providerError = null;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          let event;
          try { event = JSON.parse(line); } catch { continue; }
          if (event.type === 'step_start') stepTexts = [];
          else if (event.type === 'text' && typeof event.part?.text === 'string') stepTexts.push(event.part.text);
          else if (event.type === 'tool_use' && event.part?.tool) {
            receipt.tools.push(event.part.tool);
            if (!['read', 'glob', 'grep', 'list'].includes(event.part.tool)) receipt.unexpectedTools = true;
          } else if (event.type === 'step_finish') {
            const tokens=event.part?.tokens;
            const input=Number.isSafeInteger(tokens?.input) && tokens.input>=0 ? tokens.input : null;
            const output=Number.isSafeInteger(tokens?.output) && tokens.output>=0 ? tokens.output : null;
            onStepUsage?.(input,output);
            receipt.inputTokens=input===null || receipt.inputTokens===null ? null : receipt.inputTokens+input;
            receipt.outputTokens=output===null || receipt.outputTokens===null ? null : receipt.outputTokens+output;
            if (event.part?.reason === 'stop') receipt.texts = stepTexts;
          } else if (event.type === 'error') providerError = event.error;
        }
      });
      child.stderr.on('data', () => {});
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (providerError) {
          const error = Error('OpenCode: ' + String(providerError.message ?? providerError.type).slice(0, 200));
          error.reason = /no-route|unavailable|not found/i.test(JSON.stringify(providerError)) ? 'model_unavailable'
            : /rate|limit|quota/i.test(JSON.stringify(providerError)) ? 'rate_limited' : 'upstream_error';
          return reject(error);
        }
        if (code !== 0) return reject(Error(`OpenCode exited with code ${code}`));
        resolve();
      });
    });
    const answer = receipt.texts.join('\n').trim();
    if (!answer) throw Error('Worker returned no answer');
    return {answer, tools: receipt.tools, inputTokens: receipt.inputTokens, outputTokens: receipt.outputTokens, unexpectedTools: Boolean(receipt.unexpectedTools)};
  } finally {
    await rm(dir, {recursive: true, force: true}).catch(() => {});
  }
}

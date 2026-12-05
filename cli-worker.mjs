// Runs a free model through an agent CLI (OpenCode) as a read-only worker.
//
// Safety (verified against OpenCode 2.3.1 on 2026-11-21):
// - `opencode run` normally talks to a background service that ignores the caller's config
//   and environment; without --standalone a "denied" shell still ran and files outside the
//   folder were read. --standalone starts a private server that reads our opencode.json.
// - The worker runs in a fresh temporary folder holding copies of only the authorized inputs,
//   with a dedicated agent whose write/shell/web/meta tools are off and external reads denied.
import {spawn, execFile} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {accessSync, constants, realpathSync, statSync} from 'node:fs';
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

// Script shims (npm puts opencode.cmd and opencode.ps1 on the Windows PATH) are never run: the worker
// spawns without a shell, and a shim would hand our arguments to a command interpreter.
const shim = /\.(?:cmd|bat|ps1)$/i;
const nodeScript = /\.[cm]?js$/i;
function regularFile(file, mode) {
  try {
    if (mode !== undefined) accessSync(file, mode);
    return statSync(file).isFile();
  }
  catch { return false; }
}
// A Windows npm global install: a PATH folder holding the opencode.cmd shim and, below it, the package's
// own executable. Only a regular file that really lies inside that package folder is accepted.
function npmGlobalOpenCode(dir) {
  if (!regularFile(path.join(dir, 'opencode.cmd'))) return null;
  for (const name of ['@opencode/cli', 'opencode-ai']) {
    try {
      const packageDir = realpathSync(path.join(dir, 'node_modules', name));
      const exe = realpathSync(path.join(packageDir, 'bin', 'opencode.exe'));
      if (exe.toLowerCase().startsWith(packageDir.toLowerCase() + path.sep) && statSync(exe).isFile()) return exe;
    } catch { /* The package or its executable may be absent. */ }
  }
  return null;
}
export function discoverOpenCode() {
  const windows = process.platform === 'win32';
  const configured = process.env.SIDEKICK_OPENCODE_BIN;
  let configuredBin = configured;
  if (configured && shim.test(configured)) {
    configuredBin = windows && /^opencode\.(cmd|ps1)$/i.test(path.basename(configured)) && regularFile(configured)
      ? npmGlobalOpenCode(path.dirname(configured)) : null;
  }
  const runnable = file => regularFile(file, windows ? undefined : nodeScript.test(file) ? constants.R_OK : constants.X_OK);
  if (configuredBin && runnable(configuredBin)) return {bin: path.resolve(configuredBin), ignoredOverride: false};
  const ignoredOverride = Boolean(configured);
  const candidates = [
    windows && path.isAbsolute(process.env.LOCALAPPDATA ?? '') && path.join(process.env.LOCALAPPDATA, 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe'),
    path.join(os.homedir(), '.opencode', 'bin', windows ? 'opencode.exe' : 'opencode')];
  const found = candidates.find(file => file && runnable(file));
  if (found) return {bin: path.resolve(found), ignoredOverride};
  for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
    const dir = windows && entry.startsWith('"') && entry.endsWith('"') ? entry.slice(1, -1) : entry;
    if (!dir) continue;
    const exe = path.join(dir, windows ? 'opencode.exe' : 'opencode');
    if (runnable(exe)) return {bin: path.resolve(exe), ignoredOverride};
    const npm = windows ? npmGlobalOpenCode(dir) : null;
    if (npm) return {bin: npm, ignoredOverride};
  }
  return {bin: null, ignoredOverride};
}

export function findOpenCode() {
  return discoverOpenCode().bin;
}

// The isolated worker needs every one of these `opencode run` options (see the notes at the top). Older
// releases lack some (the npm 1.19.6 build has neither --standalone nor --archived), and running without
// them would drop the isolation, so such a CLI is refused before any work or input reaches it.
export const requiredRunFlags = ['--standalone', '--model', '--agent', '--format', '--archived'];
// Allowlisted environment with every home and data folder pointing at an empty profile folder.
function isolatedEnv(profile, extra = {}) {
  const env = {...extra};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'TMPDIR', 'ComSpec', 'PATHEXT', 'LANG', 'LC_ALL',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) {
    env[key] = profile;
  }
  return env;
}
const commandFor = (bin, args) => nodeScript.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args];
// Read `opencode run --help` (no prompt, no inputs, no model call) in an empty folder and profile.
async function readRunHelp(bin, timeoutMs) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sidekick-cli-check-'));
  try {
    const profile = path.join(root, 'profile');
    await mkdir(profile);
    return await new Promise((resolve, reject) => {
      const [command, argv] = commandFor(bin, ['run', '--help']);
      const child = spawn(command, argv, {cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: isolatedEnv(profile)});
      let text = '', timedOut = false;
      const take = chunk => { if (text.length < 262144) text += chunk; };
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', take); child.stderr.on('data', take);
      const fail = () => reject(Object.assign(Error(`OpenCode at ${bin} did not answer "run --help" within ${Math.round(timeoutMs / 1000)} s`), {transient: true}));
      let fallback;
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
        fallback = setTimeout(fail, 2000); // do not wait for an unresponsive process forever
        fallback.unref();
      }, timeoutMs);
      child.on('error', error => { clearTimeout(timer); clearTimeout(fallback); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        clearTimeout(fallback);
        if (timedOut) return fail();
        if (code !== 0) return reject(Object.assign(Error('OpenCode run --help failed (exit ' + code + ')'), {transient: true}));
        resolve(text);
      });
    });
  } finally {
    await rm(root, {recursive: true, force: true, maxRetries: 3}).catch(() => {});
  }
}
const preflights = new Map();
// Whether this OpenCode CLI offers every option the isolated worker relies on. Cached per binary path and
// file version; a timeout is not cached, so a slow first start can be retried.
export async function openCodePreflight(bin, {timeoutMs = 15000} = {}) {
  let key;
  try { const file = statSync(bin); key = `${bin}\0${file.mtimeMs}\0${file.size}`; }
  catch { return {ok: false, missing: [], reason: `OpenCode CLI not found at ${bin}.`}; }
  if (!preflights.has(key)) preflights.set(key, readRunHelp(bin, timeoutMs).then(help => {
    const missing = requiredRunFlags.filter(flag => !new RegExp(`(?:^|[\\s,\\[(])${flag}(?![\\w-])`, 'm').test(help));
    return missing.length ? {ok: false, missing, reason: `OpenCode at ${bin} does not list ${missing.join(', ')} in "opencode run --help". ` +
      'Minions needs these options to keep OpenCode workers isolated, so it will not use this version. ' +
      'Set SIDEKICK_OPENCODE_BIN to a compatible executable whose "run --help" lists those options.'} : {ok: true, missing: []};
  }, error => {
    // Retry timeouts and temporary resource errors on the next check.
    const transient = Boolean(error.transient || (error.code && !['ENOENT', 'EACCES', 'EPERM'].includes(error.code)));
    const retry = transient ? ' Retry the original command to check OpenCode again.' : '';
    return {ok: false, missing: [], transient, reason: `Could not check OpenCode at ${bin}: ${error.message}.${retry}`};
  }));
  const result = await preflights.get(key);
  if (result.transient) preflights.delete(key);
  return result;
}

function restoreCitations(answer, inputs) {
  const restore = text => text.replace(/\binputs[\\/](\d+)\.txt(?=:\d+\b)/g,
    (match, number) => inputs.get('inputs/' + number + '.txt') ?? match);
  const fence = /^(`{3,}|~{3,})(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n(`{3,}|~{3,})$/i.exec(answer);
  const body = fence && fence[3].startsWith(fence[1]) ? fence[2] : answer;
  try { JSON.parse(body); }
  catch { return restore(answer); }
  // Rewrite only string tokens. Re-serializing the document can round numeric labels.
  return answer.replace(/"(?:\\[\s\S]|[^"\\])*"/g, token => {
    const original = JSON.parse(token);
    const updated = restore(original);
    return updated === original ? token : JSON.stringify(updated);
  });
}

function openCodeFailure(event) {
  const status = Number(event.data?.statusCode ?? event.statusCode ?? event.status);
  const message = String(event.data?.message ?? event.message ?? event.type ?? event.name ?? 'Unknown error');
  const diagnostic = [event.name, event.type, event.code, event.data?.code, message].filter(Boolean).join(' ');
  let reason = 'upstream_error';
  if (status === 429) reason = 'rate_limited';
  else if (status === 413) reason = 'context_too_large';
  else if (!(status >= 500)) {
    if (/rate[ _-]?limit|too many requests|quota[ _-](?:exceeded|exhausted)|resource[ _-]exhausted/i.test(diagnostic))
      reason = 'rate_limited';
    else if (/context[ _-](?:length|window|limit).{0,35}(?:exceed|too (?:long|large))|maximum context length/i.test(diagnostic))
      reason = 'context_too_large';
    else if (/no[ _-]?route|model.{0,70}(?:not[ _-]?found|unavailable|not available|does not exist)/i.test(diagnostic))
      reason = 'model_unavailable';
  }
  const error = Object.assign(Error('OpenCode: ' + message.slice(0, 200)), {reason});
  if (reason === 'rate_limited') {
    const headers = event.data?.responseHeaders ?? event.responseHeaders ?? {};
    const header = Object.entries(headers).find(([name]) => name.toLowerCase() === 'retry-after');
    if (typeof header?.[1] === 'string') error.retryAfter = header[1].trim();
  }
  return error;
}

function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
  else child.kill('SIGKILL');
}

export async function runCliWorker({model, task, items, signal, onStepUsage, onTool, timeoutMs = 120000}) {
  const bin = findOpenCode();
  if (!bin) throw Object.assign(Error('OpenCode CLI not found'), {reason: 'model_unavailable'});
  // Refuse a CLI without the isolation options before any input is staged or task text is passed to it.
  signal?.throwIfAborted();
  // A cancel ends the wait at once; the shared check itself stays bounded by its own timeout. The listener is
  // removed afterwards, so a later cancel cannot reject an abandoned promise.
  let onAbort;
  const cancelled = new Promise((_, reject) => { onAbort = () => reject(signal.reason ?? Error('Cancelled')); });
  signal?.addEventListener('abort', onAbort, {once: true});
  let preflight;
  try { preflight = await Promise.race([openCodePreflight(bin), cancelled]); }
  finally { signal?.removeEventListener('abort', onAbort); }
  signal?.throwIfAborted();
  if (!preflight.ok) throw Object.assign(Error(preflight.reason), {reason: 'model_unavailable'});
  const root = await mkdtemp(path.join(os.tmpdir(), 'sidekick-cli-'));
  const dir = path.join(root, 'work');
  const profile = path.join(root, 'profile');
  const inputs = new Map();
  try {
    await Promise.all([mkdir(dir), mkdir(profile)]);
    const env = isolatedEnv(profile, {OPENCODE_CONFIG_CONTENT: JSON.stringify(lockedConfig)});
    await writeFile(path.join(dir, 'opencode.json'), JSON.stringify(lockedConfig));
    await mkdir(path.join(dir, 'inputs'));
    for (const [name, content] of items) {
      const staged = 'inputs/' + (inputs.size + 1) + '.txt';
      await writeFile(path.join(dir, staged), content);
      inputs.set(staged, name);
    }
    const prompt = task + '\n\nInput paths and their source names: ' + JSON.stringify(Object.fromEntries(inputs)) +
      '\nRead only the staged inputs with your read/search tools. In prose, cite each claim as inputs/N.txt:line. For a requested JSON answer, return only valid JSON matching the requested structure. The whole reply must parse with JSON.parse. Omit Markdown fences, inline comments and trailing citations. Put evidence only in fields the caller requested. You cannot run commands or change files.' +
      ([...inputs.values()].includes('<terminal>') ? ' Use the staged file row for a terminal excerpt citation. Numbers embedded in its text refer to the original source.' : '');
    const args = ['run', '--standalone', '--model', model, '--agent', 'sidekick', '--format', 'json', '--archived', prompt];
    const receipt = {tools: [], inputTokens: 0, outputTokens: 0, texts: []};
    // A cancel during the setup above never reaches the abort listener below (it is added after the spawn),
    // so check before starting a CLI process that nobody is waiting for.
    signal?.throwIfAborted();
    await new Promise((resolve, reject) => {
      // Never use a shell: the prompt is an argument. A .mjs/.js "binary" (tests, wrappers) runs via node.
      const [command, argv] = commandFor(bin, args);
      const child = spawn(command, argv, {cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env});
      const timer = setTimeout(() => { killTree(child); reject(Object.assign(Error('CLI worker timed out'), {name: 'TimeoutError'})); }, timeoutMs);
      const onAbort = () => { killTree(child); reject(signal.reason ?? Error('Cancelled')); };
      signal?.addEventListener('abort', onAbort, {once: true});
      let stepTexts = [], providerError = null;
      let stopped = false;
      const events = createInterface({input: child.stdout, crlfDelay: Infinity});
      events.on('line', line => {
        if (stopped) return;
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (!event || typeof event !== 'object') return;
        if (event.type === 'step_start') stepTexts = [];
        else if (event.type === 'text' && typeof event.part?.text === 'string') stepTexts.push(event.part.text);
        else if (event.type === 'tool_use' && event.part?.tool) {
          const name = event.part.tool;
          const unexpected = !['read', 'glob', 'grep', 'list'].includes(name);
          if (unexpected) receipt.unexpectedTools = true;
          const status = event.part.state?.status;
          const completed = status === undefined || status === 'completed';
          if (completed) receipt.tools.push(name);
          onTool?.(name, completed, unexpected);
        } else if (event.type === 'step_finish') {
          const tokens=event.part?.tokens;
          const input=Number.isSafeInteger(tokens?.input) && tokens.input>=0 ? tokens.input : null;
          const output=Number.isSafeInteger(tokens?.output) && tokens.output>=0 ? tokens.output : null;
          const cost = event.part?.cost;
          const reportedCost = Number.isFinite(cost) && cost >= 0 ? cost : null;
          onStepUsage?.(input,output,reportedCost,tokens?.cache);
          receipt.inputTokens=input===null || receipt.inputTokens===null ? null : receipt.inputTokens+input;
          receipt.outputTokens=output===null || receipt.outputTokens===null ? null : receipt.outputTokens+output;
          if (reportedCost > 0) {
            // A positive cost is visible only after its step ends. Stop before another step can start.
            stopped = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            killTree(child);
            reject(Object.assign(Error('OpenCode reported a positive step cost'), {reason: 'paid_usage_reported'}));
            return;
          }
          if (event.part?.reason === 'stop') receipt.texts = stepTexts;
        } else if (event.type === 'error') providerError = event.error;
      });
      child.stderr.on('data', () => {});
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (providerError) return reject(openCodeFailure(providerError));
        if (code !== 0) return reject(Error(`OpenCode exited with code ${code}`));
        resolve();
      });
    });
    const answer = restoreCitations(receipt.texts.join('\n').trim(), inputs);
    if (!answer) throw Error('Worker returned no answer');
    return {answer, tools: receipt.tools, inputTokens: receipt.inputTokens, outputTokens: receipt.outputTokens, unexpectedTools: Boolean(receipt.unexpectedTools)};
  } finally {
    await rm(root, {recursive: true, force: true, maxRetries: 3}).catch(() => {});
  }
}

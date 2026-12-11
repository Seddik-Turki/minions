#!/usr/bin/env node
// free-sidekick: free-tier workers for Claude Code and Codex.
// One Node entry point replaces the PowerShell launcher, so a host only needs `node` on PATH.
//
//   free-sidekick serve   [--workspace DIR]            MCP server on stdio (what hosts launch)
//   free-sidekick install [--workspace DIR] [--scope project|user] [--host claude|codex|both] [--fallback FreeOnly|AllowNative]
//   free-sidekick keys set <provider> [--account ID]  Save a key, or use keys login openrouter for browser consent
//   free-sidekick account status|probe|enable|disable antigravity  Manage a workspace worker (--personal-free for probe/enable)
//   free-sidekick local [list|use <model>|off] [--runtime ollama|lmstudio|llamacpp]  Select a local tool-capable worker
//   free-sidekick captures list [--workspace DIR] [--limit N] [--before ID]  Read-only list of saved command captures
//   free-sidekick captures raw <id> <stdout|stderr> [--workspace DIR]  Exact bytes of one saved stream
//   free-sidekick doctor  [--workspace DIR]            Check keys, providers and host registrations
//   free-sidekick discover openrouter                  List current free tool-capable endpoints
//   free-sidekick probe   [ROUTE] [--workspace DIR]    Live tool-use check against one free route
import {existsSync, readFileSync, writeFileSync, mkdirSync, openSync, closeSync, unlinkSync, renameSync, chmodSync, statSync, lstatSync, realpathSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {ignoredAddressTimeoutOverride} from './network-defaults.mjs';
import {getDefaultAutoSelectFamilyAttemptTimeout} from 'node:net';
import {historyPath,utcTimestamp} from './history.mjs';
import {parseEnv} from 'node:util';
import {localRuntimes, localRuntimeIds, localEnvNames, isLocalRuntime} from '../local-runtimes.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binPath = fileURLToPath(import.meta.url);
const providerCatalog = JSON.parse(readFileSync(path.join(packageRoot, 'providers.json'), 'utf8')).filter(p=>!p.researchOnly);
const keyed = providerCatalog.filter(p => p.keyEnv);
// File names for saved keys; the first three match the earlier PowerShell installer.
const legacyNames = {nvidia: 'Nvidia', groq: 'Groq', openrouter: 'OpenRouter'};
const providers = Object.fromEntries(keyed.map(p => [p.id, legacyNames[p.id] ?? p.id[0].toUpperCase() + p.id.slice(1)]));
const providerById = Object.fromEntries(providerCatalog.map(p => [p.id, p]));
const keyVariable = id => providerById[id].keyEnv;
const forwardedVariables = [...new Set([...providerCatalog.flatMap(p => [p.keyEnv, p.accountEnv, p.optInEnv]).filter(Boolean),
  'SIDEKICK_ENV_FILE', 'SIDEKICK_OPENCODE_BIN', 'SIDEKICK_OPENCODE_CLI',
  'SIDEKICK_CONFIDENTIAL', 'SIDEKICK_CODEX_FREE_MODEL', 'SIDEKICK_OPENROUTER_DISCOVERY', ...localEnvNames, 'SIDEKICK_ANTIGRAVITY_FREE', 'FREELLMAPI_URL', 'FREELLMAPI_ADMIN_TOKEN', 'FREELLMAPI_API_KEY'])];
// Keys from Free Sidekick's own .env (or SIDEKICK_ENV_FILE). A project's .env is never read:
// it may hold paid keys, and generic names like GEMINI_API_KEY are only trusted here.
const envFilePath = () => process.env.SIDEKICK_ENV_FILE || path.join(packageRoot, '.env');
let retiredEnvNames = [];
function loadEnvFile() {
  const file = envFilePath();
  if (!existsSync(file)) return;
  let values;
  try { values = parseEnv(readFileSync(file, 'utf8')); }
  catch { console.error(`free-sidekick: could not parse ${file}`); return; }
  retiredEnvNames = ['SIDEKICK_MISTRAL_FREE_KEY', 'MISTRAL_API_KEY'].filter(name => values[name]?.trim());
  if (values.SIDEKICK_CODEX_FREE_MODEL && !process.env.SIDEKICK_CODEX_FREE_MODEL) process.env.SIDEKICK_CODEX_FREE_MODEL=values.SIDEKICK_CODEX_FREE_MODEL.trim();
  if (['0','1'].includes(values.SIDEKICK_OPENROUTER_DISCOVERY) && !process.env.SIDEKICK_OPENROUTER_DISCOVERY) process.env.SIDEKICK_OPENROUTER_DISCOVERY=values.SIDEKICK_OPENROUTER_DISCOVERY;
  if (values.SIDEKICK_ANTIGRAVITY_FREE==='1' && !process.env.SIDEKICK_ANTIGRAVITY_FREE) process.env.SIDEKICK_ANTIGRAVITY_FREE='1';
  for (const name of localEnvNames) if (values[name] && !process.env[name]) process.env[name] = values[name].trim();
  for (const p of providerCatalog) {
    for (const name of [p.keyEnv, ...(p.aliasEnv ?? [])].filter(Boolean)) {
      if (values[name] && !process.env[p.keyEnv]) process.env[p.keyEnv] = values[name].trim();
    }
    for (const name of [p.accountEnv, ...(p.accountAliasEnv ?? [])].filter(Boolean))
      if (p.accountEnv && values[name] && !process.env[p.accountEnv]) process.env[p.accountEnv] = values[name].trim();
  }
}
// Non-secret settings (e.g. a Cloudflare account ID) live beside the history file.
const settingsFile = () => path.join(os.homedir(), '.free-sidekick', 'settings.json');
function loadSettings() {
  try {
    for (const [name, value] of Object.entries(JSON.parse(readFileSync(settingsFile(), 'utf8'))))
      if (/^SIDEKICK_[A-Z_]+$/.test(name) && typeof value === 'string' && !process.env[name]) process.env[name] = value;
  } catch {}
}
function saveSetting(name, value) {
  let settings = {};
  try { settings = JSON.parse(readFileSync(settingsFile(), 'utf8')); } catch {}
  settings[name] = value;
  atomicWrite(settingsFile(), JSON.stringify(settings, null, 2) + '\n');
}
const isWindows = process.platform === 'win32';
const windowsKeyTimeoutMs = 60000;
const windowsPowerShell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function parseArgs(argv,booleanFlags=[]) {
  const options = {_: []};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { options._.push(arg); continue; }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (inline === undefined && booleanFlags.includes(name)) { options[name] = true; continue; }
    options[name] = inline ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
  }
  return options;
}
function tokenBudgetOptions(options) {
  if ((options['prompt-tokens'] === undefined) !== (options['output-tokens'] === undefined))
    fail('Supply --prompt-tokens and --output-tokens together');
  const budgets={};
  for(const [flag,key] of [['prompt-tokens','promptTokens'],['output-tokens','outputTokens']]) {
    if(options[flag]===undefined) continue;
    if(typeof options[flag]!=='string' || !/^[1-9]\d*$/.test(options[flag])) fail('Expected a positive integer for --'+flag);
    const value=Number(options[flag]);
    if (!Number.isSafeInteger(value)) fail('--'+flag+' must be at most '+Number.MAX_SAFE_INTEGER);
    budgets[key]=value;
  }
  return budgets;
}

function boundedReadWriter(limit) {
  if (limit !== undefined && (typeof limit !== 'string' || !/^\d+$/.test(limit) || !Number.isSafeInteger(Number(limit))))
    fail('--max-bytes requires a nonnegative safe integer');
  return (body, hint = '') => {
    const bytes = Buffer.byteLength(body);
    if (limit !== undefined && bytes > Number(limit)) fail('Read requires '+bytes+' bytes (limit '+limit+')'+hint);
    process.stdout.write(body);
  };
}
function fail(message) { console.error('free-sidekick: ' + message); process.exit(1); }
function atomicWrite(file, text, mode) {
  mkdirSync(path.dirname(file), {recursive: true});
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temp, 'wx', mode);
  try {
    try {
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}
function antigravityPreference(workspace) {
  const identity = isWindows ? workspace.toLowerCase() : workspace;
  const key = createHash('sha256').update(identity).digest('hex');
  return path.join(os.homedir(), '.free-sidekick', 'workspaces', key, 'antigravity');
}
function emptyLocalInventory(runtime) {
  return runtime.label + ' is reachable but lists no models. Load a tool-capable model and retry. Tool setup: ' + runtime.docs;
}

function workspaceFrom(options, missingMessage) {
  const dir = options.workspace || process.env.SIDEKICK_ROOT || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  if (typeof dir !== 'string') fail('--workspace requires a directory path.');
  const info = statSync(dir, {throwIfNoEntry: false});
  if (!info) fail(missingMessage ?? `Workspace not found: ${dir}`);
  if (!info.isDirectory()) fail(`Workspace must be a directory: ${dir}`);
  return path.resolve(dir);
}

// ---------- Keys ----------
const windowsKeyDir = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'FreeSidekick', 'keys');
const posixKeyFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'free-sidekick', 'keys.json');

// Windows PowerShell 5.1 needs its own modules for DPAPI when launched by PowerShell 7.
function windowsKeyEnvironment(extra) {
  const env={...process.env,...extra};
  for(const name of Object.keys(env)) if(name.toLowerCase()==='psmodulepath') delete env[name];
  env.PSModulePath=path.join(path.dirname(windowsPowerShell),'Modules');
  return env;
}

// Fills missing SIDEKICK_*_FREE_KEY variables from the per-user store. Never prints key values.
function loadSavedKeys(ids = Object.keys(providers)) {
  const missing = ids.filter(id => !process.env[keyVariable(id)]);
  if (!missing.length) return;
  if (isWindows) {
    const files = missing.map(id => [id, path.join(windowsKeyDir(), providers[id] + '.dpapi')]).filter(([, file]) => existsSync(file));
    if (!files.length || !existsSync(windowsPowerShell)) return;
    // DPAPI (CurrentUser) files written by ConvertFrom-SecureString; Windows PowerShell 5.1 ships with Windows.
    const script = `$ErrorActionPreference='Stop'; $out=@{}; foreach($pair in $env:SIDEKICK_KEY_FILES.Split('|')){ $id,$file=$pair.Split('>',2);
      try {
        $s=Get-Content -Raw -LiteralPath $file | ConvertTo-SecureString; $b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s);
        try { $out[$id]=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
      } catch { $out[$id]=$null }
    }
      [Console]::Out.Write(($out | ConvertTo-Json -Compress))`;
    const result = spawnSync(windowsPowerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      env: windowsKeyEnvironment({SIDEKICK_KEY_FILES: files.map(([id, file]) => `${id}>${file}`).join('|')}), encoding: 'utf8', timeout: windowsKeyTimeoutMs, windowsHide: true});
    if (result.status !== 0) {
      console.error(result.error?.code === 'ETIMEDOUT'
        ? 'free-sidekick: Windows PowerShell timed out while reading saved keys.'
        : 'free-sidekick: could not decrypt saved keys for this Windows user.');
      return;
    }
    try {
      const saved=JSON.parse(result.stdout);
      for(const [id] of files) {
        if(saved[id]) process.env[keyVariable(id)]=saved[id];
        else console.error('free-sidekick: could not decrypt the saved '+id+' key for this Windows user.');
      }
    }
    catch { console.error('free-sidekick: saved key store is unreadable.'); }
  } else if (existsSync(posixKeyFile())) {
    try {
      const saved = JSON.parse(readFileSync(posixKeyFile(), 'utf8'));
      for (const id of missing) if (saved[id]) process.env[keyVariable(id)] = saved[id];
    } catch { console.error('free-sidekick: saved key store is unreadable.'); }
  }
}

async function readHidden(prompt) {
  if (!process.stdin.isTTY) {
    let data = '';
    for await (const chunk of process.stdin) data += chunk;
    return data.trim();
  }
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  return new Promise(resolve => {
    let value = '';
    process.stdin.on('data', function onData(chunk) {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004' || ch === '\u0003') {
          process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', onData);
          process.stdout.write('\n');
          if (ch === '\u0003') process.exit(130);
          resolve(value.trim());
          return;
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    });
  });
}

function checkAccount(provider, account) {
  if (!provider?.accountEnv) fail('This provider does not use an account ID.');
  if (typeof account !== 'string' || !/^[\w-]+$/.test(account)) {
    fail(`Supply the account ID with --account <id> for ${provider.label}.`);
  }
  return account;
}

async function loginOpenRouter(options) {
  const {authorizeOpenRouter}=await import('./openrouter-auth.mjs');
  let key;
  try {
    key=await authorizeOpenRouter(url=>console.log('Open this link on the same computer within five minutes. Keep this command running while you approve Minions in your browser.\n'+url));
  } catch (error) { fail(error.message); }
  await setKey('openrouter',options,key);
  return key;
}

async function setKey(id, options = {}, issuedKey) {
  if (!providers[id]) fail(`Unknown provider "${id}". Use one of: ${Object.keys(providers).join(', ')}`);
  const accountEnv = providerById[id].accountEnv;
  let account;
  if (accountEnv) {
    loadEnvFile();
    loadSettings();
    account = checkAccount(providerById[id], options.account ?? process.env[accountEnv]);
  }
  if (!issuedKey && providerById[id].signup) {
    const provider=providerById[id];
    if(provider.access==='free_trial_key') console.log(provider.freeTier);
    console.log(`Create a ${provider.access==='free_trial_key'?'trial':'free'} key at ${provider.signup}`);
  }
  if (isWindows) {
    const file = path.join(windowsKeyDir(), providers[id] + '.dpapi');
    mkdirSync(path.dirname(file), {recursive: true});
    // Read-Host -AsSecureString keeps the key out of this process and of shell history.
    const readSecret = issuedKey ? 'ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force' : `Read-Host 'Enter your ${providers[id]} free-tier key (free account, billing disabled)' -AsSecureString`;
    const staged = file + '.' + randomUUID() + '.tmp';
    const script = `$ErrorActionPreference='Stop'; $s=${readSecret};
      if(!$s.Length){ throw 'No key entered' };
      $s | ConvertFrom-SecureString | Set-Content -LiteralPath $env:SIDEKICK_KEY_FILE -NoNewline`;
    const result = spawnSync(windowsPowerShell, ['-NoLogo', '-NoProfile', '-Command', script], {
      stdio: issuedKey ? ['pipe', 'ignore', 'ignore'] : 'inherit',
      input: issuedKey,
      timeout: issuedKey ? windowsKeyTimeoutMs : undefined,
      env: windowsKeyEnvironment({SIDEKICK_KEY_FILE: staged})
    });
    try {
      if (result.status !== 0) throw Error('Encryption failed');
      renameSync(staged, file);
    } catch {
      if (existsSync(staged)) unlinkSync(staged);
      if (result.error?.code === 'ETIMEDOUT') fail('Windows PowerShell timed out while saving the key. Retry browser authorization.');
      fail('Key was not saved. Check that the key store directory is writable and the destination is a file.');
    }
    console.log(`Saved ${providers[id]} key, encrypted for this Windows user.`);
  } else {
    const value = issuedKey ?? await readHidden(`Enter your ${providers[id]} free-tier key: `);
    if (!value) fail('No key entered.');
    let file = posixKeyFile();
    try {
      if (lstatSync(file, {throwIfNoEntry: false})?.isSymbolicLink()) file = realpathSync(file);
    } catch {
      fail('Cannot resolve the existing key store. Check its symbolic link and permissions before retrying.');
    }
    const lock = file + '.lock';
    const writeError = 'Cannot save the provider key. Check that the key store directory is writable and has free space, then retry.';
    try {
      mkdirSync(path.dirname(file), {recursive: true});
      closeSync(openSync(lock, 'wx', 0o600));
    } catch (error) {
      if (error.code === 'EEXIST') fail(`Key store is busy. Retry after the other setup finishes. If it was interrupted, confirm all setup processes have exited before removing ${lock}.`);
      fail(writeError);
    }
    let failure;
    try {
      let saved = {};
      try {
        saved = JSON.parse(readFileSync(file, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') {
          failure = 'Cannot read the existing key store. Check its permissions and JSON before retrying.';
          throw error;
        }
      }
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
        failure = 'Invalid existing key store. Restore a JSON object of provider keys before retrying.';
        throw Error(failure);
      }
      saved[id] = value;
      atomicWrite(file, JSON.stringify(saved), 0o600);
      chmodSync(file, 0o600);
    } catch {
      failure ??= writeError;
    } finally {
      unlinkSync(lock);
    }
    if (failure) fail(failure);
    console.log(`Saved ${providers[id]} key to ${file} (readable only by you).`);
  }
  if (accountEnv) saveSetting(accountEnv, account);
}

// ---------- Optional FreeLLMAPI gateway ----------
// Enables gateway routes only when a profile is pinned to exactly that free model.
async function verifyGatewayRoutes() {
  const {FREELLMAPI_URL: url, FREELLMAPI_ADMIN_TOKEN: admin, FREELLMAPI_API_KEY: key} = process.env;
  if (!url) return;
  const base = new URL(url);
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1') { console.error('free-sidekick: FREELLMAPI_URL must be a loopback http URL; gateway ignored.'); return; }
  if (!admin || !key) { console.error('free-sidekick: FREELLMAPI_ADMIN_TOKEN and FREELLMAPI_API_KEY are required for the gateway.'); return; }
  const get = async endpoint => {
    const response = await fetch(new URL('/api/' + endpoint, base), {headers: {Authorization: 'Bearer ' + admin}, redirect: 'error', signal: AbortSignal.timeout(8000)});
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    return response.json();
  };
  try {
    const routes = JSON.parse(readFileSync(path.join(packageRoot, 'routes.json'), 'utf8'));
    const [keys, profiles, models] = await Promise.all([get('keys'), get('profiles'), get('models')]);
    const ready = [];
    for (const route of routes) {
      if (route.transport === 'direct') continue;
      const pool = keys.filter(k => k.enabled && k.platform === route.platform);
      if (!pool.length || pool.some(k => k.baseUrl || (route.platform === 'ovh' && !k.keyless))) continue;
      const rows = models.filter(m => m.enabled && m.platform === route.platform && m.modelId === route.model);
      const profile = profiles.find(p => p.name === route.profile);
      if (rows.length !== 1 || !profile || profile.auto_include_new_models || profile.routing_strategy !== 'priority') continue;
      const members = (await get(`profiles/${profile.id}/models`)).filter(m => m.enabled);
      if (members.length === 1 && members[0].model_db_id === rows[0].id) ready.push(route.id);
    }
    process.env.SIDEKICK_ROUTES = ready.join(',');
    process.env.SIDEKICK_GATEWAY = base.origin;
    process.env.SIDEKICK_KEY = key;
    process.env.SIDEKICK_AUTH_CHECK = 'Bearer ' + admin;
  } catch (error) {
    console.error(`free-sidekick: FreeLLMAPI gateway unavailable (${error.message}); direct providers remain available.`);
  }
  delete process.env.FREELLMAPI_ADMIN_TOKEN;
}

// True when ROUTE is a catalog OpenCode CLI route (e.g. oc-deepseek).
function isOpenCodeCliRoute(route) {
  if (typeof route !== 'string') return false;
  return JSON.parse(readFileSync(path.join(packageRoot, 'routes.json'), 'utf8'))
    .some(r => r.id === route && r.platform === 'opencode' && r.transport === 'cli');
}

function loadWorkspaceEnvironment(options) {
  const workspace = workspaceFrom(options);
  process.env.SIDEKICK_ROOT = workspace;
  process.env.SIDEKICK_MEMORY = historyPath(workspace);
  loadEnvFile();
  loadSettings();
  const preference = antigravityPreference(workspace);
  if (existsSync(preference)) {
    process.env.SIDEKICK_ANTIGRAVITY_FREE = readFileSync(preference, 'utf8').trim() === '1' ? '1' : '0';
  }
  return workspace;
}

async function prepareEnvironment(options, {openCodeOnly = false} = {}) {
  const workspace = loadWorkspaceEnvironment(options);
  if (openCodeOnly) {
    // A pinned OpenCode CLI probe uses neither Ollama nor the gateway. Clear both after
    // settings load so the worker module and gateway discovery make no network calls.
    for (const id of localRuntimeIds) process.env[localRuntimes[id].modelEnv] = '';
    delete process.env.FREELLMAPI_URL;
  }
  loadSavedKeys();
  await verifyGatewayRoutes();
  return workspace;
}

// ---------- Host registration ----------
const START = '<!-- free-sidekick:start -->', END = '<!-- free-sidekick:end -->';
const instruction = `${START}
free-sidekick gives you access to free workers through its \`delegate\` tool. If a known error string or name narrows a large log to a few lines, search for it yourself first. Delegate read-only investigation that would otherwise bring a lot of raw text into your context (long logs, raw terminal output, large source files, screenshots, public docs) instead of starting a native subagent, and whenever the user asks you to. Verify the evidence it cites. For parallel work, start each with \`background: true\` (or \`spawn\` where listed) and collect results with \`wait_many\`. Handle a question locally when one short read settles it, unless the user requests delegation. Follow the free-sidekick skill. Use native fallback only when the user's cost preference allows it.
${END}`;

function upsertManagedBlock(file, block) {
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const normalized = block.replace(/\n/g, eol);
  const start = current.indexOf(START), end = current.indexOf(END);
  const next = start >= 0 && end > start
    ? current.slice(0, start) + normalized + current.slice(end + END.length)
    : current + (current && !current.endsWith(eol) ? eol : '') + (current ? eol : '') + normalized + eol;
  if (next !== current) atomicWrite(file, next);
}

function writeClaudeProject(workspace, server) {
  const file = path.join(workspace, '.mcp.json');
  let config = {};
  if (existsSync(file)) {
    try { config = JSON.parse(readFileSync(file, 'utf8')); } catch { fail(`${file} is not valid JSON; fix it and rerun install.`); }
  }
  config.mcpServers = {...config.mcpServers, 'free-sidekick': {type: 'stdio', ...server}};
  atomicWrite(file, JSON.stringify(config, null, 2) + '\n');
  return file;
}

// Just enough TOML to find table headers and key definitions line by line. The state carries what is still
// open at the end of a line: a multi-line string ('"""' or "'''") and the nesting depth of arrays and inline
// tables, so a line that continues a value (such as "[1]" inside a multi-line array) is never read as a header.
function tomlScan(line, {open, depth}) {
  let i = 0;
  while (i < line.length) {
    if (open) {
      let end = line.indexOf(open, i);
      // In a basic multi-line string, a quote preceded by an odd number of backslashes is escaped.
      while (end >= 0 && open === '"""') {
        let slashes = 0;
        for (let j = end - 1; j >= 0 && line[j] === '\\'; j--) slashes++;
        if (slashes % 2 === 0) break;
        end = line.indexOf(open, end + 1);
      }
      if (end < 0) return {open, depth};
      i = end + 3;
      for (let extra = 0; extra < 2 && line[i] === open[0]; extra++) i++; // up to two quotes may end the content
      open = '';
      continue;
    }
    const c = line[i];
    if (c === '#') break;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) { open = line.slice(i, i + 3); i += 3; continue; }
    if (c === '"') { i++; while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1; i++; continue; }
    if (c === "'") { const end = line.indexOf("'", i + 1); i = end < 0 ? line.length : end + 1; continue; }
    if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && depth > 0) depth--;
    i++;
  }
  return {open, depth};
}
// A dotted key ("a", a."b", 'c'.d) starting at position i, with its decoded parts and the position after it.
function tomlKeyPath(line, i) {
  const space = () => { while (line[i] === ' ' || line[i] === '\t') i++; };
  const keys = [];
  for (;;) {
    space();
    let key = '';
    if (line[i] === '"') {
      i++;
      while (i < line.length && line[i] !== '"') {
        if (line[i] !== '\\') { key += line[i++]; continue; }
        const e = line[i + 1];
        const simple = {'"': '"', '\\': '\\', b: '\b', t: '\t', n: '\n', f: '\f', r: '\r'}[e];
        if (simple !== undefined) { key += simple; i += 2; continue; }
        const digits = e === 'u' ? 4 : e === 'U' ? 8 : 0;
        const hex = line.slice(i + 2, i + 2 + digits);
        if (!digits || !/^[0-9A-Fa-f]+$/.test(hex) || hex.length !== digits) return null;
        key += String.fromCodePoint(parseInt(hex, 16));
        i += 2 + digits;
      }
      if (line[i] !== '"') return null;
      i++;
    } else if (line[i] === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) return null;
      key = line.slice(i + 1, end);
      i = end + 1;
    } else {
      const bare = /^[A-Za-z0-9_-]+/.exec(line.slice(i));
      if (!bare) return null;
      key = bare[0];
      i += key.length;
    }
    keys.push(key);
    space();
    if (line[i] !== '.') break;
    i++;
    space();
  }
  return {keys, i};
}
// A table header ([a."b".'c'] or [[a.b]], optionally followed by a comment) with its decoded keys, or null.
function tomlHeader(line) {
  let i = /^[ \t]*/.exec(line)[0].length;
  if (line[i] !== '[') return null;
  const array = line[i + 1] === '[';
  const path = tomlKeyPath(line, i + (array ? 2 : 1));
  if (!path) return null;
  i = path.i;
  if (array ? line.slice(i, i + 2) !== ']]' : line[i] !== ']') return null;
  i += array ? 2 : 1;
  while (line[i] === ' ' || line[i] === '\t') i++;
  return i < line.length && line[i] !== '#' ? null : {keys: path.keys, array};
}
// The decoded key of a `key = value` line, or null.
function tomlAssignedKey(line) {
  const path = tomlKeyPath(line, /^[ \t]*/.exec(line)[0].length);
  return path && line[path.i] === '=' ? path.keys : null;
}
const isManagedPath = keys => keys[0] === 'mcp_servers' && keys[1] === 'free-sidekick';
// The [mcp_servers.free-sidekick] table as doctor sees it: null when there is no such table header (text in
// comments or multi-line strings does not count), otherwise its command and args when they are the
// JSON-compatible values `install` writes. Other values are left out, never interpreted.
function codexRegistration(text) {
  let entry = null, state = {open: '', depth: 0}, table = [];
  for (const line of text.split(/\r?\n/)) {
    const continuation = Boolean(state.open) || state.depth > 0;
    const header = continuation ? null : tomlHeader(line);
    if (!header) state = tomlScan(line, state);
    if (continuation) continue;
    if (header) {
      table = header.keys;
      if (!header.array && table.length === 2 && isManagedPath(table)) entry ??= {};
      continue;
    }
    const key = tomlAssignedKey(line);
    if (!entry || !key || table.length !== 2 || !isManagedPath(table) || key.length !== 1 || !['command', 'args'].includes(key[0])) continue;
    // install writes JSON-compatible values without a comment; parse that first so a " #" inside a path is kept.
    const value = line.slice(line.indexOf('=') + 1).trim();
    for (const candidate of [value, value.replace(/\s+#[^"\]]*$/, '')]) {
      try { entry[key[0]] = JSON.parse(candidate); break; } catch {}
    }
  }
  return entry;
}
// The new Codex config text: the existing file with any [mcp_servers.free-sidekick] tables (and their
// subtables) replaced by the managed block. Throws, writing nothing, if the server is also defined another way.
function codexConfigText(file, server) {
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = current.split(/\r?\n/);
  const kept = [], conflicts = [], sealed = [];
  let skipping = false, pending = [], state = {open: '', depth: 0}, table = [];
  for (const [index, line] of lines.entries()) {
    // Lines that continue a multi-line string or value are user text: never headers, keys or markers.
    const continuation = Boolean(state.open) || state.depth > 0;
    const header = continuation ? null : tomlHeader(line);
    if (!header) state = tomlScan(line, state);
    if (!continuation) {
      if (/^\s*#\s*free-sidekick:(start|end)/.test(line)) continue;
      if (header) {
        const managed = isManagedPath(header.keys);
        // Comments and blank lines after the managed table that lead into an unrelated table belong to it.
        if (skipping && !managed) kept.push(...pending);
        pending = [];
        skipping = managed;
        table = header.keys;
      } else if (skipping && /^\s*(#.*)?$/.test(line)) { pending.push(line); continue; }
      else if (skipping) pending = []; // a key of the managed table: comments before it were its own
      else {
        // The same server defined by dotted keys or an inline table cannot be replaced line by line.
        const key = tomlAssignedKey(line);
        const full = key ? [...table, ...key] : [];
        if (key && isManagedPath(full)) conflicts.push(index + 1);
        // An inline mcp_servers value is sealed: no table may be added to it later in the file.
        if (key && full.length === 1 && full[0] === 'mcp_servers') sealed.push(index + 1);
      }
    }
    if (!skipping) kept.push(line);
  }
  if (sealed.length) throw Error(`${file} assigns mcp_servers as a single value on line ${sealed.join(', ')}, which TOML ` +
    'does not let Minions extend. Minions left the file unchanged. Expand it into tables (for example ' +
    '[mcp_servers.other] with its keys on the following lines), then run install again.');
  if (conflicts.length) throw Error(`${file} defines mcp_servers.free-sidekick on line ${conflicts.join(', ')} with dotted keys ` +
    'or an inline table. Minions left the file unchanged so it does not write a second definition. Remove that definition ' +
    '(or move it into a [mcp_servers.free-sidekick] table), then run install again.');
  if (skipping) kept.push(...pending); // trailing comments after the managed table are the user's
  while (kept.length && !kept.at(-1).trim()) kept.pop();
  const toml = v => JSON.stringify(v);
  const block = ['# free-sidekick:start (managed by `free-sidekick install`)',
    '[mcp_servers.free-sidekick]',
    `command = ${toml(server.command)}`,
    `args = [${server.args.map(toml).join(', ')}]`,
    `env_vars = [${forwardedVariables.map(toml).join(', ')}]`,
    'startup_timeout_sec = 30',
    'tool_timeout_sec = 360',
    '# free-sidekick:end'];
  // Keep Windows line endings where the file already uses them.
  return [...kept, ...(kept.length ? [''] : []), ...block, ''].join(current.includes('\r\n') ? '\r\n' : '\n');
}
function writeCodexConfig(file, text) {
  atomicWrite(file, text);
  return file;
}

function inspectSkill(dir) {
  const target = path.join(dir, 'free-sidekick', 'SKILL.md');
  if (existsSync(target) && !/^---\s*\r?\nname:[ \t]*free-sidekick[ \t]*\r?\n/.test(readFileSync(target, 'utf8'))) {
    return {target,foreign:true,files:[]};
  }
  const folder=path.dirname(target);
  const manifest=path.join(folder,'.minions-installed.json');
  let hashes={};
  if(existsSync(manifest)) {
    try { hashes=JSON.parse(readFileSync(manifest,'utf8')); } catch {}
    if(!hashes || typeof hashes!=='object' || Array.isArray(hashes)) hashes={};
  }
  const digest=text=>createHash('sha256').update(text.replace(/\r\n/g,'\n')).digest('hex');
  const sources=['SKILL.md','MODELS.md','REFERENCE.md','validate-batch.mjs'].map(file=>path.join('skills','free-sidekick',file));
  sources.push(path.join('bench','plan-chart-growth-review.py'));
  const files=sources.map(source=>{
    const file=path.basename(source);
    const destination=path.join(folder,file);
    const next=readFileSync(path.join(packageRoot,source),'utf8');
    const nextHash=digest(next);
    const current=existsSync(destination)?digest(readFileSync(destination,'utf8')):null;
    let status='matches';
    if(current===null) status='missing';
    else if(current!==nextHash) status=current===hashes[file]?'updateAvailable':'preserve';
    return {file,destination,next,nextHash,status};
  });
  return {target,foreign:false,files,manifest,hashes};
}

function installSkill(dir) {
  const {target,foreign,files,manifest,hashes}=inspectSkill(dir);
  if(foreign) {
    console.warn(`Skipped ${target}: it contains a different skill.`);
    return null;
  }
  for(const {file,destination,next,nextHash,status} of files) {
    if(status==='preserve') {
      console.warn('Preserved locally changed or untracked skill file: '+destination);
      continue;
    }
    if(status!=='matches') atomicWrite(destination,next);
    hashes[file]=nextHash;
  }
  atomicWrite(manifest,JSON.stringify(hashes,null,2)+'\n');
  return target;
}

function installUsagePrompt(source, dir, filename='sidekick-usage.md') {
  const destination = path.join(dir, filename);
  const stamp = path.join(dir, '.minions-sidekick-usage.sha256');
  const digest = text => createHash('sha256').update(text.replace(/\r\n/g,'\n')).digest('hex');
  const next = readFileSync(path.join(packageRoot,source,filename),'utf8');
  if (existsSync(destination)) {
    const current = digest(readFileSync(destination,'utf8'));
    if (current !== digest(next) && (!existsSync(stamp) || current !== readFileSync(stamp,'utf8').trim())) {
      console.warn('Preserved locally changed or untracked prompt: '+destination);
      return null;
    }
  }
  atomicWrite(destination,next);
  atomicWrite(stamp,digest(next)+'\n');
  return destination;
}

function validateSetupFlags(options, extra = []) {
  const allowed = new Set(['_', 'workspace', 'scope', 'host', 'fallback', ...extra]);
  for (const [flag, value] of Object.entries(options)) {
    if (!allowed.has(flag)) fail(`Unknown setup option --${flag}. Run free-sidekick --help for supported options.`);
    if (flag !== '_' && (typeof value !== 'string' || !value.trim())) fail(`--${flag} requires a value.`);
  }
}

function installOptions(options) {
  const scope = options.scope ?? 'project';
  if (!['project', 'user'].includes(scope)) fail('--scope must be project or user');
  const requested = String(options.host ?? 'both').trim().toLowerCase();
  const hosts = requested === 'both' ? ['claude', 'codex'] : requested.split(',').map(h => h.trim()).filter(Boolean);
  if (!hosts.length || hosts.some(host=>!['claude','codex'].includes(host))) fail('--host must be claude, codex, both, or claude,codex');
  if (options.fallback!==undefined && !['FreeOnly','AllowNative'].includes(options.fallback)) fail('--fallback must be FreeOnly or AllowNative');
  return {scope,hosts};
}

async function install(options) {
  const {scope,hosts}=installOptions(options);
  const written = [];
  // Prepare the Codex config first: if it cannot be updated safely, stop before writing any file.
  const codexPlan = (file, server) => {
    try { return {file, text: codexConfigText(file, server)}; } catch (error) { fail(error.message); }
  };
  if (scope === 'project') {
    const workspace = workspaceFrom(options);
    const server = {command: process.execPath, args: [binPath, 'serve', '--workspace', workspace]};
    const codex = hosts.includes('codex') ? codexPlan(path.join(workspace, '.codex', 'config.toml'), server) : null;
    if (hosts.includes('claude')) {
      written.push(installUsagePrompt('commands', path.join(workspace,'.claude','commands')));
      written.push(writeClaudeProject(workspace, server), installSkill(path.join(workspace, '.claude', 'skills')));
      upsertManagedBlock(path.join(workspace, 'CLAUDE.md'), instruction); written.push(path.join(workspace, 'CLAUDE.md'));
    }
    if (hosts.includes('codex')) {
      written.push(installUsagePrompt('codex/skills/sidekick-usage',path.join(workspace,'.agents','skills','sidekick-usage'),'SKILL.md'));
      written.push(writeCodexConfig(codex.file, codex.text), installSkill(path.join(workspace, '.agents', 'skills')));
      upsertManagedBlock(path.join(workspace, 'AGENTS.md'), instruction); written.push(path.join(workspace, 'AGENTS.md'));
    }
    if (options.fallback) {
      atomicWrite(path.join(workspace, '.sidekick', 'fallback-policy'), options.fallback);
    }
  } else {
    // User scope: every project. Codex gets a global server; Claude Code uses the plugin.
    const userServer = {command: process.execPath, args: [binPath, 'serve']};
    const userCodexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const codex = hosts.includes('codex') ? codexPlan(path.join(userCodexHome, 'config.toml'), userServer) : null;
    if(options.fallback) {
      atomicWrite(path.join(os.homedir(),'.free-sidekick','fallback-policy'),options.fallback);
      console.log('User fallback policy for all Minions hosts: '+options.fallback+' (project policies take precedence).');
    }
    if (hosts.includes('codex')) {
      written.push(installUsagePrompt('codex/skills/sidekick-usage',path.join(userCodexHome,'skills','sidekick-usage'),'SKILL.md'));
      written.push(installUsagePrompt('codex/prompts', path.join(userCodexHome,'prompts')));
      written.push(writeCodexConfig(codex.file, codex.text), installSkill(path.join(os.homedir(), '.agents', 'skills')));
      upsertManagedBlock(path.join(userCodexHome, 'AGENTS.md'), instruction); written.push(path.join(userCodexHome, 'AGENTS.md'));
    }
    if (hosts.includes('claude')) {
      console.log('For all projects, prepare the plugin from this Minions installation:');
      console.log('  ' + packageRoot);
      console.log('Claude copies local marketplace files into its cache. From a checkout, run npm pack --ignore-scripts into a separate directory as described in README (Claude Code plugin). Open Claude Code in the extracted package folder, then run:');
      console.log('  /plugin marketplace add ./');
      console.log('  /plugin install free-sidekick@free-sidekick');
    }
  }
  for (const file of written.filter(Boolean)) console.log('wrote ' + file);
  // From a checkout there is no `free-sidekick` command on PATH. No quoting suits every shell, so show the
  // paths on their own lines and a short command to run from the checkout, instead of one pasted command line.
  const registeredHosts = hosts.filter(host => scope === 'project' || host === 'codex');
  if(written.length) {
    const names = [...new Set(registeredHosts)].map(host => host === 'claude' ? 'Claude Code' : 'Codex');
    const lines = ['', `Restart ${names.join(' and ')}. To check providers, open a terminal in the Minions checkout and run doctor:`,
      '  checkout: ' + packageRoot];
    if(scope === 'project') lines.push('  project:  ' + workspaceFrom(options),
      '  command:  node bin/free-sidekick.mjs doctor --workspace <project>', '(Quote the project path as your shell requires.)');
    else lines.push('  command:  node bin/free-sidekick.mjs doctor');
    const shortcuts = [];
    if (registeredHosts.includes('claude')) shortcuts.push('/sidekick-usage in Claude Code');
    if (registeredHosts.includes('codex')) shortcuts.push('$sidekick-usage in Codex');
    lines.push('Usage dashboard after restart: ' + shortcuts.join(' or ') + '.',
      'To view it now, run from the Minions checkout:',
      '  node bin/free-sidekick.mjs usage --since 7d --workspace <project>');
    console.log(lines.join('\n'));
  }
  return registeredHosts;
}

// ---------- Model reference for the skill ----------
// Generated from routes.json + providers.json so the parent's guide never drifts from the router.
function modelsMarkdown() {
  const routes = JSON.parse(readFileSync(path.join(packageRoot, 'routes.json'), 'utf8'));
  const access = p => p.cli ? 'local CLI (no API key)' : p.anonymous ? `no key (opt in: ${p.optInEnv}=1)` : `${p.access==='free_trial_key'?'trial key':'free key'} \`${p.keyEnv}\`${p.accountEnv ? ` + \`${p.accountEnv}\`` : ''}`;
  const training = p => p.trainsOnData === false ? 'no' : p.trainsOnData ? '**yes**' : 'unknown';
  const rows = routes.map(r => {
    const p = providerById[r.platform] ?? {label: r.platform};
    const c = r.card ?? {};
    return `| \`${r.id}\` | ${c.name ?? r.model} | ${p.label} | ${(r.fits ?? []).join(', ') || 'general'} | ${r.capabilities.includes('vision') ? 'yes' : 'no'} | ${c.speed ?? '?'} | ${c.summary ?? ''} | ${c.cautions ?? ''} |`;
  });
  const providerRows = providerCatalog.map(p => `| ${p.label} | ${access(p)} | ${training(p)} | ${p.freeTier ?? ''} |`);
  return `<!-- Generated by \`free-sidekick models --write\` from routes.json and providers.json. Do not edit by hand. -->
# Free models

Only models whose provider is configured appear in the \`delegate\` tool description; \`capabilities\` (view \`summary\`) shows live status and cooldowns. Pass a route ID as \`prefer\` (soft) or \`onlyRoute\` (strict).

| Route | Model | Provider | Best for | Vision | Speed | Strengths | Cautions |
|---|---|---|---|---|---|---|---|
${rows.join('\n')}

## Choosing a worker

| Task | First choice | Why |
|---|---|---|
| Huge log or terminal capture | \`cerebras-gptoss\`, \`groq\`, \`uno-gptoss\`, \`cf-gptoss\` | Fastest models; one reverse search usually finds the last error. |
| Cross-file bug, unfamiliar code | \`nemotron\`, \`oc-deepseek\`, \`cerebras-qwen\`, \`cf-glm\` | Stronger models follow imports and cite both files. |
| One-line fix (\`proposeEdit\`) | \`nemotron\`, \`laguna\` | Coding models with reliable structured edits; verify before applying. |
| Screenshot or UI | \`groq-vision\`, \`gemini-lite\`, \`glm-vision\` | Vision-capable; the router picks one automatically when \`images\` is set. |
| Private or proprietary input | set \`confidential: true\` | Restricts to providers documented not to train on inputs (fewer models). |
| Important answer | two \`spawn\`s on different models, or \`excludeModels\` for a second opinion | Free models can misquote numbers or timestamps. |

## Providers

| Provider | Access | Trains on free-tier inputs | Free tier |
|---|---|---|---|
${providerRows.join('\n')}
`;
}

// Whether the keyless OpenCode CLI worker is turned off, missing or installed. Local check only.
async function openCodeState() {
  if (process.env.SIDEKICK_OPENCODE_CLI === '0') return {state: 'disabled'};
  const {discoverOpenCode} = await import('../cli-worker.mjs');
  const discovery = discoverOpenCode();
  return {...discovery, state: discovery.bin ? 'found' : 'missing'};
}

// ---------- Diagnostics ----------
function setupLauncher() {
  let script = path.relative(realpathSync.native(process.cwd()), realpathSync.native(binPath)).split(path.sep).join('/');
  if (script.startsWith('-')) script = './' + script;
  return 'node ' + shellArgument(script);
}

function shellArgument(script) {
  if (/^[a-z0-9_./:-]+$/i.test(script)) return script;
  // Windows instructions target PowerShell. POSIX shells require closing the single-quoted argument to insert an apostrophe.
  const literal = isWindows ? script.replace(/['\u2018\u2019\u201a\u201b]/g, ch => "'" + ch) : script.replaceAll("'", "'\\''");
  return "'" + literal + "'";
}

function keySetupCommand(provider, launcher, needsAccount) {
  return provider.keySetupCommand?.replace(/^free-sidekick /, () => launcher + ' ') ??
    launcher + ' keys set ' + provider.id + (needsAccount ? ' --account <id>' : '');
}

async function doctor(options) {
  const workspace = await prepareEnvironment(options);
  const major = Number(process.versions.node.split('.')[0]);
  const line = (ok, text) => console.log(`${ok === null ? ' - ' : ok ? ' ok' : ' !!'} ${text}`);
  console.log(`free-sidekick doctor · workspace ${workspace}\n`);
  const {version} = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  const gitDir = path.join(packageRoot, '.git');
  let revision = '';
  if (existsSync(gitDir)) {
    const git = spawnSync('git', ['--git-dir', gitDir, 'rev-parse', '--verify', 'HEAD'], {
      cwd:packageRoot, encoding:'utf8', timeout:2000, windowsHide:true
    });
    if (git.status === 0 && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(git.stdout.trim())) revision = git.stdout.trim();
  }
  line(null, `Minions running doctor: v${version} at ${packageRoot}${revision ? ' (checkout HEAD ' + revision + ')' : ''}`);
  line(major >= 22, `Node.js ${process.versions.node}${major >= 22 ? '' : ' (22 or newer required)'}`);
  line(null, `CLI address selection timeout: ${getDefaultAutoSelectFamilyAttemptTimeout()} ms per attempt`);
  if (ignoredAddressTimeoutOverride)
    line(null, 'Ignored SIDEKICK_CONNECT_ATTEMPT_MS. Set an integer from 10 to 2147483647 milliseconds to override the timeout.');
  const retiredSources = [];
  const savedFile = isWindows ? path.join(windowsKeyDir(), 'Mistral.dpapi') : posixKeyFile();
  if (isWindows) {
    if (existsSync(savedFile) && statSync(savedFile, {throwIfNoEntry: false})?.isFile()) retiredSources.push(savedFile);
  } else if (existsSync(savedFile)) {
    try {
      if (Object.hasOwn(JSON.parse(readFileSync(savedFile, 'utf8')), 'mistral')) retiredSources.push('mistral entry in ' + savedFile);
    } catch { /* loadSavedKeys reports unreadable stores. */ }
  }
  for (const name of retiredEnvNames) retiredSources.push(name + ' in ' + envFilePath());
  if (process.env.SIDEKICK_MISTRAL_FREE_KEY?.trim()) retiredSources.push('SIDEKICK_MISTRAL_FREE_KEY in the environment');
  if (retiredSources.length) {
    line(null, 'Direct Codestral routing was retired. Minions ignores the Mistral credential in ' + retiredSources.join(', ') + '.');
  }
  // Quote the path for PowerShell on Windows and a POSIX shell elsewhere.
  const quotePath = value => "'" + (isWindows ? value.replace(/['\u2018-\u201b]/g, ch => ch + ch)
    : value.replaceAll("'", "'\\''")) + "'";
  const projectArg = ' --workspace ' + quotePath(workspace);
  const keyLauncher = setupLauncher();
  const workspaceArg = workspace === process.cwd() ? '' : projectArg;
  const connectOpenCode = keyLauncher + ' connect opencode' + workspaceArg;
  if (keyLauncher === 'node bin/free-sidekick.mjs' &&
      keyed.some(p => !process.env[p.keyEnv] || (p.accountEnv && !process.env[p.accountEnv]))) {
    line(null, 'Run the provider setup commands below from this directory.');
  }
  for (const p of keyed) {
    const hasKey = Boolean(process.env[p.keyEnv]);
    const needsAccount = p.accountEnv && !process.env[p.accountEnv];
    const ready = hasKey && !needsAccount;
    let setup = 'key found';
    if (!ready) {
      if (hasKey) setup = `key found, account ID missing; ${keyLauncher} keys set-account ${p.id} --account <id>`;
      else {
        const state = p.accountEnv && !needsAccount ? 'account ID found, key missing' : 'optional';
        const command = keySetupCommand(p, keyLauncher, needsAccount);
        setup = `${state}, ${command}  (${p.signup})`;
      }
    }
    line(ready || null, `${p.label}: ${setup}${p.trainsOnData ? '  [free tier trains on inputs]' : ''}`);
  }
  if (process.env.SIDEKICK_OVH_ANONYMOUS !== '1') line(null, 'OVH keyless routes off (opt in with SIDEKICK_OVH_ANONYMOUS=1; OVH currently allows very few anonymous requests)');
  else {
    try {
      const response = await fetch('https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models', {signal: AbortSignal.timeout(10000)});
      line(response.ok, `OVH anonymous endpoint ${response.ok ? 'reachable' : 'HTTP ' + response.status}`);
    } catch (error) { line(false, `OVH anonymous endpoint unreachable: ${error.message}`); }
  }
  const {state: openCode, bin, ignoredOverride} = await openCodeState();
  if (ignoredOverride) {
    const fallback = bin ? 'Selected fallback launcher: ' + bin : 'No fallback launcher was found.';
    line(false, 'SIDEKICK_OPENCODE_BIN is unusable. ' + fallback);
  }
  const {capabilityReport, localSetupErrors} = await import(pathToFileURL(path.join(packageRoot, 'worker.mjs')).href);
  const report = await capabilityReport({view: 'summary'});
  if (openCode === 'disabled') line(null, 'OpenCode CLI worker off (SIDEKICK_OPENCODE_CLI=0); remove that setting to use its keyless free models');
  else if (openCode === 'missing') line(null, 'OpenCode CLI not found: install it for keyless free models, then run ' + connectOpenCode);
  else {
    const openCodeRoutes = report.providers.find(p => p.provider === 'opencode')?.models ?? [];
    if (!openCodeRoutes.length) {
      const catalog = await capabilityReport({view: 'full'});
      const reason = catalog.find(route => route.platform === 'opencode' && route.unavailableReason)?.unavailableReason;
      line(false, 'OpenCode CLI found, but Minions will not use it: ' + (reason || 'no enabled OpenCode routes'));
    } else if (!openCodeRoutes.some(m => m.status === 'ready_to_try'))
      line(false, 'OpenCode CLI found, but no OpenCode route is ready to try (see the routes below)');
    else line(true, 'OpenCode CLI found: keyless free models (run ' + connectOpenCode + ' to verify)');
  }
  for (const [id, reason] of Object.entries(localSetupErrors)) line(false, `Local ${localRuntimes[id].label} worker: ${reason}`);
  line(report.readyRoutes > 0, `${report.enabledRoutes} free model route(s) enabled, ${report.readyRoutes} ready to try across ${report.configuredProviders} configured provider(s)`);
  for (const {provider, models} of report.providers) for (const m of models) {
    // A blocked route says why and how to lift it; it has no retry time.
    const blocked = m.blockedUntilReset ? `  (${provider==='opencode' ? 'OpenCode' : provider==='openrouter' ? 'OpenRouter' : provider} reported a positive cost at ${m.blockedUntilReset.since}; run ${m.remediation})` : '';
    const last = m.lastResult;
    const history = last
      ? `last run ${last.status}${last.at ? ' at ' + last.at : ''}${last.reason ? ' (' + last.reason + ')' : ''}`
      : 'no recorded run';
    const quota = m.lastObservedQuota;
    const windows = [];
    for (const [window, unit] of [[quota?.requestsPerDay, 'requests/day'], [quota?.tokensPerMinute, 'tokens/min']]) {
      if (!Number.isSafeInteger(window?.remaining) || window.remaining < 0) continue;
      const reset = window.resetPassed === true ? 'reset passed'
        : window.resetPassed === false ? 'resets ' + window.resetAt : 'reset time unknown';
      windows.push(`${window.remaining} ${unit} (${reset})`);
    }
    const quotaText = windows.length ? `  remaining quota observed ${quota.observedAt}: ${windows.join(', ')}` : '';
    console.log(`     ${provider.padEnd(10)} ${m.id.padEnd(12)} ${m.status}${m.retryAt ? ' until ' + m.retryAt : ''}  ${m.card?.name ?? m.model}${blocked}  ${history}${quotaText}`);
  }
  // Each registration is read structurally (never by substring, never run) and classified:
  //   absent:   no file, or no free-sidekick entry in it;
  //   verified: the launcher `install` writes (node <absolute .../bin/free-sidekick.mjs> serve) is a regular file;
  //   stale:    that launcher is missing or not a regular file (the checkout moved or was deleted);
  //   unknown:  an entry Minions did not write in that form, or a file that cannot be read. Not judged.
  const registration = (file, read) => {
    if (!existsSync(file)) return {state: 'absent'};
    let entry;
    try { entry = read(readFileSync(file, 'utf8')); } catch { return {state: 'unknown', note: 'could not be read; not checked'}; }
    if (!entry) return {state: 'absent'};
    const pinnedNode = typeof entry.command === 'string' && path.isAbsolute(entry.command) &&
      /^node(?:\.exe)?$/i.test(path.basename(entry.command));
    const script = (entry.command === 'node' || pinnedNode) && Array.isArray(entry.args) && entry.args[1] === 'serve' ? entry.args[0] : null;
    if (typeof script !== 'string' || !path.isAbsolute(script) || !/[\\/]bin[\\/]free-sidekick\.mjs$/.test(script))
      return {state: 'unknown', note: 'uses a launcher Minions did not write; not checked'};
    for (const launcher of pinnedNode ? [entry.command, script] : [script]) {
      try { if (statSync(launcher).isFile()) continue; } catch {}
      return {state:'stale',script:launcher,component:launcher===script?'Minions launcher':'Node executable'};
    }
    try {
      const differentInstall = path.relative(realpathSync.native(binPath), realpathSync.native(script)) !== '';
      return {state:'verified',script,differentInstall};
    } catch {
      return {state:'unknown',note:'launcher path could not be resolved; not checked'};
    }
  };
  const showRegistration = (what, status, reinstall, usageFile, invocation) => {
    if (status.state === 'verified') {
      line(true, `${what}: launcher found`);
      if (status.differentInstall) {
        line(null, `Registered launcher uses a different Minions installation: ${status.script}`);
        console.log('     When this registration is active, its launcher supplies the tools and receipt parsing. SIDEKICK_ENV_FILE can override its installation .env.');
        console.log(`     To use this checkout for this scope, run: ${reinstall}`);
        console.log('     Reopen the host session after updating the registration.');
      }
      if (!status.differentInstall) {
        try {
          const file = statSync(usageFile, {throwIfNoEntry:false});
          if (file?.isFile()) line(true, `${invocation} entry file found: ${usageFile}`);
          else if (file) line(false, `${invocation} entry path is not a file: ${usageFile}`);
          else {
            line(false, `${invocation} entry file missing: ${usageFile}`);
            console.log(`     To restore it, run: ${reinstall}`);
            console.log(`     Then open a fresh host session. For immediate usage, run: ${launcher} usage${projectArg}`);
          }
        } catch {
          line(null, `${invocation} entry path could not be checked: ${usageFile}`);
        }
      }
    }
    else if (status.state === 'unknown') line(null, `${what} ${status.note}`);
    else if (status.state === 'stale') {
      line(false, `${what} points to a ${status.component} that is missing or not a file: ${status.script}`);
      console.log(`     Node or the checkout may have moved. To restore this registration, run: ${reinstall}`);
      console.log('     (Leave out --fallback to keep the saved fallback choice.)');
    }
  };
  const launcher = (isWindows ? '& ' : '') + quotePath(process.execPath) + ' ' + quotePath(binPath);
  const installer = launcher + ' install';
  const claude = registration(path.join(workspace, '.mcp.json'), text => JSON.parse(text).mcpServers?.['free-sidekick'] ?? null);
  if (claude.state === 'absent') line(null, 'Claude Code project registration (.mcp.json), or use the plugin');
  else showRegistration('Claude Code project registration (.mcp.json)', claude, installer + ' --host claude' + projectArg,
    path.join(workspace,'.claude','commands','sidekick-usage.md'), 'Claude project /sidekick-usage');
  if (claude.state === 'verified')
    console.log('     To check host access, open this project in Claude Code. If free-sidekick is pending approval, review its MCP entry there.');
  const codexUserFile = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
  const codexProject = registration(path.join(workspace, '.codex', 'config.toml'), codexRegistration);
  const codexUser = registration(codexUserFile, codexRegistration);
  // Each Codex scope is reported on its own, so a healthy one never hides a stale one.
  showRegistration('Codex project registration (.codex/config.toml)', codexProject, installer + ' --host codex' + projectArg,
    path.join(workspace,'.agents','skills','sidekick-usage','SKILL.md'), 'Codex project $sidekick-usage');
  if (codexProject.state === 'verified')
    console.log('     To check host access, open this project in Codex, review any project trust prompt, and look for the delegate tool in that session.');
  showRegistration(`Codex user registration (${codexUserFile})`, codexUser, installer + ' --scope user --host codex',
    path.join(path.dirname(codexUserFile),'skills','sidekick-usage','SKILL.md'), 'Codex user $sidekick-usage');
  if (['verified','stale'].includes(codexProject.state) && codexUser.state !== 'absent')
    console.log('     In a trusted Codex project, its project registration takes precedence over the user registration.');
  if (codexProject.state === 'absent' && codexUser.state === 'absent')
    line(null, 'Codex registration (project .codex/config.toml or ~/.codex/config.toml)');
  console.log('\nRun `' + keyLauncher + ' probe <route>' + workspaceArg + '` for a live tool-use check (uses provider quota).');
}

// ---------- Entry ----------
const helpText = `free-sidekick: free-tier workers for Claude Code and Codex.

First run:
  free-sidekick connect --workspace DIR --host both --fallback FreeOnly
                                                    Verify an available worker and register both hosts
  free-sidekick connect opencode --workspace DIR     Verify only the installed OpenCode CLI's free routes
  free-sidekick connect openrouter --workspace DIR   Use a configured key or print a browser consent link
  free-sidekick connect local --workspace DIR        Local Ollama, LM Studio or llama.cpp with a tool-capable model (--runtime to choose)

Commands:
  serve   [--workspace DIR]                    MCP server on stdio (what hosts launch)
  install [--workspace DIR] [--scope project|user] [--host claude|codex|both] [--fallback FreeOnly|AllowNative]
  connect [local|openrouter|opencode] [--workspace DIR] [--host claude|codex|both] [--fallback FreeOnly|AllowNative]
  keys set-account <provider> --account ID     Save a missing provider account ID
  keys set <provider> [--account ID]           Save a key, or use keys login openrouter for browser consent
  account status groq [--workspace DIR]        Show last observed rate limits
  account status|probe|enable|disable antigravity  Manage a workspace worker (--personal-free for probe/enable)
  local [list|use <model>|off] [--runtime ollama|lmstudio|llamacpp]  Select a local tool-capable worker (default runtime: ollama)
  hooks claude capture|remind|combined         Print Claude Code settings for this installation
  skills status [--workspace DIR] [--host codex|claude]  Compare project skill files without writing
  runtime [--fingerprint | --compare HOST_JSON|-]  Print a benchmark fingerprint, file hashes or a host comparison
  reference search <words> | find [--] <phrase> | read <uri> [--max-bytes N]  Look up installed workflow guidance offline
  benchmarks suggest <question> [--receipts | --replays]                 Suggest up to five topics and show matching terms
  benchmarks search <words> [--page N] [--whole-words]  Find studies by substring or whole-word matches
  benchmarks find <phrase> [--page N]           Find exact text, paths or diagnostics (use -- before flags)
  benchmarks receipt <path-or-uri> --fields /pointer /pointer ... [--max-bytes N]  Return an ordered array of values
  benchmarks receipt <path-or-uri> [--field /pointer] [--outline | --key-counts] [--max-bytes N]  Inspect packaged JSON evidence
  benchmarks read <topic-uri> [--overview | --children [--page N] | --receipts | --replays] [--max-bytes N]  Read a study, overview or linked artifact within a UTF-8 output budget
  benchmarks read <readme-uri|manual-uri|source-uri>  Read packaged guidance or source evidence
  usage compare PAIRED-SUMMARIES.json  Compare reported host and worker tokens for two runs, baseline first
  usage [--since session|today|7d|30d|all] [--json | --json-period | --reasons | --reviews]  Usage dashboard, detailed JSON or failure counts
  usage --provider ID [--since PERIOD]  Selected provider model rows as JSON
  feedback preview|submit|record               Draft a sanitized GitHub issue, then file it only with the user's consent token
  captures list [--workspace DIR] [--limit N] [--before ID]  List saved command captures, newest first (default 20,
                                               max 100); when truncated, pass the last listed ID as --before; read-only
  captures show <id> [--workspace DIR]         Show retained stream paths and byte counts for one capture
  captures count <id> <stdout|stderr> --text=LITERAL [--locations] [--first-line] [--workspace DIR]  Count matching records and occurrences locally
  captures line <id> <stdout|stderr> <number> [--context 0..3] [--workspace DIR]  Read a numbered record as JSON
  captures raw <id> <stdout|stderr> [--workspace DIR]  Write one saved stream's exact bytes to stdout; read-only
  doctor  [--workspace DIR]                    Check keys, providers and host registrations
  discover openrouter [--model ID] [--compare] [--summary] [--vision] [--prompt-tokens N --output-tokens N]   Check published free endpoint metadata
  capabilities qualify-logs PROVIDER MODEL REQUIRED [--require-pass] [--since UTC] [--workspace DIR]   Check required passes per answer position (1-4)
  capabilities compare-logs PROVIDER MODEL PROVIDER MODEL [--since UTC] [--workspace DIR]   Compare verdicts on shared seeds
  capabilities summary [--workspace DIR]     Show configured workers and their task-specific review counts
  capabilities note <route-id|openrouter-free-model> <capability> supported|unsupported --source URL  Save a sourced routing observation
  feedback evidence <delegation-id> [--turn N | --failed-turns] [--workspace DIR]  Preview shareable attempt metadata locally
  providers coverage [--workspace DIR]          Local setup and next steps for catalogued direct providers and OpenCode
  providers refresh                            Update the free-model candidate list
  providers vision [--offline]                 List hosted image-input candidates
  providers research                           List bundled provider findings and dossier links offline
  providers announcements TYPE [--id ID]           Read recent saved directory announcements by type or exact event ID
  providers deadlines [--as-of YYYY-MM-DD]                                           List due and upcoming offer checks from local evidence
  providers offer-conditions [--provider ID]                                         Read saved OmniRoute offer conditions grouped across models
  providers scout [--refresh | --due] [--models names] [--summary]                  Find unknown providers and prepare a dated web-search brief
  providers sources                            List public discovery sources and refresh commands
  providers sources refresh [--source ID]      Fetch a public community list and snapshot its leads
  providers leads --uncatalogued               Find providers outside the curated catalog across saved sources
  providers leads --model ID [--prompt-tokens N --output-tokens N]   Find exact model offers and check Hugging Face limits
  providers leads --provider ID                 Compare one provider across saved community catalogs
  providers leads credits                        Read saved free-llm.com credit wording across providers
  providers leads quota-history --source ID --provider ID --model ID [--summary] [--as-of UTC]   Read saved quota transitions
  providers leads quotas [--source ID]          Read changed quota claims for retained models
  providers leads replacements [--source ID]   Read possible same-name ID replacements
  providers leads changes --provider ID [--source ID]  Changes for one provider in saved sources
  providers leads changes [--source ID]        Read only changed community listings and model quotas
  demo [--json]                                Replay the bundled build-log answer offline
  demo --matched-logs [--json]                   Replay the 54-session Claude Code log study offline
  demo --timer-pilot                               Compare saved Claude Code and Codex timer fixes and token totals offline
  demo --build-log-pilot [--json]              Replay the native and Minions build-log comparison offline
  demo --research [--json]                     Compare grouped and separate answers on two papers offline
  demo --verify RECEIPT.json                   Check a saved worker's quoted demo lines
  demo --verify-findings RECEIPT.json          Check structured finding values and their citations
  --version                                    Print the installed Minions package version
  providers leads [--source ID]                Read saved leads and changes offline
  providers changes                            Show what the last refresh added, removed or changed
  providers note <id> --source URL [--discovery-source URL] [--offer TYPE [--offer-id ID] [--scheduled-end YYYY-MM-DD]] --checked-at YYYY-MM-DD --claim TEXT  Save a public finding locally
  providers setup <id>                         Read offline signup and private credential entry instructions
  providers inspect <id> [--offline]           Public dossier for one provider; enables nothing
  probe   [ROUTE] [--workspace DIR]            Live tool-use check against one free route
  probe ROUTE --check coverage [--fixture-seed N]   Score a complete-versus-partial search answer
  probe ROUTE --check log [--fixture-seed N]   Score a synthetic log answer from one worker
  probe --unreviewed-openrouter --check log|coverage [--fixture-seed N] [--since UTC] [--preview]   Score one eligible model. Add --preview to list the selected model without inference`;
const [command = 'serve', ...rest] = process.argv.slice(2);
// A bare --help or -h anywhere prints help before any command runs; --name=--help is a value, not a flag.
const isHelpFlag = arg => arg === '--help' || arg === '-h';
// Literal benchmark and reference searches can include flag names, including --help.
const separator = (command === 'benchmarks' || command === 'reference') && rest[0] === 'find' ? rest.indexOf('--') : -1;
const optionArgs = separator < 0 ? rest : rest.slice(0, separator);
const helpRequested = command === 'help' || isHelpFlag(command) || optionArgs.some(isHelpFlag);
const booleanFlags = [];
if (command === 'benchmarks' && rest[0] === 'receipt') booleanFlags.push('fields');
if (command === 'benchmarks' && rest[0] === 'search') booleanFlags.push('whole-words');
if (command === 'captures' && rest[0] === 'count') booleanFlags.push('first-line', 'locations');
if (command === 'capabilities' && rest[0] === 'qualify-logs') booleanFlags.push('require-pass');
const options = parseArgs(optionArgs, booleanFlags);
if (separator >= 0) options._.push(...rest.slice(separator + 1));
if (helpRequested) console.log(helpText);
else switch (command) {
  case 'demo': {
    const json = rest.length === 1 && rest[0] === '--json';
    if (rest.length === 2 && ['--verify', '--verify-findings'].includes(rest[0])) {
      const checker = path.join(packageRoot, 'bench/check-build-log-citations.mjs');
      const result = spawnSync(process.execPath, [checker, rest[1], ...(rest[0] === '--verify-findings' ? ['--findings'] : [])], {stdio: 'inherit'});
      if (result.error) fail(result.error.message);
      process.exitCode = result.status ?? 1;
      break;
    }
    if (rest.includes('--matched-logs')) {
      if (!(rest.length === 1 || (rest.length === 2 && rest.includes('--json'))))
        fail('Usage: free-sidekick demo --matched-logs [--json]');
      const {comparePairs} = await import('../bench/matched-direct-vs-minions.mjs');
      const receipt = path.join(packageRoot, 'bench/receipts/matched-direct-vs-minions-2026-11-29.json');
      try {
        comparePairs(['--receipts',receipt,'--verify-fixtures','--expected-repeats','6',
          ...(rest.includes('--json') ? ['--token-deltas'] : [])]);
      } catch (error) { fail(error.message); }
      break;
    }
    if (rest.includes('--timer-pilot')) {
      if (rest.length !== 1) fail('Usage: free-sidekick demo --timer-pilot');
      const replay = path.join(packageRoot, 'bench/replay-retry-timer.mjs');
      const result = spawnSync(process.execPath, [replay, '--compare'], {stdio: 'inherit'});
      if (result.error) fail(result.error.message);
      process.exitCode = result.status ?? 1;
      break;
    }
    if (rest.includes('--build-log-pilot')) {
      if (!(rest.length === 1 || (rest.length === 2 && rest.includes('--json'))))
        fail('Usage: free-sidekick demo --build-log-pilot [--json]');
      const receiptFile = 'build-log-pilot.json';
      const receipt = readFileSync(path.join(packageRoot, receiptFile));
      const receiptHash = createHash('sha256').update(receipt).digest('hex');
      if (receiptHash !== '17637ef263f477757d5ff6810fd52cd850377293cb37c943e5e0f9855a1895f1')
        fail('The bundled build-log pilot receipt differs from the pinned comparison.');
      const pilot = JSON.parse(receipt.toString('utf8'));
      const fixtureBytes = readFileSync(path.join(packageRoot, 'demo/asset-build.log'));
      const replayFixtureSha256 = createHash('sha256').update(fixtureBytes).digest('hex');
      if (replayFixtureSha256 !== pilot.replayFixtureSha256)
        fail('The bundled build log differs from the pinned replay fixture.');
      const log = fixtureBytes.toString('utf8').split(/\r\n|\r|\n/);
      const evidence = [8, 7, 10].map(line => ({line, text: log[line-1]}));
      function countToolCalls(calls) {
        const counts = {parent: {}, nativeChild: {}};
        for (const call of calls) {
          const scope = call.insideNativeChild ? counts.nativeChild : counts.parent;
          scope[call.tool] = (scope[call.tool] ?? 0) + 1;
        }
        return counts;
      }
      const validCount = value => Number.isSafeInteger(value) && value >= 0;
      for (const [name, run] of Object.entries(pilot.arms)) {
        if (!validCount(run.hostInputTokens) || !validCount(run.hostOutputTokens))
          fail(`Invalid host token counts in the ${name} pilot receipt.`);
        for (const [index, attempt] of run.workerAttempts.entries()) {
          if (attempt.usageComplete !== true || !validCount(attempt.inputTokens) || !validCount(attempt.outputTokens))
            fail(`Incomplete or invalid token usage for ${name} worker attempt ${index + 1}.`);
        }
      }
      const arms = Object.entries(pilot.arms).map(([arm, run]) => ({
        arm, durationMs: run.durationMs, hostInputTokens: run.hostInputTokens, hostOutputTokens: run.hostOutputTokens,
        hostTokens: run.hostInputTokens + run.hostOutputTokens,
        freeWorkerTokens: run.workerAttempts.reduce((sum, a) => sum + a.inputTokens + a.outputTokens, 0),
        hostToolCalls: countToolCalls(run.calls), workerAttempts: run.workerAttempts, answer: run.answer
      }));
      const native = arms.find(row => row.arm === 'native');
      const free = arms.find(row => row.arm === 'free');
      const directReadComparison = Object.fromEntries(Object.entries(pilot.directReadComparison).map(([arm, row]) => {
        const totalTokens = row.hostInputTokens + row.hostOutputTokens + row.workerInputTokens + row.workerOutputTokens;
        return [arm, {...row, totalTokens}];
      }));
      const {direct: directRead, free: secondFree} = directReadComparison;
      const additionalTokens = secondFree.totalTokens - directRead.totalTokens;
      const directReadDelta = {additionalTokens, percentIncrease: Number((100 * additionalTokens / directRead.totalTokens).toFixed(1))};
      const nativeTotal = native.hostTokens + native.freeWorkerTokens;
      const freeTotal = free.hostTokens + free.freeWorkerTokens;
      if (!native.hostTokens) fail('The native host token baseline must be positive for the pilot comparison.');
      const combinedTokensSaved = nativeTotal - freeTotal;
      const combinedPercentReduction = Number((100 * combinedTokensSaved / nativeTotal).toFixed(1));
      const hostTokensSaved = native.hostTokens - free.hostTokens;
      const hostPercentReduction = Math.round(100 * hostTokensSaved / native.hostTokens);
      if (rest.includes('--json')) {
        console.log(JSON.stringify({replay: true, date: pilot.date, receiptFile, fixture: pilot.fixture,
          arms, directReadComparison, directReadDelta, evidence, replayFixtureSha256, hostTokensSaved, hostPercentReduction, combinedTokensSaved, combinedPercentReduction, billingMeasured: false}));
      } else {
        console.log(`Claude Code build-log pilot · ${pilot.date} · one saved run per approach shown`);
        for (const row of arms) {
          const name = row.arm === 'native' ? 'Native subagent' : 'Minions';
          console.log(`${name}: ${row.hostTokens.toLocaleString('en-US')} host tokens (${row.hostInputTokens.toLocaleString('en-US')} input + ${row.hostOutputTokens.toLocaleString('en-US')} output), ${row.freeWorkerTokens.toLocaleString('en-US')} reported free-worker tokens.`);
        }
        console.log('Recorded free-worker attempts:');
        for (const attempt of free.workerAttempts) {
          const tokens = attempt.inputTokens + attempt.outputTokens;
          console.log(`  ${attempt.platform} · ${attempt.model} · ${attempt.reason ?? 'completed'} · ${tokens.toLocaleString('en-US')} reported tokens`);
        }
        console.log(`Recorded elapsed time: ${(native.durationMs / 1000).toFixed(1)} s for the native run and ${(free.durationMs / 1000).toFixed(1)} s for Minions in this pair.`);
        console.log(`${hostTokensSaved.toLocaleString('en-US')} fewer host tokens with Minions (${hostPercentReduction}% rounded).`);
        console.log(`Including reported worker tokens, Minions used ${freeTotal.toLocaleString('en-US')} tokens versus ${nativeTotal.toLocaleString('en-US')} for the native run (${combinedPercentReduction}% fewer).`);
        console.log(`Separate build-log comparison: direct read used ${directRead.totalTokens.toLocaleString('en-US')} tokens; a second Minions run used ${secondFree.totalTokens.toLocaleString('en-US')} including its worker (${additionalTokens.toLocaleString('en-US')} more, a ${directReadDelta.percentIncrease}% increase over direct read). The second Minions answer omitted the stage exit and misquoted line 10.`);
        console.log('For the separate direct-read comparison with a second Minions run, use the benchmarks read subcommand with "BENCHMARK.md#direct-parent-read-versus-free-delegation".');
        console.log('Both approaches used a free gateway. Recorded host tool calls:');
        for (const row of arms) {
          const name = row.arm === 'native' ? 'Native subagent' : 'Minions';
          for (const [scope, counts] of Object.entries(row.hostToolCalls)) {
            const calls = Object.entries(counts).map(([tool, count]) => `${count} ${tool}`);
            if (calls.length) console.log(`  ${name} (${scope === 'parent' ? 'parent' : 'child'}): ${calls.join(', ')}`);
          }
        }
        console.log('Host counts come from each Claude Code final result event. Billing and plan credits were unmeasured.');
        console.log('Check the failed stage, missing file and skipped stage against the saved answers:');
        for (const row of evidence) console.log(`${pilot.fixture}:${row.line}  ${row.text}`);
        console.log(`\nNative subagent answer\n${native.answer}\n\nMinions answer\n${free.answer}`);
      }
      break;
    }
    const researchJson = rest.length === 2 && rest.includes('--research') && rest.includes('--json');
    if (researchJson || (rest.length === 1 && rest[0] === '--research')) {
      try {
        const receiptFile = 'bench/receipts/qasper-two-datasets.json';
        const trial = JSON.parse(readFileSync(path.join(packageRoot, receiptFile), 'utf8'));
        const runs = trial.separate.runs;
        const inputDigest = text => createHash('sha256').update(text, 'utf8').digest('hex');
        const remaining = new Map(trial.rows.map(row => [row.questionId, row.inputLine]));
        if (!remaining.size || remaining.size !== trial.rows.length ||
            inputDigest(trial.rows.map(row => row.inputLine).join('\n')) !== trial.inputSha256) {
          fail('Grouped research passages differ from the saved input receipt.');
        }
        for (const run of runs) {
          const input = remaining.get(run.questionId);
          if (typeof input !== 'string' || inputDigest(input) !== run.inputSha256) {
            fail('Separate research passage differs from the saved input receipt for ' + run.questionId);
          }
          remaining.delete(run.questionId);
        }
        if (remaining.size) fail('Separate research runs are missing for one or more grouped passages.');
        const separateAnswers = new Map(runs.map(run => [run.questionId, run.answer]));
        const passageIdsIn = answer => new Set(answer.match(/[\w./-]+\/S\d+P\d+(?![\w/-])/g) || []);
        const groupedIds = passageIdsIn(trial.answer);
        const passageIdChecks = trial.rows.map(row => {
          if (!row.passageId || row.inputLine.split(' ', 1)[0] !== row.passageId) {
            fail('Research passage ID differs from the verified input for ' + row.questionId);
          }
          return {
            questionId: row.questionId, passageId: row.passageId,
            inGroupedAnswer: groupedIds.has(row.passageId),
            inSeparateAnswer: passageIdsIn(separateAnswers.get(row.questionId)).has(row.passageId)
          };
        });
        function usageTotals(rows, arm) {
          const validCount = value => Number.isSafeInteger(value) && value >= 0;
          if (!Array.isArray(rows) || !rows.length) fail(`Missing ${arm} research usage.`);
          const totals = {requests: 0, input: 0, output: 0};
          for (const [index, row] of rows.entries()) {
            // The original grouped receipt predates the completeness flag.
            const complete = row?.usageComplete === true ||
              (arm === 'grouped' && row?.usageComplete === undefined);
            if (!complete || ![row?.requests, row?.inputTokens, row?.outputTokens].every(validCount))
              fail(`Incomplete or invalid ${arm} research usage at row ${index + 1}.`);
            totals.requests += row.requests;
            totals.input += row.inputTokens;
            totals.output += row.outputTokens;
          }
          if (!validCount(totals.requests) || !validCount(totals.input + totals.output))
            fail(`Invalid ${arm} research usage totals.`);
          return totals;
        }
        const together = usageTotals(trial.usage, 'grouped');
        const separate = usageTotals(runs.map(run => run.usage), 'separate');
        const togetherTokens = together.input + together.output;
        const separateTokens = separate.input + separate.output;
        const difference = separateTokens - togetherTokens;
        if (researchJson) {
          console.log(JSON.stringify({
            replay: true, receiptFile, inputDigestsVerified: true, passageIdChecks, task: trial.task, rows: trial.rows,
            together: {served: trial.served, answer: trial.answer, usage: trial.usage},
            separate: {runs},
            workerTokens: {together: togetherTokens, separate: separateTokens,
              separateMinusTogether: difference},
            hostUsageMeasured: false
          }));
          break;
        }
        console.log(`Offline research demo · saved answers from ${trial.served.model}`);
        console.log('Matched the grouped and separate passage inputs to their saved SHA-256 digests.');
        console.log('Question: What datasets are used?');
        console.log('\nSource excerpts');
        for (const row of trial.rows) {
          const passage = row.inputLine.slice(row.passageId.length + 1);
          console.log(`${row.passageId}: ${passage.split(/(?<=\.)\s+/, 1)[0]}`);
        }
        console.log(`\nTogether (${togetherTokens} recorded worker tokens)`);
        console.log(trial.answer);
        console.log(`\nSeparately (${separateTokens} recorded worker tokens)`);
        for (const run of runs) console.log(run.answer);
        console.log('\nRecorded worker usage');
        console.log(`Together: ${together.requests} requests, ${together.input} input tokens, ${together.output} output tokens.`);
        console.log(`Separately: ${separate.requests} requests, ${separate.input} input tokens, ${separate.output} output tokens.`);
        const comparison = difference === 0 ? 'the same number of' :
          `${Math.abs(difference)} ${difference > 0 ? 'fewer' : 'more'}`;
        console.log(`Grouping used ${comparison} worker tokens on these two passages. Host usage was unmeasured.`);
        console.log('\nPaper-qualified passage IDs found in the saved answers');
        for (const check of passageIdChecks) {
          console.log(`${check.passageId} | grouped ${check.inGroupedAnswer ? 'present' : 'absent'} | separate ${check.inSeparateAnswer ? 'present' : 'absent'}`);
        }
      } catch (error) { fail(error.message); }
      break;
    }
    if (rest.length && !json) fail('Usage: free-sidekick demo [--matched-logs [--json] | --timer-pilot | --build-log-pilot [--json] | --research [--json] | --json | --verify RECEIPT.json | --verify-findings RECEIPT.json]');
    try {
      const receiptFile = 'bench/receipts/bundled-demo-stdio.json';
      const receipt = JSON.parse(readFileSync(path.join(packageRoot, receiptFile), 'utf8'));
      const trial = receipt.runs.find(run => run.status === 'completed');
      const log = readFileSync(path.join(packageRoot, 'demo/asset-build.log'), 'utf8');
      const {replayTerminalCitations} = await import('../worker.mjs');
      const {sourceLines} = replayTerminalCitations(trial.answer, log, trial.sourceLines);
      if (json) {
        console.log(JSON.stringify({
          replay: true, receiptFile, served: trial.served, recordedAttempts: trial.attempts,
          answer: trial.answer, sourceLines
        }, null, 2));
        break;
      }
      console.log(`Offline build-log demo · saved answer from ${trial.served.provider} (model ${trial.served.model})`);
      for (const attempt of trial.attempts) {
        console.log(`Recorded worker usage (${attempt.route}): requests ${attempt.requests ?? 'unreported'}, input tokens ${attempt.inputTokens ?? 'unreported'}, output tokens ${attempt.outputTokens ?? 'unreported'}`);
      }
      console.log();
      const findings = JSON.parse(trial.answer);
      for (const [field, label] of [
        ['failedStage', 'Failed stage'], ['missingInputPath', 'Missing input'],
        ['skippedDownstreamStage', 'Skipped stage'], ['cacheRetryOutcome', 'Cache retry']
      ]) {
        const {value, citation} = findings[field];
        console.log(`${label}: ${value} (${citation})`);
      }
      console.log('\nCited build-log lines');
      for (const row of sourceLines) console.log(`${row.line}: ${row.text}`);
    } catch (error) { fail(error.message); }
    break;
  }
  case '--version':
    if (rest.length) fail('Usage: free-sidekick --version');
    console.log(JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version);
    break;
  case 'serve':
    await prepareEnvironment(options);
    process.argv = [process.argv[0], path.join(packageRoot, 'server.mjs')];
    await import(pathToFileURL(path.join(packageRoot, 'server.mjs')).href);
    break;
  case 'skills': {
    if(options._.length!==1 || options._[0]!=='status' || options.workspace===true ||
        Object.keys(options).some(key=>!['_','workspace','host'].includes(key))) fail('Usage: free-sidekick skills status [--workspace DIR] [--host codex|claude]');
    const workspace=workspaceFrom(options);
    const {hosts}=installOptions(options);
    const results=hosts.map(host=>{
      const root=host==='claude'?'.claude':'.agents';
      const {target,foreign,files}=inspectSkill(path.join(workspace,root,'skills'));
      return {host,folder:path.dirname(target),foreignSkill:foreign,files:files.map(({file,status})=>({file,status}))};
    });
    console.log(JSON.stringify({workspace,hosts:results},null,2));
    break;
  }
  case 'runtime': {
    const brief=rest.length===1 && rest[0]==='--fingerprint';
    if (rest.length && !brief && !(rest.length===2 && rest[0]==='--compare')) fail('Usage: free-sidekick runtime [--fingerprint | --compare HOST_JSON|-]');
    const {readRuntimeIdentity,compareRuntimeIdentity,runtimeFingerprint} = await import('../runtime-identity.mjs');
    const checkout=await readRuntimeIdentity();
    if(brief) console.log(JSON.stringify(runtimeFingerprint(checkout)));
    else if(!rest.length) console.log(JSON.stringify(checkout,null,2));
    else {
      const {decodeText}=await import('../decode-text.mjs');
      let bytes;
      try { bytes=readFileSync(rest[1]==='-' ? 0 : rest[1]); }
      catch { fail('Could not read the host runtime report'); }
      let host;
      try { host=JSON.parse(decodeText(bytes)); }
      catch { fail('Host runtime report is invalid JSON'); }
      try { console.log(JSON.stringify(compareRuntimeIdentity(host,checkout),null,2)); }
      catch(error) { fail(error.message); }
    }
    break;
  }
  case 'reference': {
    const [action,...words]=options._;
    if(!['find','search','read'].includes(action) || !words.length ||
        Object.keys(options).some(key=>key!=='_' && !(action==='read' && key==='max-bytes')) ||
        (action==='read' && words.length!==1)) fail('Use reference search <words>, reference find <phrase>, or reference read <uri> [--max-bytes N]');
    const {referenceSections,searchReference}=await import('../benchmark-catalog.mjs');
    const sections=await referenceSections();
    if(action==='read') {
      const section=sections.flatMap(s=>[s,...s.subsections]).find(s=>s.uri===words[0]);
      if(!section) fail('Unknown reference section');
      boundedReadWriter(options['max-bytes'])(section.markdown+'\n');
    } else {
      try { console.log(JSON.stringify(searchReference(sections,words.join(' '),action==='search'),null,2)); }
      catch(error) { fail(error.message); }
    }
    break;
  }
  case 'benchmarks': {
    const [action, ...words] = options._;
    const {artifactUris, benchmarkUri, benchmarkSections, benchmarkChildren, benchmarkPage, nestedTopicUri, readBenchmarkTopic, benchmarkOverview, matchingBenchmarks, suggestBenchmarks, findBenchmarks, receiptFiles, replayFiles, linkedUris,
      readmePrefix, readmeSectionText, manualPrefix, manualSectionText, sourcePrefix, sourceFiles, benchmarkSourceLine} = await import('../benchmark-catalog.mjs');
    function reportCatalogError(error) {
      if(error.code==='BENCHMARK_CATALOG_MISSING') fail(error.message);
      throw error;
    }
    if (action === 'receipt') {
      const keyCounts = options['key-counts'];
      const multiple = options.fields !== undefined;
      if ((multiple ? words.length < 2 : words.length !== 1) || (options.outline && keyCounts) ||
          (multiple && (options.fields !== true || options.field !== undefined || options.outline || keyCounts)) ||
          [options.outline,keyCounts].some(flag => flag !== undefined && flag !== true) ||
          Object.keys(options).some(key => !['_','field','fields','outline','key-counts','max-bytes'].includes(key)))
        fail('Use benchmarks receipt <packaged-receipt-path-or-uri> [--field /pointer | --fields /pointer ...] [--outline | --key-counts] [--max-bytes N]');
      const writeReceipt = boundedReadWriter(options['max-bytes']);
      const file = receiptFiles.get(artifactUris.get(words[0]) ?? words[0]);
      if (!file) fail('Unknown packaged benchmark receipt');
      const bytes = readFileSync(path.join(packageRoot,file));
      if (!multiple && options.field === undefined && !options.outline && !keyCounts) writeReceipt(bytes, '. Try --outline to list root keys or array length, or --field /pointer to read one value.');
      else {
        const {readJsonPointer,receiptKeyCounts,receiptOutline,validJsonPointer} = await import('../json-pointer.mjs');
        if (options.field !== undefined && (typeof options.field !== 'string' || !validJsonPointer(options.field))) fail('Expected a slash-prefixed JSON Pointer');
        try {
          const source = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
          if (multiple) {
            const values = words.slice(1).map(pointer => {
              if (!validJsonPointer(pointer)) throw Error('Expected a slash-prefixed JSON Pointer');
              const value = readJsonPointer(source,pointer);
              if (value === undefined) throw Error('Unknown receipt field '+pointer);
              return value;
            });
            writeReceipt(JSON.stringify(values)+'\n');
            break;
          }
          const value = readJsonPointer(source,options.field ?? '',{outline:options.outline});
          if (value === undefined) fail('Unknown receipt field');
          if (keyCounts) {
            writeReceipt(JSON.stringify(receiptKeyCounts(value))+'\n');
          } else writeReceipt(JSON.stringify(options.outline ? receiptOutline(value,options.field === undefined ? bytes.length : undefined) : value)+'\n');
        } catch (error) { fail(error.message); }
      }
      break;
    }
    if (action === 'read') {
      const readModes = [options.overview, options.children, options.receipts, options.replays].filter(flag => flag !== undefined);
      if (words.length !== 1 || Object.keys(options).some(key => !['_','overview','children','page','receipts','replays','max-bytes'].includes(key)) ||
          readModes.length > 1 || readModes.some(flag => flag !== true))
        fail('Use benchmarks read <topic-uri> [--overview | --children [--page N] | --receipts | --replays] [--max-bytes N]');
      if (options.page !== undefined && !options.children) fail('--page requires --children for a topic read.');
      const writeRead = boundedReadWriter(options['max-bytes']);
      const uri = words[0];
      const artifactUri = artifactUris.get(uri) ?? uri;
      const artifact = receiptFiles.get(artifactUri) ?? replayFiles.get(artifactUri);
      if (artifact) {
        if (readModes.length) fail('Benchmark read options apply only to benchmark studies.');
        writeRead(readFileSync(path.join(packageRoot,artifact)));
        break;
      }
      if (uri.startsWith(readmePrefix) || uri.startsWith(manualPrefix) || uri.startsWith(sourcePrefix)) {
        if (readModes.length) fail('Benchmark read options apply only to benchmark studies.');
        if (uri.startsWith(sourcePrefix)) {
          const file = sourceFiles.get(uri);
          if (file) writeRead(readFileSync(path.join(packageRoot,file)));
          else {
            const line = await benchmarkSourceLine(uri);
            if (line === null) fail('Unknown benchmark source or line');
            writeRead(line);
          }
        } else {
          const isReadme = uri.startsWith(readmePrefix);
          const section = isReadme ? await readmeSectionText(uri.slice(readmePrefix.length)).catch(reportCatalogError)
            : await manualSectionText(uri.slice(manualPrefix.length));
          if (section === null) fail(isReadme ? 'Unknown README section' : 'Unknown manual section');
          writeRead(section);
        }
        break;
      }
      const overviewPrefix = benchmarkUri+'/topic-overview/';
      const overviewUri = uri.startsWith(overviewPrefix);
      if (overviewUri && options.children) fail('Choose a topic URI for the child list.');
      if (overviewUri && (options.receipts || options.replays)) fail('Choose a topic URI for artifact lists.');
      const topicUri = overviewUri ? benchmarkUri+'/topics/'+uri.slice(overviewPrefix.length) : uri;
      const topic = await readBenchmarkTopic(topicUri).catch(reportCatalogError);
      if (!topic) {
        const suggestion = nestedTopicUri(await benchmarkSections().catch(reportCatalogError),topicUri);
        if (suggestion) fail('Unknown benchmark topic URI. Use '+suggestion);
        fail('Unknown benchmark topic URI. Run '+setupLauncher()+' benchmarks suggest "your question", then pass a returned uri to benchmarks read.');
      }
      if (options.children) {
        const sections = await benchmarkSections().catch(reportCatalogError);
        const children = benchmarkChildren(sections, topic);
        try { writeRead(JSON.stringify(options.page === undefined ? children : benchmarkPage(children, options.page))+'\n'); }
        catch (error) { fail(error.message); }
      } else if (options.receipts || options.replays) {
        const files = options.receipts ? receiptFiles : replayFiles;
        writeRead(JSON.stringify(linkedUris(topic.text,files).map(uri => files.get(uri)))+'\n');
      } else if (options.overview || overviewUri) writeRead(benchmarkOverview(topic,true));
      else writeRead(topic.text);
      break;
    }
    const sections = await benchmarkSections().catch(reportCatalogError);
    if (action === 'suggest') {
      if (!words.length || Object.keys(options).some(key => !['_', 'receipts', 'replays'].includes(key)) ||
          (options.receipts && options.replays) ||
          [options.receipts,options.replays].some(flag => flag !== undefined && flag !== true))
        fail('Use benchmarks suggest <question> [--receipts | --replays]');
      try { console.log(JSON.stringify(suggestBenchmarks(sections, words.join(' '), {requireReceipts:options.receipts,requireReplays:options.replays}), null, 2)); }
      catch (error) { fail(error.message); }
      break;
    }
    const searchFlags = action === 'search' ? ['_', 'page', 'whole-words'] : ['_', 'page'];
    if (!['search', 'find'].includes(action) || !words.length || Object.keys(options).some(key => !searchFlags.includes(key)) ||
        (options['whole-words'] !== undefined && options['whole-words'] !== true))
      fail('Use benchmarks suggest <question>, benchmarks search <words>, benchmarks find <phrase>, benchmarks read <topic-uri>, or benchmarks receipt <path-or-uri>');
    try {
      const query = words.join(' ');
      const matches = action === 'find' ? findBenchmarks(sections, query) : matchingBenchmarks(sections, query, true, {wholeWordsOnly:options['whole-words']});
      const result = benchmarkPage(matches, options.page ?? '1');
      result.items = result.items.map(({title, uri}) => ({title, uri}));
      console.log(JSON.stringify(result, null, 2));
    } catch (error) { fail(error.message); }
    break;
  }
  case 'usage': {
    if (options._[0] === 'compare') {
      if (options._.length !== 2 || Object.keys(options).some(key => key !== '_'))
        fail('Use usage compare PAIRED-SUMMARIES.json (baseline first)');
      try {
        const {decodeText} = await import('../decode-text.mjs');
        const reports = JSON.parse(decodeText(readFileSync(options._[1])));
        if (!Array.isArray(reports) || reports.length !== 2 ||
            reports.some(report => !Array.isArray(report?.results) || !report.results.length ||
              report.results.some(turn => !turn || (!turn.parentToolTraffic && !turn.codexItemTraffic))))
          throw Error('Expected two transcript summaries in one array, baseline first');
        const {compareCapture} = await import('../bench/compare-capture.mjs');
        const {baseline, capture, baselineMinusCapture, initialUserTextMatch} = compareCapture(reports);
        const usage = arm => ({
          completed: arm.completed, reportedInputTokens: arm.reportedInputTokens,
          reportedOutputTokens: arm.reportedOutputTokens, cacheReadTokens: arm.cacheReadTokens,
          toolResultTextBytes: arm.toolResultTextBytes, maxToolResultTextBytes: arm.maxToolResultTextBytes,
          cacheCreationTokens: arm.cacheCreationTokens, combinedReportedTokens: arm.combinedReportedTokens,
          combinedCacheInclusiveTokens: arm.combinedCacheInclusiveTokens, workerTokenBreakdown: arm.workerTokenBreakdown
        });
        const percent = metric => baseline[metric] > 0 && baselineMinusCapture[metric] !== null
          ? 100 * baselineMinusCapture[metric] / baseline[metric] : null;
        console.log(JSON.stringify({host:baseline.host, initialUserTextMatch, baseline:usage(baseline),
          minions:usage(capture), baselineMinusMinionsReportedTokens:baselineMinusCapture.combinedReportedTokens,
          baselineMinusMinionsCacheInclusiveTokens:baselineMinusCapture.combinedCacheInclusiveTokens,
          baselineMinusMinionsToolResultTextBytes:baselineMinusCapture.toolResultTextBytes,
          baselineMinusMinionsMaxToolResultTextBytes:baselineMinusCapture.maxToolResultTextBytes,
          baselineMinusMinionsReportedPercent:percent('combinedReportedTokens'),
          baselineMinusMinionsCacheInclusivePercent:percent('combinedCacheInclusiveTokens')}));
      } catch (error) { fail(error.message); }
      break;
    }
    const jsonPeriod = options['json-period'];
    if (options._.length || Object.keys(options).some(key=>!['_','since','workspace','json','json-period','provider','reasons','reviews'].includes(key)) ||
        options.workspace === true || [options.json,jsonPeriod,options.reasons,options.reviews].some(flag=>flag !== undefined && flag !== true)) fail('Invalid usage options');
    if (options.json && jsonPeriod) fail('Choose either --json or --json-period');
    const workspace = workspaceFrom(options);
    if (options.provider !== undefined && options.json) fail('--provider selects one period. Use --since to choose it.');
    if (options.reviews && (options.provider !== undefined || options.json || jsonPeriod || options.reasons)) fail('--reviews returns one period of answer reviews. Use --since to choose it.');
    if (options.reasons && (options.provider !== undefined || options.json || jsonPeriod)) fail('--reasons returns one period of failure counts. Use --since to choose it.');
    const {usageSummary,formatUsage,readAnswerReviews,readFailureReasons,readProviderModelUsage} = await import('../usage.mjs');
    try {
      const since=options.since ?? '7d';
      if (options.reviews) {
        console.log(JSON.stringify(await readAnswerReviews({workspace,since})));
      } else if (options.reasons) {
        console.log(JSON.stringify(await readFailureReasons({workspace,since})));
      } else if (options.provider !== undefined) {
        console.log(JSON.stringify(await readProviderModelUsage(options.provider,{workspace,since})));
      } else {
        const report=await usageSummary({workspace,since,selectedOnly:!options.json});
        console.log(options.json || jsonPeriod ? JSON.stringify(report) : formatUsage(report));
      }
    } catch (error) { fail(error.message); }
    break;
  }
  case 'capabilities': {
    const [action, model, capability, verdict] = options._;
    if (action === 'qualify-logs') {
      const [, provider, workerModel, required] = options._;
      if (options._.length !== 4 || !/^[1-4]$/.test(required) || Object.keys(options).some(key => !['_','workspace','since','require-pass'].includes(key)))
        fail('Usage: free-sidekick capabilities qualify-logs PROVIDER MODEL REQUIRED [--require-pass] [--since UTC] [--workspace DIR] (REQUIRED is 1 through 4)');
      const {observations} = await import('./history.mjs');
      if (options['require-pass'] !== undefined && options['require-pass'] !== true) fail('--require-pass takes no value');
      const {qualifyLogFixtures} = await import('../probe-fixture.mjs');
      const history = await observations(historyPath(workspaceFrom(options)), {strict:true});
      const report = qualifyLogFixtures(history, {provider, model:workerModel}, Number(required), options.since);
      console.log(JSON.stringify(report, null, 2));
      if (options['require-pass'] && report.status !== 'pass') process.exitCode = 3;
      break;
    }
    if (action === 'compare-logs') {
      if (options._.length !== 5 || Object.keys(options).some(key => !['_', 'workspace', 'since'].includes(key))) {
        fail('Usage: free-sidekick capabilities compare-logs PROVIDER MODEL PROVIDER MODEL [--since UTC] [--workspace DIR]');
      }
      const [, leftProvider, leftModel, rightProvider, rightModel] = options._;
      if (leftProvider === rightProvider && leftModel === rightModel) fail('Supply two distinct provider/model pairs');
      const {observations} = await import('./history.mjs');
      const {compareLogFixtures} = await import('../probe-fixture.mjs');
      const history = await observations(historyPath(workspaceFrom(options)), {strict:true});
      console.log(JSON.stringify(compareLogFixtures(history, {provider:leftProvider,model:leftModel},
        {provider:rightProvider,model:rightModel}, options.since), null, 2));
      break;
    }
    if (action === 'summary') {
      if (options._.length !== 1 || Object.keys(options).some(key => !['_', 'workspace'].includes(key))) {
        fail('Usage: free-sidekick capabilities summary [--workspace DIR]');
      }
      await prepareEnvironment(options);
      const {capabilityReport} = await import('../worker.mjs');
      console.log(JSON.stringify(await capabilityReport({view: 'summary'}), null, 2));
      break;
    }
    if (action !== 'note' || options._.length !== 4 || !['supported', 'unsupported'].includes(verdict) || typeof options.source !== 'string') {
      fail('Usage: free-sidekick capabilities note <route-id|openrouter-free-model> <capability> supported|unsupported --source URL [--workspace DIR]');
    }
    loadWorkspaceEnvironment(options);
    const {remember} = await import('../worker.mjs');
    try {
      console.log(JSON.stringify(await remember({model, capability, supported: verdict === 'supported', source: options.source})));
    } catch (error) { fail(error.message); }
    break;
  }
  case 'hooks': {
    const [host, mode] = rest;
    if (rest.length !== 2 || host !== 'claude' || !['capture', 'remind', 'combined'].includes(mode)) {
      fail('Usage: free-sidekick hooks claude capture|remind|combined');
    }
    const matcher = mode === 'capture' ? '^(Bash|PowerShell)$'
      : '^(Bash|BashOutput|PowerShell|Read|Grep|Glob|NotebookRead|mcp__(plugin_[A-Za-z0-9_.-]+_)?free-sidekick__(delegate|spawn|wait|wait_many|follow_up))$';
    const script = mode === 'remind' ? 'delegation-reminder.mjs' : 'capture-output.mjs';
    const args = [path.join(packageRoot, 'bin', script)];
    if (mode === 'combined') args.push('--remind');
    const handler = {type: 'command', command: process.execPath, args};
    console.log(JSON.stringify({hooks: {PostToolUse: [{matcher, hooks: [handler]}]}}, null, 2));
    break;
  }
  case 'captures': {
    // Local and read-only: no inference, no settings, and the captures folder is never created.
    const sub = options._[0];
    if (sub === 'show') {
      if (options._.length !== 2 || options.workspace === true ||
          Object.keys(options).some(key => !['_', 'workspace'].includes(key))) {
        fail('Usage: free-sidekick captures show <id> [--workspace DIR]');
      }
      const {captureMetadata, CaptureError} = await import('./capture-output.mjs');
      const workspace = workspaceFrom({workspace: options.workspace || process.env.MINIONS_CAPTURE_ROOT}, 'Capture workspace not found');
      let metadata;
      try { metadata = await captureMetadata(workspace, options._[1]); }
      catch (error) { fail('captures show: ' + (error instanceof CaptureError ? error.message : 'could not inspect the capture')); }
      if (!metadata) fail('captures show: unknown workspace capture');
      console.log(JSON.stringify(metadata, null, 2));
      break;
    }
    if (sub === 'count') {
      if (options._.length !== 3 || options.workspace === true || typeof options.text !== 'string' ||
          (options.locations !== undefined && options.locations !== true) ||
          (options['first-line'] !== undefined && options['first-line'] !== true) ||
          Object.keys(options).some(key=>!['_','workspace','text','locations','first-line'].includes(key)))
        fail('Usage: free-sidekick captures count <id> <stdout|stderr> --text=LITERAL [--locations] [--first-line] [--workspace DIR]');
      const {countCaptureText, CaptureError} = await import('./capture-output.mjs');
      const workspace = workspaceFrom({workspace:options.workspace || process.env.MINIONS_CAPTURE_ROOT});
      try { console.log(JSON.stringify(await countCaptureText(workspace,options._[1],options._[2],options.text,{locations:options.locations,firstLine:options['first-line']}))); }
      catch (error) { fail('captures count: ' + (error instanceof CaptureError ? error.message : 'could not read the capture')); }
      break;
    }
    if (sub === 'raw' || sub === 'line') {
      const numbered = sub === 'line';
      const allowed = numbered ? ['_', 'workspace', 'context'] : ['_', 'workspace'];
      const unknown = Object.keys(options).filter(key => !allowed.includes(key));
      if (options._.length !== (numbered ? 4 : 3) || unknown.length || options.workspace === true)
        fail(`Usage: free-sidekick captures ${sub} <id> <stdout|stderr>${numbered ? ' <number> [--context 0..3]' : ''} [--workspace DIR]`);
      if (options.context !== undefined && !/^[0-3]$/.test(options.context)) fail('--context must be 0, 1, 2 or 3');
      const number = Number(options._[3]);
      if (numbered && (!/^[1-9]\d*$/.test(options._[3]) || !Number.isSafeInteger(number))) fail('Expected a positive safe record number');
      const [, id, stream] = options._;
      const {readCaptureStream, readCaptureContext, CaptureError} = await import('./capture-output.mjs');
      const workspace = workspaceFrom({workspace: options.workspace || process.env.MINIONS_CAPTURE_ROOT}, 'Capture workspace not found');
      const radius = Number(options.context ?? 0);
      try {
        if (!numbered) {
          process.stdout.write(await readCaptureStream(workspace, id, stream));
          break;
        }
        const context = await readCaptureContext(workspace, id, stream, number, radius);
        if (!context) fail(`captures line: record ${number} is outside the saved stream`);
        console.log(JSON.stringify(options.context === undefined ? context.rows[0] : context));
      } catch (error) {
        fail(`captures ${sub}: ${error instanceof CaptureError ? error.message : `could not read the capture${error?.code ? ` (${error.code})` : ''}`}`);
      }
      break;
    }
    const usage = 'Usage: free-sidekick captures list [--workspace DIR] [--limit N] [--before ID]';
    const unknown = Object.keys(options).filter(key => !['_', 'workspace', 'limit', 'before'].includes(key));
    if (options._.length !== 1 || sub !== 'list' || unknown.length || options.workspace === true) fail(usage);
    let limit;
    if (options.limit !== undefined) {
      if (typeof options.limit !== 'string' || !/^\d{1,3}$/.test(options.limit)) fail('--limit must be an integer from 1 to 100');
      limit = Number(options.limit);
      if (limit < 1 || limit > 100) fail('--limit must be an integer from 1 to 100');
    }
    // The hook script runs main() only when it is the entry script, so importing it here has no side effects.
    const {listCaptures, validCaptureId} = await import('./capture-output.mjs');
    // Checked before the workspace is resolved, so a bad cursor fails even where there is nothing to list.
    const before = options.before;
    if (before !== undefined && !validCaptureId(before)) fail('--before must be a capture ID from free-sidekick captures list');
    const workspace = workspaceFrom({workspace: options.workspace || process.env.MINIONS_CAPTURE_ROOT});
    try { console.log(JSON.stringify(await listCaptures(workspace, {limit, before}), null, 2)); }
    catch (error) { fail(`captures list: ${error.message}`); }
    break;
  }
  case 'feedback': {
    if(options._[0]!=='evidence') {
      const {runFeedback}=await import('../feedback.mjs');
      process.exitCode=await runFeedback(options);
      break;
    }
    const [action,id]=options._;
    if(action!=='evidence' || options._.length!==2 || typeof id!=='string' || options.workspace===true ||
      Object.keys(options).some(k=>!['_','workspace','turn','failed-turns'].includes(k))) fail('Usage: free-sidekick feedback evidence <delegation-id> [--turn N | --failed-turns] [--workspace DIR]');
    if(options['failed-turns']!==undefined && (options['failed-turns']!==true || options.turn!==undefined))
      fail('Use --failed-turns alone or select one turn with --turn N');
    const turnFilter=Number(options.turn);
    if(options.turn!==undefined && (typeof options.turn!=='string' || !/^[1-9]\d*$/.test(options.turn) || !Number.isSafeInteger(turnFilter)))
      fail('--turn requires a positive safe integer');
    const {observations,servedAttempt,attemptFailureReason,toolRejectionEvidence,preflightFailureReason,attemptedTurnFailure}=await import('./history.mjs');
    const history=await observations(historyPath(workspaceFrom(options)),{strict:true});
    if(options['failed-turns']) {
      const turns=new Set();
      let found=false;
      for(const event of history) {
        if(event.delegationId!==id) continue;
        found=true;
        const turn=event.turn===undefined ? 1 : event.turn;
        if(event.kind==='turn_failed' && Number.isSafeInteger(turn) && turn>0) turns.add(turn);
      }
      if(!found) fail('No recorded history for that delegation.');
      console.log(JSON.stringify({recordedFailedTurns:[...turns].sort((a,b)=>a-b)}));
      break;
    }
    const routes=JSON.parse(readFileSync(path.join(packageRoot,'routes.json'),'utf8'));
    const events=history.filter(e=>e.delegationId===id &&
      (options.turn===undefined || (e.turn===undefined ? 1 : e.turn)===turnFilter));
    const attempts=events.filter(e=>!e.kind || e.kind==='route_cancelled').map(e=>{
      const route=routes.find(r=>r.profile===e.route && r.model===e.model);
      const evidence={route:route?.id ?? 'uncatalogued',
        ...(Number.isSafeInteger(e.turn) && e.turn>0?{turn:e.turn}:{}),
        ...(Number.isSafeInteger(e.requests) && e.requests>=0?{requests:e.requests}:{})};
      if(e.kind==='route_cancelled') return {...evidence,outcome:'cancelled'};
      const failed=Boolean(e.error || e.reason);
      const outcome=failed?'failed':servedAttempt(e)?'completed':'unknown';
      return {...evidence,outcome,...(failed && {reason:attemptFailureReason(e),...toolRejectionEvidence(e)}),
        ...(failed && Number.isSafeInteger(e.failedRound) && e.failedRound>0 && {failedRound:e.failedRound})};
    });
    const preflight=new Map();
    const turnFailures=new Map();
    for(const event of events) {
      if(event.kind!=='turn_failed') continue;
      const turn=event.turn===undefined ? 1 : event.turn;
      if(!Number.isSafeInteger(turn) || turn<1) continue;
      const reason=preflightFailureReason(event);
      if(reason) preflight.set(turn,{turn,reason});
      else preflight.delete(turn);
      if(attemptedTurnFailure(event)) turnFailures.set(turn,{turn,reason:event.reasonCode,attemptCount:event.attemptCount});
      else turnFailures.delete(turn);
    }
    if(!attempts.length && !preflight.size && !turnFailures.size) fail(options.turn===undefined
      ? 'No attempt evidence for that delegation in the selected history.' : 'No recorded evidence for the selected delegation turn.');
    const {version}=JSON.parse(readFileSync(path.join(packageRoot,'package.json'),'utf8'));
    console.log(JSON.stringify({minionsVersion:version,nodeVersion:process.version,platform:process.platform,
      ...(turnFailures.size?{turnFailures:[...turnFailures.values()]}:{}),
      ...(preflight.size?{preflightFailures:[...preflight.values()]}:{}),attempts},null,2));
    break;
  }
  case 'providers': {
    if(options._[0]==='research') {
      if(options._.length!==1 || Object.keys(options).some(k=>k!=='_')) fail('Usage: free-sidekick providers research');
      const {providerResearchIndex}=await import('../discovery.mjs');
      console.log(JSON.stringify(providerResearchIndex(),null,2));
      break;
    }
    if(options._[0]==='leads' && options.uncatalogued!==undefined) {
      if(options._.length!==1 || options.uncatalogued!==true || Object.keys(options).some(k=>!['_','uncatalogued'].includes(k))) {
        fail('Usage: free-sidekick providers leads --uncatalogued');
      }
      const {uncataloguedProviderLeads}=await import('../provider-sources.mjs');
      console.log(JSON.stringify(await uncataloguedProviderLeads(),null,2));
      break;
    }
    if(options._.join(' ')==='leads quota-history') {
      if(!['source','provider','model'].every(key=>typeof options[key]==='string') ||
         (options.summary!==undefined && options.summary!==true) ||
         Object.keys(options).some(key=>!['_','source','provider','model','summary','as-of'].includes(key))) {
        fail('Usage: free-sidekick providers leads quota-history --source ID --provider ID --model ID [--summary] [--as-of UTC]');
      }
      const {savedModelQuotaHistory}=await import('../provider-sources.mjs');
      try { console.log(JSON.stringify(await savedModelQuotaHistory(options.source,options.provider,options.model,{summary:options.summary,asOf:options['as-of']}),null,2)); }
      catch(error) { fail('providers leads: '+error.message); }
      break;
    }
    if(options._[0]==='leads' && options.model!==undefined) {
      if(options._.length!==1 || Object.keys(options).some(k=>!['_','model','prompt-tokens','output-tokens'].includes(k))) fail('Usage: free-sidekick providers leads --model ID [--prompt-tokens N --output-tokens N]');
      const {findModelLeads}=await import('../provider-sources.mjs');
      try { console.log(JSON.stringify(await findModelLeads(options.model,tokenBudgetOptions(options)),null,2)); }
      catch(error) { fail('providers leads: '+error.message); }
      break;
    }
    if(options._[0]==='leads' && options.provider!==undefined) {
      const changes=options._.join(' ')==='leads changes';
      const allowed=changes ? ['_','provider','source'] : ['_','provider'];
      if((options._.length!==1 && !changes) || typeof options.provider!=='string' ||
         (options.source!==undefined && typeof options.source!=='string') || Object.keys(options).some(k=>!allowed.includes(k))) {
        fail('Usage: free-sidekick providers leads --provider ID | providers leads changes --provider ID [--source ID]');
      }
      const {compareProviderLeads,providerLeadChanges}=await import('../provider-sources.mjs');
      try { console.log(JSON.stringify(changes ? await providerLeadChanges(options.provider,options.source) : await compareProviderLeads(options.provider),null,2)); }
      catch(error) { fail('providers leads: '+error.message); }
      break;
    }
    if(options._[0]==='announcements') {
      if(options._.length!==2 || Object.keys(options).some(k=>!['_','id'].includes(k))) fail('Usage: free-sidekick providers announcements TYPE [--id ID]');
      const {savedAnnouncements}=await import('../provider-sources.mjs');
      try { console.log(JSON.stringify(await savedAnnouncements(options._[1],undefined,options.id),null,2)); }
      catch(error) { fail(error.message); }
      break;
    }
    if(options._[0]==='deadlines') {
      if(options._.length!==1 || Object.keys(options).some(k=>!['_','as-of'].includes(k))) fail('Usage: free-sidekick providers deadlines [--as-of YYYY-MM-DD]');
      const {providerDeadlines}=await import('../provider-sources.mjs');
      try { console.log(JSON.stringify(await providerDeadlines(options['as-of']),null,2)); }
      catch(error) { fail(error.message); }
      break;
    }
    if(options._[0]==='offer-conditions') {
      const {validProviderId}=await import('../discovery.mjs');
      if(options._.length!==1 || Object.keys(options).some(k=>!['_','provider'].includes(k)) ||
        (options.provider!==undefined && !validProviderId(options.provider))) fail('Usage: free-sidekick providers offer-conditions [--provider ID]');
      const {savedOfferConditions}=await import('../provider-sources.mjs');
      console.log(JSON.stringify(await savedOfferConditions(options.provider)));
      break;
    }
    if(options._[0]==='scout') {
      if(options._.length!==1 || Object.keys(options).some(k=>!['_','refresh','due','models','summary'].includes(k)) ||
        (options.models!==undefined && (typeof options.models!=='string' || options.models.split(',').length>12 || options.models.split(',').some(m=>!m.trim() || m.length>128 || /[\x00-\x1f\x7f]/.test(m)))) || [options.refresh,options.due,options.summary].some(v=>v!==undefined && v!==true) || (options.refresh && options.due)) fail('Usage: free-sidekick providers scout [--refresh | --due] [--models names] [--summary]');
      const {providerScout}=await import('../provider-sources.mjs');
      console.log(JSON.stringify(await providerScout({summary:options.summary===true,refresh:options.refresh===true,due:options.due===true,models:options.models?.split(',') ?? []}),null,2));
      break;
    }
    if(['sources','leads'].includes(options._[0])) {
      const command=options._.join(' ');
      if(!['sources','sources refresh','leads','leads changes','leads credits','leads quotas','leads replacements'].includes(command) || Object.keys(options).some(k=>!['_','source'].includes(k)) ||
         (options.source!==undefined && (['sources','leads credits'].includes(command) || typeof options.source!=='string'))) {
        fail('Usage: free-sidekick providers sources [refresh --source ID] | providers leads credits | providers leads [changes|quotas|replacements] [--source ID]');
      }
      const {providerSources,refreshProviderLeads,savedProviderLeads,savedLeadChanges,savedCreditTerms,savedQuotaChanges,savedReplacementCandidates}=await import('../provider-sources.mjs');
      if(command==='sources') { console.log(JSON.stringify(providerSources,null,2)); break; }
      const operation={'leads':savedProviderLeads,'leads changes':savedLeadChanges,'leads credits':savedCreditTerms,'leads quotas':savedQuotaChanges,'leads replacements':savedReplacementCandidates,'sources refresh':refreshProviderLeads}[command];
      try { console.log(JSON.stringify(await operation(options.source),null,2)); }
      catch(error) { fail('providers '+command+': '+error.message); }
      break;
    }
    if(options._[0]==='coverage') {
      if(options._.length!==1 || options.workspace===true || Object.keys(options).some(k=>!['_','workspace'].includes(k)))
        fail('Usage: free-sidekick providers coverage [--workspace DIR]');
      loadWorkspaceEnvironment(options);
      loadSavedKeys();
      const routes=JSON.parse(readFileSync(path.join(packageRoot,'routes.json'),'utf8'));
      const {state:openCode}=await openCodeState();
      const launcher=setupLauncher();
      const rows=providerCatalog.map(p=>{
        const routeIds=routes.filter(r=>r.platform===p.id && ['cli','direct','direct-or-gateway'].includes(r.transport)).map(r=>r.id);
        let state='configured';
        let setup;
        if(p.cli && openCode!=='found') state='cli_'+openCode;
        else if(p.anonymous && process.env[p.optInEnv]!=='1') state='opt_in_required';
        else if(p.keyEnv && !process.env[p.keyEnv]) {
          state='key_missing';
          setup=keySetupCommand(p,launcher,p.accountEnv && !process.env[p.accountEnv]);
        } else if(p.accountEnv && !process.env[p.accountEnv]) {
          state='account_id_missing';
          setup=launcher+' keys set-account '+p.id+' --account <id>';
        }
        return {provider:p.id,label:p.label,state,routeIds,terms:p.freeTier,
          termsSource:p.termsSource??null,termsCheckedAt:p.termsCheckedAt??null,
          accountLimitsUrl:p.accountLimitsUrl??null,signup:p.signup,setup,
          ...(setup && launcher==='node bin/free-sidekick.mjs' && process.cwd()!==packageRoot ? {setupDirectory:packageRoot} : {})};
      });
      const setupCounts={};
      for(const row of rows) setupCounts[row.state]=(setupCounts[row.state]??0)+1;
      console.log(JSON.stringify({scope:'Catalogued direct providers and keyless OpenCode on this machine. Configuration alone does not verify current access or remaining quota.',setupCounts,providers:rows},null,2));
      break;
    }
    if(options._[0]==='note') {
      const usage='Usage: free-sidekick providers note <provider-id> --source <public-https-url> [--discovery-source URL] [--offer TYPE [--offer-id ID] [--scheduled-end YYYY-MM-DD]] --checked-at YYYY-MM-DD --claim "short public finding"';
      const id=String(options._[1]??'').toLowerCase();
      if(options._.length!==2 || Object.keys(options).some(k=>!['_','source','discovery-source','offer','offer-id','scheduled-end','checked-at','claim'].includes(k)) ||
        [options.source,options['checked-at'],options.claim].some(v=>typeof v!=='string')) fail(usage);
      const {saveProviderFinding}=await import('../discovery.mjs');
      try {
        const result=await saveProviderFinding(id,{source:options.source,discoverySource:options['discovery-source'],offer:options.offer,offerId:options['offer-id'],scheduledEnd:options['scheduled-end'],checkedAt:options['checked-at'],claim:options.claim});
        console.log(JSON.stringify(result,null,2));
      } catch(error) { fail('providers note: '+error.message); }
      break;
    }
    if(options._[0]==='setup') {
      const {providerSetup,validProviderId}=await import('../discovery.mjs');
      const id=String(options._[1]??'').toLowerCase();
      if(options._.length!==2 || !validProviderId(id)) fail('Usage: free-sidekick providers setup <provider-id>');
      console.log(JSON.stringify(await providerSetup(id),null,2));
      break;
    }
    if(options._[0]==='vision') {
      if(options._.length!==1 || (options.offline!==undefined && options.offline!==true) ||
          Object.keys(options).some(k=>!['_','offline'].includes(k))) fail('Usage: free-sidekick providers vision [--offline]');
      const {providerSummary}=await import('../discovery.mjs');
      const summary=await providerSummary({vision:true,offline:options.offline===true}).catch(error=>fail('providers vision: '+error.message));
      console.log(JSON.stringify(summary,null,2));
      break;
    }
    // parseArgs reads "--offline groq" as a value; treat that value as the ID.
    if(typeof options.offline==='string') options._.push(options.offline);
    if(options._[0]==='inspect') {
      const id=String(options._[1]??'').toLowerCase();
      const {providerDossier,validProviderId}=await import('../discovery.mjs');
      if(options._.length!==2 || !validProviderId(id)) fail('Usage: free-sidekick providers inspect <provider-id> [--offline]');
      console.log(JSON.stringify(await providerDossier(id,{offline:options.offline!==undefined}),null,2));
      break;
    }
    const sub=options._.join(' ');
    if(options.offline!==undefined) fail('--offline applies to providers inspect and providers vision; providers changes never contacts the catalog.');
    if(!['refresh','changes'].includes(sub)) fail('Usage: free-sidekick providers refresh|changes|vision|inspect <provider-id>');
    if(sub==='changes') {
      // The rows from the last saved refresh, without contacting the catalog.
      const {savedProviderChanges}=await import('../discovery.mjs');
      const saved=await savedProviderChanges();
      if(!saved) fail('No readable saved provider catalog. Run '+setupLauncher()+' providers refresh first.');
      console.log(JSON.stringify(saved,null,2));
      break;
    }
    const {providerInventory,accessCounts}=await import('../discovery.mjs');
    const {report,file}=await providerInventory({force:true}).catch(error=>fail('providers refresh: '+error.message));
    console.log(JSON.stringify({source:report.source,observedAt:report.observedAt,providers:new Set(report.models.map(m=>m.provider)).size,
      previousObservedAt:report.previousObservedAt,candidates:report.models.length,byAccess:accessCounts(report.models),
      loopbackApiCandidates:report.models.filter(m=>m.loopbackApi === true).length,
      added:report.added,removed:report.removed,changed:report.changed,file},null,2));
    break;
  }
  case 'connect': {
    validateSetupFlags(options, ['model', 'runtime']);
    if (options._.length > 1) fail('connect accepts one provider mode. Use --workspace DIR for the project path.');
    installOptions(options);
    const mode=options._[0]??'auto';
    if (!['auto','local','openrouter','opencode'].includes(mode)) fail('Usage: free-sidekick connect [local|openrouter|opencode] [--model TAG] [--workspace DIR]');
    if(options.runtime!==undefined && (mode!=='local' || !isLocalRuntime(options.runtime))) fail('Usage: free-sidekick connect local --runtime ollama|lmstudio|llamacpp [--model ID] [--workspace DIR]');
    const workspace=workspaceFrom(options);
    const opencode=mode==='opencode';
    loadEnvFile();loadSettings();
    const openRouterKeyFromConfig=Boolean(process.env.SIDEKICK_OPENROUTER_FREE_KEY);
    // OpenCode's free routes need no saved provider keys.
    if(!opencode) loadSavedKeys();
    let openCodeBin;
    if((opencode || mode==='auto') && process.env.SIDEKICK_OPENCODE_CLI!=='0') {
      const {findOpenCode}=await import('../cli-worker.mjs');
      const found=findOpenCode();
      if(found) openCodeBin=path.resolve(found);
    }
    let openCodeRoutes=[];
    if(opencode) {
      if(process.env.SIDEKICK_OPENCODE_CLI==='0') fail('The OpenCode worker is disabled (SIDEKICK_OPENCODE_CLI=0). Remove that setting, then rerun connect opencode.');
      if(!openCodeBin) fail('OpenCode CLI not found. Install OpenCode or set SIDEKICK_OPENCODE_BIN to its path, then rerun connect opencode.');
      // Before any probe sends it work, the CLI must offer every option the isolated worker relies on.
      const {openCodePreflight}=await import('../cli-worker.mjs');
      const preflight=await openCodePreflight(openCodeBin);
      if(!preflight.ok) fail(preflight.reason+' Nothing was registered. For browser-based provider setup, run connect openrouter with the same workspace option.');
      // Catalog order from routes.json; --model narrows to one route ID or OpenCode model ID.
      openCodeRoutes=JSON.parse(readFileSync(path.join(packageRoot,'routes.json'),'utf8'))
        .filter(r=>r.platform==='opencode' && r.transport==='cli' && (!options.model || options.model===r.id || options.model===r.model));
      if(!openCodeRoutes.length) fail(options.model?`No OpenCode route matches ${options.model}.`:'No OpenCode routes are configured.');
    }
    function requireOpenRouterCandidates(inventory) {
      if(inventory.models.length) return;
      fail(inventory.exclusionReason ?? (inventory.lookupErrors.length
        ? 'OpenRouter endpoint checks failed. Retry discovery later.'
        : 'No matching free tool-capable OpenRouter models were found.'));
    }
    if(mode==='openrouter' && !process.env.SIDEKICK_OPENROUTER_FREE_KEY) {
      const {openRouterDiscoveryReport}=await import('../discovery.mjs');
      requireOpenRouterCandidates(await openRouterDiscoveryReport({model:options.model},AbortSignal.timeout(20000)));
      process.env.SIDEKICK_OPENROUTER_FREE_KEY=await loginOpenRouter(options);
    }
    const usesLocal=mode==='auto' || mode==='local';
    // The local runtime to verify and its model. Auto mode only looks for an installed Ollama model unless a runtime
    // already has a saved selection; connect local checks the runtimes in order, or just the one named by --runtime.
    let local;
    const localReasons={};
    if(usesLocal) {
      const {listLocalEntries,inspectLocalRuntimeModel,probeToolUse,validLocalModelId}=await import('../local-runtimes.mjs');
      // --model without --runtime is the original Ollama flag: it names an Ollama model and never selects another runtime.
      const order=options.runtime ? [options.runtime] : options.model && mode==='local' ? ['ollama'] : localRuntimeIds;
      for(const id of order) {
        const rt=localRuntimes[id];
        const chosen=options.model && id===(options.runtime ?? 'ollama') ? options.model : process.env[rt.modelEnv];
        if(mode==='auto' && id!=='ollama' && !chosen) continue;
        try {
          if(chosen) { await inspectLocalRuntimeModel(id,chosen); local={id,model:chosen}; break; }
          const listed=await listLocalEntries(id,AbortSignal.timeout(5000));
          if(!listed.length) {
            localReasons[id]=emptyLocalInventory(rt);
            continue;
          }
          if(id==='ollama') {
            const {inspectLocalModel}=await import('../ollama.mjs');
            for(const m of listed.sort((x,y)=>x.size-y.size)) {
              try {
                await inspectLocalModel(m.name);
                local={id,model:m.name};
                break;
              } catch(error) {
                localReasons[id]='Model '+m.name+': '+error.message;
              }
            }
          } else {
            // Each candidate costs one real inference request, so only a few models are tried.
            const candidates=[...new Set(listed.map(entry=>entry.name).filter(name=>validLocalModelId(name) && !/embed/i.test(name)))];
            if (!candidates.length) {
              localReasons[id]=rt.label+' returned model IDs, but automatic selection skipped every ID (embedding name or unsupported ID format). Load a tool-capable chat model or select a valid chat model ID with --runtime '+id+' --model ID.';
              continue;
            }
            const batch=candidates.slice(0,3);
            for(const name of batch) {
              try {await probeToolUse(id,name);local={id,model:name};break;} catch(error) {localReasons[id]=error.message;}
            }
            if(!local && candidates.length>batch.length) {
              localReasons[id]+=' Tried '+batch.length+' of '+candidates.length+' candidates. Next untested model: '+candidates[batch.length];
            }
          }
          if(local) break;
          localReasons[id]??='No installed tool-capable model found.';
        } catch(error) { localReasons[id]=error.message; }
      }
      if(!local && mode==='local') {
        console.error('free-sidekick: No local runtime passed.');
        for (const [id, reason] of Object.entries(localReasons)) console.error('  '+id+': '+reason);
        console.error('Rerun connect local after resolving the reported issue:');
        console.error([setupLauncher(), 'connect', ...rest.map(shellArgument)].join(' '));
        process.exitCode=1;
        break;
      }
    }
    const env={...process.env};
    if(local) env[localRuntimes[local.id].modelEnv]=local.model;
    if(openCodeBin) env.SIDEKICK_OPENCODE_BIN=openCodeBin;
    let routes=[null];
    if(mode==='local') routes=[local.id];
    // Each pinned probe clears local-runtime and gateway settings itself (prepareEnvironment).
    if(opencode) routes=openCodeRoutes.map(r=>r.id);
    const hosted=mode==='openrouter';
    const deadline=Date.now()+90000;
    let cap=3;
    if(hosted) {
      const {openRouterStatus}=await import('./openrouter-auth.mjs');
      const quota=await openRouterStatus(env.SIDEKICK_OPENROUTER_FREE_KEY);
      if(quota.state==='invalid_key') {
        const recovery=openRouterKeyFromConfig
          ? 'Update the OpenRouter key in the launching environment or Minions key file, or remove that override to use browser authorization.'
          : 'Renew browser authorization with '+setupLauncher()+' keys login openrouter'+
            (setupLauncher()==='node bin/free-sidekick.mjs' ? ' from this directory.' : '.');
        fail('OpenRouter rejected the configured key. '+recovery+' Then repeat the original connect openrouter command.');
      }
      if(quota.utcDayRequests) cap=Math.min(cap,Math.floor(quota.utcDayRequests.remaining/2));
      if(!cap) fail('OpenRouter has fewer than two free requests left today. One tool-use probe needs two.');
      const {discoverOpenRouter}=await import('../discovery.mjs');
      const inventory=await discoverOpenRouter(options.model,AbortSignal.timeout(20000));
      requireOpenRouterCandidates(inventory);
      const priority=m=>m.model===env.SIDEKICK_OPENROUTER_LAST_MODEL?2:m.route?1:0;
      routes=inventory.models.sort((a,b)=>priority(b)-priority(a)).map(m=>m.model);
      env.SIDEKICK_WORKER_ROUNDS='2';
      env.SIDEKICK_MAX_RESET_WAIT_MS='1';

    }
    let receipt;
    const tried=[];
    for(const route of hosted?routes.slice(0,cap):routes) {
      const timeout=hosted?Math.min(45000,deadline-Date.now()):300000;
      if(hosted && timeout<5000) break;
      const run=spawnSync(process.execPath,[binPath,'probe',...(route?[route]:[]),'--workspace',workspace],
        {env,encoding:'utf8',windowsHide:true,timeout,maxBuffer:4*1024*1024});
      let result;
      try {result=JSON.parse(run.stdout?.trim().split(/\r?\n/).at(-1));} catch {}
      const expected=opencode?openCodeRoutes.find(r=>r.id===route):null;
      const servedMatches=!result?.served ? false
        : hosted ? result.served.model===route && result.served.provider==='openrouter'
        : opencode ? result.served.model===expected.model && result.served.provider==='opencode'
        : true;
      if(run.status===0 && result?.verified===true && result.served?.model && result.served?.provider && servedMatches) {receipt=result;break;}
      tried.push({route,reason:run.error?.code==='ETIMEDOUT'?'timeout':result?.verified===true?'served_mismatch':
        result?.attempts?.at(-1)?.reason??result?.reasonCode??(result?'unverified':'invalid_probe_output')});
    }
    if(!receipt && opencode) fail('No OpenCode route passed the read test. '+JSON.stringify({tried})+
      ' Run doctor for details, or use connect without opencode to try other configured workers.');
    if(!receipt && hosted) fail('OpenRouter onboarding stopped. '+JSON.stringify({tried,untried:routes.length-tried.length})+
      ' Use connect openrouter --model <publisher/model:free> to try a specific candidate.');
    if(!receipt && tried[0]?.reason==='no_routes_configured') {
      const {state:openCode,bin:launcher}=await openCodeState();
      const compatibility=launcher ? await (await import('../cli-worker.mjs')).openCodePreflight(launcher) : null;
      const keyless=openCode==='disabled' ? 'Keyless OpenCode models are turned off by SIDEKICK_OPENCODE_CLI=0. '
        : openCode==='missing' ? 'For keyless hosted models, install the OpenCode CLI and run connect opencode with the same workspace option. '
        : compatibility && !compatibility.ok ? compatibility.reason+' '
        : 'For keyless hosted models, run connect opencode with the same workspace option. ';
      const launcherCommand = setupLauncher();
      const commandScope = launcherCommand === 'node bin/free-sidekick.mjs' ? ' from this directory' : '';
      fail('No free worker is configured. '+keyless+'To use an OpenRouter account instead, run connect openrouter with the same workspace option to sign in through your browser; Minions saves the key for future projects. For an installed local Ollama, LM Studio or llama.cpp model, use connect local.'+
        '\nFor a free-tier Groq API key, use '+providerById.groq.signup+' and enter the key privately in a terminal with '+launcherCommand+' keys set groq'+commandScope+'.'+
        ' Then repeat your original connect command to verify the worker and preserve your host and workspace options.'+
        '\nTo research other providers, run '+launcherCommand+' providers scout --due --summary'+commandScope+'. Verify each lead against the official terms before proposing setup.');
    }
    if(!receipt) fail('No worker passed the read test ('+tried[0].reason+'). Run doctor for provider details.');
    if(isLocalRuntime(receipt.served.provider) && local?.id===receipt.served.provider) {
      saveSetting(localRuntimes[local.id].modelEnv,local.model);
      const urlEnv=localRuntimes[local.id].urlEnv;
      if(urlEnv && process.env[urlEnv]) saveSetting(urlEnv,process.env[urlEnv]);
    }
    if(hosted) {
      saveSetting('SIDEKICK_OPENROUTER_LAST_MODEL',receipt.served.model);
      saveSetting('SIDEKICK_OPENROUTER_DISCOVERY','1');
    }
    let registeredHosts=[];
    if(options.workspace || options.scope) {
      const policy=options.scope==='user'?path.join(os.homedir(),'.free-sidekick','fallback-policy'):path.join(workspace,'.sidekick','fallback-policy');
      const fallback=options.fallback ?? (existsSync(policy)?undefined:'FreeOnly');
      registeredHosts=await install({...options,fallback});
      if(receipt.served.provider==='opencode' && openCodeBin) saveSetting('SIDEKICK_OPENCODE_BIN',openCodeBin);
    }
    // Earlier unsuccessful candidates in the OpenCode and OpenRouter modes: route IDs and reason codes only.
    const previousAttempts=(opencode || hosted) ? tried.map(({route,reason})=>({route,
      reason:typeof reason==='string' && /^[a-z_]{1,40}$/.test(reason)?reason:'unknown'})) : [];
    console.log(JSON.stringify({verified:true,verificationScope:'worker_read_probe',hostCitationCheck:'not_run',worker:receipt.served,
      servedAttemptTools:receipt.attempts?.at(-1)?.tools,...(receipt.servedAttemptUsage ? {servedAttemptUsage:receipt.servedAttemptUsage} : {}),workspace,registered:registeredHosts.length>0,registeredHosts,
      ...(previousAttempts.length?{previousAttempts}:{})},null,2));
    break;
  }
  case 'discover': {
    if (options._.length !== 1 || options._[0] !== 'openrouter') fail('Usage: free-sidekick discover openrouter');
    const unknown = Object.keys(options).find(key=>!['_','model','compare','summary','vision','prompt-tokens','output-tokens'].includes(key));
    if (unknown !== undefined) fail('Unknown discovery option --'+unknown);
    for (const flag of ['compare','summary','vision']) {
      if (options[flag] !== undefined && options[flag] !== true) fail('--'+flag+' does not take a value');
    }
    const {openRouterDiscoveryReport,openRouterFreeModelId} = await import('../discovery.mjs');
    if (options.model !== undefined && (typeof options.model !== 'string' || !openRouterFreeModelId.test(options.model)))
      fail('--model requires an exact OpenRouter publisher/model:free ID');
    const budgets=tokenBudgetOptions(options);
    const inventory = await openRouterDiscoveryReport({compare: Boolean(options.compare), summary: Boolean(options.summary), vision: Boolean(options.vision), model: options.model,...budgets});
    if (inventory.comparisonError) process.exitCode = 1;
    console.log(JSON.stringify(inventory, null, 2));
    if (!inventory.models.length && inventory.lookupErrors.length) process.exitCode = 1;
    break;
  }
  case 'probe': {
    const unknown = Object.keys(options).find(key => !['_','workspace','check','fixture-seed','unreviewed-openrouter','since','preview'].includes(key));
    if (unknown) fail('Unknown probe option --'+unknown);
    if (options._.length > 1) fail('Supply at most one route to probe');
    if (options.workspace !== undefined && (typeof options.workspace !== 'string' || !options.workspace.trim()))
      fail('--workspace requires a directory');
    let target = options._[0];
    const unreviewed = options['unreviewed-openrouter'];
    if (options.preview !== undefined && (options.preview !== true || unreviewed !== true))
      fail('--preview requires --unreviewed-openrouter and takes no value');
    const cutoff = options.since === undefined ? undefined : utcTimestamp(options.since);
    if (cutoff !== undefined && (!unreviewed || !Number.isFinite(cutoff)))
      fail('--since requires --unreviewed-openrouter and a UTC timestamp YYYY-MM-DDTHH:mm:ss[.sss]Z');
    if (cutoff > Date.now()) fail('--since is in the future. Run the probe at or after the cutoff.');
    if (unreviewed !== undefined && (unreviewed !== true || options._.length || !['log','coverage'].includes(options.check)))
      fail('Use probe --unreviewed-openrouter --check log or coverage without a route name');
    if (options['fixture-seed'] !== undefined &&
        (!['log','coverage'].includes(options.check) || typeof options['fixture-seed'] !== 'string' || !/^(0|[1-9][0-9]{0,8})$/.test(options['fixture-seed'])))
      fail('--fixture-seed requires --check log or coverage and an integer from 0 through 999999999');
    if (options.check !== undefined && (!['log','coverage'].includes(options.check) || (!unreviewed && options._.length !== 1)))
      fail('Usage: free-sidekick probe <route> --check log|coverage');
    const workspace = options.preview ? workspaceFrom(options)
      : await prepareEnvironment(options, {openCodeOnly: isOpenCodeCliRoute(target)});
    if (unreviewed) {
      const {discoverOpenRouter} = await import('../discovery.mjs');
      const {observations} = await import('./history.mjs');
      const history = await observations(historyPath(workspace), {strict:true});
      const check = options.check === 'coverage' ? 'search_coverage' : 'unrecovered_job';
      const reviewed = new Set(history.filter(row => row.platform === 'openrouter' &&
        row.kind === 'answer_review' && row.taskKind === 'terminal' && row.probe?.check === check &&
        (cutoff === undefined || utcTimestamp(row.time) >= cutoff) &&
        (options['fixture-seed'] === undefined || row.probe.fixtureSeed === options['fixture-seed']) &&
        ['accepted','incorrect'].includes(row.verdict)).map(row => row.model));
      const inventory = await discoverOpenRouter(undefined, AbortSignal.timeout(20000));
      // Rotate past inconclusive attempts so one failing endpoint cannot monopolize calibration.
      const lastAttempt = new Map();
      for (const [index,row] of history.entries()) {
        if (!row.kind && row.platform === 'openrouter' && row.taskKind === 'terminal') lastAttempt.set(row.model,index);
      }
      const discoveryOnly = new Set(inventory.models.filter(row => !row.route).map(row => row.model));
      const candidates = [...discoveryOnly].filter(model => !reviewed.has(model));
      candidates.sort((a,b) => (lastAttempt.get(a) ?? -1) - (lastAttempt.get(b) ?? -1));
      target = candidates[0];
      if (!target || options.preview) {
        if (!target && inventory.lookupErrors.length) fail('OpenRouter discovery was incomplete: '+JSON.stringify(inventory.lookupErrors));
        console.log(JSON.stringify({status:target?'preview':'no_unreviewed_model',check,
          fixtureSeed:options['fixture-seed'],since:options.since,discoveryOnlyModels:discoveryOnly.size,unreviewedModels:candidates.length,
          ...(target ? {model:target,lookupErrors:inventory.lookupErrors,
            probeInvocation:{command:process.execPath,args:[path.join(packageRoot,'bin','free-sidekick.mjs'),
              'probe',target,'--check',options.check,...(options['fixture-seed'] === undefined ? [] : ['--fixture-seed',options['fixture-seed']]),
              '--workspace',workspace]}} : {})}));
        break;
      }
    }
    process.argv = [process.argv[0], path.join(packageRoot, 'server.mjs'),
      ...(target?.endsWith(':free') ? ['--probe-openrouter', target] : ['--probe', ...(target ? [target] : [])]),
      ...(options.check ? ['--'+options.check+'-check'] : []),
      ...(options['fixture-seed'] !== undefined ? [options['fixture-seed']] : [])];
    await import(pathToFileURL(path.join(packageRoot, 'server.mjs')).href);
    break;
  }
  case 'install':
    validateSetupFlags(options);
    if (options._.length) fail('install accepts options only. Use --workspace DIR for the project path.');
    await install(options);
    break;
  case 'reset': {
    // Clear a route's recorded cooldown, e.g. after granting a provider consent or adding credit.
    if (!options._.length) fail('Usage: free-sidekick reset <route> [<route> ...]');
    await prepareEnvironment(options);
    const {resetCooldown} = await import(pathToFileURL(path.join(packageRoot, 'worker.mjs')).href);
    for (const id of options._) console.log(JSON.stringify(await resetCooldown(id)));
    break;
  }
  case 'models': {
    const text = modelsMarkdown();
    if (options.write) { atomicWrite(path.join(packageRoot, 'skills', 'free-sidekick', 'MODELS.md'), text); console.log('wrote skills/free-sidekick/MODELS.md'); }
    else process.stdout.write(text);
    break;
  }
  case 'account': {
    const [action, provider] = options._;
    if (provider==='groq' && action==='status') {
      const {observations,annotateQuotaFreshness}=await import('./history.mjs');
      const latest=new Map();
      for(const {platform,model,rateLimits} of await observations(historyPath(workspaceFrom(options)))) {
        if(platform!=='groq' || !model || !rateLimits?.observedAt) continue;
        if(!latest.has(model) || rateLimits.observedAt>=latest.get(model).observedAt) latest.set(model,rateLimits);
      }
      const now=Date.now();
      const models=Array.from(latest,([model,limits])=>annotateQuotaFreshness({model,...limits},now));
      console.log(JSON.stringify({provider,state:models.length?'last_observed':'quota_unknown',models},null,2));
      break;
    }
    if (provider === 'grok' && action === 'status') {
      const {grokAccountStatus}=await import('./grok-account.mjs');
      const status=grokAccountStatus();
      console.log(JSON.stringify(status,null,2));
      if (!status.freePlanVerified) process.exitCode=1;
      break;
    }
    if (provider === 'openrouter' && action === 'status') {
      loadEnvFile();
      loadSavedKeys(['openrouter']);
      const {openRouterStatus}=await import('./openrouter-auth.mjs');
      const status=await openRouterStatus(process.env.SIDEKICK_OPENROUTER_FREE_KEY);
      console.log(JSON.stringify(status,null,2));
      if (status.state!=='available') process.exitCode=1;
      break;
    }
    if (provider === 'codex') {
      const {loginCodexWorker,codexWorkerStatus,probeCodexWorker}=await import('./codex-account.mjs');
      if(action==='login') process.exitCode=loginCodexWorker();
      else if(action==='status') {
        const status=await codexWorkerStatus();
        console.log(JSON.stringify(status,null,2));
        if(status.state!=='free_account_ready') process.exitCode=1;
      } else if(action==='probe') {
        const result=await probeCodexWorker();
        console.log(JSON.stringify(result,null,2));
        if(!result.verified) process.exitCode=1;
      } else fail('Usage: free-sidekick account login|status|probe codex');
      break;
    }
    if (provider !== 'antigravity' || !['status','probe','enable','disable'].includes(action)) fail('Usage: free-sidekick account status|probe|enable|disable antigravity');
    const {accountEnvironment} = await import('./account-env.mjs');
    const {antigravityBinary, runAccountWorker} = await import('./antigravity-worker.mjs');
    const workspace = workspaceFrom(options);
    if (action === 'disable') {
      atomicWrite(antigravityPreference(workspace), '0\n');
      console.log('Disabled Antigravity for '+workspace+'. Restart the host to apply.');
      break;
    }
    const binary = antigravityBinary();
    if (!binary) { console.log(JSON.stringify({provider,state:'not_installed'})); process.exitCode=1; break; }
    const env = accountEnvironment();
    if (action === 'probe' || action === 'enable') {
      if (options['personal-free'] !== true) fail('Confirm the signed-in account is personal Free with --personal-free.');
      const marker = randomUUID();
      if (action === 'enable' && options.model) fail('Enable verifies the antigravity-flash model. Use probe for other models.');
      const model = options.model || 'gemini-3.8-flash-low';
      const run = await runAccountWorker({model,task:'Read mission.txt. Return the reference code exactly and cite mission.txt:2.',
        items:new Map([['mission.txt','Synthetic mission\nReference code: '+marker+'\n']])});
      const {verifiedMissionAnswer} = await import('../worker.mjs');
      const verified = verifiedMissionAnswer(run.answer,marker);
      console.log(JSON.stringify({provider,requestedModel:model,verified,tools:run.tools,inputTokens:run.inputTokens,outputTokens:run.outputTokens},null,2));
      if (!verified) process.exitCode=1;
      else if (action === 'enable') {
        atomicWrite(antigravityPreference(workspace), '1\n');
        console.log('Enabled antigravity-flash for '+workspace+'. Restart the host to apply.');
      }
      break;
    }
    const run = spawnSync(binary, ['models'], {cwd:os.tmpdir(),env,windowsHide:true,
      encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:20000,maxBuffer:512*1024});
    let state;
    if (run.error?.code === 'ENOENT') state = 'not_installed';
    else if (run.error?.code === 'ETIMEDOUT') state = 'timed_out';
    else if (run.status === 0 && run.stdout?.trim()) state = 'model_list_available';
    else if (/please sign in|authentication required|not logged in/i.test((run.stderr || '')+(run.stdout || ''))) state = 'login_required';
    else state = 'unavailable';
    console.log(JSON.stringify({provider:'antigravity',state,freePlanVerified:false},null,2));
    if (state !== 'model_list_available') process.exitCode = 1;
    break;
  }
  case 'local': {
    const {listLocalModels, inspectLocalRuntimeModel, connectLocalRuntime, localBase} = await import('../local-runtimes.mjs');
    const [action, model] = options._;
    const id = options.runtime === undefined ? 'ollama' : options.runtime;
    if (!isLocalRuntime(id)) fail('Use --runtime ollama, lmstudio or llamacpp');
    const runtime = localRuntimes[id];
    loadEnvFile(); loadSettings();
    try {
    if (action === 'off') {
      saveSetting(runtime.modelEnv, '');
      console.log('Cleared the saved ' + runtime.label + ' model. Restart the MCP session. Environment overrides still apply.');
    } else if (action === 'use' && model) {
      // Ollama is checked by its model metadata; the others must answer a real tool call.
      await connectLocalRuntime(id, model);
      saveSetting(runtime.modelEnv, model);
      if (runtime.urlEnv && process.env[runtime.urlEnv]) saveSetting(runtime.urlEnv, process.env[runtime.urlEnv]);
      console.log('Selected ' + runtime.label + ' model ' + model + '. Restart the MCP session or run: ' + setupLauncher() + ' probe ' + id);
    } else if (action === 'list' || !action) {
      localBase(id);
      const names = await listLocalModels(id, AbortSignal.timeout(5000));
      if (!names.length) console.error(emptyLocalInventory(runtime));
      const listedNames = new Set(names);
      for (const name of names) {
        try {
          const capabilities = await inspectLocalRuntimeModel(id, name, undefined, listedNames);
          console.log(name + '  ' + capabilities.join(', ') + (id === 'ollama' ? '' : ' (tool use is verified by local use)'));
        } catch (error) { console.log(name + '  unavailable: ' + error.message); }
      }
    } else throw Error('Use local list, local use <model>, or local off, with optional --runtime ollama|lmstudio|llamacpp');
    } catch (error) { fail(error.message); }
    break;
  }
  case 'doctor': await doctor(options); break;
  case 'keys':
    if (options._[0] === 'set-account') {
      const provider = providerById[options._[1]?.toLowerCase()];
      const account = checkAccount(provider, options.account);
      saveSetting(provider.accountEnv, account);
      console.log(`Saved ${provider.label} account ID.`);
      break;
    }
    if (options._.join(' ') === 'login openrouter') {
      await loginOpenRouter(options);
      break;
    }
    if (options._[0] !== 'set' || !options._[1]) fail(`Usage: free-sidekick keys set ${Object.keys(providers).join('|')}`);
    await setKey(options._[1].toLowerCase(), options);
    break;
  default: fail(`Unknown command "${command}". Try: free-sidekick help`);
}

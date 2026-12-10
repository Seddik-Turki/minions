#!/usr/bin/env node
// free-sidekick: zero-cost subagents for Claude Code and Codex.
// One Node entry point replaces the PowerShell launcher, so a host only needs `node` on PATH.
//
//   free-sidekick serve   [--workspace DIR]            MCP server on stdio (what hosts launch)
//   free-sidekick install [--workspace DIR] [--scope project|user] [--host claude,codex] [--fallback FreeOnly|AllowNative]
//   free-sidekick keys set <provider> [--account ID]  Save a key, or use keys login openrouter for browser consent
//   free-sidekick account status|probe|enable|disable antigravity  Manage a workspace worker (--personal-free for probe/enable)
//   free-sidekick local [list|use <model>|off] [--runtime ollama|lmstudio|llamacpp]  Select a local tool-capable worker
//   free-sidekick captures list [--workspace DIR] [--limit N] [--before ID]  Read-only list of saved command captures
//   free-sidekick captures raw <id> <stdout|stderr> [--workspace DIR]  Exact bytes of one saved stream
//   free-sidekick doctor  [--workspace DIR]            Check keys, providers and host registrations
//   free-sidekick discover openrouter                  List current free tool-capable endpoints
//   free-sidekick probe   [ROUTE] [--workspace DIR]    Live tool-use check against one free route
import {appendObservation, historyPath, observations} from './history.mjs';
import {existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, chmodSync, statSync, realpathSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseEnv} from 'node:util';
import {localRuntimes, localRuntimeIds, localEnvNames, isLocalRuntime} from '../local-runtimes.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binPath = fileURLToPath(import.meta.url);
function setupLauncher() {
  let script = path.relative(process.cwd(), binPath).split(path.sep).join('/');
  if (script.startsWith('-')) script = './' + script;
  return 'node ' + shellArgument(script);
}

function shellArgument(script) {
  if (/^[a-z0-9_./:-]+$/i.test(script)) return script;
  // Windows instructions target PowerShell. POSIX shells require closing the single-quoted argument to insert an apostrophe.
  const literal = isWindows ? script.replace(/['\u2018\u2019\u201a\u201b]/g, ch => "'" + ch) : script.replaceAll("'", "'\\''");
  return "'" + literal + "'";
}
const providerCatalog = JSON.parse(readFileSync(path.join(packageRoot, 'providers.json'), 'utf8'));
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
function loadEnvFile() {
  const file = process.env.SIDEKICK_ENV_FILE || path.join(packageRoot, '.env');
  if (!existsSync(file)) return;
  let values;
  try { values = parseEnv(readFileSync(file, 'utf8')); }
  catch { console.error(`free-sidekick: could not parse ${file}`); return; }
  if (values.SIDEKICK_CODEX_FREE_MODEL && !process.env.SIDEKICK_CODEX_FREE_MODEL) process.env.SIDEKICK_CODEX_FREE_MODEL=values.SIDEKICK_CODEX_FREE_MODEL.trim();
  if (['0','1'].includes(values.SIDEKICK_OPENROUTER_DISCOVERY) && !process.env.SIDEKICK_OPENROUTER_DISCOVERY) process.env.SIDEKICK_OPENROUTER_DISCOVERY=values.SIDEKICK_OPENROUTER_DISCOVERY;
  if (values.SIDEKICK_ANTIGRAVITY_FREE==='1' && !process.env.SIDEKICK_ANTIGRAVITY_FREE) process.env.SIDEKICK_ANTIGRAVITY_FREE='1';
  for (const name of localEnvNames) if (values[name] && !process.env[name]) process.env[name] = values[name].trim();
  for (const p of providerCatalog) {
    if (p.access==='legacy_free_key' && values[p.optInEnv]==='1' && !process.env[p.optInEnv]) process.env[p.optInEnv]='1';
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
const windowsPowerShell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function parseArgs(argv) {
  const options = {_: []};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { options._.push(arg); continue; }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    options[name] = inline ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
  }
  return options;
}
function fail(message) { console.error('free-sidekick: ' + message); process.exit(1); }
function atomicWrite(file, text, mode) {
  mkdirSync(path.dirname(file), {recursive: true});
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, text, mode ? {mode} : undefined);
  renameSync(temp, file);
}
function antigravityPreference(workspace) {
  const identity = isWindows ? workspace.toLowerCase() : workspace;
  const key = createHash('sha256').update(identity).digest('hex');
  return path.join(os.homedir(), '.free-sidekick', 'workspaces', key, 'antigravity');
}
function workspaceFrom(options, missingMessage) {
  const dir = options.workspace || process.env.SIDEKICK_ROOT || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  if (!existsSync(dir)) fail(missingMessage ?? `Workspace not found: ${dir}`);
  return path.resolve(dir);
}

// ---------- Keys ----------
const windowsKeyDir = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'FreeSidekick', 'keys');
const posixKeyFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'free-sidekick', 'keys.json');

// Windows PowerShell 5.1 needs its own modules for DPAPI when launched by PowerShell 7.
function windowsKeyEnvironment(extra) {
  const env={...process.env,...extra};
  for(const name of Object.keys(env)) if(name.toLowerCase()==='psmodulepath') delete env[name];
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
      env: windowsKeyEnvironment({SIDEKICK_KEY_FILES: files.map(([id, file]) => `${id}>${file}`).join('|')}), encoding: 'utf8', timeout: 20000, windowsHide: true});
    if (result.status !== 0) { console.error('free-sidekick: could not decrypt saved keys for this Windows user.'); return; }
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
      const saved = readPosixKeys(posixKeyFile());
      for (const id of missing) if (saved[id]) process.env[keyVariable(id)] = saved[id];
    } catch { console.error('free-sidekick: saved key store is unreadable.'); }
  }
}

function readPosixKeys(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  const keys = JSON.parse(text);
  if (!keys || typeof keys !== 'object' || Array.isArray(keys) ||
      Object.values(keys).some(value => typeof value !== 'string'))
    throw Error('Invalid saved key store');
  return keys;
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
    process.stdin.on('data', function onData(ch) {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', onData);
        process.stdout.write('\n'); resolve(value.trim());
      } else if (ch === '\u0003') { process.stdout.write('\n'); process.exit(130); }
      else if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
      else value += ch;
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
    if(provider.access==='legacy_free_key') {
      console.log(provider.freeTier+' Set '+provider.optInEnv+'=1 only after verifying your account.');
    } else {
      if(provider.access==='free_trial_key') console.log(provider.freeTier);
      console.log(`Create a ${provider.access==='free_trial_key'?'trial':'free'} key at ${provider.signup}`);
    }
  }
  if (isWindows) {
    const file = path.join(windowsKeyDir(), providers[id] + '.dpapi');
    mkdirSync(path.dirname(file), {recursive: true});
    // Read-Host -AsSecureString keeps the key out of this process and of shell history.
    const readSecret = issuedKey ? 'ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force' : `Read-Host 'Enter your ${providers[id]} free-tier key (free account, billing disabled)' -AsSecureString`;
    const script = `$ErrorActionPreference='Stop'; $s=${readSecret};
      if(!$s.Length){ throw 'No key entered' }; $t=$env:SIDEKICK_KEY_FILE+'.tmp'; $s | ConvertFrom-SecureString | Set-Content -LiteralPath $t -NoNewline;
      Move-Item -LiteralPath $t -Destination $env:SIDEKICK_KEY_FILE -Force`;
    const result = spawnSync(windowsPowerShell, ['-NoLogo', '-NoProfile', '-Command', script], {stdio: issuedKey ? ['pipe','ignore','ignore'] : 'inherit', input: issuedKey, env: windowsKeyEnvironment({SIDEKICK_KEY_FILE: file})});
    if (result.status !== 0) fail('Key was not saved.');
    console.log(`Saved ${providers[id]} key, encrypted for this Windows user.`);
  } else {
    const value = issuedKey ?? await readHidden(`Enter your ${providers[id]} free-tier key: `);
    if (!value) fail('No key entered.');
    const file = posixKeyFile();
    let saved;
    try { saved = readPosixKeys(file); }
    catch { fail('The saved key store is unreadable. Restore it before saving another key.'); }
    saved[id] = value;
    atomicWrite(file, JSON.stringify(saved), 0o600);
    chmodSync(file, 0o600);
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
free-sidekick gives you access to free workers through its \`delegate\` tool. If a known error string or name narrows a large log to a few lines, search for it yourself first. Delegate read-only investigation that would otherwise bring a lot of raw text into your context (long logs, raw terminal output, large source files, screenshots, public docs) instead of starting a native subagent, and whenever the user asks you to. Verify the evidence it cites. For parallel work, start each with \`background: true\` (or \`spawn\` where listed) and collect results with \`wait_many\`. Answer small files already in context yourself. Follow the free-sidekick skill. Use native fallback only when the user's cost preference allows it.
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

function installSkill(dir) {
  const target = path.join(dir, 'free-sidekick', 'SKILL.md');
  if (existsSync(target) && !/^---\s*\r?\nname:[ \t]*free-sidekick[ \t]*\r?\n/.test(readFileSync(target, 'utf8'))) {
    console.warn(`Skipped ${target}: it contains a different skill.`);
    return null;
  }
  const folder=path.dirname(target);
  const manifest=path.join(folder,'.minions-installed.json');
  let hashes={};
  if(existsSync(manifest)) {
    try { hashes=JSON.parse(readFileSync(manifest,'utf8')); } catch {}
    if(!hashes || typeof hashes!=='object' || Array.isArray(hashes)) hashes={};
  }
  const digest=text=>createHash('sha256').update(text.replace(/\r\n/g,'\n')).digest('hex');
  for(const file of ['SKILL.md','MODELS.md','REFERENCE.md','WORKER-RECOVERY.md','validate-batch.mjs']) {
    const destination=path.join(folder,file);
    const next=readFileSync(path.join(packageRoot,'skills','free-sidekick',file),'utf8');
    const nextHash=digest(next);
    const current=existsSync(destination)?digest(readFileSync(destination,'utf8')):null;
    if(current && current!==nextHash && current!==hashes[file]) {
      console.warn('Preserved locally changed or untracked skill file: '+destination);
      continue;
    }
    if(current!==nextHash) atomicWrite(destination,next);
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

function validateCommandOptions(args, allowed) {
  const seen = new Set();
  for (const arg of args.filter(arg => arg.startsWith('--'))) {
    const name = arg.slice(2).split('=', 1)[0];
    if (!allowed.includes(name)) fail('Unknown option --' + name + '. Supported options: ' + allowed.map(key => '--' + key).join(', '));
    if (seen.has(name)) fail('Supply --' + name + ' only once so the target is unambiguous.');
    seen.add(name);
  }
}

function installOptions(options) {
  const scope = options.scope ?? 'project';
  if (!['project', 'user'].includes(scope)) fail('--scope must be project or user');
  const hosts = String(options.host ?? 'claude,codex').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
  if (!hosts.length || hosts.some(host=>!['claude','codex'].includes(host))) fail('--host must be claude, codex, or claude,codex');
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
      console.log('For all projects, run these commands inside Claude Code:');
      console.log('  /plugin marketplace add seddik-degla-ai/minions');
      console.log('  /plugin install free-sidekick@free-sidekick');
      console.log('If GitHub authentication is unavailable, open Claude Code in a clean Minions checkout and use /plugin marketplace add . for the first command.');
    }
  }
  for (const file of written.filter(Boolean)) console.log('wrote ' + file);
  if(written.length) {
    const target = scope === 'project' ? ' --workspace ' + shellArgument(workspaceFrom(options)) : '';
    console.log('\nRestart Claude Code / Codex. To check providers from this directory, run:');
    console.log('  ' + setupLauncher() + ' doctor' + target);
  }
  return hosts.filter(host=>scope==='project' || host==='codex');
}

// ---------- Model reference for the skill ----------
// Generated from routes.json + providers.json so the parent's guide never drifts from the router.
function modelsMarkdown() {
  const routes = JSON.parse(readFileSync(path.join(packageRoot, 'routes.json'), 'utf8'));
  const access = p => p.cli ? 'local CLI (no API key)' : p.anonymous ? `no key (opt in: ${p.optInEnv}=1)` : `${p.access==='free_trial_key'?'trial key':p.access==='legacy_free_key'?'legacy key (opt in: '+p.optInEnv+'=1)':'free key'} \`${p.keyEnv}\`${p.accountEnv ? ` + \`${p.accountEnv}\`` : ''}`;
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
  if (process.env.SIDEKICK_OPENCODE_CLI === '0') return 'disabled';
  const {findOpenCode} = await import('../cli-worker.mjs');
  return findOpenCode() ? 'found' : 'missing';
}

// ---------- Diagnostics ----------
async function doctor(options) {
  const workspace = await prepareEnvironment(options);
  const major = Number(process.versions.node.split('.')[0]);
  const line = (ok, text) => console.log(`${ok === null ? ' - ' : ok ? ' ok' : ' !!'} ${text}`);
  console.log(`free-sidekick doctor · workspace ${workspace}\n`);
  line(major >= 22, `Node.js ${process.versions.node}${major >= 22 ? '' : ' (22 or newer required)'}`);
  const launcher = setupLauncher();
  for (const p of keyed) {
    if(p.access==='legacy_free_key' && process.env[p.optInEnv]!=='1') {
      line(null, p.label+': '+p.freeTier);
      continue;
    }
    const hasKey = Boolean(process.env[p.keyEnv]);
    const needsAccount = p.accountEnv && !process.env[p.accountEnv];
    const ready = hasKey && !needsAccount;
    let setup = 'key found';
    if (!ready) {
      if (hasKey) setup = `key found, account ID missing; ${launcher} keys set-account ${p.id} --account <id>`;
      else {
        const state = p.accountEnv && !needsAccount ? 'account ID found, key missing' : 'optional';
        const command = p.keySetupCommand?.replace(/^free-sidekick /, () => launcher + ' ') ?? `${launcher} keys set ${p.id}${needsAccount ? ' --account <id>' : ''}`;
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
  const openCode = await openCodeState();
  const {capabilityReport, localSetupErrors} = await import(pathToFileURL(path.join(packageRoot, 'worker.mjs')).href);
  const report = await capabilityReport({view: 'summary'});
  if (openCode === 'disabled') line(null, 'OpenCode CLI worker off (SIDEKICK_OPENCODE_CLI=0); remove that setting to use its keyless free models');
  else if (openCode === 'missing') {
    const scope = options.workspace ? ' --workspace ' + shellArgument(workspace) : '';
    line(null, 'OpenCode CLI not found. After installing it, run ' + launcher + ' connect opencode' + scope);
    if (!process.env.SIDEKICK_OPENROUTER_FREE_KEY)
      line(null, 'For setup with OpenRouter browser sign-in, run ' + launcher + ' connect openrouter' + scope);
  }
  else {
    const openCodeRoutes = report.providers.find(p => p.provider === 'opencode')?.models ?? [];
    if (!openCodeRoutes.length) {
      const catalog = await capabilityReport({view: 'full'});
      const reason = catalog.find(route => route.platform === 'opencode' && route.unavailableReason)?.unavailableReason;
      line(false, 'OpenCode CLI found, but Minions will not use it: ' + (reason || 'no enabled OpenCode routes'));
    } else if (!openCodeRoutes.some(m => m.status === 'ready_to_try'))
      line(false, 'OpenCode CLI found, but no OpenCode route is ready to try (see the routes below)');
    else line(true, 'OpenCode CLI found: keyless free models (run connect opencode to verify)');
  }
  for (const [id, reason] of Object.entries(localSetupErrors)) line(false, `Local ${localRuntimes[id].label} worker: ${reason}`);
  line(report.readyRoutes > 0, `${report.enabledRoutes} free model route(s) enabled, ${report.readyRoutes} ready to try across ${report.configuredProviders} configured provider(s)`);
  for (const {provider, models} of report.providers) for (const m of models) {
    // A blocked route says why and how to lift it; it has no retry time.
    const blocked = m.blockedUntilReset ? `  (OpenCode reported a positive cost at ${m.blockedUntilReset.since}; run ${m.remediation})` : '';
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
  const registration = (file, read, project) => {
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
      return {state:'stale',script:launcher};
    }
    const target = entry.args[3];
    if (project && entry.args.length === 4 && entry.args[2] === '--workspace' &&
        typeof target === 'string' && path.isAbsolute(target) && path.relative(project, target)) {
      try {
        if (!path.relative(realpathSync.native(project), realpathSync.native(target))) return {state:'verified',script};
      } catch { /* A missing copied workspace also needs repair. */ }
      return {state:'wrongWorkspace', target};
    }
    return {state:'verified',script};
  };
  const showRegistration = (what, status, reinstall) => {
    if (status.state === 'verified') line(true, `${what}: launcher found`);
    else if (status.state === 'unknown') line(null, `${what} ${status.note}`);
    else if (status.state === 'stale' || status.state === 'wrongWorkspace') {
      if (status.state === 'wrongWorkspace') line(false, `${what} launches Minions in a different workspace: ${status.target}`);
      else line(false, `${what} points to a Minions launcher that is missing or not a file: ${status.script}`);
      console.log(`     From this directory, run: ${reinstall}`);
      console.log('     (Leave out --fallback to keep the saved fallback choice.)');
    }
  };
  const projectArg = ' --workspace ' + shellArgument(workspace);
  const claude = registration(path.join(workspace, '.mcp.json'), text => JSON.parse(text).mcpServers?.['free-sidekick'] ?? null, workspace);
  if (claude.state === 'absent') line(null, 'Claude Code project registration (.mcp.json), or use the plugin');
  else showRegistration('Claude Code project registration (.mcp.json)', claude, launcher + ' install --host claude' + projectArg);
  const codexUserFile = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
  const codexProject = registration(path.join(workspace, '.codex', 'config.toml'), codexRegistration, workspace);
  const codexUser = registration(codexUserFile, codexRegistration);
  // Each Codex scope is reported on its own, so a healthy one never hides a stale one.
  showRegistration('Codex project registration (.codex/config.toml)', codexProject, launcher + ' install --host codex' + projectArg);
  showRegistration(`Codex user registration (${codexUserFile})`, codexUser, launcher + ' install --scope user --host codex');
  if (codexProject.state === 'absent' && codexUser.state === 'absent')
    line(null, 'Codex registration (project .codex/config.toml or ~/.codex/config.toml)');
  console.log('\nRun `free-sidekick probe <route>` for a live tool-use check (uses provider quota).');
}

// ---------- Entry ----------
const helpText = `free-sidekick: zero-cost subagents for Claude Code and Codex.

First run:
  free-sidekick connect --workspace DIR              Auto-detect a worker, including keyless OpenCode
  free-sidekick connect opencode --workspace DIR     Verify only the installed OpenCode CLI's free routes
  free-sidekick connect openrouter --workspace DIR   OpenRouter free models after browser consent
  free-sidekick connect local --workspace DIR        Local Ollama, LM Studio or llama.cpp with a tool-capable model (--runtime to choose)

Commands:
  demo --trace-study [--json]                  Compare tokens and elapsed time across saved trace runs
  demo --build-log-pilot [--json]              Replay the recorded build-log comparison offline
  serve   [--workspace DIR]                    MCP server on stdio (what hosts launch)
  install [--workspace DIR] [--scope project|user] [--host claude,codex] [--fallback FreeOnly|AllowNative]
  connect [local|openrouter|opencode] [--workspace DIR]  Verify a worker and reuse its setup
  keys set-account <provider> --account ID     Save a missing provider account ID
  keys set <provider> [--account ID]           Save a key, or use keys login openrouter for browser consent
  account status groq [--workspace DIR]        Show last observed rate limits
  account status|probe|enable|disable antigravity  Manage a workspace worker (--personal-free for probe/enable)
  local [list|use <model>|off] [--runtime ollama|lmstudio|llamacpp]  Select a local tool-capable worker (default runtime: ollama)
  hooks claude capture|remind|combined         Print Claude Code settings for this installation
  usage history-path [--workspace DIR]  Print the resolved worker history path
  research search <heading words> [--view full|brief] [--limit 1..20] [--after-line N] [--max-bytes N]  Page through matching benchmark headings
  research locate <sha256>                           Find current section links by exact digest
  research read <heading-line|section-URI> [--expected-sha256 HEX] [--max-bytes N]  Print the matching section as Markdown
  usage compare BASELINE.jsonl MINIONS.jsonl [--worker-history FILE] [--require-prompt-match]
  usage compare PAIRED-SUMMARIES.json [--require-prompt-match]  Compare tokens across two runs, baseline first
  usage [--since session|today|7d|30d|all] [--json]  Local worker and capture usage
  feedback preview|submit|record               Draft a sanitized GitHub issue, then file it only with the user's consent token
  captures list [--workspace DIR] [--limit N] [--before ID]  List saved command captures, newest first (default 20,
                                               max 100); when truncated, pass the last listed ID as --before; read-only
  captures raw <id> <stdout|stderr> [--workspace DIR]  Write one saved stream's exact bytes to stdout; read-only
  doctor  [--workspace DIR]                    Check keys, providers and host registrations
  discover watch-leads --cycles N --interval-seconds N [--include-integrated] [--exclude-deprecated] [--all-prices-zero] [--summary] [--model-key KEY] [--token-budget INPUT,OUTPUT] [--input-modality TYPE] [--provider ID] [--show-model-updates] [--show-api-host]  Watch external leads
  discover leads [--summary] [--model-key KEY] [--token-budget INPUT,OUTPUT] [--input-modality TYPE] [--provider ID] [--show-model-updates] [--show-api-host] [--include-integrated] [--exclude-deprecated] [--all-prices-zero] [--expected-catalog-sha256 HEX] [--since-catalog PREVIOUS.json [--expected-previous-sha256 HEX]] [--save-catalog NEW.json] [CURRENT.json]  Survey external provider leads
  discover openrouter [--model ID] [--by-provider]  List free tool-capable endpoints, optionally for one exact :free model
  capabilities summary [--workspace DIR]   Show enabled routes and saved model evidence by task and probe
  capabilities note <route-id|openrouter-free-model> <capability> supported|unsupported --source URL  Save a sourced routing observation
  feedback evidence <delegation-id> [--workspace DIR]  Preview shareable attempt metadata locally
  providers coverage [--workspace DIR]          Local setup and next steps for catalogued direct providers and OpenCode
  providers refresh                            Update the free-model candidate list
  providers changes                            Show what the last refresh added, removed or changed
  providers note <id> --source URL --checked-at YYYY-MM-DD --claim TEXT  Save a public finding locally
  providers inspect <id> [--offline]           Public dossier for one provider; enables nothing
  probe   [ROUTE] [--workspace DIR]            Live tool-use check against one free route
  probe-watch --cycles N --interval-seconds N --requests-per-cycle N [--jsonl] [--since UTC] [--fixture-seed N] [--model ID] [--check log|coverage|sample|auto]
                                               Periodically check new OpenRouter models`;
const [command = 'serve', ...rest] = process.argv.slice(2);
// A bare --help or -h anywhere prints help before any command runs; --name=--help is a value, not a flag.
const isHelpFlag = arg => arg === '--help' || arg === '-h';
const helpRequested = command === 'help' || isHelpFlag(command) || rest.some(isHelpFlag);
const options = parseArgs(rest);
if (helpRequested) console.log(helpText);
else switch (command) {
  case 'research': {
    const [action,...query]=options._;
    const {locateSections,readSection,searchBenchmark}=await import('./research.mjs');
    try {
      if(action==='locate') {
        if(query.length!==1 || Object.keys(options).some(key=>key!=='_'))
          fail('Usage: free-sidekick research locate <sha256>');
        console.log(JSON.stringify(await locateSections(query[0])));
      } else if(action==='read') {
        if(query.length!==1 || Object.keys(options).some(key=>!['_','expected-sha256','max-bytes'].includes(key)))
          fail('Usage: free-sidekick research read <heading-line|section-URI> [--expected-sha256 HEX] [--max-bytes N]');
        process.stdout.write(await readSection(query[0],options['expected-sha256'],options['max-bytes'],'--max-bytes'));
      } else {
        if(action!=='search' || !query.length || Object.keys(options).some(key=>!['_','after-line','max-bytes','limit','view'].includes(key)))
          fail('Usage: free-sidekick research search <heading words> [--view full|brief] [--limit 1..20] [--after-line N] | research read <heading-line|section-URI>');
        console.log(JSON.stringify(await searchBenchmark(query.join(' '),options['after-line'],options['max-bytes'],'--max-bytes',options.limit,options.view)));
      }
    }
    catch(error) { if(error instanceof RangeError) fail(error.message); throw error; }
    break;
  }
  case 'demo': {
    if (!(rest.includes('--build-log-pilot') || rest.includes('--trace-study')) || !(rest.length === 1 || (rest.length === 2 && rest.includes('--json'))))
      fail('Usage: free-sidekick demo --build-log-pilot | --trace-study [--json]');
    const receiptFile = 'build-log-pilot.json';
    function readPinnedPilotText(file, expectedHash) {
      const text = readFileSync(path.join(packageRoot, file), 'utf8').replace(/\r\n/g, '\n');
      if (createHash('sha256').update(text).digest('hex') !== expectedHash)
        fail(`Bundled pilot file differs from the pinned comparison: ${file}`);
      return text;
    }
    if (rest.includes('--trace-study')) {
      const receiptFile = 'bench/receipts/matched-direct-vs-minions-2026-11-29.json';
      const study = JSON.parse(readPinnedPilotText(receiptFile, 'dec34af003b0654eba29fbe15c6dc895c28b97fd222dea015c671ea4704a92de'));
      const groups = new Map();
      for (const run of study.runs) {
        const key = run.size + '/' + run.repeat;
        if (!groups.has(key)) groups.set(key, new Map());
        groups.get(key).set(run.arm, run);
      }
      const labels = {direct:'Direct inspection', neutral:'Host chooses tools', explicit:'Explicit delegation'};
      const quality = Object.keys(labels).map(arm => {
        const runs = study.runs.filter(run => run.arm === arm);
        return {
          arm, sessions:runs.length,
          strictPasses:runs.filter(run => run.strict.passed).length,
          lenientPasses:runs.filter(run => run.lenient.passed).length
        };
      });
      const combined = run => run.tokens.total + run.worker.inputTokens + run.worker.outputTokens;
      const comparisons = ['direct', 'neutral'].map(baseline => {
        let pairs = 0, fewerTokens = 0, slower = 0, baselineTokens = 0, delegatedTokens = 0;
        const parentResultBytes = {fewer:0, more:0, equal:0, unresolved:0};
        for (const runs of groups.values()) {
          const other = runs.get(baseline), delegated = runs.get('explicit');
          if (!other.strict.passed || !delegated.strict.passed) continue;
          pairs++;
          // Each incomplete sum is a lower bound on the text returned to that parent.
          const byteDelta = delegated.parentToolResultBytes - other.parentToolResultBytes;
          if (byteDelta < 0 && delegated.trafficComplete) parentResultBytes.fewer++;
          else if (byteDelta > 0 && other.trafficComplete) parentResultBytes.more++;
          else if (byteDelta === 0 && other.trafficComplete && delegated.trafficComplete) parentResultBytes.equal++;
          else parentResultBytes.unresolved++;
          const before = combined(other), after = combined(delegated);
          if (after < before) fewerTokens++;
          if (delegated.durationMs > other.durationMs) slower++;
          baselineTokens += before;
          delegatedTokens += after;
        }
        const changeTokens = delegatedTokens - baselineTokens;
        const changePercent = 100 * changeTokens / baselineTokens;
        return {baseline, pairs, fewerTokens, slower, baselineTokens, delegatedTokens, changeTokens, changePercent, parentResultBytes};
      });
      if (rest.includes('--json')) {
        console.log(JSON.stringify({receiptFile, sessions:study.runs.length, quality, comparisons}, null, 2));
      } else {
        console.log(`Claude Code request-trace study, ${study.runs.length} saved sessions. Recorded answer and citation grades across all sessions:`);
        for (const row of quality)
          console.log(`${labels[row.arm]}: ${row.strictPasses}/${row.sessions} strict passes, ${row.lenientPasses}/${row.sessions} lenient passes.`);
        console.log('Token and time comparisons include pairs where both answers passed strict grading.');
        for (const row of comparisons) {
          const label = labels[row.baseline];
          console.log(`${label}: delegation used fewer tokens in ${row.fewerTokens}/${row.pairs} pairs and took longer in ${row.slower}/${row.pairs}. Combined tokens: ${row.delegatedTokens} delegated vs ${row.baselineTokens} baseline (aggregate change ${row.changePercent > 0 ? "+" : ""}${row.changePercent.toFixed(1)}%).`);
        }
        for (const {baseline, parentResultBytes:b} of comparisons)
          console.log(`Compared with ${labels[baseline]}, delegation returned fewer tool-result bytes to the parent in ${b.fewer} pairs, more in ${b.more}, and the same in ${b.equal}. Incomplete traffic left ${b.unresolved} unresolved.`);
        console.log('These bytes measure tool results returned across the session. Peak context size was unmeasured.');
        console.log('Totals include host cache usage and reported worker tokens.');
      }
      break;
    }
    const pilot = JSON.parse(readPinnedPilotText(receiptFile, '102e6c3d9271d5f23a1b99259fa8ad95518e565b5bc6ec0ff71505b2ddd29de7'));
    const log = readPinnedPilotText('demo/asset-build.log', '5444170b746f7f30bdf8cccf749465880fd9518d7c958a9b8995102b801773e8').split('\n');
    const evidence = [8, 7, 10].map(line => ({line, text: log[line-1]}));
    const arms = Object.entries(pilot.arms).map(([arm, run]) => ({
      arm, run:run.run, hostInputTokens: run.hostInputTokens, hostOutputTokens: run.hostOutputTokens,
      hostCacheCreationTokens: run.hostCacheCreationTokens, hostCacheReadTokens: run.hostCacheReadTokens,
      hostTokens: run.hostInputTokens + run.hostOutputTokens,
      freeWorkerTokens: run.workerAttempts.reduce((sum, a) => sum + a.inputTokens + a.outputTokens, 0),
      answer: run.answer
    }));
    const native = arms.find(row => row.arm === 'native');
    const free = arms.find(row => row.arm === 'free');
    const directReadComparison = Object.fromEntries(Object.entries(pilot.directReadComparison).map(([arm, row]) => {
      const totalTokens = row.hostInputTokens + row.hostOutputTokens + row.workerInputTokens + row.workerOutputTokens;
      return [arm, {...row, totalTokens}];
    }));
    const {direct: directRead, free: secondFree} = directReadComparison;
    const additionalTokens = secondFree.totalTokens - directRead.totalTokens;
    const directReadDelta = {additionalTokens, percentIncrease: Math.round(1000 * additionalTokens / directRead.totalTokens) / 10};
    const nativeTotal = native.hostTokens + native.freeWorkerTokens;
    const freeTotal = free.hostTokens + free.freeWorkerTokens;
    const combinedTokensSaved = nativeTotal - freeTotal;
    const combinedPercentReduction = Number((100 * combinedTokensSaved / nativeTotal).toFixed(1));
    const hostTokensSaved = native.hostTokens - free.hostTokens;
    const hostPercentReduction = Math.round(100 * hostTokensSaved / native.hostTokens);
    if (rest.includes('--json')) {
      console.log(JSON.stringify({replay: true, date: pilot.date, receiptFile, fixture: pilot.fixture, host:pilot.host,
        arms, directReadComparison, directReadDelta, evidence, hostTokensSaved, hostPercentReduction, combinedTokensSaved, combinedPercentReduction, billingMeasured: false}));
    } else {
      console.log(`Claude Code build-log pilot · ${pilot.date} · one saved run per approach shown in the native comparison`);
      console.log(`All four sessions recorded the host gateway alias ${pilot.host.gatewayAlias}. The upstream host model was unrecorded.`);
      for (const row of arms) {
        const name = row.arm === 'native' ? 'Native subagent' : 'Minions';
        console.log(`${name}: ${row.hostTokens.toLocaleString('en-US')} host tokens (${row.hostInputTokens.toLocaleString('en-US')} input + ${row.hostOutputTokens.toLocaleString('en-US')} output), ${row.freeWorkerTokens.toLocaleString('en-US')} reported free-worker tokens.`);
      }
      console.log(`${hostTokensSaved.toLocaleString('en-US')} fewer host tokens with Minions (${hostPercentReduction}% rounded).`);
      console.log(`Including reported worker tokens, Minions used ${freeTotal.toLocaleString('en-US')} tokens versus ${nativeTotal.toLocaleString('en-US')} for the native run (${combinedPercentReduction}% fewer).`);

      console.log(`Separate build-log comparison: direct read used ${directRead.totalTokens.toLocaleString('en-US')} tokens; a second Minions run used ${secondFree.totalTokens.toLocaleString('en-US')} including its worker (${directReadDelta.percentIncrease}% more). The second Minions answer omitted the stage exit and misquoted line 10.`);
      console.log('Both approaches used a free gateway. The native run included one child Read and two parent Reads.');
      console.log('Host counts come from each Claude Code final result event. Billing and plan credits were unmeasured.');
      console.log('Check the failed stage, missing file and skipped stage against the saved answers:');
      for (const row of evidence) console.log(`${pilot.fixture}:${row.line}  ${row.text}`);
      console.log(`\nNative subagent answer\n${native.answer}\n\nMinions answer\n${free.answer}`);
    }
    break;
  }
  case 'serve':
    await prepareEnvironment(options);
    process.argv = [process.argv[0], path.join(packageRoot, 'server.mjs')];
    await import(pathToFileURL(path.join(packageRoot, 'server.mjs')).href);
    break;
  case 'usage': {
    if (options._[0] === 'history-path') {
      if (options._.length !== 1 || Object.keys(options).some(key => !['_','workspace'].includes(key)) ||
          (options.workspace !== undefined && (typeof options.workspace !== 'string' || !options.workspace.trim())))
        fail('Usage: free-sidekick usage history-path [--workspace DIR]');
      console.log(path.resolve(historyPath(workspaceFrom(options))));
      break;
    }
    if (options._[0] === 'compare') {
      const files = [];
      let historyPath, requirePromptMatch = false;
      for (let i = 1; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === '--require-prompt-match') requirePromptMatch = true;
        else if (arg === '--worker-history') {
          if (historyPath || !rest[i+1] || rest[i+1].startsWith('--')) fail('Supply one file after --worker-history');
          historyPath = rest[++i];
        } else if (arg.startsWith('--')) fail('Unknown usage compare option: '+arg);
        else files.push(arg);
      }
      if (files.length !== 2 && (files.length !== 1 || historyPath))
        fail('Use usage compare BASELINE.jsonl MINIONS.jsonl [--worker-history FILE] or usage compare PAIRED-SUMMARIES.json');
      try {
        let reports;
        if (files.length === 2) {
          const {summarize} = await import('../scripts/Summarize-Benchmark.mjs');
          reports = [];
          for (const file of files) reports.push(await summarize(file, false, historyPath));
        } else {
          const {decodeText} = await import('../decode-text.mjs');
          reports = JSON.parse(decodeText(readFileSync(files[0])));
        }
        if (!Array.isArray(reports) || reports.length !== 2 ||
            reports.some(report => !Array.isArray(report?.results) || !report.results.length ||
              report.results.some(turn => !turn || (!turn.parentToolTraffic && !turn.codexItemTraffic))))
          throw Error('Expected two transcript summaries in one array, baseline first');
        const {compareCapture} = await import('../bench/compare-capture.mjs');
        const {baseline, capture, baselineMinusCapture, initialUserTextMatch} = compareCapture(reports);
        if (requirePromptMatch && initialUserTextMatch !== true)
          throw Error('Prompt match requires the initial user text digest in both summaries');
        const usage = arm => ({
          completed: arm.completed, reportedInputTokens: arm.reportedInputTokens,
          reportedOutputTokens: arm.reportedOutputTokens, cacheReadTokens: arm.cacheReadTokens,
          toolResultTextBytes: arm.toolResultTextBytes, maxToolResultTextBytes: arm.maxToolResultTextBytes,
          cacheCreationTokens: arm.cacheCreationTokens, combinedReportedTokens: arm.combinedReportedTokens,
          hostCacheInclusiveTokens: arm.hostCacheInclusiveTokens,
          combinedCacheInclusiveTokens: arm.combinedCacheInclusiveTokens, workerTokenBreakdown: arm.workerTokenBreakdown
        });
        const percent = metric => baseline[metric] > 0 && baselineMinusCapture[metric] !== null
          ? 100 * baselineMinusCapture[metric] / baseline[metric] : null;
        console.log(JSON.stringify({host:baseline.host, initialUserTextMatch, baseline:usage(baseline),
          minions:usage(capture), baselineMinusMinionsReportedTokens:baselineMinusCapture.combinedReportedTokens,
          baselineMinusMinionsHostCacheInclusiveTokens:baselineMinusCapture.hostCacheInclusiveTokens,
          baselineMinusMinionsCacheInclusiveTokens:baselineMinusCapture.combinedCacheInclusiveTokens,
          baselineMinusMinionsToolResultTextBytes:baselineMinusCapture.toolResultTextBytes,
          baselineMinusMinionsMaxToolResultTextBytes:baselineMinusCapture.maxToolResultTextBytes,
          baselineMinusMinionsHostCacheInclusivePercent:percent('hostCacheInclusiveTokens'),
          baselineMinusMinionsReportedPercent:percent('combinedReportedTokens'),
          baselineMinusMinionsCacheInclusivePercent:percent('combinedCacheInclusiveTokens')}));
      } catch (error) { fail(error.message); }
      break;
    }
    if (options._.length || Object.keys(options).some(key=>!['_','since','workspace','json'].includes(key)) ||
        options.workspace === true || (options.json !== undefined && options.json !== true)) fail('Invalid usage options');
    const workspace = workspaceFrom(options);
    const {usageSummary,formatUsage} = await import('../usage.mjs');
    try {
      const report = await usageSummary({workspace,memory:historyPath(workspace),since:options.since ?? '7d'});
      console.log(options.json ? JSON.stringify(report) : formatUsage(report));
    } catch (error) { fail(error.message); }
    break;
  }
  case 'capabilities': {
    const [action, model, capability, verdict] = options._;
    if (action === 'summary') {
      if (options._.length !== 1 || Object.keys(options).some(key => !['_','workspace'].includes(key)) ||
          (options.workspace !== undefined && (typeof options.workspace !== 'string' || !options.workspace.trim())))
        fail('Usage: free-sidekick capabilities summary [--workspace DIR]');
      loadWorkspaceEnvironment(options);
      loadSavedKeys();
      const {capabilityReport} = await import('../worker.mjs');
      console.log(JSON.stringify(await capabilityReport({view:'summary'}), null, 2));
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
    if (sub === 'raw') {
      // Exact saved bytes on stdout, nothing added; every error goes to stderr and names only relative identifiers.
      const unknown = Object.keys(options).filter(key => !['_', 'workspace'].includes(key));
      if (options._.length !== 3 || unknown.length || options.workspace === true) fail('Usage: free-sidekick captures raw <id> <stdout|stderr> [--workspace DIR]');
      const [, id, stream] = options._;
      const {readCaptureStream, CaptureError} = await import('./capture-output.mjs');
      const workspace = workspaceFrom({workspace: options.workspace || process.env.MINIONS_CAPTURE_ROOT}, 'Capture workspace not found');
      let bytes;
      try { bytes = await readCaptureStream(workspace, id, stream); }
      catch (error) {
        fail(`captures raw: ${error instanceof CaptureError ? error.message : `could not read the capture${error?.code ? ` (${error.code})` : ''}`}`);
      }
      process.stdout.write(bytes);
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
      Object.keys(options).some(k=>!['_','workspace'].includes(k))) fail('Usage: free-sidekick feedback evidence <delegation-id> [--workspace DIR]');
    const {observations}=await import('./history.mjs');
    const history=await observations(historyPath(workspaceFrom(options)),{strict:true});
    const routes=JSON.parse(readFileSync(path.join(packageRoot,'routes.json'),'utf8'));
    const reasons=new Set(['transient_network','timeout','rate_limited','model_unavailable','worker_error','paid_usage_reported','context_too_large','consent_required']);
    const attempts=history.filter(e=>!e.kind && e.delegationId===id).map(e=>{
      const route=routes.find(r=>r.profile===e.route && r.model===e.model);
      return {route:route?.id ?? 'uncatalogued',outcome:e.error?'failed':'completed',
        ...(e.error?{reason:reasons.has(e.reason)?e.reason:'unclassified'}:{}),
        ...(Number.isSafeInteger(e.requests) && e.requests>=0?{requests:e.requests}:{})};
    });
    if(!attempts.length) fail('No attempt evidence for that delegation in the selected history.');
    const {version}=JSON.parse(readFileSync(path.join(packageRoot,'package.json'),'utf8'));
    console.log(JSON.stringify({minionsVersion:version,nodeVersion:process.version,platform:process.platform,attempts},null,2));
    break;
  }
  case 'providers': {
    if(options._[0]==='coverage') {
      if(options._.length!==1 || options.workspace===true || Object.keys(options).some(k=>!['_','workspace'].includes(k)))
        fail('Usage: free-sidekick providers coverage [--workspace DIR]');
      loadWorkspaceEnvironment(options);
      loadSavedKeys();
      const routes=JSON.parse(readFileSync(path.join(packageRoot,'routes.json'),'utf8'));
      const openCode=await openCodeState();
      const {providerAccess} = await import('../discovery.mjs');
      const rows=providerCatalog.map(p=>{
        const routeIds=routes.filter(r=>r.platform===p.id && ['cli','direct','direct-or-gateway'].includes(r.transport)).map(r=>r.id);
        let state='configured';
        let setup;
        if(p.cli && openCode!=='found') state='cli_'+openCode;
        else if(p.access==='legacy_free_key' && process.env[p.optInEnv]!=='1') state='legacy_only';
        else if(p.anonymous && process.env[p.optInEnv]!=='1') state='opt_in_required';
        else if(p.keyEnv && !process.env[p.keyEnv]) {
          state='key_missing';
          setup=p.keySetupCommand ?? ('free-sidekick keys set '+p.id+(p.accountEnv && !process.env[p.accountEnv]?' --account <id>':''));
        } else if(p.accountEnv && !process.env[p.accountEnv]) {
          state='account_id_missing';
          setup='free-sidekick keys set-account '+p.id+' --account <id>';
        }
        // Catalog setup commands use fixed tokens, including the account ID placeholder.
        const localInvocation = setup?.startsWith('free-sidekick ')
          ? {command:process.execPath,args:[binPath,...setup.split(' ').slice(1)]}
          : undefined;
        return {provider:p.id,label:p.label,state,routeIds,access:providerAccess(p),termsSource:p.termsSource,terms:p.freeTier,signup:p.signup,setup,localInvocation};
      });
      console.log(JSON.stringify({scope:'Catalogued direct providers and keyless OpenCode on this machine. Configuration alone does not verify current access or remaining quota.',providers:rows},null,2));
      break;
    }
    if(options._[0]==='note') {
      const usage='Usage: free-sidekick providers note <provider-id> --source <public-https-url> --checked-at YYYY-MM-DD --claim "short public finding"';
      const id=String(options._[1]??'').toLowerCase();
      if(options._.length!==2 || Object.keys(options).some(k=>!['_','source','checked-at','claim'].includes(k)) ||
        [options.source,options['checked-at'],options.claim].some(v=>typeof v!=='string')) fail(usage);
      const {saveProviderFinding}=await import('../discovery.mjs');
      try {
        const result=await saveProviderFinding(id,{source:options.source,checkedAt:options['checked-at'],claim:options.claim});
        console.log(JSON.stringify(result,null,2));
      } catch(error) { fail('providers note: '+error.message); }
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
    if(options.offline!==undefined) fail('--offline applies only to providers inspect; providers changes never contacts the catalog.');
    if(!['refresh','changes'].includes(sub)) fail('Usage: free-sidekick providers refresh|changes|inspect <provider-id>');
    if(sub==='changes') {
      // The rows from the last saved refresh, without contacting the catalog.
      const {savedProviderChanges}=await import('../discovery.mjs');
      const saved=await savedProviderChanges();
      if(!saved) fail('No readable saved provider catalog. Run free-sidekick providers refresh first.');
      console.log(JSON.stringify(saved,null,2));
      break;
    }
    const {providerInventory,accessCounts}=await import('../discovery.mjs');
    const {report,file}=await providerInventory({force:true}).catch(error=>fail('providers refresh: '+error.message));
    console.log(JSON.stringify({source:report.source,observedAt:report.observedAt,providers:new Set(report.models.map(m=>m.provider)).size,
      previousObservedAt:report.previousObservedAt,candidates:report.models.length,byAccess:accessCounts(report.models),added:report.added,removed:report.removed,changed:report.changed,file},null,2));
    break;
  }
  case 'connect': {
    installOptions(options);
    const mode=options._[0]??'auto';
    validateCommandOptions(rest, ['runtime','model','workspace','scope','host','fallback']);
    if (!['auto','local','openrouter','opencode'].includes(mode) || options._.length > 1)
      fail('Usage: free-sidekick connect [auto|local|openrouter|opencode] [--model ID] [--workspace DIR]. Use --workspace DIR to select the project directory. Select a local runtime with --runtime.');
    for (const name of ['model','workspace']) {
      if (options[name] !== undefined && (typeof options[name] !== 'string' || !options[name].trim()))
        fail('--' + name + ' requires a value.');
    }
    if(options.runtime!==undefined && (mode!=='local' || !isLocalRuntime(options.runtime))) fail('Usage: free-sidekick connect local --runtime ollama|lmstudio|llamacpp [--model ID] [--workspace DIR]');
    const workspace=workspaceFrom(options);
    const opencode=mode==='opencode';
    loadEnvFile();
    const pinnedLocalModels = new Set(localRuntimeIds.filter(id => process.env[localRuntimes[id].modelEnv]));
    loadSettings();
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
      if(!preflight.ok) fail(preflight.reason+' Nothing was registered.');
      // Catalog order from routes.json; --model narrows to one route ID or OpenCode model ID.
      openCodeRoutes=JSON.parse(readFileSync(path.join(packageRoot,'routes.json'),'utf8'))
        .filter(r=>r.platform==='opencode' && r.transport==='cli' && (!options.model || options.model===r.id || options.model===r.model));
      if(!openCodeRoutes.length) fail(options.model?`No OpenCode route matches ${options.model}.`:'No OpenCode routes are configured.');
    }
    if(mode==='openrouter' && !process.env.SIDEKICK_OPENROUTER_FREE_KEY) {
      process.env.SIDEKICK_OPENROUTER_FREE_KEY=await loginOpenRouter(options);
    }
    const usesLocal=mode==='auto' || mode==='local';
    // The local runtime to verify and its model. Auto mode only looks for an installed Ollama model unless a runtime
    // already has a saved selection; connect local checks the runtimes in order, or just the one named by --runtime.
    let local;
    const localReasons={};
    if(usesLocal) {
      const {listLocalEntries,inspectLocalRuntimeModel,isLocalServerModelId,localBase,probeToolUse}=await import('../local-runtimes.mjs');
      // --model without --runtime is the original Ollama flag: it names an Ollama model and never selects another runtime.
      const order=options.runtime ? [options.runtime] : options.model && mode==='local' ? ['ollama'] : localRuntimeIds;
      for(const id of order) {
        const rt=localRuntimes[id];
        const chosen=options.model && id===(options.runtime ?? 'ollama') ? options.model : process.env[rt.modelEnv];
        if(mode==='auto' && id!=='ollama' && !chosen) continue;
        try {
          const preferSaved = mode === 'local' && id !== 'ollama' && chosen && !options.model && !pinnedLocalModels.has(id);
          if(chosen && !preferSaved) {
            try {
              await inspectLocalRuntimeModel(id,chosen);
              local={id,model:chosen};
              break;
            } catch(error) {
              // An explicitly selected model is pinned. A saved Ollama model can disappear between sessions.
              if(id!=='ollama' || mode!=='local' || options.model || pinnedLocalModels.has(id)) throw error;
              localReasons[id]=chosen+' - '+error.message;
            }
          }
          const listed=await listLocalEntries(id,AbortSignal.timeout(5000));
          if(!listed.length) {
            localReasons[id]=rt.label+' returned an empty model list. Load a chat model that supports tool calls, then rerun the same command.';
            continue;
          }
          if(id==='ollama') {
            const {inspectLocalModel}=await import('../ollama.mjs');
            for(const m of listed.sort((x,y)=>x.size-y.size)) {
              if(m.name===chosen) continue;
              try {
                await inspectLocalModel(m.name);
                local={id,model:m.name};
                break;
              } catch(error) {
                localReasons[id]=m.name+' - '+error.message;
              }
            }
          } else {
            // Each candidate costs one real inference request, so only a few models are tried.
            const names=listed.map(entry=>entry.name).filter(name=>isLocalServerModelId(name) && !/embed/i.test(name));
            // Recheck the saved selection first, sharing the same three-probe budget with replacements.
            const preferred = preferSaved && listed.some(entry => entry.name === chosen) && isLocalServerModelId(chosen) ? [chosen] : [];
            const endpoint = localBase(id);
            const memory = historyPath(workspace);
            const failures = new Map();
            for (const row of await observations(memory)) {
              if (row.kind !== 'local_probe' || row.runtime !== id || row.endpoint !== endpoint || row.check !== 'record_marker') continue;
              if (row.outcome === 'missing_tool_call' || row.outcome === 'probe_error') failures.set(row.model, Date.parse(row.time));
              else if (row.outcome === 'passed') failures.delete(row.model);
            }
            const retryOrder = name => failures.get(name) || 0;
            names.sort((a,b) => retryOrder(a) - retryOrder(b));
            const candidates=[...new Set([...preferred, ...names])];
            const batch=candidates.slice(0,3);
            for(const name of batch) {
              let outcome = 'passed';
              try {
                await probeToolUse(id,name);
                local={id,model:name};
              } catch(error) {
                localReasons[id]=error.message;
                outcome = error.code === 'missing_tool_call' ? 'missing_tool_call' : 'probe_error';
              }
              try {
                await appendObservation(memory,{kind:'local_probe',runtime:id,endpoint,model:name,check:'record_marker',outcome});
              } catch(error) {
                process.stderr.write('free-sidekick: could not save local probe history (' + (error.code ?? error.message) + ')\n');
              }
              if(local) break;
            }
            if(!local && candidates.length>batch.length) {
              const next = candidates[batch.length];
              const hint = failures.has(next) ? 'Previously failed candidate available to retry' : 'Candidate outside this batch';
              localReasons[id]+=' Tried '+batch.length+' of '+candidates.length+' candidates. '+hint+': '+next+'.';
            }
          }
          if(local) break;
          localReasons[id]??=rt.label+' listed models, but none qualified for an automatic chat probe. Load a tool-capable chat model or select a listed chat model with --model.';
        } catch(error) { localReasons[id]=error.message; }
      }
      if(!local && mode==='local') {
        console.error('free-sidekick: No local runtime passed. '+JSON.stringify(localReasons)+' Rerun connect local with --runtime and --model to try a specific loaded model, or start a runtime with a tool-capable model.');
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
          : 'Renew browser authorization with free-sidekick keys login openrouter (from a checkout: node bin/free-sidekick.mjs keys login openrouter).';
        fail('OpenRouter rejected the configured key. '+recovery+' Then repeat the original connect openrouter command.');
      }
      if(quota.utcDayRequests) cap=Math.min(cap,Math.floor(quota.utcDayRequests.remaining/2));
      if(!cap) fail('OpenRouter has fewer than two free requests left today. One tool-use probe needs two.');
      const {discoverOpenRouter}=await import('../discovery.mjs');
      const inventory=await discoverOpenRouter(options.model,AbortSignal.timeout(20000));
      const priority=m=>m.model===env.SIDEKICK_OPENROUTER_LAST_MODEL?2:m.route?1:0;
      routes=inventory.models.sort((a,b)=>priority(b)-priority(a)).map(m=>m.model);
      env.SIDEKICK_WORKER_ROUNDS='2';
      env.SIDEKICK_MAX_RESET_WAIT_MS='1';
      if(inventory.exactLookup?.status==='catalog_lookup_failed')
        fail('OpenRouter catalog lookup failed: '+inventory.lookupErrors[0].error+'. Retry discovery later.');
      if(!routes.length) fail(inventory.lookupErrors.length?'OpenRouter endpoint checks failed. Retry discovery later.':'No matching free tool-capable OpenRouter models were found.');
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
      const openCode=await openCodeState();
      const launcher=setupLauncher();
      const setupArgs=['--workspace', workspace];
      for(const key of ['host','scope','fallback']) {
        if(options[key]!==undefined) setupArgs.push('--'+key, String(options[key]));
      }
      const connectCommand=mode=>[launcher,'connect',mode,...setupArgs.map(shellArgument)].join(' ');
      const keyless=openCode==='disabled' ? 'Keyless OpenCode models are turned off by SIDEKICK_OPENCODE_CLI=0. '
        : openCode==='missing' ? 'For keyless hosted models, install the OpenCode CLI and run '+connectCommand('opencode')+'\n'
        : 'For keyless hosted models, run '+connectCommand('opencode')+'\n';
      fail('No free worker is configured. '+keyless+'To sign in to OpenRouter through your browser, run '+connectCommand('openrouter')+'\nFor an installed local Ollama, LM Studio or llama.cpp model, run '+connectCommand('local')+
        '\nFor a free-tier Groq API key, use '+providerById.groq.signup+' and enter the key privately in a terminal with '+setupLauncher()+' keys set groq.'+
        ' Then repeat your original connect command to verify the worker and preserve your host and workspace options.');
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
    console.log(JSON.stringify({verified:true,worker:receipt.served,workspace,registered:registeredHosts.length>0,registeredHosts,
      ...(previousAttempts.length?{previousAttempts}:{})},null,2));
    break;
  }
  case 'discover': {
    if (rest[0] === 'watch-leads') {
      const {watchProviderLeads} = await import('../provider-leads.mjs');
      try {
        for await (const cycle of watchProviderLeads(rest.slice(1))) console.log(JSON.stringify(cycle));
      } catch (error) { fail(error.message); }
      break;
    }
    if (rest[0] === 'leads') {
      const {surveyProviderLeads} = await import('../provider-leads.mjs');
      const report = await surveyProviderLeads(rest.slice(1)).catch(error => fail(error.message));
      console.log(JSON.stringify(report,null,2));
      break;
    }
    if (options._.length !== 1 || options._[0] !== 'openrouter' ||
        (options['by-provider'] !== undefined && options['by-provider'] !== true) ||
        rest.some(arg => arg.startsWith('--') && !['--model','--by-provider'].includes(arg.split('=', 1)[0])))
      fail('Usage: free-sidekick discover openrouter [--model publisher/model:free] [--by-provider]');
    const {discoverOpenRouter, groupByUpstream} = await import('../discovery.mjs');
    const inventory = await discoverOpenRouter(options.model).catch(error => fail(error.message));
    console.log(JSON.stringify(options['by-provider'] ? groupByUpstream(inventory) : inventory, null, 2));
    if (!inventory.models.length && inventory.lookupErrors.length) process.exitCode = 1;
    break;
  }
  case 'probe-watch': {
    const names = ['cycles', 'interval-seconds', 'requests-per-cycle'];
    const valid = names.every(name => {
      const value = options[name];
      return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) &&
        Number.isSafeInteger(Number(value)) && rest.filter(arg => arg.split('=')[0] === '--'+name).length === 1;
    });
    const cycles = Number(options.cycles), interval = Number(options['interval-seconds']);
    const requests = Number(options['requests-per-cycle']);
    const selection = [];
    const selectors = ['since','fixture-seed','model','check'];
    for (const name of selectors) {
      if (options[name] === undefined) continue;
      if (typeof options[name] !== 'string' || !options[name].trim() ||
          rest.filter(arg => arg.split('=')[0] === '--'+name).length !== 1)
        fail('Supply one value for --'+name);
      selection.push('--'+name, options[name]);
    }
    if (options.check === undefined) selection.push('--check','auto');
    if (options['fixture-seed'] === undefined) selection.push('--fixture-seed','0');
    if (!valid || options._.length || (options.jsonl !== undefined && options.jsonl !== true) ||
        Object.keys(options).some(k => k !== '_' && k !== 'jsonl' && !selectors.includes(k) && !names.includes(k)) ||
        cycles < 1 || interval < 1 || !Number.isSafeInteger(cycles * requests))
      fail('Usage: free-sidekick probe-watch --cycles N --interval-seconds N --requests-per-cycle N [--jsonl] [--since UTC] [--fixture-seed N] [--model ID] [--check log|coverage|sample|auto]');
    for (let cycle = 0; cycle < cycles; cycle++) {
      // Node timers take a signed 32-bit millisecond delay. Keep the remaining time in seconds.
      for (let remaining = cycle === 0 ? 0 : interval; remaining > 0;) {
        const seconds = Math.min(remaining, 2_147_483);
        await new Promise(resolve => setTimeout(resolve, seconds * 1000));
        remaining -= seconds;
      }
      const child = spawnSync(process.execPath, [binPath, 'probe', '--unreviewed-openrouter',
        ...selection, '--max-checks', '1', '--max-requests',
        String(requests), '--summary'], {stdio:['inherit','pipe','inherit'], encoding:'utf8', windowsHide:true});
      if (child.error) fail(child.error.message);
      const batch = child.stdout ? JSON.parse(child.stdout) : null;
      if (batch) {
        if (options.jsonl) console.log(JSON.stringify(batch));
        else process.stdout.write(child.stdout);
      }
      if (child.status === 1 && batch) {
        if (batch.runs.some(run => run.attemptReason === 'request_budget_reached')) {
          console.error('The interrupted check is still pending. Restart probe-watch with a larger --requests-per-cycle budget to retry it.');
        }
        // A completed check can earn an incorrect grade. The review still advances the watch.
        if (batch.lookupErrors.length === 0 && batch.runs.length === 1 &&
            batch.runs[0].status === 'completed' && batch.runs[0].verdict === 'incorrect') continue;
      }
      if (child.status !== 0) {
        process.exitCode = child.status ?? 1;
        break;
      }
    }
    break;
  }
  case 'probe': {
    let target = options._[0];
    const select = options['unreviewed-openrouter'];
    let check = options.check;
    const autoCheck = check === 'auto';
    const seed = options['fixture-seed'];
    const cap = options['max-checks'];
    const requestCap = options['max-requests'];
    for (const flag of ['--max-checks','--max-requests']) {
      if (rest.filter(arg => arg === flag || arg.startsWith(flag+'=')).length > 1) {
        fail('Repeated '+flag+'; supply one batch limit');
      }
    }
    if (Object.keys(options).some(key => !['_','workspace','unreviewed-openrouter','preview','plan','check','fixture-seed','since','max-checks','max-requests','summary','model'].includes(key)) ||
        options._.length > 1 || options._.some(route => !route.trim()) ||
        (select !== undefined && (select !== true || target !== undefined)) ||
        (options.check !== undefined && (!['log','coverage','sample','auto'].includes(check) || (!target && !select) || (autoCheck && !select))) ||
        (seed !== undefined && (!options.check || typeof seed !== 'string' || !/^(0|[1-9][0-9]{0,8})$/.test(seed))) ||
        (options.summary !== undefined && (options.summary !== true || cap === undefined)) ||
        (requestCap !== undefined && (cap === undefined || typeof requestCap !== 'string' ||
          !/^(0|[1-9][0-9]*)$/.test(requestCap) || !Number.isSafeInteger(Number(requestCap)))) ||
        (cap !== undefined && (!select || !check || options.preview || options.plan ||
          typeof cap !== 'string' || !/^[1-9][0-9]*$/.test(cap) || !Number.isSafeInteger(Number(cap)))) ||
        (options.model !== undefined && (!select || (!options.plan && cap === undefined) ||
          rest.filter(arg => arg.split('=')[0] === '--model').length !== 1)) ||
        (options.since !== undefined && !select) ||
        (options.preview !== undefined && (options.preview !== true || !select)) ||
        (options.plan !== undefined && (options.plan !== true || !select || !check)) ||
        (options.workspace !== undefined && (typeof options.workspace !== 'string' || !options.workspace.trim()))) {
      fail('Usage: free-sidekick probe [ROUTE | --unreviewed-openrouter [--preview] [--plan | --max-checks N [--max-requests N] [--summary] with --check] [--since UTC]] [--check log|coverage|sample|auto [--fixture-seed N]] [--workspace DIR]');
    }
    if (select) {
      const {openRouterProbePlan} = await import('./probe-plan.mjs');
      const plan = await openRouterProbePlan(workspaceFrom(options), check, seed, options.since, options.model);
      if (options.plan) {
        console.log(JSON.stringify(plan, null, 2));
        break;
      }
      if (cap !== undefined) {
        const runs = [];
        let requestsUsed = 0;
        const beforeChatRequest = requestCap === undefined ? undefined : () => {
          if (requestsUsed >= Number(requestCap)) {
            throw Object.assign(Error('Probe batch request budget reached'), {reason:'request_budget_reached'});
          }
          requestsUsed++;
        };
        if (plan.models.length && requestCap !== '0') {
          await prepareEnvironment(options, {openCodeOnly:false});
          const {runProbe} = await import('./run-probe.mjs');
          batch: for (const {model,checks} of plan.models) {
            for (const name of checks) {
              try {
                const receipt = await runProbe(model,name,seed,beforeChatRequest);
                runs.push({model,check:name,receipt});
                if (!receipt.verified) process.exitCode=1;
                if (receipt.status !== 'completed') break batch;
              } catch (error) {
                runs.push({model,check:name,error:error.message});
                process.exitCode=1;
                break batch;
              }
              if (runs.length === Number(cap) || requestsUsed === Number(requestCap)) break batch;
            }
          }
        }
        if (plan.lookupErrors.length) process.exitCode=1;
        const reviewedChecks = runs.filter(run => run.receipt?.review?.verdict === 'accepted' ||
          run.receipt?.review?.verdict === 'incorrect').length;
        const outputRuns = options.summary ? runs.map(({model,check,receipt,error}) => {
          if (!receipt) return {model,check,error};
          const {delegationId,status,served,reasonCode,retryAt,retryAtBasis,attempts} = receipt;
          const complete = attempts?.length && attempts.every(a => a.usageComplete === true &&
            Number.isSafeInteger(a.inputTokens) && a.inputTokens >= 0 &&
            Number.isSafeInteger(a.outputTokens) && a.outputTokens >= 0);
          const workerTokens = complete ? attempts.reduce((n,a) => n+a.inputTokens+a.outputTokens,0) : null;
          const httpAttempts = Array.isArray(attempts) && attempts.every(a =>
            Number.isSafeInteger(a.httpAttempts) && a.httpAttempts >= 0)
            ? attempts.reduce((sum,a) => sum + a.httpAttempts,0) : null;
          const attemptReason = status === 'unavailable'
            ? receipt.attemptReason ?? attempts?.findLast(attempt => attempt.reason)?.reason
            : undefined;
          return {model,check,delegationId,status,served,verdict:receipt.review?.verdict ?? null,
            workerTokens,httpAttempts,reasonCode,attemptReason,retryAt,retryAtBasis};
        }) : runs;
        const selection = {check,fixtureSeed:plan.fixtureSeed,since:plan.since ?? null,maxChecks:Number(cap)};
        if (requestCap !== undefined) selection.maxRequests = Number(requestCap);
        console.log(JSON.stringify({selection,...(plan.exactLookup ? {exactLookup:plan.exactLookup} : {}),...(requestCap !== undefined ? {requestsUsed} : {}),pendingChecksAtStart:plan.pendingChecks,reviewedChecks,
          pendingChecksInPlan:plan.pendingChecks-reviewedChecks,runs:outputRuns,lookupErrors:plan.lookupErrors}, null, 2));
        break;
      }
      target = plan.models[0]?.model;
      if (autoCheck) check = plan.models[0]?.checks[0];
      if (!target && plan.lookupErrors.length) fail('OpenRouter discovery was incomplete: ' + JSON.stringify(plan.lookupErrors));
      if (!target || options.preview) {
        console.log(JSON.stringify({status:target ? 'preview' : 'no_unreviewed_model', model:target ?? null,
          ...(autoCheck ? {check:check ?? null} : {}),
          ...(options.since === undefined ? {} : {since:options.since}), lookupErrors:plan.lookupErrors}, null, 2));
        break;
      }
    }
    await prepareEnvironment(options, {openCodeOnly: isOpenCodeCliRoute(target)});
    process.argv = [process.argv[0], path.join(packageRoot, 'server.mjs'),
      ...(target?.endsWith(':free') ? ['--probe-openrouter', target] : ['--probe', ...(target ? [target] : [])]),
      ...(check ? ['--'+check+'-check', ...(seed === undefined ? [] : [seed])] : [])];
    await import(pathToFileURL(path.join(packageRoot, 'server.mjs')).href);
    break;
  }
  case 'install':
    validateCommandOptions(rest, ['workspace','scope','host','fallback']);
    if (options._.length) fail('Use --workspace DIR to select the install directory.');
    if (options.workspace !== undefined && (typeof options.workspace !== 'string' || !options.workspace.trim()))
      fail('--workspace requires a directory.');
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
      const verified = run.answer.includes(marker) && run.answer.includes('mission.txt:2');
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
    validateCommandOptions(rest, ['runtime','workspace']);
    const [action, model] = options._;
    if (options._.length > (action === 'use' ? 2 : 1))
      fail('Unexpected positional argument. Select the local runtime with --runtime ollama|lmstudio|llamacpp.');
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
      console.log('Selected ' + runtime.label + ' model ' + model + '. Restart the MCP session or run: free-sidekick probe ' + id);
    } else if (action === 'list' || !action) {
      localBase(id);
      for (const name of await listLocalModels(id, AbortSignal.timeout(5000))) {
        try {
          const capabilities = await inspectLocalRuntimeModel(id, name);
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

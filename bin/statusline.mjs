// Claude Code status line segment for Minions. Rendering is local and read-only: it reads the
// status line JSON from stdin, the local receipt history and capture usage records, and prints
// one line. It makes no network or model calls and writes nothing.
import {existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, statSync, realpathSync, unlinkSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readSettingsText, readSettings as readSettingsJson, writeSettings} from './claude-settings.mjs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const binPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'free-sidekick.mjs');
// The user's own status line is saved per settings file, so wrapping user and project settings never
// mixes them up. The key goes into the installed command (statusline --wrap KEY). A bare --wrap reads
// the single file written by earlier versions.
export const settingsKey = settingsFile => createHash('sha256')
  .update(path.resolve(existsSync(settingsFile) ? realpathSync(settingsFile) : settingsFile).toLowerCase()).digest('hex').slice(0, 16);
export const previousFile = (home = os.homedir(), key) => path.join(home, '.free-sidekick',
  key ? `statusline-previous-${key}.json` : 'statusline-previous.json');
const wrapKeyOf = command => command.match(/ statusline --wrap(?: ([a-f0-9]{16}))?$/);
const marker = 'free-sidekick.mjs" statusline';

const compact = n => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'
  : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k' : String(n);
const kib = bytes => bytes >= 1024 * 1024 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.round(bytes / 1024) + ' KB';

// The text shown for one chat. Delegations exclude setup checks; worker tokens are what the
// free workers reported; "kept out" is capture payload replaced by receipts in this chat.
export function formatSegment(period) {
  if (!period) return 'Minions · chat not identified';
  const m = period.measured;
  const parts = [];
  if (!m.delegations) parts.push('no delegations yet');
  else {
    parts.push(`${m.delegations} delegation${m.delegations === 1 ? '' : 's'}` +
      (m.failed ? ` (${m.failed} failed)` : ''));
    const tokens = m.workerInputTokens + m.workerOutputTokens;
    if (tokens) parts.push(`${compact(tokens)} worker tokens`);
  }
  if (m.captureBytesRemoved > 0) parts.push(`${kib(m.captureBytesRemoved)} kept out`);
  if (m.setupChecks) parts.push(`${m.setupChecks} setup check${m.setupChecks === 1 ? '' : 's'}`);
  return 'Minions · this chat: ' + parts.join(' · ');
}

function readInput(text) {
  try { const value = JSON.parse(text.replace(/^﻿/, '')); return value && typeof value === 'object' ? value : {}; }
  catch { return {}; }
}

function historyFor(workspace) {
  if (process.env.SIDEKICK_MEMORY) return process.env.SIDEKICK_MEMORY;
  const local = path.join(workspace, '.sidekick', 'observations.ndjson');
  return existsSync(local) ? local : path.join(os.homedir(), '.free-sidekick', 'observations.ndjson');
}

// Run the user's previous status line with the same stdin so their display is preserved.
function previousOutput(stdin, home, key) {
  let saved;
  try { saved = JSON.parse(readFileSync(previousFile(home, key), 'utf8')); } catch { return ''; }
  const command = saved?.statusLine?.command;
  if (typeof command !== 'string' || !command.trim() || command.includes(marker)) return '';
  // Claude Code on Windows runs status line commands in Git Bash and exports SHELL; use the same shell.
  const shell = process.platform === 'win32' && process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : true;
  const run = spawnSync(command, {input: stdin, shell, encoding: 'utf8', timeout: 2000, windowsHide: true});
  return run.status === 0 && typeof run.stdout === 'string' ? run.stdout.replace(/\s+$/, '') : '';
}

// wrap is false, true (earlier single saved file) or the settings key from the installed command.
export async function renderStatusLine(stdin, {wrap = false, home = os.homedir()} = {}) {
  const input = readInput(stdin);
  const key = typeof wrap === 'string' && /^[a-f0-9]{16}$/.test(wrap) ? wrap : undefined;
  const before = wrap ? previousOutput(stdin, home, key) : '';
  let line;
  try {
    const sessionId = typeof input.session_id === 'string' && input.session_id ? input.session_id : null;
    const workspace = input.workspace?.project_dir || input.workspace?.current_dir || input.cwd || process.cwd();
    const {usageSummary} = await import('../usage.mjs');
    const report = await usageSummary({workspace, memory: historyFor(workspace), sessionId, since: 'session'});
    line = formatSegment(report.periods.session);
  } catch { line = 'Minions · usage unavailable'; }
  return before ? before + '\n' + line : line;
}

// --- opt-in settings change ---------------------------------------------------------------

export function statusLineCommand(wrap) {
  const flag = typeof wrap === 'string' ? ' --wrap ' + wrap : wrap ? ' --wrap' : '';
  return `"${process.execPath.replace(/\\/g, '/')}" "${binPath.replace(/\\/g, '/')}" statusline${flag}`;
}


// Settings can hold credentials for other tools: keep the existing file mode, else owner-only.
const modeOf = file => process.platform === 'win32' ? undefined
  : (statSync(file, {throwIfNoEntry: false})?.mode ?? 0o600) & 0o777;
function writeAtomic(file, value, mode = modeOf(file)) {
  mkdirSync(path.dirname(file), {recursive: true});
  const temp = file + '.minions-' + process.pid + '.tmp';
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', {flag: 'w', mode});
  renameSync(temp, file);
}

export const ours = statusLine => typeof statusLine?.command === 'string' && statusLine.command.includes(marker);

// Returns the planned change without writing anything.
export function planInstall(settingsFile, {home = os.homedir()} = {}) {
  const source = readSettingsText(settingsFile);
  const settings = readSettingsJson(settingsFile, source);
  const current = settings.statusLine;
  if (ours(current)) return {action: 'none', reason: 'Minions status line already installed', settingsFile};
  const wrap = current ? settingsKey(settingsFile) : false;
  const next = {type: 'command', command: statusLineCommand(wrap), padding: current?.padding ?? 0};
  return {action: 'install', settingsFile, previous: current ?? null, next, wrap: Boolean(wrap),
    previousSavedTo: wrap ? previousFile(home, wrap) : null, settings, source};
}

const result = ({settings, source, ...plan}) => plan;

export function install(settingsFile, {home = os.homedir()} = {}) {
  const plan = planInstall(settingsFile, {home});
  if (plan.action !== 'install') return result(plan);
  if (plan.wrap) writeAtomic(plan.previousSavedTo, {settingsFile, statusLine: plan.previous});
  writeSettings(settingsFile, {...plan.settings, statusLine: plan.next}, {source: plan.source});
  return {...result(plan), action: 'installed'};
}

// Restores only the status line this installation wrapped, then removes the saved copy so it can
// never come back later.
export function uninstall(settingsFile, {home = os.homedir()} = {}) {
  const source = readSettingsText(settingsFile);
  const settings = readSettingsJson(settingsFile, source);
  if (!ours(settings.statusLine)) return {action: 'none', reason: 'Minions status line is not installed', settingsFile};
  const wrapped = wrapKeyOf(settings.statusLine.command);
  const saved = wrapped ? previousFile(home, wrapped[1]) : null;
  let previous = null;
  if (saved) try {
    const value = JSON.parse(readFileSync(saved, 'utf8'));
    if (value?.statusLine && !ours(value.statusLine)) previous = value.statusLine;
  } catch {}
  const next = {...settings};
  if (previous) next.statusLine = previous; else delete next.statusLine;
  writeSettings(settingsFile, next, {source});
  if (saved && wrapped[1]) try { unlinkSync(saved); } catch {}
  return {action: 'uninstalled', settingsFile, restored: previous};
}

// Consent-first edits to Claude Code settings for Minions hooks. Only Minions handlers are added or
// removed; every other setting and every other tool's hook is kept as it was. A settings file that is
// not valid JSON is never written. Each write keeps two backups (the file before this change, and the
// file before Minions first changed it), follows a symlinked settings file to its target, keeps the
// file's permissions, and refuses to write if the file changed after it was read.
import {existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, statSync, realpathSync, unlinkSync} from 'node:fs';
import path from 'node:path';

// Every hook script Minions ships. A handler counts as ours only in the exact form Minions writes:
// a Node executable as command, args[0] an absolute path to one of these scripts in a bin folder, and
// only flags Minions passes. The install folder may differ (a moved or updated installation is still
// replaced), but when that folder still exists it must be a free-sidekick package. The one string form
// accepted is the manual's: node "<absolute path>/bin/<script>" with only Minions flags. Any other
// shell command is the user's, even when it mentions one of these names.
export const MINIONS_HOOK_SCRIPTS = ['capture-output.mjs', 'delegation-reminder.mjs', 'compaction-ledger.mjs', 'explore-hint.mjs', 'subagent-baseline.mjs', 'capture-mcp.mjs', 'delegation-rewake.mjs'];

const VALUE_FLAGS = new Set(['--memory', '--servers']), BARE_FLAGS = new Set(['--remind']);
const isNode = command => /^node(?:\.exe)?$/i.test(path.basename(command.replace(/\\/g, '/')));
function packageName(root) {
  try { return JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).name; } catch { return undefined; }
}
// Splits a plain command line on spaces, honouring double and single quotes. Returns null when the line
// uses anything a shell would interpret (pipes, redirects, substitutions, separators).
function words(line) {
  if (/[|&;<>`$(){}]/.test(line.replace(/"[^"]*"|'[^']*'/g, ''))) return null;
  const out = [];
  for (const m of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
export function scriptOf(handler) {
  if (handler?.type !== 'command' || typeof handler.command !== 'string') return null;
  let args;
  if (handler.args === undefined) {
    const parts = words(handler.command.trim());
    if (!parts || parts.length < 2 || !isNode(parts[0])) return null;
    args = parts.slice(1);
  } else {
    if (!isNode(handler.command)) return null;
    args = handler.args;
  }
  if (!Array.isArray(args) || typeof args[0] !== 'string' || !args.every(a => typeof a === 'string')) return null;
  const script = args[0];
  const portable = script.replace(/\\/g, '/');
  if (!(path.isAbsolute(script) || path.win32.isAbsolute(script))) return null;
  const segments = portable.split(/\/+/);
  const name = segments.at(-1), folder = segments.at(-2);
  if (!MINIONS_HOOK_SCRIPTS.includes(name) || folder !== 'bin') return null;
  for (let i = 1; i < args.length; i++) {
    if (BARE_FLAGS.has(args[i])) continue;
    if (VALUE_FLAGS.has(args[i]) && i + 1 < args.length) { i++; continue; }
    return null;
  }
  const root = path.dirname(path.dirname(script));
  if (existsSync(root) && packageName(root) !== 'free-sidekick') return null;
  return name;
}

// The raw text last read, so a write can tell whether something else changed the file in between.
export function readSettingsText(file) { return existsSync(file) ? readFileSync(file, 'utf8') : null; }
export function readSettings(file, raw = readSettingsText(file)) {
  if (raw === null) return {};
  const text = raw.replace(/^﻿/, '');
  if (!text.trim()) return {};
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Settings file is not a JSON object');
  if (value.hooks !== undefined && (!value.hooks || typeof value.hooks !== 'object' || Array.isArray(value.hooks)))
    throw Error('The hooks setting is not an object');
  return value;
}

const modeOf = file => process.platform === 'win32' ? undefined : (statSync(file, {throwIfNoEntry: false})?.mode ?? 0o600) & 0o777;
// source is the text this edit was planned from (null when the file did not exist). Backups sit next to
// the settings path the user named: .minions-backup holds the file before this write, and
// .minions-original the file before the first Minions write, which is never overwritten (or .minions-original-absent
// when there was no file, matching the Codex installer).
export function writeSettings(file, value, {source} = {}) {
  const target = existsSync(file) ? realpathSync(file) : file;
  mkdirSync(path.dirname(target), {recursive: true});
  const mode = modeOf(target);
  const current = readSettingsText(target);
  if (source !== undefined && current !== source) throw Error('The settings file changed while Minions was editing it. Run the command again');
  const firstWrite = !existsSync(file + '.minions-original') && !existsSync(file + '.minions-original-absent');
  if (current !== null && current.length > 0) {
    if (firstWrite) writeFileSync(file + '.minions-original', current, {mode});
    writeFileSync(file + '.minions-backup', current, {mode});
  } else if (firstWrite) writeFileSync(file + '.minions-original-absent', '', {mode});  // There was nothing to keep.
  const temp = target + '.minions-' + process.pid + '.tmp';
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', {mode});
  // Last check right before the rename keeps the window for a lost concurrent edit as small as possible.
  if (source !== undefined && readSettingsText(target) !== source) {
    try { unlinkSync(temp); } catch {}
    throw Error('The settings file changed while Minions was editing it. Run the command again');
  }
  renameSync(temp, target);
}

// Remove Minions handlers for the given scripts (all of ours when scripts is omitted). Matcher groups
// left without handlers are dropped, and so are events left without groups.
export function withoutMinions(hooks = {}, scripts = MINIONS_HOOK_SCRIPTS) {
  const next = {}, removed = [], positions = {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) { next[event] = groups; continue; }
    const kept = [];
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) { kept.push(group); continue; }
      const handlers = group.hooks.filter(handler => {
        const script = scriptOf(handler);
        if (script && scripts.includes(script)) {
          removed.push({event, matcher: group.matcher ?? null, script});
          positions[event] ??= kept.length;  // A reinstall puts the entry back where it was.
          return false;
        }
        return true;
      });
      if (handlers.length) kept.push({...group, hooks: handlers});
    }
    if (kept.length) next[event] = kept;
  }
  return {hooks: next, removed, positions};
}

const scriptsIn = fragment => [...new Set(Object.values(fragment).flatMap(groups => groups.flatMap(g => g.hooks.map(scriptOf))).filter(Boolean))];

// The settings after installing a printed hooks fragment ({EventName: [groups]}).
// replaceScripts widens what an install replaces: capture, remind and combined overlap, so installing
// any of them removes the others first and the reminder never runs twice.
export function planHooks(file, fragment, action, replaceScripts = []) {
  const source = readSettingsText(file);
  const settings = readSettings(file, source);
  const scripts = [...new Set([...scriptsIn(fragment), ...replaceScripts])];
  const {hooks, removed, positions} = withoutMinions(settings.hooks ?? {}, scripts);
  if (action === 'uninstall') {
    const next = {...settings, hooks};
    if (!Object.keys(hooks).length) delete next.hooks;
    return {action: removed.length ? 'uninstall' : 'none', settingsFile: file, removed, next, source};
  }
  const merged = {...hooks};
  const added = [];
  for (const [event, groups] of Object.entries(fragment)) {
    const current = merged[event] ?? [];
    const at = Math.min(positions[event] ?? current.length, current.length);
    merged[event] = [...current.slice(0, at), ...groups, ...current.slice(at)];
    for (const group of groups) added.push({event, matcher: group.matcher ?? null, scripts: group.hooks.map(scriptOf)});
  }
  const next = {...settings, hooks: merged};
  // Object key order is not meaningful in settings, so a reinstall that only moves an event is no change.
  const canonical = value => JSON.stringify(value, (key, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  const unchanged = canonical(next) === canonical(settings);
  return {action: unchanged ? 'none' : 'install', settingsFile: file, replaced: removed, added, next, source};
}

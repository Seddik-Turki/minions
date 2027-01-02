// Claude Code saves command output that is too long to show in <config>/projects/<project>/<session>/tool-results
// and gives the agent that path. It lies outside the workspace, so it needs its own narrow rule: only saved result
// files of this project (or one of its worktrees) are readable. Transcripts, memory and settings never are.
//
// Claude Code does not document this layout. If it changes, these paths are refused and nothing else is affected.
import {lstat, open, realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {projectFolders} from './workspace.mjs';

// The folder name Claude Code gives a project: every character other than an ASCII letter or digit becomes "-".
export const claudeProjectName = folder => folder.replace(/[^a-zA-Z0-9]/g, '-');

const SESSION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SAVED = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.(txt|json)$/;
const refused = () => Error('Not a saved Claude Code output of this project. Pass the exact tool-results path Claude Code reported, or a relative workspace file.');

const inside = (folder, child) => {
  const relative = path.relative(folder, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

// The folder a session started in, from the start of its transcript, or null when it is not recorded there.
async function sessionFolder(transcript) {
  let handle;
  try {
    handle = await open(transcript, 'r');
    const {buffer, bytesRead} = await handle.read(Buffer.alloc(256 * 1024), 0, 256 * 1024, 0);
    for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
      let record;
      try { record = JSON.parse(line); } catch { continue; } // blank, or cut off at the end of the sample
      if (typeof record?.cwd === 'string') return record.cwd;
    }
    return null;
  } catch { return null; }
  finally { await handle?.close(); }
}

async function savedOutput(file, configured, projects, folders) {
  const names = new Set(folders.map(folder => nameKey(claudeProjectName(folder))));
  // Claude Code reports the path as configured, which can go through a link such as a symlinked ~/.claude.
  const base = inside(configured, path.resolve(file)) ? configured : projects;
  const parts = path.relative(base, path.resolve(file)).split(path.sep);
  if (parts.length !== 4 || !names.has(nameKey(parts[0])) || !SESSION.test(parts[1]) || parts[2] !== 'tool-results') throw refused();
  const match = SAVED.exec(parts[3]);
  if (!match) throw refused();
  const source = path.join(projects, ...parts);
  // A link at any level could lead to a file this rule does not cover.
  const plain = await lstat(source).then(async info => info.isFile() && await realpath(source) === source, () => false);
  if (!plain) throw refused();
  // Different projects can share a folder name, because Claude Code turns every other character into "-".
  const started = await sessionFolder(path.join(projects, parts[0], parts[1] + '.jsonl'));
  if (started !== null) {
    const real = await realpath(started).catch(() => path.resolve(started));
    if (!folders.some(folder => inside(folder, real))) throw refused();
  }
  // Workers use their log tools on command output, so text results get a .log name.
  return {alias: 'claude-output/' + match[1] + (match[2] === 'txt' ? '.log' : '.json'), source};
}
const nameKey = name => process.platform === 'win32' ? name.toLowerCase() : name;

// Patterns for one path: first in full, with either slash, doubled (JSON) slashes, or the /c/ and /mnt/c/ drive forms.
// Then any other form that ends in the last `parts` names, such as ~/.claude/projects/<project>/<session>/tool-results.
export function pathPatterns(file, parts) {
  const escaped = file.split(/[\\/]+/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (/^[a-z]:$/i.test(escaped[0])) escaped[0] = '(?:' + escaped[0] + '|(?:[\\\\/]mnt)?[\\\\/]' + escaped[0][0] + ')';
  const flags = process.platform === 'win32' ? 'gi' : 'g', slash = '[\\\\/]+';
  // A Linux or network path starts with a separator. Matching only from the first one in a run avoids rescanning
  // the run from each of its characters, which takes minutes on long output.
  const lead = escaped[0] === '' ? '(?<![\\\\/])(?:file:)?' : '(?:file:/+)?';
  return [new RegExp(lead + escaped.join(slash), flags),
    // Starting only where a word starts keeps this fast on long output without spaces.
    new RegExp('(?<![^\\s"\'`<>|()])(?:[^\\s"\'`<>|()]*[\\\\/])?' + escaped.slice(-parts).join(slash), flags)];
}

// A saved-output path that is still in a question belongs to a file the caller did not attach.
export const namesSavedOutput = value => typeof value === 'string' &&
  /projects[\\/]+[A-Za-z0-9-]+[\\/]+[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[\\/]+tool-results[\\/]+[\w-]/i.test(value);

// Replaces each saved-output path in files with a short alias, so providers never receive the local path.
// Returns the new list, a Map from alias to the real file, and hidePaths, which makes the same replacement in text.
// Relative paths pass through for the usual checks.
export async function resolveInputs(files, root) {
  const sources = new Map(), spellings = [], folderSpellings = [];
  const hidePaths = value => typeof value === 'string' ? [...spellings, ...folderSpellings].reduce((out, [pattern, alias]) => out.replace(pattern, () => alias), value) : value;
  const unchanged = {files, sources, hidePaths};
  if (!Array.isArray(files) || !files.some(file => typeof file === 'string' && path.isAbsolute(file))) return unchanged;
  const configured = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const projects = await realpath(configured).catch(() => null);
  if (!projects) return unchanged;
  const folders = await projectFolders(root);
  const resolved = [];
  for (const file of files) {
    if (typeof file !== 'string' || !path.isAbsolute(file)) { resolved.push(file); continue; }
    const {alias, source} = await savedOutput(file, configured, projects, folders);
    if (sources.has(alias) && sources.get(alias) !== source) throw Error('Two saved outputs share a name. Delegate them separately.');
    sources.set(alias, source);
    const paths = [...new Set([path.resolve(file), source])];
    // The file first, then its folder, which alone would still show the project path and session.
    for (const full of paths) for (const pattern of pathPatterns(full, 4)) spellings.push([pattern, alias]);
    for (const full of paths) folderSpellings.push(...pathPatterns(path.dirname(full), 3).map(pattern => [pattern, 'claude-output']));
    resolved.push(alias);
  }
  const taken = files.filter(file => typeof file === 'string' && !path.isAbsolute(file)).map(file => nameKey(path.posix.normalize(file.replaceAll('\\', '/'))));
  if ([...sources.keys()].some(alias => taken.includes(nameKey(alias)))) throw Error('A saved output and a project file share a name. Delegate them separately.');
  return {files: resolved, sources, hidePaths};
}

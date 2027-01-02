// Claude Code saves command output that is too long to show in <config>/projects/<project>/<session>/tool-results
// and gives the agent that path. It lies outside the workspace, so it needs its own narrow rule: only saved result
// files of this project (or one of its worktrees) are readable. Transcripts, memory and settings never are.
//
// Claude Code does not document this layout. If it changes, these paths are refused and nothing else is affected.
import {lstat, realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {projectFolders} from './workspace.mjs';

// The folder name Claude Code gives a project: every character other than an ASCII letter or digit becomes "-".
export const claudeProjectName = folder => folder.replace(/[^a-zA-Z0-9]/g, '-');

const SESSION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SAVED = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.(txt|json)$/;
const refused = () => Error('Not a saved Claude Code output of this project. Pass the exact tool-results path Claude Code reported, or a relative workspace file.');

async function savedOutput(file, projects, names) {
  const parts = path.relative(projects, path.resolve(file)).split(path.sep);
  if (parts.length !== 4 || !names.has(nameKey(parts[0])) || !SESSION.test(parts[1]) || parts[2] !== 'tool-results') throw refused();
  const match = SAVED.exec(parts[3]);
  if (!match) throw refused();
  const source = path.join(projects, ...parts);
  // A link at any level could lead to a file this rule does not cover.
  const plain = await lstat(source).then(async info => info.isFile() && await realpath(source) === source, () => false);
  if (!plain) throw refused();
  // Workers use their log tools on command output, so text results get a .log name.
  return {alias: 'claude-output/' + match[1] + (match[2] === 'txt' ? '.log' : '.json'), source};
}
const nameKey = name => process.platform === 'win32' ? name.toLowerCase() : name;

// Replaces each saved-output path in files with a short alias, so providers never receive the local path.
// Returns the new list and a Map from alias to the real file. Relative paths pass through for the usual checks.
export async function resolveInputs(files, root) {
  const sources = new Map();
  if (!Array.isArray(files) || !files.some(file => typeof file === 'string' && path.isAbsolute(file))) return {files, sources};
  const projects = await realpath(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')).catch(() => null);
  if (!projects) return {files, sources};
  const names = new Set((await projectFolders(root)).map(folder => nameKey(claudeProjectName(folder))));
  const resolved = [];
  for (const file of files) {
    if (typeof file !== 'string' || !path.isAbsolute(file)) { resolved.push(file); continue; }
    const {alias, source} = await savedOutput(file, projects, names);
    if (sources.has(alias) && sources.get(alias) !== source) throw Error('Two saved outputs share a name. Delegate them separately.');
    sources.set(alias, source);
    resolved.push(alias);
  }
  return {files: resolved, sources};
}

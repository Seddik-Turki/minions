// Which folder a request reads. The server is registered for one project folder, but a host such as Claude Code
// may move into another Git worktree of that project mid-session. A request can name that worktree.
//
// Allowed folders come from the registered project's Git metadata, never from the requested folder, so a folder
// that only claims to be a worktree is refused. The registered project can also be hostile, such as an unpacked
// archive whose .git points at another repository, so that repository must list the registered folder too.
// Reads metadata files only: no Git process is started.
import {readFile, readdir, realpath, stat} from 'node:fs/promises';
import path from 'node:path';

// A Windows network path. Opening one can send the user's sign-in to that server.
const isShare = folder => process.platform === 'win32' && /^[\\/]{2}(?![?.][\\/][a-z]:)/i.test(folder);
export function refuseShare(requested, registered) {
  if (isShare(requested) && !isShare(registered))
    throw Error('workspace is a network folder, but this project is local');
}

// A path named in a Git file. Those files can come from a hostile archive, so a local one may not name a network path.
function gitPath(folder, value) {
  const target = path.resolve(folder, value);
  refuseShare(target, folder);
  return target;
}

const text = async file => (await readFile(file, 'utf8')).trim();

// The Git directory behind <top>/.git, which is a directory, or a file naming one in a linked worktree.
async function gitDirectory(top) {
  const entry = path.join(top, '.git');
  if ((await stat(entry)).isDirectory()) return realpath(entry);
  const target = /^gitdir: (.+)$/.exec(await text(entry))?.[1];
  if (!target) throw Error('Unrecognized .git file');
  return realpath(gitPath(top, target));
}

async function repositoryTop(folder) {
  for (let current = folder; ; current = path.dirname(current)) {
    try { await stat(path.join(current, '.git')); return current; } catch {}
    if (path.dirname(current) === current) return null;
  }
}

// True for a repository without a working tree, such as project/.git with every checkout in a sibling folder.
async function isBare(common) {
  const config = await Promise.all(['config', 'config.worktree'].map(name => text(path.join(common, name)).catch(() => '')));
  return config.some(value => /^\s*(?:\[core\]\s*)?bare\s*(?:=\s*(?:true|yes|on|1)\s*)?(?:[#;].*)?$/im.test(value));
}

// Top folders of the main checkout and every linked worktree that still points back to this repository.
// Empty when the repository neither lies inside top nor recognizes top as one of them.
async function worktreeTops(top) {
  const own = await gitDirectory(top);
  const common = await text(path.join(own, 'commondir')).then(value => realpath(gitPath(own, value)), () => own);
  const candidates = [];
  if (path.basename(common) === '.git' && !await isBare(common)) candidates.push([path.dirname(common), common]);
  const registry = path.join(common, 'worktrees');
  for (const name of await readdir(registry).catch(() => [])) {
    const directory = path.join(registry, name);
    try { candidates.push([path.dirname(gitPath(directory, await text(path.join(directory, 'gitdir')))), directory]); } catch {}
  }
  const tops = (await Promise.all(candidates.map(async ([folder, directory]) => {
    try {
      const real = await realpath(folder);
      if (await gitDirectory(real) === await realpath(directory)) return real;
    } catch {} // moved, deleted or replaced since Git recorded it
  }))).filter(Boolean);
  // A project that holds its own bare repository is not a worktree, but that repository is clearly its own.
  const ownsRepository = own === common && own.startsWith(top + path.sep);
  return ownsRepository || tops.includes(top) ? tops : [];
}

// This project's folder in the main checkout and in every worktree, limited to the same subfolder as root.
export async function projectFolders(root) {
  const base = await realpath(root);
  const top = await repositoryTop(base);
  const tops = top ? await worktreeTops(top).catch(() => []) : [];
  return [...new Set([base, ...tops.map(folder => path.join(folder, path.relative(top, base)))])];
}

// Returns {root, otherWorktrees}. Without a request, root is the registered folder and otherWorktrees says whether
// the caller could be working in a different copy. When the registered folder is a subfolder of the repository,
// the same subfolder of the worktree is used, so naming a worktree never widens what a worker may read.
export async function resolveWorkspace(requested, registered = process.env.SIDEKICK_ROOT ?? process.cwd()) {
  if (requested !== undefined && (typeof requested !== 'string' || !path.isAbsolute(requested)))
    throw Error('workspace must be an absolute path');
  const base = await realpath(registered);
  if (requested !== undefined) refuseShare(requested, base);
  const wanted = requested === undefined ? base : await realpath(requested).catch(() => null);
  if (requested !== undefined && wanted === base) return {root: base, otherWorktrees: false};
  const top = await repositoryTop(base);
  const tops = top ? await worktreeTops(top).catch(() => []) : [];
  if (requested === undefined) return {root: base, otherWorktrees: tops.some(folder => folder !== top)};
  for (const folder of tops) {
    const scoped = path.join(folder, path.relative(top, base));
    if (wanted !== folder && wanted !== scoped) continue;
    const root = await realpath(scoped).catch(() => null);
    if (root === scoped) return {root, otherWorktrees: false};
  }
  throw Error('workspace is not this project or one of its Git worktrees. Registered folder: ' + base +
    '. Pass the top folder of a worktree listed by git worktree list, or omit workspace.');
}

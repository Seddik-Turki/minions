import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export function isEntrypoint(meta) {
  if (typeof meta.main === 'boolean') return meta.main;
  const entry = process.argv[1];
  if (!entry) return false;
  if (meta.url === pathToFileURL(entry).href) return true;
  try {
    return meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

export async function readRuntimeIdentity() {
  const {version, files} = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
  const runtimeFiles = files.filter(file => file.endsWith('.mjs') && (!file.includes('/') || file.startsWith('bin/')));
  runtimeFiles.push('providers.json', 'routes.json');
  const entries = await Promise.all(runtimeFiles.map(async file => {
    const bytes = await readFile(new URL(file, import.meta.url));
    return [file, createHash('sha256').update(bytes).digest('hex')];
  }));
  return {version, sha256: Object.fromEntries(entries)};
}

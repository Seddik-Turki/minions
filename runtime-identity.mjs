import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const runtimeFiles = ['server.mjs', 'worker.mjs', 'discovery.mjs', 'provider-sources.mjs', 'providers.json', 'routes.json'];

export async function readRuntimeIdentity() {
  const {version} = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
  const entries = await Promise.all(runtimeFiles.map(async file => {
    const bytes = await readFile(new URL(file, import.meta.url));
    return [file, createHash('sha256').update(bytes).digest('hex')];
  }));
  return {version, sha256: Object.fromEntries(entries)};
}

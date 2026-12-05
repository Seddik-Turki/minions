import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

export async function readRuntimeIdentity() {
  const {version, files} = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
  const runtimeFiles = files.filter(file => file.endsWith('.mjs') && (!file.includes('/') || file.startsWith('bin/')));
  runtimeFiles.push('package.json', 'providers.json', 'routes.json');
  const entries = await Promise.all(runtimeFiles.map(async file => {
    const bytes = await readFile(new URL(file, import.meta.url));
    return [file, createHash('sha256').update(bytes).digest('hex')];
  }));
  return {version, sha256: Object.fromEntries(entries)};
}

export function runtimeFingerprint({version,sha256}) {
  const entries=Object.keys(sha256).sort().map(file=>[file,sha256[file]]);
  const runtimeSha256=createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  return {version,runtimeSha256};
}

export function compareRuntimeIdentity(host, checkout) {
  if (host && typeof host === 'object' && Object.hasOwn(host, 'servingRuntime') &&
      !Object.hasOwn(host, 'runtimeSha256') && !Object.hasOwn(host, 'sha256')) {
    host = host.servingRuntime;
  }
  if(host && !Object.hasOwn(host,'sha256') && Object.hasOwn(host,'runtimeSha256')) {
    if(typeof host.version!=='string' || !host.version.trim() || typeof host.runtimeSha256!=='string' ||
       !/^[0-9a-f]{64}$/.test(host.runtimeSha256)) throw Error('Expected a host version and a SHA-256 runtime fingerprint');
    const local=runtimeFingerprint(checkout);
    return {match:host.version===local.version && host.runtimeSha256===local.runtimeSha256,
      hostVersion:host.version,checkoutVersion:local.version,hostRuntimeSha256:host.runtimeSha256,checkoutRuntimeSha256:local.runtimeSha256};
  }
  const hashes=host?.sha256;
  if(typeof host?.version!=='string' || !host.version.trim() || !hashes || typeof hashes!=='object' ||
     Array.isArray(hashes) || !Object.keys(hashes).length ||
     Object.values(hashes).some(value=>typeof value!=='string' || !/^[0-9a-f]{64}$/.test(value))) {
    throw Error('Expected a host runtime report with a version and SHA-256 hashes. If the receipt lacks servingRuntime, compare the JSON from sidekick://session/runtime.');
  }
  const changed=[], hostOnly=[], checkoutOnly=[];
  for(const file of [...new Set([...Object.keys(hashes),...Object.keys(checkout.sha256)])].sort()) {
    if(!Object.hasOwn(hashes,file)) checkoutOnly.push(file);
    else if(!Object.hasOwn(checkout.sha256,file)) hostOnly.push(file);
    else if(hashes[file]!==checkout.sha256[file]) changed.push(file);
  }
  return {match:host.version===checkout.version && !(changed.length || hostOnly.length || checkoutOnly.length),
    hostVersion:host.version,checkoutVersion:checkout.version,changed,hostOnly,checkoutOnly};
}

import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { advertisedFreeModels, discoverOpenRouter, openRouterProviderCoverage } from '../discovery.mjs';

const [directory, gateway] = await Promise.all([advertisedFreeModels(), discoverOpenRouter()]);
if (gateway.lookupErrors.length) throw new Error('Incomplete OpenRouter endpoint lookup. Retry the refresh.');
const endpoints = gateway.models.map(({model, providers, source, inputModalities, contextLength, endpointLimits}) => ({
  model, providers: [...new Set(providers)].sort(), source, inputModalities, contextLength, endpointLimits
}));
const candidates = Object.create(null);
for (const row of directory.models) {
  if (row.access !== 'unverified') continue;
  if (!Object.hasOwn(candidates, row.provider)) {
    candidates[row.provider] = {docs: row.docs, models: []};
  }
  candidates[row.provider].models.push(row.model);
}
if (!endpoints.length || !Object.keys(candidates).length) throw new Error('Empty provider discovery result.');
const snapshot = {
  sources: [gateway.source, directory.source],
  openRouterFreeEndpoints: endpoints,
  openRouterProviderCoverage: openRouterProviderCoverage(endpoints),
  candidatesRequiringAccessVerification: candidates
};
const catalogFile = new URL('../docs/free-provider-catalog.json', import.meta.url);
if (process.env.GITHUB_STEP_SUMMARY) {
  const previous = JSON.parse(await readFile(catalogFile, 'utf8'));
  const hostNames = catalog => new Set(catalog.openRouterFreeEndpoints.flatMap(row => row.providers));
  const candidateNames = catalog => new Set(Object.keys(catalog.candidatesRequiringAccessVerification));
  const lines = ['## Provider catalog changes', ''];
  for (const [label, names] of [['OpenRouter endpoint providers', hostNames], ['Candidates requiring access verification', candidateNames]]) {
    const before = names(previous);
    const after = names(snapshot);
    lines.push(`### ${label}`, '');
    for (const [action, current, other] of [['Added', after, before], ['Removed', before, after]]) {
      const changes = [...current].filter(name => !other.has(name)).sort();
      lines.push(`${action} (${changes.length})`, '');
      for (const name of changes) lines.push('    ' + JSON.stringify(name));
      if (changes.length) lines.push('');
    }
  }
  const hostsByModel = catalog => new Map(catalog.openRouterFreeEndpoints.map(row => [row.model, new Set(row.providers)]));
  const oldHosts = hostsByModel(previous);
  const newHosts = hostsByModel(snapshot);
  lines.push('### OpenRouter model availability by host', '');
  for (const [label, current, other] of [['Added', newHosts, oldHosts], ['Removed', oldHosts, newHosts]]) {
    const changes = [];
    for (const model of [...current.keys()].sort()) {
      for (const host of [...current.get(model)].sort()) {
        if (!other.get(model)?.has(host)) changes.push(JSON.stringify([model, host]));
      }
    }
    lines.push(`${label} model/host pairs (${changes.length})`, '');
    for (const pair of changes) lines.push('    ' + pair);
    if (changes.length) lines.push('');
  }
  await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
}
await writeFile(catalogFile, JSON.stringify(snapshot, null, 2) + '\n');
console.log('OpenRouter free tool models:', endpoints.length, '| Candidate providers:', Object.keys(candidates).length);

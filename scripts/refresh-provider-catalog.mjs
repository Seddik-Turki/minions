import { writeFile } from 'node:fs/promises';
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
await writeFile(new URL('../docs/free-provider-catalog.json', import.meta.url), JSON.stringify(snapshot, null, 2) + '\n');
console.log('OpenRouter free tool models:', endpoints.length, '| Candidate providers:', Object.keys(candidates).length);

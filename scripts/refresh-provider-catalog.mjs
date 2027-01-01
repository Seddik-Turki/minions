import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { advertisedFreeModels, discoverOpenRouter, openRouterProviderCoverage } from '../src/discovery.mjs';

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
  const modelsByCandidate = catalog => new Map(Object.entries(catalog.candidatesRequiringAccessVerification)
    .map(([provider, entry]) => [provider, new Set(entry.models ?? [])]));
  function reportPairs(heading, unit, extract) {
    const before = extract(previous);
    const after = extract(snapshot);
    lines.push('### ' + heading, '');
    for (const [label, current, other] of [['Added', after, before], ['Removed', before, after]]) {
      const changes = [];
      for (const key of [...current.keys()].sort()) {
        for (const value of [...current.get(key)].sort()) {
          if (!other.get(key)?.has(value)) changes.push(JSON.stringify([key, value]));
        }
      }
      lines.push(`${label} ${unit} pairs (${changes.length})`, '');
      for (const pair of changes) lines.push('    ' + pair);
      if (changes.length) lines.push('');
    }
  }
  reportPairs('OpenRouter model availability by host', 'model/host', hostsByModel);
  reportPairs('Candidate model listings requiring access verification', 'provider/model', modelsByCandidate);
  const oldModels = new Map(previous.openRouterFreeEndpoints.map(row => [row.model, row]));
  const inputs = row => row.inputModalities?.length ? [...new Set(row.inputModalities)].sort() : null;
  const inputChanges = [];
  for (const row of snapshot.openRouterFreeEndpoints) {
    const old = oldModels.get(row.model);
    if (!old) continue;
    const before = inputs(old), after = inputs(row);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      inputChanges.push(JSON.stringify({model: row.model, before, after}));
    }
  }
  lines.push('### Published input modalities on retained OpenRouter models', '',
    `Changed listings (${inputChanges.length}). A null list means unpublished.`, '');
  for (const change of inputChanges) lines.push('    ' + change);
  // A provider can list several endpoints for one model without stable endpoint IDs.
  // Compare the distinct combinations it offers, preserving limits that belong together.
  function offers(row) {
    const groups = new Map(row.providers.map(provider => [provider, new Set()]));
    for (const endpoint of row.endpointLimits ?? []) {
      const provider = endpoint.provider;
      if (!groups.has(provider)) groups.set(provider, new Set());
      groups.get(provider).add(JSON.stringify([endpoint.contextLength, endpoint.maxPromptTokens, endpoint.maxCompletionTokens]));
    }
    return groups;
  }
  const capacityChanges = [];
  for (const row of snapshot.openRouterFreeEndpoints) {
    const old = oldModels.get(row.model);
    if (!old) continue;
    if ((old.contextLength ?? null) !== row.contextLength) {
      capacityChanges.push({model: row.model, field: 'modelContextLength', before: old.contextLength ?? null, after: row.contextLength});
    }
    const previousOffers = offers(old);
    for (const [provider, current] of offers(row)) {
      if (!previousOffers.has(provider)) continue;
      const decodeOffers = set => (set.size ? [...set].sort().map(value => JSON.parse(value)) : [[null,null,null]]);
      const before = decodeOffers(previousOffers.get(provider)), after = decodeOffers(current);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        capacityChanges.push({model: row.model, provider, before, after});
      }
    }
  }
  lines.push('### Published capacity changes on retained OpenRouter listings', '',
    'Endpoint offers are [context, prompt, completion] token limits. A null limit is unpublished.', '',
    `Capacity changes (${capacityChanges.length})`, '');
  for (const change of capacityChanges) lines.push('    ' + JSON.stringify(change));
  await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
}
await writeFile(catalogFile, JSON.stringify(snapshot, null, 2) + '\n');
console.log('OpenRouter free tool models:', endpoints.length, '| Candidate providers:', Object.keys(candidates).length);

import {parseCatalogJson, zeroCost} from './catalog-prices.mjs';
import {readFile, writeFile, mkdtemp, link, rm} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';

const catalogUrl = 'https://models.dev/api.json';
function apiHostname(value) {
  if (typeof value !== 'string') return null;
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return ['https:', 'http:'].includes(url.protocol) ? url.hostname : null;
}

function parseTokenBudget(text) {
  if (text === undefined) return;
  const [input, output] = text.split(',').map(Number);
  if (!/^[0-9]+,[0-9]+$/.test(text) || input < 1 || output < 1 || !Number.isSafeInteger(input + output)) {
    throw Error('--token-budget requires two positive integer token counts: INPUT,OUTPUT.');
  }
  return {input, output, context:input + output};
}

function assessTokenBudget(limit, budget, unknownLimitCounts, shortLimitCounts) {
  const missing = [];
  let tooSmall = false;
  for (const [field, required] of Object.entries(budget)) {
    const value = limit?.[field];
    if (!Number.isSafeInteger(value) || value < 0) missing.push(field);
    else if (value < required) {
      shortLimitCounts[field]++;
      tooSmall = true;
    }
  }
  if (tooSmall) return 'tooSmall';
  for (const field of missing) unknownLimitCounts[field]++;
  return missing.length ? 'unknown' : 'fits';
}

function zeroTokenPrices(model) {
  return model.cost?.input === 0 && model.cost?.output === 0;
}

function supportsInputs(model, inputModalities) {
  return inputModalities.every(type => Array.isArray(model.modalities?.input) && model.modalities.input.includes(type));
}

function priceCounts(listings, allPricesZero, inputModalities) {
  const tools = listings.filter(model => model.tool_call === true);
  const priced = tools.filter(model => model.cost?.input != null && model.cost?.output != null);
  const unreadable = priced.filter(({cost}) =>
    ![cost.input, cost.output].every(price => Number.isFinite(price) && price >= 0));
  return {listed:listings.length, toolCalling:tools.length,
    toolCallingWithZeroTokenPrices:tools.filter(zeroTokenPrices).length,
    ...(allPricesZero ? {toolCallingWithAllPricesZero:tools.filter(model => zeroCost(model.cost)).length} : {}),
    ...(inputModalities.length ? {
      toolCallingWithRequestedInputs:tools.filter(model => supportsInputs(model, inputModalities)).length,
      toolCallingWithoutInputList:tools.filter(model => !Array.isArray(model.modalities?.input)).length
    } : {}),
    toolCallingWithoutPublishedPrice:tools.length - priced.length,
    toolCallingWithUnreadablePrice:unreadable.length};
}

function fallbackCoverage(leads) {
  const counts = new Map();
  for (const {models} of leads) {
    for (const key of models) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let largestLoss = 0;
  for (const {models} of leads) {
    const exclusive = models.filter(key => counts.get(key) === 1).length;
    largestLoss = Math.max(largestLoss, exclusive);
  }
  return {
    providerIds:leads.length, modelKeys:counts.size,
    modelKeysWithMultipleProviders:[...counts.values()].filter(count => count > 1).length,
    minModelKeysAfterOneProviderLoss:counts.size - largestLoss
  };
}

function hostnameOutageBounds(leads) {
  const known = new Map();
  const unlisted = [];
  for (const lead of leads) {
    if (!lead.apiHostname) {
      unlisted.push(lead);
      continue;
    }
    if (!known.has(lead.apiHostname)) known.set(lead.apiHostname, new Set());
    const keys = known.get(lead.apiHostname);
    for (const model of lead.models) keys.add(model);
  }
  const hosts = Array.from(known.values(), keys => ({models:[...keys]}));
  // For the lower bound, all unlisted endpoints can share the failed host.
  // For the upper bound, each can occupy a separate hostname.
  return {
    listedHostnames:hosts.length, providersWithoutHostname:unlisted.length,
    lower:fallbackCoverage(hosts).minModelKeysAfterOneProviderLoss,
    upper:fallbackCoverage([...hosts, ...unlisted]).minModelKeysAfterOneProviderLoss
  };
}

function survey(bytes, {registrySha256, known, includeIntegrated, excludeDeprecated, hostMatches, showUpdates, providerIds, inputModalities, tokenBudget, modelKey, allPricesZero}, expectedSha256, snapshotLabel = 'Current') {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (expectedSha256 && sha256 !== expectedSha256.toLowerCase()) throw Error(snapshotLabel + ' catalog SHA-256 differs from the expected digest.');
  const catalog = parseCatalogJson(bytes);
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!record(catalog) || !Object.keys(catalog).length) throw Error('Expected a nonempty provider catalog.');
  const capacityCounts = {fits:0, tooSmall:0, unknown:0};
  const unknownLimitCounts = {input:0, output:0, context:0};
  const shortLimitCounts = {input:0, output:0, context:0};
  let modelListings = 0;
  const leads = [];
  const modelUpdateDates = [];
  for (const id of Object.keys(catalog).sort()) {
    const provider = catalog[id];
    if (!record(provider?.models)) throw Error('Missing model listings for ' + id);
    const candidate = (includeIntegrated || !known.has(id)) && (!providerIds.size || providerIds.has(id));
    const models = [];
    for (const [key, model] of Object.entries(provider.models)) {
      if (!record(model)) throw Error('Invalid model listing for ' + JSON.stringify([id,key]));
      modelListings++;
      if (candidate && (modelKey === undefined || key === modelKey) && model.tool_call === true && zeroTokenPrices(model) &&
          (!allPricesZero || zeroCost(model.cost)) &&
          !(excludeDeprecated && model.status === 'deprecated') &&
          supportsInputs(model, inputModalities)) {
        if (tokenBudget) {
          const capacity = assessTokenBudget(model.limit, tokenBudget, unknownLimitCounts, shortLimitCounts);
          capacityCounts[capacity]++;
          if (capacity !== 'fits') continue;
        }
        models.push(key);
      }
    }
    models.sort();
    if (models.length) {
      const lead = {catalogProviderId:id, documentation:provider.doc ?? null, models};
      if (includeIntegrated) lead.integratedProvider = known.has(id);
      if (hostMatches) {
        lead.apiHostname = apiHostname(provider.api);
        lead.sameHostRegistryIds = hostMatches.get(lead.apiHostname) ?? [];
      }
      leads.push(lead);
      if (showUpdates) {
        for (const model of models) {
          const date = provider.models[model].last_updated;
          modelUpdateDates.push({catalogProviderId:id, model, date:typeof date === 'string' ? date : null});
        }
      }
    }
  }
  const eligible = new Set(leads.map(lead => lead.catalogProviderId));
  const lookups = Array.from(providerIds,providerId => {
    let status = 'absent';
    if (!includeIntegrated && known.has(providerId)) status = 'already-integrated';
    else if (eligible.has(providerId)) status = 'eligible-listings';
    else if (Object.hasOwn(catalog,providerId)) status = 'no-eligible-listings';
    const lookup = {providerId, status};
    if (includeIntegrated) lookup.integratedProvider = known.has(providerId);
    const provider = Object.hasOwn(catalog, providerId) ? catalog[providerId] : undefined;
    if (hostMatches && provider) lookup.apiHostname = apiHostname(provider.api);
    const models = provider?.models ?? {};
    const scopedModel = modelKey !== undefined && Object.hasOwn(models, modelKey) ? models[modelKey] : undefined;
    if (scopedModel) {
      lookup.modelBasePrices = {};
      for (const field of ['input', 'output']) {
        const price = scopedModel.cost?.[field];
        lookup.modelBasePrices[field] = Number.isFinite(price) && price >= 0 ? price : null;
      }
    }
    if (inputModalities.length && scopedModel) {
      const types = scopedModel.modalities?.input;
      lookup.modelInputs = Array.isArray(types) ? [...new Set(types.filter(type => typeof type === 'string'))].sort() : null;
    }
    if (tokenBudget && scopedModel) {
      const limit = scopedModel.limit;
      lookup.modelLimits = {};
      for (const field of Object.keys(tokenBudget)) {
        const value = limit?.[field];
        lookup.modelLimits[field] = Number.isSafeInteger(value) && value >= 0 ? value : null;
      }
    }
    if (status === 'no-eligible-listings') {
      const listings = Object.values(catalog[providerId].models);
      const scoped = modelKey === undefined ? {} : {
        modelCounts:priceCounts(Object.hasOwn(models, modelKey) ? [models[modelKey]] : [], allPricesZero, inputModalities)
      };
      const documentation = catalog[providerId].doc;
      return {...lookup, ...(apiHostname(documentation) ? {documentation} : {}), counts:priceCounts(listings, allPricesZero, inputModalities), ...scoped};
    }
    return lookup;
  });
  return {
    ...(tokenBudget ? {tokenBudget, capacityCounts, unknownLimitCounts, shortLimitCounts, fallbackCoverage:fallbackCoverage(leads)} : {}),
    ...(tokenBudget && hostMatches ? {hostnameOutageBounds:hostnameOutageBounds(leads)} : {}),
    ...(allPricesZero ? {allPricesZero:true} : {}),
    ...(includeIntegrated ? {includeIntegrated:true} : {}),
    ...(excludeDeprecated ? {excludeDeprecated:true} : {}),
    ...(inputModalities.length ? {inputModalities} : {}),
    ...(modelKey === undefined ? {} : {modelKey}),
    ...(lookups.length === 1 ? {lookup:lookups[0]} : {}),
    ...(lookups.length > 1 ? {lookups} : {}),
    catalogUrl, registrySha256, sha256,
    providers:Object.keys(catalog).length, modelListings, leads, ...(showUpdates ? {modelUpdateDates} : {}),
  };
}

function difference(left, right) {
  const indexed = new Map(right.map(lead => [lead.catalogProviderId, new Set(lead.models)]));
  return left.flatMap(lead => {
    const previous = indexed.get(lead.catalogProviderId);
    const models = lead.models.filter(model => !previous?.has(model));
    return models.length ? [{...lead, models}] : [];
  });
}

function compareSurveys(current, previous) {
  const {leads, modelUpdateDates, ...summary} = current;
  if (current.lookup || current.lookups) {
    const prior = new Map((previous.lookups ?? [previous.lookup]).map(row => [row.providerId, row]));
    const withPreviousValues = row => {
      const old = prior.get(row.providerId);
      if (Object.hasOwn(old, 'apiHostname') && Object.hasOwn(row, 'apiHostname') &&
          old.apiHostname !== row.apiHostname) {
        row = {...row, previousApiHostname:old.apiHostname};
      }
      if (current.modelKey === undefined) return row;
      if (JSON.stringify(old.modelBasePrices) !== JSON.stringify(row.modelBasePrices))
        row = {...row, previousModelBasePrices:old.modelBasePrices ?? null};
      if (JSON.stringify(old.modelInputs) !== JSON.stringify(row.modelInputs))
        row = {...row, previousModelInputs:old.modelInputs ?? null};
      if (!current.tokenBudget) return row;
      const before = old.modelLimits ?? null;
      const after = row.modelLimits ?? null;
      const changed = Boolean(before) !== Boolean(after) ||
        Object.keys(current.tokenBudget).some(field => before?.[field] !== after?.[field]);
      return changed ? {...row, previousModelLimits:before} : row;
    };
    if (current.lookup) summary.lookup = withPreviousValues(current.lookup);
    else summary.lookups = current.lookups.map(withPreviousValues);
  }
  let updated;
  if (modelUpdateDates) {
    const key = row => JSON.stringify([row.catalogProviderId,row.model]);
    const earlier = new Map(previous.modelUpdateDates.map(row => [key(row),row.date]));
    updated = [];
    for (const row of modelUpdateDates) {
      const before = earlier.get(key(row));
      if (before !== undefined && before !== row.date) {
        updated.push({catalogProviderId:row.catalogProviderId, model:row.model, before, after:row.date});
      }
    }
  }
  return {...summary, previousSha256:previous.sha256, previousRegistrySha256:previous.registrySha256,
    added:difference(leads, previous.leads), removed:difference(previous.leads, leads),
    ...(updated ? {updated} : {}),
  };
}

function summarize(report) {
  const {leads, modelUpdateDates, added, removed, updated, ...metadata} = report;
  const counts = groups => ({
    providers:groups.length,
    modelListings:groups.reduce((sum, group) => sum + group.models.length, 0),
  });
  if (leads) return {...metadata, leads:counts(leads)};
  return {...metadata, added:counts(added), removed:counts(removed),
    ...(updated ? {updatedModelListings:updated.length} : {})};
}

export async function* watchProviderLeads(args) {
  const {values} = parseArgs({args, options:{
    'model-key':{type:'string'}, 'token-budget':{type:'string'}, 'input-modality':{type:'string',multiple:true}, provider:{type:'string',multiple:true}, cycles:{type:'string'}, 'interval-seconds':{type:'string'},
    summary:{type:'boolean'}, 'show-model-updates':{type:'boolean'}, 'show-api-host':{type:'boolean'}, 'include-integrated':{type:'boolean'}, 'exclude-deprecated':{type:'boolean'}, 'all-prices-zero':{type:'boolean'},
  }});
  const integer = key => {
    const n = Number(values[key]);
    if (!/^\d+$/.test(values[key] ?? '') || !Number.isSafeInteger(n) || n < 1) {
      throw Error('--' + key + ' requires a positive safe integer.');
    }
    return n;
  };
  const cycles = integer('cycles');
  const interval = integer('interval-seconds');
  const filters = ['show-model-updates','show-api-host','include-integrated','exclude-deprecated','all-prices-zero'].filter(key => values[key]).map(key => '--' + key);
  if (values['model-key'] !== undefined) filters.push('--model-key=' + values['model-key']);
  if (values['token-budget'] !== undefined) filters.push('--token-budget=' + values['token-budget']);
  for (const type of values['input-modality'] ?? []) filters.push('--input-modality=' + type);
  for (const id of values.provider ?? []) filters.push('--provider=' + id);
  let previous;
  for (let cycle = 1; cycle <= cycles; cycle++) {
    const current = await surveyProviderLeads(filters);
    const report = previous ? compareSurveys(current,previous) : current;
    yield {cycle, ...(values.summary ? summarize(report) : report)};
    previous = current;
    if (cycle < cycles) {
      // Node timers have a signed 32-bit millisecond limit.
      for (let left = interval; left > 0; left -= 86400) {
        await new Promise(resolve => setTimeout(resolve,Math.min(left,86400)*1000));
      }
    }
  }
}

export async function surveyProviderLeads(args) {
  const {values, positionals} = parseArgs({
    args,
    options: {'model-key':{type:'string'}, 'token-budget':{type:'string'}, 'input-modality':{type:'string',multiple:true}, provider:{type:'string',multiple:true}, summary:{type:'boolean'}, 'show-model-updates':{type:'boolean'}, 'show-api-host':{type:'boolean'}, 'include-integrated':{type:'boolean'}, 'exclude-deprecated':{type:'boolean'}, 'all-prices-zero':{type:'boolean'}, 'expected-catalog-sha256':{type:'string'}, 'expected-previous-sha256':{type:'string'}, 'since-catalog':{type:'string'}, 'save-catalog':{type:'string'}},
    allowPositionals:true,
  });
  const modelKey = values['model-key'];
  if (modelKey !== undefined && !modelKey.trim()) throw Error('--model-key requires a nonempty catalog model key.');
  const tokenBudget = parseTokenBudget(values['token-budget']);
  const inputModalities = [...new Set(values['input-modality'])];
  if (inputModalities.some(type => !['text','image','audio','video','pdf'].includes(type))) {
    throw Error('--input-modality requires text, image, audio, video or pdf.');
  }
  const expectedSha256 = values['expected-catalog-sha256'];
  const previousSha256 = values['expected-previous-sha256'];
  const previousFile = values['since-catalog'];
  for (const flag of ['expected-catalog-sha256','expected-previous-sha256']) {
    const pin = values[flag];
    if (pin !== undefined && (pin.length !== 64 || /[^a-f0-9]/i.test(pin))) {
      throw Error('--' + flag + ' requires 64 hexadecimal characters.');
    }
  }
  if (previousSha256 !== undefined && !previousFile) throw Error('--expected-previous-sha256 requires --since-catalog.');
  const saveFile = values['save-catalog'];
  if (positionals.length > 1 || previousFile === '' || saveFile === '' || values.provider?.includes('')) {
    throw Error('Usage: node bench/survey-provider-leads.mjs [--model-key KEY] [--token-budget INPUT,OUTPUT] [--input-modality TYPE] [--provider ID] [--show-model-updates] [--show-api-host] [--include-integrated] [--exclude-deprecated] [--all-prices-zero] [--expected-catalog-sha256 HEX] [--since-catalog PREVIOUS.json [--expected-previous-sha256 HEX]] [--save-catalog NEW.json] [CURRENT.json]');
  }
  const registryBytes = await readFile(new URL('./providers.json',import.meta.url));
  const registrySha256 = createHash('sha256').update(registryBytes).digest('hex');
  const registry = JSON.parse(registryBytes.toString('utf8'));
  const known = new Set(registry.map(provider => provider.id));
  for (const provider of registry) if (provider.catalogId) known.add(provider.catalogId);
  let hostMatches;
  if (values['show-api-host']) {
    hostMatches = new Map();
    for (const {id,url} of registry) {
      const host = apiHostname(url);
      if (!host) continue;
      if (!hostMatches.has(host)) hostMatches.set(host,[]);
      hostMatches.get(host).push(id);
    }
  }
  let bytes;
  if (positionals.length) {
    bytes = await readFile(positionals[0]);
  } else {
    const response = await fetch(catalogUrl, {
      headers: {'User-Agent':'Minions-provider-research/0.3'},
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw Error('Models.dev catalog returned HTTP ' + response.status);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  const excludeDeprecated = values['exclude-deprecated'] === true;
  const providerIds = new Set(values.provider);
  const selection = {includeIntegrated:values['include-integrated'], registrySha256, allPricesZero:values['all-prices-zero'], known, excludeDeprecated, hostMatches, showUpdates:values['show-model-updates'], providerIds, inputModalities, tokenBudget, modelKey};
  const current = survey(bytes, selection, expectedSha256);
  let report = current;
  if (previousFile) {
    const previous = survey(await readFile(previousFile), selection, previousSha256, 'Previous');
    report = compareSurveys(current,previous);
  }
  if (saveFile) {
    // Publish complete bytes without overwriting a baseline from another scan.
    const scratch = await mkdtemp(join(dirname(saveFile), '.minions-catalog-'));
    try {
      const snapshot = join(scratch,'catalog');
      await writeFile(snapshot,bytes);
      await link(snapshot,saveFile);
    } finally {
      await rm(scratch,{recursive:true,force:true});
    }
  }
  return values.summary ? summarize(report) : report;
}

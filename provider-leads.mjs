import {readFile, writeFile, mkdtemp, link, rm} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';

const catalogUrl = 'https://models.dev/api.json';
function survey(bytes, known, excludeDeprecated) {
  const catalog = JSON.parse(bytes);
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!record(catalog) || !Object.keys(catalog).length) throw Error('Expected a nonempty provider catalog.');
  let modelListings = 0;
  const leads = [];
  for (const id of Object.keys(catalog).sort()) {
    const provider = catalog[id];
    if (!record(provider?.models)) throw Error('Missing model listings for ' + id);
    const models = [];
    for (const [key, model] of Object.entries(provider.models)) {
      if (!record(model)) throw Error('Invalid model listing for ' + JSON.stringify([id,key]));
      modelListings++;
      if (!known.has(id) && model.tool_call === true && model.cost?.input === 0 && model.cost?.output === 0 &&
          !(excludeDeprecated && model.status === 'deprecated')) models.push(key);
    }
    models.sort();
    if (models.length) leads.push({catalogProviderId:id, documentation:provider.doc ?? null, models});
  }
  return {
    catalogUrl, sha256:createHash('sha256').update(bytes).digest('hex'),
    providers:Object.keys(catalog).length, modelListings, leads,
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

export async function surveyProviderLeads(args) {
  const {values, positionals} = parseArgs({
    args,
    options: {'exclude-deprecated':{type:'boolean'}, 'since-catalog':{type:'string'}, 'save-catalog':{type:'string'}},
    allowPositionals:true,
  });
  const previousFile = values['since-catalog'];
  const saveFile = values['save-catalog'];
  if (positionals.length > 1 || previousFile === '' || saveFile === '') {
    throw Error('Usage: node bench/survey-provider-leads.mjs [--exclude-deprecated] [--since-catalog PREVIOUS.json] [--save-catalog NEW.json] [CURRENT.json]');
  }
  const registry = JSON.parse(await readFile(new URL('./providers.json',import.meta.url),'utf8'));
  const known = new Set(registry.map(provider => provider.id));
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
  const current = survey(bytes, known, excludeDeprecated);
  let report = current;
  if (previousFile) {
    const previous = survey(await readFile(previousFile), known, excludeDeprecated);
    const {leads, ...summary} = current;
    report = {...summary, previousSha256:previous.sha256,
      added:difference(leads, previous.leads), removed:difference(previous.leads, leads),
    };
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
  return report;
}

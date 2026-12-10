import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';

try {
  const {values, positionals} = parseArgs({
    options: {'model-key':{type:'string'}, 'expected-catalog-sha256':{type:'string'}},
    allowPositionals:true,
  });
  if (positionals.length !== 2) throw Error('Usage: node bench/export-provider-price-audit.mjs [--model-key KEY] [--expected-catalog-sha256 HEX] CATALOG.json PROVIDER_ID');
  const [file, provider] = positionals;
  const pin = values['expected-catalog-sha256'];
  if (pin !== undefined && (pin.length !== 64 || /[^a-f0-9]/i.test(pin))) throw Error('Expected 64 hexadecimal characters for the catalog SHA-256.');
  const bytes = await readFile(file);
  if (pin !== undefined && createHash('sha256').update(bytes).digest('hex') !== pin.toLowerCase()) throw Error('Current catalog SHA-256 differs from the expected digest.');
  const catalog = JSON.parse(bytes);
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) throw Error('Expected a provider catalog object.');
  if (!Object.hasOwn(catalog,provider)) throw Error('Unknown catalog provider: ' + provider);
  const models = catalog[provider]?.models;
  if (!models || typeof models !== 'object' || Array.isArray(models)) throw Error('Missing model listings for ' + provider);
  const modelKey = values['model-key'];
  if (modelKey !== undefined && !Object.hasOwn(models,modelKey)) {
    throw Error('Unknown catalog model key: ' + JSON.stringify([provider,modelKey]));
  }
  const keys = modelKey === undefined ? Object.keys(models) : [modelKey];
  const rows = keys.map(key => {
    const model = models[key];
    if (!model || typeof model !== 'object' || Array.isArray(model)) throw Error('Invalid model listing for ' + JSON.stringify([provider,key]));
    return [key,model.tool_call,model.cost];
  });
  console.log(JSON.stringify([provider,rows]));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

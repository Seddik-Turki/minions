import {mkdir,readFile,readdir,writeFile,rename,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isIPv4} from 'node:net';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';

const catalogUrl='https://openrouter.ai/api/v1/models';
const routes=JSON.parse(await readFile(new URL('./routes.json',import.meta.url),'utf8'));
// Sample distinct hosted platforms so a clean profile can research actual model names.
export function scoutModelExamples() {
  const platforms=new Set(), models=new Set();
  for(const route of routes) {
    if (typeof route.model!=='string' || ['ollama','lmstudio','llamacpp'].includes(route.platform)) continue;
    const name=route.model.split('/').at(-1).replace(/:free$/, '');
    if(!name || platforms.has(route.platform) || models.has(name)) continue;
    platforms.add(route.platform);
    models.add(name);
    if(models.size===3) break;
  }
  return [...models];
}

const curatedProviders=JSON.parse(await readFile(new URL('./providers.json',import.meta.url),'utf8'));

const plainObject=value=>value!==null && typeof value==='object' && !Array.isArray(value);
// Tool support is proven only by an actual array that contains the exact string 'tools'. A string such as
// "no_tools" would match String.prototype.includes, so it is not accepted.
const supportsTools=row=>Array.isArray(row.supported_parameters) && row.supported_parameters.includes('tools');
function toolChoiceMetadata(endpoint) {
  const modes=endpoint.supports_tool_choice;
  return {parameterListed:endpoint.supported_parameters.includes('tool_choice'),
    modes:Object.fromEntries(['auto','none','required','function'].map(mode=>
      [mode,plainObject(modes) && typeof modes[mode]==='boolean' ? modes[mode] : null]))};
}
function freeInference(pricing) {
  const zero=value=>value===0 || (typeof value==='string' && /^0(?:\.0+)?$/.test(value));
  return plainObject(pricing) && zero(pricing.prompt) && zero(pricing.completion) &&
    Object.entries(pricing).every(([key,value])=>key==='discount' || value==null || zero(value));
}

export async function catalogJson(response) {
  // JSON.parse represents sufficiently small nonzero decimals as 0. Keep them ineligible
  // for exact-zero prices without changing the types of other catalog fields.
  return JSON.parse(await response.text(), (_key, value, context) =>
    value === 0 && !/^-?0(?:\.0+)?(?:e[+-]?\d+)?$/i.test(context.source) ? NaN : value);
}

async function metadata(url,signal) {
  const timeout=AbortSignal.timeout(10000);
  const response=await fetch(url,{redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
  if(!response.ok) throw Error('Catalog HTTP '+response.status);
  return (await catalogJson(response)).data;
}

// An exact OpenRouter free-variant ID (publisher/model:free). The worker accepts such an ID as onlyRoute and
// selects it only after a live check; the provider dossier shows the same IDs. No g flag: test() stays stateless.
export const openRouterFreeModelId=/^[\w.-]+\/[\w.-]+:free$/;
export async function discoverOpenRouter(onlyModel,signal,vision=false) {
  const inventory=await metadata(catalogUrl,signal);
  if(!Array.isArray(inventory)) throw Error('Expected a model catalog');
  // A malformed row is skipped on its own; its healthy siblings stay eligible.
  const freeTools=inventory.filter(m=>plainObject(m) && typeof m.id==='string' && (onlyModel===undefined || m.id===onlyModel) &&
    openRouterFreeModelId.test(m.id) && supportsTools(m) && freeInference(m.pricing));
  const candidates=vision ? freeTools.filter(m=>modalityList(m.architecture?.input_modalities).includes('image')) : freeTools;
  const models=[],lookupErrors=[];
  async function inspect(model) {
    try {
      const url=catalogUrl+'/'+model.id+'/endpoints';
      const detail=await metadata(url,signal);
      if(!Array.isArray(detail?.endpoints)) throw Error('Expected endpoint list');
      if(Object.hasOwn(detail,'id') && detail.id!==model.id) throw Error('Endpoint catalog returned a different model ID');
      // Malformed endpoint rows are skipped without failing the model's healthy endpoints.
      const endpoints=detail.endpoints.filter(e=>plainObject(e) && (!Object.hasOwn(e,'model_id') || e.model_id===model.id) &&
        supportsTools(e) && freeInference(e.pricing));
      if(endpoints.length) models.push({model:model.id,route:routes.find(r=>r.platform==='openrouter' && r.model===model.id)?.id??null,
        // Lowercase, de-duplicated and sorted; [] when the catalog publishes no list (unknown, not "text only").
        inputModalities:modalityList(model.architecture?.input_modalities),contextLength:contextLimit(model.context_length),
        endpointLimits:endpoints.map(e=>({provider:typeof e.provider_name==='string' ? e.provider_name : null,
          toolChoice:toolChoiceMetadata(e),
          contextLength:contextLimit(e.context_length),maxPromptTokens:contextLimit(e.max_prompt_tokens),
          maxCompletionTokens:contextLimit(e.max_completion_tokens)})),
        providers:[...new Set(endpoints.map(e=>typeof e.provider_name==='string' ? e.provider_name.trim() : '').filter(Boolean))],source:url});
    } catch(error) { lookupErrors.push({model:model.id,error:error.message}); }
  }
  for(let start=0;start<candidates.length;start+=3) await Promise.all(candidates.slice(start,start+3).map(inspect));
  models.sort((a,b)=>a.model.localeCompare(b.model));
  lookupErrors.sort((a,b)=>a.model.localeCompare(b.model));
  let exclusionReason;
  if (onlyModel && !models.length) {
    const listings = inventory.filter(row => plainObject(row) && row.id === onlyModel);
    if (lookupErrors.length) exclusionReason = 'Endpoint lookup failed: ' + lookupErrors[0].error;
    else if (!listings.length) exclusionReason = 'The exact model ID is absent from the OpenRouter catalog.';
    else if (!listings.some(supportsTools)) exclusionReason = 'The catalog does not advertise tool calling for this model.';
    else if (!freeTools.length) exclusionReason = 'Zero inference pricing is unconfirmed for the tool-capable catalog listing.';
    else if (!candidates.length) exclusionReason = 'The free catalog listing does not advertise image input.';
    else exclusionReason = 'No published free tool-capable endpoint found for this model.';
  }
  return {observedAt:new Date().toISOString(),source:catalogUrl,...(vision ? {inputModality:'image'} : {}),...(onlyModel ? {requestedModel:onlyModel} : {}),...(exclusionReason ? {exclusionReason} : {}),catalogCandidates:candidates.length,models,lookupErrors};
}
// Compare only explicit OpenRouter free variants. A failed endpoint lookup leaves the
// model unresolved even when models.dev lists it with zero pricing.
export function compareOpenRouterCatalogs(inventory, directory) {
  const listed = new Set(directory.models.filter(row => row.provider === 'openrouter' &&
    (!inventory.inputModality || row.inputModalities?.includes(inventory.inputModality)) &&
    openRouterFreeModelId.test(row.model) && (!inventory.requestedModel || row.model === inventory.requestedModel)).map(row => row.model));
  const checked = new Set(inventory.models.map(row => row.model));
  const unresolved = new Set(inventory.lookupErrors.map(row => row.model));
  return {
    directorySource: directory.source, directoryObservedAt: directory.observedAt,
    both: [...checked].filter(id => listed.has(id)).sort(),
    endpointOnly: [...checked].filter(id => !listed.has(id)).sort(),
    directoryOnly: [...listed].filter(id => !checked.has(id) && !unresolved.has(id)).sort(),
    unresolved: [...unresolved].sort(),
  };
}

export function checkEndpointBudget(model, endpoint, prompt, output) {
  const exceeded=[], unknown=[];
  for(const [field,limit,tooLarge] of [
    ...(model ? [['modelContext',model.contextLength,n=>prompt>n-output]] : []),
    ['endpointContext',endpoint.contextLength,n=>prompt>n-output],
    ...(model ? [['prompt',endpoint.maxPromptTokens,n=>prompt>n]] : []),
    ['completion',endpoint.maxCompletionTokens,n=>output>n],
  ]) {
    if(limit==null) unknown.push(field);
    else if(tooLarge(limit)) exceeded.push(field);
  }
  return {status:exceeded.length?'exceeds':unknown.length?'unknown':'withinPublishedLimits',exceeded,unknown};
}

export async function openRouterDiscoveryReport(options = {}, signal) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw Error('Discovery arguments must be an object');
  const unknown = Object.keys(options).find(key=>!['compare','model','promptTokens','outputTokens','summary','vision'].includes(key));
  if (unknown !== undefined) throw Error('Unknown OpenRouter discovery field: '+unknown);
  const {compare = false, summary = false, vision = false, model, promptTokens, outputTokens} = options;
  if (typeof vision !== 'boolean') throw Error('vision must be a boolean');
  if (typeof summary !== 'boolean') throw Error('summary must be a boolean');
  if (typeof compare !== 'boolean') throw Error('compare must be a boolean');
  if (model !== undefined && (typeof model !== 'string' || !openRouterFreeModelId.test(model))) {
    throw Error('model must be an exact OpenRouter publisher/model:free ID');
  }
  const checkBudget=promptTokens!==undefined || outputTokens!==undefined;
  if(checkBudget && ![promptTokens,outputTokens].every(n=>Number.isSafeInteger(n) && n>0)) {
    throw Error('Supply both promptTokens and outputTokens as positive safe integers');
  }
  const discovery=discoverOpenRouter(model,signal,vision).then(inventory=>{
    if(checkBudget) {
      inventory.requestBudget={promptTokens,outputTokens};
      inventory.endpointBudgetCounts={withinPublishedLimits:0,exceeds:0,unknown:0};
      for(const row of inventory.models) for(const endpoint of row.endpointLimits) {
        endpoint.budgetCheck=checkEndpointBudget(row,endpoint,promptTokens,outputTokens);
        inventory.endpointBudgetCounts[endpoint.budgetCheck.status]++;
      }
    }
    if (summary) {
      inventory.models=inventory.models.map(({model,route,providers,endpointLimits})=>{
        if (!checkBudget) return {model,route,providers};
        const matchingProviders=new Set(), missing=new Set();
        const exceededLimitCounts={};
        let matchingEndpointCount=0, exceeds=0, unknown=0;
        for (const {provider,budgetCheck} of endpointLimits) {
          if (budgetCheck.status==='withinPublishedLimits') {
            matchingEndpointCount++;
            if (provider?.trim()) matchingProviders.add(provider.trim());
          } else if (budgetCheck.status==='exceeds') {
            exceeds++;
            for (const field of budgetCheck.exceeded) exceededLimitCounts[field]=(exceededLimitCounts[field] ?? 0)+1;
          } else {
            unknown++;
            for (const field of budgetCheck.unknown) missing.add(field);
          }
        }
        return {model,route,withinPublishedLimits:[...matchingProviders],matchingEndpointCount,exceeds,unknown,exceededLimitCounts,missingLimits:[...missing].sort()};
      });
    }
    return inventory;
  });
  if (!compare) return discovery;
  const [primary, directory] = await Promise.allSettled([discovery, advertisedFreeModels()]);
  if (primary.status === 'rejected') throw primary.reason;
  const inventory = primary.value;
  if (directory.status === 'rejected') {
    return {...inventory, comparison: null, comparisonError: directory.reason.message};
  }
  return {...inventory, comparison: compareOpenRouterCatalogs(inventory, directory.value)};
}

// Match the product identifier exactly: some vendors offer both paid and free products.
const subscriptionSources=new Map([
  ['opencode-go','https://opencode.ai/docs/console/go/'],
  ['alibaba-coding-plan','https://www.alibabacloud.com/help/en/model-studio/coding-plan-faq'],
  ['zai-coding-plan','https://docs.z.ai/devpack/overview']
]);
function describeAccess(entry) {
  let access='unverified',accessSource=null;
  if(subscriptionSources.has(entry.provider)) {
    access='paid_subscription';
    accessSource=subscriptionSources.get(entry.provider);
  } else if(entry.provider==='lmstudio') {
    access='local_runtime';
    accessSource='https://lmstudio.ai/docs/developer/core/server';
  } else if(entry.provider==='openrouter' && openRouterFreeModelId.test(entry.model)) {
    access='free_variant';
    accessSource='https://openrouter.ai/docs/api_reference/limits';
  }
  return {...entry,access,accessSource};
}
function classifySnapshot(report) {
  const result={...report};
  for(const field of ['models','added','removed']) {
    if(Array.isArray(report[field])) result[field]=report[field].map(describeAccess);
  }
  return result;
}
export function accessCounts(models) {
  const counts={free_variant:0,local_runtime:0,paid_subscription:0,unverified:0};
  for(const model of models) counts[model.access]++;
  return counts;
}
// Advertised limits in a stable form, so an unchanged catalog compares equal from one refresh to the next.
const contextLimit=value=>Number.isSafeInteger(value) && value>0 ? value : null;
const modalityList=value=>Array.isArray(value) ? [...new Set(value.filter(m=>typeof m==='string' && m).map(m=>m.toLowerCase()))].sort() : [];
// Fields whose change matters to someone choosing a model, besides it appearing or disappearing.
const trackedFields=['contextLength','inputModalities','docs','loopbackApi'];
const normalized={contextLength:contextLimit,inputModalities:modalityList,docs:value=>typeof value==='string' ? value : null,
  loopbackApi:value=>typeof value==='boolean' ? value : null};
// Rows whose tracked fields differ between two snapshots of the same provider/model. A field is compared only
// when the earlier snapshot recorded it: a snapshot saved before a field was tracked yields no change for it.
export function catalogChanges(previous,current) {
  const key=m=>JSON.stringify([m.provider,m.model]);
  const before=new Map(previous.map(m=>[key(m),m]));
  const changed=[];
  for(const model of current) {
    const old=before.get(key(model));
    if(!old) continue;
    const changes={};
    for(const field of trackedFields) {
      if(!Object.hasOwn(old,field)) continue;
      const from=normalized[field](old[field]),to=normalized[field](model[field]);
      if(JSON.stringify(from)!==JSON.stringify(to)) changes[field]={from,to};
    }
    if(Object.keys(changes).length) changed.push({provider:model.provider,model:model.model,changes});
  }
  return changed;
}
// The whole envelope must be well formed before any diff is derived: a malformed provider or model record could
// otherwise make tracked models look removed. Empty model maps and well-formed non-free models are legitimate.
// Messages give positions only, never payload text.
const identity=value=>typeof value==='string' && value.trim()!=='';
function validateCatalog(catalog) {
  const fail=detail=>{throw Error('Provider catalog has an unexpected format: '+detail);};
  if(!plainObject(catalog)) fail('expected an object of providers');
  const providers=Object.values(catalog);
  if(!providers.length) fail('no providers');
  providers.forEach((p,i)=>{
    if(!plainObject(p)) fail(`provider ${i+1} is not an object`);
    if(!identity(p.id)) fail(`provider ${i+1} has no valid id`);
    if(!plainObject(p.models)) fail(`provider ${i+1} has no model map`);
    Object.values(p.models).forEach((m,j)=>{
      if(!plainObject(m)) fail(`provider ${i+1} model ${j+1} is not an object`);
      if(!identity(m.id)) fail(`provider ${i+1} model ${j+1} has no valid id`);
    });
  });
}
// A price set is free only with explicit numeric zero input and output, and every other charge it lists also a
// numeric zero. The base price set may add context-tiered prices, in the shape models.dev publishes
// (tiers:[{...zero prices, tier:{type:"context",size:<positive integer>}}]), or the legacy context_over_200k object.
// Anything malformed, unknown or nonzero, at any level, means not free.
function zeroPrices(prices,allowNested) {
  if(!plainObject(prices) || prices.input!==0 || prices.output!==0) return false;
  for(const [key,value] of Object.entries(prices)) {
    if(key==='context_over_200k') {
      if(!allowNested || !zeroPrices(value,false)) return false;
    }
    else if(key==='tiers') {
      if(!allowNested || !Array.isArray(value) || !value.every(zeroTier)) return false;
    } else if(key==='tier' || value!==0) return false;
  }
  return true;
}
function zeroTier(entry) {
  if(!plainObject(entry)) return false;
  const {tier,...prices}=entry;
  return plainObject(tier) && Object.keys(tier).every(key=>key==='type' || key==='size') &&
    tier.type==='context' && Number.isSafeInteger(tier.size) && tier.size>0 && zeroPrices(prices,false);
}
const zeroCost=cost=>zeroPrices(cost,true);
function hasLoopbackApi(api) {
  if (typeof api !== 'string' || !URL.canParse(api)) return null;
  const url = new URL(api);
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  const host = url.hostname.replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' ||
    (isIPv4(host) && host.startsWith('127.'));
}

export async function advertisedFreeModels() {
  const source='https://models.dev/api.json';
  const response=await fetch(source,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok) throw Error('Provider catalog returned HTTP '+response.status);
  let catalog;
  try { catalog=await catalogJson(response); }
  catch(error) {
    if(error instanceof SyntaxError) throw Error('Provider catalog has an unexpected format: invalid JSON');
    throw error;
  }
  validateCatalog(catalog);
  const models=[];
  for(const p of Object.values(catalog)) {
    const loopbackApi = hasLoopbackApi(p.api);
    for(const model of Object.values(p.models)) {
      if(model.tool_call!==true || !zeroCost(model.cost)) continue;
      models.push({provider:p.id,model:model.id,docs:typeof p.doc==='string' && p.doc.startsWith('https://')?p.doc:null,
        loopbackApi,
        contextLength:contextLimit(model.limit?.context),inputModalities:modalityList(model.modalities?.input)});
    }
  }
  // One row per provider/model (the catalog keys models by name, and two keys could share an id).
  const unique=[...new Map(models.map(m=>[JSON.stringify([m.provider,m.model]),m])).values()];
  return classifySnapshot({observedAt:new Date().toISOString(),source,models:unique.sort((a,b)=>a.provider.localeCompare(b.provider)||a.model.localeCompare(b.model))});
}

let refreshing;
// offline: the saved snapshot only (stale when older than a day), or null when there is none; never a request.
export async function providerInventory({force=false,offline=false}={}) {
  const directory=join(homedir(),'.free-sidekick');
  const file=join(directory,'free-model-candidates.json');
  let cached;
  try {
    const parsed=JSON.parse(await readFile(file,'utf8'));
    if(Array.isArray(parsed.models) && Number.isFinite(Date.parse(parsed.observedAt))) cached=classifySnapshot(parsed);
  } catch(error) {if(error.code!=='ENOENT' && !(error instanceof SyntaxError)) throw error;}
  const age=Date.now()-Date.parse(cached?.observedAt);
  const fresh=age>=0 && age<86400000;
  if(offline) return cached?{report:cached,file,stale:!fresh}:null;
  if(!force && fresh) return {report:cached,file,stale:false};
  if(!refreshing) {
    refreshing=(async()=>{
      const report=await advertisedFreeModels();
      const key=m=>JSON.stringify([m.provider,m.model]);
      report.previousObservedAt=cached?.observedAt??null;
      const previous=cached?.models??[];
      const oldIds=new Set(previous.map(key)),currentIds=new Set(report.models.map(key));
      report.added=report.models.filter(m=>!oldIds.has(key(m)));
      report.removed=previous.filter(m=>!currentIds.has(key(m)));
      report.changed=catalogChanges(previous,report.models);
      await mkdir(directory,{recursive:true});
      const temp=file+'.'+randomUUID()+'.tmp';
      try {await writeFile(temp,JSON.stringify(report)+'\n');await rename(temp,file);}
      finally {await rm(temp,{force:true});}
      return {report,file,stale:false};
    })().finally(()=>{refreshing=undefined;});
  }
  try {return await refreshing;}
  catch(error) {if(!force && cached) return {report:cached,file,stale:true};throw error;}
}

function curatedProvider(id) {
  return curatedProviders.find(p=>p.id===id)??curatedProviders.find(p=>p.catalogId===id)??null;
}

export async function providerSummary({vision=false,offline=false}={}) {
  const inventory=await providerInventory({offline});
  if(!inventory) throw Error('No readable saved provider catalog. Run providers refresh first.');
  const {report,stale}=inventory;
  const providers=new Map();
  let unknownModalityModels=0;
  const counts=accessCounts([]);
  for(const m of report.models) {
    if(vision) {
      if(m.access==='paid_subscription' || m.access==='local_runtime' || m.loopbackApi === true) continue;
      if(!Array.isArray(m.inputModalities) || !m.inputModalities.length) {
        unknownModalityModels++;
        continue;
      }
      if(!m.inputModalities.includes('image')) continue;
    }
    counts[m.access]++;
    let p=providers.get(m.provider);
    if(!p) {
      const platform=curatedProvider(m.provider)?.id??(routes.some(r=>r.platform===m.provider)?m.provider:null);
      p={provider:m.provider,docs:m.docs,platform,namedRouteMatches:0,candidates:0,byAccess:{}};
      if(vision) { p.models=[]; p.namedVisionRoutes=[]; p.namedVisionRouteMatches=0; p.unknownApiLocationModels=0; }
      providers.set(m.provider,p);
    }
    const matchingRoutes=p.platform ? routes.filter(r=>r.platform===p.platform && r.model===m.model) : [];
    if(matchingRoutes.length) p.namedRouteMatches++;
    if(vision) {
      const visionRoutes=matchingRoutes.filter(r=>r.capabilities?.includes('vision'));
      if(visionRoutes.length) p.namedVisionRouteMatches++;
      for(const r of visionRoutes) p.namedVisionRoutes.push({model:m.model,route:r.id});
      p.models.push(m.model);
      if(!matchingRoutes.length && m.access==='free_variant') {
        (p.exactIdCandidates??=[]).push(m.model);
      }
      if(m.loopbackApi !== false) p.unknownApiLocationModels++;
    }
    if(m.loopbackApi === true) p.loopbackApiCandidates=(p.loopbackApiCandidates??0)+1;
    p.candidates++;
    p.byAccess[m.access]=(p.byAccess[m.access]??0)+1;
  }
  const summary={source:report.source,observedAt:report.observedAt,stale,byAccess:counts,providers:[...providers.values()]};
  if(vision) {
    const matched=new Set(summary.providers.flatMap(p=>p.namedVisionRoutes.map(r=>r.route)));
    const namedRoutesOutsideShortlist=routes.filter(r=>r.capabilities?.includes('vision') && r.tier!=='local' && !matched.has(r.id))
      .map(r=>({platform:r.platform,model:r.model,route:r.id,tier:r.tier}));
    return {...summary,inputModality:'image',unknownModalityModels,namedRoutesOutsideShortlist,
      unknownApiLocationModels:summary.providers.reduce((n,p)=>n+p.unknownApiLocationModels,0)};
  }
  return {...summary,
    addedSincePreviousRefresh:report.added?.length??null,removedSincePreviousRefresh:report.removed?.length??null,
    changedSincePreviousRefresh:report.changed?.length??null};
}
// The last saved snapshot and its change rows, read from disk only: no refresh and no network request.
export async function savedProviderChanges() {
  const file=join(homedir(),'.free-sidekick','free-model-candidates.json');
  let saved;
  try { saved=JSON.parse(await readFile(file,'utf8')); }
  // Missing or unreadable is treated as no snapshot, as providerInventory does.
  catch(error) { if(error.code==='ENOENT' || error instanceof SyntaxError) return null; throw error; }
  if(!Array.isArray(saved?.models) || !Number.isFinite(Date.parse(saved.observedAt))) return null;
  const report=classifySnapshot(saved);
  return {source:report.source,observedAt:report.observedAt,file,
    ...(Object.hasOwn(report,'previousObservedAt')?{previousObservedAt:report.previousObservedAt}:{}),
    added:report.added??null,removed:report.removed??null,changed:report.changed??null};
}

// ---------- Provider dossier (providers inspect <id>) ----------
// Public facts for a parent researching one provider: curated setup and routes, plus what the public catalog
// advertises. It reads no keys, settings or history, contacts nothing but the existing public catalog, and enables nothing.
export const validProviderId=id=>typeof id==='string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id);
const dossierModelLimit=25;
// The step the user would take to enable a curated provider; shown, never run.
function enableStep(p) {
  if(p.cli) return 'free-sidekick connect '+p.id;
  if(p.anonymous) return p.optInEnv?'Set '+p.optInEnv+'=1 to opt in (keyless).':null;
  if(p.keyEnv) return p.keySetupCommand ?? ('free-sidekick keys set '+p.id+(p.accountEnv?' --account <id>':''));
  return null;
}
// Saved public research for providers Minions does not support. Static facts with the date they were read: an
// inspection repeats no request, and nothing here shows the offer is still published, eligible or usable today.
const savedResearch={
  'vercel-ai-gateway':{
    checkedAt:'2026-12-02',
    findings:[
      {claim:'Vercel publishes a filtered list of models eligible for its free credit. Check eligibility separately from support for tools.',
        source:'https://vercel.com/ai-gateway/models?freeTier=true'},
      {claim:'The gateway supports tool calling on compatible models.',
        source:'https://vercel.com/docs/ai-gateway/inputs-and-tools/tool-use'},
      {claim:'Per-model free-tier rate limits return HTTP 429. Buying gateway credits changes the team to paid usage. BYOK requires the paid tier.',
        source:'https://vercel.com/docs/ai-gateway/pricing'}
    ],
    unknown:['Current team tier and remaining credit','Response after monthly free credit exhaustion on a free-only team','Observed tool execution through Minions'],
    caution:'The public models API lists the wider catalog. A tool-use tag alone does not establish eligibility for the monthly credit.'
  },
  siliconflow:{
    checkedAt:'2026-12-02',
    model:'THUDM/GLM-4-9B-0414',
    findings:[
      {claim:'The China model card lists free input and output, function calling, a 32,768-token context and the https://api.siliconflow.cn/v1 endpoint.',
        source:'https://www.siliconflow.cn/models/THUDM%2FGLM-4-9B-0414'},
      {claim:'The DeepSeek-R1-0528-Qwen3-8B China model card lists free tokens and marks tool calling unsupported.',
        source:'https://www.siliconflow.cn/models/deepseek-ai%2FDeepSeek-R1-0528-Qwen3-8B'},
      {claim:'The international pricing page advertises a one-time signup credit and usage-based billing.',
        source:'https://www.siliconflow.com/pricing'}
    ],
    unknown:['Account eligibility and quota on the China endpoint','Data retention and training terms','Observed tool execution through Minions'],
    caution:'Verify terms for the exact endpoint and model before requesting a key or sharing task data.'
  },
  zenmux:{
    checkedAt:'2026-11-28',
    model:'z-ai/glm-4.6v-flash-free',
    findings:[
      {claim:'The model page advertises the model as free and rate-limited, with native function calling.',
        source:'https://zenmux.ai/z-ai/glm-4.6v-flash-free'},
      {claim:'Rate limits can trigger fallback to other models. A request-level fallback setting takes precedence over the console default. When both are unset, a failed request returns an error.',
        source:'https://zenmux.ai/docs/guide/advanced/fallback'},
      {claim:'The Free Builder subscription covers Studio Chat only. API access via a pay-as-you-go key has separate eligibility.',
        source:'https://zenmux.ai/docs/guide/subscription.html'},
      {claim:'The API rejects overdue accounts even on free tiers. Some models also require a positive balance.',
        source:'https://zenmux.ai/docs/guide/advanced/error-codes.html'},
      {claim:'Costs are documented per provider, and per-request activity cost can be inspected.',
        source:'https://docs.zenmux.ai/about/pricing-and-cost.html'}
    ],
    unknown:['Eligibility of a zero-balance pay-as-you-go key for this exact model','Actual quotas on a given key','Observed tool execution through Minions','The account\'s current fallback settings'],
    caution:'Recheck the dated sources before a probe. A configured fallback could move work to a paid model.'
  }
};
// Index the public research shipped with Minions. Looking up an account is unnecessary here.
export function providerResearchIndex() {
  const ids=new Set([...Object.keys(savedResearch), ...curatedProviders.filter(p=>p.researchOnly).map(p=>p.id)]);
  return [...ids].sort().map(id=>{
    const curated=curatedProvider(id);
    return {id,checkedAt:curated?.termsCheckedAt ?? savedResearch[id]?.checkedAt,
      summary:curated?.freeTier ?? savedResearch[id].findings[0].claim,
      ...(curated?.catalogId && curated.catalogId!==id && {catalogId:curated.catalogId}),
      ...(curated?.minionsHarnessProbe && {harnessTrialModel:curated.minionsHarnessProbe.model}),
      dossierUri:'sidekick://providers/research/'+id};
  });
}
// ---------- Local provider research notes ----------
// Dated public findings recorded by an operator or agent, kept per provider under ~/.free-sidekick. Each finding is
// one immutable file named by the hash of its content and published with a rename, so an identical retry is a
// no-op, distinct concurrent saves never overwrite each other, and a reader never sees half a file. Notes are
// shown in dossiers only: they never change support, activation, pricing, ranking or network use.
const researchRoot=()=>join(homedir(),'.free-sidekick','provider-research');
// Hashed folder names: provider IDs may end in "." or match a reserved Windows device name.
const researchDir=id=>join(researchRoot(),createHash('sha256').update(id).digest('hex').slice(0,32));
const RESEARCH_SHOWN=10;
const findingFile=/^[0-9a-f]{64}\.json$/;
export function realDate(value) {
  if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10)===value;
}
export function researchSource(value) {
  if(typeof value!=='string' || value.length>2000 || /[?#\s]/.test(value)) return null;
  let url;
  try { url=new URL(value); } catch { return null; }
  if(url.protocol!=='https:' || url.username || url.password || url.search || url.hash || !url.hostname) return null;
  return url.href;
}
const validClaim=value=>typeof value==='string' && value.trim()!=='' && value.length<=500 && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(value);
const offerTypes=new Set(['renewable','trial','paused_or_ended','paid','unknown']);
const findingHash=(id,finding)=>createHash('sha256').update(JSON.stringify([id,finding.source,finding.checkedAt,finding.claim,...(finding.discoverySource ? [finding.discoverySource] : []),...(finding.offer ? [{offer:finding.offer}] : []),...(finding.scheduledEnd ? [{scheduledEnd:finding.scheduledEnd}] : []),...(finding.offerId ? [{offerId:finding.offerId}] : [])])).digest('hex');

export async function saveProviderFinding(id,{source,discoverySource,checkedAt,claim,offer,scheduledEnd,offerId}={}) {
  if(!validProviderId(id)) throw Error('Provider IDs are lowercase letters, digits, ".", "_" or "-".');
  const href=researchSource(source);
  if(!href) throw Error('source must be an https URL without credentials, query or fragment');
  if(!realDate(checkedAt)) throw Error('checkedAt must be a real date in YYYY-MM-DD form');
  if(!validClaim(claim)) throw Error('claim must be one nonempty line of at most 500 characters');
  const discoveryHref=researchSource(discoverySource);
  if(discoverySource!==undefined && !discoveryHref) throw Error('discovery source must be an https URL without credentials, query or fragment');
  if(offer!==undefined && !offerTypes.has(offer)) throw Error('offer must be one of '+[...offerTypes].join(', '));
  if(offerId!==undefined && (!offer || !validProviderId(offerId))) throw Error('offer ID requires an offer type and a lowercase ID of up to 64 characters');
  if(scheduledEnd!==undefined && (!offer || !realDate(scheduledEnd))) throw Error('scheduled end requires an offer type and a real date in YYYY-MM-DD form');
  const finding={...(offer && {offer}),...(offerId && {offerId}),...(scheduledEnd && {scheduledEnd}),source:href,checkedAt,claim:claim.trim(),...(discoveryHref && {discoverySource:discoveryHref})};
  const dir=researchDir(id);
  const file=join(dir,findingHash(id,finding)+'.json');
  await mkdir(dir,{recursive:true});
  const contents=JSON.stringify({provider:id,...finding})+'\n';
  let saved=true;
  try { saved=(await readFile(file,'utf8'))!==contents; }
  catch(error) { if(error.code!=='ENOENT') throw error; }
  if(saved) {
    const temp=file+'.'+randomUUID()+'.tmp';
    try {
      await writeFile(temp,contents,{flag:'wx'});
      await rename(temp,file); // same content either way, so a concurrent identical save may win harmlessly
    } finally { await rm(temp,{force:true}); }
  }
  const result={provider:id,finding,saved};
  if(checkedAt>new Date().toISOString().slice(0,10)) {
    result.visibilityNote='This finding becomes eligible for current provider reports on '+checkedAt+' UTC. Use --checked-at for the observation date and --scheduled-end for a future offer deadline.';
  }
  return result;
}

// Newest first by checkedAt. Unreadable, partial, foreign or tampered files are skipped.
async function localResearch(dir,expectedId,asOf) {
  let provider=expectedId;
  let names;
  try { names=await readdir(dir); } catch { return null; }
  const findings=[];
  for(const name of names) {
    if(!findingFile.test(name)) continue;
    try {
      const row=JSON.parse(await readFile(join(dir,name),'utf8'));
      const finding={source:row?.source,checkedAt:row?.checkedAt,claim:row?.claim};
      if(!validProviderId(row?.provider) || (provider && row.provider!==provider) || researchDir(row.provider)!==dir || researchSource(finding.source)!==finding.source || !realDate(finding.checkedAt) || !validClaim(finding.claim)) continue;
      if(asOf && finding.checkedAt>asOf) continue;
      if(Object.hasOwn(row,'offer')) {
        if(!offerTypes.has(row.offer)) continue;
        finding.offer=row.offer;
      }
      if(Object.hasOwn(row,'offerId')) {
        if(!finding.offer || !validProviderId(row.offerId)) continue;
        finding.offerId=row.offerId;
      }
      if(Object.hasOwn(row,'scheduledEnd')) {
        if(!finding.offer || !realDate(row.scheduledEnd)) continue;
        finding.scheduledEnd=row.scheduledEnd;
      }
      if(Object.hasOwn(row,'discoverySource')) {
        const href=researchSource(row.discoverySource);
        if(!href || href!==row.discoverySource) continue;
        finding.discoverySource=href;
      }
      if(findingHash(row.provider,finding)+'.json'!==name) continue;
      provider=row.provider;
      findings.push(finding);
    } catch { /* skip */ }
  }
  if(!findings.length) return null;
  findings.sort((a,b)=>b.checkedAt.localeCompare(a.checkedAt) || a.source.localeCompare(b.source) || a.claim.localeCompare(b.claim));
  const offerDate=findings.find(finding=>finding.offer)?.checkedAt;
  const datedOffers=offerDate ? {latestOfferEvidence:{checkedAt:offerDate,
    findings:findings.filter(finding=>finding.offer && finding.checkedAt===offerDate)}} : {};
  const updatesDeadline=row=>row.scheduledEnd || ['paid','paused_or_ended'].includes(row.offer);
  const latestDateByOffer=new Map();
  const deadlines=[];
  const offerKey=row=>JSON.stringify([row.source,row.offerId ?? null]);
  const scheduledSince=new Map();
  const bundled=curatedProviders.find(row=>row.id===provider && row.scheduledOfferEnd && (!asOf || row.termsCheckedAt<=asOf));
  if(bundled) scheduledSince.set(offerKey({source:bundled.termsSource}),bundled.termsCheckedAt);
  for(const row of findings) {
    if(!row.scheduledEnd) continue;
    const key=offerKey(row);
    if(!scheduledSince.has(key) || row.checkedAt<scheduledSince.get(key)) scheduledSince.set(key,row.checkedAt);
  }
  const closureNotes=[];
  const latestNotesByOffer=new Map();
  for(const finding of findings) {
    if(!updatesDeadline(finding)) continue;
    const key=offerKey(finding);
    if(!latestDateByOffer.has(key)) latestDateByOffer.set(key,finding.checkedAt);
    if(latestDateByOffer.get(key)!==finding.checkedAt) continue;
    if(!latestNotesByOffer.has(key)) latestNotesByOffer.set(key,[]);
    latestNotesByOffer.get(key).push(finding);
    if(!finding.scheduledEnd && scheduledSince.get(key)<finding.checkedAt) closureNotes.push(finding);
  }
  for(const notes of latestNotesByOffer.values()) {
    const {source,offerId,checkedAt}=notes[0];
    const ends=new Set(notes.map(note=>note.scheduledEnd ?? null));
    for(const scheduledEnd of ends) {
      if(scheduledEnd) deadlines.push({...(offerId && {offerId}),source,checkedAt,scheduledEnd,
        ...(ends.size>1 && {conflictingFindings:notes})});
    }
  }
  const openKeys=new Set(deadlines.map(offerKey));
  const closedDeadlines=closureNotes.filter(row=>!openKeys.has(offerKey(row)) &&
    (row.offerId || row.source!==bundled?.termsSource || row.checkedAt>bundled.termsCheckedAt));
  const bundledUpdate=bundled && findings.find(row=>row.source===bundled.termsSource && !row.offerId &&
    row.checkedAt>bundled.termsCheckedAt && updatesDeadline(row) &&
    row.checkedAt===latestDateByOffer.get(JSON.stringify([row.source,null])));
  return {provider,...(bundledUpdate && {bundledDeadlineRecheckedAt:bundledUpdate.checkedAt}),...datedOffers,...(closedDeadlines.length && {closedDeadlines}),...(deadlines.length && {deadlines}),total:findings.length,findings:findings.slice(0,RESEARCH_SHOWN),recordedBy:'operator_or_agent',verified:false,
    note:'Recorded locally from public pages; not verified access. These notes do not change support, activation or routing.'};
}

export async function recordedProviderLeads(asOf=new Date().toISOString().slice(0,10)) {
  if(!realDate(asOf)) throw Error('Expected a valid UTC calendar date YYYY-MM-DD');
  const root=researchRoot();
  let directories;
  try { directories=await readdir(root,{withFileTypes:true}); }
  catch(error) { if(error.code==='ENOENT') return []; throw error; }
  const leads=[];
  for(const entry of directories) {
    if(!entry.isDirectory() || !/^[a-f0-9]{32}$/.test(entry.name)) continue;
    const research=await localResearch(join(root,entry.name),undefined,asOf);
    if(!research) continue;
    leads.push({provider:research.provider,latestFinding:research.findings[0],findingCount:research.total,
      ...(research.latestOfferEvidence && {latestOfferEvidence:research.latestOfferEvidence}),
      ...(research.closedDeadlines && {closedDeadlines:research.closedDeadlines}),
      ...(research.deadlines && {deadlines:research.deadlines}),
      ...(research.bundledDeadlineRecheckedAt && {bundledDeadlineRecheckedAt:research.bundledDeadlineRecheckedAt}),
      dossierUri:'sidekick://providers/research/'+research.provider});
  }
  return leads.sort((a,b)=>b.latestFinding.checkedAt.localeCompare(a.latestFinding.checkedAt) || a.provider.localeCompare(b.provider));
}

export function providerRoutes(platform) {
  return routes.filter(r=>r.platform===platform).map(r=>({id:r.id,model:r.model,transport:r.transport,tier:r.tier??null,
    capabilities:r.capabilities??[],source:r.source??null}));
}

export function localSetupInvocation(action) {
  // Catalog commands contain fixed tokens and may include the documented <id> placeholder.
  const tokens=action?.split(' ');
  return tokens?.[0]==='free-sidekick'
    ? {command:process.execPath,args:[fileURLToPath(new URL('./bin/free-sidekick.mjs',import.meta.url)),...tokens.slice(1)]}
    : null;
}

function setupFields(curated,selectable) {
  const userActionToEnable=curated?enableStep(curated):null;
  const localInvocation=localSetupInvocation(userActionToEnable);
  const partialSetup=curated?.keyEnv && curated.accountEnv ? {
    whenOnlyKeyIsMissing:'free-sidekick keys set '+curated.id,
    whenOnlyAccountIdIsMissing:'free-sidekick keys set-account '+curated.id+' --account <id>'
  } : null;
  return {
    curated:curated?{label:curated.label,signup:curated.signup??null,freeTier:curated.freeTier??null,
      ...(curated.accountLimitsUrl?{accountLimitsUrl:curated.accountLimitsUrl}:{}),
      ...(curated.termsCheckedAt?{termsCheckedAt:curated.termsCheckedAt}:{}),trainsOnData:curated.trainsOnData??null,
      access:curated.cli?'cli':curated.anonymous?'anonymous_opt_in':curated.keyEnv?(curated.access??'free_key'):null,
      officialSources:[...new Set([curated.termsSource,...(curated.additionalSources ?? []),...selectable.map(r=>r.source)].filter(Boolean))]}:null,
    userActionToEnable,
    ...(localInvocation && {localInvocation}),
    ...(curated?.keyEnv && !curated.researchOnly ? {credentialVariables:{
      key:curated.keyEnv, minionsEnvFileAliases:curated.aliasEnv ?? [],
      ...(curated.accountEnv ? {account:curated.accountEnv, minionsEnvFileAccountAliases:curated.accountAliasEnv ?? []} : {})
    }} : {}),
    ...(partialSetup ? {partialSetup,partialLocalInvocations:{
      whenOnlyKeyIsMissing:localSetupInvocation(partialSetup.whenOnlyKeyIsMissing),
      whenOnlyAccountIdIsMissing:localSetupInvocation(partialSetup.whenOnlyAccountIdIsMissing)
    }} : {})
  };
}

export async function providerSetup(id) {
  if(!validProviderId(id)) throw Error('Invalid provider ID.');
  const curated=curatedProvider(id);
  const selectable=providerRoutes(curated?.id??id);
  const base={id,activation:'none',dossierUri:'sidekick://providers/research/'+id};
  if(curated?.researchOnly) return {...base,status:'research_only'};
  if(curated || selectable.length) return {...base,status:'supported',...setupFields(curated,selectable)};
  const {status}=await providerDossier(id,{offline:true});
  return {...base,status};
}

export async function providerDossier(id,{offline=false}={}) {
  if(!validProviderId(id)) throw Error('Provider IDs are lowercase letters, digits, ".", "_" or "-".');
  const today=new Date().toISOString().slice(0,10);
  const notes=await localResearch(researchDir(id),id,today);
  const curated=curatedProvider(id);
  const platform=curated?.id??id;
  const catalogId=curated?.catalogId??platform;
  const selectable=providerRoutes(platform);
  let inventory=null,catalogError=null;
  try { inventory=await providerInventory({offline}); } catch(error) { catalogError=error.message; }
  const rows=inventory?inventory.report.models.filter(m=>m.provider===catalogId):[];
  const routeFor=new Map(selectable.map(r=>[r.model,r.id]));
  // OpenRouter only: an exact publisher/model:free ID without a named route can still be pinned by that ID.
  // The worker selects it only after OpenRouter's live catalog confirms tools and $0 prices; listing here verifies nothing.
  const exactIdCandidate=m=>id==='openrouter' && !routeFor.has(m.model) && openRouterFreeModelId.test(m.model);
  const selection=m=>routeFor.has(m.model)?{selection:'named_route',usableId:routeFor.get(m.model)}
    :exactIdCandidate(m)?{selection:'exact_id_candidate',usableId:m.model}:{selection:'none',usableId:null};
  const exactCandidates=rows.filter(exactIdCandidate).length;
  const catalog=inventory?{
    available:true,source:inventory.report.source,observedAt:inventory.report.observedAt,stale:inventory.stale,
    listed:rows.length>0,candidates:rows.length,
    // Every listed row passed the catalog filter: advertised tool calling at $0 input and output.
    advertised:rows.length?'tool calling at $0 input and output':null,
    docs:rows.find(m=>m.docs)?.docs??null,
    byAccess:rows.length?accessCounts(rows):null,
    models:rows.slice(0,dossierModelLimit).map(m=>({model:m.model,access:m.access,accessSource:m.accessSource,
      ...(m.loopbackApi === true ? {loopbackApi:true} : {}),
      contextLength:m.contextLength??null,inputModalities:m.inputModalities??[],hasRoute:routeFor.has(m.model),...selection(m)})),
    omittedModels:Math.max(0,rows.length-dossierModelLimit)
  }:{available:false,reason:offline?'No saved catalog snapshot; offline, so no request was made.':'Public catalog unavailable: '+catalogError};
  const supported=Boolean((curated && !curated.researchOnly) || selectable.length);
  const status=curated?.researchOnly?'research_only':supported?'supported':rows.length?'catalog_only':inventory?'not_listed':'unknown';
  const localCatalogOnly=status==='catalog_only' && rows.every(m=>m.loopbackApi===true);
  const research=[];
  if(!inventory) research.push(offline?'No saved catalog: run free-sidekick providers refresh when a public catalog request is acceptable.':'The public catalog could not be read; retry later.');
  else if(inventory.stale) research.push('The catalog snapshot is older than a day; run free-sidekick providers refresh for current listings.');
  if(status==='research_only') {
    research.push(curated.freeTier);
  } else if(status==='catalog_only') {
    if(localCatalogOnly) {
      research.push('Check the official setup guide for the local runtime or proxy on the machine that will run Minions.');
      research.push('Determine whether the service runs inference locally or forwards requests upstream. For forwarded requests, verify account requirements, prices and data-use terms.');
    } else {
      research.push(catalog.docs?'Confirm '+catalog.docs+' is the official documentation, and find the signup page.':'Find the official documentation and signup page; the catalog lists none.');
      research.push('Confirm on the official pricing page that the $0 listing is a real free tier, and record its limits and data-use terms.');
    }
    research.push('No selectable route exists: adding one needs a curated provider and route entry and a live probe with the user\'s consent.');
  } else if(status==='not_listed' || status==='unknown') {
    research.push('Not in the curated providers'+(inventory?' or the public catalog':'')+': find official docs, signup and free-tier terms from the provider itself.');
    research.push('The provider may be listed under another ID; try free-sidekick providers inspect <other-id>.');
  } else {
    if(!curated) research.push('Routes name this platform but no curated provider entry exists; record its signup and terms.');
    else if(curated.trainsOnData===null) research.push('Data-use and training terms are not recorded; check the provider\'s terms.');
    if(!selectable.length) research.push('Curated provider without a selectable route.');
    if(exactCandidates) research.push(exactCandidates+' exact :free ID'+(exactCandidates===1?' is':'s are')+' selectable by exact ID without a new route, subject to the live checks in exactIdSelection; confirm data-use terms before relying on one.');
    const unrouted=rows.filter(m=>!routeFor.has(m.model) && !exactIdCandidate(m)).length;
    if(unrouted) research.push(unrouted+' catalog-listed $0 model'+(unrouted===1?'':'s')+' without a route; evaluate before adding any.');
  }
  return {id,status,...(curated?.catalogId?{platform,catalogId}:{}),
    ...setupFields(curated,selectable),
    routes:selectable,catalog,
    verification:{
      catalogListing:!inventory?'unknown':rows.length?'listed':'not_listed',
      catalogMeaning:'A listing shows what models.dev advertises; it does not show access, limits, or that a request will succeed.',
      runnable:'not_checked',
      ...(curated?.accountProbe?{historicalAccountProbe:curated.accountProbe}:{}),
      ...(curated?.minionsHarnessProbe && {historicalHarnessProbe:curated.minionsHarnessProbe}),
      howToCheck:selectable.length?'After the user enables the provider: free-sidekick probe '+selectable[0].id:null
    },
    // How a listed exact :free ID becomes usable. A dynamic candidate, not a named route and not verified access.
    ...(id==='openrouter'?{exactIdSelection:{
      candidates:inventory?exactCandidates:null,
      how:'Pass the usableId of an exact_id_candidate model as onlyRoute in delegate.',
      conditions:['An OpenRouter key is configured (free-sidekick keys set openrouter, or keys login openrouter).',
        'At delegation, OpenRouter\'s live catalog must still list the exact ID with tool support and $0 prices, and at least one endpoint must serve it free with tools.',
        'A pinned exact ID gets no failover to other workers and no native fallback.',
        'It must also meet the task\'s needs: confidential work requires a provider documented not to train on inputs, and required capabilities (for example vision for images) must be listed and not noted as unsupported.'],
      verified:false,
      note:'Candidates come from the public models.dev listing; inspection made no OpenRouter request and ran no inference.'}}:{}),
    ...(supported ? {} : {researchBrief: {
      queries: [
        localCatalogOnly ? id+' official local runtime setup upstream proxy configuration' :
          id+' official API pricing free evaluation key quota overage billing',
        id+' official model documentation tool calling API compatibility',
        id+' API data retention training evaluation terms'
      ],
      evidenceToCollect: [
        'Account or key type eligible for free access and any restrictions on production use, allowed inputs and competitive benchmarking',
        'Rate and period limits, reset policy, and what happens when quota is exhausted',
        'Exact model ID, tool calling support, and compatible API endpoint',
        'For prompts, tool results and responses, check capture and retention at the gateway and training and retention at each upstream provider. Record free-plan defaults and which controls the account can enforce.',
        'Request-level and account-wide fallback models: whether a failed or exhausted quota silently switches to another, possibly paid, model, and which setting takes precedence'
      ],
      record: 'For each finding, cite the provider page and date checked. Mark unanswered questions unknown.',
      ...(Object.hasOwn(savedResearch,id)?{publicResearch:savedResearch[id]}:{})
    }}),
    researchNeeded:research,
    ...(notes?{localResearch:notes}:{}),
    activation:'none',
    note:'Inspect only: nothing was enabled or probed, and no keys or settings were read. Enabling a provider is the user\'s explicit decision.'};
}

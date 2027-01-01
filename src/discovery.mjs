import {mkdir,readFile,readdir,writeFile,rename,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

const catalogUrl='https://openrouter.ai/api/v1/models';
const routes=JSON.parse(await readFile(new URL('../routes.json',import.meta.url),'utf8'));
const curatedProviders=JSON.parse(await readFile(new URL('../providers.json',import.meta.url),'utf8'));

const plainObject=value=>value!==null && typeof value==='object' && !Array.isArray(value);
// Tool support is proven only by an actual array that contains the exact string 'tools'. A string such as
// "no_tools" would match String.prototype.includes, so it is not accepted.
const supportsTools=row=>Array.isArray(row.supported_parameters) && row.supported_parameters.includes('tools');
function freeInference(pricing) {
  const zero=value=>value===0 || (typeof value==='string' && /^0(?:\.0+)?$/.test(value));
  return plainObject(pricing) && zero(pricing.prompt) && zero(pricing.completion) &&
    Object.entries(pricing).every(([key,value])=>key==='discount' || value==null || zero(value));
}

function parseCatalogJson(text) {
  // JSON numbers such as 1e-400 round to zero. Inspect the original mantissa before accepting zero.
  return JSON.parse(text, (key, value, context) =>
    value === 0 && /[1-9]/.test(context.source.split(/[eE]/, 1)[0]) ? NaN : value);
}

async function metadata(url,signal) {
  const timeout=AbortSignal.timeout(10000);
  const response=await fetch(url,{redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
  if(!response.ok) throw Error('Catalog HTTP '+response.status);
  return parseCatalogJson(await response.text()).data;
}

// An exact OpenRouter free-variant ID (publisher/model:free). The worker accepts such an ID as onlyRoute and
// selects it only after a live check; the provider dossier shows the same IDs. No g flag: test() stays stateless.
export const openRouterFreeModelId=/^[\w.-]+\/[\w.-]+:free$/;
export function searchProviderCatalog(query,snapshot) {
  const term=query.trim().toLowerCase();
  if(!term) throw Error('Expected a provider or model search term.');
  const matches=value=>value.toLowerCase().includes(term);
  const namedRoutes=routes.filter(r=>{
    const provider=curatedProvider(r.platform);
    return [r.id,r.platform,r.model,r.card?.name,provider?.label,provider?.catalogId].some(value=>value && matches(value));
  })
    .map(r=>({route:r.id,provider:r.platform,model:r.model,tier:r.tier}));
  const openRouterEndpoints=[];
  for(const row of snapshot.openRouterFreeEndpoints) {
    const providers=matches('openrouter') || matches(row.model) ? row.providers : row.providers.filter(matches);
    if(providers.length) openRouterEndpoints.push({model:row.model,providers,source:row.source});
  }
  const unverifiedProviders=[];
  for(const [provider,entry] of Object.entries(snapshot.candidatesRequiringAccessVerification)) {
    const models=matches(provider) ? entry.models : entry.models.filter(matches);
    if(models.length) unverifiedProviders.push({provider,models,docs:entry.docs});
  }
  const research = Object.entries(savedResearch)
    .filter(([id, entry]) => [id, entry.name, entry.model, ...(entry.aliases ?? [])].some(value => value && matches(value)))
    .map(([provider, entry]) => ({provider, name:entry.name, checkedAt:entry.checkedAt,
      inspectArgs:['providers','inspect',provider,'--offline']}));
  return {namedRoutes,openRouterEndpoints,unverifiedProviders,research};
}

export async function discoverArena(key) {
  if (!key?.trim()) throw Error('Supply an Arena preview key with --prompt-key in your terminal or set ARENA_API_KEY privately.');
  const source='https://api.arena.ai/v1/models';
  const response=await fetch(source,{headers:{Authorization:'Bearer '+key},redirect:'error',credentials:'omit',
    signal:AbortSignal.timeout(15000)}).catch(()=>{throw Error('Could not reach the Arena model catalog.');});
  if (!response.ok) throw Error('Arena model catalog returned HTTP '+response.status+'.');
  const body=await response.json().catch(()=>null);
  if (!Array.isArray(body?.data) || body.data.some(row=>typeof row?.id!=='string' || !row.id.trim()))
    throw Error('Expected an Arena model catalog with model IDs.');
  return {provider:'arena',source,funding:'unchecked',toolUse:'unchecked',models:[...new Set(body.data.map(row=>row.id))].sort()};
}

export async function discoverKilo(vision=false) {
  const source='https://ai-gateway.kilo.ai/api/v1/models';
  const inventory=await metadata(source);
  if(!Array.isArray(inventory)) throw Error('Expected a Kilo model catalog');
  const models=new Set();
  const excluded=new Set();
  for(const model of inventory) {
    if(!plainObject(model) || typeof model.id!=='string' || !openRouterFreeModelId.test(model.id)) continue;
    if(model.isFree!==true || !supportsTools(model) || !freeInference(model.pricing) ||
       Object.entries(model.pricing).some(([key,value])=>key!=='discount' && value==null) ||
       (vision && !modalityList(model.architecture?.input_modalities).includes('image'))) {
      excluded.add(model.id);
      continue;
    }
    models.add(model.id);
  }
  return {provider:'kilo',source,availability:'unchecked',models:[...models].filter(id=>!excluded.has(id)).sort()};
}

export async function probeKilo(model) {
  if(typeof model!=='string' || !openRouterFreeModelId.test(model)) throw Error('Expected an exact publisher/model:free ID');
  if(!(await discoverKilo()).models.includes(model)) throw Error('Model is absent from the eligible Kilo catalog');
  const messages=[{role:'user',content:'Call read_marker with an empty object. Then reply with only its returned marker.'}];
  const tool={type:'function',function:{name:'read_marker',description:'Return a synthetic verification marker.',
    parameters:{type:'object',properties:{},additionalProperties:false}}};
  const usage=[];
  async function request(round,extra) {
    const response=await fetch('https://ai-gateway.kilo.ai/api/v1/chat/completions',{
      method:'POST',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{'content-type':'application/json'},body:JSON.stringify({model,messages,max_tokens:256,...extra})});
    if(!response.ok) throw Error('Kilo '+round+' HTTP '+response.status);
    const data=await response.json().catch(()=>null);
    if(!plainObject(data)) throw Error('Invalid Kilo '+round+' response body');
    if(data.model!==model) throw Error('Kilo '+round+' response did not identify the requested model');
    const count=value=>Number.isSafeInteger(value) && value>=0 ? value : null;
    usage.push({inputTokens:count(data.usage?.prompt_tokens),outputTokens:count(data.usage?.completion_tokens)});
    const message=data.choices?.[0]?.message;
    if(message?.role!=='assistant') throw Error('Kilo '+round+' response requires an assistant message');
    if(message.refusal!=null) throw Error('Kilo '+round+' response contains a refusal');
    return message;
  }
  const first=await request('tool round',{tools:[tool]});
  if(!Array.isArray(first.tool_calls) || first.tool_calls.length!==1) {
    throw Error('Kilo tool round requires exactly one tool call');
  }
  const call=first.tool_calls[0];
  if(call?.type!=='function') throw Error('Kilo tool call requires function type');
  if(typeof call.id!=='string' || !call.id.trim()) throw Error('Kilo tool call requires a nonblank ID');
  if(call.function?.name!=='read_marker') throw Error('Kilo tool call requires the read_marker function');
  if(typeof call.function.arguments!=='string') throw Error('Kilo tool arguments must be a JSON string');
  let args;
  try { args=JSON.parse(call.function.arguments); }
  catch { throw Error('Kilo tool arguments contain invalid JSON'); }
  if(!plainObject(args) || Object.keys(args).length) throw Error('Kilo tool arguments must decode to an empty object');
  const marker=randomUUID();
  messages.push({role:'assistant',content:null,tool_calls:[{id:call.id,type:'function',function:{name:'read_marker',arguments:'{}'}}]},
    {role:'tool',tool_call_id:call.id,content:marker});
  const answer=await request('answer round',{});
  if(answer.tool_calls!=null && !(Array.isArray(answer.tool_calls) && answer.tool_calls.length===0)) {
    throw Error('Kilo answer round must finish without another tool call');
  }
  if(typeof answer.content!=='string' || answer.content.trim()!==marker) throw Error('Kilo answer did not return the tool marker');
  return {provider:'kilo',requestedModel:model,verified:true,tool:'read_marker',requests:usage.length,usage};
}

export async function discoverOpenRouter(onlyModel,signal,vision=false) {
  const inventory=await metadata(catalogUrl,signal);
  if(!Array.isArray(inventory)) throw Error('Expected a model catalog');
  // A malformed row is skipped on its own; its healthy siblings stay eligible.
  const candidates=inventory.filter(m=>plainObject(m) && typeof m.id==='string' && (onlyModel===undefined || m.id===onlyModel) &&
    openRouterFreeModelId.test(m.id) && supportsTools(m) && freeInference(m.pricing) &&
    (!vision || modalityList(m.architecture?.input_modalities).includes('image')));
  const models=[],lookupErrors=[];
  async function inspect(model) {
    try {
      const url=catalogUrl+'/'+model.id+'/endpoints';
      const detail=await metadata(url,signal);
      if(!Array.isArray(detail?.endpoints)) throw Error('Expected endpoint list');
      // Malformed endpoint rows are skipped without failing the model's healthy endpoints.
      const endpoints=detail.endpoints.filter(e=>plainObject(e) && supportsTools(e) && freeInference(e.pricing));
      if(endpoints.length) models.push({model:model.id,route:routes.find(r=>r.platform==='openrouter' && r.model===model.id)?.id??null,
        // Lowercase, de-duplicated and sorted; [] when the catalog publishes no list (unknown, not "text only").
        inputModalities:modalityList(model.architecture?.input_modalities),contextLength:contextLimit(model.context_length),
        endpointLimits:endpoints.map(e => ({
          provider: typeof e.provider_name === 'string' && e.provider_name.length ? e.provider_name : null,
          contextLength: contextLimit(e.context_length),
          maxPromptTokens: tokenCap(e.max_prompt_tokens),
          maxCompletionTokens: tokenCap(e.max_completion_tokens)
        })).sort((a,b) => (a.provider ?? '').localeCompare(b.provider ?? '') ||
          a.contextLength - b.contextLength || (a.maxPromptTokens ?? -1) - (b.maxPromptTokens ?? -1) ||
          (a.maxCompletionTokens ?? -1) - (b.maxCompletionTokens ?? -1)),
        providers:endpoints.map(e=>e.provider_name).filter(name=>typeof name==='string' && name.length),source:url});
    } catch(error) { lookupErrors.push({model:model.id,error:error.message}); }
  }
  for(let start=0;start<candidates.length;start+=3) await Promise.all(candidates.slice(start,start+3).map(inspect));
  models.sort((a,b)=>a.model.localeCompare(b.model));
  lookupErrors.sort((a,b)=>a.model.localeCompare(b.model));
  return {observedAt:new Date().toISOString(),source:catalogUrl,catalogCandidates:candidates.length,models,lookupErrors};
}
// Keep missing metadata visible so a host can distinguish a possible fallback from a documented fit.
export function assessOpenRouterBudget(models, promptTokens, completionTokens, inputModality) {
  const fits = [], unknown = [];
  for (const model of models) {
    const modalities = model.inputModalities;
    if (modalities.length && !modalities.includes(inputModality)) continue;
    if (model.contextLength != null && model.contextLength < promptTokens + completionTokens) continue;
    for (const endpoint of model.endpointLimits) {
      const needed = {contextLength: promptTokens + completionTokens, maxPromptTokens: promptTokens,
        maxCompletionTokens: completionTokens};
      if (Object.entries(needed).some(([key, count]) => endpoint[key] != null && endpoint[key] < count)) continue;
      const missing = Object.keys(needed).filter(key => endpoint[key] == null);
      if (model.contextLength == null) missing.push('modelContextLength');
      if (!modalities.length) missing.push('inputModalities');
      const windows = [model.contextLength, endpoint.contextLength].filter(limit => limit != null);
      const ceiling = (cap, reserved) => {
        const limits = windows.map(size => size - reserved);
        if (cap != null) limits.push(cap);
        return limits.length ? Math.min(...limits) : null;
      };
      const row = {model: model.model, ...endpoint,
        replyCeiling: ceiling(endpoint.maxCompletionTokens, promptTokens),
        promptCeiling: ceiling(endpoint.maxPromptTokens, completionTokens)};
      if (missing.length) unknown.push({...row, missing});
      else fits.push(row);
    }
  }
  const namedHosts = rows => new Set(rows.map(row => row.provider).filter(Boolean));
  const fittingHosts = namedHosts(fits);
  const possibleHosts = [...namedHosts(unknown)].filter(host => !fittingHosts.has(host));
  return {promptTokens, completionTokens, inputModality, fits, unknown,
    fittingHosts: [...fittingHosts].sort(), possibleOnlyHosts: possibleHosts.sort()};
}
// Simulate removing one exact catalog provider name. Unnamed endpoints supply no evidence of a fallback.
export function openRouterProviderCoverage(models) {
  const byProvider = new Map();
  const withoutNamedProvider = [];
  for (const {model, providers} of models) {
    const names = new Set(providers);
    if (!names.size) withoutNamedProvider.push(model);
    for (const name of names) {
      if (!byProvider.has(name)) byProvider.set(name, []);
      if (names.size === 1) byProvider.get(name).push(model);
    }
  }
  const withNamedProvider = models.length - withoutNamedProvider.length;
  const singleProviderOutages = [...byProvider].sort(([a], [b]) => a.localeCompare(b)).map(([provider, exposed]) => ({
    provider, losingLastNamedProvider: exposed.sort(), retainingNamedProvider: withNamedProvider - exposed.length
  }));
  return {withoutNamedProvider: withoutNamedProvider.sort(), singleProviderOutages};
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
const tokenCap=value=>Number.isSafeInteger(value) && value>=0 ? value : null;
const contextLimit=value=>Number.isSafeInteger(value) && value>0 ? value : null;
const modalityList=value=>Array.isArray(value) ? [...new Set(value.filter(m=>typeof m==='string' && m).map(m=>m.toLowerCase()))].sort() : [];
// Fields whose change matters to someone choosing a model, besides it appearing or disappearing.
const trackedFields=['contextLength','inputModalities','docs'];
const normalized={contextLength:contextLimit,inputModalities:modalityList,docs:value=>typeof value==='string' ? value : null};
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
export async function advertisedFreeModels() {
  const source='https://models.dev/api.json';
  const response=await fetch(source,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok) throw Error('Provider catalog returned HTTP '+response.status);
  let catalog;
  try { catalog=parseCatalogJson(await response.text()); }
  catch(error) {
    if(error instanceof SyntaxError) throw Error('Provider catalog has an unexpected format: invalid JSON');
    throw error;
  }
  validateCatalog(catalog);
  const eligibility = new Map();
  const models=[];
  for(const p of Object.values(catalog)) {
    for(const model of Object.values(p.models)) {
      const key = JSON.stringify([p.id, model.id]);
      const eligible = model.tool_call === true && zeroCost(model.cost);
      if (eligibility.has(key) && eligibility.get(key) !== eligible) {
        throw Error('Provider catalog has an unexpected format: duplicate listings disagree on free tool eligibility');
      }
      eligibility.set(key, eligible);
      if (!eligible) continue;
      models.push({provider:p.id,model:model.id,docs:typeof p.doc==='string' && p.doc.startsWith('https://')?p.doc:null,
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

export async function providerSummary({vision=false}={}) {
  const {report,stale}=await providerInventory();
  const providers=new Map();
  let unknownModalityModels=0;
  const counts=accessCounts([]);
  for(const m of report.models) {
    if(vision) {
      if(m.access==='paid_subscription' || m.access==='local_runtime') continue;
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
      if(vision) { p.models=[]; p.namedVisionRouteMatches=0; }
      providers.set(m.provider,p);
    }
    const matchingRoutes=p.platform ? routes.filter(r=>r.platform===p.platform && r.model===m.model) : [];
    if(matchingRoutes.length) p.namedRouteMatches++;
    if(vision && matchingRoutes.some(r=>r.capabilities?.includes('vision'))) p.namedVisionRouteMatches++;
    if(vision) p.models.push(m.model);
    p.candidates++;
    p.byAccess[m.access]=(p.byAccess[m.access]??0)+1;
  }
  const summary={source:report.source,observedAt:report.observedAt,stale,byAccess:counts,providers:[...providers.values()]};
  if(vision) return {...summary,inputModality:'image',unknownModalityModels};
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
  ai21:{
    name:'AI21 Labs', aliases:['AI21 Studio','AI21 Gateway'], checkedAt:'2026-12-12',
    findings:[
      {claim:'AI21 advertises $10 in Studio trial credits valid for seven days. Signup requires no credit card. Its paid foundation-model APIs use usage-based pricing.',
        source:'https://www.ai21.com/pricing/'},
      {claim:'AI21 limits evaluation products to internal evaluation and can end an evaluation early.',
        source:'https://www.ai21.com/terms-policies/terms-of-use/'},
      {claim:'AI21 advertises free use of the Gateway during its beta preview. The Gateway sits between the agent and its models. The offer does not establish a free balance for model inference.',
        source:'https://www.ai21.com/gateway/'}
    ],
    unknown:['Whether this account has a Studio API trial, which models it covers, and when it ends','Whether model calls stop or incur charges after the trial','Tool-backed Minions worker verification'],
    caution:'Check the account offer for model inference credit, its expiry and billing after exhaustion before using an AI21 evaluation for a worker.'
  },
  alibaba:{
    name:'Alibaba Cloud Model Studio', checkedAt:'2026-12-12',
    findings:[
      {claim:'Completing signup and first activating Model Studio in Singapore grants promotional quota for eligible real-time inference. Each model and snapshot has its own balance. For new activations the 90-day window starts at the latest of activation, model release or model approval.',
        source:'https://www.alibabacloud.com/help/en/model-studio/new-free-quota'},
      {claim:'Continued use can incur pay-as-you-go charges. Free Quota Only defaults to off. Enable it in the console for the intended model before making requests to stop inference when its allowance runs out.',
        source:'https://www.alibabacloud.com/help/en/model-studio/new-free-quota'},
      {claim:'The Singapore console can take up to two hours to show a new grant. On the Free quota page, find the exact model, check its remaining tokens and expiry, and enable Free Quota Only in Actions. Not Supported means the model has no free quota.',
        source:'https://www.alibabacloud.com/help/en/model-studio/new-free-quota'},
      {claim:'HTTP 403 with AllocationQuota.FreeTierOnly means the spending guard stopped inference after quota exhaustion. Leave it enabled for free-only use. The account and its RAM users share that model balance. Switching to another model requires an explicit selection and a separate quota check.',
        source:'https://www.alibabacloud.com/help/en/model-studio/new-free-quota'}
    ],
    unknown:['Quota balance and expiry for the selected Singapore model','Whether Free Quota Only is enabled for that model in this account','Tool-backed Minions worker verification'],
    caution:'Check the exact model in the Singapore console. The real-time inference grant excludes batch jobs, training and deployments.'
  },
  anthropic:{
    name:'Anthropic', checkedAt:'2026-12-12',
    findings:[
      {claim:'A new Claude API account has no included credits or self-service free trial. Anthropic directs enterprise evaluators to sales for trial inquiries.',
        source:'https://platform.claude.com/docs/en/about-claude/pricing'},
      {claim:'Eligible Max, Ultra and Team subscribers can claim monthly API credits for a linked Console organization after seven days. The grant expires each billing cycle. If exhausted, purchased credits or auto-reload can fund further calls; without other credit, requests stop.',
        source:'https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans'}
    ],
    unknown:['Eligibility and grant balance in the linked Console organization','Whether purchased credits or auto-reload could fund this request'],
    caution:'Confirm the credit grant in the organization that owns the API key. A Claude Code login alone does not verify a funded API worker.'
  },
  'fireworks-ai':{
    name:'Fireworks AI', aliases:['Fireworks'], checkedAt:'2026-12-12',
    findings:[
      {claim:'Fireworks documents a $1 starter credit. When it runs out on an account without a payment method, service is suspended. The billing dashboard shows the credit balance and Auto Reload setting.',
        source:'https://docs.fireworks.ai/faq-new/billing-pricing/what-happens-when-i-finish-my-1-dollar-credit'},
      {claim:'On prepaid accounts, inference, deployments and training draw from the credit balance. Usage pauses at zero with Auto Reload off. With Auto Reload enabled, a low balance can trigger a credit purchase. Contracted accounts can have different billing terms.',
        source:'https://docs.fireworks.ai/faq-new/billing-pricing/how-does-billing-and-credit-usage-work'}
    ],
    unknown:['Starter credit awarded to this account, expiry and remaining amount','Purchased credit balance and Auto Reload setting','Tool-backed Minions worker verification'],
    caution:'For a free trial, check Credits in the billing dashboard. The zero-balance stop applies after all prepaid credits are gone. Check for purchased funds and automatic reloads before sending requests.'
  },
  togetherai:{
    name:'Together AI', checkedAt:'2026-12-12',
    findings:[
      {claim:'Together says its signup-credit promotions ended. Access requires a purchase of at least $5 in credits and a payment card.',
        source:'https://support.together.ai/articles/7378830629-how-many-free-credits-do-i-get-when-i-sign-up'},
      {claim:'Inference uses prepaid credits. Optional auto-recharge can buy more credits when the balance falls below a threshold.',
        source:'https://support.together.ai/articles/1862638756-changes-to-free-tier-and-billing-july-2025'}
    ],
    caution:'The standard signup requires a purchase.'
  },
  'github-models':{
    name:'GitHub Models', checkedAt:'2026-12-12',
    status:'retired',
    findings:[
      {claim:'GitHub retired GitHub Models on July 30, 2026. Access to the inference API, catalog, playground and bring-your-own-key service ended for all customers.',
        source:'https://docs.github.com/en/github-models'}
    ],
    caution:'GitHub points former users to Microsoft Foundry for model access. Run providers compare azure for its subscription requirements, or providers compare --guided for supported worker setup. GitHub Copilot is a separate service.'
  },
  'google-vertex':{
    name:'Google Cloud Gemini platform (formerly Vertex AI)', checkedAt:'2026-12-12',
    aliases:['Vertex AI','Gemini Enterprise Agent Platform','Google Cloud Gemini platform'],
    findings:[
      {claim:'Express mode offers new Google Cloud users with a personal Gmail account up to 90 days of limited model API access without billing information. Existing Cloud users and users who enable billing use a paid tier.',
        source:'https://docs.cloud.google.com/gemini/platform/models/start/express-mode/overview'},
      {claim:'Google excludes Gemini platform services from the $300 Welcome credit for users who start a Cloud trial or upgrade to a paid account on or after November 16, 2026.',
        source:'https://docs.cloud.google.com/free/docs/free-cloud-features'}
    ],
    unknown:['Eligibility and remaining express-mode trial time for this user','Available models and quota for this account','Tool-backed Minions worker verification'],
    caution:'Express mode uses a Google Cloud API endpoint. For the supported Google AI Studio worker and its project-specific Free Tier checks, run providers compare gemini.'
  },
  scaleway:{
    name:'Scaleway Generative APIs', checkedAt:'2026-12-12',
    findings:[
      {claim:'Scaleway advertises one million free tokens for new customers using its serverless Generative APIs.',
        source:'https://www.scaleway.com/en/generative-apis/'},
      {claim:'Usage above the allowance incurs charges. Projects share the free tier in proportion to usage, so creating a project does not give it a fresh million tokens.',
        source:'https://www.scaleway.com/en/docs/generative-apis/faq/'},
      {claim:'API access requires a Scaleway account, owner or appropriate IAM permissions in the organization, and a valid API key created in the console.',
        source:'https://www.scaleway.com/en/docs/generative-apis/quickstart/'}
    ],
    unknown:['Remaining allowance for the organization and its reset date, if any','Whether the account can enforce a hard stop before paid usage','Tool-backed Minions worker verification'],
    caution:'Check organization usage and spending controls before trying the API. A fresh API key can belong to an organization that has already used its free tokens.'
  },
  perplexity:{
    name:'Perplexity', checkedAt:'2026-12-12',
    findings:[
      {claim:'Standard offers free searches in the Perplexity app. The separate API Platform starts without complimentary API credits and supports purchased credits and optional automatic top-ups.',
        source:'https://www.perplexity.ai/help-center/en/articles/11187416-which-perplexity-subscription-plan-is-right-for-you'},
      {claim:'The Pro offer labels its bonus credits for Perplexity Computer. It does not promise an API balance for a new developer.',
        source:'https://www.perplexity.ai/pro'}
    ],
    unknown:['Account-specific API promotions, balance and expiry','Automatic top-up setting','Tool-backed Minions worker verification'],
    caution:'For free worker setup, choose a supported provider with a documented free API allowance. A Perplexity search subscription alone does not establish that allowance.'
  },
  digitalocean:{
    name:'DigitalOcean Serverless Inference', aliases:['DigitalOcean Gradient AI'], checkedAt:'2026-12-12',
    findings:[
      {claim:'Creating a first team grants $5 automatically. The credit expires 90 days after signup and stays with that team. DigitalOcean requires a valid payment method before users can create resources.',
        source:'https://docs.digitalocean.com/platform/billing/signup-credit/'},
      {claim:'Serverless Inference draws from promotional credit first, then the Inference and Agents balance, then general prepay. Inference stops once all three are empty. The form for adding inference funds defaults to auto-reload.',
        source:'https://docs.digitalocean.com/products/inference/how-to/manage-serverless-inference-prepayment/'}
    ],
    unknown:['Remaining signup credit and expiry for the current team','Paid balances and auto-reload settings on the team','Tool-backed Minions worker verification'],
    caution:'For promotional use, check the team balance in Billing. A positive paid balance can keep requests running after signup credit is gone.'
  },
  replicate:{
    name:'Replicate', checkedAt:'2026-12-12',
    findings:[
      {claim:'After signup, the Try for Free collection offers a limited number of runs on selected models, including image restoration. Continuing after the free limit requires billing and purchased credit.',
        source:'https://replicate.com/collections/try-for-free'},
      {claim:'On prepaid billing, auto reload can purchase more credit. A prediction that overruns the prepaid balance can trigger a charge to the default payment method.',
        source:'https://replicate.com/docs/topics/billing/prepaid-credit'}
    ],
    unknown:['Free runs remaining for this account and model','Whether the selected model accepts free API predictions','A tool-backed Minions worker on this provider'],
    caution:'Use the collection to check a particular model. Its trial does not establish a general-purpose API credit balance.'
  },
  sambanova:{
    name:'SambaNova Cloud', aliases:['SambaCloud'], checkedAt:'2026-12-12',
    findings:[
      {claim:'The Free plan page directs new users to add a payment method and buy credits before their first requests. It also lists an opportunity to earn developer community credits.',
        source:'https://cloud.sambanova.ai/plans'},
      {claim:'The rate-limit page describes a Free Tier for accounts without a payment method. For each of gpt-oss-120b and gemma-4-31B-it it lists 20 requests per minute, 20 requests per day and 200,000 tokens per day.',
        source:'https://docs.sambanova.ai/docs/en/models/rate-limits'},
      {claim:'The $5 Developer Tier grant announced in February 2025 was a launch offer with a three-month expiry.',
        source:'https://sambanova.ai/blog/sambanova-cloud-developer-tier-is-live'}
    ],
    unknown:['Whether a new account can invoke either model without buying credits','Any promotional grant actually issued to the account, its expiry and what funds subsequent requests','Tool-backed Minions worker verification'],
    caution:'The signup and rate-limit pages give different expectations. Confirm the account can make a funded request before relying on the published limits.'
  },
  'ibm-watsonx':{
    name:'IBM watsonx.ai Runtime', aliases:['watsonx.ai','watsonx.ai Runtime'], checkedAt:'2026-12-12',
    findings:[
      {claim:'IBM lists a free Runtime Lite evaluation plan with 300,000 foundation-model inference tokens per month and two inference requests per second. Essentials is a paid usage-based plan.',
        source:'https://www.ibm.com/docs/en/watsonx/saas?topic=cloud-watsonxai-runtime-plans'},
      {claim:'The general watsonx FAQ quotes 50,000 monthly tokens for the free trial and counts both input and output. Check the plan and allowance shown for the actual service instance.',
        source:'https://www.ibm.com/docs/en/watsonx/saas?topic=watsonx-faq'},
      {claim:'A Lite instance that reaches a monthly resource limit must wait until the next billing month to use that resource again. Account owners and administrators can inspect instance usage.',
        source:'https://www.ibm.com/docs/en/watsonx/saas?topic=platform-monitoring-account-resource-usage'}
    ],
    unknown:['Runtime plan, actual token allowance and remaining usage for this account','Availability of the chosen tool-capable model through the project API','Tool-backed Minions worker verification'],
    caution:'Use the Runtime instance quota when estimating available inference. Studio compute hours measure a separate resource.'
  },
  'aws-bedrock':{
    name:'Amazon Bedrock', checkedAt:'2026-12-12',
    findings:[
      {claim:'Eligible new AWS customers start with $100 in credits and can earn up to $100 more. The Free plan ends when the credits run out or after six months, whichever comes first. Paid-plan usage can incur charges beyond the credits.',
        source:'https://aws.amazon.com/free/'},
      {claim:'AWS includes Bedrock in its new signup experience on the Free plan. That experience excludes cross-region features, so check a model in the selected region.',
        source:'https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html'},
      {claim:'For a chosen model ID and region, the AWS CLI bedrock get-foundation-model-availability command reports agreement, authorization, entitlement and region status.',
        source:'https://docs.aws.amazon.com/cli/latest/reference/bedrock/get-foundation-model-availability.html'}
    ],
    unknown:['Eligibility, remaining credits and expiry for this AWS account','Grant coverage and access for the exact model in the chosen region','Tool-backed Minions worker verification'],
    caution:'A model availability response describes access. Check the account plan and credit coverage separately before inference.'
  },
  azure:{
    name:'Microsoft Foundry', checkedAt:'2026-12-12',
    findings:[
      {claim:'Eligible new Azure customers can receive $200 in credit for up to 30 days. When the credit or time runs out, services are disabled unless the customer chooses pay-as-you-go billing.',
        source:'https://azure.microsoft.com/en-us/pricing/purchase-options/azure-account'},
      {claim:'Foundry deployment requires an Azure subscription with a valid payment method, deployment permissions and quota for the chosen model and region. Partner and community models also require a Marketplace subscription.',
        source:'https://learn.microsoft.com/en-us/azure/foundry/foundry-models/how-to/deploy-foundry-models'}
    ],
    unknown:['Trial eligibility, remaining balance and expiry for this subscription','Whether the chosen deployment accepts this grant and has quota','Tool-backed Minions worker verification'],
    caution:'Confirm that the specific deployment can use the grant before relying on it. Switching to pay-as-you-go permits charges.'
  },
  huggingface:{
    name:'Hugging Face', checkedAt:'2026-12-12',
    findings:[
      {claim:'Hugging Face lists zero included monthly Inference Providers credits for Free users. Using the routed API on the Free plan requires purchased credits.',
        source:'https://huggingface.co/docs/inference-providers/pricing'},
      {claim:'PRO includes $2 in monthly compute credits. Team and Enterprise include $2 per seat. These credits are shared across eligible compute services and further usage can consume purchased credits.',
        source:'https://huggingface.co/docs/inference-providers/pricing'}
    ],
    unknown:['Available credit balance and billing account for a particular request','Tool-backed Minions worker verification'],
    caution:'A new Free account alone does not fund a hosted inference worker.'
  },
  kilo:{
    name:'Kilo AI Gateway', aliases:['Kilo Gateway'], checkedAt:'2026-12-12',
    catalogCheck:{args:['discover','kilo'], access:'anonymous'},
    findings:[
      {claim:'Kilo allows anonymous requests to free models and publishes a limit of 200 requests per hour per IP address.',
        source:'https://kilo.ai/docs/gateway/authentication'}
    ],
    unknown:['Remaining allowance on this IP address','Current tool-call compatibility for a specific free model'],
    caution:'Use discover kilo to list candidates. To test one, run free-sidekick probe kilo followed by its exact listed ID. This sends a synthetic tool request and can send a second request to verify the reply.'
  },
  arena:{
    name:'Arena.ai', checkedAt:'2026-12-12',
    model:'coding-router-preview',
    catalogCheck:{args:['discover','arena','--prompt-key'], access:'private_key_entry'},
    findings:[
      {claim:'Arena offers an authenticated OpenAI-compatible API and a models endpoint. Its coding router reports arena-router as the model and hides the underlying model identity.',
        source:'https://platform.arena.ai/docs/api'},
      {claim:'Router promotional funds can cover router calls. Direct model calls require paid funds or promotional funds valid for all models. The API documents funding refusals when eligible funds run out.',
        source:'https://platform.arena.ai/docs/errors'},
      {claim:'Arena documents host setup for Codex, Claude Code and OpenCode.',
        source:'https://platform.arena.ai/docs/quickstart'}
    ],
    unknown:['Whether this workspace has an invitation to the developer preview','Promotional eligibility and remaining funds for this workspace','A provider-enforced way to restrict this key to promotional funds','Tool-backed Minions worker verification'],
    caution:'A model listing does not establish that a request will be covered by a grant.'
  },
  openai:{
    name:'OpenAI', checkedAt:'2026-12-12',
    findings:[
      {claim:'Eligible ChatGPT Pro and Business subscribers can claim promotional API credits for a linked API organization. Purchased credits can fund requests after the promotional balance runs out.',
        source:'https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions'},
      {claim:'Some API organizations qualify for complimentary tokens on eligible traffic shared with OpenAI. Eligibility, enrollment and exclusions apply.',
        source:'https://help.openai.com/en/articles/10306912-sharing-feedback-evals-and-api-data-with-openai'}
    ],
    unknown:['Eligibility, applicable models and expiry for this organization','Whether the intended worker traffic qualifies','A provider-enforced promotional-only spending limit'],
    caution:'Check credit grants in the linked API organization. ChatGPT access alone does not establish an API grant.'
  },
  zenmux:{
    name:'ZenMux', checkedAt:'2026-11-28',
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
// Compare published setup requirements before the user selects a provider or shares credentials.
function researchProviderId(term) {
  return Object.hasOwn(savedResearch,term) ? term : Object.keys(savedResearch).find(id =>
    [savedResearch[id].name, ...(savedResearch[id].aliases ?? [])].some(name => name.toLowerCase() === term));
}

function namedCuratedProvider(term) {
  return curatedProvider(term) ?? curatedProviders.find(p => {
    const label = p.label.toLowerCase();
    return term === label || term === label.split(' (')[0];
  });
}

export function providerSetupId(name) {
  const term = name.trim().toLowerCase();
  return namedCuratedProvider(term)?.id ?? researchProviderId(term);
}

export function inspectionId(input) {
  const term = input.trim().toLowerCase();
  // Literal IDs retain their own catalog rows and locally recorded notes.
  return validProviderId(term) ? term : namedCuratedProvider(term)?.id ?? researchProviderId(term);
}

export function compareProviders(ids) {
  const guidedOnly = ids.includes('--guided');
  const vision = ids.includes('--vision');
  if ((guidedOnly || vision) && (!guidedOnly || ids.length !== (vision ? 2 : 1)))
    throw Error('Usage: free-sidekick providers compare --guided [--vision]');
  const choices = guidedOnly || !ids.length ? [...curatedProviders.map(p => p.id), ...Object.keys(savedResearch)] : ids;
  const providers = choices.map(choice => {
    const term = choice.trim().toLowerCase();
    const provider = namedCuratedProvider(term);
    if (provider) {
      const workerRoutes = routes.filter(route => route.platform === provider.id && (!vision || route.capabilities.includes('vision')));
      const hasAccountGuide = provider.setupGuide && provider.accountEnv;
      const guided = Boolean(provider.freeTierCheck) || ['opencode','openrouter'].includes(provider.id);
      return {
        id:provider.id, name:provider.label, terms:provider.freeTier,
        ...(provider.accessBasis ? {accessBasis:provider.accessBasis} : {}),
        workerSetup:guided ? 'guided' : 'manual',
        namedWorkerModels:workerRoutes.map(route => route.model),
        signup:provider.signup ?? null, termsSource:provider.termsSource ?? provider.freeTierCheck?.billingGuide ?? null,
        ...(provider.existingKeyNotice ? {existingKeyNotice:provider.existingKeyNotice} : {}),
        ...(!guided || hasAccountGuide ? {manualSetup:{
          ...(!guided ? {enableStep:enableStep(provider)} : {}),
          ...(hasAccountGuide ? {guide:provider.setupGuide, privateEntry:enableStep(provider),
            interactiveEntry:'free-sidekick keys set '+provider.id} : {}),
          probeRoutes:workerRoutes.map(route => route.id)
        }} : {}),
        ...(provider.freeTierCheck ? {freeTierCheck:provider.freeTierCheck} : {}),
        ...(guided ? {
          guidedSetup:{method:provider.freeTierCheck ? 'private_key_entry' : provider.id === 'opencode' ? 'keyless_cli' : 'browser_consent',
            ...(vision && workerRoutes.length ? {onlyRoute:workerRoutes[0].id} : {}),
            connectArgs:vision && workerRoutes.length ? ['connect',provider.id,'--model',workerRoutes[0].model] : ['connect',provider.id]}
        } : {})
      };
    }
    const researchId = researchProviderId(term);
    if (researchId) return {id:researchId, workerSetup:'no_worker_route', namedWorkerModels:[], publicResearch:savedResearch[researchId]};
    throw Error('Unknown provider for comparison. Run providers compare to list available IDs.');
  });
  return {source:'bundled-provider-guidance', accountEligibility:'unchecked',
    ...(vision ? {capability:'vision', basis:'named routes with bundled image-input support'} : {}),
    providers:guidedOnly ? providers.filter(p => p.guidedSetup && (!vision || p.namedWorkerModels.length)) : providers};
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
function realDate(value) {
  if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10)===value;
}
function researchSource(value) {
  if(typeof value!=='string' || value.length>2000 || /[?#\s]/.test(value)) return null;
  let url;
  try { url=new URL(value); } catch { return null; }
  if(url.protocol!=='https:' || url.username || url.password || url.search || url.hash || !url.hostname) return null;
  return url.href;
}
const validClaim=value=>typeof value==='string' && value.trim()!=='' && value.length<=500 && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(value);
const findingHash=(id,finding)=>createHash('sha256').update(JSON.stringify([id,finding.source,finding.checkedAt,finding.claim])).digest('hex');

export async function saveProviderFinding(id,{source,checkedAt,claim}={}) {
  if(!validProviderId(id)) throw Error('Provider IDs are lowercase letters, digits, ".", "_" or "-".');
  const href=researchSource(source);
  if(!href) throw Error('source must be an https URL without credentials, query or fragment');
  if(!realDate(checkedAt)) throw Error('checkedAt must be a real date in YYYY-MM-DD form');
  if(!validClaim(claim)) throw Error('claim must be one nonempty line of at most 500 characters');
  const finding={source:href,checkedAt,claim:claim.trim()};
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
  return {provider:id,finding,saved};
}

// Newest first by checkedAt. Unreadable, partial, foreign or tampered files are skipped.
async function localResearch(id) {
  const dir=researchDir(id);
  let names;
  try { names=await readdir(dir); } catch { return null; }
  const findings=[];
  for(const name of names) {
    if(!findingFile.test(name)) continue;
    try {
      const row=JSON.parse(await readFile(join(dir,name),'utf8'));
      const finding={source:row?.source,checkedAt:row?.checkedAt,claim:row?.claim};
      if(row?.provider!==id || researchSource(finding.source)!==finding.source || !realDate(finding.checkedAt) || !validClaim(finding.claim)) continue;
      if(findingHash(id,finding)+'.json'!==name) continue;
      findings.push(finding);
    } catch { /* skip */ }
  }
  if(!findings.length) return null;
  findings.sort((a,b)=>b.checkedAt.localeCompare(a.checkedAt) || a.source.localeCompare(b.source) || a.claim.localeCompare(b.claim));
  return {total:findings.length,findings:findings.slice(0,RESEARCH_SHOWN),recordedBy:'operator_or_agent',verified:false,
    note:'Recorded locally from public pages; not verified access. These notes do not change support, activation or routing.'};
}

export async function providerDossier(id,{offline=false}={}) {
  if(!validProviderId(id)) throw Error('Provider IDs are lowercase letters, digits, ".", "_" or "-".');
  const notes=await localResearch(id);
  const researchId = researchProviderId(id);
  const publicResearch = researchId && savedResearch[researchId];
  const curated=curatedProvider(id);
  const platform=curated?.id??id;
  const catalogId=curated?.catalogId??platform;
  const selectable=routes.filter(r=>r.platform===platform).map(r=>({id:r.id,model:r.model,transport:r.transport,tier:r.tier??null,
    capabilities:r.capabilities??[],source:r.source??null}));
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
      contextLength:m.contextLength??null,inputModalities:m.inputModalities??[],hasRoute:routeFor.has(m.model),...selection(m)})),
    omittedModels:Math.max(0,rows.length-dossierModelLimit)
  }:{available:false,reason:offline?'No saved catalog snapshot; offline, so no request was made.':'Public catalog unavailable: '+catalogError};
  const supported=Boolean(curated || selectable.length);
  const retired=publicResearch?.status==='retired';
  const status=retired?'retired':supported?'supported':rows.length?'catalog_only':inventory?'not_listed':'unknown';
  const research=[];
  if(!retired && !inventory) research.push(offline?'No saved catalog: run free-sidekick providers refresh when a public catalog request is acceptable.':'The public catalog could not be read; retry later.');
  else if(!retired && inventory.stale) research.push('The catalog snapshot is older than a day; run free-sidekick providers refresh for current listings.');
  if(status==='catalog_only') {
    research.push(catalog.docs?'Confirm '+catalog.docs+' is the official documentation, and find the signup page.':'Find the official documentation and signup page; the catalog lists none.');
    research.push('Confirm on the official pricing page that the $0 listing is a real free tier, and record its limits and data-use terms.');
    research.push('No selectable route exists: adding one needs a curated provider and route entry and a live probe with the user\'s consent.');
  } else if ((status==='not_listed' || status==='unknown') && publicResearch) {
    research.push(...(publicResearch.unknown ?? []));
  } else if(status==='not_listed' || status==='unknown') {
    research.push('Not in the curated providers'+(inventory?' or the public catalog':'')+': find official docs, signup and free-tier terms from the provider itself.');
    research.push('The provider may be listed under another ID; try free-sidekick providers inspect <other-id>.');
  } else if (supported && !retired) {
    if(!curated) research.push('Routes name this platform but no curated provider entry exists; record its signup and terms.');
    else if(curated.trainsOnData===null) research.push('Data-use and training terms are not recorded; check the provider\'s terms.');
    if(!selectable.length) research.push('Curated provider without a selectable route.');
    if(exactCandidates) research.push(exactCandidates+' exact :free ID'+(exactCandidates===1?' is':'s are')+' selectable by exact ID without a new route, subject to the live checks in exactIdSelection; confirm data-use terms before relying on one.');
    const unrouted=rows.filter(m=>!routeFor.has(m.model) && !exactIdCandidate(m)).length;
    if(unrouted) research.push(unrouted+' catalog-listed $0 model'+(unrouted===1?'':'s')+' without a route; evaluate before adding any.');
  }
  return {id,status,...(curated?.catalogId?{platform,catalogId}:{}),
    curated:curated?{label:curated.label,signup:curated.signup??null,freeTier:curated.freeTier??null,trainsOnData:curated.trainsOnData??null,
      access:curated.cli?'cli':curated.anonymous?'anonymous_opt_in':curated.keyEnv?(curated.access??'free_key'):null,
      ...(curated.freeTierCheck?{freeTierCheck:curated.freeTierCheck}:{}),
      officialSources:[...new Set([curated.termsSource,curated.freeTierCheck?.billingGuide,curated.freeTierCheck?.limitsPage,...selectable.map(r=>r.source)].filter(Boolean))]}:null,
    routes:selectable,catalog,
    verification:{
      catalogListing:!inventory?'unknown':rows.length?'listed':'not_listed',
      catalogMeaning:'A listing shows what models.dev advertises; it does not show access, limits, or that a request will succeed.',
      runnable:'not_checked',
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
    ...(retired ? {researchBrief:{queries:[], evidenceToCollect:[], publicResearch}} : supported ? {} : {researchBrief: {
      queries: [
        id+' official API pricing free evaluation key quota overage billing',
        id+' official model documentation tool calling API compatibility',
        id+' API data retention training evaluation terms'
      ],
      evidenceToCollect: [
        'Account or key type eligible for free access and any restrictions on production use',
        'Rate and period limits, reset policy, and what happens when quota is exhausted',
        'Exact model ID, tool calling support, and compatible API endpoint',
        'Retention and training terms for prompts and tool results',
        'Request-level and account-wide fallback models: whether a failed or exhausted quota silently switches to another, possibly paid, model, and which setting takes precedence'
      ],
      record: 'For each finding, cite the provider page and date checked. Mark unanswered questions unknown.',
      ...(publicResearch?{publicResearch}:{}),
      ...(researchId && researchId!==id ? {inspectArgs:['providers','inspect',researchId,'--offline']} : {})
    }}),
    researchNeeded:research,
    ...(notes?{localResearch:notes}:{}),
    activation:'none',
    userActionToEnable:curated?(curated.existingKeyNotice ?? enableStep(curated)):null,
    ...(curated?.existingKeyNotice?{afterEligibilityConfirmed:enableStep(curated)}:{}),
    ...(curated?.keyEnv && curated.accountEnv ? {partialSetup:{
      whenOnlyKeyIsMissing:'free-sidekick keys set '+curated.id,
      whenOnlyAccountIdIsMissing:'free-sidekick keys set-account '+curated.id+' --account <id>'
    }} : {}),
    note:'Inspect only: nothing was enabled or probed, and no keys or settings were read. Enabling a provider is the user\'s explicit decision.'};
}

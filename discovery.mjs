import {mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

const catalogUrl='https://openrouter.ai/api/v1/models';
const routes=JSON.parse(await readFile(new URL('./routes.json',import.meta.url),'utf8'));

function freeInference(pricing) {
  const zero=value=>value===0 || (typeof value==='string' && /^0(?:\.0+)?$/.test(value));
  return zero(pricing?.prompt) && zero(pricing?.completion) &&
    Object.entries(pricing).every(([key,value])=>key==='discount' || value==null || zero(value));
}

async function metadata(url,signal) {
  const timeout=AbortSignal.timeout(10000);
  const response=await fetch(url,{redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
  if(!response.ok) throw Error('Catalog HTTP '+response.status);
  return (await response.json()).data;
}

export async function discoverOpenRouter(onlyModel,signal) {
  const inventory=await metadata(catalogUrl,signal);
  if(!Array.isArray(inventory)) throw Error('Expected a model catalog');
  const candidates=inventory.filter(m=>(onlyModel===undefined || m.id===onlyModel) && typeof m.id==='string' && /^[\w.-]+\/[\w.-]+:free$/.test(m.id) &&
    m.supported_parameters?.includes('tools') && freeInference(m.pricing));
  const models=[],lookupErrors=[];
  async function inspect(model) {
    try {
      const url=catalogUrl+'/'+model.id+'/endpoints';
      const detail=await metadata(url,signal);
      if(!Array.isArray(detail?.endpoints)) throw Error('Expected endpoint list');
      const endpoints=detail.endpoints.filter(e=>e.supported_parameters?.includes('tools') && freeInference(e.pricing));
      if(endpoints.length) models.push({model:model.id,route:routes.find(r=>r.platform==='openrouter' && r.model===model.id)?.id??null,
        inputModalities:model.architecture?.input_modalities??[],contextLength:model.context_length??null,
        providers:endpoints.map(e=>e.provider_name),source:url});
    } catch(error) { lookupErrors.push({model:model.id,error:error.message}); }
  }
  for(let start=0;start<candidates.length;start+=3) await Promise.all(candidates.slice(start,start+3).map(inspect));
  models.sort((a,b)=>a.model.localeCompare(b.model));
  lookupErrors.sort((a,b)=>a.model.localeCompare(b.model));
  return {observedAt:new Date().toISOString(),source:catalogUrl,catalogCandidates:candidates.length,models,lookupErrors};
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
  } else if(entry.provider==='openrouter' && entry.model.endsWith(':free')) {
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
export async function advertisedFreeModels() {
  const source='https://models.dev/api.json';
  const response=await fetch(source,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok) throw Error('Provider catalog returned HTTP '+response.status);
  const catalog=await response.json();
  if(!catalog || typeof catalog!=='object' || Array.isArray(catalog) || !Object.values(catalog).some(p=>p?.models))
    throw Error('Provider catalog has an unexpected format');
  const models=[];
  for(const p of Object.values(catalog)) {
    for(const model of Object.values(p.models??{})) {
      const cost=model.cost;
      if(model.tool_call!==true || cost?.input!==0 || cost?.output!==0 || !Object.values(cost).every(n=>n===0)) continue;
      if(typeof p.id!=='string' || typeof model.id!=='string') continue;
      models.push({provider:p.id,model:model.id,docs:typeof p.doc==='string' && p.doc.startsWith('https://')?p.doc:null,
        contextLength:contextLimit(model.limit?.context),inputModalities:modalityList(model.modalities?.input)});
    }
  }
  // One row per provider/model (the catalog keys models by name, and two keys could share an id).
  const unique=[...new Map(models.map(m=>[JSON.stringify([m.provider,m.model]),m])).values()];
  return classifySnapshot({observedAt:new Date().toISOString(),source,models:unique.sort((a,b)=>a.provider.localeCompare(b.provider)||a.model.localeCompare(b.model))});
}

let refreshing;
export async function providerInventory({force=false}={}) {
  const directory=join(homedir(),'.free-sidekick');
  const file=join(directory,'free-model-candidates.json');
  let cached;
  try {
    const parsed=JSON.parse(await readFile(file,'utf8'));
    if(Array.isArray(parsed.models) && Number.isFinite(Date.parse(parsed.observedAt))) cached=classifySnapshot(parsed);
  } catch(error) {if(error.code!=='ENOENT' && !(error instanceof SyntaxError)) throw error;}
  const age=Date.now()-Date.parse(cached?.observedAt);
  if(!force && age>=0 && age<86400000) return {report:cached,file,stale:false};
  if(!refreshing) {
    refreshing=(async()=>{
      const report=await advertisedFreeModels();
      const key=m=>JSON.stringify([m.provider,m.model]);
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

export async function providerSummary() {
  const {report,stale}=await providerInventory();
  const providers=new Map();
  for(const m of report.models) {
    const p=providers.get(m.provider)??{provider:m.provider,docs:m.docs,candidates:0,byAccess:{}};
    p.candidates++;
    p.byAccess[m.access]=(p.byAccess[m.access]??0)+1;
    providers.set(m.provider,p);
  }
  return {source:report.source,observedAt:report.observedAt,stale,byAccess:accessCounts(report.models),providers:[...providers.values()],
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
    added:report.added??null,removed:report.removed??null,changed:report.changed??null};
}

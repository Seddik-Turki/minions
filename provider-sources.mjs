import {mkdir, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {utcTimestamp as quotaCutoffTime} from './bin/history.mjs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

import {catalogJson,checkEndpointBudget,realDate,researchSource,validProviderId,recordedProviderLeads,providerRoutes,scoutModelExamples} from './discovery.mjs';

const catalog=JSON.parse(await readFile(new URL('./providers.json',import.meta.url),'utf8'));
const defaultSource='free-llm-api-hub';
export const communitySources=[
  ['mnfst','mnfst/awesome-free-llm-apis','data.json'],
  [defaultSource,'SidSharma010/free-llm-api-hub','providers.json'],
  ['open-free-llm-api','open-free-llm-api/awesome-freellm-apis','status.json'],
].map(([id,repo,file])=>({
  id,trust:'community',command:'providers sources refresh --source '+id,
  url:'https://raw.githubusercontent.com/'+repo+'/main/'+file,
  repository:'https://github.com/'+repo,
}));
communitySources.push({id:'free-llm-com',trust:'community',url:'https://free-llm.com/catalog.json',
  repository:'https://free-llm.com',command:'providers sources refresh --source free-llm-com'});
export const providerSources=[
  ...communitySources,
  {id:'models.dev',trust:'community-model-catalog',url:'https://models.dev/api.json',command:'providers refresh'},
  {id:'openrouter',trust:'first-party-endpoint-list',url:'https://openrouter.ai/api/v1/models',command:'discover openrouter'},
];
const aliases=new Map([['google-ai-studio','gemini'],['nvidia-nim','nvidia'],['google-gemini','gemini'],['cohere','cohere-direct'],
  ['groq-cloud','groq'],['ovh-ai','ovh'],['z-ai','zai'],
  ['hugging-face','huggingface'],['z-ai-zhipu-ai','zai'],['ovhcloud-ai-endpoints','ovh'],['mistral-ai','mistral']]);
function knownProvider(id) {
  return catalog.find(p=>p.id===(aliases.get(id) ?? id) || p.catalogId===id);
}

function listsLoopbackEndpoint(value) {
  if (typeof value!=='string' || !URL.canParse(value)) return false;
  const url=new URL(value);
  const host=url.hostname.replace(/\.$/,'');
  return ['http:','https:'].includes(url.protocol) &&
    (host==='localhost' || host.endsWith('.localhost') || host==='[::1]' || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host) || /^127(?:\.\d{1,3}){3}$/.test(host));
}

function listedOffer(row) {
  if(!(Object.hasOwn(row,'listedLoopbackEndpoint') || row.listedFreeTier || row.listedCategory || row.listedSignupRequirement || row.listedCredits)) return null;
  return {tier:row.listedFreeTier ?? null,category:row.listedCategory ?? null,signup:row.listedSignupRequirement ?? null,
    ...(Object.hasOwn(row,'listedLoopbackEndpoint') && {endpointScope:row.listedLoopbackEndpoint===true ? 'loopback' : row.listedLoopbackEndpoint===false ? 'non_loopback' : 'unknown'}),
    ...(row.listedCredits && {creditTerms:row.listedCredits})};
}

function changedSourceFields(changes,trackedFields) {
  if (!changes) return null;
  return changes.changed.flatMap(({provider,fields,before,after})=>
    fields.filter(field=>trackedFields.includes(field))
      .map(field=>({provider,field,before:before[field],after:after[field]})));
}

async function sourceForComparison(source) {
  try { return await savedProviderLeads(source.id); }
  catch(error) {
    if(!(error instanceof InvalidSnapshotError)) throw error;
    return {source,comparison:'unreadable_snapshot',rows:[],stale:true,lastFailure:null,readError:error.message};
  }
}

export async function uncataloguedProviderLeads() {
  const snapshots=await Promise.all(communitySources.map(sourceForComparison));
  const staleIds=new Set(snapshots.filter(snapshot=>snapshot.stale).map(snapshot=>snapshot.source.id));
  const candidates=new Map();
  for(const snapshot of snapshots) {
    for(const row of snapshot.rows) {
      if(knownProvider(row.provider)) continue;
      const lead=candidates.get(row.provider) ?? {sources:[],offerClaims:[]};
      lead.sources.push(snapshot.source.id);
      const offer=listedOffer(row);
      if(offer) lead.offerClaims.push({source:snapshot.source.id,sourceUpdatedAt:row.sourceUpdatedAt ?? null,...offer});
      candidates.set(row.provider,lead);
    }
  }
  return {
    sources:snapshots.map(({source,rows,observedAt,previousObservedAt,stale,lastFailure,changes,readError})=>({
      ...(readError && {readError}),
      source:source.id,sourceUpdatedAt:rows[0]?.sourceUpdatedAt ?? null,observedAt:observedAt ?? null,stale,lastFailure,
      previousObservedAt:previousObservedAt ?? null,
      signupChanges:changedSourceFields(changes,['listedSignupRequirement','cardRequired']),
      offerChanges:changedSourceFields(changes,['listedFreeTier','listedCategory','listedCredits','listedLoopbackEndpoint']),
    })),
    candidates:[...candidates.keys()].sort().map(provider=>{
      const {sources,offerClaims}=candidates.get(provider);
      const staleSources=sources.filter(id=>staleIds.has(id));
      return {provider,sources,...(offerClaims.length ? {offerClaims} : {}),...(staleSources.length && {staleSources}),comparisonUri:'sidekick://providers/leads/provider/'+provider};
    }),
  };
}

const omniEvidenceUrl='https://raw.githubusercontent.com/cheaper-inference/OmniRoute/HEAD/config/quality/free-catalog-evidence.json';
const groqDeprecationsUrl='https://console.groq.com/docs/deprecations.md';
const nvidiaInventoryUrl='https://integrate.api.nvidia.com/v1/models';
const electronInventoryUrl='https://api.electronhub.ai/v1/models';
const huggingFaceInventoryUrl='https://router.huggingface.co/v1/models';
// This feed records directory claims, including descriptions that quote providers.
const announcementEvidence={sourceKind:'community_directory',firstPartyCheck:'not_performed_by_lookup'};
const feedUrl='https://free-llm.com/changelog-feed';
const omniFiles={
  'omniroute-guide':{path:'docs/reference/FREE_TIERS.md',title:'OmniRoute free-tier guide'},
  'omniroute-catalog':{path:'open-sse/config/freeModelCatalog.data.ts',title:'OmniRoute active model budgets'},
  'omniroute-retired':{path:'open-sse/config/freeModelCatalog.retired.data.ts',title:'OmniRoute retired offers'}
};
function repositoryQueries(now) {
  const since=new Date(now.getTime()-365*86400000).toISOString().slice(0,10);
  return [
    ['gateway',`gateway models in:description stars:>=1000 created:>=${since}`],
    ['router',`router models in:description stars:>=100 created:>=${since}`],
    ['active-gateways',`LLM gateway in:description stars:>=100 pushed:>=${since}`],
    ['directories','free LLM API in:name,description topic:awesome-list'],
  ];
}


// Date dialect used by the directory RSS feed: optional weekday, English month,
// four-digit year and an explicit numeric offset (or GMT/UT).
function feedTimestamp(value) {
  const parts=/^(?:(Sun|Mon|Tue|Wed|Thu|Fri|Sat), )?(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) ([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))? (GMT|UT|[+-](?:[01]\d|2[0-3])[0-5]\d)$/.exec(value);
  if(!parts) throw Error('Invalid feed pubDate');
  const [,weekday,day,month,year,hour,minute,second='00',zone]=parts;
  const months='Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
  const date=year+'-'+String(months.indexOf(month)+1).padStart(2,'0')+'-'+day.padStart(2,'0');
  if(!realDate(date) || (weekday && new Date(date+'T00:00:00Z').toUTCString().slice(0,3)!==weekday)) throw Error('Invalid feed pubDate');
  const offset=zone==='GMT' || zone==='UT' ? 'Z' : zone.slice(0,3)+':'+zone.slice(3);
  return new Date(date+'T'+hour+':'+minute+':'+second+offset).toISOString();
}

function validFeedLink(url) {
  return url.origin==='https://free-llm.com' && !url.username && !url.password;
}

export function validAnnouncementId(id) {
  return typeof id==='string' && id.isWellFormed() && Boolean(id.trim()) && !/[\x00-\x1f\x7f]/.test(id);
}

function validSavedFeedEntry(entry) {
  if(!validAnnouncementId(entry?.id) || typeof entry.title!=='string' || !entry.title.trim()) return false;
  if(typeof entry.url!=='string' || !URL.canParse(entry.url) || !validFeedLink(new URL(entry.url))) return false;
  if(typeof entry.publishedAt!=='string') return false;
  const time=Date.parse(entry.publishedAt);
  return Number.isFinite(time) && new Date(time).toISOString()===entry.publishedAt;
}

export function parseDiscoveryFeed(xml) {
  if(typeof xml!=='string' || xml.includes('\0')) throw Error('Invalid discovery feed');
  // Protect literal CDATA before looking for item and field boundaries.
  const literals=[];
  const markup=xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g,(_,literal)=>
    literal===undefined ? '' : '\0'+(literals.push(literal)-1)+'\0');
  if(!markup.includes('<rss ') || !markup.trimEnd().endsWith('</rss>')) throw Error('Invalid discovery feed');
  const textValue=(item,tag,optional=false)=>{
    if(item.match(new RegExp('<'+tag+'(?=[\\s>/])','g'))?.length>1) {
      if(optional) return null;
      throw Error('Ambiguous feed '+tag);
    }
    const value=new RegExp('<'+tag+'(?:\\s[^>]*)?>([\\s\\S]*?)</'+tag+'>').exec(item)?.[1]?.trim();
    if(!value || value.includes('<')) {
      if(optional) return null;
      throw Error('Invalid feed '+tag);
    }
    return value.replace(/\x00(\d+)\x00|&(amp|quot|apos|lt|gt|#\d+|#x[\da-fA-F]+);/g,(_,index,key)=>{
      if(index!==undefined) return literals[Number(index)];
      if(!key.startsWith('#')) return {amp:'&',quot:'"',apos:"'",lt:'<',gt:'>'}[key];
      const point=key.startsWith('#x') ? parseInt(key.slice(2),16) : Number(key.slice(1));
      if(!(point===9 || point===10 || point===13 || (point>=32 && point<=0xd7ff) ||
          (point>=0xe000 && point<=0xfffd) || (point>=0x10000 && point<=0x10ffff)))
        throw Error('Invalid feed character reference in '+tag);
      return String.fromCodePoint(point);
    });
  };
  const entries=[];
  const ids=new Set();
  for(const [item] of markup.matchAll(/<item(?:\s[^>]*)?>[\s\S]*?<\/item\s*>/g)) {
    const id=textValue(item,'guid'),title=textValue(item,'title'),url=new URL(textValue(item,'link'));
    const publishedAt=feedTimestamp(textValue(item,'pubDate').trim());
    if(ids.has(id) || !title.trim() || !validAnnouncementId(id) || !validFeedLink(url)) throw Error('Invalid discovery feed entry');
    ids.add(id);
    const description=textValue(item,'description',true)?.trim();
    const chars=description ? Array.from(description) : [];
    entries.push({id,title,url:url.href,publishedAt,
      ...(chars.length && {directoryDescription:chars.slice(0,512).join('')}),
      ...(chars.length>512 && {descriptionTruncated:true})});
  }
  const starts=markup.match(/<item(?=[\s/>])/g)?.length ?? 0;
  const ends=markup.match(/<\/item\s*>/g)?.length ?? 0;
  if(!entries.length || entries.length!==starts || entries.length!==ends) throw Error('Empty or incomplete discovery feed');
  return entries;
}

async function needsScoutRefresh(id,now) {
  const files=await observationFiles(id);
  const newest=files.at(-1);
  if(!newest) return true;
  try {
    const last=await readObservation(id,newest);
    if(now.getTime()-Date.parse(last.observedAt)>=86400000) return true;
    if(!newest.endsWith('.failed.json')) {
      const previous=files.filter(name=>!name.endsWith('.failed.json')).at(-2);
      if(previous) await readObservation(id,previous);
    }
    return false;
  } catch(error) {
    if(error instanceof InvalidSnapshotError) return true;
    throw error;
  }
}

function inventoryNextLinks(header) {
  const targets=[];
  const link=/<([^<>]*)>/y;
  // Quoted parameter values can contain commas, semicolons and escaped quotes.
  const parameter=/\s*;\s*([\w!#$%&'*+.^|~-]+)(?:\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^\s;,"]+)))?/y;
  let offset=0;
  while(offset<header.length) {
    if(/[\s,]/.test(header[offset])) { offset++; continue; }
    link.lastIndex=offset;
    const entry=link.exec(header);
    if(!entry) throw Error('Invalid inventory Link header');
    offset=link.lastIndex;
    parameter.lastIndex=offset;
    let field, sawRelation=false;
    while((field=parameter.exec(header))) {
      if(field[1].toLowerCase()==='rel' && !sawRelation) {
        sawRelation=true;
        const value=field[2] ?? field[3] ?? '';
        if(!value.trim() || value.startsWith("'") || value.endsWith("'")) throw Error('Invalid inventory link relation');
        if(value.toLowerCase().split(/\s+/).includes('next')) targets.push(entry[1]);
      }
      offset=parameter.lastIndex;
    }
    while(offset<header.length && /\s/.test(header[offset])) offset++;
    if(offset<header.length && header[offset]!==',') throw Error('Invalid inventory Link header');
  }
  return targets;
}

async function inventoryRows(response,url) {
  const endpoint=new URL(url);
  const seen=new Set([endpoint.href]);
  const modelIds=new Set();
  const rows=[];
  while(true) {
    const page=await catalogJson(response);
    if(!Array.isArray(page?.data)) throw Error('Invalid model inventory');
    for(const row of page.data) {
      if(!validListedModel(row?.id) || modelIds.has(row.id)) throw Error('Invalid or duplicate inventory model');
      modelIds.add(row.id);
      rows.push(row);
    }
    const continuations=inventoryNextLinks(response.headers.get('link') ?? '');
    if(page.next!=null) continuations.push(page.next);
    if(!continuations.length) {
      if(page.has_more || !rows.length) throw Error('Incomplete model inventory');
      return rows;
    }
    const targets=new Set(continuations.map(value=>{
      if(typeof value!=='string' || !value.trim()) throw Error('Invalid inventory continuation');
      return new URL(value,endpoint).href;
    }));
    if(targets.size!==1) throw Error('Conflicting inventory continuations');
    const target=new URL([...targets][0]);
    if(target.origin!==endpoint.origin || target.pathname!==endpoint.pathname || target.username ||
       target.password || target.hash || seen.has(target.href) || seen.size>=100)
      throw Error('Invalid inventory continuation');
    seen.add(target.href);
    response=await fetch(target.href,{headers:{'User-Agent':'free-sidekick-research/1.0'},redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok) throw Error('HTTP '+response.status);
  }
}

function omniLedgerFile(digest) {
  return digest ? {sha256:digest.sha256,blobUrl:'https://api.github.com/repos/cheaper-inference/OmniRoute/git/blobs/'+digest.gitBlob} : null;
}

function omniEvidenceProviders(document) {
  if(document?.schemaVersion!==1 || !Array.isArray(document.evidence) || !document.evidence.length)
    throw Error('Invalid OmniRoute evidence ledger');
  const providers=new Map(),seen=new Set();
  for(const [index,row] of document.evidence.entries()) {
    const url=typeof row?.sourceUrl==='string' && URL.canParse(row.sourceUrl) ? new URL(row.sourceUrl) : null;
    if(!validProviderId(row?.provider) || !validListedModel(row.modelId) || !realDate(row.checkedAt) ||
      typeof row.claim!=='string' || !row.claim.trim() || !url || url.protocol!=='https:' || url.username || url.password)
      throw Error('Invalid OmniRoute evidence row at /evidence/'+index);
    const key=JSON.stringify([row.provider,row.modelId]);
    if(seen.has(key)) throw Error('Duplicate OmniRoute provider/model evidence at /evidence/'+index);
    seen.add(key);
    if(!providers.has(row.provider)) providers.set(row.provider,{id:row.provider,claims:[]});
    if(row.summary!=null && typeof row.summary!=='string') throw Error('Invalid OmniRoute summary at /evidence/'+index+'/summary');
    const claim={model:row.modelId,claim:row.claim,sourceUrl:url.href,checkedAt:row.checkedAt,summary:row.summary?.trim() || null};
    if(row.limitations!=null && typeof row.limitations!=='string')
      throw Error('Invalid OmniRoute limitations at /evidence/'+index+'/limitations');
    if(row.limitations?.trim()) claim.limitations=row.limitations;
    for(const field of ['sourceType','verifiedBy']) {
      if(row[field]==null) continue;
      if(typeof row[field]!=='string' || !row[field].trim())
        throw Error('Invalid OmniRoute attribution at /evidence/'+index+'/'+field);
      claim[field]=row[field];
    }
    providers.get(row.provider).claims.push(claim);
  }
  return [...providers.values()];
}

function groqDeprecationEntries(document) {
  const models=new Map();
  const lines=document.split(/\r?\n/);
  let sectionUrl;
  for(let i=0;i<lines.length;i++) {
    if(/^\s*#{1,6}\s/.test(lines[i])) {
      const anchor=/^\s*###\s+\[.+\]\(#([a-zA-Z0-9_-]+)\)\s*$/.exec(lines[i]);
      sectionUrl=anchor ? 'https://console.groq.com/docs/deprecations#'+anchor[1] : undefined;
    }
    if(!lines[i].trimStart().startsWith('|')) continue;
    const cells=line=>line.trim().slice(1,-1).split('|').map(cell=>cell.trim());
    const [modelHeader,dateHeader,replacementHeader]=cells(lines[i]);
    if(!['Deprecated Model','Model ID'].includes(modelHeader) || dateHeader!=='Shutdown Date' ||
       replacementHeader!=='Recommended Replacement Model ID' || !/^\s*\|(?:\s*-+\s*\|){3}\s*$/.test(lines[++i] ?? ''))
      throw Error('Unrecognized Groq deprecation table');
    const first=i+1;
    while(lines[i+1]?.trimStart().startsWith('|')) {
      const line=lines[++i],row=cells(line);
      const [model,date,replacement]=row;
      const match=/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(date ?? '');
      const shutdownDate=match && '20'+match[3]+'-'+match[1].padStart(2,'0')+'-'+match[2].padStart(2,'0');
      if(!line.trimEnd().endsWith('|') || row.length!==3 || !/^[\w./:-]+$/.test(model) || !realDate(shutdownDate) || !replacement)
        throw Error('Invalid Groq deprecation row at line '+(i+1));
      if(!models.has(model)) models.set(model,{id:model,notices:[]});
      models.get(model).notices.push({shutdownDate,replacementText:replacement,sourceLine:i+1,...(sectionUrl && {sectionUrl})});
    }
    if(i<first) throw Error('Empty Groq deprecation table');
  }
  if(!models.size) throw Error('No Groq deprecation tables');
  return [...models.values()];
}

function compareGroqNotices(previous,current) {
  if(!previous) return null;
  function index(entries) {
    const facts=new Map();
    for(const {id,notices} of entries) {
      for(const notice of notices) {
        const key=JSON.stringify([id,notice.shutdownDate,notice.replacementText]);
        if(!facts.has(key)) facts.set(key,{model:id,...notice});
      }
    }
    return facts;
  }
  const before=index(previous),after=index(current);
  const difference=(left,right)=>[...left].filter(([key])=>!right.has(key)).map(([,row])=>row);
  return {added:difference(after,before),removed:difference(before,after)};
}

function ledgerSourceUrls(file) {
  if(file.encoding!=='base64' || typeof file.content!=='string')
    throw Error('OmniRoute ledger content unavailable');
  const bytes=Buffer.from(file.content,'base64');
  const digest=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  if(digest!==file.sha) throw Error('OmniRoute ledger content differs from its revision');
  const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const urls=new Set();
  for(const [literal] of source.matchAll(/https:\/\/[^\s"'<>\x60)\\]+/g)) {
    const url=researchSource(literal);
    if(url) urls.add(url);
  }
  return [...urls].sort();
}

export async function savedOfferConditions(providerId) {
  if(providerId!==undefined && !validProviderId(providerId)) throw Error('Invalid provider ID');
  const known=providerId===undefined ? undefined : knownProvider(providerId);
  const {entries,url,observedAt,ledgerFile,stale,lastFailure,readError} =
    await scoutEvidence('omniroute-evidence',omniEvidenceUrl,false,false);
  const groups = new Map();
  for (const {id:provider,claims} of entries) {
    if(providerId!==undefined && provider!==providerId && (!known || knownProvider(provider)!==known)) continue;
    for (const {model,claim,sourceUrl,checkedAt,limitations=null} of claims) {
      const key = JSON.stringify([provider,claim,sourceUrl,checkedAt,limitations]);
      if (!groups.has(key)) groups.set(key,{provider,claim,sourceUrl,checkedAt,limitations,models:[]});
      groups.get(key).models.push(model);
    }
  }
  return {...(providerId!==undefined && {provider:providerId}),url,observedAt,ledgerFile,stale,lastFailure,...(readError && {readError}),
    groups:observedAt ? [...groups.values()] : null};
}

async function scoutEvidence(id,url,refresh,due,now,query,{model}={}) {
  if(refresh || (due && await needsScoutRefresh(id,now))) {
    try {
      const response=await fetch(url,{headers:{'User-Agent':'free-sidekick-research/1.0'},redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!response.ok) throw Error('HTTP '+response.status);
      let entries,firstPageTotal,coverage,sourceUrls,ledgerDigest;
      if(id==='directory-feed') entries=parseDiscoveryFeed(await response.text());
      else if(id==='omniroute-evidence') {
        const bytes=Buffer.from(await response.arrayBuffer());
        entries=omniEvidenceProviders(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
        ledgerDigest={
          sha256:createHash('sha256').update(bytes).digest('hex'),
          gitBlob:createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),
        };
      }
      else if(id==='groq-deprecations') entries=groqDeprecationEntries(await response.text());
      else if(id==='nvidia-inventory') {
        entries=(await inventoryRows(response,url)).map(({id})=>({id}));
      }
      else if(id==='electronhub-tools') {
        const inventory=await inventoryRows(response,url);
        entries=[];
        coverage={models:inventory.length,freeIds:0,freeIdEligibility:{listed:0,noChatEndpoint:0,unsupported:0,unknown:0}};
        for(const row of inventory) {
          if(!row.id.endsWith(':free')) continue;
          coverage.freeIds++;
          if(!Array.isArray(row.endpoints)) throw Error('Missing Electron Hub endpoints');
          if(!row.endpoints.includes('/v1/chat/completions')) {
            coverage.freeIdEligibility.noChatEndpoint++;
            continue;
          }
          if(row.metadata?.function_call!==true) {
            if(row.metadata?.function_call===false) coverage.freeIdEligibility.unsupported++;
            else coverage.freeIdEligibility.unknown++;
            continue;
          }
          coverage.freeIdEligibility.listed++;
          const pricing=row.pricing;
          const coefficient=pricing?.type==='per_request' && Number.isFinite(pricing.coefficient) && pricing.coefficient>=0
            ? pricing.coefficient : null;
          entries.push({id:row.id,model:row.id,provider:'electronhub',requestCoefficient:coefficient});
        }
      }
      else if(id==='huggingface-promotions') {
        const inventory=await inventoryRows(response,url);
        entries=[];
        coverage={models:inventory.length,providerRows:0,liveFreeStatus:{listed:0,notFree:0,unknown:0},liveFreeToolSupport:{listed:0,unsupported:0,unknown:0}};
        for(const model of inventory) {
          if(!Array.isArray(model.providers)) throw Error('Invalid Hugging Face model');
          const seenProviders=new Set();
          for(const row of model.providers) {
            if(!validProviderId(row?.provider)) throw Error('Invalid Hugging Face provider');
            if(seenProviders.has(row.provider)) throw Error('Duplicate Hugging Face provider for model '+model.id);
            seenProviders.add(row.provider);
            coverage.providerRows++;
            if(row.status!=='live') continue;
            if(row.is_free!==true) {
              if(row.is_free===false) coverage.liveFreeStatus.notFree++;
              else coverage.liveFreeStatus.unknown++;
              continue;
            }
            const priceFields=['input','output','input_cache_read','input_cache_write'];
            const prices=priceFields.map(field=>row.pricing?.[field]).filter(value=>value!=null);
            if(prices.some(value=>typeof value==='number' && value>0)) {
              coverage.liveFreeStatus.priceConflict=(coverage.liveFreeStatus.priceConflict ?? 0)+1;
              continue;
            }
            if((row.pricing!=null && (typeof row.pricing!=='object' || Array.isArray(row.pricing))) ||
               prices.some(value=>value!==0)) {
              coverage.liveFreeStatus.invalidPrice=(coverage.liveFreeStatus.invalidPrice ?? 0)+1;
              continue;
            }
            coverage.liveFreeStatus.listed++;
            if(row.supports_tools===true) {
              coverage.liveFreeToolSupport.listed++;
              entries.push({id:model.id+':'+row.provider,model:model.id,provider:row.provider,
                ...(Number.isSafeInteger(row.context_length) && row.context_length>0 && {contextLength:row.context_length}),
                ...(Number.isSafeInteger(row.max_completion_tokens) && row.max_completion_tokens>0 && {maxCompletionTokens:row.max_completion_tokens}),
                ...(typeof row.supports_structured_output==='boolean' && {supportsStructuredOutput:row.supports_structured_output})});
            } else if(row.supports_tools===false) coverage.liveFreeToolSupport.unsupported++;
            else coverage.liveFreeToolSupport.unknown++;
          }
        }
      }
      else if(Object.hasOwn(omniFiles,id)) {
        const file=await response.json();
        if(file.type!=='file' || file.path!==omniFiles[id].path || !/^[a-f0-9]{40}$/.test(file.sha)) throw Error('Invalid OmniRoute file metadata');
        if(id==='omniroute-retired') sourceUrls=ledgerSourceUrls(file);
        entries=[{id:file.sha,url:'https://api.github.com/repos/cheaper-inference/OmniRoute/git/blobs/'+file.sha,
          title:omniFiles[id].title,path:file.path}];
      }
      else {
        entries=[];
        let pageResponse=response;
        for(let page=1;;page++) {
          const data=await pageResponse.json();
          if(!Array.isArray(data?.items) || data.incomplete_results) throw Error('Incomplete repository search');
          if(!Number.isSafeInteger(data.total_count) || data.total_count<0) throw Error('Invalid repository search total');
          if(page===1) firstPageTotal=data.total_count;
          for(const item of data.items) {
            if(typeof item.full_name!=='string' || !/^[\w.-]+\/[\w.-]+$/.test(item.full_name)) throw Error('Invalid repository search hit');
            entries.push({id:item.full_name,url:'https://github.com/'+item.full_name,description:item.description ?? null,
              pushedAt:item.pushed_at ?? null});
          }
          if(data.items.length<100 || entries.length>=data.total_count || page===10) break;
          pageResponse=await fetch(url+'&page='+(page+1),{headers:{'User-Agent':'free-sidekick-research/1.0'},redirect:'error',signal:AbortSignal.timeout(15000)});
          if(!pageResponse.ok) throw Error('HTTP '+pageResponse.status);
        }
      }
      await recordObservation(id,{entries,...(ledgerDigest && {ledgerDigest,recordsLimitations:true}),...(sourceUrls && {sourceUrls}),...(coverage && {coverage}),...(query?{query,url,firstPageTotal}:{})});
    } catch(error) { await recordObservation(id,{reason:error.message},true); }
  }
  const {lastFailure,snapshots,readError,previousReadError}=await readableScoutHistory(id);
  const latest=snapshots.at(-1),previous=snapshots.at(-2);
  const identity=row=>query ? row.id.toLowerCase() : row.id;
  const oldIds=new Set(previous?.entries.map(identity));
  const entries=(latest?.entries ?? []).map(entry=>{
    if(!query || typeof entry.description!=='string' || entry.description.length<=512) return entry;
    const description=Array.from(entry.description).slice(0,512).join('');
    return description.length===entry.description.length ? entry : {...entry,description,descriptionTruncated:true};
  });
  let promotionComparison;
  if(id==='huggingface-promotions' || id==='electronhub-tools' || id==='nvidia-inventory') {
    const currentIds=new Set(entries.map(entry=>entry.id));
    promotionComparison={coverage:latest?.coverage ?? null,
      noLongerListedIds:previous ? [...oldIds].filter(key=>!currentIds.has(key)) : null};
  }
  if(id==='huggingface-promotions') {
    const changes=[];
    const prior=new Map(previous?.entries.map(entry=>[entry.id,entry]));
    for(const entry of entries) {
      const before=prior.get(entry.id);
      for(const field of ['contextLength','maxCompletionTokens']) {
        if(before && Object.hasOwn(before,field) && before[field]!==entry[field])
          changes.push({id:entry.id,field,before:before[field],after:entry[field] ?? null});
      }
    }
    promotionComparison.publishedLimitChanges=previous ? changes : null;
  }
  if(id==='electronhub-tools') {
    const changes=[];
    const prior=new Map(previous?.entries.map(entry=>[entry.id,entry]));
    for(const entry of entries) {
      const before=prior.get(entry.id);
      if(before && Object.hasOwn(before,'requestCoefficient') && Object.hasOwn(entry,'requestCoefficient') &&
         before.requestCoefficient!==entry.requestCoefficient)
        changes.push({id:entry.id,before:before.requestCoefficient,after:entry.requestCoefficient});
    }
    promotionComparison.requestCoefficientChanges=previous ? changes : null;
  }
  const currentIds=new Map();
  for(const row of entries) {
    const key=identity(row);
    if(!currentIds.has(key)) currentIds.set(key,row.id);
  }
  let sourceUrlChanges=null;
  if(id==='omniroute-retired' && previous?.sourceUrls && latest?.sourceUrls) {
    const before=new Set(previous.sourceUrls),after=new Set(latest.sourceUrls);
    sourceUrlChanges={added:[...after].filter(url=>!before.has(url)),removed:[...before].filter(url=>!after.has(url))};
  }
  if(id==='omniroute-evidence') {
    const changes=[];
    const recordsLimitations=snapshot=>snapshot?.recordsLimitations===true ||
      snapshot?.entries.some(row=>row.claims.some(claim=>Object.hasOwn(claim,'limitations')));
    const limitationChanges=recordsLimitations(previous) && recordsLimitations(latest) ? [] : null;
    const summaryChanges=previous?.entries.every(row=>row.claims.every(c=>Object.hasOwn(c,'summary'))) &&
      entries.every(row=>row.claims.every(c=>Object.hasOwn(c,'summary'))) ? [] : null;
    const prior=new Map(previous?.entries.map(row=>[row.id,row.claims]));
    for(const {id,claims} of entries) {
      if(!prior.has(id)) continue;
      const priorClaims=new Map(prior.get(id).map(claim=>[claim.model,claim]));
      for(const claim of claims) {
        const before=priorClaims.get(claim.model);
        if(before && limitationChanges && (before.limitations ?? null)!==(claim.limitations ?? null))
          limitationChanges.push({provider:id,model:claim.model,before:before.limitations ?? null,after:claim.limitations ?? null,
            beforeSourceUrl:before.sourceUrl,sourceUrl:claim.sourceUrl,beforeCheckedAt:before.checkedAt,checkedAt:claim.checkedAt});
        if(before && summaryChanges && before.summary!==claim.summary)
          summaryChanges.push({provider:id,model:claim.model,before:before.summary,after:claim.summary,
            beforeSourceUrl:before.sourceUrl,sourceUrl:claim.sourceUrl,beforeCheckedAt:before.checkedAt,checkedAt:claim.checkedAt});
        if(before && before.claim!==claim.claim)
          changes.push({provider:id,model:claim.model,before:before.claim,after:claim.claim,
            beforeSourceUrl:before.sourceUrl,sourceUrl:claim.sourceUrl,
            beforeCheckedAt:before.checkedAt,checkedAt:claim.checkedAt});
      }
    }
    promotionComparison={claimChanges:previous ? changes : null,summaryChanges,limitationChanges,
      ledgerFile:omniLedgerFile(latest?.ledgerDigest),previousLedgerFile:omniLedgerFile(previous?.ledgerDigest)};
    if(model!==undefined) {
      const listed=rows=>new Set(rows.filter(row=>row.claims.some(claim=>claim.model===model)).map(row=>row.id));
      const after=listed(entries);
      const before=listed(previous?.entries ?? []);
      promotionComparison.listingChanges=previous ? {
        newlyListedBy:[...after].filter(id=>!before.has(id)).sort(),
        noLongerListedBy:[...before].filter(id=>!after.has(id)).sort(),
      } : null;
    }
  }

  return {url:latest?.url ?? url,...(id==='groq-deprecations' && {noticeChanges:compareGroqNotices(previous?.entries,entries),...(previousReadError && {previousReadError})}),...(id==='omniroute-retired' && {sourceUrlChanges}),...(Object.hasOwn(omniFiles,id) && {previousRevision:previous?.entries[0] ?? null}),...promotionComparison,...(query?{query:latest?.query ?? query,previousQuery:previous?.query ?? null,firstPageTotal:latest?.firstPageTotal ?? null}:{}),observedAt:latest?.observedAt ?? null,stale:Boolean(lastFailure || readError),lastFailure,...(readError && {readError}),
    ...(query ? {baselineIds:previous ? oldIds : new Set(currentIds.keys())} : {}),
    previousObservedAt:previous?.observedAt ?? null,entries,newIds:previous ? [...currentIds].filter(([key])=>!oldIds.has(key)).map(([,id])=>id) : null};
}

export const announcementTypes=['provider_added','provider_removed','model_added','model_removed','other'];

function announcementType(entry) {
  const link=new URL(entry.url);
  const types=link.searchParams.getAll('type');
  return link.origin==='https://free-llm.com' && link.pathname==='/changelog' &&
    types.length===1 && announcementTypes.includes(types[0]) ? types[0] : 'other';
}

function recentFeedEntries(feed,now) {
  const end=now.getTime(),start=end-30*86400000;
  return feed.entries.filter(row=>{
    const published=Date.parse(row.publishedAt);
    return published>=start && published<=end;
  });
}

export async function savedAnnouncements(type,now=new Date(),id) {
  if(!announcementTypes.includes(type)) throw Error('Expected announcement type: '+announcementTypes.join(', '));
  if(id!==undefined && !validAnnouncementId(id)) throw Error('Expected a nonempty announcement ID');
  const feed=await scoutEvidence('directory-feed',feedUrl,false,false,now);
  return {type,...(id!==undefined && {id}),...announcementEvidence,url:feed.url,observedAt:feed.observedAt,stale:feed.stale,lastFailure:feed.lastFailure,...(feed.readError && {readError:feed.readError}),
    entries:feed.observedAt ? recentFeedEntries(feed,now).filter(row=>announcementType(row)===type && (id===undefined || row.id===id))
      .sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)) : null};
}

// The host supplies its own web search. Offline callers only read saved observations.
function offerDeadlines(today,localLeads) {
  const rechecked=new Set(localLeads.filter(lead=>lead.bundledDeadlineRecheckedAt).map(lead=>lead.provider));
  // An equal-date local confirmation supplies the same reminder as the bundled schedule.
  for(const lead of localLeads) {
    const bundled=knownProvider(lead.provider);
    if(lead.deadlines?.some(d=>!d.offerId && d.source===bundled?.termsSource &&
      d.checkedAt===bundled.termsCheckedAt && d.scheduledEnd===bundled.scheduledOfferEnd)) rechecked.add(lead.provider);
  }
  const scheduledOfferEnds=catalog.filter(provider=>provider.scheduledOfferEnd && provider.termsCheckedAt<=today && !rechecked.has(provider.id)).map(provider=>({
    provider:provider.id,scheduledEnd:provider.scheduledOfferEnd,checkedAt:provider.termsCheckedAt,
    source:provider.termsSource,recheckDue:today>=provider.scheduledOfferEnd
  }));
  for(const lead of localLeads) {
    for(const finding of lead.deadlines ?? []) {
      const bundled=knownProvider(lead.provider);
      if(!finding.offerId && bundled?.scheduledOfferEnd && finding.source===bundled.termsSource && bundled.termsCheckedAt<=today && finding.checkedAt<bundled.termsCheckedAt) continue;
      scheduledOfferEnds.push({provider:lead.provider,...(finding.offerId && {offerId:finding.offerId}),scheduledEnd:finding.scheduledEnd,
        checkedAt:finding.checkedAt,source:finding.source,recheckDue:today>=finding.scheduledEnd,origin:'local_note',
        ...(finding.conflictingFindings && {conflictingFindings:finding.conflictingFindings})});
    }
  }
  return scheduledOfferEnds.sort((a,b)=>a.scheduledEnd.localeCompare(b.scheduledEnd) || a.provider.localeCompare(b.provider));
}

export async function providerDeadlines(now=new Date()) {
  const asOf=now instanceof Date ? now.toISOString().slice(0,10) : now;
  if(!realDate(asOf)) throw Error('Expected a valid UTC calendar date YYYY-MM-DD');
  const leads=await recordedProviderLeads(asOf);
  const deadlines=offerDeadlines(asOf,leads);
  const closed=leads.flatMap(lead=>(lead.closedDeadlines ?? []).map(note=>({provider:lead.provider,...note})));
  return {asOf,due:deadlines.filter(row=>row.recheckDue),upcoming:deadlines.filter(row=>!row.recheckDue),closed};
}

export async function providerScout({refresh=false,due=false,now=new Date(),models=[],summary=false}={}) {
  if(!Array.isArray(models) || models.length>12 || models.some(name=>typeof name!=='string' || !name.trim() || name.length>128 || /[\x00-\x1f\x7f]/.test(name))) throw Error('Expected up to 12 model names');
  const refreshResults=refresh || due ? await Promise.all(communitySources.map(async source=>{
    try {
      if(due && !refresh && !await needsScoutRefresh(source.id,now)) return {source:source.id,comparison:'recent_attempt'};
      const snapshot=await refreshProviderLeads(source.id);
      return {source:source.id,comparison:snapshot.comparison,providers:snapshot.rows.length};
    } catch(error) { return {source:source.id,error:error.message}; }
  })) : [];
  const leads=await uncataloguedProviderLeads();
  const today=now.toISOString().slice(0,10);
  const month=today.slice(0,7);
  const [changelog,omniRouteGuide,omniRouteCatalog,omniRouteRetired,huggingFacePromotions,electronHubTools,nvidiaInventory,groqDeprecations,omniRouteEvidence,...searches]=await Promise.all([
    scoutEvidence('directory-feed',feedUrl,refresh,due,now),
    ...['omniroute-guide','omniroute-catalog','omniroute-retired'].map(id=>scoutEvidence(id,
      'https://api.github.com/repos/cheaper-inference/OmniRoute/contents/'+omniFiles[id].path,refresh,due,now)),
    scoutEvidence('huggingface-promotions',huggingFaceInventoryUrl,refresh,due,now),
    scoutEvidence('electronhub-tools',electronInventoryUrl,refresh,due,now),
    scoutEvidence('nvidia-inventory',nvidiaInventoryUrl,refresh,due,now),
    scoutEvidence('groq-deprecations',groqDeprecationsUrl,refresh,due,now),
    scoutEvidence('omniroute-evidence',omniEvidenceUrl,refresh,due,now),
    ...repositoryQueries(now).map(([key,query])=>scoutEvidence('repository-'+key,
      'https://api.github.com/search/repositories?q='+encodeURIComponent(query)+'&per_page=100',refresh,due,now,query)),
  ]);
  const recentAnnouncements=recentFeedEntries(changelog,now);
  changelog.recentIds=recentAnnouncements.map(row=>row.id);
  const hits=new Map();
  for(const search of searches) for(const entry of search.entries) {
    const key=entry.id.toLowerCase();
    const previous=hits.get(key);
    const queries=previous?.queries ?? [];
    if(!queries.includes(search.query)) queries.push(search.query);
    if(!previous || search.observedAt>previous.observedAt) {
      hits.set(key,{...entry,queries,observedAt:search.observedAt,metadataQuery:search.query});
    }
  }
  const dates=searches.map(s=>s.observedAt).filter(Boolean).sort();
  const baselineIds=new Set(searches.flatMap(search=>[...search.baselineIds]));
  const newIds=[...hits].filter(([key])=>!baselineIds.has(key)).map(([,entry])=>entry.id);
  const repositorySearch={observedAt:dates.at(-1) ?? null,stale:searches.some(s=>s.stale),
    coverage:{queries:searches.length,withSnapshot:dates.length,
      failedWithoutSnapshot:searches.filter(s=>!s.observedAt && s.lastFailure).length,
      staleSnapshots:searches.filter(s=>s.observedAt && s.stale).length},
    newIds:searches.every(s=>s.newIds===null)?null:newIds,entries:[...hits.values()],
    searches:searches.map(({entries,baselineIds,...status})=>({...status,count:status.observedAt ? entries.length : null,
      distinctCount:status.observedAt ? new Set(entries.map(entry=>entry.id.toLowerCase())).size : null,limit:1000}))};
  const localLeads=await recordedProviderLeads(today);
  const scheduledOfferEnds=offerDeadlines(today,localLeads);
  const recordedLeads=localLeads.filter(row=>!knownProvider(row.provider));
  const recordedOfferCounts={renewable:0,trial:0,paused_or_ended:0,paid:0,unknown:0,multiple:0,unclassified:0};
  for(const lead of recordedLeads) {
    const offers=new Set(lead.latestOfferEvidence?.findings.map(f=>f.offer));
    if(offers.size===0) recordedOfferCounts.unclassified++;
    else if(offers.size>1) recordedOfferCounts.multiple++;
    else recordedOfferCounts[offers.values().next().value]++;
  }
  omniRouteEvidence.distinctSourceUrlCount=omniRouteEvidence.observedAt
    ? new Set(omniRouteEvidence.entries.flatMap(row=>row.claims.map(claim=>claim.sourceUrl))).size : null;
  omniRouteEvidence.uncataloguedIds=omniRouteEvidence.observedAt ? omniRouteEvidence.entries
    .map(row=>row.id).filter(id=>!knownProvider(id)).sort() : null;
  const groqRoutes=providerRoutes('groq');
  const groqRows=new Map(groqDeprecations.entries.map(entry=>[entry.id,entry.notices]));
  groqDeprecations.bundledRouteCount=groqRoutes.length;
  groqDeprecations.bundledRouteMatches=groqDeprecations.observedAt ? groqRoutes
    .filter(route=>groqRows.has(route.model))
    .map(({id,model})=>({route:id,model,notices:groqRows.get(model)})) : null;
  const modelNames=models.length?[...new Set(models.map(m=>m.trim()))]:scoutModelExamples();
  const snapshots=leads.sources.filter(source=>source.observedAt);
  const unreadableCatalogs=leads.sources.filter(source=>source.readError).length;
  const catalogCoverage={
    catalogs:leads.sources.length,
    ...(unreadableCatalogs && {unreadableCatalogs}),
    withSnapshot:snapshots.length,
    failedWithoutSnapshot:leads.sources.filter(source=>!source.observedAt && source.lastFailure).length,
    staleSnapshots:snapshots.filter(source=>source.stale).length,
    candidateCount:snapshots.length ? leads.candidates.length : null,
  };
  const report={refreshResults,...leads,catalogCoverage,recordedLeads,recordedOfferCounts,changelog:{...announcementEvidence,...changelog},omniRouteGuide,omniRouteCatalog,omniRouteRetired,huggingFacePromotions,electronHubTools,nvidiaInventory,groqDeprecations,omniRouteEvidence,repositorySearch,searchBrief:{month,scheduledOfferEnds,modelNames,modelNameSource:models.length?'requested':'bundled_routes',feed:'https://free-llm.com/changelog-feed',
    modelTermsQueries:modelNames.map(name=>name+' API free pricing rate limits official documentation'),
    freeInferencing:{index:'https://freeinferencing.com/catalog-search.json',recordTemplate:'https://freeinferencing.com/provider/{id}.md'},
    queries:['LLM inference API "free tier" rate limits tool calling documentation',
      'new free inference API gateway '+month,'new free tier tool calling API '+month,...modelNames.map(m=>'free '+m+' API '+month),'LLM API free tier discontinued '+month],
    actions:[...(changelog.stale ? [changelog.observedAt
      ? 'The directory feed is stale. Date cached announcements by changelog.observedAt and inspect lastFailure or readError before reporting new activity.'
      : 'The directory feed is unavailable. Report its announcement count as unknown and inspect changelog.lastFailure or changelog.readError.'] : []),
      'On an OmniRoute retirement-ledger change, check the provider, exact model ID, reason, retiredAt and any revivedAt. Follow the cited first-party evidence. A missing ID in a public inventory establishes a listing observation for that endpoint and date; verify account eligibility and billing separately.',
      'If a model search yields only directory mentions, try its undated modelTermsQueries entry. Confirm the exact API ID, provider and account terms on the official page.',
      'Read dated feed entries and search beyond the catalogs for independently sourced candidates. When seeking hosted capacity, verify a remote offer separately for any loopback listing.',
      'For Free Inferencing, filter its index locally by model and freeKind. Open the matching provider record by its exact directory ID and verify the linked primary sources. Check the record date as well as the index asOf.',
      'Open distinct directory pages from the search results and follow provider mentions to official pricing or API terms. Save the official URL with --source, the directory URL with --discovery-source and the date with --checked-at.',
      'When official terms give a scheduled end date, include --scheduled-end YYYY-MM-DD on the offer note. For multiple promotions on one source page, reuse a distinct --offer-id for each promotion across updates. Record the offer with --offer renewable, trial, paused_or_ended, paid, or unknown, based on official API terms. Use unknown for unresolved conflicts or inaccessible terms.',
      'For scheduledOfferEnds, recheck the cited official page when recheckDue is true. Record the observed outcome and check whether a successor endpoint has different pricing.',
      'For a renewable offer, identify the free allowance, who receives it and when it resets. A key expiry date describes credential renewal. A signup credit or a daily cap on shared model supply alone leaves recurring account credit unverified. Check whether the first API request requires buying credits.',
      'Report provider identities found and renewable offers confirmed as separate counts. Count each provider once across repeated pages and mirrors. For directory announcements, count distinct event IDs. Notices with the same title, date and link can describe different providers. Use recordedOfferCounts for saved research. Inspect the dated sources before describing an offer as confirmed.',
      'Verify exact model IDs, tool support, quotas, reset, payment or phone requirements and paid overflow on official pages.',
      'Check gateway capture and upstream training separately. For comparative worker trials, check whether the provider permits competitive benchmarking and which inputs its terms allow. For ad-supported models, verify the exact model price and whether an advertising partner receives prompts, tool calls or responses even with zero data retention enabled. Record dated evidence using providers note.',
      'Before proposing account setup, run free-sidekick providers inspect <id> --offline. Check status and the listed routes for the required model and capabilities. Propose setup only for a supported provider with a suitable route. A catalog_only listing can advertise a zero-price model without a Minions route. Keep research_only, not_listed and unknown results in the research workflow.',
      'Ask before signup, credentials, settings changes or sending inputs. Use synthetic tool probes after consent.']}};
  if(!summary) return report;
  const recentEventCounts=Object.fromEntries(announcementTypes.map(type=>[type,0]));
  for(const entry of recentAnnouncements) recentEventCounts[announcementType(entry)]++;
  const summarizeInventory=({entries,...status})=>({...status,count:status.observedAt ? entries.length : null});
  const toolModelCounts=new Map();
  for(const {provider} of huggingFacePromotions.entries) {
    toolModelCounts.set(provider,(toolModelCounts.get(provider) ?? 0)+1);
  }
  const {entries:repositories,searches:queryReports,...repositoryStatus}=repositorySearch;
  return {...report,fullReportUri:'sidekick://providers/scout',
    candidates:leads.candidates.map(row=>row.provider),
    candidatesWithLoopbackListings:leads.candidates.filter(row=>row.offerClaims?.some(claim=>claim.endpointScope==='loopback')).map(row=>row.provider),
    recordedLeads:recordedLeads.map(({provider,dossierUri,latestOfferEvidence})=>({provider,dossierUri,
      ...(latestOfferEvidence && {offerCheckedAt:latestOfferEvidence.checkedAt,
        offers:[...new Set(latestOfferEvidence.findings.map(f=>f.offer))].sort()})})),
    huggingFacePromotions:{...summarizeInventory(huggingFacePromotions),
      listedToolModelsByProvider:huggingFacePromotions.observedAt ? Object.fromEntries([...toolModelCounts].sort(([a],[b])=>a.localeCompare(b))) : null},
    omniRouteEvidence:summarizeInventory(omniRouteEvidence),
    groqDeprecations:summarizeInventory(groqDeprecations),
    electronHubTools:summarizeInventory(electronHubTools),
    nvidiaInventory:summarizeInventory(nvidiaInventory),
    changelog:{...summarizeInventory(changelog),...announcementEvidence,recentEventCounts:changelog.observedAt ? recentEventCounts : null,
      latestAnnouncements:changelog.observedAt
      ? recentAnnouncements.toSorted((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).slice(0,3)
      : null},
    repositorySearch:{...repositoryStatus,count:repositoryStatus.observedAt ? repositories.length : null,
      searches:queryReports.map(({newIds,...status})=>({...status,newCount:newIds?.length ?? null}))}};

}

export function validListedModel(model) {
  return typeof model==='string' && model.length>0 && model.length<=512 && model.isWellFormed() && !/[\s\x00-\x1f\x7f]/u.test(model);
}

export async function findModelLeads(model,{promptTokens,outputTokens}={}) {
  const checkBudget=promptTokens!==undefined || outputTokens!==undefined;
  if(checkBudget && ![promptTokens,outputTokens].every(n=>Number.isSafeInteger(n) && n>0))
    throw Error('Supply positive safe integers for both token budgets');
  if(!validListedModel(model)) throw Error('Invalid model ID');
  const foldAscii=value=>value.replace(/[A-Z]/g,letter=>letter.toLowerCase());
  const folded=foldAscii(model);
  const freeVariant=model.endsWith(':free') ? null : model+':free';
  const qualifiedSuffix=model.includes('/') ? null : '/'+model;
  const claimFor=map=>map && Object.hasOwn(map,model) ? map[model] : null;
  const sources=await Promise.all(communitySources.map(async source=>{
    const saved=await sourceForComparison(source);
    const quotaHistoryUri=provider=>'sidekick://providers/leads/model/'+encodeURIComponent(model)+'/quota-history/'+source.id+'/'+provider;
    const claims=saved.rows.filter(row=>row.models.includes(model)).map(row=>({
      provider:row.provider,comparisonUri:'sidekick://providers/leads/provider/'+row.provider,
      quotaHistoryUri:quotaHistoryUri(row.provider),
      ...(row.catalogId ? {dossierUri:'sidekick://providers/research/'+row.catalogId} : {}),
      sourceCheckedAt:row.sourceCheckedAt ?? null,
      rateLimit:row.modelLimits?.find(limit=>limit.model===model)?.rateLimit ?? null,
      providerRateLimit:normalizedLimitText(row.quota),
      ...(row.listedProtocols?.length || row.listedResponsesApi!=null ? {providerApi:{
        protocols:row.listedProtocols ?? [],responsesApi:row.listedResponsesApi ?? null,
      }} : {}),
      ...(row.listedQuotaFields && {listedQuotaFields:row.listedQuotaFields}),
      ...(row.groupLimits?.length ? {unassignedGroupLimits:row.groupLimits} : {}),
      ...(source.id==='free-llm-com' && {providerOffer:listedOffer(row)}),
      listedLimitsUrl:row.listedLimitsUrl ?? null,
      cardRequired:typeof row.cardRequired==='boolean' ? row.cardRequired : null,
      displayName:claimFor(row.listedModelNames),
      context:claimFor(row.listedModelContexts),
      modality:claimFor(row.listedModelModalities),
      maxOutput:claimFor(row.listedModelOutputLimits),
    }));
    const variants=new Set();
    const qualified=new Set();
    if(!claims.length || qualifiedSuffix) {
      for(const row of saved.rows) for(const listed of row.models) {
        if(!claims.length && foldAscii(listed)===folded) variants.add(listed);
        if(qualifiedSuffix && listed.endsWith(qualifiedSuffix)) qualified.add(listed);
      }
    }
    const removals=[];
    if(saved.changes) {
      for(const row of saved.changes.changed) {
        if(row.before.models?.includes(model) && !row.after.models.includes(model))
          removals.push({provider:row.provider,quotaHistoryUri:quotaHistoryUri(row.provider),change:'model_removed_from_listing'});
      }
      for(const row of saved.changes.removedProviderModels ?? []) {
        if(row.models.includes(model)) removals.push({provider:row.provider,quotaHistoryUri:quotaHistoryUri(row.provider),change:'provider_removed_from_source'});
      }
    }
    if(removals.length) {
      for(const claim of claims) {
        const change=saved.changes.changed.find(row=>row.provider===claim.provider);
        const added=saved.changes.added.includes(claim.provider) ||
          (change?.before.models && !change.before.models.includes(model));
        claim.listedInPreviousSnapshot=!added;
      }
    }
    const listedFreeVariant=freeVariant && saved.rows.some(row=>row.models.includes(freeVariant));
    const modelInventory=source.id!=='open-free-llm-api';
    let listing='no_snapshot';
    if(saved.readError) listing='unreadable_snapshot';
    else if (saved.comparison!=='no_snapshot') {
      if (!modelInventory) listing='no_model_inventory';
      else listing=claims.length ? 'listed' : 'absent_from_snapshot';
    }
    return {source:source.id,observedAt:saved.observedAt ?? null,stale:saved.stale,listing,...(saved.readError && {readError:saved.readError}),
      ...(modelInventory && (listing==='no_snapshot' || saved.stale) ?
        {refreshCommand:'free-sidekick providers sources refresh --source '+source.id} : {}),
      ...(removals.length ? {previousObservedAt:saved.previousObservedAt,removals} : {}),
      ...(listedFreeVariant ? {listedFreeVariant:freeVariant} : {}),
      ...(qualified.size ? {qualifiedIds:[...qualified].sort()} : {}),
      ...(variants.size ? {caseVariants:[...variants].sort()} : {}),
      sourceUpdatedAt:saved.rows[0]?.sourceUpdatedAt ?? null,
      modelInventory,claims};
  }));
  const needsBaseline=sources.every(source=>!source.modelInventory || source.listing==='no_snapshot');
  const documentedLeads=catalog.filter(provider=>provider.researchOnly && provider.documentedModels?.includes(model))
    .map(provider=>{
      const details=provider.documentedModelDetails?.[model];
      const modelSource=details?.source ?? provider.documentedModelsSource;
      return {provider:provider.id,status:'research_only',source:modelSource ?? provider.termsSource,
        ...(modelSource && {termsSource:provider.termsSource}),...(details?.purpose && {purpose:details.purpose}),
        checkedAt:provider.termsCheckedAt,dossierUri:'sidekick://providers/research/'+provider.id};
    });
  const providerDeprecations=catalog.flatMap(provider=>(provider.modelDeprecations ?? [])
    .filter(notice=>notice.model===model)
    .map(notice=>({provider:provider.id,...notice})));
  const harnessObservations=catalog.filter(provider=>provider.minionsHarnessProbe?.model===model)
    .map(provider=>({provider:provider.id,...provider.minionsHarnessProbe,
      dossierUri:'sidekick://providers/research/'+provider.id}));
  const accountObservations=[];
  for(const provider of catalog) {
    const probe=provider.accountProbe;
    if(!probe) continue;
    let outcome;
    if(probe.toolRoundTrip?.models.includes(model)) outcome='tool_round_trip';
    else if(probe.incompleteToolRoundTrip?.model===model) outcome='incomplete_tool_round_trip';
    else if(probe.arithmeticOnly?.includes(model)) outcome='arithmetic_only';
    else if(probe.accessDenied?.ids.includes(model)) outcome='access_denied';
    else if(probe.advertisedFreeIds?.includes(model)) outcome='listed_only';
    else continue;
    const trial=outcome==='tool_round_trip' ? probe.toolRoundTrip :
      outcome==='incomplete_tool_round_trip' ? probe.incompleteToolRoundTrip : undefined;
    // A multi-model account probe may record pooled usage.
    const singleModel=trial?.model===model || (trial?.models?.length===1 && trial.models[0]===model);
    accountObservations.push({provider:provider.id,checkedAt:probe.date,scope:probe.scope,outcome,
      ...(trial && Object.hasOwn(trial,'reportedCost') && {reportedCost:trial.reportedCost}),
      ...(singleModel && Object.hasOwn(trial,'inputTokens') && {inputTokens:trial.inputTokens}),
      ...(singleModel && Object.hasOwn(trial,'outputTokens') && {outputTokens:trial.outputTokens}),
      ...(outcome==='incomplete_tool_round_trip' && {reason:probe.incompleteToolRoundTrip.reason}),
      dossierUri:'sidekick://providers/research/'+provider.id});
  }
  const [huggingFacePromotions,electronHubTools,nvidia,groq,omni]=await Promise.all([
    savedModelOffers('huggingface-promotions',huggingFaceInventoryUrl,model),
    savedModelOffers('electronhub-tools',electronInventoryUrl,model),
    scoutEvidence('nvidia-inventory',nvidiaInventoryUrl,false,false),
    scoutEvidence('groq-deprecations',groqDeprecationsUrl,false,false),
    scoutEvidence('omniroute-evidence',omniEvidenceUrl,false,false,undefined,undefined,{model})
  ]);
  if(checkBudget) {
    huggingFacePromotions.budget={promptTokens,outputTokens};
    huggingFacePromotions.offers=huggingFacePromotions.offers.map(offer=>({...offer,
      budgetCheck:checkEndpointBudget(null,offer,promptTokens,outputTokens)}));
  }
  const nvidiaInventory={source:nvidia.url,observedAt:nvidia.observedAt,stale:nvidia.stale,
    lastFailure:nvidia.lastFailure,...(nvidia.readError && {readError:nvidia.readError}),
    listing:nvidia.readError ? 'unreadable_snapshot' : !nvidia.observedAt ? 'no_snapshot' :
      nvidia.entries.some(entry=>entry.id===model) ? 'listed' : 'absent_from_snapshot'};
  const directoryListings=sources.filter(source=>source.claims.some(claim=>knownProvider(claim.provider)?.id==='nvidia'))
    .map(({source,observedAt,sourceUpdatedAt,stale})=>({source,observedAt,sourceUpdatedAt,stale}));
  if(directoryListings.length) {
    nvidiaInventory.directoryListings=directoryListings;
    nvidiaInventory.comparison=nvidiaInventory.listing==='listed' ? 'listed_in_both' :
      nvidiaInventory.listing==='absent_from_snapshot' ? 'directory_only_in_compared_snapshots' : 'unavailable';
  }
  const groqNotices=new Map(groq.entries.map(row=>[row.id,row.notices]));
  const notices=(groqNotices.get(model) ?? []).map(notice=>{
    const tokens=new Set(notice.replacementText.match(/[\w./:-]+/g) ?? []);
    const replacementNotices=[];
    for(const id of tokens) {
      if(groqNotices.has(id)) replacementNotices.push({model:id,notices:groqNotices.get(id)});
    }
    return replacementNotices.length ? {...notice,replacementNotices} : notice;
  });
  const groqDeprecations={source:groqDeprecationsUrl,observedAt:groq.observedAt,stale:groq.stale,
    lastFailure:groq.lastFailure,...(groq.readError && {readError:groq.readError}),
    notices:groq.observedAt ? notices : null};
  const claims=omni.observedAt && !omni.readError ? omni.entries.flatMap(({id,claims})=>
    claims.filter(claim=>claim.model===model).map(claim=>{
      const provider=knownProvider(id);
      const terms=provider?.termsSource && provider.freeTier ? {provider:provider.id,text:provider.freeTier,
        sourceUrl:provider.termsSource,checkedAt:provider.termsCheckedAt ?? null} : null;
      return {provider:id,...claim,...(terms && {providerTerms:terms})};
    })) : null;
  const omniRouteEvidence={source:omniEvidenceUrl,ledgerFile:omni.ledgerFile,previousLedgerFile:omni.previousLedgerFile,observedAt:omni.observedAt,stale:omni.stale,
    previousObservedAt:omni.previousObservedAt,listingChanges:omni.listingChanges,
    claimChanges:omni.claimChanges?.filter(change=>change.model===model) ?? null,
    limitationChanges:omni.limitationChanges?.filter(change=>change.model===model) ?? null,
    summaryChanges:omni.summaryChanges?.filter(change=>change.model===model) ?? null,
    lastFailure:omni.lastFailure,...(omni.readError && {readError:omni.readError}),
    listing:omni.readError ? 'unreadable_snapshot' : claims===null ? 'no_snapshot' :
      claims.length ? 'listed' : 'absent_from_snapshot',claims};
  return {model,sources,omniRouteEvidence,groqDeprecations,huggingFacePromotions,electronHubTools,nvidiaInventory,
    ...(providerDeprecations.length && {providerDeprecations}),
    ...(sources.some(source=>source.removals?.length) ? {removalGuidance:'A directory removal is a research lead. Check current provider evidence before retiring a route. Before moving work, verify the destination model, free terms, data handling, consent and a synthetic tool-backed call.'} : {}),
    ...(harnessObservations.length ? {harnessObservations} : {}),...(accountObservations.length ? {accountObservations} : {}),...(documentedLeads.length ? {documentedLeads} : {}),...(needsBaseline ? {refreshCommand:'free-sidekick providers sources refresh'} : {})};
}

async function readableScoutHistory(id) {
  try { return await latestObservations(id); }
  catch(error) {
    if(!(error instanceof InvalidSnapshotError)) throw error;
    return {snapshots:[],lastFailure:null,readError:error.message};
  }
}

async function savedModelOffers(id,source,model) {
  const {snapshots,lastFailure,readError}=await readableScoutHistory(id);
  const snapshot=snapshots.at(-1);
  const offers=(snapshot?.entries ?? []).filter(entry=>entry.model===model || entry.id===model);
  return {source,observedAt:snapshot?.observedAt ?? null,
    stale:Boolean(lastFailure || readError),...(readError && {readError}),
    listing:readError ? 'unreadable_snapshot' : !snapshot ? 'no_snapshot' : offers.length ? 'listed' : 'no_matching_promotion',
    offers,...((!snapshot || lastFailure) && {refreshCommand:'free-sidekick providers scout --refresh'})};
}

export async function compareProviderLeads(id) {
  if(!validProviderId(id)) throw Error('Invalid provider ID');
  const known=knownProvider(id);
  const sources=await Promise.all(communitySources.map(async source=>{
    const saved=await sourceForComparison(source);
    const claims=saved.rows.filter(row=>row.provider===id || (known && row.catalogId===known.id))
      .map(({curatedTerms,curatedTrainsOnData,...row})=>row);
    const listing=saved.readError?'unreadable_snapshot':saved.comparison==='no_snapshot'?'no_snapshot':claims.length?'listed':'absent_from_snapshot';
    return {source:source.id,url:source.url,listing,observedAt:saved.observedAt ?? null,
      stale:saved.stale,lastFailure:saved.lastFailure,...(saved.readError && {readError:saved.readError}),claims};
  }));
  let nvidiaInventory;
  if(known?.id==='nvidia') {
    const {url,observedAt,stale,lastFailure,readError,entries}=await scoutEvidence('nvidia-inventory',nvidiaInventoryUrl,false,false);
    const inventory=new Set(entries.map(row=>row.id));
    nvidiaInventory={source:url,observedAt,stale,lastFailure,...(readError && {readError}),
      count:observedAt && !readError ? inventory.size : null};
    for(const source of sources) {
      const ids=[...new Set(source.claims.flatMap(row=>row.models))].sort();
      if(!ids.length || !observedAt || readError || source.readError) {
        source.nvidiaComparisonUnavailable={
          directory:source.listing==='listed' ? (ids.length ? 'exact_ids' : 'no_exact_ids') : source.listing,
          inventory:readError ? 'unreadable_snapshot' : observedAt ? 'available' : 'no_snapshot',
        };
        continue;
      }
      const directoryOnlyIds=ids.filter(model=>!inventory.has(model));
      source.nvidiaComparison={comparedIds:ids.length,listedInBoth:ids.length-directoryOnlyIds.length,directoryOnlyIds};
    }
  }
  const listedAddresses=new Map();
  for(const source of sources) {
    for(const url of new Set(source.claims.map(row=>row.listedApiBaseUrl).filter(Boolean))) {
      if(!listedAddresses.has(url)) listedAddresses.set(url,[]);
      listedAddresses.get(url).push({source:source.source,stale:source.stale});
    }
  }
  const apiBaseUrlVariants=[...listedAddresses].map(([url,sources])=>({url,sources}));
  return {requestedId:id,dossierUri:'sidekick://providers/research/'+(known?.id ?? id),catalogId:known?.id ?? null,curatedTerms:known?.freeTier ?? null,
    accountLimitsUrl:known?.accountLimitsUrl ?? null,
    curatedTermsSource:known?.termsSource ?? null,curatedTermsCheckedAt:known?.termsCheckedAt ?? null,
    ...(nvidiaInventory && {nvidiaInventory}),
    ...(apiBaseUrlVariants.length>1 ? {apiBaseUrlVariants} : {}),sources};
}

function communitySource(id) {
  const source=communitySources.find(entry=>entry.id===id);
  if(!source) throw Error('Unknown community source: '+id);
  return source;
}
const directory=id=>join(homedir(),'.free-sidekick','provider-sources',id);

export function parseProviderLeads(document) {
  if(document?.schema_version!==1 || !Array.isArray(document.providers) || !document.providers.length) {
    throw Error('Unrecognized or empty community catalog');
  }
  const rows=new Map();
  for(const [providerIndex,row] of document.providers.entries()) {
    if(!validProviderId(row?.id) || rows.has(row.id) ||
       !Array.isArray(row.models)) {
      throw Error('Invalid or duplicate community provider row');
    }
    const invalidIndex=row.models.findIndex(model=>!validListedModel(model?.id));
    if(invalidIndex!==-1) throw new ModelIdError('invalid_model_id','/providers/'+providerIndex+'/models/'+invalidIndex+'/id');
    const known=knownProvider(row.id);
    rows.set(row.id,{
      provider:row.id, catalogId:known?.id ?? null,
      models:[...new Set(row.models.map(model=>model.id))].sort(),
      modelLimits:[],
      quota:typeof row.limits?.summary==='string' ? row.limits.summary : null,
      reset:null, cardRequired:typeof row.card_required==='boolean' ? row.card_required : null,
      trainsOnData:null, sourceCheckedAt:realDate(row.last_verified)?row.last_verified:null,
      listedResponsesApi:[true,false,'partial','unverified'].includes(row.supports_responses_api)
        ? row.supports_responses_api : null,
      sourceClaim:typeof row.notes==='string' ? row.notes.trim() || null : null,
      listedProtocols:typeof row.api_format==='string' && row.api_format.trim() ? [row.api_format.trim()] : [],
      listedDocs:researchSource(row.docs_url),
      listedLimitsUrl:researchSource(row.limits?.detail_url),
      listedEvidenceUrls:Array.isArray(row.sources)
        ? [...new Set(row.sources.map(researchSource).filter(Boolean))].sort() : [],
      listedSignupUrl:researchSource(row.signup_url),listedApiBaseUrl:researchSource(row.api_base_url),
    });
  }
  return [...rows.values()].sort((a,b)=>a.provider.localeCompare(b.provider));
}

// Accept decoded source documents. Catalog-level dates describe the listing,
// while sourceCheckedAt is reserved for a provider-specific verification date.
const modelClaimFields=new Map([
  ['listedModelNames','name'],['listedModelContexts','context'],['listedModelModalities','modality'],['listedModelOutputLimits','maxOutput'],
]);

class ModelIdError extends Error {
  constructor(code,pointer) {
    super((code==='duplicate_model_id' ? 'Duplicate' : 'Invalid')+' model ID at '+pointer);
    this.code=code;
    this.pointer=pointer;
  }
}

export function parseProviderSource(sourceId, document) {
  if(sourceId==='free-llm-api-hub') return parseProviderLeads(document);
  if(sourceId==='free-llm-com') {
    const date=document?.updated_at?.slice(0,10);
    if(document?.schema_version!==2 || !realDate(date) || !Array.isArray(document.providers) ||
      !document.providers.length || document.provider_count!==document.providers.length) throw Error('Invalid free-llm.com catalog');
    const seen=new Set();
    let modelRows=0;
    const rows=document.providers.map(item=>{
      const provider=item?.slug;
      if(!validProviderId(provider) || seen.has(provider) || !Array.isArray(item.models)) throw Error('Invalid or duplicate provider');
      seen.add(provider);
      modelRows+=item.models.length;
      const models=item.models.map(model=>model.id).filter(id=>id!==null);
      if(models.some(id=>!validListedModel(id))) throw Error('Invalid listed model');
      const signup=normalizeSignup(item.signup_requirement);
      const loopback=listsLoopbackEndpoint(item.base_url);
      const listedApiBaseUrl=loopback ? null : researchSource(item.base_url);
      const listedQuotaFields={rateLimit:normalizedLimitText(item.rate_limit),dailyLimit:normalizedLimitText(item.daily_limit)};
      return {provider,catalogId:knownProvider(provider)?.id ?? null,models:[...new Set(models)].sort(),modelLimits:[],
        sourceUpdatedAt:date,sourceCheckedAt:null,listedQuotaFields,quota:Object.values(listedQuotaFields).filter(Boolean).join('; ') || null,
        reset:null,trainsOnData:null,cardRequired:signup==='credit_card' ? true : signup==='no' ? false : null,
        listedSignupRequirement:signup,listedFreeTier:item.free_tier ?? null,listedCategory:item.category ?? null,
        listedCredits:item.credits ?? null,listedProviderUrl:researchSource(item.website),
        listedLoopbackEndpoint:loopback || (listedApiBaseUrl ? false : null),
        listedApiBaseUrl,
        listedEvidenceUrls:[researchSource(item.url)].filter(Boolean)};
    });
    if(document.model_count!==modelRows) throw Error('Invalid free-llm.com model count');
    return rows.sort((a,b)=>a.provider.localeCompare(b.provider));
  }
  if(!['mnfst','open-free-llm-api'].includes(sourceId)) throw Error('Unknown community source');
  const inventory=sourceId==='mnfst';
  const sourceUpdatedAt=inventory ? document?.lastUpdated : document?.catalog_updated_at;
  if(!realDate(sourceUpdatedAt) || !Array.isArray(document.providers) || !document.providers.length) {
    throw Error('Unrecognized or empty community catalog');
  }
  const rows=new Map();
  for(const [providerIndex,item] of document.providers.entries()) {
    const key=inventory ? item?.name : item?.slug;
    const provider=typeof key==='string' ? key.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'') : null;
    if(!validProviderId(provider) || rows.has(provider)) throw Error('Invalid or duplicate community provider row');
    const known=knownProvider(provider);
    const limits=new Map();
    const groupLimits=[];
    const modelsById=new Map();
    if(inventory) {
      if(!Array.isArray(item.models)) throw Error('Invalid model inventory');
      for(const [modelIndex,model] of item.models.entries()) {
        const rateLimit=normalizedLimitText(model?.rateLimit);
        if(model?.id===null || model?.id==='') {
          const label=typeof model.name==='string' ? model.name.trim() : '';
          if(label && rateLimit) groupLimits.push({label,rateLimit});
          continue;
        }
        if(!validListedModel(model?.id) || limits.has(model.id)) {
          const code=limits.has(model?.id) ? 'duplicate_model_id' : 'invalid_model_id';
          const pointer='/providers/'+providerIndex+'/models/'+modelIndex+'/id';
          throw new ModelIdError(code,pointer);
        }
        limits.set(model.id,rateLimit);
        modelsById.set(model.id,model);
      }
    } else if(typeof item.status!=='string' || !Number.isSafeInteger(item.free_models_count) || item.free_models_count<0) {
      throw Error('Invalid status inventory');
    }
    const models=[...limits.keys()].sort();
    const modelClaims={};
    if(inventory) {
      for(const [field,sourceField] of modelClaimFields) {
        const entries=[];
        for(const id of models) {
          const text=normalizedLimitText(modelsById.get(id)[sourceField]);
          if(text) entries.push([id,text]);
        }
        modelClaims[field]=Object.fromEntries(entries);
      }
    }
    rows.set(provider,{
      provider,catalogId:known?.id ?? null,models,
      modelLimits:models.map(model=>({model,rateLimit:limits.get(model)})),
      quota:null,reset:null,cardRequired:null,trainsOnData:null,sourceCheckedAt:null,sourceUpdatedAt,
      listedDocs:null,sourceClaim:(inventory ? item.description : item.tagline) ?? null,
      ...(inventory ? {...modelClaims,
        listedProviderUrl:researchSource(item.url),listedApiBaseUrl:researchSource(item.baseUrl),
        groupLimits:groupLimits.sort((a,b)=>a.label.localeCompare(b.label) || a.rateLimit.localeCompare(b.rateLimit))} : {listedStatus:item.status,listedModelCount:item.free_models_count,
          listedProtocols:Array.isArray(item.verified_protocols)
            ? [...new Set(item.verified_protocols.filter(value=>typeof value==='string').map(value=>value.trim()).filter(Boolean))].sort()
            : [],
          listedKeyUrl:researchSource(item.api_key_url),listedApiBaseUrl:researchSource(item.base_url)}),
    });
  }
  return [...rows.values()].sort((a,b)=>a.provider.localeCompare(b.provider));
}

function normalizedLimitText(value) {
  const rate=typeof value==='string' ? value.trim() : '';
  return rate && !/^(?:[-—–]+|not published)$/i.test(rate) ? rate : null;
}

function normalizeSignup(value) {
  const label=typeof value==='string' ? value.trim().toLowerCase() : null;
  return ['registration','phone_verification','credit_card','no'].includes(label) ? label : value ?? null;
}

function normalizeSnapshotRow(row) {
  const signup=normalizeSignup(row.listedSignupRequirement);
  if(signup!==null && signup!==row.listedSignupRequirement) {
    row={...row,listedSignupRequirement:signup,
      cardRequired:signup==='credit_card' ? true : signup==='no' ? false : row.cardRequired};
  }
  // Older snapshots used false even when no usable endpoint evidence survived.
  if(row.listedLoopbackEndpoint===false && listsLoopbackEndpoint(row.listedApiBaseUrl))
    row={...row,listedLoopbackEndpoint:true,listedApiBaseUrl:null};
  if(row.listedLoopbackEndpoint===false && !row.listedApiBaseUrl) row={...row,listedLoopbackEndpoint:null};
  if(!row.modelLimits?.some(limit=>normalizedLimitText(limit.rateLimit)!==limit.rateLimit)) return row;
  return {...row,modelLimits:row.modelLimits.map(limit=>({...limit,rateLimit:normalizedLimitText(limit.rateLimit)}))};
}

export function diffProviderSources(previous,current) {
  previous=previous.map(normalizeSnapshotRow);
  current=current.map(normalizeSnapshotRow);
  const before=new Map(previous.map(row=>[row.provider,row]));
  const after=new Map(current.map(row=>[row.provider,row]));
  const added=current.filter(row=>!before.has(row.provider)).map(row=>row.provider);
  const removedFromSource=previous.filter(row=>!after.has(row.provider)).map(row=>row.provider);
  const changed=[];
  for(const row of current) {
    const old=before.get(row.provider);
    if(!old) continue;
    // Source publication dates and Minions catalog mappings are independent of each provider listing.
    const fields=Object.keys(row).filter(key=>key!=='catalogId' && key!=='sourceUpdatedAt'
      // Pre-upgrade snapshots lack some source fields. The first observation is a baseline.
      && !(['listedQuotaFields','groupLimits',...modelClaimFields.keys(),'listedProviderUrl','listedApiBaseUrl','listedSignupUrl','listedSignupRequirement','listedKeyUrl','listedProtocols','listedResponsesApi','sourceClaim','listedLimitsUrl','listedEvidenceUrls','listedLoopbackEndpoint'].includes(key) && !Object.hasOwn(old,key))
      && JSON.stringify(old[key] ?? null)!==JSON.stringify(row[key] ?? null));
    if(fields.length) changed.push({provider:row.provider,fields,before:Object.fromEntries(fields.map(k=>[k,old[k] ?? null])),
      after:Object.fromEntries(fields.map(k=>[k,row[k]]))});
  }
  const delta={added,removedFromSource,changed};
  const removedProviderModels=removedFromSource.flatMap(provider=>{
    const models=before.get(provider).models;
    return models?.length ? [{provider,models}] : [];
  });
  if(removedProviderModels.length) delta.removedProviderModels=removedProviderModels;
  return delta;
}

async function observationFiles(id) {
  const dir=directory(id);
  let files;
  try { files=(await readdir(dir)).filter(name=>/^\d{13}(?:\.\d{3})?-[a-f0-9-]+(?:\.failed)?\.json$/.test(name)).sort(); }
  catch(error) { if(error.code!=='ENOENT') throw error; files=[]; }
  return files;
}

class InvalidSnapshotError extends Error {}

function validGroqSnapshot(entries) {
  const validNotice=n=>realDate(n?.shutdownDate) && typeof n.replacementText==='string' &&
    n.replacementText.trim().length>0 && Number.isSafeInteger(n.sourceLine) && n.sourceLine>0 &&
    (n.sectionUrl===undefined || (typeof n.sectionUrl==='string' &&
      /^https:\/\/console\.groq\.com\/docs\/deprecations#[A-Za-z0-9_-]+$/.test(n.sectionUrl)));
  return Array.isArray(entries) && entries.length>0 && entries.every(row=>
    typeof row?.id==='string' && /^[\w./:-]+$/.test(row.id) && Array.isArray(row.notices) &&
    row.notices.length>0 && row.notices.every(validNotice)) &&
    new Set(entries.map(row=>row.id)).size===entries.length;
}

async function readObservation(id,name,cutoff) {
  const text=await readFile(join(directory(id),name),'utf8');
  let observation;
  try { observation=JSON.parse(text); }
  catch { throw new InvalidSnapshotError('Invalid JSON in saved provider snapshot '+id+'/'+name); }
  const observedTime=quotaCutoffTime(observation?.observedAt);
  if(!Number.isFinite(observedTime))
    throw new InvalidSnapshotError('Missing or invalid observation time in saved provider snapshot '+id+'/'+name);
  if(cutoff!==undefined && observedTime>cutoff) return null;
  if(!name.endsWith('.failed.json') && communitySources.some(source=>source.id===id)) {
    const rows=observation.rows;
    if(!Array.isArray(rows) || !rows.every(row=>validProviderId(row?.provider) &&
        Array.isArray(row.models) && row.models.every(model=>typeof model==='string') &&
        (row.quota==null || typeof row.quota==='string') &&
        (row.modelLimits==null || (Array.isArray(row.modelLimits) && row.modelLimits.every(limit=>
          typeof limit?.model==='string' && (limit.rateLimit==null || typeof limit.rateLimit==='string'))))))
      throw new InvalidSnapshotError('Invalid provider listings in saved provider snapshot '+id+'/'+name);
    if(new Set(rows.map(row=>row.provider)).size!==rows.length)
      throw new InvalidSnapshotError('Duplicate provider ID in saved provider snapshot '+id+'/'+name);
    for(const row of rows) {
      if(!row.modelLimits?.length) continue;
      const remaining=new Set(row.models);
      if(!row.modelLimits.every(limit=>remaining.delete(limit.model)))
        throw new InvalidSnapshotError('Invalid model quota mapping in saved provider snapshot '+id+'/'+name);
    }
  }
  if(id==='omniroute-evidence' && !name.endsWith('.failed.json')) {
    if(Object.hasOwn(observation,'ledgerDigest') &&
        (typeof observation.ledgerDigest?.sha256!=='string' || !/^[0-9a-f]{64}$/.test(observation.ledgerDigest.sha256) ||
         typeof observation.ledgerDigest.gitBlob!=='string' || !/^[0-9a-f]{40}$/.test(observation.ledgerDigest.gitBlob)))
      throw new InvalidSnapshotError('Invalid OmniRoute ledger digest in '+id+'/'+name);
    const entries=observation.entries;
    if(!Array.isArray(entries) || !entries.length || !entries.every(entry=>validProviderId(entry?.id) &&
        Array.isArray(entry.claims) && entry.claims.length && entry.claims.every(claim=>
          validListedModel(claim?.model) && (claim.limitations==null || typeof claim.limitations==='string') && realDate(claim.checkedAt) && typeof claim.claim==='string' &&
          claim.claim.trim() && typeof claim.sourceUrl==='string' && URL.canParse(claim.sourceUrl) &&
          new URL(claim.sourceUrl).protocol==='https:')))
      throw new InvalidSnapshotError('Invalid OmniRoute claims in saved provider snapshot '+id+'/'+name);
  }
  if(id==='nvidia-inventory' && !name.endsWith('.failed.json')) {
    const entries=observation.entries;
    if(!Array.isArray(entries) || !entries.length || !entries.every(entry=>validListedModel(entry?.id)) ||
        new Set(entries.map(entry=>entry.id)).size!==entries.length)
      throw new InvalidSnapshotError('Invalid NVIDIA model inventory in '+id+'/'+name);
  }
  if((id==='huggingface-promotions' || id==='electronhub-tools') && !name.endsWith('.failed.json') &&
      !(Array.isArray(observation.entries) && observation.entries.every(entry=>typeof entry?.id==='string' && entry.id.length)))
    throw new InvalidSnapshotError('Invalid saved offer entries in '+id+'/'+name);
  if(id==='groq-deprecations' && !name.endsWith('.failed.json') && !validGroqSnapshot(observation.entries))
    throw new InvalidSnapshotError('Invalid Groq notices in saved provider snapshot '+id+'/'+name);
  if(id==='directory-feed' && !name.endsWith('.failed.json')) {
    const entries=observation.entries;
    if(!Array.isArray(entries) || !entries.length || !entries.every(validSavedFeedEntry) ||
        new Set(entries.map(entry=>entry.id)).size!==entries.length)
      throw new InvalidSnapshotError('Invalid announcements in saved provider snapshot '+id+'/'+name);
  }
  if(id==='omniroute-retired' && Object.hasOwn(observation,'sourceUrls') &&
      !(Array.isArray(observation.sourceUrls) && observation.sourceUrls.every(url=>typeof url==='string' && researchSource(url)===url)))
    throw new InvalidSnapshotError('Invalid OmniRoute ledger source URLs in '+id+'/'+name);
  return observation;
}

async function latestObservations(id) {
  const files=await observationFiles(id);
  const latest=files.at(-1);
  const read=name=>readObservation(id,name);
  const lastFailure=latest?.endsWith('.failed.json') ? await read(latest) : null;
  const good=files.filter(name=>!name.endsWith('.failed.json')).slice(-2);
  if(id==='groq-deprecations' && good.length===2) {
    const current=await read(good[1]);
    try { return {lastFailure,snapshots:[await read(good[0]),current]}; }
    catch(error) {
      if(!(error instanceof InvalidSnapshotError)) throw error;
      return {lastFailure,snapshots:[current],previousReadError:error.message};
    }
  }
  return {lastFailure,snapshots:await Promise.all(good.map(read))};
}

export {quotaCutoffTime};

export async function savedModelQuotaHistory(sourceId, provider, model, {summary=false,asOf}={}) {
  communitySource(sourceId);
  if(!validProviderId(provider)) throw Error('Invalid source provider ID');
  if(!validListedModel(model)) throw Error('Invalid model ID');
  let cutoff;
  if(asOf!==undefined) {
    cutoff=quotaCutoffTime(asOf);
    if(!Number.isFinite(cutoff))
      throw Error('Expected --as-of UTC timestamp YYYY-MM-DDTHH:mm:ss[.sss]Z');
  }
  const files=await observationFiles(sourceId);
  let observations=0;
  const transitions=[];
  let transitionCount=0, last=null, lastVerified=null;
  let latestListingCheck=null;
  const listingHistory={firstListedAt:null,reappearances:0,latestReappearance:null};
  for(const file of files) {
    const observation=await readObservation(sourceId,file,cutoff);
    if(observation===null) continue;
    observations++;
    const failed=file.endsWith('.failed.json');
    const row=failed ? null : observation.rows.find(item=>item.provider===provider);
    let status;
    if(failed) status='refresh_failed';
    else if(sourceId==='open-free-llm-api') status='no_model_inventory';
    else if(!row?.models?.includes(model)) status='not_listed';
    else status='listed';
    if(status==='listed') {
      if(listingHistory.firstListedAt===null) listingHistory.firstListedAt=observation.observedAt;
      else if(latestListingCheck?.status==='not_listed') {
        listingHistory.reappearances++;
        listingHistory.latestReappearance={lastNotListedAt:latestListingCheck.observedAt,
          nextListedAt:observation.observedAt,interveningUnverifiedObservations:latestListingCheck.laterUnverifiedObservations};
      }
    }
    if(status==='listed' || status==='not_listed') {
      const continued=latestListingCheck?.status===status && latestListingCheck.laterUnverifiedObservations===0;
      latestListingCheck={status,observedAt:observation.observedAt,
        consecutiveObservations:continued ? latestListingCheck.consecutiveObservations+1 : 1,laterUnverifiedObservations:0};
    } else if(latestListingCheck) {
      latestListingCheck.laterUnverifiedObservations++;
    }
    const rateLimit=normalizedLimitText(row?.modelLimits?.find(item=>item.model===model)?.rateLimit);
    const providerRateLimit=status==='listed' ? normalizedLimitText(row.quota) : null;
    if(last && last.status===status && last.rateLimit===rateLimit && last.providerRateLimit===providerRateLimit) {
      last.lastObservedAt=observation.observedAt;
      last.observations++;
    } else {
      last={status,rateLimit,providerRateLimit,firstObservedAt:observation.observedAt,
        lastObservedAt:observation.observedAt,observations:1};
      transitionCount++;
      if(!summary) transitions.push(last);
    }
    if(status==='listed' || status==='not_listed') lastVerified=last;
  }
  return {source:sourceId,provider,model,observations,...(asOf!==undefined && {asOf}),latestListingCheck,listingHistory,
    ...(summary?{transitionCount,latestTransition:last,
      ...(lastVerified && lastVerified!==last && {lastVerifiedTransition:lastVerified})}:{transitions})};
}

export async function savedProviderLeads(id=defaultSource) {
  const source=communitySource(id);
  const {lastFailure,snapshots}=await latestObservations(id);
  const status={source,lastFailure,stale:lastFailure!==null};
  if(!snapshots.length) return {...status,comparison:'no_snapshot',rows:[],changes:null};
  const current=snapshots.at(-1);
  return {...status,observedAt:current.observedAt,comparison:snapshots.length===1?'baseline':'compared',
    previousObservedAt:snapshots.length===2?snapshots[0].observedAt:null,
    changes:snapshots.length===2?diffProviderSources(snapshots[0].rows,current.rows):null,
    rows:current.rows.map(row=>{
      const known=knownProvider(row.provider);
      return {...normalizeSnapshotRow(row),catalogId:known?.id ?? null,curatedTerms:known?.freeTier ?? null,curatedTrainsOnData:known?.trainsOnData ?? null};
    })};
}

export async function savedLeadChanges(id) {
  const {rows,changes,...status}=await savedProviderLeads(id);
  if(!changes) return {...status,changes:null};
  const changed=changes.changed.map(({provider,fields,before,after})=>{
    const details={};
    for(const field of fields) {
      if(field==='models') {
        const previous=new Set(before.models), current=new Set(after.models);
        details.models={added:[...current].filter(model=>!previous.has(model)),
          removedFromSource:[...previous].filter(model=>!current.has(model))};
      } else if(modelClaimFields.has(field)) {
        const old=new Map(Object.entries(before[field])), next=new Map(Object.entries(after[field]));
        details[field]=[];
        for(const model of new Set([...old.keys(),...next.keys()])) {
          if(old.get(model)!==next.get(model)) details[field].push({model,before:old.get(model) ?? null,after:next.get(model) ?? null});
        }
      } else if(field==='modelLimits') {
        const previous=new Map((before.modelLimits ?? []).map(row=>[row.model,row]));
        const current=new Map((after.modelLimits ?? []).map(row=>[row.model,row]));
        details.modelLimits=[];
        for(const model of new Set([...previous.keys(),...current.keys()])) {
          const old=previous.get(model), next=current.get(model);
          if(!old || !next || old.rateLimit!==next.rateLimit)
            details.modelLimits.push({model,before:old ? {rateLimit:old.rateLimit} : null,
              after:next ? {rateLimit:next.rateLimit} : null});
        }
      } else details[field]={before:before[field],after:after[field]};
    }
    const output={provider,details};
    if(details.models?.added.length && details.models.removedFromSource.length && details.listedModelNames) {
      const uniqueNames=names=>{
        const lookup=new Map();
        for(const [model,name] of Object.entries(names)) lookup.set(name,lookup.has(name) ? null : model);
        return lookup;
      };
      const previous=uniqueNames(before.listedModelNames),current=uniqueNames(after.listedModelNames);
      const added=new Set(details.models.added);
      const candidates=[];
      for(const removed of details.models.removedFromSource) {
        const name=before.listedModelNames[removed],replacement=current.get(name);
        if(previous.get(name)===removed && added.has(replacement)) candidates.push({name,removed,added:replacement});
      }
      if(candidates.length) output.sameNameCandidates=candidates;
    }
    return output;
  });
  return {...status,changes:{...changes,changed}};
}

export async function providerLeadChanges(id,sourceId) {
  if(!validProviderId(id)) throw Error('Invalid provider ID');
  const known=knownProvider(id);
  const matches=provider=>provider===id || (known && knownProvider(provider)?.id===known.id);
  const selected=sourceId===undefined ? communitySources : [communitySource(sourceId)];
  const sources=await Promise.all(selected.map(async source=>{
    const {changes,...status}=await savedLeadChanges(source.id);
    if(!changes) return {...status,changes:null};
    const filtered={
      added:changes.added.filter(matches),
      removedFromSource:changes.removedFromSource.filter(matches),
      changed:changes.changed.filter(row=>matches(row.provider))
    };
    const inventories=changes.removedProviderModels?.filter(row=>matches(row.provider));
    if(inventories?.length) filtered.removedProviderModels=inventories;
    return {...status,changes:filtered};
  }));
  return {provider:id,sources};
}

export async function savedCreditTerms() {
  const {rows,observedAt,stale,lastFailure}=await savedProviderLeads('free-llm-com');
  const claims=rows.filter(row=>typeof row.listedCredits==='string' && row.listedCredits.trim())
    .map(row=>{
      const known=knownProvider(row.provider);
      return {provider:row.provider,listedFreeTier:row.listedFreeTier ?? null,creditTerms:row.listedCredits,
        listedProviderUrl:row.listedProviderUrl ?? null,curatedTermsSource:known?.termsSource ?? null};
    });
  return {source:'free-llm-com',observedAt:observedAt ?? null,sourceUpdatedAt:rows[0]?.sourceUpdatedAt ?? null,
    stale,lastFailure,providerCount:observedAt ? rows.length : null,claims:observedAt ? claims : null};
}

export async function savedQuotaChanges(id) {
  const {changes,...status}=await savedLeadChanges(id);
  const quotaChanges=changes ? changes.changed.flatMap(({provider,details})=>
    (details.modelLimits ?? []).filter(({before,after})=>before && after)
      .map(({model,before,after})=>({provider,model,before:before.rateLimit,after:after.rateLimit}))) : null;
  const report={...status,quotaChanges};
  for(const {provider,details} of changes?.changed ?? []) {
    if(details.quota) (report.providerQuotaChanges ??= []).push({provider,...details.quota});
    if(details.listedQuotaFields) (report.providerQuotaFieldChanges ??= []).push({provider,...details.listedQuotaFields});
    if(details.groupLimits) (report.groupQuotaChanges ??= []).push({provider,...details.groupLimits});
  }
  return report;
}

export async function savedReplacementCandidates(id) {
  const {changes,...status}=await savedLeadChanges(id);
  const candidates=changes ? changes.changed.flatMap(({provider,sameNameCandidates=[]})=>
    sameNameCandidates.map(candidate=>({provider,...candidate}))) : null;
  return {...status,candidates};
}

async function recordObservation(id, fields, failed=false) {
  const dir=directory(id);
  await mkdir(dir,{recursive:true});
  const time=performance.timeOrigin+performance.now();
  const timestamp=new Date(time).toISOString();
  const file=join(dir,time.toFixed(3)+'-'+randomUUID()+(failed?'.failed':'')+'.json');
  const temp=file+'.tmp';
  try { await writeFile(temp,JSON.stringify({observedAt:timestamp,...fields})); await rename(temp,file); }
  finally { await rm(temp,{force:true}); }
}

export async function refreshProviderLeads(id=defaultSource) {
  const source=communitySource(id);
  let response,rows;
  try {
    response=await fetch(source.url,{redirect:'error',headers:{'User-Agent':'free-sidekick-research/1.0'},signal:AbortSignal.timeout(15000)});
    if(!response.ok) throw Error('Community catalog HTTP '+response.status);
    rows=parseProviderSource(id,await response.json());
  } catch(error) {
    const reason=!response?'fetch_failed':response.ok?'invalid_catalog':'http_error';
    const failure={reason,httpStatus:response?.status ?? null};
    if(error instanceof ModelIdError) failure.validation={code:error.code,pointer:error.pointer};
    await recordObservation(id,failure,true);
    throw error;
  }
  await recordObservation(id,{rows});
  try {
    return await savedProviderLeads(id);
  } catch(error) {
    throw Error('Saved a new '+id+' snapshot, but could not report its comparison: '+error.message,{cause:error});
  }
}

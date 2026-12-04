import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {communitySources,compareProviderLeads,findModelLeads,refreshProviderLeads} from '../provider-sources.mjs';

const args=process.argv.slice(2);
const measureTokens=args.includes('--tokens');
const encoding=measureTokens ? createRequire(import.meta.url)('js-tiktoken').getEncoding('o200k_base') : null;
const fixtureDir=args.find(arg=>arg!=='--tokens') ?? fileURLToPath(new URL('./fixtures/provider-sources/',import.meta.url));
const home=await mkdtemp(join(tmpdir(),'minions-provider-comparison-'));
process.env.USERPROFILE=process.env.HOME=home;
// Hold the refresh clock constant when measuring tokens; the ISO string keeps its original byte length.
const render=value=>JSON.stringify(value,(key,v)=>key==='observedAt' && v ? '2026-12-02T00:00:00.000Z' : v,2)+'\n';
const bytes=value=>Buffer.byteLength(render(value));
let pendingFixture;
try {
  const snapshots=[];
  const modelListings=new Map();
  const quotaFieldsByProvider=new Map();
  const knownLimit=value=>{
    const text=typeof value==='string' ? value.trim() : '';
    return text && !/^(?:not published|[-–—]+)$/i.test(text) ? text : null;
  };
  for(const source of communitySources) {
    const filename=source.id+'.'+source.url.split('/').at(-1);
    const directory=source.id==='free-llm-com' ? join(fixtureDir,'..') : fixtureDir;
    pendingFixture=join(directory,filename);
    const fixture=await readFile(pendingFixture,'utf8');
    pendingFixture=undefined;
    for(const provider of JSON.parse(fixture).providers) {
      const id=provider.slug ?? provider.id ?? provider.name?.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
      if(source.id==='free-llm-com') {
        quotaFieldsByProvider.set(id,{rateLimit:knownLimit(provider.rate_limit),dailyLimit:knownLimit(provider.daily_limit)});
      }
      for(const entry of provider.models ?? []) {
        if(!entry.id) continue;
        if(!modelListings.has(entry.id)) modelListings.set(entry.id,[]);
        modelListings.get(entry.id).push({source:source.id,provider:id,providerRateLimit:source.id==='free-llm-com' ?
          Object.values(quotaFieldsByProvider.get(id)).filter(Boolean).join('; ') || null : provider.limits?.summary ?? null,
          listedQuotaFields:source.id==='free-llm-com' ? quotaFieldsByProvider.get(id) : null,
          providerApi:source.id==='free-llm-api-hub' && (provider.api_format || provider.supports_responses_api!=null)
            ? {protocols:provider.api_format ? [provider.api_format] : [],responsesApi:provider.supports_responses_api ?? null} : null,
          listedLimitsUrl:provider.limits?.detail_url ?? null,displayName:source.id==='free-llm-com' ? null : entry.name ?? null,
          cardRequired:typeof provider.card_required==='boolean' ? provider.card_required :
            provider.signup_requirement==='credit_card' ? true : provider.signup_requirement==='no' ? false : null});
      }
    }
    globalThis.fetch=async url=>{
      assert.equal(String(url),source.url);
      return new Response(fixture);
    };
    snapshots.push(await refreshProviderLeads(source.id));
  }
  globalThis.fetch=()=>{ throw Error('Comparison must use saved reports'); };
  const expected=new Map();
  for(const snapshot of snapshots) {
    for(const {curatedTerms,curatedTrainsOnData,...claim} of snapshot.rows) {
      const id=claim.catalogId ?? claim.provider;
      if(!expected.has(id)) expected.set(id,new Map());
      const rows=expected.get(id);
      if(!rows.has(snapshot.source.id)) rows.set(snapshot.source.id,[]);
      rows.get(snapshot.source.id).push(claim);
    }
  }
  const sizes=[];
  const targetedTokens=[];
  for(const [id,rows] of expected) {
    const report=await compareProviderLeads(id);
    assert.deepEqual(report.sources.map(s=>s.source),snapshots.map(s=>s.source.id));
    for(const source of report.sources) {
      const claims=rows.get(source.source) ?? [];
      assert.deepEqual(source.claims,claims,id);
      if(source.source==='free-llm-com') for(const claim of source.claims) {
        assert.deepEqual(claim.listedQuotaFields,quotaFieldsByProvider.get(claim.provider),claim.provider);
      }
      assert.equal(source.listing,claims.length?'listed':'absent_from_snapshot',id);
    }
    sizes.push(bytes(report));
    if(encoding) targetedTokens.push(encoding.encode(render(report)).length);
  }
  const modelBytes=[],modelTokens=[],multipleProviders=[];
  let listingsWithLimitsUrl=0;
  const limitsUrls=new Set();
  for(const [model,listings] of modelListings) {
    const report=await findModelLeads(model);
    const matches=report.sources.flatMap(s=>s.claims.map(c=>({source:s.source,provider:c.provider,providerRateLimit:c.providerRateLimit,
      listedQuotaFields:c.listedQuotaFields ?? null,providerApi:c.providerApi ?? null,
      listedLimitsUrl:c.listedLimitsUrl,displayName:c.displayName,cardRequired:c.cardRequired})));
    const byListing=(a,b)=>a.source.localeCompare(b.source) || a.provider.localeCompare(b.provider);
    assert.deepEqual(matches.sort(byListing),listings.sort(byListing),model);
    for(const claim of matches) {
      if(claim.listedLimitsUrl) {
        listingsWithLimitsUrl++;
        limitsUrls.add(claim.listedLimitsUrl);
      }
    }
    const providers=new Set();
    for(const {source,provider} of matches) {
      const row=snapshots.find(s=>s.source.id===source).rows.find(r=>r.provider===provider);
      providers.add(row.catalogId ?? provider);
    }
    if(providers.size>1) multipleProviders.push(model);
    modelBytes.push(bytes(report));
    if(encoding) modelTokens.push(encoding.encode(render(report)).length);
  }
  const leaves=new Map();
  for(const id of modelListings.keys()) {
    const leaf=id.split('/').at(-1);
    if(!leaves.has(leaf)) leaves.set(leaf,[]);
    leaves.get(leaf).push(id);
  }
  const collisions=[];
  for(const [leaf,ids] of leaves) {
    if(ids.length<2) continue;
    const report=await findModelLeads(leaf);
    let withinSource=false;
    for(const source of report.sources) {
      const listed=ids.filter(id=>modelListings.get(id).some(row=>row.source===source.source));
      assert.deepEqual(source.qualifiedIds ?? [],listed.filter(id=>id!==leaf).sort(),leaf);
      assert.equal(source.claims.length,(modelListings.get(leaf) ?? []).filter(row=>row.source===source.source).length);
      if(listed.length>1) withinSource=true;
    }
    collisions.push({leaf,ids:ids.sort(),crossSourceOnly:!withinSource});
  }
  sizes.sort((a,b)=>a-b);
  console.log(JSON.stringify({sourceRows:snapshots.map(s=>s.rows.length),providers:expected.size,
    modelNameCollisions:{distinctLeaves:leaves.size,collisions},
    exactModels:{count:modelListings.size,multipleProviders,listingsWithLimitsUrl,distinctLimitsUrls:limitsUrls.size,smallestBytes:Math.min(...modelBytes),
      largestBytes:Math.max(...modelBytes),...(encoding && {smallestTokens:Math.min(...modelTokens),largestTokens:Math.max(...modelTokens)})},
    allSourcesBytes:snapshots.reduce((sum,s)=>sum+bytes(s),0),smallest:sizes[0],
    largest:sizes.at(-1),allTargetedBytes:sizes.reduce((sum,n)=>sum+n,0),
    ...(encoding && {o200kBase:{allSources:snapshots.reduce((sum,s)=>sum+encoding.encode(render(s)).length,0),
      smallest:Math.min(...targetedTokens),largest:Math.max(...targetedTokens),
      allTargeted:targetedTokens.reduce((sum,n)=>sum+n,0)}})},null,2));
} catch(error) {
  if(error.code!=='ENOENT' || !pendingFixture) throw error;
  console.error('Missing catalog fixture '+error.path+'. Pass the bench/fixtures/provider-sources directory from a Minions checkout, keeping its sibling free-llm-com.catalog.json.');
  process.exitCode=1;
} finally {
  await rm(home,{recursive:true,force:true});
}

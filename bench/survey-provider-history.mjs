import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {parseProviderSource, findModelLeads, refreshProviderLeads, savedModelQuotaHistory, savedLeadChanges, savedQuotaChanges, providerLeadChanges} from '../provider-sources.mjs';

const tip='96fcf4a2f93050b545eb35cca4d568cebf80d1e2';
const repo=process.argv[2];
const cli=fileURLToPath(new URL('../bin/free-sidekick.mjs',import.meta.url));
function reportTokens(report) {
  // Keep the local refresh clock from changing the token counts on each replay.
  const text=JSON.stringify(report,(key,value)=>['observedAt','previousObservedAt'].includes(key) && value
    ? '2026-12-02T00:00:00.000Z' : value,2)+'\n';
  return encoding.encode(text).length;
}

// Derive the compact quota-history summary from the full transition list. A trailing
// refresh failure or missing inventory keeps the last listed/not_listed state as
// lastVerifiedTransition; a history with no verified observation has none.
function expectedQuotaSummary({transitions,...common}) {
  const latestTransition=transitions.at(-1) ?? null;
  const lastVerifiedTransition=transitions.findLast(({status})=>status==='listed' || status==='not_listed');
  return {...common,transitionCount:transitions.length,latestTransition,
    ...(lastVerifiedTransition && lastVerifiedTransition!==latestTransition && {lastVerifiedTransition})};
}
// Check one saved local history without replaying the catalog: the summary must match
// the full history it compresses.
const summaryCheck=process.argv.indexOf('--check-quota-summary');
if(summaryCheck>=0) {
  if(summaryCheck!==2 || process.argv.length!==6) {
    console.error('Usage: survey-provider-history.mjs --check-quota-summary SOURCE PROVIDER MODEL');
    process.exit(2);
  }
  const [source,provider,model]=process.argv.slice(3);
  const history=await savedModelQuotaHistory(source,provider,model);
  const summary=await savedModelQuotaHistory(source,provider,model,{summary:true});
  assert.deepEqual(summary,expectedQuotaSummary(history));
  console.log(JSON.stringify(summary,null,2));
  process.exit(0);
}

const encoding=process.argv.includes('--tokens') ? createRequire(import.meta.url)('js-tiktoken').getEncoding('o200k_base') : null;
if (!repo) throw Error('Pass the path to a clone of mnfst/awesome-free-llm-apis');
const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'});
// Model identical batches, one per fixed minute, within one fresh day.
const batchIndex=process.argv.indexOf('--batch-plan');
let batchPlan;
if(batchIndex>=0) {
  const args=process.argv.slice(batchIndex+1);
  if((batchIndex!==2 && batchIndex!==3) || args.length!==3 || args.some(n=>!(/^[1-9]\d*$/.test(n)) || !Number.isSafeInteger(Number(n))) ||
      Number(args[0])>1440) throw Error('Usage: survey-provider-history.mjs [CLONE] --batch-plan BATCHES(1..1440) REQUESTS_PER_BATCH TOKENS_PER_BATCH');
  const [batches,requests,tokens]=args.map(Number);
  batchPlan={batches,requests,tokens};
}
if(batchIndex===2) {
  const directory=new URL('./fixtures/provider-sources/',import.meta.url);
  const manifest=JSON.parse(await readFile(new URL('sources.json',directory),'utf8'));
  const source=manifest.sources.find(entry=>entry.id==='mnfst');
  const raw=await readFile(new URL(source.file,directory),'utf8');
  const {createHash}=await import('node:crypto');
  assert.equal(createHash('sha256').update(raw.replaceAll('\r\n','\n')).digest('hex'),source.sha256);
  const rows=parseProviderSource('mnfst',JSON.parse(raw));
  console.log(JSON.stringify({tip:source.commit,...evaluateBatchPlan(rows,batchPlan)},null,2));
  process.exit(0);
}
const revisions=git('rev-list','--first-parent','--reverse',tip,'--','data.json').trim().split(/\s+/);
const auditListingHistory=process.argv.includes('--audit-listing-history');
const listingSnapshots=[];
const revisionFlag=process.argv.indexOf('--quota-history-revision');
const selectedRevision=revisionFlag<0 ? null : process.argv[revisionFlag+1];
if(revisionFlag>=0 && !revisions.includes(selectedRevision)) {
  throw Error('Pass the full commit ID of a data.json revision in the pinned first-parent history');
}
if(auditListingHistory && selectedRevision) throw Error('--audit-listing-history needs the full revision history');
const home=await mkdtemp(join(tmpdir(),'minions-catalog-history-'));
process.env.HOME=process.env.USERPROFILE=home;
const bytes=value=>Buffer.byteLength(JSON.stringify(value,null,2)+'\n');
// Classify only fully specified, like-for-like catalog claims. Monetary, qualified and
// approximate claims have no single ordering here. K and M denote decimal multiples.
function exactQuota(text) {
  if(typeof text!=='string') return null;
  const values=new Map();
  for(const part of text.split(/,\s+/)) {
    const match=/^((?:[1-9]\d{0,2}(?:,\d{3})+|0|[1-9]\d*))([KM]?) (RPM|RPD|TPM|TPD|req\/hr)$/.exec(part);
    if(!match || values.has(match[3])) return null;
    const magnitude=BigInt(match[1].replaceAll(',',''))*({K:1000n,M:1000000n,'':1n}[match[2]]);
    values.set(match[3],magnitude);
  }
  return values;
}
function evaluateBatchPlan(rows,batchPlan) {
  const {batches,requests,tokens}=batchPlan;
  // Consecutive fixed minute buckets starting at an hour boundary.
  const peakHourlyRequests=BigInt(Math.min(60,batches))*BigInt(requests);
  const needed=new Map([['RPM',BigInt(requests)],['TPM',BigInt(tokens)],
    ['RPD',BigInt(batches)*BigInt(requests)],['TPD',BigInt(batches)*BigInt(tokens)]]);
  const directRoutes=createRequire(import.meta.url)('../routes.json').filter(route=>route.transport==='direct');
  const listings=rows.flatMap(row=>{
    const labels=new Map(row.modelLimits.map(entry=>[entry.model,entry.rateLimit]));
    return row.models.map(model=>{
      const rateLimit=labels.get(model) ?? null;
      const limits=exactQuota(rateLimit);
      const missing=[], exceeded=[];
      for(const [unit,required] of needed) {
        if(!limits?.has(unit)) missing.push(unit);
        else if(required>limits.get(unit)) exceeded.push(unit);
      }
      if(limits?.has('req/hr') && peakHourlyRequests>limits.get('req/hr')) exceeded.push('req/hr');
      // A dynamic per-model ceiling proves infeasibility above the ceiling.
      // The actual allocation below it remains unknown.
      const scopedDaily=/^((?:[1-9]\d{0,2}(?:,\d{3})+|0|[1-9]\d*)) RPD total; <=((?:[1-9]\d{0,2}(?:,\d{3})+|0|[1-9]\d*)) RPD\/model \(dynamic\)$/.exec(rateLimit);
      if(scopedDaily) {
        const dailyRequests=needed.get('RPD');
        if(dailyRequests>BigInt(scopedDaily[1].replaceAll(',',''))) exceeded.push('RPD total');
        if(dailyRequests>BigInt(scopedDaily[2].replaceAll(',',''))) exceeded.push('RPD/model');
      }
      const builtInDirectRouteIds=directRoutes.filter(route=>route.platform===(row.catalogId ?? row.provider) &&
        route.model===model).map(route=>route.id);
      return {provider:row.provider,model,rateLimit,missing,exceeded,builtInDirectRouteIds,
        status:exceeded.length?'exceeds':missing.length?'unknown':'withinFourLimits'};
    });
  });
  return {...batchPlan,listings};
}
function quotaDirection({before,after}) {
  const old=exactQuota(before), current=exactQuota(after);
  if(!old || !current || old.size!==current.size || [...old.keys()].some(unit=>!current.has(unit))) return 'notComparable';
  const lower=[...old].some(([unit,value])=>current.get(unit)<value);
  const higher=[...old].some(([unit,value])=>current.get(unit)>value);
  if(lower && higher) return 'mixed';
  if(lower) return 'lower';
  if(higher) return 'higher';
  return 'equal';
}
const result={tip,revisions:revisions.length,rejected:[],comparisons:0,unchanged:0,added:0,removedFromSource:0,
  changedProviders:0,fullBytes:0,compactBytes:0};
// Pair exact provider IDs only within contiguous runs of valid observations.
const absentSince=new Map();
result.retainedModelQuotaChanges=[];
result.returnedListings=[];
// Count source rows per revision, including revisions rejected by the adapter.
const coverage={missingId:0,emptyId:0,explicitNullId:0,withLimitText:0,withMatchingNamedLimit:0};
result.sourceRowCoverage=coverage;
const addressChanges={};
for(const field of ['url','baseUrl']) addressChanges[field]={firstListed:0,withdrawn:0,replaced:[]};
result.sourceAddressChanges=addressChanges;
const claimTypes={context:'sourceContextChanges',modality:'sourceModalityChanges',maxOutput:'sourceOutputLimitChanges'};
const changedPairs=new Map();
for(const name of Object.values(claimTypes)) {
  result[name]={continuingPairs:0,changedClaims:0,distinctChangedPairs:0,freeTierQualified:0};
  changedPairs.set(name,new Set());
}
const crossProviderFields=['context','maxOutput','modality','rateLimit'];
const sharedModels=new Set();
const crossProvider={modelRevisionGroups:0,distinctModels:0,
  partlyPublished:Object.fromEntries(crossProviderFields.map(field=>[field,0])),
  differingPublishedText:Object.fromEntries(crossProviderFields.map(field=>[field,0]))};
result.crossProvider=crossProvider;
const repeatedSharedLimits={providerRevisionGroups:0,modelListings:0,maxModelsPerGroup:0,providers:[]};
const sharedLimitProviders=new Set();
result.repeatedSharedLimits=repeatedSharedLimits;
const missingModels=new Map();
const modelRemovals={count:0,listedElsewhereAtRemoval:0,returns:[]};
result.modelRemovals=modelRemovals;
// A label can propose a replacement only within one provider and one comparison.
function uniqueModelsByName(row) {
  const byName=new Map();
  for(const [id,name] of Object.entries(row.listedModelNames ?? {})) {
    byName.set(name,byName.has(name) ? null : id);
  }
  return byName;
}
function modelClaims(row,id) {
  return {rateLimit:row.modelLimits.find(limit=>limit.model===id)?.rateLimit ?? null,
    context:row.listedModelContexts?.[id] ?? null,modality:row.listedModelModalities?.[id] ?? null,
    maxOutput:row.listedModelOutputLimits?.[id] ?? null};
}
const inventoryCounts={continuingProviderPairs:0,equalSize:0,changedAtEqualSize:[]};
result.inventoryCounts=inventoryCounts;
result.sameNameClaimComparisons=[];
result.sameNameIdChanges=[];
result.displayNameChanges={comparablePairs:0,changes:[]};
const idsByDisplayName=new Map();
const simultaneousDisplayNames=new Set();
let previousModels=new Map();
let previousAddresses=new Map();
const ambiguousModelLeaves=new Set();
const idStudy=()=>({acceptedRevisions:0,revisionsWithAmbiguity:0,ambiguousGroups:0,atTip:[]});
const leafStudy=result.modelIdLeaves=idStudy();
result.modelIdNormalization={lowercase:idStudy(),withoutFreeSuffix:idStudy()};
const idRules=[
  ['leaf', id=>id.split('/').at(-1), leafStudy],
  ['key', id=>id.toLowerCase(), result.modelIdNormalization.lowercase],
  ['key', id=>id.replace(/:free$/, ''), result.modelIdNormalization.withoutFreeSuffix],
];
async function auditRemovedModels(previous, current, totals) {
  const expected=new Map();
  for(const row of previous) {
    const next=current.get(row.provider);
    for(const model of row.models) {
      if(next?.models.includes(model)) continue;
      const removals=expected.get(model) ?? [];
      removals.push({provider:row.provider,quotaHistoryUri:'sidekick://providers/leads/model/'+encodeURIComponent(model)+'/quota-history/mnfst/'+row.provider,change:next?'model_removed_from_listing':'provider_removed_from_source'});
      expected.set(model,removals);
    }
  }
  for(const [model,removals] of expected) {
    const source=(await findModelLeads(model)).sources.find(row=>row.source==='mnfst');
    const providers=[...current.values()].filter(row=>row.models.includes(model)).map(row=>row.provider).sort();
    const byProvider=(a,b)=>a.provider.localeCompare(b.provider);
    assert.deepEqual(source.removals.slice().sort(byProvider),removals.sort(byProvider),model);
    assert.deepEqual(source.claims.map(row=>row.provider).sort(),providers,model);
    assert.equal(source.listing,providers.length?'listed':'absent_from_snapshot',model);
    for(const claim of source.claims) {
      const earlier=previous.find(row=>row.provider===claim.provider);
      assert.equal(claim.listedInPreviousSnapshot,earlier?.models.includes(model) ?? false,model);
    }
    totals.lookups++;
    totals.providerModelRemovals+=removals.length;
    if(providers.length) totals.stillListed++;
    if(removals.length>1) totals.removedAtMultipleProviders++;
  }
}
if(process.argv.includes('--audit-removals'))
  result.removalLookupAudit={lookups:0,providerModelRemovals:0,stillListed:0,removedAtMultipleProviders:0};
const replacementReports=[];
let comparisonBytes=0;
const cliTokens={changes:0,replacements:0};
const cliGroups=Object.fromEntries(['withCandidates','withoutCandidates'].map(key=>
  [key,{comparisons:0,changes:0,replacements:0,smallerReports:0}]));
const quotaGroups=Object.fromEntries(['withQuotaChanges','withoutQuotaChanges'].map(key=>
  [key,{comparisons:0,changes:0,quotas:0,smallerReports:0}]));
const studyReversals=process.argv.includes('--quota-reversals');
const activeListings=new Map();
const listingRuns=[];
function recordQuotaSnapshot(revision, rows) {
  const present=new Set();
  for(const row of rows) for(const {model,rateLimit} of row.modelLimits) {
    const key=JSON.stringify([row.provider,model]);
    present.add(key);
    if(!activeListings.has(key)) {
      const run={provider:row.provider,model,transitions:[]};
      activeListings.set(key,run);
      listingRuns.push(run);
    }
    const run=activeListings.get(key);
    if(!run.transitions.length || run.transitions.at(-1).rateLimit!==rateLimit) {
      run.transitions.push({revision,rateLimit});
    }
  }
  for(const key of activeListings.keys()) if(!present.has(key)) activeListings.delete(key);
}
let previousRevision;
let previous;
try {
  // A rejected immediate predecessor starts a new baseline in the full replay too.
  const index=revisions.indexOf(selectedRevision);
  const snapshots=selectedRevision ? revisions.slice(Math.max(0,index-1),index+1) : revisions;
  for(const revision of snapshots) {
    const raw=git('show',revision+':data.json');
    const sourceRows=JSON.parse(raw).providers;
    const addresses=new Map(sourceRows.map(provider=>[provider.name,provider]));
    assert.equal(addresses.size,sourceRows.length,'duplicate provider name in source address comparison');
    for(const provider of sourceRows) {
      const prior=previousAddresses.get(provider.name);
      if(prior) {
        for(const [field,changes] of Object.entries(addressChanges)) {
          const before=prior[field] || null, after=provider[field] || null;
          if(before===after) continue;
          if(before===null) changes.firstListed++;
          else if(after===null) changes.withdrawn++;
          else changes.replaced.push({revision,provider:provider.name,before,after});
        }
      }
      const namedLimits=new Set(provider.models.filter(model=>typeof model.id==='string' && model.id)
        .map(model=>model.rateLimit));
      for(const model of provider.models) {
        if(!Object.hasOwn(model,'id')) { coverage.missingId++; continue; }
        if(model.id==='') { coverage.emptyId++; continue; }
        if(model.id!==null) continue;
        coverage.explicitNullId++;
        const limit=model.rateLimit;
        if(typeof limit!=='string' || !limit.trim() || /^(?:[-—–]+|not published)$/i.test(limit.trim())) continue;
        coverage.withLimitText++;
        if(namedLimits.has(limit)) coverage.withMatchingNamedLimit++;
      }
    }
    previousAddresses=addresses;
    globalThis.fetch=async()=>new Response(raw);
    let full;
    try { full=await refreshProviderLeads('mnfst'); }
    catch(error) {
      const report=await savedLeadChanges('mnfst');
      if(report.lastFailure?.reason!=='invalid_catalog') throw error;
      if(auditListingHistory) listingSnapshots.push(null);
      result.rejected.push({revision,reason:error.message,validation:report.lastFailure.validation});
      activeListings.clear();
      previousModels.clear();
      missingModels.clear();
      previous=undefined;
      absentSince.clear();
      continue;
    }
    if(auditListingHistory) listingSnapshots.push({time:full.observedAt,
      keys:new Set(full.rows.flatMap(row=>row.models.map(model=>JSON.stringify([row.provider,model]))))});
    if(studyReversals) recordQuotaSnapshot(revision,full.rows);
    const models=new Map();
    const byId=new Map();
    for(const provider of sourceRows) {
      const currentNames=new Map();
      const sharedLimits=new Map();
      for(const model of provider.models) {
        if(!model.id) continue;
        if(typeof model.name==='string' && model.name.trim()) {
          const nameKey=JSON.stringify([provider.name,model.name]);
          if(!idsByDisplayName.has(nameKey)) idsByDisplayName.set(nameKey,new Set());
          idsByDisplayName.get(nameKey).add(model.id);
          if(currentNames.has(nameKey) && currentNames.get(nameKey)!==model.id) simultaneousDisplayNames.add(nameKey);
          currentNames.set(nameKey,model.id);
        }
        const limit=model.rateLimit?.trim();
        if(limit && /\bshared\b/i.test(limit)) {
          if(!sharedLimits.has(limit)) sharedLimits.set(limit,new Set());
          sharedLimits.get(limit).add(model.id);
        }
        const key=JSON.stringify([provider.name,model.id]);
        models.set(key,model);
        if(!byId.has(model.id)) byId.set(model.id,[]);
        byId.get(model.id).push(model);
        const prior=previousModels.get(key);
        if(!prior) continue;
        const beforeName=prior.name?.trim(), afterName=model.name?.trim();
        if(beforeName && afterName) {
          result.displayNameChanges.comparablePairs++;
          if(beforeName!==afterName) result.displayNameChanges.changes.push({
            revision,provider:provider.name,id:model.id,beforeName,afterName
          });
        }
        for(const [field,name] of Object.entries(claimTypes)) {
          const counts=result[name];
          counts.continuingPairs++;
          const before=prior[field] ?? null, after=model[field] ?? null;
          if(before===after) continue;
          counts.changedClaims++;
          changedPairs.get(name).add(key);
          if([before,after].some(value=>typeof value==='string' && /\bfree\b/i.test(value))) counts.freeTierQualified++;
        }
      }
      for(const ids of sharedLimits.values()) {
        if(ids.size<2) continue;
        sharedLimitProviders.add(provider.name);
        repeatedSharedLimits.providerRevisionGroups++;
        repeatedSharedLimits.modelListings+=ids.size;
        repeatedSharedLimits.maxModelsPerGroup=Math.max(repeatedSharedLimits.maxModelsPerGroup,ids.size);
      }
    }
    for(const [id,listings] of byId) {
      if(listings.length<2) continue;
      sharedModels.add(id);
      crossProvider.modelRevisionGroups++;
      for(const field of crossProviderFields) {
        const values=listings.map(row=>row[field]?.trim()).filter(value=>value && !/^(?:[-\u2013\u2014]+|not published)$/i.test(value));
        if(values.length && values.length<listings.length) crossProvider.partlyPublished[field]++;
        if(new Set(values).size>1) crossProvider.differingPublishedText[field]++;
      }
    }
    for(const [key,prior] of previousModels) {
      if(models.has(key)) continue;
      modelRemovals.count++;
      if(byId.has(prior.id)) modelRemovals.listedElsewhereAtRemoval++;
      missingModels.set(key,{removedAt:revision,rateBeforeRemoval:prior.rateLimit ?? null});
    }
    for(const key of models.keys()) {
      if(!missingModels.has(key)) continue;
      const [provider,model]=JSON.parse(key);
      const removal=missingModels.get(key);
      modelRemovals.returns.push({provider,model,...removal,returnedAt:revision,
        absentRevisions:revisions.indexOf(revision)-revisions.indexOf(removal.removedAt),rateOnReturn:models.get(key).rateLimit ?? null});
      missingModels.delete(key);
    }
    for(const [name,normalize,study] of idRules) {
      const groups=new Map();
      for(const id of byId.keys()) {
        const key=normalize(id);
        if(!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(id);
      }
      const ambiguous=[...groups].filter(([,ids])=>ids.length>1);
      study.acceptedRevisions++;
      if(ambiguous.length) study.revisionsWithAmbiguity++;
      study.ambiguousGroups+=ambiguous.length;
      if(name==='leaf') for(const [leaf] of ambiguous) ambiguousModelLeaves.add(leaf);
      if(revision===tip) study.atTip=ambiguous.map(([key,ids])=>({[name]:key,ids:ids.sort()}));
    }
    previousModels=models;
    if(previous) {
      const current=new Map(full.rows.map(row=>[row.provider,row]));
      if(result.removalLookupAudit) await auditRemovedModels(previous,current,result.removalLookupAudit);
      for(const prior of previous) {
        const next=current.get(prior.provider);
        if(!next) continue;
        const nextLimits=new Map(next.modelLimits.map(item=>[item.model,item.rateLimit]));
        const sameInventory=prior.models.length===next.models.length && prior.models.every(id=>next.models.includes(id));
        inventoryCounts.continuingProviderPairs++;
        if(prior.models.length===next.models.length) {
          inventoryCounts.equalSize++;
          if(!sameInventory) inventoryCounts.changedAtEqualSize.push({
            previousRevision,revision,provider:prior.provider,modelCount:next.models.length,
            removed:prior.models.filter(id=>!next.models.includes(id)),
            added:next.models.filter(id=>!prior.models.includes(id)),
          });
        }
        for(const {model,rateLimit:before} of prior.modelLimits) {
          if(!nextLimits.has(model)) continue;
          const after=nextLimits.get(model);
          if(before!==after) result.retainedModelQuotaChanges.push({
            previousRevision,revision,provider:prior.provider,model,before,after,sameInventory
          });
        }
        const nextByName=uniqueModelsByName(next);
        for(const [name,removed] of uniqueModelsByName(prior)) {
          const added=nextByName.get(name);
          if(removed && added && !next.models.includes(removed) && !prior.models.includes(added)) {
            result.sameNameIdChanges.push({revision,provider:prior.provider,name,removed,added});
            const before=modelClaims(prior,removed),after=modelClaims(next,added);
            const fields=Object.keys(before);
            result.sameNameClaimComparisons.push({revision,provider:prior.provider,removed,added,before,after,
              changed:fields.filter(field=>before[field]!==null && after[field]!==null && before[field]!==after[field]),
              unknown:fields.filter(field=>before[field]===null || after[field]===null)});

          }
        }
      }
      const quotaReport=await savedQuotaChanges('mnfst');
      const sharedCounts=result.sharedQuotaComparisons ??= {provider:0,group:0,onlyShared:0};
      if(quotaReport.providerQuotaChanges?.length) sharedCounts.provider++;
      if(quotaReport.groupQuotaChanges?.length) sharedCounts.group++;
      if(!quotaReport.quotaChanges.length && (quotaReport.providerQuotaChanges?.length || quotaReport.groupQuotaChanges?.length))
        sharedCounts.onlyShared++;
      const key=row=>JSON.stringify([row.provider,row.model]);
      const sortClaims=(a,b)=>key(a).localeCompare(key(b));
      const expectedQuota=result.retainedModelQuotaChanges.filter(row=>row.revision===revision)
        .map(({provider,model,before,after})=>({provider,model,before,after}));
      assert.deepEqual([...quotaReport.quotaChanges].sort(sortClaims),expectedQuota.sort(sortClaims));
      const delta=await savedLeadChanges('mnfst');
      const {added,removedFromSource,changed}=delta.changes;
      if(process.argv.includes('--provider-changes')) {
        const counts=result.providerLookup ??= {queries:0,added:0,removed:0,changed:0,withdrawnModels:0};
        // Compare equivalent source coverage: three individual CLI reports versus one provider lookup.
        const otherSources=await Promise.all(['free-llm-api-hub','open-free-llm-api'].map(id=>savedLeadChanges(id)));
        const oneSourceBytes=bytes(delta);
        let revisionLookupBytes=0;
        const allSourceBytes=[delta,...otherSources].reduce((sum,source)=>sum+bytes(source),0);
        const sizes=result.providerLookupBytes ??= {
          changed:{queries:0,allSources:0,oneProvider:0,smaller:0,oneSource:0,smallerThanOneSource:0},
          unchanged:{queries:0,allSources:0,oneProvider:0,smaller:0,oneSource:0,smallerThanOneSource:0}
        };
        const rows=[...previous,...current.values()];
        const canonical=new Map(rows.map(row=>[row.provider,row.catalogId ?? row.provider]));
        for(const id of new Set(canonical.values())) {
          const match=provider=>canonical.get(provider)===id;
          const report=await providerLeadChanges(id);
          const source=report.sources.find(item=>item.source.id==='mnfst');
          const scoped=await providerLeadChanges(id,'mnfst');
          assert.deepEqual(scoped,{provider:id,sources:[source]});
          result.scopedProviderLookupBytes=(result.scopedProviderLookupBytes ?? 0)+bytes(scoped);
          const expected={added:added.filter(match),removedFromSource:removedFromSource.filter(match),
            changed:changed.filter(row=>match(row.provider))};
          const inventories=previous.filter(row=>match(row.provider) && !current.has(row.provider) && row.models.length)
            .map(({provider,models})=>({provider,models}));
          if(inventories.length) expected.removedProviderModels=inventories;
          assert.deepEqual(source.changes,expected);
          const group=(expected.added.length || expected.removedFromSource.length || expected.changed.length)
            ? sizes.changed : sizes.unchanged;
          const focusedBytes=bytes(report);
          group.queries++;
          group.allSources+=allSourceBytes;
          group.oneSource+=oneSourceBytes;
          group.smallerThanOneSource+=focusedBytes<oneSourceBytes;
          revisionLookupBytes+=focusedBytes;
          group.oneProvider+=focusedBytes;
          group.smaller+=focusedBytes<allSourceBytes;
          counts.queries++;
          counts.added+=expected.added.length;
          counts.removed+=expected.removedFromSource.length;
          counts.changed+=expected.changed.length;
          counts.withdrawnModels+=inventories.reduce((sum,row)=>sum+row.models.length,0);
        }
        const sweep=result.providerSweepBytes ??= {comparisons:0,allSources:0,individualLookups:0,allSourcesSmaller:0};
        sweep.comparisons++;
        sweep.allSources+=allSourceBytes;
        sweep.individualLookups+=revisionLookupBytes;
        sweep.allSourcesSmaller+=allSourceBytes<revisionLookupBytes;
      }
      const candidates=changed.flatMap(({provider,sameNameCandidates=[]})=>
        sameNameCandidates.map(candidate=>({provider,...candidate})));
      const provenance={source:'mnfst',previousRevision,revision};
      comparisonBytes+=bytes({...provenance,report:delta});
      replacementReports.push({...provenance,candidates});
      if(encoding) {
        const group=cliGroups[candidates.length ? 'withCandidates' : 'withoutCandidates'];
        group.comparisons++;
        const counts={};
        for(const command of ['changes','replacements']) {
          const report=JSON.parse(execFileSync(process.execPath,[cli,'providers','leads',command,'--source','mnfst'],{encoding:'utf8'}));
          if(command==='changes') assert.deepEqual(report,delta);
          else {
            const {changes,...status}=delta;
            assert.deepEqual(report,{...status,candidates});
          }
          counts[command]=reportTokens(report);
          cliTokens[command]+=counts[command];
          group[command]+=counts[command];
        }
        if(counts.replacements<counts.changes) group.smallerReports++;
        const quotaCli=JSON.parse(execFileSync(process.execPath,[cli,'providers','leads','quotas','--source','mnfst'],{encoding:'utf8'}));
        assert.deepEqual(quotaCli,quotaReport);
        const quotas=reportTokens(quotaCli);
        const quotaGroup=quotaGroups[expectedQuota.length ? 'withQuotaChanges' : 'withoutQuotaChanges'];
        quotaGroup.comparisons++;
        quotaGroup.changes+=counts.changes;
        quotaGroup.quotas+=quotas;
        if(quotas<counts.changes) quotaGroup.smallerReports++;
      }
      const order=(a,b)=>a.provider.localeCompare(b.provider) || a.removed.localeCompare(b.removed);
      assert.deepEqual(candidates.map(c=>({revision,...c})).sort(order),result.sameNameIdChanges.filter(c=>c.revision===revision).sort(order));
      assert.deepEqual(delta.changes.removedProviderModels ?? [],
        previous.filter(row=>!current.has(row.provider) && row.models.length)
          .map(({provider,models})=>({provider,models})));
      const recreated=new Map(previous.map(row=>[row.provider,structuredClone(row)]));
      for(const id of removedFromSource) assert.ok(recreated.delete(id));
      for(const id of added) {
        assert.ok(!recreated.has(id));
        recreated.set(id,current.get(id));
      }
      for(const {provider,details} of changed) {
        const row=recreated.get(provider);
        for(const [key,change] of Object.entries(details)) {
          if(key==='models') {
            row.models=row.models.filter(id=>!change.removedFromSource.includes(id)).concat(change.added).sort();
          } else if(['listedModelNames','listedModelContexts','listedModelModalities','listedModelOutputLimits'].includes(key)) {
            const claims=new Map(Object.entries(row[key]));
            for(const {model,before,after} of change) {
              assert.equal(claims.get(model) ?? null,before);
              if(after===null) claims.delete(model);
              else claims.set(model,after);
            }
            row[key]=Object.fromEntries(claims);
          } else if(key==='modelLimits') {
            const limits=new Map(row.modelLimits.map(({model,rateLimit})=>[model,{rateLimit}]));
            for(const {model,before,after} of change) {
              assert.deepEqual(limits.get(model) ?? null,before);
              if(after===null) limits.delete(model);
              else limits.set(model,after);
            }
            row.modelLimits=[...limits.keys()].sort().map(model=>({model,...limits.get(model)}));
          } else {
            assert.deepEqual(row[key],change.before);
            row[key]=change.after;
          }
        }
      }
      assert.equal(recreated.size,current.size);
      for(const [id,row] of recreated) {
        // Publication time is source-wide and intentionally excluded from provider changes.
        assert.deepEqual({...row,sourceUpdatedAt:current.get(id).sourceUpdatedAt},current.get(id));
      }
      for(const provider of removedFromSource) absentSince.set(provider,revision);
      for(const provider of added) {
        if(absentSince.has(provider)) {
          result.returnedListings.push({provider,removedAt:absentSince.get(provider),returnedAt:revision});
          absentSince.delete(provider);
        }
      }
      result.comparisons++;
      if(!added.length && !removedFromSource.length && !changed.length) result.unchanged++;
      result.added+=added.length;
      result.removedFromSource+=removedFromSource.length;
      result.changedProviders+=changed.length;
      result.fullBytes+=bytes(full);
      result.compactBytes+=bytes(delta);
    }
    previousRevision=revision;
    previous=full.rows;
  }
  // Recheck both IDs at the pinned tip. A missing provider is distinct from
  // a continuing provider dropping a model. Neither proves endpoint status.
  if(previous) {
    // Per-listing ceilings for one fresh minute, considered independently.
    // Do not add ceilings across models: some share a provider or account limit.
    const pairedMinuteLimits=previous.flatMap(row=>row.modelLimits.flatMap(({model,rateLimit})=>{
      const limits=exactQuota(rateLimit);
      return limits?.has('RPM') && limits.has('TPM') ? [{provider:row.provider,model,limits}] : [];
    }));
    result.minuteBatchScenarios=[250,1000,4000].map(tokensPerRequest=>{
      const requestsPerTask=2;
      const examples=pairedMinuteLimits.map(({provider,model,limits})=>{
        const requestBound=limits.get('RPM')/BigInt(requestsPerTask);
        const tokenBound=limits.get('TPM')/BigInt(tokensPerRequest*requestsPerTask);
        return {provider,model,requestBound:Number(requestBound),combinedBound:Number(
          requestBound<tokenBound ? requestBound : tokenBound)};
      });
      return {requestsPerTask,tokensPerRequest,pairedListings:examples.length,
        reducedListings:examples.filter(row=>row.combinedBound<row.requestBound).length,examples};
    });
    if(batchPlan) result.batchPlan=evaluateBatchPlan(previous,batchPlan);
    const tipRows=new Map(previous.map(row=>[row.provider,new Set(row.models)]));
    result.replacementTipChecks=result.sameNameIdChanges.map(({revision,provider,removed,added})=>{
      const models=tipRows.get(provider);
      return {revision,provider,removed,added,providerListed:Boolean(models),
        removedIdListed:models?.has(removed) ?? null,addedIdListed:models?.has(added) ?? null};
    });
  }
  for(const change of inventoryCounts.changedAtEqualSize) {
    const candidates=result.sameNameIdChanges.filter(candidate=>
      candidate.revision===change.revision && candidate.provider===change.provider);
    change.sameNameCandidates=candidates.length;
    change.unpairedRemoved=change.removed.filter(id=>!candidates.some(candidate=>candidate.removed===id));
    change.unpairedAdded=change.added.filter(id=>!candidates.some(candidate=>candidate.added===id));
  }
  leafStudy.distinctAmbiguousLeaves=ambiguousModelLeaves.size;
  result.displayNames={providerNamePairs:idsByDisplayName.size,
    multipleIds:[...idsByDisplayName].filter(([,ids])=>ids.size>1).map(([key,ids])=>{
      const [provider,name]=JSON.parse(key);
      return {provider,name,ids:[...ids],listedTogether:simultaneousDisplayNames.has(key)};
    })};
  repeatedSharedLimits.providers=[...sharedLimitProviders].sort();
  crossProvider.distinctModels=sharedModels.size;
  for(const [name,pairs] of changedPairs) result[name].distinctChangedPairs=pairs.size;
  result.retainedQuotaDirections={lower:0,higher:0,mixed:0,equal:0,notComparable:0};
  for(const change of result.retainedModelQuotaChanges) result.retainedQuotaDirections[quotaDirection(change)]++;
  if(encoding) result.quotaCliOutputTokens=quotaGroups;
  if(encoding) result.cliOutputTokens={...cliTokens,groups:cliGroups};
  result.replacementReportBytes={allChanges:comparisonBytes,
    candidatesOnly:replacementReports.reduce((sum,report)=>sum+bytes(report),0)};
  if(auditListingHistory) {
    const keys=new Set(listingSnapshots.flatMap(snapshot=>snapshot ? [...snapshot.keys] : []));
    const returned=[];
    const historyBytes={full:0,summary:0,smaller:0};
    for(const key of keys) {
      const [provider,model]=JSON.parse(key);
      const sightings=listingSnapshots.flatMap((s,i)=>s?.keys.has(key) ? [i] : []);
      let latestReappearance=null, reappearances=0;
      for(let j=1;j<sightings.length;j++) {
        const start=sightings[j-1]+1, end=sightings[j];
        const lastOmission=listingSnapshots.slice(start,end).findLastIndex(s=>s!==null);
        if(lastOmission<0) continue;
        const i=start+lastOmission;
        latestReappearance={lastNotListedAt:listingSnapshots[i].time,nextListedAt:listingSnapshots[end].time,
          interveningUnverifiedObservations:end-i-1};
        reappearances++;
      }
      const history=await savedModelQuotaHistory('mnfst',provider,model);
      const summary=await savedModelQuotaHistory('mnfst',provider,model,{summary:true});
      assert.deepEqual(summary,expectedQuotaSummary(history));
      const fullBytes=bytes(history), summaryBytes=bytes(summary);
      historyBytes.full+=fullBytes;
      historyBytes.summary+=summaryBytes;
      historyBytes.smaller+=summaryBytes<fullBytes;
      assert.deepEqual(history.listingHistory,{firstListedAt:listingSnapshots[sightings[0]].time,reappearances,latestReappearance});
      if(reappearances) returned.push({provider,model,reappearances});
    }
    console.log(JSON.stringify({tip,revisions:listingSnapshots.length,checkedPairs:keys.size,historyBytes,
      reappearances:returned.reduce((n,row)=>n+row.reappearances,0),returned},null,2));
  } else if(selectedRevision) {
    const comparison=replacementReports.find(row=>row.revision===selectedRevision);
    const changes=comparison ? result.retainedModelQuotaChanges.filter(row=>row.revision===selectedRevision)
      .map(({provider,model,before,after})=>({provider,model,before,after})) : null;
    const rejected=result.rejected.some(row=>row.revision===selectedRevision);
    console.log(JSON.stringify({source:'mnfst',revision:selectedRevision,
      previousRevision:comparison?.previousRevision ?? null,
      status:comparison ? 'compared' : rejected ? 'invalid_catalog' : 'baseline',changes},null,2));
  } else if(studyReversals) {
    const changed=listingRuns.filter(run=>run.transitions.length>1);
    const endpointEqual=changed.filter(({transitions})=>transitions[0].rateLimit===transitions.at(-1).rateLimit);
    const everPublished=new Set(listingRuns.filter(run=>run.transitions.some(t=>t.rateLimit!==null))
      .map(run=>JSON.stringify([run.provider,run.model])));
    const unknownNow=[...activeListings].filter(([,run])=>run.transitions.at(-1).rateLimit===null);
    const tipCoverage={listed:activeListings.size,unknownQuota:unknownNow.length,
      unknownWithHistoricalQuota:unknownNow.filter(([key])=>everPublished.has(key)).length,
      absentWithHistoricalQuota:[...everPublished].filter(key=>!activeListings.has(key)).length};
    console.log(JSON.stringify({tip,tipCoverage,listingRuns:listingRuns.length,changedRuns:changed.length,
      endpointEqualRuns:endpointEqual.length,examples:endpointEqual},null,2));
  } else if(process.argv.includes('--quota-history-search')) {
    const compared=new Set(replacementReports.map(row=>row.revision));
    const edited=new Set(result.retainedModelQuotaChanges.map(row=>row.revision));
    const searches={};
    for(const [name,option] of [['occurrenceCount','-S'],['changedLine','-G']]) {
      const output=git('log','--first-parent','--format=%H','--no-patch',option+'"rateLimit"',tip,'--','data.json');
      const hits=new Set(output.trim().split(/\s+/).filter(Boolean));
      searches[name]={
        allHits:hits.size,
        outsideComparison:[...hits].filter(revision=>!compared.has(revision)),
        confirmed:[...edited].filter(revision=>hits.has(revision)),
        otherComparableHits:[...hits].filter(revision=>compared.has(revision) && !edited.has(revision)),
        missed:[...edited].filter(revision=>!hits.has(revision))
      };
    }
    console.log(JSON.stringify({tip,comparisons:compared.size,editedRevisions:edited.size,searches},null,2));
  } else {
    console.log(JSON.stringify(batchPlan ? {tip,...result.batchPlan} : process.argv.includes('--replacements') ? replacementReports : result,null,2));
  }
} finally { await rm(home,{recursive:true,force:true}); }

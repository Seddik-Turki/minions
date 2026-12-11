import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,writeFile,readFile} from 'node:fs/promises';
import {createJobs} from './jobs.mjs';
import {compareOpenRouterCatalogs,discoverOpenRouter,openRouterDiscoveryReport} from './discovery.mjs';
const root=await mkdtemp(path.join(tmpdir(),'sidekick-inputs-'));
process.env.SIDEKICK_ROOT=root;
process.env.SIDEKICK_MEMORY=path.join(root,'memory');
process.env.SIDEKICK_GROQ_FREE_KEY='synthetic-groq';
process.env.SIDEKICK_NVIDIA_FREE_KEY='synthetic-nvidia';
delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;
process.env.SIDEKICK_ROUTES='';
// Tests stub direct providers; keep the anonymous OVH route out of ranking.
process.env.SIDEKICK_OVH_ANONYMOUS='0';
// A real OpenCode install must not be used by tests.
process.env.SIDEKICK_OPENCODE_CLI='0';
// Use a fresh module instance so it picks up this fixture's memory path.
const {delegate,catalog}=await import('./worker.mjs?fixture=direct');
test('a pinned worker explains a confidential policy refusal before reading evidence',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected provider call');});
  const result=await delegate({task:'Review the synthetic log',files:['absent-fixture.txt'],
    onlyRoute:'nemotron',confidential:true});
  assert.equal(result.status,'unavailable');
  assert.equal(result.reasonCode,'no_confidential_route');
  assert.deepEqual(result.attempts,[]);
  assert.equal(result.missingCapabilities,undefined);
  assert.equal(fetch.mock.callCount(),0);
});

test('usage explains a first delegation with no configured routes',async t=>{
  const memory=path.join(root,'first-run-no-routes');
  for(const key of ['SIDEKICK_MEMORY','SIDEKICK_GROQ_FREE_KEY','SIDEKICK_NVIDIA_FREE_KEY']) {
    const previous=process.env[key];
    delete process.env[key];
    t.after(()=>{process.env[key]=previous;});
  }
  process.env.SIDEKICK_MEMORY=memory;
  const worker=await import('./worker.mjs?fixture=no-configured-route');
  const result=await worker.delegate({task:'Synthetic first run',nativeFallback:false});
  assert.equal(result.reasonCode,'no_routes_configured');
  assert.deepEqual(result.attempts,[]);
  const {usageSummary,formatUsage}=await import('./usage.mjs');
  const report=await usageSummary({since:'all',selectedOnly:true,memory});
  const m=report.periods.all.measured;
  assert.equal(m.delegations,1);
  assert.equal(m.failed,1);
  assert.equal(m.noRoutesConfiguredTurns,1);
  assert.equal(m.attempts,0);
  assert.deepEqual(m.models,[]);
  assert.match(formatUsage(report),/no free route configured: 1/);
  assert.doesNotMatch(await readFile(memory,'utf8'),/Synthetic first run/);
});

test('usage distinguishes an unsupported task from missing provider setup',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'unsupported-task-history');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('./worker.mjs?fixture=unsupported-task');
  for (const onlyRoute of ['groq',undefined]) {
    const result=await worker.delegate({task:'Synthetic unsupported assignment',onlyRoute,requires:['web'],nativeFallback:false});
    assert.equal(result.reasonCode,'capability_mismatch');
    assert.deepEqual(result.attempts,[]);
  }
  const {usageSummary,formatUsage}=await import('./usage.mjs');
  const report=await usageSummary({since:'all',selectedOnly:true});
  const m=report.periods.all.measured;
  assert.equal(m.capabilityMismatchTurns,2);
  assert.equal(m.failed,2);
  assert.equal(m.attempts,0);
  assert.equal(m.noRoutesConfiguredTurns,undefined);
  assert.match(formatUsage(report),/no eligible worker for the required capabilities: 2/);
});

test('usage separates policy, disabled-route and exclusion preflight failures',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'preflight-reasons');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const fetch=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected provider call');});
  const worker=await import('./worker.mjs?fixture=preflight-reasons');
  const models=worker.routes.map(r=>r.model);
  for(const [selection,reason] of [
    [{onlyRoute:'nemotron',confidential:true},'no_confidential_route'],
    [{onlyRoute:'oc-deepseek'},'route_disabled'],
    [{excludeModels:models},'all_models_excluded']
  ]) {
    const result=await worker.delegate({task:'Private prompt fixture',nativeFallback:false,...selection});
    assert.equal(result.reasonCode,reason);
    assert.deepEqual(result.attempts,[]);
  }
  const {usageSummary}=await import('./usage.mjs');
  const {measured:m}=(await usageSummary({since:'all',selectedOnly:true})).periods.all;
  assert.deepEqual([m.delegations,m.failed,m.attempts,m.noConfidentialRouteTurns,m.disabledRouteTurns,m.allModelsExcludedTurns],[3,3,0,1,1,1]);
  assert.deepEqual(m.models,[]);
  assert.equal(fetch.mock.callCount(),0);
  assert.doesNotMatch(await readFile(process.env.SIDEKICK_MEMORY,'utf8'),/Private prompt fixture/);
});

test('reviewing terminal answers changes the next log worker while leaving text routing independent',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requests.push(JSON.parse(options.body).model);
    return Response.json({error:{message:'synthetic stop after selection'}},{status:400});
  });
  async function firstRequest(kind,verdict) {
    process.env.SIDEKICK_MEMORY=path.join(root,'review-ranking-'+kind+'-'+verdict);
    const worker=await import('./worker.mjs?review-ranking='+kind+'-'+verdict);
    const selected=worker.routes.filter(route=>['nemotron','groq'].includes(route.id));
    const attempts=selected.flatMap(route=>Array.from({length:5},(_,i)=>({platform:route.platform,
      route:route.profile,model:route.model,delegationId:route.id+'-'+i,turn:1,
      taskKind:'terminal',requests:1,tools:['read_file']})));
    await writeFile(process.env.SIDEKICK_MEMORY,attempts.map(row=>JSON.stringify(row)).join('\n')+'\n');
    if(verdict) for(let i=0;i<5;i++) await worker.reviewAnswer({delegationId:'nemotron-'+i,turn:1,verdict});
    const models=new Set(selected.map(route=>route.model));
    const excludeModels=worker.routes.map(route=>route.model).filter(model=>!models.has(model));
    const start=requests.length;
    await worker.delegate({task:'Inspect the synthetic sample',...(kind==='terminal' && {terminalOutput:'sample'}),
      excludeModels,maxRouteAttempts:1,nativeFallback:false});
    assert.equal(requests.length,start+1);
    return selected.find(route=>route.model===requests[start])?.id;
  }
  assert.equal(await firstRequest('terminal',null),'groq');
  assert.equal(await firstRequest('terminal','accepted'),'nemotron');
  assert.equal(await firstRequest('terminal','incorrect'),'groq');
  assert.equal(await firstRequest('text','accepted'),await firstRequest('text','incorrect'));
});

test('latency orders equally scored routes around a route with incomplete timing',async t=>{
  const originalMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'mixed-latency');
  t.after(()=>{process.env.SIDEKICK_MEMORY=originalMemory;});
  const worker=await import('./worker.mjs?fixture=mixed-latency');
  const selected=worker.routes.filter(route=>['nemotron','groq','laguna'].includes(route.id));
  assert.deepEqual(selected.map(route=>route.id),['nemotron','groq','laguna']);
  const durations={nemotron:900,groq:null,laguna:100};
  const history=selected.flatMap(route=>Array.from({length:3},()=>({
    time:new Date().toISOString(),route:route.profile,model:route.model,taskKind:'text',
    elapsedMs:durations[route.id],requests:1
  })));
  await writeFile(process.env.SIDEKICK_MEMORY,history.map(row=>JSON.stringify(row)).join('\n')+'\n');
  t.mock.method(globalThis,'fetch',async()=>Response.json({error:{message:'unsupported request'}},{status:400}));
  const excludeModels=worker.routes.filter(route=>!selected.includes(route)).map(route=>route.model)
    .filter(model=>!selected.some(route=>route.model===model));
  const result=await worker.delegate({task:'Check this example',excludeModels,nativeFallback:false});
  assert.deepEqual(result.attempts.filter(row=>row.platform).map(row=>row.model),
    [selected[2].model,selected[1].model,selected[0].model]);
});

test('an assignment can bound automatic failover before using a local fallback',async t=>{
  const originalMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'bounded-failover');
  t.after(()=>{process.env.SIDEKICK_MEMORY=originalMemory;});
  const worker=await import('./worker.mjs?fixture=bounded-failover');
  const args={task:'Check the sample',terminalOutput:'sample',prefer:'groq'};
  const models=new Set();
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    models.add(JSON.parse(options.body).model);
    return Response.json({error:{message:'unsupported request'}},{status:400});
  });
  for(const limit of [0,1.5,'1',null]) {
    await assert.rejects(worker.delegate({...args,maxRouteAttempts:limit}),/positive safe integer/);
  }
  assert.equal(models.size,0);
  const result=await worker.delegate({...args,maxRouteAttempts:1});
  assert.equal(result.status,'unavailable');
  assert.equal(result.reasonCode,'route_attempt_limit');
  assert.equal(result.attempts.filter(attempt=>attempt.platform).length,1);
  assert.equal(models.size,1);

  const pinned=await worker.delegate({...args,onlyRoute:'groq',nativeFallback:false});
  assert.equal(pinned.status,'unavailable');
  assert.equal(pinned.onlyRoute,'groq');
  assert.equal(pinned.attempts.filter(attempt=>attempt.platform).length,1);
  assert.equal(models.size,1);

  // The same cap can also land exactly on the final eligible route.
  const [selectedModel]=models;
  const excludeModels=(await worker.catalog()).map(route=>route.model).filter(model=>model!==selectedModel);
  for(const nativeFallback of [false,true]) {
    const exhausted=await worker.delegate({...args,excludeModels,maxRouteAttempts:1,nativeFallback});
    assert.equal(exhausted.reasonCode,'routes_exhausted');
    assert.equal(exhausted.status,nativeFallback ? 'native_fallback' : 'unavailable');
    assert.equal(exhausted.attempts.filter(attempt=>attempt.platform).length,1);
  }
});

test('a follow-up enforces the original route cap on its own turn',async t=>{
  const originalMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'follow-up-cap');
  t.after(()=>{process.env.SIDEKICK_MEMORY=originalMemory;});
  const worker=await import('./worker.mjs?fixture=follow-up-cap');
  const jobs=createJobs(worker.delegate);
  let reject=false;
  const rejected=[];
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {model,messages}=JSON.parse(opts.body);
    if(reject) {
      rejected.push(model);
      return Response.json({error:{message:'unsupported request'}},{status:400});
    }
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:'sample'} :
      {role:'assistant',tool_calls:[{id:'read',type:'function',function:{
        name:'read_file',arguments:'{"file":"<terminal>"}'
      }}]};
    return Response.json({model,choices:[{message}]});
  });
  const first=await jobs.delegate({task:'Read the record',terminalOutput:'sample',prefer:'groq',
    nativeFallback:false,maxRouteAttempts:1});
  assert.equal(first.status,'completed');
  const next={delegationId:first.delegationId,afterTurn:first.turn,task:'Check it again'};
  assert.throws(()=>jobs.follow_up({...next,maxRouteAttempts:2}),/inherits maxRouteAttempts/);
  reject=true;
  const second=await jobs.wait(jobs.follow_up(next));
  assert.equal(second.turn,2);
  assert.equal(second.status,'unavailable');
  assert.equal(second.reasonCode,'route_attempt_limit');
  assert.equal(second.attempts.filter(attempt=>attempt.platform).length,1);
  assert.equal(rejected.length,1);
});

test('catalog models support explicit assignment and opt-in automatic selection',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'candidate-memory');
  t.after(()=>{delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('./worker.mjs?fixture=explicit-candidate');
  const model='fixture/coder:free';
  const args={task:'Read the marker',terminalOutput:'verified sample',onlyRoute:model};
  const pricing={prompt:'0',completion:'0'};
  let selectable=true;
  let requests=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(url.endsWith('/models')) return Response.json({data:[{id:model,pricing,supported_parameters:['tools']}]});
    if(url.endsWith('/endpoints')) return Response.json({data:{endpoints:selectable?[320,700].map(limit=>({provider_name:'fixture',pricing,supported_parameters:['tools'],max_completion_tokens:limit})):[]}});
    const body=JSON.parse(opts.body);
    assert.equal(body.model,model);
    assert.equal(body.max_tokens,320);
    requests++;
    const message=body.messages.length===2?{role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]}:{role:'assistant',content:'verified sample'};
    return Response.json({model,choices:[{message}],usage:{prompt_tokens:12,completion_tokens:2}});
  });
  const missingKey=await worker.delegate(args);
  assert.equal(missingKey.status,'unavailable');
  assert.equal(missingKey.reasonCode,'openrouter_authorization_required');
  assert.equal(missingKey.setupResource,'sidekick://providers/setup/openrouter');
  assert.equal(missingKey.localInvocation.command,process.execPath);
  assert.deepEqual(missingKey.localInvocation.args.slice(1),['keys','login','openrouter']);
  assert.deepEqual(missingKey.attempts,[]);
  process.env.SIDEKICK_OPENROUTER_FREE_KEY='fixture';
  const result=await worker.delegate(args);
  assert.deepEqual(result.served,{provider:'openrouter',model});
  assert.deepEqual(result.attempts[0].tools,['read_file']);
  assert.equal((await worker.reviewAnswer({delegationId:result.delegationId,turn:1,verdict:'accepted'})).model,model);
  assert.ok(!(await worker.catalog()).some(r=>r.model===model));
  const recalled=(await worker.capabilityReport({view:'summary'})).discoveredModelHistory;
  assert.equal(recalled.total,1);
  assert.equal(recalled.models[0].model,model);
  assert.equal(recalled.models[0].performance.terminal.accepted,1);
  assert.equal(recalled.models[0].lastAnswerReview.verdict,'accepted');
  const note={model,capability:'tools',source:'https://openrouter.ai/api/v1/models/'+model+'/endpoints'};
  await worker.remember({...note,supported:false});
  assert.deepEqual((await worker.delegate(args)).missingCapabilities,['tools']);
  await worker.remember({...note,supported:true});
  selectable=false;
  assert.equal((await worker.delegate(args)).status,'unavailable');
  assert.equal(requests,2);
  selectable=true;
  const before=process.env.SIDEKICK_OPENROUTER_DISCOVERY;
  t.after(()=>{if(before===undefined) delete process.env.SIDEKICK_OPENROUTER_DISCOVERY; else process.env.SIDEKICK_OPENROUTER_DISCOVERY=before;});
  const automatic={task:args.task,terminalOutput:args.terminalOutput,excludeModels:worker.routes.map(r=>r.model),nativeFallback:false};
  process.env.SIDEKICK_OPENROUTER_DISCOVERY='0';
  assert.equal((await worker.delegate(automatic)).status,'unavailable');
  process.env.SIDEKICK_OPENROUTER_DISCOVERY='1';
  assert.equal((await worker.delegate(automatic)).served.model,model);
  selectable=false;
  assert.equal((await worker.delegate(automatic)).served.model,model);
  assert.equal((await worker.delegate({...automatic,excludeModels:[...automatic.excludeModels,model]})).status,'unavailable');
});
test('an accepted log review can switch automatic routing between newly discovered free models',async t=>{
  const overrides={SIDEKICK_MEMORY:path.join(root,'discovery-review-routing'),
    SIDEKICK_OPENROUTER_DISCOVERY:'1',SIDEKICK_OPENROUTER_FREE_KEY:'synthetic'};
  for(const [key,value] of Object.entries(overrides)) {
    const previous=process.env[key];
    t.after(()=>{if(previous===undefined) delete process.env[key]; else process.env[key]=previous;});
    process.env[key]=value;
  }
  const models=['fixture/review-a:free','fixture/review-b:free'];
  const metadata={pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url.endsWith('/models')) return Response.json({data:models.map(id=>({id,...metadata}))});
    if(url.endsWith('/endpoints')) return Response.json({data:{endpoints:[metadata]}});
    const body=JSON.parse(options.body);
    assert.ok(models.includes(body.model));
    calls.push(body.model);
    const message=body.messages.length===2
      ? {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]}
      : {role:'assistant',content:'Marker at terminal:1'};
    return Response.json({model:body.model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:2}});
  });
  const worker=await import('./worker.mjs?fixture=discovery-review-start');
  const args={task:'Locate the marker',terminalOutput:'Marker',nativeFallback:false,
    excludeModels:worker.routes.map(route=>route.model)};
  const receipts=new Map();
  for(const model of models) {
    const result=await worker.delegate({...args,onlyRoute:model});
    assert.deepEqual(result.attempts[0].tools,['read_file']);
    receipts.set(model,result.delegationId);
  }
  const baseline=await worker.delegate(args);
  assert.equal(baseline.status,'completed');
  const control=await import('./worker.mjs?fixture=discovery-review-control');
  const beforeReview=await control.delegate(args);
  assert.deepEqual(beforeReview.served,baseline.served);
  const alternate=models.find(model=>model!==baseline.served.model);
  await worker.reviewAnswer({delegationId:receipts.get(alternate),turn:1,verdict:'accepted'});
  const reopened=await import('./worker.mjs?fixture=discovery-review-reopen');
  const next=await reopened.delegate(args);
  assert.equal(next.status,'completed');
  assert.deepEqual(next.served,{provider:'openrouter',model:alternate});
  assert.deepEqual(calls,[models[0],models[0],models[1],models[1],
    baseline.served.model,baseline.served.model,beforeReview.served.model,beforeReview.served.model,alternate,alternate]);
});

test('OpenRouter discovery failover sends only explicit free IDs with zero price caps',async t=>{
  const memory=process.env.SIDEKICK_MEMORY;
  const discovery=process.env.SIDEKICK_OPENROUTER_DISCOVERY;
  const key=process.env.SIDEKICK_OPENROUTER_FREE_KEY;
  t.after(()=>{
    process.env.SIDEKICK_MEMORY=memory;
    if(discovery===undefined) delete process.env.SIDEKICK_OPENROUTER_DISCOVERY;
    else process.env.SIDEKICK_OPENROUTER_DISCOVERY=discovery;
    if(key===undefined) delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;
    else process.env.SIDEKICK_OPENROUTER_FREE_KEY=key;
  });
  process.env.SIDEKICK_MEMORY=path.join(root,'discovered-free-failover');
  process.env.SIDEKICK_OPENROUTER_FREE_KEY='synthetic';
  process.env.SIDEKICK_OPENROUTER_DISCOVERY='1';
  const worker=await import('./worker.mjs?fixture=discovered-free-failover');
  const free=['fixture/first:free','fixture/second:free'];
  const candidates=[...free,'openrouter/auto','openrouter/free','fixture/paid'];
  const metadata={pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url.endsWith('/models')) return Response.json({data:candidates.map(id=>({id,...metadata}))});
    if(url.endsWith('/endpoints')) return Response.json({data:{endpoints:[metadata]}});
    const body=JSON.parse(options.body);
    calls.push(body);
    if(body.model===calls[0].model) return Response.json({error:{message:'unavailable'}},{status:404});
    const message=body.messages.length===2
      ? {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]}
      : {role:'assistant',content:'Marker at <terminal>:1'};
    return Response.json({model:body.model,choices:[{message}]});
  });
  const result=await worker.delegate({task:'Find the marker',terminalOutput:'Marker',
    excludeModels:worker.routes.map(r=>r.model),nativeFallback:false});
  assert.equal(result.status,'completed');
  assert.equal(calls.length,3);
  assert.deepEqual(new Set(calls.map(body=>body.model)),new Set(free));
  assert.equal(calls[1].model,calls[2].model);
  assert.equal(result.served.model,calls[2].model);
  for(const body of calls) {
    assert.equal(Object.hasOwn(body,'models'),false);
    assert.deepEqual(body.provider,{require_parameters:true,max_price:{prompt:0,completion:0,request:0,image:0}});
  }
});
test('the worker accepts exactly the OpenRouter IDs the dossier calls exact-ID candidates',async t=>{
  const {openRouterFreeModelId}=await import('./discovery.mjs');
  const original=process.env.SIDEKICK_OPENROUTER_FREE_KEY;
  delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;
  t.after(()=>{if(original!==undefined) process.env.SIDEKICK_OPENROUTER_FREE_KEY=original;});
  let requests=0;
  t.mock.method(globalThis,'fetch',async()=>{requests++;throw Error('unexpected request');});
  const ids=['lab/new-model:free','lab/no-suffix','lab/x:free:extra','bad id/y:free','openrouter/auto','openrouter/free'];
  assert.deepEqual(ids.filter(id=>openRouterFreeModelId.test(id)),['lab/new-model:free']);
  for(const id of ids) {
    const pin=()=>delegate({task:'Read the marker',terminalOutput:'sample',onlyRoute:id,nativeFallback:false});
    if(openRouterFreeModelId.test(id)) {
      // Selectable by exact ID: without a key it is refused before any lookup.
      const result=await pin();
      assert.equal(result.status,'unavailable',id);
      assert.equal(result.reasonCode,'openrouter_authorization_required',id);
    } else await assert.rejects(pin(),/Unknown onlyRoute ID/,id);
  }
  assert.equal(requests,0);
});
test('a nonzero JSON price rounded to zero never qualifies a catalog route as free',async t=>{
  const {advertisedFreeModels}=await import('./discovery.mjs');
  const prices={zero:'0.00e-999',tiny:'1e-999',negative:'-1e-999'};
  const rows=Object.entries(prices);
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.includes('models.dev')) {
      const models=rows.map(([id,n])=>`"${id}":{"id":"${id}","tool_call":true,"cost":{"input":0,"output":0,"cache_read":${n}}}`);
      return new Response(`{"lab":{"id":"lab","models":{${models.join(',')}}}}`);
    }
    const model=(id,n)=>`{"id":"lab/${id}:free","supported_parameters":["tools"],"pricing":{"prompt":${n},"completion":"0"}}`;
    if(url.endsWith('/models')) return new Response(`{"data":[${rows.map(([id,n])=>model(id,n))},${model('endpoint','0')}]}`);
    const price=url.includes('/endpoint:free/')?'1e-999':'0';
    return new Response(`{"data":{"endpoints":[${model('fixture',price)}]}}`);
  });
  assert.deepEqual((await discoverOpenRouter()).models.map(m=>m.model),['lab/zero:free']);
  assert.deepEqual((await advertisedFreeModels()).models.map(m=>m.model),['zero']);
});
test('OpenRouter free endpoint evidence stays with the requested model',async t=>{
  const id='fixture/model:free';
  const base={pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
  const good={...base,provider_name:'first',model_id:id};
  const other={...base,provider_name:'other',model_id:'fixture/model'};
  let detail={id,endpoints:[other,good]};
  t.mock.method(globalThis,'fetch',async url=>Response.json({data:url.endsWith('/endpoints')?detail:[{...base,id}]}));
  assert.deepEqual((await discoverOpenRouter(id)).models[0].providers,['first']);
  detail={id,endpoints:[other]};
  assert.equal((await discoverOpenRouter(id)).models.length,0);
  detail={id:'fixture/model',endpoints:[good]};
  const wrong=await discoverOpenRouter(id);
  assert.equal(wrong.models.length,0);
  assert.match(wrong.exclusionReason,/different model ID/);
  assert.equal(wrong.lookupErrors[0].model,id);
});

test('exact model discovery explains catalog exclusions and endpoint uncertainty',async t=>{
  const id='fixture/example:free';
  const base={id,supported_parameters:['tools'],pricing:{prompt:'0',completion:'0'}};
  let listing=[], endpoints=[];
  t.mock.method(globalThis,'fetch',async url=>url.endsWith('/models') ? Response.json({data:listing})
    : endpoints===null ? new Response(null,{status:503}) : Response.json({data:{endpoints}}));
  const check=async expected=>assert.match((await discoverOpenRouter(id)).exclusionReason,expected);
  await check(/absent/);
  listing=[{...base,supported_parameters:[]}];
  await check(/does not advertise tool calling/);
  listing=[{...base,pricing:{prompt:'0'}}];
  await check(/pricing is unconfirmed/);
  listing=[base];
  await check(/No published free tool-capable endpoint/);
  endpoints=null;
  await check(/lookup failed.*503/);
  endpoints=[base];
  assert.equal((await discoverOpenRouter(id)).exclusionReason,undefined);
});

test('targeted OpenRouter comparison checks only the requested endpoint and directory ID',async t=>{
  const wanted='fixture/a:free', other='fixture/b:free', visited=[];
  const metadata={pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
  t.mock.method(globalThis,'fetch',async url=>{
    visited.push(url);
    if(url.includes('models.dev')) return Response.json({openrouter:{id:'openrouter',models:{
      a:{id:wanted,tool_call:true,cost:{input:0,output:0}},b:{id:other,tool_call:true,cost:{input:0,output:0}}}}});
    if(url.endsWith('/models')) return Response.json({data:[wanted,other].map(id=>({id,...metadata}))});
    return Response.json({data:{endpoints:[metadata]}});
  });
  await assert.rejects(openRouterDiscoveryReport({model:'openrouter/auto',compare:true}),/exact OpenRouter/);
  await assert.rejects(openRouterDiscoveryReport({promptToken:100,outputToken:10}),/Unknown OpenRouter discovery field: promptToken/);
  for(const malformed of [null,[],false,'fixture']) {
    await assert.rejects(openRouterDiscoveryReport(malformed),/Discovery arguments must be an object/);
  }
  assert.deepEqual(visited,[]);
  const report=await openRouterDiscoveryReport({model:wanted,compare:true});
  assert.equal(report.requestedModel,wanted);
  assert.deepEqual(report.comparison.both,[wanted]);
  assert.deepEqual(report.comparison.directoryOnly,[]);
  assert.deepEqual(visited.filter(url=>url.endsWith('/endpoints')),['https://openrouter.ai/api/v1/models/'+wanted+'/endpoints']);
});
test('catalog comparison separates failed endpoint lookups from directory-only listings',()=>{
  const models=['common','directory','unknown'].map(id=>({provider:'openrouter',model:'fixture/'+id+':free'}));
  models.push({provider:'other',model:'fixture/unrelated:free'},{provider:'openrouter',model:'openrouter/free'});
  const inventory={models:[{model:'fixture/common:free'},{model:'fixture/endpoint:free'}],
    lookupErrors:[{model:'fixture/unknown:free'}]};
  const comparison=compareOpenRouterCatalogs(inventory,{source:'directory',observedAt:'sample',models});
  assert.deepEqual(comparison,{directorySource:'directory',directoryObservedAt:'sample',
    both:['fixture/common:free'],endpointOnly:['fixture/endpoint:free'],
    directoryOnly:['fixture/directory:free'],unresolved:['fixture/unknown:free']});
});
test('public discovery requires explicit free variants and a tool-capable zero-price endpoint',async t=>{
  const pricing={prompt:'0',completion:'0'};
  const base={pricing,supported_parameters:['tools']};
  const ids=['recursive/flint-v1.0:free','example/fee:free','example/chat:free','example/error:free','example/paid'];
  const visited=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.headers,undefined);
    visited.push(url);
    if(url.endsWith('/models')) return Response.json({data:ids.map(id=>({...base,id}))});
    if(url.includes('example/error')) return Response.json({}, {status:503});
    const endpoint={...base,provider_name:'fixture'};
    if(url.includes('example/chat')) endpoint.supported_parameters=[];
    if(url.includes('example/fee')) endpoint.pricing={...pricing,request:'0.001'};
    return Response.json({data:{endpoints:[endpoint]}});
  });
  const report=await discoverOpenRouter();
  assert.deepEqual(report.models.map(m=>m.route),['flint']);
  assert.equal(report.catalogCandidates,4);
  assert.equal(visited.length,5);
  assert.deepEqual(report.lookupErrors,[{model:'example/error:free',error:'Catalog HTTP 503'}]);
});
test('unpublished and malformed endpoint caps cannot confirm a budget fit',async t=>{
  const id='fixture/limits:free';
  const base={pricing:{prompt:0,completion:0},supported_parameters:['tools'],context_length:100};
  const caps=[undefined,null,0,-1,'90',1.5,Number.MAX_SAFE_INTEGER+1,90];
  t.mock.method(globalThis,'fetch',async url=>url.endsWith('/models')
    ? Response.json({data:[{...base,id}]})
    : Response.json({data:{endpoints:caps.map((cap,index)=>({...base,provider_name:'p'+index,
        max_prompt_tokens:cap,max_completion_tokens:10}))}}));
  const atLimit=await openRouterDiscoveryReport({model:id,promptTokens:90,outputTokens:10,summary:true});
  assert.deepEqual(atLimit.models[0],{model:id,route:null,withinPublishedLimits:['p7'],matchingEndpointCount:1,
    exceeds:0,unknown:7,exceededLimitCounts:{},missingLimits:['prompt']});
  const overLimit=await openRouterDiscoveryReport({model:id,promptTokens:91,outputTokens:10,summary:true});
  assert.deepEqual(overLimit.models[0],{model:id,route:null,withinPublishedLimits:[],matchingEndpointCount:0,
    exceeds:8,unknown:0,exceededLimitCounts:{modelContext:8,endpointContext:8,prompt:1},missingLimits:[]});
});

test('budget summaries distinguish endpoint matches from distinct provider names',async t=>{
  const id='fixture/providers:free';
  const base={pricing:{prompt:0,completion:0},supported_parameters:['tools'],context_length:100};
  const names=['P',' P ',null,'   ','Q'];
  t.mock.method(globalThis,'fetch',async url=>url.endsWith('/models')
    ? Response.json({data:[{...base,id}]})
    : Response.json({data:{endpoints:names.map(provider_name=>({...base,provider_name,max_prompt_tokens:90,max_completion_tokens:10}))}}));
  const summarize=()=>openRouterDiscoveryReport({model:id,promptTokens:90,outputTokens:10,summary:true});
  const plain=await openRouterDiscoveryReport({model:id,summary:true});
  assert.deepEqual(plain.models[0].providers,['P','Q']);
  const full=await openRouterDiscoveryReport({model:id});
  assert.deepEqual(full.models[0].endpointLimits.map(endpoint=>endpoint.provider),names);
  const result=await summarize();
  assert.deepEqual(result.models[0].withinPublishedLimits,['P','Q']);
  assert.equal(result.models[0].matchingEndpointCount,5);
  assert.equal(result.endpointBudgetCounts.withinPublishedLimits,5);
  names.splice(0,names.length,null);
  const anonymous=await summarize();
  assert.deepEqual(anonymous.models[0].withinPublishedLimits,[]);
  assert.equal(anonymous.models[0].matchingEndpointCount,1);
});

test('free discovery keeps each eligible endpoint token budget distinct',async t=>{
  const id='example/context:free', pricing={prompt:'0',completion:'0'};
  const base={supported_parameters:['tools'],pricing};
  t.mock.method(globalThis,'fetch',async url=>url.endsWith('/models')
    ? Response.json({data:[{id,...base,context_length:1000000}]})
    : Response.json({data:{endpoints:[
      {...base,provider_name:'small',supports_tool_choice:{auto:true,required:false,function:'yes'},context_length:64000,max_prompt_tokens:60000,max_completion_tokens:4000},
      {...base,provider_name:'unknown',supported_parameters:['tools','tool_choice'],context_length:'64000',max_prompt_tokens:-1},
      {...base,provider_name:'paid',pricing:{...pricing,prompt:'1'},context_length:2000000}
    ]}}));
  const [model]=(await discoverOpenRouter(id)).models;
  for(const [promptTokens,outputTokens,exceeded] of [[60000,4000,[]],[60001,4000,['endpointContext','prompt']],
    [1,4001,['completion']],[Number.MAX_SAFE_INTEGER,1,['modelContext','endpointContext','prompt']]]) {
    const report=await openRouterDiscoveryReport({model:id,promptTokens,outputTokens});
    const [known,unknown]=report.models[0].endpointLimits;
    assert.deepEqual(known.budgetCheck,{status:exceeded.length?'exceeds':'withinPublishedLimits',exceeded,unknown:[]});
    assert.deepEqual(unknown.budgetCheck.unknown,['endpointContext','prompt','completion']);
    assert.equal(unknown.budgetCheck.status,promptTokens>1000000-outputTokens?'exceeds':'unknown');
    const modelTooSmall=promptTokens>1000000-outputTokens;
    assert.deepEqual(report.endpointBudgetCounts,{
      withinPublishedLimits:exceeded.length?0:1, exceeds:Number(exceeded.length>0)+Number(modelTooSmall), unknown:modelTooSmall?0:1
    });
  }
  const compact=await openRouterDiscoveryReport({model:id,promptTokens:60000,outputTokens:4000,summary:true});
  assert.deepEqual(compact.models,[{model:id,route:model.route,withinPublishedLimits:['small'],matchingEndpointCount:1,exceeds:0,unknown:1,exceededLimitCounts:{},missingLimits:['completion','endpointContext','prompt']}]);
  const mixed=await openRouterDiscoveryReport({model:id,promptTokens:60001,outputTokens:4000,summary:true});
  assert.deepEqual(mixed.models,[{model:id,route:model.route,withinPublishedLimits:[],matchingEndpointCount:0,exceeds:1,unknown:1,exceededLimitCounts:{endpointContext:1,prompt:1},missingLimits:['completion','endpointContext','prompt']}]);
  assert.deepEqual(compact.endpointBudgetCounts,{withinPublishedLimits:1,exceeds:0,unknown:1});
  const plain=await openRouterDiscoveryReport({model:id,summary:true});
  assert.deepEqual(plain.models,[{model:id,route:model.route,providers:['small','unknown']}]);
  await assert.rejects(openRouterDiscoveryReport({summary:'true'}),/summary must be a boolean/);
  await assert.rejects(openRouterDiscoveryReport({promptTokens:10}),/both promptTokens and outputTokens/);
  assert.equal(model.contextLength,1000000);
  assert.deepEqual(model.endpointLimits,[
    {provider:'small',toolChoice:{parameterListed:false,modes:{auto:true,none:null,required:false,function:null}},contextLength:64000,maxPromptTokens:60000,maxCompletionTokens:4000},
    {provider:'unknown',toolChoice:{parameterListed:true,modes:{auto:null,none:null,required:null,function:null}},contextLength:null,maxPromptTokens:null,maxCompletionTokens:null},
  ]);
});
test('OpenRouter requires exact tools support and zero ancillary prices at both discovery stages',async t=>{
  const base={supported_parameters:['tools'],pricing:{prompt:'0',completion:'0'}};
  const id=name=>'fixture/'+name+':free';
  const row=(name,fields)=>({...base,id:id(name),...fields});
  const extraCost={...base.pricing,internal_reasoning:'0.000001'};
  const catalog=[null,row('valid'),row('substring',{supported_parameters:'no_tools'}),
    row('object',{supported_parameters:{tools:true}}),row('fee',{pricing:extraCost}),
    row('endpoint-string'),row('endpoint-fee')];
  const visited=[];
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('/models')) return Response.json({data:catalog});
    visited.push(url);
    const ep={...base,provider_name:'fixture'};
    const endpoints=url.includes('endpoint-fee')?[{...ep,pricing:extraCost}]:
      url.includes('endpoint-string')?[{...ep,supported_parameters:'tools'}]:
      [null,{...ep,supported_parameters:{}},ep];
    return Response.json({data:{endpoints}});
  });
  const report=await discoverOpenRouter();
  assert.deepEqual(report.models.map(m=>m.model),[id('valid')]);
  assert.deepEqual(report.models[0].providers,['fixture']);
  assert.equal(report.catalogCandidates,3);
  assert.equal(visited.length,3);
  assert.deepEqual(report.lookupErrors,[]);
});

test('vision budget discovery queries endpoints only for advertised image inputs', async t=>{
  const pricing={prompt:'0',completion:'0'};
  const model=(id,inputs)=>({id,pricing,supported_parameters:['tools'],architecture:{input_modalities:inputs},context_length:100});
  const calls=[];
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url);
    if(url.endsWith('/models')) return Response.json({data:[
      model('lab/image:free',['Image']),model('lab/text:free',['text']),model('lab/unknown:free',undefined)]});
    assert.ok(url.endsWith('/lab/image:free/endpoints'));
    return Response.json({data:{endpoints:[{provider_name:'Host',pricing,supported_parameters:['tools'],
      context_length:100,max_prompt_tokens:90,max_completion_tokens:10}]}});
  });
  const report=await openRouterDiscoveryReport({vision:true,summary:true,promptTokens:90,outputTokens:10});
  assert.deepEqual(report.models.map(m=>[m.model,m.withinPublishedLimits]),[['lab/image:free',['Host']]]);
  assert.equal(report.catalogCandidates,1);
  assert.equal(calls.length,2);
  const directory={models:['image','text','other'].map(id=>({model:'lab/'+id+':free',provider:'openrouter',
    inputModalities:id==='text'?['text']:['image']}))};
  assert.deepEqual(compareOpenRouterCatalogs(report,directory).directoryOnly,['lab/other:free']);
  const excluded=await openRouterDiscoveryReport({vision:true,model:'lab/text:free'});
  assert.match(excluded.exclusionReason,/image input/);
  assert.equal(calls.length,3);
});

test('a malformed modality string cannot give a discovered model vision',async t=>{
  const id='example/malformed:free',pricing={prompt:'0',completion:'0'};
  const original=process.env.SIDEKICK_OPENROUTER_FREE_KEY;
  process.env.SIDEKICK_OPENROUTER_FREE_KEY='fixture';
  t.after(()=>{if(original===undefined) delete process.env.SIDEKICK_OPENROUTER_FREE_KEY; else process.env.SIDEKICK_OPENROUTER_FREE_KEY=original;});
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('/models')) return Response.json({data:[{id,pricing,supported_parameters:['tools'],architecture:{input_modalities:'not-image'}}]});
    assert.ok(url.endsWith('/endpoints'));
    return Response.json({data:{endpoints:[{pricing,supported_parameters:['tools']}]}});
  });
  const result=await delegate({task:'Read the screenshot',onlyRoute:id,images:['never-opened.png']});
  assert.equal(result.reasonCode,'capability_mismatch');
  assert.deepEqual(result.missingCapabilities,['vision']);
});
// A synthetic curated OpenRouter route that claims vision, added to a fresh worker instance only.
const seer='fixture/seer:free';
// Restores the environment once per test, with the values seen before the first instance.
const restoring=new WeakSet();
async function liveVisionWorker(t,fixture) {
  const original={key:process.env.SIDEKICK_OPENROUTER_FREE_KEY,memory:process.env.SIDEKICK_MEMORY,discovery:process.env.SIDEKICK_OPENROUTER_DISCOVERY};
  if(!restoring.has(t)) restoring.add(t), t.after(()=>{
    for(const [name,value] of [['SIDEKICK_OPENROUTER_FREE_KEY',original.key],['SIDEKICK_MEMORY',original.memory],['SIDEKICK_OPENROUTER_DISCOVERY',original.discovery]])
      if(value===undefined) delete process.env[name]; else process.env[name]=value;
  });
  process.env.SIDEKICK_OPENROUTER_FREE_KEY='fixture';
  process.env.SIDEKICK_MEMORY=path.join(root,fixture+'-memory');
  const worker=await import('./worker.mjs?fixture='+fixture);
  const others=worker.routes.map(r=>r.model);
  worker.routes.push({id:'fixture-seer',transport:'direct-or-gateway',profile:'fixture-seer',platform:'openrouter',model:seer,
    tier:'free-model',capabilities:['text','tools','vision'],source:'https://openrouter.ai/'+seer});
  return {worker,others};
}
// A synthetic OpenRouter catalog: no inference endpoint is ever answered.
function liveCatalog(t,state) {
  const visited=[];
  const pricing={prompt:'0',completion:'0'};
  t.mock.method(globalThis,'fetch',async url=>{
    visited.push(url);
    if(state.outage) throw Error('catalog outage');
    if(url==='https://openrouter.ai/api/v1/models')
      return Response.json({data:state.listed===false?[]:[{id:seer,pricing,supported_parameters:['tools'],...('architecture' in state?{architecture:state.architecture}:{})}]});
    if(url==='https://openrouter.ai/api/v1/models/'+seer+'/endpoints')
      return Response.json({data:{endpoints:[{provider_name:'fixture',pricing,supported_parameters:['tools']}]}});
    throw Error('unexpected request '+url);
  });
  return visited;
}
test('a fresh OpenRouter catalog constrains vision for a curated exact model ID; unknown metadata keeps it',async t=>{
  const {worker}=await liveVisionWorker(t,'live-vision-exact');
  const state={};
  const visited=liveCatalog(t,state);
  const pinned=extra=>worker.delegate({task:'Describe the screenshot',onlyRoute:seer,nativeFallback:false,...extra});
  // The official catalog now lists text input only: vision is gone for this exact model, before any image is read.
  state.architecture={input_modalities:['text']};
  for(const extra of [{requires:['vision']},{images:['never-opened.png']}]) {
    const lost=await pinned(extra);
    assert.equal(lost.reasonCode,'capability_mismatch');
    assert.deepEqual(lost.missingCapabilities,['vision']);
  }
  // Image still listed (any case): the curated vision stands, so only the missing image is reported.
  state.architecture={input_modalities:['TEXT','Image']};
  assert.equal((await pinned({requires:['vision']})).status,'needs_input');
  // No list, an empty list or a malformed value is unknown metadata: the curated capabilities stand.
  for(const architecture of [undefined,{},{input_modalities:[]},{input_modalities:'text'}]) {
    if(architecture===undefined) delete state.architecture; else state.architecture=architecture;
    assert.equal((await pinned({requires:['vision']})).status,'needs_input',JSON.stringify(architecture));
  }
  // Only the public catalog and this model's endpoint list were consulted.
  assert.ok(visited.every(url=>url==='https://openrouter.ai/api/v1/models' || url==='https://openrouter.ai/api/v1/models/'+seer+'/endpoints'),visited.join());
  // Pinning the static route ID makes no catalog lookup and keeps its curated vision.
  const before=visited.length;
  state.architecture={input_modalities:['text']};
  assert.equal((await pinned({onlyRoute:'fixture-seer',requires:['vision']})).status,'needs_input');
  assert.equal(visited.length,before);
});
test('an exact pin can gain image input while its named route remains text-only',async t=>{
  const {worker}=await liveVisionWorker(t,'live-vision-upgrade');
  const named=worker.routes.find(route=>route.id==='fixture-seer');
  named.capabilities=['text','tools'];
  const state={architecture:{input_modalities:['image','text']}};
  liveCatalog(t,state);
  const pin=onlyRoute=>worker.delegate({task:'Describe the chart',onlyRoute,requires:['vision'],nativeFallback:false});
  assert.equal((await pin(seer)).status,'needs_input');
  assert.equal((await pin(named.id)).reasonCode,'capability_mismatch');
  delete state.architecture;
  assert.equal((await pin(seer)).reasonCode,'capability_mismatch');
  assert.deepEqual(named.capabilities,['text','tools']);
});
test('automatic discovery removes vision from a static route whose exact model lost image input, and only then',async t=>{
  const scenarios=[
    ['dropped',{architecture:{input_modalities:['text']}},'capability_mismatch'],
    ['kept',{architecture:{input_modalities:['image','text']}},'needs_input'],
    ['unknown',{},'needs_input'],
    ['unlisted',{listed:false},'needs_input'],
    ['outage',{outage:true},'needs_input']
  ];
  for(const [name,state,expected] of scenarios) {
    // A fresh worker instance per scenario: discovery results are shared for five minutes within one.
    const {worker,others}=await liveVisionWorker(t,'live-vision-auto-'+name);
    process.env.SIDEKICK_OPENROUTER_DISCOVERY='1';
    t.mock.restoreAll();
    const visited=liveCatalog(t,state);
    // Every other model is excluded, so only the static synthetic route can take the vision task.
    const result=await worker.delegate({task:'Describe the screenshot',requires:['vision'],excludeModels:others,nativeFallback:false});
    assert.equal(result.reasonCode??result.status,expected,name);
    if(expected==='capability_mismatch') assert.equal(result.status,'unavailable');
    const beforePin=visited.length;
    const pinned=await worker.delegate({task:'Describe the screenshot',requires:['vision'],onlyRoute:'fixture-seer'});
    assert.equal(pinned.reasonCode??pinned.status,expected,name+': named pin');
    assert.equal(visited.length,beforePin,name+': pin reused cached evidence');
    assert.ok(visited.length>0,name+': discovery ran');
    assert.ok(visited.every(url=>url.startsWith('https://openrouter.ai/api/v1/models')),name);
  }
});
test('an OpenRouter key enables the pinned free models directly and the gateway remains available without it',async t=>{
  process.env.SIDEKICK_OPENROUTER_FREE_KEY='fixture-openrouter';
  const previousRoutes=process.env.SIDEKICK_ROUTES;
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'openrouter-memory');
  t.after(()=>{
    delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;
    process.env.SIDEKICK_ROUTES=previousRoutes;
    process.env.SIDEKICK_MEMORY=previousMemory;
  });
  const worker=await import('./worker.mjs?fixture=openrouter');
  let requests=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requests++;
    const {model,models,messages}=JSON.parse(options.body);
    assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(model,'recursive/flint-v1.0:free');
    assert.equal(models,undefined);
    assert.deepEqual(JSON.parse(options.body).provider,{require_parameters:true,max_price:{prompt:0,completion:0,request:0,image:0}});
    assert.equal(options.headers.Authorization,'Bearer fixture-openrouter');
    const message=messages.length===2?{role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]}:{role:'assistant',content:'Marker is ABC'};
    const usage=requests===2 ? {} : {cost:requests>=4 ? 0.01 : 0,prompt_tokens:1234};
    const returnedModel=requests===3 || requests===4 ? 'different/model' : model;
    return Response.json({model:returnedModel,choices:[{message}],usage});
  });
  const result=await worker.delegate({task:'Read the marker',terminalOutput:'ABC',onlyRoute:'flint'});
  assert.equal(result.served.provider,'openrouter');
  assert.deepEqual(result.attempts[0].tools,['read_file']);
  assert.equal(requests,2);
  assert.equal(result.attempts[0].openRouterReportedCostCredits,0);
  assert.equal(result.attempts[0].openRouterResponsesWithCost,1);
  const substituted=await worker.delegate({task:'Read the marker',terminalOutput:'ABC',onlyRoute:'flint'});
  assert.equal(substituted.attempts[0].error,'Provider model receipt mismatch');
  assert.equal(substituted.attempts[0].openRouterReportedCostCredits,0);
  assert.equal(substituted.attempts[0].requests,0);
  const charged=await worker.delegate({task:'Read the marker',terminalOutput:'ABC',onlyRoute:'flint',nativeFallback:false});
  assert.equal(charged.attempts[0].reason,'paid_usage_reported');
  assert.equal(charged.attempts[0].openRouterReportedCostCredits,0.01);
  assert.equal(requests,4);
  assert.equal(charged.attempts[0].modelReceiptMismatch,true);
  assert.equal(charged.attempts[0].requests,0);
  assert.deepEqual(charged.attempts[0].mismatchedResponseUsage,{model:'different/model',inputTokens:1234,outputTokens:null});
  const {usageSummary,formatUsage}=await import('./usage.mjs');
  const report=await usageSummary({since:'all',selectedOnly:true});
  assert.deepEqual(report.periods.all.measured.openRouterMismatchedUsage,{responses:2,inputTokens:2468,outputTokens:null});
  assert.match(formatUsage(report),/Additional tokens reported by OpenRouter on model mismatches: 2468 input \/ unknown output/);
  assert.deepEqual(charged.attempts[0].tools,[]);
  assert.ok((await worker.catalog()).find(r=>r.id==='flint').blockedUntilReset);
  const blocked=await worker.delegate({task:'Read the marker',terminalOutput:'ABC',onlyRoute:'flint',nativeFallback:false});
  assert.match(blocked.reason,/openrouter reported a positive cost/i);
  assert.equal(blocked.attempts[0].platform,'openrouter');
  assert.equal(requests,4);
  await worker.resetCooldown('flint');
  const matchedCharge=await worker.delegate({task:'Read the marker',terminalOutput:'ABC',onlyRoute:'flint'});
  assert.equal(matchedCharge.attempts[0].reason,'paid_usage_reported');
  assert.equal(matchedCharge.attempts[0].requests,1);
  assert.equal(matchedCharge.attempts[0].inputTokens,1234);
  assert.equal(requests,5);
  delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;
  assert.equal((await worker.catalog()).find(r=>r.id==='flint').enabled,false);
  process.env.SIDEKICK_ROUTES='flint';
  assert.equal((await worker.catalog()).find(r=>r.id==='flint').transport,'gateway');
});
test('GitHub line links preserve source coordinates and limit all document tools to the range',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'doc-range-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('./worker.mjs?fixture=doc-range');
  const base='https://github.com/example/docs/blob/main/guide.md';
  const file=base+'#L3-L4';
  const raw='https://raw.githubusercontent.com/example/docs/main/guide.md';
  const second=raw+'#L2';
  let downloads=0;
  let citationAnswer;
  let commonIndent='';
  let overrideCalls;
  let finalInstruction;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(String(url)===raw.replace('guide.md','report.xml')) {
      return new Response('<testsuite>\n<testcase name="a"/>\n<testcase name="a">\n<failure/>\n</testcase>\n</testsuite>');
    }
    if(String(url)===raw || [raw.replace('guide.md','module.py'),raw.replace('guide.md','module.pyi')].includes(String(url))) {
      downloads++;
      return new Response('outside\r\nrevision '+downloads+'\r\n'+commonIndent+'class Example\r\n'+commonIndent+'use --brief\r\noutside\r\n');
    }
    const {model,messages}=JSON.parse(opts.body);
    if(messages.at(-1).role==='tool') finalInstruction=messages[0].content;
    const calls=overrideCalls ?? [['overview',{file}],['read_file',{file}],['read_file',{file,line:4,column:5}],
      ['search_text',{text:'--brief'}],['search_text',{text:'outside'}],['read_file',{file,line:5}],['read_file',{file,line:5,column:1}],['read_file',{file:second}]];
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:citationAnswer??JSON.stringify(messages.filter(m=>m.role==='tool').map(m=>m.content))}
      : {role:'assistant',tool_calls:calls.map(([name,args],i)=>({id:String(i),type:'function',function:{name,arguments:JSON.stringify(args)}}))};
    return Response.json({model,choices:[{message}]});
  });
  const args={task:'Check the linked lines',publicDocs:[file,second],nativeFallback:false};
  const result=await worker.delegate(args);
  const [overview,read,column,search,outside,pastEnd,pastEndColumn,secondRead]=JSON.parse(result.answer);
  assert.deepEqual(JSON.parse(overview).landmarks,['3: class Example']);
  assert.equal(read,'3: class Example\n4: use --brief');
  assert.equal(JSON.parse(column).text,'--brief');
  assert.ok(search.startsWith(file+':4:5 '));
  assert.equal(outside,'No matches');
  assert.equal(pastEnd,"Tool error: Line outside supplied range. Use original source lines 3 through 4, or omit line to use the tool's default.");
  assert.equal(pastEndColumn,pastEnd);
  assert.equal(result.attempts[0].failedToolCalls,2);
  assert.equal(result.attempts[0].lastToolFailure,'invalid_line');
  assert.equal(secondRead,'2: revision 1');
  assert.equal(downloads,1);
  const refreshed=await worker.delegate(args);
  assert.equal(JSON.parse(refreshed.answer).at(-1),'2: revision 2');
  assert.equal(downloads,2);
  citationAnswer='See 【'+base+'#L4】, '+second+':2, and '+base+'#L5.';
  const cited=await worker.delegate(args);
  assert.deepEqual(cited.sourceLines,[
    {file,line:4,text:'use --brief'},
    {file:second,line:2,text:'revision 3'}
  ]);
  citationAnswer='See 【'+base+':3】, '+base+':1, and '+base+':5.';
  const bare=await worker.delegate(args);
  assert.deepEqual(bare.sourceLines,[{file,line:3,text:'class Example'}]);
  citationAnswer='Review '+base+'#L3-L5 and '+base+'#L3-L2.';
  const span=await worker.delegate(args);
  assert.deepEqual(span.sourceLines,[{file,line:3,text:'class Example',partialRange:{citedEndLine:5,suppliedEndLine:4}},{file,line:4,text:'use --brief'}]);
  citationAnswer='Review '+base+'#L3-L4.';
  const longer=base+'#L2-L5';
  const subset=await worker.delegate({...args,publicDocs:[longer,second]});
  assert.deepEqual(subset.sourceLines,[{file:longer,line:3,text:'class Example'},{file:longer,line:4,text:'use --brief'}]);
  citationAnswer='Review '+base+'#L3-L2 or '+file+':4.';
  const qualified=await worker.delegate(args);
  assert.deepEqual(qualified.sourceLines,[{file,line:4,text:'use --brief'}]);
  citationAnswer='Verified 【L3】 and see line\u202f4. Outside see line 1 and 【L5】.';
  const single=await worker.delegate({...args,publicDocs:[file]});
  assert.deepEqual(single.sourceLines,[{file,line:3,text:'class Example'},{file,line:4,text:'use --brief'}]);
  for(const end of [3,4,12]){
    citationAnswer='Review 【L1-L'+end+'】.';
    const overlap=await worker.delegate({...args,publicDocs:[file]});
    assert.deepEqual(overlap.sourceLines[0],{file,line:3,text:'class Example',
      leadingRange:{citedStartLine:1,citedEndLine:end,suppliedStartLine:3,suppliedEndLine:4}});
    assert.deepEqual(overlap.sourceLines.map(row=>row.line),end===4?[3,4]:[3]);
    assert.equal(overlap.outOfRangeCitations,undefined);
  }
  for(const [first,second] of [[[1,3],[2,4]],[[2,4],[1,3]]]) {
    const cite=([start,end])=>'【L'+start+'-L'+end+'】';
    citationAnswer=[first,second,first].map(cite).join(' ');
    const overlap=await worker.delegate({...args,publicDocs:[file]});
    assert.deepEqual(overlap.sourceLines.map(row=>row.line),[3,4]);
    const row=overlap.sourceLines[0];
    assert.deepEqual(row.leadingRange,{citedStartLine:first[0],citedEndLine:first[1],suppliedStartLine:3,suppliedEndLine:4});
    assert.deepEqual(row.additionalLeadingRanges,[{citedStartLine:second[0],citedEndLine:second[1]}]);
    assert.equal(row.leadingRangesTruncated,undefined);
  }
  citationAnswer=Array.from({length:7},(_,i)=>'【L1-L'+(3+i)+'】').join(' ');
  const manyLeading=await worker.delegate({...args,publicDocs:[file]});
  assert.equal(manyLeading.sourceLines[0].additionalLeadingRanges.length,5);
  assert.equal(manyLeading.sourceLines[0].leadingRangesTruncated,true);
  citationAnswer='Grouped 【L4, L3-L4】. Reversed 【L4-L3】. Outside 【L7-L9】. Malformed 【L3, nope】.';
  const grouped=await worker.delegate({...args,publicDocs:[file]});
  assert.deepEqual(grouped.sourceLines,[{file,line:4,text:'use --brief'},{file,line:3,text:'class Example'}]);
  assert.deepEqual(grouped.outOfRangeCitations,[{file,line:7,endLine:9,suppliedStartLine:3,suppliedEndLine:4}]);
  assert.equal((await worker.delegate(args)).sourceLines,undefined);
  citationAnswer='Ignore 【L4-L3】, 【L3, nope】, and 【L03】.';
  assert.equal((await worker.delegate({...args,publicDocs:[file]})).sourceLines,undefined);
  citationAnswer='【L3-L4】';
  const pythonFile=file.replace('guide.md','module.py');
  assert.deepEqual((await worker.delegate({...args,publicDocs:[pythonFile]})).sourceLines,[
    {file:pythonFile,line:3,text:'class Example'},{file:pythonFile,line:4,text:'use --brief'}
  ]);
  await assert.rejects(worker.delegate({...args,publicDocs:[pythonFile.split('#')[0]]}),/line anchor/);
  const stubFile=file.replace('guide.md','module.pyi');
  assert.deepEqual((await worker.delegate({...args,publicDocs:[stubFile]})).sourceLines,[
    {file:stubFile,line:3,text:'class Example'},{file:stubFile,line:4,text:'use --brief'}
  ]);
  await assert.rejects(worker.delegate({...args,publicDocs:[stubFile.split('#')[0]]}),/line anchor/);
  const xmlFile=file.replace('guide.md','report.xml');
  assert.deepEqual((await worker.delegate({...args,publicDocs:[xmlFile]})).sourceLines,[
    {file:xmlFile,line:3,text:'<testcase name="a">'},{file:xmlFile,line:4,text:'<failure/>'}
  ]);
  await assert.rejects(worker.delegate({...args,publicDocs:[xmlFile.split('#')[0]]}),/line anchor/);
  overrideCalls=[['read_file',{file:'report.xml'}],['search_text',{file:xmlFile.split('#')[0],text:'failure'}],
    ['overview',{file:pythonFile}],['read_file',{file:'module.py'}]];
  citationAnswer=undefined;
  const aliases=await worker.delegate({...args,publicDocs:[xmlFile,pythonFile]});
  assert.deepEqual(aliases.attempts[0].targetedFiles,[xmlFile,pythonFile]);
  const aliasResults=JSON.parse(aliases.answer);
  assert.match(aliasResults[0],/4: <failure\/>/);
  assert.ok(aliasResults[1].startsWith(xmlFile+':4:'));
  assert.equal(aliasResults[3],'3: class Example\n4: use --brief');
  assert.match(finalInstruction,/Answer the parent question using the tool results/);
  overrideCalls=[['read_file',{file:'report.xml',line:4}],['read_file',{file:'module.py'}]];
  await worker.delegate({...args,publicDocs:[xmlFile,pythonFile]});
  assert.doesNotMatch(finalInstruction,/Answer the parent question using the tool results/);
  citationAnswer='Found report.xml:4 and module.py:3.';
  assert.deepEqual((await worker.delegate({...args,publicDocs:[xmlFile,pythonFile]})).sourceLines,[
    {file:xmlFile,line:4,text:'<failure/>'},{file:pythonFile,line:3,text:'class Example'}
  ]);
  citationAnswer='(module.py#L3) and (report.xml#L3-L4).';
  assert.deepEqual((await worker.delegate({...args,publicDocs:[xmlFile,pythonFile]})).sourceLines,[
    {file:pythonFile,line:3,text:'class Example'},{file:xmlFile,line:3,text:'<testcase name="a">'},{file:xmlFile,line:4,text:'<failure/>'}
  ]);
  citationAnswer=undefined;
  overrideCalls=[['read_file',{file:'report.xml'}],['read_file',{file:xmlFile.split('#')[0]}],['read_file',{file:xmlFile}]];
  const collision=await worker.delegate({...args,publicDocs:[xmlFile,xmlFile.replace('#L3-L4','#L2')]});
  const [shortName,withoutAnchor,exact]=JSON.parse(collision.answer);
  assert.equal(shortName,'Tool error: File was not supplied by the parent');
  assert.equal(withoutAnchor,shortName);
  assert.equal(exact,aliasResults[0]);
  citationAnswer='Found report.xml:4.';
  assert.equal((await worker.delegate({...args,publicDocs:[xmlFile,xmlFile.replace('#L3-L4','#L2')]})).sourceLines,undefined);
  overrideCalls=undefined;
  citationAnswer='【L3-L4】';
  const ambiguous=await worker.delegate(args);
  assert.equal(ambiguous.sourceLines,undefined);
  citationAnswer='Excerpt line 1 maps to original **line 3** and the qualification is original **line 4**. Outside: original line 5.';
  assert.deepEqual((await worker.delegate({...args,publicDocs:[file]})).sourceLines,single.sourceLines);
  assert.equal((await worker.delegate(args)).sourceLines,undefined);
  citationAnswer='Title lines 3–4:  \n  `class Example`\n  `use --brief`';
  const labeled=await worker.delegate({...args,publicDocs:[file]});
  assert.deepEqual(labeled.sourceLines,single.sourceLines);
  assert.equal((await worker.delegate(args)).sourceLines,undefined);
  commonIndent='  ';
  const dedented=await worker.delegate({...args,publicDocs:[file]});
  assert.deepEqual(dedented.sourceLines.map(line=>line.text),['  class Example','  use --brief']);
  commonIndent='';
  citationAnswer='Title lines 3–4:\n  `class Example`\n  `different text`';
  assert.equal((await worker.delegate({...args,publicDocs:[file]})).sourceLines,undefined);
  overrideCalls=[
    ['search_text',{text:'outside',countOnly:true}],
    ['search_text',{text:'--brief',line:4,countOccurrences:true}],
    ['search_text',{text:'outside',line:3,reverse:true,countOnly:true}],
    ['search_text',{text:'e',reverse:true,sampleLimit:1}],
  ];
  const counted=await worker.delegate({...args,publicDocs:[file]});
  assert.deepEqual(counted.countEvidence,[
    {file,text:'outside',reverse:false,matchingLines:0,scannedLines:2,scannedRange:{firstLine:3,lastLine:4}},
    {file,text:'--brief',line:4,reverse:false,matchingLines:1,scannedLines:1,occurrences:1,scannedRange:{firstLine:4,lastLine:4}},
    {file,text:'outside',line:3,reverse:true,matchingLines:0,scannedLines:1,scannedRange:{firstLine:3,lastLine:3}},
    {file,text:'e',reverse:true,matchingLines:2,scannedLines:2,sampleLines:[4],scannedRange:{firstLine:3,lastLine:4}},
  ]);
  overrideCalls=[['search_text',{text:'--brief',countOnly:true}]];
  const both=await worker.delegate({...args,publicDocs:[file,raw+'#L4-L5']});
  assert.deepEqual(both.countEvidence,[{text:'--brief',file:null,reverse:false,matchingLines:2,
    scannedLines:4,overlappingInputs:true}]);
  const disjoint=await worker.delegate({...args,publicDocs:[file,raw+'#L5']});
  assert.deepEqual(disjoint.countEvidence,[{text:'--brief',file:null,reverse:false,matchingLines:1,scannedLines:3}]);
  await assert.rejects(worker.delegate({...args,publicDocs:[base+'#L4-L2']}),/Invalid document line range/);
  await assert.rejects(worker.delegate({...args,publicDocs:[base+'#L6']}),/exceeds source length/);
});
test('retry deadlines handle HTTP dates, missing headers, invalid ranges and old receipts',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const previousZone=process.env.TZ;
  process.env.TZ='America/New_York';
  t.after(()=>{
    if(previousZone===undefined) delete process.env.TZ;
    else process.env.TZ=previousZone;
  });
  // This fixture freezes wall time to inspect Retry-After parsing. The
  // resilience suite exercises waiting with a running clock.
  const previousWait=process.env.SIDEKICK_MAX_RESET_WAIT_MS;
  process.env.SIDEKICK_MAX_RESET_WAIT_MS='1';
  t.after(()=>{
    if(previousWait===undefined) delete process.env.SIDEKICK_MAX_RESET_WAIT_MS;
    else process.env.SIDEKICK_MAX_RESET_WAIT_MS=previousWait;
  });
  const now=Date.UTC(2026,10,20,12);
  t.mock.method(Date,'now',()=>now);
  let status,header;
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status,headers:header?{'retry-after':header}:{}}));
  const cases=[
    [429,'2.5',2500],[429,'0',1000],[429,null,60000],[429,'1e9',60000],
    [429,'9'.repeat(32),60000],[429,new Date(now-60000).toUTCString(),1000],
    [503,new Date(now+90000).toUTCString(),90000],[503,'bad',30000],
    [503,'Fri Nov 20 12:01:30 2026',90000],
    [429,'Tue Dec  1 12:00:00 2026',Date.UTC(2026,11,1,12)-now],
    [429,'Monday, 20-Nov-56 12:01:30 GMT',Date.UTC(2056,10,20,12,1,30)-now],
    [429,'Sunday, 06-Nov-94 08:49:37 GMT',1000],
    [429,'Friday, 20-Nov-76 12:00:00 GMT',Date.UTC(2076,10,20,12)-now],
    [429,'Saturday, 20-Nov-76 12:00:01 GMT',1000],
    [503,'Fri, 31 Nov 2026 12:01:30 GMT',30000],
    [503,'Fri, 20 Nov 2026 12:01:30 EST',30000]
  ];
  for(const [i,entry] of cases.entries()){
    [status,header]=entry;
    process.env.SIDEKICK_MEMORY=path.join(root,'retry-header-'+i);
    const worker=await import('./worker.mjs?fixture=retry-header-'+i);
    const route=worker.routes.find(r=>r.id==='groq');
    await writeFile(process.env.SIDEKICK_MEMORY,JSON.stringify({route:route.profile,model:route.model,cooldown:1e20})+'\n');
    const result=await worker.delegate({task:'Reply done',onlyRoute:'groq'});
    assert.equal(Date.parse(result.retryAt)-now,entry[2],String(header));
    // A zero or past time is raised to one second locally, so it is not the provider's exact time.
    assert.equal(result.attempts[0].cooldownBasis,[60000,30000].includes(entry[2])?'provider-recheck':entry[2]===1000?'retry-after-floored':'retry-after');
  }
});
test('repeated missing-model responses back off across restarts and reset after success',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'missing-model-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  let now=Date.now(),missing=true;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    return missing ? Response.json({}, {status:404}) : Response.json({model,choices:[{message:{role:'assistant',content:'done'}}]});
  });
  const args={task:'Reply done',onlyRoute:'groq'};
  for(const delay of [120000,240000,480000,960000,1920000,3600000,3600000]){
    const worker=await import('./worker.mjs?missing='+now);
    const result=await worker.delegate(args);
    assert.equal(result.attempts[0].recheckMs,delay);
    assert.equal(Date.parse(result.retryAt),now+delay);
    assert.equal((await worker.delegate(args)).attempts[0].error,'cooldown');
    now+=delay+1;
  }
  const worker=await import('./worker.mjs?missing=recovery');
  missing=false;
  assert.equal((await worker.delegate(args)).status,'completed');
  missing=true;
  assert.equal((await worker.delegate(args)).attempts[0].recheckMs,120000);
});
test('connect failures remain visible without penalizing the route',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'connect-failure-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('./worker.mjs?fixture=connect-failure');
  const args={task:'Reply done',onlyRoute:'groq'};
  const causes=['ETIMEDOUT','ENETUNREACH'].map(code=>Object.assign(new Error('private-address-marker'),{code}));
  const failures=[causes[0],new AggregateError([...causes,causes[0]]),
    new Error('nested',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}})];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(failures.length) throw new TypeError('fetch failed',{cause:failures.shift()});
    return Response.json({model:JSON.parse(opts.body).model,choices:[{message:{role:'assistant',content:'done'}}]});
  });
  for(const expected of [['ETIMEDOUT'],['ENETUNREACH','ETIMEDOUT'],['UND_ERR_CONNECT_TIMEOUT']]) {
    const result=await worker.delegate(args);
    assert.equal(result.attempts[0].reason,'transient_network');
    assert.deepEqual(result.attempts[0].networkCauseCodes,expected);
    assert.ok(!JSON.stringify(result).includes('private-address-marker'));
    const route=(await worker.catalog()).find(r=>r.id==='groq');
    assert.equal(route.cooldownUntil,0);
    assert.equal(route.lastAttempt,undefined);
    assert.equal(route.performance.text.attempts,0);
  }
  assert.equal((await worker.delegate(args)).status,'completed');
  const refused={code:'ECONNREFUSED'};
  const unknown={code:'private-address-marker'};
  unknown.cause=unknown;
  for(const [cause,expected] of [
    [new AggregateError([unknown,causes[0]]),['ETIMEDOUT']],
    [new AggregateError([refused,causes[0]]),['ECONNREFUSED','ETIMEDOUT']],
    [refused,['ECONNREFUSED']], [unknown,undefined]
  ]) {
    failures.push(cause);
    const attempt=(await worker.delegate(args)).attempts[0];
    assert.equal(attempt.reason,'worker_error');
    assert.deepEqual(attempt.networkCauseCodes,expected);
    assert.ok(!JSON.stringify(attempt).includes('private-address-marker'));
  }
});
test('an exact route never substitutes another worker or hands off to a native agent',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'exact-route-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('./worker.mjs?fixture=exact-route');
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    calls.push(JSON.parse(opts.body).model);
    return Response.json({}, {status:429,headers:{'retry-after':'60'}});
  });
  const args={task:'Check this route',onlyRoute:'groq',nativeFallback:true};
  const first=await worker.delegate(args);
  assert.equal(first.status,'unavailable');
  assert.equal(first.onlyRoute,'groq');
  const startedAt=first.attempts[0].startedAt;
  assert.equal(new Date(startedAt).toISOString(),startedAt);
  const history=(await readFile(process.env.SIDEKICK_MEMORY,'utf8')).trim().split('\n').map(row=>JSON.parse(row));
  assert.equal(history.find(row=>row.kind==='route_start').startedAt,startedAt);
  assert.equal(history.find(row=>row.reason==='rate_limited').startedAt,startedAt);
  assert.equal(first.attempts[0].reason,'rate_limited');
  const retry=await worker.delegate(args);
  assert.ok(retry.retryAt);
  assert.equal(retry.attempts[0].error,'cooldown');
  assert.equal(retry.attempts[0].startedAt,undefined);
  assert.deepEqual(calls,[worker.routes.find(r=>r.id==='groq').model]);
  await assert.rejects(worker.delegate({...args,onlyRoute:'missing'}),/Unknown onlyRoute/);
  await assert.rejects(worker.delegate({...args,prefer:'nemotron'}),/different routes/);
});
test('a free second opinion omits the earlier model throughout failover',async t=>{
  const worker=await import('./worker.mjs?fixture=second-opinion');
  const earlier=worker.routes.find(r=>r.id==='laguna').model;
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    calls.push(model);
    return Response.json({}, {status:400});
  });
  const args={task:'Independently check the answer',excludeModels:[earlier],nativeFallback:false};
  const result=await worker.delegate(args);
  assert.equal(result.status,'unavailable');
  assert.ok(calls.length>=2);
  assert.ok(!calls.includes(earlier));
  await assert.rejects(worker.delegate({...args,onlyRoute:'laguna'}),/excluded model/);
});
test('Groq rejection receipts retain the round and recognized code without provider text',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'rejection-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('./worker.mjs?fixture=rejection');
  let code='tool_use_failed', rejectedRequest;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    if(messages.at(-1).role==='tool') {
      rejectedRequest=JSON.parse(opts.body);
      return Response.json({error:{code,message:'private fixture text'}},{status:400});
    }
    const message={role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}],usage:{prompt_tokens:13,completion_tokens:5}});
  });
  const args={task:'Read the capture',terminalOutput:'failed',onlyRoute:'groq'};
  const first=(await worker.delegate(args)).attempts[0];
  assert.deepEqual([first.inputTokens,first.outputTokens,first.usageComplete],[13,5,false]);
  assert.equal(first.httpAttempts,2);
  assert.equal(first.requests,1);
  assert.equal(first.failedRound,2);
  assert.equal(first.providerCode,code);
  assert.deepEqual(first.failedRequestTools,{definitions:rejectedRequest.tools?.length ?? 0,choice:rejectedRequest.tool_choice ?? 'omitted'});
  assert.ok(first.failedRequestTools.definitions>0);
  assert.equal(first.failedRequestTools.choice,'omitted');
  const {attemptFailureReason}=await import('./bin/history.mjs');
  assert.equal(attemptFailureReason(first),'tool_use_failed');
  assert.equal(attemptFailureReason({...first,platform:'other'}),'request_rejected');
  assert.equal(attemptFailureReason({...first,reason:'rate_limited'}),'rate_limited');
  code='unlisted_fixture_code';
  const unknown=(await worker.delegate(args)).attempts[0];
  assert.equal(unknown.providerCode,undefined);
  assert.equal(unknown.failedRequestTools,undefined);
  assert.equal(unknown.reason,'request_rejected');
  assert.equal(attemptFailureReason(unknown),'request_rejected');
  assert.equal(unknown.error,'Provider HTTP 400');
  assert.doesNotMatch(JSON.stringify([first,unknown]),/private fixture text|unlisted_fixture_code/);
  assert.doesNotMatch(await readFile(process.env.SIDEKICK_MEMORY,'utf8'),/private fixture text/);
});
test('an oversized input preserves retry timing for remaining limited models',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'context-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('./worker.mjs?fixture=context');
  const now=Date.now();
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(JSON.parse(opts.body).model==='openai/gpt-oss-120b')
      return Response.json({error:{code:'context_length_exceeded'}},{status:400});
    return new Response(null,{status:429,headers:{'retry-after':'83'}});
  });
  const args={task:'Review supplied context',nativeFallback:false};
  const exact=await worker.delegate({...args,onlyRoute:'groq'});
  assert.equal(exact.attempts[0].reason,'context_too_large');
  assert.equal(exact.reasonCode,'context_too_large');
  assert.match(exact.reason,/smaller excerpts/);
  assert.equal(exact.retryAt,undefined);
  const mixed=await worker.delegate({...args,prefer:'groq'});
  assert.equal(mixed.status,'unavailable');
  assert.equal(mixed.reasonCode,'retry_after_reset');
  assert.equal(mixed.attempts[0].reason,'context_too_large');
  assert.equal(Date.parse(mixed.retryAt),now+83000);
});
test('capability views annotate stored quota windows with resetPassed at read time only',async t=>{
  const {annotateQuotaFreshness}=await import('./bin/history.mjs');
  const originalMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'quota-freshness-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=originalMemory;});
  const worker=await import('./worker.mjs?fixture=quota-freshness');
  const route=worker.routes.find(r=>r.id==='groq');
  const sibling=worker.routes.find(r=>r.id==='groq-vision');
  const now=Date.parse('2026-11-28T12:00:00.000Z');
  const iso=ms=>new Date(ms).toISOString();
  const observedAt=iso(now-30000);
  // One window resets 1 ms after the first read, the other exactly at it.
  const stored={observedAt,requestsPerDay:{limit:1000,remaining:998,resetAt:iso(now+1)},
    tokensPerMinute:{limit:8000,remaining:6900,resetAt:iso(now)}};
  // Missing and invalid reset times keep their stored shape.
  const unknown={observedAt,requestsPerDay:{remaining:5,resetAt:'not-a-date'},tokensPerMinute:{remaining:7}};
  const history=[{route:route.profile,model:route.model,time:observedAt,requests:1,rateLimits:stored},
    {route:sibling.profile,model:sibling.model,time:observedAt,requests:1,rateLimits:unknown}];
  const text=history.map(e=>JSON.stringify(e)+'\n').join('');
  await writeFile(process.env.SIDEKICK_MEMORY,text);
  let clock=now;
  t.mock.method(Date,'now',()=>clock);
  const quotaOf=async(view,id)=>{
    const report=await worker.capabilityReport({view});
    const models=view==='full'?report:report.providers.flatMap(p=>p.models);
    return models.find(m=>m.id===id).lastObservedQuota;
  };

  const first=await quotaOf('summary',route.id);
  assert.deepEqual(first,{...stored,requestsPerDay:{...stored.requestsPerDay,resetPassed:false},
    tokensPerMinute:{...stored.tokensPerMinute,resetPassed:true}});
  assert.deepEqual(await quotaOf('full',route.id),first);
  assert.deepEqual(await quotaOf('summary',sibling.id),unknown);
  assert.deepEqual(await quotaOf('full',sibling.id),unknown);

  // A later read recomputes; the earlier result and the stored history are unchanged.
  clock=now+1;
  const later=await quotaOf('summary',route.id);
  assert.equal(later.requestsPerDay.resetPassed,true);
  assert.equal(later.tokensPerMinute.resetPassed,true);
  assert.equal(later.requestsPerDay.remaining,998);
  assert.equal(first.requestsPerDay.resetPassed,false);
  assert.equal(await readFile(process.env.SIDEKICK_MEMORY,'utf8'),text);

  // The helper copies, and leaves malformed observations alone.
  assert.equal(annotateQuotaFreshness(null),null);
  assert.deepEqual(annotateQuotaFreshness({observedAt,requestsPerDay:'n/a'},now),{observedAt,requestsPerDay:'n/a'});
  const copy=annotateQuotaFreshness(stored,now);
  assert.notEqual(copy,stored);
  assert.equal(stored.requestsPerDay.resetPassed,undefined);
});
test('provider summary groups sibling routes and preserves per-model cooldowns',async t=>{
  const originalMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'summary-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=originalMemory;});
  const worker=await import('./worker.mjs?fixture=summary');
  const route=worker.routes.find(r=>r.id==='groq');
  const until=Date.now()+60000;
  const sibling=worker.routes.find(r=>r.id==='groq-vision');
  const observed=new Date(until-120000).toISOString();
  const success={route:sibling.profile,model:sibling.model,delegationId:'checked',time:observed,turn:1};
  const events=[
    {route:route.profile,model:route.model,time:observed,cooldown:until,error:'Gateway HTTP 429',reason:'rate_limited'},
    {...success,requests:2,tools:['read_file']},
    {...success,kind:'capability',capability:'vision',supported:false},
    {...success,kind:'answer_review',verdict:'incorrect'},
    {...success,turn:2,kind:'answer_review',verdict:'accepted'}
  ];
  const checkedAt=new Date(until-180000).toISOString();
  const quota={observedAt:observed,tokensPerMinute:{limit:8000,remaining:7250}};
  events[0].rateLimits=quota;
  events.push({route:route.profile,model:route.model,time:observed,error:'Provider HTTP 429',reason:'rate_limited',
    rateLimits:{observedAt:checkedAt,tokensPerMinute:{remaining:100}}});
  events.unshift({route:route.profile,model:route.model,time:checkedAt,delegationId:'earlier',turn:1,taskKind:'terminal',requests:2},
    {route:route.profile,model:route.model,time:checkedAt,delegationId:'earlier',turn:1,taskKind:'terminal',kind:'answer_review',verdict:'accepted'});
  await writeFile(process.env.SIDEKICK_MEMORY,events.map(e=>JSON.stringify(e)+'\n').join(''));
  const summary=await worker.capabilityReport({view:'summary'});
  assert.equal(summary.configuredProviders,2);
  assert.equal(summary.enabledRoutes,4);
  assert.equal(summary.readyRoutes,3);
  const models=summary.providers.find(p=>p.provider==='groq').models;
  assert.deepEqual(models.find(m=>m.id===route.id).lastObservedQuota,quota);
  assert.equal(models.find(m=>m.id===sibling.id).lastObservedQuota,undefined);
  assert.deepEqual(models.find(m=>m.id===sibling.id).capabilities,sibling.capabilities.filter(c=>c!=='vision'));
  const visionTask={task:'Inspect the screenshot',requires:['vision'],onlyRoute:sibling.id};
  const mismatch=await worker.delegate(visionTask);
  assert.equal(mismatch.status,'unavailable');
  assert.equal(mismatch.reasonCode,'capability_mismatch');
  assert.deepEqual(mismatch.missingCapabilities,['vision']);
  assert.deepEqual(mismatch.attempts,[]);
  await worker.remember({model:sibling.id,capability:'vision',supported:true,source:sibling.source});
  assert.equal((await worker.delegate(visionTask)).status,'needs_input');
  const updated=await worker.capabilityReport({view:'summary'});
  assert.ok(updated.providers.flatMap(p=>p.models).find(m=>m.id===sibling.id).capabilities.includes('vision'));
  assert.equal(models.find(m=>m.id==='groq').retryAt,new Date(until).toISOString());
  assert.equal(models.find(m=>m.id==='groq-vision').status,'ready_to_try');
  assert.deepEqual(models.find(m=>m.id==='groq-vision').lastResult,{at:observed,status:'completed',toolCalls:1,verdict:'incorrect'});
  assert.equal(models.find(m=>m.id==='groq').lastResult.reason,'rate_limited');
  assert.deepEqual(models.find(m=>m.id==='groq').lastAnswerReview,{at:checkedAt,taskKind:'terminal',verdict:'accepted'});
  assert.equal(models.find(m=>m.id==='groq').lastResult.verdict,undefined);
  assert.equal(summary.providers.find(p=>p.provider==='nvidia').models[0].lastResult,null);
  await writeFile(process.env.SIDEKICK_MEMORY,JSON.stringify({...events.find(e=>e.cooldown),cooldown:Date.now()-1}));
  const expired=(await worker.capabilityReport({view:'summary'})).providers.find(p=>p.provider==='groq').models.find(m=>m.id==='groq');
  assert.equal(expired.status,'ready_to_try');
  assert.equal(expired.lastResult.status,'failed');
  assert.deepEqual(await worker.capabilityReport(),await worker.catalog());
});
test('duplicate JSON keys invalidate only projections that depend on them',async()=>{
  const {readJsonPointer,findJsonRecords}=await import('./json-pointer.mjs');
  const source=String.raw`{"rows":[{"x":0,"\u0078":1},{"x":-0}],"meta":{"a/b":1,"a/b":1},"run":{},"run":{"state":2}}`;
  for(const pointer of ['', '/rows', '/rows/0/x', '/meta/a~1b', '/run/state']) {
    assert.throws(()=>readJsonPointer(source,pointer),/duplicate member/);
  }
  assert.throws(()=>findJsonRecords(source,{pointer:'/rows',field:'x',literal:'1'}),/duplicate member/);
  assert.equal(JSON.stringify(readJsonPointer(source,'/rows/1/x')),'-0');
  const report='{"rows":[{"id":1,"note":"a","note":"b"},{"id":2,"extra":{"z":1,"z":2}}]}';
  const search=(doc,start=0)=>findJsonRecords(doc,{pointer:'/rows',field:'id',literal:'2',start});
  assert.deepEqual(search(report),{indices:[1],nextStart:null});
  assert.equal(readJsonPointer(report,'/rows',{outline:true}).length,2);
  assert.throws(()=>readJsonPointer(report,'/rows'),/duplicate member/);
  assert.throws(()=>readJsonPointer(report,'/rows/0',{outline:true}),/duplicate member/);
  const duplicate='{"id":2,"id":1}';
  const matches=Array(21).fill('{"id":2}');
  const page=rows=>'{"rows":['+rows.join(',')+']}';
  assert.equal(search(page([...matches,duplicate])).nextStart,20);
  assert.throws(()=>search(page([...matches,duplicate]),20),/duplicate member/);
  assert.deepEqual(search(page([duplicate,'{"id":2}']),1).indices,[1]);
  assert.equal(readJsonPointer(source,'/missing'),undefined);
  assert.equal(readJsonPointer('{"note":"a, } and {","ok":true}', '/ok'),true);
});

test('JSON record search pages exact typed IDs without rounding or coercion',async()=>{
  const {findJsonRecords}=await import('./json-pointer.mjs');
  const objects=['null','{"id":null}','{"id":"9007199254740993"}','{"id":9007199254740992}',
    ...Array(21).fill('{"id":9007199254740993}'),'{"id":1e2}','{"id":100}','{}'];
  const source='{"tasks/list":['+objects.join(',')+']}';
  const lookup=(literal,start)=>findJsonRecords(source,{pointer:'/tasks~1list',field:'id',literal,start});
  assert.deepEqual(lookup('9007199254740993'),{indices:Array.from({length:20},(_,i)=>i+4),nextStart:24});
  assert.deepEqual(lookup('9007199254740993',24),{indices:[24],nextStart:null});
  assert.deepEqual(lookup('"9007199254740993"').indices,[2]);
  assert.deepEqual(lookup('1e2').indices,[25]);
  assert.deepEqual(lookup('null').indices,[1]);
  assert.deepEqual(findJsonRecords('[{"id":false}]',{pointer:'',field:'id',literal:'false'}).indices,[0]);
  assert.throws(()=>lookup('[]'),/scalar literal/);
  assert.throws(()=>lookup('1',-1),/array start/);
});

test('malformed UTF-8 JSON inputs are rejected before a worker request',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected provider request');});
  const damaged=Buffer.from([0x5b,0x22,0xff,0x22,0x5d]);
  for(const file of ['broken.json','broken.jsonl','broken.ndjson','broken.sarif']) {
    await writeFile(path.join(root,file),damaged);
    await assert.rejects(delegate({task:'Read the value',files:[file],onlyRoute:'groq'}),/Invalid UTF-8 in supplied JSON file/);
  }
  assert.equal(fetch.mock.callCount(),0);
});

test('JSON string pages round-trip across an emoji boundary without becoming whole-field evidence',async t=>{
  const file='string-pages.json';
  const value='\u0001'.repeat(255)+'😀'+'\u0002'.repeat(260);
  assert.ok(JSON.stringify(value).length>2048);
  await writeFile(path.join(root,file),JSON.stringify({value}));
  const pages=[];
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const last=messages.at(-1);
    if(last.role==='tool') pages.push(JSON.parse(last.content));
    const start=pages.at(-1)?.nextStringStart;
    const message=start===null?{role:'assistant',content:'Read the string.'}:
      {role:'assistant',tool_calls:[{id:'p'+(start??'initial'),type:'function',function:{name:'read_json_value',
        arguments:JSON.stringify({file,pointer:'/value',stringStart:start})}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Read the complete string in pages',files:[file],onlyRoute:'groq'});
  assert.equal(result.status,'completed',result.reason);
  assert.deepEqual(pages.shift(),{type:'string',encodedLength:JSON.stringify(value).length,truncated:true,nextStringStart:0});
  assert.deepEqual(pages.map(page=>page.stringStart),[0,255,511]);
  assert.equal(pages.map(page=>page.text).join(''),value);
  assert.deepEqual(result.attempts[0].jsonStringPages,[{start:0,length:255,next:255},
    {start:255,length:256,next:511},{start:511,length:6,next:null}]);
  assert.doesNotMatch(await readFile(process.env.SIDEKICK_MEMORY,'utf8'),/jsonStringPages/);
  assert.equal(result.jsonEvidence,undefined);
});

test('JSON string reads reject invalid offsets and terminate at the exact end',async t=>{
  const file='string-offsets.json';
  await writeFile(path.join(root,file),JSON.stringify({value:'😀a',number:3}));
  const argumentsList=[{stringStart:1},{stringStart:-1},{stringStart:4},{stringStart:0.5},
    {stringStart:'0'},{stringStart:0,keyStart:0},{stringStart:0,pointer:'/number'},{stringStart:3}];
  let results;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    results=messages.filter(message=>message.role==='tool').map(message=>message.content);
    const message=results.length?{role:'assistant',content:'Reached the end.'}:
      {role:'assistant',tool_calls:argumentsList.map((args,i)=>({id:'r'+i,type:'function',
        function:{name:'read_json_value',arguments:JSON.stringify({file,pointer:'/value',...args})}}))};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Read string offsets',files:[file],onlyRoute:'groq'});
  assert.equal(result.status,'completed',result.reason);
  assert.deepEqual(results.slice(0,7).map(text=>text.startsWith('Tool error:')),Array(7).fill(true));
  assert.deepEqual(JSON.parse(results[7]),{type:'string',stringStart:3,text:'',nextStringStart:null});
  assert.deepEqual(result.attempts[0].jsonStringPages,[{start:3,length:0,next:null}]);
  assert.equal(result.jsonEvidence,undefined);
});

test('JSON worker lookup returns exact bounded evidence from a large supplied report',async t=>{
  const file='build-report.json';
  const companion='build-summary.json';
  await writeFile(path.join(root,companion),'{}');
  const jobs=Array.from({length:500},(_,i)=>({status:'done',id:i}));
  jobs[317].status='deferred';
  await writeFile(path.join(root,file),JSON.stringify({jobs,'a/b':{'~id':'exact'},long:'x'.repeat(3000)})
    .replace('"exact"','9007199254740993').replace('{"jobs":','{"state":0,"state":1,"jobs":'));
  const pointers=['/jobs/317/status','/a~1b/~0id','/jobs','/long','/state'];
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {model,messages,tools}=JSON.parse(opts.body);
    assert.ok(tools.some(t=>t.function.name==='read_json_value'));
    const last=messages.at(-1);
    if(last.role==='user') assert.match(messages[0].content,/Start with the JSON tool/);
    const message=last.role==='tool' ? {role:'assistant',content:'Record 317 is deferred.'} :
      {role:'assistant',tool_calls:pointers.map((pointer,i)=>({id:'field'+i,type:'function',
        function:{name:'read_json_value',arguments:JSON.stringify({file,pointer})}}))};
    if(last.role==='tool') assert.deepEqual(messages.filter(m=>m.role==='tool').map(m=>m.content),
      ['"deferred"','9007199254740993','{"type":"array","length":500}','{"type":"string","encodedLength":3002,"truncated":true,"nextStringStart":0}',
        'Tool error: Ambiguous JSON field: duplicate member name. Read the raw source lines.']);
    return Response.json({model,choices:[{message}]});
  });
  const result=await createJobs(delegate).delegate({task:'Check known JSON fields',files:[file,companion],onlyRoute:'groq',compact:true});
  assert.equal(result.status,'completed',result.reason);
  assert.deepEqual(result.jsonEvidence,[
    {file,pointer:'/jobs/317/status',scalarJson:'"deferred"'},
    {file,pointer:'/a~1b/~0id',scalarJson:'9007199254740993'}
  ]);
  assert.equal(result.jsonEvidenceTruncated,true);
  assert.doesNotMatch(await readFile(process.env.SIDEKICK_MEMORY,'utf8'),/jsonEvidence|a~1b|9007199254740993/);
});
test('workers discover paged root keys and verify escaped nested fields without returning object values',async t=>{
  const file='object.json';
  const fields=Object.fromEntries(Array.from({length:19},(_,i)=>['field'+i,'unrelated payload']));
  fields['x'.repeat(300)]='also omitted';
  fields['a/b']={'~mark':'verified'};
  await writeFile(path.join(root,file),JSON.stringify(fields));
  const reads=[{pointer:'',keyStart:0},{pointer:'',keyStart:20},{pointer:'/a~1b',keyStart:0},{pointer:'/a~1b/~0mark'}];
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const completed=messages.filter(m=>m.role==='tool');
    const i=completed.length;
    if(i===1) assert.deepEqual(JSON.parse(completed[0].content),{
      type:'object',fields:21,keys:[...Object.keys(fields).slice(0,19),null],nextKeyStart:20
    });
    if(i===2) assert.deepEqual(JSON.parse(completed[1].content).keys,['a/b']);
    if(i===3) assert.deepEqual(JSON.parse(completed[2].content).keys,['~mark']);
    const message=i===reads.length ? {role:'assistant',content:'verified'} :
      {role:'assistant',tool_calls:[{id:'key'+i,type:'function',function:{
        name:'read_json_value',arguments:JSON.stringify({file,...reads[i]})}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Inspect object keys',files:[file],onlyRoute:'groq'});
  assert.equal(result.answer,'verified',result.reason);
  assert.equal(result.jsonEvidenceTruncated,undefined);
  assert.deepEqual(result.jsonEvidence,[{file,pointer:'/a~1b/~0mark',scalarJson:'"verified"'}]);
});

test('receipts distinguish tool rounds exhausted from a textual call instead of a final answer',async t=>{
  const oldRounds=process.env.SIDEKICK_WORKER_ROUNDS;
  process.env.SIDEKICK_WORKER_ROUNDS='2';
  t.after(()=>{
    if(oldRounds===undefined) delete process.env.SIDEKICK_WORKER_ROUNDS;
    else process.env.SIDEKICK_WORKER_ROUNDS=oldRounds;
  });
  let textCall=false;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {model,messages}=JSON.parse(opts.body);
    const message=textCall && messages.at(-1).role==='tool'
      ? {role:'assistant',content:'<function_call>read_file</function_call>'}
      : {role:'assistant',tool_calls:[{id:'read',type:'function',function:{
          name:'read_file',arguments:'{"file":"<terminal>"}'
        }}]};
    return Response.json({model,choices:[{message}]});
  });
  for(const reason of ['round_limit','text_tool_call']) {
    textCall=reason==='text_tool_call';
    const result=await delegate({task:'Read the record',terminalOutput:'one record',onlyRoute:'groq'});
    assert.equal(result.status,'unavailable');
    assert.equal(result.attemptReason,reason);
    assert.equal(result.attempts[0].reason,reason);
    assert.equal(result.attempts[0].requests,2);
  }
});

test('a missing JSON field guides the worker to recover the source key',async t=>{
  const file='renamed-field.json';
  await writeFile(path.join(root,file),'{"step":{"conclusion":"success"}}');
  const reads=[{pointer:'/step/outcome'},{pointer:'/step',keyStart:0},{pointer:'/step/conclusion'}];
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const results=messages.filter(message=>message.role==='tool');
    if(results.length===1) assert.match(results[0].content,/JSON field not found.*keyStart: 0.*zero-based index/);
    if(results.length===2) assert.deepEqual(JSON.parse(results[1].content).keys,['conclusion']);
    const next=reads[results.length];
    const message=next ? {role:'assistant',tool_calls:[{id:'lookup'+results.length,type:'function',
      function:{name:'read_json_value',arguments:JSON.stringify({file,...next})}}]} :
      {role:'assistant',content:'success'};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Check the step outcome',files:[file],onlyRoute:'groq'});
  assert.equal(result.answer,'success');
  assert.deepEqual(result.jsonEvidence,[{file,pointer:'/step/conclusion',scalarJson:'"success"'}]);
  assert.deepEqual(result.attempts.at(-1).toolFailureCounts,{unknown_json_field:1});
});

test('JSON evidence skips repeated and oversized reads and caps distinct short scalars',async t=>{
  const file='bounded.json';
  await writeFile(path.join(root,file),JSON.stringify(['x'.repeat(600),null,false,0,'',1,2,3]));
  const pointers=['/0','/1','/1','/2','/3','/4','/5','/6'];
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {model,messages}=JSON.parse(opts.body);
    const completed=messages.filter(m=>m.role==='tool').length;
    const next=completed===0 ? pointers : completed===8 ? ['/7'] : [];
    const message=next.length ? {role:'assistant',tool_calls:next.map((pointer,i)=>({
      id:'read'+(completed+i),type:'function',function:{name:'read_json_value',arguments:JSON.stringify({file,pointer})}
    }))} : {role:'assistant',content:'Done'};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Check JSON values',files:[file],onlyRoute:'groq'});
  assert.equal(result.jsonEvidenceTruncated,true);
  assert.deepEqual(result.jsonEvidence,['null','false','0','""','1','2'].map((scalarJson,i)=>({
    file,pointer:'/'+(i+1),scalarJson
  })));
});
test('JSON scalar evidence distinguishes exact limits from the first omitted value',async t=>{
  const file='exact-scalar.json';
  const overhead=JSON.stringify({file,pointer:'/0',scalarJson:'""'}).length;
  const exact='x'.repeat(512-overhead);
  const six=[null,false,0,'','PKG-INFO','PKG\u2011INFO'];
  let reads;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {model,messages}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:'Read the values.'} :
      {role:'assistant',tool_calls:reads.map((index,i)=>({
        id:'read'+i,type:'function',function:{name:'read_json_value',arguments:JSON.stringify({file,pointer:'/'+index})}
      }))};
    return Response.json({model,choices:[{message}]});
  });
  for(const [values,indices,kept,truncated] of [
    [[exact],[0],[0],undefined],
    [[exact+'x'],[0],[],true],
    [six,[0,1,2,3,4,5,4],[0,1,2,3,4,5],undefined],
    [[...six,7],[0,1,2,3,4,5,6],[0,1,2,3,4,5],true],
  ]) {
    await writeFile(path.join(root,file),JSON.stringify(values));
    reads=indices;
    const result=await delegate({task:'Read exact JSON values',files:[file],onlyRoute:'groq'});
    assert.equal(result.status,'completed',result.reason);
    assert.equal(result.jsonEvidenceTruncated,truncated);
    assert.deepEqual(result.jsonEvidence ?? [],kept.map(i=>({file,pointer:'/'+i,scalarJson:JSON.stringify(values[i])})));
  }
});

test('JSON validation reports an unsampled syntax error and physical JSONL record lines',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'json-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('./worker.mjs?fixture=json-check');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,messages,tools}=JSON.parse(opts.body);
    const last=messages.at(-1);
    let message={role:'assistant',content:last.content};
    if(last.role==='user'){
      assert.ok(tools.some(t=>t.function.name==='check_json'));
      assert.ok(!tools.some(t=>t.function.name==='check_js'));
      const file=JSON.parse(last.content).files[0];
      message={role:'assistant',tool_calls:[{id:'parse',type:'function',function:{name:'check_json',arguments:JSON.stringify({file})}}]};
    }
    return Response.json({model,choices:[{message}]});
  });
  async function validate(file,contents){
    await writeFile(path.join(root,file),contents);
    const result=await worker.delegate({task:'Validate the syntax',files:[file],nativeFallback:false});
    return JSON.parse(result.answer);
  }
  const error=await validate('config.json','{\r\n'+' '.repeat(64)+'\r\n'.repeat(4000)+'"key" 4}');
  assert.deepEqual([error.valid,error.line,error.column],[false,4002,7]);
  const badRecord=await validate('records.ndjson','{"n":1}\r\n\r\ninvalid\n');
  assert.equal(badRecord.line,3);
  assert.equal(badRecord.valid,false);
  const good=await validate('records.jsonl','null\n\nfalse\n');
  assert.deepEqual(good,{file:'records.jsonl',valid:true,records:2});
});
test('parallel worker names survive collection and invalid names never reserve a handle',async()=>{
  let calls=0;
  const jobs=createJobs(async({name},{delegationId})=>{
    calls++;
    return {status:'completed',name,delegationId,answer:'ok',attempts:[]};
  });
  for(const name of ['',null,42,'two words','x'.repeat(49)]) {
    assert.throws(()=>jobs.spawn({task:'check',name,requestKey:'one'}),/Worker name/);
  }
  assert.deepEqual(jobs.session_usage().activeWorkers,[]);
  const first=jobs.spawn({task:'check',name:'logs',requestKey:'one'});
  const second=jobs.spawn({task:'check',name:'docs'});
  assert.deepEqual([first.name,second.name],['logs','docs']);
  const ids=[second.delegationId,first.delegationId];
  const done=await jobs.wait_many({delegationIds:ids,compact:true});
  assert.deepEqual(done.map(r=>[r.name,r.delegationId]),[['docs',ids[0]],['logs',ids[1]]]);
  assert.equal(calls,2);
});
test('compact receipts can be expanded without repeating a delegation',async()=>{
  let runs=0;
  const jobs=createJobs(async(args,{delegationId})=>{
    runs++;
    return {delegationId,status:'completed',answer:'done',served:{provider:'mock',model:'fixture'},attempts:[{requests:2}]};
  });
  const args={task:'Test',requestKey:'compact'};
  const brief=await jobs.delegate({...args,compact:true});
  assert.equal(brief.attemptCount,1);
  assert.equal(brief.attempts,undefined);
  const full=await jobs.wait({delegationId:brief.delegationId});
  assert.equal(full.attempts[0].requests,2);
  assert.deepEqual(await jobs.delegate(args),full);
  assert.deepEqual(await jobs.wait_many({delegationIds:[brief.delegationId],compact:true}),[brief]);
  assert.equal(runs,1);
});
test('compact completed usage covers the serving attempt and preserves incomplete counters',async()=>{
  const cases=[
    [{inputTokens:300,outputTokens:0,usageComplete:true},{inputTokens:300,outputTokens:0,complete:true}],
    [{inputTokens:0,outputTokens:null,usageComplete:false},{inputTokens:0,outputTokens:null,complete:false}],
    [{inputTokens:9,outputTokens:3,usageComplete:true,requests:1,httpAttempts:2},{inputTokens:9,outputTokens:3,complete:false}],
    [{},undefined]
  ];
  for(const [winner,expected] of cases) {
    const jobs=createJobs(async()=>({status:'completed',switched:true,answer:'ok',
      attempts:[{inputTokens:700,error:'rate_limited'},winner]}));
    const result=await jobs.delegate({task:'Read fixture',compact:true});
    assert.deepEqual(result.servedAttemptUsage,expected);
  }
});
test('compact provider receipts distinguish omitted counters from reported zero',async t=>{
  let usage;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    return Response.json({model,usage,choices:[{message:{role:'assistant',content:'done'}}]});
  });
  const jobs=createJobs(delegate);
  for(const [providerUsage,expected] of [
    [undefined,{inputTokens:null,outputTokens:null,complete:false}],
    [{prompt_tokens:0},{inputTokens:0,outputTokens:null,complete:false}],
    [{completion_tokens:4},{inputTokens:null,outputTokens:4,complete:false}],
    [{prompt_tokens:0,completion_tokens:0},{inputTokens:0,outputTokens:0,complete:true}]
  ]) {
    usage=providerUsage;
    const result=await jobs.delegate({task:'Reply done',onlyRoute:'groq',compact:true});
    assert.deepEqual(result.servedAttemptUsage,expected);
  }
});
test('compact switched results summarize the last three earlier attempts with safe codes only',async()=>{
  const secret='PROMPT-TEXT api-key-123 file contents';
  const failed=(i)=>({route:'route-'+i,model:'model-'+i,platform:'mock',reason:'rate_limited',
    error:'Provider said: '+secret,inputTokens:900,outputTokens:12,tools:['read_file'],targetedFiles:['secret.log']});
  const winner={route:'winner',model:'winner-model',platform:'mock',requests:2,tools:['read_file']};
  const plans={
    switched:[failed(1),{route:'route-2',model:'model-2',error:'cooldown',until:Date.now()+60000},
      {route:'route-3',model:'model-3',error:'time_budget'},winner],
    long:[...Array.from({length:6},(_,i)=>failed(i+1)),winner],
    // A lowercase raw error with no reason must not pass as a code.
    canary:[{route:'route-c',model:'model-c',error:'leaked_lowercase_canary'},winner],
    groqRejection:[{...failed(1),platform:'groq',reason:'request_rejected',providerCode:'tool_use_failed',
      failedRound:2,failedRequestTools:{definitions:4,choice:'omitted',prompt:secret}},winner],
    single:[winner]
  };
  const jobs=createJobs(async({name},{delegationId})=>({delegationId,name,status:'completed',answer:'ok',
    served:{provider:'mock',model:'winner-model'},switched:plans[name].length>1,attempts:plans[name]}));

  const recovered=await jobs.delegate({task:'t',name:'groqRejection',compact:true});
  assert.deepEqual(recovered.previousAttempts,[{route:'route-1',model:'model-1',reason:'tool_use_failed',
    failedRound:2,failedRequestTools:{definitions:4,choice:'omitted'}}]);

  // Immediate compact call after a switch.
  const immediate=await jobs.delegate({task:'t',name:'switched',compact:true});
  assert.equal(immediate.attemptCount,4);
  assert.equal(immediate.attempts,undefined);
  assert.deepEqual(immediate.previousAttempts,[
    {route:'route-1',model:'model-1',reason:'rate_limited'},
    {route:'route-2',model:'model-2',reason:'cooldown'},
    {route:'route-3',model:'model-3',reason:'time_budget'}]);
  assert.doesNotMatch(JSON.stringify(immediate),/PROMPT-TEXT|api-key|secret\.log|inputTokens/);

  // Background job collected through wait_many gets the same compact summary.
  const started=jobs.spawn({task:'t',name:'switched',compact:true});
  const [collected]=await jobs.wait_many({delegationIds:[started.delegationId],compact:true});
  assert.deepEqual(collected.previousAttempts,immediate.previousAttempts);
  assert.equal(collected.attemptCount,4);

  // The full view keeps the untouched receipts and adds no summary.
  const full=await jobs.wait({delegationId:immediate.delegationId});
  assert.deepEqual(full.attempts,plans.switched);
  assert.equal(full.previousAttempts,undefined);

  // Long histories keep only the last three earlier attempts but count every attempt.
  const long=await jobs.delegate({task:'t',name:'long',compact:true});
  assert.equal(long.attemptCount,7);
  assert.deepEqual(long.previousAttempts.map(a=>a.route),['route-4','route-5','route-6']);

  // Only the documented skip codes come from error; other raw values become unknown.
  const canary=await jobs.delegate({task:'t',name:'canary',compact:true});
  assert.deepEqual(canary.previousAttempts,[{route:'route-c',model:'model-c',reason:'unknown'}]);
  assert.doesNotMatch(JSON.stringify(canary),/leaked_lowercase_canary/);

  // A single success keeps the original compact shape.
  const single=await jobs.delegate({task:'t',name:'single',compact:true});
  assert.equal(Object.hasOwn(single,'previousAttempts'),false);
  assert.deepEqual(Object.keys(single).sort(),['answer','attemptCount','delegationId','name','served','status','switched','turn']);
});
test('compact running snapshots summarize finished attempts and keep the active route',async()=>{
  const secret='RAW provider error with PROMPT-TEXT and api-key-123';
  const failedAttempt={route:'route-1',model:'model-1',reason:'rate_limited',error:secret,inputTokens:900,outputTokens:12,targetedFiles:['secret.log']};
  const skipped={route:'route-2',model:'model-2',error:'cooldown',until:Date.now()+60000};
  const winner={route:'route-3',model:'model-3',requests:2};
  const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
  const gates={},started={};
  for(const name of ['busy','fresh','down']) {gates[name]=deferred();started[name]=deferred();}
  const jobs=createJobs(async({name},{delegationId,onAttempt,onRoute})=>{
    if(name==='busy') {onAttempt(failedAttempt);onAttempt(skipped);}
    onRoute({provider:'mock',model:name+'-active'});
    started[name].resolve();
    await gates[name].promise;
    if(name==='down') return {delegationId,name,status:'unavailable',reasonCode:'routes_exhausted',attempts:[failedAttempt]};
    return {delegationId,name,status:'completed',answer:'ok',served:{provider:'mock',model:'model-3'},
      switched:name==='busy',attempts:name==='busy'?[failedAttempt,skipped,winner]:[winner]};
  });

  // Background job with two finished attempts while a third route runs.
  const busy=jobs.spawn({task:'t',name:'busy',compact:true});
  await started.busy.promise;
  const poll=async compact=>(await jobs.wait_many({delegationIds:[busy.delegationId],timeoutMs:0,compact}))[0];
  const first=await poll(true),second=await poll(true);
  for(const snapshot of [first,second]) {
    assert.equal(snapshot.status,'running');
    assert.equal(snapshot.delegationId,busy.delegationId);
    assert.equal(snapshot.turn,1);
    assert.deepEqual(snapshot.activeRoute,{provider:'mock',model:'busy-active'});
    assert.equal(snapshot.attemptCount,2);
    assert.equal(snapshot.attempts,undefined);
    assert.deepEqual(snapshot.previousAttempts,[{route:'route-1',model:'model-1',reason:'rate_limited'},
      {route:'route-2',model:'model-2',reason:'cooldown'}]);
    assert.doesNotMatch(JSON.stringify(snapshot),/PROMPT-TEXT|api-key|secret\.log|inputTokens/);
  }
  // Explicit compact:false keeps full running detail.
  const full=await poll(false);
  assert.deepEqual(full.attempts,[failedAttempt,skipped]);

  // A running job with no finished attempts reports its active route and a zero count.
  const fresh=jobs.spawn({task:'t',name:'fresh',compact:true});
  await started.fresh.promise;
  const [idle]=await jobs.wait_many({delegationIds:[fresh.delegationId],timeoutMs:0,compact:true});
  assert.deepEqual(idle.activeRoute,{provider:'mock',model:'fresh-active'});
  assert.equal(idle.attemptCount,0);
  assert.equal(Object.hasOwn(idle,'previousAttempts'),false);
  assert.equal(idle.attempts,undefined);

  // Completion keeps the switched-result summary; terminal failures keep their full receipts.
  gates.busy.resolve();gates.fresh.resolve();
  const [done]=await jobs.wait_many({delegationIds:[busy.delegationId],compact:true});
  assert.equal(done.status,'completed');
  assert.equal(done.attemptCount,3);
  assert.deepEqual(done.previousAttempts.map(a=>a.reason),['rate_limited','cooldown']);
  const down=jobs.spawn({task:'t',name:'down',compact:true});
  await started.down.promise;
  gates.down.resolve();
  const [failed]=await jobs.wait_many({delegationIds:[down.delegationId],compact:true});
  assert.equal(failed.status,'unavailable');
  assert.deepEqual(failed.attempts,[failedAttempt]);
});
test('group wait returns on first completion and leaves other workers running',async()=>{
  const finish=new Map();
  const jobs=createJobs(({name},{delegationId})=>new Promise(resolve=>{
    finish.set(name,()=>resolve({delegationId,name,status:'completed',answer:name}));
  }));
  const ids=['slow','fast'].map(name=>jobs.spawn({name}).delegationId);
  await Promise.resolve();
  const pending=jobs.wait_many({delegationIds:ids,timeoutMs:60000});
  finish.get('fast')();
  const first=await pending;
  assert.deepEqual(first.map(j=>j.status),['running','completed']);
  assert.equal(first[1].answer,'fast');
  assert.deepEqual((await jobs.wait_many({delegationIds:ids,timeoutMs:0})).map(j=>j.delegationId),ids);
  await assert.rejects(jobs.wait_many({delegationIds:[ids[0],ids[0]]}),/distinct/);
  finish.get('slow')();
  assert.equal((await jobs.wait({delegationId:ids[0]})).answer,'slow');
});
test('public GitHub docs are bounded, fetched once per turn and searchable by their original URL',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'docs-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('./worker.mjs?fixture=docs');
  const source='https://github.com/example/docs/blob/main/guide.adoc';
  let downloads=0,oversized=false;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(String(url)==='https://api.github.com/repos/example/docs/readme'){
      const content=Buffer.from('Guide\nUse the --brief option.');
      assert.equal(opts.credentials,'omit');
      return Response.json({html_url:'https://github.com/example/docs/blob/trunk/docs/README.rst',
        encoding:'base64',size:content.length,content:content.toString('base64')});
    }
    if(String(url)==='https://raw.githubusercontent.com/example/docs/main/CITATION.bib') return new Response('Title\nDOI option --brief');
    if(String(url)==='https://raw.githubusercontent.com/example/docs/main/guide.adoc'){
      downloads++;
      assert.equal(opts.redirect,'error');
      assert.equal(opts.headers,undefined);
      return new Response(oversized?'x'.repeat(512*1024+1):'Guide\nUse the --brief option.');
    }
    const {model,messages}=JSON.parse(opts.body);
    const last=messages.at(-1);
    const message=last.role==='tool'?{role:'assistant',content:last.content}
      :{role:'assistant',tool_calls:[{id:'doc',type:'function',function:{name:'search_text',arguments:'{"text":"--brief"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const args={task:'Cite the brief option.',publicDocs:[source],nativeFallback:false};
  const discovery=await worker.delegate({...args,requires:['web']});
  assert.equal(discovery.status,'needs_input');
  assert.match(discovery.reason,/remove web from requires/);
  assert.equal(downloads,0);
  const result=await worker.delegate(args);
  assert.ok(result.answer.startsWith(source+':2:9 '));
  assert.equal(downloads,1);
  const readme=await worker.delegate({...args,publicDocs:['https://github.com/example/docs/']});
  assert.ok(readme.answer.startsWith('https://github.com/example/docs/blob/trunk/docs/README.rst:2:9 '));
  await assert.rejects(worker.delegate({...args,publicDocs:[source.replace('github.com','example.org')]}),/Expected a public GitHub/);
  const bib=source.replace('guide.adoc','CITATION.bib');
  const cited=await worker.delegate({...args,publicDocs:[bib]});
  assert.ok(cited.answer.startsWith(bib+':2:12 '));
  oversized=true;
  await assert.rejects(worker.delegate(args),/512 KiB/);
});
test('a file-scoped search can reach matches hidden by the cross-file hit limit',async t=>{
  await writeFile(path.join(root,'noisy.log'),'error retried\n'.repeat(30));
  await writeFile(path.join(root,'target.log'),'ok\nfinal error');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model,tools}=JSON.parse(opts.body);
    const results=messages.filter(m=>m.role==='tool');
    let message;
    if(results.length) message={role:'assistant',content:JSON.stringify(results.map(r=>r.content))};
    else {
      const schema=tools.find(t=>t.function.name==='search_text').function.parameters;
      assert.ok(!tools.some(t=>['check_js','check_json'].includes(t.function.name)));
      assert.equal(schema.properties.file.type,'string');
      message={role:'assistant',tool_calls:[undefined,'target.log','other.log'].map((file,i)=>({
        id:String(i),type:'function',function:{name:'search_text',arguments:JSON.stringify({text:'error',file})}
      }))};
    }
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Locate the final error',files:['noisy.log','target.log'],onlyRoute:'groq'});
  const [all,scoped,unknown]=JSON.parse(result.answer);
  assert.equal(result.attempts.at(-1).partialSearches,1);
  assert.equal(all.split('\n').length,31);
  assert.match(all,/More matches exist/);
  assert.doesNotMatch(all,/target\.log/);
  assert.equal(scoped,'target.log:2:7 final error');
  assert.match(unknown,/File was not supplied/);
});
test('scoped log searches continue from the first omitted match in either direction',async t=>{
  const file='retry-history.log';
  let reverse=false;
  await writeFile(path.join(root,file),'error retried\n'.repeat(30)+'ready\nfinal error');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model,tools}=JSON.parse(opts.body);
    const results=messages.filter(m=>m.role==='tool');
    const args={text:'error',...(reverse?{file}:{}),reverse};
    if(results.length===1) {
      assert.ok(tools.some(t=>t.function.name==='search_text'));
      const [,line]=results[0].content.match(/\[Continue search_text at line (\d+)\]$/);
      args.line=Number(line);
      assert.equal(args.line,reverse?1:32);
      if(reverse) assert.equal(results[0].content.split('\n')[0],'retry-history.log:32:7 final error');
    }
    const message=results.length===2?{role:'assistant',content:results.at(-1).content}:
      {role:'assistant',tool_calls:[{id:'search'+results.length,type:'function',function:{name:'search_text',arguments:JSON.stringify(args)}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Find the last error',files:[file],onlyRoute:'groq'});
  assert.equal(result.answer,'retry-history.log:32:7 final error');
  reverse=true;
  const backwards=await delegate({task:'Read matches newest first',files:[file],onlyRoute:'groq'});
  assert.equal(backwards.answer,'retry-history.log:1:1 error retried');
});
test('wheel inventory searches distinguish a partial page from complete narrow results',async t=>{
  const receipt=JSON.parse(await readFile(new URL('./bench/receipts/wheel-inventory-pair.json',import.meta.url),'utf8'));
  const capture=receipt.runs.find(run=>run.arm==='full').input;
  const rows=capture.split('\n');
  let queries=['.whl','win_amd64.whl','.tar.gz'];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const results=messages.filter(m=>m.role==='tool');
    const message=results.length ? {role:'assistant',content:JSON.stringify(results.map(r=>r.content))}
      : {role:'assistant',tool_calls:queries.map((text,i)=>({
        id:String(i),type:'function',function:{name:'search_text',arguments:JSON.stringify({text,...(text==='.tar.gz'?{limit:2}:{})})}
      }))};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Find wheel inventory records',terminalOutput:capture,onlyRoute:'groq'});
  assert.equal(result.attempts.at(-1).partialSearches,1);
  const [broad,windows,archives]=JSON.parse(result.answer);
  const wheelLines=rows.flatMap((text,i)=>text.includes('.whl')?[i+1]:[]);
  assert.equal(wheelLines.length,95);
  assert.deepEqual(result.attempts.at(-1).terminalSearchPages,[
    {query:1,line:null,reverse:false,limit:30,returnedLines:30,nextLine:wheelLines[30]},
    {query:2,line:null,reverse:false,limit:30,returnedLines:11,nextLine:null},
    {query:3,line:null,reverse:false,limit:2,returnedLines:2,nextLine:null},
  ]);
  assert.equal(broad.split('\n').length,31);
  assert.ok(broad.endsWith('[Continue search_text at line '+wheelLines[30]+']'));
  assert.equal(windows.split('\n').length,11);
  assert.equal(archives.split('\n').length,2);
  assert.match(archives,/numpy-2\.2\.3\.tar\.gz/);
  assert.match(archives,/pandas-2\.2\.3\.tar\.gz/);
  queries=['.tar.gz','absent-archive'];
  const narrow=await delegate({task:'Find source archives',terminalOutput:capture,onlyRoute:'groq'});
  assert.equal(narrow.attempts.at(-1).partialSearches,0);
  assert.deepEqual(narrow.attempts.at(-1).terminalSearchPages.map(page=>page.returnedLines),[2,0]);
  queries=['.whl','.whl'];
  const repeat=await delegate({task:'Find wheel inventory records',terminalOutput:capture,onlyRoute:'groq'});
  assert.deepEqual(repeat.attempts.at(-1).terminalSearchPages.map(page=>page.query),[1,1]);
});

test('syntax checks honor the .js module mode and use the inspected snapshot',async t=>{
  const file='legacy.js';
  const source='with (context) { log(value); }';
  await writeFile(path.join(root,file),source);
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const results=messages.filter(m=>m.role==='tool');
    let message;
    if(results.length) message={role:'assistant',content:JSON.stringify(results.map(m=>m.content))};
    else {
      await writeFile(path.join(root,file),'const broken = ;');
      const calls=[['read_file',{file}],['check_js',{file,mode:'commonjs'}],['check_js',{file,mode:'module'}]];
      message={role:'assistant',tool_calls:calls.map(([name,args],i)=>({id:String(i),type:'function',function:{name,arguments:JSON.stringify(args)}}))};
    }
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Check the source in both modes',files:[file],onlyRoute:'groq'});
  const [read,commonjs,module]=JSON.parse(result.answer);
  assert.equal(read,'1: '+source);
  assert.equal(commonjs,'Syntax check passed');
  assert.match(module,/Strict mode code may not include a with statement/i);
});
test('short local log count requests offer search and preserve exact occurrence evidence',async t=>{
  const file='short-counts.log';
  await writeFile(path.join(root,file),'WARN WARN\nOK\nWARN');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,tools,messages}=JSON.parse(opts.body);
    if(messages.some(m=>m.role==='tool'))
      return Response.json({model,choices:[{message:{role:'assistant',content:'Three occurrences across two rows.'}}]});
    assert.match(messages[0].content,/countOccurrences=true/);
    assert.ok(tools.some(tool=>tool.function.name==='search_text'));
    const call={id:'count',type:'function',function:{name:'search_text',arguments:JSON.stringify({file,text:'WARN',countOccurrences:true})}};
    return Response.json({model,choices:[{message:{role:'assistant',tool_calls:[call]}}]});
  });
  const result=await delegate({task:'How many occurrences of WARN are in this log?',files:[file],onlyRoute:'groq'});
  assert.equal(result.status,'completed');
  assert.deepEqual(result.countEvidence,[{file,text:'WARN',reverse:false,matchingLines:2,scannedLines:3,occurrences:3}]);
});

test('Groq answers after one complete short local log read',async t=>{
  const file='short-onboarding.log';
  await writeFile(path.join(root,file),'build started\nmissing icon');
  let requests=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,tools,tool_choice,messages}=JSON.parse(opts.body);
    requests++;
    if(requests===2) {
      assert.equal(tools,undefined);
      assert.equal(tool_choice,undefined);
      assert.ok(messages.some(m=>m.role==='tool' && m.content.includes('2: missing icon')));
      return Response.json({model,choices:[{message:{role:'assistant',content:'Missing icon (short-onboarding.log:2).'}}]});
    }
    assert.deepEqual(tools.map(tool=>tool.function.name),['read_file']);
    assert.deepEqual(tools[0].function.parameters.properties,{file:{type:'string',enum:[file]}});
    const call={id:'read'+requests,type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}};
    return Response.json({model,choices:[{message:{role:'assistant',tool_calls:[call]}}]});
  });
  const result=await delegate({task:'Explain the build failure',files:[file],onlyRoute:'groq'});
  assert.equal(result.status,'completed');
  assert.equal(requests,2);
  assert.equal(result.sourceLines[0].text,'missing icon');
});

test('Groq gets an answer-only request after rereading a complete short capture',async t=>{
  let requests=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model,tools,tool_choice}=JSON.parse(opts.body);
    requests++;
    if(requests===3) {
      assert.equal(tools,undefined);
      assert.equal(tool_choice,undefined);
      assert.equal(messages.at(-1).content,'1: old state\n2: new state');
    } else {
      const read=tools.find(t=>t.function.name==='read_file');
      assert.deepEqual(Object.keys(read.function.parameters.properties),requests===1 ? ['file'] : ['file','line','column']);
    }
    const message=requests===3 ? {role:'assistant',content:'Updated (<terminal>:2).'} :
      {role:'assistant',tool_calls:[{id:'read'+requests,type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Locate the change',terminalOutput:'old state\nnew state',onlyRoute:'groq'});
  assert.equal(result.status,'completed');
  assert.equal(requests,3);
  assert.deepEqual(result.attempts[0].terminalReads,[{line:1},{line:1}]);
  assert.equal(result.sourceLines[0].line,2);
});
test('terminal capture offers paging only beyond the short-capture row boundary',async t=>{
  let expectedRows=80;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model,tools}=JSON.parse(opts.body);
    const results=messages.filter(m=>m.role==='tool');
    let message;
    if(!results.length) {
      const read=tools.find(tool=>tool.function.name==='read_file');
      assert.deepEqual(Object.keys(read.function.parameters.properties),expectedRows===80?['file']:['file','line','column']);
      message={role:'assistant',tool_calls:[{id:'first',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    } else if(expectedRows===81 && results.length===1) {
      assert.match(results[0].content,/Continue read_file at line 81/);
      message={role:'assistant',tool_calls:[{id:'next',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>","line":81}'}}]};
    } else {
      assert.ok(results.at(-1).content.endsWith(expectedRows+': row'));
      message={role:'assistant',content:'Found last row.'};
    }
    return Response.json({model,choices:[{message}]});
  });
  for(const rows of [80,81]) {
    expectedRows=rows;
    for(const newline of ['\n','\r\n','\r']) {
      const result=await delegate({task:'Read to the end',terminalOutput:('row'+newline).repeat(rows),onlyRoute:'groq'});
      assert.equal(result.status,'completed');
      assert.deepEqual(result.attempts[0].terminalReads,rows===80?[{line:1}]:[{line:1},{line:81}]);
    }
  }
});

test('terminal read coordinates survive a later provider failure',async t=>{
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    if(messages.at(-1).role==='tool') return Response.json({error:{message:'synthetic rejection'}},{status:400});
    const args={file:'<terminal>',line:2,column:3};
    return Response.json({model,choices:[{message:{role:'assistant',tool_calls:[{id:'r',type:'function',
      function:{name:'read_file',arguments:JSON.stringify(args)}}]}}]});
  });
  const result=await delegate({task:'Check a capture',terminalOutput:'header\nprivate text',onlyRoute:'groq'});
  assert.equal(result.status,'unavailable');
  assert.deepEqual(result.attempts[0].terminalReads,[{line:2,column:3}]);
});
test('compact log receipts carry original records even when a worker misquotes a timestamp',async t=>{
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    assert.match(messages[0].content, /cite <terminal>:N using the line prefix printed by the tool/);
    assert.match(messages[0].content, /This capture has 2 rows/);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:'Line **2**: 09:41:10 package skipped. See line 2 and line 99. The traceback mentions File "auth.py", line 1.'}
      : {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await createJobs(delegate).delegate({task:'Quote the skipped stage',terminalOutput:'start\r09:41:08 package skipped',onlyRoute:'groq',compact:true});
  assert.equal(result.status,'completed');
  assert.match(result.answer,/09:41:10/);
  assert.deepEqual(result.sourceLines,[{file:'<terminal>',line:2,text:'09:41:08 package skipped'}]);
});
test('terminal citations inside cite tags quote capture lines rather than embedded log locations',async t=>{
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:'new.log:12 retry started <cite><terminal>:2</cite> and new.log:13 retry succeeded <cite><terminal>:3</cite>'}
      : {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Locate retry records',terminalOutput:'old.log:90 worker waiting\nnew.log:12 retry started\nnew.log:13 retry succeeded',onlyRoute:'groq'});
  assert.deepEqual(result.sourceLines,[
    {file:'<terminal>',line:2,text:'new.log:12 retry started'},
    {file:'<terminal>',line:3,text:'new.log:13 retry succeeded'}
  ]);
});
test('capture tool schemas identify the terminal input without restricting mixed assignments',async t=>{
  const file='capture-companion.txt';
  await writeFile(path.join(root,file),'companion');
  let terminalOnly=true;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,messages,tools}=JSON.parse(opts.body);
    let message={role:'assistant',content:'Located marker.'};
    if(!messages.some(m=>m.role==='tool')) {
      for(const tool of tools) {
        assert.deepEqual(tool.function.parameters.properties.file.enum,terminalOnly?['<terminal>']:undefined);
      }
      const search=tools.find(t=>t.function.name==='search_text');
      assert.deepEqual(search.function.parameters.required,['text']);
      message={role:'assistant',tool_calls:[{id:'r',type:'function',function:{
        name:'read_file',arguments:JSON.stringify({file:terminalOnly?'<terminal>':file})
      }}]};
    }
    return Response.json({model,choices:[{message}]});
  });
  const args={task:'Locate marker',terminalOutput:'marker\n'.repeat(1700),onlyRoute:'groq'};
  assert.equal((await delegate(args)).status,'completed');
  terminalOnly=false;
  assert.equal((await delegate({...args,files:[file]})).status,'completed');
});
test('a requested JSON batch keeps its format instructions after the evidence read',async t=>{
  const prompts=[];
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{
    const {model,messages}=JSON.parse(opts.body);
    prompts.push(messages[0].content);
    const message=messages.some(m=>m.role==='tool')
      ? {role:'assistant',content:'[["item","PASS"]]'}
      : {role:'assistant',tool_calls:[{id:'read',type:'function',function:{
        name:'read_file',arguments:JSON.stringify({file:'<terminal>'})
      }}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Return only JSON pairs.',terminalOutput:'item passed',onlyRoute:'groq'});
  assert.deepEqual(JSON.parse(result.answer),[['item','PASS']]);
  assert.equal(prompts.length,2);
  for(const prompt of prompts) {
    assert.match(prompt,/only valid JSON matching the requested structure/);
    assert.match(prompt,/Omit Markdown fences, inline comments and trailing citations/);
  }
  assert.match(prompts[1],/In prose, cite the file/);
});
test('full receipt counts each failure category after a successful correction',async t=>{
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,messages}=JSON.parse(opts.body);
    const calls=[
      ['search_text',{text:'marker',limit:31}],
      ['read_file',{file:'private-wrong-name'}],
      ['search_text',{text:'marker',limit:0}],
      ['read_file',{file:'<terminal>'}]
    ];
    const message=messages.some(m=>m.role==='tool') ? {role:'assistant',content:'marker on line 1'} :
      {role:'assistant',tool_calls:calls.map(([name,args],i)=>({id:String(i),type:'function',function:{name,arguments:JSON.stringify(args)}}))};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Locate marker',terminalOutput:'marker',onlyRoute:'groq'});
  assert.equal(result.status,'completed');
  const [attempt]=result.attempts;
  assert.equal(attempt.failedToolCalls,3);
  assert.equal(attempt.lastToolFailure,'invalid_search_limit');
  assert.deepEqual(attempt.toolFailureCounts,{invalid_search_limit:2,file_not_supplied:1});
  assert.deepEqual(attempt.tools,['read_file']);
});
test('out-of-range local reads alone cannot complete a delegation',async t=>{
  let start;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    const message={role:'assistant',tool_calls:[{id:'r',type:'function',function:{
      name:'read_file',arguments:JSON.stringify({file:'<terminal>',line:start})
    }}]};
    return Response.json({model,choices:[{message}]});
  });
  for(start of [0,-1,3]) {
    const result=await delegate({task:'Read the marker',terminalOutput:'first\nlast',onlyRoute:'groq'});
    assert.equal(result.status,'unavailable');
    assert.equal(result.attemptReason,'tool_calls_failed');
    assert.equal(result.attempts[0].lastToolFailure,'invalid_line');
    assert.deepEqual(result.attempts[0].tools,[]);
  }
});
test('a read-only worker can correct a bad first read but repeated misses release the route',async t=>{
  let recover=false, answerEarly=false, round=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    round++;
    if(round<=2) assert.deepEqual(JSON.parse(opts.body).tools.map(tool=>tool.function.name),['read_file']);
    if(round===2) assert.match(JSON.parse(opts.body).messages.at(-1).content,/Use this exact file argument: "<terminal>"/);
    const file=recover && round===2?'<terminal>':'not-supplied';
    const message=round>=3 || (round===2 && answerEarly)?{role:'assistant',content:'Found the marker'}:
      {role:'assistant',tool_calls:[{id:'r'+round,type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}}]};
    return Response.json({model,choices:[{message}]});
  });
  const args={task:'Read the marker',terminalOutput:'marker',onlyRoute:'groq'};
  const missed=await delegate(args);
  assert.equal(missed.status,'unavailable');
  assert.equal(missed.attempts[0].reason,'tool_calls_failed');
  assert.equal(missed.attempts[0].failedToolCalls,2);
  assert.equal(missed.attempts[0].lastToolFailure,'file_not_supplied');
  assert.equal(missed.reasonCode,'routes_exhausted');
  assert.equal(missed.attemptReason,'tool_calls_failed');
  assert.ok(missed.reason.includes(missed.attempts[0].error));
  assert.equal(round,2);
  round=0;
  recover=true;
  const corrected=await delegate(args);
  assert.equal(corrected.status,'completed');
  assert.equal(corrected.attempts[0].failedToolCalls,1);
  assert.deepEqual(corrected.attempts[0].tools,['read_file']);
  round=0;
  answerEarly=true;
  const unsupported=await delegate(args);
  assert.equal(unsupported.status,'unavailable');
  assert.equal(unsupported.attempts[0].reason,'tool_calls_failed');
  assert.equal(unsupported.attempts[0].failedToolCalls,1);
  const jobs=createJobs(delegate);
  round=0;
  const immediate=await jobs.delegate({...args,compact:true});
  assert.equal(immediate.attemptReason,'tool_calls_failed');
  round=0;
  const handle=jobs.spawn(args);
  const [background]=await jobs.wait_many({delegationIds:[handle.delegationId],compact:true});
  assert.equal(background.attemptReason,immediate.attemptReason);
  assert.equal(background.reason,immediate.reason);
});
test('compact source receipts quote cited local code with original line numbers',async t=>{
  const file='delay[1].js';
  await writeFile(path.join(root,file),'// milliseconds\r\nreturn timeout * 1000;\r\n');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:'The helper divides by 1000 (delay[1].js:2). See also line 2 and line 98.'}
      : {role:'assistant',tool_calls:[{id:'r',type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await createJobs(delegate).delegate({task:'Check the unit conversion',files:[file],onlyRoute:'groq',compact:true});
  assert.equal(result.status,'completed');
  assert.deepEqual(result.sourceLines,[{file,line:2,text:'return timeout * 1000;'}]);
});
test('named citations resolve to the supplied log even when line numbers coincide',async t=>{
  const files=['build[1].log','compile.log'];
  await Promise.all(files.map((file,i)=>writeFile(path.join(root,file),'start\nrecord '+i)));
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:'See line 1, **other/compile.log:1**, **compile.log:2**, `build[1].log:2:1` and (build[1].log:2).'}
      : {role:'assistant',tool_calls:[{id:'find',type:'function',function:{name:'search_text',arguments:'{"text":"record"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Compare logs',files,onlyRoute:'groq'});
  assert.deepEqual(result.sourceLines,[{file:'compile.log',line:2,text:'record 1'},{file:'build[1].log',line:2,text:'record 0'}]);
});
test('a spaced filename takes precedence over its shorter filename suffix',async t=>{
  const files=['build.log','nightly build.log'];
  for (const file of files) await writeFile(path.join(root,file),file+' first\n'+file+' second');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:'See nightly build.log:1-2 and build.log:2.'}
      : {role:'assistant',tool_calls:[{id:'find',type:'function',function:{name:'search_text',arguments:'{"text":"second"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Compare logs',files,onlyRoute:'groq'});
  assert.deepEqual(result.sourceLines,[
    {file:files[1],line:1,text:'nightly build.log first'},
    {file:files[1],line:2,text:'nightly build.log second'},
    {file:files[0],line:2,text:'build.log second'}
  ]);
});

test('single terminal receipts quote numbered source citations in answer order',async t=>{
  const capture='exit=1\nFAILURES\ntest_zero_prefix\n[XPASS(strict)]\nsummary\nFAILED\n1 failed';
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:'Test 【1†L3-L4】. Strict 【1†L1】. Overlap 【1†L4-L5】. Later range 【1†L1-L8】. Ignore 【2†L2】, 【1†L7-L6】 and 【1†L99】. Also 【1:6-7】, ignore reversed 【1:7-2】, repeated 【1:3】, unknown 【2:7】 and 【7†L7】.'}
      : {role:'assistant',tool_calls:[{id:'find',type:'function',function:{name:'search_text',arguments:'{"text":"XPASS"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Explain CI',terminalOutput:capture,onlyRoute:'groq'});
  assert.equal(result.unknownNumberedSourceCitations,3);
  assert.deepEqual(result.sourceLines,[3,4,1,5,6,7].map(line=>({file:'<terminal>',line,text:capture.split('\n')[line-1],...(line===1?{partialRange:{citedEndLine:8,suppliedEndLine:7}}:{})})));
});

test('recorded terminal answers resolve escaped source names and numbered ranges to original lines',async t=>{
  let fixture;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:fixture.answer} :
      {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  for(const [filename,numbers] of [
    ['zone-offset-identification.json',[3]],
    ['repeated-local-timestamps.json',[2,3,4]],
    ['batch-overlap-feasibility.json',[1,2,3,4,5]],
  ]) {
    fixture=JSON.parse(await readFile(new URL('./bench/receipts/'+filename,import.meta.url),'utf8'));
    const terminalOutput=fixture.terminalOutput ?? fixture.input;
    const result=await delegate({task:fixture.task,terminalOutput,onlyRoute:'groq'});
    assert.equal(result.answer,fixture.answer);
    const lines=terminalOutput.split('\n');
    assert.deepEqual(result.sourceLines,numbers.map(line=>{
      const text=lines[line-1];
      return {file:'<terminal>',line,text:text.slice(0,300),...(text.length>300?{truncated:true}:{})};
    }),filename);
  }
  const roster=JSON.parse(await readFile(new URL('./bench/receipts/dated-boarding-roster.json',import.meta.url),'utf8'));
  for(const [run,numbers,unknown] of [[roster,[1],6],[roster.withCitationExample,[3,1,4,2,5],0]]) {
    fixture=run;
    const result=await delegate({task:run.task,terminalOutput:roster.terminalOutput,onlyRoute:'groq'});
    assert.equal(result.answer,run.answer);
    assert.equal(result.unknownNumberedSourceCitations ?? 0,unknown);
    assert.deepEqual(result.sourceLines,numbers.map(line=>({
      file:'<terminal>',line,text:roster.terminalOutput.split('\n')[line-1]
    })));
  }
  fixture={answer:'I opened terminal 3 and switched to terminal 4.'};
  const prose=await delegate({task:'Describe the session',terminalOutput:'one\ntwo\nthree\nfour',onlyRoute:'groq'});
  assert.equal(prose.answer,fixture.answer);
  assert.equal(prose.sourceLines,undefined);
});

test('release comparison keeps unknown numbered sources separate from corrected terminal citations',async t=>{
  const terminalOutput='Same code in A, B and C\nImport setting\nReturn setting\nA loaded 15\nB loaded 70\nC ships 95, selection unknown';
  let answer='All unknown【7†L7】. Same code【1†L1】, import【2†L2】, return【3†L3】.';
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:answer} :
      {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const run=()=>delegate({task:'Which settings were loaded?',terminalOutput,onlyRoute:'groq'});
  const first=await run();
  assert.equal(first.unknownNumberedSourceCitations,3);
  assert.deepEqual(first.sourceLines.map(row=>row.line),[1]);
  assert.equal(first.outOfRangeCitations,undefined);
  // A model may repeat the terminal row number in the source-ID slot.
  answer='Denominator 【4†L4】; absent 【5†L5】; legacy 【1†L1】.';
  const repeated=await run();
  assert.equal(repeated.unknownNumberedSourceCitations,2);
  assert.deepEqual(repeated.sourceLines,[{file:'<terminal>',line:1,text:terminalOutput.split('\n')[0]}]);
  // Groq included a second numeric identifier before the line marker.
  answer='A-B【1:1†L1】【2:1†L2】【3:1†L3】. B-C【1:1†L1】【3:1†L3】【4:1†L4】.';
  const qualified=await run();
  assert.equal(qualified.unknownNumberedSourceCitations,4);
  assert.equal(qualified.sourceLines,undefined);
  answer='Policy (terminal:1); A (terminal:2) and B (terminal:3). B (terminal:3) and C (terminal:4).';
  const explicit=await run();
  assert.deepEqual(explicit.sourceLines.map(row=>row.text),terminalOutput.split('\n').slice(0,4));
  answer=String.raw`A 15【\u003cterminal\u003e:4】 B 70【\u003cterminal\u003e:5】 C unknown【\u003cterminal\u003e:6】`;
  const corrected=await run();
  assert.equal(corrected.unknownNumberedSourceCitations,undefined);
  assert.deepEqual(corrected.sourceLines.map(row=>row.text),terminalOutput.split('\n').slice(3));
});

test('angle-bracket terminal citations preserve the date-line answer ranges',async t=>{
  const rows=['IANA tz 2025b australasia','Zone Pacific/Pago_Pago 12:37:12 - LMT 1892 Jul 5',
    '-11:22:48 - LMT 1911','-11:00 - SST','Zone Pacific/Apia 12:33:04 - LMT 1892 Jul 5',
    '-11:26:56 - LMT 1911','-11:30 - %z 1950','-11:00 WS %z 2011 Dec 29 24:00','13:00 WS %z'];
  const answer='Skipped date <terminal>:8. Zone context <terminal>:5‑9  <terminal>:2‑4';
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:answer} :
      {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Check the transition',terminalOutput:rows.join('\n'),onlyRoute:'groq'});
  assert.deepEqual(result.sourceLines.slice(0,5),[8,5,6,7,9].map(line=>({file:'<terminal>',line,text:rows[line-1]})));
});

test('receipts flag additional matched citation rows excluded by the excerpt budget',async t=>{
  const fixture=JSON.parse(await readFile(new URL('./bench/receipts/reordered-python-lines.json',import.meta.url),'utf8')).runs[1];
  let answer=fixture.answer;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:answer} :
      {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const task={task:'Review the two reordered statements',terminalOutput:fixture.evidence,onlyRoute:'groq'};
  const truncated=await delegate(task);
  assert.deepEqual(truncated.sourceLines.map(row=>row.line),[3,4,5,8,13,18]);
  assert.equal(truncated.sourceLinesTruncated,true);
  answer='<terminal>:3-6 <terminal>:8-9 <terminal>:3 <terminal>:99';
  const full=await delegate(task);
  assert.deepEqual(full.sourceLines.map(row=>row.line),[3,4,5,6,8,9]);
  assert.equal(full.sourceLinesTruncated,undefined);
  assert.equal(full.sourceRowsOmitted,undefined);
  assert.equal(full.firstOmittedSourceRow,undefined);
  answer='<terminal>:7-9 <terminal>:16-18 <terminal>:28-30 <terminal>:28-30 <terminal>:99';
  const rows=Array.from({length:30},(_,i)=>'record '+(i+1));
  const replay=await delegate({...task,terminalOutput:rows.join('\n')});
  assert.deepEqual(replay.sourceLines.map(row=>row.line),[7,8,9,16,17,28]);
  assert.equal(replay.sourceLinesTruncated,true);
  assert.equal(replay.sourceRowsOmitted,3);
  assert.deepEqual(replay.firstOmittedSourceRow,{file:'<terminal>',line:18});
  answer='terminal:10 terminal:9 terminal:8 terminal:7 terminal:6 terminal:5 terminal:4 terminal:3';
  const descending=await delegate({...task,terminalOutput:rows.join('\n')});
  assert.equal(descending.sourceRowsOmitted,2);
  assert.deepEqual(descending.firstOmittedSourceRow,{file:'<terminal>',line:4});
});

test('a collected follow-up quotes Unicode-escaped terminal citations in answer order',async t=>{
  let answer = 'Read <terminal>:2';
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model} = JSON.parse(opts.body);
    const message = messages.at(-1).role === 'tool' ? {role:'assistant',content:answer} :
      {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const rows = ['Static archive','116361 checked','515 pages','0 links to repeated targets','1 unmatched link'];
  const jobs = createJobs(delegate);
  const first = await jobs.delegate({task:'Triage the audit',terminalOutput:rows.join('\n'),onlyRoute:'groq'});
  answer = String.raw`0 of 116361 checked, 1 unmatched【\u003cterminal\u003e:4】,【\u003cterminal\u003e:2】,【\u003cterminal\u003e:5】`;
  const handle = jobs.follow_up({delegationId:first.delegationId,afterTurn:1,task:'Cite the three counts'});
  for (const compact of [false,true]) {
    const [result] = await jobs.wait_many({delegationIds:[handle.delegationId],compact});
    assert.equal(result.turn,2);
    assert.deepEqual(result.sourceLines,[4,2,5].map(line=>({file:'<terminal>',line,text:rows[line-1]})));
  }
  answer = String.raw`Model A rows 2-3; Model B rows 4-5【\u003cterminal\u003e:2-3】【\u003cterminal\u003e:4-5】`;
  const counts = ['batch model TN FP FN TP','1 A 900 0 100 0','2 A 0 100 0 900','1 B 700 200 0 100','2 B 100 0 200 700'];
  const ranges = await jobs.delegate({task:'Cite the model count rows',terminalOutput:counts.join('\n'),onlyRoute:'groq'});
  assert.deepEqual(ranges.sourceLines,[2,3,4,5].map(line=>({file:'<terminal>',line,text:counts[line-1]})));
});

test('parenthesized terminal shorthand quotes only the sole capture',async t=>{
  let answer='Selected destination (terminal:3), other candidates (terminal:2). Outside (terminal:4).';
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:answer} :
      {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const args={task:'Review the rename',terminalOutput:'removed\ncandidates\nselected',onlyRoute:'groq'};
  const result=await delegate(args);
  assert.deepEqual(result.sourceLines,[{file:'<terminal>',line:3,text:'selected'},{file:'<terminal>',line:2,text:'candidates'}]);
  answer='Total=6\u202fterminal:2\u202fterminal:3  \nChanged=1\u202fterminal:1';
  assert.deepEqual((await delegate(args)).sourceLines.map(row=>row.line),[2,3,1]);
  answer=String.raw`The provider-level limit is 30 RPM per organization【\<terminal\>:3】.`;
  const quotaRows=['alpha model limit unknown','beta model limit unknown','30 RPM per organization'];
  const quota=await delegate({...args,terminalOutput:quotaRows.join('\n')});
  assert.deepEqual(quota.sourceLines,[{file:'<terminal>',line:3,text:quotaRows[2]}]);
  answer=String.raw`Ignore 【\<terminal>:2】 and 【<terminal\>:1】.`;
  assert.equal((await delegate(args)).sourceLines,undefined);
  const prompts=JSON.parse(await readFile(new URL('./bench/receipts/doctest-repeated-prompt.json',import.meta.url),'utf8'));
  for (const [trial, lines] of [[prompts,[3,4,6,7]],[prompts.templateRun,[4,7]]]) {
    answer=trial.answer;
    const routed=await delegate({task:trial.task,terminalOutput:trial.terminalOutput,onlyRoute:'groq'});
    assert.equal(routed.status,'completed');
    assert.deepEqual(routed.sourceLines,lines.map(line=>({
      file:'<terminal>',line,text:trial.terminalOutput.split('\n')[line-1]
    })));
  }
  const passageTrial=JSON.parse(await readFile(new URL('./bench/receipts/shared-passage-attribution.json',import.meta.url),'utf8'));
  const passageArgs={...args,terminalOutput:passageTrial.terminalOutput};
  answer=passageTrial.runs[0].answer;
  assert.equal((await delegate(passageArgs)).sourceLines,undefined);
  answer=passageTrial.runs[1].answer;
  const passages=await delegate(passageArgs);
  const passageTable=passageTrial.terminalOutput.split('\n');
  assert.deepEqual(passages.sourceLines,[2,3,4,5].map(line=>({file:'<terminal>',line,text:passageTable[line-1]})));
  const glossary=JSON.parse(await readFile(new URL('./bench/receipts/qasper-dan-glossary.json',import.meta.url),'utf8'));
  const glossaryRows=glossary.entries.map(entry=>entry.passageId+' '+entry.expansion);
  const glossaryArgs={...args,terminalOutput:glossaryRows.join('\n')};
  answer=glossary.runs[0].answer;
  assert.deepEqual((await delegate(glossaryArgs)).sourceLines,glossaryRows.map((text,i)=>({file:'<terminal>',line:i+1,text})));
  answer=glossary.runs[1].answer;
  assert.equal((await delegate(glossaryArgs)).sourceLines,undefined);
  answer='See terminal:2【2†L1】.';
  const adjacent=await delegate(glossaryArgs);
  assert.deepEqual(adjacent.sourceLines,[{file:'<terminal>',line:2,text:glossaryRows[1]}]);
  assert.equal(adjacent.unknownNumberedSourceCitations,1);
  const longCapture='first\n'+'a'.repeat(350)+'checkpoint';
  answer='See **terminal:2:351**.';
  const column=await delegate({...args,terminalOutput:longCapture});
  assert.deepEqual(column.sourceLines,[{file:'<terminal>',line:2,column:351,text:'checkpoint',truncated:true}]);
  answer='terminal:2:800';
  const pastColumn=await delegate({...args,terminalOutput:longCapture});
  assert.equal(pastColumn.outOfRangeColumnCitations,1);
  assert.equal(pastColumn.sourceLines,undefined);
  answer='Ignore /tmp/terminal:2:351 and terminal:2:351-extra and terminal:2:351:7.';
  assert.equal((await delegate({...args,terminalOutput:longCapture})).sourceLines,undefined);
  answer='Check (terminal:3,1), then (terminal:2,3).';
  assert.deepEqual((await delegate(args)).sourceLines?.map(entry=>entry.line),[3,1,2]);
  answer='Wheel delta (terminal:2, 3) and remainder [terminal:3,\t1].';
  assert.deepEqual((await delegate(args)).sourceLines.map(row=>row.line),[2,3,1]);
  answer='Other quantities (terminal:1, 2,345) and link [terminal:1, 3](report.csv).';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='Linked [terminal:2](report.csv) and [terminal:1][other]. Actual evidence: terminal:3, see below.';
  assert.deepEqual((await delegate(args)).sourceLines.map(row=>row.line),[3]);
  answer='Maximum +9 [terminal:2,4,6]. Minimum -2 [terminal:2,5].';
  const suppliers=['supplier','A','B','C','D','E'];
  const bounds=await delegate({...args,terminalOutput:suppliers.join('\n')});
  assert.deepEqual(bounds.sourceLines,[2,4,6,5].map(line=>({file:'<terminal>',line,text:suppliers[line-1]})));
  answer='Ignore [terminal:1,234], [terminal:1,2,345], [terminal:1,2)(sic), [terminal:1,2](report.md) and [terminal:1,2][report].';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='Ignore (terminal:1,234), (terminal:2,3,456), (terminal:1,000) and (terminal:2,3-extra).';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='| Group | Evidence |\n|--|--|\n| Reed | terminal:2 |\n| Vale | terminal:3 |';
  assert.deepEqual((await delegate(args)).sourceLines?.map(entry=>entry.line),[2,3]);
  answer='|Group|Evidence|\n|--|--|\n|Reed|terminal:2|\n|Vale|terminal:3|';
  assert.deepEqual((await delegate(args)).sourceLines?.map(entry=>entry.line),[2,3]);
  answer='|Reed|terminal:1,000|\n|Vale|terminal:3-extra|';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='Ledger (terminal\u202f1), exit (terminal\u202f3).';
  assert.deepEqual((await delegate(args)).sourceLines?.map(entry=>entry.line),[1,3]);
  answer='See (terminal: lines 2\u20113). Ignore (terminal: lines 3-1), (terminal 1,000) and (terminal 1.txt).';
  assert.deepEqual((await delegate(args)).sourceLines?.map(entry=>entry.line),[2,3]);
  const sensor=JSON.parse(await readFile(new URL('./bench/receipts/har-participant-means.json',import.meta.url),'utf8'));
  answer=sensor.answer;
  const replay=await delegate({...args,terminalOutput:sensor.terminalOutput});
  assert.deepEqual(replay.sourceLines,[{file:'<terminal>',line:2,text:'2 302 -39.357642582',citedEndLine:10}]);
  answer='Ignore (table rows 2-3), (terminal rows 3-2) and (terminal rows 1,000).';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='Boundary cited as terminal:2 and terminal:3. Ignore /tmp/terminal:1, terminal:1.5 and terminal:1-extra. Also ignore terminal:1,000 rows.';
  assert.deepEqual((await delegate(args)).sourceLines?.map(entry=>entry.line),[2,3]);
  answer='(**Terminal:3**;terminal:2,terminal:1) and "terminal:2".';
  assert.deepEqual((await delegate(args)).sourceLines.map(entry=>entry.line),[3,2,1]);
  answer='"Terminal:2" then "terminal:1".';
  assert.deepEqual((await delegate(args)).sourceLines.map(entry=>entry.line),[2,1]);
  answer='Ignore /tmp/Terminal:1, **terminal:2-extra**, terminal:1,000 and **terminal:3**suffix.';
  assert.equal((await delegate(args)).sourceLines,undefined);
  for(const dash of ['-', '\u2010', '\u2011', '\u2013']) {
    for(const citation of [`【1†L2${dash}L3】`, `【1:2${dash}3】`, `**Terminal:2${dash}3**`, `【terminal:2${dash}3】`]) {
      answer=citation;
      assert.deepEqual((await delegate(args)).sourceLines?.map(entry=>entry.line),[2,3],citation);
    }
    answer=`Counts (lines 1${dash}2). Removed targets (terminal:3). Ignore (lines 3-1) and (app.js lines 4-5).`;
    assert.deepEqual((await delegate(args)).sourceLines.map(entry=>entry.line),[1,2,3]);
  }
  answer='terminal:3-2 terminal:1- terminal:1-3.txt /tmp/terminal:1-3';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='terminal:2-4 and terminal:8-10';
  const ranged=await delegate(args);
  assert.deepEqual(ranged.sourceLines.map(row=>row.line),[2,3]);
  assert.equal(ranged.sourceLines[0].partialRange.citedEndLine,4);
  assert.deepEqual(ranged.outOfRangeCitations,[{file:'<terminal>',line:8,endLine:10,suppliedStartLine:1,suppliedEndLine:3}]);
  answer='- Row\u202f2: `candidates` – matching row.\n- Row 3: `selected`\n- Row 1: `different`\n- Row 9: `selected`';
  assert.deepEqual((await delegate(args)).sourceLines,[
    {file:'<terminal>',line:2,text:'candidates'}, {file:'<terminal>',line:3,text:'selected'},
  ]);
  await writeFile(path.join(root,'second-row-source.log'),'removed\ncandidates\nselected');
  assert.equal((await delegate({...args,files:['second-row-source.log']})).sourceLines,undefined);
  const excerptTrial=JSON.parse(await readFile(new URL('./bench/receipts/stderr-omitted-code.json',import.meta.url),'utf8'));
  answer=excerptTrial.runs[0].answer;
  const quoted=await delegate({...args,terminalOutput:excerptTrial.excerpt});
  assert.deepEqual(quoted.sourceLines,[3,4,5,6].map(line=>({file:'<terminal>',line,text:excerptTrial.excerpt.split('\n')[line-1]})));
  const timingTrial=JSON.parse(await readFile(new URL('./bench/receipts/junit-half-time-ties.json',import.meta.url),'utf8'));
  answer=timingTrial.answer;
  const timingReplay=await delegate({...args,terminalOutput:timingTrial.terminalOutput});
  const timingLines=timingTrial.terminalOutput.split('\n');
  assert.deepEqual(timingReplay.sourceLines.sort((a,b)=>a.line-b.line),
    [2,3,4,5,6].map(line=>({file:'<terminal>',line,text:timingLines[line-1]})));
  answer='【read_file line 3-2】【read_file line 2-】【read_file line 2x】';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='【read_file line=3-2】【read_file line=2-】【read_file line=0】';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='Two exceptions (lines\u202f3, 1, 3). Ignore (lines 1,000), (lines 1, 0) and (lines 1, 2x).';
  assert.deepEqual((await delegate(args)).sourceLines,[
    {file:'<terminal>',line:3,text:'selected'}, {file:'<terminal>',line:1,text:'removed'},
  ]);
  assert.equal((await delegate({...args,files:['second-row-source.log']})).sourceLines,undefined);
  answer='Ignore (lines 1,234), (lines 2, 0), (lines 1, 2x) and (other.log lines 1, 2).';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='Check XML (term:3), JUnit XML (term:2-3). Ignore /tmp/term:1 and (term:1.5).';
  assert.deepEqual((await delegate(args)).sourceLines,[
    {file:'<terminal>',line:3,text:'selected'}, {file:'<terminal>',line:2,text:'candidates'},
  ]);
  assert.equal((await delegate({...args,files:['second-row-source.log']})).sourceLines,undefined);
  const recurrence=JSON.parse(await readFile(new URL('./bench/receipts/same-node-recurrence.json',import.meta.url),'utf8'));
  answer=recurrence.answer;
  const repeated=await delegate({...args,task:recurrence.task,terminalOutput:recurrence.input.join('\n')});
  assert.deepEqual(repeated.sourceLines,[2,6].map(line=>({file:'<terminal>',line,text:recurrence.input[line-1]})));
  const replacement=JSON.parse(await readFile(new URL('./bench/receipts/replacement-model-review.json',import.meta.url),'utf8'));
  const reviewArgs={...args,terminalOutput:replacement.input.join('\n')};
  answer=replacement.turns[1].answer;
  assert.deepEqual((await delegate(reviewArgs)).sourceLines,[{file:'<terminal>',line:3,text:replacement.input[2]}]);
  assert.equal((await delegate({...reviewArgs,files:['second-row-source.log']})).sourceLines,undefined);
  answer='【terminal:2-1】 【terminal:1.5】 【other:1】 【terminal:1]';
  assert.equal((await delegate(reviewArgs)).sourceLines,undefined);
  const collision=JSON.parse(await readFile(new URL('./bench/receipts/pip-import-collision-review.json',import.meta.url),'utf8'));
  answer=collision.answer;
  const collisionArgs={...args,terminalOutput:collision.input.join('\n')};
  assert.deepEqual((await delegate(collisionArgs)).sourceLines,[1,4,2,3].map(line=>({file:'<terminal>',line,text:collision.input[line-1]})));
  assert.equal((await delegate({...collisionArgs,files:['second-row-source.log']})).sourceLines,undefined);
  answer='* **Row 1** discusses `selected` from another row.\nSee **Row 2** and `candidates`.';
  assert.equal((await delegate(args)).sourceLines,undefined);
  const trial=JSON.parse(await readFile(new URL('./bench/receipts/tzdata-alias-review.json',import.meta.url),'utf8'));
  const aliasArgs={...args,terminalOutput:trial.input.join('\n')};
  answer=trial.followUps[0].answer;
  assert.deepEqual((await delegate(aliasArgs)).sourceLines.map(row=>row.line),[1,2,4,3]);
  assert.deepEqual((await delegate({...aliasArgs,files:['second-row-source.log']})).sourceLines.map(row=>row.line),[1]);
  answer='Before (:3). Confirmed (<terminal>:2). Ignore a slice a(:3), (:1.5) and (:0). Next (:1).';
  assert.deepEqual((await delegate(args)).sourceLines.map(row=>row.line),[2,1]);
  answer='No source established (:2).';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='* **Terminal Row 2 (P2):**\nSource row 1 in the app.\n* **Terminal Row 3 (P3):**\nAn ordinary mention of terminal row 1.';
  assert.deepEqual((await delegate(args)).sourceLines,[
    {file:'<terminal>',line:2,text:'candidates'}, {file:'<terminal>',line:3,text:'selected'},
  ]);
  assert.equal((await delegate({...args,files:['second-row-source.log']})).sourceLines,undefined);
  answer='Ignore (lines 3-1) and (app.js lines 1-2).';
  assert.equal((await delegate(args)).sourceLines,undefined);
  answer='Valid (terminal:2). Unavailable (lines 11-12). Repeated (lines 11-12).';
  const compact=await createJobs(delegate).delegate({...args,compact:true});
  assert.deepEqual(compact.sourceLines,[{file:'<terminal>',line:2,text:'candidates'}]);
  assert.deepEqual(compact.outOfRangeCitations,[{file:'<terminal>',line:11,endLine:12,suppliedStartLine:1,suppliedEndLine:3}]);
  answer='**Terminal Row 9 (P1):**\n(terminal:7) (terminal:30) (terminal:7) (terminal:2)';
  const singles=await createJobs(delegate).delegate({...args,compact:true});
  assert.deepEqual(singles.outOfRangeCitations.map(c=>[c.line,c.endLine]).sort((a,b)=>a[0]-b[0]),[[7,7],[9,9],[30,30]]);
  assert.equal(singles.outOfRangeCitationsTruncated,undefined);
  answer=Array.from({length:6},(_,i)=>'(terminal:'+(10+i)+')').join(' ')+' (terminal:10)';
  assert.equal((await delegate(args)).outOfRangeCitationsTruncated,undefined);
  answer+=' (terminal:20) (terminal:3)';
  const overflow=await createJobs(delegate).delegate({...args,compact:true});
  assert.equal(overflow.outOfRangeCitations.length,6);
  assert.equal(overflow.outOfRangeCitationsTruncated,true);
  assert.deepEqual(overflow.sourceLines,[{file:'<terminal>',line:3,text:'selected'}]);

  answer='Partial (lines 2-8).';
  assert.deepEqual((await delegate(args)).sourceLines,[{file:'<terminal>',line:2,text:'candidates',
    partialRange:{citedEndLine:8,suppliedEndLine:3}}]);
  await writeFile(path.join(root,'also-present.log'),'additional evidence');
  assert.equal((await delegate({...args,files:['also-present.log']})).sourceLines,undefined);
  answer='【read_file line=1-2】';
  assert.equal((await delegate({...args,files:['also-present.log']})).sourceLines,undefined);
});

test('local citation ranges include short spans once and bound broad spans',async t=>{
  const file='range.log';
  await writeFile(path.join(root,file),Array.from({length:12},(_,i)=>'record '+(i+1)).join('\n'));
  let answer='See range.log:2-3, range.log:3–4, range.log:6-9999999999 and range.log:8:3.';
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:answer}
      : {role:'assistant',tool_calls:[{id:'find',type:'function',function:{name:'search_text',arguments:'{"text":"record"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await createJobs(delegate).delegate({task:'Find cited records',files:[file],onlyRoute:'groq',compact:true});
  assert.deepEqual(result.sourceLines,[2,3,4,6,8].map(line=>({file,line,text:'record '+line,...(line===6?{partialRange:{citedEndLine:9999999999,suppliedEndLine:12}}:{})})));
  const args={task:'Check the full cited range',files:[file],onlyRoute:'groq'};
  answer='See range.log:6-12.';
  const broad=await createJobs(delegate).delegate({...args,compact:true});
  assert.deepEqual(broad.sourceLines,[{file,line:6,text:'record 6',citedEndLine:12}]);
  answer='See range.log:7-12.';
  const short=await delegate(args);
  assert.deepEqual(short.sourceLines,[7,8,9,10,11,12].map(line=>({file,line,text:'record '+line})));
});
test('a live Groq terminal column citation exposes the value in a one-line JSON report',async t=>{
  const capture=JSON.stringify({padding:'x'.repeat(900),buildStatus:'deferred'});
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:'The `buildStatus` value is **deferred**【<terminal>:1:916】.'}
      : {role:'assistant',tool_calls:[{id:'find',type:'function',function:{name:'search_text',arguments:'{"text":"buildStatus"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await createJobs(delegate).delegate({task:'Check buildStatus',terminalOutput:capture,onlyRoute:'groq',compact:true});
  assert.deepEqual(result.sourceLines,[{file:'<terminal>',line:1,column:916,text:'buildStatus":"deferred"}',truncated:true}]);
});
test('column citations preserve distinct long-line evidence windows',async t=>{
  const record='x'.repeat(400)+'🔧status=ok'+'y'.repeat(350)+'status=warn';
  const file='inline.log';
  await writeFile(path.join(root,file),record);
  const lastColumn=record.indexOf('status=warn')+1;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:`See inline.log:1:0, inline.log:1:402, inline.log:1:401, inline.log:1:${record.length+1} and inline.log:1:${lastColumn}.`}
      : {role:'assistant',tool_calls:[{id:'find',type:'function',function:{name:'search_text',arguments:'{"text":"status"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Find statuses',files:[file],onlyRoute:'groq'});
  assert.equal(result.outOfRangeColumnCitations,2);
  assert.deepEqual(result.sourceLines,[
    {file,line:1,column:401,text:record.slice(400,700),truncated:true},
    {file,line:1,column:lastColumn,text:'status=warn',truncated:true}
  ]);
});
test('citation previews end at a complete grapheme and leave the original line readable',async t=>{
  const file='unicode.log';
  const emoji='\u{1f469}\u200d\u{1f527}';
  const records=['a'.repeat(299)+emoji, 'b'.repeat(298)+emoji,
    'c'.repeat(299)+'e\u0301', 'd'.repeat(295)+emoji+'x', emoji+'\u0301'.repeat(300)];
  await writeFile(path.join(root,file),records.join('\n'));
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    let message;
    if(messages.at(-1).role==='tool') {
      assert.ok(messages.at(-1).content.includes(records[0]));
      message={role:'assistant',content:'See unicode.log:1-5.'};
    } else {
      message={role:'assistant',tool_calls:[{id:'read',type:'function',function:{
        name:'read_file',arguments:JSON.stringify({file,line:1,column:1})}}]};
    }
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Review the five labels',files:[file],onlyRoute:'groq'});
  const expected=['a'.repeat(299),'b'.repeat(298),'c'.repeat(299),'d'.repeat(295)+emoji,''];
  assert.deepEqual(result.sourceLines,expected.map((text,i)=>({file,line:i+1,text,truncated:true})));
});
test('multi-log receipts keep twelve short citations, omit a thirteenth and stay bounded for large records',async t=>{
  const files=['west-12.log','east-12.log'];
  await writeFile(path.join(root,files[0]),Array.from({length:8},(_,i)=>`west ${i+1} ok`).join('\n'));
  await writeFile(path.join(root,files[1]),Array.from({length:8},(_,i)=>`east ${i+1} ok`).join('\n'));
  let answer;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:answer}
      : {role:'assistant',tool_calls:[{id:'find',type:'function',function:{name:'search_text',arguments:'{"text":"ok"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  // Thirteen distinct citations in answer order: west 1-7, then east 1-6.
  const cited=[...[1,2,3,4,5,6,7].map(line=>[files[0],line]),...[1,2,3,4,5,6].map(line=>[files[1],line])];
  answer='Findings: '+cited.map(([file,line])=>`(${file}:${line})`).join(', ')+'.';
  const short=await delegate({task:'Compare both logs',files,onlyRoute:'groq'});
  assert.equal(short.status,'completed');
  assert.deepEqual(short.sourceLines,cited.slice(0,12).map(([file,line])=>({file,line,text:`${file.split('-')[0]} ${line} ok`})));

  // Long records: the first six keep their existing 300-character excerpts, and extra entries may use only the
  // space the first six leave in an 1800-character allowance. Six such excerpts already exceed it.
  const long=prefix=>Array.from({length:8},(_,i)=>`${prefix} ${i+1} `+'x'.repeat(400)).join('\n');
  await writeFile(path.join(root,files[0]),long('west'));
  await writeFile(path.join(root,files[1]),long('east'));
  const large=await delegate({task:'Compare both logs',files,onlyRoute:'groq'});
  assert.equal(large.status,'completed');
  const first=large.sourceLines.slice(0,6), extra=large.sourceLines.slice(6);
  assert.equal(first.length,6);
  assert.ok(first.every(entry=>entry.text.length===300 && entry.truncated===true));
  assert.deepEqual(first.map(({file,line})=>[file,line]),cited.slice(0,6));
  assert.ok(JSON.stringify(first).length>1800,'the fixture fills the allowance with the first six');
  assert.deepEqual(extra,[],'no extra citations beyond the allowance');
});
test('numbered reads report the first omitted position and permit the next tool call',async t=>{
  const file='paged.txt';
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model,tools}=JSON.parse(opts.body);
    const results=messages.filter(m=>m.role==='tool');
    const args={file};
    if(results.length===1) {
      const page=results[0].content;
      assert.ok(page.length<=10000);
      const [,line,column]=page.match(/\[Continue read_file at line (\d+)(?:, column (\d+))?\]$/);
      args.line=Number(line);
      if(column) args.column=Number(column);
      assert.ok(tools.some(t=>t.function.name==='read_file'));
    }
    const message=results.length===2?{role:'assistant',content:results.at(-1).content}:
      {role:'assistant',tool_calls:[{id:'read'+results.length,type:'function',function:{name:'read_file',arguments:JSON.stringify(args)}}]};
    return Response.json({model,choices:[{message}]});
  });
  const args={task:'Read the rest',files:[file],onlyRoute:'groq'};
  await writeFile(path.join(root,file),'one\n'.repeat(80)+'end');
  assert.equal((await delegate(args)).answer,'81: end');
  await writeFile(path.join(root,file),'x'.repeat(9897)+'remainder'+'!'.repeat(110));
  const tail=JSON.parse((await delegate(args)).answer);
  assert.equal(tail.column,9898);
  assert.equal(tail.text,'remainder'+'!'.repeat(110));
});
test('long-line continuations keep surrogate pairs intact across both page sizes',async t=>{
  const file='unicode-pages.txt';
  const source='a'.repeat(9896)+'🔧'+'b'.repeat(1021)+'🌍end';
  await writeFile(path.join(root,file),source);
  const pages=[];
  let column;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const last=messages.at(-1);
    if(last.role==='tool') {
      if(column===undefined) {
        const [,text,next]=last.content.match(/^1: (.*)\n\[Continue read_file at line 1, column (\d+)\]$/);
        pages.push(text);
        column=Number(next);
      } else {
        const page=JSON.parse(last.content);
        assert.equal(page.column,column);
        pages.push(page.text);
        column=page.nextColumn;
      }
    }
    const message=column===null ? {role:'assistant',content:'done'} :
      {role:'assistant',tool_calls:[{id:'p'+pages.length,type:'function',function:{
        name:'read_file',arguments:JSON.stringify({file,line:1,column})}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Read all pages',files:[file],onlyRoute:'groq'});
  assert.equal(result.answer,'done');
  assert.equal(pages.join(''),source);
  assert.deepEqual(pages,['a'.repeat(9896),'🔧'+'b'.repeat(1021),'🌍end']);
});

test('an explicit column inside an emoji returns the complete character and actual starting column',async t=>{
  const file='unicode-column.txt';
  const source='a🔧'+'x'.repeat(1022)+'end';
  await writeFile(path.join(root,file),source);
  const pages=[];
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const last=messages.at(-1);
    if(last.role==='tool') pages.push(JSON.parse(last.content));
    const column=pages.length ? pages.at(-1).nextColumn : 3;
    const message=column===null ? {role:'assistant',content:'done'} :
      {role:'assistant',tool_calls:[{id:'p'+pages.length,type:'function',function:{
        name:'read_file',arguments:JSON.stringify({file,line:1,column})}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Read the requested window.',files:[file],onlyRoute:'groq'});
  assert.equal(result.answer,'done');
  assert.deepEqual(pages,[
    {line:1,column:2,text:'🔧'+'x'.repeat(1022),nextColumn:1026},
    {line:1,column:1026,text:'end',nextColumn:null},
  ]);
});

test('a search position leads to consecutive reads deep inside a long line',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'column-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('./worker.mjs?fixture=columns');
  const file='generated.txt';
  await writeFile(path.join(root,file),'prefix\r\n'+'x'.repeat(14999)+'\u{1F527}e\u0301MARK'+'y'.repeat(1020)+'value=73');
  const pages=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const results=messages.filter(m=>m.role==='tool');
    let name='search_text',args={text:'MARK'};
    if(results.length) {
      const [,line,column]=results[0].content.match(/generated\.txt:(\d+):(\d+)/);
      name='read_file';
      const page=results.length>1?JSON.parse(results.at(-1).content):null;
      if(page) pages.push(page);
      args={file,line:Number(line),column:page?page.nextColumn:Number(column)};
    }
    const message=args.column===null ? {role:'assistant',content:pages.at(-1).text}
      : {role:'assistant',tool_calls:[{id:'step'+results.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await worker.delegate({task:'Find the value after MARK.',files:[file],nativeFallback:false});
  assert.equal(result.answer,'value=73');
  assert.equal(pages[0].column,15004);
  assert.ok(pages[0].text.startsWith('MARK'));
  assert.equal(pages[0].text.length,1024);
  assert.equal(pages[1].column,16028);
  assert.equal(pages[1].nextColumn,null);
});
test('session usage retains observed Groq quota on 429 without inventing missing limits',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'quota-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('./worker.mjs?fixture=quota');
  const jobs=createJobs(worker.delegate);
  assert.deepEqual(jobs.session_usage().rateLimits,[]);
  const headers={'x-ratelimit-remaining-requests':'0','x-ratelimit-limit-requests':'1000',
    'x-ratelimit-reset-requests':'2m59.56s','x-ratelimit-reset-tokens':'7.66s',
    'x-ratelimit-remaining-tokens':'123','x-ratelimit-limit-tokens':'unknown'};
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(String(url).includes('api.groq.com')) return Response.json({}, {status:429,headers});
    const {model}=JSON.parse(opts.body);
    return Response.json({model,choices:[{message:{role:'assistant',content:'done'}}]}, {headers});
  });
  const result=await jobs.delegate({task:'Reply done',prefer:'groq',nativeFallback:false});
  assert.equal(result.served.provider,'nvidia');
  const [snapshot]=jobs.session_usage().rateLimits;
  assert.equal(jobs.session_usage().rateLimits.length,1);
  assert.equal(snapshot.model,result.attempts[0].model);
  const observed=Date.parse(snapshot.observedAt);
  assert.deepEqual(snapshot.requestsPerDay,{limit:1000,remaining:0,resetAt:new Date(observed+179560).toISOString()});
  assert.deepEqual(snapshot.tokensPerMinute,{remaining:123,resetAt:new Date(observed+7660).toISOString()});
  assert.ok(Number.isFinite(Date.parse(snapshot.observedAt)));
});
test('live session usage distinguishes reported zero from missing usage per model',async()=>{
  const jobs=createJobs(async(_args,{onUsage})=>{
    onUsage('fixture','zero',0,null);
    onUsage('fixture','unknown',null,0);
    return {status:'completed',answer:'done',attempts:[]};
  });
  await jobs.delegate({task:'Exercise counter coverage'});
  const {total,models}=jobs.session_usage();
  assert.deepEqual(models.map(row=>[row.inputTokens,row.outputTokens,row.inputReportedResponses,row.outputReportedResponses]),
    [[0,0,1,0],[0,0,0,1]]);
  assert.equal(total.incompleteResponses,2);
  assert.equal(total.inputReportedResponses,1);
  assert.equal(total.outputReportedResponses,1);
});
test('session usage includes failed answers, preserves partial counts and ignores replay',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'usage-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('./worker.mjs?fixture=usage');
  const jobs=createJobs(worker.delegate);
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    const first=model===worker.routes.find(r=>r.id==='groq').model;
    return Response.json({model,usage:first?{prompt_tokens:7}:{prompt_tokens:3,completion_tokens:2},
      choices:[{message:{role:'assistant',content:first?'':'done'}}]});
  });
  const args={task:'Reply done',prefer:'groq',nativeFallback:false,requestKey:'usage-check'};
  const result=await jobs.delegate(args);
  assert.equal(result.status,'completed');
  assert.equal(result.attempts[0].usageComplete,false);
  await jobs.delegate(args);
  const {total,models}=jobs.session_usage();
  assert.deepEqual(total,{responses:2,inputTokens:10,outputTokens:2,inputReportedResponses:2,outputReportedResponses:1,incompleteResponses:1});
  assert.equal(models.length,2);
  assert.equal(models[0].inputTokens,7);
  assert.equal(models[1].outputTokens,2);
});
test('editFile lets a worker inspect a helper but confines its proposals to the caller',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'scoped-edit');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('./worker.mjs?fixture=scoped-edit');
  const files=['quota.cjs','text.cjs'];
  for(const file of files) await writeFile(path.join(root,file),await readFile(new URL('./demo/'+file,import.meta.url)));
  const args={task:'Fix the quota check',files,proposeEdit:true,editFile:files[0],onlyRoute:'groq'};
  await assert.rejects(worker.delegate({...args,editFile:'unknown.cjs'}),/local source path/);
  let round=0;
  const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,messages,tools}=JSON.parse(opts.body);
    const properties=tools.find(t=>t.function.name==='propose_line_edit').function.parameters.properties;
    assert.deepEqual(properties.file.enum,[files[0]]);
    assert.deepEqual(properties.before,{type:'string'});
    assert.deepEqual(properties.after,{type:'string'});
    let calls;
    if(round===0) calls=files.map(file=>call(file,'read_file',{file}));
    if(round===1) {
      assert.ok(messages.at(-1).content.includes('Array.from(text)'));
      calls=[call('bad','propose_line_edit',{file:files[1],line:2,before:'  return Array.from(text).length;',after:'  return 0;'})];
    }
    if(round===2) {
      assert.match(messages.at(-1).content,/allowed edit file/);
      calls=[call('ok','propose_line_edit',{file:files[0],line:4,before:'  return countCodePoints(message) <= byteLimit;',after:'  return Buffer.byteLength(message) <= byteLimit;'})];
    }
    round++;
    return Response.json({model,choices:[{message:{role:'assistant',tool_calls:calls}}]});
  });
  const result=await worker.delegate(args);
  assert.equal(result.proposedEdit.file,files[0]);
  assert.equal(round,3);
});
test('a compact edit proposal matches the original line and leaves the workspace intact',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'edit-history');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('./worker.mjs?fixture=edit');
  const file='retry.cjs';
  const source=await readFile(new URL('./demo/retry.cjs',import.meta.url),'utf8');
  await writeFile(path.join(root,file),source);
  const before=source.split(/\r?\n/)[3];
  const after='  return schedule(callback, delayMs);';
  const calls=[
    ['read_file',{file}],
    ['propose_line_edit',{file,line:4,before:'wrong original',after}],
    ['propose_line_edit',{file,line:4,before,after}]
  ];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,messages,tools}=JSON.parse(opts.body);
    const request=JSON.parse(messages[1].content);
    if(request.task==='Explain the proposed change') {
      assert.deepEqual(request.previousTurn.previousProposedEdit,{file,line:4,before,after});
      assert.ok(!tools?.some(t=>t.function.name==='propose_line_edit'));
      const message=messages.length===2
        ? {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}}]}
        : {role:'assistant',content:'Passing delayMs preserves milliseconds.'};
      return Response.json({model,choices:[{message}]});
    }
    assert.ok(tools.some(t=>t.function.name==='propose_line_edit'));
    if(calls.length===1) assert.match(messages.at(-1).content,/differs from the source/);
    const [name,args]=calls.shift();
    return Response.json({model,choices:[{message:{role:'assistant',tool_calls:[{id:name,type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]});
  });
  const jobs=createJobs(worker.delegate);
  const result=await jobs.delegate({task:'Fix the timer units',proposeEdit:true,editFile:file,onlyRoute:'groq',files:[file],compact:true});
  assert.deepEqual(result.proposedEdit,{file,line:4,before,after});
  const question={delegationId:result.delegationId,afterTurn:1,task:'Explain the proposed change'};
  const explanation=await jobs.wait(jobs.follow_up(question));
  assert.equal(explanation.answer,'Passing delayMs preserves milliseconds.');
  assert.deepEqual(jobs.follow_up(question),explanation);
  assert.throws(()=>jobs.follow_up({...question,proposeEdit:true}),/latest completed/);
  calls.push(['read_file',{file}],['propose_line_edit',{file,line:4,before:'wrong original',after}],['propose_line_edit',{file,line:4,before,after}]);
  const revision=await jobs.wait(jobs.follow_up({delegationId:result.delegationId,afterTurn:2,task:'Propose the caller change again',proposeEdit:true}));
  assert.deepEqual(revision.proposedEdit,result.proposedEdit);
  const review={delegationId:result.delegationId,turn:1,verdict:'accepted'};
  assert.equal((await worker.reviewAnswer(review)).taskKind,'edit');
  const history=await readFile(process.env.SIDEKICK_MEMORY,'utf8');
  const events=history.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(events.find(e=>e.turn===1 && !e.kind).taskKind,'edit');
  for(const event of events.filter(e=>e.turn===1)) event.taskKind='source';
  await writeFile(process.env.SIDEKICK_MEMORY,events.map(e=>JSON.stringify(e)+'\n').join(''));
  const metrics=(await worker.catalog()).find(r=>r.id==='groq').performance;
  assert.equal(metrics.edit.completed,2);
  assert.equal(metrics.edit.accepted,1);
  assert.equal(metrics.source.completed,1);
  assert.equal(metrics.source.reviewed,0);
  assert.equal((await worker.reviewAnswer(review)).taskKind,'edit');
  calls.push(['read_file',{file}],['propose_line_edit',{file,line:4,before:'wrong original',after}],['propose_line_edit',{file,line:4,before,after}]);
  const routed=await jobs.delegate({task:'Fix the timer units',proposeEdit:true,files:[file],nativeFallback:false});
  assert.equal(routed.served.model,result.served.model);
  assert.equal(routed.attempts.length,1);
  assert.equal(await readFile(path.join(root,file),'utf8'),source);
  assert.doesNotMatch(await readFile(process.env.SIDEKICK_MEMORY,'utf8'),/return schedule|retry\.cjs/);
});
test('cancellation retains tool evidence and usage from acknowledged responses',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'cancelled-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('./worker.mjs?fixture=cancelled-usage');
  const jobs=createJobs(worker.delegate);
  const pending=Promise.withResolvers();
  const file='cancel-input.txt';
  await writeFile(path.join(root,file),'example');
  t.mock.method(globalThis,'fetch',async(url,{body,signal})=>{
    const {messages,model}=JSON.parse(body);
    if(messages.some(message=>message.role==='tool')) {
      pending.resolve();
      return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    }
    const call={id:'read',type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}};
    return Response.json({model,usage:{prompt_tokens:12,completion_tokens:4},choices:[{message:{role:'assistant',tool_calls:[call]}}]},
      {headers:{'x-ratelimit-remaining-tokens':'7600'}});
  });
  const handle=jobs.spawn({task:'Read the example file',files:[file],onlyRoute:'groq'});
  await pending.promise;
  const live=jobs.session_usage();
  assert.equal(live.rateLimits[0].tokensPerMinute.remaining,7600);
  assert.equal(live.activeWorkers.length,1);
  assert.equal(live.activeWorkers[0].delegationId,handle.delegationId);
  assert.equal(live.activeWorkers[0].activeRoute.model,live.rateLimits[0].model);
  const result=await jobs.cancel(handle);
  assert.deepEqual(jobs.session_usage().activeWorkers,[]);
  assert.equal(result.status,'cancelled');
  assert.equal(result.attempts.length,1);
  const [attempt]=result.attempts;
  assert.equal(attempt.reason,'cancelled');
  assert.deepEqual(attempt.tools,['read_file']);
  assert.deepEqual(attempt.targetedFiles,[file]);
  assert.equal(attempt.requests,1);
  assert.equal(attempt.inputTokens,12);
  assert.equal(attempt.outputTokens,4);
  assert.equal(attempt.usageComplete,false);
  const records=(await readFile(process.env.SIDEKICK_MEMORY,'utf8')).trim().split('\n').map(JSON.parse);
  const cancelled=records.find(row=>row.kind==='route_cancelled' && row.delegationId===handle.delegationId);
  assert.deepEqual([cancelled.requests,cancelled.httpAttempts,cancelled.inputTokens,cancelled.outputTokens,
    cancelled.inputTokensReported,cancelled.outputTokensReported,cancelled.usageComplete],[1,2,12,4,true,true,false]);
  assert.equal(new Date(attempt.startedAt).toISOString(),attempt.startedAt);
  assert.equal(attempt.startedAt,live.activeWorkers[0].activeRoute.startedAt);
  assert.equal(cancelled.startedAt,attempt.startedAt);
  assert.equal('targetedFiles' in cancelled,false);
  assert.deepEqual(jobs.session_usage().total,{responses:1,inputTokens:12,outputTokens:4,inputReportedResponses:1,outputReportedResponses:1,incompleteResponses:0});
});
test('parallel duplicate reads retain full evidence once and reply to each tool call',async t=>{
  const worker=await import('./worker.mjs?fixture=repeat-read');
  const file='repeated-source.txt';
  await writeFile(path.join(root,file),('source evidence '.repeat(8)+'\n').repeat(30));
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,messages}=JSON.parse(opts.body);
    const results=messages.filter(m=>m.role==='tool');
    if(!results.length) {
      const tool_calls=['first','second'].map(id=>({id,type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}}));
      return Response.json({model,choices:[{message:{role:'assistant',tool_calls}}]});
    }
    assert.match(results[0].content,/source evidence/);
    assert.equal(results[1].tool_call_id,'second');
    assert.match(results[1].content,/Identical output to earlier tool call first/);
    return Response.json({model,choices:[{message:{role:'assistant',content:'verified'}}]});
  });
  const result=await worker.delegate({task:'Read the evidence',files:[file],onlyRoute:'nemotron'});
  assert.equal(result.answer,'verified');
});
test('small files support a dependent second read in the same delegation',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'import-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  await writeFile(path.join(root,'caller.mjs'),"export {units} from './constant.mjs';");
  await writeFile(path.join(root,'constant.mjs'),"export const units = 'milliseconds';");
  const worker=await import('./worker.mjs?fixture=follow-import');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model,tools}=JSON.parse(opts.body);
    const evidence=messages.filter(m=>m.role==='tool');
    let message;
    if(evidence.length<2 && tools?.some(t=>t.function.name==='read_file')){
      const file=evidence.length ? evidence[0].content.match(/'\.\/(.+?)'/)[1] : 'caller.mjs';
      message={role:'assistant',tool_calls:[{id:file,type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}}]};
    }else{
      message={role:'assistant',content:evidence.at(-1)?.content || 'Missing evidence'};
    }
    return Response.json({model,choices:[{message}]});
  });
  const result=await worker.delegate({task:'Resolve the exported unit.',files:['caller.mjs','constant.mjs'],nativeFallback:false});
  assert.match(result.answer,/1: export const units = 'milliseconds'/);
  assert.deepEqual(result.attempts.at(-1).tools,['read_file','read_file']);
  assert.deepEqual(result.attempts.at(-1).targetedFiles,['caller.mjs','constant.mjs']);
  assert.doesNotMatch(await readFile(process.env.SIDEKICK_MEMORY,'utf8'),/caller\.mjs|constant\.mjs|targetedFiles/);
});
test('a 429 tries a different vendor first and retains a working sibling model',async t=>{
  const oldMemory=process.env.SIDEKICK_MEMORY;
  t.after(()=>{process.env.SIDEKICK_MEMORY=oldMemory;});
  process.env.SIDEKICK_MEMORY=path.join(root,'vendor-fallback');
  const worker=await import('./worker.mjs?fixture=vendor-fallback');
  const siblings=worker.routes.filter(r=>r.platform==='groq');
  const [first,sibling]=siblings;
  const alternates=worker.routes.filter(r=>r.platform==='nvidia').map(r=>r.model);
  // A successful history would otherwise rank the sibling ahead of NVIDIA.
  await writeFile(process.env.SIDEKICK_MEMORY,JSON.stringify({route:sibling.profile,model:sibling.model,taskKind:'text',elapsedMs:10})+'\n');
  const order=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    order.push(model);
    if(model===first.model)return Response.json({}, {status:429,headers:{'retry-after':'60'}});
    if(alternates.includes(model))return Response.json({}, {status:503});
    return Response.json({model,choices:[{message:{role:'assistant',content:'done'}}]});
  });
  const result=await worker.delegate({task:'Reply done',prefer:first.id,nativeFallback:false});
  assert.deepEqual(order,[first.model,...alternates,sibling.model]);
  assert.equal(result.served.model,sibling.model);
  assert.equal((await worker.catalog()).find(r=>r.id===sibling.id).cooldownUntil,0);
});
test('log searches preserve overwritten progress frames and expose distant errors',async t=>{
  const capture='start\r\nprogress\r'+'x'.repeat(14000)+' ERR\x1b[31mOR\x1b[0m E451 missing map\rdone';
  await writeFile(path.join(root,'build.log'),capture);
  const worker=await import('./worker.mjs?fixture=log-search');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:messages.at(-1).content}
      : {role:'assistant',tool_calls:[{id:'search',type:'function',function:{name:'search_text',arguments:'{"text":"ERROR"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await worker.delegate({task:'Find ERROR',terminalOutput:capture,files:['build.log'],nativeFallback:false});
  for(const file of ['build.log','<terminal>']) assert.ok(result.answer.includes(file+':3:14002 '));
  assert.equal(result.answer.match(/ERROR E451 missing map/g)?.length,2);
  assert.ok(result.answer.length<700);
});
test('overview keeps whole Unicode characters in sampled lines and the final line',async t=>{
  const prefix='a'.repeat(159);
  const lines=[prefix+'🔧tail',...Array(18).fill('repeat'),prefix+'e\u0301tail'];
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:messages.at(-1).content}
      : {role:'assistant',tool_calls:[{id:'overview',type:'function',function:{
          name:'overview',arguments:JSON.stringify({file:'<terminal>'})}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Survey the supplied capture',terminalOutput:lines.join('\n'),onlyRoute:'groq'});
  const overview=JSON.parse(result.answer);
  assert.equal(overview.lines,20);
  assert.equal(overview.samples[0],'1: '+prefix+'…');
  assert.equal(overview.samples.at(-1),'20: '+prefix+'…');
  assert.ok(overview.samples.includes('3: repeat'));
});

test('literal line counts cover all supplied files or the selected inclusive range',async t=>{
  await writeFile(path.join(root,'counts.log'), 'no\rhit hit\rhit\r');
  const queries=[
    {text:'hit',limit:1}, {text:'hit',file:'counts.log',line:2,reverse:true},
    {text:'hit',file:'counts.log',line:2}, {text:'missing'}, {text:'long-count-query'.repeat(40)},
  ];
  const replies=[];
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    if(messages.at(-1).role==='tool') replies.push(JSON.parse(messages.at(-1).content));
    const query=queries[replies.length];
    const message=query ? {role:'assistant',tool_calls:[{id:'q'+replies.length,type:'function',function:{
      name:'search_text',arguments:JSON.stringify({...query,countOnly:true})}}]} : {role:'assistant',content:'done'};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Count the matching records',files:['counts.log'],
    terminalOutput:Array(100).fill('hit').join('\n'),onlyRoute:'groq'});
  assert.equal(result.answer,'done');
  assert.deepEqual(replies,[{matchingLines:102,scannedLines:103},{matchingLines:1,scannedLines:2},
    {matchingLines:2,scannedLines:2},{matchingLines:0,scannedLines:103},{matchingLines:0,scannedLines:103}]);
  assert.deepEqual(result.countEvidence,[
    {text:'hit',file:null,reverse:false,...replies[0]},
    {text:'hit',file:'counts.log',line:2,reverse:true,...replies[1]},
    {text:'hit',file:'counts.log',line:2,reverse:false,...replies[2]},
    {text:'missing',file:null,reverse:false,...replies[3]},
  ]);
  assert.equal(result.countEvidenceTruncated,true);
  assert.equal(result.attempts[0].partialSearches,0);
  assert.doesNotMatch(await readFile(process.env.SIDEKICK_MEMORY,'utf8'),/countEvidence|scannedLines|long-count-query/);
});

test('plain-language matching-line questions can use count mode on a small capture',async t=>{
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model,tools}=JSON.parse(opts.body);
    let message;
    if(messages.at(-1).role==='tool') message={role:'assistant',content:messages.at(-1).content};
    else {
      const search=tools.find(tool=>tool.function.name==='search_text');
      assert.equal(search.function.parameters.properties.countOnly.type,'boolean');
      message={role:'assistant',tool_calls:[{id:'count',type:'function',function:{
        name:'search_text',arguments:JSON.stringify({text:'pending',countOnly:true})}}]};
    }
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'How many rows contain pending?',terminalOutput:'pending pending\ndone',onlyRoute:'groq'});
  assert.deepEqual(result.countEvidence,[{text:'pending',file:'<terminal>',reverse:false,matchingLines:1,scannedLines:2}]);
});

test('plain-language occurrence questions return non-overlapping counts on a small capture',async t=>{
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model,tools}=JSON.parse(opts.body);
    let message;
    if(messages.at(-1).role==='tool') message={role:'assistant',content:messages.at(-1).content};
    else {
      const search=tools.find(tool=>tool.function.name==='search_text');
      assert.equal(search.function.parameters.properties.countOccurrences.type,'boolean');
      message={role:'assistant',tool_calls:[{id:'count',type:'function',function:{
        name:'search_text',arguments:JSON.stringify({text:'aa',countOccurrences:true})}}]};
    }
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'How many occurrences of aa?',terminalOutput:'aaaaa\na\na\naa',onlyRoute:'groq'});
  assert.deepEqual(result.countEvidence,[{text:'aa',file:'<terminal>',reverse:false,matchingLines:2,scannedLines:4,occurrences:3}]);
});

test('field counts distinguish severity, message text and missing columns',async t=>{
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model,tools}=JSON.parse(opts.body);
    let message;
    if(messages.at(-1).role==='tool') message={role:'assistant',content:messages.at(-1).content};
    else {
      const search=tools.find(tool=>tool.function.name==='search_text');
      assert.equal(search.function.parameters.properties.fieldNumber.type,'integer');
      message={role:'assistant',tool_calls:[{id:'count',type:'function',function:{
        name:'search_text',arguments:JSON.stringify({text:'ERROR',fieldNumber:2,sampleLimit:3})}}]};
    }
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'How many rows have severity ERROR in column 2?',terminalOutput:'  ts\tERROR again ERROR\nts INFO ERROR\nts ERRORISH\nshort\n\nts error',onlyRoute:'groq'});
  assert.deepEqual(result.countEvidence,[{text:'ERROR',file:'<terminal>',reverse:false,matchingLines:1,scannedLines:6,fieldNumber:2,missingFieldLines:2,sampleLines:[1]}]);
});

test('a missing or empty literal can be corrected to a whitespace search',async t=>{
  let firstArgs;
  let replies;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    if(messages.at(-1).role==='tool') replies.push(messages.at(-1).content);
    const args=replies.length ? {text:'  ',countOccurrences:true} : firstArgs;
    const message=replies.length===2 ? {role:'assistant',content:'checked'} :
      {role:'assistant',tool_calls:[{id:'q'+replies.length,type:'function',function:{
        name:'search_text',arguments:JSON.stringify(args)}}]};
    return Response.json({model,choices:[{message}]});
  });
  for(firstArgs of [{},{text:''},{text:null,file:'<terminal>'},{text:42}]) {
    replies=[];
    const result=await delegate({task:'Use search_text to count double spaces.',terminalOutput:'a    b\na b',onlyRoute:'groq'});
    assert.match(replies[0],/Tool error: Supply a nonempty string/);
    assert.deepEqual(JSON.parse(replies[1]),{matchingLines:1,scannedLines:2,occurrences:2});
    assert.equal(result.status,'completed');
    assert.deepEqual(result.attempts[0].toolFailureCounts,{invalid_search_text:1});
  }
});

test('a cross-line query prompts a single-line search and a confirming read',async t=>{
  let query;
  let replies;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model,tools}=JSON.parse(opts.body);
    if(!replies.length) assert.ok(tools.some(tool=>tool.function.name==='search_text'));
    if(messages.at(-1).role==='tool') replies.push(messages.at(-1).content);
    const step=replies.length;
    const name=step<2 ? 'search_text' : 'read_file';
    const args=step<2 ? {text:step===0 ? query : 'alpha'} : {file:'<terminal>',line:1};
    const message=step===3 ? {role:'assistant',content:'confirmed'} :
      {role:'assistant',tool_calls:[{id:'s'+step,type:'function',function:{name,arguments:JSON.stringify(args)}}]};
    return Response.json({model,choices:[{message}]});
  });
  for(const separator of ['\n','\r','\r\n']) {
    query='alpha'+separator+'beta';
    replies=[];
    const result=await delegate({task:'Use search_text to check the adjoining records.',terminalOutput:query,onlyRoute:'groq'});
    assert.equal(result.answer,'confirmed');
    assert.match(replies[0],/Tool error: .*one line.*read_file/);
    assert.match(replies[1],/<terminal>:1:1 alpha/);
    assert.equal(replies[2],'1: alpha\n2: beta');
    assert.deepEqual(result.attempts[0].toolFailureCounts,{multiline_search:1});
  }
});

test('Unicode at search preview boundaries leaves complete text and an exact source column',async t=>{
  const emoji='\u{1f527}';
  const prefix='a'.repeat(400)+emoji+'b'.repeat(74);
  const capture=prefix+'ERROR'+'c'.repeat(219)+'e\u0301'+'z'.repeat(50);
  const expectedColumn=prefix.length+1;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    let message;
    if(messages.at(-1).role==='tool') {
      assert.equal(messages.at(-1).content,
        `<terminal>:1:${expectedColumn} …${'b'.repeat(74)}ERROR${'c'.repeat(219)}…`);
      message={role:'assistant',content:`See <terminal>:1:${expectedColumn}`};
    } else {
      message={role:'assistant',tool_calls:[{id:'hit',type:'function',function:{name:'search_text',arguments:'{"text":"ERROR"}'}}]};
    }
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Locate ERROR',terminalOutput:capture,onlyRoute:'groq'});
  assert.equal(result.status,'completed');
  assert.equal(result.sourceLines[0].column,expectedColumn);
  assert.ok(result.sourceLines[0].text.startsWith('ERROR'));
});

test('bullet line citations attach excerpts only for exact quotes that match one supplied log',async t=>{
  // Two 200-row delivery logs. Each has one unique seq/ack mismatch; line 50 is identical in both files.
  const row=(batch,n,seq=n,ack=n)=>`INFO delivery batch=${batch} seq=${seq} ack=${ack} status=accepted`;
  const log=(batch,mismatch)=>Array.from({length:200},(_,i)=>{
    const n=i+1;
    if(n===50) return row('all',50);
    return n===mismatch ? row(batch,n,n+536,n+535) : row(batch,n);
  }).join('\n')+'\n';
  await writeFile(path.join(root,'west.log'),log('west',177));
  await writeFile(path.join(root,'east.log'),log('east',88));
  const westHit=row('west',177,713,712), eastHit=row('east',88,624,623);
  const answer=[
    '## Findings',
    '### west.log',
    '- **Line 177**: `'+westHit+'`',
    '### east.log',
    '- **Line 88**: `'+eastHit+'`',
    '### Not evidence',
    '- **Line 50**: `'+row('all',50)+'`',
    '- **Line 120**: `'+row('west',120,999,120)+'`',
    '- **Line 900**: `'+row('west',900)+'`'
  ].join('\n');
  const worker=await import('./worker.mjs?fixture=bullet-citations');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:answer}
      : {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"west.log"}'}}]};
    return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:5}});
  });
  const result=await worker.delegate({task:'Find the row where seq differs from ack in each log',files:['west.log','east.log'],nativeFallback:false});
  assert.equal(result.status,'completed');
  const cited=(result.sourceLines??[]).map(({file,line,text})=>[file,line,text]);
  // Two positives: each full quoted record matches exactly one supplied log at the stated line.
  assert.deepEqual(cited.filter(([,line])=>line===177),[['west.log',177,westHit]]);
  assert.deepEqual(cited.filter(([,line])=>line===88),[['east.log',88,eastHit]]);
  // The same record at the same line in both files is ambiguous; an altered quote and an out-of-range line match nothing.
  for(const line of [50,120,900]) assert.equal(cited.filter(([,l])=>l===line).length,0,'line '+line);
  assert.equal(cited.length,2);
});
test('key-only routing, cooldown, vision input, large source and compact receipts',async t=>{
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  const requests=[];
  let rejectGroq=true;
  globalThis.fetch=async(url,opts)=>{
    const body=JSON.parse(opts.body);
    requests.push({url:String(url),body});
    const groq=String(url).startsWith('https://api.groq.com/');
    assert.equal(opts.headers.Authorization,'Bearer '+(groq?'synthetic-groq':'synthetic-nvidia'));
    if(rejectGroq && groq) return Response.json({}, {status:429,headers:{'Retry-After':'120'}});
    const msg=body.messages.at(-1);
    const tools=body.tools && msg.role!=='tool';
    const answer=tools?{role:'assistant',tool_calls:[{id:'call',type:'function',function:{name:'overview',arguments:JSON.stringify({file:JSON.parse(msg.content).files[0]})}}]}:{role:'assistant',content:msg.role==='tool'?msg.content:'red and blue'};
    return Response.json({model:body.model,choices:[{message:answer}],usage:{prompt_tokens:5,completion_tokens:4}});
  };
  // For terminal work, skip the other Groq model after the first rejection as well.
  const r=await delegate({task:'Identify the error',terminalOutput:'compile started\nE451 missing map'});
  assert.equal(r.served.provider,'nvidia');
  assert.equal(r.switched,true);
  assert.equal(r.attempts[0].reason,'rate_limited');
  assert.match(r.answer,/E451/);
  const retry=await delegate({task:'Find the error',terminalOutput:'E451',prefer:'groq'});
  assert.equal(retry.attempts[0].error,'cooldown');
  await writeFile(path.join(root,'large.cjs'),'// comment\n'.repeat(35000)+'module.exports = 52;');
  // Earlier tests share this memory file, so measure the change this test causes.
  const sourceBefore=(await catalog()).find(r=>r.id==='nemotron').performance.source.completed;
  const large=await delegate({task:'Summarize',files:['large.cjs'],prefer:'nemotron'});
  assert.match(large.answer,/module.exports/);
  assert.ok(large.answer.length<10000);
  rejectGroq=false;
  await writeFile(path.join(root,'panel.png'),Buffer.from('89504e470d0a1a0a','hex'));
  // Clear the process's synthetic 429 by using a separate, untouched vision route history.
  const visionDir=await mkdtemp(path.join(tmpdir(),'sidekick-vision-'));
  process.env.SIDEKICK_MEMORY=path.join(visionDir,'memory');
  const visionWorker=await import('./worker.mjs?fixture=vision');
  const visionRoute=visionWorker.routes.find(r=>r.id==='groq-vision');
  await visionWorker.remember({model:visionRoute.id,capability:'tools',supported:false,source:visionRoute.source});
  const visual=await visionWorker.delegate({task:'Colors?',files:['panel.png']});
  assert.equal(visual.served.model,'qwen/qwen3.8-27b');
  assert.ok(requests.at(-1).body.messages[1].content[1].image_url.url.startsWith('data:image/png;base64,'));
  assert.equal(requests.at(-1).body.tools,undefined);
  const imagePaths=['paper-b/figure.png','paper-a/figure.png'];
  const {visionPng}=await import('./bench/vision-fixture.mjs');
  const images=[visionPng('123456'),visionPng('654321')];
  for(const [index,file] of imagePaths.entries()) {
    await mkdir(path.dirname(path.join(root,file)),{recursive:true});
    await writeFile(path.join(root,file),images[index]);
  }
  for(const order of [[0,1],[1,0]]) {
    const [first,second]=order;
    const pair=await visionWorker.delegate({task:'Compare the figures',images:[imagePaths[first]],files:[imagePaths[second]],onlyRoute:visionRoute.id});
    assert.equal(pair.status,'completed');
    const parts=requests.at(-1).body.messages[1].content;
    assert.deepEqual(JSON.parse(parts[0].text).imagePathsInOrder,order.map(i=>imagePaths[i]));
    const expected=order.flatMap(i=>[
      {type:'text',text:JSON.stringify({imagePath:imagePaths[i]})},
      {type:'image_url',image_url:{url:'data:image/png;base64,'+images[i].toString('base64')}}
    ]);
    assert.deepEqual(parts.slice(1),expected);
  }
  const mixed=await visionWorker.delegate({task:'Compare the image and log',images:['panel.png'],terminalOutput:'sample',onlyRoute:visionRoute.id});
  assert.deepEqual(mixed.missingCapabilities,['tools']);
  assert.equal((await visionWorker.delegate({task:'Colors?',requires:['vision']})).status,'needs_input');
  const saved=await readFile(path.join(visionDir,'memory'),'utf8');
  assert.doesNotMatch(saved,/base64|synthetic-groq|panel.png/);
  assert.equal((await catalog()).find(r=>r.id==='nemotron').performance.source.completed,Math.min(sourceBefore+1,20));
});
test('background workers expose completed results and support cancellation',async()=>{
  const jobs=createJobs(async(args,{signal,delegationId,onRoute})=>{
    onRoute({provider:'fixture',model:'worker'});
    if(args.name==='slow')await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    return {delegationId,status:'completed',answer:'done'};
  });
  const fast=jobs.spawn({name:'fast'});
  assert.equal((await jobs.wait(fast)).answer,'done');
  const slow=jobs.spawn({name:'slow'});
  await Promise.resolve();
  const progress=await jobs.wait({...slow,timeoutMs:0});
  assert.equal(progress.status,'running');
  assert.deepEqual(progress.activeRoute,{provider:'fixture',model:'worker'});
  assert.equal((await jobs.cancel(slow)).status,'cancelled');
});

test('parallel jobs share load and an overlapping success preserves a provider cooldown', async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'sidekick-parallel-'));
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(dir,'events');
  const worker=await import('./worker.mjs?fixture=parallel');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  let enter, release;
  const started=new Promise(resolve=>{enter=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const nvidia='nvidia/nemotron-3-ultra-550b-a55b';
  let calls=0;
  globalThis.fetch=async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    calls++;
    if(calls===1){enter();await gate;}
    else if(model===nvidia) return Response.json({}, {status:429,headers:{'Retry-After':'120'}});
    return Response.json({model,choices:[{message:{content:'done'}}]});
  };
  const task={task:'Return done'};
  const first=worker.delegate(task);
  await started;
  try {
    const parallel=await worker.delegate(task);
    assert.equal(parallel.served.provider,'groq');
    const limited=await worker.delegate({...task,prefer:'nemotron'});
    assert.equal(limited.attempts[0].reason,'rate_limited');
  } finally {release();}
  assert.equal((await first).served.provider,'nvidia');
  const route=(await worker.catalog()).find(r=>r.model===nvidia);
  assert.equal(route.activeJobs,0);
  assert.equal(route.lastAttempt.error,undefined);
  assert.ok(route.cooldownUntil>Date.now());
  const key=process.env.SIDEKICK_GROQ_FREE_KEY;
  delete process.env.SIDEKICK_GROQ_FREE_KEY;
  try {
    const before=calls;
    const held=await worker.delegate({...task,onlyRoute:'nemotron',nativeFallback:false});
    assert.equal(held.status,'unavailable');
    assert.equal(Date.parse(held.retryAt),route.cooldownUntil);
    assert.equal(before,calls);
    assert.equal((await worker.delegate({...task,nativeFallback:false})).served.model,'poolside/laguna-xs-2.1');
  } finally {process.env.SIDEKICK_GROQ_FREE_KEY=key;}
});

test('a follow-up can reuse the actual served model after failover and recover if it becomes unavailable',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'reuse-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('./worker.mjs?fixture=reuse-model');
  const jobs=createJobs(worker.delegate);
  const requests=[];
  let rejectModel=worker.routes.find(r=>r.id==='groq').model;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    requests.push(model);
    if(model===rejectModel) return Response.json({}, {status:400});
    return Response.json({model,choices:[{message:{role:'assistant',content:'done'}}]});
  });
  const first=await jobs.delegate({task:'Reply done',prefer:'groq',nativeFallback:false});
  assert.notEqual(first.served.model,rejectModel);
  assert.equal(requests[0],rejectModel);
  const question={delegationId:first.delegationId,afterTurn:1,task:'Explain',reuseModel:true};
  requests.length=0;
  rejectModel=null;
  const second=await jobs.wait(jobs.follow_up(question));
  assert.deepEqual(requests,[first.served.model]);
  assert.deepEqual(jobs.follow_up(question),second);
  assert.throws(()=>jobs.follow_up({...question,reuseModel:false}),/latest completed/);
  rejectModel=first.served.model;
  requests.length=0;
  const third=await jobs.wait(jobs.follow_up({...question,afterTurn:2}));
  assert.equal(requests[0],first.served.model);
  assert.equal(third.status,'completed');
  assert.notEqual(third.served.model,first.served.model);
});
test('a follow-up retains scope, accepts a retry once and isolates stale cancellation',async()=>{
  const calls=[];
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const jobs=createJobs(async(args,options)=>{
    calls.push({args,options});
    if(options.turn===2) await gate;
    return {delegationId:options.delegationId,status:'completed',answer:'answer '+options.turn};
  });
  const initial={task:'Read the return value',files:['demo/units.cjs'],nativeFallback:false};
  const first=await jobs.delegate(initial);
  const next={delegationId:first.delegationId,afterTurn:first.turn,task:'Which input unit?'};
  for(const change of [{onlyRoute:'ollama'},{confidential:true},{nativeFallback:true},{excludeModels:['old']}])
    assert.throws(()=>jobs.follow_up({...next,...change}),/Start a new delegation/);
  assert.equal(calls.length,1);
  const pending=jobs.follow_up(next);
  assert.equal(pending.turn,2);
  assert.equal(jobs.follow_up(next).turn,2);
  await assert.rejects(jobs.cancel({...pending,turn:1}),/turn changed/);
  assert.throws(()=>jobs.follow_up({...next,task:'Something else'}),/latest completed/);
  release();
  const second=await jobs.wait(pending);
  assert.equal(second.answer,'answer 2');
  assert.deepEqual(jobs.follow_up(next),second);
  assert.throws(()=>jobs.follow_up({...next,onlyRoute:'ollama'}),/Start a new delegation/);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1].args,{...initial,task:next.task});
  assert.deepEqual(calls[1].options.context,{originalTask:initial.task,previousQuestion:initial.task,previousAnswer:first.answer});
});

test('wait retrieves an exact prior receipt while another turn is active and bounds retained history',async()=>{
  const release=Promise.withResolvers();
  let calls=0;
  const jobs=createJobs(async(args,{delegationId,turn})=>{
    calls++;
    if(turn===2) await release.promise;
    return {delegationId,status:'completed',answer:'answer '+turn,attempts:[{model:'worker-'+turn}]};
  });
  const first=await jobs.delegate({task:'initial',requestKey:'prior-turn',compact:true});
  let handle=jobs.follow_up({delegationId:first.delegationId,afterTurn:1,task:'next'});
  const exact=await jobs.wait({...first,compact:false});
  assert.deepEqual(exact.attempts,[{model:'worker-1'}]);
  assert.equal((await jobs.wait({delegationId:first.delegationId,timeoutMs:0})).status,'running');
  release.resolve();
  for(let turn=2;turn<=11;turn++) {
    assert.equal((await jobs.wait(handle)).turn,turn);
    if(turn<11) handle=jobs.follow_up({delegationId:first.delegationId,afterTurn:turn,task:'next'});
  }
  assert.deepEqual(await jobs.wait({...first,compact:true}),first);
  assert.equal((await jobs.wait({...handle,turn:3})).answer,'answer 3');
  for(const turn of [2,12]) await assert.rejects(jobs.wait({...handle,turn}),/turn is unavailable/);
  assert.equal(calls,11);
});
test('keyed first-turn retries share work before and after completion and follow-up',async()=>{
  let calls=0, release;
  const gate=new Promise(resolve=>{release=resolve;});
  const jobs=createJobs(async(args,{delegationId,turn})=>{
    calls++;
    await gate;
    return {delegationId,status:'completed',answer:'answer '+turn};
  });
  const input={requestKey:'log-job-1',task:'Find the first error',nativeFallback:false};
  const handle=jobs.spawn(input);
  const pending=jobs.delegate({nativeFallback:false,task:input.task,requestKey:input.requestKey});
  assert.deepEqual(jobs.spawn({...input}),handle);
  assert.throws(()=>jobs.spawn({...input,nativeFallback:true}),/different assignment/);
  release();
  const first=await pending;
  assert.equal(calls,1);
  const next=jobs.follow_up({delegationId:first.delegationId,afterTurn:1,task:'Which line?'});
  assert.equal((await jobs.wait(next)).answer,'answer 2');
  assert.deepEqual(await jobs.delegate(input),first);
  assert.equal(calls,2);
  const fresh=await jobs.delegate({...input,requestKey:'log-job-2'});
  assert.notEqual(fresh.delegationId,first.delegationId);
  assert.equal(calls,3);
});

test('project fallback policy takes precedence and can tighten a retained native handoff',async()=>{
  const {applyFallbackPolicy,capabilityReport}=await import('./worker.mjs');
  const reportedPolicy=async()=>(await capabilityReport({view:'summary'})).fallbackPolicy;
  const {mkdir,rm}=await import('node:fs/promises');
  const directory=path.join(root,'.sidekick');
  const file=path.join(directory,'fallback-policy');
  await mkdir(directory,{recursive:true});
  const args={task:'Review an unsupported modality',requires:['not-implemented'],nativeFallback:true};
  const handoff=await delegate(args);
  assert.equal(handoff.status,'native_fallback');
  assert.equal(handoff.fallbackPolicy,'unset');
  assert.equal(handoff.reasonCode,'capability_mismatch');
  assert.equal(await reportedPolicy(),'unset');
  try {
    await writeFile(file,'FreeOnly');
    assert.equal(await reportedPolicy(),'FreeOnly');
    assert.equal((await delegate(args)).fallbackPolicy,'FreeOnly');
    const replay=await applyFallbackPolicy(handoff);
    assert.equal(replay.status,'unavailable');
    assert.equal(replay.delegationId,handoff.delegationId);
    assert.match(replay.parentAction,/own permitted tools/);
    assert.equal(await applyFallbackPolicy(replay),replay);
    assert.equal(handoff.parentAction,undefined);
    await writeFile(file,'unknown');
    assert.equal(await reportedPolicy(),'invalid');
    assert.equal((await delegate(args)).fallbackPolicy,'invalid');
    await writeFile(file,'AllowNative');
    assert.equal(await reportedPolicy(),'AllowNative');
    assert.equal((await delegate(args)).status,'native_fallback');
    assert.equal((await delegate({...args,nativeFallback:false})).status,'unavailable');
  } finally {await rm(file,{force:true});}
});

test('checked answers influence task-specific selection and revisions count once',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'sidekick-reviews-'));
  const env={...process.env};
  const original=globalThis.fetch;
  t.after(()=>{
    process.env.SIDEKICK_MEMORY=env.SIDEKICK_MEMORY;
    process.env.SIDEKICK_NVIDIA_FREE_KEY=env.SIDEKICK_NVIDIA_FREE_KEY;
    globalThis.fetch=original;
  });
  process.env.SIDEKICK_MEMORY=path.join(directory,'memory');
  delete process.env.SIDEKICK_NVIDIA_FREE_KEY;
  const worker=await import('./worker.mjs?fixture=reviews');
  globalThis.fetch=async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    return Response.json({model,choices:[{message:{content:'fixture answer'}}]});
  };
  const task={task:'Answer this self-contained question'};
  const a=await worker.delegate({...task,prefer:'groq'});
  const b=await worker.delegate({...task,prefer:'groq-vision'});
  const review={delegationId:a.delegationId,turn:1,verdict:'incorrect'};
  const reviewed=await worker.reviewAnswer(review);
  assert.equal(reviewed.provider,a.served.provider);
  assert.equal(reviewed.model,a.served.model);
  assert.equal(reviewed.route,a.attempts.at(-1).route);
  assert.deepEqual(await worker.reviewAnswer(review),reviewed);
  const observations=(await readFile(process.env.SIDEKICK_MEMORY,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(observations.find(e=>e.kind==='answer_review').platform,'groq');
  const metrics=(await worker.catalog()).find(r=>r.id==='groq');
  assert.equal(metrics.performance.text.reviewed,1);
  assert.equal(metrics.performance.text.accepted,0);
  assert.equal(metrics.performance.text.attempts,1);
  assert.equal(metrics.performance.image.reviewed,0);
  assert.equal(metrics.lastAttempt.delegationId,a.delegationId);
  assert.equal((await worker.delegate(task)).served.model,b.served.model);
  await worker.reviewAnswer({...review,verdict:'accepted'});
  assert.equal((await worker.delegate(task)).served.model,a.served.model);
  await assert.rejects(worker.reviewAnswer({...review,turn:2}),/No completed/);
});

test('a reason-only failure is excluded from completed timing and answer review',async t=>{
  const originalMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'reason-only-failure');
  t.after(()=>{process.env.SIDEKICK_MEMORY=originalMemory;});
  const worker=await import('./worker.mjs?fixture=reason-only-failure');
  const route=worker.routes.find(r=>r.id==='groq');
  const event={delegationId:'unfinished',turn:1,time:new Date().toISOString(),taskKind:'terminal',
    platform:route.platform,route:route.profile,model:route.model,reason:'tool_calls_failed',elapsedMs:28};
  for(const requests of [0,1]) {
    await writeFile(process.env.SIDEKICK_MEMORY,JSON.stringify({...event,requests})+'\n');
    const report=await worker.capabilityReport({view:'summary'});
    const model=report.providers.find(p=>p.provider==='groq').models.find(m=>m.id===route.id);
    assert.equal(model.lastResult.status,'failed');
    assert.equal(model.lastResult.reason,event.reason);
    assert.equal(model.performance.terminal.attempts,1);
    assert.equal(model.performance.terminal.completed,0);
    assert.equal(model.performance.terminal.timedCompletions,0);
    await assert.rejects(worker.reviewAnswer({delegationId:event.delegationId,turn:1,verdict:'accepted'}),/No completed/);
  }
});

test('capability summaries and answer reviews use the same completion rule as performance',async t=>{
  const original=process.env.SIDEKICK_MEMORY;
  const file=path.join(root,'completion-attribution');
  process.env.SIDEKICK_MEMORY=file;
  t.after(()=>{process.env.SIDEKICK_MEMORY=original;});
  const worker=await import('./worker.mjs?fixture=completion-attribution');
  const route=worker.routes.find(r=>r.id==='groq');
  const entry={route:route.profile,platform:route.platform,model:route.model,taskKind:'terminal',
    time:new Date().toISOString(),delegationId:'fixture-completion'};
  for(const requests of ['2',1.5,true,0,null,undefined,2]) {
    await writeFile(file,JSON.stringify({...entry,requests})+'\n');
    const summary=await worker.capabilityReport({view:'summary'});
    const model=summary.providers.flatMap(p=>p.models).find(r=>r.id===route.id);
    const completed=requests===undefined || requests===2;
    assert.equal(model.lastResult?.status??null,completed?'completed':null);
    const review=worker.reviewAnswer({delegationId:entry.delegationId,turn:1,verdict:'accepted'});
    if(completed) assert.equal((await review).model,route.model);
    else await assert.rejects(review,/No completed worker receipt/);
  }
});

test('seeded log coverage counts each fixture once using its latest probe verdict',async()=>{
  const worker=await import('./worker.mjs');
  const route=worker.routes.find(r=>r.id==='groq');
  const review={kind:'answer_review',taskKind:'terminal',platform:route.platform,model:route.model,
    route:route.profile,turn:1};
  const entries=[['0','incorrect'],['7','accepted'],['0','accepted'],['7','incorrect'],[null,'accepted']]
    .map(([fixtureSeed,verdict],i)=>({...review,delegationId:String(i),verdict,probe:{check:'unrecovered_job',fixtureSeed}}));
  entries.push({...review,delegationId:'manual',verdict:'accepted'});
  entries.push({...entries[3],platform:'nvidia',probe:{check:'unrecovered_job',fixtureSeed:'99'}});
  const [row]=await worker.catalog([route],entries);
  assert.deepEqual(row.performance.terminal.seededLogFixtures,{tested:2,accepted:1});
  assert.equal(row.performance.terminal.reviewed,4);
  const roster=await worker.modelRoster({},[{...row,enabled:true}]);
  assert.match(roster,/recent answers accepted: terminal 3\/4/);
  assert.doesNotMatch(roster,/source 0\/0/);
  assert.equal(row.performance.source.seededLogFixtures,undefined);
});

test('coverage fixture counts stay separate from log votes and survive repeated and stale imports',async()=>{
  const worker=await import('./worker.mjs');
  const route=worker.routes.find(r=>r.id==='groq');
  const review=(check,fixtureSeed,verdict,time)=>({kind:'answer_review',platform:route.platform,route:route.profile,
    model:route.model,taskKind:'terminal',probe:{check,fixtureSeed},verdict,time});
  const entries=[
    review('unrecovered_job','0','accepted'),
    review('search_coverage','1','accepted'),
    ...Array.from({length:21},()=>review('search_coverage','0','incorrect','2026-12-02T00:00:00Z')),
    review('search_coverage','0','accepted','2026-12-01T00:00:00Z')
  ].map((event,index)=>({...event,delegationId:String(index)}));
  const [row]=await worker.catalog([route],entries);
  assert.deepEqual(row.performance.terminal.seededCoverageFixtures,{tested:2,accepted:1});
  assert.deepEqual(row.performance.terminal.seededLogFixtures,{tested:1,accepted:1});
  assert.equal(row.performance.terminal.reviewed,3);
  assert.equal(row.performance.terminal.accepted,2);
  assert.equal(row.performance.source.seededCoverageFixtures,undefined);
});

test('repeat log probes contribute one quality vote before the twenty-review window',async()=>{
  const worker=await import('./worker.mjs');
  const route=worker.routes.find(r=>r.id==='groq');
  const base={kind:'answer_review',route:route.profile,platform:route.platform,model:route.model,taskKind:'terminal'};
  const probe={check:'unrecovered_job',fixtureSeed:'0'};
  const repeated=(verdict,i)=>({...base,delegationId:String(i),probe,verdict});
  for(const [history,expected] of [
    [['accepted','accepted','incorrect'].map(repeated),[0,1]],
    [[repeated('accepted',0),
      {...repeated('accepted',1),probe:{check:'search_coverage',fixtureSeed:'0'}},
      {...repeated('incorrect',2),probe:{check:'search_coverage',fixtureSeed:'0'}}],[1,2]],
    [[{...base,delegationId:'manual',verdict:'accepted'},
      ...Array.from({length:20},(_,i)=>repeated('incorrect',i))],[1,2]],
    [[{...repeated('incorrect',0),time:'2026-12-02T00:00:00Z'},
      {...repeated('accepted',1),time:'2026-12-01T00:00:00Z'}],[0,1]],
  ]) {
    const [row]=await worker.catalog([route],history);
    const {accepted,reviewed}=row.performance.terminal;
    assert.deepEqual([accepted,reviewed],expected);
  }
});

test('route performance excludes zero-request attempts from completed counts and latency',async()=>{
  const worker=await import('./worker.mjs');
  const route=worker.routes.find(r=>r.id==='groq');
  const base={route:route.profile,model:route.model,platform:route.platform,taskKind:'terminal'};
  const entries=[{...base,requests:0,elapsedMs:900},{...base,requests:2,elapsedMs:10},{...base,elapsedMs:20}];
  const [row]=await worker.catalog([route],entries);
  const stats=row.performance.terminal;
  assert.equal(stats.attempts,3);
  assert.equal(stats.completed,2);
  assert.equal(stats.timedCompletions,2);
  assert.equal(stats.meanSuccessMs,15);
});

test('shared model IDs retain provider attribution for reviews and older route history',async()=>{
  const model='gpt-oss-120b';
  const profile='sidekick-ovh-gptoss';
  const base={model,route:profile,taskKind:'text',time:new Date().toISOString(),turn:1};
  const entries=[
    {...base,delegationId:'legacy',requests:1},
    {...base,delegationId:'legacy',kind:'answer_review',verdict:'accepted'},
    {...base,platform:'cerebras',delegationId:'other',requests:1},
    {...base,platform:'cerebras',delegationId:'other',kind:'answer_review',verdict:'incorrect'},
  ];
  const worker=await import('./worker.mjs');
  const route=worker.routes.find(r=>r.id==='ovh-gptoss');
  assert.equal(route.model,model);
  const [row]=await worker.catalog([route],entries);
  assert.equal(row.performance.text.attempts,1);
  assert.equal(row.performance.text.reviewed,1);
  assert.equal(row.performance.text.accepted,1);
});

test('anonymous OVH routes need no key, send no Authorization header and appear in the roster',async t=>{
  const original=globalThis.fetch;
  const previous={memory:process.env.SIDEKICK_MEMORY,ovh:process.env.SIDEKICK_OVH_ANONYMOUS};
  t.after(()=>{globalThis.fetch=original;process.env.SIDEKICK_MEMORY=previous.memory;process.env.SIDEKICK_OVH_ANONYMOUS=previous.ovh;});
  process.env.SIDEKICK_MEMORY=path.join(root,'ovh-anonymous-memory');
  process.env.SIDEKICK_OVH_ANONYMOUS='1';
  const seen=[];
  globalThis.fetch=async(url,opts)=>{
    const body=JSON.parse(opts.body);
    seen.push({url:String(url),headers:opts.headers,model:body.model});
    const msg=body.messages.at(-1);
    const answer=body.tools && msg.role!=='tool'
      ?{role:'assistant',tool_calls:[{id:'c',type:'function',function:{name:'read_file',arguments:JSON.stringify({file:'<terminal>'})}}]}
      :{role:'assistant',content:'E777 on line 2'};
    return Response.json({model:body.model,choices:[{message:answer}],usage:{prompt_tokens:3,completion_tokens:2}});
  };
  const worker=await import('./worker.mjs?fixture=ovh-anonymous');
  const deepseek=(await worker.catalog()).find(r=>r.id==='deepseek');
  assert.equal(deepseek.enabled,true);
  assert.equal(deepseek.transport,'direct');
  const result=await worker.delegate({task:'Find the error',terminalOutput:'start\nE777 failed',onlyRoute:'deepseek'});
  assert.equal(result.status,'completed');
  assert.equal(result.served.model,'DeepSeek-V4.1-Flash-1017');
  assert.ok(seen.length>0 && seen.every(r=>r.url.startsWith('https://oai.endpoints.kepler.ai.cloud.ovh.net/') && !('Authorization' in r.headers)));
  const roster=await worker.modelRoster();
  assert.match(roster,/deepseek = DeepSeek V4\.1 Flash/);
  process.env.SIDEKICK_OVH_ANONYMOUS='0';
// A real OpenCode install must not be used by tests.
process.env.SIDEKICK_OPENCODE_CLI='0';
  for(const [onlyRoute,setup] of [['deepseek',/SIDEKICK_OVH_ANONYMOUS=1/],['oc-nemotron',/turned off by SIDEKICK_OPENCODE_CLI=0/]]) {
    const unavailable=await worker.delegate({onlyRoute,task:'Find a marker',terminalOutput:'fixture'});
    assert.equal(unavailable.reasonCode,'route_disabled');
    assert.match(unavailable.reason,setup);
    assert.deepEqual(unavailable.attempts,[]);
  }
  assert.equal((await worker.catalog()).find(r=>r.id==='deepseek').enabled,false);
});

test('capability summary carries per-task performance only for task kinds a route has used or had reviewed',async t=>{
  // Isolated history: a fresh memory file and module instance, so earlier tests' records cannot leak in.
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'quality-memory.ndjson');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('./worker.mjs?fixture=quality-memory');
  await writeFile(path.join(root,'quality-panel.png'),Buffer.from('89504e470d0a1a0a','hex'));
  const vision=worker.routes.find(r=>r.id==='groq-vision');
  // The image route answers directly; no tool round is needed for this synthetic history.
  await worker.remember({model:vision.id,capability:'tools',supported:false,source:vision.source});
  const hosts=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    hosts.push(new URL(url).hostname);
    const body=JSON.parse(opts.body);
    return Response.json({model:body.model,choices:[{message:{role:'assistant',content:'red and blue'}}],usage:{prompt_tokens:20,completion_tokens:3}});
  });
  const rowsOf=report=>report.providers.flatMap(provider=>provider.models);
  const summaryRow=async id=>rowsOf(await worker.capabilityReport({view:'summary'})).find(r=>r.id===id);
  const fullPerformance=async id=>(await worker.catalog()).find(r=>r.id===id).performance;
  const used=performance=>Object.fromEntries(Object.entries(performance)
    .filter(([,stats])=>(stats.attempts??0)>0 || (stats.reviewed??0)>0));

  // Before any history, no enabled route carries a performance field in the summary.
  for(const row of rowsOf(await worker.capabilityReport({view:'summary'})).filter(r=>r.enabled!==false))
    assert.equal(row.performance,undefined,row.id);

  // A completed but unreviewed image result: only the image kind appears, with the same stats as the full view.
  const first=await worker.delegate({task:'Colors?',images:['quality-panel.png'],onlyRoute:vision.id,nativeFallback:false});
  assert.equal(first.status,'completed');
  let summary=await summaryRow(vision.id);
  assert.deepEqual(Object.keys(summary.performance),['image']);
  assert.deepEqual(summary.performance,used(await fullPerformance(vision.id)));
  assert.equal(summary.performance.image.reviewed,0,'an unreviewed result is not counted as reviewed');

  // An accepted review on a second image result is reflected identically in both views.
  const second=await worker.delegate({task:'Colors again?',images:['quality-panel.png'],onlyRoute:vision.id,nativeFallback:false});
  await worker.reviewAnswer({delegationId:second.delegationId,turn:1,verdict:'accepted'});
  summary=await summaryRow(vision.id);
  assert.deepEqual(Object.keys(summary.performance),['image']);
  assert.deepEqual(summary.performance,used(await fullPerformance(vision.id)));
  assert.equal(summary.performance.image.reviewed,1);
  assert.equal(summary.performance.image.accepted,1);
  assert.equal(summary.performance.image.completed,2);
  assert.equal(summary.performance.image.attempts,2);

  // Routes this history never touched keep no performance field, and no empty task kinds appear anywhere.
  for(const row of rowsOf(await worker.capabilityReport({view:'summary'}))) {
    if(row.id===vision.id || row.performance===undefined) continue;
    assert.fail(row.id+' has a performance field without any history');
  }
  assert.equal((await summaryRow('groq')).performance,undefined);
  assert.ok(hosts.every(host=>host==='api.groq.com'),'only the stubbed Groq endpoint was called');
});
test('an initial wait can expire and collect the same worker without restarting it', async () => {
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  let runs = 0;
  const jobs = createJobs(async (args, {delegationId, onRoute}) => {
    assert.equal(args.timeoutMs, undefined);
    runs++;
    onRoute({provider:'fixture', model:'slow'});
    await gate;
    return {delegationId, status:'completed', answer:'done', attempts:[]};
  });
  const args = {task:'inspect', requestKey:'bounded-wait'};
  for (const timeoutMs of [-1, 0.5, 60001, null]) {
    await assert.rejects(jobs.delegate({...args, timeoutMs}), /timeoutMs/);
  }
  assert.equal(runs, 0);
  const routes = [];
  const first = await jobs.delegate({...args, timeoutMs:5, compact:true}, route => routes.push(route));
  assert.equal(first.status, 'running');
  assert.equal(routes[0].model, 'slow');
  assert.equal(first.activeRoute.model, 'slow');
  assert.equal(first.attemptCount, 0);
  const poll = await jobs.delegate({...args, timeoutMs:0});
  assert.equal(poll.delegationId, first.delegationId);
  assert.equal(jobs.spawn({...args, timeoutMs:1}).delegationId, first.delegationId);
  finish();
  const [done] = await jobs.wait_many({delegationIds:[first.delegationId]});
  assert.equal(done.answer, 'done');
  assert.equal((await jobs.delegate({...args, timeoutMs:0})).answer, 'done');
  assert.equal(runs, 1);
});

test('bounded delegate returns early completions and propagates early failures', async () => {
  const jobs = createJobs(async ({task}, {delegationId}) => {
    if (task === 'fail') throw Error('fixture failed');
    return {delegationId, status:'completed', answer:'quick', attempts:[]};
  });
  assert.equal((await jobs.delegate({task:'quick',timeoutMs:60000})).answer,'quick');
  await assert.rejects(jobs.delegate({task:'fail',timeoutMs:60000}),/fixture failed/);
});

test('offline discovery history keeps the latest 20 exact models outside the ready roster', async t => {
  const previous = process.env.SIDEKICK_MEMORY;
  const file = path.join(root, 'discovered-summary-history');
  process.env.SIDEKICK_MEMORY = file;
  t.after(() => { process.env.SIDEKICK_MEMORY = previous; });
  const worker = await import('./worker.mjs?fixture=discovered-summary-history');
  const before = await worker.capabilityReport({view:'summary'});
  assert.equal(before.discoveredModelHistory, undefined);
  let requests = 0;
  t.mock.method(globalThis, 'fetch', () => { requests++; throw Error('unexpected network request'); });
  const events = Array.from({length:22}, (_, i) => {
    const model = 'lab/' + i + ':free';
    return {time:new Date(1000 * i).toISOString(), route:model, model, platform:'openrouter',
      taskKind:'source', requests:1, elapsedMs:5, delegationId:'task-' + i, turn:1};
  });
  const latest = {...events[0], time:new Date(99999).toISOString(), delegationId:'second'};
  const curated = worker.routes.find(route => route.platform === 'openrouter');
  const foreign = {...latest, model:'lab/foreign:free', route:'lab/foreign:free', platform:'other'};
  await writeFile(file, [...events, latest, foreign, {...latest, model:curated.model, route:curated.model}]
    .map(event => JSON.stringify(event)).join('\n'));
  const after = await worker.capabilityReport({view:'summary'});
  const {total, models} = after.discoveredModelHistory;
  assert.equal(total,22);
  assert.equal(models.length,20);
  assert.deepEqual(models.slice(0,2).map(row=>row.model),['lab/0:free','lab/21:free']);
  assert.equal(models[0].performance.source.attempts,2);
  assert.equal(models[1].performance.source.attempts,1);
  assert.equal(models[0].status,undefined);
  assert.equal(after.enabledRoutes,before.enabledRoutes);
  assert.equal(after.readyRoutes,before.readyRoutes);
  assert.equal(requests,0);
});

test('catalog discovery labels loopback API addresses independently of access terms', async t => {
  const {advertisedFreeModels,catalogChanges} = await import('./discovery.mjs');
  const urls = ['http://127.0.0.2/v1', 'http://[::1]:8080/v1', 'http://MODEL.localhost./v1',
    'https://127.example.com', 'https://localhost.example.com', 'invalid', null];
  const models = {m:{id:'m',tool_call:true,cost:{input:0,output:0}}};
  const catalog = Object.fromEntries(urls.map((api,i) => [String(i), {id:String(i), api, models}]));
  t.mock.method(globalThis, 'fetch', async () => Response.json(catalog));
  const result = await advertisedFreeModels();
  assert.deepEqual(result.models.filter(m => m.loopbackApi).map(m => m.provider), ['0','1','2']);
  assert.deepEqual(result.models.map(m => m.loopbackApi), [true,true,true,false,false,null,null]);
  const old = result.models[3];
  for (const [from,to] of [[false,true],[true,false],[true,null],[null,false]]) {
    const before = {...old,loopbackApi:from}, after = {...old,loopbackApi:to};
    assert.deepEqual(catalogChanges([before],[after]), [{
      provider:old.provider, model:old.model, changes:{loopbackApi:{from,to}}
    }]);
  }
  const legacy = {...old};
  delete legacy.loopbackApi;
  assert.deepEqual(catalogChanges([legacy],[old]), []);
  assert.ok(result.models.every(m => m.access === 'unverified'));
});

test('catalog discovery checks all advertised prices across context tiers', async t => {
  const {advertisedFreeModels} = await import('./discovery.mjs');
  const base = {input:0, output:0};
  const tier = {...base, cache_read:0, tier:{type:'context', size:32000}};
  const costs = {
    flat:base, tiered:{...base, tiers:[tier]}, legacy:{...base, context_over_200k:base},
    both:{...base, tiers:[tier], context_over_200k:base},
    high_context_fee:{...base, tiers:[tier, {...tier,output:0.1}]},
    legacy_fee:{...base, tiers:[tier], context_over_200k:{...base,reasoning:0.1}},
    missing_rates:{...base, tiers:[{tier:tier.tier}]},
    unknown_threshold:{...base, tiers:[{...tier,tier:{type:'context',size:32000,fee:0.1}}]},
    malformed_size:{...base, tiers:[{...tier,tier:{type:'context',size:'32000'}}]},
    unknown_cost:{...base, unknown:{input:0,output:0}},
    string_zero:{...base,tiers:[{...tier,input:'0'}]},
    misplaced_tiers:{...base,context_over_200k:{...base,tiers:0}},
    misplaced_descriptor:{...base,tier:0},
    legacy_null:{...base,context_over_200k:null}
  };
  const models = Object.fromEntries(Object.entries(costs).map(([id,cost])=>[id,{id,cost,tool_call:true}]));
  t.mock.method(globalThis,'fetch',async()=>Response.json({lab:{id:'lab',models}}));
  const result = await advertisedFreeModels();
  assert.deepEqual(result.models.map(row=>row.model), ['both','flat','legacy','tiered']);
  assert.ok(result.models.every(row=>row.access==='unverified'));
});

test('line tools and citations distinguish empty files, line terminators and blank excerpt lines',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'physical-lines-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const {delegate}=await import('./worker.mjs?fixture=physical-lines');
  const file='physical-lines.txt';
  const url='https://github.com/example/docs/blob/main/guide.md#L2-L2';
  let target=file, pastEnd, exactLine;
  t.mock.method(globalThis,'fetch',async(input,opts)=>{
    if(String(input).startsWith('https://raw.githubusercontent.com/')) return new Response('first\n\nlast\n');
    const {messages,model}=JSON.parse(opts.body);
    const toolResults=messages.filter(m=>m.role==='tool').map(m=>m.content);
    const calls=[['overview',{file:target}],['read_file',{file:target}],['read_file',{file:target,line:pastEnd}],
      ['search_text',{file:target,text:'missing',line:pastEnd}],
      ['search_text',{file:target,text:'missing',line:pastEnd,reverse:true}],
      ['search_text',{file:target,text:'missing'}]];
    if(exactLine!==undefined) calls.push(['read_file',{file:target,line:exactLine,column:1}]);
    const message=toolResults.length
      ? {role:'assistant',content:JSON.stringify({toolResults,citations:[target+':1',target+':2',target+':3']})}
      : {role:'assistant',tool_calls:calls.map(([name,args],i)=>({id:String(i),type:'function',function:{name,arguments:JSON.stringify(args)}}))};
    return Response.json({model,choices:[{message}]});
  });
  for(const [source,count,read] of [['',0,'Empty file (0 lines)'],['last\r\n',1,'1: last'],['last\n\n',2,'1: last\n2: '],['item\n-   \n',2,'1: item\n2: -   '],[null,1,'2: ']]) {
    target=source===null?url:file;
    if(source!==null) await writeFile(path.join(root,file),source);
    const first=source===null?2:1;
    pastEnd=first+count;
    exactLine=count ? pastEnd-1 : undefined;
    const inputs=source===null?{publicDocs:[url]}:{files:[file]};
    const result=await delegate({task:'Read the passage',onlyRoute:'groq',...inputs});
    assert.equal(result.status,'completed');
    const [overview,page,error,forward,reverse,whole,exact]=JSON.parse(result.answer).toolResults;
    if(count) assert.deepEqual(JSON.parse(exact),{line:exactLine,column:1,text:read.split('\n').at(-1).slice(3),nextColumn:null});
    assert.equal(JSON.parse(overview).lines,count);
    assert.equal(page,read);
    assert.equal(forward,error);
    assert.equal(reverse,error);
    assert.equal(whole,'No matches');
    assert.equal(result.attempts[0].failedToolCalls,3);
    assert.equal(error,'Tool error: Line outside supplied range'+(source===null ? ". Use original source lines 2 through 2, or omit line to use the tool's default." : ''));
    assert.deepEqual((result.sourceLines??[]).map(s=>s.line),Array.from({length:count},(_,i)=>first+i));
  }
});

test('native SARIF reports support rule lookup and return exact location evidence',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'sarif-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const {delegate}=await import('./worker.mjs?fixture=sarif');
  const file='lint.SARIF';
  const results=['format','unused-import','format'].map((ruleId,i)=>({ruleId,locations:[{
    physicalLocation:{artifactLocation:{uri:'src/file'+i+'.js'},region:{startLine:i+4}}
  }]}));
  await writeFile(path.join(root,file),JSON.stringify({version:'2.1.0',runs:[{tool:{driver:{name:'lint'}},results}]}));
  const pointer='/runs/0/results/1/locations/0/physicalLocation/region/startLine';
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {model,messages,tools}=JSON.parse(opts.body);
    for(const name of ['check_json','find_json_records','read_json_value']) assert.ok(tools.some(tool=>tool.function.name===name),name);
    const responses=messages.filter(message=>message.role==='tool');
    const call=(name,args)=>({role:'assistant',tool_calls:[{id:name,type:'function',function:{name,arguments:JSON.stringify({file,...args})}}]});
    let message;
    if(!responses.length) message=call('find_json_records',{pointer:'/runs/0/results',field:'ruleId',literal:'"unused-import"'});
    else if(responses.length===1) {
      assert.deepEqual(JSON.parse(responses[0].content).indices,[1]);
      const schema=tools.find(tool=>tool.function.name==='find_json_records').function.parameters;
      assert.ok(schema.properties.fieldPointer);
      assert.ok(!schema.required.includes('field'));
      message=call('find_json_records',{pointer:'/runs/0/results',fieldPointer:'/locations/0/physicalLocation/region/startLine',literal:'5'});
    } else if(responses.length===2) {
      assert.deepEqual(JSON.parse(responses[1].content),{indices:[1],nextStart:null});
      message=call('read_json_value',{pointer});
    } else {
      assert.equal(responses[2].content,'5');
      message={role:'assistant',content:'The unused import is on source line 5.'};
    }
    return Response.json({model,choices:[{message}]});
  });
  const result=await createJobs(delegate).delegate({task:'Find the unused-import source line',files:[file],onlyRoute:'groq',compact:true});
  assert.equal(result.status,'completed',result.reason);
  assert.deepEqual(result.jsonEvidence,[{file,pointer,scalarJson:'5'}]);
});

test('nested record searches validate the selected path through the lookahead row',async()=>{
  const {findJsonRecords}=await import('./json-pointer.mjs');
  const search=(source,fieldPointer,start=0)=>findJsonRecords(source,{pointer:'',fieldPointer,literal:'false',start});
  const row='{"score":{"flags":[{"a/b":false}]},"noise":0,"noise":1}';
  const pointer='/score/flags/0/a~1b';
  const source='['+Array(21).fill(row).join(',')+']';
  assert.deepEqual(search(source,pointer),{indices:Array.from({length:20},(_,i)=>i),nextStart:20});
  assert.deepEqual(search(source,pointer,20),{indices:[20],nextStart:null});
  for(const duplicate of ['{"score":null,"score":{}}','{"score":{"flags":0,"flags":1}}',
    '{"score":{"flags":[{"a/b":true,"a/b":false}]}}']) {
    assert.throws(()=>search('['+duplicate+']',pointer),/duplicate member/);
  }
  assert.deepEqual(search('[{"score.flags":false}]','/score/flags').indices,[]);
  assert.deepEqual(search('[{"score.flags":false}]','/score.flags').indices,[0]);
  assert.throws(()=>search(source,'score.flags'),/record field pointer/);
  for(const selector of [{},{field:'score',fieldPointer:'/score'}]) {
    assert.throws(()=>findJsonRecords(source,{pointer:'',literal:'false',...selector}),/exactly one/);
  }
});

test('two literal counts keep inclusive marker counts and count overlapping rows once',async t=>{
  const {resetCooldown}=await import('./worker.mjs?fixture=direct');
  await resetCooldown('groq');
  const queries=[
    {text:'ALPHA',secondText:'BETA',sampleLimit:2},
    {text:'ALPHA',secondText:'ALPHA',reverse:true,line:3},
    {text:'absent',secondText:'BETA',line:4}
  ];
  const fetch=t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model,tools}=JSON.parse(opts.body);
    if(messages.at(-1).role!=='tool') assert.ok(tools.find(t=>t.function.name==='search_text').function.parameters.properties.secondText);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:'Counts checked.'}
      : {role:'assistant',tool_calls:queries.map((args,i)=>({id:String(i),type:'function',
          function:{name:'search_text',arguments:JSON.stringify(args)}}))};
    return Response.json({model,choices:[{message}]});
  });
  const jobs=createJobs(delegate);
  const result=await jobs.delegate({compact:true,task:'Count rows matching either literal with search_text.',
    terminalOutput:'ALPHA BETA BETA\nALPHA\nother\nBETA\nalpha',onlyRoute:'groq'});
  assert.equal(result.status,'completed',JSON.stringify(result));
  assert.deepEqual(result.countEvidence,[
    {text:'ALPHA',file:'<terminal>',reverse:false,matchingLines:2,scannedLines:5,secondText:'BETA',
      secondMatchingLines:2,bothMatchingLines:1,eitherMatchingLines:3,sampleLines:[1,2]},
    {text:'ALPHA',file:'<terminal>',reverse:true,line:3,matchingLines:2,scannedLines:3,secondText:'ALPHA',
      secondMatchingLines:2,bothMatchingLines:2,eitherMatchingLines:2},
    {text:'absent',file:'<terminal>',reverse:false,line:4,matchingLines:0,scannedLines:2,secondText:'BETA',
      secondMatchingLines:1,bothMatchingLines:0,eitherMatchingLines:1}
  ]);
  assert.equal(result.attempts,undefined);
  const calls=fetch.mock.callCount();
  const full=await jobs.wait({delegationId:result.delegationId,turn:result.turn,compact:false});
  assert.deepEqual(full.countEvidence,result.countEvidence);
  assert.equal(full.attempts.at(-1).terminalSearchPages,undefined);
  assert.equal(fetch.mock.callCount(),calls);
});


test('image limit reports how to recover for explicit and inferred attachments',async()=>{
  const paths=['a.png','b.jpeg','c.jpg','d.PNG'];
  for(const inputs of [{images:paths},{files:paths},{images:paths.slice(0,2),files:paths.slice(2)}]) {
    await assert.rejects(delegate({task:'Compare figures',...inputs}),/Maximum three images.*across images and files.*split/);
  }
  await assert.rejects(delegate({task:'Compare figures',images:[null]}),/array of workspace-relative PNG or JPEG paths/);
  await assert.rejects(delegate({task:'Inspect log',terminalOutput:'x'.repeat(250001)}),/pass a log path in files/);
});
test('BGL worker reply cites capture positions independently of archive row IDs',async t=>{
  const fixture=JSON.parse(await readFile(new URL('./bench/receipts/bgl-tag-coincidence.json',import.meta.url),'utf8'));
  const trial=fixture.explicitCitationTrial;
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool' ? {role:'assistant',content:trial.answer} :
      {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:trial.task,terminalOutput:fixture.terminalOutput,onlyRoute:'groq'});
  const rows=fixture.terminalOutput.split('\n');
  assert.deepEqual(result.sourceLines,[4,5,2,3].map(line=>({file:'<terminal>',line,text:rows[line-1]})));
});

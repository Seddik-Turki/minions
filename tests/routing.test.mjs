import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,writeFile,readFile} from 'node:fs/promises';
import {createJobs} from '../src/jobs.mjs';
import {discoverArena,discoverKilo,discoverOpenRouter,probeKilo} from '../src/discovery.mjs';
test('Arena discovery lists accessible IDs without inferring funding or tool support',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    calls++;
    assert.equal(url,'https://api.arena.ai/v1/models');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,'Bearer fixture-key');
    if (calls===2) return new Response('private error details',{status:403});
    return Response.json({data:[{id:'z'},{id:'a'},{id:'z'}]});
  });
  await assert.rejects(discoverArena(''),/ARENA_API_KEY/);
  const result=await discoverArena('fixture-key');
  assert.deepEqual(result.models,['a','z']);
  assert.equal(result.funding,'unchecked');
  assert.equal(result.toolUse,'unchecked');
  await assert.rejects(discoverArena('fixture-key'),{message:'Arena model catalog returned HTTP 403.'});
  assert.equal(calls,2);
});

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
const {delegate,catalog}=await import('../src/worker.mjs?fixture=direct');
test('Kilo discovery checks explicit prices, tools and optional image input before listing an ID',async t=>{
  const row={id:'org/text:free',isFree:true,pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
  const image={...row,id:'org/image:free',architecture:{input_modalities:['image','text']}};
  const data=[row,image,image,{...row,id:'org/text'},{...row,id:'org/paid:free',isFree:false},{...row,id:'org/base:free',supported_parameters:[]},
    {...row,id:'org/unknown:free',pricing:{prompt:'0'}},{...row,id:'org/fee:free',pricing:{...row.pricing,request:'0.1'}},
    {...row,id:'org/conflict:free'},{...row,id:'org/conflict:free',pricing:{...row.pricing,completion:'1'}}];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://ai-gateway.kilo.ai/api/v1/models');
    assert.equal(options.redirect,'error');
    return Response.json({data});
  });
  assert.deepEqual((await discoverKilo()).models,['org/image:free','org/text:free']);
  assert.deepEqual((await discoverKilo(true)).models,['org/image:free']);
});

test('Kilo probe gates each run on metadata and a fresh synthetic tool result',async t=>{
  const model='org/sample:free';
  const row={id:model,isFree:true,pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
  let accept=true, mode='ok', posts=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url.endsWith('/models')) return Response.json({data:accept?[row]:[]});
    assert.equal(url,'https://ai-gateway.kilo.ai/api/v1/chat/completions');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    const body=JSON.parse(options.body);
    assert.equal(body.model,model);
    posts++;
    const call={id:'one',type:'function',function:{name:'read_marker',arguments:'{}'}};
    const message=body.tools ? {role:'assistant',tool_calls:mode==='wrongTool'?[]:[call]} :
      {role:'assistant',content:mode==='wrongAnswer'?'other':body.messages.at(-1).content};
    if(mode==='wrongId') call.id=' ';
    if(mode==='wrongType') call.type='private-sentinel';
    if(mode==='wrongName') call.function.name='private-sentinel';
    if(mode==='brokenJSON') call.function.arguments='private-sentinel';
    if(mode==='extraArg') call.function.arguments='{"private-sentinel":1}';
    if(mode==='wrongRole') message.role='private-sentinel';
    if(mode==='firstRefusal' && body.tools) message.refusal='private-sentinel';
    if(mode==='invalidArgs') call.function.arguments=['{}'];
    if(!body.tools && mode==='invalidCalls') message.tool_calls={};
    if(!body.tools && mode==='refused') message.refusal='refused';
    return Response.json({model:mode==='wrongModel'?'different':model,choices:[{message}],usage:{prompt_tokens:20,completion_tokens:6}});
  });
  const result=await probeKilo(model);
  assert.equal(result.verified,true);
  assert.deepEqual(result.usage,[{inputTokens:20,outputTokens:6},{inputTokens:20,outputTokens:6}]);
  accept=false;
  await assert.rejects(probeKilo(model),/eligible Kilo catalog/);
  assert.equal(posts,2);
  accept=true; mode='wrongTool';
  await assert.rejects(probeKilo(model),/exactly one tool call/);
  assert.equal(posts,3);
  mode='wrongAnswer';
  await assert.rejects(probeKilo(model),/did not return/);
  assert.equal(posts,5);
  const diagnostics={wrongId:'nonblank ID',wrongType:'function type',wrongName:'read_marker function',
    brokenJSON:'invalid JSON',extraArg:'empty object',invalidArgs:'JSON string',wrongRole:'tool round response requires an assistant',
    firstRefusal:'tool round response contains a refusal',invalidCalls:'without another tool call',
    refused:'answer round response contains a refusal',wrongModel:'did not identify the requested model'};
  for(const [scenario,expected] of Object.entries(diagnostics)) {
    mode=scenario;
    await assert.rejects(probeKilo(model),error=>error.message.includes(expected) && !error.message.includes('private-sentinel'));
  }
});

test('catalog models support explicit assignment and opt-in automatic selection',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'candidate-memory');
  t.after(()=>{delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('../src/worker.mjs?fixture=explicit-candidate');
  const model='fixture/coder:free';
  const args={task:'Read the marker',terminalOutput:'verified sample',onlyRoute:model};
  const pricing={prompt:'0',completion:'0'};
  let selectable=true;
  let requests=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(url.endsWith('/models')) return Response.json({data:[{id:model,pricing,supported_parameters:['tools']}]});
    if(url.endsWith('/endpoints')) return Response.json({data:{endpoints:selectable?[{provider_name:'fixture',pricing,supported_parameters:['tools']}]:[]}});
    const body=JSON.parse(opts.body);
    assert.equal(body.model,model);
    requests++;
    const message=body.messages.length===2?{role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]}:{role:'assistant',content:'verified sample'};
    return Response.json({model,choices:[{message}],usage:{prompt_tokens:12,completion_tokens:2}});
  });
  assert.equal((await worker.delegate(args)).status,'unavailable');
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
test('the worker accepts exactly the OpenRouter IDs the dossier calls exact-ID candidates',async t=>{
  const {openRouterFreeModelId}=await import('../src/discovery.mjs');
  const original=process.env.SIDEKICK_OPENROUTER_FREE_KEY;
  delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;
  t.after(()=>{if(original!==undefined) process.env.SIDEKICK_OPENROUTER_FREE_KEY=original;});
  let requests=0;
  t.mock.method(globalThis,'fetch',async()=>{requests++;throw Error('unexpected request');});
  const ids=['lab/new-model:free','lab/no-suffix','lab/x:free:extra','bad id/y:free'];
  assert.deepEqual(ids.filter(id=>openRouterFreeModelId.test(id)),['lab/new-model:free']);
  for(const id of ids) {
    const pin=()=>delegate({task:'Read the marker',terminalOutput:'sample',onlyRoute:id,nativeFallback:false});
    if(openRouterFreeModelId.test(id)) {
      // Selectable by exact ID: without a key it is refused before any lookup.
      const result=await pin();
      assert.equal(result.status,'unavailable',id);
      assert.match(result.reason,/SIDEKICK_OPENROUTER_FREE_KEY/,id);
    } else await assert.rejects(pin(),/Unknown onlyRoute ID/,id);
  }
  assert.equal(requests,0);
});
test('vision discovery only looks up endpoints for advertised image models',async t=>{
  const base={pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
  const listings=['image','text',null].map((modality,index)=>({...base,id:'fixture/m'+index+':free',
    architecture:modality ? {input_modalities:[modality.toUpperCase()]} : {}}));
  const visits=[];
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('/models')) return Response.json({data:listings});
    visits.push(url);
    return Response.json({data:{endpoints:[base]}});
  });
  const report=await discoverOpenRouter(undefined,undefined,true);
  assert.deepEqual(report.models.map(row=>row.model),[listings[0].id]);
  assert.equal(visits.length,1);
  assert.match(visits[0],/fixture\/m0:free\/endpoints$/);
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
  const worker=await import('../src/worker.mjs?fixture='+fixture);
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
test('an upgraded exact-ID pin forwards the image only while the free tool endpoint qualifies',async t=>{
  const {worker}=await liveVisionWorker(t,'exact-image-upgrade');
  const named=worker.routes.find(r=>r.id==='fixture-seer');
  named.capabilities=['text','tools'];
  const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  await writeFile(path.join(root,'one-pixel.png'),Buffer.from(image,'base64'));
  const pricing={prompt:'0',completion:'0'};
  let modalities=['text','image'], endpointPrice='0', endpointTools=['tools'];
  const chats=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url.endsWith('/models')) return Response.json({data:[{id:seer,pricing,supported_parameters:['tools'],
      architecture:{input_modalities:modalities}}]});
    if(url.endsWith('/endpoints')) return Response.json({data:{endpoints:[{provider_name:'fixture',
      pricing:{...pricing,completion:endpointPrice},supported_parameters:endpointTools}]}});
    assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
    chats.push(JSON.parse(options.body));
    return Response.json({model:seer,choices:[{message:{role:'assistant',content:'fixture received'},finish_reason:'stop'}],
      usage:{prompt_tokens:10,completion_tokens:2}});
  });
  const pin=onlyRoute=>worker.delegate({task:'Inspect the image',images:['one-pixel.png'],onlyRoute});
  const result=await pin(seer);
  assert.equal(result.served?.model,seer,JSON.stringify(result));
  assert.equal(result.answer,'fixture received');
  assert.equal(chats[0].model,seer);
  const parts=chats[0].messages.flatMap(m=>Array.isArray(m.content)?m.content:[]);
  assert.deepEqual(parts.filter(p=>p.type==='image_url').map(p=>p.image_url.url),['data:image/png;base64,'+image]);
  assert.equal((await pin(named.id)).reasonCode,'capability_mismatch');
  for(modalities of [['text'],[]]) assert.equal((await pin(seer)).reasonCode,'capability_mismatch');
  modalities=['image'];
  endpointPrice='0.01';
  assert.equal((await pin(seer)).status,'unavailable');
  endpointPrice='0';
  endpointTools=[];
  assert.equal((await pin(seer)).status,'unavailable');
  assert.equal(chats.length,1);
  assert.deepEqual(named.capabilities,['text','tools']);
});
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
  const worker=await import('../src/worker.mjs?fixture=openrouter');
  let requests=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requests++;
    const {model,models,messages}=JSON.parse(options.body);
    assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(model,'recursive/flint-v1.0:free');
    assert.equal(models,undefined);
    assert.deepEqual(JSON.parse(options.body).provider.max_price,{prompt:0,completion:0,request:0,image:0});
    assert.equal(options.headers.Authorization,'Bearer fixture-openrouter');
    const message=messages.length===2?{role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]}:{role:'assistant',content:'Marker is ABC'};
    return Response.json({model,choices:[{message}]});
  });
  const result=await worker.delegate({task:'Read the marker',terminalOutput:'ABC',onlyRoute:'flint'});
  assert.equal(result.served.provider,'openrouter');
  assert.deepEqual(result.attempts[0].tools,['read_file']);
  assert.equal(requests,2);
  delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;
  assert.equal((await worker.catalog()).find(r=>r.id==='flint').enabled,false);
  process.env.SIDEKICK_ROUTES='flint';
  assert.equal((await worker.catalog()).find(r=>r.id==='flint').transport,'gateway');
});
test('GitHub line links preserve source coordinates and limit all document tools to the range',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'doc-range-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('../src/worker.mjs?fixture=doc-range');
  const base='https://github.com/example/docs/blob/main/guide.md';
  const file=base+'#L3-L4';
  const raw='https://raw.githubusercontent.com/example/docs/main/guide.md';
  const second=raw+'#L2';
  let downloads=0;
  let citationAnswer,aliasCalls,initialInstruction,initialTools,blankLast=false;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(String(url)===raw) {
      downloads++;
      return new Response('outside\r\nrevision '+downloads+'\r\nclass Example\r\n'+(blankLast?'':'use --brief')+'\r\noutside\r\n');
    }
    const {model,messages}=JSON.parse(opts.body);
    if(messages.at(-1).role==='user') {
      initialInstruction=messages[0].content;
      initialTools=JSON.parse(opts.body).tools.map(tool=>tool.function);
    }
    const calls=aliasCalls??[['overview',{file}],['read_file',{file}],['read_file',{file,line:4,column:5}],
      ['search_text',{text:'--brief'}],['search_text',{text:'outside'}],['read_file',{file:second}]];
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:citationAnswer??JSON.stringify(messages.filter(m=>m.role==='tool').map(m=>m.content))}
      : {role:'assistant',tool_calls:calls.map(([name,args],i)=>({id:String(i),type:'function',function:{name,arguments:JSON.stringify(args)}}))};
    return Response.json({model,choices:[{message}]});
  });
  const args={task:'Check the linked lines',publicDocs:[file,second],nativeFallback:false};
  const result=await worker.delegate(args);
  assert.match(initialInstruction,/Omit line and column/);
  assert.deepEqual(initialTools.map(tool=>tool.name),['read_file']);
  assert.deepEqual(initialTools[0].parameters.properties,{file:{type:'string',enum:[file,second]}});
  const [overview,read,column,search,outside,secondRead]=JSON.parse(result.answer);
  assert.deepEqual(JSON.parse(overview).landmarks,['3: class Example']);
  assert.equal(read,'3: class Example\n4: use --brief');
  assert.equal(JSON.parse(column).text,'--brief');
  assert.ok(search.startsWith(file+':4:5 '));
  assert.equal(outside,'No matches');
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
  blankLast=true;
  citationAnswer=undefined;
  const blank=await worker.delegate(args);
  const [blankOverview,blankRead]=JSON.parse(blank.answer);
  assert.equal(JSON.parse(blankOverview).lines,2);
  assert.equal(blankRead,'3: class Example\n4: ');
  citationAnswer='See '+base+'#L4 and '+base+'#L5.';
  assert.deepEqual((await worker.delegate(args)).sourceLines,[{file,line:4,text:''}]);
  citationAnswer=undefined;
  blankLast=false;
  aliasCalls=[['read_file',{file:base}],['read_file',{file:raw,line:4,column:5}],
    ['search_text',{file:raw,text:'outside'}],['read_file',{file:base,line:1}]];
  const unique=await worker.delegate({...args,publicDocs:[file]});
  assert.doesNotMatch(initialInstruction,/Omit line and column/);
  const [aliasRead,aliasColumn,aliasSearch,tooEarly]=JSON.parse(unique.answer);
  assert.equal(aliasRead,'3: class Example\n4: use --brief');
  assert.equal(JSON.parse(aliasColumn).text,'--brief');
  assert.equal(aliasSearch,'No matches');
  assert.match(tooEarly,/Invalid starting line/);
  aliasCalls=[['read_file',{file:raw}],['read_file',{file:base}],['read_file',{file:second}]];
  const [ambiguous,ambiguousBlob,exact]=JSON.parse((await worker.delegate(args)).answer);
  assert.match(ambiguous,/Include the exact supplied line fragment/);
  assert.equal(ambiguousBlob,ambiguous);
  assert.match(exact,/^2: revision/);
  await assert.rejects(worker.delegate({...args,publicDocs:[base+'#L4-L2']}),/Invalid document line range/);
  await assert.rejects(worker.delegate({...args,publicDocs:[base+'#L6']}),/exceeds source length/);
});
test('early GitHub passages fit the byte budget even when the changelog does not',async t=>{
  const worker=await import('../src/worker.mjs?fixture=large-changelog');
  const base='https://github.com/example/docs/blob/main/changes.md';
  const raw='https://raw.githubusercontent.com/example/docs/main/changes.md';
  const first=base+'#L1',third=raw+'#L3';
  let chunks,downloads=0,readTargets=[first,third];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(String(url)===raw) {
      downloads++;
      return new Response(new ReadableStream({
        start(controller) {
          for(const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        }
      }));
    }
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:JSON.stringify(messages.filter(m=>m.role==='tool').map(m=>m.content))}
      : {role:'assistant',tool_calls:readTargets.map((file,i)=>({id:String(i),type:'function',
          function:{name:'read_file',arguments:JSON.stringify({file})}}))};
    return Response.json({model,choices:[{message}]});
  });
  const run=publicDocs=>worker.delegate({task:'Compare the excerpts.',publicDocs,nativeFallback:false});
  chunks=[Buffer.from('one\r'),Buffer.from('\ntwo\rthree\n'),Buffer.alloc(600000,120)];
  assert.deepEqual(JSON.parse((await run([first,third])).answer),['1: one','3: three']);
  assert.equal(downloads,1);
  await assert.rejects(run([first,base]),/512 KiB/);
  const limit=512*1024;
  chunks=[Buffer.from('a'.repeat(limit-3)+'\nb\n'+'extra')];
  const second=base+'#L2';
  // The full second line including its terminator fits exactly at the byte limit.
  readTargets=[second];
  assert.deepEqual(JSON.parse((await run([first,second])).answer),['2: b']);
  chunks=[Buffer.from('a'.repeat(limit-2)+'\nb\n'+'extra')];
  await assert.rejects(run([first,second]),/512 KiB/);
});
test('file reads, overview and citations agree on physical lines at EOF',async t=>{
  const file='eof.txt';
  let expected, replies;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,messages}=JSON.parse(opts.body);
    const calls=[['overview',{file}],['read_file',{file}],['read_file',{file,line:expected.length+1}]];
    replies=messages.filter(m=>m.role==='tool').map(m=>m.content);
    const message=replies.length ? {role:'assistant',content:`Inspect ${file}:${expected.length||1} and ${file}:${expected.length+1}.`}
      : {role:'assistant',tool_calls:calls.map(([name,args],i)=>({id:String(i),type:'function',function:{name,arguments:JSON.stringify(args)}}))};
    return Response.json({model,choices:[{message}]});
  });
  for(const [text,lines] of [['',[]],['\n',['']],['a\n\n',['a','']],['a\r\nb\r\n',['a','b']],['a\rb',['a','b']],['a',['a']]]) {
    expected=lines;
    await writeFile(path.join(root,file),text);
    const result=await delegate({task:'Inspect line numbers',files:[file],onlyRoute:'groq'});
    assert.equal(result.status,'completed',JSON.stringify(result));
    assert.equal(JSON.parse(replies[0]).lines,lines.length);
    assert.equal(replies[1],lines.map((v,i)=>(i+1)+': '+v).join('\n'));
    assert.equal(replies[2],'');
    assert.deepEqual(result.sourceLines??[],lines.length?[{file,line:lines.length,text:lines.at(-1)}]:[]);
  }
});
test('retry deadlines handle HTTP dates, missing headers, invalid ranges and old receipts',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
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
    [503,new Date(now+90000).toUTCString(),90000],[503,'bad',30000]
  ];
  for(const [i,entry] of cases.entries()){
    [status,header]=entry;
    process.env.SIDEKICK_MEMORY=path.join(root,'retry-header-'+i);
    const worker=await import('../src/worker.mjs?fixture=retry-header-'+i);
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
    const worker=await import('../src/worker.mjs?missing='+now);
    const result=await worker.delegate(args);
    assert.equal(result.attempts[0].recheckMs,delay);
    assert.equal(Date.parse(result.retryAt),now+delay);
    assert.equal((await worker.delegate(args)).attempts[0].error,'cooldown');
    now+=delay+1;
  }
  const worker=await import('../src/worker.mjs?missing=recovery');
  missing=false;
  assert.equal((await worker.delegate(args)).status,'completed');
  missing=true;
  assert.equal((await worker.delegate(args)).attempts[0].recheckMs,120000);
});
test('an exact route never substitutes another worker or hands off to a native agent',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'exact-route-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('../src/worker.mjs?fixture=exact-route');
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    calls.push(JSON.parse(opts.body).model);
    return Response.json({}, {status:429,headers:{'retry-after':'60'}});
  });
  const args={task:'Check this route',onlyRoute:'groq',nativeFallback:true};
  const first=await worker.delegate(args);
  assert.equal(first.status,'unavailable');
  assert.equal(first.onlyRoute,'groq');
  assert.equal(first.attempts[0].reason,'rate_limited');
  const retry=await worker.delegate(args);
  assert.ok(retry.retryAt);
  assert.equal(retry.attempts[0].error,'cooldown');
  assert.deepEqual(calls,[worker.routes.find(r=>r.id==='groq').model]);
  await assert.rejects(worker.delegate({...args,onlyRoute:'missing'}),/Unknown onlyRoute/);
  await assert.rejects(worker.delegate({...args,prefer:'nemotron'}),/different routes/);
});
test('a free second opinion omits the earlier model throughout failover',async t=>{
  const worker=await import('../src/worker.mjs?fixture=second-opinion');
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
  const worker=await import('../src/worker.mjs?fixture=rejection');
  let code='tool_use_failed';
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    if(messages.at(-1).role==='tool') return Response.json({error:{code,message:'private fixture text'}},{status:400});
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
  code='unlisted_fixture_code';
  const unknown=(await worker.delegate(args)).attempts[0];
  assert.equal(unknown.providerCode,undefined);
  assert.equal(unknown.reason,'request_rejected');
  assert.equal(unknown.error,'Provider HTTP 400');
  assert.doesNotMatch(JSON.stringify([first,unknown]),/private fixture text|unlisted_fixture_code/);
  assert.doesNotMatch(await readFile(process.env.SIDEKICK_MEMORY,'utf8'),/private fixture text/);
});
test('an oversized input preserves retry timing for remaining limited models',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'context-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('../src/worker.mjs?fixture=context');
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
  const {annotateQuotaFreshness}=await import('../bin/history.mjs');
  const originalMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'quota-freshness-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=originalMemory;});
  const worker=await import('../src/worker.mjs?fixture=quota-freshness');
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
  const worker=await import('../src/worker.mjs?fixture=summary');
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
test('JSON validation reports an unsampled syntax error and physical JSONL record lines',async t=>{
  const previous=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'json-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previous;});
  const worker=await import('../src/worker.mjs?fixture=json-check');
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
    single:[winner]
  };
  const jobs=createJobs(async({name},{delegationId})=>({delegationId,name,status:'completed',answer:'ok',
    served:{provider:'mock',model:'winner-model'},switched:plans[name].length>1,attempts:plans[name]}));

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
  const worker=await import('../src/worker.mjs?fixture=docs');
  const source='https://github.com/example/docs/blob/main/guide.md';
  let downloads=0,oversized=false;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(String(url)==='https://api.github.com/repos/example/docs/readme'){
      const content=Buffer.from('Guide\nUse the --brief option.');
      assert.equal(opts.credentials,'omit');
      return Response.json({html_url:'https://github.com/example/docs/blob/trunk/docs/README.rst',
        encoding:'base64',size:content.length,content:content.toString('base64')});
    }
    if(String(url).startsWith('https://raw.githubusercontent.com/example/docs/'+'a'.repeat(40)+'/model.')){
      assert.equal(opts.credentials,'omit');
      assert.equal(opts.redirect,'error');
      return new Response('unrelated\nUse the --brief option.\nunrelated');
    }
    if(String(url)==='https://raw.githubusercontent.com/example/docs/main/guide.md'){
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
  for(const extension of ['py','rs','js','mjs','cjs','ts','tsx','jsx']) {
    const pinned=source.replace('main/guide.md','a'.repeat(40)+'/model.'+extension)+'#L2';
    const review=await worker.delegate({...args,publicDocs:[pinned]});
    assert.ok(review.answer.startsWith(pinned+':2:9 '));
  }
  await assert.rejects(worker.delegate({...args,publicDocs:[source.replace('guide.md','model.py')]}),/full commit SHA/);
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
  assert.equal(all.split('\n').length,30);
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
    const args={text:'error',file,reverse};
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
test('compact log receipts carry original records even when a worker misquotes a timestamp',async t=>{
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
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
test('a read-only worker can correct a bad first read but repeated misses release the route',async t=>{
  let recover=false, answerEarly=false, round=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    round++;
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
test('single-log prose citations distinguish the supplied filename from traceback source paths',async t=>{
  const file='prose/build.log';
  await mkdir(path.join(root,'prose'),{recursive:true});
  await writeFile(path.join(root,file),'start\nwrong\nthird\nlast');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages,model}=JSON.parse(opts.body);
    const message=messages.at(-1).role==='tool'
      ? {role:'assistant',content:'In build.log, line 3 was decisive. See "./prose/build.log" at line 4. Trace: test/foo.mjs line 1, "other/build.log", line 2. File "other/build.log" on line 2. Trace: **other/build.log**, line 1.'}
      : {role:'assistant',tool_calls:[{id:'r',type:'function',function:{name:'read_file',arguments:JSON.stringify({file})}}]};
    return Response.json({model,choices:[{message}]});
  });
  const result=await delegate({task:'Find the failure',files:[file],onlyRoute:'groq'});
  assert.deepEqual(result.sourceLines,[{file,line:3,text:'third'},{file,line:4,text:'last'}]);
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
test('a search position leads to consecutive reads deep inside a long line',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'column-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('../src/worker.mjs?fixture=columns');
  const file='generated.txt';
  await writeFile(path.join(root,file),'prefix\r\n'+'x'.repeat(15000)+'MARK'+'y'.repeat(1020)+'value=73');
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
  assert.equal(pages[0].column,15001);
  assert.equal(pages[0].text.length,1024);
  assert.equal(pages[1].column,16025);
  assert.equal(pages[1].nextColumn,null);
});
test('session usage retains observed Groq quota on 429 without inventing missing limits',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'quota-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('../src/worker.mjs?fixture=quota');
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
test('session usage includes failed answers, preserves partial counts and ignores replay',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'usage-memory');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('../src/worker.mjs?fixture=usage');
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
  assert.deepEqual(total,{responses:2,inputTokens:10,outputTokens:2,incompleteResponses:1});
  assert.equal(models.length,2);
  assert.equal(models[0].inputTokens,7);
  assert.equal(models[1].outputTokens,2);
});
test('editFile lets a worker inspect a helper but confines its proposals to the caller',async t=>{
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(root,'scoped-edit');
  t.after(()=>{process.env.SIDEKICK_MEMORY=previousMemory;});
  const worker=await import('../src/worker.mjs?fixture=scoped-edit');
  const files=['quota.cjs','text.cjs'];
  for(const file of files) await writeFile(path.join(root,file),await readFile(new URL('../demo/'+file,import.meta.url)));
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
  const worker=await import('../src/worker.mjs?fixture=edit');
  const file='retry.cjs';
  const source=await readFile(new URL('../demo/retry.cjs',import.meta.url),'utf8');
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
  const worker=await import('../src/worker.mjs?fixture=cancelled-usage');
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
  assert.deepEqual(jobs.session_usage().total,{responses:1,inputTokens:12,outputTokens:4,incompleteResponses:0});
});
test('parallel duplicate reads retain full evidence once and reply to each tool call',async t=>{
  const worker=await import('../src/worker.mjs?fixture=repeat-read');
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
  const worker=await import('../src/worker.mjs?fixture=follow-import');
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
  const worker=await import('../src/worker.mjs?fixture=vendor-fallback');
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
  const worker=await import('../src/worker.mjs?fixture=log-search');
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
  const worker=await import('../src/worker.mjs?fixture=bullet-citations');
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
  const visionWorker=await import('../src/worker.mjs?fixture=vision');
  const visionRoute=visionWorker.routes.find(r=>r.id==='groq-vision');
  await visionWorker.remember({model:visionRoute.id,capability:'tools',supported:false,source:visionRoute.source});
  const visual=await visionWorker.delegate({task:'Colors?',files:['panel.png']});
  assert.equal(visual.served.model,'qwen/qwen3.8-27b');
  assert.ok(requests.at(-1).body.messages[1].content[1].image_url.url.startsWith('data:image/png;base64,'));
  assert.equal(requests.at(-1).body.tools,undefined);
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

test('a turn deadline cancels the same worker across waits and request replays',async()=>{
  let starts=0;
  const jobs=createJobs(async(args,{signal,onAttempt})=>{
    starts++;
    onAttempt({route:'fixture'});
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    return {status:'completed',answer:'late'};
  });
  const args={task:'inspect',requestKey:'one',deadlineMs:50};
  for(const deadlineMs of [0,-1,1.5,'50',240001]) assert.throws(()=>jobs.spawn({...args,deadlineMs}),/deadlineMs/);
  const first=await jobs.delegate({...args,timeoutMs:0});
  assert.equal(first.status,'running');
  const result=await jobs.delegate(args);
  assert.equal(result.reasonCode,'deadline_exceeded');
  assert.equal(result.status,'cancelled');
  assert.deepEqual(result.attempts,[{route:'fixture'}]);
  assert.deepEqual(await jobs.wait(first),result);
  assert.deepEqual(await jobs.delegate(args),result);
  assert.equal(starts,1);
});

test('deadline progress follows one monotonic clock across polls and retries of the request',async t=>{
  let now=500,finish;
  t.mock.method(performance,'now',()=>now);
  const jobs=createJobs(async()=>new Promise(resolve=>{finish=resolve;}));
  const args={task:'inspect',requestKey:'progress',deadlineMs:2000};
  const first=jobs.spawn(args);
  assert.equal(first.remainingMs,2000);
  now+=600;
  assert.equal((await jobs.delegate({...args,timeoutMs:0})).remainingMs,1400);
  assert.equal((await jobs.wait_many({delegationIds:[first.delegationId],timeoutMs:0}))[0].remainingMs,1400);
  assert.equal(jobs.session_usage().activeWorkers[0].deadlineMs,2000);
  now+=1600;
  assert.equal(jobs.session_usage().activeWorkers[0].remainingMs,0);
  finish({status:'completed',answer:'ok'});
  assert.equal(Object.hasOwn(await jobs.wait(first),'remainingMs'),false);
  const next=jobs.spawn({task:'no deadline'});
  assert.equal(Object.hasOwn(next,'remainingMs'),false);
  assert.equal(Object.hasOwn(jobs.session_usage().activeWorkers[0],'deadlineMs'),false);
  await Promise.resolve();
  finish({status:'completed',answer:'ok'});
  await jobs.wait(next);
});

test('parallel jobs share load and an overlapping success preserves a provider cooldown', async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'sidekick-parallel-'));
  const previousMemory=process.env.SIDEKICK_MEMORY;
  process.env.SIDEKICK_MEMORY=path.join(dir,'events');
  const worker=await import('../src/worker.mjs?fixture=parallel');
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
  const worker=await import('../src/worker.mjs?fixture=reuse-model');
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
  const {applyFallbackPolicy,capabilityReport}=await import('../src/worker.mjs');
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
  const worker=await import('../src/worker.mjs?fixture=reviews');
  globalThis.fetch=async(url,opts)=>{
    const {model}=JSON.parse(opts.body);
    return Response.json({model,choices:[{message:{content:'fixture answer'}}]});
  };
  const task={task:'Answer this self-contained question'};
  const a=await worker.delegate({...task,prefer:'groq'});
  const b=await worker.delegate({...task,prefer:'groq-vision'});
  const review={delegationId:a.delegationId,turn:1,verdict:'incorrect'};
  // Concurrent host and CLI submissions can append equivalent events; one turn contributes one scored review.
  await Promise.all(Array.from({length:6},()=>worker.reviewAnswer(review)));
  await worker.reviewAnswer(review);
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
  const worker=await import('../src/worker.mjs?fixture=ovh-anonymous');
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
  const worker=await import('../src/worker.mjs?fixture=quality-memory');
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
  const worker = await import('../src/worker.mjs?fixture=discovered-summary-history');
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

test('catalog discovery checks all advertised prices across context tiers', async t => {
  const {advertisedFreeModels} = await import('../src/discovery.mjs');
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

test('numeric underflow cannot advertise free inference in either catalog', async t => {
  const listings = ['paid', 'free'].map(id => ({
    id, tool_call: true, cost: {input: id === 'paid' ? 'POSITIVE' : 'ZERO', output: 0}
  }));
  const raw = value => new Response(JSON.stringify(value)
    .replaceAll('"POSITIVE"', '1e-400').replaceAll('"ZERO"', '0e-400'));
  const route = (name, price) => ({id: 'fixture/' + name + ':free', supported_parameters: ['tools'],
    pricing: {prompt: price, completion: 0}});
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('models.dev')) return raw({lab: {id: 'lab', models: Object.fromEntries(listings.map(m => [m.id, m]))}});
    if (url.endsWith('/models')) return raw({data: [route('paid', 'POSITIVE'), route('free', 'ZERO'), route('fee', 0)]});
    const endpoint = route('endpoint', 0);
    endpoint.pricing.request = url.includes('/fee:free') ? 'POSITIVE' : 'ZERO';
    return raw({data: {endpoints: [endpoint]}});
  });
  const {advertisedFreeModels} = await import('../src/discovery.mjs');
  assert.deepEqual((await advertisedFreeModels()).models.map(m => m.model), ['free']);
  const gateway = await discoverOpenRouter();
  assert.equal(gateway.catalogCandidates, 2);
  assert.deepEqual(gateway.models.map(m => m.model), ['fixture/free:free']);
});

test('single-upstream coverage counts distinct named alternatives and separates unknowns', async () => {
  const {openRouterProviderCoverage} = await import('../src/discovery.mjs');
  const rows = [
    {model:'single', providers:['A', 'A']}, {model:'shared', providers:['B', 'A']},
    {model:'unattributed', providers:[]}, {model:'lowercase', providers:['a']}
  ];
  const report = openRouterProviderCoverage(rows);
  assert.deepEqual(report.withoutNamedProvider, ['unattributed']);
  for (const [provider, lost, remaining] of [['A', ['single'], 2], ['a', ['lowercase'], 2], ['B', [], 3]]) {
    assert.deepEqual(report.singleProviderOutages.find(row => row.provider === provider),
      {provider, losingLastNamedProvider:lost, retainingNamedProvider:remaining});
  }
  assert.deepEqual(openRouterProviderCoverage(rows.reverse()), report);
});

test('free endpoint limits stay paired with their provider and price', async t => {
  const model = {id:'fixture/shared:free', supported_parameters:['tools'], pricing:{prompt:'0',completion:'0'}};
  const endpoints = [
    {...model, provider_name:'B', context_length:16000, max_prompt_tokens:12000, max_completion_tokens:4000},
    {...model, provider_name:'A', context_length:32000, max_prompt_tokens:null, max_completion_tokens:8000},
    {...model, provider_name:'A', context_length:32000, max_prompt_tokens:-1, max_completion_tokens:'bad'},
    {...model, provider_name:'A', context_length:32000, max_prompt_tokens:0, max_completion_tokens:0},
    {...model, provider_name:'paid', pricing:{prompt:'1',completion:'0'}, max_completion_tokens:99999}
  ];
  t.mock.method(globalThis,'fetch',async url => Response.json({data:url.endsWith('/models') ? [model] : {endpoints}}));
  const expected = [
    {provider:'A',contextLength:32000,maxPromptTokens:null,maxCompletionTokens:null},
    {provider:'A',contextLength:32000,maxPromptTokens:null,maxCompletionTokens:8000},
    {provider:'A',contextLength:32000,maxPromptTokens:0,maxCompletionTokens:0},
    {provider:'B',contextLength:16000,maxPromptTokens:12000,maxCompletionTokens:4000}
  ];
  for (let i = 0; i < 2; i++) {
    assert.deepEqual((await discoverOpenRouter()).models[0].endpointLimits,expected);
    endpoints.reverse();
  }
});

test('cloud refresh reports provider changes and preserves the catalog on incomplete discovery', async t => {
  const {cp, mkdir, rm} = await import('node:fs/promises');
  const {pathToFileURL} = await import('node:url');
  const dir = await mkdtemp(path.join(tmpdir(), 'minions-refresh-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await mkdir(path.join(dir, 'scripts'));
  await mkdir(path.join(dir, 'src'));
  await mkdir(path.join(dir, 'docs'));
  for (const name of ['scripts/refresh-provider-catalog.mjs', 'src/discovery.mjs', 'routes.json', 'providers.json']) {
    await cp(new URL('../' + name, import.meta.url), path.join(dir, name));
  }
  const file = path.join(dir, 'docs/free-provider-catalog.json');
  const summary = path.join(dir, 'summary.md');
  const previous = process.env.GITHUB_STEP_SUMMARY;
  process.env.GITHUB_STEP_SUMMARY = summary;
  t.after(() => {
    if (previous === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = previous;
  });
  await writeFile(file, JSON.stringify({
    openRouterFreeEndpoints: [{model: 'fixture/test:free', providers: ['before-host']},
      {model: 'fixture/old:free', providers: ['steady']}],
    candidatesRequiringAccessVerification: {'before-candidate': {}, existing: {models: ['retired', 'unchanged']}}
  }));
  const listing = {pricing: {prompt: '0', completion: '0'}, supported_parameters: ['tools']};
  let endpointStatus = 200;
  let inputs = ['text','image'];
  let ceilings = [null, null, null];
  let modelContext = null;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'https://models.dev/api.json') {
      const listing = id => ({id, tool_call: true, cost: {input: 0, output: 0}});
      return Response.json({p: {id: 'after-candidate', models: {m: listing('model')}},
        existing: {id: 'existing', models: {m: listing('model'), u: listing('unchanged')}}});
    }
    if (url === 'https://openrouter.ai/api/v1/models') {
      return Response.json({data: [{id: 'fixture/test:free', ...listing, context_length:modelContext, architecture:{input_modalities:inputs}}]});
    }
    assert.equal(url, 'https://openrouter.ai/api/v1/models/fixture/test:free/endpoints');
    return Response.json({data: {endpoints: ['after-host', 'after-host', 'steady'].map(
      (provider_name, i) => ({provider_name, ...listing, max_completion_tokens:ceilings[i]})
    )}}, {status: endpointStatus});
  });
  const script = pathToFileURL(path.join(dir, 'scripts/refresh-provider-catalog.mjs')).href;
  await import(script + '?first');
  const first = await readFile(summary, 'utf8');
  for (const [action, name] of [['Added', 'after-host'], ['Removed', 'before-host'],
    ['Added', 'after-candidate'], ['Removed', 'before-candidate']]) {
    assert.ok(first.includes(action + ' (1)\n\n    ' + JSON.stringify(name) + '\n'));
  }
  const [providerChanges, modelChanges] = first.split('### OpenRouter model availability by host');
  assert.ok(!providerChanges.includes('steady'));
  assert.ok(modelChanges.includes('Added model/host pairs (2)\n\n    ["fixture/test:free","after-host"]\n    ["fixture/test:free","steady"]'));
  assert.ok(modelChanges.includes('Removed model/host pairs (2)\n\n    ["fixture/old:free","steady"]\n    ["fixture/test:free","before-host"]'));
  const candidates = first.split('### Candidate model listings requiring access verification')[1];
  assert.ok(candidates.includes('Added provider/model pairs (2)\n\n    ["after-candidate","model"]\n    ["existing","model"]'));
  assert.ok(candidates.includes('Removed provider/model pairs (1)\n\n    ["existing","retired"]'));
  assert.ok(!candidates.includes('unchanged'));
  assert.ok(first.includes('{"model":"fixture/test:free","before":null,"after":["image","text"]}'));
  const published = await readFile(file, 'utf8');
  assert.deepEqual(JSON.parse(published).openRouterFreeEndpoints[0].providers, ['after-host', 'steady']);
  await writeFile(summary, '');
  await import(script + '?unchanged');
  const unchanged = await readFile(summary, 'utf8');
  assert.equal(unchanged.match(/Added \(0\)/g)?.length, 2);
  assert.equal(unchanged.match(/Removed \(0\)/g)?.length, 2);
  assert.ok(unchanged.includes('Added model/host pairs (0)'));
  assert.ok(unchanged.includes('Removed model/host pairs (0)'));
  assert.ok(unchanged.includes('Added provider/model pairs (0)'));
  assert.ok(unchanged.includes('Removed provider/model pairs (0)'));
  assert.ok(unchanged.includes('Changed listings (0)'));
  endpointStatus = 503;
  await assert.rejects(import(script + '?incomplete'), /Incomplete OpenRouter endpoint lookup/);
  assert.equal(await readFile(file, 'utf8'), published);
  assert.equal(await readFile(summary, 'utf8'), unchanged);
  endpointStatus = 200;
  for (const [id, next, before, after] of [
    ['lost-image',['text'],['image','text'],['text']],
    ['unpublished',[],['text'],null],
    ['republished',['text','image'],null,['image','text']],
    ['same-inputs',['image','text','IMAGE'],['image','text'],['image','text']]
  ]) {
    inputs = next;
    await writeFile(summary, '');
    await import(script + '?' + id);
    const report = await readFile(summary, 'utf8');
    assert.ok(report.includes('Added model/host pairs (0)'));
    if (id === 'same-inputs') assert.ok(report.includes('Changed listings (0)'));
    else assert.ok(report.includes(JSON.stringify({model:'fixture/test:free',before,after})));
  }
  const refreshCapacity = async tag => {
    await writeFile(summary, '');
    await import(script + '?' + tag);
    return readFile(summary, 'utf8');
  };
  modelContext = 4096;
  ceilings = [256, 512, null];
  const changed = await refreshCapacity('published-caps');
  assert.ok(changed.includes('Capacity changes (2)'));
  assert.ok(changed.includes(JSON.stringify({model:'fixture/test:free',field:'modelContextLength',before:null,after:4096})));
  assert.ok(changed.includes(JSON.stringify({model:'fixture/test:free',provider:'after-host',
    before:[[null,null,null]],after:[[null,null,256],[null,null,512]]})));
  ceilings = [512, 256, null];
  assert.ok((await refreshCapacity('reordered-caps')).includes('Capacity changes (0)'));
  ceilings = [256, 256, null];
  const lost = await refreshCapacity('lost-offer');
  assert.ok(lost.includes('Capacity changes (1)'));
  assert.ok(lost.includes('"before":[[null,null,256],[null,null,512]],"after":[[null,null,256]]'));

});

test('OpenRouter budget distinguishes exact fits, missing limits and known shortfalls', async () => {
  const {assessOpenRouterBudget} = await import('../src/discovery.mjs');
  const endpoint = {provider: 'exact', contextLength: 10, maxPromptTokens: 8, maxCompletionTokens: 2};
  const image = {model: 'image', contextLength: 10, inputModalities: ['image'], endpointLimits: [
    endpoint, {...endpoint, provider: 'unpublished', maxPromptTokens: null},
    {...endpoint, provider: 'short', maxPromptTokens: null, contextLength: 9},
    {...endpoint, provider: 'zero', maxCompletionTokens: 0}
  ]};
  const models = [image, {...image, model: 'text', inputModalities: ['text']},
    {...image, model: 'no-modalities', inputModalities: [], endpointLimits: [endpoint]}];
  const report = assessOpenRouterBudget(models, 8, 2, 'image');
  assert.deepEqual(report.fits.map(row => row.provider), ['exact']);
  assert.deepEqual(report.unknown.map(row => [row.model, row.missing]), [
    ['image', ['maxPromptTokens']], ['no-modalities', ['inputModalities']]
  ]);
  assert.deepEqual(assessOpenRouterBudget(models, 9, 2, 'image').fits, []);
  const fallback = assessOpenRouterBudget([
    {...image, contextLength: 9, endpointLimits: [{...endpoint, provider:'too-small'}]},
    {...image, contextLength: null, endpointLimits: [endpoint, {...endpoint,provider:'maybe'}]},
    {...image, endpointLimits: [endpoint, endpoint, {...endpoint,provider:null}]}
  ], 8, 2, 'image');
  // For this fixed prompt, any one of the three published limits may bind first.
  for (const [modelContext, endpointContext, output, ceiling] of [
    [12, 15, 9, 4], [15, 13, 9, 5], [16, 17, 6, 6],
    [null, 15, null, 7], [null, null, 9, 9], [null, null, null, null],
  ]) {
    const sample = [{...image, contextLength:modelContext, endpointLimits:[
      {...endpoint, contextLength:endpointContext, maxCompletionTokens:output}
    ]}];
    const assess = reply => assessOpenRouterBudget(sample, 8, reply, 'image');
    const report = assess(1);
    const rows = modelContext == null ? report.unknown : report.fits;
    assert.equal(rows[0].replyCeiling, ceiling);
    if (ceiling != null) {
      const atLimit = assess(ceiling), overLimit = assess(ceiling + 1);
      assert.equal(atLimit.fits.length + atLimit.unknown.length, 1);
      assert.equal(overLimit.fits.length + overLimit.unknown.length, 0);
    }
  }
  for (const [modelContext, endpointContext, input, ceiling] of [
    [10, 12, 9, 8], [12, 9, 10, 7], [15, 12, 6, 6],
    [null, 13, null, 11], [null, null, 5, 5], [null, null, null, null],
  ]) {
    const sample = [{...image, contextLength:modelContext, endpointLimits:[
      {...endpoint, contextLength:endpointContext, maxPromptTokens:input}
    ]}];
    const assess = prompt => assessOpenRouterBudget(sample, prompt, 2, 'image');
    const report = assess(1);
    const [row] = [...report.fits, ...report.unknown];
    assert.equal(row.promptCeiling, ceiling);
    if (ceiling != null) {
      const atLimit = assess(ceiling), overLimit = assess(ceiling + 1);
      assert.equal(atLimit.fits.length + atLimit.unknown.length, 1);
      assert.equal(overLimit.fits.length + overLimit.unknown.length, 0);
    }
  }
  assert.deepEqual(fallback.fittingHosts, ['exact']);
  assert.deepEqual(fallback.possibleOnlyHosts, ['maybe']);
  assert.deepEqual(fallback.unknown.map(row => row.missing), [['modelContextLength'], ['modelContextLength']]);
  assert.ok(![...fallback.fits,...fallback.unknown].some(row => row.provider === 'too-small'));
});

test('block edits check every original line before returning a complete function', async t => {
  const worker=await import('../src/worker.mjs?fixture=block-edit');
  const file='block.cjs';
  const before='function twice(n) {\n  return n;\n}';
  const after='function twice(n) {\n  return n * 2;\n}';
  const original=before.replaceAll('\n','\r\n');
  await writeFile(path.join(root,file),original);
  let round=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,messages,tools}=JSON.parse(opts.body);
    assert.ok(tools.some(t=>t.function.name==='propose_block_edit'));
    assert.equal(JSON.parse(opts.body).max_tokens,round===0?1000:4096);
    if(round===2) assert.match(messages.at(-1).content,/Original block differs/);
    const args=round?{file,line:1,before:round===1?before.replace('return n','return x'):before,after}:{file};
    const name=round++?'propose_block_edit':'read_file';
    const call={id:String(round),type:'function',function:{name,arguments:JSON.stringify(args)}};
    return Response.json({model,choices:[{message:{role:'assistant',tool_calls:[call]}}]});
  });
  const result=await worker.delegate({task:'Implement twice',files:[file],editFile:file,proposeEdit:'block',onlyRoute:'groq'});
  assert.deepEqual(result.proposedEdit,{file,line:1,endLine:3,before,after});
  assert.equal(await readFile(path.join(root,file),'utf8'),original);
});

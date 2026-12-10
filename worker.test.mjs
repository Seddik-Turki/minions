import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
const dir=await mkdtemp(path.join(tmpdir(),'free-sidekick-'));
// Tests stub direct providers; keep the anonymous OVH route out of ranking.
process.env.SIDEKICK_OVH_ANONYMOUS='0';
// A real OpenCode install must not be used by tests.
process.env.SIDEKICK_OPENCODE_CLI='0';
test('MCP reports route changes before the final answer only when the caller requests progress',async()=>{
  const mock=path.join(dir,'progress-provider.mjs');
  await writeFile(mock,`globalThis.fetch=async(url,options)=>{
    if(url.includes('api.groq.com')) return Response.json({}, {status:429});
    const {model}=JSON.parse(options.body);
    return Response.json({model,choices:[{message:{role:'assistant',content:'done'}}]});
  };`);
  const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'delegate',
    arguments:{task:'Reply done',prefer:'groq',nativeFallback:false}}};
  function exchange(token) {
    const params={...request.params,_meta:{progressToken:token}};
    const input=JSON.stringify({...request,params})+'\n';
    const output=execFileSync(process.execPath,['--import',pathToFileURL(mock).href,fileURLToPath(new URL('./server.mjs',import.meta.url))],{
      input,encoding:'utf8',env:{...process.env,SIDEKICK_ROOT:dir,SIDEKICK_MEMORY:path.join(dir,'progress-'+String(token)),
        SIDEKICK_ROUTES:'',SIDEKICK_GROQ_FREE_KEY:'fixture',SIDEKICK_NVIDIA_FREE_KEY:'fixture',SIDEKICK_OPENROUTER_FREE_KEY:''}
    });
    return output.trim().split('\n').map(line=>JSON.parse(line));
  }
  const events=exchange(0);
  assert.deepEqual(events.slice(0,-1).map(e=>[e.method,e.params.progressToken,e.params.progress]),[
    ['notifications/progress',0,1],['notifications/progress',0,2]]);
  assert.match(events[0].params.message,/groq/);
  assert.match(events[1].params.message,/nvidia/);
  assert.equal(JSON.parse(events.at(-1).result.content[0].text).served.provider,'nvidia');
  assert.equal(exchange(undefined).length,1);
});
// This fixture exercises only its private gateway, regardless of the calling shell.
delete process.env.SIDEKICK_GROQ_FREE_KEY;
delete process.env.SIDEKICK_NVIDIA_FREE_KEY;
delete process.env.SIDEKICK_OPENROUTER_FREE_KEY;
Object.assign(process.env,{SIDEKICK_ROOT:dir,SIDEKICK_MEMORY:path.join(dir,'events'),SIDEKICK_ROUTES:'deepseek,cohere'});
const {delegate,catalog,routes,remember,listWorkspace}=await import('./worker.mjs');
test('workspace discovery returns eligible names and enforces the snapshot boundary',async()=>{
  for(const name of ['sample-visible.js','.sample-private','sample-private.key','secret.sample']) await writeFile(path.join(dir,name),'fixture');
  assert.deepEqual(await listWorkspace({query:'SAMPLE'}),{entries:[{path:'sample-visible.js',type:'file'}],truncated:false});
  await assert.rejects(listWorkspace({directory:'..'}),/outside permitted source scope/);
});
await writeFile(path.join(dir,'units.cjs'),'module.exports = 12345;');
test('429 falls through to a tool-using free worker, records its evidence and honors free-only fallback',async t=>{
  let paid=false, calls=0;
  const server=http.createServer(async(req,res)=>{
    const reply=(body,status=200,headers={})=>{res.writeHead(status,{'Content-Type':'application/json',...headers});res.end(JSON.stringify(body));};
    if(req.url==='/api/profiles')return reply(routes.map((r,i)=>({id:i,name:r.profile,routing_strategy:'priority',auto_include_new_models:false})));
    if(req.url==='/api/keys')return reply(routes.map(r=>({platform:r.platform,enabled:true,keyless:!paid})));
    if(req.url.startsWith('/api/profiles/')){const r=routes[Number(req.url.split('/')[3])];return reply([{model_id:r.model,platform:r.platform,enabled:true}]);}
    let data=''; for await(const part of req)data+=part;
    const input=JSON.parse(data);calls++;
    if(input.model==='auto:'+routes[0].profile)return reply({error:{code:'rate_limit_exceeded'}},429,{'retry-after':'60'});
    const first=input.messages.length===2;
    const m=first?{role:'assistant',content:null,tool_calls:[{id:'one',type:'function',function:{name:'check_js',arguments:'{"file":"units.cjs"}'}}]}:{role:'assistant',content:input.messages.at(-1).content};
    reply({choices:[{message:m}],usage:{prompt_tokens:5,completion_tokens:4}},200,{'X-Routed-Via':routes[1].platform+'/'+routes[1].model});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
  process.env.SIDEKICK_GATEWAY='http://127.0.0.1:'+server.address().port;
  const input={task:'Check the syntax.',files:['units.cjs']};
  const result=await delegate(input);
  assert.equal(result.answer,'Syntax check passed');
  assert.equal(calls,3);
  assert.equal(result.attempts[0].error,'Gateway HTTP 429');
  assert.equal(result.attempts[1].inputTokens,10);
  assert.deepEqual((await catalog())[1].observedTools,['check_js']);
  assert.equal((await delegate({...input,requires:['vision']})).status,'native_fallback');
  assert.equal((await delegate({...input,requires:['vision'],nativeFallback:false})).status,'unavailable');
  assert.equal(calls,3);
  await assert.rejects(delegate({...input,files:[path.resolve(dir,'units.cjs')]}),/relative/);
  await remember({model:'cohere',capability:'code',supported:false,source:routes[1].source});
  process.env.SIDEKICK_ROUTES='cohere';
  assert.equal((await delegate({...input,requires:['code']})).status,'native_fallback');
  await remember({model:'cohere',capability:'tools',supported:false,source:routes[1].source});
  for(const evidence of [{files:['units.cjs']},{terminalOutput:'captured output'},{publicDocs:['https://github.com/openai/codex']}]) {
    const mismatch=await delegate({task:'Read the evidence',onlyRoute:'cohere',requires:['text'],...evidence});
    assert.deepEqual(mismatch.missingCapabilities,['tools']);
    assert.deepEqual(mismatch.attempts,[]);
  }
  assert.equal(calls,3);
  await assert.rejects(remember({model:'cohere',capability:'vision',supported:true,source:'https://invalid.example/'}),/official/);
  paid=true;process.env.SIDEKICK_ROUTES='qwen';
  assert.match((await delegate(input)).attempts[0].error,/zero-cost/);
  assert.equal(calls,3);
});


test('probe proof requires a matching answer and a read from the worker that served it',async()=>{
  const {verifiedProbe,probeVerificationFailure}=await import('./worker.mjs');
  const proof=(provider,tools,extras={})=>({status:'completed',served:{provider,model:'example'},answer:'marker-42',
    attempts:[{platform:provider,model:'example',tools,...extras}]});
  for(const [provider,tools] of [['antigravity',['view_file']],['codex',['read_input']],['opencode',['glob','grep']],['groq',['search_text']]])
    assert.equal(verifiedProbe(proof(provider,tools),'marker-42'),true);
  for(const receipt of [proof('codex',[]),proof('groq',['overview']),proof('groq',['read_input']),proof('opencode',['read','bash']),
    proof('opencode',['read'],{unexpectedTools:true}),proof('codex',['read_input'],{model:'different'})])
    assert.equal(verifiedProbe(receipt,'marker-42'),false);
  assert.equal(verifiedProbe(proof('antigravity',['view_file']),'wrong-code'),false);
  const served=proof('groq',['read_file']);
  assert.equal(probeVerificationFailure(served,'marker-42'),null);
  for(const [answer,expected] of [[' marker-42 ',null],['other','probe_answer_mismatch'],
    ['marker-42 other','probe_answer_mismatch']])
    assert.equal(probeVerificationFailure({...served,answer},'marker-42',{exactAnswer:true}),expected);
  assert.equal(probeVerificationFailure({...served,served:{}},'marker-42',{exactAnswer:true}),'probe_serving_evidence_missing');
  assert.equal(probeVerificationFailure(served,'another-marker'),'probe_marker_mismatch');
  assert.equal(probeVerificationFailure(proof('groq',['overview']),'marker-42'),'probe_read_missing');
  assert.equal(probeVerificationFailure(proof('groq',['read_file','bash']),'marker-42'),'probe_unexpected_tool');
  assert.equal(probeVerificationFailure({...served,served:{}},'marker-42'),'probe_serving_evidence_missing');
  for(const [provider,model] of [[undefined,undefined],['groq',null],[' ', 'example'],[17,'example'],['groq','']]) {
    const receipt={...served,served:{provider,model},attempts:[{platform:provider,model,tools:['read_file']}]};
    assert.equal(verifiedProbe(receipt,'marker-42'),false);
  }
  for(const extras of [{requests:0},{reason:'rate_limited'},{error:'read failed'}])
    assert.equal(verifiedProbe(proof('groq',['read_file'],extras),'marker-42'),false);
  assert.equal(verifiedProbe({...served,attempts:{}},'marker-42'),false);
  for(const answer of ['marker-420','xmarker-42','marker-42-extra','marker-42_1',null,42])
    assert.equal(verifiedProbe({...served,answer},'marker-42'),false);
  assert.equal(verifiedProbe({...served,answer:'Read result: **marker-42**.'},'marker-42'),true);
});

test('account probe requires the full mission marker and its exact cited line',async()=>{
  const {verifiedMissionAnswer}=await import('./worker.mjs');
  for(const answer of ['marker-42 (mission.txt:2)', 'marker-42 **mission.txt:2**.', 'marker-42 【mission.txt:2】'])
    assert.equal(verifiedMissionAnswer(answer,'marker-42'),true);
  for(const answer of ['marker-420 mission.txt:2','marker-42 mission.txt:20','marker-42 submission.txt:2',
    'marker-42 other/mission.txt:2','marker-42 mission.txt:2.5',null])
    assert.equal(verifiedMissionAnswer(answer,'marker-42'),false);
});

test('workspace discovery pages every eligible report in the selected directory',async()=>{
  const {mkdir}=await import('node:fs/promises');
  const reports=path.join(dir,'reports');
  await mkdir(reports);
  const names=Array.from({length:203},(_,i)=>'lint-'+String(i).padStart(3,'0')+'.sarif');
  for(const name of [...names].reverse()) await writeFile(path.join(reports,name),'{}');
  for(const name of ['secret.lint.sarif','.lint.sarif','lint.txt']) await writeFile(path.join(reports,name),'{}');
  const args={directory:'reports',query:'.SARIF'};
  const first=await listWorkspace(args);
  const second=await listWorkspace({...args,after:first.nextAfter});
  const last=await listWorkspace({...args,after:second.nextAfter});
  assert.deepEqual([first,second,last].map(page=>[page.entries.length,page.truncated]),[[100,true],[100,true],[3,false]]);
  assert.equal(first.nextAfter,first.entries.at(-1).path);
  assert.equal(second.nextAfter,second.entries.at(-1).path);
  assert.equal(last.nextAfter,undefined);
  assert.deepEqual([...first.entries,...second.entries,...last.entries].map(entry=>entry.path),names.map(name=>'reports/'+name));
  await assert.rejects(listWorkspace({...args,after:1}),/cursor/);
});

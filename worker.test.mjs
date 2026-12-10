import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,writeFile,readFile} from 'node:fs/promises';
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
  const {verifiedProbe}=await import('./worker.mjs');
  const proof=(provider,tools,extras={})=>({status:'completed',served:{provider,model:'example'},answer:'marker-42',
    attempts:[{platform:provider,model:'example',tools,...extras}]});
  for(const [provider,tools] of [['antigravity',['view_file']],['codex',['read_input']],['opencode',['glob','grep']],['groq',['search_text']]])
    assert.equal(verifiedProbe(proof(provider,tools),'marker-42'),true);
  for(const receipt of [proof('codex',[]),proof('groq',['overview']),proof('groq',['read_input']),proof('opencode',['read','bash']),
    proof('opencode',['read'],{unexpectedTools:true}),proof('codex',['read_input'],{model:'different'})])
    assert.equal(verifiedProbe(receipt,'marker-42'),false);
  assert.equal(verifiedProbe(proof('antigravity',['view_file']),'wrong-code'),false);
});
test('a single short text fixture offers a full read before a sampled overview',async()=>{
  const mock=path.join(dir,'inspect-tool-menu.mjs');

  const log=path.join(dir,'tool-menu.json');
  await writeFile(mock,`import {writeFileSync} from 'node:fs';
    globalThis.fetch=async(url,options)=>{
      const body=JSON.parse(options.body);
      if(body.messages.length===2) writeFileSync(process.env.MENU_LOG,JSON.stringify(body.tools.map(t=>t.function)));
      const message=body.messages.length===2
        ? {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:JSON.stringify({file:process.env.MENU_FILE,line:1,column:1})}}]}
        : {role:'assistant',content:'checked'};
      if(body.messages.length>2) writeFileSync(process.env.MENU_LOG+'.read',body.messages.at(-1).content);
      return Response.json({model:body.model,choices:[{message}]});
    };`);
  for(const [fixture,lines] of [['tool-menu.txt',80],['tool-menu.md',80],['tool-menu.md',81]]){
    const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'delegate',
    arguments:{task:'Check the file',files:[fixture],onlyRoute:'groq',nativeFallback:false}}};

    await writeFile(path.join(dir,fixture),Array(lines).fill('x').join('\n'));
    execFileSync(process.execPath,['--import',pathToFileURL(mock).href,fileURLToPath(new URL('./server.mjs',import.meta.url))],{
      input:JSON.stringify(request)+'\n',env:{...process.env,MENU_LOG:log,MENU_FILE:fixture,SIDEKICK_ROOT:dir,SIDEKICK_ROUTES:'',SIDEKICK_MEMORY:path.join(dir,'menu-'+lines),
        SIDEKICK_GROQ_FREE_KEY:'fixture'}});
    const menu=JSON.parse(await readFile(log,'utf8'));
    if(lines===80) {
      assert.deepEqual(menu.map(tool=>tool.name),['read_file']);
      assert.deepEqual(Object.keys(menu[0].parameters.properties),['file']);
      assert.equal((await readFile(log+'.read','utf8')).split('\n').at(-1),'80: x');
    }
    else assert.ok(menu.some(tool=>tool.name==='overview'));
  }
});
test('overview of a file below 10k characters leaves room to verify an unsampled line',async()=>{
  const fixture='approval.md';
  const lines=Array(81).fill('Pending review.');
  lines[23]='Cobalt approved by Mira.';
  await writeFile(path.join(dir,fixture),lines.join('\n'));
  const mock=path.join(dir,'verify-overview.mjs');
  await writeFile(mock,`globalThis.fetch=async(url,options)=>{
    const {model,messages,tool_choice}=JSON.parse(options.body);
    const results=messages.filter(m=>m.role==='tool');
    let message;
    if(!results.length || (results.length===1 && tool_choice!=='none' && !messages[0].content.startsWith('Answer the parent question'))) {
      const name=results.length?'search_text':'overview';
      const args={file:'approval.md',...(results.length?{text:'Cobalt'}:{})};
      message={role:'assistant',tool_calls:[{id:name,type:'function',function:{name,arguments:JSON.stringify(args)}}]};
    } else {
      message={role:'assistant',content:results.at(-1).content.includes('Cobalt approved by Mira.')?'Mira, line 24':'No evidence'};
    }
    return Response.json({model,choices:[{message}]});
  };`);
  const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'delegate',arguments:{
    task:'Who approved Cobalt? Cite the line.',files:[fixture],onlyRoute:'nemotron',nativeFallback:false,compact:false}}};
  const output=execFileSync(process.execPath,['--import',pathToFileURL(mock).href,fileURLToPath(new URL('./server.mjs',import.meta.url))],{
    input:JSON.stringify(request)+'\n',encoding:'utf8',env:{...process.env,SIDEKICK_ROOT:dir,SIDEKICK_ROUTES:'',
      SIDEKICK_MEMORY:path.join(dir,'verify-overview'),SIDEKICK_NVIDIA_FREE_KEY:'fixture'}});
  const worker=JSON.parse(JSON.parse(output.trim()).result.content[0].text);
  assert.equal(worker.status,'completed',worker.reason);
  assert.equal(worker.answer,'Mira, line 24');
  assert.deepEqual(worker.attempts[0].tools,['overview','search_text']);
});

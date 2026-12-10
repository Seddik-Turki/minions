// Explicit live benchmark. Four non-persistent Claude Code turns consume host quota.
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const cli=fileURLToPath(new URL('../bin/free-sidekick.mjs',import.meta.url));
const cwd=mkdtempSync(path.join(tmpdir(),'minions-receipt-host-'));
const base='sidekick://guides/receipts/banking-worker-holdout.json';
const uris=[base,base+'/value/%2Fbatches%2F7%2Fstatus'];
const request=uris.map((uri,id)=>JSON.stringify({jsonrpc:'2.0',id,method:'resources/read',params:{uri}})).join('\n')+'\n';
const response=execFileSync(process.execPath,[cli,'serve','--workspace',cwd],{cwd,input:request,encoding:'utf8'});
const payloads=response.trim().split('\n').map(JSON.parse).sort((a,b)=>a.id-b.id).map(r=>r.result.contents[0].text);
const expected=JSON.parse(payloads[0]).batches[7].status;
assert.equal(JSON.parse(payloads[1]),expected);
const question='What is the recorded status of zero-based batch 7? The supplied JSON is either the receipt or the requested status field. Reply with the status word only.';
const discover=process.argv.includes('--discover');
const neutral=process.argv.includes('--neutral');
const openChoice=discover || neutral;
const note='A Minions receipt URI returns the full JSON. Append /outline for its size and top-level fields. Append /value/ and a percent-encoded JSON Pointer to read an individual field.';
const projects=neutral ? [0,1].map(()=>mkdtempSync(path.join(cwd,'project-'))) : [];
if(neutral) writeFileSync(path.join(projects[1],'CLAUDE.md'),note+'\n');
const throughMcp=openChoice || process.argv.includes('--mcp');
const discoveryQuestion='What is the recorded status of zero-based batch 7? Use MCP server minions. Reply with the status word only.';
const strategies=['Read the full receipt.', 'Start by reading the receipt URI with /outline appended. Then read the necessary value using /value/ followed by a percent-encoded JSON Pointer.'];
const lookup='What is the recorded status of zero-based batch 7? Read the supplied URI from MCP server minions. Reply with the status word only.';
const config=JSON.stringify({mcpServers:{minions:{command:process.execPath,args:[cli,'serve','--workspace',cwd]}}});
const runs=[];
const version=execFileSync('claude',['--version'],{encoding:'utf8'}).trim();
for(const index of [0,1,1,0]) {
  const arm=neutral ? ['plain','project-note'][index] : ['full','field'][index];
  const options=throughMcp
    ? ['--output-format','stream-json','--verbose','--mcp-config',config,'--tools','ReadMcpResourceTool,ToolSearch','--allowedTools','ReadMcpResourceTool,ToolSearch']
    : ['--output-format','json','--tools',''];
  const prompt=neutral ? discoveryQuestion+'\n'+base
    : discover ? discoveryQuestion+'\n'+strategies[index]+'\n'+base
    : throughMcp ? lookup+'\n\n'+uris[index] : question+'\n\n'+payloads[index];
  const call=spawnSync('claude',['-p','--model','claude-sonnet-5-5',
    '--no-session-persistence','--strict-mcp-config',...options],{
      cwd:neutral ? projects[index] : cwd,input:prompt,encoding:'utf8',timeout:180000,maxBuffer:4*1024*1024
    });
  if(call.error) throw call.error;
  if(call.status!==0) throw Error('Claude lookup failed, exit '+call.status+' after '+runs.length+' completed turns');
  const events=throughMcp ? call.stdout.trim().split('\n').map(JSON.parse) : [];
  const end=throughMcp ? events.find(e=>e.type==='result') : JSON.parse(call.stdout);
  const uses=events.flatMap(e=>e.type==='assistant' ? e.message.content.filter(x=>x.type==='tool_use') : []);
  const reads=uses.filter(u=>u.name==='ReadMcpResourceTool');
  if(throughMcp) {
    assert.ok(reads.length>0 && reads.every(u=>u.input.server==='minions'));
    if(!openChoice) assert.ok(reads.every(u=>u.input.uri===uris[index]));
    const replies=events.flatMap(e=>e.type==='user' && Array.isArray(e.message.content) ? e.message.content : []);
    if(!openChoice) assert.ok(reads.every(u=>replies.some(r=>r.tool_use_id===u.id && !r.is_error)));
    assert.ok(uses.every(u=>['ToolSearch','ReadMcpResourceTool'].includes(u.name)));
  }
  if(end.is_error || !end.usage) throw Error('No successful host usage');
  const u=end.usage;
  const measure={arm,bytes:Buffer.byteLength(payloads[index]),answer:end.result.trim(),
    turns:end.num_turns,input:u.input_tokens,cacheRead:u.cache_read_input_tokens,
    cacheWrite:u.cache_creation_input_tokens,output:u.output_tokens,
    model:Object.keys(end.modelUsage??{}),durationMs:end.duration_ms};
  assert.ok([measure.input,measure.cacheRead,measure.cacheWrite,measure.output].every(Number.isFinite));
  measure.totalInput=measure.input+measure.cacheRead+measure.cacheWrite;
  if(throughMcp) {
    measure.tools=uses.map(u=>u.name);
    measure.readUris=reads.map(u=>u.input.uri);
  }
  if(openChoice) {
    delete measure.bytes;
    const replies=events.flatMap(e=>e.type==='user' && Array.isArray(e.message.content) ? e.message.content : []);
    measure.successfulReads=reads.filter(u=>replies.some(r=>r.tool_use_id===u.id && !r.is_error)).map(u=>u.input.uri);
    if(discover) measure.followedStrategy=index===0 ? measure.successfulReads.includes(base)
      : measure.successfulReads[0]===base+'/outline' && measure.successfulReads.some(uri=>uri.startsWith(base+'/value/')) && !measure.readUris.includes(base);
  }
  runs.push(measure);
}
console.log(JSON.stringify({version,question:openChoice?discoveryQuestion:throughMcp?lookup:question,...(neutral?{note,startingUri:base}:discover?{strategies,startingUri:base}:{uris}),expected,runs},null,2));

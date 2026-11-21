import readline from 'node:readline';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {delegate,capabilityReport,remember,routes,applyFallbackPolicy,reviewAnswer} from './worker.mjs';
import {createJobs} from './jobs.mjs';
import {discoverOpenRouter} from './discovery.mjs';
const jobs=createJobs();
const resources=[
  {uri:'sidekick://session/usage',name:'Sidekick session usage and last observed quota',mimeType:'application/json'},
  {uri:'skill://free-sidekick/SKILL.md',name:'Free sidekick delegation guide',mimeType:'text/markdown'}
];
const compact={type:'boolean',description:'Omit detailed attempts on success. Retrieve them later with wait on the same ID.'};
const tools=[
  {name:'delegate',description:'Use proactively for independent source-file summaries, terminal diagnosis and screenshot questions. The worker chooses a capable free model and retries other eligible providers. Supply only files authorized for transmission to a free provider. Returns completed, native_fallback or unavailable.',inputSchema:{type:'object',required:['task'],properties:{
    compact,name:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,48}$',description:'Optional worker name for receipt correlation'}, task:{type:'string',maxLength:6000}, files:{type:'array',maxItems:20,items:{type:'string'},description:'For a question about a named local file, pass its workspace-relative path here. A filename in task alone gives the worker no file contents.'},
    images:{type:'array',maxItems:3,items:{type:'string'},description:'Relative PNG or JPEG paths. Selects a vision model automatically.'}, terminalOutput:{type:'string',maxLength:250000,description:'Raw captured terminal output. For long runs pass a log path in files.'},
    publicDocs:{type:'array',maxItems:3,items:{type:'string'},description:'Public GitHub repository URLs for READMEs or blob/raw URLs for text documents. Append #L10 or #L10-L15 to expose just those lines with original numbering. Use a commit URL for reproducible evidence.'},
    requestKey:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,96}$',description:'Choose a unique key once per assignment. Repeat it with the same arguments on a retry to reuse the original work in this MCP session.'},
    requires:{type:'array',items:{type:'string'},description:'Omit for publicDocs, source, screenshots and logs. The harness fetches publicDocs and supplies their text to the worker. Use web only when the task requires open-ended web discovery.'},
    proposeEdit:{type:'boolean',description:'Request one source-line replacement in the authorized files. In task, state the desired behavior and what must still work. Returns proposedEdit with file, line, before and after for parent review.'},
    editFile:{type:'string',description:'Optional single edit target for proposeEdit. Use a path listed in files. Other supplied files remain available for inspection.'},
    excludeModels:{type:'array',items:{type:'string'},description:'For a second opinion, exclude exact served.model IDs from earlier answers.'},
    prefer:{type:'string',enum:routes.map(r=>r.id)},onlyRoute:{type:'string',description:'Require an exact configured route ID or a discovered OpenRouter publisher/model:free ID with a direct key. Disables other routes and native fallback.'},nativeFallback:{type:'boolean',default:true}
  },additionalProperties:false}},
  {name:'remember_capability',description:'Save a sourced model capability observation. Negative notes filter future matches. Positive notes cannot enable tools absent from the harness.',inputSchema:{type:'object',required:['model','capability','supported','source'],properties:{model:{type:'string'},capability:{type:'string'},supported:{type:'boolean'},source:{type:'string'}}}},
  {name:'capabilities',description:'For provider counts, configured models and known cooldowns, request the summary. Full view includes capability sources, reviews and observed tool usage. Ready to try means enabled with no known cooldown.',inputSchema:{type:'object',properties:{view:{type:'string',enum:['summary','full'],default:'full'}},additionalProperties:false}}
];
const handle={type:'string',description:'ID returned by delegate or spawn'};
tools.push(
  {name:'discover_openrouter',description:'Look up explicit free model variants with tool support and zero listed inference prices at OpenRouter endpoints. Returns published metadata and matching route IDs. No key or inference call needed.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'session_usage',description:'Show worker token usage for this MCP process and the latest observed Groq tokens-per-minute and requests-per-day quota headers by model, with timestamps.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'review_answer',description:'Record an independently checked answer as accepted or incorrect. Identify its delegation and turn. A revised verdict replaces the earlier one in route scoring.',inputSchema:{type:'object',required:['delegationId','turn','verdict'],additionalProperties:false,properties:{delegationId:handle,turn:{type:'integer',minimum:1},verdict:{type:'string',enum:['accepted','incorrect']}}}},
  {name:'spawn',description:'Start an independent free worker and return its ID immediately. Use for parallel work while the parent continues.',inputSchema:tools[0].inputSchema},
  {name:'wait',description:'Get a worker result or progress. timeoutMs 0 polls the active provider and model plus completed route attempts.',inputSchema:{type:'object',required:['delegationId'],properties:{compact,delegationId:handle,timeoutMs:{type:'integer',minimum:0,maximum:60000}}}},
  {name:'wait_many',description:'Wait for any of up to eight parallel workers to finish. Returns every requested status in input order. Pass only still-running IDs on the next wait. timeoutMs 0 polls immediately.',inputSchema:{type:'object',required:['delegationIds'],additionalProperties:false,properties:{compact,delegationIds:{type:'array',items:handle,minItems:1,maxItems:8,uniqueItems:true},timeoutMs:{type:'integer',minimum:0,maximum:60000}}}},
  {name:'follow_up',description:'Ask a related question within the original file and cost scope. The worker sees the previous answer and proposed edit. Defaults to an explanation. Set proposeEdit to request a replacement line this turn.',inputSchema:{type:'object',required:['delegationId','afterTurn','task'],additionalProperties:false,properties:{delegationId:handle,afterTurn:{type:'integer',minimum:1},task:{type:'string',minLength:1,maxLength:6000},proposeEdit:tools[0].inputSchema.properties.proposeEdit}}},
  {name:'cancel',description:'Stop a worker by ID.',inputSchema:{type:'object',required:['delegationId'],properties:{delegationId:handle,turn:{type:'integer',minimum:1}}}}
);
async function respond(msg){
  if(msg.id===undefined) return;
  let result;
  switch(msg.method){
    case 'initialize': result={protocolVersion:['2025-11-25','2025-06-18','2025-03-26','2024-11-05'].includes(msg.params.protocolVersion)?msg.params.protocolVersion:'2025-06-18',instructions:'Use delegate for independent file, image and terminal investigations. Send narrow tasks and relative input paths. Use follow_up with the returned ID and turn for a related question. Inspect attempts for provider failures. capabilities exposes per-task completion history.',capabilities:{tools:{},resources:{}},serverInfo:{name:'free-sidekick',version:'0.2.0'}};break;
    case 'ping':result={};break;
    case 'resources/list':result={resources};break;
    case 'resources/templates/list':result={resourceTemplates:[]};break;
    case 'resources/read':{
      const resource=resources.find(r=>r.uri===msg.params?.uri);
      if(!resource) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown resource'}};
      const text=resource.uri==='sidekick://session/usage' ? JSON.stringify(jobs.session_usage())
        : await readFile(new URL('./skills/free-sidekick/SKILL.md',import.meta.url),'utf8');
      result={contents:[{uri:resource.uri,mimeType:resource.mimeType,text}]};
      break;
    }
    case 'tools/list':result={tools};break;
    case 'tools/call':{
      try{
        let value;
        if(msg.params.name==='delegate') value=await jobs.delegate(msg.params.arguments);
        else if(msg.params.name==='wait_many') value={workers:await Promise.all((await jobs.wait_many(msg.params.arguments)).map(applyFallbackPolicy))};
        else if(['spawn','follow_up','wait','cancel','session_usage'].includes(msg.params.name)) value=await jobs[msg.params.name](msg.params.arguments);
        else if(msg.params.name==='remember_capability') value=await remember(msg.params.arguments);
        else if(msg.params.name==='review_answer') value=await reviewAnswer(msg.params.arguments);
        else if(msg.params.name==='capabilities') value=await capabilityReport(msg.params.arguments);
        else if(msg.params.name==='discover_openrouter') value=await discoverOpenRouter();
        else throw Error('Unknown tool');
        result={content:[{type:'text',text:JSON.stringify(await applyFallbackPolicy(value))}]};
      }catch(e){result={isError:true,content:[{type:'text',text:e.message}]};}
      break;
    }
    default:return {jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'Method not found'}};
  }
  return {jsonrpc:'2.0',id:msg.id,result};
}
async function runProbe(onlyRoute) {
  const code=randomUUID();
  const result=await delegate({task:'Read the terminal capture and return the verification code exactly.',
    terminalOutput:'Worker verification code: '+code,nativeFallback:false,onlyRoute});
  const verified=result.status==='completed' && result.answer.includes(code) && result.attempts.at(-1)?.tools.includes('read_file');
  const review=result.status==='completed'
    ? await reviewAnswer({delegationId:result.delegationId,turn:1,verdict:verified?'accepted':'incorrect'})
    : null;
  console.log(JSON.stringify({...result,...(onlyRoute?{onlyRoute}:{}),verified,review}));
  if(!verified) process.exitCode=1;
}
if(process.argv[2]==='--probe-openrouter'){
  try {
    const model=process.argv[3];
    if(!model?.endsWith(':free')) throw Error('Supply an exact OpenRouter :free model ID');
    await runProbe(model);
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
  }
}else if(process.argv[2]==='--probe'){
  await runProbe(process.argv[3]);
}else{
  readline.createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',async line=>{
    try{const response=await respond(JSON.parse(line));if(response) console.log(JSON.stringify(response));}
    catch{console.log(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}}));}
  });
}




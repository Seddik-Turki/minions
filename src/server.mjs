import {formatUsage,usageSummary} from './usage.mjs';
import readline from 'node:readline';
import {randomUUID} from 'node:crypto';
import {readFile,realpath,writeFile,unlink} from 'node:fs/promises';
import path from 'node:path';
import {delegate,verifiedProbe,capabilityReport,remember,routes,applyFallbackPolicy,reviewAnswer,listWorkspace,modelRoster,catalog} from './worker.mjs';
import {listCaptures,validCaptureId} from '../bin/capture-output.mjs';
import {isLocalRuntime,localRuntimeIds} from './local-runtimes.mjs';
import {createJobs} from './jobs.mjs';
import {refuseShare,resolveWorkspace} from './workspace.mjs';
import {discoverOpenRouter,assessOpenRouterBudget,providerSummary,providerDossier,validProviderId,savedProviderChanges} from './discovery.mjs';
import {discoverDocs} from './public-docs.mjs';
const resultsDir=process.env.SIDEKICK_FCC_RESULTS;
const jobs=createJobs(delegate,resultsDir ? (await import('../bin/free-parent.mjs')).saveResults(resultsDir) : undefined);
let notifySink=message=>process.stdout.write(JSON.stringify(message)+'\n');
const {version}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const resources=[
  {uri:'sidekick://providers/free/vision',name:'Hosted candidates advertising image input, tool calling and zero listed prices; account access unverified',mimeType:'application/json'},
  {uri:'sidekick://providers/free',name:'Zero-price model listings grouped by access requirements; refreshed daily on read',mimeType:'application/json'},
  {uri:'sidekick://providers/changes',name:'What the last saved catalog refresh added, removed or changed; read from the saved snapshot, never refreshed',mimeType:'application/json'},
  {uri:'sidekick://workspace/captures',name:'Recent retained stdout and stderr capture paths in this workspace',mimeType:'application/json'},
  {uri:'sidekick://session/capabilities',name:'Enabled workers, supported tasks and recent performance by task',mimeType:'application/json'},
  {uri:'sidekick://usage/summary',name:'Local worker usage and estimated capture token equivalents',mimeType:'application/json'},
  {uri:'sidekick://session/usage',name:'Sidekick session usage and last observed quota',mimeType:'application/json'},
  {uri:'skill://sidekick-usage/SKILL.md',name:'Minions usage dashboard guide',mimeType:'text/markdown'},
  {uri:'skill://free-sidekick/SKILL.md',name:'Free sidekick delegation guide',mimeType:'text/markdown'},
  {uri:'skill://free-sidekick/MODELS.md',name:'Free model capabilities and provider policies',mimeType:'text/markdown'},
  {uri:'skill://free-sidekick/REFERENCE.md',name:'Free sidekick reference: inputs, receipts, status codes',mimeType:'text/markdown'}
];
// Read-only provider dossier, the same JSON as free-sidekick providers inspect <id>. Discovered through
// resources/templates/list rather than tools/list, so the tool surface stays lean.
const captureBeforePrefix='sidekick://workspace/captures/before/';
const inspectPrefix='sidekick://providers/inspect/';
// The last saved comparison, from disk only (no refresh, no request). The local snapshot path is left out.
// comparison: no_snapshot (nothing saved yet), baseline (first refresh, nothing earlier to compare),
// unknown (saved before change tracking, so a missing list is not zero), or compared (empty lists mean no change).
async function savedChangesResource() {
  const saved=await savedProviderChanges();
  if(!saved) return {available:false,comparison:'no_snapshot',
    reason:'No readable saved provider catalog. Run free-sidekick providers refresh (a public catalog request) to create one.'};
  const age=Date.now()-Date.parse(saved.observedAt);
  const lists={added:saved.added,removed:saved.removed,changed:saved.changed};
  const complete=Object.values(lists).every(Array.isArray);
  const baseline=saved.previousObservedAt===null;
  return {available:true,comparison:baseline?'baseline':complete?'compared':'unknown',source:saved.source,observedAt:saved.observedAt,
    ...(Object.hasOwn(saved,'previousObservedAt')?{previousObservedAt:saved.previousObservedAt}:{}),
    stale:!(age>=0 && age<86400000),
    counts:Object.fromEntries(Object.entries(lists).map(([k,v])=>[k,Array.isArray(v)?v.length:null])),
    ...lists,
    ...(complete?{}:{note:'This snapshot was saved before every comparison was recorded; null means unknown, not zero. The next refresh records a full comparison.'})};
}
const usagePanelPrefix='sidekick://usage/panel/';
const resourceTemplates=[
  {uriTemplate:inspectPrefix+'{id}',name:'provider-dossier',title:'Provider dossier',
    description:'Public facts for one provider ID: curated signup and selectable routes, public catalog listings (marked stale when old), and research still needed. Read-only: reads no keys, runs no inference, enables nothing.',
    mimeType:'application/json'},
  {uriTemplate:captureBeforePrefix+'{id}',name:'older-captures',title:'Older workspace captures',
    description:'Read the next page using the last capture ID from the previous page.',mimeType:'application/json'},
  {uriTemplate:usagePanelPrefix+'{period}',name:'usage-panel',title:'Minions usage dashboard',
    description:'CLI panel for session, today, 7d, 30d, or all.',mimeType:'text/plain'}
];
const compact={type:'boolean',description:'Set false for full attempts, tool use and token counts.'};
const deadlineMs={type:'integer',minimum:1,maximum:240000,description:'Cancel this worker turn after this many ms.'};
const initialWait={type:'integer',minimum:0,maximum:60000,description:'Initial wait in ms. Collect a running worker with wait_many.'};
const nativeFallback={type:'boolean',default:true,description:'Set false to disable native handoff for this assignment.'};
const onlyRoute={type:'string',description:'Pin a route ID from the model list (e.g. oc-nemotron) or OpenRouter publisher/model:free when the user names a model, provider or keyless route. ID local means any connected local runtime; it never reaches a hosted provider.'};
const workspace={type:'string',description:'Your Git worktree path, if not the main checkout.'};
const workspaceCheck = {name:'verify_workspace',description:'Verify a worker read in this project.',inputSchema:{type:'object',required:['workspace'],additionalProperties:false,properties:{workspace:{type:'string',description:'Absolute project directory.'},local:{type:'boolean'},runtime:{type:'string',enum:localRuntimeIds}}}};
async function verifyWorkspace(args) {
  if (!args || typeof args.workspace !== 'string' || !path.isAbsolute(args.workspace) ||
      Object.keys(args).some(key => !['workspace','local','runtime'].includes(key)) ||
      (args.local !== undefined && typeof args.local !== 'boolean'))
    throw Error('Supply an absolute workspace path and optional local boolean.');
  if (args.runtime !== undefined && (!isLocalRuntime(args.runtime) || args.local === false))
    throw Error('Choose a supported local runtime and omit local:false.');
  const route = args.runtime ?? (args.local ? 'local' : undefined);
  const boundWorkspace = await realpath(process.env.SIDEKICK_ROOT ?? process.cwd());
  refuseShare(args.workspace,boundWorkspace);
  const requestedWorkspace = await realpath(args.workspace);
  const resolved = await resolveWorkspace(requestedWorkspace).catch(() => null);
  // A server registered for a subfolder keeps that scope, so it does not serve the whole requested folder.
  if (resolved?.root !== requestedWorkspace)
    return {sessionDelegation:'unverified', reason:'workspace_mismatch', boundWorkspace, requestedWorkspace,
      workspace:boundWorkspace, expected:requestedWorkspace};
  const {root} = resolved;
  const file = 'minions-session-' + randomUUID() + '.txt';
  const marker = randomUUID();
  const target = path.join(root,file);
  await writeFile(target,'Minions workspace check\n' + marker + '\n',{flag:'wx',mode:0o600});
  try {
    const result = await jobs.delegate({compact:false,task:'Read the file and return the exact text on line 2 with a filename:2 citation.',
      files:[file], workspace:root, nativeFallback:false, ...(route ? {onlyRoute:route} : {})});
    const last = result.attempts?.at(-1);
    const matchingRuntime = !route || result.attempts?.every(attempt =>
      route === 'local' ? isLocalRuntime(attempt.platform) : attempt.platform === route);
    if (!matchingRuntime || !verifiedProbe(result,marker) || last.delegationId !== result.delegationId || result.turn !== 1 || last.turn !== result.turn ||
        !(last.requests > 0) || last.error || !result.sourceLines?.some(row => row.file === file && row.line === 2 && row.text === marker))
      return {sessionDelegation:'unverified',workspace:root,reason:result.reasonCode ?? 'worker_read_unverified'};
    return {sessionDelegation:'verified',workspace:root,delegationId:result.delegationId,served:result.served,file,line:2};
  } finally {
    await unlink(target);
  }
}
const tools=[
  {name:'delegate',description:'Minions worker delegation. For a request to use Minions locally, set onlyRoute to local. Assign implementation, testing, design or review. Use proposeEdit: "block" for a source-checked function or test proposal. The worker picks a fitting free model, reads the inputs with its own tools and retries other free providers. Answer small files already in context yourself. Supply only files authorized for transmission to a free provider. Returns completed, native_fallback or unavailable.',inputSchema:{type:'object',required:['task'],properties:{
    workspace,compact,deadlineMs,timeoutMs:initialWait,name:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,48}$',description:'Optional worker name for receipt correlation'}, task:{type:'string',maxLength:6000}, files:{type:'array',maxItems:20,items:{type:'string'},description:'For a question about a named local file, pass its workspace-relative path here. A filename in task alone gives the worker no file contents.'},
    images:{type:'array',maxItems:3,items:{type:'string'},description:'Relative PNG or JPEG paths. Selects a vision model automatically.'}, terminalOutput:{type:'string',maxLength:250000,description:'Raw captured terminal output. For long runs pass a log path in files.'},
    publicDocs:{type:'array',maxItems:3,items:{type:'string'},description:'Public GitHub repository URLs for READMEs or blob/raw URLs for text documents. Append #L10 or #L10-L15 to expose just those lines with original numbering. Use a commit URL for reproducible evidence.'},
    requestKey:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,96}$',description:'Choose a unique key once per assignment. Repeat it with the same arguments on a retry to reuse the original work in this MCP session.'},
    requires:{type:'array',items:{type:'string'},description:'Omit for publicDocs, source, screenshots and logs. The harness fetches publicDocs and supplies their text to the worker. Use web only when the task requires open-ended web discovery.'},
    proposeEdit:{anyOf:[{type:'boolean'},{type:'string',enum:['block']}],description:'Use "block" to implement a function or tests in an existing file, true for one line. Returns a source-checked proposedEdit for lead review. Does not write files.'},
    editFile:{type:'string',description:'Optional single edit target for proposeEdit. Use a path listed in files. Other supplied files remain available for inspection.'},
    excludeModels:{type:'array',items:{type:'string'},description:'For a second opinion, exclude exact served.model IDs from earlier answers.'},
    prefer:{type:'string',enum:routes.map(r=>r.id),description:'Try first. After a timeout or rate limit, prefer another eligible free provider. Use onlyRoute to prevent switching.'},onlyRoute,nativeFallback,confidential:{type:'boolean',description:'Set for private or proprietary inputs. Uses only providers documented not to train on free-tier inputs; fewer models qualify.'}
  },additionalProperties:false}},
  {name:'remember_capability',description:'Save a sourced model capability observation. Negative notes filter future matches. Positive notes cannot enable tools absent from the harness.',inputSchema:{type:'object',required:['model','capability','supported','source'],properties:{model:{type:'string'},capability:{type:'string'},supported:{type:'boolean'},source:{type:'string'}}}},
  {name:'capabilities',description:'For provider counts, configured models, cooldowns and observed performance by task, request the summary. Full view includes capability sources, reviews and observed tool usage. Ready to try means enabled with no known cooldown.',inputSchema:{type:'object',properties:{view:{type:'string',enum:['summary','full'],default:'full'}},additionalProperties:false}}
];
const handle={type:'string',description:'ID returned by delegate or spawn'};
tools.push(
  {name:'list_workspace',description:'List immediate filenames and subdirectories locally, optionally filtering by a filename substring. Pass selected authorized paths to delegate in files. Returns at most 100 entries.',inputSchema:{type:'object',additionalProperties:false,properties:{workspace,directory:{type:'string',default:'.'},query:{type:'string',maxLength:200}}}},
  {name:'discover_docs',description:'Find readable document paths in one public GitHub repository. All space-separated query terms must appear in the path. Pass returned commit URLs to delegate in publicDocs.',inputSchema:{type:'object',required:['repository'],additionalProperties:false,properties:{repository:{type:'string'},query:{type:'string',maxLength:200},limit:{type:'integer',minimum:1,maximum:10,default:3}}}},
  {name:'discover_openrouter',description:'Look up explicit free model variants with tool support and zero listed inference prices at OpenRouter endpoints. Returns published metadata and matching route IDs. No key or inference call needed.',inputSchema:{type:'object',properties:{
    vision:{type:'boolean',description:'Only include models that advertise image input.'},
    promptTokens:{type:'integer',minimum:0,description:'Expected prompt tokens. Supply with completionTokens for an endpoint budget report.'},
    completionTokens:{type:'integer',minimum:0,description:'Tokens reserved for the reply.'}
  },additionalProperties:false}},
  {name:'session_usage',description:'List active workers and their current routes, worker tokens for this MCP process, and the latest observed Groq daily request and per-minute token quotas by model.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'review_answer',description:'Record an independently checked answer as accepted or incorrect. Identify its delegation and turn. A revised verdict replaces the earlier one in route scoring.',inputSchema:{type:'object',required:['delegationId','turn','verdict'],additionalProperties:false,properties:{delegationId:handle,turn:{type:'integer',minimum:1},verdict:{type:'string',enum:['accepted','incorrect']}}}},
  {name:'spawn',description:'Start an independent free worker and return its ID immediately. Use for parallel work while the parent continues.',inputSchema:tools[0].inputSchema},
  {name:'wait',description:'Get the latest result or progress. Pass turn to retrieve that exact retained result, including full attempts after a follow-up. timeoutMs 0 polls immediately.',inputSchema:{type:'object',required:['delegationId'],properties:{compact,delegationId:handle,turn:{type:'integer',minimum:1},timeoutMs:{type:'integer',minimum:0,maximum:60000}}}},
  {name:'wait_many',description:'Wait for any of up to eight parallel workers to finish. Returns every requested status in input order. Pass only still-running IDs on the next wait. timeoutMs 0 polls immediately.',inputSchema:{type:'object',required:['delegationIds'],additionalProperties:false,properties:{compact,delegationIds:{type:'array',items:handle,minItems:1,maxItems:8,uniqueItems:true},timeoutMs:{type:'integer',minimum:0,maximum:60000}}}},
  {name:'follow_up',description:'Ask a related question within the original file and cost scope. The worker sees the previous answer and proposed edit. Defaults to an explanation. Set proposeEdit to true for a line or block for a function or test.',inputSchema:{type:'object',required:['delegationId','afterTurn','task'],additionalProperties:false,properties:{delegationId:handle,afterTurn:{type:'integer',minimum:1},task:{type:'string',minLength:1,maxLength:6000},proposeEdit:tools[0].inputSchema.properties.proposeEdit,reuseModel:{type:'boolean',description:'Prefer the provider and model that answered the previous turn, including after failover. Original exact-route and cost restrictions still apply.'},compact}}},
  {name:'cancel',description:'Stop a worker by ID.',inputSchema:{type:'object',required:['delegationId'],properties:{delegationId:handle,turn:{type:'integer',minimum:1}}}}
);
// Hosts resend every tool definition on every model request, so the default surface is small:
// Compact tool schemas by default; SIDEKICK_TOOLS=full exposes the extended surface.
// Hidden tools still work when called by name.
const files={type:'array',items:{type:'string'},maxItems:20,description:"Workspace-relative paths, or Claude's tool-results path."};
const id={type:'string'};
const leanTools=[
  {name:'delegate',inputSchema:{type:'object',required:['task'],additionalProperties:false,properties:{
    task:{type:'string',maxLength:6000,description:'Assignment.'},files,workspace,compact,deadlineMs,timeoutMs:initialWait,
    terminalOutput:{type:'string',maxLength:250000,description:'Capture.'},
    images:{type:'array',items:{type:'string'},maxItems:3,description:'PNG/JPEG paths.'},
    publicDocs:{type:'array',items:{type:'string'},maxItems:3,description:'Public GitHub doc URLs (#L10-L20 for a passage).'},
    background:{type:'boolean',description:'Collect with wait_many.'},
    prefer:{type:'string',description:'Try first, other providers may take over.'},onlyRoute,nativeFallback,
    confidential:{type:'boolean',description:'Private code: only providers that do not train on inputs.'},
    proposeEdit:{anyOf:[{type:'boolean'},{enum:['block'],type:'string'}]},editFile:{type:'string'},
    requestKey:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,96}$',description:'Unique per assignment; replay safely.'}}}},
  {name:'wait_many',description:'Collect workers.',inputSchema:{type:'object',required:['delegationIds'],additionalProperties:false,properties:{
    delegationIds:{type:'array',items:id,minItems:1,maxItems:8,uniqueItems:true},timeoutMs:{type:'integer',minimum:0,maximum:60000},compact}}},
  {name:'follow_up',description:'Continue an assignment.',inputSchema:{type:'object',required:['delegationId','afterTurn','task'],additionalProperties:false,properties:{
    delegationId:id,afterTurn:{type:'integer',minimum:1},task:{type:'string',minLength:1,maxLength:6000},proposeEdit:{anyOf:[{type:'boolean'},{enum:['block'],type:'string'}]},compact}}},
  {name:'review_answer',description:'Score a checked answer.',inputSchema:{type:'object',required:['delegationId','turn','verdict'],additionalProperties:false,properties:{
    delegationId:id,turn:{type:'integer',minimum:1},verdict:{type:'string',enum:['accepted','incorrect']}}}}
];
tools.push(workspaceCheck);
leanTools.push(workspaceCheck);
const lean=process.env.SIDEKICK_TOOLS!=='full';
async function respond(msg){
  if(msg.id===undefined) return;
  if(lean && msg.method==='tools/call' && msg.params?.arguments) {
    const args=msg.params.arguments;
    // Lean surface: compact receipts by default, and delegate+background stands in for spawn.
    if(['delegate','wait_many','follow_up','spawn','wait'].includes(msg.params.name) && args.compact===undefined) args.compact=true;
    if(msg.params.name==='delegate' && args.background) { delete args.background; msg.params.name='spawn'; }
    else if(msg.params.name==='delegate') delete args.background;
  }
  let result;
  switch(msg.method){
    case 'initialize': result={protocolVersion:['2025-11-25','2025-06-18','2025-03-26','2024-11-05'].includes(msg.params.protocolVersion)?msg.params.protocolVersion:'2025-06-18',instructions:'Minions provides the free-sidekick delegate tool. For local-only requests, set onlyRoute to local. Use delegate for independent file, image and terminal investigations. Send narrow tasks and relative input paths. Use follow_up with the returned ID and turn for a related question. Inspect attempts for provider failures. Read sidekick://session/capabilities for per-task performance history.',capabilities:{tools:{},resources:{}},serverInfo:{name:'free-sidekick',title:'Minions',version}};break;
    case 'ping':result={};break;
    case 'resources/list':result={resources};break;
    case 'resources/templates/list':result={resourceTemplates};break;
    case 'resources/read':{
      const uri=msg.params?.uri;
      if(typeof uri==='string' && uri.startsWith(usagePanelPrefix)) {
        const since=uri.slice(usagePanelPrefix.length);
        if(!['session','today','7d','30d','all'].includes(since)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Invalid dashboard period'}};
        result={contents:[{uri,mimeType:'text/plain',text:formatUsage(await usageSummary({since}))}]};
        break;
      }
      if(typeof uri==='string' && uri.startsWith(captureBeforePrefix)) {
        const before=uri.slice(captureBeforePrefix.length);
        if(!validCaptureId(before)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a capture ID after /before/.'}};
        const page=await listCaptures(process.env.SIDEKICK_ROOT,{before});
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(page)}]};
        break;
      }
      if(typeof uri==='string' && uri.startsWith(inspectPrefix)) {
        // One exact lowercase provider ID: no extra path segments, query, fragment or percent-encoding.
        const providerId=uri.slice(inspectPrefix.length);
        if(!validProviderId(providerId)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Invalid provider ID: use sidekick://providers/inspect/{id} with a lowercase ID of letters, digits, ".", "_" or "-".'}};
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(await providerDossier(providerId))}]};
        break;
      }
      const resource=resources.find(r=>r.uri===uri);
      if(!resource) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown resource'}};
      const text=resource.uri==='sidekick://session/usage' ? JSON.stringify(jobs.session_usage())
        : resource.uri==='sidekick://usage/summary' ? JSON.stringify(await usageSummary())
        : resource.uri==='sidekick://workspace/captures' ? JSON.stringify(await listCaptures(process.env.SIDEKICK_ROOT))
        : resource.uri==='sidekick://session/capabilities' ? JSON.stringify(await capabilityReport({view:'summary'}))
        : resource.uri==='sidekick://providers/free/vision' ? JSON.stringify(await providerSummary({vision:true}))
        : resource.uri==='sidekick://providers/free' ? JSON.stringify(await providerSummary())
        : resource.uri==='sidekick://providers/changes' ? JSON.stringify(await savedChangesResource())
        : resource.uri==='skill://sidekick-usage/SKILL.md' ? await readFile(new URL('../codex/skills/sidekick-usage/SKILL.md',import.meta.url),'utf8')
        : await readFile(new URL('../skills/free-sidekick/'+resource.uri.split('/').pop(),import.meta.url),'utf8');
      result={contents:[{uri:resource.uri,mimeType:resource.mimeType,text}]};
      break;
    }
    case 'tools/list':{
      if(lean){
        const roster=await modelRoster({compact:true});
        result={tools:leanTools.map(tool=>tool.name==='delegate'?{...tool,description:'Minions. Use instead of a native subagent for code, tests or review. Set onlyRoute to local for privacy. proposeEdit: "block" or true for one line. '+roster}:tool)};
      } else {
        const snapshot=await catalog();
        const detailed=await modelRoster({},snapshot);
        const compact=await modelRoster({compact:true},snapshot);
        result={tools:tools.map(tool=>{
          if(tool.name==='delegate') return {...tool,description:tool.description+' '+detailed};
          if(tool.name==='spawn') return {...tool,description:tool.description+' '+compact};
          return tool;
        })};
      }
      break;
    }
    case 'tools/call':{
      try{
        let value;
        if(msg.params.name==='delegate') {
          const token=msg.params._meta?.progressToken;
          let progress=0;
          const notify=typeof token==='string' || Number.isInteger(token)
            ? route=>notifySink({jsonrpc:'2.0',method:'notifications/progress',params:{
                progressToken:token,progress:++progress,message:`Trying ${route.provider} / ${route.model}`}})
            : undefined;
          value=await jobs.delegate(msg.params.arguments,notify);
        }
        else if(msg.params.name==='verify_workspace') value=await verifyWorkspace(msg.params.arguments);
        else if(msg.params.name==='wait_many') value={workers:await Promise.all((await jobs.wait_many(msg.params.arguments)).map(applyFallbackPolicy))};
        else if(['spawn','follow_up','wait','cancel','session_usage'].includes(msg.params.name)) value=await jobs[msg.params.name](msg.params.arguments);
        else if(msg.params.name==='remember_capability') value=await remember(msg.params.arguments);
        else if(msg.params.name==='review_answer') value=await reviewAnswer(msg.params.arguments);
        else if(msg.params.name==='capabilities') value=await capabilityReport(msg.params.arguments);
        else if(msg.params.name==='discover_openrouter') {
          const {vision=false,promptTokens,completionTokens}=msg.params.arguments ?? {};
          if(typeof vision!=='boolean') throw Error('vision must be a boolean');
          const withBudget=promptTokens!==undefined || completionTokens!==undefined;
          if(withBudget) {
            if(![promptTokens,completionTokens].every(n=>Number.isSafeInteger(n) && n>=0))
              throw Error('Supply both promptTokens and completionTokens as nonnegative safe integers');
            if(!Number.isSafeInteger(promptTokens+completionTokens)) throw Error('Combined token budget exceeds the safe integer range');
          }
          value=await discoverOpenRouter(undefined,undefined,vision);
          if(withBudget) value.budget=assessOpenRouterBudget(value.models,promptTokens,completionTokens,vision?'image':'text');
        }
        else if(msg.params.name==='discover_docs') value=await discoverDocs(msg.params.arguments);
        else if(msg.params.name==='list_workspace') value=await listWorkspace(msg.params.arguments);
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
  const verified=verifiedProbe(result,code);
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
  // stdout carries JSON-RPC only. Anything else printed there corrupts the host's stream,
  // so route ordinary logging to stderr for the life of the server.
  // Set once the host stops reading our output: nothing more is written and the server winds down.
  let outputBroken=false;
  const send=message=>{ if(outputBroken) return; try { process.stdout.write(JSON.stringify(message)+'\n'); } catch {} };
  console.log=console.info=console.debug=console.warn=(...args)=>process.stderr.write(args.map(String).join(' ')+'\n');
  notifySink=send;
  // A crash removes every sidekick tool from the host for the rest of its session.
  // Log unexpected failures and keep serving.
  process.on('uncaughtException',error=>process.stderr.write(`free-sidekick: unexpected error: ${error?.stack ?? error}\n`));
  process.on('unhandledRejection',error=>process.stderr.write(`free-sidekick: unhandled rejection: ${error?.stack ?? error}\n`));
  // One shutdown for every way the host goes away. Workers still running (background jobs nobody can wait on)
  // are cancelled, and given up to 2 s to stop their CLI process, remove staged input copies and record the
  // cancel. Replies already written are handed to the OS before exit (up to 1 s). Called again, it does nothing.
  let shuttingDown=false;
  async function within(promise, ms) {
    let timer;
    try { return await Promise.race([promise,new Promise(resolve=>{timer=setTimeout(resolve,ms);})]); }
    finally { clearTimeout(timer); }
  }
  async function shutdown() {
    if(shuttingDown) return;
    shuttingDown=true;
    await within(jobs.cancelAll(),2000);
    if(!outputBroken) await within(new Promise(resolve=>process.stdout.write('',()=>resolve())),1000);
    // Give the runtime a turn to close network handles before forced termination on Windows.
    process.stdin.destroy();
    process.exitCode=0;
    setTimeout(()=>process.exit(0),2000).unref();
  }
  // Host closed the pipe: no answer can reach it.
  process.stdout.on('error',()=>{
    if(outputBroken) return;
    outputBroken=true;
    shutdown();
  });
  const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  let pending=0, closed=false;
  input.on('line',async line=>{
    if(!line.trim() || outputBroken) return;
    let msg;
    try { msg=JSON.parse(line); }
    catch { return send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}}); }
    pending++;
    try {
      const response=await respond(msg);
      if(response) send(response);
    } catch(error) {
      // Always answer with the request's id, or the host waits until its own timeout.
      if(msg?.id!==undefined) send({jsonrpc:'2.0',id:msg.id,error:{code:-32603,message:'Internal error: '+(error?.message ?? String(error))}});
    } finally {
      pending--;
      // Input ended and the last accepted request has been answered: shut down (after broken output the
      // shutdown is already under way).
      if(closed && !pending && !outputBroken) shutdown();
    }
  });
  input.on('close',()=>{
    // Input ended: answer requests already received, then exit so no orphan
    // process keeps spending free quota. Background workers nobody can wait on stop now.
    closed=true;
    if(outputBroken) return;
    if(!pending) return shutdown();
    // Requests still being answered get a bounded grace period; the last one to finish shuts down sooner.
    setTimeout(shutdown,Number(process.env.SIDEKICK_CLOSE_GRACE_MS)||120000).unref();
  });
}




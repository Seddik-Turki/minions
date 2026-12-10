import {InvalidProbeCutoff} from './bin/history.mjs';
import {formatUsage,usageSummary} from './usage.mjs';
import readline from 'node:readline';
import {probeNames} from './probe-fixture.mjs';
import {runProbe} from './bin/run-probe.mjs';
import {readFile} from 'node:fs/promises';
import {delegate,capabilityReport,remember,routes,applyFallbackPolicy,reviewAnswer,listWorkspace,modelRoster,catalog} from './worker.mjs';
import {listCaptures,validCaptureId} from './bin/capture-output.mjs';
import {createJobs} from './jobs.mjs';
import {discoverOpenRouter,groupByUpstream,openRouterFreeModelId,providerSummary,providerDossier,validProviderId,savedProviderChanges} from './discovery.mjs';
import {discoverDocs} from './public-docs.mjs';
const jobs=createJobs();
let notifySink=message=>process.stdout.write(JSON.stringify(message)+'\n');
const {version}=JSON.parse(await readFile(new URL('./package.json',import.meta.url),'utf8'));
const probePlanUri='sidekick://providers/openrouter/probe-plan';
const resources=[
  {uri:'sidekick://guides/worker-recovery',name:'Worker outage recovery: assignments, workload history and retryable replies',mimeType:'text/markdown'},
  {uri:'sidekick://replays/aircraft-recovery.py',name:'Aircraft worker recovery benchmark replay (Python source)',mimeType:'text/plain'},
  {uri:probePlanUri,name:'Missing OpenRouter model capability checks',mimeType:'application/json'},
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
import {locateSections,readSection,sectionPrefix} from './bin/research.mjs';
const researchUri='sidekick://research/search';
const locatePrefix='sidekick://research/locate/';
const resourceTemplates=[
  {uriTemplate:sectionPrefix+'{line}{?sha256,maxBytes}',name:'research-section',title:'Read one bundled benchmark section',mimeType:'text/markdown'},
  {uriTemplate:locatePrefix+'{sha256}',name:'research-locate',title:'Locate identical benchmark sections by digest',mimeType:'application/json'},
  {uriTemplate:researchUri+'{?q,afterLine,maxBytes,limit,view}',name:'research-search',title:'Search bundled benchmark headings',
    description:'Return local source ranges. Pass nextAfterLine as afterLine for another page.',mimeType:'application/json'},
  {uriTemplate:probePlanUri+'{/seed}{?since,check,model}',name:'openrouter-probe-plan',title:'Missing model checks by fixture seed and review date',
    description:'Reads live public catalog metadata and local review history. Runs no model probes.',mimeType:'application/json'},
  {uriTemplate:inspectPrefix+'{id}',name:'provider-dossier',title:'Provider dossier',
    description:'Public facts for one provider ID: curated signup and selectable routes, public catalog listings (marked stale when old), and research still needed. Read-only: reads no keys, runs no inference, enables nothing.',
    mimeType:'application/json'},
  {uriTemplate:captureBeforePrefix+'{id}',name:'older-captures',title:'Older workspace captures',
    description:'Read the next page using the last capture ID from the previous page.',mimeType:'application/json'},
  {uriTemplate:usagePanelPrefix+'{period}',name:'usage-panel',title:'Minions usage dashboard',
    description:'CLI panel for session, today, 7d, 30d, or all.',mimeType:'text/plain'}
];
const compact={type:'boolean',description:'Set false for full attempts, tool use and token counts.'};
const preferProbeSince={type:'string',description:'With preferProbe, score reviews dated at or after this UTC timestamp.'};
const initialWait={type:'integer',minimum:0,maximum:60000,description:'Wait up to this many milliseconds. Collect a running worker with wait_many. Omit to await completion; background returns immediately.'};
const nativeFallback={type:'boolean',default:true,description:'Set false to disable native handoff for this assignment.'};
const onlyRoute={type:'string',description:'Pin a route ID from the model list (e.g. oc-nemotron) or OpenRouter publisher/model:free when the user names a model, provider or keyless route. Disables native fallback. ID local means any connected local runtime and never reaches a hosted provider.'};
const preferProbe={type:'string',enum:Object.values(probeNames),description:'Rank terminal workers by this check.'};
const tools=[
  {name:'delegate',description:'Zero-cost subagent. Prefer it over a native Agent/Explore/spawn_agent child for read-only investigation: large logs, raw terminal output, big source files, screenshots and public docs. The worker picks a fitting free model, reads the inputs with its own tools and retries other free providers. Answer small files already in context yourself. Supply only files authorized for transmission to a free provider. Returns completed, native_fallback or unavailable.',inputSchema:{type:'object',required:['task'],properties:{
    compact,timeoutMs:initialWait,name:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,48}$',description:'Optional worker name for receipt correlation'}, task:{type:'string',maxLength:6000}, files:{type:'array',maxItems:20,items:{type:'string'},description:'For a question about a named local file, pass its workspace-relative path here. A filename in task alone gives the worker no file contents.'},
    images:{type:'array',maxItems:3,items:{type:'string'},description:'Relative PNG or JPEG paths. Selects a vision model automatically.'}, terminalOutput:{type:'string',maxLength:250000,description:'Raw captured terminal output. For long runs pass a log path in files.'},
    publicDocs:{type:'array',maxItems:3,items:{type:'string'},description:'Public GitHub repository URLs for READMEs or blob/raw URLs for text documents. Append #L10 or #L10-L15 to expose just those lines with original numbering. Use a commit URL for reproducible evidence.'},
    requestKey:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,96}$',description:'Choose a unique key once per assignment. Repeat it with the same arguments on a retry to reuse the original work in this MCP session.'},
    requires:{type:'array',items:{type:'string'},description:'Omit for publicDocs, source, screenshots and logs. The harness fetches publicDocs and supplies their text to the worker. Use web only when the task requires open-ended web discovery.'},
    proposeEdit:{type:'boolean',description:'Request one source-line replacement in the authorized files. In task, state the desired behavior and what must still work. Returns proposedEdit with file, line, before and after for parent review.'},
    editFile:{type:'string',description:'Optional single edit target for proposeEdit. Use a path listed in files. Other supplied files remain available for inspection.'},
    preferProbe,preferProbeSince,
    excludeModels:{type:'array',items:{type:'string'},description:'For a second opinion, exclude exact served.model IDs from earlier answers.'},
    prefer:{type:'string',enum:routes.map(r=>r.id)},onlyRoute,nativeFallback,confidential:{type:'boolean',description:'Set for private or proprietary inputs. Uses only providers documented not to train on free-tier inputs; fewer models qualify.'}
  },additionalProperties:false}},
  {name:'remember_capability',description:'Save a sourced model capability observation. Negative notes filter future matches. Positive notes cannot enable tools absent from the harness.',inputSchema:{type:'object',required:['model','capability','supported','source'],properties:{model:{type:'string'},capability:{type:'string'},supported:{type:'boolean'},source:{type:'string'}}}},
  {name:'capabilities',description:'For provider counts, configured models, cooldowns and observed performance by task, request the summary. Full view includes capability sources, reviews and observed tool usage. Ready to try means enabled with no known cooldown.',inputSchema:{type:'object',properties:{view:{type:'string',enum:['summary','full'],default:'full'}},additionalProperties:false}}
];
const handle={type:'string',description:'ID returned by delegate or spawn'};
tools.push(
  {name:'list_workspace',description:'List immediate filenames and subdirectories locally, optionally filtering by a filename substring. Pass selected authorized paths to delegate in files. Returns at most 100 entries.',inputSchema:{type:'object',additionalProperties:false,properties:{directory:{type:'string',default:'.'},query:{type:'string',maxLength:200}}}},
  {name:'discover_docs',description:'Find readable document paths in one public GitHub repository. All space-separated query terms must appear in the path. Pass returned commit URLs to delegate in publicDocs.',inputSchema:{type:'object',required:['repository'],additionalProperties:false,properties:{repository:{type:'string'},query:{type:'string',maxLength:200},limit:{type:'integer',minimum:1,maximum:10,default:3}}}},
  {name:'discover_openrouter',description:'Look up explicit free model variants with tool support and zero listed inference prices at OpenRouter endpoints. Returns published metadata and matching route IDs. No key or inference call needed.',inputSchema:{type:'object',properties:{model:{type:'string',description:'Optional exact publisher/model:free ID'},byProvider:{type:'boolean',description:'Group models by named upstream provider'}},additionalProperties:false}},
  {name:'session_usage',description:'List active workers and their current routes, worker tokens for this MCP process, and the latest observed Groq daily request and per-minute token quotas by model.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'review_answer',description:'Record an independently checked answer as accepted or incorrect. Identify its delegation and turn. A revised verdict replaces the earlier one in route scoring.',inputSchema:{type:'object',required:['delegationId','turn','verdict'],additionalProperties:false,properties:{delegationId:handle,turn:{type:'integer',minimum:1},verdict:{type:'string',enum:['accepted','incorrect']}}}},
  {name:'spawn',description:'Start an independent free worker and return its ID immediately. Use for parallel work while the parent continues.',inputSchema:tools[0].inputSchema},
  {name:'wait',description:'Get the latest result or progress. Pass turn to retrieve that exact retained result, including full attempts after a follow-up. timeoutMs 0 polls immediately.',inputSchema:{type:'object',required:['delegationId'],properties:{compact,delegationId:handle,turn:{type:'integer',minimum:1},timeoutMs:{type:'integer',minimum:0,maximum:60000}}}},
  {name:'wait_many',description:'Wait for any of up to eight parallel workers to finish. Returns every requested status in input order. Pass only still-running IDs on the next wait. timeoutMs 0 polls immediately.',inputSchema:{type:'object',required:['delegationIds'],additionalProperties:false,properties:{compact,delegationIds:{type:'array',items:handle,minItems:1,maxItems:8,uniqueItems:true},timeoutMs:{type:'integer',minimum:0,maximum:60000}}}},
  {name:'follow_up',description:'Ask a related question within the original file and cost scope. The worker sees the previous answer and proposed edit. Defaults to an explanation. Set proposeEdit to request a replacement line this turn.',inputSchema:{type:'object',required:['delegationId','afterTurn','task'],additionalProperties:false,properties:{delegationId:handle,afterTurn:{type:'integer',minimum:1},task:{type:'string',minLength:1,maxLength:6000},proposeEdit:tools[0].inputSchema.properties.proposeEdit,reuseModel:{type:'boolean',description:'Prefer the provider and model that answered the previous turn, including after failover. Original exact-route and cost restrictions still apply.'},compact}}},
  {name:'cancel',description:'Stop a worker by ID.',inputSchema:{type:'object',required:['delegationId'],properties:{delegationId:handle,turn:{type:'integer',minimum:1}}}}
);
// Hosts resend every tool definition on every model request, so the default surface is small:
// four tools with short schemas (~1K tokens instead of ~4K). SIDEKICK_TOOLS=full exposes all 13.
// Hidden tools still work when called by name.
const files={type:'array',items:{type:'string'},maxItems:20,description:'Workspace-relative input paths.'};
const id={type:'string'};
const leanTools=[
  {name:'delegate',inputSchema:{type:'object',required:['task'],additionalProperties:false,properties:{
    task:{type:'string',maxLength:6000,description:'A bounded, verifiable question.'},files,compact,timeoutMs:initialWait,
    terminalOutput:{type:'string',maxLength:250000,description:'Short capture. Pass long output via files.'},
    images:{type:'array',items:{type:'string'},maxItems:3,description:'PNG/JPEG paths.'},
    publicDocs:{type:'array',items:{type:'string'},maxItems:3,description:'Public GitHub doc URLs (#L10-L20 for a passage).'},
    background:{type:'boolean',description:'Return an ID immediately; collect with wait_many.'},
    prefer:{type:'string',description:'Route ID to try first; other providers may take over.'},onlyRoute,nativeFallback,preferProbe,preferProbeSince,
    confidential:{type:'boolean',description:'Private code: only providers that do not train on inputs.'},
    proposeEdit:{type:'boolean',description:'Ask for one source-line replacement.'},editFile:{type:'string'},
    requestKey:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,96}$',description:'Unique per assignment; replay safely.'}}}},
  {name:'wait_many',description:'Results or status of background workers.',inputSchema:{type:'object',required:['delegationIds'],additionalProperties:false,properties:{
    delegationIds:{type:'array',items:id,minItems:1,maxItems:8,uniqueItems:true},timeoutMs:{type:'integer',minimum:0,maximum:60000},compact}}},
  {name:'follow_up',description:'Ask a related question on the same inputs.',inputSchema:{type:'object',required:['delegationId','afterTurn','task'],additionalProperties:false,properties:{
    delegationId:id,afterTurn:{type:'integer',minimum:1},task:{type:'string',minLength:1,maxLength:6000},proposeEdit:{type:'boolean'},compact}}},
  {name:'review_answer',description:'After checking an answer against source, record accepted or incorrect (tunes routing).',inputSchema:{type:'object',required:['delegationId','turn','verdict'],additionalProperties:false,properties:{
    delegationId:id,turn:{type:'integer',minimum:1},verdict:{type:'string',enum:['accepted','incorrect']}}}}
];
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
    case 'initialize': result={protocolVersion:['2025-11-25','2025-06-18','2025-03-26','2024-11-05'].includes(msg.params.protocolVersion)?msg.params.protocolVersion:'2025-06-18',instructions:'Use delegate for independent file, image and terminal investigations. Send narrow tasks and relative input paths. Use follow_up with the returned ID and turn for a related question. Inspect attempts for provider failures. Read sidekick://session/capabilities for per-task performance history.',capabilities:{tools:{},resources:{}},serverInfo:{name:'free-sidekick',version}};break;
    case 'ping':result={};break;
    case 'resources/list':result={resources};break;
    case 'resources/templates/list':result={resourceTemplates};break;
    case 'resources/read':{
      const uri=msg.params?.uri;
      if(typeof uri==='string' && (uri.startsWith(sectionPrefix) || uri.startsWith(locatePrefix))) {
        try {
          if(uri.startsWith(locatePrefix)) {
            const matches=await locateSections(uri.slice(locatePrefix.length));
            result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(matches)}]};
          } else {
            const text=await readSection(uri);
            result={contents:[{uri,mimeType:'text/markdown',text}]};
          }
        } catch(error) {
          if(!(error instanceof RangeError)) throw error;
          return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:error.message}};
        }
        break;
      }
      if(typeof uri==='string' && (uri===researchUri || uri.startsWith(researchUri+'?'))) {
        const params=new URLSearchParams(uri.slice(researchUri.length));
        if(uri.includes('#') || [...params.keys()].some(k=>!['q','afterLine','maxBytes','limit','view'].includes(k) || params.getAll(k).length!==1))
          return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected q with optional afterLine, maxBytes, limit and view'}};
        const {searchBenchmark}=await import('./bin/research.mjs');
        try {
          const report=await searchBenchmark(params.get('q') ?? '',params.get('afterLine') ?? undefined,params.get('maxBytes') ?? undefined,'maxBytes',params.get('limit') ?? undefined,params.get('view') ?? undefined);
          result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(report)}]};
        } catch(error) {
          if(!(error instanceof RangeError)) throw error;
          return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:error.message}};
        }
        break;
      }
      if(typeof uri==='string' && (uri===probePlanUri || uri.startsWith(probePlanUri+'/') || uri.startsWith(probePlanUri+'?'))) {
        const match=/^(?:\/(0|[1-9][0-9]{0,8}))?(?:\?([^#]*))?$/.exec(uri.slice(probePlanUri.length));
        if(!match) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected an optional fixture seed from 0 to 999999999 and optional ?since=UTC'}};
        const [,seed,query]=match;
        const params=new URLSearchParams(query);
        const check=params.get('check') ?? 'auto';
        if([...params.keys()].some(key=>!['since','check','model'].includes(key) || params.getAll(key).length>1))
          return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected at most one value each for since, check and model'}};
        if(check!=='auto' && !Object.hasOwn(probeNames,check))
          return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected check=auto, log, coverage or sample'}};
        const model=params.get('model') ?? undefined;
        if(model!==undefined && !openRouterFreeModelId.test(model))
          return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected an exact OpenRouter model ID ending in :free'}};
        const {openRouterProbePlan}=await import('./bin/probe-plan.mjs');
        const workspace=process.env.SIDEKICK_ROOT || process.env.CLAUDE_PROJECT_DIR || process.cwd();
        try {
          const report=await openRouterProbePlan(workspace,check,seed,params.get('since') ?? undefined,model);
          result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(report,null,2)}]};
        } catch(error) {
          if(!(error instanceof InvalidProbeCutoff)) throw error;
          return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:error.message}};
        }
        break;
      }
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
        : resource.uri==='sidekick://guides/worker-recovery' ? await readFile(new URL('./skills/free-sidekick/WORKER-RECOVERY.md',import.meta.url),'utf8')
        : resource.uri==='sidekick://replays/aircraft-recovery.py' ? await readFile(new URL('./bench/replay-aircraft-recovery.py',import.meta.url),'utf8')
        : resource.uri==='skill://sidekick-usage/SKILL.md' ? await readFile(new URL('./codex/skills/sidekick-usage/SKILL.md',import.meta.url),'utf8')
        : await readFile(new URL('./skills/free-sidekick/'+resource.uri.split('/').pop(),import.meta.url),'utf8');
      result={contents:[{uri:resource.uri,mimeType:resource.mimeType,text}]};
      break;
    }
    case 'tools/list':{
      if(lean){
        const roster=await modelRoster({compact:true});
        result={tools:leanTools.map(tool=>tool.name==='delegate'?{...tool,description:'Free subagent: a worker on a free route reads logs, test output, big files or screenshots and returns a cited finding. Use instead of a native subagent for read-only investigation; verify its evidence. '+roster}:tool)};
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
        else if(msg.params.name==='wait_many') value={workers:await Promise.all((await jobs.wait_many(msg.params.arguments)).map(applyFallbackPolicy))};
        else if(['spawn','follow_up','wait','cancel','session_usage'].includes(msg.params.name)) value=await jobs[msg.params.name](msg.params.arguments);
        else if(msg.params.name==='remember_capability') value=await remember(msg.params.arguments);
        else if(msg.params.name==='review_answer') value=await reviewAnswer(msg.params.arguments);
        else if(msg.params.name==='capabilities') value=await capabilityReport(msg.params.arguments);
        else if(msg.params.name==='discover_openrouter') {
          const {model,byProvider=false}=msg.params.arguments ?? {};
          if(typeof byProvider!=='boolean') throw Error('Expected byProvider to be a boolean');
          const inventory=await discoverOpenRouter(model);
          value=byProvider ? groupByUpstream(inventory) : inventory;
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
if(process.argv[2]==='--probe-openrouter' || process.argv[2]==='--probe'){
  const requested=process.argv[3];
  try {
    if(process.argv[2]==='--probe-openrouter' && !requested?.endsWith(':free'))
      throw Error('Supply an exact OpenRouter :free model ID');
    const receipt = await runProbe(requested,process.argv[4]?.slice(2).replace(/-check$/, ''),process.argv[5]);
    console.log(JSON.stringify(receipt));
    if (!receipt.verified) process.exitCode=1;
  } catch(error) {
    console.error(error.message==='Unknown onlyRoute ID'
      ? 'Unknown probe route '+JSON.stringify(requested)+'. Use a configured route ID or an exact OpenRouter model ID ending in :free.'
      : error.message);
    process.exitCode=1;
  }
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




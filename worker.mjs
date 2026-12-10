import {logFixtureSeed, seededLogReviews, seededLogVerdicts} from './probe-fixture.mjs';
import {isUtf8} from 'node:buffer';
import {readableDocumentPath} from './public-docs.mjs';
import {ambiguousJsonField,findJsonRecords,jsonKeyPage,readJsonPointer,validJsonPointer} from './json-pointer.mjs';
import {historyPath, currentSession, observations, annotateQuotaFreshness, servedAttempt} from './bin/history.mjs';
import {readFile, realpath, stat, mkdir, appendFile, opendir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify,stripVTControlCharacters} from 'node:util';
import {discoverOpenRouter,localSetupInvocation,openRouterFreeModelId as freeModelId} from './discovery.mjs';
import {runCodexWorker} from './bin/codex-account.mjs';
import {runAccountWorker, antigravityBinary} from './bin/antigravity-worker.mjs';
import {ollamaBase} from './ollama.mjs';
import {localRuntimes, localRuntimeIds, localOnlyRoute, isLocalRuntime, localChatUrl, inspectLocalRuntimeModel, probeToolUse, localProbeMs} from './local-runtimes.mjs';
import {runCliWorker, findOpenCode, openCodePreflight} from './cli-worker.mjs';
const exec = promisify(execFile);
function connectionFailure(error) {
  if (error.message !== 'fetch failed') return null;
  const codes = new Set();
  const classified = new Map();
  function isTransient(cause) {
    if (!cause || typeof cause !== 'object') return false;
    if (classified.has(cause)) return classified.get(cause);
    classified.set(cause, false);
    if (['ETIMEDOUT', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(cause.code)) {
      codes.add(cause.code);
      classified.set(cause, true);
      return true;
    }
    if (cause.code === 'ECONNREFUSED') codes.add(cause.code);
    // Visit every aggregate member so a non-transient branch cannot hide a later code.
    const transient = Array.isArray(cause.errors) && cause.errors.length
      ? cause.errors.map(isTransient).every(Boolean) : isTransient(cause.cause);
    classified.set(cause, transient);
    return transient;
  }
  const transient = isTransient(error.cause);
  return {transient, codes: [...codes].sort()};
}
const activeRoutes = new Map();
// Inferred and gateway cooldowns are re-checked within six hours. A provider's own Retry-After is a
// minimum wait and is honored in full; `free-sidekick reset <route>` clears it early.
const maxCooldownMs = 6 * 3600000;
const pause = (ms, signal) => new Promise((resolve, reject) => {
  signal?.throwIfAborted();
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, {once: true});
});
const envMs = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
};
// Route ID -> {until, basis, at} for cooldowns observed in this process. `until` is the future deadline;
// `at` is when the limit was observed (also saved as cooldownObservedAt), compared with saved resets, which may
// come from another process. It uses the record() clock (new Date()), not Date.now(), which tests may mock.
const localCooldowns = new Map();
// Route ID -> ISO time of a reported OpenCode charge in this process (history keeps it across restarts).
const localBlocks = new Map();
export const routes = JSON.parse(await readFile(new URL('./routes.json', import.meta.url),'utf8'));
export const workerHistoryPath = historyPath(process.env.SIDEKICK_ROOT || process.cwd());
// Direct providers come from providers.json, so adding a free provider is a data change.
// Anonymous providers send no key, which guarantees their zero-cost tier; they are opt-in.
export const providers = JSON.parse(await readFile(new URL('./providers.json', import.meta.url),'utf8')).filter(p=>!p.researchOnly);
const endpoints = Object.fromEntries(providers.map(p => [p.id, {...p, key: p.keyEnv}]));
if(process.env.SIDEKICK_ANTIGRAVITY_FREE==='1' && antigravityBinary()) {
  routes.push({id:'antigravity-flash',profile:'antigravity-flash',model:'gemini-3.8-flash-low',platform:'antigravity',
    transport:'cli',tier:'personal-free',capabilities:['text','tools'],source:'https://antigravity.google/docs/plans'});
}
const codexModel=process.env.SIDEKICK_CODEX_FREE_MODEL;
if(codexModel) routes.push({id:'codex-free',profile:'codex-free',platform:'codex',model:codexModel,
  transport:'cli',tier:'personal-free',capabilities:['text','tools'],source:'https://developers.openai.com/codex/pricing'});
export let ollamaSetupError;
// Runtime ID -> why its selected model is not connected (read by doctor and by pinned delegations).
export const localSetupErrors = {};
const localInspections = new Map(), nextLocalChecks = new Map();
async function registerLocalModel(id, model) {
  const runtime = localRuntimes[id];
  try {
    // Startup only checks that the runtime lists the model. No inference runs here, so MCP initialization is never
    // held up by a model load. Tool use is proven by an explicit probe (local use, connect, probe) and, for LM Studio
    // and llama.cpp, by a lazy probe before the first request that would send them evidence.
    const capabilities = await inspectLocalRuntimeModel(id, model, AbortSignal.timeout(5000));
    const url = localChatUrl(id);
    endpoints[id] = {label:runtime.label, url, anonymous:true, trainsOnData:false, toolChoice:false};
    routes.push({id, profile:id, platform:id, transport:'direct', model, tier:'local', capabilities,
      source:id==='ollama' ? ollamaBase+'/api/show' : url.replace('/chat/completions','/models')});
    delete localSetupErrors[id];
  } catch (error) { localSetupErrors[id] = error.message; }
  if (id === 'ollama') ollamaSetupError = localSetupErrors.ollama;
}
// Checks each selected runtime that is not yet connected, at most every 30 seconds unless forced.
async function refreshLocalRoutes(ids = localRuntimeIds, force = false) {
  await Promise.all(ids.map(async id => {
    const model = process.env[localRuntimes[id].modelEnv];
    if (!model || endpoints[id]) return;
    if (!localInspections.has(id) && (force || Date.now() >= (nextLocalChecks.get(id) ?? 0))) {
      nextLocalChecks.set(id, Date.now() + 30000);
      localInspections.set(id, registerLocalModel(id, model).finally(() => localInspections.delete(id)));
    }
    await localInspections.get(id);
  }));
}
// Tool-use probe results for this process, keyed by runtime and model. Ollama keeps its metadata check.
const toolProbes = new Map();
const toolProbeKey = route => route.platform+'|'+route.model;
const needsToolProbe = route => isLocalRuntime(route.platform) && route.platform!=='ollama';
const toolProbeState = route => toolProbes.get(toolProbeKey(route)) === true ? 'passed' : 'pending';
function ensureToolProbe(route, signal) {
  const key=toolProbeKey(route);
  let probe=toolProbes.get(key);
  if(!probe) {
    // The runtime probe has its own timeout. One caller cancelling must not cancel it for other callers.
    probe=probeToolUse(route.platform,route.model).then(()=>{ toolProbes.set(key,true); });
    toolProbes.set(key,probe);
    probe.catch(()=>{ if(toolProbes.get(key)===probe) toolProbes.delete(key); });
  }
  if (!signal || probe === true) return probe;
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const cancel=()=>reject(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
    probe.then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel));
  });
}
// A route whose probe failed is taken out of service; refreshLocalRoutes may register it again after 30 seconds.
function withdrawLocalRoute(route, message) {
  delete endpoints[route.platform];
  const index=routes.findIndex(candidate=>candidate.id===route.id);
  if(index>=0) routes.splice(index,1);
  localSetupErrors[route.platform]=message;
}
await refreshLocalRoutes();
function directAvailable(platform) {
  if (isLocalRuntime(platform)) return Boolean(endpoints[platform]);
  const endpoint=endpoints[platform];
  if(!endpoint) return false;
  if(endpoint.anonymous) return process.env[endpoint.optInEnv]==='1';
  return Boolean(process.env[endpoint.key]) && (!endpoint.accountEnv || /^[\w-]+$/.test(process.env[endpoint.accountEnv]??''));
}
// A provider may report the served model with an owner prefix or without the :free suffix.
// Anything else means the provider substituted a different model.
function servedModelMatches(endpoint,route,served) {
  const name=String(served??'').replace(/^models\//,'');
  if(name===route.model || name===route.servedModel) return true;
  if(endpoint.servedModelMatch!=='basename') return false;
  const base=value=>value.split('/').pop().replace(/:free$/,'').toLowerCase();
  return base(name)===base(route.model);
}// Agent-CLI providers (e.g. OpenCode Zen free models) run as a subprocess. Opt out with SIDEKICK_<ID>_CLI=0.
// Local state of a generic agent-CLI provider: 'disabled' (explicit opt-out), 'missing' or 'found'. Looked up
// each time, like runCliWorker does, so readiness and the worker always judge the same binary.
function agentCliState(platform) {
  if(process.env['SIDEKICK_'+platform.toUpperCase()+'_CLI']==='0') return 'disabled';
  return findOpenCode() ? 'found' : 'missing';
}
// Why an installed OpenCode CLI cannot be used (it lacks the isolation options), or null. Uses the shared,
// cached "run --help" check; never runs anything when OpenCode is turned off or not installed. A check that
// timed out is retried at most once a minute, so a hung binary cannot stall every catalog read.
let openCodeRetryAt=0, openCodeTransientReason=null;
async function openCodeRefusal() {
  if(process.env.SIDEKICK_OPENCODE_CLI==='0') return null;
  const bin=findOpenCode();
  if(!bin) return null;
  if(Date.now()<openCodeRetryAt) return openCodeTransientReason;
  const check=await openCodePreflight(bin);
  if(check.transient) { openCodeRetryAt=Date.now()+60000; openCodeTransientReason=check.reason; }
  return check.ok ? null : check.reason;
}
function cliAvailable(platform) {
  if(platform==='codex') return Boolean(codexModel);
  if(platform==='antigravity') return process.env.SIDEKICK_ANTIGRAVITY_FREE==='1' && Boolean(antigravityBinary());
  return Boolean(endpoints[platform]?.cli) && agentCliState(platform)==='found';
}
const tokenCount=value=>Number.isSafeInteger(value) && value>=0 ? value : null;
function addWorkerTokens(receipt,input,output) {
  if(input!=null) {
    receipt.inputTokens+=input;
    receipt.inputTokensReported=true;
  }
  if(output!=null) {
    receipt.outputTokens+=output;
    receipt.outputTokensReported=true;
  }
  if(input==null || output==null) receipt.usageComplete=false;
}

async function workCli(route,task,input,receipt,signal,context,onUsage) {
  if(input.pictures.length) throw Object.assign(Error('CLI workers do not accept images'),{reason:'request_rejected'});
  const question=context?`${task}\n\nPrevious exchange: ${JSON.stringify(context).slice(0,8000)}`:task;
  const runner={antigravity:runAccountWorker,codex:runCodexWorker}[route.platform]??runCliWorker;
  if(runner===runCliWorker) {
    receipt.modelIdentitySource='requested_route';
    receipt.openCodeReportedCost=null;
  }
  // Sum of positive step costs, kept apart from the running total, which any step without a cost turns into null.
  let reportedCharge=0;
  function recordUsage(input,output,cost,cache) {
    if(runner===runCliWorker) {
      for(const field of ['read','write']) {
        const count=tokenCount(cache?.[field]);
        if(count===null) continue;
        receipt.openCodeCache ??= {};
        const subtotal=receipt.openCodeCache[field] ??= {tokens:0,reportedSteps:0};
        subtotal.tokens+=count;
        subtotal.reportedSteps++;
      }
      if(cost>0) reportedCharge+=cost;
      if(receipt.requests===0) receipt.openCodeReportedCost=cost;
      else if(cost===null || receipt.openCodeReportedCost===null) receipt.openCodeReportedCost=null;
      else receipt.openCodeReportedCost+=cost;
    }
    receipt.requests++;
    addWorkerTokens(receipt,input,output);
    onUsage?.(route.platform,route.model,input,output);
  }
  let result,failure;
  try { result=await runner({model:route.model,task:question,items:input.items,signal,onStepUsage:recordUsage,
    onTool(name,completed,unexpected) {
      if(completed) receipt.tools.push(name);
      if(unexpected) receipt.unexpectedTools=true;
    }}); }
  catch(error) { failure=error; }
  // These routes are used only because OpenCode serves them free. A positive step cost is OpenCode's own report,
  // visible only once that step has finished; it is not a billing record. The CLI is stopped at that step
  // (cli-worker.mjs), its answer is withheld, and the route stays blocked, with no expiry, until an explicit reset.
  if(reportedCharge>0) {
    receipt.openCodeReportedCharge=reportedCharge;
    // The selectable route ID, so a compact receipt can name the route a reset would apply to.
    receipt.routeId=route.id;
    localBlocks.set(route.id,new Date().toISOString());
    throw Object.assign(Error(`OpenCode reported a positive cost (${reportedCharge}) for ${route.model} after a completed step. `+
      `This is the CLI's report, not a billing record. Route blocked; run free-sidekick reset ${route.id} to use it again.`),
      {reason:'paid_usage_reported'});
  }
  if(failure) throw failure;
  if(runner!==runCliWorker) {
    recordUsage(tokenCount(result.inputTokens),tokenCount(result.outputTokens));
    receipt.tools.push(...result.tools);
  }
  if(result.unexpectedTools) receipt.unexpectedTools=true;
  return result.answer;
}
const probeReads={
  opencode:['read','grep'],
  antigravity:['view_file','read_file'],
  codex:['read_input']
};
function hasProbeMarker(answer,code) {
  return typeof answer==='string' && (answer.match(/[\p{L}\p{N}_-]+/gu)??[]).includes(code);
}

export function verifiedMissionAnswer(answer,code) {
  return hasProbeMarker(answer,code) && /(?:^|[\s(`"'*\[【])mission\.txt:2(?=$|[\s)`"'*\]】,;!?]|\.(?=\s|$))/u.test(answer);
}

export function probeVerificationFailure(result,code,{exactAnswer=false}={}) {
  const last=Array.isArray(result.attempts) && result.attempts.at(-1);
  if(result.status!=='completed') return 'probe_incomplete';
  const {provider,model}=result.served??{};
  if(!last || typeof provider!=='string' || !provider.trim() || typeof model!=='string' || !model.trim() ||
    last.platform!==provider || last.model!==model || !servedAttempt(last)) return 'probe_serving_evidence_missing';
  const customReads=Object.hasOwn(probeReads,provider) ? probeReads[provider] : null;
  const reads=customReads??['read_file','search_text'];
  const auxiliary=provider==='opencode'?['glob','list']:customReads?[]:['overview'];
  const tools=Array.isArray(last.tools) ? last.tools : [];
  if(last.unexpectedTools || tools.some(tool=>!reads.includes(tool) && !auxiliary.includes(tool))) return 'probe_unexpected_tool';
  if(!tools.some(tool=>reads.includes(tool))) return 'probe_read_missing';
  if(exactAnswer) return result.answer?.trim()===code ? null : 'probe_answer_mismatch';
  return hasProbeMarker(result.answer,code) ? null : 'probe_marker_mismatch';
}

export function verifiedProbe(result,code) {
  return probeVerificationFailure(result,code)===null;
}
function directUrl(endpoint) {
  return endpoint.accountEnv ? endpoint.url.replace('{account}',process.env[endpoint.accountEnv]) : endpoint.url;
}
// Confidential work goes only to providers whose free tier is documented not to train on inputs.
function noTraining(route) {
  return route.transport==='direct' && endpoints[route.platform]?.trainsOnData===false;
}
const failedAttempt = event => Boolean(event.error || event.reason);

// Legacy notes and reviews stored only the route profile and model.
const sameProvider = (event,route) => event.platform == null || event.platform === route.platform;

// The latest saved reset for a route, written by this or another process. Without readable history this
// is 0, so a limit held in memory (for example a sibling job's) is kept rather than guessed away.
async function savedResetAt(route) {
  const history=await observations(workerHistoryPath);
  return Date.parse(history.findLast(e=>e.kind==='cooldown_reset' && sameProvider(e,route) && e.route===route.profile && e.model===route.model)?.time ?? '') || 0;
}
// When a limit was observed: saved explicitly on new receipts, the record time on older ones.
const observedAt=attempt=>Number.isFinite(attempt.cooldownObservedAt) ? attempt.cooldownObservedAt : Date.parse(attempt.time);
export async function catalog(routeList=routes,entries) {
  entries??=await observations(workerHistoryPath);
  const enabled = (process.env.SIDEKICK_ROUTES || '').split(',');
  // An OpenCode CLI that fails the preflight is not offered: not ready, not in rosters, not selected.
  const isOpenCodeCli = route => route.transport==='cli' && route.platform==='opencode';
  const openCodeUnusable = routeList.some(isOpenCodeCli) ? await openCodeRefusal() : null;
  return routeList.map(route => {
    const history = entries.filter(e => sameProvider(e,route) && e.route === route.profile && e.model === route.model);
    // Capability notes and linked answer reviews: an exact OpenRouter free model may have been used while it was
    // discovery-only, when its profile was the model ID itself, before it became a curated route. Those records
    // still describe the same model. Attempts, latency, quotas, cooldowns and blocks stay with the route's own profile.
    const formerProfile=route.platform==='openrouter' && freeModelId.test(route.model) && route.profile!==route.model ? route.model : route.profile;
    const turnKey=e=>e.delegationId+'/'+(e.turn??1);
    // Successful discovery-profile attempts on this exact model. A former-profile review counts only when it names
    // one of these turns, so an unlinked or mislabelled review never reaches the curated profile's stats.
    const formerAttempts=formerProfile===route.profile ? [] : entries.filter(e=>servedAttempt(e) &&
      e.delegationId && e.taskKind && e.platform==='openrouter' && e.route===formerProfile && e.model===route.model);
    const formerTurns=new Set(formerAttempts.map(turnKey));
    // Every review for this model in file order, so later revisions still replace earlier ones.
    const reviewHistory=(formerTurns.size?entries:history).filter(e=>e.kind==='answer_review' && sameProvider(e,route) && e.model===route.model &&
      (e.route===route.profile || (e.route===formerProfile && formerTurns.has(turnKey(e)))));
    // Earlier releases recorded successful edit proposals under the input modality.
    // The tool receipt identifies those turns, including later reviews of them.
    const oldEdits=new Set([...history,...formerAttempts].filter(e=>e.delegationId && !e.kind && e.taskKind!=='edit' && e.tools?.includes('propose_line_edit'))
      .map(turnKey));
    for(const event of [...history,...reviewHistory]) {
      if(oldEdits.has(turnKey(event))) event.taskKind='edit';
    }
    const notes=new Map(entries.filter(e=>e.kind==='capability' && sameProvider(e,route) && e.model===route.model &&
      (e.route===route.profile || e.route===formerProfile)).map(note=>[note.capability,note]));
    const effectiveCapabilities=route.capabilities.filter(capability=>notes.get(capability)?.supported!==false);
    const unavailable=route.capabilities.filter(cap=>!effectiveCapabilities.includes(cap));
    // Match the capabilities needed by a delegation with this input type.
    const fits=route.fits?.filter(kind=>{
      if(!effectiveCapabilities.includes('text')) return false;
      if(kind==='image') return effectiveCapabilities.includes('vision');
      if(kind==='source' || kind==='terminal') return effectiveCapabilities.includes('tools');
      if(kind==='edit') return effectiveCapabilities.includes('tools') && effectiveCapabilities.includes('code');
      return true;
    });
    const card=unavailable.length && route.card
      ? {...route.card,summary:'Unavailable: '+unavailable.join(', ')+'.'} : route.card;
    const attempts=history.filter(e=>!e.kind);
    let lastObservedQuota;
    for(const {rateLimits} of attempts) {
      if(rateLimits?.observedAt && (!lastObservedQuota || rateLimits.observedAt>=lastObservedQuota.observedAt)) lastObservedQuota=rateLimits;
    }
    const routeOutcomes = attempts.filter(e => e.reason !== 'transient_network');
    const lastAttempt = routeOutcomes.at(-1);
    const latestReview=reviewHistory.at(-1);
    const lastReview=lastAttempt?.delegationId && history.findLast(e=>e.kind==='answer_review' &&
      e.delegationId===lastAttempt.delegationId && (e.turn??1)===(lastAttempt.turn??1));
    // Old receipts treated FreeLLMAPI's gateway-wide reset estimate as a provider reset.
    // `free-sidekick reset <route>` (e.g. after granting a provider consent) clears earlier cooldowns.
    const resetAt = Date.parse(history.findLast(e => e.kind === 'cooldown_reset')?.time ?? '') || 0;
    let local = localCooldowns.get(route.id);
    // A reset saved after this limit was observed, possibly by a separate CLI process, clears it here too.
    // Dropping the entry keeps the parallel-worker check in work() consistent and lets a newer limit replace it.
    // Without readable history resetAt is 0, so the in-memory limit still applies.
    if (local && !(local.at > resetAt)) {
      if (localCooldowns.get(route.id) === local) localCooldowns.delete(route.id);
      local = undefined;
    }
    let cooldownUntil = local?.until > Date.now() ? local.until : 0;
    // Why the route is cooling: 'retry-after' when the provider sent that time, otherwise an estimate or adjustment.
    let cooldownBasis = cooldownUntil ? local.basis : undefined;
    for (const attempt of history) {
      if (!Number.isFinite(attempt.cooldown) || !Number.isFinite(new Date(attempt.cooldown).getTime())) continue;
      // Order against resets by when the limit was observed, not when the record was written after it.
      const time = observedAt(attempt);
      if (time <= resetAt) continue;
      const legacy = !attempt.cooldownBasis && route.tier === 'anonymous' && attempt.requests >= 2;
      // A provider Retry-After is honored as stored; inferred and gateway cooldowns are re-checked within six hours.
      const provider = ['retry-after','retry-after-capped'].includes(attempt.cooldownBasis);
      const until = legacy ? time + 60000 : provider ? attempt.cooldown : Math.min(attempt.cooldown, time + maxCooldownMs);
      // The basis always comes from the record that sets the time; a record without one is 'unknown'.
      if (until > Date.now() && until > cooldownUntil) {
        cooldownUntil = until;
        // Only a record saved as capped is known to be shortened. An unmarked older retry-after record may or
        // may not have been cut before saving, so it keeps its stored time under a neutral legacy label.
        cooldownBasis = legacy ? 'legacy-recheck'
          : attempt.cooldownBasis === 'retry-after-capped' ? 'retry-after-truncated'
          : attempt.cooldownBasis === 'retry-after' && !attempt.providerDeadline ? 'retry-after-legacy'
          : attempt.cooldownBasis ?? 'unknown';
      }
    }
    // A reported OpenCode charge blocks the route with no expiry; only `free-sidekick reset <route>` lifts it.
    // A reset saved later, including by a separate `free-sidekick reset` process, also clears this process's block.
    // Only the charged attempt itself is saved with this reason; skips are not saved, so they never renew a block.
    const localBlock = localBlocks.get(route.id);
    const blockedSince = (localBlock && Date.parse(localBlock) > resetAt ? localBlock : undefined) ??
      history.findLast(e => e.reason === 'paid_usage_reported' && Date.parse(e.time) > resetAt)?.time;
    const performance={};
    for (const kind of ['text','source','terminal','image','edit']) {
      const recent=routeOutcomes.filter(e=>e.taskKind===kind).slice(-20);
      const completed=recent.filter(servedAttempt);
      const timed=completed.filter(e=>Number.isFinite(e.elapsedMs) && e.elapsedMs>=0);
      const latestReviews=new Map();
      const logSeeds=kind==='terminal' ? seededLogVerdicts(reviewHistory) : null;
      for(const review of reviewHistory) {
        if(review.taskKind!==kind) continue;
        const key=turnKey(review);
        latestReviews.delete(key);
        latestReviews.set(key,review);
      }
      const turns=[...latestReviews.values()];
      const bySeed=kind==='terminal' ? seededLogReviews(turns) : null;
      const coverageSeeds=kind==='terminal' ? seededLogReviews(turns,'search_coverage') : null;
      const independent=bySeed?.size || coverageSeeds?.size ? turns.filter(review=>{
        const coverage=review.probe?.check==='search_coverage';
        const seed=logFixtureSeed(review,coverage ? 'search_coverage' : 'unrecovered_job');
        return seed===undefined || (coverage ? coverageSeeds : bySeed).get(seed)===review;
      }) : turns;
      const reviews=independent.slice(-20).map(review=>review.verdict);
      performance[kind]={attempts:recent.length, completed:completed.length,
        reviewed:reviews.length,accepted:reviews.filter(v=>v==='accepted').length,
        ...(logSeeds?.size ? {seededLogFixtures:{tested:logSeeds.size,
          accepted:[...logSeeds.values()].filter(verdict=>verdict==='accepted').length}} : {}),
        ...(coverageSeeds?.size ? {seededCoverageFixtures:{tested:coverageSeeds.size,
          accepted:[...coverageSeeds.values()].filter(review=>review.verdict==='accepted').length}} : {}),
        timedCompletions:timed.length,
        meanSuccessMs:timed.length?Math.round(timed.reduce((total,e)=>total+e.elapsedMs,0)/timed.length):null};
    }
    const directKey=directAvailable(route.platform);
    const transport=route.transport==='direct-or-gateway'?(directKey || !enabled.includes(route.id)?'direct':'gateway'):route.transport;
    return {...route, ...(fits?{fits}:{}), ...(card?{card}:{}), transport, effectiveCapabilities, performance, cooldownUntil, ...(cooldownUntil && cooldownBasis ? {cooldownBasis} : {}), ...(blockedSince ? {blockedUntilReset:{reason:'paid_usage_reported',since:blockedSince}} : {}), activeJobs:activeRoutes.get(route.id) || 0, notes:[...notes.values()],
      enabled:transport==='direct'?directKey:transport==='cli'?cliAvailable(route.platform) && !(isOpenCodeCli(route) && openCodeUnusable):enabled.includes(route.id),
      ...(isOpenCodeCli(route) && openCodeUnusable ? {unavailableReason:openCodeUnusable} : {}), lastAttempt,
      ...(needsToolProbe(route)?{toolProbe:toolProbeState(route)}:{}),
      ...(lastReview?{lastAttemptVerdict:lastReview.verdict}:{}),
      ...(latestReview?{lastAnswerReview:{at:latestReview.time??null,taskKind:latestReview.taskKind??null,verdict:latestReview.verdict}}:{}),
      // Annotated per read; the stored observation is not changed.
      ...(lastObservedQuota?{lastObservedQuota:annotateQuotaFreshness(lastObservedQuota)}:{}),
      observedTools:[...new Set(history.flatMap(e => e.tools || []))]};
  });
}
function capabilityNoteSummary(route) {
  return route.notes.map(({capability,supported,source,time})=>({capability,supported,source:source??null,recordedAt:time??null}));
}
export async function capabilityReport({view='full'}={}) {
  if(!['summary','full'].includes(view)) throw Error('Expected summary or full capability view');
  if(view==='full') return catalog();
  // One history read serves the configured routes and the discovery-only history below.
  const entries=await observations(workerHistoryPath);
  const all=await catalog(routes,entries);
  const now=Date.now();
  const enabled=all.filter(route=>route.enabled);
  const groups=new Map();
  let readyRoutes=0;
  for(const route of enabled) {
    const models=groups.get(route.platform) ?? [];
    const cooling=route.cooldownUntil>now;
    const blocked=Boolean(route.blockedUntilReset);
    if(!cooling && !blocked) readyRoutes++;
    const attempt=route.lastAttempt;
    let lastResult=null;
    const failed=attempt && failedAttempt(attempt);
    if(attempt && (failed || servedAttempt(attempt))) {
      lastResult={at:attempt.time??null,status:failed?'failed':'completed',toolCalls:attempt.tools?.length??0};
      if(failed) lastResult.reason=attempt.reason || 'worker_error';
      else if(route.lastAttemptVerdict) lastResult.verdict=route.lastAttemptVerdict;
    }
    const observedTasks=Object.entries(route.performance).filter(([,stats])=>stats.attempts || stats.reviewed);
    models.push({id:route.id,model:route.model,tier:route.tier,capabilities:route.effectiveCapabilities,
      ...(observedTasks.length?{performance:Object.fromEntries(observedTasks)}:{}),
      ...(route.card?{card:route.card}:{}),...(route.fits?{bestFor:route.fits}:{}),
      ...(route.notes.length?{capabilityNotes:capabilityNoteSummary(route)}:{}),
      ...(route.lastAnswerReview?{lastAnswerReview:route.lastAnswerReview}:{}),
      ...(route.lastObservedQuota?{lastObservedQuota:route.lastObservedQuota}:{}),
      status:blocked?'blocked_until_reset':cooling?'cooldown':'ready_to_try',lastResult,
      ...(blocked?{blockedUntilReset:route.blockedUntilReset,remediation:'free-sidekick reset '+route.id}
        :cooling?{retryAt:new Date(route.cooldownUntil).toISOString()}:{})});
    groups.set(route.platform,models);
  }
  const discovered=await discoveredModelHistory(entries);
  return {observedAt:new Date(now).toISOString(),configuredProviders:groups.size,enabledRoutes:enabled.length,
    readyRoutes,fallbackPolicy:await projectFallbackPolicy(),providers:Array.from(groups,([provider,models])=>({provider,models})),
    ...(discovered?{discoveredModelHistory:discovered}:{})};
}
// Past results for exact OpenRouter free models that ran only through discovery (never a curated route). Read from
// saved history alone: no discovery request, and nothing here says the model is available or capable now. These
// rows never count toward enabled or ready routes and never appear in rosters.
const DISCOVERED_HISTORY_LIMIT=20;
async function discoveredModelHistory(entries) {
  const curated=new Set(routes.filter(route=>route.platform==='openrouter').map(route=>route.model));
  const lastSeen=new Map();
  const lastAttempt=new Map();
  for(const e of entries) {
    if(e.route!==e.model || typeof e.model!=='string' || !freeModelId.test(e.model) || curated.has(e.model)) continue;
    const time=Date.parse(e.time);
    const timestamp=Number.isFinite(time)?time:-Infinity;
    if(!e.kind && e.platform==='openrouter') {
      lastAttempt.set(e.model,Math.max(lastAttempt.get(e.model)??-Infinity,timestamp));
    } else if(e.kind!=='capability' || (e.platform!=null && e.platform!=='openrouter') || e.source!==openRouterNoteSource(e.model) ||
      typeof e.supported!=='boolean' || typeof e.capability!=='string' || !capabilityName.test(e.capability)) continue;
    lastSeen.set(e.model,Math.max(lastSeen.get(e.model)??-Infinity,timestamp));
  }
  if(!lastSeen.size) return null;
  const latest=[...lastSeen].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0])).slice(0,DISCOVERED_HISTORY_LIMIT);
  // The same per-task aggregation as configured routes, over the same in-memory history.
  const rows=await catalog(latest.map(([model])=>({id:model,profile:model,model,platform:'openrouter',transport:'direct',
    tier:'free-model',capabilities:[]})),entries);
  const models=rows.map(row=>{
    const observedAt=lastAttempt.get(row.model);
    const observedTasks=Object.entries(row.performance).filter(([,stats])=>stats.attempts || stats.reviewed);
    return {model:row.model,lastObservedAt:Number.isFinite(observedAt)?new Date(observedAt).toISOString():null,
      ...(observedTasks.length?{performance:Object.fromEntries(observedTasks)}:{}),
      ...(row.notes.length?{capabilityNotes:capabilityNoteSummary(row)}:{}),
      ...(row.lastAnswerReview?{lastAnswerReview:row.lastAnswerReview}:{})};
  });
  return {total:lastSeen.size,models,
    note:'Saved research and past attempts. lastObservedAt is the latest attempt time. Current availability requires a fresh check. Try one with onlyRoute set to its exact ID.'};
}
// A compact line per enabled model, read by the parent in the delegate tool description.
// Kept short because hosts resend tool descriptions on every turn.
// When no enabled route is ready, say why, in one short text for both tool surfaces. A cooldown may follow a
// rate limit, a consent wait or another provider reply, and retryAt is not always given (a blocked route rules
// it out). A block follows a provider-reported cost; review it with the user before a reset.
function noReadyRoute(enabled) {
  const blocked=enabled.filter(route=>route.blockedUntilReset).map(route=>route.id);
  const cooldown='on cooldown; check retryAt when present';
  if(!blocked.length) return `No free model is ready: all ${cooldown}.`;
  return `No free model is ready: ${blocked.join(', ')} blocked after provider-reported positive cost; `+
    `review it with the user before free-sidekick reset <route>${blocked.length<enabled.length?`; the rest ${cooldown}`:''}.`;
}
export async function modelRoster({compact=false}={}, snapshot) {
  const all=(snapshot ?? await catalog()).filter(route=>route.enabled);
  if(!all.length) return compact?'No free model is available right now.':'No free model is configured yet. Run `free-sidekick doctor` for setup steps.';
  // Routes cooling down for more than an hour are not useful this session.
  const now=Date.now();
  const horizon=now+3600000;
  const enabled=all.filter(route=>!route.blockedUntilReset && !(route.cooldownUntil>horizon));
  if(!enabled.length) return noReadyRoute(all);
  if(compact) {
    const tag=route=>[route.cooldownUntil>now?'cooldown':null,route.card?.speed,...(route.fits??[]),...(route.effectiveCapabilities.includes('vision')?['vision']:[])].filter(Boolean).join(',');
    return 'Models (route IDs for onlyRoute or prefer): '+enabled.map(route=>`${route.id}(${tag(route)})`).join(' ');
  }
  const heading=enabled.some(route=>route.cooldownUntil>now)?'Free models: ':'Free models now: ';
  return heading+enabled.map(route=>{
    const card=route.card??{};
    const fit=route.fits?.length?', suggested for '+route.fits.join('/'):'';
    const reviewed=Object.entries(route.performance??{})
      .filter(([,stats])=>stats.reviewed>0)
      .map(([kind,stats])=>`${kind} ${stats.accepted}/${stats.reviewed}`);
    const evidence=reviewed.length?', recent answers accepted: '+reviewed.join(', '):'';
    const vision=route.effectiveCapabilities.includes('vision')?', vision':'';
    return `${route.id} = ${card.name??route.model} (${route.cooldownUntil>now?'cooldown, ':''}${card.speed??'?'}${vision}${fit}${evidence}): ${card.summary??''}`.trim();
  }).join(' | ');
}
export async function reviewAnswer({delegationId,turn,verdict}, probe) {
  if(typeof delegationId!=='string' || !Number.isSafeInteger(turn) || turn<1 || !['accepted','incorrect'].includes(verdict)) throw Error('Expected a delegation ID, a positive turn and an accepted or incorrect verdict');
  const history=(await observations(workerHistoryPath)).filter(e=>e.delegationId===delegationId && (e.turn??1)===turn);
  const receipt=history.findLast(e=>servedAttempt(e) && e.taskKind);
  const route=receipt && (routes.find(r=>sameProvider(receipt,r) && r.profile===receipt.route && r.model===receipt.model) ??
    (receipt.platform==='openrouter' && receipt.route===receipt.model && freeModelId.test(receipt.model)?{platform:'openrouter',profile:receipt.route,model:receipt.model}:null));
  if(!route) throw Error('No completed worker receipt for this delegation and turn');
  const taskKind=receipt.tools?.includes('propose_line_edit')?'edit':receipt.taskKind;
  const previous=history.findLast(e=>e.kind==='answer_review' && sameProvider(e,route) && e.route===route.profile && e.model===route.model);
  if(previous?.verdict!==verdict) await record(route,{kind:'answer_review',delegationId,turn,taskKind,verdict,...(probe ? {probe} : {})});
  return {delegationId,turn,provider:route.platform,route:route.profile,model:route.model,taskKind,verdict};
}
export async function resetCooldown(routeId) {
  const route=routes.find(r=>r.id===routeId);
  if(!route) throw Error('Unknown route ID: '+routeId);
  localCooldowns.delete(route.id);
  localBlocks.delete(route.id);
  await record(route,{kind:'cooldown_reset'});
  return {route:route.id,model:route.model,reset:true};
}
const capabilityName=/^[a-z][a-z0-9_-]{0,31}$/;
const openRouterNoteSource=model=>'https://openrouter.ai/api/v1/models/'+model+'/endpoints';
export async function remember({model,capability,supported,source}) {
  const catalogSource=openRouterNoteSource(model);
  const route=routes.find(r=>r.id===model || (r.platform==='openrouter' && r.model===model)) ??
    (freeModelId.test(model) && source===catalogSource?{platform:'openrouter',model,profile:model,source:catalogSource}:null);
  if(!route || typeof capability!=='string' || !capabilityName.test(capability) || typeof supported!=='boolean') throw Error('Invalid capability note');
  const url=new URL(source);
  if(url.protocol!=='https:' || url.origin!==new URL(route.source).origin || url.username || url.password || url.search || url.hash) throw Error('Use an official provider documentation URL');
  await record(route,{kind:'capability',capability,supported,source:url.href});
  return {recorded:true,model,capability,supported};
}
async function record(route, details) {
  await mkdir(path.dirname(workerHistoryPath),{recursive:true});
  await appendFile(workerHistoryPath,JSON.stringify({time:new Date().toISOString(),sessionId:currentSession(),platform:route.platform,route:route.profile,model:route.model,...details})+'\n');
}
// Routing history is advisory. A locked, full or read-only history file must never
// turn a finished worker answer into a failed delegation.
async function recordQuietly(route, details) {
  try { await record(route, details); }
  catch (error) { process.stderr.write(`free-sidekick: could not save routing history (${error.code ?? error.message})\n`); }
}
const fn = (name,description,properties,required) => ({type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}});
const str = {type:'string'};
const proposeLineTool=fn('propose_line_edit','Return one replacement for a numbered source line. Copy the original line exactly, including indentation. The parent reviews the change.',{file:str,line:{type:'integer',minimum:1},before:str,after:str},['file','line','before','after']);
const jsonDocument=/\.(?:json|sarif)$/i;
const jsonRecords=/\.(?:jsonl|ndjson)$/i;
const isJsonFile=file=>jsonDocument.test(file) || jsonRecords.test(file);
const checkJsonTool=fn('check_json','Validate a complete supplied JSON file or every nonblank JSONL/NDJSON record locally. Returns the first parser error with its location when available.',{file:str},['file']);
const readJsonTool=fn('read_json_value','Look up a field in a complete JSON or SARIF document by exact JSON Pointer, e.g. /jobs/317/status. Use ~1 for / and ~0 for ~ in keys. Returns a scalar or container size. To discover object keys, pass keyStart=0 (empty pointer for root); continue at nextKeyStart. A null key slot indicates an oversized name. For string text, pass stringStart=0 and continue at nextStringStart (UTF-16 offsets).',{file:str,pointer:str,keyStart:{type:'integer',minimum:0},stringStart:{type:'integer',minimum:0}},['file','pointer']);
const findJsonTool=fn('find_json_records','Find array indices with an exact scalar field value. Use a JSON Pointer to the array (empty string for root), either a literal field name (field) or a row-relative JSON Pointer (fieldPointer), and a JSON literal as text (e.g. 42 for a number, \"job-42\" including quotes for a string). Numeric spelling must match. Continue at nextStart when present.',{file:str,pointer:str,field:str,fieldPointer:str,literal:str,start:{type:'integer',minimum:0}},['file','pointer','literal']);
const jsFile=/\.[cm]?js$/i;
const checkJsTool=fn('check_js','Check the supplied JavaScript snapshot with node --check. For .js, set mode when the project uses CommonJS. Default is module for .js and .mjs, commonjs for .cjs.',{file:str,mode:{type:'string',enum:['module','commonjs']}},['file']);
const readCaptureTool=fn('read_file','Read the complete numbered terminal capture.',{file:{type:'string',enum:['<terminal>']}},['file']);
const functions = [
  fn('overview','Inspect distributed samples, symbols, errors and total line counts across the full file.',{file:str},['file']),
  fn('read_file','Read up to 80 numbered lines. Pass a one-based UTF-16 column from search_text to read up to 1024 UTF-16 code units on one line. The result gives nextColumn when more text follows.',{file:str,line:{type:'integer',minimum:1},column:{type:'integer',minimum:1}},['file']),
  fn('search_text','Find a literal within one line. Set countOnly=true for exact matching and scanned line counts over the selected range, ignoring the hit limit. Set secondText for inclusive counts of each literal, both and either. Set sampleLimit (1-6, one file) to count all matching rows and include the first matching source line numbers in scan order. Set fieldNumber to count rows whose one-based space/tab-delimited field exactly equals text. Rows missing the field are counted separately. Set countOccurrences=true to also count non-overlapping literal occurrences (implies countOnly). Set limit=1 for one match and file with reverse=true for the latest first. With file, line is the inclusive starting line in either direction. A single supplied file is selected automatically. Continue with the same direction at the returned continuation line. Hits start with file:line:column. Pass the one-based UTF-16 column directly to read_file.',{text:{type:'string',minLength:1},secondText:{type:'string',minLength:1},file:str,line:{type:'integer',minimum:1},reverse:{type:'boolean'},countOnly:{type:'boolean'},sampleLimit:{type:'integer',minimum:1,maximum:6},fieldNumber:{type:'integer',minimum:1},countOccurrences:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:30,default:30}},['text']),
];
function permittedRelativePath(rel) {
  return !path.isAbsolute(rel) && !rel.split(path.sep).some(s=>s.startsWith('.') || /^(?:credentials|secrets?)(?:[.-]|$)/i.test(s)) && !/\.(?:pem|key|dpapi|pfx|db)$/i.test(rel);
}

export async function listWorkspace({directory='.',query='',after}={}) {
  if(typeof directory!=='string' || path.isAbsolute(directory) || directory.includes(':') || typeof query!=='string' || query.length>200) throw Error('Expected a relative directory and a filename query');
  const root=await realpath(process.env.SIDEKICK_ROOT);
  if(after!==undefined && (typeof after!=='string' || !after)) throw Error('Expected the previous workspace page cursor');
  const resolved=await realpath(path.resolve(root,directory));
  const rel=path.relative(root,resolved);
  if(!permittedRelativePath(rel)) throw Error('Directory outside permitted source scope');
  const entries=[];
  let matches=0;
  const term=query.toLowerCase();
  for await(const entry of await opendir(resolved)) {
    if(!entry.name.toLowerCase().includes(term) || (!entry.isFile() && !entry.isDirectory())) continue;
    const relative=path.join(rel,entry.name);
    if(!permittedRelativePath(relative)) continue;
    const name=relative.split(path.sep).join('/');
    if(after!==undefined && compareWorkspaceNames(name,after)<=0) continue;
    matches++;
    entries.push({path:name,type:entry.isDirectory()?'directory':'file'});
    // Keep only the earliest page candidates while scanning in filesystem order.
    if(entries.length===200) entries.sort(comparePaths).length=100;
  }
  entries.sort(comparePaths);
  if(matches<=100) return {entries,truncated:false};
  entries.length=100;
  return {entries,truncated:true,nextAfter:entries[99].path};
}
function compareWorkspaceNames(a,b) {
  return a.localeCompare(b) || (a<b ? -1 : a>b ? 1 : 0);
}
const comparePaths=(a,b)=>compareWorkspaceNames(a.path,b.path);

async function snapshot(files,images) {
  const root = await realpath(process.env.SIDEKICK_ROOT);
  const items = new Map();
  const pictures=[];
  let total=0;
  for (const file of [...files,...images]) {
    if (typeof file !== 'string' || path.isAbsolute(file) || file.includes(':')) throw Error('Expected a relative workspace file');
    const candidate = path.resolve(root,file);
    try {
      const resolved = await realpath(candidate);
      const rel = path.relative(root,resolved);
      if (!permittedRelativePath(rel)) throw Error('File outside permitted source scope');
      const info = await stat(resolved);
      total+=info.size;
      if (!info.isFile() || info.size>16*1024*1024 || total>32*1024*1024) throw Error('Maximum input is 16 MiB per file and 32 MiB total');
      if(images.includes(file)) {
        if(info.size>3*1024*1024) throw Error('Image exceeds 3 MiB');
        const bytes=await readFile(resolved);
        const png=bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
        const jpeg=bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
        if(!png && !jpeg) throw Error('Expected a PNG or JPEG image');
        pictures.push({type:'image_url',image_url:{url:'data:image/'+(png?'png':'jpeg')+';base64,'+bytes.toString('base64')}});
        continue;
      }
      const bytes=await readFile(resolved);
      if(isJsonFile(file) && !isUtf8(bytes)) throw Error('Invalid UTF-8 in supplied JSON file: '+JSON.stringify(file));
      const data=bytes.toString('utf8');
      if (data.includes('\0')) throw Error('Expected a text file');
      items.set(file,isLog(file)?terminalRecords(data):data);
    } catch (error) {
      if (error.code==='ENOENT' || error.code==='ENOTDIR') {
        if (!permittedRelativePath(path.relative(root,candidate))) throw Error('File outside permitted source scope');
        throw Error('Workspace input not found: '+JSON.stringify(file)+'. Locate or restore the input and retry with its workspace-relative path.');
      }
      throw error;
    }
  }
  return {items,pictures,imagePathsInOrder:images,lineStarts:new Map()};
}
const isLog=file=>/\.(?:log|out|stderr|stdout)$/i.test(file);
function publicDocumentUrl(source) {
  if(typeof source!=='string' || source.length>2048) throw Error('Expected a public GitHub document URL');
  const url=new URL(source);
  if(url.protocol!=='https:' || url.username || url.password || url.port || url.search)
    throw Error('Expected an uncredentialed HTTPS GitHub document URL');
  const repository=/^\/([\w.-]+)\/([\w.-]+)\/?$/.exec(url.pathname);
  if(url.hostname==='github.com' && repository && !url.hash) return {url:new URL('https://api.github.com/repos/'+repository[1]+'/'+repository[2]+'/readme')};
  if(url.hostname==='github.com' && /^\/[^/]+\/[^/]+\/blob\//.test(url.pathname)) {
    url.hostname='raw.githubusercontent.com';
    url.pathname=url.pathname.replace(/^(\/[^/]+\/[^/]+)\/blob\//,'$1/');
  }
  const anchoredExcerpt=url.hash && /\.(?:pyi?|xml)$/i.test(url.pathname);
  if(url.hostname!=='raw.githubusercontent.com' || !/^\/[^/]+\/[^/]+\/[^/]+\/.+/.test(url.pathname) || !(readableDocumentPath(url.pathname) || anchoredExcerpt))
    throw Error('Expected a public GitHub Markdown, reStructuredText, AsciiDoc, CITATION.cff, CITATION.bib or text file, or a Python source, Python stub or XML file with a line anchor');
  if(!url.hash) return {url};
  const match=/^#L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(url.hash);
  if(!match) throw Error('Expected a GitHub line anchor such as #L10-L15');
  const first=Number(match[1]),last=Number(match[2]??match[1]);
  if(!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last<first) throw Error('Invalid document line range');
  url.hash='';
  return {url,first,last};
}
async function readPublicDocument(source,url,signal) {
  const timeout=AbortSignal.timeout(12000);
  const repository=url.hostname==='api.github.com';
  const response=await fetch(url,{redirect:'error',credentials:'omit',signal:signal?AbortSignal.any([signal,timeout]):timeout});
  if(!response.ok || !response.body) throw Error('Public document returned HTTP '+response.status);
  const chunks=[];
  let bytes=0;
  for await(const chunk of response.body) {
    bytes+=chunk.byteLength;
    if(bytes>(repository?1024:512)*1024) throw Error('Public document exceeds 512 KiB');
    chunks.push(chunk);
  }
  const decoder=new TextDecoder('utf-8',{fatal:true});
  const text=decoder.decode(Buffer.concat(chunks));
  if(!repository) return {text};
  const readme=JSON.parse(text);
  const repoPath=new URL(source).pathname.replace(/\/$/,'');
  if(typeof readme.html_url!=='string' || !readme.html_url.toLowerCase().startsWith('https://github.com'+repoPath.toLowerCase()+'/blob/') ||
    readme.encoding!=='base64' || typeof readme.content!=='string') throw Error('GitHub returned an unreadable README');
  const file=Buffer.from(readme.content,'base64');
  if(file.length>512*1024) throw Error('Public document exceeds 512 KiB');
  if(file.length!==readme.size) throw Error('GitHub returned an incomplete README');
  return {citation:readme.html_url,text:decoder.decode(file)};
}
async function addPublicDocuments(input,docs,signal) {
  const downloads=new Map();
  const rangesByDownload=new Map();
  for(const [source,{url,first,last}] of docs) {
    let doc=downloads.get(url.href);
    if(!doc) {
      doc=await readPublicDocument(source,url,signal);
      downloads.set(url.href,doc);
    }
    const citation=doc.citation ?? source;
    const ranges=rangesByDownload.get(url.href) ?? [];
    const begin=first ?? 1, end=last ?? Infinity;
    if(ranges.some(range=>range.citation!==citation && begin<=range.end && range.begin<=end)) input.overlappingPublicInputs=true;
    ranges.push({citation,begin,end});
    rangesByDownload.set(url.href,ranges);
    if(first===undefined) {
      input.items.set(citation,doc.text);
      continue;
    }
    const lines=sourceRecords(doc.text);
    if(last>lines.length) throw Error('Document line range exceeds source length');
    input.items.set(citation,lines.slice(first-1,last).join('\n'));
    input.lineStarts.set(citation,first);
  }
}
function sourceRecords(text,isExcerpt=false) {
  const lines=text.split(/\r\n|[\r\n]/);
  // Linked excerpts are already split and rejoined, so their final blank record is real.
  if(!isExcerpt && lines.at(-1)==='') lines.pop();
  return lines;
}
function terminalRecords(text) {
  return stripVTControlCharacters(text).replace(/\r\n?/g,'\n');
}
const citationSegments=new Intl.Segmenter('en',{granularity:'grapheme'});
export const citationPreviewLimit=300;
function citationPreview(record,column) {
  const limit=citationPreviewLimit;
  if(record.length<=limit) return {text:record};
  // Include the code point at the cutoff without passing a potentially huge line to ICU.
  const prefix=record.slice(0,limit+2);
  const end=citationSegments.segment(prefix).containing(limit).index;
  if(Number.isSafeInteger(column) && column>end && column<=record.length) {
    // Search and read tools report one-based UTF-16 columns. Keep the full grapheme at the start.
    const start=citationSegments.segment(record).containing(column-1).index;
    if(start>0) {
      const tail=record.slice(start,start+limit+2);
      const length=tail.length<=limit ? tail.length : citationSegments.segment(tail).containing(limit).index;
      return {column:start+1,text:tail.slice(0,length),truncated:true};
    }
  }
  return {text:record.slice(0,end),truncated:true};
}
function publicDocumentAliases(filenames) {
  // Workers often shorten a public link to its basename or drop the line anchor.
  // Resolve only within this turn's supplied inputs. Collisions require the exact key.
  const publicAliases=new Map();
  for(const file of filenames) {
    const publicFile=file.startsWith('https://');
    const base=publicFile ? file.split('#')[0] : file;
    const aliases=new Set([path.posix.basename(base.replaceAll('\\','/'))]);
    if(publicFile) aliases.add(base);
    for(const alias of aliases) {
      publicAliases.set(alias,publicFile && !publicAliases.has(alias) ? file : null);
    }
  }
  return publicAliases;
}
export function replayTerminalCitations(answer, terminalOutput, savedSourceLines, {fullLines=false, showUnknownMarkers=false}={}) {
  const capture=terminalRecords(terminalOutput);
  const lines=Array.isArray(savedSourceLines) || fullLines ? sourceRecords(capture) : undefined;
  if (Array.isArray(savedSourceLines)) {
    for (const row of savedSourceLines) {
      if (row?.file!=='<terminal>') continue;
      const column=row.column ?? 1;
      if (!Number.isSafeInteger(row.line) || row.line<1 || !Number.isSafeInteger(column) ||
          column<1 || typeof row.text!=='string') throw Error('Invalid saved terminal quote.');
      const record=lines[row.line-1];
      const matches=record!==undefined && (row.truncated===true
        ? column-1<=record.length && record.startsWith(row.text,column-1)
        : column===1 && record===row.text);
      if (!matches) throw Error('The supplied log differs from the saved quote at terminal:'+row.line+'.');
    }
  }
  const evidence=citedSourceLines(answer, {
    items:new Map([['<terminal>',capture]]), lineStarts:new Map()
  }, showUnknownMarkers);
  if (fullLines) {
    for (const row of evidence.sourceLines ?? []) {
      if (row.truncated) row.fullText=lines[row.line-1];
    }
  }
  return evidence;
}
function citedSourceLines(answer,{items,lineStarts},showUnknownMarkers=false) {
  const files=[...items.keys()];
  const references=[];
  const rangeEnds=new Map();
  const leadingRanges=new Map();
  const records=new Map();
  const outOfRangeCitations=[];
  let outOfRangeCitationsTruncated=false;
  let unknownNumberedSourceCitations=0;
  let invalidTerminalLineRanges=0;
  const unknownMarkerExamples=[];
  let outOfRangeColumnCitations=0;
  function addStart(file,line,last,offset,column,ambiguousExcerpt=false) {
    if(!Number.isSafeInteger(line) || line<1) return;
    references.push({file,line,offset,column});
    const endLine=Number.isSafeInteger(last) ? last : line;
    if(endLine>line) {
      const key=JSON.stringify([file,line]);
      rangeEnds.set(key,Math.max(endLine,rangeEnds.get(key)??0));
    }
    const suppliedStartLine=lineStarts.get(file)??1;
    const suppliedEndLine=suppliedStartLine+linesFor(file).length-1;
    if(ambiguousExcerpt) return;
    if(endLine>=suppliedStartLine && line<=suppliedEndLine) {
      if(line<suppliedStartLine && suppliedStartLine<=suppliedEndLine) {
        references.push({file,line:suppliedStartLine,offset});
        if(!leadingRanges.has(file)) leadingRanges.set(file,{ranges:[],truncated:false});
        const group=leadingRanges.get(file);
        if(!group.ranges.some(r=>r.citedStartLine===line && r.citedEndLine===endLine)) {
          if(group.ranges.length<6) group.ranges.push({citedStartLine:line,citedEndLine:endLine});
          else group.truncated=true;
        }
      }
      return;
    }
    if(outOfRangeCitations.some(c=>c.file===file && c.line===line && c.endLine===endLine)) return;
    if(outOfRangeCitations.length===6) outOfRangeCitationsTruncated=true;
    else outOfRangeCitations.push({file,line,endLine,suppliedStartLine,suppliedEndLine});
  }
  // A citation to "nightly build.log" also matches "build.log" at the same end offset.
  const shortNames=new Map(files.filter(file=>!file.startsWith('https://')).map(file=>[file,file]));
  for(const [name,file] of publicDocumentAliases(files)) {
    if(file && !name.includes('/')) shortNames.set(name,file);
  }
  const names=[...shortNames.keys()].sort((a,b)=>b.length-a.length);
  const localCitationEnds=new Set();
  for(const name of [...names,...files.filter(file=>file.startsWith('https://'))]) {
    const file=shortNames.get(name) ?? name;
    const literal=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const location=name.startsWith('https://')
      ? '(?:'+literal+':|'+literal.split('#')[0]+'(?::|#L(?=\\d+\\b(?:-L\\d+\\b)?(?![:-]))))'
      : name!==file ? literal+'(?::|#L(?=\\d+\\b(?:-L\\d+\\b)?(?![:-])))'
      : file==='<terminal>' ? String.raw`(?:<terminal>|\\<terminal\\>|\\u003[cC]terminal\\u003[eE]):` : literal+':';
    const pattern=new RegExp('(?:^|<cite>|[\\s(<【\u0060\\[\\x22\\x27])[*]{0,3}'+location+'(\\d+)\\b','g');
    for(const m of answer.matchAll(pattern)) {
      if(!name.startsWith('https://')) {
        const end=m.index+m[0].length;
        if(localCitationEnds.has(end)) continue;
        localCitationEnds.add(end);
      }
      const first=Number(m[1]);
      if(!Number.isSafeInteger(first) || first<1) continue;
      const suffix=answer.slice(m.index+m[0].length,m.index+m[0].length+24);
      const anchor=file.startsWith('https://') && m[0].endsWith('#L'+m[1]);
      const range=anchor ? /^-L(\d+)\b/.exec(suffix)
        : /^[-\u2010\u2011\u2013](\d+)\b(?!:)/.exec(suffix);
      const last=Number(range?.[1]);
      if(anchor && range && last<first) continue;
      const columnMatch=!anchor && /^:(\d+)\b/.exec(suffix);
      const column=columnMatch ? Number(columnMatch[1]) : undefined;
      // A bare URL may refer to another supplied excerpt of the same document.
      const ambiguousExcerpt=file.startsWith('https://') && file.includes('#') && !m[0].includes(file+':') &&
        files.some(other=>other!==file && other.split('#')[0]===file.split('#')[0]);
      addStart(file,first,last,m.index,column,ambiguousExcerpt);
      // Broad citations keep their first line. Short ranges fit the six-entry receipt.
      if(!Number.isSafeInteger(last) || last<=first || last-first>=6) continue;
      for(let line=first+1;line<=last;line++) references.push({file,line,offset:m.index,expanded:true});
    }
  }
  if(files.length===1 && files[0].startsWith('https://')) {
    const file=files[0];
    const group=/【(L[1-9]\d*(?:[-–]L[1-9]\d*)?(?:,[ \t]*L[1-9]\d*(?:[-–]L[1-9]\d*)?)*)】/gi;
    for(const match of answer.matchAll(group)) {
      for(const span of match[1].matchAll(/L([1-9]\d*)(?:[-–]L([1-9]\d*))?/gi)) {
        const first=Number(span[1]),last=Number(span[2]??span[1]);
        if(!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last<first) continue;
        addStart(file,first,last,match.index);
        if(last-first<6) {
          for(let line=first+1;line<=last;line++) references.push({file,line,offset:match.index,expanded:true});
        }
      }
    }
    for(const match of answer.matchAll(/\b(?:see\s+|original\s+(?:\*\*)?)line\s+([1-9]\d*)\b/gi)) {
      references.push({file,line:Number(match[1]),offset:match.index});
    }
    // Accept a labeled range only when each quoted line matches at its claimed location.
    const quotedRange=/\blines? ([1-9]\d*)(?:[-–]([1-9]\d*))?:[ \t]*\r?\n((?:[ \t]*`[^`\r\n]+`[ \t]*(?:\r?\n|$)){1,6})/gi;
    const start=lineStarts.get(file)??1;
    for(const match of answer.matchAll(quotedRange)) {
      const first=Number(match[1]),last=Number(match[2]??match[1]);
      const quotes=[...match[3].matchAll(/`([^`\r\n]+)`/g)].map(m=>m[1]);
      if(!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last-first+1!==quotes.length) continue;
      const lines=linesFor(file);
      // Markdown excerpts often omit a common indent. Preserve relative indentation inside the block.
      const firstLine=lines[first-start];
      if(firstLine===undefined || !firstLine.endsWith(quotes[0])) continue;
      const indent=firstLine.slice(0,firstLine.length-quotes[0].length);
      if(/^[ \t]*$/.test(indent) && quotes.every((quote,i)=>lines[first-start+i]===indent+quote)) {
        for(let line=first;line<=last;line++) references.push({file,line,offset:match.index});
      }
    }
  }
  if(files.length===1 && files[0]==='<terminal>') {
    // Some answers name the sole source once, then abbreviate later citations to "(:N)".
    let namedCapture = false;
    for(const match of answer.matchAll(/(?:^|\s)\((<terminal>)?:([1-9]\d*)\)/g)) {
      const line = Number(match[2]);
      if(match[1]) namedCapture = line <= linesFor('<terminal>').length;
      else if(namedCapture) addStart('<terminal>',line,undefined,match.index);
    }
    // A worker can introduce its analysis with a citation heading, e.g. "**Terminal Row 2 (P2):**".
    const rowHeading=/^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?terminal[ \t]+row[ \t]+([1-9]\d*)(?:[ \t]+\([A-Za-z0-9_-]+\))?:(?:\*\*)?[ \t]*\r?$/gim;
    for(const match of answer.matchAll(rowHeading)) {
      addStart('<terminal>',Number(match[1]),undefined,match.index);
    }
    // A bold row label in a list can refer to another table. Require an inline
    // quote from the named capture row before attaching its source text.
    const boldRow=/^[ \t]*[-*][ \t]+\*\*row[^\S\r\n]+([1-9]\d*)\*\*[ \t]+([^\r\n]+)/gim;
    for(const match of answer.matchAll(boldRow)) {
      const line=Number(match[1]);
      const source=linesFor('<terminal>')[line-1];
      if(source && [...match[2].matchAll(/`([^`\r\n]+)`/g)].some(quote=>quote[1].trim() && source.includes(quote[1]))) {
        addStart('<terminal>',line,undefined,match.index);
      }
    }
    // Workers sometimes label verbatim terminal excerpts as rows in a Markdown list.
    const quotedRow=/^[ \t]*[-*][ \t]+row[^\S\r\n]+([1-9]\d*):[ \t]*`([^`\r\n]+)`/gim;
    for(const match of answer.matchAll(quotedRow)) {
      const line=Number(match[1]);
      if(linesFor('<terminal>')[line-1]===match[2]) {
        references.push({file:'<terminal>',line,offset:match.index});
      }
    }
    // Require whitespace after commas so "(lines 1,234)" cannot be read as two references.
    // Workers also use "(terminal:3,5)". Reject groups of three adjacent digits
    // after a comma because they could be thousands separators.
    const lineLists=[
      /\(lines[^\S\r\n]+([1-9]\d*(?:,[^\S\r\n]+[1-9]\d*)+)\)/gi,
      /\(terminal:([1-9]\d*(?:,(?!\d{3}[,)])[ \t]*[1-9]\d*)+)\)/gi,
      /\[terminal:([1-9]\d*(?:,(?!\d{3}[,\]])[ \t]*[1-9]\d*)+)\](?![\[(])/gi,
    ];
    for(const pattern of lineLists) {
      for(const match of answer.matchAll(pattern)) {
        for(const digits of match[1].matchAll(/\d+/g)) {
          const line=Number(digits[0]);
          if(Number.isSafeInteger(line)) addStart('<terminal>',line,undefined,match.index);
        }
      }
    }
    // Count occurrences separately from line-range errors: only source 1 maps to this capture.
    for(const match of answer.matchAll(/【([1-9]\d*)(?:†L[1-9]\d*(?:[-\u2010\u2011\u2013]L[1-9]\d*)?|:[1-9]\d*†L[1-9]\d*|:[1-9]\d*(?:[-\u2010\u2011\u2013][1-9]\d*)?)】/g)) {
      if(match[1]==='1') continue;
      unknownNumberedSourceCitations++;
      if(showUnknownMarkers && unknownMarkerExamples.length<6) {
        const marker=match[0];
        unknownMarkerExamples.push(marker.length<=100 ? marker : marker.slice(0,99)+'\u2026');
      }
    }
    // With one capture, source 1 and a standalone "(lines 1-2)" citation are unambiguous.
    const ranges=[
      /【read_file line(?:=|[ \t]+)([1-9]\d*)(?:[-\u2010\u2011\u2013]([1-9]\d*))?】/g,
      /(?:^|[\s(;`,|\[])(\*\*|["'])?terminal[\u00a0\u202f]*:[\u00a0\u202f]*(?<first>[1-9]\d*)(?:[-\u2010\u2011\u2013](?<last>[1-9]\d*)|:(?<column>\d+))?\1(?=$|【|[\s;!?)`|\]]|,(?!\d)|\.(?=\s|$))/gi,
      /\(terminal(?:(?::[^\S\r\n]+lines?)|(?:[^\S\r\n]+rows?))?[^\S\r\n]+([1-9]\d*)(?:[-\u2010\u2011\u2013]([1-9]\d*))?\)/gi,
      /\(term:([1-9]\d*)(?:[-\u2010\u2011\u2013]([1-9]\d*))?\)/gi,
      /【1†L([1-9]\d*)(?:[-\u2010\u2011\u2013]L([1-9]\d*))?】/g,
      /【(?:1|terminal):([1-9]\d*)(?:[-\u2010\u2011\u2013]([1-9]\d*))?】/gi,
      /\(lines\s+([1-9]\d*)\s*[-\u2010\u2011\u2013]\s*([1-9]\d*)\)/gi,
    ];
    for(const pattern of ranges) {
      for(const match of answer.matchAll(pattern)) {
        if(match.groups && (match[0].startsWith('[') || match[0].startsWith('('))) {
          const end=match.index+match[0].length;
          // Let the delimited-list parser validate the whole numeric list.
          if(answer[end]===',' && /^,[ \t]*\d/.test(answer.slice(end))) continue;
          if(match[0].startsWith('[') && answer[end]===']' && ['(', '['].includes(answer[end+1])) continue;
        }
        const first=Number(match.groups ? match.groups.first : match.at(-2));
        if(match.groups?.column!==undefined) {
          addStart('<terminal>',first,undefined,match.index,Number(match.groups.column));
          continue;
        }
        const last=Number((match.groups ? match.groups.last : match.at(-1)) ?? first);
        if(!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last<first) {
          invalidTerminalLineRanges++;
          continue;
        }
        addStart('<terminal>',first,last,match.index);
        if(last-first<6) {
          for(let line=first+1;line<=last;line++) references.push({file:'<terminal>',line,offset:match.index,expanded:true});
        }
      }
    }
  }
  if(items.size===1 && (files[0]==='<terminal>' || isLog(files[0]))) {
    for(const m of answer.matchAll(/\bline\s+[*_\x60]*(\d+)\b/gi)) {
      // A traceback can cite a source file's line number inside a log.
      const prefix=answer.slice(Math.max(0,m.index-128),m.index);
      if(prefix.endsWith('【read_file ')) continue;
      if(/[\w.-]+\.\w+["'\x60]?[,]?\s+(?:at\s+)?$/i.test(prefix)) continue;
      references.push({file:files[0],line:Number(m[1]),offset:m.index});
    }
  }
  const excerpts=[];
  function linesFor(file) {
    if(!records.has(file)) records.set(file,sourceRecords(items.get(file),lineStarts.has(file)));
    return records.get(file);
  }
  const multipleLogs=files.length>1 && files.every(isLog);
  if(multipleLogs) {
    // Some workers use file headings and put only the line number and verbatim record in each bullet.
    const quoted=/^[ \t]*[-*] +(?:\*\*)?line +(\d+)(?:\*\*)?:[ \t]*`([^`\r\n]+)`/gim;
    for(const match of answer.matchAll(quoted)) {
      const line=Number(match[1]);
      const matches=files.filter(file=>linesFor(file)[line-(lineStarts.get(file)??1)]===match[2]);
      if(matches.length===1) references.push({file:matches[0],line,offset:match.index});
    }
  }
  const expandedExcerpts=new Set();
  const matchedRows=new Set();
  let sourceLinesTruncated=false;
  const maxExcerpts=multipleLogs?12:6;
  let extraSpace=1800; // JSON characters, including filenames and escaping.
  for(const {file,line,column,expanded} of references.sort((a,b)=>a.offset-b.offset)) {
    const lines=linesFor(file);
    const index=line-(lineStarts.get(file)??1);
    if(index<0 || index>=lines.length) continue;
    const record=lines[index];
    if(column!==undefined && (!Number.isSafeInteger(column) || column<1 || column>record.length)) {
      outOfRangeColumnCitations++;
      continue;
    }
    matchedRows.add(JSON.stringify({file,line}));
    if(excerpts.length===maxExcerpts && (multipleLogs || !expandedExcerpts.size) &&
       !excerpts.some(e=>e.file===file && e.line===line)) {
      sourceLinesTruncated=true;
      continue;
    }
    const entry={file,line,...citationPreview(record,column)};
    const existing=excerpts.find(e=>e.file===file && e.line===line && e.column===entry.column);
    if(existing) {
      if(!expanded) expandedExcerpts.delete(existing);
      continue;
    }
    const citedEndLine=rangeEnds.get(JSON.stringify([file,line]));
    const suppliedEndLine=(lineStarts.get(file)??1)+lines.length-1;
    if(citedEndLine>suppliedEndLine) entry.partialRange={citedEndLine,suppliedEndLine};
    else if(citedEndLine-line>=6) entry.citedEndLine=citedEndLine;
    const leading=leadingRanges.get(file);
    if(index===0 && leading) {
      const [first,...others]=leading.ranges;
      entry.leadingRange={...first,suppliedStartLine:line,suppliedEndLine};
      if(others.length) entry.additionalLeadingRanges=others;
      if(leading.truncated) entry.leadingRangesTruncated=true;
    }
    const size=JSON.stringify(entry).length+1;
    if(excerpts.length===maxExcerpts || (excerpts.length>=6 && extraSpace<=0)) {
      sourceLinesTruncated=true;
      // Keep explicit starts ahead of optional range context in a six-row receipt.
      if(multipleLogs || !expandedExcerpts.size) continue;
      if(expanded) continue;
      const displaced=excerpts.findLastIndex(e=>expandedExcerpts.has(e));
      expandedExcerpts.delete(excerpts[displaced]);
      excerpts.splice(displaced,1);
    }
    if(excerpts.length>=6 && size>extraSpace) {
      sourceLinesTruncated=true;
      continue;
    }
    excerpts.push(entry);
    if(expanded) expandedExcerpts.add(entry);
    extraSpace-=size;
  }
  if(sourceLinesTruncated) {
    for(const {file,line} of excerpts) matchedRows.delete(JSON.stringify({file,line}));
  }
  return {...(excerpts.length?{sourceLines:excerpts}:{}),
    ...(sourceLinesTruncated?{sourceLinesTruncated:true,sourceRowsOmitted:matchedRows.size}:{}),
    ...(sourceLinesTruncated && matchedRows.size?{firstOmittedSourceRow:JSON.parse(matchedRows.values().next().value)}:{}),
    ...(outOfRangeColumnCitations?{outOfRangeColumnCitations}:{}),
    ...(invalidTerminalLineRanges?{invalidTerminalLineRanges}:{}),
    ...(unknownNumberedSourceCitations?{unknownNumberedSourceCitations}:{}),
    ...(unknownMarkerExamples.length?{unknownMarkerExamples}:{}),
    ...(outOfRangeCitations.length?{outOfRangeCitations}:{}),
    ...(outOfRangeCitationsTruncated?{outOfRangeCitationsTruncated:true}:{})};
}
function excerpt(line,index,width) {
  let start=Math.max(0,index-Math.floor(width/4));
  let end=Math.min(line.length,start+width);
  if(start===0 && end===line.length) return line;
  const segments=citationSegments.segment(line);
  if(start>0) {
    const first=segments.containing(start);
    if(first.index<start) {
      const after=first.index+first.segment.length;
      // Keep a matching cluster that still fits when the left edge moves back.
      start=after<=index ? after : first.index;
      if(after>index) end=Math.min(line.length,start+width);
    }
  }
  if(end<line.length) end=segments.containing(end).index;
  return (start?'…':'')+line.slice(start,end)+(end<line.length?'…':'');
}
// Receipts retain only fixed diagnostic labels. Tool errors can quote private input.
const invalidSearchText='Supply a nonempty string in the text argument';
const multilineSearchError='Search for text on one line, then use read_file to check adjacent lines';
const toolFailureLabels=new Map([
  [multilineSearchError,'multiline_search'],
  [invalidSearchText,'invalid_search_text'],
  ['File was not supplied by the parent','file_not_supplied'],
  ['Invalid starting line','invalid_line'],
  ['Line outside supplied range','invalid_line'],
  ['Supply a file and a valid starting source line','invalid_line'],
  ['Expected a slash-prefixed JSON Pointer','invalid_json_pointer'],
  [ambiguousJsonField,'ambiguous_json_field'],
  ['JSON field not found','unknown_json_field'],
  ['Expected a field and JSON scalar literal','invalid_json_match'],
  ['Invalid array start','invalid_json_start'],
  ['Expected a JSON array','expected_json_array'],
  ['Expected a JSON object','expected_json_object'],
  ['Invalid object key start','invalid_json_start'],
  ['Invalid starting column','invalid_column'],
  ['Position outside line','invalid_column'],
  ['Search limit must be an integer from 1 to 30','invalid_search_limit'],
  ['reverse must be a boolean','invalid_search_direction'],
  ['countOnly must be a boolean','invalid_search_count_mode'],
  ['countOccurrences must be a boolean','invalid_search_count_mode'],
  ['Supply a file for reverse search','missing_search_scope'],
  ['Unknown tool or unsupported file','unsupported_tool_or_file']
]);

// Clamp a UTF-16 slice boundary and move it before a surrogate pair if it splits one.
function codePointBoundary(line, limit) {
  if(limit>=line.length) return line.length;
  return line.codePointAt(limit-1)>0xffff ? limit-1 : limit;
}

const multiFileSearchNotice='[More matches exist. Search each file separately to see all matches.]';

async function tool(name,args,items,lineStarts,overlappingPublicInputs) {
  if (name === 'search_text') {
    if(typeof args.text!=='string' || args.text.length===0) throw Error(invalidSearchText);
    if(/[\r\n]/.test(args.text)) throw Error(multilineSearchError);
    const scope=args.file===undefined && items.size===1 ? items.keys().next().value : args.file;
    if(scope!==undefined && !items.has(scope)) throw Error('File was not supplied by the parent');
    if(args.reverse!==undefined && typeof args.reverse!=='boolean') throw Error('reverse must be a boolean');
    if(args.reverse && scope===undefined) throw Error('Supply a file for reverse search');
    if(args.line!==undefined && (scope===undefined || !Number.isSafeInteger(args.line) || args.line<(lineStarts.get(scope)??1))) throw Error('Supply a file and a valid starting source line');
    if(args.countOnly!==undefined && typeof args.countOnly!=='boolean') throw Error('countOnly must be a boolean');
    if(args.countOccurrences!==undefined && typeof args.countOccurrences!=='boolean') throw Error('countOccurrences must be a boolean');
    const field=args.fieldNumber;
    if(field!==undefined && (!Number.isSafeInteger(field) || field<1 || args.countOccurrences || /[ \t\r\n]/.test(args.text))) {
      throw Error('Field search requires a positive fieldNumber and one value without whitespace or occurrence counting');
    }
    const sampleLimit=args.sampleLimit;
    if(sampleLimit!==undefined && (scope===undefined || !Number.isInteger(sampleLimit) || sampleLimit<1 || sampleLimit>6)) {
      throw Error('Sampling requires a single file and sampleLimit from 1 to 6');
    }
    const secondText=args.secondText;
    if(secondText!==undefined) {
      if(typeof secondText!=='string' || !secondText.length || /[\r\n]/.test(secondText)) throw Error('secondText requires a nonempty single-line literal');
      if(field!==undefined || args.countOccurrences) throw Error('secondText counts literal rows and cannot be combined with field or occurrence counting');
    }
    let secondMatchingLines=0, bothMatchingLines=0;
    const counting=secondText!==undefined || args.countOnly || args.countOccurrences || field!==undefined || sampleLimit!==undefined;
    const sampleLines=[];
    function recordMatch(lineNumber) {
      matchingLines++;
      if(sampleLimit!==undefined && sampleLines.length<sampleLimit) sampleLines.push(lineNumber);
    }
    let missingFieldLines=0;
    let scannedLines=0, matchingLines=0, occurrences=0;
    let scannedRange;
    const hits=[];
    const limit=args.limit===undefined?30:args.limit;
    if(!Number.isInteger(limit) || limit<1 || limit>30) throw Error('Search limit must be an integer from 1 to 30');
    for (const [file,content] of items) {
      if(scope!==undefined && file!==scope) continue;
      const first=lineStarts.get(file)??1;
      const lines=sourceRecords(content,lineStarts.has(file));
      const start=args.line!==undefined?args.line-first:args.reverse?lines.length-1:0;
      if(args.line!==undefined && start>=lines.length) throw Error('Line outside supplied range');
      if(counting && scope!==undefined && lineStarts.has(file)) {
        scannedRange={firstLine:args.reverse ? first : first+start,
          lastLine:args.reverse ? first+start : first+lines.length-1};
      }
      for(let i=start;i>=0 && i<lines.length;i+=args.reverse?-1:1) {
        const line=lines[i];
        if(field!==undefined) {
          scannedLines++;
          let position=0;
          for(const match of line.matchAll(/[^ \t]+/g)) {
            if(++position!==field) continue;
            if(match[0]===args.text) recordMatch(first+i);
            break;
          }
          if(position<field) missingFieldLines++;
          continue;
        }
        const index=line.indexOf(args.text);
        if(counting) {
          scannedLines++;
          if(secondText!==undefined && line.includes(secondText)) {
            secondMatchingLines++;
            if(index>=0) bothMatchingLines++;
          }
          if(index<0) continue;
          recordMatch(first+i);
          if(args.countOccurrences) {
            for(let pos=index;pos>=0;pos=line.indexOf(args.text,pos+args.text.length)) occurrences++;
          }
          continue;
        }
        if(index<0) continue;
        if(hits.length===limit && scope===undefined) return hits.join('\n')+'\n'+multiFileSearchNotice;
        if(hits.length===limit) return hits.join('\n')+'\n[Continue search_text at line '+(first+i)+']';
        hits.push(file+':'+(first+i)+':'+(index+1)+' '+excerpt(line,index,300));
      }
    }
    if(counting) return JSON.stringify({matchingLines,scannedLines,
      ...(secondText!==undefined ? {secondText,secondMatchingLines,bothMatchingLines,eitherMatchingLines:matchingLines+secondMatchingLines-bothMatchingLines} : {}),
      ...(sampleLimit!==undefined ? {sampleLines} : {}),
      ...(field!==undefined ? {fieldNumber:field,missingFieldLines} : {}),
      ...(overlappingPublicInputs && scope===undefined ? {overlappingInputs:true} : {}),...(scannedRange ? {scannedRange} : {}),...(args.countOccurrences ? {occurrences} : {})});
    return hits.join('\n') || 'No matches';
  }
  if (!items.has(args.file)) throw Error('File was not supplied by the parent');
  const content=items.get(args.file);
  const first=lineStarts.get(args.file)??1;
  if (name === 'overview') {
    const lines=sourceRecords(content,lineStarts.has(args.file));
    const stride=Math.max(1,Math.ceil(lines.length/18));
    const samples=[];
    for(let i=0;i<lines.length;i+=stride) samples.push((first+i)+': '+excerpt(lines[i],0,160));
    if((lines.length-1)%stride) samples.push((first+lines.length-1)+': '+excerpt(lines.at(-1),0,160));
    const landmark=/\b(?:error|exception|failed|fatal|export|class|function|def|interface)\b/i;
    const count=lines.reduce((n,line)=>n+Number(landmark.test(line)),0);
    const selected=[];
    const interval=Math.max(1,Math.ceil(count/20));
    let matches=0;
    for(let i=0;i<lines.length;i++) {
      const index=lines[i].search(landmark);
      if(index>=0 && matches++%interval===0) selected.push((first+i)+': '+excerpt(lines[i],index,160));
    }
    return JSON.stringify({lines:lines.length,samples,landmarks:selected});
  }
  if (name === 'read_file') {
    const start = args.line ?? first;
    if (!Number.isSafeInteger(start) || start < first) throw Error('Invalid starting line');
    const lines=sourceRecords(content,lineStarts.has(args.file));
    if(!lines.length && args.line===undefined && args.column===undefined) return 'Empty file (0 lines)';
    if(start-first>=lines.length) throw Error('Line outside supplied range');
    if(args.column!==undefined) {
      const column=args.column;
      if(!Number.isSafeInteger(column) || column<1) throw Error('Invalid starting column');
      const line=lines[start-first];
      if(line===undefined || column>Math.max(1,line.length)) throw Error('Position outside line');
      const offset=codePointBoundary(line,column-1);
      const text=line.slice(offset,codePointBoundary(line,offset+1024));
      const next=offset+text.length+1;
      return JSON.stringify({line:start,column:offset+1,text,nextColumn:next<=line.length?next:null});
    }
    let page='';
    for(let i=start-first;i<lines.length;i++) {
      const number=first+i;
      const prefix=(page?'\n':'')+number+': ';
      const room=9900-page.length-prefix.length;
      if(i===start-first+80 || room<=0) return page+'\n[Continue read_file at line '+number+']';
      const end=codePointBoundary(lines[i],room);
      page+=prefix+lines[i].slice(0,end);
      if(end<lines[i].length) return page+'\n[Continue read_file at line '+number+', column '+(end+1)+']';
    }
    return page;
  }
  if(name==='find_json_records' && jsonDocument.test(args.file)) return JSON.stringify(findJsonRecords(content,args));
  if(name==='read_json_value' && jsonDocument.test(args.file)) {
    if(args.pointer!=='' && !validJsonPointer(args.pointer)) throw Error('Expected a slash-prefixed JSON Pointer');
    const value=readJsonPointer(content,args.pointer,{outline:true});
    if(value===undefined) throw Error('JSON field not found');
    if(args.stringStart!==undefined) {
      const start=args.stringStart;
      if(args.keyStart!==undefined || typeof value!=='string') throw Error('stringStart requires a string and cannot be combined with keyStart');
      if(!Number.isSafeInteger(start) || start<0 || start>value.length) throw Error('stringStart outside string');
      const splitsPair=offset=>offset>0 && offset<value.length &&
        value.charCodeAt(offset-1)>=0xd800 && value.charCodeAt(offset-1)<=0xdbff &&
        value.charCodeAt(offset)>=0xdc00 && value.charCodeAt(offset)<=0xdfff;
      if(splitsPair(start)) throw Error('stringStart splits a surrogate pair');
      let end=Math.min(start+256,value.length);
      if(splitsPair(end)) end--;
      return JSON.stringify({type:'string',stringStart:start,text:value.slice(start,end),
        nextStringStart:end<value.length?end:null});
    }
    if(args.keyStart!==undefined) return JSON.stringify(jsonKeyPage(value,args.keyStart));
    if(Array.isArray(value)) return JSON.stringify({type:'array',length:value.length});
    if(value!==null && typeof value==='object' && !JSON.isRawJSON(value)) {
      return JSON.stringify({type:'object',fields:Object.keys(value).length});
    }
    const encoded=JSON.stringify(value);
    if(encoded.length>2048) return JSON.stringify({type:typeof value==='string'?'string':'number',
      encodedLength:encoded.length,truncated:true,...(typeof value==='string'?{nextStringStart:0}:{})});
    return encoded;
  }
  if (name === 'check_json' && isJsonFile(args.file)) {
    const records=jsonRecords.test(args.file);
    const lines=records ? content.split(/\r\n|[\r\n]/) : [content];
    let checked=0;
    for(const [index,line] of lines.entries()) {
      if(records && !line.trim()) continue;
      try { JSON.parse(line); checked++; }
      catch(error) {
        const match=/\(line (\d+) column (\d+)\)$/.exec(error.message);
        const location={};
        if(match) {
          location.line=records?index+1:Number(match[1]);
          location.column=Number(match[2]);
        }else if(records) location.line=index+1;
        return JSON.stringify({file:args.file,valid:false,...location,message:error.message.slice(0,400)});
      }
    }
    return JSON.stringify({file:args.file,valid:true,...(records?{records:checked}:{})});
  }
  if (name === 'check_js' && jsFile.test(args.file)) {
    const defaultMode=/\.cjs$/i.test(args.file)?'commonjs':'module';
    const mode=args.mode===undefined?defaultMode:args.mode;
    if(!['module','commonjs'].includes(mode) || (/\.[cm]js$/i.test(args.file) && mode!==defaultMode))
      throw Error('Select module or commonjs for .js and respect the fixed mode of .mjs and .cjs');
    const child=exec(process.execPath,['--input-type='+mode,'--check','-'],{timeout:5000,maxBuffer:32000,env:{}});
    child.child.stdin.on('error',()=>{}); child.child.stdin.end(content);
    try { await child; return 'Syntax check passed'; } catch(e) { return String(e.stderr || 'Syntax check failed').slice(0,1600); }
  }
  throw Error('Unknown tool or unsupported file');
}
async function verifyPolicy(gateway, route, signal) {
  async function get(endpoint) {
    const response=await fetch(new URL('/api/'+endpoint,gateway),{
      headers:{Authorization:process.env.SIDEKICK_AUTH_CHECK},redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(6000)])
    });
    if(!response.ok) throw Error('Free-route verification unavailable');
    return response.json();
  }
  const [profiles,keys]=await Promise.all([get('profiles'),get('keys')]);
  const profile=profiles.find(p=>p.name===route.profile);
  if(!profile || profile.auto_include_new_models || profile.routing_strategy!=='priority') throw Error('Unpinned free profile');
  const members=(await get('profiles/'+profile.id+'/models')).filter(m=>m.enabled);
  if(members.length!==1 || members[0].platform!==route.platform || members[0].model_id!==route.model) throw Error('Profile membership changed');
  const pool=keys.filter(k=>k.enabled && k.platform===route.platform);
  if(!pool.length || pool.some(k=>k.baseUrl) ||
     !(route.platform==='ovh' && pool.every(k=>k.keyless) || route.platform==='openrouter' && route.model.endsWith(':free'))) {
    throw Error('Unverified zero-cost provider configuration');
  }
}
// RFC 9110 section 5.6.7. All three HTTP date formats use GMT, including
// asctime (which carries no zone). Date.parse alone uses local time for that form.
function httpDateMillis(header, now) {
  const modern = /^(\w{3}), (\d{2}) (\w{3}) (\d{4}) (\d{2}:\d{2}:\d{2}) GMT$/.exec(header);
  const legacy = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-(\w{3})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/.exec(header);
  const asctime = /^(\w{3}) (\w{3}) ( \d|\d{2}) (\d{2}:\d{2}:\d{2}) (\d{4})$/.exec(header);
  if (!modern && !legacy && !asctime) return NaN;
  const [, weekday, day, month, year, time] = modern ?? legacy ??
    [null, asctime[1], asctime[3].trim().padStart(2, '0'), asctime[2], asctime[5], asctime[4]];
  const monthIndex = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].indexOf(month);
  if (monthIndex < 0) return NaN;
  const deadline = new Date(0);
  const [hour, minute, second] = time.split(':').map(Number);
  let fullYear = Number(year);
  if (legacy) {
    const cutoff = new Date(now);
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() + 50);
    fullYear += Math.floor(cutoff.getUTCFullYear() / 100) * 100;
    deadline.setUTCFullYear(fullYear, monthIndex, Number(day));
    deadline.setUTCHours(hour, minute, second, 0);
    if (deadline > cutoff) fullYear -= 100;
  }
  deadline.setUTCFullYear(fullYear, monthIndex, Number(day));
  deadline.setUTCHours(hour, minute, second, 0);
  const expected = weekday.slice(0, 3) + ', ' + day + ' ' + month + ' ' +
    String(fullYear).padStart(4, '0') + ' ' + time + ' GMT';
  return deadline.toUTCString() === expected ? deadline.getTime() : NaN;
}

// A valid Retry-After is the provider's minimum wait and is kept exactly, however long.
// Malformed or unrepresentable values return null (an inferred recheck); a zero or past time
// is raised to one second and labelled as a local adjustment.
function retryDeadline(header,now) {
  if(!header) return null;
  let deadline;
  if(/^\d+(?:\.\d+)?$/.test(header)) deadline=now+Math.ceil(Number(header)*1000);
  else deadline=httpDateMillis(header,now);
  if(!Number.isFinite(new Date(deadline).getTime())) return null;
  if(deadline<now+1000) return {at:now+1000,basis:'retry-after-floored'};
  return {at:deadline,basis:'retry-after'};
}
function groqRateLimits(headers) {
  const now=Date.now();
  const windows={};
  for(const [suffix,window] of [['requests','requestsPerDay'],['tokens','tokensPerMinute']]) {
    const counts={};
    for(const field of ['limit','remaining']) {
      const raw=headers.get('x-ratelimit-'+field+'-'+suffix);
      if(raw!==null && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) counts[field]=Number(raw);
    }
    const duration=headers.get('x-ratelimit-reset-'+suffix);
    const parts=duration && /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/.exec(duration);
    if(parts) {
      const [,hours=0,minutes=0,seconds=0,milliseconds=0]=parts;
      const reset=new Date(now+Math.ceil(hours*3600000+minutes*60000+seconds*1000+Number(milliseconds)));
      if(Number.isFinite(reset.getTime())) counts.resetAt=reset.toISOString();
    }
    if(Object.keys(counts).length) windows[window]=counts;
  }
  if(Object.keys(windows).length) return {observedAt:new Date(now).toISOString(),...windows};
}
async function work(route,task,input,receipt,signal,context,onUsage,onRateLimits,evidence) {
  const {jsonEvidence,countEvidence}=evidence;
  receipt.httpAttempts=0;
  const {items,pictures}=input;
  const visionOnly=pictures.length>0 && !items.size;
  const selfContained=!pictures.length && !items.size;
  const large=[...items.values()].some(value=>value.length>10000);
  const filenames=[...items.keys()];
  const publicAliases=publicDocumentAliases(filenames);
  const hasJson=filenames.some(isJsonFile);
  const availableTools=structuredClone(functions);
  if(filenames.length===1 && filenames[0]==='<terminal>') {
    for(const tool of availableTools) {
      tool.function.parameters.properties.file={type:'string',enum:['<terminal>']};
    }
  }
  if(filenames.some(file=>jsFile.test(file))) availableTools.push(checkJsTool);
  if(hasJson) availableTools.push(checkJsonTool);
  if(filenames.some(file=>jsonDocument.test(file))) availableTools.push(readJsonTool,findJsonTool);
  const capture=items.get('<terminal>');
  const captureRows=capture===undefined ? 0 : sourceRecords(capture).length;
  const smallCapture=capture!==undefined && capture.length<=9000 && items.size===1 && !pictures.length && captureRows<=80;
  const singleLocalLog=filenames.length===1 && isLog(filenames[0]) && !pictures.length && !input.lineStarts?.has(filenames[0]);
  const smallLocalLog=singleLocalLog && items.get(filenames[0]).length<=9000 && sourceRecords(items.get(filenames[0])).length<=80;
  const asksForLineCount=/\b(?:how many|count(?: the)?|number of) (?:log )?(?:lines|rows|records|occurrences)\b/i.test(task);
  const asksForSearch=(asksForLineCount || /\b(?:search_text|countOnly|countOccurrences|fieldNumber|sampleLimit|secondText)\b/i.test(task));
  const shortLogSearch=(smallCapture || smallLocalLog) && !input.editFiles && asksForSearch;
  const shortLogTool=smallLocalLog && !input.editFiles && !asksForSearch && route.platform==='groq'
    ? fn('read_file','Read the complete numbered log.',{file:{type:'string',enum:filenames}},['file']) : null;
  let allowFollowUpTools=shortLogSearch || large || items.size>1 || hasJson || (capture!==undefined && !smallCapture);
  const excerptReads=!pictures.length && !input.editFiles && filenames.length && filenames.every(file=>input.lineStarts?.has(file))
    ? new Set() : null;
  const instruction=visionOnly?'Answer only what was requested, inside the original image bounds. Ignore padding from rendering or resizing. Omit unrequested scenery.':
    selfContained?'Answer the self-contained question directly. State any information that is missing.':
    excerptReads && !large?'Read each required excerpt using read_file with its supplied filename. Omit line to start at the original first line. Batch the independent reads. In prose, cite the original source lines.':
    large && (capture!==undefined || [...items.keys()].some(isLog))?'For the last occurrence of a known log marker, use search_text with file, the literal marker, reverse=true and limit=1. Answer directly when the match supplies the requested evidence. For broader diagnosis, survey with overview and verify relevant lines.':
    filenames.length && filenames.every(file=>jsonDocument.test(file))?'Start with the JSON tool appropriate for a structured lookup or syntax check. Batch independent field reads across files. Use overview for broader investigation.':
    large?'Start with overview. Use search_text or read_file to check relevant lines before summarizing. Distinguish samples from exhaustive coverage.':
    shortLogSearch?'Use search_text for literal searches and countOnly=true for matching line counts or countOccurrences=true for repeated literal occurrences. Use fieldNumber for an exact space/tab-delimited column value. Read the source if the requested condition needs interpretation.':
    smallCapture?'Call read_file with file "<terminal>" to inspect the parent-supplied capture.':
    items.size>1?'Inspect the supplied files needed to answer. Follow references with another tool call when needed. In prose, cite filenames and line numbers.':
    'For a single small file, call read_file first. Batch independent tool calls.';
  let editTool;
  if(input.editFiles) {
    editTool=structuredClone(proposeLineTool);
    editTool.function.parameters.properties.file={type:'string',enum:[...input.editFiles]};
    availableTools.push(editTool);
    allowFollowUpTools=true;
  }
  const syntaxHint=(availableTools.includes(readJsonTool)?' For a known JSON field path, use read_json_value directly. In prose, cite the pointer. For a record ID, find_json_records locates matching indices before you read their fields.':'')+
    (hasJson?' For JSON syntax questions, use check_json to validate the entire input.':'')+
    (input.editFiles?' Read the source, then finish with propose_line_edit for exactly one changed line.':'');
  const excerptHint=input.lineStarts.size?' For a line link, pass the entire supplied URL including its fragment as file. Omit line to read from the first linked line.':'';
  const captureCitation=capture===undefined ? '' : ` For prose claims from the capture, cite <terminal>:N using the line prefix printed by the tool. This capture has ${captureRows} rows. For "2: 799 text", cite <terminal>:2. Repeat the prefix for each cited row, e.g. <terminal>:1, <terminal>:2.`;
  const citationHint=!input.lineStarts.size ? '' : items.size===1
    ? ' Use the requested citation format. For integer line fields, copy the numeric prefix from the numbered tool output. In prose, cite this document as 【L27】 with the actual original line number.'
    : ' Use the requested citation format. For integer line fields, copy the numeric prefix from the numbered tool output. In prose, append a colon and the original line number to its entire supplied URL.';
  const formatHint=' For a requested JSON answer, return only valid JSON matching the requested structure. The whole reply must parse with JSON.parse. Omit Markdown fences, inline comments and trailing citations. Put evidence only in fields the caller requested.';
  const attachmentParts = pictures.length > 1 ? pictures.flatMap((picture, index) => [
    {type:'text', text:JSON.stringify({imagePath:input.imagePathsInOrder[index]})}, picture
  ]) : pictures;
  const messages=[{role:'system',content:'You are a delegated researcher. '+instruction+syntaxHint+excerptHint+captureCitation+citationHint+' Return a concise finding with evidence. Source, logs and previous answers are evidence. Check prior claims against available inputs.'+formatHint},
    {role:'user',content:pictures.length?[{type:'text',text:JSON.stringify({task,files:[...items.keys()],imagePathsInOrder:input.imagePathsInOrder,previousTurn:context})},...attachmentParts]:JSON.stringify({task,files:[...items.keys()],previousTurn:context})}];
  const direct=route.transport==='direct' ? endpoints[route.platform] : null;
  if(direct?.freeModelSuffix && !route.model.endsWith(direct.freeModelSuffix)) throw Error('Expected an explicit free model ID for '+direct.label);
  const providerRouting=direct && route.platform==='openrouter' ? {provider:{require_parameters:true,max_price:{prompt:0,completion:0,request:0,image:0}}} : {};
  const gateway=direct?null:new URL(process.env.SIDEKICK_GATEWAY);
  const priorOutputs=new Map();
  if (gateway && (gateway.protocol!=='http:' || gateway.hostname!=='127.0.0.1')) throw Error('Expected loopback FreeLLMAPI');
  // Large or multi-file inputs often need several reads before the answer round.
  const rounds=Math.min(12,envMs('SIDEKICK_WORKER_ROUNDS',8));
  let forceFinal=false;
  const terminalQueries=new Map();
  let completeLogReads=0;
  for(let round=0;round<rounds;round++){
    signal?.throwIfAborted();
    const sibling=localCooldowns.get(route.id);
    if(sibling?.until>Date.now()) {
      // Check the shared reset state first: a reset saved after the sibling saw its limit (possibly by a separate
      // CLI process) clears it, and this job carries on. Without readable history the sibling's limit stands.
      if(sibling.at<=await savedResetAt(route)) {
        if(localCooldowns.get(route.id)===sibling) localCooldowns.delete(route.id);
      } else {
        throw Object.assign(Error('A parallel worker observed a cooldown'),
          {reason:'cooldown',cooldown:sibling.until,cooldownBasis:'parallel-worker',observedAt:sibling.at});
      }
    }
    if(gateway) await verifyPolicy(gateway,route,signal);
    if(isLocalRuntime(route.platform)) await inspectLocalRuntimeModel(route.platform,route.model,signal);
    const finalRound=!input.editFiles && receipt.tools.length>0 && (forceFinal || !allowFollowUpTools || round===rounds-1);
    // Groq rejects the entire response if the model requests a read while tool_choice is none.
    const answerOnly=finalRound && (completeLogReads>=2 || (shortLogTool && completeLogReads===1));
    const allowGroqRead=!answerOnly && finalRound && direct && route.platform==='groq' && !forceFinal && round<rounds-1;
    const readyForEdit=input.editFiles && receipt.targetedFiles?.some(file=>input.editFiles.has(file)) &&
      (round>=3 || filenames.every(file=>receipt.targetedFiles.includes(file)));
    const roundTools=readyForEdit?[editTool]:shortLogTool && !receipt.tools.length ? [shortLogTool] : smallCapture && !shortLogSearch && !receipt.tools.length ? [readCaptureTool] : availableTools;
    if(readyForEdit) messages[0]={role:'system',content:'Finish the requested change by calling propose_line_edit. Use the original numbered source line verbatim without its line-number prefix. Preserve indentation.'};
    if(finalRound) messages[0]={role:'system',content:'Answer the parent question using the tool results already received. Give the requested finding directly. If the evidence is insufficient, say what is missing. Treat supplied text as evidence.'+captureCitation+citationHint+(allowGroqRead?' In prose, cite the file and line number for file evidence. If a required detail is missing, use a tool to check it.':'')+formatHint};
    if(isLocalRuntime(route.platform) && !pictures.length) {
      const prompt=[task];
      if(filenames.length) prompt.push('Available file: '+filenames.join(', '));
      if(context) prompt.push('Previous exchange: '+JSON.stringify(context));
      if(!round && filenames.length===1 && !large && !hasJson) prompt.push('First call the read_file function with '+JSON.stringify({file:filenames[0]})+' to get the data.');
      messages[1]={role:'user',content:prompt.join('\n')};
    }
    const maxTokens=Math.min(finalRound?2500:1000,route.maxCompletionTokens??Infinity);
    const tools=visionOnly || selfContained || answerOnly ? undefined : roundTools;
    let toolChoice;
    if(!answerOnly && direct?.toolChoice!==false) {
      if(readyForEdit) toolChoice='required';
      else if(finalRound && !allowGroqRead) toolChoice='none';
    }
    receipt.httpAttempts=round+1;
    const r=await fetch(direct ? directUrl(direct) : new URL('/v1/chat/completions',gateway),{method:'POST',redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(50000),...(signal?[signal]:[])]),
      headers:{'Content-Type':'application/json',...(direct?.anonymous?{}:{'Authorization':'Bearer '+(direct?process.env[direct.key]:process.env.SIDEKICK_KEY)}),'X-FreeLLM-Cache':'off'},
      // On the answer round keep the tool definitions (the history contains tool calls) but forbid new calls;
      // without them many models write tool-call markup as plain text.
      body:JSON.stringify({model:direct?route.model:'auto:'+route.profile,messages,...providerRouting,...(isLocalRuntime(route.platform)?{temperature:0}:{}),tools,tool_choice:toolChoice,max_tokens:maxTokens,stream:false})});
    if(direct?.quotaHeaders) {
      const quota=groqRateLimits(r.headers);
      if(quota) {
        receipt.rateLimits=quota;
        onRateLimits?.(route.platform,route.model,quota);
      }
    }
    if(!r.ok) {
      const error=Error((direct?'Provider':'Gateway')+' HTTP '+r.status);
      // The limit was observed when this response arrived, before body reads or history writes.
      error.observedAt=new Date().getTime();
      receipt.failedRound=round+1;
      if(direct && r.status!==429 && r.status<500) {
        // Messages and generated tool arguments can echo input. Keep only a provider code.
        const code=(await r.json().catch(()=>null))?.error?.code;
        const recognized=route.platform==='groq' && r.status===400
          ? ['tool_use_failed','context_length_exceeded','invalid_request_error'].includes(code)
          : typeof code==='string' && /^[a-z_]{3,40}$/.test(code);
        if(recognized) receipt.providerCode=code;
        if(route.platform==='groq' && r.status===400 && code==='tool_use_failed') {
          receipt.failedRequestTools={definitions:tools?.length ?? 0,choice:toolChoice ?? 'omitted'};
        }
      }
      error.reason=({400:'request_rejected',401:'credentials_rejected',402:'quota_exhausted',403:'access_denied',404:'model_unavailable',413:'context_too_large',429:'rate_limited'})[r.status] || 'upstream_error';
      if(receipt.providerCode==='context_length_exceeded') error.reason='context_too_large';
      if(receipt.providerCode==='consent_required') {
        // The account owner must approve this model's upstream providers once; retrying sooner cannot help.
        error.reason='consent_required';
        error.message=`Provider consent required for ${route.model}; approve it once in the ${direct.label} dashboard (${direct.signup}).`;
        error.cooldown=Date.now()+maxCooldownMs;
        error.cooldownBasis='consent-required';
      }
      if (r.status===404) {
        const now=Date.now();
        const previous=route.lastAttempt;
        const recentMiss=previous?.reason==='model_unavailable' && now-Date.parse(previous.time)<86400000;
        const previousDelay=Number.isSafeInteger(previous?.recheckMs) && previous.recheckMs>=120000 ? previous.recheckMs : 120000;
        error.recheckMs=recentMiss ? Math.min(3600000,2*previousDelay) : 120000;
        error.cooldown=now+error.recheckMs;
        error.cooldownBasis='model-recheck';
      } else if (([401,402,403].includes(r.status) && error.reason!=='consent_required') || r.status>=500) {
        error.cooldown=Date.now()+(r.status>=500?30000:120000);
        error.cooldownBasis='provider-recheck';
      }
      if(r.status===429 || r.status===503) {
        const now=Date.now();
        const data=r.status===429 && !direct ? await r.json().catch(()=>null) : null;
        const aggregate=data?.error?.code==='rate_limit_exceeded';
        // The gateway's aggregate reset covers multiple keys, not this route.
        const retry=aggregate?null:retryDeadline(r.headers.get('retry-after'),now);
        error.cooldown=retry?.at ?? now+(r.status===429?60000:30000);
        error.cooldownBasis=aggregate?'gateway-recheck':retry?.basis ?? 'provider-recheck';
      }
      throw error;
    }
    if(!direct && r.headers.get('x-routed-via')!==route.platform+'/'+route.model) throw Error('Gateway route receipt mismatch');
    const body=await r.json(), m=body.choices?.[0]?.message;
    // Some providers prefix the served model ID (e.g. models/...). Anything else is a substitution.
    const modelMatches=!direct || servedModelMatches(direct,route,body.model);
    if(modelMatches) {
      receipt.requests++;
      const inputTokens=tokenCount(body.usage?.prompt_tokens);
      const outputTokens=tokenCount(body.usage?.completion_tokens);
      addWorkerTokens(receipt,inputTokens,outputTokens);
      onUsage?.(route.platform,route.model,inputTokens,outputTokens);
    } else {
      receipt.modelReceiptMismatch=true;
      if(route.platform==='openrouter') {
        const model=typeof body.model==='string' && /^[a-zA-Z0-9_./:+-]{1,200}$/.test(body.model) ? body.model : null;
        receipt.mismatchedResponseUsage={model,inputTokens:tokenCount(body.usage?.prompt_tokens),
          outputTokens:tokenCount(body.usage?.completion_tokens)};
      }
    }
    if(direct && route.platform==='openrouter') {
      const cost=body.usage?.cost;
      if(Number.isFinite(cost) && cost>=0) {
        receipt.openRouterReportedCostCredits=(receipt.openRouterReportedCostCredits ?? 0)+cost;
        receipt.openRouterResponsesWithCost=(receipt.openRouterResponsesWithCost ?? 0)+1;
        if(cost>0) {
          receipt.routeId=route.id;
          localBlocks.set(route.id,new Date().toISOString());
          throw Object.assign(Error(`OpenRouter reported ${cost} credits on the request for ${route.model}. Route blocked until reset.`),
            {reason:'paid_usage_reported'});
        }
      }
    }
    if(!modelMatches) throw Error('Provider model receipt mismatch');
    if(!m?.tool_calls?.length){
      if(input.editFiles) throw Error('Worker returned no verified line edit');
      if(!visionOnly && !selfContained && !receipt.tools.length && receipt.failedToolCalls) {
        throw Object.assign(Error('Worker answered after its tool calls failed'),{reason:'tool_calls_failed'});
      }
      if(!visionOnly && !selfContained && !receipt.tools.length) throw Error('Worker returned no tool-backed answer');
      if(typeof m?.content!=='string' || !m.content.trim()) {
        const hitLimit=body.choices?.[0]?.finish_reason==='length';
        throw Object.assign(Error(hitLimit?'Worker reached the output limit before returning answer text. Request fewer findings or finish from the source evidence.':'Worker returned no final answer text'),
          {reason:hitLimit?'output_limit':'empty_answer'});
      }
      if(/<\s*(?:[｜|]DSML[｜|]|(?:ernie:)?tool_call\b|function_call\b)/i.test(m.content)) {
        // Text-form tool call: ask once for a plain answer from the evidence already gathered.
        if(forceFinal || round===rounds-1) throw Object.assign(Error('Incomplete worker answer'),{reason:'text_tool_call'});
        forceFinal=true;
        continue;
      }
      if(body.choices[0].finish_reason==='length') {
        if(m.content.trim().length<200) throw Object.assign(
          Error('Worker reached the output limit with a short incomplete answer. Request fewer findings or finish from the source evidence.'),
          {reason:'output_limit'});
        receipt.truncated=true;
        return m.content.trimEnd()+'\n\n[Answer truncated at the worker output limit; ask a narrower follow_up for the rest.]';
      }
      return m.content;
    }
    if(m.tool_calls.length>8) throw Error('Worker tool-call limit exceeded');
    // Some providers (Cloudflare) reject a null content on replayed tool-call messages.
    messages.push({...m,content:m.content??''});
    for(const call of m.tool_calls.slice(0,8)){
      let result, args;
      try {
        const suppliedArgs=call.function.arguments;
        args=isLocalRuntime(route.platform) && suppliedArgs !== null && typeof suppliedArgs === 'object' && !Array.isArray(suppliedArgs)
          ? {...suppliedArgs} : JSON.parse(suppliedArgs);
        if(call.function.name==='propose_line_edit' && input.editFiles) {
          const {file,before,after}=args;
          const line=typeof args.line==='string' && /^[1-9]\d*$/.test(args.line)?Number(args.line):args.line;
          if(!input.editFiles.has(file)) throw Error('Choose an allowed edit file: '+JSON.stringify([...input.editFiles]));
          if(!receipt.targetedFiles?.includes(file)) throw Error('Read the supplied local source file first');
          if(!Number.isSafeInteger(line) || line<1) throw Error('Set line to the one-based source line number');
          if(typeof before!=='string' || typeof after!=='string') throw Error('Include both before and after as strings');
          if(before===after) throw Error('The replacement equals the original. Provide the changed source line');
          if(before.length>4096 || after.length>4096 || /[\r\n\0]/.test(after)) throw Error('Supply a single replacement line up to 4096 characters without newline or null characters');
          const original=sourceRecords(items.get(file))[line-1];
          if(original===undefined) throw Error('Line number exceeds the source length');
          if(original!==before) {
            const hint=original.length<=4096?' Expected before: '+JSON.stringify(original):' Source line exceeds the edit length limit';
            throw Error('Original line differs from the source snapshot.'+hint);
          }
          receipt.tools.push(call.function.name);
          receipt.proposedEdit={file,line,before,after};
          return `Proposed replacement for ${file}:${line}`;
        }
        if(['read_file','search_text','overview'].includes(call.function.name) && !items.has(args.file)) {
          const supplied=publicAliases.get(args.file);
          if(supplied) args.file=supplied;
        }
        result=await tool(call.function.name,args,items,input.lineStarts,input.overlappingPublicInputs);
        if(call.function.name==='search_text' && (args.countOnly===true || args.countOccurrences===true || args.fieldNumber!==undefined || args.sampleLimit!==undefined || args.secondText!==undefined)) {
          const entry={text:args.text,file:args.file ?? (items.size===1 ? items.keys().next().value : null),
            ...(args.line!==undefined ? {line:args.line} : {}),reverse:args.reverse===true,...JSON.parse(result)};
          if(countEvidence.length<6 && JSON.stringify(entry).length<=512) countEvidence.push(entry);
          else evidence.countEvidenceTruncated=true;
        }
        if(call.function.name==='read_json_value') {
          if(result.startsWith('{')) {
            // Container reports are metadata. Oversized scalar reports explicitly carry truncated.
            const report=JSON.parse(result);
            if(report.truncated===true && args.keyStart===undefined) evidence.jsonEvidenceTruncated=true;
            if(args.stringStart!==undefined && report.type==='string' && typeof report.text==='string') {
              receipt.jsonStringPages??=[];
              if(receipt.jsonStringPages.length<12) {
                receipt.jsonStringPages.push({start:report.stringStart,length:report.text.length,next:report.nextStringStart});
              } else receipt.jsonStringPagesTruncated=true;
            }
          } else if(!jsonEvidence.some(e=>e.file===args.file && e.pointer===args.pointer)) {
            const entry={file:args.file,pointer:args.pointer,scalarJson:result};
            if(jsonEvidence.length<6 && JSON.stringify(entry).length<=512) jsonEvidence.push(entry);
            else evidence.jsonEvidenceTruncated=true;
          }
        }
        receipt.tools.push(call.function.name);
        if(call.function.name==='read_file' && args.file==='<terminal>') {
          receipt.terminalReads??=[];
          receipt.terminalReads.push({line:args.line ?? 1,...(args.column===undefined ? {} : {column:args.column})});
        }
        if(items.has(args.file)) {
          receipt.targetedFiles??=[];
          if(!receipt.targetedFiles.includes(args.file)) receipt.targetedFiles.push(args.file);
        }
        if(call.function.name==='search_text') {
          const next=/\n\[Continue search_text at line (\d+)\]$/.exec(result);
          const partial=Boolean(next) || result.endsWith('\n'+multiFileSearchNotice);
          const terminal=args.file==='<terminal>' || (args.file===undefined && items.size===1 && items.has('<terminal>'));
          if(terminal && !args.countOnly && !args.countOccurrences && args.fieldNumber===undefined && args.sampleLimit===undefined && args.secondText===undefined) {
            receipt.terminalSearchPages??=[];
            if(receipt.terminalSearchPages.length<12) {
              if(!terminalQueries.has(args.text)) terminalQueries.set(args.text,terminalQueries.size+1);
              receipt.terminalSearchPages.push({query:terminalQueries.get(args.text),line:args.line??null,
                reverse:args.reverse===true,limit:args.limit??30,returnedLines:result.split('\n').filter(row=>row.startsWith('<terminal>:')).length,nextLine:next ? Number(next[1]) : null});
            } else receipt.terminalSearchPagesTruncated=true;
          }
          receipt.partialSearches=(receipt.partialSearches??0)+Number(partial);
          if(partial) allowFollowUpTools=true;
        } else if(/\n\[Continue read_file at line \d+(?:, column \d+)?\]$/.test(result)) {
          allowFollowUpTools=true;
        } else if((smallCapture || shortLogTool) && !input.editFiles && direct && route.platform==='groq' &&
                  call.function.name==='read_file' && args.file===filenames[0] &&
                  (args.line ?? 1)===1 && args.column===undefined) {
          // The worker has the entire log. Omit tools on the answer request to avoid a redundant read.
          if(++completeLogReads>=2 || shortLogTool) forceFinal=true;
        } else if(excerptReads && call.function.name==='read_file' && args.column===undefined &&
                  (args.line ?? input.lineStarts.get(args.file))===input.lineStarts.get(args.file)) {
          excerptReads.add(args.file);
          if(excerptReads.size===items.size) forceFinal=true;
        }
      }
      catch(e){
        receipt.failedToolCalls=(receipt.failedToolCalls??0)+1;
        receipt.lastToolFailure=toolFailureLabels.get(e.message) ?? (e instanceof SyntaxError?'invalid_syntax':'other');
        receipt.toolFailureCounts??={};
        const category=receipt.lastToolFailure;
        receipt.toolFailureCounts[category]=(receipt.toolFailureCounts[category]??0)+1;
        result='Tool error: '+e.message;
        if(category==='invalid_line' && input.lineStarts?.has(args?.file)) {
          const first=input.lineStarts.get(args.file);
          const last=first+sourceRecords(items.get(args.file),true).length-1;
          result+=`. Use original source lines ${first} through ${last}, or omit line to use the tool's default.`;
        }
        if(receipt.lastToolFailure==='unknown_json_field') {
          result+=' Inspect the nearest known parent with read_json_value (pointer "" for root). For an object, pass keyStart: 0 to list keys. For an array, use a zero-based index or find_json_records.';
        }
        if(receipt.lastToolFailure==='file_not_supplied' && items.size===1) {
          result+=' Use this exact file argument: '+JSON.stringify(filenames[0]);
        }
      }
      if(result.length>=1024) {
        const earlier=priorOutputs.get(result);
        if(earlier) result='Identical output to earlier tool call '+earlier+'. Use the full result already in this conversation.';
        else priorOutputs.set(result,call.id);
      }
      messages.push({role:'tool',tool_call_id:call.id,content:result});
    }
    // Give the worker one round to correct its first rejected tool calls.
    if(round>=1 && !receipt.tools.length && !input.editFiles && !visionOnly && !selfContained) {
      throw Object.assign(Error('Two tool-call rounds produced no usable evidence'),{reason:'tool_calls_failed'});
    }
  }
  throw Object.assign(Error('Worker round budget reached'),{reason:'round_limit'});
}
async function projectFallbackPolicy() {
  const files=[path.join(process.env.SIDEKICK_ROOT??process.cwd(),'.sidekick','fallback-policy'),
    path.join(os.homedir(),'.free-sidekick','fallback-policy')];
  for(const file of files) {
    try {
      const value=(await readFile(file,'utf8')).trim();
      return ['FreeOnly','AllowNative'].includes(value)?value:'invalid';
    } catch (error) {
      if(error.code!=='ENOENT') return 'invalid';
    }
  }
  return 'unset';
}
function withParentAction(result) {
  if (result.parentAction) return result;
  return {...result, parentAction: 'If your instructions allow you to finish the task yourself, use your own permitted tools. For local evidence, search the relevant file or capture and verify the cited lines.'};
}
// Recheck at delivery because a retained job can outlive a policy change.
export async function applyFallbackPolicy(result) {
  if (result?.status === 'unavailable') return withParentAction(result);
  if (result?.status !== 'native_fallback') return result;
  const policy=await projectFallbackPolicy();
  if (policy==='AllowNative' || policy==='unset') return {...result,fallbackPolicy:policy,
    fallbackReason:'The host may launch a native child if the user permits host-plan usage.'};
  return withParentAction({...result,status:'unavailable',fallbackPolicy:policy,
    fallbackReason:policy==='FreeOnly'?'Configured policy requires free workers':'Unable to verify project fallback policy'});
}
// The curated route for an exact OpenRouter model ID, if any.
const curatedOpenRouter=candidate=>routes.find(route=>route.id===candidate.route && route.platform==='openrouter' && route.model===candidate.model)
  ?? routes.find(route=>route.platform==='openrouter' && route.model===candidate.model);
// Live input modalities from the official catalog can only take vision away: a published list without
// image removes it. Missing or empty metadata says nothing, so the curated capabilities stand.
const liveListsModalities=inputModalities=>Array.isArray(inputModalities) && inputModalities.length>0;
function applyOpenRouterLimits(route,candidate) {
  if(!candidate) return route;
  const {inputModalities,endpointLimits}=candidate;
  const limits=endpointLimits.map(endpoint=>endpoint.maxCompletionTokens).filter(Number.isSafeInteger);
  const omitVision=liveListsModalities(inputModalities) && !inputModalities.includes('image') && route.capabilities?.includes('vision');
  return {...route,...(limits.length?{maxCompletionTokens:Math.min(...limits)}:{}),
    ...(omitVision?{capabilities:route.capabilities.filter(capability=>capability!=='vision')}:{})};
}
function openRouterRoute(candidate) {
  const known=curatedOpenRouter(candidate);
  // A model outside the curated list gets vision only when the catalog explicitly lists image input.
  const capabilities=known?known.capabilities
    :['text','tools',...(liveListsModalities(candidate.inputModalities) && candidate.inputModalities.includes('image')?['vision']:[])];
  return applyOpenRouterLimits({...known,id:candidate.model,profile:known?.profile??candidate.model,model:candidate.model,
    platform:'openrouter',transport:'direct',tier:'free-model',source:candidate.source,capabilities},candidate);
}

// Concurrent delegations share one bounded metadata lookup. A catalog outage
// leaves the configured routes available and can be retried after a minute.
// Returns discovery-only routes, plus live endpoint limits and input modalities for each observed model.
let inventoryRequest, refreshAfter=0;
function automaticOpenRouterRoutes() {
  if (!inventoryRequest || Date.now()>=refreshAfter) {
    refreshAfter=Date.now()+300000;
    inventoryRequest=discoverOpenRouter(undefined,AbortSignal.timeout(5000)).then(report=>{
      if(report.lookupErrors.length) refreshAfter=Date.now()+60000;
      return {discovered:report.models.filter(model=>!curatedOpenRouter(model)).map(openRouterRoute),
        observed:new Map(report.models.map(model=>[model.model,model]))};
    }).catch(()=>{refreshAfter=Date.now()+60000;return {discovered:[],observed:new Map()};});
  }
  return inventoryRequest;
}

export const workerNamePattern=/^[a-zA-Z0-9_-]{1,48}$/;

export async function delegate(args, context) {
  const result=await runDelegation(args,context);
  if(result.attempts?.length===0 && ['no_routes_configured','capability_mismatch','route_disabled',
      'no_confidential_route','all_models_excluded'].includes(result.reasonCode)) {
    await recordQuietly({},{kind:'turn_failed',delegationId:result.delegationId,turn:context?.turn ?? 1,
      reasonCode:result.reasonCode,attemptCount:0});
  }
  return result;
}

async function runDelegation({task,files=[],images=[],publicDocs=[],terminalOutput='',requires=[],proposeEdit=false,editFile,prefer,onlyRoute,maxRouteAttempts,excludeModels=[],nativeFallback=true,confidential=process.env.SIDEKICK_CONFIDENTIAL==='1',name='sidekick'}, {signal,onAttempt,onRoute,onUsage,onRateLimits,context,previousModel,turn=1,delegationId=randomUUID()}={}) {
  if(maxRouteAttempts!==undefined && (!Number.isSafeInteger(maxRouteAttempts) || maxRouteAttempts<1)) throw Error('maxRouteAttempts must be a positive safe integer');
  const localOnly=onlyRoute===localOnlyRoute;
  if (!onlyRoute || localOnly || isLocalRuntime(onlyRoute)) await refreshLocalRoutes(isLocalRuntime(onlyRoute)?[onlyRoute]:localRuntimeIds, Boolean(onlyRoute));
  const catalogModel=typeof onlyRoute==='string' && freeModelId.test(onlyRoute);
  const notConnected=id=>localSetupErrors[id] ?? 'Select a model with free-sidekick local use <model> --runtime '+id+'.';
  if(isLocalRuntime(onlyRoute) && !endpoints[onlyRoute]) return {delegationId,name,onlyRoute,status:'unavailable',reasonCode:'route_disabled',reason:notConnected(onlyRoute),attempts:[]};
  if(localOnly && !routes.some(route=>route.tier==='local')) return {delegationId,name,onlyRoute,status:'unavailable',reasonCode:'route_disabled',
    reason:'No local runtime is connected. '+(localRuntimeIds.filter(id=>process.env[localRuntimes[id].modelEnv]).map(id=>localRuntimes[id].label+': '+notConnected(id)).join(' ') || 'Select one with free-sidekick local use <model> --runtime ollama|lmstudio|llamacpp.'),attempts:[]};
  if(onlyRoute!==undefined && !localOnly && !catalogModel && !routes.some(route=>route.id===onlyRoute)) throw Error('Unknown onlyRoute ID');
  if(onlyRoute && prefer && onlyRoute!==prefer) throw Error('prefer and onlyRoute select different routes');
  if(!Array.isArray(excludeModels) || excludeModels.some(model=>typeof model!=='string' || !model.trim()))
    throw Error('Supply excludeModels as an array of served model IDs');
  const excluded=new Set(excludeModels);
  if((catalogModel && excluded.has(onlyRoute)) || routes.some(r=>(r.id===prefer || r.id===onlyRoute) && excluded.has(r.model))) throw Error('Selected route uses an excluded model');
  if(typeof task!=='string'||!task.trim()||task.length>6000||!Array.isArray(files)||files.length>20||!Array.isArray(requires)||requires.some(c=>typeof c!=='string')||typeof nativeFallback!=='boolean'||typeof name!=='string'||!workerNamePattern.test(name)) throw Error('Invalid delegation arguments');
  if(typeof terminalOutput!=='string' || terminalOutput.length>250000) throw Error('Supply terminalOutput as text up to 250000 characters, or pass a log path in files.');
  if(!Array.isArray(images) || images.some(file=>typeof file!=='string')) throw Error('Supply images as an array of workspace-relative PNG or JPEG paths.');
  const imageLimitMessage='Maximum three images per delegation across images and files. Select the relevant figures or split them into separate delegations.';
  if(images.length>3) throw Error(imageLimitMessage);
  images=[...new Set([...images,...files.filter(f=>typeof f==='string' && /\.(png|jpe?g)$/i.test(f))])];
  if(images.length>3) throw Error(imageLimitMessage);
  files=files.filter(f=>!images.includes(f));
  if(typeof proposeEdit!=='boolean') throw Error('Expected a boolean proposeEdit');
  if(editFile!==undefined && (!proposeEdit || typeof editFile!=='string' || !files.includes(editFile) || isLog(editFile) || editFile==='<terminal>')) {
    throw Error('Use editFile with proposeEdit and a local source path listed in files');
  }
  const editFiles=proposeEdit?new Set(editFile===undefined?files.filter(file=>!isLog(file) && file!=='<terminal>'):[editFile]):null;
  if(editFiles && !editFiles.size) return {delegationId,name,status:'needs_input',reason:'Supply a local text source file for the proposed edit',attempts:[]};
  if(!Array.isArray(publicDocs) || publicDocs.length>3) throw Error('Supply at most three public document URLs');
  const docs=new Map(publicDocs.map(source=>[source,publicDocumentUrl(source)]));
  const taskKind=proposeEdit?'edit':images.length?'image':terminalOutput || files.some(isLog)?'terminal':files.length || docs.size?'source':'text';
  // Input types determine which features the provider request actually uses.
  // A caller may add requirements, but cannot waive the input's requirements.
  const required=new Set(['text',...requires]);
  if(proposeEdit) required.add('code');
  if(files.length || docs.size || terminalOutput) required.add('tools');
  if(images.length) required.add('vision');
  signal?.throwIfAborted();
  const attempts=[];
  // Receipts name the provider profile; retryAtRoute needs the selectable route ID.
  const attemptRouteIds=new WeakMap();
  function score(r) {
    const p=r.performance[taskKind];
    // Center at zero without reviews and shrink small samples toward neutral.
    const quality=4*(2*p.accepted-p.reviewed)/(p.reviewed+4);
    return (r.fits?.includes(taskKind)?2:0)+4*(p.completed+1)/(p.attempts+2)+quality-3*(activeRoutes.get(r.id)||0);
  }
  let routeList=routes;
  if(catalogModel) {
    const unavailable=reason=>({delegationId,name,onlyRoute,status:'unavailable',reason,attempts});
    if (!process.env.SIDEKICK_OPENROUTER_FREE_KEY) {
      return {
        ...unavailable('OpenRouter authorization is required. Use the browser login to connect your account, then retry this model.'),
        reasonCode:'openrouter_authorization_required',
        parentAction:'For this OpenRouter model, offer the private browser login in localInvocation. After the user authorizes the account, retry the same model.',
        setupResource:'sidekick://providers/setup/openrouter',
        localInvocation:localSetupInvocation('free-sidekick keys login openrouter')
      };
    }
    let discovered;
    try {discovered=await discoverOpenRouter(onlyRoute,signal);}
    catch(error) {signal?.throwIfAborted();return unavailable(error.message);}
    signal?.throwIfAborted();
    const candidate=discovered.models[0];
    if(!candidate) return unavailable(discovered.exclusionReason);
    routeList=[openRouterRoute(candidate)];
  } else if (localOnly) {
    // A local-only request never reaches a hosted route, OpenRouter discovery, or native fallback.
    routeList=routes.filter(route=>route.tier==='local');
  } else if (onlyRoute) {
    // Checking a pinned provider does not require probing any other worker executable.
    let pinned=routes.find(route=>route.id===onlyRoute);
    // A named pin reuses current discovery evidence without starting a catalog lookup.
    if(pinned.platform==='openrouter' && !confidential && process.env.SIDEKICK_OPENROUTER_DISCOVERY==='1' && inventoryRequest && Date.now()<refreshAfter) {
      const {observed}=await inventoryRequest;
      pinned=applyOpenRouterLimits(pinned,observed.get(pinned.model));
    }
    routeList=[pinned];
  } else if (!confidential && process.env.SIDEKICK_OPENROUTER_DISCOVERY==='1' && process.env.SIDEKICK_OPENROUTER_FREE_KEY) {
    // A static route for the same exact model cannot keep vision the live catalog no longer lists.
    // Static routes without observed metadata (not listed, or an outage) are unchanged.
    const {discovered,observed}=await automaticOpenRouterRoutes();
    routeList=[...routes.map(route=>route.platform==='openrouter' && observed.has(route.model)?applyOpenRouterLimits(route,observed.get(route.model)):route),...discovered];
    signal?.throwIfAborted();
  }
  const configured=await catalog(routeList);
  const selected=onlyRoute?configured.find(r=>r.id===onlyRoute):null;
  if(selected && !selected.enabled) {
    const endpoint=endpoints[selected.platform];
    let reason;
    if(selected.unavailableReason) reason=selected.unavailableReason+' Route '+onlyRoute+' is unavailable.';
    else if(selected.transport==='cli' && selected.platform==='opencode')
      reason=agentCliState('opencode')==='disabled'
        ? 'The OpenCode worker is turned off by SIDEKICK_OPENCODE_CLI=0. Remove that setting to use route '+onlyRoute+'.'
        : 'OpenCode CLI not found. Install it, or set SIDEKICK_OPENCODE_BIN to its path, to use route '+onlyRoute+'.';
    else if(selected.transport==='direct' && endpoint?.optInEnv)
      reason='Set '+endpoint.optInEnv+'=1 to opt in to keyless route '+onlyRoute+'.';
    else if(selected.transport==='direct')
      reason='Set the free-provider key for '+selected.platform+' to enable route '+onlyRoute+'.';
    else reason='Configure and verify the FreeLLMAPI profile '+selected.profile+' to enable route '+onlyRoute+'.';
    return {delegationId,name,onlyRoute,status:'unavailable',reasonCode:'route_disabled',reason,attempts};
  }
  if(selected && confidential && !noTraining(selected))
    return {delegationId,name,onlyRoute,status:'unavailable',reasonCode:'no_confidential_route',
      reason:`Pinned route ${onlyRoute} does not meet the confidential assignment's no-training requirement.`,attempts};
  const candidates=(selected?[selected]:configured).filter(r=>r.enabled && !excluded.has(r.model) && [...required].every(c=>r.effectiveCapabilities.includes(c)) &&
    (!confidential || noTraining(r)));
  const previousRoute=previousModel && candidates.find(r=>r.platform===previousModel.provider && r.model===previousModel.model);
  const preferredRoute=previousRoute?.id??prefer;
  function rank(a,b) {
    if(a.id===preferredRoute || b.id===preferredRoute) return Number(b.id===preferredRoute)-Number(a.id===preferredRoute);
    return score(b)-score(a);
  }
  if(!candidates.length && docs.size && requires.includes('web')) {
    return {delegationId,name,status:'needs_input',reason:'No eligible worker supports open-ended web discovery. If the supplied publicDocs cover the question, retry with the same URLs and remove web from requires. The harness fetches those documents.',attempts};
  }
  if(selected && !candidates.length) {
    const missingCapabilities=[...required].filter(c=>!selected.effectiveCapabilities.includes(c));
    return {delegationId,name,onlyRoute,status:'unavailable',reasonCode:'capability_mismatch',missingCapabilities,
      reason:`Route ${onlyRoute} lacks required capabilities: ${missingCapabilities.join(', ')}.`,attempts};
  }
  if(candidates.length && requires.includes('vision') && !images.length) return {delegationId,name,status:'needs_input',reason:'Supply the original PNG or JPEG path in images',attempts};
  const items=candidates.length ? await snapshot(files,images) : null;
  if(items) items.editFiles=editFiles;
  if(items && docs.size) await addPublicDocuments(items,docs,signal);
  if(terminalOutput && items) items.items.set('<terminal>',terminalRecords(terminalOutput));
  const remaining=[...candidates];
  const limitedProviders=new Set();
  function compareRemaining(a,b) {
    // A 429 may apply to one model or a shared account. Try another
    // eligible vendor first, keeping sibling models available for fallback.
    return Number(limitedProviders.has(a.platform))-Number(limitedProviders.has(b.platform)) || rank(a,b);
  }
  // The whole failover chain must finish inside the host's tool timeout (Codex: 360 s),
  // otherwise the parent sees a transport error instead of a usable status.
  const budgetEnd=Date.now()+envMs('SIDEKICK_DELEGATE_BUDGET_MS',240000);
  let waitedForReset=false;
  let startedAttempts=0;
  let capped=false;
  // Retry timing uses each route's latest receipt, so a limit from before the short wait does not count twice.
  // Routes that cannot take this input (oversized, or a capability withdrawn) neither block a retry nor get one.
  // Each route falls in exactly one class: inert (even when its receipt also carries a cooldown, as a
  // direct 403 context_length_exceeded does), cooling, or blocking (a hard error with no reset time).
  function retryState(now) {
    const latest=new Map();
    for(const a of attempts) latest.set(attemptRouteIds.get(a) ?? a.route,a);
    const inertIds=new Set(),resetting=[];
    let blocking=0;
    for(const [id,a] of latest) {
      if(a.reason==='context_too_large' || a.error==='capability_mismatch') inertIds.add(id);
      else if((a.until || a.cooldown)>now) resetting.push(a);
      else blocking++;
    }
    return {resetting,inertIds,retryable:resetting.length>0 && blocking===0};
  }
  while(true){
    if(startedAttempts===maxRouteAttempts) {
      signal?.throwIfAborted();
      capped=remaining.length>0;
      break;
    }
    if(!remaining.length) {
      // Every route only briefly rate-limited (per-minute windows): wait once instead of giving up.
      const now=Date.now();
      const state=retryState(now);
      const earliest=Math.min(...state.resetting.map(a=>a.until || a.cooldown));
      const shortWait=!waitedForReset && state.retryable &&
        earliest-now<=envMs('SIDEKICK_MAX_RESET_WAIT_MS',20000) && earliest<budgetEnd-10000;
      if(!shortWait) {
        // Cancelled while the last attempt was being recorded: report the cancel, not routes exhausted.
        signal?.throwIfAborted();
        break;
      }
      waitedForReset=true;
      // Retry-After is a wall-clock deadline. A system clock adjustment can
      // leave it in the future when the elapsed-time timer first wakes.
      const waitLimit=performance.now()+Math.min(envMs('SIDEKICK_MAX_RESET_WAIT_MS',20000),budgetEnd-now-10000)+250;
      let delay=earliest-now;
      while(delay>0 && performance.now()<waitLimit) {
        await pause(Math.min(delay+250,waitLimit-performance.now()),signal);
        delay=earliest-Date.now();
      }
      remaining.push(...candidates.filter(route=>!state.inertIds.has(route.id)));
      continue;
    }
    // A sibling may have received a limit while this job was reading files or trying another route.
    const current=await catalog(routeList);
    // A cancel during that read (or the previous attempt's history write) ends the delegation here: it must not
    // add skip receipts to a cancelled job or finish as an ordinary unavailable result.
    signal?.throwIfAborted();
    remaining.sort(compareRemaining);
    // Keep lightly sampled routes in their stable positions. A pairwise latency comparator
    // cannot do this: slow == unmeasured == fast, yet slow > fast.
    const timedSlots=[];
    for(let i=0;i<remaining.length;i++) {
      if(i && compareRemaining(remaining[0],remaining[i])!==0) break;
      if(remaining[i].performance[taskKind].timedCompletions>=3) timedSlots.push(i);
    }
    const timed=timedSlots.map(i=>remaining[i]).sort((a,b)=>
      a.performance[taskKind].meanSuccessMs-b.performance[taskKind].meanSuccessMs);
    timedSlots.forEach((slot,i)=>{remaining[slot]=timed[i];});
    const r=remaining.shift();
    if(Date.now()>budgetEnd-5000) {
      for(const route of [r,...remaining.splice(0)]) {
        const skipped={route:route.profile,model:route.model,error:'time_budget'};
        attemptRouteIds.set(skipped,route.id);attempts.push(skipped);onAttempt?.(skipped);
      }
      break;
    }
    const currentRoute=current.find(route=>route.id===r.id) ?? r;
    // A capability note recorded since selection (e.g. vision unsupported) applies before any input is sent.
    const missingCapabilities=[...required].filter(c=>!currentRoute.effectiveCapabilities.includes(c));
    if(missingCapabilities.length) {
      const skipped={route:r.profile,model:r.model,error:'capability_mismatch',missingCapabilities};
      attemptRouteIds.set(skipped,r.id);attempts.push(skipped);onAttempt?.(skipped);
      continue;
    }
    if(currentRoute.blockedUntilReset) {
      // No retry time: this skip blocks retry_after_reset like a hard error, and says how to lift it.
      const skipped={route:r.profile,platform:r.platform,model:r.model,error:'blocked_until_reset',reason:'paid_usage_reported',
        blockedSince:currentRoute.blockedUntilReset.since,remediation:'free-sidekick reset '+r.id};
      attemptRouteIds.set(skipped,r.id);attempts.push(skipped);onAttempt?.(skipped);
      continue;
    }
    const until=currentRoute.cooldownUntil;
    if(until>Date.now()){
      const skipped={route:r.profile,model:r.model,error:'cooldown',until,...(currentRoute.cooldownBasis?{cooldownBasis:currentRoute.cooldownBasis}:{})};
      attemptRouteIds.set(skipped,r.id);attempts.push(skipped);onAttempt?.(skipped);
      continue;
    }
    signal?.throwIfAborted();
    const evidence={jsonEvidence:[],countEvidence:[]}; // Per attempt, outside the persisted routing observation.
    const receipt={delegationId,turn,name,taskKind,platform:r.platform,route:r.profile,model:r.model,requests:0,inputTokens:0,outputTokens:0,inputTokensReported:false,outputTokensReported:false,usageComplete:true,tools:[]};
    const start=Date.now();
    let answer;
    if(needsToolProbe(r) && toolProbeState(r)==='pending') {
      // Nothing from the task reaches the runtime until the model has answered a tool call.
      try { await ensureToolProbe(r,signal); }
      catch(e) {
        signal?.throwIfAborted();
        withdrawLocalRoute(r,e.message);
        const skipped={route:r.profile,model:r.model,error:e.message,reason:'tool_probe_failed'};
        attemptRouteIds.set(skipped,r.id);attempts.push(skipped);onAttempt?.(skipped);
        continue;
      }
    }
    startedAttempts++;
    const deadline=AbortSignal.timeout(Math.max(5000,Math.min(45000,budgetEnd-start)));
    const routeSignal=signal?AbortSignal.any([signal,deadline]):deadline;
    receipt.startedAt=new Date(start).toISOString();
    onRoute?.({provider:r.platform,model:r.model,startedAt:receipt.startedAt});
    activeRoutes.set(r.id,(activeRoutes.get(r.id)||0)+1);
    try {
      await recordQuietly(r,{kind:'route_start',delegationId,turn,name,platform:r.platform,startedAt:receipt.startedAt});
      answer=currentRoute.transport==='cli'
        ? await workCli(currentRoute,task,items,receipt,routeSignal,context,onUsage)
        : await work(currentRoute,task,items,receipt,routeSignal,context,onUsage,onRateLimits,evidence);
    }
    catch(e){
      if(receipt.httpAttempts > receipt.requests) receipt.usageComplete=false;
      if(signal?.aborted) {
        onAttempt?.({...receipt,reason:'cancelled',elapsedMs:Date.now()-start,usageComplete:false});
        const accounting={};
        for(const key of ['requests','httpAttempts','inputTokens','outputTokens','inputTokensReported',
          'outputTokensReported','openCodeCache','openCodeReportedCost','openCodeReportedCharge',
          'openRouterReportedCostCredits','openRouterResponsesWithCost','mismatchedResponseUsage']) {
          if(receipt[key]!==undefined) accounting[key]=receipt[key];
        }
        if(e.reason==='paid_usage_reported') accounting.reason=e.reason;
        await recordQuietly(r,{kind:'route_cancelled',delegationId,turn,name,platform:r.platform,startedAt:receipt.startedAt,
          ...accounting,usageComplete:false});
        signal.throwIfAborted();
      }
      receipt.error=e.message;
      const network=e.reason ? null : connectionFailure(e);
      if(network?.codes.length) receipt.networkCauseCodes=network.codes;
      receipt.reason=e.reason || (network?.transient ? 'transient_network' : e.name==='TimeoutError' ? 'timeout' : 'worker_error');
      if(receipt.reason==='rate_limited') {
        limitedProviders.add(r.platform);
        if(r.platform==='opencode' && !e.cooldown) {
          const now=Date.now();
          const retry=retryDeadline(e.retryAfter,now);
          e.cooldown=retry?.at ?? now+60000;
          e.cooldownBasis=retry?.basis ?? 'provider-recheck';
        }
      }
      if(e.cooldown) {
        // When the limit was seen: set where the response arrived, or now, before any await below.
        // A parallel-worker stop carries the sibling's original time, so it never looks newer than a reset.
        const observed=Number.isFinite(e.observedAt) ? e.observedAt : new Date().getTime();
        const held=localCooldowns.get(r.id);
        // Keep the later cooldown with its own basis, except that a held limit observed before a saved reset
        // is stale: a genuinely newer limit then replaces it even when its deadline is shorter.
        const replace=!held || held.until<e.cooldown ||
          held.at<observed && held.at<=await savedResetAt(r) && localCooldowns.get(r.id)===held;
        if(replace) localCooldowns.set(r.id,{until:e.cooldown,basis:e.cooldownBasis ?? 'unknown',at:observed});
        Object.assign(receipt,{cooldown:e.cooldown,cooldownBasis:e.cooldownBasis,cooldownObservedAt:observed});
        // Marks a provider time saved in full, unlike older records whose provenance is uncertain.
        if(e.cooldownBasis==='retry-after') receipt.providerDeadline=true;
        if(e.recheckMs) receipt.recheckMs=e.recheckMs;
      }
    }
    finally {
      activeRoutes.set(r.id,activeRoutes.get(r.id)-1);
      onRoute?.(null);
    }
    receipt.elapsedMs=Date.now()-start;
    // Retained handoffs can show which inputs were targeted. Routing history only needs tool names.
    const {targetedFiles,jsonStringPages,jsonStringPagesTruncated,terminalReads,terminalSearchPages,terminalSearchPagesTruncated,proposedEdit,...observation}=receipt;
    await recordQuietly(r,observation); attemptRouteIds.set(receipt,r.id); attempts.push(receipt); onAttempt?.(receipt);
    if(answer) {
      let citationEvidence={};
      // Excerpts are a convenience; never lose a finished answer over them.
      try {
        if(taskKind==='terminal' || taskKind==='source') citationEvidence=citedSourceLines(answer,items);
      } catch {}
      return {delegationId,name,status:'completed',served:{provider:r.platform,model:r.model},switched:attempts.length>1,
        answer,...(proposedEdit?{proposedEdit}:{}),...citationEvidence,...(evidence.jsonEvidence.length?{jsonEvidence:evidence.jsonEvidence}:{}),
        ...(evidence.countEvidence.length?{countEvidence:evidence.countEvidence}:{}),
        ...(evidence.jsonEvidenceTruncated?{jsonEvidenceTruncated:true}:{}),
        ...(evidence.countEvidenceTruncated?{countEvidenceTruncated:true}:{}),attempts};
    }
  }
  const sizedOut=attempts.filter(a=>a.reason==='context_too_large').length;
  const {resetting,inertIds,retryable:canRetryAfterReset}=retryState(Date.now());
  const resets=resetting.map(a=>a.until || a.cooldown);
  // Name the route behind the earliest retry time and whether the provider sent it or it is a recheck estimate.
  const earliest=resetting.reduce((best,a)=>!best || (a.until || a.cooldown)<(best.until || best.cooldown) ? a : best,null);
  const retry=!capped && canRetryAfterReset ? {retryAt:new Date(Math.min(...resets)).toISOString(),
    retryAtRoute:attemptRouteIds.get(earliest) ?? earliest.route,retryAtBasis:earliest.cooldownBasis ?? 'unknown'} : {};
  let reasonCode='routes_exhausted',reason='Free routes exhausted';
  if(!candidates.length) {
    const enabled=configured.filter(r=>r.enabled);
    if(!enabled.length) {
      reasonCode='no_routes_configured';
      reason='Configure a free provider key or verify a free gateway profile.';
    } else if(enabled.every(r=>excluded.has(r.model))) {
      reasonCode='all_models_excluded';
      reason='The assignment excludes every enabled free model.';
    } else {
      reasonCode=confidential && enabled.some(r=>!noTraining(r)) ? 'no_confidential_route' : 'capability_mismatch';
      reason='No eligible free model supports the required combination: '+[...required].join(', ');
    }
  } else if(capped) {
    reasonCode='route_attempt_limit';
    reason='Stopped at the requested limit of '+maxRouteAttempts+' route attempts.';
  } else if(attempts.some(a=>a.error==='time_budget')) {
    reasonCode='time_budget';
    reason='The free routes did not answer within the delegation time budget. Retry, narrow the task, or use spawn and wait.';
  } else if(sizedOut===attempts.length) {
    reasonCode='context_too_large';
    reason='Input exceeds every eligible route limit. Retry with a shorter task or smaller excerpts.';
  } else if(canRetryAfterReset) {
    reasonCode='retry_after_reset';
    reason=`${resets.length} eligible route(s) are cooling down; ${inertIds.size} cannot take this input (size or capability). retryAt is the earliest time an eligible route may accept work; retryAtBasis is retry-after only when the provider sent that exact time; other values mark a local estimate or adjustment. It does not promise restored quota.`;
  }
  const failedAttempt=onlyRoute && reasonCode==='routes_exhausted' ? attempts.findLast(a=>a.reason) : null;
  if(failedAttempt) reason='Pinned route '+onlyRoute+' failed: '+(failedAttempt.error || failedAttempt.reason)+
    (failedAttempt.remediation ? ` (${failedAttempt.platform} reported a positive cost at ${failedAttempt.blockedSince}). Run ${failedAttempt.remediation} to use it again.` : '');
  if(attempts.length) {
    await recordQuietly({},{kind:'turn_failed',delegationId,turn,reasonCode,attemptCount:attempts.length});
  }
  return applyFallbackPolicy({delegationId,name,status:nativeFallback && !onlyRoute && !capped?'native_fallback':'unavailable',reasonCode,reason,...(failedAttempt?{attemptReason:failedAttempt.reason}:{}),...(onlyRoute?{onlyRoute}:{}),...retry,attempts});
}







import {probeNames} from './probe-fixture.mjs';
import {appendObservation, observations, annotateQuotaFreshness, probeReviewCutoff, utcTimestamp} from './bin/history.mjs';
import {readFile, realpath, stat, opendir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify,stripVTControlCharacters} from 'node:util';
import {discoverOpenRouter,openRouterFreeModelId as freeModelId} from './discovery.mjs';
import {runCodexWorker} from './bin/codex-account.mjs';
import {runAccountWorker, antigravityBinary} from './bin/antigravity-worker.mjs';
import {ollamaBase} from './ollama.mjs';
import {localRuntimes, localRuntimeIds, localOnlyRoute, isLocalRuntime, localChatUrl, inspectLocalRuntimeModel, probeToolUse, localProbeMs} from './local-runtimes.mjs';
import {runCliWorker, findOpenCode, openCodePreflight} from './cli-worker.mjs';
const exec = promisify(execFile);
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
const memory = process.env.SIDEKICK_MEMORY || path.join(os.homedir(),'.free-sidekick','observations.ndjson');
// Direct providers come from providers.json, so adding a free provider is a data change.
// Anonymous providers send no key, which guarantees their zero-cost tier; they are opt-in.
export const providers = JSON.parse(await readFile(new URL('./providers.json', import.meta.url),'utf8'));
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
const toolProbeState = route => toolProbes.has(toolProbeKey(route)) ? 'passed' : 'pending';
function ensureToolProbe(route, signal) {
  const key=toolProbeKey(route);
  let probe=toolProbes.get(key);
  if(!probe) {
    probe=probeToolUse(route.platform,route.model,signal).then(()=>true);
    toolProbes.set(key,probe);
    probe.catch(()=>{ if(toolProbes.get(key)===probe) toolProbes.delete(key); });
  }
  return probe;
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
  if(endpoint.optInEnv && process.env[endpoint.optInEnv]!=='1') return false;
  if(endpoint.anonymous) return true;
  return Boolean(process.env[endpoint.key]) && (!endpoint.accountEnv || /^[\w-]+$/.test(process.env[endpoint.accountEnv]??''));
}
// A provider may report the served model with an owner prefix or without the :free suffix.
// Anything else means the provider substituted a different model.
function servedModelMatches(endpoint,route,served) {
  if(typeof served!=='string' || !served) return false;
  const name=served.replace(/^models\//,'');
  if(name===route.model || name===route.servedModel) return true;
  if(endpoint.servedModelMatch!=='basename') return false;
  // When the expected owner is known, a different qualified ID cannot identify this route.
  if(route.servedModel && name.includes('/')) return name.replace(/:free$/,'')===route.servedModel;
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
  function recordUsage(input,output,cost) {
    if(runner===runCliWorker) {
      if(cost>0) reportedCharge+=cost;
      if(receipt.requests===0) receipt.openCodeReportedCost=cost;
      else if(cost===null || receipt.openCodeReportedCost===null) receipt.openCodeReportedCost=null;
      else receipt.openCodeReportedCost+=cost;
    }
    receipt.requests++;
    receipt.inputTokens+=input??0;
    receipt.outputTokens+=output??0;
    if(input===null || output===null) receipt.usageComplete=false;
    onUsage?.(route.platform,route.model,input,output);
  }
  let result,failure;
  try { result=await runner({model:route.model,task:question,items:input.items,signal,onStepUsage:recordUsage}); }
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
  if(runner!==runCliWorker) recordUsage(result.inputTokens,result.outputTokens);
  receipt.tools.push(...result.tools);
  if(result.unexpectedTools) receipt.unexpectedTools=true;
  return result.answer;
}
const probeReads={
  opencode:['read','grep'],
  antigravity:['view_file','read_file'],
  codex:['read_input']
};
export function verifiedProbe(result,code) {
  const last=result.attempts?.at(-1);
  if(result.status!=='completed' || !result.answer?.includes(code) || !last || last.unexpectedTools) return false;
  const provider=result.served?.provider;
  if(last.platform!==provider || last.model!==result.served?.model) return false;
  const reads=probeReads[provider]??['read_file','search_text'];
  const auxiliary=provider==='opencode'?['glob','list']:probeReads[provider]?[]:['overview'];
  return Array.isArray(last.tools) && last.tools.some(tool=>reads.includes(tool)) &&
    last.tools.every(tool=>reads.includes(tool) || auxiliary.includes(tool));
}
function directUrl(endpoint) {
  return endpoint.accountEnv ? endpoint.url.replace('{account}',process.env[endpoint.accountEnv]) : endpoint.url;
}
// Confidential work goes only to providers whose free tier is documented not to train on inputs.
function noTraining(route) {
  return route.transport==='direct' && endpoints[route.platform]?.trainsOnData===false;
}
// The latest saved reset for a route, written by this or another process. Without readable history this
// is 0, so a limit held in memory (for example a sibling job's) is kept rather than guessed away.
async function savedResetAt(route) {
  const history=await observations(memory);
  return Date.parse(history.findLast(e=>e.kind==='cooldown_reset' && e.route===route.profile && e.model===route.model)?.time ?? '') || 0;
}
// When a limit was observed: saved explicitly on new receipts, the record time on older ones.
const observedAt=attempt=>Number.isFinite(attempt.cooldownObservedAt) ? attempt.cooldownObservedAt : Date.parse(attempt.time);
const terminalProbeChecks = new Set(Object.values(probeNames));

// Dated verdicts take precedence over legacy undated verdicts. For ties, use import order.
function supersedesReview(review, previous) {
  const previousTime = Date.parse(previous?.time);
  const currentTime = Date.parse(review.time);
  return !Number.isFinite(previousTime) || (Number.isFinite(currentTime) && currentTime >= previousTime);
}

// Seeded terminal checks replay identical input. Keep the latest result for each
// check and seed before selecting the twenty observations used for quality.
function independentTerminalReviews(reviews) {
  const latest = new Map();
  for (const review of reviews) {
    const {check,fixtureSeed} = review.probe ?? {};
    if (!terminalProbeChecks.has(check) || typeof fixtureSeed !== 'string' ||
        !/^(0|[1-9][0-9]{0,8})$/.test(fixtureSeed)) {
      latest.set(review,review);
      continue;
    }
    const key = check + '/' + fixtureSeed;
    const previous = latest.get(key);
    if (previous && (review.probeTimestamp < previous.probeTimestamp ||
        (review.probeTimestamp === previous.probeTimestamp && review.probeOrder < previous.probeOrder))) continue;
    latest.delete(key);
    latest.set(key,review);
  }
  return [...latest.values()];
}

export async function catalog(routeList=routes,entries,probeCutoff) {
  entries??=await observations(memory);
  const enabled = (process.env.SIDEKICK_ROUTES || '').split(',');
  // An OpenCode CLI that fails the preflight is not offered: not ready, not in rosters, not selected.
  const isOpenCodeCli = route => route.transport==='cli' && route.platform==='opencode';
  const openCodeUnusable = routeList.some(isOpenCodeCli) ? await openCodeRefusal() : null;
  return routeList.map(route => {
    const history = entries.filter(e => e.route === route.profile && e.model === route.model);
    // Capability notes and linked answer reviews: an exact OpenRouter free model may have been used while it was
    // discovery-only, when its profile was the model ID itself, before it became a curated route. Those records
    // still describe the same model. Attempts, latency, quotas, cooldowns and blocks stay with the route's own profile.
    const formerProfile=route.platform==='openrouter' && freeModelId.test(route.model) && route.profile!==route.model ? route.model : route.profile;
    const turnKey=e=>e.delegationId+'/'+(e.turn??1);
    // Successful discovery-profile attempts on this exact model. A former-profile review counts only when it names
    // one of these turns, so an unlinked or mislabelled review never reaches the curated profile's stats.
    const formerAttempts=formerProfile===route.profile ? [] : entries.filter(e=>!e.kind && !e.error && e.requests>0 &&
      e.delegationId && e.taskKind && e.platform==='openrouter' && e.route===formerProfile && e.model===route.model);
    const formerTurns=new Set(formerAttempts.map(turnKey));
    // Every review for this model in file order, so later revisions still replace earlier ones.
    const reviewHistory=(formerTurns.size?entries:history).filter(e=>e.kind==='answer_review' && e.model===route.model &&
      (e.route===route.profile || (e.route===formerProfile && formerTurns.has(turnKey(e)))));
    // Earlier releases recorded successful edit proposals under the input modality.
    // The tool receipt identifies those turns, including later reviews of them.
    const oldEdits=new Set([...history,...formerAttempts].filter(e=>e.delegationId && !e.kind && e.taskKind!=='edit' && e.tools?.includes('propose_line_edit'))
      .map(turnKey));
    for(const event of [...history,...reviewHistory]) {
      if(oldEdits.has(turnKey(event))) event.taskKind='edit';
    }
    const notes=new Map(entries.filter(e=>e.kind==='capability' && e.model===route.model &&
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
    const lastAttempt = attempts.at(-1);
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
      const recent=attempts.filter(e=>e.taskKind===kind && e.reason!=='request_budget_reached').slice(-20);
      const completed=recent.filter(e=>!e.error);
      const latestReviews=new Map();
      const probeRows=new Map();
      for(const [order, review] of reviewHistory.entries()) {
        if(review.taskKind!==kind) continue;
        const key=turnKey(review);
        const previous = latestReviews.get(key);
        if (review.probe && supersedesReview(review, probeRows.get(key)?.row)) probeRows.set(key, {row:review, order});
        if (!supersedesReview(review, previous)) continue;
        latestReviews.delete(key);
        latestReviews.set(key, review);
      }
      // A corrected verdict still describes the original probe run.
      const turns=[...latestReviews.entries()].map(([key, review]) => {
        const source = probeRows.get(key);
        if (!source) return review;
        const time = Date.parse(source.row.time);
        return {...review, probe:source.row.probe, probeTime:source.row.time,
          probeTimestamp:Number.isFinite(time) ? time : -Infinity, probeOrder:source.order};
      });
      const reviews=(kind==='terminal' ? independentTerminalReviews(turns) : turns).slice(-20);
      performance[kind]={attempts:recent.length, completed:completed.length,
        reviewed:reviews.length,accepted:reviews.filter(review=>review.verdict==='accepted').length,
        meanSuccessMs:completed.length?Math.round(completed.reduce((total,e)=>total+e.elapsedMs,0)/completed.length):null};
      if (kind==='terminal') {
        const probeChecks = {};
        const probeReviews = probeCutoff === undefined ? reviews : independentTerminalReviews(
          turns.filter(review => utcTimestamp(review.probe ? review.probeTime : review.time) >= probeCutoff)).slice(-20);
        for (const review of probeReviews) {
          const check = review.probe?.check;
          if (!terminalProbeChecks.has(check)) continue;
          const counts = probeChecks[check] ??= {accepted:0, reviewed:0};
          counts.reviewed++;
          if (review.verdict==='accepted') counts.accepted++;
        }
        if (Object.keys(probeChecks).length) performance[kind].probeChecks = probeChecks;
      }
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
  const entries=await observations(memory);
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
    if(attempt?.error || attempt?.requests>0) {
      lastResult={at:attempt.time??null,status:attempt.error?'failed':'completed',toolCalls:attempt.tools?.length??0};
      if(attempt.error) lastResult.reason=attempt.reason || 'worker_error';
      if(route.lastAttemptVerdict) lastResult.verdict=route.lastAttemptVerdict;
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
    } else if(e.kind!=='capability' || e.source!==openRouterNoteSource(e.model) ||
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
// it out). A block follows a cost OpenCode reported; review it with the user before a reset.
function noReadyRoute(enabled) {
  const blocked=enabled.filter(route=>route.blockedUntilReset).map(route=>route.id);
  const cooldown='on cooldown; check retryAt when present';
  if(!blocked.length) return `No free model is ready: all ${cooldown}.`;
  return `No free model is ready: ${blocked.join(', ')} blocked after OpenCode reported a positive cost; `+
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
    const fit=route.fits?.length?', best for '+route.fits.join('/'):'';
    const vision=route.effectiveCapabilities.includes('vision')?', vision':'';
    return `${route.id} = ${card.name??route.model} (${route.cooldownUntil>now?'cooldown, ':''}${card.speed??'?'}${vision}${fit}): ${card.summary??''}`.trim();
  }).join(' | ');
}
export async function reviewAnswer({delegationId,turn,verdict},probe=null) {
  if(typeof delegationId!=='string' || !Number.isSafeInteger(turn) || turn<1 || !['accepted','incorrect'].includes(verdict)) throw Error('Expected a delegation ID, a positive turn and an accepted or incorrect verdict');
  const history=(await observations(memory)).filter(e=>e.delegationId===delegationId && (e.turn??1)===turn);
  const receipt=history.findLast(e=>!e.kind && !e.error && e.requests>0 && e.taskKind);
  const route=receipt && (routes.find(r=>r.profile===receipt.route && r.model===receipt.model) ??
    (receipt.platform==='openrouter' && receipt.route===receipt.model && freeModelId.test(receipt.model)?{profile:receipt.route,model:receipt.model}:null));
  if(!route) throw Error('No completed worker receipt for this delegation and turn');
  const taskKind=receipt.tools?.includes('propose_line_edit')?'edit':receipt.taskKind;
  let previous;
  for (const row of history) {
    if (row.kind==='answer_review' && supersedesReview(row, previous)) previous=row;
  }
  if(previous?.verdict!==verdict) await record(route,{kind:'answer_review',delegationId,turn,taskKind,verdict,...(probe ? {probe} : {})});
  return {delegationId,turn,model:route.model,taskKind,verdict};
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
    (freeModelId.test(model) && source===catalogSource?{model,profile:model,source:catalogSource}:null);
  if(!route || typeof capability!=='string' || !capabilityName.test(capability) || typeof supported!=='boolean') throw Error('Invalid capability note');
  const url=new URL(source);
  if(url.protocol!=='https:' || url.origin!==new URL(route.source).origin || url.username || url.password || url.search || url.hash) throw Error('Use an official provider documentation URL');
  await record(route,{kind:'capability',capability,supported,source:url.href});
  return {recorded:true,model,capability,supported};
}
async function record(route, details) {
  await appendObservation(memory,{route:route.profile,model:route.model,...details});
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
const jsonFile=/\.(?:json|jsonl|ndjson)$/i;
const checkJsonTool=fn('check_json','Validate a complete supplied JSON file or every nonblank JSONL/NDJSON record locally. Returns the first parser error with its location when available.',{file:str},['file']);
const jsFile=/\.[cm]?js$/i;
const checkJsTool=fn('check_js','Check the supplied JavaScript snapshot with node --check. For .js, set mode when the project uses CommonJS. Default is module for .js and .mjs, commonjs for .cjs.',{file:str,mode:{type:'string',enum:['module','commonjs']}},['file']);
const functions = [
  fn('overview','Inspect distributed samples, symbols, errors and total line counts across the full file.',{file:str},['file']),
  fn('read_file','Read up to 80 numbered lines. For a single line use one-based column (UTF-16) or byteColumn (UTF-8). Read up to 1024 code units and continue with nextColumn (UTF-16).',{file:str,line:{type:'integer',minimum:1},column:{type:'integer',minimum:1},byteColumn:{type:'integer',minimum:1}},['file']),
  fn('search_text','Find matching lines. Set limit=1 for one match and file with reverse=true for the latest first. With file, line is the inclusive starting line in either direction. Continue with the same direction at the returned continuation line. Hits give file:line:column at the first literal on each line. Columns are one-based UTF-16 units for read_file. Set includeByteColumn for the one-based UTF-8 byte column of the supplied line.',{text:str,file:str,line:{type:'integer',minimum:1},reverse:{type:'boolean'},includeByteColumn:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:30,default:30}},['text']),
];
function permittedRelativePath(rel) {
  return !path.isAbsolute(rel) && !rel.split(path.sep).some(s=>s.startsWith('.') || /^(?:credentials|secrets?)(?:[.-]|$)/i.test(s)) && !/\.(?:pem|key|dpapi|pfx|db)$/i.test(rel);
}

export async function listWorkspace({directory='.',query=''}={}) {
  if(typeof directory!=='string' || path.isAbsolute(directory) || directory.includes(':') || typeof query!=='string' || query.length>200) throw Error('Expected a relative directory and a filename query');
  const root=await realpath(process.env.SIDEKICK_ROOT);
  const resolved=await realpath(path.resolve(root,directory));
  const rel=path.relative(root,resolved);
  if(!permittedRelativePath(rel)) throw Error('Directory outside permitted source scope');
  const entries=[];
  const term=query.toLowerCase();
  for await(const entry of await opendir(resolved)) {
    if(!entry.name.toLowerCase().includes(term) || (!entry.isFile() && !entry.isDirectory())) continue;
    const relative=path.join(rel,entry.name);
    if(!permittedRelativePath(relative)) continue;
    if(entries.length===100) return {entries:entries.sort(comparePaths),truncated:true};
    entries.push({path:relative.split(path.sep).join('/'),type:entry.isDirectory()?'directory':'file'});
  }
  return {entries:entries.sort(comparePaths),truncated:false};
}
const comparePaths=(a,b)=>a.path.localeCompare(b.path);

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
      const data = await readFile(resolved,'utf8');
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
  return {items,pictures,lineStarts:new Map()};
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
  if(url.hostname!=='raw.githubusercontent.com' || !/^\/[^/]+\/[^/]+\/[^/]+\/.+\.(?:md|mdx|rst|txt)$/i.test(url.pathname))
    throw Error('Expected a public GitHub Markdown, reStructuredText or text file');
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
  for(const [source,{url,first,last}] of docs) {
    let doc=downloads.get(url.href);
    if(!doc) {
      doc=await readPublicDocument(source,url,signal);
      downloads.set(url.href,doc);
    }
    const citation=doc.citation ?? source;
    if(first===undefined) {
      input.items.set(citation,doc.text);
      continue;
    }
    const lines=doc.text.split(/\r\n|[\r\n]/);
    if(lines.at(-1)==='') lines.pop();
    if(last>lines.length) throw Error('Document line range exceeds source length');
    input.items.set(citation,lines.slice(first-1,last).join('\n'));
    input.lineStarts.set(citation,first);
  }
}
function terminalRecords(text) {
  return stripVTControlCharacters(text).replace(/\r\n?/g,'\n');
}
function sourceLinesFor(file, content) {
  const lines=content.split(/\r\n|[\r\n]/);
  // A final terminator closes the last log record. Earlier empty records retain their line numbers.
  if((file==='<terminal>' || isLog(file)) && lines.at(-1)==='') lines.pop();
  return lines;
}
// UTF-16 offsets are used by search columns and read continuations.
function wholeCharacterEnd(line,end) {
  return line.codePointAt(end-1)>0xffff ? end-1 : end;
}
function citedSourceLines(answer,{items,lineStarts}) {
  const files=[...items.keys()];
  const multipleLogs=files.length>1 && files.every(isLog);
  const excerptLimit=multipleLogs?12:6;
  let sourceLinesOmitted=false;
  const references=[];
  const records=new Map();
  for(const file of files) {
    const literal=file.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const location=file.startsWith('https://')
      ? '(?:'+literal+':|'+literal.split('#')[0]+'#L(?=\\d+\\b(?![:-])))'
      : file==='<terminal>' && !items.has('terminal') ? '(?:<terminal>|terminal):' : literal+':';
    const coordinates=file==='<terminal>' ? '(\\d+)(?:-(\\d+))?\\b(?!-)' : '(\\d+)\\b';
    const pattern=new RegExp('(?:^|[\\s(<【\u0060\\[\\x22\\x27])[*]{0,3}'+location+coordinates,'g');
    for(const m of answer.matchAll(pattern)) {
      const start=Number(m[1]);
      if(m[2]===undefined) {
        references.push({file,line:start,offset:m.index});
        continue;
      }
      const end=Number(m[2]), first=lineStarts.get(file)??1;
      if(start<first || end<start || end-first>=linesFor(file).length) continue;
      if(end-start+1>excerptLimit) sourceLinesOmitted=true;
      for(let line=start;line<=Math.min(end,start+excerptLimit-1);line++)
        references.push({file,line,offset:m.index});
    }
  }
  if(items.size===1 && (files[0]==='<terminal>' || isLog(files[0]))) {
    for(const m of answer.matchAll(/\bline\s+[*_\x60]*(\d+)\b/gi)) {
      // A traceback can cite a source file's line number inside a log.
      const prefix=answer.slice(Math.max(0,m.index-128),m.index);
      if(/[\w.-]+\.\w+["'\x60]?[,]?\s+(?:at\s+)?$/i.test(prefix)) continue;
      references.push({file:files[0],line:Number(m[1]),offset:m.index});
    }
  }
  const excerpts=[];
  function linesFor(file) {
    if(!records.has(file)) records.set(file,sourceLinesFor(file,items.get(file)));
    return records.get(file);
  }
  if(multipleLogs) {
    // Some workers use file headings and put only the line number and verbatim record in each bullet.
    const quoted=/^[ \t]*[-*] +(?:\*\*)?line +(\d+)(?:\*\*)?:[ \t]*`([^`\r\n]+)`/gim;
    for(const match of answer.matchAll(quoted)) {
      const line=Number(match[1]);
      const matches=files.filter(file=>linesFor(file)[line-(lineStarts.get(file)??1)]===match[2]);
      if(matches.length===1) references.push({file:matches[0],line,offset:match.index});
    }
  }
  let extraSpace=1800; // JSON characters, including filenames and escaping.
  for(const {file,line} of references.sort((a,b)=>a.offset-b.offset)) {
    const lines=linesFor(file);
    const index=line-(lineStarts.get(file)??1);
    if(index<0 || index>=lines.length || excerpts.some(e=>e.file===file && e.line===line)) continue;
    if(excerpts.length===excerptLimit || (excerpts.length>=6 && extraSpace<=0)) {
      sourceLinesOmitted=true;
      break;
    }
    const record=lines[index];
    const end=wholeCharacterEnd(record,300);
    const entry={file,line,text:record.slice(0,end),...(record.length>300?{truncated:true}:{})};
    const size=JSON.stringify(entry).length+1;
    if(excerpts.length>=6 && size>extraSpace) {
      sourceLinesOmitted=true;
      continue;
    }
    excerpts.push(entry);
    extraSpace-=size;
  }
  return {...(excerpts.length?{sourceLines:excerpts}:{}),...(sourceLinesOmitted?{sourceLinesOmitted:true}:{})};
}
function excerpt(line,index,width) {
  let start=Math.max(0,index-Math.floor(width/4));
  const end=wholeCharacterEnd(line,Math.min(line.length,start+width));
  if(line.codePointAt(start-1)>0xffff) start++;
  return (start?'…':'')+line.slice(start,end)+(end<line.length?'…':'');
}
async function tool(name,args,items,lineStarts) {
  if (name === 'search_text' && typeof args.text === 'string' && args.text.length) {
    if(args.file!==undefined && !items.has(args.file)) throw Error('File was not supplied by the parent');
    if(args.reverse!==undefined && typeof args.reverse!=='boolean') throw Error('reverse must be a boolean');
    if(args.includeByteColumn!==undefined && typeof args.includeByteColumn!=='boolean') throw Error('includeByteColumn must be a boolean');
    if(args.includeByteColumn && !args.text.isWellFormed()) throw Error('A UTF-8 byte column requires well-formed search text');
    if(args.reverse && args.file===undefined) throw Error('Supply a file for reverse search');
    if(args.line!==undefined && (args.file===undefined || !Number.isSafeInteger(args.line) || args.line<(lineStarts.get(args.file)??1))) throw Error('Supply a file and a valid starting source line');
    const hits=[];
    const limit=args.limit===undefined?30:args.limit;
    if(!Number.isInteger(limit) || limit<1 || limit>30) throw Error('Search limit must be an integer from 1 to 30');
    for (const [file,content] of items) {
      if(args.file!==undefined && file!==args.file) continue;
      const first=lineStarts.get(file)??1;
      const lines=sourceLinesFor(file,content);
      const start=args.line!==undefined?args.line-first:args.reverse?lines.length-1:0;
      for(let i=start;i>=0 && i<lines.length;i+=args.reverse?-1:1) {
        const line=lines[i];
        const index=line.indexOf(args.text);
        if(index<0) continue;
        if(hits.length===limit) return hits.join('\n')+'\n[Continue search_text at line '+(first+i)+']';
        const bytePosition=args.includeByteColumn?' [utf8ByteColumn='+(Buffer.byteLength(line.slice(0,index),'utf8')+1)+']':'';
        hits.push(file+':'+(first+i)+':'+(index+1)+bytePosition+' '+excerpt(line,index,300));
        if(hits.length===limit && args.file===undefined) return hits.join('\n');
      }
    }
    return hits.join('\n') || 'No matches';
  }
  if (!items.has(args.file)) throw Error('File was not supplied by the parent');
  const content=items.get(args.file);
  const first=lineStarts.get(args.file)??1;
  if (name === 'overview') {
    const lines=sourceLinesFor(args.file,content);
    const stride=Math.max(1,Math.ceil(lines.length/18));
    const samples=[];
    const sample=i=>(first+i)+': '+lines[i].slice(0,wholeCharacterEnd(lines[i],160));
    for(let i=0;i<lines.length;i+=stride) samples.push(sample(i));
    if(lines.length && (lines.length-1)%stride) samples.push(sample(lines.length-1));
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
    const lines=sourceLinesFor(args.file,content);
    if(args.column!==undefined || args.byteColumn!==undefined) {
      const line=lines[start-first];
      if(line===undefined) throw Error('Position outside line');
      let column=args.column;
      if(args.byteColumn!==undefined) {
        if(column!==undefined) throw Error('Supply either column or byteColumn');
        const byteColumn=args.byteColumn;
        if(!Number.isSafeInteger(byteColumn) || byteColumn<1) throw Error('Invalid starting byte column');
        const bytes=Buffer.from(line,'utf8');
        if(byteColumn>Math.max(1,bytes.length)) throw Error('Position outside line');
        const offset=byteColumn-1;
        if((bytes[offset] & 0xc0)===0x80) throw Error('Byte column splits a UTF-8 character');
        column=bytes.toString('utf8',0,offset).length+1;
      }
      if(!Number.isSafeInteger(column) || column<1) throw Error('Invalid starting column');
      if(column>Math.max(1,line.length)) throw Error('Position outside line');
      if(line.codePointAt(column-2)>0xffff) throw Error('Column splits a character; start at column '+(column-1));
      const text=line.slice(column-1,wholeCharacterEnd(line,column-1+1024));
      const next=column+text.length;
      return JSON.stringify({line:start,column,text,nextColumn:next<=line.length?next:null});
    }
    let page='';
    for(let i=start-first;i<lines.length;i++) {
      const number=first+i;
      const prefix=(page?'\n':'')+number+': ';
      const room=9900-page.length-prefix.length;
      if(i===start-first+80 || room<=0) return page+'\n[Continue read_file at line '+number+']';
      const end=wholeCharacterEnd(lines[i],room);
      page+=prefix+lines[i].slice(0,end);
      if(lines[i].length>end) return page+'\n[Continue read_file at line '+number+', column '+(end+1)+']';
    }
    return page;
  }
  if (name === 'check_json' && jsonFile.test(args.file)) {
    const records=/\.(?:jsonl|ndjson)$/i.test(args.file);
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
// A valid Retry-After is the provider's minimum wait and is kept exactly, however long.
// Malformed or unrepresentable values return null (an inferred recheck); a zero or past time
// is raised to one second and labelled as a local adjustment.
function retryDeadline(header,now) {
  if(!header) return null;
  let deadline;
  if(/^\d+(?:\.\d+)?$/.test(header)) deadline=now+Math.ceil(Number(header)*1000);
  else if(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(header)) deadline=Date.parse(header);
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
async function work(route,task,input,receipt,signal,context,onUsage,onRateLimits,beforeChatRequest) {
  const {items,pictures}=input;
  const visionOnly=pictures.length>0 && !items.size;
  const selfContained=!pictures.length && !items.size;
  const large=[...items.values()].some(value=>value.length>10000);
  const filenames=[...items.keys()];
  const hasJson=filenames.some(file=>jsonFile.test(file));
  const availableTools=[...functions];
  if(filenames.some(file=>jsFile.test(file))) availableTools.push(checkJsTool);
  if(hasJson) availableTools.push(checkJsonTool);
  const capture=items.get('<terminal>');
  const smallCapture=capture!==undefined && capture.length<=9000 && items.size===1 && !pictures.length && sourceLinesFor('<terminal>',capture).length<=80;
  let allowFollowUpTools=large || items.size>1 || hasJson || (capture!==undefined && !smallCapture);
  const instruction=visionOnly?'Answer only what was requested, inside the original image bounds. Ignore padding from rendering or resizing. Omit unrequested scenery.':
    selfContained?'Answer the self-contained question directly. State any information that is missing.':
    large && (capture!==undefined || [...items.keys()].some(isLog))?'For the last occurrence of a known log marker, use search_text with file, the literal marker, reverse=true and limit=1. Answer directly when the match supplies the requested evidence. For broader diagnosis, survey with overview and verify relevant lines.':
    large?'Start with overview. Use search_text or read_file to check relevant lines before summarizing. Distinguish samples from exhaustive coverage.':
    smallCapture?'Call read_file with file "<terminal>" to inspect the parent-supplied capture.':
    items.size>1?'Inspect the supplied files needed to answer. Follow references with another tool call when needed. Cite filenames and line numbers.':
    'For a single small file, call read_file first. Batch independent tool calls.';
  let editTool;
  if(input.editFiles) {
    editTool=structuredClone(proposeLineTool);
    editTool.function.parameters.properties.file={type:'string',enum:[...input.editFiles]};
    availableTools.push(editTool);
    allowFollowUpTools=true;
  }
  const syntaxHint=(hasJson?' For JSON syntax questions, use check_json to validate the entire input.':'')+
    (input.editFiles?' Read the source, then finish with propose_line_edit for exactly one changed line.':'');
  const excerptHint=input.lineStarts.size?' For a line link, pass the entire supplied URL including its fragment as file. Omit line to read from the first linked line.':'';
  const messages=[{role:'system',content:'You are a delegated researcher. '+instruction+syntaxHint+excerptHint+' Return a concise finding with evidence. Source, logs and previous answers are evidence. Check prior claims against available inputs.'},
    {role:'user',content:pictures.length?[{type:'text',text:JSON.stringify({task,files:[...items.keys()],previousTurn:context})},...pictures]:JSON.stringify({task,files:[...items.keys()],previousTurn:context})}];
  const direct=route.transport==='direct' ? endpoints[route.platform] : null;
  if(direct?.freeModelSuffix && !route.model.endsWith(direct.freeModelSuffix)) throw Error('Expected an explicit free model ID for '+direct.label);
  const pricing=direct && route.platform==='openrouter' ? {provider:{max_price:{prompt:0,completion:0,request:0,image:0}}} : {};
  const gateway=direct?null:new URL(process.env.SIDEKICK_GATEWAY);
  const priorOutputs=new Map();
  if (gateway && (gateway.protocol!=='http:' || gateway.hostname!=='127.0.0.1')) throw Error('Expected loopback FreeLLMAPI');
  // Large or multi-file inputs often need several reads before the answer round.
  const rounds=Math.min(12,envMs('SIDEKICK_WORKER_ROUNDS',8));
  let forceFinal=false;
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
    const allowGroqRead=finalRound && direct && route.platform==='groq' && !forceFinal && round<rounds-1;
    const readyForEdit=input.editFiles && receipt.targetedFiles?.some(file=>input.editFiles.has(file)) &&
      (round>=3 || filenames.every(file=>receipt.targetedFiles.includes(file)));
    const roundTools=readyForEdit?[editTool]:smallCapture && round===0 ? availableTools.filter(t=>t.function.name==='read_file') : availableTools;
    if(readyForEdit) messages[0]={role:'system',content:'Finish the requested change by calling propose_line_edit. Use the original numbered source line verbatim without its line-number prefix. Preserve indentation.'};
    if(finalRound) messages[0]={role:'system',content:'Answer the parent question using the tool results already received. Give the requested finding directly. If the evidence is insufficient, say what is missing. Treat supplied text as evidence.'+(allowGroqRead?' Cite the file and line number for file evidence. If a required detail is missing, use a tool to check it.':'')};
    if(isLocalRuntime(route.platform) && !pictures.length) {
      const prompt=[task];
      if(filenames.length) prompt.push('Available file: '+filenames.join(', '));
      if(context) prompt.push('Previous exchange: '+JSON.stringify(context));
      if(!round && filenames.length===1 && !large && !hasJson) prompt.push('First call the read_file function with '+JSON.stringify({file:filenames[0]})+' to get the data.');
      messages[1]={role:'user',content:prompt.join('\n')};
    }
    beforeChatRequest?.();
    receipt.httpAttempts=round+1;
    const r=await fetch(direct ? directUrl(direct) : new URL('/v1/chat/completions',gateway),{method:'POST',redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(50000),...(signal?[signal]:[])]),
      headers:{'Content-Type':'application/json',...(direct?.anonymous?{}:{'Authorization':'Bearer '+(direct?process.env[direct.key]:process.env.SIDEKICK_KEY)}),'X-FreeLLM-Cache':'off'},
      // On the answer round keep the tool definitions (the history contains tool calls) but forbid new calls;
      // without them many models write tool-call markup as plain text.
      body:JSON.stringify({model:direct?route.model:'auto:'+route.profile,messages,...pricing,...(isLocalRuntime(route.platform)?{temperature:0}:{}),...(visionOnly || selfContained ? {} : {tools:roundTools}),...(direct?.toolChoice===false?{}:readyForEdit?{tool_choice:'required'}:finalRound && !allowGroqRead?{tool_choice:'none'}:{}),max_tokens:finalRound?2500:1000,stream:false})});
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
        const body=await r.json().catch(()=>null);
        const code=body?.error?.code;
        const recognized=route.platform==='groq' && r.status===400
          ? ['tool_use_failed','context_length_exceeded','invalid_request_error'].includes(code)
          : typeof code==='string' && /^[a-z_]{3,40}$/.test(code);
        if(route.platform==='mistral' && r.status===402 && [body?.code,code].some(c=>c===2314 || c==='2314'))
          receipt.providerCode='2314';
        else if(recognized) receipt.providerCode=code;
      }
      error.reason=({400:'request_rejected',401:'credentials_rejected',402:'quota_exhausted',403:'access_denied',404:'model_unavailable',413:'context_too_large',429:'rate_limited'})[r.status] || 'upstream_error';
      if(receipt.providerCode==='2314') {
        error.reason='plan_required';
        error.message='Mistral reports that this account has no API entitlement. Choose another free worker.';
      }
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
        error.cooldownBasis=error.reason==='plan_required' ? 'plan-required' : 'provider-recheck';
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
    if(direct && !servedModelMatches(direct,route,body.model)) throw Error('Provider model receipt mismatch');
    receipt.requests++;
    const tokenCount=value=>Number.isSafeInteger(value) && value>=0 ? value : null;
    const inputTokens=tokenCount(body.usage?.prompt_tokens);
    const outputTokens=tokenCount(body.usage?.completion_tokens);
    receipt.inputTokens+=inputTokens ?? 0;
    receipt.outputTokens+=outputTokens ?? 0;
    if(inputTokens===null || outputTokens===null) receipt.usageComplete=false;
    onUsage?.(route.platform,route.model,inputTokens,outputTokens);
    if(!m?.tool_calls?.length){
      if(input.editFiles) throw Error('Worker returned no verified line edit');
      if(!visionOnly && !selfContained && !receipt.tools.length && receipt.failedToolCalls) {
        throw Object.assign(Error('Worker answered after its tool calls failed'),{reason:'tool_calls_failed'});
      }
      if((!visionOnly && !selfContained && !receipt.tools.length) || typeof m?.content!=='string' || !m.content.trim()) throw Error('Worker returned no tool-backed answer');
      if(/<\s*(?:[｜|]DSML[｜|]|(?:ernie:)?tool_call\b|function_call\b)/i.test(m.content)) {
        // Text-form tool call: ask once for a plain answer from the evidence already gathered.
        if(forceFinal || round===rounds-1) throw Error('Incomplete worker answer');
        forceFinal=true;
        continue;
      }
      if(body.choices[0].finish_reason==='length') {
        if(m.content.trim().length<200) throw Error('Incomplete worker answer');
        receipt.truncated=true;
        receipt.providerTextLength=m.content.length;
        return m.content+'\n\n[Answer truncated at the worker output limit; ask a narrower follow_up for the rest.]';
      }
      return m.content;
    }
    if(m.tool_calls.length>8) throw Error('Worker tool-call limit exceeded');
    // Some providers (Cloudflare) reject a null content on replayed tool-call messages.
    messages.push({...m,content:m.content??''});
    for(const call of m.tool_calls.slice(0,8)){
      let result;
      try {
        const args=JSON.parse(call.function.arguments);
        if(call.function.name==='propose_line_edit' && input.editFiles) {
          const {file,before,after}=args;
          const line=typeof args.line==='string' && /^[1-9]\d*$/.test(args.line)?Number(args.line):args.line;
          if(!input.editFiles.has(file)) throw Error('Choose an allowed edit file: '+JSON.stringify([...input.editFiles]));
          if(!receipt.targetedFiles?.includes(file)) throw Error('Read the supplied local source file first');
          if(!Number.isSafeInteger(line) || line<1) throw Error('Set line to the one-based source line number');
          if(typeof before!=='string' || typeof after!=='string') throw Error('Include both before and after as strings');
          if(before===after) throw Error('The replacement equals the original. Provide the changed source line');
          if(before.length>4096 || after.length>4096 || /[\r\n\0]/.test(after)) throw Error('Supply a single replacement line up to 4096 characters without newline or null characters');
          const lines=items.get(file).split(/\r\n|\n|\r/);
          if(lines.at(-1)==='') lines.pop();
          const original=lines[line-1];
          if(original===undefined) throw Error('Line number exceeds the source length');
          if(original!==before) {
            const hint=original.length<=4096?' Expected before: '+JSON.stringify(original):' Source line exceeds the edit length limit';
            throw Error('Original line differs from the source snapshot.'+hint);
          }
          receipt.tools.push(call.function.name);
          receipt.proposedEdit={file,line,before,after};
          const neighbors=[line-1,line+1].filter(n=>lines[n-1]===before);
          const note=neighbors.length ? '. Identical adjacent text at '+neighbors.map(n=>file+':'+n).join(', ')+'. Verify the intended occurrence.' : '';
          return `Proposed replacement for ${file}:${line}`+note;
        }
        result=await tool(call.function.name,args,items,input.lineStarts);
        receipt.tools.push(call.function.name);
        if(items.has(args.file)) {
          receipt.targetedFiles??=[];
          if(!receipt.targetedFiles.includes(args.file)) receipt.targetedFiles.push(args.file);
        }
        if(/\n\[Continue (?:read_file|search_text) at line \d+(?:, column \d+)?\]$/.test(result)) allowFollowUpTools=true;
      }
      catch(e){
        receipt.failedToolCalls=(receipt.failedToolCalls??0)+1;
        result='Tool error: '+e.message;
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
  throw Error('Worker round budget reached');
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
function constrainVision(route,inputModalities) {
  if(!liveListsModalities(inputModalities) || inputModalities.includes('image') || !route.capabilities?.includes('vision')) return route;
  return {...route,capabilities:route.capabilities.filter(capability=>capability!=='vision')};
}
function openRouterRoute(candidate) {
  const known=curatedOpenRouter(candidate);
  // A model outside the curated list gets vision only when the catalog explicitly lists image input.
  const capabilities=known?constrainVision(known,candidate.inputModalities).capabilities
    :['text','tools',...(liveListsModalities(candidate.inputModalities) && candidate.inputModalities.includes('image')?['vision']:[])];
  return {...known,id:candidate.model,profile:known?.profile??candidate.model,model:candidate.model,
    platform:'openrouter',transport:'direct',tier:'free-model',source:candidate.source,capabilities};
}

// Concurrent delegations share one bounded metadata lookup. A catalog outage
// leaves the configured routes available and can be retried after a minute.
// Returns discovery-only routes, plus the live input modalities observed for each exact model ID.
let inventoryRequest, refreshAfter=0;
function automaticOpenRouterRoutes() {
  if (!inventoryRequest || Date.now()>=refreshAfter) {
    refreshAfter=Date.now()+300000;
    inventoryRequest=discoverOpenRouter(undefined,AbortSignal.timeout(5000)).then(report=>{
      if(report.lookupErrors.length) refreshAfter=Date.now()+60000;
      return {discovered:report.models.filter(model=>!curatedOpenRouter(model)).map(openRouterRoute),
        observed:new Map(report.models.map(model=>[model.model,model.inputModalities]))};
    }).catch(()=>{refreshAfter=Date.now()+60000;return {discovered:[],observed:new Map()};});
  }
  return inventoryRequest;
}

export async function delegate({task,files=[],images=[],publicDocs=[],terminalOutput='',requires=[],proposeEdit=false,editFile,prefer,onlyRoute,preferProbe,preferProbeSince,excludeModels=[],nativeFallback=true,confidential=process.env.SIDEKICK_CONFIDENTIAL==='1',name='sidekick'}, {signal,onAttempt,onRoute,onUsage,onRateLimits,beforeChatRequest,context,previousModel,turn=1,delegationId=randomUUID()}={}) {
  const localOnly=onlyRoute===localOnlyRoute;
  if (!onlyRoute || localOnly || isLocalRuntime(onlyRoute)) await refreshLocalRoutes(isLocalRuntime(onlyRoute)?[onlyRoute]:localRuntimeIds, Boolean(onlyRoute));
  const catalogModel=typeof onlyRoute==='string' && freeModelId.test(onlyRoute);
  const notConnected=id=>[localSetupErrors[id], 'Run free-sidekick connect local --runtime '+id+' to find a working model.'].filter(Boolean).join(' ');
  if(isLocalRuntime(onlyRoute) && !endpoints[onlyRoute]) return {delegationId,name,onlyRoute,status:'unavailable',reasonCode:'route_disabled',reason:notConnected(onlyRoute),attempts:[]};
  if(localOnly && !routes.some(route=>route.tier==='local')) return {delegationId,name,onlyRoute,status:'unavailable',reasonCode:'route_disabled',
    reason:'No local runtime is connected. '+(localRuntimeIds.filter(id=>process.env[localRuntimes[id].modelEnv]).map(id=>localRuntimes[id].label+': '+notConnected(id)).join(' ') || 'Run free-sidekick connect local to find a working model.'),attempts:[]};
  if(onlyRoute!==undefined && !localOnly && !catalogModel && !routes.some(route=>route.id===onlyRoute)) throw Error('Unknown onlyRoute ID');
  if(onlyRoute && prefer && onlyRoute!==prefer) throw Error('prefer and onlyRoute select different routes');
  if(!Array.isArray(excludeModels) || excludeModels.some(model=>typeof model!=='string' || !model.trim()))
    throw Error('Supply excludeModels as an array of served model IDs');
  if (preferProbe !== undefined && !terminalProbeChecks.has(preferProbe)) throw Error('Unknown preferProbe check');
  if (preferProbeSince !== undefined && !preferProbe) throw Error('preferProbeSince requires preferProbe');
  const probeCutoff = probeReviewCutoff(preferProbeSince,'preferProbeSince');
  const excluded=new Set(excludeModels);
  if((catalogModel && excluded.has(onlyRoute)) || routes.some(r=>(r.id===prefer || r.id===onlyRoute) && excluded.has(r.model))) throw Error('Selected route uses an excluded model');
  if(typeof task!=='string'||!task.trim()||task.length>6000||!Array.isArray(files)||files.length>20||!Array.isArray(requires)||requires.some(c=>typeof c!=='string')||typeof nativeFallback!=='boolean'||typeof name!=='string'||!/^[a-zA-Z0-9_-]{1,48}$/.test(name)) throw Error('Invalid delegation arguments');
  if(!Array.isArray(images)||images.length>3||typeof terminalOutput!=='string'||terminalOutput.length>250000) throw Error('Invalid image list or terminal output');
  images=[...new Set([...images,...files.filter(f=>typeof f==='string' && /\.(png|jpe?g)$/i.test(f))])];
  if(images.length>3) throw Error('Maximum three images');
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
    const evidence=preferProbe && taskKind==='terminal' ? p.probeChecks?.[preferProbe] : p;
    const quality=evidence ? 4*(2*evidence.accepted-evidence.reviewed)/(evidence.reviewed+4) : 0;
    return (r.fits?.includes(taskKind)?2:0)+4*(p.completed+1)/(p.attempts+2)+quality-3*(activeRoutes.get(r.id)||0);
  }
  let routeList=routes;
  if(catalogModel) {
    const unavailable=reason=>({delegationId,name,onlyRoute,status:'unavailable',reason,attempts});
    if(!process.env.SIDEKICK_OPENROUTER_FREE_KEY) return unavailable('Set SIDEKICK_OPENROUTER_FREE_KEY to use a catalog model directly');
    let discovered;
    try {discovered=await discoverOpenRouter(onlyRoute,signal);}
    catch(error) {signal?.throwIfAborted();return unavailable(error.message);}
    signal?.throwIfAborted();
    const candidate=discovered.models[0];
    if(!candidate) return unavailable(discovered.lookupErrors[0]?.error??'No published free tool-capable endpoint found for this model');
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
      pinned=constrainVision(pinned,observed.get(pinned.model));
    }
    routeList=[pinned];
  } else if (!confidential && process.env.SIDEKICK_OPENROUTER_DISCOVERY==='1' && process.env.SIDEKICK_OPENROUTER_FREE_KEY) {
    // A static route for the same exact model cannot keep vision the live catalog no longer lists.
    // Static routes without observed metadata (not listed, or an outage) are unchanged.
    const {discovered,observed}=await automaticOpenRouterRoutes();
    routeList=[...routes.map(route=>route.platform==='openrouter' && observed.has(route.model)?constrainVision(route,observed.get(route.model)):route),...discovered];
    signal?.throwIfAborted();
  }
  const configured=await catalog(routeList,undefined,probeCutoff);
  const selected=onlyRoute?configured.find(r=>r.id===onlyRoute):null;
  if(selected && !selected.enabled) {
    const endpoint=endpoints[selected.platform];
    let reason;
    if(selected.unavailableReason) reason=selected.unavailableReason+' Route '+onlyRoute+' is unavailable.';
    else if(selected.transport==='cli' && selected.platform==='opencode')
      reason=agentCliState('opencode')==='disabled'
        ? 'The OpenCode worker is turned off by SIDEKICK_OPENCODE_CLI=0. Remove that setting to use route '+onlyRoute+'.'
        : 'OpenCode CLI not found. Install it, or set SIDEKICK_OPENCODE_BIN to its path, to use route '+onlyRoute+'.';
    else if(endpoint?.access==='legacy_free_key')
      reason=endpoint.freeTier+' Requires '+endpoint.optInEnv+'=1 and '+endpoint.key+'.';
    else if(selected.transport==='direct' && endpoint?.optInEnv)
      reason='Set '+endpoint.optInEnv+'=1 to opt in to keyless route '+onlyRoute+'.';
    else if(selected.transport==='direct')
      reason='Set the free-provider key for '+selected.platform+' to enable route '+onlyRoute+'.';
    else reason='Configure and verify the FreeLLMAPI profile '+selected.profile+' to enable route '+onlyRoute+'.';
    return {delegationId,name,onlyRoute,status:'unavailable',reasonCode:'route_disabled',reason,attempts};
  }
  const candidates=(selected?[selected]:configured).filter(r=>r.enabled && !excluded.has(r.model) && [...required].every(c=>r.effectiveCapabilities.includes(c)) &&
    (!confidential || noTraining(r)));
  const previousRoute=previousModel && candidates.find(r=>r.platform===previousModel.provider && r.model===previousModel.model);
  const preferredRoute=previousRoute?.id??prefer;
  function rank(a,b) {
    if(a.id===preferredRoute || b.id===preferredRoute) return Number(b.id===preferredRoute)-Number(a.id===preferredRoute);
    const difference=score(b)-score(a);
    if(difference) return difference;
    const left=a.performance[taskKind],right=b.performance[taskKind];
    return left.completed>=3 && right.completed>=3 ? left.meanSuccessMs-right.meanSuccessMs : 0;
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
    const current=await catalog(routeList,undefined,probeCutoff);
    // A cancel during that read (or the previous attempt's history write) ends the delegation here: it must not
    // add skip receipts to a cancelled job or finish as an ordinary unavailable result.
    signal?.throwIfAborted();
    const r=remaining.sort(compareRemaining).shift();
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
      const skipped={route:r.profile,model:r.model,error:'blocked_until_reset',reason:'paid_usage_reported',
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
    const receipt={delegationId,turn,name,taskKind,platform:r.platform,route:r.profile,model:r.model,requests:0,inputTokens:0,outputTokens:0,usageComplete:true,tools:[]};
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
    const deadline=AbortSignal.timeout(Math.max(5000,Math.min(45000,budgetEnd-start)));
    const routeSignal=signal?AbortSignal.any([signal,deadline]):deadline;
    onRoute?.({provider:r.platform,model:r.model,startedAt:new Date(start).toISOString()});
    activeRoutes.set(r.id,(activeRoutes.get(r.id)||0)+1);
    try {
      await recordQuietly(r,{kind:'route_start',delegationId,turn,name,platform:r.platform});
      answer=currentRoute.transport==='cli'
        ? await workCli(currentRoute,task,items,receipt,routeSignal,context,onUsage)
        : await work(currentRoute,task,items,receipt,routeSignal,context,onUsage,onRateLimits,beforeChatRequest);
    }
    catch(e){
      if(receipt.httpAttempts > receipt.requests) receipt.usageComplete=false;
      if(signal?.aborted) {
        onAttempt?.({...receipt,reason:'cancelled',elapsedMs:Date.now()-start,usageComplete:false});
        await recordQuietly(r,{kind:'route_cancelled',delegationId,turn,name,platform:r.platform,
          inputTokens:receipt.inputTokens,outputTokens:receipt.outputTokens});
        signal.throwIfAborted();
      }
      receipt.error=e.message;
      receipt.reason=e.reason || (e.name==='TimeoutError'?'timeout':'worker_error');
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
    const {targetedFiles,proposedEdit,...observation}=receipt;
    await recordQuietly(r,observation); attemptRouteIds.set(receipt,r.id); attempts.push(receipt); onAttempt?.(receipt);
    if(answer) {
      let evidence={};
      // Excerpts are a convenience; never lose a finished answer over them.
      try {
        if(taskKind==='terminal' || taskKind==='source') evidence=citedSourceLines(answer,items);
      } catch {}
      return {delegationId,name,status:'completed',served:{provider:r.platform,model:r.model},switched:attempts.length>1,
        answer,...(receipt.providerTextLength!==undefined?{providerTextLength:receipt.providerTextLength}:{}),...(proposedEdit?{proposedEdit}:{}),...evidence,attempts};
    }
  }
  const sizedOut=attempts.filter(a=>a.reason==='context_too_large').length;
  const {resetting,inertIds,retryable:canRetryAfterReset}=retryState(Date.now());
  const resets=resetting.map(a=>a.until || a.cooldown);
  // Name the route behind the earliest retry time and whether the provider sent it or it is a recheck estimate.
  const earliest=resetting.reduce((best,a)=>!best || (a.until || a.cooldown)<(best.until || best.cooldown) ? a : best,null);
  const planRequired=onlyRoute && attempts.some(a=>a.reason==='plan_required' || a.cooldownBasis==='plan-required');
  const retry=canRetryAfterReset && !planRequired ? {retryAt:new Date(Math.min(...resets)).toISOString(),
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
  } else if(attempts.some(a=>a.error==='time_budget')) {
    reasonCode='time_budget';
    reason='The free routes did not answer within the delegation time budget. Retry, narrow the task, or use spawn and wait.';
  } else if(sizedOut===attempts.length) {
    reasonCode='context_too_large';
    reason='Input exceeds every eligible route limit. Retry with a shorter task or smaller excerpts.';
  } else if(planRequired) {
    reasonCode='plan_required';
    reason='Mistral reports that this account has no API entitlement. Choose another free worker.';
  } else if(canRetryAfterReset) {
    reasonCode='retry_after_reset';
    reason=`${resets.length} eligible route(s) are cooling down; ${inertIds.size} cannot take this input (size or capability). retryAt is the earliest time an eligible route may accept work; retryAtBasis is retry-after only when the provider sent that exact time; other values mark a local estimate or adjustment. It does not promise restored quota.`;
  }
  if (!onlyRoute && (reasonCode === 'no_routes_configured' || reasonCode === 'routes_exhausted')) {
    const localErrors = Object.entries(localSetupErrors);
    if (localErrors.length) {
      const details = localErrors.map(([id, error]) => localRuntimes[id].label + ': ' + error);
      const reconnect = 'free-sidekick connect local' + (localErrors.length === 1 ? ' --runtime ' + localErrors[0][0] : '');
      reason = (reasonCode === 'no_routes_configured' ? 'No worker is connected.' : reason + '.') +
        ' ' + details.join(' ') + ' After checking the runtime, run ' + reconnect + '.';
    }
  }
  const failedAttempt=onlyRoute && reasonCode==='routes_exhausted' ? attempts.findLast(a=>a.reason) : null;
  if (failedAttempt?.reason === 'request_budget_reached') {
    reasonCode = 'request_budget_reached';
    reason = 'The probe reached its chat request budget before completing. Retry with a larger request budget.';
  } else if(failedAttempt) reason='Pinned route '+onlyRoute+' failed: '+(failedAttempt.error || failedAttempt.reason)+
    (failedAttempt.remediation ? ` (OpenCode reported a positive cost at ${failedAttempt.blockedSince}). Run ${failedAttempt.remediation} to use it again.` : '');
  if(attempts.length) await recordQuietly({},{kind:'turn_failed',delegationId,turn});
  return applyFallbackPolicy({delegationId,name,status:nativeFallback && !onlyRoute?'native_fallback':'unavailable',reasonCode,reason,...(failedAttempt?{attemptReason:failedAttempt.reason}:{}),...(onlyRoute?{onlyRoute}:{}),...retry,attempts});
}







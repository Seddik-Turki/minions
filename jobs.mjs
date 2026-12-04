import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {toolRejectionEvidence} from './bin/history.mjs';
import {delegate,workerNamePattern} from './worker.mjs';

export function servedAttemptUsage(winner) {
  const reported=value=>Number.isSafeInteger(value) && value>=0 ? value : null;
  const inputTokens=winner?.inputTokensReported===false ? null : reported(winner?.inputTokens);
  const outputTokens=winner?.outputTokensReported===false ? null : reported(winner?.outputTokens);
  if(inputTokens!==null || outputTokens!==null || winner?.inputTokensReported===false) {
    return {inputTokens,outputTokens,complete:winner.usageComplete===true &&
      inputTokens!==null && outputTokens!==null && !(winner.httpAttempts>winner.requests)};
  }
}

// A handle identifies a conversation within this MCP process. Each new turn
// gets its own state so a late wait/cancel cannot affect its successor.
export function createJobs(run=delegate) {
  const jobs=new Map();
  const usageByModel=new Map();
  const rateLimits=new Map();
  function onRateLimits(provider,model,quota) {
    const key=provider+'/'+model;
    const last=rateLimits.get(key);
    if(!last || quota.observedAt>=last.observedAt) rateLimits.set(key,{provider,model,...quota});
  }
  const emptyUsage={responses:0,inputTokens:0,outputTokens:0,inputReportedResponses:0,outputReportedResponses:0,incompleteResponses:0};
  function onUsage(provider,model,inputTokens,outputTokens) {
    const key=provider+'/'+model;
    const row=usageByModel.get(key) ?? {provider,model,...emptyUsage};
    row.responses++;
    if(inputTokens!=null) {
      row.inputTokens+=inputTokens;
      row.inputReportedResponses++;
    }
    if(outputTokens!=null) {
      row.outputTokens+=outputTokens;
      row.outputReportedResponses++;
    }
    if(inputTokens==null || outputTokens==null) row.incompleteResponses++;
    usageByModel.set(key,row);
  }
  function lookup(id) {
    const job=jobs.get(id);
    if(!job) throw Error('Unknown or expired sidekick ID');
    return job;
  }
  function view(job) {
    return job.result || {delegationId:job.id,turn:job.turn,status:'running',name:job.name,activeRoute:job.activeRoute,attempts:job.attempts};
  }
  // After a switch, compact results name the last few earlier attempts by route, model and a
  // machine reason code, plus bounded tool-mode diagnostics for a Groq rejection.
  const previousLimit=3;
  const safeCode=value=>typeof value==='string' && /^[a-z_]{1,40}$/.test(value) ? value : null;
  const safeLabel=value=>typeof value==='string' ? value.slice(0,120) : null;
  // Skipped routes record their code in error; any other error value is raw text and stays hidden.
  const skipCodes=new Set(['cooldown','time_budget']);
  function previousAttempt(attempt) {
    // A skip of a route blocked earlier carries the charge's reason code; label it as the skip it is,
    // so it never reads as a new charge. Every other attempt keeps its reason first.
    const reason=attempt?.error==='blocked_until_reset' ? 'blocked_until_reset'
      : safeCode(attempt?.reason) ?? (skipCodes.has(attempt?.error) ? attempt.error : 'unknown');
    return {route:safeLabel(attempt?.route),model:safeLabel(attempt?.model),reason,...(reason==='request_rejected' && toolRejectionEvidence(attempt))};
  }
  // Every positive cost OpenCode reported during this turn stays visible however many attempts follow it.
  // Only attempts that actually ran and reported one carry a numeric charge; skips of older blocks do not.
  // No separate cap: a charged route is blocked at once, so a turn has at most one entry per routed attempt.
  const chargeNote="OpenCode's own report after a step, not a billing record. Each route stays blocked; review it with the user before free-sidekick reset <route>.";
  function reportedCharges(attempts) {
    const charges=(Array.isArray(attempts)?attempts:[]).filter(a=>Number.isFinite(a?.openCodeReportedCharge) && a.openCodeReportedCharge>0)
      .map(a=>({route:safeLabel(a.routeId ?? a.route),model:safeLabel(a.model),reportedCost:a.openCodeReportedCharge}));
    const summary=charges.length ? {openCodeReportedCharges:charges,openCodeChargeNote:chargeNote} : {};
    const routerCharges=(Array.isArray(attempts)?attempts:[]).filter(a=>Number.isFinite(a?.openRouterReportedCostCredits) && a.openRouterReportedCostCredits>0);
    if(routerCharges.length) summary.openRouterReportedCharges=routerCharges.map(a=>({
      route:safeLabel(a.routeId ?? a.route),model:safeLabel(a.model),reportedCredits:a.openRouterReportedCostCredits
    }));
    return summary;
  }
  function summarize(summary,attempts,earlier) {
    return {...summary,attemptCount:attempts?.length??0,
      ...(earlier.length?{previousAttempts:earlier.map(previousAttempt)}:{}),...reportedCharges(attempts)};
  }
  function formatResult(result,compact) {
    if(!compact) return result;
    const {attempts,...summary}=result;
    // Running snapshots: every recorded attempt has finished; the in-flight one is activeRoute.
    if(result.status==='running') return summarize(summary,attempts,Array.isArray(attempts) ? attempts.slice(-previousLimit) : []);
    if(result.status!=='completed') return result;
    const usage=servedAttemptUsage(attempts?.at(-1));
    if (usage) summary.servedAttemptUsage=usage;
    return summarize(summary,attempts,result.switched && Array.isArray(attempts) ? attempts.slice(-previousLimit-1,-1) : []);
  }
  function checkTimeout(timeoutMs) {
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<0||timeoutMs>60000) throw Error('timeoutMs must be 0–60000');
  }
  async function waitForAny(selected,timeoutMs,compact) {
    checkTimeout(timeoutMs);
    if(timeoutMs && selected.every(job=>!job.result)) {
      let timer;
      try {
        await Promise.race([...selected.map(job=>job.done),new Promise(resolve=>{timer=setTimeout(resolve,timeoutMs);})]);
      } finally { clearTimeout(timer); }
    }
    return selected.map(job=>formatResult(view(job),compact));
  }
  function start(args,previous,question,proposeEdit=args.proposeEdit??false,reuseModel=false) {
    if([...jobs.values()].filter(j=>!j.result).length>=8) throw Error('Eight workers are active. Wait for a worker before spawning another.');
    if(!previous && jobs.size>=128) {
      const victim=[...jobs.values()].find(j=>j.result);
      clearTimeout(victim.expiry);
      jobs.delete(victim.id);
    }
    if(previous) clearTimeout(previous.expiry);
    const job={id:previous?.id ?? randomUUID(),turn:(previous?.turn ?? 0)+1,name:args.name || 'sidekick',
      args,question,proposeEdit,reuseModel,activeRoute:null,routeListeners:new Set(),attempts:[],controller:new AbortController()};
    if(previous) job.priorResults=[...(previous.priorResults??[]).slice(-7),previous.result];
    // Keep the first turn's result available for a replay even after a follow-up.
    if(previous && args.requestKey) job.first=previous.first || previous;
    const context=previous ? {originalTask:args.task,previousQuestion:previous.question,previousAnswer:previous.result.answer.slice(0,6000)} : undefined;
    if(previous?.result.proposedEdit) context.previousProposedEdit=previous.result.proposedEdit;
    jobs.set(job.id,job);
    const assignment={...args,task:question};
    if(previous && (proposeEdit || args.proposeEdit)) assignment.proposeEdit=proposeEdit;
    if(previous && !proposeEdit) delete assignment.editFile;
    job.done=Promise.resolve().then(()=>run(assignment,{
      delegationId:job.id,turn:job.turn,context,previousModel:reuseModel?previous?.result.served:undefined,signal:job.controller.signal,onUsage,onRateLimits,
      onAttempt:attempt=>{
        job.attempts.push(attempt);
      },onRoute:route=>{
        job.activeRoute=route;
        if(route) for(const listener of job.routeListeners) listener(route);
      }
    })).then(result=>({...result,turn:job.turn}),error=>({
      delegationId:job.id,turn:job.turn,name:job.name,status:job.controller.signal.aborted?'cancelled':'failed',reason:error.message,attempts:job.attempts
    })).then(result=>{
      job.result=result;
      job.expiry=setTimeout(()=>jobs.delete(job.id),900000);
      job.expiry.unref();
      return result;
    });
    return job;
  }
  function initial(args) {
    if(args.name!==undefined && (typeof args.name!=='string' || !workerNamePattern.test(args.name)))
      throw Error('Worker name must contain 1–48 letters, digits, underscores or hyphens');
    if (args.requestKey !== undefined) {
      if (typeof args.requestKey !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(args.requestKey)) {
        throw Error('requestKey must contain 1–96 letters, digits, underscores or hyphens');
      }
      for (const job of jobs.values()) {
        if (job.args.requestKey !== args.requestKey) continue;
        if (!isDeepStrictEqual(job.args,args)) throw Error('requestKey already belongs to a different assignment');
        return job.first || job;
      }
    }
    return start(args,null,args.task);
  }
  return {
    session_usage() {
      const models=Array.from(usageByModel.values(),row=>({...row}));
      const total={...emptyUsage};
      for(const row of models) for(const field of Object.keys(total)) total[field]+=row[field];
      const activeWorkers=[...jobs.values()].filter(job=>!job.result).map(job=>({
        delegationId:job.id,turn:job.turn,name:job.name,activeRoute:job.activeRoute
      }));
      return {scope:'current_mcp_process',total,models,activeWorkers,rateLimits:Array.from(rateLimits.values())};
    },
    spawn({compact,timeoutMs,...args}) {
      if(timeoutMs!==undefined) checkTimeout(timeoutMs);
      return formatResult(view(initial(args)),compact);
    },
    // timeoutMs (optional, 0–60000) only bounds how long this call waits. It is removed before the assignment is
    // matched or started, so it never changes requestKey identity. On expiry the running receipt is returned and the
    // same worker continues; collect it with wait_many. Without timeoutMs the call blocks until the worker settles.
    async delegate({compact,timeoutMs,...args},onRoute) {
      if(timeoutMs!==undefined) checkTimeout(timeoutMs);
      const job=initial(args);
      try {
        if(onRoute && !job.result) {
          job.routeListeners.add(onRoute);
          if(job.activeRoute) onRoute(job.activeRoute);
        }
        const result=timeoutMs===undefined ? await job.done : (await waitForAny([job],timeoutMs,false))[0];
        if(result.status==='failed') throw Error(result.reason);
        return formatResult(result,compact);
      } finally {
        job.routeListeners.delete(onRoute);
      }
    },
    // Like its siblings, a follow-up returns the compact view when asked (the lean surface's default),
    // for a new turn and for a replay of the same request; omitting compact keeps the full view.
    follow_up({delegationId,afterTurn,task,proposeEdit=false,reuseModel=false,compact,...requested}) {
      const previous=lookup(delegationId);
      for(const field of ['onlyRoute','confidential','nativeFallback','excludeModels','maxRouteAttempts']) {
        if(Object.hasOwn(requested,field) && !isDeepStrictEqual(requested[field],previous.args[field]))
          throw Error('A follow-up inherits '+field+' from the original assignment. Start a new delegation to change it.');
      }
      if(typeof task!=='string' || !task.trim() || task.length>6000) throw Error('Expected a follow-up question of 1–6000 characters');
      if(!Number.isSafeInteger(afterTurn) || afterTurn<1) throw Error('Supply the turn number from the completed result');
      if(typeof proposeEdit!=='boolean') throw Error('Expected a boolean proposeEdit');
      if(typeof reuseModel!=='boolean') throw Error('Expected a boolean reuseModel');
      // Replaying the same request after a lost response must not spend another call.
      if(previous.turn===afterTurn+1 && previous.question===task && previous.proposeEdit===proposeEdit && previous.reuseModel===reuseModel) return formatResult(view(previous),compact);
      if(previous.turn!==afterTurn || previous.result?.status!=='completed') throw Error('Follow up on the latest completed turn');
      return formatResult(view(start(previous.args,previous,task,proposeEdit,reuseModel)),compact);
    },
    async wait({delegationId,turn,timeoutMs=50000,compact}) {
      const current=lookup(delegationId);
      let selected=current;
      if(turn!==undefined && turn!==current.turn) {
        if(!Number.isSafeInteger(turn) || turn<1) throw Error('Supply a positive turn number');
        const previous=current.priorResults?.find(result=>result.turn===turn) ??
          (turn===1?current.first?.result:undefined);
        if(!previous) throw Error('Requested worker turn is unavailable');
        selected={result:previous};
      }
      const [result]=await waitForAny([selected],timeoutMs,compact);
      return result;
    },
    // Block up to 50 s by default: LongBench runs showed hosts polling twice per delegation at 10 s.
    async wait_many({delegationIds,timeoutMs=50000,compact}) {
      if(!Array.isArray(delegationIds) || delegationIds.length<1 || delegationIds.length>8 || new Set(delegationIds).size!==delegationIds.length) {
        throw Error('Supply one to eight distinct sidekick IDs');
      }
      return waitForAny(delegationIds.map(lookup),timeoutMs,compact);
    },
    // Resolves once every cancelled job has settled: its CLI child stopped, staged inputs removed, cancel recorded.
    cancelAll() {
      const running=[...jobs.values()].filter(job=>!job.result);
      for(const job of running) job.controller.abort(Error('Host disconnected'));
      return Promise.allSettled(running.map(job=>job.done));
    },
    async cancel({delegationId,turn}) {
      const job=lookup(delegationId);
      if(turn!==undefined && turn!==job.turn) throw Error('Worker turn changed');
      job.controller.abort(Error('Cancelled by parent'));
      return job.done;
    }
  };
}

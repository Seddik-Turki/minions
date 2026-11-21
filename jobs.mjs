import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {delegate} from './worker.mjs';

// A handle identifies a conversation within this MCP process. Each new turn
// gets its own state so a late wait/cancel cannot affect its successor.
export function createJobs(run=delegate) {
  const jobs=new Map();
  const usageByModel=new Map();
  const rateLimits=new Map();
  function onUsage(provider,model,inputTokens,outputTokens) {
    const key=provider+'/'+model;
    const row=usageByModel.get(key) ?? {provider,model,responses:0,inputTokens:0,outputTokens:0,incompleteResponses:0};
    row.responses++;
    row.inputTokens+=inputTokens ?? 0;
    row.outputTokens+=outputTokens ?? 0;
    if(inputTokens===null || outputTokens===null) row.incompleteResponses++;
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
  function formatResult(result,compact) {
    if(!compact || result.status!=='completed') return result;
    const {attempts,...summary}=result;
    return {...summary,attemptCount:attempts?.length??0};
  }
  async function waitForAny(selected,timeoutMs,compact) {
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<0||timeoutMs>60000) throw Error('timeoutMs must be 0–60000');
    if(timeoutMs && selected.every(job=>!job.result)) {
      let timer;
      try {
        await Promise.race([...selected.map(job=>job.done),new Promise(resolve=>{timer=setTimeout(resolve,timeoutMs);})]);
      } finally { clearTimeout(timer); }
    }
    return selected.map(job=>formatResult(view(job),compact));
  }
  function start(args,previous,question,proposeEdit=args.proposeEdit??false) {
    if([...jobs.values()].filter(j=>!j.result).length>=8) throw Error('Eight workers are active. Wait for a worker before spawning another.');
    if(!previous && jobs.size>=128) {
      const victim=[...jobs.values()].find(j=>j.result);
      clearTimeout(victim.expiry);
      jobs.delete(victim.id);
    }
    if(previous) clearTimeout(previous.expiry);
    const job={id:previous?.id ?? randomUUID(),turn:(previous?.turn ?? 0)+1,name:args.name || 'sidekick',
      args,question,proposeEdit,activeRoute:null,attempts:[],controller:new AbortController()};
    // Keep the first turn's result available for a replay even after a follow-up.
    if(previous && args.requestKey) job.first=previous.first || previous;
    const context=previous ? {originalTask:args.task,previousQuestion:previous.question,previousAnswer:previous.result.answer.slice(0,6000)} : undefined;
    if(previous?.result.proposedEdit) context.previousProposedEdit=previous.result.proposedEdit;
    jobs.set(job.id,job);
    const assignment={...args,task:question};
    if(previous && (proposeEdit || args.proposeEdit)) assignment.proposeEdit=proposeEdit;
    if(previous && !proposeEdit) delete assignment.editFile;
    job.done=Promise.resolve().then(()=>run(assignment,{
      delegationId:job.id,turn:job.turn,context,signal:job.controller.signal,onUsage,
      onAttempt:attempt=>{
        job.attempts.push(attempt);
        if(attempt.rateLimits) {
          const key=attempt.platform+'/'+attempt.model;
          const last=rateLimits.get(key);
          if(!last || attempt.rateLimits.observedAt>=last.observedAt) {
            rateLimits.set(key,{provider:attempt.platform,model:attempt.model,...attempt.rateLimits});
          }
        }
      },onRoute:route=>{job.activeRoute=route;}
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
      const total={responses:0,inputTokens:0,outputTokens:0,incompleteResponses:0};
      for(const row of models) for(const field of Object.keys(total)) total[field]+=row[field];
      return {scope:'current_mcp_process',total,models,rateLimits:Array.from(rateLimits.values())};
    },
    spawn({compact,...args}) {return formatResult(view(initial(args)),compact);},
    async delegate({compact,...args}) {
      const result=await initial(args).done;
      if(result.status==='failed') throw Error(result.reason);
      return formatResult(result,compact);
    },
    follow_up({delegationId,afterTurn,task,proposeEdit=false}) {
      const previous=lookup(delegationId);
      if(typeof task!=='string' || !task.trim() || task.length>6000) throw Error('Expected a follow-up question of 1–6000 characters');
      if(!Number.isSafeInteger(afterTurn) || afterTurn<1) throw Error('Supply the turn number from the completed result');
      if(typeof proposeEdit!=='boolean') throw Error('Expected a boolean proposeEdit');
      // Replaying the same request after a lost response must not spend another call.
      if(previous.turn===afterTurn+1 && previous.question===task && previous.proposeEdit===proposeEdit) return view(previous);
      if(previous.turn!==afterTurn || previous.result?.status!=='completed') throw Error('Follow up on the latest completed turn');
      return view(start(previous.args,previous,task,proposeEdit));
    },
    async wait({delegationId,timeoutMs=10000,compact}) {
      const [result]=await waitForAny([lookup(delegationId)],timeoutMs,compact);
      return result;
    },
    async wait_many({delegationIds,timeoutMs=10000,compact}) {
      if(!Array.isArray(delegationIds) || delegationIds.length<1 || delegationIds.length>8 || new Set(delegationIds).size!==delegationIds.length) {
        throw Error('Supply one to eight distinct sidekick IDs');
      }
      return waitForAny(delegationIds.map(lookup),timeoutMs,compact);
    },
    async cancel({delegationId,turn}) {
      const job=lookup(delegationId);
      if(turn!==undefined && turn!==job.turn) throw Error('Worker turn changed');
      job.controller.abort(Error('Cancelled by parent'));
      return job.done;
    }
  };
}

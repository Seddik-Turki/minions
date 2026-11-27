import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import {mkdtemp,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {accountEnvironment} from './account-env.mjs';

const fileCredentials = ['-c','cli_auth_credentials_store="file"'];

function workerEnvironment() {
  const env = accountEnvironment();
  const base = process.platform === 'win32' && env.LOCALAPPDATA ? env.LOCALAPPDATA : join(os.homedir(),'.local','share');
  const home = join(base,'FreeSidekick','codex-worker');
  mkdirSync(home,{recursive:true,mode:0o700});
  const active = process.env.CODEX_HOME || join(os.homedir(),'.codex');
  const canonical = p => {
    let dir;
    try {dir = realpathSync(p);} catch {dir = resolve(p);}
    return process.platform==='win32' ? dir.toLowerCase() : dir;
  };
  if(canonical(home)===canonical(active)) throw Error('The worker profile is also the active Codex home. Launch setup from a different profile.');
  return {...env,CODEX_HOME:home};
}

export function loginCodexWorker() {
  const env = workerEnvironment();
  const result = spawnSync('codex',[...fileCredentials,'login','--device-auth'],{env,cwd:env.CODEX_HOME,stdio:'inherit',windowsHide:false});
  if(result.error) throw result.error;
  return result.status ?? 1;
}

export function describeCodexAccount(account) {
  if(account===null) return {provider:'codex',state:'login_required',freePlanVerified:false};
  const free = account?.type==='chatgpt' && account.planType==='free';
  return {provider:'codex',state:free?'free_account_ready':'free_plan_unverified',freePlanVerified:free};
}

export function describeIncludedUsage(status, report) {
  const allowed = typeof report?.ordinaryUsageAllowed === 'boolean' ? report.ordinaryUsageAllowed : null;
  const state = allowed === true ? 'free_account_ready' : allowed === false ? 'included_usage_unavailable' : 'quota_unknown';
  const windows = {};
  for (const key of ['primary','secondary']) {
    const window = report?.rateLimits?.[key];
    if (window && Number.isInteger(window.usedPercent)) {
      windows[key] = {usedPercent:window.usedPercent,windowDurationMins:window.windowDurationMins??null,resetsAt:window.resetsAt??null};
    }
  }
  return {...status,state,ordinaryUsageAllowed:allowed,windows};
}

async function codexSession(probe) {
  const env=workerEnvironment();
  const cwd=probe?await mkdtemp(join(os.tmpdir(),'sidekick-codex-probe-')):env.CODEX_HOME;
  const child=spawn('codex',[...fileCredentials,'app-server'],{env,cwd,windowsHide:true,stdio:['pipe','pipe','ignore']});
  const lines=readline.createInterface({input:child.stdout});
  const marker=randomUUID();
  const inputs=new Map([['mission.txt',marker]]);
  let timer;
  try {
    return await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('Codex worker timed out')),probe?90000:15000);
      child.once('close',()=>reject(Error('Codex worker exited before completion')));
      child.once('error',reject);
      child.stdin.on('error',reject);
      const send=msg=>child.stdin.write(JSON.stringify(msg)+'\n');
      let status,threadId,answer,read=false;
      lines.on('line',line=>{
        let msg;
        try {msg=JSON.parse(line);} catch {return;}
        if(msg.error) {reject(Error('Codex rejected the worker request'));return;}
        if(msg.method==='item/tool/call' && msg.id!=null) {
          const p=msg.params;
          const name=p?.arguments?.name;
          const success=probe && !!threadId && p?.threadId===threadId && p.tool==='read_input' && inputs.has(name);
          if(success) read=true;
          send({id:msg.id,result:{success,contentItems:[{type:'inputText',text:success?inputs.get(name):'Input unavailable.'}]}});
          return;
        }
        if(msg.method && msg.id!=null) {send({id:msg.id,error:{code:-32601,message:'Unsupported worker request'}});return;}
        if(msg.id===1) {
          send({method:'initialized'});
          send({id:2,method:'account/read',params:{refreshToken:false}});
        } else if(msg.id===2) {
          status=describeCodexAccount(msg.result?.account);
          if(!status.freePlanVerified) {resolve(status);return;}
          send({id:3,method:'account/rateLimits/read',params:{}});
        } else if(msg.id===3) {
          status=describeIncludedUsage(status,msg.result);
          if(!probe || status.state!=='free_account_ready') {resolve(status);return;}
          send({id:4,method:'thread/start',params:{cwd,ephemeral:true,modelProvider:'openai',allowProviderModelFallback:false,
            sandbox:'read-only',approvalPolicy:'never',environments:[],selectedCapabilityRoots:[],runtimeWorkspaceRoots:[],
            dynamicTools:[{type:'function',name:'read_input',description:'Read a supplied input by exact name.',
              inputSchema:{type:'object',properties:{name:{type:'string'}},required:['name'],additionalProperties:false}}]}});
        } else if(msg.id===4) {
          threadId=msg.result?.thread?.id;
          if(!threadId) {reject(Error('Codex did not create a worker thread'));return;}
          send({id:5,method:'turn/start',params:{threadId,input:[{type:'text',text:'Use read_input to read mission.txt and return only its UUID.'}]}});
        } else if(threadId && msg.params?.threadId===threadId) {
          if(msg.method==='item/completed' && msg.params.item?.type==='agentMessage') answer=msg.params.item.text;
          if(msg.method==='turn/completed') {
            const verified=msg.params.turn?.status==='completed' && read && answer?.trim()===marker;
            resolve({...status,state:verified?'probe_passed':'probe_failed',verified:!!verified});
          }
        }
      });
      send({id:1,method:'initialize',params:{clientInfo:{name:'free-sidekick',version:'0.3.0'},capabilities:{experimentalApi:true}}});
    });
  } finally {
    clearTimeout(timer);
    lines.close();
    child.stdin.end();
    child.kill();
    if(probe) await rm(cwd,{recursive:true,force:true,maxRetries:3,retryDelay:100});
  }
}
export function codexWorkerStatus() {return codexSession(false);}
export async function probeCodexWorker() {return {verified:false,...await codexSession(true)};}

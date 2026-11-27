import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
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

export async function codexWorkerStatus() {
  const env = workerEnvironment();
  const child = spawn('codex',[...fileCredentials,'app-server'],{env,cwd:env.CODEX_HOME,windowsHide:true,stdio:['pipe','pipe','ignore']});
  const lines = readline.createInterface({input:child.stdout});
  try {
    return await new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>reject(Error('Codex account check timed out')),15000);
      child.once('close',code=>{clearTimeout(timer);reject(Error('Codex account check exited: '+code));});
      child.once('error',reject);
      child.stdin.on('error',reject);
      let status;
      const send = msg=>child.stdin.write(JSON.stringify(msg)+'\n');
      lines.on('line',line=>{
        let msg;
        try {msg=JSON.parse(line);} catch {return;}
        if(msg.error && [1,2].includes(msg.id)) {reject(Error('Codex rejected the account check'));return;}
        if(msg.id===1){
          send({method:'initialized'});
          send({id:2,method:'account/read',params:{refreshToken:false}});
        }
        if(msg.id===2 && Object.hasOwn(msg.result??{},'account')) {
          status=describeCodexAccount(msg.result.account);
          if(!status.freePlanVerified) {resolve(status);return;}
          send({id:3,method:'account/rateLimits/read',params:{}});
        }
        if(msg.id===3 && status) resolve(describeIncludedUsage(status,msg.result));
      });
      send({id:1,method:'initialize',params:{clientInfo:{name:'free-sidekick',version:'0.3.0'}}});
    });
  } finally {
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

export async function probeCodexWorker() {
  const status=await codexWorkerStatus();
  if(status.state!=='free_account_ready') return {...status,verified:false};
  const env=workerEnvironment();
  const dir=await mkdtemp(join(os.tmpdir(),'sidekick-codex-probe-'));
  try {
    const marker=randomUUID();
    await writeFile(join(dir,'mission.txt'),marker+'\n',{mode:0o600});
    const answer=join(dir,'answer.txt');
    const run=spawnSync('codex',[...fileCredentials,'-a','never','exec','--ignore-user-config',
      '-c','model_provider="openai"','--ephemeral','--skip-git-repo-check','--sandbox','read-only',
      '--output-last-message',answer,'Read mission.txt in the current directory and return only the UUID in that file.'],
      {env,cwd:dir,windowsHide:true,timeout:90000,stdio:'ignore'});
    if(run.error || run.status!==0) return {...status,state:run.error?.code==='ETIMEDOUT'?'timed_out':'probe_failed',verified:false};
    const verified=(await readFile(answer,'utf8').catch(()=>'')).trim()===marker;
    return {...status,state:verified?'probe_passed':'probe_failed',verified};
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}

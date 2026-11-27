import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {accountEnvironment} from './account-env.mjs';

export function grokAccountStatus() {
  const installed=path.join(os.homedir(),'.grok','bin',process.platform==='win32'?'grok.exe':'grok');
  const run=spawnSync(existsSync(installed)?installed:'grok',['usage','--json'],{
    env:accountEnvironment(),cwd:os.tmpdir(),windowsHide:true,encoding:'utf8',timeout:10000,maxBuffer:128*1024
  });
  const output=(run.stderr??'')+(run.stdout??'');
  let state='quota_unknown';
  if(run.error?.code==='ENOENT') state='not_installed';
  else if(run.error?.code==='ETIMEDOUT') state='timed_out';
  else if(/not signed in/i.test(output)) state='login_required';
  else if(/run \/usage inside grok/i.test(output)) state='interactive_usage_required';
  else if(/limits are managed by your team/i.test(output)) state='team_managed';
  return {provider:'grok',state,freePlanVerified:false};
}

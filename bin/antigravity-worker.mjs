import {accountEnvironment} from './account-env.mjs';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {promisify} from 'node:util';
const exec = promisify(execFile);

export function antigravityBinary() {
  const bin = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA,'agy','bin','agy.exe') : path.join(os.homedir(),'.local','bin','agy');
  return existsSync(bin) ? bin : null;
}

export function parseAccountRun(stdout,stderr,exitOk,needsRead) {
  const events=[];
  for(const line of stdout.split(/\r?\n/)) {
    try { events.push(JSON.parse(line)); } catch {}
  }
  const result=events.findLast(e=>e?.event==='result')?.result;
  const diagnostic=String(result?.error??'')+' '+stderr;
  if(!exitOk || result?.status!=='SUCCESS') {
    if(/resource.exhausted|quota exceeded|rate.limit|too many requests/i.test(diagnostic))
      throw Object.assign(Error('Antigravity plan quota unavailable'),{reason:'rate_limited',cooldown:Date.now()+60000,cooldownBasis:'provider-recheck'});
    throw Error(/please sign in|authentication required/i.test(diagnostic)?'Antigravity sign-in required':'Antigravity CLI did not complete');
  }
  const steps=events.map(e=>e?.step_update).filter(s=>s?.state==='DONE' && s.step_type==='tool' && !s.tool_info?.error);
  const tools=[...new Set(steps.map(s=>s.tool_name))];
  if(tools.some(t=>!['read_file','view_file'].includes(t))) throw Error('Antigravity used an unexpected tool');
  if(needsRead && !tools.length) throw Error('Antigravity returned no verified file read');
  if(typeof result.response!=='string' || !result.response.trim()) throw Error('Antigravity returned an empty answer');
  return {answer:result.response,tools,inputTokens:result.usage?.input_tokens??null,outputTokens:result.usage?.output_tokens??null};
}

export async function runAccountWorker({model,task,items,signal}) {
  const bin=antigravityBinary();
  if(!bin) throw Error('Antigravity CLI not installed at its default location');
  const dir=await mkdtemp(path.join(os.tmpdir(),'sidekick-agy-'));
  try {
    const inputs=[];
    for(const [name,content] of items) {
      const file='source-'+(inputs.length+1)+'.txt';
      await writeFile(path.join(dir,file),content);
      inputs.push({file,citeAs:name});
    }
    const settings={useG1Credits:false,permissions:{deny:['command(*)','write_file(*)','mcp(*)','read_url(*)'],
      allow:inputs.map(i=>'read_file(./'+i.file+')')}};
    const args=['--sandbox','--disable-slash-commands','--settings',JSON.stringify(settings),'--model',model,
      '--output-format','stream-json','--print-timeout','40s','--print',
      task+'\nInputs: '+JSON.stringify(inputs)+'\nUse read_file for the supplied inputs. In prose, cite the original citeAs name and line. For a requested JSON answer, return only valid JSON matching the requested structure. The whole reply must parse with JSON.parse. Omit Markdown fences, inline comments and trailing citations. Put evidence only in fields the caller requested.'];
    let stdout,stderr,exitOk=true;
    try {
      ({stdout,stderr}=await exec(bin,args,{cwd:dir,env:accountEnvironment(),signal,windowsHide:true,timeout:45000,maxBuffer:4*1024*1024}));
    } catch(error) {
      signal?.throwIfAborted();
      stdout=String(error.stdout??''); stderr=String(error.stderr??''); exitOk=false;
    }
    return parseAccountRun(stdout,stderr,exitOk,inputs.length>0);
  } finally { await rm(dir,{recursive:true,force:true}); }
}

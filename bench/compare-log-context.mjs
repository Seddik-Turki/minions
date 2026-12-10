// Run from a checkout with Node 22+. Default mode computes the two local baselines.
// --live sends only this generated fixture through the named Minions worker.
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const task='For request job-74b9, which attempt failed and why, and did the next attempt complete? Cite trace.log:line for both observations.';
const tag='request=job-74b9 ';
const rows=Array.from({length:4000},(_,i)=>`INFO request=noise-${i} attempt=1 result=completed`);
rows[1028]='WARN '+tag+'attempt=1 result=failed reason=temporary_file_lock';
rows[3210]='INFO '+tag+'attempt=2 result=completed';
const raw=rows.join('\n')+'\n';
const search=rows.flatMap((row,i)=>row.includes(tag)?[`trace.log:${i+1}:${row}`]:[]).join('\n')+'\n';
const baseline={rawBytes:Buffer.byteLength(raw),lineSearchBytes:Buffer.byteLength(search),search};
if(!process.argv.includes('--live')) console.log(JSON.stringify(baseline,null,2));
else {
  const dir=await mkdtemp(path.join(os.tmpdir(),'minions-trace-review-'));
  const cli=fileURLToPath(new URL('../bin/free-sidekick.mjs',import.meta.url));
  try {
    await writeFile(path.join(dir,'trace.log'),raw);
    const server=spawn(process.execPath,[cli,'serve','--workspace',dir],{
      env:{...process.env,SIDEKICK_MEMORY:path.join(dir,'history.ndjson')},stdio:['pipe','pipe','inherit'],windowsHide:true
    });
    const timeout=setTimeout(()=>server.kill(),90000);
    try {
      const lines=createInterface({input:server.stdout});
      server.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'delegate',arguments:{
        task,files:['trace.log'],onlyRoute:'gemini-lite',nativeFallback:false,compact:true
      }}})+'\n');
      let received=false;
      for await(const line of lines){
        const message=JSON.parse(line);
        if(message.id!==1) continue;
        if(message.error || message.result?.isError) throw Error('MCP delegation failed');
        const content=message.result.content[0].text;
        const receipt=JSON.parse(content);
        const verifiedLines=[1029,3211].every(n=>receipt.sourceLines?.some(e=>e.file==='trace.log' && e.line===n && e.text===rows[n-1]));
        const events=(await readFile(path.join(dir,'history.ndjson'),'utf8')).trim().split(/\r?\n/).map(line=>JSON.parse(line));
        const workerUsage=events.filter(e=>!e.kind && e.delegationId===receipt.delegationId)
          .map(({route,model,requests,inputTokens,outputTokens,elapsedMs})=>({route,model,requests,inputTokens,outputTokens,elapsedMs}));
        console.log(JSON.stringify({...baseline,task,workerUsage,receiptBytes:Buffer.byteLength(content),verifiedLines,receipt},null,2));
        received=true;
        break;
      }
      if(!received) throw Error('Server exited without a delegation result');
    } finally {clearTimeout(timeout);server.stdin.end();server.kill();}
  } finally {await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
}


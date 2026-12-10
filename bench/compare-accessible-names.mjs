// Usage: node bench/compare-accessible-names.mjs /absolute/path/to/chromium [screenshot.png]
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
const binary=process.argv[2];
if(!binary) throw Error('Supply a Chromium browser executable');
const dir=await mkdtemp(path.join(tmpdir(),'minions-ax-'));
const browser=spawn(binary,['--headless','--disable-gpu','--no-first-run','--disable-background-networking','--remote-debugging-pipe','--user-data-dir='+dir],{stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true});
const closed=once(browser,'close');
const waiting=new Map();
let id=0,buffer='';
browser.stdio[4].setEncoding('utf8');
browser.stdio[4].on('data',chunk=>{
  buffer+=chunk;
  let end;
  while((end=buffer.indexOf('\0'))!==-1){
    const msg=JSON.parse(buffer.slice(0,end));
    buffer=buffer.slice(end+1);
    const waiter=waiting.get(msg.id);
    if(waiter){waiting.delete(msg.id);msg.error?waiter.reject(Error(msg.error.message)):waiter.resolve(msg.result);}
  }
});
function command(method,params={},sessionId){
  const key=++id;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{waiting.delete(key);reject(Error('Timed out: '+method));},10000);
    waiting.set(key,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});
    browser.stdio[3].write(JSON.stringify({id:key,method,params,sessionId})+'\0');
  });
}
try {
  const version=(await command('Browser.getVersion')).product;
  const {targetId}=await command('Target.createTarget',{url:'about:blank'});
  const {sessionId}=await command('Target.attachToTarget',{targetId,flatten:true});
  const tab=(method,params)=>command(method,params,sessionId);
  await tab('Emulation.setDeviceMetricsOverride',{width:400,height:160,deviceScaleFactor:1,mobile:false});
  const rows=[];
  for(const label of [null,'Save changes to draft','Delete draft']){
    const aria=label?' aria-label="'+label+'"':'';
    const html='<body style="font:20px sans-serif;padding:24px">Edit draft<br><button style="font:inherit;margin-top:12px"'+aria+'>Save changes</button>';
    await tab('Runtime.evaluate',{expression:'document.documentElement.innerHTML='+JSON.stringify(html)});
    await tab('Runtime.evaluate',{expression:'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))',awaitPromise:true});
    const visible=(await tab('Runtime.evaluate',{expression:'document.querySelector("button").innerText'})).result.value;
    const button=(await tab('Accessibility.getFullAXTree')).nodes.find(n=>n.role?.value==='button');
    const image=Buffer.from((await tab('Page.captureScreenshot',{format:'png'})).data,'base64');
    if(!rows.length && process.argv[3]) await writeFile(process.argv[3],image);
    rows.push({ariaLabel:label,visible,accessibleName:button.name.value,pngSha256:createHash('sha256').update(image).digest('hex')});
  }
  console.log(JSON.stringify({version,rows},null,2));
}finally{
  await command('Browser.close').catch(()=>browser.kill());
  await closed;
  await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}


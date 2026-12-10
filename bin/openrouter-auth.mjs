import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';

export async function authorizeOpenRouter(showLink) {
  const verifier=randomBytes(32).toString('base64url');
  const state=randomBytes(24).toString('base64url');
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const host='127.0.0.1:'+server.address().port;
  // OpenRouter omits state on denial. A per-login path binds that callback to this session.
  const callbackPath='/callback/'+randomBytes(24).toString('base64url');
  const callback='http://'+host+callbackPath;
  let timer;
  try {
    const code=await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('OpenRouter authorization timed out.')),300000);
      server.on('request',(req,res)=>{
        let url;
        try { url=new URL(req.url,'http://'+host); }
        catch { res.writeHead(400).end('Invalid URL.'); return; }
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Referrer-Policy','no-referrer');
        if(req.method!=='GET' || req.headers.host!==host || url.pathname!==callbackPath) {
          res.writeHead(400).end('Invalid callback.');
          return;
        }
        const code=url.searchParams.get('code');
        const returnedState=url.searchParams.get('state');
        if((code || returnedState!==null) && returnedState!==state) {
          res.writeHead(400).end('Invalid callback.');
          return;
        }
        if(!code || url.searchParams.has('error')) {
          res.end('Authorization did not complete.');
          reject(Error('OpenRouter authorization did not complete. Run the login command again to retry.'));
          return;
        }
        res.end('Return to the Minions terminal to see the result.');
        resolve(code);
      });
      const url=new URL('https://openrouter.ai/auth');
      url.search=new URLSearchParams({callback_url:callback,state,key_label:'Minions free sidekick',
        code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
      showLink(url.href);
    });
    const response=await fetch('https://openrouter.ai/api/v1/auth/keys',{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json'},
      body:JSON.stringify({code,code_verifier:verifier,code_challenge_method:'S256'})});
    if(!response.ok) throw Error('OpenRouter key exchange failed (HTTP '+response.status+').');
    const {key}=await response.json();
    if(typeof key!=='string' || !key.startsWith('sk-or-') || /\s/.test(key)) throw Error('OpenRouter returned an invalid key.');
    return key;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

export async function openRouterStatus(key) {
  const provider='openrouter';
  if (!key) return {provider,state:'key_missing'};
  let data;
  try {
    const response=await fetch('https://openrouter.ai/api/v1/key',{
      headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) return {provider,state:response.status===401?'invalid_key':'unavailable',httpStatus:response.status};
    ({data}=await response.json());
  } catch {return {provider,state:'unavailable'};}
  const daily=data?.free_model_daily_requests;
  if (!daily || !['used','limit','remaining'].every(k=>Number.isSafeInteger(daily[k]) && daily[k]>=0) || daily.remaining > daily.limit) {
    return {provider,state:'quota_unknown'};
  }
  return {provider,state:daily.remaining===0?'daily_quota_exhausted':'available',
    freeTier:typeof data.is_free_tier==='boolean'?data.is_free_tier:null,
    observedAt:new Date().toISOString(),utcDayRequests:{used:daily.used,limit:daily.limit,remaining:daily.remaining}};
}

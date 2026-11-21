import {readFile, realpath, stat, mkdir, appendFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify,stripVTControlCharacters} from 'node:util';
import {discoverOpenRouter} from './discovery.mjs';
const exec = promisify(execFile);
const freeModelId=/^[\w.-]+\/[\w.-]+:free$/;
const activeRoutes = new Map();
const localCooldowns = new Map();
export const routes = JSON.parse(await readFile(new URL('./routes.json', import.meta.url),'utf8'));
const memory = process.env.SIDEKICK_MEMORY || path.join(os.homedir(),'.free-sidekick','observations.ndjson');
const endpoints = {
  openrouter: {url:'https://openrouter.ai/api/v1/chat/completions', key:'SIDEKICK_OPENROUTER_FREE_KEY'},
  groq: {url:'https://api.groq.com/openai/v1/chat/completions', key:'SIDEKICK_GROQ_FREE_KEY'},
  nvidia: {url:'https://integrate.api.nvidia.com/v1/chat/completions', key:'SIDEKICK_NVIDIA_FREE_KEY'}
};
async function observations() {
  try { return (await readFile(memory,'utf8')).trim().split('\n').flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  }); } catch (e) { if (e.code !== 'ENOENT') throw e; return []; }
}
export async function catalog(routeList=routes) {
  const entries=await observations();
  const enabled = (process.env.SIDEKICK_ROUTES || '').split(',');
  return routeList.map(route => {
    const history = entries.filter(e => e.route === route.profile && e.model === route.model);
    // Earlier releases recorded successful edit proposals under the input modality.
    // The tool receipt identifies those turns, including later reviews of them.
    const oldEdits=new Set(history.filter(e=>e.delegationId && !e.kind && e.taskKind!=='edit' && e.tools?.includes('propose_line_edit'))
      .map(e=>e.delegationId+'/'+(e.turn??1)));
    for(const event of history) {
      if(oldEdits.has(event.delegationId+'/'+(event.turn??1))) event.taskKind='edit';
    }
    const notes=new Map(history.filter(e=>e.kind==='capability').map(note=>[note.capability,note]));
    const effectiveCapabilities=route.capabilities.filter(capability=>notes.get(capability)?.supported!==false);
    const attempts=history.filter(e=>!e.kind);
    let lastObservedQuota;
    for(const {rateLimits} of attempts) {
      if(rateLimits?.observedAt && (!lastObservedQuota || rateLimits.observedAt>=lastObservedQuota.observedAt)) lastObservedQuota=rateLimits;
    }
    const lastAttempt = attempts.at(-1);
    const latestReview=history.findLast(e=>e.kind==='answer_review');
    const lastReview=lastAttempt?.delegationId && history.findLast(e=>e.kind==='answer_review' &&
      e.delegationId===lastAttempt.delegationId && (e.turn??1)===(lastAttempt.turn??1));
    // Old receipts treated FreeLLMAPI's gateway-wide reset estimate as a provider reset.
    const localReset = localCooldowns.get(route.id);
    let cooldownUntil = localReset > Date.now() ? localReset : 0;
    for (const attempt of history) {
      if (!Number.isFinite(attempt.cooldown) || !Number.isFinite(new Date(attempt.cooldown).getTime())) continue;
      const legacy = !attempt.cooldownBasis && route.tier === 'anonymous' && attempt.requests >= 2;
      const until = legacy ? Date.parse(attempt.time) + 60000 : attempt.cooldown;
      if (until > Date.now()) cooldownUntil = Math.max(cooldownUntil, until);
    }
    const performance={};
    for (const kind of ['text','source','terminal','image','edit']) {
      const recent=attempts.filter(e=>e.taskKind===kind).slice(-20);
      const completed=recent.filter(e=>!e.error);
      const latestReviews=new Map();
      for(const review of history) {
        if(review.kind!=='answer_review' || review.taskKind!==kind) continue;
        const key=review.delegationId+'/'+review.turn;
        latestReviews.delete(key);
        latestReviews.set(key,review.verdict);
      }
      const reviews=[...latestReviews.values()].slice(-20);
      performance[kind]={attempts:recent.length, completed:completed.length,
        reviewed:reviews.length,accepted:reviews.filter(v=>v==='accepted').length,
        meanSuccessMs:completed.length?Math.round(completed.reduce((total,e)=>total+e.elapsedMs,0)/completed.length):null};
    }
    const directKey=Boolean(endpoints[route.platform] && process.env[endpoints[route.platform].key]);
    const transport=route.transport==='direct-or-gateway'?(directKey || !enabled.includes(route.id)?'direct':'gateway'):route.transport;
    return {...route, transport, effectiveCapabilities, performance, cooldownUntil, activeJobs:activeRoutes.get(route.id) || 0, notes:[...notes.values()], enabled:transport==='direct'?directKey:enabled.includes(route.id), lastAttempt,
      ...(lastReview?{lastAttemptVerdict:lastReview.verdict}:{}),
      ...(latestReview?{lastAnswerReview:{at:latestReview.time??null,taskKind:latestReview.taskKind??null,verdict:latestReview.verdict}}:{}),
      ...(lastObservedQuota?{lastObservedQuota}:{}),
      observedTools:[...new Set(history.flatMap(e => e.tools || []))]};
  });
}
export async function capabilityReport({view='full'}={}) {
  if(!['summary','full'].includes(view)) throw Error('Expected summary or full capability view');
  const all=await catalog();
  if(view==='full') return all;
  const now=Date.now();
  const enabled=all.filter(route=>route.enabled);
  const groups=new Map();
  let readyRoutes=0;
  for(const route of enabled) {
    const models=groups.get(route.platform) ?? [];
    const cooling=route.cooldownUntil>now;
    if(!cooling) readyRoutes++;
    const attempt=route.lastAttempt;
    let lastResult=null;
    if(attempt?.error || attempt?.requests>0) {
      lastResult={at:attempt.time??null,status:attempt.error?'failed':'completed',toolCalls:attempt.tools?.length??0};
      if(attempt.error) lastResult.reason=attempt.reason || 'worker_error';
      if(route.lastAttemptVerdict) lastResult.verdict=route.lastAttemptVerdict;
    }
    models.push({id:route.id,model:route.model,tier:route.tier,capabilities:route.effectiveCapabilities,
      ...(route.lastAnswerReview?{lastAnswerReview:route.lastAnswerReview}:{}),
      ...(route.lastObservedQuota?{lastObservedQuota:route.lastObservedQuota}:{}),
      status:cooling?'cooldown':'ready_to_try',lastResult,...(cooling?{retryAt:new Date(route.cooldownUntil).toISOString()}:{})});
    groups.set(route.platform,models);
  }
  return {observedAt:new Date(now).toISOString(),configuredProviders:groups.size,enabledRoutes:enabled.length,
    readyRoutes,fallbackPolicy:await projectFallbackPolicy(),providers:Array.from(groups,([provider,models])=>({provider,models}))};
}
export async function reviewAnswer({delegationId,turn,verdict}) {
  if(typeof delegationId!=='string' || !Number.isSafeInteger(turn) || turn<1 || !['accepted','incorrect'].includes(verdict)) throw Error('Expected a delegation ID, a positive turn and an accepted or incorrect verdict');
  const history=(await observations()).filter(e=>e.delegationId===delegationId && (e.turn??1)===turn);
  const receipt=history.findLast(e=>!e.kind && !e.error && e.requests>0 && e.taskKind);
  const route=receipt && (routes.find(r=>r.profile===receipt.route && r.model===receipt.model) ??
    (receipt.platform==='openrouter' && receipt.route===receipt.model && freeModelId.test(receipt.model)?{profile:receipt.route,model:receipt.model}:null));
  if(!route) throw Error('No completed worker receipt for this delegation and turn');
  const taskKind=receipt.tools?.includes('propose_line_edit')?'edit':receipt.taskKind;
  const previous=history.findLast(e=>e.kind==='answer_review');
  if(previous?.verdict!==verdict) await record(route,{kind:'answer_review',delegationId,turn,taskKind,verdict});
  return {delegationId,turn,model:route.model,taskKind,verdict};
}
export async function remember({model,capability,supported,source}) {
  const catalogSource=`https://openrouter.ai/api/v1/models/${model}/endpoints`;
  const route=routes.find(r=>r.id===model || (r.platform==='openrouter' && r.model===model)) ??
    (freeModelId.test(model) && source===catalogSource?{model,profile:model,source:catalogSource}:null);
  if(!route || typeof capability!=='string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(capability) || typeof supported!=='boolean') throw Error('Invalid capability note');
  const url=new URL(source);
  if(url.protocol!=='https:' || url.origin!==new URL(route.source).origin || url.username || url.password || url.search || url.hash) throw Error('Use an official provider documentation URL');
  await record(route,{kind:'capability',capability,supported,source:url.href});
  return {recorded:true,model,capability,supported};
}
async function record(route, details) {
  await mkdir(path.dirname(memory),{recursive:true});
  await appendFile(memory,JSON.stringify({time:new Date().toISOString(),route:route.profile,model:route.model,...details})+'\n');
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
  fn('read_file','Read up to 80 numbered lines. Supply a one-based column to read a 1024-character window on one line. The result gives nextColumn when more text follows.',{file:str,line:{type:'integer',minimum:1},column:{type:'integer',minimum:1}},['file']),
  fn('search_text','Find matching lines. Set limit=1 for one match and file with reverse=true for the latest first. With file, line is the inclusive starting line in either direction. Continue with the same direction at the returned continuation line. Hits start with file:line:column.',{text:str,file:str,line:{type:'integer',minimum:1},reverse:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:30,default:30}},['text']),
];
async function snapshot(files,images) {
  const root = await realpath(process.env.SIDEKICK_ROOT);
  const items = new Map();
  const pictures=[];
  let total=0;
  for (const file of [...files,...images]) {
    if (typeof file !== 'string' || path.isAbsolute(file) || file.includes(':')) throw Error('Expected a relative workspace file');
    const resolved = await realpath(path.resolve(root,file));
    const rel = path.relative(root,resolved);
    if (rel.startsWith('..'+path.sep) || path.isAbsolute(rel) || rel.split(path.sep).some(s=>s.startsWith('.') || /^(?:credentials|secrets?)(?:[.-]|$)/i.test(s)) || /\.(?:pem|key|dpapi|pfx|db)$/i.test(rel)) throw Error('File outside permitted source scope');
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
function citedLogLines(answer,items) {
  const logs=[...items.keys()].filter(file=>file==='<terminal>' || isLog(file));
  if(!logs.length) return [];
  const references=[];
  for(const file of logs) {
    const literal=file.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const pattern=new RegExp('(?:^|[\\s(\u0060\\[\\x22\\x27])'+literal+':(\\d+)\\b','g');
    for(const m of answer.matchAll(pattern)) references.push({file,line:Number(m[1]),offset:m.index});
  }
  if(items.size===1) {
    for(const m of answer.matchAll(/\bline\s+[*_\x60]*(\d+)\b/gi)) references.push({file:logs[0],line:Number(m[1]),offset:m.index});
  }
  const excerpts=[];
  const records=new Map();
  for(const {file,line} of references.sort((a,b)=>a.offset-b.offset)) {
    if(!records.has(file)) records.set(file,items.get(file).split('\n'));
    const lines=records.get(file);
    if(line<1 || line>lines.length || excerpts.some(e=>e.file===file && e.line===line)) continue;
    const record=lines[line-1];
    excerpts.push({file,line,text:record.slice(0,300),...(record.length>300?{truncated:true}:{})});
    if(excerpts.length===6) break;
  }
  return excerpts;
}
function excerpt(line,index,width) {
  const start=Math.max(0,index-Math.floor(width/4));
  return (start?'…':'')+line.slice(start,start+width)+(start+width<line.length?'…':'');
}
async function tool(name,args,items,lineStarts) {
  if (name === 'search_text' && typeof args.text === 'string' && args.text.length) {
    if(args.file!==undefined && !items.has(args.file)) throw Error('File was not supplied by the parent');
    if(args.reverse!==undefined && typeof args.reverse!=='boolean') throw Error('reverse must be a boolean');
    if(args.reverse && args.file===undefined) throw Error('Supply a file for reverse search');
    if(args.line!==undefined && (args.file===undefined || !Number.isSafeInteger(args.line) || args.line<(lineStarts.get(args.file)??1))) throw Error('Supply a file and a valid starting source line');
    const hits=[];
    const limit=args.limit===undefined?30:args.limit;
    if(!Number.isInteger(limit) || limit<1 || limit>30) throw Error('Search limit must be an integer from 1 to 30');
    for (const [file,content] of items) {
      if(args.file!==undefined && file!==args.file) continue;
      const first=lineStarts.get(file)??1;
      const lines=content.split(/\r?\n/);
      const start=args.line!==undefined?args.line-first:args.reverse?lines.length-1:0;
      for(let i=start;i>=0 && i<lines.length;i+=args.reverse?-1:1) {
        const line=lines[i];
        const index=line.indexOf(args.text);
        if(index<0) continue;
        if(hits.length===limit) return hits.join('\n')+'\n[Continue search_text at line '+(first+i)+']';
        hits.push(file+':'+(first+i)+':'+(index+1)+' '+excerpt(line,index,300));
        if(hits.length===limit && args.file===undefined) return hits.join('\n');
      }
    }
    return hits.join('\n') || 'No matches';
  }
  if (!items.has(args.file)) throw Error('File was not supplied by the parent');
  const content=items.get(args.file);
  const first=lineStarts.get(args.file)??1;
  if (name === 'overview') {
    const lines=content.split(/\r?\n/);
    const stride=Math.max(1,Math.ceil(lines.length/18));
    const samples=[];
    for(let i=0;i<lines.length;i+=stride) samples.push((first+i)+': '+lines[i].slice(0,160));
    if((lines.length-1)%stride) samples.push((first+lines.length-1)+': '+lines.at(-1).slice(0,160));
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
    const lines=content.split(/\r?\n/);
    if(args.column!==undefined) {
      const column=args.column;
      if(!Number.isSafeInteger(column) || column<1) throw Error('Invalid starting column');
      const line=lines[start-first];
      if(line===undefined || column>Math.max(1,line.length)) throw Error('Position outside line');
      const text=line.slice(column-1,column-1+1024);
      const next=column+text.length;
      return JSON.stringify({line:start,column,text,nextColumn:next<=line.length?next:null});
    }
    let page='';
    for(let i=start-first;i<lines.length;i++) {
      const number=first+i;
      const prefix=(page?'\n':'')+number+': ';
      const room=9900-page.length-prefix.length;
      if(i===start-first+80 || room<=0) return page+'\n[Continue read_file at line '+number+']';
      page+=prefix+lines[i].slice(0,room);
      if(lines[i].length>room) return page+'\n[Continue read_file at line '+number+', column '+(room+1)+']';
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
function retryDeadline(header,now) {
  if(!header) return null;
  let deadline;
  if(/^\d+(?:\.\d+)?$/.test(header)) deadline=now+Math.ceil(Number(header)*1000);
  else if(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(header)) deadline=Date.parse(header);
  if(!Number.isFinite(new Date(deadline).getTime())) return null;
  return Math.max(now+1000,deadline);
}
function groqRateLimits(headers) {
  const windows={};
  for(const [suffix,window] of [['requests','requestsPerDay'],['tokens','tokensPerMinute']]) {
    const counts={};
    for(const field of ['limit','remaining']) {
      const raw=headers.get('x-ratelimit-'+field+'-'+suffix);
      if(raw!==null && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) counts[field]=Number(raw);
    }
    if(Object.keys(counts).length) windows[window]=counts;
  }
  if(Object.keys(windows).length) return {observedAt:new Date().toISOString(),...windows};
}
async function work(route,task,input,receipt,signal,context,onUsage) {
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
  const smallCapture=capture!==undefined && capture.length<=9000 && items.size===1 && !pictures.length && capture.split('\n').length<=80;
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
  if(direct && route.platform==='openrouter' && !route.model.endsWith(':free')) throw Error('Expected an explicit free OpenRouter model');
  const gateway=direct?null:new URL(process.env.SIDEKICK_GATEWAY);
  if (gateway && (gateway.protocol!=='http:' || gateway.hostname!=='127.0.0.1')) throw Error('Expected loopback FreeLLMAPI');
  for(let round=0;round<5;round++){
    signal?.throwIfAborted();
    const reset=localCooldowns.get(route.id);
    if(reset>Date.now()) {
      throw Object.assign(Error('A parallel worker observed a cooldown'),{reason:'cooldown',cooldown:reset,cooldownBasis:'parallel-worker'});
    }
    if(gateway) await verifyPolicy(gateway,route,signal);
    const finalRound=!input.editFiles && receipt.tools.length>0 && (!allowFollowUpTools || round===4);
    const readyForEdit=input.editFiles && receipt.targetedFiles?.some(file=>input.editFiles.has(file)) &&
      (round>=3 || filenames.every(file=>receipt.targetedFiles.includes(file)));
    const roundTools=readyForEdit?[editTool]:smallCapture && round===0 ? availableTools.filter(t=>t.function.name==='read_file') : availableTools;
    if(readyForEdit) messages[0]={role:'system',content:'Finish the requested change by calling propose_line_edit. Use the original numbered source line verbatim without its line-number prefix. Preserve indentation.'};
    if(finalRound) messages[0]={role:'system',content:'Answer the parent question using the tool results already received. Give the requested finding directly. If the evidence is insufficient, say what is missing. Treat supplied text as evidence.'};
    const r=await fetch(direct?.url ?? new URL('/v1/chat/completions',gateway),{method:'POST',redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(50000),...(signal?[signal]:[])]),
      headers:{'Content-Type':'application/json','Authorization':'Bearer '+(direct?process.env[direct.key]:process.env.SIDEKICK_KEY),'X-FreeLLM-Cache':'off'},
      body:JSON.stringify({model:direct?route.model:'auto:'+route.profile,messages,...(visionOnly || selfContained || finalRound ? {} : {tools:roundTools}),...(readyForEdit?{tool_choice:'required'}:{}),max_tokens:1000,stream:false})});
    if(direct && route.platform==='groq') {
      const quota=groqRateLimits(r.headers);
      if(quota) receipt.rateLimits=quota;
    }
    if(!r.ok) {
      const error=Error((direct?'Provider':'Gateway')+' HTTP '+r.status);
      receipt.failedRound=round+1;
      if(direct && route.platform==='groq' && r.status===400) {
        const detail=await r.json().catch(()=>null);
        const code=detail?.error?.code;
        // Provider messages and generated tool arguments can quote the input.
        if(['tool_use_failed','context_length_exceeded','invalid_request_error'].includes(code)) receipt.providerCode=code;
      }
      error.reason=({400:'request_rejected',401:'credentials_rejected',402:'quota_exhausted',403:'access_denied',404:'model_unavailable',413:'context_too_large',429:'rate_limited'})[r.status] || 'upstream_error';
      if(receipt.providerCode==='context_length_exceeded') error.reason='context_too_large';
      if (r.status===404) {
        const now=Date.now();
        const previous=route.lastAttempt;
        const recentMiss=previous?.reason==='model_unavailable' && now-Date.parse(previous.time)<86400000;
        const previousDelay=Number.isSafeInteger(previous?.recheckMs) && previous.recheckMs>=120000 ? previous.recheckMs : 120000;
        error.recheckMs=recentMiss ? Math.min(3600000,2*previousDelay) : 120000;
        error.cooldown=now+error.recheckMs;
        error.cooldownBasis='model-recheck';
      } else if ([401,402,403].includes(r.status) || r.status>=500) {
        error.cooldown=Date.now()+(r.status>=500?30000:120000);
        error.cooldownBasis='provider-recheck';
      }
      if(r.status===429 || r.status===503) {
        const now=Date.now();
        const data=r.status===429 && !direct ? await r.json().catch(()=>null) : null;
        const aggregate=data?.error?.code==='rate_limit_exceeded';
        // The gateway's aggregate reset covers multiple keys, not this route.
        const deadline=aggregate?null:retryDeadline(r.headers.get('retry-after'),now);
        error.cooldown=deadline ?? now+(r.status===429?60000:30000);
        error.cooldownBasis=aggregate?'gateway-recheck':deadline?'retry-after':'provider-recheck';
      }
      throw error;
    }
    if(!direct && r.headers.get('x-routed-via')!==route.platform+'/'+route.model) throw Error('Gateway route receipt mismatch');
    const body=await r.json(), m=body.choices?.[0]?.message;
    if(direct && body.model!==route.model) throw Error('Provider model receipt mismatch');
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
      if((!visionOnly && !selfContained && !receipt.tools.length) || typeof m?.content!=='string' || !m.content.trim()) throw Error('Worker returned no tool-backed answer');
      if(/<\s*(?:[｜|]DSML[｜|]|tool_call\b|function_call\b)/i.test(m.content) || body.choices[0].finish_reason==='length') throw Error('Incomplete worker answer');
      return m.content;
    }
    if(m.tool_calls.length>8) throw Error('Worker tool-call limit exceeded');
    messages.push(m);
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
          const original=items.get(file).split(/\r\n|\n|\r/)[line-1];
          if(original===undefined) throw Error('Line number exceeds the source length');
          if(original!==before) {
            const hint=original.length<=4096?' Expected before: '+JSON.stringify(original):' Source line exceeds the edit length limit';
            throw Error('Original line differs from the source snapshot.'+hint);
          }
          receipt.tools.push(call.function.name);
          receipt.proposedEdit={file,line,before,after};
          return `Proposed replacement for ${file}:${line}`;
        }
        result=await tool(call.function.name,args,items,input.lineStarts);
        receipt.tools.push(call.function.name);
        if(items.has(args.file)) {
          receipt.targetedFiles??=[];
          if(!receipt.targetedFiles.includes(args.file)) receipt.targetedFiles.push(args.file);
        }
        if(/\n\[Continue (?:read_file|search_text) at line \d+(?:, column \d+)?\]$/.test(result)) allowFollowUpTools=true;
      }
      catch(e){result='Tool error: '+e.message;}
      messages.push({role:'tool',tool_call_id:call.id,content:result});
    }
  }
  throw Error('Worker round budget reached');
}
async function projectFallbackPolicy() {
  try {
    const file=path.join(process.env.SIDEKICK_ROOT,'.sidekick','fallback-policy');
    const value=(await readFile(file,'utf8')).trim();
    return ['FreeOnly','AllowNative'].includes(value)?value:'invalid';
  } catch (error) {
    return error.code==='ENOENT'?'unset':'invalid';
  }
}
// Recheck at delivery because a retained job can outlive a policy change.
export async function applyFallbackPolicy(result) {
  if (result.status !== 'native_fallback') return result;
  const policy=await projectFallbackPolicy();
  if (policy==='AllowNative' || policy==='unset') return result;
  return {...result,status:'unavailable',fallbackPolicy:policy,
    fallbackReason:policy==='FreeOnly'?'Project requires free workers':'Unable to verify project fallback policy'};
}
export async function delegate({task,files=[],images=[],publicDocs=[],terminalOutput='',requires=[],proposeEdit=false,editFile,prefer,onlyRoute,excludeModels=[],nativeFallback=true,name='sidekick'}, {signal,onAttempt,onRoute,onUsage,context,turn=1,delegationId=randomUUID()}={}) {
  const catalogModel=typeof onlyRoute==='string' && freeModelId.test(onlyRoute);
  if(onlyRoute!==undefined && !catalogModel && !routes.some(route=>route.id===onlyRoute)) throw Error('Unknown onlyRoute ID');
  if(onlyRoute && prefer && onlyRoute!==prefer) throw Error('prefer and onlyRoute select different routes');
  if(!Array.isArray(excludeModels) || excludeModels.some(model=>typeof model!=='string' || !model.trim()))
    throw Error('Supply excludeModels as an array of served model IDs');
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
  function score(r) {
    const p=r.performance[taskKind];
    // Center at zero without reviews and shrink small samples toward neutral.
    const quality=4*(2*p.accepted-p.reviewed)/(p.reviewed+4);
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
    const known=routes.find(r=>r.id===candidate.route);
    routeList=[{...known,id:onlyRoute,profile:known?.profile??onlyRoute,model:onlyRoute,platform:'openrouter',transport:'direct',tier:'free-model',
      capabilities:known?.capabilities??['text','tools',...(candidate.inputModalities.includes('image')?['vision']:[])],source:candidate.source}];
  }
  const configured=await catalog(routeList);
  const selected=onlyRoute?configured.find(r=>r.id===onlyRoute):null;
  if(selected && !selected.enabled) {
    const reason=selected.transport==='direct'?`Set the free-provider key for ${selected.platform} to enable route ${onlyRoute}.`:
      `Configure and verify the FreeLLMAPI profile ${selected.profile} to enable route ${onlyRoute}.`;
    return {delegationId,name,onlyRoute,status:'unavailable',reasonCode:'route_disabled',reason,attempts};
  }
  const candidates=(selected?[selected]:configured).filter(r=>r.enabled && !excluded.has(r.model) && [...required].every(c=>r.effectiveCapabilities.includes(c)));
  function rank(a,b) {
    if(a.id===prefer || b.id===prefer) return Number(b.id===prefer)-Number(a.id===prefer);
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
  while(remaining.length){
    // A sibling may have received a limit while this job was reading files or trying another route.
    const current=await catalog(routeList);
    const r=remaining.sort(compareRemaining).shift();
    const currentRoute=current.find(route=>route.id===r.id);
    const until=currentRoute.cooldownUntil;
    if(until>Date.now()){
      const skipped={route:r.profile,model:r.model,error:'cooldown',until};
      attempts.push(skipped);onAttempt?.(skipped);
      continue;
    }
    signal?.throwIfAborted();
    const receipt={delegationId,turn,name,taskKind,platform:r.platform,route:r.profile,model:r.model,requests:0,inputTokens:0,outputTokens:0,usageComplete:true,tools:[]};
    const start=Date.now();
    let answer;
    const deadline=AbortSignal.timeout(45000);
    const routeSignal=signal?AbortSignal.any([signal,deadline]):deadline;
    onRoute?.({provider:r.platform,model:r.model,startedAt:new Date(start).toISOString()});
    activeRoutes.set(r.id,(activeRoutes.get(r.id)||0)+1);
    try {answer=await work(currentRoute,task,items,receipt,routeSignal,context,onUsage);}
    catch(e){
      if(signal?.aborted) {
        onAttempt?.({...receipt,reason:'cancelled',elapsedMs:Date.now()-start,usageComplete:false});
        signal.throwIfAborted();
      }
      receipt.error=e.message;
      receipt.reason=e.reason || (e.name==='TimeoutError'?'timeout':'worker_error');
      if(receipt.reason==='rate_limited') limitedProviders.add(r.platform);
      if(e.cooldown) {
        localCooldowns.set(r.id,Math.max(e.cooldown,localCooldowns.get(r.id)||0));
        Object.assign(receipt,{cooldown:e.cooldown,cooldownBasis:e.cooldownBasis});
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
    await record(r,observation); attempts.push(receipt); onAttempt?.(receipt);
    if(answer) {
      const sourceLines=taskKind==='terminal'?citedLogLines(answer,items.items):[];
      return {delegationId,name,status:'completed',served:{provider:r.platform,model:r.model},switched:attempts.length>1,
        answer,...(proposedEdit?{proposedEdit}:{}),...(sourceLines.length?{sourceLines}:{}),attempts};
    }
  }
  const sizedOut=attempts.filter(a=>a.reason==='context_too_large').length;
  const resets=attempts.map(a=>a.until || a.cooldown).filter(time=>time>Date.now());
  const reason=!candidates.length?'No eligible free route':sizedOut===attempts.length?
    'Input exceeds every eligible route limit. Retry with a shorter task or smaller excerpts.':'Free routes exhausted';
  const canRetryAfterReset=resets.length>0 && resets.length+sizedOut===attempts.length;
  return applyFallbackPolicy({delegationId,name,status:nativeFallback && !onlyRoute?'native_fallback':'unavailable',reason,...(onlyRoute?{onlyRoute}:{}),...(canRetryAfterReset?{retryAt:new Date(Math.min(...resets)).toISOString()}:{}),attempts});
}







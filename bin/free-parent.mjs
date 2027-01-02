import {spawn,spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {openSync,closeSync,fstatSync,constants,readdirSync,lstatSync,mkdtempSync,readFileSync,rmSync,realpathSync,statSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {parseEnv} from 'node:util';
import os from 'node:os';
import path from 'node:path';

export function freeParent(env) {
  const src = env && typeof env === 'object' ? env : {};
  const allowed = ['PATH','SYSTEMROOT','COMSPEC','PATHEXT','TEMP','TMP','WINDIR','LANG'];
  const out = {};
  let rawKey;
  for (const [k, v] of Object.entries(src)) {
    const up = k.toUpperCase();
    if (allowed.includes(up) && typeof v === 'string') out[up] = v;
    if (up === 'ZAI_API_KEY') rawKey = v;
  }
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key || /[\0\r\n\u2028\u2029]/.test(rawKey)) throw new Error('Invalid ZAI_API_KEY');
  return Object.assign(out, { ZAI_API_KEY: key, HOST: '127.0.0.1', FCC_OPEN_BROWSER: 'false', MODEL: 'zai_api/glm-4.7-flash', MODEL_FALLBACKS: JSON.stringify([{ model: 'zai_api/glm-4.5-flash' }]) });
}

async function availablePort() {
  const socket=createServer();
  socket.listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  socket.close();
  await once(socket,'close');
  return String(port);
}

// FCC can auto-start a proxy from the client environment during a startup race.
export function parentClient(env,settings,shared) {
  const client={...env};
  for(const name of Object.keys(client)) {
    if(/^(MODEL(?:_.*)?|ZAI_API_KEY|ANTHROPIC_AUTH_TOKEN|HOST|PORT|PROXY_AUTH_ENABLED|CLAUDE_CODE_MAX_OUTPUT_TOKENS)$/i.test(name))
      delete client[name];
  }
  for(const tier of ['MODEL','MODEL_FABLE','MODEL_OPUS','MODEL_SONNET','MODEL_HAIKU'])
    client[tier]=settings.MODEL;
  return {...client,...shared,MODEL_FALLBACKS:settings.MODEL_FALLBACKS,CLAUDE_CODE_MAX_OUTPUT_TOKENS:'8192'};
}

export async function launchFreeParent(launcher,args,workspace) {
  const binary=path.join(path.dirname(launcher),process.platform==='win32'?'fcc-server.exe':'fcc-server');
  if(!statSync(binary,{throwIfNoEntry:false})?.isFile()) throw Error('Install fcc-server alongside fcc-claude.');
  const relative=path.relative(realpathSync(workspace),realpathSync(binary));
  if(!path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep))
    throw Error('Refusing to run a workspace copy of fcc-server.');
  let key=process.env.ZAI_API_KEY;
  if(!key) {
    try { key=parseEnv(readFileSync(path.join(os.homedir(),'.fcc','.env'),'utf8')).ZAI_API_KEY; }
    catch { throw Error('Configure ZAI_API_KEY privately in FCC.'); }
  }
  const settings=freeParent({...process.env,ZAI_API_KEY:key});
  const shared={PORT:await availablePort(),HOST:settings.HOST,ANTHROPIC_AUTH_TOKEN:randomUUID(),PROXY_AUTH_ENABLED:'true'};
  const receipts=mkdtempSync(path.join(os.tmpdir(),sessionPrefix(workspace)));
  const config=JSON.parse(args[2]);
  config.mcpServers['free-sidekick'].env.SIDEKICK_FCC_RESULTS=receipts;
  args[2]=JSON.stringify(config);
  const home=mkdtempSync(path.join(os.tmpdir(),'minions-fcc-'));
  let server,client;
  let stopping=false;
  const terminate=child=>{
    if(!child?.pid || child.exitCode!==null || child.signalCode) return;
    if(process.platform==='win32') {
      // The Windows entry points launch Python children which hold the profile open.
      const killed=spawnSync(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:5000});
      if(killed.status!==0) child.kill();
    } else child.kill();
  };
  const stop=()=>{stopping=true;terminate(client);terminate(server);};
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  try {
    const env={...settings,...shared,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home};
    server=spawn(binary,[],{env,cwd:home,stdio:'ignore',windowsHide:true});
    await once(server,'spawn');
    let ready=false;
    for(let i=0;i<200 && server.exitCode===null && !server.signalCode;i++) {
      try {
        const response=await fetch('http://127.0.0.1:'+shared.PORT+'/health',{signal:AbortSignal.timeout(500),redirect:'error'});
        if(response.ok){ready=true;break;}
      } catch {}
      await delay(200);
    }
    if(!ready || stopping || server.exitCode!==null || server.signalCode) throw Error('Isolated FCC server failed to start.');
    console.error('FCC GLM-4.7-Flash -> GLM-4.5-Flash. Private worker results (delete after review): '+receipts);
    const clientEnv=parentClient(process.env,settings,shared);
    client=spawn(launcher,args,{cwd:workspace,stdio:'inherit',env:clientEnv});
    server.once('exit',()=>terminate(client));
    const [code]=await once(client,'exit');
    return code ?? 1;
  } finally {
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
    if(server?.pid && server.exitCode===null && !server.signalCode) {
      const closed=once(server,'close');
      terminate(server);
      await Promise.race([closed,delay(5000,null,{ref:false})]);
      server.unref();
    }
    try { rmSync(home,{recursive:true,force:true,maxRetries:8}); }
    catch { console.error('Could not remove temporary FCC profile: '+home); }
  }
}

export function saveResults(directory) {
  return ({delegationId,turn,answer,served,proposedEdit})=>{
    // Both identifiers are assigned inside createJobs, never taken from tool arguments.
    writeFileSync(path.join(directory,delegationId+'-'+turn+'.json'),
      JSON.stringify({delegationId,turn,answer,served,proposedEdit}),{flag:'wx',mode:0o600});
  };
}

// Group sessions without exposing workspace names in the shared temp directory.
export function sessionPrefix(workspace) {
  const id=createHash('sha256').update(JSON.stringify([os.homedir(),realpathSync(workspace)])).digest('hex');
  return 'minions-results-'+id.slice(0,24)+'-';
}

function scanSessions(root, prefix) {
  const sessionName = /^[A-Za-z0-9]{6}$/;
  const receiptName = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}-[1-9][0-9]*\.json$/;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const sessions = [];
  for (const entry of entries) {
    if (!entry.name.startsWith(prefix) || !sessionName.test(entry.name.slice(prefix.length))) continue;
    const directory = path.join(root, entry.name);
    try {
      const info = lstatSync(directory);
      if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) continue;
      const files = readdirSync(directory, { withFileTypes: true });
      const records = [];
      let latest = -Infinity;
      for (const file of files) {
        if (!receiptName.test(file.name)) continue;
        try {
          const stat = lstatSync(path.join(directory, file.name));
          if (!stat.isFile()) continue;
          if (stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())) continue;
          records.push({id:file.name.slice(0,-5), mtimeMs:stat.mtimeMs, directory, dev:stat.dev, ino:stat.ino});
          if (stat.mtimeMs > latest) latest = stat.mtimeMs;
        } catch {}
      }
      if (records.length) sessions.push({ directory, records, latest });
    } catch {}
  }
  return sessions.sort((a, b) => b.latest - a.latest);
}

export function listSessions(root, prefix) {
  return scanSessions(root,prefix).map(({directory,records,latest})=>({
    directory,count:records.length,latest,ids:records.map(r=>r.id).sort()
  }));
}

export function selectResult(records, selector) {
  if (typeof selector !== "string") throw new Error("selector must be a string");
  if (!Array.isArray(records) || records.length === 0) throw new Error('No saved worker results in this workspace.');
  let selected;
  if (selector === 'latest') {
    selected = records.reduce((best, r) => {
      if (r.mtimeMs !== best.mtimeMs) return r.mtimeMs > best.mtimeMs ? r : best;
      return r.id > best.id ? r : best;
    });
  }
  else selected = records.find((r) => r.id === selector);
  if (!selected) throw new Error('Unknown result ID. Use fcc --results to list available IDs.');
  if (records.filter((r) => r.id === selected.id).length !== 1) throw new Error('Duplicate result ID. Inspect the session directories manually.');
  return selected;
}

// Never interpret the CLI selector as a path. Recheck the opened file against the scan.
export function readResult(root,prefix,selector,file) {
  const records=scanSessions(root,prefix).flatMap(s=>s.records);
  if(selector==='latest-edit') return latestEdit(records,readRecord,file);
  return readRecord(selectResult(records,selector));
}

export function readEdits(root,prefix,ids) {
  return editBundle(scanSessions(root,prefix).flatMap(s=>s.records),ids,readRecord);
}

function readRecord(record) {
  let fd;
  try {
    fd=openSync(path.join(record.directory,record.id+'.json'),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat=fstatSync(fd);
    if(!stat.isFile() || stat.dev!==record.dev || stat.ino!==record.ino || stat.nlink!==1 ||
       stat.mtimeMs!==record.mtimeMs || stat.size>8*1024*1024) throw Error();
    const {delegationId,turn,answer,served,proposedEdit}=JSON.parse(readFileSync(fd,'utf8'));
    if(typeof delegationId!=='string' || !Number.isSafeInteger(turn) ||
       delegationId+'-'+turn!==record.id || typeof answer!=='string') throw Error();
    return {delegationId,turn,answer,served,proposedEdit};
  } catch {
    throw Error('Saved result is unreadable, invalid or changed. Run fcc --results again.');
  } finally {
    if(fd!==undefined) closeSync(fd);
  }
}

export function latestEdit(records, read, file) {
  const ordered = records.slice().sort((a, b) =>
    b.mtimeMs - a.mtimeMs || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)
  );
  const counts = new Map();
  for (const {id} of ordered) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const record of ordered) {
    if (counts.get(record.id) > 1) throw new Error('Duplicate result ID. Inspect the session directories manually.');
    const receipt = read(record);
    const edit = receipt.proposedEdit;
    if (edit === undefined) continue;
    if (edit === null || typeof edit !== "object" || Array.isArray(edit) || typeof edit.file !== "string" || edit.file.length === 0) throw new Error('Invalid edit in saved result.');
    if (file !== undefined && edit.file !== file) continue;
    return receipt;
  }
  throw new Error('No matching saved edit in this workspace.');
}

export function editBundle(records, ids, read) {
  if (!Array.isArray(records) || !Array.isArray(ids) || ids.length < 1 || ids.length > 32) throw new Error('Select 1 to 32 saved result IDs.');
  if (ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) throw new Error('Use distinct, nonempty result IDs.');
  const found = [];
  for (const id of ids) {
    const m = records.filter(r => r.id === id);
    if (m.length !== 1) throw new Error('Missing or ambiguous result ID. Check fcc --results.');
    if (found.length && found[0].directory !== m[0].directory)
      throw new Error('Select worker results from one FCC session.');
    found.push(m[0]);
  }
  const out = [];
  for (const r of found) {
    const e = read(r)?.proposedEdit;
    if (!e || typeof e !== 'object' || Array.isArray(e) || typeof e.file !== 'string' || !e.file ||
        !Number.isSafeInteger(e.line) || e.line <= 0 || typeof e.before !== 'string' || typeof e.after !== 'string' ||
        (Object.hasOwn(e,'endLine') && (!Number.isSafeInteger(e.endLine) || e.endLine < e.line)))
      throw new Error('Every selected result must contain a valid proposed edit.');
    const {file,line,endLine,before,after}=e;
    out.push({file,line,...(endLine===undefined ? {} : {endLine}),before,after});
  }
  return out;
}

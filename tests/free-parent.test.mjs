import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,utimesSync,statSync,symlinkSync,mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createJobs} from '../src/jobs.mjs';
import {editBundle,latestEdit,selectResult,readResult,listSessions,sessionPrefix,freeParent,saveResults,parentClient} from '../bin/free-parent.mjs';
const env = {Path:'/bin', systemroot:'C:/Win', ComSpec:'cmd.exe', pathext:'.EXE', temp:'/t1', TMP:'/t2', windir:'C:/Win', Lang:'en_US', ZAI_API_KEY:' key123 ', SECRET:'nope', ANTHROPIC_API_KEY:'no', HOME:'/home/evil', PORT:'1', AUTH:'x'};
const expected = {PATH:'/bin', SYSTEMROOT:'C:/Win', COMSPEC:'cmd.exe', PATHEXT:'.EXE', TEMP:'/t1', TMP:'/t2', WINDIR:'C:/Win', LANG:'en_US', ZAI_API_KEY:'key123', HOST:'127.0.0.1', FCC_OPEN_BROWSER:'false', MODEL:'zai_api/glm-4.7-flash', MODEL_FALLBACKS:'[{"model":"zai_api/glm-4.5-flash"}]'};
test('exact allowlist', () => {
  assert.deepEqual(freeParent(env), expected);
});
test('unsafe overrides', () => {
  const out = freeParent({...env, HOST:'0.0.0.0', FCC_OPEN_BROWSER:'true', MODEL:'evil-model', MODEL_FALLBACKS:'["evil"]', ZAI_TIER:'pro', MODEL_TIER:'pro', FALLBACK_MODELS:'evil', EXTRA_KEY:'x'});
  assert.deepEqual(out, expected);
});
test('credential isolation', () => {
  const out = freeParent(env);
  assert.notEqual(out, env);
  assert.equal('SECRET' in out, false); assert.equal('ANTHROPIC_API_KEY' in out, false);
});
test('missing key', () => {
  assert.throws(() => freeParent({}), /ZAI_API_KEY/);
  assert.throws(() => freeParent({ZAI_API_KEY:'   '}), /ZAI_API_KEY/);
  for(const key of ['hidden\nline','hidden\n','\rhidden','hidden\0','\u2028hidden'])
    assert.throws(() => freeParent({ZAI_API_KEY:key}), {message:'Invalid ZAI_API_KEY'});
});

test('persist completed work once before delivery, including a separate follow-up',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'fcc-proof-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let calls=0;
  const proposedEdit={file:'demo.js',line:1,before:'x',after:'y'};
  const jobs=createJobs(async (args,{delegationId})=>{
    calls++;
    return {delegationId,status:'completed',served:{provider:'example'},answer:args.task,proposedEdit,attempts:[{error:'private'}]};
  },saveResults(dir));
  const request={task:'first',requestKey:'once'};
  const first=await jobs.delegate(request);
  const read=turn=>JSON.parse(readFileSync(path.join(dir,first.delegationId+'-'+turn+'.json'),'utf8'));
  assert.deepEqual(read(1),{delegationId:first.delegationId,turn:1,answer:'first',served:{provider:'example'},proposedEdit});
  await jobs.delegate(request);
  assert.equal(calls,1);
  const handle=jobs.follow_up({delegationId:first.delegationId,afterTurn:1,task:'next'});
  await jobs.wait(handle);
  assert.equal(read(2).answer,'next');
  assert.equal(read(1).answer,'first');
  assert.equal(readdirSync(dir).length,2);
});

test('unavailable worker produces no completed receipt',async ()=>{
  let saved=false;
  const jobs=createJobs(async()=>({status:'unavailable',attempts:[]}),()=>{saved=true;});
  await jobs.delegate({task:'offline'});
  assert.equal(saved,false);
});

test('FCC client cannot inherit a paid auto-start model or tier',()=>{
  const settings=freeParent(env);
  const client=parentClient({...env,Model:'paid',MODEL_OPUS:'paid',model_fallbacks:'paid'},settings,{PORT:'4321'});
  assert.equal(client.PORT,'4321');
  assert.equal(client.CLAUDE_CODE_MAX_OUTPUT_TOKENS,'8192');
  assert.equal(client.MODEL_FALLBACKS,settings.MODEL_FALLBACKS);
  assert.equal(client.MODEL_OPUS,settings.MODEL);
  assert.ok(!Object.values(client).includes('paid'));
  assert.equal(client.ZAI_API_KEY,undefined);
});

test('listSessions enforces prefix and receipt filename', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'sessions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ok = path.join(root, 'fcc-a1B2c3'), bad = path.join(root, 'xcc-a1B2c3'); mkdirSync(ok); mkdirSync(bad);
  const u = '123e4567-e89b-12d3-a456-426614174000', good = path.join(ok, u + '-2.json');
  writeFileSync(good, '{}'); writeFileSync(path.join(ok, u + '-0.json'), '{}');
  writeFileSync(path.join(ok, u + '-3.txt'), '{}'); writeFileSync(path.join(bad, u + '-1.json'), '{}');
  writeFileSync(path.join(ok, u + '-4.JSON'), '{}');
  utimesSync(good, 1000, 1000);
  const out = listSessions(root, 'fcc-');
  assert.equal(out.length, 1); assert.equal(out[0].directory, ok);
  assert.equal(out[0].count, 1); assert.equal(out[0].latest, statSync(good).mtimeMs);
});

test('FCC session lookup is newest first, ignores directory links and stays in the workspace',t=>{
  const root=mkdtempSync(path.join(tmpdir(),'minions-sessions-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const other=path.join(root,'other');
  mkdirSync(other);
  const prefix=sessionPrefix(root);
  assert.notEqual(prefix,sessionPrefix(other));
  assert.deepEqual(listSessions(path.join(root,'missing'),prefix),[]);
  const dirs=['123abc','def456','short','empty1'].map(id=>path.join(root,prefix+id));
  for(const dir of dirs) mkdirSync(dir);
  for(const [index,dir] of dirs.slice(0,3).entries()){
    const file=path.join(dir,'123e4567-e89b-12d3-a456-426614174000-1.json');
    writeFileSync(file,'private text');
    utimesSync(file,1000,1000+index);
  }
  symlinkSync(dirs[0],path.join(root,prefix+'linked'),'junction');
  assert.deepEqual(listSessions(root,prefix).map(r=>r.directory),[dirs[1],dirs[0]]);
  assert.deepEqual(listSessions(root,sessionPrefix(other)),[]);
});

const of = (id, mtimeMs) => ({id, mtimeMs});

test('latest chooses highest mtimeMs', () => assert.equal(selectResult([of('a', 1), of('b', 2)], 'latest').id, 'b'));
test('same timestamp tie chooses lexicographically greatest id', () => assert.equal(selectResult([of('a', 5), of('b', 5)], 'latest').id, 'b'));
test('exact ID returns original record', () => {
  const a = of('a', 1), b = of('b', 2);
  assert.equal(selectResult([a, b], 'a'), a);
});
test('missing and empty throw', () => {
  assert.throws(() => selectResult([of('a', 1)], 'z'), Error);
  assert.throws(() => selectResult([], 'latest'), Error);
});
test('ambiguous duplicate selected id throws', () => assert.throws(() => selectResult([of('a', 1), of('a', 2)], 'latest'), Error));
test('invalid nonstring selector throws', () => {
  for (const sel of [null, undefined, 1, {}]) assert.throws(() => selectResult([of('a', 1)], sel), Error);
});
test('never mutates input', () => { const xs = [of('a', 1), of('b', 2)], copy = structuredClone(xs); assert.equal(selectResult(xs, 'latest'), xs[1]); assert.deepEqual(xs, copy); });

test('result selection is exact, including case',()=>{
  assert.throws(()=>selectResult([of('A',1)],'a'));
  assert.throws(()=>selectResult([of('a',1)],'Latest'));
  assert.throws(()=>selectResult([of('a',1),of('a',2)],'a'));
});

test('never substitute an older answer when the newest receipt is inconsistent',t=>{
  const root=mkdtempSync(path.join(tmpdir(),'results-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=mkdtempSync(path.join(root,'mine-'));
  const id='123e4567-e89b-12d3-a456-426614174000';
  saveResults(dir)({delegationId:id,turn:1,answer:'first'});
  const newer=path.join(dir,id+'-2.json');
  writeFileSync(newer,JSON.stringify({delegationId:id,turn:3,answer:'wrong turn'}));
  utimesSync(path.join(dir,id+'-1.json'),100,100);
  assert.throws(()=>readResult(root,'mine-','latest'),/invalid/);
  assert.throws(()=>readResult(root,'other-',id+'-1'),/No saved/);
  assert.equal(readResult(root,'mine-',id+'-1').answer,'first');
});

test('latest-edit breaks ties by ID, reads lazily and leaves the index alone',()=>{
  const records=Object.freeze([of('a',1),of('b',1),of('c',2)]);
  const visited=[];
  const winner={answer:'change',proposedEdit:{file:'a.js'}};
  const result=latestEdit(records,record=>{
    visited.push(record.id);
    if(record.id==='c') return {answer:'review'};
    if(record.id==='b') return winner;
    throw Error('unrelated old receipt');
  });
  assert.equal(result,winner);
  assert.deepEqual(visited,['c','b']);
});

test('latest-edit refuses ambiguity before reading and never skips damaged proposals',()=>{
  let calls=0;
  assert.throws(()=>latestEdit([of('a',1),of('a',2)],()=>{calls++;}),/duplicate/i);
  assert.equal(calls,0);
  for(const proposedEdit of [null,[],false,{}, {file:''},{file:7}]){
    assert.throws(()=>latestEdit([of('a',2),of('b',1)],r=>r.id==='a'
      ? {proposedEdit} : {proposedEdit:{file:'ok'}}),/invalid/i);
  }
  assert.throws(()=>latestEdit([],()=>{}),/no matching/i);
  assert.throws(()=>latestEdit([of('a',1)],()=>({answer:'no change'})),/no matching/i);
});

test('exact file skips reviews', () => {
  const records = [{id:'review',mtimeMs:3},{id:'case',mtimeMs:2},{id:'hit',mtimeMs:1}];
  const hit = {proposedEdit:{file:'src/a.js'}, body:'hit'};
  const read = r => r.id === 'hit' ? hit : r.id === 'review' ? {} : {proposedEdit:{file:'SRC/a.js'}, body:'wrong'};
  assert.equal(latestEdit(records, read, 'src/a.js'), hit);
});
test('read errors propagate', () => {
  const boom = Error('read failed'); assert.throws(() => latestEdit([{id:'a',mtimeMs:1}], () => { throw boom; }), e => e === boom);
});

const edit = { file: 'a.txt', line: 1, before: 'old', after: 'new' };
const recs = [{ id: 'a', directory: 's' }, { id: 'b', directory: 's' }];
test('reads in requested order', () => {
  const seen = [], out = editBundle(recs, ['b', 'a'], r => (seen.push(r.id), {proposedEdit:edit}));
  assert.deepEqual(seen, ['b', 'a']); assert.deepEqual(out, [edit, edit]);
});
test('duplicate and mixed sessions throw before read', () => {
  let reads = 0;
  const read = () => (reads++, {proposedEdit:edit});
  assert.throws(() => editBundle(recs, ['a', 'a'], read));
  assert.throws(() => editBundle([...recs, { id: 'c', directory: 't' }], ['a', 'c'], read));
  assert.equal(reads, 0);
});
test('missing edit', () => assert.throws(() => editBundle(recs, ['a'], () => undefined)));

test('edit export preserves block ranges and omits private receipt fields',()=>{
  const block={...edit,before:'x\ny',endLine:2};
  const read=r=>({answer:'private',proposedEdit:{...(r.id==='a'?edit:block),note:'private'}});
  assert.deepEqual(editBundle(recs,['b','a'],read),[block,edit]);
  for(const input of [[],['a','missing'],['A'],['a',''],[1],Array(33).fill('x')])
    assert.throws(()=>editBundle(recs,input,read));
  assert.throws(()=>editBundle([...recs,recs[0]],['a'],read));
  for(const invalid of [null,{}, {...edit,line:0},{...edit,endLine:null},{...edit,before:42}])
    assert.throws(()=>editBundle(recs,['a'],()=>({proposedEdit:invalid})));
});

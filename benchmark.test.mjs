import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

test('price audit export preserves nested charges and exact catalog keys', async t => {
  const dir = await mkdtemp(join(tmpdir(),'minions-price-audit-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const script = fileURLToPath(new URL('./bench/export-provider-price-audit.mjs',import.meta.url));
  const run = (...args) => spawnSync(process.execPath,[script,...args],{cwd:dir,encoding:'utf8'});
  const cost = {input:0,output:0,tiers:[{tier:{type:'context',size:1000},input:0,output:2}]};
  const raw = JSON.stringify({demo:{models:{'A/B':{tool_call:true,cost},'a/b':{}}},empty:{models:{}}});
  await writeFile(join(dir,'catalog'),raw);
  const pin = createHash('sha256').update(raw).digest('hex');
  const pass = run('--expected-catalog-sha256',pin,'catalog','demo');
  assert.equal(pass.status,0,pass.stderr);
  assert.equal(pass.stdout,JSON.stringify(['demo',[['A/B',true,cost],['a/b',null,null]]])+'\n');
  const precise = '{"input":1e-400,"output":1.00000000000000000001,"tiers":[{"input":1e400,"output":9007199254740993}]}';
  await writeFile(join(dir,'precise'),'{"demo":{"models":{"model":{"tool_call":true,"cost":'+precise+'},"invalid":1e400}}}');
  const preserved = run('--model-key','model','precise','demo');
  assert.equal(preserved.status,0,preserved.stderr);
  assert.equal(preserved.stdout,'["demo",[["model",true,'+precise+']]]\n');
  const invalidRow = run('precise','demo');
  assert.equal(invalidRow.status,1);
  assert.equal(invalidRow.stdout,'');
  const one = run('--model-key','A/B','--expected-catalog-sha256',pin,'catalog','demo');
  assert.equal(one.status,0,one.stderr);
  assert.equal(one.stdout,JSON.stringify(['demo',[['A/B',true,cost]]])+'\n');
  for (const key of ['A/b','toString']) {
    const absent = run('--model-key',key,'catalog','demo');
    assert.equal(absent.status,1);
    assert.equal(absent.stdout,'');
    assert.match(absent.stderr,/Unknown catalog model key/);
  }
  assert.equal(run('catalog','empty').stdout,'["empty",[]]\n');
  for (const args of [['catalog','toString'],['--expected-catalog-sha256','0'.repeat(64),'catalog','demo']]) {
    const fail = run(...args);
    assert.equal(fail.status,1);
    assert.equal(fail.stdout,'');
  }
});

test('airport percentile receipt matches the captured counts and cited rows', async () => {
  const path = 'bench/receipts/airport-percentile-threshold.json';
  const receipt = JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
  const manifest = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
  assert.ok(manifest.files.includes(path));
  const rows = receipt.terminalOutput.split('\n').slice(1);
  assert.deepEqual(receipt.sourceLines, rows.map((text, index) => ({file:'<terminal>', line:index+2, text})));
  const totals = new Map();
  for (const row of rows) {
    const [month, , observations, atOrBelow] = row.split(' ');
    const tally = totals.get(month) ?? {size:0, count:0};
    tally.size += Number(observations);
    tally.count += Number(atOrBelow);
    totals.set(month, tally);
  }
  assert.deepEqual(Object.keys(receipt.expected).sort(), [...totals.keys()].sort());
  for (const [month, {size, count}] of totals) {
    const rank = Math.ceil(95*size/100);
    assert.deepEqual(receipt.expected[month], {rank, atOrBelow:count, above:rank>count});
  }
});

test('Codex transcripts retain a completed worker and an interrupted follow-up',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sidekick-codex-benchmark-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'trace.jsonl');
  const item={id:'item_1',type:'mcp_tool_call',server:'free-sidekick',tool:'delegate'};
  const receipt={delegationId:'worker',turn:1,status:'completed',attempts:[{inputTokens:5,outputTokens:3,usageComplete:true}]};
  const events=[
    {type:'turn.started'},{type:'item.started',item},
    {type:'item.completed',item:{...item,result:{content:[{type:'text',text:JSON.stringify(receipt)}]}}},
    {type:'item.completed',item:{type:'agent_message',text:'verified'}},
    {type:'turn.completed',usage:{input_tokens:30,cached_input_tokens:20,output_tokens:5,reasoning_output_tokens:2}},
    {type:'turn.started'},{type:'item.started',item:{...item,tool:'follow_up'}},{type:'turn.failed'}
  ];
  await writeFile(file,events.map(e=>JSON.stringify(e)).join('\n'));
  const script=fileURLToPath(new URL('./scripts/Summarize-Benchmark.mjs',import.meta.url));
  const [report]=JSON.parse(execFileSync(process.execPath,[script,file],{encoding:'utf8'}));
  const [completed,failed]=report.results;
  assert.equal(completed.answer,'verified');
  assert.equal(completed.cacheReadTokens,20);
  assert.equal(completed.calls.length,1);
  assert.equal(failed.status,'failed');
  assert.equal(failed.answer,null);
  assert.deepEqual(report.workerUsage,{observedTurns:1,outcomes:{completed:1},reportedInputTokens:5,reportedOutputTokens:3,turnsWithIncompleteUsage:0,unmatchedCalls:1});
});

test('confirmed answer reviews are reported per call on both hosts without changing worker usage',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-review-report-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('./scripts/Summarize-Benchmark.mjs',import.meta.url));
  const summarize=async(name,events)=>{
    const file=join(dir,name);
    await writeFile(file,events.map(e=>JSON.stringify(e)).join('\n'));
    return JSON.parse(execFileSync(process.execPath,[script,file],{encoding:'utf8'}))[0];
  };
  const review={delegationId:'worker',turn:1,model:'openai/gpt-oss-120b',taskKind:'terminal',verdict:'accepted'};
  const receipt={delegationId:'worker',turn:1,status:'completed',attempts:[{inputTokens:5,outputTokens:3,usageComplete:true}]};
  const usage={observedTurns:1,outcomes:{completed:1},reportedInputTokens:5,reportedOutputTokens:3,turnsWithIncompleteUsage:0,unmatchedCalls:0};
  const reviewArgs={delegationId:'worker',turn:1,verdict:'accepted'};

  // Claude: delegate, then a confirmed review, a denied review, a malformed success and an interrupted call.
  const use=(id,name,input)=>({type:'assistant',message:{content:[{type:'tool_use',id,name,input}]}});
  const result=(id,content,is_error=false)=>({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,content,is_error}]}});
  const name='mcp__free-sidekick__review_answer';
  const claude=await summarize('claude.jsonl',[
    use('d','mcp__free-sidekick__delegate',{task:'Find the cause'}),result('d',JSON.stringify(receipt)),
    use('r1',name,reviewArgs),result('r1',[{type:'text',text:JSON.stringify(review)}]),
    use('r2',name,reviewArgs),result('r2','Permission to use review_answer was denied.',true),
    use('r3',name,reviewArgs),result('r3','recorded'),
    use('r4',name,reviewArgs),
    {type:'result',subtype:'success',result:'done'}
  ]);
  const [, confirmed, denied, malformed, interrupted]=claude.results[0].calls;
  assert.deepEqual(confirmed.workerReview,review);
  assert.equal(denied.workerError,true);
  assert.equal(denied.workerReview,undefined);
  assert.equal(malformed.workerReview,undefined);
  assert.equal(interrupted.workerReview,undefined);
  assert.deepEqual(claude.workerUsage,usage);

  // Codex: the same sequence as mcp_tool_call items; the interrupted call only starts.
  const item=(id,tool)=>({id,type:'mcp_tool_call',server:'free-sidekick',tool,arguments:tool==='review_answer'?reviewArgs:{task:'Find the cause'}});
  const text=value=>({content:[{type:'text',text:value}]});
  const codex=await summarize('codex.jsonl',[
    {type:'turn.started'},
    {type:'item.started',item:item('d','delegate')},{type:'item.completed',item:{...item('d','delegate'),result:text(JSON.stringify(receipt))}},
    {type:'item.started',item:item('r1','review_answer')},{type:'item.completed',item:{...item('r1','review_answer'),result:text(JSON.stringify(review))}},
    {type:'item.started',item:item('r2','review_answer')},{type:'item.completed',item:{...item('r2','review_answer'),status:'failed',error:{message:'user cancelled MCP tool call'}}},
    {type:'item.started',item:item('r3','review_answer')},{type:'item.completed',item:{...item('r3','review_answer'),result:text('recorded')}},
    {type:'item.started',item:item('r4','review_answer')},
    {type:'item.completed',item:{type:'agent_message',text:'done'}},
    {type:'turn.completed',usage:{input_tokens:10,output_tokens:2}}
  ]);
  const [, codexConfirmed, codexDenied, codexMalformed, codexInterrupted]=codex.results[0].calls;
  assert.deepEqual(codexConfirmed.workerReview,review);
  assert.equal(codexDenied.workerError,true);
  assert.equal(codexDenied.workerReview,undefined);
  assert.equal(codexMalformed.workerReview,undefined);
  assert.equal(codexInterrupted.workerReview,undefined);
  assert.deepEqual(codex.workerUsage,usage);
});

test('Claude parent tool traffic pairs UTF-8 payloads and marks uncertain totals',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-parent-bytes-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const call=(id,input)=>({type:'assistant',message:{content:[{type:'tool_use',id,name:'Read',input}]}});
  const reply=(id,content)=>({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,content}]}});
  const end={type:'result',subtype:'success'};
  const input={file:'private-🌱.log'};
  const first=call('a',input);
  const returned=reply('a',[{type:'text',text:'é'},{type:'text',text:'東'}]);
  const trace=[first,returned,first,returned,call('second',{}),reply('second','ok'),
    {...call('child',{x:42}),parent_tool_use_id:'parent'},
    {...reply('child','child output'),parent_tool_use_id:'parent'},end,
    end,call('b',{}),reply('b',[{type:'image',source:{data:'fake'}}]),end,
    call('c',{}),end,reply('orphan','x'),end,
    call('d',{x:'a'}),call('d',{x:'b'}),reply('d','ok'),end,
    call('e',{}),reply('e','a'),reply('e','b'),end,
    call('partial',{}),reply('partial','ok')];
  const file=join(dir,'trace.jsonl');
  await writeFile(file,trace.map(e=>JSON.stringify(e)).join('\n'));
  const script=fileURLToPath(new URL('./scripts/Summarize-Benchmark.mjs',import.meta.url));
  const output=execFileSync(process.execPath,[script,'--allow-partial',file],{encoding:'utf8'});
  assert.ok(!output.includes(input.file));
  const [{results}]=JSON.parse(output);
  const [measured,empty,...incomplete]=results.map(r=>r.parentToolTraffic);
  assert.deepEqual(results[0].calls.map(call=>call.insideChild),[false,false,true]);
  const argumentBytes=Buffer.byteLength(JSON.stringify(input))+2;
  assert.deepEqual(measured,{argumentBytes,resultTextBytes:7,maxResultTextBytes:5,totalBytes:argumentBytes+7,complete:true});
  assert.deepEqual(empty,{argumentBytes:0,resultTextBytes:0,maxResultTextBytes:0,totalBytes:0,complete:true});
  assert.deepEqual(incomplete.map(result=>result.incompleteReasons),[
    ['non_text_result'],['call_without_result'],['result_without_call'],
    ['conflicting_call'],['conflicting_result'],['unfinished_turn']
  ]);
  for(const result of incomplete){
    assert.equal(result.complete,false);
    assert.equal(result.totalBytes,null);
    assert.equal(result.maxResultTextBytes,null);
  }
});

test('Codex item traffic counts recorded command and MCP fields once per turn',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-codex-bytes-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const start={type:'turn.started'},end={type:'turn.completed'};
  const cmd={id:'shell',type:'command_execution',command:'echo 東',aggregated_output:'é\n',exit_code:0,status:'completed'};
  const mcp={id:'lookup',type:'mcp_tool_call',server:'test',tool:'find',arguments:{q:'東'},result:{content:[{type:'text',text:'é'}],structured_content:null},status:'completed'};
  const done=item=>({type:'item.completed',item}),begin=item=>({type:'item.started',item});
  const records=[start,begin({...cmd,aggregated_output:'',status:'in_progress'}),done(cmd),done(cmd),done(mcp),begin(mcp),done(mcp),end,
    start,done({...mcp,result:null,error:{message:'missing'},status:'failed'}),end,
    start,end,start,done({...mcp,result:{content:mcp.result.content,structured_content:{extra:1}}}),end,
    start,begin(cmd),end,start,done({id:'web',type:'web_search',query:'q'}),end,
    start,done(cmd),done({...cmd,aggregated_output:'different'}),end,
    start,done(cmd),{type:'turn.failed'},start,done(cmd)];
  const file=join(dir,'trace.jsonl');
  await writeFile(file,records.map(e=>JSON.stringify(e)).join('\n'));
  const script=fileURLToPath(new URL('./scripts/Summarize-Benchmark.mjs',import.meta.url));
  const [{results}]=JSON.parse(execFileSync(process.execPath,[script,'--allow-partial',file],{encoding:'utf8'}));
  const [both,error,empty,structured,...unmeasured]=results.map(r=>r.codexItemTraffic);
  assert.deepEqual(results[0].calls.map(call=>call.tool),['command_execution','mcp__test__find']);
  assert.equal(results[1].calls.length,1); // same item ID in a new turn
  const mcpBytes=Buffer.byteLength(JSON.stringify(mcp.arguments));
  const args=mcpBytes+Buffer.byteLength(cmd.command);
  assert.deepEqual(both,{argumentBytes:args,resultTextBytes:5,maxResultTextBytes:3,totalBytes:args+5,complete:true});
  assert.deepEqual(error,{argumentBytes:mcpBytes,resultTextBytes:7,maxResultTextBytes:7,totalBytes:mcpBytes+7,complete:true});
  assert.equal(empty.maxResultTextBytes,0);
  assert.equal(structured.resultTextBytes,2);
  assert.equal(unmeasured[0].argumentBytes,Buffer.byteLength(cmd.command));
  for(const row of [structured,...unmeasured]){
    assert.equal(row.complete,false);
    assert.equal(row.totalBytes,null);
    assert.equal(row.maxResultTextBytes,null);
  }
});

test('benchmark totals count attempts once across polls, replays and follow-ups',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sidekick-benchmark-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'trace.jsonl');
  const events=[];
  function exchange(tool,receipt) {
    const id=String(events.length);
    events.push({type:'assistant',message:{content:[{type:'tool_use',id,name:'mcp__free-sidekick__'+tool}]}});
    events.push({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,content:JSON.stringify(receipt)}]}});
  }
  const handle={delegationId:'worker',turn:1};
  const first={...handle,status:'running',attempts:[{reason:'rate_limited',inputTokens:8,outputTokens:3,usageComplete:true}]};
  exchange('spawn',first);
  exchange('wait_many',{workers:[first]});
  const proposedEdit={file:'retry.cjs',line:4,before:'  return old();',after:'  return fixed();'};
  exchange('wait',{...handle,status:'completed',attemptCount:2,proposedEdit});
  events.push({type:'result',subtype:'success'});
  exchange('wait',{...handle,status:'completed',attempts:[...first.attempts,{inputTokens:5,outputTokens:2,usageComplete:true}]});
  exchange('follow_up',{...handle,turn:2,status:'cancelled',attempts:[{inputTokens:4,outputTokens:1,usageComplete:false}]});
  exchange('delegate',{delegationId:'compact-only',turn:1,status:'completed',attemptCount:1});
  exchange('wait_many',{workers:[first,{delegationId:'exhausted',turn:1,status:'native_fallback',attempts:[]}]});
  exchange('delegate',{});
  events.push({type:'result',subtype:'success'});
  await writeFile(file,events.map(event=>JSON.stringify(event)).join('\n'));
  const script=fileURLToPath(new URL('./scripts/Summarize-Benchmark.mjs',import.meta.url));
  const [report]=JSON.parse(execFileSync(process.execPath,[script,file],{encoding:'utf8'}));
  assert.deepEqual(report.results[0].calls.at(-1).workerReceipts[0].proposedEdit,proposedEdit);
  assert.deepEqual(report.workerUsage,{observedTurns:4,outcomes:{completed:2,cancelled:1,native_fallback:1},reportedInputTokens:17,reportedOutputTokens:6,turnsWithIncompleteUsage:2,unmatchedCalls:1});
});

test('partial Codex report recovers compact receipts only for matching finished worker turns',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sidekick-partial-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'trace.jsonl'),history=join(dir,'history.ndjson');
  const receipt={delegationId:'known',turn:2,status:'completed',attemptCount:1};
  const item={id:'item_1',type:'mcp_tool_call',server:'free-sidekick',tool:'wait',result:{content:[{type:'text',text:JSON.stringify(receipt)}]}};
  const events=[{type:'turn.started'},{type:'item.completed',item},{type:'item.started',item:{...item,id:'pending',tool:'delegate'}}];
  await writeFile(file,events.map(e=>JSON.stringify(e)).join('\n'));
  const row={delegationId:'known',turn:2,model:'fixture',inputTokens:13,outputTokens:7,usageComplete:true};
  await writeFile(history,[row,{...row,turn:1},{...row,delegationId:'other'},{...row,kind:'answer_review'}].map(e=>JSON.stringify(e)).join('\n'));
  const script=fileURLToPath(new URL('./scripts/Summarize-Benchmark.mjs',import.meta.url));
  const [report]=JSON.parse(execFileSync(process.execPath,[script,'--allow-partial','--worker-history',history,file],{encoding:'utf8'}));
  assert.equal(report.results[0].status,'incomplete');
  assert.equal(report.results[0].answer,null);
  assert.equal(report.results[0].inputTokens,null);
  assert.deepEqual(report.workerUsage,{observedTurns:1,outcomes:{completed:1},reportedInputTokens:13,reportedOutputTokens:7,turnsWithIncompleteUsage:0,unmatchedCalls:1});
});

test('paired log scores use the selected ticket even if the explanation names another', async () => {
  const {selectedTicket} = await import('./bench/paired-log-score.mjs');
  for (const first of ['1234abcd', '`1234abcd`', '**1234abcd**']) {
    assert.equal(selectedTicket('\n' + first + '\r\nSee <terminal>:45, then deadbeef.'), '1234abcd');
  }
  assert.equal(selectedTicket('deadbeef\nThe source also mentions 1234abcd.'), 'deadbeef');
  for (const answer of ['deadbeef 1234abcd', 'Ticket list:\n1234abcd', '**1234abcd', undefined]) {
    assert.equal(selectedTicket(answer), null);
  }
});
test('fixed request trace grades the cause and supporting lines independently', async () => {
  const {score} = await import('./bench/request-trace-score.mjs');
  const rows = (await readFile(new URL('./bench/fixtures/request-trace.txt', import.meta.url), 'utf8')).split(/\r?\n/);
  const cause = 'auth_upstream_timeout';
  assert.match(rows[7], /request=7f3a cause=auth_upstream_timeout /);
  assert.match(rows[8], /request=7f3a response=504/);
  assert.match(rows[6], /request=7f3a calling=auth$/);
  // Line 8 is required; the auth call on line 7 and the 504 on line 9 are accepted as causal context.
  for (const lines of [[8], [8, 9], [7, 8], [7, 8, 9]]) {
    assert.deepEqual(score({cause, lines}), {answerCorrect: true, citationsCorrect: true, passed: true}, String(lines));
  }
  // Context alone is not proof, and unrelated lines (other requests or the misleading db pool wait) fail.
  for (const lines of [[7], [7, 9], [5], [5, 8], [6, 8], [7, 8, 10], [1, 8], [9], [], '8']) {
    assert.deepEqual(score({cause, lines}), {answerCorrect: true, citationsCorrect: false, passed: false});
  }
  assert.deepEqual(score({cause: 'db_pool_exhausted', lines: [8]}), {answerCorrect: false, citationsCorrect: true, passed: false});
});

test('vision controls share dimensions and encode the challenge only in image pixels', async () => {
  const {visionPng, WIDTH, HEIGHT}=await import('./bench/vision-fixture.mjs');
  const {inflateSync}=await import('node:zlib');
  // An independent bitwise CRC-32 (no zlib.crc32, which needs Node 22.2), pinned to published check values:
  // the standard '123456789' vector and the fixed CRC of every PNG IEND chunk.
  function crc32(bytes) {
    let c=0xffffffff;
    for(const byte of bytes) {
      c^=byte;
      for(let k=0;k<8;k++) c=c&1?(c>>>1)^0xedb88320:c>>>1;
    }
    return (c^0xffffffff)>>>0;
  }
  assert.equal(crc32(Buffer.from('123456789')),0xcbf43926);
  assert.equal(crc32(Buffer.from('IEND')),0xae426082);
  function raster(code) {
    const png=visionPng(code);
    const chunks=[];
    let raw;
    for(let offset=8;offset<png.length;) {
      const size=png.readUInt32BE(offset);
      const type=png.toString('ascii',offset+4,offset+8);
      const data=png.subarray(offset+8,offset+8+size);
      chunks.push(type);
      assert.equal(crc32(png.subarray(offset+4,offset+8+size)),png.readUInt32BE(offset+8+size));
      if(type==='IHDR') assert.deepEqual([data.readUInt32BE(0),data.readUInt32BE(4)],[WIDTH,HEIGHT]);
      if(type==='IDAT') raw=inflateSync(data);
      if(type==='IEND') assert.equal(png.readUInt32BE(offset+8+size),0xae426082);
      offset+=12+size;
    }
    assert.deepEqual(chunks,['IHDR','IDAT','IEND']);
    assert.equal(raw.length,(WIDTH+1)*HEIGHT);
    return raw;
  }
  const blank=raster('');
  assert.ok(blank.every((v,i)=>v===(i%(WIDTH+1)===0?0:255)));
  assert.notDeepEqual(raster('080808'),blank);
  assert.notDeepEqual(raster('808080'),raster('080808'));
});

test('paired capture scoring includes lookup failures and raw replay in parent traffic', async t => {
  const {receipt} = await import('./bin/capture-output.mjs');
  const {compareCapture} = await import('./bench/compare-capture.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'minions-capture-pair-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const trace = await readFile(new URL('./bench/fixtures/request-trace.txt', import.meta.url), 'utf8');
  const raw = trace.trimEnd() + '\n' + 'INFO health probe succeeded\n'.repeat(900);
  const id = '2026-11-28T10-15-02-117Z-3f9a1c2b7d4e';
  const path = 'minions-captures/' + id + '.stdout';
  const text = receipt({out: Buffer.byteLength(raw), err: 0, stdoutPath: path});
  function exchange(id, name, input, content, is_error = false) {
    return [
      {type:'assistant', message:{content:[{type:'tool_use', id, name, input}]}},
      {type:'user', message:{content:[{type:'tool_result', tool_use_id:id, content, is_error}]}}
    ];
  }
  const original = exchange('1', 'Bash', {command:'cat request-trace.txt'}, raw);
  const captured = exchange('1', 'Bash', {command:'cat request-trace.txt'}, text);
  const failure = 'Path does not exist';
  const evidence = '8:' + raw.split(/\r?\n/)[7];
  const lookup = [
    ...captured, ...captured,
    ...exchange('2', 'Grep', {path:'missing.stdout', pattern:'7f3a'}, failure, true),
    ...exchange('3', 'Grep', {path, pattern:'7f3a'}, evidence),
    ...original.map(event => ({...event, parent_tool_use_id:'child'}))
  ];
  const replay = exchange('4', 'Bash', {command:'free-sidekick captures raw ' + id + ' stdout'}, raw);
  const end = {type:'result', subtype:'success', result:JSON.stringify({cause:'auth_upstream_timeout', lines:[8]})};
  const script = fileURLToPath(new URL('./scripts/Summarize-Benchmark.mjs', import.meta.url));
  const files = [];
  for (const events of [original, lookup, [...lookup, ...replay]]) {
    const file = join(dir, files.length + '.jsonl');
    await writeFile(file, [...events, end].map(e => JSON.stringify(e)).join('\n'));
    files.push(file);
  }
  const [baseline, searched, replayed] = JSON.parse(execFileSync(process.execPath, [script, ...files], {encoding:'utf8'}));
  const normal = compareCapture([baseline, searched]);
  const extra = Buffer.byteLength(text + failure + evidence);
  assert.equal(normal.bothPassed, true);
  assert.equal(normal.baselineMinusCapture.toolResultTextBytes, Buffer.byteLength(raw) - extra);
  assert.equal(normal.baselineMinusCapture.reportedInputTokens, null);
  const afterReplay = compareCapture([baseline, replayed]);
  assert.equal(afterReplay.baselineMinusCapture.toolResultTextBytes, -extra);
  assert.ok(afterReplay.baselineMinusCapture.toolTrafficBytes < -extra);
  searched.results[0].parentToolTraffic.complete = false;
  searched.results[0].answer = '{"cause":"auth_upstream_timeout","lines":[5]}';
  const uncertain = compareCapture([baseline, searched]);
  assert.equal(uncertain.bothPassed, false);
  assert.equal(uncertain.baselineMinusCapture.toolResultTextBytes, null);
});

test('three-arm capture comparison reports pairwise deltas, joint quality and observed worker calls', async () => {
  const {compareCapture} = await import('./bench/compare-capture.mjs');
  const passing = JSON.stringify({cause:'auth_upstream_timeout', lines:[8]});
  const turn = ({resultTextBytes, totalBytes, inputTokens, calls, answer = passing}) => ({
    status:'success', answer, inputTokens, outputTokens:5, cacheReadTokens:7, cacheCreationTokens:2,
    parentToolTraffic:{complete:true, argumentBytes:totalBytes - resultTextBytes, resultTextBytes, totalBytes},
    ...(calls === undefined ? {} : {calls})
  });
  const arm = options => ({results:[turn(options)]});
  const ordinary = arm({resultTextBytes:1000, totalBytes:1100, inputTokens:50, calls:[{tool:'Bash'}]});
  const local = arm({resultTextBytes:100, totalBytes:150, inputTokens:40, calls:[{tool:'Bash'}, {tool:'Grep'}]});
  // An observed delegate call counts even when no worker receipt was attached to it.
  const delegated = {tool:'mcp__free-sidekick__delegate'};
  const enabled = arm({resultTextBytes:30, totalBytes:60, inputTokens:null, calls:[{tool:'Bash'}, delegated]});

  const result = compareCapture([ordinary, local, enabled]);
  assert.deepEqual([result.ordinaryMinusLocal.toolResultTextBytes, result.localMinusEnabled.toolResultTextBytes,
    result.ordinaryMinusEnabled.toolResultTextBytes], [900, 70, 970]);
  assert.deepEqual([result.ordinaryMinusLocal.toolTrafficBytes, result.localMinusEnabled.toolTrafficBytes,
    result.ordinaryMinusEnabled.toolTrafficBytes], [950, 90, 1040]);
  // A missing metric in any arm stays null in every delta that uses it, never zero.
  assert.equal(result.ordinaryMinusLocal.reportedInputTokens, 10);
  assert.equal(result.localMinusEnabled.reportedInputTokens, null);
  assert.equal(result.ordinaryMinusEnabled.reportedInputTokens, null);
  assert.equal(result.ordinaryMinusEnabled.reportedOutputTokens, 0);
  assert.equal(result.allPassed, true);
  assert.equal(result.enabled.workerCallObserved, true);

  // Calls recorded and empty: no worker call was observed.
  const noCalls = arm({resultTextBytes:30, totalBytes:60, inputTokens:30, calls:[]});
  assert.equal(compareCapture([ordinary, local, noCalls]).enabled.workerCallObserved, false);
  // Calls not recorded: unknown, not false.
  const unrecorded = arm({resultTextBytes:30, totalBytes:60, inputTokens:30});
  assert.equal(compareCapture([ordinary, local, unrecorded]).enabled.workerCallObserved, null);

  // One failing arm makes the joint verdict false.
  const wrong = arm({resultTextBytes:30, totalBytes:60, inputTokens:30, calls:[delegated],
    answer:JSON.stringify({cause:'auth_upstream_timeout', lines:[5]})});
  assert.equal(compareCapture([ordinary, local, wrong]).allPassed, false);
});

test('Codex paired usage counts uncached input per turn and preserves missing usage', async () => {
  const {compareCapture} = await import('./bench/compare-capture.mjs');
  const turn = (inputTokens, cacheReadTokens) => ({
    status:'success', inputTokens, cacheReadTokens, outputTokens:3,
    codexItemTraffic:{complete:true, resultTextBytes:0, totalBytes:0}
  });
  const baseline = {results:[turn(20, 8), turn(9, 2)]};
  const candidate = {results:[turn(16, 12)]};
  const result = compareCapture([baseline, candidate]);
  assert.equal(result.baseline.uncachedInputTokens, 19);
  assert.equal(result.baselineMinusCapture.uncachedInputTokens, 15);
  assert.equal(result.baselineMinusCapture.reportedOutputTokens, 3);
  for (const incomplete of [turn(16, null), turn(null, 2), turn(3, 7)]) {
    candidate.results = [turn(50, 0), incomplete];
    assert.equal(compareCapture([baseline, candidate]).baselineMinusCapture.uncachedInputTokens, null);
  }
});

test('matched-run fixtures keep the evidence where the scorer expects it, and cited lines are scored after any offset', async () => {
  const {fixtureNames, lineOffset, paddedTrace} = await import('./bench/fixtures/padded-trace.mjs');
  const {order, scoreAt} = await import('./bench/matched-direct-vs-minions.mjs');
  const original = (await readFile(new URL('./bench/fixtures/request-trace.txt', import.meta.url), 'utf8')).trimEnd().split('\n');
  assert.deepEqual(fixtureNames, ['small', 'large', 'late']);
  for (const name of fixtureNames) {
    const text = paddedTrace(name);
    assert.equal(text, paddedTrace(name), name + ' is deterministic');
    const lines = text.trimEnd().split('\n');
    const offset = lineOffset[name];
    // The ten original lines sit at the offset, so the scorer's line 8 is the real cause line.
    assert.deepEqual(lines.slice(offset, offset + 10), original, name);
    assert.match(lines[offset + 7], /^ERROR request=7f3a cause=auth_upstream_timeout /);
    // Request 7f3a and its cause appear nowhere in the padding.
    const mentions = lines.flatMap((line, index) => /7f3a|auth_upstream_timeout/.test(line) ? [index + 1 - offset] : []);
    assert.deepEqual(mentions, [4, 5, 6, 7, 8, 9], name);
  }
  assert.equal(paddedTrace('large').trimEnd().split('\n').length, 6010);
  assert.equal(paddedTrace('late').length, paddedTrace('large').length);

  const answer = lines => ({cause: 'auth_upstream_timeout', lines});
  assert.equal(scoreAt(answer([7, 8, 9]), 'small').passed, true);
  assert.equal(scoreAt(answer([6007, 6008, 6009]), 'late').passed, true);
  assert.equal(scoreAt(answer([6008]), 'late').passed, true);
  // Line 4 (request accepted) and 6004 are not causal context; unshifted lines do not match the late fixture.
  assert.equal(scoreAt(answer([4, 7, 8, 9]), 'small').passed, false);
  assert.equal(scoreAt(answer([6004, 6007, 6008, 6009]), 'late').passed, false);
  assert.equal(scoreAt(answer([7, 8, 9]), 'late').passed, false);
  assert.equal(scoreAt({cause: 'db_pool_exhausted', lines: [6008]}, 'late').passed, false);
  assert.equal(scoreAt(undefined, 'late').passed, false);

  // Three repeats give every arm every position once.
  const positions = {};
  for (let repeat = 0; repeat < 3; repeat++) order(repeat).forEach((arm, position) => { (positions[arm] ??= new Set()).add(position); });
  for (const arm of ['direct', 'neutral', 'explicit']) assert.equal(positions[arm].size, 3, arm);
});

test('usage compare requires matching worker history to price a compact receipt', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'minions-compact-usage-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const files = ['baseline.jsonl', 'minions.jsonl'].map(name => join(dir, name));
  const history = join(dir, 'history.ndjson');
  const bin = fileURLToPath(new URL('./bin/free-sidekick.mjs', import.meta.url));
  const receipt = {delegationId:'job', turn:2, status:'completed', attemptCount:2, served:{provider:'fixture-provider', model:'fixture'}};
  const item = {id:'worker', type:'mcp_tool_call', server:'free-sidekick', tool:'wait', arguments:{delegationId:'job', turn:2},
    result:{content:[{type:'text', text:JSON.stringify(receipt)}]}};
  for (const [index, file] of files.entries()) {
    const events = [{type:'turn.started'}];
    if (index) events.push({type:'item.completed', item});
    events.push({type:'turn.completed', usage:{input_tokens:index ? 50 : 100, cached_input_tokens:0, output_tokens:0}});
    await writeFile(file, events.map(event => JSON.stringify(event)).join('\n'));
  }
  const compare = (...args) => JSON.parse(execFileSync(process.execPath, [bin, 'usage', 'compare', ...files, ...args],
    {encoding:'utf8', stdio:['ignore','pipe','pipe']}));
  const row = {delegationId:'job', turn:2, platform:'fixture-provider', model:'fixture', inputTokens:40, outputTokens:20, usageComplete:true};
  const metric = 'baselineMinusMinionsCacheInclusivePercent';
  assert.equal(compare()[metric], null);
  assert.throws(() => compare('--worker-history', history), /ENOENT/);
  const first = {...row, platform:'other-provider', model:'fallback-predecessor', inputTokens:3, outputTokens:2};
  const writeHistory = last => writeFile(history, [first,last].map(value => JSON.stringify(value)).join('\n'));
  for (const unrelated of [{...row, delegationId:'other'}, {...row, turn:1}, {...row, model:'other'}, {...row, platform:'other'}]) {
    await writeHistory(unrelated);
    assert.equal(compare('--worker-history', history)[metric], null);
  }
  await writeHistory(row);
  assert.equal(compare('--worker-history', history)[metric], -15);
  const events = (await readFile(files[1], 'utf8')).split('\n').map(line => JSON.parse(line));
  for (const [last, expected] of [[row,-15], [{...row,model:'other'},null], [{...row,platform:'other'},null]]) {
    events[1].item.result.content[0].text = JSON.stringify({...receipt, attempts:[first,last]});
    await writeFile(files[1], events.map(event => JSON.stringify(event)).join('\n'));
    assert.equal(compare()[metric], expected);
  }
});

test('usage compare reads raw Claude and Codex transcripts with the paired-summary accounting',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-direct-compare-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const bin=fileURLToPath(new URL('./bin/free-sidekick.mjs',import.meta.url));
  const summarize=fileURLToPath(new URL('./scripts/Summarize-Benchmark.mjs',import.meta.url));
  const files=['baseline.jsonl','minions.jsonl'].map(name=>join(dir,name));
  const pair=join(dir,'paired.json');
  const history=join(dir,'observations.ndjson');
  await writeFile(history,'');
  const run=(...args)=>execFileSync(process.execPath,args,{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  const compare=(...args)=>run(bin,'usage','compare',...args);
  for(const host of ['claude','codex']) {
    for(const [index,file] of files.entries()) {
      const usage={input_tokens:100-index*40,output_tokens:5};
      const events=host==='claude'
        ? [{type:'user',message:{content:'inspect log'}},{type:'result',subtype:'success',result:'done',
           usage:{...usage,cache_creation_input_tokens:0,cache_read_input_tokens:0}}]
        : [{type:'turn.started'},{type:'item.completed',item:{type:'agent_message',text:'done'}},
           {type:'turn.completed',usage:{...usage,cached_input_tokens:20}}];
      await writeFile(file,events.map(event=>JSON.stringify(event)).join('\n'));
    }
    await writeFile(pair,run(summarize,...files,'--worker-history',history));
    const raw=compare(...files,'--worker-history',history);
    assert.equal(raw,compare(pair));
    assert.equal(JSON.parse(raw).baselineMinusMinionsReportedTokens,40);
    for (const [index, file] of files.entries()) {
      const source = (await readFile(file, 'utf8')).replaceAll('\n', '\r\n');
      const bytes = Buffer.from('\ufeff' + source, 'utf16le');
      await writeFile(file, index ? bytes.swap16() : bytes);
    }
    await writeFile(history, Buffer.from('\ufeff{"kind":"review"}', 'utf16le'));
    assert.equal(compare(...files, '--worker-history', history), raw);
    if(host==='claude') assert.equal(compare(...files,'--require-prompt-match'),raw);
    else assert.throws(()=>compare(...files,'--require-prompt-match'),/Prompt match requires/);
  }
  assert.throws(()=>compare(pair,'--worker-history',history),/Use usage compare/);
  assert.throws(()=>compare(...files,'--worker-history'),/Supply one file/);
});

test('usage compare reports a signed worker-inclusive difference and preserves unknowns', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'minions-usage-pair-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = join(dir, 'pair.json');
  const bin = fileURLToPath(new URL('./bin/free-sidekick.mjs', import.meta.url));
  const read = (...flags) => JSON.parse(execFileSync(process.execPath, [bin,'usage','compare',file,...flags], {encoding:'utf8',stdio:['ignore','pipe','pipe']}));
  const report = (inputTokens, calls, workerUsage) => ({
    initialUserTextSha256:'a'.repeat(64), workerUsage,
    results:[{status:'success',inputTokens,outputTokens:2,calls,
      parentToolTraffic:{complete:true,resultTextBytes:0,totalBytes:0}}]
  });
  const empty = {observedTurns:0,unmatchedCalls:0,turnsWithIncompleteUsage:0,reportedInputTokens:0,reportedOutputTokens:0};
  const baseline = report(10, [], empty);
  const minions = report(8, [{tool:'mcp__free-sidekick__delegate',workerReceipts:[{delegationId:'d',turn:1}]}],
    {...empty,observedTurns:1,reportedInputTokens:5,reportedOutputTokens:1});
  Object.assign(baseline.results[0].parentToolTraffic,{resultTextBytes:100,maxResultTextBytes:50,totalBytes:100});
  Object.assign(minions.results[0].parentToolTraffic,{resultTextBytes:80,maxResultTextBytes:80,totalBytes:80});
  await writeFile(file, JSON.stringify([baseline,minions]));
  const pair = read();
  assert.deepEqual([pair.baseline.toolResultTextBytes,pair.minions.toolResultTextBytes,pair.baselineMinusMinionsToolResultTextBytes],[100,80,20]);
  assert.deepEqual([pair.baseline.maxToolResultTextBytes,pair.minions.maxToolResultTextBytes,pair.baselineMinusMinionsMaxToolResultTextBytes],[50,80,-30]);
  const codexTurn = {...minions.results[0], codexItemTraffic:minions.results[0].parentToolTraffic};
  delete codexTurn.parentToolTraffic;
  for (const [results, message] of [
    [[codexTurn], /Compare runs from the same host/],
    [[minions.results[0], codexTurn], /mixed host traffic fields/],
    [[{...codexTurn, parentToolTraffic:baseline.results[0].parentToolTraffic}], /mixed host traffic fields/]
  ]) {
    await writeFile(file, JSON.stringify([baseline, {...minions, results}]));
    assert.throws(read, error => error.status === 1 && error.stdout === '' && message.test(error.stderr));
  }
  const withBom = '\uFEFF' + JSON.stringify([baseline,minions]);
  for (const bytes of [Buffer.from(withBom), Buffer.from(withBom,'utf16le'), Buffer.from(withBom,'utf16le').swap16()]) {
    await writeFile(file, bytes);
    assert.deepEqual(read(), pair);
  }
  assert.equal(pair.initialUserTextMatch,true);
  assert.deepEqual(read('--require-prompt-match'), pair);
  assert.deepEqual([pair.baseline.combinedReportedTokens,pair.minions.combinedReportedTokens,pair.baselineMinusMinionsReportedTokens],[12,16,-4]);
  assert.equal(pair.baselineMinusMinionsCacheInclusiveTokens,null);
  assert.equal(pair.baselineMinusMinionsReportedPercent,100 * -4 / 12);
  assert.equal(pair.baselineMinusMinionsCacheInclusivePercent,null);
  assert.equal(pair.baselineMinusMinionsHostCacheInclusivePercent,null);
  assert.deepEqual(pair.baseline.workerTokenBreakdown,{input:0,output:0,total:0});
  assert.deepEqual(pair.minions.workerTokenBreakdown,{input:5,output:1,total:6});
  delete minions.results[0].parentToolTraffic.maxResultTextBytes;
  delete minions.results[0].inputTokens;
  await writeFile(file, JSON.stringify([baseline,minions]));
  const missingHost = read();
  assert.equal(missingHost.baselineMinusMinionsReportedTokens,null);
  assert.equal(missingHost.baselineMinusMinionsMaxToolResultTextBytes,null);
  assert.equal(missingHost.baselineMinusMinionsToolResultTextBytes,20);
  assert.deepEqual(missingHost.minions.workerTokenBreakdown,pair.minions.workerTokenBreakdown);
  minions.results[0].inputTokens=8;
  Object.assign(baseline.results[0],{cacheReadTokens:15,cacheCreationTokens:5});
  Object.assign(minions.results[0],{cacheReadTokens:1,cacheCreationTokens:1});
  await writeFile(file, JSON.stringify([baseline,minions]));
  const cached = read();
  assert.deepEqual([cached.baseline.combinedCacheInclusiveTokens,cached.minions.combinedCacheInclusiveTokens,
    cached.baselineMinusMinionsCacheInclusiveTokens,cached.baselineMinusMinionsReportedTokens],[32,18,14,-4]);
  assert.equal(cached.baselineMinusMinionsCacheInclusivePercent,43.75);
  const workerCall = minions.results[0].calls[0];
  const originalReceipts = workerCall.workerReceipts;
  for (const malformed of [[{}], [null], [{turn:1}], [{delegationId:' ', legacyCallId:0}]]) {
    workerCall.workerReceipts = malformed;
    await writeFile(file, JSON.stringify([baseline,minions]));
    const incomplete = read();
    assert.equal(incomplete.minions.workerTokenBreakdown,null);
    assert.equal(incomplete.baselineMinusMinionsCacheInclusivePercent,null);
    assert.equal(incomplete.minions.reportedInputTokens,8);
    assert.equal(incomplete.minions.hostCacheInclusiveTokens,12);
    assert.equal(incomplete.baselineMinusMinionsHostCacheInclusiveTokens,20);
    assert.equal(incomplete.baselineMinusMinionsHostCacheInclusivePercent,62.5);
  }
  workerCall.workerReceipts = [{legacyCallId:'original-tool-call',turn:null}];
  await writeFile(file, JSON.stringify([baseline,minions]));
  assert.deepEqual(read(),cached);
  workerCall.workerReceipts = originalReceipts;
  const zero = report(0,[],empty);
  Object.assign(zero.results[0],{outputTokens:0,cacheReadTokens:0,cacheCreationTokens:0});
  await writeFile(file, JSON.stringify([zero,minions]));
  const zeroPair = read();
  assert.equal(zeroPair.baselineMinusMinionsCacheInclusiveTokens,-18);
  assert.equal(zeroPair.baselineMinusMinionsReportedPercent,null);
  assert.equal(zeroPair.baselineMinusMinionsCacheInclusivePercent,null);
  assert.equal(zeroPair.baselineMinusMinionsHostCacheInclusivePercent,null);
  for (const arm of [baseline,minions]) {
    arm.results[0].codexItemTraffic = arm.results[0].parentToolTraffic;
    delete arm.results[0].parentToolTraffic;
    arm.results[0].cacheReadTokens = 5;
    delete arm.results[0].cacheCreationTokens;
  }
  await writeFile(file, JSON.stringify([baseline,minions]));
  assert.equal(read().baselineMinusMinionsCacheInclusiveTokens,-4);
  delete minions.initialUserTextSha256;
  minions.workerUsage.turnsWithIncompleteUsage=1;
  await writeFile(file, JSON.stringify([baseline,minions]));
  assert.equal(read().baselineMinusMinionsReportedTokens,null);
  assert.equal(read().initialUserTextMatch,null);
  assert.equal(read().baselineMinusMinionsHostCacheInclusiveTokens,2);
  assert.throws(() => read('--require-prompt-match'), /initial user text digest in both summaries/);
  assert.equal(read().minions.workerTokenBreakdown,null);
  minions.initialUserTextSha256='b'.repeat(64);
  await writeFile(file, JSON.stringify([baseline,minions]));
  assert.throws(read,/Initial user text differs/);
  assert.throws(() => read('--require-prompt-match'), /Initial user text differs/);
});

test('recorded audit sample answers identify the only shard below the global cutoff', async () => {
  const {sampleProbeFixture} = await import('./probe-fixture.mjs');
  const receipt = JSON.parse(await readFile(new URL('./bench/receipts/sample-cutoff-groq.json',import.meta.url),'utf8'));
  assert.deepEqual(receipt.runs.map(run => run.fixtureSeed), ['0','5']);
  for (const run of receipt.runs) {
    const fixture = sampleProbeFixture(run.fixtureSeed);
    assert.equal(receipt.task, fixture.task);
    assert.equal(run.terminalOutput, fixture.terminalOutput);
    const shards = run.terminalOutput.split('\n').map(line => JSON.parse(line));
    const ordered = shards.flatMap(shard => shard.ranks).sort((a,b) => a-b);
    const unresolved = shards.filter(shard =>
      shard.ranks.length === shard.requested && Math.max(...shard.ranks) < ordered[3]);
    assert.equal(run.cutoff, ordered[3]);
    assert.deepEqual(unresolved.map(shard => shard.shardId), [run.expectedShardId]);
    assert.equal(run.answer.trim(), run.expectedShardId);
    assert.equal(run.verdict, 'accepted');
    assert.equal(run.attempts.length, 1);
    const [attempt] = run.attempts;
    assert.deepEqual(run.served, {provider:attempt.platform,model:attempt.model});
    assert.deepEqual(attempt.tools, ['read_file']);
    assert.equal(attempt.usageComplete,true);
  }
});

test('recovery delivery counter rejects invalid later witnesses before reporting costs',()=>{
  const script=fileURLToPath(new URL('./bench/count-recovery-deliveries.cjs',import.meta.url));
  const good={month:'2005.10',missingWorker:3,movedNodes:1,capacityWitness:{moves:{alpha:0}}};
  const cases=[
    [{capacityWitness:{moves:{alpha:3}}},/invalid assignment "alpha" to worker 3/],
    [{capacityWitness:{moves:{alpha:8}}},/invalid assignment/],
    [{capacityWitness:{moves:{alpha:'2'}}},/invalid assignment/],
    [{movedNodes:2},/movedNodes differs/],
    [{missingWorker:8},/missingWorker must/],
    [{capacityWitness:null},/expected a capacity witness/]
  ];
  for(const flags of [[],['--roster-setup']]) for(const [change,diagnostic] of cases){
    const result=spawnSync(process.execPath,[script,...flags],{
      input:JSON.stringify([good,{...good,...change}]),encoding:'utf8'
    });
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/Recovery plan 2/);
    assert.match(result.stderr,diagnostic);
  }
});

test('saved alert-outage answers cite their own rows and require a strict lead',async()=>{
  const file=new URL('./bench/receipts/alert-outage-boundaries.json',import.meta.url);
  const receipt=JSON.parse(await readFile(file,'utf8'));
  const rows=receipt.terminalOutput.split('\n').slice(1);
  const expected=rows.map((row,i)=>{
    const [id,red,blue,cap]=row.split(' ');
    const ceiling=cap==='?' ? Infinity : Number(blue)+Number(cap);
    return {case:id,verdict:Number(red)>ceiling?'certified':'unresolved',cite:'terminal:'+(i+2)};
  });
  assert.deepEqual(receipt.expected,expected);
  assert.deepEqual(JSON.parse(receipt.answer),expected);
});

test('partial release audit derives bounds and retry order from verified path verdicts', async () => {
  const url = new URL('./bench/receipts/partial-release-audit.json', import.meta.url);
  const receipt = JSON.parse(await readFile(url, 'utf8'));
  const trial = receipt.structuredRun;
  assert.equal(trial.terminalOutput, receipt.terminalOutput);
  assert.deepEqual(trial.served, receipt.served);
  const pairs = JSON.parse(trial.answer);
  const verdicts = Object.fromEntries(pairs);
  assert.equal(pairs.length, Object.keys(verdicts).length);
  assert.deepEqual(verdicts, {a:'finding', b:'clear', c:'pending', d:'pending', e:'clear'});
  const previousFindings = new Set(['a', 'c']);
  const pending = pairs.filter(([, verdict]) => verdict === 'pending').map(([path]) => path);
  pending.sort((a, b) => Number(previousFindings.has(b)) - Number(previousFindings.has(a)) || a.localeCompare(b));
  const lower = pairs.filter(([, verdict]) => verdict === 'finding').length;
  assert.deepEqual([lower, lower + pending.length], [receipt.expected.lower, receipt.expected.upper]);
  assert.deepEqual(pending, receipt.expected.retryOrder);
});

test('release audit retries missing and invalid verdicts and merges in roster order', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-audit-retry-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const run = (...args) => spawnSync(process.execPath,[checker,'--strict-json',...args],{cwd:dir,encoding:'utf8'});
  const save = (name, value) => writeFile(join(dir,name),JSON.stringify(value));
  await save('spec.json',{ids:['a','b','c','d','e'],labels:['clear','pending','finding']});
  await save('part.json',[['e','clear'],['c','unknown'],['a','finding'],['b','clear']]);
  const plan = run('--plan-retry','spec.json','part.json');
  assert.equal(plan.status,0,plan.stderr);
  const {kept,retryIds} = JSON.parse(plan.stdout);
  assert.deepEqual(kept,[['a','finding'],['b','clear'],['e','clear']]);
  assert.deepEqual(retryIds,['c','d']);
  await save('kept.json',kept);
  await save('retry.json',[['d','pending'],['c','pending']]);
  await save('second.json',[['d','pending'],['c','unknown']]);
  const secondPlan = run('--plan-retry','spec.json','second.json','kept.json');
  assert.equal(secondPlan.status,0,secondPlan.stderr);
  assert.deepEqual(JSON.parse(secondPlan.stdout),{
    kept:[['a','finding'],['b','clear'],['d','pending'],['e','clear']],retryIds:['c']
  });
  for (const bad of ['[["c","pen', '[["a","finding"]]']) {
    await writeFile(join(dir,'bad.json'),bad);
    const rejected = run('--plan-retry','spec.json','kept.json','bad.json');
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
  }
  const merged = run('--merge','spec.json','kept.json','retry.json');
  assert.equal(merged.status,0,merged.stderr);
  const receipt = JSON.parse(await readFile(new URL('./bench/receipts/partial-release-audit.json',import.meta.url),'utf8'));
  assert.deepEqual(JSON.parse(merged.stdout),JSON.parse(receipt.structuredRun.answer));
  for (const rows of [[['a','clear'],['a','finding']],[['foreign','clear']]]) {
    await save('part.json',rows);
    const rejected = run('--plan-retry','spec.json','part.json');
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
  }
});

test('JSON Lines row budget fits every allowed pair including its final LF', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-row-budget-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  for (const spec of [
    {ids:[],labels:[false]},
    {ids:['quoted"','snow\u2603','line\nfeed','\ud800'],labels:[false,1.25,'tab\tquote"']},
    {ids:Array.from({length:3911},(_,i) => String(i)),labels:['finding','clear']},
  ]) {
    const path = join(dir,'spec.json');
    await writeFile(path,JSON.stringify(spec));
    const sizes = spec.ids.flatMap(id => spec.labels.map(label =>
      Buffer.byteLength(JSON.stringify([id,label])+'\n')));
    const expected = sizes.reduce((max,size) => Math.max(max,size),0);
    const output = execFileSync(process.execPath,[checker,'--jsonl-row-budget',path]);
    assert.deepEqual(JSON.parse(output),{maxRowBytes:expected});
  }
});

test('JSON Lines batch planner covers the ordered roster within the byte cap', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-batch-plan-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const path = join(dir,'spec.json');
  const run = cap => spawnSync(process.execPath,[checker,'--plan-jsonl-batches',path,cap],{encoding:'utf8'});
  for (const ids of [[],['a','é','x"'],Array.from({length:3911},(_,i) => String(i))]) {
    const labels = ['clear','finding'];
    await writeFile(path,JSON.stringify({ids,labels}));
    const sizes = ids.map(id => Math.max(...labels.map(label =>
      Buffer.byteLength(JSON.stringify([id,label])+'\n'))));
    for (const cap of [19,64,128,256,512,1024,4096]) {
      const result = run(String(cap));
      assert.equal(result.status,0,result.stderr);
      const {batches} = JSON.parse(result.stdout);
      let next = 0;
      for (const {start,endExclusive,maxReplyBytes} of batches) {
        assert.equal(start,next);
        assert.ok(endExclusive > start && endExclusive <= ids.length);
        assert.equal(maxReplyBytes,sizes.slice(start,endExclusive).reduce((a,b) => a+b,0));
        assert.ok(maxReplyBytes <= cap);
        assert.ok(endExclusive === ids.length || maxReplyBytes + sizes[endExclusive] > cap);
        next = endExclusive;
      }
      assert.equal(next,ids.length);
      if (ids.length === 3911 && cap === 256) assert.equal(batches.length,295);
    }
  }
  for (const cap of ['18','0','1.5','9007199254740992']) {
    const result = run(cap);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    if (cap === '18') assert.match(result.stderr,/ID "1000" requires 19 reply bytes \(cap 18 bytes\)/);
  }
});

test('JSON Lines token batches use the longest encoded verdict per ID', async t => {
  const require = createRequire(import.meta.url);
  let tokenizer;
  try { tokenizer = require.resolve('js-tiktoken', {paths:[process.cwd()]}); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    return t.skip('optional js-tiktoken unavailable');
  }
  const enc = require(tokenizer).getEncoding('o200k_base');
  const dir = await mkdtemp(join(tmpdir(),'sidekick-token-plan-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const ids = ['plain','<|endoftext|>','quote"','é'];
  const labels = [true,0,'missing delay'];
  const spec = join(dir,'spec');
  await writeFile(spec,JSON.stringify({ids,labels}));
  const sizes = ids.map(id => Math.max(...labels.map(label =>
    enc.encode(JSON.stringify([id,label])+'\n', [], []).length)));
  const cap = Math.max(...sizes);
  const run = limit => spawnSync(process.execPath,[checker,'--plan-jsonl-token-batches',spec,String(limit)],{encoding:'utf8'});
  const result = run(cap);
  assert.equal(result.status,0,result.stderr);
  const {encoding,batches} = JSON.parse(result.stdout);
  assert.equal(encoding,'o200k_base');
  let next = 0;
  for (const {start,endExclusive,plannedReplyTokens} of batches) {
    assert.equal(start,next);
    assert.ok(endExclusive > start && endExclusive <= ids.length);
    assert.equal(plannedReplyTokens,sizes.slice(start,endExclusive).reduce((a,b) => a+b,0));
    assert.ok(plannedReplyTokens <= cap);
    assert.ok(endExclusive === ids.length || plannedReplyTokens + sizes[endExclusive] > cap);
    next = endExclusive;
  }
  assert.equal(next,ids.length);
  const short = run(cap-1);
  assert.equal(short.status,1);
  assert.equal(short.stdout,'');
  assert.match(short.stderr,/requires .* reply tokens/);
  await writeFile(spec,JSON.stringify({ids:['VX/01/01'],labels:['clear']}));
  const plan = (...suffix) => spawnSync(process.execPath,
    [checker,'--plan-jsonl-token-batches',spec,'9',...suffix],{encoding:'utf8'});
  assert.equal(plan('o200k_base').stdout,plan().stdout);
  assert.equal(JSON.parse(plan().stdout).batches[0].plannedReplyTokens,9);
  const other = plan('cl100k_base');
  assert.equal(other.status,1);
  assert.equal(other.stdout,'');
  assert.match(other.stderr,/requires 10 reply tokens \(cap 9 tokens\)/);
  const larger = JSON.parse(execFileSync(process.execPath,
    [checker,'--plan-jsonl-token-batches',spec,'10','cl100k_base'],{encoding:'utf8'}));
  assert.equal(larger.encoding,'cl100k_base');
  assert.equal(larger.batches[0].plannedReplyTokens,10);
  const invalid = plan('unknown');
  assert.equal(invalid.status,1);
  assert.equal(invalid.stdout,'');
  assert.match(invalid.stderr,/Expected token encoding/);
  const release = 'v2-東';
  await writeFile(spec,JSON.stringify({ids:['a','b','c'],labels:[true]}));
  const header = JSON.stringify({release})+'\n';
  const row = JSON.stringify(['a',true])+'\n';
  for (const [mode,measure,field] of [
    ['--plan-jsonl-batches',text=>Buffer.byteLength(text),'maxReplyBytes'],
    ['--plan-jsonl-token-batches',text=>enc.encode(text,[],[]).length,'plannedReplyTokens'],
  ]) {
    const exact = measure(header) + measure(row);
    const invoke = limit => spawnSync(process.execPath,
      [checker,mode,'--expect-release',release,spec,String(limit)],{encoding:'utf8'});
    const planned = invoke(exact);
    assert.equal(planned.status,0,planned.stderr);
    assert.deepEqual(JSON.parse(planned.stdout).batches,
      [0,1,2].map(index=>({start:index,endExclusive:index+1,[field]:exact})));
    const rejected = invoke(exact-1);
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
    assert.ok(rejected.stderr.includes('requires '+exact+' reply'));
  }
});

test('JSON Lines retry keeps exactly the LF-terminated verdicts at every byte cut', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-jsonl-retry-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const rows = [['z',true],['\u00e9',false]];
  await writeFile(join(dir,'spec'),JSON.stringify({ids:rows.map(([id]) => id),labels:[true,false]}));
  const run = input => spawnSync(process.execPath,[checker,'--plan-jsonl-retry','spec','-'],{cwd:dir,input,encoding:'utf8'});
  const data = Buffer.from(rows.map(row => JSON.stringify(row)+'\r\n').join(''));
  for (let cut = 0; cut <= data.length; cut++) {
    const prefix = data.subarray(0,cut);
    const complete = prefix.filter(byte => byte === 10).length;
    const reply = run(prefix);
    assert.equal(reply.status,0,reply.stderr);
    assert.deepEqual(JSON.parse(reply.stdout),{kept:rows.slice(0,complete),retryIds:rows.slice(complete).map(([id]) => id)});
  }
  for (const bad of ['broken\n','["z",true]\n["z",false]\n','["foreign",true]\n']) {
    const reply = run(bad);
    assert.equal(reply.status,1);
    assert.equal(reply.stdout,'');
  }
});

test('pinned batch specification rejects changed bytes before reading retry replies', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-pinned-assignment-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const spec = join(dir,'spec.json');
  const saved = JSON.stringify({ids:['a','b'],labels:['clear']});
  const original = Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(saved,'utf16le')]);
  const digest = createHash('sha256').update(original).digest('hex');
  const run = (...args) => spawnSync(process.execPath,[checker,...args],{cwd:dir,encoding:'utf8'});
  await writeFile(spec, original);
  await writeFile(join(dir,'first'),'["a","clear"]\n');
  const plan = ['--plan-jsonl-retry',spec,'first'];
  assert.deepEqual(JSON.parse(run(...plan).stdout),{kept:[['a','clear']],retryIds:['b']});
  assert.equal(run('--expect-spec-sha256',digest.toUpperCase(),...plan).stdout,run(...plan).stdout);
  await writeFile(join(dir,'kept'),'[["a","clear"]]');
  await writeFile(join(dir,'rest'),'[["b","clear"]]');
  const merge = ['--strict-json','--merge',spec,'kept','rest'];
  const accepted = run('--expect-spec-sha256',digest,...merge);
  assert.equal(accepted.status,0,accepted.stderr);
  assert.deepEqual(JSON.parse(accepted.stdout),[['a','clear'],['b','clear']]);
  const sameEncoding = text => Buffer.concat([original.subarray(0,2),Buffer.from(text,'utf16le')]);
  for (const changed of [saved, sameEncoding(saved.replace('"a","b"','"b","a"')), sameEncoding(saved+'\n')]) {
    await writeFile(spec,changed);
    for (const args of [plan,merge,['--plan-jsonl-retry',spec,'absent']]) {
      const rejected = run('--expect-spec-sha256',digest,...args);
      assert.equal(rejected.status,1);
      assert.equal(rejected.stdout,'');
      assert.match(rejected.stderr,/specification SHA-256 differs/);
    }
  }
  const invalid = run('--expect-spec-sha256','x',...plan);
  assert.equal(invalid.status,1);
  assert.match(invalid.stderr,/64-digit/);
});

test('JSON Lines release checks apply independently to complete and interrupted replies', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-release-header-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const save = (name,text) => writeFile(join(dir,name),text);
  const run = (mode,...files) => spawnSync(process.execPath,
    [checker,mode,'--expect-release','v2','spec',...files],{cwd:dir,encoding:'utf8'});
  await save('spec','{"ids":["a","b"],"labels":[true,false]}');
  const header = '{"release":"v2"}';
  await save('first',header+'\r\n["a",true]\r\n["b",');
  await save('second',header+'\n["b",false]\n');
  const partial = () => run('--plan-jsonl-retry','first','second');
  assert.deepEqual(JSON.parse(partial().stdout),{kept:[['a',true],['b',false]],retryIds:[]});
  await save('second',header.slice(0,-1));
  assert.deepEqual(JSON.parse(partial().stdout),{kept:[['a',true]],retryIds:['b']});
  for (const bad of ['{"release":"v1"}','{"release":"v1","release":"v2"}','["b",false]']) {
    await save('second',bad+'\n');
    const result = partial();
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/release header/);
  }
  await save('second',header+'\n["b",false]\n["a",true]');
  assert.deepEqual(JSON.parse(run('--validate-jsonl','second').stdout),[['a',true],['b',false]]);
  await save('spec','{"ids":[],"labels":[true]}');
  await save('second','');
  assert.equal(run('--validate-jsonl','second').status,1);
  await save('second',header+'\n');
  assert.deepEqual(JSON.parse(run('--validate-jsonl','second').stdout),[]);
});

test('successive JSON Lines retries preserve each file boundary and assignment order', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-jsonl-rounds-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const rows = [['a',true],['b',false],['c',true],['d',false],['e',true]];
  const lines = pairs => pairs.map(pair => JSON.stringify(pair)+'\n').join('');
  const save = (name,text) => writeFile(join(dir,name),text);
  await save('spec',JSON.stringify({ids:rows.map(([id]) => id),labels:[true,false]}));
  await save('first',lines([rows[1],rows[0]])+'["c",');
  await save('second',lines([rows[3],rows[2]])+'["e",');
  const run = (...args) => spawnSync(process.execPath,[checker,...args],{cwd:dir,encoding:'utf8'});
  const plan = (...files) => {
    const result = run('--plan-jsonl-retry','spec',...files);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(plan('first'),{kept:rows.slice(0,2),retryIds:['c','d','e']});
  for (const data of [JSON.stringify(rows.slice(0,2)), JSON.stringify(rows.slice(0,2))+'\n',
    '\uFEFF'+JSON.stringify(rows.slice(0,2),null,2)]) {
    await save('array',data);
    const rejected = run('--plan-jsonl-retry','spec','array','second');
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
    assert.match(rejected.stderr,/Expected JSON Lines/);
  }
  const {kept,retryIds} = plan('first','second');
  assert.deepEqual(kept,rows.slice(0,4));
  assert.deepEqual(retryIds,['e']);
  await save('kept',JSON.stringify(kept));
  await save('final',JSON.stringify([rows[4]]));
  const merged = run('--strict-json','--merge','spec','kept','final');
  assert.equal(merged.status,0,merged.stderr);
  assert.deepEqual(JSON.parse(merged.stdout),rows);
  for (const row of [rows[1],['foreign',false]]) {
    await save('extra',lines([row]));
    const rejected = run('--plan-jsonl-retry','spec','first','second','extra');
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
  }
});

test('saved JSON Lines answer has five correct verdicts and four confirmed rows', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-live-jsonl-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const receipt = JSON.parse(await readFile(new URL('./bench/receipts/partial-release-audit.json',import.meta.url),'utf8'));
  const run = receipt.jsonLinesRun;
  assert.equal(run.terminalOutput,receipt.terminalOutput);
  assert.deepEqual(run.served,receipt.structuredRun.served);
  const expected = JSON.parse(receipt.structuredRun.answer);
  assert.deepEqual(run.answer.split('\n').map(line => JSON.parse(line)),expected);
  const spec = join(dir,'spec.json');
  await writeFile(spec,JSON.stringify({ids:expected.map(([id]) => id),labels:['finding','clear','pending']}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const output = execFileSync(process.execPath,[checker,'--plan-jsonl-retry',spec,'-'],{input:run.answer,encoding:'utf8'});
  assert.deepEqual(JSON.parse(output),{kept:expected.slice(0,4),retryIds:['e']});
  const validate = input => spawnSync(process.execPath,[checker,'--validate-jsonl',spec,'-'],{input,encoding:'utf8'});
  for (const input of [run.answer, run.answer+'\n', run.answer.split('\n').reverse().join('\r\n')+'\r\n']) {
    const reply = validate(input);
    assert.equal(reply.status,0,reply.stderr);
    assert.deepEqual(JSON.parse(reply.stdout),expected);
  }
  for (const input of [run.answer.slice(0,-1), run.answer.split('\n').slice(0,-1).join('\n'),
    run.answer+'\n'+run.answer.split('\n')[0], run.answer+'\n\n', run.answer.replace('finding','unknown')]) {
    const reply = validate(input);
    assert.equal(reply.status,1);
    assert.equal(reply.stdout,'');
  }
});

test('provider catalog comparison reports changed eligibility per provider and model', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-provider-catalog-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const script = fileURLToPath(new URL('./bench/survey-provider-leads.mjs',import.meta.url));
  const model = input => ({tool_call:true,cost:{input,output:0}});
  const before = {one:{models:{old:model(0),same:model(0),changed:model(1)}},two:{models:{same:model(0)}}};
  const after = {one:{models:{same:model(0),changed:model(0),unknown:model(null)}},groq:{models:{new:model(0)}}};
  const save = (name,value) => writeFile(join(dir,name),JSON.stringify(value));
  await save('before',before);
  await save('after',after);
  const run = name => JSON.parse(execFileSync(process.execPath,[script,'--since-catalog','before',name],{cwd:dir}));
  const ids = leads => leads.map(({catalogProviderId,models}) => [catalogProviderId,models]);
  const changed = run('after');
  assert.deepEqual(ids(changed.added),[['one',['changed']]]);
  assert.deepEqual(ids(changed.removed),[['one',['old']],['two',['same']]]);
  const all = JSON.parse(execFileSync(process.execPath,[script,'--include-integrated','--since-catalog','before','after'],{cwd:dir}));
  assert.deepEqual(ids(all.added),[['groq',['new']],['one',['changed']]]);
  assert.deepEqual(all.added.map(row=>row.integratedProvider),[true,false]);
  assert.equal(all.includeIntegrated,true);
  const same = run('before');
  assert.equal(same.previousSha256,same.sha256);
  assert.deepEqual([same.added,same.removed],[[],[]]);
});

test('provider discovery saves the validated raw catalog without replacing an earlier scan', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-save-catalog-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const script = fileURLToPath(new URL('./bench/survey-provider-leads.mjs',import.meta.url));
  const run = (...args) => spawnSync(process.execPath,[script,...args],{cwd:dir,encoding:'utf8'});
  const raw = '{ "example": {"models":{}} }\r\n';
  await writeFile(join(dir,'input'),raw);
  const initial = run('--save-catalog','baseline','input');
  assert.equal(initial.status,0,initial.stderr);
  assert.equal(await readFile(join(dir,'baseline'),'utf8'),raw);
  await writeFile(join(dir,'input'),raw.trim());
  const pin = createHash('sha256').update(raw).digest('hex');
  const pinned = run('--expected-catalog-sha256',pin.toUpperCase(),'baseline');
  assert.equal(pinned.status,0,pinned.stderr);
  assert.equal(pinned.stdout,initial.stdout);
  const stale = run('--since-catalog','baseline','--expected-catalog-sha256',pin,'input','--save-catalog','stale');
  assert.equal(stale.status,1);
  assert.equal(stale.stdout,'');
  assert.match(stale.stderr,/Current catalog SHA-256 differs/);
  await assert.rejects(readFile(join(dir,'stale')),{code:'ENOENT'});
  const malformed = run('--expected-catalog-sha256','xyz','input');
  assert.equal(malformed.status,1);
  assert.match(malformed.stderr,/64 hexadecimal characters/);
  const conflict = run('input','--save-catalog','baseline');
  assert.equal(conflict.status,1);
  assert.equal(conflict.stdout,'');
  assert.equal(await readFile(join(dir,'baseline'),'utf8'),raw);
  const next = run('--since-catalog','baseline','input','--save-catalog','next');
  assert.equal(next.status,0,next.stderr);
  const currentPin = createHash('sha256').update(raw.trim()).digest('hex');
  const compare = (...args) => run('--expected-catalog-sha256',currentPin,'--since-catalog','baseline','input',...args);
  const both = compare('--expected-previous-sha256',pin.toUpperCase());
  assert.equal(both.status,0,both.stderr);
  assert.equal(both.stdout,next.stdout);
  const wrongBase = compare('--expected-previous-sha256',currentPin,'--save-catalog','wrong-base');
  assert.equal(wrongBase.status,1);
  assert.equal(wrongBase.stdout,'');
  assert.match(wrongBase.stderr,/Previous catalog SHA-256 differs/);
  await assert.rejects(readFile(join(dir,'wrong-base')),{code:'ENOENT'});
  const noBase = run('--expected-previous-sha256',pin,'input');
  assert.equal(noBase.status,1);
  assert.match(noBase.stderr,/requires --since-catalog/);
  const delta = JSON.parse(next.stdout);
  const registryBytes = await readFile(new URL('./providers.json',import.meta.url));
  const registrySha256 = createHash('sha256').update(registryBytes).digest('hex');
  assert.equal(JSON.parse(initial.stdout).registrySha256,registrySha256);
  assert.equal(delta.registrySha256,registrySha256);
  assert.equal(delta.previousRegistrySha256,registrySha256);
  assert.equal(delta.previousSha256,JSON.parse(initial.stdout).sha256);
  assert.notEqual(delta.sha256,delta.previousSha256);
  assert.deepEqual([delta.added,delta.removed],[[],[]]);
  await writeFile(join(dir,'input'),'{}');
  const invalid = run('--save-catalog','bad','input');
  assert.equal(invalid.status,1);
  await assert.rejects(readFile(join(dir,'bad')),{code:'ENOENT'});
});

test('provider discovery can compare both snapshots with deprecated listings excluded', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-provider-status-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const script = fileURLToPath(new URL('./bench/survey-provider-leads.mjs',import.meta.url));
  const listing = status => ({status,tool_call:true,cost:{input:0,output:0}});
  const write = (name,models) => writeFile(join(dir,name),JSON.stringify({example:{models}}));
  await write('old',{retired:listing('deprecated'),changing:listing(),kept:listing('beta')});
  await write('new',{retired:listing('deprecated'),changing:listing('deprecated'),kept:listing('beta'),fresh:listing()});
  const run = (...args) => JSON.parse(execFileSync(process.execPath,[script,...args],{cwd:dir}));
  const delta = run('--exclude-deprecated','--since-catalog','old','new');
  assert.deepEqual(delta.removed[0].models,['changing']);
  assert.deepEqual(delta.added[0].models,['fresh']);
  assert.deepEqual(run('--exclude-deprecated','new').leads[0].models,['fresh','kept']);
  assert.deepEqual(run('--since-catalog','old','new').removed,[]);
});

test('malformed model listings cannot produce a removal report or a saved baseline', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-malformed-listing-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const script = fileURLToPath(new URL('./bench/survey-provider-leads.mjs',import.meta.url));
  const before = {example:{models:{same:{tool_call:true,cost:{input:0,output:0}}}}};
  await writeFile(join(dir,'before'),JSON.stringify(before));
  for (const [id,value] of [['example',null],['example',[]],['groq','truncated']]) {
    await writeFile(join(dir,'bad'),JSON.stringify({[id]:{models:{same:value}}}));
    for (const [previous,current] of [['before','bad'],['bad','before']]) {
      const result = spawnSync(process.execPath,[script,'--since-catalog',previous,current,'--save-catalog','saved'],
        {cwd:dir,encoding:'utf8'});
      assert.equal(result.status,1);
      assert.equal(result.stdout,'');
      assert.ok(result.stderr.includes(JSON.stringify([id,'same'])));
      await assert.rejects(readFile(join(dir,'saved')),{code:'ENOENT'});
    }
  }
});

test('provider host evidence matches exact hostnames and leaves missing hosts unknown', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-provider-host-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const script = fileURLToPath(new URL('./bench/survey-provider-leads.mjs',import.meta.url));
  const models = {a:{tool_call:true,cost:{input:0,output:0}}};
  const file = join(dir,'catalog.json');
  await writeFile(file,JSON.stringify({alias:{api:'https://API.GROQ.COM:443/another-plan',models},
    different:{api:'https://api.groq.com.example.org/',models},unknown:{models}}));
  const report = JSON.parse(execFileSync(process.execPath,[script,'--show-api-host',file]));
  assert.deepEqual(report.leads.map(({apiHostname,sameHostRegistryIds}) => [apiHostname,sameHostRegistryIds]),
    [['api.groq.com',['groq']],['api.groq.com.example.org',[]],[null,[]]]);
});

test('provider lead watch compares successive scans and stops on a failed read', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-watch-leads-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const mock = join(dir,'catalog.mjs');
  await writeFile(mock,`
    let calls=0;
    globalThis.fetch=async url=>{
      if (url!=='https://models.dev/api.json') throw Error('unexpected URL');
      calls++;
      if (calls===4) return new Response(null,{status:503});
      const model={tool_call:true,cost:{input:0,output:0}};
      const models=calls===1?{a:model}:calls===2?{a:model,b:model}:{b:model};
      return Response.json({example:{models}});
    };`);
  const cli = fileURLToPath(new URL('./bin/free-sidekick.mjs',import.meta.url));
  const run = (cycles,...flags) => spawnSync(process.execPath,['--import',pathToFileURL(mock).href,cli,'discover','watch-leads',
    '--cycles',cycles,'--interval-seconds','1',...flags],{cwd:dir,encoding:'utf8'});
  const result = run('5');
  assert.equal(result.status,1);
  assert.match(result.stderr,/503/);
  const [first,second,third,...extra] = result.stdout.trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(extra,[]);
  assert.deepEqual([first.cycle,second.cycle,third.cycle],[1,2,3]);
  assert.deepEqual(first.leads[0].models,['a']);
  assert.deepEqual(second.added[0].models,['b']);
  assert.deepEqual(third.removed[0].models,['a']);
  assert.equal(third.previousSha256,second.sha256);
  assert.equal(Object.hasOwn(first,'modelKey'),false);
  const compact = run('2','--summary','--show-model-updates','--model-key','b');
  assert.equal(compact.status,0,compact.stderr);
  const [initial,delta] = compact.stdout.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(initial.modelKey,'b');
  assert.equal(delta.modelKey,'b');
  assert.deepEqual(initial.leads,{providers:0,modelListings:0});
  assert.equal(initial.sha256,first.sha256);
  assert.deepEqual(delta.added,{providers:1,modelListings:1});
  assert.deepEqual(delta.removed,{providers:0,modelListings:0});
  assert.equal(delta.updatedModelListings,0);
  assert.equal(delta.previousSha256,initial.sha256);
  assert.equal(run('1').status,0);
  const invalid=run('0');
  assert.equal(invalid.status,1);
  assert.equal(invalid.stdout,'');
});

test('strict price watch removes and restores an exact model when only a tier price changes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sidekick-watch-tier-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const mock = join(dir, 'catalog.mjs');
  await writeFile(mock, `
    let cycle = 0;
    globalThis.fetch = async url => {
      if (url !== 'https://models.dev/api.json') throw Error('unexpected URL');
      const tier = {input:0, output:[0, 1, 0][cycle++], tier:{type:'context',size:32000}};
      return Response.json({example:{models:{worker:{tool_call:true,
        cost:{input:0,output:0,tiers:[tier]},last_updated:'2026-01-01'}}}});
    };`);
  const cli = fileURLToPath(new URL('./bin/free-sidekick.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--import',pathToFileURL(mock).href,cli,
    'discover','watch-leads','--cycles','3','--interval-seconds','1','--all-prices-zero',
    '--provider','example','--model-key','worker'], {cwd:dir, encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const [initial, paid, restored] = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(initial.leads[0].models,['worker']);
  assert.deepEqual(paid.removed,initial.leads);
  assert.deepEqual(paid.added,[]);
  assert.equal(paid.lookup.modelCounts.toolCallingWithZeroTokenPrices,1);
  assert.equal(paid.lookup.modelCounts.toolCallingWithAllPricesZero,0);
  assert.deepEqual(restored.added,initial.leads);
  assert.deepEqual(restored.removed,[]);
  assert.equal(restored.sha256,initial.sha256);
  assert.equal(restored.previousSha256,paid.sha256);
});

test('provider lead watch tracks capacity changes with a stable model ID and date', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sidekick-watch-capacity-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const mock = join(dir, 'catalog.mjs');
  await writeFile(mock, `
    let cycle = 0;
    globalThis.fetch = async url => {
      if (url !== 'https://models.dev/api.json') throw Error('unexpected URL');
      const model = {tool_call: true, cost: {input: 0, output: 0}, last_updated: '2026-01-01',
        modalities: {input: ['pdf'], output: ['text']}, limit: {input: 20, output: 10, context: 30}};
      const changing = {...model, limit: [{context: 30, output: 10}, model.limit, {...model.limit, context: 29}, {...model.limit, context: 29}][cycle++]};
      const pending = {...model, limit: {output:10, context:30, ...(cycle === 4 ? {input:19} : {})}};
      return Response.json({example: {models: {stable: model, changing, pending}}});
    };`);
  const cli = fileURLToPath(new URL('./bin/free-sidekick.mjs', import.meta.url));
  const stdout = execFileSync(process.execPath, ['--import', pathToFileURL(mock).href, cli,
    'discover', 'watch-leads', '--cycles', '4', '--interval-seconds', '1',
    '--input-modality', 'pdf', '--token-budget', '20,10'], {cwd: dir, encoding: 'utf8'});
  const [first, second, third, fourth] = stdout.trim().split('\n').map(line => JSON.parse(line));
  for (const cycle of [first, second, third, fourth])
    assert.deepEqual(cycle.tokenBudget, {input:20, output:10, context:30});
  assert.deepEqual(third.capacityCounts, {fits:1, tooSmall:1, unknown:1});
  assert.deepEqual(fourth.capacityCounts, {fits:1, tooSmall:2, unknown:0});
  assert.deepEqual(fourth.added, []);
  assert.deepEqual(fourth.removed, []);
  assert.deepEqual(first.leads[0].models, ['stable']);
  assert.deepEqual(second.added[0].models, ['changing']);
  assert.deepEqual(second.removed, []);
  assert.deepEqual(third.removed[0].models, ['changing']);
  assert.deepEqual(third.added, []);
  assert.equal(second.previousSha256, first.sha256);
  assert.equal(third.previousSha256, second.sha256);
  assert.notEqual(third.sha256, first.sha256);
});

test('provider comparisons attribute changed catalog dates to continuing model IDs', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sidekick-provider-updates-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const script = fileURLToPath(new URL('./bench/survey-provider-leads.mjs',import.meta.url));
  const model = last_updated => ({tool_call:true,cost:{input:0,output:0},last_updated});
  const save = (name,one) => writeFile(join(dir,name),JSON.stringify({one:{models:one},two:{models:{a:model('old')}}}));
  await save('old',{a:model('old'),b:model(),gone:model('old')});
  await save('new',{a:model('new'),b:model('new'),fresh:model('new')});
  const run = (...args) => JSON.parse(execFileSync(process.execPath,[script,...args,'--since-catalog','old','new'],{cwd:dir}));
  const report = run('--show-model-updates');
  assert.deepEqual(report.updated,[
    {catalogProviderId:'one',model:'a',before:'old',after:'new'},
    {catalogProviderId:'one',model:'b',before:null,after:'new'},
  ]);
  assert.deepEqual(report.added[0].models,['fresh']);
  assert.deepEqual(report.removed[0].models,['gone']);
  assert.equal(Object.hasOwn(run(),'updated'),false);
});

test('provider lookup distinguishes exact IDs and filters both catalog snapshots', async t => {
  const dir=await mkdtemp(join(tmpdir(),'sidekick-exact-provider-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('./bench/survey-provider-leads.mjs',import.meta.url));
  const model={tool_call:true,cost:{input:0,output:0}};
  const old={example:{models:{old:model}},'example-plus':{models:{other:model}}};
  const current={example:{models:{next:model}},google:{models:{newModel:model}},empty:{models:{}},
    priced:{api:'https://regional.example.test/v1',doc:'https://example.test/pricing',models:{paid:{tool_call:true,cost:{input:1,output:0}}, other:{...model,tool_call:false},
      textZero:{tool_call:true,cost:{input:'0',output:0}}, negative:{tool_call:true,cost:{input:0,output:-1}},
      boolean:{tool_call:true,cost:{input:false,output:0}}, partial:{tool_call:true,cost:{input:'0'}},
      missing:{tool_call:true}, inputOnly:{tool_call:true,cost:{input:0}},
      outputOnly:{tool_call:true,cost:{input:null,output:0}}, noTools:{tool_call:false}}}};
  for (const [name,value] of Object.entries({old,current})) await writeFile(join(dir,name),JSON.stringify(value));
  const run=(id,...args)=>JSON.parse(execFileSync(process.execPath,[script,'--provider',id,...args,'current'],{cwd:dir}));
  const report=run('example','--since-catalog','old');
  assert.deepEqual(report.lookup,{providerId:'example',status:'eligible-listings'});
  assert.deepEqual(report.added.map(row=>row.models),[['next']]);
  assert.deepEqual(report.removed.map(row=>row.models),[['old']]);
  const multiple=run('empty','--provider','example','--provider','missing','--provider','empty',
    '--provider','groq','--since-catalog','old');
  assert.deepEqual(multiple.lookups,[
    {providerId:'empty',status:'no-eligible-listings',counts:{listed:0,toolCalling:0,toolCallingWithZeroTokenPrices:0,toolCallingWithoutPublishedPrice:0,toolCallingWithUnreadablePrice:0}},
    {providerId:'example',status:'eligible-listings'},
    {providerId:'missing',status:'absent'},
    {providerId:'groq',status:'already-integrated'},
  ]);
  assert.deepEqual(multiple.added,report.added);
  assert.deepEqual(multiple.removed,report.removed);
  assert.equal(run('Example').lookup.status,'absent');
  assert.equal(run('priced','--summary').lookup.documentation,'https://example.test/pricing');
  assert.equal(run('priced','--show-api-host','--summary').lookup.apiHostname,'regional.example.test');
  assert.equal(run('empty','--show-api-host').lookup.apiHostname,null);
  assert.equal(Object.hasOwn(run('missing','--show-api-host').lookup,'apiHostname'),false);
  assert.equal(Object.hasOwn(run('priced').lookup,'apiHostname'),false);
  const scopedHosts = (...args) => run('priced','--provider','example','--provider','empty',
    '--show-api-host','--since-catalog','hosts-before',...args).lookups;
  await writeFile(join(dir,'hosts-before'),JSON.stringify({
    priced:{...current.priced,api:'https://old.example.test/v1'},
    example:{...current.example,api:'https://unlisted.example.test/v1'},
    empty:{models:{}}
  }));
  const [changed, withdrawn, unchanged] = scopedHosts('--summary');
  assert.equal(changed.previousApiHostname,'old.example.test');
  assert.equal(changed.apiHostname,'regional.example.test');
  assert.equal(withdrawn.previousApiHostname,'unlisted.example.test');
  assert.equal(withdrawn.apiHostname,null);
  assert.equal(Object.hasOwn(unchanged,'previousApiHostname'),false);
  const reverse = JSON.parse(execFileSync(process.execPath,[script,'--provider','example','--show-api-host',
    '--since-catalog','current','hosts-before'],{cwd:dir}));
  assert.equal(reverse.lookup.previousApiHostname,null);
  assert.equal(reverse.lookup.apiHostname,'unlisted.example.test');
  assert.deepEqual(reverse.added,[]);
  assert.deepEqual(reverse.removed,[]);
  assert.deepEqual(run('priced').lookup.counts,{listed:10,toolCalling:8,toolCallingWithZeroTokenPrices:0,toolCallingWithoutPublishedPrice:4,toolCallingWithUnreadablePrice:3});
  const priced = run('priced','--model-key','paid','--summary').lookup;
  assert.deepEqual(priced.modelBasePrices,{input:1,output:0});
  assert.deepEqual(run('priced','--model-key','textZero').lookup.modelBasePrices,{input:null,output:0});
  assert.deepEqual(run('priced','--model-key','inputOnly').lookup.modelBasePrices,{input:0,output:null});
  assert.equal(Object.hasOwn(run('priced','--model-key','absent').lookup,'modelBasePrices'),false);
  const olderPaid = {tool_call:true,cost:{input:0,output:2}};
  await writeFile(join(dir,'prices-before'),JSON.stringify({priced:{models:{paid:olderPaid}}}));
  const delta = run('priced','--model-key','paid','--since-catalog','prices-before');
  assert.deepEqual(delta.lookup.previousModelBasePrices,{input:0,output:2});
  assert.deepEqual(delta.added,[]);
  assert.deepEqual(delta.removed,[]);
  const unpriced = run('priced','--model-key','missing').lookup;
  assert.equal(unpriced.counts.listed,10);
  assert.deepEqual(unpriced.modelCounts,{listed:1,toolCalling:1,toolCallingWithZeroTokenPrices:0,
    toolCallingWithoutPublishedPrice:1,toolCallingWithUnreadablePrice:0});
  assert.equal(run('priced','--model-key','textZero').lookup.modelCounts.toolCallingWithUnreadablePrice,1);
  assert.equal(run('priced','--model-key','toString').lookup.modelCounts.listed,0);
  assert.equal(Object.hasOwn(run('priced').lookup,'modelCounts'),false);
  assert.equal(run('groq').lookup.status,'already-integrated');
  const alias=run('google','--since-catalog','old');
  assert.equal(alias.lookup.status,'already-integrated');
  assert.deepEqual(alias.added,[]);
  const included=run('google','--since-catalog','old','--include-integrated');
  assert.deepEqual(included.added.map(row=>[row.catalogProviderId,row.models,row.integratedProvider]),[['google',['newModel'],true]]);
  assert.equal(run('toString').lookup.status,'absent');
  assert.deepEqual(run('example','--summary').leads,{providers:1,modelListings:1});
});

test('strict price discovery excludes a newly charged tier while base prices stay zero',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sidekick-tier-prices-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('./bench/survey-provider-leads.mjs',import.meta.url));
  await writeFile(join(dir,'tiny'),'{"example":{"models":{"charged":{"tool_call":true,"cost":{"input":1e-400,"output":0}},"zero":{"tool_call":true,"cost":{"input":0e-400,"output":-0}}}}}');
  for (const flags of [[],['--all-prices-zero']]) {
    const result=JSON.parse(execFileSync(process.execPath,[script,...flags,'tiny'],{cwd:dir}));
    assert.deepEqual(result.leads[0].models,['zero']);
  }
  const base={input:0,output:0};
  for(const [name,output] of [['old',0],['new',1]]) {
    const models={tiered:{tool_call:true,cost:{...base,tiers:[{input:0,output,tier:{type:'context',size:32000}}]}},
      cached:{tool_call:true,cost:{...base,cache_read:0.1}},flat:{tool_call:true,cost:base}};
    await writeFile(join(dir,name),JSON.stringify({example:{models}}));
  }
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,[script,...args,'new'],{cwd:dir}));
  assert.deepEqual(run().leads[0].models,['cached','flat','tiered']);
  assert.deepEqual(run('--all-prices-zero').leads[0].models,['flat']);
  const scoped=run('--all-prices-zero','--provider','example','--model-key','tiered','--summary').lookup;
  assert.equal(scoped.status,'no-eligible-listings');
  assert.equal(scoped.modelCounts.toolCallingWithZeroTokenPrices,1);
  assert.equal(scoped.modelCounts.toolCallingWithAllPricesZero,0);
  assert.equal(scoped.counts.toolCallingWithAllPricesZero,1);
  const absent=run('--provider','example','--model-key','missing').lookup;
  assert.equal(Object.hasOwn(absent.counts,'toolCallingWithAllPricesZero'),false);
  const delta=run('--all-prices-zero','--since-catalog','old');
  assert.equal(delta.allPricesZero,true);
  assert.deepEqual(delta.removed[0].models,['tiered']);
});

test('provider model-key lookup requires an exact eligible listing in each snapshot',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sidekick-model-key-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cli=fileURLToPath(new URL('./bin/free-sidekick.mjs',import.meta.url));
  const free={tool_call:true,cost:{input:0,output:0}};
  const key='vendor/Model:v1';
  const other={'vendor/model:v1':free,'vendor/Model:v10':free};
  for(const [name,extra] of [['old',{}],['new',{[key]:free}]]) {
    await writeFile(join(dir,name),JSON.stringify({alpha:{models:{...other,...extra}},
      beta:{models:{[key]:{...free,tool_call:false}}},gamma:{models:{[key]:{...free,cost:{input:1,output:0}}}}}));
  }
  const run=(...args)=>spawnSync(process.execPath,[cli,'discover','leads',...args,'new'],{cwd:dir,encoding:'utf8'});
  const result=run('--model-key',key,'--since-catalog','old');
  assert.equal(result.status,0,result.stderr);
  const delta=JSON.parse(result.stdout);
  assert.deepEqual(delta.added.map(p=>[p.catalogProviderId,p.models]),[['alpha',[key]]]);
  assert.deepEqual(delta.removed,[]);
  const empty=run('--model-key=');
  assert.equal(empty.status,1);
  assert.equal(empty.stdout,'');
});

test('provider modality lookup requires an explicit input and compares like-for-like snapshots',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sidekick-modality-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('./bench/survey-provider-leads.mjs',import.meta.url));
  const model=input=>({tool_call:true,cost:{input:0,output:0},modalities:{input,output:['image']}});
  for(const [name,images] of [['old',['text']],['new',['text','image']]]) {
    await writeFile(join(dir,name),JSON.stringify({example:{models:{
      updated:model(images),outputOnly:model(['text']),unknown:model(undefined),malformed:model('image'),
    }}}));
  }
  const run=(...args)=>spawnSync(process.execPath,[script,...args,'new'],{cwd:dir,encoding:'utf8'});
  const scanned=run('--input-modality','image','--since-catalog','old');
  assert.equal(scanned.status,0,scanned.stderr);
  assert.deepEqual(JSON.parse(scanned.stdout).added[0].models,['updated']);
  assert.deepEqual(JSON.parse(scanned.stdout).inputModalities,['image']);
  const selection=['--provider','example','--model-key','updated','--input-modality','image','--summary'];
  const gained=JSON.parse(run(...selection,'--since-catalog','old').stdout).lookup;
  assert.deepEqual(gained.previousModelInputs,['text']);
  assert.deepEqual(gained.modelInputs,['image','text']);
  const reversed=JSON.parse(execFileSync(process.execPath,[script,...selection,'--since-catalog','new','old'],{cwd:dir}));
  assert.equal(reversed.removed.modelListings,1);
  assert.deepEqual(reversed.lookup.previousModelInputs,['image','text']);
  assert.deepEqual(reversed.lookup.modelInputs,['text']);
  const same=JSON.parse(run(...selection,'--since-catalog','new').stdout);
  assert.equal(Object.hasOwn(same.lookup,'previousModelInputs'),false);
  const unfiltered=JSON.parse(run('--summary').stdout);
  assert.equal(unfiltered.leads.modelListings,4);
  assert.equal(Object.hasOwn(unfiltered,'inputModalities'),false);
  assert.equal(Object.hasOwn(unfiltered,'excludeDeprecated'),false);
  const lookup=JSON.parse(run('--provider','example','--model-key','outputOnly','--input-modality','image').stdout).lookup;
  assert.equal(lookup.counts.toolCallingWithRequestedInputs,1);
  assert.equal(lookup.counts.toolCallingWithoutInputList,2);
  assert.equal(lookup.modelCounts.toolCallingWithRequestedInputs,0);
  assert.equal(lookup.modelCounts.toolCallingWithoutInputList,0);
  const mixed={example:{models:{both:model(['audio','pdf']),audio:model(['audio']),pdf:model(['pdf'])}},
    split:{models:{audio:model(['audio']),pdf:model(['pdf'])}}};
  await writeFile(join(dir,'new'),JSON.stringify(mixed));
  const result=run('--input-modality','audio','--input-modality','pdf','--input-modality','audio');
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).leads.map(row=>[row.catalogProviderId,row.models]),[['example',['both']]]);
  assert.deepEqual(JSON.parse(result.stdout).inputModalities,['audio','pdf']);
  const empty=JSON.parse(run('--input-modality','video','--exclude-deprecated','--summary').stdout);
  assert.equal(empty.leads.modelListings,0);
  assert.equal(empty.excludeDeprecated,true);
  assert.deepEqual(empty.inputModalities,['video']);
  const split=JSON.parse(run('--provider','split','--input-modality','audio','--input-modality','pdf').stdout).lookup;
  assert.equal(split.counts.toolCallingWithRequestedInputs,0);
  assert.equal(split.counts.toolCallingWithoutInputList,0);
  const invalid=run('--input-modality','imgae');
  assert.equal(invalid.status,1);
  assert.equal(invalid.stdout,'');
});

test('provider token budget requires all three explicit limits including combined context',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sidekick-provider-capacity-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('./bench/survey-provider-leads.mjs',import.meta.url));
  const model=limit=>({tool_call:true,cost:{input:0,output:0},limit});
  const exact={context:30,input:20,output:10};
  const models={exact:model(exact),unknown:model({context:30,output:10}),string:model({...exact,input:'20'})};
  models.multipleMissing=model({input:20});
  models.allShort=model({context:29,input:19,output:9});
  models.shortDespiteUnknown=model({output:9});
  for (const field of Object.keys(exact)) models[field]=model({...exact,[field]:exact[field]-1});
  await writeFile(join(dir,'catalog'),JSON.stringify({p:{models}}));
  const run=cap=>spawnSync(process.execPath,[script,'--token-budget',cap,'catalog'],{cwd:dir,encoding:'utf8'});
  const fit=run('20,10');
  assert.equal(fit.status,0,fit.stderr);
  assert.deepEqual(JSON.parse(fit.stdout).leads[0].models,['exact']);
  assert.deepEqual(JSON.parse(fit.stdout).capacityCounts,{fits:1,tooSmall:5,unknown:3});
  assert.deepEqual(JSON.parse(fit.stdout).shortLimitCounts,{input:2,output:3,context:2});
  assert.deepEqual(JSON.parse(fit.stdout).unknownLimitCounts,{input:2,output:1,context:1});
  const lookup = key => JSON.parse(execFileSync(process.execPath,
    [script,'--provider','p','--model-key',key,'--token-budget','20,10','catalog'],{cwd:dir})).lookup;
  assert.deepEqual(lookup('exact').modelLimits,exact);
  assert.deepEqual(lookup('shortDespiteUnknown').modelLimits,{input:null,output:9,context:null});
  assert.equal(lookup('string').modelLimits.input,null);
  assert.equal(Object.hasOwn(lookup('Exact'),'modelLimits'),false);
  const previous = {p:{models:{exact:model({...exact,context:300})}},newcomer:{models:{}},
    departed:{models:{exact:model({})}}};
  await writeFile(join(dir,'prior'),JSON.stringify(previous));
  const compare = (...providers) => JSON.parse(execFileSync(process.execPath,[script,'--summary',
    '--since-catalog','prior','--token-budget','20,10','--model-key','exact',
    ...providers.flatMap(id=>['--provider',id]),'catalog'],{cwd:dir}));
  const shrinking = compare('p');
  assert.equal(shrinking.added.modelListings,0);
  assert.equal(shrinking.removed.modelListings,0);
  assert.deepEqual(shrinking.lookup.previousModelLimits,{...exact,context:300});
  assert.deepEqual(shrinking.lookup.modelLimits,exact);
  const disappeared = compare('p','departed').lookups[1];
  assert.deepEqual(disappeared.previousModelLimits,{input:null,output:null,context:null});
  assert.equal(Object.hasOwn(disappeared,'modelLimits'),false);
  await writeFile(join(dir,'prior'),JSON.stringify({p:{models:{}}}));
  assert.equal(compare('p').lookup.previousModelLimits,null);
  await writeFile(join(dir,'prior'),JSON.stringify({p:{models}}));
  assert.equal(Object.hasOwn(compare('p').lookup,'previousModelLimits'),false);
  const coverage = cap => JSON.parse(run(cap).stdout).fallbackCoverage;
  assert.deepEqual(coverage('21,11'),{providerIds:0,modelKeys:0,modelKeysWithMultipleProviders:0,minModelKeysAfterOneProviderLoss:0});
  assert.deepEqual(coverage('20,10'),{providerIds:1,modelKeys:1,modelKeysWithMultipleProviders:0,minModelKeysAfterOneProviderLoss:0});
  await writeFile(join(dir,'catalog'),JSON.stringify({
    a:{models:{shared:model(exact),alpha:model(exact),beta:model(exact)}},
    b:{models:{shared:model(exact),Shared:model(exact)}},
    c:{models:{shared:model(exact),beta:model({context:29})}}
  }));
  assert.deepEqual(coverage('20,10'),{providerIds:3,modelKeys:4,modelKeysWithMultipleProviders:1,minModelKeysAfterOneProviderLoss:2});
  const hosts = () => JSON.parse(execFileSync(process.execPath,[script,'--token-budget','20,10','--show-api-host','catalog'],{cwd:dir})).hostnameOutageBounds;
  assert.deepEqual(hosts(),{listedHostnames:0,providersWithoutHostname:3,lower:0,upper:2});
  const snapshot=JSON.parse(await readFile(join(dir,'catalog'),'utf8'));
  snapshot.a.api='https://shared.example/a';
  snapshot.b.api='https://shared.example/b';
  await writeFile(join(dir,'catalog'),JSON.stringify(snapshot));
  assert.deepEqual(hosts(),{listedHostnames:1,providersWithoutHostname:1,lower:0,upper:1});
  snapshot.c.api='https://other.example';
  await writeFile(join(dir,'catalog'),JSON.stringify(snapshot));
  assert.deepEqual(hosts(),{listedHostnames:2,providersWithoutHostname:0,lower:1,upper:1});
  for (const cap of ['20','20,0','1.5,10','20,10,1','9007199254740991,1']) {
    const result=run(cap);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
  }
});

test('matched report keeps host output when the cache-inclusive total is unknown', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sidekick-host-coverage-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const complete = {input_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 3, output_tokens: 5};
  const usageRows = [complete, {output_tokens: 1}, {...complete, input_tokens: -2},
    {...complete, cache_read_input_tokens: Number.MAX_SAFE_INTEGER}, {...complete, output_tokens: null}];
  const manifest = usageRows.map((usage, i) => ({name: String(i), size: 'small', arm: 'direct'}));
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
  for (const [i, usage] of usageRows.entries()) {
    const result = {type: 'result', subtype: 'success', result: '{}', duration_ms: 10, num_turns: 1, usage};
    await writeFile(join(dir, i + '.jsonl'), JSON.stringify(result));
  }
  const script = fileURLToPath(new URL('./bench/matched-direct-vs-minions.mjs', import.meta.url));
  const text = execFileSync(process.execPath, [script, 'report', '--out', dir], {
    encoding: 'utf8', env: {...process.env, SIDEKICK_MEMORY: join(dir, 'absent-history')}
  });
  assert.ok(text.includes('10 (10–10) [1/5] | 5 (1–5) [4/5]'));
});

test('boolean group replies restore assignment order and require full coverage', async t => {
  const dir = await mkdtemp(join(tmpdir(),'minions-boolean-groups-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  const run = groups => spawnSync(process.execPath,[checker,'--boolean-groups','spec','-'],
    {cwd:dir,input:JSON.stringify(groups),encoding:'utf8'});
  await writeFile(join(dir,'spec'),JSON.stringify({ids:['a','b','c'],labels:[true,false]}));
  const body = JSON.stringify([['c','a'],['b']]);
  const tagged = input => spawnSync(process.execPath,[checker,'--boolean-groups','--expect-release','group-1','spec','-'],
    {cwd:dir,input,encoding:'utf8'});
  for (const ending of ['\n','\r\n']) {
    const matched = tagged('{"release":"group-1"}' + ending + body);
    assert.equal(matched.status,0,matched.stderr);
    assert.deepEqual(JSON.parse(matched.stdout),[['a',false],['b',true],['c',false]]);
  }
  for (const input of [body, '{"release":"group-2"}\n' + body, '{"release":"group-1"}']) {
    const rejected = tagged(input);
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
    assert.match(rejected.stderr,/grouped reply header/);
  }
  const valid = run([['c','a'],['b']]);
  assert.equal(valid.status,0,valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout),[['a',false],['b',true],['c',false]]);
  for (const bad of [[['a'],['b']], [['a','b'],['a','c']], [['a','z'],['b','c']],
                     [['c','a'],['b'],[]], ['a',['b','c']]]) {
    const result = run(bad);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
  }
  await writeFile(join(dir,'spec'),JSON.stringify({ids:['a'],labels:['false','true']}));
  assert.match(run([[],['a']]).stderr,/require both boolean labels/);
});

test('saved grouped job verdicts match the final attempt for each assigned job', async t => {
  const receipt = JSON.parse(await readFile(new URL('./bench/receipts/grouped-job-verdicts.json',import.meta.url),'utf8'));
  const latest = new Map();
  for (const line of receipt.terminalOutput.split('\n')) {
    const match = /^attempt=(\d+) id=(\d+) (OK|ERROR)$/.exec(line);
    assert.ok(match,line);
    const [,attempt,id,status] = match;
    if (!latest.has(id) || Number(attempt) > latest.get(id).attempt)
      latest.set(id,{attempt:Number(attempt),ok:status === 'OK'});
  }
  const ids = ['0','1','2','3','4','5'];
  assert.deepEqual([...latest.keys()].sort(),ids);
  const expected = ids.map(id => [id,latest.get(id).ok]);
  const dir = await mkdtemp(join(tmpdir(),'minions-job-verdicts-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const checker = fileURLToPath(new URL('./skills/free-sidekick/validate-batch.mjs',import.meta.url));
  await writeFile(join(dir,'spec'),JSON.stringify({ids,labels:[false,true]}));
  const run = input => spawnSync(process.execPath,[checker,'--strict-json','--boolean-groups',
    '--expect-release','trial-17','spec','-'],{cwd:dir,input,encoding:'utf8'});
  const raw = run(receipt.answer);
  assert.equal(raw.status,0,raw.stderr);
  assert.deepEqual(JSON.parse(raw.stdout),expected);
  assert.deepEqual(receipt.review,{verdict:'accepted',correct:ids.length,total:ids.length});
  const [header,body] = receipt.answer.split('\n');
  const crossed = run(header + '\n' + JSON.stringify(JSON.parse(body).reverse()));
  assert.equal(crossed.status,0,crossed.stderr);
  assert.equal(JSON.parse(crossed.stdout).filter(([,ok],i) => ok === expected[i][1]).length,0);
  const stale = run('{"release":"trial-16"}\n' + body);
  assert.equal(stale.status,1);
  assert.equal(stale.stdout,'');
});

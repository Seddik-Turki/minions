import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync, execFileSync} from 'node:child_process';
import {readFileSync, existsSync, realpathSync} from 'node:fs';
import {mkdtemp, writeFile, readFile, readdir, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const bin = fileURLToPath(new URL('./bin/free-sidekick.mjs', import.meta.url));
test('usage history-path resolves project history and explicit overrides without reading records', async t => {
  const {dir} = await ownedTempDir(t, 'minions-history-path-');
  const local = path.join(dir, '.sidekick', 'observations.ndjson');
  await mkdir(path.dirname(local));
  await writeFile(local, 'invalid JSON');
  const run = (override, ...args) => spawnSync(process.execPath,
    [bin, 'usage', 'history-path', '--workspace', dir, ...args],
    {cwd:dir, env:{...process.env, SIDEKICK_MEMORY:override}, encoding:'utf8'});
  for (const [override, expected] of [['',local], ['missing.ndjson',path.join(dir,'missing.ndjson')]]) {
    const result = run(override);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trimEnd(), expected);
  }
  const invalid = run('', '--since', '7d');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
});

test('research search locates real headings in the bundled benchmark', () => {
  const run = (...terms) => spawnSync(process.execPath,[bin,'research','search',...terms],{encoding:'utf8'});
  const found = run('rounded','RANKING');
  assert.equal(found.status,0,found.stderr);
  const report = JSON.parse(found.stdout);
  const lines = readFileSync(report.file,'utf8').split(/\r?\n/);
  const ranking=report.matches.find(m=>m.heading.includes('rounded ranking exchange'));
  assert.ok(ranking);
  const locate = hash => spawnSync(process.execPath,[bin,'research','locate',hash],{encoding:'utf8'});
  assert.ok(JSON.parse(locate(ranking.sha256.toUpperCase()).stdout).some(hit => hit.uri===ranking.uri));
  assert.deepEqual(JSON.parse(locate('0'.repeat(64)).stdout),[]);
  assert.equal(locate('truncated').status,1);
  const readLink = (...args) => spawnSync(process.execPath,[bin,'research','read',...args],{encoding:'utf8'});
  const discovery = run('provider', 'discovery', 'count');
  assert.equal(discovery.status, 0, discovery.stderr);
  const study = JSON.parse(discovery.stdout).matches.find(
    match => match.heading === 'How much context does a provider discovery count need?'
  );
  assert.ok(study, 'Provider discovery count study should be searchable');
  const evidence = readLink(study.uri);
  assert.equal(evidence.status, 0, evidence.stderr);
  assert.ok(evidence.stdout.includes('| CLI output | UTF-8 bytes | o200k_base tokens |'));
  const fromLink = readLink(ranking.uri,'--max-bytes',String(ranking.bytes));
  assert.equal(fromLink.status,0,fromLink.stderr);
  assert.equal(fromLink.stdout,readLink(String(ranking.line),'--expected-sha256',ranking.sha256).stdout);
  for(const args of [[ranking.uri,'--max-bytes',String(ranking.bytes-1)],
    [ranking.uri,'--expected-sha256','0'.repeat(64)],[ranking.uri+'&maxBytes=0','--max-bytes','999999'],
    [ranking.uri.replace(ranking.sha256,'0'.repeat(64))],[ranking.uri+'#extra']]) {
    const result=readLink(...args);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
  }
  const within = n => JSON.parse(run('rounded','ranking','--max-bytes',String(n)).stdout);
  assert.deepEqual(within(ranking.bytes).matches,report.matches.filter(m=>m.bytes<=ranking.bytes));
  assert.ok(!within(ranking.bytes-1).matches.some(m=>m.line===ranking.line));
  assert.equal(within(0).total,0);
  assert.equal(run('worker','--max-bytes','-1').status,1);
  assert.match(lines[ranking.endLine],/^### Can a coordinator stop asking airports/);
  assert.match(lines.slice(ranking.line-1,ranking.endLine).join('\n'),/subprocess.run/);
  for(const match of report.matches) assert.equal(lines[match.line-1].replace(/^#+\s+/,''),match.heading);
  assert.equal(JSON.parse(run('no-such-heading-zzzz').stdout).total,0);
  assert.equal(run().status,1);
  let page=JSON.parse(run('worker').stdout);
  const first = JSON.parse(run('worker','--limit','1').stdout);
  assert.deepEqual(first.matches,page.matches.slice(0,1));
  const brief = JSON.parse(run('worker','--limit','1','--view','brief').stdout);
  const {heading,bytes,uri} = first.matches[0];
  assert.deepEqual(brief,{total:first.total,matches:[{heading,bytes,uri}],nextAfterLine:first.nextAfterLine});
  assert.equal(run('worker','--view','invalid').status,1);
  assert.equal(first.total,page.total);
  assert.equal(first.nextAfterLine,first.matches[0].line);
  const second = JSON.parse(run('worker','--after-line',String(first.nextAfterLine),'--limit','1').stdout);
  assert.deepEqual(second.matches,page.matches.slice(1,2));
  for(const bad of ['0','21','1.5','bogus']) assert.equal(run('worker','--limit',bad).status,1);
  const total=page.total, seen=[];
  assert.ok(total>20);
  while(true) {
    seen.push(...page.matches.map(m=>m.line));
    if(page.nextAfterLine===undefined) break;
    assert.equal(page.matches.length,20);
    assert.equal(page.nextAfterLine,seen.at(-1));
    const next=JSON.parse(run('worker','--after-line',String(page.nextAfterLine)).stdout);
    assert.ok(next.matches[0].line>page.nextAfterLine);
    assert.equal(next.total,total);
    page=next;
  }
  const lookup='sidekick://research/search';
  const firstPage=JSON.parse(run('worker').stdout);
  const legacy='sidekick://research/section/'+ranking.line;
  assert.equal(ranking.uri,legacy+'?sha256='+ranking.sha256);
  const uris=[lookup+'?q=rounded%20ranking',lookup+'?q=worker&afterLine='+firstPage.nextAfterLine,
    lookup,lookup+'?q=a&q=b',lookup+'?q=a&afterLine=-1',lookup+'?q=a&other=yes',ranking.uri,ranking.uri+'x', 'sidekick://research/section/'+(ranking.line+1),legacy,legacy+'?sha256='+'0'.repeat(64),ranking.uri+'&sha256='+ranking.sha256,
    ranking.uri+'&maxBytes='+ranking.bytes,legacy+'?maxBytes='+ranking.bytes+'&sha256='+ranking.sha256,
    legacy+'?maxBytes='+(ranking.bytes-1),ranking.uri+'&maxBytes=0&maxBytes='+ranking.bytes,
    legacy+'?maxBytes=1.5',legacy+'?maxBytes='+ranking.bytes,
    legacy+'?sha256='+ranking.sha256.toUpperCase(),legacy+'?sha256='];
  const digestUri='sidekick://research/locate/';
  const locateStart=uris.length;
  uris.push(digestUri+ranking.sha256.toUpperCase(),digestUri+'0'.repeat(64),digestUri+'invalid');
  const input=uris.map((uri,id)=>JSON.stringify({jsonrpc:'2.0',id,method:'resources/read',params:{uri}})).join('\n')+'\n';
  const server=spawnSync(process.execPath,[bin,'serve'],{input,env,encoding:'utf8',timeout:15000});
  assert.equal(server.status,0,server.stderr);
  const answers=new Map(server.stdout.trim().split('\n').map(s=>JSON.parse(s)).map(r=>[r.id,r]));
  assert.equal(answers.get(locateStart).result.contents[0].text,locate(ranking.sha256).stdout.trimEnd());
  assert.equal(answers.get(locateStart+1).result.contents[0].text,'[]');
  assert.equal(answers.get(locateStart+2).error.code,-32602);
  assert.equal(answers.get(0).result.contents[0].text,found.stdout.trimEnd());
  assert.equal(answers.get(1).result.contents[0].text,run('worker','--after-line',String(firstPage.nextAfterLine)).stdout.trimEnd());
  assert.match(answers.get(16).error.message,/maxBytes requires a nonnegative safe integer/);
  const opened=answers.get(6).result.contents[0];
  assert.equal(opened.mimeType,'text/markdown');
  assert.equal(ranking.bytes,Buffer.byteLength(opened.text));
  const read = (...args) => spawnSync(process.execPath,[bin,'research','read',...args],{encoding:'utf8'});
  const section = read(String(ranking.line),'--expected-sha256',ranking.sha256);
  assert.equal(section.status,0,section.stderr);
  assert.equal(section.stdout,opened.text);
  const upper=read(String(ranking.line),'--expected-sha256',ranking.sha256.toUpperCase());
  assert.equal(upper.status,0,upper.stderr);
  assert.equal(upper.stdout,opened.text);
  const malformed=read(String(ranking.line),'--expected-sha256','g'.repeat(64));
  assert.equal(malformed.status,1);
  assert.equal(malformed.stdout,'');
  assert.match(malformed.stderr,/64 hexadecimal characters/);
  const capped=(limit)=>read(String(ranking.line),'--expected-sha256',ranking.sha256,'--max-bytes',limit);
  const exact=capped(String(ranking.bytes));
  assert.equal(exact.status,0,exact.stderr);
  assert.equal(exact.stdout,opened.text);
  const under=capped(String(ranking.bytes-1));
  assert.equal(under.status,1);
  assert.equal(under.stdout,'');
  assert.ok(under.stderr.includes(`Section requires ${ranking.bytes} bytes (limit ${ranking.bytes-1})`));
  for(const invalid of ['-1','1.5','9007199254740992','']) {
    const rejected=capped(invalid);
    if (invalid === '1.5') assert.match(rejected.stderr,/--max-bytes requires a nonnegative safe integer/);
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
  }
  for(const args of [[],['0'],[String(ranking.line+1)],[String(ranking.line),'extra'],[String(ranking.line),'--expected-sha256','0'.repeat(64)]]) {
    const invalid=read(...args);
    assert.equal(invalid.status,1);
    assert.equal(invalid.stdout,'');
  }
  const rawLines=readFileSync(report.file,'utf8').match(/[^\n]*\n|[^\n]+$/g);
  assert.equal(opened.text,rawLines.slice(ranking.line-1,ranking.endLine).join(''));
  assert.equal(answers.get(9).result.contents[0].text,opened.text);
  assert.match(answers.get(10).error.message,/differs/);
  assert.match(answers.get(19).error.message,/64 hexadecimal characters/);
  for(const i of [12,13,17,18]) assert.equal(answers.get(i).result.contents[0].text,opened.text);
  assert.match(answers.get(14).error.message,/Section requires/);
  for(const i of [2,3,4,5,7,8,10,11,14,15,16,19]) assert.equal(answers.get(i).error.code,-32602);
  assert.equal(new Set(seen).size,total);
  assert.deepEqual(JSON.parse(run('worker','--after-line',String(seen.at(-1))).stdout).matches,[]);
  for(const bad of ['-1','1.5','','9007199254740992']) {
    const invalid=run('worker','--after-line='+bad);
    assert.equal(invalid.status,1);
    assert.equal(invalid.stdout,'');
  }
});

test('probe rejects unsupported selectors before preparing a live route', () => {
  for (const args of [['--model', 'mistyped'], ['groq', 'other'], ['--workspace'], ['--workspace='], [''], ['--summary'],
    ['--check','log'], ['groq','--check','unknown'], ['groq','--check','auto'], ['--plan'], ['groq','--plan','--check','log'], ['--unreviewed-openrouter','--max-checks','2'], ['groq','--fixture-seed','0'],
    ['groq','--check','log','--fixture-seed','-1'], ['groq','--since','2020-01-01T00:00:00Z']]) {
    const run = spawnSync(process.execPath, [bin, 'probe', ...args], {encoding: 'utf8'});
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /Usage: free-sidekick probe/);
  }
});
test('probe rejects repeated budgets before accessing the catalog', () => {
  const offline = 'data:text/javascript,globalThis.fetch=()=>{console.error("unexpected fetch");throw Error("offline")}';
  for (const [name, first, second] of [
    ['max-requests','0','10'], ['max-requests','10','0'], ['max-checks','1','2'], ['max-checks','2','1']
  ]) {
    const other = name === 'max-requests' ? '--max-checks=2' : '--max-requests=0';
    const args = ['--import',offline,bin,'probe','--unreviewed-openrouter','--check','log',other,
      '--'+name, first, '--'+name+'='+second];
    const result = spawnSync(process.execPath,args,{encoding:'utf8'});
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,new RegExp('Repeated --'+name));
    assert.doesNotMatch(result.stderr,/unexpected fetch/);
  }
});
test('unreviewed OpenRouter probe selects by exact terminal history', async t => {
  const {dir} = await ownedTempDir(t, 'minions-probe-selection-');
  const mock = path.join(dir, 'catalog.mjs');
  const memory = path.join(dir, 'history.ndjson');
  await writeFile(mock, `const free = {supported_parameters:['tools'],pricing:{prompt:'0',completion:'0'}};
    const url = 'https://openrouter.ai/api/v1/models';
    globalThis.fetch = async (target, options) => {
      if (target === url) return Response.json({data:['a','b','c'].map(x => ({...free,id:'test/'+x+':free'}))});
      if (target === url+'/test/c:free/endpoints' && process.env.TEST_PARTIAL_PLAN) return new Response('',{status:503});
      if (target.startsWith(url+'/') && target.endsWith('/endpoints')) {
        const endpoint = target.includes('/test/b:free/') ? {...free,provider_name:'Fixture Host'} : free;
        return Response.json({data:{endpoints:endpoint.provider_name ? [endpoint,{...free,provider_name:'  '}] : [endpoint]}});
      }
      if (target === 'https://openrouter.ai/api/v1/chat/completions' && process.env.ALLOW_TEST_PROBE) {
        const {messages,model} = JSON.parse(options.body);
        if (process.env.TEST_CALL_LOG) (await import('node:fs')).appendFileSync(process.env.TEST_CALL_LOG,model+'\\n');
        if (!process.env.TEST_COMPARE_MODELS && model !== (process.env.TEST_LOG_MODEL || 'test/c:free')) throw Error('Unexpected route '+model);
        const output = messages.find(m=>m.role==='tool');
        const failed = Array.from(output?.content.matchAll(/job ([a-f0-9-]+) failed/g) ?? [], m=>m[1]);
        const expected = failed.find(id=>!output.content.includes('job '+id+' retry succeeded'));
        const answer = process.env.TEST_ECHO_LOG ? output?.content : (expected ?? output?.content);
        const message = output ? {role:'assistant',content:answer} : {role:'assistant',tool_calls:[
          {id:'read',type:'function',function:{name:'read_file',arguments:JSON.stringify({file:'<terminal>'})}}]};
        return Response.json({model,choices:[{message}],usage:{prompt_tokens:50,completion_tokens:10}});
      }
      throw Error('Unexpected inference or metadata call: '+target);
    };`);
  // A new history starts with log triage. Echoing the whole log earns an incorrect review.
  const watched = spawnSync(process.execPath, [bin,'probe-watch','--cycles','2','--interval-seconds','1',
    '--requests-per-cycle','2'], {cwd:dir,encoding:'utf8',env:{...process.env,
      NODE_OPTIONS:'--import='+pathToFileURL(mock).href, SIDEKICK_MEMORY:path.join(dir,'watch.ndjson'),
      SIDEKICK_OPENROUTER_FREE_KEY:'fixture-key',ALLOW_TEST_PROBE:'1',TEST_COMPARE_MODELS:'1',TEST_ECHO_LOG:'1'}});
  assert.equal(watched.status, 0, watched.stdout + watched.stderr);
  const cycles = JSON.parse('[' + watched.stdout.trim().split(/\n}\s*\n(?={)/).join('},') + ']');
  assert.deepEqual(cycles.map(cycle => cycle.requestsUsed), [2,2]);
  assert.equal(cycles[0].runs[0].verdict, 'incorrect');
  assert.equal(cycles[1].pendingChecksAtStart, cycles[0].pendingChecksAtStart - 1);
  const partialWatch = spawnSync(process.execPath, [bin,'probe-watch','--cycles','2','--interval-seconds','1',
    '--requests-per-cycle','0'], {cwd:dir,encoding:'utf8',env:{...process.env,
      NODE_OPTIONS:'--import='+pathToFileURL(mock).href, SIDEKICK_MEMORY:path.join(dir,'watch.ndjson'),
      TEST_PARTIAL_PLAN:'1'}});
  assert.equal(partialWatch.status, 1);
  assert.equal(JSON.parse(partialWatch.stdout).lookupErrors[0].model, 'test/c:free');
  let partialPlan = '';
  let compareModels = '';
  let callLog = '';
  const run = (...flags) => JSON.parse(execFileSync(process.execPath, ['--import',pathToFileURL(mock).href,
    bin,'probe','--unreviewed-openrouter','--workspace',dir,...flags], {
    encoding:'utf8', env:{...process.env,SIDEKICK_MEMORY:memory, SIDEKICK_OPENROUTER_FREE_KEY:'fixture-key',
      TEST_CALL_LOG:callLog, TEST_COMPARE_MODELS:compareModels, TEST_PARTIAL_PLAN:partialPlan, ALLOW_TEST_PROBE:flags.some(f=>f==='--preview' || f==='--plan') ? '' : '1'}
  }));
  const reviewed = (model,verdict) => ({kind:'answer_review',route:model,model,taskKind:'terminal',verdict});
  const rows = [reviewed('test/a:free','incorrect'),
    {platform:'openrouter',model:'test/b:free',taskKind:'terminal',error:'timeout'},
    {...reviewed('test/c:free','accepted'),taskKind:'source'}];
  await writeFile(memory, rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  assert.deepEqual(run('--preview'), {status:'preview',model:'test/c:free',lookupErrors:[]});
  const result = run();
  assert.equal(result.verified,true);
  assert.equal(result.served.model,'test/c:free');
  assert.equal(result.review.verdict,'accepted');
  assert.equal(run('--preview').model,'test/b:free');
  rows.push(reviewed('test/c:free','accepted'),reviewed('test/b:free','incorrect'));
  await writeFile(memory, rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  assert.deepEqual(run(), {status:'no_unreviewed_model',model:null,lookupErrors:[]});
  const log = (...args) => spawnSync(process.execPath, ['--import',pathToFileURL(mock).href,bin,'probe',
    '--workspace',dir,'--check','log','--fixture-seed','7',...args], {encoding:'utf8',env:{...process.env,
    SIDEKICK_MEMORY:memory,SIDEKICK_OPENROUTER_FREE_KEY:'fixture-key',ALLOW_TEST_PROBE:'1',
    TEST_LOG_MODEL:'test/a:free',TEST_ECHO_LOG:args.includes('test/a:free') ? '1' : ''}});
  const first = log('--unreviewed-openrouter');
  assert.equal(first.status,0,first.stderr);
  const receipt = JSON.parse(first.stdout);
  assert.equal(receipt.verified,true);
  assert.equal(receipt.answer.trim(),'64a4201b-8b09-afa5-ff59-fe4db861c6d3');
  assert.deepEqual(receipt.probe,{check:'unrecovered_job',fixtureSeed:'7'});
  const next = log('--unreviewed-openrouter','--preview');
  assert.equal(JSON.parse(next.stdout).model,'test/c:free');
  const echo = log('test/a:free');
  assert.equal(echo.status,1,echo.stderr);
  const rejected = JSON.parse(echo.stdout);
  assert.equal(rejected.checkInput,receipt.checkInput);
  assert.equal(rejected.verified,false);
  assert.equal(rejected.review.verdict,'incorrect');
  assert.equal(run('--preview','--check','log','--fixture-seed','0').model,'test/c:free');

  const evidence = (model, check) => ({...reviewed(model, 'accepted'), probe:{check,fixtureSeed:'7'}});
  const history = [evidence('test/a:free','sample_cutoff'),evidence('test/b:free','sample_cutoff'),
    evidence('test/a:free','unrecovered_job'),evidence('test/a:free','search_coverage'),
    evidence('test/b:free','unrecovered_job'),{platform:'openrouter',model:'test/c:free',taskKind:'terminal',error:'timeout'}];
  await writeFile(memory,history.map(row=>JSON.stringify(row)).join('\n')+'\n');
  assert.deepEqual(run('--preview','--check','auto','--fixture-seed','7'),
    {status:'preview',model:'test/b:free',check:'coverage',lookupErrors:[]});
  const planFlags = ['--plan','--check','auto','--fixture-seed','7'];
  const planUri = 'sidekick://providers/openrouter/probe-plan';
  const rpc = (method, params) => JSON.parse(execFileSync(process.execPath,
    ['--import',pathToFileURL(mock).href,fileURLToPath(new URL('./server.mjs',import.meta.url))], {
      encoding:'utf8',env:{...process.env,SIDEKICK_ROOT:dir,SIDEKICK_MEMORY:memory,
        TEST_PARTIAL_PLAN:partialPlan,ALLOW_TEST_PROBE:''},
      input:JSON.stringify({jsonrpc:'2.0',id:1,method,params})+'\n'
    }));
  const upstream = rpc('tools/call',{name:'discover_openrouter',arguments:{byProvider:true}});
  const grouped = JSON.parse(upstream.result.content[0].text);
  assert.deepEqual(grouped.providers,[{provider:'Fixture Host',models:['test/b:free'],onlyNamedProviderFor:['test/b:free']}]);
  assert.deepEqual(grouped.unnamedModels,['test/a:free','test/c:free']);
  assert.deepEqual(grouped.partiallyNamedModels,['test/b:free']);
  assert.equal(grouped.eligibleModels,3);
  const invalidGrouping = rpc('tools/call',{name:'discover_openrouter',arguments:{byProvider:'false'}});
  assert.equal(invalidGrouping.result.isError,true);
  assert.ok(rpc('resources/list',{}).result.resources.some(r=>r.uri===planUri));
  assert.ok(rpc('resources/templates/list',{}).result.resourceTemplates.some(r=>r.uriTemplate===planUri+'{/seed}{?since,check,model}'));
  assert.equal(rpc('resources/read',{uri:planUri+'/007'}).error.code,-32602);
  const readPlan = suffix => rpc('resources/read',{uri:planUri+suffix}).result.contents[0].text;
  assert.equal(readPlan(''), JSON.stringify(run('--check','auto','--plan'),null,2));
  const before = await readFile(memory);
  for (const check of ['auto','log','coverage','sample']) {
    const flags=['--check',check,'--fixture-seed','7','--plan'];
    assert.equal(readPlan('/7?check='+check),JSON.stringify(run(...flags),null,2));
    const since='2020-01-01T00:00:00Z';
    assert.equal(readPlan('/7?check='+check+'&since='+since),JSON.stringify(run(...flags,'--since',since),null,2));
  }
  for (const query of ['check=', 'check=other','check=constructor','check=log&check=log']) {
    assert.equal(rpc('resources/read',{uri:planUri+'?'+query}).error.code,-32602);
  }
  const plan = run(...planFlags);
  assert.deepEqual(plan,{status:'plan',fixtureSeed:'7',eligibleModels:3,pendingChecks:4,
    models:[{model:'test/b:free',checks:['coverage']},{model:'test/c:free',checks:['log','coverage','sample']}],lookupErrors:[]});
  assert.equal(readPlan('/7'), JSON.stringify(plan,null,2));
  assert.deepEqual(await readFile(memory),before);
  history.push(evidence('test/b:free','search_coverage'));
  await writeFile(memory,history.map(row=>JSON.stringify(row)).join('\n')+'\n');
  assert.deepEqual(run('--preview','--check','auto','--fixture-seed','7'),
    {status:'preview',model:'test/c:free',check:'log',lookupErrors:[]});
  partialPlan = '1';
  const partial = run(...planFlags);
  assert.equal(readPlan('/7'), JSON.stringify(partial,null,2));
  assert.equal(partial.status,'partial_inventory');
  assert.equal(partial.pendingChecks,0);
  assert.equal(partial.eligibleModels,2);
  assert.deepEqual(partial.models,[]);
  assert.equal(partial.lookupErrors[0].model,'test/c:free');

  partialPlan = '';
  const cutoff = '2020-01-01T00:00:00Z';
  const dated = [
    {...evidence('test/a:free','unrecovered_job'), time:'2019-12-31T23:59:59.999Z'},
    {...evidence('test/b:free','search_coverage'), time:cutoff, verdict:'incorrect'},
    {...evidence('test/c:free','sample_cutoff'), time:'2020-01-01T00:00:00.001Z', probe:{check:'sample_cutoff',fixtureSeed:'8'}},
    evidence('test/c:free','unrecovered_job')
  ];
  await writeFile(memory,dated.map(row=>JSON.stringify(row)).join('\n')+'\n');
  for (const [path, flags, count] of [['/7',planFlags,8],['',['--plan','--check','auto'],7]]) {
    const expected = run(...flags,'--since',cutoff);
    assert.equal(expected.pendingChecks,count);
    assert.equal(readPlan(path+'?since='+encodeURIComponent(cutoff)), JSON.stringify(expected,null,2));
    assert.equal(readPlan(path+'?since='+cutoff), JSON.stringify(expected,null,2));
  }
  const watchPlan = (...flags) => JSON.parse(execFileSync(process.execPath, [bin,'probe-watch',
    '--cycles','1','--interval-seconds','1','--requests-per-cycle','0','--jsonl','--fixture-seed','7',...flags],
    {cwd:dir,encoding:'utf8',env:{...process.env,NODE_OPTIONS:'--import='+pathToFileURL(mock).href,SIDEKICK_MEMORY:memory}}));
  for (const flags of [[], ['--since',cutoff]]) {
    const cycle = watchPlan(...flags);
    assert.equal(cycle.pendingChecksAtStart, run(...planFlags,...flags).pendingChecks);
    assert.equal(cycle.selection.fixtureSeed, '7');
    assert.equal(cycle.selection.since, flags.length ? cutoff : null);
    assert.equal(cycle.requestsUsed, 0);
  }
  for (const model of ['test/b:free','test/absent:free']) {
    const expected = run(...planFlags,'--model',model,'--since',cutoff);
    const query = new URLSearchParams({model,since:cutoff});
    assert.equal(readPlan('/7?'+query), JSON.stringify(expected,null,2));
  }
  const focused = watchPlan('--since',cutoff,'--model','test/b:free');
  assert.equal(focused.pendingChecksAtStart, 2);
  assert.deepEqual(focused.exactLookup,{model:'test/b:free',status:'eligible_endpoint'});
  for (const [check, pending] of [['coverage',0],['log',1],['sample',1]]) {
    const cycle = watchPlan('--model','test/b:free','--since',cutoff,'--check',check);
    assert.equal(cycle.selection.check, check);
    assert.equal(cycle.pendingChecksAtStart, pending);
  }
  const logWatchArgs = [bin,'probe-watch','--cycles','2','--interval-seconds','1','--requests-per-cycle','2',
    '--model','test/b:free','--check','log','--jsonl'];
  const logWatch = execFileSync(process.execPath, logWatchArgs, {cwd:dir,encoding:'utf8',
    env:{...process.env,NODE_OPTIONS:'--import='+pathToFileURL(mock).href,SIDEKICK_MEMORY:path.join(dir,'log-watch.ndjson'),
      SIDEKICK_OPENROUTER_FREE_KEY:'fixture-key',TEST_LOG_MODEL:'test/b:free',ALLOW_TEST_PROBE:'1'}});
  const [initialCycle, resumedCycle] = logWatch.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(initialCycle.runs.map(r => [r.model,r.check,r.verdict]), [['test/b:free','log','accepted']]);
  assert.equal(initialCycle.requestsUsed, 2);
  assert.equal(resumedCycle.pendingChecksAtStart, 0);
  assert.equal(resumedCycle.requestsUsed, 0);
  const cappedArgs = [...logWatchArgs];
  cappedArgs[cappedArgs.indexOf('--requests-per-cycle') + 1] = '1';
  const cappedOptions = {cwd:dir,encoding:'utf8',
    env:{...process.env,NODE_OPTIONS:'--import='+pathToFileURL(mock).href,SIDEKICK_MEMORY:path.join(dir,'capped-watch.ndjson'),
      SIDEKICK_OPENROUTER_FREE_KEY:'fixture-key',TEST_LOG_MODEL:'test/b:free',ALLOW_TEST_PROBE:'1'}};
  const cappedWatch = spawnSync(process.execPath, cappedArgs, cappedOptions);
  assert.equal(cappedWatch.status, 1, cappedWatch.stderr);
  const cappedCycles = cappedWatch.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(cappedCycles.length, 1);
  assert.equal(cappedCycles[0].requestsUsed, 1);
  assert.equal(cappedCycles[0].runs[0].reasonCode, 'request_budget_reached');
  assert.equal(cappedCycles[0].runs[0].attemptReason, 'request_budget_reached');
  assert.equal(cappedCycles[0].runs[0].verdict, null);
  assert.match(cappedWatch.stderr, /still pending.*--requests-per-cycle/);
  const retryOutput = execFileSync(process.execPath, logWatchArgs, cappedOptions);
  const retryCycles = retryOutput.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(retryCycles.map(cycle => [cycle.pendingChecksAtStart,cycle.requestsUsed]), [[1,2],[0,0]]);
  assert.equal(retryCycles[0].runs[0].verdict, 'accepted');
  const absent = watchPlan('--model','test/absent:free');
  assert.equal(absent.pendingChecksAtStart, 0);
  assert.equal(absent.exactLookup.status, 'not_listed');
  assert.ok(watchPlan('--since',cutoff).pendingChecksAtStart > watchPlan().pendingChecksAtStart);
  for (const query of ['model=', 'model=test%2Fb', 'model=test%2Fb%3Afree&model=test%2Fc%3Afree', 'since=', 'since=bad', 'since=2999-01-01T00:00:00Z',
    'since='+cutoff+'&since='+cutoff, 'other='+cutoff, 'since='+cutoff+'#ignored']) {
    assert.equal(rpc('resources/read',{uri:planUri+'/7?'+query}).error.code,-32602);
  }

  await writeFile(memory,'');
  compareModels = '1';
  const named = ['--check','log','--fixture-seed','7'];
  const candidates = run(...named,'--plan').models.map(row=>row.model);
  assert.equal(candidates.length,3);
  const firstBatch = run(...named,'--max-checks','2');
  assert.deepEqual(firstBatch.selection,{check:'log',fixtureSeed:'7',since:null,maxChecks:2});
  assert.equal(firstBatch.reviewedChecks,2);
  assert.equal(firstBatch.pendingChecksInPlan,1);
  assert.deepEqual(firstBatch.runs.map(r=>r.receipt.served.model),candidates.slice(0,2));
  const lastBatch = run(...named,'--max-checks','2');
  assert.deepEqual(lastBatch.runs.map(r=>r.receipt.served.model),candidates.slice(2));
  for (const {receipt} of [...firstBatch.runs,...lastBatch.runs]) {
    assert.deepEqual(receipt.probe,{check:'unrecovered_job',fixtureSeed:'7'});
    assert.equal(receipt.checkInput,firstBatch.runs[0].receipt.checkInput);
    assert.equal(receipt.review.verdict,'accepted');
  }
  assert.equal(run(...named,'--plan').pendingChecks,0);
  assert.equal(run('--check','coverage','--fixture-seed','7','--plan').pendingChecks,3);

  await writeFile(memory,'');
  callLog = path.join(dir,'chat-models');
  let interrupted;
  assert.throws(() => run(...named,'--max-checks','3','--max-requests','3','--summary'), error => {
    if (error.status !== 1) return false;
    interrupted = JSON.parse(error.stdout);
    return true;
  });
  assert.equal(interrupted.requestsUsed,3);
  assert.equal(interrupted.reviewedChecks,1);
  assert.equal(interrupted.pendingChecksInPlan,2);
  assert.deepEqual(interrupted.runs.map(r=>[r.model,r.httpAttempts,r.verdict]),[
    [candidates[0],2,'accepted'], [candidates[1],1,null]]);
  assert.equal(interrupted.runs[1].attemptReason,'request_budget_reached');
  assert.deepEqual((await readFile(callLog,'utf8')).trim().split('\n'),[candidates[0],candidates[0],candidates[1]]);
  const outstanding = run(...named,'--plan').models.map(row=>row.model);
  assert.deepEqual([...outstanding].sort(),candidates.slice(1).sort());
  await writeFile(callLog,'');
  const resumed = run(...named,'--max-checks','3','--max-requests','4','--summary');
  assert.equal(resumed.requestsUsed,4);
  assert.equal(resumed.reviewedChecks,2);
  assert.equal(resumed.pendingChecksInPlan,0);
  assert.deepEqual((await readFile(callLog,'utf8')).trim().split('\n'),outstanding.flatMap(model=>[model,model]));
  assert.equal(run(...named,'--plan').pendingChecks,0);

});

test('search coverage probe distinguishes a quoted ID from a bare ID', async t => {
  const {dir} = await ownedTempDir(t,'minions-coverage-');
  const mock = path.join(dir,'catalog.mjs');
  const model = 'fixture/coverage:free';
  const trial = JSON.parse(await readFile(new URL('./bench/receipts/matched-coverage-probe-seed-7.json',import.meta.url),'utf8'));
  await writeFile(mock,`const base = 'https://openrouter.ai/api/v1/models';
    const model = 'fixture/coverage:free';
    if (process.env.TEST_NOW) Date.now = () => Number(process.env.TEST_NOW);
    const free = {supported_parameters:['tools'], pricing:{prompt:'0',completion:'0'}};
    globalThis.fetch = async (url,opts) => {
      if (url === base) return Response.json({data:[{...free,id:model}]});
      if (url === base+'/'+model+'/endpoints') return Response.json({data:{endpoints:[free]}});
      if (url !== 'https://openrouter.ai/api/v1/chat/completions') throw Error('Unexpected URL '+url);
      const body = JSON.parse(opts.body);
      if (body.model !== model) throw Error('Unexpected model');
      if (process.env.TEST_REQUEST_COUNT_FILE)
        (await import('node:fs')).appendFileSync(process.env.TEST_REQUEST_COUNT_FILE,'x');
      if (process.env.TEST_HTTP_FAILURE)
        return Response.json({error:{message:'mock private response text'}},{status:Number(process.env.TEST_HTTP_FAILURE)});
      if (process.env.TEST_OUTAGE === 'coverage' && JSON.stringify(body.messages).includes('Read the search reports.'))
        return Response.json({error:{message:'temporary outage'}},{status:503});
      const message = body.messages.some(m=>m.role==='tool') ? {role:'assistant',content:process.env.TEST_ANSWER}
        : {role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:JSON.stringify({file:'<terminal>'})}}]};
      return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:5}});
    };`);
  const env = {...process.env,SIDEKICK_MEMORY:path.join(dir,'history.ndjson'),SIDEKICK_OPENROUTER_FREE_KEY:'fixture'};
  const cmd = (...args) => spawnSync(process.execPath,['--import',pathToFileURL(mock).href,bin,'probe',
    '--workspace',dir,...args],{env,encoding:'utf8'});
  const flags = ['--check','coverage','--fixture-seed','7'];
  for (const saved of trial.runs) {
    env.TEST_ANSWER = saved.answer;
    const run = cmd(model,...flags);
    assert.equal(run.status,saved.verified ? 0 : 1,run.stderr);
    const receipt = JSON.parse(run.stdout);
    assert.equal(receipt.checkInput,saved.checkInput);
    assert.equal(receipt.verified,saved.verified);
    assert.equal(receipt.review.verdict,saved.review.verdict);
    assert.deepEqual(receipt.coverageAnswer,saved.coverageAnswer);
  }
  const preview = (...flags) => JSON.parse(cmd('--unreviewed-openrouter','--preview',...flags).stdout);
  assert.equal(preview(...flags).status,'no_unreviewed_model');
  assert.equal(preview('--check','log','--fixture-seed','7').model,model);
  assert.equal(preview('--check','coverage','--fixture-seed','0').model,model);
  const cutoff = '2020-01-01T00:00:00Z';
  const memory = env.SIDEKICK_MEMORY;
  const rows = (await readFile(memory,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const review = rows.find(row=>row.kind==='answer_review');
  for (const [time,expected] of [
    [undefined,model], ['2019-12-31T23:59:59.999Z',model],
    ['2020-01-01T00:00:00.000Z',null], ['2020-01-01T00:00:00.001Z',null]
  ]) {
    await writeFile(memory,JSON.stringify({...review,time})+'\n');
    const report = preview(...flags,'--since',cutoff);
    assert.equal(report.model,expected);
    assert.equal(report.since,cutoff);
    assert.equal(preview(...flags).model,null);
  }
  for (const invalid of ['2020-02-30T00:00:00Z','2020-01-01','2999-01-01T00:00:00Z']) {
    const bad = cmd('--unreviewed-openrouter','--preview','--since',invalid);
    assert.equal(bad.status,1);
    assert.equal(bad.stdout,'');
    assert.match(bad.stderr,/--since/);
  }
  await writeFile(memory,JSON.stringify({...review,time:'2019-01-01T00:00:00Z'})+'\n');
  env.TEST_ANSWER = trial.runs.find(row=>row.verified).answer;
  const refreshed = cmd('--unreviewed-openrouter',...flags,'--since',cutoff);
  assert.equal(refreshed.status,0,refreshed.stderr);
  assert.equal(JSON.parse(refreshed.stdout).verified,true);
  assert.equal(preview(...flags,'--since',cutoff).model,null);

  const auto = ['--check','auto','--fixture-seed','7','--since',cutoff];
  await writeFile(memory,'');
  assert.equal(preview(...auto).check,'log');
  env.TEST_ANSWER = 'wrong job';
  const missed = cmd('--unreviewed-openrouter',...auto);
  assert.equal(missed.status,1,missed.stderr);
  assert.equal(JSON.parse(missed.stdout).review.verdict,'incorrect');
  assert.equal(preview(...auto).check,'coverage');
  env.TEST_ANSWER = trial.runs.find(row=>row.verified).answer;
  const passed = cmd('--unreviewed-openrouter',...auto);
  assert.equal(passed.status,0,passed.stderr);
  assert.equal(JSON.parse(passed.stdout).probe.check,'search_coverage');
  assert.equal(preview(...auto).check,'sample');
  const sample = (await import('./probe-fixture.mjs')).sampleProbeFixture('7');
  const shards = sample.terminalOutput.split('\n').map(line=>JSON.parse(line));
  const sampleCutoff = shards.flatMap(row=>row.ranks).sort((a,b)=>a-b)[3];
  const missing = shards.filter(row=>row.ranks.length===row.requested && Math.max(...row.ranks)<sampleCutoff);
  assert.equal(missing.length,1);
  env.TEST_ANSWER = missing[0].shardId;
  const sampleRun = cmd('--unreviewed-openrouter',...auto);
  assert.equal(sampleRun.status,0,sampleRun.stderr);
  const sampleReceipt = JSON.parse(sampleRun.stdout);
  assert.equal(sampleReceipt.checkInput,sample.terminalOutput);
  assert.deepEqual(sampleReceipt.probe,{check:'sample_cutoff',fixtureSeed:'7'});
  assert.deepEqual(preview(...auto),{status:'no_unreviewed_model',model:null,check:null,since:cutoff,lookupErrors:[]});
  assert.equal(preview('--check','auto','--fixture-seed','8').check,'log');
  await writeFile(memory,'');
  env.TEST_ANSWER = 'wrong';
  const batch = (...limit) => cmd('--unreviewed-openrouter',...auto,'--max-checks',...limit);
  env.TEST_REQUEST_COUNT_FILE = path.join(dir,'chat-calls');
  for (const limit of [0,1,2]) {
    await writeFile(env.TEST_REQUEST_COUNT_FILE,'');
    const capped = batch('3','--max-requests',String(limit));
    const data = JSON.parse(capped.stdout);
    assert.equal((await readFile(env.TEST_REQUEST_COUNT_FILE,'utf8')).length,limit);
    assert.equal(data.requestsUsed,limit);
    assert.equal(data.selection.maxRequests,limit);
    assert.equal(data.runs.length,limit === 0 ? 0 : 1);
    assert.equal(data.reviewedChecks,limit === 2 ? 1 : 0);
    if (limit === 1) {
      assert.equal(data.runs[0].receipt.reasonCode,'request_budget_reached');
      assert.match(data.runs[0].receipt.reason,/Retry with a larger request budget/);
      assert.equal(data.runs[0].receipt.attemptReason,'request_budget_reached');
      const history = (await readFile(memory,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
      const {catalog} = await import('./worker.mjs');
      const route = {id:model,profile:model,model,platform:'openrouter',transport:'direct',capabilities:[]};
      const [row] = await catalog([route],history);
      assert.equal(row.lastAttempt.reason,'request_budget_reached');
      assert.equal(row.lastAttempt.httpAttempts,1);
      assert.equal(row.lastAttempt.inputTokens + row.lastAttempt.outputTokens,15);
      assert.equal(row.performance.terminal.reviewed,0);
      assert.equal(row.performance.terminal.attempts,0);
    }
    await writeFile(memory,'');
  }
  delete env.TEST_REQUEST_COUNT_FILE;
  const partial = batch('2');
  assert.equal(partial.status,1,partial.stderr);
  const report = JSON.parse(partial.stdout);
  assert.equal(report.pendingChecksAtStart,3);
  assert.deepEqual(report.runs.map(r=>[r.model,r.check,r.receipt.review.verdict]),
    [[model,'log','incorrect'],[model,'coverage','incorrect']]);
  env.TEST_ANSWER = sample.code;
  const remaining = batch('2');
  assert.equal(remaining.status,0,remaining.stderr);
  assert.deepEqual(JSON.parse(remaining.stdout).runs.map(r=>r.check),['sample']);
  const exhausted = JSON.parse(batch('2').stdout);
  assert.deepEqual(exhausted.runs,[]);
  assert.deepEqual(exhausted.selection,{check:'auto',fixtureSeed:'7',since:cutoff,maxChecks:2});
  const unseeded = cmd('--unreviewed-openrouter','--check','auto','--max-checks','1','--summary');
  assert.equal(unseeded.status,0,unseeded.stderr);
  assert.deepEqual(JSON.parse(unseeded.stdout).selection,{check:'auto',fixtureSeed:null,since:null,maxChecks:1});
  await writeFile(memory,'');
  env.TEST_OUTAGE = 'coverage';
  const interrupted = batch('3');
  assert.equal(interrupted.status,1,interrupted.stderr);
  const stopped = JSON.parse(interrupted.stdout);
  assert.deepEqual(stopped.runs.map(run=>[run.check,run.receipt.status]),[['log','completed'],['coverage','unavailable']]);
  assert.equal(stopped.reviewedChecks,1);
  assert.equal(stopped.pendingChecksInPlan,2);
  assert.equal(preview(...auto).check,'coverage');
  delete env.TEST_OUTAGE;
  const cooling = batch('3');
  assert.equal(cooling.status,1);
  const waiting = JSON.parse(cooling.stdout);
  assert.equal(waiting.reviewedChecks,0);
  assert.equal(waiting.pendingChecksInPlan,2);
  assert.equal(waiting.runs.length,1);
  assert.equal(waiting.runs[0].receipt.reasonCode,'retry_after_reset');
  const briefWait = batch('2','--summary');
  assert.equal(briefWait.status,1);
  const blocked = JSON.parse(briefWait.stdout).runs[0];
  assert.equal(blocked.reasonCode,'retry_after_reset');
  assert.equal(blocked.retryAt,waiting.runs[0].receipt.retryAt);
  assert.equal(blocked.workerTokens,null);
  assert.equal(blocked.verdict,null);
  env.TEST_NOW = String(Date.parse(waiting.runs[0].receipt.retryAt)+1000);
  env.TEST_ANSWER = trial.runs.find(row=>row.verified).answer;
  const retry = batch('1');
  assert.equal(retry.status,0,retry.stderr || retry.stdout);
  const resumed = JSON.parse(retry.stdout);
  assert.deepEqual(resumed.runs.map(run=>run.check),['coverage']);
  assert.equal(resumed.pendingChecksAtStart,2);
  assert.equal(resumed.pendingChecksInPlan,1);
  env.TEST_ANSWER = sample.code;
  const compact = batch('1','--summary');
  assert.equal(compact.status,0,compact.stderr);
  const summary = JSON.parse(compact.stdout);
  assert.deepEqual(summary.selection,{check:'auto',fixtureSeed:'7',since:cutoff,maxChecks:1});
  assert.equal(summary.reviewedChecks,1);
  assert.equal(summary.pendingChecksInPlan,0);
  assert.equal(summary.runs[0].check,'sample');
  assert.equal(summary.runs[0].served.model,model);
  assert.ok(summary.runs[0].delegationId);
  assert.equal(summary.runs[0].verdict,'accepted');
  assert.equal(summary.runs[0].workerTokens,30);
  assert.equal(summary.runs[0].httpAttempts,2);
  assert.ok(!compact.stdout.includes('checkInput') && !compact.stdout.includes(sample.code));
  assert.equal(summary.runs[0].attemptReason,undefined);
  for (const [status,cause] of [[401,'credentials_rejected'],[400,'request_rejected']]) {
    env.SIDEKICK_MEMORY = path.join(dir,'failed-'+status+'.ndjson');
    env.TEST_HTTP_FAILURE = String(status);
    const failed = batch('1','--summary');
    assert.equal(failed.status,1,failed.stderr);
    const result = JSON.parse(failed.stdout);
    assert.equal(result.reviewedChecks,0);
    assert.equal(result.runs[0].attemptReason,cause);
    assert.equal(result.runs[0].httpAttempts,1);
    assert.ok(!failed.stdout.includes('mock private response text'));
  }
  delete env.TEST_HTTP_FAILURE;
  for (const invalid of ['0','-1','1.5','9007199254740992']) {
    assert.match(batch(invalid).stderr,/Usage:/);
  }
});

test('CLI and MCP show the same check-specific evidence for a discovered worker',async t=>{
  const {dir}=await ownedTempDir(t,'minions-check-evidence-');
  const model='fixture/new:free';
  const memory=path.join(dir,'history.ndjson');
  const base={route:model,model,taskKind:'terminal',turn:1};
  const attempt={...base,platform:'openrouter',delegationId:'last',requests:1,elapsedMs:20};
  const review=(id,verdict,check,seed)=>({...base,kind:'answer_review',delegationId:id,verdict,
    ...(check ? {probe:{check,fixtureSeed:seed}} : {})});
  const rows=[attempt,review('old','accepted','search_coverage','3'),
    ...Array.from({length:17},(_,i)=>review('manual'+i,'accepted')),
    review('a','accepted','unrecovered_job','0'),
    {...review('b','incorrect'),time:'2026-01-03T00:00:00Z'},
    review('b','accepted'),
    {...review('b','accepted','unrecovered_job','0'),time:'2026-01-02T00:00:00Z'},
    review('c','accepted','search_coverage','0'),review('d','accepted','unrecovered_job','7')];
  await writeFile(memory,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  const opts={encoding:'utf8',env:{...process.env,SIDEKICK_MEMORY:memory}};
  const command=JSON.parse(execFileSync(process.execPath,[bin,'capabilities','summary','--workspace',dir],opts));
  const request={jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://session/capabilities'}};
  const response=JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',dir],
    {...opts,input:JSON.stringify(request)+'\n'}));
  const resource=JSON.parse(response.result.contents[0].text);
  assert.deepEqual(command.discoveredModelHistory,resource.discoveredModelHistory);
  const [row]=command.discoveredModelHistory.models;
  assert.equal(row.model,model);
  const stats=row.performance.terminal;
  assert.equal(stats.reviewed,20);
  assert.equal(stats.accepted,19);
  assert.deepEqual(stats.probeChecks,{unrecovered_job:{accepted:1,reviewed:2},search_coverage:{accepted:1,reviewed:1}});
});

test('exact OpenRouter discovery inspects only the requested model', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'minions-model-lookup-'));
  try {
    const preload = path.join(root, 'catalog.mjs');
    await writeFile(preload, `const base = 'https://openrouter.ai/api/v1/models';
      const free = {supported_parameters:['tools'],pricing:{prompt:'0',completion:'0'}};
      globalThis.fetch = async url => {
        if (url === base) return Response.json({data:[
          ...['a','b','paid-endpoint'].map(id=>({...free,id:'fixture/'+id+':free'})),
          {id:'fixture/no-prices:free', supported_parameters:['tools']}
        ]});
        if (url === base+'/fixture/paid-endpoint:free/endpoints')
          return Response.json({data:{endpoints:[{...free,pricing:{prompt:'0',completion:'0.01'}}]}});
        if (url === base+'/fixture/a:free/endpoints') return Response.json({data:{endpoints:[free]}});
        throw Error('Unexpected lookup '+url);
      };`);
    const args = ['--import', pathToFileURL(preload).href, bin, 'discover', 'openrouter', '--model'];
    const lookup = id => spawnSync(process.execPath, [...args, id], {encoding:'utf8'});
    const found = lookup('fixture/a:free');
    assert.equal(found.status, 0, found.stderr);
    const report = JSON.parse(found.stdout);
    assert.deepEqual(report.models.map(row=>row.model), ['fixture/a:free']);
    assert.deepEqual(report.lookupErrors, []);
    assert.equal(report.catalogCandidates, 1);
    assert.deepEqual(report.exactLookup, {model:'fixture/a:free', status:'eligible_endpoint'});
    for (const [id, status, exit] of [
      ['fixture/no-prices:free', 'catalog_requirements_unconfirmed', 0],
      ['fixture/paid-endpoint:free', 'no_eligible_endpoint', 0],
      ['fixture/b:free', 'endpoint_lookup_failed', 1],
      ['fixture/missing:free', 'not_listed', 0]
    ]) {
      const result = lookup(id);
      assert.equal(result.status, exit);
      assert.deepEqual(JSON.parse(result.stdout).exactLookup, {model:id, status});
    }
    const all = spawnSync(process.execPath, args.slice(0,-1), {encoding:'utf8'});
    assert.equal(all.status, 0);
    assert.equal(Object.hasOwn(JSON.parse(all.stdout), 'exactLookup'), false);
    const absent = lookup('fixture/missing:free');
    assert.equal(absent.status, 0);
    assert.deepEqual(JSON.parse(absent.stdout).models, []);
    assert.equal(lookup('fixture/a').status, 1);
    for (const response of ["new Response('', {status:503})", "Response.json({data:{}})"]) {
      await writeFile(preload, 'globalThis.fetch = async () => ' + response + ';');
      const unavailable = lookup('fixture/missing:free');
      assert.equal(unavailable.status, 1);
      const failed = JSON.parse(unavailable.stdout);
      assert.equal(failed.exactLookup.status, 'catalog_lookup_failed');
      assert.equal(failed.catalogCandidates, null);
      assert.equal(failed.observedAt, null);
      assert.match(failed.lookupErrors[0].error, /Catalog HTTP 503|Expected a model catalog/);
      const broad = spawnSync(process.execPath, args.slice(0,-1), {encoding:'utf8'});
      assert.equal(broad.status, 1);
      assert.equal(broad.stdout, '');
      assert.match(broad.stderr.trim(), /^free-sidekick: (Catalog HTTP 503|Expected a model catalog)$/);
    }
  } finally { await rm(root, {recursive:true, force:true}); }
});
test('probe explains unknown routes and returns an unavailable receipt for an unlisted free model', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'minions-probe-catalog-'));
  try {
    const preload = path.join(root, 'catalog.mjs');
    await writeFile(preload, `globalThis.fetch = async url => {
      if (String(url) === 'https://openrouter.ai/api/v1/models') return Response.json({data: []});
      throw Error('Unexpected request ' + url);
    };`);
    const probe = id => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href,
      bin, 'probe', id, '--workspace', root], {
      encoding: 'utf8', env: {...process.env, SIDEKICK_OPENROUTER_FREE_KEY: 'synthetic'}
    });
    const unknown = probe('absent-route-xyz');
    assert.equal(unknown.status, 1);
    assert.equal(unknown.stdout, '');
    assert.match(unknown.stderr, /Unknown probe route "absent-route-xyz"/);
    assert.doesNotMatch(unknown.stderr, /at (?:async )?delegate/);
    const missing = probe('fixture/absent:free');
    assert.equal(missing.status, 1);
    const receipt = JSON.parse(missing.stdout);
    assert.equal(receipt.onlyRoute, 'fixture/absent:free');
    assert.equal(receipt.status, 'unavailable');
    assert.equal(receipt.verified, false);
    assert.deepEqual(receipt.attempts, []);
    assert.equal(receipt.review, null);
    assert.match(receipt.reason, /No published free tool-capable endpoint/);
  } finally { await rm(root, {recursive: true, force: true}); }
});
test('trace study pairs strict passes separately for each baseline', () => {
  const args = [bin, 'demo', '--trace-study'];
  const report = JSON.parse(execFileSync(process.execPath, [...args, '--json'], {encoding:'utf8'}));
  assert.equal(report.sessions, 54);
  assert.deepEqual(report.quality, [
    {arm:'direct', sessions:18, strictPasses:17, lenientPasses:18},
    {arm:'neutral', sessions:18, strictPasses:17, lenientPasses:17},
    {arm:'explicit', sessions:18, strictPasses:17, lenientPasses:17}
  ]);
  assert.deepEqual(report.comparisons.map(row => [row.baseline, row.pairs, row.fewerTokens, row.baselineTokens, row.delegatedTokens]), [
    ['direct', 16, 6, 1965965, 2245562], ['neutral', 16, 1, 1121652, 2157602]
  ]);
  assert.deepEqual(report.comparisons.map(row => [row.changeTokens, row.changePercent.toFixed(1)]), [
    [279597, '14.2'], [1035950, '92.4']
  ]);
  assert.deepEqual(report.comparisons.map(row => row.parentResultBytes), [
    {fewer:5, more:4, equal:0, unresolved:7}, {fewer:0, more:15, equal:0, unresolved:1}
  ]);
  assert.equal(report.comparisons[0].slower, 16);
  assert.match(execFileSync(process.execPath, args, {encoding:'utf8'}), /fewer tokens in 6\/16 pairs/);
  assert.equal(spawnSync(process.execPath, [...args, '--build-log-pilot']).status, 1);
});
test('build-log pilot replays both recorded answers and separates host and worker usage',async ()=>{
  const args=[bin,'demo','--build-log-pilot'];
  const text=execFileSync(process.execPath,args,{encoding:'utf8'});
  const report=JSON.parse(execFileSync(process.execPath,[...args,'--json'],{encoding:'utf8'}));
  const pilot=JSON.parse(await readFile(new URL('./build-log-pilot.json',import.meta.url),'utf8'));
  assert.deepEqual(report.arms.map(r=>[r.arm,r.hostTokens,r.freeWorkerTokens]),[
    ['native',169836,0],['free',48091,2027]]);
  assert.deepEqual(report.arms.map(r=>[r.hostInputTokens,r.hostOutputTokens]),[[169188,648],[47718,373]]);
  assert.equal(report.billingMeasured,false);
  assert.match(text,/47,718 input \+ 373 output/);
  assert.match(text,/Billing and plan credits were unmeasured/);
  for (const arm of ['direct','free']) {
    assert.equal(report.directReadComparison[arm].answer,pilot.directReadComparison[arm].answer);
  }
  assert.match(report.directReadComparison.direct.answer,/Line 8: Asset manifest exits with code 2/);
  assert.match(report.directReadComparison.free.answer,/09:41:10/);
  for (const run of [...report.arms,...Object.values(report.directReadComparison)]) {
    assert.equal(run.hostCacheCreationTokens,0);
    assert.equal(run.hostCacheReadTokens,0);
  }
  assert.deepEqual(report.host,{gatewayAlias:'auto:claude-free',upstreamModel:null});
  assert.match(text,/host gateway alias auto:claude-free/);
  for (const row of report.arms) assert.equal(row.run,pilot.arms[row.arm].run);
  assert.equal(report.directReadComparison.direct.totalTokens,48067);
  assert.equal(report.directReadComparison.free.totalTokens,49280);
  assert.deepEqual(report.directReadDelta,{additionalTokens:1213,percentIncrease:2.5});
  assert.match(text,/direct read used 48,067 tokens.*second Minions run used 49,280/);
  assert.equal(report.hostTokensSaved,121745);
  assert.equal(report.hostPercentReduction,72);
  assert.equal(report.combinedTokensSaved,119718);
  assert.equal(report.combinedPercentReduction,70.5);
  assert.ok(text.includes('50,118 tokens versus 169,836 for the native run (70.5% fewer)'));
  for(const row of report.arms) {
    assert.equal(row.answer,pilot.arms[row.arm].answer);
    assert.ok(text.includes(row.answer));
  }
  assert.deepEqual(report.evidence.map(r=>r.line),[8,7,10]);
  assert.match(text,/asset-build\.log:7 .*manifest input missing: assets\/icons\/pause\.svg/);
  assert.equal(spawnSync(process.execPath,[...args,'--research']).status,1);
});


// Synthetic keys stop the CLI from reading the developer's saved keys.
const env = {...process.env, SIDEKICK_GROQ_FREE_KEY: 'synthetic-groq', SIDEKICK_NVIDIA_FREE_KEY: 'synthetic-nvidia',
  SIDEKICK_OPENROUTER_FREE_KEY: '', SIDEKICK_OVH_ANONYMOUS: '0', SIDEKICK_OPENCODE_CLI: '0', FREELLMAPI_URL: '',
  // Never read the developer's real .env or saved settings in tests.
  SIDEKICK_ENV_FILE: path.join(tmpdir(), 'free-sidekick-no-such.env')};
// First lines of every fake OpenCode CLI that Minions may start: answer the "run --help" preflight with the
// options the isolated worker requires, before the fake does anything else.
const openCodeHelp = "if (process.argv.includes('--help')) { console.log(" +
  JSON.stringify('Usage: opencode run [message..]\n  --standalone\n  --model, -m\n  --agent\n  --format\n  --archived') + "); process.exit(0); }\n";

// The last stdin write error per child. Writing to a server that has exited raises EPIPE (or similar)
// asynchronously; one listener per child keeps it from becoming an uncaught exception and keeps it as a diagnostic.
const stdinErrors = new WeakMap();
function guardStdin(child) {
  if (stdinErrors.has(child)) return;
  stdinErrors.set(child, null);
  child.stdin.on('error', error => stdinErrors.set(child, error));
}
// Send one JSON-RPC request and resolve with the first stdout line carrying its id. Rejects promptly if the
// server process fails to start or exits before replying, naming the request and the exit; every listener it
// adds is removed once it settles.
function rpc(child, message) {
  guardStdin(child);
  // Report only a write error from this request, not one left over from an earlier request.
  stdinErrors.set(child, null);
  const request = `request ${JSON.stringify(message.id)} (${[message.method, message.params?.name].filter(Boolean).join(' ')})`;
  return new Promise((resolve, reject) => {
    let buffer = '';
    const cleanup = () => {
      child.stdout.off('data', onData);
      child.off('error', onError);
      child.off('close', onClose);
    };
    const fail = text => {
      cleanup();
      const writeError = stdinErrors.get(child);
      reject(Error(`${request}: ${text}${writeError ? `; stdin ${writeError.code ?? writeError.message}` : ''}`));
    };
    function onData(chunk) {
      buffer += chunk;
      for (const line of buffer.split('\n')) {
        try { const parsed = JSON.parse(line); if (parsed.id === message.id) { cleanup(); resolve(parsed); return; } } catch {}
      }
    }
    function onError(error) { fail(`server process error: ${error.message}`); }
    // 'close' follows the last stdout data, so a reply written just before exit still resolves first.
    function onClose(code, signal) { fail(`server exited before replying (code ${code}, signal ${signal})`); }
    if (child.exitCode !== null || child.signalCode !== null)
      return fail(`server had already exited (code ${child.exitCode}, signal ${child.signalCode})`);
    child.stdout.on('data', onData);
    child.once('error', onError);
    child.once('close', onClose);
    child.stdin.write(JSON.stringify(message) + '\n');
  });
}

test('feedback evidence previews only whitelisted fields of the selected delegation',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'minions-feedback-'));
  const memory=path.join(dir,'history');
  const attempt={delegationId:'fixture',route:'sidekick-groq',model:'arbitrary private model',error:'private transcript',reason:'private reason',requests:1};
  await writeFile(memory,[attempt,{...attempt,kind:'route_start'},{...attempt,delegationId:'other'}].map(e=>JSON.stringify(e)).join('\n'));
  const run=spawnSync(process.execPath,[bin,'feedback','evidence','fixture'],{env:{...env,SIDEKICK_MEMORY:memory},encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.doesNotMatch(run.stdout,/private|fixture|sidekick-groq/);
  assert.deepEqual(JSON.parse(run.stdout).attempts,[{route:'uncatalogued',outcome:'failed',reason:'unclassified',requests:1}]);
});
test('provider coverage separates local credentials, trials and catalog routes without leaking values',()=>{
  const settings={...env,SIDEKICK_MISTRAL_LEGACY_FREE:'0',MISTRAL_API_KEY:'synthetic-legacy-key',SIDEKICK_CLOUDFLARE_FREE_KEY:'synthetic-private-cf',SIDEKICK_CLOUDFLARE_ACCOUNT_ID:''};
  const run=spawnSync(process.execPath,[bin,'providers','coverage'],{env:settings,encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.doesNotMatch(run.stdout,/synthetic-private-cf|synthetic-groq/);
  const rows=JSON.parse(run.stdout).providers;
  const row=id=>rows.find(p=>p.provider===id);
  assert.equal(row('groq').state,'configured');
  assert.ok(row('groq').routeIds.includes('groq'));
  assert.equal(row('opencode').state,'cli_disabled');
  assert.ok(row('opencode').routeIds.includes('oc-nemotron'));
  assert.equal(row('cloudflare').state,'account_id_missing');
  assert.equal(row('groq').access,'free_key');
  assert.equal(row('ovh').access,'anonymous_opt_in');
  assert.equal(row('opencode').access,'cli');
  assert.equal(row('cerebras').access,'free_trial_key');
  assert.equal(row('mistral').access,'legacy_free_key');
  assert.equal(row('mistral').state,'legacy_only');
  assert.equal(row('mistral').localInvocation,undefined);
  assert.match(row('mistral').termsSource,/^https:\/\/docs\.mistral\.ai\//);
  assert.match(row('cerebras').terms,/trial/i);
  assert.match(row('cerebras').setup,/keys set cerebras/);
  assert.deepEqual(row('cerebras').localInvocation,{command:process.execPath,args:[bin,'keys','set','cerebras']});
  assert.deepEqual(row('cloudflare').localInvocation,{command:process.execPath,args:[bin,'keys','set-account','cloudflare','--account','<id>']});
  assert.equal(row('groq').localInvocation,undefined);
  assert.equal(row('opencode').localInvocation,undefined);
});

test('the rpc test helper rejects promptly when the server exits before replying, and cleans up', async t => {
  // Fake servers: plain node scripts, so this checks only the harness.
  const fake = code => {
    const child = spawn(process.execPath, ['-e', code], {stdio: ['pipe', 'pipe', 'ignore']});
    child.stdout.setEncoding('utf8');
    t.after(() => child.kill());
    return child;
  };
  // Fails the test instead of hanging if rpc never settles. Generous enough for a slow process start.
  const settle = promise => Promise.race([promise.then(value => ({value}), error => ({error})),
    new Promise(resolve => setTimeout(() => resolve({hung: true}), 15000).unref())]);
  // Resolves once a fake server prints its first line (after its own setup).
  const ready = child => new Promise(resolve => child.stdout.once('data', resolve));
  const listeners = child => [child.stdout.listenerCount('data'), child.listenerCount('close'), child.listenerCount('error')];
  const request = {jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'delegate', arguments: {}}};
  const expectExit = async (child, code) => {
    const baseline = listeners(child);
    const started = Date.now();
    const outcome = await settle(rpc(child, request));
    assert.ok(!outcome.hung, 'rpc settled');
    const text = outcome.error?.message ?? '';
    assert.ok(text.startsWith('request 7 (tools/call delegate): server '), text);
    assert.match(text, /server (exited before replying|had already exited)/);
    assert.ok(text.includes(`(code ${code}, `), text);
    assert.ok(Date.now() - started < 15000);
    assert.deepEqual(listeners(child), baseline, 'listeners removed after a failure');
    return outcome.error.message;
  };
  // Exits at once without reading the request.
  const gone = fake('process.exit(3)');
  await expectExit(gone, 3);
  // A later request to the same dead server is refused immediately, with no write.
  assert.match(await expectExit(gone, 3), /had already exited/);
  // Reads the request, then exits without a reply.
  await expectExit(fake("process.stdin.once('data', () => process.exit(4))"), 4);
  // Closes its stdin, says so, then exits a little later.
  const closed = fake("process.stdin.destroy(); process.stdout.write('closed\\n'); setTimeout(() => process.exit(5), 300)");
  await ready(closed);
  await expectExit(closed, 5);
  // A stdin write error (EPIPE when a write races the exit). Windows does not reliably raise one, so it is
  // injected: an unhandled stream 'error' would throw, while the guard keeps it and the rejection names it.
  const piped = fake("process.stdin.once('data', () => setTimeout(() => process.exit(6), 100))");
  const pending = settle(rpc(piped, request));
  assert.doesNotThrow(() => piped.stdin.emit('error', Object.assign(Error('write EPIPE'), {code: 'EPIPE'})));
  const outcome = await pending;
  assert.match(outcome.error?.message ?? '', /server exited before replying \(code 6, signal null\); stdin EPIPE$/);
  // A reply written just before exit still resolves: stdout data arrives before 'close'.
  const lastWords = fake(String.raw`process.stdin.once('data', chunk => {
    const {id} = JSON.parse(String(chunk).split('\n')[0]);
    process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, result: 'bye'}) + '\n', () => process.exit(0));
  });`);
  assert.equal((await settle(rpc(lastWords, request))).value?.result, 'bye');
  // Normal replies are unchanged: other lines are skipped, a reply split across chunks resolves once.
  const echo = fake(String.raw`process.stdin.on('data', chunk => {
    const {id} = JSON.parse(String(chunk).split('\n')[0]);
    process.stdout.write('not json\n' + JSON.stringify({jsonrpc: '2.0', id: id + 1}) + '\n');
    const reply = JSON.stringify({jsonrpc: '2.0', id, result: {ok: true}});
    process.stdout.write(reply.slice(0, 10));
    setTimeout(() => process.stdout.write(reply.slice(10) + '\n'), 50);
  });`);
  const baseline = listeners(echo);
  assert.deepEqual(await rpc(echo, request), {jsonrpc: '2.0', id: 7, result: {ok: true}});
  assert.deepEqual(listeners(echo), baseline, 'listeners removed after a reply');
  assert.deepEqual((await rpc(echo, {...request, id: 8})).result, {ok: true});
});

// A temp folder owned by one test, removed when the test ends (also on failure). Child processes that may
// use it are registered with own() right after spawn, so their 'close' cannot be missed. Before removal,
// owned children still running are force-stopped and their close awaited. A child that has not closed
// within 5 s may still be writing, so the folder is then left in place and the hook fails instead.
async function ownedTempDir(t, prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  const owned = [];
  t.after(async () => {
    for (const {child} of owned) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    let timer;
    const allClosed = await Promise.race([Promise.all(owned.map(entry => entry.closed)).then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })]);
    clearTimeout(timer);
    if (!allClosed) throw Error(`a child process did not close within 5 s; left ${dir} in place`);
    await rm(dir, {recursive: true, force: true, maxRetries: 5});
  });
  const own = child => { owned.push({child, closed: new Promise(resolve => child.once('close', resolve))}); return child; };
  return {dir, own};
}
// Start `serve` in an owned temp workspace. extraEnv may be a function of the workspace (for files it needs).
async function serveInTempWorkspace(t, prefix, extraEnv = {}) {
  const {dir: workspace, own} = await ownedTempDir(t, prefix);
  const extra = typeof extraEnv === 'function' ? await extraEnv(workspace) : extraEnv;
  const child = own(spawn(process.execPath, [bin, 'serve', '--workspace', workspace], {
    env: {...env, SIDEKICK_MEMORY: path.join(workspace, 'memory'), ...extra}, stdio: ['pipe', 'pipe', 'inherit']}));
  child.stdout.setEncoding('utf8');
  return {workspace, child};
}

test('serve answers the MCP handshake and lists enabled free models in the delegate description', async t => {
  const {child} = await serveInTempWorkspace(t, 'sidekick-cli-');
  const init = await rpc(child, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  assert.equal(init.result.serverInfo.name, 'free-sidekick');
  const list = await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}});
  // Hosts resend tool definitions on every request: the default surface must stay small.
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['delegate', 'wait_many', 'follow_up', 'review_answer']);
  assert.ok(JSON.stringify(list.result).length < 4000, 'lean tool list stays under ~1K tokens');
  const delegate = list.result.tools.find(tool => tool.name === 'delegate');
  assert.equal(delegate.inputSchema.properties.compact.type,'boolean');
  assert.match(delegate.description, /Use instead of a native subagent/);
  assert.match(delegate.description, /nemotron\(slow,source\)/);
  assert.match(delegate.description, /groq\(fast,terminal\)/);
  assert.doesNotMatch(delegate.description, /(^| )deepseek\(/, 'OVH disabled in this test');
  // Hidden tools still answer when called by name.
  const summary = await rpc(child, {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'capabilities', arguments: {view: 'summary'}}});
  const report = JSON.parse(summary.result.content[0].text);
  const nvidia = report.providers.find(p => p.provider === 'nvidia');
  assert.equal(nvidia.models.find(m => m.id === 'nemotron').card.speed, 'slow');
});

test('MCP omits incompatible OpenCode workers from the roster and explains them in the full capability report', async t => {
  const {child} = await serveInTempWorkspace(t, 'sidekick-incompatible-roster-', async workspace => {
    const fake = path.join(workspace, 'old.mjs');
    await writeFile(fake, "console.log('--model --agent --format');");
    return {SIDEKICK_OPENCODE_BIN:fake, SIDEKICK_OPENCODE_CLI:'1'};
  });
  const list = await rpc(child, {jsonrpc:'2.0', id:1, method:'tools/list', params:{}});
  const description = list.result.tools.find(tool => tool.name === 'delegate').description;
  assert.doesNotMatch(description, /oc-(deepseek|nemotron)\(/);
  assert.match(description, /groq\(/);
  const call = await rpc(child, {jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'capabilities', arguments:{view:'full'}}});
  const openCode = JSON.parse(call.result.content[0].text).filter(route => route.platform === 'opencode');
  assert.ok(openCode.length > 0);
  for (const route of openCode) {
    assert.equal(route.enabled, false);
    assert.match(route.unavailableReason, /--standalone/);
  }
});

test('both MCP surfaces explain an empty roster: blocked until reset, on cooldown, or both', async t => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'sidekick-roster-'));
  t.after(() => rm(workspace, {recursive: true, force: true}));
  // doctor-style fake: OpenCode counts as installed because the file exists; serve never runs it here.
  const fakeOpenCode = path.join(workspace, 'opencode.mjs');
  await writeFile(fakeOpenCode, openCodeHelp + "throw Error('must not run beyond --help');");
  const routes = JSON.parse(await readFile(new URL('./routes.json', import.meta.url), 'utf8'));
  const route = id => routes.find(r => r.id === id);
  const now = Date.now();
  const charge = id => ({time: new Date(now - 60000).toISOString(), route: route(id).profile, model: route(id).model,
    error: 'OpenCode reported a positive cost', reason: 'paid_usage_reported'});
  const limit = id => ({time: new Date(now - 60000).toISOString(), route: route(id).profile, model: route(id).model,
    error: 'Provider HTTP 429', reason: 'rate_limited', cooldown: now + 2 * 3600000, cooldownBasis: 'retry-after',
    providerDeadline: true, cooldownObservedAt: now - 60000});
  const keyed = ['nemotron', 'groq', 'groq-vision', 'laguna'], openCode = ['oc-deepseek', 'oc-nemotron'];
  const noKeys = {SIDEKICK_GROQ_FREE_KEY: '', SIDEKICK_NVIDIA_FREE_KEY: ''};
  const withOpenCode = {SIDEKICK_OPENCODE_CLI: '1', SIDEKICK_OPENCODE_BIN: fakeOpenCode};
  let run = 0;
  async function descriptions(extra, records) {
    const memory = path.join(workspace, 'memory-' + (++run));
    await writeFile(memory, records.map(r => JSON.stringify(r)).join('\n') + (records.length ? '\n' : ''));
    const out = {};
    for (const surface of ['lean', 'full']) {
      const child = spawn(process.execPath, [bin, 'serve', '--workspace', workspace], {
        env: {...env, ...extra, SIDEKICK_MEMORY: memory, ...(surface === 'full' ? {SIDEKICK_TOOLS: 'full'} : {})}, stdio: ['pipe', 'pipe', 'inherit']});
      child.stdout.setEncoding('utf8');
      try {
        await rpc(child, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
        const list = await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}});
        out[surface] = {delegate: list.result.tools.find(tool => tool.name === 'delegate').description, size: JSON.stringify(list.result).length};
        if (surface === 'full') out.spawn = list.result.tools.find(tool => tool.name === 'spawn').description;
      } finally { child.kill(); }
    }
    assert.ok(out.lean.size < 4000, 'lean tool list stays under ~1K tokens: ' + out.lean.size);
    return out;
  }
  // Both surfaces end with the same short roster note; check its meaning, not every word.
  function note(out) {
    const lean = out.lean.delegate.slice(out.lean.delegate.indexOf('No free model is ready'));
    assert.ok(lean.startsWith('No free model is ready'), out.lean.delegate);
    assert.ok(out.full.delegate.endsWith(lean) && out.spawn.endsWith(lean), 'full delegate and spawn share the lean note');
    for (const avoided of [/rate-limited/, /natively/, /only the user/i, /do not run/i, /returns retryAt/])
      assert.doesNotMatch(lean, avoided);
    return lean;
  }
  const blockedNote = (text, ids) => {
    assert.ok(text.includes(ids.join(', ') + ' blocked'), text);
    assert.match(text, /positive cost; review it with the user before free-sidekick reset <route>/);
  };
  const cooldownNote = text => assert.match(text, /on cooldown; check retryAt when present\.$/);
  // Blocked only: the only enabled routes are OpenCode routes blocked after a reported charge.
  const blocked = note(await descriptions({...noKeys, ...withOpenCode}, openCode.map(charge)));
  blockedNote(blocked, openCode);
  assert.doesNotMatch(blocked, /cooldown|retryAt/);
  // Cooldown only (two hours, beyond the one-hour horizon).
  const cooling = note(await descriptions({}, keyed.map(limit)));
  cooldownNote(cooling);
  assert.match(cooling, /all on cooldown/);
  assert.doesNotMatch(cooling, /blocked|reset/);
  // A cooldown that is not a rate limit (a consent wait) reads the same.
  const consent = note(await descriptions({}, keyed.map(id => ({...limit(id), reason: 'consent_required', cooldownBasis: 'consent-required'}))));
  cooldownNote(consent);
  // Mixed: OpenCode routes blocked, keyed routes on cooldown.
  const mixed = note(await descriptions(withOpenCode, [...openCode.map(charge), ...keyed.map(limit)]));
  blockedNote(mixed, openCode);
  assert.match(mixed, /the rest on cooldown/);
  cooldownNote(mixed);
  // One blocked route, the other OpenCode route only on cooldown.
  const single = note(await descriptions(withOpenCode, [charge('oc-deepseek'), limit('oc-nemotron'), ...keyed.map(limit)]));
  blockedNote(single, ['oc-deepseek']);
  assert.doesNotMatch(single, /oc-nemotron/);
  // A route both blocked and on cooldown is reported as blocked, since only a reset lifts it.
  blockedNote(note(await descriptions({...noKeys, ...withOpenCode}, [charge('oc-deepseek'), limit('oc-deepseek'), charge('oc-nemotron')])), openCode);
  // Within the one-hour horizon, a short cooldown leaves routes listed, each tagged as cooling.
  const shortLimit = id => ({...limit(id), cooldown: now + 30 * 60000});
  const compactTag = (text, id) => new RegExp('(^|[\\s:])' + id + '\\(([^)]*)\\)').exec(text)?.[2];
  const detailedTag = (text, id) => new RegExp('(?:^|[\\s:])' + id + ' = ([^|]+)').exec(text)?.[1];
  const short = await descriptions({}, keyed.map(shortLimit));
  assert.match(short.lean.delegate, /Models \(route IDs for onlyRoute or prefer\): .*groq\(/);
  assert.match(short.full.delegate, /Free models: .*groq = /);
  assert.doesNotMatch(short.full.delegate, /Free models now:/, 'a cooling route changes the heading');
  for (const text of [short.lean.delegate, short.spawn]) assert.match(compactTag(text, 'groq') ?? '', /cooldown/);
  assert.match(detailedTag(short.full.delegate, 'groq') ?? '', /cooldown/);
  // Mixed: one keyed route cooling briefly, the others ready; each is tagged on its own.
  const mixedShort = await descriptions({}, [shortLimit('groq')]);
  for (const text of [mixedShort.lean.delegate, mixedShort.spawn]) {
    assert.match(compactTag(text, 'groq') ?? '', /cooldown/, text);
    assert.doesNotMatch(compactTag(text, 'nemotron') ?? 'missing', /cooldown|missing/, text);
  }
  assert.match(mixedShort.full.delegate, /Free models: /);
  assert.doesNotMatch(mixedShort.full.delegate, /Free models now:/);
  assert.match(detailedTag(mixedShort.full.delegate, 'groq') ?? '', /cooldown/);
  assert.doesNotMatch(detailedTag(mixedShort.full.delegate, 'nemotron') ?? 'missing', /cooldown|missing/);
  // Preserved: a working roster lists only ready routes, and an unconfigured setup keeps its wording.
  const working = await descriptions(withOpenCode, [charge('oc-deepseek')]);
  assert.match(working.lean.delegate, /Models \(route IDs for onlyRoute or prefer\): .*oc-nemotron\(/);
  assert.doesNotMatch(working.lean.delegate, /oc-deepseek|reset/);
  assert.match(working.full.delegate, /Free models now: .*oc-nemotron = /);
  // All listed routes ready: the existing heading and no cooldown tags.
  assert.doesNotMatch(working.full.delegate, /cooldown/);
  assert.doesNotMatch(working.lean.delegate, /cooldown/);
  // The full surface's spawn carries the lean route list, not a second copy of the detailed model cards.
  assert.match(working.spawn, /Models \(route IDs for onlyRoute or prefer\): .*oc-nemotron\(/);
  assert.doesNotMatch(working.spawn, /oc-deepseek/, 'a blocked route is not offered');
  assert.doesNotMatch(working.spawn, /Free models now:| = /, 'no detailed model cards');
  assert.ok(working.spawn.length < working.full.delegate.length,
    `spawn (${working.spawn.length}) is shorter than full delegate (${working.full.delegate.length})`);
  const unconfigured = await descriptions(noKeys, []);
  assert.match(unconfigured.lean.delegate, /No free model is available right now\.$/);
  assert.match(unconfigured.full.delegate, /No free model is configured yet\. Run `free-sidekick doctor` for setup steps\.$/);
});

test('follow_up returns compact views on the lean surface, for new and replayed turns, and full views on request', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-follow-up-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const workspace = path.join(dir, 'ws');
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'build.log'), 'step 1 ok\nERROR E42 disk full\n');
  // A provider stub loaded into the server process: it answers like a free model and counts requests.
  const netLog = path.join(dir, 'net.log');
  await writeFile(path.join(dir, 'stub.mjs'), `import {appendFileSync} from 'node:fs';
globalThis.fetch=async(url,opts)=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
  if(!opts?.body) throw Error('offline');
  const body=JSON.parse(opts.body), last=body.messages.at(-1);
  const message=body.tools && last.role!=='tool'
    ? {role:'assistant',tool_calls:[{id:'c1',type:'function',function:{name:'read_file',arguments:JSON.stringify({file:'build.log'})}}]}
    : {role:'assistant',content:'build.log:2 ERROR E42 disk full'};
  return new Response(JSON.stringify({model:body.model,choices:[{message,finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:2}}),{headers:{'content-type':'application/json'}});};`);
  const requests = async () => (await readFile(netLog, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
  async function session(surface) {
    const child = spawn(process.execPath, [bin, 'serve', '--workspace', workspace], {stdio: ['pipe', 'pipe', 'inherit'], env: {...env,
      SIDEKICK_NVIDIA_FREE_KEY: '', SIDEKICK_MEMORY: path.join(dir, 'memory-' + surface), SIDEKICK_TOOLS: surface === 'full' ? 'full' : '',
      NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'stub.mjs')).href}});
    child.stdout.setEncoding('utf8');
    t.after(() => child.kill());
    let id = 0;
    const call = async (name, args) => {
      const reply = await rpc(child, {jsonrpc: '2.0', id: ++id, method: 'tools/call', params: {name, arguments: args}});
      return reply.result.isError ? {error: reply.result.content[0].text} : JSON.parse(reply.result.content[0].text);
    };
    await rpc(child, {jsonrpc: '2.0', id: ++id, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
    const tools = (await rpc(child, {jsonrpc: '2.0', id: ++id, method: 'tools/list', params: {}})).result.tools;
    assert.equal(tools.find(tool => tool.name === 'follow_up').inputSchema.properties.compact.type, 'boolean', surface);
    const first = await call('delegate', {task: 'First error?', files: ['build.log']});
    assert.equal(first.status, 'completed', JSON.stringify(first));
    const followUp = {delegationId: first.delegationId, afterTurn: 1, task: 'Which line?'};
    const started = await call('follow_up', followUp);
    const [finished] = (await call('wait_many', {delegationIds: [first.delegationId], timeoutMs: 20000})).workers;
    assert.equal(finished.status, 'completed');
    const before = await requests();
    return {call, followUp, started, finished, before};
  }
  // Lean (default) surface.
  const lean = await session('lean');
  assert.equal(lean.started.attempts, undefined, 'new turn is compact');
  assert.equal(typeof lean.started.attemptCount, 'number');
  const replay = await lean.call('follow_up', lean.followUp);
  assert.equal(replay.attempts, undefined, 'replay is compact');
  assert.equal(replay.turn, 2);
  assert.equal(replay.answer, lean.finished.answer);
  const fullReplay = await lean.call('follow_up', {...lean.followUp, compact: false});
  assert.ok(Array.isArray(fullReplay.attempts) && fullReplay.attempts.length > 0, 'compact:false opts into full attempts');
  assert.equal(await requests(), lean.before, 'replays start no worker and send no provider request');
  // Inherited restrictions still apply; compact alone is not a restriction change.
  assert.match((await lean.call('follow_up', {...lean.followUp, afterTurn: 2, task: 'Another?', nativeFallback: true})).error, /inherits nativeFallback/);
  // Full surface: unchanged unless compact:true is passed.
  const full = await session('full');
  assert.ok(Array.isArray(full.started.attempts), 'full surface keeps the full view');
  assert.ok((await full.call('follow_up', full.followUp)).attempts.length > 0);
  const compactReplay = await full.call('follow_up', {...full.followUp, compact: true});
  assert.equal(compactReplay.attempts, undefined);
  assert.equal(typeof compactReplay.attemptCount, 'number');
  assert.equal(await requests(), full.before);
});

test('when the host stops reading output, serve cancels a running OpenCode worker and removes its staged inputs', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-broken-output-'));
  t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5}));
  const workspace = path.join(dir, 'ws');
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'build.log'), 'step 1 ok\nERROR E42 disk full\n');
  // Synthetic OpenCode CLI: records its pid and working folder, then stays busy. It gets an allowlisted
  // environment, so the paths are written into the script.
  const info = path.join(dir, 'worker.json');
  await writeFile(path.join(dir, 'opencode.mjs'), `${openCodeHelp}import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(info)}, JSON.stringify({pid: process.pid, cwd: process.cwd()}));
setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 30000);`);
  await writeFile(path.join(dir, 'offline.mjs'), "globalThis.fetch = async () => { throw Error('offline'); };");
  const memory = path.join(dir, 'memory');
  const server = spawn(process.execPath, [bin, 'serve', '--workspace', workspace], {stdio: ['pipe', 'pipe', 'ignore'], env: {...env,
    SIDEKICK_GROQ_FREE_KEY: '', SIDEKICK_NVIDIA_FREE_KEY: '', SIDEKICK_OPENCODE_CLI: '1', SIDEKICK_OPENCODE_BIN: path.join(dir, 'opencode.mjs'),
    SIDEKICK_MEMORY: memory, NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'offline.mjs')).href}});
  server.stdout.setEncoding('utf8');
  let worker;
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  t.after(() => { if (worker && alive(worker.pid)) process.kill(worker.pid); if (server.exitCode === null) server.kill(); });
  const exited = new Promise(resolve => server.once('exit', code => resolve(code)));
  await rpc(server, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  const reply = await rpc(server, {jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'delegate',
    arguments: {task: 'First error?', files: ['build.log'], onlyRoute: 'oc-deepseek', background: true}}});
  assert.equal(JSON.parse(reply.result.content[0].text).status, 'running');
  const deadline = Date.now() + 15000;
  while (!worker && Date.now() < deadline) { try { worker = JSON.parse(await readFile(info, 'utf8')); } catch { await new Promise(r => setTimeout(r, 50)); } }
  assert.ok(worker && alive(worker.pid), 'the worker is running');
  const staged = path.dirname(worker.cwd);
  assert.ok(readFileSync(path.join(worker.cwd, 'inputs', '1.txt'), 'utf8').includes('E42'), 'inputs were staged');
  // The host stops reading the server's output but keeps its input open; the next reply hits the broken pipe.
  server.stdout.destroy();
  server.stdin.write(JSON.stringify({jsonrpc: '2.0', id: 3, method: 'ping'}) + '\n');
  // The watchdog stays referenced while waiting, so a hung server still fails the test after 10 s, and is
  // cleared once the race settles so it never keeps the test process alive afterwards.
  let watchdog;
  const code = await Promise.race([exited, new Promise(resolve => { watchdog = setTimeout(() => resolve('timeout'), 10000); })])
    .finally(() => clearTimeout(watchdog));
  assert.equal(code, 0, 'the server exits by itself');
  for (let i = 0; i < 30 && alive(worker.pid); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(alive(worker.pid), false, 'the worker was stopped');
  assert.equal((await import('node:fs')).existsSync(staged), false, 'staged input copies were removed');
  assert.match(await readFile(memory, 'utf8'), /"kind":"route_cancelled"/, 'the cancel was recorded');
});

test('at stdin EOF, serve answers pending requests, then cancels background OpenCode work and removes staged inputs', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sidekick-eof-'));
  t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5}));
  const workspace = path.join(dir, 'ws');
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'build.log'), 'step 1 ok\nERROR E42 disk full\n');
  await writeFile(path.join(dir, 'offline.mjs'), "globalThis.fetch = async () => { throw Error('offline'); };");
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // One run: start a background OpenCode job, optionally send a final request that is still pending, close stdin.
  async function run(name, {finalWaitMs, graceMs}) {
    const info = path.join(dir, name + '-worker.json'), memory = path.join(dir, name + '-memory');
    // Synthetic OpenCode CLI: records its pid and working folder, then stays busy.
    await writeFile(path.join(dir, name + '-opencode.mjs'), `${openCodeHelp}import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(info)}, JSON.stringify({pid: process.pid, cwd: process.cwd()}));
setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 30000);`);
    const server = spawn(process.execPath, [bin, 'serve', '--workspace', workspace], {stdio: ['pipe', 'pipe', 'ignore'], env: {...env,
      SIDEKICK_GROQ_FREE_KEY: '', SIDEKICK_NVIDIA_FREE_KEY: '', SIDEKICK_OPENCODE_CLI: '1', SIDEKICK_OPENCODE_BIN: path.join(dir, name + '-opencode.mjs'),
      SIDEKICK_MEMORY: memory, ...(graceMs ? {SIDEKICK_CLOSE_GRACE_MS: String(graceMs)} : {}),
      NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'offline.mjs')).href}});
    server.stdout.setEncoding('utf8');
    let out = '', worker;
    server.stdout.on('data', chunk => out += chunk);
    t.after(() => { if (worker && alive(worker.pid)) process.kill(worker.pid); if (server.exitCode === null) server.kill(); });
    const exited = new Promise(resolve => server.once('exit', code => resolve(code)));
    await rpc(server, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
    const started = await rpc(server, {jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'delegate',
      arguments: {task: 'First error?', files: ['build.log'], onlyRoute: 'oc-deepseek', background: true}}});
    const delegationId = JSON.parse(started.result.content[0].text).delegationId;
    for (let i = 0; i < 300 && !worker; i++) { try { worker = JSON.parse(await readFile(info, 'utf8')); } catch { await sleep(50); } }
    assert.ok(worker && alive(worker.pid), name + ': the background worker is running');
    if (finalWaitMs) server.stdin.write(JSON.stringify({jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: {name: 'wait_many', arguments: {delegationIds: [delegationId], timeoutMs: finalWaitMs}}}) + '\n');
    server.stdin.end();
    const closedAt = Date.now();
    let watchdog;
    const code = await Promise.race([exited, new Promise(resolve => { watchdog = setTimeout(() => resolve('timeout'), 15000); })])
      .finally(() => clearTimeout(watchdog));
    const elapsed = Date.now() - closedAt;
    assert.equal(code, 0, name + ': the server exits by itself');
    for (let i = 0; i < 30 && alive(worker.pid); i++) await sleep(100);
    assert.equal(alive(worker.pid), false, name + ': the background worker was stopped');
    assert.equal((await import('node:fs')).existsSync(path.dirname(worker.cwd)), false, name + ': staged input copies were removed');
    assert.match(await readFile(memory, 'utf8'), /"kind":"route_cancelled"/, name + ': the cancel was recorded');
    const replies = out.split('\n').filter(Boolean).map(line => JSON.parse(line));
    return {elapsed, final: replies.find(reply => reply.id === 3)};
  }
  // A final request accepted before EOF is answered in full, then the background job is cancelled.
  const pending = await run('pending', {finalWaitMs: 1000});
  assert.equal(JSON.parse(pending.final.result.content[0].text).workers[0].status, 'running', 'the pending reply was delivered');
  assert.ok(pending.elapsed >= 900, 'the server waited for the pending reply');
  // No pending request: shut down at once.
  const idle = await run('idle', {});
  assert.ok(idle.elapsed < 5000, 'idle EOF shuts down promptly: ' + idle.elapsed);
  // A pending request that outlasts the grace period: the bounded grace still cancels and cleans up.
  const slow = await run('grace', {finalWaitMs: 20000, graceMs: 300});
  assert.ok(slow.elapsed < 8000, 'the grace period bounds shutdown: ' + slow.elapsed);
});

test('Codex reinstall replaces only the managed table and keeps unrelated TOML, including look-alike text', async t => {
  const {dir: workspace} = await ownedTempDir(t, 'sidekick-codex-toml-');
  await mkdir(path.join(workspace, '.codex'));
  const userBefore = [
    'model = "gpt-5"',
    'notes = """',
    '[mcp_servers.free-sidekick]',
    '# free-sidekick:start',
    'still inside the string \\"""',
    '"""',
    "banner = '''",
    '[[not.an.array]]',
    "'''",
    '',
    '# Hand-written entry, kept before the table it describes',
  ];
  const legacy = [
    "[mcp_servers.'free-sidekick'] # added by hand",
    'command = "old-node"',
    'args = ["old"]',
    "[mcp_servers.'free-sidekick'.env] # old env",
    'X = "1"',
  ];
  const userAfter = [
    '',
    '# Notes about the next server stay with it.',
    '[mcp_servers."odd]name#x"] # trailing comment',
    'command = "odd-tool"',
    '',
    '[[profiles]]',
    'name = "a"',
    '',
    '[[profiles]]',
    'name = "b"',
    '',
    '[mcp_servers.other] # neighbour',
    'command = "other-tool"',
  ];
  const config = path.join(workspace, '.codex', 'config.toml');
  await writeFile(config, [...userBefore, ...legacy, ...userAfter, ''].join('\n'));
  const install = () => execFileSync(process.execPath, [bin, 'install', '--workspace', workspace, '--host', 'codex'], {env, encoding: 'utf8'});
  install();
  const first = await readFile(config, 'utf8');
  // Everything except the legacy managed table is kept, byte for byte and in order; the managed block follows.
  const [user, managed] = first.split('# free-sidekick:start (managed by `free-sidekick install`)\n');
  assert.equal(user, [...userBefore, ...userAfter, '', ''].join('\n'));
  assert.ok(managed.startsWith('[mcp_servers.free-sidekick]\ncommand = '+JSON.stringify(process.execPath)+'\nargs = ['));
  assert.match(managed,/^args = \[.*"serve", "--workspace"/m);
  assert.doesNotMatch(first, /old-node|X = "1"/);
  // One real managed header: the other occurrence is inside the multi-line string.
  assert.equal(first.split('\n').filter(line => line === '[mcp_servers.free-sidekick]').length, 2);
  assert.equal((first.match(/# free-sidekick:start/g) ?? []).length, 2, 'the marker-like line inside the string is kept');
  install();
  assert.equal(await readFile(config, 'utf8'), first, 'a second install changes nothing');
});
test('Codex install refuses a dotted or inline free-sidekick definition and writes nothing', async t => {
  const {dir} = await ownedTempDir(t, 'sidekick-codex-refuse-');
  const layouts = {
    'dotted-root': 'model = "gpt-5"\nmcp_servers.free-sidekick.command = "old"\n',
    'inline': '[mcp_servers]\nfree-sidekick = { command = "old", args = [] }\nother = { command = "x" }\n',
    'dotted-in-table': '[mcp_servers]\n"free-sidekick".command = "old"\n',
    'sealed-root': 'model = "gpt-5"\nmcp_servers = { other = { command = "x" } }\n',
  };
  for (const [name, text] of Object.entries(layouts)) {
    const workspace = path.join(dir, name);
    await mkdir(path.join(workspace, '.codex'), {recursive: true});
    await writeFile(path.join(workspace, '.codex', 'config.toml'), text);
    const {spawnSync} = await import('node:child_process');
    const run = spawnSync(process.execPath, [bin, 'install', '--workspace', workspace], {env, encoding: 'utf8'});
    assert.equal(run.status, 1, name);
    assert.match(run.stderr, name === 'sealed-root'
      ? /assigns mcp_servers as a single value on line 2.*left the file unchanged\. Expand it into tables.*run install again/s
      : /defines mcp_servers\.free-sidekick on line \d+ with dotted keys or an inline table.*run install again/s, name);
    assert.equal(await readFile(path.join(workspace, '.codex', 'config.toml'), 'utf8'), text, name + ': config unchanged');
    for (const file of ['.mcp.json', 'CLAUDE.md', 'AGENTS.md']) assert.equal(existsSync(path.join(workspace, file)), false, `${name}: no ${file}`);
  }
});
test('Codex install keeps dotted unrelated servers, nested array values and Windows line endings', async t => {
  const {dir: workspace} = await ownedTempDir(t, 'sidekick-codex-layouts-');
  await mkdir(path.join(workspace, '.codex'));
  const user = ['mcp_servers.other.command = "x"', 'matrix = [', '  [1],', '  [2]', ']', '', '[profiles.a]', 'mcp_servers.free-sidekick = 1', ''];
  const managed = ['[mcp_servers.free-sidekick]', 'command = "old"', '[[mcp_servers.free-sidekick.extra]]', 'name = "old extra"'];
  const config = path.join(workspace, '.codex', 'config.toml');
  await writeFile(config, [...user, ...managed, ''].join('\r\n'));
  execFileSync(process.execPath, [bin, 'install', '--workspace', workspace, '--host', 'codex'], {env});
  const text = await readFile(config, 'utf8');
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false, 'Windows line endings kept');
  const [kept, block] = text.split('# free-sidekick:start (managed by `free-sidekick install`)\r\n');
  assert.equal(kept, [...user.slice(0, -1), '', ''].join('\r\n'), 'dotted keys, nested arrays and the unrelated [profiles.a] key kept');
  assert.doesNotMatch(text, /old extra|command = "old"/, 'the managed array of tables was replaced too');
  assert.ok(block.startsWith('[mcp_servers.free-sidekick]\r\ncommand = '+JSON.stringify(process.execPath)+'\r\n'));
});
test('install registers node for both hosts, replaces a legacy pwsh block and is idempotent', async t => {
  const {dir: workspace} = await ownedTempDir(t, 'sidekick install with spaces-');
  await mkdir(path.join(workspace, '.codex'));
  await writeFile(path.join(workspace, '.codex', 'config.toml'), [
    'model = "gpt-5"', '', '[mcp_servers.free-sidekick]', 'command = "C:\\\\gone\\\\pwsh.exe"', 'args = []',
    '[mcp_servers.free-sidekick.env]', 'SIDEKICK_MEMORY = "x"', '', '[mcp_servers.other]', 'command = "other"', ''].join('\n'));
  await writeFile(path.join(workspace, 'CLAUDE.md'), '# Project rules\n\nKeep this.\n');
  await writeFile(path.join(workspace, '.mcp.json'), JSON.stringify({mcpServers: {other: {command: 'x'}}}));
  let printed;
  for (let run = 0; run < 2; run++) printed = execFileSync(process.execPath, [bin, 'install', '--workspace', workspace, '--fallback', 'FreeOnly'], {env, encoding: 'utf8'});
  const command = printed.split('To check providers from this directory, run:\n')[1]?.trimEnd();
  assert.ok(command, printed);
  assert.match(command, /^  node .+ doctor --workspace /);
  assert.ok(command.includes(workspace), command);
  assert.doesNotMatch(command, /<project>/);
  const mcp = JSON.parse(await readFile(path.join(workspace, '.mcp.json'), 'utf8'));
  assert.equal(mcp.mcpServers.other.command, 'x');
  assert.equal(mcp.mcpServers['free-sidekick'].command, process.execPath);
  assert.deepEqual(mcp.mcpServers['free-sidekick'].args.slice(1), ['serve', '--workspace', workspace]);
  const toml = await readFile(path.join(workspace, '.codex', 'config.toml'), 'utf8');
  assert.equal(toml.match(/\[mcp_servers\.free-sidekick\]/g).length, 1);
  assert.doesNotMatch(toml, /pwsh|SIDEKICK_MEMORY = "x"/);
  assert.match(toml, /model = "gpt-5"/);
  assert.match(toml, /\[mcp_servers\.other\]\ncommand = "other"/);
  assert.ok(toml.includes('command = '+JSON.stringify(process.execPath)));
  const forwarded = JSON.parse(toml.match(/^env_vars = (.+)$/m)[1]);
  for (const key of ['SIDEKICK_ENV_FILE', 'SIDEKICK_OPENCODE_BIN', 'SIDEKICK_OPENCODE_CLI'])
    assert.ok(forwarded.includes(key), key);
  const claude = await readFile(path.join(workspace, 'CLAUDE.md'), 'utf8');
  assert.match(claude, /^# Project rules\n\nKeep this\./);
  assert.equal(claude.match(/free-sidekick:start/g).length, 1);
  assert.match(await readFile(path.join(workspace, '.agents', 'skills', 'free-sidekick', 'SKILL.md'), 'utf8'), /^---\s*\r?\nname: free-sidekick/);
  assert.equal(await readFile(path.join(workspace, '.sidekick', 'fallback-policy'), 'utf8'), 'FreeOnly');
});

test('installed host instructions match the skill on targeted search and the lean tool surface', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'sidekick-guidance-'));
  try {
    execFileSync(process.execPath, [bin, 'install', '--workspace', workspace], {env});
    const block = text => text.replace(/\r\n/g, '\n').match(/<!-- free-sidekick:start -->\n([\s\S]*?)\n<!-- free-sidekick:end -->/)[1];
    const claude = block(await readFile(path.join(workspace, 'CLAUDE.md'), 'utf8'));
    const agents = block(await readFile(path.join(workspace, 'AGENTS.md'), 'utf8'));
    assert.equal(agents, claude);
    // Same default as the skill: known strings are searched first; explicit requests, native replacement and parallel work stay.
    assert.match(claude, /known error string or name narrows a large log to a few lines, search for it yourself first/);
    assert.match(claude, /instead of starting a native subagent, and whenever the user asks you to/);
    assert.match(claude, /`background: true` \(or `spawn` where listed\) and collect results with `wait_many`/);
    assert.match(await readFile(new URL('./skills/free-sidekick/SKILL.md', import.meta.url), 'utf8'), /try a targeted native search first/);
    // The repository's tracked host copies are what a fresh install writes.
    for (const file of ['CLAUDE.md', 'AGENTS.md'])
      assert.equal(block(await readFile(new URL('./' + file, import.meta.url), 'utf8')), claude, file);
    for (const host of ['.claude', '.agents']) for (const name of ['SKILL.md', 'MODELS.md', 'REFERENCE.md', 'WORKER-RECOVERY.md','validate-batch.mjs']) {
      const installed = await readFile(path.join(workspace, host, 'skills', 'free-sidekick', name), 'utf8');
      const tracked = await readFile(new URL(`./${host}/skills/free-sidekick/${name}`, import.meta.url), 'utf8');
      assert.equal(tracked.replace(/\r\n/g, '\n'), installed.replace(/\r\n/g, '\n'), host + '/' + name);
    }
  } finally {await rm(workspace, {recursive: true, force: true});}
});

test('invalid install options fail before changing the workspace',async()=>{
  const workspace=await mkdtemp(path.join(tmpdir(),'minions-invalid-install-'));
  try {
    for(const [flag,value] of [['--fallback','invalid'],['--host','codex,typo'],['--scope','typo']]){
      for(const command of [['install'],['connect'],['connect','openrouter']]) {
        assert.throws(()=>execFileSync(process.execPath,[bin,...command,'--workspace',workspace,flag,value],
          {env,stdio:'pipe',timeout:5000}),error=>error.status===1 && String(error.stderr).includes(flag));
        assert.deepEqual(await readdir(workspace),[]);
      }
    }
  } finally {await rm(workspace,{recursive:true,force:true});}
});
test('install rejects ambiguous targets before writing project or user configuration',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'minions-install-target-'));
  const home=path.join(root,'home'), cwd=path.join(root,'cwd'), target=path.join(root,'target');
  try {
    await Promise.all([mkdir(home),mkdir(cwd),mkdir(target)]);
    const isolated={...env,HOME:home,USERPROFILE:home,CODEX_HOME:home,CLAUDE_CONFIG_DIR:home};
    for (const [args,diagnostic] of [
      [['--workspce='+target],'--workspce'],
      [[target],'--workspace DIR'],
      [['--workspace='],'--workspace requires'],
      [['--workspace'],'--workspace requires'],
      [['--workspace',cwd,'--workspace='+target],'only once'],
      [['--scope','user','--workspce='+target],'--workspce'],
    ]) {
      assert.throws(()=>execFileSync(process.execPath,[bin,'install',...args],{cwd,env:isolated,stdio:'pipe'}),
        error=>error.status===1 && !error.stdout.length && String(error.stderr).includes(diagnostic));
      for (const dir of [cwd,target,home]) assert.deepEqual(await readdir(dir),[]);
    }
  } finally {await rm(root,{recursive:true,force:true});}
});
test('subcommand help flags print help before any command runs',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'minions-subcommand-help-'));
  try {
    const home=path.join(root,'home'),workspace=path.join(root,'workspace');
    await Promise.all([mkdir(home),mkdir(workspace)]);
    // Any network call or child process would mean the command ran instead of printing help.
    const guard=path.join(root,'guard.mjs');
    await writeFile(guard,`import cp from 'node:child_process';
      import {syncBuiltinESMExports} from 'node:module';
      globalThis.fetch=()=>process.exit(90);
      for(const name of ['spawn','spawnSync','exec','execFile','execFileSync','execSync']) cp[name]=()=>process.exit(91);
      syncBuiltinESMExports();`);
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
      NODE_OPTIONS:'--import='+pathToFileURL(guard).href};
    for(const args of [['connect','openrouter','--help','--workspace',workspace],['install','--workspace',workspace,'-h']]) {
      const output=execFileSync(process.execPath,[bin,...args],{env:childEnv,cwd:root,encoding:'utf8',stdio:'pipe',timeout:10000});
      assert.match(output,/^free-sidekick: zero-cost subagents/);
      assert.match(output,/connect openrouter --workspace DIR/);
      assert.deepEqual(await readdir(workspace),[],args.join(' ')+' wrote project files');
      assert.deepEqual(await readdir(home),[],args.join(' ')+' wrote user files');
    }
    for(const [args,diagnostic] of [
      [['connect','--runtim','local'], '--runtim'],
      [['connect','openrouter','--runtime','lmstudio'], '--runtime'],
      [['connect','opencode','--model=a','--model=b'], '--model'],
      [['connect',workspace], 'Use --workspace DIR to select the project directory'],
      [['connect','openrouter','extra'], 'Usage:'],
      [['connect','auto','--model='], '--model'],
    ]) {
      const rejected=spawnSync(process.execPath,[bin,...args,'--workspace',workspace],{env:childEnv,cwd:root,encoding:'utf8',timeout:5000});
      assert.equal(rejected.status,1,args.join(' '));
      assert.ok(rejected.stderr.includes(diagnostic),rejected.stderr);
      assert.equal(rejected.stdout,'');
      assert.deepEqual(await readdir(workspace),[]);
      assert.deepEqual(await readdir(home),[]);
    }
    // A value that merely contains --help is not a help request.
    assert.throws(()=>execFileSync(process.execPath,[bin,'install','--workspace',workspace,'--fallback=--help'],
      {env:childEnv,cwd:root,stdio:'pipe',timeout:10000}),error=>error.status===1 && String(error.stderr).includes('--fallback'));
    assert.deepEqual(await readdir(workspace),[]);
  } finally {await rm(root,{recursive:true,force:true,maxRetries:3});}
});
test('connect opencode probes only OpenCode routes in order and registers only after a matching receipt',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'minions-connect-opencode-'));
  try {
    const home=path.join(root,'home'),log=path.join(root,'probes.log'),fakeBin=path.join(root,'fake-opencode.mjs');
    await mkdir(home);
    await writeFile(fakeBin,openCodeHelp+'process.exit(92);');
    const ocRoutes=JSON.parse(readFileSync(new URL('./routes.json',import.meta.url),'utf8'))
      .filter(r=>r.platform==='opencode' && r.transport==='cli');
    assert.ok(ocRoutes.length>=2,'fixture needs two OpenCode routes');
    const [first,second]=ocRoutes;
    // Probes are simulated; any network call (Ollama discovery, OpenRouter) exits with 90.
    const mock=path.join(root,'mock.mjs');
    await writeFile(mock,`import cp from 'node:child_process';
      import {appendFileSync} from 'node:fs';
      import {syncBuiltinESMExports} from 'node:module';
      const original=cp.spawnSync;
      const plan=JSON.parse(process.env.TEST_PLAN);
      cp.spawnSync=(bin,args,...rest)=>{
        if(args?.[1]!=='probe') return original(bin,args,...rest);
        appendFileSync(process.env.TEST_LOG,args[2]+'\\n');
        if(rest[0]?.env?.SIDEKICK_OPENCODE_BIN!==process.env.SIDEKICK_OPENCODE_BIN) return {status:1,stdout:'wrong binary'};
        const receipt=plan[args[2]];
        return {status:receipt?.verified?0:1,stdout:JSON.stringify(receipt??{verified:false})};
      };
      syncBuiltinESMExports();
      globalThis.fetch=()=>process.exit(90);`);
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_OPENCODE_CLI:'1',SIDEKICK_OPENCODE_BIN:fakeBin,SIDEKICK_OLLAMA_MODEL:'',TEST_LOG:log,
      NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
    const connect=(workspace,plan,extra={})=>execFileSync(process.execPath,[bin,'connect','opencode','--workspace',workspace],
      {env:{...childEnv,TEST_PLAN:JSON.stringify(plan),...extra},cwd:root,encoding:'utf8',stdio:'pipe',timeout:20000});
    const probed=async()=>{const text=await readFile(log,'utf8').catch(()=>'');await rm(log,{force:true});return text.split('\n').filter(Boolean);};

    // A foreign provider on the first route is rejected; the second route's matching receipt registers the project.
    const success=path.join(root,'success');
    await mkdir(success);
    const output=connect(success,{
      [first.id]:{verified:true,served:{provider:'groq',model:first.model}},
      [second.id]:{verified:true,served:{provider:'opencode',model:second.model}}});
    // install prints the files it wrote before connect's JSON summary.
    const result=JSON.parse(output.slice(output.indexOf('{\n  "verified"')));
    assert.deepEqual(await probed(),[first.id,second.id]);
    assert.deepEqual(result.worker,{provider:'opencode',model:second.model});
    assert.deepEqual(result.registeredHosts.sort(),['claude','codex']);
    assert.deepEqual(result.previousAttempts,[{route:first.id,reason:'served_mismatch'}]);
    assert.doesNotMatch(output,/groq/,'no provider response details in the output');

    // A first-route success keeps the one-shot shape without previousAttempts.
    const oneShot=path.join(root,'one-shot');
    await mkdir(oneShot);
    // The verified executable remains available without the setup shell's override.
    const direct=connect(oneShot,{[first.id]:{verified:true,served:{provider:'opencode',model:first.model}}},{SIDEKICK_OPENCODE_BIN:''});
    assert.equal(JSON.parse(await readFile(path.join(home,'.free-sidekick','settings.json'),'utf8')).SIDEKICK_OPENCODE_BIN,fakeBin);
    const directResult=JSON.parse(direct.slice(direct.indexOf('{\n  "verified"')));
    assert.deepEqual(await probed(),[first.id]);
    assert.deepEqual(directResult.worker,{provider:'opencode',model:first.model});
    assert.equal(Object.hasOwn(directResult,'previousAttempts'),false);
    assert.deepEqual(Object.keys(directResult),['verified','worker','workspace','registered','registeredHosts']);
    assert.match(await readFile(path.join(success,'.mcp.json'),'utf8'),/free-sidekick/);
    assert.match(await readFile(path.join(success,'.codex','config.toml'),'utf8'),/mcp_servers\.free-sidekick/);

    // A mismatched model and an unverified probe leave the workspace untouched.
    const failure=path.join(root,'failure');
    await mkdir(failure);
    assert.throws(()=>connect(failure,{
      [first.id]:{verified:true,served:{provider:'opencode',model:'opencode/other-model-free'}},
      [second.id]:{verified:false}}),
      error=>error.status===1 && /No OpenCode route passed the read test/.test(error.stderr) && /served_mismatch/.test(error.stderr));
    assert.deepEqual(await probed(),[first.id,second.id]);
    assert.deepEqual(await readdir(failure),[]);

    // A disabled or missing CLI fails before any probe or registration.
    assert.throws(()=>connect(failure,{},{SIDEKICK_OPENCODE_CLI:'0'}),error=>error.status===1 && /SIDEKICK_OPENCODE_CLI=0/.test(error.stderr));
    assert.throws(()=>connect(failure,{},{SIDEKICK_OPENCODE_BIN:path.join(root,'missing-opencode'),PATH:''}),
      error=>error.status===1 && /OpenCode CLI not found/.test(error.stderr));
    assert.deepEqual(await probed(),[]);
    assert.deepEqual(await readdir(failure),[]);
  } finally {await rm(root,{recursive:true,force:true,maxRetries:3});}
});
test('connect opencode end to end skips saved Ollama and gateway settings in the real probe child',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'minions-opencode-e2e-'));
  try {
    const home=path.join(root,'home'),workspace=path.join(root,'workspace'),netLog=path.join(root,'network.log');
    await Promise.all([mkdir(home),mkdir(workspace)]);
    // Innocuous fake OpenCode CLI: reads its staged inputs and answers with the probe code.
    const fakeBin=path.join(root,'fake-opencode.mjs');
    await writeFile(fakeBin,`${openCodeHelp}import {readdirSync,readFileSync} from 'node:fs';
      const text=readdirSync('inputs').map(name=>readFileSync('inputs/'+name,'utf8')).join('\\n');
      const code=(text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)??[''])[0];
      const emit=event=>console.log(JSON.stringify(event));
      emit({type:'step_start'});emit({type:'tool_use',part:{tool:'read'}});
      emit({type:'step_finish',part:{reason:'tool-calls',cost:0,tokens:{input:1,output:1}}});
      emit({type:'step_start'});emit({type:'text',part:{text:'inputs/1.txt:1 '+code}});
      emit({type:'step_finish',part:{reason:'stop',cost:0,tokens:{input:1,output:1}}});`);
    // Every process in the chain logs any network request; Ollama and gateway checks would appear here.
    const guard=path.join(root,'network-guard.mjs');
    await writeFile(guard,`import {appendFileSync} from 'node:fs';
      globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');throw Error('network blocked in test');};`);
    const output=execFileSync(process.execPath,[bin,'connect','opencode','--workspace',workspace],{cwd:root,encoding:'utf8',stdio:'pipe',timeout:60000,
      env:{...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
        SIDEKICK_OPENCODE_CLI:'1',SIDEKICK_OPENCODE_BIN:fakeBin,SIDEKICK_OLLAMA_MODEL:'synthetic:unused',
        FREELLMAPI_URL:'http://127.0.0.1:9/',FREELLMAPI_ADMIN_TOKEN:'synthetic-admin',FREELLMAPI_API_KEY:'synthetic-key',
        NODE_OPTIONS:'--import='+pathToFileURL(guard).href}});
    const result=JSON.parse(output.slice(output.indexOf('{\n  "verified"')));
    assert.equal(result.worker.provider,'opencode');
    assert.deepEqual(result.registeredHosts.sort(),['claude','codex']);
    assert.equal(await readFile(netLog,'utf8').catch(()=>''),'','no Ollama, gateway or other network request');
    // Automatic setup also has to survive a host restart without the setup shell's executable override.
    const autoHome=path.join(root,'auto-home'),autoWorkspace=path.join(root,'auto-workspace');
    await Promise.all([mkdir(autoHome),mkdir(autoWorkspace)]);
    const autoEnv={HOME:autoHome,USERPROFILE:autoHome,LOCALAPPDATA:autoHome,APPDATA:autoHome,XDG_CONFIG_HOME:autoHome,
      SIDEKICK_OPENCODE_BIN:fakeBin,SIDEKICK_ENV_FILE:path.join(autoHome,'missing.env'),PATH:path.dirname(process.execPath),
      NODE_OPTIONS:'--import='+pathToFileURL(guard).href};
    for(const name of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[name]) autoEnv[name]=process.env[name];
    const connect=execFileSync(process.execPath,[bin,'connect','--workspace',autoWorkspace,'--host','codex'],
      {cwd:root,env:autoEnv,encoding:'utf8',timeout:30000});
    assert.equal(JSON.parse(connect.slice(connect.indexOf('{\n  "verified"'))).worker.provider,'opencode');
    delete autoEnv.SIDEKICK_OPENCODE_BIN;
    const probe=execFileSync(process.execPath,[bin,'probe','oc-nemotron','--workspace',autoWorkspace],
      {cwd:autoWorkspace,env:autoEnv,encoding:'utf8',timeout:30000});
    assert.equal(JSON.parse(probe.trim().split(/\r?\n/).at(-1)).verified,true);

  } finally {await rm(root,{recursive:true,force:true,maxRetries:3});}
});
test('connect opencode and doctor refuse an OpenCode CLI without the isolation options, sending it no work',async t=>{
  const {dir:root}=await ownedTempDir(t,'minions-old-opencode-');
  const home=path.join(root,'home'),workspace=path.join(root,'workspace'),ran=path.join(root,'ran.txt');
  await Promise.all([mkdir(home),mkdir(workspace)]);
  // Like npm opencode-ai 1.19.6: "run --help" lists neither --standalone nor --archived.
  const oldBin=path.join(root,'old-opencode.mjs');
  await writeFile(oldBin,"if (process.argv.includes('--help')) { console.log("+
    JSON.stringify('Usage: opencode run [message..]\n  --model, -m\n  --agent\n  --format')+"); process.exit(0); }\n"+
    "import {appendFileSync} from 'node:fs'; appendFileSync("+JSON.stringify(ran)+",'ran');");
  await writeFile(path.join(root,'offline.mjs'),"globalThis.fetch = async () => { throw Error('offline'); };");
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_OPENCODE_CLI:'1',SIDEKICK_OPENCODE_BIN:oldBin,SIDEKICK_GROQ_FREE_KEY:'',SIDEKICK_NVIDIA_FREE_KEY:'',
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(root,'offline.mjs')).href};
  const {spawnSync}=await import('node:child_process');
  const connect=spawnSync(process.execPath,[bin,'connect','opencode','--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:60000});
  assert.equal(connect.status,1,connect.stdout);
  assert.match(connect.stderr,/does not list --standalone, --archived in "opencode run --help".*will not use this version.*Nothing was registered\./s);
  assert.deepEqual(await readdir(workspace),[],'nothing registered');
  const doctor=spawnSync(process.execPath,[bin,'doctor','--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:60000});
  assert.match(doctor.stdout,/ !! OpenCode CLI found, but Minions will not use it: OpenCode at .* does not list --standalone, --archived/);
  assert.doesNotMatch(doctor.stdout,/ ok OpenCode CLI found/);

  assert.match(doctor.stdout,/ !! 0 free model route\(s\) enabled, 0 ready to try/);
  assert.doesNotMatch(doctor.stdout,/^\s+opencode\s+oc-/m);
  // An unusable CLI does not hide other configured workers.
  const keyed=spawnSync(process.execPath,[bin,'doctor','--workspace',workspace],
    {env:{...childEnv,SIDEKICK_GROQ_FREE_KEY:'synthetic-groq'},encoding:'utf8',timeout:60000});
  assert.equal(keyed.status,0,keyed.stderr);
  const ready=keyed.stdout.split('\n').filter(line=>line.includes(' ready_to_try '));
  assert.ok(ready.length>0 && ready.every(line=>/^\s+groq\s/.test(line)),keyed.stdout);
  assert.ok(keyed.stdout.includes(ready.length+' ready to try'),keyed.stdout);
  assert.equal(existsSync(ran),false,'only --help ever ran');
});
test('skill upgrades update managed files and preserve local or legacy edits',async()=>{
  const workspace=await mkdtemp(path.join(tmpdir(),'minions-skill-upgrade-'));
  try {
    const dir=path.join(workspace,'.agents','skills','free-sidekick');
    const skill=path.join(dir,'SKILL.md'), ref=path.join(dir,'REFERENCE.md');
    const install=()=>execFileSync(process.execPath,[bin,'install','--host','codex','--workspace',workspace],{env,stdio:'pipe'});
    await mkdir(dir,{recursive:true});
    const foreign='---\nname: free-sidekick-custom\n---\nPersonal guide\n';
    await writeFile(skill,foreign);
    install();
    assert.equal(await readFile(skill,'utf8'),foreign);
    await assert.rejects(readFile(ref),{code:'ENOENT'});
    await rm(skill);
    await writeFile(ref,'Custom legacy reference');
    install();
    assert.equal(await readFile(ref,'utf8'),'Custom legacy reference');
    const stock=await readFile(skill,'utf8');
    const local=stock+'\nLocal changes\n';
    await writeFile(skill,local);
    const manifest=path.join(dir,'.minions-installed.json');
    const hashes=JSON.parse(await readFile(manifest,'utf8'));
    const old='Earlier managed model guide\n';
    const {createHash}=await import('node:crypto');
    hashes['MODELS.md']=createHash('sha256').update(old).digest('hex');
    await writeFile(manifest,JSON.stringify(hashes));
    await writeFile(path.join(dir,'MODELS.md'),old);
    install();
    assert.equal(await readFile(skill,'utf8'),local);
    assert.equal(await readFile(ref,'utf8'),'Custom legacy reference');
    assert.equal(await readFile(path.join(dir,'MODELS.md'),'utf8'),await readFile(new URL('./skills/free-sidekick/MODELS.md',import.meta.url),'utf8'));
  } finally {await rm(workspace,{recursive:true,force:true});}
});
test('the generated model reference matches routes.json and providers.json', () => {
  const generated = execFileSync(process.execPath, [bin, 'models'], {env, encoding: 'utf8'});
  const committed = readFileSync(fileURLToPath(new URL('./skills/free-sidekick/MODELS.md', import.meta.url)), 'utf8');
  assert.equal(committed.replace(/\r\n/g, '\n'), generated.replace(/\r\n/g, '\n'), 'run: node bin/free-sidekick.mjs models --write');
});
test('SIDEKICK_TOOLS=full exposes the complete tool set with long descriptions', async t => {
  const {child} = await serveInTempWorkspace(t, 'sidekick-cli-full-', {SIDEKICK_TOOLS: 'full'});
  await rpc(child, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  const list = await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}});
  assert.equal(list.result.tools.length, 13);
  assert.match(list.result.tools.find(tool => tool.name === 'delegate').description, /nemotron = Nemotron 3 Ultra 550B/);
});
test('lean delegate with background returns a worker ID immediately and results are compact', async t => {
  // Every network request is answered by a local stub (no provider is contacted) and logged.
  const {workspace, child} = await serveInTempWorkspace(t, 'sidekick-cli-bg-', async dir => {
    await writeFile(path.join(dir, 'stub.mjs'), `import {appendFileSync} from 'node:fs';
globalThis.fetch=async(url,opts)=>{appendFileSync(${JSON.stringify(path.join(dir, 'net.log'))},String(url)+'\\n');
  if(!opts?.body) throw Error('offline');
  const body=JSON.parse(opts.body);
  return new Response(JSON.stringify({model:body.model,choices:[{message:{role:'assistant',content:'hi from the stub'},finish_reason:'stop'}],
    usage:{prompt_tokens:3,completion_tokens:2}}),{headers:{'content-type':'application/json'}});};`);
    return {NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'stub.mjs')).href};
  });
  await rpc(child, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  const started = await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'delegate', arguments: {task: 'Say hi', background: true, nativeFallback: false}}});
  const job = JSON.parse(started.result.content[0].text);
  assert.equal(job.status, 'running');
  assert.ok(job.delegationId);
  const waited = await rpc(child, {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'wait_many', arguments: {delegationIds: [job.delegationId], timeoutMs: 30000}}});
  const [result] = JSON.parse(waited.result.content[0].text).workers;
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.answer, 'hi from the stub');
  assert.equal(result.attempts, undefined, 'compact by default');
  assert.equal(typeof result.attemptCount, 'number');
  const requests = (await readFile(path.join(workspace, 'net.log'), 'utf8')).split('\n').filter(Boolean);
  assert.ok(requests.some(url => url.endsWith('/chat/completions')), 'the answer came through the stub');
});
test('Groq status reads the newest saved limits per model without inference',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-groq-status-'));
  try {
    const dir=path.join(home,'.sidekick');
    await mkdir(dir);
    const offline=path.join(home,'offline.mjs');
    await writeFile(offline,"globalThis.fetch=()=>{process.exit(90);}; Date.now=()=>Date.parse('2026-01-02T00:01:00Z');");
    const childEnv={...env,NODE_OPTIONS:'--import='+pathToFileURL(offline).href,HOME:home,USERPROFILE:home};
    delete childEnv.SIDEKICK_MEMORY;
    const status=()=>JSON.parse(execFileSync(process.execPath,[bin,'account','status','groq','--workspace',home],{env:childEnv}));
    assert.equal(status().state,'quota_unknown');
    const entry=(platform,day,remaining)=>({platform,model:'fixture',rateLimits:{
      observedAt:'2026-01-0'+day+'T00:00:00.000Z',requestsPerDay:{remaining}}});
    const rows=[entry('groq',2,3),entry('groq',1,9),entry('other',3,20)];
    rows[0].rateLimits.requestsPerDay.resetAt='2026-01-02T00:01:01Z';
    rows[0].rateLimits.tokensPerMinute={remaining:42,resetAt:'2026-01-02T00:01:00Z'};
    rows.push({...entry('groq',2,6),model:'missing-reset'});
    await writeFile(path.join(dir,'observations.ndjson'),'null\ninvalid\n'+rows.map(row=>JSON.stringify(row)).join('\n'));
    const result=status();
    assert.equal(result.state,'last_observed');
    assert.deepEqual(result.models,[{model:'fixture',...rows[0].rateLimits,
      requestsPerDay:{...rows[0].rateLimits.requestsPerDay,resetPassed:false},
      tokensPerMinute:{...rows[0].rateLimits.tokensPerMinute,resetPassed:true}},
      {model:'missing-reset',...rows[3].rateLimits}]);
  } finally {await rm(home,{recursive:true,force:true});}
});
test('account disable persists for only the selected workspace and wins over a launch opt-in', async t=>{
  const {dir:home}=await ownedTempDir(t,'sidekick-account-home-');
  const chosen=path.join(home,'chosen'), other=path.join(home,'other');
  await Promise.all([mkdir(chosen),mkdir(other)]);
  const isolated={...env,HOME:home,USERPROFILE:home,SIDEKICK_ANTIGRAVITY_FREE:'1'};
  const run=(args)=>execFileSync(process.execPath,[bin,...args],{env:isolated,encoding:'utf8'});
  assert.match(run(['account','disable','antigravity','--workspace',chosen]),/Disabled Antigravity/);
  const {createHash}=await import('node:crypto');
  const preference=(ws)=>path.join(home,'.free-sidekick','workspaces',createHash('sha256').update(process.platform==='win32'?ws.toLowerCase():ws).digest('hex'),'antigravity');
  assert.equal((await readFile(preference(chosen),'utf8')).trim(),'0');
  await assert.rejects(readFile(preference(other)),{code:'ENOENT'});
  assert.doesNotMatch(run(['doctor','--workspace',chosen]),/antigravity-flash/);
});

test('Codex worker readiness requires a Free ChatGPT profile and omits account identity',async()=>{
  const {describeCodexAccount}=await import('./bin/codex-account.mjs');
  assert.equal(describeCodexAccount(null).state,'login_required');
  const account={type:'chatgpt',planType:'free',email:'example@invalid.test'};
  assert.deepEqual(describeCodexAccount(account),{provider:'codex',state:'free_account_ready',freePlanVerified:true});
  for(const other of [{...account,planType:'business'},{...account,planType:'unknown'},{type:'apiKey'},{type:'gcp'},{}]) {
    assert.equal(describeCodexAccount(other).freePlanVerified,false);
  }
});

test('Codex worker availability uses the backend included-usage decision',async()=>{
  const {describeIncludedUsage}=await import('./bin/codex-account.mjs');
  const status={provider:'codex',freePlanVerified:true};
  const snapshot={primary:{usedPercent:0,windowDurationMins:300,resetsAt:1}};
  assert.equal(describeIncludedUsage(status,{ordinaryUsageAllowed:false,rateLimits:snapshot}).state,'included_usage_unavailable');
  assert.equal(describeIncludedUsage(status,{rateLimits:snapshot}).state,'quota_unknown');
  const ready=describeIncludedUsage(status,{ordinaryUsageAllowed:true,rateLimits:snapshot,accountId:'private'});
  assert.equal(ready.state,'free_account_ready');
  assert.deepEqual(ready.windows,snapshot);
  assert.equal(ready.accountId,undefined);
});

test('OpenRouter browser login binds its callback and exchanges the matching PKCE verifier',async t=>{
  const {authorizeOpenRouter}=await import('./bin/openrouter-auth.mjs');
  const {createHash}=await import('node:crypto');
  const localFetch=globalThis.fetch;
  let authorize;
  const link=new Promise(resolve=>{authorize=resolve;});
  let challenge;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'https://openrouter.ai/api/v1/auth/keys');
    assert.equal(options.redirect,'error');
    const body=JSON.parse(options.body);
    assert.equal(body.code,'synthetic-code');
    assert.equal(body.code_challenge_method,'S256');
    assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'),challenge);
    return Response.json({key:'sk-or-fixture'});
  });
  const issued=authorizeOpenRouter(authorize);
  const auth=new URL(await link);
  assert.equal(auth.origin,'https://openrouter.ai');
  challenge=auth.searchParams.get('code_challenge');
  const callback=new URL(auth.searchParams.get('callback_url'));
  assert.equal(callback.hostname,'127.0.0.1');
  callback.searchParams.set('code','synthetic-code');
  assert.equal((await localFetch(callback)).status,400);
  callback.searchParams.set('state',auth.searchParams.get('state'));
  assert.equal((await localFetch(callback)).status,200);
  assert.equal(await issued,'sk-or-fixture');
});

test('fresh OpenRouter connect exchanges browser consent, verifies a tool read and reuses the saved key', {timeout:30000}, async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-consent-connect-');
  const workspace=path.join(home,'project');
  await mkdir(workspace);
  const mock=path.join(home,'provider.mjs');
  const model='fixture/onboarding:free', key='sk-or-synthetic-onboarding';
  await writeFile(mock,`import assert from 'node:assert/strict';
    const model=${JSON.stringify(model)},key=${JSON.stringify(key)};
    const row={supported_parameters:['tools'],pricing:{prompt:'0',completion:'0'}};
    globalThis.fetch=async (input,opts={})=>{
      const url=new URL(input);assert.equal(url.hostname,'openrouter.ai');
      const body=opts.body?JSON.parse(opts.body):{};
      switch(url.pathname){
        case '/api/v1/auth/keys':
          assert.equal(body.code,'approved-fixture');
          return Response.json({key});
        case '/api/v1/key':
          assert.equal(opts.headers.Authorization,'Bearer '+key);
          return Response.json({data:{free_model_daily_requests:{used:0,remaining:8,limit:8}}});
        case '/api/v1/models':return Response.json({data:[{...row,id:model}]});
        case '/api/v1/models/'+model+'/endpoints':return Response.json({data:{endpoints:[{...row,provider_name:'fixture'}]}});
        case '/api/v1/chat/completions':{
          assert.equal(opts.headers.Authorization,'Bearer '+key);
          const tool=body.messages.find(m=>m.role==='tool');
          const message=tool?{role:'assistant',content:tool.content}:{role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:JSON.stringify({file:'<terminal>'})}}]};
          return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:3}});
        }
        default:throw Error('Unexpected fixture request '+url.pathname);
      }
    };`);
  const isolated={HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'absent.env'),SIDEKICK_OPENCODE_CLI:'0',NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
  for(const name of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[name]) isolated[name]=process.env[name];
  const child=spawn(process.execPath,[bin,'connect','openrouter','--model',model,'--workspace',workspace,'--host','codex'],
    {env:isolated,cwd:workspace,stdio:'pipe',windowsHide:true});
  t.after(()=>{if(child.exitCode===null) child.kill();});
  let stdout='',stderr='',approval;
  child.stderr.on('data',chunk=>stderr+=chunk);
  child.stdout.on('data',chunk=>{
    stdout+=chunk;
    const link=stdout.match(/^https:\/\/openrouter\.ai\/auth\?[^\r\n]+[\r\n]/m);
    if(!link || approval)return;
    const auth=new URL(link[0].trim()),callback=new URL(auth.searchParams.get('callback_url'));
    assert.equal(callback.hostname,'127.0.0.1');
    callback.searchParams.set('state',auth.searchParams.get('state'));
    callback.searchParams.set('code','approved-fixture');
    approval=fetch(callback).then(response=>response.status);
  });
  const status=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  assert.equal(status,0,stderr);
  assert.equal(await approval,200);
  const receipt=JSON.parse(stdout.slice(stdout.indexOf('{\n  "verified"')));
  assert.equal(receipt.verified,true);
  assert.deepEqual(receipt.worker,{provider:'openrouter',model});
  assert.deepEqual(receipt.registeredHosts,['codex']);
  assert.match(await readFile(path.join(workspace,'.codex','config.toml'),'utf8'),/mcp_servers.free-sidekick/);
  const fresh=execFileSync(process.execPath,[bin,'account','status','openrouter'],{env:isolated,cwd:workspace,encoding:'utf8',timeout:10000});
  assert.equal(JSON.parse(fresh).state,'available');
  assert.doesNotMatch(stdout+stderr+fresh,/sk-or-synthetic-onboarding/);
});
test('OpenRouter denial without state ends the matching login and releases its listener',async t=>{
  const {authorizeOpenRouter}=await import('./bin/openrouter-auth.mjs');
  const localFetch=globalThis.fetch;
  const exchange=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected exchange');});
  let showLink;
  const link=new Promise(resolve=>{showLink=resolve;});
  const rejected=assert.rejects(authorizeOpenRouter(showLink),/authorization did not complete/);
  const callback=new URL(new URL(await link).searchParams.get('callback_url'));
  assert.equal((await localFetch(new URL('/callback',callback))).status,400);
  callback.searchParams.set('error','access_denied');
  const response=await localFetch(callback);
  assert.equal(response.status,200);
  assert.match(await response.text(),/did not complete/);
  await rejected;
  assert.equal(exchange.mock.callCount(),0);
  await assert.rejects(localFetch(callback));
});
test('Codex probe gates inference on included Free usage and isolates the subprocess',async()=>{
  const fixture=await mkdtemp(path.join(tmpdir(),'minions-codex-test-'));
  const preload=path.join(fixture,'mock-codex.mjs');
  await writeFile(preload,`
    import assert from 'node:assert/strict';
    import cp from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    import {EventEmitter} from 'node:events';
    import {PassThrough,Writable} from 'node:stream';
    import fs from 'node:fs';
    import path from 'node:path';
    const home=process.env.TEST_CODEX_WORKER_HOME;
    cp.spawn=(command,args,opts)=>{
      assert.equal(command,'codex');
      assert.ok(args.includes('app-server'));
      assert.equal(opts.env.CODEX_HOME,home);
      assert.equal(opts.env.OPENAI_API_KEY,undefined);
      const child=new EventEmitter();
      child.stdout=new PassThrough();
      child.stdin=new Writable({write(chunk,encoding,done){
        const {id,params,result}=JSON.parse(chunk);
        const emit=msg=>queueMicrotask(()=>child.stdout.write(JSON.stringify(msg)+'\\n'));
        const call=(id,name)=>emit({id,method:'item/tool/call',params:{threadId:'thread',tool:'read_input',arguments:{name}}});
        if(id===1) emit({id,result:{}});
        if(id===2) emit({id,result:{account:{type:'chatgpt',planType:'free'}}});
        if(id===3) emit({id,result:{ordinaryUsageAllowed:process.env.TEST_QUOTA==='yes'}});
        if(id===4) {
          assert.equal(process.env.TEST_QUOTA,'yes');
          assert.deepEqual(params.environments,[]);
          assert.equal(params.approvalPolicy,'never');
          assert.equal(params.allowProviderModelFallback,false);
          assert.deepEqual(params.dynamicTools.map(t=>t.name),['read_input']);
          emit({id,result:{thread:{id:'thread'},model:params.model}});
        }
        if(id===5) call(80,'../unlisted.txt');
        if(id===80) {
          assert.deepEqual(result,{success:false,contentItems:[{type:'inputText',text:'Input unavailable.'}]});
          call(81,process.env.TEST_INPUT_NAME || 'mission.txt');
        }
        if(id===81) {
          assert.equal(result.success,true);
          emit({method:'item/completed',params:{threadId:'thread',item:{type:'agentMessage',text:result.contentItems[0].text}}});
          emit({method:'turn/completed',params:{threadId:'thread',turn:{status:'completed'}}});
        }
        done();
      }});
      child.kill=()=>{child.stdout.end();child.emit('close',0);};
      return child;
    };
    syncBuiltinESMExports();
  `);
  const accountHome=process.platform==='win32'?fixture:path.join(fixture,'.local','share');
  const testEnv={...process.env,HOME:fixture,USERPROFILE:fixture,LOCALAPPDATA:fixture,CODEX_HOME:path.join(fixture,'main'),
    TEST_CODEX_WORKER_HOME:path.join(accountHome,'FreeSidekick','codex-worker'),OPENAI_API_KEY:'synthetic-paid-key'};
  const {spawnSync}=await import('node:child_process');
  try {
    for(const [quota,state] of [['no','included_usage_unavailable'],['yes','probe_passed']]){
      const result=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,bin,'account','probe','codex'],
        {env:{...testEnv,TEST_QUOTA:quota},encoding:'utf8',timeout:10000});
      assert.equal(result.status,quota==='yes'?0:1,result.stderr);
      assert.equal(JSON.parse(result.stdout).state,state);
    }
    await writeFile(path.join(fixture,'mission.txt'),'sample from delegated file');
    const delegation=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,'--input-type=module','-e',
      "const {delegate}=await import('./worker.mjs'); console.log(JSON.stringify(await delegate({task:'Read mission.txt',files:['mission.txt'],onlyRoute:'codex-free',nativeFallback:false})));"],
      {cwd:path.dirname(path.dirname(bin)),env:{...testEnv,TEST_QUOTA:'yes',SIDEKICK_ROOT:fixture,SIDEKICK_MEMORY:path.join(fixture,'history'),SIDEKICK_CODEX_FREE_MODEL:'fixture-model'},encoding:'utf8',timeout:10000});
    assert.equal(delegation.status,0,delegation.stderr);
    const result=JSON.parse(delegation.stdout);
    assert.deepEqual(result.served,{provider:'codex',model:'fixture-model'});
    assert.match(result.answer,/sample from delegated file/);
    assert.deepEqual(result.attempts[0].tools,['read_input']);
    const probe=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,bin,'probe','codex-free','--workspace',fixture],
      {env:{...testEnv,TEST_INPUT_NAME:'<terminal>',TEST_QUOTA:'yes',SIDEKICK_MEMORY:path.join(fixture,'history'),SIDEKICK_CODEX_FREE_MODEL:'fixture-model',SIDEKICK_ENV_FILE:path.join(fixture,'missing.env')},encoding:'utf8',timeout:10000});
    const proof=JSON.parse(probe.stdout);
    assert.deepEqual(proof.attempts.at(-1).tools,['read_input']);
    assert.equal(proof.verified,true);
    assert.equal(probe.status,0,probe.stderr);
  } finally {await rm(fixture,{recursive:true,force:true});}
});

test('provider inventory refreshes expired snapshots, shares current ones and retains evidence offline',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-provider-inventory-'));
  const moduleUrl=new URL('./discovery.mjs',import.meta.url).href;
  const script=`
    import assert from 'node:assert/strict';
    import {readFile,writeFile} from 'node:fs/promises';
    const {providerInventory}=await import(${JSON.stringify(moduleUrl)});
    let count=0, offline=false;
    globalThis.fetch=async()=>{
      count++;
      if(offline) throw Error('offline');
      return Response.json({example:{id:'example',doc:'https://example.org',models:{one:{id:String(count),tool_call:true,cost:{input:0,output:0}}}}});
    };
    const first=await providerInventory();
    assert.equal(first.report.previousObservedAt,null);
    assert.equal(first.report.added.length,1);
    await providerInventory();
    assert.equal(count,1);
    async function expire() {
      const data=JSON.parse(await readFile(first.file,'utf8'));
      data.observedAt='2000-01-01T00:00:00Z';
      await writeFile(first.file,JSON.stringify(data));
    }
    await expire();
    const [second,shared]=await Promise.all([providerInventory(),providerInventory()]);
    assert.equal(count,2);
    assert.equal(second.report.previousObservedAt,'2000-01-01T00:00:00Z');
    assert.equal(shared.report.added[0].model,'2');
    assert.equal(second.report.removed[0].model,'1');
    await expire();offline=true;
    assert.equal((await providerInventory()).stale,true);
    await assert.rejects(providerInventory({force:true}),/offline/);
    assert.equal(JSON.parse(await readFile(first.file,'utf8')).models[0].model,'2');
  `;
  try {execFileSync(process.execPath,['--input-type=module','-e',script],{env:{...process.env,HOME:home,USERPROFILE:home}});}
  finally {await rm(home,{recursive:true,force:true});}
});

test('provider catalog refreshes report material limit, modality and docs changes without a legacy change storm',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-catalog-changes-');
  // A synthetic models.dev catalog whose content is switched between refreshes through a file.
  const state=path.join(home,'catalog-state.json'),netLog=path.join(home,'network.log');
  await writeFile(path.join(home,'catalog.mjs'),`
    import {readFileSync,appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{
      appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
      const s=JSON.parse(readFileSync(${JSON.stringify(state)},'utf8'));
      if(s.offline) throw Error('offline');
      return s.raw ? new Response(s.raw) : Response.json(s.catalog);
    };`);
  const model=(id,extra={})=>({id,tool_call:true,cost:{input:0,output:0},...extra});
  const catalog=({doc='https://lab.example/docs',context=128000,input=['text','image'],extra=true}={})=>({lab:{id:'lab',doc,models:{
    a:model('a',{limit:{context,output:4096},modalities:{input,output:['text']}}),
    b:model('b',{limit:{context:32000},modalities:{input:['text']}}),
    ...(extra?{c:model('c')}:{})}}});
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  // A developer's own gateway settings would add requests to the count below.
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY']) delete childEnv[key];
  const cli=(...args)=>execFileSync(process.execPath,[bin,...args],{env:childEnv,encoding:'utf8'});
  const refresh=async next=>{await writeFile(state,JSON.stringify(next));return JSON.parse(cli('providers','refresh'));};
  const requests=async()=>(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean).length;
  // First refresh: advertised limits are captured in a stable form; nothing counts as changed.
  const first=await refresh({catalog:catalog({input:['IMAGE','text','image']})});
  const a=first.added.find(m=>m.model==='a');
  assert.deepEqual([a.contextLength,a.inputModalities],[128000,['image','text']]);
  assert.deepEqual(first.added.find(m=>m.model==='c').inputModalities,[]);
  assert.equal(first.added.find(m=>m.model==='c').contextLength,null);
  assert.deepEqual(first.changed,[]);
  // Same catalog in another order: still no change.
  assert.deepEqual((await refresh({catalog:catalog({input:['text','image']})})).changed,[]);
  // Material changes on the same provider/model, plus a removal.
  const second=await refresh({catalog:catalog({doc:'https://lab.example/docs/v2',context:64000,input:['text'],extra:false})});
  assert.deepEqual(second.removed.map(m=>m.model),['c']);
  assert.deepEqual(second.changed.find(r=>r.model==='a'),{provider:'lab',model:'a',changes:{
    contextLength:{from:128000,to:64000},inputModalities:{from:['image','text'],to:['text']},
    docs:{from:'https://lab.example/docs',to:'https://lab.example/docs/v2'}}});
  assert.deepEqual(second.changed.find(r=>r.model==='b').changes,{docs:{from:'https://lab.example/docs',to:'https://lab.example/docs/v2'}});
  // The rows stay usable from the saved snapshot without contacting the catalog, and MCP reports the count.
  const before=await requests();
  const saved=JSON.parse(cli('providers','changes'));
  assert.deepEqual(saved.changed,second.changed);
  assert.deepEqual(saved.removed.map(m=>m.model),['c']);
  const rpc=JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',
    input:JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://providers/free'}})+'\n'}));
  const summary=JSON.parse(rpc.result.contents[0].text);
  assert.deepEqual([summary.changedSincePreviousRefresh,summary.removedSincePreviousRefresh,summary.stale],[2,1,false]);
  assert.equal(await requests(),before,'providers changes and a fresh MCP summary make no request');
  // A legacy snapshot without the new fields upgrades without reporting every row as changed.
  const file=saved.file,legacy=JSON.parse(await readFile(file,'utf8'));
  for(const m of legacy.models) {delete m.contextLength;delete m.inputModalities;}
  delete legacy.changed;
  await writeFile(file,JSON.stringify(legacy));
  assert.equal(JSON.parse(cli('providers','changes')).changed,null,'unknown before the first tracked refresh');
  const upgraded=await refresh({catalog:catalog({doc:'https://lab.example/docs/v2',context:64000,input:['text'],extra:false})});
  assert.deepEqual(upgraded.changed,[]);
  assert.deepEqual(upgraded.added,[]);
  // Failure keeps the saved evidence; a forced refresh reports the error.
  await writeFile(state,JSON.stringify({offline:true}));
  assert.throws(()=>cli('providers','refresh'),/offline/);
  assert.deepEqual(JSON.parse(cli('providers','changes')).changed,[]);
  // A 200 response with a broken row must not turn intact entries into removals.
  const snapshot = await readFile(file, 'utf8');
  for (const broken of [
    {models:{}}, {id:'bad',models:'payload-marker'}, {id:'bad',models:[]},
    {id:'bad',models:{x:null}}, {id:'bad',models:{x:{id:' '}}}
  ]) {
    await writeFile(state,JSON.stringify({catalog:{...catalog(),broken}}));
    const rejected = spawnSync(process.execPath,[bin,'providers','refresh'],{env:childEnv,encoding:'utf8'});
    assert.equal(rejected.status,1);
    assert.match(rejected.stderr,/unexpected format: provider "broken"/);
    if (Object.hasOwn(broken.models,'x')) assert.match(rejected.stderr,/model "x"/);
    assert.doesNotMatch(rejected.stderr,/payload-marker/);
    assert.equal(await readFile(file,'utf8'),snapshot);
  }
  await writeFile(state, JSON.stringify({raw:'payload-marker invalid JSON'}));
  const malformed = spawnSync(process.execPath,[bin,'providers','refresh'],{env:childEnv,encoding:'utf8'});
  assert.equal(malformed.status,1);
  assert.match(malformed.stderr,/invalid JSON/);
  assert.doesNotMatch(malformed.stderr,/payload-marker|at file:/);
  assert.equal(await readFile(file,'utf8'),snapshot);
  const aliases={zero:model('same'),charged:model('same',{cost:{input:0,output:1}})};
  for(const entries of [Object.entries(aliases),Object.entries(aliases).reverse()]) {
    await writeFile(state,JSON.stringify({catalog:{lab:{id:'lab',models:Object.fromEntries(entries)}}}));
    const rejected=spawnSync(process.execPath,[bin,'providers','refresh'],{env:childEnv,encoding:'utf8'});
    assert.equal(rejected.status,1);
    assert.equal(rejected.stdout,'');
    assert.ok(rejected.stderr.includes('conflicting free tool eligibility for ["lab","same"]'));
    assert.equal(await readFile(file,'utf8'),snapshot);
  }
  const repriced=await refresh({catalog:{lab:{id:'lab',models:{a:model('a',{cost:{input:1,output:1}})}}}});
  assert.deepEqual(repriced.removed.map(row=>row.model),['a','b']);
  const empty=await refresh({catalog:{lab:{id:'lab',models:{}}}});
  assert.deepEqual(empty.removed,[]);
});
test('providers inspect gives a public dossier for supported, catalog-only and unlisted IDs without enabling anything',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-provider-inspect-');
  const netLog=path.join(home,'network.log');
  const model=(id,extra={})=>({id,tool_call:true,cost:{input:0,output:0},...extra});
  const catalog={
    groq:{id:'groq',doc:'https://console.groq.com/docs',models:{
      a:model('openai/gpt-oss-120b',{limit:{context:131072},modalities:{input:['text']}}),
      b:model('lab/unrouted-mini')}},
    google:{id:'google',models:{a:model('gemini-3.6-flash')}},
    'google-vertex':{id:'google-vertex',models:{a:model('gemini-3.6-flash')}},
    'cloudflare-workers-ai':{id:'cloudflare-workers-ai',models:{a:model('@cf/openai/gpt-oss-120b')}},
    'cloudflare-ai-gateway':{id:'cloudflare-ai-gateway',models:{a:model('@cf/openai/gpt-oss-120b')}},
    ovhcloud:{id:'ovhcloud',models:{a:model('gpt-oss-120b')}},
    cohere:{id:'cohere',models:{a:model('command-a-plus-05-2026')}},
    newlab:{id:'newlab',doc:'https://newlab.example/docs',models:{
      free:model('newlab-1',{limit:{context:65536},modalities:{input:['text','image']}}),
      paid:{id:'newlab-pro',tool_call:true,cost:{input:1,output:2}}}}};
  await writeFile(path.join(home,'catalog.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');return Response.json(${JSON.stringify(catalog)});};`);
  const secret='synthetic-groq-secret-value';
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,SIDEKICK_GROQ_FREE_KEY:secret,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY']) delete childEnv[key];
  const {spawnSync}=await import('node:child_process');
  const run=(...args)=>spawnSync(process.execPath,[bin,'providers',...args],{env:childEnv,encoding:'utf8',timeout:20000});
  const inspect=(...args)=>{const r=run('inspect',...args);assert.equal(r.status,0,r.stderr);assert.ok(!r.stdout.includes(secret));return JSON.parse(r.stdout);};
  const requests=async()=>(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean).length;

  // Offline with no saved snapshot: curated facts still answer, the catalog is marked unknown, nothing is fetched.
  const offline=inspect('groq','--offline');
  assert.equal(offline.status,'supported');
  const trial=inspect('cerebras','--offline');
  assert.equal(trial.curated.access,'free_trial_key');
  assert.match(trial.curated.freeTier,/30 days/);
  assert.deepEqual([offline.catalog.available,offline.verification.catalogListing],[false,'unknown']);
  assert.match(offline.researchNeeded.join(' '),/providers refresh/);
  assert.equal(inspect('--offline','nosuch').status,'unknown','--offline before the ID');
  assert.equal(await requests(),0);

  // Supported: curated signup, selectable route IDs, catalog details, and an unrouted lead. Listing is not verification.
  const groq=inspect('GROQ');
  assert.equal(groq.status,'supported');
  assert.equal(groq.curated.signup,'https://console.groq.com/keys');
  assert.equal(groq.curated.access,'free_key');
  assert.ok(groq.routes.some(r=>r.id==='groq' && r.model==='openai/gpt-oss-120b'));
  assert.ok(groq.routes.every(r=>Object.keys(r).join()==='id,model,transport,tier,capabilities,source'));
  assert.deepEqual(groq.catalog.models.find(m=>m.model==='openai/gpt-oss-120b'),
    {model:'openai/gpt-oss-120b',access:'unverified',accessSource:null,contextLength:131072,inputModalities:['text'],hasRoute:true,
      selection:'named_route',usableId:'groq'});
  // Exact-ID selection is OpenRouter's alone: an unrouted Groq model is not selectable, and there is no exactIdSelection.
  assert.deepEqual([groq.catalog.models.find(m=>m.model==='lab/unrouted-mini').selection,groq.exactIdSelection],['none',undefined]);
  assert.equal(groq.catalog.stale,false);
  assert.deepEqual([groq.verification.catalogListing,groq.verification.runnable],['listed','not_checked']);
  assert.match(groq.researchNeeded.join(' '),/1 catalog-listed \$0 model without a route/);
  assert.equal(groq.activation,'none');
  assert.equal(groq.userActionToEnable,'free-sidekick keys set groq');
  assert.equal(groq.partialSetup,undefined,'Groq needs no account ID');
  assert.equal(await requests(),1,'one public catalog request, then the saved snapshot');

  // Providers with an account ID name the command for each missing half. These are static setup facts: the dossier
  // is the same whether or not this machine holds a Cloudflare key or account ID.
  const partialSetup={whenOnlyKeyIsMissing:'free-sidekick keys set cloudflare',
    whenOnlyAccountIdIsMissing:'free-sidekick keys set-account cloudflare --account <id>'};
  const inspectWith=(extra,...args)=>{
    const r=spawnSync(process.execPath,[bin,'providers','inspect',...args],{env:{...childEnv,...extra},encoding:'utf8',timeout:20000});
    assert.equal(r.status,0,r.stderr);
    for(const value of Object.values(extra)) if(value) assert.ok(!r.stdout.includes(value),'no credential or account value printed');
    return JSON.parse(r.stdout);
  };
  const machines=[{},{SIDEKICK_CLOUDFLARE_FREE_KEY:'synthetic-cf-token'},{SIDEKICK_CLOUDFLARE_ACCOUNT_ID:'synthetic-cf-account'},
    {SIDEKICK_CLOUDFLARE_FREE_KEY:'synthetic-cf-token',SIDEKICK_CLOUDFLARE_ACCOUNT_ID:'synthetic-cf-account'}];
  for(const id of ['cloudflare','cloudflare-workers-ai']) {
    for(const extra of machines) {
      const dossier=inspectWith(extra,id,'--offline');
      assert.equal(dossier.userActionToEnable,'free-sidekick keys set cloudflare --account <id>',id);
      assert.deepEqual(dossier.partialSetup,partialSetup,id+' '+Object.keys(extra).join(','));
    }
  }
  assert.equal(await requests(),1,'offline dossiers made no request');

  for (const [platform, catalogId, route] of [
    ['gemini','google','gemini-flash'],
    ['cloudflare','cloudflare-workers-ai','cf-gptoss'],
    ['ovh','ovhcloud','ovh-gptoss']
  ]) {
    for (const id of [platform,catalogId]) {
      const dossier=inspect(id,'--offline');
      assert.deepEqual([dossier.status,dossier.platform,dossier.catalogId],['supported',platform,catalogId]);
      assert.equal(dossier.catalog.models[0].usableId,route);
      assert.equal(dossier.verification.runnable,'not_checked');
    }
  }
  for (const id of ['google-vertex','cloudflare-ai-gateway']) {
    const separate=inspect(id,'--offline');
    assert.equal(separate.status,'catalog_only');
    assert.equal(separate.catalog.models[0].usableId,null);
    assert.equal(separate.userActionToEnable,null);
  }
  for (const id of ['cohere', 'cohere-direct']) {
    const dossier=inspect(id,'--offline');
    assert.deepEqual([dossier.id,dossier.status,dossier.platform,dossier.catalogId],[id,'supported','cohere-direct','cohere']);
    assert.equal(dossier.catalog.models[0].usableId,'cohere-command');
    assert.equal(dossier.curated.access,'free_trial_key');
    assert.ok(dossier.curated.officialSources.includes('https://docs.cohere.com/docs/rate-limits'));
    assert.equal(dossier.userActionToEnable,'free-sidekick keys set cohere-direct');
    assert.equal(dossier.verification.runnable,'not_checked');
    assert.match(dossier.verification.howToCheck,/probe cohere-command$/);
  }

  // Catalog-only: listed $0 models with details and research steps, no route and no enable step.
  const lead=inspect('newlab');
  assert.equal(lead.status,'catalog_only');
  assert.deepEqual([lead.curated,lead.routes,lead.userActionToEnable,lead.verification.howToCheck],[null,[],null,null]);
  assert.equal(lead.catalog.docs,'https://newlab.example/docs');
  assert.deepEqual(lead.catalog.models.map(m=>[m.model,m.contextLength,m.inputModalities,m.hasRoute]),[['newlab-1',65536,['image','text'],false]]);
  assert.match(lead.researchNeeded.join(' '),/official documentation.*pricing page.*No selectable route/s);

  // Absent: research leads only.
  const absent=inspect('nosuch');
  assert.deepEqual([absent.status,absent.catalog.listed,absent.routes,absent.curated],['not_listed',false,[],null]);
  assert.match(absent.researchNeeded.join(' '),/another ID/);
  for (const dossier of [lead, absent]) {
    assert.ok(dossier.researchBrief.queries.every(query => query.startsWith(dossier.id+' ')));
    assert.match(dossier.researchBrief.evidenceToCollect.join(' '), /when quota is exhausted/);
    assert.match(dossier.researchBrief.record, /date checked/);
  }
  const zenmux=inspect('zenmux','--offline');
  const savedFacts=zenmux.researchBrief.publicResearch;
  assert.equal(savedFacts.model,'z-ai/glm-4.6v-flash-free');
  assert.match(savedFacts.checkedAt,/^\d{4}-\d\d-\d\d$/);
  assert.ok(savedFacts.findings.some(f=>f.source.endsWith('/guide/subscription.html') && /Studio Chat/.test(f.claim)));
  assert.ok(savedFacts.findings.some(f=>f.source.endsWith('/advanced/fallback') && /console default/.test(f.claim)));
  assert.match(savedFacts.unknown.join(' '),/zero-balance/);
  assert.equal(zenmux.activation,'none');
  assert.equal(zenmux.userActionToEnable,null);
  assert.equal(absent.researchBrief.publicResearch,undefined);
  assert.equal(groq.researchBrief, undefined);
  assert.equal(await requests(),1,'a fresh snapshot is reused');

  // An old snapshot is reported as stale offline, still without a request.
  const file=path.join(home,'.free-sidekick','free-model-candidates.json');
  const saved=JSON.parse(await readFile(file,'utf8'));
  saved.observedAt=new Date(Date.now()-3*86400000).toISOString();
  await writeFile(file,JSON.stringify(saved));
  const stale=inspect('newlab','--offline');
  assert.deepEqual([stale.status,stale.catalog.stale],['catalog_only',true]);
  assert.match(stale.researchNeeded.join(' '),/older than a day/);
  assert.equal(await requests(),1);

  // Bad input is refused; nothing was enabled or saved besides the public catalog snapshot.
  for(const bad of [[],['../groq'],['groq','extra']]) assert.equal(run('inspect',...bad).status,1);
  assert.equal(run('--offline','refresh').status,1,'--offline never becomes a forced refresh');
  assert.equal(await requests(),1);
  await assert.rejects(readFile(path.join(home,'.free-sidekick','settings.json')),{code:'ENOENT'});
  await assert.rejects(readFile(path.join(home,'.sidekick','fallback-policy')),{code:'ENOENT'});
});
test('the OpenRouter dossier shows exact :free IDs as dynamic exact-ID candidates, apart from named routes and verified access',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-openrouter-dossier-');
  const netLog=path.join(home,'network.log');
  const model=id=>({id,tool_call:true,cost:{input:0,output:0}});
  // A synthetic models.dev catalog. A different provider lists an exact-looking ID too.
  const catalog={
    openrouter:{id:'openrouter',doc:'https://openrouter.ai/docs',models:Object.fromEntries(
      ['recursive/flint-v1.0:free','lab/new-model:free','lab/no-suffix','lab/x:free:extra','bad id/y:free'].map(id=>[id,model(id)]))},
    otherhub:{id:'otherhub',models:{a:model('lab/new-model:free')}}};
  await writeFile(path.join(home,'catalog.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
      if(String(url)==='https://models.dev/api.json') return Response.json(${JSON.stringify(catalog)});
      throw Error('unexpected request '+url);};`);
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,SIDEKICK_ENV_FILE:path.join(home,'empty.env'),
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY']) delete childEnv[key];
  const inspect=(...args)=>JSON.parse(execFileSync(process.execPath,[bin,'providers','inspect',...args],{env:childEnv,encoding:'utf8'}));
  const urls=async()=>(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);

  const or=inspect('openrouter');
  const row=id=>or.catalog.models.find(m=>m.model===id);
  // Named route: its route ID is the usable ID.
  assert.deepEqual([row('recursive/flint-v1.0:free').selection,row('recursive/flint-v1.0:free').usableId],['named_route','flint']);
  // Exact :free ID without a route: usable by that exact ID, as a dynamic candidate, not a route.
  assert.deepEqual([row('lab/new-model:free').selection,row('lab/new-model:free').usableId,row('lab/new-model:free').hasRoute],
    ['exact_id_candidate','lab/new-model:free',false]);
  assert.ok(!or.routes.some(r=>r.id==='lab/new-model:free' || r.model==='lab/new-model:free'),'not presented as a named route');
  // IDs that are not exact free variants stay unselectable.
  for(const id of ['lab/no-suffix','lab/x:free:extra','bad id/y:free']) assert.deepEqual([row(id).selection,row(id).usableId,row(id).access],['none',null,'unverified'],id);
  assert.equal(row('lab/new-model:free').access,'free_variant');
  // The selection terms are conditional and unverified.
  assert.equal(or.exactIdSelection.candidates,1);
  assert.equal(or.exactIdSelection.verified,false);
  assert.match(or.exactIdSelection.how,/onlyRoute/);
  assert.match(or.exactIdSelection.conditions.join(' '),/OpenRouter key.*live catalog.*tool support.*\$0.*no failover.*no native fallback/s);
  assert.deepEqual([or.verification.runnable,or.activation],['not_checked','none']);
  // The setup step is browser consent, not a pasted key.
  assert.equal(or.userActionToEnable,'free-sidekick keys login openrouter');
  // Research points at exact-ID selection, never at a new curated adapter, and still counts the unselectable rows.
  const research=or.researchNeeded.join(' ');
  assert.match(research,/1 exact :free ID is selectable by exact ID without a new route/);
  assert.match(research,/3 catalog-listed \$0 models without a route/);
  assert.doesNotMatch(research,/curated provider and route entry/);

  // Other providers never get exact-ID selection, even for an ID of the same form.
  const other=inspect('otherhub');
  assert.equal(other.status,'catalog_only');
  assert.deepEqual([other.catalog.models[0].selection,other.catalog.models[0].usableId,other.exactIdSelection],['none',null,undefined]);

  // Offline, the same answer comes from the saved snapshot.
  const offline=inspect('openrouter','--offline');
  assert.deepEqual(offline.exactIdSelection.candidates,1);
  assert.equal(offline.userActionToEnable,'free-sidekick keys login openrouter');
  // Only the public models.dev catalog was read, once; no OpenRouter request and no inference.
  assert.deepEqual(await urls(),['https://models.dev/api.json']);
});
test('MCP providers/changes reads the last saved comparison from disk, telling no snapshot and unknown apart from zero',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-mcp-changes-');
  const state=path.join(home,'catalog-state.json'),netLog=path.join(home,'network.log');
  await writeFile(path.join(home,'catalog.mjs'),`
    import {readFileSync,appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{
      appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
      const s=JSON.parse(readFileSync(${JSON.stringify(state)},'utf8'));
      if(s.offline || String(url)!=='https://models.dev/api.json') throw Error('offline');
      return Response.json(s.catalog);
    };`);
  const catalog=context=>({lab:{id:'lab',doc:'https://lab.example/docs',models:{
    a:{id:'a',tool_call:true,cost:{input:0,output:0},limit:{context},modalities:{input:['text']}}}}});
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_MEMORY','SIDEKICK_OPENROUTER_DISCOVERY']) delete childEnv[key];
  const uri='sidekick://providers/changes';
  const requests=async()=>(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean).length;
  const refresh=async next=>{await writeFile(state,JSON.stringify(next));
    return JSON.parse(execFileSync(process.execPath,[bin,'providers','refresh'],{env:childEnv,encoding:'utf8'}));};
  // Every MCP read below must leave the network log untouched.
  const serve=async(...messages)=>{
    const before=await requests();
    const out=execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',timeout:30000,
      input:messages.map((m,i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,...m})).join('\n')+'\n'});
    assert.equal(await requests(),before,'no request while serving providers/changes');
    assert.ok(!out.includes(home) && !out.includes(JSON.stringify(home).slice(1,-1)),'the local snapshot path is not exposed');
    return new Map(out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(r=>[r.id,r]));
  };
  const readChanges=async()=>{
    const contents=(await serve({method:'resources/read',params:{uri}})).get(1).result.contents;
    assert.deepEqual([contents.length,contents[0].uri,contents[0].mimeType],[1,uri,'application/json']);
    const value=JSON.parse(contents[0].text);
    assert.equal(value.file,undefined);
    return value;
  };
  await writeFile(state,JSON.stringify({offline:true}));

  // Listed as a fixed resource; the lean tool surface is unchanged.
  const listing=await serve({method:'resources/list'},{method:'tools/list'});
  assert.ok(listing.get(1).result.resources.some(r=>r.uri===uri && r.mimeType==='application/json'));
  assert.deepEqual(listing.get(2).result.tools.map(tool=>tool.name),['delegate','wait_many','follow_up','review_answer']);

  // Nothing saved yet: a distinct answer, not an empty comparison, and no refresh is attempted.
  const none=await readChanges();
  assert.deepEqual([none.available,none.comparison],[false,'no_snapshot']);
  assert.equal(none.changed,undefined);
  assert.equal(await requests(),0);

  // A real field change between two refreshes is reported with its before and after values.
  await refresh({catalog:catalog(128000)});
  const baseline=await readChanges();
  assert.deepEqual([baseline.comparison,baseline.previousObservedAt],['baseline',null]);
  await refresh({catalog:catalog(64000)});
  const file=path.join(home,'.free-sidekick','free-model-candidates.json'),snapshot=await readFile(file,'utf8');
  await writeFile(state,JSON.stringify({offline:true}));
  const changed=await readChanges();
  assert.deepEqual([changed.available,changed.comparison,changed.stale],[true,'compared',false]);
  assert.equal(changed.previousObservedAt,baseline.observedAt);
  assert.equal(changed.source,'https://models.dev/api.json');
  assert.deepEqual(changed.changed,[{provider:'lab',model:'a',changes:{contextLength:{from:128000,to:64000}}}]);
  assert.deepEqual(changed.counts,{added:0,removed:0,changed:1});
  // Reading again while the catalog is unreachable gives the same retained comparison and leaves the snapshot as it was.
  assert.deepEqual(await readChanges(),changed);
  assert.equal(await readFile(file,'utf8'),snapshot);

  // An unchanged refresh is a complete comparison with zero changes.
  await refresh({catalog:catalog(64000)});
  await writeFile(state,JSON.stringify({offline:true}));
  const zero=await readChanges();
  assert.deepEqual([zero.comparison,zero.changed,zero.counts],['compared',[],{added:0,removed:0,changed:0}]);
  assert.equal(zero.note,undefined);

  // A legacy snapshot without the change list is unknown, not zero; an old one is marked stale. Still no request.
  const legacy=JSON.parse(await readFile(file,'utf8'));
  delete legacy.changed;
  legacy.observedAt=new Date(Date.now()-3*86400000).toISOString();
  await writeFile(file,JSON.stringify(legacy));
  const unknown=await readChanges();
  assert.deepEqual([unknown.available,unknown.comparison,unknown.changed,unknown.counts.changed,unknown.stale],[true,'unknown',null,null,true]);
  assert.match(unknown.note,/unknown, not zero/);
});
test('MCP session/capabilities resource serves the capability summary in the default lean setup',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-session-capabilities-');
  const netLog=path.join(home,'network.log');
  // Any network request fails and is logged; reading the resource must not need one.
  await writeFile(path.join(home,'offline.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');throw Error('offline');};`);
  const secret='synthetic-groq-secret-value';
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,SIDEKICK_GROQ_FREE_KEY:secret,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    SIDEKICK_MEMORY:path.join(home,'memory'),NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  // The default (lean) surface: no SIDEKICK_TOOLS override, and no developer route or gateway settings.
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_OPENROUTER_DISCOVERY']) delete childEnv[key];
  const uri='sidekick://session/capabilities';
  const messages=[{method:'resources/list'},{method:'resources/read',params:{uri}},{method:'tools/list'}];
  const out=execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',timeout:30000,
    input:messages.map((m,i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,...m})).join('\n')+'\n'});
  assert.ok(!out.includes(secret),'no credential in any response');
  assert.ok(!out.includes(home) && !out.includes(JSON.stringify(home).slice(1,-1)),'no local path disclosed');
  const replies=new Map(out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(r=>[r.id,r]));

  // Listed as a fixed JSON resource.
  assert.ok(replies.get(1).result.resources.some(r=>r.uri===uri && r.mimeType==='application/json'));

  // Readable, with the summary shape: providers holding enabled-state model rows identified by route ID.
  const contents=replies.get(2).result.contents;
  assert.deepEqual([contents.length,contents[0].uri,contents[0].mimeType],[1,uri,'application/json']);
  const summary=JSON.parse(contents[0].text);
  assert.ok(Array.isArray(summary.providers) && summary.providers.length>0);
  const rows=summary.providers.flatMap(p=>p.models??[]);
  assert.ok(rows.length>0);
  for(const row of rows) {
    assert.equal(typeof row.id,'string',JSON.stringify(row));
    assert.ok(['ready_to_try','cooldown','blocked_until_reset'].includes(row.status),row.id);
  }
  assert.equal(rows.length,summary.enabledRoutes);
  assert.ok(rows.some(r=>r.id==='groq' && r.status==='ready_to_try'),'a configured key shows its route as enabled');
  // A fresh history carries no performance data.
  assert.ok(rows.every(r=>r.performance===undefined),'no performance field without history');

  // The default tool surface stays lean.
  assert.deepEqual(replies.get(3).result.tools.map(tool=>tool.name),['delegate','wait_many','follow_up','review_answer']);
  assert.equal(await readFile(netLog,'utf8').catch(()=>''),'','no network request while serving');
});
test('MCP lists the provider dossier template and reads supported and unknown IDs, rejecting malformed paths',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-mcp-inspect-');
  const netLog=path.join(home,'network.log');
  const catalog={groq:{id:'groq',doc:'https://console.groq.com/docs',models:{
    a:{id:'openai/gpt-oss-120b',tool_call:true,cost:{input:0,output:0},limit:{context:131072},modalities:{input:['text']}}}}};
  // Only the public catalog answers; any other request (for example a local Ollama check) fails and is logged.
  await writeFile(path.join(home,'catalog.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
      if(String(url)==='https://models.dev/api.json') return Response.json(${JSON.stringify(catalog)});
      throw Error('offline');};`);
  const secret='synthetic-groq-secret-value';
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,SIDEKICK_GROQ_FREE_KEY:secret,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  // A developer's own gateway, local model, route or memory settings must not change what is served.
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_MEMORY','SIDEKICK_OPENROUTER_DISCOVERY']) delete childEnv[key];
  const prefix='sidekick://providers/inspect/';
  const malformed=['','Groq','groq/extra','groq?x=1','groq#frag','%67roq','../free','.hidden','a'.repeat(65)];
  const requests=[
    {method:'resources/templates/list'},
    {method:'resources/read',params:{uri:prefix+'groq'}},
    {method:'resources/read',params:{uri:prefix+'nosuch'}},
    ...malformed.map(id=>({method:'resources/read',params:{uri:prefix+id}})),
    {method:'resources/list'},
    {method:'tools/list'},
    {method:'resources/read',params:{uri:prefix+'cloudflare'}}
  ].map((r,i)=>({jsonrpc:'2.0',id:i+1,...r}));
  const out=execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',timeout:30000,
    input:requests.map(r=>JSON.stringify(r)).join('\n')+'\n'});
  assert.ok(!out.includes(secret),'no credential in any response');
  const replies=new Map(out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(r=>[r.id,r]));
  assert.equal(replies.size,requests.length);

  // Discoverable as a template, not as a tool or a fixed resource.
  assert.deepEqual(replies.get(1).result.resourceTemplates.map(r=>[r.uriTemplate,r.mimeType]),[['sidekick://research/section/{line}{?sha256,maxBytes}','text/markdown'],['sidekick://research/locate/{sha256}','application/json'],['sidekick://research/search{?q,afterLine,maxBytes,limit,view}','application/json'],['sidekick://providers/openrouter/probe-plan{/seed}{?since,check,model}','application/json'],[prefix+'{id}','application/json'],['sidekick://workspace/captures/before/{id}','application/json'],['sidekick://usage/panel/{period}','text/plain']]);
  assert.match(replies.get(1).result.resourceTemplates.find(r=>r.uriTemplate===prefix+'{id}').description,/Read-only/);
  const read=id=>{const c=replies.get(id).result.contents;assert.equal(c.length,1);assert.equal(c[0].mimeType,'application/json');return [c[0].uri,JSON.parse(c[0].text)];};

  // Supported ID: the same dossier as the CLI, from the public catalog only.
  const [groqUri,groq]=read(2);
  assert.equal(groqUri,prefix+'groq');
  assert.deepEqual([groq.id,groq.status,groq.activation,groq.verification.runnable],['groq','supported','none','not_checked']);
  assert.ok(groq.routes.some(r=>r.id==='groq'));
  assert.deepEqual(groq.catalog.models.map(m=>[m.model,m.contextLength,m.hasRoute]),[['openai/gpt-oss-120b',131072,true]]);
  assert.equal(groq.userActionToEnable,'free-sidekick keys set groq');
  assert.equal(groq.partialSetup,undefined,'Groq needs no account ID');

  // A provider that needs an account ID names the command for each missing half, as static setup facts.
  const [,cloudflare]=read(requests.length);
  assert.equal(cloudflare.userActionToEnable,'free-sidekick keys set cloudflare --account <id>');
  assert.deepEqual(cloudflare.partialSetup,{whenOnlyKeyIsMissing:'free-sidekick keys set cloudflare',
    whenOnlyAccountIdIsMissing:'free-sidekick keys set-account cloudflare --account <id>'});

  // Unknown ID: research leads, no route, nothing to enable.
  const [,unknown]=read(3);
  assert.deepEqual([unknown.status,unknown.curated,unknown.routes,unknown.userActionToEnable],['not_listed',null,[],null]);
  assert.match(unknown.researchNeeded.join(' '),/another ID/);

  // Malformed paths are rejected as invalid parameters, and never reach the catalog.
  malformed.forEach((id,i)=>{
    const reply=replies.get(4+i);
    assert.equal(reply.result,undefined,id);
    assert.equal(reply.error.code,-32602,id);
    assert.match(reply.error.message,/Invalid provider ID/);
  });

  // Fixed resources and the lean tool surface are unchanged.
  const listed=replies.get(4+malformed.length).result.resources.map(r=>r.uri);
  assert.ok(listed.includes('sidekick://providers/free'));
  assert.ok(!listed.some(uri=>uri.startsWith(prefix)));
  assert.deepEqual(replies.get(5+malformed.length).result.tools.map(tool=>tool.name),['delegate','wait_many','follow_up','review_answer']);

  // At most the one public catalog request; no inference, no other host, nothing enabled.
  const urls=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  assert.deepEqual([...new Set(urls.filter(url=>!url.startsWith('http://127.0.0.1')))],['https://models.dev/api.json']);
  assert.equal(urls.filter(url=>url==='https://models.dev/api.json').length,1);
  await assert.rejects(readFile(path.join(home,'.free-sidekick','settings.json')),{code:'ENOENT'});
});
test('connect guides a fresh profile to browser authorization when no route is configured',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-first-run-'));
  try {
    const childEnv={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
      NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
    for(const key of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[key]) childEnv[key]=process.env[key];
    const expectFailure=(mode,pattern)=>assert.throws(()=>execFileSync(process.execPath,[bin,'connect',mode,'--workspace',home],{
      cwd:home,env:childEnv,stdio:'pipe',timeout:20000
    }),error=>error.status===1 && pattern.test(String(error.stderr)));
    for(const [response,localDiagnostic] of [
      ["throw Error('offline')", /Ollama is not reachable at http:\/\/127\.0\.0\.1:11434\. Start it, then retry/],
      ["return new Response('<html>')", /Ollama returned an unreadable model list/],
      ["return Response.json({models:{}})", /Ollama returned an unreadable model list/]
    ]) {
      await writeFile(path.join(home,'offline.mjs'),"globalThis.fetch=async()=>{"+response+"};");
      // The explicit opt-out is respected: no install advice, just the setting that turned it off.
      expectFailure('auto',/No free worker is configured\. Keyless OpenCode models are turned off by SIDEKICK_OPENCODE_CLI=0\..*browser.*connect openrouter/s);
      expectFailure('local',localDiagnostic);
    }
    await assert.rejects(readFile(path.join(home,'.sidekick','fallback-policy')),{code:'ENOENT'});
  } finally {await rm(home,{recursive:true,force:true});}
});
test('OpenRouter onboarding identifies a rejected key override before discovery or registration',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-rejected-key-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const keyFile=path.join(home,'provider.env'), mock=path.join(home,'reject.mjs');
  await writeFile(keyFile,'SIDEKICK_OPENROUTER_FREE_KEY=synthetic-rejected-fixture');
  await writeFile(mock,"globalThis.fetch=async url=>{if(String(url)!=='https://openrouter.ai/api/v1/key')process.exit(23);return new Response(null,{status:401});};");
  const isolated={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:keyFile,NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
  for(const name of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[name]) isolated[name]=process.env[name];
  assert.throws(()=>execFileSync(process.execPath,[bin,'connect','openrouter','--workspace',home],
    {cwd:home,env:isolated,stdio:'pipe',timeout:10000}),error=>{
    assert.equal(error.status,1);
    assert.match(String(error.stderr),/rejected the configured key.*remove that override.*repeat the original connect openrouter/s);
    assert.doesNotMatch(String(error.stderr)+String(error.stdout),/synthetic-rejected-fixture/);
    return true;
  });
  for(const registration of ['.mcp.json','.codex/config.toml'])
    await assert.rejects(readFile(path.join(home,registration)),{code:'ENOENT'});
});
test('Windows saved keys load when the host supplies a different PowerShell module path',{skip:process.platform!=='win32'},async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-dpapi-module-path-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const keyDir=path.join(home,'FreeSidekick','keys');
  await mkdir(keyDir,{recursive:true});
  const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const env={SystemRoot:process.env.SystemRoot,LOCALAPPDATA:home,USERPROFILE:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),TEST_KEY_FILE:path.join(keyDir,'OpenRouter.dpapi')};
  for(const name of ['TEMP','TMP','APPDATA']) if(process.env[name]) env[name]=process.env[name];
  execFileSync(shell,['-NoProfile','-NonInteractive','-Command',
    "ConvertTo-SecureString 'synthetic-dpapi' -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -NoNewline -LiteralPath $env:TEST_KEY_FILE"],{env});
  // The all-provider loader must keep the working OpenRouter credential if another file is corrupt.
  const damaged=path.join(keyDir,'Groq.dpapi');
  await writeFile(damaged,'damaged-synthetic-credential');
  const {spawnSync}=await import('node:child_process');
  const diagnostic=spawnSync(process.execPath,[bin,'doctor','--workspace',home],{
    env:{...env,PSModulePath:path.join(home,'empty-modules'),SIDEKICK_OPENCODE_CLI:'0'},
    cwd:home,encoding:'utf8',timeout:15000});
  assert.equal(diagnostic.status,0);
  assert.match(diagnostic.stdout,/OpenRouter: key found/);
  assert.match(diagnostic.stderr,/could not decrypt the saved groq key/);
  assert.doesNotMatch(diagnostic.stdout+diagnostic.stderr,/synthetic-dpapi|damaged-synthetic-credential/);
  assert.equal(await readFile(damaged,'utf8'),'damaged-synthetic-credential');
  const mock=path.join(home,'quota.mjs');
  await writeFile(mock,"globalThis.fetch=async(url,opts)=>{if(String(url)!=='https://openrouter.ai/api/v1/key'||opts.headers.Authorization!=='Bearer synthetic-dpapi')process.exit(23);return new Response(null,{status:401})};");
  assert.throws(()=>execFileSync(process.execPath,[bin,'account','status','openrouter'],{
    env:{...env,PSModulePath:path.join(home,'empty-modules'),NODE_OPTIONS:'--import='+pathToFileURL(mock).href},
    cwd:home,stdio:'pipe',timeout:15000}),error=>{
      assert.equal(error.status,1);
      assert.equal(JSON.parse(error.stdout).state,'invalid_key');
      assert.doesNotMatch(String(error.stderr)+String(error.stdout),/synthetic-dpapi/);
      return true;
    });
});
test('first-run connect and doctor point to keyless OpenCode before account sign-in',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-keyless-hint-'));
  try {
    const netLog=path.join(home,'network.log');
    await writeFile(path.join(home,'offline.mjs'),
      "import {appendFileSync} from 'node:fs';globalThis.fetch=async url=>{appendFileSync("+JSON.stringify(netLog)+",String(url)+'\\n');throw Error('offline');};");
    // No PATH and an empty profile, so no OpenCode CLI can be found; no keys.
    const base={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OVH_ANONYMOUS:'0',
      NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
    for(const key of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[key]) base[key]=process.env[key];
    const {spawnSync}=await import('node:child_process');
    const cli=(env,...args)=>spawnSync(process.execPath,[bin,...args,'--workspace',home],{cwd:home,env,encoding:'utf8',timeout:20000});

    const missing=cli(base,'connect','--host','codex','--scope','project','--fallback','FreeOnly');
    assert.equal(missing.status,1);
    assert.match(missing.stderr,/No free worker is configured\. For keyless hosted models, install the OpenCode CLI and run node .*connect opencode.*connect openrouter.*connect local/s);
    const commands=missing.stderr.split(/\r?\n/).filter(line=>/connect (opencode|openrouter|local) --workspace/.test(line));
    assert.equal(commands.length,3);
    for(const command of commands) {
      assert.ok(command.includes(home));
      assert.match(command,/--host codex --scope project --fallback FreeOnly$/);
    }
    const groqSignup=JSON.parse(await readFile(new URL('./providers.json',import.meta.url),'utf8')).find(p=>p.id==='groq').signup;
    assert.ok(missing.stderr.includes(groqSignup));
    assert.match(missing.stderr,/enter the key privately.*keys set groq.*repeat your original connect command/s);
    for(const registration of ['.mcp.json','.codex/config.toml','.sidekick/fallback-policy'])
      await assert.rejects(readFile(path.join(home,registration)),{code:'ENOENT'});
    const doctorMissing=cli(base,'doctor');
    assert.match(doctorMissing.stdout,/OpenCode CLI not found.*node .*free-sidekick\.mjs'? connect opencode/);
    assert.match(doctorMissing.stdout,/OpenRouter browser sign-in.*node .*free-sidekick\.mjs'? connect openrouter/);
    // Missing keys: OpenRouter points to browser consent; a plain key provider still points to keys set.
    const providers=JSON.parse(await readFile(new URL('./providers.json',import.meta.url),'utf8'));
    const keyLine=id=>doctorMissing.stdout.split('\n').find(l=>l.includes(providers.find(p=>p.id===id).label+':'))??'';
    assert.match(keyLine('openrouter'),/node .*free-sidekick\.mjs'? keys login openrouter/);
    assert.doesNotMatch(keyLine('openrouter'),/key found/);
    assert.match(keyLine('groq'),/node .*free-sidekick\.mjs'? keys set groq/);
    assert.doesNotMatch(keyLine('groq'),/keys login/);

    const disabled={...base,SIDEKICK_OPENCODE_CLI:'0'};
    const doctorOff=cli(disabled,'doctor');
    assert.match(doctorOff.stdout,/OpenCode CLI worker off \(SIDEKICK_OPENCODE_CLI=0\)/);
    assert.doesNotMatch(doctorOff.stdout,/install it for keyless/);

    // Only the local Ollama inventory check may be attempted; no provider is contacted.
    const requests=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
    assert.ok(requests.every(url=>new URL(url).hostname==='127.0.0.1'),requests.join(', '));
    await assert.rejects(readFile(path.join(home,'.sidekick','fallback-policy')),{code:'ENOENT'});
  } finally {await rm(home,{recursive:true,force:true});}
});
test('doctor reports each registration as verified, stale, unknown or absent, per host and scope', async t => {
  const {dir} = await ownedTempDir(t, 'minions-doctor-stale-');
  const project = path.join(dir, 'project with spaces'), home = path.join(dir, 'home'), codexHome = path.join(home, '.codex');
  await mkdir(path.join(project, '.codex'), {recursive: true});
  await mkdir(codexHome, {recursive: true});
  await writeFile(path.join(dir, 'offline.mjs'), "globalThis.fetch = async () => { throw Error('offline'); };");
  const gone = path.join(dir, 'old-checkout', 'bin', 'free-sidekick.mjs');
  const folder = path.join(dir, 'odd-checkout', 'bin', 'free-sidekick.mjs');
  await mkdir(folder, {recursive: true}); // a directory where the launcher should be is not usable
  const claudeFile = path.join(project, '.mcp.json'), projectToml = path.join(project, '.codex', 'config.toml'), userToml = path.join(codexHome, 'config.toml');
  const claudeEntry = (command, args) => JSON.stringify({mcpServers: {'free-sidekick': {command, args}}});
  const tomlEntry = (launcher, target = project) => ['# free-sidekick:start (managed by `free-sidekick install`)', '[mcp_servers.free-sidekick]',
    'command = "node"', `args = ${JSON.stringify([launcher, 'serve', '--workspace', target])}`, '# free-sidekick:end', ''].join('\n');
  async function doctor(files) {
    for (const [file, text] of Object.entries(files)) text === null ? await rm(file, {force: true}) : await writeFile(file, text);
    const out = execFileSync(process.execPath, [bin, 'doctor', '--workspace', project], {cwd:dir, encoding: 'utf8', env: {...env,
      HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, SIDEKICK_GROQ_FREE_KEY: 'synthetic-secret-value',
      NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'offline.mjs')).href}});
    assert.doesNotMatch(out, /synthetic-secret-value/, 'no credential is printed');
    return out;
  }
  const relativeBin = path.relative(dir, bin).split(path.sep).join('/');
  const scriptArg = /^[a-z0-9_./:-]+$/i.test(relativeBin) ? relativeBin : `'${relativeBin}'`;
  const repair = `run: node ${scriptArg} install`;
  const claude = 'Claude Code project registration (.mcp.json)', codexProject = 'Codex project registration (.codex/config.toml)';
  const codexUser = `Codex user registration (${userToml})`;
  const staleLine = (what, launcher) => ` !! ${what} points to a Minions launcher that is missing or not a file: ${launcher}`;
  // Every registration stale (moved checkout): one line and one reinstall command per host and scope.
  let out = await doctor({[claudeFile]: claudeEntry('node', [gone, 'serve', '--workspace', project]), [projectToml]: tomlEntry(gone), [userToml]: tomlEntry(gone)});
  assert.ok(out.includes(staleLine(claude, gone)), out);
  assert.ok(out.includes(`${repair} --host claude --workspace '${project}'`));
  assert.ok(out.includes(staleLine(codexProject, gone)));
  assert.ok(out.includes(`${repair} --host codex --workspace '${project}'`));
  assert.ok(out.includes(staleLine(codexUser, gone)));
  assert.ok(out.includes(`${repair} --scope user --host codex`));
  const printedRepairs = out.split(/\r?\n/).filter(line => line.includes('From this directory, run: '))
    .map(line => line.split('From this directory, run: ')[1]);
  assert.equal(printedRepairs.length, 3);
  const shell = process.platform === 'win32' ? 'powershell.exe' : '/bin/sh';
  const shellArgs = process.platform === 'win32' ? ['-NoProfile','-NonInteractive','-Command'] : ['-c'];
  const repairEnv = {...env, HOME:home, USERPROFILE:home, CODEX_HOME:codexHome,
    PATH:path.dirname(process.execPath) + path.delimiter + (process.env.PATH ?? '')};
  for (const command of printedRepairs) {
    execFileSync(shell, [...shellArgs, command], {cwd:dir, env:repairEnv, stdio:'pipe'});
  }
  out = await doctor({});
  for (const registration of [claude,codexProject,codexUser]) {
    assert.ok(out.includes(` ok ${registration}: launcher found`), out);
  }
  assert.deepEqual(JSON.parse(await readFile(claudeFile,'utf8')).mcpServers['free-sidekick'].args,
    [bin,'serve','--workspace',project]);
  assert.equal(existsSync(path.join(dir,'.mcp.json')), false);
  // Healthy project, stale user: both reported, the healthy one does not hide the other.
  out = await doctor({[claudeFile]: claudeEntry('node', [bin, 'serve', '--workspace', project]), [projectToml]: tomlEntry(bin), [userToml]: tomlEntry(gone)});
  assert.ok(out.includes(` ok ${claude}: launcher found`) && out.includes(` ok ${codexProject}: launcher found`), out);
  assert.ok(out.includes(staleLine(codexUser, gone)), out);
  const copiedFrom = path.join(dir, 'old project');
  out = await doctor({[claudeFile]:claudeEntry('node',[bin,'serve','--workspace',copiedFrom]),
    [projectToml]:tomlEntry(bin, copiedFrom)});
  for (const name of [claude,codexProject]) {
    assert.ok(out.includes(` !! ${name} launches Minions in a different workspace: ${copiedFrom}`), out);
    assert.ok(!out.includes(` ok ${name}: launcher found`), out);
  }
  // The reverse, and a directory in place of the launcher.
  out = await doctor({[projectToml]: tomlEntry(folder), [userToml]: tomlEntry(bin)});
  assert.ok(out.includes(staleLine(codexProject, folder)) && out.includes(` ok ${codexUser}: launcher found`), out);
  // Launchers Minions did not write, and unreadable files, are reported as not checked, never as ok or stale.
  out = await doctor({[claudeFile]: claudeEntry('my-wrapper', [gone, 'serve']), [projectToml]: "[mcp_servers.free-sidekick]\ncommand = 'node'\n", [userToml]: null});
  assert.ok(out.includes(` -  ${claude} uses a launcher Minions did not write; not checked`), out);
  assert.ok(out.includes(` -  ${codexProject} uses a launcher Minions did not write; not checked`), out);
  out = await doctor({[claudeFile]: claudeEntry('node', ['${CLAUDE_PLUGIN_ROOT}/bin/free-sidekick.mjs', 'serve'])});
  assert.ok(out.includes(` -  ${claude} uses a launcher Minions did not write; not checked`), out);
  out = await doctor({[claudeFile]: '{ not json'});
  assert.ok(out.includes(` -  ${claude} could not be read; not checked`), out);
  // Look-alikes are not registrations: markers, comments, strings and other servers mentioning free-sidekick.
  out = await doctor({
    [claudeFile]: JSON.stringify({mcpServers: {other: {command: 'node', args: ['free-sidekick', gone]}}}),
    [projectToml]: ['# free-sidekick:start', '# [mcp_servers.free-sidekick]', '# command = "node"', 'notes = """',
      '[mcp_servers.free-sidekick]', `args = ${JSON.stringify([gone, 'serve'])}`, '"""', '# free-sidekick:end', ''].join('\n'),
    [userToml]: null});
  assert.doesNotMatch(out, /launcher found|missing or not a file|not checked/, out);
  assert.ok(out.includes(` -  ${claude}, or use the plugin`), 'plugin hint when Claude Code has no project registration');
  assert.ok(out.includes(' -  Codex registration (project .codex/config.toml or ~/.codex/config.toml)'), 'neutral line when no Codex scope is registered');
  assert.ok(!out.includes(gone), 'a path inside a string or comment is never disclosed');
});
test('doctor shows a paid-usage OpenCode block as not ready, with its reason and reset command',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-doctor-blocked-'));
  try {
    const netLog=path.join(home,'network.log');
    await writeFile(path.join(home,'offline.mjs'),
      "import {appendFileSync} from 'node:fs';globalThis.fetch=async url=>{appendFileSync("+JSON.stringify(netLog)+",String(url)+'\\n');throw Error('offline');};");
    // doctor only checks that the OpenCode binary exists; it never runs it.
    const fakeOpenCode=path.join(home,'opencode.mjs');
    // doctor may ask the CLI for "run --help" (no model call); anything else would fail loudly.
    await writeFile(fakeOpenCode,openCodeHelp+"throw Error('doctor must not run OpenCode beyond --help');");
    const memory=path.join(home,'observations.ndjson');
    const base={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OVH_ANONYMOUS:'0',SIDEKICK_MEMORY:memory,
      SIDEKICK_OPENCODE_CLI:'1',SIDEKICK_OPENCODE_BIN:fakeOpenCode,
      NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
    for(const key of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[key]) base[key]=process.env[key];
    const {spawnSync}=await import('node:child_process');
    const doctor=()=>spawnSync(process.execPath,[bin,'doctor','--workspace',home],{cwd:home,env:base,encoding:'utf8',timeout:20000}).stdout;
    const routes=JSON.parse(await readFile(new URL('./routes.json',import.meta.url),'utf8'));
    const route=id=>routes.find(r=>r.id===id);
    const charged='2026-11-01T10:00:00.000Z';
    const charge=id=>({time:charged,route:route(id).profile,model:route(id).model,platform:'opencode',
      error:'OpenCode reported a positive cost',reason:'paid_usage_reported',openCodeReportedCharge:0.002});
    const rowOf=(out,id)=>out.split('\n').find(l=>l.includes(' '+id+' '));
    const save=records=>writeFile(memory,records.map(r=>JSON.stringify(r)).join('\n')+'\n');

    // One OpenCode route blocked, the other still ready.
    await save([charge('oc-deepseek')]);
    const one=doctor();
    assert.match(rowOf(one,'oc-deepseek'),/blocked_until_reset .*OpenCode reported a positive cost at 2026-11-01T10:00:00\.000Z; run free-sidekick reset oc-deepseek/);
    assert.doesNotMatch(rowOf(one,'oc-deepseek'),/ready_to_try|until 20/);
    assert.match(rowOf(one,'oc-nemotron'),/ready_to_try/);
    assert.match(one,/ ok OpenCode CLI found: keyless free models/);
    assert.match(one,/ ok 2 free model route\(s\) enabled, 1 ready to try/);

    // Every OpenCode route blocked: installed, but not presented as usable.
    await save([charge('oc-deepseek'),charge('oc-nemotron')]);
    const all=doctor();
    assert.match(all,/ !! OpenCode CLI found, but no OpenCode route is ready to try/);
    assert.doesNotMatch(all,/ ok OpenCode CLI found/);
    assert.match(all,/ !! 2 free model route\(s\) enabled, 0 ready to try/);
    assert.match(rowOf(all,'oc-nemotron'),/blocked_until_reset .*run free-sidekick reset oc-nemotron/);

    // A later reset for oc-deepseek lifts only that block.
    await save([charge('oc-deepseek'),charge('oc-nemotron'),
      {time:'2026-11-02T10:00:00.000Z',route:route('oc-deepseek').profile,model:route('oc-deepseek').model,kind:'cooldown_reset'}]);
    const reset=doctor();
    assert.match(rowOf(reset,'oc-deepseek'),/ready_to_try/);
    assert.doesNotMatch(rowOf(reset,'oc-deepseek'),/positive cost/);
    assert.match(rowOf(reset,'oc-nemotron'),/blocked_until_reset/);
    assert.match(reset,/ ok OpenCode CLI found: keyless free models/);

    // Route rows report the last recorded run from local history; the summary names the provider count.
    await save([]);
    const fresh=doctor();
    for(const id of ['oc-deepseek','oc-nemotron']) assert.match(rowOf(fresh,id),/ready_to_try.*no recorded run/,id);
    assert.match(fresh,/ ok 2 free model route\(s\) enabled, 2 ready to try across 1 configured provider\(s\)/);
    const attempt=(id,time,extra)=>({time,route:route(id).profile,model:route(id).model,platform:'opencode',
      taskKind:'terminal',delegationId:'history-'+id,turn:1,...extra});
    await save([
      attempt('oc-deepseek','2026-11-03T09:00:00.000Z',{requests:1,elapsedMs:1200,tools:['read_file']}),
      attempt('oc-nemotron','2026-11-03T09:05:00.000Z',{requests:1,elapsedMs:900,error:'Synthetic worker failure',reason:'worker_error'})
    ]);
    const history=doctor();
    assert.match(rowOf(history,'oc-deepseek'),/ready_to_try.*last run completed at 2026-11-03T09:00:00\.000Z/);
    // A past failure without a cooldown is reported beside, not instead of, ready_to_try.
    assert.match(rowOf(history,'oc-nemotron'),/ready_to_try.*last run failed at 2026-11-03T09:05:00\.000Z \(worker_error\)/);
    assert.doesNotMatch(rowOf(history,'oc-nemotron'),/Synthetic worker failure/,'no raw error text');
    assert.match(history,/ ok 2 free model route\(s\) enabled, 2 ready to try across 1 configured provider\(s\)/);

    const requests=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
    assert.ok(requests.every(url=>new URL(url).hostname==='127.0.0.1'),requests.join(', '));
  } finally {await rm(home,{recursive:true,force:true});}
});
test('doctor shows the last observed quota windows from local history, omitting unknown remaining counts',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-doctor-quota-');
  const netLog=path.join(home,'network.log');
  await writeFile(path.join(home,'offline.mjs'),
    "import {appendFileSync} from 'node:fs';globalThis.fetch=async url=>{appendFileSync("+JSON.stringify(netLog)+",String(url)+'\\n');throw Error('offline');};");
  const memory=path.join(home,'observations.ndjson');
  const base={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OVH_ANONYMOUS:'0',SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_MEMORY:memory,
    SIDEKICK_GROQ_FREE_KEY:'synthetic-groq',NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  for(const key of ['SystemRoot','TEMP','TMP','TMPDIR']) if(process.env[key]) base[key]=process.env[key];
  const {spawnSync}=await import('node:child_process');
  const doctor=()=>spawnSync(process.execPath,[bin,'doctor','--workspace',home],{cwd:home,env:base,encoding:'utf8',timeout:20000}).stdout;
  const groq=JSON.parse(await readFile(new URL('./routes.json',import.meta.url),'utf8')).find(r=>r.id==='groq');
  const rowOf=out=>out.split('\n').find(l=>l.includes(' groq '))??'';
  const observed='2026-11-27T12:00:00.000Z', passed='2026-11-27T23:59:00.000Z', future='2099-01-01T00:00:00.000Z';
  const save=rateLimits=>writeFile(memory,JSON.stringify({time:observed,route:groq.profile,model:groq.model,platform:'groq',
    taskKind:'terminal',requests:1,elapsedMs:400,rateLimits:{observedAt:observed,...rateLimits}})+'\n');

  await save({requestsPerDay:{limit:1000,remaining:0,resetAt:passed},tokensPerMinute:{limit:6000,remaining:42}});
  assert.match(rowOf(doctor()),new RegExp('quota observed '+observed.replace(/\./g,'\\.')+
    ': 0 requests/day \\(reset passed\\), 42 tokens/min \\(reset time unknown\\)'));

  // A window without a remaining count is left out; a future reset is printed as such.
  await save({requestsPerDay:{limit:1000,resetAt:future},tokensPerMinute:{remaining:7,resetAt:future}});
  const partial=rowOf(doctor());
  assert.match(partial,new RegExp('quota observed [^:]+:\\d{2}:\\d{2}\\.\\d{3}Z: 7 tokens/min \\(resets '+future.replace(/\./g,'\\.')+'\\)'));
  assert.doesNotMatch(partial,/requests\/day/);

  // Remaining counts that are not nonnegative integers are never shown.
  await save({requestsPerDay:{remaining:-1},tokensPerMinute:{remaining:1.5}});
  assert.doesNotMatch(rowOf(doctor()),/quota observed/);
  await save({requestsPerDay:{remaining:'5'}});
  assert.doesNotMatch(rowOf(doctor()),/quota observed/);

  const requests=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  assert.ok(requests.every(url=>new URL(url).hostname==='127.0.0.1'),requests.join(', '));
});
test('POSIX key entry preserves existing keys and refuses a damaged store', async t => {
  const config = await mkdtemp(path.join(tmpdir(), 'minions-posix-keys-'));
  t.after(() => rm(config, {recursive:true, force:true}));
  const file = path.join(config, 'free-sidekick', 'keys.json');
  // Exercise the non-Windows code path even when CI runs on Windows.
  const preloads = process.platform === 'win32'
    ? ['--import', 'data:text/javascript,Object.defineProperty(process,"platform",{value:"linux"})'] : [];
  const save = id => spawnSync(process.execPath, [...preloads, bin, 'keys', 'set', id], {
    env:{...process.env, XDG_CONFIG_HOME:config}, input:'synthetic-test-value\n', encoding:'utf8'
  });
  assert.equal(save('groq').status, 0);
  assert.equal(save('openrouter').status, 0);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {groq:'synthetic-test-value',openrouter:'synthetic-test-value'});
  for (const damaged of ['{"groq":"synthetic-old"', '[]', 'null', '{"groq":42}']) {
    await writeFile(file, damaged);
    const result = save('groq');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /saved key store is unreadable/);
    assert.doesNotMatch(result.stdout + result.stderr, /synthetic-/);
    assert.equal(await readFile(file, 'utf8'), damaged);
  }
});

test('keys set-account saves only the Cloudflare account ID, and doctor names the missing half',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-partial-account-');
  await writeFile(path.join(home,'offline.mjs'),"globalThis.fetch=async()=>{throw Error('offline');};");
  const cloudflare=JSON.parse(await readFile(new URL('./providers.json',import.meta.url),'utf8')).find(p=>p.id==='cloudflare');
  const account='synthetic-account-7f3a', token='synthetic-cloudflare-token';
  const base={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  for(const name of [cloudflare.keyEnv,cloudflare.accountEnv,...(cloudflare.accountAliasEnv??[])]) delete base[name];
  // Saved-key stores for both platforms hold a sentinel; saving an account ID must leave them untouched.
  const keyFiles=[path.join(home,'FreeSidekick','keys','Cloudflare.dpapi'),path.join(home,'free-sidekick','keys.json')];
  await mkdir(path.dirname(keyFiles[0]),{recursive:true});
  await mkdir(path.dirname(keyFiles[1]),{recursive:true});
  await writeFile(keyFiles[0],'sentinel-dpapi');
  await writeFile(keyFiles[1],'{"groq":"sentinel"}');
  const settings=path.join(home,'.free-sidekick','settings.json');
  const {spawnSync}=await import('node:child_process');
  const cli=(args,extra={})=>spawnSync(process.execPath,[bin,...args],{env:{...base,...extra},encoding:'utf8',input:'',timeout:30000});
  const savedAccount=async()=>{try{return JSON.parse(await readFile(settings,'utf8'))[cloudflare.accountEnv];}catch{return undefined;}};
  const quiet=(run,label)=>{
    for(const secret of [account,token]) assert.ok(!(run.stdout+run.stderr).includes(secret),label+': no value printed');
  };

  // Invalid requests save nothing.
  for(const args of [['keys','set-account','cloudflare'],['keys','set-account','cloudflare','--account'],
    ['keys','set-account','cloudflare','--account','bad id!'],['keys','set-account','groq','--account',account],
    ['keys','set-account','no-such-provider','--account',account]]) {
    const run=cli(args);
    assert.notEqual(run.status,0,args.join(' '));
    quiet(run,args.join(' '));
    assert.equal(await savedAccount(),undefined,args.join(' '));
  }

  // Key only.
  const keyOnly=cli(['doctor','--workspace',home],{[cloudflare.keyEnv]:token});
  assert.match(keyOnly.stdout,/Cloudflare Workers AI: key found, account ID missing.*node .*free-sidekick\.mjs'? keys set-account cloudflare --account <id>/);
  quiet(keyOnly,'doctor key only');

  // Saving the account ID: no key prompt, no value echoed, key stores unchanged.
  const save=cli(['keys','set-account','cloudflare','--account',account]);
  assert.equal(save.status,0,save.stderr);
  quiet(save,'set-account');
  assert.doesNotMatch(save.stdout,/Enter your|Create a (free|trial) key/);
  assert.equal(await savedAccount(),account);
  assert.equal(await readFile(keyFiles[0],'utf8'),'sentinel-dpapi');
  assert.equal(await readFile(keyFiles[1],'utf8'),'{"groq":"sentinel"}');

  // Account only, then both.
  const accountOnly=cli(['doctor','--workspace',home]);
  assert.match(accountOnly.stdout,/Cloudflare Workers AI: account ID found, key missing/);
  quiet(accountOnly,'doctor account only');
  const both=cli(['doctor','--workspace',home],{[cloudflare.keyEnv]:token});
  assert.match(both.stdout,/Cloudflare Workers AI: key found(?!, account ID missing)/);
  assert.doesNotMatch(both.stdout,/Cloudflare Workers AI: (account ID found, key missing|key found, account ID missing)/);
  quiet(both,'doctor both');
});
test('capabilities note records a sourced capability in the history a fresh lean MCP session reads',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-capability-note-');
  const workspace=path.join(home,'ws');
  await mkdir(workspace);
  const netLog=path.join(home,'network.log'), memory=path.join(home,'observations.ndjson');
  await writeFile(path.join(home,'offline.mjs'),
    "import {appendFileSync} from 'node:fs';globalThis.fetch=async url=>{appendFileSync("+JSON.stringify(netLog)+",String(url)+'\\n');throw Error('offline');};");
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_GROQ_FREE_KEY:'synthetic-groq',SIDEKICK_OPENCODE_CLI:'0',
    SIDEKICK_OVH_ANONYMOUS:'0',SIDEKICK_MEMORY:memory,NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  // The default (lean) surface.
  for(const key of ['SIDEKICK_TOOLS','SIDEKICK_ROUTES','FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_ROOT']) delete childEnv[key];
  const route=JSON.parse(await readFile(new URL('./routes.json',import.meta.url),'utf8')).find(r=>r.id==='groq-vision');
  const {spawnSync}=await import('node:child_process');
  const note=(...args)=>spawnSync(process.execPath,[bin,'capabilities','note',...args,'--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:30000});
  const lines=async()=>(await readFile(memory,'utf8').catch(()=>'')).split('\n').filter(Boolean).length;
  const rowOf=()=>{
    const out=execFileSync(process.execPath,[bin,'serve','--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:30000,
      input:JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://session/capabilities'}})+'\n'});
    const summary=JSON.parse(JSON.parse(out.split('\n').find(Boolean)).result.contents[0].text);
    return summary.providers.flatMap(p=>p.models).find(m=>m.id==='groq-vision');
  };
  // A saved note as written: the exposed time and source must come from history.
  const saved=async index=>JSON.parse((await readFile(memory,'utf8')).split('\n').filter(Boolean)[index]);
  const before=rowOf();
  assert.ok(before.capabilities.includes('vision'),'curated vision before any note');
  assert.equal(before.capabilityNotes,undefined,'no notes before one is recorded');

  const unsupported=note(route.id,'vision','unsupported','--source',route.source);
  assert.equal(unsupported.status,0,unsupported.stderr);
  assert.equal(await lines(),1);
  const afterFirst=rowOf(), first=await saved(0);
  assert.ok(!afterFirst.capabilities.includes('vision'),'a fresh session sees the unsupported note');
  assert.equal(first.source,route.source);
  assert.ok(Number.isFinite(Date.parse(first.time)));
  assert.deepEqual(afterFirst.capabilityNotes,[{capability:'vision',supported:false,source:first.source,recordedAt:first.time}]);

  const supported=note(route.id,'vision','supported','--source',route.source);
  assert.equal(supported.status,0,supported.stderr);
  assert.equal(await lines(),2);
  const afterRevision=rowOf(), second=await saved(1);
  assert.ok(afterRevision.capabilities.includes('vision'),'the later supported note wins');
  // Only the newest note per capability is shown.
  assert.deepEqual(afterRevision.capabilityNotes,[{capability:'vision',supported:true,source:second.source,recordedAt:second.time}]);

  // Invalid verdicts and unofficial sources are refused without writing history.
  for(const args of [[route.id,'vision','maybe','--source',route.source],[route.id,'vision','false','--source',route.source],
    [route.id,'vision','unsupported','--source','https://example.com/vision'],[route.id,'vision','unsupported']]) {
    const run=note(...args);
    assert.notEqual(run.status,0,args.join(' '));
    assert.equal(await lines(),2,args.join(' '));
  }
  assert.deepEqual(rowOf().capabilityNotes,[{capability:'vision',supported:true,source:second.source,recordedAt:second.time}],
    'refused notes change nothing');
  // Only the local Ollama inventory check may be attempted; no provider is contacted.
  const requests=(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  assert.ok(requests.every(url=>new URL(url).hostname==='127.0.0.1'),requests.join(', '));
});
test('connect preserves an existing fallback choice and defaults only new projects to FreeOnly',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-connect-policy-'));
  try {
    const mock=path.join(home,'probe.mjs');
    await writeFile(mock,`
      import cp from 'node:child_process';
      import {syncBuiltinESMExports} from 'node:module';
      const original=cp.spawnSync;
      cp.spawnSync=(bin,args,...rest)=>args?.[1]==='probe'
        ? {status:0,stdout:JSON.stringify({verified:true,served:{provider:'groq',model:'fixture'}})}
        : original(bin,args,...rest);
      syncBuiltinESMExports();
      globalThis.fetch=async()=>new Response('<html>');
    `);
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
    const policy=path.join(home,'.sidekick','fallback-policy');
    const connect=(...args)=>execFileSync(process.execPath,[bin,'connect','--workspace',home,...args],{env:childEnv});
    connect();
    assert.equal(await readFile(policy,'utf8'),'FreeOnly');
    await writeFile(policy,'AllowNative');
    connect();
    assert.equal(await readFile(policy,'utf8'),'AllowNative');
    connect('--fallback','FreeOnly');
    assert.equal(await readFile(policy,'utf8'),'FreeOnly');
    connect('--fallback','AllowNative');
    assert.equal(await readFile(policy,'utf8'),'AllowNative');
    const isolated={...childEnv,CODEX_HOME:path.join(home,'user-codex')};
    const globalConnect=host=>execFileSync(process.execPath,[bin,'connect','--scope','user','--host',host],
      {cwd:home,env:isolated,encoding:'utf8'});
    const pluginInstructions=globalConnect('claude');
    assert.match(pluginInstructions,/"registered": false/);
    assert.match(pluginInstructions,/\/plugin marketplace add seddik-degla-ai\/minions\s/);
    assert.match(pluginInstructions,/\/plugin install free-sidekick@free-sidekick\s/);
    assert.equal(await readFile(path.join(home,'.free-sidekick','fallback-policy'),'utf8'),'FreeOnly');
    assert.match(globalConnect('codex'),/"registered": true/);
    assert.match(await readFile(path.join(isolated.CODEX_HOME,'config.toml'),'utf8'),/mcp_servers\.free-sidekick/);
    assert.equal(await readFile(path.join(home,'.free-sidekick','fallback-policy'),'utf8'),'FreeOnly');
    assert.equal(await readFile(policy,'utf8'),'AllowNative');
    const workerUrl=new URL('./worker.mjs',import.meta.url).href;
    const checkPolicy=()=>execFileSync(process.execPath,['--input-type=module','-e',
      "const {applyFallbackPolicy}=await import("+JSON.stringify(workerUrl)+");console.log((await applyFallbackPolicy({status:'native_fallback'})).status)"],
      {env:{...isolated,SIDEKICK_ROOT:home},encoding:'utf8'}).trim();
    assert.equal(checkPolicy(),'native_fallback');
    await rm(policy);
    assert.equal(checkPolicy(),'unavailable');
  } finally {await rm(home,{recursive:true,force:true});}
});

test('OpenRouter onboarding respects quota and prioritizes verified and configured models',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'minions-onboarding-'));
  try {
    const mock=path.join(home,'mock.mjs');
    await writeFile(mock,`
      import cp from 'node:child_process';
      import {syncBuiltinESMExports} from 'node:module';
      import {appendFileSync} from 'node:fs';
      const base={pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
      globalThis.fetch=async url=>{
        if(url.endsWith('/key')) return Response.json({data:{free_model_daily_requests:{used:0,remaining:Number(process.env.TEST_LEFT),limit:50}}});
        if(url.endsWith('/models')) return Response.json({data:['aaa/a:free','bbb/b:free','ccc/c:free','ddd/d:free','recursive/flint-v1.0:free'].map(id=>({...base,id}))});
        return Response.json({data:{endpoints:[base]}});
      };
      const orig=cp.spawnSync;
      cp.spawnSync=(bin,args,opts)=>{
        if(args[1]!=='probe') return orig(bin,args,opts);
        const model=args[2];
        if(opts.env.SIDEKICK_WORKER_ROUNDS!=='2' || opts.timeout>45000) throw Error('missing budget');
        appendFileSync(process.env.TEST_LOG,model+'\\n');
        return {status:0,stdout:model===process.env.TEST_PASS?JSON.stringify({verified:true,served:{provider:'openrouter',model}}):'invalid response'};
      };
      syncBuiltinESMExports();
    `);
    const log=path.join(home,'calls');
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,SIDEKICK_OPENROUTER_FREE_KEY:'fixture',
      SIDEKICK_OPENROUTER_LAST_MODEL:'ddd/d:free',TEST_LOG:log,NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
    const {spawnSync}=await import('node:child_process');
    const run=(remaining,pass='')=>spawnSync(process.execPath,[bin,'connect','openrouter'],{env:{...childEnv,TEST_LEFT:String(remaining),TEST_PASS:pass},encoding:'utf8'});
    assert.equal(run(1).status,1);
    await assert.rejects(readFile(log),{code:'ENOENT'});
    const limited=run(4);
    assert.match(limited.stderr,/"untried":3/);
    assert.deepEqual((await readFile(log,'utf8')).trim().split('\n'),['ddd/d:free','recursive/flint-v1.0:free']);
    await writeFile(log,'');
    const capped=run(50);
    assert.match(capped.stderr,/"untried":2/);
    assert.match(capped.stderr,/invalid_probe_output/);
    const success=run(50,'recursive/flint-v1.0:free');
    assert.equal(success.status,0,success.stderr);
    const verified=JSON.parse(success.stdout);
    assert.equal(verified.worker.model,'recursive/flint-v1.0:free');
    // The earlier failed candidate is reported by ID and reason code only; the winner is not repeated.
    assert.deepEqual(verified.previousAttempts,[{route:'ddd/d:free',reason:'invalid_probe_output'}]);
    const oneShot=run(50,'ddd/d:free');
    assert.equal(oneShot.status,0,oneShot.stderr);
    const first=JSON.parse(oneShot.stdout);
    assert.equal(first.worker.model,'ddd/d:free');
    assert.equal(Object.hasOwn(first,'previousAttempts'),false);
    assert.deepEqual(Object.keys(first),['verified','worker','workspace','registered','registeredHosts']);
  } finally {await rm(home,{recursive:true,force:true});}
});

test('CLI and MCP separate paid subscriptions from free variants, including in old snapshots',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'sidekick-access-'));
  try {
    const mock=path.join(home,'catalog.mjs');
    await writeFile(mock,`
      globalThis.fetch=async()=>{
        const entries=[['opencode-go','example-free',0],['opencode','example-free',0],['openrouter','lab/a:free',0],['lmstudio','local',0],['other','b',2]];
        // Second phase: the same Gemini model under Google's Developer API (aliased to gemini) and under Vertex AI.
        if(process.env.TEST_GOOGLE) entries.push(['google','gemini-3.6-flash',0],['google','gemini-unrouted-lite',0],['google-vertex','gemini-3.6-flash',0]);
        const catalog={};
        for(const [id,model,price] of entries) {
          catalog[id]??={id,models:{}};
          catalog[id].models[model]={id:model,tool_call:true,cost:{input:price,output:price}};
        }
        return Response.json(catalog);
      };
    `);
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
    const options={env:childEnv,encoding:'utf8'};
    const report=JSON.parse(execFileSync(process.execPath,[bin,'providers','refresh'],options));
    const counts={free_variant:1,local_runtime:1,paid_subscription:1,unverified:1};
    assert.deepEqual(report.byAccess,counts);
    assert.equal(report.added.find(m=>m.provider==='opencode-go').accessSource,'https://opencode.ai/docs/console/go/');
    const old=JSON.parse(await readFile(report.file,'utf8'));
    for(const m of old.models) {delete m.access;delete m.accessSource;}
    await writeFile(report.file,JSON.stringify(old));
    const request={jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://providers/free'}};
    const rpc=JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{...options,input:JSON.stringify(request)+'\n'}));
    const summary=JSON.parse(rpc.result.contents[0].text);
    assert.deepEqual(summary.byAccess,counts);
    assert.deepEqual(summary.providers.find(p=>p.provider==='opencode').byAccess,{unverified:1});
    assert.deepEqual(summary.providers.find(p=>p.provider==='opencode-go').byAccess,{paid_subscription:1});

    // Per-provider platform and named-route matches are scoped to that exact catalog product.
    execFileSync(process.execPath,[bin,'providers','refresh'],{...options,env:{...childEnv,TEST_GOOGLE:'1'}});
    const googleRpc=JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{...options,input:JSON.stringify(request)+'\n'}));
    const providers=JSON.parse(googleRpc.result.contents[0].text).providers;
    const row=id=>providers.find(p=>p.provider===id);
    // google is the Gemini Developer API: one listing matches a named Gemini route, the other does not.
    assert.deepEqual([row('google').platform,row('google').namedRouteMatches],['gemini',1]);
    // Vertex AI lists the same model but is a separate product with no Minions platform or route.
    assert.deepEqual([row('google-vertex').platform,row('google-vertex').namedRouteMatches],[null,0]);
    assert.equal(row('other'),undefined,'a positive-price model is excluded from the free inventory');
  } finally {await rm(home,{recursive:true,force:true});}
});

test('MCP providers/free/vision lists hosted image-input candidates by provider and leaves providers/free unchanged',async t=>{
  const {dir:home}=await ownedTempDir(t,'minions-vision-discovery-');
  const netLog=path.join(home,'network.log');
  const m=(id,input,cost=0)=>({id,tool_call:true,cost:{input:cost,output:cost},...(input===undefined?{}:{modalities:{input,output:['text']}})});
  // A synthetic public catalog. Every listing is $0 except the one under "paid".
  const catalog={
    visionlab:{id:'visionlab',models:{
      a:m('vl-image',['text','IMAGE']),b:m('vl-text',['text']),c:m('vl-unknown'),d:m('vl-empty',[])}},
    openrouter:{id:'openrouter',models:{a:m('lab/see:free',['image','text']),b:m('lab/plain:free',['text'])}},
    'opencode-go':{id:'opencode-go',models:{a:m('go-vision',['image']),b:m('go-unknown')}},
    lmstudio:{id:'lmstudio',models:{a:m('local-vision',['image']),b:m('local-unknown')}},
    textonly:{id:'textonly',models:{a:m('only-text',['text'])}},
    paid:{id:'paid',models:{a:m('pricey-vision',['image'],2)}}};
  await writeFile(path.join(home,'catalog.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');
      if(String(url)==='https://models.dev/api.json') return Response.json(${JSON.stringify(catalog)});
      throw Error('offline');};`);
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'catalog.mjs')).href};
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_MEMORY','SIDEKICK_OPENROUTER_DISCOVERY']) delete childEnv[key];
  const catalogRequests=async()=>(await readFile(netLog,'utf8').catch(()=>'')).split('\n').filter(u=>u==='https://models.dev/api.json').length;

  // Cache the synthetic catalog once; the MCP reads below must come from that snapshot.
  execFileSync(process.execPath,[bin,'providers','refresh'],{env:childEnv,encoding:'utf8'});
  assert.equal(await catalogRequests(),1);
  const uris=['sidekick://providers/free','sidekick://providers/free/vision'];
  const messages=[{method:'resources/list'},...uris.map(uri=>({method:'resources/read',params:{uri}}))];
  const out=execFileSync(process.execPath,[bin,'serve','--workspace',home],{env:childEnv,encoding:'utf8',timeout:30000,
    input:messages.map((r,i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,...r})).join('\n')+'\n'});
  const replies=new Map(out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(r=>[r.id,r]));
  assert.equal(await catalogRequests(),1,'no further catalog request while serving');
  const read=id=>{const c=replies.get(id).result.contents;assert.equal(c.length,1);assert.equal(c[0].mimeType,'application/json');return JSON.parse(c[0].text);};

  // Both are fixed, discoverable resources.
  const listed=replies.get(1).result.resources;
  for(const uri of uris) assert.ok(listed.some(r=>r.uri===uri && r.mimeType==='application/json'),uri);

  // Vision: hosted free candidates with image input, grouped by provider, with exact model IDs.
  const vision=read(3);
  assert.equal(vision.inputModality,'image');
  const row=id=>vision.providers.find(p=>p.provider===id);
  assert.deepEqual(vision.providers.map(p=>p.provider).sort(),['openrouter','visionlab']);
  assert.deepEqual([row('visionlab').models,row('visionlab').candidates,row('visionlab').byAccess],[['vl-image'],1,{unverified:1}]);
  // Absent and empty modality lists are counted separately, never presented as vision models.
  assert.equal(vision.unknownModalityModels,2);
  assert.deepEqual([row('openrouter').models,row('openrouter').candidates,row('openrouter').byAccess,row('openrouter').namedVisionRouteMatches],
    [['lab/see:free'],1,{free_variant:1},0]);
  for(const p of vision.providers) assert.ok(p.models.every(id=>typeof id==='string'),p.provider);
  // Paid subscriptions, local runtimes, text-only and priced listings are excluded, including their unknown-modality rows.
  for(const id of ['opencode-go','lmstudio','textonly','paid']) assert.equal(row(id),undefined,id);
  assert.deepEqual(vision.byAccess,{free_variant:1,local_runtime:0,paid_subscription:0,unverified:1},'unverified stays labeled as unverified');
  for(const id of ['go-vision','local-vision','pricey-vision','vl-text']) assert.ok(!JSON.stringify(vision).includes(id),id);

  // The generic summary keeps its prior shape and counts every free candidate, whatever its inputs.
  const free=read(2);
  assert.equal(free.inputModality,undefined);
  assert.deepEqual(free.byAccess,{free_variant:2,local_runtime:2,paid_subscription:2,unverified:5});
  assert.ok(free.providers.some(p=>p.provider==='textonly'));
  assert.deepEqual(free.providers.find(p=>p.provider==='opencode-go').byAccess,{paid_subscription:2});
  assert.equal(free.stale,false);
});

test('connect and probe honor explicit local model configuration before saved settings',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'sidekick-precedence-'));
  try {
    const config=path.join(home,'workers.env'),log=path.join(home,'models'),mock=path.join(home,'mock.mjs');
    await mkdir(path.join(home,'.free-sidekick'));
    await writeFile(path.join(home,'.free-sidekick','settings.json'),JSON.stringify({SIDEKICK_OLLAMA_MODEL:'saved:1',SIDEKICK_OPENROUTER_DISCOVERY:'1'}));
    await writeFile(config,'SIDEKICK_OLLAMA_MODEL=file:1\nSIDEKICK_OPENROUTER_DISCOVERY=0\n');
    await writeFile(mock,`
      import {appendFileSync} from 'node:fs';
      globalThis.fetch=async (url,options)=>{
        if(String(url).endsWith('/api/show')) appendFileSync(process.env.TEST_LOG,process.env.SIDEKICK_OPENROUTER_DISCOVERY+'/'+JSON.parse(options.body).model+'\\n');
        return new Response(null,{status:404});
      };
    `);
    const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
      SIDEKICK_ENV_FILE:config,TEST_LOG:log,NODE_OPTIONS:'--import='+pathToFileURL(mock).href};
    delete childEnv.SIDEKICK_OLLAMA_MODEL;
    delete childEnv.SIDEKICK_OPENROUTER_DISCOVERY;
    const {spawnSync}=await import('node:child_process');
    for(const args of [['probe','ollama'],['connect','local']]){
      for(const [override,expected] of [[{},'file:1'],[{SIDEKICK_OLLAMA_MODEL:'shell:1'},'shell:1']]){
        await writeFile(log,'');
        const run=spawnSync(process.execPath,[bin,...args,'--workspace',home],{env:{...childEnv,...override},encoding:'utf8'});
        assert.equal(run.status,1);
        assert.deepEqual([...new Set((await readFile(log,'utf8')).trim().split('\n'))],['0/'+expected]);
      }
    }
  } finally {await rm(home,{recursive:true,force:true});}
});

test('lean MCP lets the host pin Ollama even when a hosted fallback is configured',async t=>{
  const {dir:home,own}=await ownedTempDir(t,'minions-local-only-');
  const mock=path.join(home,'mock.mjs'), log=path.join(home,'requests');
  await writeFile(mock,`
    import {appendFileSync} from 'node:fs';
    let calls=0;
    globalThis.fetch=async(url,options)=>{
      appendFileSync(process.env.TEST_LOG,String(url)+'\\n');
      if(String(url).endsWith('/api/show')) return Response.json({capabilities:['tools'],model_info:{'general.parameter_count':1000}});
      if(++calls<=2 && String(url).endsWith('/v1/chat/completions')) {
        const {model}=JSON.parse(options.body);
        const message=calls===1?{role:'assistant',tool_calls:[{id:'r',type:'function',function:{name:'read_file',arguments:'{"file":"<terminal>"}'}}]}:{role:'assistant',content:'synthetic marker'};
        return Response.json({model,choices:[{message}],usage:{prompt_tokens:10,completion_tokens:4}});
      }
      return new Response(null,{status:503});
    };
  `);
  const child=own(spawn(process.execPath,['--import',pathToFileURL(mock).href,bin,'serve','--workspace',home],{
    env:{...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,TEST_LOG:log,
      SIDEKICK_TOOLS:'lean',SIDEKICK_OLLAMA_MODEL:'qwen:test',SIDEKICK_MEMORY:path.join(home,'memory')},stdio:['pipe','pipe','inherit']}));
  child.stdout.setEncoding('utf8');
  const list=await rpc(child,{jsonrpc:'2.0',id:1,method:'tools/list',params:{}});
  const delegate=list.result.tools.find(t=>t.name==='delegate');
  assert.equal(delegate.inputSchema.properties.onlyRoute.type,'string');
  // A named model or keyless route maps to onlyRoute; prefer allows a takeover.
  assert.match(delegate.inputSchema.properties.onlyRoute.description,/route ID from the model list.*oc-nemotron.*user names a model, provider or keyless route/s);
  assert.match(delegate.inputSchema.properties.prefer.description,/other providers may take over/);
  assert.match(delegate.description,/Models \(route IDs for onlyRoute or prefer\): .*ollama\(/);
  assert.match(readFileSync(new URL('./skills/free-sidekick/SKILL.md',import.meta.url),'utf8'),
    /user names a model, provider or keyless route, set `onlyRoute`[^\n]*rather than switching routes/);
  const reply=await rpc(child,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'delegate',arguments:{
    task:'Read the marker',terminalOutput:'synthetic marker',onlyRoute:'ollama'}}});
  const first=JSON.parse(reply.result.content[0].text);
  assert.equal(first.status,'completed');
  const next=await rpc(child,{jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'follow_up',arguments:{
    delegationId:first.delegationId,afterTurn:1,task:'Check the marker again'}}});
  const handle=JSON.parse(next.result.content[0].text);
  const waited=await rpc(child,{jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'wait_many',arguments:{delegationIds:[handle.delegationId]}}});
  assert.equal(JSON.parse(waited.result.content[0].text).workers[0].status,'unavailable');
  const urls=(await readFile(log,'utf8')).trim().split('\n').map(s=>new URL(s));
  assert.ok(urls.some(u=>u.pathname==='/v1/chat/completions'));
  assert.ok(urls.every(u=>u.origin==='http://127.0.0.1:11434'));
});

test('MCP delegate names a missing capture or image by its relative path, without the workspace root or hosted inference',async t=>{
  // Reproduces the missing-capture run: a sibling capture exists, the one an old receipt names does not.
  const {dir:workspace,own}=await ownedTempDir(t,'minions-missing-capture-');
  const mock=path.join(workspace,'refuse.mjs'), log=path.join(workspace,'requests');
  // Logs and refuses every request the server makes; a model reply here would mean inference was attempted.
  await writeFile(mock,`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{ appendFileSync(process.env.TEST_LOG,String(url)+'\\n'); throw Error('refused by test'); };
  `);
  await mkdir(path.join(workspace,'minions-captures'));
  const stem='minions-captures/2026-11-28T10-15-02-117Z-3f9a1c2b7d4e';
  await writeFile(path.join(workspace,'minions-captures','2026-11-28T10-14-40-002Z-0a1b2c3d4e5f.stdout'),'build-b26 ok\n');
  const child=own(spawn(process.execPath,['--import',pathToFileURL(mock).href,bin,'serve','--workspace',workspace],{
    env:{...env,HOME:workspace,USERPROFILE:workspace,LOCALAPPDATA:workspace,XDG_CONFIG_HOME:workspace,TEST_LOG:log,
      SIDEKICK_GROQ_FREE_KEY:'synthetic-groq',SIDEKICK_MEMORY:path.join(workspace,'memory')},stdio:['pipe','pipe','inherit']}));
  child.stdout.setEncoding('utf8');
  await rpc(child,{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'0'}}});
  // Every spelling of the temp root that could leak: as given, resolved, forward slashes, and JSON-escaped.
  const roots=[...new Set([workspace,realpathSync(workspace)].flatMap(r=>[r,r.replaceAll('\\','/')]))];
  const leaks=text=>roots.filter(r=>text.includes(r)||text.includes(JSON.stringify(r).slice(1,-1)));
  const cases=[
    {missing:stem+'.stdout',args:{task:'Why did build-b27 fail? Cite the line.',files:[stem+'.stdout'],onlyRoute:'groq'}},
    {missing:'minions-captures/build-b27-panel.png',args:{task:'What does the panel show?',images:['minions-captures/build-b27-panel.png'],onlyRoute:'groq-vision'}},
  ];
  let id=1;
  for(const {missing,args} of cases){
    const reply=await rpc(child,{jsonrpc:'2.0',id:++id,method:'tools/call',params:{name:'delegate',arguments:{...args,nativeFallback:false}}});
    const raw=JSON.stringify(reply);
    assert.equal(reply.result?.isError,true,`${missing}: expected an MCP tool error, got ${raw}`);
    const text=reply.result.content.map(c=>c.text).join('\n');
    assert.ok(text.includes(missing),`${missing}: the error names the path as supplied: ${text}`);
    assert.match(text,/\b(locate|restore)\b/i,`${missing}: the error says how to recover: ${text}`);
    assert.deepEqual(leaks(raw),[],`${missing}: the reply exposes the workspace root: ${text}`);
  }
  // Initialization may probe the local Ollama endpoint; nothing may reach a hosted provider.
  const urls=existsSync(log)?(await readFile(log,'utf8')).trim().split('\n').filter(Boolean).map(s=>new URL(s)):[];
  const hosted=urls.filter(u=>!['127.0.0.1','localhost','[::1]'].includes(u.hostname));
  assert.deepEqual(hosted.map(String),[],'no hosted inference request was attempted');
  assert.ok(!urls.some(u=>u.pathname.endsWith('/chat/completions')),'no chat-completions request was attempted');
});

test('sidekick://workspace/captures lists only the served workspace captures by ID, as relative paths, without creating the folder',async t=>{
  const {dir:root}=await ownedTempDir(t,'minions-captures-resource-');
  const empty=path.join(root,'empty'), populated=path.join(root,'populated'), decoy=path.join(root,'decoy'), home=path.join(root,'home');
  for(const dir of [empty,populated,decoy,home]) await mkdir(dir);
  const netLog=path.join(home,'network');
  await writeFile(path.join(home,'offline.mjs'),`
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async url=>{appendFileSync(${JSON.stringify(netLog)},String(url)+'\\n');throw Error('offline');};`);
  // Stems exactly as the hook writes them: ISO time with ':' and '.' replaced by '-', then 12 hex digits.
  const older='2026-11-28T10-14-40-002Z-0a1b2c3d4e5f', newer='2026-11-28T10-15-02-117Z-3f9a1c2b7d4e';
  const decoyId='2026-11-28T11-00-00-000Z-dddddddddddd', body='CAPTURE-BODY-MARKER';
  const captures=path.join(populated,'minions-captures');
  await mkdir(captures);
  await writeFile(path.join(captures,older+'.stdout'),body+' older stdout\n');
  await writeFile(path.join(captures,newer+'.stdout'),body+' newer stdout\n');
  await writeFile(path.join(captures,newer+'.stderr'),body+' newer stderr\n');
  await writeFile(path.join(captures,'.gitignore'),'*\n');
  await writeFile(path.join(captures,'notes.txt'),body+' unrelated\n');
  await writeFile(path.join(captures,older+'.log'),body+' not a capture stream\n');
  await mkdir(path.join(decoy,'minions-captures'));
  await writeFile(path.join(decoy,'minions-captures',decoyId+'.stdout'),body+' decoy\n');

  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    // The hook's root variables point elsewhere; the resource must follow serve --workspace.
    MINIONS_CAPTURE_ROOT:decoy,CLAUDE_PROJECT_DIR:decoy,
    SIDEKICK_MEMORY:path.join(home,'memory'),NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  // The default (lean) surface: no SIDEKICK_TOOLS override, and no developer route or gateway settings.
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_OPENROUTER_DISCOVERY','SIDEKICK_ROOT']) delete childEnv[key];
  const uri='sidekick://workspace/captures';
  const forbidden=[root,empty,populated,decoy,...[root].map(r=>realpathSync(r))]
    .flatMap(p=>[p,p.replaceAll('\\','/')]).flatMap(p=>[p,JSON.stringify(p).slice(1,-1)]);
  const serve=workspace=>{
    const nextUri=uri+'/before/'+newer;
    const messages=[{method:'resources/list'},{method:'resources/read',params:{uri}},
      {method:'resources/read',params:{uri:nextUri}},{method:'resources/read',params:{uri:uri+'/before/invalid'}}];
    const out=execFileSync(process.execPath,[bin,'serve','--workspace',workspace],{env:childEnv,encoding:'utf8',timeout:30000,
      input:messages.map((m,i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,...m})).join('\n')+'\n'});
    const replies=new Map(out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(r=>[r.id,r]));
    assert.ok(replies.get(1).result.resources.some(r=>r.uri===uri && r.mimeType==='application/json'),'listed as a fixed JSON resource');
    const contents=replies.get(2).result.contents;
    assert.deepEqual([contents.length,contents[0].uri,contents[0].mimeType],[1,uri,'application/json']);
    const page=replies.get(3).result.contents[0];
    assert.equal(page.uri,nextUri);
    assert.deepEqual(JSON.parse(page.text).captures.map(row=>row.id),workspace===populated?[older]:[]);
    assert.equal(replies.get(4).error.code,-32602);
    assert.ok(!out.includes(body),'no capture body in any response');
    assert.deepEqual(forbidden.filter(p=>out.includes(p)),[],'no absolute path in any response');
    return JSON.parse(contents[0].text);
  };

  assert.deepEqual(serve(empty),{captures:[],truncated:false});
  assert.equal(existsSync(path.join(empty,'minions-captures')),false,'reading did not create the captures folder');

  assert.deepEqual(serve(populated),{captures:[
    {id:newer,files:['minions-captures/'+newer+'.stderr','minions-captures/'+newer+'.stdout']},
    {id:older,files:['minions-captures/'+older+'.stdout']},
  ],truncated:false});
  assert.deepEqual((await readdir(captures)).sort(),['.gitignore',older+'.log',older+'.stdout',
    newer+'.stderr',newer+'.stdout','notes.txt'].sort(),'earlier captures are preserved');
  // Startup may probe the local Ollama endpoint; nothing may reach a hosted provider.
  const urls=existsSync(netLog)?(await readFile(netLog,'utf8')).trim().split('\n').filter(Boolean).map(s=>new URL(s)):[];
  assert.deepEqual(urls.filter(u=>!['127.0.0.1','localhost','[::1]'].includes(u.hostname)).map(String),[],'no hosted request');
});

test('default delegate advertises nativeFallback, and false suppresses the native handoff that AllowNative permits',async t=>{
  const {dir:root,own}=await ownedTempDir(t,'minions-native-fallback-');
  const workspace=path.join(root,'ws'), home=path.join(root,'home');
  await mkdir(path.join(workspace,'.sidekick'),{recursive:true});
  await mkdir(home);
  await writeFile(path.join(workspace,'.sidekick','fallback-policy'),'AllowNative');
  await writeFile(path.join(home,'offline.mjs'), "globalThis.fetch=async()=>{throw Error('offline');};");
  const childEnv={...env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
    SIDEKICK_ENV_FILE:path.join(home,'empty.env'),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0',
    SIDEKICK_MEMORY:path.join(home,'memory'),NODE_OPTIONS:'--import='+pathToFileURL(path.join(home,'offline.mjs')).href};
  // The default (lean) surface: no SIDEKICK_TOOLS override, and no developer route or gateway settings.
  for(const key of ['FREELLMAPI_URL','FREELLMAPI_ADMIN_TOKEN','FREELLMAPI_API_KEY','SIDEKICK_TOOLS','SIDEKICK_OLLAMA_MODEL','SIDEKICK_ROUTES',
    'SIDEKICK_CODEX_FREE_MODEL','SIDEKICK_ANTIGRAVITY_FREE','SIDEKICK_OPENROUTER_DISCOVERY','SIDEKICK_ROOT','CLAUDE_PROJECT_DIR']) delete childEnv[key];
  const child=own(spawn(process.execPath,[bin,'serve','--workspace',workspace],{env:childEnv,stdio:['pipe','pipe','inherit']}));
  child.stdout.setEncoding('utf8');
  let id=0;
  await rpc(child,{jsonrpc:'2.0',id:++id,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'0'}}});

  const list=await rpc(child,{jsonrpc:'2.0',id:++id,method:'tools/list',params:{}});
  const delegate=list.result.tools.find(tool=>tool.name==='delegate');
  assert.deepEqual(delegate.inputSchema.properties.preferProbe?.enum,['unrecovered_job','search_coverage','sample_cutoff']);
  assert.equal(delegate.inputSchema.properties.preferProbeSince?.type,'string');
  assert.equal(delegate.inputSchema.properties.nativeFallback?.type,'boolean','the default delegate schema advertises nativeFallback');

  const call=async extra=>{
    const reply=await rpc(child,{jsonrpc:'2.0',id:++id,method:'tools/call',params:{name:'delegate',arguments:{
      task:'Which line reports the failure?',terminalOutput:'step 1 ok\nERROR E42 disk full\n',...extra}}});
    assert.notEqual(reply.result?.isError,true,JSON.stringify(reply));
    return JSON.parse(reply.result.content[0].text);
  };
  const omitted=await call({}), allowed=await call({nativeFallback:true}), refused=await call({nativeFallback:false});
  for(const [label,result] of [['omitted',omitted],['true',allowed]]) {
    assert.equal(result.status,'native_fallback',`${label}: ${JSON.stringify(result)}`);
    assert.equal(result.fallbackPolicy,'AllowNative',label);
  }
  assert.equal(refused.status,'unavailable',JSON.stringify(refused));
  assert.match(refused.parentAction,/own permitted tools/);
});

test('long investigation reminder counts small results and restarts on delegation', async () => {
  const {step, advisory} = await import('./bin/delegation-reminder.mjs');
  let state = {calls: 0, bytes: 0, cooldown: 0, seen: []};
  function advance(delegation = false) {
    const result = step(state, {delegation, bytes: 100});
    state = result.state;
    return result;
  }
  function quiet(count) {
    for (let i = 0; i < count; i++) assert.equal(advance().remind, false);
  }
  quiet(29);
  assert.equal(advance(true).remind, false);
  quiet(29);
  const result = advance();
  assert.equal(result.remind, true);
  assert.ok(advisory(result.calls, result.bytes).includes('30 shell/read results'));
  quiet(29);
  assert.equal(advance().remind, true);
});

test('Claude reminder counts only independent qualifying results and resets after delegation', async t => {
  const {dir:home}=await ownedTempDir(t,'minions-reminder-');
  const script=fileURLToPath(new URL('./bin/delegation-reminder.mjs',import.meta.url));
  const {spawnSync}=await import('node:child_process');
  let sequence=0;
  function event(tool='Bash', text='a'.repeat(8000), extra={}) {
    const result=spawnSync(process.execPath,[script],{
      env:{...process.env, FREE_SIDEKICK_REMINDER_STATE_DIR:home},
      input:JSON.stringify({hook_event_name:'PostToolUse',session_id:'main-test',
        tool_use_id:String(++sequence),tool_name:tool,tool_response:{stdout:text,stderr:''},...extra}),
      encoding:'utf8',timeout:5000});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim()?JSON.parse(result.stdout).hookSpecificOutput?.additionalContext:undefined;
  }
  for(let i=0;i<4;i++) assert.equal(event(),undefined);
  assert.equal(event('Bash',undefined,{tool_use_id:'4'}),undefined);
  assert.equal(event('Bash',undefined,{agent_id:'child'}),undefined);
  assert.equal(event('Bash',undefined,{session_id:'other'}),undefined);
  assert.match(event(),/sidekick|delegate/i);
  for(let i=0;i<19;i++) assert.equal(event(),undefined);
  event('mcp__free-sidekick__delegate','');
  for(let i=0;i<5;i++) assert.equal(event('Bash','ok'),undefined);
  assert.match(event('Bash','a'.repeat(40000)),/sidekick|delegate/i);
});

test('Bash output capture preserves separate streams and only replaces recoverable text', async t => {
  const {dir}=await ownedTempDir(t,'minions-capture-');
  const hook=fileURLToPath(new URL('./bin/capture-output.mjs',import.meta.url));
  const capture=(response, extra={})=>execFileSync(process.execPath,[hook],{
    cwd:dir, env:{...process.env,CLAUDE_PROJECT_DIR:dir},
    encoding:'utf8', input:JSON.stringify({cwd:dir, session_id:'fixture',
      hook_event_name:'PostToolUse',tool_name:'Bash',tool_response:response,...extra})});
  const stdout='stage Ï€\r\n'.repeat(2400)+'incident-87311';
  const stderr='one diagnostic\n';
  const response={stdout,stderr,interrupted:false,isImage:false};
  assert.equal(capture({...response,stdout:'ok'}).trim(),'');
  assert.equal(capture(response,{tool_name:'Read'}).trim(),'');
  assert.equal(capture({...response,isImage:true}).trim(),'');
  const replacement=JSON.parse(capture(response)).hookSpecificOutput.updatedToolOutput;
  assert.equal(replacement.interrupted,false);
  assert.ok(replacement.stdout.length<1000);
  assert.ok(!replacement.stdout.includes('incident-87311'));
  const folder=path.join(dir,'minions-captures');
  const entries=await readdir(folder,{recursive:true});
  const files=await Promise.all(entries.filter(p=>/\.(?:log|out|stdout|stderr)$/.test(p)).map(p=>readFile(path.join(folder,p),'utf8')));
  assert.ok(files.includes(stdout));
  assert.ok(files.includes(stderr));
  assert.equal(replacement.stderr,stderr);
  await writeFile(path.join(folder,'.gitignore'),'*\n!*.stdout\n');
  assert.equal(capture(response).trim(),'');
  assert.deepEqual(await readdir(folder,{recursive:true}),entries);
});

test('provider findings survive CLI retries and concurrent saves and are visible in the MCP dossier', async t => {
  const {dir:home}=await ownedTempDir(t,'minions-public-research-');
  const offline=path.join(home,'offline.mjs');
  await writeFile(offline,"globalThis.fetch=async()=>{throw Error('offline fixture')}");
  const opts={env:{...env,HOME:home,USERPROFILE:home,NODE_OPTIONS:'--import='+pathToFileURL(offline).href},encoding:'utf8'};
  const source='https://example.org/pricing', id='example-lab';
  const note=['providers','note',id,'--checked-at','2026-11-28','--source',source,'--claim','Example quota requires an account.'];
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,[bin,...args],opts));
  assert.equal(run(...note).saved,true);
  assert.equal(run(...note).saved,false);
  for (const [index,value] of [[4,'2026-02-30'],[6,'https://user:private@example.org/'],[6,'http://example.org'],[8,'two\nlines']]) {
    const invalid=[...note]; invalid[index]=value;
    const res=spawnSync(process.execPath,[bin,...invalid],opts);
    assert.equal(res.status,1);
    assert.doesNotMatch(res.stderr,/private@example/);
  }
  const url=new URL('./discovery.mjs',import.meta.url).href;
  const script=`import {saveProviderFinding} from ${JSON.stringify(url)};
    await Promise.all(Array.from({length:11},(_,i)=>saveProviderFinding('example-lab',{
      source:'https://example.org/docs',checkedAt:'2026-11-'+String(i+1).padStart(2,'0'),claim:'Finding '+i
    })));`;
  execFileSync(process.execPath,['--input-type=module','-e',script],opts);
  const dossier=run('providers','inspect',id,'--offline');
  assert.equal(dossier.localResearch.total,12);
  assert.equal(dossier.localResearch.findings.length,10);
  assert.equal(dossier.localResearch.findings[0].checkedAt,'2026-11-28');
  assert.equal(dossier.localResearch.findings.at(-1).checkedAt,'2026-11-03');
  assert.equal(dossier.localResearch.verified,false);
  assert.equal(dossier.activation,'none');
  assert.equal(dossier.userActionToEnable,null);
  assert.equal(run('providers','inspect','another-lab','--offline').localResearch,undefined);
  const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/read',params:{uri:'sidekick://providers/inspect/'+id}})+'\n';
  const reply=JSON.parse(execFileSync(process.execPath,[bin,'serve','--workspace',home],{...opts,input}));
  assert.deepEqual(JSON.parse(reply.result.contents[0].text).localResearch,dossier.localResearch);
});
test('probe-watch refreshes the catalog each cycle with a zero chat budget', async t => {
  const {dir} = await ownedTempDir(t, 'minions-watch-');
  const mock = path.join(dir, 'catalog.mjs');
  const log = path.join(dir, 'catalog-count');
  await writeFile(mock, `import {existsSync, appendFileSync} from 'node:fs';
    if (process.argv[2] === 'probe-watch' && process.env.WATCH_TIMERS) {
      globalThis.setTimeout = (callback, ms) => {
        appendFileSync(process.env.WATCH_TIMERS, ms + ' ');
        return setImmediate(callback);
      };
    }
    const free = {supported_parameters:['tools'],pricing:{prompt:'0',completion:'0'}};
    globalThis.fetch = async target => {
      if (target === 'https://openrouter.ai/api/v1/models') {
        const models = existsSync(process.env.WATCH_CALLS) ? ['a','b'] : ['a'];
        appendFileSync(process.env.WATCH_CALLS, '1');
        return Response.json({data:models.map(id => ({...free,id:'test/'+id+':free'}))});
      }
      if (process.env.WATCH_FAIL_B && target.endsWith('/test/b:free/endpoints')) return new Response('',{status:503});
      if (target.endsWith('/endpoints')) return Response.json({data:{endpoints:[free]}});
      throw Error('Unexpected request '+target);
    };`);
  const args = [bin,'probe-watch','--cycles','2','--interval-seconds','1','--requests-per-cycle','0'];
  const env = {...process.env, NODE_OPTIONS:'--import='+pathToFileURL(mock).href,
    SIDEKICK_MEMORY:path.join(dir,'history.ndjson'), WATCH_CALLS:log};
  const output = execFileSync(process.execPath, args, {env,cwd:dir,encoding:'utf8'});
  assert.equal(await readFile(log,'utf8'), '11');
  assert.equal(output.match(/"requestsUsed": 0/g)?.length, 2);
  assert.deepEqual([...output.matchAll(/"pendingChecksAtStart": (\d+)/g)].map(match => Number(match[1])), [3,6]);
  const failed = spawnSync(process.execPath, [...args,'--jsonl'], {env:{...env,
    WATCH_CALLS:path.join(dir,'partial-count'), WATCH_FAIL_B:'1'},cwd:dir,encoding:'utf8'});
  assert.equal(failed.status, 1);
  const reports = failed.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(reports.length, 2);
  assert.deepEqual(reports[0].lookupErrors, []);
  assert.equal(reports[1].lookupErrors[0].model, 'test/b:free');
  assert.deepEqual(reports.map(row => row.requestsUsed), [0,0]);
  const monthlyArgs = [...args];
  monthlyArgs[monthlyArgs.indexOf('--interval-seconds') + 1] = String(30 * 86400);
  const timers = path.join(dir,'monthly-timers');
  const monthlyCalls = path.join(dir,'monthly-catalog');
  execFileSync(process.execPath, monthlyArgs, {env:{...env,WATCH_TIMERS:timers,WATCH_CALLS:monthlyCalls},cwd:dir});
  assert.equal(await readFile(timers,'utf8'), '2147483000 444517000 ');
  assert.equal(await readFile(monthlyCalls,'utf8'), '11');
  assert.notEqual(spawnSync(process.execPath, [...args,'--cycles','1'], {env,cwd:dir}).status, 0);
  assert.equal(await readFile(log,'utf8'), '11');
});

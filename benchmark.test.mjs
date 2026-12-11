import {outsideCodeFences} from './test-markdown.mjs';
import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {copyFile,mkdir,mkdtemp,readFile,rename,rm,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

test('airport search receipt distinguishes a confirmed flight from a completed empty search', async () => {
  const file = new URL('./bench/receipts/airport-search-reply-formats.json', import.meta.url);
  const receipt = JSON.parse(await readFile(file, 'utf8'));
  const [header, ...rows] = receipt.terminalOutput.split('\n');
  assert.equal(header, 'Request Q7: eligible airports = EWR, JFK, LGA');
  const confirmed = [];
  const unchecked = [];
  const reported = [];
  for (const [index, row] of rows.entries()) {
    const match = /^(\w+) (completed; matches = (\w+)|inventory unavailable; no lookup result)$/.exec(row);
    assert.ok(match, 'Unexpected airport report on line ' + (index + 2));
    const [, origin, , id] = match;
    const line = index + 2;
    reported.push(origin);
    if (id === undefined) unchecked.push({origin, line});
    else if (id !== 'none') confirmed.push({id, origin, line});
  }
  assert.deepEqual(reported.toSorted(), ['EWR', 'JFK', 'LGA']);
  assert.deepEqual(receipt.expected, {example:confirmed[0], confirmed, unchecked, complete:unchecked.length === 0});

  const structuredRuns = receipt.runs.filter(run => run.status === 'completed' && run.task.includes('Return only a JSON object'));
  assert.equal(structuredRuns.length, 1);
  const [run] = structuredRuns;
  const answer = JSON.parse(run.answer);
  assert.deepEqual(answer.example, receipt.expected.example);
  assert.deepEqual(answer.unchecked, unchecked);
  assert.equal(answer.complete, receipt.expected.complete);
  assert.deepEqual(answer.confirmed, [...confirmed, {id:null, origin:'JFK', line:3}]);
  assert.equal(rows[1], 'JFK completed; matches = none');
  assert.equal(run.review.verdict, 'incorrect');
});

test('npm release review receipts preserve the source hunk, excerpts and same-route usage', async () => {
  const load = async name => JSON.parse(await readFile(new URL('./bench/receipts/npm-base-cmd-'+name+'.json', import.meta.url), 'utf8'));
  const [diff, full] = await Promise.all([load('diff'), load('full')]);
  const capture = /^BEFORE npm 11\.0\.0\n([\s\S]+)AFTER npm 11\.1\.0\n([\s\S]+)$/.exec(full.terminalOutput);
  assert.ok(capture, 'Expected both labeled release sources');
  const [before, after] = capture.slice(1);
  const hash = source => createHash('sha256').update(source).digest('hex');
  assert.equal(hash(before), '286c3042a3d2762ba9a77a7dd2e01a9e3ce19ffe4ae99befabed83c62ee690e1');
  assert.equal(hash(after), 'c156bf6fd4982100590145308b4cafd0552ffcf60d41ac6c4bb7ddadd69851cb');
  const lines = before.split('\n');
  const removed = lines.indexOf('        /* eslint-disable-next-line max-len */');
  assert.equal(removed, 126);
  assert.equal(lines.toSpliced(removed, 1).join('\n'), after);
  const hunk = lines.slice(removed-3, removed+4).map((line, i) => (i===3 ? '-' : ' ')+line);
  const expected = ['--- before/package/lib/base-cmd.js','+++ after/package/lib/base-cmd.js',
    '@@ -124,7 +124,6 @@', ...hunk, ''];
  assert.equal(diff.terminalOutput, expected.join('\n'));
  assert.deepEqual(diff.sourceLines, [7,8,9].map(line => ({file:'<terminal>',line,text:expected[line-1]})));
  assert.equal(diff.status, 'completed');
  assert.equal(diff.review.verdict, 'accepted');
  assert.equal(full.runs.length, 2);
  for (const run of full.runs) {
    assert.equal(run.status, 'unavailable');
    assert.equal(run.attemptReason, 'timeout');
    assert.equal(run.answer, undefined);
  }
  const runs = [diff, ...full.runs];
  assert.equal(new Set(runs.map(run => run.delegationId)).size, 3);
  const usage = runs.map(run => {
    assert.equal(run.attempts.length, 1);
    const [attempt] = run.attempts;
    assert.equal(attempt.route, 'sidekick-oc-nemotron');
    assert.equal(attempt.model, 'opencode/nemotron-3.5-lightning-free');
    assert.equal(attempt.usageComplete, true);
    return [attempt.requests, attempt.inputTokens, attempt.outputTokens];
  });
  assert.deepEqual(usage, [[3,10946,342],[3,14643,148],[1,7437,28]]);
});

for (const [receipt,input,output] of [
  ['job-final-failure-citation.json',761,260],
  ['job-final-failure-out-of-order.json',769,256],
]) test('saved log worker cites the final failed attempt in '+receipt, async () => {
  const file = fileURLToPath(new URL('./bench/receipts/'+receipt, import.meta.url));
  const trial = JSON.parse(await readFile(file, 'utf8'));
  const latest = new Map();
  for (const [index, text] of trial.terminalOutput.split('\n').entries()) {
    if (text === 'batch closed') continue;
    const parsed = /^job (\w+) attempt (\d+) (failed|succeeded)$/.exec(text);
    assert.ok(parsed, 'Unrecognized trial row: '+text);
    const [,job,number,status] = parsed;
    if (!latest.has(job) || Number(number) > latest.get(job).number)
      latest.set(job, {number:Number(number), status, line:index+1, text});
  }
  const failed = [...latest].filter(([,row]) => row.status === 'failed');
  assert.equal(failed.length, 1);
  const [[job, row]] = failed;
  assert.equal(trial.answer.replace(/\s+/gu,' '), job+' (terminal:'+row.line+')');
  const replay = fileURLToPath(new URL('./bench/replay-terminal-citations.mjs', import.meta.url));
  const evidence = JSON.parse(execFileSync(process.execPath,[replay,'--show-origin',file],{encoding:'utf8'}));
  assert.deepEqual(evidence.sourceLines,[{file:'<terminal>',line:row.line,text:row.text,excerptOrigin:'replay'}]);
  assert.equal(trial.review.verdict,'accepted');
  assert.equal(trial.attempts.length,1);
  const [attempt]=trial.attempts;
  assert.deepEqual(trial.served,{provider:attempt.platform,model:attempt.model});
  assert.deepEqual([attempt.requests,attempt.inputTokens,attempt.outputTokens,attempt.usageComplete],[2,input,output,true]);
});

test('matched log replay checks seed labels and the four published correct answers', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'minions-swapped-probes-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const receipts = join(dir, 'bench', 'receipts');
  await mkdir(receipts, {recursive:true});
  await mkdir(join(dir,'bin'));
  for (const name of ['probe-fixture.mjs', 'bin/history.mjs', 'bench/replay-log-probes.mjs']) {
    await copyFile(new URL(name, import.meta.url), join(dir, name));
  }
  const files = ['unrecovered-job-first-position.json', 'unrecovered-job-matched.json'];
  const trials = await Promise.all(files.map(async name =>
    JSON.parse(await readFile(new URL('bench/receipts/'+name, import.meta.url), 'utf8'))));
  const replay = join(dir, 'bench', 'replay-log-probes.mjs');
  for (const swapped of [false, true]) {
    for (const [i, trial] of trials.entries()) {
      const runs = trials[swapped ? 1-i : i].runs;
      await writeFile(join(receipts, files[i]), JSON.stringify({...trial, runs}));
    }
    const run = () => execFileSync(process.execPath, [replay], {encoding:'utf8', stdio:'pipe'});
    if (swapped) assert.throws(run, err => err.status === 1 && err.stdout === '' && err.stderr.includes('seed fixture mismatch'));
    else {
      assert.equal(JSON.parse(run()).length, 4);
      const summary = JSON.parse(execFileSync(process.execPath, [replay,'--summary'], {encoding:'utf8'}));
      assert.deepEqual(summary.map(r => [r.provider,r.model,r.seeds,r.correct,r.requests,r.inputTokens,r.outputTokens,r.totalTokens]), [
        ['groq','openai/gpt-oss-120b',[0,7],2,4,2385,553,2938],
        ['nvidia','nvidia/nemotron-3-ultra-550b-a55b',[0,7],2,4,3664,723,4387]
      ]);
      for (const [requests,tokens,expected] of [[1000,200000,[68,45]],[4,2938,[1,0]],[3,9999,[0,0]],[0,0,[0,0]]]) {
        const rows = JSON.parse(execFileSync(process.execPath,[replay,'--budget',String(requests),String(tokens)]));
        assert.deepEqual(rows.map(row => row.budget.wholePairs),expected);
      }
      for (const invalid of ['-1','1.5','9007199254740992']) {
        assert.throws(() => execFileSync(process.execPath,[replay,'--budget','8',invalid],{stdio:'pipe'}),
          err => err.status === 2 && err.stdout.length === 0);
      }
    }
  }
  const groq = trials[1].runs.find(row => row.served.provider === 'groq');
  const changedTrial = structuredClone(trials[1]);
  const changedRun = changedTrial.runs.find(row => row.served.provider === 'groq');
  changedRun.served.model = changedRun.review.model = changedRun.attempts.at(-1).model = 'replacement-model';
  await writeFile(join(receipts, files[0]), JSON.stringify(trials[0]));
  await writeFile(join(receipts, files[1]), JSON.stringify(changedTrial));
  for (const args of [[], ['--summary']]) {
    assert.throws(() => execFileSync(process.execPath, [replay, ...args], {encoding:'utf8', stdio:'pipe'}),
      err => err.status === 1 && err.stdout === '' && err.stderr.includes('model differs for groq, seed 7'));
  }
  groq.answer = /^job (.+) retry succeeded$/m.exec(groq.checkInput)[1];
  groq.verified = false;
  groq.review.verdict = 'incorrect';
  for (const [i, trial] of trials.entries()) {
    await writeFile(join(receipts, files[i]), JSON.stringify(trial));
  }
  assert.throws(() => execFileSync(process.execPath, [replay], {encoding:'utf8', stdio:'pipe'}),
    err => err.status === 1 && err.stdout === '' && err.stderr.includes('groq, seed 7'));
});

test('JUnit worker citation coverage distinguishes prose line references from numbered markers', async () => {
  const {replayTerminalCitations} = await import('./worker.mjs');
  const receipt = JSON.parse(await readFile(new URL('bench/receipts/junit-shared-body-ordinals.json', import.meta.url), 'utf8'));
  const lines = receipt.terminalOutput.split('\n');
  assert.deepEqual(receipt.sourceLines.map(row => [row.line, row.text]), lines.map((text, i) => [i+1, text]));
  for (const [answer, expectedLines, unknown] of [
    [receipt.answer, [1,2,3,4], 3],
    [receipt.answer.replace(/【[^】]+】/gu, ''), [1,2,3,4], 0],
    [receipt.answer.replace(/\(line\s+\d+\)/giu, ''), [1], 3],
  ]) {
    const report = replayTerminalCitations(answer, receipt.terminalOutput, []);
    assert.deepEqual(report.sourceLines.map(row => row.line), expectedLines);
    assert.equal(report.unknownNumberedSourceCitations ?? 0, unknown);
  }
});

test('benchmark topics have unique URIs and README study links resolve',async ()=>{
  const {benchmarkSections,readBenchmarkTopic}=await import('./benchmark-catalog.mjs');
  const seen=new Set();
  for(const {uri} of await benchmarkSections()) {
    assert.ok(!seen.has(uri),'Duplicate benchmark topic: '+uri);
    seen.add(uri);
  }
  const readme=await readFile(new URL('./README.md',import.meta.url),'utf8');
  const links=new Set(Array.from(readme.matchAll(/\]\((BENCHMARK\.md#[^)]+)\)/g),match=>match[1]));
  assert.ok(links.size>0);
  for(const link of links) assert.ok(await readBenchmarkTopic(link),'Unknown README study: '+link);
});

test('direct worker guide evidence links resolve in the packaged catalog',async ()=>{
  const {benchmarkSections,receiptFiles,replayFiles,sourceFiles}=await import('./benchmark-catalog.mjs');
  const {readJsonPointer}=await import('./json-pointer.mjs');
  const guide=await readFile(new URL('./skills/free-sidekick/REFERENCE.md',import.meta.url),'utf8');
  const links=guide.matchAll(/\]\((sidekick:\/\/benchmarks\/(?:topics|receipts|replays|sources)\/[^)]+)\)/g);
  const targets=new Set(Array.from(links,match=>match[1]));
  const topics=new Set((await benchmarkSections()).map(section=>section.uri));
  assert.ok(targets.size>0);
  for(const uri of targets) {
    if(topics.has(uri)) continue;
    const pointerLink=/^(sidekick:\/\/benchmarks\/receipts\/[^/]+)\/value\/(.+)$/.exec(uri);
    const target=pointerLink ? pointerLink[1] : uri;
    const path=receiptFiles.get(target) ?? replayFiles.get(target) ?? sourceFiles.get(target);
    assert.ok(path,uri);
    const contents=await readFile(new URL('./'+path,import.meta.url));
    if(pointerLink) {
      const value=readJsonPointer(contents.toString('utf8'),decodeURIComponent(pointerLink[2]));
      assert.notEqual(value,undefined,uri);
    }
  }
});

test('worker guide benchmark search links return at least one topic',async ()=>{
  const {benchmarkSections,matchingBenchmarks}=await import('./benchmark-catalog.mjs');
  const guide=await readFile(new URL('./skills/free-sidekick/REFERENCE.md',import.meta.url),'utf8');
  const sections=await benchmarkSections();
  const links=guide.matchAll(/\]\(sidekick:\/\/benchmarks\/search\/([^)]*)\)/g);
  const queries=new Set(Array.from(links,match=>match[1]));
  assert.ok(queries.size>0);
  for(const encoded of queries) {
    assert.ok(!encoded.includes('/'),encoded);
    const query=decodeURIComponent(encoded);
    assert.ok(matchingBenchmarks(sections,query,false).length>0,`No benchmark titles match: ${query}`);
  }
});

test('saved provider offer judgments replay against their cited notes and deadline states',()=>{
  const script=fileURLToPath(new URL('./bench/replay-provider-offer-cutoffs.mjs',import.meta.url));
  assert.match(execFileSync(process.execPath,[script],{encoding:'utf8'}),/Verified 4 worker judgments/);
});

test('a running catalog reloads a same-size replacement with the original modification time',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-catalog-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const modulePath=join(dir,'benchmark-catalog.mjs'), doc=join(dir,'BENCHMARK.md');
  await copyFile(new URL('./benchmark-catalog.mjs',import.meta.url),modulePath);
  await writeFile(join(dir,'package.json'),'{"files":[]}');
  const fixedTime=new Date('2025-01-01T00:00:00Z');
  await writeFile(doc,'## Alpha\n\nfirst\n');
  await utimes(doc,fixedTime,fixedTime);
  const {readBenchmarkTopic}=await import(pathToFileURL(modulePath));
  async function concurrentTopic(anchor) {
    const topics=await Promise.all(Array.from({length:16},()=>readBenchmarkTopic(anchor)));
    assert.ok(topics[0]);
    for(const topic of topics) assert.strictEqual(topic,topics[0],'Parallel readers should share one parsed topic');
    return topics[0];
  }
  const first=await concurrentTopic('#alpha');
  assert.match(first.text,/first/);
  const replacement=join(dir,'replacement.md');
  await writeFile(replacement,'## Bravo\n\nlater\n');
  await utimes(replacement,fixedTime,fixedTime);
  await rename(replacement,doc);
  const later=await concurrentTopic('#bravo');
  assert.match(later.text,/later/);
  assert.notStrictEqual(later,first);
  assert.equal(await readBenchmarkTopic('#alpha'),undefined);
  await rename(doc,replacement);
  await assert.rejects(readBenchmarkTopic('#bravo'),{code:'BENCHMARK_CATALOG_MISSING'});
  await rename(replacement,doc);
  assert.match((await readBenchmarkTopic('#bravo')).text,/later/);
});

test('workflow searches reflect edits to a nested guide without restarting',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-guide-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const modulePath=join(dir,'benchmark-catalog.mjs'), guideDir=join(dir,'skills','free-sidekick');
  await mkdir(guideDir,{recursive:true});
  await copyFile(new URL('./benchmark-catalog.mjs',import.meta.url),modulePath);
  await writeFile(join(dir,'package.json'),'{"files":[]}');
  const {referenceSections,searchReference}=await import(pathToFileURL(modulePath));
  for(const [current,absent] of [['alpha','bravo'],['bravo','alpha']]) {
    await writeFile(join(guideDir,'REFERENCE.md'),'## Parent\n\n### Child\n\n\u03bb '+current+'\n');
    const sections=await referenceSections();
    for(const related of [true,false]) {
      assert.deepEqual(searchReference(sections,current,related),[{title:'Child',uri:'sidekick://reference/parent/child',
        resourceBytes:Buffer.byteLength(sections[0].subsections[0].markdown)}]);
      assert.deepEqual(searchReference(sections,absent,related),[]);
      assert.equal(searchReference(sections,'Parent',related)[0].resourceBytes,Buffer.byteLength(sections[0].markdown));
    }
  }
});

test('a missing topic parent is suggested only when the leaf identifies one study',async ()=>{
  const {nestedTopicUri}=await import('./benchmark-catalog.mjs');
  const prefix='sidekick://benchmarks/topics/';
  const sections=['a/retry','b/retry','a/unique'].map(path=>({uri:prefix+path}));
  assert.equal(nestedTopicUri(sections,prefix+'unique'),prefix+'a/unique');
  for(const path of ['retry','absent','wrong/unique','unique?x']) {
    assert.equal(nestedTopicUri(sections,prefix+path),null);
  }
});

test('a topic can return just its packaged evidence paths',()=>{
  const cli=fileURLToPath(new URL('./bin/free-sidekick.mjs',import.meta.url));
  const read=(topic,...flags)=>execFileSync(process.execPath,[cli,'benchmarks','read',
    'sidekick://benchmarks/topics/'+topic,...flags],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  assert.deepEqual(JSON.parse(read('which-nodes-need-follow-up-after-an-error-count','--receipts')),
    ['bench/receipts/stderr-omitted-code.json','bench/receipts/loghub-recovery-prompt.json']);
  const carrierTopic='would-every-carrier-pass-an-aircraft-data-coverage-requirement';
  for (const flags of [[], ['--overview'], ['--receipts'], ['--replays']]) {
    const output = read(carrierTopic,...flags);
    const bytes = Buffer.byteLength(output);
    assert.equal(read(carrierTopic,...flags,'--max-bytes',String(bytes)),output);
    assert.throws(()=>read(carrierTopic,...flags,'--max-bytes',String(bytes-1)),
      error=>error.status === 1 && error.stdout === '' && error.stderr.includes('Read requires '+bytes+' bytes'));
  }
  assert.throws(()=>read(carrierTopic,'--max-bytes','-1'),/nonnegative safe integer/);
  assert.deepEqual(JSON.parse(read(carrierTopic,'--receipts')),['bench/receipts/shared-id-ranking-bounds.json']);
  assert.deepEqual(JSON.parse(read(carrierTopic+'/can-missing-manufacturing-years-reverse-a-carrier-ranking','--receipts')),[]);
  assert.deepEqual(JSON.parse(read('when-should-workers-own-identifiers-instead-of-time-windows','--replays')),
    ['bench/survey-loghub-levels.py']);
  assert.throws(()=>read('missing-topic','--replays','--receipts'),/Use benchmarks read/);
  assert.throws(()=>read('missing-topic','--receipts'),/Unknown benchmark topic URI\. Run .+ benchmarks suggest "your question", then pass a returned uri to benchmarks read/);
  const anchor='how-many-flight-records-have-a-reported-aircraft-manufacturing-year';
  for(const prefix of ['#','BENCHMARK.md#']) {
    assert.equal(execFileSync(process.execPath,[cli,'benchmarks','read',prefix+anchor],{encoding:'utf8'}),read(anchor));
  }
  assert.throws(()=>read('missing-topic','--receipts','false'),/Use benchmarks read/);
});

test('offline receipt lookup preserves the full file and projects a field without reading arbitrary paths',async()=>{
  const cli=fileURLToPath(new URL('./bin/free-sidekick.mjs',import.meta.url));
  const file='bench/receipts/notice-attribution-layouts.json';
  const uri='sidekick://benchmarks/receipts/notice-attribution-layouts.json';
  const lookup=(...args)=>execFileSync(process.execPath,[cli,'benchmarks','receipt',...args],{stdio:['ignore','pipe','pipe']});
  const bytes=await readFile(new URL('./'+file,import.meta.url));
  assert.deepEqual(lookup(file),bytes);
  assert.deepEqual(lookup(uri),bytes);
  const projections = ['--fields','/runs/0/inputTokens','/runs/0/exactMatch'];
  const expectedPair = Buffer.from(JSON.stringify([JSON.parse(bytes).runs[0].inputTokens,false])+'\n');
  assert.deepEqual(lookup(uri,...projections,'--max-bytes',String(expectedPair.length)),expectedPair);
  for (const args of [[...projections,'--max-bytes',String(expectedPair.length-1)],
    [...projections,'/missing'],[...projections,'--outline'],['--fields','invalid'],['--fields']]) {
    assert.throws(()=>lookup(uri,...args),error=>error.status===1 && error.stdout.length===0);
  }
  const outlineBudget = String(lookup(uri,'--outline').length);
  assert.throws(()=>lookup(uri,'--max-bytes',outlineBudget),
    error=>error.status === 1 && error.stdout.length === 0 && /Try --outline.*--field/.test(error.stderr));
  assert.ok(JSON.parse(lookup(uri,'--outline','--max-bytes',outlineBudget)).keys.includes('runs'));
  for (const flags of [[], ['--outline'], ['--field','/runs/0/exactMatch'], ['--field','/runs','--key-counts']]) {
    const expected = lookup(uri,...flags);
    assert.deepEqual(lookup(uri,...flags,'--max-bytes',String(expected.length)),expected);
    assert.throws(()=>lookup(uri,...flags,'--max-bytes',String(expected.length-1)),
      error=>error.status === 1 && error.stdout.length === 0 && error.stderr.toString().includes('Read requires '+expected.length+' bytes'));
  }
  assert.deepEqual(JSON.parse(lookup(file,'--outline')),{bytes:bytes.length,keys:Object.keys(JSON.parse(bytes))});
  assert.deepEqual(JSON.parse(lookup(uri,'--field','/runs','--outline')),{type:'array',length:4});
  assert.deepEqual(JSON.parse(lookup(uri,'--field','/runs/0/inputTokens','--outline')),{type:'number'});
  assert.throws(()=>lookup(uri,'--outline','false'),/Use benchmarks receipt/);
  assert.equal(lookup(uri,'--field','/runs/0/exactMatch').toString().trim(),'false');
  assert.throws(()=>lookup(uri,'--field','/missing'),/Unknown receipt field/);
  const coverage=JSON.parse(lookup('bench/receipts/qasper-cross-paper-order.json','--field','/runs','--key-counts'));
  assert.equal(coverage.rows,4);
  assert.deepEqual(coverage.keys.answer,{present:2,nulls:0});
  assert.deepEqual(coverage.keys.status,{present:4,nulls:0});
  assert.throws(()=>lookup(file,'--key-counts'),/array of objects/);
  assert.throws(()=>lookup(file,'--outline','--key-counts'),/Use benchmarks receipt/);
  assert.throws(()=>lookup(file,'--field','bad'),/JSON Pointer/);
  assert.throws(()=>lookup('package.json'),/Unknown packaged benchmark receipt/);
});

test('each published benchmark is uniquely addressable and discoverable by its title',async()=>{
  const {benchmarkSections,suggestBenchmarks}=await import('./benchmark-catalog.mjs');
  const sections=await benchmarkSections();
  const seen=new Set();
  for(const section of sections) {
    assert.ok(!seen.has(section.uri),'Duplicate benchmark URI: '+section.uri);
    seen.add(section.uri);
    const [first]=suggestBenchmarks(sections,section.title);
    assert.equal(first?.uri,section.uri,section.title);
    const linked=section.text.matchAll(/\]\((sidekick:\/\/benchmarks\/receipts\/[\w.-]+\.json)\)/g);
    assert.equal(first.receiptCount,new Set(Array.from(linked,match=>match[1])).size,section.title);
    const replays=section.text.matchAll(/\]\((sidekick:\/\/benchmarks\/replays\/[\w.-]+)\)/g);
    assert.equal(first.replayCount,new Set(Array.from(replays,match=>match[1])).size,section.title);
  }
});

test('artifact filters consider matches below the default five',async()=>{
  const {suggestBenchmarks}=await import('./benchmark-catalog.mjs');
  const sections=Array.from({length:9},(_,i)=>({
    uri:'topic-'+i,title:'Study '+i,receiptCount:i===6?1:0,replayCount:i===7?1:0,resourceBytes:20,
    bodyWords:new Set(i<8?['lookup']:[]),titleWords:new Set(i<6?['lookup']:[])
  }));
  assert.equal(suggestBenchmarks(sections,'lookup').some(row=>row.receiptCount),false);
  assert.deepEqual(suggestBenchmarks(sections,'lookup',{requireReceipts:true}).map(row=>row.uri),['topic-6']);
  assert.deepEqual(suggestBenchmarks(sections,'lookup',{requireReplays:true}).map(row=>row.uri),['topic-7']);
});

test('reference search finds every published guide title and keeps exact matches above the cutoff',async()=>{
  const {referenceSections,searchReference}=await import('./benchmark-catalog.mjs');
  const sections=await referenceSections();
  for(const entry of sections.flatMap(s=>[s,...s.subsections])) {
    assert.equal(searchReference(sections,entry.title,true)[0]?.uri,entry.uri,entry.title);
  }
  const titles=[...Array.from({length:11},(_,i)=>'Review imports '+i),'Review imports'];
  const crowded=titles.map((title,i)=>({title,uri:'section-'+i,markdown:'## '+title,subsections:[]}));
  const hits=searchReference(crowded,'  REVIEW IMPORTS  ',true);
  assert.deepEqual(hits.map(hit=>hit.title),[titles.at(-1),...titles.slice(0,9)]);
  assert.deepEqual(searchReference(crowded,'imports',true).map(hit=>hit.title),titles.slice(0,10));
});

test('every local README section link opens through the offline catalog',async()=>{
  const {readmeSectionText}=await import('./benchmark-catalog.mjs');
  const markdown=await readFile(new URL('./README.md',import.meta.url),'utf8');
  const fragments=new Set(Array.from(markdown.matchAll(/\]\(#([a-z0-9-]+)\)/g),match=>match[1]));
  assert.ok(fragments.has('testing-from-a-git-bundle'));
  for(const fragment of fragments) assert.ok(await readmeSectionText(fragment),fragment);
});

test('README onboarding and demo sections link to the resources a host can read',async()=>{
  const {readmeSectionText}=await import('./benchmark-catalog.mjs');
  const demo=await readmeSectionText('try-a-build-log-investigation');
  assert.ok(demo.includes('](sidekick://benchmarks/sources/demo%2Fasset-build.log)'));
  const savedDemo=await readmeSectionText('try-the-saved-build-log-demo');
  for(const line of [4,7,8,10]) {
    assert.ok(savedDemo.includes('[Line '+line+'](sidekick://benchmarks/sources/demo%2Fasset-build.log/line/'+line+')'));
  }
  const setup=await readmeSectionText('more-free-workers-on-this-laptop');
  assert.ok(setup.includes('](sidekick://reference/provider-research-and-integration)'));
  const index=await readmeSectionText('explore-the-repo');
  for(const file of ['SKILL.md','MODELS.md']) assert.ok(index.includes('](skill://free-sidekick/'+file+')'));
});

test('each linked README troubleshooting section resolves to the same heading in the offline manual',async()=>{
  const {manualPrefix,manualSectionText,markdownSections,readmeSectionText,topicId}=await import('./benchmark-catalog.mjs');
  const document=await readFile(new URL('./README.md',import.meta.url),'utf8');
  const ids=new Set();
  for(const section of markdownSections(document,4)) {
    for(const [,id] of section.markdown.matchAll(/\]\(docs\/MANUAL\.md#([a-z0-9-]+)\)/g)) {
      assert.ok((await readmeSectionText(topicId(section.title))).includes(']('+manualPrefix+id+')'));
      const text=await manualSectionText(id);
      assert.ok(text,id);
      assert.equal(topicId(markdownSections(text,4)[0].title),id);
      ids.add(id);
    }
  }
  assert.ok(ids.has('claude-reports-an-invalid-api-key-before-calling-a-worker'));
  const recovery=await manualSectionText('claude-reports-an-invalid-api-key-before-calling-a-worker');
  assert.ok(recovery.includes('](sidekick://benchmarks/readme/try-a-build-log-investigation)'));
  assert.match(await readmeSectionText('try-a-build-log-investigation'),/compact: false/);
  assert.equal(await manualSectionText('missing-section'),null);
});

test('benchmark topics and evidence links resolve in the MCP catalog',async t=>{
  const {benchmarkSections}=await import('./benchmark-catalog.mjs');
  const targets=new Map();
  const topics=new Map();
  for(const {uri,title,text,markdown} of await benchmarkSections()) {
    topics.set(uri,title);
    targets.set(uri,'benchmark index');
    for(const [file] of markdown.matchAll(/\bbench\/[\w.-]+\.(?:py|mjs|ps1|sql)\b/g)) {
      const replayUri='sidekick://benchmarks/replays/'+file.slice('bench/'.length);
      assert.ok(text.includes(']('+replayUri+')'),uri+' is missing the replay for '+file);
    }
    // A literal link inside a replay or an inline example is data.
    const prose=outsideCodeFences(text).replace(/(?<!`)(`+)(?!`)[^`\n]*?\1(?!`)/g,'');
    for(const [,target] of prose.matchAll(/\]\(([^)]+)\)/g)) {
      assert.doesNotMatch(target,/^(?:#|bench\/|scripts\/)/,uri+' contains an unresolved evidence link: '+target);
      if(target.startsWith('sidekick://benchmarks/')) targets.set(target,uri);
    }
  }
  for(const directory of ['skills','.agents/skills','.claude/skills']) {
    for(const guide of ['SKILL.md','REFERENCE.md']) {
      const file=directory+'/free-sidekick/'+guide;
      const markdown=await readFile(new URL(file,import.meta.url),'utf8');
      for(const [,uri] of markdown.matchAll(/\]\((sidekick:\/\/benchmarks\/topics\/[^)]+)\)/g))
        targets.set(uri,file);
    }
  }
  const server=spawn(process.execPath,[fileURLToPath(new URL('./bin/free-sidekick.mjs',import.meta.url)),'serve']);
  t.after(()=>server.kill());
  const replies=createInterface({input:server.stdout})[Symbol.asyncIterator]();
  let id=0;
  for(const [uri,source] of targets) {
    server.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method:'resources/read',params:{uri}})+'\n');
    const reply=JSON.parse((await replies.next()).value);
    assert.equal(reply.id,id);
    assert.equal(reply.result?.contents[0]?.uri,uri,source+' links to '+uri);
    if(topics.has(uri)) {
      const heading=reply.result.contents[0].text.split('\n',1)[0].trim().replace(/^#{2,4}\s+/, '');
      assert.equal(heading,topics.get(uri),uri);
      const receiptUri=uri.replace('/topics/','/topic-receipts/');
      server.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method:'resources/read',params:{uri:receiptUri}})+'\n');
      const list=JSON.parse((await replies.next()).value);
      assert.equal(list.id,id);
      const links=reply.result.contents[0].text.matchAll(/\]\((sidekick:\/\/benchmarks\/receipts\/[\w.-]+\.json)\)/g);
      const expected=[...new Set(Array.from(links,match=>match[1]))];
      assert.deepEqual(JSON.parse(list.result.contents[0].text),expected,uri);
      const replayUri=uri.replace('/topics/','/topic-replays/');
      server.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method:'resources/read',params:{uri:replayUri}})+'\n');
      const replayList=JSON.parse((await replies.next()).value);
      const replays=reply.result.contents[0].text.matchAll(/\]\((sidekick:\/\/benchmarks\/replays\/[\w.-]+)\)/g);
      assert.deepEqual(JSON.parse(replayList.result.contents[0].text),[...new Set(Array.from(replays,m=>m[1]))],uri);
    }
  }
  server.stdin.end();
});

test('capture comparison checks the exact opening user text when both streams record it',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-opening-text-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'trace.jsonl');
  const script=fileURLToPath(new URL('./scripts/Summarize-Benchmark.mjs',import.meta.url));
  const {compareCapture}=await import('./bench/compare-capture.mjs');
  async function report(messages) {
    const end={type:'result',subtype:'success',result:'{}'};
    await writeFile(file,[...messages,end].map(e=>JSON.stringify(e)).join('\n'));
    return JSON.parse(execFileSync(process.execPath,[script,file],{encoding:'utf8'}))[0];
  }
  const user=content=>({type:'user',message:{content}});
  const one=await report([user('Which job failed?')]);
  const same=await report([user([{type:'text',text:'Which job failed?'}])]);
  const changed=await report([user('Which job failed? ')]);
  const unknown=await report([{type:'assistant',message:{content:[]}},user('later')]);
  assert.equal(compareCapture([one,same]).initialUserTextMatch,true);
  assert.equal(compareCapture([one,unknown]).initialUserTextMatch,null);
  assert.throws(()=>compareCapture([one,unknown,changed]),/Initial user text differs/);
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

test('invalid retry token counts preserve valid subtotals and withhold the combined total',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-invalid-count-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'trace.jsonl');
  const script=fileURLToPath(new URL('./scripts/Summarize-Benchmark.mjs',import.meta.url));
  const {compareCapture}=await import('./bench/compare-capture.mjs');
  for(const invalid of [-1,1.5,'3',true,Number.MAX_SAFE_INTEGER+1]) {
    const receipt={delegationId:'worker',turn:1,status:'completed',attempts:[
      {inputTokens:invalid,outputTokens:2,usageComplete:true},
      {inputTokens:5,outputTokens:3,usageComplete:true}]};
    const item={id:'one',type:'mcp_tool_call',server:'free-sidekick',tool:'delegate'};
    const events=[{type:'turn.started'},{type:'item.started',item},
      {type:'item.completed',item:{...item,result:{content:[{type:'text',text:JSON.stringify(receipt)}]}}},
      {type:'turn.completed',usage:{input_tokens:20,output_tokens:2}}];
    await writeFile(file,events.map(e=>JSON.stringify(e)).join('\n'));
    const [report]=JSON.parse(execFileSync(process.execPath,[script,file],{encoding:'utf8'}));
    assert.equal(report.workerUsage.turnsWithIncompleteUsage,1);
    assert.equal(report.workerUsage.reportedInputTokens,5);
    assert.equal(report.workerUsage.reportedOutputTokens,5);
    assert.equal(compareCapture([report,report]).capture.combinedReportedTokens,null);
  }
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
  const records=[start,begin({...cmd,aggregated_output:'',status:'in_progress'}),done(cmd),done(cmd),done(mcp),end,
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
  const emptyUsage={observedTurns:0,unmatchedCalls:0,turnsWithIncompleteUsage:0,reportedInputTokens:0,reportedOutputTokens:0};
  const withWorker=arm({resultTextBytes:30,totalBytes:60,inputTokens:30,calls:[{
    ...delegated,workerReceipts:[{delegationId:'one',turn:1}]
  }]});
  const withUsage={...withWorker,workerUsage:{...emptyUsage,observedTurns:1,reportedInputTokens:10,reportedOutputTokens:5}};
  const measured=compareCapture([{...ordinary,workerUsage:emptyUsage},withUsage]);
  assert.equal(measured.baseline.combinedReportedTokens,55);
  assert.equal(measured.capture.combinedReportedTokens,50);
  assert.equal(measured.baselineMinusCapture.combinedReportedTokens,5);
  for(const patch of [{observedTurns:0},{unmatchedCalls:1},{turnsWithIncompleteUsage:1},{reportedInputTokens:null}]) {
    const broken={...withUsage,workerUsage:{...withUsage.workerUsage,...patch}};
    assert.equal(compareCapture([ordinary,broken]).capture.combinedReportedTokens,null);
  }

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

test('usage compare reports a signed worker-inclusive difference and preserves unknowns', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'minions-usage-pair-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = join(dir, 'pair.json');
  const bin = fileURLToPath(new URL('./bin/free-sidekick.mjs', import.meta.url));
  const read = () => JSON.parse(execFileSync(process.execPath, [bin,'usage','compare',file], {encoding:'utf8',stdio:['ignore','pipe','pipe']}));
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
  const withBom = '\uFEFF' + JSON.stringify([baseline,minions]);
  for (const bytes of [Buffer.from(withBom), Buffer.from(withBom,'utf16le'), Buffer.from(withBom,'utf16le').swap16()]) {
    await writeFile(file, bytes);
    assert.deepEqual(read(), pair);
  }
  assert.equal(pair.initialUserTextMatch,true);
  assert.deepEqual([pair.baseline.combinedReportedTokens,pair.minions.combinedReportedTokens,pair.baselineMinusMinionsReportedTokens],[12,16,-4]);
  assert.equal(pair.baselineMinusMinionsCacheInclusiveTokens,null);
  assert.equal(pair.baselineMinusMinionsReportedPercent,100 * -4 / 12);
  assert.equal(pair.baselineMinusMinionsCacheInclusivePercent,null);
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
  const zero = report(0,[],empty);
  Object.assign(zero.results[0],{outputTokens:0,cacheReadTokens:0,cacheCreationTokens:0});
  await writeFile(file, JSON.stringify([zero,minions]));
  const zeroPair = read();
  assert.equal(zeroPair.baselineMinusMinionsCacheInclusiveTokens,-18);
  assert.equal(zeroPair.baselineMinusMinionsReportedPercent,null);
  assert.equal(zeroPair.baselineMinusMinionsCacheInclusivePercent,null);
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
  assert.equal(read().minions.workerTokenBreakdown,null);
  minions.initialUserTextSha256='b'.repeat(64);
  await writeFile(file, JSON.stringify([baseline,minions]));
  assert.throws(read,/Initial user text differs/);
});

test('capture comparisons take the largest complete tool reply across turns', async () => {
  const {compareCapture} = await import('./bench/compare-capture.mjs');
  for (const field of ['parentToolTraffic', 'codexItemTraffic']) {
    const turn = (size, peak) => ({status:'success', [field]:{complete:true,resultTextBytes:size,maxResultTextBytes:peak}});
    const base = {results:[turn(100,60),turn(25,25)]};
    const local = {results:[turn(120,40)]};
    const empty = {results:[turn(0,0)]};
    const three = compareCapture([base,local,empty]);
    assert.deepEqual([three.ordinaryMinusLocal,three.localMinusEnabled,three.ordinaryMinusEnabled]
      .map(delta => delta.maxToolResultTextBytes), [20,40,60]);
    for (const peak of [undefined,null,-1,1.5,0,26]) {
      const result = compareCapture([{results:[turn(100,60),turn(25,peak)]},local]);
      assert.equal(result.baselineMinusCapture.maxToolResultTextBytes,null);
      assert.equal(result.baselineMinusCapture.toolResultTextBytes,5);
    }
    base.results[1][field].complete = false;
    assert.equal(compareCapture([base,local]).baseline.maxToolResultTextBytes,null);
  }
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

test('matched report excludes a transcript that joins different host results',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-matched-results-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const entry={name:'small-direct-r1',size:'small',arm:'direct',repeat:1,position:1};
  await writeFile(join(dir,'manifest.json'),JSON.stringify([entry]));
  const script=fileURLToPath(new URL('./bench/matched-direct-vs-minions.mjs',import.meta.url));
  const file=join(dir,entry.name+'.jsonl');
  const first={type:'result',subtype:'success',result:'{"cause":"auth_upstream_timeout","lines":[8]}',
    usage:{input_tokens:100,output_tokens:3,cache_creation_input_tokens:0,cache_read_input_tokens:0}};
  const run=()=>execFileSync(process.execPath,[script,'report','--out',dir],{
    encoding:'utf8',env:{...process.env,SIDEKICK_MEMORY:join(dir,'absent.ndjson')}});
  await writeFile(file,JSON.stringify(first)+'\n');
  const complete=run();
  assert.match(complete,/small · direct \| 1\/1 \| 1 \/ 1 \| 103/);
  assert.doesNotMatch(complete,/Tool-result bytes unavailable/);
  const call={type:'assistant',message:{content:[{type:'tool_use',id:'test',name:'Read',input:{}}]}};
  await writeFile(file,[call,first].map(e=>JSON.stringify(e)).join('\n'));
  const partial=run();
  assert.match(partial,/small · direct \| 1\/1 \| 1 \/ 1 \| 103/);
  assert.match(partial,/Tool-result bytes unavailable for 1 finished run\(s\) in small\/direct: call_without_result \(1\)/);
  await writeFile(file,[first,{...first,result:'ack',usage:{...first.usage,input_tokens:1}}].map(e=>JSON.stringify(e)).join('\n'));
  assert.match(run(),/small · direct \| 0\/1 \| 0 \/ 0 \| n\/a/);
});

test('matched report rejects repeated trials and transcript paths before exporting',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-repeated-trial-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const entry={name:'small-direct-r1',size:'small',arm:'direct',repeat:1};
  const script=fileURLToPath(new URL('./bench/matched-direct-vs-minions.mjs',import.meta.url));
  const receipt=join(dir,'receipt.json');
  await writeFile(receipt,'original receipt');
  for(const [other,diagnostic] of [
    [{...entry,name:'second-copy'},/Duplicate run/],
    [{...entry,name:'./small-direct-r1',arm:'explicit'},/Repeated transcript path/]
  ]){
    await writeFile(join(dir,'manifest.json'),JSON.stringify([entry,other]));
    assert.throws(()=>execFileSync(process.execPath,[script,'report','--out',dir,'--receipts',receipt],
      {encoding:'utf8',stdio:'pipe'}),error=>error.status===1 && error.stdout==='' && diagnostic.test(error.stderr));
    assert.equal(await readFile(receipt,'utf8'),'original receipt');
  }
});

test('offline receipt export preserves literal replacement patterns in the original reply',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-reply-export-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const entry={name:'small-direct-r1',size:'small',arm:'direct',repeat:1,position:1};
  await writeFile(join(dir,'manifest.json'),JSON.stringify([entry]));
  const answer=["literal $& $$ $' $` and @@RUNS@@",'{"cause":"auth_upstream_timeout","lines":[8]}'].join('\r\n');
  await writeFile(join(dir,entry.name+'.jsonl'),JSON.stringify({type:'result',subtype:'success',result:answer})+'\n');
  const script=fileURLToPath(new URL('./bench/matched-direct-vs-minions.mjs',import.meta.url));
  const receipt=join(dir,'receipt.json');
  const isolatedEnv={...process.env,SIDEKICK_MEMORY:join(dir,'absent.ndjson')};
  for(const key of Object.keys(isolatedEnv)) if(key.toUpperCase()==='PATH') delete isolatedEnv[key];
  isolatedEnv.PATH=dir;
  execFileSync(process.execPath,[script,'report','--out',dir,'--receipts',receipt],{env:isolatedEnv,stdio:'pipe'});
  const saved=JSON.parse(await readFile(receipt,'utf8'));
  assert.equal(saved.host,null);
  assert.equal(saved.runs[0].hostVersion,null);
  assert.equal(saved.runs[0].rawAnswer,answer);
  assert.equal(saved.runs[0].strict.passed,false);
  assert.equal(saved.runs[0].lenient.passed,true);
});

test('receipt host version comes from the original sessions and preserves mixed versions',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-run-version-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('./bench/matched-direct-vs-minions.mjs',import.meta.url));
  const receipt=join(dir,'receipt.json');
  const entries=['direct','explicit'].map(arm=>({name:'small-'+arm+'-r1',size:'small',arm,repeat:1}));
  await writeFile(join(dir,'manifest.json'),JSON.stringify(entries));
  async function saveRun(entry,version) {
    const events=[{type:'system',subtype:'init',claude_code_version:version},{type:'result',subtype:'success',result:'{}'}];
    await writeFile(join(dir,entry.name+'.jsonl'),events.map(e=>JSON.stringify(e)).join('\n'));
  }
  async function report() {
    execFileSync(process.execPath,[script,'report','--out',dir,'--receipts',receipt],{
      env:{...process.env,SIDEKICK_MEMORY:join(dir,'absent.ndjson')},stdio:'pipe'});
    return JSON.parse(await readFile(receipt,'utf8'));
  }
  await Promise.all(entries.map(e=>saveRun(e,'2.1.1')));
  assert.equal((await report()).host,'2.1.1');
  await saveRun(entries[1],'2.1.2');
  const mixed=await report();
  assert.equal(mixed.host,null);
  assert.deepEqual(mixed.runs.map(r=>r.hostVersion),['2.1.1','2.1.2']);
});

test('saved raw replies reproduce fenced and plain JSON grades at the late trace offset', async () => {
  const {gradeReply,strictPairOutcomes}=await import('./bench/matched-direct-vs-minions.mjs');
  const plain='{"cause":"auth_upstream_timeout","lines":[6008]}';
  const row=(arm,rawAnswer)=>({size:'late',repeat:1,arm,rawAnswer,...gradeReply(rawAnswer,'late')});
  const direct=row('direct','\u0060\u0060\u0060json\r\n'+plain+'\r\n\u0060\u0060\u0060');
  const explicit=row('explicit',plain);
  assert.equal(direct.lenient.passed,true);
  assert.equal(direct.strict.passed,false);
  const {rawAnswer,...archived}=direct;
  assert.equal(strictPairOutcomes([archived,explicit],'late','direct').counts.explicitOnly,1);
  assert.throws(()=>strictPairOutcomes([{...archived,answer:{cause:'wrong',lines:[6008]}},explicit],'late','direct'),
    /Saved lenient grade differs from decoded answer/);
  assert.equal(strictPairOutcomes([direct,explicit],'late','direct').counts.explicitOnly,1);
  assert.throws(()=>strictPairOutcomes([{...direct,rawAnswer:plain},explicit],'late','direct'),/Saved strict differs/);
});

test('paired tool-result bytes keep incomplete traffic separate from measured zero', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'minions-tool-result-bytes-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const receipt = join(dir, 'receipt.json');
  const script = fileURLToPath(new URL('./bench/matched-direct-vs-minions.mjs', import.meta.url));
  const runs = [];
  for (const [index, [baseline, delegated, complete]] of [[12, 0, true], [0, 0, true],
       [0, 4, true], [30, 1, false], [20, null, true]].entries()) {
    const shared = {size:'small', repeat:index + 1, strict:{passed:true}};
    runs.push({...shared, arm:'direct', trafficComplete:true, parentToolResultBytes:baseline},
      {...shared, arm:'explicit', trafficComplete:complete, parentToolResultBytes:delegated});
  }
  await writeFile(receipt, JSON.stringify({runs}));
  const report = JSON.parse(execFileSync(process.execPath,
    [script, 'pairs', '--receipts', receipt, '--token-deltas', '--tool-result-bytes']));
  const direct = report.comparisons.find(group => group.baseline === 'direct');
  assert.deepEqual(direct.entries.map(entry => entry.toolResultBytes),
    [{baseline:12, delegated:0}, {baseline:0, delegated:0}, {baseline:0, delegated:4}, null, null]);
  assert.deepEqual(report.baselineTotals.find(row => row.baseline === 'direct').toolResultBytes,
    {measured:3, missing:2, fewer:1, equal:1, more:1, baselineBytes:12, delegatedBytes:4});
  assert.deepEqual(report.baselineTotals.find(row => row.baseline === 'neutral').toolResultBytes,
    {measured:0, missing:0, fewer:0, equal:0, more:0, baselineBytes:null, delegatedBytes:null});
});

test('paired speed and token wins require both measures on the same repeat',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-joint-wins-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const worker={inputTokens:0,outputTokens:0,turns:0,incompleteUsageTurns:0};
  const hostTokens=total=>({input:total,cacheCreation:0,cacheRead:0,output:0,total});
  const runs=[];
  for(const [index,[time,tokens]] of [[1,1],[1,3],[3,1],[2,2],[null,1],[1,null]].entries()){
    const base={size:'small',repeat:index+1,strict:{passed:true},workerCalls:0,worker};
    runs.push({...base,arm:'direct',durationMs:2,tokens:hostTokens(2)},
              {...base,arm:'explicit',durationMs:time,tokens:hostTokens(tokens)});
  }
  const receipt=join(dir,'receipt.json');
  await writeFile(receipt,JSON.stringify({runs}));
  const script=fileURLToPath(new URL('./bench/matched-direct-vs-minions.mjs',import.meta.url));
  const table=execFileSync(process.execPath,[script,'pairs','--receipts',receipt],{encoding:'utf8'});
  const row=table.split('\n').find(line=>line.startsWith('| small | direct |'));
  assert.ok(row.endsWith('| 3/5 | 1/4 |'),row);
  assert.match(table,/^direct: complete usage unavailable$/m);
  assert.match(table,/^neutral: no qualifying pairs$/m);
  const readDeltas=(...args)=>JSON.parse(execFileSync(process.execPath,[script,'pairs','--receipts',receipt,'--token-deltas',...args]));
  runs[0].hostVersion=runs[1].hostVersion='2.1.1';
  runs[2].hostVersion='2.1.1'; runs[3].hostVersion='2.1.2';
  runs[4].hostVersion='2.1.2';
  await writeFile(receipt,JSON.stringify({host:'unrelated export label',runs:runs.toReversed()}));
  for (const bad of [['--same-host-verison'],['--verify-fixture'],['stray'],
    ['--same-host-version=false'],['--receipts',receipt],['--expected-repeats']]) {
    assert.throws(()=>readDeltas(...bad),error=>error.status===1 && error.stdout.length===0);
  }
  const elapsed=readDeltas('--elapsed-deltas').comparisons[0];
  assert.deepEqual(elapsed.entries.map(e=>e.extraElapsedMs),[-1,-1,1,0,null,-1]);
  assert.equal(elapsed.entries.at(-1).savedTokens,null);
  assert.equal(readDeltas('--elapsed-deltas','--same-host-version').comparisons[0].entries.length,1);
  const versioned=readDeltas('--same-host-version').comparisons[0];
  assert.equal(versioned.bothPassed,6);
  assert.deepEqual(versioned.entries.map(e=>e.repeat),[1]);
  assert.equal(versioned.pooled.savedTokens,1);
  const contradictory = {...runs[0],worker:{...worker,inputTokens:100}};
  await writeFile(receipt,JSON.stringify({runs:[contradictory,runs[1]]}));
  const inconsistent = readDeltas().comparisons[0];
  assert.equal(inconsistent.entries[0].savedTokens,null);
  assert.equal(inconsistent.pooled,null);
  await writeFile(receipt,JSON.stringify({runs}));
  assert.deepEqual(versioned.excludedByHostVersion.map(e=>[e.repeat,e.baselineVersion,e.delegatedVersion]),
    [[2,'2.1.1','2.1.2'],[3,'2.1.2',null],[4,null,null],[5,null,null],[6,null,null]]);
  const group=readDeltas().comparisons.find(g=>g.baseline==='direct');
  assert.equal(group.pooled,null);
  assert.deepEqual(readDeltas().baselineTotals[0],{baseline:'direct',bothPassed:6,
    explicitOnly:0,baselineOnly:0,bothFailed:0,unscored:0,included:6,
    measured:5,fewerTokens:3,equalTokens:1,moreTokens:1,pooled:null});
  assert.equal(readDeltas('--same-host-version').baselineTotals[0].included,1);
  assert.equal(readDeltas().comparisons.find(g=>g.baseline==='neutral').pooled,null);
  runs.at(-2).tokens=hostTokens(90);
  runs.at(-1).tokens=hostTokens(12);
  await writeFile(receipt,JSON.stringify({runs}));
  assert.deepEqual(readDeltas().comparisons[0].pooled,
    {baselineTokens:100,delegatedTokens:20,savedTokens:80,savedPercent:80});
  runs.at(-2).tokens=hostTokens(Number.MAX_SAFE_INTEGER);
  await writeFile(receipt,JSON.stringify({runs}));
  assert.equal(readDeltas().comparisons[0].pooled,null);
  assert.deepEqual(group.entries.map(e=>e.savedTokens),[1,-1,1,0,1,null]);
  assert.deepEqual(group.entries.map(e=>e.savedPercent),[50,-50,50,0,50,null]);
  runs[0].tokens=hostTokens(0);
  runs[1].worker={...worker,inputTokens:4,outputTokens:3,turns:1};
  runs[1].workerCalls=1;
  await writeFile(receipt,JSON.stringify({runs}));
  assert.deepEqual(readDeltas().comparisons[0].entries[0],
    {repeat:1,baselineTokens:0,delegatedTokens:8,savedTokens:-8,savedPercent:null});
  for(const corrupt of [{total:1},{...hostTokens(1),cacheRead:null},{...hostTokens(1),total:2},
    {...hostTokens(1),input:-1,output:2},{...hostTokens(1),input:0.5,output:0.5},
    {...hostTokens(Number.MAX_SAFE_INTEGER),output:1}]) {
    runs[1].tokens=corrupt;
    await writeFile(receipt,JSON.stringify({runs}));
    const entry=readDeltas().comparisons[0].entries[0];
    assert.deepEqual([entry.delegatedTokens,entry.savedTokens,entry.savedPercent],[null,null,null]);
  }
  runs[1].tokens=hostTokens(1);
  runs[1].worker.incompleteUsageTurns=1;
  await writeFile(receipt,JSON.stringify({runs}));
  assert.equal(readDeltas().comparisons[0].entries[0].savedTokens,null);
});

test('matched quality counts retain disagreements and repeats without two scores', async () => {
  const {strictPairOutcomes} = await import('./bench/matched-direct-vs-minions.mjs');
  const run = (repeat, arm, passed) => ({size:'small', repeat, arm, strict:{passed}});
  const rows = [
    run(1,'direct',true), run(1,'explicit',true),
    run(2,'direct',true), run(2,'explicit',false),
    run(3,'direct',false), run(3,'explicit',true),
    run(4,'direct',false), run(4,'explicit',false),
    run(5,'direct',true), run(6,'neutral',true),
    run(7,'direct',false), run(7,'explicit',null),
  ];
  const summary = strictPairOutcomes(rows.toReversed(), 'small', 'direct');
  assert.deepEqual(summary.pairs, [[rows[1],rows[0]]]);
  assert.deepEqual(summary.counts, {explicitOnly:1, baselineOnly:1, bothFailed:1, unscored:3});
  assert.equal(strictPairOutcomes(rows,'small','direct',9).counts.unscored,5);
  assert.equal(strictPairOutcomes(rows,'late','direct',9).counts.unscored,9);
  assert.throws(() => strictPairOutcomes(rows,'small','direct',6), /outside planned range/);
  assert.throws(() => strictPairOutcomes([...rows,rows[0]], 'small','direct'), /Duplicate run/);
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

test('release audit scores unique answers independently of missing, repeated and extra keys', async()=>{
  const {scoreReleaseAudit} = await import('./bench/score-release-audit.mjs');
  const {cases} = JSON.parse(await readFile(new URL('./bench/receipts/release-audit-claims.json', import.meta.url), 'utf8'));
  const answer = JSON.stringify(Object.fromEntries(cases.map(({id,expected})=>[id,expected])));
  assert.equal(scoreReleaseAudit(answer).fullStrictFormat,true);
  const duplicate = answer.replace('{','{"\\u0041":["unknown",1],');
  assert.equal(scoreReleaseAudit(duplicate).fullStrictFormat,false);
  assert.equal(scoreReleaseAudit(duplicate).strictCorrectPairs,cases.length-1);
  assert.equal(scoreReleaseAudit('{"A":["contradicted",1]}').correctContentPairs,1);
  const extra = answer.replace('{','{"extra":{"A":"escaped \\"A\\": inside"},');
  assert.equal(scoreReleaseAudit(extra).fullStrictFormat,false);
  assert.equal(scoreReleaseAudit(extra).strictCorrectPairs,cases.length);
});

test('Playwright report projection retains nested project evidence and flags incomplete counts',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'minions-playwright-report-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'report.json');
  const reader=fileURLToPath(new URL('./bench/read-playwright-report.mjs',import.meta.url));
  const testCase=(projectId,status,attempt)=>({projectId,status,expectedStatus:'passed',results:[{retry:0,status:attempt}]});
  const spec={id:'abc',title:'export',file:'export.spec.js',line:9,
    tests:[testCase('mobile','unexpected','failed'),testCase('desktop','expected','passed')]};
  const doc={suites:[{title:'file',suites:[{title:'group',specs:[spec]}]}],
    stats:{expected:1,unexpected:1,skipped:0,flaky:0},errors:[{message:'runner diagnostic'}]};
  await writeFile(file,JSON.stringify(doc));
  const read=()=>execFileSync(process.execPath,[reader,file],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  const projection=JSON.parse(read());
  assert.deepEqual(projection.counts,doc.stats);
  assert.equal(projection.runnerErrorCount,1);
  const inspect=index=>execFileSync(process.execPath,[reader,file,'--runner-error',index],{encoding:'utf8',stdio:'pipe'});
  assert.deepEqual(JSON.parse(inspect('0')),{index:0,message:'runner diagnostic',value:null,location:null});
  for(const index of ['1','-1','0.1','9007199254740993']) assert.throws(()=>inspect(index));
  assert.deepEqual(projection.cases,[{file:spec.file,line:9,titlePath:['file','group','export'],specId:'abc',
    projectId:'mobile',expectedStatus:'passed',outcome:'unexpected',attempts:[{retry:0,status:'failed'}]}]);
  doc.stats.expected++;
  await writeFile(file,JSON.stringify(doc));
  assert.throws(read,/Incomplete case inventory/);
});


test('paired vision checks attachment identity separately from the JSON wrapper', async () => {
  const {scoreVisionPair}=await import('./bench/vision-fixture.mjs');
  const expected={'a/figure.png':'123456','b/figure.png':'654321'};
  const json=JSON.stringify(expected);
  assert.deepEqual(scoreVisionPair(json,expected),{format:'rawJson',attributionCorrect:true,schemaCorrect:true});
  assert.deepEqual(scoreVisionPair('```json\n'+json+'\n```',expected),{format:'fencedJson',attributionCorrect:true,schemaCorrect:true});
  assert.deepEqual(scoreVisionPair('{"a/figure.png":"654321","b/figure.png":"123456"}',expected),{format:'rawJson',attributionCorrect:false,schemaCorrect:true});
  for(const text of ['Answer: '+json,'{"a/figure.png":"000000",'+json.slice(1)]) {
    assert.deepEqual(scoreVisionPair(text,expected),{format:'unscorable',attributionCorrect:null,schemaCorrect:null});
  }
  assert.deepEqual(scoreVisionPair(' \r\n'+json+'\t',expected),{format:'rawJson',attributionCorrect:true,schemaCorrect:true});
  for (const [open,close] of [['~~~json','~~~'],['````JSON','`````'],['~~~~','~~~~']]) {
    assert.deepEqual(scoreVisionPair([open,json,close].join('\r\n'),expected),
      {format:'fencedJson',attributionCorrect:true,schemaCorrect:true});
  }
  for (const [open,close] of [['~~~json','```'],['````json','```'],['~~~jsonc','~~~']]) {
    assert.equal(scoreVisionPair([open,json,close].join('\n'),expected).format,'unscorable');
  }
  for(const padding of ['\uFEFF','\u00A0','\u2028']) {
    for(const reply of [padding+json,json+padding]) {
      assert.deepEqual(scoreVisionPair(reply,expected),{format:'unscorable',attributionCorrect:null,schemaCorrect:null});
    }
  }
  for(const reply of [JSON.stringify({...expected,extra:'unused'}), '{"a/figure.png":123456,"b/figure.png":"654321"}']) {
    assert.deepEqual(scoreVisionPair(reply,expected),{format:'rawJson',attributionCorrect:true,schemaCorrect:false});
  }
  assert.deepEqual(scoreVisionPair('{"a/figure.png":1.23456e5,"b/figure.png":"654321"}',expected),
    {format:'rawJson',attributionCorrect:false,schemaCorrect:false});
  assert.deepEqual(scoreVisionPair(undefined,expected),{format:null,attributionCorrect:null,schemaCorrect:null});
});

test('bundled batch planner distinguishes exact, hourly and dynamic daily quota boundaries',()=>{
  const script=fileURLToPath(new URL('./bench/survey-provider-history.mjs',import.meta.url));
  function listing(batches,requests,tokens,provider,model) {
    const report=JSON.parse(execFileSync(process.execPath,[script,'--batch-plan',
      String(batches),String(requests),String(tokens)],{cwd:tmpdir(),encoding:'utf8'}));
    assert.equal(report.tip,'00db3fa67863529601034c5ba046e4ed4e513938');
    return report.listings.find(row=>row.provider===provider && row.model===model);
  }
  assert.deepEqual(listing(68,4,2938,'groq','openai/gpt-oss-120b').builtInDirectRouteIds,['groq']);
  const unrouted=listing(68,4,2938,'groq','openai/gpt-oss-20b');
  assert.equal(unrouted.status,'withinFourLimits');
  assert.deepEqual(unrouted.builtInDirectRouteIds,[]);
  assert.deepEqual(listing(68,4,2938,'cloudflare-workers-ai','@cf/openai/gpt-oss-120b').builtInDirectRouteIds,['cf-gptoss']);
  const groq=(n,t)=>listing(n,4,t,'groq','openai/gpt-oss-120b');
  assert.equal(groq(25,8000).status,'withinFourLimits'); // exactly 8,000 TPM and 200,000 TPD
  assert.deepEqual(groq(25,8001).exceeded,['TPM','TPD']);
  const kilo=(n,r)=>listing(n,r,2938,'kilo-code','nvidia/nemotron-3-ultra-550b-a55b:free');
  assert.equal(kilo(50,4).status,'unknown');
  assert.deepEqual(kilo(51,4).exceeded,['req/hr']);
  assert.equal(kilo(100,3).status,'unknown'); // 300 daily requests, at most 180 per hour
  const scoped=n=>listing(1,n,2938,'modelscope','Qwen/Qwen3.5-35B-A3B');
  assert.equal(scoped(500).status,'unknown');
  assert.deepEqual(scoped(501).exceeded,['RPD/model']);
  assert.deepEqual(scoped(2001).exceeded,['RPD total','RPD/model']);
});

test('quota-history audit keeps the last verified listing when a refresh fails last',async t=>{
  const home=await mkdtemp(join(tmpdir(),'minions-quota-summary-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('./bench/survey-provider-history.mjs',import.meta.url));
  const dir=join(home,'.free-sidekick','provider-sources','mnfst');
  await mkdir(dir,{recursive:true});
  const at=i=>new Date(1700000000000+i).toISOString();
  const check=(provider,model)=>JSON.parse(execFileSync(process.execPath,[script,'--check-quota-summary','mnfst',provider,model],
    {env:{...process.env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home},encoding:'utf8'}));
  const empty=check('groq','fx/listed');
  assert.equal(empty.observations,0);
  assert.equal(empty.transitionCount,0);
  assert.equal(empty.latestTransition,null);
  assert.equal(empty.latestListingCheck,null);
  for(const args of [['--check-quota-summary','mnfst','groq'],
    ['--check-quota-summary','mnfst','groq','fx/listed','--tokens']]) {
    assert.throws(()=>execFileSync(process.execPath,[script,...args],{stdio:'pipe'}),error=>
      error.status===2 && error.stdout.length===0 && error.stderr.toString().startsWith('Usage:'));
  }
  // 15 RPM, then 30 RPM twice, then a failed refresh whose stale rows must be ignored.
  for(const [i,value] of ['15 RPM','30 RPM','30 RPM','failed','failed'].entries()) {
    const failed=value==='failed';
    await writeFile(join(dir,(1700000000000+i)+'-abc'+(failed?'.failed':'')+'.json'),JSON.stringify({observedAt:at(i),
      rows:[{provider:'groq',models:i===0 || failed ? ['fx/listed','fx/returning'] : ['fx/listed'],
        modelLimits:[{model:'fx/listed',rateLimit:failed?'99 RPM':value}]}]}));
  }
  const listed=check('groq','fx/listed');
  assert.equal(listed.transitionCount,3);
  assert.deepEqual(listed.latestTransition,{status:'refresh_failed',rateLimit:null,providerRateLimit:null,
    firstObservedAt:at(3),lastObservedAt:at(4),observations:2});
  assert.deepEqual(listed.lastVerifiedTransition,{status:'listed',rateLimit:'30 RPM',providerRateLimit:null,
    firstObservedAt:at(1),lastObservedAt:at(2),observations:2});
  const absent=check('groq','fx/returning');
  assert.deepEqual(absent.lastVerifiedTransition,{status:'not_listed',rateLimit:null,providerRateLimit:null,
    firstObservedAt:at(1),lastObservedAt:at(2),observations:2});
  assert.equal(absent.listingHistory.reappearances,0);
  await writeFile(join(dir,'1700000000005-abc.json'),JSON.stringify({observedAt:at(5),
    rows:[{provider:'groq',models:['fx/returning']}]}));
  const returned=check('groq','fx/returning');
  assert.equal(returned.latestTransition.status,'listed');
  assert.equal(returned.listingHistory.reappearances,1);
  assert.deepEqual(returned.listingHistory.latestReappearance,{lastNotListedAt:at(2),
    nextListedAt:at(5),interveningUnverifiedObservations:2});
  assert.equal('lastVerifiedTransition' in returned,false);
  // A provider never listed in a usable observation has no verified transition to keep.
  await rm(dir,{recursive:true});
  await mkdir(dir,{recursive:true});
  for(const i of [0,1]) await writeFile(join(dir,(1700000000000+i)+'-abc.failed.json'),JSON.stringify({observedAt:at(i),rows:[]}));
  const failedOnly=check('groq','fx/listed');
  assert.equal(failedOnly.latestTransition.status,'refresh_failed');
  assert.equal('lastVerifiedTransition' in failedOnly,false);
});

test('overnight pickup receipt preserves civil times, tied trips and source lines', async () => {
  const receipt = JSON.parse(await readFile(new URL('./bench/receipts/gtfs-overlapping-service-dates.json', import.meta.url), 'utf8'));
  const original = receipt.terminalOutput.split('\n');
  const normalized = receipt.normalizedClockTrials.terminalOutput.split('\n');
  assert.equal(normalized.length, original.length);
  const candidates = [];
  for (let i = 1; i < original.length; i++) {
    const [day, trip, route, direction, stop, clock, pickup] = original[i].split(' ');
    assert.ok(['Friday', 'Saturday'].includes(day));
    const [hour, minute] = clock.split(':').map(Number);
    const civilMinute = (day === 'Friday' ? -1440 : 0) + hour * 60 + minute;
    assert.ok(civilMinute >= 0 && civilMinute < 1440);
    const civilClock = [Math.floor(civilMinute / 60), civilMinute % 60]
      .map(n => String(n).padStart(2, '0')).join(':');
    assert.equal(normalized[i], original[i] + ' ' + civilClock);
    if (route === 'R' && direction === '0' && stop === 'P' && pickup === '0')
      candidates.push({trip, minute: civilMinute, line: i + 1});
  }
  const lookups = [[12, true], [12, false], [16, false]];
  const expected = lookups.map(([cutoffMinute, inclusive]) => {
    const eligible = candidates.filter(row => inclusive ? row.minute >= cutoffMinute : row.minute > cutoffMinute);
    const minute = Math.min(...eligible.map(row => row.minute));
    const trips = eligible.filter(row => row.minute === minute).map(row => [row.trip, row.line]);
    return {cutoffMinute, inclusive, minute, trips};
  });
  assert.deepEqual(receipt.expected, expected);
  // Score the saved responses against the independently reconstructed timetable above.
  const [strictOnly, labelled] = receipt.normalizedClockTrials.runs;
  const unmatched = {coveredQueries: [], correctTimeQueries: [], completeTripSetQueries: [], correctCitationSetQueries: []};
  assert.deepEqual(receipt.scores, unmatched);
  assert.doesNotMatch(receipt.answer, /at or after|strictly after|Q[123]/i);
  assert.ok(receipt.answer.includes('**Terminal line:** 8: ' + original[7]));
  assert.deepEqual(strictOnly.scores, {...unmatched, coveredQueries: ['Q2', 'Q3']});
  assert.match(strictOnly.answer, /strictly after 00:12 and strictly after 00:16.*\*\*00:20\*\*/);
  assert.ok(strictOnly.answer.includes('Line 8: `' + normalized[7] + '`'));
  const scored = {coveredQueries: [], correctTimeQueries: [], completeTripSetQueries: [], correctCitationSetQueries: []};
  const rows = labelled.answer.split('\n').filter(line => /^Q[123]:/.test(line));
  assert.equal(rows.length, expected.length);
  for (const [i, row] of rows.entries()) {
    const match = /^Q([123]): Q\1, 00:(\d+), (\w+), (?:terminal )?(\d+)\b/.exec(row);
    assert.ok(match, row);
    const [, number, minute, trip, cited] = match;
    const id = 'Q' + number;
    assert.equal(Number(number), i + 1);
    scored.coveredQueries.push(id);
    if (Number(minute) === expected[i].minute) scored.correctTimeQueries.push(id);
    if (expected[i].trips.length === 1 && expected[i].trips[0][0] === trip)
      scored.completeTripSetQueries.push(id);
    if (expected[i].trips.length === 1 && expected[i].trips[0][1] === Number(cited))
      scored.correctCitationSetQueries.push(id);
    assert.ok(Number(cited) > normalized.length);
  }
  assert.deepEqual(labelled.scores, scored);
  for (const run of receipt.normalizedClockTrials.runs) {
    for (const excerpt of run.sourceLines) {
      assert.equal(excerpt.file, '<terminal>');
      assert.equal(excerpt.text, normalized[excerpt.line - 1]);
    }
  }
});

test('grouped depth reviews preserve decisions, citation scores and raw JSON status', async () => {
  const file = new URL('./bench/receipts/grouped-depth-cutoffs.json', import.meta.url);
  const receipt = JSON.parse(await readFile(file, 'utf8'));
  const expected = [];
  const lines = receipt.terminalOutput.split('\n');
  for (const [index, line] of lines.slice(1).entries()) {
    const [event, low, high, cutoffs] = line.split(' ');
    for (const cutoff of cutoffs.split(',').map(Number)) {
      let label = 'uncertain';
      if (low === '?' || high === '?') label = 'unknown';
      else if (cutoff <= Number(low)) label = 'always';
      else if (cutoff > Number(high)) label = 'never';
      expected.push([event, cutoff, label, 'terminal:' + (index + 2)]);
    }
  }
  assert.deepEqual(receipt.expected, expected);
  assert.equal(expected.length, 8);
  assert.equal(receipt.runs.length, 2);

  const [placeholder, escaped] = receipt.runs;
  const placeholderRows = JSON.parse(placeholder.answer);
  assert.deepEqual(placeholderRows, expected.map(([event, cutoff, label]) =>
    [event, cutoff, label, 'terminal:N']));
  assert.throws(() => JSON.parse(escaped.answer), SyntaxError);
  // Compare the saved malformed text without accepting it as a valid response.
  assert.equal(escaped.answer, JSON.stringify(expected).replaceAll('"', '\\"'));
  assert.deepEqual(receipt.runs.map(run => [run.rawJson, run.correctLabels, run.correctCitations]),
    [[true, 8, 0], [false, 8, 8]]);
});

test('benchmark overviews keep fenced headings and child links without child bodies', async () => {
  const {benchmarkOverview} = await import('./benchmark-catalog.mjs');
  const intro = ['## Parent', '', '~~~text', '#### Inside a fence', '~~~'].join('\n');
  const navigation = '\n\nSubtopics\n\n- [Child](sidekick://benchmarks/topics/parent/child)';
  assert.equal(benchmarkOverview({markdown: intro+'\n\n#### Child\n\nDetails', navigation}), intro+navigation);
  assert.equal(benchmarkOverview({markdown:'#### Child\n\nDetails', navigation:''}), '#### Child\n\nDetails');
});

test('suggestion overview counts describe the evidence links in the shorter MCP read', async () => {
  const {benchmarkSections, benchmarkOverview, linkedUris, receiptFiles, replayFiles, suggestBenchmarks} =
    await import('./benchmark-catalog.mjs');
  const sections = await benchmarkSections();
  const parent = sections.find(section => section.navigation && section.receiptCount > 0 &&
    linkedUris(benchmarkOverview(section, true), receiptFiles).length === 0);
  assert.ok(parent, 'fixture needs a parent whose receipt links occur outside its overview');
  const suggestion = suggestBenchmarks(sections, parent.title).find(row => row.uri === parent.uri);
  assert.ok(suggestion?.receiptCount > 0);
  assert.equal(suggestion.overview.receiptCount, 0);
  for (const section of sections.filter(row => row.navigation)) {
    const body = benchmarkOverview(section, true);
    assert.equal(section.overview.receiptCount, linkedUris(body, receiptFiles).length, section.uri);
    assert.equal(section.overview.replayCount, linkedUris(body, replayFiles).length, section.uri);
  }
});

test('MCP overview adds each packaged replay mentioned in the introduction once', async () => {
  const {benchmarkOverview, replayFiles} = await import('./benchmark-catalog.mjs');
  const uriFor = name => [...replayFiles].find(([, file]) => file === 'bench/'+name)[0];
  const intro = '## Parent\nRun python bench/survey-loghub-levels.py FILE twice.\nRun python bench/survey-loghub-levels.py FILE again.';
  const topic = {navigation:'\n\nSubtopics\n\n- Child', text:intro+'\n#### Child\nRun python bench/rank-hourly-alerts.py FILE.'};
  const body = benchmarkOverview(topic, true);
  assert.equal(body.split(uriFor('survey-loghub-levels.py')).length, 2);
  assert.ok(!body.includes(uriFor('rank-hourly-alerts.py')));
});

test('sensor retry receipts preserve the source evidence, corrected labels and measured usage', async () => {
  const [original, single, full] = await Promise.all(
    ['possible-limits', 'single-retry', 'full-retry'].map(async name => {
      const url = new URL('./bench/receipts/sensor-shard-' + name + '.json', import.meta.url);
      return JSON.parse(await readFile(url, 'utf8'));
    })
  );
  const source = original.terminalOutput.split('\n');
  assert.equal(full.terminalOutput, original.terminalOutput);
  assert.deepEqual(single.terminalOutput.split('\n'), [source[0], source[2], source[6], source[8]]);
  assert.equal(source[2], 'B 17 low -0.26');
  assert.equal(source[8], '17 low -0.25');

  const expected = [['A','clear'], ['B','retain'], ['C','conflict'], ['D','clear'], ['E','missing']];
  const labels = original.answer.trim().split('\n').map(line => line.trim().split(/\s+/).slice(0, 2));
  assert.deepEqual(labels[1], ['B','keep']);
  const retry = JSON.parse(single.answer);
  assert.deepEqual(retry, [expected[1]]);
  labels.splice(1, 1, ...retry);
  assert.deepEqual(labels, expected);
  assert.deepEqual(JSON.parse(full.answer), expected);

  for (const [receipt, input, output] of [[original,1002,1024], [single,801,268], [full,1004,1291]]) {
    assert.equal(receipt.attempts.length, 1);
    const [attempt] = receipt.attempts;
    assert.equal(attempt.model, 'openai/gpt-oss-120b');
    assert.equal(attempt.route, 'groq');
    assert.equal(attempt.requests, 2);
    assert.equal(attempt.usageComplete, true);
    assert.equal(attempt.inputTokens, input);
    assert.equal(attempt.outputTokens, output);
  }
});

test('rolling-window coverage receipt distinguishes live and replayed evidence',async ()=>{
  const receiptPath=fileURLToPath(new URL('./bench/receipts/rolling-window-coverage.json',import.meta.url));
  const replayPath=fileURLToPath(new URL('./bench/replay-terminal-citations.mjs',import.meta.url));
  const receipt=JSON.parse(await readFile(receiptPath,'utf8'));
  assert.equal(receipt.sourceLines,undefined);
  assert.equal(receipt.review,'incorrect');
  assert.doesNotMatch(receipt.answer,/terminal:[1-9]/i);
  const result=JSON.parse(execFileSync(process.execPath,[replayPath,'--show-origin',receiptPath],{encoding:'utf8'}));
  const expected=receipt.terminalOutput.split('\n').map((text,i)=>({
    file:'<terminal>',line:i+1,text,excerptOrigin:'replay'
  }));
  assert.equal(expected.length,5);
  assert.deepEqual(result.sourceLines,expected);
});

test('timer replay rejects incomplete attempt history and shifted host summaries before printing results', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'minions-retry-timer-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await mkdir(join(dir, 'bench'));
  await mkdir(join(dir, 'demo'));
  const script = 'bench/replay-retry-timer.mjs';
  const claude = 'retry-edit-pilot.json';
  const codex = 'codex-retry-edit-pilot.json';
  for (const file of [script, claude, codex, 'demo/retry.cjs', 'demo/units.cjs', 'package.json']) {
    await copyFile(new URL(file, import.meta.url), join(dir, file));
  }
  const replay = (...args) => execFileSync(process.execPath, [join(dir, script), ...args], {encoding: 'utf8', stdio: 'pipe'});
  const comparison = replay('--compare');
  assert.ok(comparison.includes('51137 vs 72803 recorded tokens, 29.8% fewer'));
  assert.ok(comparison.includes('131190 vs 13026 recorded tokens, 907.1% more'));
  assert.ok(comparison.includes('Codex / free vs inline: excluded because a final edit failed the fixture'));
  const clean = replay();
  assert.match(clean, /Claude Code \/ free:.*worker 2277 tokens/);
  assert.match(clean, /Codex \/ free:.*worker 20112 tokens/);

  const claudePath = join(dir, claude);
  const originalClaude = await readFile(claudePath, 'utf8');
  const runs = JSON.parse(originalClaude);
  const native = runs.find(run => run.run.includes('retry-edit-native-'));
  native.results.reverse();
  await writeFile(claudePath, JSON.stringify(runs));
  assert.equal(replay(), clean);
  await writeFile(claudePath, originalClaude);

  async function rejectMutation(file, change, diagnostic) {
    const path = join(dir, file);
    const original = await readFile(path, 'utf8');
    const runs = JSON.parse(original);
    const free = runs.find(run => run.run.includes('retry-edit-free-'));
    const receipt = free.results[0].calls.flatMap(call => call.workerReceipts ?? [])[0];
    change(free, receipt, runs);
    await writeFile(path, JSON.stringify(runs));
    assert.throws(replay, error => {
      assert.equal(error.status, 1);
      assert.equal(error.stdout, '');
      assert.match(error.stderr, diagnostic);
      return true;
    });
    await writeFile(path, original);
  }

  await rejectMutation(claude, (run, receipt, runs) => {
    const native = runs.find(item => item.run.includes('retry-edit-native-'));
    native.results[1].calls = native.results[0].calls;
  }, /Expected one orchestrator result for Claude Code \/ native/);
  await rejectMutation(claude, (run, receipt, runs) => {
    runs.splice(runs.findIndex(item => item.run.includes('retry-edit-native-')), 1);
  }, /Missing timer arm for Claude Code: native/);
  await rejectMutation(codex, (run, receipt, runs) => {
    runs.push(run);
  }, /Unexpected or repeated arm for Codex: free/);
  await rejectMutation(codex, run => {
    run.results.push(run.results[0]);
  }, /Unexpected result count for Codex \/ free/);
  await rejectMutation(claude, run => {
    run.workerUsage.reportedInputTokens++;
    run.workerUsage.reportedOutputTokens--;
  }, /Worker input total differs for Claude Code \/ free/);
  await rejectMutation(codex, (run, receipt) => {
    const removed = receipt.attempts.shift();
    assert.equal(removed.inputTokens + removed.outputTokens, 0);
    receipt.attemptCount = receipt.attempts.length;
  }, /Recorded attempt counts differ for Codex \/ free/);
  await rejectMutation(codex, (run, receipt) => {
    receipt.attempts.at(-1).model = 'different-model';
  }, /Final attempt differs from the serving route for Codex \/ free/);
});

test('quota corpus checker preserves message boundaries and rejects incomplete UTF-8', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quota-corpus-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const script = fileURLToPath(new URL('./demo/check-quota.mjs', import.meta.url));
  const corpus = join(dir, 'messages.txt');
  const candidate = join(dir, 'candidate.cjs');
  await writeFile(candidate, "exports.fitsMessage = (text, limit) => Buffer.byteLength(text) <= limit");
  const check = (...args) => execFileSync(process.execPath,
    [script, ...args, '--lines', corpus, '--limit', '1'], {encoding: 'utf8', stdio: 'pipe'});

  await writeFile(corpus, '\uFEFF\r\n\nx\ry');
  assert.equal(check(candidate).trimEnd(), '4/4 corpus lines passed at 1 bytes');
  assert.throws(() => check(), error => error.status === 1
    && error.stdout.trimEnd() === '3/4 corpus lines passed at 1 bytes'
    && error.stderr.includes('Line 1 has 3 UTF-8 bytes'));

  await writeFile(corpus, Buffer.from([0x78, 0x0a, 0xf0, 0x9f]));
  assert.throws(() => check(candidate), error => error.status !== 0 && error.stdout === ''
    && /utf-?8|encoded data/i.test(error.stderr));
});

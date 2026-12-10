import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,mkdir,rm,access} from 'node:fs/promises';
import {statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

function outsideCodeFences(markdown) {
  let fence='';
  return markdown.split(/\r?\n/).filter(line=>{
    const marker=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if(fence) {
      if(marker && marker[1][0]===fence[0] && marker[1].length>=fence.length && !marker[2].trim()) fence='';
      return false;
    }
    if(marker && (marker[1][0]==='~' || !marker[2].includes('`'))) {
      fence=marker[1];
      return false;
    }
    return true;
  }).join('\n');
}

test('release link checks ignore examples inside matching Markdown fences',()=>{
  const prose=['[sample](demo/asset-build.log)','[guide](docs/MANUAL.md)'];
  for(const marker of ['~~~','````','  ~~~~']) {
    const markdown=[prose[0],marker+'text','<img src="example.png">','```','[example](missing.md)',
      marker.trim()+' ',prose[1]].join('\r\n');
    assert.equal(outsideCodeFences(markdown),prose.join('\n'));
  }
});

test('README demo citations quote the lines saved by the worker',async ()=>{
  const read=relative=>readFile(new URL(relative,import.meta.url),'utf8');
  const [readme,log,receipt]=await Promise.all([
    read('./README.md'),read('./demo/asset-build.log'),read('./bench/receipts/bundled-demo-stdio.json')
  ]);
  const lines=log.split(/\r?\n/);
  const trial=JSON.parse(receipt).runs.find(run=>run.status==='completed');
  const expected=trial.sourceLines.map(row=>row.line).sort((a,b)=>a-b);
  const cited=[];
  const link=/\[Line (\d+)\]\(demo\/asset-build\.log#L(\d+)\)\s*·\s*`([^`\n]+)`/g;
  for(const [,label,target,quote] of outsideCodeFences(readme).matchAll(link)) {
    assert.equal(label,target,'Displayed line number differs from its link target');
    const line=Number(target);
    const saved=trial.sourceLines.find(row=>row.line===line && row.file==='<terminal>');
    assert.ok(saved,`README cites line ${line} outside the saved worker evidence`);
    assert.equal(lines[line-1],saved.text,`Saved quote differs at line ${line}`);
    assert.equal(quote,saved.text.replace(/^\d{2}:\d{2}:\d{2} /,''),`README quote differs at line ${line}`);
    cited.push(line);
  }
  assert.deepEqual(cited.sort((a,b)=>a-b),expected,'README demo must link each saved evidence line once');
});

test('a fresh install of the tarball can start MCP and open the README references',async t=>{
  const root=fileURLToPath(new URL('.',import.meta.url));
  const nodeDir=path.dirname(process.execPath);
  let npmCli=process.env.npm_execpath;
  let npmCommand=process.execPath;
  if(npmCli && !statSync(npmCli,{throwIfNoEntry:false})?.isFile())
    throw Error('Cannot locate npm CLI. Run npm run test:package to use the npm installation on PATH.');
  if(!npmCli && process.platform==='win32') {
    const dirs=[nodeDir,...(process.env.PATH ?? '').split(path.delimiter)];
    for(const entry of dirs) {
      const dir=entry.replace(/^"(.*)"$/,'$1');
      if(!path.isAbsolute(dir)) continue;
      const cli=path.join(dir,'node_modules','npm','bin','npm-cli.js');
      const node=path.join(dir,'node.exe');
      if(statSync(cli,{throwIfNoEntry:false})?.isFile() && statSync(node,{throwIfNoEntry:false})?.isFile()) {
        npmCli=cli;
        npmCommand=node;
        break;
      }
    }
    if(!npmCli) throw Error('Cannot locate npm CLI. Run npm run test:package to use the npm installation on PATH.');
  } else if(!npmCli) {
    const bundled=path.resolve(nodeDir,'../lib/node_modules/npm/bin/npm-cli.js');
    if(statSync(bundled,{throwIfNoEntry:false})?.isFile()) npmCli=bundled;
    else npmCommand='npm';
  }
  const npmArgs=npmCli ? [npmCli] : [];
  const dir=await mkdtemp(path.join(tmpdir(),'minions packed [café]-'));
  const npm=(args,cwd)=>execFileSync(npmCommand,[...npmArgs,...args],{cwd,encoding:'utf8',timeout:90000});
  try {
    const [packed]=JSON.parse(npm(['pack','--json','--ignore-scripts','--pack-destination',dir],root));
    // A directory or glob in the manifest can silently include checkout-local files.
    const sourceManifest=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
    const duplicates=sourceManifest.files.filter((file,index,files)=>files.indexOf(file)!==index);
    assert.deepEqual(duplicates,[],'Duplicate release paths in package.json files');
    const expectedFiles=new Set(['package.json',...sourceManifest.files]);
    assert.deepEqual(packed.files.map(entry=>entry.path).sort(),[...expectedFiles].sort(),
      'The tarball must contain exactly the individually named release files');
    await writeFile(path.join(dir,'package.json'),JSON.stringify({private:true,scripts:{probe:'free-sidekick serve'}}));
    npm(['install','--offline','--ignore-scripts','--no-audit','--no-fund','--prefix',dir,path.join(dir,packed.filename)],dir);
    const installed=path.join(dir,'node_modules','free-sidekick');
    const crlfShebang = Buffer.from('#!/usr/bin/env node\r\n');
    const lfShebang = Buffer.from('#!/usr/bin/env node\n');
    for (const file of sourceManifest.files) {
      let expected = await readFile(path.join(root, file));
      let actual = await readFile(path.join(installed, file));
      // npm can convert the launcher's CRLF shebang to LF when installing its bin.
      if (file === 'bin/free-sidekick.mjs' && expected.subarray(0, crlfShebang.length).equals(crlfShebang)
          && actual.subarray(0, lfShebang.length).equals(lfShebang)) {
        expected = expected.subarray(crlfShebang.length);
        actual = actual.subarray(lfShebang.length);
      }
      assert.ok(actual.equals(expected), `Installed release file differs: ${file}`);
    }
    const runDiscoveryReplay=base=>JSON.parse(execFileSync(process.execPath,
      [path.join(base,'bench','survey-topic-discovery.mjs'),'--replays'],{cwd:dir,encoding:'utf8',timeout:60000}));
    const packagedDiscovery=runDiscoveryReplay(installed);
    assert.ok(packagedDiscovery.counts.titlesWithReplay>0);
    assert.deepEqual(packagedDiscovery,runDiscoveryReplay(root),
      'The installed replay should see the same catalog and packaged script links as the checkout');
    const manifest=JSON.parse(await readFile(path.join(installed,'package.json'),'utf8'));
    const plugin=JSON.parse(await readFile(path.join(installed,'.claude-plugin','plugin.json'),'utf8'));
    assert.equal(plugin.version,manifest.version);
    for(const doc of ['README.md','BENCHMARK.md','docs/MANUAL.md','skills/free-sidekick/SKILL.md','skills/free-sidekick/REFERENCE.md']) {
      const location=path.join(installed,doc);
      const contents=await readFile(location,'utf8');
      const prose=outsideCodeFences(contents);
      for(const [,src] of prose.matchAll(/<img\b[^>]*?\bsrc=["']([^"']+)["']/gi)) {
        if (!/^\w+:/.test(src)) await access(path.resolve(path.dirname(location),src));
      }
      for(const [,link] of prose.matchAll(/\]\(([^)]+)\)/g)) {
        const target=link.split('#')[0];
        if(target && !/^\w+:/.test(target)) await access(path.resolve(path.dirname(location),target));
      }
      for(const [,script] of contents.matchAll(/\b(?:node|python3?) ((?:bench|scripts)\/[\w./-]+\.(?:mjs|py))\b/g)) {
        await access(path.join(installed,script));
      }
    }
    const keyed=JSON.parse(await readFile(path.join(installed,'bench/receipts/linguist-keyed-review.json'),'utf8'));
    const specFile=path.join(dir,'batch-spec.json'), replyFile=path.join(dir,'worker-reply.txt');
    await writeFile(specFile,JSON.stringify(keyed.spec));
    await writeFile(replyFile,keyed.answer);
    const scored=execFileSync(process.execPath,[path.join(installed,'bench/request-trace-score.mjs')],{
      cwd:dir,encoding:'utf8',input:JSON.stringify({cause:'auth_upstream_timeout',lines:[8]})
    });
    assert.equal(JSON.parse(scored).passed,true);
    const matchedArgs=['--receipts',path.join(installed,'bench/receipts/matched-direct-vs-minions-2026-11-29.json'),
      '--verify-fixtures','--expected-repeats','6'];
    for (const flags of [[],['--json']]) {
      const actual=execFileSync(process.execPath,[path.join(installed,'bin/free-sidekick.mjs'),'demo','--matched-logs',...flags],{cwd:dir});
      const expected=execFileSync(process.execPath,[path.join(installed,'bench/matched-direct-vs-minions.mjs'),'pairs',
        ...matchedArgs,...(flags.length?['--token-deltas']:[])],{cwd:dir});
      assert.deepEqual(actual,expected);
    }
    const retryReplay=execFileSync(process.execPath,[path.join(installed,'bench/replay-batch-retry.mjs')],{
      cwd:dir,encoding:'utf8',timeout:30000
    });
    assert.match(retryReplay,/full invalid JSON/);
    assert.match(retryReplay,/partial 24 correct/);
    const env={HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,XDG_CONFIG_HOME:dir,SIDEKICK_ENV_FILE:path.join(dir,'empty.env')};
    for(const name of ['PATH','SystemRoot','ComSpec','PATHEXT','TEMP','TMP','TMPDIR']) if(process.env[name]) env[name]=process.env[name];
    const cli=path.join(installed,'bin','free-sidekick.mjs');
    assert.equal(execFileSync(process.execPath,[cli,'--version'],{env,cwd:dir,encoding:'utf8'}).trimEnd(),manifest.version);
    // Exercise the account helper and probe child from the installed package in a credential-free profile.
    const isolated={...env,PATH:path.dirname(process.execPath),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0'};
    const status=spawnSync(process.execPath,[cli,'account','status','openrouter'],{env:isolated,cwd:dir,encoding:'utf8'});
    assert.equal(status.status,1);
    assert.deepEqual(JSON.parse(status.stdout),{provider:'openrouter',state:'key_missing'});
    const offline=path.join(dir,'offline.mjs');
    await writeFile(offline,"globalThis.fetch=async()=>{throw Error('offline fixture')};\n");
    isolated.NODE_OPTIONS='--import='+pathToFileURL(offline).href;
    const demoOutput=execFileSync(process.execPath,[cli,'demo'],{env:isolated,cwd:dir,encoding:'utf8'}).replaceAll('\r\n','\n');
    const demoReceipt=JSON.parse(await readFile(path.join(installed,'bench/receipts/bundled-demo-stdio.json'),'utf8'));
    const demoTrial=demoReceipt.runs.find(run=>run.status==='completed');
    const demoLogLines=(await readFile(path.join(installed,'demo/asset-build.log'),'utf8')).split(/\r?\n/);
    const demoJson=JSON.parse(execFileSync(process.execPath,[cli,'demo','--json'],{env:isolated,cwd:dir,encoding:'utf8'}));
    assert.deepEqual(demoJson,{replay:true,receiptFile:'bench/receipts/bundled-demo-stdio.json',
      served:demoTrial.served,recordedAttempts:demoTrial.attempts,answer:demoTrial.answer,
      sourceLines:[4,7,8,10].map(line=>({file:'<terminal>',line,text:demoLogLines[line-1]}))});
    const pilot=JSON.parse(execFileSync(process.execPath,[cli,'demo','--build-log-pilot','--json'],
      {env:isolated,cwd:dir,encoding:'utf8'}));
    const pilotReceipt=JSON.parse(await readFile(path.join(installed,'build-log-pilot.json'),'utf8'));
    assert.equal(pilot.replay,true);
    assert.equal(pilot.billingMeasured,false);
    assert.deepEqual(pilot.evidence,[8,7,10].map(line=>({line,text:demoLogLines[line-1]})));
    for(const arm of ['native','free']) {
      const result=pilot.arms.find(row=>row.arm===arm);
      assert.equal(result.answer,pilotReceipt.arms[arm].answer);
      assert.equal(result.durationMs,pilotReceipt.arms[arm].durationMs);
    }
    const pilotPath=path.join(installed,'build-log-pilot.json');
    const savedPilot=await readFile(pilotPath);
    try {
      const mutations = [
        receipt => { receipt.arms.free.workerAttempts = []; },
        receipt => { receipt.arms.free.workerAttempts.splice(1, 1); },
        receipt => { receipt.arms.free.hostInputTokens = 0; },
        receipt => { receipt.arms.free.workerAttempts[0].usageComplete = false; }
      ];
      for (const mutate of mutations) {
        const altered = structuredClone(pilotReceipt);
        mutate(altered);
        await writeFile(pilotPath, JSON.stringify(altered));
        for (const flags of [[], ['--json']]) {
          const rejected = spawnSync(process.execPath, [cli, 'demo', '--build-log-pilot', ...flags],
            {env: isolated, cwd: dir, encoding: 'utf8'});
          assert.equal(rejected.status, 1);
          assert.equal(rejected.stdout, '');
          assert.match(rejected.stderr, /bundled build-log pilot receipt differs from the pinned comparison/);
        }
      }
    } finally {
      await writeFile(pilotPath,savedPilot);
    }
    const pilotLogPath=path.join(installed,'demo/asset-build.log');
    const originalLog=await readFile(pilotLogPath);
    assert.equal(pilot.replayFixtureSha256,createHash('sha256').update(originalLog).digest('hex'));
    try {
      await writeFile(pilotLogPath,Buffer.concat([originalLog,Buffer.from('extra fixture line\n')]));
      for(const flags of [[],['--json']]) {
        const changed=spawnSync(process.execPath,[cli,'demo','--build-log-pilot',...flags],
          {env:isolated,cwd:dir,encoding:'utf8'});
        assert.equal(changed.status,1);
        assert.equal(changed.stdout,'');
        assert.match(changed.stderr,/bundled build log differs from the pinned replay fixture/);
      }
    } finally {
      await writeFile(pilotLogPath,originalLog);
    }
    const receiptName='worker receipt.json';
    const researchReceipt='bench/receipts/qasper-two-datasets.json';
    const researchTrial=JSON.parse(await readFile(path.join(installed,researchReceipt),'utf8'));
    const research=JSON.parse(execFileSync(process.execPath,[cli,'demo','--research','--json'],
      {env:isolated,cwd:dir,encoding:'utf8'}));
    assert.equal(research.replay,true);
    assert.equal(research.receiptFile,researchReceipt);
    assert.deepEqual(research.rows,researchTrial.rows);
    assert.deepEqual(research.separate.runs,researchTrial.separate.runs);
    assert.equal(research.together.answer,researchTrial.answer);
    assert.deepEqual(research.workerTokens,{together:965,separate:1459,separateMinusTogether:494});
    assert.equal(research.hostUsageMeasured,false);
    const researchText=execFileSync(process.execPath,[cli,'demo','--research'],{env:isolated,cwd:dir,encoding:'utf8'});
    for(const row of researchTrial.rows) assert.ok(researchText.includes(row.passageId));
    assert.ok(researchText.includes(researchTrial.answer));
    assert.ok(researchText.includes('1603.03876/S8P1 | grouped present | separate absent'));
    assert.deepEqual(research.passageIdChecks.map(row=>[row.passageId,row.inGroupedAnswer,row.inSeparateAnswer]),[
      ['2004.02363/S2P2',true,true], ['1603.03876/S8P1',true,false]
    ]);
    const savedResearchPath=path.join(installed,researchReceipt);
    const savedResearchBytes=await readFile(savedResearchPath);
    try {
      for (const [extra, wording] of [[494, 'the same number of'], [496, '2 more']]) {
        const altered = structuredClone(researchTrial);
        altered.usage[0].inputTokens += extra;
        await writeFile(savedResearchPath, JSON.stringify(altered));
        const args = [cli, 'demo', '--research'];
        const options = {env: isolated, cwd: dir, encoding: 'utf8'};
        assert.ok(execFileSync(process.execPath, args, options).includes(`Grouping used ${wording} worker tokens`));
        const report = JSON.parse(execFileSync(process.execPath, [...args, '--json'], options));
        assert.equal(report.workerTokens.separateMinusTogether, 494 - extra);
      }
      for(const [damage,reason] of [
        [t=>{ delete t.usage[0].outputTokens; }, /Incomplete or invalid grouped research usage/],
        [t=>{ t.separate.runs[0].usage.usageComplete=false; }, /Incomplete or invalid separate research usage/],
        [t=>{ t.rows[0].inputLine+=' '; }, /Grouped research passages differ/],
        [t=>{ t.rows[0].passageId=t.rows[1].passageId; }, /Research passage ID differs from the verified input/],
        [t=>{ t.separate.runs.reverse(); t.separate.runs[0].inputSha256=t.separate.runs[1].inputSha256; }, /Separate research passage differs/],
        [t=>{ t.separate.runs.pop(); }, /Separate research runs are missing/],
        [t=>{ t.separate.runs[1]=t.separate.runs[0]; }, /Separate research passage differs/]
      ]) {
        const altered=structuredClone(researchTrial);
        damage(altered);
        await writeFile(savedResearchPath,JSON.stringify(altered));
        const rejected=spawnSync(process.execPath,[cli,'demo','--research','--json'],{env:isolated,cwd:dir,encoding:'utf8'});
        assert.equal(rejected.status,1);
        assert.equal(rejected.stdout,'');
        assert.match(rejected.stderr,reason);
      }
    } finally {
      await writeFile(savedResearchPath,savedResearchBytes);
    }
    const demoReceiptPath=path.join(dir,receiptName);
    const verifyDemo=()=>spawnSync(process.execPath,[cli,'demo','--verify',receiptName],
      {env:isolated,cwd:dir,encoding:'utf8'});
    await writeFile(demoReceiptPath,JSON.stringify(demoJson));
    const offlineReplay=verifyDemo();
    assert.equal(offlineReplay.status,1);
    assert.equal(offlineReplay.stdout,'');
    assert.match(offlineReplay.stderr,/offline demo replay.*connected project chat.*compact: false/);
    await writeFile(demoReceiptPath,JSON.stringify(demoTrial));
    const verified=verifyDemo();
    assert.equal(verified.status,0,verified.stderr);
    assert.match(verified.stdout,/Verified quotes for demo lines 4, 7, 8 and 10/);
    const alteredTrial=structuredClone(demoTrial);
    const alteredLine=alteredTrial.sourceLines.find(row=>row.line===7);
    alteredLine.text+=' (altered)';
    await writeFile(demoReceiptPath,JSON.stringify(alteredTrial));
    const rejectedQuote=verifyDemo();
    assert.equal(rejectedQuote.status,1);
    assert.equal(rejectedQuote.stdout,'');
    assert.match(rejectedQuote.stderr,/Quoted text differs from demo log line 7/);
    const savedFindings=JSON.parse(demoTrial.answer);
    const findingLines=demoOutput.split(/\r?\n/).filter(line=>/^(Failed stage|Missing input|Skipped stage|Cache retry): /.test(line));
    assert.deepEqual(findingLines, [
      ['Failed stage',savedFindings.failedStage], ['Missing input',savedFindings.missingInputPath],
      ['Skipped stage',savedFindings.skippedDownstreamStage], ['Cache retry',savedFindings.cacheRetryOutcome]
    ].map(([label,finding])=>`${label}: ${finding.value} (${finding.citation})`));
    assert.ok(demoOutput.includes(`saved answer from ${demoTrial.served.provider} (model ${demoTrial.served.model})`));
    for (const a of demoTrial.attempts) {
      assert.ok(demoOutput.includes(`Recorded worker usage (${a.route}): requests ${a.requests}, input tokens ${a.inputTokens}, output tokens ${a.outputTokens}`));
    }
    assert.deepEqual(demoOutput.split('Cited build-log lines\n')[1]?.trimEnd().split('\n'),
      [4,7,8,10].map(line=>`${line}: ${demoLogLines[line-1]}`));
    const doctor=execFileSync(process.execPath,[cli,'doctor','--workspace',dir],{env:isolated,cwd:dir,encoding:'utf8',timeout:20000});
    assert.match(doctor,/node node_modules\/free-sidekick\/bin\/free-sidekick\.mjs keys set groq/);
    assert.doesNotMatch(doctor,/Run the provider setup commands below from this directory/i);
    const packageDoctor=execFileSync(process.execPath,[cli,'doctor','--workspace',dir],
      {env:isolated,cwd:path.dirname(path.dirname(cli)),encoding:'utf8',timeout:20000});
    assert.match(packageDoctor,/Run the provider setup commands below from this directory/);
    assert.match(packageDoctor,/node bin\/free-sidekick\.mjs keys set groq/);
    assert.doesNotMatch(packageDoctor,/from the Minions checkout root/i);
    const nestedProjectDir=path.join(dir,'source files','feature');
    await mkdir(nestedProjectDir,{recursive:true});
    const nestedDoctor=execFileSync(process.execPath,[cli,'doctor','--workspace',dir],
      {env:isolated,cwd:nestedProjectDir,encoding:'utf8',timeout:20000});
    const launcher=nestedDoctor.match(/node (\S+) keys set groq/)?.[1];
    assert.equal(launcher,'../../node_modules/free-sidekick/bin/free-sidekick.mjs');
    assert.equal(execFileSync(process.execPath,[launcher,'--version'],{env:isolated,cwd:nestedProjectDir,encoding:'utf8'}).trim(),manifest.version);
    const sibling=await mkdtemp(path.join(tmpdir(),'minions sibling-'));
    t.after(()=>rm(sibling,{recursive:true,force:true}));
    const siblingDoctor=execFileSync(process.execPath,[cli,'doctor','--workspace',dir],
      {env:isolated,cwd:sibling,encoding:'utf8',timeout:20000});
    const siblingScript='../'+path.basename(dir)+'/node_modules/free-sidekick/bin/free-sidekick.mjs';
    const siblingCommand="node '"+siblingScript+"'";
    assert.ok(siblingDoctor.includes(siblingCommand+' keys set groq'));
    const shell=process.platform==='win32'
      ? path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe') : '/bin/sh';
    const shellArgs=process.platform==='win32' ? ['-NoProfile','-NonInteractive','-Command'] : ['-c'];
    assert.equal(execFileSync(shell,[...shellArgs,siblingCommand+' --version'],
      {env:isolated,cwd:sibling,encoding:'utf8',timeout:10000}).trim(),manifest.version);
    const coverage=JSON.parse(execFileSync(process.execPath,[cli,'providers','coverage'],{
      env:{...isolated,SIDEKICK_CLOUDFLARE_FREE_KEY:'synthetic-cf-key'},cwd:nestedProjectDir,encoding:'utf8'
    }));
    const setupFor=id=>coverage.providers.find(row=>row.provider===id).setup;
    assert.equal(setupFor('groq'),'node '+launcher+' keys set groq');
    assert.equal(setupFor('openrouter'),'node '+launcher+' keys login openrouter');
    assert.equal(setupFor('cloudflare'),'node '+launcher+' keys set-account cloudflare --account <id>');
    const firstRun=spawnSync(process.execPath,[cli,'connect','--host','codex','--workspace',dir],
      {env:isolated,cwd:nestedProjectDir,encoding:'utf8',timeout:20000});
    assert.equal(firstRun.status,1,firstRun.stderr);
    assert.match(firstRun.stderr,/No free worker is configured/);
    assert.ok(firstRun.stderr.includes('node '+launcher+' keys set groq'));
    assert.ok(firstRun.stderr.includes('node '+launcher+' providers scout --due --summary'));
    await assert.rejects(access(path.join(dir,'.codex','config.toml')),{code:'ENOENT'});
    const rejectedHome=path.join(dir,'rejected-profile');
    const rejectFetch=path.join(dir,'reject-key.mjs');
    await writeFile(rejectFetch,"globalThis.fetch=async url=>{if(String(url)!=='https://openrouter.ai/api/v1/key')process.exit(23);return new Response(null,{status:401})};");
    const rejectedEnv={...isolated,HOME:rejectedHome,USERPROFILE:rejectedHome,LOCALAPPDATA:rejectedHome,
      XDG_CONFIG_HOME:rejectedHome,NODE_OPTIONS:'--import='+pathToFileURL(rejectFetch).href};
    if(process.platform==='win32') {
      const keys=path.join(rejectedHome,'FreeSidekick','keys');
      await mkdir(keys,{recursive:true});
      const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
      execFileSync(shell,['-NoProfile','-NonInteractive','-Command',
        "ConvertTo-SecureString 'synthetic-expired' -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -NoNewline -LiteralPath $env:TEST_KEY_FILE"],
        {env:{...rejectedEnv,TEST_KEY_FILE:path.join(keys,'OpenRouter.dpapi')}});
    } else {
      const keys=path.join(rejectedHome,'free-sidekick');
      await mkdir(keys,{recursive:true});
      await writeFile(path.join(keys,'keys.json'),JSON.stringify({openrouter:'synthetic-expired'}),{mode:0o600});
    }
    const rejected=spawnSync(process.execPath,[cli,'connect','openrouter','--workspace',dir],
      {env:rejectedEnv,cwd:nestedProjectDir,encoding:'utf8',timeout:20000});
    assert.equal(rejected.status,1,rejected.stderr);
    assert.ok(rejected.stderr.includes('Renew browser authorization with node '+launcher+' keys login openrouter.'));
    assert.doesNotMatch(rejected.stdout+rejected.stderr,/synthetic-expired/);
    await assert.rejects(access(path.join(dir,'.codex','config.toml')),{code:'ENOENT'});
    const codexHome=path.join(dir,'user-codex');
    const install=(...args)=>execFileSync(process.execPath,[cli,'install',...args],
      {env:{...env,CODEX_HOME:codexHome},cwd:dir,stdio:'pipe'});
    const codexPrompt=path.join(codexHome,'prompts','sidekick-usage.md');
    install('--scope','project','--workspace',dir);
    const skillStatus=JSON.parse(execFileSync(process.execPath,[cli,'skills','status','--workspace',dir],{env,cwd:dir}));
    assert.equal(skillStatus.hosts.length,2);
    for (const host of skillStatus.hosts) {
      assert.equal(host.files.length,4);
      for (const file of host.files) assert.equal(file.status,'matches');
    }
    const midpoint=JSON.parse(await readFile(path.join(installed,'bench/receipts/linguist-midpoint-review.json'),'utf8'));
    const expected=new Map(midpoint.review.map(({id},i)=>[id,midpoint.expected[i]]));
    for (const hostDir of ['.agents','.claude']) {
      const validator=path.join(hostDir,'skills','free-sidekick','validate-batch.mjs');
      const checked = execFileSync(process.execPath, [validator, '--check-spec', specFile], {cwd: dir, env, encoding: 'utf8'});
      assert.deepEqual(JSON.parse(checked), {sourceIds: keyed.spec.ids.length, allowedLabels: new Set(keyed.spec.labels).size});
      const keyFile=path.join(dir,'expected-pairs.json');
      await writeFile(keyFile,JSON.stringify(keyed.spec.ids.map(id=>[id,expected.get(id)])));
      const score=execFileSync(process.execPath,[validator,'--score',specFile,keyFile,replyFile],{cwd:dir,env,encoding:'utf8'});
      assert.deepEqual(JSON.parse(score),{total:keyed.spec.ids.length,correct:keyed.spec.ids.length,mismatches:[]});
      const output=execFileSync(process.execPath,[validator,path.basename(specFile),path.basename(replyFile)],{
        cwd:dir,env,encoding:'utf8'
      });
      const pairs=JSON.parse(output);
      assert.deepEqual(pairs.map(([id])=>id),keyed.spec.ids);
      for (const [id,label] of pairs) assert.equal(label,expected.get(id));
      const partial = pairs.slice(2).reverse();
      partial.push([pairs[0][0], null]);
      const plan = execFileSync(process.execPath, [validator, '--strict-json', '--plan-retry', specFile, '-'], {
        cwd: dir, env, encoding: 'utf8', input: JSON.stringify(partial)
      });
      assert.deepEqual(JSON.parse(plan), {kept: pairs.slice(2), retryIds: keyed.spec.ids.slice(0, 2)});
    }
    assert.equal(await readFile(path.join(dir,'.claude','commands','sidekick-usage.md'),'utf8'),
      await readFile(path.join(installed,'commands','sidekick-usage.md'),'utf8'));
    await assert.rejects(access(codexPrompt),{code:'ENOENT'});
    install('--scope','user','--host','codex');
    assert.equal(await readFile(codexPrompt,'utf8'),await readFile(path.join(installed,'codex','prompts','sidekick-usage.md'),'utf8'));
    const usageSkill=await readFile(path.join(installed,'codex','skills','sidekick-usage','SKILL.md'),'utf8');
    for (const parent of [path.join(dir,'.agents'),codexHome])
      assert.equal(await readFile(path.join(parent,'skills','sidekick-usage','SKILL.md'),'utf8'),usageSkill);
    await writeFile(codexPrompt,'My customized dashboard prompt');
    install('--scope','user','--host','codex');
    assert.equal(await readFile(codexPrompt,'utf8'),'My customized dashboard prompt');
    const request={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}}};
    // A desktop host may lack Node on PATH even when installation ran in a configured terminal.
    const claudeRegistration=JSON.parse(await readFile(path.join(dir,'.mcp.json'),'utf8')).mcpServers['free-sidekick'];
    // A tester can build a local report from the ID returned by the installed MCP server.
    const offlineOptions={env:isolated,cwd:dir,encoding:'utf8',timeout:20000};
    const panelHistory=path.join(dir,'panel-history.ndjson');
    const since='2026-12-01T00:00:00Z';
    const workerModel='lab/log-reader';
    const review=(provider,seed,time)=>({kind:'answer_review',platform:provider,model:workerModel,taskKind:'terminal',
      verdict:'accepted',probe:{check:'unrecovered_job',fixtureSeed:String(seed)},time});
    await writeFile(panelHistory,[review('left',0,since),review('left',2,'2026-11-30T23:59:59Z'),
      review('right',0,since),review('right',2,since)].map(row=>JSON.stringify(row)).join('\n'));
    const panelOptions={...offlineOptions,env:{...isolated,SIDEKICK_MEMORY:panelHistory}};
    const panelCommands=[
      ['qualify-logs','left',workerModel,'1'],
      ['compare-logs','left',workerModel,'right',workerModel]
    ];
    const panels=panelCommands.map(args=>JSON.parse(execFileSync(process.execPath,
      [cli,'capabilities',...args,'--since',since,'--workspace',dir],panelOptions)));
    assert.equal(panels[0].status,'unresolved');
    assert.equal(panels[0].nextSeed,2);
    assert.equal(panels[1].matched,1);
    assert.deepEqual(panels[1].unmatched,{left:[],right:[2]});
    const reads=panelCommands.map((args,id)=>({jsonrpc:'2.0',id,method:'resources/read',params:{
      uri:'sidekick://session/'+args.map(encodeURIComponent).join('/')+'/since/'+encodeURIComponent(since)}}));
    const panelWire=execFileSync(claudeRegistration.command,claudeRegistration.args,{...panelOptions,
      input:reads.map(row=>JSON.stringify(row)).join('\n')+'\n'});
    const panelReplies=panelWire.trim().split('\n').map(line=>JSON.parse(line)).sort((a,b)=>a.id-b.id);
    assert.deepEqual(panelReplies.map(row=>JSON.parse(row.result.contents[0].text)),panels);
    const noRouteWire=execFileSync(claudeRegistration.command,claudeRegistration.args,{...offlineOptions,
      input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'delegate',
        arguments:{task:'Private first-run fixture',nativeFallback:false}}})+'\n'});
    const refused=JSON.parse(JSON.parse(noRouteWire).result.content[0].text);
    assert.equal(refused.reasonCode,'no_routes_configured');
    const evidence=execFileSync(process.execPath,[cli,'feedback','evidence',refused.delegationId,'--workspace',dir],offlineOptions);
    assert.deepEqual(JSON.parse(evidence).preflightFailures,[{turn:1,reason:'no_routes_configured'}]);
    assert.deepEqual(JSON.parse(evidence).attempts,[]);
    const reportPath=path.join(dir,'first-run-evidence.json');
    await writeFile(reportPath,evidence);
    const preview=execFileSync(process.execPath,[cli,'feedback','preview','--title','Setup test',
      '--summary','First delegation could not start','--evidence-file',reportPath],offlineOptions);
    assert.match(preview,/no_routes_configured/);
    assert.ok(!preview.includes(refused.delegationId));
    assert.ok(!preview.includes('Private first-run fixture'));
    const usageWorkspace=path.join(dir,'dashboard project');
    const usageMemory=path.join(usageWorkspace,'.sidekick');
    await mkdir(usageMemory,{recursive:true});
    await writeFile(path.join(usageMemory,'observations.ndjson'),JSON.stringify({
      time:new Date().toISOString(),delegationId:'dashboard-fixture',inputTokens:37,outputTokens:4,usageComplete:true
    })+'\n');
    const dashboard=execFileSync(claudeRegistration.command,[claudeRegistration.args[0],'usage','--workspace',usageWorkspace,'--json'],{
      cwd:dir,env:{...env,PATH:''},encoding:'utf8'
    });
    assert.equal(JSON.parse(dashboard).periods.all.measured.workerInputTokens,37);
    const registrations=[claudeRegistration];
    for (const config of [path.join(dir,'.codex','config.toml'),path.join(codexHome,'config.toml')]) {
      const toml=await readFile(config,'utf8');
      registrations.push({command:JSON.parse(toml.match(/^command = (.+)$/m)[1]),args:JSON.parse(toml.match(/^args = (.+)$/m)[1])});
    }
    for(const {command,args} of registrations) {
      assert.equal(command,process.execPath);
      const response=execFileSync(command,args,{cwd:dir,env:{...env,PATH:''},encoding:'utf8',
        input:JSON.stringify(request)+'\n',timeout:20000});
      assert.equal(JSON.parse(response).result.serverInfo.name,manifest.name);
    }
    const skillUri='skill://sidekick-usage/SKILL.md';
    const readSkill=execFileSync(claudeRegistration.command,claudeRegistration.args,{
      cwd:dir,env,encoding:'utf8',timeout:20000,input:JSON.stringify({jsonrpc:'2.0',id:3,
        method:'resources/read',params:{uri:skillUri}})+'\n'});
    assert.deepEqual(JSON.parse(readSkill).result?.contents,[{uri:skillUri,mimeType:'text/markdown',text:usageSkill}]);
    const readBenchmark=uri=>JSON.parse(execFileSync(claudeRegistration.command,claudeRegistration.args,{
      cwd:dir,env,encoding:'utf8',timeout:20000,
      input:JSON.stringify({jsonrpc:'2.0',id:3,method:'resources/read',params:{uri}})+'\n'
    }));
    const setupUri='sidekick://providers/setup/openrouter';
    const mcpSetup=JSON.parse(readBenchmark(setupUri).result.contents[0].text);
    const inspectReport=JSON.parse(execFileSync(process.execPath,[cli,'providers','inspect','openrouter','--offline'],
      {cwd:sibling,env:isolated,encoding:'utf8'}));
    assert.deepEqual(inspectReport.localInvocation,{command:process.execPath,args:[cli,'keys','login','openrouter']});
    assert.deepEqual(mcpSetup.localInvocation,inspectReport.localInvocation);
    const partial=JSON.parse(readBenchmark('sidekick://providers/setup/cloudflare').result.contents[0].text);
    const cliPartial=JSON.parse(execFileSync(process.execPath,[cli,'providers','setup','cloudflare'],
      {cwd:sibling,env:isolated,encoding:'utf8'}));
    assert.deepEqual(partial.partialLocalInvocations,{
      whenOnlyKeyIsMissing:{command:process.execPath,args:[cli,'keys','set','cloudflare']},
      whenOnlyAccountIdIsMissing:{command:process.execPath,args:[cli,'keys','set-account','cloudflare','--account','<id>']}
    });
    assert.deepEqual(cliPartial.partialLocalInvocations,partial.partialLocalInvocations);
    assert.equal(mcpSetup.partialLocalInvocations,undefined);
    const catalogStub=path.join(dir,'catalog-stub.mjs');
    await writeFile(catalogStub,`globalThis.fetch=async()=> {
      const id=process.env.FIXTURE_MODEL;
      if (!id) return new Response(null,{status:503});
      return Response.json({lastUpdated:'2026-11-15',providers:[{name:'Example',models:[{id,name:'Stable label'}]}]});
    };`);
    const refreshCatalog=id=>spawnSync(process.execPath,[cli,'providers','sources','refresh','--source','mnfst'],{
      cwd:dir,encoding:'utf8',timeout:20000,env:{...env,NODE_OPTIONS:'--import='+pathToFileURL(catalogStub).href,FIXTURE_MODEL:id}
    });
    const replacementReport=()=>{
      const args=[cli,'providers','leads','replacements','--source','mnfst'];
      const report=JSON.parse(execFileSync(process.execPath,args,{cwd:dir,env,encoding:'utf8',timeout:20000}));
      const response=readBenchmark('sidekick://providers/leads/mnfst/replacements');
      assert.deepEqual(JSON.parse(response.result.contents[0].text),report);
      return report;
    };
    const baselineRefresh=refreshCatalog('previous-id');
    assert.equal(baselineRefresh.status,0,baselineRefresh.stderr);
    assert.equal(replacementReport().candidates,null);
    const nextRefresh=refreshCatalog('current-id');
    assert.equal(nextRefresh.status,0,nextRefresh.stderr);
    const currentReport=replacementReport();
    assert.equal(currentReport.stale,false);
    assert.deepEqual(currentReport.candidates,[{provider:'example',name:'Stable label',removed:'previous-id',added:'current-id'}]);
    const failedRefresh=refreshCatalog('');
    assert.equal(failedRefresh.status,1);
    assert.match(failedRefresh.stderr,/503/);
    const staleReport=replacementReport();
    assert.equal(staleReport.stale,true);
    assert.deepEqual(staleReport.candidates,currentReport.candidates);
    const referenceIndex=JSON.parse(readBenchmark('sidekick://reference').result.contents[0].text);
    const reference=title=>readBenchmark(referenceIndex.find(entry=>entry.title===title).uri).result.contents[0].text;
    const findWorkflow=phrase=>JSON.parse(readBenchmark('sidekick://reference/find/'+encodeURIComponent(phrase)).result.contents[0].text);
    assert.deepEqual(findWorkflow('eQuAl measure values'),[{title:'Reviewing a data join',uri:'sidekick://reference/reviewing-a-data-join',
      resourceBytes:Buffer.byteLength(reference('Reviewing a data join'))}]);
    const coverageHits=findWorkflow('Can we combine these coverage reports?');
    assert.equal(coverageHits.length,1);
    const relatedWorkflow=query=>readBenchmark('sidekick://reference/related/'+encodeURIComponent(query));
    assert.deepEqual(JSON.parse(relatedWorkflow('digest BRANCH coverage').result.contents[0].text),coverageHits);
    assert.deepEqual(findWorkflow('digest BRANCH coverage'),[]);
    assert.equal(JSON.parse(relatedWorkflow('release artifact boundary').result.contents[0].text)[0].title,
      'Finding release boundaries in package artifacts');
    assert.deepEqual(JSON.parse(relatedWorkflow('unknown-lookup-fixture-567').result.contents[0].text),[]);
    assert.equal(relatedWorkflow('/').error.code,-32602);
    assert.deepEqual(JSON.parse(relatedWorkflow('branch/digest coverage').result.contents[0].text),coverageHits);
    assert.equal(readBenchmark('sidekick://reference/related/branch/digest').error.code,-32602);
    const coverageGuide=readBenchmark(coverageHits[0].uri).result.contents[0].text;
    assert.equal(coverageHits[0].resourceBytes,Buffer.byteLength(coverageGuide));
    const referenceCli=(...args)=>execFileSync(process.execPath,[cli,'reference',...args],{cwd:dir,env,encoding:'utf8'});
    assert.deepEqual(JSON.parse(referenceCli('search','digest','BRANCH','coverage')),coverageHits);
    assert.deepEqual(JSON.parse(referenceCli('find','Can we combine these coverage reports?')),coverageHits);
    const byteGuides=findWorkflow('--chunk-bytes');
    assert.ok(byteGuides.some(hit=>hit.title==='Splitting CSV work across assignments'));
    assert.deepEqual(JSON.parse(referenceCli('find','--','--chunk-bytes')),byteGuides);
    assert.deepEqual(JSON.parse(referenceCli('find','--','--help')),findWorkflow('--help'));
    assert.equal(referenceCli('read',coverageHits[0].uri).trimEnd(),coverageGuide.trimEnd());

    assert.match(coverageGuide,/source revision or file digest/);
    assert.ok(coverageGuide.includes('sidekick://benchmarks/topics/combining-line-coverage-from-overlapping-shards'));
    const reportGuide=reference('Checking report format compatibility');
    const reportTopic='sidekick://benchmarks/topics/identifying-bundled-dependencies-in-a-pip-wheel';
    assert.ok(reportGuide.includes(reportTopic));
    assert.ok(readBenchmark(reportTopic).result.contents[0].text.includes('--compare-reports'));
    const formatHit=findWorkflow('checker passed to the validator');
    assert.equal(formatHit.length,1);
    assert.equal(formatHit[0].title,'Diagnosing format validation differences');
    assert.ok(readBenchmark(formatHit[0].uri).result.contents[0].text.includes('checker passed to the validator'));
    assert.deepEqual(findWorkflow('unknown-lookup-fixture-567'),[]);
    assert.equal(readBenchmark('sidekick://reference/find/%ZZ').error.code,-32602);
    for(const [phrase,title,target] of [
      ['binding scope with the compiler', 'Reviewing Python identifier renames', 'reviewing-python-identifier-renames'],
      ['exact method-name and line inventories', 'Reviewing duplicate Python methods', 'can-an-earlier-same-name-method-be-removed'],
      ['enclosing guard and its binding', 'Checking Python runtime imports', 'is-a-python-import-used-only-for-type-checking']
    ]) {
      const hits=findWorkflow(phrase);
      assert.deepEqual(hits.map(hit=>hit.title),[title]);
      const passage=readBenchmark(hits[0].uri).result.contents[0].text;
      const benchmarkUri='sidekick://benchmarks/topics/'+target;
      assert.ok(passage.includes(']('+benchmarkUri+')'));
      assert.ok(readBenchmark(benchmarkUri).result.contents[0].text.includes('Python'));
    }
    const lookupGuide=reference('Auditing identifier lookup migrations');
    const lookupLinks=[...lookupGuide.matchAll(/\]\((sidekick:\/\/benchmarks\/topics\/[^)]+)\)/g)];
    assert.equal(lookupLinks.length,3);
    for (const [index,filename] of ['survey-point-rounding.py','survey-casefold.py','survey-place-name-keys.py'].entries()) {
      const text=readBenchmark(lookupLinks[index][1]).result.contents[0].text;
      const replay='sidekick://benchmarks/replays/'+filename;
      assert.ok(text.includes(']('+replay+')'),filename);
      assert.match(readBenchmark(replay).result.contents[0].text,/ne_10m_populated_places|CaseFolding-15/);
    }
    for (const [guide,topics,replay] of [
      ['Reviewing a data join',['auditing-totals-after-joining-multilingual-labels','testing-the-sql-repair-with-a-distinguishing-fixture'],'survey-label-join.py'],
      ['Reviewing ranked and paginated results',['reviewing-a-top-n-report-with-tied-values','auditing-a-ranked-api-cursor-for-missing-records','auditing-a-cursor-while-the-source-changes','checking-whether-the-largest-listed-city-is-the-flagged-capital'],'survey-population-ranks.py']
    ]) {
      const guideText=reference(guide);
      const replayUri='sidekick://benchmarks/replays/'+replay;
      for(const topic of topics) {
        const uri='sidekick://benchmarks/topics/'+topic;
        assert.ok(guideText.includes(']('+uri+')'),guide);
        assert.ok(readBenchmark(uri).result.contents[0].text.includes(']('+replayUri+')'),topic);
      }
      assert.ok(readBenchmark(replayUri).result.contents[0].text.includes('import sqlite3'),replay);
    }
    const setupTopic=referenceIndex.find(entry=>entry.uri==='sidekick://reference/connecting-a-provider');
    const setupText=reference(setupTopic.title);
    const installedSkillUris=new Set();
    for (const hostDir of ['.agents','.claude']) {
      const skillDir=path.join(dir,hostDir,'skills','free-sidekick');
      const skill=await readFile(path.join(skillDir,'SKILL.md'),'utf8');
      assert.ok(skill.includes(setupTopic.uri));
      for(const [,uri] of skill.matchAll(/`(sidekick:\/\/[^`]+)`/g)) installedSkillUris.add(uri);
      assert.ok((await readFile(path.join(skillDir,'REFERENCE.md'),'utf8')).includes('connect openrouter --workspace'));
    }
    for(const uri of installedSkillUris) {
      const response=readBenchmark(uri);
      assert.ok(response.result,uri+' '+JSON.stringify(response.error));
      const [content]=response.result.contents;
      assert.equal(content.uri,uri);
      assert.ok(content.text.trim(),uri);
      if(content.mimeType==='application/json') {
        const data=JSON.parse(content.text);
        if(Array.isArray(data)) assert.ok(data.length,uri+' returned an empty list');
      }
    }
    assert.ok(setupText.includes('connect openrouter --workspace'));
    const local=referenceIndex.find(entry=>entry.title==='Local runtimes');
    const privacy=local.subsections.find(entry=>entry.title==='Keeping a task on the laptop');
    const privacyText=readBenchmark(privacy.uri).result.contents[0].text;
    assert.ok(privacyText.includes('onlyRoute: "local"'));
    assert.ok(!privacyText.includes('Identifying a runtime'));
    assert.ok(reference(local.title).includes(privacyText));
    assert.equal(readBenchmark('sidekick://reference/inputs/keeping-a-task-on-the-laptop').error.code,-32002);
    const feedback=reference('Reporting a Minions problem');
    assert.ok(feedback.includes('### Preview, consent, submit'));
    assert.ok(!feedback.includes('For dependency license inventories'));
    assert.match(reference('Release contributor counts'),/pin the commit range and mailmap/);
    assert.equal(readBenchmark('sidekick://reference/missing').error.code,-32002);
    const runtime = JSON.parse(readBenchmark('sidekick://session/runtime').result.contents[0].text);
    assert.equal(runtime.version,manifest.version);
    assert.deepEqual(JSON.parse(execFileSync(process.execPath,[cli,'runtime'],{env:isolated,cwd:dir})),runtime);
    const shippedModules=packed.files.map(entry=>entry.path).filter(file=>file.endsWith('.mjs') && (!file.includes('/') || file.startsWith('bin/')));
    assert.ok(shippedModules.includes('bin/capture-output.mjs'));
    assert.ok(shippedModules.includes('bin/history.mjs'));
    const fingerprinted=[...shippedModules,'package.json','providers.json','routes.json'];
    assert.deepEqual(Object.keys(runtime.sha256).sort(),fingerprinted.sort());
    for (const file of fingerprinted) {
      const bytes = await readFile(path.join(installed,file));
      assert.equal(runtime.sha256[file],createHash('sha256').update(bytes).digest('hex'));
    }
    const pairs=fingerprinted.slice().sort().map(file=>[file,runtime.sha256[file]]);
    const expectedFingerprint={version:manifest.version,runtimeSha256:createHash('sha256').update(JSON.stringify(pairs)).digest('hex')};
    assert.deepEqual(JSON.parse(readBenchmark('sidekick://session/runtime/fingerprint').result.contents[0].text),expectedFingerprint);
    assert.equal(refused.servingRuntime,undefined);
    const fullWire=execFileSync(claudeRegistration.command,claudeRegistration.args,{...offlineOptions,
      input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'delegate',
        arguments:{task:'Offline runtime check',nativeFallback:false,compact:false}}})+'\n'});
    const fullReceipt=JSON.parse(JSON.parse(fullWire).result.content[0].text);
    assert.equal(fullReceipt.reasonCode,'no_routes_configured');
    assert.deepEqual(fullReceipt.servingRuntime,expectedFingerprint);
    assert.deepEqual(JSON.parse(execFileSync(process.execPath,[cli,'runtime','--fingerprint'],{env:isolated,cwd:dir})),expectedFingerprint);
    const compareHost=host=>JSON.parse(execFileSync(process.execPath,[cli,'runtime','--compare','-'],
      {env:isolated,cwd:dir,input:JSON.stringify(host)}));
    assert.equal(compareHost(runtime).match,true);
    assert.equal(compareHost(fullReceipt).match,true);
    assert.equal(compareHost({...fullReceipt,servingRuntime:{...fullReceipt.servingRuntime,version:'older'}}).match,false);
    assert.equal(compareHost(expectedFingerprint).match,true);
    const utf16=Buffer.from('\ufeff'+JSON.stringify(expectedFingerprint),'utf16le');
    const reportFile=path.join(dir,'redirected fingerprint.json');
    await writeFile(reportFile,utf16);
    assert.equal(JSON.parse(execFileSync(process.execPath,[cli,'runtime','--compare',reportFile],{env:isolated,cwd:dir})).match,true);
    assert.equal(JSON.parse(execFileSync(process.execPath,[cli,'runtime','--compare','-'],{env:isolated,cwd:dir,input:utf16.swap16()})).match,true);
    const differentFingerprint=compareHost({...expectedFingerprint,runtimeSha256:'0'.repeat(64)});
    assert.equal(differentFingerprint.match,false);
    assert.equal(differentFingerprint.checkoutRuntimeSha256,expectedFingerprint.runtimeSha256);
    assert.equal(compareHost({...expectedFingerprint,version:'older'}).match,false);
    const oldHost=structuredClone(runtime);
    delete oldHost.sha256['bin/history.mjs'];
    oldHost.sha256['old-launcher.mjs']='1'.repeat(64);
    oldHost.sha256['worker.mjs']='2'.repeat(64);
    assert.deepEqual(compareHost(oldHost),{match:false,hostVersion:manifest.version,checkoutVersion:manifest.version,
      changed:['worker.mjs'],hostOnly:['old-launcher.mjs'],checkoutOnly:['bin/history.mjs']});
    assert.equal(compareHost({...runtime,version:'older'}).match,false);
    const benchmarkMarkdown=await readFile(path.join(installed,'BENCHMARK.md'),'utf8');
    const packedPaths=new Set(packed.files.map(entry=>entry.path));
    const {receiptFiles}=await import(pathToFileURL(path.join(installed,'benchmark-catalog.mjs')).href);
    const {readJsonPointer}=await import(pathToFileURL(path.join(installed,'json-pointer.mjs')).href);
    const decoder=new TextDecoder('utf-8',{fatal:true});
    for(const file of receiptFiles.values()) {
      const bytes=await readFile(path.join(installed,file));
      assert.doesNotThrow(()=>readJsonPointer(decoder.decode(bytes),''),'Unreadable packaged receipt: '+file);
    }
    for(const [,receipt] of benchmarkMarkdown.matchAll(/\]\((bench\/receipts\/[\w.-]+\.json)\)/g)) {
      assert.ok(packedPaths.has(receipt), 'Missing linked benchmark receipt: '+receipt);
      assert.ok(manifest.files.includes(receipt), 'Missing MCP receipt registration: '+receipt);
    }
    const benchmarkIndex=JSON.parse(readBenchmark('sidekick://benchmarks').result.contents[0].text);
    assert.equal(new Set(benchmarkIndex.map(topic=>topic.uri)).size,benchmarkIndex.length);
    // A documented search can be a valid resource yet silently return an empty list after a heading edit.
    const guideResources = new Set();
    for (const filename of ['README.md', 'skills/free-sidekick/SKILL.md', 'skills/free-sidekick/REFERENCE.md']) {
      const markdown = await readFile(path.join(installed, filename), 'utf8');
      for (const match of markdown.matchAll(/sidekick:\/\/benchmarks\/(?:topics|search|find|related|find-page|related-page)\/[^\s`)>]+/g)) {
        guideResources.add(match[0]);
      }
    }
    const requests = [...guideResources].map((uri, index) => ({
      jsonrpc:'2.0', id:index + 1, method:'resources/read', params:{uri},
    }));
    assert.ok(requests.length > 0);
    const replies = execFileSync(claudeRegistration.command, claudeRegistration.args, {
      cwd:dir, env, encoding:'utf8', timeout:20000, maxBuffer:16*1024*1024, input:requests.map(request => JSON.stringify(request)).join('\n') + '\n',
    });
    const indexed = new Set(benchmarkIndex.map(topic => topic.uri));
    const pagePrefix='sidekick://benchmarks/page/';
    for(const page of [1,Math.ceil(benchmarkIndex.length/10),Math.ceil(benchmarkIndex.length/10)+1]) {
      const data=JSON.parse(readBenchmark(pagePrefix+page).result.contents[0].text);
      assert.deepEqual(data,{total:benchmarkIndex.length,items:benchmarkIndex.slice((page-1)*10,page*10),
        next:page*10<benchmarkIndex.length ? pagePrefix+(page+1) : null});
    }
    assert.equal(readBenchmark(pagePrefix+'0').error.code,-32602);
    const guideTopic=benchmarkIndex.find(topic=>topic.title==='Choosing a benchmark');
    const decisionTable=readBenchmark(guideTopic.uri).result.contents[0].text;
    const studyLinks=[...decisionTable.matchAll(/\]\((sidekick:\/\/benchmarks\/topics\/[^)]+)\)/g)];
    assert.equal(studyLinks.length,7);
    for(const [,uri] of studyLinks) {
      assert.ok(indexed.has(uri),uri);
      assert.equal(readBenchmark(uri).result.contents[0].uri,uri);
    }
    const pending = new Map(requests.map(request => [request.id, request.params.uri]));
    for (const line of replies.trim().split('\n')) {
      const reply = JSON.parse(line);
      const uri = pending.get(reply.id);
      assert.ok(uri && pending.delete(reply.id), 'unexpected or duplicate guide lookup reply');
      assert.equal(reply.result?.contents?.[0]?.uri, uri, uri);
      if (uri.startsWith('sidekick://benchmarks/topics/')) {
        assert.ok(indexed.has(uri), uri);
        assert.equal(reply.result.contents[0].mimeType, 'text/markdown', uri);
        assert.ok(reply.result.contents[0].text.trim(), uri);
        continue;
      }
      const result = JSON.parse(reply.result.contents[0].text);
      const hits = Array.isArray(result) ? result : result.items;
      assert.ok(hits?.length && hits.every(hit => indexed.has(hit.uri)), uri);
    }
    assert.equal(pending.size, 0, 'missing guide lookup replies');
    const findTopics=query=>JSON.parse(readBenchmark('sidekick://benchmarks/find/'+encodeURIComponent(query)).result.contents[0].text);
    for (const [title, filename, linkIndex = 0] of [
      ['Reviewing generated documentation changes', 'compare-npm-archive-members.py'],
      ['Checking documentation discoverability', 'survey-doc-fragment-scope.py'],
      ['Checking documentation discoverability', 'compare-npm-doc-fragments.py', 1],
      ['Reviewing HTML entity decoding', 'survey-html-entities.py'],
      ['Extracting syntax-highlighted code', 'survey-doc-example-decoding.py'],
      ['Checking platform availability', 'survey-platform-availability.py'],
      ['Reviewing repeated issues in release notes', 'survey-release-note-issues.py'],
    ]) {
      const docTopic = referenceIndex.find(entry => entry.title === 'Checking documentation claims');
      const section = docTopic.subsections.find(entry => entry.title === title);
      const guide = readBenchmark(section.uri).result.contents[0].text;
      const searchUri = [...guide.matchAll(/\]\((sidekick:\/\/benchmarks\/search\/[^)]+)\)/g)][linkIndex][1];
      const hits = JSON.parse(readBenchmark(searchUri).result.contents[0].text);
      const replay = 'sidekick://benchmarks/replays/' + filename;
      assert.ok(hits.some(hit => readBenchmark(hit.uri).result.contents[0].text.includes('](' + replay + ')')), title);
      assert.equal(readBenchmark(replay).result.contents[0].text, await readFile(path.join(installed, 'bench', filename), 'utf8'));
    }
    for(const [title,script] of [
      ['Reviewing context-manager cleanup','survey-context-cleanup.py'],
      ['Reviewing mutable-default warnings','survey-mutable-defaults.py'],
      ['Reviewing email attachments','survey-cpython-email.py']
    ]) {
      const topic=reference(title).match(/\]\((sidekick:\/\/benchmarks\/topics\/[^)]+)\)/)[1];
      const text=readBenchmark(topic).result.contents[0].text;
      assert.ok(text.includes('](sidekick://benchmarks/replays/'+script+')'),title);
    }
    const emailStudy=readBenchmark('sidekick://benchmarks/topics/email-attachment-handoff').result.contents[0].text;
    const scripts=['mime-attachment-triage.py','survey-cpython-email.py'];
    assert.deepEqual(emailStudy.trimEnd().split('\n').slice(-2),
      scripts.map(name=>'- ['+name+'](sidekick://benchmarks/replays/'+name+')'));
    for(const [title,name] of [
      ['Equal-quality comparisons by repeat','matched-direct-vs-minions-2026-11-29.json'],
      ['Five matched Claude Code pairs on migration claims','browser-migration-claims.json']
    ]) {
      const topic=benchmarkIndex.find(item=>item.title===title);
      const receipt='sidekick://benchmarks/receipts/'+name;
      assert.ok(readBenchmark(topic.uri).result.contents[0].text.includes(']('+receipt+')'),title);
      assert.equal(readBenchmark(receipt).result.contents[0].text,await readFile(path.join(installed,'bench','receipts',name),'utf8'));
    }
    for (const file of ['pilot.json','build-log-pilot.json','codex-retry-edit-pilot.json','retry-delay-pilot.json','retry-edit-pilot.json',
      'demo/asset-build.log','demo/export-tests.xml','demo/retry.cjs','demo/units.cjs']) {
      const demo=file.startsWith('demo/');
      const uri='sidekick://benchmarks/'+(demo ? 'sources/' : 'receipts/')+encodeURIComponent(file);
      const topics=findTopics(file);
      assert.ok(topics.some(topic=>readBenchmark(topic.uri).result.contents[0].text.includes(']('+uri+')')),file);
      assert.deepEqual(readBenchmark(uri).result.contents,[{uri,mimeType:demo ? 'text/plain' : 'application/json',
        text:await readFile(path.join(installed,file),'utf8')}]);
    }
    const demoLog = readBenchmark('sidekick://benchmarks/sources/demo%2Fasset-build.log').result.contents[0].text;
    const demoLines = demoLog.split(/\r\n|\r|\n/);
    for (const [line, finding] of [
      [4, 'cache restore succeeded'],
      [7, 'manifest input missing: assets/icons/pause.svg'],
      [8, 'asset-manifest failed with exit code 2'],
      [10, 'package-web skipped: prerequisite asset-manifest failed'],
    ]) assert.ok(demoLines[line - 1]?.endsWith(finding), `README demo evidence on line ${line}`);
    const schemaGuide = reference('Schema migration reviews');
    const profileLinks = [...schemaGuide.matchAll(/\]\((sidekick:\/\/benchmarks\/receipts\/schema-format-environments\.json\/value\/[^)]+)\)/g)];
    assert.equal(profileLinks.length, 2);
    const [baseFormats, durationFormats] = profileLinks.map(link =>
      JSON.parse(readBenchmark(link[1]).result.contents[0].text));
    assert.deepEqual(durationFormats.filter(name => !baseFormats.includes(name)), ['duration']);
    assert.ok(baseFormats.every(name => durationFormats.includes(name)));
    const nestedSearch = readBenchmark('sidekick://benchmarks/search/one%20local%20search%20enough%20context');
    const [nested] = JSON.parse(nestedSearch.result.contents[0].text);
    assert.equal(nested.title, 'One local search with enough context to answer');
    const childText = readBenchmark(nested.uri).result.contents[0].text;
    assert.ok(childText.includes('sidekick://benchmarks/receipts/ci-stages-targeted-host.json'));
    assert.ok(!childText.includes('#### Parent-token comparison'));
    const parentText = readBenchmark(nested.uri.slice(0, nested.uri.lastIndexOf('/'))).result.contents[0].text;
    assert.ok(parentText.includes('#### Parent-token comparison'));
    assert.ok(parentText.includes('#### One local search with enough context to answer'));
    const [flight]=JSON.parse(readBenchmark('sidekick://benchmarks/search/monthly%20targets').result.contents[0].text);
    const flightText=readBenchmark(flight.uri).result.contents[0].text;
    const flightReplay='sidekick://benchmarks/replays/survey-flight-percentiles.py';
    assert.ok(flightText.includes(']('+flightReplay+')'));
    assert.match(readBenchmark(flightReplay).result.contents[0].text,/def rank95/);
    for (const filename of [
      'survey-week-sql.sql', 'survey-doctest.py', 'mime-attachment-triage.py', 'survey-cpython-email.py',
      'compare-click-fish.py', 'compare-numpy-reshape.py', 'compare-markdown-presets.py',
      'compare-project-markdown.py', 'replay-csv-spectrum.py', 'survey-flight-delay-rates.py'
    ]) {
      const replayUri = 'sidekick://benchmarks/replays/' + filename;
      const topics = findTopics('bench/' + filename);
      assert.ok(topics.length > 0, filename);
      assert.ok(topics.some(topic => readBenchmark(topic.uri).result.contents[0].text.includes('](' + replayUri + ')')), filename);
      const source = await readFile(path.join(installed, 'bench', filename), 'utf8');
      assert.deepEqual(readBenchmark(replayUri).result.contents, [{uri:replayUri, mimeType:'text/plain', text:source}]);
    }
    const related=query=>JSON.parse(readBenchmark('sidekick://benchmarks/related/'+encodeURIComponent(query)).result.contents[0].text);
    const slashQuery=related('CI/CD coverage');
    assert.ok(slashQuery.total>0);
    assert.deepEqual(slashQuery,related('CI CD coverage'));
    assert.equal(readBenchmark('sidekick://benchmarks/related/CI/CD%20coverage').error.code,-32602);
    const upgrade=related('validator upgrade').items.find(item=>item.title==='Diagnosing a validator upgrade from a catalog diff');
    assert.ok(upgrade?.uri.includes('/checking-whether-expression-validation-catches-deprecated-ids/'));
    assert.ok(readBenchmark(upgrade.uri).result.contents[0].text.includes('](sidekick://benchmarks/replays/survey-spdx-upgrade.py)'));
    const benchmarkCli=(...args)=>execFileSync(process.execPath,[cli,'benchmarks',...args],{env:isolated,cwd:dir,encoding:'utf8'});
    for (const phrase of ['bench/survey-pip-vendoring.py','--compare-launchers','--help']) {
      const result=JSON.parse(benchmarkCli('find','--',phrase));
      const expected=findTopics(phrase);
      assert.deepEqual(result.items,expected.slice(0,10));
      assert.equal(result.total,expected.length);
      if (phrase!=='--help') assert.ok(result.total>0);
    }
    const guide='sidekick://benchmarks/topics/reviewing-recurring-jobs-at-clock-changes';
    const child=guide+'/when-annual-totals-hide-missing-and-repeated-local-slots';
    assert.ok(readBenchmark(guide).result.contents[0].text.includes(']('+child+')'));
    assert.ok(benchmarkCli('read',guide).includes(']('+child+')'));
    assert.match(readBenchmark(child).result.contents[0].text,/Africa\/Casablanca/);
    const onboardingTopic=readBenchmark('sidekick://benchmarks/topics/can-the-first-project-prompt-distinguish-a-failed-stage-from-its-cause');
    const promptUri='sidekick://benchmarks/readme/pick-a-first-task-in-your-project';
    assert.ok(onboardingTopic.result.contents[0].text.includes(']('+promptUri+')'));
    const firstTask=readBenchmark(promptUri).result.contents[0];
    assert.equal(benchmarkCli('read',promptUri),firstTask.text);
    const demoSource='sidekick://benchmarks/sources/demo%2Fasset-build.log';
    assert.equal(benchmarkCli('read',demoSource),readBenchmark(demoSource).result.contents[0].text);
    const missingInputLine=demoSource+'/line/7';
    assert.equal(benchmarkCli('read',missingInputLine),readBenchmark(missingInputLine).result.contents[0].text);
    assert.equal(benchmarkCli('read',missingInputLine),demoLog.split(/\r\n|\r|\n/)[6]);
    assert.equal(readBenchmark(demoSource+'/line/999').error.code,-32002);

    assert.match(firstTask.text,/Investigate the failed job/);
    assert.equal(firstTask.mimeType,'text/markdown');
    const workflowUri='sidekick://benchmarks/readme/choosing-a-workflow-by-task';
    assert.ok(firstTask.text.includes(']('+workflowUri+')'));
    const workflow=readBenchmark(workflowUri).result.contents[0].text;
    assert.doesNotMatch(workflow,/\]\(BENCHMARK\.md/);
    const ciStudy='sidekick://benchmarks/topics/finding-failure-evidence-in-public-ci-logs';
    assert.ok(workflow.includes(']('+ciStudy+')'));
    assert.match(readBenchmark(ciStudy).result.contents[0].text,/462/);
    assert.doesNotMatch(firstTask.text,/^## Check your Minions usage/m);
    assert.equal(readBenchmark('sidekick://benchmarks/readme/missing-section').error.code,-32002);
    const question='why did the Python wheel download grow';
    const suggestions=JSON.parse(benchmarkCli('suggest',question));
    const suggested=readBenchmark('sidekick://benchmarks/suggest/'+encodeURIComponent(question));
    assert.deepEqual(JSON.parse(suggested.result.contents[0].text),suggestions);
    assert.equal(suggestions[0].title,'Which component made a wheel download grow?');
    assert.ok(suggestions[0].matched.includes('download'));
    for (const suggestion of suggestions) {
      const body=readBenchmark(suggestion.uri).result.contents[0].text;
      assert.equal(suggestion.resourceBytes,Buffer.byteLength(body));
      const list=readBenchmark(suggestion.uri.replace('/topics/','/topic-receipts/')).result.contents[0];
      assert.equal(suggestion.receiptCount,JSON.parse(list.text).length);
    }
    const severityQuestion='Which application log severity labels does the capture hook recognize?';
    const severity=JSON.parse(benchmarkCli('suggest',severityQuestion)).find(row=>row.title===severityQuestion);
    assert.ok(severity?.overview);
    const overview=readBenchmark(severity.overview.uri).result.contents[0];
    assert.equal(overview.mimeType,'text/markdown');
    assert.equal(Buffer.byteLength(overview.text),severity.overview.resourceBytes);
    assert.ok(severity.overview.resourceBytes<severity.resourceBytes);
    assert.equal(benchmarkCli('read',severity.uri,'--overview'),overview.text);
    assert.equal(benchmarkCli('read',severity.overview.uri,'--max-bytes',String(severity.overview.resourceBytes)),overview.text);
    const directLinks=new Set([...overview.text.matchAll(/\]\((sidekick:\/\/benchmarks\/[^)]+)\)/g)].map(match=>match[1]));
    for (const [kind, count] of [['receipts',severity.overview.receiptCount],['replays',severity.overview.replayCount]]) {
      const linked=[...directLinks].filter(uri=>uri.startsWith('sidekick://benchmarks/'+kind+'/'));
      assert.ok(linked.length>0);
      assert.equal(linked.length,count);
      const artifact=readBenchmark(linked[0]).result.contents[0];
      assert.equal(artifact.uri,linked[0]);
      assert.equal(benchmarkCli('read',linked[0]),artifact.text);
      const paths=JSON.parse(benchmarkCli('read',severity.uri,'--'+kind));
      const listed=paths.find(path=>linked[0].endsWith('/'+path.split('/').pop()));
      assert.ok(listed);
      assert.equal(benchmarkCli('read',listed),artifact.text);
    }
    const severityChild=[...directLinks].find(uri=>uri.startsWith(severity.uri+'/'));
    assert.ok(severityChild);
    const severityChildText=readBenchmark(severityChild).result.contents[0].text;
    const children=JSON.parse(benchmarkCli('read',severity.uri,'--children'));
    const childPage=JSON.parse(benchmarkCli('read',severity.uri,'--children','--page','1'));
    assert.deepEqual(childPage,{total:children.length,items:children.slice(0,10),nextPage:children.length>10?2:null});
    const childPageUri=severity.uri.replace('/topics/','/topic-children/1/');
    assert.equal(readBenchmark(childPageUri).result.contents[0].text,benchmarkCli('read',severity.uri,'--children','--page','1'));
    const childBytes=Buffer.byteLength(severityChildText);
    assert.deepEqual(children.find(row=>severity.uri+'/'+row.id===severityChild),
      {id:severityChild.slice(severity.uri.length+1),resourceBytes:childBytes});
    assert.deepEqual(JSON.parse(benchmarkCli('read',severityChild,'--children')),[]);
    assert.ok(severityChildText.includes('sidekick://benchmarks/replays/'));
    assert.equal(benchmarkCli('read',severityChild,'--max-bytes',String(childBytes)),severityChildText);
    assert.throws(()=>benchmarkCli('read',severityChild,'--max-bytes',String(childBytes-1)),
      error=>error.status===1 && error.stdout==='' && error.stderr.includes(String(childBytes)));
    assert.ok(!overview.text.includes(severityChildText));
    assert.ok(benchmarkCli('read',severity.uri,'--overview').includes(']('+severityChild+')'));
    assert.deepEqual(JSON.parse(benchmarkCli('suggest','why did it')),[]);
    assert.equal(readBenchmark('sidekick://benchmarks/suggest/%ZZ').error.code,-32602);
    const literalPage=JSON.parse(benchmarkCli('find','--page','2','--','worker'));
    assert.deepEqual(literalPage.items,findTopics('worker').slice(10,20));
    assert.equal(literalPage.nextPage,3);
    const found=JSON.parse(benchmarkCli('search','format','checker','registry'));
    assert.deepEqual(found.items,related('format checker registry').items);
    assert.equal(found.nextPage,null);
    const ciCoverage=JSON.parse(benchmarkCli('search','--whole-words','CI coverage'));
    assert.ok(ciCoverage.total > 0 && ciCoverage.total < JSON.parse(benchmarkCli('search','CI coverage')).total);
    assert.deepEqual(ciCoverage,JSON.parse(benchmarkCli('search','CI coverage','--whole-words')));
    assert.match(benchmarkCli('read',found.items[0].uri),/explicitly supplying a format checker/i);
    const secondPage=JSON.parse(benchmarkCli('search','worker','--page','2'));
    const mcpPage=JSON.parse(readBenchmark('sidekick://benchmarks/related-page/2/worker').result.contents[0].text);
    assert.deepEqual(secondPage.items,mcpPage.items);
    assert.equal(secondPage.nextPage,3);
    assert.deepEqual(JSON.parse(benchmarkCli('search','unmatchedxyz123')),{total:0,items:[],nextPage:null});
    const ciTitles = JSON.parse(readBenchmark('sidekick://benchmarks/search/ci').result.contents[0].text);
    assert.ok(ciTitles.some(item => item.title.includes('citation scoring')));
    assert.match(ciTitles[0].title, /\bCI\b/i);
    assert.ok(related('ci').items.every(item => /\bCI\b/i.test(item.title)));
    const unicodeStudy='Auditing Unicode identifier collisions before a migration';
    assert.ok(related('Maße').items.some(item=>item.title===unicodeStudy));
    assert.deepEqual(related('Astropy বাংলা'),{total:0,items:[]});
    assert.deepEqual(related('বাংলা'),{total:0,items:[]});
    const composed=related('é migration');
    assert.ok(composed.items.some(item=>item.title===unicodeStudy));
    assert.deepEqual(related('e\u0301 migration'),composed);
    const citation=related('Astropy journal DOI');
    assert.ok(citation.items.some(topic=>topic.title==='Selecting a scientific software citation'));
    assert.deepEqual(related('journal Astropy DOI DOI'),citation);
    const broad=related('worker cache tokens');
    assert.ok(broad.total>10);
    assert.equal(broad.items.length,10);
    assert.deepEqual(related('zzzxxyfixture'),{total:0,items:[]});
    const allWorkers=findTopics('worker');
    const pageUri='sidekick://benchmarks/find-page/';
    const page=uri=>JSON.parse(readBenchmark(uri).result.contents[0].text);
    const relatedPage='sidekick://benchmarks/related-page/';
    const wholePage='sidekick://benchmarks/whole-words-page/';
    const ciWhole=page(wholePage+'1/CI%20coverage');
    assert.deepEqual(ciWhole,{total:ciCoverage.total,items:ciCoverage.items,
      next:ciCoverage.total>ciCoverage.items.length ? wholePage+'2/CI%20coverage' : null});
    const wholeFirst=page(wholePage+'1/worker%2Fcache');
    assert.equal(wholeFirst.next,wholePage+'2/worker%2Fcache');
    assert.deepEqual(page(wholeFirst.next).items,JSON.parse(benchmarkCli('search','worker/cache','--page','2','--whole-words')).items);
    assert.equal(readBenchmark(wholePage+'0/worker').error.code,-32602);
    const ranked=page(relatedPage+'1/worker%20cache%20tokens');
    assert.deepEqual(ranked.items,broad.items);
    const encodedPage=page(relatedPage+'1/worker%2Fcache%20tokens');
    assert.deepEqual(encodedPage.items,ranked.items);
    assert.deepEqual(page(encodedPage.next).items,page(ranked.next).items);
    const uris=new Set();
    let current=ranked;
    for (;;) {
      for(const topic of current.items) {
        assert.ok(!uris.has(topic.uri));
        uris.add(topic.uri);
      }
      if(current.next===null) break;
      current=page(current.next);
    }
    assert.equal(uris.size,broad.total);
    for(const suffix of ['0/worker','1.2/worker','1','1/%ZZ','1/foo/bar']) {
      assert.equal(readBenchmark(relatedPage+suffix).error.code,-32602);
    }
    const first=page(pageUri+'1/worker');
    assert.equal(first.total,allWorkers.length);
    assert.deepEqual(first.items,allWorkers.slice(0,10));
    assert.deepEqual(page(first.next).items,allWorkers.slice(10,20));
    const lastPage=Math.ceil(allWorkers.length/10);
    const last=page(pageUri+lastPage+'/worker');
    assert.deepEqual(last.items,allWorkers.slice((lastPage-1)*10));
    assert.equal(last.next,null);
    assert.deepEqual(page(pageUri+'1/unknown-phrase-00429'),{total:0,items:[],next:null});
    for(const suffix of ['0/worker','2.5/worker','1','1/%ZZ','1/foo/bar']) {
      assert.equal(readBenchmark(pageUri+suffix).error.code,-32602);
    }
    const paperGuide = findTopics('Qasper').find(topic => topic.title === 'Finding supporting paragraphs across a research paper');
    assert.ok(paperGuide);
    const paperGuideText = readBenchmark(paperGuide.uri).result.contents[0].text;
    const comparisons = [...paperGuideText.matchAll(/\]\((sidekick:\/\/benchmarks\/topics\/[^)]+)\)/g)];
    assert.equal(new Set(comparisons.map(match => match[1])).size, 3);
    const paperReplay = 'sidekick://benchmarks/replays/survey-qasper.py';
    for (const [, uri] of comparisons) {
      assert.ok(readBenchmark(uri).result.contents[0].text.includes('](' + paperReplay + ')'), uri);
    }
    assert.match(readBenchmark(paperReplay).result.contents[0].text, /--evidence-present/);
    const inventory=findTopics('LicenseRef-Internal').find(topic=>topic.title.includes('dependency inventory'));
    assert.ok(inventory);
    const inventoryText=readBenchmark(inventory.uri).result.contents[0].text;
    const inventoryReceipt='sidekick://benchmarks/receipts/spdx-inventory.json';
    assert.ok(inventoryText.includes(']('+inventoryReceipt+')'));
    const evidenceUri=inventory.uri.replace('/topics/','/topic-receipts/');
    const receiptList=readBenchmark(evidenceUri).result.contents[0];
    assert.equal(receiptList.mimeType,'application/json');
    assert.ok(JSON.parse(receiptList.text).includes(inventoryReceipt));
    assert.equal(readBenchmark(evidenceUri+'/missing-subsection').error.code,-32002);
    assert.ok(inventoryText.includes('](sidekick://benchmarks/replays/survey-spdx-catalogs.py)'));
    assert.equal(readBenchmark(inventoryReceipt+'/value/%2Fusage%2Frequests').result.contents[0].text,'2');
    const consumer=findTopics('P-MAP').find(topic=>topic.title==='Consumer check for a missing TypeScript declaration');
    assert.ok(consumer);
    const replayUri='sidekick://benchmarks/replays/replay-p-map-consumer.py';
    assert.ok(readBenchmark(consumer.uri).result.contents[0].text.includes(']('+replayUri+')'));
    assert.ok(findTopics(replayUri).some(topic=>topic.uri===consumer.uri));
    assert.ok(findTopics('bench/replay-p-map-consumer.py').some(topic=>topic.uri===consumer.uri));
    for(const file of ['bench/fixtures/free-llm-com.changelog.xml','bench/fixtures/request-trace.txt','bench/fixtures/padded-trace.mjs','scripts/Summarize-Benchmark.mjs']) {
      const uri='sidekick://benchmarks/sources/'+encodeURIComponent(file);
      const [topic]=findTopics(file);
      assert.ok(readBenchmark(topic.uri).result.contents[0].text.includes(']('+uri+')'),file);
      const text=await readFile(path.join(installed,file),'utf8');
      assert.deepEqual(readBenchmark(uri).result.contents,[{uri,mimeType:'text/plain',text}]);
    }
    assert.equal(readBenchmark('sidekick://benchmarks/sources/scripts%2FStart-Worker.ps1').error.code,-32002);
    const replay=await readFile(path.join(installed,'bench','replay-p-map-consumer.py'),'utf8');
    assert.deepEqual(readBenchmark(replayUri).result.contents,[{uri:replayUri,mimeType:'text/plain',text:replay}]);
    for(const name of ['../server.mjs','%2e%2e%2fserver.mjs','missing.py']) {
      assert.equal(readBenchmark('sidekick://benchmarks/replays/'+name).error.code,-32002);
    }
    assert.ok(findTopics('TS7016').some(topic=>topic.uri===consumer.uri));
    assert.ok(findTopics('p-map/-/p-map-7.0.2.tgz').some(topic=>topic.uri===consumer.uri));
    assert.deepEqual(findTopics('unmatched-benchmark-phrase-00429'),[]);
    assert.equal(readBenchmark('sidekick://benchmarks/find/%ZZ').error.code,-32602);
    const [card]=JSON.parse(readBenchmark('sidekick://benchmarks/search/card%20dataset').result.contents[0].text);
    const section=readBenchmark(card.uri).result.contents[0].text;
    const receiptUri=section.match(/\]\((sidekick:\/\/benchmarks\/receipts\/[^)]+)\)/)[1];
    assert.equal(JSON.parse(readBenchmark(receiptUri).result.contents[0].text).expected.B[0],'unknown');
    const outline=JSON.parse(readBenchmark(receiptUri+'/outline').result.contents[0].text);
    assert.ok(outline.keys.includes('expected'));
    assert.equal(outline.bytes,Buffer.byteLength(readBenchmark(receiptUri).result.contents[0].text));
    assert.equal(readBenchmark(receiptUri+'/value/%2Fexpected%2FB%2F0').result.contents[0].text,JSON.stringify('unknown'));
    assert.equal(readBenchmark(receiptUri+'/value/%2Fexpected%2FB%2Flength').error.code,-32002);
    assert.equal(readBenchmark(receiptUri+'/value/%ZZ').error.code,-32602);
    assert.equal(readBenchmark('sidekick://benchmarks/receipts/../../package.json').error.code,-32002);
    const countsUri='sidekick://benchmarks/receipts/qasper-cross-paper-order.json/key-counts/%2Fruns';
    const counts=JSON.parse(readBenchmark(countsUri).result.contents[0].text);
    assert.equal(counts.rows,4);
    assert.deepEqual(counts.keys.answer,{present:2,nulls:0});
    assert.equal(readBenchmark(receiptUri+'/key-counts').error.code,-32602);
    const numericReceipt='{"rows":[9007199254740993,-0,1e400,1.234567890123456789],"rawJSON":7}';
    await writeFile(path.join(installed,'bench','receipts','dataset-card-review.json'),numericReceipt);
    const fieldOutline=pointer=>JSON.parse(readBenchmark(receiptUri+'/outline/'+encodeURIComponent(pointer)).result.contents[0].text);
    assert.deepEqual(fieldOutline('/rows'),{type:'array',length:4});
    assert.deepEqual(fieldOutline('/rows/2'),{type:'number'});
    assert.equal(readBenchmark(receiptUri+'/outline/%ZZ').error.code,-32602);
    assert.equal(readBenchmark(receiptUri+'/outline/%2Fmissing').error.code,-32002);
    assert.equal(readBenchmark(receiptUri+'/value/%2Frows').result.contents[0].text,
      '[9007199254740993,-0,1e400,1.234567890123456789]');
    assert.equal(readBenchmark(receiptUri+'/value/%2Frows%2F0%2FrawJSON').error.code,-32002);
    assert.equal(readBenchmark(receiptUri+'/value/%2FrawJSON').result.contents[0].text,'7');
    await writeFile(path.join(installed,'bench','receipts','dataset-card-review.json'),
      String.raw`{"run":{"status":"failed","st\u0061tus":"passed"},"retry":{"status":"queued"},"container":{"detail":{"id":1,"id":2}}}`);
    assert.equal(readBenchmark(receiptUri+'/value/%2Frun%2Fstatus').error.code,-32002);
    assert.deepEqual(fieldOutline('/container'),{type:'object',keys:['detail']});
    assert.match(readBenchmark(receiptUri+'/value/%2Fcontainer').error.message,/duplicate member/);
    assert.deepEqual(fieldOutline('/retry'),{type:'object',keys:['status']});
    assert.deepEqual(fieldOutline('/retry/status'),{type:'string'});
    assert.match(readBenchmark(receiptUri+'/outline/%2Frun').error.message,/duplicate member/);
    assert.match(readBenchmark(receiptUri+'/value/%2Frun').error.message,/duplicate member/);
    assert.equal(readBenchmark(receiptUri+'/value/%2Fretry%2Fstatus').result.contents[0].text,'"queued"');
    const receiptPath=path.join(installed,'bench','receipts','dataset-card-review.json');
    const searchRows=(pointer,field,literal,start='0')=>readBenchmark(receiptUri+'/records/'+start+'/'+
      [pointer,field,literal].map(encodeURIComponent).join('/'));
    const results=(...args)=>JSON.parse(searchRows(...args).result.contents[0].text);
    await writeFile(receiptPath,JSON.stringify({'r/s':Array.from({length:22},()=>({'a/b':'x+y'}))}));
    assert.deepEqual(results('/r~1s','a/b','"x+y"'),{indices:Array.from({length:20},(_,i)=>i),nextStart:20});
    assert.deepEqual(results('/r~1s','a/b','"x+y"','20'),{indices:[20,21],nextStart:null});
    assert.equal(searchRows('/r~1s','a/b','"x+y"','01').error.code,-32602);
    await writeFile(receiptPath,'[{"id":9007199254740993,"other":0,"other":1},{"id":9007199254740992}]');
    assert.deepEqual(results('','id','9007199254740993'),{indices:[0],nextStart:null});
    assert.equal(searchRows('','id','{}').error.code,-32602);
    await writeFile(receiptPath,'[{"id":0,"id":1}]');
    assert.equal(searchRows('','id','1').error.code,-32002);
    const rootShape=()=>JSON.parse(readBenchmark(receiptUri+'/outline').result.contents[0].text);
    await writeFile(receiptPath,String.raw`{"id":1,"i\u0064":2}`);
    assert.match(readBenchmark(receiptUri+'/outline').error.message,/duplicate member/);
    for(const [source,shape] of [
      ['{"detail":{"id":1,"id":2}}',{keys:['detail']}],
      ['[{"id":1,"id":2}]',{length:1}],
      ['null',{type:'null'}], ['true',{type:'boolean'}],
      ['"é"',{type:'string'}], ['1e400',{type:'number'}],
    ]) {
      await writeFile(receiptPath,source);
      assert.deepEqual(rootShape(),{bytes:Buffer.byteLength(source),...shape});
    }
    await writeFile(receiptPath,Buffer.from([0x5b,0x22,0xff,0x22,0x5d]));
    for(const suffix of ['', '/outline', '/value/%2F0']) {
      assert.match(readBenchmark(receiptUri+suffix).error.message,/invalid UTF-8/);
    }
    await writeFile(receiptPath,JSON.stringify(['\uFFFD']));
    assert.equal(readBenchmark(receiptUri+'/value/%2F0').result.contents[0].text,JSON.stringify('\uFFFD'));
    const fixtureDoc=path.join(installed,'BENCHMARK.md');
    const fixtureMarkdown=['## Fence boundary fixture','~~~~markdown','### Example inside fence','~~~',
      '## Short fence is still open','~~~~','```text','### Example inside backticks','```','### Next real topic'].join('\n');
    await writeFile(fixtureDoc,'\n'+fixtureMarkdown+'\n',{flag:'a'});
    const fixtureTopics=JSON.parse(readBenchmark('sidekick://benchmarks').result.contents[0].text).slice(benchmarkIndex.length);
    assert.deepEqual(fixtureTopics.map(topic=>topic.title),['Fence boundary fixture','Next real topic']);
    assert.equal(readBenchmark(fixtureTopics[0].uri).result.contents[0].text,fixtureMarkdown.split('\n### Next real topic')[0]);
    const history=path.join(dir,'usage-fixture.ndjson');
    await writeFile(history,JSON.stringify({time:new Date().toISOString(),delegationId:'fixture',turn:1,
      platform:'opencode',model:'fixture',requests:1,inputTokens:317,outputTokens:29,usageComplete:true,openCodeReportedCost:0})+'\n');
    await writeFile(history,JSON.stringify({time:new Date().toISOString(),delegationId:'partial',turn:1,
      platform:'opencode',model:'fixture',requests:1,inputTokens:0})+'\n',{flag:'a'});
    let captureTokens=0;
    for (const [price,createCapture] of [['',false],['2.50',false],['2.50',true],['',false]]) {
      if (createCapture) {
        const stdout='build output\n'.repeat(2000);
        const hook=execFileSync(process.execPath,[path.join(installed,'bin','capture-output.mjs')],{
          cwd:dir,env:{...env,MINIONS_CAPTURE_ROOT:dir},encoding:'utf8',
          input:JSON.stringify({hook_event_name:'PostToolUse',tool_name:'Bash',cwd:dir,tool_response:{stdout,stderr:''}})
        });
        const replacement=JSON.parse(hook).hookSpecificOutput.updatedToolOutput;
        captureTokens=Math.round((Buffer.byteLength(stdout)-Buffer.byteLength(replacement.stdout)-Buffer.byteLength(replacement.stderr))/4);
        assert.ok(captureTokens>0);
      }
      const panelEnv={...env,SIDEKICK_MEMORY:history,MINIONS_PARENT_INPUT_USD_PER_MILLION:price};
      const options={cwd:dir,env:panelEnv,encoding:'utf8',timeout:20000};
      const cliPanel=execFileSync(process.execPath,[cli,'usage','--since','all'],options).trimEnd();
      const uri='sidekick://usage/panel/all';
      const wire=execFileSync(claudeRegistration.command,claudeRegistration.args,{...options,
        input:JSON.stringify({jsonrpc:'2.0',id:2,method:'resources/read',params:{uri}})+'\n'});
      assert.deepEqual(JSON.parse(wire).result.contents,[{uri,mimeType:'text/plain',text:cliPanel}]);
      assert.match(cliPanel,/317 input \/ 29 output/);
      assert.ok(cliPanel.includes('input on 2/2 attempts, output on 1/2 attempts'));
      assert.ok(cliPanel.indexOf('opencode/fixture') < cliPanel.indexOf('Estimated parent input equivalent'));
      if (captureTokens) assert.ok(cliPanel.includes('Estimated parent input equivalent: '+captureTokens+' tokens'));
      else assert.match(cliPanel,/no measured captures in this workspace/);
      if (price && captureTokens)
        assert.ok(cliPanel.includes('Estimated input cost equivalent: USD '+captureTokens*Number(price)/1e6+' ('));
      else assert.doesNotMatch(cliPanel,/Estimated input cost equivalent/);
    }
    const reply=JSON.parse(execFileSync(npmCommand,[...npmArgs,'--silent','run','probe'],
      {env,cwd:dir,input:JSON.stringify(request)+'\n',encoding:'utf8',timeout:20000}));
    assert.deepEqual(reply.result.serverInfo,{name:manifest.name,version:manifest.version});
  } finally {await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
});

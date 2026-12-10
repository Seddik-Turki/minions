import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {statSync} from 'node:fs';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

test('a fresh install of the tarball can start MCP and open the README references',async()=>{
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
  const dir=await mkdtemp(path.join(tmpdir(),'minions-packed-'));
  const npm=(args,cwd,options={})=>execFileSync(npmCommand,[...npmArgs,...args],
    {cwd,encoding:'utf8',timeout:90000,...options});
  try {
    const [packed]=JSON.parse(npm(['pack','--json','--ignore-scripts','--pack-destination',dir],root));
    await writeFile(path.join(dir,'package.json'),JSON.stringify({private:true,scripts:{probe:'free-sidekick serve'}}));
    npm(['install','--offline','--ignore-scripts','--no-audit','--no-fund','--prefix',dir,path.join(dir,packed.filename)],dir);
    const installed=path.join(dir,'node_modules','free-sidekick');
    const manifest=JSON.parse(await readFile(path.join(installed,'package.json'),'utf8'));
    const plugin=JSON.parse(await readFile(path.join(installed,'.claude-plugin','plugin.json'),'utf8'));
    assert.equal(plugin.version,manifest.version);
    assert.equal(manifest.license,'MIT');
    assert.deepEqual(await readFile(path.join(installed,'LICENSE')),await readFile(path.join(root,'LICENSE')));
    const benchmark = await readFile(path.join(installed,'BENCHMARK.md'),'utf8');
    const targets=new Set();
    for (const [,target] of benchmark.matchAll(/\]\(([^\s)#:\/][^\s)#:]*\.(?:json|log|cjs|mjs|py))(?:#[^)]*)?\)/g)) targets.add(target);
    for (const [,script] of benchmark.matchAll(/`python (bench\/[\w.-]+\.py)\b/g)) targets.add(script);
    for (const target of targets) {
      const contents = await readFile(path.join(installed,target));
      assert.deepEqual(contents, await readFile(path.join(root,target)), target);
      if (target.endsWith('.json')) JSON.parse(contents.toString('utf8'));
    }
    const readme=await readFile(path.join(installed,'README.md'),'utf8');
    for(const [,markdown,image] of readme.matchAll(/\]\(([^)]+)\)|<img\b[^>]*?\bsrc="([^"]+)"/gi)) {
      const target=(markdown ?? image).split('#')[0];
      if(target && !/^\w+:/.test(target)) await access(path.join(installed,target));
    }
    const env={HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,XDG_CONFIG_HOME:dir,SIDEKICK_ENV_FILE:path.join(dir,'empty.env')};
    for(const name of ['PATH','SystemRoot','ComSpec','PATHEXT','TEMP','TMP','TMPDIR']) if(process.env[name]) env[name]=process.env[name];
    const cli=path.join(installed,'bin','free-sidekick.mjs');
    // Exercise the account helper and probe child from the installed package in a credential-free profile.
    const isolated={...env,PATH:path.dirname(process.execPath),SIDEKICK_OPENCODE_CLI:'0',SIDEKICK_OVH_ANONYMOUS:'0'};
    const status=spawnSync(process.execPath,[cli,'account','status','openrouter'],{env:isolated,cwd:dir,encoding:'utf8'});
    assert.equal(status.status,1);
    assert.deepEqual(JSON.parse(status.stdout),{provider:'openrouter',state:'key_missing'});
    const offline=path.join(dir,'offline.mjs');
    await writeFile(offline,"globalThis.fetch=async()=>{throw Error('offline fixture')};\n");
    isolated.NODE_OPTIONS='--import='+pathToFileURL(offline).href;
    const replay=JSON.parse(execFileSync(process.execPath,[cli,'demo','--build-log-pilot','--json'],
      {env:isolated,cwd:dir,encoding:'utf8'}));
    const trace=JSON.parse(execFileSync(process.execPath,[cli,'demo','--trace-study','--json'],
      {env:isolated,cwd:dir,encoding:'utf8'}));
    assert.equal(trace.sessions,54);
    assert.deepEqual(trace.comparisons.map(row=>[row.baseline,row.pairs,row.fewerTokens]),
      [['direct',16,6],['neutral',16,1]]);
    const nestedDoctor = execFileSync(process.execPath,[cli,'doctor','--workspace',dir],
      {env:isolated,cwd:installed,encoding:'utf8'});
    assert.match(nestedDoctor,/node bin\/free-sidekick\.mjs keys set groq/);
    assert.match(nestedDoctor,/node bin\/free-sidekick\.mjs keys login openrouter/);
    const originalLog=(await readFile(path.join(root,'demo','asset-build.log'),'utf8')).split(/\r\n|\r|\n/);
    assert.deepEqual(replay.evidence,[8,7,10].map(line=>({line,text:originalLog[line-1]})));
    const timerReplay=execFileSync(process.execPath,[path.join(installed,'demo','replay-retry-delay.mjs')],
      {env:isolated,cwd:dir,encoding:'utf8'});
    assert.match(timerReplay,/native: timer received 25 ms; helper returned 25 microseconds/);
    assert.match(timerReplay,/direct first substantive result: 71985 host tokens, 0 reported free-worker tokens/);
    assert.match(timerReplay,/native first substantive result: 97488 host tokens, 0 reported free-worker tokens/);
    assert.match(timerReplay,/native later results: 25428 additional host tokens/);
    assert.match(timerReplay,/free first substantive result: 48424 host tokens, 2776 reported free-worker tokens/);
    assert.match(timerReplay,/free: timer received 25 ms; helper returned 25000 microseconds/);
    const catalogPath=path.join(dir,'lead-catalog.json');
    const snapshot=path.join(dir,'baseline.json');
    const example={models:{test:{tool_call:true,cost:{input:0,output:0}}}};
    await writeFile(catalogPath,JSON.stringify({example}));
    const discover=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,'discover','leads',...args],
      {env:isolated,cwd:dir,encoding:'utf8'}));
    const firstCatalog=discover(catalogPath,'--save-catalog',snapshot);
    assert.deepEqual(firstCatalog.leads,[{catalogProviderId:'example',documentation:null,models:['test']}]);
    const sameCatalog=discover('--since-catalog',snapshot,catalogPath);
    assert.deepEqual([sameCatalog.added,sameCatalog.removed],[[],[]]);
    await writeFile(catalogPath,JSON.stringify({example:{models:{
      test:{...example.models.test,status:'deprecated'},replacement:example.models.test,
    }}}));
    const nextCatalog=discover('--exclude-deprecated','--since-catalog',snapshot,'--save-catalog',
      path.join(dir,'second.json'),catalogPath);
    assert.deepEqual(nextCatalog.added.map(lead=>lead.models),[['replacement']]);
    assert.deepEqual(nextCatalog.removed.map(lead=>lead.models),[['test']]);
    assert.equal(nextCatalog.previousSha256,firstCatalog.sha256);
    const firstRun=spawnSync(process.execPath,[cli,'connect','--host','codex','--workspace',dir],
      {env:isolated,cwd:dir,encoding:'utf8',timeout:20000});
    assert.equal(firstRun.status,1,firstRun.stderr);
    assert.match(firstRun.stderr,/No free worker is configured/);
    const groqLauncher = firstRun.stderr.match(/enter the key privately in a terminal with node ([^\r\n]+) keys set groq\./);
    assert.ok(groqLauncher, firstRun.stderr);
    assert.equal(groqLauncher[1], 'node_modules/free-sidekick/bin/free-sidekick.mjs');
    assert.match(execFileSync(process.execPath, [groqLauncher[1], 'help'],
      {cwd:dir,env:isolated,encoding:'utf8'}), /keys set/);
    await assert.rejects(access(path.join(dir,'.codex','config.toml')),{code:'ENOENT'});
    const codexHome=path.join(dir,'user-codex');
    const install=(...args)=>execFileSync(process.execPath,[cli,'install',...args],
      {env:{...env,CODEX_HOME:codexHome},cwd:dir,stdio:'pipe'});
    const codexPrompt=path.join(codexHome,'prompts','sidekick-usage.md');
    install('--scope','project','--workspace',dir);
    const referencePath=path.join('skills','free-sidekick','REFERENCE.md');
    const sourceReference=await readFile(path.join(root,referencePath));
    const audit=JSON.parse(await readFile(path.join(installed,'bench','receipts','partial-release-audit.json'),'utf8'));
    const verdicts=JSON.parse(audit.structuredRun.answer);
    const auditSpec=path.join(dir,'audit-spec.json');
    await writeFile(auditSpec,JSON.stringify({ids:verdicts.map(([id])=>id),labels:['finding','clear','pending']}));
    for (const host of ['.claude','.agents']) {
      const projectReference=await readFile(path.join(dir,host,referencePath));
      assert.deepEqual(projectReference,sourceReference,host+' project guide differs from the release source');
      const validator=path.join(dir,host,'skills','free-sidekick','validate-batch.mjs');
      const plan=JSON.parse(execFileSync(process.execPath,[validator,'--plan-jsonl-batches',auditSpec,'32'],
        {env:isolated,cwd:dir,encoding:'utf8'}));
      assert.deepEqual(plan.batches.map(batch=>batch.maxReplyBytes),[32,32,16]);
      const collected=[];
      for (const {start,endExclusive,maxReplyBytes} of plan.batches) {
        const assigned=verdicts.slice(start,endExclusive);
        const batchSpec=path.join(dir,'batch-spec.json');
        await writeFile(batchSpec,JSON.stringify({ids:assigned.map(([id])=>id),labels:['finding','clear','pending']}));
        const reply=assigned.slice().reverse().map(row=>JSON.stringify(row)+'\n').join('');
        assert.ok(Buffer.byteLength(reply)<=maxReplyBytes);
        const checked=execFileSync(process.execPath,[validator,'--validate-jsonl',batchSpec,'-'],
          {env:isolated,cwd:dir,input:reply,encoding:'utf8'});
        collected.push(...JSON.parse(checked));
      }
      assert.deepEqual(collected,verdicts);
      const validateAudit=mode=>JSON.parse(execFileSync(process.execPath,[validator,mode,auditSpec,'-'],
        {env:isolated,cwd:dir,input:audit.jsonLinesRun.answer,encoding:'utf8'}));
      assert.deepEqual(validateAudit('--validate-jsonl'),verdicts);
      assert.deepEqual(validateAudit('--plan-jsonl-retry'),{kept:verdicts.slice(0,4),retryIds:['e']});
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
    const history=path.join(dir,'usage-fixture.ndjson');
    await writeFile(history,JSON.stringify({time:new Date().toISOString(),delegationId:'fixture',turn:1,
      platform:'opencode',model:'fixture',requests:1,inputTokens:317,outputTokens:29,usageComplete:true,openCodeReportedCost:0})+'\n');
    for (const price of ['', '2.50']) {
      const panelEnv={...env,SIDEKICK_MEMORY:history,MINIONS_PARENT_INPUT_USD_PER_MILLION:price};
      const options={cwd:dir,env:panelEnv,encoding:'utf8',timeout:20000};
      const cliPanel=execFileSync(process.execPath,[cli,'usage','--since','all'],options).trimEnd();
      const uri='sidekick://usage/panel/all';
      const wire=execFileSync(claudeRegistration.command,claudeRegistration.args,{...options,
        input:JSON.stringify({jsonrpc:'2.0',id:2,method:'resources/read',params:{uri}})+'\n'});
      assert.deepEqual(JSON.parse(wire).result.contents,[{uri,mimeType:'text/plain',text:cliPanel}]);
      assert.match(cliPanel,/317 input \/ 29 output/);
      assert.ok(cliPanel.indexOf('opencode/fixture') < cliPanel.indexOf('Estimated parent input equivalent'));
      assert.equal(cliPanel.includes('Estimated input cost equivalent'),Boolean(price));
    }
    const reply=JSON.parse(npm(['--silent','run','probe'],dir,
      {env,input:JSON.stringify(request)+'\n',timeout:20000}));
    assert.deepEqual(reply.result.serverInfo,{name:manifest.name,version:manifest.version});
  } finally {await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
});

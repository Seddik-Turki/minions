import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {chmod,stat,mkdir,mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

test('a fresh install of the tarball can start MCP and open the README references',async()=>{
  const root=fileURLToPath(new URL('..',import.meta.url));
  const dir=await mkdtemp(path.join(tmpdir(),'minions-packed-'));
  const npm=(args,cwd)=>execFileSync(process.execPath,[process.env.npm_execpath,...args],{cwd,encoding:'utf8',timeout:90000});
  try {
    const [packed]=JSON.parse(npm(['pack','--json','--ignore-scripts','--pack-destination',dir],root));
    await writeFile(path.join(dir,'package.json'),JSON.stringify({private:true,scripts:{probe:'free-sidekick serve'}}));
    npm(['install','--offline','--ignore-scripts','--no-audit','--no-fund','--prefix',dir,path.join(dir,packed.filename)],dir);
    const installed=path.join(dir,'node_modules','free-sidekick');
    const manifest=JSON.parse(await readFile(path.join(installed,'package.json'),'utf8'));
    const plugin=JSON.parse(await readFile(path.join(installed,'.claude-plugin','plugin.json'),'utf8'));
    assert.equal(plugin.version,manifest.version);
    assert.ok(plugin.network.hosts.includes('generativelanguage.googleapis.com'));
    const readme=await readFile(path.join(installed,'README.md'),'utf8');
    for(const [,link] of readme.matchAll(/\]\(([^)]+)\)/g)) {
      const target=link.split('#')[0];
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
    assert.equal(execFileSync(process.execPath,[cli,'--version'],{env:isolated,cwd:dir,encoding:'utf8'}).trim(),manifest.version);
    const screenshotArgs=[cli,'demo','--screenshot'];
    const screenshot=JSON.parse(execFileSync(process.execPath,screenshotArgs,{env:isolated,cwd:dir,encoding:'utf8'}));
    const imagePath=path.join(dir,screenshot.file);
    assert.deepEqual(await readFile(imagePath),await readFile(path.join(root,'demo/screenshot-check/table.png')));
    await writeFile(imagePath,'existing user file');
    const collision=spawnSync(process.execPath,screenshotArgs,{env:isolated,cwd:dir,encoding:'utf8'});
    assert.equal(collision.status,1);
    assert.equal(collision.stdout,'');
    assert.equal(await readFile(imagePath,'utf8'),'existing user file');
    const replay=JSON.parse(execFileSync(process.execPath,[cli,'demo','--build-log-pilot','--json'],
      {env:isolated,cwd:dir,encoding:'utf8'}));
    assert.equal(replay.combinedTokensSaved,119718);
    assert.equal(replay.combinedPercentReduction,70.5);
    assert.equal(replay.directReadDelta.additionalTokens,1213);
    assert.deepEqual(replay.evidence.map(row=>row.line),[8,7,10]);
    assert.equal(replay.billingMeasured,false);
    const firstRun=spawnSync(process.execPath,[cli,'connect','--host','codex','--workspace',dir],
      {env:isolated,cwd:dir,encoding:'utf8',timeout:20000});
    assert.equal(firstRun.status,1,firstRun.stderr);
    assert.match(firstRun.stderr,/No free worker is configured/);
    assert.match(firstRun.stderr,/Local runtimes checked: Ollama, LM Studio, llama\.cpp, Docker Model Runner\./);
    assert.match(firstRun.stderr,/free-sidekick keys set groq/);
    await assert.rejects(access(path.join(dir,'.codex','config.toml')),{code:'ENOENT'});
    const codexHome=path.join(dir,'user-codex');
    const profile=path.join(dir,'profile');
    const install=(...args)=>execFileSync(process.execPath,[cli,'install',...args],
      {env:{...env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codexHome},cwd:dir,stdio:'pipe'});
    const codexPrompt=path.join(codexHome,'prompts','sidekick-usage.md');
    install('--scope','project','--workspace',dir);
    assert.equal(await readFile(path.join(dir,'.claude','commands','sidekick-usage.md'),'utf8'),
      await readFile(path.join(installed,'commands','sidekick-usage.md'),'utf8'));
    const helper=path.join('skills','free-sidekick','plan-chart-growth-review.py');
    const source=await readFile(path.join(root,helper));
    for(const location of [installed,path.join(dir,'.claude'),path.join(dir,'.agents')])
      assert.deepEqual(await readFile(path.join(location,helper)),source);
    await assert.rejects(access(codexPrompt),{code:'ENOENT'});
    install('--scope','user','--host','codex');
    if (process.platform !== 'win32') {
      const configs=[path.join(dir,'.mcp.json'),path.join(dir,'.codex','config.toml'),path.join(codexHome,'config.toml')];
      for (const file of configs) {
        assert.equal((await stat(file)).mode & 0o077,0);
        await chmod(file,0o400);
      }
      install('--scope','project','--workspace',dir);
      install('--scope','user','--host','codex');
      for (const file of configs) assert.equal((await stat(file)).mode & 0o777,0o400);
    }
    assert.equal(await readFile(codexPrompt,'utf8'),await readFile(path.join(installed,'codex','prompts','sidekick-usage.md'),'utf8'));
    const usageSkill=await readFile(path.join(installed,'codex','skills','sidekick-usage','SKILL.md'),'utf8');
    for (const parent of [path.join(dir,'.agents'),codexHome])
      assert.equal(await readFile(path.join(parent,'skills','sidekick-usage','SKILL.md'),'utf8'),usageSkill);
    const projectSkills=path.join(dir,'.agents','skills');
    for(const skill of ['free-sidekick','sidekick-usage']) {
      const project=path.join(projectSkills,skill);
      const user=path.join(codexHome,'skills',skill);
      const metadata=await readFile(path.join(project,'agents/openai.yaml'),'utf8');
      assert.match(metadata,/icon_small: "\.\/assets\/minions\.svg"/);
      assert.match(metadata,/icon_large: "\.\/assets\/minions\.png"/);
      for(const file of ['agents/openai.yaml','assets/minions.svg','assets/minions.png']) {
        const expected=await readFile(path.join(root,'.agents/skills',skill,file));
        for(const folder of [project,user]) assert.deepEqual(await readFile(path.join(folder,file)),expected);
      }
    }
    const customIcon=path.join(projectSkills,'free-sidekick','assets/minions.svg');
    await writeFile(customIcon,'custom icon');
    install('--scope','project','--host','codex','--workspace',dir);
    assert.equal(await readFile(customIcon,'utf8'),'custom icon');
    await writeFile(codexPrompt,'My customized dashboard prompt');
    install('--scope','user','--host','codex');
    assert.equal(await readFile(codexPrompt,'utf8'),'My customized dashboard prompt');
    const request={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}}};
    // A desktop host may lack Node on PATH even when installation ran in a configured terminal.
    const claudeRegistration=JSON.parse(await readFile(path.join(dir,'.mcp.json'),'utf8')).mcpServers['free-sidekick'];
    const exported=JSON.parse(execFileSync(process.execPath,[cli,'mcp-config','--workspace',dir],
      {env:isolated,cwd:installed,encoding:'utf8'})).mcpServers['free-sidekick'];
    assert.deepEqual(exported,{command:claudeRegistration.command,args:claudeRegistration.args});
    const hermesYaml=execFileSync(process.execPath,[cli,'mcp-config','--hermes','--workspace',dir],
      {env:isolated,cwd:installed,encoding:'utf8'});
    const hermesPrefix='mcp_servers:\n  free-sidekick: ';
    assert.ok(hermesYaml.startsWith(hermesPrefix));
    const hermesEntry=JSON.parse(hermesYaml.slice(hermesPrefix.length));
    assert.deepEqual(hermesEntry,exported);
    const unusualDir=path.join(dir,'left\u0085middle\u007fright');
    await mkdir(unusualDir);
    const unusualYaml=execFileSync(process.execPath,[cli,'mcp-config','--workspace',unusualDir,'--hermes'],
      {env:isolated,encoding:'utf8'});
    assert.ok(unusualYaml.includes('left\\u0085middle\\u007fright'));
    assert.equal(JSON.parse(unusualYaml.slice(hermesPrefix.length)).args.at(-1),unusualDir);
    const placeholderDir=path.join(dir,'literal-${HOME}');
    await mkdir(placeholderDir);
    assert.throws(()=>execFileSync(process.execPath,[cli,'mcp-config','--workspace',placeholderDir,'--hermes'],
      {env:isolated,stdio:'pipe'}),error=>error.status===1 && error.stdout.length===0 && /Hermes expands/.test(error.stderr));
    const openclawConfig=JSON.parse(execFileSync(process.execPath,[cli,'mcp-config','--workspace',dir,'--openclaw'],
      {env:isolated,cwd:installed,encoding:'utf8'}));
    assert.deepEqual(openclawConfig,{mcp:{servers:{'free-sidekick':exported}}});
    const openCodeConfig=JSON.parse(execFileSync(process.execPath,[cli,'mcp-config','--opencode-v1','--workspace',dir],
      {env:isolated,cwd:installed,encoding:'utf8'}));
    for (const args of [['--workspace','--workspace=.','--opencode-v1'], ['--workspace','--opencode-v1',dir]]) {
      assert.throws(()=>execFileSync(process.execPath,[cli,'mcp-config',...args],{cwd:dir,env:isolated,stdio:'pipe'}),
        error=>error.status===1 && error.stdout.length===0);
    }
    const launch=openCodeConfig.mcp['free-sidekick'].command;
    assert.deepEqual(openCodeConfig,{mcp:{'free-sidekick':{type:'local',command:[exported.command,...exported.args]}}});
    assert.throws(()=>execFileSync(process.execPath,[cli,'mcp-config','--workspace',placeholderDir,'--grok'],
      {env:isolated,stdio:'pipe'}),error=>error.status===1 && error.stdout.length===0 && /Grok expands/.test(error.stderr));
    const grokToml=execFileSync(process.execPath,[cli,'mcp-config','--grok','--workspace',dir],
      {env:isolated,cwd:installed,encoding:'utf8'});
    assert.match(grokToml,/^\[mcp_servers\.free-sidekick\]\n/);
    assert.match(grokToml,/^enabled = true$/m);
    const grokEntry={command:JSON.parse(grokToml.match(/^command = (.+)$/m)[1]),args:JSON.parse(grokToml.match(/^args = (.+)$/m)[1])};
    assert.deepEqual(grokEntry,exported);
    const copilotConfig=JSON.parse(execFileSync(process.execPath,[cli,'mcp-config','--copilot','--workspace',dir],
      {env:isolated,cwd:installed,encoding:'utf8'}));
    const copilotEntry=copilotConfig.mcpServers['free-sidekick'];
    assert.deepEqual(copilotEntry,{type:'local',...exported,tools:['delegate','wait_many','follow_up','review_answer','verify_workspace']});
    const vscodeConfig=JSON.parse(execFileSync(process.execPath,[cli,'mcp-config','--workspace',dir,'--vscode'],
      {env:isolated,cwd:installed,encoding:'utf8'}));
    assert.deepEqual(vscodeConfig,{servers:{'free-sidekick':{type:'stdio',...exported}}});
    assert.throws(()=>execFileSync(process.execPath,[cli,'mcp-config','--workspace',placeholderDir,'--vscode'],
      {env:isolated,stdio:'pipe'}),error=>error.status===1 && error.stdout.length===0 && /VS Code expands/.test(error.stderr));
    const geminiConfig=JSON.parse(execFileSync(process.execPath,[cli,'mcp-config','--workspace',dir,'--gemini'],
      {env:isolated,cwd:installed,encoding:'utf8'}));
    assert.deepEqual(geminiConfig,{mcpServers:{'free-sidekick':exported}});
    for (const badName of ['literal-$HOME','literal-%HOME%']) {
      const badDir=path.join(dir,badName);
      await mkdir(badDir);
      assert.throws(()=>execFileSync(process.execPath,[cli,'mcp-config','--workspace',badDir,'--gemini'],
        {env:isolated,stdio:'pipe'}),error=>error.status===1 && error.stdout.length===0 && /Gemini CLI expands/.test(error.stderr));
    }
    assert.throws(()=>execFileSync(process.execPath,[cli,'mcp-config','--workspace',placeholderDir,'--gemini'],
      {env:isolated,stdio:'pipe'}),error=>error.status===1 && error.stdout.length===0 && /Gemini CLI expands/.test(error.stderr));
    const antigravityConfig=JSON.parse(execFileSync(process.execPath,[cli,'mcp-config','--workspace',dir,'--antigravity'],
      {env:isolated,cwd:installed,encoding:'utf8'}));
    assert.deepEqual(antigravityConfig,{mcpServers:{'free-sidekick':exported}});
    for (const flags of [['--hermes','--openclaw'],['--openclaw','--openclaw'],['--hermes','--vscode'],['--vscode','--vscode'],['--opencode-v1','--hermes'],['--copilot','--vscode'],['--grok','--copilot'],['--gemini','--vscode'],['--gemini','--gemini'],['--antigravity','--gemini'],['--antigravity','--antigravity']]) {
      assert.throws(()=>execFileSync(process.execPath,[cli,'mcp-config','--workspace',dir,...flags],
        {env:isolated,stdio:'pipe'}),error=>error.status===1 && error.stdout.length===0);
    }
    const registrations=[{command:launch[0],args:launch.slice(1)},claudeRegistration,exported,hermesEntry,copilotEntry,grokEntry,geminiConfig.mcpServers['free-sidekick'],antigravityConfig.mcpServers['free-sidekick'],openclawConfig.mcp.servers['free-sidekick'],vscodeConfig.servers['free-sidekick']];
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
    const reply=JSON.parse(execFileSync(process.execPath,[process.env.npm_execpath,'--silent','run','probe'],
      {env,cwd:dir,input:JSON.stringify(request)+'\n',encoding:'utf8',timeout:20000}));
    assert.deepEqual(reply.result.serverInfo,{name:manifest.name,title:'Minions',version:manifest.version});
  } finally {await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

test('a fresh install of the tarball can start MCP and open the documentation references',async()=>{
  const root=fileURLToPath(new URL('.',import.meta.url));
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
    for(const document of ['README.md','docs/WORKER-USE-CASES.md','BENCHMARK.md','docs/MANUAL.md','bench/SUMMARY.md']) {
      const file=path.join(installed,document);
      const markdown=await readFile(file,'utf8');
      for(const [,link] of markdown.matchAll(/\]\(([^)]+)\)/g)) {
        const [target, fragment] = link.split('#');
        if (/^\w+:/.test(target)) continue;
        const destination = target ? path.resolve(path.dirname(file), target) : file;
        await access(destination);
        if (fragment && destination.endsWith('.md')) {
          const content = await readFile(destination, 'utf8');
          const headings = Array.from(content.matchAll(/^#{1,6} (.+)$/gm), match =>
            match[1].trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-'));
          assert.ok(headings.includes(fragment), document + ' links to missing heading ' + link);
        }
      }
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
    const guideUri='sidekick://guides/use-cases';
    const guideRead=uris=>{
      const input=uris.map((uri,id)=>JSON.stringify({jsonrpc:'2.0',id:id+1,method:'resources/read',params:{uri}})).join('\n')+'\n';
      const output=execFileSync(process.execPath,[cli,'serve','--workspace',dir],{env:isolated,input,encoding:'utf8',timeout:20000});
      return output.trim().split('\n').map(line=>JSON.parse(line)).sort((a,b)=>a.id-b.id);
    };
    const [index]=guideRead([guideUri]);
    const topics=JSON.parse(index.result.contents[0].text).topics;
    assert.equal(new Set(topics.map(t=>t.uri)).size,topics.length);
    const search=guideUri+'/search/';
    const [coverage,absent,bad]=guideRead([search+'line%20coverage',search+'xyzzyplugh',search+'%zz']);
    const [natural, unrelated]=guideRead([
      search+encodeURIComponent("I changed a function's parameters in a Python library, how do I find which existing callers will now break?"),
      search+'xyzzyplugh%20qxjkv%20wzzzz%20pqqqq'
    ]);
    const naturalHits=JSON.parse(natural.result.contents[0].text).topics;
    assert.equal(naturalHits[0].title,'Checking Python callers after an API signature change');
    assert.deepEqual(JSON.parse(unrelated.result.contents[0].text),{total:0,topics:[]});
    const [gitSearch, pipSearch] = guideRead([search+'git', search+'pip'])
      .map(reply => JSON.parse(reply.result.contents[0].text).topics.map(topic => topic.title));
    assert.equal(pipSearch[0], 'Explaining why pip skipped a release');
    assert.ok(gitSearch.includes('Checking whether a release contains a backport'));
    assert.ok(!gitSearch.some(title => title.startsWith('A digit-mismatch check')));
    const violin = search + encodeURIComponent("How do I tune a violin before an orchestra rehearsal?");
    assert.deepEqual(JSON.parse(guideRead([violin])[0].result.contents[0].text), {total: 0, topics: []});
    const releaseQueries = ["Was this fix ever cherry-picked to the maintenance branch, and is it still there after a revert?","Two changes have the same commit message. Which one actually shipped on the stable branch?","Which JUnit tests still failed after rerunning the build and which eventually passed?","How can I distinguish a flaky pass from an exhausted retry in Maven test results?"];
    const releaseHits = guideRead(releaseQueries.map(query => search + encodeURIComponent(query)));
    const expectedGuides = [
      "Checking whether a release contains a backport", "Checking whether a release contains a backport",
      "Triaging Maven Surefire retries", "Triaging Maven Surefire retries"
    ];
    assert.deepEqual(releaseHits.map(hit => JSON.parse(hit.result.contents[0].text).topics[0]?.title), expectedGuides);
    const [budget]=guideRead([search+encodeURIComponent("If I can only afford to hand a limited share of support tickets to a paid model, how should I choose which ones to send and which to handle locally?")]);
    assert.equal(JSON.parse(budget.result.contents[0].text).topics[0].title,
      'Delegating a fixed budget of uncertain tickets');
    const [contrast, csv, mixed] = guideRead(['contrast ratios', 'CSV imports', 'contrast xyzzyplugh']
      .map(query => search + encodeURIComponent(query)));
    assert.equal(JSON.parse(contrast.result.contents[0].text).topics[0].title, 'Checking normal-text contrast near the threshold');
    assert.equal(JSON.parse(csv.result.contents[0].text).topics[0].title, 'Importing CSV records with quoted fields and embedded newlines');
    assert.deepEqual(JSON.parse(mixed.result.contents[0].text), {total: 0, topics: []});
    const found=JSON.parse(coverage.result.contents[0].text);
    assert.equal(found.topics[0].title,'Using line coverage to select regression tests');
    assert.ok(found.topics.length<=5 && found.total>=found.topics.length);
    assert.ok(found.topics.every(hit=>topics.some(t=>t.uri===hit.uri)));
    assert.deepEqual(JSON.parse(absent.result.contents[0].text),{total:0,topics:[]});
    assert.equal(bad.error.code,-32602);
    assert.ok(topics.some(t=>t.title==='CI retry triage'));
    const replies=guideRead([...topics.map(t=>t.uri),guideUri+'/../package.json']);
    for(const [i,topic] of topics.entries()) {
      const [section]=replies[i].result.contents;
      assert.equal(section.uri,topic.uri);
      assert.equal(section.mimeType,'text/markdown');
      assert.deepEqual(section.text.match(/^#{2,3} .+$/gm)?.map(h=>h.replace(/^#+ /,'')),[topic.title]);
    }
    assert.equal(replies.at(-1).error.code,-32002);
    const prefix='sidekick://guides/receipts/';
    const imagePrefix='sidekick://guides/images/';
    const replays=new Set();
    const images=new Set();
    const linked=new Set();
    for(const reply of replies.slice(0,-1)) {
      const markdown=reply.result.contents[0].text;
      assert.doesNotMatch(markdown,/\]\(\.\.\/bench\/receipts\//);
      assert.doesNotMatch(markdown,/\]\(\.\.\/bench\/fixtures\/[^)]+\.png\)/);
      assert.doesNotMatch(markdown,/\]\(\.\.\/bench\/[a-z0-9-]+\.(?:py|mjs)\)/);
      for(const match of markdown.matchAll(/\]\((sidekick:\/\/guides\/replays\/[^)]+)\)/g)) replays.add(match[1]);
      for(const match of markdown.matchAll(/\]\((sidekick:\/\/guides\/images\/[^)]+)\)/g)) images.add(match[1]);
      for(const m of markdown.matchAll(/\]\((sidekick:\/\/guides\/receipts\/[^)]+)\)/g)) linked.add(m[1]);
    }
    const fixturePrefix='sidekick://guides/fixtures/';
    const formats={'contract-matrix.json':'application/json','editorconfig-cases.txt':'text/plain','surefire-large.xml':'application/xml'};
    const sections=replies.slice(0,-1).map(reply=>reply.result.contents[0].text).join('\n');
    assert.doesNotMatch(sections,/\]\(\.\.\//);
    const fixtureNames=Object.keys(formats);
    const fixtureReplies=guideRead([...fixtureNames,'../package.json','missing.txt'].map(name=>fixturePrefix+name));
    for(const [i,name] of fixtureNames.entries()) {
      assert.ok(sections.includes(']('+fixturePrefix+name+')'));
      const [content]=fixtureReplies[i].result.contents;
      assert.equal(content.mimeType,formats[name]);
      assert.equal(content.text,await readFile(path.join(installed,'bench','fixtures',name),'utf8'));
    }
    assert.ok(fixtureReplies.slice(fixtureNames.length).every(reply=>reply.error?.code===-32002));
    const replayPrefix='sidekick://guides/replays/';
    assert.ok(replays.has(replayPrefix+'score-json-envelopes.mjs'));
    assert.ok(replays.has(replayPrefix+'score-pip-selection.py'));
    const scripts=guideRead([...replays,replayPrefix+'../server.mjs',replayPrefix+'unknown.py']);
    for(const [i,uri] of [...replays].entries()) {
      const [source]=scripts[i].result.contents;
      assert.equal(source.uri,uri);
      assert.equal(source.mimeType,'text/plain');
      assert.equal(source.text,await readFile(path.join(installed,'bench',uri.slice(replayPrefix.length)),'utf8'));
    }
    assert.ok(scripts.slice(replays.size).every(reply=>reply.error?.code===-32002));
    assert.ok(images.has(imagePrefix+'grouped-table-degraded-1.png'));
    const imageReplies=guideRead([...images,imagePrefix+'unknown.png',imagePrefix+'../package.json']);
    for(const [i,uri] of [...images].entries()) {
      const [image]=imageReplies[i].result.contents;
      assert.equal(image.uri,uri);
      assert.equal(image.mimeType,'image/png');
      const file=path.join(installed,'bench','fixtures',uri.slice(imagePrefix.length));
      assert.deepEqual(Buffer.from(image.blob,'base64'),await readFile(file));
    }
    assert.ok(imageReplies.slice(images.size).every(reply=>reply.error?.code===-32002));
    assert.ok(linked.has(prefix+'github-duplicate-ranking.json'));
    const invalid=['../package.json','%2e%2e%2fpackage.json','unknown.json','log-context-bytes.json?test'];
    const evidence=guideRead([...linked,...invalid.map(name=>prefix+name)]);
    for(const [i,uri] of [...linked].entries()) {
      const [entry]=evidence[i].result.contents;
      assert.equal(entry.uri,uri);
      assert.equal(entry.mimeType,'application/json');
      const disk=await readFile(path.join(installed,'bench','receipts',uri.slice(prefix.length)),'utf8');
      assert.equal(entry.text,disk);
      JSON.parse(entry.text);
    }
    const large=prefix+'banking-worker-holdout.json';
    const original=evidence.find(reply=>reply.result?.contents[0].uri===large).result.contents[0].text;
    const [outline,first,missing,badEscape,arrayProperty]=guideRead([
      large+'/outline',large+'/value/%2Fbatches%2F0%2Fstatus',large+'/value/%2Fabsent',
      large+'/value/%2Fbad~2escape',large+'/value/%2Fbatches%2Flength'
    ]);
    const summary=JSON.parse(outline.result.contents[0].text);
    assert.equal(summary.bytes,Buffer.byteLength(original));
    assert.deepEqual(summary.keys,Object.keys(JSON.parse(original)));
    assert.equal(JSON.parse(first.result.contents[0].text),JSON.parse(original).batches[0].status);
    assert.deepEqual([missing,badEscape,arrayProperty].map(reply=>reply.error.code),[-32002,-32602,-32002]);
    assert.ok(evidence.slice(linked.size).every(reply=>reply.error?.code===-32002));

    const firstRun=spawnSync(process.execPath,[cli,'connect','--host','codex','--workspace',dir],
      {env:isolated,cwd:dir,encoding:'utf8',timeout:20000});
    assert.equal(firstRun.status,1,firstRun.stderr);
    assert.match(firstRun.stderr,/No free worker is configured/);
    assert.match(firstRun.stderr,/free-sidekick keys set groq/);
    await assert.rejects(access(path.join(dir,'.codex','config.toml')),{code:'ENOENT'});
    const codexHome=path.join(dir,'user-codex');
    const install=(...args)=>execFileSync(process.execPath,[cli,'install',...args],
      {env:{...env,CODEX_HOME:codexHome},cwd:dir,stdio:'pipe'});
    const codexPrompt=path.join(codexHome,'prompts','sidekick-usage.md');
    install('--scope','project','--workspace',dir);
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
    const reply=JSON.parse(execFileSync(process.execPath,[process.env.npm_execpath,'--silent','run','probe'],
      {env,cwd:dir,input:JSON.stringify(request)+'\n',encoding:'utf8',timeout:20000}));
    assert.deepEqual(reply.result.serverInfo,{name:manifest.name,version:manifest.version});
  } finally {await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
});

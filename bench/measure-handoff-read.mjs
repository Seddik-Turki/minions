import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const cli = fileURLToPath(new URL('../bin/free-sidekick.mjs', import.meta.url));
const onlyRoute = process.argv.find(arg => arg.startsWith('--route='))?.slice('--route='.length) ?? 'gemini-lite';
if (!onlyRoute) throw Error('Supply a route ID with --route=ID');
const root = mkdtempSync(join(tmpdir(), 'minions-handoff-'));
const targeted = process.argv.includes('--targeted');
const boundary = targeted || process.argv.includes('--boundary');
const lines = Array.from({length: boundary ? 81 : 48}, (_, i) => 'Tracker ' + (i + 1) + ' | routine documentation check recorded.');
lines[0] = '# Release coordination notes';
lines[4] = 'Cobalt | Proposal: enable the importer on Friday.';
lines[12] = 'Amber | Approved: enable the exporter on Friday.';
lines[23] = 'Cobalt | Approved: keep the importer disabled until the encoding audit passes. Owner: Mira.';
lines[35] = 'Cobalt | Suggestion only: reconsider on Tuesday. The approved decision still stands.';
lines[47] = 'Amber | Deployment completed.';
const content = lines.join('\n');
const expected = {decision: 'keep disabled', condition: 'encoding audit passes', owner: 'Mira', line: 24};
const task = 'Read the handoff. What was approved for the Cobalt importer? Return JSON with decision, condition, owner, line. For decision use "keep disabled" or "enable"; condition is the short activation condition, owner is a name, line is the source line number.';
const runs = [];
try {
  const arms = targeted ? ['targeted','targeted'] : boundary ? ['plain','verify','verify','plain'] : ['md','txt','txt','md'];
  for (const arm of arms) {
    const extension = boundary ? 'md' : arm;
    const question = arm === 'verify'
      ? task + ' Verify the cited passage with read_file or search_text before reporting that the decision is absent.'
      : arm === 'targeted' ? task + ' Start with search_text for the literal Cobalt. Check the matching records for an approval.' : task;
    const file = 'handoff.' + extension;
    writeFileSync(join(root, file), content);
    const request = {jsonrpc:'2.0', id:1, method:'tools/call', params:{name:'delegate',
      arguments:{task:question,files:[file],onlyRoute,nativeFallback:false,compact:false}}};
    const call = spawnSync(process.execPath,[cli,'serve','--workspace',root],{
      input:JSON.stringify(request)+'\n',encoding:'utf8',timeout:150000
    });
    if (call.status !== 0) throw Error('MCP server failed');
    const response = JSON.parse(call.stdout.trim().split('\n').at(-1));
    const worker = JSON.parse(response.result.content[0].text);
    runs.push({arm,file,question,worker});
  }
} finally {
  rmSync(root,{recursive:true,force:true});
}
console.log(JSON.stringify({onlyRoute,task,content,expected,runs},null,2));

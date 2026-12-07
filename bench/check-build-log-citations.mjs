import {readFile} from 'node:fs/promises';
import {readSavedDelegation} from '../saved-delegation.mjs';

import {readJsonPointer} from '../json-pointer.mjs';

const findings = [
  ['cacheRetryOutcome','cache restore succeeded',4], ['missingInputPath','assets/icons/pause.svg',7],
  ['failedStage','asset-manifest',8], ['skippedDownstreamStage','package-web',10]
];

async function checkReceipt(path, verifyFindings) {
  const receipt=await readSavedDelegation(path);
  if(receipt?.replay===true)
    throw Error('This is an offline demo replay. Run the build-log demo in your connected project chat and save the full delegation receipt with compact: false.');
  if(receipt?.status!=='completed') throw Error('Expected a completed delegation receipt.');
  if(!Array.isArray(receipt.sourceLines) || receipt.sourceLines.length===0)
    throw Error('No quoted lines in sourceLines. Save the full receipt with compact: false. If this is the full receipt, ask the worker to cite each finding as <terminal>:N and verify the new receipt.');
  const log=await readFile(new URL('../demo/asset-build.log',import.meta.url),'utf8');
  const lines=log.split(/\r\n|\r|\n/);
  if(lines.at(-1)==='') lines.pop();
  const cited=new Set();
  for(const row of receipt.sourceLines) {
    if(row?.file!=='<terminal>')
      throw Error('The demo requires terminal citations. Pass the contents of demo/asset-build.log as terminalOutput and ask the worker to cite each finding as <terminal>:N.');
    if(!Number.isSafeInteger(row.line) || row.line<1 || row.line>lines.length)
      throw Error('Expected an in-range terminal citation from the bundled demo.');
    if(row.text!==lines[row.line-1]) throw Error('Quoted text differs from demo log line '+row.line+'. Expected: '+lines[row.line-1]);
    cited.add(row.line);
  }
  const missing=findings.filter(([, , line])=>!cited.has(line));
  if(missing.length) {
    const retry=missing.map(([field, , line])=>field+' (<terminal>:'+line+')').join(', ');
    throw Error('Missing demo citations for line(s) '+missing.map(([, , line])=>line).join(', ')+
      '. Ask the worker to cite these findings in its answer: '+retry+'. Save the full receipt again.');
  }
  if(verifyFindings) {
    const formatHint='Return a raw JSON object with cacheRetryOutcome, missingInputPath, failedStage and skippedDownstreamStage. Omit Markdown fences and prose.';
    if(typeof receipt.answer!=='string') throw Error(formatHint);
    const trimmed=receipt.answer.trimStart();
    if(trimmed.startsWith('```') || trimmed.startsWith('~~~'))
      throw Error('The answer starts with a Markdown fence. '+formatHint);
    if(!trimmed.startsWith('{')) throw Error(formatHint);
    for(const [field,value,line] of findings) {
      let finding;
      try {
        finding=readJsonPointer(receipt.answer,'/'+field);
      } catch(error) {
        if(error instanceof SyntaxError) throw Error(formatHint);
        throw error;
      }
      if(finding===undefined) throw Error('Missing top-level finding '+field+'. '+formatHint);
      if(finding===null || typeof finding!=='object' || !Object.hasOwn(finding,'value'))
        throw Error('Expected '+field+' to be an object with value and citation fields.');
      if(finding.value!==value) throw Error('Incorrect value for '+field+'.');
      if(!['terminal:'+line,'<terminal>:'+line].includes(finding.citation)) {
        const expected='Expected '+field+' to cite terminal:'+line+'.';
        const match=typeof finding.citation==='string' && /^(?:terminal|<terminal>):([0-9]{1,15})$/.exec(finding.citation);
        if(!match) throw Error(expected);
        const citedLine=Number(match[1]);
        if(citedLine<1 || citedLine>lines.length)
          throw Error(expected+' Cited line '+citedLine+' is outside the demo log (1-'+lines.length+').');
        if(citedLine!==line) throw Error(expected+' Cited line '+citedLine+' reads: '+lines[citedLine-1]);
        throw Error(expected);
      }
    }
  }
}

try {
  const verifyFindings=process.argv.length===4 && process.argv[3]==='--findings';
  if(process.argv.length!==3 && !verifyFindings) throw Error('Usage: node bench/check-build-log-citations.mjs RECEIPT.json');
  await checkReceipt(process.argv[2],verifyFindings);
  if(verifyFindings) console.log('Verified all four finding values and their assigned citations.');
  console.log('Verified quotes for demo lines 4, 7, 8 and 10.');
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}

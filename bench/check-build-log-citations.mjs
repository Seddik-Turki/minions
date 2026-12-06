import {readFile} from 'node:fs/promises';
import {readSavedDelegation} from '../saved-delegation.mjs';

async function checkReceipt(path) {
  const receipt=await readSavedDelegation(path);
  if(receipt?.replay===true)
    throw Error('This is an offline demo replay. Run the build-log demo in your connected project chat and save the full delegation receipt with compact: false.');
  if(receipt?.status!=='completed') throw Error('Expected a completed delegation receipt.');
  if(!Array.isArray(receipt.sourceLines)) throw Error('Missing sourceLines. Save the full receipt with compact: false.');
  const log=await readFile(new URL('../demo/asset-build.log',import.meta.url),'utf8');
  const lines=log.split(/\r\n|\r|\n/);
  if(lines.at(-1)==='') lines.pop();
  const cited=new Set();
  for(const row of receipt.sourceLines) {
    if(row?.file!=='<terminal>' || !Number.isSafeInteger(row.line) || row.line<1 || row.line>lines.length)
      throw Error('Expected an in-range terminal citation from the bundled demo.');
    if(row.text!==lines[row.line-1]) throw Error('Quoted text differs from demo log line '+row.line+'.');
    cited.add(row.line);
  }
  const missing=[4,7,8,10].filter(line=>!cited.has(line));
  if(missing.length) throw Error('Missing demo citations for line(s) '+missing.join(', ')+'.');
}

try {
  if(process.argv.length!==3) throw Error('Usage: node bench/check-build-log-citations.mjs RECEIPT.json');
  await checkReceipt(process.argv[2]);
  console.log('Verified quotes for demo lines 4, 7, 8 and 10.');
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}

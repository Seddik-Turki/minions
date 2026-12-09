import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

export async function searchBenchmark(query, after='0') {
  const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if(!terms.length) throw new RangeError('Supply at least one benchmark heading word');
  if(!/^\d+$/.test(after) || !Number.isSafeInteger(Number(after)))
    throw new RangeError('--after-line requires a nonnegative integer');
  const afterLine=Number(after);
  const file=fileURLToPath(new URL('../BENCHMARK.md',import.meta.url));
  const lines=(await readFile(file,'utf8')).split(/\r?\n/);
  const matches=[];
  const lastLine=lines.length-(lines.at(-1)===''?1:0);
  let openMatch;
  let total=0, more=false;
  let fence='';
  for(const [index,line] of lines.entries()) {
    const marker=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if(fence) {
      if(marker && marker[1].startsWith(fence) && !marker[2].trim()) fence='';
      continue;
    }
    if(marker) { fence=marker[1]; continue; }
    const heading=/^ {0,3}#{1,6}\s+(.+?)\s*$/.exec(line);
    if(!heading) continue;
    if(openMatch) {
      openMatch.endLine=index;
      openMatch=undefined;
    }
    if(!terms.every(term=>heading[1].toLowerCase().includes(term))) continue;
    total++;
    if(index+1<=afterLine) continue;
    if(matches.length<20) {
      openMatch={line:index+1,heading:heading[1],endLine:lastLine};
      matches.push(openMatch);
    } else more=true;
  }
  return {file,total,matches,...(more?{nextAfterLine:matches.at(-1).line}:{})};
}

import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const file=fileURLToPath(new URL('../BENCHMARK.md',import.meta.url));
export const sectionPrefix='sidekick://research/section/';

const sha256=text=>createHash('sha256').update(text).digest('hex');

async function benchmarkLines() {
  const source=await readFile(file,'utf8');
  return source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function* sections(lines) {
  let fence='', previous;
  for(const [index,raw] of lines.entries()) {
    const line=raw.replace(/\r?\n$/,'');
    const marker=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if(fence) {
      if(marker && marker[1].startsWith(fence) && !marker[2].trim()) fence='';
      continue;
    }
    if(marker) { fence=marker[1]; continue; }
    const heading=/^ {0,3}#{1,6}\s+(.+?)\s*$/.exec(line);
    if(!heading) continue;
    if(previous) yield {...previous,endLine:index};
    previous={line:index+1,heading:heading[1]};
  }
  if(previous) yield {...previous,endLine:lines.length};
}

function checkBudget(maxBytes, limitName) {
  if(maxBytes!==undefined && (!/^\d+$/.test(maxBytes) || !Number.isSafeInteger(Number(maxBytes))))
    throw new RangeError(limitName + ' requires a nonnegative safe integer');
}

export async function searchBenchmark(query, after='0', maxBytes, limitName='maxBytes', limit=20, view='full') {
  if(view!=='full' && view!=='brief') throw new RangeError('Search view must be full or brief');
  if (!/^[0-9]+$/.test(limit) || Number(limit)<1 || Number(limit)>20)
    throw new RangeError('Search limit must be an integer from 1 through 20');
  checkBudget(maxBytes,limitName);
  const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if(!terms.length) throw new RangeError('Supply at least one benchmark heading word');
  if(!/^\d+$/.test(after) || !Number.isSafeInteger(Number(after)))
    throw new RangeError('--after-line requires a nonnegative integer');
  const afterLine=Number(after);
  const matches=[];
  let total=0, more=false;
  const lines=await benchmarkLines();
  for(const section of sections(lines)) {
    if(!terms.every(term=>section.heading.toLowerCase().includes(term))) continue;
    let text;
    if(maxBytes!==undefined) {
      text=lines.slice(section.line-1,section.endLine).join('');
      if(Buffer.byteLength(text)>Number(maxBytes)) continue;
    }
    total++;
    if(section.line<=afterLine) continue;
    if(matches.length<Number(limit)) {
      text ??= lines.slice(section.line-1,section.endLine).join('');
      const digest=sha256(text);
      matches.push({...section,bytes:Buffer.byteLength(text),sha256:digest,uri:sectionPrefix+section.line+'?sha256='+digest});
    } else more=true;
  }
  const cursor=more?{nextAfterLine:matches.at(-1).line}:{};
  if(view==='brief') return {total,matches:matches.map(({heading,bytes,uri})=>({heading,bytes,uri})),...cursor};
  return {file,total,matches,...cursor};
}

function checkDigest(expected) {
  if(typeof expected!=='string' || expected.length!==64 || /[^0-9a-f]/i.test(expected))
    throw new RangeError('Expected a SHA-256 digest of 64 hexadecimal characters');
}

export async function locateSections(expected) {
  checkDigest(expected);
  const digest=expected.toLowerCase();
  const lines=await benchmarkLines();
  const matches=[];
  for(const section of sections(lines)) {
    const text=lines.slice(section.line-1,section.endLine).join('');
    if(sha256(text)===digest)
      matches.push({...section,bytes:Buffer.byteLength(text),uri:sectionPrefix+section.line+'?sha256='+digest});
  }
  return matches;
}

export async function readSection(start, expected, maxBytes, limitName = 'maxBytes') {
  if(typeof start==='string' && start.startsWith(sectionPrefix)) {
    const uri=start;
    const suffix=uri.slice(sectionPrefix.length);
    const [line,...query]=suffix.split('?');
    const params=new URLSearchParams(query[0]);
    if(query.length>1 || uri.includes('#') || [...params.keys()].some(key=>
      !['sha256','maxBytes'].includes(key) || params.getAll(key).length!==1))
      throw new RangeError('Expected a heading line with optional sha256 and maxBytes');
    if(expected!==undefined && params.has('sha256'))
      throw new RangeError('Specify the expected digest once, in the link or as an option');
    if(maxBytes!==undefined && params.has('maxBytes'))
      throw new RangeError('Specify the byte budget once, in the link or as an option');
    start=line;
    expected ??= params.get('sha256') ?? undefined;
    maxBytes ??= params.get('maxBytes') ?? undefined;
  }
  checkBudget(maxBytes,limitName);
  if(expected!==undefined) checkDigest(expected);
  if(!/^[1-9]\d*$/.test(start) || !Number.isSafeInteger(Number(start)))
    throw new RangeError('Expected a positive benchmark heading line');
  const lines=await benchmarkLines();
  for(const {line,endLine} of sections(lines)) {
    if(line===Number(start)) {
      const text=lines.slice(line-1,endLine).join('');
      if(expected!==undefined && expected.toLowerCase()!==sha256(text))
        throw new RangeError('Benchmark section SHA-256 differs from the expected digest');
      const bytes=Buffer.byteLength(text);
      if(maxBytes!==undefined && bytes>Number(maxBytes))
        throw new RangeError(`Section requires ${bytes} bytes (limit ${maxBytes})`);
      return text;
    }
    if(line>Number(start)) break;
  }
  throw new RangeError('No benchmark heading at that line');
}

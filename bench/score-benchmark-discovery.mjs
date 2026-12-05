import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {benchmarkSections,suggestBenchmarks,matchingBenchmarks} from '../benchmark-catalog.mjs';

// One intended evidence topic per question. Preserve misses when reporting the baseline.
const cases=[
  ['Our test shards both touched the same lines. Can I add their covered-line totals?', 'Combining line coverage from overlapping shards'],
  ['Why do the durations of the child spans add up to more than the request took?', 'Interpreting overlapping trace spans'],
  ['Our API drops cities that have the same population at the end of a page. How do I reproduce that?', 'Auditing a ranked API cursor for missing records'],
  ['The export is paginated and rows are changing during the download. Can a tie breaker alone keep it consistent?', 'Auditing a cursor while the source changes'],
  ['The two clocks both say 01:30 on the fall-back night. Which event happened first?', 'Ordering events across a repeated local time'],
  ['Pandas turned the country code NA into a blank. How can I keep that identifier?', 'Preserving country identifiers during CSV import'],
  ['The model names are identical to yesterday but my daily request allowance shrank. What should I compare?', 'Can a stable model list hide a quota change?'],
  ['How do I tell whether an XML test failure was followed by a successful retry?', 'Did the failing test recover on retry?'],
  ['Can I rely on the wheel metadata to tell which pip executables appear after installing it?', 'Checking which command names a wheel installs'],
  ['The dependency seems new in the release diff. Could the same vendored files have just moved directories?', 'Did a vendored dependency arrive, or did its files move?'],
  ['My code snippet changed after decoding ampersands twice. Is there a small replay for that?', 'Detecting double decoding in extracted code examples'],
  ['Why does joining the translated names inflate the sum for countries with multiple labels?', 'Auditing totals after joining multilingual labels'],
];

const sections=await benchmarkSections();
const args=process.argv.slice(2);
if(args.some(arg=>!['--heldout','--candidates','--compare-keywords','--worker-rewrites','--read-bytes','--receipt-filter'].includes(arg)) || new Set(args).size!==args.length) {
  throw Error('Usage: node bench/score-benchmark-discovery.mjs [--heldout] [--candidates] [--compare-keywords] [--worker-rewrites] [--read-bytes] [--receipt-filter]');
}
const questions=args.includes('--heldout')
  ? JSON.parse(await readFile(new URL('./fixtures/benchmark-discovery-heldout.json',import.meta.url),'utf8'))
  : cases.map(([question,title])=>({question,title}));
let rewrites;
if(args.includes('--worker-rewrites')) {
  if(!args.includes('--heldout')) throw Error('--worker-rewrites requires --heldout');
  const trial=JSON.parse(await readFile(new URL('./receipts/benchmark-query-rewrites.json',import.meta.url),'utf8'));
  const rows=JSON.parse(trial.answer);
  assert.ok(Array.isArray(rows));
  assert.equal(rows.length,questions.length);
  rewrites=new Map();
  for(const row of rows) {
    assert.ok(Array.isArray(row) && row.length===2);
    const [id,query]=row;
    assert.ok(Number.isInteger(id) && id>=1 && id<=questions.length && !rewrites.has(id));
    assert.ok(typeof query==='string' && query.trim());
    rewrites.set(id,query);
  }
}
const results=questions.map(({question,title,expectedUri},i)=>{
  const matches=sections.filter(section=>expectedUri ? section.uri===expectedUri : section.title===title);
  assert.equal(matches.length,1,expectedUri ?? title);
  const expected=matches[0];
  const suggestions=suggestBenchmarks(sections,question);
  const index=suggestions.findIndex(section=>section.uri===expected.uri);
  const result={question,expected:expected.title,first:suggestions[0]?.title ?? null,rank:index<0 ? null : index+1};
  if(args.includes('--receipt-filter')) {
    const kept=suggestions.filter(hit=>hit.receiptCount>0);
    const position=kept.findIndex(hit=>hit.uri===expected.uri);
    const withoutCounts=suggestions.map(({receiptCount,...rest})=>rest);
    result.receiptFilter={returned:kept.length,rank:position<0 ? null : position+1,
      intendedReceiptCount:expected.receiptCount,
      intendedLinksReplay:/\]\(sidekick:\/\/benchmarks\/replays\//.test(expected.text),
      countFieldBytes:Buffer.byteLength(JSON.stringify(suggestions))-Buffer.byteLength(JSON.stringify(withoutCounts))};
  }
  if(args.includes('--read-bytes')) {
    const smallest=suggestions.toSorted((a,b)=>a.resourceBytes-b.resourceBytes)[0];
    const opened=index<0 ? suggestions : suggestions.slice(0,index+1);
    result.readBytes={
      suggestions:Buffer.byteLength(JSON.stringify(suggestions)),
      openedTopics:opened.length,
      topics:opened.reduce((sum,hit)=>sum+hit.resourceBytes,0),
      intendedTopic:Buffer.byteLength(expected.text),
      firstTopic:suggestions[0]?.resourceBytes ?? null,
      smallestTopic:smallest ? {uri:smallest.uri,bytes:smallest.resourceBytes,intended:smallest.uri===expected.uri} : null,
    };
  }
  if(rewrites) {
    const query=rewrites.get(i+1);
    const rewritten=suggestBenchmarks(sections,query);
    const rank=rewritten.findIndex(hit=>hit.uri===expected.uri);
    result.rewrite={query,rank:rank<0 ? null : rank+1};
    // Keep the original first, alternate at each rank, and show each URI once.
    const merged=new Set();
    for(let pos=0;pos<Math.max(suggestions.length,rewritten.length);pos++) {
      if(suggestions[pos]) merged.add(suggestions[pos].uri);
      if(rewritten[pos]) merged.add(rewritten[pos].uri);
    }
    const ordered=[...merged];
    const position=ordered.indexOf(expected.uri);
    result.interleaved={distinct:ordered.length,rank:position<0 ? null : position+1};
    if(args.includes('--candidates')) result.interleaved.candidates=ordered;
  }
  if(args.includes('--compare-keywords')) {
    const hits=matchingBenchmarks(sections,question,true);
    const position=hits.findIndex(hit=>hit.uri===expected.uri);
    result.keywordSearch={total:hits.length,rank:position<0 ? null : position+1};
  }
  if(args.includes('--candidates')) result.candidates=suggestions.map(({title,uri})=>({title,uri}));
  return result;
});
const indexBytes=args.includes('--read-bytes')
  ? Buffer.byteLength(JSON.stringify(sections.map(({uri,title})=>({uri,title})))) : undefined;
const receiptFilter=args.includes('--receipt-filter') ? {
  first:results.filter(row=>row.receiptFilter.rank===1).length,
  retained:results.filter(row=>row.receiptFilter.rank!==null).length,
  lost:results.filter(row=>row.rank!==null && row.receiptFilter.rank===null).length,
  countFieldBytes:results.reduce((sum,row)=>sum+row.receiptFilter.countFieldBytes,0),
} : undefined;
console.log(JSON.stringify({topics:sections.length,indexBytes,receiptFilter,first:results.filter(row=>row.rank===1).length,
  topFive:results.filter(row=>row.rank!==null).length,results},null,2));

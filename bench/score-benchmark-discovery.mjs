import assert from 'node:assert/strict';
import {benchmarkSections,suggestBenchmarks} from '../benchmark-catalog.mjs';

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
const results=cases.map(([question,expected])=>{
  assert.equal(sections.filter(section=>section.title===expected).length,1,expected);
  const suggestions=suggestBenchmarks(sections,question);
  const index=suggestions.findIndex(section=>section.title===expected);
  return {question,expected,first:suggestions[0]?.title ?? null,rank:index<0 ? null : index+1};
});
console.log(JSON.stringify({topics:sections.length,first:results.filter(row=>row.rank===1).length,
  topFive:results.filter(row=>row.rank!==null).length,results},null,2));

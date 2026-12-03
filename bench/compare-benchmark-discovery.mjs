// Offline paired ranking trial. Point checkout at the frozen baseline's unpacked tree.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const [checkout,fixture]=process.argv.slice(2);
if(!checkout) throw Error('Pass the catalog checkout and optionally a JSON array of {question,expectedUri} rows');
const root=path.resolve(checkout);
const {benchmarkSections,suggestBenchmarks}=await import(pathToFileURL(path.join(root,'benchmark-catalog.mjs')));
const sections=await benchmarkSections();

// Restrict the experiment to common English inflections. Keep technical IDs,
// numbers, short tokens and non-English text in their original token space.
function stem(word) {
  if(!/^[a-z]{5,}$/.test(word)) return word;
  if(word.endsWith('ies')) return word.slice(0,-3)+'y';
  if(word.endsWith('ing') && word.length>=6) return word.slice(0,-3);
  if(word.endsWith('ed')) return word.slice(0,-2);
  if(word.endsWith('s') && !word.endsWith('ss')) return word.slice(0,-1);
  return word;
}

const stemmed=sections.map(section=>({...section,
  titleWords:new Set([...section.titleWords].map(stem)),
  bodyWords:new Set([...section.bodyWords].map(stem))
}));
const rows=fixture ? JSON.parse(await readFile(fixture,'utf8')) :
  JSON.parse(execFileSync(process.execPath,[path.join(root,'bench/score-benchmark-discovery.mjs')],{encoding:'utf8'}))
    .results.map(({question,expected})=>({question,expectedUri:sections.find(s=>s.title===expected)?.uri}));
assert.ok(Array.isArray(rows) && rows.length);
const seen=new Set();
const results=rows.map(({question,expectedUri})=>{
  assert.ok(typeof question==='string' && question.trim() && !seen.has(question),'missing or repeated question');
  seen.add(question);
  assert.equal(sections.filter(s=>s.uri===expectedUri).length,1,'unknown expected URI: '+expectedUri);
  const normalized=question.toLowerCase().normalize('NFC').replace(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu,stem);
  function result(suggestions) {
    const uris=suggestions.map(s=>s.uri);
    const index=uris.indexOf(expectedUri);
    return {rank:index<0 ? null : index+1,uris};
  }
  return {question,expectedUri,baseline:result(suggestBenchmarks(sections,question)),
    candidate:result(suggestBenchmarks(stemmed,normalized))};
});
function summary(key) {
  return {first:results.filter(r=>r[key].rank===1).length,topFive:results.filter(r=>r[key].rank!==null).length};
}
console.log(JSON.stringify({topics:sections.length,questions:results.length,baseline:summary('baseline'),
  candidate:summary('candidate'),results},null,2));

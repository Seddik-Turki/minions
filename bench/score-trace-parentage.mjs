import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const receipt=JSON.parse(readFileSync(new URL('./receipts/trace-parentage.json',import.meta.url)));
const spans=new Map();
for(const [i,[,trace,span]] of receipt.records.entries()) {
  const key=trace+'/'+span;
  assert.ok(!spans.has(key));
  spans.set(key,i+1);
}
const expected=new Map();
for(const [i,[,trace,,parent,service]] of receipt.records.entries()) {
  if(['db','cache','audit'].includes(service)) expected.set(i+1,spans.get(trace+'/'+parent) ?? null);
}
const rows=JSON.parse(receipt.answer.replace(/^```json\s*|\s*```$/g,''));
const observed=new Map(rows);
assert.equal(observed.size,rows.length);
const wrong=[...expected].filter(([child,parent])=>!observed.has(child)||observed.get(child)!==parent);
const extra=[...observed.keys()].filter(child=>!expected.has(child));
console.log(JSON.stringify({expected:[...expected],correct:expected.size-wrong.length,wrong,extra}));

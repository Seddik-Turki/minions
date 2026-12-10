import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const receipt=JSON.parse(readFileSync(new URL('./receipts/container-restarts.json',import.meta.url)));
function index(pods) {
  const rows=new Map();
  for(const {metadata,status} of pods) for(const container of status.containerStatuses) {
    const key=JSON.stringify([metadata.uid,container.name]);
    assert.ok(!rows.has(key));
    rows.set(key,container);
  }
  return rows;
}
const before=index(receipt.snapshots.earlier);
const after=index(receipt.snapshots.later);
const returned=JSON.parse(receipt.answer);
const answers=new Map(returned.map(([uid,name,...fields])=>[JSON.stringify([uid,name]),fields]));
assert.equal(answers.size,returned.length);
assert.deepEqual([...answers.keys()].sort(),[...after.keys()].sort());
const misses=[];
for(const [key,container] of after) {
  const states=Object.entries(container.state);
  assert.equal(states.length,1);
  const [[kind,detail]]=states;
  const previous=before.get(key);
  const fields=[kind,detail.reason ?? null,container.lastState.terminated?.reason ?? null,
    previous ? container.restartCount-previous.restartCount : null];
  if(JSON.stringify(answers.get(key))!==JSON.stringify(fields)) misses.push({key,fields,returned:answers.get(key)});
}
console.log(JSON.stringify({containers:after.size,correct:after.size-misses.length,misses}));

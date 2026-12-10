// Two synthetic releases assign different contracts to the same opaque operation IDs.
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const operations = [
  ['Keep a single representative of each distinct value, in order of first appearance.',
    xs => [...new Set(xs)]],
  ['Coalesce adjacent equal values while preserving later recurrences.',
    xs => xs.filter((x,i) => i===0 || x!==xs[i-1])],
  ['Output each input value whose multiplicity over the entire list is exactly one.',
    xs => xs.filter(x => xs.indexOf(x)===xs.lastIndexOf(x))],
  ['Emit one value for each maximal contiguous run of length at least two.',
    xs => xs.filter((x,i) => x===xs[i+1] && (i===0 || x!==xs[i-1]))],
  ['Retain entries beginning at the first negative value, inclusive.',
    xs => { const start=xs.findIndex(x=>x<0); return start<0 ? [] : xs.slice(start); }],
  ['Return the prefix strictly before the first negative value, or the whole list if none occurs.',
    xs => { const end=xs.findIndex(x=>x<0); return end<0 ? xs.slice() : xs.slice(0,end); }],
  ['Discard every negative value while preserving the order of the remaining entries.',
    xs => xs.filter(x=>x>=0)],
  ['Emit only entries less than zero, in their original order.',
    xs => xs.filter(x=>x<0)]
];
const tasks = [
  ['List the IDs we encountered, once per ID, oldest sighting first.', [2,1,-1,3]],
  ['Collapse repeated sensor readings until the reading changes; a later return still counts.', [2,1,2,-1,1,3]],
  ['Which readings appeared just once anywhere in the stream?', [3]],
  ['Mark each stretch in which the same reading persisted for two or more samples.', [2,1,-1]],
  ['I want the rest of the log from the first debit onward, including subsequent credits.', [-1,-1,1,3]],
  ['Show the opening transactions up to but excluding the first debit.', [2,2,1,1,2]],
  ['Keep every credit or zero even if a debit came earlier.', [2,2,1,1,2,1,3]],
  ['Give me the debit transactions, including repeats.', [-1,-1]]
];
const input=[2,2,1,1,2,-1,-1,1,3];
const ids=['birch','cobalt','ember','flint','jade','linen','opal','slate'];
const releases=[[5,2,7,0,6,1,3,4],[3,6,1,4,0,5,7,2]];
for (const release of releases) {
  assert.equal(new Set(release).size,operations.length);
}
const questions=tasks.map(([question],i)=>['Q'+(i+1),question]);
const inventory=releases.map((order,i)=>({release:i+1,questions,
  docs:Object.fromEntries(order.map((op,j)=>[ids[j],operations[op][0]]))}));
if(process.argv.includes('--migration')) {
  const digest=text=>createHash('sha256').update(text).digest('hex');
  const snapshots=[0,1].map(part=>{
    const entries=inventory.flatMap(({release,docs})=>Object.entries(docs)
      .filter(([name])=>release===1 || [0,2,3,7].includes(ids.indexOf(name))===(part===0))
      .map(([name,contract])=>({release,name,contract})));
    entries.sort((a,b)=>digest(part+JSON.stringify(a)).localeCompare(digest(part+JSON.stringify(b))));
    const numbered=entries.map((entry,i)=>({row:i+1,...entry}));
    return {installed:2,questions,entries:process.argv.includes('--filtered') ? numbered.filter(e=>e.release===2) : numbered};
  });
  if(process.argv.includes('--blind')) {
    console.log(JSON.stringify(snapshots));
  } else {
    const receipt=JSON.parse(readFileSync(new URL('./receipts/api-migration.json',import.meta.url)));
    assert.equal(receipt.trials.length,snapshots.length);
    for(const [i,snapshot] of snapshots.entries()) {
      const trial=process.argv.includes('--filtered') ? receipt.trials[i].filtered : receipt.trials[i];
      assert.equal(digest(JSON.stringify(snapshot,null,2)),trial.inventorySha256);
      const fence=trial.answer.match(/```json\s*([\s\S]*?)\s*```/);
      const extraText=fence ? trial.answer.replace(fence[0],'').trim() : '';
      const rows=JSON.parse(fence ? fence[1] : trial.answer);
      const answers=new Map(rows.map(([q,name,row])=>[q,{name,row}]));
      assert.equal(rows.length,tasks.length);
      assert.deepEqual([...answers.keys()].sort(),questions.map(([id])=>id));
      const result={snapshot:i+1,extraText,supported:0,passing:0,passingWithCitation:0,unsupported:0,abstained:0};
      for(const [j,[,expected]] of tasks.entries()) {
        const entry=snapshot.entries.find(e=>e.release===2 && releases[1][ids.indexOf(e.name)]===j);
        const {name,row}=answers.get(questions[j][0]);
        if(!entry) {
          result.unsupported++;
          if(name===null && row===null) result.abstained++;
          continue;
        }
        result.supported++;
        const op=releases[1][ids.indexOf(name)];
        if(op!==undefined && JSON.stringify(operations[op][1](input))===JSON.stringify(expected)) {
          result.passing++;
          if(row===entry.row) result.passingWithCitation++;
        }
      }
      console.log(JSON.stringify(result));
    }
  }
} else if(process.argv.includes('--blind')) {
  console.log(JSON.stringify(inventory));
} else {
  const receipt=JSON.parse(readFileSync(new URL('./receipts/versioned-api.json',import.meta.url)));
  assert.equal(receipt.trials.length,releases.length);
  for(const [i,trial] of receipt.trials.entries()) {
    assert.equal(createHash('sha256').update(JSON.stringify(inventory[i],null,2)).digest('hex'),trial.inventorySha256);
    const pairs=JSON.parse(trial.answer.replace(/^```json\s*|\s*```$/g,''));
    const picks=new Map(pairs);
    assert.equal(pairs.length,tasks.length);
    assert.deepEqual([...picks.keys()].sort(),questions.map(([id])=>id));
    const misses=[];
    for(const [j,[,expected]] of tasks.entries()) {
      const matches=operations.filter(([,fn])=>JSON.stringify(fn(input))===JSON.stringify(expected));
      assert.equal(matches.length,1);
      const id='Q'+(j+1);
      const op=releases[i][ids.indexOf(picks.get(id))];
      if(op===undefined || JSON.stringify(operations[op][1](input))!==JSON.stringify(expected)) misses.push(id);
    }
    console.log(JSON.stringify({release:i+1,correct:tasks.length-misses.length,misses}));
  }
}

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const trial=JSON.parse(readFileSync(new URL('./receipts/ci-release-timing.json',import.meta.url)));
const answer=JSON.parse(trial.direct.answer.replace(/\x60\x60\x60json|\x60\x60\x60/g,''));
for(const {scenario,replaceMinutes} of trial.input.scenarios) {
  // Enumerate complete release dependency paths as an independent check of the fixture.
  function pathsTo(name) {
    const job=trial.input.jobs.find(j=>j.job===name);
    const prefixes=job.needs.length?job.needs.flatMap(pathsTo):[[]];
    return prefixes.map(p=>[...p,name]);
  }
  const durations=Object.fromEntries(trial.input.jobs.map(j=>[j.job,replaceMinutes[j.job]??j.minutes]));
  const paths=pathsTo('release').map(names=>({names,end:names.reduce((sum,n)=>sum+durations[n],0)}));
  const finish=Math.max(...paths.map(p=>p.end));
  const critical=paths.filter(p=>p.end===finish).map(p=>p.names);
  assert.deepEqual(trial.expected.find(e=>e.scenario===scenario),{scenario,finish,paths:critical});
  const predicted=answer.find(e=>e.scenario===scenario);
  console.log(scenario,'baseline finish:',finish,'worker finish:',predicted.finish);
}

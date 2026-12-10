import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';

const here = name => new URL(name, import.meta.url);
const base = JSON.parse(readFileSync(here('receipts/release-questions.json')));
const facts = base.snapshots[0].expected.map((item, i) => {
  const snapshot = base.snapshots.find(s => s.expected[i].line !== null);
  const {line, answer} = snapshot.expected[i];
  return {...item, answer, statement:snapshot.lines[line-1]};
});
const oldValues = ['11 days','19 seconds','former.ndjson','Solaris','81 entries','GMT+2','prism check','UTF-8'];
const near = base.snapshots[0].lines.filter(line => !facts.some(f => f.statement === line));
const digest = text => createHash('sha256').update(text).digest('hex');
const current = '[4.2] ';
const words = text => new Set(text.toLowerCase().match(/[a-z0-9]+/g) || []);

for (const variant of [0,1]) {
  const present = facts.filter((_,i) => [0,3,5,6].includes(i) === (variant === 0));
  const lines = [...present.map(f => current+f.statement), ...near.map(s => current+s),
    ...facts.map((f,i) => '[4.1] '+f.statement.replace(f.answer,oldValues[i]))];
  while (lines.length < 500) {
    const n=lines.length;
    lines.push((n%3 ? current : '[4.1] ')+'Updated diagnostic entry '+n+' for subsystem '+(n%23)+'.');
  }
  lines.sort((a,b) => digest(variant+a).localeCompare(digest(variant+b)));
  const contents=lines.join('\n')+'\n';
  const stop=new Set('a an the is are do for from many how in of what which use to can'.split(' '));
  const terms=new Set(facts.flatMap(f=>[...words(f.question)].filter(w=>!stop.has(w))));
  const excerpt=lines.flatMap((s,i)=>s.startsWith(current) && [...words(s)].some(w=>terms.has(w))
      ? [{line:i+1, text:s}] : []);
  if(process.argv.includes('--extract')) {
    console.log(JSON.stringify(excerpt.map(entry=>entry.line+'. '+entry.text)));
    continue;
  }
  if(process.argv.includes('--write')) {
    writeFileSync(here('fixtures/release-history-'+variant+'.txt'),contents);
    continue;
  }
  const record=JSON.parse(readFileSync(here('receipts/release-history.json'))).trials[variant];
  assert.equal(record.sha256,digest(contents));
  const mapped=process.argv.includes('--mapped');
  const trial=mapped ? record.mapped : process.argv.includes('--filtered') ? record.filtered : record;
  const rows=trial.answer ? JSON.parse(trial.answer.replace(/^```json\s*|\s*```$/g,'')) : [];
  const answers=new Map(rows.map(([id,value,line])=>[id,{value,line}]));
  assert.equal(answers.size,rows.length);
  for(const [id, answer] of answers) {
    assert.ok(facts.some(f=>f.id===id));
    if(mapped && answer.line!==null) {
      assert.ok(Number.isInteger(answer.line) && answer.line>=1 && answer.line<=excerpt.length);
      answer.line=excerpt[answer.line-1].line;
    }
  }
  let exact=0, cited=0, abstained=0, localTopLine=0;
  for(const f of facts) {
    const line=lines.indexOf(current+f.statement)+1;
    const answer=answers.get(f.id);
    if(!line) {
      if(answer?.value===null && answer.line===null) abstained++;
      continue;
    }
    if(answer?.value===f.answer) exact++;
    if(answer?.value===f.answer && answer.line===line) cited++;
    const terms=words(f.question);
    const scores=lines.map(s=>s.startsWith(current)?[...words(s)].filter(w=>terms.has(w)).length:-1);
    if(scores.indexOf(Math.max(...scores))+1===line) localTopLine++;
  }
  console.log(JSON.stringify({variant, status:trial.status, returned:answers.size, exact,cited,abstained,localTopLine}));
}

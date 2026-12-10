// Replay the synthetic, zero-offset selector comparison using the installed ICU data.
import {readFileSync} from 'node:fs';

const cases = [
  {id:'pl-count', locale:'pl', type:'cardinal', counts:[0,1,2,5,12,22,1.5], removed:'few', exact:2},
  {id:'ar-count', locale:'ar', type:'cardinal', counts:[0,1,2,3,11,100], removed:'many', exact:11},
  {id:'en-place', locale:'en', type:'ordinal', counts:[1,2,3,4,11,12,13,21,22,23], removed:'two', exact:2},
  {id:'ja-count', locale:'ja', type:'cardinal', counts:[0,1,2,5], removed:'one', exact:0}
];
const rows = [];
for (const c of cases) {
  if (!Intl.PluralRules.supportedLocalesOf([c.locale]).length) throw Error('Locale unavailable: '+c.locale);
  const rules = new Intl.PluralRules(c.locale, {type:c.type});
  for (const n of c.counts) {
    const category = rules.select(n);
    const before = n === c.exact ? '='+n : category;
    const after = before === c.removed ? 'other' : before;
    rows.push({id:c.id,n,before,after});
  }
}
const changed = rows.filter(r=>r.before!==r.after);
if (process.argv.includes('--rows')) {
  rows.forEach((r,i)=>console.log([i+1,r.id,r.n,r.before,r.after].join(' ')));
} else {
  const receipt=JSON.parse(readFileSync(new URL('./receipts/plural-review.json',import.meta.url)));
  const answer=JSON.parse(receipt.answer.trim().replace(/^\x60\x60\x60json\s*|\s*\x60\x60\x60$/gi,''));
  const expected=changed.map(r=>[r.id,r.n,r.before,r.after,rows.indexOf(r)+1]);
  console.log(JSON.stringify({checked:rows.length,expected,returned:answer.changes,wordingVerdict:answer.wordingVerdict},null,2));
  const same=JSON.stringify(answer.changes)===JSON.stringify(expected);
  if (!same || answer.wordingVerdict!=='unknown') process.exitCode=1;
}


import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const receipt = JSON.parse(readFileSync(new URL('./receipts/release-questions.json', import.meta.url)));
const totals = {supported: 0, exactAnswer: 0, exactCitation: 0, both: 0, unsupported: 0, abstained: 0};
const snapshots = receipt.snapshots;
assert.equal(snapshots.length, 2);
const words = text => new Set(text.toLowerCase().match(/[a-z0-9]+/g) || []);
let localTopLine = 0;
for (const [index, snapshot] of snapshots.entries()) {
  const {lines, expected} = snapshot;
  const other = snapshots[1-index].expected;
  assert.equal(expected.length, 8);
  const parsed = JSON.parse(snapshot.answer.replace(/^```json\s*|\s*```$/g, ''));
  assert.equal(parsed.length, expected.length);
  assert.ok(parsed.every(row => Array.isArray(row) && row.length === 3));
  const replies = new Map(parsed.map(([id, answer, line]) => [id, {answer, line}]));
  assert.equal(replies.size, expected.length);
  for (const [i, row] of expected.entries()) {
    assert.equal(other[i].question, row.question);
    assert.notEqual(other[i].answer === null, row.answer === null);
    const given = replies.get(row.id);
    assert.ok(given);
    if (row.answer === null) {
      totals.unsupported++;
      if (given.answer === null && given.line === null) totals.abstained++;
      continue;
    }
    totals.supported++;
    assert.ok(lines[row.line-1].includes(row.answer));
    const answerOK = given.answer === row.answer;
    const lineOK = given.line === row.line;
    totals.exactAnswer += Number(answerOK);
    totals.exactCitation += Number(lineOK);
    totals.both += Number(answerOK && lineOK);
    const terms = words(row.question);
    const overlap = lines.map(text => [...words(text)].filter(word => terms.has(word)).length);
    localTopLine += Number(overlap.indexOf(Math.max(...overlap)) + 1 === row.line);
  }
}
console.log(JSON.stringify({...totals, localTopLine}));

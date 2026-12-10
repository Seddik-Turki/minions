import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const receipt = JSON.parse(readFileSync(new URL('./receipts/subtitle-timing.json', import.meta.url)));

// The fixture uses only minute:second.millisecond timestamps and single-line payloads.
function milliseconds(stamp) {
  const match = /^(\d{2}):([0-5]\d)\.(\d{3})$/.exec(stamp);
  assert.ok(match, stamp);
  return Number(match[1]) * 60000 + Number(match[2]) * 1000 + Number(match[3]);
}
const [header, ...blocks] = receipt.input.trim().split(/\r?\n\r?\n/);
assert.equal(header, 'WEBVTT');
const findings = {};
let previousStart = 0;
for (const block of blocks) {
  const [id, interval] = block.split(/\r?\n/);
  const [start, end] = interval.split(' --> ').map(milliseconds);
  const reasons = [];
  if (start < previousStart) reasons.push('out of start order');
  if (end <= start) reasons.push('nonpositive duration');
  else if (end - start < 750) reasons.push('below editorial minimum');
  if (reasons.length) findings[id] = reasons;
  previousStart = start;
}
assert.deepEqual(findings, {C1:['below editorial minimum'], C5:['out of start order'], C3:['nonpositive duration']});
const reported = [...receipt.answer.matchAll(/^\*\*(C\d+)\*\*$/gm)].map(match => match[1]);
assert.deepEqual(reported.filter(id => Object.hasOwn(findings,id)), Object.keys(findings));
assert.deepEqual(reported.filter(id => !Object.hasOwn(findings,id)), ['C2']);
console.log('Three correct flagged IDs and one false positive (C2).');

import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const fixture = JSON.parse(await readFile(new URL('./receipts/changelog-boundaries.json', import.meta.url), 'utf8'));
const url = new URL(fixture.url);
const [, owner, repo, , revision, ...parts] = url.pathname.split('/');
const [, start, end] = /^#L(\d+)-L(\d+)$/.exec(url.hash);
const first = Number(start);
const last = Number(end);
const response = await fetch(new URL([owner, repo, revision, ...parts].join('/'), 'https://raw.githubusercontent.com/'));
if (!response.ok) throw Error('Source download returned HTTP ' + response.status);
const lines = (await response.text()).split(/\r?\n/).slice(first - 1, last);
const terms = {A:'normalize.css', B:'danish translation', C:'version navigation', D:'inconsistent changes'};
const matches = [];
const answer = {};
let release;
for (const [offset, line] of lines.entries()) {
  const number = first + offset;
  if (line.startsWith('## ')) {
    const header = /^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/.exec(line);
    release = header && [header[1], header[2], number];
    matches.push(number + ': ' + line);
    continue;
  }
  for (const [id, term] of Object.entries(terms)) {
    if (!line.toLowerCase().includes(term)) continue;
    assert.ok(release && !Object.hasOwn(answer, id), 'Missing dated heading or ambiguous match for ' + id);
    answer[id] = [...release, number];
    matches.push(number + ': ' + line);
  }
}
assert.deepEqual(answer, fixture.key);
const worker = fixture.numericCitationPromptRuns.find(run => run.status === 'completed').answer;
const json = worker.trim().replace(/^```json\s*|\s*```$/g, '');
assert.deepEqual(JSON.parse(json), fixture.key);
console.log(JSON.stringify({
  localEvidenceLines:matches.length,
  localEvidenceBytes:Buffer.byteLength(matches.join('\n')),
  localCompactAnswerBytes:Buffer.byteLength(JSON.stringify(answer)),
  completedWorkerAnswerBytes:Buffer.byteLength(worker),
  normalizedWorkerAnswerBytes:Buffer.byteLength(JSON.stringify(JSON.parse(json))),
  exactRows:Object.keys(answer).length
}, null, 2));

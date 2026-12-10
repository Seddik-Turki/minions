import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const directory = process.argv[2];
if (!directory) throw Error('Pass the directory containing the pinned RAGTruth JSONL files.');
function readCorpus(name, hash) {
  const bytes = readFileSync(join(directory, name));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, 'Unexpected release of ' + name);
  return bytes.toString('utf8').trimEnd().split(/\r?\n/).map(line => JSON.parse(line));
}

// Keep decimal points and normalize thousands separators. Treat percentages,
// dates and units as their component numbers without interpreting their meaning.
function numbers(text) {
  return new Set((text.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) ?? [])
    .map(token => token.replaceAll(',', '')));
}

const sources = readCorpus('source_info.jsonl', '0dffc26ea9f3c1c3d7c7e8336b56ef1646e3cec876edffcca3c9c624d12d578b');
const articles = new Map(sources.filter(s => s.task_type === 'Summary')
  .map(s => [s.source_id, numbers(s.source_info)]));
const responses = readCorpus('response.jsonl', 'e4c2e4ac24fff676d8984cc61c35d791612fadc58015335d97dd632375e18073');
const test = responses.filter(r => r.split === 'test' && articles.has(r.source_id));
const report = {drafts: test.length, sources: new Set(test.map(r => r.source_id)).size,
  flaggedAnnotated: 0, flaggedUnmarked: 0, unflaggedAnnotated: 0, unflaggedUnmarked: 0,
  flaggedWithNovelNumberInMarkedSpan: 0};
const numericFlags = new Map();
for (const row of test) {
  const tokens = articles.get(row.source_id);
  const novel = new Set([...numbers(row.response)].filter(token => !tokens.has(token)));
  numericFlags.set(String(row.id), novel.size > 0);
  const annotated = row.labels.length > 0;
  if (novel.size) {
    if (annotated) report.flaggedAnnotated++;
    else report.flaggedUnmarked++;
    if (row.labels.some(label => [...numbers(label.text)].some(token => novel.has(token)))) {
      report.flaggedWithNovelNumberInMarkedSpan++;
    }
  } else if (annotated) report.unflaggedAnnotated++;
  else report.unflaggedUnmarked++;
}
console.log(JSON.stringify(report, null, 2));

if (process.argv.includes('--matched')) {
  const trial = JSON.parse(readFileSync(new URL('./receipts/ragtruth-summary.json', import.meta.url)));
  const annotated = new Set(test.filter(row => row.labels.length).map(row => String(row.id)));
  const queues = {numeric: [], worker: [], either: []};
  for (const batch of trial.batches) {
    const text = batch.answer.trim();
    const fence = /^```json\s*([\s\S]*?)\s*```$/.exec(text);
    const pairs = JSON.parse(fence ? fence[1] : text);
    assert.deepEqual(pairs.map(([id]) => id).sort(), batch.rows.map(row => row.id).sort());
    for (const [id, vote] of pairs) {
      assert.ok(numericFlags.has(id) && (vote === 0 || vote === 1));
      if (numericFlags.get(id)) queues.numeric.push(id);
      if (vote) queues.worker.push(id);
      if (vote || numericFlags.get(id)) queues.either.push(id);
    }
  }
  for (const [method, ids] of Object.entries(queues)) {
    console.log(method, {caught: ids.filter(id => annotated.has(id)), extra: ids.filter(id => !annotated.has(id))});
  }
}

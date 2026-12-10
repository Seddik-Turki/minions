import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

// Fixed retrospective sample. Each record stores the explicit JSON-only question
// beside the answer (or worker.answer). The Unicode motivating trial is excluded.
const sample = [
  ['accessible-name-review', '', 'object'],
  ['actions-matrix', 'targetedCorrection', 'object'],
  ['container-restarts', '', 'array'],
  ['duplicate-symptoms', '', 'array'],
  ['editorconfig-paths', 'terminalText', 'object'],
  ['guide-query-rewrites', '', 'array'],
  ['spark-event-groups', '', 'array'],
  ['trace-parentage', '', 'array'],
  ['wmt-mqm-ende-review', '', 'array']
];

function parseAs(text, kind) {
  try {
    const value = JSON.parse(text);
    return kind === 'array' ? Array.isArray(value)
      : value !== null && typeof value === 'object' && !Array.isArray(value);
  } catch {
    return false;
  }
}

const counts = {bare: 0, fenced: 0, other: 0};
for (const [name, key, kind] of sample) {
  const file = new URL('./receipts/' + name + '.json', import.meta.url);
  const receipt = JSON.parse(readFileSync(file, 'utf8'));
  const record = key ? receipt[key] : receipt;
  const question = record.task ?? record.prompt;
  assert.match(question, /(?:only|just) (?:a )?JSON|JSON (?:object|array) only/i);
  const answer = (record.answer ?? record.worker.answer).trim();
  const fence = /^```json\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(answer);
  const format = parseAs(answer, kind) ? 'bare'
    : fence && parseAs(fence[1], kind) ? 'fenced' : 'other';
  counts[format]++;
  console.log(name, format);
}
console.log(JSON.stringify(counts));

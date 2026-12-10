import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const fixture = JSON.parse(readFileSync(new URL('./receipts/schema-migration.json', import.meta.url)));
const {input, expected, runs} = fixture;

// Baseline: retrieve release rows mentioning the same schema-specific token as a consumer.
// This intentionally has no synonyms or consumer-specific rules.
const terms = ['ticket_id', 'NA', 'score'];
const words = text => text.match(/[A-Za-z_]+/g) ?? [];
const matchConsumers = tokenize => input.flatMap((line, index) => {
  const consumer = /^consumer (\w+):/.exec(line);
  if (!consumer) return [];
  const matches = input.flatMap((change, i) => change.startsWith('release:') &&
    terms.some(term => tokenize(line).includes(term) && tokenize(change).includes(term)) ? [i + 1] : []);
  return [{name: consumer[1], action: matches.length ? 'adapt' : 'unchanged', evidence: [...matches, index + 1]}];
});

function score(rows) {
  if (!Array.isArray(rows) || rows.length !== expected.length) return 0;
  return expected.filter(([name, action, evidence], i) => {
    const row = rows[i];
    return row?.name === name && row.action === action && Array.isArray(row.evidence) &&
      row.evidence.length === evidence.length && evidence.every(n => row.evidence.includes(n));
  }).length;
}

function parseAnswer(answer) {
  if (typeof answer !== 'string') return null;
  try { return JSON.parse(answer.trim().replace(/^\x60\x60\x60json\s*|\s*\x60\x60\x60$/gi, '')); }
  catch { return null; }
}

assert.equal(score(expected.map(([name,action,evidence]) => ({name,action,evidence}))), 4);
assert.equal(score([]), 0);
console.log('Local token-match baseline:', score(matchConsumers(words)), '/', expected.length);
const singularWords = text => words(text).map(word => word.endsWith('s') ? word.slice(0, -1) : word);
console.log('Local plural-aware baseline:', score(matchConsumers(singularWords)), '/', expected.length);
for (const run of runs) {
  const rows = parseAnswer(run.answer);
  console.log(run.route, run.status, rows ? score(rows) + ' / ' + expected.length : 'no scorable answer');
}

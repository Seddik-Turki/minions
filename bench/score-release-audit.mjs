import {readFileSync} from 'node:fs';

const fixture = JSON.parse(readFileSync(new URL('./receipts/release-audit-claims.json', import.meta.url), 'utf8'));
const verdicts = new Set(['supported', 'contradicted', 'unknown']);
const runs = [{worker:fixture.worker, answer:fixture.answer}, ...fixture.comparisonRuns];

for (const {worker, answer} of runs) {
  const text = answer.trim();
  const fence = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  let object;
  try {
    object = JSON.parse(fence ? fence[1] : text);
  } catch {
    object = null;
  }
  const fullObject = object !== null && typeof object === 'object' && !Array.isArray(object) &&
    Object.keys(object).length === fixture.cases.length && fixture.cases.every(c => Object.hasOwn(object, c.id));
  const score = {model:worker.model, fullStrictFormat:false, typedRows:0, strictCorrectPairs:0,
    correctVerdicts:0, correctContentPairs:0};
  if (fullObject) {
    for (const {id, expected} of fixture.cases) {
      const pair = object[id];
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [verdict, line] = pair;
      const typed = verdicts.has(verdict) && Number.isInteger(line) && line >= 1 && line <= fixture.evidence.length;
      if (!fence && typed) score.typedRows++;
      if (verdict !== expected[0]) continue;
      score.correctVerdicts++;
      if (line === expected[1] && !fence && typed) score.strictCorrectPairs++;
      if (line === expected[1] || line === String(expected[1])) score.correctContentPairs++;
    }
    score.fullStrictFormat = score.typedRows === fixture.cases.length;
  }
  console.log(JSON.stringify(score));
}

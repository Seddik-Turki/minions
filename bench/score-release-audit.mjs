import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const fixture = JSON.parse(readFileSync(new URL('./receipts/release-audit-claims.json', import.meta.url), 'utf8'));
const verdicts = new Set(['supported', 'contradicted', 'unknown']);

// JSON.parse keeps only the last value for a repeated name. Count top-level
// names in the validated source so conflicting answers cannot earn credit.
function countNames(source) {
  const counts = new Map();
  let depth = 0;
  for (const [token, colon] of source.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?|[[\]{}]/g)) {
    if (token === '{' || token === '[') depth++;
    else if (token === '}' || token === ']') depth--;
    else if (colon && depth === 1) {
      const name = JSON.parse(token.slice(0, -colon.length));
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return counts;
}

export function scoreReleaseAudit(answer, rubric=fixture) {
  const score = {fullStrictFormat:false, typedRows:0, strictCorrectPairs:0, correctVerdicts:0, correctContentPairs:0};
  const text = answer.trim();
  const fence = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  const source = fence ? fence[1] : text;
  let object;
  try {
    object = JSON.parse(source);
  } catch {
    return score;
  }
  if (!object || typeof object !== 'object' || Array.isArray(object)) return score;
  const names = countNames(source);
  for (const {id, expected} of rubric.cases) {
    if (names.get(id) !== 1) continue;
    const pair = object[id];
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [verdict, line] = pair;
    const typed = verdicts.has(verdict) && Number.isInteger(line) && line >= 1 && line <= rubric.evidence.length;
    if (!fence && typed) score.typedRows++;
    if (verdict !== expected[0]) continue;
    score.correctVerdicts++;
    if (line === expected[1] && !fence && typed) score.strictCorrectPairs++;
    if (line === expected[1] || line === String(expected[1])) score.correctContentPairs++;
  }
  score.fullStrictFormat = names.size === rubric.cases.length && score.typedRows === rubric.cases.length;
  return score;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rubric=process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : fixture;
  if (process.argv[3]) {
    const {runs}=JSON.parse(readFileSync(process.argv[3], 'utf8'));
    for (const run of runs) {
      const counts=Object.values(run.usage);
      const hostTokens=counts.every(Number.isSafeInteger) ? counts.reduce((sum,n)=>sum+n,0) : null;
      console.log(JSON.stringify({repeat:run.repeat,arm:run.arm,hostTokens,...scoreReleaseAudit(run.answer,rubric)}));
    }
  } else for (const {worker, answer} of [rubric, ...(rubric.comparisonRuns ?? [])]) {
    console.log(JSON.stringify({model:worker.model, ...scoreReleaseAudit(answer,rubric)}));
  }
}

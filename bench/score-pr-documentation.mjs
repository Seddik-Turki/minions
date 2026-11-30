import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const crossProject = process.argv.includes('--cross-project');
const file = crossProject ? 'pr-documentation-cross-project.json' : 'pr-documentation-label.json';
const receipt = JSON.parse(readFileSync(new URL('./receipts/' + file, import.meta.url)));
const trials = crossProject ? receipt.projects : [receipt];
const validator = fileURLToPath(new URL('../skills/free-sidekick/validate-batch.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'minions-label-trial-'));
// Claude Code proposed this rule from a generic task description without the sampled titles or labels.
const documentationTerms = new RegExp("\\b(docs?|documentation|documented|documenting|document|readme|changelog|change log|release notes?|javadoc|jsdoc|docstrings?|typo|typos|spelling|spellcheck|comments?|tutorials?|guides?|manual|man pages?|wiki|faq|api reference|examples? (?:in|to) (?:the )?docs?|clarif(?:y|ies|ied)|reword|rephrase|proofread|contributing|code of conduct)\\b", 'i');
function score(trial) {
  if (trial.batches) assert.deepEqual(trial.batches.flatMap(batch => batch.ids), trial.rows.map(row => row.id));
  const predictions = new Map();
  for (const batch of trial.batches ?? []) {
    const spec = join(dir, 'spec.json'), answer = join(dir, 'answer.txt');
    writeFileSync(spec, JSON.stringify({ids: batch.ids, labels: [0, 1]}));
    writeFileSync(answer, batch.answer);
    const checked = JSON.parse(execFileSync(process.execPath, [validator, spec, answer], {encoding: 'utf8'}));
    for (const [id, label] of checked) {
      assert.ok(!predictions.has(id));
      predictions.set(id, Boolean(label));
    }
  }
  for (const [name, predict] of [
    ['DOC prefix', row => /^DOC\b/i.test(row.title)],
    ['Documentation terms', row => documentationTerms.test(row.title)],
    ['Worker', row => predictions.get(row.id)]
  ]) {
    if (name === 'Worker' && !trial.batches) continue;
    const missed = trial.rows.filter(row => row.documentation && !predict(row)).map(row => row.id);
    const extra = trial.rows.filter(row => !row.documentation && predict(row)).map(row => row.id);
    console.log(trial.repository, name, {correct: trial.rows.length - missed.length - extra.length, total: trial.rows.length, missed, extra});
  }
}
try {
  for (const trial of trials) score(trial);
} finally {
  rmSync(dir, {recursive: true, force: true});
}

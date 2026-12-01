import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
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
function checkedRows(batch) {
  const spec = join(dir, 'spec.json'), answer = join(dir, 'answer.txt');
  writeFileSync(spec, JSON.stringify({ids: batch.ids, labels: [0, 1]}));
  writeFileSync(answer, batch.answer);
  return JSON.parse(execFileSync(process.execPath, [validator, spec, answer], {encoding: 'utf8'}));
}
function score(trial) {
  if (trial.batches) assert.deepEqual(trial.batches.flatMap(batch => batch.ids), trial.rows.map(row => row.id));
  const predictions = new Map();
  for (const batch of trial.batches ?? []) {
    for (const [id, label] of checkedRows(batch)) {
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
function scoreDisagreements(projects, batch) {
  const rows = projects.flatMap(project => project.rows.map(row => ({
    ...row, id: project.repository + '#' + row.id
  })));
  const disputed = rows.filter(row => /^DOC\b/i.test(row.title) !== documentationTerms.test(row.title));
  assert.deepEqual(disputed.map(row => row.id), batch.ids);
  const votes = new Map(checkedRows(batch));
  const stats = {correct: 0, missed: 0, extra: 0, delegated: votes.size, total: rows.length};
  const corrected = [], introduced = [];
  let errorsOutsideReview = 0;
  for (const row of rows) {
    const local = documentationTerms.test(row.title);
    const prediction = votes.has(row.id) ? Boolean(votes.get(row.id)) : local;
    if (!votes.has(row.id) && local !== row.documentation) errorsOutsideReview++;
    if (local !== prediction) {
      if (prediction === row.documentation) corrected.push(row.id);
      else introduced.push(row.id);
    }
    if (prediction === row.documentation) stats.correct++;
    else if (row.documentation) stats.missed++;
    else stats.extra++;
  }
  console.log('Delegate only disagreements', stats);
  console.log('Changed decisions versus the documentation-terms rule', {corrected, introduced});
  console.log('With perfect labels on the disputed titles', {errorsOutsideReview, maximumCorrect: rows.length - errorsOutsideReview});

  const audit = JSON.parse(readFileSync(new URL('./receipts/pr-agreement-audit.json', import.meta.url)));
  const sample = rows.filter(row => !votes.has(row.id))
    .map(row => ({row, hash: createHash('sha256').update(row.id).digest()}))
    .sort((a, b) => Buffer.compare(a.hash, b.hash)).slice(0, 32).map(entry => entry.row);
  assert.deepEqual(sample.map(row => row.id), audit.ids);
  const labels = new Map(checkedRows(audit));
  const localErrors = sample.filter(row => documentationTerms.test(row.title) !== row.documentation);
  const workerErrors = sample.filter(row => Boolean(labels.get(row.id)) !== row.documentation);
  console.log('Blind agreement audit', {sample: sample.length, labeledDocs: sample.filter(row => row.documentation).length,
    localErrors: localErrors.map(row => row.id), workerErrors: workerErrors.map(row => row.id)});

  const paths = JSON.parse(readFileSync(new URL('./receipts/pr-agreement-paths.json', import.meta.url)));
  const ids = paths.rows.map(row => row.id);
  assert.deepEqual(ids, audit.ids);
  const pathLabels = new Map(checkedRows({ids, answer: paths.answer}));
  const changes = sample.filter(row => pathLabels.get(row.id) !== labels.get(row.id));
  const correctedPaths = changes.filter(row => Boolean(pathLabels.get(row.id)) === row.documentation);
  const introducedPaths = changes.filter(row => Boolean(pathLabels.get(row.id)) !== row.documentation);
  console.log('Changed-file audit', {
    correct: sample.length - workerErrors.length + correctedPaths.length - introducedPaths.length,
    corrected: correctedPaths.map(row => row.id), introduced: introducedPaths.map(row => row.id)
  });


}
try {
  if (crossProject) scoreDisagreements(trials, receipt.disagreements);
  for (const trial of trials) score(trial);
} finally {
  rmSync(dir, {recursive: true, force: true});
}

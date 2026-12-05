// Run from a checkout to score its installed catalog against fixed question/topic pairs.
import assert from 'node:assert/strict';
import {benchmarkSections, matchingBenchmarks, suggestBenchmarks} from '../benchmark-catalog.mjs';

const questions = [
  ['How do I prevent skipped records when sorting results with matching values across different SQL pages?', 'Auditing a ranked API cursor for missing records'],
  ['Why are packaged license files that share the exact same basename conflicting with each other?', 'Finding the license files declared by a release'],
  ['What is the best way to count simultaneous child spans within a single distributed trace?', 'Interpreting overlapping trace spans'],
  ['How can a wall-clock appointment end up occurring twice or not at all?', 'When annual totals hide missing and repeated local slots'],
  ['Why are certain column values mysteriously disappearing while I am importing a CSV file?', 'Preserving country identifiers during CSV import'],
  ["How come a package's bundled requests library is left out of its dependency declarations?", 'Identifying bundled dependencies in a pip wheel'],
];

const sections = await benchmarkSections();
if (process.argv.includes('--replays')) {
  const counts = {titles: sections.length, titlesWithReplay: 0, defaultWithReplay: 0,
    filteredWithReplay: 0, gained: 0, noFilteredMatch: 0};
  const examples = [];
  for (const topic of sections) {
    const ordinary = suggestBenchmarks(sections, topic.title);
    const filtered = suggestBenchmarks(sections, topic.title, {requireReplays: true});
    const hasReplay = ordinary.some(row => row.replayCount > 0);
    assert.ok(filtered.every(row => row.replayCount > 0));
    assert.ok(!hasReplay || filtered.length > 0);
    if (topic.replayCount > 0) counts.titlesWithReplay++;
    if (hasReplay) counts.defaultWithReplay++;
    if (filtered.length) counts.filteredWithReplay++;
    else counts.noFilteredMatch++;
    if (!hasReplay && filtered.length) {
      counts.gained++;
      if (examples.length < 3) examples.push({query: topic.title, first: filtered[0].title});
    }
  }
  console.log(JSON.stringify({counts, examples}, null, 2));
  process.exit(0);
}

function rank(results, uri) {
  const index = results.findIndex(result => result.uri === uri);
  return index < 0 ? null : index + 1;
}

const results = questions.map(([question, topic]) => {
  const targets = sections.filter(section => section.title === topic);
  assert.equal(targets.length, 1, topic);
  const uri = targets[0].uri;
  const related = matchingBenchmarks(sections, question, true).slice(0, 5);
  const suggested = suggestBenchmarks(sections, question);
  return {question, topic, relatedRank: rank(related, uri), suggestedRank: rank(suggested, uri),
    firstSuggestion: suggested[0]?.title ?? null};
});
console.log(JSON.stringify({topics: sections.length, results}, null, 2));

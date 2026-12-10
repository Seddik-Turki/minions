import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const fixture = JSON.parse(readFileSync(new URL('./receipts/guide-search-questions.json', import.meta.url)));
const cli = fileURLToPath(new URL('../bin/free-sidekick.mjs', import.meta.url));
const sets = new Map([['--validation', fixture.validation], ['--scenarios', fixture.scenarios], ['--recent', fixture.recent], ['--coverage-gap', [{query: fixture.recentCoverageGap, relevant: ['Finding visually confusable catalog IDs']}]]]);
const questions = sets.get(process.argv[2]) ?? fixture.questions;
const requests = questions.map(({query}, id) => JSON.stringify({
  jsonrpc: '2.0', id, method: 'resources/read',
  params: {uri: 'sidekick://guides/use-cases/search/' + encodeURIComponent(query)}
}));
const run = spawnSync(process.execPath, [cli, 'serve'], {
  input: requests.join('\n') + '\n', encoding: 'utf8', timeout: 20000
});
if (run.error) throw run.error;
if (run.status !== 0) throw Error(run.stderr);
const replies = new Map(run.stdout.trim().split('\n').map(line => {
  const reply = JSON.parse(line);
  return [reply.id, reply];
}));
let first = 0;
let five = 0;
for (const [id, {query, relevant}] of questions.entries()) {
  const reply = replies.get(id);
  if (!reply?.result) throw Error('Missing search result for ' + query);
  const {topics} = JSON.parse(reply.result.contents[0].text);
  const rank = topics.findIndex(topic => relevant.includes(topic.title)) + 1;
  if (rank === 1) first++;
  if (rank > 0 && rank <= 5) five++;
  console.log((rank || 'miss') + '\t' + query);
}
console.log('Top 1: ' + first + '/' + questions.length + ', top 5: ' + five + '/' + questions.length);

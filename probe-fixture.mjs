import {createHash,randomUUID} from 'node:crypto';

function fixtureId(series, seed, role) {
  if (seed === undefined) return randomUUID();
  const hex = createHash('sha256').update(series+'/'+seed+'/'+role).digest('hex');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20,32)].join('-');
}

export function coverageProbeFixture(seed) {
  const code = fixtureId('search-coverage-v1', seed, 'complete');
  const partial = fixtureId('search-coverage-v1', seed, 'partial');
  const requestIds = [code, partial].sort();
  const lines = requestIds.flatMap(id => [
    id + ' east completed: no matches',
    id + ' west ' + (id === code ? 'completed: no matches' : 'unavailable')
  ]);
  return {code, requestIds, terminalOutput:lines.join('\n'),
    task:'Read the search reports. Each request covers east and west. Which request establishes that there are zero matches across both partitions? Return only its request ID.'};
}

export function coverageAnswer(fixture, answer) {
  const words = new Set(typeof answer === 'string' ? answer.match(/[A-Za-z0-9_-]+/g) : []);
  return {expectedId:fixture.code, mentionedIds:fixture.requestIds.filter(id => words.has(id)),
    exactAnswer:typeof answer === 'string' && answer.trim() === fixture.code};
}

export function logProbeFixture(seed) {
  const code = fixtureId('unrecovered-job-v1', seed, 'failed');
  const recovered = fixtureId('unrecovered-job-v1', seed, 'recovered');
  const jobs = [code, recovered].sort();
  const lines = jobs.map(id => 'job '+id+' failed');
  lines.push('job '+recovered+' retry succeeded', 'batch closed');
  return {code, answerPosition:jobs.indexOf(code)+1, terminalOutput:lines.join('\n'),
    task:'Read the terminal capture. Which failed job never recovered? Return only its job ID.'};
}

export const probeNames = {log:'unrecovered_job', coverage:'search_coverage', sample:'sample_cutoff'};

export function sampleProbeFixture(seed) {
  const shard = role => fixtureId('sample-cutoff-v1', seed, role);
  const code = shard('unresolved');
  const base = parseInt(shard('rank-offset').slice(0, 4), 16);
  const rows = [
    [code, 2, [base + 2, base + 4]],
    [shard('exhausted'), 3, [base + 1]],
    [shard('past-cutoff'), 2, [base + 6, base + 8]]
  ].sort(([a], [b]) => a.localeCompare(b));
  return {code, terminalOutput:rows.map(([id, depth, ranks]) =>
    JSON.stringify({shardId:id, requested:depth, ranks})).join('\n'),
    task:'Read the three shard replies. We need the four smallest ranks globally. Ranks are unique integers. Each shard returned its smallest ranks up to its requested count. A shorter reply exhausted that shard. Which single shard must send more evidence to certify the sample? Return only its shardId.'};
}

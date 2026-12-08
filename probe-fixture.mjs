import {createHash,randomUUID} from 'node:crypto';

function fixtureId(series, seed, role) {
  if (seed === undefined) return randomUUID();
  const hex = createHash('sha256').update(series+'/'+seed+'/'+role).digest('hex');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20,32)].join('-');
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

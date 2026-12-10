import {createHash, randomUUID} from 'node:crypto';

import {utcTimestamp} from './bin/history.mjs';

export function logFixtureSeed(event, check = 'unrecovered_job') {
  const seed = event.probe?.fixtureSeed;
  if (event.kind === 'answer_review' && event.taskKind === 'terminal' &&
      event.probe?.check === check && typeof seed === 'string' &&
      /^(0|[1-9][0-9]{0,8})$/.test(seed) && ['accepted','incorrect'].includes(event.verdict)) return Number(seed);
}

export function seededLogReviews(history, check = 'unrecovered_job') {
  const seeds = new Map();
  const reviewTimes = new Map();
  for (const event of history) {
    const id = logFixtureSeed(event, check);
    if (id !== undefined) {
      const time = utcTimestamp(event.time);
      // An undated legacy review is ordered by its position in the saved history.
      if (time < reviewTimes.get(id)) continue;
      reviewTimes.set(id, time);
      seeds.set(id, event);
    }
  }
  return seeds;
}

export function seededLogVerdicts(history) {
  return new Map(Array.from(seededLogReviews(history), ([seed, event]) => [seed, event.verdict]));
}

// First four seeds for each answer position in the unrecovered-job-v1 fixture.
const panelSeeds = [0,1,2,3,4,5,7,9];
const positionGroups = [1,2].map(position => ({
  position, seeds: panelSeeds.filter(seed => logProbeFixture(seed).answerPosition === position)
}));

function acceptedBounds(seeds, verdicts) {
  const min = seeds.filter(seed => verdicts.get(seed) === 'accepted').length;
  return {min, max: min + seeds.filter(seed => !verdicts.has(seed)).length};
}

function workerVerdicts(history, worker, cutoff) {
  return seededLogVerdicts(history.filter(row => row.platform === worker.provider && row.model === worker.model &&
    (cutoff === undefined || utcTimestamp(row.time) >= cutoff)));
}

// The plan depends only on the threshold and ordered bounds, shared by all workers.
const qualificationPlans = new Map();

// Each still-unknown binary verdict has equal weight.
function planQualification(bounds, required) {
  if (bounds.some(group => group.max < required)) return {status:'fail', cost:0};
  if (bounds.every(group => group.min >= required)) return {status:'pass', cost:0};
  // At most 4 thresholds x 15 possible bounds for each of the two positions.
  const key = [required, bounds[0].min, bounds[0].max, bounds[1].min, bounds[1].max].join(',');
  const cached = qualificationPlans.get(key);
  if (cached) return cached;
  let cost = Infinity, nextGroup;
  for (const [index, group] of bounds.entries()) {
    if (group.min >= required) continue;
    const pass = bounds.with(index, {min:group.min + 1, max:group.max});
    const miss = bounds.with(index, {min:group.min, max:group.max - 1});
    const successCost = planQualification(pass, required).cost;
    const failureCost = planQualification(miss, required).cost;
    const expected = 1 + (successCost + failureCost) / 2;
    if (expected < cost) { cost = expected; nextGroup = index; }
  }
  const plan = {status:'unresolved', cost, nextGroup};
  qualificationPlans.set(key, plan);
  return plan;
}

function reviewCutoff(since) {
  if (since === undefined) return undefined;
  const cutoff = utcTimestamp(since);
  if (!Number.isFinite(cutoff)) throw Error('Expected --since UTC timestamp YYYY-MM-DDTHH:mm:ss[.sss]Z');
  return cutoff;
}

export function qualifyLogFixtures(history, worker, requiredPerPosition, since) {
  if (!Number.isInteger(requiredPerPosition) || requiredPerPosition < 1 || requiredPerPosition > 4)
    throw Error('Required passes per position must be an integer from 1 through 4');
  const verdicts = workerVerdicts(history, worker, reviewCutoff(since));
  const byAnswerPosition = positionGroups.map(({position, seeds}) => ({
    position, ...acceptedBounds(seeds, verdicts), missingSeeds: seeds.filter(seed => !verdicts.has(seed))
  }));
  // A missing panel seed may still have a legacy or pre-cutoff review.
  const historyDetails = {};
  if (since !== undefined) {
    const allVerdicts = workerVerdicts(history, worker);
    historyDetails.previouslyReviewedMissingSeeds = panelSeeds.filter(seed => !verdicts.has(seed) && allVerdicts.has(seed));
  }
  const {status, nextGroup, cost:expectedAdditionalReviews} = planQualification(byAnswerPosition, requiredPerPosition);
  const nextSeed = byAnswerPosition[nextGroup]?.missingSeeds[0] ?? null;
  // An undecided position can reach its threshold on its very last unreviewed seed.
  const maxAdditionalReviews = status === 'unresolved'
    ? byAnswerPosition.reduce((total, group) => total + (group.min < requiredPerPosition ? group.missingSeeds.length : 0), 0)
    : 0;
  return {...worker, requiredPerPosition, ...(since !== undefined && {since}), ...historyDetails, status, byAnswerPosition,
    nextSeed, expectedAdditionalReviews, maxAdditionalReviews};
}

export function compareLogFixtures(history, left, right, since) {
  const cutoff = reviewCutoff(since);
  const a = workerVerdicts(history, left, cutoff), b = workerVerdicts(history, right, cutoff);
  const seeds = [...new Set([...a.keys(), ...b.keys()])].sort((x,y) => x-y);
  const results = {bothAccepted:[], leftAcceptedOnly:[], rightAcceptedOnly:[], bothIncorrect:[]};
  const unmatched = {left:[], right:[]};
  const byAnswerPosition = [1,2].map(position => ({position, matched:0, leftAccepted:0, rightAccepted:0}));
  for (const seed of seeds) {
    if (!a.has(seed) || !b.has(seed)) {
      unmatched[a.has(seed) ? 'left' : 'right'].push(seed);
      continue;
    }
    const row = byAnswerPosition[logProbeFixture(seed).answerPosition-1];
    row.matched++;
    if (a.get(seed) === 'accepted') row.leftAccepted++;
    if (b.get(seed) === 'accepted') row.rightAccepted++;
    if (a.get(seed) === 'accepted') {
      if (b.get(seed) === 'accepted') results.bothAccepted.push(seed);
      else results.leftAcceptedOnly.push(seed);
    } else if (b.get(seed) === 'accepted') results.rightAcceptedOnly.push(seed);
    else results.bothIncorrect.push(seed);
  }
  const matched = seeds.length - unmatched.left.length - unmatched.right.length;
  const pairedAccuracy = {
    left: matched ? (results.bothAccepted.length + results.leftAcceptedOnly.length) / matched : null,
    right: matched ? (results.bothAccepted.length + results.rightAcceptedOnly.length) / matched : null
  };
  function meanPositionAccuracy(field) {
    if (byAnswerPosition.some(row => row.matched === 0)) return null;
    return byAnswerPosition.reduce((sum, row) => sum + row[field] / row.matched, 0) / byAnswerPosition.length;
  }
  const positionBalancedAccuracy = {
    left: meanPositionAccuracy('leftAccepted'),
    right: meanPositionAccuracy('rightAccepted')
  };
  const missingLeft = panelSeeds.filter(seed => !a.has(seed));
  const missingRight = panelSeeds.filter(seed => !b.has(seed));
  const accepted = {left: acceptedBounds(panelSeeds, a), right: acceptedBounds(panelSeeds, b)};
  const {min:leftMin, max:leftMax} = accepted.left;
  const {min:rightMin, max:rightMax} = accepted.right;
  const panelByPosition = positionGroups.map(({position, seeds}) => ({
    position, seeds: [...seeds], left: acceptedBounds(seeds, a), right: acceptedBounds(seeds, b)
  }));
  const minDifference = leftMin - rightMax, maxDifference = leftMax - rightMin;
  const possibleOutcomes = [];
  if (maxDifference > 0) possibleOutcomes.push('left');
  if (minDifference <= 0 && maxDifference >= 0) possibleOutcomes.push('tie');
  if (minDifference < 0) possibleOutcomes.push('right');
  const balancedPanel = {
    seeds: [...panelSeeds],
    missingLeft,
    missingRight,
    accepted,
    eitherAccepted: {
      min:panelSeeds.filter(seed => a.get(seed) === 'accepted' || b.get(seed) === 'accepted').length,
      max:panelSeeds.filter(seed => a.get(seed) !== 'incorrect' || b.get(seed) !== 'incorrect').length
    },
    byAnswerPosition: panelByPosition,
    leftMinusRightAccepted: {min: minDifference, max: maxDifference},
    possibleOutcomes
  };
  return {left, right, ...(since !== undefined && {since}), matched, pairedAccuracy, positionBalancedAccuracy, byAnswerPosition, results, unmatched, balancedPanel};
}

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

export function logProbeFixture(seed) {
  const code = fixtureId('unrecovered-job-v1', seed, 'failed');
  const recovered = fixtureId('unrecovered-job-v1', seed, 'recovered');
  const jobs = [code, recovered].sort();
  const lines = jobs.map(id => 'job '+id+' failed');
  lines.push('job '+recovered+' retry succeeded', 'batch closed');
  return {code, answerPosition:jobs.indexOf(code)+1, terminalOutput:lines.join('\n'),
    task:'Read the terminal capture. Which failed job never recovered? Return only its job ID.'};
}

import {probeNames} from '../probe-fixture.mjs';
import {discoverOpenRouter} from '../discovery.mjs';
import {historyPath,observations,utcTimestamp} from './history.mjs';

export class InvalidProbeCutoff extends Error {}

export async function openRouterProbePlan(workspace, check, seed, since) {
  const cutoff = since === undefined ? undefined : utcTimestamp(since);
  if (cutoff !== undefined && !Number.isFinite(cutoff)) throw new InvalidProbeCutoff('--since expects UTC YYYY-MM-DDTHH:mm:ss[.sss]Z');
  if (cutoff > Date.now()) throw new InvalidProbeCutoff('--since must be at or before the current time');
  const history = await observations(historyPath(workspace), {strict:true});
  const checks = check === 'auto' ? Object.keys(probeNames) : [check];
  const reviewed = new Map(checks.map(name => [name, new Set()]));
  const lastAttempt = new Map();
  for (const [index, row] of history.entries()) {
    // Earlier dynamic-model reviews stored the exact model ID as their route without a platform.
    const dynamicReview = row.kind === 'answer_review' && row.platform === undefined && row.route === row.model;
    if ((row.platform !== 'openrouter' && !dynamicReview) || row.taskKind !== 'terminal') continue;
    const fresh = cutoff === undefined || utcTimestamp(row.time) >= cutoff;
    if (fresh && row.kind === 'answer_review' && ['accepted','incorrect'].includes(row.verdict)) {
      for (const [name, models] of reviewed) {
        if (!name || (row.probe?.check === probeNames[name] && (seed === undefined || row.probe.fixtureSeed === seed))) {
          models.add(row.model);
        }
      }
    }
    if (!row.kind) lastAttempt.set(row.model, index);
  }
  const inventory = await discoverOpenRouter(undefined, AbortSignal.timeout(20000));
  const eligible = new Set(inventory.models.filter(row => !row.route).map(row => row.model));
  const candidates = [];
  for (const model of eligible) {
    const missing = checks.filter(name => !reviewed.get(name).has(model));
    if (missing.length) candidates.push({model, checks:missing});
  }
  candidates.sort((a,b) => (lastAttempt.get(a.model) ?? -1) - (lastAttempt.get(b.model) ?? -1));
  return {
    status:inventory.lookupErrors.length ? 'partial_inventory' : 'plan',
    fixtureSeed:seed ?? null, ...(since === undefined ? {} : {since}),
    eligibleModels:eligible.size, pendingChecks:candidates.reduce((sum,row) => sum + row.checks.length, 0),
    models:candidates, lookupErrors:inventory.lookupErrors
  };
}

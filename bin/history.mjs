import {readFile} from 'node:fs/promises';

import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function utcTimestamp(value) {
  const time=typeof value==='string' ? Date.parse(value) : NaN;
  const iso=Number.isFinite(time) ? new Date(time).toISOString() : '';
  return iso.length===24 && (value===iso || value===iso.replace('.000Z','Z')) ? time : NaN;
}

export function historyPath(workspace) {
  if(process.env.SIDEKICK_MEMORY) return process.env.SIDEKICK_MEMORY;
  const local=path.join(workspace,'.sidekick','observations.ndjson');
  return existsSync(local)?local:path.join(os.homedir(),'.free-sidekick','observations.ndjson');
}

// Older successful attempts may lack a request count. An explicit zero cannot establish delivery.
export function servedAttempt(event) {
  return !event.kind && !event.error && !event.reason &&
    (event.requests === undefined || (Number.isSafeInteger(event.requests) && event.requests > 0));
}

// Observation error messages can include provider text. Aggregate only recognized reason codes.
const failureCodes = new Set(['worker_error','rate_limited','timeout','request_rejected','tool_calls_failed',
  'upstream_error','model_unavailable','route_cancelled','transient_network','paid_usage_reported',
  'context_too_large','consent_required','quota_exhausted','credentials_rejected','access_denied','text_tool_call']);

const preflightCodes = new Set(['no_routes_configured','capability_mismatch','route_disabled',
  'no_confidential_route','all_models_excluded']);

export function preflightFailureReason(event) {
  if (event.kind !== 'turn_failed' || !preflightCodes.has(event.reasonCode)) return null;
  // The first no-route records predate the explicit zero-attempt counter.
  return event.attemptCount === 0 || (event.attemptCount === undefined && event.reasonCode === 'no_routes_configured')
    ? event.reasonCode : null;
}

const terminalCodes = new Set(['routes_exhausted','route_attempt_limit','time_budget','context_too_large','retry_after_reset']);

export function attemptedTurnFailure(event) {
  return event.kind === 'turn_failed' && Number.isSafeInteger(event.attemptCount) && event.attemptCount > 0 &&
    terminalCodes.has(event.reasonCode);
}

export function attemptFailureReason(event) {
  if (event.kind === 'route_cancelled') return 'route_cancelled';
  if (event.platform === 'groq' && event.reason === 'request_rejected' && event.providerCode === 'tool_use_failed')
    return 'tool_use_failed';
  if (event.reason === 'worker_error' && event.error === 'fetch failed') return 'fetch_failed';
  return failureCodes.has(event.reason) ? event.reason : 'unclassified';
}

// Build a fresh object so extra properties from a stored receipt cannot enter feedback.
export function toolRejectionEvidence(event) {
  if (!event || attemptFailureReason(event)!=='tool_use_failed') return {};
  const tools=event.failedRequestTools;
  const valid=Number.isSafeInteger(tools?.definitions) && tools.definitions>=0 &&
    ['omitted','none','required'].includes(tools.choice);
  return {reason:'tool_use_failed',
    ...(Number.isSafeInteger(event.failedRound) && event.failedRound>0 && {failedRound:event.failedRound}),
    ...(valid && {failedRequestTools:{definitions:tools.definitions,choice:tools.choice}})};
}

export const currentSession = () => process.env.MINIONS_SESSION_ID || process.env.CLAUDE_CODE_SESSION_ID || process.env.CODEX_THREAD_ID || null;

// Read-time freshness for a stored rate-limit observation: each window with a valid resetAt
// gains resetPassed (reset time reached at `now`). Returns a copy; stored values, counts and
// windows without a valid reset time are left as they are. No refill is inferred.
export function annotateQuotaFreshness(limits, now = Date.now()) {
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) return limits;
  const snapshot = {...limits};
  for (const window of ['requestsPerDay', 'tokensPerMinute']) {
    const value = limits[window];
    if (!value || typeof value !== 'object') continue;
    const reset = Date.parse(value.resetAt);
    if (Number.isFinite(reset)) snapshot[window] = {...value, resetPassed: reset <= now};
  }
  return snapshot;
}

export async function observations(memory, {strict=false}={}) {
  try { return (await readFile(memory,'utf8')).trim().split('\n').flatMap(line => {
    try {
      const event=JSON.parse(line);
      return event && typeof event==='object' && !Array.isArray(event) ? [event] : [];
    } catch { return []; }
  }); } catch (e) {
    // History only tunes ranking; an unreadable file must not take every tool down.
    if (strict && e.code !== 'ENOENT') throw e;
    if (e.code !== 'ENOENT') process.stderr.write(`free-sidekick: routing history unreadable (${e.code ?? e.message}); continuing without it\n`);
    return [];
  }
}

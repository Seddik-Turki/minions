import {readFile} from 'node:fs/promises';

// Older successful attempts may lack a request count. An explicit zero cannot establish delivery.
export function servedAttempt(event) {
  return !event.kind && !event.error && !event.reason &&
    (event.requests === undefined || (Number.isSafeInteger(event.requests) && event.requests > 0));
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

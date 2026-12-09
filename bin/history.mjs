import {existsSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {appendFile, mkdir, readFile} from 'node:fs/promises';

export function historyPath(workspace) {
  if(process.env.SIDEKICK_MEMORY) return process.env.SIDEKICK_MEMORY;
  const local=path.join(workspace,'.sidekick','observations.ndjson');
  return existsSync(local)?local:path.join(os.homedir(),'.free-sidekick','observations.ndjson');
}

export function utcTimestamp(value) {
  const time=typeof value==='string' ? Date.parse(value) : NaN;
  const iso=Number.isFinite(time) ? new Date(time).toISOString() : '';
  return iso.length===24 && (value===iso || value===iso.replace('.000Z','Z')) ? time : NaN;
}

export class InvalidProbeCutoff extends Error {}

export function probeReviewCutoff(since, field='--since') {
  const cutoff = since === undefined ? undefined : utcTimestamp(since);
  if (cutoff !== undefined && !Number.isFinite(cutoff)) throw new InvalidProbeCutoff(field+' expects UTC YYYY-MM-DDTHH:mm:ss[.sss]Z');
  if (cutoff > Date.now()) throw new InvalidProbeCutoff(field+' must be at or before the current time');
  return cutoff;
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

export async function appendObservation(memory, fields) {
  await mkdir(path.dirname(memory), {recursive:true});
  await appendFile(memory, JSON.stringify({time:new Date().toISOString(), sessionId:currentSession(), ...fields})+'\n');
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

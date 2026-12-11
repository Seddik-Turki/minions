import {appendFile, readFile} from 'node:fs/promises';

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


export async function reviewRecordedAnswer(memory, {delegationId, turn, verdict}) {
  if (typeof delegationId !== 'string' || !delegationId || !Number.isSafeInteger(turn) || turn < 1 ||
      !['accepted','incorrect'].includes(verdict)) throw Error('Expected a delegation ID, a positive turn and an accepted or incorrect verdict');
  const history = (await observations(memory,{strict:true})).filter(e => e.delegationId === delegationId && (e.turn ?? 1) === turn);
  const receipt = history.findLast(e => !e.kind && !e.error && e.requests > 0 && e.taskKind &&
    typeof e.route === 'string' && e.route && typeof e.model === 'string' && e.model);
  if (!receipt) throw Error('No completed worker receipt for this delegation and turn');
  const taskKind = receipt.tools?.includes('propose_line_edit') ? 'edit' : receipt.taskKind;
  const previous = history.findLast(e => e.kind === 'answer_review');
  if (previous?.verdict !== verdict) {
    const event = {time:new Date().toISOString(),sessionId:currentSession(),route:receipt.route,model:receipt.model,
      kind:'answer_review',delegationId,turn,taskKind,verdict};
    await appendFile(memory,JSON.stringify(event)+'\n');
  }
  return {delegationId,turn,model:receipt.model,taskKind,verdict};
}

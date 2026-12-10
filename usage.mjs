import {readFile} from 'node:fs/promises';
import {historyPath, currentSession, observations, servedAttempt, attemptFailureReason, preflightFailureReason, attemptedTurnFailure} from './bin/history.mjs';
import {captureUsage} from './bin/capture-output.mjs';

const ESTIMATED_BYTES_PER_TOKEN = 4;
const profileProviders=new Map();
for(const route of JSON.parse(await readFile(new URL('./routes.json',import.meta.url),'utf8'))) {
  const key=JSON.stringify([route.profile,route.model]);
  const prior=profileProviders.get(key);
  profileProviders.set(key,prior===undefined || prior===route.platform ? route.platform : 'unknown');
}

const preflightFields = new Map([
  ['no_routes_configured','noRoutesConfiguredTurns'],
  ['capability_mismatch','capabilityMismatchTurns'], ['route_disabled','disabledRouteTurns'],
  ['no_confidential_route','noConfidentialRouteTurns'], ['all_models_excluded','allModelsExcludedTurns']
]);
const count = n => Number.isSafeInteger(n) && n >= 0;

function tokenTotals() {
  return {attempts:0, workerInputTokens:0, workerOutputTokens:0, attemptsWithInputTokens:0,
    attemptsWithOutputTokens:0, attemptsWithIncompleteUsage:0};
}

function httpAttemptCounts() {
  return {reportedTotal:null, reportingAttempts:0, attemptsWithZero:0};
}

function reviewCounts() {
  return {accepted:0, incorrect:0, withoutReviewInPeriod:0};
}

function summarize(events, captures, price) {
  const turns = new Map(), models = new Map();
  const unsuccessfulAttemptsPerTurn = new Map(), turnFailureReasons = new Map();
  const failedProviders = new Map(), crossProviderRecoveries = new Set();
  const reviews = new Map(), servingModels = new Map();
  const measured = {delegations:0, completed:0, completedWithUnsuccessfulAttempts:0, completedAfterOtherProviderFailed:0, failed:0, failedTurnsWithoutKnownReason:0, cancelled:0, unknownOutcome:0,
    answerReviews:reviewCounts(), crossProviderRecoveryReviews:reviewCounts(),
    ...tokenTotals(), inferenceHttpAttempts:httpAttemptCounts(), unsuccessfulAttempts:tokenTotals(), unsuccessfulReasons:{},
    unsuccessfulAttemptsByTurnOutcome:{completed:0,failed:0,cancelled:0,unknownOutcome:0},
    openRouterReportedCostCredits:null, openRouterResponsesWithCost:0,
    openCodeReportedCostUsd:null, openCodeAttemptsWithoutCost:0, captures:captures.length, captureOriginalBytes:0,
    captureReplacementBytes:0, captureBytesRemoved:0, models:[]};
  for (const e of events) {
    if (e.kind === 'answer_review' && e.delegationId && Number.isSafeInteger(e.turn) && e.turn > 0 &&
        ['accepted','incorrect'].includes(e.verdict)) {
      if (!reviews.has(e.delegationId)) reviews.set(e.delegationId,new Map());
      reviews.get(e.delegationId).set(e.turn,e.verdict);
      continue;
    }
    if (!e.delegationId || (e.kind && !['route_cancelled','route_start','turn_failed'].includes(e.kind))) continue;
    const key = JSON.stringify([e.delegationId,e.turn ?? 1]);
    if (!turns.has(key)) turns.set(key,'unknownOutcome');
    if (e.kind === 'turn_failed') {
      turns.set(key,'failed');
      const reason = preflightFailureReason(e) ?? (attemptedTurnFailure(e) ? e.reasonCode : null);
      if (reason) turnFailureReasons.set(key,reason);
      else turnFailureReasons.delete(key);
      continue;
    }
    if (e.kind === 'route_start') continue;
    const served=servedAttempt(e);
    if (e.kind === 'route_cancelled') turns.set(key,'cancelled');
    else if (served) turns.set(key,'completed');
    const provider = e.platform ?? profileProviders.get(JSON.stringify([e.route,e.model])) ?? 'unknown';
    const model = e.model ?? 'unknown';
    if (served) crossProviderRecoveries.delete(key);
    if (!e.kind && typeof provider==='string' && provider && provider!=='unknown') {
      if (e.error || e.reason) {
        if (!failedProviders.has(key)) failedProviders.set(key,new Set());
        failedProviders.get(key).add(provider);
      } else if (served && [...(failedProviders.get(key) ?? [])].some(previous=>previous!==provider)) {
        crossProviderRecoveries.add(key);
      }
    }
    const modelKey = JSON.stringify([provider,model]);
    if (!models.has(modelKey)) models.set(modelKey,{provider,model,...tokenTotals(),inferenceHttpAttempts:httpAttemptCounts(),unsuccessfulAttempts:tokenTotals(),unsuccessfulReasons:{},answerReviews:reviewCounts()});
    const modelRow = models.get(modelKey);
    if (served) servingModels.set(key,modelRow);
    if (count(e.httpAttempts)) {
      for (const row of [measured,modelRow]) {
        const http = row.inferenceHttpAttempts;
        http.reportedTotal = (http.reportedTotal ?? 0) + e.httpAttempts;
        http.reportingAttempts++;
        if (e.httpAttempts === 0) http.attemptsWithZero++;
      }
    }
    // Older receipts could mark a failed HTTP round complete after recording only earlier responses.
    const invalidCounters = (e.requests !== undefined && !count(e.requests)) ||
      (e.httpAttempts !== undefined && !count(e.httpAttempts));
    const uncertainZero = invalidCounters || (e.requests === 0 && e.httpAttempts > 0) || e.kind === 'route_cancelled';
    const hasInput = e.inputTokensReported !== false && count(e.inputTokens) &&
      !(uncertainZero && e.inputTokens === 0 && e.inputTokensReported !== true);
    const hasOutput = e.outputTokensReported !== false && count(e.outputTokens) &&
      !(uncertainZero && e.outputTokens === 0 && e.outputTokensReported !== true);
    const incomplete = invalidCounters || e.usageComplete !== true || !hasInput || !hasOutput ||
      (count(e.httpAttempts) && count(e.requests) && e.httpAttempts > e.requests);
    const totals = [measured,modelRow];
    if (e.error || e.reason || e.kind === 'route_cancelled') {
      unsuccessfulAttemptsPerTurn.set(key,(unsuccessfulAttemptsPerTurn.get(key) ?? 0)+1);
      const reason = attemptFailureReason(e);
      for (const row of [measured,modelRow]) {
        if (reason === 'tool_use_failed') {
          const rounds = row.toolUseFailureRounds ??= {first:0,later:0,unknown:0};
          if (!Number.isSafeInteger(e.failedRound) || e.failedRound<1) rounds.unknown++;
          else if (e.failedRound===1) rounds.first++;
          else rounds.later++;
        }
        row.unsuccessfulReasons[reason] = (row.unsuccessfulReasons[reason] ?? 0) + 1;
      }
      totals.push(measured.unsuccessfulAttempts, modelRow.unsuccessfulAttempts);
    }
    for (const row of totals) {
      row.attempts++;
      if (hasInput) { row.workerInputTokens += e.inputTokens; row.attemptsWithInputTokens++; }
      if (hasOutput) { row.workerOutputTokens += e.outputTokens; row.attemptsWithOutputTokens++; }
      if (incomplete) row.attemptsWithIncompleteUsage++;
    }
    const mismatch = e.mismatchedResponseUsage;
    if (provider === 'openrouter' && e.modelReceiptMismatch && mismatch) {
      const extra = measured.openRouterMismatchedUsage ??= {responses:0,inputTokens:null,outputTokens:null};
      extra.responses++;
      for (const field of ['inputTokens','outputTokens']) {
        if (count(mismatch[field])) extra[field] = (extra[field] ?? 0) + mismatch[field];
      }
    }
    if (provider === 'openrouter' && count(e.openRouterResponsesWithCost) && e.openRouterResponsesWithCost > 0 &&
        Number.isFinite(e.openRouterReportedCostCredits) && e.openRouterReportedCostCredits >= 0) {
      measured.openRouterReportedCostCredits = (measured.openRouterReportedCostCredits ?? 0) + e.openRouterReportedCostCredits;
      measured.openRouterResponsesWithCost += e.openRouterResponsesWithCost;
    }
    if (provider === 'opencode') {
      for (const direction of ['read','write']) {
        const entry=e.openCodeCache?.[direction];
        if (!count(entry?.tokens) || !count(entry.reportedSteps) || entry.reportedSteps===0) continue;
        measured.openCodeCache ??= {};
        const subtotal=measured.openCodeCache[direction] ??= {tokens:0,reportedSteps:0,reportingAttempts:0};
        subtotal.tokens+=entry.tokens;
        subtotal.reportedSteps+=entry.reportedSteps;
        subtotal.reportingAttempts++;
      }
      if (Number.isFinite(e.openCodeReportedCost) && e.openCodeReportedCost >= 0)
        measured.openCodeReportedCostUsd = (measured.openCodeReportedCostUsd ?? 0) + e.openCodeReportedCost;
      else measured.openCodeAttemptsWithoutCost++;
    }
  }
  const pairs = {acceptedAfterIncorrect:0,incorrectAfterIncorrect:0};
  const completedPairs = {...pairs};
  for (const [id,verdicts] of reviews) {
    for (const [turn,verdict] of verdicts) {
      if (verdicts.get(turn - 1) !== 'incorrect') continue;
      const field = verdict === 'accepted' ? 'acceptedAfterIncorrect' : 'incorrectAfterIncorrect';
      pairs[field]++;
      if (turns.get(JSON.stringify([id,turn - 1])) === 'completed' &&
          turns.get(JSON.stringify([id,turn])) === 'completed') completedPairs[field]++;
    }
  }
  measured.reviewedFollowUps = pairs;
  measured.reviewedFollowUpsWithBothCompletions = completedPairs;
  measured.delegations = turns.size;
  for (const [key,reason] of turnFailureReasons) {
    if (turns.get(key) !== 'failed') continue;
    const field=preflightFields.get(reason);
    if (field) measured[field] = (measured[field] ?? 0) + 1;
    else {
      const counts=measured.attemptedTurnFailureReasons ??= {};
      counts[reason]=(counts[reason] ?? 0)+1;
    }
  }
  measured.turnsWithUnsuccessfulAttempts = unsuccessfulAttemptsPerTurn.size;
  for (const [key,outcome] of turns) {
    measured[outcome]++;
    const unsuccessfulCount = unsuccessfulAttemptsPerTurn.get(key) ?? 0;
    measured.unsuccessfulAttemptsByTurnOutcome[outcome] += unsuccessfulCount;
    if(outcome==='failed' && !turnFailureReasons.has(key))
      measured.failedTurnsWithoutKnownReason++;
    if (outcome !== 'completed') continue;
    const [id, turn] = JSON.parse(key);
    const verdict = reviews.get(id)?.get(turn) ?? 'withoutReviewInPeriod';
    measured.answerReviews[verdict]++;
    servingModels.get(key).answerReviews[verdict]++;
    if (unsuccessfulCount) measured.completedWithUnsuccessfulAttempts++;
    if (crossProviderRecoveries.has(key)) {
      const winner=servingModels.get(key);
      winner.completedAfterOtherProviderFailed=(winner.completedAfterOtherProviderFailed ?? 0)+1;
      winner.crossProviderRecoveryReviews??=reviewCounts();
      winner.crossProviderRecoveryReviews[verdict]++;
      measured.completedAfterOtherProviderFailed++;
      measured.crossProviderRecoveryReviews[verdict]++;
    }
  }
  measured.models = [...models.values()].sort((a,b)=>b.attempts-a.attempts || a.model.localeCompare(b.model));
  for (const c of captures) {
    measured.captureOriginalBytes += c.originalBytes;
    measured.captureReplacementBytes += c.replacementBytes;
  }
  measured.captureBytesRemoved = measured.captureOriginalBytes - measured.captureReplacementBytes;
  const tokens = captures.length ? Math.round(measured.captureBytesRemoved / ESTIMATED_BYTES_PER_TOKEN) : null;
  return {measured, estimated:{parentInputTokensEquivalent:tokens,
    parentInputCostEquivalentUsd:price === null || tokens === null ? null : tokens * price / 1e6}};
}

export function usageSummary(options) {
  return readSummary(options,true);
}

export async function readAnswerReviews(options) {
  const report=await readSummary({...options,selectedOnly:true},false);
  const period=report.defaultPeriod;
  const measured=report.periods[period]?.measured;
  return {period,completed:measured?.completed ?? null,answerReviews:measured?.answerReviews ?? null};
}

export async function readFailureReasons(options) {
  const report=await readSummary({...options,selectedOnly:true},false);
  const period=report.defaultPeriod;
  return {period,unsuccessfulReasons:report.periods[period]?.measured.unsuccessfulReasons ?? null};
}

export async function readProviderModelUsage(provider,options) {
  const report=await readSummary({...options,selectedOnly:true},false);
  return providerModelUsage(report,provider);
}

async function readSummary({workspace=process.env.SIDEKICK_ROOT || process.cwd(),memory=historyPath(workspace),
  sessionId=currentSession(),since='7d',now=Date.now(),selectedOnly=false}={},includeCaptures) {
  const midnight = new Date(now);
  midnight.setHours(0,0,0,0);
  const starts = {session:0,today:+midnight,'7d':now-7*86400000,'30d':now-30*86400000,all:0};
  if (!Object.hasOwn(starts,since)) throw Error('Expected session, today, 7d, 30d, or all');
  const [events,captures] = await Promise.all([observations(memory,{strict:true}),includeCaptures ? captureUsage(workspace) : []]);
  const rate = process.env.MINIONS_PARENT_INPUT_USD_PER_MILLION?.trim();
  const price = rate && Number.isFinite(Number(rate)) && Number(rate)>=0 ? Number(rate) : null;
  const periods = {};
  for (const [period,start] of Object.entries(starts)) {
    if (selectedOnly && period !== since) continue;
    const include = e => Date.parse(e.time)>=start && Date.parse(e.time)<=now && (period!=='session' || e.sessionId===sessionId);
    periods[period] = period==='session' && !sessionId ? null : summarize(events.filter(include),captures.filter(include),price);
  }
  return {schemaVersion:1,defaultPeriod:since,periods};
}

export function providerModelUsage(report,provider) {
  if(typeof provider!=='string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(provider)) throw Error('Expected a provider ID');
  const period=report.defaultPeriod;
  const models=report.periods[period]?.measured.models.filter(row=>row.provider===provider) ?? null;
  return {period,provider,models};
}

export function formatUsage(report) {
  const period = report.periods[report.defaultPeriod];
  if (!period) return 'Minions usage · session attribution unavailable';
  const {measured:m,estimated:e} = period;
  const captureExpanded = m.captureBytesRemoved < 0;
  const byteDirection = captureExpanded ? 'added' : 'removed';
  const pairs = m.reviewedFollowUps;
  const pairCount = pairs ? pairs.acceptedAfterIncorrect + pairs.incorrectAfterIncorrect : 0;
  if (!m.delegations && !m.captures && !pairCount) return `Minions usage · ${report.defaultPeriod} · no recorded activity`;
  const input = row => row.attempts && row.attemptsWithInputTokens === 0 ? 'unknown' : row.workerInputTokens;
  const output = row => row.attempts && row.attemptsWithOutputTokens === 0 ? 'unknown' : row.workerOutputTokens;
  const coverage = row => row.attemptsWithInputTokens < row.attempts || row.attemptsWithOutputTokens < row.attempts
    ? `input on ${row.attemptsWithInputTokens}/${row.attempts} attempts, output on ${row.attemptsWithOutputTokens}/${row.attempts} attempts` : '';
  const unsuccessful = m.unsuccessfulAttempts;
  const byOutcome = m.unsuccessfulAttemptsByTurnOutcome;
  const reasons = Object.entries(m.unsuccessfulReasons ?? {}).sort(([a,x],[b,y])=>y-x || a.localeCompare(b));
  const namedReasons = reasons.length <= 4 ? reasons : reasons.slice(0,3);
  const reasonLabels = namedReasons.map(([reason,n])=>reason+' '+n);
  const remainingReasons = reasons.slice(namedReasons.length);
  if (remainingReasons.length) {
    const attempts = remainingReasons.reduce((sum,[,n])=>sum+n,0);
    reasonLabels.push(`other ${attempts} across ${remainingReasons.length} reasons`);
  }
  const totalCoverage = coverage(m);
  const unsuccessfulCoverage = unsuccessful && coverage(unsuccessful);
  const openCodeAttempts = m.models.reduce((total, model) => total + (model.provider === 'opencode' ? model.attempts : 0), 0);
  const reported = openCodeAttempts - m.openCodeAttemptsWithoutCost;
  const costLine = openCodeAttempts
    ? `OpenCode reported cost subtotal (USD): ${m.openCodeReportedCostUsd ?? 'unknown'} (${reported} of ${openCodeAttempts} OpenCode attempts reported cost, ${m.attempts} worker attempts overall)`
    : 'OpenCode reported cost: no OpenCode attempts in this period';
  const lines = [`Minions usage · ${report.defaultPeriod}`,
    `${m.delegations} delegation turns in configured worker history · ${m.attempts} attempts · ${m.completed} completed · ${m.failed} failed · ${m.cancelled} cancelled · ${m.unknownOutcome} without a recorded outcome`,
    ...(m.inferenceHttpAttempts?.reportingAttempts ? [
      `Inference HTTP attempts recorded: ${m.inferenceHttpAttempts.reportedTotal} across ${m.inferenceHttpAttempts.reportingAttempts}/${m.attempts} worker attempts with counters (${m.inferenceHttpAttempts.attemptsWithZero} recorded zero)`
    ] : []),
    ...(m.attemptedTurnFailureReasons ? ['Recorded stop reasons after route attempts: '+
      Object.entries(m.attemptedTurnFailureReasons).sort(([a,x],[b,y])=>y-x || a.localeCompare(b))
        .map(([reason,total])=>reason+' '+total).join(', ')] : []),
    ...(m.toolUseFailureRounds ? [`Groq tool-call rejections by model round: ${m.toolUseFailureRounds.first} first, ${m.toolUseFailureRounds.later} later, ${m.toolUseFailureRounds.unknown} unknown`] : []),
    ...(m.failedTurnsWithoutKnownReason ? [`Failed turns without a recognized final reason: ${m.failedTurnsWithoutKnownReason}`] : []),
    ...(m.disabledRouteTurns ? [`Turns with the selected route disabled: ${m.disabledRouteTurns}. Check that route in the roster.`] : []),
    ...(m.noConfidentialRouteTurns ? [`Turns with no eligible confidential route: ${m.noConfidentialRouteTurns}. Select a worker that meets the data policy.`] : []),
    ...(m.allModelsExcludedTurns ? [`Turns that excluded every enabled model: ${m.allModelsExcludedTurns}. Review the assignment's model exclusions.`] : []),
    ...(m.capabilityMismatchTurns ? [`Turns with no eligible worker for the required capabilities: ${m.capabilityMismatchTurns}. Check the worker roster before retrying.`] : []),
    ...(m.noRoutesConfiguredTurns ? [`Turns with no free route configured: ${m.noRoutesConfiguredTurns}. Run free-sidekick connect to set up a worker.`] : []),
    ...(m.completed && m.answerReviews ? [
      `Reviews in period: ${m.answerReviews.accepted + m.answerReviews.incorrect}/${m.completed} completed turns reviewed · ${m.answerReviews.accepted} accepted · ${m.answerReviews.incorrect} incorrect · ${m.answerReviews.withoutReviewInPeriod} unreviewed`
    ] : []),
    ...(pairCount ? [`Consecutive turns reviewed in this period after an incorrect answer: ${pairs.acceptedAfterIncorrect} accepted, ${pairs.incorrectAfterIncorrect} incorrect`] : []),
    ...(pairCount && m.reviewedFollowUpsWithBothCompletions ? [
      `  Both turns recorded as completed in period: ${m.reviewedFollowUpsWithBothCompletions.acceptedAfterIncorrect} accepted, ${m.reviewedFollowUpsWithBothCompletions.incorrectAfterIncorrect} incorrect`
    ] : []),
    ...(m.completedWithUnsuccessfulAttempts ? [`Completed turns with an unsuccessful attempt in this period: ${m.completedWithUnsuccessfulAttempts} of ${m.completed}`] : []),
    ...(m.completedAfterOtherProviderFailed ? [`Turns completed on a different provider after a recorded failure: ${m.completedAfterOtherProviderFailed}`,
      `  Reviews of those turns: ${m.crossProviderRecoveryReviews.accepted} accepted, ${m.crossProviderRecoveryReviews.incorrect} incorrect, ${m.crossProviderRecoveryReviews.withoutReviewInPeriod} without a review in this period`] : []),
    `Worker tokens reported: ${input(m)} input / ${output(m)} output (${m.attemptsWithIncompleteUsage} attempts with incomplete usage)`,
    ...(totalCoverage ? ['Token reporting coverage: '+totalCoverage] : []),
    ...(unsuccessful?.attempts ? [`Of those tokens, unsuccessful attempts reported ${input(unsuccessful)} input / ${output(unsuccessful)} output (${unsuccessful.attempts} attempts, ${unsuccessful.attemptsWithIncompleteUsage} with incomplete usage)`] : []),
    ...(unsuccessful?.attempts && byOutcome ? [`Unsuccessful attempts by turn outcome in this period: ${byOutcome.completed} on completed turns, ${byOutcome.failed} on failed turns, ${byOutcome.cancelled} on cancelled turns, ${byOutcome.unknownOutcome} without a recorded outcome`] : []),
    ...(reasonLabels.length ? ['Unsuccessful attempts by reason: '+reasonLabels.join(', ')+(m.turnsWithUnsuccessfulAttempts === undefined ? '' : ` (across ${m.turnsWithUnsuccessfulAttempts} delegation turns)`)] : []),
    ...(remainingReasons.length ? [`Full reason counts: sidekick://usage/reasons/${report.defaultPeriod}`] : []),
    ...(unsuccessfulCoverage && unsuccessful.attempts < m.attempts
      ? ['Unsuccessful attempt token coverage: '+unsuccessfulCoverage] : []),
    ...(m.openRouterMismatchedUsage ? [
      `Additional tokens reported by OpenRouter on model mismatches: ${m.openRouterMismatchedUsage.inputTokens ?? 'unknown'} input / ${m.openRouterMismatchedUsage.outputTokens ?? 'unknown'} output (${m.openRouterMismatchedUsage.responses} responses)`
    ] : []),
    costLine,
    ...(openCodeAttempts ? ['OpenCode cache tokens reported: '+['read','write'].map(direction=>{
      const subtotal=m.openCodeCache?.[direction];
      return subtotal ? `${direction} ${subtotal.tokens} (${subtotal.reportedSteps} steps across ${subtotal.reportingAttempts}/${openCodeAttempts} attempts)`
        : direction+' unknown';
    }).join(' / ')] : []),
    ...(m.models.some(row => row.provider === 'openrouter')
      ? [`OpenRouter reported cost subtotal (credits): ${m.openRouterReportedCostCredits ?? 'unknown'} (${m.openRouterResponsesWithCost} responses reported cost)`] : []),
    `Capture payload bytes ${byteDirection}: ${Math.abs(m.captureBytesRemoved)} across ${m.captures} measured captures in this workspace`];
  const displayed = m.models.slice(0, 5).map(model => ({...model, label: model.provider + '/' + model.model}));
  const remaining = m.models.slice(5);
  if (remaining.length) {
    lines.push('Five models with the most attempts');
    const subtotal = {label: 'Other models (' + remaining.length + ')', ...tokenTotals()};
    if (remaining.every(model => model.unsuccessfulAttempts)) subtotal.unsuccessfulAttempts = tokenTotals();
    for (const field of Object.keys(tokenTotals())) {
      for (const model of remaining) {
        subtotal[field] += model[field];
        if (subtotal.unsuccessfulAttempts) subtotal.unsuccessfulAttempts[field] += model.unsuccessfulAttempts[field];
      }
    }
    if (remaining.every(model => model.answerReviews)) {
      subtotal.answerReviews = reviewCounts();
      for (const field of Object.keys(subtotal.answerReviews)) {
        for (const model of remaining) subtotal.answerReviews[field] += model.answerReviews[field];
      }
    }
    subtotal.completedAfterOtherProviderFailed=remaining.reduce((n,model)=>n+(model.completedAfterOtherProviderFailed ?? 0),0);
    const recoveredModels=remaining.filter(model=>model.completedAfterOtherProviderFailed);
    if(recoveredModels.length && recoveredModels.every(model=>model.crossProviderRecoveryReviews)) {
      subtotal.crossProviderRecoveryReviews=reviewCounts();
      for(const model of recoveredModels) {
        for(const field of Object.keys(subtotal.crossProviderRecoveryReviews)) {
          subtotal.crossProviderRecoveryReviews[field]+=model.crossProviderRecoveryReviews[field];
        }
      }
    }
    displayed.push(subtotal);
  }
  for (const model of displayed) {
    const partial = model.attemptsWithIncompleteUsage;
    const coverage = partial ? ` · usage incomplete on ${partial}/${model.attempts}` : '';
    const failed = model.unsuccessfulAttempts;
    const breakdown = failed?.attempts
      ? ` · unsuccessful: ${failed.attempts} (${input(failed)} in / ${output(failed)} out reported)` : '';
    const reviews = model.answerReviews;
    const outcomes = reviews && Object.values(reviews).some(Boolean)
      ? ` · served answers: ${reviews.accepted} accepted, ${reviews.incorrect} incorrect, ${reviews.withoutReviewInPeriod} unreviewed in period` : '';
    const recoveryReviews=model.crossProviderRecoveryReviews;
    const recoveryQuality=recoveryReviews
      ? ` (${recoveryReviews.accepted} accepted, ${recoveryReviews.incorrect} incorrect, ${recoveryReviews.withoutReviewInPeriod} unreviewed in period)` : '';
    const recovered=model.completedAfterOtherProviderFailed ? ` · served after another provider failed: ${model.completedAfterOtherProviderFailed}${recoveryQuality}` : '';
    lines.push(`${model.label} · ${model.attempts} ${model.attempts === 1 ? 'attempt' : 'attempts'} · ${input(model)} in / ${output(model)} out${coverage}${breakdown}${outcomes}${recovered}`);
  }
  lines.push(m.captures
    ? `Estimated parent input equivalent: ${Math.abs(e.parentInputTokensEquivalent)} tokens (capture bytes ${byteDirection} / ${ESTIMATED_BYTES_PER_TOKEN} bytes per token)`
    : 'Estimated parent input equivalent: no measured captures in this workspace for this period.');
  lines.push('Net token savings require a comparison run of the same task. The build-log example is available with demo --build-log-pilot.');
  if (m.captures && e.parentInputCostEquivalentUsd !== null) lines.push(`Estimated ${captureExpanded ? 'additional input' : 'input'} cost equivalent: USD ${Math.abs(e.parentInputCostEquivalentUsd)} (capture estimate at your configured parent input price)`);
  return lines.join('\n');
}

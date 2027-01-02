// Deterministic offline simulation of context growth across a long coding session.
// Implements the proposed controlled comparison in bench/LONG-SESSION.md without calling any LLM.
// Measures raw bytes/token-equivalents entering parent context, cumulative resent tokens across
// subsequent steps, and estimated compactions at a fixed context window threshold.
import { pathToFileURL } from 'node:url';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS = ['test-suite', 'build-log', 'ci-matrix', 'stack-trace'];

function generateStep(index, rand) {
  const kind = KINDS[index % KINDS.length];
  const linesCount = 600 + Math.floor(rand() * 1400); // ~35-140 KB per step
  const failLine = Math.max(10, Math.floor(linesCount * (0.55 + rand() * 0.4)));
  const code = `ERR_${String(index + 1).padStart(2, '0')}_${Math.floor(rand() * 0xffff).toString(16).padStart(4, '0')}`;
  const file = `artifacts/step-${String(index + 1).padStart(2, '0')}-${kind}.log`;
  const lines = [];
  for (let i = 1; i <= linesCount; i++) {
    if (i === failLine) {
      lines.push(`[${kind}] ERROR code=${code} step=${index + 1} unexpected status=503 at worker/pool.mjs:${40 + index}`);
    } else if (i % 50 === 0) {
      lines.push(`[${kind}] WARN cache retry recovered attempt=1 latency_ms=${120 + (i % 40)}`);
    } else {
      lines.push(`[${kind}] INFO frame=${String(i).padStart(4, '0')} ok=true subsystem=runner-alpha shard=${i % 4}`);
    }
  }
  const raw = lines.join('\n') + '\n';
  const expected = { file, line: failLine, code };
  const receipt = JSON.stringify({
    status: 'completed',
    served: { provider: 'simulated', model: 'worker-sim' },
    answer: `First unrecovered error in ${file}:${failLine} is ${code} (status=503 at worker/pool.mjs:${40 + index}).`,
    sourceLines: [{ file, line: failLine, text: lines[failLine - 1] }],
    attemptCount: 1
  });
  return { step: index + 1, kind, file, raw, rawBytes: Buffer.byteLength(raw), receipt, receiptBytes: Buffer.byteLength(receipt), expected };
}

export function simulateLongSession({ steps = 40, windowTokens = 200000, compactToTokens = 24000, baseContextTokens = 18000, seed = 20270102 } = {}) {
  if (!Number.isSafeInteger(steps) || steps < 1 || steps > 200) throw Error('steps must be an integer from 1 to 200');
  if (!Number.isSafeInteger(windowTokens) || windowTokens < 10000) throw Error('windowTokens must be >= 10000');
  const rand = mulberry32(seed);
  const generated = Array.from({ length: steps }, (_, i) => generateStep(i, rand));

  function runArm(mode) {
    let contextTokens = baseContextTokens;
    let cumulativeResentTokens = 0;
    let totalOutputBytes = 0;
    let largeDumps = 0;
    let compactions = 0;
    let exactMatches = 0;
    for (const s of generated) {
      const payload = mode === 'direct' ? s.raw : s.receipt;
      const bytes = mode === 'direct' ? s.rawBytes : s.receiptBytes;
      const addedTokens = Math.ceil(bytes / 4);
      totalOutputBytes += bytes;
      if (bytes > 20000) largeDumps++;
      // Verify deterministic extraction finds the exact injected marker.
      if (payload.includes(s.expected.code) && (mode === 'direct' || payload.includes(`${s.expected.file}:${s.expected.line}`))) {
        exactMatches++;
      }
      contextTokens += addedTokens;
      while (contextTokens > windowTokens) {
        compactions++;
        contextTokens = compactToTokens + Math.min(addedTokens, Math.floor(windowTokens * 0.25));
      }
      cumulativeResentTokens += contextTokens;
    }
    return {
      mode,
      totalOutputBytes,
      avgOutputBytesPerStep: Math.round(totalOutputBytes / steps),
      largeDumpsOver20KB: largeDumps,
      estimatedCompactions: compactions,
      cumulativeResentTokens,
      exactMatches,
      steps
    };
  }

  const direct = runArm('direct');
  const minions = runArm('minions');
  return {
    simulation: true,
    billingMeasured: false,
    note: 'Deterministic context-growth simulation (4 bytes/token estimate), not live LLM billing or quota data.',
    parameters: { steps, windowTokens, compactToTokens, baseContextTokens, seed },
    direct,
    minions,
    delta: {
      outputBytesReductionPct: Number((100 * (direct.totalOutputBytes - minions.totalOutputBytes) / direct.totalOutputBytes).toFixed(1)),
      largeDumpsReductionPct: direct.largeDumpsOver20KB
        ? Number((100 * (direct.largeDumpsOver20KB - minions.largeDumpsOver20KB) / direct.largeDumpsOver20KB).toFixed(1))
        : 0,
      resentTokensReductionPct: Number((100 * (direct.cumulativeResentTokens - minions.cumulativeResentTokens) / direct.cumulativeResentTokens).toFixed(1)),
      compactionsAvoided: direct.estimatedCompactions - minions.estimatedCompactions
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const flagValue = name => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? Number(args[i + 1]) : undefined;
  };
  const result = simulateLongSession({
    steps: flagValue('--steps'),
    windowTokens: flagValue('--window'),
    seed: flagValue('--seed')
  });
  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const { direct: d, minions: m, delta } = result;
    console.log(`Long-session simulation (${result.parameters.steps} steps, ${result.parameters.windowTokens.toLocaleString('en-US')}-token window)`);
    console.log(result.note);
    console.log(`Direct raw output:  ${d.totalOutputBytes.toLocaleString('en-US')} B · ${d.largeDumpsOver20KB} dumps >20 KB · ${d.estimatedCompactions} compactions · ${d.cumulativeResentTokens.toLocaleString('en-US')} resent est. tokens · ${d.exactMatches}/${d.steps} found`);
    console.log(`Minions receipts:   ${m.totalOutputBytes.toLocaleString('en-US')} B · ${m.largeDumpsOver20KB} dumps >20 KB · ${m.estimatedCompactions} compactions · ${m.cumulativeResentTokens.toLocaleString('en-US')} resent est. tokens · ${m.exactMatches}/${m.steps} found`);
    console.log(`Delta:              -${delta.outputBytesReductionPct}% tool bytes · -${delta.largeDumpsReductionPct}% dumps >20 KB · -${delta.resentTokensReductionPct}% cumulative resent est. tokens · ${delta.compactionsAvoided} compactions avoided`);
  }
}

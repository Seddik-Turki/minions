// Deterministic padded copies of bench/fixtures/request-trace.txt for the matched direct-versus-Minions runs.
// The ten original lines stay first, so the cited line numbers (7, 8 and 9) never move.
//   small: 650 identical health lines, the padding used in the earlier three-arm pilot (660 lines).
//   large: 6,000 varied lines, with decoy warnings and errors for other requests (6,010 lines).
//   late:  the same 6,000 varied lines first and the ten original lines last, so the evidence sits on lines 6,001-6,010
//          (past the 2,000-line window of a default file read). Cited lines are scored after subtracting lineOffset.
// No padded line mentions request 7f3a, 62aa or a802, or the cause auth_upstream_timeout.
import {readFileSync} from 'node:fs';

const original = readFileSync(new URL('./request-trace.txt', import.meta.url), 'utf8').replaceAll('\r\n','\n').trimEnd();
const RESERVED = new Set(['7f3a', '62aa', 'a802']);

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function largePadding(count) {
  const next = random(20261129);
  const int = max => Math.floor(next() * max);
  const requestId = () => {
    for (;;) {
      const id = int(0x10000).toString(16).padStart(4, '0');
      if (!RESERVED.has(id)) return id;
    }
  };
  const causes = ['db_pool_exhausted', 'cache_timeout', 'queue_full', 'rate_limited'];
  const lines = [];
  while (lines.length < count) {
    const roll = next();
    if (roll < 0.40) lines.push(`INFO request=${requestId()} response=200 latency_ms=${20 + int(900)}`);
    else if (roll < 0.65) lines.push(`INFO health probe ok pool=${int(32)} queue=${int(64)}`);
    else if (roll < 0.80) lines.push(`INFO request=${requestId()} accepted`);
    else if (roll < 0.90) lines.push(`WARN request=${requestId()} db_pool_wait_ms=${1000 + int(3900)} threshold_ms=5000`);
    else if (roll < 0.96) lines.push(`WARN request=${requestId()} retry=${1 + int(3)} cause=cache_miss`);
    else lines.push(`ERROR request=${requestId()} cause=${causes[int(causes.length)]}`);
  }
  return lines;
}

export const sizes = {small: 650, large: 6000};
export const fixtureNames = ['small', 'large', 'late'];
export const lineOffset = {small: 0, large: 0, late: sizes.large};

export function paddedTrace(size) {
  if (size === 'small') return original + '\n' + 'INFO health probe succeeded\n'.repeat(sizes.small);
  if (size === 'large') return original + '\n' + largePadding(sizes.large).join('\n') + '\n';
  if (size === 'late') return largePadding(sizes.large).join('\n') + '\n' + original + '\n';
  throw Error('Unknown fixture size: ' + size);
}

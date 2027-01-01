import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import {selectedTicket} from './paired-log-score.mjs';
import path from 'node:path';

const root = await mkdtemp(path.join(os.tmpdir(), 'minions-paired-logs-'));
try {
  process.env.SIDEKICK_MEMORY = path.join(root, 'history.ndjson');
  process.env.SIDEKICK_ROOT = root;
  const {delegate} = await import('../src/worker.mjs');
  for (const [pair, line] of [45, 172, 276].entries()) {
    const tickets = new Set();
    while (tickets.size < 3) tickets.add(randomUUID().slice(0, 8));
    const [warningTicket, ticket, cleanupTicket] = tickets;
    const rows = Array.from({length: 320}, (_, i) => 'INFO stage ' + (i + 1) + ' complete');
    rows[5] = 'WARN previous run contained ERROR ticket=' + warningTicket;
    rows[line - 1] = 'ERROR ticket=' + ticket + ' failed integrity check';
    rows[line + 9] = 'ERROR ticket=' + cleanupTicket + ' cleanup failed';
    const routes = ['oc-deepseek', 'oc-nemotron'];
    if (pair % 2) routes.reverse();
    for (const onlyRoute of routes) {
      const start = Date.now();
      const result = await delegate({onlyRoute,
        task: 'Find the first line whose level field (first word) is ERROR. Put only its ticket value on the first nonblank line. On the next line cite the source.',
        terminalOutput: rows.join('\n')});
      const attempt = result.attempts.at(-1);
      const selected = selectedTicket(result.answer);
      const correctTicket = selected === ticket;
      const firstSource = result.sourceLines?.[0];
      const sourceMatched = firstSource?.file === '<terminal>' &&
        firstSource.line === line && firstSource.text === rows[line - 1];
      const usedReadTool = attempt?.tools.some(tool => ['grep', 'read'].includes(tool)) ?? false;
      const passed = result.status === 'completed' && correctTicket && sourceMatched && usedReadTool;
      console.log(JSON.stringify({protocol: 2, pair: pair + 1, onlyRoute, line, ticket, selected, status: result.status,
        passed, correctTicket, sourceMatched, usedReadTool, elapsedMs: Date.now() - start,
        reportedCost: attempt?.openCodeReportedCost ?? null, served: result.served,
        answer: result.answer, sourceLines: result.sourceLines, reason: result.reasonCode, attemptReason: attempt?.reason}));
      if (!passed) process.exitCode = 1;
    }
  }
} finally {
  await rm(root, {recursive: true, force: true, maxRetries: 3});
}

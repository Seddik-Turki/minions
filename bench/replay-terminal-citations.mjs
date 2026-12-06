import {readFile} from 'node:fs/promises';
import {decodeText} from '../decode-text.mjs';
import {readSavedDelegation} from '../saved-delegation.mjs';
import {replayTerminalCitations} from '../worker.mjs';

try {
  const [receiptPath, logPath, ...extra] = process.argv.slice(2);
  if (!receiptPath || extra.length)
    throw Error('Usage: node bench/replay-terminal-citations.mjs RECEIPT.json [original-log.txt]');
  const trial = await readSavedDelegation(receiptPath);
  if (trial?.status !== undefined && trial.status !== 'completed')
    throw Error('Expected a completed delegation receipt.');
  if (typeof trial?.answer !== 'string') throw Error('Expected a saved answer string.');
  const terminalOutput = logPath ? decodeText(await readFile(logPath)) : trial.terminalOutput;
  if (typeof terminalOutput !== 'string') throw Error('Supply the original log file or a saved terminalOutput string.');
  if (logPath && typeof trial.terminalOutput === 'string' && trial.terminalOutput !== terminalOutput)
    throw Error('The supplied log differs from the saved terminalOutput.');
  const evidence = replayTerminalCitations(trial.answer, terminalOutput, trial.sourceLines);
  console.log(JSON.stringify({replayed:true, ...evidence}, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

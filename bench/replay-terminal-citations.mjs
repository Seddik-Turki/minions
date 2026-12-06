import {readFile} from 'node:fs/promises';
import {decodeText} from '../decode-text.mjs';
import {replayTerminalCitations} from '../worker.mjs';

try {
  if (process.argv.length !== 3) throw Error('Usage: node bench/replay-terminal-citations.mjs <saved-trial.json>');
  const trial = JSON.parse(decodeText(await readFile(process.argv[2])));
  if (typeof trial?.answer !== 'string' || typeof trial.terminalOutput !== 'string')
    throw Error('Expected string fields answer and terminalOutput in the saved trial.');
  const evidence = replayTerminalCitations(trial.answer, trial.terminalOutput);
  console.log(JSON.stringify({replayed:true, ...evidence}, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {decodeText} from '../decode-text.mjs';
import {readSavedDelegation} from '../saved-delegation.mjs';
import {citationPreviewLimit, replayTerminalCitations} from '../worker.mjs';

try {
  const {values, positionals} = parseArgs({options:{run:{type:'string'}, 'run-key':{type:'string'}, 'expected-capture-sha256':{type:'string'}, 'show-capture-sha256':{type:'boolean'}, 'answer-only':{type:'boolean'}, 'show-answer':{type:'boolean'}, 'full-lines':{type:'boolean'}, 'show-origin':{type:'boolean'}, 'review-rows':{type:'boolean'}, 'require-complete-rows':{type:'boolean'}, 'require-line':{type:'string', multiple:true}, 'max-review-bytes':{type:'string'}, 'source-id':{type:'string'}, 'group-by-source':{type:'boolean'}, 'split-at-preview':{type:'boolean'}}, allowPositionals:true});
  const [receiptPath, logPath, ...extra] = positionals;
  if (!receiptPath || extra.length)
    throw Error('Usage: node bench/replay-terminal-citations.mjs [--run N | --run-key FIELD] [--show-capture-sha256] [--expected-capture-sha256 HEX] [--answer-only] [--show-answer] [--full-lines] [--show-origin] [--review-rows [--require-complete-rows] [--require-line N ...] [--max-review-bytes N] [--source-id ID [--group-by-source [--split-at-preview]]]] RECEIPT.json [original-log.txt]');
  const reviewRows = values['review-rows'];
  const requiredLines = values['require-line'] ?? [];
  if (requiredLines.length && !reviewRows) throw Error('--require-line requires --review-rows.');
  if (requiredLines.some(value => !/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))))
    throw Error('--require-line expects a positive one-based line number.');
  const sourceId = values['source-id'];
  if (sourceId !== undefined && (!reviewRows || !sourceId.trim()))
    throw Error('--source-id requires --review-rows and a nonblank identifier.');
  if (values['group-by-source'] && sourceId === undefined) throw Error('--group-by-source requires --source-id.');
  if (values['split-at-preview'] && !values['group-by-source']) throw Error('--split-at-preview requires --group-by-source.');
  const byteLimit = values['max-review-bytes'];
  if (byteLimit !== undefined && (!reviewRows || !/^(0|[1-9][0-9]*)$/.test(byteLimit) || !Number.isSafeInteger(Number(byteLimit))))
    throw Error('--max-review-bytes requires --review-rows and a nonnegative safe integer.');
  if (values['require-complete-rows'] && !reviewRows)
    throw Error('--require-complete-rows requires --review-rows.');
  if (reviewRows && values['show-capture-sha256']) throw Error('--show-capture-sha256 requires the JSON report.');
  if (reviewRows && (values['show-origin'] || values['show-answer']))
    throw Error('--review-rows emits only numbered rows. Use the JSON report for --show-origin or --show-answer.');
  const saved = await readSavedDelegation(receiptPath);
  let trial = saved;
  const runKey = values['run-key'];
  if (runKey !== undefined) {
    if (values.run !== undefined) throw Error('Choose either --run or --run-key.');
    if (!runKey || !saved || !Object.hasOwn(saved, runKey))
      throw Error('No saved run at the requested top-level field.');
    trial = saved[runKey];
  } else if (values.run !== undefined) {
    if (!/^[1-9]\d*$/.test(values.run) || !Number.isSafeInteger(Number(values.run)))
      throw Error('--run requires a positive one-based integer.');
    if (!Array.isArray(saved?.runs) || Number(values.run) > saved.runs.length)
      throw Error('The requested run is outside the saved runs array.');
    trial = saved.runs[Number(values.run) - 1];
  } else if (Array.isArray(saved?.runs) && typeof saved.answer !== 'string') {
    throw Error('Select a saved run with --run N (one-based).');
  }
  if (trial?.status !== undefined && trial.status !== 'completed')
    throw Error('Expected a completed delegation receipt.');
  if (typeof trial?.answer !== 'string') throw Error('Expected a saved answer string.');
  const savedOutput = Object.hasOwn(trial, 'terminalOutput') ? trial.terminalOutput : saved.terminalOutput;
  const terminalOutput = logPath ? decodeText(await readFile(logPath)) : savedOutput;
  if (typeof terminalOutput !== 'string') throw Error('Supply the original log file or a saved terminalOutput string.');
  if (logPath && typeof savedOutput === 'string' && savedOutput !== terminalOutput)
    throw Error('The supplied log differs from the saved terminalOutput.');
  const expectedDigest = values['expected-capture-sha256'];
  const captureSha256 = expectedDigest !== undefined || values['show-capture-sha256']
    ? createHash('sha256').update(terminalOutput, 'utf8').digest('hex') : undefined;
  if (expectedDigest !== undefined) {
    if (!/^[a-f0-9]{64}$/.test(expectedDigest) || expectedDigest.length !== 64)
      throw Error('--expected-capture-sha256 requires 64 lowercase hexadecimal characters.');
    if (captureSha256 !== expectedDigest)
      throw Error('Terminal capture SHA-256 differs from the expected digest.');
  }
  const savedSourceLines = values['answer-only'] ? undefined : trial.sourceLines;
  const evidence = replayTerminalCitations(trial.answer, terminalOutput, savedSourceLines, {fullLines:reviewRows || values['full-lines'], showUnknownMarkers:values['show-origin']});
  if (values['show-origin']) {
    const savedRows = Array.isArray(savedSourceLines) ? savedSourceLines : [];
    for (const row of evidence.sourceLines ?? []) {
      const recorded = savedRows.some(saved => saved?.file === row.file && saved.line === row.line &&
        (saved.column ?? 1) === (row.column ?? 1) && saved.text === row.text);
      row.excerptOrigin = recorded ? 'saved' : 'replay';
    }
  }
  if (reviewRows) {
    if (!evidence.sourceLines?.length) throw Error('No terminal citation resolved to a review row.');
    const rowsByLine = new Map(evidence.sourceLines.map(row => [row.line, row.fullText ?? row.text]));
    const missingLines = [...new Set(requiredLines.map(Number))].filter(line => !rowsByLine.has(line));
    if (missingLines.length) throw Error('Missing required citation lines: ' + missingLines.join(', '));
    const incompleteRange = evidence.sourceLines.some(({line, citedEndLine, partialRange}) =>
      partialRange || (citedEndLine && [...rowsByLine.keys()].filter(n => n >= line && n <= citedEndLine).length < citedEndLine - line + 1));
    if (incompleteRange || evidence.invalidTerminalLineRanges || evidence.sourceLinesTruncated || evidence.outOfRangeCitations?.length ||
        evidence.outOfRangeColumnCitations || evidence.unknownNumberedSourceCitations) {
      const message = 'Partial citation coverage. Run the JSON report for citation details.';
      if (values['require-complete-rows']) throw Error(message);
      console.error(message);
    }
    const pairs = [...rowsByLine];
    let records;
    if (values['group-by-source']) {
      records = [];
      let group = [];
      for (const pair of pairs) {
        if (values['split-at-preview'] && group.length && JSON.stringify([sourceId, [...group, pair]]).length > citationPreviewLimit) {
          records.push([sourceId, group]);
          group = [];
        }
        group.push(pair);
      }
      records.push([sourceId, group]);
    } else {
      records = pairs.map(pair => sourceId === undefined ? pair : [sourceId, ...pair]);
    }
    if (byteLimit !== undefined) {
      let bytes = 0;
      for (const record of records) bytes += Buffer.byteLength(JSON.stringify(record)) + 1;
      if (bytes > Number(byteLimit)) throw Error(`Review rows require ${bytes} UTF-8 bytes (limit ${byteLimit}).`);
    }
    for (const record of records) console.log(JSON.stringify(record));
  } else {
    console.log(JSON.stringify({replayed:true, ...(values['show-capture-sha256'] ? {captureSha256} : {}), ...(values['answer-only'] ? {answerOnly:true} : {}), ...(values['show-answer'] ? {answer:trial.answer} : {}), ...evidence}, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

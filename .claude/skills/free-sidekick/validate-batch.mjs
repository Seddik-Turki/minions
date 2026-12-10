import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

function strings(values) {
  return Array.isArray(values) && values.every(v => typeof v === 'string' && v.length > 0);
}

// Compare decimal values without expanding exponent notation. The JSON parser has
// already checked the syntax. An out-of-range exponent can only round to zero
// or infinity for a nonzero coefficient; neither can match its original value.
function decimalKey(literal) {
  const [mantissa, exponent = '0'] = literal.toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa.replace(/^-/, '').split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  const significant = digits.replace(/0+$/, '');
  const power = Number(exponent) - fraction.length + digits.length - significant.length;
  return (mantissa.startsWith('-') ? '-' : '') + significant + 'e' + power;
}

function parseLabels(text) {
  return JSON.parse(text, (_key, value, context) => {
    if (typeof value === 'number') {
      const output = JSON.stringify(value);
      if (!Number.isFinite(value) || decimalKey(context.source) !== decimalKey(output)) {
        throw Error('Numeric label loses precision in JSON output. Use a string for this label.');
      }
    }
    return value;
  });
}

try {
  const args = process.argv.slice(2);
  let expectedSpecSha256;
  if (args[0] === '--expect-spec-sha256') {
    args.shift();
    expectedSpecSha256 = args.shift();
    if (expectedSpecSha256?.length !== 64 || /[^a-f0-9]/i.test(expectedSpecSha256)) {
      throw Error('Expected a 64-digit hexadecimal SHA-256 for the batch specification.');
    }
  }
  const strictJson = args[0] === '--strict-json';
  if (strictJson) args.shift();
  const mode = ['--boolean-groups', '--plan-jsonl-token-batches', '--plan-jsonl-batches', '--jsonl-row-budget', '--check-spec', '--check-selective-key', '--plan-retry', '--plan-jsonl-retry', '--validate-jsonl', '--merge', '--score', '--score-selective', '--score-selective-summary'].includes(args[0]) ? args.shift() : 'validate';
  const planning = mode === '--plan-retry' || mode === '--plan-jsonl-retry';
  const checkSelectiveKey = mode === '--check-selective-key';
  const selective = checkSelectiveKey || mode === '--score-selective' || mode === '--score-selective-summary';
  const scoring = mode === '--score' || (selective && !checkSelectiveKey);
  const tokenPlan = mode === '--plan-jsonl-token-batches';
  const batchPlan = tokenPlan || mode === '--plan-jsonl-batches';
  let releaseHeader;
  if (args[0] === '--expect-release') {
    if (!batchPlan && !['--boolean-groups', '--validate-jsonl', '--plan-jsonl-retry'].includes(mode)) {
      throw Error('--expect-release requires JSON Lines validation, retry planning, batch planning or --boolean-groups.');
    }
    args.shift();
    const release = args.shift();
    if (!release) throw Error('Expected a nonempty release identifier.');
    releaseHeader = JSON.stringify({release});
  }
  const specFile = args.shift();
  const keyFile = scoring || checkSelectiveKey ? args.shift() : undefined;
  const capText = batchPlan ? args.shift() : undefined;
  const encodingName = tokenPlan ? (args.shift() ?? 'o200k_base') : undefined;
  if (tokenPlan && !['o200k_base', 'cl100k_base'].includes(encodingName)) {
    throw Error('Expected token encoding o200k_base or cl100k_base.');
  }
  const replyFiles = args;
  if (!specFile || ((mode === '--check-spec' || mode === '--jsonl-row-budget' || batchPlan) && replyFiles.length !== 0) ||
      (scoring && (!keyFile || !replyFiles.length)) || (mode === '--merge' && replyFiles.length < 2) ||
      (checkSelectiveKey && (!keyFile || replyFiles.length !== 0)) ||
      (['validate', '--validate-jsonl', '--boolean-groups'].includes(mode) && replyFiles.length !== 1) || (planning && !replyFiles.length)) {
    throw Error('Usage: node validate-batch.mjs [--expect-spec-sha256 HEX] [--strict-json] SPEC.json REPLY.txt or --boolean-groups [--expect-release ID] SPEC.json REPLY.txt or --plan-retry SPEC.json REPLY.txt [...] or --validate-jsonl [--expect-release ID] SPEC.json REPLY.jsonl or --plan-jsonl-retry [--expect-release ID] SPEC.json REPLY.jsonl [...] or --check-spec SPEC.json or --jsonl-row-budget SPEC.json or --plan-jsonl-batches [--expect-release ID] SPEC.json BYTES or --plan-jsonl-token-batches [--expect-release ID] SPEC.json TOKENS [ENCODING] or --check-selective-key SPEC.json KEY.json or --merge SPEC.json FIRST.txt RETRY.txt [...] or --score SPEC.json KEY.json REPLY.txt [...] or (--score-selective | --score-selective-summary) SPEC.json KEY.json REPLY.txt [...]');
  }
  if (replyFiles.filter(file => file === '-').length > 1) {
    throw Error('Standard input can supply only one reply.');
  }
  const replyInputs = replyFiles.map(file => file === '-' ? 0 : file);
  const decode = bytes => {
    const bom = bytes.length >= 2 ? bytes.readUInt16BE(0) : 0;
    const encoding = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8';
    return new TextDecoder(encoding, {fatal: true}).decode(bytes);
  };
  const read = file => decode(readFileSync(file));
  const specBytes = readFileSync(specFile);
  if (expectedSpecSha256 && createHash('sha256').update(specBytes).digest('hex') !== expectedSpecSha256.toLowerCase()) {
    throw Error('Batch specification SHA-256 differs from the saved assignment.');
  }
  const specText = decode(specBytes);
  const { ids, labels, abstainLabel } = parseLabels(specText);
  // JSON.parse has checked syntax but retains only the last value for repeated keys.
  let depth = 0;
  const ruleNames = new Set();
  for (const [, quoted, colon, bracket] of specText.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|([{}\[\]])/g)) {
    if (bracket) depth += bracket === '{' || bracket === '[' ? 1 : -1;
    else if (depth === 1 && colon) {
      const key = JSON.parse(quoted);
      if (key !== 'ids' && key !== 'labels' && !(selective && key === 'abstainLabel')) continue;
      if (ruleNames.has(key)) throw Error('Duplicate batch specification field: ' + key);
      ruleNames.add(key);
    }
  }
  if (!strings(ids)) throw Error('Expected nonempty source ID strings.');
  const expected = new Set();
  for (const id of ids) {
    if (expected.has(id)) throw Error('Duplicate source ID in spec: ' + JSON.stringify(id));
    expected.add(id);
  }
  if (!Array.isArray(labels) || !labels.length || !labels.every(label =>
    typeof label === 'string' || typeof label === 'boolean' || Number.isFinite(label))) {
    throw Error('Expected allowed string, number or boolean labels.');
  }
  const allowed = new Set(labels);
  if (selective && !allowed.has(abstainLabel)) throw Error('Expected abstainLabel to be an allowed label in the spec.');
  function replyRows(file) {
    if (mode === '--plan-jsonl-retry' || mode === '--validate-jsonl') {
      const bytes = readFileSync(file);
      // A saved kept array starts with two brackets. A JSONL verdict starts with
      // one bracket followed by a quoted ID. Detect the mix-up before trimming.
      if (planning) {
        let pos = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0;
        const nextToken = () => {
          while ([9, 10, 13, 32].includes(bytes[pos])) pos++;
          return bytes[pos++];
        };
        if (nextToken() === 91 && nextToken() === 91) {
          throw Error('Expected JSON Lines. Supply the original JSONL replies or write each kept pair on its own line ending in LF.');
        }
      }
      // In recovery mode a partial UTF-8 character can follow the last confirmed line.
      const end = planning ? bytes.lastIndexOf(10) + 1 : bytes.length;
      const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, end));
      if (!text && (planning || !releaseHeader)) return [];
      const lines = text.split('\n');
      if (lines.at(-1) === '') lines.pop();
      if (releaseHeader && lines.shift()?.replace(/\r$/, '') !== releaseHeader) {
        throw Error('Missing or mismatched JSONL release header. Expected ' + releaseHeader);
      }
      return lines.map(parseLabels);
    }
    let raw = read(file);
    if (mode === '--boolean-groups' && releaseHeader) {
      const end = raw.indexOf('\n');
      if (end < 0 || raw.slice(0, end).replace(/\r$/, '') !== releaseHeader)
        throw Error('Missing or mismatched grouped reply header. Expected ' + releaseHeader);
      raw = raw.slice(end + 1);
    }
    const text = strictJson ? raw : raw.trim();
    const fence = !strictJson && /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
    const parsed = parseLabels(fence ? fence[1] : text);
    if (mode !== '--boolean-groups') return parsed;
    if (allowed.size !== 2 || !allowed.has(false) || !allowed.has(true))
      throw Error('Grouped replies require both boolean labels in the specification.');
    if (!Array.isArray(parsed) || parsed.length !== 2 || !parsed.every(Array.isArray))
      throw Error('Expected two ID lists in false, true order.');
    return parsed.flatMap((group, index) => group.map(id => [id, index === 1]));
  }
  function validatedLabels(files) {
    const result = new Map();
    for (const replyFile of files) {
      const rows = replyRows(replyFile);
      if (!Array.isArray(rows)) throw Error('Expected an array of [ID, label] pairs.');
      for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 2) throw Error('Expected one [ID, label] pair per item.');
        const [id, label] = row;
        if (!expected.has(id)) throw Error('Unexpected source ID: ' + JSON.stringify(id));
        if (result.has(id)) throw Error('Duplicate source ID: ' + JSON.stringify(id));
        if (!planning && !allowed.has(label)) throw Error('Invalid label for ' + JSON.stringify(id));
        result.set(id, label);
      }
    }
    if (planning) return result;
    const missing = ids.filter(id => !result.has(id));
    if (missing.length) throw Error('Missing source IDs: ' + JSON.stringify(missing));
    return result;
  }
  function validatedKey() {
    const key = validatedLabels([keyFile]);
    if (selective && ids.some(id => key.get(id) === abstainLabel)) throw Error('Answer key contains the abstention label.');
    return key;
  }
  if (mode === '--jsonl-row-budget' || batchPlan) {
    const valueBytes = value => Buffer.byteLength(JSON.stringify(value));
    // Every record adds two brackets, a comma and the terminating LF.
    const overhead = 4 + labels.reduce((max, label) => Math.max(max, valueBytes(label)), 0);
    if (batchPlan) {
      const cap = Number(capText);
      if (!/^\d+$/.test(capText ?? '') || !Number.isSafeInteger(cap) || cap < 1) {
        throw Error('Expected a positive safe integer ' + (tokenPlan ? 'token' : 'byte') + ' cap.');
      }
      const headerLine = releaseHeader ? releaseHeader + '\n' : '';
      let headerSize = Buffer.byteLength(headerLine);
      let rowSize = id => overhead + valueBytes(id);
      if (tokenPlan) {
        const require = createRequire(import.meta.url);
        let tokenizerPath;
        try {
          tokenizerPath = require.resolve('js-tiktoken', {paths:[process.cwd()]});
        } catch (error) {
          if (error.code !== 'MODULE_NOT_FOUND') throw error;
          throw Error('Token planning needs js-tiktoken. Run from a directory with js-tiktoken@1.0.21 installed.');
        }
        const encoding = require(tokenizerPath).getEncoding(encodingName);
        headerSize = encoding.encode(headerLine, [], []).length;
        rowSize = id => labels.reduce((max, label) => Math.max(max,
          encoding.encode(JSON.stringify([id,label]) + '\n', [], []).length), 0);
      }
      const sizeField = tokenPlan ? 'plannedReplyTokens' : 'maxReplyBytes';
      const batches = [];
      let start = 0;
      let batchSize = headerSize;
      for (const [index, id] of ids.entries()) {
        const size = rowSize(id);
        if (size > cap - headerSize) {
          const unit = tokenPlan ? 'tokens' : 'bytes';
          throw Error(`ID ${JSON.stringify(id)} requires ${size + headerSize} reply ${unit} (cap ${cap} ${unit}).`);
        }
        if (size > cap - batchSize) {
          batches.push({start, endExclusive:index, [sizeField]:batchSize});
          start = index;
          batchSize = headerSize;
        }
        batchSize += size;
      }
      if (start < ids.length) batches.push({start, endExclusive:ids.length, [sizeField]:batchSize});
      console.log(JSON.stringify(tokenPlan ? {encoding:encodingName,batches} : {batches}));
    } else {
      const maxRowBytes = ids.reduce((max, id) => Math.max(max, overhead + valueBytes(id)), 0);
      console.log(JSON.stringify({maxRowBytes}));
    }
  } else if (mode === '--check-spec') {
    console.log(JSON.stringify({sourceIds: expected.size, allowedLabels: allowed.size}));
  } else if (checkSelectiveKey) {
    const key = validatedKey();
    console.log(JSON.stringify({sourceIds: expected.size, allowedLabels: allowed.size, keyedIds: key.size}));
  } else if (planning) {
    const result = validatedLabels(replyInputs);
    const kept = [], retryIds = [];
    for (const id of ids) {
      if (result.has(id) && allowed.has(result.get(id))) kept.push([id, result.get(id)]);
      else retryIds.push(id);
    }
    console.log(JSON.stringify({kept, retryIds}));
  } else if (scoring) {
    const result = validatedLabels(replyInputs);
    const key = validatedKey();
    let correct = 0;
    for (const id of ids) if (result.get(id) === key.get(id)) correct++;
    if (selective) {
      let abstained = 0;
      for (const label of result.values()) if (label === abstainLabel) abstained++;
      const answered = ids.length - abstained;
      const report = {total: ids.length, answered, correct, incorrect: answered - correct, abstained,
        coverage: ids.length ? answered / ids.length : null, accuracyAmongAnswered: answered ? correct / answered : null};
      if (mode === '--score-selective') {
        report.abstainedIds = ids.filter(id => result.get(id) === abstainLabel);
        report.mismatches = ids.filter(id => result.get(id) !== abstainLabel && result.get(id) !== key.get(id))
          .map(id => ({id, expected: key.get(id), actual: result.get(id)}));
      }
      console.log(JSON.stringify(report));
    } else {
      const mismatches = ids.filter(id => result.get(id) !== key.get(id))
        .map(id => ({id, expected: key.get(id), actual: result.get(id)}));
      console.log(JSON.stringify({total: ids.length, correct, mismatches}));
    }
    if (correct !== ids.length) process.exitCode = 2;
  } else {
    const result = validatedLabels(replyInputs);
    console.log(JSON.stringify(ids.map(id => [id, result.get(id)])));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

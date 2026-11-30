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
  const [specFile, replyFile, ...extra] = process.argv.slice(2);
  if (!specFile || !replyFile || extra.length) throw Error('Usage: node validate-batch.mjs SPEC.json REPLY.txt');
  const read = file => readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const { ids, labels } = parseLabels(read(specFile));
  if (!strings(ids) || new Set(ids).size !== ids.length) throw Error('Expected unique source ID strings.');
  if (!Array.isArray(labels) || !labels.length || !labels.every(label =>
    typeof label === 'string' || typeof label === 'boolean' || Number.isFinite(label))) {
    throw Error('Expected allowed string, number or boolean labels.');
  }
  const allowed = new Set(labels);
  const expected = new Set(ids);
  const text = read(replyFile).trim();
  const fence = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  const rows = parseLabels(fence ? fence[1] : text);
  if (!Array.isArray(rows)) throw Error('Expected an array of [ID, label] pairs.');
  const result = new Map();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2) throw Error('Expected one [ID, label] pair per item.');
    const [id, label] = row;
    if (!expected.has(id)) throw Error('Unexpected source ID: ' + JSON.stringify(id));
    if (result.has(id)) throw Error('Duplicate source ID: ' + JSON.stringify(id));
    if (!allowed.has(label)) throw Error('Invalid label for ' + JSON.stringify(id));
    result.set(id, label);
  }
  const missing = ids.filter(id => !result.has(id));
  if (missing.length) throw Error('Missing source IDs: ' + JSON.stringify(missing));
  console.log(JSON.stringify(ids.map(id => [id, result.get(id)])));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

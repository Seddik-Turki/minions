// Measure the two UTF-8 text bodies exactly as supplied, including BOMs and newlines.
const { readFileSync } = require('node:fs');

function measure(path, encoder) {
  const bytes = readFileSync(path);
  let body;
  try {
    body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw Error(`Expected UTF-8 text in ${path}`);
  }
  return { bytes: bytes.length, tokens: encoder.encode(body, [], []).length };
}

function tokenLimit(values, name) {
  const raw = values[name];
  if (raw === undefined) return undefined;
  const count = Number(raw);
  if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(count)) {
    throw Error(`--${name} requires a nonnegative safe integer`);
  }
  return count;
}

try {
  const [fullPath, previewPath, ...options] = process.argv.slice(2);
  if (previewPath === undefined) throw Error('Usage: node bench/measure-preview-tokens.cjs FULL.txt PREVIEW.txt [--encoding NAME] [--max-preview-tokens N] [--min-tokens-removed N]');
  const { values } = require('node:util').parseArgs({
    args: options,
    options: { encoding: { type: 'string', default: 'o200k_base' }, 'max-preview-tokens': { type: 'string' }, 'min-tokens-removed': { type: 'string' } }
  });
  const encoding = values.encoding;
  if (!['o200k_base', 'cl100k_base'].includes(encoding)) throw Error('Choose o200k_base or cl100k_base for --encoding');
  const maxPreviewTokens = tokenLimit(values, 'max-preview-tokens');
  const minTokensRemoved = tokenLimit(values, 'min-tokens-removed');
  let tokenizer;
  try {
    tokenizer = require('js-tiktoken');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    throw Error('Make js-tiktoken@1.0.21 available to Node, locally or through NODE_PATH.');
  }
  const encoder = tokenizer.getEncoding(encoding);
  const full = measure(fullPath, encoder);
  const preview = measure(previewPath, encoder);
  const bytesRemoved = full.bytes - preview.bytes;
  const report = {
    encoding, full, preview, bytesRemoved,
    estimatedTokensRemoved: Math.round(bytesRemoved / 4),
    measuredTokensRemoved: full.tokens - preview.tokens
  };
  if (maxPreviewTokens !== undefined) {
    report.maxPreviewTokens = maxPreviewTokens;
    report.previewFits = preview.tokens <= maxPreviewTokens;
    if (!report.previewFits) process.exitCode = 3;
  }
  if (minTokensRemoved !== undefined) {
    report.minTokensRemoved = minTokensRemoved;
    report.reductionMeetsMinimum = report.measuredTokensRemoved >= minTokensRemoved;
    if (!report.reductionMeetsMinimum) process.exitCode = 3;
  }
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

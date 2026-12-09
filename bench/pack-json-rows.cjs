// Usage: node bench/pack-json-rows.cjs ROWS.jsonl SOURCE_ID MAX_TOKENS [--row-offset]
const fs = require('node:fs');
const { TextDecoder } = require('node:util');

function planRows(text, sourceId, cap, withOffset, measure) {
  const lines = text.split(/\r\n|\n/);
  if (lines.at(-1) === '') lines.pop();
  const sourcePrefix = '[' + JSON.stringify(sourceId) + ',';
  const packetPrefix = offset => sourcePrefix + (withOffset ? offset + ',' : '') + '[';
  let prefix = packetPrefix(0);
  const suffix = ']]\n';
  const packets = [];
  let rows = [];
  for (const [index, line] of lines.entries()) {
    try {
      JSON.parse(line);
    } catch {
      throw new Error(`Invalid JSON at line ${index + 1}`);
    }
    const single = packetPrefix(index) + line + suffix;
    if (measure(single) > cap) {
      throw new Error(`Line ${index + 1} exceeds the ${cap}-token limit in its own packet`);
    }
    if (rows.length && measure(prefix + rows.join(',') + ',' + line + suffix) > cap) {
      packets.push(prefix + rows.join(',') + suffix);
      rows = [];
      prefix = packetPrefix(index);
    }
    rows.push(line);
  }
  if (rows.length) packets.push(prefix + rows.join(',') + suffix);
  return packets;
}

function main(args) {
  const [path, sourceId, limit, option] = args;
  const withOffset = option === '--row-offset';
  const cap = Number(limit);
  if (args.length !== (withOffset ? 4 : 3) || !sourceId || !/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(cap)) {
    throw new Error('Usage: node bench/pack-json-rows.cjs ROWS.jsonl SOURCE_ID MAX_TOKENS [--row-offset]');
  }
  const { getEncoding } = require('js-tiktoken');
  const enc = getEncoding('o200k_base');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(path));
  const packets = planRows(text, sourceId, cap, withOffset, body => enc.encode(body, [], []).length);
  process.stdout.write(packets.join(''));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}

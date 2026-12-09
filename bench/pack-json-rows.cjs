// Usage: node bench/pack-json-rows.cjs ROWS.jsonl SOURCE_ID MAX_TOKENS [--row-offset]
const fs = require('node:fs');
const { TextDecoder } = require('node:util');

function readText(path) {
  return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(path));
}

function jsonLines(text) {
  const lines = text.split(/\r\n|\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function planRows(text, sourceId, cap, withOffset, measure) {
  const lines = jsonLines(text);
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

function packetCoverage(text, sourceId, expectedRows) {
  const intervals = [];
  for (const [index, line] of jsonLines(text).entries()) {
    const packet = JSON.parse(line);
    if (!Array.isArray(packet) || packet.length !== 3 || packet[0] !== sourceId) {
      throw new Error(`Expected an offset packet for ${sourceId} at line ${index + 1}`);
    }
    const [, start, rows] = packet;
    if (!Number.isSafeInteger(start) || start < 0 || !Array.isArray(rows) ||
        !rows.length || start > expectedRows - rows.length) {
      throw new Error(`Invalid packet range at line ${index + 1}`);
    }
    intervals.push([start, start + rows.length]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  const missing = [];
  let next = 0;
  let receivedRows = 0;
  for (const [start, end] of intervals) {
    if (start < next) throw new Error(`Overlapping packet at offset ${start}`);
    if (start > next) missing.push([next, start]);
    receivedRows += end - start;
    next = end;
  }
  if (next < expectedRows) missing.push([next, expectedRows]);
  return { sourceId, expectedRows, receivedRows, missing };
}

function main(args) {
  const [path, sourceId, limit, option] = args;
  if (option === '--coverage') {
    const expectedRows = Number(limit);
    if (args.length !== 4 || !sourceId || !/^(0|[1-9]\d*)$/.test(limit) || !Number.isSafeInteger(expectedRows)) {
      throw new Error('Usage: node bench/pack-json-rows.cjs PACKETS.jsonl SOURCE_ID EXPECTED_ROWS --coverage');
    }
    const report = packetCoverage(readText(path), sourceId, expectedRows);
    process.stdout.write(JSON.stringify(report) + '\n');
    if (report.missing.length) process.exitCode = 3;
    return;
  }
  const withOffset = option === '--row-offset';
  const cap = Number(limit);
  if (args.length !== (withOffset ? 4 : 3) || !sourceId || !/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(cap)) {
    throw new Error('Usage: node bench/pack-json-rows.cjs ROWS.jsonl SOURCE_ID MAX_TOKENS [--row-offset]');
  }
  const { getEncoding } = require('js-tiktoken');
  const enc = getEncoding('o200k_base');
  const text = readText(path);
  const packets = planRows(text, sourceId, cap, withOffset, body => enc.encode(body, [], []).length);
  process.stdout.write(packets.join(''));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}

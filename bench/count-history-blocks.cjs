const assert = require('node:assert/strict');
const { deflateRawSync, inflateRawSync } = require('node:zlib');
const { getEncoding } = require('js-tiktoken');
const enc = getEncoding('o200k_base');
const args = process.argv.slice(2);
const selectCodec = args.length === 1 && args[0] === '--select-codec';
if (args.length && !selectCodec) {
  console.error('Usage: node count-history-blocks.cjs [--select-codec]');
  process.exit(2);
}
const { months } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));

for (const width of [4096, 1024, 256, 64]) {
  let replies = 0, tokens = 0, largest = 0, bytes = 0, overflowTokens = 0;
  const choices = {deflate: 0, overflow: 0};
  let taggedTotal = 0, taggedMax = 0, aboveBudget = 0;
  for (const month of months) {
    const bodies = [];
    for (let start = 0; start < month.exactList.length; start += width) {
      const raw = Buffer.from(month.exactList.slice(start, start + width));
      const data = deflateRawSync(raw, { level: 9 }).toString('base64');
      const body = JSON.stringify([month.month, start, data]) + '\n';
      const capped = Buffer.alloc(Math.ceil(raw.length / 2));
      const extras = [];
      for (const [i, value] of raw.entries()) {
        capped[i >> 1] |= Math.min(value, 15) << (4 * (i % 2));
        if (value >= 15) extras.push(value - 15);
      }
      const overflow = Buffer.concat([capped, Buffer.from(extras)]).toString('base64');
      overflowTokens += enc.encode(JSON.stringify([month.month, start, overflow]) + '\n').length;
      const size = enc.encode(body).length;
      tokens += size;
      bytes += Buffer.byteLength(body);
      largest = Math.max(largest, size);
      if (selectCodec) {
        const candidates = [['deflate', data], ['overflow', overflow]].map(([codec, payload]) => {
          const message = JSON.stringify([month.month, start, codec, payload]) + '\n';
          return {codec, message, cost: enc.encode(message).length};
        });
        const [d, o] = candidates;
        const best = d.cost <= o.cost ? d : o;
        choices[best.codec]++;
        taggedTotal += best.cost;
        taggedMax = Math.max(taggedMax, best.cost);
        if (best.cost > 200) aboveBudget++;
        bodies.push(best.message);
      } else {
        bodies.push(body);
      }
      replies++;
    }
    const restored = new Array(month.monthRosterSize).fill(null);
    for (const body of bodies.reverse()) {
      const [id, start, field, payload] = JSON.parse(body);
      const codec = selectCodec ? field : 'deflate';
      const packed = Buffer.from(selectCodec ? payload : field, 'base64');
      assert.equal(id, month.month);
      const length = Math.min(width, restored.length - start);
      let block;
      if (codec === 'deflate') {
        block = inflateRawSync(packed);
      } else {
        assert.equal(codec, 'overflow');
        let cursor = Math.ceil(length / 2);
        block = Array.from({length}, (_, i) => {
          const nibble = (packed[i >> 1] >> (4 * (i % 2))) & 15;
          return nibble === 15 ? 15 + packed[cursor++] : nibble;
        });
        assert.equal(cursor, packed.length);
      }
      assert.equal(block.length, length);
      for (let i = 0; i < block.length; i++) {
        assert.equal(restored[start + i], null);
        restored[start + i] = block[i];
      }
    }
    assert.deepEqual(restored, month.exactList);
  }
  if (selectCodec) {
    console.log(JSON.stringify({width, replies, choices, tokens: taggedTotal, largest: taggedMax, aboveBudget}));
  } else {
    console.log(width, replies, bytes, tokens, largest, overflowTokens);
  }
}

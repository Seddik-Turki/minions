const assert = require('node:assert/strict');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const plans = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const packet = (...fields) => JSON.stringify(fields) + '\n';
const tokens = body => enc.encode(body).length;

function packed(values, bits) {
  const bytes = Buffer.alloc(Math.ceil(values.length * bits / 8));
  for (const [i, value] of values.entries()) {
    for (let b = 0; b < bits; b++) {
      const pos = i * bits + b;
      bytes[pos >> 3] |= ((value >> b) & 1) << (pos % 8);
    }
  }
  return bytes.toString('base64');
}

function unpack(text, size, bits) {
  const bytes = Buffer.from(text, 'base64');
  assert.equal(bytes.length, Math.ceil(size * bits / 8));
  return Array.from({length: size}, (_, i) => {
    let value = 0;
    for (let b = 0; b < bits; b++) {
      const pos = i * bits + b;
      value |= ((bytes[pos >> 3] >> (pos % 8)) & 1) << b;
    }
    return value;
  });
}

for (const {month, missingWorker, capacityWitness} of plans) {
  const roster = Object.keys(capacityWitness.moves).sort();
  const owners = roster.map(id => capacityWitness.moves[id]);
  const full = packet(month, missingWorker, 'owners', packed(owners, 3));
  const restoredOwners = unpack(JSON.parse(full)[3], roster.length, 3);
  assert.deepEqual(restoredOwners, owners);
  let literal = 0, index = 0, bitmap = 0, selected = 0, listChoices = 0;
  for (let w = 0; w < 8; w++) {
    if (w === missingWorker) continue;
    const ids = roster.filter(id => capacityWitness.moves[id] === w);
    const positions = owners.flatMap((owner, i) => owner === w ? [i] : []);
    const list = packet(month, missingWorker, w, 'list', positions);
    const mask = packet(month, missingWorker, w, 'mask', packed(owners.map(o => Number(o === w)), 1));
    const listSize = tokens(list), maskSize = tokens(mask);
    literal += tokens(packet(month, missingWorker, w, 'ids', ids));
    index += listSize;
    bitmap += maskSize;
    selected += Math.min(listSize, maskSize);
    if (listSize <= maskSize) listChoices++;
    const flags = unpack(JSON.parse(mask)[4], roster.length, 1);
    assert.deepEqual(roster.filter((_, i) => flags[i]), ids);
    assert.deepEqual(JSON.parse(list)[4].map(i => roster[i]), ids);
  }
  console.log(month, missingWorker, tokens(full), 7 * tokens(full), literal, index, bitmap, selected, listChoices);
}

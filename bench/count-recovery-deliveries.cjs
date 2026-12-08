const assert = require('node:assert/strict');
const {deflateRawSync, inflateRawSync} = require('node:zlib');
const args = process.argv.slice(2);
const rosterSetup = args.length === 1 && args[0] === '--roster-setup';
if (args.length && !rosterSetup) {
  console.error('Usage: node count-recovery-deliveries.cjs [--roster-setup]');
  process.exit(2);
}
function readPlans(input) {
  const plans = JSON.parse(input);
  if (!Array.isArray(plans)) throw new Error('Expected an array of recovery plans');
  for (const [i, plan] of plans.entries()) {
    const label = `Recovery plan ${i + 1}`;
    if (typeof plan?.month !== 'string' || !plan.month.trim()) throw new Error(`${label}: missing month`);
    const lost = plan.missingWorker;
    if (!Number.isInteger(lost) || lost < 0 || lost >= 8) {
      throw new Error(`${label}: missingWorker must be an integer from 0 through 7`);
    }
    const moves = plan.capacityWitness?.moves;
    if (!moves || typeof moves !== 'object' || Array.isArray(moves)) {
      throw new Error(`${label}: expected a capacity witness with a node-to-worker map`);
    }
    const assignments = Object.entries(moves);
    if (Object.hasOwn(plan, 'movedNodes') && plan.movedNodes !== assignments.length) {
      throw new Error(`${label}: movedNodes differs from the number of assignments`);
    }
    for (const [node, owner] of assignments) {
      if (!node.trim() || !Number.isInteger(owner) || owner < 0 || owner >= 8 || owner === lost) {
        throw new Error(`${label}: invalid assignment ${JSON.stringify(node)} to worker ${JSON.stringify(owner)}`);
      }
    }
  }
  return plans;
}

let plans;
try {
  plans = readPlans(require('node:fs').readFileSync(0, 'utf8'));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const enc = require('js-tiktoken').getEncoding('o200k_base');
const packet = (...fields) => JSON.stringify(fields) + '\n';
const tokens = body => enc.encode(body).length;

function compressIds(ids) {
  const encoded = deflateRawSync(Buffer.from(JSON.stringify(ids)), {level: 9}).toString('base64');
  assert.deepEqual(JSON.parse(inflateRawSync(Buffer.from(encoded, 'base64')).toString('utf8')), ids);
  return encoded;
}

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
  const recipients = [];
  let literal = 0, index = 0, bitmap = 0, selected = 0, listChoices = 0;
  for (let w = 0; w < 8; w++) {
    if (w === missingWorker) continue;
    const ids = roster.filter(id => capacityWitness.moves[id] === w);
    const positions = owners.flatMap((owner, i) => owner === w ? [i] : []);
    const list = packet(month, missingWorker, w, 'list', positions);
    const mask = packet(month, missingWorker, w, 'mask', packed(owners.map(o => Number(o === w)), 1));
    const listSize = tokens(list), maskSize = tokens(mask);
    const literalSize = tokens(packet(month, missingWorker, w, 'ids', ids));
    literal += literalSize;
    if (rosterSetup) {
      const encoded = compressIds(ids);
      const compressedSize = tokens(packet(month, missingWorker, w, 'ids-deflate', encoded));
      recipients.push({worker: w, literalSize, compressedSize,
        standaloneSize: Math.min(literalSize, compressedSize), indexedSize: Math.min(listSize, maskSize)});
    }
    index += listSize;
    bitmap += maskSize;
    selected += Math.min(listSize, maskSize);
    if (listSize <= maskSize) listChoices++;
    const flags = unpack(JSON.parse(mask)[4], roster.length, 1);
    assert.deepEqual(roster.filter((_, i) => flags[i]), ids);
    assert.deepEqual(JSON.parse(list)[4].map(i => roster[i]), ids);
  }
  if (rosterSetup) {
    const plain = packet(month, missingWorker, 'roster', roster);
    const compressed = compressIds(roster);
    const zipped = packet(month, missingWorker, 'roster-deflate', compressed);
    const setup = Math.min(tokens(plain), tokens(zipped));
    const rounds = (cost, saving) => saving > 0 ? Math.floor(cost / saving) + 1 : null;
    for (const row of recipients) row.firstCheaperRound = rounds(setup, row.standaloneSize - row.indexedSize);
    const standalone = recipients.reduce((sum, row) => sum + row.standaloneSize, 0);
    const setupAll = setup * recipients.length;
    console.log(JSON.stringify({month, missingWorker, plainSetup: tokens(plain), compressedSetup: tokens(zipped),
      literal, standalone, warmIndexed: selected, coldIndexed: setupAll + selected,
      firstCheaperTeamRound: rounds(setupAll, standalone - selected), recipients}));
    continue;
  }
  console.log(month, missingWorker, tokens(full), 7 * tokens(full), literal, index, bitmap, selected, listChoices);
}

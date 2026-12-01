import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const data = readFileSync(process.argv[2]);
const sha = createHash("sha256").update(data).digest("hex");
if (sha !== "2e1efc1dcb59c575eedf5ccae60f95229f706ee6d031835247d843c11d96470c" || process.versions.unicode !== "17.0") {
  throw new Error("Use UnicodeData.txt and a Node runtime with Unicode 17.0");
}
const symbols = [];
for (const line of data.toString("utf8").split(/\r?\n/)) {
  const [hex, name, category] = line.split(";");
  if (!category?.startsWith("S")) continue;
  if (name.startsWith("<")) throw new Error("Unexpected symbol range: " + name);
  symbols.push(String.fromCodePoint(parseInt(hex, 16)));
}
for (const form of ["NFC", "NFKC"]) {
  const groups = new Map();
  let overwrites = 0;
  for (const symbol of symbols) {
    const key = symbol.normalize(form);
    if (groups.has(key)) overwrites++;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  const shared = [...groups.values()].filter(size => size > 1);
  console.log(JSON.stringify({form, symbols: symbols.length, distinctKeys: groups.size,
    sharedKeys: shared.length, affectedRecords: shared.reduce((a, b) => a + b, 0),
    overwrites, excessRecords: symbols.length - groups.size}));
}

for (const [order, records] of [["ascending", symbols], ["descending", symbols.toReversed()]]) {
  const oldIndex = new Map(records.map(symbol => [symbol.normalize("NFC"), symbol]));
  const newIndex = new Map(records.map(symbol => [symbol.normalize("NFKC"), symbol]));
  let changed = 0;
  let example;
  const code = symbol => "U+" + symbol.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
  for (const query of symbols) {
    const before = oldIndex.get(query.normalize("NFC"));
    const after = newIndex.get(query.normalize("NFKC"));
    if (before !== after) {
      changed++;
      example ??= { query: code(query), before: code(before), after: code(after) };
    }
  }
  console.log(JSON.stringify({ order, queries: symbols.length, changed, example }));
}

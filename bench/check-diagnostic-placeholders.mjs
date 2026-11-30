import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const [sourceFile, archive, runtimeKeyFile] = process.argv.slice(2);
if (!sourceFile || !archive) throw Error('Usage: node bench/check-diagnostic-placeholders.mjs en.json package.tgz [runtime-keys.json]');
const catalog = JSON.parse(readFileSync(sourceFile, 'utf8').replace(/^\uFEFF/, ''));
const english = new Map(Object.entries(catalog).map(([message, {code}]) => [code, message]));
const runtimeKeys = runtimeKeyFile ? JSON.parse(readFileSync(runtimeKeyFile, 'utf8').replace(/^\uFEFF/, '')) : null;
if (runtimeKeys && (Object.keys(runtimeKeys).length !== english.size ||
    [...english.keys()].some(code => !runtimeKeys[code]?.endsWith('_' + code)))) {
  throw Error('Runtime keys must cover the source diagnostics exactly');
}
const tar = (...args) => execFileSync('tar', args, {encoding:'utf8', maxBuffer:16 * 1024 * 1024});
const members = tar('-tf', archive).split(/\r?\n/).filter(name => /^package\/lib\/[\w-]+\/diagnosticMessages\.generated\.json$/.test(name));
if (!members.length) throw Error('No translated diagnostic catalogs in archive');
function slots(message) {
  return [...message.matchAll(/\{(\d+)\}/g)].map(match => match[1]).sort();
}
const totals = {locales:members.length, sourceMessages:english.size, compared:0, missing:0, missingEntries:[], unexpected:0, differences:[]};
if (runtimeKeys) totals.staleKeys = [];
for (const member of members) {
  const locale = member.split('/')[2];
  const localized = JSON.parse(tar('-xOf', archive, member).replace(/^\uFEFF/, ''));
  const seen = new Set();
  for (const [key, translation] of Object.entries(localized)) {
    const code = Number(key.match(/_(\d+)$/)?.[1]);
    if (!english.has(code)) { totals.unexpected++; continue; }
    if (seen.has(code)) throw Error('Duplicate diagnostic ' + code + ' in ' + locale);
    seen.add(code);
    if (runtimeKeys && runtimeKeys[code] !== key) {
      totals.staleKeys.push({locale, code, expected:runtimeKeys[code], actual:key});
    }
    totals.compared++;
    const source = english.get(code);
    if (JSON.stringify(slots(source)) !== JSON.stringify(slots(translation))) {
      totals.differences.push({locale, code, source, translation});
    }
  }
  for (const [code, source] of english) {
    if (!seen.has(code)) totals.missingEntries.push({locale, code, source});
  }
}
totals.missing = totals.missingEntries.length;
console.log(JSON.stringify(totals, null, 2));

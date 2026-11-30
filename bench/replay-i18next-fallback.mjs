// Run against a separate installation of i18next@23.16.8.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';

const prefix = process.argv[2];
if (!prefix) throw Error('Pass the npm installation prefix as the first argument.');
const fromPrefix = createRequire(path.resolve(prefix, 'package.json'));
const manifest = JSON.parse(readFileSync(fromPrefix.resolve('i18next/package.json'), 'utf8'));
if (manifest.version !== '23.16.8') throw Error('Expected i18next 23.16.8.');
const i18next = fromPrefix('i18next');
const pl = {items_one: 'jeden', items_few: 'kilka', items_many: 'wiele', items_zero: 'brak'};
const en = {items_one: 'one', items_other: 'items'};
const actual = [];
for (const [variant, catalog] of [['baseline', pl], ['completed', {...pl, items_other: 'items'}]]) {
  const translator = i18next.createInstance();
  await translator.init({lng: 'pl', fallbackLng: 'en', resources: {
    pl: {translation: catalog}, en: {translation: en},
  }});
  for (const count of [0, 1, 2, 5, 1.5]) {
    const {res, usedLng, exactUsedKey} = translator.t('items', {count, returnDetails: true});
    const category = new Intl.PluralRules('pl').select(count);
    const row = [variant, count, category, usedLng, exactUsedKey, res].join(' | ');
    actual.push(row);
    console.log(row);
  }
}

const receipt = JSON.parse(readFileSync(new URL('./receipts/i18next-fallback-review.json', import.meta.url), 'utf8'));
const expected = receipt.input.split(/\r?\n/).slice(1);
assert.deepEqual(actual, expected, 'Lookup results differ from the rows supplied to the worker');

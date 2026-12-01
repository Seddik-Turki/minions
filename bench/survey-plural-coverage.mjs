// Survey base-language tags against the installed ECMA-402 cardinal plural rules.
const codes = [];
for (let length = 2; length <= 3; length++) {
  for (let i = 0; i < 26 ** length; i++) {
    let tag = '';
    let number = i;
    for (let j = 0; j < length; j++) {
      tag = String.fromCharCode(97 + number % 26) + tag;
      number = Math.floor(number / 26);
    }
    codes.push(tag);
  }
}
const supported = Intl.PluralRules.supportedLocalesOf(codes, {localeMatcher: 'lookup'});
const locales = new Set(supported.map(tag => new Intl.PluralRules(tag).resolvedOptions().locale));
const decimalGains = [];
const largeIntegerGains = [];
const ordinalComparison = {differentCategories: [], sameCategoriesDifferentSelection: []};
for (const locale of [...locales].sort()) {
  const rules = new Intl.PluralRules(locale);
  const ordinal = new Intl.PluralRules(locale, {type: 'ordinal'});
  const categories = rule => [...rule.resolvedOptions().pluralCategories].sort().join(',');
  if (categories(rules) !== categories(ordinal)) {
    ordinalComparison.differentCategories.push(locale);
  } else {
    for (let n = 0; n <= 200; n++) {
      if (rules.select(n) !== ordinal.select(n)) {
        ordinalComparison.sameCategoriesDifferentSelection.push([locale, n, rules.select(n), ordinal.select(n)]);
        break;
      }
    }
  }
  const integers = new Set(Array.from({length: 201}, (_, n) => rules.select(n)));
  const decimalOnly = new Set();
  for (let tenth = 1; tenth < 2010; tenth++) {
    if (tenth % 10 === 0) continue;
    const category = rules.select(tenth / 10);
    if (!integers.has(category)) decimalOnly.add(category);
  }
  if (decimalOnly.size) decimalGains.push([locale, [...decimalOnly].sort()]);
  const million = rules.select(1_000_000);
  if (!integers.has(million)) largeIntegerGains.push([locale, million]);
}
const polish = new Intl.PluralRules('pl');
const fixed = new Intl.PluralRules('pl', {minimumFractionDigits: 1});
console.log(JSON.stringify({
  node: process.version, icu: process.versions.icu, cldr: process.versions.cldr,
  resolvedLocales: locales.size, decimalGains, largeIntegerGains, ordinalComparison,
  polish: [0, 1, 2, 5, 1.5, 1.0001].map(value => [value, polish.select(value)]),
  polishOneWithOneVisibleDecimal: fixed.select(1),
}, null, 2));

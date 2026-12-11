import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const [candidate, ...extra] = process.argv.slice(2)
if (extra.length) {
  console.error('Usage: node demo/check-quota.mjs [candidate.cjs]')
  process.exit(2)
}
const { fitsMessage } = require(candidate ? resolve(candidate) : './quota.cjs')
const cases = [
  ['', 0, true],
  ['abc', 2, false], ['abc', 3, true],
  ['\u00e9', 1, false], ['\u00e9', 2, true],
  ['\u{1f642}', 3, false], ['\u{1f642}', 4, true],
  ['e\u0301', 2, false], ['e\u0301', 3, true],
]
let failed = 0
for (const [text, limit, expected] of cases) {
  const actual = fitsMessage(text, limit)
  if (actual !== expected) {
    failed++
    console.error(`fitsMessage(${JSON.stringify(text)}, ${limit}) returned ${String(actual)}, expected ${expected}`)
  }
}
console.log(`${cases.length - failed}/${cases.length} byte-quota checks passed`)
process.exitCode = failed ? 1 : 0

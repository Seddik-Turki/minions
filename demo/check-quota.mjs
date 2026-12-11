import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { parseArgs } from 'node:util'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { values, positionals } = parseArgs({
  options: { lines: { type: 'string' }, limit: { type: 'string' } },
  allowPositionals: true,
})
const [candidate] = positionals
const limit = Number(values.limit)
if (positionals.length > 1 || (values.lines === undefined) !== (values.limit === undefined)
    || (values.lines !== undefined && (!values.lines || !/^\d+$/.test(values.limit) || !Number.isSafeInteger(limit)))) {
  console.error('Usage: node demo/check-quota.mjs [candidate.cjs] [--lines FILE --limit BYTES]')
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
if (values.lines !== undefined) {
  const bytes = Readable.toWeb(createReadStream(values.lines))
  const text = bytes.pipeThrough(new TextDecoderStream('utf-8', { fatal: true, ignoreBOM: true }))
  const input = createInterface({ input: Readable.fromWeb(text), crlfDelay: Infinity })
  let count = 0
  let failed = 0
  for await (const line of input) {
    count++
    const size = Buffer.byteLength(line)
    const expected = size <= limit
    const actual = fitsMessage(line, limit)
    if (actual !== expected) {
      if (!failed) console.error(`Line ${count} has ${size} UTF-8 bytes: returned ${String(actual)}, expected ${expected}`)
      failed++
    }
  }
  console.log(`${count - failed}/${count} corpus lines passed at ${limit} bytes`)
  process.exitCode = failed ? 1 : 0
} else {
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
}

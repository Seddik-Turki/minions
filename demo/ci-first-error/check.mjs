import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const [, , stage = 'lint', answerFile, logFile] = process.argv
const fixture = logFile ?? new URL('./ci.log', import.meta.url)
const answer = answerFile ?? new URL('./sample-answer.json', import.meta.url)

const lines = readFileSync(fixture, 'utf8').split(/\r?\n/)
const firstError = lines.findIndex(line => line.startsWith(`[${stage}] ERROR `))
assert.ok(firstError >= 0, `Fixture needs an ERROR line for stage "${stage}"`)

const report = JSON.parse(readFileSync(answer, 'utf8'))
assert.deepEqual(report, { line: firstError + 1, text: lines[firstError] })
console.log(`PASS ${stage} line ${firstError + 1}`)

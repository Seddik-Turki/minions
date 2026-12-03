import {readFileSync} from 'node:fs';

const [file, option, indexText, ...extra] = process.argv.slice(2);
if (!file || extra.length || (option !== undefined && (option !== '--runner-error' || !/^(0|[1-9]\d*)$/.test(indexText)))) {
  throw Error('Usage: node bench/read-playwright-report.mjs REPORT.json [--runner-error ZERO_BASED_INDEX]');
}
const report = JSON.parse(readFileSync(file, 'utf8'));
const counts = {expected: 0, flaky: 0, unexpected: 0, skipped: 0};
const cases = [];
function visit(suites, parentPath) {
  for (const suite of suites) {
    const titlePath = [...parentPath, suite.title];
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        if (!Object.hasOwn(counts, test.status)) throw Error('Unknown Playwright case status: ' + test.status);
        counts[test.status]++;
        if (test.status === 'expected' && test.expectedStatus === 'passed') continue;
        cases.push({
          file: spec.file, line: spec.line, titlePath: [...titlePath, spec.title], specId: spec.id,
          projectId: test.projectId, expectedStatus: test.expectedStatus, outcome: test.status,
          attempts: test.results.map(({retry, status}) => ({retry, status})),
        });
      }
    }
    if (suite.suites) visit(suite.suites, titlePath);
  }
}
visit(report.suites, []);
for (const [status, count] of Object.entries(counts)) {
  if (report.stats?.[status] !== count) throw Error('Incomplete case inventory for ' + status);
}
if (!Array.isArray(report.errors)) throw Error('Missing runner error list');
if (option === '--runner-error') {
  const index = Number(indexText);
  if (!Number.isSafeInteger(index) || index >= report.errors.length) throw Error('Runner error index outside report');
  const {message, value, location} = report.errors[index];
  console.log(JSON.stringify({index, message: message ?? null, value: value ?? null, location: location ?? null}));
} else {
  console.log(JSON.stringify({counts, runnerErrorCount: report.errors.length, cases}));
}

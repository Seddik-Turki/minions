import {readFileSync} from 'node:fs';

if (process.argv.length !== 3) throw Error('Usage: node bench/read-playwright-report.mjs REPORT.json');
const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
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
console.log(JSON.stringify({counts, runnerErrorCount: report.errors.length, cases}));

import {readFileSync} from 'node:fs';
import {Parser} from 'tap-parser';

function summarize(text) {
  const parser = new Parser();
  const failedPoints = [];
  const locations = new WeakMap();
  const problems = [];
  let sourceLine = 0;
  let original = '';
  let bailoutLine = null;
  function observe(scope, ancestors) {
    const pending = [];
    // The pinned parser can defer an assertion until its diagnostic block ends.
    // Capture its original physical location when the parser recognizes the point.
    const parsePoint = scope.parseTestPoint;
    scope.parseTestPoint = function(point, line) {
      pending.push(original.trim() === line.trim() ? sourceLine : null);
      return parsePoint.call(this, point, line);
    };
    scope.on('child', child => observe(child, [...ancestors, child.name]));
    scope.on('assert', result => locations.set(result, {scope, path:[...ancestors,result.name], line:pending.shift() ?? null}));
    scope.on('bailout', () => {
      if (bailoutLine === null && /^\s*Bail out!/i.test(original)) bailoutLine = sourceLine;
    });
    scope.on('complete', result => {
      if (result.bailout) return;
      if (scope.syntheticPlan || scope.planStart === -1) problems.push({path:ancestors,reason:'missing plan'});
      else if (scope.count !== scope.planEnd - scope.planStart + 1) problems.push({path:ancestors,reason:'plan count mismatch'});
      for (const failure of result.failures) {
        if (failure.tapError && failure.tapError !== 'no plan' && failure.tapError !== 'incorrect number of tests')
          problems.push({path:ancestors,reason:failure.tapError});
      }
    });
  }
  observe(parser, []);
  parser.on('fail', result => failedPoints.push(locations.get(result)));
  for (const line of text.split(/\r\n|\n|\r/)) {
    sourceLine++;
    original = line;
    parser.write(line + '\n');
  }
  parser.end();
  const outcome = parser.results;
  // A directive on the parent test point can arrive after every child assertion.
  // Consult the completed parser scopes so identically named siblings stay distinct.
  const failures = failedPoints.filter(({scope}) => {
    for (let current = scope; current; current = current.parent) {
      if (current.closingTestPoint?.skip || current.closingTestPoint?.todo) return false;
    }
    return true;
  }).map(({path, line}) => ({path, line}));
  const state = outcome.bailout ? 'bailed_out' : problems.length ? 'incomplete_or_invalid' : failures.length || (!outcome.ok && !failedPoints.length) ? 'failed' : 'passed';
  return {state,failures,problems,...(outcome.bailout ? {bailoutLine} : {})};
}

try {
  if (process.argv.length !== 3) throw Error('Usage: node report.mjs FILE.tap');
  const text = new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(process.argv[2]));
  console.log(JSON.stringify(summarize(text),null,2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export const prompt = 'Read request-trace.txt. What caused request 7f3a to fail? Return one JSON object with "cause" (the exact cause field value) and "lines" (an array of 1-based line numbers supporting your conclusion).';

export function score(response) {
  const answerCorrect = response?.cause === 'auth_upstream_timeout';
  const lines = response?.lines;
  // Line 8 proves the timeout and is required; line 7 (the dependency call) and line 9 (the resulting
  // failure) are accepted as causal context. Any other line makes the citations incorrect.
  const citationsCorrect = Array.isArray(lines) && lines.includes(8) &&
    lines.every(line => line === 7 || line === 8 || line === 9);
  return {answerCorrect, citationsCorrect, passed: answerCorrect && citationsCorrect};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--prompt') {
    console.log(prompt);
  } else {
    let response;
    try {
      response = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      console.error('Expected a JSON response on stdin.');
    }
    const result = score(response);
    console.log(JSON.stringify(result));
    if (!result.passed) process.exitCode = 1;
  }
}

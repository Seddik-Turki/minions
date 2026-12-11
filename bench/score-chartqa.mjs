import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
function loadPilot() {
  return JSON.parse(readFileSync(new URL('./receipts/chartqa-pilot.json', import.meta.url)));
}

function blindQuestionIds(roster) {
  let ids = roster;
  if (!Array.isArray(roster)) {
    if (!Array.isArray(roster?.images)) throw new Error('Expected a question ID array or an assignment with images');
    ids = roster.images.flatMap(image => {
      if (!Array.isArray(image?.questions)) throw new Error('Expected questions for each assigned image');
      return image.questions.map(question => question?.id);
    });
  }
  if (!ids.every(id => typeof id === 'string') || new Set(ids).size !== ids.length) {
    throw new Error('Expected an array of unique string question IDs');
  }
  return ids;
}

function readAnswers(reply, ids) {
  const text = reply.trim();
  const fence = /^```json\s*([\s\S]*?)\s*```$/.exec(text);
  const pairs = JSON.parse(fence ? fence[1] : text);
  if (!Array.isArray(pairs)) throw new Error('Expected an array of [question ID, answer] pairs');
  const expected = new Set(ids);
  const byId = new Map();
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(value => typeof value === 'string')) {
      throw new Error('Each answer must be a pair of two strings');
    }
    const [id, answer] = pair;
    if (!expected.has(id)) throw new Error(`Unknown question ID: ${id}`);
    if (byId.has(id)) throw new Error(`Repeated question ID: ${id}`);
    byId.set(id, answer);
  }
  for (const id of ids) {
    if (!byId.has(id)) throw new Error(`Missing question ID: ${id}`);
  }
  return byId;
}

function scoreReply(reply, rows) {
  const byId = readAnswers(reply, rows.map(row => row.id));
  const mismatches = [];
  for (const {id, labels} of rows) {
    const answer = byId.get(id);
    if (!labels.includes(answer)) mismatches.push({id, answer, labels});
  }
  return {exact: rows.length - mismatches.length, total: rows.length, mismatches};
}

const args = process.argv.slice(2);
if (args.length) {
  try {
    if (args[0] === '--assignment') {
      const trial = loadPilot();
      if (args.length !== trial.batches.length + 1) throw new Error('Expected one image for each pilot batch');
      const images = trial.batches.map(({imageSha256, rows}, i) => {
        const digest = createHash('sha256').update(readFileSync(args[i + 1])).digest('hex');
        if (digest !== imageSha256) throw new Error(`Image SHA-256 differs at attachment ${i + 1}`);
        return {attachment: i + 1, imageSha256, questions: rows.map(({id, question}) => ({id, question}))};
      });
      console.log(JSON.stringify({instructions: 'Use the numbered attachments. Return [question ID, answer string] pairs in one JSON array. Give numeric magnitudes alone in the displayed units and answer yes/no questions with Yes or No.', images}));
    } else if (args[0] === '--answers' && args.length === 2) {
      const result = scoreReply(readFileSync(args[1], 'utf8'), loadPilot().batches.flatMap(batch => batch.rows));
      console.log(JSON.stringify(result));
      process.exitCode = result.mismatches.length ? 3 : 0;
    } else if (args[0] === '--compare-blind' && args.length === 4) {
      const ids = blindQuestionIds(JSON.parse(readFileSync(args[1], 'utf8')));
      const [left, right] = args.slice(2).map(file => readAnswers(readFileSync(file, 'utf8'), ids));
      const result = {agreed: [], disagreed: []};
      for (const id of ids) {
        if (left.get(id) === right.get(id)) result.agreed.push(id);
        else result.disagreed.push(id);
      }
      console.log(JSON.stringify(result));
    } else if (args[0] === '--compare' && args.length === 4) {
      const rows = JSON.parse(readFileSync(args[1], 'utf8'));
      if (!Array.isArray(rows) || !rows.every(row => typeof row?.id === 'string' &&
          Array.isArray(row.labels) && row.labels.length && row.labels.every(label => typeof label === 'string')) ||
          new Set(rows.map(row => row.id)).size !== rows.length) {
        throw new Error('Expected unique question IDs with nonempty string-label lists');
      }
      const ids = rows.map(row => row.id);
      const [left, right] = args.slice(2).map(file => readAnswers(readFileSync(file, 'utf8'), ids));
      const result = {agreedOnLabel: [], agreedOffLabel: [], disagreed: []};
      for (const {id, labels} of rows) {
        const answer = left.get(id);
        if (answer !== right.get(id)) result.disagreed.push(id);
        else if (labels.includes(answer)) result.agreedOnLabel.push(id);
        else result.agreedOffLabel.push(id);
      }
      console.log(JSON.stringify(result));
    } else {
      throw new Error('Usage: score-chartqa.mjs [--answers FILE | --assignment IMAGE1 IMAGE2 IMAGE3 | --compare ROWS LEFT RIGHT | --compare-blind ROSTER LEFT RIGHT]');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else {
  replay();
}

function replay() {
  const trial = loadPilot();
  let exact = 0, total = 0;
  for (const batch of trial.batches) {
    const result = scoreReply(batch.answer, batch.rows);
    for (const {id, answer, labels} of result.mismatches) console.log(id, {answer, labels});
    exact += result.exact;
    total += result.total;
  }
  console.log({exact, total});

  const tables = trial.transcription.map(run => {
    const fence = /^```json\s*([\s\S]*?)\s*```$/.exec(run.answer.trim());
    const table = JSON.parse(fence ? fence[1] : run.answer);
    assert.deepEqual(table, run.verifiedFromImage);
    return new Map(table.values);
  });
  const [foods, countries, survey] = tables;
  const answers = [
    String(foods.size), (foods.get('Lamb') - foods.get('Corn')).toFixed(2),
    String(countries.size), countries.get('Madagascar') > countries.get('Fiji') ? 'Yes' : 'No',
    String(Math.min(...survey.values())), String(survey.get('2016 active') - survey.get('2015 active'))
  ];
  assert.deepEqual(answers, trial.batches.flatMap(batch => batch.rows.map(row => row.labels[0])));
  console.log('Verified labels and values:', tables.reduce((n, t) => n + t.size, 0));
  console.log('Locally derived:', answers, '(last difference in percentage points)');
}

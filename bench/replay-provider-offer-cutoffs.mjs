import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const fixture = JSON.parse(await readFile(new URL('./receipts/provider-offer-cutoffs.json', import.meta.url), 'utf8'));
const notes = fixture.terminalOutput.split('\n').map(line => {
  const [checkedAt, offerId, offer, scheduledEnd, claim] = line.split(' | ');
  return {source: 'https://example.org/offers', checkedAt, offerId, offer, claim,
    ...(scheduledEnd && {scheduledEnd})};
});
const answer = JSON.parse(fixture.answer);
assert.deepEqual(answer, {rows: fixture.expectedRows});
const home = await mkdtemp(join(tmpdir(), 'minions-offer-replay-'));
try {
  process.env.HOME = process.env.USERPROFILE = home;
  const {saveProviderFinding} = await import('../discovery.mjs');
  const {providerDeadlines} = await import('../provider-sources.mjs');
  const provider = 'fixture-cutoff-replay';
  for (const note of notes) await saveProviderFinding(provider, note);
  for (const [date, offerId, status, lines] of answer.rows) {
    const cited = lines.map(line => notes[line - 1]);
    assert.ok(cited.every(note => note && note.offerId === offerId && note.checkedAt <= date));
    const report = await providerDeadlines(date);
    const matches = row => row.provider === provider && row.offerId === offerId;
    if (status === 'closed') {
      assert.ok(cited.some(note => note.offer === 'paused_or_ended'));
      assert.equal([...report.due, ...report.upcoming].some(matches), false);
      assert.ok(report.closed.some(row => matches(row) && cited.some(note => note.claim === row.claim && note.checkedAt === row.checkedAt)));
    } else {
      assert.equal(status, 'due');
      const reminders = report.due.filter(matches);
      assert.equal(reminders.length, 1);
      assert.ok(cited.some(note => note.scheduledEnd === reminders[0].scheduledEnd && note.checkedAt === reminders[0].checkedAt));
      assert.ok(cited.some(note => note.offer === 'unknown' && note.checkedAt > reminders[0].checkedAt));
    }
  }
  console.log('Verified ' + answer.rows.length + ' worker judgments, cited notes and deadline states.');
} finally {
  await rm(home, {recursive: true, force: true});
}

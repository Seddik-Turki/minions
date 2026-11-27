import {readFile} from 'node:fs/promises';

export async function observations(memory) {
  try { return (await readFile(memory,'utf8')).trim().split('\n').flatMap(line => {
    try {
      const event=JSON.parse(line);
      return event && typeof event==='object' && !Array.isArray(event) ? [event] : [];
    } catch { return []; }
  }); } catch (e) {
    // History only tunes ranking; an unreadable file must not take every tool down.
    if (e.code !== 'ENOENT') process.stderr.write(`free-sidekick: routing history unreadable (${e.code ?? e.message}); continuing without it\n`);
    return [];
  }
}

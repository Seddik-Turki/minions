// Sample instants in UTC order and retain both instants behind each repeated wall-clock reading.
const step = 30 * 60_000;
const start = Date.UTC(2024, 0, 1);
const end = Date.UTC(2025, 0, 1);
for (const zone of ['Australia/Lord_Howe', 'America/New_York', 'Asia/Kolkata']) {
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const seen = new Map();
  const repeated = [];
  for (let instant = start; instant < end; instant += step) {
    const local = format.format(instant);
    if (seen.has(local)) {
      const first = seen.get(local);
      repeated.push({local, first: new Date(first).toISOString(),
        second: new Date(instant).toISOString(), elapsedMinutes: (instant - first) / 60_000});
    } else {
      seen.set(local, instant);
    }
  }
  console.log(JSON.stringify({zone, tzVersion: process.versions.tz, samples: (end - start) / step, repeated}));
}

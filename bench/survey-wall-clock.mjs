import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function matchingInstants(zone, date, clock) {
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const midnight = Date.parse(date + "T00:00:00Z");
  const matches = [];
  // Include the entire local day even when it falls on an adjacent UTC date.
  for (let minutes = -14 * 60; minutes < (24 + 14) * 60; minutes++) {
    const instant = new Date(midnight + minutes * 60000);
    if (formatter.format(instant) === date + " " + clock) matches.push(instant.toISOString());
  }
  return matches;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log("tzdata", process.versions.tz);
  for (const [zone, date, clock] of [
    ["America/New_York", "2024-03-10", "02:15"],
    ["America/New_York", "2024-11-03", "01:45"],
    ["Australia/Lord_Howe", "2024-04-07", "01:45"],
    ["Australia/Lord_Howe", "2024-10-06", "02:15"],
    ["Asia/Kolkata", "2024-11-03", "01:45"],
  ]) {
    console.log(JSON.stringify({zone, date, clock, matches: matchingInstants(zone, date, clock)}));
  }
}

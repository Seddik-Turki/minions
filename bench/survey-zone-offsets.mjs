const probes = [
  "2024-01-15T12:00:00Z", "2024-07-15T12:00:00Z",
  "2024-03-10T06:59:00Z", "2024-03-10T07:00:00Z",
  "2024-11-03T05:59:00Z", "2024-11-03T06:00:00Z",
];
const offsets = ["GMT-05:00", "GMT-04:00", "GMT-05:00", "GMT-04:00", "GMT-04:00", "GMT-05:00"];
const zones = Intl.supportedValuesOf("timeZone");
const counts = Array(probes.length).fill(0);
const matches = [];
for (const timeZone of zones) {
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" });
  const agrees = probes.every((stamp, index) => {
    const parts = formatter.formatToParts(new Date(stamp));
    if (parts.find(part => part.type === "timeZoneName").value !== offsets[index]) return false;
    counts[index]++;
    return true;
  });
  if (agrees) matches.push(timeZone);
}
console.log(JSON.stringify({ tzdata: process.versions.tz, zonesChecked: zones.length, probes, offsets,
  matchingEachPrefix: counts, matches }, null, 2));

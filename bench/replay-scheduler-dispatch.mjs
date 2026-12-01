import { readFileSync } from "node:fs";
const fixture = JSON.parse(readFileSync(new URL("./receipts/scheduler-dispatch-audit.json", import.meta.url)));
const rows = Array.from({ length: fixture.lineCount }, (_, index) =>
  fixture.events[index + 1] ?? ("heartbeat node=" + index % 5 + " seq=" + (index + 1)));
const selected = rows.flatMap((row, index) => {
  const fields = Object.fromEntries(row.split(" ").filter(token => token.includes("=")).map(token => token.split("=")));
  return fields.job === "nightly" && fields.slot === "S1" ? [{ ...fields, line: index + 1 }] : [];
});
for (const [event, key] of [["candidate", "line"], ["dispatch", "dispatch"], ["start", "attempt"], ["complete", "attempt"]]) {
  const matches = selected.filter(row => row.event === event);
  console.log(event, new Set(matches.map(row => row[key])).size, "source lines", matches.map(row => row.line).join(", "));
}

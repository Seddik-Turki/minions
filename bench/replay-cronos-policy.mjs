import { createRequire } from "node:module";
import { resolve } from "node:path";

const directory = process.argv[2];
if (!directory) throw new Error("Supply the directory where cronosjs@1.3.0 is installed");
const require = createRequire(resolve(directory, "package.json"));
const { CronosExpression } = require("cronosjs");
const version = require("cronosjs/package.json").version;
if (version !== "1.3.0") throw new Error("Expected cronosjs@1.3.0");

const timezone = "America/New_York";
for (const [expression, after, options] of [
  ["15 2 * * *", "2024-03-10T05:00:00Z", { missingHour: "skip" }],
  ["15 2 * * *", "2024-03-10T05:00:00Z", { missingHour: "insert" }],
  ["15 2 * * *", "2024-03-10T05:00:00Z", { missingHour: "offset" }],
  ["45 1 * * *", "2024-11-03T04:00:00Z", { skipRepeatedHour: true }],
  ["45 1 * * *", "2024-11-03T04:00:00Z", { skipRepeatedHour: false }],
]) {
  const schedule = CronosExpression.parse(expression, { timezone, ...options });
  const next = schedule.nextNDates(new Date(after), 2).map(date => date.toISOString());
  console.log(JSON.stringify({ timezone, expression, after, options, next }));
}

const repeated = CronosExpression.parse("45 1 * * *", { timezone, skipRepeatedHour: false });
for (const after of ["2024-11-03T05:45:00Z", "2024-11-03T05:45:01Z"]) {
  console.log(JSON.stringify({ after, next: repeated.nextDate(new Date(after)).toISOString() }));
}

-- SQLite 3.46+. Compare six candidate expressions with an arithmetic ISO week key.
WITH RECURSIVE dates(d) AS (
  VALUES ('2000-01-01')
  UNION ALL
  SELECT date(d, '+1 day') FROM dates WHERE d < '2399-12-31'
), thursdays AS (
  SELECT d, date(d, printf('%+d days', 3 - ((CAST(strftime('%w', d) AS INTEGER) + 6) % 7))) AS thu
  FROM dates
), reference AS (
  SELECT d, printf('%s-W%02d', substr(thu, 1, 4), 1 + (CAST(strftime('%j', thu) AS INTEGER) - 1) / 7) AS expected
  FROM thursdays
), candidates AS (
  SELECT 'A' AS id, d, expected, strftime('%Y-W%V', d) AS actual FROM reference
  UNION ALL
  SELECT 'B' AS id, d, expected, strftime('%G-W%V', d) AS actual FROM reference
  UNION ALL
  SELECT 'C' AS id, d, expected, strftime('%G-W%V', d, '-3 days', 'weekday 4') AS actual FROM reference
  UNION ALL
  SELECT 'D' AS id, d, expected, strftime('%G-W%V', d, 'weekday 4') AS actual FROM reference
  UNION ALL
  SELECT 'E' AS id, d, expected, strftime('%G-W%W', d) AS actual FROM reference
  UNION ALL
  SELECT 'F' AS id, d, expected, strftime('%Y', d, '-3 days', 'weekday 4') || strftime('-W%V', d) AS actual FROM reference
)
SELECT id, count(*) AS dates, sum(actual IS NOT expected) AS mismatches,
       min(CASE WHEN actual IS NOT expected THEN d END) AS first_mismatch
FROM candidates GROUP BY id ORDER BY id;

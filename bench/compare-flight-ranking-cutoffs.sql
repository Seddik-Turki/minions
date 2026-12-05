-- Input: nycflights13 flights table with carrier, month and dep_time columns.

-- Which carrier-month leads when a minimum flight count applies?
WITH counts AS (
  SELECT carrier, CAST(month AS INTEGER) AS month, COUNT(*) AS flights,
         SUM(CASE WHEN NULLIF(TRIM(dep_time), '') IS NULL THEN 1 ELSE 0 END) AS missing
  FROM flights GROUP BY carrier, CAST(month AS INTEGER)
), cutoffs(minimum) AS (
  SELECT 1 UNION SELECT flights + 1 FROM counts
), leaders AS (
  SELECT minimum, c.* FROM cutoffs JOIN counts AS c ON c.flights >= minimum
  WHERE NOT EXISTS (
    SELECT 1 FROM counts AS d WHERE d.flights >= minimum
      AND d.missing * c.flights > c.missing * d.flights
  )
)
SELECT carrier, month, missing, flights, MIN(minimum) AS first_minimum,
       flights AS last_minimum
FROM leaders GROUP BY carrier, month, missing, flights
ORDER BY first_minimum, carrier, month;

-- Can a rounded percentage create a tie for first place?
WITH counts AS (
  SELECT carrier, CAST(month AS INTEGER) AS month, COUNT(*) AS flights,
         SUM(CASE WHEN NULLIF(TRIM(dep_time), '') IS NULL THEN 1 ELSE 0 END) AS missing
  FROM flights GROUP BY carrier, CAST(month AS INTEGER)
), cutoffs(minimum) AS (
  SELECT 1 UNION SELECT flights + 1 FROM counts
), slices AS (
  SELECT minimum, LEAD(minimum) OVER (ORDER BY minimum) - minimum AS width
  FROM cutoffs
), eligible AS (
  SELECT s.minimum, s.width, c.*, p.scale,
         (2 * p.scale * c.missing + c.flights) / (2 * c.flights) AS displayed
  FROM slices s JOIN counts c ON c.flights >= s.minimum
  CROSS JOIN (SELECT 100 AS scale UNION ALL SELECT 1000 UNION ALL SELECT 10000) p
), ranked AS (
  SELECT *, MAX(displayed) OVER (PARTITION BY minimum, scale) AS best
  FROM eligible
), ties AS (
  SELECT minimum, scale, width FROM ranked r
  WHERE displayed = best AND EXISTS (
    SELECT 1 FROM counts d WHERE d.flights >= r.minimum
      AND d.missing * r.flights > r.missing * d.flights
  )
  GROUP BY minimum, scale, width
)
SELECT p.scale, COUNT(t.minimum) AS affected_sets,
       COALESCE(SUM(t.width), 0) AS affected_integer_minima
FROM (SELECT DISTINCT scale FROM eligible) p LEFT JOIN ties t USING (scale)
GROUP BY p.scale ORDER BY p.scale;

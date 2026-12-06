-- Run against the 2013 nycflights13 flights table. Each statement returns one row.
-- Full-year service under each single-airport outage
WITH months AS (
  SELECT carrier, dest, CAST(month AS INTEGER) AS m,
         MAX(origin = 'EWR') AS e, MAX(origin = 'JFK') AS j, MAX(origin = 'LGA') AS l
  FROM flights WHERE CAST(year AS INTEGER) = 2013
  GROUP BY carrier, dest, CAST(month AS INTEGER)
), year_round AS (
  SELECT carrier, dest, MIN(j OR l) AS without_ewr,
         MIN(e OR l) AS without_jfk, MIN(e OR j) AS without_lga,
         MAX(e) + MAX(j) + MAX(l) AS airports_seen
  FROM months GROUP BY carrier, dest HAVING COUNT(*) = 12
)
SELECT COUNT(*) AS total,
       COUNT(*) FILTER (WHERE without_ewr) AS without_ewr,
       COUNT(*) FILTER (WHERE without_jfk) AS without_jfk,
       COUNT(*) FILTER (WHERE without_lga) AS without_lga,
       COUNT(*) FILTER (WHERE without_ewr AND without_jfk AND without_lga) AS survive_any_one,
       COUNT(*) FILTER (WHERE airports_seen >= 2) AS seen_at_multiple_airports
FROM year_round;

-- Scheduled coverage for each carrier, destination and day
WITH daily AS (
  SELECT carrier, dest, month, day, COUNT(DISTINCT origin) AS airports
  FROM flights WHERE CAST(year AS INTEGER) = 2013
  GROUP BY carrier, dest, month, day
), monthly AS (
  SELECT carrier, dest, month, COUNT(DISTINCT origin) AS airports
  FROM flights WHERE CAST(year AS INTEGER) = 2013
  GROUP BY carrier, dest, month
), eligible AS (
  SELECT carrier, dest FROM monthly GROUP BY carrier, dest
  HAVING COUNT(*) = 12 AND MIN(airports) >= 2
), per_pair AS (
  SELECT carrier, dest, COUNT(*) AS scheduled_days,
         SUM(airports = 1) AS single_origin_days
  FROM daily JOIN eligible USING (carrier, dest) GROUP BY carrier, dest
)
SELECT COUNT(*) AS pairs, COUNT(*) FILTER (WHERE single_origin_days = 0) AS covered_on_every_scheduled_day,
       COALESCE(SUM(scheduled_days), 0) AS pair_days, COALESCE(SUM(single_origin_days), 0) AS exposed_pair_days
FROM per_pair;

-- Coverage for departures with a recorded time
WITH monthly AS (
  SELECT carrier, dest, month, COUNT(DISTINCT origin) AS airports
  FROM flights WHERE CAST(year AS INTEGER) = 2013 GROUP BY carrier, dest, month
), eligible AS (
  SELECT carrier, dest FROM monthly GROUP BY carrier, dest
  HAVING COUNT(*) = 12 AND MIN(airports) >= 2
), daily AS (
  SELECT carrier, dest, month, day, COUNT(DISTINCT origin) AS scheduled,
         COUNT(DISTINCT CASE WHEN NULLIF(TRIM(dep_time), '') IS NOT NULL
                             THEN origin END) AS departed
  FROM flights JOIN eligible USING (carrier, dest)
  WHERE CAST(year AS INTEGER) = 2013 GROUP BY carrier, dest, month, day
)
SELECT COUNT(*) AS scheduled_pairs, COUNT(*) FILTER (WHERE min_scheduled >= 2) AS scheduled_backup,
       COUNT(*) FILTER (WHERE min_departed >= 2) AS recorded_backup,
       COALESCE(SUM(zero_days), 0) AS days_without_recorded_departure,
       COALESCE(SUM(lost_backup_days), 0) AS days_losing_scheduled_backup
FROM (
  SELECT carrier, dest, MIN(scheduled) AS min_scheduled, MIN(departed) AS min_departed,
         SUM(departed = 0) AS zero_days,
         SUM(scheduled >= 2 AND departed < 2) AS lost_backup_days
  FROM daily GROUP BY carrier, dest
);

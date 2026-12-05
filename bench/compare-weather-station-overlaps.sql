-- Input: pinned nycflights13 weather table; one expected record per airport-hour.
-- Flags in each output row describe the exact set of missing stations.
WITH RECURSIVE hours(hour, last_hour) AS (
  SELECT MIN(unixepoch(time_hour)), MAX(unixepoch(time_hour)) FROM weather
  HAVING COUNT(time_hour) > 0
  UNION ALL SELECT hour + 3600, last_hour FROM hours WHERE hour < last_hour
), observed AS (
  SELECT unixepoch(time_hour) AS hour, MAX(origin = 'EWR') AS ewr,
         MAX(origin = 'JFK') AS jfk, MAX(origin = 'LGA') AS lga
  FROM weather GROUP BY unixepoch(time_hour)
), patterns AS (
  SELECT 1 - COALESCE(ewr, 0) AS missing_ewr,
         1 - COALESCE(jfk, 0) AS missing_jfk,
         1 - COALESCE(lga, 0) AS missing_lga
  FROM hours LEFT JOIN observed USING (hour)
)
SELECT missing_ewr, missing_jfk, missing_lga, COUNT(*) AS hours
FROM patterns GROUP BY missing_ewr, missing_jfk, missing_lga
ORDER BY missing_ewr, missing_jfk, missing_lga;

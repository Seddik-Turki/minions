-- Input: weather table with one row per origin and time_hour (UTC).
-- Each airport uses the same inclusive window bounded by the whole archive.
WITH RECURSIVE hours(hour, last_hour) AS (
  SELECT MIN(unixepoch(time_hour)), MAX(unixepoch(time_hour)) FROM weather
  UNION ALL SELECT hour + 3600, last_hour FROM hours WHERE hour < last_hour
), stations AS (
  SELECT DISTINCT origin FROM weather
), slots AS (
  SELECT s.origin, h.hour, w.time_hour IS NOT NULL AS present,
         NULLIF(TRIM(w.temp), '') IS NULL AS temp_missing,
         NULLIF(TRIM(w.wind_gust), '') IS NULL AS gust_missing,
         NULLIF(TRIM(w.pressure), '') IS NULL AS pressure_missing
  FROM stations s CROSS JOIN hours h
  LEFT JOIN weather w ON w.origin = s.origin
    AND w.time_hour = strftime('%Y-%m-%dT%H:%M:%SZ', h.hour, 'unixepoch')
), coverage AS (
  SELECT *, SUM(present) OVER (PARTITION BY hour) AS reporting_stations FROM slots
)
SELECT origin, COUNT(*) AS slots, SUM(1-present) AS absent_records,
       SUM(reporting_stations = 0) AS hours_absent_everywhere,
       SUM(present * temp_missing) AS blank_temperature_on_present_rows,
       SUM(present * gust_missing) AS blank_gust_on_present_rows,
       SUM(present * pressure_missing) AS blank_pressure_on_present_rows
FROM coverage GROUP BY origin ORDER BY origin;

-- Consecutive hours with no station reporting, within the observed interval.
WITH observed AS (
  SELECT DISTINCT unixepoch(time_hour) AS hour FROM weather
), adjacent AS (
  SELECT LAG(hour) OVER (ORDER BY hour) AS previous_hour, hour FROM observed
)
SELECT strftime('%Y-%m-%dT%H:%M:%SZ', previous_hour + 3600, 'unixepoch') AS first_missing,
       strftime('%Y-%m-%dT%H:%M:%SZ', hour - 3600, 'unixepoch') AS last_missing,
       (hour - previous_hour) / 3600 - 1 AS missing_hour_count
FROM adjacent WHERE hour - previous_hour > 3600 ORDER BY hour;

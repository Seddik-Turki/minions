-- Inputs: weather and flights with origin and time_hour in canonical UTC text.
WITH station_hours AS (
  SELECT DISTINCT origin, time_hour FROM weather
), hours AS (
  SELECT DISTINCT time_hour FROM station_hours
), bounds AS (
  SELECT MIN(time_hour) AS first_hour, MAX(time_hour) AS last_hour FROM hours
), classified AS (
  SELECT CASE
    WHEN f.time_hour IS NULL OR TRIM(f.time_hour) = '' THEN 'unknown_schedule_hour'
    WHEN first_hour IS NULL THEN 'no_weather_history'
    WHEN f.time_hour < first_hour OR f.time_hour > last_hour THEN 'outside_weather_interval'
    WHEN h.time_hour IS NULL THEN 'all_stations_absent'
    WHEN s.time_hour IS NULL THEN 'origin_station_absent'
    ELSE 'matched' END AS coverage
  FROM flights f CROSS JOIN bounds
  LEFT JOIN hours h ON h.time_hour = f.time_hour
  LEFT JOIN station_hours s ON s.origin = f.origin AND s.time_hour = f.time_hour
)
SELECT coverage, COUNT(*) AS scheduled_flights FROM classified
GROUP BY coverage ORDER BY coverage;

-- Keep gaps even when no flights were scheduled during them.
WITH hours AS (
  SELECT DISTINCT unixepoch(time_hour) AS hour FROM weather
), adjacent AS (
  SELECT hour, LAG(hour) OVER (ORDER BY hour) AS previous_hour FROM hours
), gaps AS (
  SELECT strftime('%Y-%m-%dT%H:%M:%SZ', previous_hour + 3600, 'unixepoch') AS first_missing,
         strftime('%Y-%m-%dT%H:%M:%SZ', hour - 3600, 'unixepoch') AS last_missing,
         (hour - previous_hour) / 3600 - 1 AS missing_hours
  FROM adjacent WHERE hour - previous_hour > 3600
), departures AS (
  SELECT time_hour, COUNT(*) AS n FROM flights GROUP BY time_hour
)
SELECT first_missing, last_missing, missing_hours, COALESCE(SUM(n), 0) AS scheduled_flights
FROM gaps LEFT JOIN departures ON departures.time_hour BETWEEN first_missing AND last_missing
GROUP BY first_missing, last_missing, missing_hours ORDER BY first_missing;

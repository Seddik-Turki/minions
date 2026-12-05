-- Import nycflights13 flights.csv into flights. Delay is an integer number of minutes.
WITH daily AS (
  SELECT carrier, year, month, day,
         COUNT(NULLIF(arr_delay, '')) AS observed,
         SUM(CASE WHEN NULLIF(arr_delay, '') IS NOT NULL
                       AND CAST(arr_delay AS INTEGER) <= 95 THEN 1 ELSE 0 END) AS within_limit
  FROM flights
  GROUP BY carrier, year, month, day
), annual AS (
  SELECT carrier, SUM(observed) AS arrivals, SUM(within_limit) AS within_limit,
         COUNT(*) AS scheduled_days,
         SUM(CASE WHEN observed > 0 THEN 1 ELSE 0 END) AS measured_days,
         SUM(CASE WHEN observed > 0 AND 100 * within_limit >= 95 * observed THEN 1 ELSE 0 END) AS passing_days
  FROM daily
  GROUP BY carrier
)
SELECT carrier, arrivals, within_limit, scheduled_days, measured_days, passing_days,
       CASE WHEN arrivals > 0 THEN 100 * within_limit >= 95 * arrivals END AS arrival_target_met,
       CASE WHEN measured_days > 0 THEN 100 * passing_days >= 95 * measured_days END AS day_target_met
FROM annual
ORDER BY carrier;

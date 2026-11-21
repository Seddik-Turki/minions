const { delayMicroseconds } = require('./units.cjs');

function scheduleRetry(callback, delayMs, schedule = setTimeout) {
  return schedule(callback, delayMicroseconds(delayMs));
}

module.exports = { scheduleRetry };

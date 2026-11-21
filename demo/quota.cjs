const { countCodePoints } = require('./text.cjs');

function fitsMessage(message, byteLimit) {
  return countCodePoints(message) <= byteLimit;
}

module.exports = { fitsMessage };

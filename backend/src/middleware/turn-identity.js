'use strict';

const { body, validationResult } = require('express-validator');
const { normalizeTurnIdentifier } = require('../utils/turn-identifier');

// A rejected request must not acquire a controller or touch the turn
// ledger. Reject without echoing any of its text or malformed key.
function rejectInvalidTurn(req, res, next) {
  const errors = validationResult(req);
  if (errors.isEmpty()) return next();
  return res.status(400).json({ errors: errors.array().map(({ value, ...error }) => error) });
}

const turnIdentifier = (name, normalize = normalizeTurnIdentifier) =>
  body(name).optional().custom((value, { req }) => Boolean(normalize(value, req))).bail().trim();

module.exports = { rejectInvalidTurn, turnIdentifier };

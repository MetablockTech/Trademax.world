const CorporateAction = require('../models/CorporateAction');
const Instrument = require('../models/Instrument');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const { TYPES, defaultSquareOffAt } = require('../services/corporateActions.service');

// List corporate actions (optional ?symbol= / ?applied=true|false).
const list = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.symbol) filter.symbol = String(req.query.symbol).toUpperCase();
  if (req.query.applied === 'true' || req.query.applied === 'false') filter.applied = req.query.applied === 'true';
  const items = await CorporateAction.find(filter).sort({ exDate: -1 }).limit(200).lean();
  sendSuccess(res, items);
});

/**
 * The square-off time an admin sent, checked against the ex-date.
 *   undefined → the default (15:00 IST, last weekday before the ex-date)
 *   null / '' → no square-off for this action
 */
function parseSquareOffAt(raw, exDate) {
  if (raw === undefined) return defaultSquareOffAt(exDate);
  if (raw === null || raw === '') return null;
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) throw new AppError('squareOffAt is not a valid date/time', 400, 'VALIDATION_ERROR');
  if (at >= exDate) throw new AppError('The square-off time must be before the ex-date', 400, 'VALIDATION_ERROR');
  return at;
}

// Create one. SPLIT/BONUS need ratioFrom+ratioTo; DIVIDEND needs amount (per
// share); MERGER/DEMERGER/LOT_SIZE_CHANGE need nothing more (recorded only).
// Adjusting types are applied by the background worker on/after exDate.
const create = asyncHandler(async (req, res) => {
  const { symbol, type, ratioFrom, ratioTo, amount, exDate, note, squareOffAt } = req.body;
  if (!symbol || !type || !exDate) throw new AppError('symbol, type, exDate required', 400);
  if (!TYPES.includes(type)) throw new AppError(`type must be one of ${TYPES.join(', ')}`, 400);

  const sym = String(symbol).toUpperCase();
  const inst = await Instrument.findOne({ symbol: sym }).lean();
  if (!inst) throw new AppError(`Unknown instrument ${sym}`, 404);

  if (type === 'DIVIDEND') {
    if (!(Number(amount) > 0)) throw new AppError('amount (per share) > 0 required for DIVIDEND', 400);
  } else if (type === 'SPLIT' || type === 'BONUS') {
    if (!(Number(ratioFrom) > 0) || !(Number(ratioTo) > 0)) {
      throw new AppError('ratioFrom and ratioTo (> 0) required for SPLIT/BONUS', 400);
    }
  }

  const ex = new Date(exDate);
  if (Number.isNaN(ex.getTime())) throw new AppError('exDate is not a valid date', 400, 'VALIDATION_ERROR');

  const ca = await CorporateAction.create({
    symbol: sym, type,
    ratioFrom: Number(ratioFrom) || 1,
    ratioTo: Number(ratioTo) || 1,
    amount: amount != null ? String(amount) : '0',
    exDate: ex,
    squareOffAt: parseSquareOffAt(squareOffAt, ex),
    note: note || '',
    createdBy: req.userId || null,
  });
  sendSuccess(res, ca, 201);
});

// Move (or clear) the square-off time / note of a not-yet-applied action —
// e.g. when a market holiday falls on the default day.
const update = asyncHandler(async (req, res) => {
  const ca = await CorporateAction.findById(req.params.id);
  if (!ca) throw new AppError('Corporate action not found', 404);
  if (ca.applied) throw new AppError('Cannot change an already-applied corporate action', 400);
  if ('squareOffAt' in (req.body || {})) ca.squareOffAt = parseSquareOffAt(req.body.squareOffAt, ca.exDate);
  if (typeof req.body?.note === 'string') ca.note = req.body.note;
  await ca.save();
  sendSuccess(res, ca);
});

// Delete a not-yet-applied action.
const remove = asyncHandler(async (req, res) => {
  const ca = await CorporateAction.findById(req.params.id);
  if (!ca) throw new AppError('Corporate action not found', 404);
  if (ca.applied) throw new AppError('Cannot delete an already-applied corporate action', 400);
  await ca.deleteOne();
  sendSuccess(res, { deleted: true });
});

module.exports = { list, create, update, remove };

/**
 * corporateActions.service — the parts of a corporate action that are not the
 * on-ex-date adjustment itself (that is backgroundWorker.applyCorporateActions).
 *
 * The broker's terms: "In the event of a Dividend, Bonus, Merger, Demerger or
 * Lot Size Change, all open positions in the affected script may be squared
 * off before the Ex-Date at the prevailing Bid/Ask price."
 *
 * So each corporate action carries a `squareOffAt` — the moment, before its
 * ex-date, from which positions in that symbol are squared off and new ones
 * refused. It defaults to 15:00 IST on the last weekday before the ex-date
 * (cash equity closes 15:30 IST) and the platform can move it, e.g. around a
 * holiday. Whether a broker squares off at all is its own Trading Rule
 * (`corporateActionSquareOff`); the action only says when.
 */

// Adjusting types change open positions on the ex-date (worker). The others
// are recorded only so the square-off above can act on them.
const ADJUSTING_TYPES = Object.freeze(['SPLIT', 'BONUS', 'DIVIDEND']);
const RECORD_ONLY_TYPES = Object.freeze(['MERGER', 'DEMERGER', 'LOT_SIZE_CHANGE']);
const TYPES = Object.freeze([...ADJUSTING_TYPES, ...RECORD_ONLY_TYPES]);

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const SQUARE_OFF_IST = { h: 15, m: 0 };

/**
 * 15:00 IST on the last weekday before the ex-date's IST calendar day.
 * Holidays are not known here — the admin moves the time when one falls.
 * @param {Date|string|number} exDate
 * @returns {Date}
 */
function defaultSquareOffAt(exDate) {
  const ex = new Date(exDate);
  if (Number.isNaN(ex.getTime())) throw new Error('defaultSquareOffAt: invalid exDate');
  // The ex-date's calendar day in IST, read through getUTC* on a shifted copy.
  const ist = new Date(ex.getTime() + IST_OFFSET_MS);
  const day = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
  do {
    day.setUTCDate(day.getUTCDate() - 1);
  } while (day.getUTCDay() === 0 || day.getUTCDay() === 6);
  // 15:00 IST on that day, back in UTC.
  return new Date(day.getTime() + (SQUARE_OFF_IST.h * 60 + SQUARE_OFF_IST.m) * 60 * 1000 - IST_OFFSET_MS);
}

/**
 * The not-yet-applied corporate action whose square-off window [squareOffAt,
 * exDate) covers `at` for this symbol, or null. Earliest ex-date first.
 */
async function findSquareOffWindow(symbol, at = new Date()) {
  if (!symbol) return null;
  const CorporateAction = require('../models/CorporateAction');
  return CorporateAction.findOne({
    symbol: String(symbol).toUpperCase(),
    applied: false,
    squareOffAt: { $ne: null, $lte: at },
    exDate: { $gt: at },
  }).sort({ exDate: 1 }).lean();
}

const TYPE_LABELS = Object.freeze({
  SPLIT: 'split',
  BONUS: 'bonus',
  DIVIDEND: 'dividend',
  MERGER: 'merger',
  DEMERGER: 'demerger',
  LOT_SIZE_CHANGE: 'lot size change',
});

/** "dividend", "lot size change" — for messages to clients. */
const typeLabel = (type) => TYPE_LABELS[type] || String(type || '').toLowerCase();

/** "26 Nov 2026" in IST — the ex-date as the client knows it. */
function exDateLabel(exDate) {
  const d = new Date(new Date(exDate).getTime() + IST_OFFSET_MS);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

module.exports = {
  ADJUSTING_TYPES,
  RECORD_ONLY_TYPES,
  TYPES,
  defaultSquareOffAt,
  findSquareOffWindow,
  typeLabel,
  exDateLabel,
};

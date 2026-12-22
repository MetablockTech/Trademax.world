/**
 * tradingRules.service — the broker's house rules on top of the order engine.
 *
 * These are the rules a broker writes into its terms ("pending orders are not
 * accepted in the first minute", "no position may be held for more than two
 * weeks", "auto square-off when margin falls to 10%", "at least 10 trades a
 * week", "hedging is prohibited"). Every rule is ON at the client spec's
 * values (DEFAULTS below) until the broker saves its own; the broker can then
 * change or turn off each one (0 = off) in Admin → Trading Rules.
 *
 * Stored per broker under the systemSettings key 'tradingRules.config' (a
 * TENANT_KEY): a white-label broker sets its own, and a broker that has not
 * gets the defaults below, never the platform's values. A field the stored
 * value does not carry (null, blank, or a rule added after the broker saved)
 * takes its default too.
 *
 *   openingPendingBlockMinutes  default 1, 0 = off. For N minutes after a
 *                               session opens, only MARKET orders are accepted
 *                               (pending LIMIT / STOP orders are refused).
 *   maxHoldingDays              default 14, 0 = off. A position open longer
 *                               than this is squared off by the worker at the
 *                               market price (close reason MAX_HOLDING_PERIOD).
 *   stopOutLevel                default 10. Margin level % (equity ÷ used
 *                               margin × 100) at or below which the worker
 *                               squares off positions, largest loser first.
 *                               0 = only the zero-equity wipe-out remains.
 *   marginCallLevel             default 50. Margin level % at which the client
 *                               is warned; always kept above the stop-out.
 *                               (Neither level reads DEFAULT_STOP_OUT_LEVEL /
 *                               DEFAULT_MARGIN_CALL_LEVEL any more: the code
 *                               default wins unless the broker sets a value.)
 *   minWeeklyTrades             default 10, 0 = off. Accounts with fewer
 *                               filled trades in the last 7 days are listed in
 *                               Trading Rules → Weekly activity. Nothing is
 *                               done to them automatically — the broker decides.
 *   blockAdvanceStopLoss        default 1 (on), 0 = off. "Advance Stop Loss
 *                               orders are not permitted": a STOP order that
 *                               would OPEN a position (Buy Stop / Sell Stop) is
 *                               refused. A stop loss on an open position — the
 *                               position's SL, or a reduce-only STOP — passes.
 *   corporateActionSquareOff    default 1 (on), 0 = off. Open positions in a
 *                               symbol with a corporate action are squared off
 *                               from the action's squareOffAt until its
 *                               ex-date, and new positions there are refused
 *                               (services/corporateActions.service; worker
 *                               step corpActionSquareOff, close reason
 *                               CORPORATE_ACTION).
 *   blockHedging                default 1 (on), 0 = off. "Hedging is
 *                               prohibited": the engine runs in hedge mode (a
 *                               SELL on a symbol held long opens a separate
 *                               SHORT), so with the rule on an order that
 *                               would open a position opposite to an open one
 *                               in the same symbol on the same account is
 *                               refused (HEDGING_NOT_PERMITTED) — at placement
 *                               and again when a pending order triggers.
 *                               Closing / reducing a position is unaffected.
 */
const systemSettings = require('./systemSettings.service');
const { AppError } = require('../utils/errors');

const KEY = 'tradingRules.config';

// The client spec's values ("Project – Forex MT5" terms). In force for every
// broker that has not saved its own; Admin → Trading Rules changes them.
const DEFAULTS = Object.freeze({
  openingPendingBlockMinutes: 1,
  maxHoldingDays: 14,
  stopOutLevel: 10,
  marginCallLevel: 50,
  minWeeklyTrades: 10,
  blockAdvanceStopLoss: 1,
  corporateActionSquareOff: 1,
  blockHedging: 1,
});

// field → [min, max, wholeNumber]
const LIMITS = {
  openingPendingBlockMinutes: [0, 120, true],
  maxHoldingDays: [0, 3650, true],
  stopOutLevel: [0, 1000, false],
  marginCallLevel: [0, 1000, false],
  minWeeklyTrades: [0, 10000, true],
  // On/off switches: 0 or 1.
  blockAdvanceStopLoss: [0, 1, true],
  corporateActionSquareOff: [0, 1, true],
  blockHedging: [0, 1, true],
};

const isBlank = (v) => v === null || v === undefined || v === '';

/**
 * Every field present, numbers only. Anything missing, blank or broken → its
 * default — so a broker that saved before a rule existed gets that rule's
 * default, and a level saved blank ("no value chosen") gets the code default.
 */
function normalize(raw) {
  const out = { ...DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    const v = raw[k];
    if (isBlank(v)) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n >= min && n <= max) out[k] = n;
  }
  return out;
}

/**
 * Validate an admin's input. Refuses (does not clamp) a bad value, so what the
 * admin typed is what is enforced. A field left out or blank is saved as its
 * default.
 */
function validate(body) {
  const b = body || {};
  const out = {};
  for (const [k, [min, max, whole]] of Object.entries(LIMITS)) {
    const v = b[k];
    if (isBlank(v)) {
      out[k] = DEFAULTS[k];
      continue;
    }
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) {
      throw new AppError(`${k} must be a number from ${min} to ${max}.`, 400, 'VALIDATION_ERROR');
    }
    if (whole && !Number.isInteger(n)) {
      throw new AppError(`${k} must be a whole number.`, 400, 'VALIDATION_ERROR');
    }
    out[k] = n;
  }
  if (out.marginCallLevel <= out.stopOutLevel) {
    throw new AppError('The margin-call level must be above the stop-out level.', 400, 'VALIDATION_ERROR');
  }
  return out;
}

/** The rules in force for a broker (the request's, unless tenantId says otherwise). */
async function getRules(opts = {}) {
  return normalize(await systemSettings.getSetting(KEY, opts));
}

/** Has the broker saved its own rules (false = it runs on DEFAULTS)? */
async function hasSavedRules(opts = {}) {
  const raw = await systemSettings.getSetting(KEY, opts);
  return !!(raw && typeof raw === 'object' && Object.keys(raw).length);
}

async function setRules(body, updatedBy) {
  const next = validate(body);
  await systemSettings.setSetting(KEY, next, updatedBy);
  return normalize(next);
}

/**
 * The levels shown as defaults on the admin page. Kept under its old name for
 * callers; it no longer reads the DEFAULT_* env vars — the code default wins
 * unless the broker sets a value.
 */
function serverLevels() {
  return { stopOutLevel: DEFAULTS.stopOutLevel, marginCallLevel: DEFAULTS.marginCallLevel };
}

/**
 * The stop-out and margin-call levels a set of rules puts in force. The call
 * level is kept above the stop level: one at or under it would never fire
 * before the square-off.
 */
function effectiveLevels(rules) {
  const r = normalize(rules);
  const stopLevel = r.stopOutLevel;
  let callLevel = r.marginCallLevel;
  if (callLevel <= stopLevel) callLevel = stopLevel + 30;
  return { stopLevel, callLevel };
}

/** Stop-out and margin-call levels for one broker's account. */
async function levelsFor(tenantId) {
  let rules = DEFAULTS;
  try { rules = await getRules({ tenantId: tenantId || null }); } catch (_) { /* the defaults */ }
  return effectiveLevels(rules);
}

/**
 * Pending orders in the opening minutes. MARKET orders always pass; so does
 * anything that only reduces exposure.
 */
async function assertPendingAllowedNow({ instrument, type, isReducing, tenantId, at = new Date() }) {
  if (isReducing || !type || type === 'MARKET') return;
  const rules = await getRules(tenantId !== undefined ? { tenantId } : {});
  const n = rules.openingPendingBlockMinutes;
  if (!n) return;
  const { minutesSinceOpen } = require('./marketHours');
  const since = minutesSinceOpen(instrument, at);
  if (since == null || since >= n) return;
  throw new AppError(
    `Pending orders are not accepted in the first ${n} minute${n === 1 ? '' : 's'} after the market opens. `
    + 'Place a Market order, or try again shortly.',
    400,
    'PENDING_BLOCKED_AT_OPEN'
  );
}

/**
 * Advance stop loss. With the rule on, a STOP order that opens a position
 * (Buy Stop / Sell Stop) is refused; one that only reduces exposure passes.
 */
async function assertAdvanceStopAllowed({ type, isReducing, tenantId }) {
  if (isReducing || type !== 'STOP') return;
  const rules = await getRules(tenantId !== undefined ? { tenantId } : {});
  if (!rules.blockAdvanceStopLoss) return;
  throw new AppError(
    'Advance Stop Loss orders are not permitted. Open the position with a Market or Limit order, '
    + 'then set a stop loss on the open position.',
    400,
    'ADVANCE_STOP_LOSS_NOT_PERMITTED'
  );
}

/**
 * Corporate action ahead. With the rule on, from the action's square-off time
 * until its ex-date the symbol is close-only: positions there are being
 * squared off by the worker, so a new one would only be closed a minute later.
 */
async function assertNoCorporateActionSquareOff({ instrument, isReducing, tenantId, at = new Date() }) {
  if (isReducing || !instrument) return;
  const rules = await getRules(tenantId !== undefined ? { tenantId } : {});
  if (!rules.corporateActionSquareOff) return;
  const corp = require('./corporateActions.service');
  const ca = await corp.findSquareOffWindow(instrument.symbol, at);
  if (!ca) return;
  throw new AppError(
    `${instrument.symbol}: open positions are squared off ahead of the ${corp.typeLabel(ca.type)} `
    + `(ex-date ${corp.exDateLabel(ca.exDate)}). New positions can be opened from the ex-date.`,
    403,
    'CORPORATE_ACTION_CLOSE_ONLY'
  );
}

/**
 * No hedging. With the rule on, an order that would OPEN a position opposite
 * to a position the same trading account holds open in the same symbol is
 * refused. The engine is in hedge mode — a SELL against a held BUY opens a
 * separate SHORT rather than closing the BUY — so the check is on positions,
 * not on netting. An order that only reduces (closeOnly / reduceOnly on the
 * order itself: Close, Partial close, SL/TP, square-offs) always passes.
 */
async function assertNoHedge({ accountId, symbol, side, isReducing, tenantId }) {
  if (isReducing || !accountId || !symbol || (side !== 'BUY' && side !== 'SELL')) return;
  const rules = await getRules(tenantId !== undefined ? { tenantId } : {});
  if (!rules.blockHedging) return;
  const Position = require('../models/Position');
  const held = side === 'BUY' ? 'SELL' : 'BUY';
  const open = await Position.findOne({ accountId, symbol, side: held, status: 'OPEN' }).select('_id').lean();
  if (!open) return;
  throw new AppError(
    `Hedging is not permitted. You hold a ${held} position in ${symbol} on this account — `
    + `close that position instead of opening an opposite ${side}.`,
    400,
    'HEDGING_NOT_PERMITTED'
  );
}

module.exports = {
  KEY,
  DEFAULTS,
  normalize,
  validate,
  getRules,
  hasSavedRules,
  setRules,
  levelsFor,
  effectiveLevels,
  serverLevels,
  assertPendingAllowedNow,
  assertAdvanceStopAllowed,
  assertNoCorporateActionSquareOff,
  assertNoHedge,
};

const Position = require('../models/Position');
const Instrument = require('../models/Instrument');
const { Wallet } = require('../models/Wallet');
const currencyService = require('./currencyService');
const { D, add, sub, mul, div, gt, lt, gte } = require('../utils/decimal');

/**
 * Compute account-level metrics:
 *  Equity = Balance + sum(unrealized P&L of open positions)
 *  Used Margin = sum(position.margin)
 *  Free Margin = Equity - Used Margin
 *  Margin Level % = (Equity / Used Margin) * 100
 */
const calculateAccountMetrics = async (userId, accountId, baseCurrency = 'USD') => {
  // EVERY currency wallet on the account, rolled into baseCurrency.
  //
  // This used to read only the wallet whose currency matched `baseCurrency`.
  // An account funded in its OTHER currency therefore reported balance 0, and
  // that is not merely cosmetic here: it blocked orders with "equity 0", and
  // the liquidation sweep in backgroundWorker reads these same numbers — a
  // fully funded account looked wiped out and was a candidate for stop-out.
  const base = String(baseCurrency || 'USD').toUpperCase();
  const wallets = await Wallet.find({ userId, accountId });
  let balance = '0';
  for (const w of wallets) {
    const amt = w.balance || '0';
    if (String(w.currency || '').toUpperCase() === base) {
      balance = add(balance, amt);
      continue;
    }
    // Cross-currency: normalise through USD, which is the one pair the
    // platform actually quotes.
    const { baseAmount } = await currencyService.toBase(w.currency, amt);
    const inAccountCcy = await currencyService.fromBase(base, baseAmount);
    balance = add(balance, String(inAccountCcy));
  }

  const positions = await Position.find({ accountId, status: 'OPEN' });
  let usedMargin = '0';
  let unrealizedPnl = '0';
  // positionId → the mark this calculation used. A liquidation decided from
  // these numbers must BOOK at these numbers, not at whatever the price has
  // drifted to by the time the closing order executes — otherwise the account
  // settles somewhere other than the zero that triggered the close.
  const marks = {};

  for (const p of positions) {
    const inst = await Instrument.findById(p.instrumentId);
    const markPrice = inst?.lastPrice || p.entryPrice;
    marks[String(p._id)] = String(markPrice);
    const pnl =
      p.side === 'BUY'
        ? mul(sub(markPrice, p.entryPrice), p.quantity)
        : mul(sub(p.entryPrice, markPrice), p.quantity);
    p.unrealizedPnl = pnl; // not saving here to avoid heavy writes; persist via cron
    unrealizedPnl = add(unrealizedPnl, pnl);
    usedMargin = add(usedMargin, p.margin || '0');
  }

  const equity = add(balance, unrealizedPnl);
  const freeMargin = sub(equity, usedMargin);
  const marginLevel = gt(usedMargin, '0') ? mul(div(equity, usedMargin), '100') : '0';

  return { balance, equity, usedMargin, freeMargin, unrealizedPnl, marginLevel, positions, marks };
};

/**
 * Check if account requires margin call or stop-out.
 * Returns { marginCall: bool, stopOut: bool, level: string }
 */
const checkMarginStatus = async (userId, accountId) => {
  const callLevel = Number(process.env.DEFAULT_MARGIN_CALL_LEVEL || 80);
  const stopLevel = Number(process.env.DEFAULT_STOP_OUT_LEVEL || 50);

  const m = await calculateAccountMetrics(userId, accountId);
  if (gt(m.usedMargin, '0')) {
    const lvl = Number(m.marginLevel);
    return {
      marginCall: lvl <= callLevel && lvl > stopLevel,
      stopOut: lvl <= stopLevel,
      level: m.marginLevel,
    };
  }
  return { marginCall: false, stopOut: false, level: m.marginLevel };
};

module.exports = { calculateAccountMetrics, checkMarginStatus };

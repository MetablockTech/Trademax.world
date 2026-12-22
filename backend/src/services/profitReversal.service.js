/**
 * profitReversal.service — take a closed trade's profit back (and give it back).
 *
 * The broker's terms prohibit some trading (jobbing, line trading, arbitrage
 * on a stale price, …) and say "all related profits may be reversed, and the
 * applicable brokerage charges will also be deducted". This is that action:
 *
 *   reverse   debit the trade's realised profit (or a smaller amount the desk
 *             enters) from the client's wallet. The brokerage the trade was
 *             charged is NOT refunded — it stays deducted. The trade stays in
 *             the client's history, marked "Profit reversed".
 *   undo      credit the reversed amount back (a mistake, or a dispute the
 *             client won).
 *
 * Only a CLOSED trade with a profit can be reversed, and only once at a time.
 * The position is claimed atomically before the wallet moves, so two desks
 * pressing Reverse together cannot debit twice. Every movement is an
 * ADJUSTMENT in the wallet ledger, keyed so a retry cannot repeat it.
 *
 * The HTTP layer (adminOrdersController) does the role / scope checks, the
 * audit log and the client notification.
 */
const Position = require('../models/Position');
const TradingAccount = require('../models/TradingAccount');
const { WalletLedger } = require('../models/Wallet');
const walletService = require('./walletService');
const { AppError } = require('../utils/errors');
const { POSITION_STATUS, WALLET_TX_TYPE } = require('../config/constants');

const REASON_MIN = 3;
const REASON_MAX = 300;

const _round = (n) => Math.round(n * 1e8) / 1e8;

/** Currency the trade settled in — its own ledger entry says; else the account's. */
async function _currencyOf(pos) {
  const entry = await WalletLedger.findOne({
    referenceType: 'position', referenceId: pos._id, type: 'TRADE_CLOSE',
  }).select('currency').lean();
  if (entry && entry.currency) return entry.currency;
  const acc = await TradingAccount.findById(pos.accountId).select('baseCurrency').lean();
  return (acc && acc.baseCurrency) || 'USD';
}

async function reverseProfit({ positionId, actorId, reason, amount, now = new Date() }) {
  const why = String(reason || '').trim();
  if (why.length < REASON_MIN) throw new AppError('Write why the profit is being reversed.', 400, 'REVERSAL_REASON_REQUIRED');
  if (why.length > REASON_MAX) throw new AppError(`The reason can be at most ${REASON_MAX} characters.`, 400, 'REVERSAL_REASON_TOO_LONG');

  const pos = await Position.findById(positionId);
  if (!pos) throw new AppError('Trade not found', 404, 'TRADE_NOT_FOUND');
  if (pos.status !== POSITION_STATUS.CLOSED) {
    throw new AppError('Only a closed trade can have its profit reversed.', 409, 'TRADE_NOT_CLOSED');
  }
  if (pos.profitReversal && pos.profitReversal.active) {
    throw new AppError('This trade\'s profit is already reversed.', 409, 'ALREADY_REVERSED');
  }
  const profit = _round(Number(pos.realizedPnl) || 0);
  if (!(profit > 0)) throw new AppError('This trade has no profit to reverse.', 409, 'NO_PROFIT');

  let amt = profit;
  if (amount !== undefined && amount !== null && amount !== '') {
    const a = Number(amount);
    if (!Number.isFinite(a) || a <= 0) throw new AppError('Enter an amount above zero.', 400, 'VALIDATION_ERROR');
    if (a > profit + 1e-9) throw new AppError(`The amount can be at most the trade's profit (${profit}).`, 400, 'VALIDATION_ERROR');
    amt = _round(a);
  }

  const currency = await _currencyOf(pos);
  const count = ((pos.profitReversal && pos.profitReversal.count) || 0) + 1;

  // Claim first: only one reversal can hold the trade.
  const claimed = await Position.findOneAndUpdate(
    { _id: pos._id, status: POSITION_STATUS.CLOSED, 'profitReversal.active': { $ne: true } },
    {
      $set: {
        'profitReversal.active': true,
        'profitReversal.amount': String(amt),
        'profitReversal.currency': currency,
        'profitReversal.reason': why,
        'profitReversal.at': now,
        'profitReversal.by': actorId || null,
        'profitReversal.count': count,
        'profitReversal.undoneAt': null,
        'profitReversal.undoneBy': null,
      },
    },
    { new: true }
  );
  if (!claimed) throw new AppError('This trade\'s profit is already reversed.', 409, 'ALREADY_REVERSED');

  try {
    await walletService.debit({
      userId: pos.userId,
      accountId: pos.accountId,
      currency,
      amount: String(amt),
      type: WALLET_TX_TYPE.ADJUSTMENT,
      referenceType: 'position',
      referenceId: pos._id,
      dedupeKey: `PROFIT_REVERSAL:${pos._id}:${count}`,
      note: `Profit reversed — ${pos.symbol} ${pos.side} — ${why}`,
    });
  } catch (e) {
    // Put the trade back as it was; the wallet did not move.
    await Position.updateOne(
      { _id: pos._id },
      { $set: { 'profitReversal.active': false, 'profitReversal.count': count - 1 } }
    );
    if (e && e.code === 'INSUFFICIENT_FUNDS') {
      throw new AppError(
        `The client's balance is less than ${amt} ${currency}. Enter a smaller amount, or add the shortfall as a separate adjustment.`,
        400,
        'INSUFFICIENT_FUNDS'
      );
    }
    throw e;
  }
  return { position: claimed, amount: amt, currency };
}

async function undoReversal({ positionId, actorId, now = new Date() }) {
  const pos = await Position.findById(positionId);
  if (!pos) throw new AppError('Trade not found', 404, 'TRADE_NOT_FOUND');
  const r = pos.profitReversal;
  if (!r || !r.active) throw new AppError('This trade\'s profit is not reversed.', 409, 'NOT_REVERSED');

  const released = await Position.findOneAndUpdate(
    { _id: pos._id, 'profitReversal.active': true, 'profitReversal.count': r.count },
    { $set: { 'profitReversal.active': false, 'profitReversal.undoneAt': now, 'profitReversal.undoneBy': actorId || null } },
    { new: true }
  );
  if (!released) throw new AppError('This trade changed meanwhile — reload and try again.', 409, 'CONFLICT');

  try {
    await walletService.credit({
      userId: pos.userId,
      accountId: pos.accountId,
      currency: r.currency,
      amount: String(r.amount),
      type: WALLET_TX_TYPE.ADJUSTMENT,
      referenceType: 'position',
      referenceId: pos._id,
      dedupeKey: `PROFIT_REVERSAL_UNDO:${pos._id}:${r.count}`,
      note: `Profit reversal undone — ${pos.symbol} ${pos.side}`,
    });
  } catch (e) {
    await Position.updateOne(
      { _id: pos._id },
      { $set: { 'profitReversal.active': true, 'profitReversal.undoneAt': null, 'profitReversal.undoneBy': null } }
    );
    throw e;
  }
  return { position: released, amount: Number(r.amount), currency: r.currency };
}

module.exports = { reverseProfit, undoReversal, REASON_MAX };

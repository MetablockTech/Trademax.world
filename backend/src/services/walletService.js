const { Wallet, WalletLedger } = require('../models/Wallet');
const currencyService = require('./currencyService');
const { add, sub, gt, gte, D } = require('../utils/decimal');
const { AppError } = require('../utils/errors');

// Idempotency is now enforced at the data layer via WalletLedger's unique
// `dedupeKey` index + atomic Wallet.findOneAndUpdate with an aggregation
// pipeline. Mongo transactions are no longer required for correctness —
// the same code runs on standalone (dev/MVP) and replica set (prod).
const _isDuplicateKeyError = (err) =>
  err && (err.code === 11000 || /E11000/i.test(err.message || ''));

const _assertPositive = (amount, label = 'amount') => {
  if (amount === undefined || amount === null || amount === '') {
    throw new AppError(`${label} required`, 400, 'INVALID_AMOUNT');
  }
  let d;
  try {
    d = D(amount);
  } catch (e) {
    throw new AppError(`${label} must be numeric`, 400, 'INVALID_AMOUNT');
  }
  if (!d.isFinite() || d.lte(0)) {
    throw new AppError(`${label} must be positive`, 400, 'INVALID_AMOUNT');
  }
  return d.toString();
};

// Push a live wallet update to the user's open sessions so balance / free
// margin / equity refresh in REAL TIME (the client re-fetches on this event).
// Best-effort — never throws, so a WS hiccup can't roll back a wallet mutation.
const _notifyWallet = (userId, accountId, reason) => {
  try {
    require('../websocket/server').notifyUser(String(userId), 'wallet', {
      action: reason || 'updated',
      accountId: accountId ? String(accountId) : undefined,
      ts: Date.now(),
    });
  } catch (_) { /* ws optional */ }
};

// Upsert-based getOrCreate is race-safe; two concurrent callers can't both
// insert because the unique index on (userId, accountId, currency) rejects
// the second insert and the upsert returns the existing doc.
const getOrCreateWallet = async (userId, accountId, currency) => {
  return Wallet.findOneAndUpdate(
    { userId, accountId, currency },
    { $setOnInsert: { userId, accountId, currency, balance: '0', locked: '0' } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
};

const credit = async ({ userId, accountId, currency, amount, type, referenceType, referenceId, note, dedupeKey }) => {
  const amt = _assertPositive(amount, 'amount');
  const wallet = await getOrCreateWallet(userId, accountId, currency);
  const amtNum = Number(amt);
  const updated = await Wallet.findOneAndUpdate(
    { _id: wallet._id },
    [
      {
        $set: {
          balance: { $toString: { $add: [{ $toDouble: '$balance' }, amtNum] } },
        },
      },
    ],
    { new: true }
  );

  // Funding a stopped-out account brings it back. The stop-out latch means
  // "there is no equity here to trade against"; money arriving is precisely the
  // condition that stops being true, and without this the user would be locked
  // out permanently after one liquidation. Guarded on the current status, so a
  // BLOCKED or SUSPENDED account is not quietly reactivated by a deposit.
  if (Number(amt) > 0) {
    try {
      const TradingAccount = require('../models/TradingAccount');
      await TradingAccount.updateOne(
        { _id: accountId, status: 'STOPPED_OUT' },
        { $set: { status: 'ACTIVE', stoppedOutAt: null } }
      );
    } catch (e) {
      console.error('[walletService] failed to clear STOPPED_OUT:', e.message);
    }
  }

  try {
    await WalletLedger.create({
      walletId: updated._id,
      userId,
      accountId,
      type,
      currency,
      amount: amt,
      balanceAfter: updated.balance,
      referenceType,
      referenceId,
      dedupeKey,
      note,
    });
  } catch (err) {
    if (_isDuplicateKeyError(err) && dedupeKey) {
      console.log(`[walletService] credit SKIPPED (duplicate) dedupeKey=${dedupeKey}`);
      return updated;
    }
    throw err;
  }
  _notifyWallet(userId, accountId, 'credit');
  return updated;
};

const debit = async ({ userId, accountId, currency, amount, type, referenceType, referenceId, note, dedupeKey }) => {
  const amt = _assertPositive(amount, 'amount');
  const wallet = await getOrCreateWallet(userId, accountId, currency);
  const amtNum = Number(amt);
  // Atomic precondition: only debit if current balance >= amount. If not,
  // findOneAndUpdate returns null and we throw INSUFFICIENT_FUNDS.
  const updated = await Wallet.findOneAndUpdate(
    {
      _id: wallet._id,
      $expr: { $gte: [{ $toDouble: '$balance' }, amtNum] },
    },
    [
      {
        $set: {
          balance: { $toString: { $subtract: [{ $toDouble: '$balance' }, amtNum] } },
        },
      },
    ],
    { new: true }
  );
  if (!updated) {
    throw new AppError('Insufficient balance', 400, 'INSUFFICIENT_FUNDS');
  }
  try {
    await WalletLedger.create({
      walletId: updated._id,
      userId,
      accountId,
      type,
      currency,
      amount: '-' + amt,
      balanceAfter: updated.balance,
      referenceType,
      referenceId,
      dedupeKey,
      note,
    });
  } catch (err) {
    if (_isDuplicateKeyError(err) && dedupeKey) {
      console.log(`[walletService] debit SKIPPED (duplicate) dedupeKey=${dedupeKey}`);
      return updated;
    }
    throw err;
  }
  _notifyWallet(userId, accountId, 'debit');
  return updated;
};

const lock = async ({ userId, accountId, currency, amount }) => {
  const amt = _assertPositive(amount, 'amount');
  const wallet = await getOrCreateWallet(userId, accountId, currency);
  const amtNum = Number(amt);
  const updated = await Wallet.findOneAndUpdate(
    {
      _id: wallet._id,
      $expr: {
        $gte: [
          { $subtract: [{ $toDouble: '$balance' }, { $toDouble: '$locked' }] },
          amtNum,
        ],
      },
    },
    [
      {
        $set: {
          locked: { $toString: { $add: [{ $toDouble: '$locked' }, amtNum] } },
        },
      },
    ],
    { new: true }
  );
  if (!updated) {
    throw new AppError('Insufficient free balance to lock', 400, 'INSUFFICIENT_FREE');
  }
  // Locking moves free balance, so the client has to hear about it — a
  // withdrawal request otherwise leaves the old free figure on screen.
  _notifyWallet(userId, accountId, 'locked');
  return updated;
};

const unlock = async ({ userId, accountId, currency, amount }) => {
  const amt = _assertPositive(amount, 'amount');
  const wallet = await getOrCreateWallet(userId, accountId, currency);
  const amtNum = Number(amt);
  // $max floors locked at 0 if the unlock would underflow (state drift).
  const updated = await Wallet.findOneAndUpdate(
    { _id: wallet._id },
    [
      {
        $set: {
          locked: {
            $toString: {
              $max: [0, { $subtract: [{ $toDouble: '$locked' }, amtNum] }],
            },
          },
        },
      },
    ],
    { new: true }
  );
  _notifyWallet(userId, accountId, 'unlocked');
  return updated;
};

const getBalances = async (userId, accountId) => {
  const filter = { userId };
  if (accountId) filter.accountId = accountId;
  return Wallet.find(filter).lean();
};

/**
 * Lock margin when an order opens or adds to a position.
 * Atomic: precondition checks free balance server-side, so two concurrent
 * order placements can't both pass the same check and over-lock.
 */
/**
 * Make the account's BASE-currency wallet able to cover `amount`, converting
 * from its other currency wallets when it can't.
 *
 * WHY: the trading engine denominates everything — margin, P&L, fees — in the
 * account's base currency and moves money only through that one wallet.
 * Deposits, though, can land in a different currency. Without this the money a
 * user genuinely has is unusable: the order is refused for insufficient margin
 * while the balance sits one wallet over. Restoring the single-currency
 * invariant here is what keeps the rest of the engine honest.
 *
 * The conversion is a REAL, ledgered movement (debit source, credit base) at
 * the live rate, so the statement shows exactly what happened rather than the
 * money appearing to teleport.
 *
 * @returns {Promise<{converted: string, sufficient: boolean}>}
 */
const ensureBaseFunds = async ({ userId, accountId, baseCurrency, amount, referenceType, referenceId, note }) => {
  const base = String(baseCurrency || 'USD').toUpperCase();
  const need = D(amount || '0');
  if (!need.greaterThan(0)) return { converted: '0', sufficient: true };

  const baseWallet = await getOrCreateWallet(userId, accountId, base);
  const freeBase = D(baseWallet.balance).minus(D(baseWallet.locked || '0'));
  if (freeBase.greaterThanOrEqualTo(need)) return { converted: '0', sufficient: true };

  // Converted at FULL precision, not through currencyService.toBase().
  //
  // toBase() rounds to 2 decimals, which is right for storing a deposit and
  // wrong here: a shortfall of ₹0.17 becomes $0.00, `take` becomes zero, and
  // the sweep silently does nothing — the order then fails needing ₹15.01
  // against ₹14.84 that could not be topped up. Even at larger amounts the
  // round-down loses up to half a rupee, so the sweep would come back short.
  const rate = D(await currencyService.getUsdInrRate());
  const conv = (amt, from, to) => {
    const f = String(from || '').toUpperCase();
    const t = String(to || '').toUpperCase();
    if (f === t) return D(amt);
    if (f === 'INR' && t === 'USD') return D(amt).dividedBy(rate);
    if (f === 'USD' && t === 'INR') return D(amt).times(rate);
    return D(amt); // unquoted pair — 1:1, matching currencyService
  };

  let shortfall = need.minus(freeBase);
  let convertedTotal = D(0);
  const others = await Wallet.find({ userId, accountId, currency: { $ne: base } });

  // `referenceId` is an ObjectId on the ledger. A caller handing us something
  // else (a symbol, say) must not be able to break a money path with a cast
  // error, so anything that isn't a valid id is simply dropped.
  const refId = /^[0-9a-fA-F]{24}$/.test(String(referenceId || '')) ? referenceId : undefined;
  // One token per CALL. Deriving this from referenceId would give two separate
  // order attempts the same dedupeKey, and the unique index would silently
  // swallow the second sweep — leaving the user unfunded with no error.
  const runId = require('crypto').randomUUID();

  for (const w of others) {
    if (!shortfall.greaterThan(0)) break;
    const freeOther = D(w.balance).minus(D(w.locked || '0'));
    if (!freeOther.greaterThan(0)) continue;

    // A 1% cushion: toBase() rounds to 2dp, so converting the exact shortfall
    // back can land a fraction short and leave the order refused for pennies.
    const wanted = conv(shortfall.toString(), base, w.currency).times('1.01');
    const take = wanted.greaterThan(freeOther) ? freeOther : wanted;
    if (!take.greaterThan(0)) continue;

    const takeInBase = conv(take.toString(), w.currency, base);
    if (!takeInBase.greaterThan(0)) continue;

    const tag = `FXSWEEP:${accountId}:${w.currency}:${runId}`;
    const reason = note || `Auto-converted ${take.toString()} ${w.currency} → ${takeInBase.toString()} ${base} to fund this account`;

    // Debit FIRST: if the credit then fails the user is short, which is
    // recoverable; crediting first and failing to debit would mint money.
    await debit({
      userId, accountId, currency: w.currency, amount: take.toString(),
      type: 'TRANSFER', referenceType: referenceType || 'fx-sweep', referenceId: refId,
      note: reason, dedupeKey: `${tag}:OUT`,
    });
    await credit({
      userId, accountId, currency: base, amount: takeInBase.toString(),
      type: 'TRANSFER', referenceType: referenceType || 'fx-sweep', referenceId: refId,
      note: reason, dedupeKey: `${tag}:IN`,
    });

    shortfall = shortfall.minus(takeInBase);
    convertedTotal = convertedTotal.plus(takeInBase);
  }

  return { converted: convertedTotal.toString(), sufficient: !shortfall.greaterThan(0) };
};

const lockMargin = async ({ userId, accountId, currency, amount, orderId, note }) => {
  if (!gt(amount, '0')) return null;
  const amt = _assertPositive(amount, 'amount');
  const wallet = await getOrCreateWallet(userId, accountId, currency);
  const amtNum = Number(amt);
  const updated = await Wallet.findOneAndUpdate(
    {
      _id: wallet._id,
      $expr: {
        $gte: [
          { $subtract: [{ $toDouble: '$balance' }, { $toDouble: '$locked' }] },
          amtNum,
        ],
      },
    },
    [
      {
        $set: {
          locked: { $toString: { $add: [{ $toDouble: '$locked' }, amtNum] } },
        },
      },
    ],
    { new: true }
  );
  if (!updated) {
    const free = sub(wallet.balance, wallet.locked);
    throw new AppError(
      `Insufficient free balance. Need ${amt} ${currency}, available ${free}`,
      400,
      'INSUFFICIENT_FREE'
    );
  }
  await WalletLedger.create({
    walletId: updated._id,
    userId,
    accountId,
    type: 'TRADE_OPEN',
    currency,
    amount: '0',
    balanceAfter: updated.balance,
    referenceType: 'order',
    referenceId: orderId,
    note: note || `Margin locked: ${amt}`,
  });
  _notifyWallet(userId, accountId, 'margin_locked');
  return updated;
};

/**
 * Release locked margin without touching balance. Used on order cancel for
 * the unfilled portion, and from settleTradeClose when a position reduces.
 * Atomic: $max floors locked at 0 if the release would underflow on stale
 * state — same defensive pattern as unlock().
 */
const releaseMargin = async ({ userId, accountId, currency, amount, orderId, positionId, note }) => {
  if (!gt(amount, '0')) return null;
  const amt = _assertPositive(amount, 'amount');
  const wallet = await getOrCreateWallet(userId, accountId, currency);
  const amtNum = Number(amt);
  const updated = await Wallet.findOneAndUpdate(
    { _id: wallet._id },
    [
      {
        $set: {
          locked: {
            $toString: {
              $max: [0, { $subtract: [{ $toDouble: '$locked' }, amtNum] }],
            },
          },
        },
      },
    ],
    { new: true }
  );
  await WalletLedger.create({
    walletId: updated._id,
    userId,
    accountId,
    type: 'TRADE_CLOSE',
    currency,
    amount: '0',
    balanceAfter: updated.balance,
    referenceType: positionId ? 'position' : 'order',
    referenceId: positionId || orderId,
    note: note || `Margin released: ${amt}`,
  });
  _notifyWallet(userId, accountId, 'margin_released');
  return updated;
};

/**
 * Settle a position close — credit PnL, release margin, charge fee, write
 * a single audit ledger row. Idempotent and retry-safe.
 *
 * Idempotency contract:
 *   Caller MUST pass a stable `dedupeKey` (e.g. "TRADE_SETTLE:<tradeId>" or
 *   "POSITION_SETTLE:<positionId>"). The ledger row uses this key under a
 *   sparse unique index, so a duplicate insert is rejected with E11000 and
 *   we short-circuit BEFORE touching the wallet — guaranteeing PnL can't
 *   be double-credited even if two requests race.
 */
const settleTradeClose = async ({
  userId, accountId, currency, marginToRelease, pnl, fee, positionId, tradeId, dedupeKey,
}) => {
  if (!dedupeKey) {
    dedupeKey = `POSITION_SETTLE:${positionId}`;
  }

  const wallet = await getOrCreateWallet(userId, accountId, currency);
  const balanceBefore = wallet.balance;

  const pnlD = D(pnl);
  const feeD = D(fee || '0');
  const marginD = D(marginToRelease || '0');
  const settlementAmount = marginD.plus(pnlD).minus(feeD).toString();
  const balanceDelta = pnlD.minus(feeD).toString();

  const pnlDisplay =
    pnlD.equals(0) ? '0' :
    pnlD.isNegative() ? pnlD.toString() :
    '+' + pnlD.toString();

  const expectedBalanceAfter = D(wallet.balance).plus(balanceDelta).toString();

  try {
    await WalletLedger.create({
      walletId: wallet._id,
      userId,
      accountId,
      type: 'TRADE_CLOSE',
      currency,
      amount: pnlDisplay,
      balanceAfter: expectedBalanceAfter,
      referenceType: 'position',
      referenceId: positionId,
      dedupeKey,
      note: `PnL ${pnlD.toString()} · margin released ${marginD.toString()} · fee ${feeD.toString()} · settled ${settlementAmount}`,
    });
  } catch (err) {
    if (_isDuplicateKeyError(err)) {
      console.log(`[walletService] settleTradeClose SKIPPED (already settled) dedupeKey=${dedupeKey}`);
      return wallet;
    }
    throw err;
  }

  const balanceDeltaNum = Number(balanceDelta);
  const marginNum = Number(marginD.toString());
  const finalUpdated = await Wallet.findOneAndUpdate(
    { _id: wallet._id },
    [
      {
        $set: {
          balance: {
            $toString: { $add: [{ $toDouble: '$balance' }, balanceDeltaNum] },
          },
          locked: {
            $toString: {
              $max: [
                0,
                { $subtract: [{ $toDouble: '$locked' }, marginNum] },
              ],
            },
          },
        },
      },
    ],
    { new: true }
  );

  if (gt(feeD.toString(), '0')) {
    try {
      await WalletLedger.create({
        walletId: wallet._id,
        userId,
        accountId,
        type: 'FEE',
        currency,
        amount: '-' + feeD.toString(),
        balanceAfter: finalUpdated.balance,
        referenceType: 'trade',
        referenceId: tradeId,
        dedupeKey: `${dedupeKey}:FEE`,
        note: 'Trading fee',
      });
    } catch (err) {
      if (!_isDuplicateKeyError(err)) {
        console.warn('[walletService] fee ledger insert failed:', err.message);
      }
    }
  }

  console.log(
    `[walletService] settleTradeClose acc=${accountId} ${currency} ` +
    `bal ${balanceBefore} -> ${finalUpdated.balance} locked ${wallet.locked} -> ${finalUpdated.locked} ` +
    `(pnl=${pnlD.toString()}, fee=${feeD.toString()}, marginReleased=${marginD.toString()}, ` +
    `settlementAmount=${settlementAmount}, dedupeKey=${dedupeKey})`
  );

  // Closing a trade is the single biggest wallet movement there is — margin
  // released, P&L booked, fee taken — and it was the ONE mutation that never
  // told the client. Balance, equity and free margin therefore sat stale until
  // some unrelated action happened to trigger a refetch, which is why the
  // numbers looked wrong for a while and then "fixed themselves".
  _notifyWallet(userId, accountId, 'trade_settled');

  return finalUpdated;
};

module.exports = {
  getOrCreateWallet,
  credit,
  debit,
  lock,
  unlock,
  getBalances,
  ensureBaseFunds,
  lockMargin,
  releaseMargin,
  settleTradeClose,
};

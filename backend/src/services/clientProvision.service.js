/**
 * clientProvision.service — the desk opens a client's account and hands over
 * the credentials, MT5-manager style.
 *
 * The broker's welcome message reads:
 *   Broker (Server): <brand> · Login ID: <id> · Password: <pw> · Name · Amount
 * so a manager must be able to create the client, pick (or generate) the
 * password, fund the account and read all of that back once, to send. This
 * is that:
 *
 *   createClient   a USER with a live STANDARD account (+ wallet), placed
 *                  under the creating manager (or the admin's / platform's
 *                  intake), an optional opening balance credited as an
 *                  ADJUSTMENT, and the credentials returned ONCE — the
 *                  password is never stored or shown again.
 *   resetClientPassword   a new password for one of the caller's clients,
 *                  returned once, every session signed out.
 *   addFunds       "Not enough money? Contact your Manager to add funds." —
 *                  credit one of the caller's clients' live trading account
 *                  through the same wallet ledger an admin's manual credit
 *                  uses (walletService.credit, type ADJUSTMENT).
 *
 * Credentials the desk hands over are temporary: createClient and
 * resetClientPassword set User.mustChangePassword, so the client must choose
 * their own password at first sign-in (middleware/auth answers every other
 * call with 403 PASSWORD_CHANGE_REQUIRED until they do).
 *
 * Email is optional (most desk clients sign in with the Login ID); without
 * one a placeholder on the reserved `.invalid` domain is stored, which no
 * mail is ever sent to. The client signs in with the Login ID (User ID) or
 * the account number — authController.login accepts both.
 *
 * Scope: a MANAGER creates clients under themself and may reset only their
 * own; an ADMIN under their tree; SUPER_ADMIN / BROKER_ADMIN anywhere in
 * their broker. The HTTP layer (hierarchyController) does the role gate.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const TradingAccount = require('../models/TradingAccount');
const { Wallet } = require('../models/Wallet');
const walletService = require('./walletService');
const { AppError } = require('../utils/errors');
const { ROLES, ACCOUNT_TYPES, TRADING_MODE, WALLET_TX_TYPE } = require('../config/constants');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_OPENING = 100_000_000;

/** 8 characters, letters and digits, no look-alikes (0/O, 1/l/I). */
function generatePassword(len = 8) {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const all = letters + digits;
  const pick = (set) => set[crypto.randomInt(set.length)];
  const chars = [pick(letters), pick(digits)];
  while (chars.length < len) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function _password(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { password: generatePassword(), generated: true };
  const p = String(raw);
  if (p.length < 6 || p.length > 64) throw new AppError('The password must be 6 to 64 characters.', 400, 'VALIDATION_ERROR');
  return { password: p, generated: false };
}

const _isStaffOf = (actor, user) => {
  if (!actor || !user) return false;
  if (actor.role === ROLES.SUPER_ADMIN || actor.role === ROLES.BROKER_ADMIN) return true;
  if (actor.role === ROLES.ADMIN) return String(user.adminId) === String(actor._id);
  if (actor.role === ROLES.MANAGER) return String(user.managerId) === String(actor._id);
  return false;
};

async function _nextAccountNumber() {
  for (let i = 0; i < 5; i += 1) {
    const n = 'TA' + Date.now().toString().slice(-7) + String(crypto.randomInt(100)).padStart(2, '0');
    if (!(await TradingAccount.exists({ accountNumber: n }))) return n;
  }
  throw new AppError('Could not allocate an account number — try again.', 503, 'RETRY');
}

async function createClient({ actor, body, ip }) {
  const b = body || {};
  const firstName = String(b.firstName || '').trim().slice(0, 60);
  const lastName = String(b.lastName || '').trim().slice(0, 60);
  if (!firstName) throw new AppError('Enter the client\'s name.', 400, 'VALIDATION_ERROR');

  let email = String(b.email || '').trim().toLowerCase();
  if (email) {
    if (!EMAIL_RE.test(email) || email.length > 254) throw new AppError('Enter a valid email, or leave it blank.', 400, 'VALIDATION_ERROR');
    if (await User.exists({ email })) throw new AppError('A user with this email already exists.', 409, 'EMAIL_TAKEN');
  } else {
    email = `client.${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}@desk.invalid`;
  }
  const phone = b.phone ? String(b.phone).replace(/[^\d+]/g, '').slice(0, 20) : undefined;

  const leverage = b.leverage === undefined || b.leverage === '' ? 100 : Number(b.leverage);
  if (!Number.isInteger(leverage) || leverage < 1 || leverage > 1000) {
    throw new AppError('Leverage must be a whole number from 1 to 1000.', 400, 'VALIDATION_ERROR');
  }
  const amount = b.amount === undefined || b.amount === '' || b.amount === null ? 0 : Number(b.amount);
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_OPENING) {
    throw new AppError('Enter an opening amount of 0 or more.', 400, 'VALIDATION_ERROR');
  }
  // A manager / admin with a per-request deposit ceiling (Hierarchy → Limits)
  // cannot exceed it here either.
  _assertUnderCreditCeiling(actor, amount);

  const { password, generated } = _password(b.password);
  const passwordHash = await bcrypt.hash(password, 12);

  const placement = {};
  if (actor.role === ROLES.MANAGER) {
    placement.managerId = actor._id;
    placement.adminId = actor.adminId || null;
    placement.assignedAt = new Date();
  } else if (actor.role === ROLES.ADMIN) {
    placement.adminId = actor._id;
    placement.assignedAt = new Date();
  }

  const user = await User.create({
    email,
    passwordHash,
    firstName,
    lastName,
    phone,
    // A placeholder address is never mailed, so nothing waits on verifying it;
    // a real one is verified by the client like any sign-up.
    isEmailVerified: email.endsWith('@desk.invalid'),
    lastLoginIp: null,
    // The desk picked this password: the client replaces it at first sign-in.
    mustChangePassword: true,
    ...placement,
  });

  // SUPER_ADMIN / BROKER_ADMIN: the platform's normal intake (least-loaded manager).
  if (!placement.managerId && !placement.adminId) {
    try {
      await require('./hierarchyService').autoAssignNewUser(user, { ip });
    } catch (e) {
      console.warn('[clientProvision] auto-assign failed:', e.message);
    }
  }

  const account = await TradingAccount.create({
    userId: user._id,
    accountNumber: await _nextAccountNumber(),
    accountType: ACCOUNT_TYPES.STANDARD,
    baseCurrency: 'USD',
    leverage,
    mode: TRADING_MODE.HYBRID,
    nickname: 'Standard Account',
  });
  await Wallet.create({ userId: user._id, accountId: account._id, currency: 'USD', balance: '0' });

  if (amount > 0) {
    await walletService.credit({
      userId: user._id,
      accountId: account._id,
      currency: 'USD',
      amount: String(amount),
      type: WALLET_TX_TYPE.ADJUSTMENT,
      referenceType: 'account',
      referenceId: account._id,
      dedupeKey: `OPENING_BALANCE:${account._id}`,
      note: `Opening balance — credited by the desk${b.note ? ` (${String(b.note).slice(0, 120)})` : ''}`,
    });
  }

  const fresh = await User.findById(user._id).select('userUid firstName lastName email').lean();
  return {
    userId: user._id,
    loginId: fresh.userUid,
    accountNumber: account.accountNumber,
    password,
    passwordGenerated: generated,
    name: [firstName, lastName].filter(Boolean).join(' '),
    email: email.endsWith('@desk.invalid') ? null : email,
    leverage,
    amount,
    currency: 'USD',
  };
}

async function resetClientPassword({ actor, userId, password: raw }) {
  const user = await User.findById(userId);
  if (!user || user.role !== ROLES.USER) throw new AppError('Client not found', 404, 'USER_NOT_FOUND');
  if (!_isStaffOf(actor, user)) throw new AppError('This client is outside your assigned users.', 403, 'FORBIDDEN');
  const { password, generated } = _password(raw);
  user.passwordHash = await bcrypt.hash(password, 12);
  user.refreshTokens = []; // every session signs in again with the new password
  user.mustChangePassword = true; // desk-issued again → the client picks their own
  await user.save();
  const account = await TradingAccount.findOne({ userId: user._id, isActive: true }).sort({ createdAt: 1 }).select('accountNumber').lean();
  return {
    userId: user._id,
    loginId: user.userUid,
    accountNumber: account ? account.accountNumber : null,
    password,
    passwordGenerated: generated,
    name: [user.firstName, user.lastName].filter(Boolean).join(' '),
  };
}

const DEMO_TYPES = ['DEMO', 'VIRTUAL'];

/** The per-credit ceiling a MANAGER / ADMIN may carry (Hierarchy → Limits). */
function _assertUnderCreditCeiling(actor, amount) {
  const ceiling = actor && actor.hierarchyLimits && actor.hierarchyLimits.maxDepositLimit;
  if (amount > 0 && ceiling != null && [ROLES.MANAGER, ROLES.ADMIN].includes(actor.role) && amount > Number(ceiling)) {
    throw new AppError(`Your limit for one credit is ${ceiling}. Ask your admin for a higher amount.`, 403, 'OVER_DEPOSIT_LIMIT');
  }
}

/**
 * Add funds to one of the caller's clients — the welcome message's "Not
 * enough money? Contact your Manager to add funds."
 *
 * Scope is the same as a password reset: a MANAGER only their own clients
 * (user.managerId), an ADMIN their tree, SUPER_ADMIN / BROKER_ADMIN anyone in
 * their broker. The money goes through walletService.credit (WalletLedger row,
 * type ADJUSTMENT) exactly like the admin console's manual credit
 * (adminController.adjustBalance); the HTTP layer adds the AuditLog row.
 *
 * body: { amount (> 0), accountId? (one of the client's live accounts;
 *         default: their oldest live one), note? }
 */
async function addFunds({ actor, userId, body }) {
  const b = body || {};
  const amount = Number(b.amount);
  if (b.amount === undefined || b.amount === null || b.amount === '' || !Number.isFinite(amount) || amount <= 0) {
    throw new AppError('Enter an amount greater than 0.', 400, 'VALIDATION_ERROR');
  }
  if (amount > MAX_OPENING) throw new AppError(`One credit can be at most ${MAX_OPENING}.`, 400, 'VALIDATION_ERROR');
  const rounded = Math.round(amount * 100) / 100;
  if (rounded <= 0) throw new AppError('Enter an amount greater than 0.', 400, 'VALIDATION_ERROR');

  const user = await User.findById(userId).select('_id role managerId adminId firstName lastName userUid').lean();
  if (!user || user.role !== ROLES.USER) throw new AppError('Client not found', 404, 'USER_NOT_FOUND');
  if (!_isStaffOf(actor, user)) throw new AppError('This client is outside your assigned users.', 403, 'FORBIDDEN');
  _assertUnderCreditCeiling(actor, rounded);

  let account;
  if (b.accountId) {
    account = await TradingAccount.findOne({ _id: b.accountId, userId: user._id }).lean().catch(() => null);
    if (!account) throw new AppError('That account does not belong to this client.', 404, 'ACCOUNT_NOT_FOUND');
    if (account.isActive === false) throw new AppError('That account is closed.', 400, 'ACCOUNT_INACTIVE');
    if (DEMO_TYPES.includes(account.accountType)) throw new AppError('Funds go to a live account, not a demo one.', 400, 'DEMO_ACCOUNT');
  } else {
    account = await TradingAccount.findOne({ userId: user._id, isActive: true, accountType: { $nin: DEMO_TYPES } })
      .sort({ createdAt: 1 }).lean();
    if (!account) throw new AppError('This client has no live trading account to fund.', 404, 'NO_ACCOUNT');
  }

  const currency = account.baseCurrency || 'USD';
  const note = b.note ? String(b.note).trim().slice(0, 120) : '';
  const by = actor.role === ROLES.MANAGER ? 'your manager' : 'the desk';
  const wallet = await walletService.credit({
    userId: user._id,
    accountId: account._id,
    currency,
    amount: String(rounded),
    type: WALLET_TX_TYPE.ADJUSTMENT,
    referenceType: 'account',
    referenceId: account._id,
    note: `Funds added by ${by}${note ? ` (${note})` : ''}`,
  });

  return {
    userId: user._id,
    loginId: user.userUid || null,
    name: [user.firstName, user.lastName].filter(Boolean).join(' '),
    accountId: account._id,
    accountNumber: account.accountNumber,
    amount: rounded,
    currency,
    balance: wallet ? Number(wallet.balance) : null,
    note: note || null,
  };
}

module.exports = { createClient, resetClientPassword, addFunds, generatePassword };

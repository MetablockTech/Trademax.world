/**
 * algoRoom.service — the Algorooms link, end to end.
 *
 *   createSsoUrl    the Trade page's "Algo" button: mint an SSO token for the
 *                   caller's account and hand back the Algorooms URL to open.
 *   exchange        Algorooms' server swaps that token for an ALGO access
 *                   token bound to the account (single use, see AlgoLink).
 *   resolveLink     middleware/auth: is the link an ALGO token names still
 *                   live? Cached briefly — this runs on every algo request.
 *   describeLink    GET /api/algo/me — what Algorooms shows as the "broker
 *                   profile" for the connection.
 *   listLinks /     the user's own connections, and the kill switch.
 *   revokeLink
 *   resolveInstrument  an Algorooms contract → the symbol this platform trades.
 *
 * The tenant: a user's SSO token carries `apiBase`, the host the button was
 * pressed on, so Algorooms talks back to that broker's own domain and
 * resolveTenant files everything under the right tenant.
 */
const mongoose = require('mongoose');
const AlgoLink = require('../models/AlgoLink');
const TradingAccount = require('../models/TradingAccount');
const User = require('../models/User');
const Instrument = require('../models/Instrument');
const tenantService = require('./tenantService');
const { AppError } = require('../utils/errors');
const tokens = require('../utils/algoRoomTokens');

const LINK_CACHE_TTL_MS = 30 * 1000;
const TOUCH_EVERY_MS = 60 * 1000;
/** linkId → { link, at } */
const linkCache = new Map();

const INSTRUMENT_FIELDS =
  'symbol name category exchange segment lotSize tickSize minOrderSize maxOrderSize pricePrecision quantityPrecision lastPrice underlying strike optionType expiryDate tradingEnabled';

const isId = (v) => mongoose.isValidObjectId(String(v || ''));

const displayName = (user) =>
  [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || String(user.email || '').split('@')[0];

/** "Standard · USD · 10023456" — what Algorooms shows beside the account. */
const accountLabel = (acc) => {
  const type = acc.accountType === 'CUSTOM' ? (acc.customTypeName || 'CUSTOM') : (acc.accountType || 'ACCOUNT');
  return [acc.nickname, type, acc.baseCurrency, acc.accountNumber].filter(Boolean).join(' · ');
};

const publicAccount = (acc) => ({
  id: String(acc._id),
  accountNumber: acc.accountNumber || null,
  nickname: acc.nickname || null,
  accountType: acc.accountType || null,
  customTypeName: acc.customTypeName || null,
  baseCurrency: acc.baseCurrency || 'USD',
  label: accountLabel(acc),
  isTradingEnabled: acc.isTradingEnabled !== false,
  status: acc.status || 'ACTIVE',
});

/**
 * Where Algorooms should call this API back. The host the request arrived
 * on — behind nginx that is X-Forwarded-Host/Proto (trust proxy is on). An
 * env override exists for setups where the public URL is not the Host.
 */
const apiBaseFor = (req) => {
  const override = String(process.env.ALGOROOM_API_BASE || '').trim().replace(/\/+$/, '');
  if (override) return override;
  const proto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  return `${proto}://${host}`;
};

const wsUrlFor = (apiBase) => `${String(apiBase).replace(/^http/i, 'ws')}/ws`;

/** Status for the clients: show the button or not. */
async function status() {
  const configured = tokens.isConfigured();
  const featureOn = configured ? await tenantService.featureOnHere('algo') : false;
  return {
    enabled: configured && featureOn,
    url: configured ? tokens.algoRoomUrl() : null,
    linkDays: tokens.linkDays(),
  };
}

/**
 * The Algo button. Validates the account belongs to the caller and is usable,
 * then returns the URL the browser opens (Algorooms' SSO landing page).
 */
async function createSsoUrl({ req, user, accountId, symbol }) {
  if (!tokens.isConfigured()) {
    throw new AppError('Algo trading is not configured on this server.', 503, 'ALGO_NOT_CONFIGURED');
  }
  if (!isId(accountId)) throw new AppError('accountId required', 400, 'ACCOUNT_REQUIRED');

  const account = await TradingAccount.findOne({ _id: accountId, userId: user._id, isActive: true }).lean();
  if (!account) throw new AppError('Account not found', 404, 'ACCOUNT_NOT_FOUND');
  if (account.isTradingEnabled === false || (account.status && account.status !== 'ACTIVE')) {
    throw new AppError('Trading is disabled on this account.', 403, 'ACCOUNT_TRADING_DISABLED');
  }

  let sym = null;
  if (symbol) {
    const inst = await Instrument.findOne({ symbol: String(symbol).toUpperCase(), isActive: true }).select('symbol').lean();
    sym = inst ? inst.symbol : null;
  }

  const apiBase = apiBaseFor(req);
  const { token, expiresIn } = tokens.signSsoToken({
    userId: user._id,
    tenantId: user.tenantId || null,
    accountId: account._id,
    symbol: sym,
    email: user.email,
    name: displayName(user),
    apiBase,
    wsUrl: wsUrlFor(apiBase),
  });

  const url = `${tokens.algoRoomUrl()}/sso/metatrading?token=${encodeURIComponent(token)}`;
  return { url, expiresIn, symbol: sym, account: publicAccount(account) };
}

/**
 * Server-to-server: Algorooms presents the SSO token, gets the ALGO token.
 * Single use — AlgoLink.ssoJti is unique, so a replay fails on the index.
 */
async function exchange({ token, ip }) {
  let claims;
  try {
    claims = tokens.verifySsoToken(token);
  } catch (e) {
    const httpStatus = e.code === 'SSO_NOT_CONFIGURED' ? 503 : 401;
    throw new AppError(e.message, httpStatus, e.code || 'SSO_TOKEN_INVALID');
  }

  // Across tenants on purpose: the exchange arrives on the broker's host, but
  // which broker the user belongs to is proven by the signed token, not by
  // the Host header.
  const user = await User.findById(claims.sub).setOptions({ tenant: false }).lean();
  if (!user || !user.isActive) throw new AppError('User not found or inactive', 401, 'UNAUTHENTICATED');

  const account = await TradingAccount.findOne({ _id: claims.accountId, userId: user._id, isActive: true })
    .setOptions({ tenant: false })
    .lean();
  if (!account) throw new AppError('Account not found', 404, 'ACCOUNT_NOT_FOUND');

  const linkId = new mongoose.Types.ObjectId();
  const algo = tokens.signAlgoAccessToken({ userId: user._id, role: user.role, accountId: account._id, linkId });

  try {
    await AlgoLink.create({
      _id: linkId,
      userId: user._id,
      accountId: account._id,
      tenantId: user.tenantId || undefined,
      ssoJti: claims.jti,
      tokenJti: algo.jti,
      symbol: claims.symbol || null,
      expiresAt: algo.expiresAt,
      exchangedFromIp: ip || null,
    });
  } catch (e) {
    if (e && e.code === 11000) {
      throw new AppError(
        'This sign-in link was already used. Open Algorooms from the Trade page again.',
        409,
        'SSO_TOKEN_USED'
      );
    }
    throw e;
  }

  return {
    accessToken: algo.token,
    tokenType: 'Bearer',
    expiresAt: algo.expiresAt.toISOString(),
    linkId: String(linkId),
    user: { id: String(user._id), email: user.email, name: displayName(user) },
    account: publicAccount(account),
    tenantId: user.tenantId ? String(user.tenantId) : null,
    apiBase: claims.apiBase,
    wsUrl: claims.wsUrl || wsUrlFor(claims.apiBase),
    symbol: claims.symbol || null,
  };
}

/**
 * The link an ALGO token names, if it is still live; null otherwise. Cached
 * for LINK_CACHE_TTL_MS, so a revoke takes effect within that window.
 */
async function resolveLink(linkId, tokenJti) {
  if (!isId(linkId) || !tokenJti) return null;
  const key = String(linkId);
  const hit = linkCache.get(key);
  const now = Date.now();
  let link = hit && now - hit.at < LINK_CACHE_TTL_MS ? hit.link : null;
  if (!link) {
    link = await AlgoLink.findById(key).setOptions({ tenant: false });
    linkCache.set(key, { link, at: now });
  }
  if (!link || link.tokenJti !== tokenJti || !link.isActive()) return null;

  // lastUsedAt, at most once a minute — bookkeeping, never on the order
  // path's critical section.
  const last = link.lastUsedAt ? link.lastUsedAt.getTime() : 0;
  if (now - last > TOUCH_EVERY_MS) {
    link.lastUsedAt = new Date(now);
    AlgoLink.updateOne({ _id: link._id }, { $set: { lastUsedAt: link.lastUsedAt } })
      .setOptions({ tenant: false })
      .catch(() => {});
  }
  return link;
}

/** GET /api/algo/me for an ALGO token — the "broker profile" Algorooms shows. */
async function describeLink(req) {
  if (!req.algo) throw new AppError('This endpoint is for Algorooms access tokens.', 400, 'NOT_ALGO_TOKEN');
  const account = await TradingAccount.findOne({ _id: req.algo.accountId, userId: req.userId }).lean();
  if (!account) throw new AppError('Account not found', 404, 'ACCOUNT_NOT_FOUND');
  return {
    user: { id: String(req.user._id), email: req.user.email, name: displayName(req.user) },
    account: publicAccount(account),
    link: { id: req.algo.linkId, expiresAt: req.algo.expiresAt },
  };
}

const publicLink = (l) => ({
  id: String(l._id),
  accountId: String(l.accountId),
  provider: l.provider,
  symbol: l.symbol || null,
  createdAt: l.createdAt,
  expiresAt: l.expiresAt,
  lastUsedAt: l.lastUsedAt || null,
  revokedAt: l.revokedAt || null,
  active: !l.revokedAt && l.expiresAt > new Date(),
});

async function listLinks(userId) {
  const rows = await AlgoLink.find({ userId }).sort({ createdAt: -1 }).limit(50);
  return rows.map(publicLink);
}

/** The user's kill switch: the token stops working within the cache window. */
async function revokeLink(userId, linkId) {
  if (!isId(linkId)) throw new AppError('Link not found', 404, 'LINK_NOT_FOUND');
  const link = await AlgoLink.findOne({ _id: linkId, userId });
  if (!link) throw new AppError('Link not found', 404, 'LINK_NOT_FOUND');
  if (!link.revokedAt) {
    link.revokedAt = new Date();
    await link.save();
  }
  linkCache.delete(String(link._id));
  return publicLink(link);
}

const publicInstrument = (inst) => ({
  id: String(inst._id),
  symbol: inst.symbol,
  name: inst.name,
  category: inst.category,
  exchange: inst.exchange || null,
  segment: inst.segment || null,
  lotSize: inst.lotSize,
  tickSize: inst.tickSize,
  minOrderSize: inst.minOrderSize,
  maxOrderSize: inst.maxOrderSize,
  pricePrecision: inst.pricePrecision,
  quantityPrecision: inst.quantityPrecision,
  lastPrice: inst.lastPrice || null,
  underlying: inst.underlying || null,
  strike: inst.strike || null,
  optionType: inst.optionType || null,
  expiryDate: inst.expiryDate || null,
  tradingEnabled: inst.tradingEnabled !== false,
});

/**
 * Algorooms names a contract its own way (underlying + strike + CE/PE +
 * expiry) or a cash symbol; this finds the instrument this platform trades
 * it as. Used by the Algorooms adapter before every order and quote.
 */
async function resolveInstrument({ symbol, underlying, strike, optionType, expiry }) {
  const filter = { isActive: true };
  const wantsOption = Boolean(optionType || (strike !== undefined && strike !== null && strike !== '') || expiry);

  if (wantsOption) {
    if (!underlying) throw new AppError('underlying required for an option', 400, 'UNDERLYING_REQUIRED');
    filter.underlying = String(underlying).toUpperCase();
    filter.segment = 'OPT';
    if (optionType) filter.optionType = String(optionType).toUpperCase();
    if (strike !== undefined && strike !== null && strike !== '') {
      // Strike is stored as a decimal string; match "25000", "25000.0" and "25000.00".
      const n = Number(strike);
      if (!Number.isFinite(n)) throw new AppError('strike must be a number', 400, 'STRIKE_INVALID');
      filter.strike = { $in: [String(n), n.toFixed(1), n.toFixed(2)] };
    }
    if (expiry) {
      const day = new Date(`${String(expiry).slice(0, 10)}T00:00:00.000Z`);
      if (Number.isNaN(day.getTime())) throw new AppError('expiry must be an ISO date', 400, 'EXPIRY_INVALID');
      filter.expiryDate = { $gte: day, $lt: new Date(day.getTime() + 86400 * 1000) };
    }
  } else if (symbol) {
    filter.symbol = String(symbol).toUpperCase();
  } else {
    throw new AppError('symbol or underlying required', 400, 'SYMBOL_REQUIRED');
  }

  let inst = await Instrument.findOne(filter).select(INSTRUMENT_FIELDS).lean();

  // A cash name Algorooms uses for the underlying (NIFTY) may be listed here
  // as the spot under that underlying — try that before giving up.
  if (!inst && symbol && !wantsOption) {
    inst = await Instrument.findOne({
      isActive: true,
      underlying: String(symbol).toUpperCase(),
      segment: { $in: ['EQ', null] },
    })
      .select(INSTRUMENT_FIELDS)
      .lean();
  }
  return inst ? publicInstrument(inst) : null;
}

/** Test seam: drop the link cache. */
const _resetCache = () => linkCache.clear();

module.exports = {
  status,
  createSsoUrl,
  exchange,
  resolveLink,
  describeLink,
  listLinks,
  revokeLink,
  resolveInstrument,
  _resetCache,
};

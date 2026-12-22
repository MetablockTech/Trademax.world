/**
 * A white-label broker's own liquidity-provider accounts —
 * GET / PUT /api/admin/liquidity.
 *
 * Its A-book / Hybrid flow is hedged at these accounts (services/tenantLp,
 * adapters/lp adapterForTenant), never at the platform's. The broker's owner
 * sets them in its console; the SUPER_ADMIN may too, switched to that broker.
 * Secrets are write-only: encrypted on the way in, only a masked tail back
 * out. The platform's own LP keys stay in the server env and are only
 * reported here.
 *
 * Base URLs are limited to the providers' own API hosts: the server sends
 * the keys to whatever URL is stored, so an arbitrary one would hand them —
 * and a request from inside our network — to anyone a broker admin names.
 */
const TenantLp = require('../models/TenantLp');
const { AuditLog } = require('../models');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const { isTopAdmin } = require('../utils/roles');
const { currentBroker } = require('../context/tenantContext');
const { listProviderStatus } = require('../adapters/lp');
const systemSettings = require('../services/systemSettings.service');
const tenantLp = require('../services/tenantLp');
const { LP_PROVIDER, BOOK_TYPE } = require('../config/constants');

const HOSTS = {
  [LP_PROVIDER.OANDA]: ['api-fxtrade.oanda.com', 'api-fxpractice.oanda.com'],
  [LP_PROVIDER.BINANCE]: ['api.binance.com', 'api1.binance.com', 'api2.binance.com', 'api3.binance.com', 'testnet.binance.vision'],
};
// Plain (non-secret) fields a broker may set, per provider.
const PLAIN = { [LP_PROVIDER.OANDA]: ['accountId'], [LP_PROVIDER.BINANCE]: [] };

function topAdminOnly(req) {
  if (!isTopAdmin(req.user)) throw new AppError("Only the broker's owner can see or change its LP accounts", 403, 'FORBIDDEN');
}

function checkBaseUrl(provider, url) {
  if (!url) return '';
  let u;
  try { u = new URL(String(url)); } catch (_) { u = null; }
  if (!u || u.protocol !== 'https:' || !HOSTS[provider].includes(u.hostname)) {
    throw new AppError(`${provider} base URL must be https on ${HOSTS[provider].join(' / ')}`, 400, 'INVALID_BASE_URL');
  }
  return `https://${u.hostname}`;
}

async function shape(broker) {
  const row = await TenantLp.findOne({ tenantId: broker.id }).lean();
  const out = { site: 'broker', providers: await tenantLp.providerStatus(broker.id) };
  for (const provider of tenantLp.BROKER_PROVIDERS) {
    const f = tenantLp.FIELDS[provider];
    const part = (row && row[f.key]) || {};
    const view = { baseUrl: part.baseUrl || '' };
    for (const p of PLAIN[provider]) view[p] = part[p] || '';
    for (const s of f.secrets) {
      view[`${s}Set`] = !!part[s];
      view[`${s}Masked`] = part[`${s}Masked`] || '';
    }
    out[f.key] = view;
  }
  return out;
}

const get = asyncHandler(async (req, res) => {
  topAdminOnly(req);
  const broker = currentBroker();
  if (!broker) return sendSuccess(res, { site: 'platform', managedBy: 'server', providers: listProviderStatus() });
  sendSuccess(res, await shape(broker));
});

// PUT { oanda: { apiKey?, accountId?, baseUrl? } | null, binance: { apiKey?, apiSecret?, baseUrl? } | null }
// A secret left out or blank keeps the stored one; `null` removes that account.
const update = asyncHandler(async (req, res) => {
  topAdminOnly(req);
  const broker = currentBroker();
  if (!broker) throw new AppError("The platform's LP keys are set in the server's environment", 403, 'PLATFORM_LP');

  const row = (await TenantLp.findOne({ tenantId: broker.id })) || new TenantLp({ tenantId: broker.id });
  const changed = [];
  for (const provider of tenantLp.BROKER_PROVIDERS) {
    const f = tenantLp.FIELDS[provider];
    if (!(f.key in (req.body || {}))) continue;
    const body = req.body[f.key];
    if (body === null) {
      // Not the account the broker's A-book runs on right now.
      const mode = await systemSettings.getSetting('routingMode', { tenantId: broker.id });
      const lp = await systemSettings.getSetting('defaultLpProvider', { tenantId: broker.id });
      if ((mode === BOOK_TYPE.A_BOOK || mode === BOOK_TYPE.HYBRID) && lp === provider) {
        throw new AppError(`Switch execution away from ${provider} before removing its account`, 409, 'LP_IN_USE');
      }
      row[f.key] = {};
      changed.push(`${provider}:removed`);
      continue;
    }
    const part = row[f.key];
    if (body.baseUrl !== undefined) part.baseUrl = checkBaseUrl(provider, body.baseUrl);
    for (const p of PLAIN[provider]) {
      if (body[p] !== undefined) part[p] = String(body[p]).trim().slice(0, 64);
    }
    for (const s of f.secrets) {
      const value = body[s] == null ? '' : String(body[s]).trim();
      if (!value) continue;
      let sealed;
      try {
        sealed = await tenantLp.seal(broker.id, provider, s, value);
      } catch (e) {
        throw new AppError('LP keys cannot be stored: encryption is not configured on this server.', 503, 'ENCRYPTION_NOT_CONFIGURED');
      }
      part[s] = sealed.payload;
      part[`${s}Masked`] = sealed.masked;
      changed.push(`${provider}:${s}`);
    }
  }
  row.updatedBy = req.user._id;
  await row.save();
  tenantLp.invalidate(broker.id);

  AuditLog.create({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'LP_ACCOUNTS_UPDATED',
    targetType: 'TENANT',
    targetId: String(broker.id),
    metadata: { changed }, // which fields — never a value
    ip: req.ip,
    userAgent: req.get('user-agent'),
  }).catch(() => {});

  sendSuccess(res, await shape(broker));
});

module.exports = { get, update };

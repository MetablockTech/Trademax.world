/**
 * A white-label broker's own LP accounts (models/TenantLp) — decrypted only
 * here, only for the call that needs them.
 *
 *   credsFor(tenantId, provider)   { apiKey, … } for the adapter, or null
 *   providerStatus(tenantId)       [{ provider, credentialed }] — same shape
 *                                  as adapters/lp listProviderStatus
 *   isBroker(tenantId)             a white-label broker (not the platform)?
 *
 * Only OANDA and BINANCE: the CUSTOM_LP adapter is a stub with no transport.
 */
const TenantLp = require('../models/TenantLp');
const tenantService = require('./tenantService');
const tokens = require('./broker/tokenEncryption.service');
const { LP_PROVIDER } = require('../config/constants');

const TTL_MS = 60 * 1000;
const cache = new Map(); // tenantId → { row, at }

// Which fields of each provider are secret, and which must be present.
const FIELDS = {
  [LP_PROVIDER.OANDA]: { key: 'oanda', secrets: ['apiKey'], required: ['apiKey', 'accountId'] },
  [LP_PROVIDER.BINANCE]: { key: 'binance', secrets: ['apiKey', 'apiSecret'], required: ['apiKey', 'apiSecret'] },
};
const BROKER_PROVIDERS = Object.keys(FIELDS);

const context = (tenantId, provider, field) => ({ userId: `tenant:${tenantId}`, broker: `lp:${provider}:${field}` });

async function isBroker(tenantId) {
  if (!tenantId) return false;
  const def = await tenantService.defaultTenant();
  return !def || String(def.id) !== String(tenantId);
}

async function rowOf(tenantId) {
  const k = String(tenantId);
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.row;
  const row = await TenantLp.findOne({ tenantId: k }).lean();
  cache.set(k, { row, at: Date.now() });
  return row;
}

const configured = (row, provider) => {
  const f = FIELDS[provider];
  const part = f && row && row[f.key];
  return !!(part && f.required.every((r) => part[r]));
};

/** Decrypted credentials of `tenantId`'s own account at `provider`, or null. */
async function credsFor(tenantId, provider) {
  const row = await rowOf(tenantId);
  if (!configured(row, provider)) return null;
  const f = FIELDS[provider];
  const part = row[f.key];
  const out = { baseUrl: part.baseUrl || undefined };
  for (const [name, value] of Object.entries(part)) {
    if (name.endsWith('Masked') || name === 'baseUrl') continue;
    out[name] = f.secrets.includes(name) && value
      ? await tokens.decrypt(value, context(tenantId, provider, name))
      : value;
  }
  return out;
}

async function providerStatus(tenantId) {
  const row = await rowOf(tenantId);
  return BROKER_PROVIDERS.map((p) => ({ provider: p, credentialed: configured(row, p) }));
}

/** Encrypt one secret for storage: { payload, masked }. */
async function seal(tenantId, provider, field, plaintext) {
  const { payload, masked } = await tokens.encrypt(String(plaintext), context(tenantId, provider, field));
  return { payload, masked };
}

const invalidate = (tenantId) => (tenantId ? cache.delete(String(tenantId)) : cache.clear());

module.exports = { credsFor, providerStatus, isBroker, seal, invalidate, FIELDS, BROKER_PROVIDERS };

/**
 * Shared MetaApi (MT4/MT5) configuration — used by EVERY broker we reach through
 * metaapi.cloud (Pepperstone, Exness, and any other MT4/MT5 broker).
 *
 * ONE platform-level MetaApi token (METAAPI_TOKEN) hosts EVERY user's MT account
 * across ALL of these brokers — MetaApi doesn't care which underlying broker an
 * MT account belongs to, so a single account/token serves them all. Per-broker
 * knobs are keyed by broker code, e.g. EXNESS_SYMBOL_SUFFIX / PEPPERSTONE_LOTS_PER_QTY.
 *
 * Every getter reads env lazily so the broker module loads even when MetaApi
 * isn't configured; authenticate()/connect() then fail with a clean error.
 */
// Non-negative number from env, `dflt` when unset/garbage. Unlike `Number(x) || d`
// this keeps an explicit 0, which is how each lockout tier is switched off.
const _num = (raw, dflt) => {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : dflt;
};

module.exports = {
  // YOUR metaapi.cloud account token. Empty → MetaApi brokers are "not configured".
  token: () => String(process.env.METAAPI_TOKEN || '').trim(),
  // Optional fixed region ('new-york', 'london', …). Omit to let MetaApi choose.
  region: () => String(process.env.METAAPI_REGION || '').trim() || undefined,
  // Which terminal to provision. Default MT5.
  platform: () => String(process.env.METAAPI_PLATFORM || 'mt5').trim().toLowerCase(),
  // Account reliability. 'regular' = FREE-tier compatible (single region);
  // 'high' = multi-region failover, which requires a FUNDED MetaApi account
  // (creating a high-reliability account on a free plan fails with "please top
  // up your account"). Default 'regular' so a free MetaApi account works.
  reliability: () => String(process.env.METAAPI_RELIABILITY || 'regular').trim().toLowerCase(),
  // Live streaming. OFF by default and deliberately so: a streaming connection
  // keeps the account deployed and synchronizes the whole terminal, which
  // MetaApi bills for and which costs server memory per connected user. The
  // RPC path stays fully functional either way — turning this on makes the
  // portfolio push instead of poll, it does not enable trading.
  streaming: () => /^(1|true|yes|on)$/i.test(String(process.env.METAAPI_STREAMING || '').trim()),

  // ── Provision lockout guard (see MetaApiClient) ──────────────────────────
  // MetaApi locks a (login, server) pair for an hour after a few rejected
  // validations, and attempts made DURING the lock can refresh it — so a user
  // hammering "Connect" never gets out. We hold those attempts back locally.
  // Set either to 0 to disable that tier.
  //
  // How long to honour MetaApi's own "rejected too many times" lock. Only used
  // when MetaApi's message carries no explicit "retry in N hour(s)".
  lockoutMinutes: () => _num(process.env.METAAPI_LOCKOUT_MINUTES, 60),
  // How long the SAME login+password+server triple stays refused after a plain
  // rejection. Correcting any field clears it at once — this only stops repeat
  // submits of credentials MetaApi has already turned down.
  rejectCooldownSeconds: () => _num(process.env.METAAPI_REJECT_COOLDOWN_S, 600),
  // Some failures NO retry can fix — the broker demanding a password change, an
  // expired password. The condition lives at the broker, and MetaApi warns it
  // "reserves the right to apply charges for each excessive occurrence", so the
  // same credentials are held back far longer than an ordinary rejection.
  // Changing the password still releases it instantly. Hours.
  stickyHours: () => _num(process.env.METAAPI_STICKY_COOLDOWN_H, 24),

  // Per-broker, CASE-SENSITIVE symbol suffix (Exness 'm'/'z' accounts, Pepperstone
  // '.a'/'-ECN', …). Read from `<BROKER>_SYMBOL_SUFFIX`; default none.
  suffixFor: (broker) => String(process.env[`${String(broker || '').toUpperCase()}_SYMBOL_SUFFIX`] || ''),
  // Per-broker platform-qty → MT lots. Default 1 (qty is lots; 0.01 = micro lot).
  lotsFor: (broker) => Number(process.env[`${String(broker || '').toUpperCase()}_LOTS_PER_QTY`]) || 1,

  TIMEOUTS: {
    // First deploy + broker login can take a while on a cold account.
    connectSeconds: Number(process.env.METAAPI_CONNECT_TIMEOUT_S) || 180,
  },

  // MetaApi is far more rate-limited than a native broker API — keep it modest.
  RATE_LIMITS: {
    orders: { perSecond: 5, perMinute: 100 },
    data: { perSecond: 10, perMinute: 300 },
    nonTrading: { perSecond: 10, perMinute: 300 },
    default: { perSecond: 5 },
  },
};

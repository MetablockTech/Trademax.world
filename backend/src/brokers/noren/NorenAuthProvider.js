/**
 * Noren authentication — shared by every Noren broker.
 *
 * Two paths, mirroring how KiteAuthProvider handles Zerodha. The frontend
 * renders whichever fields `credentialFields()` declares, so a broker that only
 * supports one path never shows the other's inputs.
 *
 *   A) TOKEN PASTE  — user supplies `userId` + `sessionToken` (the susertoken
 *      they generated at the broker). Works for EVERY Noren broker, and is the
 *      only path for Flattrade, which mints tokens through its own
 *      api-key/request-code exchange rather than Noren QuickAuth.
 *
 *   B) QUICKAUTH    — user supplies `userId` + `password` + `totp` +
 *      `vendorCode` + `apiSecret`, and we perform the Noren login to mint a
 *      session token. The password and API secret are hashed for the request
 *      and NEVER stored: only the resulting session token is persisted.
 *
 * Credential storage note: the connection record has exactly four encrypted
 * slots (accessToken / refreshToken / brokerClientId / apiKey). Noren needs two
 * identifiers on every payload — `uid` (login id) and `actid` (account id) —
 * so they map onto `brokerClientId` and `apiKey` respectively. They are the
 * same value for most retail accounts; the split matters for sub-accounts.
 */
const crypto = require('crypto');
const AuthProvider = require('../base/AuthProvider');
const NorenHttpClient = require('./NorenHttpClient');
const config = require('./config');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { AUTH_MODE } = require('../constants');

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

/**
 * Noren sessions die overnight. The broker does not return an expiry, so we
 * derive the next 06:00 IST boundary — after which every call would fail with
 * "Session Expired" — and let the platform prompt a reconnect before that.
 */
function nextSessionExpiry(now = new Date()) {
  // 06:00 IST == 00:30 UTC.
  const expiry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 30, 0, 0));
  if (expiry <= now) expiry.setUTCDate(expiry.getUTCDate() + 1);
  return expiry;
}

class NorenAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }

  // Noren has no refresh grant — a dead session needs a fresh login.
  supportsRefresh() { return false; }

  get supportsQuickAuth() {
    return this.config.supportsQuickAuth !== false;
  }

  credentialFields() {
    const brokerName = this.config.brokerName || this.broker;
    const fields = [
      {
        key: 'userId',
        label: 'User ID',
        type: 'text',
        required: true,
        help: `Your ${brokerName} login / client ID.`,
      },
      {
        key: 'sessionToken',
        label: 'Session Token',
        type: 'password',
        required: !this.supportsQuickAuth,
        help: this.supportsQuickAuth
          ? "Paste today's session token — OR fill the login fields below and we'll generate one."
          : `Paste today's token from the ${brokerName} dashboard.`,
      },
    ];
    if (this.supportsQuickAuth) {
      fields.push(
        { key: 'password', label: 'Password', type: 'password', required: false, help: 'Only needed to generate a session token. Never stored.' },
        { key: 'totp', label: 'TOTP / 2FA Code', type: 'text', required: false, placeholder: '123456', help: 'Current 6-digit authenticator code (or your DOB if that is your second factor).' },
        { key: 'vendorCode', label: 'Vendor Code', type: 'text', required: false, help: 'From your API subscription — usually your user ID with a suffix.' },
        { key: 'apiSecret', label: 'API Secret', type: 'password', required: false, help: 'From your API subscription. Hashed for login and never stored.' }
      );
    }
    // `actid` only differs from `userId` on sub-accounts; optional everywhere.
    fields.push({ key: 'accountId', label: 'Account ID', type: 'text', required: false, help: 'Only if your trading account ID differs from your login ID.' });
    return fields;
  }

  /** POST /QuickAuth — mints a session token from password + TOTP. */
  async _quickAuth(input, uid) {
    const password = String(input.password || '').trim();
    const totp = String(input.totp || '').trim();
    const vendorCode = String(input.vendorCode || '').trim();
    const apiSecret = String(input.apiSecret || '').trim();

    const missing = [
      !password && 'Password',
      !totp && 'TOTP / 2FA code',
      !vendorCode && 'Vendor Code',
      !apiSecret && 'API Secret',
    ].filter(Boolean);
    if (missing.length) {
      throw BrokerError.validation(
        `Paste a Session Token, or fill all login fields to generate one. Missing: ${missing.join(', ')}.`,
        null,
        this.broker
      );
    }

    const client = new NorenHttpClient({ broker: this.broker, credentials: {}, allowUnauthenticated: true, logger: this.logger });
    const data = await client.request(config.ENDPOINTS.LOGIN, {
      operation: 'login',
      category: 'nonTrading',
      // The login call carries no session key yet.
      jKey: null,
      jData: {
        apkversion: config.APK_VERSION,
        uid,
        pwd: sha256(password),
        factor2: totp,
        vc: vendorCode,
        // Noren's app key is sha256 of "<uid>|<apiSecret>".
        appkey: sha256(`${uid}|${apiSecret}`),
        imei: this.config.imei || 'tradepro-api',
        source: config.SOURCE,
      },
    });

    if (!data || !data.susertoken) {
      throw new BrokerError(ERROR_CODE.INVALID_TOKEN, `${this.broker} did not return a session token — check the password, TOTP, vendor code and API secret.`, { broker: this.broker });
    }
    return {
      sessionToken: data.susertoken,
      actid: data.actid || uid,
      profile: { name: data.uname || null, clientId: data.actid || uid, email: data.email || null, exchanges: data.exarr || [] },
    };
  }

  async authenticate(input = {}) {
    const uid = String(input.userId || '').trim().toUpperCase();
    if (!uid) throw BrokerError.validation('User ID is required.', null, this.broker);

    let sessionToken = String(input.sessionToken || '').trim();
    let actid = String(input.accountId || '').trim().toUpperCase() || null;
    let profile = null;

    if (!sessionToken) {
      if (!this.supportsQuickAuth) {
        throw BrokerError.validation(`A session token is required to connect ${this.config.brokerName || this.broker}.`, null, this.broker);
      }
      const minted = await this._quickAuth(input, uid);
      sessionToken = minted.sessionToken;
      actid = actid || minted.actid;
      profile = minted.profile;
    }

    // Prove the token works (and fill in the profile for a pasted token).
    if (!profile) {
      const details = await this._userDetails({ accessToken: sessionToken, brokerClientId: uid });
      actid = actid || details.clientId || uid;
      profile = details;
    }

    return {
      accessToken: sessionToken,
      refreshToken: null,
      brokerClientId: uid,
      // See the class comment: `apiKey` is the only remaining encrypted slot,
      // and Noren needs the account id alongside the login id.
      apiKey: actid || uid,
      expiresAt: nextSessionExpiry(),
      scopes: [],
      profile,
    };
  }

  /** POST /UserDetails — cheapest call that proves a session is alive. */
  async _userDetails(credentials) {
    const client = new NorenHttpClient({ broker: this.broker, credentials, logger: this.logger });
    const data = await client.request(config.ENDPOINTS.USER_DETAILS, {
      operation: 'userDetails',
      category: 'nonTrading',
      jData: { uid: client.uid },
    });
    return {
      name: (data && data.uname) || null,
      clientId: (data && data.actid) || client.uid,
      email: (data && data.email) || null,
      exchanges: (data && data.exarr) || [],
    };
  }

  async validate(credentials = {}) {
    try {
      const profile = await this._userDetails(credentials);
      return { valid: true, expiresAt: nextSessionExpiry(), profile };
    } catch (err) {
      const e = BrokerError.from(err, this.broker);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        return { valid: false, reason: e.message };
      }
      // A network blip is not proof the token is dead — let the caller retry.
      throw e;
    }
  }

  async revoke(credentials = {}) {
    try {
      const client = new NorenHttpClient({ broker: this.broker, credentials, logger: this.logger });
      await client.request(config.ENDPOINTS.LOGOUT, { operation: 'logout', category: 'nonTrading', jData: { uid: client.uid } });
      return { revoked: true };
    } catch (_) {
      // Best effort: we clear our own copy regardless.
      return { revoked: false };
    }
  }
}

module.exports = NorenAuthProvider;
module.exports.nextSessionExpiry = nextSessionExpiry;

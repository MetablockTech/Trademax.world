/**
 * MetaApiAuthProvider — MANUAL auth for ANY MT4/MT5 broker via MetaApi.
 *
 * There is no token to paste: the user gives their MetaTrader login, password
 * and server name; we hand those to MetaApi which provisions a cloud terminal
 * and logs into the broker to verify them. What we keep afterwards is ONLY the
 * MetaApi `accountId` (in both accessToken + brokerClientId). The MT password is
 * never stored on our side — MetaApi holds it to run the terminal.
 *
 * The broker code arrives via `ctx.broker`, so one class serves Pepperstone,
 * Exness and every other MT broker.
 */
const AuthProvider = require('../base/AuthProvider');
const { MetaApiClient } = require('./MetaApiClient');
const config = require('./config');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { AUTH_MODE } = require('../constants');

const _title = (b) => (b ? b.charAt(0).toUpperCase() + b.slice(1).toLowerCase() : 'Broker');

// Common MT5 server names per broker — SUGGESTIONS for the connect dropdown,
// NOT a whitelist. Server lists change over time and each account is tied to a
// specific one, so the UI also lets the user type any server their account uses
// ("Other"). Keep this a helpful starter set; the user's exact server (shown in
// their MetaTrader terminal / broker email) always wins.
const SERVER_OPTIONS = {
  EXNESS: [
    'Exness-MT5Trial6', 'Exness-MT5Trial7', 'Exness-MT5Trial8', 'Exness-MT5Trial9',
    'Exness-MT5Trial10', 'Exness-MT5Trial14',
    'Exness-MT5Real', 'Exness-MT5Real2', 'Exness-MT5Real3', 'Exness-MT5Real5',
    'Exness-MT5Real8', 'Exness-MT5Real14', 'Exness-MT5Real20',
  ],
  PEPPERSTONE: [
    'Pepperstone-Demo', 'Pepperstone-Edge01', 'Pepperstone-Edge02', 'Pepperstone-Edge03',
    'Pepperstone-Live01', 'Pepperstone-Live02',
  ],
  FXCM: [
    'FXCM-USDDemo01', 'FXCM-USDReal01', 'FXCM-USDReal02', 'FXCM-USDReal05', 'FXCM-USDReal08',
  ],
  IC_MARKETS: [
    'ICMarketsSC-Demo', 'ICMarketsSC-Live01', 'ICMarketsSC-Live02', 'ICMarketsSC-Live03',
    'ICMarketsSC-Live04', 'ICMarketsEU-Live',
  ],
  XM: [
    'XMGlobal-Demo', 'XMGlobal-Real 1', 'XMGlobal-Real 2', 'XMGlobal-Real 36',
    'XMGlobal-Real 80', 'XMGlobal-MT5',
  ],
  FXTM: [
    'ForexTimeFXTM-Demo01', 'ForexTimeFXTM-Live01', 'ForexTimeFXTM-Live02',
    'Exinity-Live', 'Exinity-Demo',
  ],
  HFM: [
    'HFMarketsGlobal-Demo', 'HFMarketsGlobal-Live', 'HFMarketsGlobal-Live2',
    'HFMarketsSV-Demo', 'HFMarketsSV-Live', 'HFMarketsSV-Live2',
  ],
  OCTA: [
    'OctaFX-Demo', 'OctaFX-Real', 'OctaFX-Real2', 'Octa-Demo', 'Octa-Real',
  ],
  FBS: [
    'FBS-Demo', 'FBS-Real', 'FBS-Real-2', 'FBS-Real-3', 'FBS-Real-4',
  ],
  AVATRADE: [
    'Ava-Demo 1-MT5', 'Ava-Real 1-MT5', 'Ava-Real 2-MT5',
    'AvaTrade-Demo', 'AvaTrade-Real',
  ],
  VANTAGE: [
    'VantageInternational-Demo', 'VantageInternational-Live 1',
    'VantageInternational-Live 2', 'VantageInternational-Live 3',
    'VantageInternational-Live 5',
  ],
  TICKMILL: [
    'Tickmill-Demo', 'Tickmill-Live', 'TickmillUK-Demo', 'TickmillUK-Live',
    'TickmillEU-Demo', 'TickmillEU-Live',
  ],
};

class MetaApiAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'login', label: 'MT4/MT5 Login', type: 'text', required: true, placeholder: '61234567', help: 'Your MetaTrader account number.' },
      { key: 'password', label: 'MT4/MT5 Password', type: 'password', required: true, help: 'Master (trading) password — NOT the investor/read-only password.' },
      { key: 'server', label: 'Server', type: 'select', required: true, options: SERVER_OPTIONS[this.broker] || [], allowCustom: true, placeholder: `${_title(this.broker)}-MT5…`, help: 'Pick your server, or choose “Other” to type the exact name shown in MetaTrader.' },
    ];
  }

  async authenticate(input = {}) {
    const login = String(input.login || '').trim();
    const password = String(input.password || '').trim();
    const server = String(input.server || '').trim();
    if (!login) throw BrokerError.validation('MT login is required.', null, this.broker);
    if (!password) throw BrokerError.validation('MT password is required.', null, this.broker);
    if (!server) throw BrokerError.validation('MT server name is required.', null, this.broker);
    if (!config.token()) {
      throw new BrokerError(ERROR_CODE.INVALID_TOKEN, `${_title(this.broker)} is not configured on this server (METAAPI_TOKEN missing).`, { broker: this.broker });
    }

    // Provisioning logs into the broker — invalid creds/server fail right here.
    const { accountId, name } = await new MetaApiClient(this.broker).provision({ login, password, server });

    return {
      accessToken: accountId,     // per-user handle we persist (encrypted at rest)
      apiKey: null,
      brokerClientId: accountId,  // the MetaApi accountId
      refreshToken: null,
      expiresAt: null,            // MetaApi accounts don't expire; MT password lives at MetaApi
      scopes: [config.platform()],
      profile: { name: name || `MT ${login}`, clientId: login },
    };
  }

  async validate(credentials = {}) {
    const accountId = credentials.brokerClientId || credentials.accessToken;
    if (!accountId) return { valid: false, reason: 'No MetaApi account id stored — reconnect.' };
    try {
      const info = await new MetaApiClient(this.broker).ping(accountId);
      return { valid: true, profile: { name: (info && info.name) || null } };
    } catch (err) {
      const e = BrokerError.from(err, this.broker);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED, ERROR_CODE.NOT_CONNECTED].includes(e.code)) {
        return { valid: false, reason: e.message };
      }
      throw e;
    }
  }

  async revoke() {
    return { revoked: false, reason: 'Remove the account from your MetaApi dashboard to fully revoke MT access.' };
  }
}

module.exports = MetaApiAuthProvider;

/**
 * Request signing for spot-crypto exchanges.
 *
 * Every exchange here authenticates with an API key + secret (some also a
 * passphrase) and an HMAC over a per-exchange "prehash" string. The schemes
 * differ in three ways only — what goes into the prehash, which hash, and
 * whether the signature rides in a header or the query string — so each is a
 * small function rather than a whole client.
 *
 * A signer receives the request and returns what to actually send:
 *   { headers, query, body }
 * `query` and `body` are returned (not mutated) because some schemes must add
 * fields (nonce, timestamp) that are themselves part of the signed material.
 *
 * Credentials arrive as stored: `apiKey` (public), `accessToken` (the secret)
 * and `brokerClientId` (the passphrase, for exchanges that use one).
 */
const crypto = require('crypto');

const hmacHex = (algo, key, msg) => crypto.createHmac(algo, key).update(msg).digest('hex');
const hmacB64 = (algo, key, msg) => crypto.createHmac(algo, key).update(msg).digest('base64');

/** Stable query string; empty string when there is nothing to send. */
const qs = (params = {}) => new URLSearchParams(
  Object.entries(params)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => [k, String(v)])
).toString();

const SIGNERS = {
  /**
   * Binance and its clones (MEXC). Signature is HMAC-SHA256 hex over the query
   * string and is APPENDED TO THE QUERY, not sent as a header. Everything —
   * including a POST's parameters — travels in the query string.
   */
  binance({ spec, creds, method, path, query }) {
    const params = { ...query, timestamp: Date.now(), recvWindow: spec.recvWindow || 5000 };
    const base = qs(params);
    const signature = hmacHex('sha256', creds.accessToken, base);
    return {
      headers: { [spec.apiKeyHeader || 'X-MBX-APIKEY']: creds.apiKey, Accept: 'application/json' },
      query: `${base}&signature=${signature}`,
      body: null,
    };
  },

  /**
   * Bybit v5. Prehash is timestamp + apiKey + recvWindow + (query | body), and
   * the signed material must match the bytes actually sent — which is why the
   * JSON body is serialized once, here, and passed straight through.
   */
  bybit({ creds, method, query, body, spec }) {
    const ts = String(Date.now());
    const recv = String(spec.recvWindow || 5000);
    const isGet = method === 'GET' || method === 'DELETE';
    const queryStr = isGet ? qs(query) : '';
    const payload = isGet ? queryStr : (body ? JSON.stringify(body) : '');
    return {
      headers: {
        'X-BAPI-API-KEY': creds.apiKey,
        'X-BAPI-TIMESTAMP': ts,
        'X-BAPI-RECV-WINDOW': recv,
        'X-BAPI-SIGN': hmacHex('sha256', creds.accessToken, ts + creds.apiKey + recv + payload),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      query: queryStr,
      body: isGet ? null : payload,
    };
  },

  /**
   * KuCoin. Prehash is timestamp + METHOD + path-with-query + body. The
   * passphrase is itself HMAC'd and base64'd (key version 2) rather than sent
   * in the clear.
   */
  kucoin({ creds, method, path, query, body }) {
    const ts = String(Date.now());
    const queryStr = qs(query);
    const fullPath = queryStr ? `${path}?${queryStr}` : path;
    const payload = body ? JSON.stringify(body) : '';
    return {
      headers: {
        'KC-API-KEY': creds.apiKey,
        'KC-API-SIGN': hmacB64('sha256', creds.accessToken, ts + method + fullPath + payload),
        'KC-API-TIMESTAMP': ts,
        'KC-API-PASSPHRASE': hmacB64('sha256', creds.accessToken, creds.brokerClientId || ''),
        'KC-API-KEY-VERSION': '2',
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      query: queryStr,
      body: body ? payload : null,
    };
  },

  /** Bitget v2 — same prehash shape as KuCoin, plain passphrase, ISO-free ms ts. */
  bitget({ creds, method, path, query, body }) {
    const ts = String(Date.now());
    const queryStr = qs(query);
    const fullPath = queryStr ? `${path}?${queryStr}` : path;
    const payload = body ? JSON.stringify(body) : '';
    return {
      headers: {
        'ACCESS-KEY': creds.apiKey,
        'ACCESS-SIGN': hmacB64('sha256', creds.accessToken, ts + method + fullPath + payload),
        'ACCESS-TIMESTAMP': ts,
        'ACCESS-PASSPHRASE': creds.brokerClientId || '',
        locale: 'en-US',
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      query: queryStr,
      body: body ? payload : null,
    };
  },

  /**
   * Kraken. The odd one out: private calls are always POST with a form body,
   * the secret is base64 and must be DECODED before use, and the message is a
   * byte concat of the path with a SHA-256 of (nonce + postdata) — not a string
   * concat, which is why this builds Buffers.
   */
  kraken({ creds, path, query, body }) {
    const nonce = String(Date.now() * 1000);
    const form = { nonce, ...(body || {}), ...(query || {}) };
    const postData = qs(form);
    const sha = crypto.createHash('sha256').update(nonce + postData).digest();
    const secret = Buffer.from(creds.accessToken, 'base64');
    const sign = crypto.createHmac('sha512', secret)
      .update(Buffer.concat([Buffer.from(path, 'utf8'), sha]))
      .digest('base64');
    return {
      headers: {
        'API-Key': creds.apiKey,
        'API-Sign': sign,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      query: '',
      body: postData,
    };
  },

  /** Gate.io v4 — newline-joined prehash with a SHA-512 hash of the body. */
  gateio({ creds, method, path, query, body }) {
    const ts = String(Math.floor(Date.now() / 1000));
    const queryStr = qs(query);
    const payload = body ? JSON.stringify(body) : '';
    const hashedPayload = crypto.createHash('sha512').update(payload).digest('hex');
    const prehash = `${method}\n${path}\n${queryStr}\n${hashedPayload}\n${ts}`;
    return {
      headers: {
        KEY: creds.apiKey,
        SIGN: hmacHex('sha512', creds.accessToken, prehash),
        Timestamp: ts,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      query: queryStr,
      body: body ? payload : null,
    };
  },

  /**
   * Crypto.com v1. An RPC envelope rather than REST: the method name, id, key,
   * a flattened params string and a nonce are signed, and the signature travels
   * INSIDE the JSON body. `params` is flattened with keys sorted, which is the
   * part that silently breaks if the ordering is wrong.
   */
  cryptocom({ creds, spec, body, rpcMethod }) {
    const id = Date.now();
    const nonce = Date.now();
    const params = (body && body.params) || {};
    const flat = Object.keys(params).sort()
      .map((k) => `${k}${params[k] == null ? '' : String(params[k])}`).join('');
    const payload = `${rpcMethod}${id}${creds.apiKey}${flat}${nonce}`;
    const envelope = {
      id, nonce, method: rpcMethod, api_key: creds.apiKey, params,
      sig: hmacHex('sha256', creds.accessToken, payload),
    };
    return {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      query: '',
      body: JSON.stringify(envelope),
      _unused: spec,
    };
  },

  /** CoinDCX — signs the exact JSON body, which must carry a timestamp. */
  coindcx({ creds, body }) {
    const payloadObj = { ...(body || {}), timestamp: Date.now() };
    const payload = JSON.stringify(payloadObj);
    return {
      headers: {
        'X-AUTH-APIKEY': creds.apiKey,
        'X-AUTH-SIGNATURE': hmacHex('sha256', creds.accessToken, payload),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      query: '',
      body: payload,
    };
  },
};

module.exports = { SIGNERS, qs };

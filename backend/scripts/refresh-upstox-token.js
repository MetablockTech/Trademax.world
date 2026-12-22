/**
 * refresh-upstox-token.js — get a fresh Upstox daily access token, write it to
 * backend/.env, and (optionally) restart the backend so the Indian real-time
 * feed keeps working past the ~03:30 IST expiry.
 *
 * ── Do you even need this? ────────────────────────────────────────────────
 * Only if INDIAN_FEED=upstox. If you're on the FREE Yahoo feed (default when no
 * Dhan/Upstox creds), Indian prices are ~15-min delayed but NEVER expire — no
 * token, no cron, zero maintenance. Use Upstox only when you need real-time NSE.
 *
 * ── Two ways to run ──────────────────────────────────────────────────────
 * 1) RELIABLE (manual code, ~30s/day) — open the authorize URL this script
 *    prints, log in, copy the `code` from the redirect URL, then:
 *      node scripts/refresh-upstox-token.js --code=THE_CODE --restart
 *
 * 2) HANDS-OFF (cron) — needs UPSTOX_TOTP_SECRET + login creds set; the script
 *    does a TOTP auto-login to fetch the code itself:
 *      node scripts/refresh-upstox-token.js --restart
 *    ⚠️ Auto-login hits Upstox's *internal* login endpoints, which are
 *    undocumented and change without notice. If the cron ever stops working,
 *    the endpoints moved — fall back to (1) or re-verify _autoLoginForCode().
 *
 * ── Env (backend/.env) ───────────────────────────────────────────────────
 *   UPSTOX_API_KEY, UPSTOX_API_SECRET, UPSTOX_REDIRECT_URI   (required)
 *   UPSTOX_MOBILE, UPSTOX_PIN, UPSTOX_TOTP_SECRET            (auto-login only)
 *   UPSTOX_RESTART_CMD=docker compose up -d --force-recreate backend   (used by --restart)
 *   ⚠️ Not `docker compose restart`: the container reads backend/.env (env_file)
 *   only when it is CREATED, so a restart keeps the old, expired token.
 *
 * ── Cron (server, ~03:45 IST = 22:15 UTC daily) ──────────────────────────
 *   15 22 * * * cd /path/to/backend && /usr/bin/node scripts/refresh-upstox-token.js --restart >> /var/log/upstox-token.log 2>&1
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ENV_PATH = path.join(__dirname, '..', '.env');
const API_KEY = process.env.UPSTOX_API_KEY;
const API_SECRET = process.env.UPSTOX_API_SECRET;
const REDIRECT = process.env.UPSTOX_REDIRECT_URI;

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : null;
};
const has = (name) => process.argv.includes(`--${name}`);

function authorizeUrl() {
  const q = new URLSearchParams({ response_type: 'code', client_id: API_KEY, redirect_uri: REDIRECT });
  return `https://api.upstox.com/v2/login/authorization/dialog?${q.toString()}`;
}

// RELIABLE — documented Upstox v2 token exchange.
async function exchangeCode(code) {
  const body = new URLSearchParams({
    code, client_id: API_KEY, client_secret: API_SECRET, redirect_uri: REDIRECT, grant_type: 'authorization_code',
  });
  const r = await fetch('https://api.upstox.com/v2/login/authorization/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    throw new Error(`token exchange failed (${r.status}): ${JSON.stringify(j).slice(0, 300)}`);
  }
  return j.access_token;
}

// EXPERIMENTAL — TOTP auto-login to obtain the one-time auth `code` without a
// browser. Uses Upstox's internal login API (subject to change). Returns the
// code, or throws with a clear message so the caller can fall back to --code.
async function _autoLoginForCode() {
  const { authenticator } = require('otplib');
  const mobile = process.env.UPSTOX_MOBILE;
  const pin = process.env.UPSTOX_PIN;
  const totpSecret = process.env.UPSTOX_TOTP_SECRET;
  if (!mobile || !pin || !totpSecret) {
    throw new Error('auto-login needs UPSTOX_MOBILE, UPSTOX_PIN, UPSTOX_TOTP_SECRET (or pass --code=…)');
  }
  const H = { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' };
  const post = async (url, payload) => {
    const r = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(payload) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${url.split('/').pop()} → ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
    return j;
  };

  // 1FA: submit mobile → get a session/user id. 2FA: submit TOTP. Then request
  // the OAuth code for our client. Endpoint shapes below match the Upstox v6
  // login API at time of writing — VERIFY if this ever 4xx's.
  const one = await post('https://service.upstox.com/login/open/v6/auth/1fa', { data: { mobileNumber: mobile } });
  const userId = one?.data?.userId || one?.data?.user_id;
  if (!userId) throw new Error(`1fa returned no userId: ${JSON.stringify(one).slice(0, 200)}`);

  const totp = authenticator.generate(totpSecret);
  await post('https://service.upstox.com/login/open/v6/auth/2fa', { data: { userId, twoFAMethod: 'TOTP', inputText: totp } });

  // PIN step (some accounts) — best-effort, ignore if not required.
  try { await post('https://service.upstox.com/login/open/v6/auth/2fa/pin', { data: { userId, pin } }); } catch (_) { /* pin may be part of 2fa */ }

  // Ask Upstox to mint the OAuth code for our client_id + redirect.
  const oauth = await post('https://service.upstox.com/login/open/v6/auth/authorize', {
    data: { clientId: API_KEY, redirectUri: REDIRECT, responseType: 'code', userId },
  });
  const code = oauth?.data?.code || (oauth?.data?.redirectUri && new URL(oauth.data.redirectUri).searchParams.get('code'));
  if (!code) throw new Error(`authorize returned no code: ${JSON.stringify(oauth).slice(0, 200)}`);
  return code;
}

function writeEnvToken(token) {
  let env = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
  const line = `UPSTOX_ACCESS_TOKEN=${token}`;
  if (/^UPSTOX_ACCESS_TOKEN=.*$/m.test(env)) env = env.replace(/^UPSTOX_ACCESS_TOKEN=.*$/m, line);
  else env += (env.endsWith('\n') || env === '' ? '' : '\n') + line + '\n';
  fs.writeFileSync(ENV_PATH, env);
}

(async () => {
  if (!API_KEY || !API_SECRET || !REDIRECT) {
    console.error('Set UPSTOX_API_KEY, UPSTOX_API_SECRET, UPSTOX_REDIRECT_URI in backend/.env');
    console.error('Authorize URL (once configured):', API_KEY ? authorizeUrl() : '(set API_KEY first)');
    process.exit(1);
  }

  let code = arg('code');
  if (!code) {
    console.log('No --code given; attempting TOTP auto-login…');
    try {
      code = await _autoLoginForCode();
      console.log('auto-login: got auth code');
    } catch (e) {
      console.error('auto-login failed:', e.message);
      console.error('\nFall back to manual: open this URL, log in, copy `code` from the redirect, then re-run with --code=…\n  ' + authorizeUrl());
      process.exit(2);
    }
  }

  const token = await exchangeCode(code);
  writeEnvToken(token);
  console.log('✓ UPSTOX_ACCESS_TOKEN written to backend/.env (…' + token.slice(-6) + ')');

  if (has('restart')) {
    // Recreate, not restart: env_file is read only at container creation.
    const cmd = process.env.UPSTOX_RESTART_CMD || 'docker compose up -d --force-recreate backend';
    console.log('restarting backend:', cmd);
    try { execSync(cmd, { stdio: 'inherit', cwd: path.join(__dirname, '..') }); }
    catch (e) { console.error('restart failed (do it manually):', e.message); }
  } else {
    console.log('Now restart the backend so it picks up the new token (or pass --restart).');
  }
  process.exit(0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });

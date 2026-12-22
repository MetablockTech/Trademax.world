#!/usr/bin/env node
/**
 * Which Binance account is this connection's key for — and can it trade?
 *
 * The order pad reads "0.00 USDT available" and every buy fails with
 * "insufficient balance" while the Binance app shows USDT in Spot. Both of our
 * figures come from Binance's own API for the account the stored KEY belongs
 * to, so the usual answer is that the key was made in another account (a
 * sub-account, or a second login). This prints the key's account UID to
 * compare with the UID on the Binance profile page.
 *
 * READ-ONLY: two signed GETs, sent directly — no adapter, so no audit row is
 * written. Prints no key, no secret and no amounts: only the UID, the
 * permissions, and the NAMES of the coins the account holds.
 *
 *   node scripts/binance-account-check.js user@example.com
 */
require('dotenv').config();
const crypto = require('crypto');
const mongoose = require('mongoose');

const who = process.argv[2];
if (!who) {
  console.error('Usage: node scripts/binance-account-check.js <email | userId>');
  process.exit(1);
}

const BASE = process.env.BINANCE_API_BASE || 'https://api.binance.com';

// A few of Binance's wallet READS are POSTs (getUserAsset, get-funding-asset);
// they change nothing.
async function signedGet(creds, path, query = {}, method = 'GET') {
  const params = new URLSearchParams({ ...query, timestamp: String(Date.now()), recvWindow: '5000' }).toString();
  const signature = crypto.createHmac('sha256', creds.accessToken).update(params).digest('hex');
  const res = await fetch(`${BASE}${path}?${params}&signature=${signature}`, {
    method,
    headers: { 'X-MBX-APIKEY': creds.apiKey, Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const why = body && body.msg ? `${body.code}: ${body.msg}` : `HTTP ${res.status}`;
    throw new Error(why);
  }
  return body;
}

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, family: 4 });
  const User = require('../src/models/User');
  const BrokerConnection = require('../src/models/BrokerConnection');
  const connectionService = require('../src/services/broker/brokerConnection.service');

  // Email is unique per broker, not platform-wide: check every account that has it.
  const users = mongoose.Types.ObjectId.isValid(who)
    ? await User.find({ _id: who }).select('email').lean()
    : await User.find({ email: String(who).toLowerCase() }).select('email').lean();
  if (!users.length) { console.error(`No user matches "${who}".`); process.exit(1); }

  for (const user of users) {
    const conn = await BrokerConnection.findOne({ userId: user._id, broker: 'BINANCE' }).lean();
    console.log(`\n═══ ${user.email} (${user._id}) ═══`);
    if (!conn) { console.log('  no Binance connection'); continue; }
    console.log(`  connection: status=${conn.status}  connected/updated=${conn.updatedAt ? new Date(conn.updatedAt).toISOString().slice(0, 16) : '—'}`);

    let creds;
    try {
      creds = await connectionService.getCredentials(user._id, 'BINANCE');
    } catch (e) {
      console.log(`  cannot use the stored key: ${e.message}`);
      continue;
    }

    try {
      const acct = await signedGet(creds, '/api/v3/account', { omitZeroBalances: 'true' });
      const held = (acct.balances || []).filter((b) => Number(b.free) + Number(b.locked) > 0);
      const usdt = (acct.balances || []).find((b) => b.asset === 'USDT');
      console.log('\n  THE KEY\'S ACCOUNT (Spot wallet):');
      console.log(`    UID              ${acct.uid ?? '(not returned)'}   ← compare with Binance → Profile → UID`);
      console.log(`    account type     ${acct.accountType}   canTrade=${acct.canTrade}`);
      console.log(`    coins held       ${held.length ? held.map((b) => b.asset).join(', ') : '(none)'}`);
      console.log(`    USDT free > 0    ${usdt && Number(usdt.free) > 0 ? 'yes' : 'NO'}`);
      // The Binance app's asset list counts locked coins too; an order can only use free ones.
      console.log(`    USDT locked > 0  ${usdt && Number(usdt.locked) > 0 ? 'yes   ← held by an open order' : 'no'}`);
    } catch (e) {
      console.log(`  account read failed: ${e.message}`);
    }

    try {
      const open = await signedGet(creds, '/api/v3/openOrders');
      const list = Array.isArray(open) ? open : [];
      console.log(`    open orders      ${list.length}${list.length ? `  (${[...new Set(list.map((o) => o.symbol))].join(', ')})` : ''}`);
    } catch (e) {
      console.log(`  open-orders read failed: ${e.message}`);
    }

    // The Binance website's total counts more than the Spot API's free/locked:
    // FROZEN coins (a deposit held for the sender's details under the Travel
    // Rule, or a risk-control hold) and the Funding wallet. Neither can trade.
    const flags = (row) => (row
      ? ['free', 'locked', 'freeze', 'withdrawing'].filter((k) => Number(row[k]) > 0).join(', ') || 'nothing'
      : 'nothing');
    try {
      const spot = await signedGet(creds, '/sapi/v3/asset/getUserAsset', { asset: 'USDT' }, 'POST');
      const row = (Array.isArray(spot) ? spot : []).find((a) => a.asset === 'USDT');
      console.log('\n  WHERE THE USDT IS:');
      console.log(`    Spot wallet      ${flags(row)}${row && Number(row.freeze) > 0 ? '   ← FROZEN: shown on the website, cannot trade' : ''}`);
    } catch (e) {
      console.log(`  spot asset read failed: ${e.message}`);
    }
    try {
      const funding = await signedGet(creds, '/sapi/v1/asset/get-funding-asset', { asset: 'USDT' }, 'POST');
      const row = (Array.isArray(funding) ? funding : []).find((a) => a.asset === 'USDT');
      console.log(`    Funding wallet   ${flags(row)}${row && Number(row.free) > 0 ? '   ← move it: Transfer → Funding to Spot' : ''}`);
    } catch (e) {
      console.log(`  funding read failed: ${e.message}`);
    }

    try {
      const DEPOSIT_STATUS = {
        0: 'pending', 1: 'credited', 2: 'rejected', 6: 'credited, cannot withdraw yet',
        7: 'wrong deposit', 8: 'WAITING FOR YOU (sender details)',
      };
      const deps = await signedGet(creds, '/sapi/v1/capital/deposit/hisrec', { coin: 'USDT', limit: '10' });
      const list = Array.isArray(deps) ? deps : [];
      console.log(`\n  RECENT USDT DEPOSITS (${list.length}, newest first):`);
      for (const d of list) {
        const when = d.insertTime ? new Date(d.insertTime).toISOString().slice(0, 16) : '—';
        const status = DEPOSIT_STATUS[d.status] || `status ${d.status}`;
        const wallet = d.walletType === 1 ? 'Funding' : d.walletType === 0 ? 'Spot' : '?';
        const travel = d.travelRuleStatus != null ? `  travelRule=${d.travelRuleStatus}` : '';
        console.log(`    ${when}  ${String(d.network || '').padEnd(6)} ${status}  → ${wallet}${travel}`);
      }
      if (!list.length) console.log('    (none)');
    } catch (e) {
      console.log(`  deposit history read failed: ${e.message}`);
    }

    try {
      const r = await signedGet(creds, '/sapi/v1/account/apiRestrictions');
      console.log('\n  THE KEY\'S PERMISSIONS:');
      if (r.createTime) console.log(`    created          ${new Date(r.createTime).toISOString().slice(0, 16)} UTC   ← find this key in API Management`);
      console.log(`    reading          ${r.enableReading}`);
      console.log(`    spot trading     ${r.enableSpotAndMarginTrading}`);
      console.log(`    IP restricted    ${r.ipRestrict}`);
      console.log(`    withdrawals      ${r.enableWithdrawals}${r.enableWithdrawals ? '   ← turn this OFF' : ''}`);
    } catch (e) {
      console.log(`  permission read failed: ${e.message}`);
    }
  }
  console.log('');
  await mongoose.disconnect();
})().catch(async (e) => {
  console.error(e.message || e);
  try { await mongoose.disconnect(); } catch (_) { /* */ }
  process.exit(1);
});

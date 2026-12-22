#!/usr/bin/env node
/**
 * Why did a broker refuse?
 *
 * Once a connection is marked INVALID every later call is refused by OUR gate
 * — "Your BINANCE connection is invalid. Reconnect to continue." — without the
 * broker being contacted at all. That message is a status, not a reason. The
 * reason was recorded when the ORIGINAL call failed, and this prints it.
 *
 * READ-ONLY.
 *
 *   node scripts/broker-errors.js user@example.com
 *   node scripts/broker-errors.js user@example.com BINANCE
 *   node scripts/broker-errors.js user@example.com BINANCE 30
 */
require('dotenv').config();
const mongoose = require('mongoose');

const [who, brokerArg, limitArg] = process.argv.slice(2);
if (!who) {
  console.error('Usage: node scripts/broker-errors.js <email | userId> [BROKER] [limit]');
  process.exit(1);
}
const LIMIT = Number(limitArg) > 0 ? Number(limitArg) : 15;

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, family: 4 });

  const User = require('../src/models/User');
  const BrokerConnection = require('../src/models/BrokerConnection');
  const BrokerErrorModel = require('../src/models/BrokerError');

  const user = mongoose.Types.ObjectId.isValid(who)
    ? await User.findById(who)
    : await User.findOne({ email: String(who).toLowerCase() });
  if (!user) { console.error(`No user matches "${who}".`); process.exit(1); }

  const connFilter = { userId: user._id };
  if (brokerArg) connFilter.broker = String(brokerArg).toUpperCase();
  const conns = await BrokerConnection.find(connFilter).lean();

  console.log(`\n═══ ${user.email} ═══\n`);
  console.log('  CONNECTIONS — the status is what our own gate refuses on:');
  for (const c of conns) {
    console.log(`    ${String(c.broker).padEnd(14)} status=${String(c.status).padEnd(12)}`
      + ` default=${!!c.isDefault}  updated=${c.updatedAt ? new Date(c.updatedAt).toISOString().slice(0, 16) : '—'}`);
    // lastError is a sub-document {code, message, at}, not a string.
    if (c.lastError && c.lastError.code) {
      console.log(`      lastError: [${c.lastError.code}] ${c.lastError.message || ''}`
        + (c.lastError.at ? `  at ${new Date(c.lastError.at).toISOString().slice(0, 19)}` : ''));
    }
  }
  if (!conns.length) console.log('    (none)');

  const errFilter = { userId: user._id };
  if (brokerArg) errFilter.broker = String(brokerArg).toUpperCase();
  const errors = await BrokerErrorModel.find(errFilter).sort({ createdAt: -1 }).limit(LIMIT).lean();

  console.log(`\n  RECORDED FAILURES (newest first, ${errors.length}):`);
  for (const e of errors) {
    console.log(`\n    ${new Date(e.createdAt).toISOString().slice(0, 19)}  ${e.broker}  ${e.operation || '?'}  [${e.code}]`);
    console.log(`      ${e.message}`);
    // The exchange's own words, which the category above is only a summary of.
    if (e.brokerMessage) console.log(`      broker said: ${e.brokerMessage}`);
    if (e.brokerCode) console.log(`      broker code: ${e.brokerCode}`);
    if (e.httpStatus) console.log(`      http: ${e.httpStatus}`);
    if (e.stack) console.log(`      stack: ${String(e.stack).split('\n')[0]}`);
  }
  if (!errors.length) {
    console.log('    (none recorded — the failure predates this collection, or the TTL expired it)');
  }

  console.log('');
  await mongoose.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });

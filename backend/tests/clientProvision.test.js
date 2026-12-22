/**
 * Desk-opened clients — against a real (local, scratch) MongoDB.
 *
 * Run:  node tests/clientProvision.test.js
 *
 * Uses mongodb://127.0.0.1:27017/client_provision_scratch_test — hardcoded,
 * never MONGODB_URI — and drops it before and after. Skips (exit 0) when no
 * local Mongo answers.
 *
 * What must hold:
 *   • a manager's client lands under that manager, gets a Login ID (User ID),
 *     a live account, the opening balance, and the password once — hashed,
 *     never stored in clear;
 *   • a blank password is generated (8 chars, letters + digits);
 *   • the manager's per-credit limit applies to the opening amount;
 *   • a manager can reset only their own client's password, and the reset
 *     signs every session out.
 */
const assert = require('assert');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

const SCRATCH = 'mongodb://127.0.0.1:27017/client_provision_scratch_test';

const User = require('../src/models/User');
const TradingAccount = require('../src/models/TradingAccount');
const { Wallet } = require('../src/models/Wallet');
const svc = require('../src/services/clientProvision.service');

const rejects = async (p, code) => {
  try { await p; } catch (e) { assert.strictEqual(e.code, code, `expected ${code}, got ${e.code} (${e.message})`); return; }
  assert.fail(`expected ${code}`);
};

(async () => {
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log('SKIP — no local MongoDB on 27017:', e.message);
    process.exit(0);
  }
  await mongoose.connection.dropDatabase();
  let passed = 0;
  const step = (n) => { passed += 1; console.log(`✓ ${n}`); };
  try {
    const admin = await User.create({ email: 'adm@x.test', passwordHash: 'x', role: 'ADMIN' });
    const mgr = await User.create({ email: 'mgr@x.test', passwordHash: 'x', role: 'MANAGER', adminId: admin._id, hierarchyLimits: { maxDepositLimit: 5000 } });
    const mgr2 = await User.create({ email: 'mgr2@x.test', passwordHash: 'x', role: 'MANAGER', adminId: admin._id });

    const out = await svc.createClient({ actor: mgr.toObject(), body: { firstName: 'Demo', lastName: 'Client', password: 'DEMO1234', amount: '2500', leverage: 200 } });
    assert.ok(/^USR\d+$/.test(out.loginId), out.loginId);
    assert.strictEqual(out.password, 'DEMO1234');
    assert.strictEqual(out.name, 'Demo Client');
    assert.strictEqual(out.email, null, 'no email given → none shown');
    const u = await User.findById(out.userId).lean();
    assert.strictEqual(String(u.managerId), String(mgr._id));
    assert.strictEqual(String(u.adminId), String(admin._id));
    assert.ok(await bcrypt.compare('DEMO1234', u.passwordHash));
    assert.ok(!JSON.stringify(u).includes('DEMO1234'), 'password never stored in clear');
    const acc = await TradingAccount.findOne({ userId: u._id }).lean();
    assert.strictEqual(acc.accountNumber, out.accountNumber);
    assert.strictEqual(acc.leverage, 200);
    const w = await Wallet.findOne({ accountId: acc._id }).lean();
    assert.strictEqual(Number(w.balance), 2500);
    step('manager opens a funded client with a Login ID');

    const gen = await svc.createClient({ actor: mgr.toObject(), body: { firstName: 'Second', email: 'Second@Client.test' } });
    assert.ok(/^(?=.*[a-zA-Z])(?=.*\d)[a-zA-Z\d]{8}$/.test(gen.password), gen.password);
    assert.strictEqual(gen.passwordGenerated, true);
    assert.strictEqual(gen.email, 'second@client.test');
    await rejects(svc.createClient({ actor: mgr.toObject(), body: { firstName: 'Dup', email: 'second@client.test' } }), 'EMAIL_TAKEN');
    step('generated password; email optional and unique');

    await rejects(svc.createClient({ actor: mgr.toObject(), body: { firstName: 'Big', amount: 9000 } }), 'OVER_DEPOSIT_LIMIT');
    await rejects(svc.createClient({ actor: mgr.toObject(), body: { firstName: '' } }), 'VALIDATION_ERROR');
    await rejects(svc.createClient({ actor: mgr.toObject(), body: { firstName: 'X', password: '123' } }), 'VALIDATION_ERROR');
    step('limits and validation');

    await User.updateOne({ _id: out.userId }, { $set: { refreshTokens: [{ token: 't1' }] } });
    await rejects(svc.resetClientPassword({ actor: mgr2.toObject(), userId: out.userId }), 'FORBIDDEN');
    const r = await svc.resetClientPassword({ actor: mgr.toObject(), userId: out.userId, password: 'NewPass99' });
    assert.strictEqual(r.loginId, out.loginId);
    const after = await User.findById(out.userId).lean();
    assert.ok(await bcrypt.compare('NewPass99', after.passwordHash));
    assert.strictEqual(after.refreshTokens.length, 0, 'sessions signed out');
    const byAdmin = await svc.resetClientPassword({ actor: admin.toObject(), userId: out.userId });
    assert.strictEqual(byAdmin.passwordGenerated, true);
    step('reset: own clients only, sessions signed out');

    console.log(`\n${passed}/4 passed`);
  } catch (e) {
    console.error('✗', e.stack || e.message);
    process.exitCode = 1;
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
})();

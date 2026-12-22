/**
 * The manager desk, end to end over HTTP — against a real (local, scratch)
 * MongoDB and the real routers / middleware.
 *
 * Run:  node tests/managerDesk.test.js
 *
 * Uses mongodb://127.0.0.1:27017/manager_desk_scratch_test — hardcoded, never
 * MONGODB_URI — and drops it before and after. Skips (exit 0) when no local
 * Mongo answers.
 *
 * What must hold:
 *   1. Managers per admin are UNLIMITED unless the admin has a Max Managers
 *      (hierarchyLimits.maxManagers); an explicit limit still applies.
 *   2. Every manager module is enforced on the server by its permission and
 *      scoped to the manager's own clients: USER_MANAGEMENT, DEPOSITS (add
 *      funds), ORDERS_MANAGEMENT, REPORTS, AUDIT_LOGS, SUPPORT_TICKETS.
 *      WITHDRAWALS is gone from the catalogue.
 *   3. Add funds credits only the manager's own client, through the wallet
 *      ledger (ADJUSTMENT) with an audit row.
 *   4. mustChangePassword: set by the desk (create / reset), never by a self
 *      sign-up; login and /me carry it; every other call is 403
 *      PASSWORD_CHANGE_REQUIRED until change-password (new ≠ old) clears it.
 */
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-access-secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret';
process.env.HIERARCHY_DEBUG = 'false';
delete process.env.ADMIN_REQUIRE_2FA;

const assert = require('assert');
const express = require('express');
const mongoose = require('mongoose');

const SCRATCH = 'mongodb://127.0.0.1:27017/manager_desk_scratch_test';

const User = require('../src/models/User');
const TradingAccount = require('../src/models/TradingAccount');
const Trade = require('../src/models/Trade');
const { Wallet, WalletLedger } = require('../src/models/Wallet');
const { AuditLog } = require('../src/models');
const { Conversation } = require('../src/models/Chat');
const { signAccessToken } = require('../src/utils/jwt');
const hierarchy = require('../src/services/hierarchyService');
const provision = require('../src/services/clientProvision.service');
const { MANAGER_PERMISSIONS, effectivePermissions } = require('../src/config/managerPermissions');
const { passwordChangeAllowed } = require('../src/middleware/auth');

const app = express();
app.use(express.json());
app.use('/api/auth', require('../src/routes/auth'));
app.use('/api/hierarchy', require('../src/routes/hierarchy'));
app.use('/api/order-management', require('../src/routes/adminOrders'));
app.use('/api/chat', require('../src/routes/chat'));
app.use(require('../src/middleware/errorHandler').errorHandler);

let base = '';
const call = async (method, path, { token, body } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch (_) { /* empty */ }
  return { status: res.status, body: json, code: json && json.error && json.error.code, data: json && json.data };
};
const tokenOf = (u) => signAccessToken({ sub: String(u._id), role: u.role });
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
  const server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;

  let passed = 0;
  const TOTAL = 9;
  const step = (n) => { passed += 1; console.log(`✓ ${n}`); };
  try {
    const sa = await User.create({ email: 'sa@x.test', passwordHash: 'x', role: 'SUPER_ADMIN' });
    const admin = await User.create({ email: 'adm@x.test', passwordHash: 'x', role: 'ADMIN' });

    // ── 1. unlimited managers by default; an explicit limit still applies ──
    for (let i = 0; i < 12; i += 1) {
      await hierarchy.createRole('MANAGER', { email: `m${i}@x.test`, password: 'Pw!12345' }, admin.toObject());
    }
    assert.strictEqual(await User.countDocuments({ role: 'MANAGER', adminId: admin._id }), 12, '12 managers, past the old default of 10');
    const capped = await User.create({ email: 'capped@x.test', passwordHash: 'x', role: 'ADMIN', hierarchyLimits: { maxManagers: 2 } });
    await hierarchy.createRole('MANAGER', { email: 'c1@x.test', password: 'Pw!12345' }, capped.toObject());
    await hierarchy.createRole('MANAGER', { email: 'c2@x.test', password: 'Pw!12345' }, capped.toObject());
    await rejects(hierarchy.createRole('MANAGER', { email: 'c3@x.test', password: 'Pw!12345' }, capped.toObject()), 'CAP_REACHED');
    // A manager transfer into an admin without a limit is never refused for count.
    const moved = await hierarchy.transferManager((await User.findOne({ email: 'c1@x.test' }))._id, admin._id, { actor: sa });
    assert.strictEqual(String(moved.toAdminId), String(admin._id));
    const wl = await hierarchy.workload({ adminId: admin._id });
    assert.ok(wl.admins.every((a) => a.managerCapacity === null), 'no manager cap reported for an admin without a limit');
    step('managers per admin: unlimited by default, explicit Max Managers enforced');

    // ── the cast: two managers, each with clients ──
    const mgrA = await User.create({ email: 'mgra@x.test', passwordHash: 'x', role: 'MANAGER', adminId: admin._id, firstName: 'Mgr', lastName: 'A' });
    const mgrB = await User.create({ email: 'mgrb@x.test', passwordHash: 'x', role: 'MANAGER', adminId: admin._id });
    const credsA = await provision.createClient({ actor: mgrA.toObject(), body: { firstName: 'Client', lastName: 'A', password: 'Start123', amount: 100 } });
    const credsB = await provision.createClient({ actor: mgrB.toObject(), body: { firstName: 'Client', lastName: 'B', password: 'Start123' } });
    const clientA = await User.findById(credsA.userId);
    const clientB = await User.findById(credsB.userId);
    const accA = await TradingAccount.findOne({ userId: clientA._id }).lean();

    // ── 2. permission catalogue ──
    assert.ok(!MANAGER_PERMISSIONS.some((p) => p.key === 'WITHDRAWALS'), 'WITHDRAWALS removed');
    assert.ok(!('WITHDRAWALS' in effectivePermissions({ WITHDRAWALS: true })), 'a stored WITHDRAWALS override is ignored');
    const setPerms = async (m, perms) => {
      await User.updateOne({ _id: m._id }, { $set: { managerPermissions: perms } });
    };
    const tA = tokenOf(mgrA);

    // USER_MANAGEMENT
    await setPerms(mgrA, { USER_MANAGEMENT: false, SUPPORT_TICKETS: false });
    assert.strictEqual((await call('GET', '/api/hierarchy/users', { token: tA })).code, 'PERMISSION_DENIED');
    await setPerms(mgrA, { USER_MANAGEMENT: true });
    let r = await call('GET', '/api/hierarchy/users', { token: tA });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.data.items.map((u) => String(u._id)), [String(clientA._id)], 'only own clients');
    step('USER_MANAGEMENT: 403 without it; own clients only with it');

    // ORDERS_MANAGEMENT
    await setPerms(mgrA, { ORDERS_MANAGEMENT: false });
    r = await call('GET', '/api/order-management/summary', { token: tA });
    assert.strictEqual(r.status, 403); assert.strictEqual(r.code, 'PERMISSION_DENIED');
    await setPerms(mgrA, { ORDERS_MANAGEMENT: true });
    r = await call('GET', '/api/order-management/summary', { token: tA });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    // A manager still can't run the dealing desk's destructive actions.
    r = await call('GET', '/api/order-management/desk/clients', { token: tA });
    assert.strictEqual(r.status, 403);
    step('ORDERS_MANAGEMENT: enforced on the server');

    // SUPPORT_TICKETS
    await Conversation.create({ userId: clientA._id, managerId: mgrA._id });
    await Conversation.create({ userId: clientB._id, managerId: mgrB._id });
    await setPerms(mgrA, { SUPPORT_TICKETS: false });
    r = await call('GET', '/api/chat/conversations', { token: tA });
    assert.strictEqual(r.code, 'PERMISSION_DENIED');
    await setPerms(mgrA, { SUPPORT_TICKETS: true });
    r = await call('GET', '/api/chat/conversations', { token: tA });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const convs = r.data.items || r.data.conversations || r.data;
    assert.ok(Array.isArray(convs) && convs.length === 1 && String(convs[0].userId) === String(clientA._id), JSON.stringify(r.data));
    // A client's own chat is not affected by any manager switch.
    r = await call('GET', '/api/chat/upload-config', { token: tokenOf(clientB) });
    assert.notStrictEqual(r.code, 'PERMISSION_DENIED');
    step('SUPPORT_TICKETS: enforced on the server; own conversations only');

    // REPORTS
    const oid = () => new mongoose.Types.ObjectId();
    const trade = (buyUserId, sellUserId) => ({
      instrumentId: oid(), symbol: 'EURUSD', buyOrderId: oid(), sellOrderId: oid(), buyUserId, sellUserId,
      buyAccountId: oid(), sellAccountId: oid(), price: '1.1', quantity: '1', routing: 'INTERNAL_MATCHING',
    });
    await Trade.create([trade(clientA._id, clientB._id), trade(clientB._id, sa._id)]);
    await setPerms(mgrA, { REPORTS: false });
    assert.strictEqual((await call('GET', '/api/hierarchy/reports/trades', { token: tA })).code, 'PERMISSION_DENIED');
    await setPerms(mgrA, { REPORTS: true });
    r = await call('GET', '/api/hierarchy/reports/trades', { token: tA });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.length, 1, 'only trades with an own client');
    assert.strictEqual(String(r.data[0].buyUserId), String(clientA._id));
    assert.strictEqual(r.data[0].sellUserId, null, "the other manager's client is blanked");
    assert.strictEqual(r.data[0].sellAccountId, null);
    // Admins keep their own report; this one is managers-only.
    assert.strictEqual((await call('GET', '/api/hierarchy/reports/trades', { token: tokenOf(admin) })).status, 403);
    step('REPORTS: enforced; own clients’ trades only, counterparty blanked');

    // AUDIT_LOGS
    await AuditLog.create([
      { actorId: mgrA._id, actorRole: 'MANAGER', action: 'CLIENT_CREATED', targetType: 'USER', targetId: String(clientA._id) },
      { actorId: admin._id, actorRole: 'ADMIN', action: 'BALANCE_ADJUSTMENT', targetType: 'USER', targetId: String(clientA._id), ip: '10.0.0.1' },
      { actorId: mgrB._id, actorRole: 'MANAGER', action: 'CLIENT_CREATED', targetType: 'USER', targetId: String(clientB._id) },
    ]);
    await setPerms(mgrA, { AUDIT_LOGS: false });
    assert.strictEqual((await call('GET', '/api/hierarchy/audit-log', { token: tA })).code, 'PERMISSION_DENIED');
    await setPerms(mgrA, { AUDIT_LOGS: true });
    r = await call('GET', '/api/hierarchy/audit-log', { token: tA });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.total, 1);
    assert.ok(r.data.items.every((l) => String(l.actorId) === String(mgrA._id)), 'own actions only');
    step('AUDIT_LOGS: enforced; the manager’s own actions only');

    // ── 3. add funds (DEPOSITS) ──
    await setPerms(mgrA, { DEPOSITS: false });
    r = await call('POST', `/api/hierarchy/clients/${clientA._id}/add-funds`, { token: tA, body: { amount: 250 } });
    assert.strictEqual(r.code, 'PERMISSION_DENIED');
    await setPerms(mgrA, { DEPOSITS: true });
    r = await call('POST', `/api/hierarchy/clients/${clientB._id}/add-funds`, { token: tA, body: { amount: 250 } });
    assert.strictEqual(r.status, 403); assert.strictEqual(r.code, 'FORBIDDEN', 'another manager’s client');
    assert.strictEqual(Number((await Wallet.findOne({ userId: clientB._id }).lean()).balance), 0, 'B untouched');
    r = await call('POST', `/api/hierarchy/clients/${clientA._id}/add-funds`, { token: tA, body: { amount: 0 } });
    assert.strictEqual(r.code, 'VALIDATION_ERROR');
    r = await call('POST', `/api/hierarchy/clients/${clientA._id}/add-funds`, { token: tA, body: { amount: 250.5, note: 'cash at desk' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.data.amount, 250.5);
    assert.strictEqual(r.data.balance, 350.5);
    assert.strictEqual(r.data.accountNumber, accA.accountNumber);
    const wA = await Wallet.findOne({ accountId: accA._id }).lean();
    assert.strictEqual(Number(wA.balance), 350.5);
    const led = await WalletLedger.find({ accountId: accA._id }).sort({ createdAt: 1 }).lean();
    const last = led[led.length - 1];
    assert.strictEqual(last.type, 'ADJUSTMENT');
    assert.strictEqual(Number(last.amount), 250.5);
    assert.ok(/your manager/.test(last.note) && /cash at desk/.test(last.note), last.note);
    const aud = await AuditLog.findOne({ action: 'CLIENT_FUNDS_ADDED' }).lean();
    assert.ok(aud && String(aud.actorId) === String(mgrA._id) && aud.targetId === String(clientA._id) && aud.metadata.amount === 250.5);
    // The per-credit ceiling (Hierarchy → Limits) applies.
    await User.updateOne({ _id: mgrA._id }, { $set: { 'hierarchyLimits.maxDepositLimit': 100 } });
    r = await call('POST', `/api/hierarchy/clients/${clientA._id}/add-funds`, { token: tA, body: { amount: 101 } });
    assert.strictEqual(r.code, 'OVER_DEPOSIT_LIMIT');
    step('add funds: own clients only, ledger ADJUSTMENT + audit row, limit honoured');

    // ── 4. mustChangePassword ──
    assert.strictEqual(clientA.mustChangePassword, true, 'desk-created client is flagged');
    const selfReg = await User.create({ email: 'self@x.test', passwordHash: 'x' });
    assert.strictEqual(selfReg.mustChangePassword, false, 'a self sign-up is not');

    // Login with the Login ID; the answer carries the flag.
    r = await call('POST', '/api/auth/login', { body: { email: credsA.loginId, password: 'Start123' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.data.mustChangePassword, true);
    assert.strictEqual(r.data.user.mustChangePassword, true);
    const tC = r.data.accessToken;
    const refreshC = r.data.refreshToken;
    r = await call('GET', '/api/auth/me', { token: tC });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.mustChangePassword, true);
    r = await call('GET', '/api/chat/upload-config', { token: tC });
    assert.strictEqual(r.status, 403); assert.strictEqual(r.code, 'PASSWORD_CHANGE_REQUIRED');
    r = await call('GET', '/api/chat/conversation', { token: tC });
    assert.strictEqual(r.code, 'PASSWORD_CHANGE_REQUIRED');
    // Same password → refused, flag kept.
    r = await call('POST', '/api/auth/change-password', { token: tC, body: { currentPassword: 'Start123', newPassword: 'Start123' } });
    assert.strictEqual(r.code, 'WEAK_PASSWORD'); // 'Start123' fails the policy (no symbol) before the same-check
    r = await call('POST', '/api/auth/change-password', { token: tC, body: { currentPassword: 'Wrong!123a', newPassword: 'Mine!2026x' } });
    assert.strictEqual(r.code, 'INVALID_CURRENT_PASSWORD');
    assert.strictEqual((await User.findById(clientA._id).lean()).mustChangePassword, true);
    r = await call('POST', '/api/auth/change-password', { token: tC, body: { currentPassword: 'Start123', newPassword: 'Mine!2026x', keepRefreshToken: refreshC } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual((await User.findById(clientA._id).lean()).mustChangePassword, false, 'cleared');
    r = await call('GET', '/api/chat/upload-config', { token: tC });
    assert.strictEqual(r.status, 200, 'the same session now works');
    r = await call('POST', '/api/auth/change-password', { token: tC, body: { currentPassword: 'Mine!2026x', newPassword: 'Mine!2026x' } });
    assert.strictEqual(r.code, 'SAME_PASSWORD', 'new must differ from the old');
    step('mustChangePassword: set on create, carried by login + /me, gate until changed, cleared');

    // A desk reset flags again; logout stays allowed while flagged.
    await provision.resetClientPassword({ actor: mgrA.toObject(), userId: clientA._id, password: 'Again123' });
    assert.strictEqual((await User.findById(clientA._id).lean()).mustChangePassword, true, 'reset re-flags');
    r = await call('POST', '/api/auth/login', { body: { email: credsA.loginId, password: 'Again123' } });
    const tC2 = r.data.accessToken;
    assert.strictEqual((await call('GET', '/api/hierarchy/users', { token: tC2 })).code, 'PASSWORD_CHANGE_REQUIRED');
    assert.strictEqual((await call('POST', '/api/auth/logout', { token: tC2, body: { refreshToken: r.data.refreshToken } })).status, 200);
    // The allow-list is exact.
    const fake = (method, originalUrl) => ({ method, originalUrl });
    assert.ok(passwordChangeAllowed(fake('GET', '/api/auth/me?x=1')));
    assert.ok(passwordChangeAllowed(fake('POST', '/api/auth/change-password')));
    assert.ok(!passwordChangeAllowed(fake('GET', '/api/auth/devices')));
    assert.ok(!passwordChangeAllowed(fake('POST', '/api/auth/me')));
    // Staff without the flag are untouched by the gate (mgrA now has DEPOSITS only).
    r = await call('GET', '/api/hierarchy/users', { token: tA });
    assert.strictEqual(r.code, 'PERMISSION_DENIED', 'the permission check, not the password gate');
    assert.strictEqual((await call('GET', '/api/auth/me', { token: tA })).data.mustChangePassword, false);
    step('desk reset re-flags; logout allowed while flagged; allow-list exact');

    console.log(`\n${passed}/${TOTAL} passed`);
  } catch (e) {
    console.error('✗', e.stack || e.message);
    process.exitCode = 1;
  } finally {
    server.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    // Some required modules keep timers alive (feeds, schedulers).
    setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
    setTimeout(() => process.exit(process.exitCode || 0), 1500);
  }
})();

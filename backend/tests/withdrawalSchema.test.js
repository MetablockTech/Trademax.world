/**
 * Withdrawal rails: the admin console and the server apply ONE schema.
 *
 * Run:  node tests/withdrawalSchema.test.js   (part 2 needs a local MongoDB;
 *                                              it uses a scratch DB)
 *
 * Part 1 imports both copies of the rules — backend/src/utils/
 * paymentMethods.js and admin/src/utils/withdrawalRails.js — and runs them on
 * the same admin configs and the same user input. Any drift between them fails
 * here: the admin would describe one set of fields, or see one set offered,
 * while the server demanded another.
 *
 * Part 2 drives the shipped handlers: adding a destination is validated
 * against the admin's live config (required enforced, closed rails refused,
 * the built-in form refused once the admin has described the rail), sensitive
 * values are masked in every list and whole only in the payout snapshot, and
 * a save from either Payments tab keeps what the other owns.
 */
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');

const results = [];
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

const server = require('../src/utils/paymentMethods');
const ROOT = path.join(__dirname, '..', '..');
const esm = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

// Admin configs, as the server stores them (fields through its sanitiser, the
// way updateDepositDetails writes them).
const fields = (list) => server.sanitizeWithdrawalFields(list);
const CONFIGS = {
  'nothing configured (a fresh broker)': {},
  'a pre-existing document: UPI hidden for deposits, no withdrawal switch': {
    UPI: { enabled: false, upiId: 'pay@bank' },
  },
  'UPI described by the admin; BANK untouched; CRYPTO closed for payouts': {
    UPI: { withdrawalFields: fields([
      { label: 'UPI ID', required: true, sensitive: true },
      { label: 'Account holder name', required: true },
      { label: 'Remark', required: false },
    ]) },
    BANK: { enabled: true },
    CRYPTO: { enabled: true, withdrawalEnabled: false },
  },
  'Skrill shown with no fields; Neteller shown with fields': {
    SKRILL: { enabled: true, withdrawalEnabled: true },
    NETELLER: { enabled: true, withdrawalEnabled: true, withdrawalFields: fields([{ label: 'Neteller email', sensitive: true }]) },
  },
  'Razorpay: untouched, then opened with a field': {
    RAZORPAY: { withdrawalFields: fields([{ label: 'Account id' }]) },
  },
  'Razorpay opened for payouts': {
    RAZORPAY: { withdrawalEnabled: true, withdrawalFields: fields([{ label: 'Account id' }]) },
  },
  'custom rails: described, hidden, undescribed, unnamed': {
    custom: [
      { id: 'cpay1', label: 'PayPal', emoji: '🅿', enabled: true, withdrawalEnabled: true,
        withdrawalFields: fields([{ label: 'PayPal email', sensitive: true }, { label: 'Full name' }]) },
      { id: 'cwise', label: 'Wise', enabled: true, withdrawalEnabled: false,
        withdrawalFields: fields([{ label: 'IBAN', sensitive: true }]) },
      { id: 'cnone', label: 'Payoneer', enabled: true },
      { id: 'cblank', label: '   ', withdrawalFields: fields([{ label: 'x' }]) },
    ],
  },
  'labels that collide or slug to nothing': {
    SKRILL: { withdrawalEnabled: true, withdrawalFields: fields([
      { label: 'E-mail' }, { label: 'e mail' }, { label: '@@@' }, { label: '' }, { label: 'Wallet  ID ' },
      { label: 'Beneficiary bank account number for payouts' },
    ]) },
  },
};

const INPUTS = [
  {},
  { upi_id: 'ravi@okhdfc', account_holder_name: 'Ravi K' },
  { upi_id: 'ravi@okhdfc' },
  { upi_id: '   ', account_holder_name: 'Ravi K' },
  { paypal_email: ' me@paypal.com ', full_name: 'Me', invented: 'dropped' },
  { neteller_email: 'n@t.com' },
  { e_mail: 'a@b.c', e_mail_2: 'c@d.e', wallet_id: 'W-1' },
  { e_mail: 'a@b.c', e_mail_2: 'c@d.e', wallet_id: 'W-1', beneficiary_bank_account_number_for_payo: 'GB00' },
  { account_id: 'acc_9', remark: 'x'.repeat(500) },
];

(async () => {
  const admin = await esm('admin/src/utils/withdrawalRails.js');

  // ── Part 1: one schema, two copies ──────────────────────────────────
  await test('the same rails, schemas and offered flags on server and admin — for every config', async () => {
    for (const [name, cfg] of Object.entries(CONFIGS)) {
      const s = server.listWithdrawalRails(cfg);
      assert.deepStrictEqual(admin.listWithdrawalRails(cfg), s, `admin differs: ${name}`);
    }
  });

  await test('the same verdict on the same user input — required, dropped keys, trimming, caps', async () => {
    for (const cfg of Object.values(CONFIGS)) {
      for (const rail of server.listWithdrawalRails(cfg)) {
        if (!rail.schema) continue;
        for (const input of INPUTS) {
          const s = server.validateWithdrawalDetails(rail.schema, input);
          assert.deepStrictEqual(admin.validateWithdrawalDetails(rail.schema, input), s, `admin: ${rail.id} ${JSON.stringify(input)}`);
        }
      }
    }
  });

  await test('the same switch and key rules', async () => {
    const cfgs = [undefined, {}, { enabled: false }, { enabled: false, withdrawalEnabled: true },
      { enabled: true, withdrawalEnabled: false }, { withdrawalEnabled: null }];
    for (const id of [...server.FIXED_METHOD_IDS, 'cpay1']) {
      for (const c of cfgs) {
        for (const kind of ['deposit', 'withdrawal']) {
          const s = server.railEnabled(c, kind, id);
          assert.strictEqual(admin.railEnabled(c, kind, id), s, `admin ${id} ${kind} ${JSON.stringify(c)}`);
        }
      }
    }
    for (const label of ['UPI ID', '  Wallet  address ', 'IBAN/BIC', 'Ünïcödé', '@@', '',
      'Beneficiary international bank account number (IBAN)']) {
      assert.strictEqual(admin.withdrawalFieldKey({ label }), server.withdrawalFieldKey({ label }), `admin key for "${label}"`);
    }
    for (const m of [{ type: 'UPI' }, { type: 'CUSTOM', methodKey: 'cpay1' }, { type: 'CUSTOM', methodKey: 'UPI' }]) {
      assert.strictEqual(admin.railOfMethod(m), server.railOfMethod(m), `admin rail of ${JSON.stringify(m)}`);
    }
  });

  await test('an UNTOUCHED built-in rail keeps its own form; a DESCRIBED one asks exactly the admin\'s fields', async () => {
    const cfg = CONFIGS['UPI described by the admin; BANK untouched; CRYPTO closed for payouts'];
    const byId = Object.fromEntries(server.listWithdrawalRails(cfg).map((r) => [r.id, r]));
    assert.strictEqual(byId.BANK.schema, null, 'untouched BANK → built-in form');
    assert.strictEqual(byId.BANK.offered, true);
    assert.deepStrictEqual(byId.UPI.schema.map((f) => f.key), ['upi_id', 'account_holder_name', 'remark']);
    assert.strictEqual(byId.CRYPTO.offered, false, 'closed for payouts');
  });

  await test('which rails are offered: every one switched on for payouts — an undescribed one with the generic field', async () => {
    const offered = (cfg) => server.listWithdrawalRails(cfg).filter((r) => r.offered).map((r) => r.id);
    // Skrill and Neteller have no withdrawal switch in a fresh record, so the
    // deposit one (on) decides — they are offered, asking "Account / address".
    assert.deepStrictEqual(offered({}), ['UPI', 'BANK', 'CRYPTO', 'SKRILL', 'NETELLER']);
    assert.deepStrictEqual(offered(CONFIGS['a pre-existing document: UPI hidden for deposits, no withdrawal switch']), ['BANK', 'CRYPTO', 'SKRILL', 'NETELLER'],
      'no withdrawal switch → the old shared switch decides');
    assert.deepStrictEqual(offered(CONFIGS['Skrill shown with no fields; Neteller shown with fields']), ['UPI', 'BANK', 'CRYPTO', 'SKRILL', 'NETELLER']);
    assert.ok(!offered(CONFIGS['Razorpay: untouched, then opened with a field']).includes('RAZORPAY'), 'Razorpay stays closed until opened');
    assert.ok(offered(CONFIGS['Razorpay opened for payouts']).includes('RAZORPAY'));
    // cwise is switched off for payouts; cblank has no name.
    assert.deepStrictEqual(offered(CONFIGS['custom rails: described, hidden, undescribed, unnamed']), ['UPI', 'BANK', 'CRYPTO', 'SKRILL', 'NETELLER', 'cpay1', 'cnone']);
  });

  await test('the four cases, identical on server and admin: untouched UPI, UPI with fields, untouched Skrill, custom with fields', async () => {
    const upiFields = fields([{ label: 'UPI ID', sensitive: true }, { label: 'Account holder name' }]);
    const payFields = fields([{ label: 'PayPal email', sensitive: true }, { label: 'Full name', required: false }]);
    const GENERIC = [{ key: 'account_address', label: 'Account / address', required: true, sensitive: true }];
    const cases = [
      ['untouched UPI → its built-in form', 'UPI', undefined, null],
      ['untouched UPI (record present) → its built-in form', 'UPI', { enabled: true, upiId: 'pay@bank' }, null],
      ['UPI with admin fields → exactly those', 'UPI', { withdrawalFields: upiFields }, upiFields],
      ['untouched Skrill → the generic field', 'SKRILL', undefined, GENERIC],
      ['untouched Skrill (record present) → the generic field', 'SKRILL', { enabled: true, email: 'desk@pay.example' }, GENERIC],
      ['custom method with fields → its fields', 'cpay1', { id: 'cpay1', label: 'PayPal', withdrawalFields: payFields }, payFields],
      ['custom method without fields → the generic field', 'cnone', { id: 'cnone', label: 'Payoneer' }, GENERIC],
    ];
    for (const [name, id, cfg, want] of cases) {
      assert.deepStrictEqual(server.withdrawalSchema(id, cfg), want, `server: ${name}`);
      assert.deepStrictEqual(admin.withdrawalSchema(id, cfg), want, `admin: ${name}`);
    }
    // The generic field is required and sensitive — checked the same way on both.
    for (const input of [{}, { account_address: '   ' }, { account_address: 'skrill@me.example' }]) {
      const s = server.validateWithdrawalDetails(GENERIC, input);
      assert.deepStrictEqual(admin.validateWithdrawalDetails(GENERIC, input), s);
    }
    assert.strictEqual(server.validateWithdrawalDetails(GENERIC, {}).error, 'Account / address is required');
    assert.deepStrictEqual(server.validateWithdrawalDetails(GENERIC, { account_address: 'skrill@me.example' }).sensitiveKeys, ['account_address']);
    // The schema handed out is a copy: a caller editing it cannot change the default.
    server.withdrawalSchema('SKRILL', undefined)[0].label = 'mutated';
    assert.strictEqual(server.withdrawalSchema('SKRILL', undefined)[0].label, 'Account / address');
  });

  await test('colliding labels get distinct keys; blank and unsluggable ones are dropped', async () => {
    const f = CONFIGS['labels that collide or slug to nothing'].SKRILL.withdrawalFields;
    assert.deepStrictEqual(f.map((x) => x.key), ['e_mail', 'e_mail_2', 'wallet_id', 'beneficiary_bank_account_number_for_payo']);
    // A field keeps its key when its label is reworded — values saved under it stay readable.
    assert.strictEqual(server.sanitizeWithdrawalFields([{ key: 'e_mail', label: 'Email address' }])[0].key, 'e_mail');
  });

  // ── Part 2: the shipped handlers, on a scratch DB ────────────────────
  const mongoose = require('mongoose');
  const SCRATCH = 'mongodb://127.0.0.1:27017/withdrawal_schema_scratch';
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log(results.join('\n'));
    console.log(`\n  part 2 SKIPPED — no local MongoDB (${e.message.slice(0, 60)})`);
    console.log(`\n  ${passed} passed, ${failed} failed\n`);
    process.exit(failed ? 1 : 0);
  }
  assert.strictEqual(mongoose.connection.db.databaseName, 'withdrawal_schema_scratch');
  await mongoose.connection.db.dropDatabase();
  require('../src/models');
  const systemSettings = require('../src/services/systemSettings.service');
  const tenantService = require('../src/services/tenantService');
  const Tenant = require('../src/models/Tenant');
  const WithdrawalMethod = require('../src/models/WithdrawalMethod');
  const wm = require('../src/controllers/withdrawalMethodController');
  const adminC = require('../src/controllers/adminController');
  const { runWithTenant } = require('../src/context/tenantContext');
  tenantService.invalidate();
  await tenantService.ensureDefaultTenant();

  const call = async (handler, body, extra = {}) => {
    let sent = null;
    let status = 200;
    let error = null;
    const req = { body, params: {}, query: {}, userId: extra.userId || new mongoose.Types.ObjectId(), user: { role: extra.role || 'USER' }, ip: '127.0.0.1', headers: {}, ...extra.req };
    const res = { status(c) { status = c; return this; }, json(p) { sent = p; return this; }, set() { return this; } };
    await handler(req, res, (e) => { error = e; });
    return { sent, status, error, data: sent && sent.data };
  };
  const setRails = (v) => systemSettings.setSetting('deposit.paymentDetails', v);
  const userId = new mongoose.Types.ObjectId();

  await test('untouched UPI: the built-in form, with its own format check, exactly as today', async () => {
    await setRails({});
    const bad = await call(wm.create, { type: 'UPI', upiId: 'not-an-upi' }, { userId });
    assert.strictEqual(bad.error && bad.error.code, 'INVALID_METHOD');
    const ok = await call(wm.create, { type: 'UPI', upiId: 'ravi@okhdfc' }, { userId });
    assert.strictEqual(ok.error, null, ok.error && ok.error.message);
    assert.strictEqual(ok.data.type, 'UPI');
    assert.strictEqual(ok.data.rail, 'UPI');
  });

  await test('described UPI: the built-in form is refused; the admin\'s fields are required and sensitive ones masked', async () => {
    await setRails(CONFIGS['UPI described by the admin; BANK untouched; CRYPTO closed for payouts']);
    const native = await call(wm.create, { type: 'UPI', upiId: 'ravi@okicici' }, { userId });
    assert.strictEqual(native.error && native.error.code, 'USE_CONFIGURED_FORM', 'the API cannot skip the admin\'s required fields');

    const missing = await call(wm.create, { type: 'CUSTOM', methodKey: 'UPI', details: { upi_id: 'ravi@okaxis' } }, { userId });
    assert.strictEqual(missing.error && missing.error.code, 'FIELD_REQUIRED');
    assert.match(missing.error.message, /Account holder name is required/);

    const ok = await call(wm.create, {
      type: 'CUSTOM', methodKey: 'UPI', label: 'Main UPI',
      details: { upi_id: 'ravi@okaxis', account_holder_name: 'Ravi K', invented: 'x' },
    }, { userId });
    assert.strictEqual(ok.error, null, ok.error && ok.error.message);
    assert.strictEqual(ok.data.rail, 'UPI', 'still a UPI payout');
    assert.strictEqual(ok.data.methodLabel, 'UPI');
    assert.ok(!('invented' in ok.data.details), 'a key the admin did not ask for is dropped');
    assert.notStrictEqual(ok.data.details.upi_id, 'ravi@okaxis', 'sensitive value masked in the user\'s list');
    assert.ok(ok.data.details.upi_id.endsWith('axis'));
    assert.strictEqual(ok.data.details.account_holder_name, 'Ravi K', 'non-sensitive shown');
    assert.ok(!ok.data.masked.includes('ravi@'), `one-line view masked: ${ok.data.masked}`);

    // Admin's list: masked too.
    const adm = await call(wm.adminList, undefined, { role: 'SUPER_ADMIN', req: { query: { userId: String(userId) } } });
    const row = adm.data.find((r) => r.id === ok.data.id);
    assert.ok(row && !JSON.stringify(row).includes('ravi@okaxis'), 'the admin list never carries the full value');

    // Only the payout snapshot holds it whole.
    const doc = await WithdrawalMethod.findById(ok.data.id);
    const snap = doc.destinationSnapshot();
    assert.strictEqual(snap.details.upi_id, 'ravi@okaxis');
    assert.strictEqual(snap.detailLabels.upi_id, 'UPI ID');
    assert.deepStrictEqual(snap.sensitiveKeys, ['upi_id']);
  });

  await test('the payout books on the rail: a verified CUSTOM destination resolves to method UPI', async () => {
    const doc = await WithdrawalMethod.findOne({ userId, type: 'CUSTOM' });
    doc.status = 'VERIFIED';
    await doc.save();
    const { resolveDestination } = require('../src/utils/verifiedDestination');
    const r = await resolveDestination({ userId, withdrawalMethodId: doc._id });
    assert.strictEqual(r.method, 'UPI');
    assert.strictEqual(r.dest.type, 'CUSTOM');
  });

  await test('closed rails take no new destinations; an undescribed one asks for the generic field, masked', async () => {
    await setRails({
      ...CONFIGS['UPI described by the admin; BANK untouched; CRYPTO closed for payouts'],
      BANK: { enabled: true, withdrawalEnabled: false },
      ...CONFIGS['Skrill shown with no fields; Neteller shown with fields'],
      ...CONFIGS['custom rails: described, hidden, undescribed, unnamed'],
    });
    const bank = await call(wm.create, { type: 'BANK', accountHolderName: 'A B', accountNumber: '12345678', ifsc: 'HDFC0001234' }, { userId });
    assert.strictEqual(bank.error && bank.error.code, 'METHOD_DISABLED');
    for (const key of ['cwise', 'RAZORPAY', 'nope']) {
      const r = await call(wm.create, { type: 'CUSTOM', methodKey: key, details: { x: 'y' } }, { userId });
      assert.ok(r.error && ['METHOD_DISABLED', 'METHOD_NOT_FOUND'].includes(r.error.code), `${key}: ${r.error && r.error.code}`);
    }
    // Skrill (no fields) and Payoneer (a custom rail with none): the generic
    // field is required by the server, and masked in every list.
    for (const key of ['SKRILL', 'cnone']) {
      const missing = await call(wm.create, { type: 'CUSTOM', methodKey: key, details: { x: 'y' } }, { userId });
      assert.strictEqual(missing.error && missing.error.code, 'FIELD_REQUIRED', `${key}: ${missing.error && missing.error.code}`);
      assert.match(missing.error.message, /Account \/ address is required/);
      const made = await call(wm.create, { type: 'CUSTOM', methodKey: key, details: { account_address: `acct-${key}-123456` } }, { userId });
      assert.strictEqual(made.error, null, made.error && made.error.message);
      assert.ok(!JSON.stringify(made.data).includes(`acct-${key}-123456`), `${key}: the full value reached the user's list`);
      assert.ok(made.data.details.account_address.endsWith('3456'));
      const snap = (await WithdrawalMethod.findById(made.data.id)).destinationSnapshot();
      assert.strictEqual(snap.details.account_address, `acct-${key}-123456`, 'the payout snapshot holds it whole');
      assert.strictEqual(snap.detailLabels.account_address, 'Account / address');
    }
    const pay = await call(wm.create, { type: 'CUSTOM', methodKey: 'cpay1', details: { paypal_email: 'me@pp.com' } }, { userId });
    assert.strictEqual(pay.error && pay.error.code, 'FIELD_REQUIRED', 'Full name is required');
    const ok = await call(wm.create, { type: 'CUSTOM', methodKey: 'cpay1', details: { paypal_email: 'me@pp.com', full_name: 'Me' } }, { userId });
    assert.strictEqual(ok.error, null, ok.error && ok.error.message);
    assert.strictEqual(ok.data.methodLabel, 'PayPal');
    const again = await call(wm.create, { type: 'CUSTOM', methodKey: 'cpay1', details: { full_name: 'Me', paypal_email: 'me@pp.com' } }, { userId });
    assert.strictEqual(again.error && again.error.code, 'DUPLICATE_METHOD', 'same values in another order are the same destination');
  });

  await test('a sensitive flag is snapshotted: un-ticking it later does not unmask a saved value', async () => {
    const cfg = await systemSettings.getSetting('deposit.paymentDetails');
    const custom = cfg.custom.map((c) => (c.id === 'cpay1'
      ? { ...c, withdrawalFields: c.withdrawalFields.map((f) => ({ ...f, sensitive: false })) } : c));
    await setRails({ ...cfg, custom });
    const doc = await WithdrawalMethod.findOne({ userId, methodKey: 'cpay1' });
    assert.ok(!JSON.stringify(doc.toSafeJSON()).includes('me@pp.com'));
  });

  await test('Payments tabs: a save from either keeps what the other owns; Razorpay is seeded closed', async () => {
    await setRails({
      UPI: { upiId: 'pay@bank', payeeName: 'Desk', enabled: true, withdrawalFields: fields([{ label: 'UPI ID', sensitive: true }]) },
      custom: [{ id: 'cpay1', label: 'PayPal', enabled: true, fields: [{ label: 'Email', value: 'desk@pp.com', copy: true }],
        withdrawalFields: fields([{ label: 'PayPal email' }]) }],
    });
    // An older admin page (no withdrawalFields in its body) saves deposit edits.
    await call(adminC.updateDepositDetails, {
      UPI: { upiId: 'new@bank', enabled: true },
      custom: [{ id: 'cpay1', label: 'PayPal', enabled: true, fields: [{ label: 'Email', value: 'desk2@pp.com' }] }],
    }, { role: 'SUPER_ADMIN' });
    let saved = await systemSettings.getSetting('deposit.paymentDetails');
    assert.strictEqual(saved.UPI.upiId, 'new@bank');
    assert.deepStrictEqual(saved.UPI.withdrawalFields.map((f) => f.key), ['upi_id'], 'UPI fields survived a deposit-only body');
    assert.deepStrictEqual(saved.custom[0].withdrawalFields.map((f) => f.key), ['paypal_email'], 'custom fields survived too');

    // The withdrawal tab saves the whole record with its own edit.
    const whole = JSON.parse(JSON.stringify(saved));
    whole.UPI.withdrawalFields = [{ key: 'upi_id', label: 'UPI handle', sensitive: true }, { label: '' }];
    whole.UPI.withdrawalEnabled = false;
    whole.RAZORPAY = { withdrawalFields: [{ label: 'Account id' }] };
    await call(adminC.updateDepositDetails, whole, { role: 'SUPER_ADMIN' });
    saved = await systemSettings.getSetting('deposit.paymentDetails');
    assert.strictEqual(saved.UPI.upiId, 'new@bank', 'deposit details kept');
    assert.strictEqual(saved.UPI.enabled, true, 'deposit switch untouched by the withdrawal one');
    assert.strictEqual(saved.UPI.withdrawalEnabled, false);
    assert.deepStrictEqual(saved.UPI.withdrawalFields, [{ key: 'upi_id', label: 'UPI handle', required: true, sensitive: true }],
      'renamed label keeps its key; the blank row is dropped');
    assert.strictEqual(saved.custom[0].fields[0].value, 'desk2@pp.com', 'custom deposit fields kept');
    assert.strictEqual(saved.RAZORPAY.withdrawalEnabled, false, 'Razorpay seeded closed, not from a deposit switch it lacks');
  });

  await test('each broker its own rails: broker B does not see broker A\'s custom rail', async () => {
    const A = await Tenant.create({ code: 'ALPHA', name: 'Alpha' });
    const B = await Tenant.create({ code: 'BETA', name: 'Beta' });
    tenantService.invalidate();
    const inA = { id: String(A._id), code: 'ALPHA', isDefault: false };
    const inB = { id: String(B._id), code: 'BETA', isDefault: false };
    await runWithTenant(inA, () => setRails(CONFIGS['custom rails: described, hidden, undescribed, unnamed']));
    const a = await runWithTenant(inA, () => server.findRail('cpay1'));
    const b = await runWithTenant(inB, () => server.findRail('cpay1'));
    assert.ok(a && a.label === 'PayPal');
    assert.strictEqual(b, null);
  });

  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
  console.log(results.join('\n'));
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.error(e);
  try { await require('mongoose').disconnect(); } catch (_) { /* */ }
  process.exit(1);
});

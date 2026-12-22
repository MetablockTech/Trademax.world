/**
 * C6 — a manual wallet credit must not 500 because the admin pasted an email.
 *
 * Run:  node tests/resolveUserRef.test.js
 *
 * Uses a LOCAL SCRATCH database (mt_userref_scratch on 127.0.0.1), created
 * and dropped by this file. It never reads the app's configured MONGODB_URI.
 * Skips cleanly when no local mongod is listening.
 *
 * `adminCredit` handed `req.body.userId` straight to mongoose. Anything that
 * was not a full 24-hex ObjectId — an email, the USR id the admin panel
 * actually displays, a half-copied id — raised a CastError, and nothing maps
 * a CastError to a status, so the response was a 500.
 *
 * A 500 is the worst available answer here. It says "the server broke", not
 * "I could not find that user", so the natural next move is to try again —
 * and an admin retrying a credit is how somebody gets paid twice.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const mongoose = require('mongoose');

const URI = 'mongodb://127.0.0.1:27017/mt_userref_scratch';

const portOpen = (port) => new Promise((res) => {
  const s = net.createConnection({ host: '127.0.0.1', port });
  const t = setTimeout(() => { s.destroy(); res(false); }, 700);
  s.on('connect', () => { clearTimeout(t); s.destroy(); res(true); });
  s.on('error', () => { clearTimeout(t); res(false); });
});

/* ── Harness ─────────────────────────────────────────────────────────── */

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

(async () => {
  if (!(await portOpen(27017))) {
    console.log('  – skipped: no mongod on 127.0.0.1:27017\n');
    process.exit(0);
  }

  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();

  // A loose stand-in for User, on the collection the real model uses, so the
  // resolver's queries run against real documents.
  const userSchema = new mongoose.Schema(
    { email: String, userUid: String, firstName: String, lastName: String },
    { strict: false, collection: 'users' },
  );
  const User = mongoose.models.User || mongoose.model('User', userSchema);

  // The resolver requires '../models/User' lazily — seed the cache so it gets
  // this one rather than the real schema (which would need every field).
  const modelPath = require.resolve(path.join(__dirname, '../src/models/User.js'));
  require.cache[modelPath] = {
    id: modelPath, filename: modelPath, loaded: true, paths: [], exports: User,
  };

  const { resolveUserRef } = require('../src/utils/resolveUserRef');

  const alice = await User.create({ email: 'Alice@Example.com', userUid: 'USR100245', firstName: 'Alice' });
  const bob = await User.create({ email: 'bob@example.com', userUid: 'USR100246', firstName: 'Bob' });
  await User.create({ email: 'bobby@example.com', userUid: 'USR100247', firstName: 'Bobby' });

  /** The thrown code, or null when it resolved. */
  const codeOf = async (ref) => {
    try { await resolveUserRef(ref); return null; }
    catch (e) { return e.code || e.errorCode || e.message; }
  };
  /** The thrown HTTP status, or null. */
  const statusOf = async (ref) => {
    try { await resolveUserRef(ref); return null; }
    catch (e) { return e.statusCode || e.status || null; }
  };

  /* ══ Everything an admin might paste ═════════════════════════════════ */

  await test('a full ObjectId resolves', async () => {
    const u = await resolveUserRef(String(alice._id));
    assert.strictEqual(String(u._id), String(alice._id));
  });

  await test('an email resolves — the case that used to 500', async () => {
    const u = await resolveUserRef('alice@example.com');
    assert.strictEqual(String(u._id), String(alice._id));
  });

  await test('an email resolves whatever the casing', async () => {
    // An admin copying from a mail client gets the sender's casing.
    for (const ref of ['ALICE@EXAMPLE.COM', 'Alice@Example.com', 'alice@EXAMPLE.com']) {
      const u = await resolveUserRef(ref);
      assert.strictEqual(String(u._id), String(alice._id), `failed on ${ref}`);
    }
  });

  await test('the USR id the admin panel shows resolves', async () => {
    const u = await resolveUserRef('USR100245');
    assert.strictEqual(String(u._id), String(alice._id));
    const lower = await resolveUserRef('usr100245');
    assert.strictEqual(String(lower._id), String(alice._id));
  });

  await test('an unambiguous fragment resolves', async () => {
    const u = await resolveUserRef('alice@');
    assert.strictEqual(String(u._id), String(alice._id));
  });

  await test('surrounding whitespace is trimmed', async () => {
    const u = await resolveUserRef('  alice@example.com \n');
    assert.strictEqual(String(u._id), String(alice._id));
  });

  /* ══ What it refuses, and how ════════════════════════════════════════ */

  await test('an AMBIGUOUS fragment is refused, not resolved to the first hit', async () => {
    // A pasted domain matches every user on it. Picking one of them to credit
    // is not a guess anybody should make on the admin's behalf.
    assert.strictEqual(await codeOf('example.com'), 'USER_REF_AMBIGUOUS');
    assert.strictEqual(await statusOf('example.com'), 409);

    // And a fragment that really does pick one out still resolves — 'bob@' is
    // NOT a substring of bobby@example.com.
    const one = await resolveUserRef('bob@');
    assert.strictEqual(one.email, 'bob@example.com');
  });

  await test('the ambiguity error names the candidates', async () => {
    try {
      await resolveUserRef('example.com');
      assert.fail('expected a throw');
    } catch (e) {
      assert.ok(/@example\.com/.test(e.message), 'no candidates listed');
      assert.ok(Array.isArray(e.details?.matches), 'no machine-readable candidates');
      assert.ok(e.details.matches.length >= 2);
    }
  });

  await test('a fragment too short to mean anything is refused', async () => {
    // Two characters would match half the table and "ambiguous" would be
    // useless advice.
    assert.strictEqual(await codeOf('bo'), 'USER_REF_TOO_SHORT');
    assert.strictEqual(await statusOf('bo'), 400);
  });

  await test('a reference matching nobody is a 404', async () => {
    assert.strictEqual(await codeOf('nobody@example.com'), 'USER_NOT_FOUND');
    assert.strictEqual(await statusOf('nobody@example.com'), 404);
  });

  await test('a well-formed id matching nobody is a 404, not a fragment search', async () => {
    const orphan = new mongoose.Types.ObjectId();
    assert.strictEqual(await codeOf(String(orphan)), 'USER_NOT_FOUND');
    assert.strictEqual(await statusOf(String(orphan)), 404);
  });

  await test('an empty reference is a 400', async () => {
    for (const empty of ['', '   ', null, undefined]) {
      assert.strictEqual(await codeOf(empty), 'USER_REF_REQUIRED', `on ${JSON.stringify(empty)}`);
    }
  });

  await test('NOTHING it refuses is a 500', async () => {
    // The whole point. Every refusal must carry a status the admin panel can
    // render as a message.
    for (const ref of ['nobody@example.com', 'example.com', 'bo', '', 'not-an-id-at-all']) {
      const st = await statusOf(ref);
      assert.ok(st && st >= 400 && st < 500, `"${ref}" produced ${st}`);
    }
  });

  /* ══ Injection ═══════════════════════════════════════════════════════ */

  await test('a regex-special reference cannot match everything', async () => {
    // '.*' unescaped would match every user and come back "ambiguous" at best.
    assert.strictEqual(await codeOf('.*'), 'USER_REF_TOO_SHORT');
    assert.strictEqual(await codeOf('.*@.*'), 'USER_NOT_FOUND');
  });

  await test('a reference with regex metacharacters is matched literally', async () => {
    await User.create({ email: 'weird+user@example.com', userUid: 'USR100248' });
    const u = await resolveUserRef('weird+user@example.com');
    assert.strictEqual(u.email, 'weird+user@example.com');
  });

  /* ══ The endpoints use it ════════════════════════════════════════════ */

  await test('both wallets resolve before they move money', () => {
    const root = path.join(__dirname, '..');
    for (const f of [
      'src/controllers/subscriptionWalletController.js',
      'src/controllers/bonusWalletController.js',
    ]) {
      const src = fs.readFileSync(path.join(root, f), 'utf8');
      const credits = src.split('const adminCredit')[1] || '';
      const debits = src.split('const adminDebit')[1] || '';
      assert.ok(credits.includes('resolveUserRef('), `${f}: credit does not resolve`);
      assert.ok(debits.includes('resolveUserRef('), `${f}: debit does not resolve`);
      assert.ok(credits.includes('userId: target._id'), `${f}: credit still passes the raw ref`);
    }
  });

  await test('the audit trail records the RESOLVED id, not the typed string', () => {
    // An audit row saying "credited admin@x.com" cannot be joined to a user.
    const src = fs.readFileSync(
      path.join(__dirname, '../src/controllers/bonusWalletController.js'), 'utf8',
    );
    assert.ok(src.includes('userId: String(target._id), typed: String(userId)'));
  });

  /* ══ Teeth ═══════════════════════════════════════════════════════════ */

  await test('FAILS against the old raw pass-through — proving teeth', async () => {
    // What the endpoint did: hand the string to mongoose.
    const Wallet = mongoose.models.W || mongoose.model(
      'W',
      new mongoose.Schema({ userId: mongoose.Schema.Types.ObjectId }, { collection: 'ws' }),
    );
    let name = null;
    try { await Wallet.findOne({ userId: 'alice@example.com' }); }
    catch (e) { name = e.name; }
    assert.strictEqual(name, 'CastError', 'the old path did not actually throw');

    // And the resolver handles the same input.
    const u = await resolveUserRef('alice@example.com');
    assert.strictEqual(String(u._id), String(alice._id));
  });

  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.error(e);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});

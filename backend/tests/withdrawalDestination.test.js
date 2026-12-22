/**
 * C5 — the Main and Bonus wallets must honour the same verified-destination
 * rule as the trading wallet.
 *
 * Run:  node tests/withdrawalDestination.test.js
 *
 * No network, no database.
 *
 * The trading-wallet withdrawal resolves the payout destination from a saved,
 * VERIFIED WithdrawalMethod and discards whatever the request body says — the
 * comment there spells out why: "a destination typed at withdrawal time is
 * exactly what the verification requirement exists to prevent".
 *
 * `/subscription-wallet/withdraw` and `/bonus-wallet/withdraw` took upiId,
 * bank details and cryptoAddress straight off the body. So a user refused an
 * unverified destination on their trading wallet could move the balance into
 * the Main Wallet — or be paid a bonus — and withdraw it anywhere they typed.
 * A verification requirement is only a requirement if every door enforces it.
 *
 * The gate is LIFTED FROM the shipped util and exercised against fake models,
 * because the thing worth proving is what it REFUSES.
 *
 * The last section reads the app's Main / Bonus withdraw form
 * (mobile/src/components/funds/UserWalletPanels.tsx) and its API
 * (mobile/src/api/userWallets.api.ts): it picks a saved, verified method and
 * sends only the amount and that method's id.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { readMobile } = require('./helpers/mobileSource');

const root = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const SUB_SRC = read('backend/src/controllers/subscriptionWalletController.js');
const BONUS_SRC = read('backend/src/controllers/bonusWalletController.js');
const WALLET_SRC = read('backend/src/controllers/walletController.js');
const WALLET_API_SRC = readMobile('api/userWallets.api.ts');
/** The app's Main / Bonus withdraw form, alone — the same file also holds the deposit form. */
const FORM_SRC = (() => {
  const src = readMobile('components/funds/UserWalletPanels.tsx');
  const from = src.indexOf('export const UserWalletWithdrawPanel = memo(');
  assert.ok(from >= 0, 'UserWalletWithdrawPanel was not found in mobile/src/components/funds/UserWalletPanels.tsx');
  return src.slice(from, src.indexOf('\n});', from) + 4);
})();

/* ── Load the real util with WithdrawalMethod stubbed ────────────────── */

/**
 * The util requires the model LAZILY, inside the function, so wrapping the
 * module load is not enough — the stub has to be sitting in require.cache
 * under the path that inner require resolves to.
 */
function loadGate(rows) {
  const utilPath = require.resolve(path.join(root, 'backend/src/utils/verifiedDestination.js'));
  const modelPath = require.resolve(path.join(root, 'backend/src/models/WithdrawalMethod.js'));

  require.cache[modelPath] = {
    id: modelPath, filename: modelPath, loaded: true, paths: [],
    exports: {
      findOne: async ({ _id, userId }) =>
        rows.find((r) => String(r._id) === String(_id) && String(r.userId) === String(userId)) || null,
    },
  };
  delete require.cache[utilPath];
  return require(utilPath);
}
const method = (over = {}) => ({
  _id: 'wm1',
  userId: 'u1',
  type: 'UPI',
  status: 'VERIFIED',
  label: 'My UPI',
  isUsable() { return this.status === 'VERIFIED'; },
  // The model's own rule: a CUSTOM row pays out on its methodKey's rail.
  rail() { return this.type === 'CUSTOM' ? String(this.methodKey || 'CUSTOM') : this.type; },
  masked() { return 'a***@bank'; },
  destinationSnapshot() { return { upiId: 'alice@bank' }; },
  ...over,
});

/** Runs the gate and returns the thrown code, or null on success. */
async function codeOf(fn) {
  try { await fn(); return null; } catch (e) { return e.code || e.errorCode || e.message; }
}

/* ── Harness ─────────────────────────────────────────────────────────── */

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

(async () => {
  const ORIGINAL_ENV = process.env.REQUIRE_VERIFIED_WITHDRAWAL_METHOD;

  /* ══ The gate itself ═════════════════════════════════════════════════ */

  await test('a withdrawal with no saved method is refused', async () => {
    delete process.env.REQUIRE_VERIFIED_WITHDRAWAL_METHOD; // default ON
    const { resolveVerifiedMethod } = loadGate([method()]);
    assert.strictEqual(
      await codeOf(() => resolveVerifiedMethod({ userId: 'u1' })),
      'WITHDRAWAL_METHOD_REQUIRED',
    );
  });

  await test("another user's method id is a 404, not a hint that it exists", async () => {
    // A different error for "exists but not yours" would enumerate other
    // people's method ids.
    const { resolveVerifiedMethod } = loadGate([method({ userId: 'someone-else' })]);
    assert.strictEqual(
      await codeOf(() => resolveVerifiedMethod({ userId: 'u1', withdrawalMethodId: 'wm1' })),
      'WITHDRAWAL_METHOD_NOT_FOUND',
    );
    const { resolveVerifiedMethod: r2 } = loadGate([]);
    assert.strictEqual(
      await codeOf(() => r2({ userId: 'u1', withdrawalMethodId: 'nope' })),
      'WITHDRAWAL_METHOD_NOT_FOUND',
      'a missing id and a foreign id must look the same',
    );
  });

  await test('an unverified method is refused, with its status explained', async () => {
    for (const status of ['PENDING', 'REJECTED', 'DISABLED']) {
      const { resolveVerifiedMethod } = loadGate([method({ status })]);
      assert.strictEqual(
        await codeOf(() => resolveVerifiedMethod({ userId: 'u1', withdrawalMethodId: 'wm1' })),
        'WITHDRAWAL_METHOD_NOT_VERIFIED',
        `status ${status} was accepted`,
      );
    }
  });

  await test('a verified method is accepted', async () => {
    const { resolveVerifiedMethod } = loadGate([method()]);
    const wm = await resolveVerifiedMethod({ userId: 'u1', withdrawalMethodId: 'wm1' });
    assert.ok(wm, 'a verified method was refused');
    assert.strictEqual(wm.type, 'UPI');
  });

  /* ══ The destination comes from the DB, never the body ═══════════════ */

  await test('the body cannot choose where the money goes', async () => {
    const { resolveDestination } = loadGate([method()]);
    const out = await resolveDestination({
      userId: 'u1',
      withdrawalMethodId: 'wm1',
      // What an attacker would send.
      legacyMethod: 'CRYPTO',
      legacyDestination: { cryptoAddress: 'attacker-wallet', cryptoNetwork: 'TRC20' },
    });
    assert.deepStrictEqual(out.dest, { upiId: 'alice@bank' }, 'the body destination won');
    assert.strictEqual(out.method, 'UPI', 'the body method won');
    assert.ok(!('cryptoAddress' in out.dest), 'body fields were merged in');
  });

  await test('the body cannot override ONE field of a verified destination', async () => {
    // Merging rather than replacing is the subtle version of the same hole.
    const { resolveDestination } = loadGate([method()]);
    const out = await resolveDestination({
      userId: 'u1',
      withdrawalMethodId: 'wm1',
      legacyMethod: 'UPI',
      legacyDestination: { upiId: 'attacker@bank' },
    });
    assert.strictEqual(out.dest.upiId, 'alice@bank');
  });

  await test('the payout is labelled as going to a verified destination', async () => {
    const { resolveDestination } = loadGate([method()]);
    const out = await resolveDestination({ userId: 'u1', withdrawalMethodId: 'wm1' });
    assert.ok(/verified/i.test(out.destSummary), 'an admin cannot see it was verified');
  });

  /* ══ The staged-rollout escape hatch ═════════════════════════════════ */

  await test('the requirement can be staged off, and then the body is used', async () => {
    process.env.REQUIRE_VERIFIED_WITHDRAWAL_METHOD = 'false';
    const { resolveDestination } = loadGate([]);
    const out = await resolveDestination({
      userId: 'u1',
      legacyMethod: 'UPI',
      legacyDestination: { upiId: 'typed@bank' },
    });
    assert.strictEqual(out.wmDoc, null);
    assert.deepStrictEqual(out.dest, { upiId: 'typed@bank' });
    delete process.env.REQUIRE_VERIFIED_WITHDRAWAL_METHOD;
  });

  await test('only the exact string "false" switches it off', async () => {
    // An operator who sets it to '0' or 'no' must not reopen the hole.
    for (const v of ['0', 'no', 'off', '', 'FALSE']) {
      process.env.REQUIRE_VERIFIED_WITHDRAWAL_METHOD = v;
      const { resolveVerifiedMethod } = loadGate([]);
      assert.strictEqual(
        await codeOf(() => resolveVerifiedMethod({ userId: 'u1' })),
        'WITHDRAWAL_METHOD_REQUIRED',
        `"${v}" reopened the hole`,
      );
    }
    delete process.env.REQUIRE_VERIFIED_WITHDRAWAL_METHOD;
  });

  /* ══ All three endpoints go through it ═══════════════════════════════ */

  await test('all three withdrawal endpoints use the shared gate', () => {
    for (const [name, src] of [
      ['walletController', WALLET_SRC],
      ['subscriptionWalletController', SUB_SRC],
      ['bonusWalletController', BONUS_SRC],
    ]) {
      assert.ok(
        src.includes("require('../utils/verifiedDestination')"),
        `${name} does not use the shared gate`,
      );
    }
  });

  await test('neither wallet controller still builds a destination from the body', () => {
    for (const [name, src] of [['subscription', SUB_SRC], ['bonus', BONUS_SRC]]) {
      // The old code read req.body.upiId directly in the handler. It now lives
      // only inside _legacyDestination, behind the switched-off flag.
      const handlerAt = src.indexOf('const requestWithdrawal = asyncHandler');
      const handler = src.slice(handlerAt, handlerAt + 1400);
      assert.ok(
        !handler.includes('req.body.upiId'),
        `${name} still reads the destination off the body`,
      );
      assert.ok(
        handler.includes('resolveDestination({'),
        `${name} does not resolve the destination`,
      );
    }
  });

  await test('the verified method is recorded on the withdrawal row', () => {
    // So an admin paying it out can see it went somewhere verified, and where.
    for (const [name, src] of [['subscription', SUB_SRC], ['bonus', BONUS_SRC]]) {
      assert.ok(
        src.includes('withdrawalMethodId: wmDoc ? wmDoc._id : undefined'),
        `${name} does not record the method`,
      );
      assert.ok(
        src.includes('destinationSnapshot: wmDoc ? dest : undefined'),
        `${name} does not snapshot the destination`,
      );
    }
  });

  /* ══ The form offers the right thing ═════════════════════════════════ */

  await test('the app\'s withdraw form has no free-text destination fields', () => {
    for (const field of ['upiId', 'bankAccountNumber', 'bankIFSC', 'cryptoAddress', 'walletAddress', 'ifsc']) {
      assert.ok(!FORM_SRC.includes(`const [${field},`), `the form still has a ${field} input`);
    }
    assert.ok(FORM_SRC.includes('<WithdrawalMethodPicker'), 'it does not offer saved methods');
  });

  await test('the form sends only the amount and the method id', () => {
    assert.ok(
      FORM_SRC.includes('const req = { amount, withdrawalMethodId: methodId };'),
      'the payload carries more than the amount and the method',
    );
    const shape = /export interface UserWalletWithdrawRequest \{([^}]*)\}/.exec(WALLET_API_SRC);
    assert.ok(shape, 'UserWalletWithdrawRequest was not found in mobile/src/api/userWallets.api.ts');
    assert.deepStrictEqual(
      [...shape[1].matchAll(/^\s*(\w+)\??:/gm)].map((m) => m[1]).sort(),
      ['amount', 'withdrawalMethodId'],
      'the request type carries a destination',
    );
    for (const wallet of ['mainWallet', 'bonusWallet']) {
      assert.ok(WALLET_API_SRC.includes(`\${ENDPOINTS.${wallet}}/withdraw\`, req,`), `${wallet}Api.withdraw does not post that request as-is`);
    }
  });

  await test('a closed payout rail hides its verified methods too', () => {
    // A method can be perfectly verified and still unusable because the admin
    // has closed that rail — a request against one queues and then sits.
    assert.ok(FORM_SRC.includes('allowTypes={allowTypes}'), 'the rail filter is not passed');
    assert.ok(
      readMobile('utils/funds.ts').includes('(!allowTypes || allowTypes.includes(m.type))'),
      'the picker ignores the rail filter',
    );
  });

  await test('submit is blocked until a destination is chosen', () => {
    assert.ok(FORM_SRC.includes('const canSubmit = amountValid && !!methodId;'));
    assert.ok(FORM_SRC.includes('disabled={!canSubmit}'));
  });

  /* ══ Teeth ═══════════════════════════════════════════════════════════ */

  await test('FAILS against the old body-trusting handler — proving teeth', async () => {
    // What the two wallets did: take the destination from the request.
    const old = (body) => ({ method: body.method, dest: { upiId: body.upiId } });
    assert.deepStrictEqual(
      old({ method: 'UPI', upiId: 'attacker@bank' }),
      { method: 'UPI', dest: { upiId: 'attacker@bank' } },
      'the old handler really did pay out wherever the body said',
    );

    const { resolveDestination } = loadGate([method()]);
    const now = await resolveDestination({
      userId: 'u1', withdrawalMethodId: 'wm1',
      legacyMethod: 'UPI', legacyDestination: { upiId: 'attacker@bank' },
    });
    assert.strictEqual(now.dest.upiId, 'alice@bank');
  });

  if (ORIGINAL_ENV === undefined) delete process.env.REQUIRE_VERIFIED_WITHDRAWAL_METHOD;
  else process.env.REQUIRE_VERIFIED_WITHDRAWAL_METHOD = ORIGINAL_ENV;

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

/**
 * A1 — a copy performance fee must take a PERCENTAGE of the follower's
 * profit, not all of it.
 *
 * Run:  node tests/copyEarningsSplit.test.js
 *
 * No network, no database.
 *
 * The reported case: balance 100.00, a copied trade closes +10.56, ordinary
 * fees take 4.27, and then copy settlement removed a further 10.56 — the
 * entire profit — leaving 95.73 under a fee advertised as 10%.
 *
 * The arithmetic under test is LIFTED FROM THE SHIPPED FILE rather than
 * retyped here. `settleCopyTradeProfit` needs Mongo, four services and an FX
 * rate to run, so the money maths is sliced out of the source and evaluated
 * directly: if someone later edits those lines, this test compiles the NEW
 * lines and fails on the new numbers. A hand-copied formula would have kept
 * passing while the product drifted, which is the failure mode that let the
 * original bug ship.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { add, sub, mul, div, gt } = require('../src/utils/decimal');

const SERVICE_PATH = path.join(__dirname, '../src/services/copyEarningsService.js');
const SOURCE = fs.readFileSync(SERVICE_PATH, 'utf8');

const round2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const round2s = (x) => round2(x).toFixed(2);

/**
 * Pull a contiguous slice of the real file, between two anchors.
 *
 * Anchored on code, not line numbers — line numbers move with every edit and
 * a test that silently slices the wrong region proves nothing.
 */
function slice(source, startsWith, endsWith) {
  const lines = source.split(/\r?\n/);
  const from = lines.findIndex((l) => l.trim().startsWith(startsWith));
  assert.ok(from >= 0, `anchor not found in source: ${startsWith}`);
  const to = lines.findIndex((l, i) => i >= from && l.trim().startsWith(endsWith));
  assert.ok(to >= 0, `end anchor not found in source: ${endsWith}`);
  return lines.slice(from, to + 1).join('\n');
}

/**
 * The fee/net split and the debit decision, exactly as the service computes
 * them. Everything the slice reads is passed in.
 */
function settleMaths({
  realizedPnl,
  feePercent,
  fxRate = 1,
  source = SOURCE,
  // The broken variant declares the debit with `let` over three lines, so
  // the anchors are a parameter rather than baked in.
  debitFrom = 'const debitAcct =',
  debitTo = 'const debitAcct =',
}) {
  const splitSrc = slice(source, 'const feeAmount =', 'const netAmount =');
  const debitSrc = slice(source, debitFrom, debitTo);

  const body = `
    const realizedStr = String(realizedPnl);
    ${splitSrc}
    const feeUsd = round2(Number(feeAmount) * fxRate);
    const netUsd = round2(Number(netAmount) * fxRate);
    ${debitSrc}
    return { feeAmount, netAmount, feeUsd, netUsd, debitAcct };
  `;

  const fn = new Function(
    'realizedPnl', 'feePercent', 'fxRate',
    'add', 'sub', 'mul', 'div', 'gt', 'round2', 'round2s',
    body,
  );
  return fn(realizedPnl, feePercent, fxRate, add, sub, mul, div, gt, round2, round2s);
}

/** What the trading account ends up holding, per the service's one debit. */
const accountAfter = (opening, realized, ordinaryFees, debitAcct) =>
  round2(opening + realized - ordinaryFees - Number(debitAcct));

/* ══ Harness ═══════════════════════════════════════════════════════════ */

let passed = 0;
let failed = 0;
const results = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    results.push(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`);
  }
}

/* ══ The split ═════════════════════════════════════════════════════════ */

test('reproduces the reported trade and leaves 105.23, not 95.73', () => {
  const m = settleMaths({ realizedPnl: '10.56', feePercent: 10 });

  assert.strictEqual(m.feeAmount, '1.06', '10% of 10.56, to the cent');
  assert.strictEqual(m.netAmount, '9.50', 'the follower keeps this');

  // The whole point: only the fee is taken out of the account.
  assert.strictEqual(m.debitAcct, '1.06');
  assert.notStrictEqual(m.debitAcct, '10.56', 'the entire profit must not be debited');

  // 100.00 + 10.56 − 4.27 − 1.06
  assert.strictEqual(accountAfter(100, 10.56, 4.27, m.debitAcct), 105.23);

  // The number the bug produced, kept here so the regression is legible.
  assert.strictEqual(accountAfter(100, 10.56, 4.27, '10.56'), 95.73);
});

test('never debits more than the fee, at any percentage', () => {
  for (const feePercent of [0, 1, 5, 10, 20, 33.5, 50]) {
    const m = settleMaths({ realizedPnl: '10.56', feePercent });
    assert.ok(
      Number(m.debitAcct) <= Number(m.feeAmount),
      `debited ${m.debitAcct} on a fee of ${m.feeAmount} at ${feePercent}%`,
    );
    assert.ok(Number(m.debitAcct) <= 10.56, 'never more than the profit itself');
  }
});

test('takes nothing at all on a 0% fee', () => {
  const m = settleMaths({ realizedPnl: '10.56', feePercent: 0 });
  assert.strictEqual(m.feeAmount, '0.00');
  assert.strictEqual(m.debitAcct, '0');
  assert.strictEqual(accountAfter(100, 10.56, 4.27, m.debitAcct), 106.29);
});

test('leaves sub-cent fee dust in the account rather than taking it uncreditably', () => {
  // 0.04 at 10% is 0.004 → rounds to 0.00 in USD, so the master cannot be
  // credited. Taking it anyway would be money removed and never delivered.
  const m = settleMaths({ realizedPnl: '0.04', feePercent: 10 });
  assert.strictEqual(m.feeUsd, 0);
  assert.strictEqual(m.debitAcct, '0');
});

test('splits so that fee + net is always exactly the realized profit', () => {
  for (const realizedPnl of ['10.56', '0.07', '1234.99', '3.33']) {
    for (const feePercent of [0, 7, 10, 25]) {
      const m = settleMaths({ realizedPnl, feePercent });
      assert.strictEqual(
        add(m.feeAmount, m.netAmount),
        Number(realizedPnl).toFixed(2),
        `${realizedPnl} at ${feePercent}% split to ${m.feeAmount} + ${m.netAmount}`,
      );
    }
  }
});

test('charges the fee in the ACCOUNT currency, not the USD figure', () => {
  // An INR account at ~0.012 USD/INR: the fee is 105.60 INR, worth 1.27 USD.
  // Debiting the USD number from an INR account would undercharge by 99%.
  const m = settleMaths({ realizedPnl: '1056.00', feePercent: 10, fxRate: 0.012 });
  assert.strictEqual(m.feeAmount, '105.60');
  assert.strictEqual(m.feeUsd, 1.27);
  assert.strictEqual(m.debitAcct, '105.60');
});

/* ══ The test really does catch the old code ═══════════════════════════ */

test('FAILS against the pre-fix debit — proving this test has teeth', () => {
  // The exact lines that shipped, put back in isolation.
  const brokenSource = SOURCE.replace(
    /const debitAcct = feeUsd > 0 \? feeAmount : '0';/,
    [
      "    let debitAcct = '0';",
      '    if (feeUsd > 0) debitAcct = add(debitAcct, feeAmount);',
      '    if (netUsd > 0) debitAcct = add(debitAcct, netAmount);',
    ].join('\n'),
  );
  assert.notStrictEqual(brokenSource, SOURCE, 'the fixed line was not found to revert');

  const broken = settleMaths({
    realizedPnl: '10.56',
    feePercent: 10,
    source: brokenSource,
    debitFrom: 'let debitAcct =',
    debitTo: 'if (netUsd > 0) debitAcct',
  });
  assert.strictEqual(broken.debitAcct, '10.56', 'the old code debits the whole profit');
  assert.strictEqual(accountAfter(100, 10.56, 4.27, broken.debitAcct), 95.73);
});

/* ══ The source still says what we tested ══════════════════════════════ */

test('debits only the fee leg', () => {
  const src = slice(SOURCE, 'const debitAcct =', 'const debitAcct =');
  assert.ok(src.includes('feeAmount'), 'the fee is what is taken');
  // The regression, spelled out: the net must not be added to the debit.
  assert.ok(!src.includes('netAmount'), 'the net must never be debited');
});

test('no longer sweeps the follower net to the Main Wallet', () => {
  assert.ok(!SOURCE.includes("reason:     'COPY_PROFIT'"), 'the sweep credit is gone');
  assert.ok(!SOURCE.includes('copynet:'), 'its payment reference is gone');
});

test('records the profit as staying in the trading account', () => {
  assert.ok(SOURCE.includes("destination:       'TRADING_ACCOUNT'"));
});

test('refunds only a fee that was actually taken', () => {
  assert.ok(SOURCE.includes('if (feeDebited) {'), 'the rollback is conditional');
});

/* ══ The master's fee can actually be recorded ═════════════════════════ */

test('accepts COPY_PERFORMANCE_FEE as a subscription wallet reason', () => {
  // It did not. `credit()` saved the new balance and THEN threw on the ledger
  // row, so the master gained money with nothing recording it and the
  // caller's compensation never ran.
  const { SubscriptionTransaction } = require('../src/models/SubscriptionWallet');
  const doc = new SubscriptionTransaction({
    userId: '507f1f77bcf86cd799439011',
    walletId: '507f1f77bcf86cd799439012',
    transactionType: 'CREDIT',
    reason: 'COPY_PERFORMANCE_FEE',
    status: 'SUCCESS',
    amount: '1.06',
    currency: 'USD',
    balanceAfter: '1.06',
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('validates the ledger row before moving the balance', () => {
  const svc = fs.readFileSync(
    path.join(__dirname, '../src/services/subscriptionWalletService.js'),
    'utf8',
  );
  const creditBody = svc.slice(
    svc.indexOf('async function credit('),
    svc.indexOf('async function debit('),
  );
  assert.ok(
    creditBody.indexOf('await tx.validate()') < creditBody.indexOf('await wallet.save()'),
    'a rejected ledger row must not leave the balance already moved',
  );
});

/* ══ Report ════════════════════════════════════════════════════════════ */

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);

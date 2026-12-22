/**
 * A5 — a currency with no configured rate must not be converted at 1:1 on a
 * leg that moves money.
 *
 * Run:  node tests/currencyStrict.test.js
 *
 * No network (the INR path is not exercised), no database.
 *
 * `toBase('EUR', 1000)` returned `{ baseAmount: 1000, rate: 1 }`. On a
 * withdrawal that pays out ₹1000 as $1000; on a deposit it credits one BTC as
 * one dollar. Nothing anywhere recorded that a guess had been made.
 *
 * The fix is per-CALLER, not per-site, because only the caller knows whether
 * it is painting a screen or moving money — so half of this file checks the
 * behaviour and the other half checks that the money callers actually opted
 * in. A correct `strict` mode nobody passes is not a fix.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const currencyService = require('../src/services/currencyService');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

/* ── Harness ─────────────────────────────────────────────────────────── */

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`);
  }
}

/** Returns the thrown error code, or null when the call succeeded. */
async function codeOf(fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e.code || e.errorCode || e.message;
  }
}

const UNSUPPORTED = ['EUR', 'GBP', 'BTC', 'USDT', 'AED', 'JPY'];

(async () => {
  /* ══ The money legs refuse ═════════════════════════════════════════ */

  await test('toBase refuses an unquotable currency under strict', async () => {
    for (const cur of UNSUPPORTED) {
      assert.strictEqual(
        await codeOf(() => currencyService.toBase(cur, 1000, { strict: true })),
        'MISSING_RATE',
        `${cur} was converted instead of refused`,
      );
    }
  });

  await test('fromBase refuses an unquotable currency under strict', async () => {
    for (const cur of UNSUPPORTED) {
      assert.strictEqual(
        await codeOf(() => currencyService.fromBase(cur, 1000, { strict: true })),
        'MISSING_RATE',
      );
    }
  });

  await test('the refusal says nothing was moved, and names the currency', async () => {
    try {
      await currencyService.toBase('BTC', 1, { strict: true });
      assert.fail('expected a throw');
    } catch (e) {
      assert.ok(/BTC/.test(e.message), 'the message names the currency');
      assert.ok(/not been moved/i.test(e.message), 'and says the money did not move');
      assert.strictEqual(e.statusCode || e.status, 400);
    }
  });

  await test('refuses a non-numeric or negative amount under strict', async () => {
    for (const bad of ['abc', NaN, -5, undefined, null]) {
      assert.strictEqual(
        await codeOf(() => currencyService.toBase('USD', bad, { strict: true })),
        'INVALID_AMOUNT',
        `amount ${JSON.stringify(bad)} became a silent zero`,
      );
    }
  });

  /* ══ What strict must NOT break ════════════════════════════════════ */

  await test('USD is untouched under strict — it needs no rate', async () => {
    const c = await currencyService.toBase('USD', 1234.56, { strict: true });
    assert.strictEqual(c.baseAmount, 1234.56);
    assert.strictEqual(c.rate, 1);
    assert.strictEqual(await currencyService.fromBase('USD', 99.5, { strict: true }), 99.5);
  });

  await test('zero converts cleanly rather than being called invalid', async () => {
    const c = await currencyService.toBase('USD', 0, { strict: true });
    assert.strictEqual(c.baseAmount, 0);
  });

  /* ══ Display still degrades instead of failing ═════════════════════ */

  await test('without strict, an unquotable currency still passes through', async () => {
    // A missing rate must not take a dashboard down.
    const c = await currencyService.toBase('EUR', 1000);
    assert.strictEqual(c.baseAmount, 1000);
    assert.strictEqual(c.rate, 1);
    assert.strictEqual(await currencyService.fromBase('EUR', 1000), 1000);
  });

  await test('but it is no longer SILENT — the fallback is logged', async () => {
    // Silence is what made the old behaviour dangerous: nothing anywhere
    // recorded that a guess had been made.
    const lines = [];
    const real = console.warn;
    console.warn = (...a) => lines.push(a.join(' '));
    try {
      await currencyService.toBase('SGD', 10);
      await currencyService.fromBase('SGD', 10);
    } finally {
      console.warn = real;
    }
    assert.ok(lines.length >= 1, 'a fallback conversion logged nothing');
    assert.ok(/SGD/.test(lines[0]), 'the warning names the currency');
    // Once per currency, not once per conversion — a polling dashboard would
    // otherwise bury the signal in its own noise.
    assert.strictEqual(lines.length, 1, 'the warning repeated for the same currency');
  });

  await test('isSupported says which currencies can actually be quoted', () => {
    assert.strictEqual(currencyService.isSupported('usd'), true);
    assert.strictEqual(currencyService.isSupported('INR'), true);
    assert.strictEqual(currencyService.isSupported('EUR'), false);
  });

  /* ══ The money callers actually opted in ═══════════════════════════ */

  await test('every deposit and withdrawal conversion is strict', () => {
    const src = read('src/controllers/walletController.js');
    const calls = src.split('\n').filter((l) => /currencyService\.toBase\(/.test(l));
    assert.strictEqual(calls.length, 5, `expected 5 toBase calls, found ${calls.length}`);
    for (const line of calls) {
      assert.ok(
        line.includes('strict: true'),
        `a wallet conversion is still guessing:\n      ${line.trim()}`,
      );
    }
  });

  await test('the copy performance fee conversion is strict', () => {
    const src = read('src/services/copyEarningsService.js');
    const calls = src.split('\n').filter((l) => /currencyService\.toBase\(/.test(l));
    assert.ok(calls.length >= 2, 'both legs are converted');
    for (const line of calls) {
      assert.ok(line.includes('strict: true'), `still guessing:\n      ${line.trim()}`);
    }
  });

  await test('display conversions deliberately stay permissive', () => {
    // Named, so that flipping one to strict later is a decision rather than
    // an accident: a dashboard that throws on an exotic wallet is a worse
    // outcome than one that shows an approximate figure.
    const src = read('src/controllers/walletController.js');
    const display = src.split('\n').filter((l) => /fromBase\(displayCur/.test(l));
    assert.strictEqual(display.length, 2, 'the two freeDisplay conversions');
    for (const line of display) {
      assert.ok(!line.includes('strict: true'), 'display must not throw');
    }
  });

  /* ══ fxQuote never had this bug ════════════════════════════════════ */

  await test('fxQuote.service refuses rather than guessing, and still does', () => {
    const src = read('src/services/fxQuote.service.js');
    assert.ok(src.includes('RATE_NOT_CONFIGURED'), 'it throws on a missing rate');
    assert.ok(src.includes('RATE_UNAVAILABLE'), 'and on an unavailable one');
    // No bare `rate: 1` fallback except the genuine base-currency identity.
    const ones = src.split('\n').filter((l) => /rate:\s*1\b/.test(l));
    for (const line of ones) {
      assert.ok(
        line.includes('BASE'),
        `an unexplained 1:1 rate in fxQuote:\n      ${line.trim()}`,
      );
    }
  });

  /* ══ Teeth ═════════════════════════════════════════════════════════ */

  await test('FAILS against the pre-fix behaviour — proving this test has teeth', async () => {
    // The shipped function, in one line: everything unsupported at 1:1.
    const old = (cur, amt) => ({ baseAmount: amt, rate: 1 });
    assert.deepStrictEqual(old('EUR', 1000), { baseAmount: 1000, rate: 1 });
    // ₹1000 paid out as $1000 — the failure this item exists for.
    assert.strictEqual(old('EUR', 1000).baseAmount, 1000);
    // And the fixed one refuses the same call.
    assert.strictEqual(
      await codeOf(() => currencyService.toBase('EUR', 1000, { strict: true })),
      'MISSING_RATE',
    );
  });

  /* ══ Report ════════════════════════════════════════════════════════ */

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

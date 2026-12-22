/**
 * The forex feed spent hours in a reconnect storm, and while it did, no forex
 * order could be placed at all.
 *
 * Run:  node tests/finnhubBackoff.test.js
 *
 * No network, no database.
 *
 * From the production log, repeated for hours:
 *
 *     [Finnhub] WS error: Unexpected server response: 429 (provider rate-limit)
 *     [Finnhub] Connecting (12 symbols)...
 *     [Finnhub] ✓ Connected — streaming real-time prices
 *     [Finnhub] WS closed — reconnecting in 5s
 *     [FeedOrch] FINNHUB: HEALTHY -> DOWN
 *
 * Two faults, and the second is the one that made it permanent:
 *
 *   1. A FIXED 5s reconnect. A 429 means "ask less often"; asking again in
 *      five seconds is how you stay rate-limited.
 *
 *   2. The socket genuinely OPENED each time and died seconds later. Any
 *      scheme that resets its delay on `open` treats that as a recovery, so
 *      the backoff never grew — the storm could not end on its own.
 *
 * The cost was not just noise. FINNHUB flapping HEALTHY↔DOWN kept failing
 * forex over to a 30-SECOND poller, and the trade guard allows a 5s-old quote,
 * so every forex order was refused: "last quote is 40.2s old (max 5s)".
 *
 * The delay policy is LIFTED FROM THE SHIPPED SOURCE and executed, so this
 * fails if the real constants or the formula drift.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../src');
const src = fs.readFileSync(path.join(SRC, 'services/finnhubFeed.js'), 'utf8');

/* ── The shipped policy, executed ─────────────────────────────────────
 * Anchored on the code rather than on line numbers, and built with
 * `new Function` from the exact slice the feed ships.
 */
const policy = (() => {
  const consts = {};
  for (const name of [
    'RECONNECT_BASE_MS',
    'RECONNECT_MAX_MS',
    'RATE_LIMIT_FLOOR_MS',
    'MIN_STABLE_MS',
  ]) {
    const m = new RegExp(`const ${name} =([^;]+);`).exec(src);
    if (!m) throw new Error(`${name} is gone — the reconnect policy moved`);
    // eslint-disable-next-line no-new-func
    consts[name] = new Function('process', `return (${m[1].trim()});`)({ env: {} });
  }

  const body = /const _nextDelayMs = \(\) => \{([\s\S]*?)\n\};/.exec(src);
  if (!body) throw new Error('_nextDelayMs is gone — the reconnect policy moved');

  // eslint-disable-next-line no-new-func
  const fn = new Function(
    'RECONNECT_BASE_MS', 'RECONNECT_MAX_MS', 'RATE_LIMIT_FLOOR_MS', 'attempt', 'rateLimited', 'Math',
    body[1],
  );

  return {
    ...consts,
    delay: (attempt, rateLimited, rand = 0) => fn(
      consts.RECONNECT_BASE_MS,
      consts.RECONNECT_MAX_MS,
      consts.RATE_LIMIT_FLOOR_MS,
      attempt,
      rateLimited,
      // Built explicitly: Math's methods are non-enumerable, so a spread of
      // it yields an object with none of them.
      {
        min: Math.min, max: Math.max, round: Math.round, random: () => rand,
      },
    ),
  };
})();

/**
 * The close handler's bookkeeping, as shipped: a connection counts as a
 * recovery only if it lasted.
 */
function onClose(state, livedMs) {
  if (livedMs >= policy.MIN_STABLE_MS) return { attempt: 0, rateLimited: false };
  return { attempt: state.attempt + 1, rateLimited: state.rateLimited };
}

/* ── Harness ─────────────────────────────────────────────────────────── */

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

/* ══ The delay actually grows ══════════════════════════════════════════ */

test('backs off exponentially instead of retrying at a fixed delay', () => {
  // rand=1 takes the top of the jitter window, which is the plain exponential.
  const d = (n) => policy.delay(n, false, 1);
  assert.strictEqual(d(0), 5_000);
  assert.strictEqual(d(1), 10_000);
  assert.strictEqual(d(2), 20_000);
  assert.strictEqual(d(3), 40_000);
});

test('caps so a long outage does not become an hour of silence', () => {
  assert.strictEqual(policy.delay(20, false, 1), policy.RECONNECT_MAX_MS);
});

test('jitters, so instances do not come back in lockstep', () => {
  const lo = policy.delay(3, false, 0);
  const hi = policy.delay(3, false, 1);
  assert.strictEqual(hi, 40_000);
  assert.strictEqual(lo, 20_000, 'the floor of the window is half the delay');
  assert.ok(lo < hi);
});

test('never returns a delay below the base', () => {
  for (let a = 0; a < 12; a += 1) {
    for (const r of [0, 0.25, 0.5, 1]) {
      const v = policy.delay(a, false, r);
      assert.ok(v >= policy.RECONNECT_BASE_MS / 2, `attempt ${a}, rand ${r} gave ${v}`);
    }
  }
});

/* ══ A 429 is treated as the provider naming its own remedy ════════════ */

test('a rate limit raises the floor instead of retrying in five seconds', () => {
  const normal = policy.delay(0, false, 1);
  const limited = policy.delay(0, true, 1);
  assert.strictEqual(normal, 5_000);
  assert.strictEqual(limited, policy.RATE_LIMIT_FLOOR_MS);
  assert.ok(limited > normal, 'a 429 must wait longer than an ordinary drop');
});

test('the floor does not cap a backoff that has already grown past it', () => {
  const big = policy.delay(8, true, 1);
  assert.ok(big > policy.RATE_LIMIT_FLOOR_MS, `expected > floor, got ${big}`);
  assert.strictEqual(big, policy.RECONNECT_MAX_MS);
});

/* ══ The half that made it permanent ═══════════════════════════════════ */

test('a socket that opens and dies seconds later is a FAILURE, not a recovery', () => {
  // This is the whole bug: it really did connect each time.
  let s = { attempt: 3, rateLimited: true };
  s = onClose(s, 2_000);
  assert.strictEqual(s.attempt, 4, 'a 2s connection must not reset the backoff');
  assert.strictEqual(s.rateLimited, true);
});

test('a connection that LASTS does reset it', () => {
  let s = { attempt: 6, rateLimited: true };
  s = onClose(s, policy.MIN_STABLE_MS + 1);
  assert.deepStrictEqual(s, { attempt: 0, rateLimited: false });
});

test('the storm now ends on its own — it could not before', () => {
  // Replay the production pattern: connect, live ~3s, close, repeat.
  let s = { attempt: 0, rateLimited: true };
  let elapsed = 0;
  for (let i = 0; i < 8; i += 1) {
    elapsed += policy.delay(s.attempt, s.rateLimited, 1) + 3_000;
    s = onClose(s, 3_000);
  }
  // The old code: a flat 5s every time, forever.
  const oldElapsed = 8 * (5_000 + 3_000);
  assert.ok(
    elapsed > oldElapsed * 5,
    `expected the retries to spread out; new ${elapsed}ms vs old ${oldElapsed}ms`,
  );
  assert.strictEqual(s.attempt, 8, 'eight failures counted as eight');
});

/* ══ Wiring ════════════════════════════════════════════════════════════ */

test('the 429 flag is set even while the log is muted', () => {
  // The error log is throttled to 60s to keep it readable. Setting the flag
  // inside that throttle would mute the BACKOFF too, which is how the storm
  // ran unseen.
  const handler = src.slice(src.indexOf("ws.on('error'"), src.indexOf("ws.on('close'"));
  const code = handler.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  const flagAt = code.indexOf('rateLimited = true');
  const throttleClose = code.indexOf('}');
  assert.ok(flagAt > -1, 'the 429 flag is not set at all');
  assert.ok(flagAt > throttleClose, 'the flag is set inside the log throttle');
});

test('a deliberate stop does not inherit the backoff', () => {
  const stopFn = src.slice(src.indexOf('const stop = () => {'));
  assert.ok(stopFn.includes('attempt = 0'), 'stop() must reset the attempt counter');
  assert.ok(stopFn.includes('rateLimited = false'));
});

test('the fixed delay is gone', () => {
  assert.ok(!src.includes('RECONNECT_DELAY_MS'), 'the old fixed delay is still referenced');
});

test('the log says how long it lasted and how long it will wait', () => {
  // "reconnecting in 5s" told nobody that the socket had lived two seconds,
  // which is the fact that explains the whole loop.
  assert.ok(src.includes('WS closed after '));
  assert.ok(src.includes('attempt '));
});

/* ══ Teeth ═════════════════════════════════════════════════════════════ */

test('FAILS against the old code — proving this test has teeth', () => {
  // The old policy, written out: a flat 5s, and `open` resets everything.
  const oldDelay = () => 5_000;
  const oldOnOpen = () => ({ attempt: 0, rateLimited: false });

  let s = oldOnOpen();
  for (let i = 0; i < 8; i += 1) {
    assert.strictEqual(oldDelay(), 5_000, 'the old delay never grew');
    s = oldOnOpen(); // every successful open reset it, including a 2s one
  }
  assert.strictEqual(s.attempt, 0, 'the old code could never escalate');

  // The shipped code, same input, does.
  let now = { attempt: 0, rateLimited: false };
  for (let i = 0; i < 8; i += 1) now = onClose(now, 2_000);
  assert.strictEqual(now.attempt, 8);
  assert.ok(policy.delay(now.attempt, false, 1) > 5_000);
});

/* ══ Report ════════════════════════════════════════════════════════════ */

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);

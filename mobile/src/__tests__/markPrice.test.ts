/**
 * The app marked open positions at a different price from the engine.
 *
 * `useLivePnl` marked a long at the BID and a short at the ASK, reasoning that
 * a position closes at the price working against the trader. That is sound
 * about FILLS — the matching engine really does apply a half-spread per side —
 * but floating P&L is not a fill. The engine marks it at the last traded
 * price:
 *
 *     riskService.js:49   const markPrice = inst?.lastPrice || p.entryPrice;
 *
 * and that figure is the account's unrealizedPnl, its equity, its margin level
 * and the level a stop-out fires on.
 *
 * So each position row showed a number that matched nothing — including the
 * Floating P&L in the account block on the same screen, which sums the SERVER
 * figures. Rows that disagree with the total above them is what a trader sees.
 *
 * The arithmetic below is LIFTED FROM THE SHIPPED BACKEND SOURCE rather than
 * retyped, so this test fails if the engine's formula later drifts.
 */
import fs from 'fs';
import path from 'path';

import { estimatePnl } from '@/utils/decimal';

const SRC = path.join(__dirname, '..');
const BACKEND = path.join(__dirname, '../../../backend/src');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');

const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

/**
 * The engine's own marking rule, executed.
 *
 * Anchored on the code rather than on line numbers, and built with
 * `new Function` from the exact slice riskService ships, so a change to the
 * formula breaks this test instead of silently diverging from the app.
 */
const engineMark = (() => {
  const src = fs.readFileSync(path.join(BACKEND, 'services/riskService.js'), 'utf8');

  const markLine = /const markPrice = (inst\?\.lastPrice \|\| p\.entryPrice);/.exec(src);
  if (!markLine) throw new Error('riskService no longer picks the mark the same way');

  const pnlExpr =
    /p\.side === 'BUY'\s*\?\s*mul\(sub\(markPrice, p\.entryPrice\), p\.quantity\)\s*:\s*mul\(sub\(p\.entryPrice, markPrice\), p\.quantity\)/.exec(
      src,
    );
  if (!pnlExpr) throw new Error('riskService no longer computes floating P&L the same way');

  // The engine's decimal helpers, as this slice uses them.
  const body = `
    const mul = (a, b) => Number(a) * Number(b);
    const sub = (a, b) => Number(a) - Number(b);
    const markPrice = ${markLine[1]};
    return ${pnlExpr[0]};
  `;
  return new Function('inst', 'p', body) as (
    inst: { lastPrice: string | null },
    p: { side: string; entryPrice: string; quantity: string },
  ) => number;
})();

describe('the app marks where the engine marks', () => {
  // A wide spread, so bid, last and ask give three different answers and the
  // test can tell which one the app picked.
  const QUOTE = { bid: '99.00', last: '100.00', ask: '101.00' };

  const LONG = { side: 'BUY' as const, entryPrice: '90.00', quantity: '10' };
  const SHORT = { side: 'SELL' as const, entryPrice: '110.00', quantity: '10' };

  it('agrees with the engine on a long', () => {
    const server = engineMark({ lastPrice: QUOTE.last }, LONG);
    const app = estimatePnl({ ...LONG, currentPrice: QUOTE.last });
    expect(app).toBe(server);
    expect(app).toBe(100); // (100 − 90) × 10
  });

  it('agrees with the engine on a short', () => {
    const server = engineMark({ lastPrice: QUOTE.last }, SHORT);
    const app = estimatePnl({ ...SHORT, currentPrice: QUOTE.last });
    expect(app).toBe(server);
    expect(app).toBe(100); // (110 − 100) × 10
  });

  it('the OLD marking disagreed, which is the whole bug', () => {
    const server = engineMark({ lastPrice: QUOTE.last }, LONG);
    // What the app used to show for a long: marked at the bid.
    const oldApp = estimatePnl({ ...LONG, currentPrice: QUOTE.bid });
    expect(oldApp).toBe(90);
    expect(oldApp).not.toBe(server);
    // Ten whole units of currency on a ten-lot with a two-point spread —
    // and it was wrong in the trader's disfavour on both sides.
    expect(server - oldApp).toBe(10);

    const oldShort = estimatePnl({ ...SHORT, currentPrice: QUOTE.ask });
    expect(engineMark({ lastPrice: QUOTE.last }, SHORT) - oldShort).toBe(10);
  });

  it('falls back to the entry price exactly as the engine does', () => {
    // inst.lastPrice missing → the engine marks at entry → P&L is zero.
    const server = engineMark({ lastPrice: null }, LONG);
    expect(server).toBe(0);
    expect(estimatePnl({ ...LONG, currentPrice: LONG.entryPrice })).toBe(0);
  });
});

describe('the hook', () => {
  const src = code(read('hooks/useLivePnl.ts'));

  it('takes the last price, not a side-adjusted one', () => {
    expect(src).toContain('const mark = quote?.last ?? position.currentPrice ?? null;');
  });

  it('no longer branches on the side to pick a price', () => {
    // FAILS against the old hook, which had exactly this.
    expect(src).not.toMatch(/position\.side === 'BUY'\s*\?\s*\(quote\?\.bid/);
    expect(src).not.toContain('quote?.ask');
  });

  it('still reports the server figure alongside the estimate', () => {
    // Nothing in the app decides anything on the estimate — margin, risk and
    // close prices all read the server value.
    expect(src).toContain('serverValue,');
    expect(src).toContain('isEstimate:');
  });
});

/**
 * Broker positions in the app's own lists — and the three things that must
 * not happen to them.
 *
 * A broker row is a position held at the trader's OWN brokerage. It is
 * merged into /api/trading/positions only when the caller asks
 * (`?includeBroker=any` here), because these rows were once appended to every
 * response and the backend comment names this app as the reason they are
 * opt-in now:
 *
 *     // the React Native app computes P&L with internal-position maths and
 *     // renders a Close button that means something quite different there.
 *
 * So: ask for them, show them, and then leave them alone.
 *
 *   1. Never re-derive their P&L. It arrives in the broker's currency and
 *      contract size — an MT lot is 100,000 units, not 1.
 *   2. Never let them touch account equity. The money is not in this
 *      platform's wallet, and equity moves the margin level, which is what
 *      a stop-out fires on.
 *   3. Never hide which account a row belongs to.
 */
import fs from 'fs';
import path from 'path';

import { adaptPosition } from '@/api/trading.api';
import type { Position } from '@/types/trading';

const BACKEND = path.join(__dirname, '../../../backend/src');
const SRC = path.join(__dirname, '..');
const readBackend = (p: string): string => fs.readFileSync(path.join(BACKEND, p), 'utf8');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');

const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

/** A broker row exactly as unifiedPortfolio.service builds it. */
const BROKER_ROW = {
  _id: 'broker:DHAN:NSE:RELIANCE',
  symbol: 'RELIANCE',
  exchange: 'NSE',
  side: 'BUY',
  positionSide: 'LONG',
  quantity: '10',
  entryPrice: '2850.00',
  markPrice: '2900.00',
  unrealizedPnl: '500.00',
  realizedPnl: '0',
  productType: 'NORMAL',
  leverage: 1,
  status: 'OPEN',
  executionType: 'A_BOOK',
  broker: 'DHAN',
  market: 'INDIAN',
  isBroker: true,
  openedAt: '2026-09-28T00:00:00Z',
} as unknown as Parameters<typeof adaptPosition>[0];

const INTERNAL_ROW = {
  _id: 'p1',
  accountId: 'acc1',
  symbol: 'EURUSD',
  side: 'BUY',
  status: 'OPEN',
  quantity: '1',
  entryPrice: '1.1000',
  markPrice: '1.1050',
  margin: '100.00',
  unrealizedPnl: '50.00',
  openedAt: '2026-09-28T00:00:00Z',
} as unknown as Parameters<typeof adaptPosition>[0];

describe('adapting a broker row', () => {
  it('marks it', () => {
    expect(adaptPosition(BROKER_ROW).isBroker).toBe(true);
    expect(adaptPosition(BROKER_ROW).broker).toBe('DHAN');
    expect(adaptPosition(BROKER_ROW).exchange).toBe('NSE');
  });

  it('leaves an internal row unmarked', () => {
    const p = adaptPosition(INTERNAL_ROW);
    expect(p.isBroker).toBe(false);
    expect(p.broker).toBeNull();
  });

  it("keeps the broker's own P&L figure verbatim", () => {
    expect(adaptPosition(BROKER_ROW).unrealizedPnl).toBe('500.00');
  });

  it('keeps the synthetic id intact', () => {
    // `broker:CODE:EXCHANGE:SYMBOL` is a CONTRACT — closePosition parses it
    // back positionally to route the close to the right broker. Reformatting
    // it silently corrupts the symbol a close is sent for.
    expect(adaptPosition(BROKER_ROW).id).toBe('broker:DHAN:NSE:RELIANCE');
  });

  it('reports no margin, because none is held here', () => {
    expect(adaptPosition(BROKER_ROW).margin).toBe('0');
  });
});

describe('the three rules', () => {
  it('1. live P&L is not re-derived for a broker row', () => {
    // `(mark − entry) × quantity` would understate an MT lot by 100,000×:
    // a $4,000 move showing as four cents.
    const hook = code(read('hooks/useLivePnl.ts'));
    expect(hook).toContain('if (position.isBroker)');
    // and the early return comes BEFORE the estimate is computed
    const guardAt = hook.indexOf('if (position.isBroker)');
    const estimateAt = hook.indexOf('estimatePnl({');
    expect(guardAt).toBeGreaterThan(-1);
    expect(estimateAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(estimateAt);
  });

  it('2. broker rows are excluded from account equity', () => {
    // Equity moves free margin, which moves the margin LEVEL, which is what
    // a stop-out fires on. A trader must not be liquidated here on the
    // strength of money sitting at a different broker.
    const hook = code(read('hooks/useAccountBalance.ts'));
    expect(hook).toContain('.filter((p) => !p.isBroker)');
  });

  it('3. the row says which broker holds it', () => {
    const row = code(read('components/positions/PositionRow.tsx'));
    expect(row).toContain('position.isBroker ?');
    expect(row).toContain("position.broker ?? 'broker'");
  });
});

describe('asking for them', () => {
  it('the app opts in — for ANY account', () => {
    // `any`, not `true`: this app routes broker orders from a demo account
    // like a live one, so the position that order opens must be listed on a
    // demo account too, or the trader could not see or close it here.
    const api = code(read('api/trading.api.ts'));
    expect(api).toContain("includeBroker: 'any'");
    const store = code(read('store/positionsStore.ts'));
    expect(store).toContain('{ includeBroker: true }');
  });

  it('the server still requires the opt-in', () => {
    const controller = readBackend('controllers/orderController.js');
    expect(controller).toContain("const brokerOnAnyAccount = includeBroker === 'any';");
    expect(controller).toContain(
      "const wantsBroker = brokerOnAnyAccount || ['true', '1', 'yes'].includes(includeBroker);",
    );
  });

  it('the server omits them for a demo account unless asked with `any`', () => {
    // The web terminal still sends `true` and still relies on this: it has no
    // broker route on a practice account, so it must not be handed a Close
    // button for a real position there.
    const controller = readBackend('controllers/orderController.js');
    expect(controller).toContain('if (req.query.accountId && !brokerOnAnyAccount) {');
    expect(controller).toContain('demoScoped = !scopeAccount || _isDemoAccount(scopeAccount);');
  });

  it('the server still omits them when broker access is revoked', () => {
    const controller = readBackend('controllers/orderController.js');
    expect(controller).toContain('if (!demoScoped && !(await _hasBrokerAccess(req))) demoScoped = true;');
  });

  it('the row shape this adapter reads is the one the server builds', () => {
    const unified = readBackend('services/unifiedPortfolio.service.js');
    expect(unified).toContain('isBroker: true,');
    expect(unified).toContain('_id: `broker:${broker}:${p.exchange || \'\'}:${p.symbol}`,');
  });
});

describe('a mixed list', () => {
  it('separates cleanly by the flag', () => {
    const rows: Position[] = [adaptPosition(INTERNAL_ROW), adaptPosition(BROKER_ROW)];
    const platform = rows.filter((p) => !p.isBroker);
    const brokerRows = rows.filter((p) => p.isBroker);
    expect(platform).toHaveLength(1);
    expect(brokerRows).toHaveLength(1);

    // The figure that reaches equity is the platform one alone.
    const equityFloating = platform.reduce((s, p) => s + Number(p.unrealizedPnl), 0);
    expect(equityFloating).toBe(50);
    // FAILS if broker rows were folded in — that would be 550.
    expect(equityFloating).not.toBe(550);
  });
});

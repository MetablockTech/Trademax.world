import { ORDER_SIDE } from '@/constants/trading';
import {
  resolveWindow,
  summarise,
  summariseOrders,
  toDeals,
} from '@/store/historyStore';
import type { Deal } from '@/store/historyStore';
import type { Order, Position, Trade } from '@/types/trading';

/**
 * The History tab, pinned against the account it was built from.
 *
 * The screen died on load with "(rows ?? []).map is not a function" because
 * /trading/positions/history answers an envelope — { items, summary,
 * pagination } — and this client read it as a bare array. Nothing here had a
 * test, so a response shape nobody had looked at took the whole tab down.
 *
 * The figures below are the real ones from that account's terminal: two closed
 * EURUSD positions, +0.37 and -0.86, netting -0.49.
 */

const trade = (over: Partial<Trade> & Pick<Trade, 'id'>): Trade => ({
  symbol: 'EURUSD',
  side: ORDER_SIDE.BUY,
  quantity: '0.01',
  entryPrice: '1.15388',
  exitPrice: '1.15425',
  realizedPnl: '0.37',
  commission: '0',
  swap: '0',
  openedAt: '2026-09-14T11:34:06.000Z',
  closedAt: '2026-09-14T12:29:44.000Z',
  ...over,
});

const WON = trade({ id: 'p1' });
const LOST = trade({
  id: 'p2',
  entryPrice: '1.15457',
  exitPrice: '1.15371',
  realizedPnl: '-0.86',
  openedAt: '2026-09-14T12:30:36.000Z',
  closedAt: '2026-09-14T13:23:09.000Z',
});

/** The two deals a single closed position must produce, as a tuple. */
const legsOf = (t: Trade): [Deal, Deal] => {
  const d = toDeals([t]);
  if (d.length !== 2) throw new Error(`expected 2 deals for one position, got ${d.length}`);
  return [d[0] as Deal, d[1] as Deal];
};

describe('toDeals — a closed position is two executions', () => {
  it('splits each position into an entry and an exit', () => {
    const deals = toDeals([WON, LOST]);
    // Two positions, four deals — the same count the terminal shows.
    expect(deals).toHaveLength(4);
    expect(deals.map((d) => d.direction)).toEqual(['in', 'out', 'in', 'out']);
  });

  it('flips the side on the exit, because closing a buy is a sell', () => {
    const [entry, exit] = legsOf(WON);
    expect(entry.side).toBe(ORDER_SIDE.BUY);
    expect(exit.side).toBe(ORDER_SIDE.SELL);
  });

  it('books money on the exit only', () => {
    // An entry that showed 0.00 would read as a break-even trade rather than
    // as "nothing is settled yet".
    const [entry, exit] = legsOf(WON);
    expect(entry.profit).toBeNull();
    expect(exit.profit).toBeCloseTo(0.37, 6);
  });

  it('carries each leg its own price', () => {
    const [entry, exit] = legsOf(WON);
    expect(entry.price).toBe('1.15388');
    expect(exit.price).toBe('1.15425');
  });

  it('orders deals oldest first, interleaving positions by time', () => {
    const deals = toDeals([LOST, WON]); // deliberately out of order
    const times = deals.map((d) => new Date(d.at).getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it('gives every deal a distinct key', () => {
    const ids = toDeals([WON, LOST]).map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('is empty for an account with no closed positions', () => {
    expect(toDeals([])).toEqual([]);
  });
});

describe('toDeals — a position that is still open', () => {
  const OPEN = {
    id: 'live1',
    accountId: 'a1',
    symbol: 'EURUSD',
    side: ORDER_SIDE.BUY,
    status: 'OPEN',
    quantity: '0.01',
    closedQuantity: '0',
    entryPrice: '1.15400',
    currentPrice: '1.15410',
    stopLoss: null,
    takeProfit: null,
    leverage: 1,
    margin: '0',
    unrealizedPnl: '0.10',
    realizedPnl: '0',
    commission: '0',
    swap: '0',
    openedAt: '2026-09-14T14:00:00.000Z',
  } as Position;

  it('books the entry as soon as it fills, with no exit beside it', () => {
    // The fill HAPPENED. Deriving deals from closed positions alone meant a
    // trader who had just opened something saw a filled order in the Orders
    // tab and an empty Deals tab — which reads as "the fill never happened".
    const deals = toDeals([], [OPEN]);
    expect(deals).toHaveLength(1);
    expect(deals[0]?.direction).toBe('in');
    expect(deals[0]?.side).toBe(ORDER_SIDE.BUY);
    expect(deals[0]?.price).toBe('1.15400');
  });

  it('realises nothing on an open position', () => {
    expect(toDeals([], [OPEN])[0]?.profit).toBeNull();
  });

  it('merges open entries with closed trades in time order', () => {
    const deals = toDeals([WON], [OPEN]);
    expect(deals).toHaveLength(3); // 1 open entry + 1 closed pair
    const times = deals.map((d) => new Date(d.at).getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it('keeps open and closed ids apart', () => {
    const ids = toDeals([WON], [OPEN]).map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('summarise — the money line', () => {
  it('nets the two positions to the figure the terminal reports', () => {
    expect(summarise([WON, LOST]).netPnl).toBeCloseTo(-0.49, 6);
  });

  it('counts wins and losses separately from the net', () => {
    const s = summarise([WON, LOST]);
    expect(s.winningTrades).toBe(1);
    expect(s.losingTrades).toBe(1);
    expect(s.totalTrades).toBe(2);
  });

  it('has no win rate when nothing was decided', () => {
    // Undefined, not 0% — a break-even-only period has no rate to report.
    expect(summarise([trade({ id: 'flat', realizedPnl: '0' })]).winRate).toBeNull();
  });
});

describe('summariseOrders — the instruction line', () => {
  const order = (id: string, status: string): Order => ({
    id,
    accountId: 'a1',
    symbol: 'EURUSD',
    side: ORDER_SIDE.BUY,
    type: 'MARKET',
    status,
    quantity: '0.01',
    filledQuantity: '0.01',
    price: null,
    stopPrice: null,
    averageFillPrice: '1.15388',
    stopLoss: null,
    takeProfit: null,
    leverage: null,
    createdAt: '2026-09-14T11:34:06.000Z',
    updatedAt: '2026-09-14T11:34:06.000Z',
  } as Order);

  it('reports the four filled orders behind those two positions', () => {
    const orders = ['o1', 'o2', 'o3', 'o4'].map((id) => order(id, 'FILLED'));
    expect(summariseOrders(orders)).toEqual({ filled: 4, canceled: 0, total: 4 });
  });

  it('counts a rejected order as not-filled rather than dropping it', () => {
    // This is the whole reason the Orders tab exists: a rejected order never
    // becomes a position, so it appears nowhere else in history.
    const s = summariseOrders([order('o1', 'FILLED'), order('o2', 'REJECTED')]);
    expect(s).toEqual({ filled: 1, canceled: 1, total: 2 });
  });

  it('keeps Total equal to the rows shown', () => {
    // A status this map has never heard of must still be in Total, or the
    // three lines silently stop adding up.
    const s = summariseOrders([order('o1', 'FILLED'), order('o2', 'SOMETHING_NEW')]);
    expect(s.total).toBe(2);
    expect(s.filled + s.canceled).toBeLessThanOrEqual(s.total);
  });
});

describe('resolveWindow — rolling, not calendar', () => {
  // floor, not round: a window runs to 23:59:59.999, so a single day is
  // 0.99999 days and rounding it turns "today" into two dates.
  const days = (w: { from: Date; to: Date }) =>
    Math.floor((w.to.getTime() - w.from.getTime()) / 86_400_000);

  it('"Last week" is the last seven days', () => {
    // A calendar week would hand a trader checking on Monday morning a nearly
    // empty list of the week they just traded.
    expect(days(resolveWindow('week'))).toBe(7);
  });

  it('"Today" covers only today', () => {
    const w = resolveWindow('today');
    expect(w.from.getHours()).toBe(0);
    expect(days(w)).toBe(0);
  });

  it('longer ranges strictly contain shorter ones', () => {
    const week = resolveWindow('week');
    const month = resolveWindow('month');
    const quarter = resolveWindow('quarter');
    expect(month.from.getTime()).toBeLessThan(week.from.getTime());
    expect(quarter.from.getTime()).toBeLessThan(month.from.getTime());
  });

  it('falls back to today when a custom range was never set', () => {
    const w = resolveWindow('custom');
    expect(days(w)).toBe(0);
  });

  it('honours a custom window when given one', () => {
    const custom = { from: new Date('2026-08-05T00:00:00Z'), to: new Date('2026-08-05T23:59:59Z') };
    expect(resolveWindow('custom', custom)).toBe(custom);
  });
});

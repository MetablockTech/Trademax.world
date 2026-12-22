import fs from 'fs';
import path from 'path';

jest.mock('@/api/client', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn() }));

/* eslint-disable import/first */
import { adaptOptionChain, atmIv, upcomingEvents, type CalendarEvent } from '@/api/markets.api';
import type { Instrument } from '@/types/market';
import {
  INDEX_UNDERLYINGS,
  MARKET_COPY,
  SECTOR_DEFS,
  fmtExpiry,
  fnoGroups,
  fnoRowTarget,
  isIndian,
  marketSlice,
  mostTraded,
  movers,
  sectorStats,
  type MarketRow,
} from '@/utils/markets';
/* eslint-enable import/first */

/**
 * Markets — the Markets, F&O and option-chain screens' rules, with the
 * server's own lists read from backend/src. (The Partner / IB screen and its
 * tests were removed with the program.)
 */

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const OPTION_CHAIN = read('backend/src/services/optionChain.js');
const INDIAN_INDICES = read('backend/src/services/indianIndices.js');

/* ── Markets ──────────────────────────────────────────────────────────── */

const inst = (over: Partial<Instrument>): Instrument => ({
  id: over.symbol ?? 'X', symbol: 'X', name: 'X', category: 'FOREX' as Instrument['category'], baseCurrency: 'EUR', quoteCurrency: 'USD',
  pricePrecision: 5, quantityPrecision: 2, minOrderSize: '0.01', maxOrderSize: '100', lotSize: '0.01', tickSize: '0.00001',
  tradingEnabled: true, marketDataEnabled: true, isActive: true, exchange: null, ...over,
});
const row = (over: Partial<Instrument>, change: number | null, volume: number | null = null): MarketRow => ({
  instrument: inst(over), last: '1', change, volume,
});

describe('Markets', () => {
  const rows = [
    row({ symbol: 'EURUSD' }, 0.5, 100),
    row({ symbol: 'BTCUSD', category: 'CRYPTO' as Instrument['category'], baseCurrency: 'BTC' }, -3, 900),
    row({ symbol: 'XAUUSD', category: 'COMMODITY' as Instrument['category'], baseCurrency: 'XAU' }, 1.2, 50),
    row({ symbol: 'RELIANCE', category: 'STOCK' as Instrument['category'], exchange: 'NSE', quoteCurrency: 'INR' }, 2, 10),
    row({ symbol: 'USDTRY', baseCurrency: 'USD', quoteCurrency: 'TRY' }, null, 0),
  ];

  it('splits markets on the Indian exchanges, in any case', () => {
    for (const ex of ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'NCDEX']) {
      expect(isIndian({ exchange: ex })).toBe(true);
      expect(isIndian({ exchange: ex.toLowerCase() })).toBe(true);
    }
    expect(isIndian({ exchange: null })).toBe(false);
    expect(marketSlice(rows, 'INDIA').map((r) => r.instrument.symbol)).toEqual(['RELIANCE']);
    expect(marketSlice(rows, 'CRYPTO').map((r) => r.instrument.symbol)).toEqual(['BTCUSD']);
    expect(marketSlice(rows, 'GLOBAL')).toHaveLength(4);
    expect(MARKET_COPY.INDIA.title).toBe('Indian Markets');
  });

  it('most traded by volume then move; movers sorted per tab', () => {
    expect(mostTraded(rows).map((r) => r.instrument.symbol)).toEqual(['BTCUSD', 'EURUSD', 'XAUUSD', 'RELIANCE', 'USDTRY']);
    expect(movers(rows, 'Gainers').map((r) => r.instrument.symbol).slice(0, 3)).toEqual(['RELIANCE', 'XAUUSD', 'EURUSD']);
    expect(movers(rows, 'Losers')[0]!.instrument.symbol).toBe('BTCUSD');
    expect(movers(rows, 'Most Active')[0]!.instrument.symbol).toBe('BTCUSD');
    expect(movers(rows, 'Trending')[0]!.instrument.symbol).toBe('BTCUSD');
    expect(movers(rows, 'Gainers', { categories: ['COMMODITY'] }).map((r) => r.instrument.symbol)).toEqual(['XAUUSD']);
  });

  it('sectors, strongest first, empty ones hidden', () => {
    expect(SECTOR_DEFS.map((s) => s.key)).toEqual(['crypto', 'forex', 'majors', 'comm', 'gold', 'indices', 'stocks']);
    const stats = sectorStats(rows);
    expect(stats.map((s) => s.def.key)).toEqual(['stocks', 'comm', 'gold', 'forex', 'majors', 'crypto']);
    expect(stats.find((s) => s.def.key === 'majors')!.count).toBe(1);
  });

  it('F&O: nearest futures per underlying, index cards open the chain', () => {
    // The index cards are the server's Indian index tiles (services/indianIndices).
    expect([...INDIAN_INDICES.matchAll(/symbol: '(\w+)'/g)].map((m) => m[1])).toEqual([...INDEX_UNDERLYINGS]);
    const fut = (symbol: string, underlying: string, expiry: string): MarketRow =>
      row({ symbol, underlying, expiryDate: expiry, exchange: 'NFO', segment: 'FUT', category: 'INDEX' as Instrument['category'] }, 1, 5);
    const g = fnoGroups([
      fut('NIFTYNOVFUT', 'NIFTY', '2026-11-27'),
      fut('NIFTYOCTFUT', 'NIFTY', '2026-10-30'),
      row({ symbol: 'TCSOCTFUT', underlying: 'TCS', expiryDate: '2026-10-30', exchange: 'NFO', segment: 'FUT', category: 'STOCK' as Instrument['category'] }, -2, 9),
      row({ symbol: 'TCS', category: 'STOCK' as Instrument['category'], exchange: 'NSE' }, 1.5, 100),
      row({ symbol: 'GOLDM', underlying: 'GOLD', expiryDate: '2026-12-05', exchange: 'MCX', segment: 'FUT', category: 'COMMODITY' as Instrument['category'] }, 0.2, 3),
    ]);
    expect(g.indexFutures.map((r) => r.instrument.symbol)).toEqual(['NIFTYOCTFUT', 'NIFTYNOVFUT']);
    expect(g.stockFutures.map((r) => r.instrument.symbol)).toEqual(['TCSOCTFUT']);
    expect(g.commodityFutures.map((r) => r.instrument.symbol)).toEqual(['GOLDM']);
    // F&O stocks map the future's underlying to its spot row.
    expect(g.gainers.map((r) => r.instrument.symbol)).toEqual(['TCS']);
    expect(fnoRowTarget(g.indexFutures[0]!)).toEqual({ kind: 'chain', underlying: 'NIFTY' });
    expect(fnoRowTarget(g.gainers[0]!)).toEqual({ kind: 'instrument', symbol: 'TCS' });
  });

  it("reads the server's validated chain: no price is '--', never 0", () => {
    expect(OPTION_CHAIN).toContain('ltp: valid ? String(doc.lastPrice) : null');
    const c = adaptOptionChain({
      underlying: 'nifty', expiry: '2026-10-30T00:00:00.000Z', expiries: ['2026-10-30T00:00:00.000Z'], spot: '25000', atm: '25000',
      rows: [
        { strike: '24900', ce: { symbol: 'C1', ltp: '150', valid: true, iv: 0.12 }, pe: { symbol: 'P1', ltp: null, valid: false, reason: 'NO_PRICE' } },
        { strike: '25000', ce: { symbol: 'C2', ltp: '90', valid: true, iv: 0.1 }, pe: { symbol: 'P2', ltp: '95', valid: true, iv: 0.14 } },
      ],
      futures: [{ symbol: 'NIFTYOCTFUT', expiryDate: '2026-10-30', lastPrice: 25010, lotSize: 75 }],
    });
    expect(c.underlying).toBe('NIFTY');
    expect(c.rows[0]!.pe).toMatchObject({ ltp: null, valid: false, reason: 'NO_PRICE' });
    expect(atmIv(c)).toBeCloseTo(12, 6);
    expect(c.futures[0]).toEqual({ symbol: 'NIFTYOCTFUT', expiryDate: '2026-10-30', lastPrice: '25010', lotSize: '75' });
    expect(fmtExpiry('2026-10-30T00:00:00')).toBe('30 Oct 26');
  });

  it('the calendar card shows what is still to come, soonest first', () => {
    const ev = (id: string, ts: number): CalendarEvent => ({ id, date: new Date(ts).toISOString(), ts, country: 'US', currency: 'USD', impact: 'HIGH', event: id, forecast: null, previous: null, actual: null, isAdmin: false });
    const now = 1_000_000;
    expect(upcomingEvents([ev('past', now - 1), ev('later', now + 20), ev('soon', now + 5)], now, 8).map((e) => e.id)).toEqual(['soon', 'later']);
  });
});

import { ENV } from '@/constants/env';
import type { TickerEvent } from '@/types/ws';
import { logger } from '@/utils/logger';

/**
 * ─────────────────────────────────────────────────────────────────────
 * DEVELOPMENT-ONLY synthetic price feed.
 *
 * This file is the ONLY place in the app that invents a price. It exists
 * so the UI can be built against a moving market without a live backend,
 * and it is fenced off three ways:
 *
 *   1. `ENV.enableMockFeed` is itself `__DEV__ && flag`, so a release
 *      build cannot turn it on.
 *   2. `start()` refuses to run and logs loudly if called regardless.
 *   3. Every tick it emits carries `source: 'MOCK'`, which the connection
 *      indicator renders as a visible SIMULATED badge.
 *
 * Nothing outside `src/services/mock/` may import from here.
 * ─────────────────────────────────────────────────────────────────────
 */

export interface MockSeed {
  symbol: string;
  price: number;
  /** Typical per-tick move as a fraction of price. */
  volatility: number;
  spreadFraction: number;
  precision: number;
}

const SEEDS: readonly MockSeed[] = [
  { symbol: 'EURUSD', price: 1.0842, volatility: 0.00008, spreadFraction: 0.00002, precision: 5 },
  { symbol: 'GBPUSD', price: 1.2673, volatility: 0.0001, spreadFraction: 0.000025, precision: 5 },
  { symbol: 'USDJPY', price: 151.42, volatility: 0.012, spreadFraction: 0.000025, precision: 3 },
  { symbol: 'XAUUSD', price: 2338.5, volatility: 0.35, spreadFraction: 0.00012, precision: 2 },
  { symbol: 'BTCUSD', price: 104500, volatility: 45, spreadFraction: 0.00008, precision: 2 },
  { symbol: 'ETHUSD', price: 3280.4, volatility: 3.2, spreadFraction: 0.0001, precision: 2 },
  { symbol: 'NIFTY', price: 23450.7, volatility: 12, spreadFraction: 0.00004, precision: 2 },
  { symbol: 'BANKNIFTY', price: 50210.3, volatility: 28, spreadFraction: 0.00004, precision: 2 },
  { symbol: 'SENSEX', price: 77120.9, volatility: 40, spreadFraction: 0.00004, precision: 2 },
  { symbol: 'CRUDEOIL', price: 78.42, volatility: 0.09, spreadFraction: 0.0002, precision: 2 },
  { symbol: 'GOLD', price: 2338.1, volatility: 0.34, spreadFraction: 0.00012, precision: 2 },
  { symbol: 'SILVER', price: 27.64, volatility: 0.02, spreadFraction: 0.0003, precision: 3 },
];

type TickHandler = (symbol: string, event: TickerEvent) => void;

interface MockState extends MockSeed {
  open: number;
  high: number;
  low: number;
}

class MockFeed {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly state = new Map<string, MockState>();
  private readonly handlers = new Set<TickHandler>();
  private readonly active = new Set<string>();

  constructor() {
    for (const seed of SEEDS) {
      this.state.set(seed.symbol, {
        ...seed,
        open: seed.price,
        high: seed.price,
        low: seed.price,
      });
    }
  }

  get isEnabled(): boolean {
    return ENV.enableMockFeed;
  }

  subscribe(symbol: string): void {
    this.active.add(symbol.toUpperCase());
  }

  unsubscribe(symbol: string): void {
    this.active.delete(symbol.toUpperCase());
  }

  onTick(handler: TickHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  start(): void {
    if (!ENV.enableMockFeed) {
      logger.warn('[mockFeed] refused to start — synthetic prices are disabled in this build');
      return;
    }
    if (this.timer) return;
    logger.warn('[mockFeed] SIMULATED PRICES ACTIVE — development build only');
    this.timer = setInterval(() => this.tick(), 400);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tick(): void {
    const now = Date.now();
    for (const symbol of this.active) {
      const s = this.state.get(symbol);
      if (!s) continue;

      // Gaussian-ish step via the sum of two uniforms, mean-reverting a
      // little toward the open so the series does not wander off.
      const shock = (Math.random() + Math.random() - 1) * s.volatility;
      const pull = (s.open - s.price) * 0.0015;
      s.price = Math.max(s.price * 0.5, s.price + shock + pull);
      s.high = Math.max(s.high, s.price);
      s.low = Math.min(s.low, s.price);

      const half = (s.price * s.spreadFraction) / 2;
      const fix = (n: number): string => n.toFixed(s.precision);

      const event: TickerEvent = {
        lastPrice: fix(s.price),
        bid: fix(s.price - half),
        ask: fix(s.price + half),
        dayHigh: fix(s.high),
        dayLow: fix(s.low),
        change24h: ((s.price - s.open) / s.open) * 100,
        ts: now,
        source: 'MOCK',
      };

      for (const handler of this.handlers) handler(symbol, event);
    }
  }
}

export const mockFeed = new MockFeed();

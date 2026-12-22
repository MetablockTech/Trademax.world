import type { InstrumentCategory } from '@/constants/trading';
import type { TimeframeId } from '@/constants/timeframes';

/**
 * Money and prices travel as STRINGS from the backend (decimal-safe).
 * They stay strings through the store and are only converted to numbers
 * at the last possible moment — inside a formatter or a chart adapter.
 * Parsing early is how a trading UI loses the 8th decimal of a crypto fill.
 */
export type Decimal = string;

export interface Instrument {
  id: string;
  symbol: string;
  name: string;
  category: InstrumentCategory;
  baseCurrency: string;
  quoteCurrency: string;
  /** Decimal places for price display, e.g. 5 for EURUSD, 2 for XAUUSD. */
  pricePrecision: number;
  quantityPrecision: number;
  minOrderSize: Decimal;
  maxOrderSize: Decimal;
  /** Volume increment — the ticket snaps to this. */
  lotSize: Decimal;
  tickSize: Decimal;
  tradingEnabled: boolean;
  marketDataEnabled: boolean;
  isActive: boolean;
  exchange?: string | null;
  logoUrl?: string | null;
  /**
   * Indian F&O metadata (backend Instrument model): EQ | FUT | OPT |
   * CURRENCY | COMM, the spot symbol a future or option is written on, and
   * its expiry. Null on everything that is not a derivative.
   */
  segment?: string | null;
  underlying?: string | null;
  expiryDate?: string | null;
}

/**
 * A live quote. This is the ONLY object that changes at tick frequency,
 * which is why it is kept deliberately flat and small: it is copied on
 * every update and compared field-by-field by subscribers.
 */
export interface Quote {
  symbol: string;
  bid: Decimal | null;
  ask: Decimal | null;
  last: Decimal | null;
  /** Absolute daily change in quote currency. */
  change: Decimal | null;
  /** Daily change as a percentage, already computed by the feed. */
  changePercent: number | null;
  dayHigh: Decimal | null;
  dayLow: Decimal | null;
  open: Decimal | null;
  previousClose: Decimal | null;
  volume: Decimal | null;
  /** Epoch ms of the tick as stamped by the SERVER, not the device. */
  ts: number;
  /** Which feed produced it — useful when diagnosing a stuck symbol. */
  source?: string;
  /** Direction of the last change, for the flash animation. */
  direction: TickDirection;
}

export type TickDirection = 'up' | 'down' | 'flat';

export type MarketStatus = 'open' | 'closed' | 'halted' | 'unknown';

export interface InstrumentSnapshot {
  instrument: Instrument;
  quote: Quote | null;
  marketStatus: MarketStatus;
}

/** Chart candle. `time` is epoch SECONDS — lightweight-charts' unit. */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Raw candle exactly as the API returns it, before numeric coercion. */
export interface ApiCandle {
  symbol: string;
  timeframe: string;
  openTime: string;
  closeTime: string;
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  volume: Decimal;
}

export interface CandleRequest {
  symbol: string;
  timeframe: TimeframeId;
  limit?: number;
}

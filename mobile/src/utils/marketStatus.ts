import { ENV } from '@/constants/env';
import type { Instrument, MarketStatus, Quote } from '@/types/market';

/**
 * Resolves whether an instrument is tradable right now.
 *
 * The rule order matters. An admin disabling trading outranks anything the
 * feed says, and a silent feed is reported as `unknown` rather than
 * `closed` — claiming a market is shut when we simply lost the stream
 * would be a worse lie than admitting we don't know.
 */
export const resolveMarketStatus = (
  instrument: Pick<Instrument, 'tradingEnabled' | 'isActive' | 'marketDataEnabled'>,
  quote: Quote | null,
  now = Date.now(),
): MarketStatus => {
  if (!instrument.isActive) return 'closed';
  if (!instrument.tradingEnabled) return 'halted';
  if (!quote || quote.ts === 0) return 'unknown';

  // A feed that has gone quiet for many multiples of the staleness window
  // is a closed session (weekends, exchange hours) rather than a blip.
  const age = now - quote.ts;
  if (age > CLOSED_AFTER_MS) return 'closed';
  return 'open';
};

/** Well beyond any normal tick gap, so a quiet minute is not "closed". */
const CLOSED_AFTER_MS = 10 * 60 * 1000;

export const MARKET_STATUS_LABEL: Record<MarketStatus, string> = {
  open: 'Market open',
  closed: 'Market closed',
  halted: 'Trading halted',
  unknown: 'Awaiting data',
};

/** Short form for the dense quote row. */
export const MARKET_STATUS_SHORT: Record<MarketStatus, string> = {
  open: 'OPEN',
  closed: 'CLOSED',
  halted: 'HALTED',
  unknown: '—',
};

export const canTrade = (status: MarketStatus): boolean => status === 'open';

/**
 * Is this quote fresh enough to present as live (§14)?
 *
 * Anything older is still DISPLAYED — a stale price is far more useful
 * than a blank — but the UI labels it and stops animating it.
 */
export const isQuoteLive = (quote: Quote | null, now = Date.now()): boolean =>
  quote !== null && quote.ts > 0 && now - quote.ts <= ENV.quoteStaleAfterMs;

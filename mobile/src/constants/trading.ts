/**
 * Trading vocabulary shared by the UI, the API layer and the store.
 *
 * These mirror the backend enums. This is the ONLY place order sides,
 * types and statuses are spelled out, so a server-side rename is a
 * one-file change here.
 */
export const ORDER_SIDE = {
  BUY: 'BUY',
  SELL: 'SELL',
} as const;
export type OrderSide = (typeof ORDER_SIDE)[keyof typeof ORDER_SIDE];

/**
 * What the trader picks in the ticket. The backend resolves LIMIT vs STOP
 * from the price direction relative to the market, so the client sends its
 * intent and never second-guesses the engine.
 */
export const ORDER_MODE = {
  MARKET: 'MARKET',
  LIMIT: 'LIMIT',
} as const;
export type OrderMode = (typeof ORDER_MODE)[keyof typeof ORDER_MODE];

/**
 * Where an order executes. Mirrors marketClassifier.DESTINATION.
 *
 * PLATFORM is this platform's own engine — wallet margin, a Position row,
 * money that lives here. BROKER is the trader's OWN brokerage account, where
 * the fill is real and this platform's wallet is never touched.
 *
 * They are not two flavours of the same thing, which is why the choice is
 * explicit and per-order rather than inferred from "does this user have a
 * broker connected".
 */
export const ORDER_DESTINATION = {
  PLATFORM: 'PLATFORM',
  BROKER: 'BROKER',
} as const;
export type OrderDestination =
  (typeof ORDER_DESTINATION)[keyof typeof ORDER_DESTINATION];

export const ORDER_TYPE = {
  MARKET: 'MARKET',
  LIMIT: 'LIMIT',
  STOP: 'STOP',
  STOP_LIMIT: 'STOP_LIMIT',
} as const;
export type OrderType = (typeof ORDER_TYPE)[keyof typeof ORDER_TYPE];

export const ORDER_STATUS = {
  PENDING: 'PENDING',
  OPEN: 'OPEN',
  PARTIALLY_FILLED: 'PARTIALLY_FILLED',
  FILLED: 'FILLED',
  CANCELLED: 'CANCELLED',
  REJECTED: 'REJECTED',
  EXPIRED: 'EXPIRED',
} as const;
export type OrderStatus = (typeof ORDER_STATUS)[keyof typeof ORDER_STATUS];

export const POSITION_STATUS = {
  OPEN: 'OPEN',
  CLOSED: 'CLOSED',
  LIQUIDATED: 'LIQUIDATED',
} as const;
export type PositionStatus = (typeof POSITION_STATUS)[keyof typeof POSITION_STATUS];

export const INSTRUMENT_CATEGORY = {
  FOREX: 'FOREX',
  CRYPTO: 'CRYPTO',
  STOCK: 'STOCK',
  INDEX: 'INDEX',
  COMMODITY: 'COMMODITY',
} as const;
export type InstrumentCategory =
  (typeof INSTRUMENT_CATEGORY)[keyof typeof INSTRUMENT_CATEGORY];

export const CATEGORY_LABEL: Record<InstrumentCategory, string> = {
  FOREX: 'Forex',
  CRYPTO: 'Crypto',
  STOCK: 'Stocks',
  INDEX: 'Indices',
  COMMODITY: 'Commodities',
};

/** Terminal states — an order in one of these will never fill. */
export const TERMINAL_ORDER_STATUSES: readonly OrderStatus[] = [
  ORDER_STATUS.FILLED,
  ORDER_STATUS.CANCELLED,
  ORDER_STATUS.REJECTED,
  ORDER_STATUS.EXPIRED,
];

export const isTerminalOrder = (status: OrderStatus): boolean =>
  TERMINAL_ORDER_STATUSES.includes(status);

/** Orders still working on the book — what the Pending tab lists. */
export const isWorkingOrder = (status: OrderStatus): boolean =>
  status === ORDER_STATUS.PENDING ||
  status === ORDER_STATUS.OPEN ||
  status === ORDER_STATUS.PARTIALLY_FILLED;

/**
 * Why a position closed, in words a trader recognises.
 *
 * The History screen printed the raw enum value (`INSTRUMENT_DISABLED_FORCE_CLOSE`)
 * and the web client had two rival maps, one of which fell back to the word
 * "Manual" — so an account liquidated at zero equity was reported as the
 * trader's own decision. Every value the backend writes is named here.
 */
export const CLOSE_REASON_LABEL: Record<string, string> = {
  TAKE_PROFIT: 'Take profit',
  STOP_LOSS: 'Stop loss',
  TRAILING_STOP: 'Trailing stop',
  // Two different events. STOP_OUT liquidated the WHOLE account; MARGIN_STOPOUT
  // closed the worst loser while the account was still solvent.
  STOP_OUT: 'Stop out',
  MARGIN_STOPOUT: 'Margin stop-out',
  NEGATIVE_BALANCE: 'Negative balance protection',
  MANUAL: 'Closed by you',
  ADMIN: 'Closed by admin',
  EXPIRY: 'Contract expired',
  INTRADAY_SQUAREOFF: 'Intraday square-off',
  MAX_HOLDING_PERIOD: 'Holding period limit',
  CORPORATE_ACTION: 'Corporate action',
  INSTRUMENT_DISABLED_FORCE_CLOSE: 'Instrument delisted',
  COPY_MASTER_CLOSED: 'Master exited',
};

/**
 * `SOME_NEW_REASON` → `Some new reason`.
 *
 * A reason this map has not learnt yet still reads as what the server said —
 * never as a different reason that happens to be in the map.
 */
export const closeReasonLabel = (reason: string | null | undefined): string => {
  if (!reason) return '—';
  const known = CLOSE_REASON_LABEL[reason];
  if (known) return known;
  const words = String(reason).toLowerCase().split('_').filter(Boolean);
  if (words.length === 0) return '—';
  return words.join(' ').replace(/^./, (c) => c.toUpperCase());
};

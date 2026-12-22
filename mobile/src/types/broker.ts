import type { Decimal } from './market';

/**
 * Broker catalogue and connection shapes (`/api/broker`).
 *
 * ── THE FORM IS DECLARED BY THE SERVER (not by this app) ──────────────
 * An MT4/MT5 link-up needs a login, a master password and a server name.
 * An OANDA link-up needs an API token, an account id and an environment.
 * IG needs four different fields again. None of that vocabulary belongs in
 * the client: the backend answers `credentialFields[]` per broker and the
 * screen renders whatever it is handed.
 *
 * That is why `CredentialField` is modelled as a complete, total record
 * rather than a per-broker union. The moment a screen writes
 * `if (field.key === 'password')` the platform has a new broker it cannot
 * connect until the app ships again.
 * ──────────────────────────────────────────────────────────────────────
 *
 * Nothing in here ever carries a secret. The server strips access tokens,
 * refresh tokens and api keys before serialising a connection — the most
 * a connection can show is `maskedToken` ('••••••••4f2a'). The MT password
 * the trader types travels one way, into `ConnectBrokerRequest`, and is
 * never read back, cached or persisted.
 */

export type BrokerAuthMode = 'MANUAL' | 'OAUTH';

/**
 * How one credential input is rendered.
 *
 * `select` is only honourable when `options` is non-empty — the generic
 * METATRADER broker declares `type: 'select'` with NO options at all, and a
 * picker fed an empty list is an unusable control that blocks the connect
 * outright. Treat an empty `options` as a text field (see `isSelectField`).
 */
export type CredentialFieldType = 'text' | 'password' | 'select';

export interface CredentialField {
  /** Wire key. This is what the value is posted back under. */
  key: string;
  label: string;
  type: CredentialFieldType;
  required: boolean;
  placeholder: string | null;
  help: string | null;
  /** Suggestions, NOT a whitelist. Empty for brokers with no known servers. */
  options: string[];
  /** False only when the server explicitly forbids a typed-in value. */
  allowCustom: boolean;
}

/**
 * True when this field can honestly be shown as a picker.
 *
 * Mirrors the web client's guard exactly: a `select` with no options
 * degrades to a text input rather than rendering an empty dropdown.
 */
export const isSelectField = (field: CredentialField): boolean =>
  field.type === 'select' && field.options.length > 0;

/** What the broker's adapter can actually do once connected. */
export interface BrokerCapabilities {
  placeOrder: boolean;
  modifyOrder: boolean;
  cancelOrder: boolean;
  closePosition: boolean;
  protectiveStops: boolean;
  positions: boolean;
  holdings: boolean;
  funds: boolean;
  orders: boolean;
  history: boolean;
  quotes: boolean;
  marketStatus: boolean;
  orderStream: boolean;
  tickStream: boolean;
  oauth: boolean;
}

export interface Broker {
  /** Uppercase registry code, e.g. 'EXNESS'. The `:broker` path segment. */
  code: string;
  name: string;
  website: string | null;
  description: string | null;
  authModes: BrokerAuthMode[];
  /** 'FOREX' | 'INDIAN' | 'CRYPTO' — used to group the picker. */
  markets: string[];
  capabilities: BrokerCapabilities;
  /**
   * Empty means the server could not build the form, NOT "no credentials
   * needed". The registry swallows a throwing auth provider and returns [].
   * A screen that renders a bare Connect button in that case sends an empty
   * credentials map and gets an opaque rejection.
   */
  credentialFields: CredentialField[];
}

/**
 * Connection lifecycle.
 *
 * ACTIVE and PENDING are the usable pair; everything else needs a
 * reconnect before the account can be traded.
 */
export type BrokerConnectionStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'INVALID'
  | 'REVOKED'
  | 'DISCONNECTED'
  | 'ERROR';

export const USABLE_CONNECTION_STATUSES: readonly BrokerConnectionStatus[] = ['ACTIVE', 'PENDING'];

export const isUsableConnection = (connection: BrokerConnection): boolean =>
  USABLE_CONNECTION_STATUSES.includes(connection.status);

/** The last thing the broker refused, kept so a dead link can explain itself. */
export interface BrokerConnectionFailure {
  code: string;
  message: string;
  at: string | null;
}

export interface BrokerConnection {
  id: string;
  /** Uppercase broker code. Also the id used by every mutating route. */
  broker: string;
  authMode: BrokerAuthMode;
  status: BrokerConnectionStatus;
  /** Trader's own name for the account, e.g. 'My Exness live'. */
  label: string | null;
  maskedToken: string | null;
  maskedClientId: string | null;
  /** MT accounts report as `MT 61234567`, or the MetaApi account name. */
  brokerUserName: string | null;
  /** MT connections carry their platform here, e.g. ['mt5']. */
  scopes: string[];
  isDefault: boolean;
  /**
   * ALWAYS null for MetaApi (MT) connections — the MT password lives at
   * MetaApi and nothing expires. Null means "no expiry", never "expired".
   */
  expiresAt: string | null;
  lastConnectedAt: string | null;
  lastUsedAt: string | null;
  lastValidatedAt: string | null;
  lastError: BrokerConnectionFailure | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * The connect payload.
 *
 * The backend schema is `.strict()`: exactly these four keys, and every
 * credential VALUE must be a string. A numeric MT login is a 400 before it
 * ever reaches the broker, which is why the api layer coerces.
 *
 * `credentials` holds the trader's master trading password for the length
 * of one call. It is never stored, never cached, never logged.
 */
export interface ConnectBrokerRequest {
  broker: string;
  authMode?: BrokerAuthMode;
  label?: string;
  credentials: Record<string, string>;
}

export interface BrokerVerifyResult {
  broker: string;
  valid: boolean;
  status: BrokerConnectionStatus | null;
  expiresAt: string | null;
  /** Why the broker said no. Present only when `valid` is false. */
  reason: string | null;
}

export interface BrokerDisconnectResult {
  broker: string;
  status: BrokerConnectionStatus;
}

/**
 * The connected account's money, as the broker reports it.
 *
 * Kept as `Decimal` (string) like every other money field in the app, so a
 * balance can never be re-rounded on its way to a screen.
 */
export interface BrokerFunds {
  broker: string;
  availableCash: Decimal;
  utilizedMargin: Decimal;
  totalBalance: Decimal;
  openingBalance: Decimal;
  collateral: Decimal;
  withdrawableBalance: Decimal;
  realizedPnl: Decimal;
  unrealizedPnl: Decimal;
  exposureMargin: Decimal;
  spanMargin: Decimal;
  currency: string;
  /**
   * Whether the BROKER currently lets this account trade. A restricted
   * account answers every read normally and only fails at order time, so
   * this flag is the one chance to say so first. Unknown means allowed.
   */
  tradeAllowed: boolean;
}

/**
 * Why the broker catalogue is unusable — three genuinely different
 * situations that all end in "no brokers on screen" if they are not told
 * apart (see brokerStore for the sentences).
 *
 *  - `module_disabled`   the server has the whole broker module switched off
 *  - `access_denied`     this client is not entitled to the Broker Terminal
 *  - `not_allowlisted`   entitled, but an admin has enabled no brokers yet
 *  - `unavailable`       an ordinary failure; render the error, not a gate
 */
export type BrokerGate =
  | 'ok'
  | 'module_disabled'
  | 'access_denied'
  | 'not_allowlisted'
  | 'unavailable';

// ── The Broker Terminal: book and portfolio ──────────────────────────────
//
// The Broker Terminal's Trade and Portfolio tabs. Shapes
// are the broker-neutral contract every adapter emits server-side
// (backend/src/brokers/base/normalize.js) and our own order record
// (models/OrderSync.js toClientJSON).
//
// The broker sends its figures as NUMBERS; like BrokerFunds above they are
// carried as Decimal strings, so no figure is re-rounded on its way to a
// screen and the one formatter (utils/format) renders all of them.

/** How an order executes. SL / SL_M exist only on an Indian exchange. */
export type BrokerOrderType = 'MARKET' | 'LIMIT' | 'SL' | 'SL_M';
export type BrokerProductType = 'INTRADAY' | 'DELIVERY' | 'MARGIN' | 'MTF';
export type BrokerValidity = 'DAY' | 'IOC';
export type BrokerSide = 'BUY' | 'SELL';

/**
 * Our record of a broker order. Unknown statuses pass through as sent — a
 * status this build has never heard of is shown raw, never swallowed.
 */
export interface BrokerOrder {
  /** The broker's own id. */
  orderId: string | null;
  /** OURS — `PX-YYYYMMDD-XXXXXXXX`. Modify, cancel and audit are keyed by it. */
  clientOrderId: string | null;
  broker: string | null;
  symbol: string;
  exchange: string | null;
  side: string;
  qty: Decimal;
  filledQty: Decimal;
  pendingQty: Decimal;
  price: Decimal;
  triggerPrice: Decimal;
  averagePrice: Decimal;
  orderType: string;
  productType: string | null;
  validity: string | null;
  status: string;
  /** The broker's own words — where a rejection reason arrives. */
  statusMessage: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** A fill, from the broker's trade book (the History list). */
export interface BrokerTrade {
  tradeId: string | null;
  orderId: string | null;
  symbol: string;
  exchange: string | null;
  side: string;
  qty: Decimal;
  price: Decimal;
  value: Decimal;
  productType: string | null;
  tradedAt: string | null;
}

export interface BrokerPosition {
  symbol: string;
  exchange: string | null;
  /** BUY (long) | SELL (short) | FLAT. */
  side: string;
  qty: Decimal;
  averagePrice: Decimal;
  lastPrice: Decimal;
  pnl: Decimal;
  product: string | null;
  /**
   * The broker's instrument id — and on MT4/MT5 the POSITION's own id,
   * which a close must name: on a hedging account two EURUSD positions are
   * two different trades.
   */
  securityId: string | null;
}

export interface BrokerHolding {
  symbol: string;
  exchange: string | null;
  quantity: Decimal;
  averagePrice: Decimal;
  currentPrice: Decimal;
  investedValue: Decimal;
  currentValue: Decimal;
  pnl: Decimal;
  pnlPercent: number | null;
}

/**
 * Funds + positions + holdings in one read. It degrades rather than fails:
 * a section that errored comes back empty and is named in `errors`, so the
 * screen can say "partly loaded" instead of blanking what did arrive.
 */
export interface BrokerPortfolio {
  broker: string;
  funds: BrokerFunds | null;
  positions: BrokerPosition[];
  holdings: BrokerHolding[];
  totals: { positionsPnl: Decimal; holdingsPnl: Decimal; totalPnl: Decimal };
  errors: { code: string; message: string }[];
}

/**
 * The server's answer to place / modify / cancel / close — an ACK, not a
 * fill. BROKER_ACCEPTED means the broker's API took the request; the
 * exchange has not seen it yet.
 */
export interface BrokerOrderAck {
  broker: string | null;
  orderId: string | null;
  clientOrderId: string | null;
  status: string;
  message: string | null;
  /** The server replayed an earlier submission with the same key — nothing new was sent. */
  duplicate: boolean;
}

/**
 * A broker order as the server accepts it (brokers/validation/schemas.js
 * placeOrder — `.strict()`, so nothing else may appear). qty and prices go
 * as the strings typed: the schema coerces them, so the order leaves exactly
 * as the trader wrote it.
 */
export interface PlaceBrokerOrderRequest {
  broker?: string;
  clientOrderId: string;
  symbol: string;
  side: BrokerSide;
  qty: Decimal;
  orderType: BrokerOrderType;
  exchange?: string;
  productType?: BrokerProductType;
  validity?: BrokerValidity;
  price?: Decimal;
  triggerPrice?: Decimal;
}

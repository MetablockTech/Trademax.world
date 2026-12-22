import { ENDPOINTS } from '@/constants/env';
import type {
  Broker,
  BrokerAuthMode,
  BrokerCapabilities,
  BrokerConnection,
  BrokerConnectionFailure,
  BrokerConnectionStatus,
  BrokerDisconnectResult,
  BrokerFunds,
  BrokerHolding,
  BrokerOrder,
  BrokerOrderAck,
  BrokerPortfolio,
  BrokerPosition,
  BrokerTrade,
  BrokerVerifyResult,
  ConnectBrokerRequest,
  CredentialField,
  CredentialFieldType,
  PlaceBrokerOrderRequest,
} from '@/types/broker';
import type { Decimal } from '@/types/market';

import { del, get, patch, post } from './client';

/**
 * `/api/broker` — the broker catalogue and the trader's connections.
 *
 * ── WHY THIS MODULE IS SHAPED LIKE THIS ───────────────────────────────
 * 1. Every broker route answers the platform envelope AND THEN wraps its
 *    payload again under a named key: `{ success, data: { brokers } }`,
 *    `{ ..., data: { connection } }`. The client unwraps the outer
 *    envelope only, so the inner key is peeled here and no store or
 *    screen ever learns that it existed.
 *
 * 2. Connecting an MT4/MT5 account is not a normal request. MetaApi
 *    provisions an account, deploys it and logs into the broker INSIDE
 *    this one call — 30 to 90 seconds on a cold account. At the app's
 *    default 15s timeout the request aborts while the account is still
 *    coming up, and the backend may have already succeeded: a connected
 *    account sitting behind a failed-looking screen, which the trader
 *    then retries into the 20-per-15-minutes rate limit.
 *
 * 3. The MT password is a live trading credential. See `connect` for the
 *    one line that keeps it out of the logs.
 * ──────────────────────────────────────────────────────────────────────
 */

interface RawCredentialField {
  key?: string;
  label?: string;
  type?: string;
  required?: boolean;
  placeholder?: string | null;
  help?: string | null;
  options?: string[] | null;
  allowCustom?: boolean;
}

interface RawBroker {
  code?: string;
  name?: string;
  website?: string | null;
  description?: string | null;
  authModes?: string[] | null;
  markets?: string[] | null;
  capabilities?: Partial<Record<keyof BrokerCapabilities, boolean>> | null;
  credentialFields?: RawCredentialField[] | null;
}

interface RawBrokerConnection {
  id?: string;
  _id?: string;
  broker?: string;
  authMode?: string;
  status?: string;
  label?: string | null;
  maskedToken?: string | null;
  maskedClientId?: string | null;
  brokerUserName?: string | null;
  scopes?: string[] | null;
  isDefault?: boolean;
  expiresAt?: string | null;
  lastConnectedAt?: string | null;
  lastUsedAt?: string | null;
  lastValidatedAt?: string | null;
  lastError?: { code?: string; message?: string; at?: string | null } | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

interface RawVerifyResult {
  broker?: string;
  valid?: boolean;
  status?: string;
  expiresAt?: string | null;
  reason?: string | null;
}

interface RawDisconnectResult {
  broker?: string;
  status?: string;
}

interface RawFunds {
  availableCash?: number | string;
  utilizedMargin?: number | string;
  totalBalance?: number | string;
  openingBalance?: number | string;
  collateral?: number | string;
  withdrawableBalance?: number | string;
  realizedPnl?: number | string;
  unrealizedPnl?: number | string;
  exposureMargin?: number | string;
  spanMargin?: number | string;
  currency?: string;
  tradeAllowed?: boolean;
}

/**
 * MetaApi provisions, deploys and logs in inside the connect request.
 * The web client uses the same number for the same reason.
 */
const CONNECT_TIMEOUT_MS = 120_000;

/**
 * Redaction does NOT live here.
 *
 * This file used to pass `redact: ['data', 'credentials', 'password']` to the
 * request helper. Axios has no such option and the helper forwards its config
 * straight to axios, so the key was dropped on the floor: the MT password and
 * the signed-in bearer token both still reached the log on any timeout or
 * network failure, via `AxiosError.toJSON()`, which returns the whole request
 * config including headers and body.
 *
 * It is handled in utils/errors.ts instead — at the one place every request in
 * the app funnels through on its way to the logger. A per-call opt-in only
 * protects the callers who remember it, and this one only LOOKED like it did.
 */

const CREDENTIAL_FIELD_TYPES: readonly string[] = ['text', 'password', 'select'];

const CONNECTION_STATUSES: readonly string[] = [
  'PENDING',
  'ACTIVE',
  'EXPIRED',
  'INVALID',
  'REVOKED',
  'DISCONNECTED',
  'ERROR',
];

/**
 * An unrecognised input type degrades to a plain text box rather than to
 * nothing. A broker added server-side with a type this build has never
 * heard of stays connectable.
 */
const fieldType = (raw: string | undefined): CredentialFieldType =>
  CREDENTIAL_FIELD_TYPES.includes(raw ?? '') ? (raw as CredentialFieldType) : 'text';

const connectionStatus = (raw: string | undefined): BrokerConnectionStatus =>
  CONNECTION_STATUSES.includes(raw ?? '') ? (raw as BrokerConnectionStatus) : 'ERROR';

const authMode = (raw: string | undefined): BrokerAuthMode => (raw === 'OAUTH' ? 'OAUTH' : 'MANUAL');

/**
 * Money arrives from this endpoint as a JSON number, because the broker
 * adapters normalise it that way server-side. It is carried onwards as a
 * `Decimal` string like every other figure in the app, so that nothing
 * downstream can re-round a balance on its way to a screen.
 */
const money = (value: number | string | null | undefined): Decimal => String(value ?? 0);

/** Null unless the row carries a real code — the server sends null otherwise. */
const adaptConnectionFailure = (
  raw: { code?: string; message?: string; at?: string | null } | null | undefined,
): BrokerConnectionFailure | null =>
  raw?.code ? { code: raw.code, message: raw.message ?? '', at: raw.at ?? null } : null;

export const adaptCredentialField = (raw: RawCredentialField): CredentialField => ({
  key: raw.key ?? '',
  label: raw.label ?? raw.key ?? '',
  type: fieldType(raw.type),
  required: raw.required ?? false,
  placeholder: raw.placeholder ?? null,
  help: raw.help ?? null,
  options: raw.options ?? [],
  // The server's contract is "custom is allowed unless explicitly forbidden".
  // Defaulting the other way would strand every trader whose MT server is
  // not one of the dozen suggestions the catalogue happens to know.
  allowCustom: raw.allowCustom !== false,
});

export const adaptBroker = (raw: RawBroker): Broker => ({
  code: String(raw.code ?? '').toUpperCase(),
  name: raw.name ?? String(raw.code ?? ''),
  website: raw.website ?? null,
  description: raw.description ?? null,
  authModes: (raw.authModes ?? []).map(authMode),
  markets: raw.markets ?? [],
  capabilities: {
    placeOrder: raw.capabilities?.placeOrder ?? false,
    modifyOrder: raw.capabilities?.modifyOrder ?? false,
    cancelOrder: raw.capabilities?.cancelOrder ?? false,
    closePosition: raw.capabilities?.closePosition ?? false,
    protectiveStops: raw.capabilities?.protectiveStops ?? false,
    positions: raw.capabilities?.positions ?? false,
    holdings: raw.capabilities?.holdings ?? false,
    funds: raw.capabilities?.funds ?? false,
    orders: raw.capabilities?.orders ?? false,
    history: raw.capabilities?.history ?? false,
    quotes: raw.capabilities?.quotes ?? false,
    marketStatus: raw.capabilities?.marketStatus ?? false,
    orderStream: raw.capabilities?.orderStream ?? false,
    tickStream: raw.capabilities?.tickStream ?? false,
    oauth: raw.capabilities?.oauth ?? false,
  },
  credentialFields: (raw.credentialFields ?? []).map(adaptCredentialField),
});

export const adaptBrokerConnection = (raw: RawBrokerConnection): BrokerConnection => ({
  id: String(raw.id ?? raw._id ?? ''),
  broker: String(raw.broker ?? '').toUpperCase(),
  authMode: authMode(raw.authMode),
  status: connectionStatus(raw.status),
  label: raw.label ?? null,
  maskedToken: raw.maskedToken ?? null,
  maskedClientId: raw.maskedClientId ?? null,
  brokerUserName: raw.brokerUserName ?? null,
  scopes: raw.scopes ?? [],
  isDefault: raw.isDefault ?? false,
  expiresAt: raw.expiresAt ?? null,
  lastConnectedAt: raw.lastConnectedAt ?? null,
  lastUsedAt: raw.lastUsedAt ?? null,
  lastValidatedAt: raw.lastValidatedAt ?? null,
  lastError: adaptConnectionFailure(raw.lastError),
  createdAt: raw.createdAt ?? null,
  updatedAt: raw.updatedAt ?? null,
});

export const adaptBrokerFunds = (broker: string, raw: RawFunds): BrokerFunds => ({
  broker: broker.toUpperCase(),
  availableCash: money(raw.availableCash),
  utilizedMargin: money(raw.utilizedMargin),
  totalBalance: money(raw.totalBalance),
  openingBalance: money(raw.openingBalance),
  collateral: money(raw.collateral),
  withdrawableBalance: money(raw.withdrawableBalance),
  realizedPnl: money(raw.realizedPnl),
  unrealizedPnl: money(raw.unrealizedPnl),
  exposureMargin: money(raw.exposureMargin),
  spanMargin: money(raw.spanMargin),
  currency: String(raw.currency ?? 'USD').toUpperCase(),
  // Only an explicit false is a restriction; an absent flag is not one.
  tradeAllowed: raw.tradeAllowed !== false,
});

// ── The Broker Terminal: orders and portfolio ────────────────────────────

interface RawBrokerOrder {
  orderId?: string | number | null;
  clientOrderId?: string | null;
  broker?: string | null;
  symbol?: string;
  exchange?: string | null;
  side?: string;
  qty?: number | string;
  filledQty?: number | string;
  pendingQty?: number | string | null;
  price?: number | string;
  triggerPrice?: number | string;
  averagePrice?: number | string;
  orderType?: string;
  productType?: string | null;
  validity?: string | null;
  status?: string;
  statusMessage?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

interface RawBrokerTrade {
  tradeId?: string | number | null;
  orderId?: string | number | null;
  symbol?: string;
  exchange?: string | null;
  side?: string;
  qty?: number | string;
  price?: number | string;
  value?: number | string | null;
  productType?: string | null;
  tradedAt?: string | null;
}

interface RawBrokerPosition {
  symbol?: string;
  exchange?: string | null;
  side?: string;
  qty?: number | string;
  averagePrice?: number | string;
  lastPrice?: number | string;
  pnl?: number | string;
  product?: string | null;
  securityId?: string | number | null;
}

interface RawBrokerHolding {
  symbol?: string;
  exchange?: string | null;
  quantity?: number | string;
  averagePrice?: number | string;
  currentPrice?: number | string;
  investedValue?: number | string;
  currentValue?: number | string;
  pnl?: number | string;
  pnlPercent?: number | string | null;
}

interface RawBrokerPortfolio {
  broker?: string;
  funds?: RawFunds | null;
  positions?: RawBrokerPosition[] | null;
  holdings?: RawBrokerHolding[] | null;
  totals?: { positionsPnl?: number | string; holdingsPnl?: number | string; totalPnl?: number | string } | null;
  errors?: { code?: string; message?: string }[] | null;
}

interface RawOrderAck {
  broker?: string | null;
  orderId?: string | number | null;
  clientOrderId?: string | null;
  status?: string;
  message?: string | null;
  duplicate?: boolean;
}

/** An id the broker may send as a number — kept as the string it names. */
const idOrNull = (value: string | number | null | undefined): string | null =>
  value === null || value === undefined || value === '' ? null : String(value);

const upperOrNull = (value: string | null | undefined): string | null =>
  value ? String(value).toUpperCase() : null;

export const adaptBrokerOrder = (raw: RawBrokerOrder): BrokerOrder => {
  const qty = Number(raw.qty ?? 0);
  const filled = Number(raw.filledQty ?? 0);
  return {
    orderId: idOrNull(raw.orderId),
    clientOrderId: raw.clientOrderId ?? null,
    broker: upperOrNull(raw.broker),
    symbol: String(raw.symbol ?? '').toUpperCase(),
    exchange: upperOrNull(raw.exchange),
    side: String(raw.side ?? '').toUpperCase(),
    qty: money(raw.qty),
    filledQty: money(raw.filledQty),
    // Older records carry no pending figure; what is left is what is not filled.
    pendingQty:
      raw.pendingQty !== undefined && raw.pendingQty !== null
        ? money(raw.pendingQty)
        : String(Number.isFinite(qty - filled) ? Math.max(0, qty - filled) : 0),
    price: money(raw.price),
    triggerPrice: money(raw.triggerPrice),
    averagePrice: money(raw.averagePrice),
    orderType: String(raw.orderType ?? '').toUpperCase(),
    productType: upperOrNull(raw.productType),
    validity: upperOrNull(raw.validity),
    status: String(raw.status ?? '').toUpperCase(),
    statusMessage: raw.statusMessage ?? null,
    createdAt: raw.createdAt ?? null,
    updatedAt: raw.updatedAt ?? null,
  };
};

export const adaptBrokerTrade = (raw: RawBrokerTrade): BrokerTrade => ({
  tradeId: idOrNull(raw.tradeId),
  orderId: idOrNull(raw.orderId),
  symbol: String(raw.symbol ?? '').toUpperCase(),
  exchange: upperOrNull(raw.exchange),
  side: String(raw.side ?? '').toUpperCase(),
  qty: money(raw.qty),
  price: money(raw.price),
  value:
    raw.value !== undefined && raw.value !== null
      ? money(raw.value)
      : String(Number(raw.qty ?? 0) * Number(raw.price ?? 0)),
  productType: upperOrNull(raw.productType),
  tradedAt: raw.tradedAt ?? null,
});

export const adaptBrokerPosition = (raw: RawBrokerPosition): BrokerPosition => ({
  symbol: String(raw.symbol ?? '').toUpperCase(),
  exchange: upperOrNull(raw.exchange),
  side: String(raw.side ?? '').toUpperCase(),
  qty: money(raw.qty),
  averagePrice: money(raw.averagePrice),
  lastPrice: money(raw.lastPrice),
  pnl: money(raw.pnl),
  product: upperOrNull(raw.product),
  securityId: idOrNull(raw.securityId),
});

export const adaptBrokerHolding = (raw: RawBrokerHolding): BrokerHolding => {
  const pct = Number(raw.pnlPercent);
  return {
    symbol: String(raw.symbol ?? '').toUpperCase(),
    exchange: upperOrNull(raw.exchange),
    quantity: money(raw.quantity),
    averagePrice: money(raw.averagePrice),
    currentPrice: money(raw.currentPrice),
    investedValue: money(raw.investedValue),
    currentValue: money(raw.currentValue),
    pnl: money(raw.pnl),
    pnlPercent: raw.pnlPercent !== null && raw.pnlPercent !== undefined && Number.isFinite(pct) ? pct : null,
  };
};

export const adaptBrokerPortfolio = (raw: RawBrokerPortfolio): BrokerPortfolio => {
  const broker = String(raw.broker ?? '').toUpperCase();
  return {
    broker,
    // Absent funds are unknown, not zero — the funds card shows dashes.
    funds: raw.funds ? adaptBrokerFunds(broker, raw.funds) : null,
    positions: (raw.positions ?? []).map(adaptBrokerPosition),
    holdings: (raw.holdings ?? []).map(adaptBrokerHolding),
    totals: {
      positionsPnl: money(raw.totals?.positionsPnl),
      holdingsPnl: money(raw.totals?.holdingsPnl),
      totalPnl: money(raw.totals?.totalPnl),
    },
    errors: (raw.errors ?? []).map((e) => ({ code: e.code ?? '', message: e.message ?? '' })),
  };
};

export const adaptBrokerOrderAck = (raw: RawOrderAck | null | undefined): BrokerOrderAck => ({
  broker: upperOrNull(raw?.broker),
  orderId: idOrNull(raw?.orderId),
  clientOrderId: raw?.clientOrderId ?? null,
  status: String(raw?.status ?? '').toUpperCase(),
  message: raw?.message ?? null,
  duplicate: raw?.duplicate === true,
});

/**
 * What arrives on `user:broker`, told apart by `type`. Order events and
 * stream state tell the terminal to refetch; a streaming broker also pushes
 * positions and funds, which the portfolio applies directly. Anything else —
 * a type this build does not know, a malformed frame — is null and ignored.
 */
export type BrokerEvent =
  | { type: 'order'; order: BrokerOrder }
  | { type: 'positions'; broker: string | null; positions: BrokerPosition[] }
  | { type: 'funds'; broker: string | null; funds: BrokerFunds }
  | { type: 'stream'; broker: string | null; state: string; reason: string | null };

export const adaptBrokerEvent = (raw: unknown): BrokerEvent | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const broker = typeof r.broker === 'string' ? r.broker.toUpperCase() : null;
  switch (r.type) {
    case 'order':
      return r.order && typeof r.order === 'object'
        ? { type: 'order', order: adaptBrokerOrder(r.order as RawBrokerOrder) }
        : null;
    case 'positions':
      return Array.isArray(r.positions)
        ? { type: 'positions', broker, positions: (r.positions as RawBrokerPosition[]).map(adaptBrokerPosition) }
        : null;
    case 'funds':
      return r.funds && typeof r.funds === 'object'
        ? { type: 'funds', broker, funds: adaptBrokerFunds(broker ?? '', r.funds as RawFunds) }
        : null;
    case 'stream':
      return {
        type: 'stream',
        broker,
        state: String(r.state ?? '').toUpperCase(),
        reason: typeof r.reason === 'string' ? r.reason : null,
      };
    default:
      return null;
  }
};

/**
 * The place body — EXACTLY the keys schemas.placeOrder accepts (`.strict()`,
 * so a stray key is a hard 400). qty and prices go as the strings typed; the
 * schema coerces them, so the order leaves as the trader wrote it. Exchange,
 * product and validity are set by the caller only for an Indian broker, and
 * price / trigger only for the order types that use them.
 */
export const serialisePlaceBrokerOrder = (req: PlaceBrokerOrderRequest): Record<string, unknown> => {
  const body: Record<string, unknown> = {
    clientOrderId: req.clientOrderId,
    symbol: req.symbol.trim().toUpperCase(),
    side: req.side,
    qty: req.qty.trim(),
    orderType: req.orderType,
  };
  if (req.broker) body.broker = req.broker.toUpperCase();
  if (req.exchange) body.exchange = req.exchange;
  if (req.productType) body.productType = req.productType;
  if (req.validity) body.validity = req.validity;
  if (req.price !== undefined) body.price = req.price.trim();
  if (req.triggerPrice !== undefined) body.triggerPrice = req.triggerPrice.trim();
  return body;
};

/**
 * Builds the connect body.
 *
 * The backend schema is `.strict()`, so this deliberately emits EXACTLY
 * the four keys it accepts. A stray field — a broker `name` carried over
 * from the catalogue row, a `credentialFields` copy — is a hard 400, not a
 * silently ignored extra.
 *
 * Every credential value is coerced with String(): the schema is a record
 * of strings, and an MT login typed into a numeric keyboard and handed
 * over as a number fails validation before the broker is ever contacted.
 */
const serialiseConnect = (req: ConnectBrokerRequest): Record<string, unknown> => {
  const credentials: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.credentials)) {
    credentials[key] = String(value ?? '');
  }

  const body: Record<string, unknown> = {
    broker: req.broker.toUpperCase(),
    credentials,
  };
  if (req.authMode) body.authMode = req.authMode;
  const label = req.label?.trim();
  if (label) body.label = label;

  return body;
};

export const brokerApi = {
  /**
   * The brokers this client may connect.
   *
   * An empty array is a real answer, not a bug: an admin allowlist filters
   * this list per client, and an entitled trader with nothing enabled sees
   * zero rows. brokerStore is what turns that into a sentence.
   */
  async listBrokers(): Promise<Broker[]> {
    const body = await get<{ brokers?: RawBroker[] }>(
      ENDPOINTS.brokers,
      {},
      'broker.listBrokers',
    );
    return (body?.brokers ?? []).map(adaptBroker);
  },

  /** Connected accounts, default first, then most recently touched. */
  async listConnections(): Promise<BrokerConnection[]> {
    const body = await get<{ connections?: RawBrokerConnection[] }>(
      ENDPOINTS.brokerConnections,
      {},
      'broker.listConnections',
    );
    return (body?.connections ?? []).map(adaptBrokerConnection);
  },

  /**
   * Links a broker account.
   *
   * Two things here are load-bearing and neither is obvious:
   *
   * `timeout` — MetaApi does the whole provision/deploy/login dance inside
   * this request. At the default 15s the app gives up on a connect that is
   * still succeeding on the server.
   *
   * `redact` — axios keeps the outgoing body on `error.config.data`, and
   * `AxiosError.toJSON()` is exactly what `normaliseError` puts into
   * `debug` and hands to `logger.error` on the timeout and network paths.
   * Without this the most likely failure of all — a 120-second connect that
   * aborts — would print the trader's MT MASTER PASSWORD to the console.
   * Redacting `data` blanks the serialised body in that snapshot; the log
   * still carries the context, kind, message and URL.
   */
  async connect(req: ConnectBrokerRequest): Promise<BrokerConnection> {
    const body = await post<{ connection: RawBrokerConnection }>(
      ENDPOINTS.brokerConnections,
      serialiseConnect(req),
      { timeout: CONNECT_TIMEOUT_MS },
      'broker.connect',
    );
    return adaptBrokerConnection(body.connection);
  },

  /**
   * Unlinks a broker.
   *
   * No body: `del` drops one by construction, and this route wants none.
   * Note the server may promote a different connection to default straight
   * afterwards, so the caller refetches rather than assuming.
   */
  async disconnect(broker: string): Promise<BrokerDisconnectResult> {
    const raw = await del<RawDisconnectResult>(
      `${ENDPOINTS.brokerConnections}/${encodeURIComponent(broker.toUpperCase())}`,
      {},
      'broker.disconnect',
    );
    return {
      broker: String(raw?.broker ?? broker).toUpperCase(),
      status: connectionStatus(raw?.status ?? 'DISCONNECTED'),
    };
  },

  /**
   * Re-checks a stored credential against the broker.
   *
   * A `valid: false` answer is a SUCCESSFUL request — the call resolves and
   * the reason is in the payload. Only a transport or gate failure throws.
   */
  async verify(broker: string): Promise<BrokerVerifyResult> {
    const code = broker.toUpperCase();
    const raw = await post<RawVerifyResult>(
      `${ENDPOINTS.brokerConnections}/${encodeURIComponent(code)}/verify`,
      undefined,
      { timeout: CONNECT_TIMEOUT_MS },
      'broker.verify',
    );
    return {
      broker: String(raw?.broker ?? code).toUpperCase(),
      valid: raw?.valid ?? false,
      status: raw?.status ? connectionStatus(raw.status) : null,
      expiresAt: raw?.expiresAt ?? null,
      reason: raw?.reason ?? null,
    };
  },

  /** Makes this the account every unqualified broker call runs against. */
  async setDefault(broker: string): Promise<BrokerConnection> {
    const body = await patch<{ connection: RawBrokerConnection }>(
      `${ENDPOINTS.brokerConnections}/${encodeURIComponent(broker.toUpperCase())}/default`,
      undefined,
      {},
      'broker.setDefault',
    );
    return adaptBrokerConnection(body.connection);
  },

  /**
   * The connected account's balance and margin.
   *
   * `broker` is optional — omitted, the server answers for the default
   * connection, which is the whole point of `setDefault`.
   */
  async funds(broker?: string): Promise<BrokerFunds> {
    const body = await get<{ broker?: string; funds?: RawFunds }>(
      ENDPOINTS.brokerFunds,
      { params: broker ? { broker: broker.toUpperCase() } : {} },
      'broker.funds',
    );
    return adaptBrokerFunds(String(body?.broker ?? broker ?? ''), body?.funds ?? {});
  },

  /**
   * How many of these symbols the broker quotes — asked for ONE reason: does
   * this broker list the symbol at all, before the order ticket lets an
   * order be routed there. The web order form makes the same call.
   *
   * The adapters SKIP a symbol the account does not carry instead of failing
   * the batch, so zero rows means "not listed". A thrown request means "could
   * not tell", which the caller must not read as "not listed".
   *
   * `symbols` is `RELIANCE:NSE` for an Indian instrument and the bare symbol
   * otherwise — the server's exchange enum holds Indian venues only.
   */
  async quotedCount(broker: string, symbols: string): Promise<number> {
    const body = await get<{ quotes?: unknown[] }>(
      ENDPOINTS.brokerQuotes,
      { params: { broker: broker.toUpperCase(), symbols, mode: 'LTP' } },
      'broker.quotes',
    );
    return Array.isArray(body?.quotes) ? body.quotes.length : 0;
  },

  // ── The Broker Terminal (the web's Trade and Portfolio tabs) ───────────

  /**
   * The order book: `source: 'all'` merges the broker's live book with our
   * own records, as the web terminal asks. On an MT account a filled market
   * order leaves the live book the moment it fills, so the live book alone
   * would say "no orders" about a trade that is visibly open.
   */
  async orders(broker: string, opts: { force?: boolean } = {}): Promise<BrokerOrder[]> {
    const body = await get<{ orders?: RawBrokerOrder[] }>(
      ENDPOINTS.brokerOrders,
      { params: { broker: broker.toUpperCase(), source: 'all', limit: 50, ...(opts.force ? { force: true } : {}) } },
      'broker.orders',
    );
    return (body?.orders ?? []).map(adaptBrokerOrder);
  },

  /** Today's fills from the broker's trade book. */
  async trades(broker: string): Promise<BrokerTrade[]> {
    const body = await get<{ trades?: RawBrokerTrade[] }>(
      `${ENDPOINTS.brokerOrders}/history`,
      { params: { broker: broker.toUpperCase(), today: true } },
      'broker.trades',
    );
    return (body?.trades ?? []).map(adaptBrokerTrade);
  },

  /**
   * Places an order at the trader's own broker. The answer is an ACK, not a
   * fill. `clientOrderId` is the idempotency key: resending the same id after
   * a dropped response is the same order to the server, never a second one.
   */
  async placeOrder(req: PlaceBrokerOrderRequest): Promise<BrokerOrderAck> {
    const raw = await post<RawOrderAck>(ENDPOINTS.brokerOrders, serialisePlaceBrokerOrder(req), {}, 'broker.placeOrder');
    return adaptBrokerOrderAck(raw);
  },

  async cancelOrder(clientOrderId: string): Promise<BrokerOrderAck> {
    const raw = await del<RawOrderAck>(
      `${ENDPOINTS.brokerOrders}/${encodeURIComponent(clientOrderId)}`,
      {},
      'broker.cancelOrder',
    );
    return adaptBrokerOrderAck(raw);
  },

  /**
   * Funds + positions + holdings in one read. `force` skips the server's
   * short cache — only for a refresh the trader asked for; the polls must not,
   * or they spend the broker's rate limit re-reading what the cache holds.
   */
  async portfolio(broker: string, opts: { force?: boolean } = {}): Promise<BrokerPortfolio> {
    const raw = await get<RawBrokerPortfolio>(
      `${ENDPOINTS.brokerPortfolio}/summary`,
      { params: { broker: broker.toUpperCase(), ...(opts.force ? { force: true } : {}) } },
      'broker.portfolio',
    );
    return adaptBrokerPortfolio({ broker, ...(raw ?? {}) });
  },

  /** Positions alone — the fast lane between portfolio reads. */
  async positions(broker: string): Promise<BrokerPosition[]> {
    const body = await get<{ positions?: RawBrokerPosition[] }>(
      `${ENDPOINTS.brokerPortfolio}/positions`,
      { params: { broker: broker.toUpperCase() } },
      'broker.positions',
    );
    return (body?.positions ?? []).map(adaptBrokerPosition);
  },

  /**
   * Flatten an open position at market. Irreversible — the screen confirms
   * first. The broker's own position id goes in the path where it has one
   * (MT4/MT5); the symbol is the fallback for netting venues with none.
   */
  async closePosition(broker: string, position: BrokerPosition): Promise<BrokerOrderAck> {
    const target = position.securityId || position.symbol;
    const raw = await post<RawOrderAck>(
      `${ENDPOINTS.brokerPortfolio}/positions/${encodeURIComponent(target)}/close`,
      {
        broker: broker.toUpperCase(),
        symbol: position.symbol,
        ...(position.exchange ? { exchange: position.exchange } : {}),
      },
      {},
      'broker.closePosition',
    );
    return adaptBrokerOrderAck(raw);
  },

  /**
   * Ask the server to open the broker's live stream. Best effort by design:
   * a broker without one answers not-supported and the terminal polls.
   * Idempotent — "already running" is not an error.
   */
  async startStream(broker: string): Promise<void> {
    await post<unknown>(
      `${ENDPOINTS.brokerConnections}/${encodeURIComponent(broker.toUpperCase())}/stream`,
      undefined,
      {},
      'broker.startStream',
    );
  },
};

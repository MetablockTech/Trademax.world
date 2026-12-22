import type { Decimal } from './market';

/**
 * Typed WebSocket protocol.
 *
 * The server speaks a channel-oriented protocol:
 *   client -> { action: 'subscribe' | 'unsubscribe', channel }
 *   server -> { type: 'event', channel, data }
 *
 * Public channels need no auth; `user:*` channels require a valid token
 * on the connection query string.
 */
export type PublicChannel =
  | `ticker:${string}`
  | `candles:${string}:${string}`
  | `trades:${string}`
  | `orderbook:${string}`
  // An admin published or edited an announcement — re-read the pending list.
  | 'alerts:refresh';

export type PrivateChannel =
  | 'user:orders'
  | 'user:positions'
  | 'user:wallet'
  | 'user:notifications'
  // The Broker Terminal's one channel: order events and live-stream state,
  // told apart by `type` ('order' | 'stream'). Like the others it says
  // "something changed", and the terminal refetches.
  | 'user:broker'
  // Helpdesk: an admin's reply or status change on a ticket, and a new chat
  // message — what makes My Tickets and the Chat badge move without a refresh.
  | 'user:tickets'
  | 'user:chat'
  // The Main and Bonus Wallets moved — the wallet screens re-read on either.
  | 'user:subscription'
  | 'user:bonusWallet'
  // An alert fired, expired or was edited elsewhere — alert lists re-read.
  | 'user:alerts';

export type Channel = PublicChannel | PrivateChannel;

export const isPrivateChannel = (channel: string): channel is PrivateChannel =>
  channel.startsWith('user:');

export const tickerChannel = (symbol: string): PublicChannel =>
  `ticker:${symbol.toUpperCase()}`;

export const candlesChannel = (symbol: string, timeframe: string): PublicChannel =>
  `candles:${symbol.toUpperCase()}:${timeframe}`;

// ── Outbound ─────────────────────────────────────────────────────────
export interface ClientSubscribeMessage {
  action: 'subscribe' | 'unsubscribe';
  channel: Channel;
}

export interface ClientPingMessage {
  action: 'ping';
  ts: number;
}

export type ClientMessage = ClientSubscribeMessage | ClientPingMessage;

// ── Inbound ──────────────────────────────────────────────────────────
export interface ServerConnectedMessage {
  type: 'connected';
  authenticated: boolean;
}

export interface ServerAuthErrorMessage {
  type: 'auth_error';
  /** 'expired' means refresh-and-reconnect; 'invalid' means re-login. */
  reason: 'expired' | 'invalid';
}

export interface ServerSubscriptionAck {
  type: 'subscribed' | 'unsubscribed';
  channel: Channel;
}

export interface ServerErrorMessage {
  type: 'error';
  message: string;
}

export interface ServerEventMessage {
  type: 'event';
  channel: Channel;
  data: unknown;
}

export interface ServerPongMessage {
  type: 'pong';
  ts?: number;
}

export type ServerMessage =
  | ServerConnectedMessage
  | ServerAuthErrorMessage
  | ServerSubscriptionAck
  | ServerErrorMessage
  | ServerEventMessage
  | ServerPongMessage;

// ── Event payloads ───────────────────────────────────────────────────

/** `ticker:<symbol>` — the high-frequency price channel. */
export interface TickerEvent {
  lastPrice?: Decimal;
  bid?: Decimal;
  ask?: Decimal;
  change24h?: number;
  dayHigh?: Decimal;
  dayLow?: Decimal;
  volume24h?: Decimal;
  ts?: number;
  source?: string;
}

/** `candles:<symbol>:<tf>` — one bucket, appended or replaced in place. */
export interface CandleEvent {
  openTime: string | number;
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  volume?: Decimal;
}

/**
 * `user:orders` — a lifecycle notice. It carries enough to show a toast,
 * but the app still refetches to get the authoritative record (§23).
 */
export interface OrderEvent {
  event: 'CREATED' | 'UPDATED' | 'FILLED' | 'PARTIAL' | 'CANCELLED' | 'REJECTED';
  orderId?: string;
  symbol?: string;
  status?: string;
  filledQuantity?: Decimal;
  price?: Decimal;
  reason?: string;
}

/**
 * `user:positions` and `user:wallet` are INVALIDATION SIGNALS, not
 * snapshots — the server sends `{ event: 'UPDATED' }` and the client
 * refetches. This is deliberate: it makes it structurally impossible for
 * a dropped or truncated message to be read as "flat, zero P&L" (§12).
 */
export interface InvalidationEvent {
  event: 'UPDATED' | 'CREATED' | 'CLOSED';
  positionId?: string;
  symbol?: string;
}

export interface NotificationEvent {
  type: string;
  title?: string;
  message?: string;
  severity?: 'info' | 'warning' | 'critical';
  createdAt?: string;
}

export type ConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'offline';

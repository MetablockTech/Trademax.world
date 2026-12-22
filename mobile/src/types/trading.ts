import type {
  OrderDestination,
  OrderMode,
  OrderSide,
  OrderStatus,
  OrderType,
  PositionStatus,
} from '@/constants/trading';
import type { Decimal } from './market';

export interface Order {
  id: string;
  accountId: string;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  status: OrderStatus;
  quantity: Decimal;
  filledQuantity: Decimal;
  /** The price the trader asked for. Null for market orders. */
  price: Decimal | null;
  stopPrice: Decimal | null;
  averageFillPrice: Decimal | null;
  stopLoss: Decimal | null;
  takeProfit: Decimal | null;
  leverage: number | null;
  createdAt: string;
  updatedAt: string;
  rejectReason?: string | null;
  /** Why the system cancelled a pending order, as opposed to the user. */
  cancelReason?: string | null;
  /** Placed by the dealing desk for the trader (e.g. a phone order). */
  placedByDesk?: boolean;
}

export interface Position {
  id: string;
  accountId: string;
  symbol: string;
  side: OrderSide;
  status: PositionStatus;
  /** Remaining open size. Zero once fully closed. */
  quantity: Decimal;
  closedQuantity: Decimal;
  entryPrice: Decimal;
  /** Mark price as of the last authoritative sync. */
  currentPrice: Decimal | null;
  stopLoss: Decimal | null;
  takeProfit: Decimal | null;
  leverage: number;
  /** Margin the BACKEND locked for this position. Never recomputed here. */
  margin: Decimal;
  /** Server-computed floating P&L. See `derivedPnl` for the live estimate. */
  unrealizedPnl: Decimal;
  realizedPnl: Decimal;
  commission: Decimal;
  swap: Decimal;
  openedAt: string;
  closedAt?: string | null;
  closeReason?: string | null;
  /** A dealing-desk order opened or added to this position. */
  placedByDesk?: boolean;

  /* ── Broker (A-book) rows ───────────────────────────────────────────
   * A position held at the trader's OWN brokerage, merged into this list
   * only when the caller asks (`?includeBroker=true`).
   *
   * These are a different animal and the differences are expensive:
   *
   *   • `unrealizedPnl` is the BROKER'S figure, already in that account's
   *     currency and contract size. An MT lot is 100,000 units, not 1, so
   *     re-deriving it as (mark − entry) × quantity understates it by
   *     exactly that multiplier. Nothing may recompute it.
   *   • there is no `margin` and no `accountId` — the money is not here,
   *     so these rows must never reach account equity or used margin.
   *   • `id` is the synthetic `broker:CODE:EXCHANGE:SYMBOL`, which the
   *     close path parses back positionally to route to the right broker.
   */
  isBroker?: boolean;
  /** The broker's registry code. Present only on broker rows. */
  broker?: string | null;
  /** The venue the broker reported, e.g. 'NSE'. Broker rows only. */
  exchange?: string | null;
}

/**
 * A closed trade as shown in History. Separate from `Position` because the
 * fields a trader reconciles against a statement (exit price, realised P&L,
 * costs) are only meaningful once the position is settled.
 */
export interface Trade {
  id: string;
  symbol: string;
  side: OrderSide;
  quantity: Decimal;
  entryPrice: Decimal;
  exitPrice: Decimal;
  realizedPnl: Decimal;
  commission: Decimal;
  swap: Decimal;
  openedAt: string;
  closedAt: string;
  closeReason?: string | null;
  /** A dealing-desk order opened or added to this trade. */
  placedByDesk?: boolean;
  /**
   * The desk reversed this trade's profit (prohibited trading under the
   * broker's terms): `amount` left the wallet; the brokerage stays charged.
   */
  profitReversal?: { amount: string; currency: string; reason: string } | null;
}

/**
 * The order request body.
 *
 * `price` and `stopPrice` are Decimal STRINGS carried verbatim from the
 * input field to the wire. They are never parsed, rounded, or replaced
 * with a market price on the way (§7) — if the trader types 122500, the
 * request body contains exactly "122500".
 */
export interface PlaceOrderRequest {
  accountId: string;
  symbol: string;
  side: OrderSide;
  orderMode: OrderMode;
  quantity: Decimal;
  price?: Decimal;
  stopPrice?: Decimal;
  stopLoss?: Decimal;
  takeProfit?: Decimal;
  leverage?: number;
  /**
   * Where the order executes.
   *
   * ── ABSENT MEANS THE PLATFORM, AND THAT IS THE SAFE DEFAULT ─────────
   * The server reads this and routes on it. With no `destination` the
   * order stays on the platform engine, even for a trader who HAS a usable
   * broker connection — marketClassifier says so in as many words:
   * "an order the user didn't route to their broker stays internal".
   *
   * That default exists because connecting a broker is not standing
   * consent to send every eligible order to a real, funded account at a
   * real exchange. It has to be chosen, per order.
   *
   * `'BROKER'` is refused rather than downgraded when no usable connection
   * covers the instrument's market — a trader who picked their broker and
   * silently got a platform position is the same bug in reverse.
   * ────────────────────────────────────────────────────────────────────
   */
  destination?: OrderDestination;
  /**
   * Which broker, when `destination` is 'BROKER'. Absent lets the server
   * pick the user's default connection for that market.
   */
  broker?: string;
  /** Guards against a double-submit creating two positions. */
  idempotencyKey: string;
}

export interface ModifyOrderRequest {
  price?: Decimal;
  stopPrice?: Decimal;
  quantity?: Decimal;
  stopLoss?: Decimal;
  takeProfit?: Decimal;
}

export interface ModifyPositionRequest {
  stopLoss?: Decimal | null;
  takeProfit?: Decimal | null;
}

export interface ClosePositionRequest {
  /** Omit to close the whole position. */
  quantity?: Decimal;
}

/**
 * Account state. Every one of these is produced by the backend — the app
 * displays them and never derives its own (§11, §23). `floatingPnl` is the
 * authoritative figure; the UI may show a faster local ESTIMATE alongside
 * it, clearly marked as such.
 */
export interface TradingAccount {
  id: string;
  accountNumber: string;
  accountType: string;
  baseCurrency: string;
  leverage: number;
  isActive: boolean;
  isTradingEnabled: boolean;
  nickname?: string | null;
  /**
   * Set when the account is over its plan's limit: trading pauses, but the
   * money can still be withdrawn and the last three months viewed.
   */
  planSuspendedAt?: string | null;
}

/**
 * An account TIER, as the admin configured it.
 *
 * `TradingAccount.accountType` is this plan's `code` — the app used to print
 * that code straight to the screen, so a trader saw "STANDARD" where the web
 * client showed whatever the admin had named it, along with the badge, the fee
 * line and the support/instruments/access wording. All of that is editable
 * without a deploy and none of it reached the app.
 *
 * NOT the same thing as `Plan` in types/account.ts, which is the SUBSCRIPTION
 * a user buys. Two different products, two different admin screens; the names
 * collide only because both are "plans" in English.
 */
export interface AccountPlan {
  /** Matches TradingAccount.accountType. */
  code: string;
  name: string;
  description: string | null;
  /** Human-readable fee summary, written by the admin. */
  feeDisplay: string | null;
  supportLabel: string | null;
  instrumentsLabel: string | null;
  accessLabel: string | null;
  badge: string | null;
  minDeposit: number | null;
  /** null means unlimited, not unknown — the admin sets it that way. */
  maxLeverage: number | null;
  isPopular: boolean;
  isRecommended: boolean;
  sortOrder: number;
}

export interface AccountBalance {
  accountId: string;
  currency: string;
  /** Ledger balance — settled cash, excludes floating P&L. */
  balance: Decimal;
  /** balance + floatingPnl, as computed by the server. */
  equity: Decimal;
  /** Margin blocked by open positions and working orders. */
  usedMargin: Decimal;
  freeMargin: Decimal;
  /** equity / usedMargin * 100. Null when no margin is in use. */
  marginLevel: number | null;
  floatingPnl: Decimal;
  /** When the server produced these figures. */
  asOf: number;
}

export interface MarginEstimate {
  symbol: string;
  quantity: Decimal;
  leverage: number;
  requiredMargin: Decimal;
  currency: string;
  /** Free margin remaining if this order were accepted. */
  freeMarginAfter: Decimal | null;
  sufficient: boolean;
}

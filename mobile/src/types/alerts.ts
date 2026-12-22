import type { Decimal } from './market';
import type { AlertCondition, IntervalId, TriggerId } from '@/utils/alertSpec';

/**
 * An alert on one instrument — TradingView style.
 *
 * `conditions` (all must hold at once) on an `interval`, fired per `trigger`
 * until `expiresAt`, delivered on `channels`. The server fills `conditions`
 * even for alerts created before they existed, and `summary` is them in
 * words, so the app never needs to know there were two shapes.
 *
 * `direction` / `targetPrice` are the original shape: still present for a
 * single price-vs-value alert, null otherwise.
 */
export type AlertDirection = 'ABOVE' | 'BELOW';
export type AlertStatus = 'ACTIVE' | 'TRIGGERED' | 'EXPIRED' | 'PAUSED';

export interface AlertChannels {
  /** Bell notification + push to this app. */
  app: boolean;
  /** On-screen popup in the web app. */
  toast: boolean;
  email: boolean;
}

export interface PriceAlert {
  id: string;
  symbol: string;
  direction: AlertDirection | null;
  targetPrice: Decimal | null;
  note: string | null;
  /** A repeatable alert re-arms after firing; a one-shot deactivates itself. */
  repeatable: boolean;
  isActive: boolean;
  /** Null until it has fired at least once. */
  triggeredAt: string | null;
  triggeredPrice: string | null;
  triggerCount: number;
  createdAt: string;

  conditions: AlertCondition[];
  interval: IntervalId;
  trigger: TriggerId;
  /** Null = open-ended. */
  expiresAt: string | null;
  /** The user's own notification text, or null for the default. */
  message: string | null;
  channels: AlertChannels;
  summary: string;
  status: AlertStatus;
}

/** The original create body — still accepted, kept for older callers. */
export interface CreateAlertRequest {
  symbol: string;
  direction: AlertDirection;
  /** A Decimal string, carried verbatim from the input field. */
  targetPrice: string;
  note?: string;
  repeatable?: boolean;
}

/**
 * The create / update body for a TradingView-style alert. Numbers may be
 * strings as typed; the server parses and validates them.
 */
export interface AlertRuleRequest {
  symbol: string;
  conditions: Record<string, unknown>[];
  interval: IntervalId;
  trigger: TriggerId;
  /** ISO date, null for open-ended, omitted for the default (a month). */
  expiresAt?: string | null;
  message?: string;
  channels: AlertChannels;
}

/**
 * A named list of instruments.
 *
 * The server models watchlists as rows with their own items, not as a flat
 * array of symbols on the user. Each list arrives with its items, pinned
 * first and then in the trader's order (the server sorts them).
 */
export interface Watchlist {
  id: string;
  name: string;
  /** The list's mark, chosen on the web or here ("" for none). */
  emoji: string;
  /** A colour tag as a hex string ("" for none). */
  color: string;
  items: WatchlistItem[];
  itemCount: number;
  isDefault: boolean;
  createdAt: string | null;
}

export interface WatchlistItem {
  id: string;
  symbol: string;
  pinned: boolean;
}

/**
 * An announcement an admin publishes (Admin → Global Alerts) — the web's
 * GlobalAlertPopup. Server-sorted Critical → Warning → Info. The message is
 * the admin's HTML (drawn by HtmlContent, which renders an allow-list only).
 */
export interface GlobalAlert {
  id: string;
  title: string;
  message: string;
  priority: 'CRITICAL' | 'WARNING' | 'INFO';
  /** Shown again on the next session even once acknowledged. */
  repeatDisplay: boolean;
}

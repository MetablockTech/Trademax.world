import { ORDER_MODE, ORDER_SIDE, type OrderMode, type OrderSide } from '@/constants/trading';
import type { AccountBalance } from '@/types/trading';
import type { Instrument, MarketStatus, Quote } from '@/types/market';
import { isMultipleOf, isPositiveDecimal, isValidDecimal, toNumber, toNumberOrNull } from '@/utils/decimal';
import { canTrade } from '@/utils/marketStatus';

/**
 * Pre-flight validation for the order ticket (spec 7).
 *
 * ── WHAT THIS IS FOR, AND WHAT IT IS NOT ──────────────────────────────
 * These checks exist to give the trader an immediate, specific answer
 * before a round trip — "volume must be a multiple of 0.01" beats a
 * rejection three seconds later.
 *
 * They are NOT the risk system. The backend re-validates everything and
 * its answer is final (spec 16, 23). Nothing here can approve an order
 * the server would refuse, and nothing here ever ADJUSTS the trader's
 * input to make it pass — an invalid price is reported, never silently
 * corrected.
 * ──────────────────────────────────────────────────────────────────────
 */

export interface TicketInput {
  instrument: Instrument;
  quote: Quote | null;
  marketStatus: MarketStatus;
  side: OrderSide;
  orderMode: OrderMode;
  volume: string;
  price: string;
  stopLoss: string;
  takeProfit: string;
  leverage: number;
  balance: AccountBalance | null;
}

export type FieldName = 'volume' | 'price' | 'stopLoss' | 'takeProfit' | 'market' | 'margin';

export interface ValidationIssue {
  field: FieldName;
  message: string;
  /** Blocking issues disable submission; warnings only inform. */
  severity: 'error' | 'warning';
}

export interface ValidationResult {
  issues: ValidationIssue[];
  errors: Partial<Record<FieldName, string>>;
  warnings: Partial<Record<FieldName, string>>;
  canSubmit: boolean;
}

const issue = (
  field: FieldName,
  message: string,
  severity: ValidationIssue['severity'] = 'error',
): ValidationIssue => ({ field, message, severity });

/**
 * Estimated margin for the order.
 *
 * DISPLAY ONLY. The real figure depends on the instrument's contract
 * size, the account's margin mode, hedging rules, and any tiered leverage
 * the server applies. This gives the trader an order-of-magnitude read
 * before they commit; the server's number is the one that gets locked.
 */
export const estimateMargin = (
  instrument: Instrument,
  volume: string,
  price: string | null,
  leverage: number,
): number | null => {
  const qty = toNumberOrNull(volume);
  const px = toNumberOrNull(price);
  if (qty === null || px === null || qty <= 0 || px <= 0) return null;
  const effectiveLeverage = leverage > 0 ? leverage : 1;
  return (qty * px) / effectiveLeverage;
};

/**
 * Potential P&L if price reaches the stop loss / take profit.
 *
 * Shown so a trader can see the risk-reward of the ticket they are about
 * to send, without doing the arithmetic on a phone during a fast market.
 */
export const projectedOutcome = (params: {
  side: OrderSide;
  entry: string | null;
  target: string;
  volume: string;
}): number | null => {
  const entry = toNumberOrNull(params.entry);
  const target = toNumberOrNull(params.target);
  const qty = toNumberOrNull(params.volume);
  if (entry === null || target === null || qty === null || qty <= 0) return null;
  const delta = params.side === ORDER_SIDE.BUY ? target - entry : entry - target;
  return delta * qty;
};

/** The price this order would fill at right now, for estimates and preview. */
export const referencePrice = (
  side: OrderSide,
  orderMode: OrderMode,
  quote: Quote | null,
  limitPrice: string,
): string | null => {
  if (orderMode === ORDER_MODE.LIMIT && isValidDecimal(limitPrice)) return limitPrice;
  // A buy lifts the ask, a sell hits the bid.
  const price = side === ORDER_SIDE.BUY ? (quote?.ask ?? quote?.last) : (quote?.bid ?? quote?.last);
  return price ?? null;
};

export const validateTicket = (input: TicketInput): ValidationResult => {
  const issues: ValidationIssue[] = [];
  const { instrument, quote, marketStatus, side, orderMode, volume, price } = input;

  // ── Instrument availability ─────────────────────────────────────
  if (!instrument.isActive) {
    issues.push(issue('market', 'This instrument is no longer available for trading.'));
  } else if (!instrument.tradingEnabled) {
    issues.push(issue('market', 'Trading is currently suspended for this instrument.'));
  } else if (!canTrade(marketStatus)) {
    if (marketStatus === 'closed') {
      issues.push(issue('market', 'The market for this instrument is closed.'));
    } else if (marketStatus === 'unknown') {
      // Not a hard block: a quiet feed on an otherwise tradable instrument
      // should not stop a trader from closing risk.
      issues.push(issue('market', 'Live prices are unavailable. Prices shown may be out of date.', 'warning'));
    }
  }

  // ── Volume ──────────────────────────────────────────────────────
  if (!isPositiveDecimal(volume)) {
    issues.push(issue('volume', 'Enter a volume greater than zero.'));
  } else {
    const qty = toNumber(volume);
    const min = toNumber(instrument.minOrderSize);
    const max = toNumber(instrument.maxOrderSize);

    if (min > 0 && qty < min) {
      issues.push(issue('volume', `Minimum volume is ${instrument.minOrderSize}.`));
    } else if (max > 0 && qty > max) {
      issues.push(issue('volume', `Maximum volume is ${instrument.maxOrderSize}.`));
    } else if (!isMultipleOf(volume, instrument.lotSize)) {
      issues.push(issue('volume', `Volume must be a multiple of ${instrument.lotSize}.`));
    }
  }

  // ── Price ───────────────────────────────────────────────────────
  if (orderMode === ORDER_MODE.LIMIT) {
    if (!isPositiveDecimal(price)) {
      issues.push(issue('price', 'Enter a price greater than zero.'));
    } else if (!isMultipleOf(price, instrument.tickSize)) {
      // Reported, never rounded — silently snapping the price to a tick
      // would be exactly the repricing the spec forbids.
      issues.push(issue('price', `Price must be a multiple of ${instrument.tickSize}.`, 'warning'));
    }
  }

  const entry = referencePrice(side, orderMode, quote, price);
  const entryNum = toNumberOrNull(entry);

  // ── Protective levels ───────────────────────────────────────────
  // A stop on the wrong side of entry would trigger the instant it is
  // accepted, closing the position at once.
  if (input.stopLoss !== '') {
    if (!isPositiveDecimal(input.stopLoss)) {
      issues.push(issue('stopLoss', 'Stop loss must be a positive price.'));
    } else if (entryNum !== null) {
      const sl = toNumber(input.stopLoss);
      if (side === ORDER_SIDE.BUY && sl >= entryNum) {
        issues.push(issue('stopLoss', 'For a buy, stop loss must be below the entry price.'));
      }
      if (side === ORDER_SIDE.SELL && sl <= entryNum) {
        issues.push(issue('stopLoss', 'For a sell, stop loss must be above the entry price.'));
      }
    }
  }

  if (input.takeProfit !== '') {
    if (!isPositiveDecimal(input.takeProfit)) {
      issues.push(issue('takeProfit', 'Take profit must be a positive price.'));
    } else if (entryNum !== null) {
      const tp = toNumber(input.takeProfit);
      if (side === ORDER_SIDE.BUY && tp <= entryNum) {
        issues.push(issue('takeProfit', 'For a buy, take profit must be above the entry price.'));
      }
      if (side === ORDER_SIDE.SELL && tp >= entryNum) {
        issues.push(issue('takeProfit', 'For a sell, take profit must be below the entry price.'));
      }
    }
  }

  // ── Margin ──────────────────────────────────────────────────────
  const required = estimateMargin(instrument, volume, entry, input.leverage);
  if (required !== null && input.balance) {
    const free = toNumber(input.balance.freeMargin);
    if (required > free) {
      // A WARNING, not a block. The estimate ignores contract size and
      // netting against an opposing position, so it can overstate the
      // requirement — and refusing to submit on a client guess would stop
      // a legitimate order. The server decides.
      issues.push(
        issue(
          'margin',
          'Estimated margin exceeds your free margin. The order may be declined — contact your Manager to add funds.',
          'warning',
        ),
      );
    }
  }

  const errors: Partial<Record<FieldName, string>> = {};
  const warnings: Partial<Record<FieldName, string>> = {};
  for (const item of issues) {
    if (item.severity === 'error') {
      if (!errors[item.field]) errors[item.field] = item.message;
    } else if (!warnings[item.field]) {
      warnings[item.field] = item.message;
    }
  }

  return {
    issues,
    errors,
    warnings,
    canSubmit: Object.keys(errors).length === 0,
  };
};

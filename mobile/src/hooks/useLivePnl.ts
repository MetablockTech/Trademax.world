import { useMemo } from 'react';

import type { Position } from '@/types/trading';
import { estimatePnl, pnlPercent, toNumber, toNumberOrNull } from '@/utils/decimal';

import { useQuote } from './useQuote';

/**
 * Floating P&L for a position, moving with the tick.
 *
 * ── WHAT THIS IS, AND WHAT IT IS NOT ──────────────────────────────────
 * The AUTHORITATIVE floating P&L is `position.unrealizedPnl`, computed by
 * the server's risk engine using its own marks, contract sizes and FX
 * conversion. That is the number margin is calculated against and the
 * number a trader is actually credited.
 *
 * Between server updates, a position's P&L would otherwise sit frozen
 * while the price visibly moves. So this hook produces a local ESTIMATE
 * from the live mid-price, which is what the row animates.
 *
 * The estimate is returned ALONGSIDE the server figure, never in place of
 * it, with `isEstimate` set whenever the two differ materially. The UI
 * marks it. Nothing in the app makes a decision on the estimate — margin,
 * risk and close prices all read the server value (spec 16, 23).
 * ──────────────────────────────────────────────────────────────────────
 */
export interface LivePnl {
  /** The figure to display — estimate when live, server value otherwise. */
  value: number;
  /** P&L as a percentage of committed margin. */
  percent: number | null;
  /** The server's last authoritative figure. */
  serverValue: number;
  /** Mark used for the estimate, or null when no live price is available. */
  markPrice: string | null;
  isEstimate: boolean;
}

/** Beyond this the estimate is flagged so a divergence is never silent. */
const MATERIAL_DIVERGENCE = 0.01;

export const useLivePnl = (position: Position): LivePnl => {
  const quote = useQuote(position.symbol);

  return useMemo(() => {
    const serverValue = toNumber(position.unrealizedPnl);

    // ── A BROKER ROW'S P&L IS NEVER RE-DERIVED ──────────────────────
    // It arrives already computed by the broker, in that account's own
    // currency and contract size. An MT lot is 100,000 units, not 1, so
    // `(mark − entry) × quantity` understates it by exactly that
    // multiplier — a $4,000 move would show as four cents.
    //
    // There is no local mark to improve on either: the quote store holds
    // this platform's prices, and the broker filled at its own.
    if (position.isBroker) {
      return {
        value: serverValue,
        percent: null, // no margin figure — the money is not held here
        serverValue,
        markPrice: position.currentPrice,
        isEstimate: false,
      };
    }

    // ── WHICH PRICE THIS MARKS AT ────────────────────────────────────
    // The LAST traded price, which is what the engine marks at:
    //
    //     riskService.js:49   const markPrice = inst?.lastPrice || p.entryPrice;
    //
    // That figure is the account's unrealizedPnl, its equity, its margin
    // level and the level a stop-out fires on. The web client marks the
    // same way.
    //
    // This used to mark a long at the bid and a short at the ask, on the
    // reasoning that a position closes at the price working against the
    // trader. That reasoning is sound about FILLS — the matching engine
    // does apply a half-spread per side — but floating P&L is not a fill.
    // Marking it that way produced a number that matched nothing: not the
    // server's, not the web's, and not the Floating P&L in the account
    // block on the same screen, which sums the SERVER figures
    // (useAccountBalance). Rows that disagree with the total printed above
    // them is the bug a trader actually sees.
    // ──────────────────────────────────────────────────────────────────
    const mark = quote?.last ?? position.currentPrice ?? null;

    if (mark === null || toNumberOrNull(mark) === null) {
      return {
        value: serverValue,
        percent: pnlPercent(serverValue, position.margin),
        serverValue,
        markPrice: position.currentPrice,
        isEstimate: false,
      };
    }

    const estimate = estimatePnl({
      side: position.side,
      quantity: position.quantity,
      entryPrice: position.entryPrice,
      currentPrice: mark,
    });

    return {
      value: estimate,
      percent: pnlPercent(estimate, position.margin),
      serverValue,
      markPrice: mark,
      isEstimate: Math.abs(estimate - serverValue) > MATERIAL_DIVERGENCE,
    };
  }, [
    position.unrealizedPnl,
    position.side,
    position.quantity,
    position.entryPrice,
    position.margin,
    position.currentPrice,
    quote?.last,
  ]);
};

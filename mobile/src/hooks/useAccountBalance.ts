import { useMemo } from 'react';

import { useAccountStore } from '@/store/accountStore';
import { usePositionsStore } from '@/store/positionsStore';
import type { AccountBalance } from '@/types/trading';
import { toNumber } from '@/utils/decimal';

/**
 * The selected account's money, with live floating P&L folded in.
 *
 * Equity used to come from `GET /api/user/dashboard`. That endpoint answers a
 * DIFFERENT question: it aggregates every live account into one figure and
 * skips any position whose quote currency differs from the wallet's, so an
 * INR account holding a USD-quoted BTCUSD position got equity 0 and floating
 * 0 — while the position list two inches below correctly showed -0.79. From
 * that zero, free margin came out as -0.15 and margin level as 0.00%: four
 * wrong figures from one borrowed number.
 *
 * So the two halves now come from the two places that actually know them:
 * settled cash from the account's own wallets, floating P&L from the
 * account's own open positions. Both are still the server's numbers — the
 * position P&L is marked server-side — we simply stopped asking a portfolio
 * endpoint a per-account question.
 *
 * Deriving at read time rather than storing it also means the header can
 * never disagree with the list under it: they are now the same sum.
 */
export const useAccountBalance = (): AccountBalance | null => {
  const balance = useAccountStore((s) => s.balance);
  const accountId = useAccountStore((s) => s.selectedId);
  const positions = usePositionsStore((s) => s.positions);
  const positionsAccountId = usePositionsStore((s) => s.accountId);

  return useMemo(() => {
    if (!balance) return null;

    // Only fold in positions we know belong to THIS account. Mid-switch the
    // store still holds the previous account's rows, and adding those would
    // move the equity of an account they have nothing to do with.
    const applicable = positionsAccountId === accountId;
    const floating = applicable
      ? positions
        // ── BROKER ROWS ARE NOT THIS ACCOUNT'S MONEY ──────────────────
        // A broker position is held at the trader's own brokerage. Its
        // P&L is in that account's currency, its margin is locked there,
        // and none of it is in this platform's wallet.
        //
        // Folding it into equity would not merely be a cosmetic error: it
        // would move free margin and the margin LEVEL, and the margin
        // level is what a stop-out fires on. A trader could be liquidated
        // here, or spared here, on the strength of money sitting at a
        // different broker.
        .filter((p) => !p.isBroker)
        .reduce((sum, p) => sum + toNumber(p.unrealizedPnl), 0)
      : 0;

    const cash = toNumber(balance.balance);
    const used = toNumber(balance.usedMargin);
    const equity = cash + floating;

    return {
      ...balance,
      equity: equity.toFixed(2),
      freeMargin: (equity - used).toFixed(2),
      // No margin in use is not a 0% margin level — it is the absence of one.
      marginLevel: used > 0 ? (equity / used) * 100 : null,
      floatingPnl: floating.toFixed(2),
    };
  }, [balance, positions, positionsAccountId, accountId]);
};

import { useCallback, useState } from 'react';

import { type OrderSide } from '@/constants/trading';
import { selectLeverage, useAccountStore } from '@/store/accountStore';
import { useOrdersStore } from '@/store/ordersStore';
import { usePositionsStore } from '@/store/positionsStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useToastStore } from '@/store/toastStore';
import type { Instrument } from '@/types/market';

import { isNormalisedError, orderErrorMessage } from '@/utils/errors';
import { uniqueId } from '@/utils/scheduling';
import { describeOrder } from '@/utils/orderMessage';
import { buildQuickOrder, type QuickTradeOptions } from '@/utils/quickOrder';

/**
 * One-tap market orders, straight from a BUY / SELL button.
 *
 * No ticket, no confirmation sheet. The price a trader is looking at when
 * they reach for BUY is the reason they are buying, and every screen in
 * between is time that price has to move.
 *
 * Three things make that defensible rather than reckless, and all three are
 * load-bearing:
 *
 *  - The size is `defaultVolume`, which the trader set in Settings. It is
 *    never guessed from the balance or the instrument.
 *  - It is MARKET only. A one-tap limit order would need a price, and a price
 *    needs a field, and a field needs the ticket — so the ticket is still
 *    where pending orders, stops and targets are set (long-press).
 *  - The result is always stated. `place` returns what the server actually
 *    said and the toast repeats it, including a rejection and its reason, so
 *    a tap that achieved nothing cannot look like one that worked.
 */

export const useQuickTrade = (): {
  /** True while an order from this hook is in flight. */
  busy: boolean;
  trade: (instrument: Instrument, side: OrderSide, options?: QuickTradeOptions) => Promise<void>;
} => {
  const place = useOrdersStore((s) => s.place);
  const refetchPositions = usePositionsStore((s) => s.fetch);
  const accountId = useAccountStore((s) => s.selectedId);
  const accountLeverage = useAccountStore(selectLeverage);
  const defaultVolume = useSettingsStore((s) => s.defaultVolume);
  const show = useToastStore((s) => s.show);

  // Local rather than the store's `submitting`, so a quick trade fired from a
  // chart does not grey out an order ticket someone else has open.
  const [busy, setBusy] = useState(false);

  const trade = useCallback(
    async (instrument: Instrument, side: OrderSide, options: QuickTradeOptions = {}): Promise<void> => {
      if (!accountId) {
        show({ tone: 'down', title: 'No account selected', message: 'Pick a trading account first.' });
        return;
      }
      if (busy) return;

      const request = buildQuickOrder({
        accountId,
        instrument,
        side,
        defaultVolume,
        leverage: accountLeverage,
        idempotencyKey: uniqueId('ord'),
        options,
      });

      setBusy(true);
      try {
        const order = await place(request);
        void refetchPositions(accountId, { silent: true });
        show(describeOrder(order));
      } catch (error) {
        show({
          tone: 'down',
          title: `${side === 'BUY' ? 'Buy' : 'Sell'} ${request.quantity} ${instrument.symbol} — not placed`,
          message: isNormalisedError(error)
            ? orderErrorMessage(error)
            : 'Unable to place order. Please try again.',
        });
      } finally {
        setBusy(false);
      }
    },
    [accountId, accountLeverage, busy, defaultVolume, place, refetchPositions, show],
  );

  return { busy, trade };
};

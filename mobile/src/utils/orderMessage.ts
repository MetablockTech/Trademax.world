import type { ToastSpec } from '@/components/common/Toast';
import { ORDER_SIDE, ORDER_STATUS } from '@/constants/trading';
import type { Order } from '@/types/trading';

/**
 * What the server said about an order that was just sent.
 *
 * Deliberately NOT "Order placed successfully". The API answering is not the
 * broker filling: a PENDING order is sitting on the book, a REJECTED one
 * never existed, and a PARTIALLY_FILLED one bought less than was asked for.
 * A single cheerful message for all four is how a trader ends up believing
 * they hold a position they do not hold, and the terminal has exactly one job
 * here — repeat the answer it got.
 *
 * Pure, and kept out of the component on purpose: this is the part worth
 * testing, and a test for it should not have to boot a React tree.
 *
 * `venue` names the trader's broker when the order was routed to one, so the
 * answer says WHOSE account it landed in — "Buy 0.01 BTCUSD · Binance —
 * filled", as the web toast reads. Absent for a platform order.
 */
export const describeOrder = (order: Order, venue?: string): ToastSpec => {
  const side = order.side === ORDER_SIDE.BUY ? 'Buy' : 'Sell';
  const head = `${side} ${order.quantity} ${order.symbol}${venue ? ` · ${venue}` : ''}`;
  const ref = `Order ${order.id.slice(-8)}`;

  switch (order.status) {
    case ORDER_STATUS.FILLED:
      return {
        tone: 'accent',
        title: `${head} — filled`,
        message: order.averageFillPrice ? `At ${order.averageFillPrice}. ${ref}` : ref,
      };

    case ORDER_STATUS.PARTIALLY_FILLED:
      return {
        tone: 'warning',
        title: `${head} — part filled`,
        message: `${order.filledQuantity} of ${order.quantity} done${
          order.averageFillPrice ? ` at ${order.averageFillPrice}` : ''
        }. The rest is still working. ${ref}`,
      };

    case ORDER_STATUS.REJECTED:
      return {
        tone: 'down',
        title: `${head} — rejected`,
        // The reason is the only useful part of a rejection, so it is shown
        // verbatim rather than reworded.
        //
        // The fallback used to read "The broker gave no reason", which was
        // wrong twice over. The reason was always there — the adapter read
        // `rejectReason` while the server sends `rejectionReason`, so it was
        // dropped before it got here. And most orders never go near a broker:
        // one with no `destination` executes on the platform (marketClassifier:
        // "an order the user didn't route to their broker stays internal"), so
        // naming a broker sent people looking in the wrong place. A routed
        // order carries its broker in the title instead (`venue`).
        message: order.rejectReason ?? `No reason was given. ${ref}`,
      };

    case ORDER_STATUS.CANCELLED:
      return {
        tone: 'down',
        title: `${head} — cancelled`,
        // A pending order the SYSTEM pulled says why — e.g. the instrument was
        // disabled underneath it. That is not the same as a user cancelling,
        // and it was not shown at all.
        message: order.cancelReason ? `${order.cancelReason} ${ref}` : ref,
      };

    case ORDER_STATUS.EXPIRED:
      return { tone: 'down', title: `${head} — expired`, message: ref };

    case ORDER_STATUS.PENDING:
    case ORDER_STATUS.OPEN:
    default: {
      const target = order.price ?? order.stopPrice;
      return {
        tone: 'default',
        title: `${head} — working`,
        message: `${String(order.type).toLowerCase()}${target ? ` at ${target}` : ''}, waiting to fill. ${ref}`,
      };
    }
  }
};

import { ORDER_MODE, type OrderSide } from '@/constants/trading';
import type { Instrument } from '@/types/market';
import type { PlaceOrderRequest } from '@/types/trading';

/** What the caller already has on screen, when it has it. */
export interface QuickTradeOptions {
  /** The size the trader set here. Falls back to their default volume. */
  quantity?: string;
  stopLoss?: string;
  takeProfit?: string;
}

export interface QuickOrderInput {
  accountId: string;
  instrument: Instrument;
  side: OrderSide;
  /** From Settings. Used when the caller has no size of its own. */
  defaultVolume: string;
  leverage: number;
  idempotencyKey: string;
  options?: QuickTradeOptions;
}

/**
 * The request behind a one-tap BUY or SELL.
 *
 * Pure, and separate from the hook, because this is where a mistake costs
 * real money and a test should be able to reach it without a React tree.
 *
 * Two rules it exists to hold:
 *
 *  - Every value stays a STRING, byte-for-byte, exactly as the ticket does.
 *    Parsing "0.10" into a number and back gives "0.1", and a broker that
 *    reads lots to two places would fill a tenth of the intended size.
 *  - A level is sent only when it was actually set. An empty string is not a
 *    stop loss at zero; it is no stop loss, and the two are opposite
 *    instructions.
 */
export const buildQuickOrder = ({
  accountId,
  instrument,
  side,
  defaultVolume,
  leverage,
  idempotencyKey,
  options = {},
}: QuickOrderInput): PlaceOrderRequest => {
  // The size shown where the button was pressed wins over the stored default:
  // on a chart the trader has just dialled it in with the stepper, and
  // sending anything else would fill the wrong size.
  const quantity = options.quantity?.trim() || defaultVolume;

  return {
    accountId,
    symbol: instrument.symbol,
    side,
    orderMode: ORDER_MODE.MARKET,
    quantity,
    idempotencyKey,
    leverage,
    ...(options.stopLoss?.trim() ? { stopLoss: options.stopLoss.trim() } : {}),
    ...(options.takeProfit?.trim() ? { takeProfit: options.takeProfit.trim() } : {}),
  };
};

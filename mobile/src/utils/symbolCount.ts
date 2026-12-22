/**
 * "For better app performance, keep only 15–20 symbols on your dashboard."
 *
 * Every symbol in Quotes is a live price subscription, and on a modest phone
 * a long list of rows ticking at once is what makes the app feel slow. The
 * advice is a hint, never a limit: adding a 21st symbol still works.
 */

/** Above this many symbols in Quotes, the hint shows. */
export const RECOMMENDED_MAX_SYMBOLS = 20;

/** The hint for a list of `count` symbols, or null while it is within the advice. */
export const symbolCountHint = (count: number): string | null =>
  count > RECOMMENDED_MAX_SYMBOLS
    ? `You have ${count} symbols in Quotes. For better app performance, keep only 15–20.`
    : null;

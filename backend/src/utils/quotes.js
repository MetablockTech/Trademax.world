/**
 * The server's Buyer / Seller prices (bid / ask) for an instrument.
 *
 * Instrument.lastPrice is the mid; the instrument's spread sets the two sides:
 * FIXED spread → bid = mid − spread/2, ask = mid + spread/2; PERCENTAGE →
 * bid = mid × (1 − spread/2), ask = mid × (1 + spread/2). The same derivation
 * the trigger worker uses for pending orders and the matching engine uses for
 * fills (a SELL fills at the bid, a BUY at the ask), done in Decimal so a
 * level compared against it here is compared against the exact fill price.
 *
 * Who reads which side: a BUY position is closed by selling, so its stop loss
 * and take profit are judged at the BID; a SELL position at the ASK.
 */
const { D } = require('./decimal');

/**
 * @param {{ lastPrice: any, spreadValue?: any, spreadType?: string }} inst
 * @returns {{ bid: string, ask: string } | null} null when there is no price
 */
function sideQuotes(inst) {
  if (!inst || inst.lastPrice == null || inst.lastPrice === '') return null;
  let mid;
  try { mid = D(inst.lastPrice); } catch (_) { return null; }
  if (!mid.isFinite() || mid.lte(0)) return null;
  const half = D(inst.spreadValue || '0').times('0.5');
  if (inst.spreadType === 'PERCENTAGE') {
    return { bid: mid.times(D(1).minus(half)).toString(), ask: mid.times(D(1).plus(half)).toString() };
  }
  return { bid: mid.minus(half).toString(), ask: mid.plus(half).toString() };
}

/** The price a position's SL / TP is judged at: bid for a BUY, ask for a SELL. */
function closingQuote(inst, positionSide) {
  const q = sideQuotes(inst);
  if (!q) return null;
  return String(positionSide).toUpperCase() === 'BUY' ? q.bid : q.ask;
}

module.exports = { sideQuotes, closingQuote };

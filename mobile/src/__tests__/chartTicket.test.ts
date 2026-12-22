/**
 * The chart's BUY / SELL open the order ticket — the same one a tap on an
 * instrument in Quotes opens — instead of placing a market order on the tap.
 * The side and the panel's volume are carried over; nothing is sent until
 * the trader confirms on the ticket.
 */
import fs from 'fs';
import path from 'path';

const SRC = path.join(__dirname, '..');
const code = (p: string): string =>
  fs
    .readFileSync(path.join(SRC, p), 'utf8')
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

describe('BUY / SELL under the chart', () => {
  const panel = code('components/trade/BottomTradePanel.tsx');
  const chart = code('screens/charts/ChartScreen.tsx');

  it('open the ticket on a tap, for that side', () => {
    expect(panel).toContain('onPress={() => onOpenTicket(ORDER_SIDE.SELL)}');
    expect(panel).toContain('onPress={() => onOpenTicket(ORDER_SIDE.BUY)}');
    expect(panel).not.toContain('onTrade');
  });

  it('never place an order from the chart', () => {
    expect(chart).not.toContain('useQuickTrade');
    expect(chart).not.toMatch(/\btrade\(/);
  });

  it('go to the ticket Quotes opens, with the side and volume', () => {
    expect(chart).toContain("navigation.navigate('OrderTicket', { symbol: instrument.symbol, side, volume });");
    expect(code('screens/quotes/QuotesScreen.tsx')).toContain("rootNavigation.navigate('OrderTicket', { symbol })");
  });

  it('the ticket starts from the volume it was given', () => {
    const ticket = code('screens/trade/OrderTicketScreen.tsx');
    expect(ticket).toContain('volume: initialVolume } = route.params;');
    expect(ticket).toContain('useState(initialVolume || defaultVolume)');
  });
});

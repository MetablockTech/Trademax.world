import { ENV } from '@/constants/env';
import { quoteBook } from '@/websocket/quoteBook';

/**
 * The `useSyncExternalStore` contract, pinned.
 *
 * React re-reads getSnapshot() in a passive effect after every render and
 * re-renders if the value moved. So a snapshot that changes WITHOUT a
 * notification does not merely show a stale price — it spins React until it
 * gives up with "Maximum update depth exceeded".
 *
 * The book used to write each tick straight into the map `getQuote` reads
 * while only notifying on the flush interval, so under a live feed the two
 * disagreed on nearly every cycle. These tests fail if anything reintroduces
 * that: they are about IDENTITY and TIMING, not about prices being right.
 *
 * Timers are faked and advanced explicitly — a real sleep would make the
 * suite slow and, worse, flaky against the flush interval.
 */
const tick = (symbol: string, fields: Record<string, unknown>): void => {
  quoteBook.applyTick(symbol, { symbol, ts: Date.now(), ...fields } as never);
};

const flushOnce = (): void => {
  jest.advanceTimersByTime(ENV.quoteFlushMs + 1);
};

describe('quoteBook — snapshot stability', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    quoteBook.clear();
    quoteBook.start();
  });

  afterEach(() => {
    quoteBook.stop();
    quoteBook.clear();
    jest.useRealTimers();
  });

  it('does not change the published snapshot until a flush', () => {
    const before = quoteBook.getQuote('EURUSD');
    tick('EURUSD', { lastPrice: '1.15400' });

    // The tick is real and pending, but React must not be able to observe it
    // yet — nothing has notified.
    expect(quoteBook.getQuote('EURUSD')).toBe(before);

    flushOnce();
    expect(quoteBook.getQuote('EURUSD')?.last).toBe('1.15400');
  });

  it('keeps the snapshot identical across repeated reads between flushes', () => {
    tick('EURUSD', { lastPrice: '1.15400' });
    flushOnce();

    const published = quoteBook.getQuote('EURUSD');
    expect(published).not.toBeNull();

    // A burst lands with no flush to publish it. Every read in between — which
    // is exactly what React's post-render check does — must return the
    // identical object, or React re-renders into the next tick.
    tick('EURUSD', { lastPrice: '1.15410' });
    tick('EURUSD', { lastPrice: '1.15420' });
    tick('EURUSD', { lastPrice: '1.15430' });

    expect(quoteBook.getQuote('EURUSD')).toBe(published);
    expect(quoteBook.getQuote('EURUSD')).toBe(published);
  });

  it('publishes before it notifies, so a woken listener reads the new value', () => {
    let seenByListener: string | null | undefined;
    const release = quoteBook.subscribe('EURUSD', () => {
      seenByListener = quoteBook.getQuote('EURUSD')?.last ?? null;
    });

    tick('EURUSD', { lastPrice: '1.15500' });
    flushOnce();
    release();

    // If notify ran before publish, the listener would read the OLD value and
    // React would then find a different one on its next check.
    expect(seenByListener).toBe('1.15500');
    expect(quoteBook.getQuote('EURUSD')?.last).toBe('1.15500');
  });

  it('does not lose a field when two ticks land inside one flush window', () => {
    tick('EURUSD', { bid: '1.15390' });
    tick('EURUSD', { ask: '1.15410' });
    flushOnce();

    const q = quoteBook.getQuote('EURUSD');
    // The second tick must have merged onto the first, not onto the older
    // published quote — otherwise buffering would silently drop the bid.
    expect(q?.bid).toBe('1.15390');
    expect(q?.ask).toBe('1.15410');
  });
});

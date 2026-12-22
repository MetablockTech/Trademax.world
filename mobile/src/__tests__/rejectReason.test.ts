/**
 * Every rejected order said "The broker gave no reason."
 *
 * The reason was always there. The adapter read `raw.rejectReason`; the server
 * sends `rejectionReason`. One letter of difference, and the single useful
 * part of a rejection was dropped before it reached the screen — so a trader
 * whose order was refused for "No reference price for market order" or
 * "Instrument inactive" was told nothing at all.
 *
 * The wording was wrong too. Nothing this app sends reaches a broker: an order
 * carrying no `destination` executes on the platform, and the app sends none.
 * So the message named a party that was not involved, about a reason it had
 * thrown away.
 *
 * Same class of bug as the helpdesk `body`/`text` mismatch, which is why this
 * is a CONTRACT test against the server's own source.
 */
import fs from 'fs';
import path from 'path';

import { adaptOrder } from '@/api/trading.api';

const BACKEND = path.join(__dirname, '../../../backend/src');
const readBackend = (p: string): string => fs.readFileSync(path.join(BACKEND, p), 'utf8');

/** The minimum an order row needs to adapt. */
const raw = (extra: Record<string, unknown> = {}) =>
  ({
    _id: 'o1',
    accountId: 'a1',
    symbol: 'eurusd',
    side: 'BUY',
    type: 'MARKET',
    status: 'REJECTED',
    quantity: '1',
    createdAt: '2026-01-01T00:00:00Z',
    ...extra,
  }) as Parameters<typeof adaptOrder>[0];

describe('the reason survives the adapter', () => {
  it('reads the field the server actually sends', () => {
    const order = adaptOrder(raw({ rejectionReason: 'No reference price for market order' }));
    // FAILS against the old adapter, which read `rejectReason` and got null.
    expect(order.rejectReason).toBe('No reference price for market order');
  });

  it('still tolerates the name it used to read', () => {
    // Costs nothing and means a server that ever sends the short name is not
    // silently dropped again.
    const order = adaptOrder(raw({ rejectReason: 'Instrument inactive' }));
    expect(order.rejectReason).toBe('Instrument inactive');
  });

  it('prefers the server name when both somehow arrive', () => {
    const order = adaptOrder(raw({ rejectionReason: 'real', rejectReason: 'stale' }));
    expect(order.rejectReason).toBe('real');
  });

  it('is null when there genuinely is none', () => {
    expect(adaptOrder(raw()).rejectReason).toBeNull();
  });

  it('carries the system cancellation reason too', () => {
    const order = adaptOrder(
      raw({ status: 'CANCELLED', cancellationReason: 'INSTRUMENT_DISABLED' }),
    );
    expect(order.cancelReason).toBe('INSTRUMENT_DISABLED');
  });
});

describe('the contract with the server', () => {
  it('the Order model still stores it under `rejectionReason`', () => {
    const model = readBackend('models/Order.js');
    expect(model).toContain('rejectionReason: String,');
  });

  it('cancellationReason is a SEPARATE field with a different meaning', () => {
    // A rejection is an order never accepted; a cancellation is a pending
    // order the system pulled. Collapsing them would mislabel both.
    const model = readBackend('models/Order.js');
    expect(model).toContain("cancellationReason: { type: String, default: null }");
  });

  it('the engine sets a reason on every path it rejects on', () => {
    // If it ever stops, "No reason was given" becomes honest rather than a
    // symptom — so this pins that the reasons exist to be read.
    const engine = readBackend('matching-engine/MatchingEngine.js');
    const rejects = engine.match(/status = ORDER_STATUS\.REJECTED/g) ?? [];
    const reasons = engine.match(/\.rejectionReason = /g) ?? [];
    expect(rejects.length).toBeGreaterThan(0);
    expect(reasons.length).toBeGreaterThanOrEqual(rejects.length);
  });

  it('an order with no destination stays on the platform', () => {
    // Which is why naming a broker in the message was wrong. This app sends
    // no `destination`, so it never reaches the broker fork at all.
    const classifier = readBackend('services/marketClassifier.service.js');
    expect(classifier).toContain(
      "if (String(destination || '').trim().toUpperCase() !== DESTINATION.BROKER) {",
    );
    expect(classifier).toMatch(/an order the user didn't route to their broker/);
  });
});

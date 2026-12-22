/**
 * The words on a linked broker account's card, MetaTrader-style.
 *
 * MetaTrader prints: the holder's name, the broker (blue), "login — server",
 * the access point, and the balance. The server name is a credential here and
 * never comes back from the API and there is no access point — so the card
 * fills those slots with the nearest TRUE thing, and these tests pin that
 * nothing is invented to fill a slot.
 */
import fs from 'fs';
import path from 'path';

import type { Broker, BrokerConnection } from '@/types/broker';
import {
  accountAmount,
  accountBroker,
  accountLine,
  accountRibbon,
  accountStatus,
  accountTitle,
} from '@/utils/brokerAccount';

const NOW = Date.parse('2026-09-28T06:00:00Z');
const HOUR = 3_600_000;

const broker = (over: Partial<Broker> = {}): Broker => ({
  code: 'EXNESS',
  name: 'Exness',
  website: 'https://www.exness.com',
  description: null,
  authModes: ['MANUAL'],
  markets: ['FOREX'],
  capabilities: {
    placeOrder: true, modifyOrder: true, cancelOrder: true, closePosition: true,
    protectiveStops: true, positions: true, holdings: false, funds: true, orders: true,
    history: true, quotes: true, marketStatus: false, orderStream: false, tickStream: false,
    oauth: false,
  },
  credentialFields: [],
  ...over,
});

const conn = (over: Partial<BrokerConnection> = {}): BrokerConnection => ({
  id: 'c1',
  broker: 'EXNESS',
  authMode: 'MANUAL',
  status: 'ACTIVE',
  label: null,
  maskedToken: null,
  maskedClientId: null,
  brokerUserName: null,
  scopes: [],
  isDefault: false,
  expiresAt: null,
  lastConnectedAt: null,
  lastUsedAt: null,
  lastValidatedAt: null,
  lastError: null,
  createdAt: null,
  updatedAt: null,
  ...over,
});

describe('the bold line', () => {
  it("prefers the trader's own name for the account", () => {
    expect(accountTitle(conn({ label: 'Standard', brokerUserName: 'Choudhary N' }), broker()))
      .toBe('Standard');
  });

  it('then the holder name the broker reported — MetaTrader shows the holder', () => {
    expect(accountTitle(conn({ brokerUserName: 'Choudhary Nagendra' }), broker()))
      .toBe('Choudhary Nagendra');
  });

  it('then the broker, and never an empty string', () => {
    expect(accountTitle(conn({ label: '  ' }), broker())).toBe('Exness');
    expect(accountTitle(conn(), null)).toBe('EXNESS');
  });
});

describe('the blue line', () => {
  it('is the broker', () => {
    expect(accountBroker(conn({ brokerUserName: 'Choudhary Nagendra' }), broker())).toBe('Exness');
  });

  it('says what the account trades when the bold line is already the broker', () => {
    // An API-key login reports no holder name; "Binance / Binance" says nothing.
    const binance = broker({ code: 'BINANCE', name: 'Binance', markets: ['CRYPTO'] });
    expect(accountBroker(conn({ broker: 'BINANCE' }), binance)).toBe('Crypto');
  });
});

describe('the login line', () => {
  it('is "login — platform" for an MT account', () => {
    expect(accountLine(conn({ maskedClientId: '••••5380', scopes: ['mt5'] }), broker()))
      .toBe('••••5380 — MT5');
  });

  it('falls back to the broker code for the platform, and the masked token for the login', () => {
    const dhan = broker({ code: 'DHAN', name: 'Dhan', markets: ['INDIAN'] });
    expect(accountLine(conn({ broker: 'DHAN', maskedToken: '••••4f2a' }), dhan))
      .toBe('••••4f2a — DHAN');
  });

  it('never prints a server name — it is a credential and is not returned', () => {
    // Nothing on the connection carries one; the line is built from masked
    // identifiers and the platform only.
    const line = accountLine(conn({ maskedClientId: '••••5380', scopes: ['mt5'] }), broker());
    expect(line).not.toMatch(/Real|Demo|Server/i);
  });
});

describe('the status line', () => {
  it('says Connected for a connection that can take orders', () => {
    expect(accountStatus(conn(), NOW)).toBe('Connected');
    expect(accountStatus(conn({ status: 'PENDING' }), NOW)).toBe('Connecting…');
  });

  it('calls an ACTIVE row past its expiry expired, as the server treats it', () => {
    const stale = conn({ expiresAt: new Date(NOW - HOUR).toISOString() });
    expect(stale.status).toBe('ACTIVE');
    expect(accountStatus(stale, NOW)).toMatch(/expired/i);
  });

  it('names each broken state', () => {
    expect(accountStatus(conn({ status: 'EXPIRED' }), NOW)).toMatch(/expired/i);
    expect(accountStatus(conn({ status: 'INVALID' }), NOW)).toMatch(/refused/i);
    expect(accountStatus(conn({ status: 'REVOKED' }), NOW)).toMatch(/revoked/i);
    expect(accountStatus(conn({ status: 'ERROR' }), NOW)).toMatch(/error/i);
  });
});

describe('the corner ribbon', () => {
  it('says Readonly only when the broker itself reports the login may not trade', () => {
    expect(accountRibbon(conn(), false, NOW)).toBe('Readonly');
    expect(accountRibbon(conn(), true, NOW)).toBeNull();
    // Unknown is not a restriction.
    expect(accountRibbon(conn(), null, NOW)).toBeNull();
  });

  it('says why a connection cannot take orders, ahead of Readonly', () => {
    expect(accountRibbon(conn({ status: 'EXPIRED' }), false, NOW)).toBe('Expired');
    expect(accountRibbon(conn({ expiresAt: new Date(NOW - HOUR).toISOString() }), null, NOW))
      .toBe('Expired');
    expect(accountRibbon(conn({ status: 'INVALID' }), null, NOW)).toBe('Invalid');
    expect(accountRibbon(conn({ status: 'REVOKED' }), null, NOW)).toBe('Revoked');
    expect(accountRibbon(conn({ status: 'ERROR' }), null, NOW)).toBe('Offline');
  });
});

describe('a balance', () => {
  it('is printed the MetaTrader way — two decimals, space-grouped', () => {
    expect(accountAmount('404841.5')).toBe('404 841.50');
    expect(accountAmount('9.51')).toBe('9.51');
    expect(accountAmount('0')).toBe('0.00');
    expect(accountAmount('-1234.5')).toBe('-1 234.50');
  });

  it('is a dash when unknown, never a zero', () => {
    expect(accountAmount(null)).toBe('—');
    expect(accountAmount(undefined)).toBe('—');
    expect(accountAmount('not a number')).toBe('—');
  });
});

describe('the Accounts screen', () => {
  const screen = fs.readFileSync(
    path.join(__dirname, '..', 'screens/brokers/BrokersScreen.tsx'),
    'utf8',
  );

  it('gives every icon a job — no dummies', () => {
    for (const label of [
      'Verify the active login',
      'Add a broker account',
      'Active account options',
      'Price alerts',
    ]) {
      expect(screen).toContain(`"${label}"`);
    }
    expect(screen).toContain("onPress={() => navigation.navigate('BrokerCatalogue')}");
    expect(screen).toContain("onBell={() => navigation.navigate('Alerts')}");
    expect(screen).toContain('onInfo={openSheet}');
  });

  it('reads the open sheet back from the live list, so it never shows a stale status', () => {
    expect(screen).toContain(
      'const sheetConnection = sheetId ? connections.find((c) => c.id === sheetId) ?? null : null;',
    );
  });

  it('does not list an account the trader disconnected', () => {
    expect(screen).toContain("s.connections.filter((c) => c.status !== 'DISCONNECTED')");
  });

  it("uses MetaTrader's section label", () => {
    expect(screen).toContain('Connect to:');
  });
});

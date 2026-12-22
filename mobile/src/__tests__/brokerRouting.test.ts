/**
 * Which brokers the order ticket's "Execute on" dropdown may offer.
 *
 * The form decides what to OFFER; the server decides what it ACCEPTS. When
 * the two disagree a trader is shown a route the API refuses seconds later,
 * in the server's words, after they have committed to the trade.
 *
 * That is not theoretical. A broker order pad once let someone type BTCUSD,
 * pick NSE — the only exchanges it offered — and submit. Dhan has no crypto
 * segment at all, so the order could only ever be refused, and the refusal
 * came from the broker rather than from the form that should have known.
 *
 * So the app's classification rules are LIFTED FROM THE SERVER'S SHIPPED
 * SOURCE and run against the same instruments, and the exchange list is
 * compared set to set. If the server's rule moves, this fails. The rest pins
 * the ticket's own rules.
 */
import fs from 'fs';
import path from 'path';

import {
  brokerOptionNote,
  brokerRoutingFor,
  canTakeOrders,
  classifyMarket,
  isBrokerEligible,
  isBrokerSelectable,
  isDemoAccount,
  isExpired,
  noBrokerReason,
  symbolQuery,
  type BrokerRoute,
} from '@/utils/brokerRouting';
import type { Broker, BrokerConnection } from '@/types/broker';
import type { Instrument } from '@/types/market';

const BACKEND = path.join(__dirname, '../../../backend/src');
const SRC = path.join(__dirname, '..');
const readBackend = (p: string): string => fs.readFileSync(path.join(BACKEND, p), 'utf8');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');
const classifierSrc = readBackend('services/marketClassifier.service.js');

/** Source with comment lines removed, so a guard cannot pass on prose alone. */
const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

/* ── The server's own classifier, lifted and executed ────────────────── */

const serverClassify = (() => {
  const setM = /const INDIAN_EXCHANGES = new Set\((\[[^\]]*\])\);/.exec(classifierSrc);
  if (!setM?.[1]) throw new Error('INDIAN_EXCHANGES moved');
  const fnM = /function classifyMarket\(instrument\) \{([\s\S]*?)\n\}/.exec(classifierSrc);
  if (!fnM?.[1]) throw new Error('classifyMarket moved');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  const fn = new Function('INDIAN_EXCHANGES', 'instrument', fnM[1]) as (
    s: Set<string>,
    i: unknown,
  ) => string | null;
  const set = new Set<string>(JSON.parse(setM[1].replace(/'/g, '"')) as string[]);
  return (i: unknown) => fn(set, i);
})();

/* ── Fixtures ─────────────────────────────────────────────────────────── */

const NOW = Date.parse('2026-09-28T06:00:00Z');
const HOUR = 3_600_000;

const instrument = (over: Partial<Instrument>): Instrument => ({
  id: 'i1',
  symbol: 'X',
  name: 'X',
  category: 'FOREX',
  baseCurrency: 'USD',
  quoteCurrency: 'USD',
  pricePrecision: 2,
  quantityPrecision: 2,
  minOrderSize: '0.01',
  maxOrderSize: '100',
  lotSize: '0.01',
  tickSize: '0.01',
  tradingEnabled: true,
  marketDataEnabled: true,
  isActive: true,
  exchange: null,
  ...over,
} as Instrument);

const BTCUSD = instrument({ symbol: 'BTCUSD', category: 'CRYPTO', exchange: 'BINANCE' });
const EURUSD = instrument({ symbol: 'EURUSD', category: 'FOREX', exchange: 'FX' });
const RELIANCE = instrument({ symbol: 'RELIANCE', category: 'STOCK', exchange: 'NSE' });
const AAPL = instrument({ symbol: 'AAPL', category: 'STOCK', exchange: 'NASDAQ' });

const broker = (
  code: string,
  markets: string[],
  caps: { protectiveStops?: boolean; quotes?: boolean } = {},
): Broker => ({
  code,
  name: code === 'DHAN' ? 'Dhan' : code === 'BINANCE' ? 'Binance' : code === 'UPSTOX' ? 'Upstox' : code,
  website: code === 'DHAN' ? 'https://dhan.co' : null,
  description: null,
  authModes: ['MANUAL'],
  markets,
  capabilities: {
    placeOrder: true, modifyOrder: true, cancelOrder: true, closePosition: true,
    protectiveStops: caps.protectiveStops ?? true, positions: true, holdings: true,
    funds: true, orders: true, history: true, quotes: caps.quotes ?? true,
    marketStatus: true, orderStream: true, tickStream: true, oauth: false,
  },
  credentialFields: [],
});

const conn = (
  brokerCode: string,
  over: Partial<BrokerConnection> = {},
): BrokerConnection => ({
  id: `c-${brokerCode}`,
  broker: brokerCode,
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

const CATALOGUE = [
  broker('DHAN', ['INDIAN']),
  broker('BINANCE', ['CRYPTO']),
  broker('EXNESS', ['FOREX'], { protectiveStops: false }), // an MT broker that cannot attach stops
];

const routing = (
  inst: Instrument | null,
  connections: BrokerConnection[],
  gateOk = true,
  brokers: Broker[] = CATALOGUE,
) => brokerRoutingFor({ instrument: inst, brokers, connections, gateOk, now: NOW });

const codes = (r: ReturnType<typeof routing>) => r.routes.map((x) => x.broker);

/* ── Classification agrees with the server ────────────────────────────── */

describe('market classification matches the server', () => {
  it('agrees on every shape', () => {
    const cases = [
      { exchange: 'NSE', category: 'STOCK' },
      { exchange: 'BSE', category: 'STOCK' },
      { exchange: 'NFO', category: 'DERIVATIVE' },
      { exchange: 'MCX', category: 'COMMODITY' },
      { exchange: 'NCDEX', category: 'COMMODITY' },
      { exchange: 'CDS', category: 'CURRENCY' },
      { exchange: 'BCD', category: 'CURRENCY' },
      { exchange: 'BINANCE', category: 'CRYPTO' },
      { exchange: 'FX', category: 'FOREX' },
      { exchange: 'NASDAQ', category: 'STOCK' },
      { exchange: '', category: 'INDEX' },
      { exchange: null, category: '' },
      { exchange: 'nse', category: 'stock' },
    ];
    for (const c of cases) {
      expect({ c, ours: classifyMarket(c as unknown as Instrument) })
        .toEqual({ c, ours: serverClassify(c) });
    }
  });

  it('carries the same Indian exchange list as the server', () => {
    const serverList = JSON.parse(
      (/const INDIAN_EXCHANGES = new Set\((\[[^\]]*\])\);/.exec(classifierSrc)?.[1] ?? '[]')
        .replace(/'/g, '"'),
    ) as string[];
    for (const ex of serverList) {
      expect({ ex, market: classifyMarket(instrument({ exchange: ex, category: 'STOCK' })) })
        .toEqual({ ex, market: 'INDIAN' });
    }
  });

  it('an Indian exchange beats the category', () => {
    expect(classifyMarket(RELIANCE)).toBe('INDIAN');
  });

  it('eligibility matches the server set, crypto included', () => {
    expect(classifierSrc).toContain(
      'const BROKER_ELIGIBLE_MARKETS = new Set([MARKET.INDIAN, MARKET.FOREX, MARKET.CRYPTO]);',
    );
    expect(isBrokerEligible('INDIAN')).toBe(true);
    expect(isBrokerEligible('FOREX')).toBe(true);
    expect(isBrokerEligible('CRYPTO')).toBe(true);
    expect(isBrokerEligible('STOCK')).toBe(false);
    expect(isBrokerEligible(null)).toBe(false);
  });
});

/* ── A connection that can take orders ────────────────────────────────── */

describe('a connection that can take orders', () => {
  it('is the server _assertUsable rule: a usable status AND an unexpired token', () => {
    const service = code(readBackend('services/broker/brokerConnection.service.js'));
    expect(service).toContain('if (!USABLE_CONNECTION_STATUSES.includes(row.status)) {');
    expect(service).toContain(
      'if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) {',
    );
  });

  it('an ACTIVE row past its expiry cannot — the ordinary state of a Dhan token each morning', () => {
    const expired = conn('DHAN', { expiresAt: new Date(NOW - HOUR).toISOString() });
    expect(expired.status).toBe('ACTIVE');
    expect(isExpired(expired, NOW)).toBe(true);
    expect(canTakeOrders(expired, NOW)).toBe(false);
  });

  it('expiry is inclusive, as on the server (<= now)', () => {
    expect(isExpired(conn('DHAN', { expiresAt: new Date(NOW).toISOString() }), NOW)).toBe(true);
    expect(isExpired(conn('DHAN', { expiresAt: new Date(NOW + 1).toISOString() }), NOW)).toBe(false);
  });

  it('no expiry means never expires (every MT connection), not "expired"', () => {
    expect(isExpired(conn('EXNESS'), NOW)).toBe(false);
    expect(canTakeOrders(conn('EXNESS'), NOW)).toBe(true);
  });

  it('only ACTIVE and PENDING statuses qualify', () => {
    for (const status of ['ACTIVE', 'PENDING'] as const) {
      expect({ status, ok: canTakeOrders(conn('DHAN', { status }), NOW) }).toEqual({ status, ok: true });
    }
    for (const status of ['INVALID', 'EXPIRED', 'REVOKED', 'ERROR', 'DISCONNECTED'] as const) {
      expect({ status, ok: canTakeOrders(conn('DHAN', { status }), NOW) }).toEqual({ status, ok: false });
    }
  });
});

/* ── What the dropdown lists ──────────────────────────────────────────── */

describe('the routes for an instrument', () => {
  it('offers a broker only for a market it declares', () => {
    // The BTCUSD-into-Dhan mistake, made impossible.
    expect(codes(routing(BTCUSD, [conn('DHAN'), conn('BINANCE')]))).toEqual(['BINANCE']);
    expect(codes(routing(RELIANCE, [conn('DHAN'), conn('BINANCE')]))).toEqual(['DHAN']);
  });

  it('offers nothing for a market no broker can reach', () => {
    // AAPL is a US stock — not INDIAN, not FOREX, not CRYPTO.
    const r = routing(AAPL, [conn('DHAN'), conn('BINANCE'), conn('EXNESS')]);
    expect(r.routes).toEqual([]);
    expect(r.stale).toBeNull();
  });

  it('offers nothing when the broker module is closed to this user', () => {
    expect(routing(BTCUSD, [conn('BINANCE')], false).routes).toEqual([]);
  });

  it('skips a connection whose broker is not in the catalogue', () => {
    // No name, no markets, no capabilities — nothing to vouch for it with.
    expect(routing(BTCUSD, [conn('SOME_NEW_EXCHANGE')]).routes).toEqual([]);
  });

  it('skips an expired token even while its status still says ACTIVE', () => {
    const r = routing(RELIANCE, [conn('DHAN', { expiresAt: new Date(NOW - HOUR).toISOString() })]);
    expect(r.routes).toEqual([]);
  });

  it('lists EVERY eligible connection, default first', () => {
    // Collapsing this to one pick made a second Indian broker look like it
    // had never been added.
    const many = [broker('DHAN', ['INDIAN']), broker('UPSTOX', ['INDIAN'])];
    const r = routing(RELIANCE, [conn('DHAN'), conn('UPSTOX', { isDefault: true })], true, many);
    expect(codes(r)).toEqual(['UPSTOX', 'DHAN']);
  });

  it('keeps the API order among the non-default connections', () => {
    const many = [broker('DHAN', ['INDIAN']), broker('UPSTOX', ['INDIAN']), broker('ANGEL', ['INDIAN'])];
    const r = routing(RELIANCE, [conn('DHAN'), conn('UPSTOX'), conn('ANGEL', { isDefault: true })], true, many);
    expect(codes(r)).toEqual(['ANGEL', 'DHAN', 'UPSTOX']);
  });

  it('carries what the dropdown shows: name, account, logo site and capabilities', () => {
    const r = routing(RELIANCE, [conn('DHAN', { label: 'My Dhan', brokerUserName: 'AB1234' })]);
    expect(r.routes[0]).toEqual<BrokerRoute>({
      broker: 'DHAN',
      name: 'Dhan',
      website: 'https://dhan.co',
      account: 'My Dhan',
      quotable: true,
      protectiveStops: true,
      isDefault: false,
    });
  });

  it('falls back to the broker user name, then to nothing', () => {
    expect(routing(RELIANCE, [conn('DHAN', { brokerUserName: 'AB1234' })]).routes[0]?.account)
      .toBe('AB1234');
    expect(routing(RELIANCE, [conn('DHAN')]).routes[0]?.account).toBeNull();
  });

  it('reads protective stops from the catalogue, so the ticket can hide SL/TP', () => {
    // brokerExecution refuses the WHOLE order when a stop is sent to a broker
    // that cannot attach one; the ticket hides the fields instead.
    expect(routing(EURUSD, [conn('EXNESS')]).routes[0]?.protectiveStops).toBe(false);
    expect(routing(BTCUSD, [conn('BINANCE')]).routes[0]?.protectiveStops).toBe(true);
    const exec = readBackend('services/brokerExecution.service.js');
    expect(exec).toContain('CAPABILITY.PROTECTIVE_STOPS');
    expect(exec).toMatch(/so this order was NOT sent/);
  });
});

/* ── A connection that needs reconnecting ─────────────────────────────── */

describe('the reconnect prompt', () => {
  it('names the stale connection for this market when nothing can take the order', () => {
    const r = routing(RELIANCE, [conn('DHAN', { status: 'INVALID' })]);
    expect(r.stale).toEqual({ broker: 'DHAN', name: 'Dhan', status: 'INVALID' });
  });

  it('calls an ACTIVE-but-past-expiry row EXPIRED, which is what it is', () => {
    const r = routing(RELIANCE, [conn('DHAN', { expiresAt: new Date(NOW - HOUR).toISOString() })]);
    expect(r.stale?.status).toBe('EXPIRED');
  });

  it('is not shown while another broker can take the order', () => {
    const many = [broker('DHAN', ['INDIAN']), broker('UPSTOX', ['INDIAN'])];
    const r = routing(RELIANCE, [conn('DHAN', { status: 'EXPIRED' }), conn('UPSTOX')], true, many);
    expect(codes(r)).toEqual(['UPSTOX']);
    expect(r.stale).toBeNull();
  });

  it('prefers the default among several stale connections', () => {
    const many = [broker('DHAN', ['INDIAN']), broker('UPSTOX', ['INDIAN'])];
    const r = routing(
      RELIANCE,
      [conn('DHAN', { status: 'EXPIRED' }), conn('UPSTOX', { status: 'INVALID', isDefault: true })],
      true,
      many,
    );
    expect(r.stale?.broker).toBe('UPSTOX');
  });

  it('ignores a connection the trader disconnected on purpose', () => {
    // The server keeps the row for its audit trail; nagging to reconnect it
    // would be asking the trader to undo their own decision.
    const service = code(readBackend('services/broker/brokerConnection.service.js'));
    expect(service).toContain('status: CONNECTION_STATUS.DISCONNECTED,');
    expect(routing(RELIANCE, [conn('DHAN', { status: 'DISCONNECTED' })]).stale).toBeNull();
  });

  it('ignores a stale connection for a different market', () => {
    expect(routing(BTCUSD, [conn('DHAN', { status: 'EXPIRED' })]).stale).toBeNull();
  });
});

/* ── Picking and describing a broker ──────────────────────────────────── */

describe('whether the current broker can be picked', () => {
  const route = routing(BTCUSD, [conn('BINANCE')]).routes[0] as BrokerRoute;

  it('not while the symbol check is pending, and not when the broker lacks the symbol', () => {
    expect(isBrokerSelectable(route, 'checking')).toBe(false);
    expect(isBrokerSelectable(route, 'missing')).toBe(false);
  });

  it('yes once it answered, and yes when it could not be asked', () => {
    // "Could not tell" is not evidence the symbol is missing — the order goes
    // and the broker decides; it is never quietly turned into a platform one.
    expect(isBrokerSelectable(route, 'ok')).toBe(true);
    expect(isBrokerSelectable(route, 'unknown')).toBe(true);
    expect(isBrokerSelectable(route, 'idle')).toBe(true);
  });

  it('never without a route', () => {
    expect(isBrokerSelectable(null, 'ok')).toBe(false);
  });
});

describe('the note beside each broker', () => {
  const route = (account: string | null): BrokerRoute => ({
    broker: 'BINANCE', name: 'Binance', website: null, account,
    quotable: true, protectiveStops: true, isDefault: false,
  });
  const note = (over: Partial<Parameters<typeof brokerOptionNote>[0]>) => brokerOptionNote({
    route: route('Main'), isCurrent: true, symbolAtBroker: 'ok', symbol: 'BTCUSD', ...over,
  });

  it('names the account, or says it is their own', () => {
    expect(note({})).toBe('Main');
    expect(note({ route: route(null) })).toBe('Your own account');
  });

  it('reports the symbol check only for the current broker', () => {
    expect(note({ symbolAtBroker: 'checking' })).toBe('Checking symbol…');
    expect(note({ symbolAtBroker: 'missing' })).toBe('No BTCUSD here');
    // The check describes ONE broker; the others stay choosable.
    expect(note({ symbolAtBroker: 'missing', isCurrent: false })).toBe('Main');
  });
});

describe('asking the broker about a symbol', () => {
  it('names the exchange for an Indian instrument and nothing else', () => {
    // Only Indian exchange codes exist in the API's exchange enum.
    expect(symbolQuery(RELIANCE, 'INDIAN')).toBe('RELIANCE:NSE');
    expect(symbolQuery(BTCUSD, 'CRYPTO')).toBe('BTCUSD');
    expect(symbolQuery(EURUSD, 'FOREX')).toBe('EURUSD');
  });

  it('matches the server schema for the quotes query', () => {
    const schemas = readBackend('brokers/validation/schemas.js');
    expect(schemas).toContain("// 'RELIANCE:NSE,TCS:NSE' or just 'RELIANCE,TCS'");
    expect(readBackend('routes/broker.js')).toContain("router.get('/market/quotes'");
  });
});

/* ── The broker account does not depend on the platform account ───────── */

describe('a practice account', () => {
  it('gets exactly the brokers a live account gets', () => {
    // The owner's rule: whatever account is selected, the broker route is
    // neither blocked by it nor tied to it. brokerRoutingFor does not even
    // take the account type.
    const demo = routing(BTCUSD, [conn('BINANCE')]);
    expect(codes(demo)).toEqual(['BINANCE']);
    expect(isBrokerSelectable(demo.routes[0] ?? null, 'ok')).toBe(true);
  });

  it('the server no longer refuses a broker order from a demo account', () => {
    const controller = code(readBackend('controllers/orderController.js'));
    expect(controller).not.toContain("'BROKER_NOT_ALLOWED_ON_DEMO'");
  });

  it('the server still gates the broker leg on broker access and the kill switch', () => {
    const controller = code(readBackend('controllers/orderController.js'));
    expect(controller).toContain("_assertBrokerModuleEnabled('this order cannot be sent to your broker');");
    expect(controller).toContain("throw new AppError(BROKER_ACCESS_DENIED_MSG, 403, 'BROKER_ACCESS_DENIED');");
  });

  it('is still recognised, for the wording', () => {
    expect(readBackend('controllers/orderController.js')).toContain(
      'const DEMO_ACCOUNT_TYPES = [ACCOUNT_TYPES.DEMO, ACCOUNT_TYPES.VIRTUAL];',
    );
    for (const t of ['DEMO', 'VIRTUAL', 'demo', 'virtual']) expect(isDemoAccount(t)).toBe(true);
    for (const t of ['STANDARD', 'PRO', 'FREE', 'REAL', 'SOMETHING_NEW', null, undefined]) {
      expect(isDemoAccount(t)).toBe(false);
    }
  });
});

/* ── Explaining an absent dropdown ────────────────────────────────────── */

describe('why no broker is listed', () => {
  const reason = (inst: Instrument, connections: BrokerConnection[], gateOk = true) =>
    noBrokerReason({
      instrument: inst,
      brokers: CATALOGUE,
      connections,
      gateOk,
      routing: routing(inst, connections, gateOk),
      now: NOW,
    });

  it('says nothing when a broker IS listed', () => {
    expect(reason(RELIANCE, [conn('DHAN')])).toBeNull();
  });

  it('says nothing when the reconnect prompt already explains it', () => {
    expect(reason(RELIANCE, [conn('DHAN', { status: 'EXPIRED' })])).toBeNull();
  });

  it('says nothing when the trader has no connection that can take orders', () => {
    expect(reason(BTCUSD, [])).toBeNull();
    expect(reason(BTCUSD, [conn('DHAN', { status: 'INVALID' })])).toBeNull();
  });

  it('names the switched-off terminal', () => {
    expect(reason(RELIANCE, [conn('DHAN')], false)).toMatch(/switched off/i);
  });

  it('names the instrument when no broker can trade its market at all', () => {
    expect(reason(AAPL, [conn('DHAN')])).toContain('AAPL');
  });

  it('names the brokers they actually have when none trades this symbol', () => {
    const r = reason(BTCUSD, [conn('DHAN'), conn('EXNESS')]);
    expect(r).toContain('Dhan');
    expect(r).toContain('EXNESS');
    expect(r).toContain('BTCUSD');
  });
});

/* ── The ticket's wiring ──────────────────────────────────────────────── */

describe('the order ticket', () => {
  const ticket = code(read('screens/trade/OrderTicketScreen.tsx'));

  it('uses the dropdown, not a row of segments, for the destination', () => {
    expect(ticket).toContain('<ExecuteOnField');
    expect(ticket).not.toContain('destinations.map(');
  });

  it('names the broker it routes to, always', () => {
    // Sent without a code, the server would re-pick "the first eligible
    // connection" from a list ordered differently from the one shown.
    expect(ticket).toContain(
      '...(venue ? { destination: ORDER_DESTINATION.BROKER, broker: venue.broker } : {}),',
    );
  });

  it('does not warn about platform margin on a broker order', () => {
    // A broker order is not funded from the platform wallet.
    expect(ticket).toContain('balance: venue ? null : balance,');
  });

  it('keeps BUY and SELL disabled until the destination is settled', () => {
    expect(ticket).toContain(
      'const destinationReady = !brokerLost && (!toBroker || (brokerSelectable && !!pickedRoute));',
    );
    expect(ticket).toContain('const canSend = validation.canSubmit && destinationReady;');
    expect((ticket.match(/disabled=\{!canSend \|\| submitting\}/g) ?? []).length).toBe(2);
  });

  it('never flips a lost broker to the platform without saying so', () => {
    expect(ticket).toContain('setBrokerLost(pickedRoute.name);');
    expect(ticket).toContain('label="Continue on my platform account"');
  });

  it('refetches the broker list once it is a minute old', () => {
    expect(ticket).toContain('const BROKER_LIST_TTL_MS = 60_000;');
    expect(ticket).toContain('if (Date.now() - useBrokerStore.getState().fetchedAt > BROKER_LIST_TTL_MS) void loadBrokers();');
  });

  it('asks for broker positions on any account, so a demo account sees them too', () => {
    const api = code(read('api/trading.api.ts'));
    expect(api).toContain("includeBroker: 'any'");
  });
});

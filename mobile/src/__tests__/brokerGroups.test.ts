/**
 * The broker catalogue in three groups — Forex, Indian, Crypto — each a row
 * that opens to its brokers.
 *
 * The groups come from each broker's `markets`, so the backend registry is
 * RUN (in a child node process — it is CommonJS with its own node_modules)
 * and every broker it registers must land in exactly the group it trades.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import type { Broker } from '@/types/broker';
import { catalogueRows, groupsOf, type BrokerGroupId, type CatalogueRow } from '@/utils/brokerGroups';

const BACKEND = path.join(__dirname, '../../../backend');

const broker = (code: string, markets: string[]): Broker =>
  ({ code, name: code, website: null, description: '', authModes: [], markets, capabilities: {}, credentialFields: [] }) as unknown as Broker;

const shape = (rows: CatalogueRow[]): string[] =>
  rows.map((r) => (r.kind === 'group' ? `[${r.id} ${r.count}${r.open ? ' open' : ''}]` : r.broker.code));

describe('the groups', () => {
  it('every broker the server registers is Forex, Indian or Crypto', () => {
    // The same files and the same default the registry applies (no markets → INDIAN).
    const script = `
      const src = require('fs').readFileSync('src/brokers/index.js', 'utf8');
      const codes = [...src.matchAll(/^\\s*registry\\.register\\(require\\('\\.\\/(\\w+)'\\)\\)/gm)].map((m) => m[1]);
      const out = codes.map((c) => {
        const d = require('./src/brokers/' + c);
        return { code: d.code, markets: Array.isArray(d.markets) && d.markets.length ? d.markets : ['INDIAN'] };
      });
      process.stdout.write(JSON.stringify(out));`;
    const registered = JSON.parse(execFileSync('node', ['-e', script], { cwd: BACKEND, encoding: 'utf8' })) as {
      code: string;
      markets: string[];
    }[];

    expect(registered.length).toBeGreaterThanOrEqual(40);
    const by: Record<string, string[]> = {};
    for (const b of registered) for (const g of groupsOf(b)) (by[g] ??= []).push(b.code);

    expect(by.OTHER).toBeUndefined();
    expect(by.FOREX).toEqual(expect.arrayContaining(['EXNESS', 'METATRADER', 'OANDA']));
    expect(by.INDIAN).toEqual(expect.arrayContaining(['ZERODHA', 'DHAN', 'UPSTOX']));
    expect(by.CRYPTO).toEqual(expect.arrayContaining(['BINANCE', 'COINDCX']));
  });

  it('an unknown market goes to Other, not nowhere; two markets, both groups', () => {
    expect(groupsOf({ markets: ['US_STOCKS'] })).toEqual(['OTHER']);
    expect(groupsOf({ markets: ['forex', 'CRYPTO'] })).toEqual(['FOREX', 'CRYPTO']);
  });
});

describe('the rows', () => {
  const all = [
    broker('ZERODHA', ['INDIAN']),
    broker('EXNESS', ['FOREX']),
    broker('BINANCE', ['CRYPTO']),
    broker('UPSTOX', ['INDIAN']),
  ];
  const none = new Set<BrokerGroupId>();

  it('start as three closed groups, Forex first, with their counts', () => {
    expect(shape(catalogueRows(all, none, false))).toEqual(['[FOREX 1]', '[INDIAN 2]', '[CRYPTO 1]']);
  });

  it('a tapped group opens to its brokers, in the server order', () => {
    expect(shape(catalogueRows(all, new Set<BrokerGroupId>(['INDIAN']), false))).toEqual([
      '[FOREX 1]', '[INDIAN 2 open]', 'ZERODHA', 'UPSTOX', '[CRYPTO 1]',
    ]);
  });

  it('a search opens every group with a match and hides the rest', () => {
    // "X" matches EXNESS and UPSTOX; nothing in Crypto.
    const matches = all.filter((b) => b.code.includes('X'));
    expect(shape(catalogueRows(matches, none, true))).toEqual([
      '[FOREX 1 open]', 'EXNESS', '[INDIAN 1 open]', 'UPSTOX',
    ]);
  });

  it('a group with no brokers is not drawn', () => {
    expect(shape(catalogueRows([broker('EXNESS', ['FOREX'])], none, false))).toEqual(['[FOREX 1]']);
  });
});

describe('the screen', () => {
  const screen = fs.readFileSync(path.join(__dirname, '../screens/brokers/BrokerCatalogueScreen.tsx'), 'utf8');

  it('draws the grouped rows, and a group row toggles its group', () => {
    expect(screen).toContain('catalogueRows(results, openGroups, searching)');
    expect(screen).toContain('<GroupRow row={item} ink={ink} onToggle={toggleGroup} />');
    expect(screen).toContain('onPress={() => onToggle(row.id)}');
    expect(screen).toContain('accessibilityState={{ expanded: row.open }}');
  });
});

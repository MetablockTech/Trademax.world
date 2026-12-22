/**
 * The Brokers screen — MetaTrader's "+" list.
 *
 * The layout is copied from MetaTrader; what these tests hold still is that
 * every control on it does something real, and that the blue line under
 * each broker is a true statement about it rather than a filled slot.
 */
import fs from 'fs';
import path from 'path';

import { domainOf, MT_PALETTE } from '@/components/brokers/mtPalette';

const SRC = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');
const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

describe('the blue line: the broker website, as a link reads', () => {
  it('strips the scheme, www and any path', () => {
    expect(domainOf('https://www.exness.com/en/')).toBe('exness.com');
    expect(domainOf('https://dhan.co')).toBe('dhan.co');
    expect(domainOf('https://smartapi.angelone.in')).toBe('smartapi.angelone.in');
  });

  it('accepts a bare domain', () => {
    expect(domainOf('binance.com')).toBe('binance.com');
  });

  it('is null when there is no website, so the row falls back to the code', () => {
    expect(domainOf(null)).toBeNull();
    expect(domainOf(undefined)).toBeNull();
    expect(domainOf('')).toBeNull();
    const screen = code(read('screens/brokers/BrokerCatalogueScreen.tsx'));
    expect(screen).toContain('const domain = domainOf(broker.website) ?? broker.code;');
  });

  it('every broker in the registry that has a website yields a domain', () => {
    // Read from the backend descriptors themselves, so a malformed URL added
    // there shows up here as a missing blue line.
    const brokersDir = path.join(__dirname, '../../../backend/src/brokers');
    const sites: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) {
          for (const m of fs.readFileSync(full, 'utf8').matchAll(/website:\s*'([^']+)'/g)) {
            if (m[1]) sites.push(m[1]);
          }
        }
      }
    };
    walk(brokersDir);
    expect(sites.length).toBeGreaterThan(10);
    for (const site of sites) {
      expect({ site, domain: domainOf(site) }).toEqual({ site, domain: expect.any(String) });
    }
  });
});

describe('the Brokers screen', () => {
  const screen = code(read('screens/brokers/BrokerCatalogueScreen.tsx'));

  it('opens the login form from a row', () => {
    expect(screen).toContain("navigation.navigate('ConnectBroker', { broker: code })");
  });

  it('gives the (i) a job: the broker details sheet', () => {
    expect(screen).toContain('onInfo={setInfoFor}');
    expect(screen).toContain('<BrokerInfoSheet');
  });

  it("sends CAN'T FIND YOUR BROKER? to support, who can enable one", () => {
    expect(screen).toContain("onPress={() => navigation.navigate('Helpdesk')}");
  });

  it('says a broker is already linked before the tap replaces its login', () => {
    expect(screen).toContain("'  ·  Linked'");
  });

  it('does not count a disconnected account as linked', () => {
    expect(screen).toContain("connections.filter((c) => c.status !== 'DISCONNECTED')");
  });

  it('keeps the results above the keyboard', () => {
    expect(screen).toContain('<KeyboardAvoider>');
    expect(screen).toContain('keyboard.visible ? null :');
  });
});

describe('one palette for both MetaTrader screens', () => {
  it('both screens read it from the same place', () => {
    for (const f of ['screens/brokers/BrokersScreen.tsx', 'screens/brokers/BrokerCatalogueScreen.tsx']) {
      expect({ f, uses: read(f).includes("from '@/components/brokers/mtInk'") }).toEqual({ f, uses: true });
    }
  });

  it('dark is a black page with lifted grey tiles and one link blue', () => {
    expect(MT_PALETTE.dark.page).toBe('#000000');
    expect(MT_PALETTE.dark.card).not.toBe(MT_PALETTE.dark.page);
    expect(MT_PALETTE.dark.link).toBe('#4C9AFF');
  });
});

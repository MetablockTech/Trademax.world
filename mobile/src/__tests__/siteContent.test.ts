import fs from 'fs';
import path from 'path';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/api/client', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn() }));
// At runtime Expo hands the app its app.json as expoConfig; jest-expo does not.
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: require('../../app.json').expo } }));

/* eslint-disable import/first */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { adaptBrand, adaptServiceTimes } from '@/api/cms.api';
import { get } from '@/api/client';
import { usdInrRate, resetFxCache } from '@/api/fx.api';
import { ENV } from '@/constants/env';
import {
  FX_COLD_START_USD_INR,
  _resetUsdInrMemory,
  knownUsdInr,
  rememberUsdInr,
  usdInrOr,
} from '@/services/fxMemory';
import { startFxPersistence } from '@/services/fxPersist';
import { SERVICE_TIMES_DEFAULTS, appName, useSiteContentStore } from '@/store/siteContentStore';
import { rateOr } from '@/utils/funds';
import { rollUpWallets } from '@/utils/walletTotals';
/* eslint-enable import/first */

/**
 * Phase 5 — what was written into the app is now the admin's, or the
 * server's: the brand (Footer Settings), the service times (Service Times),
 * and the USD→INR fallback (the last rate the server gave).
 */

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const mockGet = get as jest.Mock;

/** Every .ts/.tsx under a folder, tests excluded. */
const filesUnder = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== '__tests__') walk(full);
      } else if (/\.(tsx?|jsx?)$/.test(e.name)) out.push(full);
    }
  };
  walk(dir);
  return out;
};

describe('service times', () => {
  it("start from the server's defaults", () => {
    const backend = read('backend/src/controllers/cmsPageController.js');
    const block = /SERVICE_TIMES_DEFAULTS = Object\.freeze\(\{([^}]+)\}\)/.exec(backend)?.[1] ?? '';
    const server = Object.fromEntries([...block.matchAll(/(\w+): '([^']+)'/g)].map((m) => [m[1], m[2]]));
    expect(server).toEqual(SERVICE_TIMES_DEFAULTS);
  });

  it('a blank or missing field keeps its default', () => {
    expect(adaptServiceTimes({ supportReply: ' 1 hour ', depositReview: '', withdrawalProcessing: 7 })).toEqual({ supportReply: '1 hour' });
  });

  it('no screen in the app writes a turnaround of its own any more', () => {
    const TIMES = /2[-–]4 hours|1[-–]24 hours|within 24 hours/;
    const offenders = filesUnder(path.join(__dirname, '..'))
      .filter((f) => !f.endsWith('siteContentStore.ts'))
      .filter((f) => TIMES.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('the brand', () => {
  it("is the admin's footer brand; an uploaded logo becomes a full URL", () => {
    expect(adaptBrand({ links: [], config: { brand: ' Acme Markets ', logoUrl: '/uploads/logo.png' } })).toEqual({
      name: 'Acme Markets',
      logoUrl: `${ENV.webOrigin}/uploads/logo.png`,
    });
    expect(adaptBrand({ config: { brand: 'Acme', logoUrl: '' } })).toEqual({ name: 'Acme', logoUrl: null });
    // No name → keep what the app had, never a blank header.
    expect(adaptBrand({ config: { brand: '  ' } })).toBeNull();
  });

  it('nothing in the app names the brand itself', () => {
    const offenders = filesUnder(path.join(__dirname, '..')).filter((f) => /ForexMT5|TradeMaxPro/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
    expect(read('mobile/src/screens/auth/LoginScreen.tsx')).not.toContain('title="Terminal"');
  });

  it("before anything is fetched it is the app's own name, from app.json", () => {
    const app = JSON.parse(read('mobile/app.json')) as { expo: { name: string } };
    expect(appName()).toBe(app.expo.name);
  });
});

describe('the site content store', () => {
  beforeEach(async () => {
    mockGet.mockReset();
    await AsyncStorage.clear();
    useSiteContentStore.setState({ brand: { name: appName(), logoUrl: null }, serviceTimes: SERVICE_TIMES_DEFAULTS, hydrated: false });
  });

  it("refreshes from the server, keeps it for the next launch, and the next launch starts with it", async () => {
    mockGet.mockImplementation((url: string) =>
      Promise.resolve(url === '/api/cms/service-times' ? { supportReply: '1 hour' } : { links: [], config: { brand: 'Acme Markets' } }));
    await useSiteContentStore.getState().refresh();
    expect(useSiteContentStore.getState().brand.name).toBe('Acme Markets');
    expect(useSiteContentStore.getState().serviceTimes).toEqual({ ...SERVICE_TIMES_DEFAULTS, supportReply: '1 hour' });

    useSiteContentStore.setState({ brand: { name: 'Terminal', logoUrl: null }, serviceTimes: SERVICE_TIMES_DEFAULTS, hydrated: false });
    await useSiteContentStore.getState().hydrate();
    expect(useSiteContentStore.getState().brand.name).toBe('Acme Markets');
    expect(useSiteContentStore.getState().serviceTimes.supportReply).toBe('1 hour');
  });

  it('one half failing does not freeze the other', async () => {
    mockGet.mockImplementation((url: string) =>
      (url === '/api/cms/service-times' ? Promise.resolve({ withdrawalProcessing: '2 days' }) : Promise.reject(new Error('down'))));
    await useSiteContentStore.getState().refresh();
    expect(useSiteContentStore.getState().serviceTimes.withdrawalProcessing).toBe('2 days');
    expect(useSiteContentStore.getState().brand.name).toBe(appName());
  });

  it('a damaged cache never blanks a label', async () => {
    await AsyncStorage.setItem('terminal.site.v1', JSON.stringify({ brand: { name: '' }, serviceTimes: { supportReply: 5, depositReview: ' ' } }));
    await useSiteContentStore.getState().hydrate();
    expect(useSiteContentStore.getState().brand.name).toBe(appName());
    expect(useSiteContentStore.getState().serviceTimes).toEqual(SERVICE_TIMES_DEFAULTS);
  });

  it('survives sign-out — it is the platform’s, not the trader’s', () => {
    expect(read('mobile/src/store/sessionReset.ts')).not.toContain('siteContent');
  });
});

describe('the USD→INR fallback', () => {
  beforeEach(async () => {
    mockGet.mockReset();
    _resetUsdInrMemory();
    resetFxCache();
    await AsyncStorage.clear();
  });

  it('a live rate wins; else the last real one; only then the cold start', () => {
    expect(usdInrOr(95.5)).toBe(95.5);
    expect(usdInrOr(null)).toBe(FX_COLD_START_USD_INR);
    rememberUsdInr(91.2);
    expect(usdInrOr(null)).toBe(91.2);
    expect(usdInrOr(0)).toBe(91.2);
    expect(rateOr(undefined)).toBe(91.2);
    // A multi-currency roll-up falls back the same way.
    expect(rollUpWallets([{ currency: 'INR', balance: '912' }, { currency: 'USD', balance: '10' }], { baseCurrency: 'USD' }).balance).toBeCloseTo(20, 9);
    rememberUsdInr(Number.NaN);
    expect(knownUsdInr()).toBe(91.2);
  });

  it("the server's rate is remembered; a failed lookup uses it, not a made-up number", async () => {
    mockGet.mockResolvedValueOnce({ rate: 94.1 });
    expect(await usdInrRate()).toBe(94.1);
    expect(knownUsdInr()).toBe(94.1);
    resetFxCache();
    mockGet.mockRejectedValueOnce(new Error('offline'));
    expect(await usdInrRate()).toBe(94.1);
  });

  it('is kept on the device across launches', async () => {
    await AsyncStorage.setItem('terminal.fx.usdinr.v1', '92.75');
    await startFxPersistence();
    expect(knownUsdInr()).toBe(92.75);
    rememberUsdInr(93.5);
    await new Promise((r) => setTimeout(r, 0));
    expect(await AsyncStorage.getItem('terminal.fx.usdinr.v1')).toBe('93.5');
  });
});

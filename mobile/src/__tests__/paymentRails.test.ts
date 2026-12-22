/**
 * The app offered payment rails the admin had switched off.
 *
 * Deposit and Withdraw each carried a hardcoded `['UPI','BANK','CRYPTO']`.
 * The settings document those rails live in has an `enabled` switch per rail
 * for money in, a separate `withdrawalEnabled` for money out, two more fixed
 * rails the app had never heard of (Skrill, Neteller), and a `custom` array an
 * admin can add to. The app read none of it, so:
 *
 *   • a rail switched OFF was still offered, and a payment sent down it has
 *     no one watching for it;
 *   • Skrill and Neteller were unreachable although the server publishes
 *     instructions for them;
 *   • a rail an admin added could never appear.
 *
 * And the instructions were flattened whole, so a trader paying by UPI was
 * shown the bank account and the crypto address underneath it.
 *
 * The web client has always read these flags. This is the app catching up, so
 * the fixture below is the shape the server actually returns.
 */
import fs from 'fs';
import path from 'path';

import { DEFAULT_RAILS, walletApi } from '@/api/wallet.api';
import * as client from '@/api/client';

const SRC = path.join(__dirname, '..');
const BACKEND = path.join(__dirname, '../../../backend/src');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');

const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

/** The admin document, with one rail closed each way and one custom rail. */
const SETTINGS = {
  UPI: { upiId: 'desk@bank', payeeName: 'Trading Desk', note: '', qr: '' },
  BANK: {
    accountName: 'Trading Desk',
    accountNumber: '5566778899',
    ifsc: 'HDFC0001234',
    bankName: 'HDFC',
    note: '',
    withdrawalEnabled: false,
  },
  CRYPTO: { address: 'T'.repeat(34), network: 'TRC20', note: '', qr: '', enabled: false, withdrawalEnabled: true },
  SKRILL: { email: 'pay@desk.example', note: '' },
  NETELLER: { email: 'nt@desk.example', note: '' },
  custom: [
    { id: 'c1', label: 'Wise transfer', iban: 'GB33BUKB20201555555555', enabled: true },
    { id: 'c2', label: 'Closed rail', iban: 'X', enabled: false },
    { id: 'c3', label: '', iban: 'Y', enabled: true },
  ],
};

const rails = async () => {
  jest.spyOn(client, 'get').mockResolvedValue(SETTINGS as never);
  return walletApi.paymentRails();
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('reading the admin settings', () => {
  it('finds every fixed rail the server publishes, not three of them', async () => {
    const r = await rails();
    expect(r.map((x) => x.id)).toEqual([
      'UPI',
      'BANK',
      'CRYPTO',
      'SKRILL',
      'NETELLER',
      'Wise transfer',
      'Closed rail',
    ]);
  });

  it('honours the deposit switch', async () => {
    const r = await rails();
    // CRYPTO is enabled:false in the fixture.
    expect(r.find((x) => x.id === 'CRYPTO')?.depositEnabled).toBe(false);
    expect(r.find((x) => x.id === 'UPI')?.depositEnabled).toBe(true);
    expect(r.find((x) => x.id === 'Closed rail')?.depositEnabled).toBe(false);
  });

  it('treats withdrawal as a SEPARATE decision from deposit', async () => {
    const r = await rails();
    const bank = r.find((x) => x.id === 'BANK');
    // Bank still takes deposits; it just does not pay out.
    expect({ in: bank?.depositEnabled, out: bank?.withdrawalEnabled }).toEqual({
      in: true,
      out: false,
    });
    const crypto = r.find((x) => x.id === 'CRYPTO');
    // And the reverse: closed for deposits, open for payouts.
    expect({ in: crypto?.depositEnabled, out: crypto?.withdrawalEnabled }).toEqual({
      in: false,
      out: true,
    });
  });

  it('reads an absent WITHDRAWAL flag as the deposit one — the shared rule', async () => {
    // backend utils/paymentMethods railEnabled, mirrored by the web: a document
    // saved before the withdrawal switch existed had one switch for both ways.
    jest.spyOn(client, 'get').mockResolvedValue({ CRYPTO: { enabled: false }, BANK: { enabled: true } } as never);
    const r = await walletApi.paymentRails();
    expect(r.find((x) => x.id === 'CRYPTO')?.withdrawalEnabled).toBe(false);
    expect(r.find((x) => x.id === 'BANK')?.withdrawalEnabled).toBe(true);
  });

  it('reads an absent flag as on', async () => {
    // A settings document written before these flags existed must not read as
    // every rail being closed.
    const r = await rails();
    const skrill = r.find((x) => x.id === 'SKRILL');
    expect({ in: skrill?.depositEnabled, out: skrill?.withdrawalEnabled }).toEqual({
      in: true,
      out: true,
    });
  });

  it('never offers a custom rail as a payout destination', async () => {
    // Nothing pays out to one — it is a way in.
    const r = await rails();
    expect(r.find((x) => x.id === 'Wise transfer')?.withdrawalEnabled).toBe(false);
  });

  it('skips a custom rail with no label, which is what would be posted', async () => {
    const r = await rails();
    expect(r.some((x) => x.id === '')).toBe(false);
  });

  it('keeps each rail instructions to itself', async () => {
    const r = await rails();
    const upi = r.find((x) => x.id === 'UPI');
    // The web's own rows and labels (Wallet.jsx InlineDepositFlow), blanks dropped.
    expect(upi?.rows).toEqual([
      { label: 'UPI ID', value: 'desk@bank', copy: true },
      { label: 'Beneficiary', value: 'Trading Desk', copy: false },
    ]);
    // FAILS against the first adapter, which flattened the WHOLE document into
    // one list — so this rail carried the bank account and the crypto address.
    const text = JSON.stringify(upi?.rows);
    expect(text).not.toContain('5566778899');
    expect(text).not.toContain('T'.repeat(34));
  });

  it('does not print switches as though they were payment details', async () => {
    const r = await rails();
    const bank = r.find((x) => x.id === 'BANK');
    expect(JSON.stringify(bank?.rows)).not.toContain('withdrawalEnabled');
    // But the real fields survive, under the web's labels.
    expect(bank?.rows.map((d) => d.label)).toEqual(['Beneficiary', 'Bank A/C', 'IFSC', 'Bank']);
  });

  it('offers the fixed rails even when the admin configured nothing — as the web does', async () => {
    // The web offers a fixed rail unless it is switched OFF
    // (`payDetails?.[id]?.enabled !== false`), and says its details are not
    // set up yet. Hiding it here would make the two apps offer different ways
    // to pay from the same settings.
    jest.spyOn(client, 'get').mockResolvedValue({} as never);
    const r = await walletApi.paymentRails();
    expect(r.map((x) => x.id)).toEqual(['UPI', 'BANK', 'CRYPTO', 'SKRILL', 'NETELLER']);
    expect(r.every((x) => x.depositEnabled && x.rows.length === 0)).toBe(true);
  });

  it('has a fallback set for when nothing loaded at all', () => {
    // An empty list means the read failed or nothing was configured far more
    // often than it means an admin closed every way to fund an account.
    expect(DEFAULT_RAILS.map((r) => r.id)).toEqual([
      'UPI',
      'BANK',
      'CRYPTO',
      'SKRILL',
      'NETELLER',
    ]);
    expect(DEFAULT_RAILS.every((r) => r.depositEnabled && r.rows.length === 0)).toBe(true);
  });

  it("reads a custom rail's rows from its `fields`, as the admin screen writes them", async () => {
    jest.spyOn(client, 'get').mockResolvedValue({
      custom: [
        {
          id: 'c9',
          label: 'Wise',
          enabled: true,
          min: 25,
          note: 'Put your user ID in the reference.',
          qr: 'data:image/png;base64,AAAA',
          fields: [
            { label: 'IBAN', value: 'GB33BUKB20201555555555', copy: true },
            { label: 'Name', value: 'Desk Ltd', copy: false },
            { label: 'Empty', value: '   ', copy: true },
          ],
        },
      ],
    } as never);
    const wise = (await walletApi.paymentRails()).find((x) => x.id === 'Wise');
    // FAILS against the first adapter, which printed the array as
    // "[object Object],[object Object]" and the QR as a wall of base64.
    expect(wise?.rows).toEqual([
      { label: 'IBAN', value: 'GB33BUKB20201555555555', copy: true },
      { label: 'Name', value: 'Desk Ltd', copy: false },
    ]);
    expect(wise?.note).toBe('Put your user ID in the reference.');
    expect(wise?.qr).toBe('data:image/png;base64,AAAA');
    expect(wise?.min).toBe(25);
    expect(JSON.stringify(wise?.rows)).not.toContain('base64');
  });

  it('shows a QR only when it is actually an image', async () => {
    jest.spyOn(client, 'get').mockResolvedValue({ UPI: { upiId: 'a@b', qr: 'javascript:alert(1)' } } as never);
    const upi = (await walletApi.paymentRails()).find((x) => x.id === 'UPI');
    expect(upi?.qr).toBeNull();
  });
});

describe('the contract with the server', () => {
  const settings = fs.readFileSync(
    path.join(BACKEND, 'services/systemSettings.service.js'),
    'utf8',
  );

  it('the setting still carries the five fixed rails this reads', () => {
    for (const rail of ['UPI:', 'BANK:', 'CRYPTO:', 'SKRILL:', 'NETELLER:']) {
      expect({ rail, present: settings.includes(rail) }).toEqual({ rail, present: true });
    }
  });

  it('deposit method is a free string, so a custom rail label is postable', () => {
    const models = fs.readFileSync(path.join(BACKEND, 'models/index.js'), 'utf8');
    expect(models).toMatch(/method: String, \/\/ 'BANK', 'UPI', 'CRYPTO'/);
  });
});

describe('the screens', () => {
  const DEPOSIT = 'screens/funds/views/DepositView.tsx';
  const RULES = 'utils/funds.ts';

  it('the deposit wizard no longer hardcodes a method list', () => {
    const src = code(read(DEPOSIT));
    // FAILS against the old screen, which had exactly this.
    expect(src).not.toMatch(/value: 'CRYPTO', label: 'Crypto'/);
    expect(src).toContain('depositMethods(');
    expect(code(read(RULES))).toContain('.filter((r) => r.depositEnabled)');
  });

  it('the deposit wizard shows only the chosen rail instructions', () => {
    const src = code(read(DEPOSIT));
    expect(src).toContain('<PayToCard rail={chosen?.rail ?? null}');
  });

  it('the deposit wizard moves off a rail that has been closed', () => {
    // Otherwise the form keeps submitting a method the admin stopped taking.
    const src = code(read(DEPOSIT));
    expect(src).toContain('if (methods.some((m) => m.id === method)) return;');
  });

  it('the deposit wizard still offers something when nothing loaded', () => {
    // Degrading CLOSED here would mean a failed settings read blocks every
    // deposit. The web client degrades open; so does this.
    const src = code(read(DEPOSIT));
    expect(src).toContain('depositMethods(railsLoaded ? rails : DEFAULT_RAILS)');
  });

  it('payouts filter their rails on the PAYOUT flag', () => {
    const src = code(read(RULES));
    const fn = /export const openPayoutTypes[\s\S]*?\n\};/.exec(src)?.[0] ?? '';
    expect(fn).toContain('rail.withdrawalEnabled');
    expect(fn).not.toContain('depositEnabled');
  });

  it('payouts keep every rail when the settings did not load', () => {
    // An unreadable setting must not read as "every payout rail is closed".
    const src = code(read(RULES));
    expect(src).toContain('if (rails.length === 0) return [...PAYOUT_TYPES];');
  });
});

/**
 * Every mobile withdrawal was refused.
 *
 * The screen asked for a UPI id, or a bank account and IFSC, or a crypto
 * address, and posted them with the withdrawal. The server discards all of
 * them: it resolves the destination from a saved, VERIFIED row, and when the
 * request names none it throws WITHDRAWAL_METHOD_REQUIRED before anything
 * else happens. So the form collected an account number, sent it over the
 * wire, and the withdrawal failed anyway — every time.
 *
 * The web client sends `withdrawalMethodId`. Mobile did not send it at all.
 *
 * This is a CONTRACT test: it reads the SERVER'S OWN SOURCE, because a
 * mismatch between two repositories is precisely what neither side's unit
 * tests can see — and this particular mismatch is money leaving an account.
 */
import fs from 'fs';
import path from 'path';

import { walletApi } from '@/api/wallet.api';
import * as client from '@/api/client';

const SRC = path.join(__dirname, '..');
const BACKEND = path.join(__dirname, '../../../backend/src');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');
const readBackend = (p: string): string => fs.readFileSync(path.join(BACKEND, p), 'utf8');

/** Source with comment lines stripped — these files document the old bug. */
const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

/** The withdraw wizard — a view of the Funds hub since it became the web's Wallet page. */
const SCREEN = 'screens/funds/views/WithdrawView.tsx';
/** Where the verified-only and INR-only rules live now, shared by all three withdrawal forms. */
const RULES = 'utils/funds.ts';
const METHODS = 'components/funds/WithdrawalMethods.tsx';

afterEach(() => {
  jest.restoreAllMocks();
});

describe('what a withdrawal posts', () => {
  it('names the destination by id', async () => {
    const post = jest.spyOn(client, 'post').mockResolvedValue(undefined as never);

    await walletApi.createWithdrawal({
      accountId: 'acc1',
      currency: 'INR',
      amount: '500.00',
      method: 'UPI',
      withdrawalMethodId: 'wm_123',
    });

    const [, payload] = post.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.withdrawalMethodId).toBe('wm_123');
  });

  it('sends no destination fields at all', async () => {
    const post = jest.spyOn(client, 'post').mockResolvedValue(undefined as never);
    await walletApi.createWithdrawal({
      accountId: 'acc1',
      currency: 'INR',
      amount: '500.00',
      method: 'UPI',
      withdrawalMethodId: 'wm_123',
    });
    const [, payload] = post.mock.calls[0] as [string, Record<string, unknown>];

    // FAILS against the old code, which put every one of these in the body.
    for (const field of [
      'upiId',
      'bankAccountNumber',
      'bankIFSC',
      'bankAccountHolderName',
      'bankName',
      'cryptoAddress',
      'cryptoNetwork',
      'destination',
      'whitelistId',
    ]) {
      expect({ field, sent: field in payload }).toEqual({ field, sent: false });
    }
  });

  it('keeps the amount a string', async () => {
    // A float round-trip loses cents, and this is the figure that leaves.
    const post = jest.spyOn(client, 'post').mockResolvedValue(undefined as never);
    await walletApi.createWithdrawal({
      accountId: 'acc1',
      currency: 'USD',
      amount: '1000.10',
      method: 'CRYPTO',
      withdrawalMethodId: 'wm_9',
    });
    const [, payload] = post.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.amount).toBe('1000.10');
  });
});

describe('registering a destination', () => {
  it('uses the field names the server validator reads', async () => {
    const post = jest.spyOn(client, 'post').mockResolvedValue({} as never);

    await walletApi.createWithdrawalMethod({
      type: 'CRYPTO',
      network: 'TRC20',
      walletAddress: 'T'.repeat(34),
    });

    const [url, payload] = post.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toContain('/wallet/withdrawal-methods');
    // `walletAddress`/`network`, NOT the withdrawal form's `cryptoAddress`/
    // `cryptoNetwork` — a near-miss is refused as an invalid method.
    expect(payload).toEqual({ type: 'CRYPTO', network: 'TRC20', walletAddress: 'T'.repeat(34) });
  });

  it('sends a bank row under the keys the validator checks', async () => {
    const post = jest.spyOn(client, 'post').mockResolvedValue({} as never);
    await walletApi.createWithdrawalMethod({
      type: 'BANK',
      accountHolderName: 'A Trader',
      accountNumber: '123456789',
      ifsc: 'HDFC0001234',
    });
    const [, payload] = post.mock.calls[0] as [string, Record<string, unknown>];
    expect(Object.keys(payload).sort()).toEqual(
      ['accountHolderName', 'accountNumber', 'ifsc', 'type'].sort(),
    );
  });
});

describe('the contract with the server', () => {
  const controller = readBackend('controllers/walletController.js');
  const gate = readBackend('utils/verifiedDestination.js');
  const methodController = readBackend('controllers/withdrawalMethodController.js');

  it('the withdrawal endpoint still resolves the destination from the database', () => {
    expect(controller).toContain('resolveVerifiedMethod');
    expect(controller).toContain('withdrawalMethodId');
  });

  it('it still refuses a request that names no saved method', () => {
    expect(gate).toContain("'WITHDRAWAL_METHOD_REQUIRED'");
  });

  it('only a VERIFIED row may receive money', () => {
    const model = readBackend('models/WithdrawalMethod.js');
    expect(model).toContain("return this.status === 'VERIFIED';");
    // Which is exactly what every withdrawal form's picker filters on.
    expect(code(read(RULES))).toContain("m.status === 'VERIFIED'");
    expect(code(read(METHODS))).toContain('verifiedMethods(methods, allowTypes)');
  });

  it('the rail comes from the saved row, not from the request', () => {
    // So `method` in the payload is a label, never a choice — and the screen
    // takes it off the chosen row rather than from a control.
    // rail(): a CUSTOM row's rail is its methodKey — still the saved row's.
    expect(controller).toContain('const incomingMethod = wmDoc ? wmDoc.rail() :');
    expect(code(read(SCREEN))).toContain('chosen?.type');
  });

  it('UPI and BANK are still INR-only, which the screen says before submit', () => {
    expect(controller).toMatch(/withdrawals are only available for INR/);
    expect(code(read(RULES))).toContain("type === 'UPI' || type === 'BANK'");
    expect(code(read(SCREEN))).toMatch(/settles in INR only/);
  });

  it('the add-method validator still reads walletAddress and network', () => {
    expect(methodController).toContain('b.walletAddress');
    expect(methodController).toContain('b.network');
    expect(methodController).toContain('b.accountHolderName');
    expect(methodController).toContain('b.ifsc');
  });

  it('a new method starts PENDING, which the screen does not treat as usable', () => {
    expect(methodController).toContain("status: 'PENDING'");
    expect(code(read(METHODS))).toMatch(/Awaiting verification/);
  });
});

describe('the screen', () => {
  const src = code(read(SCREEN));

  it('no longer builds a destination into the withdrawal', () => {
    // Narrowed to the submitWithdrawal CALL, not the whole file: the same
    // field names appear again further down, where they register a
    // destination — which is the point of the fix, not a leftover.
    const call = /submitWithdrawal\(\{([\s\S]*?)\n      \}\)/.exec(src);
    expect(call).not.toBeNull();
    const payload = call?.[1] ?? '';

    // FAILS against the old screen, which spread every one of these in here.
    for (const field of [
      'upiId',
      'bankAccountNumber',
      'bankIFSC',
      'bankAccountHolderName',
      'bankName',
      'cryptoAddress',
      'cryptoNetwork',
    ]) {
      expect({ field, inPayload: payload.includes(field) }).toEqual({ field, inPayload: false });
    }

    // And what it DOES carry.
    expect(payload).toContain('withdrawalMethodId:');
    expect(payload).toContain('chosen?.id');
  });

  it('will not submit without a chosen destination', () => {
    expect(src).toContain('!!chosen');
  });

  it('keeps its inputs above the keyboard', () => {
    // It renders inside the Funds hub's scroll, which carries the avoider.
    expect(read('screens/funds/FundsScreen.tsx')).toContain('<KeyboardAvoider>');
  });
});

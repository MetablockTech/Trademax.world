import fs from 'fs';
import path from 'path';

jest.mock('@/api/client', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn() }));

/* eslint-disable import/first */
import { adaptUser, authApi } from '@/api/auth.api';
import { post } from '@/api/client';
import {
  COUNTRY_OPTIONS,
  passwordStrength,
  registerRefusalField,
  resetMustRestart,
  sanitize,
  serialiseRegister,
  v,
  validateLogin,
  validateRegister,
  needsTwoFactor,
  RESEND_COOLDOWN_SEC,
} from '@/utils/authForms';
/* eslint-enable import/first */

/**
 * Sign-in, sign-up and the resets — the form rules pinned case by case, and
 * the request bodies checked against the server's handlers.
 */

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const AUTH_CTRL = read('backend/src/controllers/authController.js');
const OTP_CTRL = read('backend/src/controllers/passwordResetOtpController.js');
const AUTH_ROUTES = read('backend/src/routes/auth.js');
const USER_MODEL = read('backend/src/models/User.js');

describe('the form rules', () => {
  it('email', () => {
    expect(v.email('')).toBe('Email is required');
    expect(v.email(' Mixed@Example.COM ')).toBeNull();
    expect(v.email('a@b.co')).toBeNull();
    for (const s of ['bad@', 'u@x.c', 'a b@c.co']) expect(v.email(s)).toBe('Enter a valid email address');
    expect(v.email(`${'x'.repeat(250)}@b.co`)).toBe('Email is too long');
  });

  it('names — letters in any script, hyphens and apostrophes, at most 50', () => {
    expect(v.firstName('')).toBe('First name is required');
    for (const s of ['John', "O'Brien-Smith", 'José', '李', 'x'.repeat(50)]) expect(v.firstName(s)).toBeNull();
    for (const s of ['John123', 'x'.repeat(51)]) expect(v.firstName(s)).toBe('Letters, hyphens, and apostrophes only');
    expect(v.lastName('')).toBeNull();
    expect(v.lastName('John123')).toBe('Letters, hyphens, and apostrophes only');
  });

  it('phone (optional) and country', () => {
    expect(v.phone('')).toBeNull();
    expect(v.phone('+919876543210')).toBeNull();
    for (const s of ['98765 43210', '+12', '++91-98765']) expect(v.phone(s)).toBe('Enter 7–15 digits (optional + prefix)');
    expect(v.country('')).toBe('Pick a country');
    expect(v.country('IN')).toBeNull();
    for (const s of ['in', 'IND']) expect(v.country(s)).toBe('Invalid country code');
    // No referral-code rule: the Partner / IB program is switched off.
    expect('referralCode' in v).toBe(false);
  });

  it('the 2FA code and the backup code', () => {
    expect(v.totp('')).toBe('Enter the 6-digit code');
    for (const s of ['123456', '12 34 56']) expect(v.totp(s)).toBeNull();
    expect(v.totp('12345')).toBe('Code must be 6 digits');
    expect(v.backupCode('')).toBe('Enter your backup code');
    for (const s of ['abcd-1234', 'ABCD1234']) expect(v.backupCode(s)).toBeNull();
    for (const s of ['ABCD1234X', 'ABCD-123']) expect(v.backupCode(s)).toBe('Format: XXXX-XXXX');
  });

  it("v.password, loose and strict, and the confirm — never shorter than the server's minimum", () => {
    expect(AUTH_CTRL).toContain('if (password.length < 8)');
    expect(v.password('')).toBe('Password is required');
    expect(v.password('x'.repeat(7))).toBe('At least 8 characters');
    expect(v.password('x'.repeat(8))).toBeNull();
    expect(v.password('x'.repeat(129))).toBe('Password is too long');
    expect(v.password('password')).toBeNull();
    expect(v.password('password', { strict: true })).toBe('Mix letters, numbers, and a symbol');
    expect(v.password('Password1', { strict: true })).toBeNull();
    expect(v.passwordConfirm('', 'Password1!')).toBe('Confirm your password');
    expect(v.passwordConfirm('Password1', 'Password1!')).toBe('Passwords do not match');
    expect(v.passwordConfirm('Password1!', 'Password1!')).toBeNull();
  });

  it('sanitize, run on every keystroke', () => {
    expect(sanitize.email(' ab cd@EX.com ')).toBe('abcd@ex.com');
    expect(sanitize.name('Jo3hn! Doe')).toBe('John Doe');
    expect(sanitize.name('x'.repeat(51))).toBe('x'.repeat(50));
    expect('referralCode' in sanitize).toBe(false);
    expect(sanitize.totp('12a34b56c7')).toBe('123456');
    expect(sanitize.backupCode('abcd1234ef')).toBe('ABCD-1234');
    expect(sanitize.backupCode('ab')).toBe('AB');
  });

  it("sanitize.phone leaves a number in the form the server's duplicate check stores", () => {
    // authController.register normalises the phone before it looks for a
    // duplicate; a number the app sends must already be in that form.
    const block = /(const rawPhone = [\s\S]*?: '';)/.exec(AUTH_CTRL)?.[1];
    expect(block).toBeTruthy();
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const server = new Function('phone', `${block}\nreturn normalizedPhone;`) as (p: string) => string;
    for (const s of ['+91 (987) 654-3210', '98765 43210', '+919876543210', '++91-98765', '']) {
      expect([s, sanitize.phone(s)]).toEqual([s, server(s)]);
    }
    expect(sanitize.phone('+91 (987) 654-3210')).toBe('+919876543210');
  });

  it('the country list: unique ISO alpha-2 codes, stored by the server as picked', () => {
    // authController.register keeps String(country).trim().toUpperCase().slice(0, 2).
    expect(AUTH_CTRL).toContain('String(country).trim().toUpperCase().slice(0, 2)');
    expect(COUNTRY_OPTIONS.length).toBeGreaterThan(30);
    expect(COUNTRY_OPTIONS[0]).toEqual({ code: 'IN', name: 'India' });
    const codes = COUNTRY_OPTIONS.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of COUNTRY_OPTIONS) {
      expect(c.code).toMatch(/^[A-Z]{2}$/);
      expect(c.name.trim()).not.toBe('');
      expect(v.country(c.code)).toBeNull();
    }
  });

  it('the strength meter: length earns two points, variety two more', () => {
    const cases: [string, number, string][] = [
      ['a', 0, 'Too short'],
      ['abcdefgh', 1, 'Weak'],
      ['abcdefgH', 2, 'Fair'],
      ['aaaaaaaaaaaaaaaa', 2, 'Fair'],
      ['Abcdefg1', 3, 'Strong'],
      ['Abcdefg1!', 3, 'Strong'],
      ['Abcdefghijk1!', 4, 'Excellent'],
    ];
    for (const [p, score, label] of cases) expect([p, passwordStrength(p)]).toEqual([p, { score, label }]);
    expect(passwordStrength('')).toEqual({ score: 0, label: 'Min 8 characters · mix letters, numbers, symbols' });
  });
});

describe('sign-up', () => {
  const form = {
    email: ' New@Example.COM ', password: 'Strong#Pass1', firstName: ' Asha ', lastName: '', phone: ' +919876543210 ',
    country: 'in',
  };

  it('sends only fields the server reads, trimmed and cased — and never a referral code', () => {
    expect(AUTH_CTRL).toContain('const { email, password, firstName, lastName, phone, country, referralCode } = req.body;');
    // The server ignores a referral code while the Partner / IB program is off.
    expect(AUTH_CTRL).toContain("require('../config/features').PARTNER_PROGRAM");
    expect(Object.keys(serialiseRegister(form)).sort()).toEqual(['country', 'email', 'firstName', 'lastName', 'password', 'phone']);
    expect(serialiseRegister(form)).toEqual({
      email: 'new@example.com', password: 'Strong#Pass1', firstName: 'Asha', lastName: '', phone: '+919876543210', country: 'IN',
    });
  });

  it('every refusal at once', () => {
    expect(validateRegister({ ...form, email: 'nope', password: 'password', firstName: '', country: '' })).toEqual({
      email: 'Enter a valid email address',
      password: 'Mix letters, numbers, and a symbol',
      firstName: 'First name is required',
      country: 'Pick a country',
    });
    expect(validateRegister({ ...form, country: 'IN' })).toEqual({});
  });

  it("a refusal lands on the field it is about — the server's own codes", () => {
    for (const code of ['DUPLICATE_EMAIL', 'DUPLICATE_PHONE']) expect(AUTH_CTRL).toContain(`'${code}'`);
    expect(registerRefusalField('DUPLICATE_EMAIL', 'x')).toEqual({ field: 'email', message: 'This email is already registered' });
    expect(registerRefusalField('DUPLICATE_PHONE', 'x')?.field).toBe('phone');
    expect(registerRefusalField('INVALID_REFERRAL_CODE', 'x')).toBeNull();
    expect(registerRefusalField('AML_BLOCKED', 'x')).toBeNull();
  });

  it('posts to the register route and signs in with what comes back', async () => {
    expect(AUTH_ROUTES).toContain("router.post('/register', c.register);");
    (post as jest.Mock).mockResolvedValueOnce({ accessToken: 'a', refreshToken: 'r', user: { _id: 'u1', email: 'new@example.com', role: 'USER', isEmailVerified: false } });
    const res = await authApi.register(serialiseRegister(form));
    expect((post as jest.Mock).mock.calls[0]![0]).toBe('/api/auth/register');
    expect(res).toMatchObject({ accessToken: 'a', refreshToken: 'r', user: { id: 'u1', emailVerified: false } });
  });
});

describe('sign-in', () => {
  it("sends the 2FA code under the name the server reads, and only when there is one", async () => {
    expect(AUTH_CTRL).toContain('const { email, password, twoFactorCode } = req.body;');
    expect(AUTH_CTRL).toContain("'2FA_REQUIRED'");
    const mockPost = post as jest.Mock;
    mockPost.mockReset();
    mockPost.mockResolvedValue({ accessToken: 'a', refreshToken: 'r', user: { _id: 'u', email: 'e', role: 'USER' } });
    await authApi.login({ email: 'e@x.com', password: 'p', twoFactorCode: '123456' });
    await authApi.login({ email: 'e@x.com', password: 'p' });
    expect(mockPost.mock.calls.map((c) => c[1])).toEqual([
      { email: 'e@x.com', password: 'p', twoFactorCode: '123456' },
      { email: 'e@x.com', password: 'p' },
    ]);
    expect(needsTwoFactor('2FA_REQUIRED')).toBe(true);
    expect(needsTwoFactor('INVALID_CREDENTIALS')).toBe(false);
  });

  it('checks the code the way it was asked for', () => {
    const base = { email: 'e@x.com', password: 'whatever1', twoFactorCode: '', show2FA: false, mode: 'totp' as const };
    expect(validateLogin(base)).toEqual({});
    expect(validateLogin({ ...base, show2FA: true })).toEqual({ twoFactor: 'Enter the 6-digit code' });
    expect(validateLogin({ ...base, show2FA: true, mode: 'backup', twoFactorCode: 'ABCD-1234' })).toEqual({});
    expect(validateLogin({ ...base, email: '', password: 'short' })).toEqual({ email: 'Email or Login ID is required', password: 'At least 8 characters' });
    // A Login ID from the broker's welcome message (User ID or account number) signs in too.
    expect(validateLogin({ ...base, email: 'usr100245' })).toEqual({});
    expect(validateLogin({ ...base, email: 'ta1a2b3c' })).toEqual({});
    expect(validateLogin({ ...base, email: 'no spaces!' })).toEqual({ email: 'Enter a valid email or Login ID' });
    expect(validateLogin({ ...base, email: 'bad@' })).toEqual({ email: 'Enter a valid email address' });
  });

  it("reads the server's isEmailVerified — Profile no longer calls every trader unverified", () => {
    expect(USER_MODEL).toContain('isEmailVerified: { type: Boolean, default: false },');
    expect(adaptUser({ email: 'e', role: 'USER', isEmailVerified: true }).emailVerified).toBe(true);
    expect(adaptUser({ email: 'e', role: 'USER', isEmailVerified: false }).emailVerified).toBe(false);
    expect(adaptUser({ email: 'e', role: 'USER' }).emailVerified).toBe(false);
  });
});

describe('the emailed-code reset', () => {
  it("follows the server's three routes and its restart codes", async () => {
    for (const r of ["'/forgot-password'", "'/verify-reset-otp'", "'/reset-password'", "'/password-reset/confirm'", "'/verify-email'"]) {
      expect(AUTH_ROUTES).toContain(`router.post(${r}`);
    }
    expect(OTP_CTRL).toContain("sendSuccess(res, { verified: true, resetToken });");
    expect(resetMustRestart('RESET_TOKEN_INVALID')).toBe(true);
    expect(resetMustRestart('RESET_NOT_VERIFIED')).toBe(true);
    expect(resetMustRestart('WEAK_PASSWORD')).toBe(false);
    // The server refuses another code inside its own cooldown; the countdown waits as long.
    expect(OTP_CTRL).toContain(`Number(process.env.PWD_OTP_RESEND_SEC) || ${RESEND_COOLDOWN_SEC};`);

    const mockPost = post as jest.Mock;
    mockPost.mockReset();
    mockPost.mockResolvedValueOnce({ message: 'If an account exists, an OTP has been sent.' });
    mockPost.mockResolvedValueOnce({ verified: true, resetToken: 'ticket' });
    mockPost.mockResolvedValueOnce({ ok: true, message: 'Password updated.' });
    expect(await authApi.forgotPassword('a@b.co')).toBe('If an account exists, an OTP has been sent.');
    expect(await authApi.verifyResetOtp('a@b.co', '123456')).toBe('ticket');
    expect(await authApi.resetPasswordWithOtp('ticket', 'New#Pass1')).toBe('Password updated.');
    expect(mockPost.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['/api/auth/forgot-password', { email: 'a@b.co' }],
      ['/api/auth/verify-reset-otp', { email: 'a@b.co', otp: '123456' }],
      ['/api/auth/reset-password', { resetToken: 'ticket', newPassword: 'New#Pass1' }],
    ]);
  });
});

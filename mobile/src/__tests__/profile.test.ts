import fs from 'fs';
import path from 'path';

jest.mock('@/api/client', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn() }));

/* eslint-disable import/first */
import { authApi } from '@/api/auth.api';
import { get, post, del } from '@/api/client';
import { kycApi } from '@/api/kyc.api';
import {
  KYC_DOC_TYPES,
  KYC_MAX_BYTES,
  KYC_MAX_DATA_URL,
  PASSWORD_RULES,
  changePasswordError,
  effectiveKycStatus,
  kycRowStatus,
  otpauthUri,
  passwordRulesPass,
  sanitizeTotp,
} from '@/utils/profile';
/* eslint-enable import/first */

/**
 * Profile → KYC, Security and Devices — the web's Profile.jsx, and the
 * server's own rules read from backend/src so the two cannot drift.
 */

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const COMPLIANCE = read('backend/src/controllers/complianceController.js');
const AUTH = read('backend/src/controllers/authController.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { validatePasswordStrength } = require(path.join(ROOT, 'backend/src/utils/passwordPolicy.js')) as {
  validatePasswordStrength: (p: string) => string | null;
};

const mockPost = post as jest.Mock;
const mockGet = get as jest.Mock;
const mockDel = del as jest.Mock;
beforeEach(() => {
  mockPost.mockReset();
  mockGet.mockReset();
  mockDel.mockReset();
});

describe('the password', () => {
  it('the checklist passes exactly the passwords the server accepts (backend/src/utils/passwordPolicy.js)', () => {
    for (const p of ['', 'short1!', 'alllowercase1!', 'ALLUPPERCASE1!', 'NoDigits!!', 'NoSpecial123', 'Good#Pass1', 'Ünïcode#Pass9', `A1!${'a'.repeat(130)}`]) {
      expect({ p, app: passwordRulesPass(p) }).toEqual({ p, app: validatePasswordStrength(p) === null });
    }
    expect(PASSWORD_RULES.map((r) => r.label)).toEqual([
      'At least 8 characters', 'One uppercase letter', 'One lowercase letter', 'One number', 'One special character',
    ]);
  });

  it('refuses in the web\'s order and words', () => {
    expect(changePasswordError('', 'Good#Pass1', 'Good#Pass1')).toBe('Enter your current password');
    expect(changePasswordError('old', 'weak', 'weak')).toBe('New password does not meet all requirements');
    expect(changePasswordError('old', 'Good#Pass1', 'Good#Pass2')).toBe('Passwords do not match');
    expect(changePasswordError('old', 'Good#Pass1', 'Good#Pass1')).toBeNull();
  });

  it('sends this device\'s refresh token so the server keeps this session and signs out the rest', async () => {
    expect(AUTH).toContain('const { currentPassword, newPassword, keepRefreshToken } = req.body;');
    mockPost.mockResolvedValue({ message: 'Password changed.' });
    await expect(authApi.changePassword('Old#Pass1', 'New#Pass1', 'rt-123')).resolves.toBe('Password changed.');
    expect(mockPost).toHaveBeenCalledWith('/api/auth/change-password', { currentPassword: 'Old#Pass1', newPassword: 'New#Pass1', keepRefreshToken: 'rt-123' }, {}, 'auth.changePassword');
    await authApi.changePassword('Old#Pass1', 'New#Pass1', null);
    expect(mockPost.mock.calls[1]?.[1]).toEqual({ currentPassword: 'Old#Pass1', newPassword: 'New#Pass1' });
  });
});

describe('two-factor', () => {
  it('a code is six digits — anything else typed is dropped', () => {
    expect(sanitizeTotp('12 34-56 78')).toBe('123456');
    expect(sanitizeTotp('abc')).toBe('');
  });

  it('the authenticator link carries the issuer the server signs with', () => {
    expect(AUTH).toMatch(/keyuri\([^)]*'TradingPlatform'/);
    expect(otpauthUri('a+b@x.com', 'JBSWY3DPEHPK3PXP')).toBe(
      'otpauth://totp/TradingPlatform:a%2Bb%40x.com?secret=JBSWY3DPEHPK3PXP&period=30&digits=6&algorithm=SHA1&issuer=TradingPlatform',
    );
  });

  it('setup → enable → backup codes; disable with the current code', async () => {
    mockPost.mockResolvedValueOnce({ secret: 'S3CR3T', qrDataUrl: 'data:image/png;base64,AA' });
    await expect(authApi.setup2fa()).resolves.toEqual({ secret: 'S3CR3T', qrDataUrl: 'data:image/png;base64,AA' });
    mockPost.mockResolvedValueOnce({ enabled: true, backupCodes: ['aaaa-1111', 7, 'bbbb-2222'] });
    await expect(authApi.enable2fa('123456')).resolves.toEqual({ enabled: true, backupCodes: ['aaaa-1111', 'bbbb-2222'] });
    mockPost.mockResolvedValueOnce(undefined);
    await authApi.disable2fa('654321');
    expect(mockPost.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['/api/auth/2fa/setup', {}],
      ['/api/auth/2fa/enable', { code: '123456' }],
      ['/api/auth/2fa/disable', { code: '654321' }],
    ]);
  });
});

describe('devices', () => {
  it('lists sessions (a legacy row has no id and cannot be revoked) and revokes by id', async () => {
    mockGet.mockResolvedValue([{ id: 'd1', deviceInfo: 'Pixel 8a', createdAt: '2026-10-01T00:00:00Z' }, { deviceInfo: '' }]);
    await expect(authApi.devices()).resolves.toEqual([
      { id: 'd1', deviceInfo: 'Pixel 8a', createdAt: '2026-10-01T00:00:00Z' },
      { id: null, deviceInfo: 'Unknown device', createdAt: null },
    ]);
    await authApi.revokeDevice('d/1');
    expect(mockDel).toHaveBeenCalledWith('/api/auth/devices/d%2F1', {}, 'auth.revokeDevice');
  });
});

describe('KYC', () => {
  it('document types and the size cap are the server\'s', () => {
    expect(COMPLIANCE).toContain("Body: { docType: 'ID_FRONT' | 'ID_BACK' | 'SELFIE' | 'ADDRESS_PROOF'");
    expect(KYC_DOC_TYPES.map((d) => d.value)).toEqual(['ID_FRONT', 'ID_BACK', 'SELFIE', 'ADDRESS_PROOF']);
    expect(COMPLIANCE).toContain('const MAX_SIZE = 10 * 1024 * 1024;');
    expect(KYC_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(Math.floor(KYC_MAX_DATA_URL * 0.75)).toBeLessThan(KYC_MAX_BYTES);
    expect(COMPLIANCE).toContain("'image/jpeg'");
  });

  it('the upload sends the four fields the server requires, base64 without the data-URL prefix, on a long timeout', async () => {
    expect(COMPLIANCE).toContain('const { docType, filename, mimeType, dataBase64 } = req.body;');
    mockPost.mockResolvedValue({ id: 'k1', status: 'PENDING' });
    await kycApi.upload({ docType: 'ID_FRONT', filename: 'id_front-1.jpg', mimeType: 'image/jpeg', dataBase64: 'data:image/jpeg;base64,QUJD' });
    const [url, body, config] = mockPost.mock.calls[0] as [string, Record<string, unknown>, { timeout: number }];
    expect(url).toBe('/api/compliance/kyc/documents');
    expect(body).toEqual({ docType: 'ID_FRONT', filename: 'id_front-1.jpg', mimeType: 'image/jpeg', dataBase64: 'QUJD' });
    expect(config.timeout).toBeGreaterThanOrEqual(120_000);
  });

  it('documents on file under NOT_SUBMITTED read as PENDING; a rejected one does not count', () => {
    expect(effectiveKycStatus('NOT_SUBMITTED', [{ status: 'PENDING' }])).toBe('PENDING');
    expect(effectiveKycStatus('NOT_SUBMITTED', [{ status: 'REJECTED' }])).toBe('NOT_SUBMITTED');
    expect(effectiveKycStatus(null, [])).toBe('NOT_SUBMITTED');
    expect(effectiveKycStatus('APPROVED', [])).toBe('APPROVED');
  });

  it('a document keeps its own verdict — a REJECTED one stays rejected under an approved account', () => {
    expect(kycRowStatus('REJECTED', 'APPROVED')).toBe('REJECTED');
    expect(kycRowStatus('PENDING', 'APPROVED')).toBe('APPROVED');
    expect(kycRowStatus('PENDING', 'PENDING')).toBe('PENDING');
    expect(kycRowStatus('PENDING', 'NOT_SUBMITTED')).toBe('PENDING');
  });
});

import React, { act } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('@/services/secureStorage', () => ({
  secureStorage: { getTokens: jest.fn(async () => ({ accessToken: 'at', refreshToken: 'rt-this-phone' })) },
}));
jest.mock('@/services/proofImage', () => ({ pickCompressedImage: jest.fn() }));
jest.mock('@/api/auth.api', () => ({
  authApi: {
    changePassword: jest.fn(),
    setup2fa: jest.fn(),
    enable2fa: jest.fn(),
    disable2fa: jest.fn(),
    devices: jest.fn(),
    revokeDevice: jest.fn(),
  },
}));
jest.mock('@/api/kyc.api', () => ({ kycApi: { documents: jest.fn(), upload: jest.fn() } }));

/* eslint-disable import/first */
import { authApi } from '@/api/auth.api';
import { kycApi } from '@/api/kyc.api';
import { DevicesView } from '@/components/profile/DevicesView';
import { KycView } from '@/components/profile/KycView';
import { SecurityView } from '@/components/profile/SecurityView';
import { useAuthStore } from '@/store/authStore';
import { useToastStore } from '@/store/toastStore';
/* eslint-enable import/first */

/**
 * Profile → Security, Devices and KYC, mounted: what each button sends, and
 * what each status lets the trader do.
 */

interface Node { type: unknown; props: Record<string, unknown>; parent: Node | null; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; toJSON(): unknown; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (el: React.ReactElement) => Renderer };

const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const mount = async (el: React.ReactElement): Promise<Renderer> => {
  let r: Renderer | null = null;
  await act(async () => { r = create(<SafeAreaProvider initialMetrics={METRICS}>{el}</SafeAreaProvider>); });
  await settle();
  return r as unknown as Renderer;
};
const textOf = (node: unknown): string => {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf((node as { children?: unknown }).children ?? null);
};
const input = (r: Renderer, placeholder: string): Node => {
  const n = r.root.findAll((x) => x.type === 'TextInput' && x.props.placeholder === placeholder)[0];
  if (!n) throw new Error(`no input "${placeholder}"`);
  return n;
};
const type = async (r: Renderer, placeholder: string, value: string): Promise<void> => {
  await act(async () => { (input(r, placeholder).props.onChangeText as (v: string) => void)(value); });
  await settle();
};
const press = async (node: Node | undefined): Promise<void> => {
  let n: Node | null | undefined = node;
  while (n && typeof n.props.onPress !== 'function') n = n.parent;
  if (!n) throw new Error('nothing pressable');
  await act(async () => { (n?.props.onPress as () => void)(); });
  await settle();
};
const byText = (r: Renderer, text: string): Node | undefined =>
  r.root.findAll((x) => typeof x.type === 'string' && x.props.children === text)[0];

const api = authApi as unknown as Record<string, jest.Mock>;
const kyc = kycApi as unknown as Record<string, jest.Mock>;
const restore = jest.fn(async () => {});
const signIn = (over: Record<string, unknown> = {}): void => {
  useAuthStore.setState({
    user: { id: 'u1', email: 'trader@example.com', role: 'USER', twoFactorEnabled: false, kycStatus: 'NOT_SUBMITTED', ...over },
    restore,
  } as never);
};

beforeEach(() => {
  for (const fn of [...Object.values(api), ...Object.values(kyc)]) fn.mockReset();
  restore.mockClear();
  useToastStore.setState({ spec: null } as never);
  signIn();
});

describe('Security', () => {
  it('the checklist ticks as the password is typed; the change keeps THIS phone signed in', async () => {
    api.changePassword?.mockResolvedValue('Password changed. Other devices have been signed out.');
    const r = await mount(<SecurityView />);
    await type(r, 'New password', 'Good#Pass1');
    expect(textOf(r.toJSON())).toContain('✓ One special character');
    await type(r, 'Current password', 'Old#Pass1');
    await type(r, 'Re-enter new password', 'Good#Pass2');
    expect(textOf(r.toJSON())).toContain('Passwords do not match');
    await press(byText(r, 'Change password'));
    expect(api.changePassword).not.toHaveBeenCalled();
    await type(r, 'Re-enter new password', 'Good#Pass1');
    await press(byText(r, 'Change password'));
    expect(api.changePassword).toHaveBeenCalledWith('Old#Pass1', 'Good#Pass1', 'rt-this-phone');
    expect(useToastStore.getState().spec?.title).toBe('Password changed. Other devices have been signed out.');
    r.unmount();
  });

  it('2FA: setup shows the QR and the key, a six-digit code turns it on, the backup codes show once', async () => {
    api.setup2fa?.mockResolvedValue({ secret: 'JBSWY3DPEHPK3PXP', qrDataUrl: 'data:image/png;base64,AA' });
    api.enable2fa?.mockResolvedValue({ enabled: true, backupCodes: ['aaaa-1111', 'bbbb-2222'] });
    const r = await mount(<SecurityView />);
    await press(byText(r, 'Set up 2FA'));
    expect(textOf(r.toJSON())).toContain('JBSWY3DPEHPK3PXP');
    await type(r, '123456', '12a34');
    await press(byText(r, 'Enable 2FA'));
    expect(api.enable2fa).not.toHaveBeenCalled();
    expect(useToastStore.getState().spec?.title).toBe('Enter the 6-digit code');
    await type(r, '123456', '123456');
    await press(byText(r, 'Enable 2FA'));
    expect(api.enable2fa).toHaveBeenCalledWith('123456');
    expect(textOf(r.toJSON())).toContain('aaaa-1111');
    expect(restore).toHaveBeenCalled();
    r.unmount();
  });

  it('2FA on: disabling asks for the current code', async () => {
    signIn({ twoFactorEnabled: true });
    api.disable2fa?.mockResolvedValue(undefined);
    const r = await mount(<SecurityView />);
    await type(r, '123456', '654321');
    await press(byText(r, 'Disable 2FA'));
    expect(api.disable2fa).toHaveBeenCalledWith('654321');
    expect(useToastStore.getState().spec?.title).toBe('2FA disabled');
    r.unmount();
  });
});

describe('Devices', () => {
  it('revokes only after the sheet is confirmed; a legacy row without an id offers no Revoke', async () => {
    api.devices?.mockResolvedValue([
      { id: 'd1', deviceInfo: 'Pixel 8a · Android 16', createdAt: '2026-10-01T08:00:00Z' },
      { id: null, deviceInfo: 'Old session', createdAt: null },
    ]);
    api.revokeDevice?.mockResolvedValue(undefined);
    const r = await mount(<DevicesView />);
    expect(textOf(r.toJSON())).toContain('2 active sessions');
    const revokes = r.root.findAll((x) => typeof x.type === 'string' && x.props.children === 'Revoke');
    expect(revokes).toHaveLength(1);
    await press(revokes[0]);
    expect(api.revokeDevice).not.toHaveBeenCalled();
    expect(textOf(r.toJSON())).toContain('You will be logged out from that device.');
    const confirm = r.root.findAll((x) => typeof x.type === 'string' && x.props.children === 'Revoke');
    await press(confirm[confirm.length - 1]);
    expect(api.revokeDevice).toHaveBeenCalledWith('d1');
    r.unmount();
  });
});

describe('KYC', () => {
  it('approved: no upload is offered, and a rejected document still says so', async () => {
    signIn({ kycStatus: 'APPROVED' });
    kyc.documents?.mockResolvedValue([
      { id: 'k1', docType: 'ID_FRONT', originalFilename: 'front.jpg', status: 'APPROVED', rejectionReason: null, createdAt: '2026-09-01T00:00:00Z' },
      { id: 'k2', docType: 'ADDRESS_PROOF', originalFilename: 'bill.jpg', status: 'REJECTED', rejectionReason: 'Older than 3 months', createdAt: '2026-09-02T00:00:00Z' },
    ]);
    const r = await mount(<KycView />);
    const text = textOf(r.toJSON());
    expect(text).toContain('Your identity is verified');
    expect(text).toContain('Verification complete');
    expect(byText(r, 'Choose a photo')).toBeUndefined();
    expect(text).toContain('REJECTED');
    expect(text).toContain('Older than 3 months');
    r.unmount();
  });

  it('rejected: the reason shows and a new document can be sent; the account is re-read after', async () => {
    signIn({ kycStatus: 'REJECTED', kycRejectionReason: 'Photo is blurry' });
    kyc.documents?.mockResolvedValue([]);
    kyc.upload?.mockResolvedValue(undefined);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { pickCompressedImage } = require('@/services/proofImage') as { pickCompressedImage: jest.Mock };
    pickCompressedImage.mockResolvedValue({ ok: true, image: { dataUrl: 'data:image/jpeg;base64,QUJD', uri: 'file:///id.jpg', mimeType: 'image/jpeg', width: 1600, height: 1000 } });
    const r = await mount(<KycView />);
    expect(textOf(r.toJSON())).toContain('Rejection reason: Photo is blurry');
    await press(byText(r, 'Selfie with ID'));
    await press(byText(r, 'Choose a photo'));
    expect(kyc.upload).toHaveBeenCalledWith(expect.objectContaining({ docType: 'SELFIE', mimeType: 'image/jpeg', dataBase64: 'data:image/jpeg;base64,QUJD' }));
    expect((kyc.upload?.mock.calls[0]?.[0] as { filename: string }).filename).toMatch(/^selfie-\d+\.jpg$/);
    expect(restore).toHaveBeenCalled();
    r.unmount();
  });
});

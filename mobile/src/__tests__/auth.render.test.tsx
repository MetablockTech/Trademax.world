import React, { act } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/api/client', () => ({
  get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), setSessionExpiredHandler: jest.fn(),
}));
jest.mock('@/services/secureStorage', () => ({
  secureStorage: { saveTokens: jest.fn(async () => undefined), getTokens: jest.fn(async () => null), clear: jest.fn(async () => undefined) },
}));
const mockNavigation = { navigate: jest.fn(), goBack: jest.fn(), canGoBack: jest.fn(() => false), dispatch: jest.fn() };
let mockRouteParams: object | undefined;
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => mockNavigation,
  useRoute: () => ({ key: 'k', name: 'VerifyEmail', params: mockRouteParams }),
}));

/* eslint-disable import/first */
import { get, post } from '@/api/client';
import { ForgotPasswordScreen } from '@/screens/auth/ForgotPasswordScreen';
import { LoginScreen } from '@/screens/auth/LoginScreen';
import { RegisterScreen } from '@/screens/auth/RegisterScreen';
import { VerifyEmailScreen } from '@/screens/auth/VerifyEmailScreen';
import { secureStorage } from '@/services/secureStorage';
import { useAuthStore } from '@/store/authStore';
import { useToastStore } from '@/store/toastStore';
/* eslint-enable import/first */

/**
 * The signed-out screens, mounted: what each one sends and what it shows
 * when the server says no.
 */

interface Node { type: unknown; props: Record<string, unknown>; parent: Node | null; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; toJSON(): unknown; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (el: React.ReactElement) => Renderer };

const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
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
const inputs = (r: Renderer): Node[] => r.root.findAll((x) => x.type === 'TextInput');
const typeInto = async (node: Node | undefined, value: string): Promise<void> => {
  if (!node) throw new Error('no such input');
  await act(async () => { (node.props.onChangeText as (v: string) => void)(value); });
  await settle();
};
const byPlaceholder = (r: Renderer, p: string): Node | undefined => inputs(r).find((x) => x.props.placeholder === p);
const press = async (node: Node | undefined): Promise<void> => {
  let n: Node | null | undefined = node;
  while (n && typeof n.props.onPress !== 'function') n = n.parent;
  if (!n) throw new Error('nothing pressable');
  await act(async () => { (n?.props.onPress as () => void)(); });
  await settle();
};
const byText = (r: Renderer, text: string): Node | undefined =>
  r.root.findAll((x) => typeof x.type === 'string' && x.props.children === text)[0];

/** Whether the button holding this label is switched off. */
const isDisabled = (node: Node | undefined): boolean => {
  let n: Node | null | undefined = node;
  while (n && typeof n.props.onPress !== 'function') n = n.parent;
  return n?.props.disabled === true;
};

const mockPost = post as jest.Mock;
const props = (params?: object): { navigation: never; route: never } => ({
  navigation: mockNavigation as never,
  route: { key: 'k', name: 'x', params } as never,
});
const refused = (code: string, message: string, status = 400) => ({ kind: 'http', status, code, message, retryable: false });
const session = { accessToken: 'at', refreshToken: 'rt', user: { _id: 'u1', email: 'a@b.co', role: 'USER', isEmailVerified: false } };

let rendered: Renderer | null = null;
beforeEach(() => {
  mockPost.mockReset();
  (get as jest.Mock).mockReset();
  (secureStorage.saveTokens as jest.Mock).mockClear();
  mockNavigation.navigate.mockReset();
  mockRouteParams = undefined;
  useAuthStore.setState({ status: 'unauthenticated', user: null, error: null, submitting: false });
  useToastStore.setState({ spec: null } as never);
});
afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = null;
});

describe('sign in', () => {
  it('asks for the 2FA code when the server says so, and sends it as twoFactorCode', async () => {
    mockPost.mockRejectedValueOnce(refused('2FA_REQUIRED', '2FA code required', 401)).mockResolvedValueOnce(session);
    rendered = await mount(<LoginScreen {...props()} />);
    const r = rendered;
    await typeInto(byPlaceholder(r, 'you@example.com or Login ID'), ' A@B.co ');
    await typeInto(byPlaceholder(r, '••••••••'), 'Secret#123');
    await press(byText(r, 'Sign in'));
    expect(mockPost.mock.calls[0]![1]).toEqual({ email: 'a@b.co', password: 'Secret#123' });
    expect(textOf(r.toJSON())).toContain('Enter your 2FA code.');
    // A prompt, not a failure: the server's message is not shown as an error.
    expect(textOf(r.toJSON())).not.toContain('2FA code required');

    await typeInto(byPlaceholder(r, '000000'), '12 34 56x');
    await press(byText(r, 'Sign in'));
    expect(mockPost.mock.calls[1]![1]).toEqual({ email: 'a@b.co', password: 'Secret#123', twoFactorCode: '123456' });
    expect(secureStorage.saveTokens).toHaveBeenCalledWith({ accessToken: 'at', refreshToken: 'rt' });
    expect(useAuthStore.getState().status).toBe('authenticated');
  });

  it('checks the fields before sending, and links to the reset and sign-up', async () => {
    rendered = await mount(<LoginScreen {...props()} />);
    const r = rendered;
    await press(byText(r, 'Sign in'));
    expect(mockPost).not.toHaveBeenCalled();
    expect(textOf(r.toJSON())).toContain('Email or Login ID is required');
    await typeInto(byPlaceholder(r, 'you@example.com or Login ID'), 'me@x.com');
    await press(byText(r, 'Forgot password?'));
    expect(mockNavigation.navigate).toHaveBeenCalledWith('ForgotPassword', { email: 'me@x.com' });
    await press(byText(r, 'Create one'));
    expect(mockNavigation.navigate).toHaveBeenCalledWith('Register');
  });
});

describe('sign up', () => {
  const fill = async (r: Renderer): Promise<void> => {
    const [first, , email, phone, password] = inputs(r);
    await typeInto(first, 'Asha2');
    await typeInto(email, 'Asha@Example.com');
    await typeInto(phone, '+91 98765-43210');
    await typeInto(password, 'Strong#Pass1');
    await press(r.root.findAll((x) => x.props.accessibilityLabel === 'Country')[0]);
    await press(byText(r, 'India'));
  };

  it('every refusal at once, and nothing sent', async () => {
    rendered = await mount(<RegisterScreen {...props()} />);
    await press(byText(rendered, 'Create Account'));
    const text = textOf(rendered.toJSON());
    for (const m of ['Please fix the highlighted fields', 'First name is required', 'Email is required', 'Pick a country', 'Password is required']) {
      expect(text).toContain(m);
    }
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("sends the web's cleaned body; a taken email lands on its field; then it signs in", async () => {
    mockPost
      .mockRejectedValueOnce(refused('DUPLICATE_EMAIL', 'Email already registered', 409))
      .mockResolvedValueOnce(session);
    // An old partner link's ?ref= is ignored: the Partner / IB program is off.
    rendered = await mount(<RegisterScreen {...props({ ref: 'zz99yy88' })} />);
    const r = rendered;
    expect(textOf(r.toJSON())).not.toMatch(/referral/i);
    expect(inputs(r)).toHaveLength(5);
    await fill(r);
    await press(byText(r, 'Create Account'));
    expect(mockPost).toHaveBeenCalledWith(
      '/api/auth/register',
      {
        email: 'asha@example.com', password: 'Strong#Pass1', firstName: 'Asha', lastName: '', phone: '+919876543210',
        country: 'IN',
      },
      {},
      'auth.register',
    );
    expect(textOf(r.toJSON())).toContain('This email is already registered');
    expect(useAuthStore.getState().status).toBe('unauthenticated');

    await press(byText(r, 'Create Account'));
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(secureStorage.saveTokens).toHaveBeenCalledWith({ accessToken: 'at', refreshToken: 'rt' });
    expect(useToastStore.getState().spec).toMatchObject({ tone: 'accent', title: 'Account created' });
    // The server opens a real Standard account with nothing in it — not a funded demo.
    expect(useToastStore.getState().spec?.message).toContain('Standard account is ready — deposit to start trading');
  });
});

describe('forgot password', () => {
  it('email → code → new password; an expired ticket starts again', async () => {
    mockPost
      .mockResolvedValueOnce({ message: 'If an account exists, an OTP has been sent.' })
      .mockResolvedValueOnce({ verified: true, resetToken: 'ticket-1' })
      .mockRejectedValueOnce(refused('RESET_TOKEN_INVALID', 'Your reset session has expired. Please start again.', 401));
    rendered = await mount(<ForgotPasswordScreen {...props({ email: 'Me@X.com' })} />);
    const r = rendered;
    // Carried over from sign-in.
    expect(byPlaceholder(r, 'you@example.com')?.props.value).toBe('me@x.com');
    await press(byText(r, 'Send code'));
    expect(mockPost).toHaveBeenLastCalledWith('/api/auth/forgot-password', { email: 'me@x.com' }, {}, 'auth.forgotPassword');
    expect(textOf(r.toJSON())).toContain('Resend in 60s');

    // Six digits verify on their own.
    await typeInto(byPlaceholder(r, '000000'), '123456');
    expect(mockPost).toHaveBeenLastCalledWith('/api/auth/verify-reset-otp', { email: 'me@x.com', otp: '123456' }, {}, 'auth.verifyResetOtp');

    const [pwd, confirm] = inputs(r);
    await typeInto(pwd, 'weakpass');
    await typeInto(confirm, 'weakpass');
    // Policy not met: the button stays shut.
    expect(isDisabled(byText(r, 'Update password'))).toBe(true);
    await typeInto(pwd, 'Strong#Pass1');
    await typeInto(confirm, 'Strong#Pass1');
    await press(byText(r, 'Update password'));
    expect(mockPost).toHaveBeenLastCalledWith('/api/auth/reset-password', { resetToken: 'ticket-1', newPassword: 'Strong#Pass1' }, {}, 'auth.resetPassword');
    const text = textOf(r.toJSON());
    expect(text).toContain('Your reset session has expired. Please start again.');
    expect(text).toContain('Send code');
  });
});

describe('verify email', () => {
  it("posts the link's token once and says it worked", async () => {
    mockRouteParams = { token: 'tok-1' };
    mockPost.mockResolvedValue({ verified: true });
    rendered = await mount(<VerifyEmailScreen />);
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith('/api/auth/verify-email', { token: 'tok-1' }, {}, 'auth.verifyEmail');
    expect(textOf(rendered.toJSON())).toContain('Email verified!');
  });

  it('a link with no token says so and posts nothing', async () => {
    rendered = await mount(<VerifyEmailScreen />);
    expect(mockPost).not.toHaveBeenCalled();
    expect(textOf(rendered.toJSON())).toContain('Missing verification token in the link.');
  });
});

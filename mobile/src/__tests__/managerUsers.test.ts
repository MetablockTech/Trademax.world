import fs from 'fs';
import path from 'path';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/api/client', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), setSessionExpiredHandler: jest.fn() }));
jest.mock('@/services/secureStorage', () => ({
  secureStorage: { getTokens: jest.fn(async () => null), clear: jest.fn(async () => undefined), saveTokens: jest.fn(async () => undefined) },
}));
jest.mock('@/api/auth.api', () => ({ authApi: { me: jest.fn(), logout: jest.fn() } }));

/* eslint-disable import/first */
import { authApi } from '@/api/auth.api';
import { get, post } from '@/api/client';
import { adaptAppDownloadUrl, cmsApi } from '@/api/cms.api';
import {
  adaptClientCredentials,
  adaptManagedUser,
  adaptManagedUsersPage,
  hierarchyApi,
  managerAccessOf,
  newClientBody,
} from '@/api/hierarchy.api';
import { ENDPOINTS } from '@/constants/env';
import { secureStorage } from '@/services/secureStorage';
import { selectRole, useAuthStore } from '@/store/authStore';
import { useMyUsersStore } from '@/store/myUsersStore';
import { resetSessionStores } from '@/store/sessionReset';
import type { NormalisedError } from '@/types/api';
import type { ClientCredentials } from '@/types/manager';
import {
  CLIENT_EMAIL_RE,
  EMPTY_NEW_CLIENT,
  MAX_OPENING_AMOUNT,
  fieldForClientError,
  sanitizeAmount,
  sanitizeLeverage,
  validateNewClient,
} from '@/utils/managerClients';
import { isManagerRole, roleFromAccessToken } from '@/utils/roles';
import { credentialsMessage, welcomeMessage, type WelcomeMessageInput } from '@/utils/welcomeMessage';
/* eslint-enable import/first */

/**
 * The manager's My Users: what /api/hierarchy sends, made safe for the
 * screen; the server's refusals turned into states a manager can act on; the
 * welcome message against the web console's own builder; the form rules
 * against the server's; and which shell a signed-in role gets.
 */

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const mockGet = get as jest.Mock;
const mockPost = post as jest.Mock;

const refusal = (status: number, code: string, message: string, kind: NormalisedError['kind'] = 'forbidden'): NormalisedError => ({
  kind, status, code, message, retryable: false,
});

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
});

// ── The list ─────────────────────────────────────────────────────────

describe('GET /api/hierarchy/users → the list', () => {
  const RAW_PAGE = {
    items: [
      {
        _id: '665f1c2b9a1e4b0012345678', firstName: 'Ravi', lastName: 'Kumar', email: 'ravi@example.com',
        phone: '+919876543210', userUid: 'USR100245', isActive: true, kycStatus: 'APPROVED',
        createdAt: '2026-11-20T09:30:00.000Z', lastLoginAt: '2026-11-25T18:00:00.000Z', role: 'USER',
        managerId: 'm1', adminId: 'a1',
      },
      // A desk client opened without an email: the server stores a placeholder.
      { _id: '665f1c2b9a1e4b0012345679', firstName: 'Asha', lastName: '', email: 'client.lx2k9a3f1c@desk.invalid', userUid: 'USR100246', isActive: false, kycStatus: 'NOT_SUBMITTED' },
      // Defensive: no name, no uid.
      { _id: 'x3', email: '' },
      // No id → cannot be acted on → dropped.
      { firstName: 'Ghost' },
    ],
    total: 61,
    page: 1,
    limit: 30,
  };

  it('maps rows: name, Login ID, a real email only, status, KYC', () => {
    const page = adaptManagedUsersPage(RAW_PAGE);
    expect(page.items).toHaveLength(3);
    expect(page.items[0]).toEqual({
      id: '665f1c2b9a1e4b0012345678', name: 'Ravi Kumar', loginId: 'USR100245', email: 'ravi@example.com',
      phone: '+919876543210', isActive: true, kycStatus: 'APPROVED',
      createdAt: '2026-11-20T09:30:00.000Z', lastLoginAt: '2026-11-25T18:00:00.000Z',
    });
    expect(page.items[1]).toMatchObject({ name: 'Asha', loginId: 'USR100246', email: null, isActive: false, kycStatus: 'NOT_SUBMITTED' });
    expect(page.items[2]).toMatchObject({ name: '', loginId: null, email: null, phone: null, isActive: true, kycStatus: null });
  });

  it('pages: 61 clients at 30 a page is 3 pages; a missing limit falls back to the one asked for', () => {
    expect(adaptManagedUsersPage(RAW_PAGE)).toMatchObject({ total: 61, page: 1, limit: 30, pages: 3 });
    expect(adaptManagedUsersPage({ items: [], total: 0 }, 50)).toMatchObject({ total: 0, page: 1, limit: 50, pages: 1 });
    expect(adaptManagedUsersPage(null)).toEqual({ items: [], total: 0, page: 1, limit: 30, pages: 1 });
    expect(adaptManagedUser({ _id: 'u', firstName: '  Neha ', lastName: ' Rao ' })?.name).toBe('Neha Rao');
  });

  it('asks the server for the page, size and search the list wants', async () => {
    mockGet.mockResolvedValue(RAW_PAGE);
    await hierarchyApi.users({ search: '  ravi ', page: 2 });
    expect(mockGet).toHaveBeenCalledWith('/api/hierarchy/users', { params: { page: 2, limit: 30, search: 'ravi' } }, 'hierarchy.users');
    await hierarchyApi.users();
    expect(mockGet.mock.calls[1]?.[1]).toEqual({ params: { page: 1, limit: 30 } });
  });

  it("matches the server's paging and search (hierarchyService)", () => {
    const svc = read('backend/src/services/hierarchyService.js');
    expect(svc).toContain('return { items, total, page: p, limit: l };');
    expect(svc).toContain('f.$or = [{ email: rx }, { firstName: rx }, { lastName: rx }, { phone: rx }];');
    expect(read('backend/src/controllers/hierarchyController.js')).toContain('search: req.query.search, page: req.query.page, limit: req.query.limit,');
  });
});

// ── Refusals ─────────────────────────────────────────────────────────

describe('refusals → what the manager is told', () => {
  it('USER_MANAGEMENT off → denied; access off → disabled; module off → unavailable', () => {
    expect(managerAccessOf(refusal(403, 'PERMISSION_DENIED', 'This module is disabled for your account'))).toBe('denied');
    expect(managerAccessOf(refusal(403, 'MANAGER_DISABLED', 'Manager access has been disabled. Contact your administrator.'))).toBe('disabled');
    expect(managerAccessOf(refusal(404, 'NOT_FOUND', 'Not found', 'not_found'))).toBe('unavailable');
  });

  it('a 403 or 404 about ONE request is not a locked screen', () => {
    // Over the manager's per-credit ceiling — belongs on the amount field.
    expect(managerAccessOf(refusal(403, 'OVER_DEPOSIT_LIMIT', 'Your limit for one credit is 500.'))).toBeNull();
    // The client is not this manager's (reset).
    expect(managerAccessOf(refusal(403, 'FORBIDDEN', 'This client is outside your assigned users.'))).toBeNull();
    expect(managerAccessOf(refusal(404, 'USER_NOT_FOUND', 'Client not found', 'not_found'))).toBeNull();
    expect(managerAccessOf({ kind: 'network', message: 'No connection.', retryable: true })).toBeNull();
    expect(fieldForClientError('EMAIL_TAKEN')).toBe('email');
    expect(fieldForClientError('OVER_DEPOSIT_LIMIT')).toBe('amount');
    expect(fieldForClientError('VALIDATION_ERROR')).toBeNull();
  });

  it('the codes are the ones the server sends (middleware/auth.js, routes/hierarchy.js)', () => {
    const auth = read('backend/src/middleware/auth.js');
    expect(auth).toContain("return next(new AppError('This module is disabled for your account', 403, 'PERMISSION_DENIED'));");
    expect(auth).toContain("throw new AppError('Manager access has been disabled. Contact your administrator.', 403, 'MANAGER_DISABLED');");
    expect(auth).toContain("if (!FEATURE_ENABLED) return next(new AppError('Not found', 404, 'NOT_FOUND'));");
    const routes = read('backend/src/routes/hierarchy.js');
    expect(routes).toContain("router.get('/users',      allowPermission('hierarchy.view'), requireManagerPermission('USER_MANAGEMENT'), c.users);");
    expect(routes).toContain("router.post('/clients',                    allowPermission('hierarchy.view'), requireManagerPermission('USER_MANAGEMENT'), c.createClient);");
    expect(routes).toContain("router.post('/clients/:id/reset-password', allowPermission('hierarchy.view'), requireManagerPermission('USER_MANAGEMENT'), c.resetClientPassword);");
    expect(read('backend/src/server.js')).toContain("app.use('/api/hierarchy', hierarchyRoutes);");
  });

  it('the list store: denied wipes the rows and says so; an outage keeps them', async () => {
    useMyUsersStore.getState().reset();
    mockGet.mockResolvedValueOnce({ items: [{ _id: 'u1', firstName: 'Ravi', userUid: 'USR1' }], total: 1, page: 1, limit: 30 });
    await useMyUsersStore.getState().load();
    expect(useMyUsersStore.getState()).toMatchObject({ access: 'granted', total: 1, loaded: true });

    mockGet.mockRejectedValueOnce({ kind: 'network', message: 'No connection. Check your internet and try again.', retryable: true });
    await useMyUsersStore.getState().load({ refresh: true });
    expect(useMyUsersStore.getState().users).toHaveLength(1);
    expect(useMyUsersStore.getState().error?.kind).toBe('network');

    mockGet.mockRejectedValueOnce(refusal(403, 'PERMISSION_DENIED', 'This module is disabled for your account'));
    await useMyUsersStore.getState().load({ refresh: true });
    expect(useMyUsersStore.getState()).toMatchObject({ access: 'denied', users: [], error: null, refreshing: false });

    // Granted again by the admin: the next read lets the list back in.
    mockGet.mockResolvedValueOnce({ items: [], total: 0, page: 1, limit: 30 });
    await useMyUsersStore.getState().load();
    expect(useMyUsersStore.getState().access).toBe('granted');
  });

  it('the list store: the next page is appended without repeating anyone', async () => {
    useMyUsersStore.getState().reset();
    mockGet.mockResolvedValueOnce({ items: [{ _id: 'a' }, { _id: 'b' }], total: 3, page: 1, limit: 2 });
    await useMyUsersStore.getState().load();
    mockGet.mockResolvedValueOnce({ items: [{ _id: 'b' }, { _id: 'c' }], total: 3, page: 2, limit: 2 });
    await useMyUsersStore.getState().loadMore();
    expect(useMyUsersStore.getState().users.map((u) => u.id)).toEqual(['a', 'b', 'c']);
    expect(mockGet.mock.calls[1]?.[1]).toEqual({ params: { page: 2, limit: 30 } });
    // Last page reached: no further call.
    await useMyUsersStore.getState().loadMore();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('a sign-out takes the client list with it', async () => {
    mockGet.mockResolvedValueOnce({ items: [{ _id: 'a', firstName: 'Ravi' }], total: 1, page: 1, limit: 30 });
    await useMyUsersStore.getState().load();
    resetSessionStores();
    expect(useMyUsersStore.getState()).toMatchObject({ users: [], loaded: false, total: 0, query: '' });
  });
});

// ── Credentials ──────────────────────────────────────────────────────

describe('POST /clients and /clients/:id/reset-password → the credentials', () => {
  const CREATED = {
    userId: '665f1c2b9a1e4b0012345680', loginId: 'USR100247', accountNumber: 'TA123456789', password: 'k7Pq2wXz',
    passwordGenerated: true, name: 'Ravi Kumar', email: null, leverage: 200, amount: 1500, currency: 'USD',
  };
  const RESET = { userId: '665f1c2b9a1e4b0012345680', loginId: 'USR100247', accountNumber: null, password: 'MyNewPass', passwordGenerated: false, name: 'Ravi Kumar' };

  it('maps a create and a reset', () => {
    expect(adaptClientCredentials(CREATED)).toEqual(CREATED);
    expect(adaptClientCredentials(RESET)).toEqual({ ...RESET, email: null, leverage: null, amount: null, currency: null });
  });

  it('refuses credentials a client could not sign in with', () => {
    expect(adaptClientCredentials({ ...CREATED, password: '' })).toBeNull();
    expect(adaptClientCredentials({ ...CREATED, loginId: null })).toBeNull();
    expect(adaptClientCredentials(null)).toBeNull();
  });

  it("reads the fields clientProvision returns", () => {
    const svc = read('backend/src/services/clientProvision.service.js');
    for (const f of ['userId: user._id', 'loginId: fresh.userUid', 'accountNumber: account.accountNumber', 'password,', 'passwordGenerated: generated', 'amount,', "currency: 'USD'"]) {
      expect(svc).toContain(f);
    }
    expect(svc).toContain('loginId: user.userUid,');
  });

  it('sends a create body the server reads; blanks are left out, the password goes as typed', async () => {
    expect(newClientBody({ ...EMPTY_NEW_CLIENT, firstName: ' Ravi ' })).toEqual({ firstName: 'Ravi', leverage: 100, amount: 0 });
    expect(
      newClientBody({ firstName: 'Ravi', lastName: ' Kumar ', email: ' Ravi@Example.COM ', phone: ' +91 98765 43210 ', password: ' p@ss word ', leverage: '', amount: '1500.50' }),
    ).toEqual({ firstName: 'Ravi', lastName: 'Kumar', email: 'ravi@example.com', phone: '+91 98765 43210', password: ' p@ss word ', amount: 1500.5 });
    expect(newClientBody({ ...EMPTY_NEW_CLIENT, firstName: 'R', password: '   ' })).not.toHaveProperty('password');

    mockPost.mockResolvedValue(CREATED);
    await expect(hierarchyApi.createClient({ ...EMPTY_NEW_CLIENT, firstName: 'Ravi', amount: '1500' })).resolves.toEqual(CREATED);
    expect(mockPost).toHaveBeenCalledWith('/api/hierarchy/clients', { firstName: 'Ravi', leverage: 100, amount: 1500 }, {}, 'hierarchy.createClient');
  });

  it('resets with a typed password, or none for a generated one', async () => {
    mockPost.mockResolvedValue(RESET);
    await hierarchyApi.resetClientPassword('665f1c2b9a1e4b0012345680', 'MyNewPass');
    expect(mockPost).toHaveBeenLastCalledWith('/api/hierarchy/clients/665f1c2b9a1e4b0012345680/reset-password', { password: 'MyNewPass' }, {}, 'hierarchy.resetClientPassword');
    await hierarchyApi.resetClientPassword('665f1c2b9a1e4b0012345680', '');
    expect(mockPost.mock.calls[1]?.[1]).toEqual({});
  });

  it('an answer without the credentials is an error, never a half-filled screen', async () => {
    mockPost.mockResolvedValue({ ok: true });
    await expect(hierarchyApi.createClient({ ...EMPTY_NEW_CLIENT, firstName: 'Ravi' })).rejects.toMatchObject({ kind: 'server', retryable: false });
  });

  it('the endpoints are the backend routes', () => {
    expect(ENDPOINTS.hierarchyUsers).toBe('/api/hierarchy/users');
    expect(ENDPOINTS.hierarchyClients).toBe('/api/hierarchy/clients');
    expect(ENDPOINTS.appDownload).toBe('/api/cms/app-download');
    expect(read('backend/src/routes/cms.js')).toContain("router.get('/app-download', pages.appDownload);");
  });
});

// ── The form rules ───────────────────────────────────────────────────

describe("the New client form — the server's own rules", () => {
  const SVC = read('backend/src/services/clientProvision.service.js');

  it('uses the same email pattern and opening ceiling as clientProvision', () => {
    expect(SVC).toContain(`const EMAIL_RE = ${CLIENT_EMAIL_RE.toString()};`);
    expect(SVC).toContain('const MAX_OPENING = 100_000_000;');
    expect(MAX_OPENING_AMOUNT).toBe(100_000_000);
    expect(SVC).toContain("if (p.length < 6 || p.length > 64) throw new AppError('The password must be 6 to 64 characters.'");
    expect(SVC).toContain("throw new AppError('Leverage must be a whole number from 1 to 1000.'");
  });

  it('a first name is all that is required (the web modal)', () => {
    expect(validateNewClient(EMPTY_NEW_CLIENT)).toEqual({ firstName: "Enter the client's name." });
    expect(validateNewClient({ ...EMPTY_NEW_CLIENT, firstName: 'Ravi' })).toEqual({});
    expect(validateNewClient({ ...EMPTY_NEW_CLIENT, firstName: 'Ravi', leverage: '' })).toEqual({});
  });

  it("refuses what the server would, in the server's words", () => {
    const errors = validateNewClient({
      firstName: 'Ravi', lastName: '', email: 'ravi@', phone: '', password: 'abc', leverage: '1001', amount: '100000001',
    });
    expect(errors).toEqual({
      email: 'Enter a valid email, or leave it blank.',
      leverage: 'Leverage must be a whole number from 1 to 1000.',
      amount: 'Enter an opening amount of 0 or more.',
      password: 'The password must be 6 to 64 characters.',
    });
    expect(validateNewClient({ ...EMPTY_NEW_CLIENT, firstName: 'R', leverage: '0' }).leverage).toBeDefined();
    // A blank-looking password means "generate one", as on the server.
    expect(validateNewClient({ ...EMPTY_NEW_CLIENT, firstName: 'R', password: '   ' })).toEqual({});
  });

  it('typing: leverage keeps digits, the amount one decimal point', () => {
    expect(sanitizeLeverage('1:500x')).toBe('1500');
    // A comma is a decimal separator, as in the app's NumericField — a
    // comma-decimal keyboard's "1500,50" must not become 150050.
    expect(sanitizeAmount('1500,50')).toBe('1500.50');
    expect(sanitizeAmount('1,500.25')).toBe('1.50025');
    expect(sanitizeAmount('1500.2.5')).toBe('1500.25');
    expect(sanitizeAmount('$ 2500')).toBe('2500');
  });
});

// ── The welcome message ──────────────────────────────────────────────

describe('the welcome message — the web console\'s own builder', () => {
  const MODAL = read('admin/src/components/NewClientModal.jsx');
  const fnSrc = /export function welcomeMessage[\s\S]*?\n\}\n/.exec(MODAL)?.[0] ?? '';
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const web = new Function(`${fnSrc.replace(/^export /, '')}\nreturn welcomeMessage;`)() as (i: WelcomeMessageInput) => string;

  const CASES: WelcomeMessageInput[] = [
    { brand: 'Acme Markets', loginId: 'USR100247', accountNumber: 'TA123456789', password: 'k7Pq2wXz', name: 'Ravi Kumar', amount: 1500, currency: 'USD', downloadUrl: 'https://acme.example/app.apk' },
    { brand: 'Acme Markets', loginId: 'USR100247', accountNumber: null, password: 'MyNewPass', name: 'Ravi Kumar', amount: null, currency: undefined, downloadUrl: '' },
    { brand: 'Acme', loginId: 'USR1', password: 'p', name: '', amount: 0, currency: 'USD', downloadUrl: null },
    { brand: 'Acme', loginId: 'USR1', accountNumber: 'TA1', password: 'p', name: null, amount: '2500.5', currency: '', downloadUrl: 'https://x.example' },
    { brand: 'Acme', loginId: 'USR1', password: 'p', amount: '', currency: 'USD' },
    { brand: 'Acme', loginId: 'USR1', password: 'p', amount: 1234567.891, currency: 'USD' },
  ];

  it('is found in the web modal', () => {
    expect(fnSrc).toContain('🏢 Broker (Server) : ${brand}');
  });

  it('is identical to the web output on every case', () => {
    for (const c of CASES) expect(welcomeMessage(c)).toBe(web(c));
  });

  it('reads as the spec asks: Broker (Server), Login ID, Password, Name, Amount, the app link', () => {
    const lines = welcomeMessage(CASES[0]!).split('\n');
    expect(lines.slice(0, 15)).toEqual([
      '🚀 Welcome to Acme Markets',
      '',
      'Thank you for choosing Acme Markets. Please review the account details and trading guidelines carefully before you begin trading.',
      '',
      '🔑 ACCOUNT DETAILS',
      '🏢 Broker (Server) : Acme Markets',
      '👤 Login ID : USR100247  (Account TA123456789)',
      '🔒 Password : k7Pq2wXz',
      '📝 Name : Ravi Kumar',
      // The web's toLocaleString(): "1,500 USD" on an English device.
      `💰 Amount : ${(1500).toLocaleString()} USD`,
      '',
      '📲 Step 1 – Download the Trading App',
      '👉 https://acme.example/app.apk',
      '',
      '📈 Trading Information',
    ]);
    expect(lines[lines.length - 1]).toBe('🙏 Thank you for trading with Acme Markets.');
  });

  it('a reset carries no amount, and no link says to ask the manager (the web modal\'s rules)', () => {
    const creds: ClientCredentials = {
      userId: 'u', loginId: 'USR1', accountNumber: 'TA1', password: 'pw123456', passwordGenerated: true,
      name: 'Ravi', email: null, leverage: 100, amount: 500, currency: 'USD',
    };
    const reset = credentialsMessage(creds, 'reset', 'Acme', null);
    expect(reset).toContain('💰 Amount : —');
    expect(reset).toContain('👉 (ask your manager for the app link)');
    expect(reset).toBe(web({ brand: 'Acme', loginId: 'USR1', accountNumber: 'TA1', password: 'pw123456', name: 'Ravi', amount: null, currency: 'USD', downloadUrl: '' }));
    expect(credentialsMessage(creds, 'create', 'Acme', null)).toContain('💰 Amount : 500 USD');
    // No brand known: the web's own fallback.
    expect(MODAL).toContain("|| 'Our Server'");
    expect(credentialsMessage(creds, 'create', '  ', null)).toContain('🏢 Broker (Server) : Our Server');
  });

  it('takes the published app link only when it is an https URL', async () => {
    expect(adaptAppDownloadUrl({ url: 'https://acme.example/app.apk', version: '1.2', qr: 'data:', links: [] })).toBe('https://acme.example/app.apk');
    expect(adaptAppDownloadUrl(null)).toBeNull();
    expect(adaptAppDownloadUrl({ url: 'javascript:alert(1)' })).toBeNull();
    mockGet.mockResolvedValue({ url: 'https://acme.example/app.apk' });
    await expect(cmsApi.appDownloadUrl()).resolves.toBe('https://acme.example/app.apk');
    expect(mockGet).toHaveBeenCalledWith('/api/cms/app-download', {}, 'cms.appDownload');
  });
});

// ── Which shell ──────────────────────────────────────────────────────

describe('which app a signed-in role gets', () => {
  // A real-shaped access token: header.payload.signature, payload { sub, role }.
  const b64url = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const token = (claims: object): string => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(claims)}.sig`;

  it('only a MANAGER gets the manager area', () => {
    expect(isManagerRole('MANAGER')).toBe(true);
    for (const r of ['USER', 'ADMIN', 'SUPER_ADMIN', 'manager', '', null, undefined]) expect(isManagerRole(r)).toBe(false);
  });

  it("reads the role claim the server signs (authController: signAccessToken({ sub, role }))", () => {
    expect(read('backend/src/controllers/authController.js')).toContain('role: user.role,');
    expect(roleFromAccessToken(token({ sub: '665f', role: 'MANAGER', iat: 1 }))).toBe('MANAGER');
    expect(roleFromAccessToken(token({ sub: '665f', name: 'José Ünïcødé', role: 'USER' }))).toBe('USER');
    expect(roleFromAccessToken(token({ sub: '665f' }))).toBeNull();
    expect(roleFromAccessToken('not-a-jwt')).toBeNull();
    expect(roleFromAccessToken('a.%%%.c')).toBeNull();
    expect(roleFromAccessToken(null)).toBeNull();
  });

  it('an offline launch keeps the session and still knows a manager from the token', async () => {
    (secureStorage.getTokens as jest.Mock).mockResolvedValueOnce({ accessToken: token({ sub: 'm1', role: 'MANAGER' }), refreshToken: 'rt' });
    (authApi.me as jest.Mock).mockRejectedValueOnce({ kind: 'network', message: 'No connection.', retryable: true });
    useAuthStore.setState({ status: 'restoring', user: null, roleHint: null });
    await useAuthStore.getState().restore();
    expect(useAuthStore.getState()).toMatchObject({ status: 'authenticated', user: null, roleHint: 'MANAGER' });
    expect(selectRole(useAuthStore.getState())).toBe('MANAGER');

    // Online: the user's own role, and the hint is dropped.
    (secureStorage.getTokens as jest.Mock).mockResolvedValueOnce({ accessToken: token({ sub: 'm1', role: 'MANAGER' }), refreshToken: 'rt' });
    (authApi.me as jest.Mock).mockResolvedValueOnce({ id: 'm1', email: 'm@x.co', role: 'MANAGER' });
    await useAuthStore.getState().restore();
    expect(useAuthStore.getState().roleHint).toBeNull();
    expect(selectRole(useAuthStore.getState())).toBe('MANAGER');

    await useAuthStore.getState().logout();
    expect(selectRole(useAuthStore.getState())).toBeNull();
  });
});

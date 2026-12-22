import { ENDPOINTS } from '@/constants/env';
import type { NormalisedError } from '@/types/api';
import type {
  ClientCredentials,
  FundsAdded,
  ManagedUser,
  ManagedUsersPage,
  ManagerAccess,
  NewClientForm,
} from '@/types/manager';

import { get, post } from './client';

/**
 * `/api/hierarchy` — the calls a MANAGER makes from the phone
 * (backend routes/hierarchy.js, controllers/hierarchyController.js):
 *
 *   GET  /users                       their own clients, paged, searchable
 *   POST /clients                     open a client; the credentials come back ONCE
 *   POST /clients/:id/reset-password  a new password for one of their clients
 *   POST /clients/:id/add-funds       credit one of their clients' live account
 *                                     (needs DEPOSITS, not USER_MANAGEMENT)
 *
 * The first three pass `requireManagerPermission('USER_MANAGEMENT')` first. With
 * that switched off the server answers 403 PERMISSION_DENIED; with the
 * manager's whole access off, 403 MANAGER_DISABLED on every request; with the
 * hierarchy module off, 404 NOT_FOUND. `managerAccessOf` turns those into a
 * state a screen can explain, so none of them reads as "something went wrong".
 *
 * Read defensively: the list rows are raw User documents.
 */

type Raw = Record<string, unknown>;

const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});

const text = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

const textOrNull = (v: unknown): string | null => {
  const s = text(v).trim();
  return s ? s : null;
};

const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

const positiveInt = (v: unknown, fallback: number): number => {
  const n = numOrNull(v);
  return n !== null && n >= 1 ? Math.floor(n) : fallback;
};

/** A page a phone can scroll in one go; the server allows up to 200. */
export const MANAGED_USERS_PAGE_SIZE = 30;

/**
 * The placeholder the server stores for a client opened without an email
 * (`client.…@desk.invalid`). It is not an address — `.invalid` is reserved
 * so nothing can ever be delivered there — and is never shown as one.
 */
const PLACEHOLDER_EMAIL = /@desk\.invalid$/i;

export const adaptManagedUser = (raw: unknown): ManagedUser | null => {
  const r = obj(raw);
  const id = text(r._id) || text(r.id);
  if (!id) return null;
  const email = textOrNull(r.email);
  return {
    id,
    name: [text(r.firstName).trim(), text(r.lastName).trim()].filter(Boolean).join(' '),
    loginId: textOrNull(r.userUid),
    email: email && !PLACEHOLDER_EMAIL.test(email) ? email : null,
    phone: textOrNull(r.phone),
    // The web's own reading: only an explicit false is inactive.
    isActive: r.isActive !== false,
    kycStatus: textOrNull(r.kycStatus),
    createdAt: textOrNull(r.createdAt),
    lastLoginAt: textOrNull(r.lastLoginAt),
  };
};

/** hierarchyService.paginate's `{ items, total, page, limit }`. */
export const adaptManagedUsersPage = (raw: unknown, requestedLimit = MANAGED_USERS_PAGE_SIZE): ManagedUsersPage => {
  const r = obj(raw);
  const list = Array.isArray(r.items) ? r.items : Array.isArray(raw) ? raw : [];
  const items = list.map(adaptManagedUser).filter((u): u is ManagedUser => u !== null);
  const limit = positiveInt(r.limit, requestedLimit);
  const total = Math.max(numOrNull(r.total) ?? items.length, items.length);
  return {
    items,
    total,
    page: positiveInt(r.page, 1),
    limit,
    pages: Math.max(1, Math.ceil(total / limit)),
  };
};

/**
 * createClient / resetClientPassword's answer. Null without a Login ID or a
 * password: credentials the client cannot sign in with must never be shown
 * as if they were complete.
 */
export const adaptClientCredentials = (raw: unknown): ClientCredentials | null => {
  const r = obj(raw);
  const loginId = textOrNull(r.loginId);
  const password = text(r.password);
  if (!loginId || !password) return null;
  return {
    userId: text(r.userId) || text(r._id),
    loginId,
    accountNumber: textOrNull(r.accountNumber),
    password,
    passwordGenerated: r.passwordGenerated === true,
    name: text(r.name).trim(),
    email: textOrNull(r.email),
    leverage: numOrNull(r.leverage),
    amount: numOrNull(r.amount),
    currency: textOrNull(r.currency),
  };
};

/**
 * Whether a refusal means "you may not use My Users" rather than "this one
 * request failed". Read from the server's CODE, never from the status alone:
 * a 403 also carries OVER_DEPOSIT_LIMIT (the amount is over the manager's
 * ceiling) and a 404 USER_NOT_FOUND (that one client) — both of which belong
 * on the form, not on a locked screen.
 */
export const managerAccessOf = (error: NormalisedError): Exclude<ManagerAccess, 'granted'> | null => {
  switch (error.code) {
    case 'PERMISSION_DENIED':
      return 'denied';
    case 'MANAGER_DISABLED':
      return 'disabled';
    // requireHierarchy (module switched off) and an older server without the
    // route both answer this.
    case 'NOT_FOUND':
      return 'unavailable';
    default:
      return null;
  }
};

/**
 * The create body. Blank optional fields are left out rather than sent as ''
 * — the server reads both as "not given", and an absent key cannot be
 * misread. The password goes exactly as typed (only an all-blank one means
 * "generate"), since it is what the client will type.
 */
export const newClientBody = (form: NewClientForm): Record<string, string | number> => {
  const body: Record<string, string | number> = { firstName: form.firstName.trim() };
  const lastName = form.lastName.trim();
  const email = form.email.trim().toLowerCase();
  const phone = form.phone.trim();
  if (lastName) body.lastName = lastName;
  if (email) body.email = email;
  if (phone) body.phone = phone;
  if (form.password.trim() !== '') body.password = form.password;
  if (form.leverage !== '') body.leverage = Number(form.leverage);
  // The web sends `amount || 0`; 0 opens the account unfunded.
  body.amount = form.amount !== '' ? Number(form.amount) : 0;
  return body;
};

/** addFunds' answer; null without the amount the server says it credited. */
export const adaptFundsAdded = (raw: unknown): FundsAdded | null => {
  const r = obj(raw);
  const amount = numOrNull(r.amount);
  if (amount === null || amount <= 0) return null;
  return {
    userId: text(r.userId),
    loginId: textOrNull(r.loginId),
    name: text(r.name).trim(),
    accountNumber: textOrNull(r.accountNumber),
    amount,
    currency: textOrNull(r.currency) ?? 'USD',
    balance: numOrNull(r.balance),
  };
};

const incomplete = (context: string): NormalisedError => ({
  kind: 'server',
  message: 'The server did not send the Login ID and password back. Check the client in the web console before trying again.',
  retryable: false,
  debug: context,
});

export const hierarchyApi = {
  /** The signed-in manager's own clients (the server scopes it). `search` matches name, email and phone. */
  async users(query: { search?: string; page?: number; limit?: number } = {}): Promise<ManagedUsersPage> {
    const limit = query.limit ?? MANAGED_USERS_PAGE_SIZE;
    const params: Record<string, string | number> = { page: query.page ?? 1, limit };
    const search = query.search?.trim();
    if (search) params.search = search;
    const body = await get<unknown>(ENDPOINTS.hierarchyUsers, { params }, 'hierarchy.users');
    return adaptManagedUsersPage(body, limit);
  },

  /**
   * Open a client with a live account (and the opening balance, if any).
   * Not retried on a dropped answer: the client may well exist already, and
   * a second call would open a second one.
   */
  async createClient(form: NewClientForm): Promise<ClientCredentials> {
    const body = await post<unknown>(ENDPOINTS.hierarchyClients, newClientBody(form), {}, 'hierarchy.createClient');
    const credentials = adaptClientCredentials(body);
    if (!credentials) throw incomplete('hierarchy.createClient');
    return credentials;
  },

  /** A new password (blank → generated). Every session the client had is signed out. */
  async resetClientPassword(userId: string, password?: string): Promise<ClientCredentials> {
    const body = await post<unknown>(
      `${ENDPOINTS.hierarchyClients}/${encodeURIComponent(userId)}/reset-password`,
      password && password.trim() !== '' ? { password } : {},
      {},
      'hierarchy.resetClientPassword',
    );
    const credentials = adaptClientCredentials(body);
    if (!credentials) throw incomplete('hierarchy.resetClientPassword');
    return credentials;
  },

  /**
   * "Not enough money? Contact your Manager to add funds." Credits the
   * client's live trading account (ledger ADJUSTMENT + audit on the server).
   * Not retried on a dropped answer: the money may already be in, and a
   * second call would add it twice.
   */
  async addFunds(userId: string, amount: number, note?: string): Promise<FundsAdded> {
    const trimmed = note?.trim();
    const body = await post<unknown>(
      `${ENDPOINTS.hierarchyClients}/${encodeURIComponent(userId)}/add-funds`,
      { amount, ...(trimmed ? { note: trimmed } : {}) },
      {},
      'hierarchy.addFunds',
    );
    const added = adaptFundsAdded(body);
    if (!added) {
      throw {
        kind: 'server',
        message: 'The server did not confirm the amount. Check the client in the web console before trying again.',
        retryable: false,
        debug: 'hierarchy.addFunds',
      } satisfies NormalisedError;
    }
    return added;
  },
};

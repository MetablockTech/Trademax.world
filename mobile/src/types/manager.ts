/**
 * The manager's "My Users" contracts (backend routes/hierarchy.js).
 *
 * A MANAGER signs in to this app to look after their own clients — list
 * them, open a new one and hand over its credentials, reset a password, and
 * add funds when a client runs short (with the DEPOSITS module switched on).
 * It is deliberately nothing more: orders, reports and support chats stay in
 * the web admin console.
 */

/** One of the manager's own clients, as GET /api/hierarchy/users lists it. */
export interface ManagedUser {
  id: string;
  /** First and last name; '' when the server has neither. */
  name: string;
  /** The permanent User ID the client signs in with (USR100245). */
  loginId: string | null;
  /**
   * A real address, or null. A desk client opened without one is stored with
   * a placeholder on the reserved `.invalid` domain, which is not an address
   * anyone can write to — showing it would only invite someone to try.
   */
  email: string | null;
  phone: string | null;
  isActive: boolean;
  /** NOT_SUBMITTED | PENDING | APPROVED | REJECTED. */
  kycStatus: string | null;
  createdAt: string | null;
  lastLoginAt: string | null;
}

/**
 * One page of the list. The server pages it (`page`, `limit`, `total`);
 * `pages` is derived here so a screen never divides by a missing limit.
 *
 * The list carries the USER record only — no trading account, no balance.
 * The account number arrives with a client's credentials, not with the list.
 */
export interface ManagedUsersPage {
  items: ManagedUser[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

/** The New client form, as typed. Strings throughout: nothing is parsed until it is sent. */
export interface NewClientForm {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  /** Blank → the server generates one (8 characters, no look-alikes). */
  password: string;
  /** 1:x. Blank → the server's 100. */
  leverage: string;
  /** Opening balance in USD. Blank → 0. */
  amount: string;
}

/**
 * What POST /hierarchy/clients and …/clients/:id/reset-password answer
 * (services/clientProvision.service.js). The password is returned ONCE — the
 * server keeps only its hash — so this object lives in the screen that asked
 * for it and nowhere else: not in a store, not in navigation params.
 */
export interface ClientCredentials {
  userId: string;
  loginId: string;
  /** The client's first live account. Null on a reset when the client has none. */
  accountNumber: string | null;
  password: string;
  /** True when the server picked the password. */
  passwordGenerated: boolean;
  name: string;
  /** A create only; null when the client was opened without an email. */
  email: string | null;
  /** A create only. */
  leverage: number | null;
  /** A create only — the opening balance credited. */
  amount: number | null;
  /** A create only — the account's currency (USD). */
  currency: string | null;
}

/**
 * Whether the server lets this manager use My Users at all.
 *
 *   granted      the list answered
 *   denied       USER_MANAGEMENT is switched off for this manager (Admin →
 *                Manager Access Control) — 403 PERMISSION_DENIED
 *   disabled     the manager's whole access is switched off — 403
 *                MANAGER_DISABLED, which every request then answers
 *   unavailable  the hierarchy module is off on this server — 404 NOT_FOUND
 */
export type ManagerAccess = 'granted' | 'denied' | 'disabled' | 'unavailable';

/**
 * What POST /hierarchy/clients/:id/add-funds answers
 * (clientProvision.service.addFunds): the credit landed on the client's live
 * account; `balance` is that account's wallet balance after it.
 */
export interface FundsAdded {
  userId: string;
  loginId: string | null;
  name: string;
  accountNumber: string | null;
  amount: number;
  currency: string;
  balance: number | null;
}

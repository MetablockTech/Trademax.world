import type { ClientCredentials } from '@/types/manager';

/**
 * The welcome message a manager sends a new client — a line-for-line port of
 * `welcomeMessage` in the admin console's components/NewClientModal.jsx,
 * which builds it in the browser (the server returns the credentials, not the
 * message). The spec's format (docs/FOREX-RULES.md): Broker (Server), Login
 * ID, Password, Name, Amount and the app download link, then the trading
 * guidelines.
 *
 * Kept byte-for-byte with the web's — emoji, spacing, the "—" for a missing
 * value and the amount's `toLocaleString()` — so a client gets the same
 * message whichever screen their manager used. __tests__/managerUsers.test.ts
 * runs the web's own function beside this one and compares.
 */

export interface WelcomeMessageInput {
  /** "Broker (Server)" — the brand the client sees on the sign-in screen. */
  brand: string;
  loginId: string;
  accountNumber?: string | null;
  password: string;
  name?: string | null;
  /** The opening balance. Null / '' prints "—" (a password reset sends no amount). */
  amount?: number | string | null;
  currency?: string | null;
  /** The admin's published app link; absent → "ask your manager". */
  downloadUrl?: string | null;
}

/** The web's own fallback when the console has no brand name. */
export const WELCOME_BRAND_FALLBACK = 'Our Server';

export const welcomeMessage = ({
  brand,
  loginId,
  accountNumber,
  password,
  name,
  amount,
  currency,
  downloadUrl,
}: WelcomeMessageInput): string => {
  const money = amount != null && amount !== '' ? `${Number(amount).toLocaleString()} ${currency || ''}`.trim() : '—';
  return [
    `🚀 Welcome to ${brand}`,
    '',
    `Thank you for choosing ${brand}. Please review the account details and trading guidelines carefully before you begin trading.`,
    '',
    '🔑 ACCOUNT DETAILS',
    `🏢 Broker (Server) : ${brand}`,
    `👤 Login ID : ${loginId}${accountNumber ? `  (Account ${accountNumber})` : ''}`,
    `🔒 Password : ${password}`,
    `📝 Name : ${name || '—'}`,
    `💰 Amount : ${money}`,
    '',
    '📲 Step 1 – Download the Trading App',
    downloadUrl ? `👉 ${downloadUrl}` : '👉 (ask your manager for the app link)',
    '',
    '📈 Trading Information',
    '✅ Market Orders · Pending Orders · Stop Loss Orders',
    '💹 Keep sufficient Free Margin before placing a new trade.',
    '💰 Not enough money? Contact your Manager to add funds.',
    '🔒 Close Only: you can only square off existing positions in that symbol.',
    '⏳ Pending orders: Trade → Orders. 📜 Completed trades: History.',
    '⚡ Keep only 15–20 symbols in Quotes for the best performance.',
    '',
    '🔐 Change your password after first login. Never share your Login ID or Password.',
    `📋 Terms & Conditions apply — see Legal & info in the app.`,
    '',
    `🙏 Thank you for trading with ${brand}.`,
  ].join('\n');
};

/**
 * The message for a server answer, with the web modal's one rule: a password
 * reset is not a funding, so it carries no amount ("—"), whatever the account
 * holds.
 */
export const credentialsMessage = (
  credentials: ClientCredentials,
  mode: 'create' | 'reset',
  brand: string,
  downloadUrl: string | null,
): string =>
  welcomeMessage({
    brand: brand.trim() || WELCOME_BRAND_FALLBACK,
    loginId: credentials.loginId,
    accountNumber: credentials.accountNumber,
    password: credentials.password,
    name: credentials.name,
    amount: mode === 'reset' ? null : credentials.amount,
    currency: credentials.currency,
    downloadUrl,
  });

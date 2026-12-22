import type { ManagerAccess, NewClientForm } from '@/types/manager';

/**
 * The New client and Reset password forms' rules.
 *
 * The web modal (admin NewClientModal.jsx) checks only that a first name is
 * there and strips leverage / amount down to digits as they are typed; the
 * server (services/clientProvision.service.js) decides everything else. The
 * checks below are the SERVER's own rules, with its own words, run before the
 * request so a phone user sees the problem under the field instead of after
 * a round-trip. They can only refuse what the server would refuse — the
 * constants are read against the backend source by a test.
 */

/** clientProvision.service.js EMAIL_RE. */
export const CLIENT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** clientProvision.service.js MAX_OPENING — the largest opening balance. */
export const MAX_OPENING_AMOUNT = 100_000_000;
/** The server's password bounds when one is typed (blank = generate). */
export const CLIENT_PASSWORD_MIN = 6;
export const CLIENT_PASSWORD_MAX = 64;
export const LEVERAGE_MIN = 1;
export const LEVERAGE_MAX = 1000;

/** The web form's starting values — leverage pre-filled at the server's default. */
export const EMPTY_NEW_CLIENT: NewClientForm = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  password: '',
  leverage: '100',
  amount: '',
};

/** Digits only, as the web's leverage box. */
export const sanitizeLeverage = (value: string): string => value.replace(/\D/g, '');

/**
 * Digits and ONE decimal point. The web keeps every dot ("1.2.3"), which the
 * server then refuses as not a number; one dot is all an amount can hold.
 */
export const sanitizeAmount = (value: string): string => {
  const cleaned = value.replace(/,/g, '.').replace(/[^0-9.]/g, '');
  const dot = cleaned.indexOf('.');
  return dot < 0 ? cleaned : `${cleaned.slice(0, dot + 1)}${cleaned.slice(dot + 1).replace(/\./g, '')}`;
};

export type NewClientErrors = Partial<Record<keyof NewClientForm, string>>;

/** A typed password, judged as the server judges it; blank is fine (one is generated). */
export const clientPasswordError = (password: string): string | null => {
  if (password.trim() === '') return null;
  if (password.length < CLIENT_PASSWORD_MIN || password.length > CLIENT_PASSWORD_MAX) {
    return `The password must be ${CLIENT_PASSWORD_MIN} to ${CLIENT_PASSWORD_MAX} characters.`;
  }
  return null;
};

/** Every field at once — an empty object means the form may be sent. */
export const validateNewClient = (form: NewClientForm): NewClientErrors => {
  const errors: NewClientErrors = {};

  if (!form.firstName.trim()) errors.firstName = "Enter the client's name.";

  const email = form.email.trim().toLowerCase();
  if (email && (!CLIENT_EMAIL_RE.test(email) || email.length > 254)) {
    errors.email = 'Enter a valid email, or leave it blank.';
  }

  if (form.leverage !== '') {
    const leverage = Number(form.leverage);
    if (!Number.isInteger(leverage) || leverage < LEVERAGE_MIN || leverage > LEVERAGE_MAX) {
      errors.leverage = `Leverage must be a whole number from ${LEVERAGE_MIN} to ${LEVERAGE_MAX}.`;
    }
  }

  if (form.amount !== '') {
    const amount = Number(form.amount);
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_OPENING_AMOUNT) {
      errors.amount = 'Enter an opening amount of 0 or more.';
    }
  }

  const password = clientPasswordError(form.password);
  if (password) errors.password = password;

  return errors;
};

/**
 * Where a refusal from the server belongs on the form. A code the form has no
 * field for stays in the banner.
 */
export const fieldForClientError = (code: string | undefined): keyof NewClientForm | null => {
  switch (code) {
    case 'EMAIL_TAKEN':
      return 'email';
    // The manager's own per-credit ceiling (Hierarchy → Limits).
    case 'OVER_DEPOSIT_LIMIT':
      return 'amount';
    default:
      return null;
  }
};

/** What a manager is told when the server will not let them in — never a bare "forbidden". */
export const managerAccessMessage = (access: Exclude<ManagerAccess, 'granted'>): { title: string; message: string } => {
  switch (access) {
    case 'denied':
      return {
        title: 'User Management is off',
        message: 'Your account does not have User Management. Ask your admin to enable User Management for you.',
      };
    case 'disabled':
      return {
        title: 'Manager access disabled',
        message: 'Manager access has been disabled. Contact your administrator.',
      };
    case 'unavailable':
    default:
      return {
        title: 'My Users is not available',
        message: 'User management is switched off on this server. Contact your administrator.',
      };
  }
};

/** The Add funds amount, judged as the server judges it. Null = ready. */
export const addFundsAmountError = (amount: string): string | null => {
  const n = Number(amount);
  if (amount.trim() === '' || !Number.isFinite(n) || n <= 0) return 'Enter an amount greater than 0.';
  if (n > MAX_OPENING_AMOUNT) return `One credit can be at most ${MAX_OPENING_AMOUNT.toLocaleString()}.`;
  return null;
};

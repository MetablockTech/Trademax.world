/**
 * The sign-in, sign-up and reset forms' rules and the country list, pinned
 * case by case by `authForms.test.ts` and checked against the server's own
 * rules where it has one (the password minimum, the phone it stores).
 *
 * Each validator answers null when the value is fine, else a short message.
 * The server still validates everything; these are about telling the trader
 * before a round-trip, not about security.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NAME_RE = /^[\p{L}][\p{L}\s'-]{0,49}$/u;
const PHONE_RE = /^\+?[0-9]{7,15}$/;
const TOTP_RE = /^[0-9]{6}$/;
const BACKUP_RE = /^[A-Z0-9]{4}-?[A-Z0-9]{4}$/;

export const v = {
  email(value: string): string | null {
    const s = (value || '').trim();
    if (!s) return 'Email is required';
    if (s.length > 254) return 'Email is too long';
    if (!EMAIL_RE.test(s)) return 'Enter a valid email address';
    return null;
  },

  /** `strict` (sign-up): at least three of lower, upper, digit, symbol. */
  password(value: string, { strict = false }: { strict?: boolean } = {}): string | null {
    const s = value || '';
    if (!s) return 'Password is required';
    if (s.length < 8) return 'At least 8 characters';
    if (s.length > 128) return 'Password is too long';
    if (strict) {
      const classes =
        (/[a-z]/.test(s) ? 1 : 0) + (/[A-Z]/.test(s) ? 1 : 0) + (/\d/.test(s) ? 1 : 0) + (/[^A-Za-z0-9]/.test(s) ? 1 : 0);
      if (classes < 3) return 'Mix letters, numbers, and a symbol';
    }
    return null;
  },

  passwordConfirm(value: string, original: string): string | null {
    if (!value) return 'Confirm your password';
    if (value !== original) return 'Passwords do not match';
    return null;
  },

  firstName(value: string): string | null {
    const s = (value || '').trim();
    if (!s) return 'First name is required';
    if (!NAME_RE.test(s)) return 'Letters, hyphens, and apostrophes only';
    return null;
  },

  lastName(value: string): string | null {
    const s = (value || '').trim();
    if (!s) return null;
    if (!NAME_RE.test(s)) return 'Letters, hyphens, and apostrophes only';
    return null;
  },

  phone(value: string): string | null {
    const s = (value || '').trim();
    if (!s) return null;
    if (!PHONE_RE.test(s)) return 'Enter 7–15 digits (optional + prefix)';
    return null;
  },

  country(value: string): string | null {
    const s = (value || '').trim();
    if (!s) return 'Pick a country';
    if (!/^[A-Z]{2}$/.test(s)) return 'Invalid country code';
    return null;
  },

  totp(value: string): string | null {
    const s = (value || '').replace(/\s/g, '');
    if (!s) return 'Enter the 6-digit code';
    if (!TOTP_RE.test(s)) return 'Code must be 6 digits';
    return null;
  },

  backupCode(value: string): string | null {
    const s = (value || '').trim().toUpperCase();
    if (!s) return 'Enter your backup code';
    if (!BACKUP_RE.test(s)) return 'Format: XXXX-XXXX';
    return null;
  },
};

/** Run on every keystroke, so the form never holds a character the server would refuse. */
export const sanitize = {
  email: (s: string): string => (s || '').replace(/\s+/g, '').toLowerCase().slice(0, 254),
  phone: (s: string): string => {
    const cleaned = (s || '').replace(/[^\d+]/g, '');
    return cleaned.startsWith('+')
      ? `+${cleaned.slice(1).replace(/\+/g, '').slice(0, 15)}`
      : cleaned.replace(/\+/g, '').slice(0, 15);
  },
  name: (s: string): string => (s || '').replace(/[^\p{L}\s'-]/gu, '').slice(0, 50),
  totp: (s: string): string => (s || '').replace(/\D/g, '').slice(0, 6),
  backupCode: (s: string): string => {
    const raw = (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
  },
};

/* ── Sign-up ──────────────────────────────────────────────────────────── */

export interface RegisterForm {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  phone: string;
  country: string;
}

export type RegisterField = keyof RegisterForm;

/** Register.jsx validateAll(): every field's refusal, empty when it may be sent. */
export const validateRegister = (f: RegisterForm): Partial<Record<RegisterField, string>> => {
  const all: Record<RegisterField, string | null> = {
    email: v.email(f.email),
    password: v.password(f.password, { strict: true }),
    firstName: v.firstName(f.firstName),
    lastName: v.lastName(f.lastName),
    phone: v.phone(f.phone),
    country: v.country(f.country),
  };
  const out: Partial<Record<RegisterField, string>> = {};
  for (const [k, msg] of Object.entries(all) as [RegisterField, string | null][]) if (msg) out[k] = msg;
  return out;
};

/**
 * The body Register.jsx posts: trimmed, the email lower-cased, the country
 * upper-cased. No referral code: the Partner / IB program is switched off, so
 * sign-up never attaches a client to a partner.
 */
export const serialiseRegister = (f: RegisterForm): RegisterForm => ({
  email: f.email.trim().toLowerCase(),
  password: f.password,
  firstName: f.firstName.trim(),
  lastName: f.lastName.trim(),
  phone: f.phone.trim(),
  country: f.country.trim().toUpperCase(),
});

/**
 * Which field a refused sign-up points at (authController.register's codes),
 * and what that field should say. Null: show the server's message on its own.
 */
export const registerRefusalField = (code: string | undefined, message: string): { field: RegisterField; message: string } | null => {
  switch (code) {
    case 'DUPLICATE_EMAIL':
      return { field: 'email', message: 'This email is already registered' };
    case 'DUPLICATE_PHONE':
      return { field: 'phone', message: 'This phone is already registered with another account' };
    default:
      return null;
  }
};

/**
 * Register.jsx PasswordStrength: 0–4 and its label. Length earns up to two
 * points, the variety of characters up to two more.
 */
export const passwordStrength = (password: string): { score: number; label: string } => {
  const len = password.length;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  const score = (len >= 8 ? 1 : 0) + (len >= 12 ? 1 : 0) + Math.min(2, kinds - 1);
  const safe = Math.max(0, Math.min(4, score));
  return {
    score: safe,
    label: len === 0 ? 'Min 8 characters · mix letters, numbers, symbols' : PASSWORD_STRENGTH_LABELS[safe]!,
  };
};

export const PASSWORD_STRENGTH_LABELS = ['Too short', 'Weak', 'Fair', 'Strong', 'Excellent'] as const;

/* ── Countries ────────────────────────────────────────────────────────── */

/** ISO 3166 alpha-2 codes, India first. */
export const COUNTRY_OPTIONS: readonly { code: string; name: string }[] = [
  { code: 'IN', name: 'India' },
  { code: 'US', name: 'United States' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'CA', name: 'Canada' },
  { code: 'AU', name: 'Australia' },
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'SG', name: 'Singapore' },
  { code: 'HK', name: 'Hong Kong' },
  { code: 'JP', name: 'Japan' },
  { code: 'KR', name: 'South Korea' },
  { code: 'CN', name: 'China' },
  { code: 'DE', name: 'Germany' },
  { code: 'FR', name: 'France' },
  { code: 'IT', name: 'Italy' },
  { code: 'ES', name: 'Spain' },
  { code: 'NL', name: 'Netherlands' },
  { code: 'CH', name: 'Switzerland' },
  { code: 'SE', name: 'Sweden' },
  { code: 'NO', name: 'Norway' },
  { code: 'DK', name: 'Denmark' },
  { code: 'FI', name: 'Finland' },
  { code: 'IE', name: 'Ireland' },
  { code: 'NZ', name: 'New Zealand' },
  { code: 'ZA', name: 'South Africa' },
  { code: 'BR', name: 'Brazil' },
  { code: 'MX', name: 'Mexico' },
  { code: 'AR', name: 'Argentina' },
  { code: 'TR', name: 'Türkiye' },
  { code: 'SA', name: 'Saudi Arabia' },
  { code: 'EG', name: 'Egypt' },
  { code: 'NG', name: 'Nigeria' },
  { code: 'KE', name: 'Kenya' },
  { code: 'PK', name: 'Pakistan' },
  { code: 'BD', name: 'Bangladesh' },
  { code: 'LK', name: 'Sri Lanka' },
  { code: 'NP', name: 'Nepal' },
  { code: 'TH', name: 'Thailand' },
  { code: 'VN', name: 'Vietnam' },
  { code: 'PH', name: 'Philippines' },
  { code: 'ID', name: 'Indonesia' },
  { code: 'MY', name: 'Malaysia' },
];

export const countryName = (code: string): string => COUNTRY_OPTIONS.find((c) => c.code === code)?.name ?? code;

/* ── Sign-in ──────────────────────────────────────────────────────────── */

export type TwoFactorMode = 'totp' | 'backup';

/** Login.jsx validate(): email and password, and the 2FA code once asked for. */
export const validateLogin = (f: {
  email: string;
  password: string;
  twoFactorCode: string;
  show2FA: boolean;
  mode: TwoFactorMode;
}): { email?: string; password?: string; twoFactor?: string } => {
  const out: { email?: string; password?: string; twoFactor?: string } = {};
  // Email, or the Login ID from the broker's welcome message (the User ID
  // USR100245 or a trading account number) — MT5-style sign-in. The server
  // looks a Login ID up by User ID, then by account number.
  const e = f.email.includes('@')
    ? v.email(f.email)
    : !f.email.trim() ? 'Email or Login ID is required'
      : /^[a-z0-9]{3,40}$/i.test(f.email) ? null : 'Enter a valid email or Login ID';
  const p = v.password(f.password);
  if (e) out.email = e;
  if (p) out.password = p;
  if (f.show2FA) {
    const t = f.mode === 'backup' ? v.backupCode(f.twoFactorCode) : v.totp(f.twoFactorCode);
    if (t) out.twoFactor = t;
  }
  return out;
};

/** The server asks for a code with `2FA_REQUIRED` (authController.login). */
export const needsTwoFactor = (code: string | undefined): boolean => code === '2FA_REQUIRED';

/* ── Reset by emailed code ────────────────────────────────────────────── */

/** ForgotPassword.jsx: a new code may be asked for after this long. */
export const RESEND_COOLDOWN_SEC = 60;

/** A reset that must start again (passwordResetOtpController). */
export const resetMustRestart = (code: string | undefined): boolean =>
  code === 'RESET_TOKEN_INVALID' || code === 'RESET_NOT_VERIFIED';

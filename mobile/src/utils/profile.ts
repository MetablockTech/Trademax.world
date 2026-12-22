/**
 * Profile → KYC, Security and Devices — their decisions, kept pure so each
 * is pinned by a test.
 */

// ── Password ─────────────────────────────────────────────────────────────

/**
 * The web's checklist (Profile.jsx / ForgotPassword.jsx), which is the
 * server's own policy (backend/src/utils/passwordPolicy.js): ALL must pass.
 */
export const PASSWORD_RULES: readonly { label: string; test: (p: string) => boolean }[] = [
  { label: 'At least 8 characters', test: (p) => p.length >= 8 },
  { label: 'One uppercase letter', test: (p) => /[A-Z]/.test(p) },
  { label: 'One lowercase letter', test: (p) => /[a-z]/.test(p) },
  { label: 'One number', test: (p) => /[0-9]/.test(p) },
  { label: 'One special character', test: (p) => /[^A-Za-z0-9]/.test(p) },
];

export const PASSWORD_MAX = 128;

export const passwordRulesPass = (p: string): boolean => p.length <= PASSWORD_MAX && PASSWORD_RULES.every((r) => r.test(p));

/** The form's checks, in the web's order and words. Null = ready. */
export const changePasswordError = (current: string, next: string, confirm: string): string | null => {
  if (!current) return 'Enter your current password';
  if (!passwordRulesPass(next)) return 'New password does not meet all requirements';
  if (!(next && next === confirm)) return 'Passwords do not match';
  return null;
};

/**
 * The first-sign-in change (SetNewPasswordScreen): the Profile checks, plus
 * the server's own refusal of a new password equal to the current one
 * (authController.changePassword → SAME_PASSWORD), caught before sending.
 */
export const firstPasswordChangeError = (current: string, next: string, confirm: string): string | null => {
  const base = changePasswordError(current, next, confirm);
  if (base) return base;
  if (next === current) return 'Choose a password different from the current one';
  return null;
};

// ── Two-factor ───────────────────────────────────────────────────────────

/** Digits only, six at most — what an authenticator shows. */
export const sanitizeTotp = (text: string): string => text.replace(/\D/g, '').slice(0, 6);

/**
 * The issuer authController.setup2FA gives the authenticator
 * (`authenticator.keyuri(user.email, 'TradingPlatform', secret)`).
 */
export const TOTP_ISSUER = 'TradingPlatform';

/**
 * The otpauth:// link the server's QR encodes. A phone cannot scan its own
 * screen — the web's QR assumes a second device — so the app also hands the
 * secret straight to an authenticator installed on THIS phone.
 */
export const otpauthUri = (email: string, secret: string): string =>
  `otpauth://totp/${encodeURIComponent(TOTP_ISSUER)}:${encodeURIComponent(email)}` +
  `?secret=${secret}&period=30&digits=6&algorithm=SHA1&issuer=${encodeURIComponent(TOTP_ISSUER)}`;

// ── KYC ──────────────────────────────────────────────────────────────────

export type KycDocType = 'ID_FRONT' | 'ID_BACK' | 'SELFIE' | 'ADDRESS_PROOF';

/** The picker's options, in the web's order and words. */
export const KYC_DOC_TYPES: readonly { value: KycDocType; label: string }[] = [
  { value: 'ID_FRONT', label: 'ID Card / Passport — Front' },
  { value: 'ID_BACK', label: 'ID Card — Back' },
  { value: 'SELFIE', label: 'Selfie with ID' },
  { value: 'ADDRESS_PROOF', label: 'Address proof (utility bill, bank statement)' },
];

/** The server's cap (complianceController) — 10 MB of file. */
export const KYC_MAX_BYTES = 10 * 1024 * 1024;

/**
 * The data-URL ceiling a picked photo is compressed under. Large enough that
 * the first rung of the ladder (1600 px) passes — an ID must stay readable —
 * and far under the server's 10 MB.
 */
export const KYC_MAX_DATA_URL = 4 * 1024 * 1024;

/**
 * The account-level status the KYC tab shows. Documents on file under a
 * NOT_SUBMITTED account are under review (accounts that uploaded under the
 * old two-document rule never flipped), so that reads as PENDING. A rejected
 * document does not count as on file.
 */
export const effectiveKycStatus = (raw: string | null | undefined, docs: readonly { status: string }[]): string => {
  const s = raw || 'NOT_SUBMITTED';
  return s === 'NOT_SUBMITTED' && docs.some((d) => d.status !== 'REJECTED') ? 'PENDING' : s;
};

/**
 * A document keeps its OWN verdict; the account status fills in only a row
 * still marked PENDING after the account has been decided (older reviews set
 * the account and nothing else). A REJECTED document under an approved
 * account stays rejected — the web once showed it as approved, so it was
 * never replaced.
 */
export const kycRowStatus = (docStatus: string, accountStatus: string | null | undefined): string => {
  const acc = accountStatus || 'NOT_SUBMITTED';
  return docStatus === 'PENDING' && acc !== 'PENDING' && acc !== 'NOT_SUBMITTED' ? acc : docStatus;
};

/** Profile.jsx statusMeta — the sentence under the status. */
export const KYC_STATUS_TEXT: Record<string, string> = {
  APPROVED: 'Your identity is verified. You have full trading access.',
  PENDING: 'We are reviewing your documents. This usually takes 1-2 business days.',
  REJECTED: 'Your submission was rejected. Please re-upload corrected documents.',
  NOT_SUBMITTED: 'Verify your identity to unlock Live trading and withdrawals.',
};

export type KycTone = 'up' | 'warning' | 'down' | 'muted';

export const kycTone = (status: string): KycTone =>
  status === 'APPROVED' ? 'up' : status === 'REJECTED' ? 'down' : status === 'PENDING' ? 'warning' : 'muted';

/** `ID_FRONT` → the picker's own words, else the code with spaces. */
export const kycDocLabel = (docType: string): string =>
  KYC_DOC_TYPES.find((d) => d.value === docType)?.label ?? docType.replace(/_/g, ' ');

// ── Sessions ─────────────────────────────────────────────────────────────

export const sessionsSubtitle = (loading: boolean, n: number): string =>
  loading ? 'Loading…' : `${n} active session${n === 1 ? '' : 's'}`;

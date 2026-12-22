import { ENDPOINTS } from '@/constants/env';
import type { AuthUser, LoginRequest, LoginResponse } from '@/types/auth';
import type { RegisterForm } from '@/utils/authForms';

import { del, get, post } from './client';

/** Raw login payload — the backend nests the user under `user`. */
interface RawLoginResponse {
  accessToken: string;
  refreshToken: string;
  user: RawUser;
  /** Also on `user`; sent at the top level too by the login answer. */
  mustChangePassword?: boolean;
}

interface RawUser {
  _id?: string;
  id?: string;
  email: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  role: string;
  /** The server's field (User.isEmailVerified). */
  isEmailVerified?: boolean;
  emailVerified?: boolean;
  twoFactorEnabled?: boolean;
  phone?: string;
  kycStatus?: string;
  userUid?: string;
  brokerTerminalEnabled?: boolean;
  kycRejectionReason?: string | null;
  mustChangePassword?: boolean;
  managerPermissions?: Record<string, unknown> | null;
}

/** Only explicit `true` switches count — a missing or malformed map grants nothing. */
const adaptPermissions = (raw: unknown): Record<string, boolean> | null => {
  if (!raw || typeof raw !== 'object') return null;
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) out[k] = v === true;
  return out;
};

/**
 * Mongo documents arrive with `_id`. Every adapter in the API layer maps
 * that to `id` so nothing downstream has to know which database the
 * platform runs on.
 */
export const adaptUser = (raw: RawUser): AuthUser => ({
  id: String(raw._id ?? raw.id ?? ''),
  email: raw.email,
  name: raw.name ?? [raw.firstName, raw.lastName].filter(Boolean).join(' ') ?? null,
  role: raw.role,
  // The server sends `isEmailVerified`. Reading only `emailVerified` made
  // every trader "Not verified", with a resend button, whatever their state.
  emailVerified: raw.isEmailVerified ?? raw.emailVerified ?? false,
  twoFactorEnabled: raw.twoFactorEnabled ?? false,
  firstName: raw.firstName ?? null,
  lastName: raw.lastName ?? null,
  phone: raw.phone ?? null,
  kycStatus: raw.kycStatus ?? null,
  userUid: raw.userUid ?? null,
  kycRejectionReason: raw.kycRejectionReason ?? null,
  // The admin's per-client switch (Admin → Brokers → Client access), resolved
  // server-side by User.toSafeJSON. Only an explicit false turns it off.
  brokerTerminalEnabled: raw.brokerTerminalEnabled !== false,
  // Desk-issued password: only an explicit true holds the app at "Set a new password".
  mustChangePassword: raw.mustChangePassword === true,
  managerPermissions: adaptPermissions(raw.managerPermissions),
});

export const authApi = {
  async login(payload: LoginRequest): Promise<LoginResponse> {
    const data = await post<RawLoginResponse>(
      ENDPOINTS.login,
      {
        email: payload.email,
        password: payload.password,
        ...(payload.twoFactorCode ? { twoFactorCode: payload.twoFactorCode } : {}),
      },
      {},
      'auth.login',
    );
    return {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: adaptUser({
        ...data.user,
        mustChangePassword: data.user?.mustChangePassword === true || data.mustChangePassword === true,
      }),
    };
  },

  async me(): Promise<AuthUser> {
    const data = await get<RawUser>(ENDPOINTS.me, {}, 'auth.me');
    return adaptUser(data);
  },

  /**
   * Best-effort server-side revocation. A failure here is deliberately
   * swallowed by the caller: the local vault is cleared regardless, so a
   * trader on a flaky network is never stuck signed in.
   */
  async logout(): Promise<void> {
    await post<void>(ENDPOINTS.logout, {}, {}, 'auth.logout');
  },

  /**
   * Create an account (authController.register). Answers tokens and the user
   * exactly as sign-in does — the trader is signed in at once. Refusals carry
   * DUPLICATE_EMAIL, DUPLICATE_PHONE, INVALID_REFERRAL_CODE,
   * REFERRER_BLOCKED or AML_BLOCKED.
   */
  async register(form: RegisterForm): Promise<LoginResponse> {
    const data = await post<RawLoginResponse>(ENDPOINTS.register, form, {}, 'auth.register');
    return { accessToken: data.accessToken, refreshToken: data.refreshToken, user: adaptUser(data.user) };
  },

  // ── Forgotten password: emailed code → short ticket → new password ──

  /** Always the same answer whether or not the email exists — no account enumeration. */
  async forgotPassword(email: string): Promise<string> {
    const body = await post<{ message?: string } | null>(ENDPOINTS.forgotPassword, { email }, {}, 'auth.forgotPassword');
    return body?.message || 'If an account exists, an OTP has been sent.';
  },

  /** The code from the email, for a ten-minute reset ticket. INVALID_OTP, OTP_EXPIRED, OTP_LOCKED. */
  async verifyResetOtp(email: string, otp: string): Promise<string> {
    const body = await post<{ resetToken?: string } | null>(ENDPOINTS.verifyResetOtp, { email, otp }, {}, 'auth.verifyResetOtp');
    return body?.resetToken ?? '';
  },

  /** WEAK_PASSWORD, or RESET_TOKEN_INVALID / RESET_NOT_VERIFIED when the reset must start again. */
  async resetPasswordWithOtp(resetToken: string, newPassword: string): Promise<string> {
    const body = await post<{ message?: string } | null>(
      ENDPOINTS.resetPasswordOtp,
      { resetToken, newPassword },
      {},
      'auth.resetPassword',
    );
    return body?.message || 'Password updated. Please log in with your new password.';
  },

  /** The older reset-by-link flow (ResetPassword.jsx): the token from the emailed link. */
  async confirmPasswordReset(token: string, newPassword: string): Promise<void> {
    await post<void>(ENDPOINTS.passwordResetConfirm, { token, newPassword }, {}, 'auth.passwordResetConfirm');
  },

  /** The token from the verification email's link. No session needed. */
  async verifyEmail(token: string): Promise<void> {
    await post<void>(ENDPOINTS.verifyEmail, { token }, {}, 'auth.verifyEmail');
  },

  /** Registers the device for fill / margin notifications (§22). */
  async registerPushToken(token: string, platform: 'ios' | 'android'): Promise<void> {
    await post<void>(ENDPOINTS.pushTokens, { token, platform }, {}, 'auth.pushToken');
  },

  // ── Profile → Security and Devices ───────────────────────────────────

  /**
   * Change the password. `keepRefreshToken` is THIS device's refresh token:
   * the server keeps that one session and signs out every other — without it
   * the trader would be signed out of the phone they just used (the web sends
   * its own the same way).
   */
  async changePassword(currentPassword: string, newPassword: string, keepRefreshToken: string | null): Promise<string> {
    const body = await post<{ message?: string } | null>(
      ENDPOINTS.changePassword,
      { currentPassword, newPassword, ...(keepRefreshToken ? { keepRefreshToken } : {}) },
      {},
      'auth.changePassword',
    );
    return body?.message || 'Password changed. Other devices have been signed out.';
  },

  /** `alreadyVerified` means the email was verified elsewhere — refresh the user, nothing was sent. */
  async resendVerification(): Promise<{ alreadyVerified: boolean }> {
    const body = await post<{ alreadyVerified?: boolean } | null>(ENDPOINTS.resendVerification, {}, {}, 'auth.resendVerification');
    return { alreadyVerified: body?.alreadyVerified === true };
  },

  /** A new secret and its QR (`data:image/png;base64,…`). Nothing is on until `enable2fa`. */
  async setup2fa(): Promise<{ secret: string; qrDataUrl: string }> {
    const body = await post<{ secret?: string; qrDataUrl?: string } | null>(`${ENDPOINTS.twoFactor}/setup`, {}, {}, 'auth.setup2fa');
    return { secret: body?.secret ?? '', qrDataUrl: body?.qrDataUrl ?? '' };
  },

  /** Turns 2FA on. The backup codes are shown ONCE — the server keeps only hashes. */
  async enable2fa(code: string): Promise<{ enabled: boolean; backupCodes: string[] }> {
    const body = await post<{ enabled?: boolean; backupCodes?: unknown[] } | null>(
      `${ENDPOINTS.twoFactor}/enable`,
      { code },
      {},
      'auth.enable2fa',
    );
    return {
      enabled: body?.enabled === true,
      backupCodes: (body?.backupCodes ?? []).filter((c): c is string => typeof c === 'string'),
    };
  },

  async disable2fa(code: string): Promise<void> {
    await post<void>(`${ENDPOINTS.twoFactor}/disable`, { code }, {}, 'auth.disable2fa');
  },

  /** Signed-in sessions. A legacy row without an id cannot be revoked by id. */
  async devices(): Promise<SessionDevice[]> {
    const body = await get<unknown>(ENDPOINTS.devices, {}, 'auth.devices');
    const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : [];
    return rows.map((r) => ({
      id: typeof r.id === 'string' && r.id ? r.id : typeof r._id === 'string' && r._id ? r._id : null,
      deviceInfo: typeof r.deviceInfo === 'string' && r.deviceInfo ? r.deviceInfo : 'Unknown device',
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : null,
    }));
  },

  async revokeDevice(id: string): Promise<void> {
    await del<void>(`${ENDPOINTS.devices}/${encodeURIComponent(id)}`, {}, 'auth.revokeDevice');
  },
};

export interface SessionDevice {
  id: string | null;
  deviceInfo: string;
  createdAt: string | null;
}

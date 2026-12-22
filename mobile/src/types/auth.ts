export interface AuthUser {
  id: string;
  email: string;
  name?: string | null;
  role: string;
  emailVerified?: boolean;
  twoFactorEnabled?: boolean;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  /** NOT_SUBMITTED | PENDING | APPROVED | REJECTED — gates real-money deposits and withdrawals. */
  kycStatus?: string | null;
  /** The permanent public User ID another user sends money to (USR100245). */
  userUid?: string | null;
  /** Why the last KYC review was refused — shown on Profile → KYC. */
  kycRejectionReason?: string | null;
  /** False when an admin has switched the Broker Terminal off for this client. */
  brokerTerminalEnabled?: boolean;
  /**
   * The password was issued by the desk (a Manager / Admin opened the account
   * or reset it): the app shows "Set a new password" before anything else,
   * and the server refuses every other call with 403 PASSWORD_CHANGE_REQUIRED
   * until it is changed.
   */
  mustChangePassword?: boolean;
  /**
   * A MANAGER's module switches (Manager Access Control), e.g. DEPOSITS for
   * "Add funds". Absent for every other role. The server is the authority.
   */
  managerPermissions?: Record<string, boolean> | null;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface LoginRequest {
  email: string;
  password: string;
  /**
   * The authenticator code or a backup code, once the server has asked for
   * one (`2FA_REQUIRED`). The server reads THIS name — the app once sent it
   * as `totp`, which the server never looked at.
   */
  twoFactorCode?: string;
}

export interface LoginResponse extends AuthTokens {
  user: AuthUser;
}

export interface RefreshResponse {
  accessToken: string;
  /** Backends that rotate refresh tokens return a new one here. */
  refreshToken?: string;
}

export type SessionStatus =
  /** Before the stored session has been read from the Keychain. */
  | 'restoring'
  | 'authenticated'
  | 'unauthenticated'
  /** Refresh failed — the trader must sign in again. */
  | 'expired';

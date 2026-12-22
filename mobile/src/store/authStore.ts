import { create } from 'zustand';

import { authApi } from '@/api/auth.api';
import { setSessionExpiredHandler } from '@/api/client';
import { onPasswordChangeRequired } from '@/services/passwordGate';
import { prefsStorage } from '@/services/prefs';
import { secureStorage } from '@/services/secureStorage';
import { snapshotCache } from '@/services/snapshotCache';
import type { NormalisedError } from '@/types/api';
import type { AuthUser, LoginRequest, LoginResponse, SessionStatus } from '@/types/auth';
import type { RegisterForm } from '@/utils/authForms';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { logger } from '@/utils/logger';
import { roleFromAccessToken } from '@/utils/roles';

/**
 * Session state.
 *
 * Tokens are NOT held here — they live in the Keychain and are read by the
 * HTTP client and the socket when needed. Keeping them out of a store that
 * gets logged, serialised in dev tools and snapshotted by error reporters
 * is the entire point.
 */
interface AuthState {
  status: SessionStatus;
  user: AuthUser | null;
  /**
   * The account's role read from the stored access token, set ONLY by an
   * offline launch — the session is kept but `user` is unknown, and the app
   * still has to choose between the trader shell and the manager area. Null
   * whenever `user` is known. See selectRole.
   */
  roleHint: string | null;
  error: NormalisedError | null;
  submitting: boolean;
  /**
   * The password was issued by the desk (User.mustChangePassword): the app
   * shows "Set a new password" before anything else — the server refuses
   * every other call with 403 PASSWORD_CHANGE_REQUIRED until it is changed.
   * From sign-in / `/me`, or raised by any request the server refused so.
   */
  mustChangePassword: boolean;

  restore: () => Promise<void>;
  login: (payload: LoginRequest) => Promise<boolean>;
  /**
   * Create the account and sign in with it. REJECTS with the NormalisedError
   * — the sign-up form maps its code onto a field — and never touches
   * `error`, which belongs to the sign-in form.
   */
  register: (form: RegisterForm) => Promise<LoginResponse>;
  logout: () => Promise<void>;
  /** Called by the HTTP layer when refresh has failed terminally. */
  handleSessionExpired: () => void;
  clearError: () => void;
  /** The server answered 403 PASSWORD_CHANGE_REQUIRED: hold the app at "Set a new password". */
  requirePasswordChange: () => void;
  /**
   * Replace the desk-issued password (POST /auth/change-password, keeping
   * this device's session). Resolves once the server accepted it and the gate
   * is lifted; REJECTS with the NormalisedError (INVALID_CURRENT_PASSWORD,
   * SAME_PASSWORD, WEAK_PASSWORD…) for the form to place.
   */
  changeInitialPassword: (currentPassword: string, newPassword: string) => Promise<void>;
  /** Re-read `/me` quietly (e.g. a manager's module switches); keeps the current user on failure. */
  refreshUser: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'restoring',
  user: null,
  roleHint: null,
  error: null,
  submitting: false,
  mustChangePassword: false,

  /**
   * Silent session restore at launch.
   *
   * A stored token is trusted enough to route the trader past the login
   * screen immediately; `me()` then confirms it in the background. If that
   * call fails for a NETWORK reason the session is kept — being offline is
   * not the same as being signed out, and dumping a trader to a login form
   * they cannot complete would also cost them sight of their positions.
   */
  async restore() {
    const tokens = await secureStorage.getTokens();
    if (!tokens) {
      set({ status: 'unauthenticated', user: null, roleHint: null, mustChangePassword: false });
      return;
    }

    try {
      const user = await authApi.me();
      set({ status: 'authenticated', user, roleHint: null, error: null, mustChangePassword: user.mustChangePassword === true });
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, 'auth.restore');
      if (normalised.kind === 'network' || normalised.kind === 'timeout') {
        // Offline launch: keep the session, let the app run on cached state.
        // The token still says whose session it is, so a manager is not
        // dropped into an empty trading terminal for want of `/me`.
        logger.info('[auth] restore deferred — offline');
        set({ status: 'authenticated', user: get().user, roleHint: roleFromAccessToken(tokens.accessToken) });
        return;
      }
      await secureStorage.clear();
      set({ status: 'unauthenticated', user: null, roleHint: null, mustChangePassword: false });
    }
  },

  async login(payload) {
    set({ submitting: true, error: null });
    try {
      const response = await authApi.login(payload);
      await secureStorage.saveTokens({
        accessToken: response.accessToken,
        refreshToken: response.refreshToken,
      });
      set({
        status: 'authenticated',
        user: response.user,
        roleHint: null,
        submitting: false,
        error: null,
        mustChangePassword: response.user.mustChangePassword === true,
      });
      return true;
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, 'auth.login');
      set({ submitting: false, error: normalised });
      return false;
    }
  },

  async register(form) {
    try {
      const response = await authApi.register(form);
      await secureStorage.saveTokens({ accessToken: response.accessToken, refreshToken: response.refreshToken });
      set({ status: 'authenticated', user: response.user, roleHint: null, error: null, mustChangePassword: false });
      return response;
    } catch (error) {
      throw isNormalisedError(error) ? error : normaliseError(error, 'auth.register');
    }
  },

  async logout() {
    // Server revocation is best effort; the local vault is cleared either
    // way so a trader on a dead network is never trapped in a session.
    try {
      await authApi.logout();
    } catch (error) {
      logger.info('[auth] server logout failed, clearing locally anyway', error);
    }
    await Promise.all([secureStorage.clear(), snapshotCache.clear(), prefsStorage.clear()]);
    set({ status: 'unauthenticated', user: null, roleHint: null, error: null, mustChangePassword: false });
  },

  handleSessionExpired() {
    if (get().status === 'expired') return;
    logger.warn('[auth] session expired');
    set({ status: 'expired', user: null, roleHint: null, mustChangePassword: false });
  },

  clearError() {
    set({ error: null });
  },

  requirePasswordChange() {
    if (get().status !== 'authenticated' || get().mustChangePassword) return;
    logger.info('[auth] password change required');
    const user = get().user;
    set({ mustChangePassword: true, user: user ? { ...user, mustChangePassword: true } : user });
  },

  async changeInitialPassword(currentPassword, newPassword) {
    try {
      const tokens = await secureStorage.getTokens();
      await authApi.changePassword(currentPassword, newPassword, tokens?.refreshToken ?? null);
    } catch (error) {
      throw isNormalisedError(error) ? error : normaliseError(error, 'auth.changePassword');
    }
    const user = get().user;
    set({ mustChangePassword: false, user: user ? { ...user, mustChangePassword: false } : user });
    // The rest of the profile (and, offline-launched, the user itself).
    void get().refreshUser();
  },

  async refreshUser() {
    if (get().status !== 'authenticated') return;
    try {
      const user = await authApi.me();
      // A malformed answer must not replace a good session's user.
      if (!user.id || !user.role) return;
      set({ user, roleHint: null, mustChangePassword: user.mustChangePassword === true });
    } catch (error) {
      logger.info('[auth] user refresh failed', error);
    }
  },
}));

// Wires the HTTP layer's terminal-401 path back into the store without
// creating an import cycle between them.
setSessionExpiredHandler(() => {
  useAuthStore.getState().handleSessionExpired();
});

// Any request the server refused with 403 PASSWORD_CHANGE_REQUIRED.
onPasswordChangeRequired(() => {
  useAuthStore.getState().requirePasswordChange();
});

export const selectIsAuthenticated = (s: AuthState): boolean => s.status === 'authenticated';
export const selectUser = (s: AuthState): AuthUser | null => s.user;
/** The signed-in account's role: the user's, else (offline launch) the token's. */
export const selectRole = (s: AuthState): string | null => s.user?.role ?? s.roleHint ?? null;
export const selectAuthStatus = (s: AuthState): SessionStatus => s.status;
/** Signed in, but the desk-issued password must be replaced before anything else. */
export const selectMustChangePassword = (s: AuthState): boolean => s.status === 'authenticated' && s.mustChangePassword;

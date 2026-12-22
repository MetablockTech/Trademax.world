/**
 * Which app a signed-in account gets.
 *
 * The app is a trading terminal for clients (USER). A MANAGER has no trading
 * accounts of their own — the trader shell would open an empty terminal, a
 * market-data socket and an accounts load for nobody — so a manager gets the
 * manager area instead (navigation/ManagerNavigator): their clients, opening
 * one, resetting a password. Every other role keeps the app as it was.
 */
export const MANAGER_ROLE = 'MANAGER';

export const isManagerRole = (role: string | null | undefined): boolean => role === MANAGER_ROLE;

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** base64url → UTF-8 text, or null. Written out rather than relying on a global `atob`. */
const decodeBase64Url = (input: string): string | null => {
  const s = input.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of s) {
    const v = B64.indexOf(ch);
    if (v < 0) return null;
    buffer = ((buffer << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  try {
    return decodeURIComponent(bytes.map((b) => `%${b.toString(16).padStart(2, '0')}`).join(''));
  } catch {
    return null;
  }
};

/**
 * The `role` claim of an access token (the server signs `{ sub, role }`), or
 * null when it cannot be read.
 *
 * Used for ONE thing: choosing the shell on an offline launch, when the
 * stored session is kept but `/me` could not be asked who it belongs to.
 * Nothing is authorised by it — the server checks the token on every call.
 */
export const roleFromAccessToken = (token: string | null | undefined): string | null => {
  const payload = typeof token === 'string' ? token.split('.')[1] : undefined;
  if (!payload) return null;
  const json = decodeBase64Url(payload);
  if (!json) return null;
  try {
    const claims = JSON.parse(json) as { role?: unknown };
    return typeof claims.role === 'string' && claims.role ? claims.role : null;
  } catch {
    return null;
  }
};

/**
 * Who the trader is signed in as, in the words the broker's welcome message
 * uses: "Broker (Server): <name>, Login ID, Password".
 *
 *   Login ID — the User ID (USR100245) a manager issues a client
 *              (clientProvision.service returns it as `loginId`); sign-in
 *              takes it in place of an email (authController.login).
 *   Server   — the broker's brand name, the same name the sign-in screen
 *              carries (siteContentStore's brand).
 *
 * A client a manager opens without an email is stored with a placeholder
 * address (client.…@desk.invalid). That is plumbing, not an address — it is
 * never shown.
 */

/** The reserved domain the server gives a client opened without an email. */
export const PLACEHOLDER_EMAIL_DOMAIN = '@desk.invalid';

export const isPlaceholderEmail = (email: string | null | undefined): boolean =>
  typeof email === 'string' && email.trim().toLowerCase().endsWith(PLACEHOLDER_EMAIL_DOMAIN);

/** The address to show, or null when there is none worth showing. */
export const displayEmail = (email: string | null | undefined): string | null => {
  const e = typeof email === 'string' ? email.trim() : '';
  return e && !isPlaceholderEmail(e) ? e : null;
};

/** The Login ID a client signs in with — the User ID — or null. */
export const loginIdOf = (user: { userUid?: string | null } | null | undefined): string | null => {
  const id = typeof user?.userUid === 'string' ? user.userUid.trim() : '';
  return id || null;
};

/** The "Server" line: the broker's brand name, or a dash when it is unknown. */
export const serverNameOf = (brandName: string | null | undefined): string => {
  const n = typeof brandName === 'string' ? brandName.trim() : '';
  return n || '—';
};

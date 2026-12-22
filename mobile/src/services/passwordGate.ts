/**
 * "Set a new password" signal — the server answered 403
 * PASSWORD_CHANGE_REQUIRED (the account's password was issued by the desk and
 * must be replaced before anything else).
 *
 * The HTTP client raises it; the auth store listens and holds the app on the
 * set-new-password screen. A tiny module of its own so neither imports the
 * other (and so a test that mocks the HTTP client still gets the store wired).
 */
type Listener = () => void;

const listeners = new Set<Listener>();

/** Subscribe; returns the unsubscribe. */
export const onPasswordChangeRequired = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const notifyPasswordChangeRequired = (): void => {
  listeners.forEach((l) => l());
};

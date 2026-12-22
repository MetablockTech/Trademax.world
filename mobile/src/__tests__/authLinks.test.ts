import fs from 'fs';
import path from 'path';

import { getStateFromPath } from '@react-navigation/native';

/**
 * forexmt5:// links into the signed-out screens (RootNavigator LINKING):
 * every mapped screen is registered where the link can reach it, and the
 * link's query string arrives as the screen's params.
 */

const NAV = fs.readFileSync(path.join(__dirname, '../navigation/RootNavigator.tsx'), 'utf8').replace(/\r\n/g, '\n');

const block = /config: \{\s*screens: \{([^}]+)\}/.exec(NAV)?.[1] ?? '';
const MAP = Object.fromEntries([...block.matchAll(/(\w+): '([^']+)'/g)].map((m) => [m[1]!, m[2]!]));

describe('links into the sign-in screens', () => {
  it("uses the build's own scheme", () => {
    expect(NAV).toContain("import { APP_LINK_PREFIX } from '@/constants/brand';");
    expect(NAV).toContain('prefixes: [APP_LINK_PREFIX]');
  });

  it('maps the web paths, each to a registered sign-in screen', () => {
    expect(MAP).toEqual({
      Login: 'login',
      Register: 'register',
      ForgotPassword: 'forgot-password',
      ResetPassword: 'reset-password',
      VerifyEmail: 'verify-email',
    });
    for (const name of Object.keys(MAP)) expect(NAV).toContain(`<AuthStack.Screen name="${name}"`);
  });

  it('a verification link also works signed in — the screen is on the app stack too', () => {
    expect(NAV).toContain('<RootStack.Screen name="VerifyEmail"');
  });

  it("the link's query becomes the screen's params", () => {
    const config = { screens: MAP };
    expect(getStateFromPath('verify-email?token=abc123', config)?.routes[0]).toMatchObject({ name: 'VerifyEmail', params: { token: 'abc123' } });
    // Sign-up still opens from a link; an old partner `?ref=` is simply ignored by the screen.
    expect(getStateFromPath('register', config)?.routes[0]).toMatchObject({ name: 'Register' });
    expect(getStateFromPath('reset-password?token=t', config)?.routes[0]).toMatchObject({ name: 'ResetPassword', params: { token: 't' } });
  });
});

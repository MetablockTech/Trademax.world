import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet } from 'react-native';

import { authApi } from '@/api/auth.api';
import { AuthShell } from '@/components/auth/AuthFields';
import { Button } from '@/components/common/Button';
import { useTheme } from '@/hooks/useTheme';
import type { AuthStackParamList } from '@/navigation/types';
import { useAuthStore } from '@/store/authStore';
import type { NormalisedError } from '@/types/api';

type State = 'verifying' | 'success' | 'error';

/**
 * Verify email — opened from the
 * verification email's link (forexmt5://verify-email?token=…).
 *
 * Registered in BOTH navigators: signed out it sits in the sign-in stack;
 * signed in it opens over the app, so tapping the link never signs anyone
 * out. Signed in, success re-reads the user, and Profile stops offering to
 * resend.
 *
 * The token posted is the one in the LINK — the app never reads one from
 * anywhere else.
 */
export const VerifyEmailScreen = (): React.JSX.Element => {
  const { colors } = useTheme();
  const navigation = useNavigation();
  const route = useRoute<RouteProp<AuthStackParamList, 'VerifyEmail'>>();
  const token = route.params?.token ?? '';
  const signedIn = useAuthStore((s) => s.status === 'authenticated');
  const restore = useAuthStore((s) => s.restore);

  const [state, setState] = useState<State>(token ? 'verifying' : 'error');
  const [message, setMessage] = useState(token ? '' : 'Missing verification token in the link.');
  // One attempt per token: the server clears it on success, so a second post
  // (a re-render, a remount) would turn a success into "Invalid token".
  const tried = useRef<string | null>(null);

  useEffect(() => {
    if (!token || tried.current === token) return;
    tried.current = token;
    setState('verifying');
    authApi
      .verifyEmail(token)
      .then(() => {
        setState('success');
        if (signedIn) void restore();
      })
      .catch((err: NormalisedError) => {
        setState('error');
        setMessage(err.message || 'Verification failed');
      });
  }, [restore, signedIn, token]);

  const go = (name: string): void => (navigation.navigate as (n: string, p?: object) => void)(name);
  const close = (): void => {
    if (navigation.canGoBack()) navigation.goBack();
    else go(signedIn ? 'Main' : 'Login');
  };

  if (state === 'verifying') {
    return (
      <AuthShell title="Verifying your email…">
        <ActivityIndicator color={colors.accent} style={styles.spinner} />
      </AuthShell>
    );
  }

  if (state === 'success') {
    return (
      <AuthShell title="Email verified!" subtitle="Your account is now fully activated.">
        <Button label={signedIn ? 'Continue' : 'Go to sign in'} onPress={signedIn ? close : () => go('Login')} fullWidth size="lg" />
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Verification failed"
      subtitle={`${message}${signedIn ? ' You can send a new link from Profile.' : ' Sign in and send a new link from Profile.'}`}
    >
      <Button label={signedIn ? 'Close' : 'Back to sign in'} onPress={signedIn ? close : () => go('Login')} fullWidth size="lg" />
    </AuthShell>
  );
};

const styles = StyleSheet.create({
  spinner: { marginTop: 24 },
});

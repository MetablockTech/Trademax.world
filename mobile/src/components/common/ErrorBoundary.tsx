import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { ENV } from '@/constants/env';
import { spacing } from '@/constants/theme';
import { logger } from '@/utils/logger';

import { Button } from './Button';
import { AppText } from './Text';

interface Props {
  children: ReactNode;
  /** Names the region, so a chart crash does not read as an app crash. */
  region?: string;
  fallback?: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Catches render failures so one broken subtree cannot take the terminal
 * down with it.
 *
 * Placed around each tab independently: if the chart throws, the trader
 * keeps their positions, their order ticket and their ability to close.
 * A blank white screen during a volatile move is a trading loss, not just
 * a bug.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Full detail to the log; the screen stays trader-readable.
    logger.error(`[boundary:${this.props.region ?? 'app'}] ${error.message}`, info.componentStack);
  }

  private reset = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback;

    return (
      <View style={styles.container}>
        <AppText variant="heading" tone="secondary">
          This section could not be displayed
        </AppText>
        <AppText variant="body" tone="tertiary" style={styles.message}>
          Your positions and orders are unaffected. Try reloading this section.
        </AppText>
        {ENV.isDev ? (
          <AppText variant="caption" tone="down" style={styles.message}>
            {error.message}
          </AppText>
        ) : null}
        <Button label="Reload" onPress={this.reset} variant="secondary" size="sm" />
      </View>
    );
  }
}
const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xxl,
    gap: spacing.lg,
  },
  message: { textAlign: 'center' },
});

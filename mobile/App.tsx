import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ErrorBoundary } from '@/components/common/ErrorBoundary';
import { ThemeProvider, useTheme } from '@/hooks/useTheme';
import { RootNavigator } from '@/navigation/RootNavigator';

/**
 * Application root.
 *
 * Provider order matters: gesture handling wraps everything (the chart and
 * the sheets depend on it), then safe areas, then the theme — which reads
 * the settings store, so it must sit inside nothing that needs colours.
 */
const ThemedStatusBar = (): React.JSX.Element => {
  const { mode } = useTheme();
  return <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />;
};

export default function App(): React.JSX.Element {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <ThemedStatusBar />
          {/* Outermost boundary. Per-tab boundaries catch most failures
              first; this one only sees something that broke the shell. */}
          <ErrorBoundary region="app">
            <RootNavigator />
          </ErrorBoundary>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

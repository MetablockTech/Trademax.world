import type { WebDestination } from '@/utils/webRoutes';

type Navigate = (name: string, params?: object) => void;

/**
 * Open a `WebDestination` from any screen.
 *
 * Every target is addressed from the drawer's one route, `Tabs`, the way the
 * drawer itself navigates. A navigate action bubbles up until a navigator
 * owns the name, so this works the same from a More-stack screen, a tab's
 * stack or a sheet — and a destination in a DIFFERENT stack (an instrument
 * page from a news article) is reached through the navigator that owns it
 * instead of silently doing nothing.
 */
export const openWebDestination = (navigation: { navigate: unknown }, to: WebDestination): void => {
  const go = navigation.navigate as Navigate;
  switch (to.kind) {
    case 'tab':
      go('Tabs', { screen: to.tab });
      return;
    case 'more':
      go('Tabs', { screen: 'More', params: { screen: to.screen, params: to.params } });
      return;
    case 'instrument':
      go('Tabs', { screen: 'Quotes', params: { screen: 'InstrumentDetail', params: { symbol: to.symbol } } });
      return;
  }
};

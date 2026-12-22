import { useNavigation } from '@react-navigation/native';
import { useCallback } from 'react';
import { Linking } from 'react-native';

import { ENV } from '@/constants/env';
import { webDestination } from '@/utils/webRoutes';

import { openWebDestination } from './openWebDestination';

/**
 * The `onInternalLink` for admin HTML (news, pages): a web path with a screen
 * here opens that screen; any other web path opens the web page, so a link
 * the admin wrote is never dead. An app-scheme link with no screen is
 * dropped — there is no page to open.
 */
export const useWebLinkHandler = (): ((path: string) => void) => {
  const navigation = useNavigation();
  return useCallback(
    (path: string) => {
      const to = webDestination(path);
      if (to) openWebDestination(navigation, to);
      else if (path.startsWith('/')) void Linking.openURL(`${ENV.webOrigin}${path}`).catch(() => undefined);
    },
    [navigation],
  );
};

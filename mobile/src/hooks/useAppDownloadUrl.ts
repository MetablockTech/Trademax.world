import { useEffect, useState } from 'react';

import { cmsApi } from '@/api/cms.api';

/**
 * The admin's published app link, for a welcome message — read when the form
 * opens (as the web modal does), so it is there by the time the credentials
 * come back. Null until it arrives, and null for good when none is published:
 * the message then says to ask the manager for the link, which is the web's
 * wording too. A failure is not shown — the message still goes out.
 */
export const useAppDownloadUrl = (): string | null => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    cmsApi
      .appDownloadUrl()
      .then((u) => {
        if (live) setUrl(u);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return url;
};

import { useCallback, useEffect, useState } from 'react';

import { algoSsoUrl, algoStatus } from '@/api/algo.api';
import { useAccountStore } from '@/store/accountStore';
import { useToastStore } from '@/store/toastStore';

/**
 * The Algorooms link, for a screen that wants an "Algo" control.
 *
 * `enabled` is whether this site has the link on (asked once per app run and
 * shared), `open()` mints the signed landing URL for the selected account and
 * hands it back for the caller to open in the browser. A failure is surfaced
 * as a toast and `open()` resolves to null.
 */
let statusPromise: Promise<boolean> | null = null;
const loadEnabled = (): Promise<boolean> => {
  if (!statusPromise) {
    statusPromise = algoStatus()
      .then((s) => Boolean(s?.enabled))
      .catch(() => {
        statusPromise = null; // a later mount may try again
        return false;
      });
  }
  return statusPromise;
};

export interface AlgoLink {
  enabled: boolean;
  busy: boolean;
  open: (symbol?: string) => Promise<string | null>;
}

export function useAlgoLink(): AlgoLink {
  const accountId = useAccountStore((s) => s.selectedId);
  const showToast = useToastStore((s) => s.show);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void loadEnabled().then((on) => {
      if (alive) setEnabled(on);
    });
    return () => {
      alive = false;
    };
  }, []);

  const open = useCallback(
    async (symbol?: string): Promise<string | null> => {
      if (!accountId) {
        showToast({ title: 'Select a trading account first.', tone: 'down' });
        return null;
      }
      setBusy(true);
      try {
        const link = await algoSsoUrl(accountId, symbol);
        return link.url;
      } catch (err) {
        showToast({
          title: 'Could not open Algorooms.',
          message: err instanceof Error ? err.message : undefined,
          tone: 'down',
        });
        return null;
      } finally {
        setBusy(false);
      }
    },
    [accountId, showToast],
  );

  return { enabled, busy, open };
}

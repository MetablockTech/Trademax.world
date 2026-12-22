import React, { memo, useCallback } from 'react';

import { Toast } from '@/components/common/Toast';
import { useToastStore } from '@/store/toastStore';

/**
 * The single toast, mounted once above the navigator.
 *
 * Outside the navigator on purpose: the order ticket unmounts the moment it
 * submits, and a one-click trade never opens a screen at all, so a toast
 * owned by any screen would vanish before it could be read — which is why
 * placing an order used to give no feedback whatsoever.
 */
export const ToastHost = memo(function ToastHost() {
  const spec = useToastStore((s) => s.spec);
  const seq = useToastStore((s) => s.seq);
  const dismiss = useToastStore((s) => s.dismiss);

  const onDismiss = useCallback(() => dismiss(), [dismiss]);

  return <Toast key={seq} spec={spec} onDismiss={onDismiss} />;
});

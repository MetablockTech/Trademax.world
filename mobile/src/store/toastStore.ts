import { create } from 'zustand';

import type { ToastSpec } from '@/components/common/Toast';

interface ToastState {
  spec: ToastSpec | null;
  /**
   * Bumped on every show.
   *
   * The host keys the card on it, so a second message while the first is
   * still up restarts the animation and the timer instead of swapping the
   * text under a countdown that is already half spent.
   */
  seq: number;
  show: (spec: ToastSpec) => void;
  dismiss: () => void;
}

/**
 * The app's one transient-message channel.
 *
 * A single store rather than a prop on each screen, because the screen that
 * causes the message is often gone before it can be read: the order ticket
 * closes on submit, and a one-click trade has no screen of its own at all.
 * Whoever knows the outcome pushes it here; the host above the navigator
 * shows it.
 */
export const useToastStore = create<ToastState>((set, get) => ({
  spec: null,
  seq: 0,

  show(spec) {
    set({ spec, seq: get().seq + 1 });
  },

  dismiss() {
    set({ spec: null });
  },
}));

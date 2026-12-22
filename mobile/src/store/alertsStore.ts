import { create } from 'zustand';

import { alertsApi } from '@/api/alerts.api';
import type { NormalisedError } from '@/types/api';
import type { AlertRuleRequest, CreateAlertRequest, PriceAlert } from '@/types/alerts';
import { isNormalisedError, normaliseError } from '@/utils/errors';

/**
 * Price alerts. (Watchlists have their own store — store/watchlistStore.)
 *
 * WRITES reject, so the form that called them stays open
 * with what was typed still in it: a silently swallowed failure here tells
 * someone an alert is armed when nothing was saved, and they then stop
 * watching the price themselves.
 */
interface AlertsState {
  alerts: PriceAlert[];

  loading: boolean;
  refreshing: boolean;
  submitting: boolean;
  /** Ids with a toggle or delete in flight, so a row can disable itself. */
  pendingIds: Set<string>;
  error: NormalisedError | null;

  load: (options?: { refresh?: boolean }) => Promise<void>;
  createAlert: (req: CreateAlertRequest) => Promise<PriceAlert>;
  /** Creates (no id) or replaces (id) a TradingView-style alert. Rejects on failure. */
  saveRule: (req: AlertRuleRequest, alertId?: string) => Promise<PriceAlert>;
  removeAlert: (alertId: string) => Promise<void>;
  toggleAlert: (alertId: string) => Promise<void>;
  clearError: () => void;
  reset: () => void;
}

const EMPTY = {
  alerts: [] as PriceAlert[],
};

/** Adds or removes an id without mutating the set React is rendering from. */
const withPending = (set: Set<string>, id: string, on: boolean): Set<string> => {
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
};

export const useAlertsStore = create<AlertsState>((set, get) => ({
  ...EMPTY,
  loading: false,
  refreshing: false,
  submitting: false,
  pendingIds: new Set(),
  error: null,

  async load(options = {}) {
    set(options.refresh ? { refreshing: true } : { loading: get().alerts.length === 0 });

    const [alerts] = await Promise.allSettled([alertsApi.list()]);

    const prev = get();
    const failure = alerts.status === 'rejected' ? alerts.reason : null;

    set({
      alerts: alerts.status === 'fulfilled' ? alerts.value : prev.alerts,
      loading: false,
      refreshing: false,
      error: failure
        ? (isNormalisedError(failure) ? failure : normaliseError(failure, 'alerts.load'))
        : null,
    });
  },

  async createAlert(req) {
    set({ submitting: true, error: null });
    try {
      const created = await alertsApi.create(req);
      set((s) => ({ alerts: [created, ...s.alerts], submitting: false }));
      return created;
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, 'alerts.create');
      set({ submitting: false, error: normalised });
      throw normalised;
    }
  },

  async saveRule(req, alertId) {
    set({ submitting: true, error: null });
    try {
      const saved = alertId ? await alertsApi.update(alertId, req) : await alertsApi.createRule(req);
      set((s) => ({
        alerts: s.alerts.some((a) => a.id === saved.id)
          ? s.alerts.map((a) => (a.id === saved.id ? saved : a))
          : [saved, ...s.alerts],
        submitting: false,
      }));
      return saved;
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, alertId ? 'alerts.update' : 'alerts.create');
      set({ submitting: false, error: normalised });
      throw normalised;
    }
  },

  async removeAlert(alertId) {
    set((s) => ({ pendingIds: withPending(s.pendingIds, alertId, true) }));
    try {
      await alertsApi.remove(alertId);
      set((s) => ({
        alerts: s.alerts.filter((a) => a.id !== alertId),
        pendingIds: withPending(s.pendingIds, alertId, false),
      }));
    } catch (error) {
      // The row stays. Removing it optimistically and then failing would leave
      // a live alert the trader believes they deleted.
      set((s) => ({
        pendingIds: withPending(s.pendingIds, alertId, false),
        error: isNormalisedError(error) ? error : normaliseError(error, 'alerts.remove'),
      }));
    }
  },

  async toggleAlert(alertId) {
    set((s) => ({ pendingIds: withPending(s.pendingIds, alertId, true) }));
    try {
      const current = get().alerts.find((a) => a.id === alertId);
      const saved = await alertsApi.toggle(alertId, current ? !current.isActive : undefined);
      // Applied only AFTER the server agreed, from the server's own row when
      // it sends one. Flipping first and rolling back on failure makes the
      // switch bounce, and on an alert the trader has to be sure which way
      // it actually landed.
      set((s) => ({
        alerts: s.alerts.map((a) => {
          if (a.id !== alertId) return a;
          if (saved) return saved;
          return { ...a, isActive: !a.isActive, status: a.isActive ? 'PAUSED' : 'ACTIVE' };
        }),
        pendingIds: withPending(s.pendingIds, alertId, false),
      }));
    } catch (error) {
      set((s) => ({
        pendingIds: withPending(s.pendingIds, alertId, false),
        error: isNormalisedError(error) ? error : normaliseError(error, 'alerts.toggle'),
      }));
    }
  },

  clearError() {
    set({ error: null });
  },

  reset() {
    set({ ...EMPTY, loading: false, refreshing: false, submitting: false, pendingIds: new Set(), error: null });
  },
}));

export const selectAlerts = (s: AlertsState): PriceAlert[] => s.alerts;
export const selectAlertsLoading = (s: AlertsState): boolean => s.loading;
export const selectAlertsError = (s: AlertsState): NormalisedError | null => s.error;
export const selectAlertsSubmitting = (s: AlertsState): boolean => s.submitting;

/**
 * Armed alerts first, then fired ones.
 *
 * DERIVED — wrap in useShallow. It sorts into a new array every call, and
 * zustand v5 compares snapshots by identity: used bare it re-renders forever.
 */
export const selectSortedAlerts = (s: AlertsState): PriceAlert[] =>
  [...s.alerts].sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

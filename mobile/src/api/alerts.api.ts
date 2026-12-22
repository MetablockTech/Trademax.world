import { ENDPOINTS } from '@/constants/env';
import type {
  AlertChannels,
  AlertDirection,
  AlertRuleRequest,
  AlertStatus,
  CreateAlertRequest,
  GlobalAlert,
  PriceAlert,
} from '@/types/alerts';
import {
  INTERVALS,
  TRIGGERS,
  describeConditions,
  type AlertCondition,
  type IntervalId,
  type TriggerId,
} from '@/utils/alertSpec';

import { del, get, post, put } from './client';

/**
 * Price alerts. Watchlists are api/watchlist.api.
 *
 * The endpoint is shared with a web client that reads it differently, so every
 * adapter below tolerates a missing field rather than trusting the shape — the
 * same rule the wallet and broker clients follow, and for the same reason the
 * History tab was once taken down by an envelope it assumed was an array.
 */

const str = (v: unknown, fallback = ''): string =>
  (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback);

const dec = (v: unknown, fallback = '0'): string => {
  if (typeof v === 'string' && v.trim() !== '') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return fallback;
};

const id = (raw: Record<string, unknown>): string => str(raw._id) || str(raw.id) || '';

const rowsOf = (body: unknown): Record<string, unknown>[] => {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  if (body && typeof body === 'object') {
    const env = body as Record<string, unknown>;
    for (const key of ['items', 'data', 'rows', 'alerts']) {
      if (Array.isArray(env[key])) return env[key] as Record<string, unknown>[];
    }
  }
  return [];
};

const direction = (v: unknown): AlertDirection | null => {
  const d = String(v ?? '').toUpperCase();
  return d === 'BELOW' ? 'BELOW' : d === 'ABOVE' ? 'ABOVE' : null;
};

const STATUSES: readonly AlertStatus[] = ['ACTIVE', 'TRIGGERED', 'EXPIRED', 'PAUSED'];

const channelsOf = (v: unknown): AlertChannels => {
  const c = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  return { app: c.app !== false, toast: c.toast !== false, email: c.email === true };
};

/**
 * The server sends `conditions` for every alert (derived for old ones). A
 * reply without them (an old server) still gets one, rebuilt from the
 * direction/target pair, so every screen can read conditions alone.
 */
const conditionsOf = (raw: Record<string, unknown>): AlertCondition[] => {
  if (Array.isArray(raw.conditions) && raw.conditions.length) return raw.conditions as AlertCondition[];
  const d = direction(raw.direction);
  const target = Number(raw.targetPrice);
  if (!d || !Number.isFinite(target)) return [];
  return [{ left: { id: 'PRICE' }, operator: d === 'ABOVE' ? 'GREATER_THAN' : 'LESS_THAN', rightKind: 'VALUE', value: target }];
};

const adaptAlert = (raw: Record<string, unknown>): PriceAlert => {
  const conditions = conditionsOf(raw);
  const isActive = raw.isActive !== false;
  const interval = (INTERVALS as readonly string[]).includes(String(raw.interval)) ? (raw.interval as IntervalId) : '1m';
  const trigger = String(raw.trigger) in TRIGGERS ? (raw.trigger as TriggerId) : (raw.repeatable === true ? 'ONCE_PER_MINUTE' : 'ONCE');
  const status = STATUSES.includes(raw.status as AlertStatus)
    ? (raw.status as AlertStatus)
    : isActive ? 'ACTIVE' : 'PAUSED';
  return {
    id: id(raw),
    symbol: str(raw.symbol).toUpperCase(),
    direction: direction(raw.direction),
    targetPrice: raw.targetPrice == null || raw.targetPrice === '' ? null : dec(raw.targetPrice),
    note: typeof raw.note === 'string' && raw.note !== '' ? raw.note : null,
    repeatable: raw.repeatable === true,
    // Absent means active: the server defaults it on, and an alert shown as OFF
    // when it is armed is the wrong way round to be wrong.
    isActive,
    triggeredAt: str(raw.triggeredAt) || null,
    triggeredPrice: str(raw.triggeredPrice) || null,
    triggerCount: Number.isFinite(Number(raw.triggerCount)) ? Number(raw.triggerCount) : 0,
    createdAt: str(raw.createdAt),
    conditions,
    interval,
    trigger,
    expiresAt: str(raw.expiresAt) || null,
    message: typeof raw.message === 'string' && raw.message !== '' ? raw.message : null,
    channels: channelsOf(raw.channels),
    summary: str(raw.summary) || describeConditions(conditions),
    status,
  };
};

export const alertsApi = {
  async list(): Promise<PriceAlert[]> {
    const body = await get<unknown>(ENDPOINTS.alerts, {}, 'alerts.list');
    return rowsOf(body).map(adaptAlert);
  },

  async create(req: CreateAlertRequest): Promise<PriceAlert> {
    const body = await post<unknown>(
      ENDPOINTS.alerts,
      {
        symbol: req.symbol.toUpperCase(),
        direction: req.direction,
        targetPrice: req.targetPrice,
        ...(req.note ? { note: req.note } : {}),
        ...(req.repeatable ? { repeatable: true } : {}),
      },
      {},
      'alerts.create',
    );
    return adaptAlert((body ?? {}) as Record<string, unknown>);
  },

  /** A TradingView-style alert (conditions, interval, trigger…). */
  async createRule(req: AlertRuleRequest): Promise<PriceAlert> {
    const body = await post<unknown>(ENDPOINTS.alerts, { ...req, symbol: req.symbol.toUpperCase() }, {}, 'alerts.createRule');
    return adaptAlert((body ?? {}) as Record<string, unknown>);
  },

  /** Replaces an alert's spec. The server re-arms it. */
  async update(alertId: string, req: AlertRuleRequest): Promise<PriceAlert> {
    const body = await put<unknown>(
      `${ENDPOINTS.alerts}/${encodeURIComponent(alertId)}`,
      { ...req, symbol: req.symbol.toUpperCase() },
      {},
      'alerts.update',
    );
    return adaptAlert((body ?? {}) as Record<string, unknown>);
  },

  async remove(alertId: string): Promise<void> {
    await del<void>(`${ENDPOINTS.alerts}/${encodeURIComponent(alertId)}`, {}, 'alerts.remove');
  },

  /**
   * Arms or disarms without deleting. `active` is the state wanted, so a
   * stale screen cannot re-arm a one-shot alert that already fired; the
   * reply is the alert as it now stands.
   */
  async toggle(alertId: string, active?: boolean): Promise<PriceAlert | null> {
    const body = await put<unknown>(
      `${ENDPOINTS.alerts}/${encodeURIComponent(alertId)}/toggle`,
      typeof active === 'boolean' ? { active } : undefined,
      {},
      'alerts.toggle',
    );
    const row = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
    return row && id(row) ? adaptAlert(row) : null;
  },
};

/** The admin's announcements, as the web's GlobalAlertPopup reads them. */
export const globalAlertsApi = {
  async pending(): Promise<GlobalAlert[]> {
    const body = await get<unknown>(`${ENDPOINTS.globalAlerts}/pending`, {}, 'globalAlerts.pending');
    return rowsOf(body).map((r) => {
      const priority = String(r.priority ?? 'INFO').toUpperCase();
      return {
        id: String(r._id ?? r.id ?? ''),
        title: typeof r.title === 'string' ? r.title : '',
        message: typeof r.message === 'string' ? r.message : '',
        priority: priority === 'CRITICAL' || priority === 'WARNING' ? priority : 'INFO',
        repeatDisplay: r.repeatDisplay === true,
      } as GlobalAlert;
    }).filter((a) => a.id);
  },

  /** Idempotent. It is what stops a non-repeat announcement coming back. */
  async acknowledge(id: string): Promise<void> {
    await post<void>(`${ENDPOINTS.globalAlerts}/${encodeURIComponent(id)}/acknowledge`, {}, {}, 'globalAlerts.acknowledge');
  },
};

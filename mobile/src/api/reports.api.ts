import { ENDPOINTS } from '@/constants/env';
import type { Order } from '@/types/trading';
import { adaptStats, type ExportKind, type ReportStats } from '@/utils/reports';

import { get } from './client';
import { tradingApi } from './trading.api';

/**
 * Reports — the Reports screen's reads.
 *
 * The stats are positionHistory's `summary`, which the server aggregates
 * over every closed position in scope; `limit: 1` because only that block is
 * wanted. The CSVs are backend exportController's.
 */
export const reportsApi = {
  async stats(accountId: string | null): Promise<ReportStats> {
    const page = await tradingApi.positionHistory({ limit: 1, ...(accountId ? { accountId } : {}) });
    return adaptStats(page.summary);
  },

  /** Filled, cancelled and rejected orders, newest first (the server sends up to 200). */
  recentOrders(accountId: string | null): Promise<Order[]> {
    return tradingApi.orderHistory(accountId ? { accountId } : {});
  },

  /** One CSV as text — up to 5000 rows, filtered by account and dates. */
  async exportCsv(kind: ExportKind, params: Record<string, string>): Promise<string> {
    const body = await get<unknown>(
      `${ENDPOINTS.reportsExport}/${kind}.csv`,
      // Text in, text out: no JSON parse of a CSV.
      { params, responseType: 'text', transformResponse: (d: unknown) => d },
      `reports.export.${kind}`,
    );
    return typeof body === 'string' ? body : '';
  },
};

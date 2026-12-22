import type { Broker } from '@/types/broker';

/**
 * The broker catalogue in three groups — Forex, Indian, Crypto — each a row
 * that opens to its brokers.
 *
 * The group is the broker's own `markets` from GET /api/broker/brokers
 * (backend constants.MARKET; the registry files a broker that names none as
 * INDIAN), so a broker added on the server lands in the right group with no
 * change here. A market this app does not know goes to "Other" rather than
 * vanishing, and a broker on two markets is listed under both.
 */

export type BrokerGroupId = 'FOREX' | 'INDIAN' | 'CRYPTO' | 'OTHER';

export const BROKER_GROUPS: readonly { id: BrokerGroupId; label: string; note: string }[] = [
  { id: 'FOREX', label: 'Forex', note: 'MT4 / MT5 · currency pairs & CFDs' },
  { id: 'INDIAN', label: 'Indian', note: 'NSE · BSE · F&O · MCX' },
  { id: 'CRYPTO', label: 'Crypto', note: 'Your exchange account' },
  { id: 'OTHER', label: 'Other', note: 'More brokers' },
];

const KNOWN = new Set<string>(['FOREX', 'INDIAN', 'CRYPTO']);

export const groupsOf = (broker: Pick<Broker, 'markets'>): BrokerGroupId[] => {
  const ids = [...new Set(broker.markets.map((m) => m.toUpperCase()).filter((m) => KNOWN.has(m)))];
  return ids.length > 0 ? (ids as BrokerGroupId[]) : ['OTHER'];
};

export type CatalogueRow =
  | { kind: 'group'; key: string; id: BrokerGroupId; label: string; note: string; count: number; open: boolean }
  | { kind: 'broker'; key: string; group: BrokerGroupId; broker: Broker };

/**
 * The rows to draw. A group with no brokers is not drawn.
 *
 * While searching every group with a match is open and counts only its
 * matches — a result hidden inside a closed group reads as "no match". Once
 * the search is cleared, the groups the trader had open are open again.
 */
export const catalogueRows = (
  brokers: readonly Broker[],
  open: ReadonlySet<BrokerGroupId>,
  searching: boolean,
): CatalogueRow[] => {
  const rows: CatalogueRow[] = [];
  for (const g of BROKER_GROUPS) {
    const members = brokers.filter((b) => groupsOf(b).includes(g.id));
    if (members.length === 0) continue;
    const isOpen = searching || open.has(g.id);
    rows.push({ kind: 'group', key: `group:${g.id}`, ...g, count: members.length, open: isOpen });
    if (isOpen) {
      for (const broker of members) rows.push({ kind: 'broker', key: `${g.id}:${broker.code}`, group: g.id, broker });
    }
  }
  return rows;
};

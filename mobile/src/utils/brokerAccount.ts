import type { Broker, BrokerConnection } from '@/types/broker';
import { canTakeOrders, isExpired } from '@/utils/brokerRouting';
import { toNumberOrNull } from '@/utils/decimal';
import { EMPTY, groupThousands } from '@/utils/format';

/**
 * The words on a linked broker account's card — MetaTrader's Accounts
 * screen, filled with what this platform actually knows.
 *
 * MetaTrader prints four lines per account: the holder's name, the broker
 * company (in blue), "login — server", and the access point. The server
 * name is a CREDENTIAL here and never comes back from the API, and there is
 * no access point, so those two lines carry the nearest true thing instead:
 * the platform the login is on, and the state of the connection. Nothing on
 * the card is invented to fill a slot.
 */

const titleCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/** Bold line: the trader's own name for it, the holder name the broker reported, or the broker. */
export const accountTitle = (connection: BrokerConnection, broker: Broker | null): string =>
  connection.label?.trim() || connection.brokerUserName?.trim() || broker?.name || connection.broker;

/**
 * Blue line: the broker. When the bold line already IS the broker's name —
 * an API-key login reports no holder name — it says what the account trades
 * instead, rather than printing the same word twice.
 */
export const accountBroker = (connection: BrokerConnection, broker: Broker | null): string => {
  const name = broker?.name || connection.broker;
  if (accountTitle(connection, broker) !== name) return name;
  const markets = broker?.markets ?? [];
  return markets.length > 0 ? markets.map(titleCase).join(' · ') : name;
};

/** "login — platform": MetaTrader's "login — server", minus the credential. */
export const accountLine = (connection: BrokerConnection, broker: Broker | null): string => {
  const login = connection.maskedClientId || connection.maskedToken || null;
  const platform = connection.scopes.length > 0
    ? connection.scopes.join(' · ').toUpperCase()
    : broker?.code ?? connection.broker;
  return login ? `${login} — ${platform}` : platform;
};

/**
 * Whether the connection can take orders right now, in a few words — the
 * slot MetaTrader fills with the access point.
 *
 * An ACTIVE row past its `expiresAt` is reported as expired: the server
 * refuses it exactly as it refuses an EXPIRED one, and a Dhan token does
 * this every day while its status still says ACTIVE.
 */
export const accountStatus = (connection: BrokerConnection, now = Date.now()): string => {
  if (canTakeOrders(connection, now)) {
    return connection.status === 'PENDING' ? 'Connecting…' : 'Connected';
  }
  if (isExpired(connection, now) || connection.status === 'EXPIRED') return 'Token expired — reconnect';
  switch (connection.status) {
    case 'INVALID': return 'Login refused — reconnect';
    case 'REVOKED': return 'Access revoked — reconnect';
    case 'DISCONNECTED': return 'Disconnected';
    default: return 'Connection error — reconnect';
  }
};

/**
 * The corner ribbon, or null.
 *
 * "Readonly" is MetaTrader's own word and is EARNED here, not assumed: the
 * broker itself reports whether this login may trade (`tradeAllowed`). An
 * investor-password login answers every read normally and fails only at
 * order time, so this is the one chance to say so first. A connection that
 * cannot take orders at all says why instead.
 */
export const accountRibbon = (
  connection: BrokerConnection,
  tradeAllowed: boolean | null,
  now = Date.now(),
): string | null => {
  if (!canTakeOrders(connection, now)) {
    if (isExpired(connection, now) || connection.status === 'EXPIRED') return 'Expired';
    if (connection.status === 'INVALID') return 'Invalid';
    if (connection.status === 'REVOKED') return 'Revoked';
    return 'Offline';
  }
  return tradeAllowed === false ? 'Readonly' : null;
};

/**
 * A balance the way MetaTrader prints it: two decimals, thousands grouped
 * with a SPACE — "404 841.50". The figure is the broker's, so it is only
 * ever formatted here, never re-derived.
 */
export const accountAmount = (value: string | number | null | undefined): string => {
  const n = toNumberOrNull(value);
  if (n === null) return EMPTY;
  return groupThousands(n.toFixed(2)).replace(/,/g, ' ');
};

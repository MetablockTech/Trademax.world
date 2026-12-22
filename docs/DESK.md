# Dealing desk: trades for clients, deleting trades

Both live in **Admin → Orders Management** and need Admin or Super Admin
(an Admin only for their own users; Managers cannot). Every action is in the
Audit Log.

## 1. New Trade (a client who phones in)

**Where:** Orders Management → **+ New Trade** (top right).

1. Find the client by name, email, phone or user ID and pick them.
2. Pick the trading account (chosen for you when there is only one).
3. Search the instrument, e.g. `NIFTY 24000 CE` or `CRUDEOIL`.
4. Choose BUY or SELL, lots, and Market or Limit (with a price). SL and
   target are optional. For futures and options, lots are whole and the
   modal shows the units (2 lots × 75 = 150).
5. Write the **desk note** (required), e.g. "Phone call 10:30, 1 lot buy".
6. Press Buy or Sell and confirm.

The order is placed **as the client**: the client's own order rules apply
(market hours, lot size, margin, leverage and volume caps, blocks, routing),
inside the client's broker. A refusal shows the same reason the client
would see. The client gets a notification, and the order and the trade it
opens show **"Placed by: Desk"** on web and mobile. The desk note stays with
the order and in the audit log; the client does not see it. Desk orders go
to the platform book only, never to the client's own external broker.

## 2. Delete a trade

**Where:** Orders Management → **Closed History** → **Delete** on the row.

Write the reason and press **Delete Trade**. The trade and its orders
disappear from the client's history, Orders tab, reports (dashboard,
lifetime stats, monthly series), CSV exports and copy-trading profile.
**The wallet balance does not change.**

Only a closed trade can be deleted; close an open one first.

**Bring it back:** Closed History → **Show: Deleted only** → Apply →
**Restore**. Exactly the orders hidden with it come back.

What still sees a deleted trade, on purpose, because it happened: volume
caps, routing risk scoring, copy-trading fees, admin finance figures and the
audit log.

## How it is built

| Piece | File |
|---|---|
| Find client, accounts, place as client, delete, restore | `backend/src/services/deskTrade.service.js` |
| HTTP, scope, audit, notifications | `backend/src/controllers/adminOrdersController.js` (`deskClients`, `deskAccounts`, `deskTrade`, `deleteTrade`, `restoreTrade`) |
| Routes | `backend/src/routes/adminOrders.js` (`/desk/*`, `/positions/:id/delete`, `/positions/:id/restore`) |
| Order stamping (`source: DESK`, `placedBy`, `deskNote`) | `backend/src/controllers/orderController.js` `_orderOrigin` |
| "Placed by: Desk" on trades (`deskPlaced`) | `orderController._markDeskPositions` |
| Admin UI | `admin/src/components/DeskTradeModal.jsx`, `admin/src/pages/Orders.jsx` |
| Client badge | `mobile/src/components/common/DeskTag.tsx` |

A deleted trade is `Position.deletedAt` (+ `deletedBy`, `deleteReason`,
`deletedOrderIds`) and `Order.deletedAt`. Client-facing reads filter
`deletedAt: null` explicitly; nothing is filtered globally.

Tests: `node tests/deskTrade.test.js` (backend), `npx jest deskPlaced`
(mobile).

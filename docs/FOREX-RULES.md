# Forex MT5 client pack: house rules, signals, desk-opened clients

Built for a client spec ("Project – Forex MT5"): an MT5-style app with a
manager panel, the broker's trading terms enforced by the server, and a
Technical Analysis & Research module. The broker's Trading Rules are **on at
the spec's values** until a broker saves its own; each one can be changed or
turned off (0) on Admin → Trading Rules, and a saved value always wins.

## What the spec asked, and where it lives

| Spec | Where | Status |
|---|---|---|
| Login ID + password, "Broker (Server)" | `authController.login` takes email **or** Login ID (User ID `USR…` or account number `TA…`); app login field "Email or Login ID" | new |
| Manager creates client, sends welcome message (Login ID, Password, Name, Amount, app link) | `POST /api/hierarchy/clients`, `…/clients/:id/reset-password` (`services/clientProvision.service.js`); admin **Users → + New client**, manager **My Users → + New client / Reset password** (`components/NewClientModal.jsx`); in the mobile app a manager signs in to **My Users** — list, New client with Share / Copy of the welcome message, Reset password (`mobile/src/screens/manager/`) | new |
| Market / Pending / Stop-loss orders, free margin, volume limit, close-only, symbol disabled | order engine, `orderRouter.assertMayTrade`, instrument `tradingEnabled`, daily/lifetime volume caps | existed |
| Symbol disabled → no Buy / Sell, closing allowed | `orderRouter.assertTradingEnabled`, now also at placement, so a pending LIMIT/STOP on a disabled symbol is refused at once (`TRADING_DISABLED_FOR_INSTRUMENT`), not accepted and dropped later | fixed |
| A pending order that triggers is subject to every rule | worker `_submit`: a 4xx refusal from `routeOrder` (account blocked / stopped out, symbol disabled, ban, user block, volume caps) or the hedging check REJECTS the order with the reason, releases its locked margin and tells the client. It used to fall back to the engine and fill. Closes and forced fills keep the fallback | fixed |
| Not enough money | `INSUFFICIENT_FREE_MARGIN`: "…needs X USD, available Y USD. Please contact your Manager to add funds." (2 decimals, under 180 chars so the app shows it); stop-out and margin-call texts say the same | changed |
| Security under ban | `Instrument.isBanned` + `banMeta`; refused in `orderRouter.assertNotBanned` and at placement; **Instruments → Ban / Unban** | new |
| Pending orders not accepted in the first N minutes after open | Trading Rules `openingPendingBlockMinutes`; `marketHours.minutesSinceOpen` | new |
| Holding > N days not permitted | Trading Rules `maxHoldingDays`; worker step `maxHolding` squares off, close reason `MAX_HOLDING_PERIOD` | new |
| Auto square-off when margin falls to X % | Trading Rules `stopOutLevel` / `marginCallLevel` per broker, else 10 % / 50 % (`tradingRules.DEFAULTS`). `DEFAULT_STOP_OUT_LEVEL` / `DEFAULT_MARGIN_CALL_LEVEL` in `.env` are no longer read. A margin call at or under the stop-out is lifted to stop-out + 30 | new (was env-only) |
| Minimum trades per week | Trading Rules `minWeeklyTrades`; **Trading Rules → Weekly activity** report (no automatic action) | new |
| Advance Stop Loss not permitted (owner, 2026-11-26: a STOP order that **opens** a position — Buy Stop / Sell Stop) | Trading Rules `blockAdvanceStopLoss`; `tradingRules.assertAdvanceStopAllowed` at placement (code `ADVANCE_STOP_LOSS_NOT_PERMITTED`). SL on an open position and reduce-only STOPs pass | new |
| Corporate action (dividend, bonus, merger, demerger, lot size change) → square off before the ex-date | Trading Rules `corporateActionSquareOff`; each action's `squareOffAt` (default 15:00 IST, last weekday before the ex-date; `services/corporateActions.service.js`). From then until the ex-date the worker step `corpActionSquareOff` squares off open positions (close reason `CORPORATE_ACTION`) and cancels resting opening orders; new positions are refused (`CORPORATE_ACTION_CLOSE_ONLY`). **Admin → Corporate Actions** (platform only) | new |
| Hedging not permitted | Trading Rules `blockHedging`; `tradingRules.assertNoHedge` at placement and again when a pending order triggers: an order opposite an OPEN position in the same symbol on the same account is refused (`HEDGING_NOT_PERMITTED`, "close that position instead"). Close / Partial close are not affected | new |
| "High, Low, BID and SL executions at the server's Buyer/Seller prices" | worker `checkSlTp` and trailing stops judge a BUY position at the **bid**, a SELL at the **ask** (`utils/quotes.js`, same derivation as the pending triggers), and pin the closing order (`forcedFillPrice` = the mid) so it fills at exactly that bid/ask. The SL/TP edit guard reads the same side | changed (was the mid) |
| Terms & Conditions | CMS page `terms-conditions`, seeded by `seed.js` / `seedProd.js` (platform + every broker) and on broker creation, through `utils/termsAndConditions.js` (published, footer column **Legal**, so it shows in the app's Legal & info). Created only when no T&C page exists; never overwritten | new |
| Same IP / same device across accounts | `Order.clientIp` / `Order.deviceId` (header `X-Device-Id`, sent by the app); **Trading Rules → Same IP / device** | new |
| Prohibited trading → profit reversed, brokerage stays | **Orders → Closed History → Reverse profit / Undo reversal** (`services/profitReversal.service.js`); client sees "Profit reversed" in History | new |
| Trades by call/message when the server is down | Dealing desk New Trade (`docs/DESK.md`) | existed |
| Technical Analysis software: Buy/Sell signals, entry, SL, target, indicators | `services/technicals.service.js` (RSI, Stoch, CCI, Williams %R, MACD, Momentum, EMA/SMA 10–200, ATR, pivots, setup at 1.5×ATR stop and 1R/2R/3R targets); `Signal` model + live tracking (`services/signal.service.js`); **Admin → Signals & Research**; app **Signals & Analysis** | new |
| Unlimited white label, multiple managers, transfers, admin rights | `docs/MULTI-TENANT.md`, Hierarchy, Manager Permissions, User Transfers | existed |

## Configure for this client

Nothing to do for the spec's values: with nothing saved every rule runs at

| Rule | Default |
|---|---|
| `openingPendingBlockMinutes` | 1 |
| `maxHoldingDays` | 14 |
| `stopOutLevel` / `marginCallLevel` | 10 % / 50 % |
| `minWeeklyTrades` | 10 |
| `blockAdvanceStopLoss` | on |
| `corporateActionSquareOff` | on |
| `blockHedging` | on |

Admin → **Trading Rules** shows these as "default: …" and the levels in force
now; change any field (0 turns a rule off) → Save. A rule a broker's saved
value does not carry takes its default. "Fill from the standard terms" puts the
spec's values back. Per white-label broker, its owner does the same on its own
console (the setting is per broker).

Terms & Conditions text: Admin → **CMS Pages** → `terms-conditions` (seeded;
edit it there; shown in the app under Legal & info).

## API

```
GET/PUT /api/admin/trading-rules
GET     /api/admin/trading-rules/activity?days=7&onlyBelow=true
GET     /api/admin/trading-rules/shared-access?by=ip|device&days=30
POST    /api/admin/instruments/:symbol/ban            { banned, note }
POST    /api/order-management/positions/:id/reverse-profit   { reason, amount? }
POST    /api/order-management/positions/:id/undo-reversal
POST    /api/hierarchy/clients                         { firstName, lastName?, email?, phone?, password?, leverage?, amount? }
POST    /api/hierarchy/clients/:id/reset-password      { password? }
GET     /api/signals?status=active|closed|all · /api/signals/stats · /api/signals/technicals/:symbol?timeframe=1h
GET/POST /api/admin/signals · PUT /api/admin/signals/:id · POST …/:id/close · DELETE …/:id
GET/POST /api/admin/corporate-actions                  { symbol, type, exDate, amount? | ratioFrom?+ratioTo?, squareOffAt? (omit = default, null = none), note? }
PATCH    /api/admin/corporate-actions/:id              { squareOffAt?, note? }   (not yet applied only)
DELETE   /api/admin/corporate-actions/:id
```

## Tests

```
node backend/tests/forexRules.test.js        # rules, opening block, ban, advance SL, corp-action window, technicals, signal tracker
node backend/tests/corpActionSquareOff.test.js  # corp-action + max-holding sweeps; scratch Mongo on 27017
node backend/tests/tradingRulesEnforcement.test.js  # disabled symbol + hedging at placement and trigger, SL/TP at bid/ask; scratch Mongo
node backend/tests/profitReversal.test.js    # scratch Mongo on 27017
node backend/tests/clientProvision.test.js   # scratch Mongo on 27017
cd mobile && npx jest signalsApi authForms
```

## Not covered

- Corporate-action square-off does not know market holidays: when one falls on
  the default day, move the time in **Corporate Actions → Change**. A lot size
  change is recorded only — the instrument's lot size is edited in Instruments.
- "Incorrect High/Low execution: claims within 15 minutes or before the close"
  is a desk policy, not a server rule; claims go through Orders Management.
- Technicals need moving candles: a symbol whose feed is off shows "not enough
  history" on that timeframe.
- `advance-ai-trader` (the second app) got only the close-reason label.
- Hedging is checked at placement and at trigger, not inside `orderRouter`:
  admin Force execute and copy-trading mirrors are not hedge-checked. OCO
  orders (`/orders/oco`) skip the placement checks (disabled symbol, hedging,
  ban, opening block, advance SL, corporate action); when a leg triggers, the
  `routeOrder` refusals and the hedging check still apply.
- `reduceOnly` / `closeOnly` sent to Place order are not stored on the order
  (the engine opens a position on the order's side), so they exempt nothing;
  close with Close / Partial close.
- With `blockHedging` off, an opposite order nets against the open position
  when margin is locked (it locks none) although the engine opens a separate
  position — as before.
- Each white-label broker gets its own copy of the T&C page when it is
  created (`tenantCatalogue.seedNewBroker`); `seed.js` / `seedProd.js` add it
  to existing brokers that have none. An edited page is never overwritten.

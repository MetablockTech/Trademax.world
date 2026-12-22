# Terminal — mobile trading client

A React Native trading terminal for the platform backend in `../backend`.

It is a **client**. The backend owns balance, equity, margin, execution,
position size and risk. This app displays state, requests actions, receives
events and reconciles — it never becomes the source of truth for any of them.

---

## Running it

```bash
npm install          # also vendors the chart library (see below)
npm start            # Expo dev server
npm run android      # or: npm run ios
```

Requires a dev build rather than Expo Go — `react-native-webview`,
`expo-secure-store` and Reanimated all need native code.

```bash
npx expo prebuild
npm run android
```

Copy `.env.example` to `.env` and point it at your backend. On the Android
emulator the host machine is `10.0.2.2`, not `localhost`.

```bash
npm run typecheck
npm test
```

---

## How it is put together

```
src/
  api/          axios client, token refresh, typed endpoint modules
  charts/       indicator maths, candle aggregation, WebView chart runtime
  components/   UI, grouped by the surface it belongs to
  constants/    env, theme, timeframes, trading enums
  hooks/        quote subscriptions, live P&L, reconciliation
  navigation/   tab + stack navigators, route types
  orders/       order validation and margin estimation
  screens/      one folder per tab
  services/     secure storage, preferences, snapshot cache, mock feed
  store/        zustand stores, one per domain
  types/        API, market, trading and WebSocket contracts
  utils/        decimal maths, formatting, errors, scheduling
  websocket/    connection manager, quote book, market data facade
```

---

## The five decisions that shape this codebase

Most of the code is ordinary. These five are not, and they are the ones to
understand before changing anything.

### 1. Prices are strings, end to end

`Number('122500.10')` is `122500.1`. Do that on an order path and you have
silently repriced a trader's order — it still fills, still looks normal, and
they find out when they reconcile.

So prices stay as decimal **strings** from the API, through the store, through
the order ticket's state, and back onto the wire. `serialiseOrder` in
[`api/trading.api.ts`](src/api/trading.api.ts) is the guard: it copies
`price`, `stopLoss` and `takeProfit` through verbatim. No parsing, no rounding
to tick, no substituting the market price.

An off-tick price is reported to the trader as a warning. It is never
corrected for them.

Pinned by [`__tests__/exactPrice.test.ts`](src/__tests__/exactPrice.test.ts).

### 2. Missing data is never zero

If the socket drops, a fetch fails, or the app is backgrounded, positions are
**relabelled stale — never cleared**. `positions` is replaced in exactly one
place: a fetch that succeeded.

A trader glancing at a phone with 0.10 BTCUSD open and seeing an empty list
will act on it. "No data" and "no position" are different facts.

The private WebSocket channels carry **invalidation signals**, not snapshots —
the server says "something changed", the client asks what. A dropped signal
costs a refresh cycle; a dropped snapshot could have been applied as a wrong
position size.

Pinned by
[`__tests__/positionPreservation.test.ts`](src/__tests__/positionPreservation.test.ts).

### 3. Ticks never touch React state

Quotes live in [`websocket/quoteBook.ts`](src/websocket/quoteBook.ts) — a
plain `Map` with **per-symbol listener sets**, outside React entirely.

Each `QuoteRow` subscribes to one symbol through `useSyncExternalStore`. A
EURUSD tick re-renders the EURUSD row and nothing else — not the list, not the
screen, not the other 199 rows. Cost scales with *visible changed rows*, not
with watchlist size or tick rate.

Rows take the **instrument** as a prop and read the **quote** from a hook.
Passing quotes down as props would re-render the whole list on every tick.

### 4. A new price never moves what you are looking at

The chart renders in a WebView — its own JS context, so pan and zoom never
contend with the RN thread handling ticks and navigation.

Every update goes through `series.update()`, never `setData()`. `setData`
resets the visible range, which is exactly the jump-back the app must not do.

The runtime tracks whether the viewport is pinned to the right edge. If it is,
new bars scroll in. The moment the trader pans back to look at yesterday, it
stops following and **stays** stopped — ticks update the data silently, out of
view. A "GO LIVE" button appears to re-arm it.

### 5. Indicators are O(1) per tick

Each indicator has two paths: `compute()` walks history once when it is added
or reconfigured, and `update()` steps one candle forward.

An EMA carries one number; an RSI carries two averages. Nothing re-walks the
series on a tick. The expensive full pass is deferred with
`InteractionManager` so it cannot stutter a gesture.

The tests assert that the incremental path agrees with a full recompute — if
they drift, indicators go quietly wrong over a long session.

---

## Charting library

The chart needs its library as *source* the WebView can evaluate. Fetching it
from a CDN would mean no chart without signal, so
[`scripts/vendor-chart.mjs`](scripts/vendor-chart.mjs) inlines the standalone
build into `src/charts/vendor/chartLibrary.ts` on `postinstall`.

A placeholder is committed so a fresh clone typechecks before `npm install`.
After changing the library version:

```bash
npm run vendor:chart
```

---

## Configuration

Everything is in [`constants/env.ts`](src/constants/env.ts). Nothing else
reads `process.env`, which makes "no hardcoded production URLs" checkable by
grep.

Every endpoint path is overridable (`EXPO_PUBLIC_EP_*`), so the app can be
repointed at a different backend shape without touching code.

**Secrets never go in `EXPO_PUBLIC_*`** — those are inlined into the shipped
bundle and readable by anyone with the APK.

**White-label broker apps** (one build per broker: its own name, icon, package
id, link scheme and domain, `BRAND=<slug>` via `app.config.js`): see
[`docs/WHITE-LABEL.md`](docs/WHITE-LABEL.md).

### Tokens

Access and refresh tokens live in the iOS Keychain / Android Keystore via
`expo-secure-store`. They are never written to AsyncStorage and never held in
a zustand store, where a dev tool or error reporter would snapshot them.

AsyncStorage holds only preferences and the last-confirmed trading snapshot.

### Mock prices

`services/mock/mockFeed.ts` is the only place in the app that invents a price.
It is fenced three ways: the flag is `__DEV__ && …` so a release build cannot
enable it, `start()` refuses and logs loudly if called anyway, and every tick
it emits is tagged `MOCK`, which the UI renders as a visible **SIMULATED**
badge.

---

## Backend contract

| Concern | Endpoint |
| --- | --- |
| Auth | `POST /api/auth/login`, `/refresh`, `/logout`, `GET /me` |
| Instruments | `GET /api/instruments`, `/watchlist`, `/search`, `/:symbol/candles` |
| Account | `GET /api/user/accounts`, `/api/wallet`, `/api/user/dashboard` |
| Orders | `POST /api/trading/orders`, `GET /orders/open`, `PUT`/`DELETE /orders/:id` |
| Positions | `GET /api/trading/positions`, `POST /:id/close`, `/:id/partial-close` |
| Manager (My Users) | `GET /api/hierarchy/users`, `POST /api/hierarchy/clients`, `/clients/:id/reset-password`, `GET /api/cms/app-download` |

Responses are unwrapped from `{ success, data }` by the API client, so callers
never see the envelope.

WebSocket: one authenticated connection to `/ws?token=…`.

- `ticker:<symbol>` — price ticks
- `candles:<symbol>:<tf>` — authoritative bars
- `user:orders` / `user:positions` / `user:wallet` — invalidation signals

One connection for the whole app, with refcounted channel subscriptions,
exponential backoff with jitter, and silence detection (a half-open TCP socket
reports itself perfectly healthy, so the heartbeat watches for *silence*, not
for socket state).

---

## Known gaps

Worth knowing before this goes in front of real money.

- **Release bundling hits a Hermes toolchain bug on this machine.** Metro
  bundles all ~1150 modules fine and `expo export --dev` succeeds, but the
  *production* export fails in the Hermes bytecode step with "private
  properties are not supported". The offending file is React Native's own
  `src/private/webapis/geometry/DOMRectReadOnly.js`, not app code — the
  prebuilt `sdks/hermesc/win64-bin/hermesc.exe` is a DEBUG build too old for
  `#private` class fields. A real `expo run:android` compiles Hermes through
  the Android NDK and is unaffected; if the standalone export is needed,
  reinstall `react-native` to refresh the hermesc binary.

- **Push notifications** are architected but not wired. `authApi.registerPushToken`
  exists and the socket already carries `user:notifications`; adding
  `expo-notifications` needs no restructuring.
- **Margin estimates are approximate.** `orders/validation.ts` ignores contract
  size, hedged netting and tiered leverage, so it can overstate the
  requirement. That is why insufficient margin is a *warning*, not a block —
  refusing an order on a client guess would stop a legitimate trade. The
  server decides.
- **The 1M timeframe is derived** by folding daily candles client-side; the
  backend has no monthly bucket. It is marked with a dot in the timeframe bar
  rather than passed off as a server-side series.
- **Chart history is a single window** (~500 bars). `needMoreHistory` fires
  when the trader nears the left edge, but paging is not implemented.
- **No biometric app lock.** `NSFaceIDUsageDescription` is declared and the
  preference scaffolding exists, but the gate is not built.
- **Deep links** are not configured; the URL scheme is reserved.
- **`estimatePnl` assumes contract size 1.** Correct for FX and crypto as this
  backend quotes them, wrong for futures. The server's `unrealizedPnl` is
  always shown alongside, and the local figure is tagged `EST`.

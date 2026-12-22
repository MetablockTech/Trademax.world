# Alerts (TradingView-style)

An alert watches one symbol for one or more conditions and tells the user
when they are all true. It is checked on the server, so it fires with every
app closed.

## What a user can set

| Part | Choices |
|---|---|
| Watch | Price, Volume, RSI, EMA, SMA, MACD (line / signal / histogram), Bollinger Bands (upper / basis / lower), Stochastic (%K / %D), ATR, CCI, Williams %R, VWAP — each with its own length(s) |
| Compare | Crossing, Crossing Up, Crossing Down, Greater Than, Less Than (against a value or another series); Entering / Exiting / Inside / Outside Channel (two bounds); Moving Up / Down, by a value or %, within N bars |
| Conditions | up to 5, all must hold at once |
| Interval | 1m 5m 15m 30m 1h 4h 1D 1W — the bar indicators and "per bar" use |
| Trigger | Only once (then switches off), Once per bar, Once per bar close (ignores the forming bar), Once per minute |
| Expiration | a date (default one month, max a year) or open-ended |
| Message | free text, `{{ticker}} {{close}} {{interval}} {{time}}`; empty = "BTCUSD Crossing 81,930" style default |
| Notifications | App & push (bell + mobile push), Toast (web popup), Email |

Limit: 100 active alerts per user.

## Where to create one

Web, Trade page: the **Alert** button in the chart toolbar (and in the
multi-chart toolbar), **right-click → Add alert at <price>**, the **+** that
follows the crosshair at the price scale, **Alt + A**, and the right rail's
**Alerts** tab. Alert levels show as dashed amber lines with a tag: drag to
move, click to edit, × to delete. Also the bell's "Price alert" action and the
`/alerts` page.

Mobile: the alarm button on the Chart screen, **+ Alert <price>** on the
crosshair bar (hold on the chart), and Signals & Alerts.

## How it is built

| Piece | File |
|---|---|
| Vocabulary, validation, wording (pure) | `backend/src/utils/alertSpec.js` |
| Indicator maths + fire/no-fire decision (pure) | `backend/src/utils/alertEval.js` |
| Runs every worker tick, claims, delivers | `backend/src/services/alertEngine.js` |
| API `/api/reports/alerts` (GET/POST/PUT/DELETE, PUT `:id/toggle`) | `backend/src/controllers/priceAlertController.js` |
| Model | `backend/src/models/PriceAlert.js` |
| Mobile copy of the vocabulary (hand-kept, tested) | `mobile/src/utils/alertSpec.ts` |

- After changing the backend spec, update the mobile copy:
  `mobile/src/__tests__/alertSpec.test.ts` fails if it drifts.
- Indicator values: `tests/alertEval.test.js` pins them.
- Alerts made before conditions existed (`direction` / `targetPrice`) still
  work: `alertSpec.specOf` turns them into conditions, and the old create
  body is still accepted.
- Price-only alerts need no candles; anything else reads stored candles once
  per symbol and interval per tick, with the live price as the forming bar.
- A crossing needs to be seen happening after the alert is armed; the first
  look only learns the current side. "Once per bar close" never judges a bar
  that closed before the alert was created, and `lastFiredBarTime` stops a
  restart from firing the same bar twice.
- Every change is announced on the `user:alerts` WebSocket channel; screens
  re-read their list, and the app shows the popup.
- The popup also has a 20-second poll behind it (same file), de-duplicated by
  alert and fire time, so a firing the socket missed still pops up once.
- Pause / Resume sends `{ active }`; the server sets exactly that. A blind
  flip once re-armed a fired one-shot alert from a stale screen.
- The web socket must join with a live token: `store/auth.js` connects with
  the token as it stands after `/auth/me` (which may have refreshed it), and
  `services/ws.js` rejoins on `auth_error`. An anonymous socket gets every
  `user:*` channel refused without a visible error.

Tests: `node tests/alertSpec.test.js`, `node tests/alertEval.test.js`,
`node tests/alertEngine.test.js` (backend); `npx jest alertSpec alertSheet`
(mobile).

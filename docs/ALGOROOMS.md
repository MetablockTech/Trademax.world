# Algorooms link — algo strategies for a MetaTrading account

Algorooms (separate repo, `C:\dev\algorooms`) is the strategy engine: no-code
builder, backtester, trade engine. MetaTrading is the broker: margin, risk,
SL/TP, A/B-book routing, wallet. The two are joined so a trader never leaves
MetaTrading's identity — one button, no second sign-up, no pasted key.

## What the trader does

1. On the Trade page (web) or the Trade tab (mobile) presses **Algo**.
2. Algorooms opens in a panel over the terminal (web: an iframe; **New tab ↗**
   in its bar still opens it in its own tab; mobile: the browser), already
   signed in, with the current symbol selected and the chosen trading account
   connected as a `MetaTrading` broker account.
3. Builds a strategy, deploys it. Orders land in that MetaTrading account and
   show up in Orders / Positions like any manual trade (tagged `source: ALGO`).
4. Stops it in Algorooms, or revokes the link here (`DELETE /api/algo/links/:id`).
   A revoked link stops the engine's calls within 30 s.

## How it works

```
Trade page "Algo"
  → GET  /api/algo/sso?accountId&symbol        (user JWT)
  → 90 s SSO token (HS256, ALGOROOM_SSO_SECRET) carrying
      user, tenant, account, symbol, apiBase (this host), wsUrl
  → the Algo panel frames  <ALGOROOM_URL>/sso/metatrading?token=…

Algorooms server
  → verifies the signature locally
  → POST <apiBase>/api/algo/exchange { token }   (public, rate limited, single use)
  ← ALGO access token (JWT_ACCESS_SECRET, scope:'algo', 30 d) bound to the account
  → finds/creates the Algorooms user by email, connects a `metatrading`
    broker account holding the token (armed for live), issues its own session

Strategy run
  → every order/quote/position call hits this API with the ALGO token
    (adapter: algorooms server/src/brokers/adapters/metatrading.ts)
```

### Staying signed in inside the panel

Algorooms is on another site, so in the iframe its `SameSite=Lax` refresh
cookie is neither stored nor sent and the session would end with its first
15-minute access token. Two layers keep it alive:

1. The framed Algorooms client sends `X-Algorooms-Embed: 1`; its server then
   sets the refresh cookie `SameSite=None; Secure; Partitioned` — kept under
   MetaTrading's site only (Chrome, Edge, Firefox).
2. Where even that is refused (Safari), the frame posts
   `{ type: 'algorooms:sso-needed' }` to this page; `AlgoPanel` mints a fresh
   SSO token (`GET /api/algo/sso`) and posts `{ type: 'metatrading:sso', token }`
   back — only to that frame, only at Algorooms' origin. Algorooms exchanges it
   in place (no reload) and replays the failed call. Each such sign-in is a new
   AlgoLink, as a fresh "Algo" press is.

The panel's **Reload** starts over with a fresh SSO link. Nothing blocks
framing Algorooms today; to allow only MetaTrading (and broker domains with
Algo on), add to its nginx `server` block:
`add_header Content-Security-Policy "frame-ancestors 'self' https://your-domain.com" always;`

### The ALGO token

An ordinary access token with `scope: 'algo'`, so `/ws` and the REST
middleware accept it unchanged. `middleware/auth` then:

- loads the `AlgoLink` it names (cached 30 s) — revoked/expired → 401;
- confines it to `/api/trading`, `/api/instruments`, `/api/fx`, `/api/algo`
  (`utils/algoRoomTokens.algoPathAllowed`) — anything else → 403;
- sets `req.algo = { linkId, accountId }`. `orderController` refuses any
  order, close, modify or cancel on another account
  (`ALGO_ACCOUNT_MISMATCH`) and stamps `source: 'ALGO'`, `externalRef`
  (Algorooms' deployment id) on orders it places.

### Endpoints (`routes/algo.js`)

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/api/algo/exchange` | Algorooms server | SSO token → ALGO token (single use) |
| GET | `/api/algo/status` | user | is the button on here? |
| GET | `/api/algo/sso` | user | mint the landing URL |
| GET | `/api/algo/me` | ALGO token | linked account ("broker profile") |
| GET | `/api/algo/resolve` | ALGO token | Algorooms contract → our symbol (`?symbol=` or `?underlying&strike&optionType&expiry`) |
| GET | `/api/algo/links` | user | my connections |
| DELETE | `/api/algo/links/:id` | user | revoke (kill switch) |

Everything but `exchange` is behind the broker's `algo` feature switch
(`Tenant.features.algo`, unset = on).

## Configuration

MetaTrading `backend/.env`:

```
ALGOROOM_URL=https://app.algorooms.example        # the Algorooms CLIENT origin
ALGOROOM_SSO_SECRET=<openssl rand -hex 32>        # shared with Algorooms
# ALGOROOM_LINK_DAYS=30
# ALGOROOM_API_BASE=                              # only if the public API URL is not the Host
```

Algorooms `/etc/algorooms.env` (or `server/.env`):

```
METATRADING_API_URL=https://your-domain.com   # allow-list of our API hosts, comma-separated
METATRADING_SSO_SECRET=<the same value>
LIVE_TRADING=true                                    # or every order is simulated there
```

Both values must be set on the MetaTrading side for the button to appear at
all. White-label brokers: the SSO token carries the host the button was pressed
on, so Algorooms calls that broker's own domain; add each domain to
`METATRADING_API_URL` (or leave it empty to trust any host the secret signed for).

## Limits of this first version

- **Indian instruments only in practice.** Algorooms' catalogue, market hours
  (NSE 09:15–15:30 IST) and option maths are Indian-market specific; forex or
  crypto symbols from the Trade page open Algorooms without a preselected
  instrument. Adding non-Indian instruments is an Algorooms change.
- Option contracts resolve by `underlying + strike + CE/PE + expiry` against
  our `Instrument` rows (`segment: 'OPT'`), so the F&O catalogue must be
  synced for the strikes a strategy picks.
- Revocation is visible to the engine within the 30 s link cache.
- No Profile UI yet for listing/revoking links — the API exists.

## Tests

`node backend/tests/algoRoomSso.test.js` — the token contract (SSO sign/verify,
purpose, expiry, ALGO token shape, route allow-list). Algorooms:
`npm --prefix server run typecheck`, `npm --prefix client run typecheck`.

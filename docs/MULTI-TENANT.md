# Multi-tenant (white-label brokers)

One platform, many brokers. "Broker" in the UI, **tenant** in code — "broker"
already means the trader's own external broker (`/api/broker`,
`BrokerConnection`, `User.brokerAccess`, admin "Broker Access").

## Decisions (owner, 2026-10-06)

- Existing users and staff are the **DEFAULT** tenant, run by SUPER_ADMIN as today.
- SUPER_ADMIN gets a **Brokers** page (create broker + its owner login). The
  owner (BROKER_ADMIN) uses the same `/admin` console, scoped to its tenant,
  creates its own admins/managers; no Brokers page, no platform-only pages.
- Each broker has its **own domain**; email is unique **per broker**.
- Money goes to the **broker's own** gateway/bank.
- **A-book/B-book is the broker's**, with its own LP credentials.
- Mobile apps: later — now one white-label build per broker, pointed at its
  domain: [`mobile/docs/WHITE-LABEL.md`](../mobile/docs/WHITE-LABEL.md).

## Phases

| | | Status |
|---|---|---|
| 0 | Wallet holes (demo transfers, Main-Wallet self-credit, Razorpay mock) | done — `3b5bc03` |
| 1 | Tenant model, context, `tenantScope` plugin, host resolution, DEFAULT backfill | done — `6cc582d` |
| 2 | BROKER_ADMIN, enforcement on, admin APIs scoped, Brokers page, broker switch, login-domain check, email unique per tenant | done — `889b457` |
| 3 | Per-tenant settings / CMS / plans / branding / feature flags | done — `3744296` |
| 4 | Money: payment methods, gateway keys (encrypted), webhooks, finance team | done — `106051b` |
| 5 | Execution: A/B-book + LP keys per tenant, **MatchingEngine book key = tenant + symbol**, instrument overrides | done — `103510b` |
| 6 | Domains / SSL / CORS / email links, isolation test suite, security review | done — see below |

## Phase 1 — what exists

- `backend/src/models/Tenant.js` — code, name, status, `isDefault` (exactly
  one), `domains` (one host → one tenant), branding, limits, tradingMode,
  enabledMarkets, features.
- `backend/src/context/tenantContext.js` — AsyncLocalStorage:
  `runWithTenant`, `runAsSystem`.
- `backend/src/services/tenantService.js` — `ensureDefaultTenant` (boot),
  `resolveByHost` (cached; unknown host → DEFAULT), `tenantIdForUser`
  (cached), `isEnforcing` (`TENANCY_ENFORCE`).
- `backend/src/models/plugins/tenantScope.js` on 44 tenant-owned schemas:
  - **stamping, always on** — a new document gets its owner user's tenant,
    else the request's, else DEFAULT;
  - **filtering, only with `TENANCY_ENFORCE=true`** (off in Phase 1) —
    reads/updates/deletes/aggregates in a tenant's request are AND-ed with
    its tenantId; `runAsSystem` and `.setOptions({ tenant: false })` are not
    filtered; `TENANCY_STRICT=true` makes an un-contexted query an error.
- `backend/src/middleware/resolveTenant.js` on `/api` (server.js).
- The matching engine's write-behind Trade carries `order.tenantId` (raw
  bulkWrite runs no middleware).
- Not tenant-scoped (yet): config models (AccountPlan, PaymentMethod,
  instrument overrides) — Phases 4–5; shared models (Instrument, Candle,
  ExchangeRate, Counter, CorporateAction) — never. (CMS, Plan, GlobalAlert,
  RecommendedMarket and per-broker settings came in Phase 3.)
- Test: `node backend/tests/tenantFoundation.test.js` (local Mongo scratch DB).

## Phase 1 rollout (production)

Nothing changes for users: every host is DEFAULT and filtering is off.

1. Backup: `mongodump` of the production database.
2. Deploy (`./deploy.sh`). On boot the DEFAULT tenant is created and the new
   compound indexes build (Mongo builds them online).
3. Dry run — counts only:
   `docker exec fx-backend node scripts/migrate-default-tenant.js`
4. Apply: `docker exec fx-backend node scripts/migrate-default-tenant.js --apply`
5. Re-run step 3 — every collection must report nothing missing.

Do **not** set `TENANCY_ENFORCE` until Phase 2 ships.

## Phase 2 — what exists

- **Role `BROKER_ADMIN`** (`config/constants`, `utils/roles`): the SUPER_ADMIN
  of one broker. `isTopAdmin` (SUPER_ADMIN or BROKER_ADMIN) replaced the
  "sees everyone" SUPER_ADMIN checks in admin controllers/services; checks
  that change what every broker shares stay `isPlatformAdmin` / SUPER_ADMIN.
- **Allow-list** `config/brokerAdminAccess.js` (fail closed), enforced in
  `middleware/auth` → 403 `BROKER_ADMIN_FORBIDDEN`. Closed until later
  phases: CMS, plans, global alerts, instruments (writes), system settings,
  FX / payment methods, execution / data feeds, platform portfolio, the two
  global hierarchy settings. The admin console mirrors it
  (`admin/src/config/roles.js` `BROKER_ADMIN_PAGES`).
- **`middleware/auth` with `TENANCY_ENFORCE=true`:**
  - a user (any role but SUPER_ADMIN) must be on its own broker's domain —
    else 401 `WRONG_BROKER` — and runs in its broker's context;
  - SUPER_ADMIN only on the platform's domain, and runs as the platform
    (DEFAULT): its users, money, orders and reports only. A white-label's are
    seen by its own staff, signed in on its own domain (owner's decision,
    2026-10-27 — the "Viewing" switch and `X-Tenant-Id` are gone). Writes to
    what every broker shares (routes a broker may not call: instrument
    catalogue, data feeds, corporate actions, affiliate payout…) still run
    as system (`runAsPlatformConsole`) so they reach every broker's clients;
    the Brokers page reads as system in its own controller.
  - Login / register / refresh run in the host's context, so an email is
    looked up at that broker only.
- **Email and phone unique per broker** (`User` indexes `{email, tenantId}`,
  `{phone, tenantId}` filled-in only). The old platform-wide `email_1` /
  `phone_1` are dropped by the migration's `--indexes` step.
- **Brokers API** `routes/tenants.js` → `/api/admin/tenants` (SUPER_ADMIN
  exactly — no BROKER_ADMIN equivalence): list with user/staff counts,
  create (with its owner BROKER_ADMIN, whose hierarchy grant = the broker's
  limits), edit, suspend / activate. Audit-logged.
- **Broker caps:** `Tenant.limits.maxAdmins / maxManagers` cap real staff
  in `hierarchyService.createRole`; auto-provisioned placeholders don't count.
- **Admin realtime:** `admin:chat` / `admin:tickets` reach a broker's admins
  on `<channel>@<tenantId>`, the platform's (SUPER_ADMIN included) on the
  plain channel — the platform's events only (`websocket/server.publishAdmin`,
  `_adminKey`; `tests/adminFeedTenant.test.js`); clients unchanged.
- **Boot guard:** `TENANCY_ENFORCE` is ignored (and logged as an error) while
  key collections still hold rows without a tenant.
- **Console:** Brokers page (`/tenants`), BROKER_ADMIN login and its page set.
- Tests: `tests/tenantIsolation.e2e.test.js` boots the server on a scratch
  DB with enforcement and runs the owner's acceptance tests over HTTP.

**Known until Phase 6:** password-reset / verify-email *links* point at the
platform domain, so a broker's user must use the OTP reset on the broker's
own site.

## Phase 2 rollout (production)

After Phase 1's rollout (DEFAULT backfill applied):

1. Backup (`mongodump`), deploy.
2. `docker exec fx-backend node scripts/migrate-default-tenant.js --apply`
   (catches rows written since Phase 1) — must report nothing left.
3. `docker exec fx-backend node scripts/migrate-default-tenant.js --apply --indexes`
   — creates the per-broker email/phone indexes, then drops `email_1` / `phone_1`.
4. Set `TENANCY_ENFORCE=true` in `backend/.env`, restart. The log must say
   `Tenant enforcement ON` (otherwise it names the collections still missing
   a tenant).
5. SUPER_ADMIN → Brokers → New broker. For its domain: DNS A record → this
   server, nginx `server_name` + certbot certificate (commands from the
   operator), add the domain to `CORS_ORIGINS` if the API is called cross-origin.

## Phase 3 — what exists

Each broker's identity, content, settings, switches and catalogue are its own.

- **Who a site is** — public `GET /api/tenant/config` (by host): name,
  branding (logo, favicon, primary / secondary colour), support contacts,
  feature switches, enabled markets. The admin console (`admin/src/store/site.js`)
  loads it at boot: tab title, the logo / name and the brand colours (next
  item). Until it arrives the logo is an empty box — a broker's site never
  flashes the platform's artwork. (The web client that once read it too, and
  re-tinted from it, has been removed; the console and the mobile app are the
  clients now.)
- **Brand colours** — set by the broker's owner (the platform admin for the
  default site) in Admin → CMS Pages → **Footer Settings → Brand colours**, next
  to the brand name and logo: a colour picker + hex box + Reset for each, and
  a live preview of a button and accent text on light and dark.
  - *Stored* in `footer.config` (`primaryColor`, `secondaryColor` — the accent),
    `'#RRGGBB'` or `''` for the default palette. footer.config is a per-broker
    key, so each broker's colours are its own (TenantSetting) and never reach
    another broker or the platform. `PUT /api/admin/cms/footer-config` refuses
    anything that is not `#RRGGBB` (400 `BAD_COLOR`) and upper-cases the rest;
    so does `PUT /api/admin/tenants/:id` for `branding.*Color`.
  - *Fallback* (`services/brandColors.js`), each colour on its own: the site's
    Footer Settings value, else its `Tenant.branding` colour (what the
    SUPER_ADMIN entered when creating the broker — the form shows it as
    "Using #… set when this broker was created"), else `''`. Footer Settings
    wins as soon as it has a value; Reset goes back to the fallback.
  - *Served* the same on `GET /api/cms/footer-links` (`config.primaryColor /
    secondaryColor` — what the app reads) and `GET /api/tenant/config`
    (`branding.primaryColor / secondaryColor` — what the console reads). An
    invalid stored value is served as `''`.
  - *Console*: `tailwind.config.js` reads the `primary-*` palette and the
    `teal-accent` / `border-accent` colours from CSS variables; `index.css`
    holds the platform's yellow as their defaults, so an unset site is
    unchanged. `utils/brandTheme.js` derives the 50–900 scale from the hex,
    the text colour on a primary fill (dark ink or white, by contrast) and,
    for text, the nearest shade of the colour that reads ≥ 4.5:1 on the light
    and dark surfaces; it applies them on `<html>` at boot (before login —
    the sign-in page is branded) and right after a save. The last colours are
    cached in localStorage so the next load is branded from the first paint.
    Blank accent = the primary.
  - *Mobile app*: `siteContentStore` keeps them with the name and logo
    (persisted, `#RRGGBB` only) and the ThemeProvider replaces the accent
    family (accent, accentSoft, onAccent) in light and dark — the nearest
    readable shade when the colour itself would not read as text. Up / down,
    the buy / profit blue (`positive`), warnings and surfaces never change.
    The app has one accent, so it uses `primaryColor`; the accent colour is
    the console's. Picked up on the app's next launch (the footer endpoint is
    cacheable for ~1–3 minutes).
  - Not in this: the build-time splash / adaptive-icon colours of a broker's
    app build (`mobile/brands/<slug>/brand.json`) — set them to match; see
    `mobile/docs/WHITE-LABEL.md`.
  - Tests: `backend/tests/brandColors.test.js`, `mobile/src/__tests__/brandTheme.test.tsx`.
- **Settings per broker** — `TenantSetting` + `systemSettings.service`
  `TENANT_KEYS` (footer, economic calendar, knowledge base, app download,
  service times, deposit payment details, partner / referral terms, peer
  transfers, copy-trading terms, chat uploads, manager delegation, max
  admins, preferred intake manager, subscription-from-trading-wallet). A
  broker that never set a key gets the code default — never the platform's
  stored value. Any other key is the platform's: a broker's write → 403
  `PLATFORM_SETTING`; a broker's settings save leaves routing mode / LP alone.
- **CMS** — pages and news per broker (`{slug, tenantId}` unique: two brokers
  may each have /about-us). An unset footer brand shows the broker's name.
- **Switches, enforced on the server** (`middleware/tenantFeature.js`):
  `Tenant.features` → 403 `FEATURE_DISABLED` on referral (partner),
  copy trading, support chat / feedback; `Tenant.enabledMarkets` → 403
  `MARKET_DISABLED` on `POST /api/trading/orders`, and instrument lists /
  recommended markets leave the market out. The site's navigation hides the
  same (manners only — the server is the authority).
- **Catalogue (3e)** — subscription plans (`{code, tenantId}`), recommended
  markets (`{symbol, tenantId}`) and global alerts are per broker. A new
  broker gets the canonical plans and a copy of the platform's recommended
  markets when it is created (`services/tenantCatalogue.js`); the boot's
  canonical plan refresh (`planBootstrap`) runs for every broker. Bell
  notifications and alerts reach the writer's broker only — the SUPER_ADMIN
  unswitched writes as the platform (DEFAULT).
- **Work done for a user outside a request** runs in that user's broker
  (`tenantService.runAsUserTenant` / `forUserTenant`): partner tiers and
  revenue share, copy-trading settlement terms, subscription charge /
  subscribe, the subscription-expiry worker's plan lookups.
- **`tenantId` is immutable** once saved (plugin): an admin form that passes
  its body through cannot move a row to another broker.
- **Allow-list opened** for the broker owner: CMS, its settings and deposit
  details, plans, global alerts / notifications, recommended markets
  (console: Settings, CMS pages / news, economic calendar, knowledge base,
  app download, service times, Plans, Global Alerts, Recommended Markets).
- Tests: `tests/tenantIsolation.e2e.test.js` — 21 acceptance tests incl.
  branding (9), switches (10), settings / footer / CMS, plans, recommended
  markets, alerts and notifications across two brokers and the platform.

**Still the platform's (later phases):** account plans — the fees and
leverage the matching engine applies (Phase 5); FX rates and the
payment-method catalogue, gateway keys, the `kyc` / `usdt` / `wallet`
switches (Phase 4); email links (Phase 6). Pre-existing, not changed: the
console's Plans page also calls `/subscriptions/admin/plans/analytics`,
`/order`, `/:id/status` and DELETE, which the server does not have.

## Phase 3 rollout (production)

After Phase 2's rollout:

1. Backup (`mongodump`), deploy.
2. `docker exec fx-backend node scripts/migrate-default-tenant.js --apply` —
   gives DEFAULT to the newly scoped collections (CMS pages / news, plans,
   recommended markets, global alerts); must report nothing left.
3. `docker exec fx-backend node scripts/migrate-default-tenant.js --apply --indexes`
   — per-broker indexes, then drops `cmspages.slug_1`, `cmsnews.slug_1`,
   `plans.code_1`, `recommendedmarkets.symbol_1`. Until this runs, a second
   broker cannot reuse a slug or plan code.
4. Restart; the log must still say `Tenant enforcement ON` (the boot guard
   now also checks CMS and plans).
5. A broker created before this deploy gets its plans on that boot; its
   recommended markets start empty — its owner adds them.

## Phase 4 — what exists

A broker's clients pay the broker: its own gateway, rates, rails and fees.

- **Its own Razorpay** — `models/TenantGateway` (one row per broker; key
  secret and webhook secret stored only as AES-256-GCM payloads via
  `services/broker/tokenEncryption`, bound to the broker and field; a masked
  tail for the console). `services/paymentGateway` picks the gateway per
  user / per host: a broker's own keys, never the platform's — a broker
  without keys has no online payment (dev: the mock). The platform keeps the
  server env (`services/paymentService`, unchanged). Order, verify and the
  webhook go through it; each broker points its Razorpay webhook at
  `https://<its domain>/api/webhooks/razorpay` and only its own secret
  and its own deposits count there.
- **Console:** Settings → Payment Gateway (`GET/PUT /api/admin/payment-gateway`,
  the broker's owner only — the SUPER_ADMIN's is the platform's; secrets
  write-only; refused with 503 when the server has no encryption key in
  production). `/api/tenant/config` says `payments.online`; the web deposit
  form drops Razorpay when it is off.
- **Exchange rates and payment methods per broker** (`{quoteCurrency,
  tenantId}`, `{code, tenantId}`); a new broker starts with a copy of the
  platform's (`services/tenantCatalogue`). Opened to the broker's owner.
- **Switches enforced:** `wallet` off → no deposits (manual / Razorpay),
  withdrawals (trading, Main, Bonus) or transfers to other users — balances,
  history and moves between one's own wallets stay; practice accounts
  untouched. `usdt` off → the CRYPTO rail refused both ways (deposit,
  withdrawal, a crypto payout method, the address whitelist) and hidden from
  deposit details / payment methods. `kyc` off → no KYC submission and the
  KYC gates skip that broker's users. 403 `FEATURE_DISABLED`.
- **Finance team per broker** — the owner creates FINANCIAL_ADMIN / deposit /
  withdrawal / audit staff; they work on their broker's queue only.
- **Platform plumbing** (`models/plugins/tenantScope`):
  - an upsert that inserts gets its owner's / the context's / DEFAULT tenant
    (`$setOnInsert`) — a wallet opened by a worker or the platform's admin
    belongs to the user's broker;
  - `site: true` models (plans, recommended markets, alerts, CMS, rates,
    payment methods): under `runAsPlatformConsole` (the SUPER_ADMIN's
    shared-platform writes) they are the platform's own rows; workers
    unaffected;
  - `runWithTenant(t, () => Model.find())` starts the lazy query inside the
    context (it used to run unscoped when awaited);
  - `tenantService.onThisSite(filter)` for "on this site" lookups —
    promoting an email to staff, an announcement's recipients — so the
    platform's console never promotes a broker's user.
- **Fixed on the way (pre-existing, platform too):** Razorpay verify / webhook
  saved the deposit as `COMPLETED`, which the Deposit model does not allow:
  the credit went through, the save threw, the row stayed PENDING and an
  admin's Confirm credited it again. Now `CONFIRMED`
  (`tests/razorpayDepositStatus.test.js`: before 200 credited for 100 paid,
  after 100).
- Tests: e2e 25 acceptance tests (rates / methods, gateway incl. webhook
  across brokers, switches, finance staff); `tenantFoundation` 23.

**Not yet:** client-side hiding of the deposit / withdraw UI when `wallet`
is off and of the KYC form when `kyc` is off (the server refuses with a
clear message); the mobile apps don't read the site config yet; Stripe per
broker; a "test connection" for broker keys.

## Phase 4 rollout (production)

After Phase 3's rollout:

1. `BROKER_ENCRYPTION_KEY` must be set in `backend/.env` (it already is if
   users connect external brokers) — without it a broker cannot save keys.
2. Backup (`mongodump`), deploy.
3. `docker exec fx-backend node scripts/migrate-default-tenant.js --apply`
   — gives DEFAULT to exchange rates and payment methods.
4. `docker exec fx-backend node scripts/migrate-default-tenant.js --apply --indexes`
   — drops `exchangerates.quoteCurrency_1`, `paymentmethods.code_1`.
5. Restart; the log must still say `Tenant enforcement ON` (the boot guard
   now also checks rates and payment methods).
6. Per broker: its owner enters its Razorpay keys (Settings → Payment
   Gateway) and sets the webhook in its own Razorpay dashboard. A broker
   created before this deploy has no rates / methods — its owner adds them.

## Phase 5 — what exists

Each broker runs its own book.

- **Order book per broker** (`matching-engine/MatchingEngine`): books and
  their serialisation queues are keyed `<tenantId>:<symbol>` for a
  white-label broker and the bare symbol for the platform — exactly as
  before tenancy, so nothing changes for it, and pre-backfill orders (no
  tenantId) land on the platform's book. A broker's clients only ever match
  each other. B-book / LP fills never touch a book (unchanged).
- **Book and tape per site:** `orderbook:X` / `trades:X` are published on
  `<channel>@<tenantId>` for a broker; a socket opened on a broker's domain
  is subscribed to its broker's channel, labelled with the plain name
  (clients unchanged). The ticker stays shared. REST `GET
  /api/instruments/:symbol/orderbook` returns the site's own book.
- **Execution mode per broker:** `routingMode` / `defaultLpProvider` are
  per-broker settings (B-Book by default). The router reads them for the
  ACCOUNT's broker explicitly, so SL/TP, stop-outs and triggers routed from
  workers follow it too. Hybrid's exposure sum and opposing-liquidity check
  look at that broker's positions and book only.
- **The broker's own LP accounts** (`models/TenantLp`, encrypted like the
  gateway; Settings → Liquidity Provider Accounts; `/api/admin/liquidity`):
  OANDA and Binance. The adapters take credentials per call (env by
  default — the platform's path is unchanged); `adapterForTenant` binds a
  broker's own, and refuses (never the env keys, never a stub fill) when it
  has none. A-Book / Hybrid — for the broker, or one of its clients via the
  risk override — is refused until it has one; base URLs are limited to the
  providers' own API hosts.
- **Account plans per broker** (`{code, tenantId}`): fees, leverage and
  minimum deposits come from the account's broker's plan
  (`accountFeeService` passes the account's tenant — the engine settles
  outside any request). A new broker starts with a copy of the platform's;
  the boot ensures every broker has the canonical codes.
- **Instrument leverage / volume windows per broker**; the console's
  Instruments page opens in broker mode (Overrides only — the catalogue stays
  the platform's).
- Tests: `tests/tenantOrderBook.test.js` (books, queues, WS — 7),
  `tests/tenantExecution.test.js` (routing from a request and a worker,
  own-LP refusal, the adapter sending the broker's own key, plans — 6), e2e 28.

**Still shared / not yet:** instrument-level commission overrides
(`Instrument.commissionOverrides`, by plan code) live on the shared
instrument and apply to every broker's accounts of that code; the
`CUSTOM_LP` adapter (a stub) is not offered to brokers; Hybrid's thresholds
(`HYBRID_*` env) are one set of numbers, applied to each broker's own book.
Pre-existing, not changed: `Instrument.routingOverride` is written by the
bulk-routing tool but read by no router; the engine's cancel path queues on
`<symbol>` while submit queues on `sym:<symbol>`, so a cancel is not
serialised with an in-flight match (kept exactly as it was).

## Phase 5 rollout (production)

After Phase 4's rollout:

1. Backup (`mongodump`), deploy. Resting orders are all the platform's
   today — they keep their book (the bare symbol) through the restart.
2. `docker exec fx-backend node scripts/migrate-default-tenant.js --apply`
   — gives DEFAULT to account plans and instrument windows.
3. `docker exec fx-backend node scripts/migrate-default-tenant.js --apply --indexes`
   — drops `accountplans.code_1`.
4. Restart; the log must still say `Tenant enforcement ON` (the boot guard
   now also checks account plans).
5. A broker created before this deploy gets the canonical account plans on
   that boot (seed trading rules, not the platform's tweaks) — its owner
   reviews them; it runs B-Book until it adds its own LP account.

## Phase 6 — what exists

- **A broker's domain, end to end:** `nginx/broker-domain.conf.template` (the
  platform's vhost with the domain filled in — Host passed through, which is
  how the backend tells brokers apart) and `add-broker-domain.sh` (repo
  root; run on the host with sudo): writes
  `/etc/nginx/conf.d/broker-<domain>.conf`, tests and reloads nginx, runs
  certbot. Brokers → **Domain** (SUPER_ADMIN) checks each domain: its A
  records against the platform's, and whether `https://<domain>` answers as
  that broker (`GET /api/admin/tenants/:id/domain-status`).
- **Emails carry the recipient's broker:** its name (header, footer,
  subject, sender display name — the sending address stays the platform's
  verified one) and links to its own domain (reset, verify, price alert —
  the last used to point at localhost). Every sender takes the user's
  `tenantId` (an email address is only unique per broker); workers pass it.
  `EMAIL_TRANSPORT=console` forces the log (tests / staging sharing a .env).
- **CORS:** besides `CORS_ORIGINS`, an active broker's own `https://` domain
  is accepted (its site is usually same-origin behind nginx anyway).
- **Brokers page:** the "Book" column shows each broker's live execution
  mode (its own setting); the dead `Tenant.tradingMode` field left the form.
- **Fixed:** the Orders desk (`/api/order-management`) refused broker owners
  (its own role gate predated BROKER_ADMIN); a broker owner could not see its
  manager-delegation switch; the KYC upload the apps use
  (`/api/compliance/kyc/documents`) ignored the `kyc` switch.
- **Web:** `wallet` off hides deposit / withdraw / payout methods (Wallet);
  `kyc` off hides the KYC tab and status (Profile, Dashboard).
- **Acceptance test 11** (an order placed at Broker A belongs to A — seen by
  A's owner and the SUPER_ADMIN, not B's) is in the e2e suite: all 12 of the
  spec's acceptance tests now run there.
- **Security review** (a 10-agent read-only workflow: 5 areas, each finding
  re-checked by a skeptic): 35 confirmed findings, about 20 distinct, all fixed
  but one (below). The serious ones:
  - a broker's **ADMIN-role staff** skipped the allow-list (only BROKER_ADMIN
    was checked): they could edit / switch off the SHARED instrument
    catalogue, switch the data feed, or create a corporate action that credits
    or debits every broker's holders. Broker staff are now held to the owner's
    list; the console shows them their broker's pages only;
  - **price injection**: an OCO's LIMIT leg was routed at once and filled on
    B-book at its own price (e.g. BUY at 1), writing that price into the
    shared mark price that every broker's SL / TP / stop-outs read (and
    `modifyOrder` accepted a limit moved onto the wrong side). A LIMIT now
    has to be on its waiting side everywhere (`assertLimitSide`) and the OCO
    leg waits for the trigger worker, as a plain LIMIT does — a platform bug
    before brokers too;
  - **close fees**: worker / console closes charged a broker's client the
    platform's account-plan fee (the engine's cached account had no
    tenantId) — replay `tests/engineCloseFeeTenant.test.js`: 5 → 0;
  - `tenantIdForUser` looked the user up with a tenant-filtered query: from
    another broker's request it cached DEFAULT for a real user and misfiled
    every row stamped for them;
  - live external depth / tape no longer reached broker sites (a Phase 5
    regression) — the feed now publishes to every site (`publishShared`).
  Also: commissions filed by referrer (were the context's tenant),
  copy-fee periods (bulkWrite) stamped with the master's broker, partner
  tiers computed in the partner's broker, an email shared by two brokers
  refused on the console (`USER_REF_AMBIGUOUS`), finance reassignment within
  the request's broker, volume caps counted per broker on every path, OCO
  behind `enabledMarkets`, staff caps counting claimed placeholders, the
  SUPER_ADMIN's switch kept off `/auth/*` (switch since removed), chat replies filed under the conversation's broker, "View As"
  opening the client's own domain, work for a suspended broker's users kept
  in that broker, the platform-only GOLD clean-up, `resolveTenant` / WS
  failing closed while enforcing, the owner able to list withdrawal methods.
  Tests: `tests/tenantReviewFixes.test.js` (12, each mutation-checked),
  e2e 35.
- **Found, not fixed (outside isolation — needs a go-ahead):** copy-trading's
  performance fee never settles (`copyEarningsService` imports Wallet wrongly).

## Phase 6 rollout (production)

1. Deploy (no migration).
2. For each broker domain: DNS A record → the server (TTL 300 first), then on
   the host `sudo ./add-broker-domain.sh <domain> <email>`, then Brokers →
   Domain shows both ticks green.
3. Email: nothing to set — a broker's emails use its name and domain
   automatically; `EMAIL_FROM` stays the platform's verified sender.

# Terminal (mobile/) — web parity work

> **History.** The web client (`client/`) was removed on 2026-11-26. This file
> records the parity work done while it existed; nothing here is current.

Started 2026-09-30. Nothing here is committed.

## What was asked

- Pages the web client has and this app does not: add them.
- The pages in the existing **sidebar** (the drawer): make them work like the
  web client's. Do **not** build a new sidebar — make the existing one the best
  it can be, and put the missing pages in it.
- **The bottom tabs are not to be touched** (Quotes, Charts, Trade, History,
  Copy).
- **Broker**: working like the web client's Broker Terminal.
- Anything hardcoded: remove it; configure it from the admin.

Web source of truth: `client/src/pages/*`. The `advance-ai-trader/` app is a
complete RN port of the same pages (checked against the backend) and is used
here as a reference implementation — adapted to this app's own kit, theme and
store conventions, not copied wholesale.

## Baseline before any change

`npx tsc --noEmit` clean; `npx jest` 36 suites / 508 tests.

## Plan and progress

### 1. Broker — like the web Broker Terminal (`client/src/pages/Broker.jsx`)
The web page has three tabs: **Trade** (order pad + broker order book),
**Portfolio** (positions with close, holdings, funds, sync) and
**Connections**; live order events on the `user:broker` channel; a live
stream started per broker; and the admin's per-client switch
(`brokerTerminalEnabled`). This app had Connections only (plus the order
ticket's "execute on broker" field).

**DONE 2026-09-30.** The Broker screen (drawer: "Broker terminal") now has
the web's three tabs under its MetaTrader toolbar — **Trade · Portfolio ·
Accounts** — and opens on Trade once an account that can take orders is
known. Accounts is the screen's existing MT5 view, unchanged.

- [x] API (`api/broker.api.ts`): orders (`source: 'all'`), today's trades,
      place, cancel, portfolio summary, positions, close position, stream
      start; `adaptBrokerEvent` for `user:broker` frames. Endpoints in
      `ENDPOINTS.brokerOrders` / `brokerPortfolio` (overridable like the rest).
- [x] Trade: `components/brokers/BrokerOrderPad` (fields follow the broker's
      market; symbol/market check; advisory funds notes; one idempotency key
      per attempt, reused only after a dropped response) +
      `BrokerOrderBook` (Cancel, OPEN/CLOSED, Close with a confirm sheet).
- [x] Portfolio: `BrokerPortfolio` (funds, positions with Close, holdings;
      8 s summary + 3 s positions polls, standing down while a stream pushes;
      paused out of focus / in the background).
- [x] `user:broker`: fills and rejections toast and refresh; a failed stream
      says so and re-reads the accounts. `user:broker` added to the channel type.
- [x] Admin switch: `brokerTerminalEnabled` now carried by `adaptUser`; off →
      the web's "Broker Terminal isn't enabled" screen, and the drawer row and
      "Manage accounts" link are hidden.
- Pure logic in `utils/brokerTerminal.ts`. Tests: `brokerTerminal.test.ts`
  (22 — the place body against the backend's strict schema read from
  source, the id against the server's own regex, the web's
  `linkOpenPositions` lifted and compared) and `brokerTerminal.render.test.tsx`
  (6 — the pad and the book mounted: exact bodies, refusals, retry keys,
  Cancel / Close).

Deliberate differences from the web:
- Cancel is offered only on orders carrying OUR `clientOrderId` — the web
  shows it on any working order, and one opened in the MT terminal has no id
  to cancel by.
- No figure is stamped with a guessed currency: broker money uses the
  broker's own `currency`, else the market's (an Indian broker's figures are
  rupees), else a bare number. The web falls back to `₹` everywhere.
- The web has no modify UI; neither does this.
- Not verified on a device yet (this app needs a dev build).

### 2. Sidebar pages — to web parity
- [x] **Helpdesk — DONE 2026-10-01.** Tabs Chat · Help · Tickets · New,
      opening on Help as the web does. Help = the Knowledge Base (search,
      expand, video opens in the phone's player, "Go to …" maps the article's
      web path to a screen here and is hidden when there is none). Tickets =
      `/user/feedback` rows (status, admin reply, live `user:tickets`). New =
      category / subject / message / image attachment (`pickCompressedImage`,
      shared with the deposit proof). Chat = the existing polled thread, moved
      into `components/helpdesk/HelpdeskChatView`, with an unread badge from
      `user:chat`. Tests: `helpdesk.test.ts` (rules read from the backend,
      categories from the web), `helpdesk.render.test.tsx`.
      **Hardcoded → admin:** the web's 8 built-in FAQ answers moved into the
      server (`cmsPageController` DEFAULT_KB_ARTICLES): until an admin first
      saves, users see them plus anything saved before; the first save stores
      the full list (`seeded: true`). Web, admin wording and advance-ai-trader
      now read that one list (`backend/tests/kbDefaults.test.js`).
      Differences: My Tickets also keeps tickets filed from the Helpdesk in
      any category (the web drops non-SUPPORT ones); attachments are images
      only (a PDF needs expo-document-picker — a native module, new dev build).
      Still not the web's: chat attachments, typing and seen ticks.
- [x] **Profile — DONE 2026-10-01.** Tabs Profile · KYC · Security ·
      Devices (Profile.jsx). Profile = the existing details form + "Resend
      verification email". KYC = status + rejection reason (`kycRejectionReason`
      now carried by `adaptUser`), upload hidden once APPROVED, each document
      with its own verdict (`kycApi`, photo via `pickCompressedImage` at a
      4 MB data-URL ceiling so an ID stays readable). Security = password
      change with the live checklist (identical to backend passwordPolicy —
      tested against it) that keeps THIS device's session via
      `keepRefreshToken`; 2FA setup (QR + key + "Open in authenticator app" —
      a phone cannot scan itself) → enable with backup codes shown once →
      disable with the current code. Devices = sessions + revoke behind a
      confirm sheet. Tests: `profile.test.ts`, `profile.render.test.tsx`.
      Not the web's: KYC PDF upload (needs expo-document-picker).
- [x] **Signals & Alerts — DONE 2026-10-01.** Price alerts already matched
      the web call for call; added CreateAlertModal's **Repeat** option
      (`repeatable`) and the web's confirm before delete (a sheet). **New: the
      admin's announcements** (Admin → Global Alerts) — `GlobalAlertPopup`,
      mounted over everything when signed in: blocking, one at a time in the
      server's order, OK acknowledges; read at sign-in, every 60 s, on
      foreground and on `alerts:refresh`. Its HTML is drawn natively by
      `components/common/HtmlContent` + `utils/htmlParse` (ported from
      advance-ai-trader; allow-list only, no WebView) — reused later by News
      and the legal pages. Tests: `alerts.render.test.tsx`.
- [x] **Funds — checked 2026-10-01, no change needed.** Already the web
      Wallet's nine views with its own ids (details, overview, grow,
      withdraw, withdrawal-methods, transfer, subscription, bonus, history)
      and parity tests. Its one constant — the USD→INR cold-start fallback 88,
      used only before the live rate first loads — matches the web's and is
      left for the Phase 5 sweep.
- [x] **Plans & Pricing — DONE 2026-10-01.** Subscribe / cancel were there;
      added the web's **Billing history** (Main Wallet ledger, plan charges /
      renewals / refunds only — `utils/billing`, `plansBilling.test.ts`).
      Opening a new account is already covered by Funds → Account details →
      New trading account (admin account plans as tiers, real / demo,
      nickname, base currency, leverage capped by the tier).
- [x] **Account details, Settings — checked, no change needed.** Account
      details lists every account with its breakdown (the web Wallet's
      overview). Settings holds this app's own preferences; the web's
      TradeSettingsDrawer configures its Trade page / chart, and the tabs here
      are not to be touched. Optional later: the web header's USD / INR
      display currency as a Settings toggle.

### 3. Missing web pages — added to the existing sidebar
**DONE 2026-10-04.** The drawer is now grouped — **Trading** (Portfolio,
Markets, Watchlist, Orders, Broker terminal) · **Money** (Funds, Plans,
Account details, Partner) · **Insight** (Signals & Alerts, News, Reports) ·
**Help & account** (Helpdesk, Feedback, Legal & info, Profile, Settings) —
every web page with a screen here has a row, each with its own drawn icon.
The bottom tabs are untouched.

- [x] **Watchlist** (Watchlist.jsx) — rebuilt on its own store
      (`store/watchlistStore`, `api/watchlist.api`): lists with icon and
      colour tag, create / rename / duplicate / delete, add by search, pin,
      move / copy to another list, remove (optimistic, rolled back on failure),
      share and import. The share code is the web's byte for byte — the test
      RUNS the web's `watchlistShare.js` and compares. Not here: drag reorder.
- [x] **Orders** — the existing screen (working + completed, Cancel), now in
      the drawer. The web's /orders closed-trade table is the History tab's
      Positions view, which stays as it is.
- [x] **News + article** (News.jsx / NewsArticle.jsx) — search, category
      chips, infinite scroll over the server's pages of 12; the article's HTML
      drawn by HtmlContent.
- [x] **Legal & info + page** (CmsFooter / CmsPageView.jsx) — the pages the
      admin puts in the footer, under the admin's columns; "Members only" and
      "Page not found" as on the web.
- [x] **Feedback** (Feedback.jsx) — category, subject, message, 1–5 stars,
      Your Submissions with the team's reply, live on `user:tickets`.
- [x] **Reports** (Reports.jsx) — realized P&L, win rate (the web's formula,
      lifted and compared), winners / losers, recent order activity, the three
      CSV exports through the share sheet with typed dd/mm/yyyy dates. One
      account choice drives all of it; a total is shown without a currency
      when the accounts in scope hold different ones (the web stamps "$").
- [x] **Partner (IB)** (Partner.jsx) — tier hero and progress, first-deposit
      reward, the admin's tier ladder, statistics, 6-month charts, referral
      performance (search, activity dates, 8 a page), commission overview and
      recent commissions, referral link + QR + share targets. Re-reads on
      `user:subscription`, `user:bonusWallet` and PARTNER_BONUS.
- [x] **Markets** (Explore.jsx, FnoHome.jsx, OptionChain.jsx) — Global /
      India / Crypto: most traded, movers (4 tabs, asset-class filter, sector
      filter), sectors trending today, economic calendar (live feed + the
      admin's events and switch) or Indian stocks in the news. India leads to
      **F&O** (top traded, F&O gainers / losers, index / stock / commodity
      futures, option insight with the real ATM IV) and the **Option chain**
      (expiries, futures, CE / PE with greeks; an unpriced leg is "--", never
      0.00; opens at the money). Not repeated: Explore's "Your activity" and
      "Products & Tools" — those are the Portfolio tab and this drawer.

Shared pieces: `utils/webRoutes` — the one table from a web path to a
screen here (every route in client/src/App.jsx is mapped or listed as
web-only, and a test fails on a new web route nobody placed); admin HTML
links, help articles and news all go through it, and a full link to the
platform's own site opens in the app. `ENV.webOrigin`
(`EXPO_PUBLIC_WEB_ORIGIN`, else the API host) builds referral and share
links. `SearchField`; the bottom Sheet now rides above the keyboard.
Alerts and watchlists are now cleared on sign-out (they survived it).

Tests: `webRoutes`, `cmsNews`, `feedbackReports`, `partnerMarkets`,
`watchlist`, `phase3.render`.

### 4. Auth pages
**DONE 2026-10-04.** All signed-out screens share `components/auth/AuthFields`
(the shell, a password field with Show / Hide, the strength meter, the rules
checklist, a searchable country sheet, the code field). Their rules are
`utils/authForms` — the web's `validation.js` and country list, and the test
RUNS the web module beside it on the same inputs.

- [x] **Sign in** (Login.jsx) — field checks, "Forgot password?" (carries the
      email over) and "Create one". **Fixed:** the 2FA code was sent as
      `totp`; the server reads `twoFactorCode`, so with 2FA on a mobile
      sign-in could never complete. The code field now opens on the server's
      `2FA_REQUIRED` (not a guess at its wording), with the web's backup-code
      mode and recovery notes. (The server has 2FA at sign-in switched off
      for now — commented out in authController.login.)
- [x] **Create account** (Register.jsx) — the web's fields, sanitisers and
      rules, errors when a field is left and all at once on submit; a taken
      email / phone or a bad / blocked referral lands on its field; a
      partner link (forexmt5://register?ref=CODE) fills the code. Success
      signs straight in, as on the web. Different on purpose: the web says
      "a demo account with $10,000 has been added" — the server actually
      opens a REAL Standard account with a zero balance, and the app says so.
- [x] **Forgot password** (ForgotPassword.jsx) — email → 6-digit code
      (auto-submits; resend after 60 s) → new password against the server's
      full policy → sign in. An expired ticket starts again, as on the web.
- [x] **Reset password** (ResetPassword.jsx, the older emailed link) — kept
      for links already in inboxes; asks for the full policy where the web
      asks only for 8 characters.
- [x] **Verify email** (VerifyEmail.jsx) — registered in both navigators, so
      the link works signed in (over the app) or out; one post per token;
      signed in, it re-reads the user.
- [x] Links: `forexmt5://login | register | forgot-password | reset-password
      | verify-email`, query strings as params (RootNavigator `LINKING`).
- [x] **Fixed:** `adaptUser` read `emailVerified`; the server sends
      `isEmailVerified`, so Profile told every trader they were unverified.
- The shared TextField gained an optional `onBlur`.

Not here: the web's broker sign-in buttons (switched off on the web too).
Email links point at the web (CLIENT_URL), where verification and reset
work without the app; opening them IN the app would need Android App Links
/ iOS universal links — a native build plus a file on the domain.

Tests: `authForms` (25), `auth.render` (7), `authLinks` (4).

### 5. Hardcoded → admin config
**DONE 2026-10-04.** Swept `mobile/src` for brand strings, URLs, rates,
limits, option lists and promises. What moved:

- [x] **Brand** → the admin's Footer Settings (Admin → CMS Pages → Footer
      Settings: brand name + logo), read from the public footer-links call.
      The drawer header, the sign-in title and the logo (the admin's upload
      when set, fitted; else the bundled artwork; a logo that fails to load
      falls back) all follow it. `store/siteContentStore` keeps it on the
      device so the first frame already shows it; before anything was ever
      fetched it is the app's own name from app.json. It survives sign-out —
      it is the platform's, not the trader's.
- [x] **Service times** → a NEW admin setting, Admin → **Service Times**
      (`service.times`; GET /api/cms/service-times public, GET/PUT
      /api/admin/cms/service-times-config under the CMS module): support
      first response, deposit-proof review, manual withdrawal processing.
      The defaults are the words the pages printed before. The WEB reads it
      too (`client/src/hooks/useServiceTimes`, 7 places in Wallet.jsx and
      Helpdesk.jsx) so an edit shows on both; only typography moved
      ("2-4" → "2–4"; the withdrawal toast now gives the same range as the
      page instead of "within 24 hours"). `backend/tests/serviceTimes.test.js`.
- [x] **USD→INR fallback** — three separate 88s became one
      (`services/fxMemory`). The rate is the SERVER's (a live market rate —
      the right source; an admin typing one would be worse). The fallback is
      now the last real rate the server gave, kept on the device
      (`services/fxPersist`); 88 — still equal to the web's own last resort —
      is used only on a device that has never reached the server.

Left as they are, on purpose:
- **Withdrawal minimums** (UPI / Bank 500, Crypto 1,000) — the SERVER
  enforces no withdrawal minimum at all; these exist only in the web and app
  screens. Making them the admin's properly means enforcing them on the
  server first — a money-flow change awaiting the owner's go-ahead. (The
  admin's per-method PaymentMethod min / max / fees already apply server-side
  to a DEPOSIT naming that method; the web's FundingQuote that would show
  them is not used anywhere.)
- Mirrors of the web pinned by parity tests (deposit / withdraw / transfer
  currency lists, crypto networks, amount presets, the bank rail's
  "1-24 hrs" label); the TOTP issuer (must equal the server's); protocol
  values (exchange codes, header names); the dev-only mock feed (`__DEV__`).

Tests: `siteContent` (13), `siteContent.render` (2); fundsParity /
accountCurrency now pin the one fallback source.

## After the five phases

- **Quotes tab → server Favorites (2026-10-05).** The Quotes tab, the Add
  sheet and the instrument ☆ kept their own list on the phone
  (`settingsStore.favouriteSymbols`), so Quotes, the sidebar Watchlist and
  the web each showed a different set. They now read and write the server's
  Favorites list (default list, else the first — the web's `favoritesList`)
  through `hooks/useFavourites`; the UI is unchanged. Add/remove/⌃⌄ go to
  `/api/watchlists/:id/items` (+ `/items/reorder`), one write at a time.
  The phone's old list is carried into Favorites once, then cleared.
  Test: `favourites` (13).
- **Chart BUY / SELL** open the order ticket (side + panel volume filled
  in) instead of placing a market order on the tap. Test: `chartTicket`.
- **Copy Trading, empty Discover** says the trader's own boxes are never
  listed there (server `excludeUserId`) and links to My boxes.
- **Add broker list in groups.** The Brokers ("+") screen shows Forex,
  Indian and Crypto as rows that open to their brokers; the group is each
  broker's `markets` from the server (`utils/brokerGroups`), a search opens
  every group with a match. Test: `brokerGroups` (runs the backend registry).
- **Manager "My Users" (2026-11-26).** A MANAGER no longer lands in the
  trading terminal (no accounts of their own — it opened empty while still
  starting the socket and the accounts load). RootNavigator picks
  `navigation/ManagerNavigator` by role (`utils/roles`; on an offline launch
  the role comes from the stored access token): a drawer with **My Users**
  and **Profile & security** (password, 2FA, devices, Log Out). My Users is
  the web admin's /my-users (ManagerDashboard.jsx): the server's list
  (search name / email / phone, pages of 30, pull to refresh), **+ New**
  (NewClientModal 'create') and **Reset password** per row (mode 'reset').
  Both end on the welcome message — `utils/welcomeMessage`, the web's
  builder ported line for line — with Share (the phone's share sheet) and
  Copy. USER_MANAGEMENT off (403 PERMISSION_DENIED) → "ask your admin";
  MANAGER_DISABLED → Log out; module off (404) → "not available". Nothing
  else of the console (deposits, withdrawals, orders, reports). Tests:
  `managerUsers` (runs the web builder, reads the server's rules),
  `managerRouting.render`, `managerScreens.render`.
  Different on purpose: "Broker (Server)" is the app's brand (what the client
  sees on the sign-in screen) where the console uses /api/tenant/config's
  name — the same value on the platform; the list hides the server's
  `@desk.invalid` placeholder email; the form checks the server's own rules
  before sending (the web checks only the first name).

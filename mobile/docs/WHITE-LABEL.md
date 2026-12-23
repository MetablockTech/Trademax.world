# White-label broker apps

One codebase, one app per broker. The backend tells brokers (tenants) apart
by the request's **Host** alone (`backend/src/middleware/resolveTenant.js`,
`docs/MULTI-TENANT.md`), so a broker's app is this app pointed at the broker's
domain, with the broker's own name, icon, package id and link scheme baked in.

```
brands/<slug>/brand.json  ─┐
brands/<slug>/*.png       ─┼─ app.config.js (BRAND=<slug>) ──► name, ids, scheme, icons, domain
app.json (platform app)   ─┘                                   ──► EAS build profile <slug> / <slug>-apk
```

- **No `BRAND`** → `app.config.js` returns `app.json` untouched: the platform's
  own app, exactly as before.
- **`BRAND=acme`** → `brands/acme/brand.json` is laid over `app.json`.
  Everything that is not identity (plugins, permissions, iOS usage strings,
  orientation…) stays the platform app's.

## Baked in vs. from the server

| Baked into the build (`brands/<slug>/`) | From the server at runtime (by the domain) |
| --- | --- |
| App name under the icon, and the in-app name until the server's arrives | Brand name, logo and **brand colour** in the app: Admin → CMS Pages → **Footer Settings** (name defaults to the broker's name) |
| Android package, iOS bundle id, Expo slug, EAS project | Users and logins (email is unique per broker; the wrong domain gets `WRONG_BROKER`) |
| Deep-link scheme (`<scheme>://…`) | CMS pages, news, knowledge base, service times, economic calendar |
| Launcher icon, adaptive icon, splash colour (optional splash image) | Plans, account plans, payment methods, the broker's own gateway |
| The broker's domain: API base URL and WebSocket URL | Feature switches and enabled markets (enforced by the server) |
| Marketing version (optional override) | Order book and tape, execution mode, LP accounts |
| | Emails, whose links go to the broker's own domain |

So once a build points at the right domain, the broker changes content,
branding and switches in its own `/admin` console without a new build. A new
build is only needed for what is in the left column.

## Add a broker app, end to end

### 1. The broker and its domain exist on the server

Per `docs/MULTI-TENANT.md` (Phase 2 and Phase 6 rollouts):

1. SUPER_ADMIN → **Brokers** → New broker (name, domain, owner login).
2. DNS A record for the domain → the platform server; on the host
   `sudo ./add-broker-domain.sh <domain> <email>` (nginx vhost + certificate).
3. Brokers → **Domain** shows both ticks green.
4. Check from anywhere: `curl https://<domain>/api/tenant/config` answers with
   the broker's name. The app needs **https**: Android release builds refuse
   plain-http traffic.
5. In the broker's console, set what the app shows: Footer Settings (brand
   name and logo). Once the app is in a store, set **App Download** too.

### 2. Scaffold the brand

```bash
cd mobile
npm run brand:new -- acme --name "Acme Markets" --domain trade.acme.com
```

This creates `brands/acme/` from the template (`brands/example/`) and adds two
build profiles to `eas.json`: `acme` (store AAB) and `acme-apk` (installable
APK). It refuses if `brands/acme` or either profile already exists, so it
never overwrites a broker's files.

### 3. Fill in `brands/acme/brand.json`

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | yes | Display name under the icon (and in-app until the server's brand loads). |
| `slug` | no (folder name) | Expo / EAS project slug. Must differ from the platform's `trademax`. |
| `version` | no | Marketing version (`1.2.0`). Default: `app.json`'s. Build numbers are EAS's (`appVersionSource: remote`). |
| `scheme` | yes | Deep-link scheme, lower-case: `acmemarkets` → `acmemarkets://register?ref=CODE`. Unique per broker. |
| `iosBundleIdentifier` | yes | e.g. `com.acmemarkets.app`. **Cannot change after the first App Store upload.** |
| `androidPackage` | yes | e.g. `com.acmemarkets.app`. **Cannot change after the first Play upload.** |
| `apiBaseUrl` | yes | The broker's domain: `https://trade.acme.com` (no `/api`, no trailing slash). |
| `wsUrl` | no | Default: derived from `apiBaseUrl` as `wss://trade.acme.com/ws`. Set it only if the socket is on another host. |
| `splashBackgroundColor` | no | `#RRGGBB`. Default: `app.json`'s. |
| `adaptiveIconBackgroundColor` | no | `#RRGGBB`, behind the Android adaptive icon. Default: `app.json`'s. |
| `icon` | no (`icon.png`) | 1024×1024 PNG, no transparency (iOS rejects it). |
| `adaptiveIcon` | no (`adaptive-icon.png`) | 1024×1024 PNG foreground. Keep the mark inside the centre ~66%, because Android masks the rest. |
| `splash` | no | A splash image in the folder. Without one, the splash is the background colour alone — the platform app's TradeMaxPro splash image is never inherited. |
| `easProjectId` | for EAS | The broker's EAS project id (step 5). |
| `owner` | no | EAS account or organisation that owns the project. |
| `template` | n/a | Only on `brands/example`. Building it on EAS is refused. |

Image paths are relative to the brand folder. Unknown keys are an error, so
a typo cannot silently fall back to the platform's value. The scheme, package,
bundle id and slug must all differ from the platform app's: two apps on one
phone must not share an identity or fight over links.

### 4. Artwork, then check

Replace `brands/acme/icon.png` and `adaptive-icon.png` (the scaffold copies
grey "LOGO" placeholders, never the platform's TradeMaxPro artwork). Then:

```bash
BRAND=acme npx expo config --type public          # the resolved config
npx jest src/__tests__/whiteLabel.test.ts         # every brand folder valid, ids unique, profiles present
```

PowerShell: `$env:BRAND='acme'; npx expo config --type public; Remove-Item Env:BRAND`.

`expo config` prints a `[brand]` warning when something would ship wrong,
e.g. an `EXPO_PUBLIC_API_BASE_URL` from your shell or `.env` that would
override the broker's domain (see *Local builds*).

### 5. Link an EAS project (once per broker)

Each broker is its own EAS project: its own slug, credentials (keystore,
certificates), build numbers and store listing.

```bash
BRAND=acme npx eas init
```

`app.config.js` is dynamic, so EAS cannot write the id back. Copy the
project id it prints into `brands/acme/brand.json` → `"easProjectId"` (and
`"owner"` if the project belongs to an organisation).

Do **not** set `EXPO_PUBLIC_API_BASE_URL` / `EXPO_PUBLIC_WS_URL` as EAS
environment variables on a broker's project. They would override the
broker's domain in the build.

### 6. Build

```bash
npx eas build -p android --profile acme-apk     # installable APK (sideload, testers)
npx eas build -p android --profile acme         # AAB for Google Play
npx eas build -p ios     --profile acme         # iOS (App Store / TestFlight)
```

**Credentials are the broker's and are not in this repo.** On the first
Android build EAS offers to generate a keystore for this project. Accept it
and back it up (`eas credentials -p android`), or upload the broker's own.
Never reuse one broker's keystore for another. iOS needs an Apple Developer
account (normally the broker's, so the app is published under its name) and
EAS walks through the certificate and profile.

### 7. Verify on a phone

- Sign in with a user **of that broker**. A user of another broker gets
  `WRONG_BROKER` (once `TENANCY_ENFORCE` is on).
- The drawer / sign-in shows the broker's name and logo after the first
  launch's fetch.
- Prices stream: the socket is on the broker's domain, so it gets the broker's
  book and tape.
- Install the platform app and a broker app side by side: both install (different
  packages) and each opens only its own links.

### 8. Publish

`BRAND=acme npx eas submit -p android --latest` (or `-p ios`). Here the shell
variable is enough, because submit uploads an existing build and does not
build. The Play service-account key / App Store Connect key are the broker's.
Configure them with EAS, not in this repo. Then put the store links in the
broker's console → **App Download**.

## Why `--profile acme`, not `BRAND=acme eas build`

The EAS build server runs `app.config.js` again, and it sees only the build
profile's `env` and the project's EAS environment variables, never your
shell. `BRAND=acme eas build --profile production` would resolve Acme's
config on your machine and then build the **platform's** app on the server.
The `acme` / `acme-apk` profiles carry `"env": { "BRAND": "acme" }`, which
eas-cli applies both locally and on the server. To add another flavour
(e.g. an internal dev client for a broker), add a profile that extends one of
the existing ones and sets the same `env`.

## Local builds (no EAS)

`android/` and `ios/` are generated (git-ignored) and carry the package id,
so **regenerate them when you switch brands**, and keep `BRAND` set for the
whole build. Gradle evaluates `app.config.js` again to embed the config.

```bash
export BRAND=acme EXPO_NO_DOTENV=1
npx expo prebuild --clean -p android
npx expo run:android --variant release
```

```powershell
$env:BRAND='acme'; $env:EXPO_NO_DOTENV='1'
npx expo prebuild --clean -p android
npx expo run:android --variant release
```

`EXPO_NO_DOTENV=1` matters: this checkout's `mobile/.env` sets
`EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:5080` for the emulator, and an
`EXPO_PUBLIC_*` value always wins over the brand's domain (precedence in
`src/constants/env.ts`: `EXPO_PUBLIC_*` → `extra` from the config → dev
fallback). EAS cloud builds don't upload `.env` (it is git-ignored).

## How it is wired

- `app.config.js`: validation and the overlay. Exports `resolveAppConfig`
  for tests.
- `brands/<slug>/`: one folder per broker. `brands/example/` is the
  template the scaffold copies (marked `"template": true`).
- `scripts/brand-new.js`: `npm run brand:new`.
- `eas.json`: `development` / `preview` / `production` are the platform app's,
  unchanged; each broker adds `<slug>` and `<slug>-apk`.
- `src/constants/env.ts`: unchanged. The brand's domain arrives as
  `expo.extra.apiBaseUrl` / `wsUrl`, and `webOrigin` (admin `/uploads/…`
  images, web fallbacks) follows `apiBaseUrl`.
- `src/constants/brand.ts`: `APP_SCHEME` / `APP_LINK_PREFIX`, read from the
  build's `expo.scheme` with `forexmt5` as the fallback. Admin HTML links
  (`components/common/HtmlContent.tsx`) use it.
- `src/__tests__/whiteLabel.test.ts`: overlay, refusals, every brand folder,
  scaffold, scheme.

## Known gaps

- **In-app logo.** The app ships no logo artwork (removed 2026-11-26).
  `components/common/BrandLogo.tsx` shows the broker's logo once it is set in
  Footer Settings (cached for later launches); until then the sign-in screen
  and the drawer show the broker's name only. Set it before release.
- **Colours: runtime vs build time.** The in-app accent is the broker's
  **primary colour** from Footer Settings → Brand colours (or, while that is
  blank, the colour entered when the broker was created). It arrives with the
  name and logo on `/api/cms/footer-links` (`config.primaryColor`), is kept by
  `store/siteContentStore.ts` (cached for later launches; `#RRGGBB` only), and
  `hooks/useTheme.tsx` → `constants/theme.ts` `brandPalette` puts it in place
  of `accent` / `accentSoft` / `onAccent` in light and dark — buttons, chips,
  tabs, links, switches, focused inputs and the line / area chart. When the
  colour would not read as text on the theme's surfaces (≥ 4.5:1) the nearest
  shade of it that does is used, and text on it is black or white by
  contrast. Market colours never change: up / down, the buy / profit blue
  (`positive`), warnings, candles. With nothing set the palette is exactly
  the platform's. The accent (secondary) colour is the console's; the app's
  design has one accent. A change shows on the app's next launch.
  The **splash and adaptive-icon background colours** are different: they are
  baked into the build from `brands/<slug>/brand.json` (`splashBackgroundColor`,
  `adaptiveIconBackgroundColor`) because they show before any JavaScript runs.
  Set them to the same colour by hand; changing them needs a new build.
- **Feature switches.** The app does not read `/api/tenant/config` (or its
  feature switches); it relies on the server's refusals.
- **No https app links.** Email links (reset, verify) open pages the
  backend serves on the broker's domain (verify on the spot / a reset form),
  not the app. App Links / Universal Links would need
  `assetlinks.json` / `apple-app-site-association` on each broker's domain.
- **Over-the-air updates** (`expo-updates`) are not configured. If added,
  each broker's EAS project needs its own update URL and channel.

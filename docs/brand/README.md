# TradeMaxPro brand kit

The platform's own name and logo. A white-label broker never inherits these:
its app is built from `mobile/brands/<slug>/`, and its server-side name and
logo come from its own Footer Settings.

| File | Use |
|---|---|
| `trademaxpro-icon.png` | The mark on its blue tile, 1024×1024, rounded corners, transparent outside |
| `trademaxpro-logo-light.png` | Mark + wordmark for light backgrounds |
| `trademaxpro-logo-dark.png` | Mark + wordmark for dark backgrounds |
| `generate.py` | Draws all of the above and every shipped icon (below) |

Where the artwork ships:

| Place | File |
|---|---|
| Mobile launcher icon / Android adaptive icon / splash | `mobile/assets/icon.png`, `adaptive-icon.png`, `splash.png` (`mobile/app.json`) |
| Admin console logo | `admin/src/components/BrandLogo.jsx` (inline SVG, same geometry) |
| Admin favicon | `admin/public/favicon.png`, `apple-touch-icon.png` |
| App header logo, landing page, emails | `backend/src/assets/brand/trademaxpro-icon.png`, served at `/brand/trademaxpro-icon.png`; the platform's default `footer.config.logoUrl` points there |

Colours: tile gradient `#2F7BFF` → `#0A2A86`, arrow `#3DE39A`, wordmark
`#0B1B3A` (light) / white (dark) with "Pro" in `#1E63E9` / `#7FB0FF`.

To change the artwork, edit `generate.py` (and the SVG in `BrandLogo.jsx`),
then run `python docs/brand/generate.py` from the repository root.

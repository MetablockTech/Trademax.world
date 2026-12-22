"""TradeMaxPro logo generator.

Draws the mark (a rising green arrow over three ascending bars on a blue
tile) and the wordmark, and writes every icon the platform ships:

    python docs/brand/generate.py            # from the repo root (Pillow needed)

Geometry is in a 100x100 unit box, rendered with 4x supersampling. The admin
console draws the same mark as inline SVG (admin/src/components/BrandLogo.jsx)
- change both together. The wordmark uses Segoe UI Black (Windows).
"""
import math, sys, os
from PIL import Image, ImageDraw, ImageFont

SS = 4
BG_TL = (0x2F, 0x7B, 0xFF)   # gradient top-left
BG_BR = (0x0A, 0x2A, 0x86)   # gradient bottom-right
ARROW = (0x3D, 0xE3, 0x9A)   # rising green
NAVY = (0x0B, 0x1B, 0x3A)
BLUE = (0x1E, 0x63, 0xE9)

BARS = [(22, 60, 33, 80, 0.55), (39.5, 51, 50.5, 80, 0.78), (57, 43, 68, 80, 1.0)]
PTS = [(18, 50), (38, 34), (49, 41), (74, 20)]
STROKE = 7.0

def head():
    (x1, y1), (x2, y2) = PTS[-2], PTS[-1]
    L = math.hypot(x2 - x1, y2 - y1); d = ((x2 - x1) / L, (y2 - y1) / L); n = (-d[1], d[0])
    tip = (x2 + d[0] * 9, y2 + d[1] * 9)
    base = (tip[0] - d[0] * 17, tip[1] - d[1] * 17)
    return [tip, (base[0] + n[0] * 9.5, base[1] + n[1] * 9.5), (base[0] - n[0] * 9.5, base[1] - n[1] * 9.5)]

def gradient(size):
    g = Image.new('RGB', (size, size))
    px = g.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = tuple(round(a + (b - a) * t) for a, b in zip(BG_TL, BG_BR))
    return g

def gradient_fast(size):
    small = gradient(256)
    return small.resize((size, size), Image.BICUBIC)

def mark_layer(px, k):
    """Transparent layer px*px with the mark drawn at scale k (px per unit) centred."""
    img = Image.new('RGBA', (px, px), (0, 0, 0, 0))
    # bounding box of the mark in units
    hx = head()
    xs = [b[0] for b in BARS] + [b[2] for b in BARS] + [p[0] - STROKE / 2 for p in PTS] + [p[0] for p in hx]
    ys = [b[1] for b in BARS] + [b[3] for b in BARS] + [p[1] - STROKE / 2 for p in PTS] + [p[1] for p in hx]
    cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    ox, oy = px / 2 - cx * k, px / 2 - cy * k
    T = lambda x, y: (ox + x * k, oy + y * k)
    bars = Image.new('RGBA', (px, px), (0, 0, 0, 0))
    bd = ImageDraw.Draw(bars)
    for x1, y1, x2, y2, a in BARS:
        bd.rounded_rectangle([*T(x1, y1), *T(x2, y2)], radius=2.6 * k, fill=(255, 255, 255, round(255 * a)))
    img = Image.alpha_composite(img, bars)
    d = ImageDraw.Draw(img)
    w = round(STROKE * k)
    pts = [T(*p) for p in PTS]
    d.line(pts, fill=ARROW + (255,), width=w, joint='curve')
    r = w / 2
    for p in pts[:-1]:
        d.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=ARROW + (255,))
    d.polygon([T(*p) for p in hx], fill=ARROW + (255,))
    return img, (max(xs) - min(xs), max(ys) - min(ys))

def icon_square(size, mark_frac, rounded):
    S = size * SS
    bg = gradient_fast(S).convert('RGBA')
    if rounded:
        mask = Image.new('L', (S, S), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=round(S * 0.225), fill=255)
        bg.putalpha(mask)
    _, (mw, mh) = mark_layer(8, 1)
    k = S * mark_frac / max(mw, mh)
    m, _ = mark_layer(S, k)
    out = Image.alpha_composite(bg, m)
    return out.resize((size, size), Image.LANCZOS)

def wordmark(height, dark_bg=False):
    """'TradeMax' + 'Pro' text image (transparent)."""
    H = height * SS
    font = ImageFont.truetype('C:/Windows/Fonts/seguibl.ttf', round(H * 0.78))
    a, b = 'TradeMax', 'Pro'
    c1 = (255, 255, 255) if dark_bg else NAVY
    c2 = (0x7F, 0xB0, 0xFF) if dark_bg else BLUE
    wa = font.getlength(a); wb = font.getlength(b)
    W = round(wa + wb + H * 0.05)
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    asc, desc = font.getmetrics()
    y = (H - (asc + desc)) / 2 + H * 0.02
    d.text((0, y), a, font=font, fill=c1 + (255,))
    d.text((wa, y), b, font=font, fill=c2 + (255,))
    img = img.crop(img.getbbox())
    return img.resize((max(1, round(img.width / SS)), max(1, round(img.height / SS))), Image.LANCZOS)

def lockup(height, dark_bg=False):
    ic = icon_square(height, 0.62, True)
    wm = wordmark(round(height * 0.56), dark_bg)
    gap = round(height * 0.28)
    W = ic.width + gap + wm.width
    img = Image.new('RGBA', (W, height), (0, 0, 0, 0))
    img.paste(ic, (0, 0), ic)
    img.paste(wm, (ic.width + gap, (height - wm.height) // 2), wm)
    return img

def adaptive_foreground(size):
    """Android adaptive icon foreground: full-bleed gradient; mark kept inside the
    central safe zone (the launcher masks to ~66% of the layer)."""
    return icon_square(size, 0.40, False)

def splash_image(size):
    """Rounded icon centred on a transparent square (Expo splash, resizeMode contain)."""
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    ic = icon_square(round(size * 0.42), 0.62, True)
    canvas.paste(ic, ((size - ic.width) // 2, (size - ic.height) // 2), ic)
    return canvas

def placeholder_icon(size, adaptive):
    """Neutral template icon for brands/example: grey, 'LOGO', so a broker who
    forgets to replace it ships something obviously unfinished, not the platform's mark."""
    S = size * SS
    img = Image.new('RGB', (S, S), (0x9A, 0xA3, 0xAF))
    d = ImageDraw.Draw(img)
    font = ImageFont.truetype('C:/Windows/Fonts/seguibl.ttf', round(S * (0.13 if adaptive else 0.18)))
    t = 'LOGO'
    w = font.getlength(t); asc, desc = font.getmetrics()
    d.text(((S - w) / 2, (S - asc - desc) / 2), t, font=font, fill=(255, 255, 255))
    return img.resize((size, size), Image.LANCZOS)

def build_all(repo):
    j = lambda *p: os.path.join(repo, *p)
    # Mobile (platform app)
    icon_square(1024, 0.60, False).convert('RGB').save(j('mobile', 'assets', 'icon.png'), optimize=True)
    adaptive_foreground(1024).convert('RGB').save(j('mobile', 'assets', 'adaptive-icon.png'), optimize=True)
    splash_image(1024).save(j('mobile', 'assets', 'splash.png'), optimize=True)
    # White-label template: neutral placeholders
    placeholder_icon(1024, False).save(j('mobile', 'brands', 'example', 'icon.png'), optimize=True)
    placeholder_icon(1024, True).save(j('mobile', 'brands', 'example', 'adaptive-icon.png'), optimize=True)
    # Admin favicon
    icon_square(64, 0.62, True).save(j('admin', 'public', 'favicon.png'), optimize=True)
    icon_square(180, 0.62, True).save(j('admin', 'public', 'apple-touch-icon.png'), optimize=True)
    # Backend-served logo (platform default footer.config.logoUrl)
    os.makedirs(j('backend', 'src', 'assets', 'brand'), exist_ok=True)
    icon_square(512, 0.62, True).save(j('backend', 'src', 'assets', 'brand', 'trademaxpro-icon.png'), optimize=True)
    # Brand kit
    os.makedirs(j('docs', 'brand'), exist_ok=True)
    icon_square(1024, 0.62, True).save(j('docs', 'brand', 'trademaxpro-icon.png'), optimize=True)
    lockup(256).save(j('docs', 'brand', 'trademaxpro-logo-light.png'), optimize=True)
    lockup(256, True).save(j('docs', 'brand', 'trademaxpro-logo-dark.png'), optimize=True)


if __name__ == '__main__':
    repo = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
    build_all(repo)
    print('TradeMaxPro artwork written under', repo)

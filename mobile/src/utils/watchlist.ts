import { ENV } from '@/constants/env';
import type { Watchlist } from '@/types/alerts';

/**
 * Watchlist share and import. The code's format is fixed (pinned by a test),
 * so a code shared from any earlier build still imports.
 *
 * Share is STATELESS: the list (name, emoji, colour, symbols) is encoded into
 * a URL-safe code the recipient imports as their OWN copy. No server record,
 * so one trader's lists can never leak to another.
 */

/** The web's list marks and colour tags (Watchlist.jsx). '' = none. */
export const EMOJI_CHOICES = ['⭐', '📈', '🔥', '💎', '🚀', '📊', '⚡', '🌙', '🐂', '🐻'] as const;
export const COLOR_CHOICES = ['', '#3B82F6', '#22C55E', '#EF4444', '#F59E0B', '#A855F7', '#EC4899', '#14B8A6'] as const;

/** The server's name rule (watchlistController). */
export const LIST_NAME_MAX = 40;

export const listNameError = (name: string): string | null => {
  const n = name.trim();
  if (!n) return 'Give the list a name.';
  if (n.length > LIST_NAME_MAX) return `Keep the name to ${LIST_NAME_MAX} characters.`;
  return null;
};

/* ── UTF-8 base64 (the web's btoa(unescape(encodeURIComponent(s)))) ──── */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const utf8Encode = (s: string): number[] => {
  const out: number[] = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else {
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    }
  }
  return out;
};

const utf8Decode = (bytes: number[]): string => {
  let s = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i]!;
    let cp: number;
    if (b < 0x80) { cp = b; i += 1; }
    else if (b >> 5 === 6) { cp = ((b & 31) << 6) | (bytes[i + 1]! & 63); i += 2; }
    else if (b >> 4 === 14) { cp = ((b & 15) << 12) | ((bytes[i + 1]! & 63) << 6) | (bytes[i + 2]! & 63); i += 3; }
    else { cp = ((b & 7) << 18) | ((bytes[i + 1]! & 63) << 12) | ((bytes[i + 2]! & 63) << 6) | (bytes[i + 3]! & 63); i += 4; }
    if (!Number.isFinite(cp)) throw new Error('bad utf-8');
    s += String.fromCodePoint(cp);
  }
  return s;
};

export const b64encode = (str: string): string => {
  const bytes = utf8Encode(str);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i]!, bytes[i + 1], bytes[i + 2]];
    out += B64[a >> 2]!;
    out += B64[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    out += c === undefined ? '=' : B64[c & 63]!;
  }
  return out;
};

export const b64decode = (code: string): string => {
  const clean = code.replace(/\s+/g, '');
  if (!clean) return '';
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) throw new Error('not base64');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].map((k) => (clean[i + k] === '=' ? -1 : B64.indexOf(clean[i + k]!)));
    bytes.push((n[0]! << 2) | (n[1]! >> 4));
    if (n[2]! >= 0) bytes.push(((n[1]! & 15) << 4) | (n[2]! >> 2));
    if (n[3]! >= 0) bytes.push(((n[2]! & 3) << 6) | n[3]!);
  }
  return utf8Decode(bytes);
};

/* ── Encode / decode / import ─────────────────────────────────────────── */

export interface SharedList {
  name: string;
  emoji: string;
  color: string;
  symbols: string[];
}

const normalize = (o: Record<string, unknown> = {}): SharedList => ({
  name: String(o.name ?? o.n ?? 'Imported watchlist').slice(0, LIST_NAME_MAX),
  emoji: String(o.emoji ?? o.e ?? ''),
  color: String(o.color ?? o.c ?? ''),
  symbols: (Array.isArray(o.symbols) ? o.symbols : Array.isArray(o.s) ? o.s : [])
    .map((s) => String(s).trim().toUpperCase())
    .filter(Boolean),
});

export const encodeWatchlist = (wl: Pick<Watchlist, 'name' | 'emoji' | 'color' | 'items'>): string =>
  b64encode(JSON.stringify({ v: 1, n: wl.name, e: wl.emoji || '', c: wl.color || '', s: wl.items.map((i) => i.symbol) }));

/** `<web>/watchlist?share=<code>` — opens the web importer; the code also pastes into this app's. */
export const shareLink = (wl: Pick<Watchlist, 'name' | 'emoji' | 'color' | 'items'>, origin: string = ENV.webOrigin): string =>
  `${origin.replace(/\/+$/, '')}/watchlist?share=${encodeWatchlist(wl)}`;

/**
 * parseImport: a shared link, a share code, the web's exported JSON, a JSON
 * array of symbols, or a plain comma / space / newline list. Throws with the
 * web's words when nothing can be read.
 */
export const parseImport = (raw: string): SharedList => {
  let text = String(raw || '').trim();
  if (!text) throw new Error('Nothing to import');

  // A pasted link: take its ?share= code.
  const link = /[?&]share=([^&#\s]+)/.exec(text);
  if (link?.[1]) {
    try {
      text = decodeURIComponent(link[1]);
    } catch {
      text = link[1];
    }
  }

  try {
    const obj: unknown = JSON.parse(text);
    if (Array.isArray(obj)) return normalize({ symbols: obj });
    if (obj && typeof obj === 'object') return normalize(obj as Record<string, unknown>);
  } catch {
    /* not JSON */
  }

  try {
    return normalize(JSON.parse(b64decode(text)) as Record<string, unknown>);
  } catch {
    /* not a code */
  }

  const symbols = text.split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (!symbols.length) throw new Error('Could not read any symbols');
  return normalize({ symbols });
};

/**
 * The server refuses a whole bulk add over ONE unknown symbol, so an import is
 * split first: what the catalog lists goes in, the rest is reported.
 */
export const splitKnown = (symbols: readonly string[], known: ReadonlySet<string>): { known: string[]; unknown: string[] } => {
  const seen = new Set<string>();
  const out = { known: [] as string[], unknown: [] as string[] };
  for (const s of symbols) {
    if (seen.has(s)) continue;
    seen.add(s);
    (known.has(s) ? out.known : out.unknown).push(s);
  }
  return out;
};

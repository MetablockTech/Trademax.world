import { ENDPOINTS, ENV } from '@/constants/env';
import { brandHex, type BrandColors } from '@/constants/theme';
import type { Brand, ServiceTimes } from '@/store/siteContentStore';
import { resolveMediaUrl } from '@/utils/htmlParse';
import type { CmsPage, FooterLink, NewsArticle, NewsPage } from '@/types/cms';

import { get } from './client';

/**
 * Public content — `/api/cms/*` (backend routes/cms.js), the same reads the
 * web's News, NewsArticle, CmsPageView and footer make.
 *
 * None of these need a session; the client still sends one, which is what
 * opens a page the admin made visible to signed-in readers only.
 */

type Raw = Record<string, unknown>;

const str = (v: unknown, fallback = ''): string =>
  (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback);

const strOrNull = (v: unknown): string | null => {
  const s = str(v).trim();
  return s ? s : null;
};

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const obj = (v: unknown): Raw => (v && typeof v === 'object' ? v : {}) as Raw;

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => str(x).trim()).filter(Boolean) : [];

const id = (raw: Raw): string => str(raw._id) || str(raw.id);

/** The web's News page size. */
export const NEWS_PAGE_SIZE = 12;

/** One article — a list row (no body) or the full article. Null without a slug: it could not be opened. */
export const adaptNewsArticle = (raw: unknown): NewsArticle | null => {
  const r = obj(raw);
  const slug = str(r.slug);
  if (!slug) return null;
  return {
    id: id(r) || slug,
    title: str(r.title) || slug,
    slug,
    excerpt: str(r.excerpt),
    content: str(r.content),
    category: str(r.category) || 'General',
    author: strOrNull(r.author),
    featuredImageUrl: strOrNull(r.featuredImageUrl),
    tags: strings(r.tags),
    publishDate: strOrNull(r.publishDate),
  };
};

/** `{ items, pagination: { page, pages, total } }` — listPublic's shape. */
export const adaptNewsPage = (raw: unknown): NewsPage => {
  const r = obj(raw);
  const list = Array.isArray(r.items) ? r.items : Array.isArray(raw) ? raw : [];
  const items = list.map(adaptNewsArticle).filter((a): a is NewsArticle => a !== null);
  const p = obj(r.pagination);
  return {
    items,
    page: num(p.page) ?? 1,
    pages: Math.max(1, num(p.pages) ?? 1),
    total: num(p.total) ?? items.length,
  };
};

export const adaptCmsPage = (raw: unknown): CmsPage | null => {
  const r = obj(raw);
  const slug = str(r.slug);
  if (!slug) return null;
  return {
    id: id(r) || slug,
    title: str(r.title) || slug,
    slug,
    content: str(r.content),
    featuredImageUrl: strOrNull(r.featuredImageUrl),
    // CmsPageView's "Updated …" line: updatedAt, else publishedAt.
    updatedAt: strOrNull(r.updatedAt) ?? strOrNull(r.publishedAt),
  };
};

/** footerLinks' `{ links, config }`; an older server answered the bare array. */
export const adaptFooterLinks = (raw: unknown): FooterLink[] => {
  const list = Array.isArray(raw) ? raw : obj(raw).links;
  if (!Array.isArray(list)) return [];
  return list
    .map((x): FooterLink => {
      const l = obj(x);
      const slug = str(l.slug);
      return {
        slug,
        label: str(l.label) || slug,
        column: str(l.column) || 'Company',
        authOnly: l.authOnly === true,
      };
    })
    .filter((l) => l.slug);
};

/**
 * The admin's brand, from the footer config footerLinks carries
 * (Admin → CMS Pages → Footer Settings). Null without a name — the app keeps
 * what it had rather than showing a blank. The logo may be an upload path or
 * a data URL; it is resolved to something an <Image> can load.
 */
export const adaptBrand = (raw: unknown): Brand | null => {
  const c = obj(obj(raw).config);
  const name = str(c.brand).trim();
  if (!name) return null;
  return { name, logoUrl: resolveMediaUrl(strOrNull(c.logoUrl), ENV.webOrigin) };
};

/**
 * The site's brand colours from the same footer config (Footer Settings →
 * Brand colours; a blank one is the broker's colour from when it was created,
 * else none). Only '#RRGGBB' is taken; anything else is null — the app's own
 * palette. Unlike the name, a missing colour is an answer: the admin cleared it.
 */
export const adaptBrandColors = (raw: unknown): BrandColors => {
  const c = obj(obj(raw).config);
  return { primary: brandHex(c.primaryColor), secondary: brandHex(c.secondaryColor) };
};

/** The footer config's brand half: name / logo (null = keep what the app has) and colours. */
export interface SiteBrand {
  brand: Brand | null;
  colors: BrandColors;
}

/**
 * The admin's app download link (GET /api/cms/app-download): `{ url, version,
 * qr, links }`, or null when none is published or the broker has no app. The
 * first link is the one the web's welcome message uses. Only an https URL is
 * taken — it goes into a message sent to a client.
 */
export const adaptAppDownloadUrl = (raw: unknown): string | null => {
  const url = str(obj(raw).url).trim();
  return /^https:\/\/\S+$/i.test(url) ? url : null;
};

/** Service times; a missing or blank field is left out so the default stands. */
export const adaptServiceTimes = (raw: unknown): Partial<ServiceTimes> => {
  const r = obj(raw);
  const out: Partial<ServiceTimes> = {};
  for (const k of ['supportReply', 'depositReview', 'withdrawalProcessing'] as const) {
    const v = typeof r[k] === 'string' ? (r[k] as string).trim() : '';
    if (v) out[k] = v;
  }
  return out;
};

export interface NewsQuery {
  page?: number;
  /** Matched against title, excerpt and tags by the server. */
  q?: string;
  category?: string;
}

export const newsApi = {
  /** Published articles, newest first, without bodies. */
  async list(q: NewsQuery = {}): Promise<NewsPage> {
    const params: Record<string, string | number> = { page: q.page ?? 1, limit: NEWS_PAGE_SIZE };
    if (q.q) params.q = q.q;
    if (q.category) params.category = q.category;
    return adaptNewsPage(await get<unknown>(ENDPOINTS.news, { params }, 'news.list'));
  },

  /** The category chips — every category with a published article. */
  async categories(): Promise<string[]> {
    const body = await get<unknown>(`${ENDPOINTS.news}/categories`, {}, 'news.categories');
    return strings(body);
  },

  async article(slug: string): Promise<NewsArticle | null> {
    const body = await get<unknown>(
      `${ENDPOINTS.news}/${encodeURIComponent(slug.toLowerCase())}`,
      {},
      'news.article',
    );
    return adaptNewsArticle(body);
  },
};

export const cmsApi = {
  /** One published page. 404 NOT_FOUND; 401 AUTH_REQUIRED for a members-only page read signed out. */
  async page(slug: string): Promise<CmsPage | null> {
    const body = await get<unknown>(
      `${ENDPOINTS.cmsPages}/${encodeURIComponent(slug.toLowerCase())}`,
      {},
      'cms.page',
    );
    return adaptCmsPage(body);
  },

  async brand(): Promise<Brand | null> {
    return adaptBrand(await get<unknown>(ENDPOINTS.footerLinks, {}, 'cms.brand'));
  },

  /** Name, logo and colours in one read of the footer config. */
  async siteBrand(): Promise<SiteBrand> {
    const body = await get<unknown>(ENDPOINTS.footerLinks, {}, 'cms.brand');
    return { brand: adaptBrand(body), colors: adaptBrandColors(body) };
  },

  async serviceTimes(): Promise<Partial<ServiceTimes>> {
    return adaptServiceTimes(await get<unknown>(ENDPOINTS.serviceTimes, {}, 'cms.serviceTimes'));
  },

  /** The published app link for a welcome message, or null. */
  async appDownloadUrl(): Promise<string | null> {
    return adaptAppDownloadUrl(await get<unknown>(ENDPOINTS.appDownload, {}, 'cms.appDownload'));
  },

  /** The pages the admin put in the footer, in the admin's order. */
  async footerLinks(): Promise<FooterLink[]> {
    return adaptFooterLinks(await get<unknown>(ENDPOINTS.footerLinks, {}, 'cms.footerLinks'));
  },
};

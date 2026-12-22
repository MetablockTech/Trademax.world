/**
 * Admin-authored content — the web's public CMS reads (routes/cms.js):
 * Daily News Updates and the pages behind the footer links (terms, privacy,
 * risk disclosure…). Everything here is written in Admin → CMS; nothing is
 * kept in the app.
 */

/** One news article. `content` is empty in a list row — the list omits bodies. */
export interface NewsArticle {
  id: string;
  title: string;
  slug: string;
  excerpt: string;
  /** Sanitised HTML (the server runs sanitizeHtml on save). */
  content: string;
  category: string;
  author: string | null;
  featuredImageUrl: string | null;
  tags: string[];
  publishDate: string | null;
}

export interface NewsPage {
  items: NewsArticle[];
  page: number;
  pages: number;
  total: number;
}

/** A published CMS page (/page/:slug on the web). */
export interface CmsPage {
  id: string;
  title: string;
  slug: string;
  /** Sanitised HTML. */
  content: string;
  featuredImageUrl: string | null;
  updatedAt: string | null;
}

/** A footer link — a page the admin ticked "Show in footer" for. */
export interface FooterLink {
  slug: string;
  label: string;
  /** The footer column the admin filed it under ("Company", "Legal"…). */
  column: string;
  /** Visible to signed-in readers only. */
  authOnly: boolean;
}

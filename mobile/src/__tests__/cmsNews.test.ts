import fs from 'fs';
import path from 'path';

jest.mock('@/api/client', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn() }));

/* eslint-disable import/first */
import { adaptCmsPage, adaptFooterLinks, adaptNewsPage, cmsApi, newsApi, NEWS_PAGE_SIZE } from '@/api/cms.api';
import { get } from '@/api/client';
import { groupFooterLinks } from '@/utils/cms';
/* eslint-enable import/first */

/**
 * News and the admin's pages — the reads the News, article, page and footer
 * screens make, checked against the backend's own handlers.
 */

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const NEWS_CTRL = read('backend/src/controllers/cmsNewsController.js');
const PAGE_CTRL = read('backend/src/controllers/cmsPageController.js');

const mockGet = get as jest.Mock;
beforeEach(() => mockGet.mockReset());

describe('news', () => {
  it("asks for the server's default page size and passes search and category through", async () => {
    // listPublic: 12 unless asked, never more than 50.
    expect(NEWS_CTRL).toContain(`const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || ${NEWS_PAGE_SIZE}));`);
    mockGet.mockResolvedValue({ items: [], pagination: { page: 2, pages: 3, total: 30 } });
    const page = await newsApi.list({ page: 2, q: 'rbi', category: 'Markets' });
    expect(mockGet).toHaveBeenCalledWith('/api/cms/news', { params: { page: 2, limit: 12, q: 'rbi', category: 'Markets' } }, 'news.list');
    expect(page).toEqual({ items: [], page: 2, pages: 3, total: 30 });
  });

  it("reads listPublic's { items, pagination } shape", () => {
    expect(NEWS_CTRL).toContain('sendSuccess(res, { items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });');
    const p = adaptNewsPage({
      items: [
        { _id: 'n1', slug: 'rbi-holds', title: 'RBI holds', category: '', tags: ['rates', ''], publishDate: '2026-10-01T05:00:00Z' },
        { _id: 'n2', title: 'no slug — cannot be opened' },
      ],
      pagination: { page: 1, pages: 0, total: 1 },
    });
    expect(p.items).toEqual([
      expect.objectContaining({ id: 'n1', slug: 'rbi-holds', category: 'General', tags: ['rates'], author: null, featuredImageUrl: null }),
    ]);
    // "Page 1 of 0" would read as broken.
    expect(p.pages).toBe(1);
  });

  it('opens an article by its slug, lower-cased as the server matches it', async () => {
    expect(NEWS_CTRL).toContain('slug: String(req.params.slug).toLowerCase()');
    mockGet.mockResolvedValue({ slug: 'rbi-holds', title: 'RBI holds', content: '<p>x</p>' });
    const a = await newsApi.article('RBI-Holds');
    expect(mockGet).toHaveBeenCalledWith('/api/cms/news/rbi-holds', {}, 'news.article');
    expect(a?.content).toBe('<p>x</p>');
  });
});

describe('admin pages and the footer', () => {
  it("reads footerLinks' { links, config } and the older bare array alike", () => {
    // config is always an object: the stored one, or {} (a broker's name filled in as its brand).
    expect(PAGE_CTRL).toContain('const cfg = { ...(config || {}) };');
    expect(PAGE_CTRL).toContain('sendSuccess(res, { links, config: cfg });');
    const links = [{ slug: 'terms', label: 'Terms', column: 'Legal', authOnly: false }, { slug: 'about', label: '', column: '' }, { label: 'no slug' }];
    const expected = [
      { slug: 'terms', label: 'Terms', column: 'Legal', authOnly: false },
      { slug: 'about', label: 'about', column: 'Company', authOnly: false },
    ];
    expect(adaptFooterLinks({ links, config: {} })).toEqual(expected);
    expect(adaptFooterLinks(links)).toEqual(expected);
  });

  it("groups links under the admin's columns, in the admin's order", () => {
    const g = groupFooterLinks([
      { slug: 'a', label: 'A', column: 'Company', authOnly: false },
      { slug: 'b', label: 'B', column: 'Legal', authOnly: false },
      { slug: 'c', label: 'C', column: 'Company', authOnly: false },
    ]);
    expect(g.map((x) => [x.column, x.links.map((l) => l.slug)])).toEqual([['Company', ['a', 'c']], ['Legal', ['b']]]);
  });

  it('a page carries its updated date, else its published one', async () => {
    expect(PAGE_CTRL).toContain("throw new AppError('Please sign in to view this page', 401, 'AUTH_REQUIRED');");
    expect(adaptCmsPage({ slug: 'terms', title: 'Terms', publishedAt: '2026-01-01' })?.updatedAt).toBe('2026-01-01');
    mockGet.mockResolvedValue({ slug: 'terms', title: 'Terms', content: '<h1>T</h1>', updatedAt: '2026-09-01' });
    expect(await cmsApi.page('Terms')).toEqual(expect.objectContaining({ slug: 'terms', updatedAt: '2026-09-01' }));
    expect(mockGet).toHaveBeenCalledWith('/api/cms/pages/terms', {}, 'cms.page');
  });
});

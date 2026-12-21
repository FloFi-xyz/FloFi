// SPDX-License-Identifier: AGPL-3.0-only
import type { MetadataRoute } from 'next';
import { NEWS } from '../components/site/news-content';
import { DOCS } from '../components/site/docs-content';
import { FLOFI_PRODUCTION_ORIGIN } from '../platform/navigation';

/**
 * BUILD-FLOFI-PRODUCT-POLISH-006 (P11): the public site's sitemap (/sitemap.xml): the landing, its pages, every guide and every News article,
 * at the production origin. Signed-in product pages are never listed.
 */
const ORIGIN = FLOFI_PRODUCTION_ORIGIN;
export default function sitemap(): MetadataRoute.Sitemap {
  const pages = ['/', '/how-it-works', '/developers', '/docs', '/faq', '/news', '/terms', '/privacy'];
  return [...pages.map(path => ({ url: ORIGIN + (path === '/' ? '' : path) })),
    ...DOCS.EN.pages.map(page => ({ url: `${ORIGIN}/docs/${page.slug}` })),
    ...NEWS.map(entry => ({ url: `${ORIGIN}/news/${entry.slug}`, lastModified: entry.date }))];
}

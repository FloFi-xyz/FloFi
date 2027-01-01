// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PRODUCT-POLISH-006 (P11): the News content's structure, both languages, its sources and the sitemap that lists it. */
import { describe, expect, it } from 'vitest';
import { NEWS, newsArticle, newsDate } from './news-content';
import sitemap from '../../app/sitemap';

describe('News content', () => {
  it('gives every article the same sections in English and Portuguese, a real date, the team byline and https sources', () => {
    expect(new Set(NEWS.map(entry => entry.slug)).size).toBe(NEWS.length);
    for (const entry of NEWS) {
      expect(entry.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(entry.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(entry.date))).toBe(false);
      expect(entry.author).toBe('FloFi Team');
      expect(entry.EN.sections.map(section => section.id)).toEqual(entry.PT.sections.map(section => section.id));
      for (const language of ['EN', 'PT'] as const) {
        const article = entry[language], text = JSON.stringify(article);
        expect(article.title.length).toBeGreaterThan(10);
        expect(article.description.length).toBeLessThanOrEqual(300);
        // House style: no em dash in published copy.
        expect(text).not.toContain('—');
        for (const section of article.sections) expect(section.blocks.length).toBeGreaterThan(0);
      }
      for (const action of entry.actions ?? []) { expect(action.href).toMatch(/^\/(?:app|docs)\//); expect(action.label.EN && action.label.PT).toBeTruthy(); }
      for (const source of entry.sources) { expect(source.href).toMatch(/^https:\/\//); expect(source.label.EN && source.label.PT).toBeTruthy(); }
    }
    expect(newsArticle('building-flofi-on-solana')?.EN.title).toBe('Building FloFi: Bringing AI, Market Intelligence and DeFi Execution Together');
    expect(newsArticle('missing')).toBeUndefined();
  });
  it('formats the publication date in each language from UTC', () => {
    expect(newsDate('2026-12-21', 'EN')).toBe('December 21, 2026');
    expect(newsDate('2026-12-21', 'PT')).toBe('21 de dezembro de 2026');
  });
  it('lists the public pages, every guide and every article in the sitemap, never a signed-in page', () => {
    const urls = sitemap().map(entry => entry.url);
    expect(urls).toContain('https://flofi.xyz/news');
    for (const entry of NEWS) expect(urls).toContain(`https://flofi.xyz/news/${entry.slug}`);
    expect(urls.every(url => url.startsWith('https://flofi.xyz'))).toBe(true);
    expect(urls.some(url => /\/(app|login|admin|approve)\b/.test(url))).toBe(false);
  });
});

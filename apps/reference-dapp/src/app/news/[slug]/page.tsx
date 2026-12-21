// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { NewsArticlePage } from '../../../components/site/news-pages';
import { NEWS, newsArticle } from '../../../components/site/news-content';
import { siteLanguage } from '../../../components/site/site-language';

// BUILD-FLOFI-PRODUCT-POLISH-006 (P11): one public article. Its canonical URL and share card name the article itself, in the visitor's language.
export function generateStaticParams() { return NEWS.map(entry => ({ slug: entry.slug })); }
export const dynamicParams = false;
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const entry = newsArticle((await params).slug);
  if (!entry) return {};
  const article = entry[await siteLanguage()], url = `https://flofi.xyz/news/${entry.slug}`;
  return { title: `${article.title} · FloFi`, description: article.description, authors: [{ name: entry.author }], alternates: { canonical: url },
    openGraph: { title: article.title, description: article.description, type: 'article', url, publishedTime: entry.date, authors: [entry.author],
      section: article.category, images: [{ url: '/opengraph-image.png', width: 1200, height: 630, alt: 'FloFi: DeFi the way you talk.' }] },
    twitter: { card: 'summary_large_image', title: article.title, description: article.description, images: ['/opengraph-image.png'] } };
}
export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!newsArticle(slug)) notFound();
  return <NewsArticlePage language={await siteLanguage()} slug={slug}/>;
}

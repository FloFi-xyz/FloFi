// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from 'next';
import { NewsIndexPage } from '../../components/site/news-pages';
import { siteLanguage } from '../../components/site/site-language';

// BUILD-FLOFI-PRODUCT-POLISH-006 (P11): the public News listing. No sign-in or wallet; one canonical URL whatever the visitor's language.
export async function generateMetadata(): Promise<Metadata> {
  const pt = await siteLanguage() === 'PT';
  const title = pt ? 'Notícias' : 'News', description = pt ? 'Anúncios do produto e notas de engenharia do time FloFi.' : 'Product announcements and engineering notes from the FloFi team.';
  return { title: `${title} · FloFi`, description, alternates: { canonical: 'https://flofi.xyz/news' },
    openGraph: { title: `${title} · FloFi`, description, type: 'website', url: 'https://flofi.xyz/news',
      images: [{ url: '/opengraph-image.png', width: 1200, height: 630, alt: 'FloFi: DeFi the way you talk.' }] } };
}
export default async function Page() {
  return <NewsIndexPage language={await siteLanguage()}/>;
}

// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from 'next';
import { FaqPage } from '../../components/site/faq-page';
import { SITE_COPY } from '../../components/site/site-copy';
import { siteLanguage } from '../../components/site/site-language';

// BUILD-FLOFI-LAUNCH-001: the FAQ of the team-approved launch landing.
export async function generateMetadata(): Promise<Metadata> {
  const t = SITE_COPY[await siteLanguage()].faq;
  return { title: t.title, description: t.description, openGraph: { title: t.title, description: t.description, type: 'website',
    // Build 11: this page sets its own Open Graph, so it names the site's share image (src/app/opengraph-image.png) itself.
    images: [{ url: '/opengraph-image.png', width: 1200, height: 630, alt: 'FloFi: DeFi the way you talk.' }] } };
}
export default async function Page() {
  return <FaqPage language={await siteLanguage()}/>;
}

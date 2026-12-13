// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { product } from '../config/product';
import { FLOFI_PRODUCTION_ORIGIN } from '../platform/navigation';
import { LocaleProvider } from '../i18n/locale';
import { documentLanguage, englishPinnedPath, languageMigrationScript } from '../i18n/language';
import { requestLanguage } from '../server/request-language';
import { defaultTheme, THEME_BOOTSTRAP } from '../accounts/account-theme';
import { EDITOR_RESTORE_BOOTSTRAP } from '../domain/editor-persistence';
import { CookieNotice } from '../components/cookie-notice';
import { PerformanceInsights } from '../components/speed-insights';
import { isSignerPage } from '../accounts/signer-pages';
import { isWalletPath } from '../accounts/wallet-origin';
import { cookieChoiceFromCookies, cookieNoticeShownOn } from '../domain/cookie-choice';
import './base.css';
import './fonts.css';

// Build 11: link previews (Open Graph and X's large image card). Their title and description are each page's own (Next fills them from the page's
// title and description, and X's from Open Graph); the image is this segment's `opengraph-image.png` (1200 × 630, Next's file convention, as
// /board), its URL absolute against flofi.xyz as /board's and the public cards'.
export const metadata: Metadata = { metadataBase: new URL(FLOFI_PRODUCTION_ORIGIN), title: `${product.name} · Build, Simulate, Execute`,
  description: 'Compose multichain DeFi workflows, simulate and review the Strategy Manifest, then authorize with your own wallet and follow execution, reconciliation and evidence.',
  openGraph: { type: 'website', siteName: 'FloFi' }, twitter: { card: 'summary_large_image', site: '@FloFi_xyz' } };
export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every HTML document on this origin gets a fresh nonce policy, including public and error pages. Reading the request headers
  // makes their render dynamic so Next.js can attach this request's nonce to its bootstrap and hydration scripts.
  const request = await headers(), pathname = request.get('x-flofi-pathname'), nonce = request.get('x-nonce') ?? undefined;
  // P0 hotfix (locale contract, i18n/language.ts): the visitor's saved language (the cookie), else the product default (English), from the
  // first paint: the site, sign-in and /app agree, and nothing in the browser flips it after load.
  const { language, chosen } = await requestLanguage();
  // Only without a cookie (and off the English-pinned surfaces): a legacy preference kept in storage alone is migrated once, before the first
  // paint (the script writes the cookie and reloads hidden only when storage holds the other language). The proxy's nonce allows it.
  const migrate = !chosen && !englishPinnedPath(pathname);
  // BUILD-FLOFI-COPILOT-PRESENTATION-001: the compact cookie notice, until the visitor answers it (never on an embedded surface).
  const showCookieNotice = cookieNoticeShownOn(pathname) && cookieChoiceFromCookies(request.get('cookie')) === null;
  // P11: Vercel Speed Insights on a Vercel deployment (its script and reports exist only there). The npm package is a loader: the script that
  // runs is served by Vercel at runtime, outside the lockfile and review. So it never runs where only FloFi's own scripts may (security and
  // infrastructure reviews; accounts/account-csp.ts): the pages hosting the Privy signer (account pages, /app, /approve, /connections,
  // /mcp/approve), the FloFi Wallet origin's pages, the card entry page, or an unknown path. Measuring the signer pages needs the owner's
  // explicit acceptance of that exception first. A client navigation into a signer page reloads the document (FloFiPrivyProvider).
  const speedInsights = process.env.VERCEL === '1' && pathname !== null && pathname !== '/card-entry' && !isWalletPath(pathname) && !isSignerPage(pathname);
  return <html lang={documentLanguage(language)} className="flofi-fonts" data-theme={defaultTheme(pathname)} suppressHydrationWarning><head>
    {pathname !== '/card-entry' && <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }}/>}
    {pathname === '/app' && <script nonce={nonce} dangerouslySetInnerHTML={{ __html: EDITOR_RESTORE_BOOTSTRAP }}/>}
    {migrate && <script nonce={nonce} dangerouslySetInnerHTML={{ __html: languageMigrationScript(language) }}/>}
    <link rel="preload" href="/fonts/outfit-92684e4acde79ef0.woff2" as="font" type="font/woff2" crossOrigin="anonymous"/>
    <link rel="preload" href="/fonts/ibm-plex-mono-c36f509c0a8f9f85.woff2" as="font" type="font/woff2" crossOrigin="anonymous"/>
    <link rel="preload" href="/fonts/ibm-plex-mono-a76f53ca6612e7b3.woff2" as="font" type="font/woff2" crossOrigin="anonymous"/>
  </head><body><LocaleProvider initialLanguage={language}>{children}{showCookieNotice && <CookieNotice/>}</LocaleProvider>{speedInsights && <PerformanceInsights/>}</body></html>;
}

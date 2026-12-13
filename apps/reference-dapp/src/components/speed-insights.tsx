// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001 (P11): Vercel Speed Insights (enabled by the owner on the Vercel project), measuring real
 * visitors' Core Web Vitals (LCP, CLS, INP, FCP, TTFB) per route. It sets no cookie and keeps no identifier; its script and its reports stay
 * on FloFi's own origin (`/_vercel/speed-insights/*`), which the existing `script-src 'self'` and `connect-src 'self'` policies already allow.
 *
 * A report's page address never leaves with its query or fragment: FloFi carries one-time secrets there (`/approve#<secret>`, a flight access
 * `#t=`, a channel progress link), so only the origin and path are sent (`speedInsightsUrl`). Rendered by the root layout only on a Vercel
 * deployment, where those paths exist.
 */
import { SpeedInsights } from '@vercel/speed-insights/next';

/** The address a Speed Insights report carries: origin and path only (no query, no fragment); null when it cannot be read. */
export function speedInsightsUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch { return null; }
}

export function PerformanceInsights() {
  return <SpeedInsights beforeSend={event => {
    const url = speedInsightsUrl(event.url);
    return url ? { ...event, url } : null;
  }}/>;
}

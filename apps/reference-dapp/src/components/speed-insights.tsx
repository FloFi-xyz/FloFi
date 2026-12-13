// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001 (P11): Vercel Speed Insights (enabled by the owner on the Vercel project), measuring real
 * visitors' Core Web Vitals (LCP, CLS, INP, FCP, TTFB) per route. It sets no cookie and keeps no identifier; its script and its reports stay
 * on FloFi's own origin (`/_vercel/speed-insights/*`), which the existing `script-src 'self'` and `connect-src 'self'` policies already allow.
 *
 * A report's page address never leaves with its query or fragment: FloFi carries one-time secrets there (`/approve#<secret>`, a flight access
 * `#t=`, a channel progress link). Nor with an identifier in its path: a public card's `/card/<id>` is its only access control and a run's id
 * is the owner's, so the path is the route pattern (`/card/[id]`, `/app/dashboard/runs/[runId]`; the SDK's own `route` when it states one)
 * (`speedInsightsUrl`). Rendered by the root layout only on a Vercel deployment, where those paths exist.
 */
import { SpeedInsights } from '@vercel/speed-insights/next';

/** Every page of the app whose path holds an identifier, as its route pattern (data-privacy review: capability or owner ids never leave). */
const DYNAMIC_ROUTES: readonly (readonly [RegExp, string])[] = [[/^\/card\/[^/]+$/, '/card/[id]'], [/^\/app\/dashboard\/runs\/[^/]+$/, '/app/dashboard/runs/[runId]'],
  [/^\/docs\/[^/]+$/, '/docs/[slug]'], [/^\/onboarding\/wallets\/import\/[^/]+$/, '/onboarding/wallets/import/[ecosystem]'],
  [/^\/wallet\/callback\/[^/]+$/, '/wallet/callback/[provider]']];
/**
 * The address a Speed Insights report carries: origin and route only (no query, no fragment, no identifier in the path); null when it cannot be
 * read. `route` is the SDK's own route pattern when it states one; a pattern from this app's list replaces any identifier otherwise.
 */
export function speedInsightsUrl(url: string, route?: string | null): string | null {
  try {
    const parsed = new URL(url);
    const pattern = route && route.startsWith('/') && !/[?#]/.test(route) ? route : null;
    const path = DYNAMIC_ROUTES.find(([match]) => match.test(parsed.pathname))?.[1] ?? pattern ?? parsed.pathname;
    return `${parsed.origin}${path}`;
  } catch { return null; }
}

export function PerformanceInsights() {
  return <SpeedInsights beforeSend={event => {
    const url = speedInsightsUrl(event.url, event.route);
    // The event's own route field carries the same path (never an identifier the SDK failed to turn into a pattern).
    return url ? { ...event, url, ...event.route === undefined ? {} : { route: new URL(url).pathname } } : null;
  }}/>;
}

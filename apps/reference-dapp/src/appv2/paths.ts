// SPDX-License-Identifier: AGPL-3.0-only
/**
 * APPV2: the V2 presentation is served under /app/v2 and stands for the same product pages as /app. These two pure functions are the whole
 * translation: the shared workspace keeps thinking in the product's own paths (`/app/workflows`), the browser stays under `/app/v2`.
 */
export const APPV2_ROOT = '/app/v2';
const inV2 = (pathname: string) => pathname === APPV2_ROOT || pathname.startsWith(`${APPV2_ROOT}/`);

/** The product page a V2 route stands for: `/app/v2` → `/app`, `/app/v2/workflows` → `/app/workflows`. Any other path is returned as it is. */
export function shellPath(pathname: string): string {
  return inV2(pathname) ? `/app${pathname.slice(APPV2_ROOT.length)}` : pathname;
}
/** The V2 route of a product page: `/app` → `/app/v2`, `/app/dashboard?x=1` → `/app/v2/dashboard?x=1`. Paths outside /app are returned as they are. */
export function routePath(path: string): string {
  const cut = path.search(/[?#]/), base = cut < 0 ? path : path.slice(0, cut), rest = cut < 0 ? '' : path.slice(cut);
  if (inV2(base) || !(base === '/app' || base.startsWith('/app/'))) return path;
  return `${APPV2_ROOT}${base.slice('/app'.length)}${rest}`;
}
/** Whether a product path (with or without a query) is a V2 route: where a sign-in started from V2 returns. */
export const isV2Path = (path: string) => inV2(path.split(/[?#]/)[0]!);
/** The sign-in page, returning to the V2 workspace: the existing `/login` (its own policy and Privy completer), drawn by V2 for this return. */
export const SIGN_IN = `/login?returnTo=${encodeURIComponent(APPV2_ROOT)}`;
/** A link to the sign-in page whose return is a product page, returning to that page's V2 route instead; null for any other link. */
export function signInPath(pathname: string, search: string): string | null {
  if (pathname !== '/login') return null;
  const params = new URLSearchParams(search), target = routePath(params.get('returnTo') ?? '/app');
  if (params.get('returnTo') === target) return null;
  params.set('returnTo', target);
  return `/login?${params}`;
}

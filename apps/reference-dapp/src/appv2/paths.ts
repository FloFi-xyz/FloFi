// SPDX-License-Identifier: AGPL-3.0-only
/**
 * APPV2, official release: V2 is the FloFi application and is served at /app itself (the product layout, `src/app/(product)/layout.tsx`, draws
 * every /app page with V2: `surface.tsx`). Addresses under the path it was reviewed at, /app/v2, redirect to the same page under /app
 * (`formerV2Path`, applied by `src/proxy.ts`), with their query; the browser keeps the fragment. The shared workspace thinks in the product's
 * own paths (`/app/workflows`), which are now also the browser's, so `shellPath` and `routePath` change nothing; they stay as the one seam
 * between the route and the workspace (`WorkspacePresentation`).
 *
 * The previous presentation is kept for rollback, not served by default: a deployment that sets `FLOFI_APP_SURFACE=legacy` draws /app with it
 * (the same layout, the same pages; nothing is rewritten or redirected).
 */
export const APPV2_ROOT = '/app';
/** The address V2 had while it was reviewed beside the previous presentation. Redirected, never served. */
export const FORMER_V2_ROOT = '/app/v2';
const under = (root: string, pathname: string) => pathname === root || pathname.startsWith(`${root}/`);
const inApp = (pathname: string) => under(APPV2_ROOT, pathname);

/** Whether this deployment draws /app with the previous presentation (rollback, and its browser certification). Only the exact value. */
export const legacyAppSurface = (env: Readonly<Record<string, string | undefined>>) => env.FLOFI_APP_SURFACE === 'legacy';
/** The /app page a former V2 address stands for: `/app/v2` → `/app`, `/app/v2/dashboard/runs/x` → `/app/dashboard/runs/x`; null for any other path. */
export const formerV2Path = (pathname: string) => under(FORMER_V2_ROOT, pathname) ? `${APPV2_ROOT}${pathname.slice(FORMER_V2_ROOT.length)}` : null;

/** The product page a route stands for. V2 is served at the product's own paths, so every path is returned as it is. */
export function shellPath(pathname: string): string {
  return pathname;
}
/** The route of a product page. V2 is served at the product's own paths, so every path is returned as it is. */
export function routePath(path: string): string {
  return path;
}
/** Whether a path (with or without a query) is a page of the application: where a sign-in started from it returns. */
export const isV2Path = (path: string) => inApp(path.split(/[?#]/)[0]!);
/** The sign-in page, returning to the workspace: the existing `/login` (its own policy and Privy completer). */
export const SIGN_IN = `/login?returnTo=${encodeURIComponent(APPV2_ROOT)}`;
/** Sign-in that returns to the page it is offered on, within the application only. */
export const signInHere = () => typeof location !== 'undefined' && isV2Path(location.pathname) ? `/login?returnTo=${encodeURIComponent(location.pathname)}` : SIGN_IN;
/**
 * A link to the sign-in page that returns to a page of the application (no return named: the conversation), as the address to load; null for
 * any other link. The pages inside the frame carry such links; the frame loads them as a full document and carries the visit through sign-in.
 */
export function signInPath(pathname: string, search: string): string | null {
  if (pathname !== '/login') return null;
  const params = new URLSearchParams(search), target = routePath(params.get('returnTo') ?? APPV2_ROOT);
  if (!isV2Path(target)) return null;
  params.set('returnTo', target);
  return `/login?${params}`;
}

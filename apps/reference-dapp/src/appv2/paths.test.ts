// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { APPV2_ROOT, formerV2Path, isV2Path, legacyAppSurface, routePath, shellPath, SIGN_IN, signInPath } from './paths';
import { isAccountPage, signerPolicy } from '../accounts/signer-pages';
import { safeReturnPath } from '../accounts/account-session';
import { isProductPage } from '../accounts/signer-pages';
import { pageOfPath } from '../workflow-runs/action-page';
import { editorPersistencePath } from '../domain/editor-persistence';
import { secondaryWorkspaceRoute } from '../domain/secondary-workspaces';
import { dashboardRoute } from '../lib/dashboard/routes';

describe('APPV2 paths', () => {
  // V2 official release: V2 is the application at /app, so the route and the product page it stands for are the same path.
  it('serves V2 at the product\'s own paths: a route is the page it stands for, and back', () => {
    expect(APPV2_ROOT).toBe('/app');
    for (const page of ['/app', '/app/workflows', '/app/dashboard/runs/run-1', '/app/dashboard?tab=history#top']) {
      expect(shellPath(page)).toBe(page);
      expect(routePath(page)).toBe(page);
    }
    expect(routePath(routePath('/app'))).toBe('/app');
  });
  it('never rewrites a path outside the product pages', () => {
    for (const path of ['/login', '/approve', '/application', '/app2', '/', '/account/sign-in-methods']) {
      expect(routePath(path)).toBe(path);
      expect(shellPath(path)).toBe(path);
    }
  });
  it('sends every address under the former /app/v2 to the same page under /app, and no lookalike', () => {
    for (const [former, page] of [['/app/v2', '/app'], ['/app/v2/workflows', '/app/workflows'], ['/app/v2/dashboard/runs/run-1', '/app/dashboard/runs/run-1'],
      ['/app/v2/credentials', '/app/credentials'], ['/app/v2/', '/app/']] as const) expect(formerV2Path(former), former).toBe(page);
    for (const path of ['/app', '/app/workflows', '/app/v2x', '/app/v', '/app/v20/x', '/application/v2', '/v2', '/login']) expect(formerV2Path(path), path).toBeNull();
    // The page it lands on is never itself a former address: one hop, no loop.
    for (const former of ['/app/v2', '/app/v2/agents']) expect(formerV2Path(formerV2Path(former)!)).toBeNull();
  });
  it('chooses the previous presentation only by the exact rollback value', () => {
    expect(legacyAppSurface({ FLOFI_APP_SURFACE: 'legacy' })).toBe(true);
    for (const value of [undefined, '', 'v2', 'LEGACY', 'legacy ', 'true', '1']) expect(legacyAppSurface({ FLOFI_APP_SURFACE: value }), String(value)).toBe(false);
  });
  // Route verification (owner decision 2): the existing path rules classify V2's routes as the product pages they are, unedited.
  it('is classified by the existing path rules as the product pages', () => {
    for (const route of ['/app', '/app/workflows', '/app/dashboard']) {
      expect(isProductPage(shellPath(route))).toBe(true);
      expect(pageOfPath(shellPath(route))).toBe('APP');
      expect(editorPersistencePath(shellPath(route))).toBe(true);
    }
  });
  it('resolves the same secondary and dashboard pages through the shell path', () => {
    expect(secondaryWorkspaceRoute(shellPath('/app/automations'))?.id).toBe('automations');
    expect(dashboardRoute(shellPath('/app/dashboard/runs/abc'))).toEqual({ runId: 'abc' });
  });
  // Sign-in is the existing `/login` page (its own policy, frame rules and Privy completer), chosen by where it returns to.
  it('signs in at the existing /login page, returning to the application at /app', () => {
    const url = new URL(SIGN_IN, 'http://localhost');
    expect(url.pathname).toBe('/login');
    expect(isAccountPage(url.pathname)).toBe(true); expect(signerPolicy(url.pathname)).toBe('login');
    expect(safeReturnPath(url.searchParams.get('returnTo'))).toBe('/app');
    for (const path of ['/app', '/app/credentials', '/app?x=1', '/app/dashboard#history']) expect(isV2Path(path)).toBe(true);
    for (const path of ['/application', '/app2', '/board', '/onboarding/wallets', '/approve', '/connections', '/mcp/approve']) expect(isV2Path(path)).toBe(false);
  });
  it('loads a sign-in link of an existing page as it is (its return is already the page), and touches no other link', () => {
    expect(signInPath('/login', '?returnTo=%2Fapp%2Fcredentials')).toBe('/login?returnTo=%2Fapp%2Fcredentials');
    expect(signInPath('/login', '')).toBe('/login?returnTo=%2Fapp');
    expect(signInPath('/login', '?reauth=1&returnTo=%2Fapp%2Fworkflows')).toBe('/login?reauth=1&returnTo=%2Fapp%2Fworkflows');
    expect(signInPath('/login', '?returnTo=%2Faccount%2Fsign-in-methods')).toBeNull();
    expect(signInPath('/login', '?returnTo=%2Fboard%3Fboard%3D1')).toBeNull();
    expect(signInPath('/account/sign-in-methods', '')).toBeNull();
  });
});

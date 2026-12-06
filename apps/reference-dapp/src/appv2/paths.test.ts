// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { isV2Path, routePath, shellPath, SIGN_IN, signInPath } from './paths';
import { isAccountPage, signerPolicy } from '../accounts/signer-pages';
import { safeReturnPath } from '../accounts/account-session';
import { isProductPage } from '../accounts/signer-pages';
import { pageOfPath } from '../workflow-runs/action-page';
import { editorPersistencePath } from '../domain/editor-persistence';
import { secondaryWorkspaceRoute } from '../domain/secondary-workspaces';
import { dashboardRoute } from '../lib/dashboard/routes';

describe('APPV2 paths', () => {
  it('maps every V2 route to the product page it stands for, and back', () => {
    for (const [route, page] of [['/app/v2', '/app'], ['/app/v2/workflows', '/app/workflows'], ['/app/v2/dashboard/runs/run-1', '/app/dashboard/runs/run-1']] as const) {
      expect(shellPath(route)).toBe(page);
      expect(routePath(page)).toBe(route);
    }
  });
  it('keeps queries and fragments, and is idempotent', () => {
    expect(routePath('/app/dashboard?tab=history#top')).toBe('/app/v2/dashboard?tab=history#top');
    expect(routePath('/app/v2/agents')).toBe('/app/v2/agents');
    expect(routePath(routePath('/app'))).toBe('/app/v2');
  });
  it('never rewrites a path outside the product pages', () => {
    for (const path of ['/login', '/approve', '/application', '/app2', '/', '/account/sign-in-methods']) {
      expect(routePath(path)).toBe(path);
      expect(shellPath(path)).toBe(path);
    }
    expect(shellPath('/app/v2x')).toBe('/app/v2x');
  });
  // Route verification (owner decision 2): the existing path rules already classify /app/v2 as the product pages they stand for, unedited.
  it('is classified by the existing path rules exactly like /app', () => {
    for (const route of ['/app/v2', '/app/v2/workflows', '/app/v2/dashboard']) {
      expect(isProductPage(route)).toBe(true);
      expect(pageOfPath(route)).toBe('APP');
      expect(editorPersistencePath(route)).toBe(true);
    }
  });
  it('resolves the same secondary and dashboard pages through the shell path', () => {
    expect(secondaryWorkspaceRoute(shellPath('/app/v2/automations'))?.id).toBe('automations');
    expect(dashboardRoute(shellPath('/app/v2/dashboard/runs/abc'))).toEqual({ runId: 'abc' });
    expect(secondaryWorkspaceRoute('/app/v2/automations')).toBeNull();
  });
  // Sign-in for V2 is the existing `/login` page (its own policy, frame rules and Privy completer), chosen by where it returns to.
  it('signs in at the existing /login page, returning to V2', () => {
    const url = new URL(SIGN_IN, 'http://localhost');
    expect(url.pathname).toBe('/login');
    expect(isAccountPage(url.pathname)).toBe(true); expect(signerPolicy(url.pathname)).toBe('login');
    expect(safeReturnPath(url.searchParams.get('returnTo'))).toBe('/app/v2');
    for (const path of ['/app/v2', '/app/v2/credentials', '/app/v2?x=1']) expect(isV2Path(path)).toBe(true);
    for (const path of ['/app', '/app/credentials', '/app/v2x', '/board', '/onboarding/wallets']) expect(isV2Path(path)).toBe(false);
  });
  it('returns a sign-in link of an existing page to that page\'s V2 route, and touches no other link', () => {
    expect(signInPath('/login', '?returnTo=%2Fapp%2Fcredentials')).toBe('/login?returnTo=%2Fapp%2Fv2%2Fcredentials');
    expect(signInPath('/login', '')).toBe('/login?returnTo=%2Fapp%2Fv2');
    expect(signInPath('/login', '?reauth=1&returnTo=%2Fapp%2Fworkflows')).toBe('/login?reauth=1&returnTo=%2Fapp%2Fv2%2Fworkflows');
    expect(signInPath('/login', '?returnTo=%2Fapp%2Fv2')).toBeNull();
    expect(signInPath('/login', '?returnTo=%2Faccount%2Fsign-in-methods')).toBeNull();
    expect(signInPath('/account/sign-in-methods', '')).toBeNull();
  });
});

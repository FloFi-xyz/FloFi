// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { speedInsightsRoute, speedInsightsUrl } from './speed-insights';

describe('P11: Speed Insights reports carry no query or fragment', () => {
  it('keeps origin and path only, so one-time secrets in a fragment or query never leave', () => {
    expect(speedInsightsUrl('https://flofi.xyz/approve#s3cr3t-handoff')).toBe('https://flofi.xyz/approve');
    expect(speedInsightsUrl('https://flofi.xyz/app/automations?pending=signatures&run=abc#t=xyz')).toBe('https://flofi.xyz/app/automations');
    expect(speedInsightsUrl('https://flofi.xyz/')).toBe('https://flofi.xyz/');
    expect(speedInsightsUrl('not a url')).toBeNull();
  });
  it('replaces an identifier in the path with its route pattern (a public card id is its only access control)', () => {
    expect(speedInsightsUrl('https://flofi.xyz/card/Ab3dEf9hIjKlMn')).toBe('https://flofi.xyz/card/[id]');
    expect(speedInsightsUrl('https://flofi.xyz/app/dashboard/runs/run_123?x=1#from-workflows')).toBe('https://flofi.xyz/app/dashboard/runs/[runId]');
    expect(speedInsightsUrl('https://flofi.xyz/docs/getting-started')).toBe('https://flofi.xyz/docs/[slug]');
    // The SDK's own route pattern is used for any other page; a route with a query or fragment is never trusted.
    expect(speedInsightsUrl('https://flofi.xyz/app/credentials', '/app/credentials')).toBe('https://flofi.xyz/app/credentials');
    expect(speedInsightsUrl('https://flofi.xyz/card/xyz', '/card/xyz')).toBe('https://flofi.xyz/card/[id]');
    expect(speedInsightsUrl('https://flofi.xyz/app', '/app?secret=1')).toBe('https://flofi.xyz/app');
  });
  it('runs on the public pages and the /app workspace, never on wallet, account, approval, connection or card entry pages', () => {
    for (const path of ['/', '/docs', '/app', '/app/dashboard', '/app/automations', '/app/credentials']) expect(speedInsightsRoute(path)).toBe(true);
    for (const path of ['/wallet', '/wallet/done', '/login', '/onboarding', '/onboarding/wallets/import/evm', '/account/sign-in-methods', '/approve', '/mcp/approve',
      '/connections', '/card-entry', null]) expect(speedInsightsRoute(path)).toBe(false);
  });
});

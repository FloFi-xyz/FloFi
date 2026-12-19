// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The product layout: every /app page renders the workspace for any visitor (BUILD-POST-LAUNCH-CLEANUP-001 retired the closed-beta gate that
 * sent people to /board). Account-specific operations keep their own authentication.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const h = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { path }); }),
  headers: new Headers(), cookies: vi.fn(), copilotConfiguredMode: vi.fn(() => 'replay'), workspace: vi.fn(() => null), pathname: '/app',
}));
vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('next/navigation', () => ({ redirect: h.redirect, usePathname: () => h.pathname }));
vi.mock('next/headers', () => ({ headers: async () => h.headers, cookies: async () => h.cookies() }));
vi.mock('../../server/engineering-ui', () => ({ engineeringUiAllowed: async () => false }));
vi.mock('../../server/conversation-scope', () => ({ currentConversationScope: async () => null, currentAccountBootstrap: async () => ({ conversationScope: null, accountPresence: null }) }));
vi.mock('../../server/network-scope', () => ({ networkScope: () => 'PUBLIC_MAINNET' }));
// BUILD-ADMIN-AI-PROVIDERS-001: the layout reads the configured mode through the provider module (an Anthropic-only live Copilot reads live).
vi.mock('../../server/copilot-providers', () => ({ copilotConfiguredMode: h.copilotConfiguredMode }));
vi.mock('../../learning/config', () => ({ learningConfig: () => ({ enabled: false }), sessionAdaptation: () => false }));
vi.mock('../../accounts/privy-server', () => ({ privyBrowserConfig: () => null }));
vi.mock('../../accounts/privy-client', () => ({ FloFiPrivyProvider: ({ children }: { children: unknown }) => children }));
vi.mock('../../components/product-workspace', () => ({ ProductWorkspace: () => { h.workspace(); return <div className="app-shell" data-surface="previous">workspace</div>; } }));
// V2 official release: every /app page is drawn by V2's workspace.
vi.mock('../../appv2/workspace', () => ({ AppV2Workspace: () => { h.workspace(); return <div className="app-shell" data-surface="v2">workspace</div>; } }));
import ProductLayout from './layout';

const layout = () => ProductLayout({ children: <p>page</p> }) as Promise<ReactElement>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  h.pathname = '/app';
  h.headers = new Headers({ 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' });
  h.cookies.mockReturnValue({ get: () => undefined });
});

describe('product layout', () => {
  it('renders the workspace for every visitor, signed in or not, with no beta gate or redirect to /board', async () => {
    for (const values of [{ 'sec-fetch-mode': 'navigate' }, { 'next-action': '7f001122' }, { 'sec-fetch-mode': 'cors' }, {}]) {
      h.headers = new Headers(values);
      const html = renderToStaticMarkup(await layout());
      expect(html).toContain('class="app-shell"');
      expect(html).toContain('<p>page</p>');
    }
    expect(h.redirect).not.toHaveBeenCalled();
  });
  // V2 official release (this replaces the V2 layout's own copy of this file: /app/v2 had a layout of its own; V2 is now drawn by this one).
  it('draws every /app page with V2 and the pages outside /app with the workspace they always had', async () => {
    for (const path of ['/app', '/app/workflows', '/app/automations', '/app/agents', '/app/dashboard', '/app/dashboard/runs/run-1', '/app/credentials', '/app/passkeys', '/app/privacy']) {
      h.pathname = path;
      const html = renderToStaticMarkup(await layout());
      expect(html, path).toContain('data-surface="v2"');
      expect(html, path).not.toContain('data-surface="previous"');
      expect(html, path).toContain('<p>page</p>');
    }
    for (const path of ['/approve', '/connections', '/mcp/approve', '/__engineering', '/application', '/app2']) {
      h.pathname = path;
      const html = renderToStaticMarkup(await layout());
      expect(html, path).toContain('data-surface="previous"');
      expect(html, path).not.toContain('data-surface="v2"');
      expect(html, path).toContain('<p>page</p>');
    }
  });
  it('rolled back (FLOFI_APP_SURFACE=legacy, the exact value only), draws every page with the previous workspace and nothing of V2', async () => {
    vi.stubEnv('FLOFI_APP_SURFACE', 'legacy');
    for (const path of ['/app', '/app/workflows', '/app/dashboard/runs/run-1', '/app/credentials', '/approve', '/connections']) {
      h.pathname = path;
      const html = renderToStaticMarkup(await layout());
      expect(html, path).toContain('data-surface="previous"');
      expect(html, path).not.toContain('data-surface="v2"');
      expect(html, path).toContain('<p>page</p>');
    }
    for (const value of ['', 'v2', 'LEGACY', 'true', 'legacy ']) {
      vi.stubEnv('FLOFI_APP_SURFACE', value);
      h.pathname = '/app';
      expect(renderToStaticMarkup(await layout()), JSON.stringify(value)).toContain('data-surface="v2"');
    }
  });
});

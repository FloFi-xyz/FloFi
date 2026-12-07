// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P0 hotfix (Flight transition): the product layout's gate. A refusal leaves for /board — an HTTP redirect for a document request, a full-page
 * hand-off for a Server Action re-render or a client-router fetch (never a client navigation that draws /board inside the product document) —
 * and a failure to check access shows "Try again", never /board. Neither renders the workspace or reads its data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const h = vi.hoisted(() => ({
  requireFlightProductAccess: vi.fn(), redirect: vi.fn((path: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { path }); }),
  headers: new Headers(), cookies: vi.fn(), copilotConfiguredMode: vi.fn(() => 'replay'), workspace: vi.fn(() => null), pathname: '/app',
}));
vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('next/navigation', () => ({ redirect: h.redirect, usePathname: () => h.pathname }));
vi.mock('next/headers', () => ({ headers: async () => h.headers, cookies: async () => h.cookies() }));
vi.mock('../../server/flight-access', () => ({ requireFlightProductAccess: h.requireFlightProductAccess }));
vi.mock('../../server/engineering-ui', () => ({ engineeringUiAllowed: async () => false }));
vi.mock('../../server/conversation-scope', () => ({ currentConversationScope: async () => null, currentAccountBootstrap: async () => ({ conversationScope: null, accountPresence: null }) }));
vi.mock('../../server/network-scope', () => ({ networkScope: () => 'PUBLIC_MAINNET' }));
// BUILD-ADMIN-AI-PROVIDERS-001: the layout reads the configured mode through the provider module (an Anthropic-only live Copilot reads live).
vi.mock('../../server/copilot-providers', () => ({ copilotConfiguredMode: h.copilotConfiguredMode }));
vi.mock('../../learning/config', () => ({ learningConfig: () => ({ enabled: false }), sessionAdaptation: () => false }));
vi.mock('../../accounts/privy-server', () => ({ privyBrowserConfig: () => null }));
vi.mock('../../accounts/privy-client', () => ({ FloFiPrivyProvider: ({ children }: { children: unknown }) => children }));
vi.mock('../../components/product-workspace', () => ({ ProductWorkspace: () => { h.workspace(); return <div className="app-shell" data-surface="previous">workspace</div>; } }));
// V2 official release: every /app page is drawn by V2's workspace; the gate around both presentations is this one layout's.
vi.mock('../../appv2/workspace', () => ({ AppV2Workspace: () => { h.workspace(); return <div className="app-shell" data-surface="v2">workspace</div>; } }));
import ProductLayout from './layout';
import { FlightGateScreen } from '../../components/flight/flight-transition';

const layout = () => ProductLayout({ children: <p>page</p> }) as Promise<ReactElement<{ response?: string }>>;
const refuse = (code: string) => h.requireFlightProductAccess.mockRejectedValue(new Error(code));
beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  h.pathname = '/app';
  h.headers = new Headers({ 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' });
  h.cookies.mockReturnValue({ get: () => undefined });
  h.requireFlightProductAccess.mockResolvedValue(null);
});

describe('product layout Flight gate', () => {
  it('renders the workspace for a request the gate lets in', async () => {
    const html = renderToStaticMarkup(await layout());
    expect(html).toContain('class="app-shell"');
    expect(html).toContain('<p>page</p>');
    expect(h.redirect).not.toHaveBeenCalled();
  });
  it('redirects a refused document request to /board, as before', async () => {
    for (const code of ['BETA_SIGN_IN_REQUIRED', 'BETA_ACCESS_DENIED', 'BETA_ACCESS_REVOKED', 'BETA_WALLET_NOT_LINKED', 'BETA_ACCESS_CLOSED']) {
      refuse(code);
      await expect(layout(), code).rejects.toMatchObject({ message: 'NEXT_REDIRECT', path: '/board' });
    }
    expect(h.workspace).not.toHaveBeenCalled();
    expect(h.cookies).not.toHaveBeenCalled();
  });
  it('hands a refused Server Action re-render or client-router fetch off to /board with a full navigation, never a redirect into this document', async () => {
    for (const values of [{ 'next-action': '7f001122', 'sec-fetch-mode': 'cors' }, { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }]) {
      h.headers = new Headers(values);
      refuse('BETA_WALLET_NOT_LINKED');
      const element = await layout();
      expect(element.type).toBe(FlightGateScreen);
      expect(element.props.response).toBe('HANDOFF');
      const html = renderToStaticMarkup(element);
      expect(html).toContain('Taking you to Flight FloFi…');
      expect(html).not.toMatch(/app-shell|<p>page<\/p>/);
    }
    expect(h.redirect).not.toHaveBeenCalled();
    expect(h.workspace).not.toHaveBeenCalled();
  });
  it('shows "We could not check your access" when the access store is unavailable, on every kind of request, and reads nothing else', async () => {
    for (const values of [{ 'sec-fetch-mode': 'navigate' }, { 'next-action': '7f001122' }, { 'sec-fetch-mode': 'cors' }, {}]) {
      for (const code of ['BETA_UNAVAILABLE', 'BETA_ACCESS_UNAVAILABLE', 'BETA_CONFIGURATION_INVALID']) {
        h.headers = new Headers(values);
        refuse(code);
        const element = await layout();
        expect(element.type).toBe(FlightGateScreen);
        expect(element.props.response).toBe('RETRY');
        const html = renderToStaticMarkup(element);
        expect(html).toContain('We could not check your access');
        expect(html).not.toMatch(/app-shell|<p>page<\/p>|Taking you to Flight FloFi/);
      }
    }
    expect(h.redirect).not.toHaveBeenCalled();
    expect(h.workspace).not.toHaveBeenCalled();
    expect(h.cookies).not.toHaveBeenCalled();
    expect(h.copilotConfiguredMode).not.toHaveBeenCalled();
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
  it('gates V2 and the previous presentation alike: a refusal renders neither', async () => {
    for (const legacy of [false, true]) {
      if (legacy) vi.stubEnv('FLOFI_APP_SURFACE', 'legacy');
      for (const path of ['/app', '/app/workflows', '/approve']) {
        h.pathname = path;
        refuse('BETA_ACCESS_DENIED');
        await expect(layout(), path).rejects.toMatchObject({ message: 'NEXT_REDIRECT', path: '/board' });
        h.headers = new Headers({ 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' });
        refuse('BETA_UNAVAILABLE');
        expect(renderToStaticMarkup(await layout()), path).not.toMatch(/data-surface|<p>page<\/p>/);
        h.headers = new Headers({ 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' });
      }
    }
    expect(h.workspace).not.toHaveBeenCalled();
  });
});

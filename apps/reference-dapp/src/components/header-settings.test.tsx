// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): the gear menu's own "Sign in" comes back to /approve, where this tab keeps the proposal; everywhere else it is as it was.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { HookHarness } from '../test-utils/hook-harness';

const f = vi.hoisted(() => ({ pathname: '/app' as string | null, presence: null as { accounts: boolean; signedIn: boolean } | null }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'id', useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() }));
vi.mock('next/navigation', () => ({ usePathname: () => f.pathname }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', setLanguage: () => undefined, t: (text: string) => text }) }));
vi.mock('../accounts/privy-context', () => ({ useAccountsOffered: () => true, useFloFiPrivy: () => null }));
vi.mock('../accounts/disconnect', () => ({ disconnectToLogin: vi.fn() }));
vi.mock('../app/learning-action', () => ({ learningAvailability: async () => 'OFF' }));
vi.mock('../state/product-bootstrap', () => ({ useProductBootstrap: () => ({ walletHint: [], copilotMode: null, learningTier: 'OFF' }) }));
vi.mock('../state/account-presence', () => ({ forgetAccountPresence: () => undefined, useAccountPresence: (enabled: boolean) => ({ presence: enabled ? f.presence : null, prefetch: () => undefined }) }));
vi.mock('../accounts/account-theme', () => ({ lightTheme: () => 'light', readTheme: () => 'light', selectTheme: () => undefined, subscribeTheme: () => () => undefined }));
const { HeaderSettings } = await import('./header-settings');

type Props = Record<string, unknown>;
const elements = (node: ReactNode): ReactElement<Props>[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement<Props>(node) ? [node, ...elements(node.props.children as ReactNode)] : [];
let host: HookHarness;
/** The account links of the opened menu on `pathname`. */
function links(pathname: string) {
  host.unmount(); host = new HookHarness(); f.pathname = pathname;
  const read = () => elements(host.render(() => HeaderSettings({ onDisconnect: () => undefined, disconnectDisabled: false })));
  (read().find(element => element.props.className === 'header-settings')!.props.onClick as () => void)();
  return read().filter(element => 'href' in element.props).map(element => [element.type === 'a' ? 'document' : 'client', element.props.href]);
}
beforeEach(() => { host = new HookHarness(); f.presence = { accounts: true, signedIn: false }; vi.stubGlobal('document', new EventTarget()); });
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

describe('Sign in under the gear', () => {
  it('returns to the proposal from /approve, and opens FloFi from every other page, always as a full page load', () => {
    expect(links('/approve')).toEqual([['document', '/login?returnTo=%2Fapprove']]);
    for (const pathname of ['/app', '/app/workflows', '/connections', '/approve/x', '/approved']) expect(links(pathname)).toEqual([['document', '/login']]);
  });
  it('is not there inside a chat, nor for a signed-in person', () => {
    expect(links('/mcp/approve')).toEqual([]);
    f.presence = { accounts: true, signedIn: true };
    expect(links('/approve')).toEqual([['client', '/app/credentials']]);
  });
});

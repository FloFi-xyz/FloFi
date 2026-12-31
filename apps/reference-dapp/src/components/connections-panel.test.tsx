// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09, P10): /connections offers a sign-in that comes back to it, beside the action that asks for a wallet, and explains a failed
 * proof in words. The server actions, the proof and the session's presence are doubles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { HookHarness } from '../test-utils/hook-harness';

const f = vi.hoisted(() => ({ language: 'EN' as 'EN' | 'PT', offered: true, presence: null as { accounts: boolean; signedIn: boolean } | null, proven: null as string | null, error: null as string | null,
  result: null as unknown, disconnect: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../i18n/locale', async original => {
  const actual = await original<typeof import('../i18n/locale')>();
  return { ...actual, useLocale: () => ({ language: f.language, t: (text: string, ...values: (string | number)[]) => actual.translate(f.language, text, ...values) }) };
});
vi.mock('../accounts/privy-context', () => ({ useAccountsOffered: () => f.offered, useFloFiPrivy: () => null }));
vi.mock('../state/product-bootstrap', () => ({ useProductBootstrap: () => ({ walletHint: [], copilotMode: null }) }));
vi.mock('../state/account-presence', () => ({ useAccountPresence: (enabled: boolean) => ({ presence: enabled ? f.presence : null, prefetch: () => undefined }) }));
vi.mock('../state/jupiter-store', () => ({ useOptionalJupiter: () => null }));
vi.mock('../state/build009-wallet-store', () => ({ useOptionalBuild009Wallet: () => null }));
vi.mock('../app/wallet-session-action', () => ({}));
vi.mock('./wallet-selector', () => ({ WalletSelectorProvider: ({ children }: { children: ReactNode }) => children, useWalletSelector: () => ({ choose: async () => null }) }));
vi.mock('./wallet-proof', async original => ({ ...await original<typeof import('./wallet-proof')>(), useWalletProof: () => ({ proven: f.proven, error: f.error, busy: false, connected: null, checking: false }) }));
vi.mock('./mcp-route-state', () => ({ McpRoutePage: ({ children }: { children: ReactNode }) => children, McpRouteState: () => null }));
vi.mock('../app/connections-action', () => ({ connectionsView: async () => f.result, disconnectApp: f.disconnect, linkProvenWallet: vi.fn(), revokeWalletLink: vi.fn(), withdrawApproval: vi.fn() }));
const { ConnectionsPanel } = await import('./connections-panel');
const { WalletProof } = await import('./wallet-proof');

type Props = Record<string, unknown>;
const elements = (node: ReactNode): ReactElement<Props>[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement<Props>(node) ? [node, ...elements(node.props.children as ReactNode)] : [];
const textOf = (node: ReactNode): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : '';
let host: HookHarness;
async function open() {
  host.unmount(); host = new HookHarness();
  const Content = (ConnectionsPanel() as ReactElement<{ children: ReactElement<Props> }>).props.children.type as () => ReactNode, read = () => elements(host.render(() => Content()));
  read(); for (let i = 0; i < 3; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const page = read();
  return { page, links: page.filter(element => element.type === 'a').map(link => link.props), alert: page.find(element => element.props.role === 'alert') };
}
beforeEach(() => {
  host = new HookHarness();
  Object.assign(f, { language: 'EN', offered: true, presence: { accounts: true, signedIn: false }, proven: null, error: null, result: { ok: true, value: { account: 'mcpacct_x', linkDays: 30, apps: [], links: [], proven: [], approvals: [] } } });
});
afterEach(() => { host.unmount(); });

describe('/connections with FloFi accounts', () => {
  it('offers one plain sign-in link that comes back here, right after the connect action, in English and Portuguese', async () => {
    for (const [language, words] of [['EN', 'Sign in to use your FloFi wallet'], ['PT', 'Entrar para usar sua carteira FloFi']] as const) {
      f.language = language;
      const { page, links } = await open();
      expect(links).toEqual([{ className: 'secondary', href: '/login?returnTo=%2Fconnections', children: words }]);
      expect(page.findIndex(element => element.type === 'a') - page.findIndex(element => element.type === WalletProof)).toBe(2);
    }
  });
  it('offers it only while a wallet is asked for and the server says nobody is signed in', async () => {
    f.proven = '0x' + '1'.repeat(40);
    expect((await open()).links).toEqual([]);
    f.proven = null;
    for (const presence of [{ accounts: true, signedIn: true }, { accounts: false, signedIn: false }, null]) { f.presence = presence; expect((await open()).links).toEqual([]); }
    f.presence = { accounts: true, signedIn: false }; f.offered = false;
    expect((await open()).links).toEqual([]);
  });
  it('explains a failed proof in words, FloFi Wallet\'s own where it gave a reason, never a raw code', async () => {
    for (const [error, en, pt] of [['FLOFI_WALLET_SIGN_IN_REQUIRED', 'Sign in to FloFi again in this browser to use your FloFi wallet. Nothing was signed.', 'Entre no FloFi de novo neste navegador para usar sua carteira FloFi. Nada foi assinado.'],
      ['WALLET_REQUEST_REJECTED', 'You declined the request in your wallet. Nothing was signed. Choose the button again when you are ready.', null]] as const) {
      f.error = error; f.language = 'EN';
      expect(textOf((await open()).alert)).toBe(en);
      f.language = 'PT';
      if (pt) expect(textOf((await open()).alert)).toBe(pt);
    }
    f.error = null;
    expect((await open()).alert).toBeUndefined();
  });
});
describe('the apps a person let in', () => {
  const app = { grantId: 'grant-1', client: 'Kuka bot', scopes: ['flofi.strategy', 'flofi.approval'], createdAt: '2026-12-30T12:00:00.000Z' }, value = { account: 'mcpacct_x', linkDays: 30, apps: [app], links: [], proven: [], approvals: [] };
  it('each is named with what it may do, and is ended here by the server, never by the page alone', async () => {
    for (const [language, name, may] of [['EN', 'Disconnect Kuka bot', 'plans and simulates, asks for your approval'], ['PT', 'Desconectar Kuka bot', 'planeja e simula, pede a sua aprovação']] as const) {
      f.language = language; f.result = { ok: true, value }; f.disconnect.mockReset().mockResolvedValue({ ok: true, value: { ...value, apps: [] } });
      const { page } = await open(), button = page.find(element => element.props['aria-label'] === name)!; expect(page.some(element => element.type === 'li' && textOf(element).includes(may))).toBe(true);
      (button.props.onClick as () => void)(); expect(f.disconnect.mock.calls).toEqual([['grant-1']]);
    }
    f.result = { ok: true, value: { ...value, apps: [] } }; f.language = 'EN'; expect((await open()).page.map(textOf)).toContain('No app is connected now.');
  });
});

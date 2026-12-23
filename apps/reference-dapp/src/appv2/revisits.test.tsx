// SPDX-License-Identifier: AGPL-3.0-only
/**
 * MASTER-003 P13: a page visited again draws what it last showed for exactly the same session and wallet while every read runs again, instead of its loading
 * state on each visit. Another account or wallet, a wallet proof and an execution that settled start from nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { HookHarness } from '../test-utils/hook-harness';
import { ProductBootstrapProvider } from '../state/product-bootstrap';
import { forgetPages, keepPage, PAGE_KEPT_MS, recallPage } from '../state/page-memory';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';

const f = vi.hoisted(() => ({ privy: { ready: true, userId: 'did:a' as string | null }, assistants: vi.fn(), connections: vi.fn(), withdraw: vi.fn(), positions: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../app/connections-action', () => ({ assistantConnections: f.assistants, connectionsView: f.connections, withdrawApproval: f.withdraw }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => f.privy, currentFloFiPrivy: () => f.privy }));
vi.mock('../app/portfolio-action', () => ({ walletPortfolio: vi.fn() }));
vi.mock('../state/jupiter-store', () => ({ useJupiter: vi.fn() }));
vi.mock('../components/dashboard/defi-positions', () => ({ PositionResults: () => null, read: (...args: unknown[]) => f.positions(...args) }));
const { AgentsPage } = await import('./agents');
const { PortfolioPage, usePositions } = await import('./portfolio');
const { revalidatePortfolio, useSharedPortfolio } = await import('./portfolio-store');

let host: HookHarness;
/** One window for the whole file, as in a tab: the page memory listens to it once. */
const browser = new EventTarget();
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const wallet = (address: string) => ({ namespace: 'eip155' as const, address });
const a = '0x' + 'a'.repeat(40), b = '0x' + 'b'.repeat(40);
const scan = (id: string) => [{ protocol: 'Aave V3', network: 'Base', chain: 'eip155:8453', status: 'COMPLETE', observedAt: null, provenance: 'PUBLIC_MAINNET', positions: [{ id }] }];
beforeEach(() => {
  host = new HookHarness(); f.privy = { ready: true, userId: 'did:a' };
  vi.stubGlobal('window', browser); vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' })); vi.stubGlobal('navigator', { onLine: true });
  forgetPages(); vi.clearAllMocks();
  f.assistants.mockResolvedValue({ ok: true, value: { endpoint: 'https://flofi.xyz/api/mcp', connected: ['Claude'] } });
  f.connections.mockResolvedValue({ ok: true, value: { links: [], approvals: [] } });
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

describe('Agents, visited again', () => {
  function Tree({ use }: { use: (value: unknown) => void }) { use(AgentsPage({ label: 'Agents' })); return null; }
  const press = (value: unknown, label: string): void => {
    const all = (node: unknown): { type: unknown; props: Record<string, unknown> }[] => Array.isArray(node) ? node.flatMap(all) : node && typeof node === 'object' && 'props' in node
      ? [node as { type: unknown; props: Record<string, unknown> }, ...all((node as { props: { children?: unknown } }).props.children)] : [];
    const button = all(value).find(node => node.type === 'button' && node.props.children === label); expect(button?.props.disabled).toBe(false); (button!.props.onClick as () => void)();
  };
  const visit = (scope = 'scope-a') => { host.unmount(); host = new HookHarness();
    const page = () => host.render(() => renderToStaticMarkup(<ProductBootstrapProvider value={{ walletHint: [], copilotMode: null, conversationScope: scope }}><AgentsPage label="Agents"/></ProductBootstrapProvider>));
    /** The page's own elements, for a press. */
    const tree = () => { let value: unknown; host.render(() => renderToStaticMarkup(<ProductBootstrapProvider value={{ walletHint: [], copilotMode: null, conversationScope: scope }}><Tree use={v => { value = v; }}/></ProductBootstrapProvider>)); return value; };
    return { page, tree, first: page() }; };
  it('draws the connections it last read, reads both again, and shows the new answer', async () => {
    f.connections.mockResolvedValue({ ok: true, value: { links: [], approvals: [request('My agent')] } });
    const opened = visit(); expect(opened.first).toContain('Checking your assistant connection…'); await flush(); expect(opened.page()).toContain('Agent connected');
    f.assistants.mockResolvedValue({ ok: true, value: { endpoint: 'https://flofi.xyz/api/mcp', connected: [] } });
    const back = visit(); expect(back.first).not.toContain('Checking your assistant connection…'); expect(back.first).toContain('Agent connected');
    expect(f.assistants).toHaveBeenCalledTimes(2); expect(f.connections).toHaveBeenCalledTimes(2);
    await flush(); expect(back.page()).not.toContain('Agent connected');
  });
  it('remembers that this deployment offers no agent connections, never a read that failed', async () => {
    f.assistants.mockResolvedValue({ ok: false, code: 'MCP_OAUTH_NOT_ENABLED' }); f.connections.mockResolvedValue({ ok: false, code: 'MCP_OAUTH_NOT_ENABLED' });
    let opened = visit(); await flush(); opened.page(); const back = visit().first;
    expect(back).toContain('Agent connections are not enabled on this deployment.'); expect(back).not.toContain('Checking your assistant connection…');
    forgetPages(); f.assistants.mockResolvedValue({ ok: false, code: 'CONNECTIONS_FAILED' }); f.connections.mockResolvedValue({ ok: false, code: 'CONNECTIONS_FAILED' });
    opened = visit(); await flush(); expect(opened.page()).toContain('Connections are unavailable right now.'); expect(visit().first).toContain('Checking your assistant connection…');
  });
  it('shows nothing of one account to another, nor while the session is not known', async () => {
    const opened = visit(); await flush(); opened.page();
    expect(visit('scope-b').first).not.toContain('Agent connected');
    f.privy = { ready: true, userId: 'did:b' }; expect(visit().first).not.toContain('Agent connected');
    f.privy = { ready: false, userId: null }; expect(visit().first).not.toContain('Agent connected');
  });
  it('an account that changes while the page is open drops what was read, and never files it under the new account', async () => {
    const opened = visit(); await flush(); opened.page();
    f.privy = { ready: true, userId: 'did:b' }; opened.page();
    expect(visit().first).not.toContain('Agent connected');
    f.privy = { ready: true, userId: 'did:a' }; expect(visit().first).not.toContain('Agent connected');
  });
  it('after another account signs in, nothing of the previous one stays on screen: both are read again, and a late answer of its read is ignored', async () => {
    let late!: (value: unknown) => void; f.assistants.mockReturnValue(new Promise(resolve => { late = resolve; }));
    const opened = visit(); await flush();
    f.connections.mockResolvedValue({ ok: true, value: { links: [], approvals: [request('Agent of b')] } }); f.assistants.mockReturnValue(new Promise(() => undefined));
    f.privy = { ready: true, userId: 'did:b' }; expect(opened.page()).toContain('Checking your assistant connection…'); expect(f.connections).toHaveBeenCalledTimes(2);
    late({ ok: true, value: { endpoint: 'https://flofi.xyz/api/mcp', connected: ['Claude'] } }); await flush();
    const shown = opened.page(); expect(shown).not.toContain('Agent connected'); expect(shown).toContain('Agent of b');
  });
  const request = (client: string) => ({ approvalId: 'a1', client, status: 'PENDING', fundsClass: 'REAL_FUNDS', networkEnvironment: 'MAINNET', createdAt: '2026-12-01T10:00:00.000Z', statusShared: false });
  const withdraw = (html: string) => /<button[^>]*>Withdraw request<\/button>/.exec(html)?.[0] ?? null;
  it('a request it remembers is withdrawn only after this visit read the requests again', async () => {
    f.connections.mockResolvedValue({ ok: true, value: { links: [], approvals: [request('My agent')] } });
    const opened = visit(); await flush(); expect(withdraw(opened.page())).not.toContain('disabled');
    const back = visit(); expect(withdraw(back.first)).toContain('disabled'); await flush(); expect(withdraw(back.page())).not.toContain('disabled');
  });
  it('says that nothing is waiting or connected only once this visit read it: until then it checks, and what it found last is being read again', async () => {
    f.assistants.mockResolvedValue({ ok: true, value: { endpoint: 'https://flofi.xyz/api/mcp', connected: [] } });
    const opened = visit(); await flush(); let shown = opened.page(); expect(shown).toContain('No request is waiting.'); expect(shown).toContain('No agent connected yet.');
    f.assistants.mockResolvedValue({ ok: true, value: { endpoint: 'https://flofi.xyz/api/mcp', connected: ['Claude'] } }); f.connections.mockResolvedValue({ ok: true, value: { links: [], approvals: [request('My agent')] } });
    const back = visit(); expect(back.first).not.toContain('No request is waiting.'); expect(back.first).not.toContain('No agent connected yet.'); expect(back.first.split('Checking your assistant connection…')).toHaveLength(3);
    await flush(); shown = back.page(); expect(shown).toContain('Agent connected'); expect(shown).toContain('Requested by My agent'); expect(shown).not.toContain('Refreshing…');
    const again = visit(); expect(again.first).toContain('Agent connected'); expect(again.first).toContain('Requested by My agent'); expect(again.first.split('Refreshing…')).toHaveLength(2);
    await flush(); expect(again.page()).not.toContain('Refreshing…');
  });
  it('the connections answering first never say that no agent is connected: that is the other read’s answer', async () => {
    f.assistants.mockReturnValue(new Promise(() => undefined));
    const opened = visit(); await flush(); const shown = opened.page(); expect(shown).toContain('No request is waiting.'); expect(shown).not.toContain('No agent connected yet.');
  });
  it('a request being withdrawn when the person leaves is not remembered as it was', async () => {
    f.connections.mockResolvedValue({ ok: true, value: { links: [], approvals: [request('My agent')] } }); f.withdraw.mockReturnValue(new Promise(() => undefined));
    const opened = visit(); await flush(); opened.page(); expect(recallPage('agents', JSON.stringify(['scope-a', 'did:a']))).not.toBeNull();
    press(opened.tree(), 'Withdraw request'); expect(visit().first).not.toContain('Requested by My agent');
  });
  it('keeps nothing once its reads are refused, and drawing the last read again never makes it newer', async () => {
    const opened = visit(); await flush(); opened.page();
    f.assistants.mockResolvedValue({ ok: false, code: 'CONNECTIONS_FAILED' }); f.connections.mockRejectedValue(new Error('offline'));
    const refused = visit(); expect(refused.first).toContain('Agent connected'); await flush(); expect(refused.page()).not.toContain('Agent connected'); expect(visit().first).not.toContain('Agent connected');
    f.assistants.mockResolvedValue({ ok: true, value: { endpoint: 'https://flofi.xyz/api/mcp', connected: ['Claude'] } }); f.connections.mockResolvedValue({ ok: true, value: { links: [], approvals: [] } });
    const again = visit(); await flush(); again.page();
    const start = Date.now(), clock = vi.spyOn(Date, 'now'); f.assistants.mockReturnValue(new Promise(() => undefined)); f.connections.mockReturnValue(new Promise(() => undefined));
    try {
      clock.mockReturnValue(start + PAGE_KEPT_MS - 1_000); expect(visit().first).toContain('Agent connected');
      clock.mockReturnValue(start + PAGE_KEPT_MS + 1_000); expect(visit().first).not.toContain('Agent connected');
    } finally { clock.mockRestore(); }
  });
});

describe('DeFi positions, scanned again', () => {
  type Positions = ReturnType<typeof usePositions>;
  const visit = (evm: string | null = a, scope = 'scope-a') => { host.unmount(); host = new HookHarness();
    const read = () => { let value!: Positions; host.render(() => renderToStaticMarkup(<ProductBootstrapProvider value={{ walletHint: [], copilotMode: null, conversationScope: scope }}><Probe use={v => { value = v; }} evm={evm}/></ProductBootstrapProvider>)); return value; };
    return { read, first: read() }; };
  function Probe({ use, evm }: { use: (value: Positions) => void; evm: string | null }) { use(usePositions(evm, null, null)); return null; }
  const answers = (id: string) => f.positions.mockImplementation(async (_: AbortSignal, of?: { address: string }) => of ? scan(`${id}:${of.address}`) : [wallet(a), wallet(b)]);
  const idOf = (value: Positions) => (value.scans?.[0]?.positions[0] as { id?: string } | undefined)?.id ?? null;
  const settle = async (read: () => Positions) => { for (let i = 0; i < 3; i++) { await flush(); read(); } return read(); };
  it('keeps the wallet’s last scan on the next visit and on Refresh while it is scanned again, then shows the new one', async () => {
    answers('first'); const opened = visit(); expect(opened.first).toMatchObject({ scans: null, loading: true });
    expect(idOf(await settle(opened.read))).toBe(`first:${a}`);
    answers('second'); const back = visit(); expect(back.first).toMatchObject({ loading: true, selected: wallet(a) }); expect(idOf(back.first)).toBe(`first:${a}`);
    const again = await settle(back.read); expect(idOf(again)).toBe(`second:${a}`); expect(again.loading).toBe(false);
    answers('third'); again.refresh(); const during = back.read(); expect(during.loading).toBe(true); expect(idOf(during)).toBe(`second:${a}`);
    expect(idOf(await settle(back.read))).toBe(`third:${a}`);
  });
  it('starts from nothing for another wallet or account, after a wallet proof, after an execution settled and once the scan is old', async () => {
    answers('kept'); const remember = async () => { forgetPages(); await settle(visit().read); };
    await remember(); expect(idOf(visit(b).first)).toBeNull();
    await remember(); expect(idOf(visit(a, 'scope-b').first)).toBeNull();
    await remember(); browser.dispatchEvent(new CustomEvent(WALLET_PROOF_CHANGED, { detail: { namespace: 'eip155' } })); expect(idOf(visit().first)).toBeNull();
    await remember(); host.unmount(); revalidatePortfolio(); expect(idOf(visit().first)).toBeNull();
    await remember(); const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + PAGE_KEPT_MS + 1); try { expect(idOf(visit().first)).toBeNull(); } finally { clock.mockRestore(); }
    await remember(); expect(idOf(visit().first)).toBe(`kept:${a}`);
  });
  // The bootstrap's scope is the document's: a sign-in or a sign-out in another tab changes only the Privy user this page sees.
  it('another FloFi account in this page draws nothing the previous one read, nor does a sign-out or a session not known yet', async () => {
    answers('kept'); const pending = () => f.positions.mockImplementation(() => new Promise(() => undefined));
    for (const next of [{ ready: true, userId: 'did:b' }, { ready: true, userId: null }, { ready: false, userId: null }]) {
      f.privy = { ready: true, userId: 'did:a' }; answers('kept'); forgetPages(); await settle(visit().read); expect(idOf(visit().first)).toBe(`kept:${a}`);
      f.privy = next; pending(); expect(visit().first).toMatchObject({ wallets: null, scans: null, loading: true });
    }
    // Privy has not said so here yet: coming back to this tab is enough.
    f.privy = { ready: true, userId: 'did:a' }; answers('kept'); await settle(visit().read); host.unmount(); browser.dispatchEvent(new Event('focus')); pending();
    expect(visit().first).toMatchObject({ wallets: null, scans: null, loading: true });
  });
  it('an account that changes while the page is open drops the wallets and positions read for the previous one, and never files them under the new one', async () => {
    answers('of a'); const open = visit(); expect(idOf(await settle(open.read))).toBe(`of a:${a}`);
    f.privy = { ready: true, userId: 'did:b' }; f.positions.mockImplementation(() => new Promise(() => undefined));
    expect(open.read()).toMatchObject({ wallets: null, scans: null, loading: true }); expect(visit().first).toMatchObject({ wallets: null, scans: null });
    answers('of b'); expect(idOf(await settle(visit().read))).toBe(`of b:${a}`); f.privy = { ready: true, userId: 'did:a' }; expect(idOf(visit().first)).toBeNull();
  });
  it('Privy restoring the session the page was opened with starts no second scan, and only then is the scan kept', async () => {
    f.privy = { ready: false, userId: null }; answers('once'); const open = visit(); expect(idOf(await settle(open.read))).toBe(`once:${a}`); const asked = f.positions.mock.calls.length;
    expect(visit().first.scans).toBeNull(); host.unmount(); f.positions.mockClear();
    f.privy = { ready: false, userId: null }; const again = visit(); await settle(again.read); f.privy = { ready: true, userId: 'did:a' }; expect(idOf(await settle(again.read))).toBe(`once:${a}`);
    expect(f.positions).toHaveBeenCalledTimes(asked); expect(idOf(visit().first)).toBe(`once:${a}`);
  });
  it('an execution that settles while the page is open discards the scan it may have changed', async () => {
    answers('before'); const open = visit(); expect(idOf(await settle(open.read))).toBe(`before:${a}`);
    answers('after'); revalidatePortfolio(); expect(open.read()).toMatchObject({ scans: null, loading: true });
    expect(idOf(await settle(open.read))).toBe(`after:${a}`);
  });
  it('says that what it shows is being read again, in a button that keeps the room of its longest word beside the wallet selector', async () => {
    f.positions.mockImplementation(async (_: AbortSignal, of?: { address: string }) => of ? [{ ...scan('')[0], positions: [{ id: 'p1', type: 'SUPPLY', assets: [] }] }] : [wallet(a), wallet(b)]);
    const overview = { loading: false, restoring: false, needs: null, needsCount: 0, moreNeeds: false, current: null, executed: null, executedOne: false } as unknown as Parameters<typeof PortfolioPage>[0]['overview'];
    const open = () => { host.unmount(); host = new HookHarness(); return () => host.render(() => renderToStaticMarkup(<ProductBootstrapProvider value={{ walletHint: [], copilotMode: null, conversationScope: 'scope-a' }}>
      <PortfolioPage label="Portfolio" overview={overview} wallet={{ evm: a, solana: null } as unknown as Parameters<typeof PortfolioPage>[0]['wallet']}/></ProductBootstrapProvider>)); };
    const button = (html: string) => /<button([^>]*)><span>(Refresh|Refreshing…)<\/span><span aria-hidden="true">Refreshing…<\/span><\/button>/.exec(html);
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
    let page = open(); expect(page()).toContain('Checking wallets for DeFi positions…'); for (let i = 0; i < 3; i++) { await flush(); page(); }
    expect(button(page())?.[2]).toBe('Refresh'); expect(button(page())?.[1]).not.toContain('disabled');
    page = open(); const again = page(); expect(again).toContain('Aave V3'); expect(again).not.toContain('DeFi positions…'); expect(button(again)?.[2]).toBe('Refreshing…'); expect(button(again)?.[1]).toContain('disabled');
  });
  it('says that nothing was found only from a finished scan, never from the last visit or while it is scanned again', async () => {
    f.positions.mockImplementation(async (_: AbortSignal, of?: { address: string }) => of ? [{ ...scan('')[0], positions: [] }] : [wallet(a)]);
    const opened = visit(), found = await settle(opened.read); expect(found.loading).toBe(false); expect(found.scans?.[0]?.positions).toEqual([]);
    expect(visit().first).toMatchObject({ scans: null, loading: true });
    const back = visit(), done = await settle(back.read); done.refresh(); expect(back.read()).toMatchObject({ scans: null, loading: true });
  });
});

it('the last wallet disconnected drops everything the pages kept; one wallet leaving another connected does not', () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
  function Card({ evm, solana }: { evm: string | null; solana: string | null }) { useSharedPortfolio(evm, solana); return null; }
  const card = (evm: string | null, solana: string | null) => host.render(() => renderToStaticMarkup(<Card evm={evm} solana={solana}/>));
  card(a, 'Sol'); keepPage('positions', 'w', 'scan'); keepPage('automations', 'w', 'rules'); card(null, 'Sol');
  expect(recallPage('positions', 'w')).toBe('scan'); card(null, null);
  expect(recallPage('positions', 'w')).toBeNull(); expect(recallPage('automations', 'w')).toBeNull();
});

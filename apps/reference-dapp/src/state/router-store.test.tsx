// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (final wallet-execution review): the Router store's simulation that FloFi starts by itself — a
 * single card falling back to its own flow after its Review — is non-interactive. It never opens the wallet selector (`wallet.connect()`) and
 * never asks for the EIP-4361 sign-in (`personal_sign`): without a connected wallet or a FloFi session it ends with the store's existing inline
 * error. The owner's own Simulate click asks for both exactly as before. Every server action and the wallet are doubles (no network).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { createRouterNode } from '../domain/router-authoring';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const OWNER = '0x' + 'ab'.repeat(20);
const f = vi.hoisted(() => ({
  /** `wallet.session()`: the connected account, or none. */
  connected: null as { account: string; chainId: string } | null,
  /** What the wallet selector returns when it is opened. */
  selected: null as { account: string; chainId: string } | null,
  /** FloFi's HttpOnly wallet session (`walletSessionStatus`), or none. */
  floFiSession: null as { account: string; expiresAt: string } | null,
  nodes: [] as SemanticWorkflow['nodes'],
  /** What a simulation answers, and the saved run's read while it is still on its way. */ simulated: null as object | null, reading: null as Promise<void> | null, saved: null as string | null,
  status: null as { owner: string; review: { intent: { sourceChain: string; destinationChain: string } } } | null,
  /** The page's opening read of that session, while it is still on its way. */
  opening: null as Promise<{ account: string; expiresAt: string } | null> | null,
  calls: { connect: 0, challenge: 0, signIn: 0, simulate: 0, personalSign: 0 }, signOuts: 0,
  /** The wallet read now only stands in for the remembered one, which has not announced itself. */ standIn: false, provider: null as { name: string } | null,
}));
vi.mock('../wallet/evm-discovery', () => ({ standInEvmProvider: () => f.standIn }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (text: string) => text }) }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ runtimeWorkflow: { schemaVersion: '1.0.0', workflowId: 'wf-router', revision: 1, nodes: f.nodes, resourceEdges: [] } }) }));
vi.mock('./settlement-sync', () => ({ useSettlementSync: () => undefined }));
vi.mock('./wallet-request-lifecycle', () => ({ watchWalletResponse: vi.fn(), walletResultStorage: () => null, rememberWalletReport: vi.fn(), forgetWalletReport: vi.fn(),
  readWalletReports: () => [], walletReportRecorded: () => false }));
vi.mock('./build009-wallet-store', () => ({
  useBuild009Wallet: () => ({ account: f.connected?.account ?? null, chainId: f.connected?.chainId ?? null, provider: f.provider, session: async () => f.connected,
    connect: async () => { f.calls.connect++; return f.selected; }, switchTo: async () => undefined }),
  injected: () => ({ request: async ({ method }: { method: string }) => { if (method === 'personal_sign') { f.calls.personalSign++; return '0x' + '11'.repeat(65); } throw new Error('DENIED'); } }),
}));
vi.mock('../app/wallet-session-action', () => ({
  walletSessionStatus: async () => f.opening ? await f.opening : f.floFiSession,
  walletSignInChallenge: async () => { f.calls.challenge++; return { ok: true, value: { message: 'FloFi sign-in' } }; },
  walletSignIn: async (account: string) => { f.calls.signIn++; return { ok: true, value: { account, expiresAt: '2999-01-01T00:00:00.000Z' } }; },
  walletSignOut: async () => { f.signOuts++; },
}));
vi.mock('../app/router-action', () => {
  const refused = async () => ({ ok: false, code: 'ROUTER_TEST_DOUBLE' });
  return { crossChainRouterMode: async () => 'off', crossChainRouterModes: async (networks: readonly string[]) => Object.fromEntries(networks.map(network => [network, 'off'])), routerInfo: refused, routerRuns: async () => ({ ok: true, value: [] }),
    routerStatus: async () => { await f.reading; return f.status ? { ok: true, value: f.status } : refused(); }, routerBegin: refused,
    routerHandoff: refused, routerInvalidate: refused, routerObserve: refused, routerRefresh: refused, routerReport: refused, routerReview: refused, routerWalletFailure: refused,
    routerSimulate: async () => { f.calls.simulate++; return f.simulated ? { ok: true, value: f.simulated } : { ok: false, code: 'ROUTER_SIMULATION_DOUBLE' }; } };
});
const { RouterProvider, useRouter } = await import('./router-store'), { resetSessionsForTests } = await import('./session-status');

let host: HookHarness, store: ReturnType<typeof useRouter>;
function Probe() { store = useRouter(); return null; }
const read = () => host.render(() => renderToStaticMarkup(<RouterProvider><Probe/></RouterProvider>));
async function settle(rounds = 10) { for (let i = 0; i < rounds; i++) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } }
async function act(action: () => Promise<void>) { await action(); await settle(); }

beforeEach(() => {
  host = new HookHarness();
  f.connected = null; f.selected = null; f.floFiSession = null; f.calls = { connect: 0, challenge: 0, signIn: 0, simulate: 0, personalSign: 0 };
  f.nodes = [createRouterNode('bridge', { source: 'Base', destination: 'Arbitrum', token: 'USDC', amount: '1', recipient: '', slippage: '100', routing: 'AUTO' })];
  f.status = null; f.simulated = null; f.reading = null; f.saved = null; f.opening = null; f.signOuts = 0;
  f.standIn = false; f.provider = null; resetSessionsForTests();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: { getItem: () => f.saved, setItem: () => undefined } }));
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

describe('BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the Router store simulation FloFi starts by itself never prompts', () => {
  it('no connected wallet: the non-interactive simulation never opens the wallet selector; the owner\'s own click does', async () => {
    read(); await settle();
    await act(() => store.simulate({ interactive: false }));
    expect(store.error).toBe('ROUTER_WALLET_REQUIRED');
    expect(f.calls).toEqual({ connect: 0, challenge: 0, signIn: 0, simulate: 0, personalSign: 0 });
    await act(() => store.simulate());
    expect(f.calls.connect).toBe(1);
    expect(store.error).toBe('ROUTER_WALLET_REQUIRED');
  });

  it('a connected wallet without a FloFi session: never asked to sign in automatically; the owner\'s own click signs in once, then simulates', async () => {
    f.connected = { account: OWNER, chainId: '0x2105' };
    read(); await settle();
    await act(() => store.simulate({ interactive: false }));
    expect(store.error).toBe('WALLET_SESSION_REQUIRED');
    expect(f.calls).toEqual({ connect: 0, challenge: 0, signIn: 0, simulate: 0, personalSign: 0 });
    await act(() => store.simulate());
    expect(f.calls).toMatchObject({ connect: 0, challenge: 1, personalSign: 1, signIn: 1, simulate: 1 });
  });

  it('a connected wallet with this account\'s FloFi session: the non-interactive simulation adopts it and simulates read-only, with no prompt', async () => {
    f.connected = { account: OWNER, chainId: '0x2105' };
    read(); await settle();
    f.floFiSession = { account: OWNER, expiresAt: '2999-01-01T00:00:00.000Z' };
    await act(() => store.simulate({ interactive: false }));
    expect(f.calls).toEqual({ connect: 0, challenge: 0, signIn: 0, simulate: 1, personalSign: 0 });
    expect(store.error).toBe('ROUTER_SIMULATION_DOUBLE');
  });
});

describe('BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P06): a session is signed again only when there is none', () => {
  const unreadable = () => { const failed = Promise.reject(new Error('offline')); failed.catch(() => undefined); return failed; };
  const longer = () => new Promise(resolve => setTimeout(resolve, 450));
  it('a session that cannot be read right now is no reason to ask for a signature', async () => {
    f.connected = { account: OWNER, chainId: '0x2105' }; read(); await settle();
    f.opening = unreadable();
    await act(() => store.simulate());
    expect(f.calls).toEqual({ connect: 0, challenge: 0, signIn: 0, simulate: 0, personalSign: 0 }); expect(store.error).toBe('WALLET_SESSION_UNREADABLE');
  });
  it('one failed read is made again, and the session it finds is used', async () => {
    f.connected = { account: OWNER, chainId: '0x2105' }; read(); await settle();
    f.floFiSession = { account: OWNER, expiresAt: '2999-01-01T00:00:00.000Z' }; f.opening = unreadable();
    const simulated = store.simulate(); setTimeout(() => { f.opening = null; }, 100);
    await longer(); await act(() => simulated);
    expect(f.calls).toMatchObject({ personalSign: 0, simulate: 1 });
  });
  it('a session past its end is asked for again, once', async () => {
    f.connected = { account: OWNER, chainId: '0x2105' }; f.floFiSession = { account: OWNER, expiresAt: '2020-01-01T00:00:00.000Z' }; read(); await settle();
    f.floFiSession = null;
    await act(() => store.simulate());
    expect(f.calls).toMatchObject({ personalSign: 1, signIn: 1, simulate: 1 });
  });
});

describe('MASTER-003 P13: the opening read of the session runs beside a sign-in, no longer before it', () => {
  it('an answer from before the sign-in, late, neither ends the session it opened nor replaces it', async () => {
    const earlier = { account: '0x' + 'cd'.repeat(20), expiresAt: '2999-01-01T00:00:00.000Z' };
    let answer!: (value: typeof earlier) => void;
    f.connected = { account: OWNER, chainId: '0x2105' }; f.opening = new Promise(resolve => { answer = resolve; });
    read(); await settle();
    f.opening = null;
    await act(() => store.signIn());
    expect(store.session?.account).toBe(OWNER); expect(f.calls.signIn).toBe(1);
    answer(earlier); await settle();
    expect(store.session?.account).toBe(OWNER); expect(f.signOuts).toBe(0); expect(store.notice).toBeNull();
  });
});

describe('FLOFI-PRODUCT-FIX-013 P01: a valid session outlives another extension that answers first', () => {
  const OTHER = '0x' + 'cd'.repeat(20), signedIn = { account: OWNER, expiresAt: '2999-01-01T00:00:00.000Z' };
  it('waits for the remembered wallet, unused, and is resumed when it answers, without a signature', async () => {
    f.floFiSession = signedIn; f.connected = { account: OTHER, chainId: '0x1' }; f.standIn = true;
    read(); await settle();
    expect(store.session).toBeNull(); expect(f.signOuts).toBe(0); expect(store.notice).toBeNull();
    f.connected = { account: OWNER, chainId: '0x2105' }; f.standIn = false; read(); await settle();
    expect(store.session?.account).toBe(OWNER); expect(f.signOuts).toBe(0); expect(f.calls).toMatchObject({ challenge: 0, personalSign: 0, signIn: 0 });
  });
  it('stops being used when the other extension appears after it was restored, and is not ended', async () => {
    f.floFiSession = signedIn; read(); await settle(); expect(store.session?.account).toBe(OWNER);
    f.connected = { account: OTHER, chainId: '0x1' }; f.standIn = true; read(); await settle();
    expect(store.session).toBeNull(); expect(f.signOuts).toBe(0);
  });
  it('ends as before when the person\'s own wallet shows another account: at once, after waiting, and after it was in use', async () => {
    f.floFiSession = signedIn; f.connected = { account: OTHER, chainId: '0x1' }; read(); await settle();
    expect(f.signOuts).toBe(1); expect(store.session).toBeNull(); expect(store.notice).toBe('ROUTER_WALLET_ACCOUNT_CHANGED');
    host.unmount(); host = new HookHarness(); f.standIn = true; read(); await settle(); expect(f.signOuts).toBe(1);
    f.standIn = false; f.connected = { account: '0x' + 'ef'.repeat(20), chainId: '0x1' }; read(); await settle(); expect(f.signOuts).toBe(2);
    host.unmount(); host = new HookHarness(); f.connected = { account: OWNER, chainId: '0x1' }; read(); await settle(); expect(store.session?.account).toBe(OWNER);
    f.standIn = true; f.connected = { account: OTHER, chainId: '0x1' }; read(); await settle(); expect(f.signOuts).toBe(3); expect(store.session).toBeNull();
  });
  const hold = async () => { f.floFiSession = signedIn; f.connected = { account: OTHER, chainId: '0x1' }; f.standIn = true; read(); await settle(); expect(store.session).toBeNull(); };
  it.each([[OTHER, 'another wallet verified meanwhile'], [null, 'a session that ended meanwhile']])('is neither ended nor resumed once the server no longer has it (%s, %s)', async (account, _reason) => { void _reason;
    for (const connected of [OTHER, OWNER]) {
      await hold(); f.floFiSession = account ? { ...signedIn, account } : null; f.connected = null; read(); await settle();
      f.standIn = false; f.connected = { account: connected, chainId: '0x1' }; read(); await settle();
      expect(f.signOuts).toBe(0); expect(store.session).toBeNull(); expect(store.notice).toBeNull(); host.unmount(); host = new HookHarness();
    }
  });
  it('is resumed when its own wallet arrives locked, as when the page opens with it locked', async () => {
    await hold(); f.standIn = false; f.connected = null; read(); await settle(); expect(store.session?.account).toBe(OWNER); expect(f.signOuts).toBe(0);
  });
  it('ends when the person chooses the wallet that stood in, whose account does not change', async () => {
    await hold(); f.standIn = false; f.provider = { name: 'chosen' }; read(); await settle(); expect(f.signOuts).toBe(1); expect(store.notice).toBe('ROUTER_WALLET_ACCOUNT_CHANGED');
  });
  it('ends when the person signs in with the other wallet', async () => {
    await hold(); await act(() => store.signIn()); expect(f.signOuts).toBe(1); expect(f.calls.signIn).toBe(1); expect(store.session?.account).toBe(OTHER); expect(store.notice).toBeNull();
  });
});

describe('Router network selection', () => {
  it('an idle store defaults to mainnet presentation and never asks for permission or simulates an unauthored pair', async () => {
    f.nodes = [];
    read(); await settle();
    expect(store.network).toBe('mainnet');
    await act(() => store.simulate());
    expect(store.error).toBe('ROUTER_PAIR_UNSUPPORTED');
    expect(f.calls.simulate).toBe(0);
    expect(f.calls.connect).toBe(0);
  });
  it.each([
    ['an unknown pair', 'eip155:10', 'eip155:8453'],
    ['another registered pair', 'eip155:1', 'eip155:42161'],
  ])('does not adopt a saved run reporting %s', async (_label, sourceChain, destinationChain) => {
    f.floFiSession = { account: OWNER, expiresAt: '2999-01-01T00:00:00.000Z' };
    f.status = { owner: OWNER, review: { intent: { sourceChain, destinationChain } } };
    read(); await settle();
    await act(() => store.open('xroute-' + '11'.repeat(16)));
    expect(store.record).toBeNull();
    expect(store.recovered).toBe(false);
  });
});

describe('BUILD-FLOFI-EXECUTION-CONSISTENCY-001: the saved bridge, read when the page opens', () => {
  const route = { sourceChain: 'eip155:8453', destinationChain: 'eip155:42161' };
  const bridge = (id: string) => ({ id, owner: OWNER, workflow: { schemaVersion: '1.0.0', workflowId: 'wf-router', revision: 1, nodes: f.nodes, resourceEdges: [] }, phase: 'PREPARED', authorization: null, attempts: [], review: { commitment: id, intent: route } });
  it.each([true, false])('never replaces a bridge simulated before it arrived, and is recovered when there is none (simulated: %s)', async simulated => {
    const old = `xroute-${'a'.repeat(32)}`, fresh = `xroute-${'b'.repeat(32)}`, reading = deferred<void>();
    f.floFiSession = { account: OWNER, expiresAt: '2999-01-01T00:00:00.000Z' }; f.connected = { account: OWNER, chainId: '0x2105' };
    f.saved = JSON.stringify({ id: old, owner: OWNER }); f.status = bridge(old); f.reading = reading.promise; f.simulated = bridge(fresh);
    read(); await settle(); expect(store.record).toBeNull();
    if (simulated) { await act(() => store.simulate()); expect(store.record?.id).toBe(fresh); }
    reading.resolve(); await settle();
    expect([store.record?.id, store.recovered]).toEqual(simulated ? [fresh, false] : [old, true]);
  });
});

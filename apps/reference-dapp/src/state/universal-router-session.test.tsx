// SPDX-License-Identifier: AGPL-3.0-only
/**
 * MASTER-003 P13: the universal bridge's opening read of the wallet session runs beside a sign-in the owner makes meanwhile, no longer before it. Its late
 * answer is from before that sign-in: it never takes the proven account away (Authorize would then refuse the right wallet).
 * MOCKED: the wallet stores and the server actions are test doubles; nothing is connected, signed or sent.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { deferred, HookHarness } from '../test-utils/hook-harness';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const OWNER = '0x' + 'ab'.repeat(20), EARLIER = '0x' + 'cd'.repeat(20);
const f = vi.hoisted(() => ({ opening: null as Promise<{ account: string } | null> | null, workflow: { nodes: [] as unknown[], revision: 1 }, signIns: 0 }));
const refused = () => Promise.resolve({ ok: false, code: 'NOT_EXPECTED' });
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ runtimeWorkflow: f.workflow }) }));
vi.mock('./build009-wallet-store', () => ({ injected: () => ({ request: async () => '0x' + '11'.repeat(65) }), useBuild009Wallet: () => ({ account: OWNER, chainId: '0x2105',
  session: async () => ({ account: OWNER, chainId: '0x2105' }), connect: async () => null }) }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: null, connect: () => Promise.resolve() }) }));
vi.mock('./settlement-sync', () => ({ useVisiblePoll: () => undefined, useSettlementSync: () => undefined }));
vi.mock('./destination-wallets', () => ({ resolvedAddress: () => null, useDestinationWallets: () => ({ inventory: { session: [], account: [], saved: [] }, evm: { kind: 'NONE' }, solana: { kind: 'NONE' } }) }));
vi.mock('../app/wallet-session-action', () => ({ walletSessionStatus: async () => await f.opening ?? null, solanaSessionStatus: async () => null,
  walletSignInChallenge: async () => ({ ok: true, value: { message: 'FloFi sign-in' } }), walletSignIn: async (account: string) => { f.signIns++; return { ok: true, value: { account } }; },
  solanaSignInChallenge: refused, solanaSignIn: refused }));
vi.mock('../app/universal-router-action', () => new Proxy({}, { get: (_target, name) => name === 'then' ? undefined : refused }));
const { UniversalRouterProvider, useUniversalRouter } = await import('./universal-router-store');
const { sessionEnded } = await import('./session-status');
const { createUniversalBridgeFromInput } = await import('../domain/universal-bridge-authoring');

let host: HookHarness, store: ReturnType<typeof useUniversalRouter>;
function Probe() { store = useUniversalRouter(); return null; }
const read = () => host.render(() => renderToStaticMarkup(<UniversalRouterProvider><Probe/></UniversalRouterProvider>));
async function settle(rounds = 10) { for (let i = 0; i < rounds; i++) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } }
beforeEach(() => {
  host = new HookHarness(); f.opening = null; f.signIns = 0;
  f.workflow = { nodes: [createUniversalBridgeFromInput('bridge', { source: 'base', destination: 'ethereum', inputAsset: 'USDC', outputAsset: 'USDC', amount: '5', recipient: '', slippage: '100', routing: 'BEST' })], revision: 1 };
  vi.stubGlobal('window', { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } });
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

it.each([['nobody', null], ['another account', { account: EARLIER }]] as const)('an opening read that says %s, answered after the owner signed in, leaves the owner signed in', async (_name, answer) => {
  const opening = deferred<{ account: string } | null>(); f.opening = opening.promise;
  read(); await settle(); expect(store.signedIn).toBe(false);
  f.opening = null; await store.signIn(); await settle();
  expect(f.signIns).toBe(1); expect(store.signedIn).toBe(true);
  opening.resolve(answer); await settle();
  expect(store.signedIn).toBe(true);
});
it('with no sign-in meanwhile the opening read is what the page knows', async () => {
  f.opening = Promise.resolve({ account: OWNER });
  read(); await settle(); expect(store.signedIn).toBe(true); expect(f.signIns).toBe(0);
});
// BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P02): FloFi simulates the next step by itself; only the owner's own press may open the wallet.
it('a simulation FloFi starts by itself asks the wallet for nothing without a session; the owner\'s own does', async () => {
  read(); await settle();
  await store.simulate(undefined, { interactive: false }); await settle();
  expect(f.signIns).toBe(0); expect(store.error).toBe('WALLET_SESSION_REQUIRED');
  await store.simulate(); await settle(); expect(f.signIns).toBe(1);
});
// BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P06): after a swap, the bridge needs the session the page already has. A read that failed never costs a signature.
it('a session that cannot be read right now asks the wallet for nothing, and says so', async () => {
  read(); await settle();
  const failed = Promise.reject(new Error('offline')); failed.catch(() => undefined); f.opening = failed;
  await store.simulate().catch(() => undefined); await settle();
  expect(f.signIns).toBe(0); expect(store.error).toBe('WALLET_SESSION_UNREADABLE');
});
it('a session that ended is not kept as signed in, so the owner can sign in again without a reload', async () => {
  f.opening = Promise.resolve({ account: OWNER }); read(); await settle(); expect(store.signedIn).toBe(true);
  f.opening = null; sessionEnded('eip155'); await settle(); expect(store.signedIn).toBe(false);
  await store.signIn(); await settle(); expect(f.signIns).toBe(1); expect(store.signedIn).toBe(true);
});

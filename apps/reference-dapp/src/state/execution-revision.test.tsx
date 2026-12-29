// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-CONSISTENCY-001: the operation a page shows, reviews and signs is never replaced by a late answer about another one.
 * One scripted server serves the eight stores that shared the fault: it computes each answer when it is asked and can hold it until the test releases
 * it, so the order of the answers is the test's and never a matter of time. The stores are the real ones; no key, no network, nothing is sent.
 */
import type { ComponentType, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { deferred, HookHarness } from '../test-utils/hook-harness';

const EVM = '0x' + '5'.repeat(40), OTHER_EVM = '0x' + '6'.repeat(40), SOL = 'Owner1111111111111111111111111111111111111', OTHER_SOL = 'Other1111111111111111111111111111111111111', MINT = 'Mint11111111111111111111111111111111111111';
type Run = Record<string, unknown>;
const f = vi.hoisted(() => ({ workflow: null as unknown, staged: null as unknown, account: '', chain: '', solana: null as unknown, provider: null as unknown, restore: vi.fn(),
  runs: new Map<string, Record<string, unknown>>(), make: null as unknown, idOf: null as unknown, next: '', calls: [] as string[], signature: null as Promise<string> | null, signed: 0,
  /** Answers kept back, by action name: each waits for its own release. */ holds: new Map<string, Promise<void>>() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const { served } = vi.hoisted(() => ({ served: (names: readonly string[]) => Object.fromEntries(names.map(name => [name, async (...args: unknown[]): Promise<unknown> => {
  f.calls.push(name);
  const make = f.make as (id: string, workflow: unknown, state: object) => Record<string, unknown>, keep = (run: Record<string, unknown>) => { f.runs.set((f.idOf as (run: unknown) => string)(run), run); return { ok: true, value: run }; };
  const known = typeof args[0] === 'string' ? f.runs.get(args[0]) : undefined, workflow = known?.['authored'];
  const answer = /Info$|Price$/.test(name) ? { ok: true, value: { executionEnabled: true } } : /Positions$/.test(name) ? { ok: true, value: [] }
    : /Simulate$|Quote$/.test(name) ? keep(make(f.next, args[0], {})) : !known ? { ok: false, code: 'UNKNOWN_RUN' }
    : /Review$|Authorize$/.test(name) ? keep(make(args[0] as string, workflow, { authorized: true })) : /Invalidate$/.test(name) ? keep(make(args[0] as string, workflow, {}))
    : /BeginSwap$/.test(name) ? { ok: true, value: { view: keep(make(args[0] as string, workflow, { authorized: true })).value, unsignedTransaction: 'unsigned', walletChain: 'solana:devnet' } }
    : /Begin$/.test(name) ? { ok: true, value: { record: keep(make(args[0] as string, workflow, { authorized: true, attempt: 'PREPARED' })).value, attemptId: 'at1', transaction: { from: f.account, to: f.account, data: '0x', value: '0x0', gas: '0x1', gasPrice: '0x1', nonce: '0x7', chainId: f.chain } } }
    : /Handoff$/.test(name) ? keep(make(args[0] as string, workflow, { authorized: true, attempt: 'SUBMITTING' })) : /Report$/.test(name) ? keep(make(args[0] as string, workflow, { authorized: true, attempt: 'PENDING' }))
    : { ok: true, value: known };
  await f.holds.get(name);
  return answer;
}])) }));
const lifecycle = (prefix: string, more: readonly string[] = []) => ['Simulate', 'Refresh', 'Review', 'RecoverReview', 'Invalidate', 'Begin', 'Handoff', 'Report', 'WalletFailure', 'WalletTrace', 'CancelPrepared', 'Observe', 'Status', 'Price', 'Info', 'Positions', 'Submit', ...more].map(name => prefix + name);
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: f.workflow }, runtimeWorkflow: f.workflow, sequenceRestore: null, stagedPosition: f.staged, restoreLiquidityCanvas: f.restore, restoreLendingCanvas: f.restore,
  restoreSolanaCompositionCanvas: f.restore, trackCanvasRestoration: track }) }));
const track = vi.hoisted(() => (read: Promise<unknown>) => read);
vi.mock('./build009-wallet-store', () => ({ BASE_HEX: '0x2105', injected: () => f.provider, useBuild009Wallet: () => ({ account: f.account, chainId: f.chain, revision: 0, session: async () => ({ account: f.account, chainId: f.chain }),
  connect: async () => null, switchTo: async () => undefined }) }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: f.solana }) }));
// The wallet's own two checks, before it is asked and after it answers, around a signature the test gives when it wants.
vi.mock('../wallet/solana-wallet', async original => ({ ...await original<typeof import('../wallet/solana-wallet')>(),
  signWithSolanaWallet: async (_session: unknown, _unsigned: string, _prefix: string, assertCurrent: () => void) => { assertCurrent(); f.signed++; const signed = await f.signature; assertCurrent(); return signed; } }));
vi.mock('./capability-snapshot', () => ({ deploymentCapability: async (key: string) => key === 'uniswapTestnetMode' ? 'off' : key === 'catalogLiquidity' ? {} : { ok: true, value: { executionEnabled: true, liveQuoteAvailable: true } } }));
vi.mock('@defi-workflow-engine/action-registry', async original => ({ ...await original<typeof import('@defi-workflow-engine/action-registry')>(), isBoundComposition: () => true }));
vi.mock('@defi-workflow-engine/workflow-contracts', async original => ({ ...await original<typeof import('@defi-workflow-engine/workflow-contracts')>(), isLendingComposition: () => true }));
vi.mock('../app/uniswap-liquidity-action', () => served([...lifecycle('uniswapPosition'), ...lifecycle('uniswapLiquidity')]));
vi.mock('../app/supply-action', () => served(lifecycle('supply')));
vi.mock('../app/robinhood-transfer-action', () => served(lifecycle('transfer')));
vi.mock('../app/transfer-message-action', () => ({ attachTransferMessage: async () => ({ ok: true, value: null }), confirmTransferMessage: async () => ({ ok: true, value: null }) }));
vi.mock('../app/solana-liquidity-action', () => served(lifecycle('solanaLiquidity')));
vi.mock('../app/solana-mainnet-liquidity-action', () => served(lifecycle('solanaMainnetLiquidity')));
vi.mock('../app/solana-composition-action', () => served(lifecycle('solanaComposition', ['BeginLiquidity', 'BeginSwap', 'End', 'PrepareLiquidity', 'ReviewLiquidity', 'SubmitLiquidity', 'SubmitSwap'])));
vi.mock('../app/lending-action', () => served(lifecycle('lending')));
vi.mock('../app/across-action', () => served(['Quote', 'Load', 'Authorize', 'Approve', 'Prepare', 'Submit', 'Recheck', 'ConfirmSource', 'Progress', 'Delay', 'Fill', 'Reconcile', 'Expire', 'RefundPending', 'RefundConfirm'].map(name => 'across' + name)));

const [position, liquidity, supply, transfer, orca, composition, lending, across] = await Promise.all([import('./uniswap-position-store'), import('./uniswap-liquidity-store'), import('./supply-store'), import('./robinhood-transfer-store'),
  import('./solana-liquidity-store'), import('./solana-composition-store'), import('./lending-store'), import('./across-store')]);
type Store = { readonly error: string | null; readonly recovered?: boolean; readonly retired: boolean; readonly record?: Run | null; readonly run?: Run | null; simulate(...args: unknown[]): Promise<void>; review(): Promise<void>; execute(): Promise<void>;
  quote(): void; authorize(): void };
type State = { readonly authorized?: boolean; readonly attempt?: string };
type Case = { readonly name: string; readonly Provider: ComponentType<{ children: ReactNode }>; readonly use: () => unknown; readonly key: string; readonly ids: readonly [string, string]; readonly chain?: string; readonly node: string; readonly on: string;
  readonly actions: { readonly read: string; readonly invalidate?: string }; readonly make: (id: string, workflow: unknown, state: State) => Run; readonly args?: readonly unknown[] };
const attempts = (state: State, extra: object = {}) => state.attempt ? [{ id: 'at1', state: state.attempt, nonce: '7', reconciled: false, transactionHash: state.attempt === 'PENDING' ? '0x' + 'c'.repeat(64) : null, ...extra }] : [];
const review = (id: string, workflow: unknown, extra: object = {}) => ({ commitment: `review-of-${id}`, workflow, expiresAt: '2999-01-01T00:00:00.000Z', ...extra });
const ids = (prefix: string) => [prefix + 'a'.repeat(32), prefix + 'b'.repeat(32)] as const;
const evmRun = (extra: () => object = () => ({})) => (id: string, workflow: unknown, state: State): Run => ({ id, authored: workflow, workflow, owner: f.account, verdict: 'PENDING', error: null, observations: [], authorization: state.authorized ? `review-of-${id}` : null,
  attempts: attempts(state), attempt: null, review: review(id, workflow, { account: f.account, chainId: 8453, chain: 'eip155:8453' }), ...extra() });
const CASES: readonly Case[] = [
  { name: 'Uniswap position', Provider: position.UniswapPositionProvider, use: position.useUniswapPosition, key: position.UNISWAP_POSITION_RUN_KEY, ids: ids('balp-'), node: 'asset.liquidity.concentrated', on: 'eip155:8453',
    actions: { read: 'uniswapPositionStatus', invalidate: 'uniswapPositionInvalidate' }, make: evmRun(() => ({ request: { operation: 'COLLECT', tokenId: '1', partBps: null, close: false } })) },
  { name: 'Uniswap liquidity', Provider: liquidity.UniswapLiquidityProvider, use: liquidity.useUniswapLiquidity, key: '', ids: ids('balp-'), node: 'asset.liquidity.concentrated', on: 'eip155:8453',
    actions: { read: 'uniswapLiquidityStatus', invalidate: 'uniswapLiquidityInvalidate' }, make: evmRun() },
  { name: 'Aave supply', Provider: supply.SupplyProvider, use: supply.useSupply, key: '', ids: ids('baave-'), node: 'withdraw', on: 'eip155:8453', actions: { read: 'supplyStatus', invalidate: 'supplyInvalidate' }, make: evmRun() },
  { name: 'EVM transfer', Provider: transfer.RobinhoodTransferProvider, use: transfer.useRobinhoodTransfer, key: '', ids: ids('bat-'), node: 'asset.transfer', on: 'eip155:8453', actions: { read: 'transferStatus', invalidate: 'transferInvalidate' }, make: evmRun() },
  { name: 'Solana liquidity', Provider: orca.SolanaLiquidityProvider, use: orca.useSolanaLiquidity, key: '', ids: ids('orcalp-'), node: 'unrelated', on: 'solana:mainnet', args: ['COLLECT', MINT],
    actions: { read: 'solanaMainnetLiquidityStatus', invalidate: 'solanaMainnetLiquidityInvalidate' },
    make: (id, workflow, state) => ({ id, authored: workflow, verdict: 'PENDING', error: null, positionMint: MINT, attempt: null, authorization: state.authorized ? `review-of-${id}` : null,
      review: review(id, workflow, { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', owner: solanaOwner(), operation: 'COLLECT', partBps: null, signers: [solanaOwner()], accounts: { positionMint: MINT }, message: '' }) }) },
  { name: 'Solana composition', Provider: composition.SolanaCompositionProvider, use: composition.useSolanaComposition, key: '', ids: ids('solcomp-'), node: 'composition', on: 'solana:devnet',
    actions: { read: 'solanaCompositionStatus', invalidate: 'solanaCompositionInvalidate' },
    make: (id, workflow, state) => ({ authored: workflow, phase: state.authorized ? 'AUTHORIZED' : 'SIMULATED', liquidity: null, swap: { attempt: null, authorization: state.authorized ? 'swap' : null, review: { commitment: 'swap' } },
      record: { id, binding: null, authorization: state.authorized ? `review-of-${id}` : null, review: review(id, workflow, { owner: solanaOwner() }) } }) },
  { name: 'Lending composition', Provider: lending.LendingProvider, use: lending.useLending, key: '', ids: ids('lending-'), chain: '0x14a34', node: 'lending', on: 'eip155:84532', actions: { read: 'lendingStatus', invalidate: 'lendingInvalidate' },
    make: (id, workflow, state) => ({ id, authored: workflow, status: state.attempt ? 'RUNNING' : 'SIMULATED', error: null, observations: [], authorization: state.authorized ? `review-of-${id}` : null, attempts: attempts(state, { hash: state.attempt === 'PENDING' ? '0x' + 'c'.repeat(64) : null }),
      reviews: [review(id, workflow, { fields: { owner: f.account } })] }) },
  { name: 'Simulated Across bridge', Provider: across.AcrossProvider, use: across.useAcross, key: '', ids: ['across-' + 'a'.repeat(24), 'across-' + 'b'.repeat(24)], node: 'bridge', on: 'eip155:8453', actions: { read: 'acrossLoad' },
    make: (id, workflow, state) => ({ executionId: id, authored: workflow, authorized: Boolean(state.authorized), quote: { owner: f.account }, review: { manifestHash: `review-of-${id}` } }) },
];
/** Where each store remembers its run. A renamed key fails the recovery case below, so no case passes by reading nothing. */
const KEYS: Record<string, string> = { 'Uniswap liquidity': 'flofi:uniswap-liquidity:run', 'Aave supply': 'gryloo:build012a:supply', 'EVM transfer': 'gryloo:rh-demo-001:transfer', 'Solana liquidity': 'gryloo:build015:orca-liquidity', 'Solana composition': 'gryloo:solana-composition',
  'Lending composition': 'gryloo.lending-composition.v1', 'Simulated Across bridge': 'gryloo.across.execution-id' };
const solanaOwner = () => (f.solana as { account: { address: string } }).account.address;
const idOf = (run: Run | null | undefined): string | null => run ? (run['id'] ?? run['executionId'] ?? (run['record'] as Run | undefined)?.['id']) as string : null;
const authorizationOf = (run: Run | null | undefined): unknown => (run?.['record'] as Run | undefined)?.['authorization'] ?? run?.['authorization'] ?? (run?.['authorized'] ? `review-of-${idOf(run)}` : null);

let host: HookHarness, store: Store, read: () => unknown, saved: Map<string, string>, sent: unknown[];
const flow = (c: Case, revision: number) => ({ schemaVersion: '1.0.0', workflowId: 'wf', revision, resourceEdges: [], nodes: [{ nodeId: 'n', actionType: c.node, chainId: c.on, inputs: [], outputs: [], constraints: [], adapterConstraints: {} }] }) as unknown as SemanticWorkflow;
const settle = async () => { for (let turn = 0; turn < 12; turn++) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } };
async function act(action: () => unknown) { const done = action(); await settle(); await done; await settle(); }
const shown = () => store.record ?? store.run ?? null;
const simulate = (c: Case, id: string) => act(() => { f.next = id; return store.simulate ? store.simulate(...c.args ?? []) : store.quote(); });
const accept = () => act(() => store.review ? store.review() : store.authorize());
/** Keeps every answer of one action back until `release`. */
function hold(action: string) { const gate = deferred<void>(); f.holds.set(action, gate.promise); return async () => { f.holds.delete(action); gate.resolve(); await settle(); }; }
function owners(c: Case, second = false) {
  f.account = second ? OTHER_EVM : EVM; f.chain = c.chain ?? '0x2105';
  f.solana = { chain: c.on === 'solana:devnet' ? 'solana:devnet' : 'solana:mainnet', account: { address: second ? OTHER_SOL : SOL }, wallet: {} };
  f.staged = c.name === 'Uniswap position' ? { choice: { position: { protocol: 'UNISWAP_V3', chain: 'eip155:8453', network: 'Base', manager: EVM, pool: EVM, positionId: '1', owner: f.account }, operation: 'COLLECT', partBps: null, close: false } } : null;
}
/** Opens the page on `workflow`; `pointer` is the run this browser remembers from before. */
async function open(c: Case, pointer?: Run, revision = 1) {
  owners(c); f.make = c.make; f.idOf = idOf; f.workflow = flow(c, revision);
  const key = c.key || KEYS[c.name]!;
  if (pointer) { f.runs.set(idOf(pointer)!, pointer); saved.set(key, c.name.includes('Across') ? idOf(pointer)! : JSON.stringify({ id: idOf(pointer), network: 'Solana' })); }
  function Probe() { store = c.use() as Store; return null; }
  read = () => host.render(() => renderToStaticMarkup(<c.Provider><Probe/></c.Provider>));
  read(); await settle();
  return { remembered: () => saved.get(key) ?? '' };
}
beforeEach(() => {
  host = new HookHarness(); f.runs = new Map(); f.holds = new Map(); f.calls = []; f.signature = null; f.signed = 0; f.restore.mockClear(); saved = new Map(); sent = []; f.provider = null;
  const localStorage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value) };
  vi.stubGlobal('window', { localStorage, sessionStorage: localStorage }); vi.stubGlobal('localStorage', localStorage);
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

describe.each(CASES)('$name', c => {
  const [old, fresh] = c.ids;
  /** The run this browser remembers: still in progress, so every store would bring it back. */
  const before = () => { owners(c); return c.make(old, flow(c, 9), { authorized: true, attempt: 'PENDING' }); };
  it.each([['the same wallet', false], ['another wallet, connected meanwhile', true]])('a saved run read back late never replaces the one just reviewed (%s)', async (_who, other) => {
    const release = hold(c.actions.read), page = await open(c, before());
    expect(f.calls).toContain(c.actions.read);
    if (other) { owners(c, true); read(); await settle(); }
    await simulate(c, fresh); await accept();
    expect([idOf(shown()), authorizationOf(shown())]).toEqual([fresh, `review-of-${fresh}`]);
    await release();
    expect([idOf(shown()), authorizationOf(shown()), store.error]).toEqual([fresh, `review-of-${fresh}`, null]);
    expect([Boolean(store.recovered), store.retired]).toEqual([false, false]);
    expect(page.remembered()).toContain(fresh); expect(f.restore).not.toHaveBeenCalled();
  });
  it('with nothing newer on the page, the saved run is recovered as before', async () => {
    const release = hold(c.actions.read); await open(c, before());
    expect(shown()).toBeNull();
    await release();
    expect(idOf(shown())).toBe(old);
    if (store.recovered !== undefined) expect(store.recovered).toBe(true);
  });
});

it.each(CASES.filter(c => c.actions.invalidate))('$name: the late answer that withdrew an edited Review touches only that Review', async c => {
  const [old, fresh] = c.ids;
  await open(c); await simulate(c, old); await accept();
  const release = hold(c.actions.invalidate!);
  f.workflow = flow(c, 2); read(); await settle();
  expect(f.calls.filter(name => name === c.actions.invalidate)).toHaveLength(1);
  await simulate(c, fresh); await accept(); await release();
  expect([idOf(shown()), authorizationOf(shown()), store.retired]).toEqual([fresh, `review-of-${fresh}`, false]);
  // With no newer Review, the same answer does end the authorization of the edited one.
  f.workflow = flow(c, 3); read(); await settle();
  expect([idOf(shown()), authorizationOf(shown()), store.retired]).toEqual([fresh, null, true]);
});

describe('Lending composition, at the wallet', () => {
  const c = CASES.find(entry => entry.name === 'Lending composition')!, [first, second] = c.ids;
  let prompt: ReturnType<typeof deferred<string>>;
  beforeEach(() => {
    prompt = deferred<string>();
    f.provider = { request: async ({ method, params }: { method: string; params?: unknown[] }) => method === 'eth_accounts' ? [f.account] : method === 'eth_chainId' ? f.chain : method === 'eth_getTransactionCount' ? '0x7' : (sent.push(params), prompt.promise) };
  });
  it('the answer of a wallet left open reaches the server and never replaces the operation reviewed meanwhile', async () => {
    await open(c); await simulate(c, first); await accept();
    const signing = store.execute(); await settle();
    expect(sent).toHaveLength(1);
    f.workflow = flow(c, 2); read(); await settle();
    await simulate(c, second); await accept();
    prompt.resolve('0x' + 'c'.repeat(64)); await settle(); await signing; await settle();
    expect(f.calls.filter(name => name === 'lendingReport')).toHaveLength(1); expect(sent).toHaveLength(1);
    expect([idOf(shown()), authorizationOf(shown()), store.error]).toEqual([second, `review-of-${second}`, null]);
  });
  it('a Review replaced elsewhere is refused before the wallet is asked', async () => {
    await open(c); await simulate(c, first); await accept();
    // Another tab refreshed and accepted this run: the server would now prepare a request this page never showed.
    const make = c.make; f.make = (id: string, workflow: unknown, state: State) => { const run = make(id, workflow, state); return { ...run, reviews: [...run['reviews'] as object[], { ...(run['reviews'] as object[])[0], commitment: 'accepted-elsewhere' }] }; };
    await act(() => store.execute());
    expect(sent).toHaveLength(0); expect(store.error).toBe('LENDING_REVIEW_REQUIRED'); expect(f.calls).toContain('lendingCancelPrepared');
  });
});

it.each(CASES.filter(c => ['Uniswap position', 'Uniswap liquidity', 'Solana composition'].includes(c.name)))('$name: a saved run already shown still brings its Canvas back when the page can take it', async c => {
  owners(c); const saved = c.make(c.ids[0], flow(c, 9), { authorized: true, attempt: 'PENDING' }); if (c.name === 'Solana composition') saved['phase'] = 'PRODUCING';
  await open(c, saved, 9); expect(f.restore).toHaveBeenCalledOnce(); const record = shown();
  // The Canvas could not take it then (a conversation held it); its restore becomes another function once it can.
  f.restore = vi.fn(); read(); await settle();
  expect(f.restore).toHaveBeenCalledExactlyOnceWith(flow(c, 9)); expect(shown()).toBe(record);
});
describe('Solana composition, at the wallet', () => {
  const c = CASES.find(entry => entry.name === 'Solana composition')!, [first, second] = c.ids;
  /** Execute, up to the wallet's open prompt; `sign` gives the signature. */
  async function atTheWallet() {
    const signature = deferred<string>(); f.signature = signature.promise;
    const signing = store.execute(); await settle(); expect(f.signed).toBe(1);
    return async () => { signature.resolve('signed'); await settle(); await signing; await settle(); };
  }
  const submitted = () => f.calls.filter(name => name === 'solanaCompositionSubmitSwap').length, concluded = () => f.calls.filter(name => name === 'solanaCompositionWalletFailure').length;
  it('a run recovered on an untouched draft: an edit while the wallet is open stops the submission', async () => {
    owners(c); await open(c, c.make(first, flow(c, 9), { authorized: true }), 0); expect([idOf(shown()), store.retired]).toEqual([first, false]);
    const sign = await atTheWallet();
    f.workflow = flow(c, 1); read(); await settle(); await sign();
    expect([submitted(), concluded(), store.error]).toEqual([0, 1, 'DEVNET_SWAP_SEMANTIC_REVISION_CHANGED']);
  });
  it('the same plan accepted again while the wallet is open: the first signature is not submitted, and the newer run stays as reviewed', async () => {
    await open(c); await simulate(c, first); await accept();
    const sign = await atTheWallet();
    await simulate(c, second); await accept(); await sign();
    expect([submitted(), concluded()]).toEqual([0, 1]); expect([idOf(shown()), authorizationOf(shown()), store.error]).toEqual([second, `review-of-${second}`, null]);
  });
  it('nothing changed: the one signature is submitted, with nothing else asked', async () => {
    await open(c); await simulate(c, first); await accept(); const sign = await atTheWallet(); await sign();
    expect([f.signed, submitted(), concluded()]).toEqual([1, 1, 0]); expect(store.error).toBeNull();
  });
});

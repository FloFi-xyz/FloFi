// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P05: the certified Router, universal router, Aave and Uniswap (open) stores name the reviewed run right before their single FloFi Wallet request.
 * Real stores, real services on their MOCKED in-process chains, the real signing-context channel and the real server matcher: at the moment of the one
 * `eth_sendTransaction` the bound context is consumed and must resolve that exact request against the run the service holds. The wallet, its session
 * and the server actions are doubles; nothing leaves the process and no key signs.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AAVE_V3_ARBITRUM, AAVE_V3_BASE, AAVE_V3_ETHEREUM, catalogPoolOn, type AaveLendingProfile, type CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { createRouterBridgeNode, createSupplyNode, createUniversalBridgeNode } from '@defi-workflow-engine/workflow-contracts';
import { createRouterHarness } from '../../e2e/router-harness';
import { createUniswapLiquidityChain, UNI_MOCK_CODE_PINS, UNI_OWNER } from '../../e2e/uniswap-liquidity-harness';
// @ts-expect-error The MOCKED loopback harness is plain JavaScript shared with the browser suite.
import { createSupplyHarness, mockAllowanceSlot, REPAY_OWNER } from '../../e2e/supply-harness.mjs';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../domain/asset-catalogs';
import { editorReducer, initialEditor } from '../domain/editor';
import { certifiedBridgeCandidates } from '../domain/bridge-selection';
import { ROUTER_NETWORK_OPTIONS, type RouterNetwork } from '../domain/router-authoring';
import { baseAsset, baseCatalog } from '../server/base-mainnet.test-harness';
import { parseSigningRequest, resolveManagedSigning } from '../server/managed-signing';
import { createRouterService } from '../server/router-service';
import { createSupplyService } from '../server/supply-service';
import { createUniswapLiquidityService } from '../server/uniswap-liquidity-service';
import { createRelayProvider } from '../server/universal-router/relay-provider.ts';
import { createUniversalRouterService } from '../server/universal-router/service.ts';
import { createEvmMockChain, createRelayMock, createSolanaMock, mockedUniversalDeployment, type EvmMock } from '../server/universal-router/universal.test-harness.ts';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { registerFloFiSigningTarget, takeFloFiSigning } from '../wallet/flofi-wallet-channel';
import type { SigningContext } from '../wallet/flofi-signing';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
type Call = (...args: never[]) => Promise<unknown>;
const f = vi.hoisted(() => ({ workflow: null as unknown, owner: '', chain: '', provider: null as unknown,
  /** The server actions of the store under test, by action name: each delegates to its real service. */ actions: {} as Record<string, (...args: never[]) => Promise<unknown>>, failures: [] as { code: string; rejectionCode?: number }[] }));
const act$ = vi.hoisted(() => (names: readonly string[]) => Object.fromEntries(names.map(name => [name, async (...args: never[]) => {
  const action = f.actions[name]; if (!action) return { ok: false, code: 'ACTION_DOUBLE_UNUSED' };
  if (name.endsWith('WalletFailure')) f.failures.push(args.at(-1) as never);
  try { return { ok: true, value: await action(...args) }; } catch (cause) { return { ok: false, code: (cause as Error).message }; }
}])));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (text: string) => text }) }));
// Stable callbacks, as the real store's are (useCallback with no dependencies).
const canvas = vi.hoisted(() => ({ selectBridgeRuntime: () => undefined, restoreLiquidityCanvas: () => undefined, trackCanvasRestoration: (read: Promise<unknown>) => read }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: f.workflow }, runtimeWorkflow: f.workflow, ...canvas }) }));
vi.mock('./settlement-sync', () => ({ useVisiblePoll: () => undefined, useSettlementSync: () => undefined, useRunRecordSync: () => undefined }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: null, connect: async () => undefined }) }));
vi.mock('./destination-wallets', () => ({ resolvedAddress: () => null, useDestinationWallets: () => ({ inventory: { session: [], account: [], saved: [] }, evm: { kind: 'NONE' }, solana: { kind: 'NONE' } }) }));
vi.mock('./build009-wallet-store', () => ({ injected: () => f.provider, useBuild009Wallet: () => ({ account: f.owner, chainId: f.chain, session: async () => ({ account: f.owner, chainId: f.chain }),
  connect: async () => null, switchTo: async () => undefined }) }));
vi.mock('./session-status', async original => ({ ...await original<typeof import('./session-status')>(), sharedWalletSession: async () => ({ account: f.owner, expiresAt: '2999-01-01T00:00:00.000Z' }), sharedSolanaSession: async () => null }));
vi.mock('./capability-snapshot', () => ({ deploymentCapability: async (key: string) => key === 'universalAvailability' || key === 'uniswapTestnetMode' ? 'harness' : key === 'routerModes' || key === 'catalogLiquidity' ? {}
  : { ok: true, value: { executionEnabled: true } } }));
vi.mock('../domain/observation-schedule', async original => {
  const real = await original<typeof import('../domain/observation-schedule')>();
  return { ...real, observeUntilSettled: <T,>(observe: () => Promise<T>, settled: (value: T) => boolean, options: object = {}) => real.observeUntilSettled(observe, settled, { ...options, sleep: async () => undefined }) };
});
vi.mock('../app/wallet-session-action', () => ({ walletSessionStatus: async () => ({ account: f.owner, expiresAt: '2999-01-01T00:00:00.000Z' }), solanaSessionStatus: async () => null, walletSignOut: async () => undefined }));
vi.mock('../app/router-action', () => ({ ...act$(['routerBegin', 'routerHandoff', 'routerInfo', 'routerInvalidate', 'routerObserve', 'routerRefresh', 'routerReport', 'routerReview', 'routerRuns', 'routerSimulate', 'routerStatus',
  'routerWalletFailure']) }));
vi.mock('../app/universal-router-action', () => ({ ...act$(['prepareEvmBridge', 'universalBegin', 'universalDiscover', 'universalHandoff', 'universalInvalidate', 'universalObserve', 'universalRefresh', 'universalReport',
  'universalReview', 'universalRuns', 'universalSimulate', 'universalStatus', 'universalSubmit', 'universalWalletFailure']) }));
vi.mock('../app/supply-action', () => ({ ...act$(['supplySimulate', 'supplyReview', 'supplyInvalidate', 'supplyRecoverReview', 'supplyBegin', 'supplyHandoff', 'supplyReport', 'supplyWalletFailure', 'supplyWalletTrace', 'supplyObserve',
  'supplyStatus']) }));
vi.mock('../app/uniswap-liquidity-action', () => ({ ...act$(['uniswapLiquidityBegin', 'uniswapLiquidityHandoff', 'uniswapLiquidityInvalidate', 'uniswapLiquidityObserve', 'uniswapLiquidityPrice', 'uniswapLiquidityRefresh',
  'uniswapLiquidityReport', 'uniswapLiquidityReview', 'uniswapLiquiditySimulate', 'uniswapLiquidityStatus', 'uniswapLiquidityWalletFailure']) }));
const { RouterProvider, useRouter } = await import('./router-store');
const { UniversalRouterProvider, useUniversalRouter } = await import('./universal-router-store');
const { SupplyProvider, useSupply } = await import('./supply-store');
const { UniswapLiquidityProvider, useUniswapLiquidity } = await import('./uniswap-liquidity-store');

type Tx = Record<string, string>;
type Store = { readonly record: unknown; readonly error: string | null; readonly busy: boolean; simulate(): Promise<void>; review(): Promise<void>; execute(): Promise<void> };
type Case = { readonly name: string; readonly flow: string; readonly provider: Parameters<typeof mount>[0]; readonly use: () => Store; /** How a wallet's own 4100 and 4200 are recorded and shown. */ readonly refused: readonly [string, string];
  /** Prepares the workflow, owner, chain and real service; `send` is the MOCKED chain's only submission point. */
  readonly setup: () => Promise<{ readonly rpc: (method: string, params: readonly unknown[]) => Promise<unknown>; readonly now: () => number; readonly load: (id: string) => Promise<unknown>; readonly send: (tx: Tx) => unknown;
    readonly steps: readonly string[] }> };
let host: HookHarness, store: Store;
function mount(Provider: (props: { children: React.ReactNode }) => React.ReactNode, use: () => Store) {
  function Probe() { store = use(); return null; }
  return () => host.render(() => renderToStaticMarkup(<Provider><Probe/></Provider>));
}
let read: () => unknown;
async function settle(rounds = 15) { for (let i = 0; i < rounds; i++) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } }
async function act(action: () => Promise<void>) {
  let finished = false; const done = action().finally(() => { finished = true; });
  while (!finished) { await new Promise(resolve => setTimeout(resolve, 0)); read(); }
  await done; await settle();
}
const temporary = (name: string) => mkdtemp(join(tmpdir(), name));
const hex = (value: string | bigint) => '0x' + BigInt(value).toString(16);
const OWNER = '0x' + '1'.repeat(40);

function routerCase(network: RouterNetwork): Case {
  const { profile } = ROUTER_NETWORK_OPTIONS[network];
  return { name: `certified Router ${network}`, flow: network === 'mainnet' ? 'crosschain-router' : `crosschain-router-${network}`, provider: RouterProvider as never, use: useRouter as never,
    refused: ['ROUTER_WALLET_UNAUTHORIZED', 'ROUTER_WALLET_METHOD_UNSUPPORTED'], async setup() {
      const h = createRouterHarness({ profile, owner: OWNER });
      const s = createRouterService({ storage: createFileExecutionStorage(await temporary('flofi-bind-router-'), 'ROUTER_BUSY'), sourceRpc: h.baseRpc, destinationRpc: h.arbitrumRpc, providers: h.providers,
        provenance: 'MOCKED', executionEnabled: true, now: h.clock, mockedCodePins: h.codePins, profile });
      f.owner = OWNER; f.chain = profile.source.chainHex;
      f.workflow = { schemaVersion: '1.0.0', workflowId: 'wf-router', revision: 1, resourceEdges: [], nodes: [createRouterBridgeNode('bridge', { sourceChain: profile.source.chain, destinationChain: profile.destination.chain,
        inputToken: profile.source.token, outputToken: profile.destination.token, amount: '10000000', recipient: 'CONNECTED_OWNER', slippageBps: 50, providers: ['across'] })] };
      const on = (action: (id: string, ...rest: never[]) => Promise<unknown>): Call => (net: never, id: never, ...rest: never[]) => { expect(net).toBe(network); return action(id, ...rest); };
      f.actions = { routerInfo: async () => ({ executionEnabled: true }), routerRuns: async () => [], routerSimulate: on(s.simulate as never), routerReview: on(s.review as never), routerBegin: on(s.begin as never), routerHandoff: on(s.handoff),
        routerReport: on(s.report as never), routerWalletFailure: on(s.walletFailure as never), routerStatus: on(s.load), routerInvalidate: on(s.invalidate as never),
        routerObserve: on(async id => { let run = await s.observe(id); for (let i = 0; i < 6 && run.attempts.at(-1)?.state !== 'CONFIRMED'; i++) { h.advance(5); run = await s.observe(id); } return run; }) };
      return { rpc: h.baseRpc as never, now: () => h.clock().getTime(), load: s.load, send: tx => h.wallet.send(tx as never), steps: ['APPROVAL', 'DEPOSIT'] };
    } };
}
const USDC = { 'eip155:8453': '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 'eip155:42161': '0xaf88d065e77c8cc2239327c5edb3a432268e5831' } as const;
const universalCase: Case = { name: 'universal bridge from Base', flow: 'universal-evm-bridge', provider: UniversalRouterProvider as never, use: useUniversalRouter as never,
  refused: ['UNIVERSAL_WALLET_UNAUTHORIZED', 'UNIVERSAL_WALLET_METHOD_UNSUPPORTED'], async setup() {
    const T0 = Date.parse('2026-10-25T12:00:00.000Z'), now = () => T0, D = mockedUniversalDeployment(), tokens = USDC as Record<string, string>;
    const evm: Record<string, EvmMock> = Object.fromEntries(Object.keys(D.evm).map(chain => [chain, createEvmMockChain(D.evm[chain]!, { now, tokens: tokens[chain] ? { [tokens[chain]]: 6 } : {} })]));
    const relay = createRelayMock({ now, decimals: () => 6, rate: () => 10n ** 18n, symbol: () => 'USDC' });
    const s = createUniversalRouterService({ storage: createFileExecutionStorage(await temporary('flofi-bind-universal-'), 'UNIVERSAL_BUSY'), evmRpcs: Object.fromEntries(Object.entries(evm).map(([chain, mock]) => [chain, mock.rpc])),
      solanaRpc: createSolanaMock(D.solana, { mints: {} }).rpc, providers: { relay: createRelayProvider({ http: relay.http }) }, provenance: 'MOCKED', executionEnabled: true, now: () => new Date(T0), mockedDeployment: D });
    const base = evm['eip155:8453']!; base.setNative(OWNER, 10n ** 18n); base.setToken(USDC['eip155:8453'], OWNER, 1_000_000_000n);
    f.owner = OWNER; f.chain = '0x2105';
    f.workflow = { schemaVersion: '1.0.0', workflowId: 'wf-universal', revision: 1, resourceEdges: [], nodes: [createUniversalBridgeNode('node-bridge', { sourceChain: 'eip155:8453', destinationChain: 'eip155:42161',
      inputAsset: { kind: 'TOKEN', address: USDC['eip155:8453'], decimals: 6 }, outputAsset: { kind: 'TOKEN', address: USDC['eip155:42161'], decimals: 6 }, amount: '100000000', recipient: '0x' + '2'.repeat(40), slippageBps: 50,
      providers: ['relay'], selection: 'BEST_MINIMUM_OUTPUT' })] };
    const on = (action: (id: string, ...rest: never[]) => Promise<unknown>): Call => (ecosystem: never, id: never, ...rest: never[]) => { expect(ecosystem).toBe('EVM'); return action(id, ...rest); };
    f.actions = { universalRuns: async () => [], universalSimulate: ((w: never, owner: never) => s.simulate(w, owner)) as Call, universalReview: on(s.review as never), universalBegin: on((id, owner, w) => s.begin(id, owner, w)),
      universalHandoff: ((id: never) => s.handoff(id)) as Call, universalReport: s.report as never, universalWalletFailure: on(s.walletFailure as never), universalStatus: on(s.load), universalObserve: on(s.observe),
      universalInvalidate: on(s.invalidate as never) };
    return { rpc: base.rpc as never, now, load: s.load, send: tx => base.wallet.send(tx as never).hash, steps: ['APPROVAL', 'DEPOSIT'] };
  } };
const aaveCase = (flow: string, idPrefix: string, p: AaveLendingProfile, tip?: string): Case => ({ name: flow, flow, provider: SupplyProvider as never, use: useSupply as never,
  refused: ['SUPPLY_WALLET_REQUEST_REFUSED', 'SUPPLY_WALLET_REQUEST_REFUSED'], async setup() {
    const model = createSupplyHarness(p) as { state: Record<string, unknown>; history: Map<number, unknown>; rpc: (method: string, params: readonly unknown[]) => Promise<unknown> };
    Object.assign(model.state, { owner: REPAY_OWNER, allowanceSlot: mockAllowanceSlot(REPAY_OWNER, p), balance: 1_000_000_000n });
    if (p.chain === 'eip155:42161') Object.assign(model.state, { scaled: 800_000_000n, scaledDebt: 40_000_000n, userConfig: 3n << 24n,
      reserveConfig: 7500n | (7800n << 16n) | (6n << 48n) | (1n << 56n) | (1n << 58n) | (225000000n << 80n) | (250000000n << 116n) });
    model.history.set(model.state.block as number, { ...model.state });
    const s = createSupplyService({ rpc: async () => { throw new Error('SUPPLY_NETWORK_UNAVAILABLE'); }, rpcs: { [p.chain]: (tip === undefined ? model.rpc
      : async (method: string, params: readonly unknown[]) => method === 'eth_maxPriorityFeePerGas' ? tip : model.rpc(method, params)) as never }, journalDir: await temporary('flofi-bind-aave-'), provenance: 'MOCKED',
      idPrefix: idPrefix as never, executionEnabled: true });
    f.owner = REPAY_OWNER as string; f.chain = p.chainHex;
    f.workflow = { schemaVersion: '1.0.0', workflowId: 'lending', revision: 1, resourceEdges: [], nodes: [createSupplyNode('supply', { chain: p.chain, asset: { chainId: p.chain, address: p.asset, decimals: p.decimals }, amount: '1000000',
      beneficiary: REPAY_OWNER as string } as never)] };
    f.actions = { supplySimulate: s.simulate as never, supplyReview: s.review as never, supplyBegin: s.begin as never, supplyHandoff: s.handoff as never, supplyReport: s.report as never, supplyWalletFailure: s.walletFailure as never,
      supplyWalletTrace: s.walletTrace as never, supplyObserve: s.observe as never, supplyRecoverReview: s.recoverReview as never, supplyStatus: s.load as never, supplyInvalidate: s.invalidate as never };
    return { rpc: model.rpc, now: () => Date.now(), load: s.load, send: tx => model.rpc('MOCK_submit', [{ ...tx, value: '0x0' }]), steps: ['APPROVAL', 'SUPPLY'] };
  } });
const uniswapCase: Case = { name: 'Uniswap liquidity on Base', flow: 'base-liquidity', provider: UniswapLiquidityProvider as never, use: useUniswapLiquidity as never,
  refused: ['UNISWAP_WALLET_UNAUTHORIZED', 'UNISWAP_WALLET_METHOD_UNSUPPORTED'], async setup() {
    const catalog = baseCatalog(), token = (asset: CanonicalAsset) => asset as { symbol: string; address: string; decimals: number };
    registerNetworkCatalog(catalog);
    const profile = catalogPoolOn('eip155:8453', token(baseAsset(catalog, 'USDC')), token(baseAsset(catalog, 'cbBTC')), 500);
    const chain = createUniswapLiquidityChain({ profile, tick: -69_082, usdc: 10n ** 12n, weth: 10n ** 14n });
    const s = createUniswapLiquidityService({ storage: createFileExecutionStorage(await temporary('flofi-bind-lp-'), 'UNISWAP_LIQUIDITY_BUSY'), rpc: async () => { throw new Error('NO_OTHER_CHAIN_CLIENT'); },
      rpcs: { 'eip155:8453': chain.rpc }, provenance: 'MOCKED', now: chain.clock, mockedCodePins: UNI_MOCK_CODE_PINS, executionEnabled: true, catalog: { chain: 'eip155:8453', catalogFor: async () => catalog, codePins: chain.catalogPins } });
    const added = editorReducer(initialEditor(), { type: 'ADD_CRYPTO_ACTION', source: 'CANVAS', baseRevision: 0, input: { selection: { action: 'pool', network: 'Base', from: 'USDC', to: 'cbBTC' }, amount: '100', secondAmount: '0.001',
      slippage: '100', fee: 500 } }, createBaseSepoliaReviewContext());
    if (added.error) throw new Error(added.error);
    f.owner = UNI_OWNER; f.chain = '0x2105'; f.workflow = structuredClone(added.workflow);
    f.actions = { uniswapLiquiditySimulate: s.simulate as never, uniswapLiquidityReview: s.review as never, uniswapLiquidityBegin: s.begin as never, uniswapLiquidityHandoff: s.handoff as never, uniswapLiquidityReport: s.report as never,
      uniswapLiquidityWalletFailure: s.walletFailure as never, uniswapLiquidityObserve: s.observe as never, uniswapLiquidityStatus: s.load as never, uniswapLiquidityRefresh: s.refresh as never, uniswapLiquidityInvalidate: s.invalidate as never };
    return { rpc: chain.rpc as never, now: () => chain.clock().getTime(), load: s.load, send: tx => chain.wallet.send(tx as never), steps: ['APPROVE_TOKEN0', 'APPROVE_TOKEN1', 'MINT'] };
  } };
const CASES: readonly Case[] = [routerCase('mainnet'), routerCase('base-to-robinhood'), routerCase('ethereum-to-robinhood'), universalCase, aaveCase('base-aave', 'baave', AAVE_V3_BASE), aaveCase('arbitrum-aave', 'araave', AAVE_V3_ARBITRUM), uniswapCase];

/** What each request to the wallet looked like, and the context bound to it when it arrived. */
const seen: { method: string; bound: SigningContext | null; tx: Tx }[] = [];
let answer: null | { code: number; message: string };
/** The wallet's prompt, left open until the test answers it. */
let prompt: Promise<void> | null = null;
async function start(c: Case, floFi: boolean) {
  const env = await c.setup();
  const provider = { request: async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
    const tx = (params[0] ?? {}) as Tx;
    if (method !== 'eth_sendTransaction') {
      // Only the send consumes a context: a read before it never finds one bound.
      seen.push({ method, bound: takeFloFiSigning(provider), tx: {} });
      if (method === 'eth_accounts') return [f.owner];
      if (method === 'eth_chainId') return f.chain;
      if (method === 'eth_getTransactionCount') return env.rpc(method, params);
      throw new Error('MOCK_WALLET_METHOD_DENIED');
    }
    const bound = takeFloFiSigning(provider);
    seen.push({ method, bound, tx });
    if (prompt) await prompt;
    if (answer) throw Object.assign(new Error(answer.message), { code: answer.code });
    if (!floFi) return env.send({ ...tx, nonce: tx.nonce ?? String(await env.rpc('eth_getTransactionCount', [f.owner, 'pending'])) });
    // FloFi Wallet completes the request's nonce as its provider does, and the server resolves it against the run it is bound to.
    const full = { from: tx.from!, to: tx.to!, data: tx.data!, value: hex(tx.value ?? '0'), chainId: hex(tx.chainId ?? f.chain), nonce: hex(tx.nonce ?? String(await env.rpc('eth_getTransactionCount', [f.owner, 'pending']))),
      gas: hex(tx.gas!), maxFeePerGas: hex(tx.maxFeePerGas!), maxPriorityFeePerGas: hex(tx.maxPriorityFeePerGas!) };
    const parsed = parseSigningRequest({ op: 'evm_sign_transaction', address: tx.from, tx: full, signing: bound })!;
    const resolved = await resolveManagedSigning(parsed.context, parsed.request, { load: async (_flow, id) => env.load(id), managed: (_ecosystem, address) => address === f.owner, now: env.now });
    if (!resolved.ok) throw Object.assign(new Error(resolved.code), { code: 4100 });
    return env.send({ ...full, type: '0x2' });
  } };
  if (floFi) registerFloFiSigningTarget(provider);
  f.provider = provider; read = mount(c.provider, c.use); read(); await settle();
  await act(() => store.simulate()); expect(store.error).toBeNull();
  await act(() => store.review()); expect(store.error).toBeNull();
  return env;
}
const sends = () => seen.filter(entry => entry.method === 'eth_sendTransaction');
const run = () => store.record as { id: string; attempts: { step: string; state: string; transactionHash: string | null; note?: string | null }[] };
/** The refused attempt is closed with no transaction, in the state its own service records for it. */
function unsent(c: Case) {
  expect(run().attempts).toEqual([expect.objectContaining({ state: c.flow.endsWith('-aave') ? 'NOT_FOUND' : 'CANCELLED', transactionHash: null })]);
  if (c.flow.endsWith('-aave')) expect(store.record).toMatchObject({ notSubmitted: true });
}

beforeEach(() => {
  host = new HookHarness(); seen.length = 0; answer = null; prompt = null; f.failures = []; f.actions = {};
  const values = new Map<string, string>();
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) } });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); vi.restoreAllMocks(); resetNetworkCatalogs(); });

describe('P05: the store names its reviewed run at its one FloFi Wallet request', () => {
  it.each(CASES)('$name: every owner request, from the approval on, is bound to its run, and the server matcher accepts exactly it', async c => {
    const env = await start(c, true);
    for (const [index, step] of env.steps.entries()) {
      await act(() => store.execute());
      expect(store.error, step).toBeNull();
      expect(sends()).toHaveLength(index + 1);
      expect(sends()[index]!.bound).toEqual({ flow: c.flow, runId: run().id });
      expect(sends()[index]!.tx).not.toHaveProperty('gasPrice');
      expect(run().attempts.map(attempt => attempt.step)).toEqual(env.steps.slice(0, index + 1));
      expect(run().attempts.at(-1)!.transactionHash).toMatch(/^0x[0-9a-f]{64}$/);
    }
    // Nothing else is ever sent with a context left bound.
    expect(seen.filter(entry => entry.method !== 'eth_sendTransaction' && entry.bound)).toEqual([]);
    expect(takeFloFiSigning(f.provider as object)).toBeNull();
    expect(f.failures).toEqual([]);
  }, 30_000);
  it.each(CASES)('$name: another wallet is told nothing about the run', async c => {
    const env = await start(c, false);
    await act(() => store.execute());
    expect(store.error).toBeNull();
    expect(sends()).toHaveLength(1);
    expect(sends()[0]!.bound).toBeNull();
    // MASTER-003 P04: only an Aave Review whose tip could not be read keeps the legacy request it was reviewed with (this Base network answers none).
    expect('gasPrice' in sends()[0]!.tx).toBe(c.flow === 'base-aave');
    expect(run().attempts.map(attempt => attempt.step)).toEqual(env.steps.slice(0, 1));
  }, 30_000);
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P05): the store hands FloFi Wallet the tip its Review bound. MASTER-003 P04: and every other wallet, which used to be
  // asked for a legacy request at twice the network's gas price and paid all of it.
  it.each([['base-aave', 'baave', AAVE_V3_BASE, 70_000n], ['ethereum-aave', 'etaave', AAVE_V3_ETHEREUM, 70_000n], ['arbitrum-aave', 'araave', AAVE_V3_ARBITRUM, 0n]] as const)(
    '%s: FloFi Wallet and every other wallet are asked for the same reviewed request, tip and maximum, from the approval to the reconciled Supply', async (flow, prefix, p, tip) => {
      const asked: Record<string, Tx[]> = {};
      for (const kind of ['flofi', 'external'] as const) {
        host.unmount(); host = new HookHarness(); seen.length = 0;
        const env = await start(aaveCase(flow, prefix, p, '0x11170'), kind === 'flofi');
        for (const step of env.steps) { await act(() => store.execute()); expect(store.error, `${kind} ${step}`).toBeNull(); }
        const { verdict, review } = store.record as unknown as { verdict: string; review: { gasPrice: string; gasLimits: string[]; manifest: { gasBudgets: { maximumAmount: string }[] } } };
        expect(verdict, kind).toBe('RECONCILED');
        expect(sends()).toHaveLength(2);
        for (const { tx } of sends()) expect([BigInt(tx.maxFeePerGas!), BigInt(tx.maxPriorityFeePerGas!)]).toEqual([BigInt(review.gasPrice), tip]);
        // The maximum the Review showed is what the two requests can cost, and no gas limit was lowered for it (Base adds its bound for the L1 data fee).
        expect(sends().map(entry => BigInt(entry.tx.gas!))).toEqual(review.gasLimits.map(BigInt));
        expect(sends().reduce((sum, { tx }) => sum + BigInt(tx.gas!) * BigInt(tx.maxFeePerGas!), p.l1DataFee ? 10n ** 13n : 0n)).toBe(BigInt(review.manifest.gasBudgets[0]!.maximumAmount));
        asked[kind] = sends().map(entry => entry.tx);
      }
      // Another wallet assigns its own nonce and is never asked for a legacy price; everything else is the same request.
      expect(asked.external).toEqual(asked.flofi!.map(({ nonce, ...tx }) => { expect(nonce).toMatch(/^0x/); return tx; }));
      for (const tx of asked.external!) { expect(tx).not.toHaveProperty('gasPrice'); expect(tx).not.toHaveProperty('nonce'); }
    }, 60_000);
  it.each(CASES)('$name: a FloFi Wallet refusal keeps its own code, never "declined"; nothing was sent and the attempt is closed', async c => {
    for (const [index, [code, message]] of ([[4100, 'FLOFI_WALLET_NO_MATCHING_REVIEW'], [4200, 'FLOFI_WALLET_FLOW_NOT_SUPPORTED']] as const).entries()) {
      host.unmount(); host = new HookHarness(); seen.length = 0; f.failures = [];
      answer = { code, message };
      await start(c, true); await act(() => store.execute());
      expect(store.error).toBe(message);
      expect(f.failures).toEqual([expect.objectContaining({ code: c.refused[index], rejectionCode: code })]);
      unsent(c);
      expect(sends()).toHaveLength(1);
    }
  }, 30_000);
  it.each(CASES)('$name: the person declining (4001) is still a decline; another wallet\'s own 4100 is named as that wallet\'s refusal', async c => {
    answer = { code: 4001, message: 'FLOFI_WALLET_REJECTED' };
    await start(c, true); await act(() => store.execute());
    expect(store.error).toMatch(/_REJECTED$/); expect(store.error).not.toMatch(/^FLOFI/);
    host.unmount(); host = new HookHarness(); seen.length = 0; answer = { code: 4100, message: 'The requested account has not been authorized by the user.' };
    await start(c, false); await act(() => store.execute());
    expect(store.error).toBe(c.refused[0]);
    unsent(c);
  }, 30_000);
});

describe('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): a Review with too little time left to confirm in FloFi Wallet reserves nothing', () => {
  const REVIEWED = CASES.filter(c => !c.flow.endsWith('-aave'));
  it.each(REVIEWED)('$name: said before the attempt and its transaction number exist; another wallet is not held to it', async c => {
    for (const floFi of [true, false]) {
      host.unmount(); host = new HookHarness(); seen.length = 0; f.failures = [];
      await start(c, floFi);
      const { review } = store.record as { review: { expiresAt: string; deadlines?: { quoteExpiresAt: string } } };
      const until = Math.min(...[review.expiresAt, review.deadlines?.quoteExpiresAt].flatMap(at => at ? [Date.parse(at)] : []));
      const name = Object.keys(f.actions).find(key => key.endsWith('Begin'))!, begin = vi.fn(f.actions[name] as never);
      f.actions[name] = begin as never;
      vi.spyOn(Date, 'now').mockReturnValue(until - 25_000);
      await act(() => store.execute());
      if (floFi) { expect(store.error).toBe('FLOFI_WALLET_REVIEW_EXPIRING'); expect(begin).not.toHaveBeenCalled(); expect(run().attempts).toEqual([]); expect(sends()).toHaveLength(0); expect(f.failures).toEqual([]); }
      else expect(begin).toHaveBeenCalledOnce();
      vi.mocked(Date.now).mockRestore();
    }
  }, 30_000);
});

describe('P05: an Aave request FloFi Wallet refused is not the end of that wallet\'s Aave requests', () => {
  const AAVE = CASES.filter(c => c.flow.endsWith('-aave'));
  it.each(AAVE)('$name: refused or declined, then Simulate: the same request continues at its reserved nonce and is sent once', async c => {
    answer = { code: 4100, message: 'FLOFI_WALLET_EXECUTION_NOT_ENABLED' };
    await start(c, true); await act(() => store.execute());
    const refused = run().id;
    expect(store.error).toBe('FLOFI_WALLET_EXECUTION_NOT_ENABLED');
    answer = null;
    await act(() => store.simulate()); expect(store.error).toBeNull();
    expect(store.record).toMatchObject({ recoveryOf: refused, attempts: [] });
    await act(() => store.review()); await act(() => store.execute());
    expect(store.error).toBeNull();
    expect(run().attempts).toEqual([expect.objectContaining({ step: 'APPROVAL', transactionHash: expect.stringMatching(/^0x[0-9a-f]{64}$/) })]);
    // The Supply itself, declined after the confirmed approval: continued alone, the approval never asked again.
    answer = { code: 4001, message: 'FLOFI_WALLET_REJECTED' };
    await act(() => store.execute());
    expect(store.error).toMatch(/_REJECTED$/);
    answer = null;
    await act(() => store.simulate()); expect(store.error).toBeNull();
    await act(() => store.review()); await act(() => store.execute());
    expect(store.error).toBeNull();
    expect(run().attempts).toEqual([expect.objectContaining({ step: 'SUPPLY', transactionHash: expect.stringMatching(/^0x[0-9a-f]{64}$/) })]);
  }, 30_000);
  it.each(AAVE)('$name: a refused request the chain moved past is an ordinary new simulation', async c => {
    answer = { code: 4100, message: 'FLOFI_WALLET_NO_MATCHING_REVIEW' };
    await start(c, true); await act(() => store.execute());
    const refused = run().id;
    f.actions.supplyRecoverReview = async () => { throw new Error('SUPPLY_RECOVERY_STATE_CHANGED_OBSERVE_EXISTING'); };
    await act(() => store.simulate()); expect(store.error).toBeNull();
    expect(run().id).not.toBe(refused); expect(store.record).not.toHaveProperty('recoveryOf');
  }, 30_000);
  it.each(AAVE)('$name: too little of the Review left for FloFi Wallet: said before anything is reserved; another wallet is not held to it', async c => {
    for (const floFi of [true, false]) {
      host.unmount(); host = new HookHarness(); seen.length = 0; f.failures = [];
      await start(c, floFi);
      const expires = Date.parse((store.record as { review: { expiresAt: string } }).review.expiresAt), begin = vi.fn(f.actions.supplyBegin as never);
      f.actions.supplyBegin = begin as never;
      vi.spyOn(Date, 'now').mockReturnValue(expires - 25_000);
      await act(() => store.execute());
      if (floFi) { expect(store.error).toBe('FLOFI_WALLET_REVIEW_EXPIRING'); expect(begin).not.toHaveBeenCalled(); expect(run().attempts).toEqual([]); expect(sends()).toHaveLength(0); }
      else expect(begin).toHaveBeenCalledOnce();
      vi.mocked(Date.now).mockRestore();
    }
  }, 30_000);
});

describe('BUILD-FLOFI-EXECUTION-CONSISTENCY-001: concurrent operations of one page stay isolated', () => {
  /** The owner moves on to another operation: an edited workflow, simulated and accepted. */
  async function another() {
    f.workflow = { ...f.workflow as object, revision: (f.workflow as { revision: number }).revision + 1 }; read(); await settle();
    await act(() => store.simulate()); await act(() => store.review()); expect(store.error).toBeNull();
    return structuredClone(run());
  }
  // The page is free while a prompt is open (HOTFIX-WORKFLOW-CONCURRENCY-001).
  it.each(CASES.flatMap(c => [[c.name, 'a hash', c], [c.name, 'a refusal', c]] as const))('%s: %s given late by the wallet belongs to its own run, never to the one accepted meanwhile', async (_name, late, c) => {
    const env = await start(c, false), first = run().id, open = deferred<void>();
    prompt = open.promise; if (late === 'a refusal') answer = { code: 4001, message: 'User rejected the request.' };
    let done = false; const signing = store.execute().finally(() => { done = true; });
    await vi.waitFor(() => { read(); expect(sends()).toHaveLength(1); }, { timeout: 10_000 });
    const second = await another(); expect(second.id).not.toBe(first); expect(second.attempts).toEqual([]);
    open.resolve(); while (!done) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } await signing; await settle();
    // The accepted operation is untouched, with no other run's outcome over it; the first run's record holds what the wallet answered.
    expect(run()).toEqual(second); expect(store.error).toBeNull(); expect(sends()).toHaveLength(1);
    const [attempt] = (await env.load(first) as ReturnType<typeof run>).attempts;
    if (late === 'a hash') expect(attempt!.transactionHash).toMatch(/^0x[0-9a-f]{64}$/); else expect(attempt).toMatchObject({ transactionHash: null, state: c.flow.endsWith('-aave') ? 'NOT_FOUND' : 'CANCELLED' });
  }, 30_000);
  const action = (suffix: string) => Object.keys(f.actions).find(key => key.endsWith(suffix))!;
  it.each(CASES)('$name: an edit made during the hand-off never reaches the wallet', async c => {
    await start(c, false);
    const name = action('Handoff'), handoff = f.actions[name]!;
    f.actions[name] = (async (...args: never[]) => { const value = await handoff(...args); f.workflow = { ...f.workflow as object, revision: 9 }; read(); return value; }) as never;
    await act(() => store.execute());
    expect(sends()).toEqual([]); expect(store.error).toMatch(/_SEMANTIC_REVISION_CHANGED$/);
  }, 30_000);
  it.each(CASES)('$name: an Execute left over from the previous Review of the same plan is refused before anything is prepared', async c => {
    await start(c, false); const stale = store, first = run().id, name = action('Begin'), begin = vi.fn(f.actions[name]!);
    await act(() => store.simulate()); await act(() => store.review());
    const second = structuredClone(run()); expect(second.id).not.toBe(first); f.actions[name] = begin as never;
    await act(() => stale.execute());
    expect([begin.mock.calls.length, sends().length]).toEqual([0, 0]); expect(store.error).toMatch(/_REVIEW_REQUIRED$/); expect(run()).toEqual(second);
  }, 30_000);
  const aave = aaveCase('base-aave', 'baave', AAVE_V3_BASE);
  it.each([['', false], [', also after a reload', true]] as const)('Aave: a request declined after the same plan was simulated again is continued by the next simulation, at the nonce it holds%s', async (_name, reload) => {
    await start(aave, false); const first = run().id, open = deferred<void>(); prompt = open.promise; answer = { code: 4001, message: 'User rejected the request.' };
    let done = false; const signing = store.execute().finally(() => { done = true; });
    await vi.waitFor(() => { read(); expect(sends()).toHaveLength(1); }, { timeout: 10_000 });
    await act(() => store.simulate()); await act(() => store.review()); const second = structuredClone(run()); expect(second.id).not.toBe(first);
    open.resolve(); await vi.waitFor(() => { read(); expect(done).toBe(true); }, { timeout: 10_000 }); await signing; await settle();
    expect([run(), store.error]).toEqual([second, null]); prompt = null; answer = null;
    if (reload) { host.unmount(); host = new HookHarness(); read(); await vi.waitFor(() => { read(); expect(run()?.id).toBe(second.id); }, { timeout: 10_000 }); await settle(); }
    await act(() => store.simulate()); expect([store.error, store.record]).toEqual([null, expect.objectContaining({ recoveryOf: first, attempts: [], authorization: null })]);
    await act(() => store.review()); await act(() => store.execute());
    expect(store.error).toBeNull(); expect(sends()).toHaveLength(2); expect(run().attempts[0]!.transactionHash).toMatch(/^0x[0-9a-f]{64}$/);
  }, 30_000);
  it('Aave: a reload while the Supply waits in the wallet never reports the confirmed approval as that Supply', async () => {
    await start(aave, false); await act(() => store.execute());
    const id = run().id; expect(run().attempts).toEqual([expect.objectContaining({ step: 'APPROVAL', reconciled: true, transactionHash: expect.stringMatching(/^0x/) })]);
    prompt = new Promise(() => undefined); void store.execute(); await vi.waitFor(() => { read(); expect(sends()).toHaveLength(2); }, { timeout: 10_000 });
    const report = vi.fn(f.actions.supplyReport!); f.actions.supplyReport = report as never;
    host.unmount(); host = new HookHarness(); read(); await vi.waitFor(() => { read(); expect(run()?.id).toBe(id); }, { timeout: 10_000 }); await settle();
    expect(report).not.toHaveBeenCalled(); expect(run().attempts.at(-1)).toMatchObject({ step: 'SUPPLY', transactionHash: null });
  }, 30_000);
  it.each([routerCase('mainnet'), universalCase])('$name: an edit while a request is open asks once at most to withdraw the Review, not on every answer', async c => {
    await start(c, false); prompt = new Promise(() => undefined); void store.execute();
    await vi.waitFor(() => { read(); expect(sends()).toHaveLength(1); }, { timeout: 10_000 });
    const name = action('Invalidate'), invalidate = vi.fn(f.actions[name]!); f.actions[name] = invalidate as never;
    f.workflow = { ...f.workflow as object, revision: 9 }; read(); await settle(40);
    expect(invalidate.mock.calls.length).toBeLessThanOrEqual(1); expect(run().attempts).toHaveLength(1);
  }, 30_000);
  it('certified Router: a request prepared under a Review this page did not show never reaches the wallet', async () => {
    await start(routerCase('mainnet'), false); const begin = f.actions.routerBegin!;
    f.actions.routerBegin = (async (...args: never[]) => { const begun = await begin(...args) as { attempt: object }; return { ...begun, attempt: { ...begun.attempt, reviewCommitment: '0x' + '0'.repeat(64) } }; }) as never;
    await act(() => store.execute());
    expect(sends()).toEqual([]); expect(store.error).toBe('ROUTER_TRANSACTION_ARTIFACT_CHANGED');
  }, 30_000);
  describe('a bridge FloFi prepared with the certified Router, taken over from the bridge card', () => {
    /** What the bridge card authored, and its certified projection, which is what the Router simulates. */
    const authored = (amount: string) => createBridge(amount), projected = (amount: string) => certifiedBridgeCandidates(authored(amount) as never)[0]!.workflow;
    const createBridge = (amount: string) => ({ schemaVersion: '1.0.0', workflowId: 'wf-router', revision: 1, resourceEdges: [], nodes: [createUniversalBridgeNode('bridge', { sourceChain: 'eip155:8453', destinationChain: 'eip155:42161',
      inputAsset: { kind: 'TOKEN', address: USDC['eip155:8453'], decimals: 6 }, outputAsset: { kind: 'TOKEN', address: USDC['eip155:42161'], decimals: 6 }, amount, recipient: OWNER, slippageBps: 50, providers: ['across'],
      selection: 'BEST_MINIMUM_OUTPUT' })] });
    const c: Case = { ...routerCase('mainnet'), setup: async () => { const env = await routerCase('mainnet').setup(); f.workflow = projected('10000000'); return env; } };
    const adopt = (workflow: unknown, prepared: unknown) => (store as unknown as { adoptBridge(...args: unknown[]): Promise<void> }).adoptBridge(workflow, prepared, { account: f.owner, expiresAt: '2999-01-01T00:00:00.000Z' });
    it('the earlier bridge declined afterwards leaves no error on it', async () => {
      await start(c, false); const open = deferred<void>(); prompt = open.promise; answer = { code: 4001, message: 'User rejected the request.' };
      let done = false; const signing = store.execute().finally(() => { done = true; });
      await vi.waitFor(() => { read(); expect(sends()).toHaveLength(1); }, { timeout: 10_000 });
      const next = authored('11000000'), prepared = await f.actions.routerSimulate!('mainnet' as never, projected('11000000') as never, OWNER as never) as { id: string };
      f.workflow = next; read(); await settle(); await adopt(next, prepared); await settle(); expect(run().id).toBe(prepared.id);
      open.resolve(); await vi.waitFor(() => { read(); expect(done).toBe(true); }, { timeout: 10_000 }); await signing; await settle();
      expect([run().id, store.error, store.busy]).toEqual([prepared.id, null, false]);
    }, 30_000);
    it('the same bridge saved from before, still being read back and already requested, is not prepared a second time', async () => {
      await start(c, false); await act(() => store.execute()); const first = run().id, next = authored('10000000');
      const prepared = await f.actions.routerSimulate!('mainnet' as never, projected('10000000') as never, OWNER as never), status = f.actions.routerStatus!, answered = deferred<void>();
      f.actions.routerStatus = (async (...args: never[]) => { await answered.promise; return status(...args); }) as never;
      host.unmount(); host = new HookHarness(); f.workflow = next; read(); await settle(); expect(store.record).toBeNull();
      const taken = adopt(next, prepared).then(() => null, (cause: Error) => cause.message); await settle(); answered.resolve();
      expect(await taken).toBe('UNIVERSAL_SUBMISSION_UNKNOWN_OBSERVE_EXISTING'); await settle(); expect(run().id).toBe(first);
    }, 30_000);
  });
  it('universal bridge: FloFi Wallet answers late that the first Review expired; it is not re-quoted over the one accepted meanwhile', async () => {
    await start(universalCase, false); const open = deferred<void>(), refresh = vi.fn();
    prompt = open.promise; answer = { code: 4100, message: 'FLOFI_WALLET_REVIEW_EXPIRED' }; f.actions.universalRefresh = refresh as never;
    let done = false; const signing = store.execute().finally(() => { done = true; });
    await vi.waitFor(() => { read(); expect(sends()).toHaveLength(1); }, { timeout: 10_000 });
    const second = await another();
    open.resolve(); await vi.waitFor(() => { read(); expect(done).toBe(true); }, { timeout: 10_000 }); await signing; await settle();
    expect(run()).toEqual(second); expect(store.error).toBeNull(); expect(refresh).not.toHaveBeenCalled();
  }, 30_000);
  it('a refusal of the operation still shown is said, also while its status is being read', async () => {
    await start(uniswapCase, false); const open = deferred<void>(), reading = deferred<void>(), observe = f.actions.uniswapLiquidityObserve!;
    prompt = open.promise; answer = { code: 4001, message: 'User rejected the request.' };
    f.actions.uniswapLiquidityObserve = (async (...args: never[]) => { await reading.promise; return observe(...args); }) as never;
    let done = false; const signing = store.execute().finally(() => { done = true; });
    await vi.waitFor(() => { read(); expect(sends()).toHaveLength(1); }, { timeout: 10_000 });
    const status = (store as unknown as { observe(): Promise<void> }).observe(); await settle();
    open.resolve(); await vi.waitFor(() => { read(); expect(done).toBe(true); }, { timeout: 10_000 }); await signing; await settle();
    expect(store.error).toBe('UNISWAP_REJECTED'); unsent(uniswapCase);
    reading.resolve(); await status;
  }, 30_000);
  it('a hash FloFi did not receive stays in this browser after the unknown result is recorded, and a reload delivers it', async () => {
    await start(uniswapCase, false); const report = f.actions.uniswapLiquidityReport!; let lost = 0;
    f.actions.uniswapLiquidityReport = (async (...args: never[]) => { if ((args[1] as unknown as { kind: string }).kind === 'HASH') { lost++; throw new Error('NETWORK_LOST'); } return report(...args); }) as never;
    await act(() => store.execute());
    expect([lost, sends().length, store.error]).toEqual([1, 1, 'UNISWAP_SUBMISSION_UNKNOWN_OBSERVE_EXISTING']); expect(run().attempts[0]!.transactionHash).toBeNull();
    // The manual check reads a record without that hash (its request was not found by nonce yet): it is not a reason to forget it.
    f.actions.uniswapLiquidityObserve = f.actions.uniswapLiquidityStatus!; await act(() => (store as unknown as { observe(): Promise<void> }).observe());
    f.actions.uniswapLiquidityReport = report; host.unmount(); host = new HookHarness(); read();
    await vi.waitFor(() => { read(); expect(run()?.attempts[0]?.transactionHash).toMatch(/^0x[0-9a-f]{64}$/); }, { timeout: 10_000 });
    expect(sends()).toHaveLength(1);
  }, 30_000);
  it('universal bridge: the late answer that withdrew an edited Review never withdraws the one accepted after it', async () => {
    await start(universalCase, false);
    const invalidate = f.actions.universalInvalidate!, held = deferred<void>(); let asked = 0;
    f.actions.universalInvalidate = (async (...args: never[]) => { asked++; const value = await invalidate(...args); await held.promise; return value; }) as never;
    const second = await another(); expect(asked).toBe(1);
    held.resolve(); await settle();
    expect(run()).toEqual(second); expect(store.error).toBeNull();
  }, 30_000);
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11), observed in production: a 0.1 USDC → ETH swap on Base was reported as executed in Telegram while its card
 * on the web stayed "Execution in progress". The browser store runs here against the REAL swap service on the MOCKED in-memory Base chain, and the
 * durable worker's observation is played at every point where it can overtake the page's. The page must always end on the record every other surface
 * reads, by itself, with one wallet request and nothing ever sent again. No network, no real wallet.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UNISWAP_V3_BASE as UNI } from '@defi-workflow-engine/action-registry';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { HookHarness } from '../test-utils/hook-harness';
import { projectExecutionLifecycle } from '../domain/execution-lifecycle';
import { cryptoReviewContext } from '../domain/crypto-action-picker';
import { projectSimulation, simulationError } from '../domain/simulation-presentation';
import { OBSERVATION_DELAYS_MS, observationTransient } from '../domain/observation-schedule';
import { createSwapNode } from '../domain/swap-authoring';
import { baseAsset, baseCatalog } from '../server/base-mainnet.test-harness';
import { createPublicTestnetService, type PublicRun, type PublicTestnetService } from '../server/public-testnet-service';
import { createRobinhoodMockChain, mockCatalogRuntime, type RobinhoodMockChain } from '../server/robinhood-mainnet.test-harness';
import { FloFiProviderError } from '../wallet/flofi-evm-provider';
import { registerFloFiSigningTarget } from '../wallet/flofi-wallet-channel';

const OWNER = '0x1111111111111111111111111111111111111111', KEY = 'gryloo:public-testnet-execution-id';
type Observed = { ok: true; value: PublicRun } | { ok: false; code: string };
const f = vi.hoisted(() => ({ workflow: null as unknown, service: null as unknown, provider: null as unknown, calls: { begin: 0, observe: 0, status: 0, report: [] as string[] },
  /** What becomes of the page's next hash report: recorded with its answer lost, or never received (the tab was suspended, the network dropped). */
  report: 'normal' as 'normal' | 'answer lost' | 'not received', wallet: 'answers' as 'answers' | 'answer lost' | 'closed',
  /** Played before the page's next observation reaches the service (the worker's own observation, a lost read, a held lease). */
  before: [] as ((id: string) => Promise<Observed | void>)[] }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('./capability-snapshot', () => ({ deploymentCapability: async () => ({ testnet: false, catalogs: { 'eip155:8453': true } }) }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: f.workflow }, runtimeWorkflow: f.workflow, restoreWorkflow: () => undefined }) }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ session: async () => ({ account: OWNER, chainId: '0x2105' }), connect: async () => null, switchTo: async () => undefined }), injected: () => f.provider }));
vi.mock('../domain/settlement-sync', async original => ({ ...await original<typeof import('../domain/settlement-sync')>(), SETTLEMENT_SYNC_MS: 5 }));
vi.mock('../domain/observation-schedule', async original => {
  const real = await original<typeof import('../domain/observation-schedule')>();
  return { ...real, observeUntilSettled: <T,>(observe: () => Promise<T>, settled: (value: T) => boolean, options: object = {}) =>
    real.observeUntilSettled(observe, settled, { ...options, sleep: () => new Promise(resolve => setTimeout(resolve, 0)) }) };
});
vi.mock('../app/public-testnet-action', () => {
  const s = () => f.service as PublicTestnetService;
  const wrap = async (work: () => unknown): Promise<Observed> => { try { return { ok: true, value: await work() as PublicRun }; } catch (cause) { return { ok: false, code: (cause as Error).message }; } };
  return { publicPrepare: (workflow: SemanticWorkflow, owner?: string) => wrap(() => s().prepare(workflow, owner)), publicRefresh: (id: string) => wrap(() => s().refresh(id)),
    publicReview: (id: string, hash: string) => wrap(() => s().review(id, hash)), publicBegin: (id: string, owner: string) => { f.calls.begin++; return wrap(() => s().begin(id, owner)); },
    publicReport: async (id: string, attempt: string, result: { kind: string }) => {
      f.calls.report.push(result.kind); const lost = result.kind === 'HASH' ? f.report : 'normal'; if (result.kind === 'HASH') f.report = 'normal';
      if (lost === 'not received') throw new TypeError('Failed to fetch');
      const answer = await wrap(() => s().report(id, attempt, result as never));
      if (lost === 'answer lost') throw new TypeError('Failed to fetch');
      return answer;
    },
    publicObserve: async (id: string) => { f.calls.observe++; return await f.before.shift()?.(id) ?? wrap(() => s().observe(id)); },
    publicStatus: (id: string) => { f.calls.status++; return wrap(() => s().load(id)); } };
});
const { PublicTestnetProvider, publicFollowSettled, publicRunRegresses, publicSyncDue, usePublicTestnet } = await import('./public-testnet-store');

let host: HookHarness, store: ReturnType<typeof usePublicTestnet>, chain: RobinhoodMockChain, dir: string, storage: Map<string, string>, sent: string[], failBalances: number, down: boolean, pay: (weth: bigint) => void;
function Probe() { store = usePublicTestnet(); return null; }
const read = () => host.render(() => renderToStaticMarkup(<PublicTestnetProvider><Probe/></PublicTestnetProvider>));
async function until(condition: () => boolean, ms = 4_000) {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 2)); read(); }
  expect(condition()).toBe(true);
}
/** The card's own words for the run shown, from the lifecycle every web surface reads. */
const label = () => projectExecutionLifecycle(f.workflow as never, cryptoReviewContext('Base'), { kind: 'public', state: store } as never).label;
/** The durable worker's observation of the same run (what Telegram and the history then report). */
const worker = async (id: string) => { await (f.service as PublicTestnetService).observe(id); };
const visiblePage = () => vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));

beforeEach(() => {
  host = new HookHarness(); storage = new Map(); sent = []; failBalances = 0; down = false; f.before = []; f.calls = { begin: 0, observe: 0, status: 0, report: [] }; f.report = 'normal'; f.wallet = 'answers';
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined });
  vi.stubGlobal('window', { setInterval, clearInterval, setTimeout, clearTimeout });
  const catalog = baseCatalog(), usdc = baseAsset(catalog, 'USDC').address!, weth = baseAsset(catalog, 'WETH').address!;
  chain = createRobinhoodMockChain(catalog, { now: () => Date.now(), network: 'base' });
  pay = rate => { chain.addPool(usdc, weth, { fee: 500, liquidity: 10n ** 20n, rate: { [usdc]: rate, [weth]: 2_500_000n } }); };
  pay(400_000_000_000_000_000_000_000_000n);
  chain.fund(usdc, OWNER, 1_000_000_000n); chain.fundNative(OWNER, 10n ** 17n);
  chain.state.allowances.set(`${usdc}:${OWNER}:${UNI.router}`, 10n ** 12n);
  dir = mkdtempSync(join(tmpdir(), 'flofi-swap-follow-'));
  // `failBalances`: after a receipt was read, that many balance reads at its block are refused (a node that has not indexed the new block yet).
  let receipt = false;
  const rpc: typeof chain.rpc = async (method, params) => {
    if (down) throw new Error('PUBLIC_RPC_UNAVAILABLE');
    if (method === 'eth_getTransactionReceipt') receipt = true;
    if (receipt && method === 'eth_call' && failBalances > 0 && typeof params[1] === 'string' && params[1].startsWith('0x')) { failBalances--; throw new Error('PUBLIC_RPC_UNAVAILABLE'); }
    return chain.rpc(method, params);
  };
  f.service = createPublicTestnetService({ rpc: async () => { throw new Error('PUBLIC_NETWORK_UNAVAILABLE'); }, rpcs: { 'eip155:8453': rpc }, journalDir: dir, idPrefix: 'bas', catalog: mockCatalogRuntime(catalog) });
  f.provider = { on: () => undefined, removeListener: () => undefined, request: async ({ method, params }: { method: string; params?: unknown[] }) => {
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_accounts') return [OWNER];
    if (method === 'eth_sendTransaction') {
      if (f.wallet === 'closed') throw new Error('The wallet window closed');
      const hash = chain.apply((params as [never])[0]); sent.push(hash);
      if (f.wallet === 'answer lost') {
        // FloFi's server broadcast it for FloFi Wallet and recorded the hash (`floFiEvmBroadcast`); only the answer to this page was lost.
        const service = f.service as PublicTestnetService, run = service.load(store.run!.quote.executionId); service.report(run.quote.executionId, run.attempts.at(-1)!.attemptId, { kind: 'HASH', txHash: hash });
        throw new Error('FLOFI_WALLET_SUBMISSION_UNKNOWN');
      }
      return hash;
    }
    throw new Error('UNEXPECTED_WALLET_REQUEST ' + method);
  } };
  f.workflow = { schemaVersion: '1.0.0', workflowId: 'workflow-swap', revision: 1, resourceEdges: [], nodes: [createSwapNode('node-002', 'USDC_TO_WETH', '0.1', '50', cryptoReviewContext('Base'))] };
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }); });
/** Simulate and accept the Review; the wallet is asked by `store.execute()` only. */
async function reviewed() {
  read(); await until(() => store.availabilityKnown);
  store.simulate(); await until(() => store.run !== null && store.busy === null);
  store.review(); await until(() => store.run?.reviewedManifestHash === store.run?.quote.manifestHash && store.busy === null);
  return store.run!.quote.executionId;
}
const durable = (id: string) => (f.service as PublicTestnetService).load(id);

describe('P11: a swap’s card ends on the authoritative record, whoever reconciles it first', () => {
  it('the worker reconciles the swap before the page’s next check: the page shows it confirmed, not "in progress"', async () => {
    const id = await reviewed();
    // The page asked right after the worker had recorded the result: this answered an error before, and the card never moved again.
    f.before = [worker];
    store.execute(); await until(() => store.run?.outcome != null);
    expect(store.run).toEqual(durable(id));
    expect(label()).toBe('Execution confirmed');
    await until(() => !store.following);
    expect(store.error).toBeNull();
    expect(sent).toHaveLength(1); expect(f.calls).toMatchObject({ begin: 1, report: ['HASH'] });
  });
  it('momentary failures (the run held by the worker, a lost read, a suspended tab’s dropped request) do not end the follow', async () => {
    await reviewed();
    f.before = ['EXECUTION_BUSY', 'PUBLIC_RPC_UNAVAILABLE', 'PUBLIC_INTERNAL_ERROR', 'CLOUD_API_UNAVAILABLE'].map(code => async () => ({ ok: false as const, code }));
    f.before.push(async () => { throw new TypeError('Failed to fetch'); });
    store.execute(); await until(() => store.run?.outcome != null);
    expect(label()).toBe('Execution confirmed'); expect(store.error).toBeNull(); expect(sent).toHaveLength(1);
  });
  it('a receipt whose balances could not be read yet: confirmed on Base is still followed until its result is recorded', async () => {
    const id = await reviewed(); failBalances = 2;
    store.execute(); await until(() => store.run?.outcome != null);
    expect(store.run).toEqual(durable(id)); expect(label()).toBe('Execution confirmed'); expect(sent).toHaveLength(1);
  });
  it('a reload finds a confirmed swap whose result is not recorded yet: the page finishes it by itself, asking no wallet', async () => {
    const id = await reviewed(); f.before = Array.from({ length: OBSERVATION_DELAYS_MS.length + 1 }, () => async () => ({ ok: false as const, code: 'PUBLIC_RPC_UNAVAILABLE' }));
    store.execute(); await until(() => sent.length === 1 && store.error === 'SUBMISSION_RESULT_UNKNOWN');
    // The worker read the receipt, and its balance read failed: CONFIRMED with no result yet.
    failBalances = 1; await expect(worker(id)).rejects.toThrow('PUBLIC_RPC_UNAVAILABLE'); failBalances = 0;
    expect(durable(id)).toMatchObject({ outcome: null, attempts: [{ step: 'swap', state: 'CONFIRMED' }] });
    host.unmount(); host = new HookHarness(); storage.set(KEY, id);
    read(); await until(() => store.run?.outcome != null);
    expect(store).toMatchObject({ recoveryOnly: true, error: null }); expect(label()).toBe('Execution confirmed');
    expect(sent).toHaveLength(1); expect(f.calls.begin).toBe(1);
  });
  it('the page’s own follow ended: the durable record is re-read while the page is visible, and the notice is cleared', async () => {
    visiblePage();
    const id = await reviewed(); f.before = Array.from({ length: OBSERVATION_DELAYS_MS.length + 1 }, () => async () => ({ ok: false as const, code: 'PUBLIC_RPC_UNAVAILABLE' }));
    store.execute(); await until(() => store.error === 'SUBMISSION_RESULT_UNKNOWN' && !store.following);
    expect(label()).toBe('Execution in progress');
    const observed = f.calls.observe; await worker(id);
    await until(() => store.run?.outcome != null);
    expect(store.run).toEqual(durable(id)); expect(label()).toBe('Execution confirmed'); expect(store.error).toBeNull();
    // Only the durable record was read, and once it is final nothing is read again.
    expect(f.calls.observe).toBe(observed);
    const reads = f.calls.status; await new Promise(resolve => setTimeout(resolve, 40)); read();
    expect(f.calls.status).toBe(reads); expect(sent).toHaveLength(1);
  });
  it.each([['recorded, and only its answer was lost', 'answer lost'], ['never received', 'not received']] as const)('the hash report was %s: the page settles by itself, and the wallet is asked once', async (_name, report) => {
    visiblePage();
    const id = await reviewed(); f.report = report;
    store.execute(); await until(() => store.error === 'SUBMISSION_RESULT_UNKNOWN' && !store.busy);
    // The worker can only observe a run that has the hash: the page gives it the one it saved.
    await until(() => durable(id).attempts.at(-1)?.state !== 'PREPARED'); await worker(id);
    await until(() => store.run?.outcome != null);
    expect(store.run).toEqual(durable(id)); expect(label()).toBe('Execution confirmed'); expect(store.error).toBeNull();
    expect(sent).toHaveLength(1); expect(f.calls.begin).toBe(1); expect(f.calls.report).toEqual(report === 'not received' ? ['HASH', 'HASH'] : ['HASH']);
  });
  it('"Check status" records the saved hash first when FloFi never received it', async () => {
    const id = await reviewed(); f.report = 'not received';
    store.execute(); await until(() => store.error === 'SUBMISSION_RESULT_UNKNOWN' && !store.busy);
    store.observe(); await until(() => store.run?.outcome != null);
    expect(store.run).toEqual(durable(id)); expect(store.error).toBeNull(); expect(sent).toHaveLength(1);
  });
  it('FloFi Wallet: the answer of FloFi\'s own broadcast was lost; the hash the server recorded brings the result', async () => {
    visiblePage();
    const id = await reviewed(); f.wallet = 'answer lost';
    store.execute(); await until(() => store.error === 'SUBMISSION_RESULT_UNKNOWN' && !store.busy);
    await worker(id); await until(() => store.run?.outcome != null);
    expect(store.run).toEqual(durable(id)); expect(label()).toBe('Execution confirmed'); expect(store.error).toBeNull(); expect(sent).toHaveLength(1);
  });
  it('a wallet closed without an answer stays unresolved: the record is re-read, and nothing is sent or asked again', async () => {
    visiblePage();
    const id = await reviewed(); f.wallet = 'closed';
    store.execute(); await until(() => store.error === 'SUBMISSION_RESULT_UNKNOWN' && !store.busy);
    const reads = f.calls.status; await until(() => f.calls.status > reads + 2);
    expect(store.run).toEqual(durable(id)); expect(store.run?.attempts.at(-1)?.state).toBe('UNKNOWN'); expect(store.error).toBe('SUBMISSION_RESULT_UNKNOWN');
    expect(sent).toEqual([]); expect(f.calls).toMatchObject({ begin: 1, observe: 0, report: ['UNKNOWN'] });
  });
  it('a hidden page reads nothing; back in front it shows the result at once', async () => {
    visiblePage(); const page = (globalThis as unknown as { document: EventTarget & { visibilityState: string } }).document;
    const id = await reviewed(); f.before = Array.from({ length: OBSERVATION_DELAYS_MS.length + 1 }, () => async () => ({ ok: false as const, code: 'PUBLIC_RPC_UNAVAILABLE' }));
    page.visibilityState = 'hidden';
    store.execute(); await until(() => store.error === 'SUBMISSION_RESULT_UNKNOWN' && !store.following);
    await worker(id); const reads = f.calls.status; await new Promise(resolve => setTimeout(resolve, 30)); read();
    expect(f.calls.status).toBe(reads); expect(store.run?.outcome).toBeNull();
    page.visibilityState = 'visible'; page.dispatchEvent(new Event('visibilitychange'));
    await until(() => store.run?.outcome != null); expect(label()).toBe('Execution confirmed');
  });
  it('a reverted swap the worker recorded first is shown as failed, never as in progress, and is not sent again', async () => {
    await reviewed();
    f.before = [async id => { chain.state.receipts.set(sent[0]!, { ...chain.state.receipts.get(sent[0]!)!, status: '0x0', logs: [] }); await worker(id); }];
    store.execute(); await until(() => store.run?.attempts.at(-1)?.state === 'REVERTED');
    await until(() => !store.following);
    expect(label()).toBe('Execution needs attention'); expect(store.run!.outcome).toBeNull(); expect(sent).toHaveLength(1);
  });
  it('"Check status" on a run the worker already finished shows its result', async () => {
    const id = await reviewed(); f.before = Array.from({ length: OBSERVATION_DELAYS_MS.length + 1 }, () => async () => ({ ok: false as const, code: 'PUBLIC_RPC_UNAVAILABLE' }));
    store.execute(); await until(() => store.error === 'SUBMISSION_RESULT_UNKNOWN' && !store.following);
    await worker(id); store.observe(); await until(() => store.run?.outcome != null);
    expect(store.error).toBeNull(); expect(label()).toBe('Execution confirmed'); expect(sent).toHaveLength(1);
  });
});

describe('P11: which records settle a follow, and which answers may replace the one shown', () => {
  const run = (patch: Record<string, unknown>, state = 'PENDING', step = 'swap') => ({ quote: { executionId: 'bas-1', ownerReview: {} }, attempts: [{ step, state }], outcome: null, ...patch }) as unknown as PublicRun;
  it('a swap is settled by its recorded result, a revert or a divergence; a confirmed approval ends its own follow', () => {
    for (const state of ['HASH', 'PENDING', 'CONFIRMED']) expect(publicFollowSettled(run({}, state)), state).toBe(false);
    for (const settled of [run({ outcome: {} }, 'CONFIRMED'), run({ divergence: 'TRANSACTION_MISMATCH' }), run({}, 'REVERTED'), run({}, 'REJECTED'), run({}, 'CONFIRMED', 'approval'), run({ attempts: [] })])
      expect(publicFollowSettled(settled)).toBe(true);
    // An unclear wallet answer is not followed by observation (there is no hash yet), but the record may still get it: it is re-read, on every network.
    for (const state of ['PREPARED', 'UNKNOWN']) { expect(publicFollowSettled(run({}, state))).toBe(true); expect(publicSyncDue(run({}, state))).toBe(true); }
    expect(publicSyncDue(run({ quote: { executionId: 'bas-1' } }, 'UNKNOWN'))).toBe(true);
    for (const final of [run({}, 'REJECTED'), run({}, 'REVERTED'), run({ outcome: {} }, 'CONFIRMED'), run({ divergence: 'X' }, 'UNKNOWN'), run({}, 'CONFIRMED', 'approval')]) expect(publicSyncDue(final)).toBe(false);
  });
  it('an answer that arrives late never replaces a newer record', () => {
    const confirmed = run({ outcome: {} }, 'CONFIRMED');
    for (const late of [run({}, 'UNKNOWN'), run({}, 'HASH'), run({}, 'PENDING'), run({}, 'CONFIRMED')]) expect(publicRunRegresses(confirmed, late)).toBe(true);
    expect(publicRunRegresses(run({}, 'PENDING'), run({}, 'UNKNOWN'))).toBe(true);
    expect(publicRunRegresses(run({ divergence: 'X' }), run({}))).toBe(true);
    expect(publicRunRegresses(run({ attempts: [{ step: 'approval', state: 'CONFIRMED' }, { step: 'swap', state: 'PREPARED' }] }), run({}, 'CONFIRMED', 'approval'))).toBe(true);
    // Forward: a hash, a wallet's replacement of it, the next request, the result.
    for (const [before, after] of [[run({}, 'UNKNOWN'), run({}, 'HASH')], [run({}, 'PENDING'), run({}, 'HASH')], [run({}, 'CONFIRMED', 'approval'), run({ attempts: [{ step: 'approval', state: 'CONFIRMED' }, { step: 'swap', state: 'PREPARED' }] })],
      [run({}, 'CONFIRMED'), confirmed]] as const) expect(publicRunRegresses(before, after)).toBe(false);
  });
  it('tells a momentary failure from an answer about the run', () => {
    for (const code of ['EXECUTION_BUSY', 'JUPITER_BUSY', 'PUBLIC_INTERNAL_ERROR', 'SOLANA_RPC_RATE_LIMITED', 'SUPPLY_SERVICE_UNAVAILABLE', 'OBSERVATION_TIMEOUT', 'NetworkError when attempting to fetch resource.'])
      expect(observationTransient(new Error(code)), code).toBe(true);
    for (const code of ['EXECUTION_NOT_FOUND', 'TRANSACTION_MISMATCH', 'WRONG_PROVIDER_CHAIN', 'JUPITER_ID_INVALID']) expect(observationTransient(new Error(code)), code).toBe(false);
  });
});

describe('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): a swap FloFi Wallet cannot be asked to confirm in time', () => {
  it('too little of the Review left: nothing is begun and that wallet’s reason is shown; another wallet is not held to it', async () => {
    const id = await reviewed(); registerFloFiSigningTarget(f.provider as object);
    const until$ = Date.parse(store.run!.quote.expiresAt), now = vi.spyOn(Date, 'now').mockReturnValue(until$ - 25_000);
    try { store.execute(); for (let i = 0; i < 40 && !store.error; i++) { await new Promise(resolve => setTimeout(resolve, 2)); read(); } } finally { now.mockRestore(); }
    expect(store.error).toBe('FLOFI_WALLET_REVIEW_EXPIRING'); expect(f.calls.begin).toBe(0); expect(durable(id).attempts).toEqual([]); expect(sent).toEqual([]);
  });
  it('BUILD-FLOFI-EXECUTION-CONSISTENCY-001: an edit made while the request is prepared never reaches the wallet; the attempt ends as not sent, and a new simulation works', async () => {
    const id = await reviewed(), service = f.service as PublicTestnetService;
    f.service = { ...service, begin: async (...args: Parameters<PublicTestnetService['begin']>) => { const begun = await service.begin(...args); f.workflow = { ...f.workflow as object, revision: 2 }; read(); return begun; } };
    store.execute(); await until(() => store.error !== null);
    expect(store.error).toBe('REVIEW_REQUIRED'); expect(sent).toEqual([]); expect(f.calls.report).toEqual(['REJECTED']);
    expect(durable(id).attempts).toEqual([expect.objectContaining({ state: 'REJECTED', txHash: null })]);
    f.service = service; store.simulate(); await until(() => store.busy === null && store.run!.quote.executionId !== id); expect(store.error).toBeNull();
  });
  it('BUILD-FLOFI-EXECUTION-CONSISTENCY-001: the same, when that report is lost: the page still says that a new Review is needed, and nothing is sent', async () => {
    await reviewed(); const service = f.service as PublicTestnetService;
    f.service = { ...service, report: async () => { throw new Error('EXECUTION_BUSY'); }, begin: async (...args: Parameters<PublicTestnetService['begin']>) => { const begun = await service.begin(...args); f.workflow = { ...f.workflow as object, revision: 2 }; read(); return begun; } };
    store.execute(); await until(() => store.error !== null); expect(store.error).toBe('REVIEW_REQUIRED'); expect(sent).toEqual([]);
  });
  it('confirmed after the Review’s time: FloFi sent nothing, the run records the refusal, and a new simulation works', async () => {
    const id = await reviewed(), { request } = f.provider as { request: (input: { method: string }) => Promise<unknown> };
    f.provider = { ...f.provider as object, request: async (input: { method: string }) => { if (input.method === 'eth_sendTransaction') throw new FloFiProviderError(4100, 'FLOFI_WALLET_REVIEW_EXPIRED'); return request(input); } };
    store.execute(); await until(() => store.error !== null);
    expect(store.error).toBe('FLOFI_WALLET_REVIEW_EXPIRED'); expect(durable(id).attempts).toEqual([expect.objectContaining({ state: 'REJECTED', txHash: null })]);
    expect(sent).toEqual([]); expect(f.calls.report).toEqual(['REJECTED']);
    store.simulate(); await until(() => store.busy === null && store.run!.quote.executionId !== id); expect(store.error).toBeNull();
  });
});

describe('KAN-122: a USDC to WETH swap on Base whose request stopped just before the wallet', () => {
  const shown = () => projectSimulation(f.workflow as never, cryptoReviewContext('Base'), { kind: 'public', state: store } as never, Date.now());
  const accepted = () => store.run!.reviewedManifestHash === store.run!.quote.manifestHash;
  it('the network did not answer the last check: the accepted Review stays, and the same click sends it once', async () => {
    const id = await reviewed(); down = true;
    store.execute(); await until(() => store.requoted != null && store.busy === null);
    expect(store.error).toBeNull(); expect(store.requoted).toEqual({ code: 'PUBLIC_RPC_UNAVAILABLE', runId: id }); expect(accepted()).toBe(true);
    expect(sent).toEqual([]); expect(durable(id).attempts).toEqual([]);
    /* Ready to authorize, with its reason: never blocked. */ expect(shown().status).toBe('attention'); expect(JSON.stringify(shown().warnings)).toContain('The network did not answer the last check. This request was not sent. Try again.');
    down = false; store.execute(); await until(() => store.run?.outcome != null);
    expect(store.run!.quote.executionId).toBe(id); expect(store.requoted).toBeNull(); expect(sent).toHaveLength(1);
  });
  it('the price left the reviewed bounds: the new quote is shown for a new authorization, never sent under the old one nor simulated again by hand', async () => {
    const id = await reviewed(), before = store.run!.quote; pay(380_000_000_000_000_000_000_000_000n);
    store.execute(); await until(() => store.requoted != null && store.busy === null);
    expect(store.error).toBeNull(); expect(store.requoted).toEqual({ code: 'QUOTE_CHANGED_REVIEW_REQUIRED', runId: id }); expect(sent).toEqual([]);
    expect(store.run!.quote.manifestHash).not.toBe(before.manifestHash); expect(store.run!.reviewedManifestHash).toBeNull(); /* Ready to authorize, with its reason: never blocked. */ expect(shown().status).toBe('attention');
    // The new Review needs its own acceptance: another click on the old authority asks the wallet for nothing.
    store.execute(); await until(() => store.error === 'REVIEW_REQUIRED'); expect(sent).toEqual([]);
    store.review(); await until(accepted); store.execute(); await until(() => store.run?.outcome != null); expect(sent).toHaveLength(1);
  });
  it('a status that could not be read is told to who asked, and the request keeps its own reason', async () => {
    const id = await reviewed(); f.wallet = 'answer lost'; f.before = Array.from({ length: OBSERVATION_DELAYS_MS.length + 2 }, () => async () => ({ ok: false as const, code: 'PUBLIC_RPC_UNAVAILABLE' }));
    store.execute(); await until(() => store.error !== null && !store.busy && !store.following); const reason = store.error;
    f.before = [async () => ({ ok: false as const, code: 'PUBLIC_RPC_UNAVAILABLE' })];
    await expect(store.observe()).rejects.toThrow('PUBLIC_RPC_UNAVAILABLE'); await until(() => store.busy === null);
    expect(store.error).toBe(reason); expect(sent).toHaveLength(1); expect(durable(id).attempts).toHaveLength(1);
    store.simulate(); await until(() => store.error === 'ATTEMPT_ALREADY_ACTIVE');
    expect(simulationError('ATTEMPT_ALREADY_ACTIVE', 'public')).toBe('A transaction is already in progress. Check its result before trying again.'); expect(sent).toHaveLength(1);
  });
});

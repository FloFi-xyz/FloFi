// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicSwapAvailability as probePublicSwapAvailability } from '../app/public-testnet-action';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseRobinhoodStockTokenRegistry, robinhoodNetworkCatalog } from '@defi-workflow-engine/action-registry';
import { PublicTestnetProvider, usePublicTestnet } from './public-testnet-store';
import { publicSwapAvailability, publicBegin, publicBeginGasless, publicPrepare, publicRefresh, publicReport, publicReportGasless, publicReview, publicStatus, publicSubmitGasless } from '../app/public-testnet-action';
import type { PublicRun } from '../server/public-testnet-service';
import type { Workflow } from '../domain/initial-workflow';
import { initialEditor } from '../domain/editor';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { reviewFixture } from '../test-utils/review-fixture';
import { composeStrategy } from '../engine/strategy-engine';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../domain/asset-catalogs';
import { floFiRefusal, publicSwapMessage, rejected } from './public-testnet-store';
import { FloFiProviderError } from '../wallet/flofi-evm-provider';

// BUILD-FLOFI-PRODUCT-FIX-004 (P02): the page's capability snapshot asks the (mocked) action itself, on every call, as the store's own probe did.
vi.mock('./capability-snapshot', () => ({ deploymentCapability: (key: string) => key === 'publicSwapAvailability' ? probePublicSwapAvailability() : Promise.reject(new Error('CAPABILITY_UNAVAILABLE')) }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ sequence: false, probe: vi.fn(), workflow: null as Workflow | null, restore: vi.fn(), session: vi.fn(), provider: null as unknown, signature: null as Promise<string> | null, prompts: 0 }));
vi.mock('../domain/bridge-estimate', () => ({ checkFundedBridge: f.probe }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ sequence: f.sequence ? { steps: [], cursor: 0, finished: false } : null, state: { workflow: f.workflow }, runtimeWorkflow: f.workflow, restoreWorkflow: f.restore }) }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ session: f.session }), injected: () => f.provider }));
vi.mock('../wallet/zeroex-gasless-signing', () => ({ gaslessRequestMatches: () => true, signGaslessTypedData: () => { f.prompts++; return f.signature; } }));
vi.mock('../app/public-testnet-action', () => ({ publicSwapAvailability: vi.fn(), publicStatus: vi.fn(), publicPrepare: vi.fn(), publicRefresh: vi.fn(),
  publicReview: vi.fn(), publicBegin: vi.fn(), publicObserve: vi.fn(), publicReport: vi.fn(), publicBeginGasless: vi.fn(), publicSubmitGasless: vi.fn(), publicReportGasless: vi.fn() }));
let host: HookHarness, store: ReturnType<typeof usePublicTestnet>, run: PublicRun;
function Probe() { store = usePublicTestnet(); return null; }
const read = () => host.render(() => renderToStaticMarkup(<PublicTestnetProvider><Probe/></PublicTestnetProvider>));
async function settle() { for (let i = 0; i < 6; i++) await Promise.resolve(); read(); }
beforeEach(() => {
  vi.clearAllMocks(); f.sequence = false; f.provider = null; f.signature = null; f.prompts = 0; host = new HookHarness(); f.workflow = initialEditor().workflow;
  f.restore.mockImplementation(workflow => { f.workflow = workflow as Workflow; });
  const fixture = reviewFixture();
  if (fixture.source.kind !== 'public') throw Error('fixture');
  run = { ...fixture.source.state.run!, attempts: [{ step: 'approval', state: 'CONFIRMED' }] } as unknown as PublicRun;
  const values = new Map([['gryloo:public-testnet-execution-id', run.quote.executionId]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  vi.mocked(publicSwapAvailability).mockResolvedValue({ testnet: true, catalogs: {} });
  vi.mocked(publicStatus).mockResolvedValue({ ok: true, value: run });
  vi.mocked(publicRefresh).mockResolvedValue({ ok: true, value: { ...run, quote: { ...run.quote, manifestHash: 'fresh-manifest' }, reviewedManifestHash: null } });
  vi.mocked(publicReview).mockImplementation(async () => ({ ok: true, value: { ...run, reviewedManifestHash: 'fresh-manifest' } }));
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); resetNetworkCatalogs(); });

describe('public swap durable recovery and explicit fresh Review', () => {
  it('loads all swap availability in one action and preserves individual network results', async () => {
    vi.mocked(publicSwapAvailability).mockResolvedValue({ testnet: false, catalogs: { 'eip155:8453': true, 'eip155:42161': false } });
    read(); await settle(); read();
    expect(publicSwapAvailability).toHaveBeenCalledOnce();
    expect(store.availabilityKnown).toBe(true);
    expect(store.chainAvailable('eip155:8453')).toBe(true);
    expect(store.chainAvailable('eip155:42161')).toBe(false);
    expect(store.chainAvailable('eip155:84532')).toBe(false);
  });
  it('keeps availability closed if the authorized read fails', async () => {
    vi.mocked(publicSwapAvailability).mockRejectedValue(new Error('BETA_SIGN_IN_REQUIRED'));
    read(); await settle();
    expect(store.availabilityKnown).toBe(true);
    expect(store.chainAvailable('eip155:8453')).toBe(false);
    expect(store.chainAvailable('eip155:84532')).toBe(false);
  });
  it('prepares Arbitrum through the existing server action with the connected owner, without requesting a signature', async () => {
    const composed = composeStrategy({ action: 'swap', network: 'arbitrum-one', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' });
    if (!composed.ok) throw Error(composed.code);
    const workflow = composed.workflow as PublicRun['workflow'];
    f.workflow = workflow as Workflow;
    vi.mocked(publicStatus).mockResolvedValue({ ok: false, code: 'EXECUTION_NOT_FOUND' });
    vi.mocked(publicSwapAvailability).mockResolvedValue({ testnet: true, catalogs: { 'eip155:42161': true, 'eip155:4663': true } });
    f.session.mockResolvedValue({ account: '0x1111111111111111111111111111111111111111', chainId: '0xa4b1' });
    vi.mocked(publicPrepare).mockResolvedValue({ ok: true, value: { ...run, workflow, quote: { ...run.quote, chainId: 42161 } } });
    read(); await settle(); store.simulate(); await settle();
    expect(publicPrepare).toHaveBeenCalledExactlyOnceWith(composed.workflow, '0x1111111111111111111111111111111111111111');
    expect(publicBegin).not.toHaveBeenCalled(); expect(publicReport).not.toHaveBeenCalled();
  });
  // MASTER-003 P05: the network fee of a swap on Base is read for the wallet that pays it.
  it.each([['the connected wallet', { account: '0x1111111111111111111111111111111111111111', chainId: '0x1' }], ['no wallet', null]])('prepares a swap on Base for %s, silently and without a signature', async (_name, session) => {
    const composed = composeStrategy({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' });
    if (!composed.ok) throw Error(composed.code);
    const workflow = composed.workflow as PublicRun['workflow'];
    f.workflow = workflow as Workflow;
    vi.mocked(publicStatus).mockResolvedValue({ ok: false, code: 'EXECUTION_NOT_FOUND' });
    vi.mocked(publicSwapAvailability).mockResolvedValue({ testnet: true, catalogs: { 'eip155:8453': true } });
    f.session.mockResolvedValue(session);
    vi.mocked(publicPrepare).mockResolvedValue({ ok: true, value: { ...run, workflow, quote: { ...run.quote, chainId: 8453 } } });
    read(); await settle(); store.simulate(); await settle();
    expect(publicPrepare).toHaveBeenCalledExactlyOnceWith(composed.workflow, session?.account);
    expect(store.error).toBeNull(); expect(publicBegin).not.toHaveBeenCalled();
  });
  it('KAN-161 retires the earlier Base swap Review if the funded bridge becomes unavailable', async () => {
    const composed = composeStrategy({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' });
    if (!composed.ok) throw Error(composed.code);
    const workflow = composed.workflow as PublicRun['workflow'];
    f.workflow = workflow as Workflow; f.sequence = true;
    vi.mocked(publicStatus).mockResolvedValue({ ok: false, code: 'EXECUTION_NOT_FOUND' });
    vi.mocked(publicSwapAvailability).mockResolvedValue({ testnet: true, catalogs: { 'eip155:8453': true } });
    f.session.mockResolvedValue({ account: '0x1111111111111111111111111111111111111111', chainId: '0x2105' });
    vi.mocked(publicPrepare).mockResolvedValue({ ok: true, value: { ...run, workflow, attempts: [], quote: { ...run.quote, chainId: 8453 } } });
    f.probe.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('SEQUENCE_BRIDGE_REFUND_UNVERIFIED'));
    read(); await settle(); store.simulate(); await settle(); await settle();
    expect(store).toMatchObject({ retired: false, run: { workflow } });
    store.simulate(); await settle(); await settle();
    expect(store).toMatchObject({ retired: true, error: 'SEQUENCE_BRIDGE_REFUND_UNVERIFIED' });
    store.review(); await settle(); store.execute(); await settle();
    expect(publicReview).not.toHaveBeenCalled(); expect(publicBegin).not.toHaveBeenCalled();
  });
  it.each([['cannot serve its new minimum', false], ['still holds', true]])('KAN-122: a Base quote renewed at the last check is offered only when the bridge that follows %s', async (_name, holds) => {
    const composed = composeStrategy({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' });
    if (!composed.ok) throw Error(composed.code);
    const workflow = composed.workflow as PublicRun['workflow'], shown = { ...run, workflow, attempts: [], quote: { ...run.quote, chainId: 8453, expiresAt: new Date(Date.now() + 600_000).toISOString() } } as PublicRun;
    f.workflow = workflow as Workflow; f.sequence = true; f.provider = { request: vi.fn() };
    vi.mocked(publicStatus).mockResolvedValueOnce({ ok: false, code: 'EXECUTION_NOT_FOUND' }).mockResolvedValue({ ok: true, value: { ...shown, reviewedManifestHash: null, quote: { ...shown.quote, manifestHash: 'renewed', minimumOut: '1' } } });
    vi.mocked(publicSwapAvailability).mockResolvedValue({ testnet: true, catalogs: { 'eip155:8453': true } });
    f.session.mockResolvedValue({ account: '0x1111111111111111111111111111111111111111', chainId: '0x2105' });
    vi.mocked(publicPrepare).mockResolvedValue({ ok: true, value: shown }); vi.mocked(publicReview).mockResolvedValue({ ok: true, value: { ...shown, reviewedManifestHash: shown.quote.manifestHash } });
    vi.mocked(publicBegin).mockResolvedValue({ ok: false, code: 'QUOTE_CHANGED_REVIEW_REQUIRED' });
    f.probe.mockResolvedValueOnce(undefined); if (holds) f.probe.mockResolvedValueOnce(undefined); else f.probe.mockRejectedValueOnce(new Error('SEQUENCE_BRIDGE_UNAVAILABLE'));
    read(); await settle(); store.simulate(); await settle(); await settle(); store.review(); await settle(); store.execute(); await settle(); await settle(); await settle();
    expect(publicBegin).toHaveBeenCalledOnce(); expect(f.probe).toHaveBeenCalledTimes(2); expect(f.probe.mock.calls[1]![2]).toBe('1');
    if (holds) expect(store).toMatchObject({ retired: false, error: null, requoted: { code: 'QUOTE_CHANGED_REVIEW_REQUIRED' }, run: { reviewedManifestHash: null } }); else expect(store).toMatchObject({ retired: true, error: 'SEQUENCE_BRIDGE_UNAVAILABLE' });
  });
  it('deduplicates concurrent simulation clicks and does not adopt a superseded response', async () => {
    const composed = composeStrategy({ action: 'swap', network: 'arbitrum-one', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' });
    if (!composed.ok) throw Error(composed.code);
    const original = composed.workflow as Workflow;
    f.workflow = original;
    vi.mocked(publicStatus).mockResolvedValue({ ok: false, code: 'EXECUTION_NOT_FOUND' });
    vi.mocked(publicSwapAvailability).mockResolvedValue({ testnet: true, catalogs: { 'eip155:42161': true, 'eip155:4663': true } });
    f.session.mockResolvedValue({ account: '0x1111111111111111111111111111111111111111', chainId: '0xa4b1' });
    const delayed = deferred<Awaited<ReturnType<typeof publicPrepare>>>();
    vi.mocked(publicPrepare).mockReturnValueOnce(delayed.promise);
    read(); await settle(); store.simulate(); store.simulate(); await settle();
    expect(publicPrepare).toHaveBeenCalledTimes(1);
    const edited = { ...original, revision: original.revision + 1 };
    f.workflow = edited; read();
    delayed.resolve({ ok: true, value: { ...run, workflow: composed.workflow as PublicRun['workflow'] } });
    await settle();
    expect(store).toMatchObject({ busy: null, error: null, run: null });
    const newest: PublicRun = { ...run, workflow: edited as PublicRun['workflow'], quote: { ...run.quote, revision: edited.revision, chainId: 42161 } };
    vi.mocked(publicPrepare).mockResolvedValueOnce({ ok: true, value: newest });
    store.simulate(); await settle();
    expect(store.run).toEqual(newest);
    expect(publicPrepare).toHaveBeenCalledTimes(2);
    expect(publicBegin).not.toHaveBeenCalled(); expect(publicReport).not.toHaveBeenCalled();
  });
  it('retires a prepared Stock Token buy when the accepted revision sells the token', async () => {
    const registry = readFileSync(new URL('../../../../packages/action-registry/test/fixtures/robinhood-rhj-assets-2026-10-11.json', import.meta.url), 'utf8');
    registerNetworkCatalog(robinhoodNetworkCatalog(parseRobinhoodStockTokenRegistry(registry, '2026-10-11T02:00:00.000Z')));
    const buy = composeStrategy({ action: 'swap', network: 'robinhood', inputAsset: 'USDG', outputAsset: 'AAPL', amount: '10' });
    const sell = composeStrategy({ action: 'swap', network: 'robinhood', inputAsset: 'AAPL', outputAsset: 'USDG', amount: '0.25' });
    if (!buy.ok || !sell.ok) throw Error('STOCK_TOKEN_TEST_WORKFLOW_INVALID');
    const forward = buy.workflow as Workflow;
    const reverse = { ...forward, nodes: sell.workflow.nodes, revision: forward.revision + 1 } as Workflow;
    const account = '0x1111111111111111111111111111111111111111';
    f.workflow = forward;
    vi.mocked(publicStatus).mockResolvedValue({ ok: false, code: 'EXECUTION_NOT_FOUND' });
    vi.mocked(publicSwapAvailability).mockResolvedValue({ testnet: true, catalogs: { 'eip155:42161': true, 'eip155:4663': true } });
    f.session.mockResolvedValue({ account, chainId: '0x1237' });
    vi.mocked(publicPrepare).mockResolvedValueOnce({ ok: true, value: { ...run, attempts: [], workflow: buy.workflow as PublicRun['workflow'], quote: { ...run.quote, chainId: 4663 } } });
    read(); await settle(); store.simulate(); await settle();
    expect(store).toMatchObject({ retired: false, run: { workflow: forward } });

    f.workflow = reverse;
    read();
    expect(store.retired).toBe(true);
    store.review(); await settle();
    expect(store.error).toBe('REVIEW_REQUIRED');
    store.execute(); await settle();
    expect(store.error).toBe('REVIEW_REQUIRED');
    expect(publicReview).not.toHaveBeenCalled();
    expect(publicBegin).not.toHaveBeenCalled();

    vi.mocked(publicPrepare).mockResolvedValueOnce({ ok: true, value: { ...run, attempts: [], workflow: reverse as PublicRun['workflow'],
      quote: { ...run.quote, chainId: 4663, revision: reverse.revision } } });
    store.simulate(); await settle();
    expect(publicPrepare).toHaveBeenLastCalledWith(reverse, account);
    expect(store).toMatchObject({ retired: false, run: { workflow: reverse } });
    expect(publicBegin).not.toHaveBeenCalled();
    expect(publicReport).not.toHaveBeenCalled();
  });
  it('reports a browser-saved hash after an UNKNOWN wallet result during recovery', async () => {
    const attemptId = run.quote.executionId + '.swap.1', hash = '0x' + 'a'.repeat(64);
    run = { ...run, attempts: [{ step: 'swap', state: 'UNKNOWN', attemptId, txHash: null }] } as unknown as PublicRun;
    vi.mocked(publicStatus).mockResolvedValue({ ok: true, value: run });
    const saved = new Map([['gryloo:public-testnet-execution-id', run.quote.executionId], ['gryloo:public-testnet-execution-id:' + attemptId, hash]]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: vi.fn() });
    vi.mocked(publicReport).mockResolvedValue({ ok: true, value: run });
    read(); await settle();
    expect(publicReport).toHaveBeenCalledExactlyOnceWith(run.quote.executionId, attemptId, { kind: 'HASH', txHash: hash });
    expect(publicBegin).not.toHaveBeenCalled();
  });
  it('restores the recorded canonical workflow over the untouched template without granting execution authority', async () => {
    read(); await settle();
    expect(f.restore).toHaveBeenCalledExactlyOnceWith(run.workflow);
    expect(store).toMatchObject({ run, recoveryOnly: true, retired: true });
    expect(publicPrepare).not.toHaveBeenCalled(); expect(publicBegin).not.toHaveBeenCalled(); expect(publicReview).not.toHaveBeenCalled();
  });
  it('refreshes and reviews the existing run after confirmed approval, preserving its attempt', async () => {
    read(); await settle(); store.simulate(); await settle();
    expect(publicRefresh).toHaveBeenCalledExactlyOnceWith(run.quote.executionId); expect(publicPrepare).not.toHaveBeenCalled();
    expect(store).toMatchObject({ recoveryOnly: false, retired: false, run: { attempts: run.attempts, reviewedManifestHash: null } });
    store.review(); await settle();
    expect(publicReview).toHaveBeenCalledExactlyOnceWith(run.quote.executionId, 'fresh-manifest'); expect(publicBegin).not.toHaveBeenCalled();
  });
  it('KAN-145: an earlier swap stopped after its approval is never refreshed for another swap that has the same local id', async () => {
    // Every workflow FloFi composes for a link or an automation is `workflow-local`, revision 1: the id says nothing about which swap it is.
    const composed = composeStrategy({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '7' }), earlier = composeStrategy({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '50' });
    if (!composed.ok || !earlier.ok) throw Error('STRATEGY_FIXTURE_INVALID'); expect(composed.workflow.workflowId).toBe(earlier.workflow.workflowId);
    run = { ...run, workflow: earlier.workflow as PublicRun['workflow'] }; vi.mocked(publicStatus).mockResolvedValue({ ok: true, value: run }); f.workflow = composed.workflow as Workflow;
    const fresh = { ...run, attempts: [], workflow: composed.workflow as PublicRun['workflow'], quote: { ...run.quote, executionId: 'another-run' } }; vi.mocked(publicPrepare).mockResolvedValue({ ok: true, value: fresh });
    read(); await settle();
    // Nothing of the earlier purchase is in flight, so this one shows no restored execution, progress or "changed" state before it is simulated.
    expect(store).toMatchObject({ run: null, recoveryOnly: false, retired: false, error: null });
    store.simulate(); await settle();
    expect(publicRefresh).not.toHaveBeenCalled(); expect(publicPrepare).toHaveBeenCalledTimes(1); expect(store).toMatchObject({ error: null, retired: false, run: { quote: { executionId: 'another-run' } } }); expect(publicBegin).not.toHaveBeenCalled();
  });
  it('KAN-145: an earlier swap whose transaction may still settle keeps blocking another purchase, and the approved one comes back with its own workflow', async () => {
    const other = composeStrategy({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '7' }); if (!other.ok) throw Error(other.code);
    const own = run.workflow;
    run = { ...run, attempts: [{ step: 'approval', state: 'CONFIRMED' }, { step: 'swap', state: 'UNKNOWN' }] } as unknown as PublicRun; vi.mocked(publicStatus).mockResolvedValue({ ok: true, value: run });
    f.workflow = other.workflow as Workflow; read(); await settle();
    expect(store).toMatchObject({ recoveryOnly: true, retired: true, run: { quote: { executionId: run.quote.executionId } } });
    store.simulate(); await settle();
    expect(store.error).toBe('ATTEMPT_ALREADY_ACTIVE'); expect(publicPrepare).not.toHaveBeenCalled(); expect(publicRefresh).not.toHaveBeenCalled();
    host.unmount(); host = new HookHarness();
    run = { ...run, attempts: [{ step: 'approval', state: 'CONFIRMED' }] } as unknown as PublicRun; vi.mocked(publicStatus).mockResolvedValue({ ok: true, value: run });
    read(); await settle(); expect(store.run).toBeNull();
    f.workflow = own as Workflow; read(); expect(store).toMatchObject({ recoveryOnly: true, run: { quote: { executionId: run.quote.executionId } } });
    store.simulate(); await settle(); expect(publicRefresh).toHaveBeenCalledExactlyOnceWith(run.quote.executionId);
  });
  it('KAN-145: another purchase opened in the same visit does not show the one that stopped after its approval; an edit of that one still does', async () => {
    const other = composeStrategy({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '7' }), own = composeStrategy({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '50' });
    if (!other.ok || !own.ok) throw Error('STRATEGY_FIXTURE_INVALID');
    vi.mocked(publicStatus).mockResolvedValue({ ok: false, code: 'EXECUTION_NOT_FOUND' });
    f.workflow = own.workflow as Workflow; vi.mocked(publicPrepare).mockResolvedValueOnce({ ok: true, value: { ...run, workflow: own.workflow as PublicRun['workflow'] } });
    read(); await settle(); store.simulate(); await settle(); expect(store).toMatchObject({ retired: false, run: { workflow: own.workflow } });
    f.workflow = { ...own.workflow, revision: 2 } as Workflow; read(); expect(store).toMatchObject({ retired: true, run: { workflow: own.workflow } });
    f.workflow = other.workflow as Workflow; read(); expect(store).toMatchObject({ retired: false, run: null });
    store.review(); await settle(); store.execute(); await settle(); expect(store.error).toBe('REVIEW_REQUIRED'); expect(publicReview).not.toHaveBeenCalled(); expect(publicBegin).not.toHaveBeenCalled();
  });
  it('KAN-145: the same purchase with its fields in another order is read again before a second run, and never prepared once its swap was requested', async () => {
    const reordered = JSON.parse(JSON.stringify(run.workflow, (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value)) as Workflow;
    f.workflow = reordered; read(); await settle(); expect(store.run).toBeNull();
    vi.mocked(publicStatus).mockResolvedValue({ ok: true, value: { ...run, attempts: [...run.attempts, { step: 'swap', state: 'PENDING' }] } as unknown as PublicRun });
    store.simulate(); await settle(); await settle();
    expect(store).toMatchObject({ error: 'ATTEMPT_ALREADY_ACTIVE', recoveryOnly: true, run: { quote: { executionId: run.quote.executionId } } });
    expect(publicPrepare).not.toHaveBeenCalled(); expect(publicRefresh).not.toHaveBeenCalled();
  });
  it('does not overwrite an owner edit while the status response is pending', async () => {
    const response = deferred<Awaited<ReturnType<typeof publicStatus>>>(); vi.mocked(publicStatus).mockReturnValue(response.promise);
    read(); f.workflow = reviewFixture().workflow; read(); response.resolve({ ok: true, value: run }); await settle();
    expect(f.restore).not.toHaveBeenCalled(); expect(store.recoveryOnly).toBe(true); expect(publicBegin).not.toHaveBeenCalled();
  });
  it.each([['may still settle', [{ step: 'swap', state: 'UNKNOWN' }]], ['is finished with', []]] as const)('BUILD-FLOFI-EXECUTION-CONSISTENCY-001: a saved swap that %s, still being read, decides before a new one is prepared and never takes its place', async (_name, attempts) => {
    const composed = composeStrategy({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '7' }); if (!composed.ok) throw Error(composed.code);
    run = { ...run, attempts } as unknown as PublicRun; f.workflow = composed.workflow as Workflow;
    const response = deferred<Awaited<ReturnType<typeof publicStatus>>>(); vi.mocked(publicStatus).mockReturnValue(response.promise);
    const fresh = { ...run, attempts: [], workflow: composed.workflow as PublicRun['workflow'], quote: { ...run.quote, executionId: 'fresh-run' } }; vi.mocked(publicPrepare).mockResolvedValue({ ok: true, value: fresh });
    read(); await settle(); store.simulate(); await settle();
    expect(store.busy).not.toBeNull(); expect(publicPrepare).not.toHaveBeenCalled();
    response.resolve({ ok: true, value: run }); await vi.waitFor(() => { read(); expect(store.busy).toBeNull(); });
    expect(publicStatus).toHaveBeenCalledTimes(1);
    if (attempts.length) { expect(publicPrepare).not.toHaveBeenCalled(); expect(store).toMatchObject({ error: 'ATTEMPT_ALREADY_ACTIVE', run: { quote: { executionId: run.quote.executionId } } }); }
    else { expect(publicPrepare).toHaveBeenCalledTimes(1); expect(store).toMatchObject({ error: null, retired: false, recoveryOnly: false, run: { quote: { executionId: 'fresh-run' } } }); }
  });
  it('BUILD-FLOFI-EXECUTION-CONSISTENCY-001: an edit made while the saved swap is still being read ends that simulation; the plan it started with is never mixed with the new one', async () => {
    const plan = (amount: string) => { const composed = composeStrategy({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount }); if (!composed.ok) throw Error(composed.code); return composed.workflow as Workflow; };
    run = { ...run, attempts: [] } as unknown as PublicRun; f.workflow = plan('7');
    const response = deferred<Awaited<ReturnType<typeof publicStatus>>>(); vi.mocked(publicStatus).mockReturnValue(response.promise);
    read(); await settle(); store.simulate(); await settle(); f.workflow = plan('8'); read(); await settle();
    response.resolve({ ok: true, value: run }); await vi.waitFor(() => { read(); expect(store.busy).toBeNull(); });
    expect(publicPrepare).not.toHaveBeenCalled(); expect(store.error).toBeNull();
  });
  describe('BUILD-FLOFI-EXECUTION-CONSISTENCY-001: a swap edited or replaced after Execute', () => {
    const owner = '0x1111111111111111111111111111111111111111', signed = '0x' + '1'.repeat(130);
    const edit = async () => { f.workflow = { ...f.workflow!, revision: 2 }; read(); await settle(); };
    const reported = () => vi.mocked(publicReportGasless).mock.calls.length, submits = () => vi.mocked(publicSubmitGasless).mock.calls.length;
    /** A swap simulated and accepted; for a gasless one, its wallet prompt open (`approval`: the first of two). */
    async function accepted(gasless: { readonly approval: object | null } | null) {
      f.session.mockResolvedValue({ account: owner, chainId: '0x14a34' }); f.provider = { request: async ({ method }: { method: string }) => method === 'eth_chainId' ? '0x14a34' : [owner] };
      vi.mocked(publicStatus).mockResolvedValue({ ok: false, code: 'EXECUTION_NOT_FOUND' });
      const prepared = { ...run, attempts: [], workflow: f.workflow, reviewedManifestHash: null, quote: { ...run.quote, executionId: 'reviewed-run', manifestHash: 'manifest', expiresAt: '2999-01-01T00:00:00.000Z',
        ...gasless ? { gas: { mechanism: 'ZEROX_GASLESS_SWAP' } } : {} } } as unknown as PublicRun;
      vi.mocked(publicPrepare).mockResolvedValue({ ok: true, value: prepared }); vi.mocked(publicReview).mockResolvedValue({ ok: true, value: { ...prepared, reviewedManifestHash: 'manifest' } });
      vi.mocked(publicBeginGasless).mockResolvedValue({ ok: true, value: { attempt: { attemptId: 'g1', state: 'SIGNING' }, approval: gasless?.approval ?? null, trade: {} } } as never);
      vi.mocked(publicReportGasless).mockResolvedValue({ ok: false, code: 'DOUBLE' }); vi.mocked(publicSubmitGasless).mockResolvedValue({ ok: false, code: 'ZEROX_DOUBLE' });
      read(); await settle(); store.simulate(); await settle(); store.review(); await settle(); expect(store).toMatchObject({ error: null, run: { reviewedManifestHash: 'manifest' } });
      const signature = deferred<string>(); f.signature = signature.promise;
      if (gasless) { store.execute(); await vi.waitFor(() => { read(); expect(store.signing).toBe(true); }); }
      return signature;
    }
    it.each([['edited', 0], ['simulated again', 0], ['untouched', 1]] as const)('0x Gasless, %s while the wallet was open: submitted only if it is still the one shown', async (meanwhile, expected) => {
      const signature = await accepted({ approval: null });
      if (meanwhile === 'edited') await edit();
      if (meanwhile === 'simulated again') { vi.mocked(publicPrepare).mockReturnValue(new Promise(() => undefined)); store.simulate(); await settle(); expect(publicPrepare).toHaveBeenCalledTimes(2); }
      signature.resolve(signed); await vi.waitFor(() => { read(); expect(submits() + reported()).toBe(1); }); await settle();
      expect(submits()).toBe(expected); if (meanwhile !== 'simulated again') expect(store.error).toBe(expected ? 'ZEROX_DOUBLE' : 'REVIEW_REQUIRED');
      if (!expected) expect(publicReportGasless).toHaveBeenCalledExactlyOnceWith('reviewed-run', 'g1', { kind: 'ABANDONED' });
    });
    it('0x Gasless, edited during the first of two prompts: the second is never opened', async () => {
      const signature = await accepted({ approval: {} }); expect(f.prompts).toBe(1);
      await edit(); signature.resolve(signed); await vi.waitFor(() => { read(); expect(store.error).toBe('REVIEW_REQUIRED'); });
      expect([f.prompts, submits()]).toEqual([1, 0]); expect(publicReportGasless).toHaveBeenCalledExactlyOnceWith('reviewed-run', 'g1', { kind: 'ABANDONED' });
    });
    it('0x Gasless, being submitted: no other swap is prepared beside it', async () => {
      const signature = await accepted({ approval: null }); vi.mocked(publicSubmitGasless).mockReturnValue(new Promise(() => undefined));
      signature.resolve(signed); await vi.waitFor(() => { read(); expect(submits()).toBe(1); }); await settle(); store.simulate(); await settle();
      expect(store.error).toBe('ATTEMPT_ALREADY_ACTIVE'); expect(publicPrepare).toHaveBeenCalledTimes(1); expect(store.run!.gasless!.at(-1)!.state).toBe('SUBMITTING');
    });
    it('edited while the wallet session is read: nothing is prepared, so no nonce is reserved', async () => {
      await accepted(null);
      const session = deferred<{ account: string; chainId: string }>(); f.session.mockReturnValue(session.promise);
      store.execute(); await settle(); await edit(); session.resolve({ account: owner, chainId: '0x14a34' }); await vi.waitFor(() => { read(); expect(store.error).toBe('REVIEW_REQUIRED'); });
      expect(publicBegin).not.toHaveBeenCalled();
    });
  });
  it('does not replace a non-template workflow that was already open on mount', async () => {
    f.workflow = reviewFixture().workflow; read(); await settle(); expect(f.restore).not.toHaveBeenCalled();
  });
  it('keeps uncertain submission closed after recovery and refuses a duplicate preparation', async () => {
    run = { ...run, attempts: [{ step: 'swap', state: 'UNKNOWN' }] } as unknown as PublicRun;
    vi.mocked(publicStatus).mockResolvedValue({ ok: true, value: run });
    read(); await settle(); store.simulate(); await settle();
    // BUILD-FLOFI-E2E-RELIABILITY-001: the store keeps the code (the chat and Review classify codes); the panel shows its sentence.
    expect(store.error).toBe('ATTEMPT_ALREADY_ACTIVE');
    expect(publicSwapMessage(store.error!)).toContain('transaction is already in progress');
    expect(publicPrepare).not.toHaveBeenCalled(); expect(publicRefresh).not.toHaveBeenCalled(); expect(publicBegin).not.toHaveBeenCalled();
  });
});

describe('wallet outcomes (BUILD-FLOFI-AUTH-WALLETS-001)', () => {
  it('treats a FloFi Wallet refusal proven before any signature as a rejection, and everything else unclear as unknown', () => {
    for (const code of ['FLOFI_WALLET_REVIEW_EXPIRED', 'FLOFI_WALLET_NONCE_MISMATCH', 'FLOFI_WALLET_FEE_TOO_HIGH', 'FLOFI_WALLET_NO_MATCHING_REVIEW']) {
      expect(floFiRefusal(new FloFiProviderError(4100, code))).toBe(code);
      expect(rejected(new FloFiProviderError(4100, code))).toBe(true);
    }
    expect(rejected({ code: 4001 })).toBe(true);
    // Not proven before signing: a 4100 with another code, an already-signed attempt, or a plain failure after FloFi Wallet may have signed.
    expect(rejected(new FloFiProviderError(4100, 'SOMETHING_ELSE'))).toBe(false);
    expect(rejected(new FloFiProviderError(4100, 'FLOFI_WALLET_ALREADY_SIGNED'))).toBe(false);
    expect(rejected(new Error('FLOFI_WALLET_SUBMISSION_UNKNOWN'))).toBe(false);
    expect(rejected({ code: 4100 })).toBe(false);
  });
});

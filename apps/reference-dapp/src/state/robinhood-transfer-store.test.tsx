// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the EVM transfer store's Execute against the real transfer service on the MOCKED in-process
 * chain (server actions delegate to it), with a scripted EIP-1193 owner wallet. After the owner's one wallet confirmation the store keeps
 * observing (read-only) until the transfer's outcome is final, without a manual "Check confirmation"; a reload with a submitted transfer resumes
 * that follow; nothing is ever begun, handed off or sent again. Loopback only: the chain is an in-process model and nothing is broadcast.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createNativeTransferNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { createRobinhoodTransferChain, TRANSFER_OWNER, type TransferChain } from '../../e2e/robinhood-transfer-harness.mjs';
import { createRobinhoodTransferService, type RobinhoodTransferService, type TransferRecord } from '../server/robinhood-transfer-service';
import { OBSERVATION_DELAYS_MS } from '../domain/observation-schedule';
import { transferMessageKey } from '../domain/transfer-message';
import { registerFloFiSigningTarget } from '../wallet/flofi-wallet-channel';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
type Observed = { ok: true; value: TransferRecord } | { ok: false; code: string };
const f = vi.hoisted(() => ({
  workflow: null as unknown, service: null as unknown, provider: null as unknown, owner: '',
  /** Delays the shared observation schedule asked for (the real loop runs; only its waiting is skipped). */
  sleeps: [] as number[],
  calls: { begin: 0, handoff: 0, report: [] as string[], observe: 0, failure: 0 },
  /** Runs after every real observation (the test chain mines a block per observation). */
  afterObserve: null as (() => Promise<unknown> | void) | null,
  /** A scripted answer for the next observation instead of the service's. */
  nextObserve: [] as Observed[],
  /** No connected wallet session (`wallet.session()` answers null), and how often the wallet selector was opened (`wallet.connect()`). */
  noSession: false, connects: 0, messages: [] as string[][],
}));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ runtimeWorkflow: f.workflow }) }));
vi.mock('./build009-wallet-store', () => ({
  useBuild009Wallet: () => ({ account: f.owner, chainId: '0xb626', session: async () => f.noSession ? null : ({ account: f.owner, chainId: '0xb626' }),
    connect: async () => { f.connects++; return null; }, switchTo: async () => undefined }),
  injected: () => f.provider,
}));
// BUILD-V2-002: the durable re-read runs only where a test provides `document`; its 15 s cadence is shortened here so a test can watch it.
vi.mock('../domain/settlement-sync', async original => ({ ...await original<typeof import('../domain/settlement-sync')>(), SETTLEMENT_SYNC_MS: 5 }));
vi.mock('../domain/observation-schedule', async original => {
  const real = await original<typeof import('../domain/observation-schedule')>();
  return { ...real, observeUntilSettled: <T,>(observe: () => Promise<T>, settled: (value: T) => boolean, options: { readonly active?: () => boolean } = {}) =>
    real.observeUntilSettled(observe, settled, { ...options, sleep: async ms => { f.sleeps.push(ms); await new Promise(resolve => setTimeout(resolve, 0)); } }) };
});
vi.mock('../app/robinhood-transfer-action', () => {
  const svc = () => f.service as RobinhoodTransferService;
  const wrap = async <T,>(work: () => Promise<T>) => { try { return { ok: true as const, value: await work() }; } catch (cause) { return { ok: false as const, code: (cause as Error).message }; } };
  return {
    transferSimulate: (workflow: SemanticWorkflow, account: string) => wrap(() => svc().simulate(workflow, account)),
    transferReview: (id: string, commitment: string, workflow: SemanticWorkflow) => wrap(() => svc().review(id, commitment, workflow)),
    transferInvalidate: (id: string) => wrap(() => svc().invalidate(id)),
    transferRecoverReview: (id: string) => wrap(() => svc().recoverReview(id)),
    transferBegin: (id: string, account: string, workflow: SemanticWorkflow) => { f.calls.begin++; return wrap(() => svc().begin(id, account, workflow)); },
    transferHandoff: (id: string) => { f.calls.handoff++; return wrap(() => svc().handoff(id)); },
    transferReport: (id: string, result: Parameters<RobinhoodTransferService['report']>[1]) => { f.calls.report.push(result.kind); return wrap(() => svc().report(id, result)); },
    transferWalletFailure: (id: string, diagnostic: Parameters<RobinhoodTransferService['walletFailure']>[1]) => { f.calls.failure++; return wrap(() => svc().walletFailure(id, diagnostic)); },
    transferObserve: async (id: string) => {
      f.calls.observe++;
      const scripted = f.nextObserve.shift(); if (scripted) return scripted;
      const observed = await wrap(() => svc().observe(id)); await f.afterObserve?.(); return observed;
    },
    transferStatus: (id: string) => wrap(() => svc().load(id)),
  };
});
vi.mock('../app/transfer-message-action', () => {
  /** What was asked for a transfer's message, with that transfer's own verdict at that moment. */
  const note = (kind: string) => async ({ runId }: { runId: string }) => { f.messages.push([kind, runId, (await (f.service as RobinhoodTransferService).load(runId)).verdict]); return { ok: true, value: null }; };
  return { attachTransferMessage: note('attached'), confirmTransferMessage: note('confirmed') };
});
// Imported after the mocks.
const { setTransferMessage } = await import('./transfer-message-draft');
const { RobinhoodTransferProvider, useRobinhoodTransfer, transferFollowSettled, transferFollowable, transferObservationTransient, adoptTransferRead } = await import('./robinhood-transfer-store');

const POINTER = 'gryloo:rh-demo-001:transfer';
const workflow = (): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'rh-follow', revision: 1, resourceEdges: [],
  nodes: [createNativeTransferNode('node-002', { chain: 'eip155:46630', amount: '1000000000000', recipient: 'CONNECTED_OWNER' })] });
let host: HookHarness, store: ReturnType<typeof useRobinhoodTransfer>, chain: TransferChain, values: Map<string, string>;
/** Every wallet request method, in order: the proof that `eth_sendTransaction` happens exactly once. */
const requests: string[] = [];
/** `awaiting`: the submitted transfer still needs its confirmations when the wallet returns the hash (the chain then mines one block per observation). */
const wallet = { awaiting: false, /** The prompt, left open until the test answers it. */ prompt: null as null | Promise<void>, declines: false };
/** Each distinct (run, attempt state, error) the store presented, in order. */
const shown: string[] = [];
function Probe() {
  store = useRobinhoodTransfer();
  const r = store.record, entry = r ? `${r.id.slice(0, 4)}:${r.attempt?.state ?? 'none'}:${r.verdict}:${r.error ?? ''}` : 'none';
  if (shown.at(-1) !== entry) shown.push(entry);
  return null;
}
const read = () => host.render(() => renderToStaticMarkup(<RobinhoodTransferProvider><Probe/></RobinhoodTransferProvider>));
async function settle(rounds = 20) { for (let i = 0; i < rounds; i++) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } }
/** Runs one store action, rendering on every turn until it finished (so each record the store presented is seen), then settles. */
async function act(action: () => Promise<void>) {
  let finished = false; const done = action().finally(() => { finished = true; });
  while (!finished) { await new Promise(resolve => setTimeout(resolve, 0)); read(); }
  await done; await settle();
}
/** Renders until `check` holds (bounded by time, not turns, so a loaded CI machine does not cut a slow but correct follow short). */
async function until(check: () => boolean) { const deadline = Date.now() + 15_000; while (!check() && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 2)); read(); } read(); }
const sends = () => requests.filter(method => method === 'eth_sendTransaction').length;
const mineOnObserve = () => { f.afterObserve = () => chain.rpc('MOCK_mine', [1]); };

beforeEach(async () => {
  host = new HookHarness(); requests.length = 0; shown.length = 0; wallet.awaiting = false; wallet.prompt = null; wallet.declines = false;
  f.sleeps = []; f.calls = { begin: 0, handoff: 0, report: [], observe: 0, failure: 0 }; f.afterObserve = null; f.nextObserve = []; f.noSession = false; f.connects = 0;
  f.owner = TRANSFER_OWNER;
  chain = createRobinhoodTransferChain();
  f.service = createRobinhoodTransferService({ rpc: chain.rpc, journalDir: await mkdtemp(join(tmpdir(), 'flofi-transfer-store-')), provenance: 'MOCKED' });
  f.workflow = workflow();
  f.provider = { request: async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
    requests.push(method);
    if (method === 'eth_accounts') return [TRANSFER_OWNER];
    if (method === 'eth_chainId') return '0xb626';
    if (method === 'eth_getTransactionCount') return chain.rpc('eth_getTransactionCount', params);
    if (method === 'eth_sendTransaction') {
      await wallet.prompt; if (wallet.declines) throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
      const hash = await chain.rpc('MOCK_submit', [params[0]]);
      // The model mines the transfer with its confirmations at once; `awaiting` leaves it in its block, still awaiting two confirmations.
      if (wallet.awaiting) chain.state.block -= 3;
      return hash;
    }
    throw new Error('MOCK_WALLET_METHOD_DENIED');
  } };
  values = new Map<string, string>();
  vi.stubGlobal('window', { localStorage: { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v) } });
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

async function authorized() {
  read(); await settle();
  await act(() => store.simulate());
  await act(() => store.review());
  expect(store.record?.authorization).toBe(store.record?.review.commitment);
  expect(store.retired).toBe(false);
}
/** A transfer the wallet sent before the browser closed: the server holds it as SUBMITTING, only the browser pointer knows its hash. */
async function sentBeforeReload() {
  const service = f.service as RobinhoodTransferService, w = f.workflow as SemanticWorkflow;
  const simulated = await service.simulate(w, TRANSFER_OWNER), record = await service.review(simulated.id, simulated.review.commitment, w);
  const begun = await service.begin(record.id, TRANSFER_OWNER, w); await service.handoff(record.id);
  const hash = await chain.rpc('MOCK_submit', [begun.transaction]) as string; chain.state.block -= 3;
  values.set(POINTER, JSON.stringify({ id: record.id, hash }));
  return { id: record.id, hash };
}

describe('BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the transfer is followed to its final outcome after one wallet confirmation', () => {
  it('keeps observing read-only until the transfer is reconciled, with no further owner action and one wallet submission', async () => {
    await authorized();
    wallet.awaiting = true; mineOnObserve();
    await act(() => store.execute());
    // Two observations still awaited confirmations; the third reconciled. Nobody clicked "Check confirmation" (store.observe was never called).
    expect(f.calls.observe).toBe(3);
    expect(f.sleeps).toEqual([2_000, 2_000]);
    expect(store.record).toMatchObject({ verdict: 'RECONCILED', error: null, attempt: { state: 'CONFIRMED', reconciled: true } });
    expect(store.record?.evidence?.bundle).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED' });
    expect(shown.filter(entry => entry.endsWith(':PENDING:PENDING:AWAITING_CONFIRMATIONS'))).toHaveLength(1);
    expect(shown.at(-1)).toMatch(/:CONFIRMED:RECONCILED:$/);
    expect(store).toMatchObject({ busy: false, error: null, signing: false });
    // Strictly read-only after the hash: one begin, one hand-off, one HASH report, one wallet submission.
    expect(sends()).toBe(1);
    expect(f.calls).toMatchObject({ begin: 1, handoff: 1, report: ['HASH'], failure: 0 });
    expect(chain.transactions).toHaveLength(1);
  });

  it('a transfer that confirms at once is reconciled by the first observation and not followed further', async () => {
    await authorized();
    await act(() => store.execute());
    expect(f.calls.observe).toBe(1);
    expect(f.sleeps).toEqual([]);
    expect(store.record?.verdict).toBe('RECONCILED');
    expect(sends()).toBe(1);
  });

  it('stops on a divergent verdict (reverted transfer) and never resends', async () => {
    await authorized();
    chain.state.fault = 'revert';
    await act(() => store.execute());
    expect(store.record).toMatchObject({ verdict: 'DIVERGENT', attempt: { state: 'REVERTED' } });
    expect(f.calls.observe).toBe(1);
    expect(sends()).toBe(1);
    expect(f.calls.begin).toBe(1);
  });

  // BUILD-V2-002 (intentional change): one momentary failure used to end the follow with "The last request could not complete" and leave a
  // confirmed transfer "in progress" until the owner pressed Check status (production 2026-12-09, Base). It no longer ends the follow.
  it('BUILD-V2-002: a momentary observation failure does not end the follow; the transfer reconciles by itself, sent once, with no error', async () => {
    await authorized();
    wallet.awaiting = true;
    mineOnObserve();
    f.nextObserve = [{ ok: false, code: 'TRANSFER_SERVICE_UNAVAILABLE' }, { ok: false, code: 'TRANSFER_BUSY' }];
    await act(() => store.execute());
    await until(() => store.record?.verdict === 'RECONCILED');
    expect(store.record?.verdict).toBe('RECONCILED');
    expect(store.record?.attempt).toMatchObject({ state: 'CONFIRMED', reconciled: true });
    expect(store.error).toBeNull();
    expect(f.calls.observe).toBeGreaterThan(2);
    expect(sends()).toBe(1);
    expect(f.calls.begin).toBe(1);
    expect(f.calls.handoff).toBe(1);
  });

  it('a follow whose every observation fails keeps the honest pending transfer, says it is unknown (never "nothing sent"), and the manual check still works', async () => {
    await authorized();
    wallet.awaiting = true;
    // Every observation of the bounded schedule fails: the follow ends (it never asks forever) with the unknown outcome.
    f.nextObserve = Array.from({ length: OBSERVATION_DELAYS_MS.length + 1 }, () => ({ ok: false as const, code: 'TRANSFER_SERVICE_UNAVAILABLE' }));
    await act(() => store.execute());
    expect(f.calls.observe).toBe(OBSERVATION_DELAYS_MS.length + 1);
    expect(store.error).toBe('TRANSFER_SUBMISSION_UNKNOWN_OBSERVE_EXISTING');
    expect(store.record?.attempt).toMatchObject({ state: 'PENDING', reconciled: false });
    expect(store.record?.attempt?.transactionHash).toMatch(/^0x[0-9a-f]{64}$/);
    // The existing manual check stays available; it is only unnecessary in the normal case.
    chain.state.block += 2;
    await act(() => store.observe());
    expect(store.record?.verdict).toBe('RECONCILED');
    expect(store.error).toBeNull();
    expect(sends()).toBe(1);
    expect(f.calls.begin).toBe(1);
  });

  it('a simulation FloFi starts by itself never opens the wallet selector; the owner\'s own Simulate still does (final wallet-execution review)', async () => {
    read(); await settle();
    f.noSession = true;
    await act(() => store.simulate({ interactive: false }));
    expect(f.connects).toBe(0);
    expect(store.error).toBe('TRANSFER_WALLET_REQUIRED');
    expect(store.record).toBeNull();
    expect(requests).toEqual([]);
    // The owner's own click asks for the wallet as before (the double declines).
    await act(() => store.simulate());
    expect(f.connects).toBe(1);
    expect(store.error).toBe('TRANSFER_WALLET_REQUIRED');
    // With a connected session the non-interactive simulation proceeds read-only.
    f.noSession = false;
    await act(() => store.simulate({ interactive: false }));
    expect(f.connects).toBe(1);
    expect(store.error).toBeNull();
    expect(store.record?.review.commitment).toBeTruthy();
    expect(sends()).toBe(0);
  });

  it('a classified observation code keeps its own meaning and ends the follow (a rate limit is momentary and does not, BUILD-V2-002)', async () => {
    await authorized();
    wallet.awaiting = true;
    f.nextObserve = [{ ok: false, code: 'TRANSFER_RPC_RATE_LIMITED' }, { ok: false, code: 'TRANSFER_HASH_DIVERGENT' }];
    await act(() => store.execute());
    expect(f.calls.observe).toBe(2);
    expect(store.error).toBe('TRANSFER_HASH_DIVERGENT');
    expect(store.record?.attempt?.state).toBe('PENDING');
  });
});

describe('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): a transfer FloFi Wallet did not sign says that wallet\'s reason', () => {
  /** The same MOCKED provider, whose one send is refused as an EIP-1193 wallet refuses it. */
  const refusing = (code: number, message: string, floFi = true) => {
    const { request } = f.provider as { request: (input: { method: string }) => Promise<unknown> };
    const provider = { request: async (input: { method: string }) => { if (input.method !== 'eth_sendTransaction') return request(input); requests.push(input.method); throw Object.assign(new Error(message), { code }); } };
    if (floFi) registerFloFiSigningTarget(provider);
    f.provider = provider;
  };
  it.each([
    ['confirmed too late', 4100, 'FLOFI_WALLET_REVIEW_EXPIRED', true, 'FLOFI_WALLET_REVIEW_EXPIRED'], ['its sign-in ended', 4100, 'FLOFI_WALLET_SIGN_IN_REQUIRED', true, 'FLOFI_WALLET_SIGN_IN_REQUIRED'],
    ['the person cancelled', 4001, 'FLOFI_WALLET_REJECTED', true, 'TRANSFER_REJECTED'], ['another wallet refused', 4100, 'The requested account has not been authorized by the user.', false, 'TRANSFER_REJECTED'],
  ] as const)('%s: nothing was sent, the run records it, and the same transfer can be prepared again', async (_name, code, message, floFi, shownCode) => {
    refusing(code, message, floFi); await authorized(); await act(() => store.execute());
    expect(store.error).toBe(shownCode);
    // The run keeps its own closed code: the server accepts no other.
    expect(store.record).toMatchObject({ notSubmitted: true, verdict: 'PENDING', error: 'TRANSFER_REJECTED', walletDiagnostic: { rejectionCode: code }, attempt: { transactionHash: null } });
    expect(sends()).toBe(1); const refused = store.record!.id, nonce = store.record!.attempt!.nonce;
    await act(() => store.recoverReview());
    expect(store.error).toBeNull(); expect(store.record).toMatchObject({ recoveryOf: refused, attempt: null }); expect(store.record!.review.nonce).toBe(nonce);
  });
  it('too little of the Review left: said before the transfer reserves its transaction number; another wallet is not held to it', async () => {
    for (const floFi of [true, false]) {
      host.unmount(); host = new HookHarness(); values.clear(); f.calls.begin = 0;
      if (floFi) registerFloFiSigningTarget(f.provider as object); else f.provider = { request: (f.provider as { request: unknown }).request };
      await authorized();
      vi.spyOn(Date, 'now').mockReturnValue(Date.parse(store.record!.review.expiresAt) - 25_000);
      try { await act(() => store.execute()); } finally { vi.mocked(Date.now).mockRestore(); }
      if (floFi) { expect(store.error).toBe('FLOFI_WALLET_REVIEW_EXPIRING'); expect(f.calls.begin).toBe(0); expect(store.record!.attempt).toBeNull(); } else expect(f.calls.begin).toBe(1);
    }
  });
});

describe('BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a reload with a submitted transfer resumes the follow', () => {
  it('reports the saved hash once, then follows read-only until reconciled; nothing is begun, handed off or sent', async () => {
    const { id, hash } = await sentBeforeReload();
    mineOnObserve();
    read(); await until(() => store.record?.verdict === 'RECONCILED');
    expect(store.record).toMatchObject({ id, verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', transactionHash: hash, reconciled: true } });
    expect(f.calls.report).toEqual(['HASH']);
    expect(f.calls.observe).toBe(3);
    expect(f.sleeps).toEqual([2_000, 2_000]);
    expect(f.calls).toMatchObject({ begin: 0, handoff: 0, failure: 0 });
    expect(requests).toEqual([]);
    expect(chain.transactions).toHaveLength(1);
  });

  it('a recovered run that is already final, or has no hash, is not followed', async () => {
    const { id } = await sentBeforeReload();
    chain.state.block += 2; await (f.service as RobinhoodTransferService).report(id, { kind: 'HASH', hash: JSON.parse(values.get(POINTER)!).hash });
    await (f.service as RobinhoodTransferService).observe(id);
    // Recovery reads storage asynchronously: wait for the recovered record itself (a fixed number of
    // event-loop turns was not enough on a loaded CI runner) rather than a fixed settle.
    read(); await until(() => store.record?.id === id); await settle();
    expect(store.record?.verdict).toBe('RECONCILED');
    expect(f.calls.observe).toBe(0);
    // An uncertain request without a hash stays for the explicit observation (the e2e lost-response contract), not an automatic follow.
    host.unmount(); host = new HookHarness();
    const service = f.service as RobinhoodTransferService, w = f.workflow as SemanticWorkflow;
    const simulated = await service.simulate(w, TRANSFER_OWNER), second = await service.review(simulated.id, simulated.review.commitment, w);
    await service.begin(second.id, TRANSFER_OWNER, w); await service.handoff(second.id); await service.report(second.id, { kind: 'UNKNOWN' });
    values.set(POINTER, JSON.stringify({ id: second.id }));
    read(); await until(() => store.record?.id === second.id); await settle();
    expect(store.record).toMatchObject({ id: second.id, attempt: { state: 'SUBMISSION_RESULT_UNKNOWN', transactionHash: null } });
    expect(f.calls.observe).toBe(0);
  });

  it('stops following when the provider unmounts', async () => {
    await sentBeforeReload();
    read(); await until(() => f.calls.observe >= 2);
    host.unmount();
    const seen = f.calls.observe;
    await settle(40);
    expect(f.calls.observe).toBeLessThanOrEqual(seen + 1);
    const after = f.calls.observe;
    await settle(40);
    expect(f.calls.observe).toBe(after);
    expect(requests).toEqual([]);
  });

  it('never replaces a newer run with the followed run\'s observation', async () => {
    const { id } = await sentBeforeReload();
    read(); await until(() => f.calls.observe >= 1);
    expect(store.record?.id).toBe(id);
    // The owner starts a new, separate transfer while the earlier one is still being followed (a pending transfer never blocks a new simulation).
    await act(() => store.simulate());
    const newer = store.record!;
    expect(newer.id).not.toBe(id);
    const seen = f.calls.observe;
    await settle(40);
    expect(store.record?.id).toBe(newer.id);
    expect(f.calls.observe).toBeLessThanOrEqual(seen + 1);
    expect(requests.filter(method => method === 'eth_sendTransaction')).toEqual([]);
  });
});

describe('BUILD-V2-002: a confirmed transfer reaches the card without "Check status" (production 2026-12-09, Base Send)', () => {
  /** A visible page: the durable re-read (`status`, never an observation) is active. */
  const visiblePage = () => {
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', { ...(globalThis as unknown as { window: object }).window, setInterval, clearInterval });
  };
  const failing = (code: string) => Array.from({ length: OBSERVATION_DELAYS_MS.length + 1 }, () => ({ ok: false as const, code }));
  it('stale frontend: the follow ended unsettled, the worker reconciles later, and the page adopts the durable record and clears the error', async () => {
    visiblePage();
    await authorized();
    wallet.awaiting = true;
    // The page's whole follow fails (the provider refused every read), as in production.
    f.nextObserve = failing('PUBLIC_RPC_UNAVAILABLE');
    await act(() => store.execute());
    expect(store.error).toBe('TRANSFER_SUBMISSION_UNKNOWN_OBSERVE_EXISTING');
    expect(store.record?.attempt).toMatchObject({ state: 'PENDING', reconciled: false });
    const id = store.record!.id, observed = f.calls.observe;
    // The durable worker (another process) reconciles the run once the chain and the provider answer.
    await chain.rpc('MOCK_mine', [3]);
    expect((await (f.service as RobinhoodTransferService).observe(id)).verdict).toBe('RECONCILED');
    await until(() => store.record?.verdict === 'RECONCILED');
    expect(store.record).toMatchObject({ id, verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', reconciled: true } });
    expect(store.error).toBeNull();
    // Only the durable record was read: the page observed nothing more, and nothing was begun, handed off or sent again.
    expect(f.calls.observe).toBe(observed);
    expect(sends()).toBe(1);
    expect(f.calls).toMatchObject({ begin: 1, handoff: 1 });
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): sent, but its hash never reached this page: the worker finds it by its number and the page shows it by itself', async () => {
    visiblePage(); await authorized();
    // The wallet (or FloFi, for FloFi Wallet) sent it; only the answer was lost.
    const { request } = f.provider as { request: (input: { method: string }) => Promise<unknown> };
    f.provider = { request: async (input: { method: string }) => { const answer = await request(input); if (input.method === 'eth_sendTransaction') throw new Error('The connection was closed'); return answer; } };
    await act(() => store.execute());
    expect(store.error).toBe('TRANSFER_SUBMISSION_UNKNOWN_OBSERVE_EXISTING'); expect(store.record?.attempt).toMatchObject({ state: 'SUBMISSION_RESULT_UNKNOWN', transactionHash: null });
    const id = store.record!.id, observed = f.calls.observe;
    expect((await (f.service as RobinhoodTransferService).observe(id)).verdict).toBe('RECONCILED');
    await until(() => store.record?.verdict === 'RECONCILED');
    expect(store.record).toMatchObject({ id, verdict: 'RECONCILED' }); expect(store.error).toBeNull();
    expect(f.calls.observe).toBe(observed); expect(sends()).toBe(1);
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): a hash whose report never arrived stays in this browser through every re-read', async () => {
    visiblePage(); await authorized();
    const service = f.service as RobinhoodTransferService, load = vi.fn(service.load);
    f.service = { ...service, load, report: async () => { throw new Error('TRANSFER_SERVICE_UNAVAILABLE'); } };
    await act(() => store.execute());
    expect(store.error).toBe('TRANSFER_SUBMISSION_UNKNOWN_OBSERVE_EXISTING'); expect(store.record?.attempt?.transactionHash).toBeNull();
    const saved = JSON.parse(values.get(POINTER)!) as { hash?: string }; expect(saved.hash).toMatch(/^0x[0-9a-f]{64}$/);
    await until(() => load.mock.calls.length > 2);
    expect(JSON.parse(values.get(POINTER)!)).toEqual({ id: store.record!.id, hash: saved.hash }); expect(sends()).toBe(1);
  });
  it('a hidden page does not read; it adopts the reconciled record once visible again', async () => {
    visiblePage();
    const doc = (globalThis as unknown as { document: EventTarget & { visibilityState: string } }).document;
    await authorized();
    wallet.awaiting = true;
    f.nextObserve = failing('TRANSFER_SERVICE_UNAVAILABLE');
    await act(() => store.execute());
    const id = store.record!.id;
    doc.visibilityState = 'hidden';
    await chain.rpc('MOCK_mine', [3]); await (f.service as RobinhoodTransferService).observe(id);
    await settle(40);
    expect(store.record?.verdict).toBe('PENDING');
    doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange'));
    await until(() => store.record?.verdict === 'RECONCILED');
    expect(store.record?.verdict).toBe('RECONCILED');
    expect(sends()).toBe(1);
  });
  it('refresh during reconciliation: the resumed follow keeps going through momentary failures and reconciles; nothing is sent', async () => {
    const { id, hash } = await sentBeforeReload();
    mineOnObserve();
    f.nextObserve = [{ ok: false, code: 'PUBLIC_RPC_UNAVAILABLE' }, { ok: false, code: 'TRANSFER_BUSY' }, { ok: false, code: 'OBSERVATION_TIMEOUT' }];
    read(); await until(() => store.record?.verdict === 'RECONCILED');
    expect(store.record).toMatchObject({ id, verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', transactionHash: hash, reconciled: true } });
    expect(store.error).toBeNull();
    expect(f.calls).toMatchObject({ begin: 0, handoff: 0, failure: 0 });
    expect(requests).toEqual([]);
    expect(chain.transactions).toHaveLength(1);
  });
  it('a reverted transfer stays reverted: the follow ends on it and no re-read replaces it', async () => {
    visiblePage();
    await authorized();
    // A momentary failure first; the next observation reads the reverted receipt.
    f.nextObserve = [{ ok: false, code: 'PUBLIC_RPC_UNAVAILABLE' }];
    chain.state.fault = 'revert';
    await act(() => store.execute());
    await until(() => store.record?.verdict === 'DIVERGENT');
    expect(store.record).toMatchObject({ verdict: 'DIVERGENT', attempt: { state: 'REVERTED' } });
    expect(f.calls.observe).toBe(2);
    await settle(20);
    expect(store.record?.verdict).toBe('DIVERGENT');
    expect(sends()).toBe(1);
  });
});

describe('BUILD-V2-002: which observation failures the follow outlasts, and which durable reads it adopts', () => {
  it('momentary: unanswered reads, the worker holding the run, a timed-out or abandoned read, an unclassified browser failure', () => {
    for (const code of ['PUBLIC_RPC_UNAVAILABLE', 'PUBLIC_RPC_RESPONSE_INVALID', 'TRANSFER_SERVICE_UNAVAILABLE', 'TRANSFER_RPC_RATE_LIMITED', 'TRANSFER_BUSY',
      'OBSERVATION_TIMEOUT', 'EXECUTION_LEASE_LOST', 'RPC_READ_ABANDONED', 'Failed to fetch'])
      expect(transferObservationTransient(new Error(code)), code).toBe(true);
  });
  it('final: a classified transfer code keeps its meaning and ends the follow', () => {
    for (const code of ['TRANSFER_HASH_DIVERGENT', 'TRANSFER_NOT_FOUND', 'TRANSFER_RUN_ID_INVALID', 'TRANSFER_OWNER_MISMATCH'])
      expect(transferObservationTransient(new Error(code)), code).toBe(false);
  });
  it('adopts only a later record of the same run and owner, and never replaces a final one', () => {
    const base = { id: 'bat-1', verdict: 'PENDING', review: { account: '0xAbC' }, journal: { entries: [1, 2] }, observations: [1], attempt: { transactionHash: '0x1', state: 'PENDING' } };
    const as = (over: Record<string, unknown>) => ({ ...base, ...over }) as unknown as TransferRecord;
    const later = as({ verdict: 'RECONCILED', journal: { entries: [1, 2, 3] }, observations: [1, 2], attempt: { transactionHash: '0x1', state: 'CONFIRMED' } });
    expect(adoptTransferRead(as({}), later)).toBe(true);
    expect(adoptTransferRead(as({}), as({ review: { account: '0xabc' } }))).toBe(true);
    expect(adoptTransferRead(null, later)).toBe(false);
    expect(adoptTransferRead(as({ id: 'bat-2' }), later)).toBe(false);
    expect(adoptTransferRead(as({ review: { account: '0xdef' } }), later)).toBe(false);
    expect(adoptTransferRead(later, as({}))).toBe(false);
    expect(adoptTransferRead(as({ journal: { entries: [1, 2, 3] } }), as({}))).toBe(false);
    expect(adoptTransferRead(as({ observations: [1, 2] }), as({}))).toBe(false);
  });
});

describe('BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the follow stops on every final verdict', () => {
  const base = { verdict: 'PENDING', notSubmitted: undefined, attempt: { state: 'PENDING', reconciled: false, transactionHash: '0x' + 'a'.repeat(64) } };
  const record = (patch: { verdict?: string; notSubmitted?: boolean; attempt?: Record<string, unknown> | null }) =>
    ({ ...base, ...patch, attempt: patch.attempt === null ? null : { ...base.attempt, ...patch.attempt } }) as unknown as TransferRecord;
  it('keeps following a submitted transfer without a final outcome', () => {
    for (const state of ['PENDING', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN']) expect(transferFollowSettled(record({ attempt: { state } }))).toBe(false);
    expect(transferFollowable(record({}))).toBe(true);
    expect(transferFollowable(record({ attempt: { state: 'SUBMISSION_RESULT_UNKNOWN', transactionHash: null } }))).toBe(false);
  });
  it('stops on reconciled, failed, reverted, divergent, cancelled and not-submitted outcomes', () => {
    expect(transferFollowSettled(record({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', reconciled: true } }))).toBe(true);
    expect(transferFollowSettled(record({ verdict: 'DIVERGENT', attempt: { state: 'REVERTED' } }))).toBe(true);
    expect(transferFollowSettled(record({ verdict: 'DIVERGENT', attempt: { state: 'RECONCILIATION_REQUIRED' } }))).toBe(true);
    // A divergence recorded while the attempt still read PENDING (e.g. a relayed duplicate) is final too.
    expect(transferFollowSettled(record({ verdict: 'DIVERGENT' }))).toBe(true);
    expect(transferFollowSettled(record({ attempt: { state: 'CANCELLED', transactionHash: null } }))).toBe(true);
    expect(transferFollowSettled(record({ attempt: { state: 'NOT_FOUND', transactionHash: null } }))).toBe(true);
    expect(transferFollowSettled(record({ notSubmitted: true, attempt: { state: 'SUBMISSION_RESULT_UNKNOWN', transactionHash: null } }))).toBe(true);
    expect(transferFollowSettled(record({ attempt: null }))).toBe(true);
    expect(transferFollowable(record({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', reconciled: true } }))).toBe(false);
  });
});

describe('BUILD-FLOFI-EXECUTION-CONSISTENCY-001: a transfer left open in the wallet while another one is accepted', () => {
  it.each([['sent', false], ['declined', true]] as const)('%s late: its own record keeps the outcome; the accepted one stays as reviewed, with no error and nothing asked again', async (_name, declines) => {
    const open = deferred<void>(); wallet.prompt = open.promise; wallet.declines = declines;
    await authorized(); const first = store.record!.id;
    let done = false; const signing = store.execute().finally(() => { done = true; }); await until(() => sends() === 1);
    f.workflow = { ...workflow(), revision: 2 }; read(); await settle();
    await act(() => store.simulate()); await act(() => store.review());
    const second = structuredClone(store.record!); expect(second.id).not.toBe(first); expect(second.authorization).toBe(second.review.commitment);
    open.resolve(); await until(() => done); await signing; await settle();
    expect(store.record).toEqual(second); expect([store.error, store.following, sends()]).toEqual([null, false, 1]);
    expect((await (f.service as RobinhoodTransferService).load(first)).attempt).toMatchObject(declines ? { state: 'NOT_FOUND', transactionHash: null } : { transactionHash: expect.stringMatching(/^0x[0-9a-f]{64}$/) });
  });
  it('sent late with a private message: the message is released once that transfer is reconciled, although the page shows another one', async () => {
    const open = deferred<void>(); wallet.prompt = open.promise; mineOnObserve(); setTransferMessage(transferMessageKey('rh-follow', 'node-002'), 'For the rent');
    await authorized(); const first = store.record!.id; f.messages = [];
    let done = false; const signing = store.execute().finally(() => { done = true; }); await until(() => sends() === 1);
    f.workflow = { ...workflow(), revision: 2 }; read(); await settle(); await act(() => store.simulate()); await act(() => store.review()); const second = structuredClone(store.record!);
    open.resolve(); await until(() => done); await signing; await settle(); setTransferMessage(transferMessageKey('rh-follow', 'node-002'), null);
    expect(f.messages).toEqual([['attached', first, 'PENDING'], ['confirmed', first, 'RECONCILED']]); expect(store.record).toEqual(second);
  });
  it.each([['', false], [', also after a reload', true]] as const)('declined after the same transfer was simulated again: the next simulation continues it at the nonce it holds, and one transfer is sent%s', async (_name, reload) => {
    const open = deferred<void>(); wallet.prompt = open.promise; wallet.declines = true; mineOnObserve();
    await authorized(); const first = store.record!.id;
    let done = false; const signing = store.execute().finally(() => { done = true; }); await until(() => sends() === 1);
    await act(() => store.simulate()); await act(() => store.review()); const second = structuredClone(store.record!); expect(second.id).not.toBe(first);
    open.resolve(); await until(() => done); await signing; await settle(); expect(store.record).toEqual(second);
    wallet.prompt = null; wallet.declines = false;
    if (reload) { host.unmount(); host = new HookHarness(); read(); await until(() => store.record?.id === second.id); await settle(); }
    await act(() => store.simulate()); expect(store.error).toBeNull(); expect(store.record).toMatchObject({ recoveryOf: first, attempt: null, authorization: null });
    await act(() => store.review()); await act(() => store.execute()); await until(() => store.record?.verdict === 'RECONCILED');
    expect([store.error, store.record?.verdict, sends()]).toEqual([null, 'RECONCILED', 2]);
  });
});

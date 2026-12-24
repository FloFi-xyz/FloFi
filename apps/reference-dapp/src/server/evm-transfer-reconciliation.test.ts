// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-V2-002: automatic reconciliation of a submitted EVM transfer when the RPC provider refuses or caps `eth_getLogs`.
 *
 * Production incident (2026-12-09, ~16:31 UTC): 0.1 USDC sent on Base to a saved recipient from a MetaMask Smart Account (EIP-7702 owner delegated
 * to the reviewed DeleGator), transaction 0x7bb6d0f6…b3b3, block 68217633, status 1, exactly one USDC Transfer owner → recipient of 100000. The
 * recipient saw the transfer; the sender's card stayed "Execution in progress · 0 of 1 actions completed · The last request could not complete".
 * A read-only replay of the reconciler against Base mainnet RECONCILED the receipt (fee, nonce and both USDC balances exact); the only read
 * that failed was the duplicate-relay scan's `eth_getLogs` (public Base answered -32011 "request limit reached" even for one block; Alchemy's
 * Free plan answers at most 10 blocks on Base). That failure escaped the observation as an error, so neither the page nor the worker could ever
 * record the verified result.
 *
 * MOCKED loopback only (the in-memory Base chain): no wallet key, no public RPC, no MAINNET_EXECUTED evidence. Provider refusals are played as
 * the FloFi read client classifies the real answers (`public-testnet-rpc.ts` `rpcResult`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetCatalog, CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { createTokenTransferNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createRobinhoodTransferService, type TransferRecord } from './robinhood-transfer-service';
import { createRobinhoodMockChain, MOCK_DELEGATOR_IMPL, type RobinhoodMockChain } from './robinhood-mainnet.test-harness';
import { baseAsset, baseCatalog } from './base-mainnet.test-harness';
import { RELAY_DUPLICATE_SCAN_REQUESTS, RELAY_SCAN_MIN_BLOCKS, relayedExecutions, relayScans, type Rpc } from './public-testnet-service';
import { createBaseSepoliaReadRpc } from './public-testnet-rpc';
import { reconcileDelayMs, TRANSIENT_RETRY_MS } from '../../backend/reconcile-pacing';

const owner = '0x4b212af0a923256961487ae72499ca79f920b3ce', day = '0x90f580cd31c3b4778b2497915f5910cce896d303';
const relayer = '0xc066ac5d385419b1a8c43a0e146fa439837a8b8c', DESIGNATOR = '0xef0100' + MOCK_DELEGATOR_IMPL.slice(2);
const T0 = Date.parse('2026-12-09T16:31:00.000Z');
let clock = T0, catalog: AssetCatalog, chain: RobinhoodMockChain, usdc: CanonicalAsset;
const dirs: string[] = [];
/** What the provider refuses (null: it answers), and every read FloFi asked it for. */
let fault: ((method: string, params: readonly unknown[]) => Error | null) | null = null;
const reads: { readonly method: string; readonly span?: number }[] = [];
const spanOf = (params: readonly unknown[]) => { const f = params[0] as { fromBlock: string; toBlock: string }; return Number(BigInt(f.toBlock)) - Number(BigInt(f.fromBlock)) + 1; };
/** BUILD-FLOFI-EXECUTION-RECONCILIATION-002: how far the provider's `finalized` block trails its head (null: it does not serve the tag). */
let finalizedDepth: number | null = null;
const provider: Rpc = async (method, params) => {
  reads.push({ method, ...method === 'eth_getLogs' ? { span: spanOf(params) } : {} });
  const refused = fault?.(method, params); if (refused) throw refused;
  if (method === 'eth_getBlockByNumber' && params[0] === 'finalized') {
    if (finalizedDepth === null) throw new Error('PUBLIC_RPC_UNAVAILABLE');
    const head = Number(BigInt(String(await chain.rpc('eth_blockNumber', []))));
    return chain.rpc('eth_getBlockByNumber', ['0x' + Math.max(0, head - finalizedDepth).toString(16), false]);
  }
  return chain.rpc(method, params);
};
/** Public Base (mainnet.base.org), measured 2026-12-09: every `eth_getLogs` answered -32011 "request limit reached"; other reads answered. */
const publicBaseRefusesLogs = (method: string) => method === 'eth_getLogs' ? Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcErrorCode: -32011 }) : null;
/** Alchemy's Free plan on Base (a provider fact, independent of FloFi's own constants): at most 10 blocks per `eth_getLogs`. */
const ALCHEMY_FREE_BASE_LOG_RANGE = 10;
/** A provider that refuses an `eth_getLogs` range above `limit` blocks (-32600, as Alchemy answers); narrower ranges are answered. */
const rangeCapped = (limit: number) => (method: string, params: readonly unknown[]) => method === 'eth_getLogs' && spanOf(params) > limit
  ? Object.assign(new Error('PUBLIC_RPC_RESPONSE_INVALID'), { rpcErrorCode: -32600 }) : null;
const flow = (): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'workflow-send-day', revision: 1, resourceEdges: [],
  nodes: [createTokenTransferNode('node-002', { chain: 'eip155:8453', amount: '100000', recipient: day, token: { address: usdc.address!, decimals: 6, officialId: null } })] });
function service(path = (() => { const d = mkdtempSync(join(tmpdir(), 'flofi-v2-002-')); dirs.push(d); return d; })()) {
  return createRobinhoodTransferService({ rpcs: { 'eip155:8453': provider }, journalDir: path, provenance: 'MOCKED', idPrefix: 'bat', now: () => clock,
    catalogFor: async () => catalog, executionEnabled: true });
}
type Service = ReturnType<typeof service>;
/** Simulate → Review → begin → handoff → the wallet sends it once → the hash is reported: exactly the production path up to observation. */
async function sent(s: Service, send: 'direct' | 'relayed' = 'direct') {
  const w = flow(), simulated = await s.simulate(w, owner);
  await s.review(simulated.id, simulated.review.commitment, w);
  const { transaction } = await s.begin(simulated.id, owner, w);
  await s.handoff(simulated.id);
  const hash = send === 'direct' ? chain.apply(transaction) : chain.relay(transaction, { relayer });
  await s.report(simulated.id, { kind: 'HASH', hash });
  return { id: simulated.id, hash, transaction, workflow: w };
}
/** The cloud flow's own rule (`backend/flows.ts`): the worker keeps a run's reconcile item while this holds. */
const needsObservation = (r: TransferRecord) => r.verdict === 'PENDING' && !r.notSubmitted && !!r.attempt && ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(r.attempt.state);

beforeEach(() => {
  clock = T0; catalog = baseCatalog(); chain = createRobinhoodMockChain(catalog, { now: () => clock, network: 'base' });
  usdc = baseAsset(catalog, 'USDC');
  chain.fundNative(owner, 10n ** 16n); chain.fund(usdc.address!, owner, 1_467_792n); chain.fund(usdc.address!, day, 28_303n); chain.fundNative(relayer, 10n ** 18n);
  chain.state.codeOverride.set(owner, DESIGNATOR);
  fault = null; reads.length = 0; finalizedDepth = null;
});
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('BUILD-V2-002 the reported Base Send (Smart Account owner, 0.1 USDC to Day)', () => {
  it('a confirmed transfer whose duplicate check the provider refuses is no longer an observation error: it stays honestly pending', async () => {
    fault = publicBaseRefusesLogs;
    const s = service(), { id, hash } = await sent(s);
    chain.mine(2);
    // Before BUILD-V2-002 this rejected (PUBLIC_RPC_UNAVAILABLE): the page showed "The last request could not complete" and the worker failed.
    const pending = await s.observe(id);
    expect(pending).toMatchObject({ verdict: 'PENDING', error: 'TRANSFER_RELAY_SCAN_UNAVAILABLE', evidence: null, attempt: { state: 'PENDING', transactionHash: hash, reconciled: false } });
    expect(needsObservation(pending)).toBe(true);
    // Fail closed: the verified receipt alone is never the result while the duplicate check is unread.
    expect((await s.observe(id)).verdict).toBe('PENDING');
  });
  it('temporary RPC failure followed by recovery: the next automatic observation reconciles it, with exact USDC evidence and no resend', async () => {
    fault = publicBaseRefusesLogs;
    const s = service(), { id, hash, workflow } = await sent(s);
    chain.mine(2);
    expect((await s.observe(id)).error).toBe('TRANSFER_RELAY_SCAN_UNAVAILABLE');
    fault = null;
    const done = await s.observe(id);
    expect(done).toMatchObject({ verdict: 'RECONCILED', error: null, attempt: { state: 'CONFIRMED', transactionHash: hash, reconciled: true } });
    expect(done.observations.at(-1)!.facts).toMatchObject({ tokenBalanceBefore: '1467792', tokenBalanceAfter: '1367792', recipientTokenBalanceBefore: '28303',
      recipientTokenBalanceAfter: '128303', ownerDelegation: MOCK_DELEGATOR_IMPL });
    expect(done.evidence!.bundle).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED' });
    expect(needsObservation(done)).toBe(false);
    // Duplicate submission prevention: the run's one attempt is observe-only; nothing can begin, hand off or be signed again.
    await expect(s.begin(id, owner, workflow)).rejects.toThrow(/TRANSFER_(REVIEW_REQUIRED|EXISTING_ATTEMPT_OBSERVE_ONLY)/);
    await expect(s.handoff(id)).rejects.toThrow('TRANSFER_WALLET_HANDOFF_NOT_AUTHORIZED');
    expect(chain.balance(usdc.address!, day)).toBe(128_303n);
  });
  it('a provider that caps the log range (Alchemy Free: 10 blocks on Base) is read in narrower windows and the transfer reconciles at once', async () => {
    fault = rangeCapped(ALCHEMY_FREE_BASE_LOG_RANGE);
    const s = service(), { id } = await sent(s);
    chain.mine(30); clock += 60_000; // first observed a minute later (Base: a block every 2 seconds)
    expect(await s.observe(id)).toMatchObject({ verdict: 'RECONCILED', error: null });
    // Every window the provider answered was within its cap; the wider ones it refused were narrowed, never skipped.
    const answered = reads.filter(r => r.method === 'eth_getLogs' && r.span! <= ALCHEMY_FREE_BASE_LOG_RANGE);
    expect(answered.length).toBeGreaterThan(0);
  });
  it('delayed worker processing: observed for the first time thousands of blocks later (Base: 5 blocks a second), it still reconciles', async () => {
    fault = rangeCapped(ALCHEMY_FREE_BASE_LOG_RANGE);
    const s = service(), { id } = await sent(s);
    chain.mine(3_000); clock += 10 * 60_000;
    expect(await s.observe(id)).toMatchObject({ verdict: 'RECONCILED', error: null });
    expect(reads.filter(r => r.method === 'eth_getLogs').length).toBeLessThanOrEqual(RELAY_DUPLICATE_SCAN_REQUESTS);
  });
  it('a window the bounded scan cannot cover stays pending (never reconciled unread); a provider without the cap reconciles it', async () => {
    fault = rangeCapped(ALCHEMY_FREE_BASE_LOG_RANGE);
    const s = service(), { id } = await sent(s);
    chain.mine(400 * ALCHEMY_FREE_BASE_LOG_RANGE + 100);
    expect(await s.observe(id)).toMatchObject({ verdict: 'PENDING', error: 'TRANSFER_RELAYED_EXECUTION_PENDING' });
    fault = null;
    expect((await s.observe(id)).verdict).toBe('RECONCILED');
  });
  it('a reverted transaction keeps its divergent status whatever the provider answers for logs', async () => {
    fault = publicBaseRefusesLogs;
    const s = service(), { id, hash } = await sent(s);
    (chain.state.receipts.get(hash) as Record<string, unknown>).status = '0x0';
    chain.mine(2);
    expect(await s.observe(id)).toMatchObject({ verdict: 'DIVERGENT', error: 'TRANSFER_REVERTED', evidence: null, attempt: { state: 'REVERTED' } });
  });
  it('a transfer still awaiting confirmations stays pending (no early result), then reconciles by itself', async () => {
    const s = service(), { id } = await sent(s);
    expect(await s.observe(id)).toMatchObject({ verdict: 'PENDING' });
    chain.mine(2);
    expect((await s.observe(id)).verdict).toBe('RECONCILED');
  });
  it('duplicate reconciliation attempts (the page and the worker) record one result and never change it', async () => {
    const s = service(), { id } = await sent(s);
    chain.mine(2);
    // Concurrent observations: the run's lock lets one write; the other is refused TRANSFER_BUSY (which the page's follow treats as transient).
    const results = await Promise.allSettled([s.observe(id), s.observe(id)]);
    const done = results.filter(r => r.status === 'fulfilled').map(r => (r as PromiseFulfilledResult<TransferRecord>).value);
    expect(done.length).toBeGreaterThan(0);
    for (const r of done) expect(r.verdict).toBe('RECONCILED');
    for (const r of results) if (r.status === 'rejected') expect((r.reason as Error).message).toBe('TRANSFER_BUSY');
    const once = await s.observe(id), again = await s.observe(id);
    expect(once.verdict).toBe('RECONCILED');
    expect(again.journal.entries).toHaveLength(once.journal.entries.length);
    expect(again.observations).toHaveLength(once.observations.length);
    expect(again.evidence!.bundleHash).toBe(once.evidence!.bundleHash);
  });
  it('duplicate prevention is unchanged once the logs are readable: a direct send whose call was also relayed is divergent, never reconciled', async () => {
    fault = publicBaseRefusesLogs;
    const s = service(), { id, transaction } = await sent(s);
    chain.relay(transaction, { relayer }); chain.mine(2);
    expect((await s.observe(id)).verdict).toBe('PENDING');
    fault = null;
    expect(await s.observe(id)).toMatchObject({ verdict: 'DIVERGENT', error: 'TRANSFER_RELAYED_DUPLICATE_EXECUTION', evidence: null });
  });
  it('a standard (non-delegated) owner never needed the log scan: its transfer reconciles even where logs are refused', async () => {
    chain.state.codeOverride.delete(owner);
    fault = publicBaseRefusesLogs;
    const s = service(), { id } = await sent(s);
    chain.mine(2);
    expect((await s.observe(id)).verdict).toBe('RECONCILED');
    expect(reads.some(r => r.method === 'eth_getLogs')).toBe(false);
  });
});

describe('BUILD-V2-002 the shared relayed-execution scan (transfers and owner-bound swaps)', () => {
  const P = { chainId: 8453, l1DataFee: true };
  const attempt = { account: owner, tx: { to: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', data: '0xa9059cbb', value: '0x0' } };
  const none = async () => false;
  it('a rate limit or outage never narrows the window (no request storm) and leaves the scan incomplete, not failed', async () => {
    chain.mine(50); fault = publicBaseRefusesLogs;
    const scan = await relayedExecutions(provider, P, attempt, 1_000, none, RELAY_DUPLICATE_SCAN_REQUESTS);
    expect(scan).toMatchObject({ complete: false, unavailable: true, verified: [], unclassified: [] });
    expect(reads.filter(r => r.method === 'eth_getLogs')).toHaveLength(1);
  });
  it('an unanswered head read is incomplete too; a configuration error (a method this client may not call) still fails loudly', async () => {
    fault = method => method === 'eth_blockNumber' ? new Error('PUBLIC_RPC_UNAVAILABLE') : null;
    expect(await relayedExecutions(provider, P, attempt, 1_000, none)).toMatchObject({ complete: false, unavailable: true });
    fault = method => method === 'eth_getLogs' ? new Error('PUBLIC_RPC_METHOD_DENIED') : null;
    await expect(relayedExecutions(provider, P, attempt, 1_000, none)).rejects.toThrow('PUBLIC_RPC_METHOD_DENIED');
  });
  it('a range refusal halves the window down to the floor; one the floor cannot avoid leaves the scan incomplete', async () => {
    chain.mine(40); fault = rangeCapped(RELAY_SCAN_MIN_BLOCKS);
    expect(await relayedExecutions(provider, P, attempt, 1_000, none, RELAY_DUPLICATE_SCAN_REQUESTS)).toMatchObject({ complete: true });
    reads.length = 0; fault = rangeCapped(RELAY_SCAN_MIN_BLOCKS - 1);
    expect(await relayedExecutions(provider, P, attempt, 1_000, none, RELAY_DUPLICATE_SCAN_REQUESTS)).toMatchObject({ complete: false, unavailable: true });
    expect(Math.min(...reads.filter(r => r.method === 'eth_getLogs').map(r => r.span!))).toBe(RELAY_SCAN_MIN_BLOCKS);
  });
  it('the real read client classifies the providers\' answers as the scan expects (public Base -32011, Alchemy Free range -32600)', async () => {
    const answers: unknown[] = [];
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(answers.shift()), { status: 200, headers: { 'content-type': 'application/json' } }));
    try {
      const client = createBaseSepoliaReadRpc('https://rpc.invalid/base', ['eth_blockNumber', 'eth_getLogs']);
      answers.push({ jsonrpc: '2.0', id: 1, result: '0x3e8' }, { jsonrpc: '2.0', id: 1, error: { code: -32011, message: 'request limit reached' } });
      expect(await relayedExecutions(client, P, attempt, 990, none)).toMatchObject({ complete: false, unavailable: true });
      answers.push({ jsonrpc: '2.0', id: 1, result: '0x3e8' },
        { jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range.' } },
        ...Array.from({ length: 12 }, () => ({ jsonrpc: '2.0', id: 1, result: [] })));
      expect(await relayedExecutions(client, P, attempt, 990, none)).toMatchObject({ complete: true, verified: [] });
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('BUILD-V2-002 worker cadence', () => {
  it('a verified receipt waiting only for an unanswered duplicate check is observed again within a minute, not after the long backoff', () => {
    const now = T0, createdAt = new Date(T0 - 5 * 60_000);
    expect(reconcileDelayMs({ outcome: undefined, reason: 'TRANSFER_RELAY_SCAN_UNAVAILABLE', deliveries: 12, createdAt, now, random: () => 0.5 })).toBeLessThanOrEqual(TRANSIENT_RETRY_MS);
    expect(reconcileDelayMs({ outcome: undefined, reason: 'TRANSFER_TRANSACTION_NOT_OBSERVED', deliveries: 12, createdAt, now, random: () => 0.5 })).toBe(600_000);
  });
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-002 the duplicate check keeps its progress across observations', () => {
  const logReads = () => reads.filter(r => r.method === 'eth_getLogs').length;
  it('a window larger than one observation\'s budget completes over several observations instead of restarting from the prepared block', async () => {
    fault = rangeCapped(ALCHEMY_FREE_BASE_LOG_RANGE); finalizedDepth = 50;
    const s = service(), { id, hash } = await sent(s);
    chain.mine(400 * ALCHEMY_FREE_BASE_LOG_RANGE + 100);
    const first = await s.observe(id);
    expect(first).toMatchObject({ verdict: 'PENDING', error: 'TRANSFER_RELAYED_EXECUTION_PENDING' });
    // 400 requests (nine narrowing 5,000 → 10 blocks, then 391 answered 10-block windows): 3,910 blocks, kept in this process and not yet written
    // to the journal (a write is a full record line; mid-window advances are written every 20,000 blocks).
    expect(first.relayCleanScan).toBeUndefined();
    reads.length = 0;
    // The same capped provider: the next observation reads only the rest and reconciles (before this build it re-read the same window forever).
    const done = await s.observe(id);
    expect(done).toMatchObject({ verdict: 'RECONCILED', error: null, attempt: { transactionHash: hash, reconciled: true } });
    expect(logReads()).toBeLessThan(40);
  });
  it('progress read before a provider refusal is kept; the refusal still leaves the check pending (never reconciled unread)', async () => {
    finalizedDepth = 0;
    let answered = 0;
    fault = method => method === 'eth_getLogs' && ++answered > 3 ? Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcErrorCode: -32011 }) : null;
    const s = service(), { id } = await sent(s);
    chain.mine(30_000);
    const pending = await s.observe(id);
    expect(pending).toMatchObject({ verdict: 'PENDING', error: 'TRANSFER_RELAY_SCAN_UNAVAILABLE', evidence: null });
    expect(pending.relayCleanScan).toEqual({ from: pending.attempt!.preparedAtBlock, through: pending.attempt!.preparedAtBlock + 3 * 5_000 - 1 });
    fault = null; reads.length = 0;
    expect((await s.observe(id)).verdict).toBe('RECONCILED');
    // Only the unread part was read again.
    expect(reads.filter(r => r.method === 'eth_getLogs').reduce((n, r) => n + r.span!, 0)).toBeLessThanOrEqual(30_000 - 3 * 5_000 + 10);
  });
  it('a relayed transfer: its own redemption does not end the kept prefix, so it also completes across observations', async () => {
    fault = rangeCapped(ALCHEMY_FREE_BASE_LOG_RANGE); finalizedDepth = 50;
    const s = service(), { id, hash } = await sent(s, 'relayed');
    chain.mine(400 * ALCHEMY_FREE_BASE_LOG_RANGE + 100);
    expect((await s.observe(id)).verdict).toBe('PENDING');
    reads.length = 0;
    const done = await s.observe(id);
    expect(done).toMatchObject({ verdict: 'RECONCILED', attempt: { transactionHash: hash } });
    expect(reads.filter(r => r.method === 'eth_getLogs').length).toBeLessThan(40);
  });
  it('a long window under a 10-block provider completes with a bounded number of journal lines (no line per observation)', async () => {
    fault = rangeCapped(ALCHEMY_FREE_BASE_LOG_RANGE); finalizedDepth = 0;
    const path = mkdtempSync(join(tmpdir(), 'flofi-v2-002-')); dirs.push(path);
    const s = service(path), { id } = await sent(s);
    chain.mine(60_000);
    let observed = await s.observe(id), passes = 1;
    while (observed.verdict === 'PENDING' && passes < 40) { observed = await s.observe(id); passes++; }
    expect(observed.verdict).toBe('RECONCILED');
    expect(passes).toBeGreaterThan(10);
    const { readFileSync } = await import('node:fs');
    const lines = readFileSync(join(path, `${id}.jsonl`), 'utf8').trimEnd().split('\n').length;
    // About one write per 20,000 blocks plus the run's own transitions, never one per observation.
    expect(lines).toBeLessThan(passes);
    expect(lines).toBeLessThanOrEqual(12);
  });
  it('the store refuses a kept prefix that moves back, changes its start, or appears before a submission', async () => {
    finalizedDepth = 0;
    let answered = 0;
    fault = method => method === 'eth_getLogs' && ++answered > 2 ? Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcErrorCode: -32011 }) : null;
    const path = mkdtempSync(join(tmpdir(), 'flofi-v2-002-')); dirs.push(path);
    const s = service(path), { id } = await sent(s);
    chain.mine(20_000);
    const kept = await s.observe(id);
    expect(kept.relayCleanScan).toBeDefined();
    const { readFileSync, writeFileSync } = await import('node:fs'), file = join(path, `${id}.jsonl`), original = readFileSync(file, 'utf8');
    const tampered = (patch: (r: TransferRecord) => TransferRecord) => {
      const last = JSON.parse(original.trimEnd().split('\n').at(-1)!) as TransferRecord;
      writeFileSync(file, original + JSON.stringify(patch(last)) + '\n');
    };
    for (const patch of [(r: TransferRecord) => ({ ...r, relayCleanScan: { ...r.relayCleanScan!, through: r.relayCleanScan!.through - 1 } }),
      (r: TransferRecord) => ({ ...r, relayCleanScan: { from: r.relayCleanScan!.from + 1, through: r.relayCleanScan!.through + 1 } }),
      (r: TransferRecord) => ({ ...r, relayCleanScan: undefined }) as unknown as TransferRecord]) {
      tampered(patch);
      await expect(service(path).observe(id)).rejects.toThrow('TRANSFER_STORE_CORRUPT');
      writeFileSync(file, original);
    }
  });
  it('duplicate detection stays effective: a relay landing after the kept prefix is still found and the run diverges', async () => {
    fault = rangeCapped(ALCHEMY_FREE_BASE_LOG_RANGE); finalizedDepth = 50;
    const s = service(), { id, transaction } = await sent(s);
    chain.mine(400 * ALCHEMY_FREE_BASE_LOG_RANGE + 100);
    expect((await s.observe(id)).verdict).toBe('PENDING');
    chain.relay(transaction, { relayer }); chain.mine(2);
    expect(await s.observe(id)).toMatchObject({ verdict: 'DIVERGENT', error: 'TRANSFER_RELAYED_DUPLICATE_EXECUTION', evidence: null });
  });
  it('nothing is kept without a finalized block from the provider (fail closed: the next scan reads everything again)', async () => {
    fault = rangeCapped(ALCHEMY_FREE_BASE_LOG_RANGE); finalizedDepth = null;
    const s = service(), { id } = await sent(s);
    chain.mine(400 * ALCHEMY_FREE_BASE_LOG_RANGE + 100);
    const pending = await s.observe(id);
    expect(pending.verdict).toBe('PENDING');
    expect(pending.relayCleanScan).toBeUndefined();
  });
  it('the shared scan reports its candidate-free prefix and resumes after it, never past a redemption log', async () => {
    const P = { chainId: 8453, l1DataFee: true }, none = async () => false;
    const call = { account: owner, tx: { to: usdc.address!, data: '0xa9059cbb', value: '0x0' } };
    const start = Number(BigInt(String(await chain.rpc('eth_blockNumber', []))));
    chain.mine(12_000);
    const full = await relayedExecutions(provider, P, call, start, none, RELAY_DUPLICATE_SCAN_REQUESTS);
    expect(full).toMatchObject({ complete: true, cleanThrough: start + 12_000 });
    reads.length = 0;
    const resumed = await relayedExecutions(provider, P, call, start, none, RELAY_DUPLICATE_SCAN_REQUESTS, { resumeFrom: start + 10_001 });
    expect(resumed).toMatchObject({ complete: true, cleanThrough: start + 12_000 });
    expect(reads.filter(r => r.method === 'eth_getLogs').reduce((n, r) => n + r.span!, 0)).toBe(2_000);
  });
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 every relay scan goes on where it stopped', () => {
  const logReads = () => reads.filter(r => r.method === 'eth_getLogs').length;
  it('a submission still looked for (no hash reported): its bounded discovery finishes over several observations and finds the relay past its first bound', async () => {
    fault = rangeCapped(ALCHEMY_FREE_BASE_LOG_RANGE); finalizedDepth = 5;
    const s = service(), w = flow(), simulated = await s.simulate(w, owner);
    await s.review(simulated.id, simulated.review.commitment, w);
    const { transaction } = await s.begin(simulated.id, owner, w);
    await s.handoff(simulated.id);
    // The wallet's answer was lost. MetaMask relays the call after more blocks than one discovery (40 requests) may read.
    chain.mine(700); const hash = chain.relay(transaction, { relayer }); chain.mine(20);
    let observed = await s.observe(simulated.id), passes = 1;
    while (observed.verdict === 'PENDING' && passes < 8) { observed = await s.observe(simulated.id); passes++; }
    expect(observed).toMatchObject({ verdict: 'RECONCILED', attempt: { transactionHash: hash } });
    expect(passes).toBeGreaterThan(1);
  });
  it('a recovery run whose hash arrives after a long discovery still finishes its duplicate check, which starts at the first attempt', async () => {
    const s = service(), w = flow(), first = await s.simulate(w, owner);
    await s.review(first.id, first.review.commitment, w); await s.begin(first.id, owner, w); await s.handoff(first.id);
    await s.walletFailure(first.id, { invoked: true, rejectionCode: 4001, code: 'TRANSFER_REJECTED', calls: [{ method: 'eth_sendTransaction', submission: true, error: { code: 4001 } }] });
    clock += 11 * 60_000; chain.mine(3_000);
    const fresh = await s.recoverReview(first.id);
    await s.review(fresh.id, fresh.review.commitment, w);
    const { transaction } = await s.begin(fresh.id, owner, w); await s.handoff(fresh.id);
    fault = rangeCapped(ALCHEMY_FREE_BASE_LOG_RANGE); finalizedDepth = 5; chain.mine(4_000);
    for (let i = 0; i < 6; i++) expect((await s.observe(fresh.id)).verdict).toBe('PENDING');
    await s.report(fresh.id, { kind: 'HASH', hash: chain.apply(transaction) }); chain.mine(20);
    let observed = await s.observe(fresh.id), passes = 1;
    while (observed.verdict === 'PENDING' && passes < 6) { observed = await s.observe(fresh.id); passes++; }
    expect(observed).toMatchObject({ verdict: 'RECONCILED', error: null });
  });
  it('the shared scan of the swaps resumes after the blocks it proved free, only up to the finalized one, and never past a redemption', async () => {
    const P = { chainId: 8453, l1DataFee: true }, none = async () => false, scan = relayScans();
    const call = { account: owner, tx: { to: usdc.address!, data: '0xa9059cbb', value: '0x0' } };
    const start = Number(BigInt(String(await chain.rpc('eth_blockNumber', []))));
    chain.mine(12_000); finalizedDepth = 1_000; reads.length = 0;
    expect(await scan(provider, P, call, start, none, 2)).toMatchObject({ complete: false });
    expect(await scan(provider, P, call, start, none, 2)).toMatchObject({ complete: true, cleanThrough: start + 12_000 });
    expect(logReads()).toBe(3);
    // Complete, yet the next one still reads what the chain had not finalized; another call of the same owner starts from its own first block.
    reads.length = 0;
    await scan(provider, P, call, start, none, 2);
    expect(reads.filter(r => r.method === 'eth_getLogs').reduce((n, r) => n + r.span!, 0)).toBe(1_000);
    reads.length = 0;
    await scan(provider, P, { ...call, tx: { ...call.tx, value: '0x1' } }, start, none, 2);
    expect(reads.find(r => r.method === 'eth_getLogs')!.span).toBe(5_000);
    // Without a finalized block nothing is kept.
    finalizedDepth = null; reads.length = 0;
    const blind = relayScans();
    await blind(provider, P, call, start, none, 2); await blind(provider, P, call, start, none, 2);
    expect(logReads()).toBe(4);
  });
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-002 a workflow edit after the transfer ended', () => {
  it('withdraws any authorization but never writes the review-required code over a final outcome (reconciled or divergent)', async () => {
    const s = service(), { id } = await sent(s);
    chain.mine(2);
    expect((await s.observe(id)).verdict).toBe('RECONCILED');
    expect(await s.invalidate(id)).toMatchObject({ verdict: 'RECONCILED', error: null, authorization: null });
    const s2 = service(), sent2 = await sent(s2);
    chain.relay(sent2.transaction, { relayer }); chain.mine(2);
    expect(await s2.observe(sent2.id)).toMatchObject({ verdict: 'DIVERGENT', error: 'TRANSFER_RELAYED_DUPLICATE_EXECUTION' });
    expect(await s2.invalidate(sent2.id)).toMatchObject({ verdict: 'DIVERGENT', error: 'TRANSFER_RELAYED_DUPLICATE_EXECUTION', authorization: null });
  });
});

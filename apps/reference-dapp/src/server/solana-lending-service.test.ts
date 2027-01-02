// SPDX-License-Identifier: AGPL-3.0-only
import { movementOfRecord } from '../automations/movements';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET, type KaminoReserveMarket } from '@defi-workflow-engine/action-registry';
import { applyMockedPhantomLighthouseGuards, createMockedJupiterLendChain, createMockedKaminoChain, createMockedSolanaWallet, kaminoObligationAddress,
  type MockedJupiterLendOptions, type MockedKaminoOptions } from '@defi-workflow-engine/reference-compiler';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createSolanaLendingWorkflowNode, type SolanaLendingInput } from '../domain/solana-lending-authoring';
import { createJupiterLendHttp } from './jupiter-lend-http';
import { solanaTransactionClaim } from './solana-transaction-claim';
import { createSolanaLendingService, solanaLendingConfiguredMode, solanaLendingExecutionEnabled, solanaLendingMode, solanaLendingTransport,
  type SolanaLendingRecord } from './solana-lending-service';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Kamino Lend and Jupiter Lend coordinators on MOCKED closed-replay chains (in process; Kamino seeded with
 * real Main Market bytes, Jupiter Lend on synthetic market state with the loopback Lend API). Nothing reaches a public network or signs for real.
 */
const NOW = Date.parse('2026-11-29T04:00:00.000Z'), SOL = 1_000_000_000n, USD = 1_000_000n;
const kaminoMarket = (symbol: string) => KAMINO_LEND_MAINNET.markets.find((m): m is KaminoReserveMarket => m.product === 'KAMINO_RESERVE' && m.asset.symbol === symbol)!;
const USDC = kaminoMarket('USDC'), SOL_RESERVE = kaminoMarket('SOL');
const workflow = (input: SolanaLendingInput, id = 'workflow-lending'): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: id, revision: 1, resourceEdges: [], nodes: [createSolanaLendingWorkflowNode('node-001', input)] });
const kaminoWorkflow = (action: SolanaLendingInput['action'], marketId: string, amount: string, mode: SolanaLendingInput['mode'] = 'EXACT') =>
  workflow({ protocol: 'kamino-lend', action, marketId, amount, mode });
const jupiterWorkflow = (action: SolanaLendingInput['action'], marketId: string, amount: string, mode: SolanaLendingInput['mode'] = 'EXACT') =>
  workflow({ protocol: 'jupiter-lend', action, marketId, amount, mode });

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function kamino(options: MockedKaminoOptions = {}, service: { executionEnabled?: boolean; provenance?: 'MOCKED' | 'PUBLIC_MAINNET' } = {}) {
  const chain = createMockedKaminoChain(options), wallet = createMockedSolanaWallet();
  chain.fundWallet(wallet.owner, 5n * SOL);
  const dir = await mkdtemp(join(tmpdir(), 'flofi-kamino-lending-'));
  const clock = { now: NOW };
  const make = (over: { executionEnabled?: boolean; rpc?: typeof chain.rpc } = {}) => createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc: over.rpc ?? chain.rpc, journalDir: dir,
    provenance: service.provenance ?? 'MOCKED', executionEnabled: over.executionEnabled ?? service.executionEnabled ?? true, now: () => clock.now });
  return { chain, wallet, dir, clock, make, service: make(), owner: wallet.owner };
}
async function jupiter(options: MockedJupiterLendOptions = {}, ports: 'mock' | 'none' = 'mock') {
  const chain = createMockedJupiterLendChain({ nowSeconds: Math.floor(NOW / 1000), ...options }), wallet = createMockedSolanaWallet();
  chain.fundWallet(wallet.owner, 10n * SOL);
  chain.fundToken(wallet.owner, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 100n * USD);
  const dir = await mkdtemp(join(tmpdir(), 'flofi-jupiter-lend-'));
  const service = createSolanaLendingService({ profile: JUPITER_LEND_MAINNET, rpc: chain.rpc, journalDir: dir, provenance: 'MOCKED', executionEnabled: true,
    ports: ports === 'mock' ? chain.ports : {}, now: () => Number(chain.state.now) * 1000 });
  return { chain, wallet, dir, service, owner: wallet.owner };
}
type Env = { service: ReturnType<typeof createSolanaLendingService>; wallet: ReturnType<typeof createMockedSolanaWallet>; owner: string };
async function reviewed(s: Env, w: SemanticWorkflow) {
  const simulated = await s.service.simulate(w, s.owner);
  return s.service.review(simulated.id, simulated.review.commitment, w);
}
async function execute(s: Env, w: SemanticWorkflow, sign: (unsigned: string) => string = unsigned => s.wallet.sign(unsigned)) {
  const record = await reviewed(s, w);
  const begin = await s.service.begin(record.id, s.owner, w);
  const submitted = await s.service.submit(record.id, sign(begin.unsignedTransaction));
  return { record, begin, submitted, observed: await s.service.observe(record.id) };
}
const stateOf = (r: SolanaLendingRecord) => [r.attempt?.state ?? null, r.verdict];

describe('Kamino Lend coordinator (MOCKED Main Market bytes)', () => {
  it('first USDC supply of a new wallet: setup accounts in the reviewed transaction, PREPARED before the wallet, one broadcast, reconciled MOCKED evidence', async () => {
    const s = await kamino();
    s.chain.fundToken(s.owner, USDC.asset.mint, 100n * USD);
    const w = kaminoWorkflow('supply', 'kamino-main-usdc', '10');
    const simulated = await s.service.simulate(w, s.owner);
    expect(simulated).toMatchObject({ format: 'gryloo.solana-lending-run.v1', protocol: 'kamino-lend', operation: 'supply', provenance: 'MOCKED', evidenceClass: 'MOCKED',
      authorization: null, attempt: null, verdict: 'PENDING' });
    expect(simulated.id).toMatch(/^kamino-[a-f0-9]{32}$/);
    expect(simulated.review.setup.map(a => a.kind)).toEqual(['USER_METADATA', 'OBLIGATION', 'FARM_USER_STATE']);
    const record = await s.service.review(simulated.id, simulated.review.commitment, w);
    expect(record.authorization).toBe(simulated.review.commitment);
    const begin = await s.service.begin(record.id, s.owner, w);
    expect(begin).toMatchObject({ walletChain: 'solana:mainnet', unsignedTransaction: record.review.unsignedTransaction });
    // Durable before the wallet is asked: the stored attempt is PREPARED with the reviewed message hash and nothing was sent.
    expect(await s.service.load(record.id)).toMatchObject({ attempt: { state: 'PREPARED', messageHash: record.review.messageHash, signature: null }, ownerInitiated: true });
    expect(s.chain.state.sent).toHaveLength(0);
    const submitted = await s.service.submit(record.id, s.wallet.sign(begin.unsignedTransaction));
    expect(stateOf(submitted)).toEqual(['PENDING', 'PENDING']);
    expect(s.chain.state.sent).toHaveLength(1);
    const observed = await s.service.observe(record.id);
    expect(observed).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', reconciled: true }, evidenceClass: 'MOCKED', error: null,
      spentAmounts: [{ asset: `${KAMINO_LEND_MAINNET.chain}/token:${USDC.asset.mint}`, amount: '10000000' }], receivedAmounts: [] });
    expect(observed.observations.at(-1)).toMatchObject({ verdict: 'RECONCILED', found: true });
    // P02: a strategy counts its principal as a deposit, and the fee that was paid.
    expect(movementOfRecord(observed, { id: record.id, occurrenceId: 'occ', at: '2026-12-01T00:00:00Z', kind: 'DEPOSIT' })).toMatchObject({ spent: [{ units: '10000000', asset: { symbol: 'USDC', dollar: true } }], received: [], networkFees: [{ asset: { symbol: 'SOL' } }] });
    expect(observed.evidence).toMatchObject({ evidenceClass: 'MOCKED', bundle: { environment: 'MOCKED', outcome: 'RECONCILED', evidenceBundleId: record.id } });
    expect(JSON.stringify(observed.evidence)).toContain('MOCKED in-process chain double');
    // Observing again changes nothing and sends nothing.
    expect(await s.service.observe(record.id)).toEqual(observed);
    expect(s.chain.state.sent).toHaveLength(1);
    // A second service on the same journal (restart) reads the same history.
    expect(await s.make().load(record.id)).toEqual(observed);
    expect(await s.service.runIds()).toEqual([record.id]);
  });

  it('borrows against existing SOL collateral (received facts), repays in full with the ceiling and withdraws exactly and in full', async () => {
    const s = await kamino();
    const obligation = s.chain.seedObligation(s.owner, { deposits: [{ reserve: SOL_RESERVE.reserve, liquidity: 10n * SOL }] });
    expect(obligation).toBe(kaminoObligationAddress(s.owner));
    const borrow = await execute(s, kaminoWorkflow('borrow', 'kamino-main-usdc', '100'));
    expect(borrow.record.review.risk).toMatchObject({ model: 'KAMINO_LTV', applies: true, passed: true });
    expect(borrow.observed).toMatchObject({ verdict: 'RECONCILED', spentAmounts: [], receivedAmounts: [{ amount: '100000000' }] });
    s.chain.fundToken(s.owner, USDC.asset.mint, 150n * USD);
    const repay = await execute(s, kaminoWorkflow('repay', 'kamino-main-usdc', '101', 'FULL'));
    expect(repay.record.review).toMatchObject({ mode: 'FULL', maximumSpend: '101000000' });
    expect(repay.observed).toMatchObject({ verdict: 'RECONCILED', spentAmounts: [{ amount: repay.record.review.simulatedAmount }] });
    // Repaid in full only because the position read after landing shows no USDC debt left (never inferred from mode FULL).
    expect(repay.observed.observations.at(-1)).toMatchObject({ repayOutcome: 'FULLY_REPAID', residualDebt: '0', positionEffect: 'VERIFIED' });
    expect(s.chain.obligation(obligation)!.borrows).toEqual([]);
    const exact = await execute(s, kaminoWorkflow('withdraw', 'kamino-main-sol', '4'));
    expect(exact.observed.verdict).toBe('RECONCILED');
    const full = await execute(s, kaminoWorkflow('withdraw', 'kamino-main-sol', '5.99', 'FULL'));
    expect(full.observed).toMatchObject({ verdict: 'RECONCILED', receivedAmounts: [{ amount: full.record.review.simulatedAmount }] });
    expect(s.chain.obligation(obligation)!.deposits).toEqual([]);
    expect(s.chain.state.sent).toHaveLength(4);
  });

  it('accepts the reviewed bytes plus verified wallet Lighthouse assertions and records the guard', async () => {
    const s = await kamino(), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    const record = await reviewed(s, w), begin = await s.service.begin(record.id, s.owner, w);
    const guarded = applyMockedPhantomLighthouseGuards(begin.unsignedTransaction, { lamportsAtLeast: 1n }, record.review.lookupTables);
    const submitted = await s.service.submit(record.id, s.wallet.sign(guarded));
    expect(submitted.attempt?.walletGuard).toMatchObject({ format: 'flofi.solana-wallet-guard.v1', reviewedMessageHash: record.review.messageHash });
    const observed = await s.service.observe(record.id);
    expect(observed).toMatchObject({ verdict: 'RECONCILED', observations: [{ walletGuard: submitted.attempt!.walletGuard }] });
  });
});

describe('Kamino Lend coordinator refusals (fail closed, nothing sent)', () => {
  it('refuses execution when the deployment has not enabled it, before any attempt exists; Simulate and Review stay read-only', async () => {
    const s = await kamino({}, { executionEnabled: false }), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    const record = await reviewed(s, w);
    await expect(s.service.begin(record.id, s.owner, w)).rejects.toThrow('KAMINO_LEND_MAINNET_EXECUTION_NOT_ENABLED');
    await expect(s.service.submit(record.id, 'AQAB')).rejects.toThrow('KAMINO_LEND_MAINNET_EXECUTION_NOT_ENABLED');
    expect(await s.service.load(record.id)).toMatchObject({ attempt: null, authorization: record.review.commitment });
    expect(s.service.executionEnabled).toBe(false);
    expect(s.chain.state.sent).toHaveLength(0);
  });

  it('requires an accepted Review of this exact commitment, the reviewed owner and an unexpired Review', async () => {
    const s = await kamino(), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    const simulated = await s.service.simulate(w, s.owner);
    await expect(s.service.begin(simulated.id, s.owner, w)).rejects.toThrow('KAMINO_LEND_REVIEW_REQUIRED');
    await expect(s.service.review(simulated.id, '0x' + '0'.repeat(64), w)).rejects.toThrow('KAMINO_LEND_AUTHORIZATION_REPLACED');
    await expect(s.service.review(simulated.id, simulated.review.commitment, kaminoWorkflow('supply', 'kamino-main-sol', '2'))).rejects.toThrow('KAMINO_LEND_SEMANTIC_REVISION_CHANGED');
    await s.service.review(simulated.id, simulated.review.commitment, w);
    await expect(s.service.begin(simulated.id, createMockedSolanaWallet().owner, w)).rejects.toThrow('KAMINO_LEND_WRONG_OWNER');
    // A semantic edit invalidates the authorization.
    await s.service.invalidate(simulated.id);
    await expect(s.service.begin(simulated.id, s.owner, w)).rejects.toThrow('KAMINO_LEND_REVIEW_REQUIRED');
    await s.service.review(simulated.id, simulated.review.commitment, w);
    s.clock.now += 61_000;
    await expect(s.service.begin(simulated.id, s.owner, w)).rejects.toThrow('KAMINO_LEND_REVIEW_EXPIRED');
    await expect(s.service.review(simulated.id, simulated.review.commitment, w)).rejects.toThrow('KAMINO_LEND_REVIEW_EXPIRED');
    expect((await s.service.load(simulated.id)).attempt).toBeNull();
    await expect(s.service.begin('kamino-xyz', s.owner, w)).rejects.toThrow('KAMINO_LEND_ID_INVALID');
    await expect(s.service.begin('jlend-' + '0'.repeat(32), s.owner, w)).rejects.toThrow('KAMINO_LEND_ID_INVALID');
  });

  it('cancels changed bytes, a stale Review and a replayed signature without broadcasting; a second submit of a run is refused', async () => {
    const s = await kamino(), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    // Changed bytes: the wallet signed another transaction than the reviewed one.
    const a = await reviewed(s, w), beginA = await s.service.begin(a.id, s.owner, w);
    s.chain.advance(1);
    const other = await reviewed(s, w);
    const changed = await s.service.submit(a.id, s.wallet.sign(other.review.unsignedTransaction));
    expect(changed).toMatchObject({ attempt: { state: 'CANCELLED', signature: null }, notSubmitted: true, authorization: null, error: 'KAMINO_LEND_TRANSACTION_CHANGED',
      walletDiagnostic: { stage: 'SIGN', code: 'KAMINO_LEND_TRANSACTION_CHANGED', change: expect.any(Object) } });
    expect(beginA.record.attempt?.state).toBe('PREPARED');
    // A Review past its time-to-live at submission.
    const beginOther = await s.service.begin(other.id, s.owner, w);
    s.clock.now += 61_000;
    expect(await s.service.submit(other.id, s.wallet.sign(beginOther.unsignedTransaction))).toMatchObject({ attempt: { state: 'CANCELLED' }, notSubmitted: true,
      error: 'KAMINO_LEND_REVIEW_EXPIRED' });
    s.clock.now = NOW;
    // A signature another run already claimed (its submit was interrupted before its attempt recorded it) is never broadcast twice.
    s.chain.advance(1);
    const c = await reviewed(s, w), beginC = await s.service.begin(c.id, s.owner, w), signed = s.wallet.sign(beginC.unsignedTransaction);
    const { parseTransaction, fromBase64, base58Encode } = await import('@defi-workflow-engine/reference-compiler');
    const signature = base58Encode(parseTransaction(fromBase64(signed, 2048)).signatures[0]!);
    await solanaTransactionClaim(createFileExecutionStorage(s.dir, 'KAMINO_LEND_BUSY'), `${signature}.kamino-signature`, 'kamino-' + 'a'.repeat(32), 'X');
    expect(await s.service.submit(c.id, signed)).toMatchObject({ attempt: { state: 'CANCELLED' }, notSubmitted: true, error: 'KAMINO_LEND_DUPLICATE_SIGNATURE_NOT_SUBMITTED' });
    expect(s.chain.state.sent).toHaveLength(0);
    // A run whose transaction was submitted cannot submit again.
    s.chain.advance(1);
    const d = await execute(s, w);
    expect(d.observed.verdict).toBe('RECONCILED');
    await expect(s.service.submit(d.record.id, s.wallet.sign(d.begin.unsignedTransaction))).rejects.toThrow('KAMINO_LEND_WALLET_HANDOFF_NOT_AUTHORIZED');
    await expect(s.service.begin(d.record.id, s.owner, w)).rejects.toThrow('KAMINO_LEND_EXISTING_ATTEMPT_OBSERVE_ONLY');
    expect(s.chain.state.sent).toHaveLength(1);
  });

  it('claims each reviewed message for one run: the same message again needs a fresh Simulate, unless its holder was cancelled unsigned', async () => {
    const s = await kamino(), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    const a = await reviewed(s, w), b = await reviewed(s, w);
    expect(b.review.messageHash).toBe(a.review.messageHash);
    await s.service.begin(a.id, s.owner, w);
    await expect(s.service.begin(b.id, s.owner, w)).rejects.toThrow('KAMINO_LEND_DUPLICATE_TRANSACTION_SIMULATE_AGAIN');
    expect((await s.service.load(b.id)).attempt).toBeNull();
    // The wallet declined A: nothing was signed, so B may take the message over.
    const cancelled = await s.service.walletFailure(a.id, { stage: 'SIGN', code: 'KAMINO_LEND_WALLET_REJECTED', error: { message: 'User rejected the request.' } });
    expect(cancelled).toMatchObject({ attempt: { state: 'CANCELLED' }, notSubmitted: true, authorization: null, error: 'KAMINO_LEND_WALLET_REJECTED' });
    await expect(s.service.walletFailure(a.id, { stage: 'SIGN', code: 'JUPITER_LEND_WALLET_REJECTED', error: null })).rejects.toThrow('KAMINO_LEND_DIAGNOSTIC_INVALID');
    expect((await s.service.begin(b.id, s.owner, w)).record.attempt?.state).toBe('PREPARED');
    // A PREPARED attempt observed by recovery is closed as never submitted (no signed bytes exist).
    expect(await s.service.observe(b.id)).toMatchObject({ attempt: { state: 'CANCELLED' }, notSubmitted: true, error: 'KAMINO_LEND_WALLET_NOT_SUBMITTED' });
    expect(s.chain.state.sent).toHaveLength(0);
  });

  it('an unknown submission is only observed by its signature: landed → reconciled, dropped → NOT_EXECUTED after the last valid block height; never resent', async () => {
    const landed = await kamino({ send: 'RPC_ERROR_AFTER_LANDING' }), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    const first = await execute(landed, w);
    expect(first.submitted).toMatchObject({ attempt: { state: 'SUBMISSION_RESULT_UNKNOWN' }, error: 'KAMINO_LEND_SUBMISSION_UNKNOWN_OBSERVE_EXISTING' });
    expect(first.observed).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } });
    expect(landed.chain.state.sent).toHaveLength(1);

    const dropped = await kamino({ send: 'RPC_ERROR_DROPPED' });
    const second = await execute(dropped, w);
    expect(second.observed).toMatchObject({ verdict: 'PENDING', attempt: { state: 'SUBMISSION_RESULT_UNKNOWN' }, error: 'KAMINO_LEND_TRANSACTION_NOT_OBSERVED' });
    dropped.chain.advance(200);
    const expired = await dropped.service.observe(second.record.id);
    expect(expired).toMatchObject({ verdict: 'NOT_EXECUTED', attempt: { state: 'NOT_FOUND' }, authorization: null, error: 'KAMINO_LEND_TRANSACTION_EXPIRED_NOT_EXECUTED',
      evidence: null });
    expect(expired.spentAmounts).toBeUndefined();
    expect(dropped.chain.state.sent).toHaveLength(1);

    // A broadcast the node accepted but never landed: PENDING, then NOT_EXECUTED (EXPIRED) once the blockhash can no longer land.
    const lost = await kamino({ send: 'DROPPED' }), third = await execute(lost, w);
    expect(third.submitted.attempt?.state).toBe('PENDING');
    expect(third.observed).toMatchObject({ verdict: 'PENDING', error: 'KAMINO_LEND_TRANSACTION_NOT_OBSERVED' });
    lost.chain.advance(200);
    expect(await lost.service.observe(third.record.id)).toMatchObject({ verdict: 'NOT_EXECUTED', attempt: { state: 'EXPIRED' } });
    expect(lost.chain.state.sent).toHaveLength(1);
    // MASTER-003 P03: proven, so it may be asked for again: a new Review and a new signature.
    expect((await lost.service.begin((await reviewed(lost, w)).id, lost.owner, w)).record.attempt?.state).toBe('PREPARED');
  });

  it('MASTER-003 P03: a supply that landed is never "expired, not executed" because a node failed, lagged or pruned its window; it is recognised late, never repeated', async () => {
    const s = await kamino({ send: 'RPC_ERROR_AFTER_LANDING' }), w = kaminoWorkflow('supply', 'kamino-main-sol', '1'), record = await reviewed(s, w);
    await s.service.submit(record.id, s.wallet.sign((await s.service.begin(record.id, s.owner, w)).unsignedTransaction));
    s.chain.advance(200);
    const since = record.review.simulationResult.slot, unseen = (method: string) => method === 'getSignatureStatuses' ? { context: { slot: s.chain.state.slot }, value: [null] } : method === 'getTransaction' ? null : undefined;
    for (const [name, answer] of Object.entries<(method: string, params: readonly unknown[]) => unknown>({
      'the status read fails': method => method === 'getSignatureStatuses' ? new Error('SOLANA_RPC_ERROR') : undefined,
      'the node pruned the window': (method, params) => method === 'getBlock' && (params[0] as number) <= since ? new Error('SOLANA_RPC_ERROR') : unseen(method),
      'the status node is behind the finalized slot': method => method === 'getSignatureStatuses' ? { context: { slot: since }, value: [null] } : unseen(method),
    })) {
      const node = s.make({ rpc: async (method, params) => { const said = answer(method, params); if (said instanceof Error) throw said; return said === undefined ? s.chain.rpc(method, params) : said; } });
      const observed = await node.observe(record.id);
      expect([observed.verdict, observed.attempt!.state, observed.authorization], name).toEqual(['PENDING', 'SUBMISSION_RESULT_UNKNOWN', record.authorization]);
      await expect(node.begin(record.id, s.owner, w), name).rejects.toThrow('KAMINO_LEND_EXISTING_ATTEMPT_OBSERVE_ONLY');
    }
    expect(await s.make().observe(record.id)).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } });
    expect(s.chain.state.sent).toHaveLength(1);
  });

  it('a landed transaction the program failed is REVERTED and DIVERGENT, with no evidence and no amount facts', async () => {
    const s = await kamino(), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    const record = await reviewed(s, w), begin = await s.service.begin(record.id, s.owner, w);
    // Another spend of the owner's SOL after Review: the program fails on chain (only the fee is charged).
    s.chain.fundWallet(s.owner, 1_000_000n);
    const submitted = await s.service.submit(record.id, s.wallet.sign(begin.unsignedTransaction));
    expect(submitted.attempt?.state).toBe('PENDING');
    const observed = await s.service.observe(record.id);
    expect(observed).toMatchObject({ verdict: 'DIVERGENT', attempt: { state: 'REVERTED' }, evidence: null, error: 'KAMINO_LEND_TRANSACTION_FAILED' });
    expect(observed.spentAmounts).toBeUndefined();
  });

  it('refuses another protocol\'s node, another cluster and a tampered journal', async () => {
    const s = await kamino();
    await expect(s.service.simulate(jupiterWorkflow('supply', 'jupiter-lend-earn-usdc', '1'), s.owner)).rejects.toThrow('KAMINO_LEND_PROTOCOL_MISMATCH');
    const wrong = await kamino({ genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' });
    await expect(wrong.service.simulate(kaminoWorkflow('supply', 'kamino-main-sol', '1'), wrong.owner)).rejects.toThrow('KAMINO_LEND_WRONG_CLUSTER');
    const record = await s.service.simulate(kaminoWorkflow('supply', 'kamino-main-sol', '1'), s.owner);
    const file = join(s.dir, `${record.id}.jsonl`), text = await readFile(file, 'utf8');
    await writeFile(file, text.replace('"amount":"1000000000"', '"amount":"2000000000"'));
    await expect(s.service.load(record.id)).rejects.toThrow('KAMINO_LEND_STORE_CORRUPT');
    expect(() => createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc: s.chain.rpc, journalDir: 'relative', provenance: 'MOCKED', executionEnabled: true }))
      .toThrow('KAMINO_LEND_STORAGE_INVALID');
    expect(() => createSolanaLendingService({ profile: { ...KAMINO_LEND_MAINNET }, rpc: s.chain.rpc, journalDir: s.dir, provenance: 'MOCKED', executionEnabled: true }))
      .toThrow('SOLANA_LENDING_PROFILE_INVALID');
    expect(() => createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc: s.chain.rpc, journalDir: s.dir, provenance: 'PUBLIC_DEVNET' as never, executionEnabled: true }))
      .toThrow('KAMINO_LEND_PROVENANCE_INVALID');
  });

  it('labels a public read-only run honestly until a reconciled owner-initiated execution exists', async () => {
    const s = await kamino({}, { provenance: 'PUBLIC_MAINNET', executionEnabled: false });
    const record = await s.service.simulate(kaminoWorkflow('supply', 'kamino-main-sol', '1'), s.owner);
    expect([record.provenance, record.evidenceClass]).toEqual(['PUBLIC_MAINNET', 'PUBLIC_READ_ONLY']);
  });

  it('reads markets and positions read-only, labelled MOCKED', async () => {
    const s = await kamino();
    s.chain.seedObligation(s.owner, { deposits: [{ reserve: SOL_RESERVE.reserve, liquidity: 2n * SOL }] });
    const markets = await s.service.markets();
    expect(markets.unavailable).toEqual([]);
    expect(markets.markets.map(m => m.marketId).sort()).toEqual(['kamino-main-sol', 'kamino-main-usdc', 'kamino-main-usdt']);
    expect(markets.markets.every(m => m.provenance === 'MOCKED')).toBe(true);
    const positions = await s.service.positions(s.owner);
    expect(positions).toMatchObject({ provenance: 'MOCKED', positions: [{ protocol: 'kamino-lend', manageable: true, view: { model: 'KAMINO_OBLIGATION' } }] });
    expect(s.chain.state.sent).toHaveLength(0);
  });
});

describe('Jupiter Lend coordinator (MOCKED synthetic markets, loopback Lend API)', () => {
  it('supplies USDC into Earn without the Lend API', async () => {
    const s = await jupiter({}, 'none');
    const run = await execute(s, jupiterWorkflow('supply', 'jupiter-lend-earn-usdc', '10'));
    expect(run.observed).toMatchObject({ protocol: 'jupiter-lend', verdict: 'RECONCILED', evidenceClass: 'MOCKED', spentAmounts: [{ amount: '10000000' }] });
    expect(run.record.id).toMatch(/^jlend-[a-f0-9]{32}$/);
    expect(s.chain.state.apiCalls).toEqual([]);
  });

  it('opens a vault position (first use: init_position from the Lend API), borrows, repays in full and withdraws everything', async () => {
    const s = await jupiter();
    const supply = await execute(s, jupiterWorkflow('supply', 'jupiter-lend-vault-1', '2'));
    expect(supply.record.review).toMatchObject({ product: 'JUPITER_VAULT', provider: { kind: 'JUPITER_LEND_API' }, position: { kind: 'JUPITER_VAULT_POSITION', created: true } });
    expect(supply.record.review.instructions.map(i => i.name)).toContain('init-position');
    expect(supply.observed.verdict).toBe('RECONCILED');
    expect(s.chain.state.apiCalls.every(call => call.path === '/borrow/operate-instructions' && call.body.signer === s.owner)).toBe(true);
    const borrow = await execute(s, jupiterWorkflow('borrow', 'jupiter-lend-vault-1', '20'));
    expect(borrow.record.review.risk).toMatchObject({ model: 'JUPITER_VAULT_RATIO', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2', applies: true, passed: true });
    expect(borrow.observed).toMatchObject({ verdict: 'RECONCILED', receivedAmounts: [{ amount: '20000000' }] });
    const repay = await execute(s, jupiterWorkflow('repay', 'jupiter-lend-vault-1', '30', 'FULL'));
    expect(repay.observed.verdict).toBe('RECONCILED');
    expect(repay.observed.observations.at(-1)).toMatchObject({ repayOutcome: 'FULLY_REPAID', residualDebt: '0' });
    expect(BigInt(repay.observed.spentAmounts![0]!.amount)).toBeLessThanOrEqual(BigInt(repay.record.review.maximumSpend));
    const exit = await execute(s, jupiterWorkflow('withdraw', 'jupiter-lend-vault-1', '1.9', 'FULL'));
    expect(exit.observed).toMatchObject({ verdict: 'RECONCILED' });
    expect(exit.record.review.after).toMatchObject({ model: 'JUPITER_VAULT', collateral: { amount: '0' } });
    expect(s.chain.state.sent).toHaveLength(4);
  });

  it('fails closed without the Lend API port, and through the HTTP port on the loopback the same vault operation works', async () => {
    const none = await jupiter({}, 'none');
    await expect(none.service.simulate(jupiterWorkflow('supply', 'jupiter-lend-vault-1', '1'), none.owner)).rejects.toThrow('JUPITER_LEND_PROVIDER_UNAVAILABLE');
    const chain = createMockedJupiterLendChain({ nowSeconds: Math.floor(NOW / 1000) }), wallet = createMockedSolanaWallet();
    chain.fundWallet(wallet.owner, 10n * SOL);
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url);
      const path = url.slice('http://127.0.0.1:8552/jupiter-lend-api'.length);
      return Response.json(await chain.jupiterLendApi(path, JSON.parse(String(init.body)) as Record<string, unknown>));
    }));
    const service = createSolanaLendingService({ profile: JUPITER_LEND_MAINNET, rpc: chain.rpc, journalDir: (await mkdtemp(join(tmpdir(), 'flofi-jlend-http-'))),
      provenance: 'MOCKED', executionEnabled: true, ports: { jupiterLendApi: createJupiterLendHttp('http://127.0.0.1:8552/jupiter-lend-api', undefined) },
      now: () => Number(chain.state.now) * 1000 });
    const run = await execute({ service, wallet, owner: wallet.owner }, jupiterWorkflow('supply', 'jupiter-lend-vault-1', '1'));
    expect(run.observed.verdict).toBe('RECONCILED');
    expect(urls).toEqual(['http://127.0.0.1:8552/jupiter-lend-api/borrow/operate-instructions']);
  });

  it('refuses a Kamino node and lists its own markets and positions only', async () => {
    const s = await jupiter();
    await expect(s.service.simulate(kaminoWorkflow('supply', 'kamino-main-usdc', '1'), s.owner)).rejects.toThrow('JUPITER_LEND_PROTOCOL_MISMATCH');
    const markets = await s.service.markets();
    expect(markets.markets.every(m => m.protocol === 'jupiter-lend' && m.provenance === 'MOCKED')).toBe(true);
    expect(markets.markets).toHaveLength(5);
    s.chain.createPosition(s.owner, 1, { collateral: SOL, debt: 10n * USD });
    const positions = await s.service.positions(s.owner);
    expect(positions.positions.map(p => [p.protocol, p.marketId, p.view.model])).toEqual([['jupiter-lend', 'jupiter-lend-vault-1', 'JUPITER_VAULT']]);
  });
});

describe('Solana lending deployment switches', () => {
  it('is off by default, live only when named, the MOCKED harness wins and a hosted deployment never uses it', () => {
    expect(solanaLendingConfiguredMode('kamino-lend', {})).toBe('off');
    expect(solanaLendingConfiguredMode('kamino-lend', { GRYLOO_KAMINO_LENDING: 'live' })).toBe('live');
    expect(solanaLendingConfiguredMode('kamino-lend', { GRYLOO_KAMINO_LENDING: 'true' })).toBe('off');
    expect(solanaLendingConfiguredMode('kamino-lend', { GRYLOO_KAMINO_LENDING: 'live', GRYLOO_KAMINO_LENDING_HARNESS: 'MOCKED_LOOPBACK_ONLY' })).toBe('harness');
    expect(solanaLendingConfiguredMode('jupiter-lend', { GRYLOO_KAMINO_LENDING: 'live' })).toBe('off');
    expect(solanaLendingConfiguredMode('jupiter-lend', { GRYLOO_JUPITER_LEND: 'live' })).toBe('live');
    expect(solanaLendingMode('jupiter-lend', { GRYLOO_JUPITER_LEND_HARNESS: 'MOCKED_LOOPBACK_ONLY', VERCEL: '1' })).toBe('off');
    expect(solanaLendingExecutionEnabled('kamino-lend', 'live', {})).toBe(false);
    expect(solanaLendingExecutionEnabled('kamino-lend', 'live', { GRYLOO_KAMINO_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' })).toBe(true);
    expect(solanaLendingExecutionEnabled('kamino-lend', 'live', { GRYLOO_JUPITER_LEND_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' })).toBe(false);
    expect(solanaLendingExecutionEnabled('jupiter-lend', 'harness', {})).toBe(true);
    expect(() => solanaLendingTransport('kamino-lend', 'live', { GRYLOO_SOLANA_RPC_URL: 'http://rpc.invalid' })).toThrow('KAMINO_LEND_RPC_CONFIGURATION_INVALID');
    expect(() => solanaLendingTransport('jupiter-lend', 'live', { GRYLOO_SOLANA_RPC_URL: 'https://user:pw@rpc.invalid' })).toThrow('JUPITER_LEND_RPC_CONFIGURATION_INVALID');
    expect(solanaLendingTransport('kamino-lend', 'harness', {}).ports).toEqual({});
    // Discovery has its own transport (its own queue), never the one that carries Simulate / submit / observe.
    const transport = solanaLendingTransport('kamino-lend', 'live', {});
    expect(transport.readRpc).toBeTypeOf('function');
    expect(transport.readRpc).not.toBe(transport.rpc);
    // Market reads have a third queue: never behind a wallet's long position discovery.
    expect(transport.marketsRpc).toBeTypeOf('function');
    expect(new Set([transport.rpc, transport.readRpc, transport.marketsRpc]).size).toBe(3);
    expect(typeof solanaLendingTransport('jupiter-lend', 'harness', {}).ports.jupiterLendApi).toBe('function');
  });
});

describe('Solana lending repay outcome, Earn withdrawals and exact vault repay (service level)', () => {
  it('a FULL repay whose landed position still owes debt is reconciled with the residual, never as repaid in full', async () => {
    const s = await kamino();
    const obligation = s.chain.seedObligation(s.owner, { deposits: [{ reserve: SOL_RESERVE.reserve, liquidity: 10n * SOL }] });
    await execute(s, kaminoWorkflow('borrow', 'kamino-main-usdc', '100'));
    s.chain.fundToken(s.owner, USDC.asset.mint, 150n * USD);
    const w = kaminoWorkflow('repay', 'kamino-main-usdc', '101', 'FULL');
    const record = await reviewed(s, w), begin = await s.service.begin(record.id, s.owner, w);
    expect((await s.service.submit(record.id, s.wallet.sign(begin.unsignedTransaction))).attempt?.state).toBe('PENDING');
    // After landing, the obligation still owes 7 base units of USDC (e.g. a later borrow): the read after landing shows it.
    s.chain.seedObligation(s.owner, { deposits: [{ reserve: SOL_RESERVE.reserve, liquidity: 10n * SOL }], borrows: [{ reserve: USDC.reserve, amount: 7n }] });
    expect(s.chain.obligation(obligation)!.borrows).toHaveLength(1);
    const observed = await s.service.observe(record.id);
    expect(observed).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } });
    expect(observed.observations.at(-1)).toMatchObject({ reason: 'KAMINO_LEND_REPAID_WITH_RESIDUAL_DEBT', positionEffect: 'RESIDUAL_DEBT', repayOutcome: 'RESIDUAL_DEBT',
      residualDebt: expect.stringMatching(/^[1-9][0-9]*$/) });
    expect(BigInt(observed.spentAmounts![0]!.amount)).toBeLessThanOrEqual(BigInt(record.review.maximumSpend));
    expect(JSON.stringify(observed.evidence)).not.toContain('FULLY_REPAID');
  });

  it('withdraws from Jupiter Lend Earn exactly and in full (redeem of the share balance), and repays a vault exactly within the authorized amount', async () => {
    const s = await jupiter();
    expect((await execute(s, jupiterWorkflow('supply', 'jupiter-lend-earn-usdc', '10'))).observed.verdict).toBe('RECONCILED');
    const exact = await execute(s, jupiterWorkflow('withdraw', 'jupiter-lend-earn-usdc', '4'));
    expect(exact.record.review).toMatchObject({ product: 'JUPITER_EARN', operation: 'withdraw', mode: 'EXACT', risk: { model: 'NONE', applies: false } });
    expect(exact.observed).toMatchObject({ verdict: 'RECONCILED', spentAmounts: [], receivedAmounts: [{ amount: exact.record.review.simulatedAmount }] });
    expect(BigInt(exact.observed.receivedAmounts![0]!.amount)).toBeGreaterThanOrEqual(BigInt(exact.record.review.minimumReceive));
    const full = await execute(s, jupiterWorkflow('withdraw', 'jupiter-lend-earn-usdc', '5.99', 'FULL'));
    expect(full.record.review).toMatchObject({ mode: 'FULL', after: { model: 'JUPITER_EARN', shares: '0' } });
    expect(full.record.review.instructions.map(i => i.name)).toContain('redeem');
    expect(full.observed).toMatchObject({ verdict: 'RECONCILED', receivedAmounts: [{ amount: full.record.review.simulatedAmount }] });
    // A vault EXACT repay asks the program for amount − 1 (it rounds up by one unit): the owner never spends above the authorized amount.
    await execute(s, jupiterWorkflow('supply', 'jupiter-lend-vault-1', '2'));
    await execute(s, jupiterWorkflow('borrow', 'jupiter-lend-vault-1', '20'));
    const repay = await execute(s, jupiterWorkflow('repay', 'jupiter-lend-vault-1', '5'));
    expect(repay.record.review).toMatchObject({ mode: 'EXACT', maximumSpend: '5000000' });
    expect(repay.observed).toMatchObject({ verdict: 'RECONCILED' });
    expect(repay.observed.observations.at(-1)).toMatchObject({ repayOutcome: 'PARTIAL' });
    const spent = BigInt(repay.observed.spentAmounts![0]!.amount);
    expect(spent >= 4_999_999n && spent <= 5_000_000n).toBe(true);
    expect(s.chain.state.sent).toHaveLength(6);
  });
});

describe('Solana lending operator pause and observation journal growth', () => {
  it('the operator pause refuses a new wallet request and a submission, with nothing sent; observation stays available', async () => {
    const s = await kamino(), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    const record = await reviewed(s, w);
    vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'true');
    await expect(s.service.begin(record.id, s.owner, w)).rejects.toThrow('EXECUTION_PAUSED');
    expect((await s.service.load(record.id)).attempt).toBeNull();
    vi.unstubAllEnvs();
    const begin = await s.service.begin(record.id, s.owner, w);
    vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'true');
    await expect(s.service.submit(record.id, s.wallet.sign(begin.unsignedTransaction))).rejects.toThrow('EXECUTION_PAUSED');
    expect((await s.service.load(record.id)).attempt).toMatchObject({ state: 'PREPARED', signature: null });
    vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'maybe');
    await expect(s.service.submit(record.id, s.wallet.sign(begin.unsignedTransaction))).rejects.toThrow('EXECUTION_PAUSE_CONFIGURATION_INVALID');
    expect(s.chain.state.sent).toHaveLength(0);
    vi.unstubAllEnvs();
    expect(stateOf(await s.service.submit(record.id, s.wallet.sign(begin.unsignedTransaction)))).toEqual(['PENDING', 'PENDING']);
    vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'true');
    expect((await s.service.observe(record.id)).verdict).toBe('RECONCILED');
    expect(s.chain.state.sent).toHaveLength(1);
  });

  it('observations that establish nothing new append nothing; a flapping diagnostic stops growing the journal past its soft limit; the run still settles', async () => {
    const chain = createMockedKaminoChain({ send: 'DROPPED' }), wallet = createMockedSolanaWallet();
    chain.fundWallet(wallet.owner, 5n * SOL);
    const dir = await mkdtemp(join(tmpdir(), 'flofi-kamino-observe-'));
    let flaky = false, toggle = false;
    // An RPC that, when flaky, answers the status lookup with a rate limit every other time (the diagnostic alternates).
    const rpc = async (method: string, params: readonly unknown[]) => {
      if (flaky && method === 'getSignatureStatuses' && (toggle = !toggle)) throw new Error('SOLANA_RPC_RATE_LIMITED');
      return chain.rpc(method, params);
    };
    const service = createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc, journalDir: dir, provenance: 'MOCKED', executionEnabled: true, now: () => NOW });
    const s = { service, wallet, owner: wallet.owner };
    const run = await execute(s, kaminoWorkflow('supply', 'kamino-main-sol', '1'));
    expect(run.observed).toMatchObject({ verdict: 'PENDING', attempt: { state: 'PENDING' }, error: 'KAMINO_LEND_TRANSACTION_NOT_OBSERVED' });
    const file = join(dir, `${run.record.id}.jsonl`), size = async () => (await readFile(file)).length;
    const settled = await size();
    for (let i = 0; i < 5; i++) expect(await service.observe(run.record.id)).toEqual(run.observed);
    expect(await size()).toBe(settled);
    // Below the soft limit a changed diagnostic is still recorded (one line per change).
    flaky = true;
    expect((await service.observe(run.record.id)).error).toBe('SOLANA_RPC_RATE_LIMITED');
    expect((await service.observe(run.record.id)).error).toBe('KAMINO_LEND_TRANSACTION_NOT_OBSERVED');
    expect(await size()).toBeGreaterThan(settled);
    // A journal already past half the store limit (identical history lines are a valid append-only history) appends no further diagnostics.
    const text = await readFile(file, 'utf8'), last = text.trimEnd().split('\n').at(-1)! + '\n';
    await writeFile(file, text + last.repeat(Math.ceil((8_400_000 - text.length) / last.length)));
    const padded = await size();
    expect(padded).toBeGreaterThan(8_388_608);
    for (let i = 0; i < 4; i++) expect((await service.observe(run.record.id)).verdict).toBe('PENDING');
    expect(await size()).toBe(padded);
    // The state transition still to come always fits: past the last valid block height the run is NOT_EXECUTED, never stuck.
    flaky = false;
    chain.advance(200);
    expect(await service.observe(run.record.id)).toMatchObject({ verdict: 'NOT_EXECUTED', attempt: { state: 'EXPIRED' }, error: 'KAMINO_LEND_TRANSACTION_EXPIRED_NOT_EXECUTED' });
    expect(await size()).toBeGreaterThan(padded);
    expect(chain.state.sent).toHaveLength(1);
  }, 120_000);
});

describe('Solana lending coordinator: RPC unavailability, absence proof and invalidation (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 fixes)', () => {
  /** A Kamino Lend service over an RPC the test can break per method (`fail`: a non-coded transport error; `answer`: a substituted answer). */
  async function broken(options: MockedKaminoOptions = {}) {
    const chain = createMockedKaminoChain(options), wallet = createMockedSolanaWallet();
    chain.fundWallet(wallet.owner, 5n * SOL);
    const fail = new Set<string>(), answer = new Map<string, (params: readonly unknown[]) => unknown>(), calls: [string, unknown][] = [];
    const rpc = async (method: string, params: readonly unknown[]) => {
      calls.push([method, params[0]]);
      if (fail.has(method)) throw new TypeError('fetch failed');
      const substitute = answer.get(method);
      return substitute ? substitute(params) : chain.rpc(method, params);
    };
    const service = createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc, journalDir: await mkdtemp(join(tmpdir(), 'flofi-kamino-broken-')), provenance: 'MOCKED',
      executionEnabled: true, now: () => NOW });
    return { chain, wallet, owner: wallet.owner, service, fail, answer, calls };
  }

  it('an RPC that cannot answer the cluster check is unavailability, never a wrong cluster; a different genesis still is', async () => {
    const s = await broken(), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    const record = await reviewed(s, w);
    s.fail.add('getGenesisHash');
    await expect(s.service.begin(record.id, s.owner, w)).rejects.toThrow('KAMINO_LEND_RPC_UNAVAILABLE');
    expect((await s.service.load(record.id)).attempt).toBeNull();
    s.fail.delete('getGenesisHash'); s.answer.set('getGenesisHash', () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
    await expect(s.service.begin(record.id, s.owner, w)).rejects.toThrow('KAMINO_LEND_WRONG_CLUSTER');
    expect(s.chain.state.sent).toHaveLength(0);
  });

  it('submit: an RPC failure after the signed bytes verified is KAMINO_LEND_RPC_UNAVAILABLE (cancelled, nothing sent, no wallet "change"); changed bytes stay TRANSACTION_CHANGED', async () => {
    for (const method of ['getGenesisHash', 'getBlockHeight']) {
      const s = await broken(), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
      const record = await reviewed(s, w), begin = await s.service.begin(record.id, s.owner, w);
      s.fail.add(method);
      const refused = await s.service.submit(record.id, s.wallet.sign(begin.unsignedTransaction));
      expect(refused, method).toMatchObject({ attempt: { state: 'CANCELLED', signature: null }, notSubmitted: true, authorization: null, error: 'KAMINO_LEND_RPC_UNAVAILABLE',
        submissionError: 'KAMINO_LEND_RPC_UNAVAILABLE', walletDiagnostic: { code: 'KAMINO_LEND_RPC_UNAVAILABLE' } });
      expect(refused.walletDiagnostic?.change, method).toBeUndefined();
      expect(s.calls.some(([m]) => m === 'sendTransaction'), method).toBe(false);
      expect(s.chain.state.sent, method).toHaveLength(0);
    }
    // A coded RPC refusal after verification is unavailability too (never a claim about the wallet's bytes).
    const coded = await broken(), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    const record = await reviewed(coded, w), begin = await coded.service.begin(record.id, coded.owner, w);
    coded.answer.set('getBlockHeight', () => { throw new Error('SOLANA_RPC_RATE_LIMITED'); });
    expect(await coded.service.submit(record.id, coded.wallet.sign(begin.unsignedTransaction))).toMatchObject({ attempt: { state: 'CANCELLED' }, error: 'KAMINO_LEND_RPC_UNAVAILABLE' });
    // Bytes that fail verification are still described as a wallet change, whatever the RPC does.
    const changed = await broken();
    const a = await reviewed(changed, w), beginA = await changed.service.begin(a.id, changed.owner, w);
    changed.chain.advance(1);
    const other = await reviewed(changed, w);
    changed.fail.add('getGenesisHash');
    expect(await changed.service.submit(a.id, changed.wallet.sign(other.review.unsignedTransaction))).toMatchObject({ attempt: { state: 'CANCELLED' },
      error: 'KAMINO_LEND_TRANSACTION_CHANGED', walletDiagnostic: { change: expect.any(Object) } });
    expect(beginA.record.attempt?.state).toBe('PREPARED');
    expect(changed.chain.state.sent).toHaveLength(0);
  });

  it('NOT_EXECUTED only on the absence proof at the status answer\'s own context slot: never from a separately read block height, never while that block is unavailable', async () => {
    const s = await broken({ send: 'DROPPED' }), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    const run = await execute(s, w);
    expect(run.observed).toMatchObject({ verdict: 'PENDING', attempt: { state: 'PENDING' }, error: 'KAMINO_LEND_TRANSACTION_NOT_OBSERVED' });
    // Another (further-ahead) node answering getBlockHeight past validity proves nothing: the context-slot block is still within validity.
    s.answer.set('getBlockHeight', () => run.record.review.lastValidBlockHeight + 1_000);
    s.calls.length = 0;
    expect(await s.service.observe(run.record.id)).toMatchObject({ verdict: 'PENDING', attempt: { state: 'PENDING' }, error: 'KAMINO_LEND_TRANSACTION_NOT_OBSERVED' });
    expect(s.calls.filter(([m]) => m === 'getBlockHeight')).toEqual([]);
    s.answer.delete('getBlockHeight');
    // Past validity, but the finalized block at the status answer's context slot is not available: still confirming, observe again.
    s.chain.advance(200);
    s.answer.set('getBlock', () => null);
    expect(await s.service.observe(run.record.id)).toMatchObject({ verdict: 'PENDING', attempt: { state: 'PENDING' }, error: 'KAMINO_LEND_ABSENCE_PROOF_UNAVAILABLE' });
    // MASTER-003 P03: proven past validity, but by a node that no longer keeps the attempt's window: it would say "not there" of one that landed too.
    s.answer.set('getBlock', (params?: readonly unknown[]) => (params![0] as number) <= run.record.review.simulationResult.slot ? null : { blockHeight: run.record.review.lastValidBlockHeight + 1 });
    expect(await s.service.observe(run.record.id)).toMatchObject({ verdict: 'PENDING', attempt: { state: 'PENDING' }, error: 'KAMINO_LEND_TRANSACTION_NOT_OBSERVED' });
    s.answer.delete('getBlock');
    s.calls.length = 0;
    expect(await s.service.observe(run.record.id)).toMatchObject({ verdict: 'NOT_EXECUTED', attempt: { state: 'EXPIRED' }, error: 'KAMINO_LEND_TRANSACTION_EXPIRED_NOT_EXECUTED' });
    // The proof is the block at the status answer's own context slot (finalized), not a block height read on its own.
    expect(s.calls.map(([m]) => m)).toContain('getBlock');
    expect(s.calls.filter(([m]) => m === 'getBlockHeight')).toEqual([]);
    expect(s.chain.state.sent).toHaveLength(1);
  });

  it('a semantic edit invalidates only while nothing can have been sent: never a submitted, observed or settled run', async () => {
    const s = await kamino(), w = kaminoWorkflow('supply', 'kamino-main-sol', '1');
    // No attempt yet, and a PREPARED attempt (the wallet was asked, no bytes reached FloFi): the authorization is withdrawn.
    const open = await reviewed(s, w);
    expect(await s.service.invalidate(open.id)).toMatchObject({ authorization: null, error: 'KAMINO_LEND_SEMANTIC_EDIT_REQUIRES_REVIEW' });
    s.chain.advance(1);
    const prepared = await reviewed(s, w);
    await s.service.begin(prepared.id, s.owner, w);
    expect(await s.service.invalidate(prepared.id)).toMatchObject({ authorization: null, error: 'KAMINO_LEND_SEMANTIC_EDIT_REQUIRES_REVIEW', attempt: { state: 'PREPARED' } });
    // A reconciled run keeps its verdict, authorization and (absent) error untouched.
    s.chain.advance(1);
    const done = await execute(s, w);
    expect(done.observed.verdict).toBe('RECONCILED');
    expect(await s.service.invalidate(done.record.id)).toEqual(done.observed);
    // A submitted run that is still pending keeps being observed as it is.
    const lost = await kamino({ send: 'DROPPED' }), pending = await execute(lost, w);
    expect(pending.observed).toMatchObject({ verdict: 'PENDING', attempt: { state: 'PENDING' } });
    expect(await lost.service.invalidate(pending.record.id)).toEqual(await lost.service.load(pending.record.id));
    expect((await lost.service.load(pending.record.id)).error).toBe('KAMINO_LEND_TRANSACTION_NOT_OBSERVED');
  });
});

describe('Solana lending discovery transport', () => {
  it('reads markets and positions on the separate read transport only, sharing one chain read between concurrent identical requests', async () => {
    const chain = createMockedKaminoChain(), owner = createMockedSolanaWallet().owner;
    chain.seedObligation(owner, { deposits: [{ reserve: SOL_RESERVE.reserve, liquidity: 2n * SOL }] });
    const main: string[] = [], reads: string[] = [];
    const service = createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, journalDir: await mkdtemp(join(tmpdir(), 'flofi-kamino-reads-')), provenance: 'MOCKED',
      executionEnabled: true, now: () => NOW,
      rpc: async (method, params) => { main.push(method); return chain.rpc(method, params); },
      readRpc: async (method, params) => { reads.push(method); return chain.rpc(method, params); } });
    const single = await service.positions(owner), count = reads.length;
    expect(single).toMatchObject({ provenance: 'MOCKED', positions: [{ protocol: 'kamino-lend' }] });
    expect(reads).toContain('getProgramAccounts');
    const [a, b] = await Promise.all([service.positions(owner), service.positions(owner)]);
    expect(a).toEqual(single);
    expect(b).toBe(a);
    expect(reads).toHaveLength(2 * count);
    expect((await service.markets()).markets).toHaveLength(3);
    expect(main).toEqual([]);
    await expect(service.positions('0x' + '1'.repeat(40))).rejects.toThrow();
  });
  it('serves markets on their own transport (never queued behind positions) and bounds both reads by a server-side deadline that drops queued calls', async () => {
    const chain = createMockedKaminoChain(), owner = createMockedSolanaWallet().owner;
    const positions: string[] = [], markets: string[] = [], contexts: (AbortSignal | undefined)[] = [];
    const base = { profile: KAMINO_LEND_MAINNET, journalDir: await mkdtemp(join(tmpdir(), 'flofi-kamino-deadline-')), provenance: 'MOCKED' as const, executionEnabled: true, now: () => NOW,
      rpc: async () => { throw new Error('operation transport used'); } };
    const service = createSolanaLendingService({ ...base,
      readRpc: async (method, params) => { positions.push(method); return chain.rpc(method, params); },
      marketsRpc: (async (method: string, params: readonly unknown[], context?: { signal?: AbortSignal }) => { markets.push(method); contexts.push(context?.signal);
        return chain.rpc(method, params); }) as typeof chain.rpc });
    expect((await service.markets()).markets).toHaveLength(3);
    await service.positions(owner);
    expect(markets).toEqual(['getGenesisHash', 'getMultipleAccounts']);
    expect(positions).toContain('getProgramAccounts');
    // Every call carries the read's deadline signal (the paced transport drops a call whose signal aborted before its turn).
    expect(contexts.every(signal => signal instanceof AbortSignal)).toBe(true);
    // A read that hangs past the deadline answers a closed timeout, and its later calls are never made.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const seen: string[] = [];
      let release: () => void = () => undefined;
      const slow = createSolanaLendingService({ ...base, readDeadlineMs: 1_000,
        readRpc: async (method, params) => { seen.push(method); if (method === 'getProgramAccounts') await new Promise<void>(resolve => { release = resolve; }); return chain.rpc(method, params); } });
      const pending = slow.positions(owner).then(() => 'resolved', (e: Error) => e.message);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toBe('SOLANA_LENDING_READ_TIMEOUT');
      const before = seen.length;
      release();
      await vi.advanceTimersByTimeAsync(10);
      expect(seen).toHaveLength(before);
    } finally { vi.useRealTimers(); }
  });
});

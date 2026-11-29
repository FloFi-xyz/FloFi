// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the exactly-once run lifecycle of one Kamino Lend / Jupiter Lend operation. MOCKED only: synthetic
 * Reviews assembled with the compiler's shared lending core and signed by an in-memory disposable wallet; nothing is broadcast.
 */
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { createSolanaLendingNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { applyMockedPhantomLighthouseGuards, base58Encode, buildSolanaLendingArtifacts, compileSolanaLendingMessage, createAtaIdempotent, createMockedSolanaWallet,
  finishSolanaLendingReview, ownerTokenAccount, setComputeUnitLimit, setComputeUnitPrice, sha256Hex, solanaLendingIntent, solanaSwapHash, toBase64, u64Bytes,
  unsignedTransactionBytes, verifySignedSolanaLending, type SolanaLendingPositionView, type SolanaLendingReview } from '@defi-workflow-engine/reference-compiler';
import { createSolanaLendingRun, prepareSolanaLendingAttempt, recordSolanaLendingSignature, solanaLendingAttemptResolved, solanaLendingObservationDecision, solanaLendingRunId,
  solanaLendingTransition, SOLANA_LENDING_TERMINAL_STATES, validateSolanaLendingRun, type SolanaLendingRun } from '../src/solana-lending.js';

const CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const NOW = Date.parse('2026-11-29T03:00:00.000Z'), SLOT = 475_200_000, HEIGHT = 453_000_000, LVBH = HEIGHT + 150;
const key = (label: string) => base58Encode(sha256(new TextEncoder().encode(`flofi-lending-executor-test:${label}`)));
// Registry market addresses (Kamino Main Market USDC reserve, Jupiter Lend Earn USDC); program ids are the pinned KLend and Jupiter Lend Lending programs.
const MARKETS = { kamino: { protocol: 'kamino-lend', market: 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59', program: 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD' },
  jlend: { protocol: 'jupiter-lend', market: '2vVYHYM8VYnvZqQWpTJSj8o8DBf1wM8pVs3bsTgYZiqJ', program: 'jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9' },
  // Jupiter Lend Borrow vault 1 (SOL collateral / USDC debt) config PDA and the Vaults program: USDC is the debt asset (borrow / repay).
  vault: { protocol: 'jupiter-lend', market: 'nMzVs8GiXMVUENEwkev7JZfDcCENmz18ScheeVRdnb1', program: 'jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi' } } as const;
type Which = keyof typeof MARKETS;

function lendingReview(owner: string, which: Which, operation: 'supply' | 'borrow' | 'repay' = 'supply', amount = 25_000_000n): SolanaLendingReview {
  const m = MARKETS[which];
  const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: `wf-${which}`, revision: 3, resourceEdges: [], nodes: [createSolanaLendingNode('node-001', { chain: CHAIN,
    protocol: m.protocol, operation, market: m.market, asset: { mint: USDC, decimals: 6, program: 'spl-token' }, amount: amount.toString(), mode: 'EXACT', position: 'DEFAULT' })] };
  const intent = solanaLendingIntent(workflow, owner), ata = ownerTokenAccount(owner, intent.asset), spends = operation === 'supply' || operation === 'repay';
  const instructions = [setComputeUnitLimit(300_000), ...setComputeUnitPrice('200000'), createAtaIdempotent(owner, owner, USDC, TOKEN), { programId: m.program, accounts: [
    { pubkey: owner, isSigner: true, isWritable: true }, { pubkey: ata, isSigner: false, isWritable: true }, { pubkey: m.market, isSigner: false, isWritable: true }],
    data: Uint8Array.from([9, 9, 9, 9, 9, 9, 9, 9, ...u64Bytes(amount)]) }];
  const bytes = compileSolanaLendingMessage(owner, instructions, key('blockhash'), {}, intent.profile.codePrefix);
  const message = toBase64(bytes), messageHash = sha256Hex(bytes), observedAt = new Date(NOW).toISOString(), expiresAt = new Date(NOW + 60_000).toISOString();
  const view: SolanaLendingPositionView = which === 'kamino' ? { model: 'KAMINO_OBLIGATION', obligation: key('obligation'), exists: true, lendingMarket: '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF',
    tag: 0, elevationGroup: 0, deposits: [], borrows: [], depositedValueUsd: '0.000000', debtValueUsd: '0.000000', adjustedDebtValueUsd: '0.000000', borrowLimitUsd: '0.000000',
    liquidationLimitUsd: '0.000000', ltvBps: null, maxLtvBps: null, liquidationLtvBps: null, slot: SLOT, source: 'CHAIN_RECOMPUTED' }
    : which === 'jlend' ? { model: 'JUPITER_EARN', fTokenMint: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D', shareAccount: key('shares'), shares: '0',
      underlying: { mint: USDC, symbol: 'USDC', decimals: 6, amount: '0' }, exchangePrice: '1000000000000', slot: SLOT, source: 'CHAIN_RECOMPUTED' }
      : { model: 'JUPITER_VAULT', vaultId: 1, position: key('vault-position'), nftId: 7, positionMint: key('vault-position-mint'), exists: true,
        collateral: { mint: 'So11111111111111111111111111111111111111112', symbol: 'SOL', decimals: 9, amount: '2000000000' }, debt: { mint: USDC, symbol: 'USDC', decimals: 6, amount: '50000000' },
        oraclePrice: '140000000000000000', debtRatioBps: 1800, collateralFactorBps: 8000, liquidationThresholdBps: 8500, liquidationMaxLimitBps: 9000, slot: SLOT, source: 'CHAIN_RECOMPUTED' };
  const risk = { model: 'NONE', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2', applies: false, measuredBps: null, liquidationBps: null, limitBps: null, passed: true } as const;
  const maximumSpend = spends ? amount : 0n, minimumReceive = spends ? 0n : amount, fee = 5_000n + 60_000n;
  const artifacts = buildSolanaLendingArtifacts({ intent, workflow, stateArtifact: { slot: SLOT }, messageHash, programs: [{ address: m.program, version: '1.0.0', functionId: operation }],
    maximumSpend, minimumReceive, maximumNetworkCostLamports: fee, lastValidBlockHeight: LVBH, observedAt, expiresAt, risk });
  return finishSolanaLendingReview(intent, workflow, { simulatedAmount: amount.toString(), maximumSpend: maximumSpend.toString(), minimumReceive: minimumReceive.toString(),
    position: which === 'kamino' ? { kind: 'KAMINO_OBLIGATION', address: key('obligation'), id: '0', created: false } : which === 'jlend'
      ? { kind: 'JUPITER_EARN_SHARES', address: key('shares'), id: null, created: false } : { kind: 'JUPITER_VAULT_POSITION', address: key('vault-position'), id: '7', created: false },
    before: view, after: { ...view, source: 'SIMULATED' }, risk, setup: [], accountCreationLamports: '0',
    instructions: instructions.map(ix => ({ programId: ix.programId, name: ix.programId === m.program ? operation : 'setup' })),
    provider: which === 'vault' ? { kind: 'JUPITER_LEND_API', endpoint: 'https://api.jup.ag/lend/v1/borrow/operate-instructions', observedAt } : null,
    state: { slot: SLOT, ownerLamports: '3000000000' }, blockhash: key('blockhash'), lastValidBlockHeight: LVBH, computeUnitLimit: 300_000, computeUnitPrice: '200000',
    estimatedFeeLamports: fee.toString(), maximumNetworkCostLamports: fee.toString(), message, messageHash, unsignedTransaction: toBase64(unsignedTransactionBytes(bytes)), lookupTables: {},
    simulationResult: { slot: SLOT, unitsConsumed: 200_000, logs: [], ownerLamportsBefore: '3000000000', ownerLamportsAfter: (3_000_000_000n - fee).toString(),
      tokens: [{ account: ata, mint: USDC, decimals: 6, role: 'ASSET', before: '50000000', after: (50_000_000n + (spends ? -amount : amount)).toString(), closed: false }] }, artifacts, expiresAt });
}
function fixture(which: Which = 'kamino', operation: 'supply' | 'borrow' | 'repay' = 'supply') {
  const wallet = createMockedSolanaWallet(), review = lendingReview(wallet.owner, which, operation);
  return { wallet, review, run: createSolanaLendingRun(review, 'MOCKED', NOW) };
}
const accepted = (run: SolanaLendingRun) => ({ ...run, authorization: run.review.commitment });
/** Re-commit a changed Review so only the targeted check can refuse it. */
const recommitted = (review: SolanaLendingReview, patch: Partial<SolanaLendingReview>): SolanaLendingReview => {
  const { commitment: _c, ...content } = { ...review, ...patch };
  void _c;
  return { ...content, commitment: solanaSwapHash(content) } as SolanaLendingReview;
};

describe('Solana lending run creation', () => {
  it.each([['kamino', 'kamino', 'supply'], ['kamino', 'kamino', 'borrow'], ['jlend', 'jlend', 'supply']] as const)('creates a %s run with its own id, journal and step names', (which, prefix, operation) => {
    const { review, run } = fixture(which, operation);
    expect(run).toMatchObject({ format: 'gryloo.solana-lending-run.v1', protocol: review.protocol, operation, workflow: review.workflow, provenance: 'MOCKED', authorization: null,
      attempt: null, verdict: 'PENDING', ownerInitiated: false, createdAt: new Date(NOW).toISOString(), observations: [], evidence: null });
    expect(run.id).toMatch(new RegExp(`^${prefix}-[a-f0-9]{32}$`));
    expect(solanaLendingRunId(review).test(run.id)).toBe(true);
    expect(run.journal.entries.map(e => [e.level, e.entityId, e.segmentId, e.stepId, e.toState])).toEqual([
      ['workflow', review.workflow.workflowId, null, null, 'DRAFT'], ['segment', `${prefix}-segment`, `${prefix}-segment`, null, 'PLANNED'],
      ['step', `${prefix}-${operation}`, `${prefix}-segment`, `${prefix}-${operation}`, 'PLANNED'], ['workflow', review.workflow.workflowId, null, null, 'REVIEWED'],
      ['workflow', review.workflow.workflowId, null, null, 'SIMULATED']]);
    expect(run.journal.entries.every(e => e.recordedAt === new Date(NOW).toISOString())).toBe(true);
    validateSolanaLendingRun(run);
    // Two runs of one Review never share an id.
    expect(createSolanaLendingRun(review, 'MOCKED', NOW).id).not.toBe(run.id);
    expect(createSolanaLendingRun(review, 'PUBLIC_MAINNET', NOW, `${prefix}-${'0'.repeat(32)}`).id).toBe(`${prefix}-${'0'.repeat(32)}`);
  });
  it('refuses another protocol\'s id, a non-mainnet provenance, a changed Review and a broken clock', () => {
    const { review } = fixture('kamino'), earn = fixture('jlend').review;
    expect(() => createSolanaLendingRun(review, 'MOCKED', NOW, 'jlend-' + 'a'.repeat(32))).toThrow('KAMINO_LEND_ID_INVALID');
    expect(() => createSolanaLendingRun(earn, 'MOCKED', NOW, 'kamino-' + 'a'.repeat(32))).toThrow('JUPITER_LEND_ID_INVALID');
    expect(() => createSolanaLendingRun(review, 'MOCKED', NOW, 'kamino-' + 'A'.repeat(32))).toThrow('KAMINO_LEND_ID_INVALID');
    expect(() => createSolanaLendingRun(review, 'PUBLIC_DEVNET' as never, NOW)).toThrow('KAMINO_LEND_PROVENANCE_INVALID');
    expect(() => createSolanaLendingRun({ ...review, amount: '1' }, 'MOCKED', NOW)).toThrow('KAMINO_LEND_AUTHORIZATION_INVALID');
    expect(() => createSolanaLendingRun({ ...review, format: 'gryloo.jupiter-review.v1' } as never, 'MOCKED', NOW)).toThrow('KAMINO_LEND_AUTHORIZATION_INVALID');
    expect(() => createSolanaLendingRun({ ...review, protocol: 'aave-v3' } as never, 'MOCKED', NOW)).toThrow('SOLANA_LENDING_AUTHORIZATION_INVALID');
    // Re-committed but inconsistent: the node no longer names the reviewed market / operation, or the plan names another step.
    expect(() => createSolanaLendingRun(recommitted(review, { market: MARKETS.jlend.market }), 'MOCKED', NOW)).toThrow('KAMINO_LEND_AUTHORIZATION_INVALID');
    expect(() => createSolanaLendingRun(recommitted(review, { operation: 'borrow' }), 'MOCKED', NOW)).toThrow('KAMINO_LEND_AUTHORIZATION_INVALID');
    expect(() => createSolanaLendingRun(recommitted(review, { protocol: 'jupiter-lend' }), 'MOCKED', NOW)).toThrow('JUPITER_LEND_AUTHORIZATION_INVALID');
    const plan = { ...review.plan, segments: [{ ...review.plan.segments[0]!, steps: [{ ...review.plan.segments[0]!.steps[0]!, stepId: 'kamino-borrow' }] }] };
    expect(() => createSolanaLendingRun(recommitted(review, { plan }), 'MOCKED', NOW)).toThrow('KAMINO_LEND_AUTHORIZATION_INVALID');
    expect(() => createSolanaLendingRun(review, 'MOCKED', Number.NaN)).toThrow('KAMINO_LEND_CLOCK_INVALID');
  });
});

describe('Solana lending exactly-once attempt lifecycle', () => {
  it('requires the accepted Review and prepares one durable attempt before any wallet request', () => {
    const { run, review } = fixture();
    expect(() => prepareSolanaLendingAttempt(run, HEIGHT)).toThrow('KAMINO_LEND_REVIEW_REQUIRED');
    expect(() => prepareSolanaLendingAttempt({ ...run, authorization: '0x' + '1'.repeat(64) }, HEIGHT)).toThrow('KAMINO_LEND_REVIEW_REQUIRED');
    const prepared = prepareSolanaLendingAttempt(accepted(run), HEIGHT, NOW + 1_000);
    expect(prepared).toMatchObject({ ownerInitiated: true, attempt: { state: 'PREPARED', signature: null, transaction: null, messageHash: review.messageHash, preparedAtBlockHeight: HEIGHT,
      reconciled: false } });
    expect(prepared.journal.entries.at(-1)).toMatchObject({ level: 'attempt', entityId: `${run.id}.supply`, executionAttemptId: `${run.id}.supply`, stepId: 'kamino-supply',
      segmentId: 'kamino-segment', toState: 'PREPARED' });
    validateSolanaLendingRun(prepared);
    // An existing attempt is observe-only: never a second economic intent for the same run.
    expect(() => prepareSolanaLendingAttempt(prepared, HEIGHT)).toThrow('KAMINO_LEND_EXISTING_ATTEMPT_OBSERVE_ONLY');
    expect(() => prepareSolanaLendingAttempt(accepted(run), LVBH)).toThrow('KAMINO_LEND_REVIEW_EXPIRED');
    expect(() => prepareSolanaLendingAttempt(accepted(run), Number.NaN)).toThrow('KAMINO_LEND_REVIEW_EXPIRED');
    expect(() => prepareSolanaLendingAttempt(accepted(run), HEIGHT, NOW + 60_000)).toThrow('KAMINO_LEND_REVIEW_EXPIRED');
    expect(() => prepareSolanaLendingAttempt({ ...accepted(run), verdict: 'NOT_EXECUTED' }, HEIGHT)).toThrow('KAMINO_LEND_RUN_TERMINAL');
  });
  it('persists the verified signature and signed bytes before broadcast and never changes the transaction identity', () => {
    const { run, review, wallet } = fixture('jlend');
    const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
    expect(() => recordSolanaLendingSignature(accepted(run), signed)).toThrow('JUPITER_LEND_ATTEMPT_NOT_PREPARED');
    const prepared = prepareSolanaLendingAttempt(accepted(run), HEIGHT);
    const submitting = recordSolanaLendingSignature(prepared, signed);
    expect(submitting.attempt).toMatchObject({ state: 'SUBMITTING', signature: signed.signature, transaction: signed.transaction });
    expect(submitting.attempt).not.toHaveProperty('walletGuard');
    expect(submitting.journal.entries.at(-1)?.toState).toBe('SUBMITTING');
    validateSolanaLendingRun(submitting);
    // Duplicate: the attempt already has its signature.
    expect(() => recordSolanaLendingSignature(submitting, signed)).toThrow('JUPITER_LEND_ATTEMPT_NOT_PREPARED');
    // Another wallet's signature over the reviewed bytes, a replay of bytes signed for another Review, and a misreported identity are refused.
    expect(() => recordSolanaLendingSignature(prepared, verifySignedSolanaLending({ ...review, owner: createMockedSolanaWallet().owner }, createMockedSolanaWallet().sign(review.unsignedTransaction))))
      .toThrow();
    const stranger = createMockedSolanaWallet(), strangerSigned = stranger.sign(review.unsignedTransaction);
    expect(() => recordSolanaLendingSignature(prepared, { signature: signed.signature, transaction: strangerSigned })).toThrow('JUPITER_LEND_SIGNATURE_INVALID');
    const other = lendingReview(wallet.owner, 'kamino');
    const replay = verifySignedSolanaLending(other, wallet.sign(other.unsignedTransaction));
    expect(() => recordSolanaLendingSignature(prepared, replay)).toThrow('JUPITER_LEND_TRANSACTION_CHANGED');
    expect(() => recordSolanaLendingSignature(prepared, { ...signed, signature: replay.signature })).toThrow('JUPITER_LEND_TRANSACTION_CHANGED');
    expect(() => recordSolanaLendingSignature(prepared, { ...signed, transaction: 'not base64!' })).toThrow('JUPITER_LEND_TRANSACTION_CHANGED');
    expect(() => recordSolanaLendingSignature({ ...prepared, authorization: null }, signed)).toThrow('JUPITER_LEND_REVIEW_REQUIRED');
  });
  it('records a verified wallet guard with the signed bytes', () => {
    const { run, review, wallet } = fixture('kamino');
    const guarded = applyMockedPhantomLighthouseGuards(review.unsignedTransaction, { lamportsAtLeast: 1n });
    const signed = verifySignedSolanaLending(review, wallet.sign(guarded));
    const prepared = prepareSolanaLendingAttempt(accepted(run), HEIGHT);
    // A caller that drops (or invents) the guard does not match the verified bytes.
    expect(() => recordSolanaLendingSignature(prepared, { signature: signed.signature, transaction: signed.transaction })).toThrow('KAMINO_LEND_TRANSACTION_CHANGED');
    const submitting = recordSolanaLendingSignature(prepared, signed);
    expect(submitting.attempt?.walletGuard).toEqual(signed.walletGuard);
    validateSolanaLendingRun(submitting);
    expect(() => validateSolanaLendingRun({ ...submitting, attempt: { ...submitting.attempt!, walletGuard: undefined } } as unknown as SolanaLendingRun)).toThrow('KAMINO_LEND_STORE_CORRUPT');
  });
  it('moves only along the closed state machine and never back to submission', () => {
    const { run, review, wallet } = fixture();
    const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
    const prepared = prepareSolanaLendingAttempt(accepted(run), HEIGHT), submitting = recordSolanaLendingSignature(prepared, signed);
    const pending = solanaLendingTransition(submitting, 'PENDING'), confirmed = solanaLendingTransition(pending, 'CONFIRMED', { reconciled: true });
    expect(confirmed.journal.entries.filter(e => e.level === 'attempt').map(e => e.toState)).toEqual(['PREPARED', 'SUBMITTING', 'PENDING', 'CONFIRMED']);
    validateSolanaLendingRun({ ...confirmed, verdict: 'RECONCILED', observations: [{ verdict: 'RECONCILED', reason: 'KAMINO_LEND_TRANSACTION_AND_POSITION_VERIFIED', found: true,
      signature: signed.signature, slot: SLOT + 3 }] });
    // Same-state is idempotent and journals nothing.
    expect(solanaLendingTransition(pending, 'PENDING').journal.entries).toHaveLength(pending.journal.entries.length);
    const invalid = 'KAMINO_LEND_ATTEMPT_TRANSITION_INVALID';
    expect(() => solanaLendingTransition(prepared, 'PENDING')).toThrow(invalid);
    expect(() => solanaLendingTransition(prepared, 'SUBMITTING')).toThrow(invalid);
    expect(() => solanaLendingTransition(pending, 'SUBMITTING')).toThrow(invalid);
    expect(() => solanaLendingTransition(solanaLendingTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN'), 'SUBMITTING')).toThrow(invalid);
    expect(() => solanaLendingTransition(pending, 'CONFIRMED')).toThrow(invalid);
    expect(() => solanaLendingTransition(pending, 'REVERTED', { reconciled: true })).toThrow(invalid);
    expect(() => solanaLendingTransition(confirmed, 'PENDING')).toThrow(invalid);
    expect(() => solanaLendingTransition(solanaLendingTransition(solanaLendingTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN'), 'NOT_FOUND'), 'PENDING')).toThrow(invalid);
    expect(() => solanaLendingTransition(solanaLendingTransition(prepared, 'CANCELLED'), 'SUBMITTING')).toThrow(invalid);
    expect(() => solanaLendingTransition(solanaLendingTransition(pending, 'EXPIRED'), 'CONFIRMED', { reconciled: true })).toThrow(invalid);
    expect(() => solanaLendingTransition(pending, 'DONE' as never)).toThrow(invalid);
    expect(() => solanaLendingTransition(pending, 'CONFIRMED', { reconciled: true, signature: 'x' } as never)).toThrow(invalid);
    expect(() => solanaLendingTransition(run, 'PENDING')).toThrow('KAMINO_LEND_ATTEMPT_MISSING');
    // A divergent attempt is terminal: it goes to human review, never back to confirmation by the engine.
    expect(() => solanaLendingTransition(solanaLendingTransition(pending, 'RECONCILIATION_REQUIRED'), 'CONFIRMED', { reconciled: true })).toThrow(invalid);
    expect(SOLANA_LENDING_TERMINAL_STATES).toEqual(['CANCELLED', 'CONFIRMED', 'REVERTED', 'EXPIRED', 'NOT_FOUND', 'RECONCILIATION_REQUIRED']);
  });
  it.each(['borrow', 'repay'] as const)('runs a Jupiter Lend vault %s through the whole lifecycle under one injected clock', operation => {
    const { run, review, wallet } = fixture('vault', operation);
    expect(review).toMatchObject({ protocol: 'jupiter-lend', product: 'JUPITER_VAULT', marketId: 'jupiter-lend-vault-1', operation, position: { kind: 'JUPITER_VAULT_POSITION' } });
    expect(run.id).toMatch(/^jlend-[a-f0-9]{32}$/);
    const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
    const prepared = prepareSolanaLendingAttempt(accepted(run), HEIGHT, NOW + 1_000), submitting = recordSolanaLendingSignature(prepared, signed, NOW + 2_000);
    const pending = solanaLendingTransition(submitting, 'PENDING', {}, NOW + 3_000), confirmed = solanaLendingTransition(pending, 'CONFIRMED', { reconciled: true }, NOW + 4_000);
    const attempts = confirmed.journal.entries.filter(e => e.level === 'attempt');
    expect(attempts.map(e => [e.entityId, e.segmentId, e.stepId, e.toState, e.recordedAt])).toEqual(['PREPARED', 'SUBMITTING', 'PENDING', 'CONFIRMED'].map((state, i) =>
      [`${run.id}.${operation}`, 'jlend-segment', `jlend-${operation}`, state, new Date(NOW + (i + 1) * 1_000).toISOString()]));
    for (const stage of [prepared, submitting, pending]) validateSolanaLendingRun(stage);
    validateSolanaLendingRun({ ...confirmed, verdict: 'RECONCILED', observations: [{ verdict: 'RECONCILED', reason: 'JUPITER_LEND_TRANSACTION_AND_BALANCES_VERIFIED', found: true,
      signature: signed.signature, slot: SLOT + 3 }] });
    // A vault run is still a Jupiter Lend run: a Kamino id never holds it.
    expect(() => validateSolanaLendingRun({ ...pending, id: 'kamino-' + pending.id.slice(6) })).toThrow('JUPITER_LEND_STORE_CORRUPT');
  });
  it('refuses a broken injected clock for every journaled step', () => {
    const { run, review, wallet } = fixture();
    const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
    expect(() => prepareSolanaLendingAttempt(accepted(run), HEIGHT, 1.5)).toThrow('KAMINO_LEND_CLOCK_INVALID');
    const prepared = prepareSolanaLendingAttempt(accepted(run), HEIGHT, NOW);
    for (const now of [Number.NaN, -1, 1.5]) expect(() => recordSolanaLendingSignature(prepared, signed, now), String(now)).toThrow('KAMINO_LEND_CLOCK_INVALID');
    const submitting = recordSolanaLendingSignature(prepared, signed, NOW);
    expect(() => solanaLendingTransition(submitting, 'PENDING', {}, Number.NaN)).toThrow('KAMINO_LEND_CLOCK_INVALID');
    // Omitted, the system clock stamps the entry (the coordinator's own clock is the injected one).
    expect(solanaLendingTransition(submitting, 'PENDING').journal.entries.at(-1)?.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
  it('treats absence as conclusive only after the reviewed blockhash validity has passed', () => {
    expect(solanaLendingObservationDecision(true, 10, 5)).toBe('FOUND');
    expect(solanaLendingObservationDecision(false, LVBH, LVBH)).toBe('WAIT');
    expect(solanaLendingObservationDecision(false, LVBH + 1, LVBH)).toBe('EXPIRED');
    expect(() => solanaLendingObservationDecision(false, Number.NaN, LVBH)).toThrow('SOLANA_LENDING_RPC_INVALID');
    expect(() => solanaLendingObservationDecision(false, LVBH + 1, 1.5)).toThrow('SOLANA_LENDING_RPC_INVALID');
  });
  it('holds the owner lease until the attempt is provably resolved', () => {
    const { run, review, wallet } = fixture();
    const prepared = prepareSolanaLendingAttempt(accepted(run), HEIGHT);
    expect(solanaLendingAttemptResolved(run)).toBe(true);
    expect(solanaLendingAttemptResolved(prepared)).toBe(false);
    const submitting = recordSolanaLendingSignature(prepared, verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction)));
    const unknown = solanaLendingTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN');
    expect(solanaLendingAttemptResolved(unknown)).toBe(false);
    expect(solanaLendingAttemptResolved(solanaLendingTransition(unknown, 'NOT_FOUND'))).toBe(true);
    expect(solanaLendingAttemptResolved(solanaLendingTransition(prepared, 'CANCELLED'))).toBe(true);
    const divergent = solanaLendingTransition(solanaLendingTransition(submitting, 'PENDING'), 'RECONCILIATION_REQUIRED');
    expect(solanaLendingAttemptResolved(divergent)).toBe(false);
    expect(solanaLendingAttemptResolved({ ...divergent, verdict: 'DIVERGENT' })).toBe(true);
  });
});

describe('Solana lending durable run integrity', () => {
  function signedRun(which: Which = 'kamino') {
    const { run, review, wallet } = fixture(which);
    const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
    return { review, wallet, signed, run: solanaLendingTransition(recordSolanaLendingSignature(prepareSolanaLendingAttempt(accepted(run), HEIGHT), signed), 'PENDING') };
  }
  it('accepts its own observations and refuses every corruption', () => {
    const { run, wallet } = signedRun();
    const observed = { ...run, observations: [{ verdict: 'INCONCLUSIVE' as const, reason: 'POSITION_NOT_YET_VISIBLE', found: true, signature: run.attempt!.signature, slot: SLOT + 3 }] };
    validateSolanaLendingRun(observed);
    const otherReview = lendingReview(wallet.owner, 'kamino', 'supply', 26_000_000n);
    const otherBytes = verifySignedSolanaLending(otherReview, wallet.sign(otherReview.unsignedTransaction));
    const corruptions: [string, unknown][] = [
      ['a changed review', { ...run, review: { ...run.review, amount: '1' } }],
      ['an unjournaled state', { ...run, attempt: { ...run.attempt!, state: 'CONFIRMED', reconciled: true } }],
      ['an attempt without owner initiation', { ...run, ownerInitiated: false }],
      ['another format', { ...run, format: 'gryloo.jupiter-run.v1' }],
      ['another protocol field', { ...run, protocol: 'jupiter-lend' }],
      ['another operation field', { ...run, operation: 'borrow' }],
      ['another protocol id prefix', { ...run, id: 'jlend-' + run.id.slice(7) }],
      ['a workflow other than the reviewed one', { ...run, workflow: { ...run.workflow, revision: 4 } }],
      ['a non-mainnet provenance', { ...run, provenance: 'PUBLIC_DEVNET' }],
      ['a Kora identity', { ...run, attempt: { ...run.attempt!, kora: { ownerSignature: run.attempt!.signature, signedTransaction: null } } }],
      ['other signed bytes', { ...run, attempt: { ...run.attempt!, transaction: otherBytes.transaction } }],
      ['another signature', { ...run, attempt: { ...run.attempt!, signature: otherBytes.signature } }],
      ['another message hash', { ...run, attempt: { ...run.attempt!, messageHash: otherReview.messageHash } }],
      ['an observation of another signature', { ...observed, observations: [{ ...observed.observations[0]!, signature: otherBytes.signature }] }],
      ['a free-text observation reason', { ...observed, observations: [{ ...observed.observations[0]!, reason: 'fetch failed: ECONNREFUSED' }] }],
      ['a reconciled verdict without a reconciled attempt', { ...observed, verdict: 'RECONCILED' }],
      ['a divergent verdict without its observation', { ...observed, verdict: 'DIVERGENT' }],
      ['evidence on an unreconciled run', { ...run, evidence: { bundle: {}, bundleHash: '0x', evidenceClass: 'MOCKED' } }],
      ['an invalid creation time', { ...run, createdAt: 'yesterday' }],
      ['another authorization', { ...run, authorization: '0x' + '2'.repeat(64) }],
      ['an unknown verdict', { ...run, verdict: 'DONE' }],
      ['a journal of another run', { ...run, journal: { ...run.journal, journalId: 'kamino-' + 'f'.repeat(32) } }],
    ];
    for (const [name, corrupted] of corruptions) expect(() => validateSolanaLendingRun(corrupted as SolanaLendingRun), name).toThrow('KAMINO_LEND_STORE_CORRUPT');
  });
  it('ties the run verdict to the attempt state the coordinator records with it', () => {
    const { run } = signedRun(), observation = (verdict: 'RECONCILED' | 'DIVERGENT' | 'INCONCLUSIVE', reason: string) =>
      ({ verdict, reason, found: true, signature: run.attempt!.signature, slot: SLOT + 3 });
    const reconciled = observation('RECONCILED', 'KAMINO_LEND_TRANSACTION_AND_BALANCES_VERIFIED'), divergent = observation('DIVERGENT', 'KAMINO_LEND_AMOUNT_DELTA_MISMATCH');
    const confirmed = solanaLendingTransition(run, 'CONFIRMED', { reconciled: true }), reverted = solanaLendingTransition(run, 'REVERTED');
    const expired = solanaLendingTransition(run, 'EXPIRED'), review = solanaLendingTransition(run, 'RECONCILIATION_REQUIRED');
    // What the coordinator records: each accepted.
    validateSolanaLendingRun({ ...confirmed, verdict: 'RECONCILED', observations: [reconciled] });
    validateSolanaLendingRun({ ...reverted, verdict: 'DIVERGENT', observations: [observation('DIVERGENT', 'KAMINO_LEND_TRANSACTION_FAILED')] });
    validateSolanaLendingRun({ ...review, verdict: 'DIVERGENT', observations: [divergent] });
    validateSolanaLendingRun({ ...expired, verdict: 'NOT_EXECUTED' });
    const cancelled = solanaLendingTransition(prepareSolanaLendingAttempt(accepted(fixture().run), HEIGHT), 'CANCELLED');
    validateSolanaLendingRun(cancelled);
    validateSolanaLendingRun({ ...cancelled, verdict: 'NOT_EXECUTED' });
    // A landed, reconciled operation labelled not executed (inviting a repeat), inconclusive, divergent or still pending; and the reverse.
    const corruptions: [string, unknown][] = [
      ['NOT_EXECUTED on a confirmed attempt', { ...confirmed, verdict: 'NOT_EXECUTED', observations: [reconciled] }],
      ['INCONCLUSIVE on a confirmed attempt', { ...confirmed, verdict: 'INCONCLUSIVE', observations: [reconciled] }],
      ['DIVERGENT on a confirmed attempt', { ...confirmed, verdict: 'DIVERGENT', observations: [divergent] }],
      ['PENDING on a confirmed attempt', { ...confirmed, observations: [reconciled] }],
      ['NOT_EXECUTED on a pending attempt', { ...run, verdict: 'NOT_EXECUTED' }],
      ['NOT_EXECUTED on a divergent attempt', { ...review, verdict: 'NOT_EXECUTED', observations: [divergent] }],
      ['DIVERGENT on an expired attempt', { ...expired, verdict: 'DIVERGENT', observations: [divergent] }],
      ['INCONCLUSIVE on an expired attempt', { ...expired, verdict: 'INCONCLUSIVE' }],
      ['PENDING on a reverted attempt', reverted],
      ['PENDING on an expired attempt', expired],
    ];
    for (const [name, corrupted] of corruptions) expect(() => validateSolanaLendingRun(corrupted as SolanaLendingRun), name).toThrow('KAMINO_LEND_STORE_CORRUPT');
  });
  it('keeps each protocol\'s runs apart and fails closed on unknown shapes', () => {
    const jupiter = signedRun('jlend'), kamino = signedRun('kamino');
    validateSolanaLendingRun(jupiter.run);
    expect(() => validateSolanaLendingRun({ ...jupiter.run, review: { ...jupiter.run.review, amount: '2' } })).toThrow('JUPITER_LEND_STORE_CORRUPT');
    // A Kamino Review inside a Jupiter Lend run (or the reverse) is never accepted.
    expect(() => validateSolanaLendingRun({ ...jupiter.run, review: kamino.run.review })).toThrow('KAMINO_LEND_STORE_CORRUPT');
    expect(() => validateSolanaLendingRun({ ...kamino.run, review: jupiter.run.review, protocol: 'jupiter-lend' })).toThrow('JUPITER_LEND_STORE_CORRUPT');
    expect(() => validateSolanaLendingRun({ ...kamino.run, review: { ...kamino.run.review, protocol: 'aave-v3' } } as never)).toThrow('SOLANA_LENDING_STORE_CORRUPT');
    expect(() => validateSolanaLendingRun(null as never)).toThrow('SOLANA_LENDING_STORE_CORRUPT');
    expect(() => validateSolanaLendingRun({} as never)).toThrow('SOLANA_LENDING_STORE_CORRUPT');
  });
});

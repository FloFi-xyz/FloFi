// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: independent reconciliation of one Jupiter Perps transaction. MOCKED: re-keyed read-only transcripts
 * signed by an in-memory disposable wallet, observed on an in-process chain double. Nothing here is a public transaction or real funds.
 */
vi.mock('@defi-workflow-engine/action-registry', async importOriginal => {
  const real = await importOriginal<typeof import('@defi-workflow-engine/action-registry')>();
  return { ...real, JUPITER_PERPS_MAINNET: Object.freeze({ ...real.JUPITER_PERPS_MAINNET, apiSigner: 'BixwUT85XuDcFddsvunD6WZi86fHoSSc82Jp9qpf2PH1' }) };
});
import { JUPITER_PERPS_MAINNET as P } from '@defi-workflow-engine/action-registry';
import { base58Decode } from '@defi-workflow-engine/reference-compiler';
import { createJupiterPerpsRun } from '../../reference-executor/src/jupiter-perps.js';
import { buildJupiterPerpsEvidence, classifyJupiterPerpsEvidence, jupiterPerpsAbsenceDecision, reconcileJupiterPerpsAttempt } from '../src/jupiter-perps.js';
import { perpsChainDouble, perpsSignedFlow, PERPS_TEST_SLOT as SLOT, type PerpsChainOptions as Chain } from '../../reference-compiler/test/jupiter-perps-replay.js';

type Flow = Awaited<ReturnType<typeof perpsSignedFlow>>;
const open = await perpsSignedFlow('open-short-btc'), close = await perpsSignedFlow('close-long-eth');
const chain = perpsChainDouble, BLOCK_TIME = Math.floor(open.signedAt / 1000) + 2;
const attemptOf = (flow: Flow) => ({ signature: flow.signed.signature, transaction: flow.signed.transaction, prepared: flow.prepared });
const observe = (flow: Flow, c: Chain = {}) => reconcileJupiterPerpsAttempt(chain(flow, c).rpc, { review: flow.review, attempt: attemptOf(flow) });
/** A position account like the recorded one with other field values (little-endian fields of the Anchor `Position` layout). */
function positionWith(flow: Flow, change: (data: Buffer) => void) {
  const account = JSON.parse(JSON.stringify(flow.positionAccount)) as { data: [string, string] }, data = Buffer.from(account.data[0], 'base64');
  change(data);
  account.data[0] = data.toString('base64');
  return account;
}

describe('Jupiter Perps reconciliation (MOCKED chain double)', () => {
  it('an open reconciles on the exact signed message, the exact input collateral and the position read after landing', async () => {
    const o = await observe(open);
    expect(o).toMatchObject({ verdict: 'RECONCILED', reason: 'JUPITER_PERPS_TRANSACTION_AND_POSITION_VERIFIED', found: true, confirmation: 'finalized', slot: SLOT,
      signature: open.signed.signature, usdcMoved: open.review.open!.input.amount, positionEffect: 'VERIFIED', positionSlot: SLOT + 41, transactionFailed: false,
      explorer: `https://solscan.io/tx/${open.signed.signature}` });
    expect(o.positionAfter).toMatchObject({ owner: open.wallet.owner, side: 'short', sizeUsd: open.prepared.simulationResult.positionAfter!.sizeUsd });
    expect(o.programs).toContain(P.programs.perps);
  });

  it('a full close reconciles when the proceeds clear the reviewed minimum and the position is gone', async () => {
    const o = await observe(close);
    expect(o).toMatchObject({ verdict: 'RECONCILED', positionEffect: 'VERIFIED', usdcMoved: close.review.close!.estimatedReceive });
    // The protocol may keep the emptied account or close it: either way no size is left.
    expect(o.positionAfter?.sizeUsd ?? '0').toBe('0');
    expect(await observe(close, { position: null })).toMatchObject({ verdict: 'RECONCILED', positionEffect: 'VERIFIED', positionAfter: null });
    const minimum = BigInt(close.review.close!.minimumReceive);
    expect(await observe(close, { usdc: [0n, minimum] })).toMatchObject({ verdict: 'RECONCILED' });
    expect(await observe(close, { usdc: [0n, minimum - 1n] })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_MINIMUM_RECEIVE_VIOLATED' });
  });

  it('a position that is still open after a full close is divergent unless it was opened after the close landed', async () => {
    // The position account the close started from (the recorded pre-state), as if it were still there afterwards.
    const read = close.scenario.prepare.find(c => c.port === 'rpc' && c.method === 'getMultipleAccounts' && (c.params[0] as string[]).includes(close.review.position)) as
      { params: [string[]]; result: { value: { data: [string, string] }[] } };
    const before = read.result.value[read.params[0].indexOf(close.review.position)]!;
    const withOpenTime = (time: number) => { const a = JSON.parse(JSON.stringify(before)) as typeof before, d = Buffer.from(a.data[0], 'base64'); d.writeBigInt64LE(BigInt(time), 136); a.data[0] = d.toString('base64'); return a; };
    expect(await observe(close, { position: withOpenTime(BLOCK_TIME - 600) })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_POSITION_STILL_OPEN' });
    expect(await observe(close, { position: withOpenTime(BLOCK_TIME + 30) })).toMatchObject({ verdict: 'RECONCILED', positionEffect: 'NOT_ISOLATED',
      reason: 'JUPITER_PERPS_POSITION_CHANGED_AFTER_EXECUTION' });
  });

  it('an open whose position changed again after landing reconciles on the transaction and balances, and says so', async () => {
    expect(await observe(open, { position: null })).toMatchObject({ verdict: 'RECONCILED', positionEffect: 'NOT_ISOLATED', positionAfter: null, reason: 'JUPITER_PERPS_POSITION_CHANGED_AFTER_EXECUTION' });
    const smaller = positionWith(open, d => { d.writeBigUInt64LE(1n, 161); });
    expect(await observe(open, { position: smaller })).toMatchObject({ verdict: 'RECONCILED', positionEffect: 'NOT_ISOLATED' });
    // A read below the landed slot, or of an account that is not the owner's position, proves nothing yet.
    expect(await observe(open, { positionSlot: SLOT - 1 })).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'POSITION_NOT_YET_VISIBLE', positionEffect: null });
    const foreign = positionWith(open, d => { Buffer.from(base58Decode(close.wallet.owner === open.wallet.owner ? P.pool : close.wallet.owner)).copy(d, 8); d.fill(9, 8, 40); });
    expect(await observe(open, { position: foreign })).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'JUPITER_PERPS_POSITION_ACCOUNT_INVALID' });
  });

  it('success status alone never reconciles', async () => {
    expect(await observe(open, { err: { InstructionError: [4, { Custom: 6023 }] } })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_TRANSACTION_FAILED', transactionFailed: true, found: true });
    const input = BigInt(open.review.open!.input.amount);
    expect(await observe(open, { usdc: [100_000_000n, 100_000_000n - input - 1n] })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_AMOUNT_DELTA_MISMATCH' });
    expect(await observe(open, { usdc: [100_000_000n, 100_000_000n - input + 1n] })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_AMOUNT_DELTA_MISMATCH' });
    expect(await observe(open, { message: close.prepared.message })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_TRANSACTION_MISMATCH' });
    expect(await observe(open, { loaded: list => [...list, P.pool] })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_LOOKUP_MISMATCH' });
    expect(await observe(open, { fee: Number(open.prepared.feeLamports) + 1 })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_FEE_MISMATCH' });
    expect(await observe(open, { lamports: [1_000_000_000n, 900_000_000n] })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_SOL_SPENT_ABOVE_LIMIT' });
    expect(await observe(open, { other: [50n, 49n] })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_UNRELATED_ASSET_MOVEMENT' });
    expect(await observe(open, { genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' })).toMatchObject({ verdict: 'DIVERGENT', reason: 'SOLANA_WRONG_CLUSTER' });
    // Recorded bytes that are not the prepared message under the owner's signature are a mismatch before any chain read of the transaction.
    const wrong = await reconcileJupiterPerpsAttempt(chain(open).rpc, { review: open.review, attempt: { ...attemptOf(open), signature: close.signed.signature } });
    expect(wrong).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_SIGNATURE_MISMATCH' });
    const foreign = await reconcileJupiterPerpsAttempt(chain(open).rpc, { review: open.review, attempt: { ...attemptOf(open), prepared: close.prepared } });
    expect(foreign).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_PERPS_TRANSACTION_MISMATCH' });
  });

  it('waits while the transaction is not final, and proves absence only at a finalized block past the blockhash validity', async () => {
    expect(await reconcileJupiterPerpsAttempt(chain(open).rpc, { review: open.review, attempt: null })).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'TRANSACTION_NOT_OBSERVED', found: false });
    expect(await observe(open, { status: 'confirmed' })).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'AWAITING_FINALITY', found: true, confirmation: 'confirmed' });
    expect(await observe(open, { status: null, transaction: true })).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'AWAITING_STATUS_INDEX', found: true });
    const height = open.prepared.absentAfterBlockHeight;
    const waiting = await observe(open, { status: null, blockHeight: height });
    expect(waiting).toMatchObject({ verdict: 'INCONCLUSIVE', found: false, absenceVerified: false, absenceProof: { blockHeight: height, expired: false } });
    expect(jupiterPerpsAbsenceDecision(waiting, height)).toBe('WAIT');
    const gone = await observe(open, { status: null, blockHeight: height + 1 });
    expect(gone).toMatchObject({ verdict: 'INCONCLUSIVE', found: false, absenceVerified: true, absenceProof: { blockHeight: height + 1, expired: true } });
    expect(jupiterPerpsAbsenceDecision(gone, height)).toBe('EXPIRED');
    // The decision never trusts a claim without its proof, or a proof about another height.
    expect(jupiterPerpsAbsenceDecision({ found: false, absenceVerified: true, absenceProof: null }, height)).toBe('WAIT');
    expect(jupiterPerpsAbsenceDecision({ ...gone, absenceProof: { ...gone.absenceProof!, blockHeight: height } }, height)).toBe('WAIT');
    expect(jupiterPerpsAbsenceDecision(await observe(open), height)).toBe('FOUND');
  });

  it('evidence is honest about what it is', async () => {
    const o = await observe(open), run = createJupiterPerpsRun(open.review, 'MOCKED', open.scenario.now, 'jperp-' + 'a'.repeat(32)), journal = run.journal;
    expect(classifyJupiterPerpsEvidence({ provenance: 'MOCKED', ownerInitiated: true, observation: o })).toBe('MOCKED');
    expect(classifyJupiterPerpsEvidence({ provenance: 'PUBLIC_MAINNET', ownerInitiated: true, observation: o })).toBe('PUBLIC_EXECUTED');
    expect(classifyJupiterPerpsEvidence({ provenance: 'PUBLIC_MAINNET', ownerInitiated: false, observation: o })).toBe('PUBLIC_READ_ONLY');
    expect(classifyJupiterPerpsEvidence({ provenance: 'PUBLIC_MAINNET', ownerInitiated: true, observation: { verdict: 'INCONCLUSIVE' } })).toBe('PUBLIC_READ_ONLY');
    const input = { id: 'jperp-' + 'a'.repeat(32), review: open.review, prepared: open.prepared, journal, provenance: 'MOCKED' as const, ownerInitiated: true, observation: o,
      now: open.signedAt + 60_000 };
    const evidence = buildJupiterPerpsEvidence(input);
    expect(evidence).toMatchObject({ evidenceClass: 'MOCKED', bundle: { evidenceBundleId: input.id, outcome: 'RECONCILED', environment: 'MOCKED' },
      publicExecution: { realFunds: false, operation: 'open', market: 'BTC', side: 'short', usdcMoved: open.review.open!.input.amount, positionEffect: 'VERIFIED', signature: open.signed.signature } });
    expect(evidence.bundle.reconciliation.limitations.join(' ')).toContain('MOCKED in-process chain double');
    expect(buildJupiterPerpsEvidence({ ...input, provenance: 'PUBLIC_MAINNET' })).toMatchObject({ evidenceClass: 'PUBLIC_EXECUTED', bundle: { environment: 'MAINNET_EXECUTED' } });
    expect(() => buildJupiterPerpsEvidence({ ...input, observation: { ...o, verdict: 'INCONCLUSIVE' } })).toThrow('JUPITER_PERPS_EVIDENCE_NOT_RECONCILED');
    expect(() => buildJupiterPerpsEvidence({ ...input, ownerInitiated: false })).toThrow('JUPITER_PERPS_EVIDENCE_NOT_RECONCILED');
    expect(() => buildJupiterPerpsEvidence({ ...input, prepared: close.prepared })).toThrow('JUPITER_PERPS_REVIEW_INVALID');
    expect(() => buildJupiterPerpsEvidence({ ...input, id: 'x' })).toThrow('JUPITER_PERPS_EVIDENCE_ID_INVALID');
  });
});

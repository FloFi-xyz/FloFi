// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the exactly-once run lifecycle of one Jupiter Perps operation. MOCKED: re-keyed read-only
 * transcripts signed by an in-memory disposable wallet (the registry's API signer is the test key); nothing is submitted.
 */
// This package does not depend on the registry package: the module is named by its path so the compiler's own import of it is the one replaced.
vi.mock('../../action-registry/dist/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../action-registry/dist/index.js')>();
  return { ...real, JUPITER_PERPS_MAINNET: Object.freeze({ ...real.JUPITER_PERPS_MAINNET, apiSigner: 'BixwUT85XuDcFddsvunD6WZi86fHoSSc82Jp9qpf2PH1' }) };
});
import { JUPITER_PERPS_TERMINAL_STATES, createJupiterPerpsRun, jupiterPerpsAttemptResolved, jupiterPerpsTransition, prepareJupiterPerpsAttempt, recordJupiterPerpsSignature,
  validateJupiterPerpsRun, type JupiterPerpsRun } from '../src/jupiter-perps.js';
import { perpsSignedFlow, perpsTestWallet } from '../../reference-compiler/test/jupiter-perps-replay.js';

const authorized = (run: JupiterPerpsRun): JupiterPerpsRun => ({ ...run, authorization: run.review.commitment });
const flow = await perpsSignedFlow('open-short-btc'), closeFlow = await perpsSignedFlow('close-long-eth');
const T0 = flow.scenario.now2!;
const prepared = () => prepareJupiterPerpsAttempt(authorized(createJupiterPerpsRun(flow.review, 'MOCKED', flow.scenario.now)), flow.prepared, T0);
const submitting = () => recordJupiterPerpsSignature(prepared(), flow.signed, flow.signedAt);

describe('Jupiter Perps run (MOCKED keys)', () => {
  it('starts without an attempt and needs the owner\'s acceptance of exactly this Review before anything is prepared', () => {
    const run = createJupiterPerpsRun(flow.review, 'MOCKED', flow.scenario.now);
    expect(run).toMatchObject({ format: 'flofi.jupiter-perps-run.v1', operation: 'open', verdict: 'PENDING', attempt: null, authorization: null, ownerInitiated: false, evidence: null });
    expect(run.id).toMatch(/^jperp-[a-f0-9]{32}$/);
    validateJupiterPerpsRun(run);
    expect(() => prepareJupiterPerpsAttempt(run, flow.prepared, T0)).toThrow('JUPITER_PERPS_REVIEW_REQUIRED');
    expect(() => prepareJupiterPerpsAttempt({ ...run, authorization: closeFlow.review.commitment }, flow.prepared, T0)).toThrow('JUPITER_PERPS_REVIEW_REQUIRED');
    expect(() => createJupiterPerpsRun({ ...flow.review, slippageBps: 999 }, 'MOCKED')).toThrow('JUPITER_PERPS_AUTHORIZATION_INVALID');
    expect(() => createJupiterPerpsRun(flow.review, 'PUBLIC_DEVNET' as never)).toThrow('JUPITER_PERPS_PROVENANCE_INVALID');
    expect(() => createJupiterPerpsRun(flow.review, 'MOCKED', flow.scenario.now, 'jlend-' + 'a'.repeat(32))).toThrow('JUPITER_PERPS_ID_INVALID');
  });

  it('records the exact transaction before the wallet is asked, once', () => {
    const run = prepared();
    expect(run).toMatchObject({ ownerInitiated: true, verdict: 'PENDING', attempt: { state: 'PREPARED', signature: null, transaction: null, reconciled: false, messageHash: flow.prepared.messageHash } });
    expect(run.journal.entries.at(-1)).toMatchObject({ level: 'attempt', toState: 'PREPARED' });
    validateJupiterPerpsRun(run);
    expect(jupiterPerpsAttemptResolved(run)).toBe(false);
    // One attempt per run: a second transaction needs a new Review and a new run.
    expect(() => prepareJupiterPerpsAttempt(run, flow.prepared, T0)).toThrow('JUPITER_PERPS_EXISTING_ATTEMPT_OBSERVE_ONLY');
    const fresh = authorized(createJupiterPerpsRun(flow.review, 'MOCKED', flow.scenario.now));
    // A transaction prepared for another Review, an expired Review and an elapsed signing window are refused.
    expect(() => prepareJupiterPerpsAttempt(fresh, closeFlow.prepared, T0)).toThrow('JUPITER_PERPS_PREPARED_INVALID');
    expect(() => prepareJupiterPerpsAttempt(fresh, { ...flow.prepared, messageHash: closeFlow.prepared.messageHash }, T0)).toThrow('JUPITER_PERPS_PREPARED_INVALID');
    expect(() => prepareJupiterPerpsAttempt(fresh, flow.prepared, Date.parse(flow.review.expiresAt))).toThrow('JUPITER_PERPS_REVIEW_EXPIRED');
    expect(() => prepareJupiterPerpsAttempt(fresh, flow.prepared, Date.parse(flow.prepared.signBy))).toThrow('JUPITER_PERPS_SIGN_WINDOW_EXPIRED');
  });

  it('accepts only the owner\'s signature over the prepared message, inside the signing window', () => {
    const run = submitting();
    expect(run.attempt).toMatchObject({ state: 'SUBMITTING', signature: flow.signed.signature, transaction: flow.signed.transaction });
    validateJupiterPerpsRun(run);
    const stranger = perpsTestWallet('stranger');
    expect(() => recordJupiterPerpsSignature(prepared(), { signature: flow.signed.signature, transaction: stranger.sign(flow.prepared.transaction) }, flow.signedAt)).toThrow('JUPITER_PERPS_SIGNATURE_INVALID');
    expect(() => recordJupiterPerpsSignature(prepared(), { ...flow.signed, signature: closeFlow.signed.signature }, flow.signedAt)).toThrow('JUPITER_PERPS_TRANSACTION_CHANGED');
    expect(() => recordJupiterPerpsSignature(prepared(), closeFlow.signed, flow.signedAt)).toThrow('JUPITER_PERPS_TRANSACTION_CHANGED');
    // A signature that arrives after the window is never recorded for submission: the attempt can only be cancelled.
    const late = prepared();
    expect(() => recordJupiterPerpsSignature(late, flow.signed, Date.parse(flow.prepared.signBy))).toThrow('JUPITER_PERPS_SIGN_WINDOW_EXPIRED');
    const cancelled = { ...jupiterPerpsTransition(late, 'CANCELLED', {}, Date.parse(flow.prepared.signBy)), verdict: 'NOT_EXECUTED' as const };
    validateJupiterPerpsRun(cancelled);
    expect(cancelled.attempt).toMatchObject({ state: 'CANCELLED', signature: null, transaction: null });
    expect(() => recordJupiterPerpsSignature(cancelled, flow.signed, flow.signedAt)).toThrow('JUPITER_PERPS_ATTEMPT_NOT_PREPARED');
    expect(() => recordJupiterPerpsSignature(run, flow.signed, flow.signedAt)).toThrow('JUPITER_PERPS_ATTEMPT_NOT_PREPARED');
  });

  it('never returns to submission: an unknown answer is resolved only by observation', () => {
    const unknown = jupiterPerpsTransition(submitting(), 'SUBMISSION_RESULT_UNKNOWN');
    validateJupiterPerpsRun({ ...unknown, verdict: 'INCONCLUSIVE' });
    expect(() => jupiterPerpsTransition(unknown, 'SUBMITTING')).toThrow('JUPITER_PERPS_ATTEMPT_TRANSITION_INVALID');
    expect(() => jupiterPerpsTransition(unknown, 'CONFIRMED', { reconciled: true })).toThrow('JUPITER_PERPS_ATTEMPT_TRANSITION_INVALID');
    const absent = jupiterPerpsTransition(unknown, 'NOT_FOUND');
    validateJupiterPerpsRun({ ...absent, verdict: 'NOT_EXECUTED' });
    expect(JUPITER_PERPS_TERMINAL_STATES).toContain('NOT_FOUND');
    for (const next of ['SUBMITTING', 'PENDING', 'PREPARED'] as const) expect(() => jupiterPerpsTransition(absent, next)).toThrow('JUPITER_PERPS_ATTEMPT_TRANSITION_INVALID');
    const pending = jupiterPerpsTransition(submitting(), 'PENDING');
    expect(() => jupiterPerpsTransition(pending, 'SUBMITTING')).toThrow('JUPITER_PERPS_ATTEMPT_TRANSITION_INVALID');
    // CONFIRMED exactly with a reconciled attempt; every other state without.
    expect(() => jupiterPerpsTransition(pending, 'CONFIRMED')).toThrow('JUPITER_PERPS_ATTEMPT_TRANSITION_INVALID');
    expect(() => jupiterPerpsTransition(pending, 'EXPIRED', { reconciled: true })).toThrow('JUPITER_PERPS_ATTEMPT_TRANSITION_INVALID');
    expect(() => jupiterPerpsTransition(pending, 'CONFIRMED', { reconciled: true, signature: 'x' } as never)).toThrow('JUPITER_PERPS_ATTEMPT_TRANSITION_INVALID');
    const confirmed = jupiterPerpsTransition(pending, 'CONFIRMED', { reconciled: true });
    expect(confirmed.attempt).toMatchObject({ state: 'CONFIRMED', reconciled: true, signature: flow.signed.signature });
    expect(jupiterPerpsAttemptResolved(confirmed)).toBe(true);
    for (const state of ['REVERTED', 'EXPIRED', 'RECONCILIATION_REQUIRED'] as const) expect(jupiterPerpsTransition(pending, state).attempt!.state).toBe(state);
  });

  it('a stored run that no longer says what its Review, journal and signed bytes say is refused', () => {
    const run = submitting(), corrupt = 'JUPITER_PERPS_STORE_CORRUPT';
    expect(() => validateJupiterPerpsRun({ ...run, attempt: { ...run.attempt!, signature: closeFlow.signed.signature } })).toThrow(corrupt);
    expect(() => validateJupiterPerpsRun({ ...run, attempt: { ...run.attempt!, prepared: closeFlow.prepared, messageHash: closeFlow.prepared.messageHash } })).toThrow(corrupt);
    expect(() => validateJupiterPerpsRun({ ...run, attempt: { ...run.attempt!, state: 'PENDING' } })).toThrow(corrupt);
    expect(() => validateJupiterPerpsRun({ ...run, verdict: 'RECONCILED' })).toThrow(corrupt);
    expect(() => validateJupiterPerpsRun({ ...run, authorization: null })).toThrow(corrupt);
    expect(() => validateJupiterPerpsRun({ ...run, review: { ...run.review, owner: closeFlow.wallet.owner + 'x' } })).toThrow(corrupt);
    expect(() => validateJupiterPerpsRun({ ...run, provenance: 'PUBLIC_DEVNET' as never })).toThrow(corrupt);
    expect(() => validateJupiterPerpsRun({ ...run, observations: [{ verdict: 'RECONCILED', reason: 'OK_CODE', found: true, signature: closeFlow.signed.signature, slot: 1 }] })).toThrow(corrupt);
    expect(() => validateJupiterPerpsRun({ ...prepared(), attempt: { ...prepared().attempt!, signature: flow.signed.signature, transaction: flow.signed.transaction } })).toThrow(corrupt);
    // A close run validates the same way.
    const close = recordJupiterPerpsSignature(prepareJupiterPerpsAttempt(authorized(createJupiterPerpsRun(closeFlow.review, 'MOCKED', closeFlow.scenario.now)), closeFlow.prepared,
      closeFlow.scenario.now2!), closeFlow.signed, closeFlow.signedAt);
    validateJupiterPerpsRun(close);
    expect(close.journal.entries.at(-1)).toMatchObject({ stepId: 'jperp-close', toState: 'SUBMITTING' });
  });
});

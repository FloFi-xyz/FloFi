// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-002: terminal failures without an obligation leave the Portfolio's attention section; genuine partial
 * completions, unresolved outcomes and flagged runs stay in it. Run shapes mirror the production records (Arbitrum, Base and Ethereum swaps whose
 * approval confirmed and whose swap reverted on chain), without their identifiers.
 */
import { describe, expect, it } from 'vitest';
import { canonicalRunLifecycle } from '../../domain/canonical-execution-status';
import { projectDashboardRun } from './run-mapping';
import type { DashboardRun } from './types';

const owner = '0x' + '4'.repeat(40), hash = (c: string) => '0x' + c.repeat(64);
const attempt = (step: string, state: string, extra: { transactionHash?: string | null; reconciled?: boolean } = {}) =>
  ({ attemptId: `a-${step}-${state}`, step, state, transactionHash: extra.transactionHash ?? null, reconciled: extra.reconciled ?? false });
const run = (flow: string, status: string, attempts: DashboardRun['attempts'], patch: Partial<DashboardRun> = {}): DashboardRun => ({
  runId: 'r-1', workflowId: 'w-1', flow, status, provenance: 'PUBLIC_MAINNET', ownerAccount: owner, errorCode: null, needsObservation: false,
  attentionRequired: false, hasEvidence: false, createdAt: null, updatedAt: null, ...attempts ? { attempts } : {}, ...patch });
/** The Dashboard's own rule (`components/dashboard/dashboard-view.tsx` `needsAttention`). */
const needsAttention = (view: ReturnType<typeof projectDashboardRun>) => view.attention.length > 0 || view.status === 'In progress';
const revertedAfterApproval = () => [attempt('APPROVAL', 'CONFIRMED', { transactionHash: hash('a'), reconciled: true }),
  attempt('SWAP', 'REVERTED', { transactionHash: hash('b') })];

describe('reverted main action after a confirmed approval', () => {
  it.each(['arbitrum-swap', 'base-swap', 'ethereum-swap'])('%s: a final failure, kept as Failed with its approval, and not an open obligation', flow => {
    const facts = run(flow, 'REVERTED', revertedAfterApproval());
    expect(canonicalRunLifecycle(facts)).toEqual({ status: 'REVERTED', final: true, completed: false });
    const view = projectDashboardRun(facts);
    expect(view).toMatchObject({ status: 'Failed', landed: 'Approval confirmed · main action failed', reconciled: false });
    expect(view.message).toBe('A failed action is recorded. Open the run to review any earlier completed actions.');
    expect(view.attention).toEqual([]);
    expect(needsAttention(view)).toBe(false);
  });
  it('is never presented as a successful swap or as completed', () => {
    const view = projectDashboardRun(run('base-swap', 'REVERTED', revertedAfterApproval()));
    expect(['Completed', 'Completed with attention', 'Partially completed', 'In progress']).not.toContain(view.status);
  });
  it('a reverted transaction with nothing before it is the same terminal failure', () => {
    const reverted = run('base-swap', 'REVERTED', [attempt('SWAP', 'REVERTED', { transactionHash: hash('c') })]), view = projectDashboardRun(reverted);
    expect(view).toMatchObject({ status: 'Failed', attention: [] });
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the row now names the failure for Telegram and workflow runs; history reads exactly the same.
    const named = { ...reverted, errorCode: 'SUBMISSION_REVERTED' };
    expect(projectDashboardRun(named)).toEqual({ ...view, run: named }); expect(canonicalRunLifecycle(named)).toEqual(canonicalRunLifecycle(reverted));
  });
});

describe('what stays in the attention section', () => {
  it('a genuine partial completion: an earlier action (not an approval) confirmed before the later one reverted', () => {
    const facts = run('lending-composition', 'REVERTED', [attempt('SUPPLY', 'CONFIRMED', { transactionHash: hash('d'), reconciled: true }),
      attempt('BORROW', 'REVERTED', { transactionHash: hash('e') })]);
    expect(canonicalRunLifecycle(facts).status).toBe('PARTIALLY_COMPLETED');
    const view = projectDashboardRun(facts);
    expect(view.status).toBe('Partially completed');
    expect(needsAttention(view)).toBe(true);
  });
  it('an earlier confirmed attempt without a recorded step name counts as an action (fail closed)', () => {
    const facts = run('base-swap', 'REVERTED', [{ attemptId: 'x', step: '', state: 'CONFIRMED', transactionHash: hash('f'), reconciled: true },
      attempt('SWAP', 'REVERTED', { transactionHash: hash('g') })]);
    expect(canonicalRunLifecycle({ ...facts, attempts: [{ state: 'CONFIRMED', reconciled: true }, { state: 'REVERTED', transactionHash: hash('g') }] }).status)
      .toBe('PARTIALLY_COMPLETED');
  });
  it('a reverted run that is still observed or flagged for attention keeps needing the owner', () => {
    expect(needsAttention(projectDashboardRun(run('base-swap', 'REVERTED', revertedAfterApproval(), { needsObservation: true })))).toBe(true);
    expect(needsAttention(projectDashboardRun(run('base-swap', 'REVERTED', revertedAfterApproval(), { attentionRequired: true })))).toBe(true);
  });
  it('an unresolved submission and an approval with its main action not sent stay unresolved or open', () => {
    const unknown = projectDashboardRun(run('crosschain-universal', 'SUBMISSION_RESULT_UNKNOWN', [attempt('APPROVAL', 'SUBMISSION_RESULT_UNKNOWN')],
      { needsObservation: true, errorCode: 'UNIVERSAL_NONCE_CONSUMED_BY_DIFFERENT_TRANSACTION', attentionRequired: true }));
    expect(['Unresolved', 'Needs attention']).toContain(unknown.status);
    expect(needsAttention(unknown)).toBe(true);
    expect(needsAttention(projectDashboardRun(run('base-swap', 'CONFIRMED', [attempt('APPROVAL', 'CONFIRMED', { transactionHash: hash('h') })])))).toBe(true);
  });
  it('a pending transfer whose receipt is verified but whose duplicate check is incomplete stays in progress', () => {
    const view = projectDashboardRun(run('base-mainnet-transfer', 'PENDING', [attempt('TRANSFER', 'PENDING', { transactionHash: hash('i') })],
      { needsObservation: true, errorCode: 'TRANSFER_RELAY_SCAN_UNAVAILABLE' }));
    expect(['In progress', 'Unresolved', 'Needs attention']).toContain(view.status);
    expect(needsAttention(view)).toBe(true);
  });
});

describe('a reconciled execution with a stale intermediate code', () => {
  const reconciled = (patch: Partial<DashboardRun>) => run('jupiter-swap', 'RECONCILED',
    [attempt('SWAP', 'CONFIRMED', { transactionHash: 'z'.repeat(88), reconciled: true })], { hasEvidence: true, ...patch });
  it('a later workflow edit\'s review code is not this settled execution\'s attention item', () => {
    const facts = reconciled({ errorCode: 'JUPITER_SEMANTIC_EDIT_REQUIRES_REVIEW' });
    expect(canonicalRunLifecycle(facts)).toMatchObject({ status: 'RECONCILED', completed: true });
    const view = projectDashboardRun(facts);
    expect(view).toMatchObject({ status: 'Completed', attention: [] });
    expect(needsAttention(view)).toBe(false);
  });
  it('a raw attention flag still shows until its cause is released by the audited repair; any other code stays an issue', () => {
    expect(projectDashboardRun(reconciled({ errorCode: 'JUPITER_SEMANTIC_EDIT_REQUIRES_REVIEW', attentionRequired: true })).status).toBe('Completed with attention');
    expect(canonicalRunLifecycle(reconciled({ errorCode: 'JUPITER_SETTLEMENT_MISMATCH' })).status).toBe('RECONCILED_WITH_ATTENTION');
    expect(needsAttention(projectDashboardRun(reconciled({ errorCode: 'JUPITER_SETTLEMENT_MISMATCH' })))).toBe(true);
  });
});

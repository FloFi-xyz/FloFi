// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: the chat's confirmation of a whole-workflow run, from the run's record only — completed only once every
 * step reconciled, never from a submission or a signature; pending, partial, failed, declined and not-sent told apart (EN and PT).
 */
import { describe, expect, it } from 'vitest';
import type { RunView } from '../workflow-runs/service';
import { runConfirmation, runOutcome } from './run-confirmation';

const OWNER = '0x' + 'ab'.repeat(20), FRIEND = '0x' + 'cd'.repeat(20), USDC = 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const TX = 'https://basescan.org/tx/0x' + '1'.repeat(64);
type Step = RunView['steps'][number];
type Group = RunView['groups'][number];
const usdc = (units: string) => ({ asset: USDC, units, decimals: 6, symbol: 'USDC', text: `${Number(units) / 1e6} USDC` });
const step = (index: number, patch: Partial<Step> = {}): Step => ({ index, action: 'transfer', state: 'DELEGATED', flow: null, stepWorkflowHash: null, code: null, bound: null,
  outcome: null, ...patch });
const reconciledTransfer = (index: number, units = '100000', hash = TX): Step => step(index, { state: 'RECONCILED', outcome: { executionId: `ex-${index}`, kind: 'transfer', status: 'RECONCILED',
  evidence: null, submissions: [{ chain: 'eip155:8453', hash: '0x' + '1'.repeat(64), explorerUrl: hash }], spent: [{ asset: USDC, amount: units }], received: [], receiptUrl: null } });
const group = (steps: readonly [number, number], patch: Partial<Group> = {}): Group => ({ index: 0, chain: 'eip155:8453', strategy: 'EVM_WALLET_BATCH', signing: 'UPFRONT', steps,
  state: 'RECONCILED', awaitsDelivery: null, code: null, validUntil: null, feePayer: OWNER, maxFee: null, gasPaid: null, submissions: [], batchId: null, signed: true,
  planned: { steps: Array.from({ length: steps[1] - steps[0] + 1 }, (_, at) => ({ index: steps[0] + at, spend: usdc('100000'), expected: null, minimum: null, recipient: FRIEND })),
    calls: 1, approvals: 0, healthFactorAfter: null }, ...patch } as Group);
const run = (patch: Partial<RunView>): RunView => ({ workflowRunId: 'wfr_' + 'c'.repeat(26), approvalId: 'apr_' + 'c'.repeat(26), state: 'RUNNING', mode: 'USER_FUNDED', stepCount: 1,
  currentStep: 0, code: null, workflowHash: '0x' + '0'.repeat(64), expiresAt: '2999-01-01T00:00:00.000Z', completedAt: null, createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z', stepsVisible: true, steps: [step(0)], nextAction: 'NONE', groups: [group([0, 0], { state: 'PREPARED', signed: false })], halted: null,
  resumable: false, authority: 'NONE', note: null, ...patch });

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P06): an outcome FloFi never learned is not a failure', () => {
  const unknown = { state: 'BLOCKED', code: 'WALLET_BATCH_OUTCOME_UNKNOWN' } as const;
  const stopped = run({ state: 'HALTED', halted: 'STOPPED', code: 'WORKFLOW_RUN_EXPIRED', steps: [step(0, unknown)], groups: [group([0, 0], { ...unknown, signed: false })] });
  it('a stopped batch nobody answered for may have executed: the chat says so, as every other surface does, never that it did not complete', () => {
    expect(runOutcome(stopped)).toBe('UNKNOWN');
    const en = runConfirmation(stopped, 'UNKNOWN', 'EN')!, pt = runConfirmation(stopped, 'UNKNOWN', 'PT')!;
    expect(en.text).toContain('it may have executed'); expect(en.text).toContain('Check your wallet\'s activity.');
    expect(pt.text).not.toBe(en.text);
    // A Solana request that may have run outside FloFi is known by the group's own mark.
    expect(runOutcome(run({ state: 'FAILED', steps: [step(0, { state: 'BLOCKED' })], groups: [group([0, 0], { state: 'BLOCKED', signed: false, mayHaveExecuted: true })] }))).toBe('UNKNOWN');
  });
  it('after a completed step it is a partial result whose other step is unknown, never "stopped before submission" or "not run"', () => {
    for (const state of ['BLOCKED', 'SKIPPED'] as const) {
      const partial = run({ state: state === 'BLOCKED' ? 'HALTED' : 'CANCELLED', halted: state === 'BLOCKED' ? 'PARTIAL' : null, stepCount: 2, steps: [reconciledTransfer(0), step(1, { ...unknown, state })],
        groups: [group([0, 0]), { ...group([1, 1], { ...unknown, state, signed: false }), index: 1 }] });
      expect(runOutcome(partial)).toBe('PARTIAL');
      const said = runConfirmation(partial, 'PARTIAL', 'EN')!;
      expect(said.notes[1]).toContain('Outcome unknown');
      expect(said.notes.join(' ')).toContain('it may have executed');
      expect(said.notes.join(' ')).not.toMatch(/Stopped before submission|Not run/);
    }
  });
  it('a run stopped with nothing in doubt keeps its words', () => {
    expect(runOutcome(run({ state: 'HALTED', halted: 'STOPPED', steps: [step(0, { state: 'BLOCKED', code: 'WORKFLOW_RUN_EXPIRED' })], groups: [group([0, 0], { state: 'BLOCKED', signed: false })] }))).toBe('FAILED');
  });
});

describe('run outcome (the run record decides; a submission or signature never completes it)', () => {
  it('is open while prepared, signed or submitted, and completed only once COMPLETED with every step reconciled', () => {
    expect(runOutcome(run({}))).toBe('OPEN');
    expect(runOutcome(run({ groups: [group([0, 0], { state: 'SUBMITTED' })], steps: [step(0, { state: 'DELEGATED' })] }))).toBe('OPEN');
    expect(runOutcome(run({ state: 'COMPLETED', steps: [reconciledTransfer(0)], groups: [group([0, 0])] }))).toBe('COMPLETED');
    // A COMPLETED state whose steps are not all reconciled never reads as completed.
    expect(runOutcome(run({ state: 'COMPLETED', stepCount: 2, steps: [reconciledTransfer(0), step(1, { state: 'SKIPPED' })] }))).toBe('PARTIAL');
    expect(runOutcome(run({ state: 'COMPLETED', steps: [step(0, { state: 'DELEGATED' })] }))).toBe('OPEN');
  });
  it('tells pending, partial, failed, declined and not-sent apart', () => {
    expect(runOutcome(run({ state: 'ATTENTION', steps: [step(0, { state: 'UNCERTAIN' })], groups: [group([0, 0], { state: 'UNCERTAIN' })] }))).toBe('PENDING');
    expect(runOutcome(run({ groups: [group([0, 0], { state: 'SUBMITTED', delivery: { step: 0, chain: 'eip155:42161', state: 'AWAITING_DESTINATION', fill: null } })] }))).toBe('PENDING');
    expect(runOutcome(run({ state: 'HALTED', halted: 'PARTIAL', stepCount: 2, steps: [reconciledTransfer(0), step(1, { state: 'FAILED' })] }))).toBe('PARTIAL');
    expect(runOutcome(run({ state: 'FAILED', steps: [step(0, { state: 'FAILED' })], groups: [group([0, 0], { state: 'FAILED' })] }))).toBe('FAILED');
    expect(runOutcome(run({ state: 'HALTED', halted: 'STOPPED', steps: [step(0, { state: 'BLOCKED' })] }))).toBe('FAILED');
    expect(runOutcome(run({ state: 'HALTED', halted: 'NOTHING_SENT', steps: [step(0, { state: 'BLOCKED' })], groups: [group([0, 0], { state: 'BLOCKED', signed: false })] }))).toBe('NOT_SENT');
    expect(runOutcome(run({ state: 'FAILED', code: 'EIP5792_BATCH_NOT_SENT', steps: [step(0, { state: 'BLOCKED' })], groups: [group([0, 0], { state: 'BLOCKED', signed: false })] }))).toBe('NOT_SENT');
    // The wallet declined the first request: nothing of the run was sent. A later request declined after an earlier one landed is not "nothing sent".
    expect(runOutcome(run({}), 'WALLET_REQUEST_REJECTED')).toBe('REJECTED');
    expect(runOutcome(run({ stepCount: 2, steps: [reconciledTransfer(0), step(1)], groups: [group([0, 0]), { ...group([1, 1], { state: 'PREPARED', signed: false }), index: 1 }] }),
      'WALLET_REQUEST_REJECTED')).toBe('OPEN');
    expect(runOutcome(run({ state: 'CANCELLED' }))).toBe('ENDED');
    const declined = run({ state: 'CANCELLED', code: 'WALLET_REQUEST_REJECTED', steps: [step(0, { state: 'SKIPPED' })] });
    expect(runOutcome(declined)).toBe('REJECTED');
    expect(runConfirmation(declined, 'REJECTED', 'EN')!.text).toBe('You declined the request in your wallet. Nothing was sent.');
    expect(runConfirmation(declined, 'REJECTED', 'PT')!.text).toBe('Recusou o pedido na sua carteira. Nada foi enviado.');
    expect(runOutcome({ ...declined, steps: [step(0, { state: 'SKIPPED', code: 'WALLET_BATCH_OUTCOME_UNKNOWN' })] })).toBe('UNKNOWN');
    expect(runOutcome({ ...declined, groups: [group([0, 0], { state: 'SKIPPED', signed: false, mayHaveExecuted: true })] })).toBe('UNKNOWN');
    expect(runOutcome({ ...declined, groups: [group([0, 0], { state: 'SUBMITTED', signed: true })] })).not.toBe('REJECTED');
  });
});

describe('run confirmation (deterministic words from the record)', () => {
  const done = run({ state: 'COMPLETED', steps: [reconciledTransfer(0)], groups: [group([0, 0])] });
  it('confirms a completed transfer with the reconciled amount, the saved recipient name, the network and its transaction', () => {
    const en = runConfirmation(done, 'COMPLETED', 'EN', [{ label: 'Alrimar', address: FRIEND.toUpperCase().replace('0X', '0x') }], OWNER)!;
    expect(en.text).toBe('Transfer completed. You sent 0.1 USDC to Alrimar on Base.');
    expect(en.explorer).toEqual([{ url: TX, label: 'View transaction' }]);
    const pt = runConfirmation(done, 'COMPLETED', 'PT', [{ label: 'Alrimar', address: FRIEND }], OWNER)!;
    expect(pt.text).toBe('Transferência concluída. Você enviou 0,1 USDC para Alrimar na rede Base.');
    expect(pt.explorer).toEqual([{ url: TX, label: 'Ver transação' }]);
    // No saved name: the shortened address; the owner's own wallet is named as such.
    expect(runConfirmation(done, 'COMPLETED', 'EN', [], OWNER)!.text).toBe('Transfer completed. You sent 0.1 USDC to 0xcdcd…cdcd on Base.');
    expect(runConfirmation(done, 'COMPLETED', 'EN', [], FRIEND)!.text).toBe('Transfer completed. You sent 0.1 USDC to your wallet on Base.');
  });
  it('confirms every step of a multi-step workflow, and the partial outcome with the stopped step', () => {
    const second = 'https://basescan.org/tx/0x' + '2'.repeat(64);
    const multi = run({ state: 'COMPLETED', stepCount: 2, steps: [reconciledTransfer(0), reconciledTransfer(1, '250000', second)], groups: [group([0, 1])] });
    const all = runConfirmation(multi, 'COMPLETED', 'EN', [], OWNER)!;
    expect(all.text).toBe('Workflow completed. All 2 steps completed.');
    expect(all.notes).toEqual(['Step 1: Transfer completed. You sent 0.1 USDC to 0xcdcd…cdcd on Base.', 'Step 2: Transfer completed. You sent 0.25 USDC to 0xcdcd…cdcd on Base.']);
    expect(all.explorer.map(link => link.label)).toEqual(['View step 1 transaction', 'View step 2 transaction']);
    const partial = runConfirmation(run({ state: 'HALTED', halted: 'PARTIAL', stepCount: 2, steps: [reconciledTransfer(0), step(1, { state: 'FAILED' })], groups: [group([0, 1])] }), 'PARTIAL', 'EN')!;
    expect(partial.text).toMatch(/^Workflow partially completed: 1 of 2 steps completed\./);
    expect(partial.notes[1]).toBe('Step 2: Transfer on Base: Failed');
  });
  it('never claims completion for pending, failed, declined or not-sent runs, and names what is known', () => {
    const pending = runConfirmation(run({ state: 'ATTENTION', steps: [step(0, { state: 'UNCERTAIN' })] }), 'PENDING', 'EN')!;
    expect(pending.text).toBe('Sent to the network on Base, with no final outcome yet. FloFi keeps checking and confirms here once it is known; nothing is sent again.');
    const failed = runConfirmation(run({ state: 'FAILED', steps: [step(0, { state: 'FAILED' })] }), 'FAILED', 'PT')!;
    expect(failed.text).toBe('A execução não foi concluída na rede Base. O Progresso do fluxo mostra o que aconteceu e o que você pode fazer a seguir.');
    expect(runConfirmation(run({}), 'REJECTED', 'EN')!.text).toMatch(/^You declined the request in your wallet\. Nothing was sent\./);
    expect(runConfirmation(run({}), 'NOT_SENT', 'EN')!.text).toMatch(/your funds stay in your wallet/);
    for (const outcome of ['PENDING', 'FAILED', 'REJECTED', 'NOT_SENT'] as const)
      for (const language of ['EN', 'PT'] as const) expect(runConfirmation(run({ state: 'FAILED' }), outcome, language)!.text).not.toMatch(/completed\.|concluída\./);
    expect(runConfirmation(run({}), 'OPEN', 'EN')).toBeNull();
    expect(runConfirmation(run({ state: 'CANCELLED' }), 'ENDED', 'EN')).toBeNull();
  });
  it('links only https explorer pages', () => {
    const unsafe = run({ state: 'COMPLETED', steps: [reconciledTransfer(0, '100000', 'javascript:alert(1)')], groups: [group([0, 0])] });
    expect(runConfirmation(unsafe, 'COMPLETED', 'EN')!.explorer).toEqual([]);
  });
});

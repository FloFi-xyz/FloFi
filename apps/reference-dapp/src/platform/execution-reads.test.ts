// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002 (WS04): the owner-scoped status reads overlap what does not depend on each other and
 * answer exactly as before: the run as the FIRST wallet (in order) that owns it, the first failure in order, and the journal judged before the
 * evidence. Time is virtual (every read costs 100 ms of a fake clock); nothing here measures a real duration.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudRun } from '../server/flow-runtime';
import type { McpRuntime } from '../mcp/runtime';
import { executionStatusView, findOwnedRun } from './executions';
import { PlatformRefusal } from './refusal';

const RUN_ID = 'kamino-' + 'c'.repeat(32), wallets = ['W1', 'W2', 'W3', 'W4', 'W5'];
const run = (owner: string, flow = 'kamino-lending', hasEvidence = true): CloudRun => ({ runId: RUN_ID, workflowId: 'w', flow, status: 'RECONCILED', provenance: 'MOCKED',
  ownerAccount: owner, errorCode: null, needsObservation: false, attentionRequired: false, hasEvidence, createdAt: '2026-11-29T04:00:00.000Z',
  updatedAt: '2026-11-29T04:01:00.000Z', attempts: [] });
const READ_MS = 100;
const wait = () => new Promise<void>(resolve => { setTimeout(resolve, READ_MS); });

/** A runtime whose reads each cost 100 virtual ms and record who was read, when, and how many were in flight. */
function timed(answers: { readonly run?: (wallet: string) => unknown; readonly journal?: () => unknown; readonly evidence?: () => unknown }) {
  const calls: string[] = [];
  let inFlight = 0, peak = 0;
  const read = async <T>(label: string, answer: () => T): Promise<T> => {
    calls.push(label); inFlight += 1; peak = Math.max(peak, inFlight);
    try { await wait(); return answer(); } finally { inFlight -= 1; }
  };
  const runtime = { kind: 'embedded',
    run: (_id: string, wallet: string) => read(`run:${wallet}`, () => answers.run?.(wallet) ?? { ok: true, value: null }),
    journal: () => read('journal', () => answers.journal?.() ?? { ok: true, value: { items: [], next: null } }),
    evidence: () => read('evidence', () => answers.evidence?.() ?? { ok: true, value: { bundleHash: '0x' + 'a'.repeat(64), environment: 'MOCKED', outcome: 'RECONCILED',
      content: { publicExecution: { repayOutcome: 'RESIDUAL_DEBT', residualDebt: '1250' } } } }),
  } as unknown as McpRuntime;
  return { runtime, calls, peak: () => peak };
}
/** Runs `work` on the fake clock and reports how much virtual time it took. */
async function virtual<T>(work: () => Promise<T>): Promise<{ readonly outcome: { readonly value: T } | { readonly error: unknown }; readonly ms: number }> {
  vi.useFakeTimers();
  const from = Date.now();
  let ms = -1;
  const done = work().then(value => ({ value }), (error: unknown) => ({ error })).then(outcome => { ms = Date.now() - from; return outcome; });
  await vi.runAllTimersAsync();
  return { outcome: await done, ms };
}
const code = (outcome: { readonly value: unknown } | { readonly error: unknown }) => 'error' in outcome && outcome.error instanceof PlatformRefusal ? outcome.error.message : null;

afterEach(() => { vi.useRealTimers(); });

describe('findOwnedRun: the wallets are read a bounded window ahead and judged in order', () => {
  it('finds the run as the third wallet in one round of reads (before: three rounds, one wallet after another)', async () => {
    const t = timed({ run: wallet => ({ ok: true, value: wallet === 'W3' ? run('W3') : null }) });
    const { outcome, ms } = await virtual(() => findOwnedRun(t.runtime, wallets, RUN_ID));
    expect(outcome).toEqual({ value: { run: run('W3'), owner: 'W3' } });
    // Three reads start together (the pool's size). Each verdict that is not the answer lets one more wallet start, so two reads past the
    // answer were started here; they are the same principal's own wallets, and what they answer is dropped.
    expect(t.calls).toEqual(['run:W1', 'run:W2', 'run:W3', 'run:W4', 'run:W5']);
    expect(t.peak()).toBe(3);
    expect(ms).toBe(100);
  });

  it('answers with the FIRST wallet in order that owns the run, even when a later wallet owns it too', async () => {
    const t = timed({ run: wallet => ({ ok: true, value: wallet === 'W1' || wallet === 'W2' ? run(wallet) : null }) });
    const { outcome, ms } = await virtual(() => findOwnedRun(t.runtime, wallets, RUN_ID));
    expect(outcome).toEqual({ value: { run: run('W1'), owner: 'W1' } });
    expect(ms).toBe(100);
    expect(t.calls).toEqual(['run:W1', 'run:W2', 'run:W3']);
  });

  it('a single wallet is read exactly once, as before', async () => {
    const t = timed({ run: () => ({ ok: true, value: run('W1') }) });
    const { outcome } = await virtual(() => findOwnedRun(t.runtime, ['W1'], RUN_ID));
    expect(outcome).toEqual({ value: { run: run('W1'), owner: 'W1' } });
    expect(t.calls).toEqual(['run:W1']);
  });

  it('refuses with the first failure in wallet order, never with a later wallet\'s answer or failure', async () => {
    // The second wallet's read fails; the third owns the run. The sequential read stopped at the second wallet's failure: so does this one.
    const t = timed({ run: wallet => wallet === 'W2' ? { ok: false, code: 'CLOUD_API_UNAVAILABLE' } : wallet === 'W4' ? { ok: false, code: 'LATER_FAILURE' } : { ok: true, value: wallet === 'W3' ? run('W3') : null } });
    const { outcome, ms } = await virtual(() => findOwnedRun(t.runtime, wallets, RUN_ID));
    expect(code(outcome)).toBe('CLOUD_API_UNAVAILABLE');
    expect(ms).toBe(100);
    expect(t.calls).not.toContain('run:W5');
  });

  it('a run owned by none of the wallets (or by another principal\'s wallet) is RUN_NOT_FOUND after every wallet was read once', async () => {
    const t = timed({ run: () => ({ ok: true, value: null }) });
    const { outcome, ms } = await virtual(() => findOwnedRun(t.runtime, wallets, RUN_ID));
    expect(code(outcome)).toBe('RUN_NOT_FOUND');
    expect(t.calls).toEqual(wallets.map(wallet => `run:${wallet}`));
    expect(t.peak()).toBe(3);
    // Five wallets, three in flight, the window sliding one wallet per verdict: 2 rounds (before: 5 rounds, 500 ms).
    expect(ms).toBe(200);
    // No wallets, no reads, no access.
    const none = timed({});
    expect(code((await virtual(() => findOwnedRun(none.runtime, [], RUN_ID))).outcome)).toBe('RUN_NOT_FOUND');
    expect(none.calls).toEqual([]);
  });

  it('only the wallets it was given are ever read: nothing is remembered between two principals', async () => {
    const t = timed({ run: wallet => ({ ok: true, value: wallet === 'B1' ? run('B1') : null }) });
    expect(code((await virtual(() => findOwnedRun(t.runtime, ['A1', 'A2'], RUN_ID))).outcome)).toBe('RUN_NOT_FOUND');
    vi.useRealTimers();
    expect((await virtual(() => findOwnedRun(t.runtime, ['B1'], RUN_ID))).outcome).toEqual({ value: { run: run('B1'), owner: 'B1' } });
    vi.useRealTimers();
    // The first principal asks again: it is read again, and still finds nothing.
    expect(code((await virtual(() => findOwnedRun(t.runtime, ['A1', 'A2'], RUN_ID))).outcome)).toBe('RUN_NOT_FOUND');
    expect(t.calls).toEqual(['run:A1', 'run:A2', 'run:B1', 'run:A1', 'run:A2']);
  });
});

describe('executionStatusView: a Solana lending run reads its journal page and its evidence together, the journal judged first', () => {
  it('one round for the journal and the repay evidence (before: two rounds)', async () => {
    const t = timed({});
    const { outcome, ms } = await virtual(() => executionStatusView(t.runtime, { run: run('W1'), owner: 'W1' }, RUN_ID, 'OPERATOR_GRANTED_WALLET'));
    expect(outcome).toMatchObject({ value: { executionId: RUN_ID, owner: 'W1', repayOutcome: 'RESIDUAL_DEBT', residualDebt: '1250', journal: { items: [], next: null } } });
    expect(t.calls).toEqual(['journal', 'evidence']);
    expect(t.peak()).toBe(2);
    expect(ms).toBe(100);
  });

  it('a failed journal page is the refusal, whatever the evidence read did (it is observed and dropped)', async () => {
    const t = timed({ journal: () => ({ ok: false, code: 'JOURNAL_UNAVAILABLE' }), evidence: () => { throw new Error('EVIDENCE_READ_FAILED'); } });
    const { outcome } = await virtual(() => executionStatusView(t.runtime, { run: run('W1'), owner: 'W1' }, RUN_ID, 'OPERATOR_GRANTED_WALLET'));
    expect(code(outcome)).toBe('JOURNAL_UNAVAILABLE');
  });

  it('an evidence read that throws after a good journal page is thrown, as before; an unreadable evidence states no outcome', async () => {
    const thrown = timed({ evidence: () => { throw new Error('EVIDENCE_READ_FAILED'); } });
    const first = await virtual(() => executionStatusView(thrown.runtime, { run: run('W1'), owner: 'W1' }, RUN_ID, 'OPERATOR_GRANTED_WALLET'));
    expect('error' in first.outcome && (first.outcome.error as Error).message).toBe('EVIDENCE_READ_FAILED');
    vi.useRealTimers();
    const unreadable = timed({ evidence: () => ({ ok: false, code: 'CLOUD_API_UNAVAILABLE' }) });
    const second = await virtual(() => executionStatusView(unreadable.runtime, { run: run('W1'), owner: 'W1' }, RUN_ID, 'OPERATOR_GRANTED_WALLET'));
    expect(second.outcome).toMatchObject({ value: { repayOutcome: null, residualDebt: null } });
  });

  it('no evidence is read for a lending run without evidence yet, or for a run of another flow', async () => {
    const pending = timed({});
    const first = await virtual(() => executionStatusView(pending.runtime, { run: run('W1', 'jupiter-lend', false), owner: 'W1' }, RUN_ID, 'OPERATOR_GRANTED_WALLET'));
    expect(first.outcome).toMatchObject({ value: { repayOutcome: null, residualDebt: null } });
    expect(pending.calls).toEqual(['journal']);
    vi.useRealTimers();
    const other = timed({});
    const second = await virtual(() => executionStatusView(other.runtime, { run: run('W1', 'jupiter-swap'), owner: 'W1' }, RUN_ID, 'OPERATOR_GRANTED_WALLET'));
    expect('value' in second.outcome && 'repayOutcome' in (second.outcome.value as object)).toBe(false);
    expect(other.calls).toEqual(['journal']);
  });
});

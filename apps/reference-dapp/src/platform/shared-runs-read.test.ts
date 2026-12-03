// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002 (WS04): the shared runs of an approval are read with one status read per run (the
 * run's record and its evidence come from the same durable record) and at most three runs at a time, with the answer unchanged: the same runs,
 * the same order, the same INCOMPLETE verdict when a read fails.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { composeWorkflow } from '../engine/strategy-engine';
import { STRATEGY_EXAMPLES } from '../engine/strategy-examples';
import type { CloudRun } from '../server/flow-runtime';
import { boundedRuntime, embeddedMcpRuntime, observeRuntime, type EvidenceRecord, type McpRuntime, type Result } from '../mcp/runtime';
import { createRequestBudget } from '../mcp/deadline';
import type { HandoffRecord, HandoffStore } from './handoff-store';
import { sharedRunsRead } from './approvals';

const composition = composeWorkflow(STRATEGY_EXAMPLES.find(e => e.id === 'transfer-ethereum-sepolia')!.strategy);
if (!composition.ok) throw new Error(composition.code);
const workflow = composition.steps[0]!.workflow;
const owner = '0x' + '1'.repeat(40), other = '0x' + '2'.repeat(40), at = (minute: number) => new Date(Date.UTC(2026, 9, 19, 10, minute)).toISOString();
const id = (n: number) => 'rhx-' + String(n).padStart(32, '0');
const cloudRun = (n: number, patch: Partial<CloudRun> = {}): CloudRun => ({ runId: id(n), workflowId: 'w', flow: 'robinhood-transfer', status: 'RECONCILED',
  provenance: 'PUBLIC_TESTNET', ownerAccount: owner, errorCode: null, needsObservation: false, attentionRequired: false, hasEvidence: true, createdAt: at(1),
  updatedAt: at(10 + n), attempts: [], ...patch });
const handoffOf = (bound: readonly number[], claimant = owner) => ({ handoffId: 'apr_test', status: 'APPLIED', shareStatus: true, claimed: { namespace: 'eip155', address: claimant },
  claimedAt: new Date(at(0)), expiresAt: new Date(at(59)), plan: { flow: 'robinhood-transfer', steps: [] }, runIds: bound.map(id),
  workflowHash: composition.workflowHash }) as unknown as HandoffRecord;
const handoffs = () => ({ bindRuns: vi.fn(async () => undefined) }) as unknown as HandoffStore & { bindRuns: ReturnType<typeof vi.fn> };
/** The flow's durable record of a reconciled run, as its read-only `status` returns it. */
const durable = (n: number) => ({ review: { workflow }, verdict: 'RECONCILED', evidence: { bundleHash: 'sha256:' + String(n).padStart(64, '0'), bundle: { environment: 'MOCKED', outcome: 'RECONCILED' } } });

afterEach(() => { vi.useRealTimers(); });

describe('one status read per run: the record and its evidence come from the same durable record', () => {
  /** The embedded runtime over a backend that counts each call of the flow's `status` (the one remote call behind `record` and `evidence`). */
  function counting(runs: readonly number[]) {
    const status: string[] = [], runReads: string[] = [];
    const runtime = embeddedMcpRuntime({
      backend: { callFlow: async (_flow: string, method: string, args: readonly unknown[], _key: unknown, principal: string | null) => {
        if (method !== 'status') throw new Error('UNEXPECTED_FLOW_CALL');
        status.push(`${String(args[0])} as ${principal}`);
        return { ok: true, value: durable(Number(String(args[0]).slice(4))) };
      }, previewFlow: async () => { throw new Error('UNEXPECTED_PREVIEW'); } } as never,
      run: async (runId: string, account: string) => { runReads.push(runId); return runs.map(n => cloudRun(n)).find(r => r.runId === runId && r.ownerAccount === account) ?? null; },
      journal: async () => null,
      runs: async () => runs.map(n => ({ runId: id(n), flow: 'robinhood-transfer', ownerAccount: owner, updatedAt: at(10 + n) })) as never });
    return { runtime, status, runReads };
  }

  it('reads the durable record once per run and derives the evidence from it (before: twice per run with evidence)', async () => {
    const { runtime, status, runReads } = counting([1, 2, 3, 4]), store = handoffs();
    const read = await sharedRunsRead(handoffOf([1, 2, 3, 4]), runtime, store);
    expect(read).toMatchObject({ complete: true, truncated: false });
    expect(read!.runs.map(r => r.executionId)).toEqual([4, 3, 2, 1].map(id));
    // Every run is reconciled from its own evidence, read as the owner: nothing about the verdict changed.
    expect(read!.runs.every(r => r.reconciled && r.terminal && r.evidenceEnvironment === 'MOCKED' && r.evidenceOutcome === 'RECONCILED')).toBe(true);
    expect(read!.runs.map(r => r.evidenceBundleHash)).toEqual([4, 3, 2, 1].map(n => 'sha256:' + String(n).padStart(64, '0')));
    expect(runReads).toHaveLength(4);
    expect(status).toHaveLength(4);
    expect(new Set(status)).toEqual(new Set([1, 2, 3, 4].map(n => `${id(n)} as ${owner}`)));
  });

  it('the request-bounded and the observed runtime keep the single read (the gateway wraps the runtime in both)', async () => {
    const { runtime, status } = counting([1, 2]), budget = createRequestBudget({ totalMs: 30_000 });
    try {
      const observed = observeRuntime(boundedRuntime(runtime, budget));
      const read = await sharedRunsRead(handoffOf([1, 2]), observed.runtime, handoffs());
      expect(read!.runs.map(r => r.reconciled)).toEqual([true, true]);
      expect(status).toHaveLength(2);
      expect(observed.failure()).toBeNull();
    } finally { budget.dispose(); }
  });

  it('a runtime that cannot derive evidence from a record still reads it (another runtime, a test double): unchanged', async () => {
    const evidence: EvidenceRecord = { bundleHash: 'sha256:' + 'a'.repeat(64), environment: 'MOCKED', outcome: 'RECONCILED', content: {} };
    const never = async (): Promise<never> => { throw new Error('UNEXPECTED_RUNTIME_CALL'); };
    const runtime: McpRuntime = { kind: 'embedded', mode: never, preview: never, journal: never,
      runs: vi.fn(async () => ({ ok: true as const, value: [] })), run: vi.fn(async (runId: string) => ({ ok: true as const, value: cloudRun(Number(runId.slice(4))) })),
      record: vi.fn(async () => ({ ok: true as const, value: { review: { workflow } } })), evidence: vi.fn(async () => ({ ok: true as const, value: evidence })) };
    const read = await sharedRunsRead(handoffOf([1, 2]), runtime, handoffs());
    expect(read!.runs.map(r => r.reconciled)).toEqual([true, true]);
    expect(runtime.evidence).toHaveBeenCalledTimes(2);
  });

  it('never reads another account\'s runs: every read of the request is made as the claimant wallet', async () => {
    const { runtime, status } = counting([1, 2]);
    const read = await sharedRunsRead(handoffOf([1, 2], other), runtime, handoffs());
    // The runs belong to `owner`: read as `other` they do not exist, and no record is read for them.
    expect(read).toEqual({ runs: [], complete: true, truncated: false });
    expect(status).toEqual([]);
  });
});

describe('at most three runs at a time, the answer in the same order with the same verdicts', () => {
  const COST = 100;
  /** A runtime whose every read costs `COST` virtual milliseconds; `fail` names reads that fail (`run:<n>`, `record:<n>`, `evidence:<n>`). */
  function timed(runs: readonly number[], fail: ReadonlySet<string> = new Set(), bound: readonly number[] = runs) {
    const calls: string[] = [];
    let inFlight = 0, peak = 0;
    const read = async <T>(name: string, value: T): Promise<Result<T>> => {
      calls.push(name); inFlight += 1; peak = Math.max(peak, inFlight);
      await new Promise(resolve => setTimeout(resolve, COST));
      inFlight -= 1;
      return fail.has(name) ? { ok: false, code: 'CLOUD_RUNTIME_UNAVAILABLE' } : { ok: true, value };
    };
    const n = (runId: string) => Number(runId.slice(4)), never = async (): Promise<never> => { throw new Error('UNEXPECTED_RUNTIME_CALL'); };
    const evidenceOf = (k: number): EvidenceRecord => ({ bundleHash: 'sha256:' + String(k).padStart(64, '0'), environment: 'MOCKED', outcome: 'RECONCILED', content: {} });
    const runtime: McpRuntime = { kind: 'remote', mode: never, preview: never, journal: never,
      runs: async () => ({ ok: true, value: runs.filter(k => !bound.includes(k)).map(k => ({ runId: id(k), updatedAt: at(10 + k) })) as never }),
      run: runId => read(`run:${n(runId)}`, cloudRun(n(runId))),
      record: (_flow, runId) => read<unknown>(`record:${n(runId)}`, { review: { workflow }, n: n(runId) }),
      evidence: (_flow, runId) => read<EvidenceRecord | null>(`evidence:${n(runId)}`, evidenceOf(n(runId))),
      evidenceOfRecord: async (_flow, record) => { const k = (record as { n: number }).n;
        return fail.has(`evidence:${k}`) ? { ok: false, code: 'CLOUD_RUNTIME_UNAVAILABLE' } : { ok: true, value: evidenceOf(k) }; } };
    return { runtime, calls, peak: () => peak };
  }
  /** Runs `work` on the fake clock and returns how much virtual time it took. */
  async function virtual<T>(work: () => Promise<T>): Promise<{ readonly value: T; readonly ms: number }> {
    vi.useFakeTimers();
    let done = false, ms = 0;
    const running = work().finally(() => { done = true; });
    while (!done) { await vi.advanceTimersByTimeAsync(COST / 2); ms += COST / 2; if (ms > 600_000) throw new Error('VIRTUAL_CLOCK_STUCK'); }
    return { value: await running, ms };
  }

  it('twelve bound runs: 24 reads in 4 rounds of three runs (before: 36 reads, one after another)', async () => {
    const runs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], { runtime, calls, peak } = timed(runs);
    const { value, ms } = await virtual(() => sharedRunsRead(handoffOf(runs), runtime, handoffs()));
    expect(value!.complete).toBe(true);
    expect(value!.runs.map(r => r.executionId)).toEqual([...runs].reverse().map(id));
    expect(value!.runs.every(r => r.reconciled)).toBe(true);
    expect(calls).toHaveLength(24);
    expect(calls.filter(c => c.startsWith('evidence:'))).toEqual([]);
    expect(peak()).toBe(3);
    // Each run costs two reads in a row (its summary, then its record); three runs overlap: 12 / 3 rounds × 2 × 100 ms.
    expect(ms).toBe(800);
  });

  it('a failed read leaves that run out and makes the list INCOMPLETE, exactly as before; the other runs keep their place', async () => {
    const runs = [1, 2, 3, 4, 5, 6, 7], { runtime, calls } = timed(runs, new Set(['run:2', 'record:4', 'evidence:6']));
    const store = handoffs(), { value } = await virtual(() => sharedRunsRead(handoffOf(runs), runtime, store));
    expect(value!.complete).toBe(false);
    // Run 2 (summary unread) and run 4 (record unread) are absent; run 6 is listed but not reconciled: its evidence could not be read.
    expect(value!.runs.map(r => [r.executionId, r.reconciled])).toEqual([[id(7), true], [id(6), false], [id(5), true], [id(3), true], [id(1), true]]);
    expect(calls.filter(c => c.startsWith('record:'))).toEqual(['record:1', 'record:3', 'record:4', 'record:5', 'record:6', 'record:7']);
    expect(store.bindRuns).not.toHaveBeenCalled();
  });

  it('runs found in the wallet\'s listing are bound once, after every read, in the order they were examined', async () => {
    const { runtime } = timed([1, 2, 3, 4, 5], new Set(), [1]), store = handoffs();
    const { value } = await virtual(() => sharedRunsRead(handoffOf([1]), runtime, store));
    expect(value!.runs.map(r => r.executionId)).toEqual([5, 4, 3, 2, 1].map(id));
    expect(store.bindRuns).toHaveBeenCalledTimes(1);
    expect(store.bindRuns).toHaveBeenCalledWith('apr_test', [2, 3, 4, 5].map(id));
  });

  it('a read that throws stops the status with that failure, as the loop did: the first run in order decides, and later runs never start', async () => {
    const runs = [1, 2, 3, 4, 5, 6, 7, 8], { runtime, calls } = timed(runs);
    const failing: McpRuntime = { ...runtime, record: async (flow, runId, account) => {
      if (runId === id(2)) { await new Promise(resolve => setTimeout(resolve, 3 * COST)); throw new Error('SECOND_RUN_FAILED'); }
      if (runId === id(3)) throw new Error('THIRD_RUN_FAILED');
      return runtime.record!(flow, runId, account);
    } };
    const outcome = await virtual(() => sharedRunsRead(handoffOf(runs), failing, handoffs()).then(() => 'ANSWERED', (error: Error) => error.message));
    // Run 3 failed first in time; run 2 is first in order, and is what the sequential loop reported.
    expect(outcome.value).toBe('SECOND_RUN_FAILED');
    expect(calls.filter(c => c.startsWith('run:'))).toEqual(['run:1', 'run:2', 'run:3']);
  });
});

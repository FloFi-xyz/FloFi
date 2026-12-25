// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { composeWorkflow } from '../engine/strategy-engine';
import { STRATEGY_EXAMPLES } from '../engine/strategy-examples';
import type { CloudRun } from '../server/flow-runtime';
import type { EvidenceRecord, McpRuntime, Result } from '../mcp/runtime';
import type { HandoffRecord, HandoffStore } from './handoff-store';
import { canonicalRunLifecycle } from '../domain/canonical-execution-status';
import { approvalProgress, approvalRunIds, sharedRuns, sharedRunsRead } from './approvals';
import { approvalState } from './conversation-state';
import { deriveEvents } from '../developer/events';

const composition = composeWorkflow(STRATEGY_EXAMPLES.find(e => e.id === 'transfer-ethereum-sepolia')!.strategy);
if (!composition.ok) throw new Error(composition.code);
const workflow = composition.steps[0]!.workflow;
const owner = '0x' + '1'.repeat(40), now = '2026-10-19T10:00:00.000Z';
const handoff = { handoffId: 'apr_test', status: 'APPLIED', shareStatus: true, claimed: { namespace: 'eip155', address: owner },
  claimedAt: new Date(now), expiresAt: new Date(now), plan: { flow: 'robinhood-transfer', steps: [] }, runIds: [], workflowHash: composition.workflowHash } as unknown as HandoffRecord;
const run: CloudRun = { runId: 'rhx-' + 'a'.repeat(32), workflowId: 'w', flow: 'robinhood-transfer', status: 'RECONCILED', provenance: 'PUBLIC_TESTNET',
  ownerAccount: owner, errorCode: null, needsObservation: false, attentionRequired: false, hasEvidence: true, createdAt: now, updatedAt: now, attempts: [] };
const evidence: EvidenceRecord = { bundleHash: 'sha256:' + 'a'.repeat(64), environment: 'MOCKED', outcome: 'RECONCILED', content: {} };
function setup(patch: Partial<CloudRun> = {}, result: Result<EvidenceRecord | null> = { ok: true, value: evidence }) {
  const current = { ...run, ...patch }, never = async (): Promise<never> => { throw new Error('UNEXPECTED_RUNTIME_CALL'); };
  const runtime: McpRuntime = { kind: 'embedded', mode: never, preview: never, journal: never,
    runs: vi.fn(async () => ({ ok: true as const, value: [current] })), run: vi.fn(async () => ({ ok: true as const, value: current })),
    record: vi.fn(async () => ({ ok: true as const, value: { review: { workflow } } })), evidence: vi.fn(async () => result) };
  const store = { bindRuns: vi.fn(async () => undefined) } as unknown as HandoffStore;
  return { runtime, progress: (h = handoff) => approvalProgress(h, runtime, store, 'https://flofi.test') };
}

describe('shared proposal status requires independently reconciled evidence before a receipt', () => {
  it.each([
    { ok: false, code: 'EVIDENCE_UNAVAILABLE' }, { ok: true, value: null },
    { ok: true, value: { ...evidence, outcome: 'DIVERGENT' } }, { ok: true, value: { ...evidence, bundleHash: '' } },
    { ok: true, value: { ...evidence, environment: '' } },
  ] satisfies Result<EvidenceRecord | null>[])('fails closed when the summary has evidence but its read is incomplete (%j)', async result => {
    const { progress } = setup({}, result);
    expect((await progress()).runs).toMatchObject([{ reconciled: false, terminal: false, receiptUrl: null }]);
  });

  it.each(['SIMULATED', 'AUTHORIZED', 'PREPARED', 'SUBMITTING', 'PENDING', 'CONFIRMED'])('never promotes %s to executed from an inconsistent evidence flag', async status => {
    expect((await setup({ status }).progress()).runs).toMatchObject([{ status, reconciled: false, receiptUrl: null }]);
  });

  it('keeps observation and errors from becoming successful receipts', async () => {
    for (const patch of [{ needsObservation: true }, { errorCode: 'DIVERGENT' }, { hasEvidence: false }])
      expect((await setup(patch).progress()).runs).toMatchObject([{ reconciled: false, receiptUrl: null }]);
  });

  it('returns a scoped receipt only after a successful evidence read, with its actual environment', async () => {
    const { progress, runtime } = setup();
    expect((await progress()).runs).toMatchObject([{ reconciled: true, terminal: true, evidenceEnvironment: 'MOCKED',
      evidenceOutcome: 'RECONCILED', receiptUrl: `https://flofi.test/app/dashboard/runs/${run.runId}` }]);
    expect(runtime.evidence).toHaveBeenCalledWith('robinhood-transfer', run.runId, owner);
  });

  it('never reads or shares runs when the owner revokes status sharing', async () => {
    const { progress, runtime } = setup();
    expect(await progress({ ...handoff, shareStatus: false })).toMatchObject({ runsVisible: false, runs: [] });
    expect(runtime.runs).not.toHaveBeenCalled(); expect(runtime.evidence).not.toHaveBeenCalled();
  });
});

describe('BUILD-FLOFI-E2E-RELIABILITY-001 a failed run read is never "no runs"', () => {
  it('a failed listing or run/record read marks the shared runs incomplete (state UNKNOWN), never an empty, complete list', async () => {
    for (const fail of ['runs', 'run', 'record'] as const) {
      const { runtime, progress } = setup();
      (runtime[fail] as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, code: 'CLOUD_RUNTIME_UNAVAILABLE' });
      const value = await progress();
      expect(value, fail).toMatchObject({ runsVisible: true, runsComplete: false, runsReadError: 'RUNS_READ_FAILED', runs: [] });
      expect(value.note, fail).toMatch(/UNKNOWN \(not "not started"\)/);
    }
    // A complete read carries no incompleteness flag at all.
    expect('runsComplete' in await setup().progress()).toBe(false);
  });
  it('sharedRuns refuses an incomplete read (SERVICE_UNAVAILABLE for developers) instead of returning an empty list', async () => {
    const { runtime } = setup(), store = { bindRuns: vi.fn(async () => undefined) } as unknown as HandoffStore;
    (runtime.runs as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, code: 'CLOUD_RUNTIME_UNAVAILABLE' });
    await expect(sharedRuns(handoff, runtime, store)).rejects.toThrow('CLOUD_RUNTIME_UNAVAILABLE');
    expect(await sharedRuns(handoff, runtime, store)).toHaveLength(1);
    expect(await sharedRuns({ ...handoff, shareStatus: false }, runtime, store)).toBeNull();
  });
});

describe('BUILD-FLOFI-E2E-RELIABILITY-001 shared runs window (automations and developers reviews)', () => {
  const at = (minutes: number) => new Date(Date.parse(now) + minutes * 60_000).toISOString();
  const other = (i: number): CloudRun => ({ ...run, runId: `rhx-${String(i).padStart(32, '0')}`, status: 'SIMULATED', hasEvidence: false, createdAt: at(i), updatedAt: at(i) });
  function windowed(listed: CloudRun[], own: CloudRun, evidenceRead: Result<EvidenceRecord | null> = { ok: true, value: evidence }) {
    const byId = new Map([...listed, own].map(r => [r.runId, r]));
    const runtime = { kind: 'embedded', runs: vi.fn(async () => ({ ok: true as const, value: listed })),
      run: vi.fn(async (id: string) => ({ ok: true as const, value: byId.get(id) ?? null })),
      // Only the approval's own run reviewed this workflow; every other run of the wallet reviewed something else.
      record: vi.fn(async (_flow: string, id: string) => ({ ok: true as const, value: id === own.runId ? { review: { workflow } } : { review: { workflow: { other: true } } } })),
      evidence: vi.fn(async () => evidenceRead) } as unknown as McpRuntime;
    const store = { bindRuns: vi.fn(async () => undefined) } as unknown as HandoffStore;
    return { runtime, store };
  }

  it('a run already bound to the approval is read whatever newer runs the wallet made; unexamined runs make the read truncated', async () => {
    const own = { ...run, createdAt: at(1), updatedAt: at(1) }, newer = Array.from({ length: 24 }, (_, i) => other(i + 2)).reverse();
    const { runtime, store } = windowed(newer, own);
    const read = await sharedRunsRead({ ...handoff, runIds: [own.runId] }, runtime, store);
    expect(read).toMatchObject({ complete: true, truncated: true, runs: [{ executionId: own.runId, reconciled: true }] });
    // Unbound: the oldest and the newest after the claim are examined (an approval's own run usually starts right after it is applied).
    const unbound = windowed([...newer, own], own);
    expect((await sharedRunsRead(handoff, unbound.runtime, unbound.store))?.runs.map(r => r.executionId)).toEqual([own.runId]);
    expect(unbound.store.bindRuns).toHaveBeenCalledWith(handoff.handoffId, [own.runId]);
  });

  it('no run found while older runs were not examined is never "no run" on MCP', async () => {
    const { runtime, store } = windowed(Array.from({ length: 25 }, (_, i) => other(i + 1)).reverse(), { ...run, runId: 'rhx-' + 'f'.repeat(32) });
    const progress = await approvalProgress(handoff, runtime, store);
    expect(progress).toMatchObject({ runs: [], runsTruncated: true });
    expect(progress.note).toMatch(/older ones/);
  });

  it('a run with evidence whose evidence read failed makes the read incomplete (its outcome is unknown, not unreconciled)', async () => {
    const own = { ...run, createdAt: at(1), updatedAt: at(1) };
    const { runtime, store } = windowed([own], own, { ok: false, code: 'EVIDENCE_UNAVAILABLE' });
    expect(await sharedRunsRead(handoff, runtime, store)).toMatchObject({ complete: false, runs: [{ executionId: own.runId, reconciled: false }] });
    await expect(sharedRuns(handoff, runtime, store)).rejects.toThrow('CLOUD_RUNTIME_UNAVAILABLE');
  });

  it('BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: a run bound to the approval stays its own even when simulated just before the claim; an unbound one does not', async () => {
    // Native signing simulates for the proven wallet, then claims and binds that run: its creation can precede the claim by a few seconds.
    const early = { ...run, createdAt: at(-0.1), updatedAt: at(1) };
    const bound = windowed([early], early);
    expect((await sharedRunsRead({ ...handoff, runIds: [early.runId] }, bound.runtime, bound.store))?.runs.map(r => r.executionId)).toEqual([early.runId]);
    // The same run, unbound: still outside the approval (another proposal of the wallet may have reviewed the same workflow before the claim), never bound.
    const unbound = windowed([early], early);
    expect((await sharedRunsRead(handoff, unbound.runtime, unbound.store))?.runs).toEqual([]);
    expect(unbound.store.bindRuns).not.toHaveBeenCalled();
  });

  it('KAN-114: the runs of a recurring deposit are the ones bound to its approval: the same deposit of another week is never taken for this one', async () => {
    const own = { ...run, createdAt: at(1), updatedAt: at(1) }, weekly = { ...handoff, requesterKind: 'AUTOMATION_RULE' as const, requesterContext: {}, strategy: { version: 1, action: 'supply' } };
    const later = windowed([own], own); expect(await sharedRunsRead(weekly, later.runtime, later.store)).toMatchObject({ runs: [], complete: true }); expect(later.store.bindRuns).not.toHaveBeenCalled();
    const bound = windowed([own], own); expect((await sharedRunsRead({ ...weekly, runIds: [own.runId] }, bound.runtime, bound.store))?.runs.map(r => r.executionId)).toEqual([own.runId]);
    // A swap's approval keeps finding its runs as before.
    const swap = windowed([own], own); expect((await sharedRunsRead({ ...weekly, strategy: { version: 1, action: 'swap' } }, swap.runtime, swap.store))?.runs.map(r => r.executionId)).toEqual([own.runId]);
  });

  it('BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: approvalRunIds finds the claimant\'s run of the exact workflow whether or not status is shared, binds nothing, and fails closed', async () => {
    const own = { ...run, createdAt: at(1), updatedAt: at(1) }, unrelated = other(2);
    const { runtime, store } = windowed([unrelated, own], own);
    expect(await approvalRunIds({ ...handoff, shareStatus: false }, runtime)).toEqual({ runIds: [own.runId], complete: true });
    expect(store.bindRuns).not.toHaveBeenCalled();
    (runtime.runs as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, code: 'CLOUD_RUNTIME_UNAVAILABLE' });
    expect(await approvalRunIds(handoff, runtime)).toMatchObject({ complete: false });
    (runtime.record as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, code: 'CLOUD_RUNTIME_UNAVAILABLE' });
    expect(await approvalRunIds(handoff, runtime)).toMatchObject({ complete: false });
    // A full listing page whose runs are all after the claim may hide more: never complete.
    const full = windowed(Array.from({ length: 25 }, (_, i) => other(i + 1)), own);
    expect(await approvalRunIds(handoff, full.runtime)).toMatchObject({ complete: false });
  });
});

describe('BUILD-BITCOIN-WALLET-005 (P06): a Bitcoin payment whose network fee was raised', () => {
  const first = 'btc-' + 'a'.repeat(32), raised = 'btc-' + 'b'.repeat(32), proof = { bundleHash: 'sha256:' + 'a'.repeat(64), bundle: { environment: 'PUBLIC_MAINNET', outcome: 'RECONCILED' } };
  const row = (runId: string, patch: Partial<CloudRun>, evidenced = false, recoveryOf: string | null = null) => ({ ...recoveryOf ? { recoveryOf } : {}, run: { ...run, runId, flow: 'bitcoin-transfer', hasEvidence: evidenced, ...patch }, owner: 'bc1qowner', evidence: evidenced ? proof : null, bridge: null });
  const read = (rows: Record<string, ReturnType<typeof row> | null>) => sharedRunsRead({ ...handoff, plan: { flow: 'bitcoin-transfer', steps: [] }, runIds: [first, raised] } as unknown as HandoffRecord, setup().runtime,
    { sharedBitcoinRun: async (_: string, id: string) => rows[id] ?? null } as unknown as HandoffStore);
  it('is one payment once a version is confirmed; until then every version is listed, and one nobody paid stays a failure', async () => {
    const lost = row(first, { status: 'NOT_EXECUTED', errorCode: 'BITCOIN_TRANSFER_PAID_BY_OTHER_VERSION' });
    expect(await read({ [first]: lost, [raised]: row(raised, {}, true, first) })).toMatchObject({ complete: true, runs: [{ executionId: raised, reconciled: true }] });
    // The replaced version is hidden only by a confirmed one with its evidence.
    expect((await read({ [first]: lost, [raised]: row(raised, { status: 'PENDING' }, false, first) }))!.runs.map(r => r.executionId)).toEqual([first, raised]);
    expect((await read({ [first]: lost, [raised]: row(raised, {}, false, first) }))!.runs.map(r => [r.executionId, r.reconciled])).toEqual([[first, false], [raised, false]]);
    // The version that was replaced may be the raised one, still waiting for a wallet that never answered: the same inputs are spent, so it can never be sent.
    expect(await read({ [first]: row(first, {}, true), [raised]: row(raised, { status: 'PREPARED' }, false, first) })).toMatchObject({ complete: true, runs: [{ executionId: first, reconciled: true }] });
    // A payment by a transaction FloFi does not know, beside another payment of the same approval, is two payments: both are listed.
    const elsewhere = row(first, { status: 'NOT_EXECUTED', errorCode: 'BITCOIN_TRANSFER_PAID_BY_OTHER_TRANSACTION' });
    expect((await read({ [first]: elsewhere, [raised]: row(raised, {}, true) }))!.runs.map(r => r.executionId)).toEqual([first, raised]);
    // Not executed for another reason is a failure of its own, and a version that cannot be read leaves the list incomplete.
    expect((await read({ [first]: row(first, { status: 'NOT_EXECUTED', errorCode: 'BITCOIN_TRANSFER_CONFLICTED_NOT_EXECUTED' }), [raised]: row(raised, {}, true) }))!.runs).toHaveLength(2);
    expect(await read({ [first]: null, [raised]: row(raised, {}, true) })).toMatchObject({ complete: false, runs: [{ executionId: raised }] });
  });
  it('an estimate nobody signed says nothing beside the run that was sent, and is all there is until one is', async () => {
    const estimate = row(first, { status: 'SIMULATED' });
    for (const status of ['SUBMITTING', 'PENDING', 'RECONCILED']) expect(await read({ [first]: estimate, [raised]: row(raised, { status }, status === 'RECONCILED') })).toMatchObject({ complete: true, runs: [{ executionId: raised }] });
    for (const status of ['AUTHORIZED', 'PREPARED', 'CANCELLED']) expect((await read({ [first]: estimate, [raised]: row(raised, { status }) }))!.runs).toHaveLength(2);
  });
  it('is confirmed for whoever asked, and never "cancelled, ask again" once its recipients were paid', async () => {
    const state = async (rows: Record<string, ReturnType<typeof row> | null>) => { const shared = (await read(rows))!; return approvalState({ status: 'APPLIED', runsVisible: true, runsComplete: shared.complete, runs: shared.runs }); };
    expect(await state({ [first]: row(first, { status: 'SIMULATED' }), [raised]: row(raised, {}, true) })).toMatchObject({ state: 'CONFIRMED' });
    for (const code of ['VERSION', 'TRANSACTION']) for (const other of ['CANCELLED', 'SIMULATED'])
      expect(await state({ [first]: row(first, { status: 'NOT_EXECUTED', errorCode: `BITCOIN_TRANSFER_PAID_BY_OTHER_${code}` }), [raised]: row(raised, { status: other }, false, first) }), `${code} ${other}`)
        .toMatchObject({ state: 'NEEDS_ATTENTION', reason: 'PAID_BY_OTHER_TRANSACTION', final: true, nextStep: 'NONE' });
    // While the version that takes its place is still confirming, nothing is final.
    expect(await state({ [first]: row(first, { status: 'NOT_EXECUTED', errorCode: 'BITCOIN_TRANSFER_PAID_BY_OTHER_VERSION' }), [raised]: row(raised, { status: 'PENDING', needsObservation: true }, false, first) })).toMatchObject({ state: 'SUBMITTED', final: false });
    expect(canonicalRunLifecycle({ status: 'NOT_EXECUTED', errorCode: 'BITCOIN_TRANSFER_PAID_BY_OTHER_TRANSACTION' })).toMatchObject({ status: 'INTERVENTION_REQUIRED', final: true, completed: false });
    // A partner is never told that such a payment failed; one that nobody made still is.
    const eventsOf = async (errorCode: string) => deriveEvents({ strategyId: 'str_1' } as never, handoff, (await read({ [first]: row(first, { status: 'NOT_EXECUTED', errorCode }), [raised]: row(raised, { status: 'PENDING', needsObservation: true }, false, first) }))!.runs).map(event => event.type);
    for (const code of ['PAID_BY_OTHER_VERSION', 'PAID_BY_OTHER_TRANSACTION', 'RECIPIENT_PAID_DIFFERENTLY']) expect(await eventsOf(`BITCOIN_TRANSFER_${code}`), code).not.toContain('execution.failed');
    expect(await eventsOf('BITCOIN_TRANSFER_CONFLICTED_NOT_EXECUTED')).toContain('execution.failed');
    expect(canonicalRunLifecycle({ status: 'NOT_EXECUTED', errorCode: 'BITCOIN_TRANSFER_CONFLICTED_NOT_EXECUTED' }).status).toBe('REJECTED');
  });
});

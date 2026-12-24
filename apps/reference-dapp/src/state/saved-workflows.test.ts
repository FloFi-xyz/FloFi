// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { editorReducer, initialEditor } from '../domain/editor';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { listWorkflows, openWorkflow, saveWorkflow } from '../app/workflow-action';
import { useSavedWorkflows } from './saved-workflows';
import { validateSavedWorkflow, type SavedWorkflow, type WorkflowOwner } from '../domain/saved-workflow';
import type { FlowResult } from '../server/cloud-api-client';
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../app/workflow-action', () => ({ listWorkflows: vi.fn(), openWorkflow: vi.fn(), saveWorkflow: vi.fn() }));
const owner: WorkflowOwner = { namespace: 'eip155', address: '0x' + 'a'.repeat(40) }, other: WorkflowOwner = { namespace: 'eip155', address: '0x' + 'b'.repeat(40) };
const workflow = validateSavedWorkflow(editorReducer(initialEditor(), { type: 'ADD_TESTNET_SWAP', direction: 'USDC_TO_WETH', amount: '2', slippage: '50', source: 'CANVAS', baseRevision: 0 }, createBaseSepoliaReviewContext()).workflow);
const saved = (version = 1): SavedWorkflow => ({ workflowId: workflow.workflowId, name: 'My workflow', workflow, revision: workflow.revision, version, createdAt: '2026-10-08T12:00:00Z', updatedAt: '2026-10-08T12:00:00Z' });
let host: HookHarness, who: WorkflowOwner | null;
const read = () => host.render(() => useSavedWorkflows(who));
beforeEach(() => {
  host = new HookHarness(); who = owner;
  vi.mocked(listWorkflows).mockResolvedValue({ ok: true, value: { items: [], hasMore: false } });
  vi.mocked(saveWorkflow).mockResolvedValue({ ok: true, value: saved() });
  vi.mocked(openWorkflow).mockResolvedValue({ ok: true, value: saved(3) });
});
afterEach(() => { host.unmount(); vi.resetAllMocks(); });
describe('saved-workflow client owner/version binding', () => {
  it('creates with version zero and uses the returned version for later saves', async () => {
    read(); await Promise.resolve(); let view = read(); expect(await view.save(workflow, 'My workflow')).toBe(true);
    expect(saveWorkflow).toHaveBeenLastCalledWith(owner, workflow, 'My workflow', 0);
    view = read(); vi.mocked(saveWorkflow).mockResolvedValue({ ok: true, value: saved(2) });
    expect(await view.save(workflow, 'Renamed')).toBe(true); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, workflow, 'Renamed', 1);
  });
  it('reopens the exact document and uses its persisted version', async () => {
    expect(await read().open(workflow.workflowId)).toEqual(saved(3));
    expect(await read().save(workflow, 'Updated')).toBe(true); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, workflow, 'Updated', 3);
  });
  it('reports a stale version conflict without claiming the save succeeded', async () => {
    vi.mocked(saveWorkflow).mockResolvedValue({ ok: false, code: 'WORKFLOW_VERSION_CONFLICT' });
    expect(await read().save(workflow, 'Stale')).toBe(false); expect(read().error).toBe('WORKFLOW_VERSION_CONFLICT');
  });
  it('blocks duplicate in-flight saves and ignores completion after an owner change', async () => {
    const pending = deferred<FlowResult<SavedWorkflow>>(); vi.mocked(saveWorkflow).mockReturnValue(pending.promise);
    const view = read(), first = view.save(workflow, 'First'); expect(await view.save(workflow, 'Duplicate')).toBe(false);
    who = other; read(); pending.resolve({ ok: true, value: saved() }); expect(await first).toBe(false);
    expect(saveWorkflow).toHaveBeenCalledOnce(); expect(read().error).toBeNull();
  });
  it('hides previous-owner lists and discards late list/open results', async () => {
    const pending = deferred<Awaited<ReturnType<typeof listWorkflows>>>(); vi.mocked(listWorkflows).mockReturnValueOnce(pending.promise);
    read(); who = other; read(); await Promise.resolve();
    pending.resolve({ ok: true, value: { items: [{ workflowId: 'secret', name: 'Other owner', saved: true, version: 1, updatedAt: '', runCount: 0, lastRunId: null, lastStatus: null, hasEvidence: false }], hasMore: false } });
    await Promise.resolve(); expect(read().list?.items).toEqual([]);
    const opening = deferred<Awaited<ReturnType<typeof openWorkflow>>>(); vi.mocked(openWorkflow).mockReturnValueOnce(opening.promise);
    const result = read().open(workflow.workflowId); who = owner; read(); opening.resolve({ ok: true, value: saved() }); expect(await result).toBeNull();
  });
  it('refuses saves without an owner and rejects a mismatched opened workflow', async () => {
    who = null; expect(await read().save(workflow, 'Anonymous')).toBe(false); expect(saveWorkflow).not.toHaveBeenCalled();
    who = owner; vi.mocked(openWorkflow).mockResolvedValue({ ok: true, value: { ...saved(), workflowId: 'wrong-id' } });
    expect(await read().open(workflow.workflowId)).toBeNull(); expect(read().error).toBe('WORKFLOW_UNAVAILABLE');
  });
});

// V2-QA-013: a list refused for want of a wallet proof is read again when the page regains focus (a proof or account session made elsewhere is
// used at once); an answered list is not re-read on focus.
describe('V2-QA-013 refused list re-check', () => {
  it('reads a WALLET_SESSION_REQUIRED list again on focus, and stops once it answers', async () => {
    vi.stubGlobal('window', new EventTarget());
    try {
      vi.mocked(listWorkflows).mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' } as FlowResult<never>);
      const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); read(); };
      read(); await settle();
      expect(read().error).toBe('WALLET_SESSION_REQUIRED');
      expect(listWorkflows).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('focus')); read(); await settle();
      expect(listWorkflows).toHaveBeenCalledTimes(2);
      expect(read().error).toBeNull();
      window.dispatchEvent(new Event('focus')); read(); await settle();
      expect(listWorkflows).toHaveBeenCalledTimes(2);
    } finally { host.unmount(); vi.unstubAllGlobals(); }
  });
  it('BUILD-FLOFI-PRODUCT-FIX-008 (P06): keeps a plan once, never over the person\'s own saved version, and updates only an unfinished one they left', async () => {
    const changed = { ...workflow, revision: workflow.revision + 1 } as typeof workflow;
    vi.mocked(openWorkflow).mockResolvedValue({ ok: false, code: 'WORKFLOW_NOT_FOUND' });
    expect(await read().keep(workflow, 'Your Workflow', false)).toBe(true); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, workflow, 'Your Workflow', 0);
    vi.mocked(saveWorkflow).mockClear(); vi.mocked(openWorkflow).mockResolvedValue({ ok: true, value: saved(3) });
    expect(await read().keep(workflow, 'Your Workflow', true)).toBe(true); expect(await read().keep(changed, 'Your Workflow', false)).toBe(true); expect(saveWorkflow).not.toHaveBeenCalled();
    vi.mocked(saveWorkflow).mockResolvedValue({ ok: true, value: saved(4) });
    expect(await read().keep(changed, 'Your Workflow', true)).toBe(true); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, changed, 'My workflow', 3);
    // The version it returned is the one the next explicit save uses.
    await read().save(changed, 'Mine'); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, changed, 'Mine', 4);
    // Without a saved plan the server can answer with what one run executed (no version): the whole plan is still saved.
    vi.mocked(openWorkflow).mockResolvedValue({ ok: true, value: { ...saved(1), version: null } as never });
    expect(await read().keep(changed, 'Whole plan', false)).toBe(true); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, changed, 'Whole plan', 0);
    vi.mocked(openWorkflow).mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); expect(await read().keep(workflow, 'x', true)).toBe(false);
  });
});

// BUILD-FLOFI-AI-ORCHESTRATION-001: the same plans, written for the chat: each says what became of it.
describe('a plan written for the chat', () => {
  const missing = { ok: false as const, code: 'WORKFLOW_NOT_FOUND' }, id = workflow.workflowId;
  it('is saved from what is stored now, and left alone when it is already exactly that', async () => {
    vi.mocked(openWorkflow).mockResolvedValueOnce(missing); expect(await read().store(workflow, 'Mine')).toEqual({ ok: true, id, name: 'My workflow' }); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, workflow, 'Mine', 0);
    // Stored at 3 under another name: only the name changes. Stored exactly so: an automation bound to it is not disturbed.
    await read().store(workflow, 'Mine'); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, workflow, 'Mine', 3); vi.mocked(saveWorkflow).mockClear(); expect(await read().store(workflow, 'My workflow')).toEqual({ ok: true, id, name: 'My workflow' }); expect(saveWorkflow).not.toHaveBeenCalled();
  });
  it('is renamed without its content, and only while it is saved', async () => {
    await read().rename(id, 'Friday'); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, workflow, 'Friday', 3); vi.mocked(openWorkflow).mockResolvedValueOnce(missing); expect(await read().rename(id, 'Friday')).toEqual({ ok: false, code: 'WORKFLOW_NOT_FOUND' });
    // A run's own record is no saved plan.
    vi.mocked(openWorkflow).mockResolvedValueOnce({ ok: true, value: { ...saved(), version: null } }); expect(await read().rename(id, 'Friday')).toEqual({ ok: false, code: 'WORKFLOW_NOT_FOUND' }); expect(saveWorkflow).toHaveBeenCalledOnce();
  });
  it('is copied once under the identity it was given, however often it is asked', async () => {
    const copy = { ...saved(1), workflowId: 'workflow-copy', name: 'Copy', workflow: { ...workflow, workflowId: 'workflow-copy' } }; vi.mocked(openWorkflow).mockResolvedValueOnce(missing); vi.mocked(saveWorkflow).mockResolvedValueOnce({ ok: true, value: copy });
    expect(await read().copy(id, 'Copy', 'workflow-copy')).toEqual({ ok: true, id: 'workflow-copy', name: 'Copy' }); expect(openWorkflow).toHaveBeenLastCalledWith(owner, id); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, copy.workflow, 'Copy', 0);
    vi.mocked(openWorkflow).mockResolvedValueOnce({ ok: true, value: copy }); expect(await read().copy(id, 'Copy', 'workflow-copy')).toEqual({ ok: true, id: 'workflow-copy', name: 'Copy' }); expect(saveWorkflow).toHaveBeenCalledOnce();
    vi.mocked(openWorkflow).mockResolvedValueOnce(missing); vi.mocked(saveWorkflow).mockResolvedValueOnce({ ok: true, value: copy }); expect(await read().copy(workflow, 'Copy', 'workflow-copy')).toMatchObject({ ok: true }); expect(saveWorkflow).toHaveBeenLastCalledWith(owner, copy.workflow, 'Copy', 0);
  });
  it('that is refused, or whose answer never came, is never said to be saved', async () => {
    vi.mocked(saveWorkflow).mockResolvedValueOnce({ ok: false, code: 'WORKFLOW_VERSION_CONFLICT' }); expect(await read().rename(id, 'Friday')).toEqual({ ok: false, code: 'WORKFLOW_VERSION_CONFLICT' }); vi.mocked(saveWorkflow).mockRejectedValueOnce(Error('network')); expect(await read().rename(id, 'Friday')).toEqual({ ok: false, code: 'WORKFLOW_UNAVAILABLE' });
    vi.mocked(openWorkflow).mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); expect(await read().store(workflow, 'Mine')).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); who = null; expect(await read().store(workflow, 'Mine')).toEqual({ ok: false, code: 'WALLET_REQUIRED' });
  });
});

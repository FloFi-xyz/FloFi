// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { changeSavedWorkflowHistory, listWorkflows, openWorkflow, saveWorkflow } from '../app/workflow-action';
import type { HistoryDisposition } from '@defi-workflow-engine/cloud-runtime';
import { savedWorkflowHash, workflowOwner, type WorkflowDocument, type WorkflowList, type WorkflowOwner } from '../domain/saved-workflow';

export function useSavedWorkflows(owner: WorkflowOwner | null) {
  const ownerKey = owner ? `${owner.namespace}:${owner.address}` : null;
  const latestOwner = useRef(ownerKey); latestOwner.current = ownerKey;
  const [loaded, setLoaded] = useState<{ owner: string; list: WorkflowList } | null>(null);
  const [version, setVersion] = useState<{ owner: string; workflowId: string; value: number } | null>(null);
  const [error, setError] = useState<{ owner: string | null; code: string } | null>(null);
  const [busy, setBusy] = useState(false), busyRef = useRef(false);
  const [serial, setSerial] = useState(0);
  const [pendingList, setPendingList] = useState<{ owner: string; serial: number } | null>(null);
  const refresh = useCallback(() => setSerial(n => n + 1), []);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ account?: string; id?: string }>).detail;
      if (!owner || detail?.account !== owner.address) return;
      setVersion(current => current?.workflowId === detail.id ? null : current); refresh();
    };
    window.addEventListener('flofi:history-changed', changed);
    return () => window.removeEventListener('flofi:history-changed', changed);
  }, [ownerKey, refresh]);
  useEffect(() => {
    if (!ownerKey) return;
    const scopedOwner = workflowOwner(ownerKey);
    if (!scopedOwner) return;
    let active = true;
    setPendingList({ owner: ownerKey, serial });
    listWorkflows(scopedOwner).then(result => {
      if (!active || latestOwner.current !== ownerKey) return;
      if (result.ok) { setLoaded({ owner: ownerKey, list: result.value }); setError(null); }
      else setError({ owner: ownerKey, code: result.code });
    }, () => { if (active && latestOwner.current === ownerKey) setError({ owner: ownerKey, code: 'WORKFLOW_UNAVAILABLE' }); }).finally(() => { if (active && latestOwner.current === ownerKey) setPendingList(null); });
    return () => { active = false; };
  }, [ownerKey, serial]);
  // V2-QA-013: a list refused for want of a wallet proof is read again when the page regains focus: a session proven or renewed in another tab, or
  // a FloFi account signed in meanwhile that holds this wallet, is then used at once (the server decides again; nothing is signed here).
  const refused = Boolean(ownerKey && error?.owner === ownerKey && error.code === 'WALLET_SESSION_REQUIRED');
  useEffect(() => {
    if (!refused || typeof window === 'undefined') return;
    const focused = () => refresh();
    window.addEventListener('focus', focused);
    return () => window.removeEventListener('focus', focused);
  }, [refused, refresh]);
  /** `refused`: told the server's refusal code (BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: WALLET_SESSION_REQUIRED asks for a wallet proof only then). */
  async function save(workflow: SemanticWorkflow, name: string, refused?: (code: string) => void) {
    if (!owner || !ownerKey || busyRef.current) return false;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      const expected = version?.owner === ownerKey && version.workflowId === workflow.workflowId ? version.value :
        loaded?.owner === ownerKey ? loaded.list.items.find(item => item.workflowId === workflow.workflowId)?.version ?? 0 : 0;
      const hash = savedWorkflowHash(workflow);
      const result = await saveWorkflow(owner, workflow, name, expected);
      if (latestOwner.current !== ownerKey) return false;
      if (!result.ok) { setError({ owner: ownerKey, code: result.code }); refused?.(result.code); return false; }
      if (savedWorkflowHash(result.value.workflow) !== hash || result.value.workflowId !== workflow.workflowId) throw Error('WORKFLOW_RESPONSE_INVALID');
      setVersion({ owner: ownerKey, workflowId: workflow.workflowId, value: result.value.version }); refresh(); return true;
    } catch { if (latestOwner.current === ownerKey) setError({ owner: ownerKey, code: 'WORKFLOW_UNAVAILABLE' }); return false; }
    finally { busyRef.current = false; setBusy(false); }
  }
  /**
   * P06: keeps the plan of a workflow that already ran when the chat moves on to another one, so it can be opened again from Saved plans and, where the
   * run names its workflow, from Execution history (a run's record alone does not hold its plan). Quiet: no notice and no wallet proof is asked; answers whether the server kept it.
   */
  async function keep(workflow: SemanticWorkflow, name: string, replace: boolean): Promise<boolean> {
    if (!owner || !ownerKey) return false;
    const held = await openWorkflow(owner, workflow.workflowId).catch(() => null);
    if (!held || !held.ok && held.code !== 'WORKFLOW_NOT_FOUND') return false;
    // A run's own record can answer without a saved plan (`version` null): it holds only what that run executed, never the whole plan.
    const stored = held.ok && held.value.version !== null ? held.value : null;
    // Already there: exactly this plan, or the person's own saved version of it, which only an unfinished workflow they chose to leave updates. Saving an
    // unchanged plan again would count as a change to the automations bound to it.
    if (stored && (!replace || savedWorkflowHash(stored.workflow) === savedWorkflowHash(workflow))) return true;
    const result = await saveWorkflow(owner, workflow, stored?.name ?? name, stored?.version ?? 0).catch(() => null);
    if (!result?.ok) return false;
    if (latestOwner.current === ownerKey) { setVersion({ owner: ownerKey, workflowId: workflow.workflowId, value: result.value.version }); refresh(); }
    return true;
  }
  async function open(id: string): Promise<WorkflowDocument | null> {
    if (!owner || !ownerKey || busyRef.current) return null;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      const result = await openWorkflow(owner, id);
      if (latestOwner.current !== ownerKey) return null;
      if (!result.ok) { setError({ owner: ownerKey, code: result.code }); return null; }
      if (result.value.workflowId !== id || result.value.workflow.workflowId !== id) throw Error('WORKFLOW_RESPONSE_INVALID');
      setVersion({ owner: ownerKey, workflowId: id, value: result.value.version ?? 0 }); return result.value;
    } catch { if (latestOwner.current === ownerKey) setError({ owner: ownerKey, code: 'WORKFLOW_UNAVAILABLE' }); return null; }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function changeHistory(id: string, action: 'DELETE' | 'ARCHIVE'): Promise<HistoryDisposition> {
    if (!owner || !ownerKey || busyRef.current) return { ok: false, code: 'HISTORY_INVALID' };
    busyRef.current = true; setBusy(true);
    try {
      const result = await changeSavedWorkflowHistory(owner, id, action);
      if (latestOwner.current !== ownerKey) return result;
      if (result.ok) {
        setVersion(current => current?.workflowId === id ? null : current);
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('flofi:history-changed', { detail: { account: owner.address, id } })); refresh();
      }
      return result;
    } finally { busyRef.current = false; setBusy(false); }
  }
  return { list: loaded?.owner === ownerKey ? loaded.list : null, error: error?.owner === ownerKey ? error.code : null, loading: Boolean(ownerKey && (pendingList?.owner === ownerKey || loaded?.owner !== ownerKey && error?.owner !== ownerKey)), busy, save, keep, open, refresh, changeHistory };
}

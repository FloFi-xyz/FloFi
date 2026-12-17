// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P0 hotfix (execution continuity, production 2026-11-12): the Editor's workflow (the Canvas) and its identity survive a reload, a full-page
 * navigation (to /approve and back) and the end of a run. Before this, every page load minted a new workflow id on the server and the Canvas
 * started empty, so a finished Swap → Bridge left "0 steps" in the Editor and the sequence's step pointers (keyed by workflow id) were lost.
 *
 * Only this browser keeps it (localStorage, every access wrapped): the canonical workflow the owner authored, never a Review, a quote, an
 * authorization or an execution record. A restored Canvas is an authored draft like any other: simulation, Review, the owner's wallet signature
 * and every runtime's own gates still apply, and completed steps count again only once their runtimes' durable records prove them
 * (`sequence-restore.ts`). Only the owner's explicit "Create new workflow" replaces it (with a fresh, empty workflow of a new identity).
 */
import { validateSavedWorkflow } from './saved-workflow';
import type { Workflow } from './initial-workflow';
import { validBasis, type DependencyBases } from './dependency-consistency';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { CANVAS_SETUP_DRAFT_LIMIT, validSetupDraft, type CanvasSetupDraft } from './canvas-action-setup';

export const EDITOR_WORKFLOW_STORAGE_KEY = 'flofi:editor-workflow:v1';
const FORMAT = 'flofi.editor-workflow.v1';
/** This hint only keeps Chat out of the first paint while the store validates and restores the draft. */
export const EDITOR_RESTORE_BOOTSTRAP = `try{const raw=localStorage.getItem('${EDITOR_WORKFLOW_STORAGE_KEY}');if(raw&&raw.length<=263000){const draft=JSON.parse(raw);if(draft?.format==='${FORMAT}'&&Array.isArray(draft.workflow?.nodes)&&draft.workflow.nodes.length)document.documentElement.dataset.editorRestoring='true'}}catch{}`;
const WORKFLOW_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
type ReadStorage = Pick<Storage, 'getItem'> | null;
type WriteStorage = Pick<Storage, 'setItem'> | null;

/**
 * What this browser remembers of the Editor: its workflow identity, and its workflow once it has an action (null: the empty draft).
 * BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F): `fresh` marks a workflow the owner explicitly created with New workflow — empty or, after
 * authoring, with its actions (workflow review F1). After a reload it keeps that identity and stays a new workflow: a run of another workflow
 * recovered from this browser is NOT brought back onto it (it stays in the Dashboard and History, and keeps being observed); its own runs (same
 * identity) still attach. Only the visit's own untouched initial draft may still receive a recovered run, as before.
 */
export type PersistedEditor = { readonly workflowId: string; readonly workflow: SemanticWorkflow | null; readonly fresh?: true;
  /** The Editor's dependency record (which earlier step each dependent amount was set against), only for exactly this workflow identity and revision. */
  readonly dependencyBases?: DependencyBases;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-004 (P04): the draft cards the chat left on the Canvas (steps whose amount the owner has not set yet), in order. Card
   * fields only, each validated on read; they are authoring like the Canvas itself and carry no Review, quote or authority.
   */
  readonly drafts?: readonly CanvasSetupDraft[] };

/** The browser's storage, or null where it is blocked (private modes, sandboxed frames). */
export function editorStorage(tabOnly = false): (Pick<Storage, 'getItem' | 'setItem'>) | null {
  try { return tabOnly ? window.sessionStorage : window.localStorage; } catch { return null; }
}
/** Only the product Editor (/app and its sections) keeps its Canvas; /approve, embedded signing and the engineering page never read or write it. */
export function editorPersistencePath(pathname: string | null | undefined): boolean {
  return pathname === '/app' || Boolean(pathname?.startsWith('/app/'));
}
/**
 * The persisted Editor, validated as a saved workflow (the same schema, size and network checks as a reopened saved workflow); null when
 * nothing usable is stored. A stored workflow whose identity disagrees with its record is refused rather than guessed.
 */
export function readPersistedEditor(storage: ReadStorage, thread?: string): PersistedEditor | null {
  if (!storage) return null;
  let value: unknown;
  try { value = JSON.parse(storage.getItem(EDITOR_WORKFLOW_STORAGE_KEY) ?? 'null'); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as { thread?: unknown; format?: unknown; workflowId?: unknown; workflow?: unknown; fresh?: unknown; dependencyBases?: unknown; drafts?: unknown };
  if (record.thread !== thread || record.format !== FORMAT || typeof record.workflowId !== 'string' || !WORKFLOW_ID.test(record.workflowId)) return null;
  // The empty draft is remembered as "nothing to restore": its identity is the visit's own (a run recovered from this browser may still be
  // brought back onto that untouched Canvas, exactly as before).
  const stored = storedDrafts(record.drafts), fresh = { ...record.fresh === true ? { fresh: true as const } : {}, ...stored ? { drafts: stored } : {} };
  if (record.workflow === null || record.workflow === undefined) return { workflowId: record.workflowId, workflow: null, ...fresh };
  try {
    const workflow = validateSavedWorkflow(record.workflow);
    if (workflow.workflowId !== record.workflowId) return null;
    const bases = storedBases(record.dependencyBases, workflow);
    return { workflowId: record.workflowId, workflow, ...fresh, ...bases ? { dependencyBases: bases } : {} };
  } catch { return null; }
}
/** The stored draft cards, only when every one of them is a card the Canvas can hold today (one unreadable card drops them all: never a partial plan). */
function storedDrafts(value: unknown): readonly CanvasSetupDraft[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > CANVAS_SETUP_DRAFT_LIMIT) return undefined;
  const drafts = value.map(validSetupDraft);
  return drafts.every((draft): draft is CanvasSetupDraft => draft !== null) ? Object.freeze(drafts) : undefined;
}
/** The stored dependency record, only when it names exactly this workflow's identity and revision and each entry is one of this workflow's steps. */
function storedBases(value: unknown, workflow: Workflow): DependencyBases | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as { workflowId?: unknown; revision?: unknown; bases?: unknown };
  if (record.workflowId !== workflow.workflowId || record.revision !== workflow.revision || !record.bases || typeof record.bases !== 'object' || Array.isArray(record.bases)) return undefined;
  const out: Record<string, string> = {};
  for (const [nodeId, basis] of Object.entries(record.bases)) if (workflow.nodes.some(node => node.nodeId === nodeId) && validBasis(basis)) out[nodeId] = basis;
  return Object.keys(out).length ? Object.freeze(out) : undefined;
}
/** Remembers the Editor's current workflow (its identity alone while it has no action). Storage is optional: a failure changes nothing. */
export function persistEditor(storage: WriteStorage, workflow: Workflow, fresh = false, dependencyBases?: DependencyBases, thread?: string, drafts: readonly CanvasSetupDraft[] = []): void {
  if (!storage || !WORKFLOW_ID.test(workflow.workflowId)) return;
  const actionable = workflow.nodes.some(node => !node.actionType.startsWith('mock-'));
  try { storage.setItem(EDITOR_WORKFLOW_STORAGE_KEY, JSON.stringify({ format: FORMAT, thread, workflowId: workflow.workflowId, workflow: actionable ? workflow : null, ...fresh ? { fresh: true } : {}, ...drafts.length ? { drafts } : {},
      ...actionable && dependencyBases && Object.keys(dependencyBases).length ? { dependencyBases: { workflowId: workflow.workflowId, revision: workflow.revision, bases: dependencyBases } } : {} })); }
  catch { /* storage is optional (quota, private mode); the Canvas stays as it is this visit */ }
}

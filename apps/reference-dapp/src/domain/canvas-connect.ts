// SPDX-License-Identifier: AGPL-3.0-only
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { Command } from './commands';
import { editorReducer, type EditorState } from './editor';

/**
 * BUILD-FIX-UX-001: one Canvas connection attempt. The pointer gesture only names two steps; whether they may be linked is decided by the
 * existing CONNECT command alone (output → input, no cycles, one input per step, the workflow's own edge rules). A connection the Canvas
 * shows is therefore always a persisted workflow edge.
 */
export const CONNECTION_REASONS: Readonly<Record<string, string>> = Object.freeze({
  CYCLIC_CONNECTION: 'This connection would create a loop.', INPUT_ALREADY_CONNECTED: 'This step already has an input.',
  SWAP_EDGE_UNSUPPORTED: 'Swap connections are not available in this workflow.', ISOLATED_ACTION_EDGE_UNSUPPORTED: 'This step cannot be connected in this workflow.',
  INVALID_CONNECTION: 'Choose two different steps to connect.',
});
/** P07 (KAN-18): two different cards were named, and one is not a step of the workflow yet: what is missing is on that card, never the choice of steps. */
export const DRAFT_STEP_NOT_READY = 'This step is still a draft. Finish its settings on the card, then connect it.';
export const EARLIER_DRAFT_FIRST = 'Set the amounts of the steps before this one first.';
export const DRAFT_ADDED_AFTER = 'The new step was added after the last step, so it cannot come before a step that already exists.';
export type ConnectionCheck = { readonly ok: true; readonly command: Command } | { readonly ok: false; readonly message: string };

export function checkConnection(state: EditorState, context: ReviewContext, from: string, to: string): ConnectionCheck {
  if (from === to) return { ok: false, message: CONNECTION_REASONS.INVALID_CONNECTION! };
  if ([from, to].some(id => !state.workflow.nodes.some(node => node.nodeId === id))) return { ok: false, message: DRAFT_STEP_NOT_READY };
  const command: Command = { type: 'CONNECT', from, to, source: 'CANVAS', baseRevision: state.workflow.revision };
  const preview = editorReducer(state, command, context);
  return preview.error ? { ok: false, message: CONNECTION_REASONS[preview.error] ?? 'These steps cannot be connected.' } : { ok: true, command };
}

/**
 * A connection the person drew to or from a card that was still a draft, once that card's step (`added`) exists. Adding it links it after the last step: that link is
 * the one drawn when it is the same, and is never drawn twice. Anything else is decided by the same CONNECT rules, against the workflow as it now stands.
 */
export function settleDraftConnection(state: EditorState, context: ReviewContext, drawn: { readonly draft: string; readonly from: string; readonly to: string }, added: string): ConnectionCheck | null {
  const from = drawn.from === drawn.draft ? added : drawn.from, to = drawn.to === drawn.draft ? added : drawn.to;
  if (state.workflow.nodes.find(node => node.nodeId === to)?.dependencies.includes(from)) return null;
  const checked = checkConnection(state, context, from, to);
  return !checked.ok && from === added && checked.message === CONNECTION_REASONS.CYCLIC_CONNECTION ? { ok: false, message: DRAFT_ADDED_AFTER } : checked;
}

/**
 * The two steps an ended drag names: from a step's output to the step it was released on (its input handle, or anywhere on its card), or —
 * a drag started at an input — from the released step to the starting one. Null when released on the empty canvas or on the starting step.
 */
export function connectionEnd(start: { readonly nodeId: string; readonly type: 'source' | 'target' }, releasedOn: string | null): { readonly from: string; readonly to: string } | null {
  if (!releasedOn || releasedOn === start.nodeId) return null;
  return start.type === 'source' ? { from: start.nodeId, to: releasedOn } : { from: releasedOn, to: start.nodeId };
}

/** The connection hit area grows as the Canvas zooms out (it is drawn inside the zoomed viewport), up to twice its size. */
export function handleHitScale(zoom: number): number {
  return Number.isFinite(zoom) && zoom > 0 ? Math.min(2, Math.max(1, 1 / zoom)) : 1;
}

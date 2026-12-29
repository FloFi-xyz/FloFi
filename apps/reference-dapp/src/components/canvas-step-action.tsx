// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P04): the one action of the step being executed, as a round button under its card on Execute's Canvas.
 * Presentation only: it draws the existing lifecycle action (`CanvasLifecycleAction`) or whole-workflow run action (`EditorWorkflowRunCardAction`),
 * with their handlers, locks and click-time checks. It never decides that a step may be signed.
 */
import { createContext, useContext, useRef, type ComponentProps, type ReactNode } from 'react';
import { Icon, paths } from '../appv2/icons';
import type { CanvasAction } from '../domain/canvas-lifecycle';
import { useLocale } from '../i18n/locale';

/**
 * The V2 graph and chat rows host the same step control. Other surfaces keep their original placement.
 */
export const CanvasHostsActionContext = createContext(false);
export const useCanvasHostsAction = (): boolean => useContext(CanvasHostsActionContext);
/** Draws `onCanvas` where the Canvas holds the action, else `children` (the same action in its earlier place). */
export function UnlessCanvasHosts({ hosted, onCanvas = null, children }: { hosted: boolean; onCanvas?: ReactNode; children: ReactNode }) {
  return <>{useCanvasHostsAction() && hosted ? onCanvas : children}</>;
}

/** The card that holds the action, and the action. The Canvas passes it to its cards without touching their data. */
export type CanvasStepAction = { readonly nodeId: string; readonly reviewFirst?: boolean; readonly control: ReactNode };
export const ConversationWalletContext = createContext<ReactNode>(null);
export const ChatExecutionContext = createContext<((action: CanvasStepAction | null) => ReactNode) | null>(null);
export const WorkflowControlContext = createContext<CanvasStepAction | null>(null);
export function WorkflowControl({ id }: { id: string }) {
  const action = useContext(WorkflowControlContext);
  return action && action.nodeId === id ? <div className="canvas-step-action workflow-control nodrag nopan" data-step-action="">{action.control}</div> : null;
}

/** Preserve native disabled, draft mousedown and click handling on both surfaces. */
export function WorkflowButton({ children, forward, quiet, ...props }: ComponentProps<'button'> & { forward?: boolean; quiet?: boolean }) {
  const action = useContext(WorkflowControlContext);
  if (!action) return <button {...props}>{props['aria-busy'] && <span className="canvas-cta-spinner" aria-hidden="true"/>}{children}</button>;
  const busy = props['aria-busy'];
  // The action's own words (Simulate workflow, Refresh & review, Continue to liquidity…), already in the owner's language.
  const name = String(children);
  return <button {...props} className="canvas-step-button" data-look={busy ? 'busy' : props.disabled || quiet ? 'idle' : 'act'}
    title={name} aria-label={name}>{busy ? <span className="canvas-cta-spinner" aria-hidden="true"/> :
      <Icon>{forward ? <path d="M4 12h16m-7-7 7 7-7 7"/> : paths.flask}</Icon>}</button>;
}

export const CompactRunContext = createContext(false);
export const StepReviewContext = createContext<ReactNode>(null);
export const CanvasStepActionContext = createContext<CanvasStepAction | null>(null);

/** `act`: the owner can act now (the only one that pulses); `busy`: a request is open or being checked; `follow`: a sent request is followed, and can be read again. */
export type StepButtonLook = 'act' | 'busy' | 'follow';
/** How the lifecycle action looks under its card; null when the step has nothing to do or to wait for (its panel then says why). */
export function stepButtonLook(action: CanvasAction, run: { readonly state: string; readonly restored?: boolean } | null | undefined): StepButtonLook | null {
  if (action.processing || action.kind === 'status' && action.label === 'Checking…') return 'busy';
  if (action.disabled || action.kind === 'status') return null;
  // A request already sent is read, never sent again: nothing asks for the owner while it is still settling normally.
  return action.kind === 'recover' && (action.optional || run?.state === 'active' && !run.restored) ? 'follow' : 'act';
}

export function CanvasStepButton({ name, look, signs, kind, onClick }: { name: string; look: StepButtonLook; /** The press leads to the wallet; otherwise it only reads or simulates. */ signs: boolean;
  /** The lifecycle action it stands for (`data-lifecycle-action`). */ kind: string; onClick: () => void }) {
  const { t } = useLocale();
  const busy = look === 'busy';
  const review = useContext(StepReviewContext);
  const dialog = useRef<HTMLDialogElement>(null);
  const needsReview = Boolean(review && signs && look === 'act');
  const label = t(name);
  return <><button type="button" className="canvas-step-button" data-look={look} data-lifecycle-action={busy ? 'processing' : kind} aria-label={t(name)} title={t(name)} disabled={busy} aria-busy={busy || undefined} aria-haspopup={needsReview ? 'dialog' : undefined} onClick={needsReview ? () => dialog.current?.showModal() : onClick}>
    {look === 'act' ? <Icon size={18}>{signs ? paths.wallet : paths.refresh}</Icon> : <span className="canvas-cta-spinner" aria-hidden="true"/>}
  </button>
    {needsReview && <dialog ref={dialog} className="step-review" aria-label={t('Review')} onKeyDown={event => event.stopPropagation()}>
      <button type="button" className="step-review-close" aria-label={t('Close')} title={t('Close')} onClick={() => dialog.current?.close()}><Icon>{paths.close}</Icon></button>
      {review}
      <button type="button" className="primary" data-confirm-step={kind} onClick={() => { if (dialog.current?.open) { dialog.current.close(); onClick(); } }}>{label}</button>
    </dialog>}
  </>;
}

// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useState } from 'react';
import { projectCanvasAction, type CanvasAction } from '../domain/canvas-lifecycle';
import type { ExecutionControls, ExecutionControlsState } from '../state/execution-controls';
import { useLocale } from '../i18n/locale';
import { WalletPendingNotice } from './wallet-pending-notice';
import { usesFloFiWallet } from '../wallet/flofi-wallet-channel';
import { floFiPrivyWalletIssue, useFloFiPrivy } from '../accounts/privy-context';
import { FloFiWalletLockHint } from './flofi-wallet-continue';
import { floFiWalletMessage } from '../wallet/flofi-signing';
import { WorkflowButton, CanvasStepButton, stepButtonLook } from './canvas-step-action';

/**
 * P03: pressing Simulate leaves the typed field alone. Leaving it applies the card by itself, which would redraw this control between the press and the
 * release and lose the click; the click applies the same draft.
 */
export const keepField = (event: { preventDefault(): void }) => event.preventDefault();
export function CanvasLifecycleAction(props: ExecutionControlsState & {
  controls: ExecutionControls; simulate?: () => void | Promise<void>; simulationDisabled?: boolean;
  simulationReason?: string | null;
  /**
   * BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: the surface already shows `simulationReason` as its status (the /approve signing surface), so
   * it is not repeated under the button (one message per reason); the disabled button keeps it as its description.
   */
  reasonShown?: boolean;
  /** BUILD-FLOFI-CHAT-E2E-FIX-002: which step of a sequence this control serves (a result never stands for the whole workflow). */
  sequenceNote?: string | null;
  onExecute?: () => void; workflowName?: string;
  /**
   * BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, C1/C2): the Editor's Execute stage words the same actions as "Execute workflow" (a Review to accept)
   * and "Refresh review" (an expired or invalidated one). Wording only: the projected action, its gates, `disabled` and its handler are unchanged.
   */
  labelFor?: ((action: CanvasAction) => string) | undefined;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-006 (P03): the card being edited has a complete, valid draft. Simulate applies it first and simulates the workflow that
   * contains it, so what the workflow without it says (possibly nothing yet) does not close the action. It also replaces the closed authorization of a
   * Review made before the draft (that Review is not of what is on screen) and the result of a completed run. A run in progress keeps its own action.
   */
  draft?: (() => void) | undefined;
  /** P03: Simulate was pressed on a typed draft and its simulation starts as soon as it can (the network is still being checked): the press shows. */
  starting?: boolean | undefined;
  /** BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P04): drawn as the round button under the step's card. The same action, checks and handlers. */
  card?: boolean;
}) {
  const { t, language } = useLocale();
  const c = props.controls, action = projectCanvasAction(c.current, c);
  // A completed run is this workflow's result until something new is drafted on it. A run still being followed keeps its own action.
  const completed = action.kind === 'status' && !action.processing && props.progress?.state === 'complete';
  const draft = action.kind === 'simulate' || (action.kind === 'approve' || action.kind === 'execute') && action.disabled || completed ? props.draft : undefined, kind = draft ? 'simulate' : action.kind;
  // The first card of an empty Canvas has never been simulated, whatever this visit simulated before it.
  const first = draft && (action.kind !== 'simulate' || props.workflow.nodes.every(node => node.actionType.startsWith('mock-')));
  const processing = action.processing || Boolean(props.starting) && action.kind === 'simulate';
  const label = props.starting && action.kind === 'simulate' ? 'Simulating workflow…' : first ? 'Simulate workflow' : props.labelFor ? props.labelFor(action) : action.label;
  const disabled = draft ? false : action.disabled || action.kind === 'simulate' && (!props.simulate || props.simulationDisabled) || action.kind === 'execute' && !c.view.canExecute;
  // Why the last Authorize stopped before any wallet request because the person's FloFi wallet (Privy) was not ready in this page.
  const [floFiIssue, setFloFiIssue] = useState<string | null>(null), privy = useFloFiPrivy();
  const account = props.wallet.account, ecosystem = typeof account === 'string' && /^0x/i.test(account) ? 'evm' as const : 'solana' as const;
  const privyCanSign = typeof account === 'string' && Boolean(privy?.canSign(ecosystem, account));
  useEffect(() => { if (privyCanSign) setFloFiIssue(null); }, [privyCanSign]);
  function act() {
    if (draft) { draft(); return; }
    // Re-project at the click boundary; background tabs cannot preserve expired authority.
    const next = projectCanvasAction(c.current, c);
    if (next.disabled || next.kind !== action.kind) return;
    // BUILD-FLOFI-PRIVY-UX-001: when the person's FloFi wallet (Privy) will sign, Authorize starts only once Privy can sign with it here,
    // so a short-lived Review is never accepted for a wallet that cannot show it; until then nothing is accepted or requested.
    if ((next.kind === 'approve' || next.kind === 'execute' || next.kind === 'continue') && usesFloFiWallet(props.wallet.account)) {
      if (!privyCanSign) { setFloFiIssue(floFiPrivyWalletIssue(privy, ecosystem, account ?? '')); return; }
      setFloFiIssue(null);
    }
    if (next.kind === 'simulate' && !props.simulationDisabled) void props.simulate?.();
    // BUILD-SOLANA-TRANSFER-UX-001: Authorize in wallet = accept this Review, then the first wallet request (one owner action).
    if (next.kind === 'approve' || next.kind === 'execute') c.authorize(props.onExecute);
    if (next.kind === 'continue') { c.request(true); props.onExecute?.(); }
    if (next.kind === 'recover') c.checkStatus();
  }
  if (props.card) {
    const look = props.starting && kind === 'simulate' ? 'busy' as const : draft ? 'act' as const : disabled && !processing && action.kind !== 'status' ? null : stepButtonLook(action, props.progress);
    if (!look) return null;
    const signs = kind === 'approve' || kind === 'execute' || kind === 'continue';
    // The request the press opens first: a token approval the Review bound comes before the operation itself, and is named as what it is.
    const next = props.progress?.steps.flatMap(step => step.operations).find(operation => operation.wallet && operation.state !== 'confirmed');
    const name = (kind === 'approve' || kind === 'execute') && look === 'act' ? next?.approval ? 'Approve token use' : 'Sign and execute' : label;
    return <>
      <CanvasStepButton name={name} look={look} signs={signs} kind={kind} onClick={act}/>
      {floFiIssue && signs && <div className="canvas-step-issue">{floFiIssue === 'FLOFI_WALLET_SIGN_IN_REQUIRED' ? <FloFiWalletLockHint account={props.wallet.account} issue={floFiIssue}/>
        : <p role="status">{t(floFiWalletMessage(floFiIssue) ?? '')}</p>}</div>}
    </>;
  }
  return <div className="canvas-lifecycle-control">
    {props.sequenceNote && <p className="canvas-sequence-note" role="note">{props.sequenceNote}</p>}
    {/* UX-003: simulating / waiting for the wallet keep the CTA position as a locked, active button; a duplicate request cannot start. */}
    {processing ? <WorkflowButton data-lifecycle-action="processing" type="button" className="primary canvas-cta-processing" disabled aria-busy="true">{t(label)}</WorkflowButton>
      : kind === 'status' ? <span role="status" data-lifecycle-action="status">{t(label)}</span> : <WorkflowButton data-lifecycle-action={kind} forward={kind !== 'simulate'} again={kind === 'simulate' && label === 'Simulate again'} type="button" className={action.optional ? 'secondary' : 'primary'} disabled={disabled}
        title={kind === 'simulate' && disabled && props.simulationReason && !props.reasonShown ? t(props.simulationReason) : undefined}
        aria-description={kind === 'simulate' ? t(disabled && props.simulationReason ? props.simulationReason : 'Check amounts, fees and conditions before continuing.') : undefined} onMouseDown={draft ? keepField : undefined} onClick={act}>{t(label)}</WorkflowButton>}
    {c.live?.steps.some(step => step.operations.some(operation => operation.state === 'wallet')) && <WalletPendingNotice/>}
    {(action.kind === 'approve' || action.kind === 'execute' || action.kind === 'continue') && <FloFiWalletLockHint account={props.wallet.account} issue={floFiIssue}/>}
    {action.kind === 'recover' && c.lastCheckedAt && <p className="muted"><time dateTime={c.lastCheckedAt}>{t('Last checked at {0}',new Date(c.lastCheckedAt).toLocaleTimeString(language === 'PT' ? 'pt-BR' : 'en-US'))}</time></p>}
    {action.kind === 'simulate' && !processing && disabled && props.simulationReason && !props.reasonShown && props.workflow.nodes.some(node => !node.actionType.startsWith('mock-')) &&
      <p role="status">{t(props.simulationReason)}</p>}
  </div>;
}

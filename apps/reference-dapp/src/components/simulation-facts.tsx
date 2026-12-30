// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../i18n/locale';
import type { NetworkFeeFact } from '../domain/simulation-facts';
import { TokenAmountText } from './token-amount-text';
import { ChatEstimateContext } from './canvas-step-action';

/**
 * BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: the details of a value — its minimum, its limits, who may use it, who pays — one press away beside it, never
 * another card and never a step before signing. A light popover of the browser's own top layer (Escape and a press outside close it), so nothing clips it;
 * its content exists only while it is open.
 */
export function ValueDetails({ label, step = null, children }: { label: string; /** Its step, where several steps have one of these. */ step?: number | null; children: ReactNode }) {
  const { t } = useLocale(), name = step === null ? t(label) : `${t(label)} · ${t('Step {0}', String(step))}`;
  const id = useId(), button = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), [open, setOpen] = useState(false);
  const place = () => {
    const at = button.current?.getBoundingClientRect(), box = panel.current;
    if (!at || !box) return;
    const { offsetWidth: width, offsetHeight: height } = box, below = at.bottom + 6;
    box.style.left = `${Math.max(8, Math.min(at.right - width, window.innerWidth - width - 8))}px`;
    box.style.top = `${below + height <= window.innerHeight - 8 ? below : Math.max(8, at.top - height - 6)}px`;
  };
  // It stays beside its value while the page behind it scrolls or turns, and grows with what is expanded inside it.
  useEffect(() => {
    if (!open || !panel.current) return;
    const moved = (event: Event) => { if (!(event.target instanceof Node && panel.current?.contains(event.target))) place(); };
    const grown = new ResizeObserver(place); grown.observe(panel.current);
    window.addEventListener('scroll', moved, true); window.addEventListener('resize', place);
    return () => { grown.disconnect(); window.removeEventListener('scroll', moved, true); window.removeEventListener('resize', place); };
  }, [open]);
  return <span className="value-details">
    <button ref={button} type="button" className="info-hint-button nodrag nopan" popoverTarget={id} aria-label={name} aria-expanded={open}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.1" strokeLinecap="round"/></svg></button>
    <div ref={panel} id={id} popover="auto" className="value-details-panel" role="group" aria-label={name}
      onToggle={event => { const shown = event.newState === 'open'; setOpen(shown); if (shown) requestAnimationFrame(place); }}>{open && children}</div>
  </span>;
}

export type StepFacts = { /** The plan's own step, whose row the chat completes. */ readonly node: string | null; readonly spendLabel: string;
  readonly spend: ReactNode | null; readonly receive: ReactNode | null; /** Its row in the plan does not say it is a receipt (a position's operation). */ readonly alone?: boolean; /** Leaves the wallet; stays in it. */ readonly fromWallet: boolean; readonly stays: boolean;
  readonly details: ReactNode | null };
/** A fee's words, its amounts at six significant digits with the exact one a press away; the line itself says "≈" or "at most". */
const words = (t: (key: string, ...parameters: string[]) => string, text: NetworkFeeFact['text']) => t(text.key).split(/\{(\d)\}/)
  .map((part, index) => index % 2 ? <TokenAmountText key={index} className="numeric" value={text.parameters[Number(part)] ?? ''} rounding="up"/> : part);
/**
 * The one presentation of a valid simulation, for the whole workflow and for a single step. In the conversation the plan's own rows are completed with what
 * each step is expected to deliver, and only the network fee is under them. On the Canvas a small card says what leaves the wallet, what is expected back and
 * the network fee. `children`: what only this action has (a position's own terms) and warnings.
 */
export function SimulationFacts({ steps, fee, feeLabel = null, feeStep = null, feeDetails = null, chatOnly = null, children = null }: { steps: readonly StepFacts[]; fee: NetworkFeeFact | null; /** What the fee covers, when not the whole request. */ feeLabel?: string | null; /** The only step it covers, of a workflow confirmed step by step. */ feeStep?: { readonly current: number; readonly total: number } | null;
  feeDetails?: ReactNode; /** Said under the plan's rows; beside the Canvas it is in the details of the amounts. */ chatOnly?: ReactNode; children?: ReactNode }) {
  const { t } = useLocale(), chat = useContext(ChatEstimateContext);
  const feeRow = <div data-simulation-fact="fee"><dt>{(label => feeStep ? t('{0} · step {1} of {2}', label, String(feeStep.current), String(feeStep.total)) : label)(t(feeLabel ?? (fee?.kind === 'CEILING' ? 'Network fee, at most' : chat && fee?.kind === 'ESTIMATED' ? 'Estimated network fee' : 'Network fee')))}</dt>
    <dd>{fee ? <>{fee.kind === 'ESTIMATED' && '≈ '}{words(t, fee.text)}</> : t('Not available yet')}{feeDetails && <ValueDetails label="Fee details">{feeDetails}</ValueDetails>}</dd></div>;
  if (chat) {
    // Several requests of one card (a Batch Payment's payments) complete its one row once.
    const cards = [...new Set(steps.map(step => step.node))], rows = cards.flatMap((node, at) => {
      const host = node && chat.hosts.get(node), own = steps.filter(step => step.node === node), only = own.length === 1 ? own[0]! : null;
      const receipt = host && only?.receive && ('pair' in host.dataset ? only.receive : only.alone && <>→ {only.receive}</>);
      return host ? [createPortal(<>{receipt && <span className="chat-estimate-value">{receipt}</span>}{own.some(step => step.details) && <ValueDetails label="Amount details" step={cards.length > 1 ? at + 1 : null}>
        {own.map((step, index) => <div key={index}>{step.details}</div>)}</ValueDetails>}</>, host, node)] : [];
    });
    return <>{rows}{chatOnly}{children}<dl className="simulation-facts-rows">{feeRow}</dl></>;
  }
  const spends = steps.filter(step => step.spend && step.fromWallet), receives = steps.filter(step => step.receive && step.stays);
  const details = steps.some(step => step.details) ? <ValueDetails label="Amount details">{steps.map((step, index) => <div key={index}>{step.details}</div>)}</ValueDetails> : null;
  return <><dl className="simulation-facts-rows">
    {spends.map((step, index) => <div key={`spend-${index}`} data-simulation-fact="spend"><dt>{t(step.spendLabel)}</dt><dd>{step.spend}{!receives.length && index === spends.length - 1 && details}</dd></div>)}
    {receives.map((step, index) => <div key={`receive-${index}`} data-simulation-fact="receive"><dt>{t('You receive')}</dt><dd>{step.receive}{index === receives.length - 1 && details}</dd></div>)}
    {feeRow}</dl>{children}</>;
}
/** The one line an expired simulation says; the refresh is the button beside it. */
export function SimulationExpired() {
  const { t } = useLocale();
  return <p className="simulation-expired" role="alert">{t('Simulation expired. Refresh it to continue.')}</p>;
}

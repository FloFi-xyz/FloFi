// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useContext, useEffect, useId, useRef, useState, type InputHTMLAttributes } from 'react';
import { ELEVATED_SLIPPAGE_WARNING_BPS } from '@defi-workflow-engine/workflow-contracts';
import { bpsToPercent, percentToBps, priceDifferenceLabel, slippageRangeMessage } from '../domain/slippage-policy';
import { useLocale } from '../i18n/locale';
import { CompactOptionsContext } from './compact-options';
import { LiveField, SettingsCardContext, type SettingsCard } from '../state/live-field';

/** What a percent that has no whole basis-point value becomes: every slippage validator refuses it (nothing is rounded). */
export const INVALID_PRICE_DIFFERENCE = 'invalid';
/** The exact basis points a typed percent means ("0.5" → "50"), or INVALID_PRICE_DIFFERENCE. */
export const priceDifferenceBps = (percent: string): string => percentToBps(percent) ?? INVALID_PRICE_DIFFERENCE;

/**
 * P0 approved UX (boards 04, 12, 16): a slippage limit is typed as "Max price difference" in percent ("0.5" is 0.5%). The form around it keeps
 * exact basis points: `bps` is its value and `onBpsChange` receives the exact conversion of what was typed, or INVALID_PRICE_DIFFERENCE, so the
 * form's own validation refuses it. What the person typed stays in the field ("0." while typing "0.5"); a new value from outside replaces it.
 */
export function PriceDifferenceInput({ bps, onBpsChange, ...props }: { bps: string; onBpsChange(bps: string): void }
  & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'inputMode'>) {
  const [text, setText] = useState(() => bpsToPercent(bps));
  const sent = useRef(bps);
  useEffect(() => { if (bps !== sent.current) { sent.current = bps; setText(bpsToPercent(bps)); } }, [bps]);
  return <input {...props} type="text" inputMode="decimal" autoComplete="off" spellCheck={false} value={text} onChange={event => {
    const value = event.target.value, next = priceDifferenceBps(value);
    setText(value); sent.current = next; onBpsChange(next);
  }}/>;
}

/**
 * A preset as people read it in their language: "1%", "2.5%" (EN) or "2,5%" (PT), "5%". Presentation only: the value carried is exact basis
 * points (`String(preset)`), never this text.
 */
export const presetLabel = (bps: number, language: string): string => language === 'PT' ? priceDifferenceLabel(bps).replace('.', ',') : priceDifferenceLabel(bps);

/**
 * Apply a concrete value. The workflow always stores the same numeric limit the person sees. Execution UX regression fixes: a preset is the value
 * itself ("1%", "2,5%"/"2.5%", "5%"), never "Manual 1%"; where the form applies at once (`onBpsChange` of the action settings), one click applies it.
 */
export function SlippageChoices({ bps, maximumBps, onBpsChange, autoBps, onRequestAuto, onApplyAuto, autoPending }: {
  bps: string; maximumBps: number; onBpsChange(bps: string): void; autoBps?: number | null;
  onRequestAuto?: () => void; onApplyAuto?: (bps: string) => void; autoPending?: boolean;
}) {
  const { t, language } = useLocale();
  const recommendation = autoBps != null && Number.isSafeInteger(autoBps) && autoBps >= 1 && autoBps <= maximumBps ? autoBps : null;
  return <>
    <div className="row" role="group" aria-label={t('Max price difference options')}>
      {recommendation !== null && <button type="button" onClick={() => (onApplyAuto ?? onBpsChange)(String(recommendation))}>
        {t('Use Auto ({0})', priceDifferenceLabel(recommendation))}</button>}
      {recommendation === null && onRequestAuto && <button type="button" onClick={onRequestAuto} disabled={autoPending}>
        {t(autoPending ? 'Checking route…' : 'Auto slippage')}</button>}
      {[100, 250, 500].filter(preset => preset <= maximumBps).map(preset => <button key={preset} type="button"
        onClick={() => onBpsChange(String(preset))} aria-pressed={Number(bps) === preset}>
        {presetLabel(preset, language)}</button>)}
    </div>
    {Number(bps) > ELEVATED_SLIPPAGE_WARNING_BPS && Number(bps) <= maximumBps && <p className="muted" role="status">
      {t('Above 3%, the price can move substantially against you before the operation stops.')}</p>}
  </>;
}

/** Whether a typed percent is the applied limit ("2,5" and "2.50" are the applied 2.5%, never a second edit). An empty field is no limit. */
const isApplied = (text: string, applied: string | null) => text.trim() === '' ? !applied : priceDifferenceBps(text) === applied;
const usable = (text: string, live: SettingsCard) => { const bps = priceDifferenceBps(text); return bps !== INVALID_PRICE_DIFFERENCE && live.accepts(bps); };
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03): a typed max price difference applies by itself after a pause, and Simulate never runs with the limit before it.
 * An unfinished or refused value ("", "0.") applies nothing, says nothing until Enter or leaving the field, and keeps Simulate held.
 */
export function LivePriceDifference({ live, text, applied, commit, discard }: { live: SettingsCard | null | undefined; text: string; applied: string | null; commit(): void; discard(): void }) {
  if (!live) return null;
  return <LiveField card={live.card} draft={isApplied(text, applied) ? null : text} valid={usable(text, live)} auto={live.auto} open={live.open} commit={() => { commit(); return true; }} discard={discard}/>;
}

/** Why an applied max price difference was refused, in the wording the swap card's settings already use (never a raw code). */
export const appliedSlippageMessage = (code: string, maximumBps: number): string => slippageRangeMessage(code, maximumBps)
  ?? (/LOCK/.test(code) ? 'This step is protected. Unlock it before changing its max price difference.' : 'This max price difference cannot be applied to this step.');

/**
 * PR #254 follow-up: the max price difference of an existing card's own settings (Router bridge, universal bridge, Jupiter swap) applies like the
 * swap card's, without a separate "Review … change": a preset (or Auto) applies its value in one click; a typed value applies after a typing pause
 * (`LivePriceDifference`), on Enter or when focus leaves the max-price-difference controls (moving to a preset does not, the preset applies its own value); Escape discards a typed value
 * that was not applied. `canApplyAuto` may refuse an Auto value whose quote expired (it then asks again). `bps` is the APPLIED limit (the presets show it as pressed). `onCommit` receives exact basis points (or
 * INVALID_PRICE_DIFFERENCE) only when they differ from the applied limit, and applies them as one ordinary edit or returns why it cannot.
 * Nothing here simulates, authorizes, signs or executes.
 */
type AppliedSlippageProps = {
  bps: string; maximumBps: number; onCommit(bps: string): string | null; label: string; inputLabel?: string; maxLength: number;
  autoBps?: number | null; onRequestAuto?: () => void; canApplyAuto?: () => boolean; autoPending?: boolean;
};
export function AppliedSlippageControls(props: AppliedSlippageProps) {
  // APPV2: in V2's compact settings the same commits drive one "Automatic | %" control (`CompactSlippage`); without V2, exactly as before.
  const live = useContext(SettingsCardContext);
  if (!useContext(CompactOptionsContext)) return <ExistingAppliedSlippageControls {...props} live={live}/>;
  const { bps, onCommit, maximumBps, inputLabel, maxLength, autoBps, onRequestAuto, canApplyAuto, autoPending } = props;
  return <CompactSlippage applied={bps} maximumBps={maximumBps} inputLabel={inputLabel} maxLength={maxLength} autoBps={autoBps} onRequestAuto={onRequestAuto}
    canApplyAuto={canApplyAuto} autoPending={autoPending} live={live} commit={text => { const next = priceDifferenceBps(text); return next === bps ? null : onCommit(next); }}/>;
}
function ExistingAppliedSlippageControls({ bps, maximumBps, onCommit, label, inputLabel, maxLength, autoBps, onRequestAuto, canApplyAuto, autoPending, live }: AppliedSlippageProps & { live: SettingsCard | null }) {
  const { t } = useLocale();
  const [text, setText] = useState(() => bpsToPercent(bps));
  const [error, setError] = useState<string | null>(null);
  // The latest draft (a blur can follow a keystroke before the next render) and the applied limit it is compared with.
  const draft = useRef(text), applied = useRef(bps), field = useRef<HTMLInputElement>(null), errorId = useId();
  draft.current = text;
  // A limit applied while it is typed leaves the text as typed ("2.50") until the owner leaves the field.
  useEffect(() => { if (bps !== applied.current) { applied.current = bps; setError(null); if (!isApplied(draft.current, bps)) { draft.current = bpsToPercent(bps); setText(draft.current); } } }, [bps]);
  const discard = () => { draft.current = bpsToPercent(applied.current); setText(draft.current); setError(null); };
  // Escape in the field discards the draft. The settings popover closes on Escape from a document capture listener that stops the event, so this
  // window capture listener (which runs first) resets the draft before the field loses focus: closing never applies what was typed.
  useEffect(() => {
    const view = globalThis.window;
    if (!view) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.target !== field.current) return;
      discard();
    };
    view.addEventListener('keydown', escape, true);
    return () => view.removeEventListener('keydown', escape, true);
  }, []);
  // Compared in exact basis points: "2,5" and "2.5" are the applied 2.5%, never a second edit.
  const commit = (next: string) => {
    const nextBps = priceDifferenceBps(next);
    if (nextBps === applied.current) { setError(null); return; }
    setError(onCommit(nextBps));
  };
  const leave = () => { if (isApplied(draft.current, applied.current)) discard(); else commit(draft.current); };
  const choose = (value: string) => { draft.current = bpsToPercent(value); setText(draft.current); commit(draft.current); };
  // A press on a preset never takes focus (Safari and Firefox do not focus a clicked button, so the field's blur would otherwise apply the typed
  // draft first and make two edits): the preset applies only its own value.
  return <div className="applied-slippage" onMouseDown={event => { if (event.target instanceof Element && event.target.closest('button')) event.preventDefault(); }}
    onBlur={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) leave(); }}>
    <LivePriceDifference live={live} text={text} applied={bps} commit={() => commit(draft.current)} discard={discard}/>
    <label>{label}<input ref={field} {...inputLabel ? { 'aria-label': inputLabel } : {}} type="text" inputMode="decimal" autoComplete="off" spellCheck={false}
      maxLength={maxLength} value={text} aria-invalid={Boolean(error) || undefined} {...error ? { 'aria-describedby': errorId } : {}}
      onChange={event => { setError(null); draft.current = event.target.value; setText(event.target.value); }}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(draft.current); } }}/></label>
    <SlippageChoices bps={bps} maximumBps={maximumBps} onBpsChange={choose} autoBps={autoBps ?? null}
      {...onRequestAuto ? { onRequestAuto } : {}} {...canApplyAuto ? { onApplyAuto: (value: string) => { if (canApplyAuto()) choose(value); } } : {}} autoPending={autoPending ?? false}/>
    {error && <p id={errorId} className="form-error" role="alert">{t(error)}</p>}
  </div>;
}

/**
 * APPV2 (owner request of 2026-12-06): the max price difference as one compact horizontal control, "Automatic | 0,5 %", in V2's settings
 * (`CompactOptionsContext`). It drives the existing commits only: a typed value applies after a typing pause (`LivePriceDifference`), on Enter or when
 * focus leaves the control (Escape discards it), through `commit` (the card's own validated edit, which returns why a value cannot be applied). Automatic is offered only where
 * the card already has an automatic recommendation (Jupiter RTSE for a Solana swap, a Relay executable quote for a universal bridge): pressing it
 * asks that recommendation (`onRequestAuto`) and applies the value it returns, exactly as "Use Auto" did; nothing is estimated here. The
 * workflow keeps one numeric limit, always shown in the field; Automatic reads as selected while that limit is the one it applied. The warning
 * above 3% and every refusal stay. Nothing here simulates, authorizes, signs or executes.
 */
export function CompactSlippage({ applied, maximumBps, commit, inputLabel, maxLength, autoBps, onRequestAuto, canApplyAuto, autoPending = false, error: outsideError, notice, onDraft, live }: {
  applied: string | null; maximumBps: number; commit(text: string): string | null; inputLabel?: string | undefined; maxLength: number;
  autoBps?: number | null | undefined; onRequestAuto?: (() => void) | undefined; canApplyAuto?: (() => boolean) | undefined; autoPending?: boolean | undefined;
  /** A refusal the caller reports itself (its commit applies through its own state); `notice` is the recommendation's own status, if any. */
  error?: string | null | undefined; notice?: string | null | undefined; onDraft?: ((text: string) => void) | undefined;
  /** P03: the card these settings belong to; absent where nothing applies while typing. */ live?: SettingsCard | null | undefined;
}) {
  const { t, language } = useLocale();
  // The applied limit as people write it in their language ("0,8" in Portuguese); either separator is read back exactly (`priceDifferenceBps`).
  const percent = (value: string | null) => value === null || value === '' ? '' : language === 'PT' ? bpsToPercent(value).replace('.', ',') : bpsToPercent(value);
  const [text, setText] = useState(() => percent(applied));
  const [error, setError] = useState<string | null>(null);
  // Automatic pressed and waiting for its recommendation; and the limit Automatic last applied (selected while it is still the applied one).
  const [armed, setArmed] = useState(false);
  const [autoApplied, setAutoApplied] = useState<string | null>(null);
  const draft = useRef(text), synced = useRef(applied), field = useRef<HTMLInputElement>(null), id = useId();
  const drafted = useRef(onDraft); drafted.current = onDraft;
  // A limit applied while it is typed leaves the text as typed ("2.50", or "0.8" in Portuguese) until the owner leaves the field.
  useEffect(() => { if (applied !== synced.current) { synced.current = applied; setError(null); if (!isApplied(draft.current, applied)) { draft.current = percent(applied); setText(draft.current); } } }, [applied]);
  const discard = () => { draft.current = percent(synced.current); setText(draft.current); setError(null); drafted.current?.(draft.current); };
  // Escape in the field discards the draft before the settings panel (which closes on Escape) takes focus away: closing never applies it.
  useEffect(() => {
    const view = globalThis.window;
    if (!view) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.target !== field.current) return;
      // Final review (SWAP-2): the owner's draft goes back too, so a refusal it shows (the swap's) leaves with the discarded text, as without V2.
      discard();
    };
    view.addEventListener('keydown', escape, true);
    return () => view.removeEventListener('keydown', escape, true);
  }, []);
  const recommendation = autoBps != null && Number.isSafeInteger(autoBps) && autoBps >= 1 && autoBps <= maximumBps ? autoBps : null;
  const offersAuto = recommendation !== null || Boolean(onRequestAuto);
  const apply = (next: string) => { const problem = commit(next); setError(problem); return problem === null; };
  const applyAuto = (bps: number) => { draft.current = percent(String(bps)); setText(draft.current); if (apply(draft.current)) setAutoApplied(String(bps)); };
  const latest = useRef({ applyAuto, canApplyAuto }); latest.current = { applyAuto, canApplyAuto };
  function pressAuto() {
    if (autoPending) return;
    setError(null);
    // A recommendation still valid applies at once; an expired one is asked again by `canApplyAuto`, and the answer applies when it arrives.
    if (recommendation !== null && (!canApplyAuto || canApplyAuto())) { setArmed(false); applyAuto(recommendation); return; }
    setArmed(true);
    if (recommendation === null) onRequestAuto?.();
  }
  const wasPending = useRef(autoPending);
  useEffect(() => {
    const settled = wasPending.current && !autoPending; wasPending.current = autoPending;
    if (!armed || autoPending) return;
    if (recommendation !== null) {
      const { applyAuto: run, canApplyAuto: valid } = latest.current;
      if (!valid || valid()) { setArmed(false); run(recommendation); }
      return;
    }
    // The provider gave no recommendation: its own message says so, and the limit stays as it was. Final review (SWAP-3): also when the request
    // was refused at once, never pending (its message is the notice), so Automatic is not shown chosen while the limit stays as it was.
    if (settled || notice) setArmed(false);
  }, [armed, autoPending, recommendation, notice]);
  const automatic = armed || autoApplied !== null && autoApplied === applied && text === percent(applied);
  const shown = error ?? outsideError ?? null;
  const leave = () => { if (isApplied(draft.current, synced.current)) { if (draft.current !== percent(synced.current)) discard(); } else apply(draft.current); };
  const elevated = applied !== null && Number(applied) > ELEVATED_SLIPPAGE_WARNING_BPS && Number(applied) <= maximumBps;
  return <div className="compact-slippage" data-automatic={automatic || undefined}
    onBlur={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) leave(); }}>
    <LivePriceDifference live={live} text={text} applied={applied} commit={() => { apply(draft.current); }} discard={discard}/>
    <label htmlFor={`${id}-value`}>{t('Max price difference')}</label>
    <span className="compact-slippage-control" role="group" aria-label={t('Max price difference options')}>
      {offersAuto && <button type="button" className="compact-slippage-auto" aria-pressed={automatic} aria-busy={autoPending || undefined}
        title={autoPending ? t('Checking route…') : undefined} onMouseDown={event => event.preventDefault()} onClick={pressAuto}>{t('Automatic')}</button>}
      <span className="compact-slippage-value" onClick={() => field.current?.focus()}>
        <input ref={field} id={`${id}-value`} {...inputLabel ? { 'aria-label': inputLabel } : {}} type="text" inputMode="decimal" autoComplete="off" spellCheck={false}
          maxLength={maxLength} value={text} placeholder="—" aria-invalid={Boolean(shown) || undefined} {...shown ? { 'aria-describedby': `${id}-error` } : {}}
          onChange={event => { setError(null); setArmed(false); draft.current = event.target.value; setText(event.target.value); onDraft?.(event.target.value); }}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (draft.current !== percent(synced.current)) apply(draft.current); } }}/>
        <span aria-hidden="true">%</span>
      </span>
    </span>
    {elevated && <p className="muted" role="status">{t('Above 3%, the price can move substantially against you before the operation stops.')}</p>}
    {notice && <p className="muted" role="status">{t(notice)}</p>}
    {shown && <p id={`${id}-error`} className="form-error" role="alert">{t(shown)}</p>}
  </div>;
}

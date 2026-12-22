// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03): a workflow card's field applies what is typed in it by itself. No Enter, blur or click is required.
 *
 * Amounts, recipients and Batch Payment rows are drafts of the workflow store already. The fields that keep their own text (a slippage limit, a
 * pool's range, a transfer form) register it here while it differs from the workflow: Simulate then waits for it, so it never runs with an older
 * number than the one on screen. A complete, valid value applies after a typing pause, or first when Simulate is pressed. An incomplete or invalid
 * one keeps Simulate held. Authoring only: nothing here simulates, signs or sends anything.
 */
import { createContext, useContext, useEffect, useId, useRef } from 'react';

/** How long the owner stops typing before a complete, valid value applies by itself. */
export const TYPING_PAUSE_MS = 300;
/**
 * A typed value the workflow does not have yet. `card` is the card it belongs to; `covers` when applying it applies everything drafted on that card.
 * `why`: what a value that cannot apply is waiting for, when the card itself does not say it (an EN catalog message).
 * `commit` applies it (`pause`: from a typing pause, the owner is still in the field) and says whether it was applied.
 */
export type HeldField = { readonly card: string; readonly valid: boolean; readonly covers?: boolean; readonly why?: string | undefined; commit(pause: boolean): boolean };
/**
 * `revision` identifies the workflow the fields edit: every commit is made on the current one. `typed` runs a commit as the typing of one field, so
 * the edits its pauses make are one undo.
 */
export type LiveFields = { hold(key: string, field: HeldField | null): void; typed(key: string, pause: boolean, commit: () => boolean): boolean; readonly revision: unknown };
export const LiveFieldsContext = createContext<LiveFields | null>(null);

type LiveFieldProps = {
  readonly card: string | null | undefined;
  /** What is typed while it differs from what the workflow has; null when there is nothing to apply. */
  readonly draft: string | null;
  readonly valid: boolean; commit(pause: boolean): boolean;
  /** False: a valid value waits for Simulate (or the form's own control) instead of applying after a pause. */
  readonly auto?: boolean; readonly covers?: boolean; readonly why?: string | undefined;
  /** False while the field's settings are closed. A value that cannot apply is then discarded, as Escape does: nothing off screen holds Simulate. */
  readonly open?: boolean | undefined; discard?(): void;
  /** False while a proposal keeps this text (the default follows `auto`): closing the settings then discards nothing. */
  readonly discards?: boolean | undefined;
};
/** A draft whose form goes away goes with it, exactly as its text does. Without the workflow store (a form shown on its own) nothing happens. */
export function useLiveField({ card, draft, valid, commit, auto = true, covers = false, open = true, discard, discards = auto, why }: LiveFieldProps): void {
  const fields = useContext(LiveFieldsContext), hold = fields?.hold, typed = fields?.typed, revision = fields?.revision, key = useId();
  const latest = useRef(commit); latest.current = commit;
  const held = hold && card && draft !== null ? card : null, dropped = useRef(discard); dropped.current = discard;
  useEffect(() => {
    if (!hold || !typed || held === null) return;
    hold(key, { card: held, valid, covers, why, commit: pause => typed(key, pause, () => latest.current(pause)) });
    return () => hold(key, null);
  }, [hold, typed, key, held, valid, covers, why]);
  // The pause starts again with every keystroke, and with every other edit of the workflow (so a commit never carries an older revision).
  useEffect(() => {
    if (!typed || held === null || !valid || !auto) return;
    const timer = setTimeout(() => typed(key, true, () => latest.current(true)), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed, key, held, draft, valid, auto, revision]);
  // After the field's own blur, which may still offer the value as a proposal: that proposal keeps the text until it is applied or dismissed.
  const abandoned = held !== null && !open && !valid && discards;
  useEffect(() => {
    if (!abandoned) return;
    const timer = setTimeout(() => dropped.current?.(), 0);
    return () => clearTimeout(timer);
  }, [abandoned]);
}
/** The same as an element, for a control that is also rendered without the store's providers. */
export function LiveField(props: LiveFieldProps) { useLiveField(props); return null; }

/**
 * The card whose settings surround a field, for the settings forms several cards share. `accepts`: this max price difference (basis points) applies
 * directly to the saved step (an edit that needs its own Review never applies by itself). `auto`: false while a proposal waits, which a typing pause
 * must never dismiss. `open`: the settings are on screen.
 */
export type SettingsCard = { readonly card: string; readonly open: boolean; readonly auto: boolean; accepts(value: string): boolean };
export const SettingsCardContext = createContext<SettingsCard | null>(null);

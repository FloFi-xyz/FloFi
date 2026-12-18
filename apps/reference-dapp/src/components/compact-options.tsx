// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * APPV2 (owner decision 1, Option A; the V2 settings refinement): an optional, shorter presentation of a choice whose option names carry their
 * explanation ("Automatic: LI.FI first, Across direct if …", "LI.FI only (quotes; execution not available yet)"). Given by context around the
 * V2 Canvas, such a select shows the name alone ("Automatic", "LI.FI only"), keeps the whole text as the option's title, and states the selected
 * option's explanation under the field. The values, the choices and what choosing does are unchanged. Absent (every existing page), the options
 * read exactly as before. The split uses the already translated text, so nothing new is worded.
 */
import { createContext, useContext, useEffect, useRef, type InputHTMLAttributes, type RefObject } from 'react';

export const CompactOptionsContext = createContext(false);
/**
 * "Name: explanation" or "Name (caveat)" → the name and what follows it (first letter capitalised); any other text is a name alone. A colon
 * introduces an explanation of how the choice works; brackets carry a caveat about it (such as "quotes; execution not available yet").
 */
export function compactOption(text: string): { readonly label: string; readonly detail: string | null; readonly kind: 'explanation' | 'caveat' | null } {
  const capital = (value: string) => value.charAt(0).toLocaleUpperCase() + value.slice(1);
  const colon = text.indexOf(': ');
  if (colon > 0) return { label: text.slice(0, colon), detail: capital(text.slice(colon + 2).trim()), kind: 'explanation' };
  const bracket = /^(.+?) \((.+)\)$/.exec(text);
  if (bracket) return { label: bracket[1]!, detail: capital(bracket[2]!.trim()), kind: 'caveat' };
  return { label: text, detail: null, kind: null };
}
/** The routing choices' brief names in V2: the providers by name (never translated); Automatic keeps its translated name. */
export const ROUTING_NAMES: Readonly<Record<string, string>> = Object.freeze({ RELAY: 'Relay', LIFI: 'LI.FI', MAYAN: 'Mayan', ACROSS: 'Across', LAYERZERO: 'LayerZero' });
/**
 * A select's options (value and translated text): the text as before, or (in V2) the brief name — `names` by value where given — with the whole
 * text as its title.
 */
export function CompactOptionList({ options, names }: { options: readonly { readonly value: string; readonly text: string }[]; names?: Readonly<Record<string, string>> }) {
  const compact = useContext(CompactOptionsContext);
  return <>{options.map(option => <option key={option.value} value={option.value} title={compact ? option.text : undefined}>
    {compact ? names?.[option.value] ?? compactOption(option.text).label : option.text}</option>)}</>;
}
/** In V2, the selected option's caveat under its field (never an explanation of how the choice works); nothing otherwise. */
export function CompactOptionDetail({ text }: { text: string }) {
  const option = useContext(CompactOptionsContext) ? compactOption(text) : null;
  return option?.kind === 'caveat' && option.detail ? <small className="option-detail">{option.detail}</small> : null;
}
/**
 * APPV2 (owner request of 2026-12-06): a settings field that applies its value when committed (Enter, or focus leaving it), like the max price
 * difference, instead of through a form's "Review … change". `applied` is the step's current value: an unchanged draft applies nothing. Escape
 * puts the applied value back before the settings panel (which closes on Escape) takes focus away, so closing never applies a draft.
 */
export function CommitInput({ applied, onDraft, onCommit, inputRef, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'onKeyDown' | 'onBlur' | 'value'>
  & { value: string; applied: string; onDraft(value: string): void; onCommit(value: string): void; inputRef?: RefObject<HTMLInputElement | null> }) {
  const field = useRef<HTMLInputElement | null>(null), draft = useRef(props.value), latest = useRef({ applied, onDraft });
  draft.current = props.value; latest.current = { applied, onDraft };
  useEffect(() => {
    const view = globalThis.window;
    if (!view) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.target !== field.current) return;
      draft.current = latest.current.applied; latest.current.onDraft(latest.current.applied);
    };
    view.addEventListener('keydown', escape, true);
    return () => view.removeEventListener('keydown', escape, true);
  }, []);
  const commit = () => { if (draft.current !== applied) onCommit(draft.current); };
  return <input {...props} ref={node => { field.current = node; if (inputRef) inputRef.current = node; }}
    onChange={event => { draft.current = event.target.value; onDraft(event.target.value); }}
    onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }} onBlur={commit}/>;
}

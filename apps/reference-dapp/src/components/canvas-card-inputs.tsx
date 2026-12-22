// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useWorkflow } from '../state/workflow-store';
import { composerSummary } from '../domain/composer-presentation';
import { cryptoSelectionOf } from '../domain/crypto-action-picker';
import type { PoolEdit } from '../domain/canvas-action-setup';
import type { Workflow } from '../domain/initial-workflow';
import { sameDecimal } from './token-amount-input';

type Contributions = NonNullable<ReturnType<typeof composerSummary>['liquidityValues']>;
type Step = Workflow['nodes'][number];
/**
 * What was typed over a saved pool step. `amounts` belong to their tokens, never to a box: a pair can be exchanged, picked anew or read back in the
 * step's own order, and each amount stays with the token it was typed for. `base` is the step it was typed over, `network` the network its range and fee
 * tier belong to, `pair` the two tokens the card showed.
 */
type PoolDraft = { readonly base: string; readonly network: string | undefined; readonly pair: string; readonly amounts: Readonly<Record<string, string>>; readonly settings: PoolEdit };
type ContributionInputs = {
  read(nodeId: string): Contributions | null; edit(nodeId: string, index: number, amount: string): void;
  /** What a saved pool's card and settings show and the step does not have yet, as one edit (`PoolLiveDraft`), or null when nothing was typed or picked. */
  draft(nodeId: string): PoolEdit | null; set(nodeId: string, patch: PoolEdit): void;
  /** Whether an amount was typed for a token on the card and the step does not have it yet. */
  typed(nodeId: string): boolean;
  /** The typed fields were applied and `node` is the step they made: they stay on screen as typed, with nothing left to apply. */
  applied(nodeId: string, node: Step): void;
  readonly ids: readonly string[];
};
const ContributionsContext = createContext<ContributionInputs | null>(null);

/**
 * Canvas editing state only (what is typed on a saved pool). BUILD-RH-002: the Stocks card is no longer local state; it is a canonical
 * Robinhood Chain swap authored through the shared action setup, Review and Apply.
 *
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03): the card and its settings type into this one draft, so the step always gets everything that is on screen. It
 * belongs to exactly the step it was typed over: an undo, a chat edit or another change of that step drops it, an edit of another step does not.
 */
export function CanvasCardInputsProvider({ children }: { children: ReactNode }) {
  const { state, context, pending, dismissProposal, actionSetup, editPoolSetup, cryptoSelections = {}, editCanvasAmount, canRedo = false } = useWorkflow();
  const [drafts, setDrafts] = useState<Readonly<Record<string, PoolDraft>>>({});
  // A price read finishes later than the render that asked for it: what it fills in belongs to the step as it is then.
  const now = useRef({ workflow: state.workflow, cryptoSelections }); now.current = { workflow: state.workflow, cryptoSelections };
  const nodeOf = (nodeId: string) => now.current.workflow.nodes.find(node => node.nodeId === nodeId);
  const networkOf = (nodeId: string) => { const node = nodeOf(nodeId); return now.current.cryptoSelections[nodeId]?.network ?? (node ? cryptoSelectionOf(node)?.network : undefined); };
  const valuesOf = (node: Step) => composerSummary(now.current.workflow, node, context).liquidityValues ?? null;
  /** The two tokens on the card, as keys. An unresolved pair shows the same word twice, so its keys carry their side. */
  function tokensOf(nodeId: string, saved: Contributions): readonly [string, string] {
    const selection = now.current.cryptoSelections[nodeId], [a, b] = selection ? [selection.from, selection.to!] : [saved[0]!.token, saved[1]!.token];
    return a === b ? [`${a} 1`, `${b} 2`] : [a, b];
  }
  const keyed = (values: Contributions) => { const [a, b] = values[0]!.token === values[1]!.token ? [`${values[0]!.token} 1`, `${values[1]!.token} 2`] : [values[0]!.token, values[1]!.token]; return { [a]: values[0]!.amount, [b]: values[1]!.amount }; };
  const entryOf = (nodeId: string, entries: Readonly<Record<string, PoolDraft>>) => { const entry = entries[nodeId], node = nodeOf(nodeId); return entry && node && entry.base === JSON.stringify(node) ? entry : null; };
  /** Both amounts on the card, in its order: typed for that token, else the step's own for it. A token the step does not have starts with none. */
  function amountsOf(nodeId: string, entries = drafts): { readonly tokens: readonly [string, string]; readonly amounts: readonly [string, string]; readonly saved: Contributions } | null {
    const node = nodeOf(nodeId), saved = node ? valuesOf(node) : null;
    if (!saved || saved.length !== 2) return null;
    const tokens = tokensOf(nodeId, saved), own: Readonly<Record<string, string>> = keyed(saved), typed = entryOf(nodeId, entries)?.amounts ?? {};
    const amount = (token: string) => typed[token] ?? own[token] ?? '';
    return { tokens, amounts: [amount(tokens[0]), amount(tokens[1])], saved };
  }
  function settingsOf(nodeId: string, entries = drafts): PoolEdit {
    const entry = entryOf(nodeId, entries);
    if (!entry || entry.network === networkOf(nodeId)) return entry?.settings ?? {};
    // Another network picked since: its own full range and default fee tier apply, never the ticks of the network before it.
    const { rangeUnit: _unit, lower: _lower, upper: _upper, fee: _fee, ...kept } = entry.settings; void _unit; void _lower; void _upper; void _fee;
    return kept;
  }
  function draft(nodeId: string): PoolEdit | null {
    const entry = entryOf(nodeId, drafts), picked = Boolean(now.current.cryptoSelections[nodeId]), shown = amountsOf(nodeId);
    if (!entry && !picked) return null;
    const named = (index: 0 | 1) => shown && (picked || shown.tokens[index] in (entry?.amounts ?? {}));
    return { ...settingsOf(nodeId), ...named(0) ? { amount: shown!.amounts[0] } : {}, ...named(1) ? { secondAmount: shown!.amounts[1] } : {} };
  }
  function typed(nodeId: string): boolean {
    const entry = entryOf(nodeId, drafts), shown = amountsOf(nodeId), own: Readonly<Record<string, string>> = shown ? keyed(shown.saved) : {};
    return Boolean(entry && shown?.tokens.some(token => entry.amounts[token] !== undefined && !(own[token] !== undefined && sameDecimal(entry.amounts[token]!, own[token]!))));
  }
  function read(nodeId: string): Contributions | null {
    if (actionSetup?.id === nodeId && actionSetup.action === 'pool') return [
      { amount: actionSetup.input.maxUsdc, token: actionSetup.cryptoSelection?.from ?? 'USDC' }, { amount: actionSetup.input.maxWeth, token: actionSetup.cryptoSelection?.to ?? 'WETH' }];
    const node = nodeOf(nodeId), saved = node ? valuesOf(node) : null, shown = amountsOf(nodeId), selection = cryptoSelections[nodeId];
    return saved && saved.map((value, index) => ({ ...value, ...selection ? { token: index ? selection.to! : selection.from } : {}, amount: shown?.amounts[index] ?? value.amount }));
  }
  function change(nodeId: string, next: (entry: PoolDraft) => Partial<PoolDraft>) {
    const node = nodeOf(nodeId);
    if (!node) return;
    const base = JSON.stringify(node), network = networkOf(nodeId), pair = pairOf(nodeId);
    setDrafts(current => { const entry: PoolDraft = { base, network, pair, amounts: entryOf(nodeId, current)?.amounts ?? {}, settings: settingsOf(nodeId, current) }; return { ...current, [nodeId]: { ...entry, ...next(entry) } }; });
    if (pending && 'nodeId' in pending.command && pending.command.nodeId === nodeId) dismissProposal();
  }
  const pairOf = (nodeId: string) => { const node = nodeOf(nodeId), saved = node ? valuesOf(node) : null; return saved?.length === 2 ? JSON.stringify([...tokensOf(nodeId, saved)].sort()) : ''; };
  // An undo of a pick returns the card to what it was before the pick, what was typed for it included. Picking another pair keeps what still belongs to it.
  const pairs = JSON.stringify(Object.keys(drafts).map(id => [id, pairOf(id)]));
  useEffect(() => {
    setDrafts(current => {
      const changed = Object.keys(current).filter(id => entryOf(id, current) && current[id]!.pair !== pairOf(id));
      if (!changed.length) return current;
      const next = { ...current };
      for (const id of changed) next[id] = { ...current[id]!, pair: pairOf(id), ...canRedo ? { amounts: {}, settings: {} } : {} };
      return next;
    });
  }, [pairs]);
  return <ContributionsContext.Provider value={{ read, draft, typed, set: (nodeId, patch) => change(nodeId, entry => ({ settings: { ...entry.settings, ...patch } })), ids: Object.keys(drafts),
    applied(nodeId, node) { setDrafts(current => {
      const entry = current[nodeId], values = entry ? valuesOf(node) : null;
      if (!entry) return current;
      const own: Readonly<Record<string, string>> = values?.length === 2 ? keyed(values) : {};
      return { ...current, [nodeId]: { settings: entry.settings, base: JSON.stringify(node), network: cryptoSelectionOf(node)?.network, pair: JSON.stringify(Object.keys(own).sort()),
        amounts: Object.fromEntries(Object.entries(entry.amounts).filter(([token, amount]) => own[token] !== undefined && sameDecimal(amount, own[token]!))) } };
    }); },
    edit(nodeId, index, amount) {
      if (!read(nodeId)?.[index]) return;
      if (actionSetup?.id === nodeId && actionSetup.action === 'pool') {
        editPoolSetup(nodeId, { ...actionSetup.input, [index === 0 ? 'maxUsdc' : 'maxWeth']: amount });
        return;
      }
      if (cryptoSelections[nodeId] && index === 0) editCanvasAmount(nodeId, amount);
      const token = amountsOf(nodeId)?.tokens[index as 0 | 1];
      if (token !== undefined) change(nodeId, entry => ({ amounts: { ...entry.amounts, [token]: amount } }));
    },
  }}>{children}</ContributionsContext.Provider>;
}

export function usePoolContributionInputs(nodeId?: string) {
  const context = useContext(ContributionsContext);
  return { values: nodeId ? context?.read(nodeId) ?? null : null, draft: nodeId ? context?.draft(nodeId) ?? null : null, typed: Boolean(nodeId && context?.typed(nodeId)),
    edit(index: number, amount: string) { if (nodeId) context?.edit(nodeId, index, amount); },
    set(patch: PoolEdit) { if (nodeId) context?.set(nodeId, patch); },
    applied(node: Step) { if (nodeId) context?.applied(nodeId, node); } };
}
/** The saved pools something was typed on. */
export const usePoolDraftIds = (): readonly string[] => useContext(ContributionsContext)?.ids ?? [];

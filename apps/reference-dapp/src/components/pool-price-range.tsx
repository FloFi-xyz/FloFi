// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';

import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { useWorkflow } from '../state/workflow-store';
import { useUniswapLiquidity } from '../state/uniswap-liquidity-store';
import { useSolanaLiquidity } from '../state/solana-liquidity-store';
import { uniswapBandInput, uniswapLiquidityDetails, uniswapLiquidityProfileFor, type UniswapLiquidityNetwork } from '../domain/uniswap-liquidity-authoring';
import { solanaLiquidityDetails } from '../domain/solana-liquidity-authoring';
import { priceBoundsAround, validPoolPrice } from '../domain/pool-price-bounds';
import { canvasAmountCommand, poolEditCommand, type PoolEdit } from '../domain/canvas-action-setup';
import { editorReducer } from '../domain/editor';
import type { Workflow } from '../domain/initial-workflow';
import { cryptoSelectionOf } from '../domain/crypto-action-picker';
import { useLiveField } from '../state/live-field';
import { usePoolContributionInputs, usePoolDraftIds } from './canvas-card-inputs';

export const poolPricePresets = {
  'Estável': { lower: -0.03, upper: 0.03, extent: 0.15 },
  'Amplo': { lower: -50, upper: 100, extent: 125 },
  'Unilateral inferior': { lower: -50, upper: 0, extent: 100 },
  'Unilateral superior': { lower: 0, upper: 100, extent: 125 },
} as const;
export type PoolPricePreset = keyof typeof poolPricePresets;
export function poolRangeOffsets(percent: number, preset: PoolPricePreset | null = null) {
  return preset ? poolPricePresets[preset] : { lower: -percent, upper: percent, extent: 100 };
}

export type RangeReference = { price: string; quoteToken?: string; sqrtPriceX96?: string; network?: UniswapLiquidityNetwork };
/**
 * `edited`: the card shows this range instead of the step's own. `chosen` (P03): the owner typed, dragged or picked it; opening the Price view alone
 * shows one without choosing it. `base`: the saved step it was shown over (null for a new pool card); any other change of that step drops it.
 */
type RangeEdit = { percent: number; preset: PoolPricePreset | null; extent: number; edited: boolean; chosen: boolean; base: string | null; reference: RangeReference | null; reviewedKey: string | null };
const initialRange: RangeEdit = { percent: 10, preset: null, extent: 100, edited: false, chosen: false, base: null, reference: null, reviewedKey: null };
type RangeContext = {
  entries: Record<string, RangeEdit>;
  reference(nodeId: string): RangeReference | null;
  /** Whether this pool's range can be shown around a price at all: a catalog network's pool is set in ticks. */
  priced(nodeId: string): boolean;
  refresh(nodeId: string): Promise<void>;
  edit(nodeId: string, percent: number, extent?: number): void;
  selectPreset(nodeId: string, preset: PoolPricePreset): void;
  /** Opens the Price view on the range it last showed: nothing is chosen by it. */
  show(nodeId: string): void;
  /** P03: the shown range was applied with this reference price and `node` is the step it made. */
  applied(nodeId: string, node: unknown, reference: RangeReference | null): void;
  reviewed(nodeId: string, key: string): void;
  reset(nodeId: string): void;
};
const Context = createContext<RangeContext | null>(null);
const validPrice = validPoolPrice;
/** The nearest range FloFi offers: 0.01% to 90%, in steps of 0.01%. */
export const usablePercent = (percent: number) => Math.round(Math.min(90, Math.max(0.01, percent)) * 100) / 100;

/** A shared UI editing buffer, never a second workflow or an executable range. */
export function PoolPriceRangeProvider({ children }: { children: ReactNode }) {
  const { state, pending, dismissProposal, actionSetup, cryptoSelections } = useWorkflow();
  const uniswap = useUniswapLiquidity(), solana = useSolanaLiquidity();
  const [stored, setEntries] = useState<Record<string, RangeEdit>>({});
  const saved = (nodeId: string) => { const node = state.workflow.nodes.find(item => item.nodeId === nodeId); return node ? JSON.stringify(node) : null; };
  // P03: a range shown over a step that changed since (an undo, a chat edit) is not this step's range any more, so it is never applied to it.
  const entries = Object.fromEntries(Object.entries(stored).map(([id, entry]) => [id, entry.edited && entry.base !== saved(id) ? { ...entry, edited: false, chosen: false, reference: null, reviewedKey: null } : entry]));
  function protocol(nodeId: string) {
    const selected = actionSetup?.id === nodeId ? actionSetup.cryptoSelection : cryptoSelections[nodeId];
    if (selected?.action === 'pool') return selected.network === 'Solana Devnet' || selected.network === 'Solana' ? 'solana' : ['Base Sepolia', 'Ethereum Sepolia'].includes(selected.network) ? 'uniswap' : null;
    if (actionSetup?.id === nodeId && actionSetup.action === 'pool') return 'uniswap';
    const node = state.workflow.nodes.find(node => node.nodeId === nodeId);
    return node && uniswapLiquidityDetails(node) ? 'uniswap' : node && solanaLiquidityDetails(node) ? 'solana' : null;
  }
  /** BUILD-SOLANA-MAINNET-001: the Solana cluster of an Orca draft or position (its own pool's price, never the other cluster's). */
  function solanaNetwork(nodeId: string): 'Solana Devnet' | 'Solana' | null {
    const selected = actionSetup?.id === nodeId ? actionSetup.cryptoSelection : cryptoSelections[nodeId];
    if (selected?.action === 'pool') return selected.network === 'Solana Devnet' || selected.network === 'Solana' ? selected.network : null;
    const node = state.workflow.nodes.find(node => node.nodeId === nodeId);
    return node ? solanaLiquidityDetails(node)?.network ?? null : null;
  }
  /** Two protocols have the pair on Solana: a range is only ever drawn from the price of its own pool. */
  function solanaProvider(nodeId: string): 'Meteora DLMM' | undefined {
    const selected = actionSetup?.id === nodeId ? actionSetup.cryptoSelection : cryptoSelections[nodeId];
    if (selected?.action === 'pool') return selected.pool;
    const node = state.workflow.nodes.find(node => node.nodeId === nodeId);
    return node && solanaLiquidityDetails(node)?.provider === 'Meteora DLMM' ? 'Meteora DLMM' : undefined;
  }
  function network(nodeId: string): UniswapLiquidityNetwork | null {
    const selected = actionSetup?.id === nodeId ? actionSetup.cryptoSelection : cryptoSelections[nodeId];
    if (selected?.action === 'pool' && (selected.network === 'Base Sepolia' || selected.network === 'Ethereum Sepolia')) return selected.network;
    if (actionSetup?.id === nodeId && actionSetup.action === 'pool') return actionSetup.input.network;
    const node = state.workflow.nodes.find(node => node.nodeId === nodeId);
    return node ? uniswapLiquidityDetails(node)?.network ?? null : null;
  }
  function reference(nodeId: string): RangeReference | null {
    const selectedNetwork = network(nodeId);
    const orca = solanaNetwork(nodeId);
    const price = protocol(nodeId) === 'uniswap' ? selectedNetwork && uniswap.priceChain === uniswapLiquidityProfileFor(selectedNetwork).chain ? uniswap.price : null
      : protocol(nodeId) === 'solana' ? solana.price && (solana.price.network ?? 'Solana Devnet') === orca && solana.price.provider === solanaProvider(nodeId) ? solana.price : null : null;
    // BUILD-SOLANA-MAINNET-001: an Orca position quotes in its own pool's token B (devUSDC on Devnet, USDC on mainnet-beta).
    const quoteToken = protocol(nodeId) === 'uniswap' || orca === 'Solana' ? 'USDC' : 'devUSDC';
    return price && validPrice(price.price) ? { ...(selectedNetwork ? { network: selectedNetwork } : {}), price: price.price, quoteToken, ...('sqrtPriceX96' in price ? { sqrtPriceX96: price.sqrtPriceX96 } : {}) } : null;
  }
  /** The reference price this edit started from, while it still belongs to this step; otherwise the current one. */
  const held = (entry: RangeEdit, nodeId: string) => (entry.edited && entry.base === saved(nodeId) ? entry.reference : null) ?? reference(nodeId);
  const setup = actionSetup?.action === 'pool' ? actionSetup.id : null, draftIds = usePoolDraftIds();
  const live = [...new Set([...Object.keys(entries).filter(id => entries[id]!.edited), ...draftIds, ...Object.keys(cryptoSelections ?? {}).filter(id => cryptoSelections[id]!.action === 'pool')])]
    .filter(id => id === setup || state.workflow.nodes.some(node => node.nodeId === id));
  return <Context.Provider value={{ entries, reference, priced: nodeId => protocol(nodeId) !== null,
    show(nodeId) {
      setEntries(current => { const entry = current[nodeId] ?? initialRange; return { ...current, [nodeId]: { ...entry, extent: entry.preset ? poolPricePresets[entry.preset].extent : 100, edited: true, chosen: false,
        base: saved(nodeId), reference: held(entry, nodeId), reviewedKey: null } }; });
      if (pending && (pending.authoringId === nodeId || ('nodeId' in pending.command && pending.command.nodeId === nodeId))) dismissProposal();
    },
    applied(nodeId, node, used) { setEntries(current => current[nodeId]?.edited ? { ...current, [nodeId]: { ...current[nodeId]!, base: JSON.stringify(node), reference: used } } : current); },
    async refresh(nodeId) {
      if (reference(nodeId)) return;
      if (protocol(nodeId) === 'uniswap' && !uniswap.busy) await uniswap.fetchPrice(uniswapLiquidityProfileFor(network(nodeId) ?? 'Base Sepolia').chain);
      if (protocol(nodeId) === 'solana' && !solana.busy) await solana.fetchPrice(solanaNetwork(nodeId) ?? undefined, solanaProvider(nodeId));
    },
    edit(nodeId, percent, extent = 100) {
      if (!Number.isFinite(percent)) return;
      const value = usablePercent(percent);
      setEntries(current => { const entry = current[nodeId] ?? initialRange; return { ...current, [nodeId]: { percent: value, preset: null, extent, edited: true, chosen: true, base: saved(nodeId), reference: held(entry, nodeId), reviewedKey: null } }; });
      if (pending && (pending.authoringId === nodeId || ('nodeId' in pending.command && pending.command.nodeId === nodeId))) dismissProposal();
    },
    selectPreset(nodeId, preset) {
      setEntries(current => { const entry = current[nodeId] ?? initialRange; return { ...current, [nodeId]: { ...entry, preset, extent: poolPricePresets[preset].extent,
        percent: preset === 'Estável' ? 0.03 : entry.percent, edited: true, chosen: true, base: saved(nodeId), reference: held(entry, nodeId), reviewedKey: null } }; });
      if (pending && (pending.authoringId === nodeId || ('nodeId' in pending.command && pending.command.nodeId === nodeId))) dismissProposal();
    },
    reviewed(nodeId, key) { setEntries(current => ({ ...current, [nodeId]: { ...(current[nodeId] ?? initialRange), reviewedKey: key } })); },
    reset(nodeId) { if (pending && (pending.authoringId === nodeId || ('nodeId' in pending.command && pending.command.nodeId === nodeId))) dismissProposal(); setEntries(current => ({ ...current, [nodeId]: { ...(current[nodeId] ?? initialRange), edited: false, chosen: false, reference: null, reviewedKey: null } })); },
  }}>{children}{live.map(id => <PoolLiveDraft key={id} nodeId={id}/>)}</Context.Provider>;
}

/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03): what a pool card and its settings show is what the step gets. On a saved pool, the typed maxima, range, slippage
 * and fee tier apply as one edit after a typing pause. A new pool card, a pair picked on the card and a range only shown by the Price view stay
 * drafts that Simulate applies first; so does a pair picked in the other order than the saved step shows, whose boxes would change places under
 * the owner's typing. While a proposal for this pool waits, nothing applies by itself. An incomplete or invalid field, a price range
 * shown before its reference price is known, and a staged withdrawal of the position keep Simulate held. Nothing here simulates, signs or sends.
 */
function PoolLiveDraft({ nodeId }: { nodeId: string }) {
  const { state, context, pending, actionSetup, amountInputs = {}, bridgeNetworkInputs = {}, cryptoSelections = {}, recipientInputs = {}, commitCanvasAmount, commitPoolEdit, stagedPosition = null } = useWorkflow();
  const typed = usePoolContributionInputs(nodeId), range = usePoolPriceRange(nodeId);
  const setup = actionSetup?.id === nodeId && actionSetup.action === 'pool' ? actionSetup : null, selection = setup ? undefined : cryptoSelections[nodeId];
  const edit = typed.draft ?? {}, shown = range.edited;
  const after = (build: () => Parameters<typeof editorReducer>[1]) => {
    try { const command = build(), result = editorReducer(state, command, context); return result.error ? null : { command, changes: result.workflow !== state.workflow, node: result.workflow.nodes.find(node => node.nodeId === nodeId) }; }
    catch { return null; }
  };
  const bounds = (() => { if (!shown) return {}; try { return poolPriceBounds(range.reference, range.percent, range.preset); } catch { return null; } })();
  const card = bounds && setup ? { ...setup.input, ...bounds } : null;
  const onScreen: PoolEdit = { ...edit, ...bounds };
  const result = !bounds ? null : setup ? after(() => canvasAmountCommand(state, { ...setup, input: card! }, amountInputs, nodeId, context, bridgeNetworkInputs, cryptoSelections, recipientInputs))
    : after(() => poolEditCommand(state.workflow, nodeId, onScreen, context, selection));
  // What a typing pause applies: everything the owner typed or chose, never a range the Price view merely shows.
  const chosen = setup ? null : !shown || range.chosen ? result : after(() => poolEditCommand(state.workflow, nodeId, edit, context, selection));
  const proposed = Boolean(pending && (pending.authoringId === nodeId || 'nodeId' in pending.command && pending.command.nodeId === nodeId));
  // The Review of exactly these fields (Enter or the card's Review) is this same edit; any other proposal for this pool is reviewed or dismissed first.
  const own = proposed && (pending!.authoringId === nodeId || Boolean(result) && 'input' in pending!.command && 'input' in result!.command && JSON.stringify(pending!.command.input) === JSON.stringify(result!.command.input));
  // Typed on the saved step and not applied yet: what an earlier pause already applied is not a new edit when another pair is picked.
  const { amount: _first, secondAmount: _second, ...settings } = edit; void _first; void _second;
  const touched = typed.typed || Object.keys(settings).length > 0 && (() => { const own = after(() => poolEditCommand(state.workflow, nodeId, settings, context)); return !own || own.changes; })();
  const reordered = Boolean(selection && result?.node && cryptoSelectionOf(result.node)?.from !== selection.from);
  const drafted = setup ? range.edited : Boolean(selection) || (touched || shown) && (!result || result.changes);
  useLiveField({ card: nodeId, covers: true, draft: drafted ? JSON.stringify([setup ? card : onScreen, selection, range.chosen]) : null, valid: Boolean(result) && !stagedPosition && (!proposed || own),
    ...!bounds && !range.reference ? { why: 'The pool price is not available yet. Wait for it, or choose Tick to keep the range in ticks.' } : {},
    auto: !proposed && !reordered && Boolean(chosen?.changes) && (range.chosen || touched),
    commit(pause) {
      if (setup) return card !== null && commitCanvasAmount(nodeId, { poolInput: card }) === null;
      const next = pause ? chosen : result;
      if (!next?.node || !commitPoolEdit || commitPoolEdit(nodeId, next.command) !== null) return false;
      typed.applied(next.node); range.applied(next.node);
      return true;
    } });
  return null;
}

export function usePoolPriceRange(nodeId?: string) {
  const context = useContext(Context);
  const entry = nodeId ? context?.entries[nodeId] ?? initialRange : initialRange;
  const reference = entry.reference ?? (nodeId ? context?.reference(nodeId) ?? null : null);
  const key = JSON.stringify([entry.percent, entry.preset, reference]);
  return { ...entry, reference, priced: Boolean(nodeId && context?.priced(nodeId)), reviewCurrent: entry.reviewedKey === key,
    edit: (percent: number, extent?: number) => { if (nodeId) context?.edit(nodeId, percent, extent); },
    selectPreset: (preset: PoolPricePreset) => { if (nodeId) context?.selectPreset(nodeId, preset); },
    markReviewed: () => { if (nodeId) context?.reviewed(nodeId, key); },
    show: () => { if (nodeId) context?.show(nodeId); },
    applied: (node: Workflow['nodes'][number]) => { if (nodeId) context?.applied(nodeId, node, reference); },
    reset: () => { if (nodeId) context?.reset(nodeId); },
    refresh: async () => { if (nodeId) await context?.refresh(nodeId); },
  };
}

/** Exact decimal percentage bounds; protocol alignment stays in the existing authoring validators. */
export function poolPriceBounds(reference: RangeReference | null, percent: number, preset: PoolPricePreset | null = null) {
  if (!reference || !validPrice(reference.price)) throw new Error('Reference price unavailable. Try again when a price is available.');
  const bps = Math.round(percent * 100);
  if (!Number.isFinite(percent) || bps < 1 || bps > 9000) throw new Error('Choose a range between 0.01% and 90%.');
  if (reference.sqrtPriceX96 && !preset) {
    const { rangeUnit, lower, upper } = uniswapBandInput(reference.sqrtPriceX96, bps, reference.network);
    return { rangeUnit, lower, upper };
  }
  const offsets = poolRangeOffsets(percent, preset);
  return priceBoundsAround(reference.price, offsets.lower, offsets.upper);
}

export function PoolPriceRange({ percent, preset = null, extent = 100, reference, onChange }: { percent: number; preset?: PoolPricePreset | null; extent?: number; reference: RangeReference | null; onChange(percent: number, extent?: number): void }) {
  const { t: tr } = useLocale();
  const track = useRef<HTMLDivElement>(null);
  const offsets = poolRangeOffsets(percent, preset);
  const viewExtent = Math.max(extent, Math.abs(offsets.lower), offsets.upper);
  const label = (value: number) => `${value > 0 ? "+" : ""}${value}%`;
  function fromPointer(clientX: number) {
    const bounds = track.current?.getBoundingClientRect();
    if (bounds?.width) onChange(Math.abs((clientX - bounds.x) / bounds.width - 0.5) * viewExtent * 2, viewExtent);
  }
  return <div className="composer-price-range nodrag nopan" onClick={event => event.stopPropagation()}>
    <span className="composer-range-reference" title={tr(reference ? 'Reference pool price' : 'Reference price unavailable')}>{tr(reference ? Number(reference.price).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (reference.quoteToken ? ` ${reference.quoteToken}` : '') : '--')}</span>
    <div className="composer-price-track" ref={track}>
      <span className="composer-price-coverage" style={{ left: `${50 + offsets.lower / viewExtent * 50}%`, right: `${50 - offsets.upper / viewExtent * 50}%` }}/>
      <span className="composer-price-center" aria-label={tr("Reference price")}/>
      {(['Lower', 'Upper'] as const).map(side => <button key={side} type="button" role="slider" className="composer-price-handle"
        style={{ left: `${50 + (side === 'Lower' ? offsets.lower : offsets.upper) / viewExtent * 50}%` }} aria-label={tr(`${side} price boundary`)}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.abs(side === 'Lower' ? offsets.lower : offsets.upper)} aria-valuetext={label(side === 'Lower' ? offsets.lower : offsets.upper)}
        onPointerDown={event => { event.preventDefault(); event.stopPropagation(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) { event.stopPropagation(); fromPointer(event.clientX); } }}
        onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
        onKeyDown={event => { event.stopPropagation(); const sign = side === 'Lower' ? -1 : 1; const start = preset ? Math.abs(side === 'Lower' ? offsets.lower : offsets.upper) : percent; if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) { event.preventDefault(); onChange(event.key === 'Home' ? 0.01 : event.key === 'End' ? 90 : start + (event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : event.key === 'ArrowRight' ? sign : -sign) * (event.shiftKey ? 5 : 1), viewExtent); } }}>
        <span className={`composer-price-bound-label ${side.toLowerCase()}`}>{tr(label(side === 'Lower' ? offsets.lower : offsets.upper))}</span>
      </button>)}
    </div>
  </div>;
}

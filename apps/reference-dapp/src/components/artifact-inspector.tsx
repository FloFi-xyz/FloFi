// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';

import { CryptoPoolForm } from './crypto-pool-form';
import { cryptoInputOf, cryptoProfile, canSelectCryptoAssets, lendingProtocols, selectCryptoMarket, selectCryptoProtocol, selectCryptoToken } from '../domain/crypto-action-picker';
import { lendingProtocolOf, solanaLendingDetails, solanaLendingMarketOptions, solanaLendingProtocolLabel } from '../domain/solana-lending-authoring';
import { solanaLendingCardCatalog } from '../domain/lending-card-catalog';
import { useSolanaLendingMarkets } from '../state/solana-lending-reads';
import { SolanaLendingMarketFacts } from './lending-reserve-status';
import { solanaMarketName } from './lending-card-picker';
import {LendingNodeEditor} from './lending-node-editor';
import {isLendingComposition} from '@defi-workflow-engine/workflow-contracts';
import { WithdrawAuthoringForm } from './withdraw-panel';
import { RobinhoodTransferAuthoringForm } from './robinhood-transfer-panel';
import { recipientPolicy } from '../domain/recipient-address';
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { proposalReviewPosition } from './proposal-review-position';
import { liquidityDetails, validateCrossChainLiquidityWorkflow } from '@defi-workflow-engine/reference-linter';
import { createCrossChainLiquidityWorkflow, type CrossChainLiquidityInput } from '../domain/cross-chain-liquidity';
import { amountOf } from '../domain/commands';
import { normalizeAmountEntry, sameDecimal, TokenAmountInput } from './token-amount-input';
import { bridgeDetails, createBridgeNode } from '../domain/bridge-authoring';
import { canDeleteCanvasNode } from '../domain/canvas-keyboard';
import { createLiquidityNode } from '../domain/liquidity-authoring';
import { inputSymbol, parseHumanAmount, parseSwapSlippageEdit, swapDetails, SWAP_SLIPPAGE_RANGE } from '../domain/swap-authoring';
import { editorReducer } from '../domain/editor';
import type { Command } from '../domain/commands';
import { useWorkflow } from '../state/workflow-store';
import { LiveField, SettingsCardContext, type SettingsCard } from '../state/live-field';
import { composerSummary, composerNodeState } from '../domain/composer-presentation';

import { RepayAuthoringForm } from './repay-panel';
import { BorrowAuthoringForm } from './borrow-panel';
import { SupplyAuthoringForm } from './supply-panel';
import { SolanaSwapForm, useJupiterSlippageChoices } from './jupiter-panel';
import { solanaSwapDetails, solanaSwapLabels, solanaSideShown } from '../domain/jupiter-authoring';
import { solanaLiquidityDetails } from '../domain/solana-liquidity-authoring';
import { SolanaLiquidityForm } from './solana-liquidity-panel';
import { UniswapLiquidityForm } from './uniswap-liquidity-panel';
import { uniswapLiquidityDetails } from '../domain/uniswap-liquidity-authoring';
import { RouterForm } from './router-panel';
import { UniversalBridgeForm } from './universal-bridge-panel';
import { universalBridgeDetails } from '../domain/universal-bridge-authoring';
import { routerDetails } from '../domain/router-authoring';
import { canEditCanvasAmount, canvasAmountMessage, savedLiquidityInput, setupSummary, solanaLendingSettingsInput } from '../domain/canvas-action-setup';
import { supplyReviewFormId, poolReviewFormId } from './composer-card';
import { usePoolContributionInputs } from './canvas-card-inputs';
import { StocksConfiguration } from './stocks-settings';
import { DEFAULT_SLIPPAGE, bpsToPercent, priceDifferenceLabel } from '../domain/slippage-policy';
import { CompactSlippage, LivePriceDifference, priceDifferenceBps, SlippageChoices } from './price-difference-input';
import { CompactOptionsContext } from './compact-options';
import { appliedSlippageCommand, settingsKeyOf } from '../domain/applied-slippage';
import { plainFinding } from '../domain/editor-overview';
import { withoutChainId } from '../domain/approved-ux';
import { workflowPositionManagement } from '../domain/liquidity-positions';
import { liquidityPositionOperationPhrase } from '../domain/simulation-presentation';


const emptyCrossChain: CrossChainLiquidityInput = { amount: '100', bridgeSlippageBps: '50', swapSlippageBps: '50', tickLower: '-200100', tickUpper: '-199900', recipient: '0x1111111111111111111111111111111111111111', provider: 'lifi.rest', noSwap: false };
/**
 * P03: a step's settings form stays mounted while the step's amount is typed (focus, caret and the other fields stay). Any other change of the step
 * opens the form afresh from the applied step, as every change did.
 */
const amountFreeKey = (node: { readonly nodeId: string }) => `${node.nodeId}:${JSON.stringify(node, (key, value: unknown) => key === 'amount' && typeof value === 'string' ? undefined : value)}`;
/** The same for a form whose slippage applies on its own too (`settingsKeyOf`). */
const amountAndSlippageFreeKey = (node: Parameters<typeof settingsKeyOf>[0]) =>
  settingsKeyOf(JSON.parse(JSON.stringify(node, (key, value: unknown) => key === 'amount' && typeof value === 'string' ? undefined : value)) as typeof node);
/** Whether the typed composition is the applied one ("1.50" is 1.5). */
const sameCross = (typed: CrossChainLiquidityInput, applied: CrossChainLiquidityInput) => (Object.keys(applied) as (keyof CrossChainLiquidityInput)[])
  .every(key => key === 'amount' ? sameDecimal(typed.amount, applied.amount) : typed[key] === applied[key]);
/** `open` is false while the settings popover is closed (it stays mounted). */
type InspectorProps = { selectedId: string | null; select: (id: string | null) => void; open?: boolean };
const SELF_TRANSFER_NOTE = 'Recipient: your connected owner wallet (a self-transfer), bound at Review. Only the network fee is spent. A chain execution proof, not a DeFi action.';
// UX-001: on a recipient-capable network the destination is the card's "To" address, committed with the proposal and bound at Review.
const SEND_RECIPIENT_NOTE = 'Recipient: the address in the card\'s To field, bound at Review. Only the reviewed amount moves; the network fee is paid in ETH.';
/** BUILD-FIX-UX-001: the slippage field's own validation message (shown under the field; the workflow is unchanged). Board 16: in percent, never bps. */
function slippageMessage(cause: unknown) {
  const code = cause instanceof Error ? cause.message : '';
  if (code === 'SLIPPAGE_OUT_OF_RANGE') return `Enter a max price difference from ${priceDifferenceLabel(SWAP_SLIPPAGE_RANGE.minimum)} to ${priceDifferenceLabel(SWAP_SLIPPAGE_RANGE.maximum)}.`;
  if (/LOCK/.test(code)) return 'This step is protected. Unlock it before changing its max price difference.';
  return code === 'INVALID_SLIPPAGE' || !code ? 'Enter the max price difference as a percentage with up to two decimals (1 = 1%).' : 'This max price difference cannot be applied to this step.';
}
/**
 * BUILD-FIX-UX-001: the swap's maximum slippage, edited like any other parameter. It always shows the applied value.
 * P0 approved UX (boards 04, 16): it is the card's "Max price difference", typed in percent; the command still carries exact basis points.
 * Execution UX regression fixes: there is no separate Apply button. A preset (1%, 2,5%/2.5%, 5%, or Auto) is populated and applied in one click;
 * a typed value is applied after a typing pause (P03), on Enter or on leaving the field, when it is valid and differs from the applied limit. An
 * invalid value is refused with its reason (once Enter is pressed or the field is left) and never applied. Each applied change is one ordinary edit, so earlier simulations and Reviews are retired.
 */
type SlippageFieldProps = { live: SettingsCard; value: string; current: number | null; error: string;
  onChange(value: string): void; onCommit(value: string): void; auto?: ReturnType<typeof useJupiterSlippageChoices> };
function SlippageField(props: SlippageFieldProps) {
  const { t: tr } = useLocale();
  // APPV2: in V2's compact settings the same commit drives one "Automatic | %" control (Automatic only where Jupiter recommends a value); the
  // applied limit is the field's value, so the "Applied limit" note is not repeated. Without V2, exactly as before.
  if (!useContext(CompactOptionsContext)) return <ExistingSlippageField {...props}/>;
  const { live, current, error, onChange, onCommit, auto } = props;
  const applied = current === null ? '' : String(current);
  return <form className="inspector-form" aria-label={tr('Max price difference')} onSubmit={event => event.preventDefault()}>
    <CompactSlippage applied={current === null ? null : applied} maximumBps={SWAP_SLIPPAGE_RANGE.maximum} maxLength={6} error={error || null} notice={auto?.autoError ?? null}
      autoBps={auto?.autoBps ?? null} onRequestAuto={auto?.onRequestAuto} autoPending={auto?.autoPending ?? false} onDraft={onChange} live={live}
      commit={text => { if (priceDifferenceBps(text) !== applied) onCommit(text); return null; }}/>
  </form>;
}
function ExistingSlippageField({ live, value, current, error, onChange, onCommit, auto }: SlippageFieldProps) {
  const { t: tr } = useLocale();
  const id = useId();
  // The latest draft (a blur can follow a keystroke before the next render). Escape in the field discards it: the settings popover closes on
  // Escape from a document capture listener that stops the event, so this window capture listener (which runs first) resets the draft before
  // the field loses focus, and nothing typed is applied by closing.
  const draft = useRef(value); draft.current = value;
  const field = useRef<HTMLInputElement>(null), latest = useRef({ current, onChange }); latest.current = { current, onChange };
  const discard = () => { draft.current = latest.current.current === null ? '' : bpsToPercent(String(latest.current.current)); latest.current.onChange(draft.current); };
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.target !== field.current) return;
      discard();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, []);
  // Compared in exact basis points: "2,5" and "2.5" are the applied 2.5%, never a second edit.
  const commit = (next: string) => { if (priceDifferenceBps(next) !== (current === null ? '' : String(current))) onCommit(next); };
  const choose = (bps: string) => { const next = bpsToPercent(bps); draft.current = next; onChange(next); commit(next); };
  // Left as applied: the field shows the limit in use ("2.5%" for a typed "2.50").
  const leave = () => { if (priceDifferenceBps(draft.current) === String(current)) { if (draft.current !== bpsToPercent(String(current))) discard(); } else commit(draft.current); };
  // Focus leaving the whole form commits the typed draft (mouse, Tab past the presets, a closed popover); moving between the field and the
  // presets does not (a preset applies its own value).
  return <form onSubmit={event => { event.preventDefault(); commit(draft.current); }} className="inspector-form" aria-label={tr("Max price difference")}
    onBlur={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) leave(); }}>
    <LivePriceDifference live={live} text={value} applied={current === null ? null : String(current)} commit={() => commit(draft.current)} discard={discard}/>
    <label htmlFor={`${id}-slippage`}>{tr("Max price difference (%)")}</label>
    <input ref={field} id={`${id}-slippage`} type="text" value={value} onChange={event => onChange(event.target.value)} inputMode="decimal" autoComplete="off" spellCheck={false} maxLength={6}
      aria-invalid={Boolean(error) || undefined} aria-describedby={`${id}-slippage-note`}/>
    {/* The presets show the APPLIED limit as pressed (a typed draft is not applied until committed). */}
    <SlippageChoices {...auto} bps={current === null ? priceDifferenceBps(value) : String(current)} maximumBps={SWAP_SLIPPAGE_RANGE.maximum} onBpsChange={choose}/>
    {auto?.autoError && <p className="muted" role="status">{tr(auto.autoError)}</p>}
    <p id={`${id}-slippage-note`} className={error ? 'form-error' : 'muted'} role={error ? 'alert' : undefined}>{error ? tr(error)
      : current === null ? tr('No max price difference is set for this step.') : tr('Applied limit: {0}. A fresh simulation and Review use it.', priceDifferenceLabel(current))}</p>
  </form>;
}
/**
 * BUILD-FLOFI-CONVERSATIONAL-001: the selected card's own settings, opened from that card's settings control and anchored to it. It replaces the
 * former bottom "Advanced Settings" inspector with the same validated forms and commands (no parameter is lost); it is not a second panel: it
 * shows one card's settings while that card is selected and closes with Escape, its close button or a click elsewhere. While closed it stays
 * mounted but hidden (as the inspector's collapsed body was), because the card's own Review buttons submit these forms (`supplyReviewFormId`,
 * `poolReviewFormId`); hidden content is neither visible nor reachable.
 */
export function ActionSettingsPopover({ selectedId, select, open, close }: { selectedId: string; select: (id: string | null) => void; open: boolean; close(): void }) {
  const { t: tr } = useLocale();
  const popover = useRef<HTMLDivElement>(null), marker = useRef<HTMLSpanElement>(null);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number; maxWidth: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => { setTarget(document.querySelector<HTMLElement>('.build-flow-surface')); }, []);
  useLayoutEffect(() => {
    const surface = target, review = popover.current;
    if (!open) { setPosition(null); return; }
    if (!surface || !review) return;
    const anchor = () => surface.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(selectedId)}"]`);
    function place() {
      const card = anchor();
      if (!card) { close(); return; }
      const canvas = surface!.getBoundingClientRect();
      const x = Math.max(canvas.left + 8, 8), y = Math.max(canvas.top + 8, 8);
      const width = Math.max(1, Math.min(canvas.right - 8, window.innerWidth - 8) - x), height = Math.max(1, Math.min(canvas.bottom - 8, window.innerHeight - 8) - y);
      // BUILD-FLOFI-UX-FIX-003: a pending proposal's Review button is never covered by a card's settings either.
      const obstacles = [...surface!.querySelectorAll<HTMLElement>('.canvas-navigator, .canvas-primary-action, .floating-toolbox, .proposal-artifact')].map(element => element.getBoundingClientRect());
      const size = { width: Math.min(review!.offsetWidth, width), height: Math.min(review!.scrollHeight, height) }, cardBox = card.getBoundingClientRect();
      const placed = proposalReviewPosition(cardBox, size, { x, y, width, height }, obstacles);
      // The settings never cover what lies below them — the Canvas controls (Simulate/Authorize, zoom, toolbox) or their own card and its Review
      // button (on a narrow Canvas): they end above it and scroll instead.
      let maxHeight = height - (placed.y - y);
      for (const obstacle of [...obstacles, cardBox]) {
        if (placed.x < obstacle.right && placed.x + size.width > obstacle.left && placed.y < obstacle.top && placed.y + size.height > obstacle.top) maxHeight = Math.min(maxHeight, obstacle.top - 8 - placed.y);
      }
      setPosition({ left: placed.x - canvas.left, top: placed.y - canvas.top, maxWidth: width, maxHeight: Math.max(160, maxHeight) });
    }
    function outside(event: PointerEvent) {
      if (!(event.target instanceof Node) || review!.contains(event.target)) return;
      // The card's own settings control toggles the popover itself.
      if (event.target instanceof Element && event.target.closest('.composer-selected')) return;
      close();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !(event.target instanceof Node) || !review!.contains(event.target)) return;
      event.preventDefault(); event.stopPropagation();
      close(); anchor()?.querySelector<HTMLElement>('.composer-selected')?.focus({ preventScroll: true });
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(surface); observer.observe(review);
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', escape, true);
    return () => {
      observer.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true);
    };
  }, [target, selectedId, close, open]);
  const positioned = open && position !== null;
  useLayoutEffect(() => { if (positioned) popover.current?.focus({ preventScroll: true }); }, [positioned]);
  const content = <div ref={popover} hidden={!open} className="action-settings-popover inspector panel nodrag nopan nowheel" role="dialog" aria-modal="false" aria-label={tr('Action settings')} tabIndex={-1}
    style={{ ...position, visibility: position ? 'visible' : 'hidden' }} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <button type="button" className="action-settings-close quiet" aria-label={tr('Close action settings')} title={tr('Close action settings')} onClick={() => { close(); }}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
    </button>
    <ActionSettingsContent selectedId={selectedId} open={open} select={id => { select(id); if (!id) close(); }}/>
  </div>;
  return <><span ref={marker} hidden/>{target && createPortal(content, target)}</>;
}
/** The selected action's settings (every field the card's compact controls do not show), with the existing validation and commands. */
export function ActionSettingsContent(props: InspectorProps) {
  const { t: tr } = useLocale();
  const { state, context, actionSetup = null, amountInputs = {}, cryptoSelections = {}, editCanvasAmount, editCryptoSelection } = useWorkflow();
  // The Stocks card edits its configured amount and the Stock Token on either side.
  const setup = actionSetup?.id === props.selectedId && actionSetup.action === 'swap' && actionSetup.stocks ? actionSetup : null;
  const node = setup ? null : state.workflow.nodes.find(item => item.nodeId === props.selectedId && composerSummary(state.workflow, item, context).action === 'Stocks');
  const input = node ? cryptoInputOf(node) : null;
  const selection = setup?.cryptoSelection ?? (node ? cryptoSelections[node.nodeId] ?? input?.selection : null);
  if (!selection || (!setup && !node)) return <CanonicalArtifactInspector {...props}/>;
  const id = (setup?.id ?? node?.nodeId)!;
  const stockSide = selection.from === 'USDG' ? 'destination' : 'source';
  return <section className="inspector-body" aria-label={tr("Stocks settings")}>
    <h2>{tr("Stocks settings")}</h2>
    <p className="composer-editor-context">{tr("Stocks · Uniswap · ")}{tr(selection.network)}</p>
    <StocksConfiguration amount={setup ? setup.amount : amountInputs[id] ?? input?.amount ?? ''} source={selection.from} equity={(stockSide === 'source' ? selection.from : selection.to) ?? ''} onAmountChange={amount => editCanvasAmount(id, amount)}
      onEquityChange={symbol => { try { editCryptoSelection(id, selectCryptoToken(selection, stockSide, symbol)); } catch { /* not in the current catalog */ } }}/>
  </section>;
}
function CanonicalArtifactInspector({ selectedId, select, open = true }: InspectorProps) {
  const { t: tr } = useLocale();
  const { state, dispatch, context, propose, pending = null, executedNodeIds = [], review, actionSetup = null, amountInputs = {}, bridgeNetworkInputs = {}, cryptoSelections = {}, dismissProposal, editCanvasAmount, commitCanvasAmount, removeActionSetup } = useWorkflow();
  const lending=isLendingComposition(state.workflow);
  const node = state.workflow.nodes.find(item => item.nodeId === selectedId && !item.actionType.startsWith('mock-'));
  const setup = actionSetup?.id === selectedId ? actionSetup : null;
  const contributions = usePoolContributionInputs(node?.nodeId);
  const cross = useMemo(() => {
    if (!state.workflow.nodes.some(item => item.actionType === 'asset.liquidity.prepare')) return null;
    try { return validateCrossChainLiquidityWorkflow(state.workflow as unknown as Parameters<typeof validateCrossChainLiquidityWorkflow>[0]); } catch { return null; }
  }, [state.workflow]);
  const [crossInput, setCrossInput] = useState<CrossChainLiquidityInput>(emptyCrossChain);
  const swap = useMemo(() => lending?null:node && swapDetails(node, context), [node, context,lending]);
  const bridge = useMemo(() => node && bridgeDetails(node), [node]);
  const liquidity = useMemo(() => node && liquidityDetails(node, context), [node, context]);
  const template = node?.actionType.startsWith('mock-') ?? false;
  const [amount, setAmount] = useState('');
  const [slippage, setSlippage] = useState('');
  const [slippageError, setSlippageError] = useState('');
  const [bridgeSlippage, setBridgeSlippage] = useState('');
  // P03: the card and this form type into one draft over the saved position, applied to the step as it is typed (`PoolLiveDraft`).
  const savedLiquidity = liquidity && node ? savedLiquidityInput(node, context) : null;
  const liquidityInput = savedLiquidity && { ...savedLiquidity, ...contributions.draft?.position,
    ...contributions.values ? { weth: contributions.values[0]!.amount, usdc: contributions.values[1]!.amount } : {} };
  const [error, setError] = useState('');
  const cryptoInput = node && canSelectCryptoAssets(node, state.workflow) ? cryptoInputOf(node) : null;
  const crossApplied = useMemo((): CrossChainLiquidityInput | null => cross && { amount: (Number(cross.bridgeAmount) / 1e6).toString(), bridgeSlippageBps: String(cross.bridgeSlippageBps),
    swapSlippageBps: String(cross.swapSlippageBps || 50), tickLower: String(cross.tickLower), tickUpper: String(cross.tickUpper),
    recipient: cross.recipient, provider: cross.bridgeProvider, noSwap: cross.noSwap }, [cross]);
  // Each field follows its own applied value only, so an edit applied elsewhere on the step never rewrites what is being typed here.
  const appliedSlippage = swap?.slippage?.toString() ?? cryptoInput?.slippage ?? '', appliedBridgeSlippage = bridge ? String(bridge.slippageBps) : DEFAULT_SLIPPAGE, nodeId = node?.nodeId;
  useEffect(() => { setAmount(swap ? swap.amount : template && node ? amountOf(node) : ''); setError(''); }, [node, swap?.amount, template]);
  useEffect(() => { setSlippage(current => current.trim() && priceDifferenceBps(current) === appliedSlippage ? current : bpsToPercent(appliedSlippage)); setSlippageError(''); }, [nodeId, appliedSlippage]);
  useEffect(() => { setBridgeSlippage(appliedBridgeSlippage); }, [nodeId, appliedBridgeSlippage]);
  const crossKey = JSON.stringify(crossApplied);
  useEffect(() => { if (crossApplied) setCrossInput(current => sameCross(current, crossApplied) ? current : crossApplied); }, [crossKey]);
  const selection = node ? cryptoSelections[node.nodeId] ?? cryptoInput?.selection : undefined;
  const cryptoSwap = cryptoInput?.selection.action === 'swap' ? cryptoInput : null;
  const locked = Boolean(node?.lockedParameters.length);
  const deletable = canDeleteCanvasNode(state.workflow, selectedId);
  function saveAmount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!node) return;
    if (swap && amountInputs[node.nodeId] !== undefined) { setError(commitCanvasAmount(node.nodeId) ?? ''); return; }
    if (swap) {
      try { parseHumanAmount(amount, swap.from, context); setError(''); propose({ type: 'SET_SWAP_AMOUNT', nodeId: node.nodeId, amount, source: 'CANVAS', baseRevision: state.workflow.revision }); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Invalid amount'); }
    } else if (template) dispatch({ type: 'SET_AMOUNT', nodeId: node.nodeId, amount, source: 'CANVAS', baseRevision: state.workflow.revision });
  }
  /**
   * BUILD-FIX-UX-001: a slippage edit is an ordinary parameter edit of the editable workflow: validated, then applied at once (no proposal).
   * The new revision retires every quote, simulation and Review; execution still needs fresh ones and the owner's wallet signature.
   */
  function applySlippage(value: string, command: (bps: string) => Command) {
    try {
      const bps = String(parseSwapSlippageEdit(priceDifferenceBps(value))), next = command(bps), preview = editorReducer(state, next, context);
      if (preview.error) throw new Error(preview.error);
      dismissProposal(); dispatch(next); setSlippage(bpsToPercent(bps)); setSlippageError('');
    } catch (cause) { setSlippageError(slippageMessage(cause)); }
  }
  /** Whether the editor accepts a complete edit as it is. */
  const accepted = (author: () => Command) => { try { return !editorReducer(state, author(), context).error; } catch { return false; } };
  // P03: what is typed in these settings applies by itself (`LiveField`). A pause never dismisses a proposal waiting for the owner.
  const settingsCard: SettingsCard = { card: node?.nodeId ?? selectedId ?? '', open, auto: pending === null, accepts: bps => {
    const result = appliedSlippageCommand(state, node?.nodeId ?? '', bps, context, { executed: Boolean(node && executedNodeIds.includes(node.nodeId)) });
    return 'exact' in result && result.exact;
  } };
  const slippageCard = (command: (bps: string) => Command): SettingsCard => ({ ...settingsCard, accepts: bps => accepted(() => command(String(parseSwapSlippageEdit(bps)))) });
  const applyTyped = (author: () => Command) => { const command = author(); dismissProposal(); dispatch(command); setError(''); return true; };
  const swapSlippage = (bps: string): Command => ({ type: 'SET_SLIPPAGE', nodeId: node!.nodeId, slippage: bps, source: 'CANVAS', baseRevision: state.workflow.revision });
  const cryptoSlippage = (bps: string): Command => ({ type: 'SET_CRYPTO_ACTION', nodeId: node!.nodeId, input: { ...cryptoSwap!, slippage: bps }, source: 'CANVAS', baseRevision: state.workflow.revision });
  /** Only the slippage: an amount typed on the card applies as the card's own edit. */
  const bridgeCommand = (): Command => {
    const input = { amount: bridge!.amount, slippageBps: bridgeSlippage };
    createBridgeNode(node!.nodeId, input);
    return { type: 'SET_BRIDGE', nodeId: node!.nodeId, input, source: 'CANVAS', baseRevision: state.workflow.revision };
  };
  const crossCommand = (): Command => {
    createCrossChainLiquidityWorkflow(state.workflow.workflowId, state.workflow.revision + 1, crossInput);
    return { type: 'AUTHOR_CROSS_CHAIN_LIQUIDITY', input: crossInput, source: 'CANVAS', baseRevision: state.workflow.revision };
  };
  function saveBridge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!node || !bridge) return;
    const input = { slippageBps: bridgeSlippage, amount: amountInputs[node.nodeId] ?? bridge.amount };
    try { createBridgeNode(node.nodeId, input); setError(''); propose({ type: 'SET_BRIDGE', nodeId: node.nodeId, input, source: 'CANVAS', baseRevision: state.workflow.revision }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Invalid bridge parameters'); }
  }
  function saveLiquidity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!node || !liquidityInput) return;
    try { createLiquidityNode(node.nodeId, liquidityInput, context); setError(''); propose({ type: 'SET_LIQUIDITY', nodeId: node.nodeId, input: liquidityInput, source: 'CANVAS', baseRevision: state.workflow.revision }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Invalid pool parameters'); }
  }
  function saveCross(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try { propose(crossCommand()); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Invalid composition'); }
  }
  const supply = node?.actionType === 'supply';
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Aave forms below edit Aave nodes only; a Kamino Lend / Jupiter Lend step has its own settings.
  const aave = node ? lendingProtocolOf(node) === 'aave-v3' : false;
  const solanaLending = node ? solanaLendingDetails(node) : null;
  const lendingDraft = node && !lending && ['supply', 'borrow', 'repay', 'withdraw'].includes(node.actionType) ? cryptoSelections[node.nodeId] : undefined;
  const solana = node ? solanaSwapDetails(node) : null;
  const jupiterSlippage = useJupiterSlippageChoices(solana, `${node?.nodeId ?? ''}:${state.workflow.revision}`);
  // APPV2: V2's compact settings (`compact-options.tsx`); false on every existing page.
  const compactSettings = useContext(CompactOptionsContext);
  const orcaPosition = node ? solanaLiquidityDetails(node) : null;
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a node that manages an existing position is never edited as a deposit here.
  const managed = node ? workflowPositionManagement({ nodes: [node] }) : null;
  const uniPosition = node ? uniswapLiquidityDetails(node) : null;
  const routed = node ? routerDetails(node) : null, universalBridge = node ? universalBridgeDetails(node) : null;
  const label = node?.actionType === 'borrow' && !lending ? 'Borrow' : node?.actionType === 'repay' ? 'Repay' : node?.actionType === 'withdraw' ? 'Withdraw' : node?.actionType === 'asset.transfer' ? 'Send' : lending ? (node?.nodeId==='lending-supply'?'Aave Supply':node?.nodeId==='lending-borrow'?'Aave Borrow':'Uniswap Swap') : supply ? 'Supply' : solana ? 'Swap' : orcaPosition || uniPosition ? 'Liquidity position' : routed || universalBridge ? 'Bridge' : cross && node ? 'Cross-chain liquidity' : swap ? 'Swap' : bridge ? 'Bridge' : liquidity ? 'Pool' : template && node ? node.actionType.slice(5).replace(/^./, letter => letter.toUpperCase()) : 'Action';
  const canonicalSummary = node ? composerSummary(state.workflow, node, context) : setup ? setupSummary(setup, context) : null;
  const networks = node ? bridgeNetworkInputs[node.nodeId] : undefined;
  const selectedSummary = canonicalSummary && node && cryptoSelections[node.nodeId] ? { ...canonicalSummary, chain: selection!.network, provider: cryptoProfile(selection!)!.provider } : canonicalSummary;
  const summary = selectedSummary && networks ? { ...selectedSummary, chain: `${networks.source} → ${networks.destination}` } : selectedSummary;
  const displayAmount = node && amountInputs[node.nodeId] !== undefined ? `${amountInputs[node.nodeId] || '0'} ${selection?.from ?? swap?.from ?? 'USDC'}` : summary?.amount;
  const validation = node ? composerNodeState(review, node.nodeId) : null;
  // APPV2: a card's settings list the step's own checks only; the reminders that a simulation and Review come before execution (findings on its
  // quoted outputs, a required simulation — `composerNodeState`'s own split) are the stages' to state. Without V2, every finding as before.
  const findings = !validation ? [] : compactSettings ? validation.findings.filter(finding => finding.field !== 'expectedOutputs' && !/SIMULATION_REQUIRED$/.test(finding.code)) : validation.findings;
  if (!node && !setup) return null;
  return <SettingsCardContext.Provider value={settingsCard}><section className="inspector-body" aria-label={tr(setup ? `${setupSummary(setup, context).action} settings` : `${label} settings`)}>
    <h2>{tr(setup ? `${setupSummary(setup, context).action} settings` : node ? `${label} settings` : 'Settings')}</h2>
    {summary && !routed && !universalBridge && <p className="composer-editor-context">{tr(summary.action)} · {tr(summary.provider)} · {tr(withoutChainId(summary.chain))} · {tr(displayAmount)}</p>}
    {findings.length > 0 && <div className="composer-findings" aria-label={tr("Selected action checks")}>
      {findings.map(finding => <p key={`${finding.code}:${finding.field}`}><span aria-hidden="true">⚠ </span>{tr(plainFinding(finding.message))}</p>)}
    </div>}
    {setup?.action === 'pool' && !setup.cryptoSelection && <UniswapLiquidityForm key={setup.id} nodeId={setup.id} reviewFormId={poolReviewFormId(setup.id)}/>}
    {(setup?.action === 'pool' && setup.cryptoSelection || node && cryptoSelections[node.nodeId]?.action === 'pool') && <CryptoPoolForm key={`${setup?.id ?? node!.nodeId}:${setup?.cryptoSelection?.network ?? cryptoSelections[node!.nodeId]?.network}`} nodeId={setup?.id ?? node!.nodeId}/>}
    {/* P0 workflow execution: a Send's amount and recipient apply directly from its card (Enter or leaving it); no Review/Apply proposal. */}
    {node?.actionType === 'asset.transfer' && selection && <form id={supplyReviewFormId(node.nodeId)} onSubmit={event => { event.preventDefault(); setError(commitCanvasAmount(node.nodeId) ?? ''); }}><p>{tr(recipientPolicy(selection.network).kind === 'ADDRESS' ? SEND_RECIPIENT_NOTE : SELF_TRANSFER_NOTE)}</p>{error && <p role="alert">{tr(error)}</p>}</form>}
    {setup?.action === 'transfer' && <p>{tr(setup.cryptoSelection && recipientPolicy(setup.cryptoSelection.network).kind === 'ADDRESS' ? SEND_RECIPIENT_NOTE : SELF_TRANSFER_NOTE)}</p>}
    {/* P0 workflow execution: every new card (Swap, Bridge, Supply, Borrow, Repay, Withdraw, Send) applies its amount directly (Enter, or Simulate). */}
    {setup && setup.action !== 'pool' && <form className="inspector-form" aria-label={tr(`Configure ${setupSummary(setup, context).action}`)} onSubmit={event => { event.preventDefault(); setError(commitCanvasAmount(setup.id) ?? ''); }}>
      <label htmlFor="configure-action-amount">{tr("Source amount (")}{tr(setup.cryptoSelection?.from ?? (setup.action === 'swap' ? inputSymbol(setup.direction ?? 'USDC_TO_WETH') : 'USDC'))})</label>
      <TokenAmountInput id="configure-action-amount" value={setup.amount} maxLength={80} onValueChange={value => { setError(''); editCanvasAmount(setup.id, value); }}/>
      <p className="muted">{tr("Enter an amount greater than 0 to configure this action.")}</p>
      {error && <p className="form-error" role="alert">{tr(error)}</p>}
      <button type="button" className="quiet" onClick={() => { removeActionSetup(); select(null); }}>{tr("Remove step")}</button>
    </form>}
    {node ? <>
      {node.actionType==='asset.transfer'&&!selection&&<RobinhoodTransferAuthoringForm key={amountFreeKey(node)} nodeId={node.nodeId}/>}
      {/* BUILD AAVE-V3-CARD-CATALOG-FIX-001: a reserve or network chosen in the card's own picker is a Canvas draft. The card's Review submits it
          as one SET_CRYPTO_ACTION proposal (the new reserve's registry identity and the amount typed for it); the settings forms below edit
          the saved reserve and would propose the old one. */}
      {lendingDraft && <form id={supplyReviewFormId(node.nodeId)} className="inspector-form" aria-label={tr(`Apply ${label} change`)} onSubmit={event => { event.preventDefault(); setError(commitCanvasAmount(node.nodeId) ?? ''); }}>
        <p className="muted">{tr('{0} on {1}: enter the amount in {0} on the card. A new Simulation and Review follow.', lendingDraft.from, lendingDraft.network)}</p>
        {error && <p role="alert">{tr(error)}</p>}
      </form>}
      {solanaLending && <SolanaLendingSettings key={amountFreeKey(node)} nodeId={node.nodeId}/>}
      {!lendingDraft&&aave&&node.actionType==='withdraw'&&<WithdrawAuthoringForm key={amountFreeKey(node)} nodeId={node.nodeId} reviewFormId={supplyReviewFormId(node.nodeId)}/>}
      {!lendingDraft&&aave&&node.actionType==='repay'&&<RepayAuthoringForm key={amountFreeKey(node)} nodeId={node.nodeId} reviewFormId={supplyReviewFormId(node.nodeId)}/>}
      {lending&&<LendingNodeEditor key={node.nodeId} nodeId={node.nodeId} {...(supply || node.actionType === 'borrow' ? { reviewFormId: supplyReviewFormId(node.nodeId) } : {})}/>}
      {!lending&&!lendingDraft&&aave&&node.actionType==='borrow'&&<BorrowAuthoringForm key={amountFreeKey(node)} nodeId={node.nodeId} reviewFormId={supplyReviewFormId(node.nodeId)}/>}
      {!lending && !lendingDraft && aave && supply && <SupplyAuthoringForm key={amountFreeKey(node)} nodeId={node.nodeId} reviewFormId={supplyReviewFormId(node.nodeId)}/>}
      {solana && !cryptoSwap && <><p className="muted">{tr(solana.network)} {tr(solanaSideShown(solana.from))} → {tr(solanaSideShown(solana.to))}{tr(" via ")}{tr(solanaSwapLabels(solana.network).provider)}{tr(solanaSwapLabels(solana.network).testTokens ? ' · valueless test tokens' : '')}{tr(" · simulate for a live quote. Changes require review.")}</p><SolanaSwapForm key={amountAndSlippageFreeKey(node)} nodeId={node.nodeId}/></>}
      {cryptoSwap && selection && <form className="inspector-form" aria-label={tr("Swap amount")} onSubmit={event => { event.preventDefault(); setError(commitCanvasAmount(node.nodeId) ?? ''); }}>
        <label>{tr("Input amount (")}{tr(selection.from)})<TokenAmountInput value={amountInputs[node.nodeId] ?? cryptoSwap.amount} aria-invalid={Boolean(error) || undefined} onValueChange={value => { setError(''); editCanvasAmount(node.nodeId, value); }}/></label>
      </form>}
      {cryptoSwap && selection && node.userConstraints.some(constraint => constraint.kind === 'MAXIMUM_SLIPPAGE_BPS') && <SlippageField live={slippageCard(cryptoSlippage)} auto={jupiterSlippage} value={slippage} current={Number(cryptoSwap.slippage)} error={slippageError} onChange={value => { setSlippageError(''); setSlippage(value); }}
        onCommit={value => applySlippage(value, cryptoSlippage)}/>}
      {/* BUILD-FLOFI-UX-FIX-003: a bridge's settings are only what its card does not edit (recipient, routing, slippage), without protocol text. */}
      {/* PR #254 follow-up: keyed by the step apart from its slippage, which these settings apply at once (`settingsKeyOf`). */}
      {/* APPV2: in V2 these settings apply as they change (no "Review bridge change"); `compactSettings` is V2's own context. */}
      {universalBridge && <UniversalBridgeForm options direct={compactSettings} key={settingsKeyOf(node!)} nodeId={node!.nodeId}/>}
      {routed && <RouterForm options direct={compactSettings} key={settingsKeyOf(node)} nodeId={node.nodeId}/>}
      {uniPosition && !cryptoSelections[node.nodeId] && <><p className="muted">{tr(uniPosition.network)}{tr(" USDC / WETH via ")}{tr(uniPosition.provider)}{tr(" · fee 0.05% · test tokens · simulate against the live pool. Changes require review.")}</p><UniswapLiquidityForm key={node.nodeId} nodeId={node.nodeId} reviewFormId={poolReviewFormId(node.nodeId)}/></>}
      {managed && <p className="muted">{tr(liquidityPositionOperationPhrase(managed.protocol, managed.management.operation, managed.management.close))}{managed.management.partBps !== null ? ` · ${managed.management.partBps / 100}%` : ''}{' · '}{tr("Prepared from your position. Change it from the Dashboard or in chat; Simulate shows the exact Review.")}</p>}
      {orcaPosition && !managed && !cryptoSelections[node.nodeId] && <><p className="muted">{tr(orcaPosition.network)}{tr(orcaPosition.network === 'Solana Devnet' ? " SOL / devUSDC via " : " SOL / USDC via ")}{tr(orcaPosition.provider)}{tr(orcaPosition.network === 'Solana Devnet' ? " · valueless test tokens · simulate against the live pool. Changes require review." : " · real funds · simulate against the live pool. Changes require review.")}</p><SolanaLiquidityForm key={node.nodeId} nodeId={node.nodeId} reviewFormId={poolReviewFormId(node.nodeId)}/></>}
      {cross && <p className="muted">{tr("Base USDC → Arbitrum USDC → ")}{tr(cross.noSwap ? 'one-sided' : 'calculated partial swap →')}{tr(" Uniswap v3 position. Each boundary requires fresh review and reconciliation.")}</p>}
      {template && <p className="muted">{tr("Template only. No provider quote or financial execution is available for this action.")}</p>}
      {swap && !cryptoSwap && <p className="muted">{tr(node.chainId === 'eip155:84532' ? 'Base Sepolia' : node.chainId === 'eip155:11155111' ? 'Ethereum Sepolia' : 'Base')} {tr(swap.from)} → {tr(swap.to)}{tr(" · simulate for a quote. Changes require review.")}</p>}
      {bridge && <p className="muted">{tr("Base → Optimism USDC. A fresh quote and review are required after changes.")}</p>}
      {liquidity && <p className="muted">{tr("Base WETH/USDC position. Pool conditions require separate simulation.")}</p>}
      {(swap && !cryptoSwap || template) && <form onSubmit={saveAmount} className="inspector-form"><label htmlFor="sample-amount">{tr(swap ? `Input amount (${swap.from})` : 'Sample amount')}</label>
        <TokenAmountInput id="sample-amount" value={node ? amountInputs[node.nodeId] ?? amount : amount} onValueChange={value => swap && node ? editCanvasAmount(node.nodeId, value) : setAmount(value)} inputMode={swap ? 'decimal' : 'numeric'} maxLength={swap ? 80 : 78} disabled={locked} aria-invalid={Boolean(error)}/>
        {node && canEditCanvasAmount(node, context, state.workflow) ? null
          : <button type="submit" disabled={locked || (node ? amountInputs[node.nodeId] ?? amount : amount) === (swap ? swap.amount : node ? amountOf(node) : '')}>{tr(swap ? 'Review amount change' : 'Save parameter')}</button>}</form>}
      {swap && !cryptoSwap && <SlippageField live={slippageCard(swapSlippage)} value={slippage} current={swap.slippage} error={slippageError} onChange={value => { setSlippageError(''); setSlippage(value); }} onCommit={value => applySlippage(value, swapSlippage)}/>}
      {bridge && <form onSubmit={saveBridge} className="inspector-fields"><label>{tr("USDC amount")}<TokenAmountInput value={amountInputs[node.nodeId] ?? bridge.amount} onValueChange={value => editCanvasAmount(node.nodeId, value)}/></label>
        <label>{tr("Maximum slippage (bps)")}<input type="text" inputMode="numeric" value={bridgeSlippage} onChange={event => setBridgeSlippage(event.target.value)}/></label>
        <LiveField card={node.nodeId} draft={bridgeSlippage === appliedBridgeSlippage ? null : bridgeSlippage} valid={accepted(bridgeCommand)} auto={settingsCard.auto} open={open} commit={() => applyTyped(bridgeCommand)} discard={() => setBridgeSlippage(appliedBridgeSlippage)}/><button type="submit">{tr("Review bridge change")}</button></form>}
      {liquidityInput && !cryptoSelections[node.nodeId] && <form id={poolReviewFormId(node.nodeId)} onSubmit={saveLiquidity} className="inspector-fields">{([
        ['weth', 'Maximum WETH'], ['usdc', 'Maximum USDC'], ['minimumWeth', 'Minimum WETH'], ['minimumUsdc', 'Minimum USDC'],
        ['tickLower', 'Lower tick'], ['tickUpper', 'Upper tick'], ['recipient', 'Recipient'],
      ] as const).map(([key, title]) => <label key={key}>{tr(title)}<input type="text" value={liquidityInput[key]} onChange={event => {
        if (key === 'weth' || key === 'usdc') contributions.edit(key === 'weth' ? 0 : 1, event.target.value);
        else contributions.set({ position: { ...contributions.draft?.position, [key]: event.target.value } });
      }}/></label>)}</form>}
      {!lending && !cross && !swap && !bridge && !liquidity && !template && !supply && !solana && !uniPosition && !routed && !universalBridge && !solanaLending && !compactSettings && <p className="muted">{tr("This step is configured through its workflow review.")}</p>}
      {error && <p role="alert" className="form-error">{tr(error)}{tr(". Check the parameters and try again.")}</p>}
      <div className="inspector-actions">{(swap || template) && <button type="button" onClick={() => dispatch({ type: 'LOCK', nodeId: node.nodeId, locked: !locked, source: 'CANVAS', baseRevision: state.workflow.revision })}>{tr(locked ? 'Unlock amount' : 'Lock amount')}</button>}
        <button type="button" className="quiet" disabled={!deletable} onClick={() => { dispatch({ type: 'REMOVE', nodeId: node.nodeId, source: 'CANVAS', baseRevision: state.workflow.revision }); select(null); }}>{tr("Remove step")}</button></div>
    </> : null}
    {cross && node && <form className="inspector-fields" onSubmit={saveCross} aria-label={tr("Compose cross-chain liquidity")}>
      <p className="eyebrow">{tr("BASE → ARBITRUM · UNISWAP V3")}</p>
      {/* A new LP recipient never applies on a pause: it waits for the form's own Review, or for Simulate. */}
      <LiveField card={node.nodeId} draft={!crossApplied || sameCross(crossInput, crossApplied) ? null : JSON.stringify(crossInput)} valid={accepted(crossCommand)} auto={settingsCard.auto && crossInput.recipient === crossApplied?.recipient}
        open={open} commit={() => applyTyped(crossCommand)} discard={() => { if (crossApplied) setCrossInput(crossApplied); }}/>
      <label>{tr("Source USDC amount")}<input value={crossInput.amount} onChange={e => setCrossInput(v => ({ ...v, amount: normalizeAmountEntry(e.target.value) }))} inputMode="decimal" /></label>
      <label>{tr("Bridge provider")}<select value={crossInput.provider} onChange={e => setCrossInput(v => ({ ...v, provider: e.target.value as CrossChainLiquidityInput['provider'] }))}><option value="lifi.rest">{tr("LI.FI")}</option><option value="across.direct">{tr("Across direct")}</option></select></label>
      <label>{tr("Bridge slippage (bps)")}<input value={crossInput.bridgeSlippageBps} onChange={e => setCrossInput(v => ({ ...v, bridgeSlippageBps: e.target.value }))} inputMode="numeric" /></label>
      <label>{tr("Destination swap slippage (bps)")}<input value={crossInput.swapSlippageBps} onChange={e => setCrossInput(v => ({ ...v, swapSlippageBps: e.target.value }))} inputMode="numeric" /></label>
      <label>{tr("Lower tick")}<input value={crossInput.tickLower} onChange={e => setCrossInput(v => ({ ...v, tickLower: e.target.value }))} inputMode="numeric" /></label>
      <label>{tr("Upper tick")}<input value={crossInput.tickUpper} onChange={e => setCrossInput(v => ({ ...v, tickUpper: e.target.value }))} inputMode="numeric" /></label>
      <label>{tr("LP recipient")}<input value={crossInput.recipient} onChange={e => setCrossInput(v => ({ ...v, recipient: e.target.value.toLowerCase() }))} autoComplete="off" /></label>
      <label><input type="checkbox" checked={crossInput.noSwap} onChange={e => setCrossInput(v => ({ ...v, noSwap: e.target.checked }))} />{tr(" No swap (USDC-only range)")}</label>
      <button type="submit">{tr("Review ")}{tr(cross ? 'composition change' : 'cross-chain composition')}</button>
      <p className="muted">{tr("A destination ETH balance is required for gas. Split amounts are computed from the reconciled bridge output and observed pool state.")}</p>
    </form>}
  </section></SettingsCardContext.Provider>;
}

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step's own settings — its protocol and market (card drafts, applied like
 * any card edit), its amount, FULL repay / withdraw and its position (the owner's DEFAULT position in that market, resolved and bound at Simulate,
 * or an explicit one), with the market's protocol-native facts. Mode and position apply at once as one ordinary edit of the saved step (a new
 * revision: earlier simulations and Reviews are retired); nothing here signs or sends. The Aave forms never open for these steps.
 */
function SolanaLendingSettings({ nodeId }: { nodeId: string }) {
  const { t: tr } = useLocale();
  const { state, context, dispatch, dismissProposal, amountInputs = {}, cryptoSelections = {}, editCanvasAmount, commitCanvasAmount, editCryptoSelection } = useWorkflow();
  const node = state.workflow.nodes.find(item => item.nodeId === nodeId);
  const saved = node ? solanaLendingDetails(node) : null, input = node ? cryptoInputOf(node) : null;
  const selection = cryptoSelections[nodeId] ?? input?.selection;
  // Opening the step's settings reads its protocol's markets afresh (as the card's picker does); the facts say when they age past 2 minutes.
  const live = useSolanaLendingMarkets(selection?.protocol, true, true);
  const savedPosition = saved && saved.position !== 'DEFAULT' ? saved.position : '';
  const [explicit, setExplicit] = useState(Boolean(savedPosition));
  const [position, setPosition] = useState(savedPosition);
  const [error, setError] = useState('');
  // The field the current error belongs to (amount or position), so that field is marked invalid and described by the error.
  const [errorOn, setErrorOn] = useState<'amount' | 'position' | 'mode' | null>(null);
  const errorId = useId();
  if (!node || !saved || !input || !selection?.protocol || !selection.market) return null;
  const protocol = selection.protocol, action = saved.action, marketId = selection.market;
  const editable = canSelectCryptoAssets(node, state.workflow), drafted = Boolean(cryptoSelections[nodeId] || amountInputs[nodeId] !== undefined);
  const options = solanaLendingMarketOptions(protocol, action), current = options.find(option => option.marketId === marketId) ?? null;
  // One catalog for the facts below: while the first read is in flight nothing is claimed (neither facts nor "unavailable").
  const catalog = solanaLendingCardCatalog(action, protocol, live), facts = catalog.entries.find(entry => entry.marketId === marketId) ?? null;
  const full = saved.mode === 'FULL', earn = current?.product === 'JUPITER_EARN';
  /** One ordinary edit of the saved step (mode or position), checked by the reducer first; a refused change keeps the step as it is. */
  function apply(change: Parameters<typeof solanaLendingSettingsInput>[1]) {
    try {
      const command: Command = { type: 'SET_CRYPTO_ACTION', nodeId, input: solanaLendingSettingsInput(input!, change), source: 'CANVAS', baseRevision: state.workflow.revision };
      const preview = editorReducer(state, command, context);
      if (preview.error) throw new Error(preview.error);
      dismissProposal(); dispatch(command); setError('');
    } catch (cause) { setError(canvasAmountMessage(cause, saved!.network)); setErrorOn('position' in change ? 'position' : 'mode'); }
  }
  const invalid = (field: 'amount' | 'position') => error && errorOn === field ? { 'aria-invalid': true as const, 'aria-describedby': errorId } : {};
  const choosePosition = (address: string | null) => apply({ position: address });
  return <section className="inspector-form solana-lending-settings" aria-label={tr('Lending settings')}>
    <fieldset className="inspector-fields">
      <legend>{tr('Lending protocol')}</legend>
      <div className="composer-pool-mode" role="group" aria-label={tr('Lending protocol')}>
        {lendingProtocols(action, saved.network).map(option => <button key={option.id} type="button" aria-pressed={option.id === protocol} disabled={!editable}
          onClick={() => { if (option.id !== protocol) { setError(''); editCryptoSelection(nodeId, selectCryptoProtocol(selection, option.id)); } }}>{tr(option.label)}</button>)}
      </div>
    </fieldset>
    <label>{tr('Lending market')}
      <select value={marketId} disabled={!editable} onChange={event => { setError(''); try { editCryptoSelection(nodeId, selectCryptoMarket(selection, event.target.value)); } catch { /* not a market of this protocol */ } }}>
        {options.map(option => <option key={option.marketId} value={option.marketId}>{`${option.asset.symbol} · ${solanaMarketName({ product: option.product,
          pair: option.collateral && option.debt ? [option.collateral.symbol, option.debt.symbol] : null }, tr)}`}</option>)}
      </select>
    </label>
    <form className="inspector-form" aria-label={tr('Lending amount')} onSubmit={event => { event.preventDefault(); setError(commitCanvasAmount(nodeId) ?? ''); setErrorOn('amount'); }}>
      <label htmlFor={`${nodeId}-solana-lending-amount`}>{full && action === 'repay' ? tr('Maximum to repay ({0})', selection.from) : full && action === 'withdraw' ? tr('Expected amount ({0})', selection.from)
        : tr('Amount ({0})', selection.from)}</label>
      <TokenAmountInput id={`${nodeId}-solana-lending-amount`} value={amountInputs[nodeId] ?? input.amount} maxLength={80} disabled={!editable} {...invalid('amount')}
        onValueChange={value => { setError(''); editCanvasAmount(nodeId, value); }}/>
    </form>
    {(action === 'repay' || action === 'withdraw') && <label className="inspector-check">
      <input type="checkbox" checked={full} disabled={!editable || drafted} onChange={event => apply({ amountMode: event.target.checked ? 'FULL' : null })}/>
      {action === 'repay' ? tr('Repay the whole debt (the amount above is the most this step may spend)')
        : tr('Withdraw everything (only when the position has no debt; the amount above is what you expect to receive)')}
    </label>}
    {earn ? <p className="muted">{tr('A Jupiter Lend Earn deposit has no position: it is held as Earn shares by the connected wallet.')}</p>
      : <fieldset className="inspector-fields">
        <legend>{tr('Position')}</legend>
        <label className="inspector-check"><input type="radio" name={`${nodeId}-solana-lending-position`} checked={!explicit} disabled={!editable || drafted}
          onChange={() => { setExplicit(false); setPosition(''); if (savedPosition) choosePosition(null); }}/>{tr('Your position in this market (found and bound at Simulate)')}</label>
        <label className="inspector-check"><input type="radio" name={`${nodeId}-solana-lending-position`} checked={explicit} disabled={!editable || drafted}
          onChange={() => setExplicit(true)}/>{tr('A specific position address')}</label>
        {explicit && <form onSubmit={event => { event.preventDefault(); if (position.trim() && position.trim() !== savedPosition) choosePosition(position.trim()); }}>
          <input type="text" aria-label={tr('Position address')} value={position} maxLength={44} autoComplete="off" spellCheck={false} disabled={!editable || drafted} {...invalid('position')}
            onChange={event => { setError(''); setPosition(event.target.value); }}
            onBlur={() => { if (position.trim() && position.trim() !== savedPosition) choosePosition(position.trim()); }}/>
          <p className="muted">{tr('Simulate checks that this position belongs to the connected wallet and to this market.')}</p>
        </form>}
      </fieldset>}
    {drafted && <p className="muted">{tr('Apply or cancel the card\u2019s change before changing the amount mode or the position.')}</p>}
    {catalog.state === 'LOADING' ? <p className="muted" role="status">{tr('Reading the {0} markets…', solanaLendingProtocolLabel(protocol) ?? protocol)}</p>
      : facts && <SolanaLendingMarketFacts entry={facts} onRefresh={live?.retry}/>}
    {error && <p id={errorId} className="form-error" role="alert">{tr(error)}</p>}
  </section>;
}

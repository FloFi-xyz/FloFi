// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import type { PrivateGraph } from './cloak-workflow';
import { canvasState, usePrivateMode } from '../appv2/canvas-state';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { useLocale } from '../i18n/locale';

import Image from 'next/image';
import type { WalletEnvironment } from '../wallet/environment';
import { JUPITER_SOLANA_MAINNET, ORCA_WHIRLPOOLS_DEVNET } from '@defi-workflow-engine/action-registry';
import {isLendingComposition, UNIVERSAL_NETWORKS, BITCOIN_ORIGIN_RELAY_OUTPUTS, UNIVERSAL_BITCOIN_ORIGIN_DESTINATIONS, isUniversalAccountSource, type UniversalSourceNetworkKey} from '@defi-workflow-engine/workflow-contracts';
import {lendingDetails,lendingCanvasEdges} from '../domain/lending-authoring';
import {useBuild009Wallet} from '../state/build009-wallet-store';
import { useOptionalJupiter } from '../state/jupiter-store';
import { transferCardLabel, transferDetails } from '../domain/robinhood-transfer-authoring';
import { checkRecipient, recipientPolicy } from '../domain/recipient-address';
import { lendingAmountLabel, lendingNodeAsset, lendingReservesFor } from '../domain/supply-authoring';
import { lendingCardFunding } from '../domain/lending-card-catalog';
import { lazy, Suspense, Fragment, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ReactFlow, Panel, getNodesBounds, Background, Handle, NodeToolbar, Position, useNodesInitialized, useNodesState, useReactFlow, useStore, useStoreApi, useUpdateNodeInternals, type Node, type Edge, type NodeChange, type NodeProps, type ReactFlowState, type FinalConnectionState, type Viewport, MarkerType } from '@xyflow/react';
import { MOCKED_CHAIN_PROFILE, type Symbol } from '@defi-workflow-engine/reference-linter';
import { amountOf } from '../domain/commands';
import { bridgeDetails } from '../domain/bridge-authoring';
import { directions, inputSymbol, outputSymbol, formatHumanAmount, swapDetails, SWAP_ACTION } from '../domain/swap-authoring';
import { solanaSwapDetails, solanaSwapLabels, solanaSideShown } from '../domain/jupiter-authoring';
import { solanaLiquidityDetails } from '../domain/solana-liquidity-authoring';
import { uniswapLiquidityDetails } from '../domain/uniswap-liquidity-authoring';
import { routerChainChoices, routerDetails, routerNetworkOfInput, routerTokensOf, ROUTER_NETWORK_OPTIONS, ROUTER_ROUTING_LABEL } from '../domain/router-authoring';
import { useWorkflow } from '../state/workflow-store';
import { editorReducer, resolveCanvasRemoval } from '../domain/editor';
import { DRAFT_STEP_NOT_READY, EARLIER_DRAFT_FIRST, settleDraftConnection, checkConnection, connectionEnd, handleHitScale } from '../domain/canvas-connect';
import { AUTOMATION_CARD_ID, useCanvasAutomation } from '../state/canvas-automation';
import { AutomationCardNode } from './canvas-automation-card';
import { AutomationShortcut } from '../appv2/automation-shortcut';
import { CANVAS_ACTIONS, canvasAddCommand, type CanvasAction } from '../domain/canvas-authoring';
import { BATCH_PAYMENT_MAX_RECIPIENTS, BATCH_PAYMENT_MIN_RECIPIENTS, BATCH_PAYMENT_BITCOIN_NETWORK, BATCH_PAYMENT_NETWORKS, BATCH_PAYMENT_SOLANA_NETWORK, batchPaymentAssetChoices, batchPaymentChain,
  batchPaymentNetworkChange, batchDraftWithSavedAsset, checkBatchPaymentDraft, defaultBatchPaymentDraft, savedBatchPayment, type BatchPaymentInput } from '../domain/batch-payment-authoring';
import type { BatchPaymentCardData } from './batch-payment-fields';
import { activeNetworkScope, isTestNetwork, mainnetCounterpart, testNetworkTemplate, workflowTestNetworks } from '../domain/network-scope';
import { walletChainRef } from '../wallet/evm-networks';
import { shellChainLabel } from '../domain/product-shell';
import { WorkflowMoreMenu, WorkflowName } from './workflow-name';
import { DarkSpotlight } from './dark-spotlight';
import { CANVAS_BACKGROUND, CANVAS_GESTURES, CANVAS_PRO_OPTIONS, CanvasNavigator, CanvasWheelNavigation } from './canvas-navigator';
import { PanelRevealer, PanelRevealProvider } from './canvas-panel-reveal';
import { WorkflowEditReview, workflowEditProposalVisible } from './workflow-edit-review';
import { CardHeadToolsContext, ComposerCard, supplyReviewFormId, poolReviewFormId, poolProposalTarget, type CardDestination, type CardRecipient, type ComposerCardData } from './composer-card';
import { setTransferMessage, useTransferMessages, useTransferMessagesAvailable } from '../state/transfer-message-draft';
import { transferMessageKey } from '../domain/transfer-message';
import { destinationsOn, checkDestinationAddress, destinationEcosystemOf, destinationLabel } from '../domain/destination-wallet';
import { localizedProvider, resolvedAddress, retryAccountWallets, useDestinationWallets } from '../state/destination-wallets';
import { loadSavedRecipients, useSavedRecipients } from '../state/saved-recipients-store';
import { canEditCanvasAmount, canvasAmountCommand, setupSummary, bridgePairLabel, bridgeSetupNetworks, invertCanvasBridgeNetworks, type CanvasBridgeNetworks, universalCanvasNetworks } from '../domain/canvas-action-setup';
import { universalCanvasPair, universalKeyOfCanvasLabel, universalFeaturedAssets, universalBridgeDetails, resolveUniversalAsset, defaultUniversalInputAsset, UNIVERSAL_CANVAS_LABEL } from '../domain/universal-bridge-authoring';
import { ActionIcon } from './action-icon';
import { ensureNetworkCatalog, useNetworkCatalog } from '../state/asset-catalog-store';
import { CATALOG_NETWORK_IDENTITIES } from '../domain/network-registry';
import { bridgeNetworksFor, inheritedAmount, pairProvenance, PROVENANCE_MESSAGES, reusableOutput, stepProvenance, terminalStep } from '../domain/workflow-propagation';
import { knownLiveEstimate } from '../state/build-estimate';
import { counterpartSelection, invertCryptoSelection, cryptoInputOf, followOnSelectionFrom, cryptoNetworks, newCardProfile, solanaOnlyLendingStart, cryptoSelectionOf, cryptoProfile, cryptoTokenOptions, selectCryptoNetwork, selectCryptoToken, canSelectCryptoAssets, lendingAction, lendingMarketChoices, lendingProtocols, selectCryptoMarket, selectCryptoProtocol, type CryptoSelection, type CryptoAction } from '../domain/crypto-action-picker';
import { solanaLendingDetails, solanaLendingMarketOption } from '../domain/solana-lending-authoring';
import { actionReviewValue, amountEditNeedsReview, FOLLOW_ON_SELECTION_MESSAGES, keptBridgeRecipient, type CanvasActionSetup } from '../domain/canvas-action-setup';
import { WorkflowControl } from './canvas-step-action';
import { EDGE_STROKE, NodeActions, SimulateWorkflowCanvas } from './simulate-workflow-canvas';
import { CANVAS_VISUAL_LABEL, canvasExecutionFor, edgeExecution, type CanvasExecution } from '../domain/canvas-execution';
import { composerActions, composerSummary, composerNodeState, composerConnections, singleAmountProposalTarget, solanaLendingAmountKind, solanaLendingDetailLine } from '../domain/composer-presentation';
import { canDeleteCanvasEdge, canDeleteCanvasNode, isTextEntry } from '../domain/canvas-keyboard';
import { CANVAS_CLEARANCE, defaultCanvasPosition, shownCanvasPositions, readToolboxMode, saveToolboxMode, shownToolboxMode, type ToolboxMode } from '../domain/canvas-layout';
import { canvasCardParams } from '../domain/canvas-card-summary';
import { canvasCardStatus, editorStateDetail, hasCanvasDraft, EDITOR_STATE_LABEL, type EditorOverview } from '../domain/editor-overview';
import { CANVAS_FOCUS_EVENT, CANVAS_HIGHLIGHT_EVENT } from './editor-overview-panel';
import { CANVAS_EDGE_LABEL, edgeAccessibleLabel, edgeLabel } from './canvas-edge-style';
import { canvasMarquee, marqueeIntersects } from '../domain/canvas-marquee';
import { planCanvasDuplicate } from '../domain/editor-history';
import { EditorNetworkChips, useEditorStepper } from './editor-chrome';
import type { Workflow } from '../domain/initial-workflow';
import { holdTyping, type TypingHold } from '../domain/typing-hold';
import { takenFromPlan } from '../state/derived-amounts';
import { canvasViewportFor, canvasViewportSignature, SIMULATION_VIEWPORT, type CanvasViewportInputs } from '../domain/mode-a';

export type CrossChainRuntimeStatus = 'Completed' | 'Failed' | 'Recovery required' | 'Pending';
const crossChainRuntime = new Map<string, Readonly<Record<string, CrossChainRuntimeStatus>>>();
export function setCrossChainCanvasRuntime(workflowId: string, revision: number, statuses: Readonly<Record<string, CrossChainRuntimeStatus>>) {
  const key = `${workflowId}:${revision}`;
  crossChainRuntime.set(key, statuses);
  window.dispatchEvent(new CustomEvent('gryloo:cross-chain-runtime', { detail: key }));
}
export type SimulationOverlay = { readonly symbol: Symbol; readonly expected: string; readonly minimum: string };
/** `solana`/`solanaKind`/`solanaProvider` mark a live-provider runtime card (Solana runtimes and the Base Sepolia Uniswap position). */
type CardData = { overview?: boolean; lending?: boolean; title: string; amount: string; runtime?: CrossChainRuntimeStatus; locked: boolean; selected: boolean; supply: boolean; chain?: string; risk?: string; swap: boolean; solana?: boolean; solanaKind?: string; solanaProvider?: string; bridge: boolean; liquidity: boolean; composition: boolean; bridgeSwap: boolean; across: boolean; crossChain: boolean; preparation: boolean;
  simulate?: { expected: string; minimum: string } | null };
function WorkflowCard({ id, data }: NodeProps) {
  const { t: tr } = useLocale();
  if (data.composer) return <><ComposerCard data={data as ComposerCardData}/><NodeActions><WorkflowControl id={id}/></NodeActions></>;
  const card = data as CardData;
  if (card.overview) return <div className="flow-card">
    <Handle type="target" position={card.lending ? Position.Top : Position.Left} isConnectable={false}/>
    <span className="flow-card-kind">{tr(card.chain)}{tr(card.supply ? ' · AAVE V3' : card.solanaProvider ? ` · ${card.solanaProvider}` : '')}</span>
    <strong>{tr(card.title)}</strong><span className="numeric">{tr(card.amount)}</span>
    {card.risk && <span className="flow-card-risk">{tr(card.risk)}</span>}
    <Handle type="source" position={card.lending ? Position.Bottom : Position.Right} isConnectable={false}/>
  </div>;
  if(card.lending)return <div className={`flow-card ${card.selected?'active':''}`}>
    <Handle type="target" position={Position.Top} isConnectable={false}/>
    <span className="flow-card-kind">{tr("BASE SEPOLIA · ")}{tr(card.swap?'UNISWAP V3':'AAVE V3')}</span>
    <strong>{tr(card.title)}</strong><span className="numeric">{tr(card.amount)}</span>
    <small>{tr(card.swap?'Borrowed USDC flows into Swap':'Select to edit · simulate before review')}</small>
    <Handle type="source" position={Position.Bottom} isConnectable={false}/>
  </div>;
  if (card.simulate !== undefined) {
    return <div className={`flow-card simulated ${card.swap ? 'swap' : ''}`}>
      {((card.bridgeSwap && card.swap) || (!card.swap && !card.bridge && (!card.liquidity || card.composition))) && <Handle type="target" position={Position.Left} isConnectable={false} />}
      <span className="flow-card-kind">{tr(card.supply ? 'BASE SEPOLIA · AAVE V3' : card.crossChain ? (card.bridge ? 'BASE → ARBITRUM · BRIDGE' : 'ARBITRUM · COMPOSED STEP') : card.bridgeSwap ? (card.bridge ? 'BASE → ARBITRUM · BRIDGE ROUTE' : 'ARBITRUM · DESTINATION SWAP') : card.bridge ? 'BASE → OPTIMISM · BRIDGE ROUTE' : card.liquidity ? 'BASE · LIQUIDITY UNOBSERVED' : card.solana ? card.solanaKind ?? 'SOLANA' : card.swap ? (card.simulate ? 'BASE · MOCKED OUTPUT' : 'BASE · NO CURRENT OUTPUT') : 'MOCK ACTION')}</span>
      <strong>{tr(card.title)}</strong><span className="numeric">{tr(card.amount)}</span>
      {card.swap && card.simulate ? <>
        <span className="mocked-value" data-mocked-value=""><span>{tr("Expected ")}{tr(card.simulate.expected)}</span><span className="mocked-tag">{tr("MOCKED · ")}{tr(MOCKED_CHAIN_PROFILE.rateLabel)}</span></span>
        <span className="mocked-value" data-mocked-value=""><span>{tr("Minimum ")}{tr(card.simulate.minimum)}</span><span className="mocked-tag">{tr("MOCKED · ")}{tr(MOCKED_CHAIN_PROFILE.rateLabel)}</span></span>
      </> : <small>{tr(card.supply ? 'BASE SEPOLIA · AAVE V3' : card.crossChain ? 'MOCKED composed simulation · actual outputs require reconciliation' : card.across ? 'Direct Across quote in bridge review' : card.bridge ? 'Live LI.FI route in bridge review' : card.liquidity ? 'Use the isolated fork liquidity simulation' : card.solana ? `Live ${card.solanaProvider ?? ''} quote in the simulation` : card.swap ? 'Generate mocked artifacts to see outputs' : 'Not simulated (mock action)')}</small>}
      {((card.bridgeSwap && card.bridge) || (!card.liquidity && !card.bridge && (!card.swap || card.composition))) && <Handle type="source" position={Position.Right} isConnectable={false} />}
    </div>;
  }
  return <div className={`flow-card ${card.selected ? 'active' : ''}`}>
    <Handle type="target" position={Position.Left} isConnectable={!card.composition && !card.supply} />
    <span className="flow-card-kind">{tr(card.supply ? 'BASE SEPOLIA · AAVE V3' : card.crossChain ? (card.bridge ? 'BASE → ARBITRUM · BRIDGE' : card.preparation ? 'ARBITRUM · CALCULATED SPLIT' : card.liquidity ? 'ARBITRUM · UNISWAP V3' : 'ARBITRUM · DESTINATION SWAP') : card.bridgeSwap ? (card.bridge ? 'BASE → ARBITRUM · UNQUOTED BRIDGE' : 'ARBITRUM · UNQUOTED SWAP') : card.bridge ? 'BASE → OPTIMISM · UNQUOTED BRIDGE' : card.composition && card.liquidity ? 'BASE · POSITION' : card.liquidity ? 'BASE · UNQUOTED POSITION' : card.solana ? card.solanaKind ?? 'SOLANA' : card.swap ? `${card.chain ?? 'Base'} · SWAP` : 'WORKFLOW ACTION')}</span>
    <strong>{tr(card.title)}</strong><span className="numeric">{tr(card.amount)}</span>
    <small>{tr(card.supply ? 'Select to edit · simulate before review' : card.crossChain && card.runtime ? `Runtime: ${card.runtime}` : card.crossChain ? 'Select to review · non-atomic boundaries' : card.across ? 'Review route availability in the simulation' : card.bridge ? 'Review the route in the simulation' : card.composition && card.liquidity ? 'Receives the linked WETH output' : card.liquidity ? 'Select to configure the position' : card.solana ? 'Select to edit · simulate for a live quote' : card.swap ? 'Select to edit · simulate before review' : card.locked ? 'Amount locked' : 'Select to configure')}</small>
    {card.risk && <span className="flow-card-risk">{tr(card.risk)}</span>}
    <Handle type="source" position={Position.Right} isConnectable={!card.composition && !card.supply} />
  </div>;
}
const PrivateEntry = process.env.FLOFI_CLOAK_REVISION ? lazy(() => import('../appv2/private-entry')) : null;
const PrivateCanvasTools = process.env.FLOFI_CLOAK_REVISION ? lazy(() => import('./cloak-workflow')) : null;
// React Flow sees only empty slots, ordinals and ordering links. The lazy browser-local
// composer mounts its own fields in the slots and owns their entire lifetime.
function PrivateStepSlot({ data }: NodeProps) {
  return <div className="ph-no-capture">
    <Handle type="target" id="input" position={Position.Left} isConnectable={false}/>
    <div ref={data.mount as (host: HTMLDivElement | null) => void}/>
    <Handle type="source" id="output" position={Position.Right} isConnectable={false}/>
  </div>;
}
const nodeTypes = { workflow: WorkflowCard, privateStep: PrivateStepSlot, automation: AutomationCardNode };
export { CANVAS_EDGE_LABEL } from './canvas-edge-style';
/** BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: room above the fitted cards for a selected card's Duplicate / Delete toolbar (never clipped by the header). */
const COMPOSER_FIT_PADDING = { top: '64px', bottom: '90px', left: '32px', right: '32px' } as const;
/** BUILD-FLOFI-BUILDER-UX-002: with the vertical tool rail, fitted cards keep clear of it. */
const RAIL_FIT_PADDING = { ...COMPOSER_FIT_PADDING, left: '76px' } as const;
/** P0 approved UX (board 04): the expanded rail (icon + name, 188 px) keeps fitted cards clear of it too (presentation only). */
const RAIL_EXPANDED_FIT_PADDING = { ...COMPOSER_FIT_PADDING, left: '200px' } as const;
type FitPadding = typeof COMPOSER_FIT_PADDING | typeof RAIL_FIT_PADDING | typeof RAIL_EXPANDED_FIT_PADDING;
/** One fit per canonical insertion, after React Flow has measured the committed nodes.
 * Draft proposals, parameter edits, connections and layout changes cannot arm it.
 */
function InsertionViewport({ workflowId, ids, padding = COMPOSER_FIT_PADDING }: { workflowId: string; ids: readonly string[]; padding?: FitPadding }) {
  const privateMode = usePrivateMode();
  const initialized = useNodesInitialized();
  const { readCanvasViewport } = useWorkflow();
  const { fitView, setViewport } = useReactFlow();
  const store = useStoreApi();
  const measured = useStore((state: ReactFlowState) => ids.every(id => {
    const node = state.nodeLookup.get(id);
    return Boolean(node?.measured.width && node.measured.height);
  }));
  const previous = useRef<{ workflowId: string; ids: readonly string[] }>({ workflowId, ids: [] });
  const restored = useRef<string | null>(null);
  const pending = useRef(false);
  useLayoutEffect(() => {
    if (previous.current.workflowId !== workflowId || ids.some(id => !previous.current.ids.includes(id))) pending.current = true;
    previous.current = { workflowId, ids };
    // Controlled projections may be one render behind their canonical draft.
    if (!pending.current || !ids.length || !initialized || !measured || !ids.every(id => store.getState().nodeLookup.has(id))) return;
    pending.current = false;
    const state = store.getState();
    if (restored.current !== workflowId) {
      restored.current = workflowId;
      const saved = !privateMode && readCanvasViewport?.(state.width, state.height);
      if (saved) { void setViewport(saved, { duration: 0 }); return; }
    }
    const bounds = getNodesBounds(ids.map(id => state.nodeLookup.get(id)!));
    const [x, y, zoom] = state.transform;
    // Keep a comfortable manual viewport when every current card already fits.
    if (x + bounds.x * zoom >= parseInt(padding.left) && y + bounds.y * zoom >= 32 &&
        x + (bounds.x + bounds.width) * zoom <= state.width - 32 &&
        y + (bounds.y + bounds.height) * zoom <= state.height - 90) return;
    void fitView({ nodes: ids.map(id => ({ id })), padding, minZoom: 0.35, maxZoom: 1.1, duration: 180 });
  }, [workflowId, ids, initialized, measured, fitView, setViewport, store, padding, readCanvasViewport, privateMode]);
  return null;
}
/** BUILD-FLOFI-MAINNET-PRODUCT-001: `lending` (Supply → Borrow → Swap) exists only on Base Sepolia, so the Mainnet-only product does not offer it. */
/** Every step action the Canvas offers today (the rail lists exactly these, grouped: `RAIL_GROUPS`). */
export const CANVAS_STEP_ACTIONS: readonly RailAction[] = Object.freeze([...CANVAS_ACTIONS, 'stocks', 'batch']);
/** BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (WS02): `batch` is the Batch Payment card (one network, one asset, 2..8 recipients). */
type RailAction = CanvasAction | 'stocks' | 'batch';
/** BUILD-SOLANA-MAINNET-001: the owner is told about every linked step a deletion also removed; undo restores them. */
/** Whether the owner is in a field or control outside the card `id` (nothing focused, or that card, is not elsewhere). */
const focusElsewhere = (id: string): boolean => {
  const active = document.activeElement;
  return Boolean(active && active !== document.body && active.closest('.react-flow__node')?.getAttribute('data-id') !== id);
};
const removalFeedback = (count: number) => count === 1 ? 'Also removed 1 linked step that cannot run without the deleted one. Undo restores it.'
  : 'Also removed the linked steps that cannot run without the deleted one. Undo restores them.';
// UX-005: the canonical transfer action is presented as Send; its action id and IR stay `transfer` / `asset.transfer`.
function actionLabel(action: RailAction) { return action === 'batch' ? 'Batch Payment' : action === 'lending' ? 'Lending' : action === 'pool' ? 'Pool / Liquidity' : action === 'transfer' ? 'Send' : action[0]!.toUpperCase() + action.slice(1); }
function HistoryIcon({ direction }: { direction: 'undo' | 'redo' }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {direction === 'undo' ? <><path d="m10 8-4 4 4 4"/><path d="M6 12h9a5 5 0 0 1 0 10"/></>
      : <><path d="m14 8 4 4-4 4"/><path d="M18 12H9a5 5 0 0 0 0 10"/></>}
  </svg>;
}
function DuplicateIcon() {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>
  </svg>;
}
function DeleteIcon() {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>;
}
function LockIcon() {
  return <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>;
}

/**
 * P0 approved UX (board 04): the action rail, grouped by what the step does — Swap, Bridge, Send | Pool, Supply, Withdraw | Borrow, Repay |
 * Stocks. Only actions that exist today: Lending (Supply → Borrow → Swap) stays engineering-only as before, and Privacy is not shown until it is
 * available. The order is presentation only; each button calls the same `addAction` as before.
 */
export const RAIL_GROUPS: readonly (readonly RailAction[])[] = Object.freeze([
  ['swap', 'bridge', 'transfer', 'batch'], ['pool', 'supply', 'withdraw'], ['borrow', 'repay', 'lending'], ['stocks'],
]);
/** The rail's expanded state (icon + name) is a per-viewer convenience in this browser only; storage is optional and may throw. */
export const RAIL_EXPANDED_KEY = 'flofi.canvas.rail-expanded';
function viewerStorage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}
export function readRailExpanded(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try { return (storage === undefined ? viewerStorage() : storage)?.getItem(RAIL_EXPANDED_KEY) === 'true'; } catch { return false; }
}
export function saveRailExpanded(expanded: boolean, storage?: Pick<Storage, 'setItem'> | null): void {
  try { (storage === undefined ? viewerStorage() : storage)?.setItem(RAIL_EXPANDED_KEY, String(expanded)); } catch { /* storage is optional */ }
}
/** ≤ 800 px the rail stays icon-only (board 16 §7), whatever the viewer chose on a wider screen. */
const COMPACT_RAIL_QUERY = '(max-width: 800px)';
function useCompactRail() {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    let query: MediaQueryList;
    try { query = window.matchMedia(COMPACT_RAIL_QUERY); } catch { return; }
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return compact;
}
/**
 * P0 approved UX (board 04): Duplicate and Delete float right above the selected card(s); with nothing selected there is no toolbar. Rendered
 * inside the Canvas's React Flow (it follows the card through pan and zoom without scaling). The buttons are the Canvas's existing ones.
 */
export function SelectionToolbar({ ids, children }: { ids: readonly string[]; children: ReactNode }) {
  const nodeId = useMemo(() => [...ids], [ids]);
  return <NodeToolbar nodeId={nodeId} isVisible={ids.length > 0} position={Position.Top} align="start" offset={8} className="canvas-selection-toolbar nodrag nopan nowheel">
    {children}
  </NodeToolbar>;
}
/**
 * P0 approved UX (board 04): the rail's container — the step tools, then the chevron that shows or hides the actions' names (aria-expanded).
 * Expanding changes only the rail's width and labels (188 px, icon + name); the choice is the viewer's own (`saveRailExpanded`).
 */
export function ActionRail({ id, expanded, onToggle, onScroll, children }: { id: string; expanded: boolean; onToggle(): void; onScroll?: () => void; children?: ReactNode }) {
  const { t: tr } = useLocale();
  return <div className="floating-toolbox" id={id} data-rail-expanded={expanded} onScroll={onScroll}>
    {children}
    <button type="button" className="canvas-rail-toggle" aria-label={tr('Show action names')} aria-expanded={expanded} aria-controls={id} data-layout-toggle="" onClick={onToggle}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
    </button>
  </div>;
}
/** The one-line Canvas footer: the step count and the workflow review's own warnings, or nothing more when no review is known. */
export function canvasFootLine(count: number, overview: Pick<EditorOverview, 'attention' | 'invalid' | 'execution' | 'balanceWarning'> | undefined, tr: (value: string, ...parameters: (string | number)[]) => string): string {
  const steps = tr(count === 1 ? '{0} step' : '{0} steps', count);
  if (!overview) return steps;
  const warnings = overview.attention.length ? tr(overview.attention.length === 1 ? '1 step needs attention' : '{0} steps need attention', overview.attention.length)
    : overview.invalid ? tr('Edit not applied')
    // P06 (BUILD-FLOFI-PRODUCT-FIX-002): never "No warnings" beside an execution that needs attention or is unresolved.
    : overview.execution === 'attention' ? tr('Execution needs attention') : overview.execution === 'uncertain' ? tr('Execution status uncertain') : overview.balanceWarning ? tr(overview.balanceWarning) : tr('No warnings');
  return `${steps} · ${warnings}`;
}

/** BUILD-FIX-UX-001: keeps the connection handles' hit area usable when zoomed out (see `handleHitScale`); presentation only. */
function HandleHitArea() {
  const zoom = useStore((state: ReactFlowState) => state.transform[2]), dom = useStore((state: ReactFlowState) => state.domNode);
  useEffect(() => { dom?.style.setProperty('--canvas-handle-scale', String(handleHitScale(zoom))); }, [dom, zoom]);
  return null;
}
/**
 * BUILD-FLOFI-BUILDER-UX-002: the FloFi panel and the Editor footer's "Show step" bring a card into view, select it and move focus to it.
 * Presentation only: the selection is the Canvas's own; nothing is edited.
 */
function CanvasFocus({ onFocus }: { onFocus: (id: string) => void }) {
  const { fitView } = useReactFlow();
  const store = useStoreApi();
  const focus = useRef(onFocus);
  useEffect(() => { focus.current = onFocus; }, [onFocus]);
  useEffect(() => {
    const listener = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail;
      if (typeof id !== 'string' || !store.getState().nodeLookup.has(id)) return;
      focus.current(id);
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      void fitView({ nodes: [{ id }], padding: 0.35, minZoom: 0.35, maxZoom: 1, duration: reduced ? 0 : 200 });
      const element = document.querySelector<HTMLElement>(`.build-flow-surface .react-flow__node[data-id="${CSS.escape(id)}"]`);
      element?.closest('.build-flow-surface')?.scrollIntoView({ block: 'nearest', behavior: reduced ? 'instant' : 'smooth' });
      element?.focus({ preventScroll: true });
    };
    window.addEventListener(CANVAS_FOCUS_EVENT, listener);
    return () => window.removeEventListener(CANVAS_FOCUS_EVENT, listener);
  }, [fitView, store]);
  return null;
}
/** How long a card FloFi just changed from the chat stays marked on the Canvas. */
const CHAT_CHANGE_HIGHLIGHT_MS = 2400;
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (P1-03): the cards a chat change added or edited are marked for a moment (`data-chat-changed`; the
 * stylesheet outlines them, without motion when reduced motion is asked for). Presentation only: nothing is selected, moved or edited.
 */
function CanvasChatHighlight() {
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const listener = (event: Event) => {
      const ids = (event as CustomEvent<unknown>).detail;
      if (!Array.isArray(ids)) return;
      // The new revision's cards render first; then each changed one is marked.
      requestAnimationFrame(() => {
        for (const id of ids) {
          if (typeof id !== 'string') continue;
          const element = document.querySelector<HTMLElement>(`.build-flow-surface .react-flow__node[data-id="${CSS.escape(id)}"]`);
          if (!element) continue;
          element.dataset.chatChanged = 'true';
          const timer = setTimeout(() => { delete element.dataset.chatChanged; timers.delete(timer); }, CHAT_CHANGE_HIGHLIGHT_MS);
          timers.add(timer);
        }
      });
    };
    window.addEventListener(CANVAS_HIGHLIGHT_EVENT, listener);
    return () => { window.removeEventListener(CANVAS_HIGHLIGHT_EVENT, listener); for (const timer of timers) clearTimeout(timer); };
  }, []);
  return null;
}
type ViewportState = 'pending' | 'fitted';
function viewportInputs(state: ReactFlowState): CanvasViewportInputs {
  const nodes = [...state.nodeLookup.values()].filter(node => !node.hidden && !node.parentId).map(node => ({
    id: node.id, x: node.internals.positionAbsolute.x, y: node.internals.positionAbsolute.y,
    width: node.measured.width, height: node.measured.height,
  }));
  return { paneWidth: state.width, paneHeight: state.height, nodes };
}

/**
 * Applies the fitted viewport whenever the pane size, node set or any measured
 * node size changes, so the final viewport depends only on the final layout
 * (BUILD-003D §3.16). React Flow is asked to remeasure a node if its
 * first ResizeObserver notification is missed.
 */
function SimulationViewport({ onState }: { onState: (state: ViewportState) => void }) {
  const store = useStoreApi();
  const { setViewport } = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();
  const ready = useStore((state: ReactFlowState) => state.panZoom !== null);
  const signature = useStore((state: ReactFlowState) => canvasViewportSignature(viewportInputs(state)));
  const applied = useRef<string | null>(null);
  const requestedMeasurement = useRef<string | null>(null);
  useLayoutEffect(() => {
    const inputs = viewportInputs(store.getState());
    const viewport = ready ? canvasViewportFor(inputs) : null;
    if (!viewport) {
      applied.current = null;
      onState('pending');
      if (ready && inputs.paneWidth > 0 && inputs.paneHeight > 0 && requestedMeasurement.current !== signature) {
        requestedMeasurement.current = signature;
        updateNodeInternals(inputs.nodes.filter(node => !node.width || !node.height).map(node => node.id));
      }
      return;
    }
    requestedMeasurement.current = null;
    if (applied.current !== signature) {
      void setViewport(viewport, { duration: 0 });
      applied.current = signature;
    }
    onState('fitted');
  }, [ready, signature, store, setViewport, updateNodeInternals, onState]);
  return null;
}

/** Read-only IR projection. Execute overview supplies no outputs or execution state. */
function ReadonlyWorkflowCanvas({ mode, workflowName, overlay, primaryAction }: { mode: 'simulate' | 'execute'; workflowName: string; overlay: ReadonlyMap<string, SimulationOverlay>; primaryAction?: ReactNode }) {
  const { t: tr } = useLocale();
  const { state, context } = useWorkflow();
  const workflow: Workflow = state.workflow;
  const nodes = useMemo(() => composerActions(workflow).map((node, index) => {
    const lending=isLendingComposition(workflow)?lendingDetails(workflow):null;
    const swap = lending?null:swapDetails(node, context);
    const solana = solanaSwapDetails(node);
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step is never labelled as Aave in this read-only projection.
    const solanaLending = solanaLendingDetails(node);
    const orcaPosition = solanaLiquidityDetails(node);
    const uniPosition = uniswapLiquidityDetails(node);
    const routed = routerDetails(node);
    const bridge = bridgeDetails(node);
    const bridgeSwap = workflow.nodes[0]?.nodeId === 'build009-bridge';
    const crossChain = workflow.nodes.some(item => item.actionType === 'asset.liquidity.prepare');
    const preparation = node.actionType === 'asset.liquidity.prepare';
    const crossBridge = crossChain && node.actionType === 'asset.bridge';
    const crossSwap = crossChain && node.actionType === 'asset.swap.exact-input';
    const across = node.adapterConstraints.adapters[0]?.id === 'across.direct';
    const composition = workflow.resourceEdges.length === 1 && (node.requiredAuthorizationClass === 'MODE_B' || bridgeSwap);
    const isLiquidity = node.actionType === 'asset.liquidity.uniswap-v3';
    const lower = node.inputs.find(i => i.name === 'tick-lower');
    const upper = node.inputs.find(i => i.name === 'tick-upper');
    const range = lower?.kind === 'IDENTIFIER' && upper?.kind === 'IDENTIFIER' ? `${lower.value.slice(5)}–${upper.value.slice(5)}` : 'unreviewed';
    const current = overlay.get(node.nodeId);
    const simulate = current ? {
      expected: `${formatHumanAmount(current.expected, current.symbol, context)} ${current.symbol}`,
      minimum: `${formatHumanAmount(current.minimum, current.symbol, context)} ${current.symbol}`,
    } : null;
    return { id: node.nodeId, type: 'workflow', position: lending?{x:180,y:35+index*230}:{ x: 60 + index * 280, y: 70 + (index % 2) * 40 },
      data: { chain: shellChainLabel(node.chainId), risk: node.actionType === 'borrow' ? 'Variable debt' : node.actionType === 'withdraw' && (!solanaLending || solanaLending.collateralEligible) ? 'Collateral change' : undefined, lending:Boolean(lending), title: solanaLending ? solanaLending.label : lending?(node.nodeId==='lending-supply'?'Aave Supply':node.nodeId==='lending-borrow'?'Aave Borrow':'Uniswap Swap'):node.actionType==='asset.transfer'?'Self-transfer test ETH':lending&&node.actionType==='asset.swap.exact-input'?'Borrowed Aave USDC → WETH':node.actionType==='withdraw'?'Withdraw from Aave V3':node.actionType==='repay'?'Repay to Aave V3':node.actionType==='borrow'?'Borrow from Aave V3':node.actionType === 'supply' ? 'Supply to Aave V3' : crossChain ? (crossBridge ? 'Bridge USDC' : preparation ? 'Calculate destination split' : crossSwap ? 'Swap selected USDC for WETH' : 'Mint Uniswap v3 position') : routed ? (routed.network === 'testnet' ? 'Base Sepolia → Arbitrum Sepolia USDC' : 'Base → Arbitrum USDC') : across ? 'Base → Arbitrum USDC' : bridgeSwap ? (bridge ? 'Base → Arbitrum USDC' : 'Arbitrum USDC → WETH') : bridge ? 'Base → Optimism USDC' : isLiquidity ? 'WETH/USDC v3 position' : orcaPosition ? `SOL/${orcaPosition.tokenB} position` : uniPosition ? 'USDC/WETH v3 position' : solana ? `${solanaSideShown(solana.from)} → ${solanaSideShown(solana.to)}` : swap ? `${swap.from} → ${swap.to}` : node.actionType.startsWith('mock-') ? node.actionType.slice(5).replace(/^./, letter => letter.toUpperCase()) : node.actionType, amount: solanaLending ? (solanaLendingAmountKind(solanaLending) ? solanaLendingDetailLine(solanaLending, `${solanaLending.amount} ${solanaLending.asset.symbol}`, solanaLending.network)
        : `${solanaLending.amount} ${solanaLending.asset.symbol} · ${solanaLending.network}`) : node.actionType==='asset.transfer'?transferCardLabel(node as Parameters<typeof transferCardLabel>[0]):lending?(node.actionType==='supply'?`${lending.supply} USDC collateral`:node.actionType==='borrow'?`${lending.borrow} USDC · HF checkpoint ≥ 2.0`:`Exactly ${lending.borrow} borrowed USDC`):['withdraw','repay','borrow','supply'].includes(node.actionType)?lendingAmountLabel(node as Parameters<typeof lendingAmountLabel>[0])??'' : crossChain ? (crossBridge ? 'Base USDC → Arbitrum USDC' : preparation ? 'Reconciled amount → range ratio' : crossSwap ? 'Calculated partial USDC input' : `Ticks ${range} · fee 500`) : routed ? `${routed.amount} USDC → ${routed.recipient ? routed.recipient.slice(0, 8) + '…' : 'your wallet'} · ${routed.slippage} bps` : bridgeSwap && !bridge ? 'Reconciled USDC input' : bridge ? `${bridge.amount} USDC · ${bridge.slippageBps} bps` : isLiquidity ? `Ticks ${range} · fee 500` : orcaPosition ? `${orcaPosition.lowerPrice}–${orcaPosition.upperPrice} ${orcaPosition.tokenB}/SOL · ${orcaPosition.network}` : uniPosition ? `${uniPosition.lowerPrice}–${uniPosition.upperPrice} USDC/WETH · ${uniPosition.network}` : solana ? `${solana.amount} ${solanaSideShown(solana.from)} · ${solana.network} · ${solana.slippage} bps` : swap ? `${swap.amount} ${swap.from} · ${swap.slippage ?? 'missing'} bps` : `${amountOf(node)} sample units`, locked: node.lockedParameters.length > 0, selected: false, supply: ['supply','borrow','repay','withdraw'].includes(node.actionType) && !solanaLending, swap: node.actionType === SWAP_ACTION, solana: Boolean(solana || solanaLending || orcaPosition || uniPosition || routed), solanaKind: solanaLending ? `SOLANA · ${solanaLending.providerLabel.toUpperCase()}` : solana ? solanaSwapLabels(solana.network).kind : orcaPosition ? `${orcaPosition.network.toUpperCase()} · ORCA` : uniPosition ? `${uniPosition.network.toUpperCase()} · UNISWAP V3` : routed ? (routed.network === 'testnet' ? 'TESTNET · BASE SEPOLIA → ARBITRUM SEPOLIA · CROSS-CHAIN ROUTER' : 'BASE → ARBITRUM · CROSS-CHAIN ROUTER') : undefined, solanaProvider: solanaLending ? solanaLending.providerLabel : solana ? solanaSwapLabels(solana.network).provider : orcaPosition ? orcaPosition.provider : uniPosition ? uniPosition.provider : routed ? ROUTER_ROUTING_LABEL[routed.routing] : undefined, bridge: Boolean(bridge) || crossBridge, liquidity: isLiquidity, composition, bridgeSwap, across, crossChain, preparation, simulate },
    };
  }).map(node => mode === 'execute' ? { ...node, data: { ...node.data, overview: true } } : node), [workflow, overlay, context, mode]);
  const edges = useMemo(() => (lendingCanvasEdges(workflow)??workflow.resourceEdges.map(edge => ({
    id: `${edge.fromNodeId}-${edge.toNodeId}`, source: edge.fromNodeId, target: edge.toNodeId, label: edge.outputId === 'swap-input' ? 'Calculated swap USDC' : edge.outputId === 'liquidity-usdc' ? 'Reserved liquidity USDC' : edge.outputId === 'liquidity-weth' ? 'Existing WETH' : edge.outputId === 'amount-out' && edge.inputName === 'amount0-max' ? 'Reconciled WETH output' : edge.outputId === 'amount-out' && edge.inputName === 'weth-from-swap' ? 'WETH output reference' : edge.inputName === 'amount-in' ? 'Arbitrum USDC output' : 'sample units', animated: false,
  }))), [workflow]);
  const swaps = workflow.nodes.filter(n => n.actionType === SWAP_ACTION).length;
  const bridges = workflow.nodes.filter(n => n.actionType === 'asset.bridge').length;
  const [viewportState, setViewportState] = useState<ViewportState>('pending');
  return <section className="canvas simulate-canvas panel" aria-label={tr(mode === 'execute' ? 'Workflow overview' : 'Mocked outputs graph')}>
    <div className="canvas-head"><div><h2>{workflowName}</h2></div><span className="revision">{tr(nodes.length)}{tr(" actions")}</span></div>
    <div className="flow-surface" role="region" aria-label={tr(mode === 'execute' ? 'Workflow overview graph' : 'Mocked outputs on the workflow graph')} data-viewport={viewportState}>
      <ReactFlow key={workflow.nodes.length} nodes={nodes} edges={edges} nodeTypes={nodeTypes} minZoom={SIMULATION_VIEWPORT.minZoom} maxZoom={SIMULATION_VIEWPORT.maxZoom}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} {...CANVAS_GESTURES} proOptions={CANVAS_PRO_OPTIONS}>
        <SimulationViewport onState={setViewportState} />
        <Background gap={18} size={1} color="var(--grid)" /><CanvasNavigator/>
      </ReactFlow>
      {primaryAction && <div className="canvas-primary-action simulation-canvas-actions">{primaryAction}</div>}
    </div>
    <div className="canvas-foot">{mode === 'execute' ? <span>{tr("Workflow overview")}</span> : <><span>{tr(workflow.nodes.length - swaps - bridges)}{tr(" mock · ")}{tr(bridges ? `${bridges} bridge · ` : '')}{tr(swaps)} {tr(workflow.nodes[0]?.nodeId === 'build009-bridge' ? 'Arbitrum' : 'Base')}{tr(" swap ")}{tr(swaps === 1 ? 'node' : 'nodes')}</span><span>{tr("Read-only · MOCKED · ")}{tr(MOCKED_CHAIN_PROFILE.rateLabel)}</span></>}</div>
  </section>;
}

type BuildCanvasProps = { environment?: WalletEnvironment; selectedId: string | null; select: (id: string | null) => void; openSettings?: (id: string) => void;
  /** BUILD-FLOFI-CONVERSATIONAL-001: the card whose settings popover is open (its settings control reports it as expanded). */ settingsId?: string | null; workflowName?: string; renameWorkflow?: (name: string) => void; onSave?: () => void; estimateOwner?: string | undefined; onToolboxModeChange?: (mode: ToolboxMode) => void;
  /** BUILD-AUTOMATION-002: present only where automations are enabled; opens Automations on this exact Canvas workflow. */
  onAutomate?: (() => void) | undefined;
  /** BUILD-FLOFI-BUILDER-UX-002: the Editor's live summary (networks and real state) for the workflow header. */
  overview?: EditorOverview;
  /**
   * P0 approved UX (board 08): true while a workflow run is active. The shell already refuses edits then; the header makes it visible (a lock and
   * "Editing paused during execution" instead of Undo, Redo and ···) and the step tools are paused. Optional: absent means no run is active.
   */
  runActive?: boolean;
  /**
   * BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): while `runActive`, the execution's own status (a catalog key derived from the authoritative
   * execution record, e.g. "Transfer observed on destination chain"), shown instead of the authoring state ("Configured … Simulate and review"),
   * which describes a workflow that is not executing. Absent: the authoring state is shown.
   */
  runStatus?: string | null;
  /** BUILD-FLOFI-PRODUCT-FIX-005 (P01): `runStatus` describes processing that is genuinely ongoing (its dot pulses; reduced motion keeps it still). */
  runProcessing?: boolean;
  /** BUILD-FLOFI-MAINNET-EXEC-002: the header's New workflow button (the shell's `startNewWorkflow`); absent: no button. */
  onNewWorkflow?: (() => void) | undefined;
  /**
   * BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the execution of THIS workflow (exact id and revision): the same cards and connections show each
   * step's recorded state (`domain/canvas-execution.ts`). Presentation only; editing rules are unchanged (`runActive`).
   */
  execution?: CanvasExecution | null };
/**
 * APPV2 (owner decision 1, Option A): an optional presentation of the Build Canvas header. Absent (every existing page), the header renders
 * exactly as before. Present, it receives the header's own controls — the step actions the toolbar offers (the same groups, each calling the same
 * `addAction` under the same disabled rule), Undo, Redo, Automate where the header offers it, and whether editing is paused — and returns the
 * header drawn its way. It owns no workflow, card or selection state.
 */
export type CanvasHeadAction = { readonly action: string; readonly label: string; readonly disabled: boolean; add(): void };
export type CanvasHeadView = { readonly privateMode?: boolean; readonly privateCount?: number; readonly privateStatus?: string;
  readonly privateCommands?: readonly { readonly label: string; readonly disabled: boolean; run(): void }[];
  /** BUILD-FLOFI-SOLANA-PRIVACY-001 (P03): the current private step's Review, the private Canvas footer's one action (it submits that card's form). */
  readonly privateReview?: { readonly step: number; readonly form: string; readonly batch: boolean; readonly disabled: boolean; readonly busy: boolean } | null;
  readonly runActive: boolean; readonly groups: readonly (readonly CanvasHeadAction[])[];
  readonly undo: { readonly disabled: boolean; run(): void }; readonly redo: { readonly disabled: boolean; run(): void };
  readonly automate?: (() => void) | undefined };
export const CanvasHeadContext = createContext<((view: CanvasHeadView) => ReactNode) | null>(null);
const EMPTY_OVERLAY: ReadonlyMap<string, SimulationOverlay> = new Map();
const NO_TOOLBAR: readonly string[] = [];
export function WorkflowCanvas(props: BuildCanvasProps | { mode: 'simulate'; workflowName: string; overlay?: ReadonlyMap<string, SimulationOverlay>; primaryAction?: ReactNode } | { mode: 'execute'; workflowName: string }) {
  if ('mode' in props && props.mode === 'simulate') return <SimulateWorkflowCanvas workflowName={props.workflowName} primaryAction={props.primaryAction}/>;
  if ('mode' in props) return <ReadonlyWorkflowCanvas mode={props.mode} workflowName={props.workflowName} overlay={EMPTY_OVERLAY}/>;
  return <BuildCanvas {...props}/>;
}

const NO_QUEUED: readonly CanvasActionSetup[] = Object.freeze([]);
function BuildCanvas({ environment, selectedId, select, openSettings, settingsId = null, workflowName = 'Your Workflow', renameWorkflow = () => {}, onSave, estimateOwner, onToolboxModeChange, onAutomate, overview, runActive = false, runStatus = null, runProcessing = false, onNewWorkflow, execution: executionInput = null }: BuildCanvasProps) {
  const { t: tr } = useLocale();
  const { state, dispatch, context, canvasLayout, rememberCanvasViewport, forgetCanvasViewport, canUndo, canRedo, undo, redo, moveCanvasNodes, addCanvasCommand, duplicateCanvasNodes, propose, review,
    sequence = null, actionSetup = null, queuedSetups = NO_QUEUED, amountInputs = {}, bridgeNetworkInputs = {}, cryptoSelections = {}, recipientInputs = {}, editCanvasRecipient, editCryptoSelection, startActionSetup, startStocksSetup, editCanvasAmount, editSwapSetupDirection, editBridgeNetworks, cancelCanvasAmount, reviewCanvasAmount, commitCanvasAmount, removeActionSetup, pending, applyProposal, dismissProposal,
    batchSetup = null, batchDrafts = {}, startBatchSetup, editBatchDraft, discardBatchDraft, applyBatchDraft, draftReady = false } = useWorkflow();
  const workflow: Workflow = state.workflow;
  const wallet=useBuild009Wallet();
  // BUILD-FLOFI-MAINNET-EXEC-002: the owner's wallets a bridge can deliver to (session, account, Credentials), for each card's destination wallet.
  const everyDestination = useDestinationWallets(wallet), destinations = everyDestination;
  const solanaWallets = useOptionalJupiter();
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (UX-M3): the owner's Solana mainnet session (the only one Kamino Lend / Jupiter Lend sign with).
  const solanaMainnet = solanaWallets?.session?.chain === 'solana:mainnet';
  // BUILD-RH-002: catalog-network assets resolve from the official catalog; load it whenever the Canvas shows an action on that network
  // (BUILD-BASE-001: Robinhood Chain and Base). The hook re-renders the Canvas when any catalog registers.
  const catalog = useNetworkCatalog();
  // V2-UX-TRANSFERS-002: the Send cards' private message drafts (this page's memory only, never the workflow) and whether they can be kept.
  const messageDrafts = useTransferMessages(), messagesAvailable = useTransferMessagesAvailable();
  // UX-007: a network chosen in a card's picker loads its token metadata before any amount is typed (stable, reused across keystrokes).
  // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-06): a universal bridge node's `chainId` is its SOURCE chain only; its destination network's
  // catalog is loaded too, so the Bridge card shows the destination token's symbol instead of a raw contract reference.
  const bridgeDestinationChains = workflow.nodes.map(node => universalBridgeDetails(node)?.fields.destinationChain).filter(Boolean).join();
  // FE-BATCH-12: a Batch Payment draft's network (a new card's, or a saved card moved to another network) loads its catalog too.
  const batchDraftChains = Object.values(batchDrafts).map(draft => batchPaymentChain(draft.network)).filter(Boolean).join();
  const shownCatalogs = CATALOG_NETWORK_IDENTITIES.filter(network => actionSetup?.cryptoSelection?.network === network.name ||
    Object.values(cryptoSelections).some(selection => selection.network === network.name) || batchDraftChains.split(',').includes(network.chain) ||
    workflow.nodes.some(node => node.chainId === network.chain) || bridgeDestinationChains.split(',').includes(network.chain)).map(network => network.chain).join();
  useEffect(() => { for (const chain of shownCatalogs ? shownCatalogs.split(',') : []) void ensureNetworkCatalog(false, chain); }, [shownCatalogs]);
  // BTC-NATIVE-001 (Bitcoin Address Book): while a mainnet Bridge card delivers to Bitcoin (applied, or a network draft), the signed-in account's saved
  // Bitcoin addresses are read once (then only when stale or invalidated) and offered as suggestions of its Bitcoin address field, never filled in.
  const bitcoinDestinationShown = environment === 'mainnet' && (bridgeDestinationChains.split(',').includes(UNIVERSAL_NETWORKS.bitcoin.chain)
    || Object.values(bridgeNetworkInputs).some(networks => networks.destination === UNIVERSAL_CANVAS_LABEL.bitcoin)
    || (actionSetup?.action === 'bridge' && actionSetup.networks?.destination === UNIVERSAL_CANVAS_LABEL.bitcoin));
  const savedRecipients = useSavedRecipients(), savedIdle = savedRecipients.status === 'IDLE';
  useEffect(() => { if (bitcoinDestinationShown) void loadSavedRecipients({ ifStale: true }); }, [bitcoinDestinationShown, savedIdle]);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>(() => selectedId ? [selectedId] : []);
  const selectedIdsRef = useRef<readonly string[]>(selectedId ? [selectedId] : []);
  const privateMode = usePrivateMode();
  const [privateGraph, setPrivateGraph] = useState<PrivateGraph | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const rememberView = useCallback((view: Viewport) => {
    const surface = surfaceRef.current;
    if (!privateMode && surface) rememberCanvasViewport?.(view, surface.clientWidth, surface.clientHeight);
  }, [rememberCanvasViewport, privateMode]);
  const marqueeCleanup = useRef<(() => void) | null>(null);
  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const ignorePaneClick = useRef(false);
  const [selectedEdge, setSelectedEdge] = useState<{ from: string; to: string } | null>(null);
  const [feedback, setFeedback] = useState('');
  // BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS04, workflow review): connection proposals and swap inversions stay drafts. Neither applies on a
  // timer (no auto-apply pause): only the person's own gesture applies it — Enter, Apply, or leaving the card's field after focusing it. An id
  // leaves the set when its draft is applied, cancelled or superseded (a Chat commit on that step drops the draft).
  const [proposedDrafts, setProposedDrafts] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const kept = [...proposedDrafts].filter(id => amountInputs[id] !== undefined || cryptoSelections[id] || bridgeNetworkInputs[id]);
    if (kept.length !== proposedDrafts.size) setProposedDrafts(new Set(kept));
  }, [proposedDrafts, amountInputs, cryptoSelections, bridgeNetworkInputs]);
  const [toolboxMode, setToolboxMode] = useState<ToolboxMode>('top');
  const [toolboxReady, setToolboxReady] = useState(false);
  // P0 approved UX (board 04): the rail is icon-only until the viewer expands it; the choice is remembered in this browser (read after mount).
  const [railExpanded, setRailExpanded] = useState(false);
  // V2-UX-TRANSFERS-002 (#4): where the Editor presents its own header (the official V2: "Add step" opens every action), the Canvas never shows the
  // tool rail, whatever layout this browser remembers. The remembered choice ('gryloo:toolbox-mode', the legacy surface's own) is read and kept
  // as it is; it only no longer decides the V2 layout, so an old 'floating' choice cannot bring the rail back.
  const presentsOwnHead = Boolean(useContext(CanvasHeadContext));
  const shownToolbox = shownToolboxMode(toolboxMode, presentsOwnHead);
  const compactRail = useCompactRail();
  const railWide = railExpanded && !compactRail;
  const [lastAdded, setLastAdded] = useState<RailAction | null>(null);
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (WS02): the Batch Payment card's draft (a new card, or an edit of a saved step) lives in the workflow
  // store beside the Canvas's other drafts (FE-BATCH-01), so leaving Build never loses it and Simulate waits for it. Drafts are authoring text only:
  // Apply runs the editor's own command, which validates it again; nothing is signed or sent.
  /** The Batch Payment card's data: its draft (or the saved step), the network's asset choices, the exact total and Apply/Cancel. */
  function batchCardData(id: string, draft: BatchPaymentInput, nodeId: string | null, fresh = false): BatchPaymentCardData {
    // KAN-20: a Solana row takes base58 recipients exactly as typed; the connected mainnet Solana wallet (when one is) is never a recipient.
    // BUILD-BITCOIN-WALLET-005 (P04): so does a Bitcoin row (a Base58 address is case-sensitive); the paying wallet is chosen when it is reviewed.
    const solanaRow = draft.network === BATCH_PAYMENT_SOLANA_NETWORK, bitcoinRow = draft.network === BATCH_PAYMENT_BITCOIN_NETWORK;
    const solanaOwner = solanaRow && solanaWallets?.session?.chain === 'solana:mainnet' ? solanaWallets.session.account.address : null;
    return { network: draft.network, asset: draft.asset, networks: BATCH_PAYMENT_NETWORKS, assets: batchPaymentAssetChoices(draft.network, draft.asset),
      rows: draft.payments, minRecipients: BATCH_PAYMENT_MIN_RECIPIENTS, maxRecipients: BATCH_PAYMENT_MAX_RECIPIENTS,
      recipientPlaceholder: solanaRow ? 'Solana address' : bitcoinRow ? 'Bitcoin address (bc1…, 1… or 3…)' : undefined, recipientCaseSensitive: solanaRow || bitcoinRow || undefined,
      check: checkBatchPaymentDraft(draft, { solanaOwner }), changed: nodeId === null || batchDrafts[id] !== undefined, saved: nodeId !== null, fresh,
      applyLabel: nodeId ? 'Apply changes' : 'Apply batch payment',
      onNetwork: network => editBatchDraft?.(id, d => batchPaymentNetworkChange(d, network as BatchPaymentInput['network'])),
      onAsset: asset => editBatchDraft?.(id, d => ({ ...d, asset })),
      onRow: (index, field, value) => editBatchDraft?.(id, d => ({ ...d, payments: d.payments.map((p, i) => i === index ? { ...p, [field]: value } : p) })),
      onAdd: () => editBatchDraft?.(id, d => d.payments.length >= BATCH_PAYMENT_MAX_RECIPIENTS ? d : { ...d, payments: [...d.payments, { recipient: '', amount: '' }] }),
      onRemove: index => editBatchDraft?.(id, d => d.payments.length <= BATCH_PAYMENT_MIN_RECIPIENTS ? d : { ...d, payments: d.payments.filter((_, i) => i !== index) }),
      onSameAmount: () => editBatchDraft?.(id, d => ({ ...d, payments: d.payments.map(p => ({ ...p, amount: d.payments[0]?.amount ?? p.amount })) })),
      onApply: (pause = false) => applyBatchDraft ? applyBatchDraft(id, pause) : 'Check the recipients and amounts.',
      onCancel: () => discardBatchDraft?.(id) };
  }
  const [tip, setTip] = useState<{ label: string; top: number; left: number } | null>(null);
  const tipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const railId = useId();
  useEffect(() => { setToolboxMode(readToolboxMode()); setRailExpanded(readRailExpanded()); setToolboxReady(true); }, []);
  useEffect(() => () => { if (tipTimer.current) clearTimeout(tipTimer.current); }, []);
  useEffect(() => { onToolboxModeChange?.(shownToolbox); }, [shownToolbox, onToolboxModeChange]);
  function changeToolboxMode(mode: ToolboxMode) {
    setToolboxMode(mode);
    saveToolboxMode(mode);
  }
  function toggleRail() {
    const next = !railExpanded;
    setRailExpanded(next); saveRailExpanded(next); hideTip();
  }
  /** The rail's tooltip: after 300 ms on hover, at once on keyboard focus; Escape, leaving or scrolling hides it. Presentation only. */
  function showTip(button: HTMLElement, label: string, delay: number) {
    if (tipTimer.current) clearTimeout(tipTimer.current);
    const place = () => {
      const surface = surfaceRef.current;
      if (!surface || !button.isConnected) return;
      const box = button.getBoundingClientRect(), frame = surface.getBoundingClientRect();
      setTip({ label, top: box.top - frame.top + box.height / 2, left: box.right - frame.left + 8 });
    };
    if (delay > 0) tipTimer.current = setTimeout(place, delay); else place();
  }
  function hideTip() {
    if (tipTimer.current) clearTimeout(tipTimer.current);
    tipTimer.current = null; setTip(null);
  }
  useEffect(() => () => marqueeCleanup.current?.(), []);
  function selectNodes(ids: readonly string[], inspector: string | null) {
    selectedIdsRef.current = ids;
    setSelectedIds(ids);
    select(inspector);
    setSelectedEdge(null);
    setFeedback('');
  }
  useEffect(() => {
    if (selectedId && !selectedIdsRef.current.includes(selectedId)) {
      selectedIdsRef.current = [selectedId]; setSelectedIds([selectedId]); setSelectedEdge(null);
    } else if (!selectedId && selectedIdsRef.current.length === 1) {
      selectedIdsRef.current = []; setSelectedIds([]);
    }
  }, [selectedId]);
  // Proposal-based compositions become selectable only after the canonical edit is applied.
  const previousNodeIds = useRef(new Set(workflow.nodes.map(node => node.nodeId)));
  useEffect(() => {
    if (selectedEdge && !composerConnections(workflow).some(edge => edge.source === selectedEdge.from && edge.target === selectedEdge.to)) setSelectedEdge(null);
  }, [workflow, selectedEdge]);
  useEffect(() => {
    // FE-BATCH-05: the Batch Payment card being set up is a card too (its toolbar Delete and the Delete key act on it), exactly like a setup card.
    const setupCard = (id: string) => actionSetup?.id === id || batchSetup?.id === id || queuedSetups.some(queued => queued.id === id);
    const remaining = selectedIdsRef.current.filter(id => setupCard(id) || workflow.nodes.some(node => node.nodeId === id));
    if (remaining.length !== selectedIdsRef.current.length) { selectedIdsRef.current = remaining; setSelectedIds(remaining); }
    // A newly accepted node replaces its setup card's ID; let the addition effect transfer selection without closing explicitly opened settings.
    if (selectedId && !setupCard(selectedId) && !workflow.nodes.some(node => node.nodeId === selectedId) &&
      !composerActions(workflow).some(node => !previousNodeIds.current.has(node.nodeId))) select(null);
  }, [workflow, actionSetup, queuedSetups, batchSetup?.id, selectedId, select]);
  /**
   * P03: a drafted card applied by a typing pause becomes a step, which the Canvas draws as another node. An owner still in its amount field goes on
   * typing in the step's own field, with the caret at the end: "1", a pause, then "5" is 15 on that step. What they type before it is there is kept.
   */
  const typingOver = useRef<{ readonly from: string; readonly before: ReadonlySet<string>; readonly hold: TypingHold } | null>(null);
  useEffect(() => () => typingOver.current?.hold.drop(), []);
  const drawnToDraft = useRef<{ readonly draft: string; readonly from: string; readonly to: string; readonly before: ReadonlySet<string> } | null>(null);
  function commitSetup(id: string, pause: boolean): string | null {
    const field = pause && typeof document !== 'undefined' ? document.activeElement : null;
    const typing = field instanceof HTMLInputElement && field.inputMode === 'decimal' && field.closest('.react-flow__node')?.getAttribute('data-id') === id;
    const error = commitCanvasAmount(id);
    typingOver.current?.hold.drop();
    typingOver.current = typing && error === null ? { from: id, before: new Set(workflow.nodes.map(node => node.nodeId)),
      hold: holdTyping(() => !focusElsewhere(id)) } : null;
    return error;
  }
  useEffect(() => {
    const typing = typingOver.current, added = typing && workflow.nodes.find(node => !typing.before.has(node.nodeId));
    if (!added) return;
    let frame = 0, tries = 0;
    const end = () => { if (typingOver.current === typing) typingOver.current = null; typing.hold.drop(); };
    // React Flow shows a new node once it is measured, a frame or two later. Focus taken elsewhere meanwhile is never pulled back.
    const follow = () => {
      const field = document.querySelector<HTMLInputElement>(`.build-flow-surface .react-flow__node[data-id="${CSS.escape(added.nodeId)}"] input[inputmode="decimal"]`);
      if (focusElsewhere(typing.from)) { end(); return; }
      field?.focus({ preventScroll: true });
      if (field && document.activeElement === field) {
        typing.hold.release(field); end();
        field.setSelectionRange(field.value.length, field.value.length);
      } else if (++tries < 30) frame = requestAnimationFrame(follow);
      else end();
    };
    follow();
    return () => { cancelAnimationFrame(frame); if (typingOver.current === typing) end(); };
  }, [workflow]);
  const previousSetupId = useRef(actionSetup?.id);
  useEffect(() => {
    if (actionSetup && previousSetupId.current !== actionSetup.id) selectNodes([actionSetup.id], actionSetup.id);
    previousSetupId.current = actionSetup?.id;
  }, [actionSetup]);
  useEffect(() => {
    const added = composerActions(workflow).filter(node => !previousNodeIds.current.has(node.nodeId));
    previousNodeIds.current = new Set(workflow.nodes.map(node => node.nodeId));
    // Duplicate already selects every copy as one group. Preserve that explicit
    // selection while transferring a newly configured setup to its canonical ID.
    if (added.length && !added.every(node => selectedIdsRef.current.includes(node.nodeId)))
      selectNodes([added[0]!.nodeId], added[0]!.nodeId);
  }, [workflow]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The public selection stays untouched behind the private Canvas.
      if (privateMode) {
        if (!privateGraph || !canvasState().open || runActive || event.defaultPrevented || event.isComposing || event.repeat ||
          event.altKey || event.metaKey || event.ctrlKey || isTextEntry(event.target) || !(event.target instanceof Element) ||
          event.target.closest('dialog[open], [role="dialog"], [role="menu"]') ||
          (event.target !== document.body && !surfaceRef.current?.contains(event.target))) return;
        const id = event.target.closest('.react-flow__node-privateStep')?.getAttribute('data-id');
        const index = privateGraph.slots.findIndex(slot => slot.id === id);
        if (event.key === 'Escape') privateGraph.select(null);
        else if ((event.key === 'Enter' || event.key === ' ') && index >= 0 && !event.target.closest('button')) privateGraph.select(index);
        else if (event.key === 'Delete' || event.key === 'Backspace') privateGraph.removeSelected(index >= 0 ? index : undefined);
        else return;
        event.preventDefault();
        return;
      }
      // Dialogs own their keyboard interaction while the persistent canvas stays mounted.
      if (event.defaultPrevented || event.target instanceof Element && event.target.closest('dialog[open], [role="dialog"], [role="menu"], .react-flow__node-privateStep, .react-flow__node-automation, .private-workflow-tools')) return;
      if (event.isComposing || event.key === 'Process' || event.keyCode === 229 || event.altKey || event.metaKey) return;
      const textEntry = isTextEntry(event.target);
      if (event.key === 'Escape' && (selectedIdsRef.current.length || selectedEdge)) { event.preventDefault(); selectNodes([], null); return; }
      if (textEntry) return;
      if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof Element && !event.target.closest('button')) {
        const id = event.target.closest('.react-flow__node')?.getAttribute('data-id');
        if (id) { event.preventDefault(); selectNodes([id], id); return; }
      }
      // P0 approved UX (board 08): while this workflow executes, the Canvas changes nothing (undo/redo, deletions and edge removals included).
      if (runActive && ((event.ctrlKey || event.metaKey) || event.key === 'Delete' || event.key === 'Backspace')) return;
      if (event.ctrlKey || event.metaKey) {
        const key = event.key.toLowerCase();
        if (key === 'z' || (key === 'y' && !event.shiftKey)) {
          event.preventDefault();
          if (key === 'z' && !event.shiftKey) undo(); else redo();
          return;
        }
        return;
      }
      if (event.shiftKey) return;
      if (textEntry || (event.key !== 'Delete' && event.key !== 'Backspace')) return;
      if (selectedEdge) {
        event.preventDefault();
        if (!canDeleteCanvasEdge(workflow, selectedEdge.from, selectedEdge.to)) { setFeedback('This connection is required by the workflow.'); return; }
        dispatch({ type: 'DISCONNECT', from: selectedEdge.from, to: selectedEdge.to, source: 'CANVAS', baseRevision: workflow.revision });
        setSelectedEdge(null); setFeedback(''); return;
      }
      const selected = selectedIdsRef.current;
      if (!selected.length) return;
      event.preventDefault();
      // P04: a drafted card's removal selects the next one; a held key discards one card, never the whole draft.
      if (event.repeat && selected.some(id => id === actionSetup?.id && actionSetup.chat || queuedSetups.some(card => card.id === id))) return;
      // BUILD-SOLANA-MAINNET-001 (requirement D): every selected card is deleted; linked steps that cannot run without it go too, and are named.
      const removingSetup = Boolean(actionSetup && selected.includes(actionSetup.id));
      if (batchSetup && selected.includes(batchSetup.id)) discardBatchDraft?.(batchSetup.id);
      const canonicalSelection = selected.filter(id => id !== actionSetup?.id && workflow.nodes.some(node => node.nodeId === id));
      const plan = canonicalSelection.length ? resolveCanvasRemoval(workflow, canonicalSelection, context) : null;
      if (removingSetup) removeActionSetup();
      // P04: a drafted card still waiting its turn is discarded like any selected card.
      for (const queued of queuedSetups) if (selected.includes(queued.id)) removeActionSetup(queued.id);
      if (plan) dispatch({ type: 'REMOVE_MANY', nodeIds: canonicalSelection, source: 'CANVAS', baseRevision: workflow.revision });
      selectNodes([], null);
      if (plan?.cascaded.length) setFeedback(removalFeedback(plan.cascaded.length));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dispatch, workflow, context, actionSetup, queuedSetups, removeActionSetup, selectedEdge, select, undo, redo, runActive, batchSetup, discardBatchDraft, privateMode, privateGraph]);
  const previousEnvironment = useRef(environment);
  useEffect(() => {
    if (previousEnvironment.current === environment) return;
    previousEnvironment.current = environment;
    if (pending?.command.type === 'ADD_ROUTER_BRIDGE' || pending?.command.type === 'SET_ROUTER_BRIDGE') dismissProposal();
    else if (pending && ['ADD_CRYPTO_ACTION', 'SET_CRYPTO_ACTION', 'ADD_UNISWAP_LIQUIDITY', 'SET_UNISWAP_LIQUIDITY', 'ADD_SOLANA_LIQUIDITY', 'SET_SOLANA_LIQUIDITY', 'ADD_SUPPLY', 'SET_SUPPLY', 'ADD_BORROW', 'SET_BORROW', 'ADD_REPAY', 'SET_REPAY', 'ADD_WITHDRAW', 'SET_WITHDRAW'].includes(pending.command.type)) dismissProposal();
  }, [environment, pending, dismissProposal]);
  // BUILD-SOLANA-MAINNET-001: a step changes network only when the wallet's environment changes between Mainnet and Testnet, and then only to
  // its own network family's counterpart (Solana Devnet → Solana, never to another chain); a step without one stays as it is, blocked. Opening a
  // saved or handed-off workflow never re-networks it. A new draft that has no network yet starts on the environment's first network.
  const settledEnvironment = useRef<WalletEnvironment | null>(null);
  const environmentTransitions = useRef(0), assetTransitions = useRef(0), routeTransitions = useRef(0);
  useEffect(() => {
    if (!environment || environment === 'unknown') return;
    const previous = settledEnvironment.current;
    settledEnvironment.current = environment;
    if (previous && previous !== environment) environmentTransitions.current += 1;
  }, [environment]);
  useEffect(() => {
    if (!environment || environment === 'unknown') return;
    const transition = assetTransitions.current !== environmentTransitions.current;
    assetTransitions.current = environmentTransitions.current;
    // The Stocks card is Robinhood Chain only: it never moves to another network with the wallet environment.
    if (actionSetup && actionSetup.action !== 'bridge' && !(actionSetup.action === 'swap' && actionSetup.stocks)) {
      const available = cryptoNetworks(actionSetup.action, environment);
      const selection = actionSetup.cryptoSelection;
      // A new card starts on the network the connected EVM wallet is already on when it serves the action (FloFi never moves the wallet); a lending
      // card of an owner connected with Solana only starts on Solana (`newCardProfile`).
      const preferred = newCardProfile(actionSetup.action, environment, { evmAccount: wallet.account, evmChain: walletChainRef(wallet.chainId), solanaMainnet });
      const next = !available.length || available.some(profile => profile.network === selection?.network) ? null
        : selection ? counterpartSelection(selection, environment) : selectCryptoNetwork(actionSetup.action, preferred!.network);
      if (next) editCryptoSelection(actionSetup.id, next, wallet.account ?? undefined, true);
    }
    if (!transition) return;
    for (const node of workflow.nodes) {
      const selection = cryptoSelections[node.nodeId] ?? cryptoSelectionOf(node);
      if (!selection || !canSelectCryptoAssets(node, workflow) || composerSummary(workflow, node, context).action === 'Stocks') continue;
      const next = counterpartSelection(selection, environment);
      if (next && next !== selection) editCryptoSelection(node.nodeId, next, wallet.account ?? undefined);
    }
  }, [environment, actionSetup, workflow, cryptoSelections, editCryptoSelection, wallet.account, wallet.chainId, context, solanaMainnet]);
  useEffect(() => {
    if (environment !== 'mainnet' && environment !== 'testnet') return;
    const transition = routeTransitions.current !== environmentTransitions.current;
    routeTransitions.current = environmentTransitions.current;
    const option = ROUTER_NETWORK_OPTIONS[environment];
    const alignNetworks = (id: string, current: CanvasBridgeNetworks) => {
      // BUILD-RH-002: any route of the wallet's environment stays (mainnet: Base → Arbitrum One and the Robinhood Chain routes).
      const network = routerNetworkOfInput(current);
      if (network && ROUTER_NETWORK_OPTIONS[network].environment === environment) return;
      const patch: Partial<CanvasBridgeNetworks> = {
        ...(current.source !== option.source ? { source: option.source } : {}),
        ...(current.destination !== option.destination ? { destination: option.destination } : {}),
      };
      // Change only editable drafts; the canonical route still requires Review / Apply.
      if (Object.keys(patch).length) editBridgeNetworks(id, patch);
    };
    // A new card's universal pair (Solana in or out) is a mainnet route of its own: kept as chosen.
    if (actionSetup?.action === 'bridge' && !(environment === 'mainnet' && universalCanvasPair(bridgeSetupNetworks(actionSetup)))) alignNetworks(actionSetup.id, bridgeSetupNetworks(actionSetup));
    if (transition) for (const node of workflow.nodes) {
      const details = routerDetails(node);
      if (details && canEditCanvasAmount(node, context, workflow)) alignNetworks(node.nodeId, bridgeNetworkInputs[node.nodeId] ?? details);
    }
  }, [environment, actionSetup, workflow, context, bridgeNetworkInputs, editBridgeNetworks]);
  // BUILD-FLOFI-MAINNET-PRODUCT-001: a workflow saved or handed off on a test network before FloFi became Mainnet-only opens as it was (never
  // re-networked silently) and cannot be simulated. "Rebuild on <mainnet>" is the owner's explicit re-authoring: each step becomes a draft on its
  // network family's mainnet with its own amount, which the owner checks and applies before a fresh simulation and Review on real funds.
  const legacyNetworks = activeNetworkScope() === 'ENGINEERING' ? [] : workflowTestNetworks(workflow);
  const legacyMainnets = [...new Set(legacyNetworks.map(network => mainnetCounterpart(network.key)?.name).filter((name): name is string => Boolean(name)))];
  function rebuildOnMainnet() {
    for (const node of workflow.nodes) {
      const router = routerDetails(node);
      if (router && canEditCanvasAmount(node, context, workflow)) {
        const option = ROUTER_NETWORK_OPTIONS.mainnet, current = bridgeNetworkInputs[node.nodeId] ?? router;
        if (current.source !== option.source || current.destination !== option.destination) editBridgeNetworks(node.nodeId, { source: option.source, destination: option.destination });
        continue;
      }
      const selection = cryptoSelections[node.nodeId] ?? cryptoSelectionOf(node);
      if (!selection || !isTestNetwork(node.chainId) || !canSelectCryptoAssets(node, workflow)) continue;
      const next = counterpartSelection(selection, 'mainnet');
      if (next && next !== selection) editCryptoSelection(node.nodeId, next, wallet.account ?? undefined);
    }
  }
  const projectedNodes = useMemo<Node[]>(() => {
    const actionSelection = (id: string, selection: CryptoSelection, editable = true) => {
      const profiles = cryptoNetworks(selection.action, environment ?? 'unknown');
      const valid = profiles.some(profile => profile.network === selection.network);
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: one entry per network (Solana lending has one profile per protocol; the protocol is its own choice).
      return { selection, networks: [...new Set(profiles.filter(profile => editable || profile.network === selection.network).map(profile => profile.network))], valid,
        tokens: { source: valid ? editable ? cryptoTokenOptions(selection, 'source') : [selection.from] : [], destination: valid ? editable ? cryptoTokenOptions(selection, 'destination') : selection.to ? [selection.to] : [] : [] },
        onNetwork: (network: string) => { if (editable && profiles.some(profile => profile.network === network)) editCryptoSelection(id, selectCryptoNetwork(selection.action, network, selection), wallet.account ?? undefined); },
        onToken: (side: 'source' | 'destination', token: string) => { if (editable) editCryptoSelection(id, selectCryptoToken(selection, side, token)); },
        // BUILD-SOLANA-MAINNET-001 (requirement C): the arrow exchanges From and To as a draft (the old estimate is dropped and the draft re-quoted).
        ...(editable && invertCryptoSelection(selection) ? { onInvert: () => {
          const inverted = invertCryptoSelection(selection);
          if (!inverted) return;
          setProposedDrafts(current => new Set([...current, id]));
          editCryptoSelection(id, inverted);
        } } : {}),
        // BUILD AAVE-V3-CARD-CATALOG-FIX-001: a lending card names its registry reserve (exact address, for its icon) and, when it may be edited,
        // opens its market's live per-action Aave catalog in its own token picker. A card fixed by a composition keeps its single asset.
        ...(lendingAction(selection.action) ? (() => {
          // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend card names its market's exact asset (mint), offers the network's
          // protocols and the markets of its asset (Jupiter Lend SOL: Earn or a Borrow vault), and opens its protocol's live market list. Never the
          // Aave market read. A card fixed by a composition keeps its single market.
          if (selection.protocol) {
            const option = selection.market ? solanaLendingMarketOption(selection.market, selection.action) : null, funded = fundingOf(id, selection);
            return { ...(option ? { assetAddress: option.asset.mint } : {}), ...(editable && valid ? {
              protocols: lendingProtocols(selection.action, selection.network),
              onProtocol: (protocol: string) => { try { editCryptoSelection(id, selectCryptoProtocol(selection, protocol)); } catch { /* not offered on this network */ } },
              markets: lendingMarketChoices(selection).map(market => ({ id: market.marketId, product: market.product,
                pair: market.collateral && market.debt ? [market.collateral.symbol, market.debt.symbol] as const : null })),
              onMarket: (market: string) => { try { editCryptoSelection(id, selectCryptoMarket(selection, market)); } catch { /* not a market of this protocol */ } },
              lending: { kind: selection.action, network: selection.network, account: null, protocol: selection.protocol, ...(selection.market ? { market: selection.market } : {}),
                ...(funded ? { funded } : {}) } } : {}) };
          }
          const reserve = lendingReservesFor(selection.network).find(item => item.symbol === selection.from);
          const funded = fundingOf(id, selection);
          return { ...(reserve ? { assetAddress: reserve.asset } : {}), ...(editable && valid ? { lending: { kind: selection.action, network: selection.network,
            account: wallet.account ?? null, opened: openedBefore(id, selection.action), ...(funded ? { funded } : {}) } } : {}) };
        })() : {}),
      };
    };
    // BUILD AAVE-V3-CARD-CATALOG-FIX-001: a step that spends an earlier step's delivered output (a sequence such as Swap USDC → WETH → Supply WETH)
    // says so on its card. The link is the sequence runtime's exact asset identity of the saved steps; a draft that changes the network or the
    // reserve (even under the same label) is flagged before it is reviewed.
    const canvasSteps = composerActions(workflow).map(node => node.nodeId);
    function fundingOf(id: string, draft?: CryptoSelection) {
      const consumer = workflow.nodes.find(node => node.nodeId === id);
      return lendingCardFunding(sequence, id, canvasSteps, consumer ? cryptoSelectionOf(consumer) : null, draft);
    }
    // BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS04): every connected step says what it takes from the step before it — the runtime's own funding
    // (`sequence`: it spends what that step actually delivers) or, when connected but not funded, why not and what to change.
    function provenanceOf(id: string): ComposerCardData['provenance'] | null {
      const step = sequence?.steps.find(item => item.nodeId === id), producer = step && step.fundedBy !== null ? sequence!.steps[step.fundedBy] : undefined;
      // A draft that changes the card's network or asset is not yet what runs: no "inherited" claim until it is applied (workflow review).
      const drafted = Boolean(cryptoSelections[id] || bridgeNetworkInputs[id]);
      if (producer && !drafted && canvasSteps.indexOf(producer.nodeId) >= 0) return { step: canvasSteps.indexOf(producer.nodeId) + 1, state: 'inherited', message: PROVENANCE_MESSAGES.inherited };
      if (producer || drafted) return null;
      const graph = stepProvenance(workflow, id);
      if (graph.state !== 'mismatch' || canvasSteps.indexOf(graph.from) < 0) return null;
      return { step: canvasSteps.indexOf(graph.from) + 1, state: 'mismatch', message: PROVENANCE_MESSAGES[graph.reason] };
    }
    // Positions an earlier step of this workflow opens on the same chain (Withdraw after its Supply, Repay after its Borrow): open when this step runs.
    function openedBefore(id: string, kind: CryptoAction): readonly string[] {
      const opening = kind === 'withdraw' ? 'supply' : kind === 'repay' ? 'borrow' : null, index = canvasSteps.indexOf(id);
      const earlier = composerActions(workflow).slice(0, index < 0 ? undefined : index);
      return opening ? earlier.filter(node => node.actionType === opening).map(node => lendingNodeAsset(node as SemanticWorkflow['nodes'][number])).filter((asset): asset is string => Boolean(asset)) : [];
    }
    const stocksData = (id: string, selection: CryptoSelection, editable = true): NonNullable<ComposerCardData['stocks']> => {
      const side = selection.from === 'USDG' ? 'destination' : 'source';
      const equity = (side === 'source' ? selection.from : selection.to) ?? '';
      return { equity, side, ...(editable ? { onEquityChange: (symbol: string) => {
        if (symbol === equity) return;
        try { editCryptoSelection(id, selectCryptoToken(selection, side, symbol)); } catch { /* not in the current catalog */ }
      } } : {}) };
    };
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending card's detail follows its draft — the draft market, and for a FULL repay / withdraw
    // the amount being typed ("Repay all · spends at most …"). A draft that leaves Solana lending (an Aave network) has no Solana detail and no FULL
    // mode (applying it drops both, `solanaLendingKept`).
    const solanaLendingSummary = (summary: ReturnType<typeof composerSummary>, node: Workflow['nodes'][number], selection?: CryptoSelection | null): ReturnType<typeof composerSummary> => {
      const saved = solanaLendingDetails(node);
      if (!saved) return summary;
      const draft = selection ?? cryptoSelectionOf(node), option = draft?.market && lendingAction(draft.action) ? solanaLendingMarketOption(draft.market, draft.action) : null;
      const rest: ReturnType<typeof composerSummary> = { ...summary };
      delete rest.amountKind;
      if (!option) return { ...rest, detail: undefined };
      const typed = amountInputs[node.nodeId], symbol = option.asset.symbol;
      const amount = typed === undefined ? `${saved.amount} ${symbol}` : typed.trim() ? `${typed.trim()} ${symbol}` : null;
      const kind = solanaLendingAmountKind(saved);
      return { ...rest, detail: solanaLendingDetailLine(saved, amount, option.label), ...(kind ? { amountKind: kind } : {}) };
    };
    const selectedSummary = (summary: ReturnType<typeof composerSummary>, selection?: CryptoSelection | null) => !selection ? summary : {
      ...summary, chain: selection.network, provider: cryptoProfile(selection)!.provider,
      amount: `${summary.amount.split(' ')[0]} ${selection.from}`, detail: selection.action === 'swap' ? `${selection.from} → ${selection.to}` : summary.detail,
      ...(summary.liquidityValues ? { liquidityValues: summary.liquidityValues.map((value, index) => ({ ...value, token: index ? selection.to! : selection.from })) } : {}),
    };
    // BUILD-RH-002: an environment may offer several routes (mainnet: Base → Arbitrum One, Base/Arbitrum ⇄ Robinhood Chain); the destination
    // list follows the chosen source, and choosing a source keeps the destination only when it still forms a supported pair.
    // All five mainnets can be authored independently. A canonical legacy adapter changes only through an explicit Review/Apply.
    const bridgeSelection = (id: string, networks: CanvasBridgeNetworks, universalAllowed = false) => {
      const network = environment === 'mainnet' || environment === 'testnet' ? environment : null;
      const universal = universalAllowed && network === 'mainnet';
      // Keep the established EVM fallback (Base first) when a source change invalidates its destination. Solana remains independently selectable.
      const mainnets = [...Object.values(UNIVERSAL_CANVAS_LABEL).filter(label => label !== 'Solana'), 'Solana'];
      const choices = network && networks.source !== 'Bitcoin' ? routerChainChoices(network, networks.source) : null;
      // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): Bitcoin is a universal source too (native BTC through Relay). From Bitcoin, the destinations are
      // the verified Bitcoin-origin networks only (every account network; never Bitcoin itself).
      const fromBitcoin = (source: string) => source === UNIVERSAL_CANVAS_LABEL.bitcoin;
      const destinationsOf = (source: string) => mainnets.filter(label => label !== source && (!fromBitcoin(source) ||
        UNIVERSAL_BITCOIN_ORIGIN_DESTINATIONS.some(key => UNIVERSAL_CANVAS_LABEL[key] === label))) as CanvasBridgeNetworks['destination'][];
      const sources = universal ? mainnets.filter(label => label !== UNIVERSAL_CANVAS_LABEL.avalanche) : choices?.sources ?? [];
      const destinations = (universal ? destinationsOf(networks.source) : choices?.destinations ?? []) as CanvasBridgeNetworks['destination'][];
      const routed = routerNetworkOfInput(networks);
      return {
        source: sources, destination: destinations,
        valid: network !== null && (routed !== null && ROUTER_NETWORK_OPTIONS[routed].environment === network || universal && universalCanvasPair(networks) !== null),
        unavailable: universal ? [] : [network === 'testnet' ? ORCA_WHIRLPOOLS_DEVNET.network : JUPITER_SOLANA_MAINNET.network],
        onSelect: (side: 'source' | 'destination', selected: string) => {
          if (!network) return;
          if (side === 'source') {
            const source = sources.find(candidate => candidate === selected);
            if (!source) return;
            const next = universal ? destinationsOf(source) : routerChainChoices(network, source).destinations;
            const destination = next.includes(networks.destination) && networks.destination !== (source as string) ? networks.destination : next[0]!;
            // Into or out of Bitcoin the source asset changes kind (native BTC ⇄ the network's stablecoin), and from Bitcoin the received asset must be a
            // verified one (the destination's native coin when the current one is not): never a blank or an unverified pair.
            const assets = !universal || fromBitcoin(source) === fromBitcoin(networks.source) ? {} : fromBitcoin(source)
              ? { inputAsset: 'BTC', outputAsset: bitcoinOriginAsset(destination, networks.outputAsset) }
              : { inputAsset: defaultUniversalInputAsset(universalKeyOfCanvasLabel(source)!) };
            editBridgeNetworks(id, { source: source as CanvasBridgeNetworks['source'], ...destination !== networks.destination ? { destination } : {}, ...assets });
          } else {
            const destination = destinations.find(candidate => candidate === selected);
            if (destination) editBridgeNetworks(id, { destination, ...fromBitcoin(networks.source) ? { outputAsset: bitcoinOriginAsset(destination, networks.outputAsset) } : {} });
          }
        },
      };
    };
    /**
     * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): the asset a Bitcoin-origin card receives on `destination`: the current one when it is verified there,
     * else the destination's native coin (always verified).
     */
    const bitcoinOriginAsset = (destination: string, current: string | undefined): string => {
      const key = universalKeyOfCanvasLabel(destination);
      if (!key || !isUniversalAccountSource(key)) return current ?? '';
      const symbols = BITCOIN_ORIGIN_RELAY_OUTPUTS[key].map(output => output.symbol as string);
      return current && universalCanvasPair({ source: UNIVERSAL_CANVAS_LABEL.bitcoin, destination, outputAsset: current }) ? current
        : symbols.find(symbol => symbol === UNIVERSAL_NETWORKS[key].native.symbol) ?? symbols[0]!;
    };
    const bridgeTokens = (id: string, networks: CanvasBridgeNetworks) => ({
      references: { source: networks.inputAsset, destination: networks.outputAsset },
      source: universalKeyOfCanvasLabel(networks.source) ? universalFeaturedAssets(universalKeyOfCanvasLabel(networks.source)!) : [routerTokensOf(networks)?.token ?? 'USDC'],
      // From Bitcoin, only the verified Bitcoin-origin assets of the destination are offered.
      destination: networks.source === 'Bitcoin' && universalKeyOfCanvasLabel(networks.destination) && isUniversalAccountSource(universalKeyOfCanvasLabel(networks.destination)!)
        ? BITCOIN_ORIGIN_RELAY_OUTPUTS[universalKeyOfCanvasLabel(networks.destination) as UniversalSourceNetworkKey].map(output => output.symbol as string)
        : universalKeyOfCanvasLabel(networks.destination) ? universalFeaturedAssets(universalKeyOfCanvasLabel(networks.destination)!) : [routerTokensOf(networks)?.destinationToken ?? 'USDC'],
      onSelect: (side: 'source' | 'destination', reference: string) => {
        const key = universalKeyOfCanvasLabel(side === 'source' ? networks.source : networks.destination);
        if (!key) return;
        try { resolveUniversalAsset(key, reference); } catch { return; }
        // Retain the other side independently, including a different output asset on the same network pair.
        editBridgeNetworks(id, { inputAsset: networks.inputAsset ?? routerTokensOf(networks)?.token ?? defaultUniversalInputAsset(universalKeyOfCanvasLabel(networks.source)!),
          outputAsset: networks.outputAsset ?? routerTokensOf(networks)?.destinationToken ?? defaultUniversalInputAsset(universalKeyOfCanvasLabel(networks.destination)!),
          [side === 'source' ? 'inputAsset' : 'outputAsset']: reference });
      },
    });
    const bridgeInvert = (id: string, networks: CanvasBridgeNetworks): Pick<ComposerCardData, 'onInvertBridge'> => invertCanvasBridgeNetworks(networks) ? {
      onInvertBridge: () => { const reversed = invertCanvasBridgeNetworks(networks); if (reversed) editBridgeNetworks(id, reversed); },
    } : {};
    // BUILD-FLOFI-MAINNET-EXEC-002: a mainnet Bridge card's destination wallet, under its networks. Across ecosystems the owner's wallet of the
    // destination ecosystem fills it (session, then FloFi account, then Credentials; several: the owner chooses); within one ecosystem it is the
    // signing wallet. A typed address must belong to the destination network. '' keeps the automatic destination.
    // Review round 2: FloFi's own fallback wallet name ("Browser wallet") is shown in the reader's language.
    const destinationField = (id: string, networks: CanvasBridgeNetworks, canonical: string): CardDestination | undefined => {
      const sourceKey = universalKeyOfCanvasLabel(networks.source), destinationKey = universalKeyOfCanvasLabel(networks.destination);
      if (environment !== 'mainnet' || !sourceKey || !destinationKey || sourceKey === destinationKey) return undefined;
      // BTC-NATIVE-001: FloFi connects no Bitcoin wallet: the Bitcoin address is always typed or picked by the owner (nothing automatic). Bitcoin
      // Address Book: the account's saved Bitcoin addresses are the field's suggestions (a typing aid; never filled in, re-checked like a typed one).
      if (UNIVERSAL_NETWORKS[destinationKey].ecosystem === 'BITCOIN') {
        const typed = recipientInputs[id], value = typed ?? canonical, check = value.trim() ? checkDestinationAddress(destinationKey, value) : null;
        const candidates = savedRecipients.recipients.filter(recipient => recipient.ecosystem === 'BITCOIN' && checkDestinationAddress(destinationKey, recipient.address).ok)
          .map(recipient => ({ address: recipient.address, label: tr('Saved recipient: {0}', recipient.label) }));
        return { network: UNIVERSAL_NETWORKS[destinationKey].name, value, auto: null, autoAddress: null, candidates, label: 'Bitcoin address',
          offerCandidates: { label: 'Saved Bitcoin addresses' }, messages: {
            required: 'Required: the Bitcoin address that receives the BTC (bc1…, 1… or 3…).',
            invalid: 'Enter a valid Bitcoin Mainnet address (bc1…, 1… or 3…). Testnet addresses are not accepted.' },
          status: check ? check.ok ? 'valid' : check.code === 'DESTINATION_WRONG_ECOSYSTEM' ? 'wrong-ecosystem' : 'invalid' : 'required',
          placeholder: 'Bitcoin address (bc1…, 1… or 3…)', changed: typed !== undefined, onChange: (next: string) => editCanvasRecipient?.(id, next) };
      }
      // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): from Bitcoin every destination is across ecosystems (the owner's wallet of the destination receives).
      const destinations = destinationsOn(UNIVERSAL_NETWORKS[destinationKey].chain, everyDestination);
      const ecosystem = destinationEcosystemOf(destinationKey), network = UNIVERSAL_NETWORKS[destinationKey].name;
      const cross = UNIVERSAL_NETWORKS[sourceKey].ecosystem === 'BITCOIN' || destinationEcosystemOf(sourceKey) !== ecosystem;
      const resolution = ecosystem === 'evm' ? destinations.evm : destinations.solana;
      // Suggestions are the owner's wallets whose ADDRESS is valid for this destination (a mislabelled saved entry is never suggested).
      const tiers = [...destinations.inventory.session, ...destinations.inventory.account, ...destinations.inventory.saved]
        .filter(entry => entry.ecosystem === ecosystem && checkDestinationAddress(destinationKey, entry.address).ok);
      const candidates = tiers.filter((entry, index) => tiers.findIndex(other => (ecosystem === 'evm' ? other.address.toLowerCase() === entry.address.toLowerCase() : other.address === entry.address)) === index)
        .map(entry => ({ address: entry.address, label: destinationLabel(destinationKey, localizedProvider(entry, tr)) }));
      const session = destinations.inventory.session.find(entry => entry.ecosystem === ecosystem) ?? null;
      const auto = cross ? resolution.kind === 'RESOLVED' ? resolution.wallet : null : session;
      const typed = recipientInputs[id], value = typed ?? canonical;
      const check = value.trim() ? checkDestinationAddress(destinationKey, value) : null;
      // BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001: the same states the shared gate blocks Simulate on (`destinationRequirement`): EVM → EVM
      // keeps the signing wallet (no warning); across ecosystems a wallet still being read is `loading`, never "missing".
      const status: CardDestination['status'] = check ? check.ok ? 'valid' : check.code === 'DESTINATION_WRONG_ECOSYSTEM' ? 'wrong-ecosystem' : 'invalid'
        : !cross || resolution.kind === 'RESOLVED' ? 'valid' : resolution.kind === 'CHOOSE' ? resolution.unconfirmed ? 'unavailable' : 'choose'
        : resolution.kind === 'LOADING' ? 'loading' : resolution.kind === 'UNAVAILABLE' ? 'unavailable' : 'required';
      return { network, value, auto: auto ? destinationLabel(destinationKey, localizedProvider(auto, tr)) : null, autoAddress: auto?.address ?? null, candidates, status,
        placeholder: ecosystem === 'solana' ? 'Solana address' : 'Address (0x…)', changed: typed !== undefined, onChange: (next: string) => editCanvasRecipient?.(id, next),
        ecosystem: ecosystem === 'solana' ? 'Solana' : 'EVM',
        // Connecting a receiving wallet only reads its public address (the source wallet still signs); Solana through the page's Solana wallet
        // connection, EVM through the EVM one.
        // BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: a Solana selector closed without a connection says so too (the owner may type the address).
        onConnect: ecosystem === 'solana' ? solanaWallets ? async () => { if (!await solanaWallets.connect('solana:mainnet')) throw new Error('SOLANA_WALLET_NOT_CONNECTED'); } : undefined
          : async () => { if (!await wallet.connect()) throw new Error('EVM_WALLET_NOT_CONNECTED'); },
        // The account's wallets could not be read (after FloFi's own retry): the owner may ask again, and may still type the address.
        ...status === 'unavailable' ? { onRetry: retryAccountWallets } : {} };
    };
    // UX-001: a Send card's "To" field drafts the transfer's one canonical recipient; the network's transfer profile decides validity.
    const recipientField = (id: string, network: string | undefined, canonical: string | null): CardRecipient | undefined => {
      const policy = network ? recipientPolicy(network) : null;
      if (!network || !policy || policy.kind === 'UNSUPPORTED') return undefined;
      if (policy.kind === 'OWNER_ONLY') return { value: '', placeholder: 'Your connected wallet', ownerOnly: true, status: 'valid', onChange: () => undefined };
      const typed = id === actionSetup?.id ? actionSetup.cryptoRecipient : recipientInputs[id];
      const value = typed ?? (canonical && canonical !== 'CONNECTED_OWNER' ? canonical : '');
      return { value, ownerOnly: false, placeholder: typed === undefined && canonical === 'CONNECTED_OWNER' ? 'Your connected wallet' : policy.format.placeholder,
        status: typed === undefined && canonical ? 'valid' : checkRecipient(network, value).ok ? 'valid' : value.trim() ? 'invalid' : 'required',
        changed: typed !== undefined, onChange: (next: string) => editCanvasRecipient?.(id, next) };
    };
    const nodeRecipient = (node: Workflow['nodes'][number]) => {
      const transfer = transferDetails(node as Parameters<typeof transferDetails>[0]);
      return transfer ? recipientField(node.nodeId, cryptoSelections[node.nodeId]?.network ?? transfer.network, transfer.recipient) : undefined;
    };
    const setupRecipient = actionSetup?.cryptoSelection?.action === 'transfer' ? recipientField(actionSetup.id, actionSetup.cryptoSelection.network, null) : undefined;
    // UX-007: a swap card quotes what it shows — the committed action, or its unapplied draft as a preview snapshot that is never applied,
    // reviewed or simulated. An incomplete or invalid draft has nothing to quote.
    const liveQuoteTarget = (id: string): { estimateWorkflow?: Workflow; estimateNodeId: string } => {
      if (id !== actionSetup?.id && amountInputs[id] === undefined && !cryptoSelections[id] && !bridgeNetworkInputs[id] && recipientInputs[id] === undefined) return { estimateWorkflow: workflow, estimateNodeId: id };
      try {
        const preview = editorReducer(state, canvasAmountCommand(state, id === actionSetup?.id ? actionSetup : null, amountInputs, id, context, bridgeNetworkInputs, cryptoSelections, recipientInputs), context);
        const nodeId = id === actionSetup?.id ? preview.workflow.nodes.find(node => !workflow.nodes.some(previous => previous.nodeId === node.nodeId))?.nodeId : id;
        return !preview.error && nodeId ? { estimateWorkflow: preview.workflow, estimateNodeId: nodeId } : { estimateNodeId: id };
      } catch { return { estimateNodeId: id }; }
    };
    const proposalTarget = pending?.authoringId ?? (pending ? singleAmountProposalTarget(workflow, pending.command) : null);
    const contextualTarget = pending?.command.source === 'CHAT' ? proposalTarget ?? poolProposalTarget(pending.command) : null;
    const reviewedAmountEdit = (node: Workflow['nodes'][number]) => amountEditNeedsReview(node.actionType,
      { reserveDraft: Boolean(cryptoSelections[node.nodeId]), proposalPending: Boolean(pending && proposalTarget === node.nodeId) });
    // BUILD-FLOFI-BUILDER-UX-002: a step the chat or a proposal just added sits beside the step it consumes, or in the next free slot (layout only).
    const setupPosition = actionSetup ? canvasLayout[actionSetup.id] : undefined;
    const positions = shownCanvasPositions(composerActions(workflow), canvasLayout, { lending: isLendingComposition(workflow),
      occupied: [...setupPosition ? [setupPosition] : [], ...queuedSetups.flatMap(queued => canvasLayout[queued.id] ? [canvasLayout[queued.id]!] : [])] });
    const projected: Node[] = composerActions(workflow).map((node, index) => ({
    id: node.nodeId, type: 'workflow',
    ariaLabel: tr('Step {0}: {1}', index + 1, tr(composerSummary(workflow, node, context).action)),
    position: positions[node.nodeId]!,
    selected: selectedIds.includes(node.nodeId) || selectedId === node.nodeId,
    data: { composer: true, connectable: true, ...(['asset.swap.exact-input', 'asset.bridge'].includes(node.actionType) ? liveQuoteTarget(node.nodeId)
      : { estimateNodeId: node.nodeId, ...cryptoSelections[node.nodeId] ? {} : { amountAssets: node.inputs.filter(input => input.kind === 'QUANTITY').map(input => input.value.asset) } }),
      estimateOwner: node.chainId.startsWith('solana:') ? estimateOwner : wallet.account,
      // BUILD-FLOFI-MAINNET-EXEC-002: a read-only bridge quote to the other ecosystem uses the owner's resolved destination wallet.
      estimateEvmOwner: wallet.account ?? resolvedAddress(destinations.evm), estimateSolanaOwner: estimateOwner ?? resolvedAddress(destinations.solana),
      contextualProposal: contextualTarget === node.nodeId, onOpenSettings: () => { selectNodes([node.nodeId], node.nodeId); openSettings?.(node.nodeId); }, settingsOpen: settingsId === node.nodeId, step: index + 1, selected: selectedId === node.nodeId,
      vertical: isLendingComposition(workflow), summary: solanaLendingSummary(selectedSummary(composerSummary(workflow, node, context), cryptoSelections[node.nodeId]), node, cryptoSelections[node.nodeId]),
      // The rows read the saved step: hidden while a network, pair or route draft on this card could change them.
      ...(cryptoSelections[node.nodeId] || bridgeNetworkInputs[node.nodeId] ? {} : { params: canvasCardParams(node) }),
      ...(cryptoSelectionOf(node) ? { actionSelection: actionSelection(node.nodeId, cryptoSelections[node.nodeId] ?? cryptoSelectionOf(node)!, canSelectCryptoAssets(node, workflow)) } : {}),
      ...(composerSummary(workflow, node, context).action === 'Stocks' && (cryptoSelections[node.nodeId] ?? cryptoSelectionOf(node)) ? { stocks: stocksData(node.nodeId, cryptoSelections[node.nodeId] ?? cryptoSelectionOf(node)!, canSelectCryptoAssets(node, workflow)) } : {}),
      ...(routerDetails(node) ? {
        summary: { ...composerSummary(workflow, node, context), chain: `${(bridgeNetworkInputs[node.nodeId] ?? routerDetails(node)!).source} → ${(bridgeNetworkInputs[node.nodeId] ?? routerDetails(node)!).destination}`,
          bridgePair: bridgePairLabel(bridgeNetworkInputs[node.nodeId] ?? routerDetails(node)!),
          amount: `${composerSummary(workflow, node, context).amount.split(' ')[0]} ${bridgePairLabel(bridgeNetworkInputs[node.nodeId] ?? routerDetails(node)!).split(' → ')[0]}` },
        ...(canEditCanvasAmount(node, context, workflow) ? { networkSelection: bridgeSelection(node.nodeId, bridgeNetworkInputs[node.nodeId] ?? routerDetails(node)!, true), tokenSelection: bridgeTokens(node.nodeId, bridgeNetworkInputs[node.nodeId] ?? routerDetails(node)!), ...bridgeInvert(node.nodeId, bridgeNetworkInputs[node.nodeId] ?? routerDetails(node)!),
          ...(() => { const networks = bridgeNetworkInputs[node.nodeId] ?? routerDetails(node)!, router = routerDetails(node)!;
            // A 0x recipient of the Router step stays exactly when Apply keeps it (one shared rule: `keptBridgeRecipient`).
            const keep = keptBridgeRecipient({ source: universalKeyOfCanvasLabel(router.source), destination: universalKeyOfCanvasLabel(router.destination), recipient: router.recipient },
              universalKeyOfCanvasLabel(networks.source), universalKeyOfCanvasLabel(networks.destination));
            const field = destinationField(node.nodeId, networks, keep); return (field ? { destination: field } : {}) as Partial<Pick<ComposerCardData, 'destination'>>; })() } : {}),
      } : {}),
      ...(universalBridgeDetails(node) ? (() => {
        const networks = bridgeNetworkInputs[node.nodeId] ?? universalCanvasNetworks(universalBridgeDetails(node)!);
        return { summary: { ...composerSummary(workflow, node, context), chain: `${networks.source} → ${networks.destination}`, bridgePair: bridgePairLabel(networks), amount: `${amountInputs[node.nodeId] ?? universalBridgeDetails(node)!.amount} ${bridgePairLabel(networks).split(' → ')[0]}` },
          networkSelection: bridgeSelection(node.nodeId, networks, true), tokenSelection: bridgeTokens(node.nodeId, networks), ...bridgeInvert(node.nodeId, networks),
          ...(() => { const details = universalBridgeDetails(node)!;
            const keep = keptBridgeRecipient(details, universalKeyOfCanvasLabel(networks.source), universalKeyOfCanvasLabel(networks.destination));
            const field = canEditCanvasAmount(node, context, workflow) ? destinationField(node.nodeId, networks, keep) : undefined; return (field ? { destination: field } : {}) as Partial<Pick<ComposerCardData, 'destination'>>; })() };
      })() : {}),
      ...(composerSummary(workflow, node, context).action === 'Pool / Liquidity' ? { poolProposal: {
        nodeId: node.nodeId, formId: poolReviewFormId(node.nodeId), canReview: selectedId === node.nodeId,
        canApply: Boolean((!cryptoSelectionOf(node) || actionSelection(node.nodeId, cryptoSelections[node.nodeId] ?? cryptoSelectionOf(node)!).valid) && pending?.valid && poolProposalTarget(pending.command) === node.nodeId && pending.command.baseRevision === workflow.revision),
        onApply: applyProposal,
      } } : {}),
      ...(node.actionType === 'asset.transfer' && nodeRecipient(node) ? { recipient: nodeRecipient(node)! } : {}),
      // V2-UX-TRANSFERS-002: offered on a Send that is the workflow's only step (its own transfer flow keeps the message with its run).
      ...(node.actionType === 'asset.transfer' && transferDetails(node as Parameters<typeof transferDetails>[0])?.network !== 'Bitcoin' && composerActions(workflow).length === 1 && nodeRecipient(node) && !nodeRecipient(node)!.ownerOnly ? { message: {
        value: messageDrafts.get(transferMessageKey(workflow.workflowId, node.nodeId)) ?? '', available: messagesAvailable,
        onChange: (next: string) => setTransferMessage(transferMessageKey(workflow.workflowId, node.nodeId), next) } } : {}),
      ...(lendingAction(node.actionType as CryptoAction) && fundingOf(node.nodeId, cryptoSelections[node.nodeId]) ? { funding: fundingOf(node.nodeId, cryptoSelections[node.nodeId])! }
        : provenanceOf(node.nodeId) ? { provenance: provenanceOf(node.nodeId)! } : {}),
      // BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: an ordinary Aave amount edit applies on Enter (no Review/Apply); a reserve picked on the card,
      // a waiting (e.g. chat) proposal, or a Send keeps the reviewed proposal and its button.
      ...(['supply', 'borrow', 'repay', 'withdraw', 'asset.transfer'].includes(node.actionType) && reviewedAmountEdit(node) ? { supplyProposal: {
        formId: supplyReviewFormId(node.nodeId), reviewLabel: `Review ${composerSummary(workflow, node, context).action} change`, canReview: selectedId === node.nodeId,
        hasProposal: Boolean(pending && proposalTarget === node.nodeId),
        canApply: Boolean((!cryptoSelectionOf(node) || actionSelection(node.nodeId, cryptoSelections[node.nodeId] ?? cryptoSelectionOf(node)!).valid) && pending?.valid && proposalTarget === node.nodeId && pending.command.baseRevision === workflow.revision),
        onApply: applyProposal,
      } } : {}),
      validation: node.actionType !== 'supply' && amountInputs[node.nodeId] !== undefined
        ? { ...composerNodeState(review, node.nodeId), status: 'Check amount', tone: 'warning' }
        : composerNodeState(review, node.nodeId),
      cardStatus: canvasCardStatus(composerNodeState(review, node.nodeId), hasCanvasDraft({ amountInputs, cryptoSelections, bridgeNetworkInputs, recipientInputs }, node.nodeId)),
      ...(canEditCanvasAmount(node, context, workflow) ? { amountEditor: {
        ...(['supply', 'borrow', 'repay', 'withdraw', 'asset.transfer'].includes(node.actionType) && reviewedAmountEdit(node) ? { formId: supplyReviewFormId(node.nodeId) } : {}),
        value: amountInputs[node.nodeId] ?? composerSummary(workflow, node, context).amount.split(' ')[0]!,
        changed: amountInputs[node.nodeId] !== undefined, simulates: draftReady,
        ...((composerSummary(workflow, node, context).action === 'Stocks' && cryptoSelections[node.nodeId]) || proposedDrafts.has(node.nodeId) ? { autoApply: false } : {}),
        canApply: Boolean((!cryptoSelectionOf(node) || actionSelection(node.nodeId, cryptoSelections[node.nodeId] ?? cryptoSelectionOf(node)!).valid) && (!routerDetails(node) || bridgeSelection(node.nodeId, bridgeNetworkInputs[node.nodeId] ?? routerDetails(node)!, true).valid) && pending?.valid && pending.authoringId === node.nodeId && pending.authoringAmount === actionReviewValue(null, node.nodeId, amountInputs[node.nodeId], bridgeNetworkInputs[node.nodeId], cryptoSelections[node.nodeId], recipientInputs[node.nodeId]) && pending.command.baseRevision === workflow.revision),
        onChange: (value: string) => editCanvasAmount(node.nodeId, value),
        onReview: () => reviewCanvasAmount(node.nodeId), onCancel: () => cancelCanvasAmount(node.nodeId),
        onApply: applyProposal, onCommit: (pause = false) => commitCanvasAmount(node.nodeId, { pause }),
        blocked: cryptoSelectionOf(node) && !actionSelection(node.nodeId, cryptoSelections[node.nodeId] ?? cryptoSelectionOf(node)!).valid ? 'Choose a network available for the connected wallet.'
          : // BUILD-FLOFI-MAINNET-EXEC-002: a bridge first applied as a Base → Arbitrum USDC Router step and then re-pointed on its card (e.g.
          // Arbitrum WETH → Solana USDC after a swap) is a valid universal pair on mainnet: judged as the pickers offer it, never "Choose matching networks".
          routerDetails(node) && !bridgeSelection(node.nodeId, bridgeNetworkInputs[node.nodeId] ?? routerDetails(node)!, true).valid ? 'Choose matching networks.' : null,
      } } : {}) },
    }));
    if (actionSetup) projected.push({ id: actionSetup.id, type: 'workflow', ariaLabel: tr('Step {0}: {1}', projected.length + 1, tr(setupSummary(actionSetup, context).action)),
      position: canvasLayout[actionSetup.id] ?? defaultCanvasPosition(projected.length), selected: selectedId === actionSetup.id,
      data: { composer: true, connectable: false, ...(['swap', 'bridge'].includes(actionSetup.action) ? { ...liveQuoteTarget(actionSetup.id), estimateOwner: estimateOwner ?? wallet.account,
        estimateEvmOwner: wallet.account, estimateSolanaOwner: estimateOwner } : {}),
        onOpenSettings: () => { selectNodes([actionSetup.id], actionSetup.id); openSettings?.(actionSetup.id); }, settingsOpen: settingsId === actionSetup.id, step: projected.length + 1, selected: selectedId === actionSetup.id, vertical: false,
        summary: setupSummary(actionSetup, context),
        ...(actionSetup.action === 'swap' && actionSetup.stocks && actionSetup.cryptoSelection ? { stocks: stocksData(actionSetup.id, actionSetup.cryptoSelection) } : {}),
        ...(actionSetup.action !== 'bridge' ? { actionSelection: actionSelection(actionSetup.id, actionSetup.cryptoSelection ?? selectCryptoNetwork(actionSetup.action as CryptoAction, actionSetup.action === 'swap' ? context.assets.USDC.asset.chainId === 'eip155:84532' ? 'Base Sepolia' : 'Base' : 'Base Sepolia')) } : {}),
        ...(actionSetup.action === 'bridge' ? { networkSelection: bridgeSelection(actionSetup.id, bridgeSetupNetworks(actionSetup), true), tokenSelection: bridgeTokens(actionSetup.id, bridgeSetupNetworks(actionSetup)), ...bridgeInvert(actionSetup.id, bridgeSetupNetworks(actionSetup)),
          ...(() => { const field = destinationField(actionSetup.id, bridgeSetupNetworks(actionSetup), ''); return (field ? { destination: field } : {}) as Partial<Pick<ComposerCardData, 'destination'>>; })() } : {}),
        ...(actionSetup.action === 'swap' ? { tokenSelection: {
          source: directions.map(direction => inputSymbol(direction)), destination: directions.map(direction => outputSymbol(direction)),
          onSelect: (side: 'source' | 'destination', symbol: string) => {
            const direction = directions.find(direction => (side === 'source' ? inputSymbol(direction) : outputSymbol(direction)) === symbol);
            if (direction) editSwapSetupDirection(actionSetup.id, direction);
          },
        } } : {}),
        validation: { findings: [], status: 'Draft', tone: 'neutral', message: undefined, next: undefined },
        cardStatus: canvasCardStatus({ status: 'Draft', tone: 'neutral' }, true),
        ...(actionSetup.action === 'pool' ? { poolProposal: { nodeId: actionSetup.id, formId: poolReviewFormId(actionSetup.id),
          canReview: selectedId === actionSetup.id && !actionSetup.followOnIssue,
          canApply: Boolean(Boolean(actionSetup.cryptoSelection && actionSelection(actionSetup.id, actionSetup.cryptoSelection).valid) && pending?.valid && pending.authoringId === actionSetup.id && pending.authoringAmount === actionReviewValue(actionSetup, actionSetup.id, undefined) && pending.command.baseRevision === workflow.revision), onApply: applyProposal } } : {}),
        ...(setupRecipient ? { recipient: setupRecipient } : {}),
        // P0 workflow execution: a Supply, Borrow, Repay, Withdraw or Send card just added from the toolbox applies like Swap and Bridge — Enter,
        // leaving the card or Simulate — with no Review/Apply proposal (nothing is signed or sent by an edit). Not the typing pause: applying turns the draft
        // into a new step (a new node), which must not happen while the owner is still typing. While more drafted cards wait behind it the pause does
        // apply it (P03): nothing else would open the next one, and the typing goes on in the step's own field (`commitSetup`).
        ...(actionSetup.action !== 'pool' ? { amountEditor: { value: actionSetup.amount, changed: true, autoApply: false, newStep: true, ...(queuedSetups.length ? { queued: true } : {}), onChange: (value: string) => editCanvasAmount(actionSetup.id, value),
          canApply: Boolean((actionSetup.action === 'bridge' || Boolean(actionSetup.cryptoSelection && actionSelection(actionSetup.id, actionSetup.cryptoSelection).valid)) && (actionSetup.action !== 'bridge' || bridgeSelection(actionSetup.id, bridgeSetupNetworks(actionSetup), true).valid) && pending?.valid && pending.authoringId === actionSetup.id && pending.authoringAmount === actionReviewValue(actionSetup, actionSetup.id, undefined) && pending.command.baseRevision === workflow.revision),
          onReview: () => reviewCanvasAmount(actionSetup.id), onApply: applyProposal, onCommit: (pause = false) => commitSetup(actionSetup.id, pause),
          blocked: actionSetup.followOnIssue ? FOLLOW_ON_SELECTION_MESSAGES[actionSetup.followOnIssue] : actionSetup.action === 'bridge' ? bridgeSelection(actionSetup.id, bridgeSetupNetworks(actionSetup), true).valid ? null : 'Choose matching networks.'
            : actionSetup.cryptoSelection && actionSelection(actionSetup.id, actionSetup.cryptoSelection).valid ? null : 'Choose a network available for the connected wallet.' } } : {}),
      } });
    // BUILD-FLOFI-PRODUCT-FIX-004 (P04): the steps the chat drafted after the card being set up, in order. Each shows what is known (action, network,
    // assets) and takes its amount when the cards before it are applied: one card is set up at a time, so the steps keep the person's order.
    for (const queued of queuedSetups) projected.push({ id: queued.id, type: 'workflow', ariaLabel: tr('Step {0}: {1}', projected.length + 1, tr(setupSummary(queued, context).action)),
      position: canvasLayout[queued.id] ?? defaultCanvasPosition(projected.length), selected: selectedId === queued.id,
      data: { composer: true, connectable: false, step: projected.length + 1, selected: selectedId === queued.id, vertical: false, summary: setupSummary(queued, context),
        onOpenSettings: () => selectNodes([queued.id], queued.id), settingsOpen: false,
        validation: { findings: [], status: 'Draft', tone: 'neutral', message: EARLIER_DRAFT_FIRST, next: undefined },
        cardStatus: canvasCardStatus({ status: 'Draft', tone: 'neutral' }, true) } });
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (WS02): an authored Batch Payment card edits its recipients in place; a new one is a draft card.
    for (const [index, card] of projected.entries()) {
      const saved = savedBatchPayment(workflow.nodes.find(node => node.nodeId === card.id) as Parameters<typeof savedBatchPayment>[0]);
      if (!saved) continue;
      const stored = batchDrafts[card.id], draft = stored && batchDraftWithSavedAsset(stored, saved.input);
      // FE-BATCH-06: while a draft exists the card's header names the draft's network (its fields show the draft), and the card is a draft.
      projected[index] = { ...card, data: { ...card.data, batchPayment: batchCardData(card.id, draft ?? saved.input, card.id),
        ...draft ? { summary: { ...(card.data.summary as ComposerCardData['summary']), chain: draft.network }, cardStatus: canvasCardStatus({ status: 'Draft', tone: 'neutral' }, true) } : {} } };
    }
    if (batchSetup) {
      const draft = batchDrafts[batchSetup.id] ?? defaultBatchPaymentDraft();
      projected.push({ id: batchSetup.id, type: 'workflow', ariaLabel: tr('Step {0}: {1}', projected.length + 1, tr('Batch Payment')),
        position: batchSetup.position, selected: selectedId === batchSetup.id,
        data: { composer: true, connectable: false, step: projected.length + 1, selected: selectedId === batchSetup.id, vertical: false,
          summary: { action: 'Batch Payment', provider: 'Wallet batch', chain: draft.network, amount: '', detail: undefined, bridgePair: undefined, linked: false, risk: undefined },
          validation: { findings: [], status: 'Draft', tone: 'neutral', message: undefined, next: undefined },
          cardStatus: canvasCardStatus({ status: 'Draft', tone: 'neutral' }, true), batchPayment: batchCardData(batchSetup.id, draft, null, !batchSetup.edited) } });
    }
    return projected;
  }, [environment, state, workflow, sequence, actionSetup, queuedSetups, proposedDrafts, draftReady, amountInputs, bridgeNetworkInputs, cryptoSelections, recipientInputs, messageDrafts, messagesAvailable, editCanvasRecipient, editCryptoSelection, wallet.account, wallet.connect, solanaWallets, estimateOwner, destinations, selectedId, selectedIds, context, canvasLayout, review, editCanvasAmount, editSwapSetupDirection, editBridgeNetworks, reviewCanvasAmount, commitCanvasAmount, cancelCanvasAmount, openSettings, settingsId, pending, applyProposal, catalog.version, tr, batchSetup, batchDrafts, editBatchDraft, discardBatchDraft, applyBatchDraft]);
  // Live pointer positions stay in React Flow state; layout is committed on release.
  // BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the execution state joins each card's data (no position, size or content change). A card whose
  // step has started executing keeps the estimate it shows and asks for no new one (`useLiveQuote` frozen); a waiting step keeps its live estimate.
  const execution = canvasExecutionFor(executionInput, workflow);
  const shownNodes = useMemo<Node[]>(() => !execution ? projectedNodes : projectedNodes.map(node => {
    const step = execution.nodes[node.id];
    if (!step) return node;
    const data: Record<string, unknown> = { ...node.data, execution: step };
    const shown: Node = { ...node, data };
    if (step.visual !== 'waiting' && node.ariaLabel) shown.ariaLabel = `${node.ariaLabel} · ${tr(CANVAS_VISUAL_LABEL[step.visual])}`;
    return shown;
  }), [projectedNodes, execution, tr]);
  const localSlots = useMemo<Node[]>(() => {
    if (!privateGraph || !privateMode) return [];
    return privateGraph.slots.map(({ id, mount }, i) => ({
      id, type: 'privateStep', data: { mount }, ariaLabel: tr('Step {0}: {1}', i + 1, privateGraph.labels[i] ?? ''), style: { outline: 'none' }, selectable: false, connectable: false, deletable: false,
      position: { x: 85 + i * 360, y: 90 },
    }));
  }, [privateGraph, privateMode, tr]);
  // BUILD-FLOFI-AUTOMATION-CANVAS-001: the Automation card is a Canvas card, not a workflow step (the workflow and its hash never hold it). Its
  // one link, to the operation it prepares, is drawn from the card's own record; its position is kept with that record.
  const automation = useCanvasAutomation();
  const automationCard = automation?.card ?? null;
  const automationNodes = useMemo<Node[]>(() => automationCard ? [{ id: AUTOMATION_CARD_ID, type: 'automation', data: {}, selectable: false, deletable: false,
    // A card opened from Automations has no place yet: below the workflow's cards, where it overlaps none of them.
    position: automationCard.position ?? { x: 85, y: shownNodes.reduce((y, node) => Math.max(y, node.position.y + 460), 90) } }] : [], [automationCard, shownNodes]);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(shownNodes);
  useLayoutEffect(() => {
    setNodes(current => (privateMode ? localSlots : [...shownNodes, ...automationNodes]).map(node => {
      const previous = current.find(item => item.id === node.id);
      if (previous?.type === 'privateStep' && node.type === 'privateStep' && previous.data.moved)
        return { ...node, data: { ...node.data, moved: true }, position: previous.position, ...previous.measured && { measured: previous.measured } };
      return previous?.measured ? { ...node, measured: previous.measured } : node;
    }));
  }, [shownNodes, localSlots, automationNodes, setNodes, privateMode]);
  // Only the workflow's own links are drawn (composerConnections); BUILD-FLOFI-BUILDER-UX-002: as thin curves with a small arrow and a short label
  // that fits between cards ("Then" for a link that only orders two steps; a link that passes a value keeps its own). The full label names the edge.
  const edges = useMemo(() => composerConnections(workflow).map(edge => {
    const selected = selectedEdge?.from === edge.source && selectedEdge?.to === edge.target;
    // BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: while this workflow executes, a link takes its dependency's recorded state.
    const visual = execution ? edgeExecution(execution, edge.source, edge.target) : null;
    const stroke = visual && visual !== 'waiting' ? EDGE_STROKE[visual] : selected ? 'var(--edge-active)' : 'var(--edge-line)';
    return { ...edge,
    label: tr(edgeLabel(edge.label)), ariaLabel: tr(edgeAccessibleLabel(edge.label)),
    sourceHandle: 'output', targetHandle: 'input', type: 'default', animated: false,
    ...visual ? { className: `canvas-execution-edge canvas-execution-edge-${visual}`, data: { execution: visual } } : {},
    markerEnd: { type: MarkerType.ArrowClosed, width: 11, height: 11, color: stroke },
    selected,
    style: { stroke, strokeWidth: selected || visual && visual !== 'waiting' ? 2 : 1.5 },
    ...CANVAS_EDGE_LABEL,
  }; }), [workflow, selectedEdge, tr, execution]);
  const graphEdges = useMemo<Edge[]>(() => {
    const stroke = 'var(--edge-line)';
    const target = automation?.linked ? automationCard?.target : null;
    const link = target ? [{ id: 'automation:' + target, source: AUTOMATION_CARD_ID, target, type: 'default', className: 'automation-link',
      sourceHandle: 'output', targetHandle: 'input', selectable: false, deletable: false, reconnectable: false,
      label: tr('Prepares'), ariaLabel: tr('Prepares: the automation prepares this operation'), style: { stroke, strokeWidth: 1.5, strokeDasharray: '5 4' },
      markerEnd: { type: MarkerType.ArrowClosed, width: 11, height: 11, color: stroke }, ...CANVAS_EDGE_LABEL }] : [];
    if (!privateMode) return link.length ? [...edges, ...link] : edges;
    const order = localSlots.flatMap(({ id: target }, i) => {
      const sources = i ? [localSlots[i - 1]!.id] : [];
      return sources.map(source => ({
        id: 'order:' + source + ':' + target, source, target, type: 'default', className: 'private-order',
        sourceHandle: 'output', targetHandle: 'input', selectable: false, deletable: false, reconnectable: false,
        label: tr('Then'), ariaLabel: tr('Then: after the previous step'), style: { stroke, strokeWidth: 1.5 },
        markerEnd: { type: MarkerType.ArrowClosed, width: 11, height: 11, color: stroke }, ...CANVAS_EDGE_LABEL,
      }));
    });
    return order;
  }, [edges, localSlots, privateMode, tr, automation?.linked, automationCard?.target]);
  function addAction(action: RailAction) {
    if (actionSetup) { selectNodes([actionSetup.id], actionSetup.id); setFeedback('Configure this action before adding another.'); return; }
    if (batchSetup) { selectNodes([batchSetup.id], batchSetup.id); setFeedback('Configure this action before adding another.'); return; }
    if (action === 'batch') {
      let slot = projectedNodes.length, position = defaultCanvasPosition(slot);
      while (nodes.some(node => node.type !== 'privateStep' && Math.abs(node.position.x - position.x) < CANVAS_CLEARANCE.x && Math.abs(node.position.y - position.y) < CANVAS_CLEARANCE.y)) position = defaultCanvasPosition(++slot);
      if (!startBatchSetup) return;
      const id = startBatchSetup(position);
      selectNodes([id], id); setFeedback(''); setLastAdded(action);
      return;
    }
    if (action === 'stocks') {
      let slot = projectedNodes.length, position = defaultCanvasPosition(slot);
      while (nodes.some(node => node.type !== 'privateStep' && Math.abs(node.position.x - position.x) < CANVAS_CLEARANCE.x && Math.abs(node.position.y - position.y) < CANVAS_CLEARANCE.y)) position = defaultCanvasPosition(++slot);
      const id = startStocksSetup(position);
      selectNodes([id], id); setFeedback(''); setLastAdded(action);
      return;
    }
    if (action === 'pool' || action === 'swap' || action === 'bridge' || action === 'supply' || action === 'borrow' || action === 'repay' || action === 'withdraw' || action === 'transfer') {
      // An owner connected with Solana only starts a lending card on Solana, where the signing wallet owns the position (no EVM beneficiary to set).
      const solanaStart = environment && ['supply', 'borrow', 'repay', 'withdraw'].includes(action)
        ? solanaOnlyLendingStart(action as CryptoAction, environment, { evmAccount: wallet.account, solanaMainnet }) : null;
      if (['supply', 'borrow', 'repay'].includes(action) && !wallet.account && !solanaStart) { setFeedback('Connect your wallet to set the beneficiary before adding this action.'); return; }
      let slot = composerActions(workflow).length;
      let position = defaultCanvasPosition(slot);
      while (nodes.some(node => node.type !== 'privateStep' && Math.abs(node.position.x - position.x) < CANVAS_CLEARANCE.x && Math.abs(node.position.y - position.y) < CANVAS_CLEARANCE.y)) position = defaultCanvasPosition(++slot);
      // BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS04): the previous step's live estimate (already shown on its card) starts the new card's amount
      // when the new card spends exactly that output; the person can change it, and execution spends min(it, what actually settles).
      // Not while the previous card shows an unapplied draft (its visible estimate is the draft's, not the committed step's).
      const tail = terminalStep(workflow), source = tail && 'node' in tail && tail.output.kind === 'asset' && !hasCanvasDraft({ amountInputs, cryptoSelections, bridgeNetworkInputs, recipientInputs }, tail.node.nodeId) ? tail : null;
      const estimate = source && source.output.kind === 'asset' ? knownLiveEstimate(workflow, source.node.nodeId) : null;
      const inherited = source && source.output.kind === 'asset' ? inheritedAmount(estimate, source.output.asset.decimals, source.output.asset.address === null) : null;
      if (inherited) takenFromPlan({ workflow, context }, inherited);
      const id = startActionSetup(action, position, wallet.account ?? undefined, environment, inherited ?? undefined, source?.node.nodeId, solanaStart ?? undefined);
      selectNodes([id], id); setFeedback(''); setLastAdded(action); return;
    }
    let command;
    try { command = canvasAddCommand(action, workflow.revision, wallet.account); }
    catch (cause) { setFeedback(cause instanceof Error ? cause.message : 'Connect your wallet to add this action.'); return; }
    const preview = editorReducer(state, command, context);
    if (preview.error) {
      setFeedback(/ISOLATED|WORKFLOW_MUST_BE_EMPTY/.test(preview.error)
        ? 'This action requires a separate workflow. Use Supply → Borrow → Swap for the supported connected lending flow.'
        : 'This action could not be added. Check the workflow and try again.');
      return;
    }
    if (action === 'lending') { propose(command); setLastAdded(action); return; }
    const added = preview.workflow.nodes.find(node => !workflow.nodes.some(existing => existing.nodeId === node.nodeId));
    if (!added) return;
    const nodeId = added.nodeId;
    let slot = projectedNodes.length;
    let position = defaultCanvasPosition(slot);
    while (nodes.some(node => node.type !== 'privateStep' && Math.abs(node.position.x - position.x) < CANVAS_CLEARANCE.x && Math.abs(node.position.y - position.y) < CANVAS_CLEARANCE.y)) {
      slot += 1;
      position = defaultCanvasPosition(slot);
    }
    addCanvasCommand(command, position);
    selectNodes([nodeId], nodeId); setLastAdded(action);
  }
  /** Puts the one Automation card on the Canvas, clear of the cards already there. It adds no workflow step. */
  function addAutomationCard() {
    if (!automation?.available || automation.card) return;
    let slot = projectedNodes.length, position = defaultCanvasPosition(slot);
    while (nodes.some(node => node.type !== 'privateStep' && Math.abs(node.position.x - position.x) < CANVAS_CLEARANCE.x && Math.abs(node.position.y - position.y) < CANVAS_CLEARANCE.y)) position = defaultCanvasPosition(++slot);
    automation.add(position); selectNodes([], null); setFeedback('');
  }
  function commitDrag(dragged: Node, draggedNodes: Node[]) {
    const moved = draggedNodes.length ? draggedNodes : [dragged];
    const publicMoves = moved.filter(node => node.type !== 'privateStep' && node.type !== 'automation');
    if (dragged.type === 'automation') automation?.move(dragged.position);
    if (publicMoves.length) moveCanvasNodes(Object.fromEntries(publicMoves.map(node => [node.id, node.position])));
    // Positions of private cards last for this view only, never persisted in the public layout.
    if (dragged.type === 'privateStep') setNodes(current => current.map(node => node.id === dragged.id
      ? { ...node, data: { ...node.data, moved: true }, position: dragged.position } : node));
  }
  const duplicatePlan = actionSetup || Object.keys(amountInputs).length ? null : planCanvasDuplicate(workflow, canvasLayout, selectedIds, context);
  function duplicateSelection() {
    if (!duplicatePlan) return;
    duplicateCanvasNodes(selectedIdsRef.current);
    selectNodes(duplicatePlan.ids, duplicatePlan.ids.length === 1 ? duplicatePlan.ids[0]! : null);
  }
  function startMarquee(event: React.MouseEvent<HTMLDivElement>) {
    if (event.button !== 0 || !(event.target instanceof Element) || !event.target.classList.contains('react-flow__pane')) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    const origin = { x: event.clientX, y: event.clientY };
    let current = origin;
    const onMove = (move: MouseEvent) => {
      current = { x: move.clientX, y: move.clientY };
      setMarquee(canvasMarquee(surface.getBoundingClientRect(), origin, current));
    };
    const cleanup = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); marqueeCleanup.current = null; setMarquee(null); };
    const onUp = (up: MouseEvent) => {
      current = { x: up.clientX, y: up.clientY };
      cleanup();
      if (Math.abs(current.x - origin.x) < 4 && Math.abs(current.y - origin.y) < 4) return;
      ignorePaneClick.current = true;
      setTimeout(() => { ignorePaneClick.current = false; }, 0);
      const bounds = surface.getBoundingClientRect();
      const rectangle = canvasMarquee(bounds, origin, current);
      const box = { left: bounds.left + rectangle.left, right: bounds.left + rectangle.left + rectangle.width,
        top: bounds.top + rectangle.top, bottom: bounds.top + rectangle.top + rectangle.height };
      const ids = [...surface.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')]
        .filter(element => !element.classList.contains('react-flow__node-privateStep') && !element.classList.contains('react-flow__node-automation') && marqueeIntersects(box, element.getBoundingClientRect()))
        .map(element => element.dataset.id!).filter(Boolean);
      selectNodes(ids, ids.length === 1 ? ids[0]! : null);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp, { once: true });
    marqueeCleanup.current = cleanup;
  }
  function connect(source: string | null, target: string | null, sourceHandle: string | null | undefined, targetHandle: string | null | undefined) {
    // The Automation card's one link is its own record (never a workflow edge): the engine decides which operation it can prepare.
    if (source === AUTOMATION_CARD_ID || target === AUTOMATION_CARD_ID) {
      if (source !== AUTOMATION_CARD_ID || !target || !automation) return;
      setFeedback(localSlots.some(node => node.id === target) ? 'Private steps cannot be automated.' : automation.link(target) ?? '');
      return;
    }
    if (localSlots.some(node => node.id === source || node.id === target)) return;
    if (!source || !target || sourceHandle !== 'output' || targetHandle !== 'input') { setFeedback('Connect an output handle to an input handle.'); return; }
    const draft = [source, target].find(id => id === actionSetup?.id || id === batchSetup?.id || queuedSetups.some(queued => queued.id === id));
    if (draft && source !== target) { connectDraft(draft, source, target); return; }
    const checked = checkConnection(state, context, source, target);
    if (!checked.ok) { setFeedback(checked.message); return; }
    dispatch(checked.command); setFeedback('');
    proposeInheritance(editorReducer(state, checked.command, context).workflow, source, target);
  }
  /**
   * P07 (KAN-18): a card still being set up is not a step of the workflow, so there is nothing to link yet. With its settings complete, connecting it applies them,
   * exactly as leaving its field does, and the link follows once the step exists; with something missing nothing is applied and that card says what.
   */
  function connectDraft(draft: string, source: string, target: string) {
    drawnToDraft.current = null; selectNodes([draft], draft);
    if (queuedSetups.some(queued => queued.id === draft) || [source, target].every(id => !workflow.nodes.some(node => node.nodeId === id))) { setFeedback(EARLIER_DRAFT_FIRST); return; }
    if (draft === actionSetup?.id && actionSetup.action === 'pool') { setFeedback(DRAFT_STEP_NOT_READY); return; }
    drawnToDraft.current = { draft, from: source, to: target, before: new Set(workflow.nodes.map(node => node.nodeId)) };
    const missing = draft === actionSetup?.id ? commitSetup(draft, false) : applyBatchDraft ? applyBatchDraft(draft, false) : DRAFT_STEP_NOT_READY;
    if (missing) { drawnToDraft.current = null; setFeedback(missing); } else setFeedback('');
  }
  useEffect(() => {
    const drawn = drawnToDraft.current, added = drawn && composerActions(workflow).find(node => !drawn.before.has(node.nodeId));
    if (!drawn || !added) return;
    drawnToDraft.current = null;
    const settled = settleDraftConnection(state, context, drawn, added.nodeId);
    if (settled && !settled.ok) setFeedback(settled.message); else if (settled) dispatch(settled.command);
  }, [workflow]);
  /**
   * BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS04): connecting two existing cards proposes, on the consumer, what it can take from the producer — its
   * network, spending asset and (from the producer's live estimate) amount — as the card's ordinary editable draft, shown with "Apply". Nothing is
   * applied silently: a card the person is already editing, a card that already spends that output, and anything ambiguous are left as they are.
   */
  function proposeInheritance(connected: Workflow, source: string, target: string) {
    const producer = connected.nodes.find(node => node.nodeId === source), consumer = connected.nodes.find(node => node.nodeId === target);
    if (!producer || !consumer) return;
    // The runtime already funds this card from an earlier step (it need not be connected): never propose dropping that funding.
    if (sequence?.steps.find(item => item.nodeId === target)?.fundedBy != null) return;
    // This pair only (a consumer may have other parents): what this producer delivers, and whether the consumer already spends exactly it.
    const output = reusableOutput(producer), pair = pairProvenance(producer, consumer);
    // Every message names the step (frontend review): the English sentence with its number, which the catalog's template turns into Portuguese.
    const step = String(composerActions(connected).findIndex(node => node.nodeId === source) + 1);
    const say = (message: string) => setFeedback(message.replaceAll('{0}', step));
    if (pair !== 'mismatch') { if (pair !== 'inherited') say(PROVENANCE_MESSAGES[pair]); return; }
    if (output.kind !== 'asset' || amountInputs[target] !== undefined || cryptoSelections[target] || bridgeNetworkInputs[target]) return;
    const reason = consumer.chainId === output.asset.chainId ? 'asset' : 'network';
    const producerDrafted = hasCanvasDraft({ amountInputs, cryptoSelections, bridgeNetworkInputs, recipientInputs }, source);
    const amount = producerDrafted ? null : inheritedAmount(knownLiveEstimate(connected, source), output.asset.decimals, output.asset.address === null);
    if (amount) takenFromPlan({ workflow: connected, context }, amount);
    const propose = () => setProposedDrafts(current => new Set([...current, target]));
    const router = routerDetails(consumer), universal = universalBridgeDetails(consumer);
    if ((router || universal) && canEditCanvasAmount(consumer, context, connected)) {
      const proposal = bridgeNetworksFor(output.asset, bridgeNetworkInputs[target] ?? (universal ? universalCanvasNetworks(universal) : router!));
      if (!('networks' in proposal)) { say(PROVENANCE_MESSAGES[reason]); return; }
      propose();
      editBridgeNetworks(target, proposal.networks);
      // Never the old number in the new asset's units (workflow review): the estimate, or an empty amount the person enters.
      editCanvasAmount(target, amount ?? '');
      say(amount ? 'Filled from step {0}: network, asset and amount. Check the card, then apply.' : 'Filled the network and asset from step {0}. Enter the amount, then apply.');
      return;
    }
    const input = cryptoInputOf(consumer);
    // Pools keep their two-sided input; Borrow / Withdraw draw from Aave and never spend an earlier delivery.
    if (!input || ['pool', 'borrow', 'withdraw'].includes(input.selection.action) || !canSelectCryptoAssets(consumer, connected)) { say(PROVENANCE_MESSAGES[reason]); return; }
    const follow = followOnSelectionFrom(producer, input.selection.action, environment);
    if (!follow?.selection || follow.issue) { say(PROVENANCE_MESSAGES[reason]); return; }
    propose();
    editCryptoSelection(target, follow.selection, wallet.account ?? undefined);
    // Never the old number in the new asset's units: the estimate, or an empty amount the person enters.
    editCanvasAmount(target, amount ?? '');
    say(amount ? 'Filled from step {0}: network, asset and amount. Check the card, then apply.' : 'Filled the network and asset from step {0}. Enter the amount, then apply.');
  }
  /**
   * BUILD-FIX-UX-001: a drag released on a step's card (not exactly on its small input) still names that step. React Flow already handled
   * a drop on a valid input (onConnect); anything else is checked by the same CONNECT rules and explained, never forced.
   */
  function finishConnection(event: MouseEvent | TouchEvent, connection: FinalConnectionState) {
    if (connection.isValid || !connection.fromNode || !connection.fromHandle) return;
    const point = 'changedTouches' in event ? event.changedTouches[0] : event;
    const card = point ? document.elementFromPoint(point.clientX, point.clientY)?.closest<HTMLElement>('.build-flow-surface .react-flow__node[data-id]') : null;
    const ends = connectionEnd({ nodeId: connection.fromNode.id, type: connection.fromHandle.type }, connection.toNode?.id ?? card?.dataset.id ?? null);
    if (ends) connect(ends.from, ends.to, 'output', 'input');
  }
  const deleteAllowed = Boolean(selectedId && (selectedId === actionSetup?.id || selectedId === batchSetup?.id || queuedSetups.some(card => card.id === selectedId))) || canDeleteCanvasNode(workflow, selectedId);
  const emptyProposal = !localSlots.length && projectedNodes.length === 0 && workflowEditProposalVisible(pending, workflow);
  function deleteSelectedCard() {
    if (!selectedId || !deleteAllowed) return;
    if (selectedId === actionSetup?.id) { removeActionSetup(); selectNodes([], null); return; }
    if (queuedSetups.some(card => card.id === selectedId)) { removeActionSetup(selectedId); selectNodes([], null); return; }
    if (selectedId === batchSetup?.id) { discardBatchDraft?.(batchSetup.id); selectNodes([], null); return; }
    const plan = resolveCanvasRemoval(workflow, [selectedId], context);
    dispatch({ type: 'REMOVE', nodeId: selectedId, source: 'CANVAS', baseRevision: workflow.revision });
    selectNodes([], null);
    if (plan?.cascaded.length) setFeedback(removalFeedback(plan.cascaded.length));
  }
  const fitPadding = shownToolbox === 'floating' ? railWide ? RAIL_EXPANDED_FIT_PADDING : RAIL_FIT_PADDING : COMPOSER_FIT_PADDING;
  const rail = shownToolbox === 'floating';
  const railTips = rail && !railWide;
  const lendingAllowed = activeNetworkScope() === 'ENGINEERING';
  const railButton = (action: RailAction) => {
    const label = tr(actionLabel(action));
    // The accessible name stays the existing "Add {action}"; the tooltip shows the action's name (a collapsed rail has no visible text).
    return <button key={action} type="button" className="canvas-rail-action" data-active={lastAdded === action || undefined}
      aria-label={tr(action === 'stocks' ? 'Stocks' : action === 'batch' ? 'Add batch payment' : action==='lending'?'Add Supply → Borrow → Swap':'Add ' + (action === 'transfer' ? 'send' : action))}
      disabled={runActive || (action==='lending'&&isLendingComposition(workflow))} onClick={() => { hideTip(); addAction(action); }}
      {...railTips ? {
        onPointerEnter: (event: React.PointerEvent<HTMLButtonElement>) => { if (event.pointerType === 'mouse') showTip(event.currentTarget, label, 300); },
        onPointerLeave: hideTip, onBlur: hideTip,
        onFocus: (event: React.FocusEvent<HTMLButtonElement>) => { let keyboard = true; try { keyboard = event.currentTarget.matches(':focus-visible'); } catch { /* older engines */ } if (keyboard) showTip(event.currentTarget, label, 0); },
        onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => { if (event.key === 'Escape') hideTip(); },
      } : {}}><ActionIcon action={action}/><span className="canvas-rail-label">{label}</span></button>;
  };
  // BUILD-FLOFI-BUILDER-UX-002 / P0 approved UX (board 04): the step actions, in groups with thin separators. Docked, they form the header's tool row.
  const primaryTools = <div className="canvas-primary-tools" role="group" aria-label={tr("Workflow actions")}>
    {RAIL_GROUPS.map(group => group.filter(action => action !== 'lending' || lendingAllowed)).filter(group => group.length).map((group, index) => <Fragment key={group.join()}>
      {index > 0 && <span className="toolbox-divider canvas-rail-separator" aria-hidden="true"/>}
      {group.map(railButton)}
    </Fragment>)}
    {automation?.available && <><span className="toolbox-divider canvas-rail-separator" aria-hidden="true"/>
      <button type="button" className="canvas-rail-action" data-rail-automation aria-label={tr('Add automation')} title={tr(automation.card ? 'The Automation card is already on the Canvas' : 'Automation')}
        disabled={runActive || Boolean(automation.card)} onClick={() => { hideTip(); addAutomationCard(); }}><ActionIcon action="automation"/><span className="canvas-rail-label">{tr('Automation')}</span></button></>}
    {/* Privacy is not offered until it is available (no disabled placeholder). */}
  </div>;
  const toolbox = <div className="canvas-toolbox" role="toolbar" aria-label={tr("Canvas tools")}>{primaryTools}</div>;
  // P0 approved UX (board 04): Duplicate and Delete sit right above the selected card(s); Undo and Redo moved to the header.
  const toolbarIds = useMemo(() => runActive ? [] : selectedIds.length ? selectedIds : selectedId ? [selectedId] : [], [runActive, selectedIds, selectedId]);
  const selectionTools = <div className="canvas-utility-tools" role="toolbar" aria-label={tr('Selected step actions')}>
    <button type="button" title={tr("Duplicate selection")} aria-label={tr("Duplicate selection")} disabled={!duplicatePlan} onClick={duplicateSelection}><DuplicateIcon/></button>
    <button type="button" className="canvas-selection-delete" aria-label={tr("Delete")} title={tr(deleteAllowed ? 'Delete' : 'Select a card to delete')} disabled={!deleteAllowed} onClick={deleteSelectedCard}><DeleteIcon/></button>
  </div>;
  // BUILD-FLOFI-BUILDER-UX-002 / P0 approved UX (board 04): the workflow header — the name (click to rename), the networks its steps use, the step
  // count and its real state, shown once — with Undo, Redo and ··· (Save, Automate where enabled, toolbar layout). The lifecycle control lives
  // in the Editor footer. While a run is active the header says editing is paused instead of offering edits.
  const shownName = workflowName === 'Your Workflow' ? tr('Your Workflow') : workflowName;
  const shownCount = privateMode ? localSlots.length : projectedNodes.length;
  const stepCount = tr(shownCount === 1 ? '{0} step' : '{0} steps', shownCount);
  const networkPending = Boolean(overview && overview.count > 0 && overview.networks.length === 0);
  const stepper = useEditorStepper();
  const presentHead = useContext(CanvasHeadContext);
  // V2's Canvas only (the previous shell keeps its own rail), and never in private mode, whose steps cannot be automated.
  const automationShortcut = Boolean(presentHead && !privateMode && automation?.available);
  // APPV2: with a header presentation, the selection tools are drawn in the header of the selected step card (`CardHeadToolsContext`, the card
  // marked `selected`); a selection without such a card (several cards and none of them the selected one, or another kind of card) keeps them
  // in the toolbar above it.
  const toolsInCard = Boolean(presentHead && selectedId && toolbarIds.includes(selectedId)
    && nodes.some(node => node.id === selectedId && (node.data as { composer?: boolean; selected?: boolean }).composer === true && (node.data as { selected?: boolean }).selected === true));
  // The same two buttons as the toolbar's, calling the same handlers as they are now (read at the press, so a card never keeps an older one).
  const selectionHandlers = useRef({ duplicateSelection, deleteSelectedCard });
  selectionHandlers.current = { duplicateSelection, deleteSelectedCard };
  const canDuplicate = Boolean(duplicatePlan);
  const headTools = useMemo(() => toolsInCard ? { tools: <div className="canvas-utility-tools" role="toolbar" aria-label={tr('Selected step actions')}>
    <button type="button" title={tr("Duplicate selection")} aria-label={tr("Duplicate selection")} disabled={!canDuplicate} onClick={() => selectionHandlers.current.duplicateSelection()}><DuplicateIcon/></button>
    <button type="button" className="canvas-selection-delete" aria-label={tr("Delete")} title={tr(deleteAllowed ? 'Delete' : 'Select a card to delete')} disabled={!deleteAllowed} onClick={() => selectionHandlers.current.deleteSelectedCard()}><DeleteIcon/></button>
  </div> } : null, [toolsInCard, canDuplicate, deleteAllowed, tr]);
  return <section className={`canvas panel ${isLendingComposition(workflow)?'lending-canvas':''}`} tabIndex={-1} aria-label={tr("Workflow canvas")} data-toolbox={shownToolbox} data-toolbox-ready={toolboxReady} data-run-active={runActive || undefined} data-execution={execution ? execution.settled ? 'settled' : 'live' : undefined}>
    {/* UX-02: the shared Editor header row — identity on the left, the stage indicator centred, the Canvas controls on the right — the same row
        (and height) as on Simulate and Execute; the Create-only toolbar stays in its own row below. */}
    {privateMode ? presentHead?.({
      privateMode, privateCount: shownCount, privateStatus: privateGraph?.status ?? '', privateCommands: privateGraph?.commands ?? [], privateReview: privateGraph?.review ?? null, runActive,
      groups: [privateGraph?.actions ?? []], undo: { disabled: true, run() {} }, redo: { disabled: true, run() {} },
    }) : presentHead ? presentHead({ runActive,
      groups: [...RAIL_GROUPS.map(group => group.filter(action => action !== 'lending' || lendingAllowed)).filter(group => group.length).map(group => group.map(action => ({ action, label: actionLabel(action),
        disabled: runActive || (action === 'lending' && isLendingComposition(workflow)), add: () => addAction(action) }))),
        ...automation?.available ? [[{ action: 'automation', label: 'Automation', disabled: runActive || Boolean(automation.card), add: addAutomationCard }]] : []],
      undo: { disabled: !canUndo, run: undo }, redo: { disabled: !canRedo, run: redo },
      automate: onAutomate && workflow.nodes.some(node => !node.actionType.startsWith('mock-')) ? onAutomate : undefined }) :
    <div className={`canvas-head build-canvas-head${stepper ? ' editor-head' : ''}`}><div className={`canvas-head-main${stepper ? ' editor-head-row' : ''}`}><div className="editor-head-identity"><WorkflowName name={workflowName} shownName={shownName} rename={renameWorkflow} onNew={runActive ? undefined : onNewWorkflow}/>
      <div className="canvas-head-meta">
        {overview && overview.networks.length > 0 && <EditorNetworkChips networks={overview.networks}/>}
        {networkPending && <span className="editor-network-chips editor-network-pending"><span className="editor-network-pending-dot" aria-hidden="true"/>{tr('Network?')}</span>}
        <span className="revision">{stepCount}</span>
        {overview && (runActive && runStatus ? <span className="editor-state-pill" data-editor-state={/needs attention|uncertain/i.test(runStatus) ? 'attention' : 'executing'} data-processing={runProcessing ? 'true' : undefined} title={tr(runStatus)}><span className="sr-only">{tr('Workflow state: ')}</span><span className="editor-state-label">{tr(runStatus)}</span></span>
          : <span className="editor-state-pill" data-editor-state={overview.state} title={tr(editorStateDetail(overview))}><span className="sr-only">{tr('Workflow state: ')}</span><span className="editor-state-label">{tr(EDITOR_STATE_LABEL[overview.state])}</span></span>)}
      </div></div>
      {/* BUILD-FLOFI-UX-EDITOR-FINOPS-001 (A2): the discreet Create → Simulate → Execute indicator inside the Editor header (the shell's own control). */}
      {stepper && <div className="canvas-head-stages">{stepper}</div>}
      <div className="canvas-head-actions">
        {runActive ? <span className="canvas-edit-paused" role="status"><LockIcon/>{tr('Editing paused during execution')}</span> : <>
          <button type="button" className="canvas-head-icon" title={tr("Undo (Ctrl+Z)")} aria-label={tr("Undo")} disabled={!canUndo} onClick={undo}><HistoryIcon direction="undo"/></button>
          <button type="button" className="canvas-head-icon" title={tr("Redo (Ctrl+Shift+Z or Ctrl+Y)")} aria-label={tr("Redo")} disabled={!canRedo} onClick={redo}><HistoryIcon direction="redo"/></button>
          <WorkflowMoreMenu onSave={onSave} onAutomate={onAutomate && workflow.nodes.some(node => !node.actionType.startsWith('mock-')) ? onAutomate : undefined}
            dock={{ docked: toolboxMode === 'top', toggle: () => changeToolboxMode(toolboxMode === 'top' ? 'floating' : 'top') }}/>
        </>}
      </div></div>
      {toolboxMode === 'top' && <div className="canvas-toolbar-row">{toolbox}</div>}</div>}
    <PanelRevealProvider>
    {PrivateCanvasTools && privateMode && <Suspense fallback={null}><PrivateCanvasTools source={workflow} execution={execution} project={setPrivateGraph}/></Suspense>}
    {!privateMode && (feedback || actionSetup?.action === 'pool' && actionSetup.followOnIssue) && <p className="canvas-feedback" role="status">{tr(feedback || FOLLOW_ON_SELECTION_MESSAGES[actionSetup!.followOnIssue!])}</p>}
    {!privateMode && legacyNetworks.length > 0 && <div className="canvas-legacy-network" role="status" data-legacy-network={legacyNetworks.map(network => network.key).join(' ')}>
      <p><strong>{tr(...testNetworkTemplate(legacyNetworks))}</strong></p>
      <p>{tr('Nothing on this workflow runs on a test network. Rebuilding turns each step into a draft on its mainnet with the same amount: check every value and apply it. Mainnet uses real funds, and nothing runs before a fresh simulation, your Review and your wallet signature.')}</p>
      {legacyMainnets.length > 0 && <button type="button" disabled={runActive} onClick={rebuildOnMainnet}>{tr('Rebuild on {0}', legacyMainnets.join(' / '))}</button>}
    </div>}
    {/* Board 08: while this workflow executes the graph is inert — no card editor, connection, deletion or drag can change it. */}
    <div ref={surfaceRef} className="flow-surface build-flow-surface" role="region" aria-label={tr("Workflow graph")} onMouseDown={privateMode ? undefined : startMarquee} inert={runActive}>
      {/* Focus order (board 16 §8): header → rail → canvas → assistant, so the rail precedes the graph in the document. */}
      {!privateMode && rail && <ActionRail id={railId} expanded={railWide} onToggle={toggleRail} onScroll={hideTip}>{toolbox}</ActionRail>}
      {tip && railTips && <span className="canvas-rail-tooltip" aria-hidden="true" style={{ top: tip.top, left: tip.left }}>{tip.label}</span>}
      <CardHeadToolsContext.Provider value={headTools}><ReactFlow key={privateMode ? 'private' : isLendingComposition(workflow)?'lending':'general'} nodes={nodes} edges={graphEdges} nodeTypes={nodeTypes} onNodesChange={(changes: NodeChange<Node>[]) => onNodesChange(changes.filter(change => change.type !== 'select'))} fitViewOptions={{ padding: fitPadding }} minZoom={0.35} maxZoom={1.4}
        nodesDraggable={!runActive} nodesConnectable={!privateMode && !runActive} deleteKeyCode={null} selectNodesOnDrag={false} panOnDrag={[1, 2]} {...CANVAS_GESTURES} proOptions={CANVAS_PRO_OPTIONS}
        onMoveEnd={(event, view) => { if (event) rememberView(view); }}
        // BUILD-FIX-UX-001: an ordinary click never connects; a drag snaps to a nearby input; only a connection the workflow accepts is shown as valid.
        connectOnClick={false} connectionDragThreshold={4} connectionRadius={48}
        isValidConnection={connection => connection.source === AUTOMATION_CARD_ID ? connection.target !== AUTOMATION_CARD_ID && connection.targetHandle === 'input' && workflow.nodes.some(node => node.nodeId === connection.target)
          : connection.target !== AUTOMATION_CARD_ID && !localSlots.some(node => node.id === connection.source || node.id === connection.target) && connection.sourceHandle === 'output' && connection.targetHandle === 'input' && checkConnection(state, context, connection.source, connection.target).ok}
        onConnectEnd={finishConnection}
        onNodeClick={(event, node) => {
          if (privateMode) return;
          if (node.type === 'privateStep' || node.type === 'automation') { selectNodes([], null); return; }
          if (ignorePaneClick.current) return;
          if (event.shiftKey) {
            const current = selectedIdsRef.current;
            const ids = current.includes(node.id) ? current.filter(id => id !== node.id) : [...current, node.id];
            selectNodes(ids, ids.includes(node.id) ? node.id : ids.length === 1 ? ids[0]! : null);
          } else selectNodes([node.id], node.id);
        }}
        onNodeDragStart={(_event, node) => { if (node.type !== 'privateStep' && node.type !== 'automation' && !selectedIdsRef.current.includes(node.id)) selectNodes([node.id], node.id); }}
        onNodeDragStop={(_event, node, draggedNodes) => commitDrag(node, draggedNodes)}
        onEdgeClick={(_event, edge) => { if (edge.className === 'private-order' || edge.className === 'automation-link') return; selectNodes([], null); setSelectedEdge({ from: edge.source, to: edge.target }); }}
        onPaneClick={() => { if (privateMode) { privateGraph?.select(null); return; } if (ignorePaneClick.current) return; selectNodes([], null); }} onConnect={({ source, target, sourceHandle, targetHandle }) => runActive ? undefined : connect(source, target, sourceHandle, targetHandle)}>
        <InsertionViewport workflowId={workflow.workflowId} ids={privateMode ? localSlots.map(node => node.id) : [...composerActions(workflow).map(node => node.nodeId), ...automationNodes.map(node => node.id)]} padding={fitPadding}/><HandleHitArea/>{!privateMode && <><CanvasFocus onFocus={id => selectNodes([id], id)}/><CanvasChatHighlight/></>}
        <Background {...CANVAS_BACKGROUND}/><DarkSpotlight/><CanvasNavigator fitViewOptions={{ padding: fitPadding }} position="bottom-right" onViewportChange={rememberView} onFit={privateMode ? () => {} : forgetCanvasViewport}/><PanelRevealer/>
        {/* BUILD-FLOFI-PRIVATE-EXPERIENCE-002 (P03): the same ghost enters private mode and, active, leaves it. */}
        {/* BUILD-FLOFI-PRODUCT-FIX-009 (P04): beside it, on V2's Canvas, the clock opens the same Automation card as "Add step". */}
        {(PrivateEntry || automationShortcut) && <Panel position="top-right" className="private-workflow-tools canvas-shortcuts ph-no-capture nodrag nowheel nopan">
          {automationShortcut && <AutomationShortcut present={Boolean(automation?.card)} disabled={runActive} add={addAutomationCard}/>}
          {PrivateEntry && <Suspense fallback={null}><PrivateEntry canvas/></Suspense>}
        </Panel>}
        {/* BUILD UX POLISH 004 (UXA-02): mouse wheel zooms at the cursor; lists in cards scroll; the page and chat keep their own scrolling. */}
        <CanvasWheelNavigation onViewportChange={rememberView}/>
        <SelectionToolbar ids={privateMode || toolsInCard ? NO_TOOLBAR : toolbarIds}>{selectionTools}</SelectionToolbar>
      </ReactFlow></CardHeadToolsContext.Provider>
      {/* UX-006: an empty Canvas shows the uncommitted proposal confirmation in the empty state's place; Apply/Dismiss are unchanged. */}
      {!privateMode && <WorkflowEditReview centered={emptyProposal}/>}
      {(privateMode ? !localSlots.length : projectedNodes.length === 0 && !automationNodes.length && !emptyProposal) && <div className="canvas-empty">
        <span className="canvas-empty-mascot" aria-hidden="true">
          <Image className="flofi-droplet-wave-light" src="/brand/flofi-droplet-wave.svg" alt={tr("")} width={400} height={400} draggable={false} unoptimized/>
          <Image className="flofi-droplet-wave-dark" src="/brand/flofi-droplet-wave-dark.svg" alt={tr("")} width={400} height={400} draggable={false} unoptimized/>
        </span>
        <strong>{tr("Start your workflow")}</strong><p>{tr("Add an action from the toolbar, then select its card to configure it.")}</p>
      </div>}
      {marquee && marquee.width >= 4 && marquee.height >= 4 && <div className="canvas-marquee" aria-hidden="true" style={marquee}/>}
    </div>
    </PanelRevealProvider>
    {/* P0 approved UX (board 04): one footer line — the step count and the review's warnings (no usage hints). */}
    <div className="canvas-foot"><span>{canvasFootLine(shownCount, privateMode ? undefined : overview, tr)}</span>{!privateMode && isLendingComposition(workflow) && <span>{tr('Supply → Borrow → Swap · HF ≥ 2 policy checkpoint')}</span>}</div>
  </section>;
}

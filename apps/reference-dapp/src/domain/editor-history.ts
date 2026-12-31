// SPDX-License-Identifier: AGPL-3.0-only
import { ownDeclaration } from './node-declaration';
import { ROBINHOOD_NETWORK, featuredStockSymbols } from './asset-catalogs';
import { createBaseSepoliaReviewContext, validateWorkflowDraft, type ReviewContext } from '@defi-workflow-engine/reference-linter';
import { validateSavedWorkflow } from './saved-workflow';
import {isLendingComposition,workflowDependencyOrder,type SemanticWorkflow} from '@defi-workflow-engine/workflow-contracts';
import { isBoundComposition } from '@defi-workflow-engine/action-registry';
import type { Command } from './commands';
import { directions, type Direction } from './swap-authoring';
import { universalBridgeDetails, universalAssetResolves, universalKeyOfCanvasLabel } from './universal-bridge-authoring';
import { universalCanvasNetworks } from './canvas-action-setup';
import { UNIVERSAL_CANVAS_LABEL } from './universal-bridge-authoring';
import { routerDetails } from './router-authoring';
import type { UniswapLiquidityInput } from './uniswap-liquidity-authoring';
import { bridgeFollowOn, terminalStep } from './workflow-propagation';
import { defaultPoolRange, followOnSelection, lendingAction, validCryptoSelection, canSelectCryptoAssets, cryptoInputOf, type CryptoSelection, type CryptoSelections } from './crypto-action-picker';
import { actionReviewValue } from './canvas-action-setup';
import { defaultCanvasPosition, shownCanvasPositions, type CanvasLayout } from './canvas-layout';
import { editorReducer, initialEditor, templateEditor, type EditorState } from './editor';
import type { DependencyBases } from './dependency-consistency';
import { freeze, isPristineDraft, type Workflow } from './initial-workflow';
import { workflowMixesPositionManagement } from './liquidity-positions';
import { canEditCanvasAmount, canvasAmountCommand, amountCommandTarget, bridgeSetupNetworks, CANVAS_BRIDGE_NETWORK_OPTIONS, CANVAS_SETUP_DRAFT_LIMIT, FIXED_SWAP_NETWORK, type CanvasActionSetup, type CanvasSetupDraft, type CanvasAmountInputs, type CanvasBridgeNetworks, type CanvasBridgeNetworkInputs, type CanvasRecipientInputs } from './canvas-action-setup';
import { transferDetails } from './robinhood-transfer-authoring';
import { catalogSwapDetails } from './catalog-swap-authoring';
import { checkRecipient, recipientPolicy } from './recipient-address';
import { DEFAULT_SLIPPAGE } from './slippage-policy';
import { solanaLendingMarketOption } from './solana-lending-authoring';
import type { WalletEnvironment } from '../wallet/environment';

type Snapshot = { readonly workflow: Workflow; readonly layout: CanvasLayout; readonly actionSetup: CanvasActionSetup | null; readonly amountInputs: CanvasAmountInputs; readonly bridgeNetworkInputs: CanvasBridgeNetworkInputs; readonly cryptoSelections: CryptoSelections; readonly recipientInputs: CanvasRecipientInputs;
  readonly queuedSetups?: readonly CanvasActionSetup[];
  /** The Editor's dependency record at that point: an undo or redo restores it with the workflow (it never clears a stale dependent). */
  readonly dependencyBases?: DependencyBases };
export type EditorHistory = { readonly editor: EditorState; readonly layout: CanvasLayout;
  readonly actionSetup: CanvasActionSetup | null; readonly amountInputs: CanvasAmountInputs; readonly setupSerial: number;
  readonly bridgeNetworkInputs: CanvasBridgeNetworkInputs;
  readonly cryptoSelections: CryptoSelections;
  /** UX-001: edited "To" text of authored Send cards; it rides with that card's amount draft and is committed only on Apply. */
  readonly recipientInputs: CanvasRecipientInputs;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-004 (P04): the steps the chat drafted after the card being set up (`actionSetup`), in the person's order. Each is the
   * same required-field card, shown on the Canvas; it becomes the card being set up when the one before it is applied or removed, so the steps
   * are applied in their order. Absent or empty: none. Never an executable node, and one exists only while `actionSetup` does.
   */
  readonly queuedSetups?: readonly CanvasActionSetup[];
  /**
   * BUILD-FLOFI-PRODUCT-FIX-006 (P03): a saved step's field that is being typed applies itself on every typing pause. Those commits are ONE edit for
   * the owner, so while this run holds (the same field within `TYPING_RUN_MS`, exactly the workflow its last pause produced, nothing else recorded
   * since) they stay one undo entry. Enter, leaving the field and any other edit end it.
   */
  readonly typingRun?: { readonly id: string; readonly workflow: Workflow; readonly depth: number; readonly at: number };
  readonly past: readonly Snapshot[]; readonly future: readonly Snapshot[] };
/** Which field a commit was typed in, whether a typing pause applied it (false: Enter, leaving the field or Simulate, which end the run), and when. */
export type TypedCommit = { readonly id: string; readonly pause: boolean; readonly at: number };
/** Pauses of one field further apart than this are separate edits. */
export const TYPING_RUN_MS = 10_000;
export type HistoryAction =
  | { readonly type: 'EDIT_CRYPTO_SELECTION'; readonly id: string; readonly selection: CryptoSelection; readonly context: ReviewContext; readonly beneficiary?: string; readonly automatic?: boolean }
  | { readonly type: 'RESTORE_WORKFLOW'; readonly workflow: SemanticWorkflow }
  | { readonly type: 'ADOPT_DRAFT_IDENTITY'; readonly workflowId: string }
  /** P0 hotfix (execution continuity): the Editor's Canvas this browser remembered (`editor-persistence.ts`), put back on the untouched initial Canvas. */
  | { readonly type: 'RESTORE_PERSISTED_CANVAS'; readonly workflowId: string; readonly workflow: SemanticWorkflow | null; readonly layout: CanvasLayout;
    /** The dependency record this browser kept for exactly this workflow identity and revision (absent: none). */ readonly dependencyBases?: DependencyBases }
  /** UX-004: "Create new workflow": the empty initial draft under a fresh draft identity (no actions, drafts, layout or history). */
  | { readonly type: 'NEW_WORKFLOW'; readonly workflowId: string;
    /** BUILD-FLOFI-PRODUCT-FIX-008 (P06): the chat's first change of the new workflow (`base`: that empty workflow), in the same action: never half applied. */
    readonly first?: { readonly base: Workflow; readonly command?: Command; readonly setups?: readonly CanvasSetupDraft[]; readonly context: ReviewContext } }
  | { readonly type: 'RESTORE_LENDING_CANVAS'; readonly workflow: SemanticWorkflow }
  /** P0: a recovered Solana Swap → liquidity run that still needs the owner (its position is owed) shows its authorized workflow again. */
  | { readonly type: 'RESTORE_SOLANA_COMPOSITION_CANVAS'; readonly workflow: SemanticWorkflow }
  /** BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01): a recovered, still-pending Uniswap v3 liquidity run's own workflow. */
  | { readonly type: 'RESTORE_LIQUIDITY_CANVAS'; readonly workflow: SemanticWorkflow }
  | { readonly type: 'COMMAND'; readonly command: Command; readonly context: ReviewContext; readonly position?: { x: number; y: number }; readonly authoringId?: string; readonly authoringAmount?: string;
    /** P03: the commit of a saved step's typed field (see `typingRun`). Absent: every commit is its own undo entry, as before. */
    readonly typed?: TypedCommit }
  | { readonly type: 'START_ACTION_SETUP'; readonly action: CanvasActionSetup['action']; readonly position: { x: number; y: number }; readonly beneficiary?: string; readonly environment?: WalletEnvironment;
    /** BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS04): the terminal step's live estimate of what it delivers (decimal), used only when the new card
     *  spends exactly that output; at execution the step spends min(this cap, the amount actually delivered). */
    readonly inheritedAmount?: string;
    /** The terminal step the amount was read from: the amount is dropped unless the reducer follows that same step (swap review). */
    readonly inheritedFrom?: string;
    /**
     * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (UX-M3): a Solana lending selection the new card starts on, for an owner connected with Solana only. A
     * Supply / Borrow / Repay card needs no EVM beneficiary then (the Solana wallet that signs owns the position); any other start still needs one.
     */
    readonly selection?: CryptoSelection }
  /** BUILD-RH-002: the Stocks card — a Robinhood Chain catalog swap from USDG into the first featured Stock Token. */
  | { readonly type: 'START_STOCKS_SETUP'; readonly position: { x: number; y: number } }
  /** `fee` (P03): the chosen fee tier of a catalog-network pool; absent keeps the one already chosen. */
  | { readonly type: 'EDIT_POOL_SETUP'; readonly id: string; readonly input: UniswapLiquidityInput; readonly fee?: number }
  | { readonly type: 'EDIT_SWAP_SETUP_DIRECTION'; readonly id: string; readonly direction: Direction }
  | { readonly type: 'EDIT_BRIDGE_NETWORKS'; readonly id: string; readonly patch: Partial<CanvasBridgeNetworks>; readonly context: ReviewContext }
  | { readonly type: 'EDIT_CANVAS_AMOUNT'; readonly id: string; readonly amount: string; readonly context: ReviewContext }
  | { readonly type: 'CANCEL_CANVAS_AMOUNT'; readonly id: string }
  | { readonly type: 'EDIT_CANVAS_RECIPIENT'; readonly id: string; readonly recipient: string; readonly context: ReviewContext }
  /** `id`: one of the chat's drafted cards still waiting its turn (P04); absent: the card being set up. */
  | { readonly type: 'REMOVE_ACTION_SETUP'; readonly id?: string }
  /**
   * BUILD-FLOFI-PRODUCT-FIX-004 (P04): the chat's plan with steps whose amounts are not known yet: `command` adds the steps that are complete (absent:
   * none is), `setups` are the rest as Canvas cards, in order. One undoable entry. It replaces the cards an earlier chat plan left; a card the owner
   * is setting up from the toolbox keeps its place before them.
   */
  | { readonly type: 'CHAT_DRAFT'; readonly command?: Command; readonly setups: readonly CanvasSetupDraft[]; readonly context: ReviewContext;
    /** The cards this browser kept with the Canvas, put back after a reload: not an edit, so not an undo entry. */ readonly restored?: true }
  | { readonly type: 'MOVE'; readonly positions: Readonly<Record<string, { x: number; y: number }>> }
  | { readonly type: 'DUPLICATE'; readonly nodeIds: readonly string[]; readonly context: ReviewContext }
  | { readonly type: 'LOAD_LAYOUT'; readonly layout: CanvasLayout }
  | { readonly type: 'UNDO' }
  | { readonly type: 'REDO' };

export const initialEditorHistory = (): EditorHistory => ({ editor: initialEditor(), layout: {}, actionSetup: null, amountInputs: {}, bridgeNetworkInputs: {}, cryptoSelections: {}, recipientInputs: {}, setupSerial: 0, past: [], future: [] });
/** Engineering fixture history that starts with the protected mock template at `node-001` (not the product empty canvas). */
export const templateEditorHistory = (): EditorHistory => ({ editor: templateEditor(), layout: {}, actionSetup: null, amountInputs: {}, bridgeNetworkInputs: {}, cryptoSelections: {}, recipientInputs: {}, setupSerial: 0, past: [], future: [] });
const snapshot = (state: EditorHistory): Snapshot => ({ ...state.queuedSetups?.length ? { queuedSetups: state.queuedSetups } : {}, workflow: state.editor.workflow, layout: state.layout, actionSetup: state.actionSetup, amountInputs: state.amountInputs, bridgeNetworkInputs: state.bridgeNetworkInputs, cryptoSelections: state.cryptoSelections, recipientInputs: state.recipientInputs,
  ...state.editor.dependencyBases ? { dependencyBases: state.editor.dependencyBases } : {} });
const DRAFT_FIELDS = ['amountInputs', 'bridgeNetworkInputs', 'cryptoSelections', 'recipientInputs'] as const;
/** The same point without one card's own drafts (what the card showed before the owner typed in it). */
function withoutDraftsOf(entry: Snapshot, id: string | undefined): Snapshot {
  if (id === undefined || !DRAFT_FIELDS.some(field => entry[field][id] !== undefined)) return entry;
  const drop = <T>(fields: Readonly<Record<string, T>>) => { const next = { ...fields }; delete next[id]; return next; };
  return { ...entry, amountInputs: drop(entry.amountInputs), bridgeNetworkInputs: drop(entry.bridgeNetworkInputs), cryptoSelections: drop(entry.cryptoSelections), recipientInputs: drop(entry.recipientInputs) };
}
const samePoint = (a: Snapshot, b: Snapshot) => a.workflow === b.workflow && a.layout === b.layout && a.actionSetup === b.actionSetup && a.queuedSetups === b.queuedSetups &&
  DRAFT_FIELDS.every(field => JSON.stringify(a[field]) === JSON.stringify(b[field]));
/**
 * P03: the undo entries after a saved step's typed field was applied. An undo goes back to the step as it was before the owner typed, never to the
 * draft: a restored draft would be applied again by the next typing pause, so the undo would undo itself. Commits of one typing run (`typingRun`)
 * share one entry, and a commit that changes nothing ("1.50" over 1.5) adds none.
 */
function typedHistory(state: EditorHistory, typed: TypedCommit, authoringId: string | undefined, workflow: Workflow): Pick<EditorHistory, 'past'> & { readonly run?: NonNullable<EditorHistory['typingRun']> } {
  const before = withoutDraftsOf(snapshot(state), authoringId), kept = [...state.past];
  while (kept.length && samePoint(withoutDraftsOf(kept.at(-1)!, authoringId), before)) kept.pop();
  const running = state.typingRun?.id === typed.id && state.typingRun.workflow === state.editor.workflow && state.typingRun.depth === kept.length && kept.length > 0
    && typed.at - state.typingRun.at <= TYPING_RUN_MS;
  const past = workflow === state.editor.workflow || running ? kept : [...kept, before];
  return typed.pause && (running || workflow !== state.editor.workflow) ? { past, run: { id: typed.id, workflow, depth: past.length, at: typed.at } } : { past };
}

export function planCanvasDuplicate(workflow: Workflow, layout: CanvasLayout, nodeIds: readonly string[], context: ReviewContext) {
  const selected = new Set(nodeIds);
  const sources = workflow.nodes.filter(node => selected.has(node.nodeId) &&
    (node.actionType.startsWith('mock-') || (node.actionType === 'asset.swap.exact-input' &&
      // An ordering link after an earlier step (auto-connect) is not part of the swap; the copy keeps only links among the copies.
      !ownDeclaration(node).dependencies.length && !node.inputs.some(input => input.kind === 'OUTPUT_REFERENCE'))));
  if (!sources.length || workflow.nodes.length + sources.length > 1024 || workflow.revision === Number.MAX_SAFE_INTEGER) return null;
  const next = Math.max(9000000000000000, ...workflow.nodes.flatMap(node => /^node-\d{3,16}$/.test(node.nodeId)
    ? [Number(node.nodeId.slice(5))] : []));
  if (next + sources.length > Number.MAX_SAFE_INTEGER) return null;
  const ids = sources.map((_, index) => `node-${next + index + 1}`);
  const copies = new Map(sources.map((node, index) => [node.nodeId, ids[index]!]));
  const nodes: Workflow['nodes'][number][] = sources.map(node => {
    const inputs: Workflow['nodes'][number]['inputs'][number][] = [];
    for (const input of node.inputs) {
      if (input.kind !== 'OUTPUT_REFERENCE') inputs.push(input);
      else if (copies.has(input.value.nodeId)) inputs.push({ ...input,
        value: { ...input.value, nodeId: copies.get(input.value.nodeId)! } });
    }
    return { ...node, nodeId: copies.get(node.nodeId)!,
      dependencies: node.dependencies.flatMap(id => copies.has(id) ? [copies.get(id)!] : []), inputs };
  });
  const resourceEdges = workflow.resourceEdges.filter(edge => copies.has(edge.fromNodeId) && copies.has(edge.toNodeId))
    .map(edge => ({ ...edge, fromNodeId: copies.get(edge.fromNodeId)!, toNodeId: copies.get(edge.toNodeId)! }));
  const candidate = { ...workflow, revision: workflow.revision + 1,
    nodes: [...workflow.nodes, ...nodes], resourceEdges: [...workflow.resourceEdges, ...resourceEdges] };
  try { validateWorkflowDraft(candidate, context); } catch { return null; }
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a position operation stays its workflow's only financial step (never duplicated beside itself or others).
  if (workflowMixesPositionManagement(candidate)) return null;
  const duplicateLayout = { ...layout };
  for (const [index, node] of sources.entries()) {
    const sourcePosition = layout[node.nodeId]?.actionType === node.actionType
      ? layout[node.nodeId]! : { ...defaultCanvasPosition(workflow.nodes.indexOf(node)), actionType: node.actionType };
    duplicateLayout[ids[index]!] = { ...sourcePosition, x: sourcePosition.x + 36, y: sourcePosition.y + 36 };
  }
  return { workflow: freeze(candidate), layout: duplicateLayout, ids };
}

/**
 * BUILD-FLOFI-BUILDER-UX-002: the layout with every shown card pinned where the Canvas draws it (`shownCanvasPositions`, the same inputs as the
 * render). A card without a stored place is placed relative to the others, so any layout change pins first: committing, moving, duplicating or
 * setting up one card never moves a card the owner did not touch. Layout only; the workflow is not read for anything else.
 */
function pinnedLayout(workflow: Workflow, layout: CanvasLayout, setupId: string | null | undefined): CanvasLayout {
  const shown = workflowDependencyOrder(workflow.nodes).filter(node => !node.actionType.startsWith('mock-'));
  const setup = setupId ? layout[setupId] : undefined;
  const positions = shownCanvasPositions(shown, layout, { lending: isLendingComposition(workflow), occupied: setup ? [setup] : [] });
  const pinned = { ...layout };
  for (const node of shown) if (pinned[node.nodeId]?.actionType !== node.actionType) pinned[node.nodeId] = { ...positions[node.nodeId]!, actionType: node.actionType };
  return pinned;
}
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: whether a lending card's draft spends another asset than before. Aave: another reserve label. Solana
 * lending also compares the exact registry asset (mint + decimals) of both markets, so a protocol or market switch that keeps the same asset
 * (Kamino Lend USDC → Jupiter Lend Earn USDC) keeps the typed amount, and one that changes it (the USDC vault → the USDT vault) clears it.
 */
function lendingAssetChanged(previous: CryptoSelection, next: CryptoSelection): boolean {
  if (previous.from !== next.from) return true;
  const asset = (selection: CryptoSelection) => selection.market && lendingAction(selection.action) ? solanaLendingMarketOption(selection.market, selection.action)?.asset ?? null : null;
  const before = asset(previous), after = asset(next);
  return Boolean(before && after && (before.mint !== after.mint || before.decimals !== after.decimals));
}
/** P03: a pool has no direction, so the saved pool's own pair picked the other way round is that same pool, with each amount still its token's. */
const samePoolPair = (saved: CryptoSelection, next: CryptoSelection): boolean =>
  saved.action === 'pool' && next.action === 'pool' && saved.network === next.network && saved.pool === next.pool && saved.from === next.to && saved.to === next.from;
const setupActionType = (setup: CanvasActionSetup) => setup.action === 'swap' ? 'asset.swap.exact-input' : setup.action === 'bridge' ? 'asset.bridge' : setup.action;
/**
 * Whether a step the chat adds is the drafted card's own step with its amount now given: the same action on the same network(s) with the same
 * assets. Any other step is simply added; it never replaces a drafted card.
 */
/** The same party: both absent, or the same address (an EVM address in any letter case). A card drafted for one recipient is never another's step. */
const sameParty = (a: string | undefined, b: string | undefined): boolean => {
  const x = a ?? '', y = b ?? '';
  return x === y || /^0x[0-9a-f]{40}$/i.test(x) && x.toLowerCase() === y.toLowerCase();
};
function standsFor(step: Command, card: CanvasActionSetup, typedRecipient = ''): boolean {
  // A destination the owner typed on the bridge card is theirs: a chat step for the owner's own wallet is another step.
  if (typedRecipient && (step.type === 'ADD_UNIVERSAL_BRIDGE' || step.type === 'ADD_ROUTER_BRIDGE')) return false;
  if (step.type === 'ADD_UNIVERSAL_BRIDGE' && card.action === 'bridge' && card.networks) {
    const input = step.input, networks = card.networks;
    return UNIVERSAL_CANVAS_LABEL[input.source] === networks.source && UNIVERSAL_CANVAS_LABEL[input.destination] === networks.destination
      && input.inputAsset === networks.inputAsset && input.outputAsset === networks.outputAsset && input.recipient === '';
  }
  if (step.type === 'ADD_ROUTER_BRIDGE' && card.action === 'bridge' && card.networks)
    return step.input.source === card.networks.source && step.input.destination === card.networks.destination && !card.networks.inputAsset && !card.networks.outputAsset
      && step.input.recipient === '';
  if (!card.cryptoSelection) return false;
  const selected = card.cryptoSelection;
  if (step.type === 'ADD_SWAP') { const [from, to] = step.direction === 'USDC_TO_WETH' ? ['USDC', 'WETH'] : ['WETH', 'USDC'];
    return selected.action === 'swap' && selected.network === FIXED_SWAP_NETWORK && selected.from === from && selected.to === to; }
  if (step.type === 'ADD_SUPPLY' || step.type === 'ADD_BORROW' || step.type === 'ADD_REPAY')
    return selected.action === step.type.slice(4).toLowerCase() && selected.network === step.input.network && selected.from === step.input.asset
      && sameParty('beneficiary' in card ? card.beneficiary : undefined, step.input.beneficiary);
  if (step.type === 'ADD_WITHDRAW') return selected.action === 'withdraw' && selected.network === step.input.network && selected.from === step.input.asset;
  if (step.type === 'ADD_RH_TRANSFER')
    return selected.action === 'transfer' && selected.network === step.input.network && selected.from === step.input.asset && sameParty(card.cryptoRecipient, step.input.recipient);
  if (step.type === 'ADD_SOLANA_SWAP') return selected.action === 'swap' && selected.network === step.input.network && selected.from === step.input.from && selected.to === step.input.to;
  if (step.type !== 'ADD_CRYPTO_ACTION') return false;
  const a = step.input.selection;
  return a.action === selected.action && a.network === selected.network && a.from === selected.from && a.to === selected.to && a.protocol === selected.protocol && a.market === selected.market && a.pool === selected.pool
    && sameParty(card.cryptoRecipient, step.input.recipient) && sameParty(card.cryptoBeneficiary, step.input.beneficiary);
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P04): the Editor's history with the chat's drafted steps. The cards are applied in their order: when the card being
 * set up is applied or removed, the next drafted card takes its place. A step the chat adds itself (the person gave the amount in conversation)
 * stands for the drafted card of the same action at the front, so that step is never added twice. Everything else is `reduceHistory`, unchanged.
 */
export function editorHistoryReducer(state: EditorHistory, action: HistoryAction): EditorHistory {
  if (action.type === 'NEW_WORKFLOW' && action.first) {
    const { base, command, setups, context } = action.first, clean = reduceHistory(state, { type: 'NEW_WORKFLOW', workflowId: action.workflowId });
    if (clean === state || base.workflowId !== action.workflowId || !isPristineDraft(base)) return state;
    const fresh: EditorHistory = { ...clean, editor: { ...clean.editor, workflow: base } };
    const next = setups?.length ? chatDraft(fresh, { type: 'CHAT_DRAFT', ...command ? { command } : {}, setups, context }) : command ? reduceHistory(fresh, { type: 'COMMAND', command, context }) : state;
    // A refused first change leaves the workflow shown exactly as it was.
    return next === fresh || next.editor.error ? state : next;
  }
  if (action.type === 'CHAT_DRAFT') return chatDraft(state, action);
  const all = state.actionSetup ? [state.actionSetup, ...state.queuedSetups ?? []] : [];
  // A drafted card that is still waiting may be discarded on its own; the card being set up and the other cards stay as they are.
  if (action.type === 'REMOVE_ACTION_SETUP' && action.id !== undefined && action.id !== state.actionSetup?.id) {
    if (!all.some(card => card.chat && card.id === action.id)) return state;
    const layout = { ...state.layout }; delete layout[action.id];
    return { ...withCards(state, all.filter(card => card.id !== action.id), layout), past: [...state.past, snapshot(state)], future: [] };
  }
  let before = state;
  if (action.type === 'COMMAND' && action.command.source === 'CHAT' && !action.authoringId && all.some(card => card.chat)) {
    // Each step the chat states takes the drafted card it stands for, in the draft's order (a card the owner started stays untouched). A step for
    // a card that is not next is refused before it reaches here (`chatStepOutOfOrder`), so the plan's order is never inverted.
    const steps = action.command.type === 'ADD_SEQUENCE' ? action.command.steps : [action.command];
    let cards = all;
    const layout = { ...state.layout };
    for (const step of steps) {
      const next = cards.find(card => card.chat);
      if (!next || !standsFor(step, next, state.recipientInputs[next.id])) break;
      delete layout[next.id]; cards = cards.filter(card => card !== next);
    }
    if (cards.length !== all.length) before = withCards(state, cards, layout);
  }
  const next = reduceHistory(before, action);
  // A refused chat step leaves the drafted cards exactly as they were.
  if (next === before || before !== state && (next.editor.error || next.editor.workflow === before.editor.workflow)) return next === before ? state : { ...state, editor: next.editor };
  // One undo brings back the cards the step replaced: the entry recorded is the Canvas as it was before the chat's step, cards included.
  const settled = before !== state && next.past.length === before.past.length + 1 ? { ...next, past: [...state.past, snapshot(state)] } : next;
  return settled.actionSetup || !settled.queuedSetups?.length ? settled : withCards(settled, settled.queuedSetups, settled.layout);
}
/**
 * Whether a step the chat is about to add is a drafted step whose turn has not come: it stands for a waiting card while an earlier drafted card
 * still has no amount. Adding it now would run it before the step the plan puts first, so the chat asks for the earlier amount instead.
 */
export function chatStepOutOfOrder(state: EditorHistory, command: Command): boolean {
  let cards = [state.actionSetup, ...state.queuedSetups ?? []].filter((card): card is CanvasActionSetup => Boolean(card?.chat));
  for (const step of command.type === 'ADD_SEQUENCE' ? command.steps : [command]) {
    if (!cards.length) return false;
    if (standsFor(step, cards[0]!, state.recipientInputs[cards[0]!.id])) { cards = cards.slice(1); continue; }
    if (cards.slice(1).some(card => standsFor(step, card))) return true;
  }
  return false;
}
/** The history with exactly these cards: the first is the card being set up, the rest wait in order. */
function withCards(state: EditorHistory, cards: readonly CanvasActionSetup[], layout: CanvasLayout): EditorHistory {
  const { queuedSetups: _queued, ...rest } = state; void _queued;
  return { ...rest, layout, actionSetup: cards[0] ?? null, ...cards.length > 1 ? { queuedSetups: cards.slice(1) } : {} };
}
function chatDraft(state: EditorHistory, action: Extract<HistoryAction, { type: 'CHAT_DRAFT' }>): EditorHistory {
  if (!action.setups.length || action.setups.length > CANVAS_SETUP_DRAFT_LIMIT) return state;
  // The cards of an earlier chat plan are replaced by this one; a card the owner started from the toolbox stays first.
  const layoutBefore = { ...state.layout };
  const own = state.actionSetup && !state.actionSetup.chat ? state.actionSetup : null;
  for (const card of [state.actionSetup, ...state.queuedSetups ?? []]) if (card?.chat) delete layoutBefore[card.id];
  const base = withCards(state, own ? [own] : [], layoutBefore);
  let next = base;
  if (action.command) {
    next = reduceHistory(base, { type: 'COMMAND', command: action.command, context: action.context });
    if (next === base || next.editor.error || next.editor.workflow === base.editor.workflow) return state;
  }
  const cards: CanvasActionSetup[] = action.setups.map((setup, index) => ({ ...setup, id: `action-setup-${next.setupSerial + 1 + index}`, chat: true } as CanvasActionSetup));
  let layout = pinnedLayout(next.editor.workflow, next.layout, own?.id);
  const shown = next.editor.workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).length + (own ? 1 : 0);
  for (const [index, card] of cards.entries()) layout = { ...layout, [card.id]: { ...defaultCanvasPosition(shown + index), actionType: setupActionType(card) } };
  return { ...withCards(next, own ? [own, ...cards] : cards, layout), setupSerial: next.setupSerial + cards.length,
    // One undo entry: the Canvas as it was before this draft (its workflow and any earlier cards).
    past: action.restored ? next.past : [...state.past, snapshot(state)], future: [] };
}
function reduceHistory(state: EditorHistory, action: Exclude<HistoryAction, { type: 'CHAT_DRAFT' }>): EditorHistory {
  if (action.type === 'START_ACTION_SETUP') {
    // Configure one new action at a time so the existing canonical sequence never changes on acceptance.
    // A Supply / Borrow / Repay card needs its EVM beneficiary, except a card that starts on a Solana lending market (owner-only: no beneficiary).
    const solanaStart = action.selection && action.selection.action === action.action && lendingAction(action.selection.action) && action.selection.protocol !== undefined
      && validCryptoSelection(action.selection) ? action.selection : null;
    if (state.actionSetup || !Number.isFinite(action.position.x) || !Number.isFinite(action.position.y) || (['supply', 'borrow', 'repay'].includes(action.action) && !action.beneficiary && !solanaStart)) return state;
    const id = `action-setup-${state.setupSerial + 1}`;
    let actionSetup: CanvasActionSetup;
    if (action.action === 'pool') actionSetup = { id, action: 'pool', amount: '0', input: {
      network: 'Base Sepolia', maxUsdc: '0', maxWeth: '0', rangeUnit: 'TICK', lower: '-887270', upper: '887270', slippage: DEFAULT_SLIPPAGE,
    } };
    else if (action.action === 'transfer') actionSetup = { id, action: 'transfer', amount: '0', cryptoSelection: { action: 'transfer', network: 'Robinhood Chain Testnet', from: 'ETH' } };
    else if (action.action === 'supply' || action.action === 'borrow' || action.action === 'repay')
      // Without an EVM account the beneficiary stays empty: on an Aave network such a card is refused at Apply (it needs one), never filled in.
      actionSetup = { id, action: action.action, amount: '0', beneficiary: action.beneficiary ?? '' };
    else actionSetup = { id, action: action.action, amount: '0' };
    if (solanaStart) actionSetup = { ...actionSetup, cryptoSelection: solanaStart };
    // A Solana-only start follows the previous step only onto a Solana lending market (an Aave suggestion would need the beneficiary it lacks).
    const followed = action.action !== 'bridge' ? followOnSelection(state.editor.workflow, action.action, action.environment) : null;
    const suggestion = solanaStart && !action.beneficiary && followed?.selection && !followed.selection.protocol ? { issue: 'network' as const } : followed;
    // A positive decimal only (it re-validates as the card's own amount when applied).
    const tail = terminalStep(state.editor.workflow);
    const inherited = typeof action.inheritedAmount === 'string' && /^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(action.inheritedAmount) && !/^0(\.0+)?$/.test(action.inheritedAmount)
      && tail && 'node' in tail && tail.node.nodeId === action.inheritedFrom ? action.inheritedAmount : null;
    if (suggestion) {
      actionSetup = { ...actionSetup, ...(suggestion.selection ? { cryptoSelection: suggestion.selection } : {}), ...(suggestion.issue ? { followOnIssue: suggestion.issue } : {}) };
      if (actionSetup.action === 'pool' && suggestion.selection) actionSetup = { ...actionSetup, input: { ...actionSetup.input, ...defaultPoolRange(suggestion.selection.network) } };
      // WS04: a card that spends exactly the previous step's output starts from that step's estimated delivery (Pools keep their two-sided input).
      // Borrow / Withdraw draw from Aave and never spend an earlier delivery (workflow review): no inherited amount for them either.
      else if (suggestion.selection && !suggestion.issue && inherited && !['pool', 'borrow', 'withdraw'].includes(actionSetup.action)) actionSetup = { ...actionSetup, amount: inherited };
    }
    // BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS04): a Bridge after a Swap (or any step delivering a bridgeable asset) starts on that step's network,
    // spending its output asset — before, Bridge was the one action that never followed the previous step. Unclear cases keep the defaults.
    if (action.action === 'bridge' && actionSetup.action === 'bridge') {
      const follow = bridgeFollowOn(state.editor.workflow);
      if (follow?.networks) actionSetup = { ...actionSetup, networks: follow.networks, ...(inherited ? { amount: inherited } : {}) };
    }
    return { ...state, actionSetup, setupSerial: state.setupSerial + 1,
      layout: { ...pinnedLayout(state.editor.workflow, state.layout, null), [id]: { ...action.position, actionType: action.action === 'swap' ? 'asset.swap.exact-input' : action.action === 'bridge' ? 'asset.bridge' : action.action } },
      past: [...state.past, snapshot(state)], future: [] };
  }
  if (action.type === 'START_STOCKS_SETUP') {
    if (state.actionSetup || !Number.isFinite(action.position.x) || !Number.isFinite(action.position.y)) return state;
    const id = `action-setup-${state.setupSerial + 1}`;
    const actionSetup: CanvasActionSetup = { id, action: 'swap', amount: '0', stocks: true,
      cryptoSelection: { action: 'swap', network: ROBINHOOD_NETWORK, from: 'USDG', to: featuredStockSymbols()[0]! } };
    return { ...state, actionSetup, setupSerial: state.setupSerial + 1, layout: { ...pinnedLayout(state.editor.workflow, state.layout, null), [id]: { ...action.position, actionType: 'asset.swap.exact-input' } },
      past: [...state.past, snapshot(state)], future: [] };
  }
  if (action.type === 'EDIT_CRYPTO_SELECTION') {
    if (!validCryptoSelection(action.selection)) return state;
    const setup = state.actionSetup?.id === action.id ? state.actionSetup : null;
    const node = state.editor.workflow.nodes.find(node => node.nodeId === action.id);
    if (setup ? setup.action !== action.selection.action : !node || !canSelectCryptoAssets(node, state.editor.workflow) || cryptoInputOf(node)?.selection.action !== action.selection.action) return state;
    const current = setup?.cryptoSelection ?? state.cryptoSelections[action.id];
    const resolvedFollowOn = setup?.followOnIssue && !action.automatic;
    if (JSON.stringify(current) === JSON.stringify(action.selection) && !resolvedFollowOn) return state;
    // P0 workflow execution: picking the step's own saved reserve/network again is no edit at all — the draft is dropped (an amount typed meanwhile
    // stays a draft only if it differs from the saved one), so the card shows the saved step instead of an edit waiting to be applied.
    const saved = !setup && node ? cryptoInputOf(node) : null;
    const previous = current ?? saved?.selection;
    const stocks = setup?.action === 'swap' && setup.stocks || node && catalogSwapDetails(node)?.stockSide;
    const stocksSourceChanged = stocks && previous?.from !== action.selection.from;
    if (saved && (JSON.stringify(saved.selection) === JSON.stringify(action.selection) || samePoolPair(saved.selection, action.selection))) {
      const selections = Object.fromEntries(Object.entries(state.cryptoSelections).filter(([id]) => id !== action.id));
      const { [action.id]: typed, ...inputs } = state.amountInputs;
      // A pool card keeps its own typed amounts, by token (`canvas-card-inputs.tsx`): nothing of a pair no longer picked stays drafted here.
      const keep = action.selection.action !== 'pool' && !stocksSourceChanged && typed !== undefined && typed !== '' && typed !== saved.amount;
      return { ...state, cryptoSelections: selections, amountInputs: keep ? { ...inputs, [action.id]: typed } : inputs, past: [...state.past, snapshot(state)], future: [] };
    }
    const changedNetwork = current?.network !== action.selection.network;
    // The new network's full range is its default fee tier's, so a tier chosen for the network before it goes with the old range.
    const poolInput = setup?.action === 'pool' && changedNetwork ? { ...setup.input, ...defaultPoolRange(action.selection.network) } : null;
    // Stocks and lending cards ask for a new amount when the spending asset changes denomination.
    const newAsset = stocksSourceChanged || Boolean(previous && lendingAction(action.selection.action) && lendingAssetChanged(previous, action.selection));
    return { ...state, ...(setup ? { actionSetup: { ...setup, cryptoSelection: action.selection, ...(resolvedFollowOn ? { followOnIssue: undefined } : {}), ...(newAsset ? { amount: '0' } : {}), ...(action.beneficiary ? { cryptoBeneficiary: action.beneficiary } : {}), ...(poolInput ? { input: poolInput, fee: undefined } : {}) } as CanvasActionSetup } : {
      cryptoSelections: { ...state.cryptoSelections, [action.id]: action.selection },
      amountInputs: { ...state.amountInputs, [action.id]: newAsset ? '' : state.amountInputs[action.id] ?? saved!.amount },
    }), past: [...state.past, snapshot(state)], future: [] };
  }
  if (action.type === 'EDIT_BRIDGE_NETWORKS') {
    if (!Object.keys(action.patch).length || Object.keys(action.patch).some(key => !['source', 'destination', 'inputAsset', 'outputAsset'].includes(key)) ||
      (action.patch.source !== undefined && !CANVAS_BRIDGE_NETWORK_OPTIONS.source.includes(action.patch.source)) ||
      (action.patch.destination !== undefined && !CANVAS_BRIDGE_NETWORK_OPTIONS.destination.includes(action.patch.destination))) return state;
    const setup = state.actionSetup?.id === action.id && state.actionSetup.action === 'bridge' ? state.actionSetup : null;
    const node = state.editor.workflow.nodes.find(node => node.nodeId === action.id), router = node ? routerDetails(node) : null, universal = node ? universalBridgeDetails(node) : null;
    if (!setup && (!node || (!router && !universal) || !canEditCanvasAmount(node, action.context, state.editor.workflow))) return state;
    const current: CanvasBridgeNetworks = setup ? bridgeSetupNetworks(setup) : state.bridgeNetworkInputs[action.id] ?? (universal ? universalCanvasNetworks(universal) : router!);
    const networks: CanvasBridgeNetworks = { source: current.source, destination: current.destination, ...current.inputAsset ? { inputAsset: current.inputAsset } : {}, ...current.outputAsset ? { outputAsset: current.outputAsset } : {}, ...action.patch };
    // Keep independent token choices when they resolve; clear invalid choices for explicit reselection.
    if (action.patch.inputAsset === undefined && current.inputAsset && networks.source !== current.source && universalKeyOfCanvasLabel(networks.source) && !universalAssetResolves(universalKeyOfCanvasLabel(networks.source)!, current.inputAsset)) networks.inputAsset = '';
    if (action.patch.outputAsset === undefined && current.outputAsset && networks.destination !== current.destination && universalKeyOfCanvasLabel(networks.destination) && !universalAssetResolves(universalKeyOfCanvasLabel(networks.destination)!, current.outputAsset)) networks.outputAsset = '';
    if (networks.source === current.source && networks.destination === current.destination && networks.inputAsset === current.inputAsset && networks.outputAsset === current.outputAsset) return state;
    return { ...state, ...(setup ? { actionSetup: { ...setup, networks } } : {
      bridgeNetworkInputs: { ...state.bridgeNetworkInputs, [action.id]: networks },
      amountInputs: { ...state.amountInputs, [action.id]: state.amountInputs[action.id] ?? (router ?? universal)!.amount },
    }), past: [...state.past, snapshot(state)], future: [] };
  }
  if (action.type === 'EDIT_SWAP_SETUP_DIRECTION') {
    if (state.actionSetup?.id !== action.id || state.actionSetup.action !== 'swap' || !directions.includes(action.direction) || (state.actionSetup.direction ?? 'USDC_TO_WETH') === action.direction) return state;
    return { ...state, actionSetup: { ...state.actionSetup, direction: action.direction }, past: [...state.past, snapshot(state)], future: [] };
  }
  if (action.type === 'EDIT_POOL_SETUP') {
    if (state.actionSetup?.id !== action.id || state.actionSetup.action !== 'pool') return state;
    return { ...state, actionSetup: { ...state.actionSetup, input: action.input, ...(action.fee === undefined ? {} : { fee: action.fee }) }, future: [] };
  }
  if (action.type === 'EDIT_CANVAS_AMOUNT') {
    if (state.actionSetup?.id === action.id) return { ...state, actionSetup: { ...state.actionSetup, amount: action.amount }, future: [] };
    const node = state.editor.workflow.nodes.find(item => item.nodeId === action.id);
    if (!node || !canEditCanvasAmount(node, action.context, state.editor.workflow)) return state;
    return { ...state, amountInputs: { ...state.amountInputs, [action.id]: action.amount },
      past: state.amountInputs[action.id] === undefined ? [...state.past, snapshot(state)] : state.past, future: [] };
  }
  if (action.type === 'CANCEL_CANVAS_AMOUNT') {
    const amountInputs = { ...state.amountInputs }; delete amountInputs[action.id];
    const bridgeNetworkInputs = { ...state.bridgeNetworkInputs }; delete bridgeNetworkInputs[action.id];
    const cryptoSelections = { ...state.cryptoSelections }; delete cryptoSelections[action.id];
    const recipientInputs = { ...state.recipientInputs }; delete recipientInputs[action.id];
    return { ...state, amountInputs, bridgeNetworkInputs, cryptoSelections, recipientInputs, future: [] };
  }
  // UX-001: the Send card's "To" text. It edits only a draft (the setup's, or an authored card's beside its amount draft) on a network whose
  // transfer profile accepts recipients; the canonical `recipient` changes only when the reviewed proposal is applied.
  if (action.type === 'EDIT_CANVAS_RECIPIENT') {
    if (typeof action.recipient !== 'string' || action.recipient.length > 128) return state;
    const setup = state.actionSetup?.id === action.id ? state.actionSetup : null;
    // BUILD-FLOFI-MAINNET-EXEC-002: a new Bridge card's destination wallet is a draft beside it, applied with the card.
    if (setup?.action === 'bridge') return state.recipientInputs[action.id] === action.recipient ? state
      : { ...state, recipientInputs: { ...state.recipientInputs, [action.id]: action.recipient }, future: [] };
    if (setup) return setup.cryptoSelection?.action === 'transfer' && recipientPolicy(setup.cryptoSelection.network).kind === 'ADDRESS' && setup.cryptoRecipient !== action.recipient
      ? { ...state, actionSetup: { ...setup, cryptoRecipient: action.recipient }, future: [] } : state;
    const node = state.editor.workflow.nodes.find(item => item.nodeId === action.id);
    // BUILD-FLOFI-MAINNET-EXEC-002: an applied Bridge step's destination wallet is drafted like a Send's recipient (with its amount, applied together).
    const bridge = node ? routerDetails(node) ?? universalBridgeDetails(node) : null;
    if (node && bridge) {
      if (!canEditCanvasAmount(node, action.context, state.editor.workflow) || state.recipientInputs[action.id] === action.recipient) return state;
      return { ...state, recipientInputs: { ...state.recipientInputs, [action.id]: action.recipient },
        amountInputs: { ...state.amountInputs, [action.id]: state.amountInputs[action.id] ?? bridge.amount },
        past: state.amountInputs[action.id] === undefined ? [...state.past, snapshot(state)] : state.past, future: [] };
    }
    const transfer = node ? transferDetails(node as Parameters<typeof transferDetails>[0]) : null;
    if (!node || !transfer || !canEditCanvasAmount(node, action.context, state.editor.workflow) ||
      recipientPolicy(state.cryptoSelections[action.id]?.network ?? transfer.network).kind !== 'ADDRESS' || state.recipientInputs[action.id] === action.recipient) return state;
    return { ...state, recipientInputs: { ...state.recipientInputs, [action.id]: action.recipient },
      amountInputs: { ...state.amountInputs, [action.id]: state.amountInputs[action.id] ?? transfer.amount },
      past: state.amountInputs[action.id] === undefined ? [...state.past, snapshot(state)] : state.past, future: [] };
  }
  if (action.type === 'REMOVE_ACTION_SETUP') {
    if (!state.actionSetup) return state;
    const layout = pinnedLayout(state.editor.workflow, state.layout, state.actionSetup.id); delete layout[state.actionSetup.id];
    const recipientInputs = { ...state.recipientInputs }; delete recipientInputs[state.actionSetup.id];
    return { ...state, actionSetup: null, layout, recipientInputs, past: [...state.past, snapshot(state)], future: [] };
  }
  // An external proposal is composed on the initial draft. Only an untouched draft (revision 0) takes that draft's identity, so the
  // applied proposal hashes exactly to the proposal; any authored draft keeps its own identity and stays a mismatch.
  if (action.type === 'ADOPT_DRAFT_IDENTITY') {
    const workflow = state.editor.workflow;
    if (workflow.revision !== 0 || workflow.workflowId === action.workflowId || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(action.workflowId)) return state;
    return { ...state, editor: { ...state.editor, workflow: freeze({ ...structuredClone(workflow), workflowId: action.workflowId }) } };
  }
  if (action.type === 'RESTORE_PERSISTED_CANVAS') {
    // Only the visit's untouched initial Canvas (nothing authored, typed or undoable yet) takes what this browser remembered; the workflow is
    // re-validated exactly as a reopened saved workflow and keeps its own identity and revision. It carries no Review or execution authority.
    const current = state.editor.workflow;
    if (state.actionSetup || Object.keys(state.amountInputs).length || state.past.length || current.revision !== 0 || current.nodes.length ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(action.workflowId)) return state;
    if (!action.workflow) return current.workflowId === action.workflowId ? state
      : { ...state, editor: { ...state.editor, workflow: freeze({ ...structuredClone(current), workflowId: action.workflowId }) } };
    try {
      const workflow = validateSavedWorkflow(action.workflow);
      if (workflow.workflowId !== action.workflowId) return state;
      const restored = freeze(structuredClone(workflow));
      return { ...initialEditorHistory(), editor: { workflow: restored, error: null,
        ...action.dependencyBases && Object.keys(action.dependencyBases).length ? { dependencyBases: action.dependencyBases } : {} }, layout: action.layout };
    } catch { return state; }
  }
  if (action.type === 'NEW_WORKFLOW') {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(action.workflowId)) return state;
    const fresh = initialEditorHistory();
    return { ...fresh, editor: { ...fresh.editor, workflow: freeze({ ...structuredClone(fresh.editor.workflow), workflowId: action.workflowId }) } };
  }
  if (action.type === 'RESTORE_WORKFLOW') {
    try {
      const workflow = validateSavedWorkflow(action.workflow);
      return { ...initialEditorHistory(), editor: { workflow: freeze(structuredClone(workflow)), error: null } };
    } catch { return state; }
  }
  if(action.type==='RESTORE_SOLANA_COMPOSITION_CANVAS') {
    // Same rule as the lending restore: only the untouched initial Canvas, the exact IR/revision of a validated durable run, no authority.
    if(state.actionSetup||Object.keys(state.amountInputs).length||state.editor.workflow.revision!==0||state.past.length||!state.editor.workflow.nodes.every(n=>n.actionType.startsWith('mock-')))return state;
    try {
      const workflow=validateWorkflowDraft(action.workflow,createBaseSepoliaReviewContext());
      if(!isBoundComposition(workflow))return state;
      return {...state,editor:{workflow:freeze(workflow),error:null},layout:{},past:[],future:[]};
    } catch {return state;}
  }
  if(action.type==='RESTORE_LIQUIDITY_CANVAS') {
    // EXEC-01: the same rule as the lending and Solana composition restores (only the untouched initial Canvas, the exact IR/revision of a
    // validated durable run, no Review or execution authority): after a reload, the owner can refresh and continue the run that still needs them.
    if(state.actionSetup||Object.keys(state.amountInputs).length||state.editor.workflow.revision!==0||state.past.length||!state.editor.workflow.nodes.every(n=>n.actionType.startsWith('mock-')))return state;
    try {
      const workflow=validateWorkflowDraft(action.workflow,createBaseSepoliaReviewContext());
      if(workflow.nodes.length!==1||workflow.nodes[0]!.actionType!=='asset.liquidity.concentrated')return state;
      return {...state,editor:{workflow:freeze(workflow),error:null},layout:{},past:[],future:[]};
    } catch {return state;}
  }
  if(action.type==='RESTORE_LENDING_CANVAS') {
    // Restore only the untouched initial Canvas from a validated durable run.
    // Preserve its exact IR/revision; this creates no Review or execution authority.
    if(state.actionSetup||Object.keys(state.amountInputs).length||state.editor.workflow.revision!==0||state.past.length||!state.editor.workflow.nodes.every(n=>n.actionType.startsWith('mock-')))return state;
    try {
      const workflow=validateWorkflowDraft(action.workflow,createBaseSepoliaReviewContext());
      if(!isLendingComposition(workflow))return state;
      return {...state,editor:{workflow:freeze(workflow),error:null},layout:{},past:[],future:[]};
    } catch {return state;}
  }
  if (action.type === 'LOAD_LAYOUT') return { ...state, layout: action.layout };
  if (action.type === 'DUPLICATE') {
    if (state.actionSetup || Object.keys(state.amountInputs).length) return state;
    const result = planCanvasDuplicate(state.editor.workflow, pinnedLayout(state.editor.workflow, state.layout, null), action.nodeIds, action.context);
    return result ? { ...state, editor: { workflow: result.workflow, error: null }, layout: result.layout,
      past: [...state.past, snapshot(state)], future: [] } : state;
  }
  if (action.type === 'UNDO' || action.type === 'REDO') {
    const source = action.type === 'UNDO' ? state.past : state.future;
    const target = source.at(-1);
    if (!target) return state;
    const current = snapshot(state);
    // A restored semantic edit is a fresh revision, so old review and execution artifacts cannot become current again.
    const semantic = target.workflow.nodes !== current.workflow.nodes
      || target.workflow.resourceEdges !== current.workflow.resourceEdges;
    if (semantic && current.workflow.revision === Number.MAX_SAFE_INTEGER) return state;
    const workflow = semantic ? freeze({ ...target.workflow, revision: current.workflow.revision + 1 }) : current.workflow;
    // The dependency record travels with the workflow: an undo or redo restores the record of that point, so it can never clear a stale dependent.
    const bases = semantic ? target.dependencyBases : current.dependencyBases;
    const { queuedSetups: _queued, ...kept } = state; void _queued;
    return { ...kept, ...target.queuedSetups?.length ? { queuedSetups: target.queuedSetups } : {}, editor: { workflow, error: null, ...bases ? { dependencyBases: bases } : {} }, layout: target.layout, actionSetup: target.actionSetup, amountInputs: target.amountInputs, bridgeNetworkInputs: target.bridgeNetworkInputs, cryptoSelections: target.cryptoSelections, recipientInputs: target.recipientInputs,
      past: action.type === 'UNDO' ? state.past.slice(0, -1) : [...state.past, current],
      future: action.type === 'REDO' ? state.future.slice(0, -1) : [...state.future, current] };
  }
  if (action.type === 'MOVE') {
    const layout = pinnedLayout(state.editor.workflow, state.layout, state.actionSetup?.id);
    let changed = false;
    for (const [id, position] of Object.entries(action.positions)) {
      const card = state.actionSetup?.id === id ? state.actionSetup : state.queuedSetups?.find(queued => queued.id === id);
      const node = state.editor.workflow.nodes.find(item => item.nodeId === id) ?? (card ? { actionType: setupActionType(card) } : undefined);
      if (!node || !Number.isFinite(position.x) || !Number.isFinite(position.y)) continue;
      const before = layout[id];
      if (before?.x === position.x && before?.y === position.y) continue;
      layout[id] = { ...position, actionType: node.actionType };
      changed = true;
    }
    return changed ? { ...state, layout, past: [...state.past, snapshot(state)], future: [] } : state;
  }
  if (action.authoringId) {
    const amount = actionReviewValue(state.actionSetup, action.authoringId, state.amountInputs[action.authoringId], state.bridgeNetworkInputs[action.authoringId], state.cryptoSelections[action.authoringId], state.recipientInputs[action.authoringId]);
    if (amount === undefined || amount !== action.authoringAmount) return state;
    if (state.actionSetup?.id === action.authoringId) {
      try {
        if (JSON.stringify(canvasAmountCommand(state.editor, state.actionSetup, state.amountInputs, action.authoringId, action.context, state.bridgeNetworkInputs, state.cryptoSelections, state.recipientInputs)) !== JSON.stringify(action.command)) return state;
      } catch { return state; }
    } else {
      const target = amountCommandTarget(action.command, state.editor.workflow, action.authoringId);
      if (target?.id !== action.authoringId || target.amount !== state.amountInputs[action.authoringId]) return state;
      const selection = state.cryptoSelections[action.authoringId];
      if (selection && (action.command.type !== 'SET_CRYPTO_ACTION' || JSON.stringify(action.command.input.selection) !== JSON.stringify(selection))) return state;
      const networks = state.bridgeNetworkInputs[action.authoringId];
      // BUILD-FLOFI-MAINNET-EXEC-002: a network draft applies as the Router command for a certified Router pair, or as exactly the universal bridge
      // command the card's own drafts produce (e.g. a Base → Arbitrum USDC step re-pointed to Arbitrum WETH → Solana USDC). Before, the universal
      // command was silently ignored here, so such a card stayed a draft.
      // Review (round 2): the Router command too must be exactly the drafts' command (networks, assets, amount) — a proposal matching only the
      // networks could otherwise replace an asset the owner drafted on the card.
      if (networks) {
        if (action.command.type !== 'SET_UNIVERSAL_BRIDGE' && action.command.type !== 'SET_ROUTER_BRIDGE') return state;
        try {
          if (JSON.stringify(canvasAmountCommand(state.editor, null, state.amountInputs, action.authoringId, action.context, state.bridgeNetworkInputs, state.cryptoSelections, state.recipientInputs))
            !== JSON.stringify(action.command)) return state;
        } catch { return state; }
      }
      // UX-001: an applied Send carries exactly the typed destination, validated for its network.
      const typed = state.recipientInputs[action.authoringId];
      // BUILD-FLOFI-MAINNET-EXEC-002: a Bridge with a drafted destination applies exactly the command its card's drafts produce (recipient included).
      const bridgeCommand = action.command.type === 'SET_UNIVERSAL_BRIDGE' || action.command.type === 'SET_ROUTER_BRIDGE';
      if (typed !== undefined && bridgeCommand) {
        try {
          if (JSON.stringify(canvasAmountCommand(state.editor, null, state.amountInputs, action.authoringId, action.context, state.bridgeNetworkInputs, state.cryptoSelections, state.recipientInputs))
            !== JSON.stringify(action.command)) return state;
        } catch { return state; }
      } else if (typed !== undefined) {
        if (action.command.type !== 'SET_RH_TRANSFER' && !(action.command.type === 'SET_CRYPTO_ACTION' && action.command.input.selection.action === 'transfer')) return state;
        const check = checkRecipient(action.command.type === 'SET_RH_TRANSFER' ? action.command.input.network : action.command.input.selection.network, typed);
        if (!check.ok || (action.command.input.recipient ?? 'CONNECTED_OWNER') !== check.recipient) return state;
      }
    }
  }
  const editor = editorReducer(state.editor, action.command, action.context);
  if (editor.error) return { ...state, editor };
  const amountInputs = { ...state.amountInputs };
  const bridgeNetworkInputs = { ...state.bridgeNetworkInputs };
  const cryptoSelections = { ...state.cryptoSelections };
  const recipientInputs = { ...state.recipientInputs };
  if (action.authoringId) delete cryptoSelections[action.authoringId];
  if (action.authoringId) delete recipientInputs[action.authoringId];
  if (action.authoringId) delete amountInputs[action.authoringId];
  if (action.authoringId) delete bridgeNetworkInputs[action.authoringId];
  // BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (chat review): a command from elsewhere (Chat, an applied proposal) that changes a step supersedes that
  // card's drafts, including a draft FloFi proposed from a connection: applying the old draft later must never undo what the Chat just committed.
  // The card's own settings edits (source CANVAS, e.g. slippage) keep its amount draft, as before.
  const fromElsewhere = !action.authoringId && (action.command as { readonly source?: unknown }).source !== 'CANVAS';
  const edited = fromElsewhere && 'nodeId' in action.command && typeof action.command.nodeId === 'string' ? action.command.nodeId : null;
  if (edited && JSON.stringify(state.editor.workflow.nodes.find(node => node.nodeId === edited)) !== JSON.stringify(editor.workflow.nodes.find(node => node.nodeId === edited))) {
    delete amountInputs[edited]; delete bridgeNetworkInputs[edited]; delete cryptoSelections[edited]; delete recipientInputs[edited];
  }
  for (const id of Object.keys(amountInputs)) {
    const node = editor.workflow.nodes.find(node => node.nodeId === id);
    if (!node || !canEditCanvasAmount(node, action.context, state.editor.workflow)) delete amountInputs[id];
  }
  for (const id of Object.keys(bridgeNetworkInputs)) {
    // A network draft belongs to a bridge card: a Router step or (BUILD-FLOFI-MAINNET-EXEC-002) a universal one, whose drafts were dropped here.
    if (amountInputs[id] === undefined || !editor.workflow.nodes.some(node => node.nodeId === id && (routerDetails(node) || universalBridgeDetails(node)))) delete bridgeNetworkInputs[id];
  }
  for (const id of Object.keys(cryptoSelections)) {
    const node = editor.workflow.nodes.find(node => node.nodeId === id);
    if (!node || !canSelectCryptoAssets(node, editor.workflow)) delete cryptoSelections[id];
  }
  for (const id of Object.keys(recipientInputs)) {
    const node = editor.workflow.nodes.find(node => node.nodeId === id);
    // A destination drafted on a still-open Bridge card stays with that card (BUILD-FLOFI-MAINNET-EXEC-002).
    if (id === state.actionSetup?.id && id !== action.authoringId && state.actionSetup.action === 'bridge') continue;
    if (amountInputs[id] === undefined || !node || !(transferDetails(node as Parameters<typeof transferDetails>[0]) || routerDetails(node) || universalBridgeDetails(node))) delete recipientInputs[id];
  }
  const actionSetup = state.actionSetup?.id === action.authoringId ? null : state.actionSetup;
  if (editor.workflow === state.editor.workflow && actionSetup === state.actionSetup && Object.keys(amountInputs).length === Object.keys(state.amountInputs).length) return { ...state, editor };
  const typed = action.typed && actionSetup === state.actionSetup ? typedHistory(state, action.typed, action.authoringId, editor.workflow) : null;
  // BUILD-FLOFI-BUILDER-UX-002: every card stays where the Canvas drew it, before and after this commit (`pinnedLayout`).
  let layout = pinnedLayout(state.editor.workflow, state.layout, state.actionSetup?.id);
  const position = action.position ?? (state.actionSetup && state.actionSetup.id === action.authoringId ? state.layout[state.actionSetup.id] : undefined);
  if (position) {
    const added = editor.workflow.nodes.find(node => !state.editor.workflow.nodes.some(previous => previous.nodeId === node.nodeId));
    if (added) layout = { ...layout, [added.nodeId]: { ...position, actionType: added.actionType } };
  }
  if (state.actionSetup && !actionSetup) { const nextLayout = { ...layout }; delete nextLayout[state.actionSetup.id]; layout = nextLayout; }
  // A step the chat or a proposal added (no position given) is pinned where it is first drawn: beside the step it consumes, or the next free slot.
  layout = pinnedLayout(editor.workflow, layout, actionSetup?.id);
  const { typingRun: _run, ...rest } = state; void _run;
  return { ...rest, ...typed?.run ? { typingRun: typed.run } : {}, editor, layout, actionSetup, amountInputs, bridgeNetworkInputs, cryptoSelections, recipientInputs,
    past: typed?.past ?? [...state.past, snapshot(state)], future: [] };
}

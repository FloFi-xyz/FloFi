// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { forgetAaveReserves } from './aave-reserve-reads';
import { ConversationBindingContext, HYDRATING_CONVERSATION } from './conversation-binding';
import { LiveFieldsContext, type HeldField } from './live-field';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useReducer, useRef, useState, useMemo, type Dispatch, type ReactNode } from 'react';
import { BaseObservationError, createReviewContext, lintWorkflow, reviewContextForChain, type ReviewContext, type ReviewResult } from '@defi-workflow-engine/reference-linter';
import { editorReducer, type EditorState } from '../domain/editor';
import { chatStepOutOfOrder, editorHistoryReducer, initialEditorHistory, type TypedCommit } from '../domain/editor-history';
import { readCanvasLayout, saveCanvasLayout, viewportAtCenter, viewportCenter, type CanvasLayout, type CanvasViewport } from '../domain/canvas-layout';
import { describeProposal } from '../domain/proposal';
import { activeNetworkScope, introducedTestNetworks, testNetworkMessage } from '../domain/network-scope';
import { chainReducer, checkChainAccess, initialChainState, type ChainState } from '../domain/artifact-chain';
import { generateMockedChain, generationEligibility, type Eligibility } from '../domain/mock-artifacts';
import type { Command, LiquidityPositionPoolInput } from '../domain/commands';
import { liquidityPositionChoiceValid, type LiquidityPositionChoice } from '../domain/liquidity-positions';
import { lendingPositionCommandInput } from '../domain/solana-lending-positions';
import type { SolanaLendingInput } from '../domain/solana-lending-authoring';
import type { Direction } from '../domain/swap-authoring';
import type { UniswapLiquidityInput } from '../domain/uniswap-liquidity-authoring';
import type {SemanticWorkflow} from '@defi-workflow-engine/workflow-contracts';
import { amountCommandTarget, CANVAS_SETUP_DRAFT_LIMIT, storableSetupDraft, canvasAmountCommand, canvasAmountMessage, canvasAuthoringIncomplete, type CanvasActionSetup, type CanvasSetupDraft, type CanvasAmountInputs, type CanvasBridgeNetworks, type CanvasBridgeNetworkInputs, type CanvasRecipientInputs } from '../domain/canvas-action-setup';
import { readBaseQuote } from '../app/observation-action';
import { browserFailureMessage, initialObservationState, observationReducer, receiveObservation, type ObservationState } from '../domain/base-observation';
import { actionReviewValue, amountEditNeedsReview, DIRECT_EDIT_ACTIONS } from '../domain/canvas-action-setup';
import { singleAmountProposalTarget } from '../domain/composer-presentation';
import { createCryptoActionNode, type CryptoActionInput, type CryptoSelection, type CryptoSelections } from '../domain/crypto-action-picker';
import { isPristineDraft } from '../domain/initial-workflow';
import type { DeliveryCredit } from '../domain/delivery-credit.ts';
import { compositionWorkflow, fundingAllocations, mayComplete, sameStepKeys, sameStepNode, sequenceCursor, sequenceOrder, stepAssets, stepNodeKey, stepRuntimeWorkflow, validCompletions, workflowSequence, type CompletedStep, type SequenceStep, type WorkflowSequence } from '../domain/workflow-sequence';
import { stepReceipt } from '../domain/step-receipt';
import { followedPointers, keptPointers, proveCompletions, RECORD_NEEDS_SIGN_IN, type RefundState, SEQUENCE_RUN_STORAGE_KEY, storedCompletions, type StoredCompletion } from '../domain/sequence-restore';
import { SETTLEMENT_SYNC_MS } from '../domain/settlement-sync';
import { useVisiblePoll } from './settlement-sync';
import { editorStorage, persistEditor, readPersistedEditor } from '../domain/editor-persistence';
import { dependencyStates, heldDependencyIssue } from '../domain/dependency-consistency';
import { knownLiveEstimate, useKnownEstimateVersion } from './build-estimate';
import { publicStatus } from '../app/public-testnet-action';
import { editorSingleRunRecord } from '../app/editor-workflow-execution-action';
import { supplyStatus } from '../app/supply-action';
import { jupiterStatus } from '../app/jupiter-action';
import { solanaDevnetStatus } from '../app/solana-devnet-action';
import { solanaTransferStatus } from '../app/solana-transfer-action';
import { solanaLendingCall } from '../app/solana-lending-action';
import { transferStatus } from '../app/robinhood-transfer-action';
import { solanaLiquidityStatus } from '../app/solana-liquidity-action';
import { solanaMainnetLiquidityStatus } from '../app/solana-mainnet-liquidity-action';
import { meteoraLiquidityStatus } from '../app/meteora-liquidity-action';
import { uniswapLiquidityStatus } from '../app/uniswap-liquidity-action';
import { SOLANA_DEVNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { routerStatus } from '../app/router-action';
import { universalStatus } from '../app/universal-router-action';
import { accountRunRecord } from '../app/run-record-action';
import { ROUTER_NETWORK_OPTIONS, type RouterNetwork } from '../domain/router-authoring';
import { batchDraftWithSavedAsset, checkBatchPaymentDraft, defaultBatchPaymentDraft, normalizeBatchPaymentDraft, savedBatchPayment, type BatchPaymentInput } from '../domain/batch-payment-authoring';
import type { WalletEnvironment } from '../wallet/environment';
import { closeSavedAutomation, leaveEmptyCanvas, returnToEmptyCanvas } from './automation-card-store';

type Pending = { valid: boolean; command: Command; diff: readonly string[]; review: ReviewResult | null; authoringId?: string; authoringAmount?: string };
type Store = { restorationEpoch: number;
  /**
   * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P03): the identity of the Canvas this browser put back on its own at the start of the visit (the
   * P0 execution-continuity restore), or null. It is not an owner's choice to open that workflow: the public /app entry stays on its home for it.
   */
  browserCanvasId: string | null; state: EditorState; dispatch: Dispatch<Command>; context: ReviewContext;
  cryptoSelections: CryptoSelections; editCryptoSelection(id: string, selection: CryptoSelection, beneficiary?: string, automatic?: boolean): void;
  reviewCryptoPool(id: string, input: CryptoActionInput): string | null;
  actionSetup: CanvasActionSetup | null; amountInputs: CanvasAmountInputs; authoringIncomplete: boolean;
  /**
   * BUILD-FLOFI-RELIABILITY-FIX-001 (P03): the only thing holding Simulate back is the one Canvas card being edited, and its draft is a complete,
   * valid direct edit (the same edit Enter would apply). Simulate is then available at once; it applies that draft first (`applyReadyDraft`).
   * BUILD-FLOFI-PRODUCT-FIX-006 (P03): whatever that card is: an amount, a Send, a Batch Payment, a new or saved pool, or a settings field being typed.
   */
  draftReady?: boolean;
  /** Why Simulate waits when what it waits for is not a card's amount (a settings field, a range, a Batch Payment); else null (an EN catalog message). */
  draftIssue?: string | null;
  /** Applies the ready draft (exactly what Enter on that card applies); true once applied. Nothing is simulated, signed or sent by it. */
  applyReadyDraft?(): boolean;
  bridgeNetworkInputs: CanvasBridgeNetworkInputs; editBridgeNetworks(id: string, patch: Partial<CanvasBridgeNetworks>): void;
  startActionSetup(action: CanvasActionSetup['action'], position: { x: number; y: number }, beneficiary?: string, environment?: WalletEnvironment, inheritedAmount?: string, inheritedFrom?: string,
    /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (UX-M3): a Solana-only owner's lending card starts on this Solana lending selection. */ selection?: CryptoSelection): string;
  /** BUILD-RH-002: the Stocks card, a Robinhood Chain catalog swap (USDG → Stock Token). */
  startStocksSetup(position: { x: number; y: number }): string;
  editCanvasAmount(id: string, amount: string): void; cancelCanvasAmount(id: string): void;
  /**
   * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (WS02, FE-BATCH-01/08): the Batch Payment card being set up (no step yet) and every Batch Payment draft
   * (that new card's, or an edit of a saved step) by card id. Kept here, beside the Canvas's other drafts, so leaving Build never loses one and
   * `authoringIncomplete` holds Simulate, Execute and saving back while one exists. A saved step's draft holds only while that step still declares
   * exactly what the draft was started from (an undo, redo, chat edit or deletion of the step drops it); a new or reopened workflow drops them all.
   * Drafts are authoring text only: Apply runs the editor's own command (ADD_BATCH_PAYMENT / SET_BATCH_PAYMENT), which validates it again.
   */
  batchSetup?: BatchSetup | null; batchDrafts?: Readonly<Record<string, BatchPaymentInput>>;
  startBatchSetup?(position: { x: number; y: number }): string;
  editBatchDraft?(id: string, change: (draft: BatchPaymentInput) => BatchPaymentInput): void;
  discardBatchDraft?(id: string): void;
  /** Applies a card's draft; the plain-words problem when it is refused (nothing changes then), null once applied. */
  applyBatchDraft?(id: string, /** P03: a typing pause applied it. */ pause?: boolean): string | null;
  /** UX-001: the Send card's "To" draft; Apply commits it to the transfer's canonical `recipient`. */
  recipientInputs: CanvasRecipientInputs; editCanvasRecipient(id: string, recipient: string): void;
  editPoolSetup(id: string, input: UniswapLiquidityInput, fee?: number): void;
  editSwapSetupDirection(id: string, direction: Direction): void;
  reviewCanvasAmount(id: string, poolInput?: UniswapLiquidityInput): string | null; removeActionSetup(id?: string): void;
  /**
   * BUILD-FIX-UX-001: apply the card's amount draft (with its draft token/network selection) to the editable workflow at once — the same
   * command and validation as `reviewCanvasAmount`, without a proposal step. Editing the draft is not authorization: the new revision
   * retires any simulation and Review, and execution still needs a fresh simulation, Strategy Manifest acceptance and wallet signature.
   * Returns the validation message, or null once applied.
   * `pause` (P03): a typing pause applied it, so the owner is still in the field. `poolInput`: the new pool card's fields as shown, applied with it.
   */
  commitCanvasAmount(id: string, options?: { readonly pause?: boolean; readonly poolInput?: UniswapLiquidityInput }): string | null;
  /** P03: applies a saved pool step's typed fields (`poolEditCommand`) at once, together with a pair or network picked on its card. Null once applied. */
  commitPoolEdit?(id: string, command: Command): string | null;
  restoreLendingCanvas(workflow:SemanticWorkflow):void; restoreSolanaCompositionCanvas(workflow: SemanticWorkflow): void; restoreLiquidityCanvas(workflow: SemanticWorkflow): void; restoreWorkflow(workflow: SemanticWorkflow, again?: boolean): void; adoptDraftIdentity(workflowId: string): void;
  /**
   * BUILD-FLOFI-PRODUCT-UX-001: a run persisted in this browser that may put its workflow back on the untouched Canvas is being read. Until it
   * settles the Canvas shows a neutral surface, never the empty "Start your workflow" state it would replace a moment later.
   */
  canvasRestoring: boolean; trackCanvasRestoration<T>(read: Promise<T>): Promise<T>;
  /** UX-004: start a genuinely clean workflow (fresh draft identity; prior Review/proposal retired). Wallet and session are untouched. */
  createNewWorkflow(): void;
  /** UX-004: true once the owner created a new workflow in this visit; a persisted run is recovered only into the visit's initial draft. */
  newWorkflow: boolean;
  canvasLayout: CanvasLayout; canUndo: boolean; canRedo: boolean; undo(): void; redo(): void;
  readCanvasViewport(width: number, height: number, stacked?: boolean): CanvasViewport | undefined;
  rememberCanvasViewport(view: CanvasViewport, width: number, height: number, stacked?: boolean): void;
  forgetCanvasViewport(stacked?: boolean): void;
  moveCanvasNodes(positions: Readonly<Record<string, { x: number; y: number }>>): void;
  addCanvasCommand(command: Command, position: { x: number; y: number }): void;
  duplicateCanvasNodes(nodeIds: readonly string[]): void;
  pending: Pending | null; propose(command: Command): void; applyProposal(): void; dismissProposal(): void;
  /**
   * BUILD-FLOFI-CONVERSATIONAL-001: commits one validated authoring command that the owner asked for in the FloFi chat, with no proposal step:
   * the same editor reducer, base-revision guard, test-network refusal and undoable history entry as `applyProposal`. Authoring only — the new
   * revision retires every quote, simulation and Review; execution still needs a fresh simulation, Review and the owner's wallet signature.
   * `expected` is the workflow the commit produces, so the caller can tell from the stored workflow whether it landed.
   */
  commitChatCommand(command: Command): ChatCommit;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-004 (P04): the chat's plan with steps whose amounts are not known yet. `command` (the complete steps, or null) is committed
   * exactly as `commitChatCommand` commits it, and `setups` become the Canvas's draft cards after it, in one undoable entry. Authoring only: the
   * cards are not steps, and nothing can be simulated, reviewed or signed while one is left (`authoringIncomplete`).
   */
  draftChatSteps(command: Command | null, setups: readonly CanvasSetupDraft[]): ChatCommit;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-008 (P06): the chat's next independent workflow: `base` (empty, its own new identity) takes the Canvas with this first change,
   * all or nothing. The workflow it replaces is not edited: its runs, records and stored progress stay under its own identity.
   */
  startChatWorkflow(base: Workflow, command: Command | null, setups?: readonly CanvasSetupDraft[]): ChatCommit;
  /** P04: the drafted cards waiting after the card being set up (`actionSetup`), in order. */
  queuedSetups: readonly CanvasActionSetup[];
  /** Undoes a chat commit only while it is still the latest history entry (the workflow is exactly `expected`); otherwise nothing changes. */
  undoChatCommit(commit: { readonly before: Workflow; readonly expected: Workflow }): boolean;
  /**
   * The position operation an applied position-management command prepared for Simulate (never simulated, reviewed or signed here). It holds
   * only while the workflow is exactly the one that command produced: any other command, a new or restored workflow, an undo or any edit of the
   * position's node clears it, and so does `clearStagedPosition` (the shell calls it when another wallet than the position's owner connects).
   */
  stagedPosition: StagedPosition | null; clearStagedPosition(): void;
  /**
   * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the Dashboard's "Collect fees" / "Remove liquidity" / "Close position" — the owner's explicit choice for one
   * verified position, committed as MANAGE_LIQUIDITY_POSITION (the same reducer, guards and undoable history as a chat commit) and staged for
   * Simulate. Preparation only: nothing is simulated, reviewed or signed; the owner still reviews and signs in their wallet.
   */
  stageLiquidityPosition(choice: LiquidityPositionChoice, pool: LiquidityPositionPoolInput): ChatCommit;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Dashboard's Kamino Lend / Jupiter Lend position actions — the owner's choice for one position
   * (protocol, that position's market, amount, explicit position) committed as the same ADD_CRYPTO_ACTION a Solana lending card commits (same
   * reducer, guards and undoable history). Preparation only: nothing is simulated, reviewed or signed.
   */
  stageLendingPosition(choice: SolanaLendingInput): ChatCommit;
  review: ReviewResult | null; reviewError: string | null;
  /**
   * BUILD-FLOFI-CHAT-E2E-FIX-002: a workflow of several independent owner-wallet actions runs as an ordered sequence of one-action steps
   * (`domain/workflow-sequence.ts`). `runtimeWorkflow` is what every owner-wallet runtime simulates, reviews, authorizes and reconciles: the
   * current step alone (a funded step bound to what its producer delivered), or the canonical workflow itself when it is not a sequence.
   * The Canvas and chat always edit the canonical `state.workflow`.
   */
  runtimeWorkflow: Workflow; selectBridgeRuntime(authored: Workflow, prepared: Workflow): void; sequence: SequenceView | null;
  /** Records that the sequence's current step reconciled (from its own durable record); the next step becomes the runtime workflow. */
  completeSequenceStep(index: number, completion: StepCompletion): void;
  /**
   * BUILD AAVE-V3-EXPANSION-001: after a refresh the sequence's completed steps are re-proven from their runtimes' records. While that check runs,
   * or when a record could not be read, the next step is withheld (`status`, 1-based `step`): it may already have run. `retry` checks again;
   * `discard` drops the unverifiable record on the owner's explicit choice, after which that step is offered as not yet run.
   * BUILD-FLOFI-PRODUCT-FIX-009 (P01): on the product Canvas also the action of a one-action workflow, until this visit shows its run (`followSoleRun`);
   * COMPLETED: its record proves it, and it is not offered again until the owner asks for it again (a saved plan opened, `restoreWorkflow` with `again`; a
   * position operation prepared). `kind` and `runKey`: the run in question.
   */
  sequenceRestore: SequenceRestore | null;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-009 (P01): the run a one-action workflow shows (its runtime and run id), remembered from its first wallet request as its
   * completion already is: a later visit that cannot read that run withholds the action instead of offering it as new. `open` false: it ended without
   * completing, so nothing is left to withhold.
   */
  followSoleRun(kind: string, runKey: string, open: boolean): void;
  /**
   * BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P02): the same for the current step of a sequence: its own run is remembered from the moment it exists until it ends
   * without completing, so a later visit follows it instead of offering the step again. A pointer only; the runtime's record decides everything.
   */
  followSequenceStep(index: number, kind: string, runKey: string, open: boolean): void;
  /**
   * BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: records that a one-action workflow's own run is final and every action of it reconciled (its durable
   * record). An action the owner adds afterwards makes the workflow a sequence whose first step is this executed action: only the new step is
   * simulated, reviewed and signed. Changing the executed action itself, or anything before it, starts over (`validCompletions`).
   */
  recordExecutedAction(completion: StepCompletion): void;
  /**
   * Actions of this workflow that already executed this visit and still describe it exactly (`executed`), and how many of them the current
   * runtime workflow skips as completed steps (`carried`). `executed > carried` means the next Review covers an executed action again.
   */
  executedActions: { readonly executed: number; readonly carried: number };
  /** PR #254 follow-up: the steps of this workflow that this visit executed (a sequence's steps, or a single action's run), still exactly as executed. */
  executedNodeIds: readonly string[];
  chain: ChainState; eligibility: Eligibility; generateArtifacts(): void; refreshArtifacts(): void; accessCheck(): void };
/** One card's own complete change: the command it makes, and the draft it belongs to (the history guard applies exactly that draft). */
type CardEdit = { readonly id: string; readonly amount: string; readonly command: Command };
type HeldFieldState = Pick<HeldField, 'card' | 'valid' | 'covers' | 'why'>;
/** WS02: the Batch Payment card being set up: its id, where it sits, the workflow it belongs to and whether the person edited it yet (FE-BATCH-10). */
export type BatchSetup = { readonly id: string; readonly position: { readonly x: number; readonly y: number }; readonly workflowId: string; readonly edited: boolean };
/** One Batch Payment draft and what it edits: `base` is the saved step's declaration (`savedBatchPayment` key), null for the card being set up. */
type BatchDraftEntry = { readonly draft: BatchPaymentInput; readonly base: string | null };
/**
 * Whether a draft still edits what it was started from: the setup card's draft while that card exists; a saved step's draft while the step's node
 * still declares exactly its base (FE-BATCH-08: never a draft over a step an undo, redo, chat edit or deletion changed).
 */
export function batchDraftHolds(id: string, entry: BatchDraftEntry, setup: BatchSetup | null, workflow: { readonly workflowId: string; readonly nodes: readonly { readonly nodeId: string }[] }): boolean {
  if (entry.base === null) return Boolean(setup && setup.id === id && setup.workflowId === workflow.workflowId);
  return savedBatchPayment(workflow.nodes.find(node => node.nodeId === id) as SemanticWorkflow['nodes'][number] | undefined)?.key === entry.base;
}
const sameBatchInput = (a: BatchPaymentInput, b: BatchPaymentInput) => JSON.stringify(normalizeBatchPaymentDraft(a)) === JSON.stringify(normalizeBatchPaymentDraft(b));
/** A step's own reconciled run: delivered amount, durable run id, runtime and the wallet that executed it (from its record). */
export type StepCompletion = { readonly received: string | null; readonly runKey: string | null; readonly kind?: string; readonly owner?: string | null; /** A bridge handed over before it reconciled (`settlingHandover`). */ readonly settling?: DeliveryCredit; /** What its run says it did, for the screen only. */ readonly receipt?: unknown };
export type SequenceRestore = { readonly refund?: RefundState; readonly status: 'CHECKING' | 'UNVERIFIED' | 'COMPLETED'; readonly step: number; readonly kind: string; readonly runKey: string;
  /** Its record was read and its run is still open: it ran, so it can never be declared as not run. */ readonly open: boolean;
  /** COMPLETED: the step, as its own record proves it. */ readonly completed?: CompletedStep;
  /** KAN-126: reads the record again; true once it no longer withholds the step. `signIn`: only its own wallet's sign-in opens the record. */ retry(): Promise<{ readonly settled: boolean; readonly signIn: boolean }> };
type RestoreState = { readonly refund?: RefundState; readonly workflowId: string; readonly status: SequenceRestore['status']; readonly pointers: readonly StoredCompletion[]; readonly proven: number; readonly open?: boolean };
const completionPointers = (completed: readonly CompletedStep[]): readonly StoredCompletion[] => completed.flatMap(done => done.kind && done.runKey
  ? [{ nodeId: done.nodeId, node: done.node, kind: done.kind, runKey: done.runKey, /* Recomputed until it is final. */ received: done.settling ? null : done.received }] : []);
/** The stored run pointers of a workflow. Both throw where storage is refused: every caller treats storage as optional. */
function readPointers(workflowId: string): readonly StoredCompletion[] {
  try { return storedCompletions(JSON.parse(localStorage.getItem(SEQUENCE_RUN_STORAGE_KEY + workflowId) ?? 'null'), workflowId); } catch { return []; }
}
const storePointers = (workflowId: string, completed: readonly StoredCompletion[]) => localStorage.setItem(SEQUENCE_RUN_STORAGE_KEY + workflowId, JSON.stringify({ workflowId, completed }));
/** The action of a one-action workflow as the single step its own run is proven for. Only to read that run back: it is never a sequence to execute. */
function soleStep(workflow: Workflow): WorkflowSequence | null {
  const actions = sequenceOrder(workflow), node = actions[0];
  if (actions.length !== 1 || !node || compositionWorkflow(workflow)) return null;
  return { steps: [{ index: 0, nodeId: node.nodeId, chainId: node.chainId, ...stepAssets(node), fundedBy: null, funding: [], projection: workflow }] };
}
/** The sequence as the shell, chat and Review present it. `cursor` is the step its runtime serves now; `finished` once every step reconciled. */
export type SequenceView = { readonly steps: WorkflowSequence['steps']; readonly cursor: number; readonly current: SequenceStep; readonly completed: readonly CompletedStep[];
  /** The amount a funded current step spends (native units), or null when it spends its authored amount. */ readonly bound: string | null;
  /** Why the current funded step cannot use its producer's delivery: nothing provable was delivered, or its card refused the bound amount. */
  readonly fundingIssue: 'DELIVERY_NOT_PROVEN' | 'NOTHING_DELIVERED' | 'BOUND_REFUSED' | null; readonly finished: boolean };
/**
 * A staged position operation. `positionId`, `operation` and `partBps` are the Orca runtime's words (the Devnet engineering MANAGE_SOLANA_POSITION,
 * and an Orca mainnet choice); `choice` is the full verified choice of MANAGE_LIQUIDITY_POSITION (Uniswap v3 or Orca mainnet), null for the Devnet
 * engineering command. `workflowId`, `revision` and `node` bind it to exactly the workflow the command produced.
 */
export type StagedPosition = { readonly positionId: string; readonly operation: 'COLLECT' | 'DECREASE_PARTIAL' | 'EXIT'; readonly partBps: number | null;
  readonly choice: LiquidityPositionChoice | null; readonly serial: number; readonly workflowId: string; readonly revision: number; readonly node: string };
/** The position node(s) a staged operation is bound to: every financial (non-template) node of the workflow, canonical JSON. */
const stagedNode = (workflow: { readonly nodes: readonly { readonly actionType: string }[] }) => JSON.stringify(workflow.nodes.filter(node => !node.actionType.startsWith('mock-')));
/** Whether a staged operation still describes exactly this workflow (its identity, revision and position node). */
export const stagedHolds = (staged: Pick<StagedPosition, 'workflowId' | 'revision' | 'node'>, workflow: { readonly workflowId: string; readonly revision: number;
  readonly nodes: readonly { readonly actionType: string }[] }) => staged.workflowId === workflow.workflowId && staged.revision === workflow.revision && staged.node === stagedNode(workflow);
/** Per tab only: a reload of the same workflow keeps the owner's staged choice, so a staged withdrawal can never be simulated as a deposit. */
export const STAGED_POSITION_KEY = 'flofi:staged-position';
/** The staged operation a position-management command produces on `workflow` (null for every other command). */
export function stagedPositionOf(command: Command, workflow: Workflow, serial: number): StagedPosition | null {
  const binding = { serial, workflowId: workflow.workflowId, revision: workflow.revision, node: stagedNode(workflow) };
  if (command.type === 'MANAGE_SOLANA_POSITION') return { positionId: command.positionMint, operation: command.operation, partBps: command.partBps, choice: null, ...binding };
  if (command.type !== 'MANAGE_LIQUIDITY_POSITION') return null;
  const { choice } = command;
  return { positionId: choice.position.positionId, operation: choice.operation === 'DECREASE' ? 'DECREASE_PARTIAL' : choice.operation, partBps: choice.partBps, choice, ...binding };
}
function readStoredStaged(): StagedPosition | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(STAGED_POSITION_KEY) ?? 'null') as StagedPosition | null;
    if (!value || typeof value !== 'object' || !liquidityPositionChoiceValid(value.choice) || typeof value.workflowId !== 'string' || !Number.isSafeInteger(value.revision) ||
        typeof value.node !== 'string') return null;
    const choice = value.choice;
    return { positionId: choice.position.positionId, operation: choice.operation === 'DECREASE' ? 'DECREASE_PARTIAL' : choice.operation, partBps: choice.partBps, choice,
      serial: 1, workflowId: value.workflowId, revision: value.revision, node: value.node };
  } catch { return null; }
}
function storeStaged(staged: StagedPosition | null) {
  try { if (staged?.choice) window.sessionStorage.setItem(STAGED_POSITION_KEY, JSON.stringify(staged)); else window.sessionStorage.removeItem(STAGED_POSITION_KEY); } catch { /* optional */ }
}
type Workflow = EditorState['workflow'];
export type ChatCommit = { readonly ok: true; readonly before: Workflow; readonly expected: Workflow } | { readonly ok: false; readonly error: string };
/** Shown as is by the chat (the interface translates it). */
export const CHAT_DRAFT_ORDER = 'An earlier step of your draft still has no amount. Set that one first, on the Canvas or here.';
const NO_QUEUED_SETUPS: readonly CanvasActionSetup[] = Object.freeze([]);
const Context = createContext<Store | null>(null);
const testNetworksIntroduced = (before: Parameters<typeof introducedTestNetworks>[0], after: Parameters<typeof introducedTestNetworks>[1]) =>
  introducedTestNetworks(before, after, activeNetworkScope());

/** A sequence step's durable record, read back from its own runtime by run id (BUILD AAVE-V3-EXPANSION-001). Null when unreadable. */
async function readSequenceRecord(kind: string, runKey: string, sourceChain?: string | null, card?: unknown): Promise<unknown> {
  // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a single card's one-step workflow run, proven server-side for exactly this card (read-only).
  if (kind === 'workflow-run') {
    if (!card) return null;
    const result = await editorSingleRunRecord(runKey, card).catch(() => null);
    return result?.ok ? result.value : null;
  }
  // KAN-126: a bridge's own status answers to its wallet's session. The account that holds the wallet reads the same record without one, so a session that ended
  // never makes a recorded bridge unknown. A failed read is not a missing session: only the latter may lead to a sign-in.
  const ofAccount = async () => {
    const result = await accountRunRecord(runKey).catch(() => ({ ok: false as const, code: 'UNREAD' as const }));
    return result.ok ? { record: result.value } : { held: result.code !== 'NOT_HELD' };
  };
  const SESSION = /^(?:WALLET_SESSION_(?:REQUIRED|EXPIRED|INVALID)|RUN_OWNER_MISMATCH)$/;
  if (kind === 'router') {
    const account = await ofAccount();
    if ('record' in account) return account.record;
    // The Router keeps one store per network; the run id names no network, so each is asked (read-only) until one holds it.
    for (const network of Object.keys(ROUTER_NETWORK_OPTIONS) as RouterNetwork[]) {
      const result = await routerStatus(network, runKey).catch(() => null);
      if (result?.ok) return result.value;
      // Without a session every network gives the same answer.
      if (result?.code === RECORD_NEEDS_SIGN_IN) { if (account.held) return null; throw new Error(RECORD_NEEDS_SIGN_IN); }
    }
    return null;
  }
  if (kind === 'universal') {
    // P0 hotfix (FIX 2): read as the wallet of the step's source ecosystem (that session is the run's owner; the server enforces it). Read-only.
    const result = await universalStatus(sourceChain?.startsWith('solana:') ? 'SOLANA' : 'EVM', runKey).catch(() => null);
    if (result?.ok) return result.value;
    const account = await ofAccount();
    if ('record' in account) return account.record;
    if (!account.held && result && SESSION.test(result.code)) throw new Error(RECORD_NEEDS_SIGN_IN);
    return null;
  }
  if (kind === 'solana-lending') {
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the run id names its protocol (`kamino-…` Kamino Lend, `jlend-…` Jupiter Lend). Read-only.
    const protocol = /^kamino-[a-f0-9]{32}$/.test(runKey) ? 'kamino-lend' as const : /^jlend-[a-f0-9]{32}$/.test(runKey) ? 'jupiter-lend' as const : null;
    if (!protocol) return null;
    const result = await solanaLendingCall(protocol, 'status', [runKey]).catch(() => null);
    return result?.ok ? result.value : null;
  }
  const devnet = sourceChain === SOLANA_DEVNET_TRANSFER.chain;
  const result = kind === 'public' ? await publicStatus(runKey) : kind === 'supply' ? await supplyStatus(runKey)
    : kind === 'solana-swap' ? await (devnet ? solanaDevnetStatus(runKey) : jupiterStatus(runKey))
    : kind === 'solana-transfer' ? await solanaTransferStatus(devnet ? 'devnet' : 'mainnet', runKey)
    : kind === 'transfer' ? await transferStatus(runKey)
    : kind === 'solana-pool' ? await (devnet ? solanaLiquidityStatus(runKey) : runKey.startsWith('dlmmlp-') ? meteoraLiquidityStatus(runKey) : solanaMainnetLiquidityStatus(runKey))
    : kind === 'uniswap-pool' ? await uniswapLiquidityStatus(runKey) : null;
  return result && result.ok ? result.value : null;
}

/**
 * `persistCanvas` (P0 hotfix, execution continuity): the product Editor (/app) remembers its Canvas in this browser and puts it back on the next
 * load (`domain/editor-persistence.ts`); /approve, embedded signing and the engineering page never read or write it.
 */
export function WorkflowProvider({ children, initialContext, initialWorkflowId = 'workflow-local', persistCanvas = false, accountScope }: { children: ReactNode; initialContext: unknown; initialWorkflowId?: string; persistCanvas?: boolean; accountScope?: string | null | undefined }) {
  const binding = useContext(ConversationBindingContext);
  const thread = binding && accountScope ? `${accountScope}|${binding.id}` : undefined;
  const [history, dispatchHistory] = useReducer(editorHistoryReducer, undefined, () => {
    const history = initialEditorHistory();
    return { ...history, editor: { ...history.editor, workflow: { ...history.editor.workflow, workflowId: initialWorkflowId } } };
  });
  const state = history.editor;
  const editorRef = useRef(state); editorRef.current = state;
  const historyRef = useRef(history); historyRef.current = history;
  const [restorationEpoch, setRestorationEpoch] = useState(0);
  const [browserCanvasId, setBrowserCanvasId] = useState<string | null>(null);
  const [startedNew, setNewWorkflow] = useState(false);
  // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001 (P0): a conversation's Canvas is its own from the first render, before its record is read and when an older
  // record does not say so: a run another workflow left in this browser is observed by its runtime, and never attaches to this one.
  const newWorkflow = startedNew || Boolean(binding) && persistCanvas;
  const [pendingRestorations, setPendingRestorations] = useState(0);
  const trackCanvasRestoration = useCallback(<T,>(read: Promise<T>): Promise<T> => {
    setPendingRestorations(count => count + 1);
    return read.finally(() => setPendingRestorations(count => count - 1));
  }, []);
  // WS02 (FE-BATCH-01/08): the Batch Payment card being set up and the Batch Payment drafts (`batchDraftHolds`: only those that still hold count).
  const [batchSetupRaw, setBatchSetupRaw] = useState<BatchSetup | null>(null);
  const [batchEntries, setBatchEntries] = useState<Readonly<Record<string, BatchDraftEntry>>>({});
  const batchSetup = batchSetupRaw && batchSetupRaw.workflowId === state.workflow.workflowId ? batchSetupRaw : null;
  const batchDrafts = useMemo(() => {
    const held: Record<string, BatchPaymentInput> = {};
    for (const [id, entry] of Object.entries(batchEntries)) if (batchDraftHolds(id, entry, batchSetup, state.workflow)) held[id] = entry.draft;
    return held;
  }, [batchEntries, batchSetup, state.workflow]);
  // Storage follows what holds (the staged-position convention): a draft whose step changed, and a setup card of another workflow, are dropped.
  useEffect(() => {
    if (batchSetupRaw && !batchSetup) setBatchSetupRaw(null);
    if (Object.keys(batchEntries).some(id => !(id in batchDrafts))) setBatchEntries(current => Object.fromEntries(Object.entries(current).filter(([id]) => id in batchDrafts)));
  }, [batchSetupRaw, batchSetup, batchEntries, batchDrafts]);
  const batchRef = useRef({ setup: batchSetup, entries: batchEntries }); batchRef.current = { setup: batchSetup, entries: batchEntries };
  const clearBatchDrafts = useCallback(() => { setBatchSetupRaw(null); setBatchEntries({}); }, []);
  // P03: the fields whose typed value the workflow does not have yet (`useLiveField`). Their commits stay in a ref; what decides Simulate is state.
  const heldCommits = useRef(new Map<string, HeldField>());
  const [heldFields, setHeldFields] = useState<Readonly<Record<string, HeldFieldState>>>({});
  const holdField = useCallback((key: string, field: HeldField | null) => {
    if (field) heldCommits.current.set(key, field); else heldCommits.current.delete(key);
    setHeldFields(current => {
      const held = current[key];
      if (!field) { if (!held) return current; const next = { ...current }; delete next[key]; return next; }
      return held && held.card === field.card && held.valid === field.valid && Boolean(held.covers) === Boolean(field.covers) && held.why === field.why ? current
        : { ...current, [key]: { card: field.card, valid: field.valid, ...(field.covers ? { covers: true } : {}), ...(field.why ? { why: field.why } : {}) } };
    });
  }, []);
  // The same gate every other unapplied Canvas draft uses: Simulate, Execute and saving wait while a Batch Payment draft exists.
  const draftsIncomplete = canvasAuthoringIncomplete(history.actionSetup, history.amountInputs) || batchSetup !== null || Object.keys(batchDrafts).length > 0
    || Object.keys(heldFields).length > 0;
  // A public testnet swap's own chain selects the trusted context (Base Sepolia or Ethereum Sepolia); anything else keeps the initial one.
  const contextOf = useCallback((workflow: Workflow) => {
    const swapChain = workflow.nodes.find(n => n.actionType === 'asset.swap.exact-input' && (n.chainId === 'eip155:84532' || n.chainId === 'eip155:11155111'))?.chainId;
    return swapChain ? reviewContextForChain(swapChain, createReviewContext(initialContext)) : createReviewContext(initialContext);
  }, [initialContext]);
  const context = useMemo(() => contextOf(state.workflow), [state.workflow, contextOf]);
  const contextRef = useRef(context); contextRef.current = context;
  const receiptOf = useCallback((...[kind, record, step, card]: [string, unknown, Parameters<typeof stepReceipt>[2], Workflow]) => stepReceipt(kind, record, step, card, contextRef.current), []);
  // P03: an edit made while a field's own typed value is being applied (`LiveFields.typed`) belongs to that field's typing, for undo.
  const typingRef = useRef<TypedCommit | null>(null);
  const typed = useCallback((key: string, pause: boolean, commit: () => boolean) => {
    typingRef.current = { id: key, pause, at: Date.now() };
    try { return commit(); } finally { typingRef.current = null; }
  }, []);
  const dispatch = useCallback((command: Command) => {
    dispatchHistory({ type: 'COMMAND', command, context, ...(typingRef.current ? { typed: typingRef.current } : {}) });
  }, [context]);
  // A recovered run's own workflow replaces the Canvas: no Batch Payment draft of the Canvas it replaced survives it (WS02, FE-BATCH-01).
  // The account's runtimes keep observing recovered runs. A conversation gets
  // its Canvas exclusively from its own draft or explicit history restoration.
  const conversationBound = Boolean(binding);
  const restoreLendingCanvas=useCallback((workflow:SemanticWorkflow)=>{ if (conversationBound) return; clearBatchDrafts(); dispatchHistory({type:'RESTORE_LENDING_CANVAS',workflow}); },[conversationBound, clearBatchDrafts]);
  const restoreSolanaCompositionCanvas = useCallback((workflow: SemanticWorkflow) => { if (conversationBound) return; clearBatchDrafts(); dispatchHistory({ type: 'RESTORE_SOLANA_COMPOSITION_CANVAS', workflow }); }, [conversationBound, clearBatchDrafts]);
  const restoreLiquidityCanvas = useCallback((workflow: SemanticWorkflow) => { if (conversationBound) return; clearBatchDrafts(); dispatchHistory({ type: 'RESTORE_LIQUIDITY_CANVAS', workflow }); }, [conversationBound, clearBatchDrafts]);
  const addCanvasCommand = useCallback((command: Command, position: { x: number; y: number }) => {
    const preview = editorReducer(editorRef.current, command, context);
    if (!preview.error && testNetworksIntroduced(editorRef.current.workflow, preview.workflow).length) return;
    dispatchHistory({ type: 'COMMAND', command, position, context });
  }, [context]);
  const [layoutLoaded, setLayoutLoaded] = useState(false);
  const initialWorkflow = useRef(state.workflow);
  useEffect(() => { dispatchHistory({ type: 'LOAD_LAYOUT', layout: readCanvasLayout(initialWorkflow.current) }); setLayoutLoaded(true); }, []);
  useEffect(() => { if (layoutLoaded) saveCanvasLayout(state.workflow.workflowId, history.layout); }, [layoutLoaded, state.workflow.workflowId, history.layout]);
  // P0 hotfix (execution continuity, production 2026-11-12: "at the end the Editor showed an empty workflow (0 steps)"): the Canvas this browser
  // remembered is put back on the untouched initial Canvas once (after hydration, so the server HTML is unchanged), with its own identity, so the
  // sequence's step pointers (keyed by workflow id) are found again. It is an authored draft only: nothing is simulated, reviewed or signed.
  // P04: the chat's draft cards, as this browser keeps them with the Canvas (what the owner typed on a card so far included).
  const chatDrafts = useMemo(() => [history.actionSetup, ...history.queuedSetups ?? []].flatMap(card => {
    if (!card?.chat) return [];
    const { id: _id, chat: _chat, ...draft } = card; void _id; void _chat;
    const stored = storableSetupDraft(draft as CanvasSetupDraft);
    return stored ? [stored] : [];
  }), [history.actionSetup, history.queuedSetups]);
  const persistenceRead = useRef(false);
  const [persistenceReady, setPersistenceReady] = useState(false);
  useEffect(() => {
    if (!persistCanvas || persistenceRead.current || binding?.id === HYDRATING_CONVERSATION) return;
    persistenceRead.current = true;
    const stored = conversationBound && !thread ? null : readPersistedEditor(editorStorage(conversationBound), thread);
    if (stored?.workflow) { dispatchHistory({ type: 'RESTORE_PERSISTED_CANVAS', workflowId: stored.workflowId, workflow: stored.workflow,
      layout: readCanvasLayout(stored.workflow as unknown as Workflow), ...stored.dependencyBases ? { dependencyBases: stored.dependencyBases } : {} });
      setBrowserCanvasId(stored.workflowId); }
    // BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F): a reload of a workflow the owner explicitly created — empty or already authored — stays
    // that new workflow (same identity; no recovered run of another workflow is brought onto it).
    else if (stored?.fresh) dispatchHistory({ type: 'ADOPT_DRAFT_IDENTITY', workflowId: stored.workflowId });
    // BUILD-FLOFI-PRODUCT-FIX-004 (P04): the draft cards the chat left on this Canvas come back with it (authoring only, as typed; never a step).
    if (stored?.drafts?.length) dispatchHistory({ type: 'CHAT_DRAFT', setups: stored.drafts, context, restored: true });
    if (thread && !stored) closeSavedAutomation();
    if (stored?.fresh || binding && !stored) setNewWorkflow(true);
    setPersistenceReady(true);
  }, [persistCanvas, thread]);
  useLayoutEffect(() => {
    if (persistenceReady) delete document.documentElement.dataset.editorRestoring;
  }, [persistenceReady]);
  useEffect(() => { if (persistCanvas && persistenceReady && (!conversationBound || thread)) persistEditor(editorStorage(conversationBound), state.workflow, newWorkflow, state.dependencyBases, thread, chatDrafts); }, [thread, persistCanvas, persistenceReady, state.workflow, state.dependencyBases, newWorkflow, chatDrafts]);
  const moveCanvasNodes = useCallback((positions: Readonly<Record<string, { x: number; y: number }>>) => {
    // WS02: the Batch Payment card being set up is no step yet: where it is dragged is kept with it (the history moves steps only).
    setBatchSetupRaw(current => {
      const moved = current ? positions[current.id] : undefined;
      return current && moved && Number.isFinite(moved.x) && Number.isFinite(moved.y) ? { ...current, position: { x: moved.x, y: moved.y } } : current;
    });
    dispatchHistory({ type: 'MOVE', positions });
  }, []);
  const duplicateCanvasNodes = useCallback((nodeIds: readonly string[]) =>
    dispatchHistory({ type: 'DUPLICATE', nodeIds, context }), [context]);
  const undo = useCallback(() => dispatchHistory({ type: 'UNDO' }), []);
  const redo = useCallback(() => dispatchHistory({ type: 'REDO' }), []);
  const [pending, setPending] = useState<Pending | null>(null);
  const [stagedRaw, setStagedRaw] = useState<StagedPosition | null>(null);
  const setStagedPosition = useCallback((update: StagedPosition | null | ((current: StagedPosition | null) => StagedPosition | null)) => setStagedRaw(current => {
    const next = typeof update === 'function' ? update(current) : update;
    if (next !== current) storeStaged(next);
    return next;
  }), []);
  // A staged choice holds only for exactly the workflow its command produced; anything else (an edit, undo, restore, new workflow) clears it.
  const stagedPosition = stagedRaw && stagedHolds(stagedRaw, state.workflow) ? stagedRaw : null;
  useEffect(() => { if (stagedRaw && !stagedHolds(stagedRaw, state.workflow)) setStagedPosition(null); }, [stagedRaw, state.workflow, setStagedPosition]);
  // The product Editor (/app) keeps a staged choice across a reload of the same tab, only onto exactly the workflow it was staged for.
  const storedStaged = useRef<StagedPosition | null | undefined>(undefined);
  useEffect(() => {
    if (!persistCanvas) return;
    if (storedStaged.current === undefined) storedStaged.current = readStoredStaged();
    const stored = storedStaged.current;
    if (!stored) return;
    if (stagedHolds(stored, state.workflow)) { storedStaged.current = null; setStagedRaw(current => current ?? stored); }
    else if (persistenceReady && state.workflow.workflowId !== stored.workflowId) { storedStaged.current = null; storeStaged(null); }
  }, [persistCanvas, persistenceReady, state.workflow]);
  useEffect(() => {
    // History/restoration can change a reviewed field without invoking its input handler.
    setPending(current => {
      if (!current?.authoringId) return current;
      const amount = actionReviewValue(history.actionSetup, current.authoringId, history.amountInputs[current.authoringId], history.bridgeNetworkInputs[current.authoringId], history.cryptoSelections[current.authoringId], history.recipientInputs[current.authoringId]);
      return amount === current.authoringAmount && current.command.baseRevision === state.workflow.revision ? current : null;
    });
  }, [history.actionSetup, history.amountInputs, history.bridgeNetworkInputs, history.cryptoSelections, history.recipientInputs, state.workflow.revision]);
  const [chain, dispatchChain] = useReducer(chainReducer, undefined, initialChainState);
  const workflowRef = useRef(state.workflow);
  const chainRef = useRef(chain);
  const generationRef = useRef(0);
  workflowRef.current = state.workflow;
  chainRef.current = chain;
  // BUILD-FLOFI-CHAT-E2E-FIX-002: several independent owner-wallet actions form a sequence; each step must lint alone (its runtime's own rule).
  // Each step is linted with its own network's trusted context, exactly as its runtime receives it alone.
  const sequence = useMemo(() => state.workflow.nodes.length ? workflowSequence(state.workflow, workflow => lintWorkflow(workflow, contextOf(workflow))) : null, [state.workflow, contextOf]);
  const reviewState = useMemo(() => {
    // BUILD-FLOFI-PRODUCT-UX-001: the empty draft has no canonical form yet (the IR needs a node), so there is nothing to review and nothing invalid.
    if (!state.workflow.nodes.length) return { review: null, reviewError: null };
    try { return { review: lintWorkflow(state.workflow, context), reviewError: null }; }
    catch (cause) {
      if (sequence) {
        const findings = sequence.steps.flatMap(step => lintWorkflow(step.projection, contextOf(step.projection)).findings);
        return { review: Object.freeze({ revision: state.workflow.revision, findings: Object.freeze(findings), executable: false, enforcement: 'NOT_ENFORCED' }) as ReviewResult, reviewError: null };
      }
      return { review: null, reviewError: cause instanceof Error ? cause.message : 'INVALID_WORKFLOW' };
    }
  }, [state.workflow, context, contextOf, sequence]);
  // Executed steps of this workflow's sequence (this visit). Only steps that still describe the workflow count; any other change starts over.
  const [sequenceRun, setSequenceRun] = useState<{ readonly workflowId: string; readonly completed: readonly CompletedStep[] }>({ workflowId: '', completed: [] });
  const completed = useMemo(() => sequenceRun.workflowId === state.workflow.workflowId ? validCompletions(sequence, state.workflow, sequenceRun.completed) : [],
    [sequenceRun, state.workflow, sequence]);
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A01/A07): a dependent amount set against an earlier step whose declaration changed since is not a
  // consistent workflow: like an unapplied draft, it holds Simulate, Execute and saving back until the dependent step's amount is set again on the
  // Canvas. A dependent amount above what the earlier step is estimated to deliver (ABOVE_UPSTREAM) holds them back only for a Batch Payment (exact
  // amounts); any other consumer spends min(that amount, the delivery) — the reconciled one, or the earlier step's signed minimum inside one batch —
  // never other wallet funds, as the Review says ("spends the smaller of …"). See `heldDependencyIssue`. An estimate that expired gives no verdict
  // (the clock below re-reads at its expiry).
  const knownEstimates = useKnownEstimateVersion();
  const [clock, setClock] = useState(0);
  const dependency = useMemo(() => {
    let expiry: number | null = null;
    const states = dependencyStates(state.workflow, sequence, state.dependencyBases, nodeId => {
      const estimate = knownLiveEstimate(state.workflow, nodeId);
      if (estimate) { const at = Date.parse(estimate.expiresAt); if (Number.isFinite(at) && (expiry === null || at < expiry)) expiry = at; }
      return estimate;
    }, completed);
    return { issue: heldDependencyIssue(state.workflow, states), expiry };
  }, [state.workflow, sequence, state.dependencyBases, completed, knownEstimates, clock]);
  const dependencyIssue = dependency.issue;
  useEffect(() => {
    if (dependency.expiry === null) return;
    const timer = setTimeout(() => setClock(value => value + 1), Math.min(Math.max(dependency.expiry - Date.now(), 0) + 50, 2_147_000_000));
    return () => clearTimeout(timer);
  }, [dependency.expiry]);
  const authoringIncomplete = draftsIncomplete || dependencyIssue !== null;
  // BUILD-FLOFI-RELIABILITY-FIX-001 (P03): the one card being edited whose draft is already a valid direct edit (what Enter applies). Its amount is
  // recognized as it is typed: Simulate does not wait for Enter, Tab or leaving the field, and applies this draft first. An empty, zero or invalid
  // amount, a dependency issue or an edit that needs its own Review keeps Simulate held, as before.
  // BUILD-FLOFI-PRODUCT-FIX-006 (P03): the same for every kind of card, a Batch Payment, a pool and a settings field being typed included.
  const readyDraft = useMemo((): { readonly kind: 'card' | 'batch' | 'field'; readonly id: string } | { readonly kind: 'cards'; readonly edits: readonly CardEdit[] } | null => {
    // P04: while the chat's drafted cards wait behind the one being set up, the plan is incomplete: Simulate applies nothing and stays held.
    if (!draftsIncomplete || dependencyIssue !== null || history.queuedSetups?.length) return null;
    const setup = history.actionSetup, fields = Object.entries(heldFields);
    const batches = [...new Set([...batchSetup ? [batchSetup.id] : [], ...Object.keys(batchDrafts)])], cards = [...new Set([...setup ? [setup.id] : [], ...Object.keys(history.amountInputs)])];
    const drafted = new Set([...batches, ...cards, ...fields.map(([, field]) => field.card)]);
    if (setup?.followOnIssue) return null;
    const waits = (id: string) => { const authored = state.workflow.nodes.find(node => node.nodeId === id); return Boolean(authored && DIRECT_EDIT_ACTIONS.includes(authored.actionType) && amountEditNeedsReview(authored.actionType, {
      proposalPending: Boolean(pending && !pending.authoringId && singleAmountProposalTarget(state.workflow, pending.command) === id) })); };
    if (drafted.size !== 1) {
      // Several cards, each with a complete change (two exchanged swaps): Simulate applies every one, in the order of the steps, or none.
      if (batches.length || fields.length || !cards.length) return null;
      try {
        const edits: CardEdit[] = [];
        let current = state;
        for (const id of [...state.workflow.nodes.map(node => node.nodeId).filter(id => cards.includes(id) && id !== setup?.id), ...setup ? [setup.id] : []]) {
          const amount = actionReviewValue(setup, id, history.amountInputs[id], history.bridgeNetworkInputs[id], history.cryptoSelections[id], history.recipientInputs[id]);
          if (waits(id) || amount === undefined) return null;
          const command = canvasAmountCommand(current, setup, history.amountInputs, id, context, history.bridgeNetworkInputs, history.cryptoSelections, history.recipientInputs), preview = editorReducer(current, command, context);
          if (preview.error || testNetworksIntroduced(state.workflow, preview.workflow).length) return null;
          edits.push({ id, amount, command }); current = preview;
        }
        return edits.length === cards.length ? { kind: 'cards', edits } : null;
      } catch { return null; }
    }
    const id = [...drafted][0]!;
    // Only an external proposal (the chat's) has no authoring card: while it waits for this card, it is reviewed or dismissed first.
    const proposed = Boolean(pending && !pending.authoringId && (singleAmountProposalTarget(state.workflow, pending.command) === id || 'nodeId' in pending.command && pending.command.nodeId === id));
    if (fields.length) {
      const [key, field] = fields[0]!;
      return fields.length === 1 && field.valid && (field.covers || !proposed && !batches.length && !cards.length) ? { kind: 'field', id: key } : null;
    }
    const applies = (command: Command) => {
      const preview = editorReducer(state, command, context);
      return !preview.error && !testNetworksIntroduced(state.workflow, preview.workflow).length;
    };
    try {
      if (batches.length) {
        const draft = batchDrafts[id];
        if (!draft) return null;
        const input = normalizeBatchPaymentDraft(draft), base = { input, source: 'CANVAS', baseRevision: state.workflow.revision };
        return checkBatchPaymentDraft(input).valid && applies((batchSetup?.id === id ? { ...base, type: 'ADD_BATCH_PAYMENT' } : { ...base, type: 'SET_BATCH_PAYMENT', nodeId: id }) as Command) ? { kind: 'batch', id } : null;
      }
      if (waits(id)) return null;
      if (actionReviewValue(setup, id, history.amountInputs[id], history.bridgeNetworkInputs[id], history.cryptoSelections[id], history.recipientInputs[id]) === undefined) return null;
      return applies(canvasAmountCommand(state, setup, history.amountInputs, id, context, history.bridgeNetworkInputs, history.cryptoSelections, history.recipientInputs)) ? { kind: 'card', id } : null;
    } catch { return null; }
  }, [draftsIncomplete, dependencyIssue, batchSetup, batchDrafts, heldFields, history.actionSetup, history.queuedSetups, history.amountInputs, history.bridgeNetworkInputs, history.cryptoSelections,
    history.recipientInputs, state, context, pending]);
  const invalidField = Object.values(heldFields).find(field => !field.valid);
  const draftIssue = readyDraft ? null : invalidField || Object.keys(batchDrafts).length || batchSetup ? invalidField?.why ?? 'Finish the card you are editing first' : null;
  const incompleteRef = useRef(authoringIncomplete);
  incompleteRef.current = authoringIncomplete;
  // One stable function (consumers keep it in their callbacks' dependencies): it applies whatever draft is ready at the moment it is called.
  const readyDraftRef = useRef<() => boolean>(() => false);
  const applyReadyDraft = useCallback(() => readyDraftRef.current(), []);
  // P0 hotfix (execution continuity): the cursor step is bound by the completions BEFORE it only, so a finished sequence keeps its last step exactly
  // as it executed (its reconciled record stays this workflow's final result instead of being retired as "Workflow changed").
  const position = useMemo(() => sequence ? sequenceCursor(sequence, completed) : null, [sequence, completed]);
  const cursor = position?.cursor ?? 0, currentStep = sequence?.steps[cursor] ?? null;
  const finished = Boolean(position?.finished);
  const priorCompletions = position?.before ?? completed;
  const boundStep = useMemo(() => currentStep ? stepRuntimeWorkflow(currentStep, priorCompletions, contextOf(currentStep.projection)) : null, [currentStep, priorCompletions, contextOf]);
  // The same step for the same amount stays the same object: a bridge before it that reconciles meanwhile never drops its simulation or its Review.
  const lastStep = useRef(boundStep), runtimeStep = lastStep.current && boundStep && JSON.stringify(lastStep.current) === JSON.stringify(boundStep) ? lastStep.current : boundStep;
  lastStep.current = runtimeStep;
  const bound = runtimeStep?.bound ?? null;
  const producerDelivery = currentStep?.fundedBy !== null && currentStep?.fundedBy !== undefined ? completed[currentStep.fundedBy]?.received ?? null : null;
  const boundWorkflow = runtimeStep?.workflow ?? null;
  const authoredStep = sequence && currentStep ? boundWorkflow ?? currentStep.projection : state.workflow;
  // A prepared provider projection belongs to this exact step, revision and funding amount only.
  // Never write it into the editable workflow or carry it into the next step.
  const [bridgeRuntime, setBridgeRuntime] = useState<{ thread: string | undefined; authored: Workflow; prepared: Workflow } | null>(null);
  const runtimeWorkflow = bridgeRuntime && bridgeRuntime.thread === thread && (bridgeRuntime.authored === authoredStep || JSON.stringify(bridgeRuntime.authored) === JSON.stringify(authoredStep)) ? bridgeRuntime.prepared : authoredStep;
  const selectBridgeRuntime = (authored: Workflow, prepared: Workflow) => setBridgeRuntime({ thread, authored, prepared });
  const sequenceView: SequenceView | null = sequence && currentStep ? { steps: sequence.steps, cursor, current: currentStep, completed, bound, finished,
    fundingIssue: finished || currentStep.fundedBy === null ? null : currentStep.funding.some(f => completed[f.fundedBy]?.received == null) || producerDelivery === null ? 'DELIVERY_NOT_PROVEN'
      : currentStep.funding.some(f => completed[f.fundedBy]?.received === '0') || producerDelivery === '0' ? 'NOTHING_DELIVERED'
      : boundWorkflow === null ? 'BOUND_REFUSED' : null } : null;
  const sequenceRef = useRef({ sequence, completed, workflow: state.workflow }); sequenceRef.current = { sequence, completed, workflow: state.workflow };
  // BUILD AAVE-V3-EXPANSION-001: completed steps survive a refresh. Only pointers (node, runtime, run id) are stored; on reload each step counts
  // again only after its runtime's durable record proves it (`proveCompletions`), so a completed financial action is never offered twice. While
  // that check runs, or when a record cannot be read, the step it covers is withheld (`sequenceRestore`), never offered as new.
  const [restore, setRestore] = useState<RestoreState | null>(null);
  const restoreRef = useRef(restore); restoreRef.current = restore;
  useEffect(() => {
    if (!sequenceRun.workflowId || !sequenceRun.completed.some(done => done.kind && done.runKey)) return;
    // Pointers still being re-proven are kept as they are: a partial proof never shortens what storage remembers.
    if (restoreRef.current?.workflowId === sequenceRun.workflowId && restoreRef.current.status !== 'COMPLETED') return;
    try { storePointers(sequenceRun.workflowId, keptPointers(readPointers(sequenceRun.workflowId), completionPointers(sequenceRun.completed))); } catch { /* storage is optional; the step stays done this visit */ }
  }, [sequenceRun]);
  /** The one-action workflow whose own run this visit has shown: while it stays on the Canvas its runtime presents it, never a check of the stored pointer. */
  const soleRunShown = useRef<string | null>(null);
  /** The one-action workflow its owner asked to run again: a run its record proves completed does not withhold it (one that cannot be read still does). */
  const askedAgain = useRef<string | null>(null);
  const offerAgain = useCallback((workflowId: string) => {
    askedAgain.current = workflowId;
    setRestore(current => current?.workflowId === workflowId && current.status === 'COMPLETED' ? null : current);
    // Offered as not yet run. A step added to it instead continues after the stored run, proven again then.
    if (!sequenceRef.current.sequence) setSequenceRun(run => run.workflowId === workflowId && run.completed.length ? { workflowId, completed: [] } : run);
  }, []);
  const proveStored = useCallback((workflowId: string, pointers: readonly StoredCompletion[], isCancelled: () => boolean): Promise<{ readonly settled: boolean; readonly signIn: boolean }> => {
    const { sequence, workflow } = sequenceRef.current, current = sequence ?? soleStep(workflow);
    if (!current || workflow.workflowId !== workflowId) return Promise.resolve({ settled: false, signIn: false });
    const before = restoreRef.current?.workflowId === workflowId ? restoreRef.current : null;
    setRestore({ workflowId, status: 'CHECKING', pointers, proven: before?.proven ?? 0, ...before?.open ? { open: true } : {} });
    const settle = (proven: readonly CompletedStep[], unreadable: boolean, open?: boolean, released?: true, refund?: RefundState) => { if (!isCancelled()) settleStored(workflowId, pointers, !sequence, proven, unreadable, open, released, refund); };
    return proveCompletions(pointers, workflow, current, readSequenceRecord, false, receiptOf).then(({ proven, unreadable, open, released, signIn, refund }) => {
      // A pointer whose step was edited since is kept: undoing that edit, also after a reload, brings back the step that may have run.
      const left = proven.length < pointers.length && !(!sequence && proven.length > 0);
      settle(proven, unreadable || left, open, released, refund); return { settled: !unreadable || released === true, signIn: signIn === true };
    }, () => { settle([], true); return { settled: false, signIn: false }; });
  }, []);
  const settleStored = useCallback((workflowId: string, pointers: readonly StoredCompletion[], alone: boolean, proven: readonly CompletedStep[], unreadable: boolean, open?: boolean, released?: true, refund?: RefundState) => {
    // A check that outlived its workflow (another one is open now) changes nothing.
    if (sequenceRef.current.workflow.workflowId !== workflowId || alone && soleRunShown.current === workflowId) return;
    // Completed, and its owner asked for it again (a saved plan, a position operation): nothing to withhold.
    if (alone && !unreadable && askedAgain.current === workflowId) { setRestore(null); return; }
    if (proven.length) setSequenceRun(run => run.workflowId === workflowId && run.completed.length > proven.length ? run : { workflowId, completed: proven });
    // KAN-126: only proven non-execution or a full refund permits fresh simulation. Keep the receipt until a new run replaces it.
    if (released && refund === 'FULL') { setRestore(null); return; }
    if (released) { try { storePointers(workflowId, pointers.slice(0, proven.length)); } catch { /* storage is optional */ } setRestore(null); return; }
    // A read that failed says nothing about the run: one already known to be open stays so, and can never be declared as not run.
    setRestore(before => unreadable || alone && proven.length ? { workflowId, status: unreadable ? 'UNVERIFIED' : 'COMPLETED', pointers, proven: proven.length, ...refund ? { refund } : {},
      open: open ?? Boolean(before?.workflowId === workflowId && before.open && proven.length <= before.proven) } : null);
  }, []);
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): a stored step whose run was still settling when it was read ("Step N not confirmed": a conversation opened again
  // after another swap) was read once, and only "Check status" read it again. The same records are read again while the page is visible, without showing a
  // check, and an answer counts only when it proves more than before. Reads only: a step stays withheld until its own record proves it, also when it was edited
  // meanwhile (an edited step is a new action, and undoing the edit brings back the one that may have run).
  useVisiblePoll({ due: restore?.status === 'UNVERIFIED' && restore.workflowId === state.workflow.workflowId, id: restore?.workflowId ?? null, everyMs: SETTLEMENT_SYNC_MS, read: async stopped => {
    const shown = restoreRef.current, { sequence, workflow } = sequenceRef.current, current = sequence ?? soleStep(workflow);
    if (!current || shown?.status !== 'UNVERIFIED' || workflow.workflowId !== shown.workflowId) return;
    const { proven, unreadable, open, released, refund } = await proveCompletions(shown.pointers, workflow, current, readSequenceRecord, false, receiptOf);
    if (stopped() || restoreRef.current !== shown || proven.length < shown.proven) return;
    if (released) { settleStored(shown.workflowId, shown.pointers, !sequence, proven, unreadable, open, released, refund); return; }
    if (proven.length === shown.proven) { if (open !== undefined && (open !== Boolean(shown.open) || refund && refund !== shown.refund)) setRestore({ ...shown, open, ...refund ? { refund } : {} }); return; }
    settleStored(shown.workflowId, shown.pointers, !sequence, proven, unreadable || Boolean(sequence) && proven.length < shown.pointers.length, open, released, refund);
  } });
  useEffect(() => {
    const workflowId = state.workflow.workflowId, alone = !sequenceRef.current.sequence;
    if (soleRunShown.current !== workflowId) soleRunShown.current = null;
    const done = sequenceRef.current.completed;
    if (alone && (!persistCanvas || soleRunShown.current === workflowId || done.length)) return;
    let pointers: ReturnType<typeof storedCompletions>;
    try { pointers = storedCompletions(JSON.parse(localStorage.getItem(SEQUENCE_RUN_STORAGE_KEY + workflowId) ?? 'null'), workflowId); } catch { return; }
    // A single card run as a workflow run is followed from that run's own record, whatever can be read here.
    if (!pointers.length || alone && pointers[0]!.kind === 'workflow-run') return;
    // P02: a workflow opened again in the same visit still knows its completed steps. A pointer stored after them is a step that was sent and may be settling, while
    // its runtime shows another workflow's run by now: it is read again, never offered as new.
    if (done.length && (pointers.length <= done.length || done.some((step, index) => pointers[index]!.runKey !== step.runKey))) return;
    let cancelled = false;
    void proveStored(workflowId, pointers, () => cancelled);
    return () => { cancelled = true; setRestore(current => current?.workflowId === workflowId && current.status === 'CHECKING' ? null : current); };
  }, [state.workflow.workflowId, sequence === null, proveStored, persistCanvas]);
  const sequenceRestore = useMemo((): SequenceRestore | null => {
    const steps = (sequence ?? soleStep(state.workflow))?.steps;
    if (!restore || restore.workflowId !== state.workflow.workflowId || !steps || sequence && restore.status === 'COMPLETED') return null;
    // The step the unproven pointer covers is withheld only while it still describes that step (an edited step is a new action).
    const index = completed.length, pointer = restore.pointers[index], step = steps[index], node = step && state.workflow.nodes.find(item => item.nodeId === step.nodeId);
    if (!pointer || !step || !node || pointer.nodeId !== step.nodeId || !sameStepNode(pointer.node, node)) return null;
    return { status: restore.status, ...restore.refund && index === restore.proven ? { refund: restore.refund } : {}, step: index + 1, kind: pointer.kind, runKey: pointer.runKey, open: Boolean(restore.open),
      ...restore.status === 'COMPLETED' && sequenceRun.workflowId === restore.workflowId && sequenceRun.completed[0]?.runKey === pointer.runKey ? { completed: sequenceRun.completed[0] } : {},
      retry: () => restoreRef.current?.status === 'UNVERIFIED' ? proveStored(restore.workflowId, restore.pointers, () => false) : Promise.resolve({ settled: false, signIn: false }) };
  }, [restore, state.workflow, sequence, sequenceRun, completed, proveStored]);
  const completeSequenceStep = useCallback((index: number, completion: StepCompletion) => {
    const { sequence, completed, workflow } = sequenceRef.current, step = sequence?.steps[index], node = step && workflow.nodes.find(item => item.nodeId === step.nodeId);
    if (!step || !node || index !== completed.length || !mayComplete(completed, sequence!.steps[index + 1])) return;
    // An executed step changed the owner's balances or Aave positions: no card shows the market read from before it.
    forgetAaveReserves();
    setSequenceRun({ workflowId: workflow.workflowId, completed: [...completed, { nodeId: step.nodeId, node: stepNodeKey(node), received: completion.received, runKey: completion.runKey,
      ...completion.kind ? { kind: completion.kind } : {}, ...completion.owner ? { owner: completion.owner } : {}, ...completion.settling ? { settling: completion.settling } : {}, allocations: fundingAllocations(step, completed) }] });
  }, []);
  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge that handed over early is read again from its own record while the page is visible, until it reconciles. One whose record no longer proves the
  // delivery is not counted on any more: the workflow goes back to it, as to any step that is not confirmed, and what ran after it stays remembered. A read that failed says nothing.
  useVisiblePoll({ due: !restore && completed.some(done => done.settling), id: state.workflow.workflowId, everyMs: SETTLEMENT_SYNC_MS, read: async stopped => {
    const { sequence, completed, workflow } = sequenceRef.current, at = completed.findIndex(done => done.settling);
    if (!sequence || at < 0) return;
    const pointers = completionPointers(completed.slice(0, at + 1));
    if (pointers.length !== at + 1) return;
    let remembered: readonly StoredCompletion[] = [];
    try { remembered = readPointers(workflow.workflowId); } catch { /* storage is optional */ }
    // Once the next step has a run of its own, a reading that only grew old takes nothing back: that run ends by itself. A delivery that was lost still does.
    const { proven, open, released, refund } = await proveCompletions(pointers, workflow, sequence, readSequenceRecord, remembered.length > pointers.length, receiptOf), shown = sequenceRef.current;
    if (stopped() || shown.workflow !== workflow || shown.completed !== completed) return;
    const seen = proven[at], known = completed[at]!;
    if (seen && seen.received === known.received) {
      if (seen.settling?.level !== known.settling!.level) setSequenceRun(run => run.workflowId === workflow.workflowId ? { ...run, completed: run.completed.map((done, index) => index === at && done.runKey === known.runKey ? seen : done) } : run);
      return;
    }
    if (!seen && open === undefined && !released && !refund) return;
    const stored = keptPointers(remembered, pointers);
    setSequenceRun({ workflowId: workflow.workflowId, completed: completed.slice(0, at) });
    settleStored(workflow.workflowId, stored, false, [], true, open, undefined, refund);
  } });
  const recordExecutedAction = useCallback((completion: StepCompletion) => {
    const { sequence, workflow } = sequenceRef.current, actions = sequenceOrder(workflow), node = actions[0];
    // A sequence records its own steps; a composition runtime executes its workflow as a whole and is never split into steps.
    if (sequence || actions.length !== 1 || !node || compositionWorkflow(workflow)) return;
    forgetAaveReserves();
    const done: CompletedStep = { nodeId: node.nodeId, node: stepNodeKey(node), received: completion.received, runKey: completion.runKey, ...completion.kind ? { kind: completion.kind } : {},
      ...completion.owner ? { owner: completion.owner } : {}, ...completion.receipt ? { receipt: completion.receipt } : {}, allocations: [] };
    setSequenceRun(run => {
      // The same executed run already heads this workflow's history: keep every later step (an undone and redone addition), only learning a
      // delivery its record proves now.
      const kept = run.workflowId === workflow.workflowId ? run.completed[0] : undefined;
      if (kept && kept.nodeId === done.nodeId && sameStepKeys(kept.node, done.node) && kept.runKey === done.runKey)
        return kept.received === done.received || done.received === null ? run : { ...run, completed: [{ ...kept, received: done.received }, ...run.completed.slice(1)] };
      return { workflowId: workflow.workflowId, completed: [done] };
    });
  }, []);
  const followSoleRun = useCallback((kind: string, runKey: string, open: boolean) => {
    const { workflow } = sequenceRef.current, { workflowId } = workflow, step = soleStep(workflow)?.steps[0], node = step && workflow.nodes.find(item => item.nodeId === step.nodeId);
    if (!node) return;
    soleRunShown.current = workflowId;
    setRestore(current => current?.workflowId === workflowId ? null : current);
    try {
      const key = SEQUENCE_RUN_STORAGE_KEY + workflowId, same = storedCompletions(JSON.parse(localStorage.getItem(key) ?? 'null'), workflowId)[0]?.runKey === runKey;
      if (open && !same) localStorage.setItem(key, JSON.stringify({ workflowId, completed: [{ nodeId: node.nodeId, node: stepNodeKey(node), kind, runKey, received: null }] }));
      else if (!open && same) localStorage.removeItem(key);
    } catch { /* storage is optional: the runtime's own pointer still names the run */ }
  }, []);
  const followSequenceStep = useCallback((index: number, kind: string, runKey: string, open: boolean) => {
    const { sequence, completed, workflow } = sequenceRef.current, step = sequence?.steps[index], node = step && workflow.nodes.find(item => item.nodeId === step.nodeId);
    if (!node || index !== completed.length) return;
    try {
      const next = followedPointers(readPointers(workflow.workflowId), completionPointers(completed), { nodeId: node.nodeId, node: stepNodeKey(node), kind, runKey, received: null }, open);
      if (next) storePointers(workflow.workflowId, next);
    } catch { /* storage is optional: the runtime's own pointer still names the run */ }
    // The runtime shows this very run now, so nothing is withheld for it any more.
    setRestore(current => current?.workflowId === workflow.workflowId && current.status === 'UNVERIFIED' && (current.pointers[index]?.runKey === runKey
      // Or it shows the run of what the step was edited into, which is the one remembered from here.
      || open && current.pointers[index] !== undefined && !sameStepNode(current.pointers[index]!.node, node)) ? null : current);
  }, []);
  const executedNodeIds = useMemo(() => sequenceRun.workflowId !== state.workflow.workflowId ? []
    : sequenceRun.completed.filter(done => state.workflow.nodes.some(node => node.nodeId === done.nodeId && sameStepNode(done.node, node))).map(done => done.nodeId),
  [sequenceRun, state.workflow]);
  const executedActions = useMemo(() => {
    if (sequenceRun.workflowId !== state.workflow.workflowId) return { executed: 0, carried: 0 };
    return { executed: executedNodeIds.length, carried: sequence ? Math.min(completed.length, sequence.steps.length) : 0 };
  }, [sequenceRun, state.workflow, sequence, completed, executedNodeIds]);
  const eligibility: Eligibility = useMemo(() => authoringIncomplete ? { eligible: false, reason: 'Configure the amount on the Canvas before simulating.' }
    : generationEligibility(state.workflow, context), [state.workflow, context, authoringIncomplete]);

  // An accepted semantic edit replaces the immutable IR object and invalidates the chain.
  useEffect(() => { dispatchChain({ type: 'REVISION_ACCEPTED', workflow: state.workflow }); }, [state.workflow]);
  const accessCheck = useCallback(() => {
    dispatchChain({ type: 'ACCESS_CHECK', workflow: workflowRef.current, wallNowMs: Date.now(), monotonicNowMs: performance.now() });
  }, []);
  // Background tabs throttle timers, so expiry is re-checked whenever the tab resumes.
  useEffect(() => {
    document.addEventListener('visibilitychange', accessCheck);
    window.addEventListener('focus', accessCheck);
    window.addEventListener('pageshow', accessCheck);
    return () => {
      document.removeEventListener('visibilitychange', accessCheck);
      window.removeEventListener('focus', accessCheck);
      window.removeEventListener('pageshow', accessCheck);
    };
  }, [accessCheck]);
  // The timer only triggers a re-check; it is never the check itself.
  useEffect(() => {
    if (!chain.record || chain.retired) return;
    const timer = setTimeout(accessCheck, Math.max(0, chain.record.expiresAtMs - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [chain.record, chain.retired, accessCheck]);

  function propose(command: Command, authoring?: { authoringId: string; authoringAmount: string }) {
    const preview = editorReducer(state, command, context);
    // BUILD-FLOFI-MAINNET-PRODUCT-001: in the public product no proposal (chat, Copilot, Canvas) may put a step on a test network. The owner is
    // told why; nothing is moved to a mainnet on their behalf.
    const introduced = preview.error ? [] : testNetworksIntroduced(state.workflow, preview.workflow);
    if (introduced.length) {
      setPending({ valid: false, command, diff: [testNetworkMessage(introduced)], review: null, ...authoring ?? {} });
      return;
    }
    const diff = describeProposal(state, preview, command, context);
    let review: ReviewResult | null = null;
    if (!preview.error) {
      try { review = lintWorkflow(preview.workflow, context); } catch { /* Invalid draft is already rejected by reducer. */ }
    }
    const target = amountCommandTarget(command, state.workflow);
    const networks = target ? history.bridgeNetworkInputs[target.id] : undefined;
    // BUILD-FLOFI-MAINNET-EXEC-002: a universal bridge command matches when it is exactly the one the card's drafts produce.
    const universalMatches = () => { try { return JSON.stringify(canvasAmountCommand(state, null, history.amountInputs, target!.id, context, history.bridgeNetworkInputs, history.cryptoSelections,
      history.recipientInputs)) === JSON.stringify(command); } catch { return false; } };
    // Review (round 2): a Router bridge command too must be exactly the one the card's drafts produce (networks AND assets AND amount), so a chat
    // proposal can never replace an asset the owner drafted on the card.
    const networkMatches = !networks || (command.type === 'SET_ROUTER_BRIDGE' || command.type === 'SET_UNIVERSAL_BRIDGE') && universalMatches();
    if (target && command.type === 'SET_CRYPTO_ACTION' && history.amountInputs[target.id] === undefined) dispatchHistory({ type: 'EDIT_CANVAS_AMOUNT', id: target.id, amount: target.amount, context });
    const amountEdit = target && (history.amountInputs[target.id] === target.amount || command.type === 'SET_CRYPTO_ACTION' && history.amountInputs[target.id] === undefined) ? { authoringId: target.id, authoringAmount: actionReviewValue(null, target.id, target.amount, networks, history.cryptoSelections[target.id], history.recipientInputs[target.id])! } : undefined;
    setPending({ valid: !preview.error && networkMatches, command, diff, review, ...(authoring ?? amountEdit) });
  }
  function applyProposal() {
    if (!pending || !pending.valid) return;
    const preview = editorReducer(state, pending.command, context);
    if (!preview.error && testNetworksIntroduced(state.workflow, preview.workflow).length) return;
    dispatchHistory({ type: 'COMMAND', command: pending.command, context,
      ...(pending.authoringId ? { authoringId: pending.authoringId, authoringAmount: pending.authoringAmount! } : {}) });
    const command = pending.command;
    setStagedPosition(current => preview.error ? null : stagedPositionOf(command, preview.workflow, (current?.serial ?? 0) + 1));
    setPending(null);
  }
  const commitCommand = useCallback((command: Command): ChatCommit => {
    const current = editorRef.current;
    const preview = editorReducer(current, command, context);
    if (preview.error) return { ok: false, error: preview.error };
    // A position-management command may leave the workflow as it is (the position's node already describes it): its staged choice is the change.
    const staging = command.type === 'MANAGE_SOLANA_POSITION' || command.type === 'MANAGE_LIQUIDITY_POSITION';
    if (preview.workflow === current.workflow && !staging) return { ok: false, error: 'NO_CHANGE' };
    const introduced = testNetworksIntroduced(current.workflow, preview.workflow);
    if (introduced.length) return { ok: false, error: testNetworkMessage(introduced) };
    dispatchHistory({ type: 'COMMAND', command, context });
    setPending(null);
    setStagedPosition(staged => stagedPositionOf(command, preview.workflow, (staged?.serial ?? 0) + 1));
    if (staging) offerAgain(preview.workflow.workflowId);
    return { ok: true, before: current.workflow, expected: preview.workflow };
  }, [context, setStagedPosition, offerAgain]);
  const commitChatCommand = useCallback((command: Command): ChatCommit => command.source !== 'CHAT' ? { ok: false, error: 'CHAT_COMMAND_REQUIRED' }
    // P04: a drafted step is added in the draft's order; the earlier card's amount comes first (on the Canvas or here).
    : chatStepOutOfOrder(historyRef.current, command) ? { ok: false, error: CHAT_DRAFT_ORDER } : commitCommand(command), [commitCommand]);
  const draftChatSteps = useCallback((command: Command | null, setups: readonly CanvasSetupDraft[]): ChatCommit => {
    const current = editorRef.current;
    if (!setups.length || setups.length > CANVAS_SETUP_DRAFT_LIMIT) return { ok: false, error: 'NO_CHANGE' };
    // One card is set up at a time (WS02): the Batch Payment card being set up is finished or discarded first.
    if (batchRef.current.setup) return { ok: false, error: 'Configure this action before adding another.' };
    let expected = current.workflow;
    if (command) {
      if (command.source !== 'CHAT') return { ok: false, error: 'CHAT_COMMAND_REQUIRED' };
      const preview = editorReducer(current, command, context);
      if (preview.error) return { ok: false, error: preview.error };
      if (preview.workflow === current.workflow) return { ok: false, error: 'NO_CHANGE' };
      const introduced = testNetworksIntroduced(current.workflow, preview.workflow);
      if (introduced.length) return { ok: false, error: testNetworkMessage(introduced) };
      expected = preview.workflow;
    }
    dispatchHistory({ type: 'CHAT_DRAFT', ...(command ? { command } : {}), setups, context });
    setPending(null);
    setStagedPosition(() => null);
    return { ok: true, before: current.workflow, expected };
  }, [context, setStagedPosition]);
  const startChatWorkflow = useCallback((base: Workflow, command: Command | null, setups: readonly CanvasSetupDraft[] = []): ChatCommit => {
    if (!isPristineDraft(base) || !command && !setups.length || setups.length > CANVAS_SETUP_DRAFT_LIMIT) return { ok: false, error: 'NO_CHANGE' };
    if (command && command.source !== 'CHAT') return { ok: false, error: 'CHAT_COMMAND_REQUIRED' };
    // A command read against the previous workflow is authored on the empty one: it names none of its steps (`addsOperation`).
    const first = command ? { ...command, baseRevision: base.revision } as Command : null;
    const preview = first ? editorReducer({ workflow: base, error: null }, first, context) : null;
    if (preview?.error) return { ok: false, error: preview.error };
    if (preview && preview.workflow === base) return { ok: false, error: 'NO_CHANGE' };
    const introduced = preview ? testNetworksIntroduced(base, preview.workflow) : [];
    if (introduced.length) return { ok: false, error: testNetworkMessage(introduced) };
    setRestorationEpoch(n => n + 1); setNewWorkflow(true); setPending(null); clearBatchDrafts();
    dispatchHistory({ type: 'NEW_WORKFLOW', workflowId: base.workflowId, first: { base, ...first ? { command: first } : {}, setups, context } });
    setStagedPosition(staged => first && preview ? stagedPositionOf(first, preview.workflow, (staged?.serial ?? 0) + 1) : null);
    return { ok: true, before: base, expected: preview?.workflow ?? base };
  }, [context, setStagedPosition]);
  const stageLiquidityPosition = useCallback((choice: LiquidityPositionChoice, pool: LiquidityPositionPoolInput): ChatCommit => {
    if (!liquidityPositionChoiceValid(choice)) return { ok: false, error: 'LIQUIDITY_POSITION_CHOICE_INVALID' };
    return commitCommand({ type: 'MANAGE_LIQUIDITY_POSITION', choice, pool, source: 'CANVAS', baseRevision: editorRef.current.workflow.revision });
  }, [commitCommand]);
  const stageLendingPosition = useCallback((choice: SolanaLendingInput): ChatCommit => {
    let input: ReturnType<typeof lendingPositionCommandInput>;
    try { input = lendingPositionCommandInput(choice); }
    catch (cause) { return { ok: false, error: cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'SOLANA_LENDING_POSITION_CHOICE_INVALID' }; }
    return commitCommand({ type: 'ADD_CRYPTO_ACTION', input, source: 'CANVAS', baseRevision: editorRef.current.workflow.revision });
  }, [commitCommand]);
  const clearStagedPosition = useCallback(() => setStagedPosition(null), [setStagedPosition]);
  const undoChatCommit = useCallback((commit: { readonly before: Workflow; readonly expected: Workflow }) => {
    const latest = historyRef.current, previous = latest.past.at(-1);
    if (latest.editor.workflow !== commit.expected || previous?.workflow !== commit.before) return false;
    dispatchHistory({ type: 'UNDO' });
    return true;
  }, []);
  // F4 (WS02 review): ONE card is set up at a time. While the Batch Payment card is being set up, starting another card (or the Batch Payment card while
  // another card is being set up) starts nothing and answers the card already being set up, which the Canvas selects with its "Configure this
  // action before adding another." feedback.
  function startActionSetup(action: CanvasActionSetup['action'], position: { x: number; y: number }, beneficiary?: string, environment?: WalletEnvironment, inheritedAmount?: string, inheritedFrom?: string,
    selection?: CryptoSelection) {
    if (history.actionSetup) return history.actionSetup.id;
    if (batchRef.current.setup) return batchRef.current.setup.id;
    dispatchHistory({ type: 'START_ACTION_SETUP', action, position, ...(beneficiary ? { beneficiary } : {}), ...(environment ? { environment } : {}), ...(inheritedAmount ? { inheritedAmount, ...(inheritedFrom ? { inheritedFrom } : {}) } : {}),
      ...(selection ? { selection } : {}) });
    return `action-setup-${history.setupSerial + 1}`;
  }
  function startStocksSetup(position: { x: number; y: number }) {
    if (history.actionSetup) return history.actionSetup.id;
    if (batchRef.current.setup) return batchRef.current.setup.id;
    dispatchHistory({ type: 'START_STOCKS_SETUP', position });
    return `action-setup-${history.setupSerial + 1}`;
  }
  function editCanvasAmount(id: string, amount: string) {
    dispatchHistory({ type: 'EDIT_CANVAS_AMOUNT', id, amount, context });
    setPending(current => current?.authoringId === id ? null : current);
  }
  function editPoolSetup(id: string, input: UniswapLiquidityInput, fee?: number) {
    dispatchHistory({ type: 'EDIT_POOL_SETUP', id, input, ...(fee === undefined ? {} : { fee }) });
    setPending(current => current?.authoringId === id ? null : current);
  }
  function editSwapSetupDirection(id: string, direction: Direction) {
    dispatchHistory({ type: 'EDIT_SWAP_SETUP_DIRECTION', id, direction });
    setPending(current => current?.authoringId === id ? null : current);
  }
  function editCryptoSelection(id: string, selection: CryptoSelection, beneficiary?: string, automatic = false) {
    dispatchHistory({ type: 'EDIT_CRYPTO_SELECTION', id, selection, context, automatic, ...(beneficiary ? { beneficiary } : {}) });
    setPending(current => current?.authoringId === id || (current && 'nodeId' in current.command && current.command.nodeId === id) ? null : current);
  }
  function editBridgeNetworks(id: string, patch: Partial<CanvasBridgeNetworks>) {
    dispatchHistory({ type: 'EDIT_BRIDGE_NETWORKS', id, patch, context });
    // Review (round 2): any pending bridge proposal for this card is retired by its new networks (a chat SET_UNIVERSAL_BRIDGE / SET_BRIDGE too).
    setPending(current => current?.authoringId === id || (current && ['SET_ROUTER_BRIDGE', 'SET_UNIVERSAL_BRIDGE', 'SET_BRIDGE'].includes(current.command.type)
      && 'nodeId' in current.command && current.command.nodeId === id) ? null : current);
  }
  function cancelCanvasAmount(id: string) { dispatchHistory({ type: 'CANCEL_CANVAS_AMOUNT', id }); setPending(current => current?.authoringId === id ? null : current); }
  function editCanvasRecipient(id: string, recipient: string) {
    dispatchHistory({ type: 'EDIT_CANVAS_RECIPIENT', id, recipient, context });
    setPending(current => current?.authoringId === id ? null : current);
  }
  function reviewCryptoPool(id: string, input: CryptoActionInput) {
    try {
      createCryptoActionNode('node-preview', input);
      const setup = history.actionSetup?.id === id && history.actionSetup.action === 'pool' ? { ...history.actionSetup, input: {
        network: 'Base Sepolia' as const, maxUsdc: input.amount, maxWeth: input.secondAmount ?? '0', rangeUnit: input.rangeUnit ?? 'TICK', lower: input.lower!, upper: input.upper!, slippage: input.slippage,
      }, ...(input.fee === undefined ? {} : { fee: input.fee }) } : null;
      if (setup) dispatchHistory({ type: 'EDIT_POOL_SETUP', id, input: setup.input, ...(input.fee === undefined ? {} : { fee: input.fee }) });
      const command: Command = setup ? canvasAmountCommand(state, setup, history.amountInputs, id, context, history.bridgeNetworkInputs, history.cryptoSelections) : { type: 'SET_CRYPTO_ACTION', nodeId: id, input, source: 'CANVAS', baseRevision: state.workflow.revision };
      const amount = actionReviewValue(setup, id, input.amount, undefined, history.cryptoSelections[id]);
      propose(command, { authoringId: id, authoringAmount: amount! });
      return null;
    } catch (cause) { return canvasAmountMessage(cause, input.selection.network); }
  }
  function removeActionSetup(id?: string) {
    // P04: a drafted card still waiting its turn is discarded on its own; the card being set up stays.
    if (id !== undefined && id !== history.actionSetup?.id) { dispatchHistory({ type: 'REMOVE_ACTION_SETUP', id }); return; }
    dispatchHistory({ type: 'REMOVE_ACTION_SETUP' }); setPending(current => current?.authoringId === history.actionSetup?.id ? null : current); }
  function reviewCanvasAmount(id: string, poolInput?: UniswapLiquidityInput) {
    try {
      const setup = poolInput && history.actionSetup?.id === id && history.actionSetup.action === 'pool'
        ? { ...history.actionSetup, input: poolInput } : history.actionSetup;
      const command = canvasAmountCommand(state, setup, history.amountInputs, id, context, history.bridgeNetworkInputs, history.cryptoSelections, history.recipientInputs);
      if (poolInput && setup?.action === 'pool') dispatchHistory({ type: 'EDIT_POOL_SETUP', id, input: poolInput });
      const amount = actionReviewValue(setup, id, history.amountInputs[id], history.bridgeNetworkInputs[id], history.cryptoSelections[id], history.recipientInputs[id])!;
      propose(command, { authoringId: id, authoringAmount: amount });
      return null;
    } catch (cause) { return canvasAmountMessage(cause, (history.cryptoSelections[id] ?? history.actionSetup?.cryptoSelection)?.network); }
  }
  function commitCanvasAmount(id: string, options: { readonly pause?: boolean; readonly poolInput?: UniswapLiquidityInput } = {}) {
    // P0 workflow execution: the owner's own edit of a card — amount, reserve/network pick, a Send's recipient — applies directly. Only an EXTERNAL
    // proposal already waiting for this card (the chat's, which has no authoring card) keeps its own Review/Apply.
    const authored = state.workflow.nodes.find(node => node.nodeId === id);
    if (authored && DIRECT_EDIT_ACTIONS.includes(authored.actionType) && amountEditNeedsReview(authored.actionType, {
      proposalPending: Boolean(pending && !pending.authoringId && singleAmountProposalTarget(state.workflow, pending.command) === id) })) return reviewCanvasAmount(id);
    try {
      const shown = options.poolInput && history.actionSetup?.id === id && history.actionSetup.action === 'pool' ? options.poolInput : null;
      const setup = shown && history.actionSetup?.action === 'pool' ? { ...history.actionSetup, input: shown } : history.actionSetup;
      const command = canvasAmountCommand(state, setup, history.amountInputs, id, context, history.bridgeNetworkInputs, history.cryptoSelections, history.recipientInputs);
      const amount = actionReviewValue(setup, id, history.amountInputs[id], history.bridgeNetworkInputs[id], history.cryptoSelections[id], history.recipientInputs[id]);
      if (amount === undefined) return null;
      if (shown) dispatchHistory({ type: 'EDIT_POOL_SETUP', id, input: shown });
      // BUILD-FLOFI-MAINNET-EXEC-002: re-pointing a Router bridge card to another pair (it becomes a universal bridge) is the owner's own card edit
      // and applies directly, like every other card edit (nothing is simulated, signed or sent). It used to wait for a proposal tagged with this
      // card, which no control on screen could apply, so the card stayed a draft.
      // The history guard re-checks that the draft is still exactly this one, so a repeated commit of the same draft is a no-op.
      dispatchHistory({ type: 'COMMAND', command, context, authoringId: id, authoringAmount: amount, ...(setup?.id === id ? {} : { typed: { id, pause: Boolean(options.pause), at: Date.now() } }) });
      setPending(current => current?.authoringId === id ? null : current);
      return null;
    } catch (cause) { return canvasAmountMessage(cause, (history.cryptoSelections[id] ?? history.actionSetup?.cryptoSelection)?.network); }
  }
  function commitPoolEdit(id: string, command: Command) {
    const preview = editorReducer(state, command, context);
    if (preview.error) return canvasAmountMessage(new Error(preview.error), history.cryptoSelections[id]?.network);
    const introduced = testNetworksIntroduced(state.workflow, preview.workflow);
    if (introduced.length) return testNetworkMessage(introduced);
    // A pair picked on the card drafted the saved first amount beside it: the edit's own typed amount is that draft now, or the history guard (which
    // applies only what is drafted) would refuse the edit in silence.
    const drafted = history.amountInputs[id], target = amountCommandTarget(command, state.workflow, id), value = drafted !== undefined && target?.id === id ? target.amount : drafted;
    if (value !== undefined && value !== drafted) dispatchHistory({ type: 'EDIT_CANVAS_AMOUNT', id, amount: value, context });
    const amount = actionReviewValue(null, id, value, undefined, history.cryptoSelections[id]);
    dispatchHistory({ type: 'COMMAND', command, context, ...(typingRef.current ? { typed: typingRef.current } : {}), ...(amount === undefined ? {} : { authoringId: id, authoringAmount: amount }) });
    setPending(current => current && (current.authoringId === id || 'nodeId' in current.command && current.command.nodeId === id) ? null : current);
    return null;
  }
  // WS02: the Batch Payment card's drafts (see the Store type). A new card is placed where the Canvas put it (or where it was dragged).
  const batchSerial = useRef(0);
  const startBatchSetup = useCallback((position: { x: number; y: number }) => {
    if (batchRef.current.setup) return batchRef.current.setup.id;
    // F4: never beside another card being set up (see `startActionSetup`).
    if (historyRef.current.actionSetup) return historyRef.current.actionSetup.id;
    const id = `batch-payment-setup-${++batchSerial.current}`;
    setBatchSetupRaw({ id, position, workflowId: editorRef.current.workflow.workflowId, edited: false });
    setBatchEntries(current => ({ ...current, [id]: { draft: defaultBatchPaymentDraft(), base: null } }));
    return id;
  }, []);
  const editBatchDraft = useCallback((id: string, change: (draft: BatchPaymentInput) => BatchPaymentInput) => {
    const setup = batchRef.current.setup, workflow = editorRef.current.workflow;
    const saved = setup?.id === id ? null : savedBatchPayment(workflow.nodes.find(node => node.nodeId === id) as SemanticWorkflow['nodes'][number] | undefined);
    if (setup?.id !== id && !saved) return;
    if (setup?.id === id && !setup.edited) setBatchSetupRaw(current => current?.id === id ? { ...current, edited: true } : current);
    setBatchEntries(current => {
      const held = current[id] && batchDraftHolds(id, current[id]!, setup, workflow) ? current[id]! : null;
      const base = held ? saved ? batchDraftWithSavedAsset(held.draft, saved.input) : held.draft : saved ? saved.input : defaultBatchPaymentDraft();
      const draft = change(base);
      // An edit back to exactly the saved step is no draft at all (nothing left to apply).
      if (saved && sameBatchInput(draft, saved.input)) { const next = { ...current }; delete next[id]; return next; }
      return { ...current, [id]: { draft, base: saved ? saved.key : null } };
    });
  }, []);
  const discardBatchDraft = useCallback((id: string) => {
    setBatchEntries(current => { if (!(id in current)) return current; const next = { ...current }; delete next[id]; return next; });
    setBatchSetupRaw(current => current?.id === id ? null : current);
  }, []);
  const applyBatchDraft = useCallback((id: string, pause = false): string | null => {
    const setup = batchRef.current.setup, current = editorRef.current, entry = batchRef.current.entries[id];
    const saved = setup?.id === id ? null : savedBatchPayment(current.workflow.nodes.find(node => node.nodeId === id) as SemanticWorkflow['nodes'][number] | undefined);
    if (setup?.id !== id && !saved) return 'This edit is no longer pending.';
    const held = entry && batchDraftHolds(id, entry, setup, current.workflow) ? saved ? batchDraftWithSavedAsset(entry.draft, saved.input) : entry.draft : null;
    if (saved && !held) return null;
    const input = normalizeBatchPaymentDraft(held ?? defaultBatchPaymentDraft());
    const check = checkBatchPaymentDraft(input);
    if (!check.valid) return check.problem;
    const command = (saved ? { type: 'SET_BATCH_PAYMENT', nodeId: id, input, source: 'CANVAS', baseRevision: current.workflow.revision }
      : { type: 'ADD_BATCH_PAYMENT', input, source: 'CANVAS', baseRevision: current.workflow.revision }) as Command;
    const preview = editorReducer(current, command, context);
    if (preview.error) return 'Check the recipients and amounts.';
    const introduced = testNetworksIntroduced(current.workflow, preview.workflow);
    if (introduced.length) return testNetworkMessage(introduced);
    if (saved) dispatchHistory({ type: 'COMMAND', command, context, typed: { id, pause, at: Date.now() } });
    else dispatchHistory({ type: 'COMMAND', command, position: historyRef.current.layout[id] ?? setup!.position, context });
    discardBatchDraft(id);
    return null;
  }, [context, discardBatchDraft]);
  const generateArtifacts = useCallback(() => {
    const workflow = workflowRef.current;
    if (incompleteRef.current || chainRef.current.pending || !generationEligibility(workflow, context).eligible) return;
    generationRef.current += 1;
    const generation = generationRef.current;
    const nowMs = Date.now(), monotonicStartMs = performance.now();
    dispatchChain({ type: 'GENERATE_STARTED', workflow, generation });
    generateMockedChain(workflow, context, { nowMs, generation }).then(({ chain: artifacts, review }) => {
      dispatchChain({ type: 'GENERATE_SUCCEEDED', currentWorkflow: workflowRef.current, record: {
        chain: artifacts, review, sourceWorkflow: workflow, generation,
        observedAtMs: nowMs, expiresAtMs: Date.parse(review.expiresAt), monotonicStartMs,
      } });
    }, (cause: unknown) => {
      dispatchChain({ type: 'GENERATE_FAILED', generation, code: cause instanceof Error ? cause.message : 'GENERATION_FAILED' });
    });
  }, [context]);
  const refreshArtifacts = useCallback(() => {
    // Refresh is a use of the chain: it is refused unless the guard passes now.
    if (!checkChainAccess(chainRef.current, workflowRef.current, Date.now(), performance.now()).ok) { accessCheck(); return; }
    generateArtifacts();
  }, [accessCheck, generateArtifacts]);
  const viewportMemory = useRef<{ id: string; stacked?: CanvasViewport; standard?: CanvasViewport } | null>(null);
  const canvasId = state.workflow.workflowId;
  const readCanvasViewport = useCallback((width: number, height: number, stacked = false) => {
    const saved = viewportMemory.current;
    const center = saved?.id === canvasId ? saved[stacked ? 'stacked' : 'standard'] : undefined;
    return center && viewportAtCenter(center, width, height);
  }, [canvasId]);
  const rememberCanvasViewport = useCallback((view: CanvasViewport, width: number, height: number, stacked = false) => {
    if (!width || !height) return;
    const previous = viewportMemory.current;
    viewportMemory.current = { ...previous?.id === canvasId ? previous : { id: canvasId }, [stacked ? 'stacked' : 'standard']: viewportCenter(view, width, height) };
  }, [canvasId]);
  const forgetCanvasViewport = useCallback((stacked = false) => {
    const saved = viewportMemory.current;
    if (saved?.id === canvasId) delete saved[stacked ? 'stacked' : 'standard'];
  }, [canvasId]);
  const liveFields = useMemo(() => ({ hold: holdField, typed, revision: state.workflow }), [holdField, typed, state.workflow]);
  readyDraftRef.current = () => {
    if (!readyDraft) return false;
    if (readyDraft.kind === 'cards') {
      const ids = readyDraft.edits.map(edit => edit.id);
      for (const { id, amount, command } of readyDraft.edits) dispatchHistory({ type: 'COMMAND', command, context, authoringId: id, authoringAmount: amount });
      setPending(current => current?.authoringId && ids.includes(current.authoringId) ? null : current);
      return true;
    }
    if (readyDraft.kind !== 'field') return (readyDraft.kind === 'batch' ? applyBatchDraft(readyDraft.id) : commitCanvasAmount(readyDraft.id)) === null;
    if (heldCommits.current.get(readyDraft.id)?.commit(false) !== true) return false;
    holdField(readyDraft.id, null); // applied: the next render already has nothing drafted
    return true;
  };
  return <Context.Provider value={{ restorationEpoch, browserCanvasId, state, dispatch, context, restoreLendingCanvas, restoreSolanaCompositionCanvas, restoreLiquidityCanvas, adoptDraftIdentity: workflowId => { returnToEmptyCanvas(workflowId); dispatchHistory({ type: 'ADOPT_DRAFT_IDENTITY', workflowId }); }, restoreWorkflow: (workflow, again = false) => { if (again) offerAgain(workflow.workflowId); setRestorationEpoch(n => n + 1); setPending(null); setStagedPosition(null); clearBatchDrafts(); dispatchHistory({ type: 'RESTORE_WORKFLOW', workflow }); },
    canvasRestoring: pendingRestorations > 0, trackCanvasRestoration,
    createNewWorkflow: () => { leaveEmptyCanvas(state.workflow); setRestorationEpoch(n => n + 1); setNewWorkflow(true); setPending(null); setStagedPosition(null); clearBatchDrafts(); dispatchHistory({ type: 'NEW_WORKFLOW', workflowId: `workflow-${crypto.randomUUID()}` }); }, newWorkflow, canvasLayout: history.layout, canUndo: history.past.length > 0,
    actionSetup: history.actionSetup, amountInputs: history.amountInputs, authoringIncomplete,
    draftReady: readyDraft !== null, draftIssue, applyReadyDraft,
    bridgeNetworkInputs: history.bridgeNetworkInputs, editBridgeNetworks, cryptoSelections: history.cryptoSelections, editCryptoSelection, reviewCryptoPool,
    startActionSetup, startStocksSetup, editCanvasAmount, editPoolSetup, editSwapSetupDirection, cancelCanvasAmount, reviewCanvasAmount, commitCanvasAmount, commitPoolEdit, removeActionSetup,
    batchSetup, batchDrafts, startBatchSetup, editBatchDraft, discardBatchDraft, applyBatchDraft,
    recipientInputs: history.recipientInputs, editCanvasRecipient,
    canRedo: history.future.length > 0, undo, redo, moveCanvasNodes, addCanvasCommand, duplicateCanvasNodes, readCanvasViewport, rememberCanvasViewport, forgetCanvasViewport,
    pending, propose, applyProposal, dismissProposal: () => setPending(null), commitChatCommand, draftChatSteps, startChatWorkflow, queuedSetups: history.queuedSetups ?? NO_QUEUED_SETUPS, undoChatCommit, stagedPosition, clearStagedPosition, stageLiquidityPosition, stageLendingPosition, ...reviewState, runtimeWorkflow, selectBridgeRuntime, sequence: sequenceView, sequenceRestore, completeSequenceStep, recordExecutedAction, followSoleRun, followSequenceStep, executedActions, executedNodeIds,
    chain, eligibility, generateArtifacts, refreshArtifacts, accessCheck }}>
    <LiveFieldsContext.Provider value={liveFields}><BaseObservationProvider>{children}</BaseObservationProvider></LiveFieldsContext.Provider>
  </Context.Provider>;
}

type Observations = { observations: ObservationState; readQuote(nodeId: string): void; accessCheck(): void };
const ObservationContext = createContext<Observations | null>(null);

/**
 * Read-only Base observations live in their own context. They are never part
 * of the workflow state, never feed an edit and never reach authorization.
 */
function BaseObservationProvider({ children }: { children: ReactNode }) {
  const { state, context, authoringIncomplete } = useWorkflow();
  const incompleteRef = useRef(authoringIncomplete); incompleteRef.current = authoringIncomplete;
  const [observations, dispatchObservation] = useReducer(observationReducer, undefined, initialObservationState);
  const workflowRef = useRef(state.workflow);
  const observationsRef = useRef(observations);
  const tokenRef = useRef(0);
  workflowRef.current = state.workflow;
  observationsRef.current = observations;
  useEffect(() => { dispatchObservation({ type: 'REVISION_ACCEPTED', workflow: state.workflow }); }, [state.workflow]);
  const accessCheck = useCallback(() => {
    dispatchObservation({ type: 'ACCESS_CHECK', workflow: workflowRef.current, wallNowMs: Date.now(), monotonicNowMs: performance.now() });
  }, []);
  useEffect(() => {
    document.addEventListener('visibilitychange', accessCheck);
    window.addEventListener('focus', accessCheck);
    window.addEventListener('pageshow', accessCheck);
    return () => {
      document.removeEventListener('visibilitychange', accessCheck);
      window.removeEventListener('focus', accessCheck);
      window.removeEventListener('pageshow', accessCheck);
    };
  }, [accessCheck]);
  // The timer only triggers a re-check at the earliest expiry; it is never the check itself.
  useEffect(() => {
    const expiries = Object.values(observations).flatMap(entry => entry.status === 'CURRENT' ? [entry.record.expiresAtMs] : []);
    if (expiries.length === 0) return;
    const timer = setTimeout(accessCheck, Math.max(0, Math.min(...expiries) - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [observations, accessCheck]);
  const readQuote = useCallback((nodeId: string) => {
    if (incompleteRef.current) return;
    if (observationsRef.current[nodeId]?.status === 'READING') return;
    const workflow = workflowRef.current;
    tokenRef.current += 1;
    const token = tokenRef.current;
    dispatchObservation({ type: 'READ_STARTED', nodeId, token, workflow });
    readBaseQuote({ workflow, nodeId }).then(async (result) => {
      if (!result.ok) {
        dispatchObservation({ type: 'READ_FAILED', nodeId, token, code: result.code, message: result.message });
        return;
      }
      try {
        const record = await receiveObservation(result, { nodeId, sourceWorkflow: workflow, currentWorkflow: workflowRef.current,
          wallNowMs: Date.now(), monotonicNowMs: performance.now() }, context);
        dispatchObservation({ type: 'READ_SUCCEEDED', nodeId, token, record, currentWorkflow: workflowRef.current });
        accessCheck();
      } catch (cause) {
        const code = cause instanceof BaseObservationError ? cause.code : 'INTERNAL_ERROR';
        dispatchObservation({ type: 'READ_FAILED', nodeId, token, code, message: browserFailureMessage(code) });
      }
    }, () => {
      dispatchObservation({ type: 'READ_FAILED', nodeId, token, code: 'INTERNAL_ERROR', message: browserFailureMessage('INTERNAL_ERROR') });
    });
  }, [context, accessCheck]);
  return <ObservationContext.Provider value={{ observations, readQuote, accessCheck }}>{children}</ObservationContext.Provider>;
}
export function useBaseObservations() {
  const value = useContext(ObservationContext);
  if (!value) throw new Error('BaseObservationProvider is required');
  return value;
}
export function useWorkflow() {
  const value = useContext(Context);
  if (!value) throw new Error('WorkflowProvider is required');
  return value;
}

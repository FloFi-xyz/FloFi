// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { visibleReceipt } from '../domain/step-receipt';
import type { CompletedStep } from '../domain/workflow-sequence';
import { projectLiveExecutionResult, type ReceiptValue } from '../domain/execution-receipt';
import { BitcoinChatCard } from './dashboard/bitcoin-chat-card';
import { bitcoinPaymentsOf, bitcoinSendRequest } from '../domain/bitcoin-transfer-authoring';
import { BitcoinBridgeChatCard } from './dashboard/bitcoin-bridge-chat-card';
import { bitcoinOriginBridgeDetails, bitcoinOriginLockedRequest } from '../domain/bitcoin-bridge-authoring';
import { currentSelectedWallet, selectorWalletOwner, subscribeSelectedWallet } from '../wallet/wallet-hint';
import { claimPendingChatMessage, useTransferMessages } from '../state/transfer-message-draft';
import { transferMessageKey, transferMessageOf } from '../domain/transfer-message';
import { platformFeeCharged, reviewedPlatformFee } from '../domain/platform-fee-review';
import { simulationUnavailableReason } from '../domain/simulation-unavailable';
import { refreshBridgeAfterApproval } from '../domain/bridge-review-recovery';
import { uniswapPositionRefreshInPlace, uniswapRefreshInPlace } from '../domain/uniswap-liquidity-continuation';
import { positionPreparationRefusal } from '../domain/liquidity-position-summary';
import { isSolanaPositionProtocol, orcaPositionRequestOf, orcaPositionRequestOfMarker, workflowPositionManagement, type LiquidityPositionChoice } from '../domain/liquidity-positions';
import type { LiquidityPositionPoolInput } from '../domain/commands';
import { lendingPositionPreparationRefusal } from '../domain/solana-lending-positions';
import { solanaLendingProtocolOfWorkflow, type SolanaLendingInput } from '../domain/solana-lending-authoring';
import { selectOwnerRuntime, type OwnerRuntimeSignals } from '../domain/runtime-selection';
import { compositionWorkflow, deliveredByRun, DELIVERY_READABLE, deliveredByRecord, localExecutionHolds, mayComplete, SEQUENCE_RUNTIMES, SINGLE_CARD_RUNTIMES, singleCardFallsBack, sequenceOrder, stepAssets,
  stepRuntimeWorkflow, type SequenceStep } from '../domain/workflow-sequence';
import { universalBridgeDetails } from '../domain/universal-bridge-authoring';
import { routerDetails } from '../domain/router-authoring';
import { openRecord, ownerByRecord, payerByRecord, REFUND_NOTICE, requestedRecord, settlingHandover } from '../domain/sequence-restore';
import { shortAddress } from '../accounts/account-model';
import { presentSequence, sequenceFundingMessage, sequenceUnservedMessage, sequenceUnsupportedMessage } from '../domain/sequence-presentation';
import { composerActions, composerSummary, nextStepRoutes, stepRoute, type StepRoutes } from '../domain/composer-presentation';
import { actionReviewValue, setupSummary } from '../domain/canvas-action-setup';
import { depositRecipient, useDepositAccountIssue, waitingDeposits, WAITING_ACCOUNT_TEXT } from '../state/kamino-deposit-account';
import { readSolanaLendingPositionsAction } from '../app/solana-lending-action';
import { attentionChain, shellChainLabel } from '../domain/product-shell';
import type { PendingEdit } from '../state/flofi-conversation';
import { BASE_MAINNET } from '@defi-workflow-engine/action-registry';
import { translate, useLocale } from '../i18n/locale';
import { destinationHoldsPreparation, destinationIssueMessage, DESTINATION_ISSUE, destinationWalletPhrase, type DestinationSurface } from '../domain/destination-wallet';
import { retryAccountWallets } from '../state/destination-wallets';

import { WithdrawPanel } from './withdraw-panel';
import { RobinhoodTransferPanel } from './robinhood-transfer-panel';
import { SolanaTransferPanel } from './solana-transfer-panel';
import { useSolanaTransfer } from '../state/solana-transfer-store';
import { SolanaLendingPanel } from './solana-lending-panel';
import { useSolanaLending } from '../state/solana-lending-store';
import { useJupiterPerps } from '../state/jupiter-perps-store';
import { useRobinhoodTransfer } from '../state/robinhood-transfer-store';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { ToolboxMode } from '../domain/canvas-layout';
import { CowPanel } from './cow-panel';
import { useCow } from '../state/cow-store';
import { ModeBProvider, useModeB } from '../state/mode-b-store';
import { CompositionProvider, useComposition } from '../state/composition-store';
import { CompositionPanel } from './composition-panel';
import { useModeA } from '../state/mode-a-store';
import { FlightBoarding, useFlightDraft } from '../flight/app-boarding';
import { useWorkflow, type StagedPosition } from '../state/workflow-store';
import { useLiquidity } from '../state/liquidity-store';
import { LiquidityPanel } from './liquidity-panel';
import { BridgePanel } from './bridge-panel';
import { BridgeSwapPanel } from './bridge-swap-panel';
import { CrossChainLiquidityPanel } from './cross-chain-liquidity-panel';
import { AcrossPanel } from './across-panel';
import { useAcross } from '../state/across-store';
import { useBridgeSwap } from '../state/bridge-swap-store';
import { useBridge } from '../state/bridge-store';
import { EngineeringAuthoring } from '../test-utils/engineering-authoring';
import { ReviewPanel } from './review-panel';
import { ReviewWorkspace, ReviewTechnicalDetails } from './review-workspace';
import { SimulatePanel } from './simulate-panel';
import { ObservationPanel } from './observation-panel';
import { ForkSimulationPanel } from './fork-simulation-panel';
import { useExecutionControls } from '../state/execution-controls';
import { CanvasLifecycleAction, keepField } from './canvas-lifecycle-action';
import { ActionSettingsPopover } from './artifact-inspector';
import { CopilotPanel } from './copilot-panel';
import { useFlofiConversation, type FlofiConversation } from '../state/flofi-conversation';
import { useCopilotAccount } from '../state/copilot-account';
import { copyIdFor, planOfPosition } from '../state/derived-amounts';
import type { AccountShell } from '../state/copilot-account-actions';
import { MobileBuildNavigation, useMobilePane } from './mobile-build-navigation';
import { ExecutionPanel } from './execution-panel';
import { ModeBPanel } from './mode-b-panel';
import { ExecuteWorkspace, executeActionPlacement } from './execute-workspace';
import { EditorRunAction } from './editor-run-action';
import { FundingRunAction } from './funding-run-action';
import { EditorWorkflowRunCardAction, EditorWorkflowRunPanel, EditorWorkflowRunPrimaryAction, runCardAction, EditorWorkflowSimulateAction, batchPaymentRunBlocked, executedRunOwner, solanaBatchWorkflow, useEditorWorkflowRun, wholeReviewStatus } from './editor-workflow-run';
// Client-safe (FE-BATCH-02/03): never `editor/workflow-strategy`, which reaches server-only modules (`app-shell-client-safety.test.tsx`).
import { WorkflowButton, stepButtonLook, UnlessCanvasHosts, type CanvasStepAction } from './canvas-step-action';
import { canvasRunOrder, loneCardRunVerdict } from '../domain/batch-run-record';
import { batchPaymentDraftTotal } from '../domain/batch-payment-authoring';
import { EditorChromeProvider, EditorStageHead, type EditorChrome } from './editor-chrome';
import { GroupedSimulationPanel } from './simulation-context-panel';
import { OperationSummary, stepRecipient } from './operation-summary';
import type { FooterStatus } from '../domain/approved-ux';
import type { CanvasAction } from '../domain/canvas-lifecycle';
import { ownerBoundSwapReview, swapProfile } from '../domain/public-testnet-swap';
import { projectCanvasAction, renewsAfterApproval } from '../domain/canvas-lifecycle';
import { editorRunReadiness, FUNDING_RUNS_WHOLE } from '../domain/editor-run';
import { deliveryShare, exactAmount } from '../domain/node-declaration';
import { revalidatePortfolio } from '../appv2/portfolio-store';
import { useExecutionLifecycle } from '../state/execution-lifecycle';
import type { ExecutionLifecycle } from '../domain/execution-lifecycle';
import { useExecutionStart } from '../state/execution-start';
import { restoredLocalExecutionKind } from '../domain/execution-recovery';
import { currentExecution, isFinalExecutionResult, unfinishedRunHolds, workflowStanding } from '../domain/execution-result';
import { executionProcessing, whileBridgeSettles } from '../domain/execution-lifecycle';
import { executionContinuation } from '../domain/conversation-lifecycle';
import { runReconciled, workflowProgressView } from '../domain/workflow-progress';
import { shellCanvasExecution } from '../domain/canvas-execution';
import type { SequenceContinuation } from './workflow-progress-panel';
import { ReviewAuthorizationDetails } from './review-workspace';
import { workflowBoundAuthorization } from '../domain/review-presentation';
import { useReviewAuthorization } from '../state/review-authorization';
import { useWalletConnection, walletNetworkTarget } from '../state/wallet-connection';
import { usesFloFiWallet } from '../wallet/flofi-wallet-channel';
import { inCoinOf } from '../domain/coin-words';
import { floFiWalletBridgeIssue, workflowChains } from '../domain/flofi-wallet-bridge';
import { SummaryBar } from './summary-bar';
import type { SimulationSource } from '../domain/simulation-presentation';
import { SimulateWorkspace } from './simulate-workspace';
import { ReviewSummaryPanel, reviewReadable } from './review-summary-panel';
import { networkQuestionPending, recordNeedsAttention } from '../domain/approved-ux';
import { elevatedSlippage, projectSimulation, RISK_WARNINGS, SLIPPAGE_WARNING, simulationAmount, simulationError, simulationStatusPresentation } from '../domain/simulation-presentation';
import { SigningSurface, type SigningCardRequest } from './signing-surface';
import { TopBar, type ProductSection, type TopBarWalletView } from './top-bar';
import { WorkflowCanvas } from './workflow-canvas';
import { PoolPriceRangeProvider } from './pool-price-range';
import { CanvasCardInputsProvider } from './canvas-card-inputs';
import { authoringEnvironment, useWorkflowCapability } from '../state/capability-store';
import { activeNetworkScope, workflowAllowed } from '../domain/network-scope';
import { usePublicTestnet } from '../state/public-testnet-store';
import { PublicTestnetPanel } from './public-testnet-panel';

import { isBatchPaymentNode, UNIVERSAL_NETWORKS, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import {useLending} from '../state/lending-store';
import {LendingPanel} from './lending-panel';
import { useSupply } from '../state/supply-store';
import { RepayPanel } from './repay-panel';
import { BorrowPanel } from './borrow-panel';
import { SupplyPanel } from './supply-panel';
import { EstimateOwnersContext, type EstimateOwners } from '../state/estimate-owners';
import { useJupiter } from '../state/jupiter-store';
import { JupiterPanel } from './jupiter-panel';
import { SolanaLiquidityPanel } from './solana-liquidity-panel';
import { SolanaCompositionPanel } from './solana-composition-panel';
import { useSolanaComposition } from '../state/solana-composition-store';
import { useSolanaLiquidity } from '../state/solana-liquidity-store';
import { UniswapLiquidityPanel } from './uniswap-liquidity-panel';
import { useUniswapLiquidity } from '../state/uniswap-liquidity-store';
import { UniswapPositionProvider, useUniswapPosition, useUniswapPositionExecutionLifecycle } from '../state/uniswap-position-store';
import { RouterPanel } from './router-panel';
import { useRouter } from '../state/router-store';
import { UniversalBridgePanel } from './universal-bridge-panel';
import { useUniversalRouter } from '../state/universal-router-store';
import { DashboardWorkspace } from './dashboard/dashboard-workspace';
import { PortfolioWidget } from './dashboard/portfolio-widget';
import { BitcoinWallet } from './dashboard/bitcoin-wallet';
import { DefiPositions, type PrepareLendingPosition, type PreparePosition } from './dashboard/defi-positions';
import type { DashboardPresentation } from './dashboard/dashboard-view';
import { dashboardRoute as resolveDashboardRoute } from '../lib/dashboard/routes';
import { secondaryWorkspaceRoute, type SecondaryWorkspace } from '../domain/secondary-workspaces';
import { SecondaryProductWorkspace, type SecondaryPresentation } from './secondary-product-workspace';
import { AutomationInbox, usePendingSignatures } from './automations-workspace';

import { useSavedWorkflows, type PlanOutcome } from '../state/saved-workflows';
import { useExecutionEnvironment } from '../state/capability-store';
import { useBuild009Wallet } from '../state/build009-wallet-store';
import { defaultProofChain, useWalletProof, WalletProof } from './wallet-proof';
import { WorkflowVerification } from './saved-workflows';
import { CanvasAutomationAction } from './canvas-automation-card';
import { CanvasAutomationContext, openRuleInCanvas, useCanvasAutomationController } from '../state/canvas-automation';
import { BuildEntry } from './build-entry';
import { openCanvas, requestRepeat, settleRepeat, usePrivateMode } from '../appv2/canvas-state';
import type { GuardianOpener } from '../appv2/guardian-prepare';
import { openingRefusal } from '../domain/guardian-prepare-text';
import { beginAnew } from '../appv2/visit-recovery';
import { BUILD_ENTRY, buildEntryFresh, buildEntryLanding } from '../domain/build-entry';
import { bridgeBalance } from '../domain/funding-plan';
import { editorOverview, EMPTY_EDITOR_OVERVIEW, type EditorOverview } from '../domain/editor-overview';
import { EditorOverviewPanel, focusCanvasStep } from './editor-overview-panel';
import { EditorStepper } from './editor-stepper';
import { sendsCollectedFees } from '../domain/collected-fees';
import { emptyPreparedWorkflow, isPristineDraft, type Workflow } from '../domain/initial-workflow';
import { editorPersistencePath } from '../domain/editor-persistence';
import { conversationStorage, forgetConversations } from '../domain/conversation-persistence';
import { editorStageReasons, stageOnceEmptied } from '../domain/editor-stages';
import { automationsIdentity } from '../state/early-reads';
import { useProductBootstrap } from '../state/product-bootstrap';
import { chatInitiated, ensureChatInitiation, forgetChatInitiation } from '../state/chat-initiation';
import { ConversationBindingContext, HYDRATING_CONVERSATION } from '../state/conversation-binding';
import { automationWalletKind } from '../domain/copilot-automation';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { deploymentCapability } from '../state/capability-snapshot';

/** `approvalSlot`/`approvalGate` (BUILD-FLOFI-UX-UI-002, `/approve` only): where the proposal's notice renders, and whether Simulate and
 * Execute stay closed until the proposal is loaded for the proven wallet.
 * BUILD-SOLANA-TRANSFER-UX-001 (`/approve` only): `surface: 'signing'` presents the same orchestration as the minimal signing surface instead of
 * the Canvas; `approvalWallet` is the proven wallet the proposal was loaded for (only that signer may authorize it); `autoPrepare` runs the
 * proposal's fresh read-only simulation once it is loaded for that signer; `onViewInFloFi` switches to the Canvas presentation. */
type ProductNavigation = { engineering?: boolean; pathname?: string | null; navigate?: (path: string) => void;
  approvalSlot?: ((element: HTMLDivElement | null) => void) | undefined; approvalGate?: boolean;
  /** V2-MCP-APPROVAL-UX-003 (`/approve` only): what the approval handoff says about the request on the signing card. */
  approvalCard?: SigningCardRequest | undefined;
  surface?: 'workspace' | 'signing'; automationId?: string | null; approvalWallet?: string | null; autoPrepare?: boolean; onViewInFloFi?: (() => void) | undefined;
  /**
   * BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001 (incident 9): `/approve` only. The shown execution's phase, so the proposal notice above
   * the signing surface stops saying "Ready for your review." once anything was requested from the wallet (presentation only; null: nothing yet).
   */
  onExecutionPhase?: ((phase: ApprovalExecutionPhase | null) => void) | undefined;
  /**
   * APPV2 (owner decision 1, Option A): an optional presentation of the workspace pages. Absent (every existing page), each branch below renders
   * exactly as before. Present, it receives what this shell already computed for the page shown — the same single orchestration, the same
   * elements — and returns the screen around them. It owns no workflow, wallet or execution state. Never used on the signing surface.
   */
  presentation?: ShellPresentation | undefined };
export type ShellArea = 'secondary' | 'dashboard' | 'chat' | 'incomplete' | 'editor';
export type ShellView = {
  readonly pendingSignatures?: number;
  readonly observingExecution?: boolean;
  /** BUILD-FLOFI-PRODUCT-FIX-008 (P06): where the workflow shown stands (`workflowStanding`): ended, or with an execution that is not. */
  readonly standing?: 'ENDED' | 'SETTLING' | 'WALLET' | 'OPEN' | null;
  /** BUILD-FLOFI-PRODUCT-FIX-009 (P01): one native Bitcoin step alone: its own card sends it, and nothing here can tell whether it already did. */
  readonly bitcoinStep?: boolean;
  readonly area: ShellArea; readonly interactive: boolean; readonly pathname: string | null; readonly tab: ProductSection;
  readonly workflowName: string; readonly steps: number;
  /** The workflow's steps in order, each as its Canvas card states it (`composerSummary`): the action, its provider and network, the amount and the pair. */
  readonly plan: readonly { readonly nodeId: string; readonly action: string; readonly provider: string; /** MASTER-003 P10: the route a bridge was given, or asks for; null until one is selected. */ readonly route?: string | null; readonly chain: string; readonly amount: string; readonly pair: string | undefined;
    /** The amount is the most that may be spent, so it is never written as less. */ readonly ceiling?: boolean; /** P03: the part of an earlier step's delivery it takes, in basis points. */ readonly share?: number | null; /** Whom a Send pays, when it is not the person's own wallet. */ readonly recipient?: string | null }[];
  /**
   * BUILD-FLOFI-PRODUCT-FIX-004 (P04): the steps the chat drafted that are not steps yet (their amount is still to be set), in order after `plan`, each
   * as its Canvas card states it. `amount` is null until the owner types one. Absent or empty: none.
   */
  readonly drafts?: readonly { readonly id: string; readonly action: string; readonly provider: string; readonly chain: string; readonly amount: string | null; readonly pair: string | undefined }[];
  /** The existing actions, unchanged: the sidebar's and Dashboard's "New workflow", the Canvas's "Save", and the sections of the workspace. */
  readonly addAutomation?: (() => void) | undefined;
  newConversation(): void; saveWorkflow(): void; navigate(path: string): void; setTab(section: ProductSection): void;
  /** The existing header (wallet identity, network attention, Settings) with a wallet presentation, the notices above the page, and the page's own content. */
  topBar(wallet: (view: TopBarWalletView) => ReactNode): ReactNode; readonly notices: ReactNode; readonly body: ReactNode;
  /** One of the existing secondary pages (the same element its own route shows), for a presentation that shows it elsewhere (Settings). */
  page(id: SecondaryWorkspace['id'], presentation?: SecondaryPresentation): ReactNode;
  /**
   * The Dashboard overview (present on that page only): the wallets it reads, the existing position hand-offs to the Editor, the signed-in
   * account's Bitcoin wallet, and the overview itself drawn by a presentation (`render`), from the same reads and with the same actions.
   */
  readonly portfolio?: { readonly evm: string | null; readonly solana: string | null; readonly prepare: PreparePosition; readonly prepareLending: PrepareLendingPosition;
    readonly bitcoin: ReactNode; /** BUILD-FLOFI-POSITION-GUARDIAN-001 (P11): how a position opens the workflow its Guardian prepared. */ readonly guardians?: GuardianOpener; render(overview: DashboardPresentation): ReactNode };
  /**
   * The one conversation and the workflow it is about, as the Chat entry receives them: the request being typed (kept across sections), the
   * workflow's proposal, the network of the connected wallet (the same label the conversation reads; null: none), and the owner's saved
   * workflows with their existing reopen action.
   */
  readonly conversation: FlofiConversation; readonly workflow: Workflow; readonly proposal: unknown;
  readonly draft: string; setDraft(value: string): void; readonly walletNetwork: string | null;
  /** The addresses of the wallets connected in this page (the same two the Dashboard's wallet reads; null: none). */
  readonly wallets: { readonly evm: string | null; readonly solana: string | null };
  /** Whom the Automations page reads for (its wallet, and `automationsIdentity`), so its first read can start before it is opened. */
  readonly automations?: { readonly owner: WorkflowOwner | null; readonly identity: string | null };
  /** The wallet whose execution history the Portfolio reads. */ readonly historyAccount?: string | null;
  readonly savedPlans: { readonly automationRules?: readonly Extract<Awaited<ReturnType<typeof import('../app/automation-action').createAutomation>>, { ok: true }>['value'][] | null; readonly items: readonly { readonly workflowId: string; readonly name: string | null }[] | null; readonly loading: boolean; open(workflowId: string): void;
    /** The same reopen, answering whether the plan was restored (false: its read failed and nothing changed). */
    reopen(workflowId: string): Promise<boolean>;
    /** Whose plans these are (the same owner every saved-plan read is asked for; null: no wallet), and a plan's steps as the Editor's own overview states them. */
    readonly owner: { readonly namespace: 'eip155' | 'solana'; readonly address: string } | null; overview(workflow: SemanticWorkflow): EditorOverview };
  /** The existing restore of a workflow document (the same path as reopening a saved workflow): its own validation applies, and every Review is asked again. */
  restoreWorkflow(workflow: SemanticWorkflow, name: string): void;
  /**
   * Puts the Editor back on a conversation's workflow identity, so the conversation engine shows that conversation's own thread again (it keeps
   * one per identity). With a plan: the restore above. Without one (nothing was built yet): a new empty draft that takes that identity — the
   * existing "new workflow" and "adopt draft identity" of the store, without the reset that begins a new conversation. No message, Review or
   * execution is created, carried or dropped here.
   */
  openConversation(workflow: SemanticWorkflow, name: string): void;
  /**
   * Removes what this browser tab keeps of the signed-in account's conversation `subject` (the conversation's identity given to the chat, or a
   * workflow identity; the existing `forgetConversations`). Nothing else: no workflow, saved plan, run, record or evidence is read or changed.
   */
  forgetConversation(subject: string): void;
  /** Editor only: the footer of the stage shown, and which pane a phone-width screen shows. */
  readonly hostsWallet?: boolean;
  readonly chatExecution?: {
    active: string | null;
    nodes: NonNullable<ReturnType<typeof shellCanvasExecution>>['nodes'];
    steps: NonNullable<ReturnType<typeof currentExecution>>['steps'];
    links: Map<string, string[]>;
    /** KAN-163: what the network charged for a completed step, as its record says it. */ fees: ReadonlyMap<string, readonly ReceiptValue[]>;
  };
  readonly workflowControl?: CanvasStepAction | null;
  readonly footer?: ReactNode; readonly mobilePane?: string | undefined;
  /**
   * What "Repetir" must respect before it presses the footer's own Simulate: whether this plan's simulation is one only the owner starts (FIX-07,
   * the same rule as the auto-continue and the chat: it may open a wallet request, which a press outside the person's own gesture can lose), and
   * whether any part of this workflow ran or may have run (`workflowStarted`: its next step would be a continuation, never a repeat).
   */
  readonly manualSimulation: boolean; readonly workflowStarted: boolean; readonly workflowCompleted?: boolean;
  /**
   * Editor only: the one conversation panel (the same element the Editor places beside its stages; with a presentation it is not inside `body`),
   * and the Canvas's save and restore notices (Create only).
   */
  readonly chat?: ReactNode; readonly saveStatus?: ReactNode;
};
export type ShellPresentation = (view: ShellView) => ReactNode;
export type ApprovalExecutionPhase = 'active' | 'complete' | 'refunded' | 'attention';
export function AppShell(props: ProductNavigation = {}) { return <ModeBProvider><CompositionProvider><CanvasCardInputsProvider><PoolPriceRangeProvider><UniswapPositionProvider><AppShellContent {...props}/></UniswapPositionProvider></PoolPriceRangeProvider></CanvasCardInputsProvider></CompositionProvider></ModeBProvider>; }

/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: what "Simulate" runs for a staged position operation. An Orca mainnet choice simulates exactly its own
 * operation on its own position (`orcaPositionRequestOf`), the Devnet engineering command its staged operation; without a staged choice the
 * previous Review's operation is simulated again (OPEN when there is none). A staged withdrawal or collection is never simulated as OPEN.
 */
/** The previous Orca run's operation, only while that run still belongs to exactly the current workflow (never a retired record's). */
export function solanaPoolPrevious(review: { operation: string; accounts: { positionMint: string }; partBps: number | null } | null | undefined, retired: boolean):
  { operation: string; positionMint: string; partBps: number | null } | null {
  return review && !retired ? { operation: review.operation, positionMint: review.accounts.positionMint, partBps: review.partBps } : null;
}
export function solanaPoolSimulation(staged: StagedPosition | null, previous: { operation: string; positionMint: string; partBps: number | null } | null | undefined,
  workflow?: { readonly nodes: readonly unknown[] } | null):
  { operation: 'OPEN' | 'DECREASE_PARTIAL' | 'EXIT' | 'COLLECT'; positionMint: string | undefined; partBps: number | undefined } {
  const orca = staged && (!staged.choice || isSolanaPositionProtocol(staged.choice.position.protocol)) ? staged : null;
  if (orca?.choice) { const request = orcaPositionRequestOf(orca.choice); return { operation: request.operation, positionMint: request.positionMint, partBps: request.partBps }; }
  if (orca) return { operation: orca.operation, positionMint: orca.positionId, partBps: orca.partBps ?? undefined };
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001 (F1): with no staged choice, the canonical node's management marker decides: never OPEN for a position workflow.
  const marked = workflowPositionManagement(workflow);
  if (isSolanaPositionProtocol(marked?.protocol) && marked) {
    const request = orcaPositionRequestOfMarker(marked.management);
    if (!request) throw new Error('ORCA_POSITION_REQUEST_MISMATCH');
    return { operation: request.operation, positionMint: request.positionMint, partBps: request.partBps ?? undefined };
  }
  const operation = (previous?.operation ?? 'OPEN') as 'OPEN' | 'DECREASE_PARTIAL' | 'EXIT' | 'COLLECT';
  return { operation, positionMint: operation === 'OPEN' ? undefined : previous?.positionMint, partBps: previous?.partBps ?? undefined };
}

/** What the Editor's contexts answer outside the Editor (the same values as without a provider). */
const NO_ESTIMATE_OWNERS: EstimateOwners = { evm: null, solana: null }, NO_EDITOR_CHROME: EditorChrome = { stepper: null };
const sameAccount = (a: string, b: string) => a === b || /^0x/i.test(a) && a.toLowerCase() === b.toLowerCase();
const shortAccount = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
/**
 * BUILD-FLOFI-STUDIO-UNIVERSAL-002: third-party Studio metadata an independent FloFi operator certified and published, shown in the Editor only
 * (never on the Chat landing or an approval surface). It is reference information: no action, network or authoring option comes from it.
 */
function PublishedStudioMetadata() {
  const { language } = useLocale();
  const { publishedIntegrations } = useProductBootstrap();
  if (!publishedIntegrations?.length) return null;
  const pt = language === 'PT';
  const kind = (value: string) => value === 'vault' ? (pt ? 'Cofre' : 'Vault') : (pt ? 'Rede' : 'Network');
  return <details className="shell-details studio-discovery">
    <summary>{pt ? `Integrações de terceiros no FloFi Studio (${publishedIntegrations.length})` : `Third-party integrations in FloFi Studio (${publishedIntegrations.length})`}</summary>
    <p>{pt ? 'Publicadas por desenvolvedores e revisadas pela FloFi como informação de referência. Ainda não podem ser usadas em ações.'
      : 'Published by developers and reviewed by FloFi as reference information. They cannot be used in actions yet.'}</p>
    <ul>{publishedIntegrations.slice(0, 20).map(item => <li key={`${item.projectId}/${item.slug}/${item.version}`}>
      <strong>{item.name}</strong> · {kind(item.kind)} · <code>{item.chainRef}</code>
    </li>)}</ul>
  </details>;
}
function AppShellContent({ engineering = false, pathname, navigate, approvalSlot, approvalGate = false, approvalCard, surface = 'workspace', automationId, approvalWallet = null, autoPrepare = false, onViewInFloFi,
  onExecutionPhase, presentation }: ProductNavigation) {
  const { t: tr, language } = useLocale();
  const { conversationScope = null, accountPresence, loginWallet, selectedWallet: bootstrapSelectedWallet, addFunds } = useProductBootstrap();
  // APPV2 (conversation history): the conversation identity the V2 presentation gives the chat; absent on every other surface.
  const conversationBinding = useContext(ConversationBindingContext);
  // Server HTML is visible before handlers and initial canvas preferences are ready.
  const [interactive, setInteractive] = useState(false);
  useEffect(() => { setInteractive(true); }, []);
  const { state, context, dispatch: dispatchCardEdit, reviewError, authoringIncomplete, restoreWorkflow, restorationEpoch, browserCanvasId, propose, createNewWorkflow, adoptDraftIdentity, newWorkflow, runtimeWorkflow, sequence, sequenceRestore: heldRestore, completeSequenceStep,
    startChatWorkflow, recordExecutedAction, followSoleRun, followSequenceStep, executedActions, amountInputs, actionSetup, queuedSetups = [], commitCanvasAmount, cancelCanvasAmount, pending: proposal, canvasRestoring,
    review: workflowReview, cryptoSelections = {}, bridgeNetworkInputs = {}, recipientInputs = {}, stagedPosition = null, clearStagedPosition, stageLiquidityPosition, stageLendingPosition,
    batchSetup = null, batchDrafts = {}, applyBatchDraft, discardBatchDraft, draftReady = false, draftIssue = null, applyReadyDraft } = useWorkflow();
  // BUILD-FLOFI-RELIABILITY-FIX-001 (P03): Simulate is held only while a draft is incomplete or invalid. A valid amount typed on the one card being
  // edited is recognized at once (no Enter, Tab or leaving the field): Simulate is available and applies it first (`applyReadyDraft`).
  const simulateHeld = Boolean(authoringIncomplete && !draftReady);
  const heldReason = draftIssue ?? 'Configure the action amount on the Canvas first';
  // BUILD-FLOFI-PRODUCT-FIX-006 (P03): Simulate has a draft to apply first. True for the first card of an empty Canvas too.
  const draftToSimulate = Boolean(authoringIncomplete && draftReady && !approvalGate);
  // BUILD-FLOFI-CHAT-E2E-FIX-002: every runtime path below serves `runtimeWorkflow` — the canonical workflow, or the current step of a sequence of
  // independent owner-wallet actions (Swap → Bridge). The Canvas, chat and saving keep the canonical `state.workflow`.
  // UX-004: a run recovered (or just finished) into the visit's initial draft is not re-attached to a workflow the owner created afresh.
  const recoveryShell = !newWorkflow;
  const modeA = useModeA();
  const { prepared, info } = modeA;
  const modeB = useModeB();
  const composition = useComposition();
  const cow = useCow();
  const liquidity = useLiquidity();
  const bridge = useBridge();
  const bridgeSwap = useBridgeSwap();
  const across = useAcross();
  // BUILD0-UX-001: a fresh visit of the public workspace opens on Build 0 (the intent entry); every other surface keeps Build (Build 1).
  // Derive the default from the current route until the owner picks a section or a workflow is restored.
  const entryLanding = buildEntryLanding({ pathname, engineering, approval: Boolean(approvalSlot || autoPrepare), surface });
  const [section, setSection] = useState<ProductSection | null>(null);
  const [entryDraft, setEntryDraft] = useState('');
  // BUILD-FLOFI-FLIGHT-001: the request typed on /board arrives once as an editable draft in the Build entry (never sent on its own).
  useFlightDraft(entryLanding ? setEntryDraft : null);
  const dashboardRoute = resolveDashboardRoute(pathname);
  const secondaryRoute = secondaryWorkspaceRoute(pathname);
  // During private access only the private Chat and its optional Canvas are reachable.
  // Leave the public section, draft and conversation untouched for when the account locks.
  const privateMode = usePrivateMode();
  const tab = dashboardRoute ? 'Dashboard' : privateMode && presentation && surface === 'workspace' && !secondaryRoute ? 'Build' : section ?? (entryLanding ? BUILD_ENTRY : 'Build');
  const setTab = useCallback((section: ProductSection) => {
    if ((authoringIncomplete || approvalGate) && (section === 'Simulate' || section === 'Execute')
      && (approvalGate || section !== 'Simulate' || !applyReadyDraft?.())) return;
    if (navigate && section === 'Dashboard') { navigate('/app/dashboard'); return; }
    setSection(section);
    if (navigate && (dashboardRoute || secondaryRoute)) navigate('/app');
  }, [authoringIncomplete, approvalGate, navigate, dashboardRoute, secondaryRoute, applyReadyDraft]);
  const [workflowName, setWorkflowName] = useState('Your Workflow');
  const connectedWallet = useBuild009Wallet();
  const walletIdentity = useExecutionEnvironment();
  // V2-UX-TRANSFERS-002: the Send cards' private message drafts (this page's memory only).
  const messageDrafts = useTransferMessages();
  const jupiterWallet = useJupiter();
  const solanaSession = jupiterWallet.session;
  // BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001: the Simulate canvas quotes with the connected addresses (display only).
  const estimateOwners = useMemo(() => ({ evm: connectedWallet.account, solana: solanaSession?.account.address ?? null }), [connectedWallet.account, solanaSession]);
  const owner = walletIdentity.walletKind === 'solana'
    ? solanaSession ? { namespace: 'solana' as const, address: solanaSession.account.address } : null
    : connectedWallet.account ? { namespace: 'eip155' as const, address: connectedWallet.account } : null;
  const walletRestoring = !owner && (connectedWallet.restoring || jupiterWallet.restoring);
  const proof = useWalletProof(owner?.namespace ?? null, solanaSession?.chain ?? defaultProofChain());
  // V2-UX-TRANSFERS-002 (#6): the pages that are about the person's wallet, not the plan — Automations, History and Saved plans — act for the wallet
  // the wallet selector shows (`selectorWalletOwner`), not for the plan's ecosystem: a plan with a Solana step made `owner` the Solana session, so a
  // connected MetaMask read as "no wallet" there. Their proof follows that wallet (the shell's own proof when it is the same namespace); every
  // ownership check of those pages is unchanged. The Canvas (review, signing, saving the plan) keeps `owner`.
  const chosenWallet = useSyncExternalStore(subscribeSelectedWallet, currentSelectedWallet, () => bootstrapSelectedWallet ?? null);
  const pageOwner = autoPrepare && presentation ? owner : selectorWalletOwner({ chosen: chosenWallet, login: loginWallet?.ecosystem ?? null, evm: connectedWallet.account,
    solana: solanaSession?.account.address ?? null, fallback: owner });
  const pageRestoring = !pageOwner && (connectedWallet.restoring || jupiterWallet.restoring);
  const ownPageProof = useWalletProof(pageOwner && pageOwner.namespace !== owner?.namespace ? pageOwner.namespace : null,
    solanaSession?.chain ?? defaultProofChain());
  const pageProof = pageOwner && pageOwner.namespace !== owner?.namespace ? ownPageProof : proof;
  // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the manual automation form's route of the other wallet kind (Solana while an EVM wallet is shown, or the reverse)
  // is owned by the person's connected wallet of that kind, with its own proof, exactly as the chat's proposal resolves its owner below.
  const otherKind: 'solana' | 'eip155' = pageOwner?.namespace === 'solana' ? 'eip155' : 'solana';
  const otherOwner: WorkflowOwner | null = otherKind === 'solana' ? solanaSession ? { namespace: 'solana', address: solanaSession.account.address } : null
    : connectedWallet.account ? { namespace: 'eip155', address: connectedWallet.account } : null;
  // Read only where the automation form can use it (the Automations page), so other pages ask for no extra session read.
  const ownOtherProof = useWalletProof(secondaryRoute?.id === 'automations' && otherKind !== owner?.namespace ? otherKind : null, solanaSession?.chain ?? defaultProofChain());
  const otherProof = otherKind === owner?.namespace ? proof : ownOtherProof;
  // BUILD-AUTOMATION-002: "Automate this workflow" is offered only where automations run; it carries the exact Canvas workflow (shared state).
  const [automationsReady, setAutomationsReady] = useState(false), [automateCanvas, setAutomateCanvas] = useState(false);
  useEffect(() => { void deploymentCapability('automationsAvailability').then(r => setAutomationsReady(r.enabled)).catch(() => setAutomationsReady(false)); }, []);
  const signatures = usePendingSignatures(presentation && surface === 'workspace' && automationsReady && (pageProof.accountKey || pageProof.proven)
    ? pageOwner : null, pageProof, secondaryRoute?.id === 'automations', secondaryRoute?.id === 'workflows');
  const library = useSavedWorkflows(owner);
  const refreshLibrary = library.refresh;
  // FLOFI-PRODUCT-FIX-013 (P01): the server decides who owns the library, so a proof that arrives changes only a list it had refused, or one that failed before it.
  const libraryRefused = library.error === 'WALLET_SESSION_REQUIRED', libraryFailed = useRef(false); libraryFailed.current = library.error !== null;
  useEffect(() => { if ((libraryRefused || libraryFailed.current) && proof.proven === owner?.address) refreshLibrary(); }, [libraryRefused, proof.proven, owner?.address, refreshLibrary]);
  // History and Saved plans list the selector wallet's plans and records: the same library as the Canvas's when it is the same wallet (one read),
  // its own otherwise (a null owner reads nothing).
  const samePageOwner = pageOwner?.namespace === owner?.namespace && pageOwner?.address === owner?.address;
  const ownPageLibrary = useSavedWorkflows(samePageOwner ? null : pageOwner);
  const pageLibrary = samePageOwner ? library : ownPageLibrary;
  const refreshPageLibrary = pageLibrary.refresh;
  const pageLibraryLoading = useRef(pageLibrary.loading); pageLibraryLoading.current = pageLibrary.loading;
  const pageLibraryRefused = !samePageOwner && pageLibrary.error === 'WALLET_SESSION_REQUIRED', pageLibraryFailed = useRef(false); pageLibraryFailed.current = !samePageOwner && pageLibrary.error !== null;
  useEffect(() => { if ((pageLibraryRefused || pageLibraryFailed.current) && pageProof.proven && pageProof.proven === pageOwner?.address) refreshPageLibrary(); },
    [pageLibraryRefused, pageProof.proven, pageOwner?.address, refreshPageLibrary]);
  const [saveNotice, setSaveNotice] = useState<{ owner: string | null; message: string } | null>(null);
  const [showVerification, setShowVerification] = useState(false);
  const ownerKey = owner ? `${owner.namespace}:${owner.address}` : null;
  async function saveCurrentWorkflow() {
    if (!owner) { setSaveNotice({ owner: null, message: 'Connect your wallet to save workflows.' }); return; }
    if (authoringIncomplete) { setSaveNotice({ owner: ownerKey, message: 'Configure the workflow before saving.' }); return; }
    // BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: the server decides who owns the library (a wallet proven here or held by the signed-in FloFi account);
    // a wallet proof is asked for only when it refused this wallet.
    const saved = await library.save(state.workflow as SemanticWorkflow, workflowName, code => { if (code === 'WALLET_SESSION_REQUIRED') setShowVerification(true); });
    if (saved) setSaveNotice({ owner: ownerKey, message: 'Workflow saved.' });
  }
  const planRead = useRef(0);
  const activeThread = useRef(conversationBinding?.id);
  activeThread.current = conversationBinding?.id;
  async function reopenWorkflow(id: string, from: typeof library = library) {
    const request = ++planRead.current;
    const document = await from.open(id);
    if (!document || request !== planRead.current || activeThread.current !== conversationBinding?.id) return false;
    // APPV2 (review CHAT-1): a conversation the presentation gave its own identity outlives the plan it is about, so another plan put in the
    // Editor first ends the previous plan's chat follow-ups (on /app the chat's thread changes with the workflow; there this does nothing).
    conversation.endFollowUps(document.workflow.workflowId);
    // BUILD-FLOFI-PRODUCT-FIX-009 (P01): a saved plan is opened to be run, again when it already ran.
    restoreWorkflow(document.workflow, true); setWorkflowName(document.name ?? 'Your Workflow');
    setSaveNotice({ owner: ownerKey, message: 'Workflow restored. Simulate again before reviewing.' });
    setTab('Build');
    return true;
  }
  const workflows = { list: library.list, busy: library.busy, error: library.error, changeHistory: library.changeHistory,
    open: (id: string) => { void reopenWorkflow(id); }, refresh: () => { void proof.refresh(); library.refresh(); } };
  // The pages' view of the library (the selector wallet's); reopening a plan from it puts that plan on the Canvas as before.
  const pageWorkflows = { list: pageLibrary.list, busy: pageLibrary.busy, error: pageLibrary.error, changeHistory: pageLibrary.changeHistory,
    open: (id: string) => { void reopenWorkflow(id, pageLibrary); }, refresh: () => { void pageProof.refresh(); pageLibrary.refresh(); } };
  // A visit reads the list again, unless its first read is still on its way.
  useEffect(() => { if (secondaryRoute?.id === 'workflows' && !pageLibraryLoading.current) refreshPageLibrary(); }, [secondaryRoute?.id, refreshPageLibrary]);
  const verification = owner && showVerification && proof.proven !== owner.address
    ? <WorkflowVerification namespace={owner.namespace} account={owner.address} proof={proof} onRefresh={workflows.refresh}/> : undefined;

  const [workspaceToolboxMode, setWorkspaceToolboxMode] = useState<ToolboxMode>('top');
  const supply = useSupply();
  const transfer = useRobinhoodTransfer(), solanaTransfer = useSolanaTransfer(), lending = useLending(), jupiter = useJupiter();
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend / Jupiter Lend on Solana (its own runtime; Aave V3 keeps the EVM supply runtime).
  const solanaLending = useSolanaLending();
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perps on Solana (its own runtime; a perps step is its workflow's only financial step).
  const solanaPerps = useJupiterPerps();
  const solanaLiquidity = useSolanaLiquidity(), uniswapLiquidity = useUniswapLiquidity(), routerState = useRouter(), solanaComposition = useSolanaComposition();
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a staged Uniswap position operation (or that store's own run of this workflow) is served by the position store.
  const uniswapPosition = useUniswapPosition();
  // A staged position belongs to its verified owner: another connected wallet clears it (nothing was simulated or signed for it).
  const stagedOwner = stagedPosition?.choice?.position.owner ?? null, stagedOrca = isSolanaPositionProtocol(stagedPosition?.choice?.position.protocol);
  const stagedSigner = stagedOrca ? solanaSession?.account.address ?? null : connectedWallet.account?.toLowerCase() ?? null;
  useEffect(() => { if (stagedOwner && stagedSigner && stagedSigner !== stagedOwner) clearStagedPosition?.(); }, [stagedOwner, stagedSigner, clearStagedPosition]);
  const universal = useUniversalRouter();
  const publicTestnet = usePublicTestnet();
  // BUILD-FLOFI-UNIVERSAL-E2E-001: the runtime that serves this workflow comes from its own actions and networks. A run a store recovered
  // from this browser serves only the visit's untouched draft or exactly its own workflow, never another one (e.g. a Base Sepolia swap
  // opened on /approve after a Solana Mainnet Jupiter run). The order is unchanged: a Solana transfer never reaches the EVM transfer
  // runtime; Aave paths before the isolated position and Solana paths; the Solana composition before the isolated Solana paths.
  const supplyReview = supply.record?.review;
  const runtimeSignals: OwnerRuntimeSignals = { recoveryShell,
    solanaTransfer: { recovered: solanaTransfer.recovered, workflow: solanaTransfer.record?.review.workflow ?? null },
    solanaLending: { recovered: solanaLending.recovered, workflow: solanaLending.record?.review.workflow ?? null },
    solanaPerps: { recovered: solanaPerps.recovered, workflow: solanaPerps.record?.review.workflow ?? null },
    // RH-DEMO-001: the transfer store has no recovery flag; its persisted run still attaches only to the untouched template.
    transfer: { recovered: Boolean(transfer.record), workflow: transfer.record?.review.workflow ?? null },
    lending: { recovered: lending.recovered, workflow: lending.record?.reviews[0]?.workflow ?? null },
    supply: { recovered: supply.recovered, workflow: supplyReview?.workflow ?? null,
      operation: !supplyReview ? null : supplyReview.withdraw ? 'withdraw' : supplyReview.repay ? 'repay' : supplyReview.borrow ? 'borrow' : 'supply' },
    uniswapLiquidity: { recovered: uniswapLiquidity.recovered, workflow: uniswapLiquidity.record?.workflow ?? null },
    router: { recovered: routerState.recovered, workflow: routerState.record?.workflow ?? null },
    universal: { recovered: universal.recovered, workflow: universal.record?.workflow ?? null },
    solanaComposition: { recovered: solanaComposition.recovered, workflow: solanaComposition.record?.record.review.workflow ?? null },
    solanaLiquidity: { recovered: solanaLiquidity.recovered, workflow: solanaLiquidity.record?.review.workflow ?? null },
    jupiter: { recovered: jupiter.recovered, workflow: jupiter.record?.review.workflow ?? null },
    publicSwap: { recoveryOnly: publicTestnet.recoveryOnly, workflow: publicTestnet.run?.workflow ?? null,
      continuedApproval: Boolean(publicTestnet.run && !publicTestnet.retired && publicTestnet.run.attempts.at(-1)?.step === 'approval' && publicTestnet.run.attempts.at(-1)?.state === 'CONFIRMED') },
    // The shared owner-wallet Uniswap swap: the testnet pairs and (BUILD-RH-002, BUILD-BASE-001) catalog-network swaps. Base USDC ⇄ WETH joins
    // it only where Base mainnet swaps are enabled and no local fork runtime is available; otherwise it keeps its BUILD-002 paths.
    baseReferenceServed: publicTestnet.catalogAvailable(BASE_MAINNET.chain) && !info?.available };
  const runtime = selectOwnerRuntime(runtimeWorkflow, runtimeSignals);
  // Every step of a sequence must have an owner-wallet runtime FloFi can run on its own before the first one is simulated: a step that cannot
  // run is named (action, network, why) and nothing is simulated, so a workflow is never left half executed by design.
  const freshSignals: OwnerRuntimeSignals = { ...runtimeSignals, recoveryShell: false };
  const sequenceKinds = sequence ? sequence.steps.map(step => selectOwnerRuntime(step.projection, freshSignals).kind) : [];
  const unsupportedStep = sequence ? sequence.steps.find((_, index) => !SEQUENCE_RUNTIMES.includes(sequenceKinds[index] ?? '')) ?? null : null;
  // A step whose runtime this deployment does not serve (its provider is off here) is named before anything runs, never discovered after step 1.
  // Until a runtime's availability has answered it is unknown, never "not available": the chat waits for it (`runtimeChecking`).
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step is served only where its own protocol's flow is on with owner execution
  // enabled (the flow's `info`): a Swap → Supply sequence never executes the swap on a deployment that cannot then run the lending step.
  const lendingProtocolOfStep = (step: SequenceStep | undefined) => step ? solanaLendingProtocolOfWorkflow(step.projection as unknown as SemanticWorkflow) : null;
  const lendingKnown = (step?: SequenceStep) => { const protocol = lendingProtocolOfStep(step); return protocol === null || solanaLending.availabilityKnown(protocol); };
  const lendingServed = (step?: SequenceStep) => { const protocol = lendingProtocolOfStep(step); return protocol !== null && solanaLending.served(protocol); };
  const stepKnown = (kind: string | null, step?: SequenceStep) => kind === 'public' ? publicTestnet.availabilityKnown : kind === 'universal' ? universal.availabilityKnown
    : kind === 'router' ? routerState.availabilityKnown
    : kind === 'solana-lending' ? lendingKnown(step) : true;
  const stepServed = (kind: string | null, chain: string, step?: SequenceStep) => !stepKnown(kind, step) || (kind === 'public' ? publicTestnet.chainAvailable(chain)
    : kind === 'universal' ? universal.available : kind === 'router' ? routerState.available
    : kind === 'solana-lending' ? lendingServed(step) : true);
  // A current lending step whose own run already has an attempt (submitted, pending or settled) is observation-only: it is never re-gated as "cannot
  // run on this deployment" (e.g. while an operator removes the owner-execution opt-in to roll back, or after one unreadable `info`).
  const lendingInFlight = (index: number) => sequence !== null && index === sequence.cursor && sequenceKinds[index] === 'solana-lending' &&
    Boolean(solanaLending.record?.attempt) && !solanaLending.retired;
  const unservedStep = sequence && !unsupportedStep ? sequence.steps.find((step, index) => index >= sequence.cursor && !lendingInFlight(index) &&
    !stepServed(sequenceKinds[index] ?? null, step.chainId, step)) ?? null : null;
  const runtimeChecking = sequence ? sequence.steps.some((step, index) => index >= sequence.cursor && !stepKnown(sequenceKinds[index] ?? null, step)) : !stepKnown(runtime.kind);
  // BUILD AAVE-V3-EXPANSION-001: after a refresh, a step whose earlier run is still being re-proven (or whose record could not be read) is never
  // offered as new; and a step that spends an earlier step's delivery continues only with the wallet that received it (its record's owner).
  const fundingOwner = sequence && !sequence.finished ? sequence.current.funding.map(funding => sequence.completed[funding.fundedBy]?.owner).find(Boolean) ?? null : null;
  const continuingWallet = fundingOwner?.startsWith('0x') ? connectedWallet.account?.toLowerCase() ?? null : solanaSession?.account.address ?? null;
  // P0 hotfix (locale contract): the sequence's reason in a given language (each value an explicit `{0}` parameter), so the FloFi chat can keep
  // its messages in the CURRENT interface language; the screen shows it in the language it has now.
  // APPV2 (owner requests of 2026-12-06): with a presentation, a step is named as data and a step that cannot run is said in one short line.
  const presented = surface === 'workspace' && Boolean(presentation);
  const stepAction = (step: { readonly nodeId: string }, shown: 'EN' | 'PT') => {
    const node = state.workflow.nodes.find(entry => entry.nodeId === step.nodeId);
    return translate(shown, node ? composerSummary(state.workflow, node, context).action : 'Action');
  };
  // BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P02): a step of a sequence is withheld only until its own runtime shows that very run again; from then on it is
  // followed there, with its real progress. A final run of another projection of the step is not shown as this step's: its record still has to prove it.
  const runtimeRun = (kind: string | null | undefined) => {
    if (kind === 'public') return publicTestnet.run && { id: publicTestnet.run.quote.executionId, workflow: publicTestnet.run.workflow, open: !publicTestnet.run.outcome, requested: requestedRecord(publicTestnet.run), sent: Boolean(publicTestnet.run.outcome) || openRecord(publicTestnet.run) };
    const record = kind === 'universal' ? universal.record : kind === 'router' ? routerState.record : kind === 'solana-swap' ? jupiter.record
      : kind === 'solana-transfer' ? solanaTransfer.record : kind === 'transfer' ? transfer.record : kind === 'supply' ? supply.record
      : kind === 'uniswap-pool' ? uniswapLiquidity.record : kind === 'solana-pool' ? solanaLiquidity.record : kind === 'solana-lending' ? solanaLending.record : null;
    return record && { id: record.id, workflow: 'workflow' in record ? record.workflow : record.review.workflow, open: record.verdict === 'PENDING', requested: requestedRecord(record), sent: openRecord(record) || record.verdict === 'RECONCILED' };
  };
  const isStepRun = (run: ReturnType<typeof runtimeRun>) => Boolean(run && JSON.stringify(run.workflow) === JSON.stringify(runtimeWorkflow));
  const heldRun = sequence && heldRestore ? runtimeRun(heldRestore.kind) : null;
  const storedRestore = heldRun && heldRun.id === heldRestore?.runKey && (heldRun.open || isStepRun(heldRun)) ? null : heldRestore;
  // Nothing about another wallet, a later step or this deployment hides a request of the current step that was already sent: it is followed to its end first.
  // A universal bridge can be served by the router (`selectBridgeRuntime`): the run is looked for in both, and only the step's own counts.
  const currentRun = sequence && !sequence.finished ? [sequenceKinds[sequence.cursor], runtime.kind].map(runtimeRun).find(run => run && isStepRun(run)) ?? null : null, stepInFlight = Boolean(currentRun?.sent);
  const restoreIssueIn = (shown: 'EN' | 'PT'): string | null => !storedRestore ? null : storedRestore.status === 'CHECKING' ? translate(shown, 'Checking status…')
    : storedRestore.refund ? translate(shown, REFUND_NOTICE[storedRestore.refund])
    : storedRestore.status === 'COMPLETED' ? translate(shown, 'Step {0} completed.', storedRestore.step)
      : translate(shown, 'Step {0} may already have run. Check its status first.', storedRestore.step);
  // UFA-008: a Kamino Lend deposit that waits for a bridge or a swap has its account before the first of them is simulated.
  const depositIssue = useDepositAccountIssue(waitingDeposits(sequence), depositRecipient(sequence) ?? solanaSession?.account.address ?? universal.solanaWallet ?? null, readSolanaLendingPositionsAction);
  // Never in the way of a request already made or of its result. A step that was only simulated waits: nothing of it was signed.
  const depositHeld = depositIssue && !storedRestore && !currentRun?.requested ? depositIssue : null;
  const sequenceIssueIn = (shown: 'EN' | 'PT'): string | null => !sequence ? null : storedRestore ? restoreIssueIn(shown) : stepInFlight ? null
    : fundingOwner && continuingWallet && continuingWallet !== fundingOwner
      ? translate(shown, 'Step {0} spends what an earlier step delivered to wallet {1}. Connect that wallet to continue; nothing was simulated or sent.', sequence.cursor + 1, shortAddress(fundingOwner))
    : unsupportedStep ? presented ? translate(shown, "Step {0} ({1}) can't run in a multi-step workflow yet. Nothing was sent.", unsupportedStep.index + 1, stepAction(unsupportedStep, shown))
      : sequenceUnsupportedMessage(state.workflow, context, unsupportedStep, shown)
    : unservedStep ? presented ? translate(shown, 'Step {0} ({1}) is unavailable here. Nothing was sent.', unservedStep.index + 1, stepAction(unservedStep, shown))
      : sequenceUnservedMessage(state.workflow, context, unservedStep, shown)
    : depositHeld ? translate(shown, WAITING_ACCOUNT_TEXT[depositHeld.why], depositHeld.step)
    : sequenceFundingMessage(sequence, shown);
  const sequenceIssue = sequenceIssueIn(language === 'PT' ? 'PT' : 'EN');
  const { universalPath, routerPath, solanaTransferPath, transferPath, lendingPath, withdrawPath, repayPath, borrowPath, supplyPath, uniswapLiquidityPath,
    solanaCompositionPath, solanaLiquidityPath, solanaPath, publicPath, solanaLendingPath, solanaPerpsPath } = runtime;
  const [selectedId, select] = useState<string | null>(null);
  // BUILD-FLOFI-CONVERSATIONAL-001: the bottom Advanced Settings inspector is gone. A card's own settings control opens that card's parameters in a
  // popover anchored to it (the same validated forms and commands); the chat edits the same canonical steps.
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const selectAction = useCallback((id: string | null) => {
    select(id);
    setSettingsId(current => current === id ? current : null);
  }, []);
  const closeActionSettings = useCallback(() => setSettingsId(null), []);
  const openActionSettings = useCallback((id: string) => {
    select(id);
    setSettingsId(current => current === id ? null : id);
  }, []);
  const { environment, walletEnvironment, result: capability } = useWorkflowCapability();
  const acrossWorkflow = runtimeWorkflow.nodes.length === 1 && runtimeWorkflow.nodes[0]?.adapterConstraints.adapters[0]?.id === 'across.direct';
  const bridgeSwapWorkflow = (runtimeWorkflow.nodes.length === 2 && runtimeWorkflow.nodes[0]?.nodeId === 'build009-bridge') || Boolean(bridgeSwap.run);
  const crossChainWorkflow = runtimeWorkflow.nodes.some(n => n.actionType === 'asset.liquidity.prepare');
  const bridgeWorkflow = !routerPath && !universalPath && runtimeWorkflow.nodes.length === 1 && runtimeWorkflow.nodes[0]?.actionType === 'asset.bridge';
  const forkExecution = tab === 'Execute' && Boolean(crossChainWorkflow || (info?.available && prepared) || modeB.info?.available || cow.execution || (liquidity.info?.available && liquidity.prepared) || composition.info?.available || bridge.execution || bridgeSwap.run || across.run);
  const persistedBuild009Recovery = bridgeSwap.recovered &&
    bridgeSwap.run?.format === 'gryloo.build009.mocked.v1' &&
    !['BRIDGE_QUOTED', 'BRIDGE_AUTHORIZED'].includes(bridgeSwap.run.state);
  const recoveryPath = recoveryShell && Boolean(modeA.recoveryOnly || modeB.recoveryOnly || composition.recoveryOnly || liquidity.recoveryOnly ||
    cow.recoveryOnly || bridge.recoveryOnly || persistedBuild009Recovery || across.recovered);
  // The existing CoW loopback runtime is explicitly disabled on deployed environments.
  const localCowIntent = Boolean(cow.info?.enabled && cow.execution);
  const executionSurface = universalPath || routerPath || solanaTransferPath || transferPath || lendingPath || solanaLendingPath || solanaPerpsPath || withdrawPath || repayPath || borrowPath || supplyPath || uniswapLiquidityPath || solanaCompositionPath || solanaLiquidityPath || solanaPath || publicPath || recoveryPath || localCowIntent || (environment !== 'PUBLIC_TESTNET' && environment !== 'MAINNET' &&
    capability.executionSupported && forkExecution);
  // Select the same runtime as the existing Simulate surface; presentation never changes its gates.
  const restoredLocalKind = restoredLocalExecutionKind(runtimeWorkflow, recoveryShell ? { composition: composition.recoveryOnly, liquidity: liquidity.recoveryOnly, cow: cow.recoveryOnly } : { composition: false, liquidity: false, cow: false });
  let simulationSource: SimulationSource = sequenceIssue ? { kind: 'unavailable', state: { error: null, busy: false } }
    // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): a Bitcoin-origin bridge is never sent to the account-wallet universal engine (nor any other owner-wallet
    // runtime): the Bridge from Bitcoin panel below runs it on the native BTC transfer flow.
    : runtime.kind === 'bitcoin-bridge' ? { kind: 'unavailable', state: { error: null, busy: false } }
    : runtime.kind === 'universal' ? { kind: 'universal', state: universal } : runtime.kind === 'router' ? { kind: 'router', state: routerState }
    : runtime.kind === 'solana-transfer' ? { kind: 'solana-transfer', state: solanaTransfer }
    : runtime.kind === 'transfer' ? { kind: 'transfer', state: transfer }
    : runtime.kind === 'lending' ? { kind: 'lending', state: lending }
    : runtime.kind === 'solana-lending' ? { kind: 'solana-lending', state: solanaLending }
    : runtime.kind === 'solana-perps' ? { kind: 'solana-perps', state: solanaPerps }
    : runtime.kind === 'supply' ? { kind: 'supply', state: supply }
    : runtime.kind === 'uniswap-pool' ? { kind: 'uniswap-pool', state: uniswapPosition.engaged ? uniswapPosition : uniswapLiquidity }
    : runtime.kind === 'solana-composition' ? { kind: 'solana-composition', state: solanaComposition }
    : runtime.kind === 'solana-pool' ? { kind: 'solana-pool', state: solanaLiquidity }
    : runtime.kind === 'solana-swap' ? { kind: 'solana-swap', state: jupiter }
    : runtime.kind === 'public' ? { kind: 'public', state: publicTestnet }
    : crossChainWorkflow ? { kind: 'unavailable', state: { error: null, busy: false } }
    : acrossWorkflow || across.run ? { kind: 'across', state: across }
    : bridgeSwapWorkflow ? { kind: 'unavailable', state: bridgeSwap }
    : bridgeWorkflow ? { kind: 'unavailable', state: bridge }
    : restoredLocalKind === 'composition' || runtimeWorkflow.nodes.some(n => n.actionType.includes('liquidity')) && runtimeWorkflow.nodes.some(n => n.actionType === 'asset.swap.exact-input')
      ? { kind: 'composition', state: composition }
    : restoredLocalKind === 'fork-pool' || runtimeWorkflow.nodes.some(n => n.actionType.includes('liquidity')) ? { kind: 'fork-pool', state: liquidity }
    : restoredLocalKind === 'cow' || runtimeWorkflow.nodes.some(n => n.adapterConstraints.protocols.includes('cow-protocol'))
      ? { kind: 'unavailable', state: cow }
    : modeB.status?.prepared && !modeB.retired ? { kind: 'delegated-swap', state: modeB }
    : { kind: 'fork-swap', state: modeA };
  const authoredStepChain = runtimeWorkflow.nodes.find(node => !node.actionType.startsWith('mock-'))?.chainId ?? null;
  const reviewBinding = useReviewAuthorization(simulationSource.kind, authoredStepChain);
  const stepChain = authoredStepChain ?? reviewBinding.authorization.chain;
  // The position store's run has its own lifecycle projection (the same projections the shared hook applies to the mint run).
  const positionServed = simulationSource.kind === 'uniswap-pool' && uniswapPosition.engaged;
  const sharedProgress = useExecutionLifecycle(simulationSource.kind, reviewBinding.wallet), positionProgress = useUniswapPositionExecutionLifecycle(reviewBinding.wallet);
  const ownProgress = positionServed ? positionProgress : sharedProgress;
  const recordedStart = useExecutionStart(simulationSource.kind, reviewBinding.wallet);
  // BUILD-FIX-UX-001: a final run of another (new or edited) workflow has not started this workflow's execution; its record is unchanged.
  const executionStart = ownProgress.started && !currentExecution(ownProgress) ? { ...recordedStart, started: false } : recordedStart;
  // BUILD-FLOFI-PRODUCT-FIX-009 (P01): the action of a one-action workflow that already ran, or may have, is withheld as a step of a sequence is: nothing of
  // it can be simulated, reviewed or signed until its own runtime shows its run (a bridge's record answers only to its wallet's session).
  const sequenceRestore = sequence || !currentExecution(ownProgress) ? storedRestore : null, soleRestore = sequence ? null : sequenceRestore;
  if (soleRestore) simulationSource = { kind: 'unavailable', state: { error: null, busy: false, retired: true } } as SimulationSource;
  const sourceState = simulationSource.state as { readonly record?: unknown; readonly run?: unknown; readonly recoveryOnly?: boolean; readonly retired?: boolean; readonly busy?: boolean };
  const [restoredBinding, setRestoredBinding] = useState({ epoch: restorationEpoch, key: null as string | null });
  if (restoredBinding.epoch !== restorationEpoch) setRestoredBinding({ epoch: restorationEpoch, key: reviewBinding.authorization.key });
  // P06: what a restoration retires is the Review that was there before it. A plan that never had one has nothing that could have changed.
  if (restorationEpoch > 0 && reviewBinding.authorization.key !== null && (restoredBinding.epoch !== restorationEpoch || restoredBinding.key === reviewBinding.authorization.key))
    simulationSource = { ...simulationSource, state: { ...simulationSource.state, retired: true } } as SimulationSource;
  // BUILD-FLOFI-UNIVERSAL-E2E-001: every surface (Canvas Review, Execute, the /approve signing surface) presents and approves only this
  // workflow's own Review; a retired or other-network Review is dropped, never shown beside this workflow.
  const authorization = workflowBoundAuthorization(reviewBinding.authorization, runtimeWorkflow, simulationSource);
  // BUILD-FLOFI-CHAT-E2E-FIX-002: a sequence step hands over to the next one only when its own run is final and every step of it is
  // reconciled (its step evidence: the runtime read the outcome from the chain; a confirmed receipt alone is not enough), and — when a later step spends its output — once that record proves the delivered amount. Nothing is
  // submitted here; the next step still needs its own fresh simulation, Review, confirmations and wallet signature.
  const liveStep = currentExecution(ownProgress);
  // Individual actions (including sequence steps) can settle outside the whole-workflow
  // runner. Observe durable progress only, including each side of a bridge and refunds.
  const confirmations = liveStep?.steps.flatMap(step => step.operations
    .filter(op => ['confirmed', 'partial', 'refunded'].includes(op.state)).map(op => [op.id, op.hash, op.state]));
  const finalState = liveStep?.state === 'complete' || liveStep?.state === 'refunded' ? liveStep.state : null;
  const settledStep = confirmations?.length || finalState ? JSON.stringify([liveStep?.runKey, finalState, confirmations]) : null;
  useEffect(() => { if (settledStep) revalidatePortfolio(); }, [settledStep]);
  const stepRecord: unknown = simulationSource.kind === 'public' ? publicTestnet.run : simulationSource.kind === 'universal' ? universal.record
    : simulationSource.kind === 'router' ? routerState.record : simulationSource.kind === 'solana-swap' ? jupiter.record
    : simulationSource.kind === 'supply' ? supply.record : simulationSource.kind === 'solana-lending' ? solanaLending.record : null;
  const stepDone = Boolean(sequence && !sequence.finished && !sequenceIssue && liveStep && liveStep.matchesWorkflow !== false && runReconciled(liveStep));
  const stepDelivered = stepDone && sequence ? deliveredByRecord(simulationSource.kind, stepRecord, sequence.current.output) : null;
  const awaitingDelivery = stepDone && Boolean(sequence?.steps.some(step => step.funding.some(f => f.fundedBy === sequence.cursor))) && DELIVERY_READABLE.includes(simulationSource.kind) && stepDelivered === null;
  const stepRunKey = liveStep?.runKey ?? null;
  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: the step is done and cannot count as completed yet, because a bridge before it is not: every surface below reads an execution that goes on.
  const executionProgress = stepDone && !mayComplete(sequence!.completed, sequence!.steps[sequence!.cursor + 1]) ? whileBridgeSettles(ownProgress, sequence!.cursor < sequence!.steps.length - 1) : ownProgress;
  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge hands over as soon as its verified delivery is enough for exactly what the next step takes; it goes on reconciling in the background.
  const stepEarly = !stepDone && sequence && !sequence.finished && !sequenceIssue && liveStep && liveStep.matchesWorkflow !== false && sequence.completed.length === sequence.cursor
    ? settlingHandover(simulationSource.kind, stepRecord, sequence, sequence.cursor, sequence.completed) : null;
  const stepOwner = stepDone || stepEarly || (!sequence && liveStep?.state === 'complete') ? ownerByRecord(simulationSource.kind, stepRecord) : null;
  // Once a sequence advances, the active runtime no longer supplies the previous transactions. This mounted editor keeps what each of its runs said; a matching
  // completed record (workflow, revision, owner, node and run) is required to show it. After a reload (KAN-163) the record that proved the step says the same, to its own wallet.
  const [receipts, setReceipts] = useState<Map<string, ExecutionLifecycle>>(new Map());
  const receiptScope = JSON.stringify([state.workflow.workflowId, state.workflow.revision]);
  // The record read again comes first: a bridge that handed over early says there what it delivered since.
  const receiptWallets = [connectedWallet.account, solanaSession?.account.address];
  const completedRun = (step: CompletedStep): ExecutionLifecycle | null => visibleReceipt(step, receiptWallets)
    ?? receipts.get(JSON.stringify([receiptScope, step.owner, step.nodeId, step.runKey])) ?? null;
  // P0 hotfix (execution continuity): the step this visit's own run completed hands over to the next one, which continues in place (below).
  const handedOver = useRef<string | null>(null);
  useEffect(() => {
    if (!sequence || !stepDone && !stepEarly || awaitingDelivery) return;
    handedOver.current = `${state.workflow.workflowId}:${sequence.cursor + 1}`;
    completeSequenceStep(sequence.cursor, { received: stepEarly?.received ?? stepDelivered, runKey: stepRunKey, kind: simulationSource.kind, owner: stepOwner, ...stepEarly ? { settling: stepEarly.settling } : {} });
  }, [sequence?.cursor, stepDone, Boolean(stepEarly), awaitingDelivery, stepDelivered, stepRunKey, completeSequenceStep, simulationSource.kind, stepOwner, sequence?.completed.find(done => done.settling)?.settling?.level]);
  // BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: a one-action workflow whose own run is final and reconciled (same rule as a sequence step) is kept as
  // an executed first step, so the owner can keep building it: an action added afterwards is its own next step, never a repeat of this one.
  const soleAction = !sequence ? sequenceOrder(state.workflow) : [];
  const bitcoinTransfer = soleAction.length === 1 && !state.workflow.resourceEdges.length
    // BUILD-BITCOIN-WALLET-005 (P04): a lone native BTC Batch Payment is the same card with several payments.
    ? bitcoinPaymentsOf(soleAction[0] as Parameters<typeof bitcoinPaymentsOf>[0]) : null;
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): a lone Bitcoin-origin bridge (a universal bridge node funded in native BTC through Relay) runs on the
  // Bridge from Bitcoin panel with its request locked, as a lone native BTC Send runs on its card. Its connected destination wallet is the same one
  // the universal bridge resolves (session, then account, then Credentials; a typed address on the card is explicit).
  const bitcoinBridge = soleAction.length === 1 && !state.workflow.resourceEdges.length
    ? bitcoinOriginBridgeDetails(soleAction[0] as Parameters<typeof bitcoinOriginBridgeDetails>[0]) : null;
  const bitcoinBridgeRequest = bitcoinBridge ? bitcoinOriginLockedRequest(bitcoinBridge, universal.destinationWallet) : null;
  const actionDone = Boolean(!sequence && soleAction.length === 1 && SEQUENCE_RUNTIMES.includes(simulationSource.kind) && liveStep && liveStep.matchesWorkflow !== false &&
    runReconciled(liveStep));
  const actionDelivered = actionDone ? deliveredByRecord(simulationSource.kind, stepRecord, stepAssets(soleAction[0]!).output) : null;
  // BUILD-FLOFI-PRODUCT-FIX-009 (P01): the run it shows is remembered until it ends without completing, so a later visit can tell it already ran.
  const soleRun = !sequence && soleAction.length === 1 && SEQUENCE_RUNTIMES.includes(simulationSource.kind) && liveStep && liveStep.matchesWorkflow !== false ? stepRunKey : null;
  const soleRunOpen = !isFinalExecutionResult(liveStep) || liveStep?.state === 'complete' || liveStep?.state === 'refunded';
  useEffect(() => { if (soleRun) followSoleRun(simulationSource.kind, soleRun, soleRunOpen); }, [soleRun, soleRunOpen, simulationSource.kind, followSoleRun]);
  useEffect(() => {
    if (actionDone) recordExecutedAction({ received: actionDelivered, runKey: stepRunKey, kind: simulationSource.kind, owner: stepOwner, ...liveStep ? { receipt: liveStep } : {} });
  }, [actionDone, actionDelivered, stepRunKey, recordExecutedAction, simulationSource.kind, stepOwner]);
  // P02: the current step's own run is remembered while it may still complete, so leaving or reloading the page never offers that step again.
  const stepRun = sequence && !sequence.finished && !sequenceIssue && SEQUENCE_RUNTIMES.includes(simulationSource.kind) && liveStep && liveStep.matchesWorkflow !== false ? stepRunKey : null;
  const stepRunOpen = !isFinalExecutionResult(liveStep) || liveStep?.state === 'complete' || liveStep?.state === 'refunded', stepCursor = sequence?.cursor ?? 0;
  useEffect(() => { if (stepRun) followSequenceStep(stepCursor, simulationSource.kind, stepRun, stepRunOpen); },
    [stepRun, stepRunOpen, stepCursor, simulationSource.kind, heldRestore?.status, followSequenceStep]);
  // MASTER-003 P10: the route each bridge step was given, read from the Reviews themselves and kept while the step is unchanged (the next step's Review replaces the record).
  const [stepRoutes, setStepRoutes] = useState<StepRoutes | null>(null);
  const routes = nextStepRoutes(stepRoutes, state.workflow, runtimeWorkflow, [universal.record, routerState.record]);
  if (routes !== stepRoutes) setStepRoutes(routes);
  const sequencePresentation = sequence ? { ...presentSequence(state.workflow, context, sequence, routes), issue: sequenceIssue, awaitingDelivery } : null;
  // Every runtime surface names the step it serves, so a step's simulation or Review never reads as the whole workflow's.
  // BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: the Editor runs a sequence in the confirm-each-step mode; the note names that mode explicitly
  // (authorizing a whole workflow once is the delegated mode of a workflow run, never claimed here).
  // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-09): a funded bridge's route can only be quoted after the funding step reconciles (the provider
  // answers for the real delivered amount), so that limitation is stated truthfully BEFORE the owner authorizes the funding step.
  // FIX-09 review (flofi-bridge): a funded certified Router bridge has the same quote-after-delivery limitation as a universal one.
  const dependentBridgeAhead = Boolean(sequence && !sequence.finished && sequence.steps.some((step, index) => {
    if (index <= sequence.cursor || !step.funding.some(f => f.fundedBy === sequence.cursor)) return false;
    const node = state.workflow.nodes.find(entry => entry.nodeId === step.nodeId);
    return Boolean(node && (universalBridgeDetails(node) || routerDetails(node)));
  }));
  // APPV2 (owner requests of 2026-12-06): with a presentation the step is named as data ("Step 1 of 2: Swap", the existing label) in the stage's
  // Technical details, with no explanation and no further paragraph. Without a presentation, exactly as before.
  const sequenceNote = sequencePresentation ? sequencePresentation.finished ? tr('All {0} steps completed.', sequencePresentation.total)
    : presented ? tr('Step {0} of {1}: {2}', sequencePresentation.current, sequencePresentation.total, tr(sequencePresentation.steps[sequencePresentation.current - 1]?.action ?? 'Action'))
    : tr('Confirm each step · Step {0} of {1}: {2}. Each step is simulated, reviewed and confirmed in your wallet on its own, in order; this result covers this step only.', sequencePresentation.current, sequencePresentation.total,
      tr(sequencePresentation.steps[sequencePresentation.current - 1]?.action ?? 'Action'))
      + (dependentBridgeAhead ? ' ' + tr('A later bridge step is quoted by its provider only after this step delivers, so its route for the exact delivered amount cannot be guaranteed yet; providers can refuse very small amounts. A completed step is never repeated.') : '') : null;
  function openSimulationControls() {
    const details = document.querySelector<HTMLDetailsElement>('.simulation-technical');
    if (details) { details.open = true; details.scrollIntoView({ block: 'start' }); details.querySelector<HTMLElement>('summary')?.focus(); }
  }
  const solanaReview = solanaLiquidity.record?.review;
  // BUILD-P0-MAINNET-EXECUTION-RELIABILITY (review): a run at its 16-attempt limit is never refreshed in place again (begin would refuse it); a fresh run starts.
  const reuseUniversalRun = () => refreshBridgeAfterApproval(universal.record, runtimeWorkflow, universal.retired && !universal.destinationRetired)
    && (universal.record?.attempts.length ?? 0) < 16;
  const bridgeAdoption = autoPrepare || approvalSlot || approvalWallet ? undefined : routerState.adoptBridge;
  const simulateRuntime = simulationSource.kind === 'universal' ? () => reuseUniversalRun() ? universal.refresh() : universal.simulate(bridgeAdoption)
    : simulationSource.kind === 'router' ? () => refreshBridgeAfterApproval(routerState.record, runtimeWorkflow, routerState.retired) ? routerState.refresh() : routerState.simulate()
    : simulationSource.kind === 'solana-transfer' ? solanaTransfer.simulate
    : simulationSource.kind === 'transfer' ? transfer.simulate
    : simulationSource.kind === 'lending' ? lending.simulate
    : simulationSource.kind === 'solana-lending' ? solanaLending.simulate
    : simulationSource.kind === 'solana-perps' ? solanaPerps.simulate
    : simulationSource.kind === 'supply' ? supply.simulate
    // EXEC-01: "Simulate again" of a started liquidity run (an approval landed, nothing pending) refreshes that same run in place: the
    // confirmed approval is kept and only the remaining requests are reviewed again. A run with nothing landed starts a new simulation.
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a staged Uniswap position operation simulates exactly that operation (`uniswapPositionRequestOf`); the
    // Editor's "Refresh review" (C2) and "Simulate again" refresh the SAME run in place while nothing of it was sent and the owner is connected.
    : positionServed ? () => uniswapPositionRefreshInPlace(uniswapPosition.record, uniswapPosition.retired, connectedWallet.account)
      ? uniswapPosition.refresh() : uniswapPosition.simulate()
    : simulationSource.kind === 'uniswap-pool' ? () => uniswapRefreshInPlace(uniswapLiquidity.record, uniswapLiquidity.retired) ? uniswapLiquidity.refresh() : uniswapLiquidity.simulate()
    : simulationSource.kind === 'solana-composition' ? solanaComposition.simulate
    : simulationSource.kind === 'solana-pool' ? () => {
      // A previous run's operation is simulated again only while that run still belongs to exactly this workflow: a retired record (another
      // workflow, e.g. a new deposit at the same range) never turns a deposit into its withdrawal, collect or exit (flofi-workflow P2).
      const next = solanaPoolSimulation(stagedPosition, solanaPoolPrevious(solanaReview, solanaLiquidity.retired), runtimeWorkflow);
      return solanaLiquidity.simulate(next.operation, next.positionMint, next.partBps);
    }
    : simulationSource.kind === 'solana-swap' ? jupiter.simulate
    : simulationSource.kind === 'public' ? publicTestnet.simulate
    : simulationSource.kind === 'fork-swap' ? modeA.simulate
    : simulationSource.kind === 'delegated-swap' ? modeB.prepare
    : simulationSource.kind === 'composition' ? composition.prepare
    : openSimulationControls;
  const embeddedReview = <ReviewAuthorizationDetails workflowName={workflowName} workflow={runtimeWorkflow} context={context} source={simulationSource} authorization={authorization} wallet={reviewBinding.wallet} invalidWorkflow={Boolean(reviewError)} backToBuild={() => setTab('Build')}/>;
  // BUILD-FLOFI-MAINNET-PRODUCT-001: a test-network workflow (saved or handed off before FloFi became Mainnet-only) is never simulated, reviewed or
  // signed in the public product; the Canvas offers the owner's explicit rebuild on its mainnet instead.
  const testNetworkWorkflow = !workflowAllowed(state.workflow, activeNetworkScope());
  // BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001: a bridge whose receiving wallet is not resolved (none known, several to choose from, or the
  // account's wallets still loading) is not simulated; the Canvas, the Simulate stage and the chat all say which wallet is missing and on which
  // network. The store refuses the same before any sign-in, and the server keeps its own refusal: this gate only adds, it relaxes nothing.
  // A refresh of an existing run (after its approval) keeps the reviewed recipient on the server, so only a NEW simulation waits for it. Read only
  // when a destination issue exists (so the workflow holds its bridge): the check hashes the workflow, which an empty one (a reload) cannot be.
  const universalRefreshes = () => {
    try { return reuseUniversalRun(); }
    catch { return false; }
  };
  // Workflow review: an unavailable (or not yet answered) universal router is said first; the destination is asked only where it can be used.
  // BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: worded for the surface that shows it (the Editor has the Bridge card; /approve does not).
  // The embedded MCP approval (no "Open Canvas") never points at a Canvas it does not have.
  const destinationSurface: DestinationSurface = surface !== 'signing' ? 'editor' : onViewInFloFi ? 'approve' : 'approve-embedded';
  // The proposal whose automatic preparation /approve holds (see `destinationHoldsPreparation` below): its new reads do not continue by themselves.
  const destinationHeld = useRef<string | null>(null);
  const holdPreparation = () => { if (simulationSource.kind === 'universal') destinationHeld.current = state.workflow.workflowId; };
  const destinationIssueIn = (shown: 'EN' | 'PT', on: DestinationSurface = destinationSurface): string | null => {
    if (!(simulationSource.kind === 'universal' && universal.available && universal.availabilityKnown && universal.destinationIssue && universal.details
      && !universalRefreshes())) return null;
    const ecosystem = UNIVERSAL_NETWORKS[universal.details.destination].ecosystem === 'SOLANA' ? 'Solana' as const : 'EVM' as const;
    return translate(shown, destinationIssueMessage(universal.destinationIssue, on, destinationHeld.current === state.workflow.workflowId), universal.details.destinationLabel, ecosystem,
      translate(shown, destinationWalletPhrase(ecosystem)));
  };
  const destinationBlocked = destinationIssueIn(language === 'PT' ? 'PT' : 'EN');
  const conversationDestinationIssue = destinationIssueIn(language === 'PT' ? 'PT' : 'EN', 'approve-embedded');
  // The account's wallets are still being read for this bridge's destination: the chat says so once and continues by itself when they are.
  const destinationLoading = destinationBlocked && universal.destinationIssue === DESTINATION_ISSUE.LOADING && universal.details
    ? { network: universal.details.destinationLabel, reason: conversationDestinationIssue ?? destinationBlocked } : null;
  // What the owner can do about it where no Bridge card is shown (/approve): connect a wallet of the destination ecosystem (it only reads its
  // public address; nothing is signed) and, after a failed account read, read it again. Choosing or typing an address happens on the Canvas.
  const destinationEcosystemLabel = universal.details ? UNIVERSAL_NETWORKS[universal.details.destination].ecosystem === 'SOLANA' ? 'Solana' as const : 'EVM' as const : null;
  // A wallet connected here is the first one FloFi uses (session tier), so Connect also settles a choice between several wallets.
  const destinationActions = destinationBlocked && destinationEcosystemLabel && universal.destinationIssue !== DESTINATION_ISSUE.LOADING ? {
      // Wallet-execution review: the owner's own Connect or Try again holds the preparation at once (also while a wallet is still restoring),
      // so a destination resolved by it is simulated only when the owner chooses Simulate.
      connect: { label: destinationEcosystemLabel === 'Solana' ? 'Connect a Solana wallet' : 'Connect an EVM wallet',
        run: async () => { holdPreparation(); return destinationEcosystemLabel === 'Solana' ? Boolean(await jupiter.connect('solana:mainnet')) : Boolean(await connectedWallet.connect()); } },
      retry: universal.destinationIssue === DESTINATION_ISSUE.UNAVAILABLE ? () => { holdPreparation(); retryAccountWallets(); } : null, canvas: destinationSurface === 'approve' } : null;
  const signer = reviewBinding.wallet.account;
  const automationMismatch = autoPrepare && presentation && (!approvalWallet || !signer || !sameAccount(approvalWallet, signer));
  const simulationDisabled = Boolean(automationMismatch) || Boolean(destinationBlocked) || authoringIncomplete || approvalGate || testNetworkWorkflow || simulationSource.kind === 'unavailable' ||
    ('available' in simulationSource.state && simulationSource.state.available === false) ||
    ('info' in simulationSource.state && simulationSource.state.info?.available === false);
  // BUILD-SOLANA-TRANSFER-UX-001: a proposal loaded for one proven wallet is authorized by that same signer only. A different connected
  // account is never substituted: its simulation and Review would bind another owner, so the action waits for the right wallet.
  const simulationRequest = { workflow: state.workflow, runtime: runtimeWorkflow, signer, kind: simulationSource.kind, incomplete: Boolean(authoringIncomplete) };
  const currentSimulationRequest = useRef(simulationRequest);
  currentSimulationRequest.current = simulationRequest;
  // A call from a stale render (another workflow, runtime, signer or kind) starts nothing.
  // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (final wallet-execution review): the simulation FloFi starts by itself is non-interactive — the Router
  // and Transfer stores never open the wallet selector or ask for a sign-in then (their inline error instead); every other runtime's simulation is
  // read-only already. Only an explicit `{ quiet: true }` selects it (an event object passed by a click never does).
  const simulateQuietly = simulationSource.kind === 'transfer' ? () => transfer.simulate({ interactive: false })
    : simulationSource.kind === 'router' ? () => refreshBridgeAfterApproval(routerState.record, runtimeWorkflow, routerState.retired) ? routerState.refresh() : routerState.simulate({ interactive: false })
    // Decided when it runs, never while drawing: after a reload the run can be back before the Canvas it belongs to.
    : simulationSource.kind === 'universal' ? () => reuseUniversalRun() ? universal.refresh() : universal.simulate(bridgeAdoption, { interactive: false })
    : simulateRuntime;
  const simulateAgain = async (options?: { readonly quiet?: true }): Promise<void> => {
    if (automationMismatch) return;
    // P0 hotfix (execution continuity): a finished sequence has no step left to simulate; its last step is never simulated (or offered) again.
    if (sequence?.finished) return;
    const latest = currentSimulationRequest.current;
    if (latest.incomplete || latest.workflow !== simulationRequest.workflow || latest.runtime !== simulationRequest.runtime ||
      latest.signer !== simulationRequest.signer || latest.kind !== simulationRequest.kind) return;
    await Promise.resolve(options?.quiet === true ? simulateQuietly() : simulateRuntime());
  };
  const walletConnection = useWalletConnection(stepChain);
  const requiredSigningChain = !('retired' in simulationSource.state && simulationSource.state.retired) && authorization.chain
    || runtimeWorkflow.nodes.find(node => !node.actionType.startsWith('mock-'))?.chainId;
  const networkTarget = walletNetworkTarget(requiredSigningChain);
  // The proposal's own account: known before the run path is chosen (the FloFi Wallet check below joins it once it is).
  const accountIssueIn = (shown: 'EN' | 'PT') => approvalWallet && signer && !sameAccount(approvalWallet, signer)
    ? translate(shown, 'This proposal was loaded for {0}. Switch your wallet to that account to authorize it.', shortAccount(approvalWallet)) : null;
  const accountIssue = accountIssueIn(language === 'PT' ? 'PT' : 'EN');
  const canReadAcrossEvmNetworks = networkTarget?.ecosystem === 'evm' && (simulationSource.kind === 'universal' ||
    simulationSource.kind === 'public' && publicTestnet.catalogAvailable(requiredSigningChain ?? ''));
  // KAN-122: nothing is asked of the wallet once the steps are done.
  const settledRun = currentExecution(executionProgress), stepsDone = Boolean(sequence?.finished || settledRun && isFinalExecutionResult(settledRun) && ['complete', 'refunded'].includes(settledRun.state));
  // Nor while a later step's account holds the plan: another network would not let it go on.
  // KAN-20: a lone Solana Batch Payment card is reviewed and authorized only through the whole-workflow path, with the owner's Solana wallet on
  // Solana mainnet (it asks for that wallet itself): never a per-card "Switch to" action.
  const loneSolanaBatch = !sequence && solanaBatchWorkflow(state.workflow);
  const networkAction = !loneSolanaBatch && signer && !stepsDone && !depositHeld && requiredSigningChain && networkTarget && reviewBinding.wallet.chain !== requiredSigningChain &&
    (!canReadAcrossEvmNetworks || authorization.key && !reviewBinding.wallet.changed) ? {
    label: tr('Switch to {0}', networkTarget.label), labelIn: (shown: 'EN' | 'PT') => translate(shown, 'Switch to {0}', networkTarget.label), network: networkTarget.label, disabled: Boolean(simulationSource.state.busy || approvalGate || accountIssue),
    request: () => void walletConnection.switchNetwork(requiredSigningChain),
  } : undefined;
  const lifecycleState = { workflow: runtimeWorkflow, context, source: simulationSource, authorization: authorization,
    wallet: reviewBinding.wallet, execution: executionStart, progress: executionProgress, recovery: executionProgress.recovery,
    invalidWorkflow: Boolean(reviewError || authoringIncomplete || approvalGate || testNetworkWorkflow || accountIssue || autoPrepare && !approvalWallet) };
  const lifecycleControls = useExecutionControls(lifecycleState);
  const shownLive = lifecycleControls.live;
  const executionPhase: ApprovalExecutionPhase | null = !shownLive?.started ? null : !isFinalExecutionResult(shownLive) ? 'active'
    : shownLive.state === 'complete' || shownLive.state === 'refunded' ? shownLive.state : 'attention';
  useEffect(() => { onExecutionPhase?.(executionPhase); }, [executionPhase, onExecutionPhase]);
  // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: "Run workflow" — a multi-step Canvas workflow that has not started here, valid and simulated at its
  // current revision, starts the shared workflow run on /approve (the server re-reads and re-gates it). The revision whose simulation last made it
  // ready is kept so an edit after the simulation says so; an open proposal on /approve and the signing surface never offer it.
  const canvasAction = projectCanvasAction(lifecycleControls.current, lifecycleControls);
  const runSimulated = Boolean(sequence) && (canvasAction.kind === 'approve' || canvasAction.kind === 'execute');
  const [runSimulation, setRunSimulation] = useState<{ readonly workflowId: string; readonly revision: number } | null>(null);
  useEffect(() => { if (runSimulated) setRunSimulation({ workflowId: state.workflow.workflowId, revision: state.workflow.revision }); },
    [runSimulated, state.workflow.workflowId, state.workflow.revision]);
  // P01 (BUILD-FLOFI-PRODUCT-RELIABILITY-003): collected fees go step by step, where each bridge says which collection it sends (`editorWorkflowStrategy` refuses the whole run).
  const sendsCollected = sendsCollectedFees(state.workflow);
  const editorRun = editorRunReadiness({
    sequence: sequence && !sendsCollected && !approvalSlot && !autoPrepare && surface === 'workspace' ? { steps: sequence.steps.length, cursor: sequence.cursor, completed: sequence.completed.length,
      finished: sequence.finished } : null,
    restoring: Boolean(sequenceRestore), started: Boolean(currentExecution(executionProgress)) || executionProgress.started || executionStart.started,
    invalid: Boolean(lifecycleState.invalidWorkflow || state.error), issue: sequenceIssue, lifecycle: canvasAction.kind, busy: Boolean(simulationSource.state.busy),
    revision: state.workflow.revision, simulatedRevision: runSimulation?.workflowId === state.workflow.workflowId ? runSimulation.revision : null });
  // P0 workflow execution: a multi-step Canvas workflow runs as ONE workflow run, reviewed once and authorized with the lowest-friction mechanism
  // the owner's wallet really supports (an EIP-5792 atomic batch where it reports one), in place. The per-step sequence stays only as the explicit
  // fallback when the whole-workflow Review says a step needs its own flow (and why), or when this deployment does not offer it.
  // A finished run of another workflow holds back only a step-by-step sequence, never a single card; anything not final still does (`localExecutionHolds`),
  // except a run of an unrelated workflow (detached after "Create new workflow") with no owner-wallet request left in flight: its bridge delivery is
  // only being observed and reconciled, which conflicts with nothing this wallet signs (`unfinishedRunHolds`).
  // P06 (BUILD-FLOFI-PRODUCT-FIX-008): the previous workflow of this conversation never decides how its next one runs: a detached run holds a sequence back
  // exactly as it holds a single card back, only while it is unfinished (`unfinishedRunHolds`).
  const localSequenceStarted = localExecutionHolds({ current: Boolean(currentExecution(executionProgress)), started: executionProgress.started && !executionProgress.detached,
    unfinished: unfinishedRunHolds(executionProgress),
    recorded: executionStart.started, sequence: sequence ?? null });
  // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: ONE EVM financial card whose action FloFi's user-funded execution groups build (a catalog swap, a
  // certified Router bridge, a transfer, an Aave supply / borrow / repay / withdraw) runs through the SAME whole-workflow path as a multi-step
  // workflow: one Authorize, ONE wallet confirmation (an atomic batch with any exact approval folded in, only where the allowance is short), then
  // automatic reconciliation. Only where the deployment's database accepts one-step runs (the hook's availability); otherwise, and whenever its
  // Review shows the card cannot run as one confirmation, the card keeps its own flow exactly as before.
  // V2-UX-TRANSFERS-002: a Send carrying a private message keeps the transfer's own flow, which keeps the message with its run before the wallet
  // opens (and confirms it from that run once reconciled); a Send without one is unchanged.
  const sendWithMessage = soleAction.length === 1 && soleAction[0]!.actionType === 'asset.transfer'
    && Boolean(transferMessageOf(messageDrafts.get(transferMessageKey(state.workflow.workflowId, soleAction[0]!.nodeId)) ?? ''));
  // V2-UX-TRANSFERS-002: a message written in a chat request goes to that request's Send once it is on the Canvas (the only step, without one yet).
  const soleSendKey = soleAction.length === 1 && soleAction[0]!.actionType === 'asset.transfer' ? transferMessageKey(state.workflow.workflowId, soleAction[0]!.nodeId) : null;
  useEffect(() => { if (soleSendKey) claimPendingChatMessage(soleSendKey); }, [soleSendKey, state.workflow.revision]);
  const singleCardRun = !sequence && soleAction.length === 1 && !universalBridgeDetails(soleAction[0]!) && SINGLE_CARD_RUNTIMES.includes(runtime.kind ?? '') && soleAction[0]!.chainId.startsWith('eip155:')
    && !compositionWorkflow(state.workflow) && !sendWithMessage;
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (WS02): ONE Batch Payment card has no per-card flow: it always runs as the shared workflow run of its
  // payments (one atomic group), exactly like a multi-step sequence.
  // BUILD-BITCOIN-WALLET-005 (P04): except in Bitcoin, where it is one transaction on the native BTC card.
  const batchPaymentRun = !sequence && soleAction.length === 1 && isBatchPaymentNode(soleAction[0]!) && !bitcoinTransfer;
  const workflowRunHere = useEditorWorkflowRun({ conversationId: conversationBinding?.id, workflow: state.workflow, evmAccount: connectedWallet.account,
    // KAN-20: a Solana Batch Payment is reviewed and signed with the Solana wallet connected on Solana mainnet (Phantom or Solflare), as reported.
    solanaAccount: solanaSession?.chain === 'solana:mainnet' ? solanaSession.account.address : null, solanaWallet: solanaSession?.wallet.name ?? null, single: singleCardRun,
    enabled: (Boolean(sequence) || singleCardRun || batchPaymentRun) && !sendsCollected && !approvalSlot && !autoPrepare && surface === 'workspace' && !sequenceRestore && !localSequenceStarted });
  // A single card goes back to its own flow when its Review is not one grouped interaction, refuses the batch, or could not answer at all
  // (`singleCardFallsBack`); a started run of it always stays here.
  const singleCardReview = singleCardRun ? workflowRunHere.review : null;
  const singleCardFallback = singleCardRun && singleCardFallsBack({ ...workflowRunHere, review: singleCardReview });
  // The whole-workflow path is primary until its Review shows this workflow must run step by step (it cannot be grouped, the RPC cannot simulate
  // it, or the path cannot run here); a safety refusal keeps it primary, so the workflow is fixed before anything runs (a started run always is).
  // A run of this workflow (started here, or followed after a reload) always dominates: whatever the deployment's availability answers (an expired
  // account session, before the answer arrives), the workflow is never offered again through its per-step or own-card path.
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (FE-BATCH-04): ONE Batch Payment card has no per-card flow, so in the Editor it always shows this path's
  // action: closed with the reason while the path cannot simulate it here (no account session, runs off, the answer pending, a Review that cannot run
  // it as one atomic approval), and never another runtime's Simulate (it is never split into separate transfers).
  const batchPaymentHere = batchPaymentRun && !approvalSlot && !autoPrepare && surface === 'workspace';
  const batchRunBlocked = batchPaymentHere ? batchPaymentRunBlocked(workflowRunHere) : null;
  const groupedPrimary = workflowRunHere.started || batchPaymentHere || workflowRunHere.available && !workflowRunHere.stepByStep && !singleCardFallback;
  const fundingPlan = Boolean(sequence && !sequence.finished && !sequence.completed.length) && !approvalSlot && !autoPrepare && surface === 'workspace' && state.workflow.nodes.some(exactAmount);
  // Incident 9 (`domain/flofi-wallet-bridge.ts`): a bridge FloFi Wallet cannot bind to a reviewed run is named before Simulate, never at its request.
  const floFiBridgeIssue = floFiWalletBridgeIssue({ kind: simulationSource.kind, signerIsFloFiWallet: Boolean(signer && usesFloFiWallet(signer)), chains: workflowChains(state.workflow.nodes as SemanticWorkflow['nodes']),
    groupedRun: groupedPrimary, executing: Boolean(currentExecution(executionProgress)), ecosystem: networkTarget?.ecosystem,
    laterSteps: sequence && !sequence.finished ? sequence.steps.slice(sequence.cursor + 1).map((step, index) => ({ kind: sequenceKinds[sequence.cursor + 1 + index] ?? null, chainId: step.chainId })) : [] });
  const walletIssueIn = (shown: 'EN' | 'PT') => accountIssueIn(shown) ?? (floFiBridgeIssue ? translate(shown, floFiBridgeIssue) : null);
  const walletIssue = walletIssueIn(language === 'PT' ? 'PT' : 'EN');
  // A single card back on its own flow shows only that flow (its own Review and wording): never the whole-workflow Review or a second primary action
  // beside it (final frontend-ux review). A started run of it always stays shown.
  const groupedShown = workflowRunHere.visible && !singleCardFallback;
  // A single card that falls back to its own flow right after its Review continues there at once (read-only: its own fresh simulation, which never
  // opens the wallet selector or a sign-in: `simulateQuietly`). The owner's Simulate click already asked for it; a flow whose simulation needs a
  // wallet sign-in (the Router without a session, the universal Router) waits for the owner's own click.
  // P06: so does a sequence whose whole-workflow Review answers that it runs step by step (a bridge between its steps, a wallet that cannot group them). Nothing went on with that press
  // before: the page stood without a simulation until a second one.
  const simulationPlan = `${state.workflow.workflowId}:${state.workflow.revision}:${connectedWallet.account ?? ''}:${solanaSession?.account.address ?? ''}`;
  const stepsFallback = Boolean(sequence && !sequence.finished && sequence.cursor === 0 && !sequence.completed.length) && !fundingPlan && workflowRunHere.available && workflowRunHere.stepByStep && !workflowRunHere.started;
  const singleFallbackKey = (singleCardFallback && (singleCardReview || workflowRunHere.error)) || (stepsFallback && (workflowRunHere.review || workflowRunHere.error)) ? simulationPlan : null;
  /** The plan whose "Simulate workflow" its owner pressed on the whole-workflow path: its own flow may then ask for the sign-in that simulation needs, as the same press on it would. */
  const simulatePressed = useRef<string | null>(null);
  const singleFallbackSimulated = useRef<string | null>(null);
  /** The owner's own press of that Simulate, for this plan and these wallets. It is over once they leave the stage, a wallet or a network is asked for first, or its Review answers for the whole workflow. */
  const reviewPressed = () => { simulatePressed.current = simulationPlan; singleFallbackSimulated.current = null; return workflowRunHere.startReview(); };
  const pressOver = tab !== 'Simulate' || workflowRunHere.grouped || Boolean(walletIssue || networkAction);
  useEffect(() => { if (pressOver) simulatePressed.current = null; }, [pressOver]);
  useEffect(() => {
    // Also a press made while that was already so: it does not wait for a network switched later.
    if (pressOver && singleFallbackKey) simulatePressed.current = null;
    if (!singleFallbackKey || singleFallbackSimulated.current === singleFallbackKey) return;
    if (walletIssue || networkAction || simulationDisabled || !actionable || lifecycleState.invalidWorkflow) return;
    if (canvasAction.kind !== 'simulate' || canvasAction.disabled || simulationSource.state.busy) return;
    const pressed = simulatePressed.current === singleFallbackKey;
    // The chat continues a sequence it reviews by itself.
    if (stepsFallback && !pressed) return;
    if (!pressed && (simulationSource.kind === 'universal' || !connectedWallet.account)) return;
    if (!pressed && simulationSource.kind === 'router' && routerState.session?.account?.toLowerCase() !== connectedWallet.account!.toLowerCase()) return;
    singleFallbackSimulated.current = singleFallbackKey; simulatePressed.current = null;
    void simulateAgain(pressed ? undefined : { quiet: true });
  }, [singleFallbackKey, walletIssue, Boolean(networkAction), simulationDisabled, lifecycleState.invalidWorkflow, canvasAction.kind, canvasAction.disabled,
    simulationSource.state.busy, simulationSource.kind, routerState.session?.account, connectedWallet.account]);
  // A single card's run that completed and reconciled is kept as this workflow's executed first step (as its own flow's run is), so an action added
  // afterwards is its own next step, never a repeat of this one. Its delivery is what the run reconciled for the card's output asset.
  const groupedSingleRun = singleCardRun || !sequence && soleAction.length === 1 ? workflowRunHere.run : null;
  // FE-BATCH-02: a lone Batch Payment's run is its N payments: completed with exactly this card's N steps, every one reconciled (`loneCardRunVerdict`), and
  // (below, as for a single card) authorized for exactly this workflow and revision, it is this workflow's executed step exactly like a single card's, so a
  // card added afterwards never includes the same payments again. The server proves the run's hash when it restores the record (`editorSingleRunRecord`).
  const loneBatchDone = useMemo(() => Boolean(batchPaymentRun && groupedSingleRun && groupedSingleRun.state === 'COMPLETED'
    && loneCardRunVerdict(groupedSingleRun, state.workflow) === 'RECONCILED'), [batchPaymentRun, groupedSingleRun, state.workflow]);
  const groupedSingleDone = Boolean(groupedSingleRun && groupedSingleRun.state === 'COMPLETED' && (batchPaymentRun ? loneBatchDone
    : groupedSingleRun.stepCount === 1 && groupedSingleRun.steps[0]?.state === 'RECONCILED') && workflowRunHere.authorizedFor?.workflowId === state.workflow.workflowId
    && workflowRunHere.authorizedFor.revision === state.workflow.revision);
  const groupedSingleDelivered = groupedSingleDone ? deliveredByRun(groupedSingleRun!.steps[0]?.outcome?.received ?? [], stepAssets(soleAction[0]!).output) : null;
  useEffect(() => {
    // The wallet that executed it is the run's own (its group's fee payer: the run's bound EVM wallet), never whatever is connected now.
    if (groupedSingleDone && groupedSingleRun) recordExecutedAction({ received: groupedSingleDelivered, runKey: groupedSingleRun.approvalId, kind: 'workflow-run',
      owner: executedRunOwner(groupedSingleRun.groups[0]?.feePayer) });
  }, [groupedSingleDone, groupedSingleDelivered, groupedSingleRun?.approvalId, recordExecutedAction]);
  // P0 workflow execution (production 2026-11-08, OWNER_STATE_CHANGED_REVIEW_REQUIRED after the USDC approval): on an owner-bound network
  // (Arbitrum One, Ethereum) a swap's Review binds the exact approval transaction, so once THIS run's own approval reconciled the swap needs its own
  // fresh, read-only Review. FloFi prepares it at once — exactly as the chat already does — instead of sending the owner back to "Simulate"; the
  // Canvas action then reads "Authorize in wallet" for the swap (one click, the wallet's own confirmation). Nothing is signed or sent by it.
  // MASTER-003 P06: not while the accepted Review also bound that exact swap and still stands: "Continue to swap" is then the owner's one click, also after a
  // click that could not start. Once it ran out or something it bound changed, the fresh Review comes as before.
  const continuation = executionContinuation({ progress: executionProgress });
  const ownerBoundContinuation = Boolean(continuation?.approval && simulationSource.kind === 'public'
    && (simulationSource.state as { run?: { quote?: { ownerReview?: unknown } } | null }).run?.quote?.ownerReview);
  const requotedContinuation = useRef<string | null>(null), renews = renewsAfterApproval(canvasAction, publicTestnet);
  useEffect(() => {
    if (!continuation || !ownerBoundContinuation || requotedContinuation.current === continuation.key) return;
    // "Continue to swap" under a Review of the approval alone can never start an owner-bound swap (its begin is refused): the fresh Review comes first.
    if (!renews || simulationSource.state.busy) return;
    requotedContinuation.current = continuation.key;
    void simulateAgain();
  }, [continuation?.key, ownerBoundContinuation, renews, simulationSource.state.busy]);
  // A proposal opened from a chat, MCP client or channel prepares its own fresh, read-only simulation as soon as it is loaded for that signer:
  // once per workflow revision and signer, never during or after a recorded run of this workflow, never retried automatically, and nothing is
  // accepted or signed. BUILD-CHAT-E2E-001: the final run of another workflow (the previous step of a multi-step run) does not count.
  const actionable = state.workflow.nodes.some(node => !node.actionType.startsWith('mock-'));
  // P0 hotfix (execution continuity, production 2026-11-12: after the Swap the UI returned to Simulate and the owner had to Review + Execute again).
  // A step-by-step workflow whose earlier step completed (its run final, its delivery proven) and whose next step has not started CONTINUES in the
  // Execute view: the next step's read-only simulation runs at once (only for a handover this visit's own run made; after a reload the owner
  // starts it), and its fresh per-step confirmation is presented inline ("Step 2 of 2", what it spends and receives, one action that accepts that
  // step's own Review and opens its wallet request on the owner's click). The stage never switches to Simulate, and nothing is signed or sent.
  const workflowSurface = !approvalSlot && !autoPrepare && surface === 'workspace';
  const sequenceContinuing = Boolean(workflowSurface && sequence && !sequence.finished && sequence.completed.length > 0 && !liveStep);
  const sequenceFinishedIdle = Boolean(workflowSurface && sequence?.finished && !liveStep);
  // A finished sequence has nothing left to simulate: its simulate control is closed and says why (its last step is never offered again).
  const sequenceDone = Boolean(sequence?.finished);
  const sequenceDoneReason = sequence?.finished ? tr('All {0} steps completed.', sequence.steps.length) : null;
  const continueKey = sequenceContinuing && sequence ? `${state.workflow.workflowId}:${sequence.cursor}` : null;
  const asksForSignIn = simulationSource.kind === 'universal' ? !universal.signedIn
    : simulationSource.kind === 'router' && (!routerState.session || routerState.session.account.toLowerCase() !== connectedWallet.account?.toLowerCase());
  const autoContinued = useRef<string | null>(null);
  useEffect(() => {
    if (!continueKey || handedOver.current !== continueKey || autoContinued.current === continueKey) return;
    if (!signer || sequenceIssue || sequenceRestore || walletIssue || networkAction || simulationDisabled || !actionable || lifecycleState.invalidWorkflow) return;
    if (canvasAction.kind !== 'simulate' || canvasAction.disabled || simulationSource.state.busy) return;
    // A Router step simulates only for a signed-in wallet session: without one its simulation would open a wallet sign-in request, which only
    // the owner's own click may start (the inline action), never FloFi by itself. The universal Router asks for the same sign-in, unless its source
    // wallet already proved itself in this page.
    if (asksForSignIn) return;
    autoContinued.current = continueKey;
    void simulateAgain({ quiet: true });
  }, [continueKey, signer, sequenceIssue, Boolean(sequenceRestore), walletIssue, Boolean(networkAction), simulationDisabled, actionable, lifecycleState.invalidWorkflow, canvasAction.kind, canvasAction.disabled, simulationSource.state.busy,
    simulationSource.kind, asksForSignIn]);
  // One progress truth for the whole workflow (Execute, the FloFi Assistant and the Dashboard read these same numbers). A workflow one runtime
  // serves as a whole already counts its own steps in its run; a step-by-step workflow is counted here, over all of its steps.
  const stepPrepared = Boolean(authorization.key && !simulationSource.state.busy && (canvasAction.kind === 'approve' || canvasAction.kind === 'execute'));
  // P0 hotfix (FIX 2, production 2026-11-13: Swap RECONCILED, Bridge "Not started" with no reason): the next step's refused simulation is shown.
  const stepRefusal = sequenceContinuing && !simulationSource.state.busy && simulationSource.state.error ? inCoinOf(stepChain, simulationError(simulationSource.state.error, simulationSource.kind)) : null;
  const workflowProgress = sequence ? workflowProgressView({ sequence: sequencePresentation, live: liveStep, prepared: stepPrepared, refusal: stepRefusal }) : null;
  // P09: an order prepared for another wallet (it was switched meanwhile) is not what this wallet would sign: none of its values are shown beside it.
  const continuingOrder = 'record' in simulationSource.state ? simulationSource.state.record as unknown : null;
  const orderOwner = payerByRecord(simulationSource.kind, continuingOrder);
  const continuationReview = sequenceContinuing && !(orderOwner && signer && !sameAccount(orderOwner, signer)) ? projectSimulation(runtimeWorkflow, context, simulationSource) : null, continuationSimulation = continuationReview?.steps[0] ?? null;
  const continuationStep = sequence && sequencePresentation ? sequencePresentation.steps[sequence.cursor] ?? null : null;
  const previousStep = sequence && sequence.cursor > 0 && sequencePresentation ? sequencePresentation.steps[sequence.cursor - 1] ?? null : null;
  const soleReceipt = soleRestore?.completed ? completedRun(soleRestore.completed) : null;
  const executeContinuation: SequenceContinuation | null = sequenceFinishedIdle && sequence && sequencePresentation ? {
    current: sequence.steps.length, total: sequence.steps.length, action: sequencePresentation.steps.at(-1)?.action ?? 'Action', network: sequencePresentation.steps.at(-1)?.network ?? '',
    receipts: sequence.completed.flatMap((step, index) => { const run = completedRun(step), live = run && visibleReceipt({ receipt: run }, receiptWallets); return live ? [{ number: index + 1, live }] : []; }),
    spends: null, receives: null, previous: null, status: 'COMPLETED', reason: null }
    : sequenceContinuing && sequence && continuationStep ? { current: sequence.cursor + 1, total: sequence.steps.length, action: continuationStep.action, network: continuationStep.network,
      spends: continuationSimulation && continuationSimulation.input !== '—' ? continuationSimulation.input : continuationStep.funding?.bound ?? continuationStep.amount,
      reduced: continuationStep.funding?.reduced && continuationStep.funding.bound ? { from: continuationStep.funding.from, bound: continuationStep.funding.bound, cap: continuationStep.funding.cap } : null,
      receives: continuationSimulation?.result ?? null, payer: continuationSimulation?.destination ? signer : null,
      recipient: continuationSimulation?.destination ? { address: continuationSimulation.destination, own: Boolean(continuationSimulation.destinationOwned) } : null, priceImpact: continuationSimulation?.details.find(({ label }) => label === 'Price impact')?.value ?? null,
      cautions: continuationReview?.warnings.flatMap(({ message }) => RISK_WARNINGS.has(message) ? [message] : []) ?? [],
      previous: previousStep && previousStep.state !== 'SETTLING' ? { number: previousStep.number, delivered: previousStep.delivered } : null,
      // Workflow review: the destination blocks only a new simulation; a Review that can still be authorized is READY, not "blocked".
      status: simulationSource.state.busy || canvasAction.processing ? 'SIMULATING' : sequenceIssue || sequenceRestore || walletIssue || networkAction
        || destinationBlocked && canvasAction.kind === 'simulate' ? 'BLOCKED'
        : (canvasAction.kind === 'approve' || canvasAction.kind === 'execute') && !canvasAction.disabled ? 'READY' : 'SIMULATE',
      reason: sequenceIssue ?? walletIssue ?? (networkAction ? tr('Switch your wallet to {0} to continue with this step.', networkAction.network) : null)
        ?? (canvasAction.kind === 'simulate' ? destinationBlocked : null)
        ?? (simulationSource.state.error ? inCoinOf(stepChain, simulationError(simulationSource.state.error, simulationSource.kind)) : null) } : null;
  // BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001 (security and wallet-execution reviews): a universal bridge whose receiving wallet was missing
  // here is not prepared by itself once it resolves (a connected wallet, Try again, a recovered read): its simulation may ask the source wallet
  // to sign in, so the owner chooses Simulate. A proposal that arrived with its destination already resolved is prepared as before.
  const destinationHold = destinationHoldsPreparation({ kind: simulationSource.kind, held: destinationHeld.current, key: state.workflow.workflowId,
    // MCP review: a session wallet still restoring silently (it will resolve the destination by itself) never holds the preparation either.
    blocked: Boolean(destinationBlocked) && Boolean(approvalWallet) && !approvalGate && universal.destinationIssue !== DESTINATION_ISSUE.LOADING
      && !connectedWallet.restoring && !jupiter.restoring });
  destinationHeld.current = destinationHold.held;
  const preparedAfterDestination = destinationHold.holds;
  const prepareKey = !bitcoinTransfer && !bitcoinBridge && autoPrepare && approvalWallet && !approvalGate && !walletIssue && signer && actionable && !authoringIncomplete && !simulationDisabled && !currentExecution(executionProgress)
    && !preparedAfterDestination
    ? `${state.workflow.workflowId}:${state.workflow.revision}:${restorationEpoch}:${signer}:${reviewBinding.wallet.chain}:${connectedWallet.revision}:${jupiter.revision}` : null;
  const preparedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!prepareKey || preparedFor.current === prepareKey || simulationSource.state.busy) return;
    preparedFor.current = prepareKey;
    if (authorization.key && !reviewBinding.wallet.changed && !('retired' in simulationSource.state && simulationSource.state.retired)) return;
    if (surface !== 'signing') setTab('Simulate');
    void simulateAgain();
  // A proposal that arrived while its runtime was busy gets its one preparation when that request settles.
  }, [prepareKey, simulationSource.state.busy]);
  // UX-004: after a final result, start a genuinely clean workflow in Build. Only workflow-scoped state resets (canvas, drafts, proposal,
  // selection, name, Review binding, notices, Copilot conversation); the wallet connection, sign-in session and preferences are untouched.
  const [workflowEpoch, setWorkflowEpoch] = useState(0);
  function resetForNewWorkflow() {
    // APPV2 (conversation history): with a conversation identity given by the presentation, a new workflow from scratch is a new conversation.
    planRead.current++;
    conversationBinding?.renew();
    createNewWorkflow(); setWorkflowName('Your Workflow'); selectAction(null); setSaveNotice(null); setShowVerification(false); setAutomateCanvas(false);
    setWorkflowEpoch(epoch => epoch + 1);
  }
  function startNewWorkflow() { resetForNewWorkflow(); setTab('Build'); }
  /**
   * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the Dashboard's position actions PREPARE the workflow — the owner's choice is committed as
   * MANAGE_LIQUIDITY_POSITION and staged — and open the Editor. Nothing is simulated, reviewed or signed here. A workflow with other steps is
   * never rewritten silently: the owner explicitly starts a new workflow for the position (`fresh`).
   */
  /** What such a plan states says something of the position it is about, which is the person's own (`state/derived-amounts.ts`). */
  const heldPosition = <T extends ReturnType<NonNullable<typeof stageLiquidityPosition>>>(staged: T): T => { if (staged.ok) planOfPosition({ workflow: staged.expected, context }); return staged; };
  const [queuedPosition, setQueuedPosition] = useState<{ readonly choice: LiquidityPositionChoice; readonly pool: LiquidityPositionPoolInput; readonly from: string } | null>(null);
  function prepareLiquidityPosition(choice: LiquidityPositionChoice, pool: LiquidityPositionPoolInput, fresh = false): string | null {
    if (!stageLiquidityPosition) return 'LIQUIDITY_POSITION_UNAVAILABLE';
    if (fresh) { setQueuedPosition({ choice, pool, from: state.workflow.workflowId }); resetForNewWorkflow(); return null; }
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001 (Editor integration): a workflow being executed or checked is never changed under its run, and one with
    // other steps (a deposit, another position, a swap…) is replaced only after the owner explicitly starts a new workflow for this position.
    const refusal = positionPreparationRefusal(state.workflow, choice, editingPaused);
    if (refusal) return refusal;
    const result = heldPosition(stageLiquidityPosition(choice, pool));
    if (!result.ok) return result.error;
    setTab('Build');
    return null;
  }
  useEffect(() => {
    if (!queuedPosition || state.workflow.workflowId === queuedPosition.from || !stageLiquidityPosition) return;
    setQueuedPosition(null);
    if (heldPosition(stageLiquidityPosition(queuedPosition.choice, queuedPosition.pool)).ok) setTab('Build');
  }, [queuedPosition, state.workflow.workflowId]);
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Dashboard's Kamino Lend / Jupiter Lend position actions, exactly as the liquidity ones: the owner's
   * choice (bound to that position's protocol, market and address) is authored as one step on the Canvas and the Editor opens; nothing is
   * simulated, reviewed or signed here. A workflow being executed is never changed, and one with other steps only after the owner starts a new one.
   */
  const [queuedLending, setQueuedLending] = useState<{ readonly choice: SolanaLendingInput; readonly from: string } | null>(null);
  function prepareLendingPosition(choice: SolanaLendingInput, fresh = false): string | null {
    if (!stageLendingPosition) return 'LENDING_POSITION_UNAVAILABLE';
    if (fresh) { setQueuedLending({ choice, from: state.workflow.workflowId }); resetForNewWorkflow(); return null; }
    const refusal = lendingPositionPreparationRefusal(state.workflow, editingPaused);
    if (refusal) return refusal;
    const result = heldPosition(stageLendingPosition(choice));
    if (!result.ok) return result.error;
    setTab('Build');
    return null;
  }
  useEffect(() => {
    if (!queuedLending || state.workflow.workflowId === queuedLending.from || !stageLendingPosition) return;
    setQueuedLending(null);
    if (heldPosition(stageLendingPosition(queuedLending.choice)).ok) setTab('Build');
  }, [queuedLending, state.workflow.workflowId]);
  /**
   * BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F): the sidebar's and the Dashboard's "New workflow". The same clean start as "Create new
   * workflow" (new identity; Canvas, selection, proposal, Review binding and Copilot conversation reset; wallet connection and sign-in kept),
   * opening on Chat with an empty request. It cancels nothing: a run already submitted keeps being observed and stays in the Dashboard/History.
   */
  function startNewChatWorkflow() {
    // Already a clean workspace (untouched Canvas, no run on it, no proposal, nothing the owner said — the conversation always opens with FloFi's
    // own introduction): nothing to reset — repeated clicks never mint
    // identities, and a request the owner is still typing in Chat stays.
    if (!conversationBinding && !canvasRestoring && isPristineDraft(state.workflow) && !currentExecution(executionProgress) && !executionProgress.started && !proposal && !conversation.messages.some(message => message.role === 'you')) { setTab(BUILD_ENTRY); return; }
    resetForNewWorkflow(); setTab(BUILD_ENTRY); setEntryDraft('');
  }
  // BUILD-FLOFI-PRODUCT-UX-001: informational Beta Mainnet notice only; it gates nothing. Omitted from the compact signing surface.
  const betaNotice = <><p className="beta-notice" role="note">{tr("FloFi Beta Mainnet — Real funds are enabled. Review every transaction before signing.")}</p>
    {/* BUILD-FLOFI-FLIGHT-001: after "Board now" on /board, a ready Review asks the server for the person's boarding pass. */}
    <FlightBoarding readyKey={authorization.ready ? authorization.key : null} workflowId={state.workflow.workflowId}/></>;
  const unavailableReason = simulationDisabled || !actionable || lifecycleState.invalidWorkflow ? simulationUnavailableReason({ incomplete: Boolean(authoringIncomplete || reviewError || !actionable),
    unsupported: testNetworkWorkflow || simulationSource.kind === 'unavailable', walletRequired: !signer || Boolean(approvalGate || autoPrepare && !approvalWallet),
    providerUnavailable: 'available' in simulationSource.state && simulationSource.state.available === false || 'info' in simulationSource.state && simulationSource.state.info?.available === false,
    availabilityChecking: 'availabilityKnown' in simulationSource.state && simulationSource.state.availabilityKnown === false,
    error: simulationSource.state.error, staleQuote: lifecycleControls.view.expiresAt !== null && Date.now() >= lifecycleControls.view.expiresAt }) : null;
  const soleRestoreIssue = soleRestore ? restoreIssueIn(language === 'PT' ? 'PT' : 'EN') : null;
  const simulationReason = sequenceIssue ?? soleRestoreIssue ?? destinationBlocked ?? unavailableReason;
  /** The same reason in a given language (the chat's messages follow the interface language; `unavailableReason` is a catalog key). */
  const simulationReasonIn = (shown: 'EN' | 'PT') => sequenceIssueIn(shown) ?? (soleRestore ? restoreIssueIn(shown) : null) ?? destinationIssueIn(shown) ?? (unavailableReason ? translate(shown, unavailableReason) : null);
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, A2/B2): the whole-workflow Review is this workflow's simulation (read-only: every step together, nothing
  // signed or sent). "Simulate workflow" on Create opens Simulate and runs it there (the same `startReview`), where the owner reads the result
  // before "Review operation" opens Execute; no authorization language on Create. A started run keeps "Open workflow progress" (Execute).
  const groupedReviewExpired = Boolean(workflowRunHere.review?.validUntil && Date.parse(workflowRunHere.review.validUntil) <= Date.now());
  // P03: "Simulate workflow" with a ready Canvas draft: the draft was applied by that click; the simulation starts once the workflow contains it,
  // exactly as the Simulate stage's own control would start it (the whole-workflow Review, or this step's simulation), with no second click.
  const [simulateAfterDraft, setSimulateAfterDraft] = useState(false);
  const groupedRunOpen = Boolean(workflowRunHere.started);
  // A completed run stays this workflow's result until the owner drafts something new on it: then the draft is what Simulate is for.
  const groupedRunFollowed = groupedRunOpen && !(draftToSimulate && workflowRunHere.run?.state === 'COMPLETED');
  // Base's reference swap (USDC and WETH) is served by the owner-wallet runtime or, where one runs, by the local engine: two answers of this deployment
  // choose. Until both are here another runtime stands in, and a simulation started on it is left behind, unsaid, when the choice arrives: the press waits.
  const referenceUnanswered = !publicTestnet.availabilityKnown || publicTestnet.catalogAvailable(BASE_MAINNET.chain) && info === null && modeA.infoError === null;
  const runtimeUndecided = referenceUnanswered
    && selectOwnerRuntime(runtimeWorkflow, { ...runtimeSignals, baseReferenceServed: !runtimeSignals.baseReferenceServed }).kind !== runtime.kind;
  // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: the wallet this browser remembers answers a moment after the page opens (at most `WALLET_RESTORE_TIMEOUT_MS`). A press made before
  // that failed for want of a wallet, the failure left with the wallet's arrival, and nothing had simulated: it waits for that answer too, and runs once.
  const stepsOnSolana = state.workflow.nodes.some(node => node.chainId?.startsWith('solana:')), stepsOnEvm = state.workflow.nodes.some(node => node.chainId?.startsWith('eip155:'));
  const walletReturning = stepsOnEvm && !connectedWallet.account && (connectedWallet.restoring || connectedWallet.busy) || stepsOnSolana && !solanaSession && jupiterWallet.restoring;
  const checkingSimulation = walletReturning || runtimeUndecided || workflowRunHere.availability?.known === false || 'availabilityKnown' in simulationSource.state && simulationSource.state.availabilityKnown === false;
  const startSimulation = authoringIncomplete || checkingSimulation ? null
    : groupedPrimary ? workflowRunHere.canReview && !groupedRunOpen && !batchRunBlocked ? () => reviewPressed() : null
    : fundingPlan || sequenceRestore || walletIssue || networkAction || simulationDisabled || !actionable || sequenceDone || lifecycleState.invalidWorkflow || simulationSource.state.busy
      || canvasAction.kind !== 'simulate' || canvasAction.disabled ? null : () => simulateAgain();
  const simulationStart = useRef(startSimulation); simulationStart.current = startSimulation;
  const canStartSimulation = startSimulation !== null;
  useEffect(() => {
    if (!simulateAfterDraft || !canStartSimulation) return;
    // Only after every runtime has retired what it held for the workflow before the draft.
    const timer = setTimeout(() => { const start = simulationStart.current; if (start) { setSimulateAfterDraft(false); void start(); } }, 50);
    return () => clearTimeout(timer);
  }, [simulateAfterDraft, canStartSimulation, state.workflow]);
  const asksFirst = !authoringIncomplete && !checkingSimulation && !canStartSimulation && Boolean(walletIssue || networkAction || !signer && !simulationSource.state.busy);
  // The click asks for this simulation only: leaving the stage, or anything the stage asks for first (a wallet, a network), ends it.
  useEffect(() => {
    if (!simulateAfterDraft) return;
    if (tab !== 'Simulate' || asksFirst) { setSimulateAfterDraft(false); return; }
    // While the page still asks whether this network can simulate, the click waits for that answer, however slow it is: it is never dropped unsaid.
    if (checkingSimulation) return;
    const timer = setTimeout(() => setSimulateAfterDraft(false), 5_000);
    return () => clearTimeout(timer);
  }, [simulateAfterDraft, tab, asksFirst, checkingSimulation]);
  const simulateDraft = () => { setTab('Simulate'); setSimulateAfterDraft(true); };
  const stepSwap = simulationSource.kind === 'public' ? swapProfile(stepChain) : null;
  const stepNeedsWallet = !engineering && sequence && !signer && networkTarget && actionable && !simulationDisabled && !sequenceDone && !currentExecution(executionProgress)
    && (simulationSource.kind !== 'public' || authorization.key || stepSwap && ownerBoundSwapReview(stepSwap));
  // Execute keeps the wallet prerequisite in the same action slot as Simulate, Refresh and Authorize.
  const stepWalletAction = (inExecute: boolean) => stepNeedsWallet ? <div className="canvas-lifecycle-control">
    <button type="button" data-lifecycle-action="connect-wallet" className={inExecute ? 'primary' : 'secondary'} onClick={() => void walletConnection.connect()}>
      {tr(networkTarget.ecosystem === 'solana' ? 'Connect a Solana wallet' : 'Connect an EVM wallet')}</button>
    {walletConnection.notice && <p role="status">{tr(...walletConnection.notice)}</p>}
  </div> : null;
  const executeWalletAction = canvasAction.kind === 'simulate' && !simulationSource.state.busy ? stepWalletAction(true) : null;
  const groupedAction = <div className="canvas-lifecycle-control editor-run-control">
    {/* A single card shows no workflow-run note (final frontend-ux review): its one action is followed like the card's own flow. */}
    {groupedRunFollowed && !singleCardRun && <p className="canvas-sequence-note" role="note">{tr('This workflow runs as one workflow run: follow it in Execute.')}</p>}
    <WorkflowButton type="button" className="primary" forward={groupedRunFollowed} aria-busy={workflowRunHere.phase === 'reviewing' || simulateAfterDraft || undefined} data-lifecycle-action="workflow-run"
      onMouseDown={draftToSimulate ? keepField : undefined}
      disabled={(!groupedRunFollowed && Boolean(simulateHeld || batchRunBlocked || simulateAfterDraft)) || ['reviewing', 'authorizing', 'proving', 'wallet', 'confirming'].includes(workflowRunHere.phase)}
      onClick={() => {
        if (groupedRunFollowed) { setTab('Execute'); return; }
        // P06: what the page still asks (whether this can run here) delays the press, and never drops it.
        if (authoringIncomplete || walletReturning || !workflowRunHere.canReview) { simulateDraft(); return; }
        setTab('Simulate');
        if (!workflowRunHere.review || groupedReviewExpired) void reviewPressed();
      }}>
      {tr(groupedRunFollowed ? 'Open workflow progress' : workflowRunHere.phase === 'reviewing' || simulateAfterDraft ? 'Simulating workflow…' : 'Simulate workflow')}</WorkflowButton>
    {!groupedRunFollowed && simulateHeld && <p role="status">{tr(heldReason)}</p>}
    {!groupedRunFollowed && !simulateHeld && batchRunBlocked && <p role="status">{tr(batchRunBlocked)}</p>}
  </div>;
  // A bridge's record opens only with its own wallet's session: the owner's press connects that wallet, then asks for its sign-in (a message, never a
  // transaction) and shows the run itself. Every other record is read without one.
  const heldBridge = sequenceRestore?.status !== 'UNVERIFIED' ? null : sequenceRestore.kind === 'universal' ? { connected: Boolean(universal.owner), signedIn: universal.signedIn, connect: universal.connect, signIn: universal.signIn, open: universal.open }
    : sequenceRestore.kind === 'router' ? { connected: true, signedIn: Boolean(routerState.session), connect: routerState.signIn, signIn: routerState.signIn, open: routerState.open } : null;
  const recheckRun = async (restore: NonNullable<typeof sequenceRestore>) => {
    // KAN-126: the record is read first, for the account's wallets too. The wallet is asked to sign in only when nothing else opens that record, or when
    // that record will not end by itself (this browser may hold a result it never reported).
    const read = await restore.retry();
    if (read.settled || !heldBridge) return;
    if (read.signIn && !heldBridge.connected) return heldBridge.connect();
    if (read.signIn && !heldBridge.signedIn) await heldBridge.signIn();
    if (heldBridge.signedIn || read.signIn) await heldBridge.open(restore.runKey);
    if (read.signIn) await restore.retry();
  };
  // BUILD-FLOFI-UFA-004: a plan that several balances pay for runs as one workflow run, which holds them from its start (`workflow-runs/funding-reservation.ts`). Its steps are never signed one by one here,
  // where nothing would keep another plan from taking the same money. On the approval page each one still has its own simulation, Review and signature.
  const fundingAction = <div className="canvas-lifecycle-control editor-run-control"><FundingRunAction workflow={state.workflow} wallets={{ evm: connectedWallet.account, solana: solanaSession?.account.address ?? null }} steps={sequence?.steps.length ?? 0} pageWide={surface === 'workspace' && Boolean(presentation)}
    readiness={{ offered: true, ready: !lifecycleState.invalidWorkflow && !state.error && !simulateHeld, reason: lifecycleState.invalidWorkflow || state.error ? 'Fix the workflow on the Canvas before running it.' : simulateHeld ? heldReason : null }}/></div>;
  const simulateActionFor = (note: string | null, options: { readonly stay?: boolean; readonly inExecute?: boolean; readonly labelFor?: (action: CanvasAction) => string } = {}) => groupedPrimary ? groupedAction : fundingPlan ? fundingAction : sequenceRestore ? <div className="canvas-lifecycle-control sequence-restore-control">
      {/* The state and its answer, nothing else (owner, 2026-12-22). */}
      <p role="status">{sequenceRestore.status === 'CHECKING' ? tr('Checking status…') : sequenceRestore.status === 'COMPLETED' ? tr('Execution completed') : sequenceRestore.refund ? tr(REFUND_NOTICE[sequenceRestore.refund]) : tr('Step {0} not confirmed', sequenceRestore.step)}</p>
      {/* KAN-126: only its record releases a step (`releasedByRecord`): the page never asks a person to say that something was not sent. */}
      {sequenceRestore.status === 'UNVERIFIED' && <button type="button" onClick={() => void recheckRun(sequenceRestore)}>{tr('Check status')}</button>}
    </div>
    : walletIssue ? <div className="canvas-lifecycle-control"><p role="status">{walletIssue}</p><button type="button" onClick={() => void walletConnection.connect()}>{tr('Use another wallet')}</button></div>
    : networkAction ? <div className="canvas-lifecycle-control"><button type="button" className="primary canvas-network-switch" disabled={networkAction.disabled} onClick={networkAction.request}>{networkAction.label}</button>{walletConnection.notice && <p role="status">{tr(...walletConnection.notice)}</p>}</div>
    : options.inExecute && executeWalletAction ? executeWalletAction : <>
      <CanvasLifecycleAction {...lifecycleState} controls={lifecycleControls} workflowName={workflowName}
        simulationDisabled={simulationDisabled || !actionable || sequenceDone} simulationReason={sequenceDoneReason ?? simulationReason} sequenceNote={note}
        simulate={() => { if (runtimeUndecided && !options.stay || walletReturning && !options.inExecute) { simulateDraft(); return; } if (!options.stay) setTab('Simulate'); return simulateAgain(); }} onExecute={() => setTab('Execute')} labelFor={options.labelFor}
        draft={draftToSimulate ? simulateDraft : undefined} starting={simulateAfterDraft}/>
      {!options.inExecute && stepWalletAction(false)}
    </>;
  const simulateAction = simulateActionFor(sequenceNote);
  // P0 hotfix (execution continuity): in Execute, a step-by-step workflow (its run, or its next step) and an owner-bound swap's approval → swap
  // continuation continue in place: a fresh simulation asked for here stays in Execute (never the Simulate stage), and a finished workflow
  // offers only "Create new workflow" (never a simulation of its last step again).
  const inlineExecute = sequenceContinuing || Boolean(liveStep && (sequence || ownerBoundContinuation));
  const executeAction = sequenceFinishedIdle ? <button type="button" className="primary execute-new-workflow" onClick={startNewWorkflow}>{tr('Create new workflow')}</button>
    : inlineExecute && !fundingPlan && !sequenceRestore && !walletIssue && !networkAction ? executeWalletAction ??
      <CanvasLifecycleAction {...lifecycleState} controls={lifecycleControls} workflowName={workflowName}
        simulationDisabled={simulationDisabled || !actionable || sequenceDone} simulationReason={sequenceDoneReason ?? simulationReason} sequenceNote={sequenceContinuing ? null : sequenceNote}
        simulate={() => simulateAgain()} onExecute={() => setTab('Execute')}/>
    : simulateActionFor(sequenceNote, { inExecute: true });
  // BUILD-FLOFI-CONVERSATIONAL-001: the chat lives here, above the stage switch, so Build, Simulate and Execute share one conversation. It reaches
  // the same lifecycle the Canvas CTA uses (this Simulate, these controls); on /approve it keeps its earlier proposal-only behaviour.
  // BUILD-FLOFI-CHAT-E2E-FIX-002: amounts typed on Canvas cards and never applied block every simulation. The chat names each one (step, action,
  // typed value) and applies or discards it only on the owner's explicit answer, through the same card actions the Canvas uses.
  const orderedActions = composerActions(state.workflow);
  const pendingEdits: PendingEdit[] = [
    ...Object.entries(amountInputs).filter(([id]) => id !== actionSetup?.id).map(([id, value]) => {
      const index = orderedActions.findIndex(node => node.nodeId === id), node = orderedActions[index];
      const card = node ? composerSummary(state.workflow, node, context) : null;
      const selection = cryptoSelections[id], symbol = selection?.from ?? card?.amount.split(' ').slice(1).join(' ');
      return { nodeId: id, step: index + 1, action: card?.action ?? 'Action', value: `${value}${symbol ? ` ${symbol}` : ''}`,
        draft: actionReviewValue(null, id, value, bridgeNetworkInputs[id], selection, recipientInputs[id]) };
    }),
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (FE-BATCH-01): a Batch Payment draft (the card being set up, or an edit of a saved step) is an unapplied
    // edit like any other: named by the chat, applied or discarded only on the owner's answer, through the card's own Apply / Cancel.
    ...Object.entries(batchDrafts).map(([id, draft]) => {
      const index = orderedActions.findIndex(node => node.nodeId === id), total = batchPaymentDraftTotal(draft);
      return { nodeId: id, step: index >= 0 ? index + 1 : orderedActions.length + 1, action: 'Batch Payment',
        value: total !== null ? `${total} ${draft.asset}` : `${draft.payments.map(p => p.amount.trim() || '—').join(' + ')}${draft.asset ? ` ${draft.asset}` : ''}`,
        draft: JSON.stringify(draft), ...index < 0 ? { setup: true as const } : {} };
    }),
    // KAN-130: the card being set up is a step still to complete. It is no edit of the plan, so discarding an edit never takes it out.
    ...actionSetup ? [{ nodeId: actionSetup.id, step: orderedActions.length + 1, action: setupSummary(actionSetup, context).action, setup: true as const,
      empty: actionSetup.action !== 'pool' && !(Number(actionSetup.amount) > 0),
      value: setupSummary(actionSetup, context).amount, draft: actionReviewValue(actionSetup, actionSetup.id, undefined) }] : []];
  const resolveEdit = (nodeId: string, apply: boolean): string | null => {
    if (!pendingEdits.some(edit => edit.nodeId === nodeId)) return 'This edit is no longer pending.';
    if (!apply && pendingEdits.some(edit => edit.nodeId === nodeId && edit.setup)) return null;
    if (batchDrafts[nodeId]) { if (apply) return applyBatchDraft ? applyBatchDraft(nodeId) : 'This edit is no longer pending.'; discardBatchDraft?.(nodeId); return null; }
    if (apply) return commitCanvasAmount(nodeId);
    cancelCanvasAmount(nodeId);
    return null;
  };
  // Any sign that part of this workflow ran or may have run: a live or started execution, a sequence step done or restored, a whole-workflow run,
  // or actions already executed. The footer and the chat's blocker explanation then never say "Nothing was sent".
  const workflowStarted = Boolean(currentExecution(executionProgress)) || executionProgress.started && !executionProgress.detached || executionStart.started || localSequenceStarted
    || Boolean(sequenceRestore) || Boolean(sequence && (sequence.completed.length > 0 || sequence.finished)) || Boolean(workflowRunHere.run || workflowRunHere.started)
    || executedActions.executed > 0;
  // APPV2 (re-review flofi-workflow 1): what Repeat reads — only this workflow's own evidence. A runtime store keeps the finished run of ANOTHER
  // workflow (`executionProgress.started`, and the local-sequence hold built on it), which must not stop Repeat from simulating a plan that never
  // ran; `currentExecution` and `executionStart` already set such a run aside.
  // While a stored run is still being checked nothing is known yet: Repeat waits for the answer (nothing can be simulated meanwhile).
  const repeatStarted = Boolean(currentExecution(executionProgress)) || executionStart.started || Boolean(sequenceRestore && sequenceRestore.status !== 'CHECKING')
    || Boolean(sequence && (sequence.completed.length > 0 || sequence.finished)) || Boolean(workflowRunHere.run || workflowRunHere.started) || executedActions.executed > 0;
  // BUILD-FLOFI-PRODUCT-FIX-010 (P08): the stage follows the workflow. Its last step removed while Simulate or Execute was shown leaves nothing to simulate or review: back to Create.
  // What says that it ran belongs to its steps and leaves with them, so what was known while it had them is what counts.
  const mayHaveRun = repeatStarted || Boolean(sequenceRestore), hadSteps = useRef({ actionable, ran: false });
  useEffect(() => {
    const { current: had } = hadSteps, ranNow = mayHaveRun || workflowStarted || editingPaused;
    hadSteps.current = { actionable, ran: ranNow };
    if (stageOnceEmptied(tab, { emptied: had.actionable && !actionable, ran: had.ran || ranNow }) === 'Build') setSection('Build');
  });
  // P0 approved UX (board 07): the blocker the chat explains on "explain / why? / não entendi" — the same projection the blocker panel shows.
  const blockerView = (() => {
    // The whole-workflow Review's own native-fee shortfall (prepared before any run exists): its numbers, for the same owner.
    const runRefusal = workflowRunHere.review?.refusal;
    if (runRefusal?.evidence && !workflowRunHere.run && !workflowRunHere.started && !workflowRunHere.unloaded) return { title: runRefusal.evidence.unit === 'lamports' ? 'Not enough SOL for the network fee' : 'Not enough ETH for the network fee', message: 'Your wallet does not hold enough of the network\'s native token for this request.',
      owner: workflowRunHere.review!.owner, feeShortfall: runRefusal.evidence };
    if (simulationSource.state.busy) return null;
    const view = projectSimulation(runtimeWorkflow, context, simulationSource);
    if (view.status !== 'blocked') return null;
    const presented = simulationStatusPresentation(view, Boolean(reviewError), false);
    return { title: presented.label, message: simulationReason ?? presented.message, owner: reviewBinding.wallet.account, feeShortfall: null, started: workflowStarted,
      messageIn: (shown: 'EN' | 'PT') => simulationReasonIn(shown) ?? translate(shown, presented.message) };
  })();
  const liveExecution = currentExecution(executionProgress);
  // BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the execution the Canvas cards show, from the records this shell already follows — the whole-workflow
  // run this tab authorized for this exact workflow revision, else the step-by-step sequence, else the current runtime's lifecycle. No request is
  // made for it; a record of another workflow or revision colors nothing (`domain/canvas-execution.ts`). Kept by value, so the cards re-render only
  // when a step's state changes.
  const ownWorkflowRun = workflowRunHere.started ? workflowRunHere.run : null;
  // FE-BATCH-03: each card in run order with the run steps it is (a Batch Payment card: its payments), from the composition the run executes.
  // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P07): with what each card delivers, so a reconciled step shows the amount its record proved.
  const runOrder = useMemo(() => ownWorkflowRun ? canvasRunOrder(state.workflow).map(card => {
    const node = state.workflow.nodes.find(item => item.nodeId === card.nodeId), assets = node ? stepAssets(node) : null;
    return assets ? { ...card, output: assets.output, ownerReceives: assets.ownerReceives } : card;
  }) : [], [Boolean(ownWorkflowRun), state.workflow]);
  const canvasExecutionShown = shellCanvasExecution(state.workflow, { run: ownWorkflowRun, order: runOrder,
    authorizedFor: workflowRunHere.authorizedFor, unrecorded: workflowRunHere.unrecorded, live: liveStep,
    // KAN-163: a one-action workflow opened again after it ran shows its card as done, as a finished sequence does.
    sequence: sequence ?? (soleRestore?.completed && soleAction[0] ? { steps: [{ nodeId: soleAction[0].nodeId, ...stepAssets(soleAction[0]) }], cursor: 0, completed: [soleRestore.completed], finished: true } : null), held: sequenceRestore && sequenceRestore.status !== 'COMPLETED' ? { step: sequenceRestore.step - 1, open: sequenceRestore.open } : null });
  // Execution UX regression fixes: a single card's reconciled whole-workflow run shows the amount the run proved delivered on the card, in place of
  // the estimate from before execution (the per-card flows carry it from their own evidence, `lifecycleNodeExecution`).
  const singleNode = soleAction.length === 1 ? soleAction[0]! : null, singleOutput = singleNode ? stepAssets(singleNode).output : null;
  const singleReceived = groupedSingleDelivered && singleOutput ? simulationAmount(groupedSingleDelivered, singleOutput.decimals) : null;
  const singleShown = singleNode ? canvasExecutionShown?.nodes[singleNode.nodeId] : undefined;
  const canvasExecutionNow = canvasExecutionShown && singleNode && singleShown && singleReceived && singleShown.visual === 'done' && canvasExecutionShown.key.startsWith('run:')
    ? { ...canvasExecutionShown, nodes: { ...canvasExecutionShown.nodes, [singleNode.nodeId]: { ...singleShown,
      received: { amount: singleReceived, unit: null, label: stepAssets(singleNode).ownerReceives ? 'You received' as const : 'Delivered' as const } } } } : canvasExecutionShown;
  useEffect(() => { setReceipts(new Map()); }, [receiptScope]);
  useEffect(() => {
    if (!stepDone && !stepEarly || !liveStep || !stepRunKey || !stepOwner || !sequence || awaitingDelivery) return;
    const key = JSON.stringify([receiptScope, stepOwner, sequence.current.nodeId, stepRunKey]);
    // A bridge that hands over early keeps what it sent; the rest of it goes on in the background.
    const steps = stepDone ? liveStep.steps : liveStep.steps.map(step => ({ ...step, operations: step.operations.filter(operation => operation.state === 'confirmed') }));
    setReceipts(previous => previous.has(key) ? previous : new Map(previous).set(key, { ...liveStep, steps }));
  }, [receiptScope, stepDone, Boolean(stepEarly), stepOwner, stepRunKey, awaitingDelivery, sequence?.cursor]);
  const canvasExecutionKey = canvasExecutionNow ? JSON.stringify(canvasExecutionNow) : null;
  const canvasExecution = useMemo(() => canvasExecutionNow, [canvasExecutionKey]);
  // Locked while the wallet is being asked (every prompting phase, the first Authorize included) or while this workflow's own run is open and
  // moving (PENDING / RUNNING / ATTENTION) or HALTED and still resumable (Resume runs the reviewed workflow, so the Canvas must not drift from it),
  // read from the run itself — never a phase left behind once it ended. A final run never locks it. The
  // chat's edits follow the same lock (`editingPaused` on the conversation bridge).
  const runOpen = Boolean(workflowRunHere.run && (['PENDING', 'RUNNING', 'ATTENTION'].includes(workflowRunHere.run.state)
    || workflowRunHere.run.state === 'HALTED' && workflowRunHere.run.resumable === true));
  // Final workflow review: this workflow's own run, stored in this browser but not loaded yet (before its first status read, or until the owner signs in
  // again), also locks it: an edit then could never be reconciled with what the run executed. "Forget this workflow in this browser" releases it.
  const runUnloaded = workflowRunHere.started && workflowRunHere.unloaded;
  const editingPaused = Boolean(['authorizing', 'proving', 'wallet', 'confirming', 'confirm-update'].includes(workflowRunHere.phase) || runOpen
    || runUnloaded || liveExecution && !isFinalExecutionResult(liveExecution));
  // BUILD-FLOFI-PRODUCT-FIX-008 (P06): one conversation, several independent workflows. The chat asks where this one stands before a new operation, and
  // leaves it in place: the plan is kept in Saved plans, where it is opened again (a run alone does not keep its plan), and only what this shell
  // holds about it is cleared. Its runs, their observation and their recovery stay under its own identity; the conversation is the same one.
  const standing = workflowStanding({ live: liveExecution, asking: workflowRunHere.unrecorded || ['authorizing', 'proving', 'wallet', 'confirming', 'confirm-update'].includes(workflowRunHere.phase), open: runOpen || Boolean(runUnloaded),
    paused: editingPaused, runState: workflowRunHere.run?.state ?? null, runSigned: Boolean(workflowRunHere.run?.steps.some(step => step.state === 'RECONCILED') || workflowRunHere.run?.groups.some(group => group.signed || ['AUTHORIZED', 'SUBMITTED', 'UNCERTAIN', 'RECONCILED'].includes(group.state))
      || [workflowRunHere.run, ...workflowRunHere.run?.steps ?? [], ...workflowRunHere.run?.groups ?? []].some(item => item?.code === 'WALLET_BATCH_OUTCOME_UNKNOWN')),
    stepsLeft: sequence ? !sequence.finished && sequence.cursor < sequence.steps.length - 1 : state.workflow.nodes.length > 1 && !workflowRunHere.run,
    finished: Boolean(sequence?.finished) || actionDone || groupedSingleDone || soleRestore?.status === 'COMPLETED', continuing: Boolean(sequence && sequence.completed.length > 0) || sequenceRestore?.status === 'UNVERIFIED' });
  /** The only wallet this workflow was shown with on this page (null once there were two): who ran it, where no record of its execution names the wallet. */
  const shownWith = useRef<{ readonly id: string; readonly owners: ReadonlySet<string> }>({ id: '', owners: new Set() });
  if (shownWith.current.id !== state.workflow.workflowId) shownWith.current = { id: state.workflow.workflowId, owners: new Set(owner ? [owner.address] : []) };
  else if (owner && !shownWith.current.owners.has(owner.address)) shownWith.current = { id: shownWith.current.id, owners: new Set([...shownWith.current.owners, owner.address]) };
  /** Kept only in the library of a wallet that ran it, never of another one connected meanwhile. Whether it was kept. */
  const keepWorkflow = async () => {
    const recorded = [...sequence?.completed.map(step => step.owner) ?? [], workflowRunHere.run ? executedRunOwner(workflowRunHere.run.groups[0]?.feePayer)
      : simulationSource.kind === 'universal' ? executedRunOwner((stepRecord as { owner?: string | null } | null)?.owner) : ownerByRecord(simulationSource.kind, stepRecord)].filter(Boolean);
    return Boolean(owner && (recorded.length ? recorded.includes(owner.address) : shownWith.current.owners.size === 1) && await library.keep(state.workflow as SemanticWorkflow, workflowName, standing === 'OPEN' || standing === 'WALLET'));
  };
  /** Whether another workflow may take the place of the one on the Canvas now (null), or why not. */
  const canvasOpening = () => openingRefusal({ executing: editingPaused, standing, steps: composerActions(state.workflow).length > 0, settingUp: Boolean(actionSetup || batchSetup || queuedSetups.length) });
  function leaveWorkflow() {
    planRead.current++;
    setWorkflowName('Your Workflow'); selectAction(null); setSaveNotice(null); setShowVerification(false); setAutomateCanvas(false); setTab('Build');
  }
  /**
   * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03): a workflow the server prepared for a Guardian, a position or an alert starts as a NEW workflow with its one command, and Build opens on it. The command
   * is checked before anything is replaced; nothing is simulated, reviewed or signed here. Refused while this workflow is being executed or is not finished (`openingRefusal`), and for any wallet
   * but the one it was built for. The plan of one that ran to its end is kept beside its record, as the chat does.
   */
  function openPreparedWorkflow({ command, collection, owner: { namespace, address } }: Parameters<GuardianOpener['open']>[0]): string | null {
    const refusal = canvasOpening();
    if (refusal) return refusal;
    const connected = namespace === 'solana' ? solanaSession?.account.address === address : connectedWallet.account?.toLowerCase() === address.toLowerCase();
    if (!connected) return 'WALLET_SESSION_REQUIRED';
    if (!startChatWorkflow(emptyPreparedWorkflow(collection), command).ok) return 'GUARDIAN_PREPARE_STEP_UNSUPPORTED';
    if (conversationBinding && standing === 'ENDED') void keepWorkflow();
    conversationBinding?.renew();
    leaveWorkflow(); setWorkflowEpoch(epoch => epoch + 1); openCanvas();
    return null;
  }
  /**
   * What the chat may do with the person's saved plans and with the wallets of this page. The same operations as the Canvas's Save, the Saved plans page and the wallet selector, each saying what
   * became of it. A plan is asked for by the wallet it is saved under, so one connected meanwhile is never written to; whether opening one would take the place of unfinished work is said first
   * (`opening`), and nothing here decides to lose it.
   */
  const libraryOf = (who: WorkflowOwner) => [library, pageLibrary][[owner, pageOwner].findIndex(item => item?.namespace === who.namespace && item.address === who.address)] ?? null;
  const planGone = { ok: false, code: 'WALLET_CHANGED' } as const;
  /** The name shown on the Canvas follows only while the same plan is there. */
  const namedHere = async (id: string, work: Promise<PlanOutcome>): Promise<PlanOutcome> => {
    const request = planRead.current, done = await work;
    if (done.ok && request === planRead.current && id === state.workflow.workflowId) setWorkflowName(done.name);
    return done;
  };
  const accountShell: AccountShell = {
    plans: { owner: pageOwner ?? null, items: pageLibrary.list?.items ?? null, error: pageLibrary.error, loading: pageRestoring || pageLibrary.loading || library.loading, opening: canvasOpening(),
      canvas: { id: state.workflow.workflowId, name: workflowName === 'Your Workflow' ? null : workflowName, steps: orderedActions.length, settingUp: Boolean(actionSetup || batchSetup || queuedSetups.length), incomplete: Boolean(authoringIncomplete),
        // The list holds the newest ones: one that is not in it is known not to be saved only when there are no more.
        owner, saved: library.list?.items.some(item => item.saved && item.workflowId === state.workflow.workflowId) || (owner && library.list?.hasMore !== false ? null : false) },
      save: name => namedHere(state.workflow.workflowId, library.store(state.workflow as SemanticWorkflow, name)),
      rename: (who, id, name) => namedHere(id, libraryOf(who)?.rename(id, name) ?? Promise.resolve(planGone)),
      name: setWorkflowName,
      copy: (who, id, name, copyId) => libraryOf(who)?.copy(id ?? state.workflow as SemanticWorkflow, name, copyIdFor(id ?? state.workflow.workflowId, copyId)) ?? Promise.resolve(planGone),
      keep: () => standing === null ? owner ? library.keep(state.workflow as SemanticWorkflow, workflowName, true) : Promise.resolve(false) : keepWorkflow(),
      open: async (who, id) => { const from = libraryOf(who); if (!from) return false; settleRepeat(); const opened = await reopenWorkflow(id, from); if (opened) openCanvas(); return opened; },
      prepare: requestRepeat, startNew: startNewChatWorkflow, change: (who, id, action) => libraryOf(who)?.changeHistory(id, action) ?? Promise.resolve(planGone) },
    // P05: the Canvas's own proof (never the page wallet's): it answers for exactly the wallet the plan belongs to, or for none.
    verify: (who, current) => owner && owner.namespace === who.namespace && sameAccount(owner.address, who.address) ? proof.ensureAutomationOwner(who.address, current) : Promise.resolve(false),
    connect: ecosystems => walletConnection.connect(ecosystems ? { ecosystems } : {}), navigate: path => navigate?.(path), notifications: { owner: pageOwner ?? null, proof: pageProof, restoring: pageRestoring },
  };
  const guardianOpener: GuardianOpener = { wallets: { evm: connectedWallet.account, solana: solanaSession?.account.address ?? null }, open: openPreparedWorkflow };
  // BUILD-FLOFI-AUTOMATION-CANVAS-001: the Canvas's Automation card acts for the wallet the Automations page acts for (`pageOwner`), through the
  // same server operations; it reads nothing until a card is on the Canvas.
  const canvasAutomation = useCanvasAutomationController({ session: JSON.stringify([pageProof.accountKey, pageProof.proven, pageProof.proofRevision]), checking: pageProof.checking, workflow: state.workflow, dispatch: dispatchCardEdit,
    editing: id => amountInputs[id] !== undefined || Boolean(cryptoSelections[id] || proposal?.authoringId === id || (proposal && 'nodeId' in proposal.command && proposal.command.nodeId === id)),
    owner: pageOwner, enabled: automationsReady && surface === 'workspace', paused: editingPaused,
    visible: tab === 'Build' && !secondaryRoute && !dashboardRoute });
  const addAutomation = canvasAutomation.available && !canvasAutomation.paused ? () => {
    canvasAutomation.add(null);
    openCanvas();
    setTab('Build');
  } : undefined;
  // BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): while editing is paused, the Canvas header states the execution's own status (from the same
  // authoritative lifecycle Execute and the Assistant read), never the authoring state that invites a new simulation.
  const canvasRunStatus = !editingPaused ? null : liveExecution && !isFinalExecutionResult(liveExecution) ? liveExecution.label
    : ['authorizing', 'proving', 'wallet', 'confirming', 'confirm-update'].includes(workflowRunHere.phase) ? 'Waiting for your authorization'
    : workflowRunHere.run && ['ATTENTION', 'HALTED'].includes(workflowRunHere.run.state) ? 'Execution needs attention'
    // Before its first status read answers: loading; once a read could not load it (e.g. the sign-in expired): what the run panel offers.
    : runUnloaded ? workflowRunHere.error ? 'Load workflow progress' : 'Loading…' : 'Execution in progress';
  // BUILD-FLOFI-PRODUCT-FIX-005 (P01): the status pulses only while FloFi itself is still working — a live request in flight, or this workflow's
  // run waiting for its reconciliation — never while the owner is asked to act and never once the result is final.
  const canvasRunProcessing = Boolean(canvasRunStatus) && (liveExecution && !isFinalExecutionResult(liveExecution) ? executionProcessing(liveExecution)
    : canvasRunStatus === 'Execution in progress' && workflowRunHere.run?.state === 'RUNNING' && workflowRunHere.run.nextAction === 'WAITING_FOR_RECONCILIATION');
  const chatSurface = presented || !approvalSlot && !autoPrepare && surface === 'workspace';
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (KAN-25 §8.1): the Review the chat itself starts runs with the Chat's server-issued initiation
  // reference presented (`state/chat-initiation.ts`), so its run is recorded as Web Chat; the Editor's own controls never present it.
  const chatSimulate = () => chatInitiated(() => simulateAgain());
  // BUILD-FLOFI-PRODUCT-FIX-010 (P12): the whole-workflow path has its own simulation, the one "Simulate workflow" runs. The chat starts that same one, in the same
  // stage, instead of naming the button that does; what holds the button holds the chat, with its reason.
  const wholeHeld = !groupedPrimary || workflowRunHere.started ? null : authoringIncomplete ? heldReason : checkingSimulation || !workflowRunHere.canReview ? 'Checking whether simulation is available on this network…' : null;
  const wholeReview = !groupedPrimary || workflowRunHere.started ? null : { ...wholeReviewStatus(workflowRunHere), open: () => setTab('Execute'),
    start: walletIssue || batchRunBlocked || wholeHeld ? null : () => { setTab('Simulate'); return chatInitiated(() => workflowRunHere.startReview()); } };
  const account = useCopilotAccount({ scope: conversationScope, conversation: conversationBinding?.id ?? String(workflowEpoch), shell: accountShell, addFunds: addFunds === 'OFFERED' });
  const conversation = useFlofiConversation({ owner, epoch: workflowEpoch, direct: chatSurface, conversation: chatSurface ? conversationBinding : null, selectedWallet: conversationBinding ? chosenWallet : null,
    interfaceLanguage: language === 'PT' ? 'PT' : 'EN',
    // HOTFIX-P1-CHAT-RECOVERY: where the Editor keeps its Canvas (/app), this tab also keeps the signed-in account's conversation per workflow.
    // BUILD-FLOFI-CONVERSATION-HISTORY-001: a conversation with its own identity (V2) is never copied to this tab's storage: it is kept in the
    // account only when the person chose so, and otherwise forgotten on reload (and the /app copies of this tab are left as they were).
    persist: editorPersistencePath(pathname) && !(chatSurface && conversationBinding), accountScope: conversationScope,
    // The chat reviews, confirms and follows the workflow its runtime serves (a sequence's current step); it edits the canonical workflow itself.
    // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (owner decision 5): each step of an Editor sequence is its own execution, so its Review's fee line is
    // THAT step's fee (charged or not, with its reason) — never the whole workflow's, as if the independent steps were one fee-bearing execution.
    bridge: { workflow: runtimeWorkflow, feeWorkflow: sequence || platformFeeCharged(simulationSource) ? runtimeWorkflow : state.workflow,
      feeCollection: platformFeeCharged(simulationSource), feeNotCollected: reviewedPlatformFee(simulationSource)?.notCollected ?? null, context, source: simulationSource, authorization, wallet: reviewBinding.wallet, progress: executionProgress,
      invalidWorkflow: lifecycleState.invalidWorkflow, simulate: chatSimulate, sending: { evm: connectedWallet.account, solana: solanaSession?.account.address ?? null }, controls: lifecycleControls, networkAction: fundingPlan && !groupedPrimary || workflowRunHere.started ? undefined : networkAction, sequence: sequencePresentation,
      // FIX-07: the same invariant as the auto-continue effect — these runtimes' simulations may open a wallet request, so only the owner starts them.
      manualSimulation: asksForSignIn,
      // BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: the destination's wallets are still being read (the chat waits and resumes by itself).
      destinationLoading,
      destinationWalletAction: destinationActions ? { ...destinationActions.connect, retry: destinationActions.retry } : null,
      pendingEdits, resolveEdit, runtimeChecking: runtimeChecking || walletReturning || depositHeld?.why === 'CHECKING', walletNetwork: reviewBinding.wallet.chain ? shellChainLabel(reviewBinding.wallet.chain) : null, networkError: walletConnection.error, networkErrorNotice: walletConnection.notice,
      wholeReview,
      simulationBlocked: (fundingPlan && !groupedPrimary ? FUNDING_RUNS_WHOLE : null) ?? walletIssue ?? batchRunBlocked ?? (groupedPrimary ? workflowRunHere.started ? 'This workflow runs as one workflow run: follow it in Execute.' : wholeHeld
        : simulationDisabled || !actionable || lifecycleState.invalidWorkflow ? conversationDestinationIssue
          ?? simulationReason ?? 'Simulation is not available for this workflow.' : null),
      // P0 hotfix (locale contract): the same reason in either language, so the chat's message follows the interface language.
      simulationBlockedIn: shown => (fundingPlan && !groupedPrimary ? translate(shown, FUNDING_RUNS_WHOLE) : null) ?? walletIssueIn(shown) ?? (batchRunBlocked ? translate(shown, batchRunBlocked) : null) ?? (groupedPrimary
        ? workflowRunHere.started ? translate(shown, 'This workflow runs as one workflow run: follow it in Execute.') : wholeHeld && translate(shown, wholeHeld)
        : simulationDisabled || !actionable || lifecycleState.invalidWorkflow ? destinationIssueIn(shown, 'approve-embedded')
          ?? simulationReasonIn(shown) ?? translate(shown, 'Simulation is not available for this workflow.') : null),
      connectWallet: () => void walletConnection.connect(), account, startNewWorkflow, standing, ...conversationBinding ? { keepWorkflow, leaveWorkflow } : {}, perps: solanaPerps, executedActions, mayHaveRun, continuable: Boolean(sequence?.finished) || actionDone || groupedSingleDone || soleRestore?.status === 'COMPLETED', blocker: blockerView, editingPaused,
      workflowProgress,
      // BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: this workflow's own whole-workflow run, so the chat confirms its outcome once from the run's record.
      workflowRun: { run: ownWorkflowRun, phase: workflowRunHere.phase, error: workflowRunHere.error, owner: workflowRunHere.review?.owner ?? ownWorkflowRun?.groups[0]?.feePayer ?? null } } });
  // The reference is the signed-in account's (none without an account session); refreshed in the background as the person talks to the chat.
  const personTurns = conversation.messages.filter(message => message.role === 'you').length;
  useEffect(() => { if (chatSurface && conversationScope) void ensureChatInitiation(Date.now(), conversationScope); else forgetChatInitiation(); },
    [chatSurface, conversationScope, personTurns]);
  // BUILD-FLOFI-CHAT-E2E-FIX-002: the public chat-first workspace presents the Review and progress in the chat; Simulate and Execute show the canvas
  // beside it, with their summaries in an optional details surface (approval surfaces and the engineering workspace keep their side panels).
  const chatFirst = conversation.direct && !engineering;
  // Board 06: in the chat-first Editor, Execute before anything is authorized shows the whole-workflow Review as the one block beside the cards,
  // with its ONE primary action in the Editor footer (the Review's own Review/Authorize when the whole-workflow path is primary, else the
  // step-by-step path's lifecycle action without its caption). Presentation only: the same handlers, gates and wallet requests as before.
  const reviewBlock = Boolean(chatFirst && tab === 'Execute' && groupedShown && !workflowRunHere.run && !workflowRunHere.started
    && !workflowRunHere.unloaded && (workflowRunHere.review || workflowRunHere.canReview)
    && !liveExecution && !executionProgress.started && !executionStart.started && !(groupedPrimary ? null : executeContinuation));
  // BUILD-FLOFI-BUILDER-UX-002 (owner-approved Editor brief): one live summary of the real workflow (steps and their status, networks, state, what needs
  // attention) for the Canvas header, the FloFi panel and the footer. "Show step" selects the card and brings it into view; nothing is edited.
  // Computed for the Editor's Canvas only (no other surface shows it); a refused edit or a failed review is always surfaced as such.
  const overviewShown = tab === 'Build' && surface === 'workspace';
  // FE-BATCH-01: the Batch Payment card being set up is the card being set up; a saved step's Batch Payment draft is that card's draft (`hasCanvasDraft`
  // reads any per-card draft record, so the drafts join the card selections it already reads).
  const overview = useMemo(() => overviewShown ? editorOverview(state.workflow, context, workflowReview,
    { setup: actionSetup ? { id: actionSetup.id, action: setupSummary(actionSetup, context).action } : batchSetup ? { id: batchSetup.id, action: 'Batch Payment' } : null, amountInputs,
      cryptoSelections: Object.keys(batchDrafts).length ? { ...cryptoSelections, ...batchDrafts } : cryptoSelections, bridgeNetworkInputs, recipientInputs },
    Boolean(state.error || reviewError)) : EMPTY_EDITOR_OVERVIEW,
  [overviewShown, state.workflow, state.error, reviewError, context, workflowReview, actionSetup, amountInputs, cryptoSelections, bridgeNetworkInputs, recipientInputs, batchSetup, batchDrafts]);
  // P06 (BUILD-FLOFI-PRODUCT-FIX-002): the footers read this workflow's own execution too, so "No warnings" never sits beside a run that needs attention.
  const footerOverview = useMemo((): EditorOverview => {
    if (liveExecution && (liveExecution.state === 'attention' || liveExecution.state === 'uncertain')) return { ...overview, execution: liveExecution.state };
    const node = state.workflow.nodes.length === 1 && state.workflow.nodes[0];
    if (!overviewShown || !node || node.actionType !== 'asset.bridge' || liveExecution) return overview;
    const bridge = universalBridgeDetails(node);
    if (!bridge || bridge.source === 'bitcoin' || bridge.destination === 'bitcoin' || !bridge.fields.providers.includes('relay')) return overview;
    const balance = bridgeBalance(node, conversation.copilot.balanceSnapshot, estimateOwners);
    return balance?.enough ? overview : { ...overview, balanceWarning: balance ? 'Insufficient balance' : 'Source balance unavailable' };
  }, [overview, liveExecution, state.workflow, overviewShown, conversation.copilot.balanceSnapshot, estimateOwners]);
  // UX-02: the Simulate and Execute headers name the same networks as the Create header (the configured steps' own networks; presentation only).
  const headNetworks = useMemo(() => overviewShown ? overview.networks : editorOverview(state.workflow, context, null).networks, [overviewShown, overview, state.workflow, context]);
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (E11, P2-04, A10): on a phone-width screen, one pane at a time (the stage's Plan or the
  // Conversation), both mounted. A stage change shows its Plan; a reply that arrives while the Plan is shown marks the Conversation tab.
  const mobile = useMobilePane(tab, conversation.messages.reduce((count, message) => message.role === 'you' ? count : count + 1, 0));
  // "Show step" (the Assistant's plan overview) brings the card into view: the Plan pane is shown first, synchronously, so the Canvas can focus it.
  // BUILD-FLOFI-PRODUCT-FIX-010: only Create draws the cards a step is brought into view on, so from Simulate or Execute it is shown first (it did nothing there).
  const showStep = (nodeId: string) => { if (mobile.pane !== 'plan' || tab !== 'Build') flushSync(() => { if (mobile.pane !== 'plan') mobile.show('plan'); if (tab !== 'Build') setTab('Build'); }); selectAction(nodeId); focusCanvasStep(nodeId); };
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (C2): the Review's validity ends at a known time; the Editor re-renders then, so Execute, its footer and the
  // Assistant say "expired" at once (the panels keep their own timers too). Never a request: only this render.
  const reviewUntil = groupedPrimary ? workflowRunHere.review?.validUntil ? Date.parse(workflowRunHere.review.validUntil) : null : lifecycleControls.view.expiresAt;
  const [, setReviewClock] = useState(0);
  useEffect(() => {
    if (reviewUntil === null || !Number.isFinite(reviewUntil) || reviewUntil <= Date.now()) return;
    const timer = window.setTimeout(() => setReviewClock(Date.now()), Math.min(reviewUntil - Date.now() + 50, 2 ** 31 - 1));
    return () => window.clearTimeout(timer);
  }, [reviewUntil]);
  // Section 10 (Assistant): the same conversation on every stage, its composer and one local hint worded for the stage — help building (Create),
  // understanding results, costs and warnings (Simulate), authorization, status and blockers (Execute). Presentation only: nothing is sent,
  // stored or added to the conversation, and the workflow is never changed by it.
  const reviewExpiredHere = tab === 'Execute' && chatFirst && (groupedPrimary ? Boolean(reviewBlock && workflowRunHere.review && groupedReviewExpired)
    : Boolean(authorization.key && !liveExecution && lifecycleControls.view.authorizationLabel === 'Expired'));
  // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: V2 says an expiry once, where the values were (the plan's own card, or the card beside the Canvas), with the refresh button beside
  // it: never again in the conversation's composer nor in the footer.
  const v2 = surface === 'workspace' && Boolean(presentation);
  const simulationExpiredHere = v2 && chatFirst && (reviewExpiredHere || tab === 'Simulate' && (groupedPrimary ? groupedReviewExpired && !workflowRunHere.run : canvasAction.kind === 'simulate' && lifecycleControls.view.authorizationLabel === 'Expired'));
  const assistantStage = tab === 'Simulate' ? { placeholder: 'Ask about results and costs', note: null }
    : tab === 'Execute' ? { placeholder: 'Ask about this authorization',
      note: reviewExpiredHere && !v2 ? 'Your review expired. Refresh the values to continue safely. Your workflow is still saved.' : null }
    : { placeholder: undefined, note: null };
  // BUILD-FLOFI-UX-AUTOMATION-001: a chat automation proposal belongs to the wallet of its route's kind (a SOL purchase on Solana to the Solana
  // wallet, an ETH purchase on Base to the EVM wallet: the server refuses any other owner), whichever wallet the plan uses; that wallet proves its
  // own session. Neither kind connected: the proposal says which one to connect. Ownership checks are unchanged (the server re-verifies).
  // The automation created in this conversation keeps its wallet for the chat's follow-ups about it ("muda para domingo", "pause it"): the
  // automation manager then reads that wallet's rules, the same wallet the proposal was created for. Another conversation starts without it.
  const [createdKind, setCreatedKind] = useState<{ readonly thread: string | null; readonly kind: 'solana' | 'eip155' } | null>(null);
  const proposalKind = automationWalletKind(conversation.automation);
  const automationKind = proposalKind ?? (createdKind && createdKind.thread === conversation.threadId ? createdKind.kind : null);
  const automationOwner: WorkflowOwner | null = !automationKind || automationKind === owner?.namespace ? owner
    : automationKind === 'solana' ? solanaSession ? { namespace: 'solana', address: solanaSession.account.address } : null
    : connectedWallet.account ? { namespace: 'eip155', address: connectedWallet.account } : null;
  // BUILD-FLOFI-AI-ORCHESTRATION-001: several proposals can each need another kind of wallet, and a saved automation can be in either wallet: the page's other one, with a proof of its own, is there for them.
  const secondKind = owner?.namespace === 'solana' ? 'eip155' : 'solana', secondOwner: WorkflowOwner | null = !owner ? null : secondKind === 'solana' ? solanaSession ? { namespace: 'solana', address: solanaSession.account.address } : null
    : connectedWallet.account ? { namespace: 'eip155', address: connectedWallet.account } : null;
  const secondUsed = Boolean(secondOwner) && (conversation.automationCalls.length > 0 || conversation.automationCards.some(card => automationWalletKind(card.input) === secondKind));
  const ownAutomationProof = useWalletProof(automationOwner && automationOwner.namespace !== owner?.namespace ? automationOwner.namespace : secondUsed ? secondKind : null,
    solanaSession?.chain ?? defaultProofChain());
  const walletFor = (kind: 'solana' | 'eip155' | null) => !kind || kind === owner?.namespace ? { owner, proof } : kind === secondKind && owner ? { owner: secondOwner, proof: ownAutomationProof } : { owner: automationOwner?.namespace === kind ? automationOwner : null, proof: ownAutomationProof };
  const automationPrincipals = [...owner ? [{ owner, proof }] : [], ...secondOwner ? [{ owner: secondOwner, proof: ownAutomationProof }] : []];
  const automationProof = automationOwner && automationOwner.namespace !== owner?.namespace ? ownAutomationProof : proof;
  // What the docked chat's plan names beside each step (the plan card reads the same routes).
  const stepProviders = useMemo(() => Object.fromEntries(composerActions(state.workflow).map(node => [node.nodeId, stepRoute(routes, node) ?? composerSummary(state.workflow, node, context).provider])),
    [state.workflow, context, routes]);
  const chat = <CopilotPanel conversation={conversation} interactive={interactive} owner={owner} proof={proof} automation={{ owner: automationOwner, kind: automationKind, proof: automationProof, walletFor, principals: automationPrincipals,
    onCreated: () => { if (proposalKind) setCreatedKind({ thread: conversation.threadId, kind: proposalKind }); } }} reviewInPanel={reviewBlock && groupedPrimary}
    placeholder={assistantStage.placeholder} stageNote={assistantStage.note}
    overview={tab === 'Build' && chatFirst ? <EditorOverviewPanel overview={overview} providers={stepProviders} showStep={showStep}/> : undefined}/>;
  // BUILD0-UX-001: a workflow restored or reopened, a run recovered from this browser, a live execution, a proposal or an unfinished Canvas card
  // is never held behind the entry the visit landed on: once the persisted-run read settles, the shell opens Build 1 (the stages keep their own
  // records and gates). A request the owner is typing in Build 0 is never discarded: the entry stays, naming the workflow it would add to.
  const workflowCompleted = standing === 'ENDED' && Boolean(sequence?.finished || actionDone || groupedSingleDone || soleRestore?.status === 'COMPLETED' || workflowRunHere.run?.state === 'COMPLETED'
      || !sequence && liveExecution && (soleAction.length === 1 || isPristineDraft(state.workflow)) && runReconciled(liveExecution))
    && !authoringIncomplete && !proposal && !recoveryPath;
  const completedVisit = workflowCompleted && isPristineDraft(state.workflow) && liveExecution?.restored;
  const entryFresh = buildEntryFresh({ workflow: state.workflow, restorationEpoch, authoringIncomplete, executionSurface: !completedVisit && Boolean(executionSurface),
    // BUILD-FLOFI-PRODUCT-FIX-009 (P01): in V2 also this workflow's own run or step that still waits for its owner, whichever path executes it.
    // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: never a run of another workflow, which its runtime only keeps observing.
    execution: !completedVisit && (Boolean(liveExecution) || executionProgress.started && !executionProgress.detached || executionStart.started || Boolean(conversationBinding && standing && standing !== 'ENDED')), proposal: Boolean(proposal),
    browserCanvas: browserCanvasId !== null && browserCanvasId === state.workflow.workflowId, recovery: recoveryPath });
  // A stored run being checked decides too: a finished workflow never replaces the home, one that may still need its owner does.
  const canvasReady = (!isPristineDraft(state.workflow) || !canvasRestoring) && sequenceRestore?.status !== 'CHECKING' && !(conversationBinding && runUnloaded && !workflowRunHere.error);
  if (tab === BUILD_ENTRY && section === null && !entryFresh && canvasReady && !entryDraft.trim() && !conversation.busy) setSection('Build');
  // Every shell that calls `simulateAgain` (the workspace and the /approve signing surface) states a Flight refusal the run keeps its words over.
  const entry = chatFirst;
  // APPV2: the secondary page's element is built by one function, so the page's own route and an optional presentation show the same element.
  const secondaryPage = (id: SecondaryWorkspace['id'], secondaryPresentation?: SecondaryPresentation) => <SecondaryProductWorkspace workspace={id} presentation={secondaryPresentation} workflows={{ ...pageWorkflows, loading: pageLibrary.loading, connected: Boolean(pageOwner), restoring: pageRestoring, activityAccount: pageOwner?.address ?? null, verification: pageOwner && pageLibrary.error === 'WALLET_SESSION_REQUIRED' ? <WorkflowVerification namespace={pageOwner.namespace} account={pageOwner.address} proof={pageProof} onRefresh={pageWorkflows.refresh}/> : undefined,
      // BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: the execution history moved here from the Dashboard (same records, same server-checked actions).
      records: id === 'workflows' && pageOwner ? <DashboardWorkspace mode="records" workflowName={workflowName} progress={executionProgress} recovery={executionProgress.recovery} workflowProgress={workflowProgress}
        wallet={{ ...reviewBinding.wallet, account: pageOwner.address }} context={context} runId={null} build={() => setTab('Build')} execute={() => setTab('Execute')} navigate={navigate ?? (() => undefined)}
        openWorkflow={{ names: new Map(pageLibrary.list?.items.map(item => [item.workflowId, item.name] as const) ?? []), open: id => { void reopenWorkflow(id, pageLibrary); } }} signInPrompt={pageLibrary.error === 'WALLET_SESSION_REQUIRED'}/> : undefined }}
      automations={{ reconnect: !pageOwner && loginWallet?.address ? { wallet: shortAccount(loginWallet.address), connect: () => void walletConnection.connect({ ecosystems: [loginWallet.ecosystem] }) } : null,
        onOverview: signatures.publish, owner: pageOwner, restoring: pageRestoring, proof: pageProof, otherWallet: { kind: otherKind, owner: otherOwner, proof: otherProof }, guardianOpener,
        addAutomation, openChat: () => setTab(BUILD_ENTRY), onPropose: command => { propose({ ...command, baseRevision: state.workflow.revision }); setTab('Build'); },
        // MASTER-003 P13: it opens the Canvas itself, as "Create in Canvas" does: an automation's card is drawn nowhere else, and nothing opens the Canvas for a page left.
        openInCanvas: pageOwner ? rule => { openRuleInCanvas(state.workflow, rule, pageOwner); openCanvas(); setTab('Build'); navigate?.('/app'); } : undefined,
        canvas: automateCanvas ? { workflow: state.workflow, name: workflowName, dismiss: () => setAutomateCanvas(false) } : null }}/>;
  // APPV2: what an optional presentation receives (see `ShellView`). Built only when one is given; nothing below changes without it.
  // KAN-122: in V2 the conversation and the Canvas have the step's own switch button, so the header repeats it only on the other pages.
  const headerChain = attentionChain({ stepChain, sequence, settled: stepsDone || workflowRunHere.started || Boolean(sequenceRestore) || Boolean(depositHeld) });
  const shellView = (area: ShellArea, body: ReactNode, parts: Pick<ShellView, 'hostsWallet' | 'chatExecution' | 'workflowControl' | 'footer' | 'mobilePane' | 'portfolio' | 'chat' | 'saveStatus'> = {}): ShellView => ({ area, addAutomation, interactive: interactive && conversationBinding?.id !== HYDRATING_CONVERSATION, pathname: pathname ?? null, tab,
    manualSimulation: asksForSignIn, workflowStarted: repeatStarted,
    workflowCompleted,
    workflowName, steps: orderedActions.length,
    plan: orderedActions.map(node => {
      const index = sequence?.steps.findIndex(step => step.nodeId === node.nodeId) ?? -1;
      const step = sequence?.steps[index];
      const bound = !canvasExecution?.started || !sequence || !step?.funding.length || index > sequence.cursor ? null
        : index === sequence.cursor ? sequence.fundingIssue ? null : runtimeWorkflow : stepRuntimeWorkflow(step, sequence.completed.slice(0, index), context).workflow;
      const actual = bound?.nodes.find(item => item.nodeId === node.nodeId);
      const card = composerSummary(bound && actual ? bound : state.workflow, actual ?? node, context);
      // P03: a part of what an earlier step delivers is written as that part, until the delivery says how much it is.
      const share = actual ? null : deliveryShare(node);
      return { nodeId: node.nodeId, action: card.action, provider: card.provider, route: stepRoute(routes, node), chain: card.chain, amount: card.amount, ...card.amountKind === 'MAXIMUM' ? { ceiling: true } : {}, pair: card.detail ?? card.bridgePair, share, recipient: stepRecipient(node) }; }),
    drafts: [...actionSetup?.chat ? [actionSetup] : [], ...queuedSetups].map(setup => { const card = setupSummary(setup, context);
      return { id: setup.id, action: card.action, provider: card.provider, chain: card.chain, amount: setup.amount === '0' || setup.amount === '' ? null : card.amount, pair: card.detail ?? card.bridgePair }; }),
    newConversation: startNewChatWorkflow, saveWorkflow: () => void saveCurrentWorkflow(), navigate: path => navigate?.(path), setTab,
    topBar: wallet => <TopBar compact={autoPrepare} tab={tab} setTab={setTab} pathname={pathname ?? null} engineering={engineering} entry={entry} newWorkflow={startNewChatWorkflow} wallet={wallet} attentionChain={area === 'chat' || area === 'editor' ? null : networkAction && !workflowRunHere.started && !sequenceRestore ? requiredSigningChain ?? null : null}/>,
    pendingSignatures: signatures.count,
    notices: <>{betaNotice}{(area === 'chat' || area === 'editor') &&
      <AutomationInbox owner={pageOwner} proven={Boolean(pageOwner && pageProof.proven === pageOwner.address)} sharedCount={signatures.proposals} open={() => navigate?.('/app/automations')}/>}</>,
    standing, bitcoinStep: Boolean(bitcoinTransfer || bitcoinBridge), observingExecution: Boolean(executionProgress.started || workflowRunHere.started || sequenceRestore || sequence?.completed.length),
    body, page: secondaryPage, conversation, workflow: state.workflow, proposal, draft: entryDraft, setDraft: setEntryDraft,
    walletNetwork: reviewBinding.wallet.chain ? shellChainLabel(reviewBinding.wallet.chain) : null,
    wallets: { evm: connectedWallet.account, solana: solanaSession?.account.address ?? null },
    historyAccount: reviewBinding.wallet.account,
    automations: { owner: automationsReady ? pageOwner : null, identity: automationsIdentity(pageOwner, pageProof) },
    savedPlans: { ...automationsReady && (pageProof.accountKey || pageProof.proven) ? { automationRules: signatures.rules ?? null } : {}, items: pageLibrary.list?.items ?? null, loading: pageLibrary.loading, open: pageWorkflows.open, reopen: (id: string) => reopenWorkflow(id, pageLibrary), owner: pageOwner ?? null,
      overview: workflow => editorOverview(workflow as Workflow, context, null) },
    // Review CHAT-1: the same as the reopen above (another plan ends the previous plan's chat follow-ups; inert on /app).
    restoreWorkflow: (workflow, name) => { conversation.endFollowUps(workflow.workflowId); restoreWorkflow(workflow); setWorkflowName(name); setTab('Build'); },
    openConversation: (workflow, name) => {
      // Another plan, or the same plan at another revision (kept on another device): the plan the conversation holds is the one shown.
      const planned = workflow.nodes.some(node => !node.actionType.startsWith('mock-'));
      // Even two conversations about the same saved revision have independent
      // drafts and Review lifetimes. Invalid saved content leaves an empty draft.
      planRead.current++;
      createNewWorkflow(); selectAction(null); setAutomateCanvas(false);
      if (planned) restoreWorkflow(workflow);
      else adoptDraftIdentity(workflow.workflowId);
      setSaveNotice(null); setShowVerification(false); setEntryDraft('');
      setWorkflowName(name); setTab('Build');
    },
    forgetConversation: subject => { if (conversationScope) forgetConversations(conversationStorage(), { scope: conversationScope, workflowId: subject }); },
    ...parts });
  const present = surface === 'workspace' ? presentation : undefined;
  // MASTER-003 P13: every page of a presentation is returned inside the same elements, so React keeps its one shell (sidebar, wallet card, Recents)
  // while the person moves between the conversation, the Canvas and the pages. Only the Editor had these providers around it: each crossing replaced
  // the whole shell, its focus and scroll with it, and ran its start-up reads again. Elsewhere each context keeps the value it has without a provider.
  const framed = (view: ReactNode, automation: typeof canvasAutomation | null = null, owners: EstimateOwners = NO_ESTIMATE_OWNERS, chrome: EditorChrome = NO_EDITOR_CHROME) =>
    <CanvasAutomationContext.Provider value={automation}><EstimateOwnersContext.Provider value={owners}><EditorChromeProvider value={chrome}>{view}</EditorChromeProvider></EstimateOwnersContext.Provider></CanvasAutomationContext.Provider>;
  if (surface === 'signing') return <div className="app-shell signing-shell" inert={!interactive}><a className="skip-link" href="#workspace">{tr("Skip to workspace")}</a>
    <TopBar attentionChain={headerChain} compact tab={tab} setTab={setTab} pathname={pathname ?? null} engineering={engineering}/>
    {bitcoinTransfer || bitcoinBridge ? <main id="workspace" className="main"><div className="approval-notice-slot" ref={approvalSlot}/></main>
      : <SigningSurface {...lifecycleState} controls={lifecycleControls} workflowName={workflowName} simulate={simulateAgain} simulationDisabled={simulationDisabled || !actionable}
      simulationReason={simulationReason} destinationIssue={destinationBlocked} destinationLoading={Boolean(destinationLoading)} destinationActions={destinationActions}
      gated={approvalGate} walletIssue={walletIssue} networkAction={networkAction} walletRequestError={walletConnection.notice ? tr(...walletConnection.notice) : null} connectWallet={() => void walletConnection.connect()} approvalSlot={approvalSlot} request={approvalCard} onViewInFloFi={onViewInFloFi}
      startNewWorkflow={navigate ? () => { startNewWorkflow(); beginAnew(); navigate('/app'); } : undefined}/>}
  </div>;
  if (secondaryRoute) { const body = <main id="workspace" className="main secondary-workspace" tabIndex={-1} aria-label={tr('{0} workspace', tr(secondaryRoute.label))}>{secondaryPage(secondaryRoute.id)}
</main>;
  return present ? framed(present(shellView('secondary', body))) : <div className="app-shell" inert={!interactive}><a className="skip-link" href="#workspace">{tr("Skip to workspace")}</a><TopBar attentionChain={headerChain} tab={tab} setTab={setTab} pathname={pathname ?? null} engineering={engineering} entry={entry} newWorkflow={startNewChatWorkflow}/>{betaNotice}
    {body}
  </div>; }
  if (tab === 'Dashboard') {
    // APPV2: the overview's element is built by one function, so the page and an optional presentation of it are the same workspace.
    const dashboardWorkspace = (overview?: DashboardPresentation) => <DashboardWorkspace workflowName={workflowName} progress={executionProgress} recovery={executionProgress.recovery} wallet={reviewBinding.wallet} historyOwner={owner?.address ?? null} context={context} restoring={walletRestoring}
      workflowProgress={workflowProgress} runId={dashboardRoute?.runId ?? null} portfolio={<PortfolioWidget evm={connectedWallet.account} solana={solanaSession?.account.address ?? null}/>}
      positions={<>{!engineering && accountPresence?.signedIn && <BitcoinWallet key={conversationScope}/>}
        <DefiPositions evm={connectedWallet.account} solana={solanaSession?.account.address ?? null} prepare={prepareLiquidityPosition} prepareLending={prepareLendingPosition}/></>}
      build={() => setTab('Build')} execute={() => setTab('Execute')} navigate={navigate ?? (() => undefined)} create={entry ? startNewChatWorkflow : undefined} present={overview}/>;
    const body = <main id="workspace" className="main" tabIndex={-1} aria-label={tr("Dashboard")}>{dashboardWorkspace()}</main>;
  return present ? framed(present(shellView('dashboard', body, dashboardRoute?.runId ? {} : { portfolio: { evm: connectedWallet.account, solana: solanaSession?.account.address ?? null,
      prepare: prepareLiquidityPosition, prepareLending: prepareLendingPosition, guardians: guardianOpener, bitcoin: !engineering && accountPresence?.signedIn ? <BitcoinWallet activityOnly key={conversationScope}/> : null,
      render: dashboardWorkspace } }))) : <div className="app-shell" inert={!interactive}><a className="skip-link" href="#workspace">{tr("Skip to workspace")}</a><TopBar attentionChain={headerChain} tab={tab} setTab={setTab} pathname={pathname ?? null} engineering={engineering} entry={entry} newWorkflow={startNewChatWorkflow}/>{betaNotice}
    {body}
  </div>; }
  // BUILD0-UX-001: Build 0 has no Canvas, chat panel or summary bar; its request continues in the same conversation, shown in Build 1.
  // BUILD-FLOFI-CHAT-EDITOR-UX-001: Build 0 is presented as Chat and Build 1 as the Editor; this section and its continuation are unchanged.
  if (tab === BUILD_ENTRY) { const body = <main id="workspace" className="main build-entry-workspace" tabIndex={-1} aria-label={tr('Chat')}>
      <p className="editor-restore-status" role="status">{tr('Loading…')}</p>
      <BuildEntry conversation={conversation} workflow={state.workflow} proposal={proposal} actions={orderedActions.length} draft={entryDraft} setDraft={setEntryDraft}
        interactive={interactive} openBuilder={() => setTab('Build')}/>
    </main>;
  return present ? framed(present(shellView('chat', body))) : <div className="app-shell" inert={!interactive}><a className="skip-link" href="#workspace">{tr("Skip to workspace")}</a><TopBar attentionChain={headerChain} tab={tab} setTab={setTab} pathname={pathname ?? null} engineering={engineering} entry={entry} newWorkflow={startNewChatWorkflow}/>{betaNotice}
    <AutomationInbox owner={owner} proven={Boolean(owner && proof.proven === owner.address)} open={() => navigate?.('/app/automations')}/>
    {body}
  </div>; }
  // P0 approved UX (board 03b): Simulate and Execute close whenever the shell refuses them; same targets and refusals as before.
  const networkQuestion = chatFirst && networkQuestionPending(conversation.messages);
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, section 03): a future stage stays unavailable until its own validation is met, in the public Editor.
  // Simulate needs an action to simulate. Execute needs a simulation or Review of this workflow — valid or expired (an expired Review is shown in
  // Execute) — or any record that something ran, may have run or must be recovered: that evidence always keeps Execute reachable (fail open).
  // Navigation only: every lifecycle action still opens its own stage, and each stage keeps its own simulation, Review, wallet and execution gates.
  const stageSignals = {
    // As before, the Execute stage also stays open while the runtime still holds another workflow's record (it shows nothing of it).
    started: workflowStarted || executionProgress.started, reviewed: Boolean(authorization.key), beyond: ['approve', 'execute', 'continue', 'recover'].includes(canvasAction.kind),
    run: Boolean(workflowRunHere.review || workflowRunHere.run || workflowRunHere.unloaded || workflowRunHere.started),
    sequence: sequenceContinuing || sequenceFinishedIdle || Boolean(sequenceRestore), recovery: recoveryPath, cow: localCowIntent,
    // A recovery projection always exists (a local runtime even names its network as a context issue); only a recovery action — set for a started
    // execution — is evidence of a record to recover.
    live: Boolean(liveExecution), recoveryRecord: Boolean(executionProgress.recovery?.action),
    // A record that keeps its own words (recovery only, or a status that needs attention) is evidence too, whatever its runtime.
    attention: Boolean(sourceState.recoveryOnly) || recordNeedsAttention(sourceState.record) };
  // The Bitcoin coordinator owns estimation, review, authorization and progress for one isolated send.
  const bitcoin = !approvalSlot && !approvalGate && !autoPrepare ? bitcoinTransfer : null;
  const bitcoinOrigin = !approvalSlot && !approvalGate && !autoPrepare ? bitcoinBridge : null;
  const stageReasons = chatFirst && !bitcoin && !bitcoinOrigin ? editorStageReasons({ actionable: actionable || draftToSimulate, reviewed: stageSignals.reviewed || stageSignals.run, lifecycleBeyondSimulation: stageSignals.beyond,
    executionEvidence: stageSignals.started || stageSignals.sequence || stageSignals.recovery || stageSignals.cow || stageSignals.live || stageSignals.recoveryRecord
      || stageSignals.attention }) : undefined;
  const editorStepper = <EditorStepper tab={tab} setTab={setTab} disabled={Boolean(simulateHeld || approvalGate || networkQuestion && !actionable && !draftToSimulate)} incomplete={simulateHeld}
    closedReason={networkQuestion && !actionable && !draftToSimulate ? 'Choose the network in the chat first' : simulateHeld ? draftIssue : null} stageReasons={stageReasons}/>;
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001: the stage indicator lives in the Editor's own header (`editor-chrome.tsx`), never in the global top bar.
  if (authoringIncomplete && tab !== 'Build') { const body = <main className="main"><EditorChromeProvider value={{ stepper: <EditorStepper tab={tab} setTab={setTab} disabled incomplete closedReason={draftIssue}/>, networks: headNetworks, rename: setWorkflowName }}>
      <EditorStageHead workflowName={workflowName} steps={orderedActions.length}/></EditorChromeProvider>
    <section className="panel stage-empty"><p>{tr(draftIssue ?? 'Configure the action amount on the Canvas first.')}</p><button type="button" onClick={() => setTab('Build')}>{tr("Return to the Canvas")}</button></section></main>;
  return present ? framed(present(shellView('incomplete', body, { chat }))) : <div className="app-shell" inert={!interactive}><TopBar attentionChain={headerChain} tab={tab} setTab={setTab} pathname={pathname ?? null} engineering={engineering} entry={entry}
    newWorkflow={startNewChatWorkflow}/>{betaNotice}{body}</div>; }
  // P0 approved UX (board 08): while this workflow's execution is live (not final), the Canvas shows "Editing paused during execution" (the shell
  // already refuses edits then; this makes it visible). Read from the execution records, never a timer.
  // APPV2: the Canvas's save and restore notices are named so an optional presentation can show the same elements beside the conversation; and with
  // one, the conversation is not placed inside the stage (the presentation shows that one panel itself, beside whatever stage is shown).
  const saveStatus = <>{verification}{saveNotice?.owner === ownerKey && <p role="status">{tr(saveNotice.message)}</p>}{library.busy && <p role="status">{tr('Saving workflow…')}</p>}{library.error && library.error !== 'WALLET_SESSION_REQUIRED' && <p role="alert">{tr(library.error === 'WORKFLOW_VERSION_CONFLICT' ? 'This workflow was updated in another session. Reopen it before saving.' : 'Workflow saving is unavailable. Try again.')}</p>}</>;
  const stageContent = tab === 'Build' ? <><div className="build-grid"><WorkflowCanvas runActive={editingPaused} runStatus={canvasRunStatus} runProcessing={canvasRunProcessing} execution={canvasExecution} estimateOwner={solanaSession?.account.address} environment={authoringEnvironment(walletEnvironment)} selectedId={selectedId} select={selectAction} openSettings={openActionSettings} settingsId={settingsId} workflowName={workflowName} renameWorkflow={setWorkflowName} onNewWorkflow={startNewWorkflow} onAutomate={automationsReady ? () => { setAutomateCanvas(true); navigate?.('/app/automations'); } : undefined} onSave={() => void saveCurrentWorkflow()} onToolboxModeChange={setWorkspaceToolboxMode} overview={footerOverview}/>{present ? null : chat}</div>{present ? null : saveStatus}{selectedId && !editingPaused && <ActionSettingsPopover key={selectedId} selectedId={selectedId} select={selectAction} open={settingsId === selectedId} close={closeActionSettings}/>}
          {engineering && <EngineeringAuthoring selectedId={selectedId}><ReviewPanel/></EngineeringAuthoring>}</>
        : tab === 'Simulate' && engineering ? universalPath ? <UniversalBridgePanel view="simulate" prepare={simulateRuntime}/> : routerPath ? <RouterPanel view="simulate"/> : solanaTransferPath ? <SolanaTransferPanel view="simulate"/> : transferPath ? <RobinhoodTransferPanel view="simulate"/> : lendingPath ? <LendingPanel view="simulate"/> : solanaLendingPath ? <SolanaLendingPanel view="simulate"/> : withdrawPath ? <WithdrawPanel view="simulate"/> : repayPath ? <RepayPanel view="simulate"/> : borrowPath ? <BorrowPanel view="simulate"/> : supplyPath ? <SupplyPanel view="simulate"/> : uniswapLiquidityPath ? <UniswapLiquidityPanel view="simulate"/> : solanaCompositionPath ? <SolanaCompositionPanel view="simulate"/> : solanaLiquidityPath ? <SolanaLiquidityPanel view="simulate"/> : solanaPath ? <JupiterPanel view="simulate"/> : publicPath ? <PublicTestnetPanel view="simulate"/> : crossChainWorkflow ? <CrossChainLiquidityPanel view="simulate"/> : acrossWorkflow || across.run ? <AcrossPanel view="simulate"/> : bridgeSwapWorkflow ? <BridgeSwapPanel view="simulate"/> : bridgeWorkflow ? <BridgePanel view="simulate"/> : <SimulatePanel engineeringOnly workflowName={workflowName}><ReviewWorkspace workflowName={workflowName} workflow={runtimeWorkflow} context={context} source={simulationSource} authorization={authorization} wallet={reviewBinding.wallet} invalidWorkflow={Boolean(reviewError)} backToBuild={() => setTab('Build')} simulateAgain={simulateAgain} actionSurface="canvas" showTechnicalDetails={false}/><ObservationPanel/><ForkSimulationPanel/><ModeBPanel view="simulate"/><CompositionPanel view="simulate"/><CowPanel view="simulate"/><LiquidityPanel view="simulate"/></SimulatePanel>
        : executionSurface ? solanaPerpsPath ? <p role="status">{tr('Jupiter Perps is reviewed and authorized in the chat.')}</p> : universalPath ? <UniversalBridgePanel view="execute"/> : routerPath ? <RouterPanel view="execute"/> : solanaTransferPath ? <SolanaTransferPanel view="execute"/> : transferPath ? <RobinhoodTransferPanel view="execute"/> : lendingPath ? <LendingPanel view="execute"/> : solanaLendingPath ? <SolanaLendingPanel view="execute"/> : withdrawPath ? <WithdrawPanel view="execute"/> : repayPath ? <RepayPanel view="execute"/> : borrowPath ? <BorrowPanel view="execute"/> : supplyPath ? <SupplyPanel view="execute"/> : uniswapLiquidityPath ? <UniswapLiquidityPanel view="execute"/> : solanaCompositionPath ? <SolanaCompositionPanel view="execute"/> : solanaLiquidityPath ? <SolanaLiquidityPanel view="execute"/> : solanaPath ? <JupiterPanel view="execute"/> : publicPath ? <PublicTestnetPanel view="execute"/> : persistedBuild009Recovery ? <BridgeSwapPanel view="execute"/> : across.recovered ? <AcrossPanel view="execute"/> :
          bridge.recoveryOnly ? <BridgePanel view="execute"/> : modeA.recoveryOnly || modeB.recoveryOnly ||
          composition.recoveryOnly || liquidity.recoveryOnly || cow.recoveryOnly ?
            <><ExecutionPanel/><ModeBPanel view="execute"/><CompositionPanel view="execute"/><CowPanel view="execute"/><LiquidityPanel view="execute"/></> :
          crossChainWorkflow ? <CrossChainLiquidityPanel view="execute"/> : across.run ? <AcrossPanel view="execute"/> :
          bridgeSwap.run ? <BridgeSwapPanel view="execute"/> : bridge.execution ? <BridgePanel view="execute"/> :
          <><ExecutionPanel/><ModeBPanel view="execute"/><CompositionPanel view="execute"/><CowPanel view="execute"/><LiquidityPanel view="execute"/></>
        : null;
  const wrapStage = (stage: ReactNode) => tab === 'Build' || present ? stage : <div className="stage-with-chat">{stage}{chat}</div>;
  // P0 approved UX (board 06/07): the Simulate footer states the validity countdown or the blocker from the same projection the panel shows.
  const footerSimulation = (() => {
    const view = projectSimulation(runtimeWorkflow, context, simulationSource);
    const label = simulationStatusPresentation(view, Boolean(reviewError), simulationSource.state.busy).label;
    return { busy: Boolean(simulationSource.state.busy), status: view.status, label, expiresAt: view.expiresAt, networkQuestion,
      executionStarted: workflowStarted, subject: tab === 'Simulate' && label === 'Pool quote' ? 'quote' as const : 'simulation' as const };
  })();
  // Board 06: on the Review before authorization the footer states the whole-workflow Review's validity (its batch simulation) or that it was
  // refused; the step-by-step path keeps its own simulation's status.
  const runReviewed = workflowRunHere.review;
  const shortfallLabel = runReviewed?.refusal?.evidence?.unit === 'lamports' ? 'Not enough SOL for the network fee' : 'Not enough ETH for the network fee';
  const reviewFooter = { busy: workflowRunHere.phase === 'reviewing', status: runReviewed?.refusal ? 'blocked' as const : 'ready' as const,
    label: runReviewed?.refusal?.evidence ? shortfallLabel : 'This workflow cannot be authorized yet',
    expiresAt: runReviewed?.validUntil && Number.isFinite(Date.parse(runReviewed.validUntil)) ? Date.parse(runReviewed.validUntil) : null, executionStarted: workflowStarted,
    subject: 'review' as const };
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (B2): on Simulate the whole-workflow path's footer states its simulation (the same Review), never authorization.
  const groupedSimulationFooter = { ...reviewFooter, status: runReviewed?.refusal || !runReviewed && workflowRunHere.error ? 'blocked' as const : 'ready' as const,
    label: runReviewed?.refusal?.evidence ? shortfallLabel : 'Simulation blocked', subject: 'simulation' as const };
  // C1/C2: on Execute the same lifecycle actions read as the Review the owner authorizes or refreshes. "Execute workflow" (execution UX regression
  // fixes: formerly "Authorize workflow"; the click still opens the reviewed wallet authorization, nothing more) only where that
  // Review covers the whole workflow (one action, nothing running); a step of a confirm-each-step sequence or a request of a run in progress keeps
  // "Authorize in wallet" (the whole workflow is never claimed in those modes). "Simulate again" before anything runs reads "Refresh review".
  const wholeWorkflowReview = !sequence && !liveExecution;
  const executeLabel = (action: CanvasAction) => (action.kind === 'approve' || action.kind === 'execute') ? wholeWorkflowReview ? 'Execute workflow' : action.label
    : action.kind === 'simulate' && action.label === 'Simulate again' && !liveExecution ? 'Refresh review' : action.label;
  const reviewFooterAction = groupedPrimary ? <EditorWorkflowRunPrimaryAction state={workflowRunHere}/> : simulateActionFor(null, { stay: true, inExecute: true, labelFor: executeLabel });
  // B2: Simulate's ONE primary action is inside its panel until the simulation is valid; then the footer's "Review operation" opens Execute (no
  // authorization from Simulate). A wallet, network or restore control the lifecycle needs first stays in the panel too.
  const simulatePanelAction = groupedPrimary ? <EditorWorkflowSimulateAction state={workflowRunHere} start={walletReturning ? simulateDraft : reviewPressed} waiting={walletReturning && simulateAfterDraft} disabled={Boolean(authoringIncomplete || networkQuestion && !actionable || batchRunBlocked)}
      reason={authoringIncomplete ? heldReason : batchRunBlocked}/>
    : sequenceRestore || walletIssue || networkAction || canvasAction.kind === 'simulate' || simulationSource.state.busy ? simulateActionFor(null) : null;
  const simulationReady = groupedPrimary ? Boolean(runReviewed && workflowRunHere.grouped && !groupedReviewExpired && workflowRunHere.phase !== 'reviewing')
    : !simulationSource.state.busy && (canvasAction.kind === 'approve' || canvasAction.kind === 'execute');
  const executionUnderway = groupedPrimary ? groupedRunOpen || Boolean(workflowRunHere.run || workflowRunHere.unloaded)
    : Boolean(liveExecution || executionProgress.started || executionStart.started || sequenceContinuing || sequenceFinishedIdle || sequenceRestore);
  // UX-05 (owner guidelines of 21-11-2026): ONE primary action per moment, in the panel the owner reads — "Simulate workflow" before a result,
  // then "Continue to authorization" once it is valid (or "Open workflow progress" for a run already started). It only opens Execute, where the
  // mandatory Review is shown and "Authorize" asks the wallet after an explicit click; the Simulate footer then states the status only.
  const continueToAuthorization = simulationReady || executionUnderway ? <WorkflowButton forward type="button" className="primary editor-review-operation editor-continue-authorization" data-lifecycle-action="review-operation"
    onClick={() => setTab('Execute')}>{tr(executionUnderway && (groupedPrimary || !simulationReady) ? 'Open workflow progress' : 'Continue to authorization')}</WorkflowButton> : null;
  // C1/C2 (Execute): the one primary action sits in the Editor footer whenever Execute shows the Canvas; a step continuing in place and an
  // execution followed on its timeline keep their own action beside what they describe (never two of them).
  const executeContinuationShown = groupedPrimary ? null : executeContinuation;
  const placement = executeActionPlacement({ live: lifecycleControls.live, canvasExecution, continuation: executeContinuationShown });
  const executeFooterAction = groupedPrimary ? reviewBlock ? reviewFooterAction : null : fundingPlan ? fundingAction
    : placement !== 'footer' ? null
    : reviewBlock ? reviewFooterAction
    : sequenceFinishedIdle ? <button type="button" className="primary execute-new-workflow" onClick={startNewWorkflow}>{tr('Create new workflow')}</button>
    : inlineExecute && !sequenceRestore && !walletIssue && !networkAction ? executeWalletAction ?? <CanvasLifecycleAction {...lifecycleState} controls={lifecycleControls} workflowName={workflowName}
      simulationDisabled={simulationDisabled || !actionable || sequenceDone} simulationReason={sequenceDoneReason ?? simulationReason} simulate={() => simulateAgain()} onExecute={() => setTab('Execute')} labelFor={executeLabel}/>
    : simulateActionFor(null, { stay: Boolean(authorization.key) || canvasAction.label === 'Simulate again', inExecute: true, labelFor: executeLabel });
  // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P04): the card being executed and its action. It is the first one of the running order that is not done (a
  // step-by-step workflow: its current step), and only an action that can be pressed now, or a request that is open, is drawn there. Prerequisites
  // (funding, a wallet, a network, an unverified step) and every reason an action is closed keep their own controls in the footer or the panel.
  const stepCardId = sequence && !groupedPrimary ? sequence.finished ? null : sequence.steps[sequence.cursor]?.nodeId ?? null
    : sequenceOrder(state.workflow).find(node => !['done', 'refunded'].includes(canvasExecution?.nodes[node.nodeId]?.visual ?? 'waiting'))?.nodeId ?? null;
  const continuesOnCanvas = Boolean(executeContinuationShown && !liveExecution && canvasExecution?.started);
  // The cards state this run only when it was authorized for this very revision (`runCanvasExecution`); otherwise its action and progress stay in the panel.
  const runOnCards = Boolean(ownWorkflowRun && canvasExecution?.key.startsWith('run:'));
  const runAction = groupedPrimary ? runCardAction(workflowRunHere) : null;
  const simulationClosed = canvasAction.kind === 'simulate' && (simulationDisabled || !actionable || sequenceDone);
  const runningCardAction: CanvasStepAction | null = tab !== 'Execute' || !chatFirst || !stepCardId || bitcoin || bitcoinOrigin ? null
    : groupedPrimary ? (!ownWorkflowRun || runOnCards) && runAction ? { nodeId: stepCardId, reviewFirst: runAction.signs && runAction.look === 'act', control: <EditorWorkflowRunCardAction state={workflowRunHere}/> } : null
    : fundingPlan || sequenceRestore || walletIssue || networkAction || executeWalletAction || sequenceFinishedIdle || simulationClosed || placement !== 'footer' && !continuesOnCanvas || !stepButtonLook(canvasAction, liveExecution) ? null
    : { nodeId: stepCardId, reviewFirst: ['approve', 'execute'].includes(canvasAction.kind), followsReview: canvasAction.kind === 'continue', control: <CanvasLifecycleAction card {...lifecycleState} controls={lifecycleControls} workflowName={workflowName} simulate={() => simulateAgain()} onExecute={() => setTab('Execute')}
      labelFor={executeLabel} draft={!inlineExecute && draftToSimulate ? simulateDraft : undefined} starting={!inlineExecute && simulateAfterDraft}/> };
  // P05: after a result the panel beside the Canvas keeps its three actions, so starting over is the footer's.
  const startOver = tab === 'Execute' && chatFirst && !groupedPrimary && (executeContinuationShown?.status === 'COMPLETED' || Boolean(lifecycleControls.result) && isFinalExecutionResult(liveExecution))
    ? <button type="button" className={`${canvasAction.kind === 'status' ? 'primary' : 'secondary'} execute-new-workflow`} onClick={startNewWorkflow}>{tr('Create new workflow')}</button> : null;
  // C1/C2 (step-by-step and single-action path): the Review the owner authorizes, before any execution exists, at the top of the status panel.
  // It is shown whenever a Review of this step can be accepted (also while a run continues, e.g. a Review refreshed in place, and beside the
  // whole-workflow block of a step-by-step workflow), so the Review accepted is always the one on screen.
  const executeReview = chatFirst && !groupedPrimary && authorization.key && !executeContinuationShown
    && (!liveExecution || canvasAction.kind === 'approve' || canvasAction.kind === 'execute')
    ? <ReviewSummaryPanel stage="execute" canvasWorkflow={state.workflow} workflow={runtimeWorkflow} context={context} source={simulationSource} authorization={authorization} wallet={reviewBinding.wallet}
      invalidWorkflow={Boolean(reviewError)} unavailableReason={simulationReason} sequenceNote={sequenceNote} sequence={sequencePresentation}/> : null;
  // V2: the same Review as the plan's rows show it, and as its details, one press away from the button that signs.
  const reviewNodes = canvasRunOrder(state.workflow).flatMap(card => Array.from({ length: card.legs }, () => card.nodeId));
  const executeReadable = (view: 'facts' | 'details') => !present || !chatFirst ? null
    // Once a run exists the plan's rows no longer state what is asked next: only the details beside the button do.
    : groupedPrimary ? workflowRunHere.run && view === 'details' || !workflowRunHere.run && workflowRunHere.review && workflowRunHere.grouped && !groupedReviewExpired ? <EditorWorkflowRunPanel state={workflowRunHere} view={view} nodes={reviewNodes} caution={elevatedSlippage(state.workflow) ? SLIPPAGE_WARNING : null}/> : null
    // A step that continues a sequence in place is read as its own Review too: its accesses and limits, not only its amounts.
    // So is the Review already accepted for the request that follows its approval ("Continue to swap"), while it stands.
    : (executeReview || executeContinuationShown?.status === 'READY' && authorization.key || view === 'details' && canvasAction.kind === 'continue' && authorization.key)
      && (view === 'facts' || reviewReadable(runtimeWorkflow, context, simulationSource, authorization, reviewBinding.wallet, Boolean(reviewError))) ? <ReviewSummaryPanel view={view} stage="execute" canvasWorkflow={state.workflow} workflow={runtimeWorkflow} context={context} source={simulationSource} authorization={authorization} wallet={reviewBinding.wallet}
      invalidWorkflow={Boolean(reviewError)} unavailableReason={simulationReason} sequenceNote={sequenceNote} sequence={sequencePresentation}/> : null;
  // The Execute footer's status: the live execution's own state (never a timer), else the Review's validity, else the simulation's status.
  // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P04): the execution card states the live run's status; the footer under it never says it a second time.
  const executeStatus: FooterStatus | null = liveExecution ? null
    : groupedPrimary && !reviewBlock && canvasRunStatus ? { tone: /attention/i.test(canvasRunStatus) ? 'attention' : 'neutral', text: canvasRunStatus, processing: canvasRunProcessing } : null;
  const executeSimulation = groupedPrimary ? reviewBlock ? reviewFooter : undefined : liveExecution ? undefined : authorization.key ? { ...footerSimulation, subject: 'review' as const } : footerSimulation;
  // Create never hosts an authorization (no authorization language there): once this step's simulation is valid, or a run is in progress, its one
  // action opens Execute instead; Simulate, its processing state and every prerequisite control stay as before.
  const createNavigation = chatFirst && !groupedPrimary && !simulationSource.state.busy && !sequenceRestore && !walletIssue && !networkAction
    && ['approve', 'execute', 'continue', 'recover'].includes(canvasAction.kind)
    // P03: a Review made before what is typed now is not reviewed again: the draft is simulated.
    && !(draftToSimulate && ['approve', 'execute'].includes(canvasAction.kind));
  // A step of a confirm-each-step workflow keeps its note beside the action (as on main): a step's result never reads as the whole workflow's.
  const createAction = createNavigation ? <div className="canvas-lifecycle-control">
      {sequenceNote && <p className="canvas-sequence-note" role="note">{sequenceNote}</p>}
      <WorkflowButton forward type="button" className="primary editor-review-operation" data-lifecycle-action="review-operation" onClick={() => setTab('Execute')}>
        {tr(canvasAction.kind === 'approve' || canvasAction.kind === 'execute' ? 'Review operation' : 'Open workflow progress')}</WorkflowButton></div>
    : simulateActionFor(sequenceNote);
  // APPV2 (owner decision 1, Option A): with a presentation, the Simulate stage's one action (and, once the result is valid, its way on to Execute)
  // is drawn in the footer, where Create's is, and its panel holds none. The same elements, handlers and states: only where they are drawn.
  // BUILD-FLOFI-AUTOMATION-CANVAS-001: with the Automation card on the Canvas, Create's primary action is the automation's own lifecycle
  // operation (create, save, review a proposal). It never simulates, authorizes or executes; Simulate and Execute keep their own actions.
  const automationAction = canvasAutomation.card ? <CanvasAutomationAction automation={canvasAutomation}
    verification={pageOwner ? <WalletProof namespace={pageOwner.namespace} proof={pageProof} automationOwner={pageOwner.address}/> : <span role="status">{tr('Connect a wallet in the wallet selector to use automations.')}</span>}/> : null;
  const actionsInFooter = Boolean(present) && chatFirst;
  // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: under the plan a valid simulation offers its one way on; simulating it again beside that is a round control of the Canvas.
  const simulateActions = (canvas: boolean) => fundingPlan && !groupedPrimary ? fundingAction : actionsInFooter && (simulatePanelAction || continueToAuthorization) ? <>{(canvas || !simulationReady) && simulatePanelAction}{continueToAuthorization}</> : undefined;
  const simulateFooterAction = simulateActions(false);
  const footerAction = tab === 'Execute' ? chatFirst ? executeFooterAction : reviewBlock ? reviewFooterAction : undefined
    : tab === 'Build' ? automationAction ?? createAction : tab === 'Simulate' ? simulateFooterAction : undefined;
  // One workflow action anchored to the last card, including a draft still being edited.
  const anchor = (tab === 'Build' && (batchSetup?.id ?? queuedSetups.at(-1)?.id ?? actionSetup?.id)) || orderedActions.at(-1)?.nodeId;
  const bitcoinAction = tab === 'Build' && <div className="canvas-lifecycle-control"><WorkflowButton type="button" className="primary" disabled={simulateHeld} onClick={() => setTab('Simulate')}>{tr('Simulate workflow')}</WorkflowButton></div>;
  const workflowControl = (bitcoin || bitcoinOrigin) && anchor && bitcoinAction ? { nodeId: anchor, control: bitcoinAction } : anchor && actionsInFooter && !automationAction && !fundingPlan && !networkAction && !walletIssue && !sequenceRestore
    && tab !== 'Execute' && footerAction ? { nodeId: anchor, control: tab === 'Simulate' ? simulateActions(true) : footerAction } : null;
  // Only this plan's own run: the current one, or the record of a step this sequence already completed. A run of an earlier edit states nothing here.
  const chatRun = liveExecution ?? (sequence?.completed.some(step => step.runKey && step.runKey === executionProgress.runKey) ? executionProgress : null);
  const chatSteps = groupedPrimary || !chatRun ? [] : [...chatRun.steps], chatFees = new Map<string, readonly ReceiptValue[]>();
  /** One step's own run: its costs are that step's. A run of several states them beside the plan. */
  const keepFees = (live: ExecutionLifecycle | null) => { if (live?.steps.length === 1 && live.state === 'complete') chatFees.set(live.steps[0]!.id, projectLiveExecutionResult(live).fees); };
  if (chatSteps.length) keepFees(chatRun);
  for (const step of [...sequence?.completed ?? [], ...soleRestore?.completed ? [soleRestore.completed] : []]) {
    if (!step.runKey || !step.owner || chatSteps.some(row => row.id === step.nodeId)) continue;
    const run = completedRun(step);
    if (run) { chatSteps.push(...run.steps.filter(row => row.id === step.nodeId)); keepFees(run); }
  }
  const chatLinks = new Map<string, string[]>();
  if (tab === 'Execute' && runOnCards && ownWorkflowRun) {
    let offset = 0;
    for (const card of runOrder) {
      // One batch transaction can carry several cards: each of them links it, once.
      const links: string[] = [];
      for (const step of ownWorkflowRun.steps.slice(offset, offset + card.legs)) {
        const group = ownWorkflowRun.groups.find(g => g.steps[0] <= step.index && step.index <= g.steps[1]);
        for (const tx of [...step.outcome?.submissions ?? [], ...group?.submissions ?? []]) {
          if (tx.explorerUrl?.startsWith('https://') && !links.includes(tx.explorerUrl)) links.push(tx.explorerUrl);
        }
      }
      chatLinks.set(card.nodeId, links);
      offset += card.legs;
    }
  }
  const footerStatusSource = !chatFirst || simulationExpiredHere ? undefined : tab === 'Execute' ? executeSimulation : tab === 'Simulate' && groupedPrimary ? groupedSimulationFooter : footerSimulation;
  // V2: nothing beside the Canvas (or under the plan's rows) until the simulation has something to say: while it runs the footer and the round control say so.
  const stageSimulation = projectSimulation(runtimeWorkflow, context, simulationSource);
  const simulationSilent = Boolean(present) && !simulationExpiredHere && (groupedPrimary ? workflowRunHere.phase === 'reviewing' || !runReviewed && !workflowRunHere.error && !workflowRunHere.started && !workflowRunHere.run && !workflowRunHere.unloaded
    : Boolean(simulationSource.state.busy) || !authorization.key && stageSimulation.status !== 'blocked' && !stageSimulation.steps.some(step => step.result));
  // APPV2: the stage and its footer are named so an optional presentation receives the same two elements the Editor shows below.
  const stage = wrapStage(<main id="workspace" className={`main workflow-workspace${tab === 'Build' ? ' build-workspace' : ''}`} data-workspace-toolbox={tab === 'Build' ? workspaceToolboxMode : undefined} tabIndex={-1} aria-label={tr(tab === 'Build' ? 'Workflow workspace' : tab === 'Simulate' ? 'Simulation workspace' : 'Execution workspace')}>
      {tab === 'Build' && surface === 'workspace' && !approvalSlot && !approvalGate && <PublishedStudioMetadata/>}
      {bitcoinOrigin && tab !== 'Build' ? <section className="panel">
        <button type="button" className="simulation-back" onClick={() => setTab('Build')}>{tr('Back to the Canvas')}</button>
        {bitcoinBridgeRequest ? <BitcoinBridgeChatCard handoffId={automationId ?? undefined} key={JSON.stringify([state.workflow.workflowId, state.workflow.revision, bitcoinBridgeRequest])} request={bitcoinBridgeRequest}
          onContinue={tab === 'Simulate' ? () => setTab('Execute') : undefined}/>
          // The receiving wallet of the destination ecosystem is not known yet: said as the universal bridge says it, with Connect (nothing is assumed).
          : <div role="status"><p>{tr(destinationIssueMessage(universal.destinationIssue ?? DESTINATION_ISSUE.REQUIRED), bitcoinBridge!.destinationLabel, bitcoinBridge!.ecosystem === 'SOLANA' ? 'Solana' : 'EVM')}</p>
            {universal.destinationIssue !== DESTINATION_ISSUE.LOADING && <button type="button" onClick={() => void (bitcoinBridge!.ecosystem === 'SOLANA' ? jupiter.connect('solana:mainnet') : connectedWallet.connect())}>
              {tr(bitcoinBridge!.ecosystem === 'SOLANA' ? 'Connect a Solana wallet' : 'Connect an EVM wallet')}</button>}</div>}
      </section> : bitcoin && tab !== 'Build' ? <section className="panel">
        <button type="button" className="simulation-back" onClick={() => setTab('Build')}>{tr('Back to the Canvas')}</button>
        <BitcoinChatCard key={JSON.stringify([state.workflow.workflowId, state.workflow.revision])} locked
          onContinue={tab === 'Simulate' ? () => setTab('Execute') : undefined}
          request={{ intent: 'SEND', ...bitcoinSendRequest(bitcoin) }}/>
      </section> : tab === 'Execute' ? <ExecuteWorkspace completedReceipts={soleReceipt ? [{ number: 1, live: soleReceipt }] : undefined} detailsOnly={chatFirst} controls={lifecycleControls} groupedRun={groupedPrimary} reviewBlock={reviewBlock} canvasExecution={canvasExecution}
        primaryAction={groupedPrimary ? <UnlessCanvasHosts hosted={runOnCards}><button type="button" className="simulation-back" onClick={() => setTab('Build')}>{tr('Back to the Canvas')}</button></UnlessCanvasHosts> : executeAction}
        actionInFooter={chatFirst && !groupedPrimary && placement === 'footer'} stepAction={runningCardAction} reviewExpired={reviewExpiredHere && (!groupedPrimary || !workflowRunHere.review?.refusal && (!workflowRunHere.error || workflowRunHere.error === 'REVIEW_EXPIRED'))} runStarted={runOnCards} review={executeReview} facts={executeReadable('facts')} details={executeReadable('details')}
        workflowProgress={workflowProgress} continuation={executeContinuationShown} workflowName={workflowName} workflow={runtimeWorkflow} context={context} source={simulationSource} authorization={authorization} wallet={reviewBinding.wallet} execution={executionStart} progress={executionProgress} recovery={executionProgress.recovery} invalidWorkflow={Boolean(reviewError || authoringIncomplete)} backToBuild={() => setTab('Build')} backToSimulate={() => setTab('Simulate')} startNewWorkflow={startNewWorkflow} openDashboard={() => setTab('Dashboard')}
        workflowRun={groupedShown ? <EditorWorkflowRunPanel state={workflowRunHere} cardsShowRun={runOnCards} actionsOutside={reviewBlock && groupedPrimary} caution={elevatedSlippage(state.workflow) ? SLIPPAGE_WARNING : null} summary={<OperationSummary workflow={state.workflow} context={context}/>}/>
          : editorRun.offered ? <EditorRunAction workflow={state.workflow} readiness={editorRun} steps={sequence?.steps.length ?? 0} pageWide={surface === 'workspace' && Boolean(presentation)}/> : undefined}
        technicalDetails={engineering && (executionStart.started || executionProgress.started || recoveryPath || localCowIntent) ? stageContent : undefined}/> : tab === 'Simulate' ?
        <SimulateWorkspace detailsOnly={chatFirst} sequenceNote={sequenceNote} workflowName={workflowName} returnToBuild={chatFirst ? undefined : () => setTab('Build')} simulationSource={simulationSource} simulationReason={simulationReason} review={embeddedReview}
          simulateAction={chatFirst ? undefined : simulateAction}
          panelLabel={groupedPrimary ? runReviewed && !groupedReviewExpired && !runReviewed.refusal ? 'Simulation result' : 'Workflow simulation'
            : footerSimulation.subject === 'quote' ? 'Pool quote' : canvasAction.kind === 'approve' || canvasAction.kind === 'execute' ? 'Simulation result' : 'Workflow simulation'}
          renderPanel={chatFirst ? () => simulationSilent ? null : groupedPrimary
            ? <GroupedSimulationPanel nodes={reviewNodes} planShown={Boolean(presentation)} state={workflowRunHere} canvasWorkflow={state.workflow} context={context} action={actionsInFooter ? undefined : simulatePanelAction} next={actionsInFooter ? null : continueToAuthorization}/>
            : <ReviewSummaryPanel view={presentation ? 'facts' : 'panel'} stage="simulate" action={actionsInFooter ? undefined : simulatePanelAction} next={actionsInFooter ? undefined : continueToAuthorization} canvasWorkflow={state.workflow} workflow={runtimeWorkflow} context={context} source={simulationSource} authorization={authorization} wallet={reviewBinding.wallet}
            invalidWorkflow={Boolean(reviewError)} unavailableReason={simulationReason} sequenceNote={sequenceNote} sequence={sequencePresentation}/> : undefined}>
          {engineering && <details className="shell-details technical-workspace simulation-technical"><summary>{tr('View technical details')}</summary><ReviewTechnicalDetails authorization={authorization}/>{stageContent}</details>}
        </SimulateWorkspace> : stageContent}
      <MobileBuildNavigation stage={tab === 'Build' ? 'Build' : tab === 'Simulate' ? 'Simulate' : 'Execute'} pane={mobile.pane} onPane={mobile.show} unread={mobile.unread}/>
      {state.error && <div className="error-banner" role="alert"><strong>{tr("Edit not applied")}</strong><span>{tr(tab !== 'Build' ? 'Review the workflow configuration on the Canvas before simulating again.' : state.error)}</span></div>}
    </main>);
  const stageFooter = bitcoin || bitcoinOrigin ? <UnlessCanvasHosts hosted={Boolean(workflowControl)}>{bitcoinAction}</UnlessCanvasHosts> : (chatFirst || tab !== 'Execute' || reviewBlock) && <SummaryBar tab={tab} setTab={setTab} canvasOwnsAction actionOnCanvas={Boolean(runningCardAction || workflowControl)} canvasPrimaryAction={startOver && canvasAction.kind !== 'status' && !runningCardAction ? <>{startOver}{footerAction}</> : startOver} requestOpen={chatFirst && actionable && !workflowStarted && conversation.copilot.requestOpen()} primaryAction={footerAction ?? undefined} overview={footerOverview} showStep={showStep}
      simulationBlocked={Boolean(walletIssue || simulationDisabled || !actionable || lifecycleState.invalidWorkflow)} simulation={footerStatusSource} networkQuestion={networkQuestion}
      statusOverride={tab === 'Execute' && chatFirst ? executeStatus : null} stageBar={chatFirst && tab === 'Simulate'}
      stageNote={tab === 'Simulate' && chatFirst && !simulationReady && !executionUnderway && (groupedPrimary ? !runReviewed && !workflowRunHere.error
        : footerSimulation.status !== 'blocked' && footerSimulation.expiresAt === null) ? 'After simulating, you can review the details and then execute.' : null}/>;
  return framed(present ? present(shellView('editor', stage, { footer: stageFooter, workflowControl, hostsWallet: Boolean(runningCardAction && !groupedPrimary && (canvasAction.processing || ['approve', 'execute', 'continue'].includes(canvasAction.kind))),
    ...(tab === 'Execute' || tab === 'Build' && !groupedPrimary && (canvasExecution?.started || stepCardId && ['CONFIRM_EXECUTION', 'CONFIRM_CONTINUE', 'CONFIRM_CONTINUE_REVIEW'].includes(conversation.question ?? ''))) && !bitcoin && !bitcoinOrigin && chatFirst && (!liveExecution || liveExecution.runKey && canvasExecution?.runKeys.includes(liveExecution.runKey))
      ? { chatExecution: { active: stepCardId, nodes: canvasExecution?.nodes ?? {}, steps: chatSteps, links: chatLinks, fees: chatFees } } : {}, mobilePane: mobile.pane, chat, saveStatus: tab === 'Build' ? saveStatus : null })) : <div className="app-shell" inert={!interactive} data-mobile-pane={mobile.pane}><a className="skip-link" href="#workspace">{tr("Skip to workspace")}</a><TopBar attentionChain={headerChain} tab={tab} setTab={setTab} pathname={pathname ?? null} engineering={engineering} entry={entry} newWorkflow={startNewChatWorkflow}/>{betaNotice}
    {approvalSlot && <div className="approval-notice-slot" ref={approvalSlot}/>}
    {/* Execution UX regression fixes: no previous-workflow banner here. Previous and ongoing executions are in My Workflows (and the Dashboard);
        their records keep being reconciled server-side, and a run of the shown workflow is followed in place. */}
    <AutomationInbox owner={owner} proven={Boolean(owner && proof.proven === owner.address)} open={() => navigate?.('/app/automations')}/>
    {/* BUILD-FLOFI-CONVERSATIONAL-001: on Simulate and Execute the same conversation continues beside the stage (complementary to main). */}
    {stage}{/* BUILD-FLOFI-UX-EDITOR-FINOPS-001: one contextual footer on every stage of the public Editor (step count, the stage's status, ONE primary action). */}
    {stageFooter}
  </div>, canvasAutomation, estimateOwners, { stepper: editorStepper, networks: headNetworks, rename: setWorkflowName });
}

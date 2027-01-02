// SPDX-License-Identifier: AGPL-3.0-only
/** Observations only. This module cannot submit, retry, reconcile or recover an execution. */
import { EXECUTION_EXPLANATIONS, executionOutcome } from './execution-explanation';
import { BITCOIN_MAINNET, UNIVERSAL_NETWORKS, universalNetworkOfChain } from '@defi-workflow-engine/workflow-contracts';
import { financialAttemptState, refusedUnsent } from './financial-run-status';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import { CROSSCHAIN_ROUTER_PROFILES, ROBINHOOD_TESTNET_TRANSFER, solanaSwapRuntime } from '@defi-workflow-engine/action-registry';
import { isPristineDraft, type Workflow } from './initial-workflow';
import { composerActions, composerSummary } from './composer-presentation';
import { universalBridgeDetails } from './universal-bridge-authoring';
import { isUniswapPositionRecord, liquidityPositionActionLabel, simulationAmount, simulationProvider } from './simulation-presentation';
import { shellChainLabel } from './product-shell';
import type { ExecutionStepEvidence } from './execution-step-evidence';
import { EXECUTION_PHASE_LABEL, type ExecutionPhase } from './execution-phase';
import { bridgeRefundState, REFUND_NOTICE } from './sequence-restore';
import { awaitsNetworkFinality, DESTINATION_FINALITY_MESSAGE, REFUND_CONFIRMED_MESSAGE, REFUND_RECORDED_MESSAGE, refundObservationMessage, REPORTED_DELIVERY_FINALITY_LABEL, REPORTED_DELIVERY_FINALITY_MESSAGE, reportedDeliveryAwaitsFinality } from './financial-observation';
import type { ExecutionEvidence } from './execution-evidence';
import type { useSupply } from '../state/supply-store';
import type { useLending } from '../state/lending-store';
import type { useRouter } from '../state/router-store';
import type { usePublicTestnet } from '../state/public-testnet-store';
import type { useJupiter } from '../state/jupiter-store';
import type { useSolanaLiquidity } from '../state/solana-liquidity-store';
import type { useSolanaComposition } from '../state/solana-composition-store';
import type { useUniswapLiquidity } from '../state/uniswap-liquidity-store';
import type { useUniswapPosition } from '../state/uniswap-position-store';
import type { useRobinhoodTransfer } from '../state/robinhood-transfer-store';
import type { useSolanaTransfer } from '../state/solana-transfer-store';
import type { useSolanaLending } from '../state/solana-lending-store';
import type { useJupiterPerps } from '../state/jupiter-perps-store';
import { jupiterPerpsTitle } from './jupiter-perps-authoring';
import { JUPITER_PERPS_STATUS_LABEL, jupiterPerpsStatus } from './jupiter-perps-lifecycle';
import type { useModeA } from '../state/mode-a-store';
import type { useModeB } from '../state/mode-b-store';
import type { useComposition } from '../state/composition-store';
import type { useLiquidity } from '../state/liquidity-store';
import type { useCow } from '../state/cow-store';
import type { useUniversalRouter } from '../state/universal-router-store';
import { gaslessLifecycleState } from './gas-payment';
import { plannedSwapRequests, quoteDecimals } from './public-testnet-swap';
import { transferDetails } from './robinhood-transfer-authoring';
import { inCoinOf } from './coin-words';
import { nativeUnitOf } from './network-registry';
import { lendingView } from './supply-authoring';

/** A network fee paid, in the coin of the network that charged it. */
const nativeAmount = (chain: string, units: string | null | undefined) => { const coin = nativeUnitOf(chain); return simulationAmount(units, coin.decimals, coin.symbol); };

/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend transaction is titled by its operation. */
const LENDING_TITLES: Readonly<Record<'supply' | 'borrow' | 'repay' | 'withdraw', string>> = { supply: 'Supply', borrow: 'Borrow', repay: 'Repay', withdraw: 'Withdraw' };
/** A send step's configured recipient, when the node states one (display only; never a destination FloFi chose). */
function configuredRecipient(node: Workflow['nodes'][number]): { recipient?: string } {
  try { const recipient = transferDetails(node as Parameters<typeof transferDetails>[0])?.recipient; return recipient ? { recipient } : {}; }
  catch { return {}; }
}

type ReadonlyStore<T> = Omit<T, { [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T]>;
export type ExecutionLifecycleSource =
  | { kind: 'supply'; state: ReadonlyStore<ReturnType<typeof useSupply>> }
  | { kind: 'lending'; state: ReadonlyStore<ReturnType<typeof useLending>> }
  | { kind: 'router'; state: ReadonlyStore<ReturnType<typeof useRouter>> }
  | { kind: 'universal'; state: ReadonlyStore<ReturnType<typeof useUniversalRouter>> }
  | { kind: 'public'; state: ReadonlyStore<ReturnType<typeof usePublicTestnet>> }
  | { kind: 'solana-swap'; state: ReadonlyStore<ReturnType<typeof useJupiter>> }
  | { kind: 'solana-pool'; state: ReadonlyStore<ReturnType<typeof useSolanaLiquidity>> }
  | { kind: 'solana-composition'; state: ReadonlyStore<ReturnType<typeof useSolanaComposition>> }
  /** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a mint run (the mint store) or a position-management run (the Uniswap position store). */
  | { kind: 'uniswap-pool'; state: ReadonlyStore<ReturnType<typeof useUniswapLiquidity>> | ReadonlyStore<ReturnType<typeof useUniswapPosition>> }
  | { kind: 'transfer'; state: ReadonlyStore<ReturnType<typeof useRobinhoodTransfer>> }
  | { kind: 'solana-transfer'; state: ReadonlyStore<ReturnType<typeof useSolanaTransfer>> }
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: one owner-signed Kamino Lend / Jupiter Lend transaction. */
  | { kind: 'solana-lending'; state: ReadonlyStore<ReturnType<typeof useSolanaLending>> }
  | { kind: 'solana-perps'; state: ReadonlyStore<ReturnType<typeof useJupiterPerps>> }
  | { kind: 'fork-swap'; state: ReadonlyStore<ReturnType<typeof useModeA>> }
  | { kind: 'fork-pool'; state: ReadonlyStore<ReturnType<typeof useLiquidity>> }
  | { kind: 'delegated-swap'; state: ReadonlyStore<ReturnType<typeof useModeB>> }
  | { kind: 'composition'; state: ReadonlyStore<ReturnType<typeof useComposition>> }
  | { kind: 'cow'; state: ReadonlyStore<ReturnType<typeof useCow>> }
  | { kind: 'unavailable'; state: { busy: boolean | string | null; error: string | null } };
export type LifecycleState = 'waiting' | 'preparing' | 'wallet' | 'submitting' | 'submitted' | 'pending' | 'confirmed' | 'failed' | 'uncertain' | 'signed' | 'posted' | 'settling' | 'partial' | 'cancelled' | 'expired' | 'not-submitted' | 'refunded';
const labels: Record<LifecycleState, string> = {
  'not-submitted': 'Not submitted', waiting: 'Waiting', preparing: 'Preparing request', wallet: 'Confirm in wallet', submitting: 'Submitting', submitted: 'Transaction submitted', pending: 'Pending confirmation',
  confirmed: 'Confirmed', failed: 'Failed', uncertain: 'Execution status uncertain', signed: 'Order signed', posted: 'Order posted', settling: 'Settlement pending', partial: 'Partially settled', cancelled: 'Cancelled', expired: 'Transaction expired', refunded: 'Refunded',
};
/** BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): a bridge whose delivery is verified on the destination and not yet definitively reconciled. */
/**
 * BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P03): a delivery FloFi verified in a canonical destination block is said as delivered, apart from its final
 * confirmation (still pending: never "completed"). A transfer only seen on the destination network (Bitcoin confirmations missing), or one whose latest
 * verification did not tie it to this order (`universalDeliveryVerified`), keeps "observed".
 */
export const universalDeliveryVerified = (record: { readonly destination?: unknown; readonly error?: string | null } | null | undefined): boolean =>
  Boolean(record?.destination) && !['UNIVERSAL_DELIVERY_ORDER_NOT_BOUND', 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE'].includes(record?.error ?? '');
export const DELIVERED_LABEL = 'Delivered · awaiting final confirmation';
export const DESTINATION_OBSERVED_LABEL = 'Transfer observed on destination chain';
export const DESTINATION_OBSERVED_MESSAGE = 'FloFi is checking the final result. The status updates on its own; nothing to sign.';
/** Whether a live label says that the destination side was found and only its confirmation is missing. */
export const awaitsFinalConfirmation = (label: string): boolean => label === DELIVERED_LABEL || label === DESTINATION_OBSERVED_LABEL;
/** A network as the phase labels name it: its product name, never its chain id (board 16). */
export const phaseNetwork = (chain: string) => shellChainLabel(chain).replace(/ \(\d+\)$/, '');
/** Words an operation by its phase from the shared vocabulary (`{0}`: its network), keeping its lifecycle state. */
function phrase(op: LifecycleOperation, phase: ExecutionPhase, chain = op.chain) {
  op.phase = phase; op.label = EXECUTION_PHASE_LABEL[phase];
  if (EXECUTION_PHASE_LABEL[phase].includes('{0}')) op.labelArgs = [phaseNetwork(chain)]; else delete op.labelArgs;
}
export function transactionLifecycle(state: string | null, hash: string | null, signing = false, verified = false): LifecycleState {
  if (['REVERTED', 'FAILED', 'REJECTED'].includes(state ?? '')) return 'failed';
  if (state === 'EXPIRED') return 'expired';
  if (state === 'CANCELLED') return 'cancelled';
  if (state === 'REFUNDED') return 'refunded';
  if (state === 'NOT_SUBMITTED') return 'not-submitted';
  if (['SUBMISSION_RESULT_UNKNOWN', 'UNKNOWN', 'INCONCLUSIVE', 'DIVERGENT', 'NOT_FOUND', 'RECONCILIATION_REQUIRED'].includes(state ?? '') && !verified) return 'uncertain';
  if (verified || state === 'CONFIRMED' || state === 'RECONCILED') return 'confirmed';
  if (state === 'PENDING') return 'pending';
  if (signing && !hash && ['PREPARED', 'SUBMITTING'].includes(state ?? '')) return 'wallet';
  if (state === 'HASH') return 'submitted';
  if (state === 'SUBMITTING') return hash ? 'submitted' : 'uncertain';
  if (state === 'PREPARED' || state === 'RESERVED') return 'preparing';
  return state ? 'uncertain' : 'waiting';
}
export function intentLifecycle(state: string): LifecycleState {
  const map: Record<string, LifecycleState> = { REVIEWED: 'waiting', SIGNED: 'signed', POSTING: 'submitting', POSTED: 'posted', OPEN: 'settling', PARTIALLY_FILLED: 'partial', FULFILLED: 'settling', RECONCILIATION_REQUIRED: 'settling', RECONCILED: 'confirmed', EXPIRED: 'expired', CANCELLED: 'cancelled', CANCEL_REQUESTED: 'settling' };
  return map[state] ?? 'uncertain';
}
/** Explorer profiles already used by these runtimes. Local hashes never link to a public explorer. */
export function executionExplorer(chain: string, hash: string, local = false): string | null {
  if (local) return null;
  if (chain.startsWith('solana:')) return /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(hash) ? solanaSwapRuntime(chain)?.explorerTx(hash) ?? null : null;
  // BTC-NATIVE-001: a Bitcoin Mainnet delivery (64-hex txid, no prefix) links to the network's public explorer.
  if (chain === BITCOIN_MAINNET) return /^[0-9a-f]{64}$/.test(hash) ? `${UNIVERSAL_NETWORKS.bitcoin.explorer}tx/${hash}` : null;
  if (!/^0x[0-9a-f]{64}$/i.test(hash)) return null;
  if (chain === ROBINHOOD_TESTNET_TRANSFER.chain) return `${ROBINHOOD_TESTNET_TRANSFER.explorer}/tx/${hash}`;
  for (const profile of Object.values(CROSSCHAIN_ROUTER_PROFILES)) {
    if (profile.source.chain === chain) return `${profile.source.explorer.replace(/\/$/, '')}/tx/${hash}`;
    if (profile.destination.chain === chain) return `${profile.destination.explorer.replace(/\/$/, '')}/tx/${hash}`;
  }
  const network = universalNetworkOfChain(chain);
  return network?.ecosystem === 'EVM' ? `${network.explorer}tx/${hash}` : null;
}
/**
 * BUILD-FLOFI-BRIDGE-LIVE-FIX-003: `wallet` — whether the operation is a request the owner's wallet signs (an approval, deposit, swap, wrap or
 * signed intent). A bridge's destination settlement is provider-side execution FloFi only observes and reconciles: never a wallet request.
 */
/**
 * P0 hotfix (execution continuity): `phase`/`labelArgs` — where an operation's lifecycle state alone would word a fact wrongly (a bridge deposit
 * confirmed at the source whose delivery is pending read "Pending confirmation" beside the confirmed deposit), its phase from the shared vocabulary
 * (`execution-phase.ts`) and the label's parameters (a network name, passed to the translator as `{0}`). The state machine (`state`) is unchanged.
 */
export type LifecycleOperation = { id: string; nodeId: string; title: string; state: LifecycleState; label: string; hash: string | null; chain: string; explorer: string | null; fee: string | null; approval: boolean; intent: boolean; wallet: boolean;
  phase?: ExecutionPhase; labelArgs?: readonly string[];
  providerExplorer?: string;
  /** BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (§9.2): the delivery is verified on the destination and only network finality remains. */
  awaitingFinality?: boolean;
  /** BUILD-P0-MAINNET-EXECUTION-RELIABILITY: why a request was not submitted (the attempt's closed refusal code), for the owner's sentence. */
  reason?: string };
export type LifecycleStep = { id: string; number: number; action: string; input: string; pair: string | null; network: string; provider: string | null; tokens: string[]; state: LifecycleState; label: string; operations: LifecycleOperation[];
  labelArgs?: readonly string[];
  /** BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: a send step's configured recipient (display only; the execution receipt names where it went). */
  recipient?: string };
export type ExecutionLifecycle = { started: boolean; restored: boolean; local: boolean; matchesWorkflow?: boolean;
  /** BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F): the run belongs to another workflow identity than an explicitly created new Canvas. */
  detached?: boolean; planUnavailable?: boolean; stepEvidence?: Record<string, ExecutionStepEvidence>; evidence?: ExecutionEvidence; steps: LifecycleStep[]; active: LifecycleStep | null; completed: number; label: string; message: string; state: 'idle' | 'active' | 'complete' | 'attention' | 'uncertain' | 'refunded'; runKey: string | null; fingerprint: string; busy: boolean;
  /** `whileBridgeSettles`. */ bridgeSettles?: true };
/**
 * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a step's finished run while a bridge before it still settles. The step is done and the workflow is not: its execution is no result yet, so nothing starts
 * over, and it is not edited, because the step counts as completed only once the bridge does. `more`: another step comes after it.
 */
export const whileBridgeSettles = <T extends ExecutionLifecycle>(run: T, more: boolean): T => ({ ...run, state: 'active', active: null, bridgeSettles: true, label: EXECUTION_PHASE_LABEL.DELIVERED_SETTLING,
  message: more ? 'The next step starts once the network confirms it.' : 'Nothing else to sign.' });

/** BUILD-FLOFI-PRODUCT-FIX-005 (P01): operation states in which FloFi itself is still working (a request in flight or a settlement being verified). */
const PROCESSING_STATES: ReadonlySet<LifecycleState> = new Set(['preparing', 'submitting', 'submitted', 'pending', 'signed', 'posted', 'settling', 'partial']);
/**
 * BUILD-FLOFI-PRODUCT-FIX-005 (P01): an execution is processing — its status indicator pulses — only while it is active, something is genuinely in
 * flight, and nothing waits for the owner (no wallet prompt open). Complete, failed, uncertain, refunded or owner-action states never pulse.
 * Presentation only: no state, gate or request depends on it.
 */
export function executionProcessing(lifecycle: Pick<ExecutionLifecycle, 'state' | 'steps'> | null | undefined): boolean {
  if (!lifecycle || lifecycle.state !== 'active') return false;
  const operations = lifecycle.steps.flatMap(step => step.operations);
  return !operations.some(op => op.state === 'wallet') && operations.some(op => PROCESSING_STATES.has(op.state));
}

/**
 * BUILD-FLOFI-MAINNET-EXEC-002 review round 3: a router or universal attempt that was CANCELLED (a proven pre-broadcast refusal: the wallet
 * declined with no result, the hand-off refused it, or FloFi refused a signed transaction before broadcasting it) under another Review than the
 * record's current one, i.e. superseded by the run's in-place re-quote. It carries no transaction hash and can no longer move funds. Any
 * other state (sent, unknown, pending, reverted…) and any attempt with a hash always counts.
 */
export function supersededUnsent(attempt: { readonly state: string; readonly reviewCommitment?: string; readonly transactionHash?: string | null; readonly replacementHash?: string | null },
  commitment: string | undefined): boolean {
  return attempt.state === 'CANCELLED' && !attempt.transactionHash && !attempt.replacementHash
    && Boolean(attempt.reviewCommitment) && Boolean(commitment) && attempt.reviewCommitment !== commitment;
}
/** Records the closed refusal code of a request that provably was not submitted (no hash; its attempt reads NOT_SUBMITTED). */
function notSubmittedReason(op: LifecycleOperation, attempt: { readonly state: string; readonly note: string | null; readonly step?: string } | undefined) {
  if (op.state === 'not-submitted' && !op.hash && attempt?.note && /^[A-Z][A-Z0-9_]{2,80}$/.test(attempt.note)) op.reason = attempt.note;
}
/**
 * `freshWorkflow` (BUILD-P0-MAINNET-EXECUTION-RELIABILITY, Incident F): the Canvas is a workflow the owner explicitly created with New workflow.
 * A run of ANOTHER workflow identity is then `detached` from it — final or not — so a previous run's progress, errors or late status updates
 * never appear on the new Canvas. Detaching is presentation only: the run's record, server-side observation and reconciliation are untouched,
 * and it stays in the Dashboard and History.
 */
export function projectExecutionLifecycle(currentWorkflow: Workflow, context: ReviewContext, source: ExecutionLifecycleSource, options: { readonly freshWorkflow?: boolean } = {}): ExecutionLifecycle {
  let workflow = currentWorkflow, runKey: string | null = null, local = false, restored = false, superseded = false;
  /** A position-management run names its step by its operation (never by the pool node's descriptive maxima, which it never deposits). */
  let positionStep: { readonly nodeId: string; readonly action: string; readonly input: string } | null = null;
  const reconciliation = source.kind === 'fork-swap' ? source.state.execution?.evidence.at(-1)?.outcome : source.kind === 'fork-pool' ? source.state.status?.reconciliation?.outcome : null;
  const runUncertain = ['DIVERGENT', 'INCONCLUSIVE'].includes(reconciliation ?? '') || 'record' in source.state && source.state.record && 'verdict' in source.state.record && ['DIVERGENT', 'INCONCLUSIVE'].includes(source.state.record.verdict);
  const runFailed = source.kind === 'lending' && source.state.record?.status === 'FAILED';
  const operations: LifecycleOperation[] = [];
  const state = source.state;
  const signing = 'signing' in state && state.signing;
  const select = (saved: Workflow, key: string, provenance: string, recovered = false) => { workflow = saved; runKey = key; local = ['MOCKED', 'FORK_REPRODUCED'].includes(provenance); restored = recovered; };
  const actionId = (action: string) => composerActions(workflow).find(node => node.actionType === action)?.nodeId ?? composerActions(workflow)[0]?.nodeId ?? '';
  const add = (id: string, nodeId: string, title: string, chain: string, raw: string | null, hash: string | null = null, verified = false, approval = false, fee: string | null = null, intent = false) => {
    const status = intent ? intentLifecycle(raw ?? 'REVIEWED') : transactionLifecycle(raw, hash, Boolean(signing), verified);
    const label = intent && raw === 'EXPIRED' ? 'Order expired' : intent && raw === 'CANCEL_REQUESTED' ? 'Cancellation requested' : intent && raw === 'POSTING' ? 'Posting order' : intent && status === 'confirmed' ? 'Settled' : status === 'failed' && raw === 'REJECTED' ? 'Wallet request declined' : labels[status];
    operations.push({ id, nodeId, title, chain, state: status, label, hash, explorer: hash ? executionExplorer(chain, hash, local) : null, fee, approval, intent, wallet: id !== 'destination' });
  };
  switch (source.kind) {
    case 'supply': {
      const r = source.state.record; if (!r) break;
      select(r.review.workflow, r.id, r.provenance, source.state.recovered);
      const nodeId = actionId(r.review.withdraw ? 'withdraw' : r.review.repay ? 'repay' : r.review.borrow ? 'borrow' : 'supply');
      const latest = (step: string) => r.attempts.filter(a => a.step === step).at(-1);
      if (r.review.approvalRequired || latest('APPROVAL')) { const a = latest('APPROVAL'); add('approval', nodeId, `Approve ${lendingView(r.review.chain, r.review.asset).asset}`, r.review.chain, a?.state ?? null, a?.transactionHash ?? null, Boolean(a?.reconciled || r.approvalProof), true); }
      const step = r.review.withdraw ? 'WITHDRAW' : r.review.repay ? 'REPAY' : r.review.borrow ? 'BORROW' : 'SUPPLY', a = latest(step);
      add(step, nodeId, step.charAt(0) + step.slice(1).toLowerCase(), r.review.chain, a?.state ?? null, a?.transactionHash ?? null, Boolean(a?.reconciled));
      if (r.notSubmitted) for (const op of operations) if (op.state !== 'confirmed' && op.state !== 'waiting') { op.state = 'not-submitted'; op.label = labels['not-submitted']; }
      break;
    }
    case 'lending': {
      const r = source.state.record, q = r?.reviews.at(-1); if (!r || !q) break;
      select(q.workflow, r.id, r.provenance, source.state.recovered);
      // Earlier completed calls can disappear from refreshed Reviews. Keep their real attempts in the run.
      const calls = [...r.reviews.flatMap(review => review.calls)].filter((call, index, all) => all.findIndex(c => c.id === call.id) === index);
      for (const call of calls) {
        const a = r.attempts.filter(a => a.step === call.id).at(-1), approval = call.id.includes('APPROVAL');
        const observed = a ? r.observations.filter(o => o.attemptId === a.id).at(-1) : null;
        const title = approval ? 'Approve USDC' : call.id.charAt(0) + call.id.slice(1).toLowerCase();
        add(call.id, call.nodeId, title, q.manifest.owner.chainId, a?.state ?? null, a?.hash ?? null, Boolean(a?.reconciled), approval, observed?.cost ? nativeAmount(q.manifest.owner.chainId, observed.cost) : null);
        if (a?.notSubmitted && !a.reconciled) { const op = operations.at(-1)!; op.state = 'not-submitted'; op.label = labels['not-submitted']; }
      } break;
    }
    case 'public': {
      const r = source.state.run; if (!r) break;
      select(r.workflow, r.quote.executionId, r.quote.provenance ?? 'PUBLIC_TESTNET', source.state.recoveryOnly);
      const nodeId = r.quote.nodeId, chain = `eip155:${r.quote.chainId}`;
      const approve = r.attempts.filter(a => a.step === 'approval').at(-1), swap = r.attempts.filter(a => a.step === 'swap').at(-1);
      const last = r.attempts.at(-1);
      // P0 hotfix (execution continuity): an approval whose receipt confirmed IS confirmed (it used to read "Pending confirmation" on owner-bound
      // networks until its allowance read-back, beside its confirmed transaction). Continuing to the swap still waits for that read-back: the
      // runtime observes it first (read-only), and the swap needs its own wallet confirmation (and its own fresh Review, unless this one also bound it: P06).
      if (approve) add('approval', nodeId, `Approve ${r.quote.inputSymbol}`, chain, r.divergence && last === approve ? 'DIVERGENT' : approve.state,
        approve.txHash, false, true, nativeAmount(chain, approve.receipt?.gasCostWei));
      // MASTER-003 P06/P07: before the first request, an approval the Review bound is one of the wallet confirmations that follow.
      else if (!r.attempts.length && plannedSwapRequests(r)?.includes('approval')) add('approval', nodeId, `Approve ${r.quote.inputSymbol}`, chain, null, null, false, true);
      // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: a 0x Gasless swap is the owner's typed-data signatures, relayed to 0x and settled by its relayer;
      // its fee is the token amount 0x took out of the swap (the owner paid no ETH).
      const gasless = r.gasless?.filter(a => a.state !== 'ABANDONED').at(-1), zx = r.quote.gas?.zeroEx ?? null;
      if (gasless) add('swap', nodeId, 'Swap', chain, r.divergence ? 'DIVERGENT' : gaslessLifecycleState(gasless.state, r.outcome !== null, gasless.final), gasless.txHash, false, false,
        gasless.state === 'CONFIRMED' && zx ? simulationAmount(zx.gasFee.amount, zx.gasFee.token === r.quote.inputToken ? quoteDecimals(r.quote, 'input') : quoteDecimals(r.quote, 'output'),
          zx.gasFee.token === r.quote.inputToken ? r.quote.inputSymbol : r.quote.outputSymbol) : null);
      // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: a WETH9 conversion is one wallet request of its own kind, named as such.
      else add('swap', nodeId, r.quote.conversion === 'WRAP' ? inCoinOf(chain, 'Wrap ETH') : r.quote.conversion === 'UNWRAP' ? inCoinOf(chain, 'Unwrap WETH') : 'Swap', chain, r.divergence ? 'DIVERGENT' : r.quote.ownerReview && swap?.state === 'CONFIRMED' && !r.outcome ? 'PENDING' : swap?.state ?? null,
        swap?.txHash ?? null, false, false, nativeAmount(chain, swap?.receipt?.gasCostWei));
      // A swap confirmed on its network whose outcome FloFi has not reconciled yet: still not complete (the step counts only once reconciled), and
      // worded as what it is — confirmed on that network — never "Pending confirmation".
      if (!r.divergence && r.quote.ownerReview && swap?.state === 'CONFIRMED' && !r.outcome) phrase(operations.at(-1)!, 'CONFIRMED_AT_SOURCE');
      break;
    }
    case 'router': {
      const r = source.state.record; if (!r) break;
      select(r.workflow, r.id, r.provenance, source.state.recovered);
      const nodeId = r.review.nodeId;
      // BUILD-FLOFI-MAINNET-EXEC-002 review round 3: a never-sent (CANCELLED) attempt of an earlier Review of this same run was superseded by its
      // in-place re-quote: it stays in the record and its evidence, but the step now waits for the fresh Review (never "needs attention").
      const attempts = r.attempts.filter(a => !supersededUnsent(a, r.review.commitment)); superseded ||= attempts.length < r.attempts.length;
      const calls = [...new Set([...attempts.map(a => a.step), ...r.review.calls.map(call => call.purpose === 'APPROVAL' ? 'APPROVAL' as const : 'DEPOSIT' as const)])];
      for (const step of calls) {
        const a = attempts.filter(a => a.step === step).at(-1);
        add(step, nodeId, step === 'APPROVAL' ? `Approve ${r.review.route.inputToken.symbol}` : 'Bridge deposit', r.review.intent.sourceChain, financialAttemptState(a), a?.replacementHash ?? a?.transactionHash ?? null, Boolean(a?.reconciled), step === 'APPROVAL', nativeAmount(r.review.intent.sourceChain, a?.receipt?.gasCostWei));
        notSubmittedReason(operations.at(-1)!, a);
      }
      const settling = ['SOURCE_CONFIRMED', 'IN_FLIGHT', 'DESTINATION_OBSERVED'].includes(r.phase);
      const destinationState = r.verdict === 'RECONCILED' ? 'CONFIRMED' : r.verdict === 'REFUNDED' ? 'REFUNDED'
        : ['RECOVERY_REQUIRED', 'RECONCILIATION_REQUIRED'].includes(r.phase) || r.verdict === 'DIVERGENT' ? 'INCONCLUSIVE' : r.verdict === 'FAILED' ? 'FAILED' : settling ? 'PENDING' : null;
      add('destination', nodeId, r.refund ? 'Refund' : 'Destination settlement', r.refund ? r.review.intent.sourceChain : r.review.intent.destinationChain,
        destinationState, r.destination?.transactionHash ?? r.refund?.transactionHash ?? null, r.verdict === 'RECONCILED');
      // P0 hotfix: the deposit confirmed at the source and the fill not reconciled yet reads "Waiting for delivery on <destination>".
      // BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): once the fill is verified on the destination (the record holds it) and only finality
      // and the definitive reconciliation remain, it reads "Transfer observed on <destination>" — still pending, never completed.
      if (destinationState === 'PENDING') phrase(operations.at(-1)!, r.destination ? 'DESTINATION_OBSERVED' : 'AWAITING_DESTINATION');
      if (destinationState === 'PENDING' && r.destination && awaitsNetworkFinality(r.observation)) operations.at(-1)!.awaitingFinality = true;
      break;
    }
    case 'universal': {
      const r = source.state.record; if (!r) break;
      select(r.workflow, r.id, r.provenance, source.state.recovered);
      const nodeId = r.review.nodeId, src = r.review.source, chain = r.review.route.sourceChain;
      // Review round 3: as for the router, a superseded never-sent attempt does not hold its step after the in-place re-quote.
      const attempts = r.attempts.filter(a => !supersededUnsent(a, r.review.commitment)); superseded ||= attempts.length < r.attempts.length;
      // BUILD-FLOFI-MAINNET-EXEC-002: an unwrapping route's own WETH → ETH unwrap is a wallet request of its own, before the deposit.
      const calls = [...new Set([...attempts.map(a => a.step), ...(src.ecosystem === 'EVM' ? src.calls.map(c => c.purpose === 'APPROVAL' ? 'APPROVAL' as const
        : c.purpose === 'UNWRAP' ? 'UNWRAP' as const : 'DEPOSIT' as const) : ['DEPOSIT' as const])])];
      for (const step of calls) {
        const a = attempts.filter(x => x.step === step).at(-1), gas = a?.ecosystem === 'EVM' ? nativeAmount(chain, a.receipt?.gasCostWei)
          : a?.ecosystem === 'SOLANA' ? simulationAmount(a.feeLamports, 9, 'SOL') : null;
        add(step, nodeId, step === 'APPROVAL' ? `Approve ${r.review.route.inputToken.symbol}` : step === 'UNWRAP' ? `Unwrap ${r.review.route.inputToken.symbol} to ETH` : 'Bridge deposit', chain, refusedUnsent(a) ? 'NOT_SUBMITTED' : financialAttemptState(a),
          a?.ecosystem === 'EVM' ? a.replacementHash ?? a.transactionHash : a?.transactionHash ?? null, Boolean(a?.reconciled), step === 'APPROVAL', gas);
        notSubmittedReason(operations.at(-1)!, a);
        if (step === 'DEPOSIT' && r.source?.final === false) operations.at(-1)!.label = 'Source transaction confirmed · awaiting source finality';
      }
      const processing = r.verdict === 'PENDING' && r.error === 'UNIVERSAL_PROVIDER_PROCESSING';
      const settling = ['SOURCE_CONFIRMED', 'IN_FLIGHT', 'DESTINATION_OBSERVED'].includes(r.phase);
      const refundStatus = r.verdict === 'PENDING' ? refundObservationMessage(r.error) : null;
      const awaitingRefund = refundStatus && r.error !== 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_NO_AUTOMATIC_REFUND';
      const observedBitcoin = r.verdict === 'PENDING' && r.error === 'UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS' ? r.bitcoinDelivery : undefined;
      const destinationState = r.verdict === 'RECONCILED' ? 'CONFIRMED' : r.verdict === 'REFUNDED' ? 'REFUNDED' : awaitingRefund || observedBitcoin || processing ? 'PENDING'
        : ['RECOVERY_REQUIRED', 'RECONCILIATION_REQUIRED'].includes(r.phase) || r.verdict === 'DIVERGENT' ? 'INCONCLUSIVE'
        : r.verdict === 'FAILED' ? 'FAILED' : settling ? 'PENDING' : null;
      add('destination', nodeId, r.refund ? 'Refund' : 'Destination delivery', r.refund?.chainId ?? r.review.route.destinationChain, destinationState,
        r.refund?.transactionHash ?? r.destination?.transactionHash ?? observedBitcoin?.transactionHash ?? null, r.verdict === 'RECONCILED');
      const op = operations.at(-1)!;
      if (r.verdict === 'DIVERGENT') op.label = 'Manual attention required';
      else if (r.verdict === 'PENDING' && r.lastHint?.status === 'REFUNDED') {
        const hash = r.lastHint.refundTxHashes[0];
        op.label = hash ? 'Refund pending verification' : 'Refund reported · awaiting transaction reference';
        // A Bitcoin purchase can only verify a refund on its origin network. Keep the provider's candidate distinct from a verified hash.
        const link = hash && r.review.route.destinationChain === BITCOIN_MAINNET && executionExplorer(r.review.route.sourceChain, hash, local);
        if (link) op.providerExplorer = link;
      }
      else if (refundStatus) op.label = r.error === 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_NO_AUTOMATIC_REFUND' ? 'Provider rejected · automatic refund unavailable' : 'Provider rejected · refund expected';
      else if (observedBitcoin && !r.destination) {
        op.phase = 'DESTINATION_OBSERVED';
        op.label = observedBitcoin.confirmations === 0 ? 'Bitcoin transaction observed' : 'Awaiting Bitcoin confirmations: {0}/{1}';
        if (observedBitcoin.confirmations > 0) op.labelArgs = [String(observedBitcoin.confirmations), String(observedBitcoin.required)];
        op.awaitingFinality = true;
      }
      else if (r.verdict === 'PENDING' && r.destination) {
        // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (§9.2): the delivery is verified on the destination (never "Waiting for delivery", never a
        // wallet request to confirm): the shared DESTINATION_OBSERVED phase, still pending, worded by what remains — finality, then reconciliation.
        op.label = r.destination.final ? 'Destination observed · awaiting reconciliation' : 'Destination observed · awaiting finality';
        // A recovery or reconciliation that needs attention is never worded as observed (the router's own rule).
        if (destinationState === 'PENDING') {
          op.phase = 'DESTINATION_OBSERVED'; delete op.labelArgs;
          if (!r.destination.final || r.source?.final === false || awaitsNetworkFinality(r.observation)) op.awaitingFinality = true;
        }
      }
      else if (r.verdict === 'PENDING' && r.lastHint?.status === 'FILLED') {
        op.label = r.phase === 'RECOVERY_REQUIRED' ? 'Delivery needs attention · provider report still unverified'
          : 'Provider reports delivery · awaiting independent verification';
        if (reportedDeliveryAwaitsFinality(r)) { op.label = REPORTED_DELIVERY_FINALITY_LABEL; op.labelArgs = [phaseNetwork(op.chain)]; }
        const hash = r.lastHint.destinationTxHashes[0];
        const link = hash && executionExplorer(op.chain, hash, r.provenance === 'MOCKED');
        if (link) op.providerExplorer = link;
      }
      else if (processing) op.label = 'Provider processing';
      else if (r.phase === 'RECOVERY_REQUIRED') op.label = 'Manual attention required';
      else if (destinationState === 'PENDING' && r.source?.final === false) op.label = 'Awaiting source finality';
      else if (destinationState === 'PENDING' && r.lastHint?.status === 'PENDING') op.label = 'Provider processing';
      else if (destinationState === 'PENDING') phrase(op, 'AWAITING_DESTINATION');
      break;
    }
    case 'uniswap-pool': {
      const r = source.state.record; if (!r) break;
      select(r.workflow, r.id, r.provenance, source.state.recovered);
      if (isUniswapPositionRecord(r)) {
        // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: one operation, one wallet request; a never-sent attempt of an earlier Review does not hold it.
        const nodeId = composerActions(workflow)[0]?.nodeId ?? '', chain = `eip155:${r.review.chainId}`, q = r.review;
        const attempts = r.attempts.filter(a => !supersededUnsent(a, q.commitment)); superseded ||= attempts.length < r.attempts.length;
        const a = attempts.at(-1), title = liquidityPositionActionLabel(q.operation, q.close);
        add(q.operation, nodeId, title, chain, financialAttemptState(a), a?.replacementHash ?? a?.transactionHash ?? null, Boolean(a?.reconciled && r.verdict === 'RECONCILED'), false,
          nativeAmount(chain, a?.receipt?.gasCostWei));
        notSubmittedReason(operations.at(-1)!, a);
        const share = q.operation === 'EXIT' ? '100%' : q.partBps !== null ? `${(q.partBps / 100).toFixed(2).replace(/\.?0+$/, '')}%` : null;
        positionStep = { nodeId, action: title, input: share ? `${share} · #${q.position.tokenId}` : `#${q.position.tokenId}` };
        break;
      }
      const nodeId = composerActions(workflow)[0]?.nodeId ?? '', chain = `eip155:${r.review.chainId}`;
      // BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01): a Review refreshed in place lists only the requests still needed (an approval whose
      // allowance now suffices is not asked again), so the run's confirmed steps are kept from its attempts, as for lending; a never-sent
      // attempt of an earlier Review (superseded by that refresh) does not hold its step, as for the bridges.
      const attempts = r.attempts.filter(a => !supersededUnsent(a, r.review.commitment)); superseded ||= attempts.length < r.attempts.length;
      const order = ['APPROVE_TOKEN0', 'APPROVE_TOKEN1', 'MINT'] as const;
      const steps = order.filter(step => r.review.calls.some(c => c.step === step) || attempts.some(a => a.step === step && a.state === 'CONFIRMED'));
      for (const step of steps) {
        const a = attempts.filter(a => a.step === step).at(-1), approval = step !== 'MINT';
        add(step, nodeId, approval ? `Approve ${step === 'APPROVE_TOKEN0' ? r.review.token0.symbol : r.review.token1.symbol}` : 'Add liquidity', chain, financialAttemptState(a), a?.replacementHash ?? a?.transactionHash ?? null, Boolean(a?.reconciled), approval, nativeAmount(chain, a?.receipt?.gasCostWei));
        // A record from before EXEC-01 (incident balp-ae7ef0ce…): the hand-off refused a request that had been prepared after its own Review
        // expired. The record proves the expiry (the attempt's Review and its creation time), so the owner is told that, not a generic refusal.
        const expiredBeforeHandoff = a?.state === 'CANCELLED' && a.note === 'UNISWAP_WALLET_HANDOFF_NOT_AUTHORIZED' && a.reviewCommitment === r.review.commitment &&
          Date.parse(a.createdAt) >= Date.parse(r.review.expiresAt);
        notSubmittedReason(operations.at(-1)!, expiredBeforeHandoff ? { ...a, note: 'UNISWAP_REVIEW_EXPIRED' } : a);
      } break;
    }
    case 'solana-swap': case 'solana-pool': case 'solana-transfer': case 'solana-lending': case 'solana-perps': {
      const r = source.state.record; if (!r) break;
      select(r.review.workflow, r.id, r.provenance, source.state.recovered);
      const title = source.kind === 'solana-swap' ? 'Swap' : source.kind === 'solana-transfer' ? 'Send'
        : source.kind === 'solana-lending' ? LENDING_TITLES[source.state.record!.review.operation]
        : source.kind === 'solana-perps' ? jupiterPerpsTitle(source.state.record!.review) : 'Liquidity transaction';
      const a = r.attempt;
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a lending submit whose answer never arrived may have been sent: its PREPARED attempt reads as
      // uncertain (observed, never resent) until the durable record answers, never as a request still being prepared.
      const attempted = (source.kind === 'solana-lending' || source.kind === 'solana-perps') && source.state.submitAttempted && a?.state === 'PREPARED';
      add('transaction', composerActions(workflow)[0]?.nodeId ?? '', title, r.review.chain, attempted ? 'SUBMISSION_RESULT_UNKNOWN' : a?.state ?? null, a?.signature ?? null,
        Boolean(a?.reconciled));
      if (a && r.verdict === 'NOT_EXECUTED') { const op = operations.at(-1)!; op.state = 'expired'; op.label = labels.expired; }
      if (a?.state === 'SUBMITTING' && a.signature) { const op = operations.at(-1)!; op.state = 'submitting'; op.label = labels.submitting; }
      // Refused before any broadcast (declined, wallet error, changed or stale bytes): no transaction exists for this attempt.
      if (a && r.notSubmitted && !a.signature && !a.reconciled) { const op = operations.at(-1)!; op.state = 'not-submitted'; op.label = labels['not-submitted']; }
      // Build C: a Jupiter Perps request is worded by what its record proves (seven statuses); its lifecycle state is unchanged.
      if (source.kind === 'solana-perps') { const status = jupiterPerpsStatus(source.state.record!, attempted); if (status) operations.at(-1)!.label = JUPITER_PERPS_STATUS_LABEL[status]; }
      break;
    }
    case 'solana-composition': {
      const v = source.state.record; if (!v) break;
      const q = v.record.review, chain = q.chain;
      select(q.workflow, v.record.id, v.record.provenance, source.state.recovered);
      const solanaOp = (id: string, nodeId: string, title: string, run: { attempt: { state: string; signature: string | null; reconciled: boolean } | null; verdict: string; notSubmitted?: boolean } | null) => {
        const a = run?.attempt ?? null;
        add(id, nodeId, title, chain, a?.state ?? null, a?.signature ?? null, Boolean(a?.reconciled));
        const op = operations.at(-1)!;
        if (a && run?.verdict === 'NOT_EXECUTED') { op.state = 'expired'; op.label = labels.expired; }
        if (a?.state === 'SUBMITTING' && a.signature) { op.state = 'submitting'; op.label = labels.submitting; }
        // Refused before any broadcast (declined, wallet error, changed or stale bytes): no transaction exists for this attempt.
        if (a && run?.notSubmitted && !a.signature && !a.reconciled) { op.state = 'not-submitted'; op.label = labels['not-submitted']; }
      };
      solanaOp('swap', q.swap.nodeId, 'Swap', v.swap);
      // After a position attempt ends without a position, the step waits for a new reviewed preparation; earlier attempts stay recorded.
      const active = ['CONSUMING', 'COMPLETED', 'ATTENTION'].includes(v.phase) && v.record.binding;
      solanaOp('position', q.liquidity.nodeId, 'Add liquidity', active ? v.liquidity : null);
      if (v.phase === 'PARTIAL') { const op = operations.at(-1)!; op.state = 'cancelled'; op.label = 'Ended: swapped tokens kept'; }
      break;
    }
    case 'transfer': {
      const r = source.state.record; if (!r) break;
      select(r.review.workflow, r.id, r.provenance);
      const a = r.attempt; add('transfer', composerActions(workflow)[0]?.nodeId ?? '', 'Send', r.review.chain, a?.state ?? null, a?.transactionHash ?? null, Boolean(a?.reconciled));
      if (a && r.notSubmitted && !a.reconciled) { const op = operations.at(-1)!; op.state = 'not-submitted'; op.label = labels['not-submitted']; } break;
    }
    case 'fork-swap': {
      const r = source.state.execution, q = source.state.prepared; if (!q) break;
      select(q.workflow, q.executionId, q.environment, source.state.recoveryOnly);
      const nodeId = actionId('asset.swap.exact-input');
      for (const [id, title, approval] of [['step-approve', `Approve ${q.symbolIn}`, true], ['step-swap', 'Swap', false]] as const) {
        const a = r?.attempts.filter(a => a.stepId === id).at(-1), observed = a ? r?.observations.filter(o => o.attemptId === a.executionAttemptId).at(-1) : null;
        add(id, nodeId, title, 'eip155:31337', observed?.outcome === 'REVERTED' ? 'REVERTED' : a?.state ?? null, a?.transactionHash ?? null, observed?.outcome === 'CONFIRMED_NOT_RECONCILED', approval);
      } break;
    }
    case 'fork-pool': {
      const s = source.state, q = s.prepared; if (!q) break;
      runKey = q.executionId; local = true; restored = s.recoveryOnly;
      const a = s.status?.journal?.attempts.at(-1);
      add('liquidity', composerActions(workflow)[0]?.nodeId ?? '', 'Liquidity transaction', 'eip155:31337', a?.state ?? null, s.status?.transactionHash ?? null, s.status?.reconciliation?.outcome === 'RECONCILED'); break;
    }
    case 'delegated-swap': case 'composition': {
      const s = source.state, q = s.status?.prepared; if (!q) break;
      runKey = q.executionId; local = true; restored = s.recoveryOnly;
      const first = composerActions(workflow)[0]?.nodeId ?? '';
      q.compiled.installation.forEach((call, index) => {
        const confirmed = q.installation.find(entry => entry.index === index);
        const preEnabled = 'installationStart' in q && index < q.installationStart;
        // Pre-enabled authority is a readback, not a newly confirmed transaction.
        if (!preEnabled) add(`permission-${index}`, first, `Wallet permission ${index + 1}`, 'eip155:31337', confirmed ? 'CONFIRMED' : s.unknownSubmission && index === q.compiled.installation.findIndex((_, i) => !q.installation.some(entry => entry.index === i) && !('installationStart' in q && i < q.installationStart)) ? 'INCONCLUSIVE' : null, confirmed?.hash ?? null, Boolean(confirmed), true);
      });
      if (source.kind === 'delegated-swap') {
        const prepared = source.state.status?.prepared;
        const verdict = prepared?.reconciliation?.outcome;
        const installed = Boolean(prepared && prepared.installationStart + prepared.installation.length === prepared.compiled.installation.length);
        add('swap', first, 'Swap', 'eip155:31337', verdict === 'RECONCILED' ? 'CONFIRMED' : verdict === 'REVERTED' ? 'REVERTED' : verdict ? 'INCONCLUSIVE' : prepared?.executionHash ? 'HASH' : s.unknownSubmission && installed ? 'INCONCLUSIVE' : null, prepared?.executionHash ?? null);
      } else {
        for (const [step, action] of [['SWAP', 'asset.swap.exact-input'], ['MINT', 'asset.liquidity.uniswap-v3']] as const) {
          const event = source.state.status?.events.filter(e => e.level === 'ATTEMPT' && e.step === step).at(-1);
          add(step, actionId(action), step === 'SWAP' ? 'Swap' : 'Add liquidity', 'eip155:31337', event?.state ?? null, event?.transactionHash ?? null);
        }
      } break;
    }
    case 'cow': {
      const r = source.state.execution?.record; if (!r) break;
      runKey = r.executionId; local = true; restored = source.state.recoveryOnly;
      add('order', actionId('asset.swap.exact-input'), 'Signed order', r.quote.chainId, r.state, null, false, false, null, true); break;
    }
  }
  const planUnavailable = restored && ['fork-pool', 'delegated-swap', 'composition', 'cow'].includes(source.kind);
  let steps = composerActions(workflow).map((node, index): LifecycleStep => {
    const card = composerSummary(workflow, node, context), own = operations.filter(op => op.nodeId === node.nodeId);
    const live = own.find(op => !['waiting', 'confirmed'].includes(op.state));
    const completed = own.length > 0 && own.every(op => op.state === 'confirmed');
    const status = completed ? 'confirmed' : live?.state ?? 'waiting';
    const intent = own.some(op => op.intent);
    // BUILD-BITCOIN-WALLET-002: a universal bridge that delivers native BTC on Bitcoin is named as the operation the owner chose (Buy Bitcoin) in
    // receipts, run details and History. Presentation only: the node's action type and the Canvas card's own behavior are unchanged.
    const universal = universalBridgeDetails(node), buysBitcoin = universal?.destination === 'bitcoin' && universal.outputSymbol === 'BTC';
    return { id: node.nodeId, number: index + 1, action: buysBitcoin ? 'Buy Bitcoin' : card.action.includes('.') ? 'Action' : card.action, input: card.amount === 'Amount not available' ? '—' : card.amount, pair: card.bridgePair ?? card.detail ?? null, network: card.chain,
      provider: source.kind === 'universal' ? simulationProvider(source.state.record?.review.route.provider ?? '') ?? card.provider ?? null
        : source.kind === 'router' ? simulationProvider(source.state.record?.review.route.routingProvider ?? '') ?? card.provider ?? null : source.kind === 'cow' ? 'CoW Protocol' : card.provider === 'Provider not specified' ? null : card.provider ?? null,
      tokens: [...new Set(`${card.amount} ${card.detail ?? ''} ${card.bridgePair ?? ''}`.match(/\b(?:devUSDC|USDC|WETH|ETH|WAVAX|AVAX|WSOL|SOL|USDT)\b/g) ?? [])],
      state: status, label: intent && completed ? 'Settled' : live?.label ?? labels[status], ...live?.labelArgs ? { labelArgs: live.labelArgs } : {}, operations: own,
      ...configuredRecipient(node) };
  });
  if (positionStep) for (const step of steps) if (step.id === positionStep.nodeId) { step.action = positionStep.action; step.input = positionStep.input; step.provider = 'Uniswap V3'; }
  // These legacy records retain requests, but no original workflow. Display their
  // actual operations without borrowing amounts or actions from the current Build.
  if (planUnavailable) {
    for (const op of operations) op.nodeId = '';
    const business = operations.filter(op => !op.approval);
    const groups = business.length ? business.map((op, index) => index === 0 ? [...operations.filter(item => item.approval), op] : [op]) : operations.length ? [operations] : [];
    steps = groups.map((own, index): LifecycleStep => {
      const op = own.at(-1)!, live = own.find(item => !['waiting', 'confirmed'].includes(item.state));
      const status = own.every(item => item.state === 'confirmed') ? 'confirmed' : live?.state ?? 'waiting';
      return { id: `recorded-${op.id}`, number: index + 1, action: op.approval ? 'Wallet setup' : op.title, input: '—', pair: null,
        network: shellChainLabel(op.chain), provider: op.intent ? 'CoW Protocol' : null, tokens: [], state: status,
        label: op.intent && status === 'confirmed' ? 'Settled' : labels[status], operations: own };
    });
  }
  const started = operations.some(op => op.state !== 'waiting'), completed = steps.filter(step => step.state === 'confirmed').length;
  const uncertain = Boolean(runUncertain) || operations.some(op => op.state === 'uncertain'), failed = runFailed || operations.some(op => ['failed', 'cancelled', 'expired', 'not-submitted'].includes(op.state));
  const complete = started && steps.length > 0 && completed === steps.length;
  const refunded = operations.some(op => op.state === 'refunded');
  const lifecycleState = !started ? 'idle' : refunded ? 'refunded' : uncertain ? 'uncertain' : failed ? 'attention' : complete ? 'complete' : 'active';
  const active = steps.find(step => step.state !== 'confirmed') ?? null;
  const label = refunded ? 'Refunded' : lifecycleState === 'uncertain' ? 'Execution status uncertain' : lifecycleState === 'attention' ? 'Execution needs attention' : lifecycleState === 'complete' ? 'Execution confirmed' : lifecycleState === 'active' ? 'Execution in progress' : 'Not started';
  // BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): every wallet request confirmed and the delivery verified on the destination network, with
  // finality and the definitive reconciliation still pending: said as exactly that (never "completed", never "0 of N" alone, nothing to sign).
  const deliveryObserved = lifecycleState === 'active' && operations.some(op => !op.wallet && op.phase === 'DESTINATION_OBSERVED')
    && operations.filter(op => op.wallet).every(op => op.state === 'confirmed');
  const delivered = source.kind === 'router' ? Boolean(source.state.record?.destination) : source.kind === 'universal' && universalDeliveryVerified(source.state.record);
  // BUILD-FLOFI-CHAT-E2E-FIX-002: a record with no wallet request (simulated or reviewed only) says that nothing was sent, never "0 of N completed"
  // with operations "Waiting" as if a wallet request were pending.
  if (!started) for (const step of steps) { step.label = superseded ? 'Awaiting authorization' : 'Not requested'; delete step.labelArgs; for (const op of step.operations) { op.label = 'Not requested'; delete op.labelArgs; delete op.phase; } }
  // BUILD-FLOFI-E2E-RELIABILITY-001: a confirmed token approval of the active step is named as such — it only allows the spend — and the step's
  // own request is said to be not sent yet, so a landed approval is never read as the completed action nor as "nothing was sent".
  const approvalLanded = Boolean(active?.operations.some(op => op.approval && /^Approve\b/.test(op.title) && op.state === 'confirmed') && active?.operations.some(op => !op.approval && op.wallet && op.state === 'waiting'));
  const universal = source.kind === 'universal' ? source.state.record : null;
  const refundMessage = refundObservationMessage(universal?.error, universal?.lastHint?.failReason);
  const deliveryWait = universal?.source && (reportedDeliveryAwaitsFinality(universal) ? REPORTED_DELIVERY_FINALITY_MESSAGE : universal.source.final
    ? 'FloFi is checking delivery on the destination network. The status updates on its own; nothing to sign.'
    : 'The deposit was observed. FloFi is waiting for source network finality. The status updates on its own; nothing to sign.');
  const refund = refunded && (source.kind === 'router' || source.kind === 'universal') ? bridgeRefundState(source.kind, source.state.record) : null;
  const message = refund ? REFUND_NOTICE[refund] : refunded ? source.kind === 'universal' ? REFUND_CONFIRMED_MESSAGE : REFUND_RECORDED_MESSAGE : refundMessage ? refundMessage
    // P06 (BUILD-FLOFI-PRODUCT-FIX-002): an unresolved or failed run says what happened, whether funds moved and the safe next step.
    : lifecycleState === 'uncertain' ? EXECUTION_EXPLANATIONS.UNRESOLVED : lifecycleState === 'attention' ? EXECUTION_EXPLANATIONS[executionOutcome(operations) ?? 'INCOMPLETE'] : lifecycleState === 'complete' ? planUnavailable ? 'The saved requests are confirmed. Original workflow details remain unavailable.' : 'All steps are confirmed.'
    : lifecycleState === 'idle' ? superseded ? source.kind === 'uniswap-pool' ? 'An earlier wallet request was not sent and the Review was refreshed. Check the updated Review and authorize it again.'
      : 'An earlier wallet request was not sent and the route was re-quoted. Review the fresh quote and authorize it again.'
      : 'Simulated or reviewed only: no wallet request was made, so nothing was sent.'
    : deliveryObserved ? operations.some(op => op.awaitingFinality) ? DESTINATION_FINALITY_MESSAGE : DESTINATION_OBSERVED_MESSAGE
    : deliveryWait ? deliveryWait
    : approvalLanded ? `${completed} of ${steps.length} actions completed. The token approval is confirmed on-chain; it only allows the spend. The action itself has not been sent yet and needs its own confirmation in your wallet.`
    : `${completed} of ${steps.length} actions completed. Each new wallet request requires your explicit confirmation.`;
  // The selected runtime restores into the visit's untouched draft. Terminal results must attach there too, just as pending results do.
  const detached = Boolean(options.freshWorkflow && runKey !== null && workflow.workflowId !== currentWorkflow.workflowId);
  const matchesWorkflow = !planUnavailable && !detached && (JSON.stringify(workflow) === JSON.stringify(currentWorkflow) || restored && isPristineDraft(currentWorkflow));
  return { started, restored, local, matchesWorkflow, ...detached ? { detached } : {}, planUnavailable, steps, active, completed, label: deliveryObserved ? delivered ? DELIVERED_LABEL : DESTINATION_OBSERVED_LABEL : label, message, state: lifecycleState, runKey, fingerprint: JSON.stringify(operations.map(op => [op.id, op.state, op.hash])), busy: Boolean(state.busy) };
}

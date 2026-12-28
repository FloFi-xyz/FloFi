// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P0 workflow execution: the Editor's whole-workflow Review — what ONE workflow run of the Canvas workflow would ask the owner's own wallet, before
 * anything is created, signed or sent. Read-only: no handoff, run, preparation or signature is stored.
 *
 *   plan        the shared run's execution groups (`planExecutionGroups`) for the owner's REAL wallet capabilities (EIP-5792 `atomic` per chain as the
 *               browser read it from the wallet, Wallet Standard multi-sign), never assumed
 *   first group when it is a wallet batch: its exact calls built now from fresh on-chain quotes (approvals only where the owner's current allowance
 *               does not cover the spend), the whole batch simulated in order (each swap at or above its signed minimum, the owner's Aave health
 *               factor ≥ 2.0 after a borrow) and its fee estimate — the same builder the run uses when the owner authorizes (`prepareGroup`)
 *   counts      wallet prompts, signatures, on-chain transactions, batched calls and network switches, kept separate and never rounded down
 *
 * The owner's later Authorize starts the shared run (`src/workflow-runs`) and prepares again from fresh facts; the wallet shows exactly what it
 * signs. Nothing here is authority: Review values are a preview, bound to their workflow hash, owner, network and validity.
 */
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflowBound, NETWORKS } from '../engine/strategy-engine.ts';
import type { NetworkId } from '../engine/strategy-spec';
import { toppedUpSteps } from '../engine/workflow-bindings';
import { userFundedPreferred } from '../workflow-runs/authorization-plan.ts';
import { userFundedBuildable } from '../workflow-runs/service.ts';
import { isSingleEvmTransfer, planExecutionGroups, summarize, type ExecutionGroup, type GroupStrategy, type UserFundedFacts, type WalletProfile } from '../workflow-runs/execution-groups.ts';
import { singleTransferBatch } from '../user-funded/single-transfer.ts';
import { floFiCardFee } from '../user-funded/flofi-batch.ts';
import { prepareGroup, preparedPlatformFee, solanaBatchView, type NativeFeeShortfall, type SolanaBatchGroupView, type UserFundedDeps } from '../user-funded/groups.ts';
import type { BatchSimulation } from '../user-funded/batch-simulation.ts';
import type { EvmGroupCalls, UserCall } from '../user-funded/evm-calls.ts';
import { amountOf, paymentSummaries, plannedSteps, type ReviewAmount } from '../user-funded/planned.ts';
import { circleFactsOf, circleGasPayment } from '../user-funded/circle-gas.ts';
import { firstUseFactsOf } from '../user-funded/first-use-facts.ts';
import { batchFeeEstimate, ownBatchOf } from '../user-funded/own-batch.ts';
import type { GasPayment } from '../gas-abstraction/mechanism.ts';
import { nativeLaterWarnings, type NativeLaterWarning } from '../gas-abstraction/native-later.ts';
import { editorWorkflowStrategy } from './workflow-strategy.ts';
import { SOLANA_OWNER } from './authorize-binding.ts';

export type { ReviewAmount };
export type ReviewStep = {
  readonly index: number; readonly action: string; readonly network: string; readonly chain: string; readonly provider: string | null;
  /** What the step spends. `basis`: EXACT (authored), GUARANTEED_MINIMUM (an earlier step's signed minimum in the same batch) or
   *  RECONCILED_ACTUAL (what an earlier group actually delivered, capped by the authored amount; known when that group reconciled). */
  readonly spend: ReviewAmount | null; readonly basis: 'EXACT' | 'GUARANTEED_MINIMUM' | 'RECONCILED_ACTUAL'; readonly boundTo: number | null;
  /** A swap's quoted output and its signed minimum; a borrow's exact delivery. Null when quoted only when the step's group is due. */
  readonly expected: ReviewAmount | null; readonly minimum: ReviewAmount | null;
  /** A transfer's recipient, in full (the authored one, or the owner's own wallet); null for every other action. */
  readonly recipient: string | null;
  /**
   * P0 hotfix (E1): a bridge's destination network (the label), where `expected`/`minimum` arrive — the deposit's exact output, to the owner's
   * own wallet — and whose delivery the run waits for before it completes. Null for every other action.
   */
  readonly destination?: string | null;
};
export type ReviewGroup = ReturnType<typeof paymentSummaries> & {
  readonly index: number; readonly chain: string; readonly network: string; readonly strategy: GroupStrategy; readonly steps: readonly [number, number];
  readonly signing: 'UPFRONT' | 'WHEN_DUE'; readonly interactions: number; readonly setup: readonly string[]; readonly downgrades: readonly string[];
  /** Prepared now (the first group): the exact calls the wallet will show, the simulation and the fee estimate. */
  readonly calls: readonly { readonly kind: UserCall['kind']; readonly step: number }[] | null;
  readonly approvals: number | null;
  /** `sponsorship` (ADR-0009): FloFi's paymaster offers to pay this batch's network fee when the wallet supports it (OFFERED), or must (REQUIRED). */
  readonly fee: { readonly estimatedWei: string; readonly maxWei: string; readonly payer: string; readonly sponsorship?: 'OFFERED' | 'REQUIRED' | null } | null;
  readonly healthFactorAfter: string | null;
  /**
   * ADR-0010: the owner's native balance does not cover this group's fee and Circle's USDC paymaster is eligible for it: the fee is paid from the
   * owner's USDC (at most `maxFee`), in two wallet signatures (a permit, then the operation). `fee` is then null (no native fee is paid).
   */
  readonly gasPayment?: Extract<GasPayment, { mechanism: 'CIRCLE_USDC_PAYMASTER' }> | null;
  /**
   * MASTER-002 (P02): the group is a FloFi Wallet address's first operation, paid in its own ETH (`fee`): the address is upgraded inside it, after the
   * owner's consent, with two signatures (the upgrade, then the operation).
   */
  readonly firstUse?: true;
  /**
   * MASTER-003 (P02): the group is a FloFi Wallet address's first batch: ONE transaction of its own, paid in its ETH, that also upgrades the address after the owner's
   * consent. Two signatures (the upgrade, then the transaction).
   */
  readonly firstBatch?: true;
  /**
   * MASTER-002 (P01): the group is FloFi Wallet's own batch, whose gas and fee price FloFi fixed (the wallet changes neither): `fee.maxWei` is then the MAXIMUM,
   * except on an OP Stack chain, whose L1 data fee nothing signed bounds (`TODAY`: as read now).
   */
  readonly ownFee?: 'MAXIMUM' | 'TODAY';
  /**
   * KAN-20: a Solana Batch Payment group prepared by this Review (read-only simulation): ONE atomic transaction of every leg, its asset and total,
   * the network fee, the token-account deposits it charges now and at most, what the owner's SOL must cover, and its size. Absent for every other
   * group (every EVM Review is unchanged).
   */
  readonly solanaBatch?: SolanaBatchGroupView;
  /**
   * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the FloFi fee legs this group's batch carries, exactly as prepared for this Review (the Review shows them as
   * charged; Authorize binds it). Absent: this group is not charged.
   */
  readonly platformFee?: { readonly legs: readonly { readonly token: string | null; readonly decimals: number; readonly amount: string }[] } | null;
};
export type ReviewCounts = {
  /** Wallet prompts the owner answers (one per group interaction); `atLeast` when a step's own flow may ask once more (e.g. a token approval). */
  readonly walletPrompts: number; readonly atLeast: boolean;
  /** Cryptographic signatures the wallet produces (a Solana request signs one per transaction; an EVM batch is one). */
  readonly signatures: number;
  /** Transactions that land on chain (an atomic EVM batch is one transaction carrying several calls). */
  readonly transactions: number;
  /** Calls inside the prepared batches (approvals included). */
  readonly batchedCalls: number;
  readonly networkSwitches: number; readonly oneTimeSetup: readonly string[];
};
export type EditorExecutionReview = {
  readonly workflowHash: string; readonly stepCount: number; readonly owner: string; readonly reviewedAt: string;
  /** Until when the prepared values stand (the batch's quotes); null when nothing was prepared. */
  readonly validUntil: string | null;
  /**
   * ONE_WALLET_CONFIRMATION   every step in one wallet interaction (one atomic batch)
   * GROUPED                   every group is a wallet-grouped interaction (a later one is signed when it becomes due)
   * STEP_BY_STEP              at least one step runs through its own flow (no batching for this wallet, network or action): see `reasons`
   */
  readonly mode: 'ONE_WALLET_CONFIRMATION' | 'GROUPED' | 'STEP_BY_STEP';
  readonly groups: readonly ReviewGroup[]; readonly steps: readonly ReviewStep[]; readonly counts: ReviewCounts;
  /** Closed codes: why fewer wallet interactions are not possible here (downgrades of every group, deduplicated). */
  readonly reasons: readonly string[];
  /** The first group could not be prepared (e.g. BORROW_UNSAFE_HEALTH_FACTOR): nothing would be offered to the wallet. */
  readonly refusal: { readonly code: string; readonly step: number | null;
    /** P0 (board 07): the server's own numbers for a native-fee shortfall, read-only, for the blocker screen and the assistant. */
    readonly evidence?: NativeFeeShortfall } | null;
  /**
   * Review B1/LQ1 (ADR-0010 §2): later steps on a chain that need its native coin for their network fee, after an earlier step there whose fee may
   * be (or, for the prepared first group, is) paid in a token — the run would stop at them with the funds midway. Shown before the first
   * signature; nothing in the plan changes. Absent: a Review made before this field existed.
   */
  readonly nativeLater?: readonly NativeLaterWarning[];
  /**
   * Owner requirement (FloFi Wallet + Circle): the owner signs with FloFi Wallet and a group of this workflow is on a network where Circle may pay its
   * fee in USDC — possible only in a user-funded run approved on /approve (FloFi Wallet's groups are owner steps, so this Review is STEP_BY_STEP
   * and the Editor runs each step through its own flow, which pays ETH). Said in the Review; nothing here is ever Circle-paid. Absent otherwise.
   */
  readonly circleOnApproval?: true;
};
export type ReviewResult = { readonly ok: true; readonly value: EditorExecutionReview } | { readonly ok: false; readonly code: string; readonly step?: number };

const GROUPED: readonly GroupStrategy[] = ['EVM_WALLET_BATCH', 'EVM_USER_OPERATION', 'SOLANA_SIGN_ALL'];
/** Steps that spend nothing from the wallet and deliver exactly their amount to the owner. */
const DELIVERS: ReadonlySet<string> = new Set(['borrow', 'withdraw']);
/** The address a transfer pays: the authored recipient (EVM lower-cased), else the owner's own wallet (exactly as the call builder resolves it). */
const recipientOf = (strategy: { readonly recipient?: unknown }, owner: string | null) =>
  typeof strategy.recipient === 'string' && strategy.recipient ? (/^0x[0-9a-fA-F]{40}$/.test(strategy.recipient) ? strategy.recipient.toLowerCase() : strategy.recipient) : owner;
const PROVIDERS: Readonly<Record<string, string>> = { 'uniswap.v3': 'Uniswap V3', 'aave-v3': 'Aave V3', 'jupiter.swap-v2': 'Jupiter',
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Solana lending adapters, so a Review names Kamino Lend / Jupiter Lend (never "Aave", never plain "Jupiter").
  'kamino.klend': 'Kamino Lend', 'jupiter.lend': 'Jupiter Lend' };
function counts(groups: readonly ExecutionGroup[], prepared: ReadonlyMap<number, number>, networkSwitches: number, oneTimeSetup: readonly string[],
  tokenGas: ReadonlyMap<number, number> = new Map(), solanaBatches: ReadonlySet<number> = new Set()): ReviewCounts {
  let walletPrompts = 0, signatures = 0, transactions = 0, batchedCalls = 0, atLeast = false;
  for (const g of groups) {
    const steps = g.stepTo - g.stepFrom + 1;
    walletPrompts += g.interactions;
    if (g.strategy === 'EVM_WALLET_BATCH' || g.strategy === 'EVM_USER_OPERATION') {
      // ADR-0010: a Circle-paid group is two typed-data signatures (the USDC permit, then the operation) for one on-chain transaction. Review C5: a
      // group whose fee Circle may still pay (not prepared by this Review) may ask that second signature: the counts are a minimum.
      // P05: a FloFi Wallet address upgraded inside the operation signs that upgrade too (three).
      signatures += tokenGas.get(g.index) ?? 1; transactions += 1;
      if (g.tokenGas) atLeast = true;
      // Before preparation a batch is counted as its steps' exact calls without approvals (a minimum: approvals are added only where needed).
      batchedCalls += prepared.get(g.index) ?? steps;
    // KAN-20: a Solana Batch Payment group is ONE transaction (one signature) for all of its legs.
    } else if (g.strategy === 'SOLANA_SIGN_ALL' && solanaBatches.has(g.index)) { signatures += 1; transactions += 1; }
    else if (g.strategy === 'SOLANA_SIGN_ALL' || g.strategy === 'SOLANA_DURABLE_NONCE') { signatures += steps; transactions += steps; }
    else { signatures += steps; transactions += steps; atLeast = true; }
  }
  return { walletPrompts, atLeast, signatures, transactions, batchedCalls, networkSwitches, oneTimeSetup };
}

/** KAN-20: Solana mainnet-beta, the only cluster a Solana Batch Payment runs on (`SOLANA_MAINNET_TRANSFER.chain`). */
const SOLANA_MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
/**
 * KAN-20: whether a composed workflow is one the Editor runs in place with the owner's SOLANA wallet: every step is a leg of a Solana Batch Payment
 * on Solana mainnet (a lone Batch Payment card, or Batch Payment cards only). Anything else on Solana keeps its own per-step path, and a workflow
 * that mixes EVM and Solana steps is not run in place (it runs through /approve, as before).
 */
export function solanaBatchOnly(composition: { readonly batches?: readonly { readonly network: string; readonly from: number; readonly to: number }[] },
  steps: readonly { readonly index: number; readonly chain: string }[]): boolean {
  const batches = (composition.batches ?? []).filter(b => b.network === 'solana');
  return steps.length > 0 && batches.length > 0 && steps.every(s => s.chain === SOLANA_MAINNET && batches.some(b => b.from <= s.index && s.index <= b.to));
}

/**
 * The Review of the Canvas workflow for `owner` and the wallet capabilities the browser read (`profile`), on this deployment's user-funded facts.
 * Refusals are closed codes: the Editor's own (EDITOR_WORKFLOW_*), USER_FUNDED_NOT_ENABLED, the composition's, WORKFLOW_STEPS_EMPTY.
 */
export async function reviewEditorExecution(input: { readonly workflow: unknown; readonly owner: string; readonly profile: WalletProfile;
  readonly facts: UserFundedFacts; readonly deps: UserFundedDeps | null; readonly now: Date;
  /**
   * P0 hotfix: why a BRIDGE step's own flow refuses to execute on this deployment today (its live mode, its owner-execution opt-in), or null.
   * The run's start and every group preparation re-check these gates; the Review asks the same question, so it never promises one wallet
   * confirmation that Authorize would then refuse. Absent: not consulted (tests and callers without an engine runtime).
   */
  readonly stepRefusal?: ((step: Parameters<typeof requirementOf>[0]['steps'][number], index: number) => Promise<string | null>) | undefined;
  /**
   * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a ONE-card Canvas workflow is reviewed as a workflow run of that one step (only where the database
   * accepts one-step runs, migration 0032). Its plan, prepared calls (an exact approval folded into the batch only when the owner's current
   * allowance is short), simulation and counts are exactly a multi-step group's.
   */
  readonly singleStep?: boolean;
  /** MASTER-002 (P01), this function's own second pass: FloFi Wallet's batch of ONE card dropped the fee its own flow collects, so that flow stays. */
  readonly ownCardFlow?: boolean }): Promise<ReviewResult> {
  // KAN-20: a Solana owner (base58) is kept exactly as given (letter case matters); an EVM owner is lower-cased exactly as before.
  const solana = typeof input.owner === 'string' && SOLANA_OWNER.test(input.owner);
  const owner = solana ? input.owner : input.owner.toLowerCase();
  if (!solana && !/^0x[0-9a-f]{40}$/.test(owner)) return { ok: false, code: 'EVM_WALLET_REQUIRED' };
  if (!input.facts.enabled || !input.deps) return { ok: false, code: input.facts.code ?? 'USER_FUNDED_NOT_ENABLED' };
  const converted = editorWorkflowStrategy(input.workflow, { singleStep: input.singleStep === true });
  if (!converted.ok) return converted;
  const composed = composeWorkflowBound(converted.strategy, converted.workflowHash);
  if (!composed.ok) return { ok: false, code: composed.code };
  const req = requirementOf(composed);
  if (!req.ok) return { ok: false, code: req.code };
  // KAN-20: the Editor reviews with a Solana wallet only a workflow of Solana Batch Payments on Solana mainnet; such a workflow is never reviewed for
  // an EVM wallet (its one transaction is signed and paid by the owner's Solana wallet). Every other workflow is reviewed exactly as before.
  const solanaBatchScope = solanaBatchOnly(composed, req.value.steps);
  if (solana && !solanaBatchScope) return { ok: false, code: 'EDITOR_WORKFLOW_SOLANA_BATCH_ONLY' };
  if (!solana && solanaBatchScope) return { ok: false, code: 'SOLANA_WALLET_REQUIRED' };
  const closed = new Map<number, string>();
  if (input.stepRefusal) for (const step of req.value.steps) {
    if (step.action !== 'bridge') continue;
    const code = await input.stepRefusal(composed.steps[step.index]!, step.index);
    if (code) closed.set(step.index, code);
  }
  const buildable = userFundedBuildable(input.facts, solana ? null : owner);
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): ONE card run on the Canvas goes through its own flow, outside any run, and that flow collects FloFi's fee: FloFi
  // Wallet's batch replaces it only when the batch carries that fee, or none is owed.
  const cardFee = input.ownCardFlow ? 'OWN_FLOW' : solana ? null : await floFiCardFee(input.deps, composed, req.value, input.profile, { runId: 'editor-review', feePayer: owner });
  const planOf = (batchSingleTransfer: boolean) => planExecutionGroups(req.value, input.facts, input.profile,
    st => closed.has(st.index) ? 'USER_FUNDED_BRIDGE_FLOW_CLOSED' : buildable(st), { batchSingleTransfer, ownCardFlow: cardFee === 'OWN_FLOW', toppedUp: toppedUpSteps(composed.steps, composed.bindings) });
  // P02: ONE transfer is one plain transaction through its own flow, unless its batch carries what that transaction cannot (`single-transfer.ts`).
  const batched = isSingleEvmTransfer(req.value) ? planOf(true) : null;
  const transferBatch = batched?.ok ? await singleTransferBatch(input.deps, composed, req.value, batched.groups[0] ?? null, { runId: 'editor-review', feePayer: owner,
    ...input.profile.eip155 ? { wallet: input.profile.eip155.wallet } : {} }) : null;
  const plan = planOf(transferBatch !== null);
  if (!plan.ok) return { ok: false, code: plan.code };
  // Grouping is offered under the run's own rule (`userFundedPreferred`, which its claim applies too: otherwise the claim starts confirming each
  // step, and the grouped Authorize could not start): never more wallet interactions than confirming each step, whose step count is only a lower
  // bound (a step's own flow may add a token approval; a batch folds approvals in and carries an on-chain expiry). Every group here is a
  // grouped interaction, so a tie never forces step-by-step. Nothing claims FEWER: the counts are shown as they are.
  const everyGroupBatched = plan.groups.every(g => GROUPED.includes(g.strategy));
  // A Circle-paid group is still one grouped interaction for the run's rule (its permit is part of that group's authorization).
  const allGrouped = everyGroupBatched && userFundedPreferred(plan.groups, plan.interactions, req.value.steps.length);
  const preparedCalls = new Map<number, number>(), decided = new Set<number>();
  /** ADR-0010: the groups whose fee is paid in USDC through Circle, with the signatures each asks for. */
  const tokenGas = new Map<number, number>();
  /** P05: a FloFi Wallet Batch Payment group: one Circle-paid operation, prepared when due like a wallet batch. */
  const flofiPayment = (g: ExecutionGroup) => g.strategy === 'EVM_USER_OPERATION' && g.signing === 'WHEN_DUE';
  /** KAN-20: the groups that are exactly a Solana Batch Payment's legs (one atomic transaction each). */
  const solanaBatches = new Set(plan.groups.filter(g => g.namespace === 'solana' && g.strategy === 'SOLANA_SIGN_ALL'
    && (req.value.atomic ?? []).some(a => a.from === g.stepFrom && a.to === g.stepTo)).map(g => g.index));
  /** Review B1/LQ1: who pays each prepared group's fee, as this Review found it (USDC through Circle, or the owner's own native coin). */
  const feePayers = new Map<number, 'TOKEN' | 'NATIVE'>();
  /** MASTER-002 (P01): the payment groups planned as one operation that the address, read on chain, sends as its own batch (one confirmation). */
  const ownBatches = new Set<number>(), asPrepared = (g: ExecutionGroup): ExecutionGroup => ownBatches.has(g.index) ? { ...g, strategy: 'EVM_WALLET_BATCH', interactions: 1 } : g;
  let validUntil: string | null = null, refusal: EditorExecutionReview['refusal'] = null;
  const groups: ReviewGroup[] = [];
  const planned = new Map<number, Pick<ReviewStep, 'spend' | 'expected' | 'minimum'>>();
  for (const g of plan.groups) {
    let calls: ReviewGroup['calls'] = null, approvals: number | null = null, fee: ReviewGroup['fee'] = null, healthFactorAfter: string | null = null;
    let gasPayment: ReviewGroup['gasPayment'] = null, firstUse = false, firstBatch = false, ownFee: ReviewGroup['ownFee'], solanaBatch: SolanaBatchGroupView | null = null, platformFee: ReviewGroup['platformFee'] = null;
    // Only the first group is due now: it is prepared exactly as the run will prepare it. A later group is quoted when it becomes due.
    if (flofiPayment(g)) tokenGas.set(g.index, g.interactions);
    if (g.index === 0 && (g.strategy === 'EVM_WALLET_BATCH' || flofiPayment(g))) {
      const wallet = input.profile.eip155?.wallet;
      // A workflow the Editor runs step by step never starts a run: each step goes through its own single-step flow, which pays its network fee in
      // the native coin (ADR-0010 §3). Its first group is then never shown as paid in USDC through Circle (`tokenGas: false`): it is the native
      // fee, or the native shortfall.
      const r = transferBatch ?? await prepareGroup(input.deps, composed, req.value, { runId: 'editor-review', groupIndex: 0, strategy: g.strategy, chain: g.chain, feePayer: owner,
        stepFrom: g.stepFrom, stepTo: g.stepTo, preview: true, ...wallet ? { wallet } : {}, ...allGrouped ? {} : { tokenGas: false } });
      // The card's batch left the fee out after all (its network fee paid in USDC through Circle, no whole simulation): its own flow, which collects it.
      if (r.ok && cardFee === 'CHARGED' && !preparedPlatformFee(r.value.prepared)) return reviewEditorExecution({ ...input, ownCardFlow: true });
      if (!r.ok) refusal = { code: r.code, step: r.stepIndex ?? null, ...r.evidence ? { evidence: r.evidence } : {} };
      else {
        const p = r.value.prepared as unknown as { group: EvmGroupCalls; simulation: BatchSimulation | null;
          fee: { estimatedGas: string; maxFeePerGas: string; maxCost: string; payer: string; l1FeeUpperBound?: string; estimatedCost?: string; sponsorship?: 'OFFERED' | 'REQUIRED' | null } };
        validUntil = r.value.validUntil.toISOString();
        // Review C5: prepared now, so who pays its fee (ETH, or USDC through Circle) is known for this group.
        decided.add(g.index);
        if (flofiPayment(g) && r.value.prepared.kind === 'EVM_WALLET_BATCH') { ownBatches.add(g.index); tokenGas.delete(g.index); }
        // MASTER-003 (P02): the same batch, asked twice: the upgrade it carries is a signature of its own.
        firstBatch = Boolean(ownBatchOf(r.value.prepared)?.upgrade);
        if (firstBatch) tokenGas.set(g.index, 2);
        calls = p.group.calls.map((c, i) => ({ kind: c.kind, step: p.group.steps.find(s => s.calls.includes(i))?.stepIndex ?? g.stepFrom }));
        approvals = p.group.calls.filter(c => c.kind === 'ERC20_APPROVE').length;
        preparedCalls.set(g.index, p.group.calls.length);
        // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the FloFi fee legs the batch carries (the Review shows them as charged; Authorize binds that).
        const legs = (r.value.prepared as { platformFee?: { legs?: readonly { token: string | null; decimals: number; amount: string }[] } }).platformFee?.legs;
        if (legs?.length) platformFee = { legs: legs.map(l => ({ token: l.token, decimals: l.decimals, amount: String(l.amount) })) };
        // ADR-0010: the owner's native gas is short and Circle is eligible: the fee is paid from the owner's USDC (the permit's cap), no native fee.
        const circle = circleFactsOf(r.value.prepared);
        firstUse = firstUseFactsOf(r.value.prepared) !== null;
        if (ownBatchOf(r.value.prepared)) ownFee = String((r.value.prepared.fee as { l1FeeUpperBound?: unknown } | undefined)?.l1FeeUpperBound) === '0' ? 'MAXIMUM' : 'TODAY';
        feePayers.set(g.index, circle ? 'TOKEN' : 'NATIVE');
        if (circle) { gasPayment = circleGasPayment(circle); tokenGas.set(g.index, gasPayment.signatures); }
        // The estimate is the execution gas at about the current price plus the L1 data fee bound (OP Stack only; 0 elsewhere).
        // MASTER-002 (P02): a first use's maximum is not twice the price: its own preparation says what it should cost.
        else fee = { estimatedWei: batchFeeEstimate(p.fee), maxWei: p.fee.maxCost,
          payer: p.fee.payer, sponsorship: p.fee.sponsorship ?? null };
        healthFactorAfter = p.simulation ? Object.values(p.simulation.healthFactorAfter)[0] ?? null : null;
        for (const [index, values] of plannedSteps(req.value, p.group)) planned.set(index, values);
      }
    } else if (solana && g.index === 0 && solanaBatches.has(g.index)) {
      // KAN-20: a Solana Batch Payment due now is prepared exactly as the run will prepare it, read-only: its ONE transaction simulated with every leg
      // (compute, exact deltas, token-account deposits, the owner's SOL), never Kora, never split. Nothing is handed to a wallet or stored.
      const r = await prepareGroup(input.deps, composed, req.value, { runId: 'editor-review', groupIndex: 0, strategy: g.strategy, chain: g.chain, feePayer: owner,
        stepFrom: g.stepFrom, stepTo: g.stepTo, preview: true });
      if (!r.ok) refusal = { code: r.code, step: r.stepIndex ?? null, ...r.evidence ? { evidence: r.evidence } : {} };
      else {
        solanaBatch = solanaBatchView(r.value.prepared);
        if (!solanaBatch) refusal = { code: 'SOLANA_BATCH_PAYMENT_GROUP_INVALID', step: g.stepFrom };
        else { validUntil = r.value.validUntil.toISOString(); decided.add(g.index); feePayers.set(g.index, 'NATIVE'); }
      }
    }
    // A Circle-paid group asks the wallet twice (permit, then operation): never counted as one interaction.
    groups.push({ ...paymentSummaries(req.value, g.stepFrom, g.stepTo), index: g.index, chain: g.chain, network: NETWORKS[req.value.steps[g.stepFrom]!.network].label, strategy: asPrepared(g).strategy, steps: [g.stepFrom, g.stepTo],
      signing: g.signing, interactions: Math.max(tokenGas.get(g.index) ?? 1, asPrepared(g).interactions), setup: g.setup, downgrades: g.downgrades, calls, approvals, fee,
      healthFactorAfter, ...gasPayment ? { gasPayment } : {}, ...firstUse ? { firstUse: true as const } : {}, ...firstBatch ? { firstBatch: true as const } : {}, ...ownFee ? { ownFee } : {}, ...solanaBatch ? { solanaBatch } : {}, ...platformFee ? { platformFee } : {} });
  }
  // ADR-0010: the interaction summary of the plan as it will actually be asked (a Circle-paid group counts its two signatures). Review C5: a group
  // the Review prepared is counted exactly (native: one; Circle: two); a later one whose fee Circle may pay keeps the plan's "at least".
  const decidedGroup = (g: ExecutionGroup): ExecutionGroup => { const { tokenGas: _possible, ...known } = asPrepared(g); void _possible;
    return { ...known, interactions: Math.max(tokenGas.get(g.index) ?? 1, known.interactions) }; };
  const planGroups = plan.groups.map(g => decided.has(g.index) ? decidedGroup(g) : g);
  const interactions = summarize(planGroups);
  const steps: ReviewStep[] = req.value.steps.map(step => {
    const g = plan.groups.find(x => x.stepFrom <= step.index && step.index <= x.stepTo)!;
    const basis = g.steps.find(s => s.index === step.index)?.amount ?? 'EXACT', boundTo = g.steps.find(s => s.index === step.index)?.boundTo ?? null;
    const own = planned.get(step.index), input = step.inputs[0];
    return { index: step.index, action: step.action, network: NETWORKS[step.network].label, chain: step.chain, provider: step.adapterId ? PROVIDERS[step.adapterId] ?? null : null,
      basis, boundTo, spend: own?.spend ?? (input && !DELIVERS.has(step.action) ? amountOf(input.amount, input) : null),
      expected: own?.expected ?? (DELIVERS.has(step.action) && input ? amountOf(input.amount, input) : null), minimum: own?.minimum ?? null,
      recipient: step.action === 'transfer' ? recipientOf(step.strategy as { readonly recipient?: unknown }, step.namespace === 'eip155' ? owner : null) : null,
      ...step.action === 'bridge' ? { destination: NETWORKS[(step.strategy as { readonly destinationNetwork: NetworkId }).destinationNetwork]?.label ?? null } : {} };
  });
  const mode = !allGrouped ? 'STEP_BY_STEP' : interactions.single ? 'ONE_WALLET_CONFIRMATION' : 'GROUPED';
  // Owner requirement (FloFi Wallet + Circle): FloFi Wallet pays a group's fee in USDC through Circle only in a user-funded run approved on
  // /approve (the planner's flag on its owner-step group); this Review, step by step, says so — and that each step here pays its fee in ETH.
  const circleOnApproval = mode === 'STEP_BY_STEP' && input.profile.eip155?.wallet === 'FLOFI_WALLET'
    && plan.groups.some(g => g.strategy === 'EVM_OWNER_STEP' && g.tokenGas === 'CIRCLE_USDC_PAYMASTER');
  return { ok: true, value: { workflowHash: converted.workflowHash, stepCount: req.value.steps.length, owner, reviewedAt: input.now.toISOString(), validUntil, mode, groups, steps,
    // KAN-20: only a Review for a Solana owner (Solana Batch Payments alone) counts a batch group as one transaction; every other Review as before.
    counts: counts(planGroups, preparedCalls, interactions.networkSwitches, interactions.oneTimeSetup, tokenGas, solana ? solanaBatches : undefined),
    // USER_FUNDED_NOT_FEWER_INTERACTIONS is no longer emitted: groups that are all grouped interactions never need more prompts than their steps.
    reasons: [...new Set(plan.groups.flatMap(g => g.downgrades))].filter(code => code !== 'WALLET_CAPABILITIES_ASSUMED'),
    refusal,
    // Review B1/LQ1: the run's own groups when it runs grouped (a Circle group may pay in USDC), else each step through its own flow.
    nativeLater: nativeLaterWarnings(req.value.steps, mode === 'STEP_BY_STEP' ? null : plan.groups, input.facts, feePayers),
    ...circleOnApproval ? { circleOnApproval: true as const } : {} } };
}

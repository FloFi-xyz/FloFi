// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: the life of one user-funded execution group — prepare → owner authorization → submission →
 * reconciliation — for each strategy. Every fee is paid by the owner's own account (invariant S1, asserted before anything is relayed);
 * every artifact the owner signs is exact (calls, amounts, minimum outputs, gas words) and verified here before it is used.
 *
 *   EVM_WALLET_BATCH      prepare: exact calls + `wallet_sendCalls` request + fee estimate; the owner's wallet signs AND sends (FloFi relays
 *                         nothing); authorize: the batch id; report: the transaction hashes; reconcile: receipts re-read from the chain.
 *                         ADR-0009: where the operator configured a paymaster for the chain, the artifact also carries a sponsorship offer (a
 *                         single-use grant for exactly these calls and FloFi's paymaster proxy URL) that the browser hands to a wallet reporting
 *                         EIP-5792 `paymasterService`; the owner's balance must cover the fee ceiling unless the offer is then REQUIRED (the
 *                         owner holds too little native gas: nothing is sent unsponsored)
 *                         MASTER-002 (P01): prepared for FloFi Wallet it also carries `self` (`own-batch.ts`): one transaction of the owner's
 *                         already upgraded address to itself, its number, gas and fees fixed here; FloFi records it, then sends it once
 *   EVM_USER_OPERATION    prepare: the owner's own user operation (no factory, no paymaster) and its EIP-712 typed data; authorize: the owner's
 *                         signature, recovered to the owner; submit (when due): simulated by the bundler first, then relayed; the EntryPoint
 *                         charges the owner's account; reconcile: the bundle receipt's UserOperationEvent (sender = owner, paymaster = 0)
 *   SOLANA_SIGN_ALL       prepare: one exact, simulated v0 transaction per step (owner = fee payer and only signer; recent blockhash);
 *                         authorize: all signed transactions, each verified against its reviewed message; submit: the send budget is
 *                         checked once before anything is sent, then in order, each after the previous confirmed (an unknown one resent
 *                         with the same bytes while its blockhash is valid; expiry only when provable); reconcile: each finalized
 *                         transaction's owner balance deltas and fee
 *
 * ADR-0010 §4 (Pimlico Kora): when the owner's SOL cannot pay a sign-all group, every transaction of the group is built with Pimlico's Kora
 * fee payer and its own token repayment (one fee token per group; the owner's balance must cover every quoted fee plus the group's own spends
 * of that token). The owner signs slot 1 of each; the transaction ids become known one by one, as Kora answers (the owner-signed bytes are the
 * durable identity before), and a lost answer is recovered by the owner's signature — never re-created.
 *
 * Nothing here chooses a wallet, holds a key or signs. A failed check is a closed code; a submitted artifact is never replaced by another.
 *
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010): when the owner's native balance does not cover an EVM group's worst-case fee, and only
 * then, the policy (`selectGasMechanism`) may pick Circle's USDC paymaster (`circle-gas.ts`): the group is then prepared as an EVM_USER_OPERATION
 * of the owner's own smart account whose fee Circle fronts and charges back in the owner's USDC — two owner signatures (a capped permit, then the
 * operation), relayed when due, reconciled from the EntryPoint's event and the USDC the owner paid. Otherwise native gas, with the reason the
 * alternative was not available attached to the shortfall evidence. Native gas is unchanged for anyone who holds enough of it.
 */
import { erc4337, eip5792, decompileMessageV0, decodeTokenAccount, fromBase64, isSolanaNativeFeeShortfall, koraCreatedAccounts, parseMessageV0, parseTransaction, readSolanaAccounts,
  simulateJupiterSwap, simulateKoraJupiterSwap, simulateKoraSolanaTransfer, simulateSolanaTransfer, verifySignedJupiterTransaction, verifySignedSolanaTransfer, KORA_MECHANISM,
  KORA_TOKEN_PROGRAM, type JupiterHttp, type JupiterReview, type KoraGasTerms, type LookupTables, type SolanaRpc, type SolanaTransferReview,
  decodeSolanaBatchPaymentMessage, serializeTransaction, sha256Hex, simulateSolanaBatchPayment, solanaBatchPaymentManifestHash, solanaTransferProfile, toBase64,
  verifySignedSolanaBatchPayment, SOLANA_BATCH_PAYMENT, type SolanaBatchPaymentReview, type SolanaWalletGuard } from '@defi-workflow-engine/reference-compiler';
import { findLandedSolanaBatchPreparation, findLandedSolanaCopies, koraLamportRefund, proveSolanaAbsence, reconcileSolanaBatchTransaction, recoverKoraTransaction,
  type PreparedSolanaCopy } from '@defi-workflow-engine/reference-reconciler';
import { isSolanaBatchPaymentNode, isSolanaTransferNode, readSolanaBatchPaymentNode, readSolanaTransferNode, type SolanaBatchPaymentFields } from '@defi-workflow-engine/workflow-contracts';
import { EVM_NETWORKS, ARBITRUM_ONE } from '@defi-workflow-engine/action-registry';
import type { KoraGas } from '../gas-abstraction/kora/runtime.ts';
import { nitroMaxFeePerGas } from '../server/arbitrum-fees.ts';
import { createHash } from 'node:crypto';
/** A run owner's or payer's wallet (EVM lower-cased, Solana base58). */
type WalletOwner = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
import { assertExecutionEnabled, executionRefusal } from '../server/execution-guard.ts';
import type { ChainTransport } from '../delegation/chains.ts';
import { assetKey, type WorkflowRequirement } from '../delegation/steps.ts';
import type { WorkflowComposition } from '../engine/strategy-engine';
import { AAVE_ACTIONS, type GroupStrategy, type OwnerAnswer } from '../workflow-runs/execution-groups.ts';
import type { BundlerClient } from './bundler.ts';
import type { FeeLine } from '../platform-fee/principal.ts';
import { buildEvmGroupCalls, deductPlatformFee, DEPENDENT_CALL_GAS, evmCallsOf, L1_FEE_UPPER_BOUND_SELECTOR, OP_GAS_PRICE_ORACLE, OP_STACK_CHAIN_IDS, withPlatformFeeCalls,
  type AssetAmountFact, type EvmGroupCalls, type PlatformFeeLeg } from './evm-calls.ts';
import { reconcileUserOperation, reconcileWalletBatch, type CircleReconciliation, type OwnerPaidUpgrade, type PlatformFeeProof, type ReconciledReceipt, type ReconciliationTransport, type SponsoredOperations,
  type StepFacts } from './evm-reconcile.ts';
import type { OwnerNative } from './decline-proof.ts';
import type { SponsorshipPort } from '../gas-sponsorship/runtime.ts';
import type { AcrossRoutes } from './bridge-calls.ts';
import { assertUserFundedSubmission, type GasPaidFact } from './gas-payer.ts';
import { checkBatchPaymentTokens, isAaveCall, simulateFirstBatch, simulateWalletBatch, type BatchSimulation } from './batch-simulation.ts';
import { selectGasMechanism, type MechanismUnavailable } from '../gas-abstraction/mechanism.ts';
import { authorizeCircleOperation, checkCircleSubmission, circleAttempt, circleRelaySend, circleCallsDeadline, CIRCLE_RELAY_MARGIN_SECONDS, circleDeadlinePassed, circleFactsOf, circleRelayOpen,
  circleUserOpHash, type CircleDeps } from './circle-gas.ts';
import { firstUseFactsOf, isFirstUse, stagedFactsOf, stagedOperationOf, type StagedFacts } from './first-use-facts.ts';
import { authorizeFirstUseOperation, checkFirstUseSubmission, circleCannotCarry, firstUseAttempt } from './first-use.ts';
import { gaslessStepModeRefusal } from './gasless-groups.ts';
import { assertSolanaStepArtifact, isSolanaStepPrepared, swapStepFacts, transferStepFacts, type SolanaStepFacts } from './solana-step.ts';
import { delegatedCode, ownBatchOf, type OwnBatchFacts } from './own-batch.ts';
import { callsDeadlineOf, observeOwnBatch } from './own-batch-observe.ts';
import { newCirclePreparationId } from './circle-facts.ts';
import { CIRCLE_OPERATION_CANCELLED, CIRCLE_OPERATION_INCLUDED_LATE, CIRCLE_OPERATION_NOT_INCLUDED, CIRCLE_OPERATION_NUMBER_USED, USER_OPERATION_CANCELLED } from '../workflow-runs/state-machine.ts';

const WSOL = 'So11111111111111111111111111111111111111112';
/** How long a prepared EVM group's quotes are honoured before it must be prepared again. */
export const EVM_PREPARED_TTL_MS = 10 * 60_000;
/**
 * ADR-0010: a Circle-paid group's validity — two minutes inside its calls' on-chain deadline (`EVM_PREPARED_TTL_MS`), so an operation authorized at
 * the end of its window is still relayed and mined before its swaps' deadline refuses them (the owner would still pay the fee in USDC).
 */
export const CIRCLE_PREPARED_TTL_MS = EVM_PREPARED_TTL_MS - 2 * 60_000;
/** Conservative user-operation limits when the account cannot be simulated yet (not upgraded, or waiting for a delivery). */
const USER_OP_FALLBACK: { readonly verificationGasLimit: bigint; readonly preVerificationGas: bigint; readonly perCallGas: bigint } =
  Object.freeze({ verificationGasLimit: 150_000n, preVerificationGas: 80_000n, perCallGas: 250_000n });
/** A delayed operation's signed fee ceiling: this multiple of the current base fee plus the priority fee (the most it can ever cost). */
const DELAYED_FEE_MULTIPLE = 3n;

export type UserFundedDeps = {
  readonly chains: readonly string[];
  /** Read-only EVM transport of a user-funded chain (`eth_call`, receipts, balances), or null. */
  readonly evm: (chain: string) => ChainTransport | null;
  /** The ERC-4337 v0.7 bundler of a chain, or null when the deployment has none there. */
  readonly bundler: (chain: string) => BundlerClient | null;
  /** Solana mainnet RPC (reads, simulation and `sendTransaction` of owner-signed bytes only), or null. */
  readonly solana: SolanaRpc | null;
  readonly jupiter: JupiterHttp | null;
  readonly now: () => Date;
  readonly submissionRefusal?: (wallet: WalletOwner, runOwner?: WalletOwner) => Promise<string | null>;
  /**
   * P0 hotfix (E1): the Across routes of certified Router pairs this deployment quotes for wallet batches (read-only: quotes, deposit status
   * hints), or absent (a bridge then runs through its own flow). Its pins are the router profile's own on a public deployment.
   */
  readonly across?: AcrossRoutes;
  /** ADR-0009: network-fee sponsorship of wallet batches (`src/gas-sponsorship`), where the operator configured it; absent: owner-paid only. */
  readonly sponsorship?: SponsorshipPort | null;
  /**
   * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the server's integrated platform fee plan for a group (`platform-fee/integrated.ts`, trusted configuration
   * only). Absent: no fee leg is ever composed (as before).
   */
  readonly platformFee?: GroupFeePlanner | null;
  /**
   * The same configuration, asked again for a group's FROZEN fee leg before the server accepts the owner's signature for it and before it relays
   * it (kill switch, policy identity, treasury). Absent, or false: a prepared leg is never accepted or sent (the owner prepares again).
   */
  readonly platformFeeStillCollectable?: ((fee: { readonly policyId: string; readonly treasury: string }) => Promise<boolean>) | null;
  /** ADR-0010: Circle's USDC paymaster where the operator enabled it (`FLOFI_CIRCLE_USDC_GAS`) on a bundler chain; absent: native gas only. */
  readonly circle?: CircleDeps | null;
  /**
   * MASTER-003 (P02): the chains where a plain FloFi Wallet address may make its first Batch Payment as one transaction of its own that also upgrades it, paid in
   * its ETH, without a bundler. Absent: only through an operation (Circle's, or the bundler's first use), as before.
   */
  readonly firstBatchChains?: readonly string[];
  /** ADR-0010 §4: Pimlico's Kora fee payer for Solana groups the owner's SOL cannot pay (the owner repays in USDC/USDT); absent: native only. */
  readonly kora?: KoraGas | null;
};
/**
 * `preview`: a review's preparation (nothing is handed to a wallet): no sponsorship grant is created. `tokenGas` false: a token-paid fee is not
 * considered for this preparation (a group whose earlier wallet batch may still be in the owner's wallet keeps its batch). `wallet`: the owner's
 * EVM wallet as the browser reported it (FloFi Wallet pays through Circle only from
 * its own upgraded address, after the owner's consent).
 */
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: whether a group's batch carries the FloFi platform fee. COLLECT only for a group that IS the whole
 * workflow on one EVM chain (one atomic batch: the fee lands with every step or not at all); its legs are deducted from a gross-budget step or added
 * on top. NOT_COLLECTED: feeable, but this execution cannot carry it (the prepared group says why; its Review shows the fee as not charged).
 */
export type GroupFeeDecision = { readonly kind: 'COLLECT'; readonly policyId: string; readonly treasury: string; readonly legs: readonly PlatformFeeLeg[] }
  | { readonly kind: 'NOT_COLLECTED'; readonly code: string };
export type GroupFeePlanner = (input: { readonly composition: WorkflowComposition; readonly requirement: WorkflowRequirement; readonly group: GroupInput }) =>
  Promise<GroupFeeDecision | null>;
/** A prepared group's frozen fee leg (what its calls pay the treasury), or null. */
export const preparedPlatformFee = (prepared: Readonly<Record<string, unknown>> | null | undefined): { readonly policyId: string; readonly treasury: string } | null => {
  const fee = (prepared as { platformFee?: { policyId?: unknown; treasury?: unknown } } | null | undefined)?.platformFee;
  return fee && typeof fee.policyId === 'string' && typeof fee.treasury === 'string' ? { policyId: fee.policyId, treasury: fee.treasury } : null;
};
/** A fee leg that would push a wallet batch past EIP-5792's call limit is not collected (the batch runs without it), never an unpreparable batch. */
const MAX_BATCH_CALLS = 16;
/** The prepared group's record of the fee decision (in the artifact the owner reviews and signs). */
const feeRecord = (fee: GroupFeeDecision | null) => fee?.kind === 'COLLECT'
  ? { platformFee: { policyId: fee.policyId, treasury: fee.treasury.toLowerCase(), legs: fee.legs.map(l => ({ token: l.token ? l.token.toLowerCase() : null,
    decimals: l.decimals, amount: l.amount.toString(), deductFrom: l.deductFrom })) } }
  : fee?.kind === 'NOT_COLLECTED' ? { platformFeeNotCollected: fee.code } : {};
export type GroupInput = { readonly runId: string; readonly groupIndex: number; readonly strategy: GroupStrategy; readonly chain: string; readonly feePayer: string;
  readonly stepFrom: number; readonly stepTo: number; readonly preview?: boolean; readonly tokenGas?: boolean; readonly wallet?: 'INJECTED' | 'FLOFI_WALLET';
  /**
   * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the run's platform fee authorization (0038, recorded at its creation), read by the caller. A group is
   * charged only under it; a Review `preview` (no run yet) is planned as the run will be. Absent and not a preview: never charged.
   */
  readonly feeAuthorization?: { readonly policyId: string; readonly status: string; readonly lines: readonly FeeLine[] } | null };
export type Prepared = Readonly<Record<string, unknown>> & { readonly kind: GroupStrategy };
/**
 * P0 approved UX (board 07): the numbers behind USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE, exactly as this module already read and computed them
 * (no new chain read): the owner's native balance, the fee ceiling and any native value the group sends, in wei. A read-only projection for the
 * blocker screen and the assistant's explanation; it authorizes nothing and is never an input to a later preparation.
 */
export type NativeFeeShortfall = { readonly kind: 'NATIVE_FEE_SHORTFALL'; readonly chainId: string; readonly owner: string;
  /** EVM: wei. KAN-20, a Solana Batch Payment: lamports (`chainId` Solana mainnet). */
  readonly unit: 'wei' | 'lamports';
  readonly balance: string; readonly maxFee: string; readonly nativeSpend: string; readonly required: string; readonly shortfall: string;
  /** ADR-0010: the token-paid alternative that was considered for this group and why it could not be used (closed codes); absent: none considered. */
  readonly unavailable?: readonly MechanismUnavailable[];
  /**
   * KAN-20 (Solana only): the worst-case token-account deposits included in `maxFee` (fee + deposits), and the owner's own rent-exempt reserve
   * included in `required` (SOL sent + maxFee + reserve). Absent on EVM.
   */
  readonly deposits?: string; readonly reserve?: string };
export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string; readonly stepIndex?: number | null; readonly evidence?: NativeFeeShortfall };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const no = (code: string, stepIndex: number | null = null): Result<never> => ({ ok: false, code, stepIndex });
const nativeShortfall = (group: { readonly chainId: number; readonly owner: string }, balance: bigint, maxFee: bigint, spend: bigint): Result<never> => {
  const required = maxFee + spend;
  return { ok: false, code: 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE', stepIndex: null, evidence: { kind: 'NATIVE_FEE_SHORTFALL', chainId: `eip155:${group.chainId}`,
    owner: group.owner, unit: 'wei', balance: balance.toString(), maxFee: maxFee.toString(), nativeSpend: spend.toString(), required: required.toString(),
    shortfall: (required > balance ? required - balance : 0n).toString() } };
};
const codeOf = (cause: unknown, fallback: string) => cause instanceof Error && /^[A-Z][A-Z0-9_:]{2,100}$/.test(cause.message) ? cause.message : fallback;
const hex = (v: bigint) => '0x' + v.toString(16);
const big = (v: unknown) => BigInt(String(v));

// ── Prepare ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
const hasBatchPayment = (requirement: WorkflowRequirement, g: GroupInput) =>
  requirement.atomic?.some(a => a.from >= g.stepFrom && a.to <= g.stepTo) ?? false;
/** Arbitrum Batch Payments follow the transfer profile's Nitro price with zero priority fee. */
async function feeFacts(t: ChainTransport, owner: string, batchPayment: boolean) {
  const nitro = batchPayment && t.chain === ARBITRUM_ONE.chain;
  const [priority, gasPrice, balance] = await Promise.all([nitro ? 0n : t.rpc('eth_maxPriorityFeePerGas', []), t.rpc('eth_gasPrice', []), t.rpc('eth_getBalance', [owner, 'latest'])]);
  const price = big(gasPrice), tip = big(priority);
  if (nitro && (price <= 0n || price >= 1n << 128n)) throw new Error('TRANSFER_GAS_PRICE_INVALID');
  return { priority: tip, gasPrice: price, balance: big(balance), maximum: nitro ? nitroMaxFeePerGas(price) : price * 2n + tip };
}
/** The app-provided EIP-5792 batch id of one group of one run (stable across preparations). */
export const walletBatchId = (runId: string, groupIndex: number) => '0x' + createHash('sha256').update(`flofi:user-funded-batch:${runId}:${groupIndex}`).digest('hex');
/** A well-formed 65-byte ECDSA signature that recovers to nobody's account: bundler estimation validates without reverting on length. */
const ESTIMATION_SIGNATURE = '0x' + 'ff'.repeat(32) + '7f' + 'ff'.repeat(31) + '1c';
const nativeSpend = (group: EvmGroupCalls) => group.calls.reduce((sum, c) => c.kind === 'NATIVE_TRANSFER' || c.kind === 'PLATFORM_FEE' && c.token === null
  ? sum + BigInt(c.amount) : sum, 0n);

/**
 * MASTER-002 (P01): the owner's FloFi Wallet address, read at ONE block (code and transaction number together) plus its pending number: a reviewed smart
 * account with nothing else on its way. Its next number binds the batch, so a transaction waiting in the mempool is refused, never raced.
 *
 * `first` (MASTER-003, P02): an address without code is accepted too, as the smart account this batch makes of it (`upgrades`). Any other code never is: FloFi
 * replaces no delegation, whoever made it.
 */
type OwnAccount = { readonly kind: erc4337.OwnerAccountKind; readonly delegate: string; readonly nonce: bigint; readonly upgrades: boolean };
async function ownBatchAccount(t: ChainTransport, owner: string, first: boolean): Promise<Result<OwnAccount>> {
  const primary = { primaryOnly: true };
  const block = String(await t.rpc('eth_blockNumber', [], primary));
  const [code, at, pending] = await Promise.all([t.rpc('eth_getCode', [owner, block], primary), t.rpc('eth_getTransactionCount', [owner, block], primary),
    t.rpc('eth_getTransactionCount', [owner, 'pending'], primary)]);
  const upgrades = first && code === '0x', kind = upgrades ? 'SIMPLE_7702_V0_8' as const : erc4337.ownerAccountKindOfCode(code);
  if (!kind) return no('EVM_SMART_ACCOUNT_REQUIRED');
  if (big(at) !== big(pending)) return no('WALLET_BATCH_NONCE_PENDING');
  return ok({ kind, delegate: erc4337.OWNER_ACCOUNT_KINDS[kind].delegate.toLowerCase(), nonce: big(at), upgrades });
}
/** MASTER-003 (P02): only a Batch Payment upgrades an address (FloFi proposes it for nothing else), only FloFi Wallet's, and only where this deployment offers it. */
const offersFirstBatch = (deps: UserFundedDeps, requirement: WorkflowRequirement, g: GroupInput): boolean => g.wallet === 'FLOFI_WALLET'
  && (deps.firstBatchChains ?? []).includes(g.chain) && hasBatchPayment(requirement, g);
/** The first batch cannot be shown to work on this chain or RPC: the address may still make the payment through an operation. */
const FIRST_BATCH_UNAVAILABLE = 'FIRST_BATCH_UNAVAILABLE';
/** Gas an authorization adds to its transaction before anything runs (EIP-7702, `PER_EMPTY_ACCOUNT_COST`), and the bytes it adds (Base's L1 data fee). */
const AUTHORIZATION_GAS = 25_000n, AUTHORIZATION_BYTES = 110n;
/** Nitro charges a transaction's L1 data as gas, which the simulation of a first batch does not count (as `first-use.ts` allows for it). */
const NITRO_FIRST_BATCH_L1_GAS = 400_000n;
/** Whether the group's address sends its own batch now (a transaction waiting on it does not change that). Unreadable throws: never "it does not". */
async function batchesForItself(deps: UserFundedDeps, requirement: WorkflowRequirement, g: GroupInput): Promise<boolean> {
  const t = deps.evm(g.chain), account = t && await ownBatchAccount(t, g.feePayer.toLowerCase(), offersFirstBatch(deps, requirement, g));
  return account !== null && (account.ok || account.code === 'WALLET_BATCH_NONCE_PENDING');
}
/** Gas headroom of an own batch over the node's estimate of exactly it, in percent. Nitro prices its L1 data in gas, which moves between blocks. */
const OWN_BATCH_GAS_PERCENT = 130n, OWN_BATCH_NITRO_GAS_PERCENT = 150n;
const nitro = (chainId: number): boolean => EVM_NETWORKS.of(chainId)?.fees.model === 'NITRO';

/**
 * ADR-0010: the shortfall of a group whose owner cannot pay the native fee, or — when the policy picks it — the Circle-paid operation that replaces
 * it (`circle-gas.ts` decides eligibility for exactly these calls; `selectGasMechanism` decides). `circleOnly` (a due user operation asking
 * whether Circle applies): the same, but a batch the owner COULD pay natively answers CIRCLE_NOT_NEEDED and the caller keeps its own shortfall.
 */
type BatchOptions = { readonly circleOnly?: boolean; readonly plannedStrategy?: GroupStrategy; readonly fee?: GroupFeeDecision | null;
  /** P05: a FloFi Wallet Batch Payment (`prepareFloFiWalletPayment`): the Circle-paid operation whatever the owner's ETH, or its own refusal. */ readonly atomicOnly?: boolean };
const withUnavailable = (short: Result<never>, unavailable: readonly MechanismUnavailable[]): Result<never> =>
  short.ok || !short.evidence || !unavailable.length ? short : { ...short, evidence: { ...short.evidence, unavailable } };
async function prepareWalletBatch(deps: UserFundedDeps, requirement: WorkflowRequirement, g: GroupInput, guaranteed: ReadonlyMap<number, AssetAmountFact>,
  options: BatchOptions = {}): Promise<Result<Prepared>> {
  const t = deps.evm(g.chain);
  if (!t) return no('USER_FUNDED_RPC_UNAVAILABLE');
  // Every swap of the batch is refused on chain after the preparation's validity: a wallet prompt left open never executes a stale quote.
  const deadline = Math.floor((deps.now().getTime() + EVM_PREPARED_TTL_MS) / 1000);
  // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: a fee leg only in a batch of an account that is ALREADY a smart account (code present): a plain EOA's
  // atomic batch would install a new delegation inside the same confirmation, which the platform fee never does (it is then not collected).
  // Only the owner's own verified MetaMask EIP-7702 smart account (the same delegator a user operation requires): any other code — a foreign
  // delegation, a contract wallet FloFi has not verified — is not charged.
  let fee = options.fee ?? null;
  // MASTER-002 (P01): FloFi Wallet's batch is its own transaction from an address that already IS a reviewed smart account (nothing is ever upgraded by
  // it), so its fee leg is carried by either of them, the Simple7702Account FloFi itself installs with consent included.
  const own = g.wallet === 'FLOFI_WALLET' && !options.circleOnly ? await ownBatchAccount(t, g.feePayer.toLowerCase(), offersFirstBatch(deps, requirement, g)) : null;
  if (own && !own.ok) return no(own.code);
  const upgrades = own?.ok === true && own.value.upgrades;
  // MASTER-003 (P02): nor inside the batch that upgrades FloFi Wallet's own address: the same rule.
  if (fee?.kind === 'COLLECT' && upgrades) fee = { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_ACCOUNT_UPGRADE_NOT_ALLOWED' };
  if (fee?.kind === 'COLLECT' && !own?.ok && String(await t.rpc('eth_getCode', [g.feePayer.toLowerCase(), 'latest'])).toLowerCase() !== delegatedCode(erc4337.DELEGATOR_IMPLEMENTATION))
    fee = { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_ACCOUNT_UPGRADE_NOT_ALLOWED' };
  const collect = fee?.kind === 'COLLECT' ? fee : null;
  const built = await buildEvmGroupCalls(collect ? deductPlatformFee(requirement, collect.legs) : requirement, g.stepFrom, g.stepTo, { chains: deps.chains, owner: g.feePayer,
    transport: deps.evm, guaranteed, deadline, ...deps.across ? { across: deps.across } : {}, nowMs: deps.now().getTime() });
  if (!built.ok) return no(built.code, built.stepIndex);
  const group = collect ? withPlatformFeeCalls(built.value, collect.legs, collect.treasury, collect.policyId) : built.value, calls = evmCallsOf(group);
  if (collect && calls.length > MAX_BATCH_CALLS)
    return prepareWalletBatch(deps, requirement, g, guaranteed, { ...options, fee: { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_TRANSACTION_TOO_LARGE' } });
  // The treasury is also a recipient of this batch: its legs could not be told apart from the fee's at reconciliation. Not charged.
  if (collect && group.calls.some(c => (c.kind === 'ERC20_TRANSFER' || c.kind === 'NATIVE_TRANSFER') && c.to.toLowerCase() === collect.treasury.toLowerCase()))
    return prepareWalletBatch(deps, requirement, g, guaranteed, { ...options, fee: { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_TREASURY_IS_PARTY' } });
  const stepOfCall = (index: number | null) => index === null ? null : group.steps.find(s => s.calls.includes(index))?.stepIndex ?? null;
  // MASTER-002 (P01): a call back into the owner's own account could nest another batch inside what the owner reads: never in an own batch.
  if (own) { const nested = calls.findIndex(c => c.target.toLowerCase() === group.owner); if (nested >= 0) return no('WALLET_BATCH_CALLS_ACCOUNT', stepOfCall(nested)); }
  // P0 workflow execution: the WHOLE batch is simulated in order from the owner's account before anything is offered (every call succeeds, each
  // swap meets its signed minimum and the owner receives exactly what its pool sent, an Aave borrow leaves a health factor of at least 2.0),
  // and its fee estimate uses each call's simulated gas.
  const batchPayment = hasBatchPayment(requirement, g);
  const simulated = await simulateWalletBatch(t, group, calls, batchPayment);
  let gas: bigint, simulation: BatchSimulation | null = null;
  if (simulated.ok) {
    simulation = simulated.value;
    gas = simulated.value.gasUsed.reduce((sum, g) => sum + BigInt(g), 0n) + 30_000n;
  } else if (upgrades && simulated.code === 'USER_FUNDED_SIMULATION_UNAVAILABLE') return no(FIRST_BATCH_UNAVAILABLE);
  else if (simulated.code !== 'USER_FUNDED_SIMULATION_UNAVAILABLE') return no(simulated.code, stepOfCall(simulated.callIndex) ?? group.steps[0]?.stepIndex ?? null);
  // Without a whole-batch simulation nothing proves the owner's balance covers every step AND the fee: the batch is offered without the leg.
  else if (collect) return prepareWalletBatch(deps, requirement, g, guaranteed, { ...options, fee: { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_SIMULATION_UNAVAILABLE' } });
  else {
    // Without a whole-batch simulation on this RPC, two kinds of batch are never offered blind; each is refused with a closed code (the steps
    // then run through their own flows):
    //   Aave           a batch whose safety depends on Aave state (health factor, caps, liquidity, debt), at its first Aave call's step.
    //   spent output   a batch in which a later step SPENDS a swap's output (a binding to a swap step of this group), at that consuming step.
    //                  The router enforces only what the pool sent; what reached the owner (a fee-on-transfer token delivers less) is proven by
    //                  the simulation alone, and without it the consumer could take the shortfall from the owner's unrelated balance.
    // A swap whose output stays with the owner is still offered: the router enforces its minimum on chain, a fee-on-transfer output then only
    // reduces what the owner keeps, and reconciliation records the amount that actually arrived (below the signed minimum it is a mismatch,
    // never a reconciled step). Transfers keep their atomic checks.
    const aave = group.calls.findIndex(isAaveCall);
    if (aave >= 0) return no('USER_FUNDED_SIMULATION_UNAVAILABLE', stepOfCall(aave));
    // P0 hotfix (E1): an Across deposit is offered only once the simulation proved the deposit event the chain would record is the one signed.
    const bridge = group.calls.findIndex(c => c.kind === 'ACROSS_DEPOSIT');
    if (bridge >= 0) return no('USER_FUNDED_SIMULATION_UNAVAILABLE', stepOfCall(bridge));
    const swapSteps = new Set(group.steps.filter(s => s.calls.some(i => group.calls[i]?.kind === 'UNISWAP_V3_EXACT_INPUT_SINGLE')).map(s => s.stepIndex));
    const consumer = group.steps.find(s => requirement.bindings.some(b => b.step === s.stepIndex && swapSteps.has(b.amountFrom)));
    if (consumer) return no('USER_FUNDED_SIMULATION_UNAVAILABLE', consumer.stepIndex);
    if (batchPayment) {
      const failure = await checkBatchPaymentTokens(t, group, calls);
      if (failure) return no(failure.code, stepOfCall(failure.callIndex));
    }
    // The first STEP call is pre-checked: it depends on nothing earlier in the batch (a leading DEADLINE_GUARD changes no state), so if it
    // cannot be estimated from the owner's account it would revert, and nothing is offered. Never the guard itself: before its deadline it
    // always succeeds, so estimating it would let a transfer-only batch whose first transfer reverts reach the wallet unchecked. Each other
    // call, the guard included, counts at its DEPENDENT_CALL_GAS allowance. A batch with no step call (never built) is not offered.
    const first = group.calls.findIndex(c => c.kind !== 'DEADLINE_GUARD'), call = calls[first];
    if (first < 0 || !call) return no('USER_FUNDED_GROUP_NOT_PREPARABLE', group.steps[0]?.stepIndex ?? null);
    let firstGas: bigint;
    try { firstGas = big(await t.rpc('eth_estimateGas', [{ from: group.owner, to: call.target, value: hex(call.value), data: call.data }])); }
    catch (cause) { return no(codeOf(cause, '') === 'DELEGATION_RPC_UNAVAILABLE' ? 'USER_FUNDED_RPC_UNAVAILABLE' : 'SIMULATION_REVERTED', stepOfCall(first) ?? group.steps[0]?.stepIndex ?? null); }
    gas = firstGas + group.calls.reduce((sum, c, i) => i === first ? sum : sum + DEPENDENT_CALL_GAS[c.kind], 0n) + 30_000n;
  }
  const fees = await feeFacts(t, group.owner, batchPayment);
  // On an OP Stack chain the owner also pays the L1 data fee of the batch transaction (an EIP-7702 `execute(batch)` self-call carrying every
  // call): its upper bound from the chain's GasPriceOracle is part of the fee ceiling the owner's balance must cover and the review shows.
  let l1FeeUpperBound = 0n;
  // MASTER-002 (P01): the exact transaction FloFi Wallet will sign is estimated whole, from the owner's address to itself: the only figure its gas limit
  // may come from (a sum of separate calls is not this transaction). Circle's operation, when the ETH is short, keeps the simulated calls' gas.
  const ownData = own?.ok ? erc4337.ownerAccountCallData(own.value.kind, calls) : null;
  const simulatedGas = gas;
  if (ownData && upgrades) {
    // MASTER-003 (P02): no node can estimate the exact transaction before its authorization exists, so it is simulated as the address will be when it runs.
    const first = await simulateFirstBatch(t, group.owner, delegatedCode(erc4337.SIMPLE_7702_ACCOUNT_V0_8), ownData);
    if (!first.ok) return first.code === 'UNAVAILABLE' ? no(FIRST_BATCH_UNAVAILABLE) : no(first.code, group.steps[0]?.stepIndex ?? null);
    gas = first.gas + AUTHORIZATION_GAS + (nitro(group.chainId) ? NITRO_FIRST_BATCH_L1_GAS : 0n);
  } else if (ownData && fees.balance >= nativeSpend(group)) {
    try { gas = big(await t.rpc('eth_estimateGas', [{ from: group.owner, to: group.owner, value: '0x0', data: ownData }])); }
    catch (cause) { return no(codeOf(cause, '') === 'DELEGATION_RPC_UNAVAILABLE' ? 'USER_FUNDED_RPC_UNAVAILABLE' : 'SIMULATION_REVERTED', group.steps[0]?.stepIndex ?? null); }
  }
  const gasLimit = ownData ? gas * (nitro(group.chainId) ? OWN_BATCH_NITRO_GAS_PERCENT : OWN_BATCH_GAS_PERCENT) / 100n : gas;
  if (OP_STACK_CHAIN_IDS.has(group.chainId)) {
    const size = ((ownData ?? erc4337.batchCallData(calls)).length - 2) / 2;
    try { l1FeeUpperBound = big(await t.rpc('eth_call', [{ to: OP_GAS_PRICE_ORACLE, data: L1_FEE_UPPER_BOUND_SELECTOR + (BigInt(size) + 120n + (upgrades ? AUTHORIZATION_BYTES : 0n)).toString(16).padStart(64, '0') }, 'latest'])); }
    catch (cause) { return no(codeOf(cause, '') === 'DELEGATION_RPC_UNAVAILABLE' ? 'USER_FUNDED_RPC_UNAVAILABLE' : 'USER_FUNDED_L1_FEE_UNAVAILABLE', group.steps[0]?.stepIndex ?? null); }
  }
  const maxFeePerGas = fees.maximum, maxCost = gasLimit * maxFeePerGas + l1FeeUpperBound;
  // ADR-0009: FloFi's sponsorship offer for exactly these calls (null where no paymaster is configured, the day's budget is spent, or the offer
  // cannot be made now: the batch is then owner-paid, as always). Never for FloFi Wallet's own batch, which its owner always pays (MASTER-002, P01).
  const offer = deps.sponsorship && !options.circleOnly && !own ? await deps.sponsorship.offer({ chain: g.chain, owner: group.owner, calls, maxFeePerGas, gas,
    ttlSeconds: EVM_PREPARED_TTL_MS / 1000, preview: g.preview === true }).catch(() => null) : null;
  // Financial isolation: the owner's own native balance must cover the fee ceiling plus any native value sent; nobody else's ever does. With a
  // sponsorship offer it must still cover the native value: the offer is then REQUIRED (sent only sponsored, never owner-paid without the gas).
  const ownerCovers = fees.balance >= maxCost + nativeSpend(group);
  const circleInput = () => ({ runId: g.runId, groupIndex: g.groupIndex, chain: g.chain, strategy: options.plannedStrategy ?? g.strategy,
    ...g.wallet ? { wallet: g.wallet } : {}, group, calls, simulation, simulatedGas, fees, l1FeeUpperBound, nativeRequired: maxCost + nativeSpend(group),
    nativeSpend: nativeSpend(group), now: deps.now(), deadline, ...options.atomicOnly ? { atomicOnly: true } : {} });
  const viaCircle = () => circleAttempt(deps, circleInput());
  // P05: nothing else carries this payment atomically for FloFi Wallet, so why the operation is not available is the answer (never "add ETH").
  if (options.atomicOnly) {
    const circle = await viaCircle();
    if (circle.considered && circle.candidate.eligible && circle.prepared) return ok({ ...circle.prepared, ...feeRecord(fee) } as Prepared);
    const why = !circle.considered ? 'BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE' : circle.candidate.eligible ? 'USER_FUNDED_GROUP_NOT_PREPARABLE' : circle.candidate.code;
    // MASTER-002 (P02): where Circle itself cannot carry it, a plain address may still make the payment in one operation paid in its own ETH.
    if (!circleCannotCarry(circle.considered, why)) return no(why);
    const first = await firstUseAttempt(deps, circleInput());
    if (first.ok) return ok({ ...first.prepared, ...feeRecord(fee) } as Prepared);
    // Circle's own reason stands where Circle is offered. Where it is not, the first use's own answer is the reason (its ETH too, which may be added).
    if (circle.considered) return no(why);
    return first.short ? nativeShortfall(group, fees.balance, first.short.maximum, nativeSpend(group)) : no(first.code);
  }
  if (!ownerCovers && !(offer && fees.balance >= nativeSpend(group))) {
    const short = nativeShortfall(group, fees.balance, maxCost, nativeSpend(group));
    // ADR-0010 §5: a short-native Robinhood Chain batch of swaps 0x Gasless could carry runs step by step instead (the Review says so in
    // words: the fee-shortfall numbers would only tell the owner to add ETH).
    const stepMode = gaslessStepModeRefusal(requirement, g);
    if (stepMode) return no(stepMode.code, stepMode.stepIndex);
    // ADR-0010: native gas is short — the chain's token-paid alternative, when the operator enabled it and this group never handed a batch to the
    // owner's wallet (that batch could still execute: the group keeps it). ADR-0009's FloFi-paid offer, when one exists, keeps its own rule.
    if (offer || g.tokenGas === false) return short;
    // A Circle-paid operation never carries the platform fee (its USDC permit cap and paymaster prefund do not account for it): the batch is
    // prepared again without the leg, and says why.
    // Only where Circle could be considered at all (elsewhere the shortfall above, with the leg counted, is the answer).
    if (collect && deps.circle?.chains.includes(g.chain))
      return prepareWalletBatch(deps, requirement, g, guaranteed, { ...options, fee: { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_GAS_MODE_UNSUPPORTED' } });
    const circle = await viaCircle();
    if (!circle.considered) return short;
    const selection = selectGasMechanism({ chain: g.chain, nativeCovers: false, candidate: circle.candidate });
    if (selection.mechanism === 'CIRCLE_USDC_PAYMASTER' && circle.prepared) return ok({ ...circle.prepared, ...feeRecord(fee) } as Prepared);
    return withUnavailable(short, selection.unavailable);
  }
  if (options.circleOnly) return no('CIRCLE_NOT_NEEDED');
  const sponsorship = offer ? { ...offer, required: !ownerCovers } : null;
  // One id per group, the same for every preparation of it: a wallet that honours EIP-5792 ids refuses to execute the group twice (a retry
  // after a lost answer, a reload, a re-preparation after expiry) and lets the owner's browser read the first batch back instead.
  const request = eip5792.sendCallsRequest(group.chainId, group.owner, calls, walletBatchId(g.runId, g.groupIndex));
  const self: OwnBatchFacts | null = own?.ok ? { accountKind: own.value.kind, delegate: own.value.delegate, nonce: own.value.nonce.toString(), gas: gasLimit.toString(),
    maxFeePerGas: maxFeePerGas.toString(), maxPriorityFeePerGas: (fees.priority < maxFeePerGas ? fees.priority : maxFeePerGas).toString(), preparationId: newCirclePreparationId(),
    ...upgrades ? { upgrade: { chainId: group.chainId, nonce: (own.value.nonce + 1n).toString() } } : {} } : null;
  // Receipts older than this preparation can never reconcile this group (an old owner transaction is not this batch).
  const fromBlock = big(await t.rpc('eth_blockNumber', [])).toString();
  // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): the owner's pending transaction count read BEFORE the request leaves FloFi.
  // Any transaction the owner's account sends afterwards (this batch included) carries this nonce or a later one; it is what lets the server prove
  // a batch the wallet rejected was never sent (`user-funded/decline-proof.ts`). Not readable: the group is prepared as before, never deletable.
  // A batch that sends native value leaves no token log: the owner's native balance and account code at that same block are recorded with it, so the
  // same proof can also tell that value never left the account. Not readable: prepared as before, its refusal then stays unprovable.
  const [ownerNonce, ownerNative, fromBlockHash] = await Promise.all([
    t.rpc('eth_getTransactionCount', [group.owner, 'pending'], { primaryOnly: true }).then(v => big(v).toString(), () => null),
    nativeSpend(group) === 0n ? null : Promise.all([t.rpc('eth_getBalance', [group.owner, hex(BigInt(fromBlock))]), t.rpc('eth_getCode', [group.owner, hex(BigInt(fromBlock))])])
      .then(([balance, code]): OwnerNative | null => typeof code === 'string' && /^0x[0-9a-fA-F]*$/.test(code) ? { balance: big(balance).toString(), code: code.toLowerCase() } : null, () => null),
    t.rpc('eth_getBlockByNumber', [hex(BigInt(fromBlock)), false]).then(value => {
      const block = value as { number?: unknown; hash?: unknown } | null;
      return block?.number === hex(BigInt(fromBlock)) && typeof block.hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(block.hash) ? block.hash.toLowerCase() : null;
    }, () => null),
  ]);
  return ok({ kind: 'EVM_WALLET_BATCH', chainId: group.chainId, owner: group.owner, group, request, fromBlock, ...ownerNonce !== null ? { ownerNonce } : {}, ...ownerNative ? { ownerNative } : {},
    ...fromBlockHash ? { fromBlockHash } : {}, simulation, ...feeRecord(fee), ...self ? { self } : {},
    ...sponsorship ? { sponsorship } : {},
    fee: { payer: group.owner, unit: 'wei', estimatedGas: gas.toString(), maxFeePerGas: maxFeePerGas.toString(), maxCost: maxCost.toString(),
      // MASTER-002 (P01): FloFi fixes an own batch's gas and price, so its figure is a true maximum, except where an L1 data fee is charged beside it.
      l1FeeUpperBound: l1FeeUpperBound.toString(), estimated: self === null || l1FeeUpperBound > 0n, sponsorship: sponsorship ? sponsorship.required ? 'REQUIRED' : 'OFFERED' : null } });
}

async function prepareUserOperation(deps: UserFundedDeps, requirement: WorkflowRequirement, g: GroupInput, guaranteed: ReadonlyMap<number, AssetAmountFact>,
  delayed: boolean, fee: GroupFeeDecision | null = null): Promise<Result<Prepared>> {
  const t = deps.evm(g.chain), bundler = deps.bundler(g.chain);
  if (!t) return no('USER_FUNDED_RPC_UNAVAILABLE');
  // P0: an Aave step is signed only after its exact calls were simulated on the state they run on (health factor ≥ 2.0 after a borrow, the
  // supply cap): never in a user operation signed upfront. The planner never makes one (execution-groups.ts); a stored group that would is refused.
  const aaveStep = requirement.steps.slice(g.stepFrom, g.stepTo + 1).find(s => AAVE_ACTIONS.has(s.action));
  if (aaveStep) return no('USER_OPERATION_AAVE_SIGNED_WHEN_DUE', aaveStep.index);
  // P0 review fix: a swap whose output a later step of this group spends is signed only when due, as a wallet batch whose whole-batch simulation
  // proves the owner receives that output (a user operation signed upfront has no such proof: a fee-on-transfer token would make the consumer
  // spend the owner's unrelated balance). The planner never makes one (execution-groups.ts); a stored group that would is refused.
  const spent = requirement.bindings.find(b => b.step >= g.stepFrom && b.step <= g.stepTo && b.amountFrom >= g.stepFrom && b.amountFrom <= g.stepTo
    && requirement.steps.find(s => s.index === b.amountFrom)?.action === 'swap');
  if (spent) return no('USER_OPERATION_SWAP_OUTPUT_SIGNED_WHEN_DUE', spent.step);
  // P0 hotfix (E1): a bridge's quote and fill deadline are fixed when it is signed: never in an operation relayed later (the planner never makes one).
  const bridgeStep = requirement.steps.slice(g.stepFrom, g.stepTo + 1).find(s => s.action === 'bridge');
  if (bridgeStep) return no('USER_OPERATION_BRIDGE_SIGNED_WHEN_DUE', bridgeStep.index);
  if (!bundler) return no('USER_OPERATION_BUNDLER_UNAVAILABLE');
  // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the platform fee leg inside the owner's own (already upgraded) smart account's operation.
  const collect = fee?.kind === 'COLLECT' ? fee : null;
  const built = await buildEvmGroupCalls(collect ? deductPlatformFee(requirement, collect.legs) : requirement, g.stepFrom, g.stepTo,
    { chains: deps.chains, owner: g.feePayer, transport: deps.evm, guaranteed });
  if (!built.ok) return no(built.code, built.stepIndex);
  const group = collect ? withPlatformFeeCalls(built.value, collect.legs, collect.treasury, collect.policyId) : built.value, callData = erc4337.batchCallData(evmCallsOf(group));
  // The account must already BE the owner's MetaMask EIP-7702 smart account: a typed-data signature cannot upgrade an account, so an operation
  // signed for a plain account would only be refused by the bundler after the delivery landed (the group is then a wallet batch, when due).
  const code = String(await t.rpc('eth_getCode', [group.owner, 'latest'])).toLowerCase();
  const upgraded = code === '0xef0100' + erc4337.DELEGATOR_IMPLEMENTATION.slice(2).toLowerCase();
  if (code !== '0x' && !upgraded) return no('EVM_ACCOUNT_DELEGATED_ELSEWHERE');
  if (!upgraded) return no('EVM_SMART_ACCOUNT_REQUIRED');
  const key = erc4337.nonceKeyOf(`${g.runId}:g${g.groupIndex}`);
  // A v0.7 EntryPoint answers getNonce with `key << 64 | sequence` (never the bare sequence for a non-zero key): only the sequence is taken.
  const sequence = entryPointNonceSequence(await t.rpc('eth_call', [{ to: erc4337.ENTRY_POINT_V0_7, data: erc4337.getNonceCall(group.owner, key) }, 'latest']), key);
  if (sequence === null) return no('USER_FUNDED_RPC_UNAVAILABLE');
  const nonce = erc4337.userOpNonce(key, sequence);
  const fees = await feeFacts(t, group.owner, hasBatchPayment(requirement, g));
  const maxFeePerGas = delayed ? fees.gasPrice * DELAYED_FEE_MULTIPLE + fees.priority : fees.maximum;
  let limits = { verificationGasLimit: USER_OP_FALLBACK.verificationGasLimit, callGasLimit: USER_OP_FALLBACK.perCallGas * BigInt(group.calls.length),
    preVerificationGas: USER_OP_FALLBACK.preVerificationGas };
  // A delayed group cannot be simulated before its delivery: it is signed with conservative limits and simulated by the bundler when due.
  if (!delayed) {
    const draft = { ...erc4337.packedUserOperation({ sender: group.owner, nonce, callData, gas: { ...limits, maxFeePerGas, maxPriorityFeePerGas: fees.priority } }),
      signature: ESTIMATION_SIGNATURE };
    try { const e = await bundler.estimate(draft); limits = { verificationGasLimit: e.verificationGasLimit * 12n / 10n, callGasLimit: e.callGasLimit * 12n / 10n,
      preVerificationGas: e.preVerificationGas * 11n / 10n }; }
    catch (cause) { return no(codeOf(cause, 'USER_OPERATION_SIMULATION_FAILED')); }
  }
  const gas = { ...limits, maxFeePerGas, maxPriorityFeePerGas: fees.priority };
  const op = erc4337.packedUserOperation({ sender: group.owner, nonce, callData, gas });
  erc4337.assertUserFundedOperation(op);
  const maxCost = erc4337.maxPrefund(gas);
  if (!delayed && fees.balance < maxCost + nativeSpend(group)) {
    const short = nativeShortfall(group, fees.balance, maxCost, nativeSpend(group));
    // ADR-0010: a due operation the owner cannot pay natively may still run with its fee paid in USDC through Circle — built exactly as a due
    // wallet batch (deadline-bounded calls, simulated whole), never as an operation signed upfront.
    if (g.tokenGas === false || !deps.circle?.chains.includes(g.chain)) return short;
    const viaCircle = await prepareWalletBatch(deps, requirement, { ...g, strategy: 'EVM_WALLET_BATCH', preview: true }, guaranteed,
      { circleOnly: true, plannedStrategy: g.strategy, ...fee ? { fee: fee.kind === 'COLLECT' ? { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_GAS_MODE_UNSUPPORTED' } : fee } : {} });
    if (viaCircle.ok) return viaCircle;
    const unavailable = viaCircle.evidence?.unavailable ?? (viaCircle.code === 'CIRCLE_NOT_NEEDED' ? []
      : [{ mechanism: 'CIRCLE_USDC_PAYMASTER' as const, code: viaCircle.code.split(':')[0]! }]);
    return withUnavailable(short, unavailable);
  }
  return ok({ kind: 'EVM_USER_OPERATION', chainId: group.chainId, owner: group.owner, group, upgraded, ...feeRecord(fee),
    op: serialOp(op), userOpHash: erc4337.userOpHash(op, group.chainId), typedData: erc4337.delegatorUserOpTypedData(group.chainId, op),
    fee: { payer: group.owner, unit: 'wei', maxFeePerGas: maxFeePerGas.toString(), maxCost: maxCost.toString(), estimated: !delayed } });
}
/**
 * Owner requirement (FloFi Wallet + Circle): a FloFi Wallet group planned as owner steps (each step through its own flow, the owner's ETH paying)
 * is prepared here ONLY as a Circle-paid operation, and only when the owner's ETH does NOT cover the group's worst-case fee and Circle is proven
 * eligible for exactly these calls (`circle-gas.ts`: a plain account is upgraded inside the operation after the owner's consent). Otherwise
 * nothing is prepared: CIRCLE_NOT_NEEDED when ETH covers (the owner-step path continues exactly as before), or the native shortfall with the
 * reasons Circle could not be used. Never for another wallet, a delayed group, or a chain without Circle.
 */
async function prepareFloFiWalletCircle(deps: UserFundedDeps, requirement: WorkflowRequirement, g: GroupInput, guaranteed: ReadonlyMap<number, AssetAmountFact>): Promise<Result<Prepared>> {
  if (g.wallet !== 'FLOFI_WALLET' || g.tokenGas !== true || !g.chain.startsWith('eip155:') || !deps.circle?.chains.includes(g.chain)) return no('WORKFLOW_RUN_GROUP_OWNER_STEP');
  return prepareWalletBatch(deps, requirement, { ...g, strategy: 'EVM_WALLET_BATCH', preview: true }, guaranteed, { circleOnly: true, plannedStrategy: 'EVM_OWNER_STEP' });
}
/**
 * P05: a group holding a Batch Payment, signed by FloFi Wallet. Privy offers no EIP-5792 atomic batch and a Batch Payment is never confirmed payment
 * by payment, so the wallet's one atomic path is the owner's own EIP-7702 operation (every call or none): its network fee is paid from the owner's
 * USDC through Circle, whatever ETH the address holds, after the owner agrees in FloFi. Built exactly as a due wallet batch (deadline-bounded calls,
 * simulated whole); without Circle on the chain, or an eligible account and USDC, it is refused with that reason and nothing is prepared.
 * MASTER-002 (P02): unless the address was never upgraded and its own ETH can pay that operation (`first-use.ts`), on a chain with a bundler.
 */
async function prepareFloFiWalletPayment(deps: UserFundedDeps, requirement: WorkflowRequirement, g: GroupInput, guaranteed: ReadonlyMap<number, AssetAmountFact>,
  fee: GroupFeeDecision | null): Promise<Result<Prepared>> {
  if (!g.chain.startsWith('eip155:') || !deps.circle?.chains.includes(g.chain) && !deps.bundler(g.chain)) return no('BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE');
  return prepareWalletBatch(deps, requirement, { ...g, strategy: 'EVM_WALLET_BATCH', preview: true }, guaranteed, { circleOnly: true, atomicOnly: true, plannedStrategy: 'EVM_USER_OPERATION',
    ...fee ? { fee: fee.kind === 'COLLECT' ? { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_GAS_MODE_UNSUPPORTED' } : fee } : {} });
}
/** `paymasterAndData`: ADR-0010 only — a Circle-paid operation's (verified against its facts by `circle-gas.ts` before any use); absent: none. */
export type SerialOp = { readonly sender: string; readonly nonce: string; readonly callData: string; readonly accountGasLimits: string; readonly preVerificationGas: string;
  readonly gasFees: string; readonly paymasterAndData?: string };
const serialOp = (op: erc4337.PackedUserOperation): SerialOp => ({ sender: op.sender, nonce: op.nonce.toString(), callData: op.callData, accountGasLimits: op.accountGasLimits,
  preVerificationGas: op.preVerificationGas.toString(), gasFees: op.gasFees });
export const opOf = (s: SerialOp, signature = '0x'): erc4337.PackedUserOperation => ({ sender: s.sender, nonce: BigInt(s.nonce), initCode: '0x', callData: s.callData,
  accountGasLimits: s.accountGasLimits, preVerificationGas: BigInt(s.preVerificationGas), gasFees: s.gasFees, paymasterAndData: s.paymasterAndData ?? '0x', signature });
/**
 * ADR-0010: the operation a prepared artifact signs and relays: a Circle-paid one is rebuilt from its verified facts (never from the stored op
 * alone), as is a first use paid in ETH (MASTER-002, P02); an owner-paid one from its serialized op (no paymaster).
 */
function preparedOperation(prepared: Prepared, signature = '0x'): { readonly op: erc4337.PackedUserOperation; readonly staged: StagedFacts | null } {
  const staged = stagedFactsOf(prepared);
  if (!staged) return { op: opOf(prepared.op as SerialOp, signature), staged: null };
  const op = stagedOperationOf(staged, String(prepared.owner), signature);
  // The stored op must be exactly the one rebuilt from the facts the owner reviewed (a tampered artifact is never relayed).
  const stored = prepared.op as SerialOp | undefined;
  if (!stored || stored.paymasterAndData !== op.paymasterAndData || stored.callData !== op.callData || stored.accountGasLimits !== op.accountGasLimits
    || stored.gasFees !== op.gasFees || stored.nonce !== op.nonce.toString() || stored.preVerificationGas !== op.preVerificationGas.toString()) throw new Error('CIRCLE_OPERATION_INVALID');
  return { op, staged };
}

/** One reviewed Solana transaction of a group (what the owner signs and what FloFi verifies; never the whole Review artifact chain). */
export type SolanaGroupTx = { readonly stepIndex: number; readonly kind: 'JUPITER' | 'TRANSFER' | 'BATCH_PAYMENT'; readonly owner: string; readonly message: string; readonly messageHash: string;
  readonly unsignedTransaction: string; readonly lookupTables: LookupTables; readonly lastValidBlockHeight: number; readonly estimatedFeeLamports: string;
  readonly spend: AssetAmountFact; readonly minimumOut: AssetAmountFact | null;
  /** The network fee plus the (refundable) account-creation deposits this transaction may charge the owner, in lamports. */
  readonly maximumNetworkCostLamports?: string;
  /** ADR-0010 §4: Pimlico's Kora fee payer fronts this transaction's SOL fee; the owner repays `gas.amount` in it. Absent: the owner pays in SOL. */
  readonly gas?: KoraGasTerms;
  /** Kora transactions: the owner token account the step itself spends from (its fee account may be the same one). */
  readonly spendAccount?: string;
  /**
   * The slot the Review read the chain at: the transaction cannot be older. A lost Kora answer (ADR-0010) and an earlier preparation that may have landed
   * (KAN-20 C.4, MASTER-002 P04) are searched for from there. MASTER-003 P03: kept for every transaction; one stored before that has none.
   */
  readonly sinceSlot?: number;
  /** BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): a step FloFi Wallet signs as its own group: what its confirmation states (`solana-step.ts`). */
  readonly step?: SolanaStepFacts;
  /** KAN-20: a Batch Payment transaction's legs (one per payment, in manifest order; each its own run step). */
  readonly legs?: readonly SolanaBatchLeg[];
  /** KAN-20: a Batch Payment transaction's reviewed facts (the manifest hash binds chain, owner, asset and every payment in order). */
  readonly batch?: SolanaBatchFacts };
/**
 * KAN-20: one payment of an atomic Solana Batch Payment transaction. `spend` is what its run step spends (the payment itself; a created token account's
 * deposit is SOL the owner pays besides it, reconciled from the chain). `createDestination`: the recipient's token account is missing now and its
 * `CreateIdempotent` creates it (`accountCreationLamports`); `maximumAccountCreationLamports` is the deposit if it must be created when it runs.
 */
export type SolanaBatchLeg = { readonly stepIndex: number; readonly recipient: string; readonly amount: string; readonly spend: AssetAmountFact;
  readonly destinationAccount: string | null; readonly createDestination: boolean; readonly accountCreationLamports: string; readonly maximumAccountCreationLamports: string };
export type SolanaBatchFacts = { readonly format: 'flofi.solana-batch-group.v1'; readonly chain: string; readonly batchStep: number; readonly batchWorkflowHash: string;
  readonly manifestHash: string; readonly reviewCommitment: string; readonly asset: SolanaBatchPaymentReview['asset'];
  /** The token the legs move (program, mint, decimals) and the ONE owner account that pays the whole total; null for SOL. */
  readonly token: { readonly programId: string; readonly mint: string; readonly decimals: number; readonly sourceAccount: string } | null;
  readonly total: string; readonly computeUnitLimit: number; readonly computeUnitPrice: string; readonly estimatedFeeLamports: string;
  readonly accountCreationLamports: string; readonly maximumAccountCreationLamports: string; readonly maximumNetworkCostLamports: string; readonly requiredLamports: string;
  readonly transactionBytes: number; readonly accountCount: number; readonly atomic: true };
/**
 * KAN-20 (surfaces read it): what the owner reads about a prepared Solana Batch Payment group — one atomic transaction, its asset and total, the
 * network fee, the token-account deposits it charges now and at most, what the owner's SOL must cover, and its size. The Review's own shape.
 */
export type SolanaBatchGroupView = { readonly atomic: true; readonly asset: { readonly symbol: string; readonly decimals: number }; readonly total: string;
  readonly estimatedFeeLamports: string; readonly accountCreationLamports: string; readonly maximumAccountCreationLamports: string; readonly maximumNetworkCostLamports: string;
  readonly requiredLamports: string; readonly transactionBytes: number };
const SOLANA_BATCH_GROUP_FORMAT = 'flofi.solana-batch-group.v1';
/** KAN-20: whether a prepared group is a Solana Batch Payment: a sign-all group of exactly ONE transaction of kind BATCH_PAYMENT. */
export const isSolanaBatchPrepared = (prepared: Readonly<Record<string, unknown>> | null | undefined): boolean => prepared?.kind === 'SOLANA_SIGN_ALL'
  && Array.isArray(prepared.transactions) && prepared.transactions.length === 1 && (prepared.transactions[0] as Partial<SolanaGroupTx> | null)?.kind === 'BATCH_PAYMENT';
/** KAN-20: the owner's view of a prepared Solana Batch Payment group, or null (any other group, or a malformed artifact). */
export function solanaBatchView(prepared: Readonly<Record<string, unknown>> | null | undefined): SolanaBatchGroupView | null {
  if (!isSolanaBatchPrepared(prepared)) return null;
  const tx = (prepared!.transactions as readonly SolanaGroupTx[])[0]!, b = tx.batch;
  if (!b || b.format !== SOLANA_BATCH_GROUP_FORMAT || b.atomic !== true) return null;
  return { atomic: true, asset: { symbol: b.asset.symbol, decimals: b.asset.decimals }, total: b.total, estimatedFeeLamports: b.estimatedFeeLamports,
    accountCreationLamports: b.accountCreationLamports, maximumAccountCreationLamports: b.maximumAccountCreationLamports, maximumNetworkCostLamports: b.maximumNetworkCostLamports,
    requiredLamports: b.requiredLamports, transactionBytes: b.transactionBytes };
}
/**
 * KAN-20: the composition's Solana Batch Payment this group is, exactly (its legs are the group), null when the group holds no batch leg, or INVALID
 * when a batch overlaps the group without being exactly it (a batch is never prepared as separate transfers, nor merged with another step).
 */
function solanaBatchOf(composition: WorkflowComposition, g: Pick<GroupInput, 'stepFrom' | 'stepTo'>): NonNullable<WorkflowComposition['batches']>[number] | null | 'INVALID' {
  const overlapping = (composition.batches ?? []).filter(b => b.from <= g.stepTo && g.stepFrom <= b.to);
  if (!overlapping.length) return null;
  const b = overlapping[0]!;
  return overlapping.length === 1 && b.network === 'solana' && b.from === g.stepFrom && b.to === g.stepTo ? b : 'INVALID';
}
const BATCH_CHANGED = 'SOLANA_BATCH_PAYMENT_TRANSACTION_CHANGED';
/**
 * KAN-20: a stored Batch Payment transaction is exactly what was reviewed — the manifest re-derived from the STORED message with the closed decoder
 * (`decodeSolanaBatchPaymentMessage`) equals its legs (recipient, amount, token account, order), its asset and owner, its compute budget, and its
 * manifest hash; the message hash and unsigned bytes match. Throws SOLANA_BATCH_PAYMENT_TRANSACTION_CHANGED: a tampered artifact is never authorized.
 */
export function assertSolanaBatchArtifact(tx: SolanaGroupTx, owner: string): void {
  const b = tx.batch, legs = tx.legs, profile = b ? solanaTransferProfile(b.chain) : null;
  if (tx.kind !== 'BATCH_PAYMENT' || !b || b.format !== SOLANA_BATCH_GROUP_FORMAT || b.atomic !== true || !profile || !profile.realFunds || b.chain !== SOLANA_BATCH_PAYMENT.chain
    || !Array.isArray(legs) || legs.length < SOLANA_BATCH_PAYMENT.minimumRecipients || legs.length > SOLANA_BATCH_PAYMENT.maximumRecipients
    || tx.owner !== owner || b.computeUnitPrice !== profile.computeUnitPriceMicroLamports) throw new Error(BATCH_CHANGED);
  const native = b.asset.mint === null;
  if (native ? b.token !== null || b.asset.program !== 'native' || b.asset.decimals !== 9
    : !b.token || b.token.mint !== b.asset.mint || b.token.decimals !== b.asset.decimals || b.token.programId !== (b.asset.program === 'token-2022' ? profile.programs.token2022 : profile.programs.token))
    throw new Error(BATCH_CHANGED);
  let message: Uint8Array;
  try { message = fromBase64(tx.message); } catch { throw new Error(BATCH_CHANGED); }
  if (sha256Hex(message) !== tx.messageHash || toBase64(serializeTransaction(null, message)) !== tx.unsignedTransaction) throw new Error(BATCH_CHANGED);
  let decoded: ReturnType<typeof decodeSolanaBatchPaymentMessage>;
  try { decoded = decodeSolanaBatchPaymentMessage(message, { owner, profile, token: b.token, computeUnitPrice: b.computeUnitPrice }); } catch { throw new Error(BATCH_CHANGED); }
  const spendAsset = assetKey({ chain: b.chain, address: b.asset.mint ?? WSOL });
  if (decoded.computeUnitLimit !== b.computeUnitLimit || decoded.payments.length !== legs.length || legs.some((leg, i) => leg.stepIndex !== tx.stepIndex + i
    || leg.recipient !== decoded.payments[i]!.recipient || leg.amount !== decoded.payments[i]!.amount || leg.destinationAccount !== decoded.payments[i]!.destinationAccount
    || leg.spend.asset !== spendAsset || leg.spend.amount !== leg.amount)) throw new Error(BATCH_CHANGED);
  const total = legs.reduce((sum, leg) => sum + BigInt(leg.amount), 0n);
  if (total.toString() !== b.total || tx.spend.asset !== spendAsset || tx.spend.amount !== b.total) throw new Error(BATCH_CHANGED);
  const manifest = solanaBatchPaymentManifestHash({ chain: b.chain, owner, asset: { kind: native ? 'NATIVE' : 'SPL_TOKEN', mint: b.asset.mint, decimals: b.asset.decimals,
    program: b.asset.program }, payments: legs.map(leg => ({ recipient: leg.recipient, amount: leg.amount })) });
  if (manifest !== b.manifestHash) throw new Error(BATCH_CHANGED);
}
/** KAN-20: the signed bytes the owner's wallet returned for a Batch Payment transaction (exact, or with verified Lighthouse assertions only). */
function verifiedBatchSignature(tx: SolanaGroupTx, owner: string, signed: unknown): { signature: string; transaction: string; walletGuard?: SolanaWalletGuard } {
  assertSolanaBatchArtifact(tx, owner);
  const verified = verifySignedSolanaBatchPayment({ message: tx.message, owner }, signed);
  return { signature: verified.signature, transaction: verified.transaction, ...verified.walletGuard ? { walletGuard: verified.walletGuard } : {} };
}
/**
 * KAN-20 (C.4, pure): before an AUTHORIZED Batch Payment group is submitted, the stored artifact is re-derived from its message and the recorded signed
 * bytes are re-verified against it (owner signature, exact bytes or verified Lighthouse assertions, at most 1,232 bytes, the recorded signature).
 * Null when it holds, else SOLANA_BATCH_PAYMENT_TRANSACTION_CHANGED: nothing is ever sent for an artifact that no longer matches what was reviewed.
 */
export function solanaBatchAuthorizationRefusal(prepared: Readonly<Record<string, unknown>>, authorization: Readonly<Record<string, unknown>>): string | null {
  if (!isSolanaBatchPrepared(prepared)) return null;
  const tx = (prepared.transactions as readonly SolanaGroupTx[])[0]!, signed = authorization.transactions as readonly { signature?: unknown; transaction?: unknown }[] | undefined;
  if (!Array.isArray(signed) || signed.length !== 1 || typeof prepared.owner !== 'string') return BATCH_CHANGED;
  try {
    const again = verifiedBatchSignature(tx, prepared.owner, signed[0]!.transaction);
    return again.signature === signed[0]!.signature && again.transaction === signed[0]!.transaction ? null : BATCH_CHANGED;
  } catch { return BATCH_CHANGED; }
}
/**
 * KAN-20 (core 4.4): whether a second answer for an already answered Batch Payment group signs the SAME message as the recorded one. Phantom's
 * Lighthouse assertions differ per prompt, so a second prompt yields different valid bytes; only the first answer is ever recorded or sent.
 */
export function sameSolanaBatchAnswer(prepared: Prepared, authorization: Readonly<Record<string, unknown>>, answer: OwnerAnswer, owner: string): Result<boolean> {
  if (answer.kind !== 'SOLANA_SIGN_ALL' || !isSolanaBatchPrepared(prepared)) return no('USER_FUNDED_AUTHORIZATION_KIND_MISMATCH');
  if (!Array.isArray(answer.transactions) || answer.transactions.length !== 1) return no('SOLANA_SIGNED_COUNT_MISMATCH');
  const tx = (prepared.transactions as readonly SolanaGroupTx[])[0]!;
  const recorded = (authorization.transactions as readonly { transaction?: unknown }[] | undefined)?.[0]?.transaction;
  let next: { transaction: string };
  try { next = verifiedBatchSignature(tx, owner, answer.transactions[0]); } catch (cause) { return no(codeOf(cause, 'SOLANA_SIGNATURE_INVALID'), tx.stepIndex); }
  const messageHash = (wire: unknown) => { try { return sha256Hex(parseTransaction(fromBase64(wire, 2048)).message); } catch { return null; } };
  const before = messageHash(recorded);
  return ok(before !== null && before === messageHash(next.transaction));
}
/**
 * ADR-0010 §2 per execution group: the native group exactly as before; only when a member failed for lack of SOL (and Kora is configured), every
 * member with the Kora fee payer — then only if the group's native worst case provably exceeds the owner's SOL, all members repay in ONE fee
 * token, and the owner's fee account covers every quoted fee plus the group's own spends from that account.
 */
async function prepareSolanaSignAll(deps: UserFundedDeps, composition: WorkflowComposition, requirement: WorkflowRequirement, g: GroupInput): Promise<Result<Prepared>> {
  // KAN-20: a Solana Batch Payment is native SOL only (its fee and every deposit in the owner's SOL): Pimlico's Kora is never tried for it.
  if (solanaBatchOf(composition, g) !== null) return buildSolanaGroup(deps, composition, requirement, g, null);
  const native = await buildSolanaGroup(deps, composition, requirement, g, null);
  if (native.ok || !deps.kora || !deps.solana || !isSolanaNativeFeeShortfall(new Error(native.code))) return native;
  const kora = await buildSolanaGroup(deps, composition, requirement, g, deps.kora);
  if (!kora.ok) return /^KORA_/.test(kora.code) && kora.code !== 'KORA_NATIVE_COVERS' ? kora : native;
  const txs = kora.value.transactions as readonly SolanaGroupTx[], terms = txs.map(x => x.gas!);
  const token = terms[0]!.token, feeAccount = terms[0]!.feeAccount, last = txs.at(-1)!.stepIndex;
  if (terms.some(t => t.token.mint !== token.mint)) return no('KORA_GROUP_FEE_TOKEN_MIXED', last);
  let read: Awaited<ReturnType<typeof readSolanaAccounts>>;
  try { read = await readSolanaAccounts(deps.solana, [g.feePayer, feeAccount]); } catch { return no('USER_FUNDED_SOLANA_RPC_UNAVAILABLE', last); }
  // The policy for the group: the owner's SOL must not cover the members' native worst case together (otherwise native, with its own error).
  if ((read.accounts[0]?.lamports ?? 0n) >= terms.reduce((sum, t) => sum + BigInt(t.nativeWorstCaseLamports), 0n)) return native;
  const balance = (() => { const a = read.accounts[1]; if (!a || a.owner !== KORA_TOKEN_PROGRAM || a.data.length !== 165) return 0n;
    const t = decodeTokenAccount(a.data); return t.owner === g.feePayer && t.mint === token.mint ? t.amount : 0n; })();
  const required = terms.reduce((sum, t) => sum + BigInt(t.amount), 0n) + txs.reduce((sum, x) => sum + (x.spendAccount === feeAccount ? BigInt(x.spend.amount) : 0n), 0n);
  if (balance < required) return no('KORA_FEE_TOKEN_BALANCE_INSUFFICIENT', last);
  return ok({ ...kora.value, fee: { payer: g.feePayer, unit: 'token', maxCost: terms.reduce((sum, t) => sum + BigInt(t.amount), 0n).toString(), estimated: false,
    mechanism: KORA_MECHANISM, token: { mint: token.mint, symbol: token.symbol, decimals: token.decimals }, relayer: terms[0]!.feePayer, payee: terms[0]!.paymentAddress } });
}
/** ADR-0010 §4: whether a prepared group is a Kora group (its transactions' fees fronted by Pimlico's Kora fee payer). */
export const isKoraGroup = (prepared: Readonly<Record<string, unknown>> | null): boolean => prepared?.kind === 'SOLANA_SIGN_ALL' && Array.isArray(prepared.transactions)
  && (prepared.transactions as readonly Partial<SolanaGroupTx>[]).some(x => Boolean(x?.gas));
/**
 * ADR-0010 §2 at authorization, for a Kora group: does the owner's SOL now cover the members' native worst case together (the same test that chose
 * Kora at preparation)? True: the policy would now pick native gas — the owner reviews again. Null: unreadable (nothing is decided).
 */
export async function koraGroupNativeCovers(deps: Pick<UserFundedDeps, 'solana'>, prepared: Readonly<Record<string, unknown>>): Promise<boolean | null> {
  const txs = prepared.transactions as readonly SolanaGroupTx[], owner = String(prepared.owner ?? '');
  if (!deps.solana || !txs.every(x => x.gas && /^(0|[1-9][0-9]{0,19})$/.test(x.gas.nativeWorstCaseLamports))) return null;
  let read: Awaited<ReturnType<typeof readSolanaAccounts>>;
  try { read = await readSolanaAccounts(deps.solana, [owner]); } catch { return null; }
  return (read.accounts[0]?.lamports ?? 0n) >= txs.reduce((sum, x) => sum + BigInt(x.gas!.nativeWorstCaseLamports), 0n);
}
async function buildSolanaGroup(deps: UserFundedDeps, composition: WorkflowComposition, requirement: WorkflowRequirement, g: GroupInput, kora: KoraGas | null): Promise<Result<Prepared>> {
  if (!deps.solana) return no('USER_FUNDED_SOLANA_RPC_UNAVAILABLE');
  const batch = solanaBatchOf(composition, g);
  if (batch === 'INVALID') return no('SOLANA_BATCH_PAYMENT_GROUP_INVALID', g.stepFrom);
  if (batch) return buildSolanaBatchGroup(deps, composition, g, batch, kora, deps.solana);
  const txs: SolanaGroupTx[] = [];
  // MASTER-002 (P04): FloFi Wallet's one-step group carries what its confirmation states.
  const own = g.wallet === 'FLOFI_WALLET' && g.stepFrom === g.stepTo;
  for (let index = g.stepFrom; index <= g.stepTo; index++) {
    const step = requirement.steps[index]!;
    // The compiler's builders take the canonical workflow as a plain (mutable-typed) value; it is never modified.
    const workflow = composition.steps[index]!.workflow as unknown as Parameters<typeof simulateSolanaTransfer>[0];
    // Independent steps only: a step bound to an earlier step of this group could not be simulated before that step lands (it is cut off by the planner).
    if (requirement.bindings.some(b => b.step === index && b.amountFrom >= g.stepFrom)) return no('SOLANA_GROUP_STEP_DEPENDENT', index);
    try {
      const now = deps.now().getTime();
      if (step.action === 'transfer') {
        const review: SolanaTransferReview = kora ? await simulateKoraSolanaTransfer(workflow, g.feePayer, deps.solana, kora.port, now, { groupShortfall: true })
          : await simulateSolanaTransfer(workflow, g.feePayer, deps.solana, now);
        txs.push({ stepIndex: index, kind: 'TRANSFER', owner: review.owner, message: review.message, messageHash: review.messageHash, unsignedTransaction: review.unsignedTransaction,
          lookupTables: {}, lastValidBlockHeight: review.lastValidBlockHeight, estimatedFeeLamports: review.estimatedFeeLamports,
          spend: { asset: assetKey({ chain: step.chain, address: review.asset.mint ?? WSOL }), amount: review.amount }, minimumOut: null,
          maximumNetworkCostLamports: review.maximumNetworkCostLamports, ...review.gas ? { gas: review.gas, spendAccount: review.token?.sourceAccount ?? '' } : {},
          sinceSlot: review.simulationResult.slot, ...own ? { step: transferStepFacts(review) } : {} });
      } else if (step.action === 'swap') {
        if (!deps.jupiter) return no('JUPITER_UNAVAILABLE', index);
        const review: JupiterReview = kora ? await simulateKoraJupiterSwap(workflow, g.feePayer, deps.jupiter, deps.solana, kora.port, now, { groupShortfall: true })
          : await simulateJupiterSwap(workflow, g.feePayer, deps.jupiter, deps.solana, now);
        const r = review as unknown as { lookupTables?: LookupTables; maximumNetworkCostLamports?: string | bigint;
          quote: { inputMint: string; outputMint: string; inAmount: string; otherAmountThreshold: string } };
        txs.push({ stepIndex: index, kind: 'JUPITER', owner: review.owner, message: review.message, messageHash: review.messageHash, unsignedTransaction: review.unsignedTransaction,
          lookupTables: r.lookupTables ?? {}, lastValidBlockHeight: review.lastValidBlockHeight, estimatedFeeLamports: review.estimatedFeeLamports,
          spend: { asset: assetKey({ chain: step.chain, address: r.quote.inputMint }), amount: r.quote.inAmount },
          minimumOut: { asset: assetKey({ chain: step.chain, address: r.quote.outputMint }), amount: r.quote.otherAmountThreshold },
          ...r.maximumNetworkCostLamports !== undefined ? { maximumNetworkCostLamports: String(r.maximumNetworkCostLamports) } : {},
          ...review.gas ? { gas: review.gas, spendAccount: review.inspection.ownerInputAccount } : {},
          sinceSlot: review.simulationResult.slot, ...own ? { step: swapStepFacts(review) } : {} });
      } else return no(`USER_FUNDED_ACTION_NOT_BUILDABLE:${step.action.toUpperCase()}`, index);
    } catch (cause) { return no(codeOf(cause, 'SIMULATION_FAILED'), index); }
    const last = txs.at(-1)!, feePayer = parseMessageV0(fromBase64(last.message)).staticKeys[0] ?? '';
    // S1: the fee payer of every transaction (static key 0 of its message) is the owner — or, ADR-0010, the pinned Kora signer the owner repays.
    assertUserFundedSubmission({ kind: 'SOLANA_TRANSACTION', feePayer, ownerWallet: g.feePayer, ...last.gas && kora ? { tokenFee: { mechanism: KORA_MECHANISM,
      relayer: last.gas.feePayer, pinnedRelayers: [kora.feePayer], token: last.gas.token.mint, amount: last.gas.amount } } : {} });
    // MASTER-002 (P04): checked exactly as the signing gate will check it: words FloFi could not prove from the bytes are never stored.
    if (own) try { assertSolanaStepArtifact(last, g.feePayer); } catch (cause) { return no(codeOf(cause, 'SOLANA_STEP_TRANSACTION_CHANGED'), index); }
  }
  // Two byte-identical messages would carry one signature: the chain runs it once while reconciliation would count it twice.
  if (new Set(txs.map(x => x.messageHash)).size !== txs.length) return no('SOLANA_GROUP_DUPLICATE_TRANSACTION', txs.at(-1)!.stepIndex);
  // P0 universal execution: the ceiling the owner reads is every network fee PLUS the refundable account-creation deposits (recipient or output
  // token accounts) the transactions may charge, never the fees alone.
  const fee = txs.reduce((sum, x) => sum + BigInt(x.maximumNetworkCostLamports ?? x.estimatedFeeLamports), 0n);
  return ok({ kind: 'SOLANA_SIGN_ALL', owner: g.feePayer, transactions: txs, fee: { payer: g.feePayer, unit: 'lamports', maxCost: fee.toString(), estimated: true },
    lastValidBlockHeight: Math.min(...txs.map(x => x.lastValidBlockHeight)) });
}

/** A shortfall the batch compiler reported (`SolanaBatchPaymentShortfall`), as the shared native-fee evidence in lamports; null when malformed. */
function solanaBatchShortfall(owner: string, cause: unknown): NativeFeeShortfall | null {
  const c = cause && typeof cause === 'object' ? cause as Record<string, unknown> : null, units = /^(0|[1-9][0-9]{0,30})$/;
  const keys = ['balance', 'maxFee', 'nativeSpend', 'required', 'shortfall', 'deposits', 'reserve'] as const;
  if (!c || c.unit !== 'lamports' || keys.some(k => typeof c[k] !== 'string' || !units.test(c[k] as string))) return null;
  return { kind: 'NATIVE_FEE_SHORTFALL', chainId: SOLANA_BATCH_PAYMENT.chain, owner, unit: 'lamports', balance: c.balance as string, maxFee: c.maxFee as string,
    nativeSpend: c.nativeSpend as string, required: c.required as string, shortfall: c.shortfall as string, deposits: c.deposits as string, reserve: c.reserve as string };
}
/**
 * KAN-20 (core 4.2): a Solana Batch Payment group is ONE atomic v0 transaction of every leg, simulated and reviewed by the batch compiler from the
 * batch's own semantic workflow (its manifest). Every leg FloFi composed for the run (bound legs re-composed with their reconciled share) must be
 * exactly that manifest's line — same recipient, amount and asset, in order — and a bound leg must spend exactly its amount from a producer before
 * the group; anything else is refused before anything is simulated or handed to the wallet. Never Kora, never split, never re-amounted.
 */
async function buildSolanaBatchGroup(deps: UserFundedDeps, composition: WorkflowComposition, g: GroupInput, batch: NonNullable<WorkflowComposition['batches']>[number],
  kora: KoraGas | null, rpc: SolanaRpc): Promise<Result<Prepared>> {
  if (kora !== null) return no('SOLANA_BATCH_PAYMENT_KORA_UNSUPPORTED', g.stepFrom);
  const node = batch.composition.workflow.nodes.find(n => isSolanaBatchPaymentNode(n));
  if (!node || batch.composition.workflow.nodes.length !== 1) return no('SOLANA_BATCH_PAYMENT_GROUP_INVALID', g.stepFrom);
  let fields: SolanaBatchPaymentFields;
  try { fields = readSolanaBatchPaymentNode(node as Parameters<typeof readSolanaBatchPaymentNode>[0]); } catch { return no('SOLANA_BATCH_PAYMENT_GROUP_INVALID', g.stepFrom); }
  if (fields.chain !== g.chain || fields.payments.length !== g.stepTo - g.stepFrom + 1) return no('SOLANA_BATCH_PAYMENT_LEG_MISMATCH', g.stepFrom);
  for (const [i, line] of fields.payments.entries()) {
    const index = g.stepFrom + i, nodes = composition.steps[index]?.workflow.nodes ?? [];
    const leg = nodes.length === 1 && isSolanaTransferNode(nodes[0]!) ? (() => { try { return readSolanaTransferNode(nodes[0] as Parameters<typeof readSolanaTransferNode>[0]); } catch { return null; } })() : null;
    const token = fields.asset.kind === 'SPL_TOKEN' ? fields.asset : null;
    if (!leg || leg.chain !== fields.chain || leg.recipient !== line.recipient || leg.amount !== line.amount || (leg.token === null) !== (token === null)
      || token && (leg.token!.mint !== token.mint || leg.token!.decimals !== token.decimals || leg.token!.program !== token.program)) return no('SOLANA_BATCH_PAYMENT_LEG_MISMATCH', index);
  }
  // A bound leg spends exactly its own amount (never less) from what a step BEFORE the batch delivered; FloFi resolved it from reconciled facts.
  const unexact = composition.bindings.find(b => b.step >= g.stepFrom && b.step <= g.stepTo && (b.exact !== true || b.amountFrom >= g.stepFrom));
  if (unexact) return no('SOLANA_BATCH_PAYMENT_BINDING_NOT_EXACT', unexact.step);
  let review: SolanaBatchPaymentReview;
  try {
    review = await simulateSolanaBatchPayment(batch.composition.workflow as unknown as Parameters<typeof simulateSolanaBatchPayment>[0], g.feePayer, rpc, deps.now().getTime());
  } catch (cause) {
    const code = codeOf(cause, 'SIMULATION_FAILED'), detail = cause instanceof Error ? cause.cause as { recipient?: unknown } | undefined : undefined;
    const stepIndex = Number.isSafeInteger(detail?.recipient) && (detail!.recipient as number) >= 0 && (detail!.recipient as number) < fields.payments.length
      ? g.stepFrom + (detail!.recipient as number) : g.stepFrom;
    const evidence = code === 'SOLANA_BATCH_PAYMENT_INSUFFICIENT_SOL' ? solanaBatchShortfall(g.feePayer, detail) : null;
    return evidence ? { ok: false, code, stepIndex, evidence } : no(code, stepIndex);
  }
  // The reviewed manifest is the batch's, line for line (the simulation read it from the batch's own workflow).
  if (review.payments.length !== fields.payments.length || review.payments.some((p, i) => p.recipient !== fields.payments[i]!.recipient || p.amount !== fields.payments[i]!.amount))
    return no('SOLANA_BATCH_PAYMENT_LEG_MISMATCH', g.stepFrom);
  const spendAsset = assetKey({ chain: g.chain, address: review.asset.mint ?? WSOL });
  const legs: SolanaBatchLeg[] = review.payments.map((p, i) => ({ stepIndex: g.stepFrom + i, recipient: p.recipient, amount: p.amount, spend: { asset: spendAsset, amount: p.amount },
    destinationAccount: p.destinationAccount, createDestination: p.createDestination, accountCreationLamports: p.accountCreationLamports,
    maximumAccountCreationLamports: p.maximumAccountCreationLamports }));
  const tx: SolanaGroupTx = { stepIndex: g.stepFrom, kind: 'BATCH_PAYMENT', owner: review.owner, message: review.message, messageHash: review.messageHash,
    unsignedTransaction: review.unsignedTransaction, lookupTables: {}, lastValidBlockHeight: review.lastValidBlockHeight, estimatedFeeLamports: review.estimatedFeeLamports,
    spend: { asset: spendAsset, amount: review.total }, minimumOut: null, maximumNetworkCostLamports: review.maximumNetworkCostLamports,
    // C.4 (H3): the slot the Review read the chain at; an earlier copy of this message cannot have landed before it.
    sinceSlot: review.state.slot, legs,
    batch: { format: SOLANA_BATCH_GROUP_FORMAT, chain: review.chain, batchStep: batch.step, batchWorkflowHash: batch.composition.workflowHash, manifestHash: review.manifestHash,
      reviewCommitment: review.commitment, asset: review.asset, token: review.token ? { programId: review.token.programId, mint: review.token.mint, decimals: review.token.decimals,
        sourceAccount: review.token.sourceAccount } : null, total: review.total, computeUnitLimit: review.computeUnitLimit, computeUnitPrice: review.computeUnitPrice,
      estimatedFeeLamports: review.estimatedFeeLamports, accountCreationLamports: review.accountCreationLamports, maximumAccountCreationLamports: review.maximumAccountCreationLamports,
      maximumNetworkCostLamports: review.maximumNetworkCostLamports, requiredLamports: review.requiredLamports, transactionBytes: review.transactionBytes,
      accountCount: review.accountCount, atomic: true } };
  // The artifact FloFi stores is checked exactly as it will be at authorization (a mismatch here is FloFi's own defect: refused, never stored).
  try { assertSolanaBatchArtifact(tx, g.feePayer); } catch (cause) { return no(codeOf(cause, BATCH_CHANGED), g.stepFrom); }
  // S1: the fee payer of the transaction (static key 0 of its message) is the owner, the only signer.
  assertUserFundedSubmission({ kind: 'SOLANA_TRANSACTION', feePayer: parseMessageV0(fromBase64(tx.message)).staticKeys[0] ?? '', ownerWallet: g.feePayer });
  return ok({ kind: 'SOLANA_SIGN_ALL', owner: g.feePayer, transactions: [tx], atomic: true,
    fee: { payer: g.feePayer, unit: 'lamports', maxCost: review.maximumNetworkCostLamports, estimated: true }, lastValidBlockHeight: review.lastValidBlockHeight });
}

/** Builds what the owner signs for one group, from fresh chain facts. `guaranteed`: outputs fixed before this group (a bridge's signed minimum). */
export async function prepareGroup(deps: UserFundedDeps, composition: WorkflowComposition, requirement: WorkflowRequirement, g: GroupInput,
  options: { readonly guaranteed?: ReadonlyMap<number, AssetAmountFact>; readonly delayed?: boolean } = {}): Promise<Result<{ readonly prepared: Prepared; readonly validUntil: Date }>> {
  const now = deps.now().getTime(), guaranteed = options.guaranteed ?? new Map();
  try {
    assertExecutionEnabled();
    let r: Result<Prepared>;
    // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the group's platform fee decision (EVM batches only; every other strategy is several transactions).
    const fee = deps.platformFee && (g.strategy === 'EVM_WALLET_BATCH' || g.strategy === 'EVM_USER_OPERATION')
      ? await deps.platformFee({ composition, requirement, group: g }) : null;
    const flofiPayment = g.strategy === 'EVM_USER_OPERATION' && g.wallet === 'FLOFI_WALLET' && options.delayed !== true && hasBatchPayment(requirement, g);
    if (g.strategy === 'EVM_WALLET_BATCH') r = await prepareWalletBatch(deps, requirement, g, guaranteed, { fee });
    else if (flofiPayment) {
      // MASTER-002 (P01): planned as one operation while the address was plain (or its code could not be read), and a reviewed smart account by now: another
      // payment of this run, or another run, upgraded it. It sends its own batch, exactly as if it had been planned so. Only the chain decides this. Short
      // of ETH, Circle's operation carries the payment as before, and where that cannot either, the missing ETH is the reason (it may be added).
      // MASTER-003 (P02): a plain address comes first through its own transaction too, which upgrades it (`offersFirstBatch`). Short of ETH, or where that cannot be
      // shown to work, Circle's operation or the bundler's first use carries the payment, exactly as before.
      const own = await batchesForItself(deps, requirement, g) ? await prepareWalletBatch(deps, requirement, { ...g, strategy: 'EVM_WALLET_BATCH', tokenGas: false }, guaranteed, { fee }) : null;
      const unavailable = own !== null && !own.ok && own.code === FIRST_BATCH_UNAVAILABLE;
      const operation = !own || unavailable || !own.ok && own.code === 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE' ? await prepareFloFiWalletPayment(deps, requirement, g, guaranteed, fee) : null;
      r = operation && (operation.ok || !own || unavailable) ? operation : own!;
      // Why Circle could not take the fee in USDC instead, beside the ETH that is missing.
      if (!r.ok && operation && !operation.ok && operation.code.startsWith('CIRCLE_') && r !== operation) r = withUnavailable(r, [{ mechanism: 'CIRCLE_USDC_PAYMASTER', code: operation.code.split(':')[0]! }]);
    }
    else if (g.strategy === 'EVM_USER_OPERATION') r = await prepareUserOperation(deps, requirement, g, guaranteed, options.delayed === true, fee);
    else if (g.strategy === 'SOLANA_SIGN_ALL') r = await prepareSolanaSignAll(deps, composition, requirement, g);
    else if (g.strategy === 'EVM_OWNER_STEP') r = await prepareFloFiWalletCircle(deps, requirement, g, guaranteed);
    else return no('USER_FUNDED_GROUP_NOT_PREPARABLE');
    if (!r.ok) return r;
    assertExecutionEnabled();
    // Wallet batches and Solana transactions are honoured for a short window (quotes, recent blockhash); a user operation is bound by its nonce and the run.
    // A Solana group's window is its blockhash lifetime MINUS the send budget it needs before its first transaction (`solanaSendBudget`):
    // signatures arriving later are refused at authorization (USER_FUNDED_PREPARED_EXPIRED; the owner prepares again from a fresh blockhash)
    // instead of being accepted and then blocked, unsent, for lack of budget.
    // ADR-0010: a Circle-paid operation is a due group's, bound to fresh quotes, a price and its swaps' on-chain deadline: a short window, inside it.
    // MASTER-002 (P02): so is a first use paid in ETH.
    const validUntil = new Date(stagedFactsOf(r.value) ? now + CIRCLE_PREPARED_TTL_MS : g.strategy === 'EVM_USER_OPERATION' && r.value.kind !== 'EVM_WALLET_BATCH' ? now + 24 * 3_600_000
      : g.strategy === 'SOLANA_SIGN_ALL' ? now + solanaPreparedTtlMs((r.value.transactions as readonly unknown[]).length) : now + EVM_PREPARED_TTL_MS);
    return ok({ prepared: { ...r.value, preparedAt: new Date(now).toISOString() }, validUntil });
  } catch (cause) { return no(codeOf(cause, 'USER_FUNDED_PREPARE_FAILED')); }
}

// ── Authorization (what the owner's wallet returned) ──────────────────────────────────────────────────────────────────────
export type { OwnerAnswer } from '../workflow-runs/execution-groups.ts';
/** Verifies the owner's answer against the frozen prepared artifact (never against anything the browser sends back as "the artifact"). */
export function authorizeGroup(prepared: Prepared, answer: OwnerAnswer, owner: string, now: Date): Result<Readonly<Record<string, unknown>>> {
  if (answer.kind !== prepared.kind) return no('USER_FUNDED_AUTHORIZATION_KIND_MISMATCH');
  // An EIP-5792 answer reports a batch the wallet may already have sent. Keep accepting it so existing work can reconcile.
  const paused = executionRefusal();
  if (paused && answer.kind !== 'EVM_WALLET_BATCH') return no(paused);
  const at = now.toISOString();
  if (answer.kind === 'EVM_WALLET_BATCH') {
    try { return ok({ kind: answer.kind, batchId: eip5792.sendCallsId(answer.batchId), at }); } catch { return no('EIP5792_RESPONSE_INVALID'); }
  }
  const staged = answer.kind === 'EVM_USER_OPERATION' ? stagedFactsOf(prepared) : null;
  if (answer.kind === 'EVM_USER_OPERATION' && staged) {
    // MASTER-002 (P02): a first use paid in ETH, only once its upgrade was agreed to and signed.
    // ADR-0010: a Circle-paid operation — only once its permit was signed and verified (stage OPERATION), and only the owner's signature of exactly
    // the operation rebuilt from those facts, in the account's own scheme (the DeleGator's domain on v0.7, the EntryPoint's typed hash on v0.8).
    const checked = (isFirstUse(staged) ? authorizeFirstUseOperation : authorizeCircleOperation)(prepared, answer.signature, owner);
    if (!checked.ok) return no(checked.code);
    return ok({ kind: answer.kind, signature: answer.signature.toLowerCase(), signer: owner.toLowerCase(), at });
  }
  if (answer.kind === 'EVM_USER_OPERATION') {
    const op = opOf(prepared.op as SerialOp), chainId = Number(prepared.chainId);
    if (typeof answer.signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(answer.signature)) return no('USER_OPERATION_SIGNATURE_INVALID');
    // The delegator account accepts only its own EOA's signature over its EIP-712 digest: anything else would fail on chain (S6: exact op).
    if (!erc4337.verifyOwnerUserOpSignature(chainId, op, answer.signature) || op.sender.toLowerCase() !== owner.toLowerCase()) return no('USER_OPERATION_SIGNER_MISMATCH');
    return ok({ kind: answer.kind, signature: answer.signature.toLowerCase(), signer: owner.toLowerCase(), at });
  }
  const txs = prepared.transactions as readonly SolanaGroupTx[];
  if (!Array.isArray(answer.transactions) || answer.transactions.length !== txs.length) return no('SOLANA_SIGNED_COUNT_MISMATCH');
  const signed: { signature: string; transaction: string; kora?: true; walletGuard?: SolanaWalletGuard }[] = [];
  for (const [i, tx] of txs.entries()) {
    try {
      // KAN-20: a Batch Payment transaction is authorized only while its stored artifact still decodes to exactly its reviewed manifest, and only with
      // the owner's signature of exactly that message (or it plus verified Lighthouse assertions; the guard is kept as evidence).
      if (tx.kind === 'BATCH_PAYMENT') { signed.push(verifiedBatchSignature(tx, owner, answer.transactions[i])); continue; }
      // ADR-0010: a Kora transaction needs Kora's empty slot 0, the owner's signature in slot 1 and the reviewed payment (K1 on the exact bytes).
      const review = { message: tx.message, owner, lookupTables: tx.lookupTables, ...tx.gas ? { gas: tx.gas } : {} };
      const verified = tx.kind === 'TRANSFER' ? verifySignedSolanaTransfer(review, answer.transactions[i]) : verifySignedJupiterTransaction(review as unknown as JupiterReview, answer.transactions[i]);
      // A wallet guard (Lighthouse) may append assertions; the signed message must still be the reviewed one or the verifier refused above.
      signed.push({ signature: verified.signature, transaction: verified.transaction, ...tx.gas ? { kora: true as const } : {} });
    } catch (cause) { return no(codeOf(cause, 'SOLANA_SIGNATURE_INVALID'), tx.stepIndex); }
  }
  return ok({ kind: answer.kind, transactions: signed, at });
}

// ── Submission ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Due-time simulation of an AUTHORIZED user operation, BEFORE anything is relayed: the bundler validates and simulates the exact signed
 * operation, and what it needs must fit the gas words the owner signed (they cannot change without a new signature). A refusal here sends
 * nothing and costs the owner nothing. Returns the submission record to write (the EntryPoint hash is FloFi's own computation).
 */
export async function checkUserOperation(deps: UserFundedDeps, prepared: Prepared, authorization: Readonly<Record<string, unknown>>, owner: string): Promise<Result<Readonly<Record<string, unknown>>>> {
  const chain = `eip155:${String(prepared.chainId)}`, bundler = deps.bundler(chain);
  if (!bundler) return no('USER_OPERATION_BUNDLER_UNAVAILABLE');
  if (circleFactsOf(prepared)) return checkCircleOperation(deps, prepared, authorization, owner);
  if (firstUseFactsOf(prepared)) return checkFirstUseOperation(deps, prepared, authorization, owner);
  const op = opOf(prepared.op as SerialOp, String(authorization.signature));
  assertUserFundedSubmission({ kind: 'EVM_USER_OPERATION', feePayer: op.sender, ownerWallet: owner, sponsorship: op.paymasterAndData });
  try {
    const need = await bundler.estimate(op);
    const [verificationGasLimit, callGasLimit] = erc4337.unpackUints(op.accountGasLimits);
    if (need.verificationGasLimit > verificationGasLimit || need.callGasLimit > callGasLimit || need.preVerificationGas > op.preVerificationGas)
      return no('USER_OPERATION_GAS_LIMIT_TOO_LOW');
  } catch (cause) { return no(codeOf(cause, 'USER_OPERATION_REJECTED')); }
  return ok({ kind: 'EVM_USER_OPERATION', userOpHash: erc4337.userOpHash(op, Number(prepared.chainId)), hashes: [], submittedAt: deps.now().toISOString() });
}
/**
 * ADR-0010: the due-time check of a Circle-paid operation, before anything is relayed: the operation rebuilt from its verified facts, S1 with the
 * token-fee claim, the permit nonce still the owner's current one (CIRCLE_PERMIT_EXPIRED otherwise), then the bundler's simulation of the exact
 * signed operation within every signed limit (the paymaster's included). The submission record names its EntryPoint.
 */
async function checkCircleOperation(deps: UserFundedDeps, prepared: Prepared, authorization: Readonly<Record<string, unknown>>, owner: string): Promise<Result<Readonly<Record<string, unknown>>>> {
  // Review C2: never handed to a bundler at or after its calls' deadline minus the margin (it would revert, and the owner would still pay in USDC).
  if (!circleRelayOpen(prepared, deps.now())) return no('CIRCLE_OPERATION_DEADLINE_PASSED');
  const bundler = deps.bundler(`eip155:${String(prepared.chainId)}`);
  if (!bundler?.estimateCircle) return no('USER_OPERATION_BUNDLER_UNAVAILABLE');
  let op: erc4337.PackedUserOperation;
  try { op = preparedOperation(prepared, String(authorization.signature)).op; } catch (cause) { return no(codeOf(cause, 'CIRCLE_OPERATION_INVALID')); }
  const checked = await checkCircleSubmission(deps, prepared, op, owner);
  if (!checked.ok) return no(checked.code);
  const c = checked.value.facts, send = checked.value.send;
  try {
    // Owner requirement: an upgrade is simulated with the owner's own authorization (checked to still apply by `checkCircleSubmission`) — or,
    // final review (P3), with the marker alone when the account is already delegated to exactly its delegate.
    const need = await bundler.estimateCircle(op, c.entryPoint, send.auth, send.upgrade);
    const [verificationGasLimit, callGasLimit] = erc4337.unpackUints(op.accountGasLimits), pm = erc4337.unpackPaymasterAndData(op.paymasterAndData)!;
    if (need.verificationGasLimit > verificationGasLimit || need.callGasLimit > callGasLimit || need.preVerificationGas > op.preVerificationGas
      || need.paymasterVerificationGasLimit > pm.verificationGasLimit || need.paymasterPostOpGasLimit > pm.postOpGasLimit) return no('USER_OPERATION_GAS_LIMIT_TOO_LOW');
  } catch (cause) { return no(codeOf(cause, 'USER_OPERATION_REJECTED')); }
  return ok({ kind: 'EVM_USER_OPERATION', userOpHash: circleUserOpHash(c, Number(prepared.chainId), op), entryPoint: c.entryPoint, hashes: [],
    submittedAt: deps.now().toISOString() });
}
/**
 * MASTER-002 (P02): the due-time check of a first use paid in ETH, before anything is relayed: Circle's order, without its permit. The operation rebuilt
 * from its facts, no sponsorship, the owner's ETH and the upgrade read again, then the bundler's simulation inside every signed limit.
 */
async function checkFirstUseOperation(deps: UserFundedDeps, prepared: Prepared, authorization: Readonly<Record<string, unknown>>, owner: string): Promise<Result<Readonly<Record<string, unknown>>>> {
  if (!circleRelayOpen(prepared, deps.now())) return no('FIRST_USE_DEADLINE_PASSED');
  const bundler = deps.bundler(`eip155:${String(prepared.chainId)}`);
  if (!bundler?.estimateFirstUse) return no('USER_OPERATION_BUNDLER_UNAVAILABLE');
  let op: erc4337.PackedUserOperation;
  try { op = preparedOperation(prepared, String(authorization.signature)).op; } catch (cause) { return no(codeOf(cause, 'CIRCLE_OPERATION_INVALID')); }
  const checked = await checkFirstUseSubmission(deps, prepared, op, owner);
  if (!checked.ok) return no(checked.code);
  const { facts, send } = checked.value;
  try {
    const need = await bundler.estimateFirstUse(op, send.auth, send.upgrade), [verificationGasLimit, callGasLimit] = erc4337.unpackUints(op.accountGasLimits);
    if (need.verificationGasLimit > verificationGasLimit || need.callGasLimit > callGasLimit || need.preVerificationGas > op.preVerificationGas) return no('USER_OPERATION_GAS_LIMIT_TOO_LOW');
  } catch (cause) { return no(codeOf(cause, 'USER_OPERATION_REJECTED')); }
  return ok({ kind: 'EVM_USER_OPERATION', userOpHash: circleUserOpHash(facts, Number(prepared.chainId), op), entryPoint: facts.entryPoint, hashes: [], submittedAt: deps.now().toISOString() });
}
/**
 * Relays the owner-signed operation to the bundler. Called only after its submission was recorded (exactly one process won that write), and
 * again by reconciliation while neither the chain nor the bundler knows it: the same signed bytes, so a resend can never be a second operation.
 */
export async function relayUserOperation(deps: UserFundedDeps, prepared: Prepared, authorization: Readonly<Record<string, unknown>>, runOwner?: WalletOwner): Promise<Result<string>> {
  const group = prepared.group as EvmGroupCalls;
  const paused = executionRefusal() ?? await deps.submissionRefusal?.({ namespace: 'eip155', address: group.owner }, runOwner);
  if (paused) return no(paused);
  const bundler = deps.bundler(`eip155:${String(prepared.chainId)}`);
  if (!bundler) return no('USER_OPERATION_BUNDLER_UNAVAILABLE');
  try {
    const { op, staged } = preparedOperation(prepared, String(authorization.signature));
    // ADR-0010: a Circle-paid operation goes to its own EntryPoint, through the bundler's Circle-only path (any other paymaster is refused there),
    // and never at or after its calls' deadline minus the margin (review C2: first relay and resend alike).
    if (staged && !circleRelayOpen(prepared, deps.now())) return no(isFirstUse(staged) ? 'FIRST_USE_DEADLINE_PASSED' : 'CIRCLE_OPERATION_DEADLINE_PASSED');
    // Owner requirement: an upgrade travels with exactly the owner's recorded authorization (the same bytes on every resend, like the operation),
    // or, final review (P3), without it once the account is already delegated to exactly its delegate (that delegation consumed its nonce).
    if (staged) {
      // MASTER-002 (P02): a first use paid in ETH goes through the bundler's own path for it, which refuses any paymaster.
      const first = isFirstUse(staged);
      if (first ? !bundler.sendFirstUse : !bundler.sendCircle) return no('USER_OPERATION_BUNDLER_UNAVAILABLE');
      const send = await circleRelaySend(deps, prepared);
      return ok(first ? await bundler.sendFirstUse!(op, send.auth, send.upgrade) : await bundler.sendCircle!(op, staged.entryPoint, send.auth, send.upgrade));
    }
    return ok(await bundler.send(op));
  } catch (cause) { return no(codeOf(cause, 'USER_OPERATION_REJECTED')); }
}
/**
 * The Solana submission record: every signature is known before anything is sent (the first signature of each owner-signed transaction).
 * ADR-0010 §4, a Kora group: the owner's signatures are the identities; each transaction id (`hashes[i]`, Kora's slot-0 signature) and Kora's
 * fully signed bytes (`relayed[i]`) are recorded as each Kora answer arrives; `relayAttempts[i]` counts the Kora calls (recorded before each).
 */
export function solanaSubmission(authorization: Readonly<Record<string, unknown>>, now: Date): Readonly<Record<string, unknown>> {
  const txs = authorization.transactions as readonly { signature: string; kora?: boolean }[];
  if (!txs.some(t => t.kora)) return { kind: 'SOLANA_SIGN_ALL', hashes: txs.map(t => t.signature), submittedAt: now.toISOString() };
  return { kind: 'SOLANA_SIGN_ALL', hashes: txs.map(t => t.kora ? null : t.signature), ownerSignatures: txs.map(t => t.signature), relayed: txs.map(() => null),
    relayAttempts: txs.map(() => 0), submittedAt: now.toISOString() };
}
/** At most this many Kora calls per transaction: the first, and one retry with the identical bytes when its answer was lost. */
export const KORA_GROUP_RELAY_ATTEMPTS = 2;
/**
 * ADR-0010 §4: a Kora group's progress while it is in flight — each Kora call counted BEFORE it is made (`relayAttempts`), each verified answer or
 * recovered transaction (`hashes`, `relayed`). The submission itself is written once (migration 0023 never lets it change); the progress is kept on
 * the group's outcome (mutable until the group is terminal) under `kora`, written by compare-and-set on the group's version. Absent: nothing
 * happened yet beyond the submission.
 */
export type KoraGroupProgress = { readonly hashes: readonly (string | null)[]; readonly relayed: readonly (string | null)[]; readonly relayAttempts: readonly number[] };
const KORA_ID = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
function koraProgressValid(p: unknown, n: number): p is KoraGroupProgress {
  const x = p as Partial<KoraGroupProgress> | null;
  return Boolean(x) && Array.isArray(x!.hashes) && Array.isArray(x!.relayed) && Array.isArray(x!.relayAttempts) && x!.hashes.length === n && x!.relayed.length === n
    && x!.relayAttempts.length === n && x!.hashes.every(h => h === null || typeof h === 'string' && KORA_ID.test(h))
    // Kora's bytes only beside its id (a member without them is sent with the owner's own signed bytes).
    && x!.relayed.every((b, i) => b === null || x!.hashes![i] !== null && typeof b === 'string' && b.length <= 2048)
    && x!.relayAttempts.every(a => Number.isSafeInteger(a) && a >= 0 && a <= KORA_GROUP_RELAY_ATTEMPTS);
}
/** The live view of a Kora group: its written-once submission with the recorded progress over it. A malformed record decides nothing (fails closed). */
export function koraGroupSubmission(submission: Readonly<Record<string, unknown>>, outcome: Readonly<Record<string, unknown>> | null): Readonly<Record<string, unknown>> {
  if (!Array.isArray(submission.ownerSignatures)) return submission;
  const n = submission.ownerSignatures.length, kora = (outcome as { kora?: unknown } | null)?.kora;
  if (kora === undefined) return submission;
  if (!koraProgressValid(kora, n)) throw new Error('SOLANA_GROUP_SUBMISSION_INVALID');
  // A transaction id the submission already names (a native member) is never replaced by the progress.
  const fixed = submission.hashes as readonly (string | null)[];
  if (kora.hashes.some((h, i) => fixed[i] !== null && h !== fixed[i])) throw new Error('SOLANA_GROUP_SUBMISSION_INVALID');
  return { ...submission, hashes: kora.hashes, relayed: kora.relayed, relayAttempts: kora.relayAttempts };
}
/**
 * The outcome patch that records a Kora group's progress, only when it is a monotonic step from `prior`: attempts never fall (and never exceed
 * two), an id or Kora's bytes, once recorded, never change. Null otherwise (nothing is written).
 */
export function koraGroupProgress(prior: Readonly<Record<string, unknown>>, next: Readonly<Record<string, unknown>>): { readonly kora: KoraGroupProgress } | null {
  const n = Array.isArray(prior.ownerSignatures) ? prior.ownerSignatures.length : -1;
  const before = { hashes: prior.hashes, relayed: prior.relayed, relayAttempts: prior.relayAttempts }, after = { hashes: next.hashes, relayed: next.relayed,
    relayAttempts: next.relayAttempts };
  if (!koraProgressValid(before, n) || !koraProgressValid(after, n)) return null;
  for (let i = 0; i < n; i++) {
    if (after.relayAttempts[i]! < before.relayAttempts[i]!) return null;
    if (before.hashes[i] !== null && (after.hashes[i] !== before.hashes[i] || after.relayed[i] !== before.relayed[i])) return null;
  }
  return { kora: after };
}
type SignatureStatus = { readonly confirmationStatus?: string; readonly err?: unknown } | null;
/**
 * Block heights one transaction of a sign-all group needs, from its send to its confirmation and the next pass (about 400 ms per block: a
 * 2-second pass cadence, a serialized RPC and confirmation). The budget (this much per transaction, up to `SOLANA_GROUP_SEND_BUDGET_MAX_BLOCKS`)
 * is checked ONCE, before the group leaves AUTHORIZED (`solanaSendBudget`). Once it is SUBMITTED, a transaction whose status is unknown is sent,
 * or resent with the same bytes, while its blockhash is valid — so a retried first send can still start a group whose tail later expires
 * (each step is independent; the sent prefix is reconciled and the rest expires provably).
 */
export const SOLANA_BLOCKS_PER_GROUP_TRANSACTION = 25;
/**
 * The most budget a group is ever asked for: 100 blocks, about 40 s at ~400 ms per block. A blockhash is valid for ~150 blocks, so 25 blocks
 * per transaction alone would make a group of 6 or more transactions (a workflow has up to 8 steps) impossible to ever send; the cap keeps
 * large groups sendable while still refusing to START a group whose blockhash is nearly spent.
 */
export const SOLANA_GROUP_SEND_BUDGET_MAX_BLOCKS = 100;
/** About one Solana block (the budget's duration), and a blockhash's lifetime of ~150 blocks. */
const SOLANA_MS_PER_BLOCK = 400, SOLANA_BLOCKHASH_LIFETIME_MS = 60_000;
/** The shortest window a prepared Solana group is ever offered for signing (enough to review and confirm the wallet prompt). */
const SOLANA_PREPARED_MIN_TTL_MS = 15_000;
/** Block heights a signed group of `transactions` must still have left before its first transaction is sent. */
export const solanaSendBudgetBlocks = (transactions: number) => Math.min(SOLANA_BLOCKS_PER_GROUP_TRANSACTION * transactions, SOLANA_GROUP_SEND_BUDGET_MAX_BLOCKS);
/**
 * How long a prepared Solana group is honoured: the blockhash lifetime minus the send budget's duration (never under 15 s), so a signature
 * taken in time still leaves about the budget when the group starts.
 */
export const solanaPreparedTtlMs = (transactions: number) =>
  Math.max(SOLANA_PREPARED_MIN_TTL_MS, SOLANA_BLOCKHASH_LIFETIME_MS - solanaSendBudgetBlocks(transactions) * SOLANA_MS_PER_BLOCK);
/**
 * Read only: does a signed group's shortest blockhash still leave its send budget at the 'confirmed' height? Asked ONLY while provably
 * nothing of the group was sent (it is still AUTHORIZED): SHORT means the group is stopped before anything is sent, never half-executed with
 * a tail that expires after the owner signed. UNAVAILABLE (no RPC, a failed read, a malformed height): nothing is decided, the caller retries.
 * Once anything may have been sent, only the provable expiry of `advanceSolanaSubmission` can stop the group.
 */
export async function solanaSendBudget(deps: UserFundedDeps, prepared: Prepared): Promise<'OK' | 'SHORT' | 'UNAVAILABLE'> {
  const rpc = deps.solana, txs = prepared.transactions;
  if (!rpc) return 'UNAVAILABLE';
  const last = Array.isArray(txs) ? (txs as readonly Partial<SolanaGroupTx>[]).map(x => x?.lastValidBlockHeight) : [];
  // FloFi's own frozen artifact: without a known last valid height for every transaction there is no provable budget, and nothing is sent.
  if (!last.length || !last.every(h => Number.isSafeInteger(h) && h! >= 0)) return 'SHORT';
  let height: unknown;
  try { height = await rpc('getBlockHeight', [{ commitment: 'confirmed' }]); } catch { return 'UNAVAILABLE'; }
  if (!Number.isSafeInteger(height) || (height as number) < 0) return 'UNAVAILABLE';
  return Math.min(...last as number[]) - (height as number) < solanaSendBudgetBlocks(last.length) ? 'SHORT' : 'OK';
}
/**
 * KAN-20 (C.4, H1 + H3): an UNSIGNED Batch Payment preparation past its validity may still land: FloFi never held its signed bytes, yet the owner's
 * wallet may have signed it and broadcast it out of band. It is settled (prepared again, or the run stops) only once the chain decides:
 *   LIVE        the finalized height has not passed its last valid block height: it can still land, nothing is decided
 *   UNKNOWN     no RPC, an unreadable height or history: nothing is decided now
 *   ABSENT      provably expired and no owner-signed copy landed in its window (a copy that landed and failed paid no recipient)
 *   LANDED      an owner-signed copy landed and succeeded: preparing again would pay every recipient twice. Its `signature` (the public transaction
 *               signature the owner's wallet sent) is returned so the blocked group keeps it as evidence; it is never logged. MASTER-003 P03: a group of
 *               another wallet also says which of its steps ran (`landed`); the chain proved that the others never did
 *   UNPROVABLE  it can never be decided (no Review slot recorded, more owner history in its window than a scan reads): fail closed
 */
export type SolanaBatchSettlement = { readonly outcome: 'LIVE' | 'UNKNOWN' | 'ABSENT' } | SolanaBatchEarlierRequestStop;
/**
 * The unsigned Solana preparations that are prepared again only once the chain proves the earlier one never landed. MASTER-002 (P04): a Batch Payment, and a
 * step FloFi Wallet signs as its own group: a person who cancels there may ask again, but only their browser says it was a cancel. MASTER-003 (P03): every
 * one, so also the transactions another wallet was asked to sign together, or one at a time when due. Whatever that wallet did with them, the earlier
 * messages must have expired unseen first, so no order of events pays twice.
 */
export const settlesEarlierSolanaRequest = (prepared: Readonly<Record<string, unknown>> | null | undefined): boolean => prepared?.kind === 'SOLANA_SIGN_ALL';
/** The code each undecided or stopping settlement is said with (a Batch Payment's words name every recipient; the others' do not). */
export const earlierSolanaRequestCode = (prepared: Readonly<Record<string, unknown>> | null | undefined, outcome: Exclude<SolanaBatchSettlement['outcome'], 'ABSENT'>): string =>
  !isSolanaBatchPrepared(prepared) ? `SOLANA_${isSolanaStepPrepared(prepared) ? 'STEP' : 'GROUP'}_EARLIER_REQUEST_${outcome === 'UNKNOWN' ? 'UNPROVEN' : outcome}`
    : outcome === 'LIVE' ? 'SOLANA_BATCH_PAYMENT_EARLIER_REQUEST_LIVE' : `BATCH_PAYMENT_EARLIER_REQUEST_${outcome === 'UNKNOWN' ? 'UNPROVEN' : outcome}`;
/** MASTER-003 P03: a step of a group whose transaction ran through the owner's wallet, outside FloFi. */
export type LandedSolanaStep = { readonly stepIndex: number; readonly signature: string };
/** The settlements that stop the group for good (it is never prepared again). `landed`: only for a group of another wallet than FloFi's (see above). */
export type SolanaBatchEarlierRequestStop = { readonly outcome: 'UNPROVABLE'; readonly landed?: readonly LandedSolanaStep[] }
  | { readonly outcome: 'LANDED'; readonly signature: string; readonly landed?: readonly LandedSolanaStep[] };
/** How a landed copy of a prepared transaction is recognised: its reviewed message signed by the owner, with only a wallet's verified guard added; Kora's exactly. */
const preparedSolanaCopy = (tx: SolanaGroupTx): PreparedSolanaCopy => ({ message: tx.message, ...tx.gas ? {} : { verify: (wire: string) => tx.kind === 'JUPITER'
  ? verifySignedJupiterTransaction({ message: tx.message, owner: tx.owner, lookupTables: tx.lookupTables } as unknown as JupiterReview, wire)
  : verifySignedSolanaTransfer({ message: tx.message, owner: tx.owner }, wire) } });
/** The window every transaction of one preparation shares: from the earliest Review (unknown for one stored without it) to the last expiry. */
const solanaWindowOf = (txs: readonly Partial<SolanaGroupTx>[]) => ({ lastValidBlockHeight: Math.max(...txs.map(tx => tx.lastValidBlockHeight!)),
  ...txs.every(tx => tx.sinceSlot !== undefined) ? { sinceSlot: Math.min(...txs.map(tx => tx.sinceSlot!)) } : {} });
export async function settleExpiredSolanaBatch(deps: Pick<UserFundedDeps, 'solana'>, prepared: Readonly<Record<string, unknown>>): Promise<SolanaBatchSettlement> {
  const rpc = deps.solana;
  if (!rpc) return { outcome: 'UNKNOWN' };
  const txs = settlesEarlierSolanaRequest(prepared) && Array.isArray(prepared.transactions) ? prepared.transactions as readonly Partial<SolanaGroupTx>[] : [], tx = txs[0];
  // FloFi's own frozen artifact without a provable window: never decided as absent.
  if (!tx || txs.some(x => !Number.isSafeInteger(x?.lastValidBlockHeight) || (x.lastValidBlockHeight as number) < 0 || typeof x.owner !== 'string' || typeof x.message !== 'string'))
    return { outcome: 'UNPROVABLE' };
  const { lastValidBlockHeight, sinceSlot } = solanaWindowOf(txs);
  let finalized: unknown;
  try { finalized = await rpc('getBlockHeight', [{ commitment: 'finalized' }]); } catch { return { outcome: 'UNKNOWN' }; }
  if (!Number.isSafeInteger(finalized) || (finalized as number) < 0) return { outcome: 'UNKNOWN' };
  if ((finalized as number) <= lastValidBlockHeight) return { outcome: 'LIVE' };
  if (!isSolanaBatchPrepared(prepared) && !isSolanaStepPrepared(prepared)) {
    // MASTER-003 P03: another wallet's transactions, decided together. One stored without its Review slot is still decided from the chain (`solana-absence.ts`).
    const found = await findLandedSolanaCopies(rpc, { owner: tx.owner!, lastValidBlockHeight, sinceSlot, transactions: (txs as readonly SolanaGroupTx[]).map(preparedSolanaCopy) });
    if (found.state === 'UNKNOWN') return { outcome: 'UNKNOWN' };
    // One that landed with an error moved nothing but its fee: like one that never ran, it may be asked for again.
    const landed = found.copies.flatMap((copy, i) => copy && !copy.failed ? [{ stepIndex: txs[i]!.stepIndex!, signature: copy.signature }] : []);
    if (found.state === 'INCOMPLETE') return { outcome: 'UNPROVABLE', ...landed.length ? { landed } : {} };
    return landed.length ? { outcome: 'LANDED', signature: landed[0]!.signature, landed } : { outcome: 'ABSENT' };
  }
  if (!Number.isSafeInteger(tx.sinceSlot) || (tx.sinceSlot as number) < 0) return { outcome: 'UNPROVABLE' };
  // FloFi Wallet adds nothing to what it signs, and a Kora transaction has another first signer: a step's landed copy is its exact message.
  const found = await findLandedSolanaBatchPreparation(rpc, { owner: tx.owner!, message: tx.message!, sinceSlot: tx.sinceSlot!, lastValidBlockHeight: tx.lastValidBlockHeight!,
    ...tx.step ? { exact: true as const } : {} });
  if (found.state === 'FOUND') return found.failed ? { outcome: 'ABSENT' } : { outcome: 'LANDED', signature: found.signature };
  return found.state === 'ABSENT' ? { outcome: 'ABSENT' } : found.state === 'UNKNOWN' ? { outcome: 'UNKNOWN' } : { outcome: 'UNPROVABLE' };
}
/**
 * KAN-20 (C.4): what a Solana Batch Payment group blocked by an earlier request keeps in its outcome (never a reconciliation: no leg, no fee): the
 * settlement and, for LANDED, the signature of the copy the owner's wallet sent. Survives End (cancellation rewrites the group's code, never its outcome).
 */
export const earlierSolanaBatchRequestOutcome = (settled: SolanaBatchEarlierRequestStop) =>
  ({ earlierRequest: { ...settled.outcome === 'LANDED' ? { settlement: 'LANDED', signature: settled.signature } : { settlement: 'UNPROVABLE' }, ...settled.landed ? { landed: settled.landed } : {} } }) as const;
/** Whether a group's outcome records an earlier Solana Batch Payment request that landed, or can never be proven not to have (see above). */
export const hasEarlierSolanaBatchRequest = (outcome: Readonly<Record<string, unknown>> | null): boolean => {
  const settlement = (outcome?.earlierRequest as { settlement?: unknown } | undefined)?.settlement;
  return settlement === 'LANDED' || settlement === 'UNPROVABLE';
};
async function statuses(rpc: SolanaRpc, signatures: readonly string[]): Promise<readonly SignatureStatus[]> {
  const r = await rpc('getSignatureStatuses', [signatures, { searchTransactionHistory: true }]) as { value?: readonly SignatureStatus[] };
  return r?.value ?? signatures.map(() => null);
}
/**
 * Sends the next transaction of a Solana group whose predecessor confirmed (exactly the owner-signed bytes; a resend is the same signature).
 * Returns what happened; never sends a transaction past its blockhash validity. Called only once the group is SUBMITTED, so any transaction
 * may already have been sent (a sent transaction stays unknown until processed): EXPIRED is returned only when provable, never for a
 * shortage of budget (that is decided before the group leaves AUTHORIZED, `solanaSendBudget`).
 */
/**
 * One pass of a Solana group's submission. UNCERTAIN (final review P3, a Kora group only): a transaction whose outcome can never be decided (its
 * blockhash expired, the owner's history in its window is more than a scan reads); it may have landed, so it is surfaced, never resent.
 */
export type SolanaAdvance = { readonly state: 'SENT' | 'WAITING' | 'DONE' | 'EXPIRED' | 'FAILED' | 'UNCERTAIN'; readonly index: number | null; readonly code: string | null;
  /** MASTER-003 P03, EXPIRED and FAILED: the transactions after `index` that ran all the same (the owner's wallet sent them): their steps are completed, never lost. */
  readonly landed?: readonly number[] };
export async function advanceSolanaSubmission(deps: UserFundedDeps, prepared: Prepared, authorization: Readonly<Record<string, unknown>>, owner: string, runOwner?: WalletOwner,
  submission?: Readonly<Record<string, unknown>>, persist?: (submission: Readonly<Record<string, unknown>>) => Promise<boolean>)
  : Promise<SolanaAdvance> {
  const rpc = deps.solana;
  if (!rpc) return { state: 'WAITING', index: null, code: 'USER_FUNDED_SOLANA_RPC_UNAVAILABLE' };
  const txs = prepared.transactions as readonly SolanaGroupTx[], signed = authorization.transactions as readonly { signature: string; transaction: string }[];
  // ADR-0010 §4: a Kora group's transaction ids become known one by one (null until Kora answered for that transaction). A Solana RPC that fails
  // in the middle of a pass (a rate limit, an unavailable node) decides nothing: the pass waits and the next one starts over from the chain.
  if (submission && Array.isArray(submission.ownerSignatures)) {
    try { return await advanceKoraGroup(deps, rpc, txs, signed, submission, owner, runOwner, persist); }
    catch (cause) { if (cause instanceof SolanaRpcWait) return { state: 'WAITING', index: cause.index, code: 'USER_FUNDED_SOLANA_RPC_UNAVAILABLE' }; throw cause; }
  }
  const known = await statuses(rpc, signed.map(s => s.signature));
  /** MASTER-003 P03: which transactions from `from` on the chain knows, once it proved that the others never ran and never can; null: not proven (yet). */
  const ranFrom = async (from: number): Promise<readonly number[] | null> => {
    const rest = signed.slice(from).map(x => x.signature);
    if (!rest.length) return [];
    const proof = await proveSolanaAbsence(rpc, { signatures: rest, ...solanaWindowOf(txs.slice(from)) });
    return proof.state === 'PROVEN' ? rest.flatMap((signature, n) => proof.seen.includes(signature) ? [from + n] : []) : null;
  };
  for (const [i, status] of known.entries()) {
    if (status?.err) {
      // FloFi never sent what comes after it, but the owner's wallet holds that signed too: the group fails only once the chain says what became of it.
      const landed = await ranFrom(i + 1);
      return landed ? { state: 'FAILED', index: i, code: 'SOLANA_TRANSACTION_FAILED', ...landed.length ? { landed } : {} } : { state: 'WAITING', index: i, code: null };
    }
    if (status && ['confirmed', 'finalized'].includes(String(status.confirmationStatus))) continue;
    if (status) return { state: 'WAITING', index: i, code: null };
    const paused = executionRefusal();
    if (paused) return { state: 'WAITING', index: i, code: paused };
    // Not seen yet: send it unless its blockhash expired (then it can never land, and nothing later is sent).
    const height = Number(await rpc('getBlockHeight', [{ commitment: 'confirmed' }]));
    if (height > txs[i]!.lastValidBlockHeight) {
      // P0 universal execution: "expired" is decided only when it is provable. MASTER-003 P03: by the one rule every Solana path shares (`solana-absence.ts`),
      // for this transaction and every later one (the owner's wallet holds those too): an unread, lagging or pruned node leaves the group as it is.
      const landed = await ranFrom(i);
      if (!landed || landed.includes(i)) return { state: 'WAITING', index: i, code: null };
      return { state: 'EXPIRED', index: i, code: 'SOLANA_BLOCKHASH_EXPIRED', ...landed.length ? { landed } : {} };
    }
    // P0 universal execution: the transactions are sent one after another, each once its predecessor confirmed. Whether the signed group had
    // the budget to START was decided before anything was sent (`solanaSendBudget`, while AUTHORIZED). Here only the provable expiry above may
    // declare EXPIRED: this pass cannot know whether an unknown transaction was already sent, so it is (re)sent — the same signed bytes, landing
    // at most once.
    const message = parseMessageV0(parseTransaction(fromBase64(signed[i]!.transaction)).message);
    assertUserFundedSubmission({ kind: 'SOLANA_TRANSACTION', feePayer: message.staticKeys[0] ?? '', ownerWallet: owner });
    const denied = await deps.submissionRefusal?.({ namespace: 'solana', address: owner }, runOwner);
    if (denied) return { state: 'WAITING', index: i, code: denied };
    assertExecutionEnabled();
    await rpc('sendTransaction', [signed[i]!.transaction, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 10 }]);
    return { state: 'SENT', index: i, code: null };
  }
  return { state: 'DONE', index: null, code: null };
}

/** A Solana read or send of a Kora group's pass that failed (unavailable, rate limited, malformed): the pass decides nothing and waits. */
// (No TypeScript parameter property: plain Node strips types and runs this module as is.)
class SolanaRpcWait extends Error {
  readonly index: number | null;
  constructor(index: number | null) { super('USER_FUNDED_SOLANA_RPC_UNAVAILABLE'); this.index = index; }
}
/**
 * ADR-0010 §4, one pass of a Kora group, in order, each transaction after its predecessor confirmed:
 *   id known      its status decides (confirmed: next; seen: wait; unseen: Kora's fully signed bytes are (re)sent by FloFi while valid)
 *   id unknown    a Kora call already made: the owner's history is searched for the owner's signature (read-only); found: recorded.
 *                 Otherwise, while the blockhash is valid: the call is RECORDED first (each actual Kora call is counted, at most two), then Kora
 *                 is asked once with the identical owner-signed bytes (K1 and the S1 claim inside the relay); its verified answer is recorded,
 *                 then broadcast. A second call only once the owner's history proved the first one's transaction absent — never while its
 *                 outcome is unknown. Kora's own pre-signing refusal of the FIRST call (it never signed): EXPIRED for this transaction (it can
 *                 never exist). Any other failure is unknown: only the chain decides, once the blockhash provably expired.
 */
async function advanceKoraGroup(deps: UserFundedDeps, rpc: SolanaRpc, txs: readonly SolanaGroupTx[], signed: readonly { signature: string; transaction: string }[],
  submission: Readonly<Record<string, unknown>>, owner: string, runOwner: WalletOwner | undefined, persist?: (submission: Readonly<Record<string, unknown>>) => Promise<boolean>)
  : Promise<SolanaAdvance> {
  const hashes = [...submission.hashes as readonly (string | null)[]], relayed = [...submission.relayed as readonly (string | null)[]];
  const attempts = [...submission.relayAttempts as readonly number[]], ownerSignatures = submission.ownerSignatures as readonly string[];
  const record = async (patch: { hashes?: (string | null)[]; relayed?: (string | null)[]; relayAttempts?: number[] }) => persist ? persist({ ...submission, hashes, relayed,
    relayAttempts: attempts, ...patch }) : false;
  // K3: every Solana read and FloFi's own broadcast go through this: a failure (or a malformed height) makes the pass wait, never UNCERTAIN.
  const io = async <T,>(index: number | null, work: () => Promise<T>): Promise<T> => { try { return await work(); } catch { throw new SolanaRpcWait(index); } };
  const confirmedHeight = (index: number) => io(index, async () => {
    const h = await rpc('getBlockHeight', [{ commitment: 'confirmed' }]);
    if (!Number.isSafeInteger(h) || (h as number) < 0) throw new Error('SOLANA_RPC_INVALID');
    return h as number;
  });
  const recover = (i: number, tx: SolanaGroupTx) => recoverKoraTransaction(rpc, { owner, ownerSignature: ownerSignatures[i]!, ownerSigned: signed[i]!.transaction,
    feePayer: tx.gas!.feePayer, sinceSlot: tx.sinceSlot, lastValidBlockHeight: tx.lastValidBlockHeight });
  const known = hashes.some(Boolean) ? await io(null, () => statuses(rpc, hashes.filter((h): h is string => Boolean(h)))) : [];
  const statusOf = (i: number) => { const at = hashes.slice(0, i).filter(Boolean).length; return hashes[i] ? known[at] ?? null : null; };
  for (const [i, tx] of txs.entries()) {
    const id = hashes[i] ?? null, status = statusOf(i), bytes = relayed[i] ?? signed[i]!.transaction, made = attempts[i] ?? 0;
    if (status?.err) return { state: 'FAILED', index: i, code: 'SOLANA_TRANSACTION_FAILED' };
    if (status && ['confirmed', 'finalized'].includes(String(status.confirmationStatus))) continue;
    if (status) return { state: 'WAITING', index: i, code: null };
    const paused = executionRefusal();
    if (paused) return { state: 'WAITING', index: i, code: paused };
    const height = await confirmedHeight(i);
    // An earlier Kora call whose answer was lost (or proved nothing): the owner's history is searched first (read-only, never re-created).
    let absent = false;
    if (!id && tx.gas && made > 0) {
      const found = await recover(i, tx);
      if (found.state === 'FOUND') {
        hashes[i] = found.signature; relayed[i] = found.transaction;
        return { state: 'WAITING', index: i, code: await record({}) ? null : 'KORA_RELAY_NOT_RECORDED' };
      }
      // Not there, whether or not its blockhash can still land: a second call signs the same bytes, so it is the same transaction.
      absent = found.state === 'ABSENT' || found.state === 'OPEN';
    }
    if (height > tx.lastValidBlockHeight) {
      // Never relayed: these bytes can never land. Relayed (or sent): expired only when provable, as for the native group.
      if (!id && made === 0) return { state: 'EXPIRED', index: i, code: 'SOLANA_BLOCKHASH_EXPIRED' };
      if (id) {
        // MASTER-003 P03: the same rule as the native group. Later transactions were never relayed: without Kora's signature they can never land.
        const proof = await proveSolanaAbsence(rpc, { signatures: [id], ...solanaWindowOf([tx]) });
        return proof.state === 'PROVEN' && proof.absent.length ? { state: 'EXPIRED', index: i, code: 'SOLANA_BLOCKHASH_EXPIRED' } : { state: 'WAITING', index: i, code: null };
      }
      // Kora's answer never arrived: only the owner's history, scanned up to the blockhash's expiry, decides that it never landed.
      const last = await recover(i, tx);
      if (last.state === 'FOUND') {
        hashes[i] = last.signature; relayed[i] = last.transaction;
        return { state: 'WAITING', index: i, code: await record({}) ? null : 'KORA_RELAY_NOT_RECORDED' };
      }
      // Final review (P3): the blockhash expired and the owner's history in its window is more than a scan reads: it can never be decided by
      // scanning, and it may have landed — surfaced (UNCERTAIN, KORA_RECOVERY_INCOMPLETE: the run needs attention), never waited on silently.
      if (last.state === 'INCOMPLETE') return { state: 'UNCERTAIN', index: i, code: 'KORA_RECOVERY_INCOMPLETE' };
      return last.state === 'ABSENT' ? { state: 'EXPIRED', index: i, code: 'SOLANA_BLOCKHASH_EXPIRED' } : { state: 'WAITING', index: i, code: null };
    }
    const denied = await deps.submissionRefusal?.({ namespace: 'solana', address: owner }, runOwner);
    if (denied) return { state: 'WAITING', index: i, code: denied };
    if (!id) {
      const gas = tx.gas;
      if (!gas) return { state: 'FAILED', index: i, code: 'SOLANA_GROUP_SUBMISSION_INVALID' };
      // K1: at most two actual Kora calls; a second one only once the first one's transaction is provably absent (never while it may land).
      if (made >= KORA_GROUP_RELAY_ATTEMPTS || made > 0 && !absent) return { state: 'WAITING', index: i, code: 'KORA_ANSWER_LOST_OBSERVING' };
      if (!deps.kora) return { state: 'WAITING', index: i, code: 'KORA_NOT_ENABLED' };
      // The call is durable BEFORE it is made: each actual call is counted, whatever happens to this process.
      attempts[i] = made + 1;
      if (!await record({})) return { state: 'WAITING', index: i, code: 'KORA_RELAY_NOT_RECORDED' };
      assertExecutionEnabled();
      let outcome: Awaited<ReturnType<KoraGas['relay']>>;
      try { outcome = await deps.kora.relay({ review: { message: tx.message, owner, gas, lookupTables: tx.lookupTables }, ownerSigned: signed[i]!.transaction,
        prefix: tx.kind === 'TRANSFER' ? 'SOLANA_TRANSFER' : 'JUPITER', priorCalls: made, maxCalls: 1 }); }
      // A local check refused before anything was sent (K1 on the exact bytes, S1): definitive only while no earlier call's outcome is unknown.
      catch (cause) { outcome = { kind: made === 0 ? 'REFUSED' : 'UNKNOWN', code: codeOf(cause, 'KORA_TRANSACTION_REFUSED') }; }
      // Kora's own pre-signing refusal of the first call (or nothing was sent): this transaction can never exist; nothing later is sent.
      if (outcome.kind === 'REFUSED') return { state: 'EXPIRED', index: i, code: outcome.code };
      if (outcome.kind === 'UNKNOWN') return { state: 'WAITING', index: i, code: outcome.code };
      hashes[i] = outcome.signature; relayed[i] = outcome.transaction;
      if (!await record({})) return { state: 'WAITING', index: i, code: 'KORA_RELAY_NOT_RECORDED' };
    }
    // The fully signed bytes (Kora's slot 0 and the owner's slot 1): S1 with the token-fee claim, then FloFi's own broadcast of exactly them.
    const message = parseMessageV0(parseTransaction(fromBase64(relayed[i] ?? bytes)).message);
    assertUserFundedSubmission({ kind: 'SOLANA_TRANSACTION', feePayer: message.staticKeys[0] ?? '', ownerWallet: owner, ...tx.gas && deps.kora ? { tokenFee: {
      mechanism: KORA_MECHANISM, relayer: tx.gas.feePayer, pinnedRelayers: [deps.kora.feePayer], token: tx.gas.token.mint, amount: tx.gas.amount } } : {} });
    assertExecutionEnabled();
    // Kora also broadcasts the bytes it signed: FloFi's own send failing proves nothing (the next pass reads the status, or resends while valid).
    await io(i, () => rpc('sendTransaction', [relayed[i] ?? bytes, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 10 }]));
    return { state: 'SENT', index: i, code: null };
  }
  return { state: 'DONE', index: null, code: null };
}

// ── Reconciliation ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `group`: an EVM wallet batch reconciled against an EARLIER preparation of the group (the one the wallet sent): what its steps were signed to spend. */
export type Reconciled = { readonly status: 'PENDING';
    /** MASTER-003 (P08): the bundler refused these signed bytes for good (its code): the caller records it, and they are only observed from then on. */
    readonly relayRefused?: string;
    /** What it waits for, when that is a read no provider answers (`evm-reconcile.ts`). */ readonly waitingFor?: string;
    /** BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P05, FA-03): the finalized block a refused owner-paid operation's nonce was still unused at: it was in none up to there. */
    readonly unusedAt?: string }
  | { readonly status: 'RECONCILED'; readonly steps: readonly StepFacts[]; readonly gasPaid: GasPaidFact; readonly transactions: readonly string[]; readonly group?: EvmGroupCalls;
      /** EVM wallet batches: the receipts re-read from the chain (a bridge's deposit and its block are identified from them). */
      readonly receipts?: readonly ReconciledReceipt[];
      /** BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the batch's platform fee legs as its reconciliation proved them. */
      readonly platformFee?: PlatformFeeProof }
  | { readonly status: 'FAILED'; readonly code: string; readonly gasPaid: GasPaidFact | null; readonly transactions: readonly string[]; readonly steps?: readonly StepFacts[];
    readonly group?: EvmGroupCalls;
    /** MASTER-002 (P01): the hash FloFi recorded and sent that the chain proves never ran. Apart from `transactions`, which every reader takes for ones on chain.
     * MASTER-003 (P08): for a user operation, its operation hash. */
    readonly notExecuted?: readonly string[];
    /** MASTER-003 (P08): the finalized block that proved it. */
    readonly provenAtBlock?: string }
  /**
   * The chain did NOT revert what was reported, yet it does not match what the owner signed (a leg missing, an amount other than signed, a
   * transaction from another account or carrying other calls — e.g. a smart wallet that executed the batch through its own relayer): funds may
   * have moved. Never FAILED (which says nothing irreversible happened): the group and its steps are UNCERTAIN and the run needs ATTENTION.
   */
  | { readonly status: 'UNMATCHED'; readonly code: string; readonly gasPaid: GasPaidFact | null; readonly transactions: readonly string[]; readonly group?: EvmGroupCalls };
type TokenBalance = { readonly accountIndex: number; readonly mint: string; readonly owner?: string; readonly uiTokenAmount: { readonly amount: string } };
type SolanaTxMeta = { readonly err: unknown; readonly fee: number | string; readonly preBalances: readonly (number | string)[]; readonly postBalances: readonly (number | string)[];
  readonly preTokenBalances?: readonly TokenBalance[]; readonly postTokenBalances?: readonly TokenBalance[] };
/**
 * The owner's balance deltas of one finalized Solana transaction (native SOL keyed by the wrapped mint, fee separated). ADR-0010 `kora`: the
 * owner is found by key (`ownerIndex`), Kora paid the fee, the rent Kora advanced for an account closed to the owner is not the owner's SOL
 * (`lamportRefund`), and the owner's token repayment (`feeLeg`) is the network fee, not a step spend.
 */
export function solanaOwnerDeltas(chain: string, owner: string, meta: SolanaTxMeta,
  kora?: { readonly ownerIndex: number; readonly lamportRefund: bigint; readonly feeLeg: { readonly mint: string; readonly amount: bigint } }): { readonly spent: AssetAmountFact[]; readonly received: AssetAmountFact[]; readonly fee: bigint } {
  const fee = BigInt(meta.fee), spent: AssetAmountFact[] = [], received: AssetAmountFact[] = [], o = kora?.ownerIndex ?? 0;
  const sol = kora ? BigInt(meta.preBalances[o]!) - BigInt(meta.postBalances[o]!) + kora.lamportRefund : BigInt(meta.preBalances[0]!) - BigInt(meta.postBalances[0]!) - fee;
  if (sol > 0n) spent.push({ asset: assetKey({ chain, address: WSOL }), amount: sol.toString() });
  if (sol < 0n) received.push({ asset: assetKey({ chain, address: WSOL }), amount: (-sol).toString() });
  const mints = new Set([...meta.preTokenBalances ?? [], ...meta.postTokenBalances ?? []].filter(b => b.owner === owner).map(b => b.mint));
  for (const mint of mints) {
    const sum = (xs: readonly TokenBalance[] | undefined) => (xs ?? []).filter(b => b.owner === owner && b.mint === mint).reduce((s, b) => s + BigInt(b.uiTokenAmount.amount), 0n);
    const delta = sum(meta.postTokenBalances) - sum(meta.preTokenBalances) + (kora?.feeLeg.mint === mint ? kora.feeLeg.amount : 0n);
    if (delta < 0n) spent.push({ asset: assetKey({ chain, address: mint }), amount: (-delta).toString() });
    if (delta > 0n) received.push({ asset: assetKey({ chain, address: mint }), amount: delta.toString() });
  }
  return { spent, received, fee };
}
/**
 * ADR-0010: one finalized Kora transaction of a group, read from the chain: the pinned signer at key 0 and the owner at key 1, the rent Kora
 * advanced for an account closed to the owner (a refund, not the owner's SOL), and — unless it failed (the repayment reverted with it) — the
 * pinned payment account credited exactly the reviewed fee. Anything else is UNMATCHED (funds may have moved), never reconciled.
 */
function koraTransactionFacts(tx: { meta?: SolanaTxMeta & { loadedAddresses?: { writable?: string[]; readonly?: string[] } }; transaction?: unknown }, expected: SolanaGroupTx,
  gas: KoraGasTerms, owner: string): Result<NonNullable<Parameters<typeof solanaOwnerDeltas>[3]>> {
  const meta = tx.meta!, wire = Array.isArray(tx.transaction) && tx.transaction[1] === 'base64' ? tx.transaction[0] : null;
  let message: ReturnType<typeof parseMessageV0>;
  try { message = parseMessageV0(parseTransaction(fromBase64(wire, 2048)).message); } catch { return no('KORA_TRANSACTION_MISMATCH'); }
  if (message.staticKeys[0] !== gas.feePayer || message.staticKeys[1] !== owner) return no('KORA_TRANSACTION_MISMATCH');
  if (meta.err !== null && meta.err !== undefined) return ok({ ownerIndex: 1, lamportRefund: 0n, feeLeg: { mint: gas.token.mint, amount: 0n } });
  const keys = [...message.staticKeys, ...meta.loadedAddresses?.writable ?? [], ...meta.loadedAddresses?.readonly ?? []];
  const pre = meta.preBalances.map(v => BigInt(v)), post = meta.postBalances.map(v => BigInt(v));
  let refund: bigint;
  try { refund = koraLamportRefund(keys, pre, post, BigInt(meta.fee), koraCreatedAccounts(decompileMessageV0(message, expected.lookupTables), gas.feePayer), 'KORA_LAMPORTS_MISMATCH'); }
  catch { return no('KORA_LAMPORTS_MISMATCH'); }
  const payment = keys.indexOf(gas.paymentAccount);
  const credited = (list: readonly TokenBalance[] | undefined) => BigInt(list?.find(b => b.accountIndex === payment && b.mint === gas.token.mint && b.owner === gas.paymentAddress)
    ?.uiTokenAmount.amount ?? '0');
  if (payment < 0 || credited(meta.postTokenBalances) - credited(meta.preTokenBalances) !== BigInt(gas.amount)) return no('KORA_PAYMENT_MISMATCH');
  return ok({ ownerIndex: 1, lamportRefund: refund, feeLeg: { mint: gas.token.mint, amount: BigInt(gas.amount) } });
}
export async function reconcileSolanaGroup(deps: UserFundedDeps, prepared: Prepared, submission: Readonly<Record<string, unknown>>, chain: string, owner: string): Promise<Reconciled> {
  const rpc = deps.solana;
  if (!rpc) return { status: 'PENDING' };
  const txs = prepared.transactions as readonly SolanaGroupTx[], signatures = submission.hashes as readonly (string | null)[];
  // KAN-20: a Batch Payment's one transaction is reconciled as a whole (every leg exactly, or none).
  if (txs.length === 1 && txs[0]!.kind === 'BATCH_PAYMENT' && signatures.length > 0) return reconcileSolanaBatchGroup(rpc, txs[0]!, signatures[0] ?? null, chain, owner);
  const steps: StepFacts[] = [];
  let fee = 0n, tokenFee = 0n, failed = false;
  // ADR-0010: a Kora group's fee was fronted by the pinned Kora signer and repaid by the owner in one token (proven per transaction below).
  const koraTerms = txs[0]?.gas ?? null, sent = (n: number) => signatures.slice(0, n).filter((s): s is string => Boolean(s));
  const paid = (): GasPaidFact => koraTerms ? { payer: koraTerms.feePayer, amount: fee.toString(), unit: 'lamports', source: 'SOLANA_META', paidInToken: { mechanism: KORA_MECHANISM,
    token: koraTerms.token.mint, symbol: koraTerms.token.symbol, decimals: koraTerms.token.decimals, amount: tokenFee.toString(), payee: koraTerms.paymentAddress } }
    : { payer: owner, amount: fee.toString(), unit: 'lamports', source: 'SOLANA_META' };
  for (const [i, signature] of signatures.entries()) {
    if (!signature) return { status: 'PENDING' };
    const tx = await rpc('getTransaction', [signature, { encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]) as
      { meta?: SolanaTxMeta & { loadedAddresses?: { writable?: string[]; readonly?: string[] } }; transaction?: unknown } | null;
    if (!tx?.meta) return { status: 'PENDING' };
    const expectedGas = txs[i]?.gas;
    let kora: Parameters<typeof solanaOwnerDeltas>[3];
    if (expectedGas) {
      const proven = koraTransactionFacts(tx, txs[i]!, expectedGas, owner);
      if (!proven.ok) return { status: 'UNMATCHED', code: proven.code, gasPaid: null, transactions: signatures.slice(0, i + 1).filter((s): s is string => Boolean(s)) };
      kora = proven.value;
      // A transaction that failed on chain reverted the owner's repayment with it (Kora's SOL fee is charged to the operator).
      if (tx.meta.err === null || tx.meta.err === undefined) tokenFee += BigInt(expectedGas.amount);
    }
    const deltas = solanaOwnerDeltas(chain, owner, tx.meta, kora);
    fee += deltas.fee;
    const gasPaid = paid();
    // MASTER-003 P03: it moved nothing but its fee; one after it may have run all the same (`landed`), so every transaction is read.
    if (tx.meta.err) { failed = true; continue; }
    const expected = txs[i]!;
    const min = expected.minimumOut, got = min ? deltas.received.find(r => r.asset === min.asset) : null;
    if (min && (!got || BigInt(got.amount) < BigInt(min.amount))) return { status: 'FAILED', code: 'RECONCILIATION_BELOW_SIGNED_MINIMUM', gasPaid, transactions: sent(i + 1), steps };
    steps.push({ stepIndex: expected.stepIndex, spent: deltas.spent, received: deltas.received });
  }
  return failed ? { status: 'FAILED', code: 'SOLANA_TRANSACTION_FAILED', gasPaid: paid(), transactions: sent(signatures.length), steps }
    : { status: 'RECONCILED', steps, gasPaid: paid(), transactions: sent(signatures.length) };
}
/**
 * KAN-20 (core 4.2.7): the finalized Batch Payment transaction, read from the chain and reconciled by the pure batch reconciler. Not finalized yet:
 * PENDING. Failed on chain: FAILED (the whole batch reverted; the owner paid the fee only, no leg settled). Landed but not exactly the reviewed batch,
 * or its balances moved otherwise: UNMATCHED (funds may have moved; never FAILED, never resent). Matched: one fact per leg — the payment, and the
 * deposit of a token account this transaction created (SOL) — whose sum is the owner's whole delta besides the fee.
 */
async function reconcileSolanaBatchGroup(rpc: SolanaRpc, tx: SolanaGroupTx, signature: string | null, chain: string, owner: string): Promise<Reconciled> {
  if (!signature) return { status: 'PENDING' };
  const b = tx.batch, legs = tx.legs ?? [];
  if (!b) throw new Error('SOLANA_GROUP_SUBMISSION_INVALID');
  const landed = await rpc('getTransaction', [signature, { encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]);
  if (landed === null || landed === undefined) return { status: 'PENDING' };
  // Malformed RPC data throws SOLANA_RPC_INVALID: an RPC problem, never a chain fact (the pass observes the group again).
  const observed = reconcileSolanaBatchTransaction({ chain: b.chain, owner, reviewedMessage: tx.message, estimatedFeeLamports: tx.estimatedFeeLamports,
    asset: { mint: b.asset.mint, decimals: b.asset.decimals, programId: b.token?.programId ?? null }, sourceAccount: b.token?.sourceAccount ?? null,
    payments: legs.map(leg => ({ stepIndex: leg.stepIndex, recipient: leg.recipient, amount: leg.amount, destinationAccount: leg.destinationAccount,
      maximumAccountCreationLamports: leg.maximumAccountCreationLamports })) }, signature, landed);
  const gasPaid: GasPaidFact = { payer: owner, amount: observed.fee.toString(), unit: 'lamports', source: 'SOLANA_META' };
  if (observed.verdict === 'FAILED') return { status: 'FAILED', code: 'SOLANA_TRANSACTION_FAILED', gasPaid, transactions: [signature], steps: [] };
  if (observed.verdict === 'DIVERGENT' || observed.legs.length !== legs.length || observed.legs.some((l, i) => l.stepIndex !== legs[i]!.stepIndex || l.amount !== legs[i]!.amount))
    return { status: 'UNMATCHED', code: observed.code ?? 'SOLANA_BATCH_PAYMENT_TRANSACTION_MISMATCH', gasPaid: null, transactions: [signature] };
  const wsol = assetKey({ chain, address: WSOL });
  const steps: StepFacts[] = observed.legs.map((l, i) => ({ stepIndex: l.stepIndex, received: [], spent: [{ asset: legs[i]!.spend.asset, amount: l.received },
    ...BigInt(l.accountCreationLamports) > 0n ? [{ asset: wsol, amount: l.accountCreationLamports }] : []] }));
  return { status: 'RECONCILED', steps, gasPaid, transactions: [signature] };
}
/** The mismatches that mean "these transactions are not THIS preparation's calls" (they may be an earlier preparation's, under the same id). */
const SUPERSEDED_MISMATCH: ReadonlySet<string> = new Set(['RECONCILIATION_CALLS_MISMATCH', 'RECONCILIATION_TRANSACTION_BEFORE_PREPARATION']);
/** At most this many earlier preparations of one wallet batch are kept for reconciliation. */
export const SUPERSEDED_WALLET_BATCH_LIMIT = 8;
/**
 * The earlier preparations of a wallet batch group, newest first (each one's calls and block). Every preparation of a group shares ONE EIP-5792
 * id, so when a group is prepared again after expiry the wallet may already hold the batch of an earlier one: reconciliation must still
 * recognise it (and its signed minimums), so the new artifact keeps them.
 */
/** ADR-0009: the sponsorship a preparation was offered (its grant and the paymaster pinned for its chain then), kept for reconciliation. */
type Sponsor = { readonly grantId: string; readonly paymaster: string };
type Superseded = { readonly group: EvmGroupCalls; readonly fromBlock: string | null; readonly sponsor?: Sponsor };
const sponsorOf = (value: unknown): Sponsor | null => {
  const s = value && typeof value === 'object' ? value as { grantId?: unknown; paymaster?: unknown } : null;
  return s && typeof s.grantId === 'string' && typeof s.paymaster === 'string' && /^0x[0-9a-f]{40}$/.test(s.paymaster) ? { grantId: s.grantId, paymaster: s.paymaster } : null;
};
export function supersededWalletBatches(prepared: Prepared | null): readonly Superseded[] {
  if (!prepared || prepared.kind !== 'EVM_WALLET_BATCH') return [];
  const earlier = Array.isArray(prepared.superseded) ? prepared.superseded as { group: EvmGroupCalls; fromBlock: unknown; sponsor?: unknown }[] : [];
  return earlier.filter(e => e && typeof e === 'object' && e.group).map(e => {
    const sponsor = sponsorOf(e.sponsor);
    return { group: e.group, fromBlock: typeof e.fromBlock === 'string' ? e.fromBlock : null, ...sponsor ? { sponsor } : {} };
  });
}
/**
 * The superseded list a new preparation of the same wallet batch group carries: the replaced artifact first, then its own earlier ones. A
 * group reset to PLANNED keeps only that history (`{ kind, superseded }`, no artifact of its own) until it is prepared again.
 */
export function supersede(previous: Prepared | null): readonly Superseded[] {
  if (!previous || previous.kind !== 'EVM_WALLET_BATCH') return [];
  // MASTER-002 (P01): FloFi is the only sender of FloFi Wallet's own batch and records it before sending, so a replaced preparation of it was never sent.
  if (ownBatchOf(previous)) return supersededWalletBatches(previous);
  const sponsor = sponsorOf(previous.sponsorship);
  const own = previous.group ? [{ group: previous.group as EvmGroupCalls, fromBlock: typeof previous.fromBlock === 'string' ? previous.fromBlock : null,
    ...sponsor ? { sponsor } : {} }] : [];
  return [...own, ...supersededWalletBatches(previous)].slice(0, SUPERSEDED_WALLET_BATCH_LIMIT);
}
/** The refusal the owner can end by adding ETH: the same signed bytes are offered again, so that nobody has to cancel what only lacked its network fee. */
export const RELAY_NEEDS_FUNDS = 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE';
/** A user operation whose relay was refused for good: the finalized block its nonce was last seen unused at, and whether to look again. */
export type RefusedOperation = { readonly unusedAt: bigint | null; readonly refresh: boolean };
/** Reconciles an EVM group from the chain (wallet batch: the reported hashes; user operation: the bundler's bundle transaction, re-read). */
export async function reconcileEvmGroup(deps: UserFundedDeps, prepared: Prepared, submission: Readonly<Record<string, unknown>>,
  authorization: Readonly<Record<string, unknown>> | null = null, runOwner?: WalletOwner,
  options: { readonly observeOnly?: boolean; readonly observedSource?: string; readonly refused?: RefusedOperation } = {}): Promise<Reconciled> {
  const group = prepared.group as EvmGroupCalls, transport = deps.evm(group.chain);
  if (!transport) return { status: 'PENDING' };
  // A group whose bridge deposit was already observed on chain: its own transactions (the deposit and any other reported hash) are
  // historical, so a provider without that transaction index is a reason to ask the next endpoint, never a pending answer.
  const historical = options.observedSource ? new Set([options.observedSource, ...(Array.isArray(submission.hashes) ? submission.hashes : [])]
    .filter((h): h is string => typeof h === 'string').map(h => h.toLowerCase())) : null;
  const observing = (hashes: ReadonlySet<string>): ChainTransport => ({ ...transport, rpc: (method, params, context) =>
    transport.rpc(method, params, typeof params[0] === 'string' && hashes.has(params[0].toLowerCase()) ? { ...context, historicalTransaction: true } : context) });
  let t: ChainTransport = historical ? observing(historical) : transport;
  if (prepared.kind === 'EVM_WALLET_BATCH') {
    const hashes = (submission.hashes ?? []) as string[];
    // MASTER-002 (P01): FloFi Wallet's own batch is one transaction FloFi recorded before it sent it: judged against exactly that transaction, and
    // closed as never executed once the chain proves it cannot run any more (nothing else could tell a dropped transaction from a slow one).
    const ownBatch = ownBatchOf(prepared);
    if (ownBatch) {
      const seen = hashes.length === 1 ? await observeOwnBatch(t, group, ownBatch, prepared.request as eip5792.SendCallsRequest, hashes[0]!,
        typeof prepared.fromBlock === 'string' ? prepared.fromBlock : null) : { status: 'PENDING' as const };
      if (seen.status === 'NEVER_RAN') return { status: 'FAILED', code: seen.code, gasPaid: null, transactions: [], notExecuted: [...hashes] };
      if (seen.status === 'MISMATCH') return { status: 'UNMATCHED', code: seen.code, gasPaid: null, transactions: [...hashes] };
      if (seen.status === 'PENDING') return { status: 'PENDING' };
      // It landed, perhaps where only another provider still has it: every read of it below may move on from a node that does not.
      const landed: ReconciliationTransport = { ...observing(new Set(hashes.map(h => h.toLowerCase()))), delegationProven: true };
      t = landed;
    }
    // ADR-0009: the operations FloFi's paymaster sponsored under a preparation's grant (none: the batch can only reconcile as owner-paid).
    // A preparation with a grant whose operations cannot be read now (storage unavailable, or this process has no sponsorship port) decides
    // nothing: the group stays PENDING (review P2), never UNMATCHED for want of a read. BUILD-FLOFI-MAINNET-EXEC-002 review (round 2): a grant
    // the artifact names that the port does not find (null) is unreadable too, never "no grant" (which would judge a sponsored bundle as a
    // transaction the owner did not send).
    const UNREADABLE = Symbol('UNREADABLE');
    const sponsoredBy = async (sponsor: Sponsor | null | undefined): Promise<SponsoredOperations | null | typeof UNREADABLE> => {
      if (!sponsor) return null;
      if (!deps.sponsorship) return UNREADABLE;
      let hashes: readonly string[] | null;
      try { hashes = await deps.sponsorship.operations(sponsor.grantId); } catch { return UNREADABLE; }
      return hashes ? { paymaster: sponsor.paymaster, userOpHashes: hashes } : UNREADABLE;
    };
    // "Not this preparation's batch": its calls or block differ, or (a preparation without sponsorship) a bundle the owner did not send — which an
    // earlier, sponsored preparation of the same group may still own.
    const notThis = (x: Awaited<ReturnType<typeof reconcileWalletBatch>>, ops: SponsoredOperations | null) =>
      x.status === 'MISMATCH' && (SUPERSEDED_MISMATCH.has(x.code) || x.code === 'GAS_PAYER_NOT_OWNER' && ops === null);
    const own = sponsorOf(prepared.sponsorship), ownOps = await sponsoredBy(own);
    if (ownOps === UNREADABLE) return { status: 'PENDING' };
    let r = await reconcileWalletBatch(t, group, hashes, typeof prepared.fromBlock === 'string' ? prepared.fromBlock : null, ownOps),
      matched: EvmGroupCalls | null = null, grant = own?.grantId ?? null;
    // A batch the wallet sent under this group's id BEFORE the group was prepared again (its answer was lost, then the preparation expired)
    // carries that earlier preparation's calls: it reconciles against the artifact it was sent from (and is recorded with ITS signed amounts),
    // never as a mismatch of the newer one.
    for (const earlier of notThis(r, ownOps) ? supersededWalletBatches(prepared) : []) {
      const ops = await sponsoredBy(earlier.sponsor);
      if (ops === UNREADABLE) return { status: 'PENDING' };
      const again = await reconcileWalletBatch(t, earlier.group, hashes, earlier.fromBlock, ops);
      if (!notThis(again, ops)) { r = again; matched = earlier.group; grant = earlier.sponsor?.grantId ?? null; break; }
    }
    // The fee the sponsor actually paid replaces its reserved worst case (accounting only: a failure keeps the reservation, never the outcome).
    if (r.status !== 'PENDING' && r.sponsoredOperation && r.gasPaid?.sponsored && grant && deps.sponsorship)
      await deps.sponsorship.settle(grant, r.sponsoredOperation, BigInt(r.gasPaid.amount)).catch(() => undefined);
    const from = matched ? { group: matched } : {};
    // Only a reverted batch FAILED; a mismatch the chain did not revert is UNMATCHED (it may have executed).
    return r.status === 'PENDING' ? r : r.status === 'RECONCILED' ? { status: 'RECONCILED', steps: r.steps, gasPaid: r.gasPaid, transactions: r.transactions, ...from,
      ...r.receipts ? { receipts: r.receipts } : {}, ...r.platformFee ? { platformFee: r.platformFee } : {} }
      : { status: r.status === 'REVERTED' ? 'FAILED' : 'UNMATCHED', code: r.code, gasPaid: r.gasPaid, transactions: r.transactions, ...from };
  }
  const bundler = deps.bundler(group.chain), userOpHash = String(submission.userOpHash);
  const receipt = bundler ? await bundler.receipt(userOpHash).catch(() => null) : null;
  // MASTER-002 (P02): whatever a bundler still holds, an address's first operation that no finalized block includes past its calls' own deadline can pay
  // nobody any more, so its run is not left waiting. MASTER-003 (P08): nor is a Circle-paid one's; its operation hash stays named apart from landed transactions.
  if (!receipt && await firstUseNeverRan(t, group, prepared, deps.now())) return { status: 'FAILED', code: 'FIRST_USE_NOT_INCLUDED', gasPaid: null, transactions: [] };
  const circle = receipt ? null : await circlePastDeadline(t, group, prepared, userOpHash, deps.now());
  if (circle !== null && circle !== 'SPENT') return { status: 'FAILED', code: CIRCLE_OPERATION_NOT_INCLUDED, gasPaid: null, transactions: [], notExecuted: [userOpHash],
    provenAtBlock: circle.notIncludedAt.toString() };
  // Recorded, but the bundler neither has a receipt nor knows it: whether it executed is read from the chain, never taken from the bundler's
  // word (`reconcileLostUserOperation`): it is relayed again (the SAME signed bytes) only while its nonce is provably unconsumed.
  if (!receipt && authorization && (circle === 'SPENT' || bundler && await bundler.known(userOpHash).then(k => !k, () => false)))
    return reconcileLostUserOperation(deps, t, group, prepared, authorization, userOpHash, runOwner, options.observeOnly === true, options.refused ?? null);
  return userOperationOutcome(await reconcileUserOperation(t, group, userOpHash, receipt?.transactionHash ?? null, stagedReconciliationOf(prepared)));
}
/**
 * ADR-0010: what a Circle-paid group's reconciliation checks (its EntryPoint, the pinned paymaster, USDC and the cap); null for any other group. MASTER-002
 * (P02): a first use paid in ETH checks its EntryPoint, that no paymaster paid, and the delegation that landed.
 */
function stagedReconciliationOf(prepared: Prepared): CircleReconciliation | OwnerPaidUpgrade | null {
  const first = firstUseFactsOf(prepared), c = circleFactsOf(prepared);
  if (first) return { entryPoint: first.entryPoint, paymaster: null, delegate: first.upgrade.delegate };
  return c ? { entryPoint: c.entryPoint, paymaster: c.paymaster, usdc: c.usdc, cap: BigInt(c.permitCap), ...c.upgrade ? { delegate: c.upgrade.delegate } : {} } : null;
}
/** The EntryPoint a prepared operation was signed for: one signed in stages (Circle's, or a first use) names its own; FloFi's other owner-paid operations are v0.7. */
const entryPointOf = (prepared: Prepared): string => stagedFactsOf(prepared)?.entryPoint ?? erc4337.ENTRY_POINT_V0_7;
/**
 * What the chain shows of a user operation, as the group's outcome: only a reverted operation FAILED; a mismatch it did not revert is UNMATCHED.
 * ADR-0010 review (C1): a reconciled operation keeps its own-logs receipt (a Circle-paid group may carry an Across deposit, whose delivery is
 * matched from it).
 */
const userOperationOutcome = (r: Awaited<ReturnType<typeof reconcileUserOperation>>): Reconciled => r.status === 'PENDING' ? r
  : r.status === 'RECONCILED' ? { status: 'RECONCILED', steps: r.steps, gasPaid: r.gasPaid, transactions: r.transactions, ...r.receipts ? { receipts: r.receipts } : {},
    ...r.platformFee ? { platformFee: r.platformFee } : {} }
  : { status: r.status === 'REVERTED' ? 'FAILED' : 'UNMATCHED', code: r.code, gasPaid: r.gasPaid, transactions: r.transactions };
/**
 * Resend refusals that decide nothing about the operation (the bundler, the fee market, a pause, beta access): retried on a later pass. A Circle
 * operation's closed relay window (review C2) is decided by the next pass too, from its deadline.
 */
const RESEND_RETRYABLE: ReadonlySet<string> = new Set(['USER_OPERATION_BUNDLER_UNAVAILABLE', 'USER_OPERATION_FEE_TOO_LOW', 'USER_OPERATION_NONCE_INVALID',
  'EXECUTION_PAUSED', 'EXECUTION_PAUSE_CONFIGURATION_INVALID', 'CIRCLE_OPERATION_DEADLINE_PASSED', 'FIRST_USE_DEADLINE_PASSED']);
/**
 * Bounds of the chain search for a forgotten operation's own `UserOperationEvent`: blocks per `eth_getLogs` request (the range the router's log
 * scans use) and requests per pass, newest first, never below the preparation's block when the artifact records one (`fromBlock`). A search
 * that ends without the event proves nothing about where the operation went.
 */
export const USER_OPERATION_LOG_SCAN_BLOCKS = 2_000n, USER_OPERATION_LOG_SCAN_REQUESTS = 50;
const UINT64_MAX = (1n << 64n) - 1n;
/**
 * The current sequence of nonce `key` from an `EntryPoint.getNonce(sender, key)` answer, or null when the answer is not one about that key.
 * EntryPoint v0.7 answers `key << 64 | sequence`; a value without key bits is read as the bare sequence.
 */
export function entryPointNonceSequence(answer: unknown, key: bigint): bigint | null {
  let n: bigint;
  try { n = erc4337.decodeGetNonce(answer); } catch { return null; }
  return n >> 64n === key ? n & UINT64_MAX : n >> 64n === 0n ? n : null;
}
/** Whether the EntryPoint consumed the signed nonce of `op` (its key's sequence moved past it), read with FloFi's own transport; null: unreadable. */
async function userOperationNonceConsumed(t: ChainTransport, op: erc4337.PackedUserOperation, entryPoint: string = erc4337.ENTRY_POINT_V0_7,
  primaryOnly = false): Promise<boolean | null> {
  try {
    const { key, sequence } = erc4337.userOpNonceParts(op.nonce);
    const current = entryPointNonceSequence(await t.rpc('eth_call', [{ to: entryPoint, data: erc4337.getNonceCall(op.sender, key) }, 'latest'],
      primaryOnly ? { primaryOnly } : undefined), key);
    return current === null ? null : current > sequence;
  } catch { return null; }
}
/** Whether an operation's nonce is spent, the finalized block that was read at, and whether it already was there (`final`) or only is at the head. */
type SettledNonce = { readonly spent: boolean; readonly final: boolean; readonly finalized: bigint };
/**
 * A terminal Circle deadline decision needs a chain clock and nonce from the same finalized state. MASTER-003 (P08): and that node's head, so an operation
 * included after its finalized block reads as consumed too, never as one the network left out.
 */
async function circleDeadlineNonce(t: ChainTransport, op: erc4337.PackedUserOperation, entryPoint: string, deadline: number): Promise<SettledNonce | null> {
  const observe = (rpc: ChainTransport['rpc']) => settledNonce(rpc, op, entryPoint, deadline);
  try { return await (t.withReadProvider ? t.withReadProvider('circle-deadline-finality', observe) : observe(t.rpc)); }
  catch { return null; }
}
/** One provider's answer; an answer it cannot give is thrown, so a pool asks its next one. */
async function settledNonce(rpc: ChainTransport['rpc'], op: erc4337.PackedUserOperation, entryPoint: string, deadline: number): Promise<SettledNonce | null> {
  const { key, sequence } = erc4337.userOpNonceParts(op.nonce);
  const block = await rpc('eth_getBlockByNumber', ['finalized', false]) as { number?: string; hash?: string; timestamp?: string } | null;
  if (!block?.number || !/^0x[0-9a-f]{1,16}$/i.test(block.number) || !block.hash || !/^0x[0-9a-f]{64}$/i.test(block.hash)
      || !block.timestamp || !/^0x[0-9a-f]{1,16}$/i.test(block.timestamp)) throw Error('PUBLIC_RPC_HISTORY_UNAVAILABLE');
  if (BigInt(block.timestamp) < BigInt(deadline + CIRCLE_RELAY_MARGIN_SECONDS)) return null;
  const nonceAt = async (at: string) => entryPointNonceSequence(await rpc('eth_call', [{ to: entryPoint, data: erc4337.getNonceCall(op.sender, key) }, at]), key);
  const current = await nonceAt(block.number);
  const confirmed = await rpc('eth_getBlockByNumber', [block.number, false]) as { hash?: string } | null;
  if (current === null || confirmed?.hash?.toLowerCase() !== block.hash.toLowerCase()) return null;
  const finalized = BigInt(block.number);
  if (current > sequence) return { spent: true, final: true, finalized };
  const head = await nonceAt('latest');
  return head === null ? null : { spent: head > sequence, final: false, finalized };
}
/**
 * MASTER-002 (P02): whether the payments of a first use can never run any more: at a FINALIZED block past the deadline its calls carry on chain, the
 * operation's EntryPoint nonce is still unused. In any later block the calls revert, all of them, so an inclusion then costs its network fee and
 * moves nothing else. Unreadable, a deadline the calls do not carry, or a consumed nonce: false (the ordinary observation decides).
 */
async function firstUseNeverRan(t: ChainTransport, group: EvmGroupCalls, prepared: Prepared, now: Date): Promise<boolean> {
  const facts = firstUseFactsOf(prepared); // Any other operation is not this rule's: nothing of it is read.
  return facts !== null && (await noncePastDeadline(t, group, prepared, facts.entryPoint, now))?.spent === false;
}
/** `circleDeadlineNonce` at the deadline the calls carry on chain; null also where they carry none, or it has not passed yet. */
async function noncePastDeadline(t: ChainTransport, group: EvmGroupCalls, prepared: Prepared, entryPoint: string, now: Date): Promise<SettledNonce | null> {
  const deadline = callsDeadlineOf(group);
  if (deadline === null || now.getTime() / 1000 < Number(deadline) + CIRCLE_RELAY_MARGIN_SECONDS) return null;
  try { return await circleDeadlineNonce(t, opOf(prepared.op as SerialOp), entryPoint, Number(deadline)); } catch { return null; }
}
/**
 * MASTER-003 (P08): what the chain says of a Circle-paid operation nobody has a receipt for, once its calls' on-chain deadline passed.
 *   notIncludedAt a FINALIZED block past that deadline where its EntryPoint nonce is unused, as it still is at that node's head, and no event is found: its
 *                 calls did not run, and every later block refuses all of them. The bundler or anyone who holds it may still have it included, which then
 *                 costs the owner its network fee in USDC (its permit never expires; never above the permit's cap) and applies the address upgrade that
 *                 travels with it, if any. So it is said that way, never as "nothing was charged", and the owner can still cancel it on chain.
 *   SPENT         the nonce is used: the operation's own event decides, whatever its bundler holds or answers.
 *   null          not past the deadline, not finalized, unreadable (a refused or partial event search included), contradictory, or another kind of
 *                 operation: the ordinary observation goes on.
 */
async function circlePastDeadline(t: ChainTransport, group: EvmGroupCalls, prepared: Prepared, userOpHash: string, now: Date): Promise<{ readonly notIncludedAt: bigint } | 'SPENT' | null> {
  const facts = circleFactsOf(prepared), nonce = facts && await noncePastDeadline(t, group, prepared, facts.entryPoint, now);
  if (!facts || !nonce) return null;
  if (nonce.spent) return 'SPENT';
  // Up to that finalized block the unused nonce itself says there is no event: only what came after it is searched.
  const seen = await findUserOperationEvent(t, userOpHash, nonce.finalized, facts.entryPoint);
  return seen.state === 'NOT_FOUND' ? { notIncludedAt: nonce.finalized } : null;
}
/**
 * MASTER-003 (P08): what the chain shows of a Circle-paid operation after its group closed as not included at the finalized block `closedAt`. Read-only, and only
 * what a finalized block already holds is told:
 *   an outcome  included after all: its calls reverted and its fee was charged in USDC (CIRCLE_OPERATION_INCLUDED_LATE, with its transaction and that fee);
 *               or its nonce was used by something else and no block since the close holds its event, so it can never be included (CIRCLE_OPERATION_CANCELLED);
 *               or its nonce is used and the search ended before it had read every block since the close (CIRCLE_OPERATION_NUMBER_USED): one of the two, not
 *               said which. Nothing is left to cancel, and the search only gets longer, so it is not left to be asked for ever
 *   null        nothing new, not final yet, or unreadable: it may still be included
 */
export type AfterClose = { readonly code: string; readonly transactions: readonly string[]; readonly gasPaid: GasPaidFact | null };
export async function circleAfterClose(deps: UserFundedDeps, prepared: Prepared, submission: Readonly<Record<string, unknown>>, closedAt: bigint): Promise<AfterClose | null> {
  const group = prepared.group as EvmGroupCalls, t = deps.evm(group.chain), facts = circleFactsOf(prepared), deadline = callsDeadlineOf(group), userOpHash = String(submission.userOpHash);
  if (!t || !facts || deadline === null) return null;
  const seen = await finalEventSearch(t, opOf(prepared.op as SerialOp), facts.entryPoint, userOpHash, closedAt, Number(deadline));
  if (seen?.state === 'NOT_FOUND') return { code: CIRCLE_OPERATION_CANCELLED, transactions: [], gasPaid: null };
  if (seen?.state === 'BOUNDED') return { code: CIRCLE_OPERATION_NUMBER_USED, transactions: [], gasPaid: null };
  if (seen?.state !== 'FOUND') return null;
  const r = userOperationOutcome(await reconcileUserOperation(t, group, userOpHash, seen.transactionHash, stagedReconciliationOf(prepared), true));
  if (r.status === 'PENDING') return null;
  // Its calls carry a deadline that had passed, so they can only have reverted. Anything else contradicts the proof the group closed on: named by its own code.
  return { code: r.status === 'RECONCILED' ? 'USER_OPERATION_NONCE_CONSUMED_UNRECONCILED' : r.code === 'USER_OPERATION_REVERTED' ? CIRCLE_OPERATION_INCLUDED_LATE : r.code,
    transactions: r.transactions, gasPaid: r.gasPaid };
}
/**
 * Where an operation whose nonce is used at a FINALIZED block went, given a block `unusedAt` where it was not: its own event, in no block since, or not decided in
 * the blocks searched. One provider answers all of it: the finalized block whose state says that the nonce is used is one whose logs it has too. Null: not
 * final yet, or unreadable.
 */
async function finalEventSearch(t: ChainTransport, op: erc4337.PackedUserOperation, entryPoint: string, userOpHash: string, unusedAt: bigint, deadline: number): Promise<EventSearch | null> {
  const observe = async (rpc: ChainTransport['rpc']): Promise<EventSearch | null> => {
    const nonce = await settledNonce(rpc, op, entryPoint, deadline);
    if (!nonce?.final || !nonce.spent) return null;
    const seen = await findUserOperationEvent({ ...t, rpc }, userOpHash, unusedAt, entryPoint);
    if (seen.state === 'UNREADABLE' || seen.state === 'REFUSED' || seen.state === 'NOT_FOUND' && seen.through < nonce.finalized) throw Error('PUBLIC_RPC_HISTORY_UNAVAILABLE');
    return seen;
  };
  return (t.withReadProvider ? t.withReadProvider('user-operation-final-event', observe) : observe(t.rpc)).catch(() => null);
}
/**
 * Whether the owner's own cancellation (`EntryPoint.incrementNonce`, the transaction `/approve` offers) is what used this operation's nonce, asked without any log: many
 * public endpoints refuse those. The nonce moves in one block only: it was unused at the block before it and moved by exactly one there, and the owner's successful
 * transaction of that block is the one that moved it. False: anything else, not final, or unreadable.
 */
async function cancelledByOwner(t: ChainTransport, op: erc4337.PackedUserOperation, entryPoint: string, unusedAt: bigint): Promise<boolean> {
  const { key, sequence } = erc4337.userOpNonceParts(op.nonce), owner = op.sender.toLowerCase();
  const observe = async (rpc: ChainTransport['rpc']): Promise<boolean> => {
    const nonce = await settledNonce(rpc, op, entryPoint, 0);
    if (!nonce?.final || !nonce.spent) return false;
    const at = async (block: bigint): Promise<bigint> => {
      const value = entryPointNonceSequence(await rpc('eth_call', [{ to: entryPoint, data: erc4337.getNonceCall(op.sender, key) }, hex(block)]), key);
      if (value === null) throw Error('PUBLIC_RPC_HISTORY_UNAVAILABLE');
      return value;
    };
    let low = unusedAt, high = nonce.finalized;
    if (low >= high || await at(low) !== sequence) return false;
    while (high - low > 1n) { const middle = (low + high) / 2n; if (await at(middle) > sequence) high = middle; else low = middle; }
    if (await at(high) !== sequence + 1n) return false;
    const block = await rpc('eth_getBlockByNumber', [hex(high), true]) as { hash?: unknown; transactions?: unknown } | null;
    if (!Array.isArray(block?.transactions) || typeof block.hash !== 'string') throw Error('PUBLIC_RPC_HISTORY_UNAVAILABLE');
    const own = (block.transactions as { hash?: unknown; from?: unknown; to?: unknown; input?: unknown }[]).filter(tx => String(tx?.from).toLowerCase() === owner
      && String(tx?.to).toLowerCase() === entryPoint.toLowerCase() && String(tx?.input).toLowerCase() === erc4337.incrementNonceCall(key).toLowerCase());
    for (const tx of own) {
      const receipt = await rpc('eth_getTransactionReceipt', [tx.hash]) as { status?: unknown; blockHash?: unknown } | null;
      if (receipt?.status === '0x1' && String(receipt.blockHash).toLowerCase() === block.hash.toLowerCase()) return true;
    }
    return false;
  };
  return (t.withReadProvider ? t.withReadProvider('user-operation-cancellation', observe) : observe(t.rpc)).catch(() => false);
}
type EventSearch = { readonly state: 'FOUND'; readonly transactionHash: string } | { readonly state: 'NOT_FOUND'; readonly through: bigint }
  | { readonly state: 'BOUNDED' } | { readonly state: 'REFUSED' } | { readonly state: 'UNREADABLE' };
/**
 * The transaction carrying the EntryPoint's own `UserOperationEvent` of `userOpHash` (topic1), searched on the chain itself. UNREADABLE: the
 * transport failed or answered malformed (nothing is decided). NOT_FOUND: in no block from `fromBlock` to the head (`through`). BOUNDED: not in the blocks
 * searched before the bound. REFUSED: the transport/provider refuses the search (a method outside its allowlist, a range above its cap), or its node is
 * behind `fromBlock`. MASTER-003 (P08): the last two say nothing about the blocks they did not search.
 */
async function findUserOperationEvent(t: ChainTransport, userOpHash: string, fromBlock: bigint | null, entryPoint: string = erc4337.ENTRY_POINT_V0_7): Promise<EventSearch> {
  let raw: unknown;
  try { raw = await t.rpc('eth_blockNumber', []); } catch { return { state: 'UNREADABLE' }; }
  if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/.test(raw)) return { state: 'UNREADABLE' };
  const hash = userOpHash.toLowerCase(), floor = fromBlock ?? 0n;
  const through = BigInt(raw);
  if (through < floor) return { state: 'REFUSED' };
  const isEvent = (log: unknown): log is { readonly transactionHash: string } => {
    const l = log && typeof log === 'object' ? log as { address?: unknown; topics?: unknown; transactionHash?: unknown; removed?: unknown } : null;
    return !!l && l.removed !== true && typeof l.address === 'string' && l.address.toLowerCase() === entryPoint && Array.isArray(l.topics)
      && String(l.topics[0]).toLowerCase() === erc4337.USER_OPERATION_EVENT_TOPIC && String(l.topics[1]).toLowerCase() === hash
      && typeof l.transactionHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(l.transactionHash);
  };
  for (let to = through, request = 0; to >= floor; to -= USER_OPERATION_LOG_SCAN_BLOCKS, request++) {
    if (request === USER_OPERATION_LOG_SCAN_REQUESTS) return { state: 'BOUNDED' };
    const from = to - USER_OPERATION_LOG_SCAN_BLOCKS + 1n > floor ? to - USER_OPERATION_LOG_SCAN_BLOCKS + 1n : floor;
    let logs: unknown;
    try { logs = await t.rpc('eth_getLogs', [{ address: entryPoint, topics: [erc4337.USER_OPERATION_EVENT_TOPIC, hash], fromBlock: hex(from), toBlock: hex(to) }]); }
    catch (cause) { return codeOf(cause, '') === 'DELEGATION_RPC_UNAVAILABLE' ? { state: 'UNREADABLE' } : { state: 'REFUSED' }; }
    if (!Array.isArray(logs)) return { state: 'UNREADABLE' };
    const event = logs.find(isEvent);
    if (event) return { state: 'FOUND', transactionHash: event.transactionHash.toLowerCase() };
  }
  return { state: 'NOT_FOUND', through };
}
/**
 * P1 review fix: a recorded operation the bundler neither has a receipt for nor knows — never relayed, dropped, or MINED and forgotten (its
 * receipt lookback, another instance). The bundler's word alone decides nothing; the chain does, read with FloFi's own transport:
 *   nonce unconsumed   the operation did not execute yet: the SAME signed bytes are relayed again (its nonce admits it once). A refusal ends the resends and
 *                      never fails it: whoever was handed the bytes can still have them included (MASTER-003 P08 for a Circle-paid operation;
 *                      BUILD-FLOFI-EXECUTION-RELIABILITY-004, P05 FA-03, for every other, which carries no deadline at all). An operation mined meanwhile fails
 *                      the bundler's validation on its spent prefund (AA21) before its nonce (AA25), so the nonce is read again after a refusal.
 *                      Retryable refusals (AA25 included) stay PENDING. A Circle-paid operation (review C2) is resent only before its calls' deadline minus the margin. After the
 *                      deadline, search for a consumed nonce observed in finalized state; an unconsumed one is decided before this
 *                      (`circlePastDeadline`), or stays pending.
 *   nonce consumed     never resent, never FAILED: the operation's own UserOperationEvent is searched on the chain and reconciled from its
 *                      transaction exactly as from a bundler receipt; not found (the owner's revocation consumed the key, or the range cannot be
 *                      searched): UNMATCHED (USER_OPERATION_NONCE_CONSUMED_UNRECONCILED) — funds may have moved, the run needs attention. One whose relay
 *                      was refused is FAILED (USER_OPERATION_CANCELLED) once that is final and every block since its nonce was last seen unused holds no
 *                      event of it, or its owner's own cancellation is what used the nonce: it never ran and never can
 *   unreadable         nothing is decided (PENDING)
 */
async function reconcileLostUserOperation(deps: UserFundedDeps, t: ChainTransport, group: EvmGroupCalls, prepared: Prepared,
  authorization: Readonly<Record<string, unknown>>, userOpHash: string, runOwner: WalletOwner | undefined, observeOnly: boolean, refused: RefusedOperation | null): Promise<Reconciled> {
  let op: erc4337.PackedUserOperation;
  try { op = opOf(prepared.op as SerialOp); } catch { return { status: 'PENDING' }; }
  const entryPoint = entryPointOf(prepared);
  const circleClosed = Boolean(stagedFactsOf(prepared) && !circleRelayOpen(prepared, deps.now()));
  const canRelay = !observeOnly && !circleClosed;
  let consumed = await userOperationNonceConsumed(t, op, entryPoint, canRelay);
  // A fallback can locate positive evidence while the primary is unreachable. An unreadable primary grants no retry.
  if (consumed === null && canRelay && t.withReadProvider && await userOperationNonceConsumed(t, op, entryPoint) === true)
    consumed = true;
  // Review C2: once the relay window closes, examine finalized nonce evidence without rebroadcasting the operation.
  if (consumed !== true && circleClosed) {
    const deadline = circleCallsDeadline(prepared);
    if (deadline === null || !circleDeadlinePassed(prepared, deps.now())) return { status: 'PENDING' };
    consumed = (await circleDeadlineNonce(t, op, entryPoint, deadline))?.spent ?? null;
    if (consumed !== true) return { status: 'PENDING' };
  }
  // SUBMITTED is persisted before the first relay. An old unproven binding can be observed, but its signed bytes cannot be sent again.
  // One signed in stages closes on its calls' own deadline; any other can be included until its nonce is used, so the block it is still unused at is kept.
  const stillUnused = async () => { const n = stagedFactsOf(prepared) ? null : await circleDeadlineNonce(t, op, entryPoint, 0);
    return n && !n.spent ? { unusedAt: n.finalized.toString() } : {}; };
  const kept = async () => !refused || refused.refresh ? await stillUnused() : {};
  if (consumed === false && observeOnly) return { status: 'PENDING', ...refused ? await kept() : {} };
  if (consumed === false) {
    const resent = await relayUserOperation(deps, prepared, authorization, runOwner);
    if (resent.ok || resent.code.startsWith('BETA_') || RESEND_RETRYABLE.has(resent.code)) return { status: 'PENDING' };
    // MASTER-003 (P08): a refusal today says nothing of a Circle-paid operation handed over before it: its calls can run until their deadline, and only a
    // finalized block past it says that they never did (`circlePastDeadline`). Until then it is only observed: refused for good, it is not sent again. A chain
    // read FloFi could not make before sending is no refusal.
    if (/_UNAVAILABLE$/.test(resent.code)) return { status: 'PENDING' };
    if (circleFactsOf(prepared)) return { status: 'PENDING', relayRefused: resent.code };
    // A concurrent pass (the worker and an owner's status poll reconcile without a shared lock) may have handed the same signed bytes to the
    // bundler a moment earlier, and a bundler can refuse that duplicate in words FloFi does not recognise. While the bundler now holds the
    // operation it can still execute: nothing is decided (PENDING; the next pass reads its receipt), never FAILED.
    if (await deps.bundler(group.chain)?.known(userOpHash).catch(() => null) !== false) return { status: 'PENDING' };
    // Keep the post-refusal check on the primary; an archive fallback may not see a concurrent inclusion yet.
    consumed = await userOperationNonceConsumed(t, op, entryPoint, true);
    // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P05, FA-03): a refusal today does not take the signed bytes back from whoever was handed them. FAILED would tell the
    // owner to run the steps again while the first request can still pay: it waits, observed, until its nonce is used.
    if (consumed === false) return { status: 'PENDING', relayRefused: resent.code, ...await kept() };
  }
  if (consumed === null) return { status: 'PENDING' };
  const fromBlock = typeof prepared.fromBlock === 'string' && /^[0-9]{1,20}$/.test(prepared.fromBlock) ? BigInt(prepared.fromBlock) : null;
  const since = refused?.unusedAt ?? null, final = since === null ? null : await finalEventSearch(t, op, entryPoint, userOpHash, since, 0);
  if (final?.state === 'NOT_FOUND' || since !== null && final?.state !== 'FOUND' && await cancelledByOwner(t, op, entryPoint, since)) return { status: 'FAILED', code: USER_OPERATION_CANCELLED, gasPaid: null, transactions: [], notExecuted: [userOpHash] };
  const found = final ?? await findUserOperationEvent(t, userOpHash, since ?? fromBlock, entryPoint);
  // Not in any block yet read, but its nonce's use is not final: nothing is decided.
  if (found.state === 'UNREADABLE' || since !== null && found.state === 'NOT_FOUND') return { status: 'PENDING' };
  if (found.state !== 'FOUND') return { status: 'UNMATCHED', code: 'USER_OPERATION_NONCE_CONSUMED_UNRECONCILED', gasPaid: null, transactions: [] };
  return userOperationOutcome(await reconcileUserOperation(t, group, userOpHash, found.transactionHash, stagedReconciliationOf(prepared), true));
}

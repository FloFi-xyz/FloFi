// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-CROSSCHAIN-UNIVERSAL-001: durable record, Review and attempt shapes of the universal router service. */
import type { SolanaWalletChange, SolanaWalletGuard, UniversalArtifacts } from '@defi-workflow-engine/reference-compiler';
import type { EvidenceBundle, RouteChange, RouterPhase, SemanticWorkflow, UniversalAssetRef, UniversalRecipient, UniversalRoute, UniversalRouteSelection,
  UniversalRoutingProvider } from '@defi-workflow-engine/workflow-contracts';
import type { AllowanceObservation, FinancialObservation } from '../../domain/financial-observation';
import type { DeliveryCredit } from '../../domain/delivery-credit.ts';
import type { ProviderStatusHint } from './relay-provider.ts';
import type { WalletNonceEvidence } from '../../domain/wallet-nonce.ts';
import type { WalletNonceCheck } from './nonce-check.ts';

export const UNIVERSAL_RUN_ID = /^xuni-[a-f0-9]{32}$/;
export type UniversalProvenance = 'PUBLIC_MAINNET' | 'MOCKED';
/** BUILD-FLOFI-MAINNET-EXEC-002: `UNWRAP` — the owner's WETH → ETH unwrap before a native-paid order (`source.unwrap`). */
export type UniversalStep = 'APPROVAL' | 'UNWRAP' | 'DEPOSIT';
export type UniversalAttemptState = 'PREPARED' | 'CANCELLED' | 'SUBMITTING' | 'SUBMISSION_RESULT_UNKNOWN' | 'NOT_FOUND' | 'PENDING' | 'CONFIRMED' | 'REVERTED' |
  'RECONCILIATION_REQUIRED';
export const UNIVERSAL_ACTIVE: readonly UniversalAttemptState[] = ['PREPARED', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'];
export const UNIVERSAL_OBSERVABLE: readonly UniversalAttemptState[] = ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'];
export const UNIVERSAL_TERMINAL: readonly UniversalAttemptState[] = ['CANCELLED', 'NOT_FOUND', 'CONFIRMED', 'REVERTED', 'RECONCILIATION_REQUIRED'];
export const UNIVERSAL_SETTLING: readonly RouterPhase[] = ['SOURCE_CONFIRMED', 'IN_FLIGHT', 'DESTINATION_OBSERVED', 'RECOVERY_REQUIRED'];

export type EvmTx = { readonly nonce?: string; readonly chainId: string; readonly from: string; readonly to: string; readonly data: string; readonly value: string; readonly gas: string;
  readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string };
type AttemptBase = { readonly attemptId: string; readonly step: UniversalStep; readonly state: UniversalAttemptState; readonly reviewCommitment: string;
  readonly createdAt: string; readonly transactionHash: string | null; readonly reconciled: boolean; readonly note: string | null };
export type UniversalEvmAttempt = AttemptBase & { readonly ecosystem: 'EVM'; readonly nonce: string; readonly preparedAtBlock: number; readonly tx: EvmTx;
  readonly replacementHash: string | null; readonly conflictingTransactionHash?: string; readonly receipt: { readonly transactionHash: string; readonly status: 0 | 1; readonly blockNumber: number; readonly blockHash: string;
    readonly from: string; readonly gasCostWei: string; readonly submissionKind: 'DIRECT' | 'DELEGATED_SINGLE' } | null;
  /** Durable cursor of the order-log scan used when the hash was lost. */ readonly depositScanFrom?: number;
  /** BUILD-P0-MAINNET-EXECUTION-RELIABILITY: both sides of a pre-send wallet nonce refusal (CANCELLED attempts only). */ readonly nonceCheck?: WalletNonceCheck };
export type UniversalSolanaAttempt = AttemptBase & { readonly ecosystem: 'SOLANA'; readonly step: 'DEPOSIT'; readonly messageHash: string;
  readonly preparedAtHeight: number; readonly lastValidBlockHeight: number;
  /** The owner-signed bytes FloFi verified and broadcast (base64), kept for reconciliation against the landed transaction. */ readonly transaction: string | null;
  readonly walletGuard: SolanaWalletGuard | null; readonly feeLamports: string | null;
  /** What the wallet altered in refused bytes (public keys, counts, hashes and the data of a Lighthouse check it added, which can hold the least balance it expects: never a signature, never for a model or analytics). */ readonly walletChange?: SolanaWalletChange };
export type UniversalAttempt = UniversalEvmAttempt | UniversalSolanaAttempt;

export type TokenFacts = { readonly chainId: string; readonly kind: 'NATIVE' | 'TOKEN'; readonly address: string | null; readonly decimals: number; readonly symbol: string;
  /** Solana mints: the owning token program, read on chain. */ readonly program: 'spl-token' | 'token-2022' | null; readonly verifiedOnChain: true };
export type ProviderConsideration = { readonly provider: UniversalRoutingProvider; readonly outcome: 'SELECTED' | 'AVAILABLE' | 'REFUSED' | 'UNAVAILABLE' | 'NOT_EXECUTABLE';
  readonly code: string | null; readonly expectedOutput: string | null; readonly minimumOutput: string | null; readonly routeCommitment: string | null };
export type EvmReviewSource = { readonly ecosystem: 'EVM'; readonly chainId: number; readonly block: { readonly number: number; readonly hash: string; readonly timestamp: number };
  readonly balance: string; readonly nativeBalance: string; readonly allowance: string | null; readonly nonce: string; readonly depositoryCodeSha256: string;
  readonly approvals: readonly { readonly token: string; readonly spender: string; readonly amount: string; readonly currentAllowance: string; readonly required: boolean }[];
  readonly calls: readonly { readonly purpose: 'APPROVAL' | 'UNWRAP' | 'BRIDGE_DEPOSIT'; readonly to: string; readonly data: string; readonly value: string; readonly gasUsed: string;
    readonly gasLimit: string; readonly l1FeeUpperBoundWei: string | null }[];
  readonly fees: { readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string; readonly gasLimitTotal: string; readonly executionFeeUpperBoundWei: string;
    readonly l1FeeUpperBoundWei: string | null; readonly totalUpperBoundWei: string | null };
  readonly simulation: { readonly provenance: 'TRANSACTION_SIMULATION'; readonly method: 'eth_simulateV1'; readonly block: number;
    readonly calls: readonly { readonly purpose: 'APPROVAL' | 'UNWRAP' | 'BRIDGE_DEPOSIT'; readonly gasUsed: string }[]; readonly orderId: string; readonly ownerDebit: string;
    readonly notSimulated: readonly ['DESTINATION_DELIVERY', 'SOLVER_BEHAVIOUR', 'REFUND'] } };
export type SolanaReviewSource = { readonly ecosystem: 'SOLANA'; readonly slot: number; readonly balance: string; readonly lamports: string;
  readonly program: { readonly id: string; readonly programData: string; readonly authority: string | null; readonly deploymentSlot: number };
  readonly message: string; readonly messageHash: string; readonly unsignedTransaction: string; readonly blockhash: string; readonly lastValidBlockHeight: number;
  readonly computeUnitLimit: number; readonly computeUnitPrice: string; readonly estimatedFeeLamports: string; readonly vaultTokenCreationLamports: string;
  /** KAN-158: the most network fee this Review authorizes (`domain/bridge-fee-authorization.ts`). Absent on Reviews made before it: their fee may not change. */ readonly maximumFeeLamports?: string;
  readonly simulation: { readonly provenance: 'TRANSACTION_SIMULATION'; readonly method: 'simulateTransaction'; readonly slot: number; readonly unitsConsumed: number;
    readonly orderId: string; readonly ownerDebit: string; readonly notSimulated: readonly ['DESTINATION_DELIVERY', 'SOLVER_BEHAVIOUR', 'REFUND'] };
  /**
   * BUILD-FLOFI-MAYAN-INTEGRATION-001: a Mayan FAST_MCTP Review — the one-use CCTP message account that already signed `unsignedTransaction`
   * (the owner's signature slot is empty), the bridge ledger and its seed, and the redeem fee bound in the message. Absent for Relay.
   * `signsAfterWallet` (KAN-164): the account's key is in the owner's browser and signs only after their wallet; both slots of `unsignedTransaction` are empty.
   */
  readonly mayan?: { readonly signsAfterWallet?: true; readonly messageAccount: string; readonly ledger: string; readonly randomKey: number; readonly redeemFee: string };
  /**
   * BUILD-FLOFI-MULTICHAIN-AUTOMATION-001 (P02): a Mayan Swift V2 Review — the order hash, its state account and the state's token account, and the
   * address lookup tables (read by FloFi from the chain) the owner-signed v0 message uses. The owner is the only signer.
   */
  readonly mayanSwift?: { readonly orderHash: string; readonly state: string; readonly stateAccount: string; readonly lookupTables: Readonly<Record<string, readonly string[]>> } };
export type UniversalReview = {
  readonly format: 'flofi.universal-bridge-review.v1'; readonly commitment: string;
  readonly owner: string; readonly recipient: string; readonly recipientKind: 'CONNECTED_OWNER' | 'CONNECTED_DESTINATION_WALLET' | 'EXPLICIT'; readonly recipientHasCode: boolean;
  readonly workflowHash: string; readonly revision: number; readonly nodeId: string; readonly observedAt: string; readonly expiresAt: string;
  readonly intent: { readonly sourceChain: string; readonly destinationChain: string; readonly inputAsset: UniversalAssetRef; readonly outputAsset: UniversalAssetRef;
    readonly amount: string; readonly recipient: UniversalRecipient; readonly slippageBps: number; readonly providers: readonly UniversalRoutingProvider[];
    readonly selection: UniversalRouteSelection };
  readonly selection: { readonly policy: UniversalRouteSelection; readonly selected: UniversalRoutingProvider; readonly considered: readonly ProviderConsideration[] };
  readonly route: UniversalRoute; readonly routeCommitment: string;
  readonly tokens: { readonly input: TokenFacts; readonly output: TokenFacts };
  readonly source: EvmReviewSource | SolanaReviewSource;
  /** `recipientBalance`: base units at Review; `NOT_OBSERVED` on Bitcoin (BTC-NATIVE-001: FloFi does not read Bitcoin holdings). */
  readonly destination: { readonly chainId: string; readonly position: { readonly kind: 'BLOCK' | 'SLOT'; readonly height: number }; readonly recipientBalance: string;
    /**
     * BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident C): a Solana token delivery's recipient associated token account, read at Review. MISSING:
     * the provider creates it on delivery and its rent is part of the provider's destination fee (Relay does not separate it; included in the
     * quote, never charged again by FloFi). Absent for EVM and native SOL deliveries, and on Reviews made before this field existed.
     */
    readonly recipientTokenAccount?: 'EXISTS' | 'MISSING' };
  readonly deadlines: { readonly reviewExpiresAt: string; readonly quoteExpiresAt: string; readonly orderDeadline: number };
  /**
   * FloFi's fee per completed workflow (disclosure at Review): 80 bps since BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001, 10 bps on earlier Reviews.
   * Collection is recorded as an obligation only —
   * on-chain settlement requires an owner decision (see fee-obligation.ts and the build report). Provider fees are the route's itemized lines.
   */
  readonly feePolicy: { readonly flofiFee: 'WORKFLOW_0_1_PCT' | 'WORKFLOW_0_80_PCT'; readonly flofiFeeRateBps: 10 | 80; readonly flofiFeeBasis: 'COMPLETED_WORKFLOW_INPUT';
    readonly flofiFeeCollection: 'OBLIGATION_RECORDED'; readonly networkFeeUpperBound: string; readonly networkFeeSymbol: string;
    readonly networkFeeDecimals: number };
  /** Owner signatures this route needs on the source chain, and whether anything is needed on the destination chain. */
  readonly authorizations: { readonly sourceSignatures: number; readonly destinationAuthorization: 'NONE' };
  readonly artifacts: UniversalArtifacts;
};
export type SourceSettlement = { readonly chainId: string; readonly transactionHash: string; readonly position: { readonly kind: 'BLOCK' | 'SLOT'; readonly height: number };
  readonly blockHash: string | null; readonly timestamp: number | null; readonly orderId: string; readonly ownerDebit: string; readonly final: boolean;
  readonly confirmedAt: string;
  /** BUILD-NORA-002: the LayerZero message GUID, read from the confirmed source receipt's `OFTSent` (LayerZero runs only). */
  readonly messageGuid?: string;
  /**
   * BUILD-NORA-002: the LayerZero messaging fee: quoted at the Review, sent as the transaction's value, and `paid` (the value minus the endpoint's
   * same-transaction refund) when the owner's native balance across the send's block isolates it (null: another movement of the owner in that block).
   */
  readonly messagingFee?: { readonly quoted: string; readonly sent: string; readonly paid: string | null } };
export type DestinationDelivery = { readonly chainId: string; readonly transactionHash: string; readonly position: { readonly kind: 'BLOCK' | 'SLOT'; readonly height: number };
  readonly blockHash: string | null; readonly timestamp: number | null; readonly recipient: string; readonly token: string; readonly amount: string;
  /** `MAYAN_CCTP_V2_V1`: the redemption of the run's exact Circle CCTP V2 message and attestation by the pinned Mayan FastMCTP (Mayan runs only). */
  readonly orderBound: boolean; readonly orderProof?: 'RELAY_EVM_TOKEN_V1' | 'MAYAN_CCTP_V2_V1' | 'MAYAN_SWIFT_V2_V1' | 'LAYERZERO_OFT_V2_V1';
  /** BUILD-NORA-002 `CHAIN_SCAN`: found by FloFi on the destination chain from the message GUID (LayerZero has no provider status FloFi reads). */
  readonly discoveredBy: 'PROVIDER_HINT' | 'CHAIN_SCAN'; readonly contentHash: string; readonly final: boolean };
export type RefundRecord = { readonly chainId: string; readonly transactionHash: string; readonly recipient: string; readonly token: string; readonly amount: string };
export type UniversalFeeObligation = {
  readonly rateBps: 10 | 80; readonly basis: 'COMPLETED_WORKFLOW_INPUT';
  readonly notional: { readonly chainId: string; readonly token: string; readonly symbol: string; readonly decimals: number; readonly amount: string };
  readonly feeAmount: string; readonly status: 'OBLIGATED' | 'WAIVED'; readonly collection: 'NOT_SETTLED'; readonly reason: string | null;
};
export type UniversalEvidence = { readonly bundle: EvidenceBundle; readonly bundleHash: string; readonly evidenceClass: 'MAINNET_EXECUTED' | 'MOCKED';
  readonly route: { readonly provider: UniversalRoutingProvider; readonly protocol: string; readonly routeCommitment: string; readonly orderId: string; readonly manifestHash: string };
  readonly source: SourceSettlement; readonly destination: DestinationDelivery; readonly recipient: string; readonly minimumOutput: string; readonly received: string;
  readonly feeObligation: UniversalFeeObligation;
  readonly transactions: readonly { readonly chain: string; readonly step: string; readonly transactionHash: string; readonly explorer: string }[];
  readonly reconciliation: 'RECONCILED'; readonly observedAt: string };
export type UniversalVerdict = 'PENDING' | 'RECONCILED' | 'DIVERGENT' | 'FAILED' | 'REFUNDED';
export type UniversalRecord = { readonly format: 'flofi.universal-bridge-run.v1'; readonly observation?: FinancialObservation; readonly allowanceObservation?: AllowanceObservation; readonly id: string; readonly provenance: UniversalProvenance;
  readonly workflow: SemanticWorkflow; readonly owner: string; readonly review: UniversalReview; readonly authorization: string | null; readonly phase: RouterPhase;
  readonly attempts: readonly UniversalAttempt[]; readonly source: SourceSettlement | null; readonly destination: DestinationDelivery | null; readonly refund: RefundRecord | null;
  readonly lastHint: ProviderStatusHint | null; readonly routeChanges: readonly RouteChange[]; readonly requote: boolean; readonly evidence: UniversalEvidence | null;
  readonly verdict: UniversalVerdict; readonly error: string | null;
  /** The delivered amount proven on the destination chain (what a later bound step may spend). */ readonly received: string | null;
  /** What the next step may count on before the run reconciles (`domain/delivery-credit.ts`): written by the observation of a verified delivery, never evidence of the run. */
  readonly credit?: DeliveryCredit & {
    /** The verified delivery, for a provider whose `destination` is recorded only once final (Mayan). */ readonly delivery?: DestinationDelivery };
  /** Durable FloFi 0.1% obligation (or waiver) once the run reaches a terminal verdict; null while PENDING. */ readonly feeObligation: UniversalFeeObligation | null;
  /** BUILD-NORA-002: the next destination block a LayerZero run's EVM delivery scan reads (a durable cursor; absent until the first scan). */
  readonly layerZeroScanFrom?: number;
  /**
   * BTC-NATIVE-001: informational depth of a verified, order-bound Bitcoin delivery that is not final yet (0 = in the mempool). Never evidence:
   * the delivery is recorded in `destination` only at final depth.
   */
  readonly bitcoinDelivery?: { readonly transactionHash: string; readonly confirmations: number; readonly required: number; readonly amount: string;
    readonly observedAt: string } };
export type UniversalWalletDiagnostic = { attemptId?: string; invoked: boolean; calls: { method: string; submission?: boolean; result?: string | null; error?: unknown }[]; code: string; rejectionCode?: number;
  /** BUILD-P0-MAINNET-EXECUTION-RELIABILITY: the wallet's side of a pre-send nonce refusal (two counts and their relation; nothing else). */
  nonce?: WalletNonceEvidence };
export type UniversalBegin = { readonly record: UniversalRecord; readonly attempt: UniversalAttempt } &
  ({ readonly ecosystem: 'EVM'; readonly transaction: EvmTx } | { readonly ecosystem: 'SOLANA'; readonly unsignedTransaction: string; readonly walletChain: 'solana:mainnet' });

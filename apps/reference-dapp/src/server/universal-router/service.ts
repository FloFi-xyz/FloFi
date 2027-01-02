// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001: the universal Cross-chain Router service — any of the five FloFi mainnets to any other.
 *
 * One implementation on the `ExecutionStorage` port (files locally, PostgreSQL in the cloud). It never signs: it asks the allowed
 * routing providers for routes, keeps only routes FloFi can verify and execute (Relay's Depository, rebuilt byte for byte), simulates
 * the exact source transactions (EVM `eth_simulateV1`; Solana `simulateTransaction` of the exact v0 message), binds a Review
 * commitment over the route, the order, the transactions and the artifact chain, persists each attempt before the owner's wallet is
 * asked, and observes and reconciles both chains. Provider status is a hint: delivery and refunds are proven on chain.
 *
 * EVM source: the owner's wallet signs and sends each reviewed call (an exact approval when the allowance is short, then the deposit).
 * Solana source: the owner's wallet signs the reviewed message (Phantom may append verified Lighthouse assertions, HOTFIX #120); FloFi
 * verifies the signed bytes and broadcasts them once (observation may re-send those exact bytes of an accepted attempt while their blockhash is valid:
 * same signature, at most one execution; BUILD-FLOFI-RELIABILITY-FIX-001).
 *
 * Concurrency (HOTFIX-WORKFLOW-CONCURRENCY-001): identity is per transaction, never per owner. EVM attempts claim (owner, chain, nonce)
 * and the provider order id; Solana attempts claim the reviewed message hash, the owner signature and the order id; a delivery
 * transaction is claimed by exactly one run. Any number of independent bridges — identical ones included, each with its own quote,
 * order, Review and signature — may be in flight at once.
 *
 * Run = append-only snapshot log `xuni-<32 hex>.jsonl`; phases follow `ROUTER_PHASE_TRANSITIONS`; terminal phases never change.
 */
import { createHash, randomBytes } from 'node:crypto';
import { resolveWorkflowCapability, UNIVERSAL_ROUTER_DEPLOYMENT, type UniversalEvmDeployment, type UniversalRouterDeployment } from '@defi-workflow-engine/action-registry';
import { createBaseSepoliaReviewContext, validateAuthoringWorkflow } from '@defi-workflow-engine/reference-linter';
import { associatedTokenAddress, compileUniversalArtifacts, decodeOftSentLog, decodeRelayDepositLog, OFT_SENT_TOPIC, decodeSplTokenAccount, describeSolanaWalletChange, encodeErc20ApproveExact, readSolanaAccounts,
  isStrictSolanaSigner, solanaAddress, verifySignedSolanaSwap, verifySolanaCluster, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID, type SignedSolanaTransaction, type SolanaRpc,
  type SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import { assertRouterTransition, canonicalUniversalAddress, compareUniversalRoutes, hashArtifactBytes, isUniversalQuoteSubject, l1FeeReviewBound, networkFeeWithinAuthorization, ROUTER_PHASES,
  universalMessagingFee, universalNetworkOfChain, universalRouteCommitment,
  validateUniversalBridgeWorkflow, type EvidenceBundle, type RouteChange, type RouterPhase, type SemanticWorkflow, type UniversalBridgeFields, type UniversalNetwork,
  type UniversalRoute, type UniversalRoutingProvider, type UniversalToken } from '@defi-workflow-engine/workflow-contracts';
import { validateArtifact } from '@defi-workflow-engine/workflow-contracts/schemas';
import { utf8, type ExecutionStorage } from '@defi-workflow-engine/reference-executor';
import type { Rpc } from '../public-testnet-service.ts';
import { solanaTransactionClaim } from '../solana-transaction-claim.ts';
import { observeEvmAllowance, retainAllowanceObservation } from '../allowance-observation.ts';
import * as evm from './evm-chain.ts';
import { inOrder, started, withReadScope, type Started } from '../ordered-reads.ts';
import { discoverEvmNonce, legacyUnprovenApproval, sameEvmIntent } from '../evm-submission-discovery.ts';
import * as sol from './solana-chain.ts';
import { isPinnedWrappedNative, relayBitcoinOutputRefusal, type ProviderStatusHint, type UniversalProviderAdapter, type UniversalQuoteRequest } from './relay-provider.ts';
import { feeObligationFor, flofiFeePolicy, reviewedFeeRate } from './fee-obligation.ts';
import { refusalNote, WALLET_NONCE_REFUSAL } from '../../domain/wallet-nonce.ts';
import { isBitcoinQuotePolicyRefusal } from '../../domain/bridge-failure.ts';
import { nativeDestinationRefund } from '../../domain/financial-observation.ts';
import { collectionOfWorkflow } from '../../domain/collected-fees.ts';
import { creditFollows, creditOf } from '../../domain/delivery-credit.ts';
import { evmDeepEnough, evmDeliveryCredit, newestAsSafe } from '../delivery-credit.ts';
import { bridgeSpent, WRAPPED_SOL } from '../position-exit-receipt.ts';
import { chainRelationOf, type WalletNonceCheck } from './nonce-check.ts';
import { assertUnwrapEffects, unwrapCall, wrappedNativeOf } from './wrapped-native.ts';
import { bitcoinTip, verifyBitcoinCredit, type BitcoinReader } from './bitcoin-chain.ts';
import { UNIVERSAL_ACTIVE, UNIVERSAL_OBSERVABLE, UNIVERSAL_RUN_ID, UNIVERSAL_SETTLING, UNIVERSAL_TERMINAL, type DestinationDelivery, type EvmReviewSource, type EvmTx,
  type ProviderConsideration, type SolanaReviewSource, type SourceSettlement, type TokenFacts, type UniversalAttempt, type UniversalBegin, type UniversalEvidence,
  type UniversalEvmAttempt, type UniversalProvenance, type UniversalRecord, type UniversalReview, type UniversalSolanaAttempt, type UniversalWalletDiagnostic } from './types.ts';

import type { RouterRecord } from '../router-service.ts';
import { bestPreparedBridge, certifiedBridgeCandidates, stopsBridgeSelection } from './requests.ts';
import type { MayanProviderAdapter } from './mayan-provider.ts';
import { assertMayanEvmAdmission, assertMayanEvmSourceEffects, findMayanEvmDelivery, MAYAN_FORWARDER, mayanEvmRouteIntent } from './mayan-evm.ts';
import { assertMayanAdmission, assertMayanHandoff, buildMayanSolanaSource, findMayanDelivery, mayanRouteTerms, mayanSignedTransaction,
  mayanSourceLanded } from './mayan-execution.ts';
import { assertMayanSwiftAdmission, buildMayanSwiftSource, findMayanSwiftDelivery, isMayanSwift, mayanSwiftFees, mayanSwiftSourceLanded,
  type MayanSwiftBuilder } from './mayan-swift.ts';
import { assertLayerZeroAdmission, assertLayerZeroRoute, assertLayerZeroSourceEffects, findLayerZeroDelivery, LAYERZERO_CURSOR_STEP, LAYERZERO_SEND_GAS_BOUND, layerZeroScanUrl,
  type LayerZeroOftAdapter } from './layerzero-oft.ts';
import { outsideQuoteNative, rankByDominance, rankByNetValue, type RouteCost, type UniversalPriceReader } from './route-economics.ts';
import { bridgeFeeAuthorization } from '../../domain/bridge-fee-authorization.ts';
import { provenSolanaDecision, rebroadcastSolanaTransaction, solanaHandoffWindowOpen } from '../solana-landing.ts';

export * from './types.ts';
export { FLOFI_WORKFLOW_FEE_BPS, flofiFeeAmount, flofiFeePolicy, feeObligationFor } from './fee-obligation.ts';
const fail = (code: string): never => { throw new Error(code); };
const isObject = evm.isObject;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const REFUSALS = [4001, 4100, 4200];
/** Provider failures that say nothing about the route (retry later) rather than "the reviewed route is no longer offered". */
/**
 * KAN-143: a provider failure that says nothing of the route and usually ends at once (a limit on requests, a server error, a dropped connection, an unreadable answer).
 * The re-check just before the wallet asks once more after a pause; a timeout already took all the time a request has, and an access or address error answers the same.
 */
const PASSING = /_(HTTP_(?:425|5\d\d)|RATE_LIMITED|UNAVAILABLE|RESPONSE_INVALID)$/, REQUOTE_PAUSE_MS = 700;
const AVAILABILITY = /_(HTTP_\d+|RATE_LIMITED|TIMEOUT|UNAVAILABLE|RESPONSE_TOO_LARGE|RESPONSE_INVALID|URL_INVALID)$/;
const SCAN_BLOCKS = 2_000, SCAN_WINDOWS = 5;
/** BUILD-FLOFI-MAYAN-INTEGRATION-001: Review failures that belong to one route (not to the owner or the chain): the next executable route may be reviewed. */
const ROUTE_OWN_FAILURE = /^(UNIVERSAL_(UNEXPECTED_CONTRACT|ROUTE_TRANSACTION_INVALID|SIMULATION_(?!UNAVAILABLE)[A-Z_]+|SIMULATED_[A-Z_]+|QUOTE_EXPIRED|PROVIDER_[A-Z_]+)|RELAY_[A-Z_]+|MAYAN_[A-Z_]+|LAYERZERO_[A-Z_]+)$/;
const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
/**
 * Routing providers whose routes the universal router discovers and compares but cannot yet execute, and why (stated, never hidden).
 * For Mayan this refusal applies to requests outside the executable FAST_MCTP bridge and order paths.
 */
export const UNIVERSAL_NOT_EXECUTABLE: Readonly<Record<Exclude<UniversalRoutingProvider, 'relay'>, string>> = Object.freeze({
  lifi: 'LIFI_BRIDGE_VERIFIER_NOT_IMPLEMENTED', mayan: 'MAYAN_ROUTE_NOT_EXECUTABLE', across: 'ACROSS_EXECUTES_ON_CERTIFIED_ROUTER',
  // BUILD-NORA-002: refined per request by the adapter (`LAYERZERO_ASSET_NOT_REGISTERED`, `LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED`, …).
  layerzero: 'LAYERZERO_ROUTE_NOT_REGISTERED' });
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().filter(k => (value as Record<string, unknown>)[k] !== undefined)
    .map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
}
const digest = (value: unknown) => '0x' + createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex');
export function universalReviewCommitment(review: UniversalReview): string { const rest: Record<string, unknown> = { ...review }; delete rest.commitment; return digest(rest); }
export const universalEvidenceClass = (provenance: UniversalProvenance): UniversalEvidence['evidenceClass'] => provenance === 'PUBLIC_MAINNET' ? 'MAINNET_EXECUTED' : 'MOCKED';
export const universalExplorerTx = (chain: string, hash: string, deployment: UniversalRouterDeployment = UNIVERSAL_ROUTER_DEPLOYMENT) =>
  (chain.startsWith('solana:') ? deployment.solana.explorer : chain === deployment.bitcoin.chain ? deployment.bitcoin.explorer : deployment.evm[chain]?.explorer ?? '') + 'tx/' + hash;

/** Append-only run history: identity, reviewed transactions, terminal states, settlements and evidence never change; phases only move forward. */
export function validateUniversalLog(bytes: Uint8Array): void {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!text.endsWith('\n') || bytes.length > 16_777_216) fail('UNIVERSAL_STORE_CORRUPT');
  let prior: UniversalRecord | null = null;
  const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
  for (const line of text.trimEnd().split('\n')) {
    let run: UniversalRecord;
    try { run = JSON.parse(line) as UniversalRecord; } catch { return fail('UNIVERSAL_STORE_CORRUPT'); }
    const r = run.review;
    if (!isObject(run) || run.format !== 'flofi.universal-bridge-run.v1' || !UNIVERSAL_RUN_ID.test(String(run.id)) || !['MOCKED', 'PUBLIC_MAINNET'].includes(run.provenance) ||
        typeof run.owner !== 'string' || !isObject(run.workflow) || !isObject(r) || r.owner !== run.owner || r.commitment !== universalReviewCommitment(r) ||
        r.routeCommitment !== universalRouteCommitment(r.route) || r.route.depositor !== run.owner || r.route.recipient !== r.recipient ||
        r.source.ecosystem !== universalNetworkOfChain(r.route.sourceChain)?.ecosystem ||
        r.source.ecosystem === 'SOLANA' && r.source.maximumFeeLamports !== undefined && !validFeeCeiling(r.source, r.feePolicy.networkFeeUpperBound) ||
        (run.authorization !== null && run.authorization !== r.commitment) || !(ROUTER_PHASES as readonly string[]).includes(run.phase) ||
        !Array.isArray(run.attempts) || run.attempts.length > 16 || !['PENDING', 'RECONCILED', 'DIVERGENT', 'FAILED', 'REFUNDED'].includes(run.verdict) ||
        new Set(run.attempts.map(a => a.attemptId)).size !== run.attempts.length ||
        run.attempts.some(a => !isObject(a as unknown) || !a.attemptId.startsWith(run.id + '.') || a.ecosystem !== r.source.ecosystem ||
          (a.ecosystem === 'EVM' && a.tx.from !== run.owner) || (a.reconciled && a.state !== 'CONFIRMED')) ||
        run.attempts.filter(a => UNIVERSAL_ACTIVE.includes(a.state)).length > 1 || run.attempts.filter(a => a.step === 'DEPOSIT' && a.state === 'CONFIRMED').length > 1 ||
        (run.verdict === 'RECONCILED') !== (run.evidence !== null) || (run.verdict === 'RECONCILED') !== (run.phase === 'RECONCILED') ||
        (run.evidence !== null && (run.evidence.evidenceClass !== universalEvidenceClass(run.provenance) || run.evidence.bundle?.environment !== run.evidence.evidenceClass)) ||
        (run.evidence !== null && (run.destination === null || run.source === null)) || (run.destination !== null && run.source === null) ||
        // A Mayan run settles only on its proven CCTP message; only an order (payload 3) can be refunded, to its own recipient on the destination chain.
        (r.route.provider === 'mayan' ? (
          run.destination !== null && (run.destination.orderProof !== (r.route.order.kind === 'MAYAN_SWIFT_V2' ? 'MAYAN_SWIFT_V2_V1' : 'MAYAN_CCTP_V2_V1') ||
            !run.destination.orderBound || !run.destination.final ||
            run.destination.chainId !== r.route.destinationChain || run.destination.recipient !== r.route.recipient ||
            run.destination.position.kind !== (universalNetworkOfChain(r.route.destinationChain)?.ecosystem === 'SOLANA' ? 'SLOT' : 'BLOCK') ||
            run.destination.token !== (r.route.outputToken.address ?? 'native') || !/^[1-9][0-9]*$/.test(run.destination.amount) ||
            BigInt(run.destination.amount) < BigInt(r.route.minimumOutput)) ||
          // BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: a Swift order is refunded on Solana, to the owner, in the token it locked.
          run.refund !== null && (r.route.order.kind === 'MAYAN_SWIFT_V2'
            ? run.refund.recipient !== r.route.depositor || run.refund.chainId !== r.route.sourceChain
            : r.route.order.orderData.mode !== 'FAST_MCTP_ORDER' || run.refund.recipient !== r.route.recipient || run.refund.chainId !== r.route.destinationChain) ||
            run.refund !== null && (run.refund.token !== r.route.order.refunds[0]?.currency ||
            !/^[1-9][0-9]*$/.test(run.refund.amount) || run.destination !== null))
          // BUILD-NORA-002: a LayerZero run settles only on the destination OFT's receipt of its own GUID, exactly the reviewed amount to the reviewed
          // recipient; it has no refund path, and its source records the GUID.
          : r.route.provider === 'layerzero' ? (run.refund !== null || run.source !== null && !/^0x[0-9a-f]{64}$/.test(run.source.messageGuid ?? '') ||
            run.source?.messagingFee !== undefined && (!validMessagingFee(run.source.messagingFee) || run.source.messagingFee.quoted !== String(universalMessagingFee(r.route)) ||
              r.route.source.ecosystem !== 'EVM' || run.source.messagingFee.sent !== r.route.source.deposit.value) ||
            run.destination !== null && (run.destination.orderProof !== 'LAYERZERO_OFT_V2_V1' || !run.destination.orderBound ||
              run.destination.chainId !== r.route.destinationChain || run.destination.recipient !== r.route.recipient || run.destination.token !== r.route.outputToken.address ||
              run.destination.amount !== r.route.minimumOutput ||
              run.destination.position.kind !== (universalNetworkOfChain(r.route.destinationChain)?.ecosystem === 'SOLANA' ? 'SLOT' : 'BLOCK')))
          : run.destination?.orderProof !== undefined && (run.destination.orderProof !== 'RELAY_EVM_TOKEN_V1' || !run.destination.orderBound ||
            run.destination.position.kind !== 'BLOCK' || run.destination.token === 'native')) ||
        (run.phase !== 'RECONCILIATION_REQUIRED' && (UNIVERSAL_SETTLING.includes(run.phase) || run.phase === 'RECONCILED' || run.phase === 'REFUNDED') !== (run.source !== null)) ||
        (run.phase === 'REFUNDED') !== (run.refund !== null) || (run.phase === 'REFUNDED') !== (run.verdict === 'REFUNDED') ||
        (run.phase === 'FAILED') !== (run.verdict === 'FAILED') || (run.phase === 'RECONCILIATION_REQUIRED') !== (run.verdict === 'DIVERGENT') ||
        (['AUTHORIZED', 'SOURCE_SUBMITTED'].includes(run.phase) ? run.authorization !== r.commitment : run.authorization !== null) ||
        (run.phase === 'SOURCE_SUBMITTED' && !run.attempts.some(a => a.step === 'DEPOSIT' && UNIVERSAL_OBSERVABLE.includes(a.state))) ||
        run.credit !== undefined && (!creditOf(run.credit) || !(run.destination ?? run.credit.delivery)?.orderBound || run.credit.delivery !== undefined &&
          (run.credit.delivery.chainId !== r.route.destinationChain || run.credit.delivery.recipient !== r.route.recipient || run.credit.delivery.token !== (r.route.outputToken.address ?? 'native'))) ||
        typeof run.requote !== 'boolean' || (run.requote && run.phase !== 'PREPARED') || (run.received !== null && run.destination?.amount !== run.received) ||
        (run.verdict === 'PENDING') !== (run.feeObligation === null) ||
        (run.verdict === 'RECONCILED' && (run.feeObligation?.status !== 'OBLIGATED' || run.evidence?.feeObligation?.status !== 'OBLIGATED')) ||
        (run.verdict !== 'PENDING' && run.verdict !== 'RECONCILED' && run.feeObligation?.status !== 'WAIVED'))
      fail('UNIVERSAL_STORE_CORRUPT');
    if (prior) {
      const upgradedTokenProof = prior.verdict === 'PENDING' && run.verdict === 'RECONCILED' &&
        prior.destination?.orderProof === undefined && run.destination?.orderProof === 'RELAY_EVM_TOKEN_V1';
      const upgradedMemo = prior.verdict === 'PENDING' && run.verdict === 'RECONCILED' && r.route.provider === 'relay' &&
        prior.destination?.position.kind === 'SLOT' && !prior.destination.orderBound && run.destination?.orderBound;
      const acceptedDestination = upgradedMemo ? { ...prior.destination, orderBound: true } : upgradedTokenProof && prior.destination
        ? { ...prior.destination, orderBound: true, orderProof: 'RELAY_EVM_TOKEN_V1' } : prior.destination;
      if (run.id !== prior.id || run.owner !== prior.owner || run.provenance !== prior.provenance || !same(run.workflow, prior.workflow) ||
          run.attempts.length < prior.attempts.length || (prior.evidence && !same(run.evidence, prior.evidence)) || (prior.refund && !same(run.refund, prior.refund)) ||
          (prior.source && !same({ ...run.source, final: null }, { ...prior.source, final: null })) || (prior.source?.final && !run.source?.final) ||
          (acceptedDestination && !same({ ...run.destination, final: null }, { ...acceptedDestination, final: null })) || (prior.destination?.final && !run.destination?.final) ||
          (prior.credit && !creditFollows(prior.credit, creditOf(run.credit))) ||
          (prior.verdict !== 'PENDING' && run.verdict !== prior.verdict) ||
          (!same(run.review, prior.review) && prior.attempts.some(a => a.step === 'DEPOSIT' && !['CANCELLED', 'NOT_FOUND'].includes(a.state))))
        fail('UNIVERSAL_STORE_CORRUPT');
      try { assertRouterTransition(prior.phase, run.phase); } catch { fail('UNIVERSAL_STORE_CORRUPT'); }
      for (const [index, before] of prior.attempts.entries()) {
        const after = run.attempts[index]!;
        const identity = (a: UniversalAttempt) => a.ecosystem === 'EVM' ? [a.attemptId, a.step, a.nonce, a.tx, a.reviewCommitment, a.preparedAtBlock]
          : [a.attemptId, a.step, a.messageHash, a.reviewCommitment, a.lastValidBlockHeight];
        if (!same(identity(after), identity(before)) || (before.transactionHash !== null && after.transactionHash !== before.transactionHash) ||
            (before.ecosystem === 'SOLANA' && after.ecosystem === 'SOLANA' && before.transaction !== null && after.transaction !== before.transaction) ||
            (UNIVERSAL_TERMINAL.includes(before.state) && !(legacyUnprovenApproval(before) && after.state === 'SUBMISSION_RESULT_UNKNOWN' && after.note === 'UNIVERSAL_LEGACY_TIMEOUT_UNPROVEN' && same({ ...after, state: before.state, note: before.note }, before)) && (after.state !== before.state || !same(after, before))))
          fail('UNIVERSAL_STORE_CORRUPT');
      }
    }
    prior = run;
  }
}
/** A Solana deposit FloFi proved can never land: no status, no finalized transaction, and the finalized height past its blockhash validity. */
const expiredUnexecuted = (attempt: { ecosystem: string; state: string; note: string | null }) =>
  attempt.ecosystem === 'SOLANA' && attempt.state === 'NOT_FOUND' && attempt.note === 'UNIVERSAL_TRANSACTION_EXPIRED_NOT_EXECUTED';
/** KAN-158: a recorded fee ceiling is at least the reviewed fee, and with the rent exactly the maximum the Review showed. */
const validFeeCeiling = ({ maximumFeeLamports: most, estimatedFeeLamports: fee, vaultTokenCreationLamports: rent }: SolanaReviewSource, shown: string) =>
  [most, fee, rent].every(v => typeof v === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(v)) && BigInt(most!) >= BigInt(fee) && (BigInt(most!) + BigInt(rent)).toString() === shown;
/** BUILD-NORA-002: a recorded LayerZero messaging fee: the quote and the paid amount never exceed the value sent. */
const validMessagingFee = (m: { readonly quoted: unknown; readonly sent: unknown; readonly paid: unknown }) =>
  [m.quoted, m.sent].every(v => typeof v === 'string' && /^[1-9][0-9]*$/.test(v)) && BigInt(m.quoted as string) <= BigInt(m.sent as string) &&
  (m.paid === null || typeof m.paid === 'string' && /^[1-9][0-9]*$/.test(m.paid) && BigInt(m.paid) <= BigInt(m.sent as string));
export function universalNeedsObservation(value: unknown): boolean {
  const record = value as UniversalRecord, last = record.attempts.at(-1);
  return record.verdict === 'PENDING' && (!!last && (UNIVERSAL_OBSERVABLE.includes(last.state) || legacyUnprovenApproval(last)) || UNIVERSAL_SETTLING.includes(record.phase));
}

export type UniversalRouterServiceInput = {
  readonly storage: ExecutionStorage;
  /** Chain-bound read clients of the four EVM mainnets, keyed by CAIP-2 chain. */ readonly evmRpcs: Readonly<Record<string, Rpc>>;
  /** Solana mainnet-beta: reads, and `sendTransaction` only for owner-signed bytes (submit, and observation's re-send of an accepted attempt). */ readonly solanaRpc: SolanaRpc;
  /** BUILD-FLOFI-MAYAN-INTEGRATION-001: `mayan` absent: Mayan routes are stated as not executable here (never quoted for execution). */
  readonly providers: { readonly relay: UniversalProviderAdapter; readonly mayan?: MayanProviderAdapter;
    /** BUILD-NORA-002: LayerZero V2 OFT for the verified canonical BRS deployments (public mainnet only); absent: stated as not executable. */
    readonly layerzero?: LayerZeroOftAdapter };
  /** BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: builds a Mayan Swift order's instructions (default: the Mayan provider's own builder). */
  readonly mayanSwiftBuilder?: MayanSwiftBuilder;
  /**
   * BTC-NATIVE-001: read-only Bitcoin Mainnet indexers for deliveries to Bitcoin. Absent: a Bitcoin destination is refused at Review
   * (`UNIVERSAL_NETWORK_NOT_ENABLED`) and an existing Bitcoin run keeps waiting.
   */
  readonly bitcoin?: BitcoinReader;
  readonly provenance: UniversalProvenance; readonly executionEnabled?: boolean; readonly now?: () => Date;
  /** MOCKED harness only: synthetic deployment pins. A public run always uses the verified deployment. */ readonly mockedDeployment?: UniversalRouterDeployment;
  /**
   * ADR-0010 §4: whether this deployment offers Pimlico's Kora fee payer (FLOFI_KORA_TOKEN_GAS). A Relay Solana deposit is not built with Kora in
   * this build: when its owner's SOL cannot pay, it is refused explicitly (KORA_OPERATION_UNSUPPORTED) instead of offering a token fee.
   */
  readonly koraEnabled?: boolean;
  /**
   * BUILD-NORA-002: the deployment's verified USD prices (Chainlink feeds), used only to compare routes whose costs are not all inside their quotes
   * (route-economics.ts). Absent: such routes are compared by dominance alone, and refused as not comparable otherwise.
   */
  readonly prices?: UniversalPriceReader;
  /**
   * BUILD-FLOFI-AVALANCHE-001: whether the deployment's own gates of the destination let a new Review (`REVIEW`) or a signature (`SIGN`) deliver there. Absent: every destination of the table, as
   * before. It is asked before anything new, and never while a run that was already sent is observed, reconciled or refunded.
   */
  readonly destinationOpen?: (chain: string, use: 'REVIEW' | 'SIGN') => boolean;
};

/**
 * KAN-31 (FIX-01): the provider hint observation keeps. A sparse response (no hashes: WAITING, PENDING, DELAYED, NOT_FOUND, UNKNOWN or an outage)
 * keeps the earlier candidate hashes, which are only ever checked on chain; FAILED or the opposite settlement status supersedes them, so a refund
 * hash is never checked as a fill nor a fill hash as a refund; a same-status response adds its hashes to the earlier ones.
 */
export const settlementHashes = (h: ProviderStatusHint | null) => h?.status === 'FILLED' ? h.destinationTxHashes : h?.status === 'REFUNDED' ? h.refundTxHashes : [];
export function retainSettlementHint(prior: ProviderStatusHint | null, fresh: ProviderStatusHint | null): ProviderStatusHint | null {
  if (!fresh) return prior;
  // Relay may retry a failed fill before reporting a refund. Keep its last reported reason through the intermediate statuses.
  if (fresh.status !== 'FILLED' && !fresh.failReason && prior?.status !== 'FILLED' && prior?.failReason) {
    fresh = { ...fresh, failReason: prior.failReason };
  }
  const earlier = settlementHashes(prior);
  if (!prior || !earlier.length) return fresh;
  // Keep independently checkable candidates through weak responses. An explicit opposite settlement status supersedes the old
  // classification; its hashes must never be interpreted as the other kind of settlement.
  const terminal = fresh.status === 'FILLED' || fresh.status === 'REFUNDED';
  if (fresh.status === 'FAILED' || terminal && fresh.status !== prior.status) return fresh;
  const latest = settlementHashes(fresh);
  if (!latest.length) return prior;
  // The raw hash still identifies the latest provider response. Earlier hashes are retained only as verification candidates.
  const combined = [...new Set([...latest, ...earlier])].slice(0, 8);
  return fresh.status === 'FILLED' ? { ...fresh, destinationTxHashes: combined } : { ...fresh, refundTxHashes: combined };
}

export function createUniversalRouterService(input: UniversalRouterServiceInput) {
  const { log, leases } = input.storage, provenance = input.provenance;
  if (provenance !== 'MOCKED' && provenance !== 'PUBLIC_MAINNET') fail('UNIVERSAL_PROVENANCE_INVALID');
  if (input.mockedDeployment && provenance !== 'MOCKED') fail('UNIVERSAL_DEPLOYMENT_PINS_MOCKED_ONLY');
  const D: UniversalRouterDeployment = input.mockedDeployment ?? UNIVERSAL_ROUTER_DEPLOYMENT;
  const now = input.now ?? (() => new Date());
  const executionEnabled = input.executionEnabled === true;
  /** The destination's own gate still lets its owner sign. Asked when a transaction is prepared and again when it leaves. */
  const signable = (record: UniversalRecord): boolean => input.destinationOpen?.(record.review.route.destinationChain, 'SIGN') !== false;
  const relay = input.providers.relay;
  const mayanProvider = (): MayanProviderAdapter => input.providers.mayan ?? fail('UNIVERSAL_PROVIDER_NOT_CONFIGURED');
  const mayanProvider0 = (): MayanProviderAdapter | null => input.providers.mayan ?? null;
  const isMayan = (route: UniversalRoute) => route.provider === 'mayan';
  /** BUILD-NORA-002: a LayerZero OFT route (the owner's own `send` on the source BRS contract; no allowance, no provider status). */
  const isLayerZero = (route: UniversalRoute) => route.provider === 'layerzero';
  const layerZero = (): LayerZeroOftAdapter => input.providers.layerzero ?? fail('UNIVERSAL_PROVIDER_NOT_CONFIGURED');
  const layerZeroDeps = { evmRpcs: input.evmRpcs, solanaRpc: input.solanaRpc };
  /** The pins of a LayerZero route on both chains at the source block `at` (layerzero-oft.ts). Returns the source OFT implementation's code hash. */
  const layerZeroAdmission = async (route: UniversalRoute, at: string): Promise<string> => {
    try { return await assertLayerZeroAdmission(layerZeroDeps, route.sourceChain, route.destinationChain, at); }
    catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      if (/^(PUBLIC_RPC_|UNIVERSAL_RPC_|EVM_OBSERVATION_|UNIVERSAL_NETWORK_NOT_ENABLED)/.test(code)) throw cause;
      return fail('UNIVERSAL_UNEXPECTED_CONTRACT');
    }
  };
  const isEvmChain = (chain: string) => chain.startsWith('eip155:');
  /** BUILD-FLOFI-MULTICHAIN-COVERAGE-001: the token spender of an EVM deposit — Mayan's Forwarder for a Mayan route, Relay's Depository otherwise. */
  const spenderOf = (route: UniversalRoute, d: UniversalEvmDeployment) => isMayan(route) ? MAYAN_FORWARDER : d.relayDepository;
  /** The owner's proven debit of an EVM deposit: Mayan's burn and message rebuilt (mayan-evm.ts), or Relay's Depository event. */
  const depositEffects = (route: UniversalRoute, d: UniversalEvmDeployment, logs: readonly evm.EvmLog[], owner: string): { ownerDebit: bigint; guid?: string } => {
    if (isLayerZero(route)) return assertLayerZeroSourceEffects(route, logs, owner);
    if (!isMayan(route)) return evm.assertDepositEffects(route, d, logs, owner);
    try { return assertMayanEvmSourceEffects(mayanEvmRouteIntent(route), logs); }
    catch (cause) { return fail(cause instanceof Error && cause.message === 'UNIVERSAL_ROUTE_TRANSACTION_INVALID' ? cause.message : 'UNIVERSAL_OWNER_DEBIT_MISMATCH'); }
  };
  /** The source and destination pins of a Mayan EVM-source route (both chains), at the source block `at`. Returns the Forwarder's code hash. */
  const mayanEvmAdmission = async (rpc: Rpc, route: UniversalRoute, at: string): Promise<string> => {
    try { return await assertMayanEvmAdmission(rpc, route.sourceChain, at, isEvmChain(route.destinationChain) ? evmOf(route.destinationChain).rpc : null,
      route.destinationChain, input.solanaRpc); }
    catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      if (/^(PUBLIC_RPC_|UNIVERSAL_RPC_|EVM_OBSERVATION_)/.test(code)) throw cause;
      return fail('UNIVERSAL_UNEXPECTED_CONTRACT');
    }
  };
  /** The fees a Mayan owner signs into the route: the redeem fee and Circle's fee cap (zero on the Solana source's standard finality). */
  const mayanFeesOf = (route: UniversalRoute) => {
    // A Swift order signs its cancel and refund fees: a higher current total may refund less.
    if (isMayanSwift(route)) { const f = mayanSwiftFees(route); return { redeemFee: 0n, circleMaxFee: 0n, refundFee: f.cancelFee + f.refundFee }; }
    const intent = route.order.kind === 'MAYAN_FAST_MCTP_V1' ? mayanRouteTerms(route) : mayanEvmRouteIntent(route);
    return { redeemFee: intent.redeemFee, circleMaxFee: 'circleMaxFee' in intent ? intent.circleMaxFee : 0n, refundFee: intent.order?.refundFee ?? 0n };
  };
  // A public run proves Bitcoin blocks' work; synthetic (MOCKED) headers are accepted only on MOCKED runs.
  if (input.bitcoin && (input.bitcoin.proofOfWork !== D.bitcoin.proofOfWork || provenance !== 'MOCKED' && input.bitcoin.proofOfWork !== 'MAINNET')) fail('UNIVERSAL_DEPLOYMENT_PINS_MOCKED_ONLY');
  // Never a shallower finality than the deployment's (six confirmations).
  if (input.bitcoin && input.bitcoin.finalConfirmations < D.bitcoin.finalConfirmations) fail('UNIVERSAL_BITCOIN_INDEXER_INVALID');
  const bitcoinOf = (): BitcoinReader => input.bitcoin ?? fail('UNIVERSAL_NETWORK_NOT_ENABLED');
  /** Observation of an existing Bitcoin run without a reader is a temporary failure (the run keeps waiting), never a hard error. */
  const bitcoinObserver = (): BitcoinReader => input.bitcoin ?? fail('UNIVERSAL_RPC_BITCOIN_NOT_CONFIGURED');
  const isBitcoin = (chain: string) => chain === D.bitcoin.chain;
  const runName = (id: string) => { if (!UNIVERSAL_RUN_ID.test(id)) fail('UNIVERSAL_RUN_ID_INVALID'); return id + '.jsonl'; };
  const evmOf = (chain: string): { d: UniversalEvmDeployment; rpc: Rpc } => {
    const d = D.evm[chain] ?? fail('UNIVERSAL_NETWORK_UNSUPPORTED'), rpc = input.evmRpcs[chain] ?? fail('UNIVERSAL_NETWORK_NOT_ENABLED');
    return { d, rpc };
  };
  async function load(id: string): Promise<UniversalRecord> {
    const bytes = await log.read(runName(id));
    if (!bytes) fail('UNIVERSAL_RUN_NOT_FOUND');
    try { validateUniversalLog(bytes!); } catch { fail('UNIVERSAL_STORE_CORRUPT'); }
    const record = JSON.parse(utf8(bytes!).trimEnd().split('\n').at(-1)!) as UniversalRecord;
    if (record.id !== id) fail('UNIVERSAL_STORE_CORRUPT');
    return record;
  }
  async function save(record: UniversalRecord): Promise<UniversalRecord> {
    const name = runName(record.id), prior = await log.read(name);
    if (prior) {
      const before = JSON.parse(utf8(prior).trimEnd().split('\n').at(-1)!) as UniversalRecord;
      if (record.allowanceObservation) record = { ...record, allowanceObservation: retainAllowanceObservation(before.allowanceObservation, record.allowanceObservation) ?? record.allowanceObservation };
      // BTC-NATIVE-001 (review): an unchanged Bitcoin depth keeps its first observation time, so repeated checks while confirming append nothing.
      const depth = (d: UniversalRecord['bitcoinDelivery']) => d ? [d.transactionHash, d.confirmations, d.required, d.amount].join(':') : null;
      if (before.bitcoinDelivery && record.bitcoinDelivery && depth(before.bitcoinDelivery) === depth(record.bitcoinDelivery))
        record = { ...record, bitcoinDelivery: before.bitcoinDelivery };
      if (before.observation && record.observation && before.observation.outcome === record.observation.outcome && before.observation.reason === record.observation.reason)
        record = { ...record, observation: before.observation };
      if (canonical(before) === canonical(record)) return record;
    }
    await log.extend(name, new TextEncoder().encode(utf8(prior) + JSON.stringify(record) + '\n'), validateUniversalLog);
    return record;
  }
  const locked = <T,>(id: string, action: () => Promise<T>): Promise<T> => leases.hold(runName(id).slice(0, -6), action);
  const replaceAttempt = (record: UniversalRecord, attempt: UniversalAttempt): UniversalRecord =>
    ({ ...record, attempts: record.attempts.map(a => a.attemptId === attempt.attemptId ? attempt : a) });
  const active = (record: UniversalRecord) => record.attempts.find(a => UNIVERSAL_ACTIVE.includes(a.state) || legacyUnprovenApproval(a)) ?? null;
  const sameWorkflow = (a: SemanticWorkflow, b: SemanticWorkflow) => canonical(a) === canonical(b);
  const transition = (record: UniversalRecord, phase: RouterPhase): UniversalRecord => { assertRouterTransition(record.phase, phase); return { ...record, phase }; };
  const deauthorized = (record: UniversalRecord, error: string, changes: readonly RouteChange[] = record.routeChanges, requote = record.requote): UniversalRecord =>
    ({ ...record, authorization: null, phase: record.phase === 'AUTHORIZED' || record.phase === 'SOURCE_SUBMITTED' ? 'PREPARED' : record.phase, error, routeChanges: changes,
      requote: requote && ['AUTHORIZED', 'SOURCE_SUBMITTED', 'PREPARED'].includes(record.phase) });
  const divergent = (record: UniversalRecord, code: string): UniversalRecord => ({ ...transition(record, 'RECONCILIATION_REQUIRED'), verdict: 'DIVERGENT', authorization: null, error: code,
    feeObligation: feeObligationFor(record.review.route, 'DIVERGENT', reviewedFeeRate(record.review.feePolicy)) });

  // --- intent, tokens, recipient ----------------------------------------------------------------------------------------
  function intentOf(workflow: SemanticWorkflow): UniversalBridgeFields & { nodeId: string; source: UniversalNetwork; destination: UniversalNetwork } {
    const checked = validateAuthoringWorkflow(workflow, createBaseSepoliaReviewContext()) as SemanticWorkflow;
    const fields = validateUniversalBridgeWorkflow(checked);
    // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a native BTC source is a Bitcoin-origin bridge, run on the native BTC transfer flow (`btcx-` runs).
    if (fields.sourceChain === D.bitcoin.chain) fail('UNIVERSAL_BITCOIN_SOURCE_USES_BITCOIN_FLOW');
    const capability = resolveWorkflowCapability(checked, { environment: 'MAINNET' });
    if (!capability.executionSupported || capability.nodes[0]?.adapterId !== D.adapterId) fail('UNIVERSAL_CAPABILITY_UNAVAILABLE');
    if (input.destinationOpen?.(fields.destinationChain, 'REVIEW') === false) fail('UNIVERSAL_NETWORK_NOT_ENABLED');
    return { ...fields, source: universalNetworkOfChain(fields.sourceChain)!, destination: universalNetworkOfChain(fields.destinationChain)! };
  }
  /** Token facts read on chain; the node's decimals must be the chain's. */
  /** `bind`: the read scope of the operation asking (a Review drops its queued EVM reads once its verdict is known); the identity otherwise. */
  type Bind = (rpc: Rpc) => Rpc;
  const unscoped: Bind = rpc => rpc;
  async function tokenFacts(network: UniversalNetwork, asset: UniversalBridgeFields['inputAsset'], bind: Bind = unscoped): Promise<TokenFacts> {
    if (asset.kind === 'NATIVE') return { chainId: network.chain, kind: 'NATIVE', address: null, decimals: network.native.decimals, symbol: network.native.symbol, program: null,
      verifiedOnChain: true };
    if (network.ecosystem === 'EVM') {
      const decimals = await evm.evmTokenDecimals(bind(evmOf(network.chain).rpc), asset.address);
      if (decimals !== asset.decimals) fail('UNIVERSAL_TOKEN_DECIMALS_MISMATCH');
      return { chainId: network.chain, kind: 'TOKEN', address: asset.address, decimals, symbol: 'TOKEN', program: null, verifiedOnChain: true };
    }
    const facts = await sol.solanaMintFacts(input.solanaRpc, asset.address);
    if (facts.decimals !== asset.decimals) fail('UNIVERSAL_TOKEN_DECIMALS_MISMATCH');
    return { chainId: network.chain, kind: 'TOKEN', address: asset.address, decimals: facts.decimals, symbol: 'TOKEN', program: facts.program, verifiedOnChain: true };
  }
  const programIdOf = (facts: TokenFacts) => facts.program === 'token-2022' ? 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' : facts.program === 'spl-token'
    ? 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' : null;
  const asToken = (facts: TokenFacts): UniversalToken => ({ chainId: facts.chainId, kind: facts.kind, address: facts.address, decimals: facts.decimals, symbol: facts.symbol });
  function bindRecipient(fields: UniversalBridgeFields, destination: UniversalNetwork, owner: string, destinationWallet: string | undefined) {
    if (fields.recipient === 'CONNECTED_OWNER') return { recipient: owner, kind: 'CONNECTED_OWNER' as const };
    if (fields.recipient === 'CONNECTED_DESTINATION_WALLET') {
      if (!destinationWallet) fail('UNIVERSAL_DESTINATION_WALLET_REQUIRED');
      if (isUniversalQuoteSubject(destinationWallet)) fail('UNIVERSAL_DESTINATION_WALLET_INVALID');
      return { recipient: canonicalUniversalAddress(destination, destinationWallet, 'UNIVERSAL_DESTINATION_WALLET_INVALID'), kind: 'CONNECTED_DESTINATION_WALLET' as const };
    }
    if (isUniversalQuoteSubject(fields.recipient)) fail('UNIVERSAL_RECIPIENT_INVALID');
    return { recipient: canonicalUniversalAddress(destination, fields.recipient, 'UNIVERSAL_RECIPIENT_INVALID'), kind: 'EXPLICIT' as const };
  }
  async function destinationObservation(destination: UniversalNetwork, recipient: string, output: TokenFacts, bind: Bind = unscoped) {
    // BTC-NATIVE-001: the Bitcoin tip both indexers agree on. FloFi does not read or track the recipient's Bitcoin holdings (no portfolio).
    if (destination.ecosystem === 'BITCOIN') return { position: { kind: 'BLOCK' as const, height: await bitcoinTip(bitcoinOf()) }, recipientBalance: 'NOT_OBSERVED',
      hasCode: false, tokenAccount: null };
    if (destination.ecosystem === 'EVM') {
      const { d, rpc: chainRpc } = evmOf(destination.chain), rpc = bind(chainRpc), head = await evm.evmHead(rpc, d), at = evm.tag(head.number);
      const [code, balance] = await inOrder<[string, bigint]>([rpc('eth_getCode', [recipient, at]).then(evm.hex), evm.evmBalance(rpc, recipient, output.address, at)]);
      return { position: { kind: 'BLOCK' as const, height: head.number }, recipientBalance: balance.toString(), hasCode: code.length > 2, tokenAccount: null };
    }
    await sol.assertSolanaRecipient(input.solanaRpc, recipient);
    const ata = output.kind === 'TOKEN' ? associatedTokenAddress(recipient, output.address!, programIdOf(output)!, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID) : null;
    const { slot, accounts } = await readSolanaAccounts(input.solanaRpc, ata ? [recipient, ata] : [recipient]);
    let balance = accounts[0]?.lamports ?? 0n;
    // An initialized token account is at least 165 bytes; anything else (absent, or not yet a token account) is created on delivery.
    const tokenAccount = ata ? accounts[1] && accounts[1].data.length >= 165 ? 'EXISTS' as const : 'MISSING' as const : null;
    if (ata) { const account = accounts[1]; balance = account && account.data.length >= 165 ? decodeSplTokenAccount(account.data, output.program === 'token-2022').amount : 0n; }
    return { position: { kind: 'SLOT' as const, height: slot }, recipientBalance: balance.toString(), hasCode: false, tokenAccount };
  }

  // --- quotes and selection -------------------------------------------------------------------------------------------
  /**
   * BUILD-FLOFI-MAYAN-INTEGRATION-001: executable providers are asked together (one provider's outage or timeout never blocks another's answer)
   * and judged in the owner's preference order. `ranked`: every executable route, the selected one first, then the rest in selection order —
   * the only candidates a Review may fall back to before anything is authorized (never after).
   */
  async function selectRoute(fields: UniversalBridgeFields, request: UniversalQuoteRequest): Promise<{ route: UniversalRoute; considered: ProviderConsideration[]; ranked: UniversalRoute[] }> {
    const considered: ProviderConsideration[] = [], routes: UniversalRoute[] = [];
    const mayan = input.providers.mayan, lz = input.providers.layerzero;
    // BUILD-NORA-002: LayerZero is asked only for a request it executes (canonical BRS on a registered route); otherwise its own reason is stated.
    const lzRefusal = lz ? lz.refusal(request) : UNIVERSAL_NOT_EXECUTABLE.layerzero;
    const asked = fields.providers.map(id => id === 'relay' ? started(relay.quote(request).then(route => [route])) : id === 'mayan' && mayan?.executes(request) ? started(mayan.candidates(request))
      : id === 'layerzero' && lz && lzRefusal === null ? started(lz.quote(request).then(route => [route])) : null);
    for (const [index, id] of fields.providers.entries()) {
      const quote = asked[index];
      if (id !== 'relay' && !quote) { considered.push({ provider: id, outcome: 'NOT_EXECUTABLE', code: id === 'layerzero' ? lzRefusal ?? UNIVERSAL_NOT_EXECUTABLE.layerzero
        : UNIVERSAL_NOT_EXECUTABLE[id], expectedOutput: null, minimumOutput: null, routeCommitment: null }); continue; }
      try {
        for (const route of await quote!()) {
          routes.push(route);
          considered.push({ provider: id, outcome: 'AVAILABLE', code: null, expectedOutput: route.expectedOutput, minimumOutput: route.minimumOutput, routeCommitment: universalRouteCommitment(route) });
        }
      } catch (cause) {
        const code = cause instanceof Error && CODE.test(cause.message) ? cause.message : 'UNIVERSAL_PROVIDER_FAILED';
        considered.push({ provider: id, outcome: AVAILABILITY.test(code) ? 'UNAVAILABLE' : 'REFUSED', code, expectedOutput: null, minimumOutput: null, routeCommitment: null });
      }
    }
    if (!routes.length) {
      const reason = considered.find(c => c.outcome === 'REFUSED' || c.outcome === 'UNAVAILABLE') ?? considered[0];
      throw Object.assign(new Error(reason?.code ?? 'UNIVERSAL_NO_EXECUTABLE_ROUTE'), { provider: reason?.provider });
    }
    // BEST_MINIMUM_OUTPUT: the highest guaranteed minimum; ties keep preference order. PREFERENCE_ORDER: the first executable provider.
    // BUILD-NORA-002: when a candidate also costs a fee outside its quote (LayerZero's messaging fee), candidates are ranked by total economic cost.
    const ranked = fields.selection !== 'BEST_MINIMUM_OUTPUT' ? routes : routes.length > 1 && routes.some(r => universalMessagingFee(r) !== null) ? await rankByEconomicCost(routes)
      : [...routes].sort((a, b) => BigInt(b.minimumOutput) > BigInt(a.minimumOutput) ? 1 : BigInt(b.minimumOutput) < BigInt(a.minimumOutput) ? -1 : 0);
    const route = ranked[0]!;
    return { route, considered: selectedIn(considered, route), ranked };
  }
  /**
   * BUILD-NORA-002 (route-economics.ts): candidates of one request share their source chain and output token. Each is costed as its guaranteed
   * minimum and everything it pays outside the quote in the source native coin, source gas included; a route without a source gas figure of its
   * own is costed with a bound only when FloFi can compute one (a LayerZero send), otherwise the routes are not comparable. Dominance first; then
   * verified USD prices of the native coin and the output token; never a guess. Returns the routes that can be ordered safely, best first.
   */
  async function rankByEconomicCost(routes: readonly UniversalRoute[]): Promise<UniversalRoute[]> {
    const costs = await Promise.all(routes.map(async (route): Promise<RouteCost | null> => {
      const outside = outsideQuoteNative(route);
      if (!outside) return null;
      const gas = outside.sourceGas ? 0n : isLayerZero(route) ? await layerZeroSourceGasBound(route).catch(() => null) : null;
      return gas === null ? null : { route, minimum: BigInt(route.minimumOutput), native: outside.amount + gas };
    }));
    if (costs.some(c => c === null)) fail('UNIVERSAL_ROUTES_NOT_COMPARABLE');
    const known = costs as RouteCost[], dominance = rankByDominance(known);
    if (dominance.length === known.length) return dominance;
    const first = routes[0]!, at = now(), native = nativeToken(first.sourceChain);
    const [nativePrice, outputPrice] = input.prices ? await Promise.all([input.prices(native, at), input.prices(first.outputToken, at)]).catch(() => [null, null]) : [null, null];
    if (nativePrice !== null && outputPrice !== null)
      return rankByNetValue(known, { native: nativePrice, nativeDecimals: native.decimals, output: outputPrice, outputDecimals: first.outputToken.decimals });
    // Only the routes that dominate every route after them can be ordered (and fallen back to); with none, nothing is selected.
    return dominance.length ? dominance : fail('UNIVERSAL_ROUTES_NOT_COMPARABLE');
  }
  /**
   * An upper bound of a LayerZero send's source network fee: `LAYERZERO_SEND_GAS_BOUND` gas at the Review's own maximum fee per gas, plus the OP Stack
   * L1 data fee bound. An over-estimate only makes the LayerZero route look more expensive (it never wins a comparison it should not).
   */
  async function layerZeroSourceGasBound(route: UniversalRoute): Promise<bigint> {
    if (route.source.ecosystem !== 'EVM') return fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    const { d, rpc } = evmOf(route.sourceChain), head = await evm.evmHead(rpc, d);
    const [{ maximum }, l1] = await Promise.all([evm.evmFeePrice(rpc, d, head.baseFee), evm.evmL1FeeUpperBound(rpc, d, (route.source.deposit.data.length - 2) / 2, evm.tag(head.number))]);
    return l1 === null ? fail('UNIVERSAL_FEE_INVALID') : LAYERZERO_SEND_GAS_BOUND * maximum + l1;
  }
  const selectedIn = (considered: readonly ProviderConsideration[], route: UniversalRoute) =>
    considered.map(c => c.outcome === 'AVAILABLE' && c.routeCommitment === universalRouteCommitment(route) ? { ...c, outcome: 'SELECTED' as const } : c);
  const quoteRequest = (f: ReturnType<typeof intentOf>, input: TokenFacts, output: TokenFacts, owner: string, recipient: string): UniversalQuoteRequest =>
    ({ source: f.source, destination: f.destination, inputToken: asToken(input), outputToken: asToken(output), amount: f.amount, owner, recipient, slippageBps: f.slippageBps,
      nowMs: now().getTime(), reviewTtlSeconds: D.reviewTtlSeconds, inputTokenProgram: programIdOf(input) });

  // --- Review -----------------------------------------------------------------------------------------------------------
  /** `unwrapped`: a refresh of a run whose own unwrap is confirmed — the owner already holds the input as native ETH; only the deposit remains. */
  function buildReview(workflow: SemanticWorkflow, ownerInput: string, destinationWallet?: string, unwrapped = false, messageAccount?: string): Promise<UniversalReview> {
    if (messageAccount !== undefined && !isStrictSolanaSigner(messageAccount)) fail('UNIVERSAL_MESSAGE_ACCOUNT_INVALID');
    // The Review's EVM reads share one cancellation: once its verdict is known, a read still waiting for its turn is dropped, not asked.
    return withReadScope(bind => readReview(bind, workflow, ownerInput, destinationWallet, unwrapped, messageAccount));
  }
  async function readReview(bind: Bind, workflow: SemanticWorkflow, ownerInput: string, destinationWallet: string | undefined, unwrapped: boolean, messageAccount: string | undefined): Promise<UniversalReview> {
    if (isUniversalQuoteSubject(ownerInput)) fail('UNIVERSAL_OWNER_INVALID');
    const f = intentOf(workflow), owner = canonicalUniversalAddress(f.source, ownerInput, 'UNIVERSAL_OWNER_INVALID');
    const { recipient, kind } = bindRecipient(f, f.destination, owner, destinationWallet);
    // BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: the source chain, the destination chain and the provider do not wait for each
    // other. Every read below is started as soon as what it needs is known and judged in the order this function always judged them, so a Review
    // that fails still fails with the same code; one that succeeds reads the same facts at the same block. Nothing here saves, claims or signs.
    // The observation time is taken before the first read: the Review's expiry is never later than it was when the reads were sequential.
    const observed = now();
    const inputRead = started(tokenFacts(f.source, f.inputAsset, bind)), outputRead = started(tokenFacts(f.destination, f.outputAsset, bind));
    const destinationRead = started(outputRead().then(output => destinationObservation(f.destination, recipient, output, bind)));
    // The provider is asked only once both tokens and the destination (the recipient included) passed their own checks, as before: a Review
    // refused for its tokens or its recipient never sends the owner and the recipient to a provider. It no longer waits for the source chain.
    // A source network that is not enabled is refused where it always was: after the token and destination verdicts, never ahead of them,
    // and before the provider is asked.
    const enabledRead = f.source.ecosystem === 'EVM' ? started((async () => evmOf(f.source.chain))()) : null;
    const routeRead = started(inOrder<[TokenFacts, TokenFacts, unknown, unknown]>([inputRead(), outputRead(), destinationRead(), enabledRead ? enabledRead() : null])
      .then(([input, output]) => selectRoute(f, quoteRequest(f, input, output, owner, recipient))));
    // When the token and destination reads were judged: where the sequential code took its observation time. A quote must outlive this moment.
    let judged: Date;
    if (enabledRead) {
      const enabled = enabledRead;
      const headRead = started(enabled().then(({ d, rpc }) => evm.evmHead(bind(rpc), d)));
      const depositoryRead = started(inOrder<[{ d: UniversalEvmDeployment; rpc: Rpc }, evm.EvmBlock]>([enabled(), headRead()])
        .then(([source, h]) => evm.assertEvmDepository(bind(source.rpc), source.d, evm.tag(h.number))));
      // The owner's balances and nonce depend on the head alone, not on the route: they share the source chain's queue with the Depository
      // check while the provider answers. The allowance waits for the route (an unwrapping route needs none).
      const stateRead = started(inOrder<[{ d: UniversalEvmDeployment; rpc: Rpc }, TokenFacts, evm.EvmBlock]>([enabled(), inputRead(), headRead()]).then(([source, input, h]) => {
        const block = evm.tag(h.number), rpc = bind(source.rpc);
        return Promise.all([evm.evmBalance(rpc, owner, input.address, block), evm.evmBalance(rpc, owner, null, block), rpc('eth_getTransactionCount', [owner, block]).then(evm.quantity)]); }));
      const inputFacts = await inputRead(), outputFacts = await outputRead(), destination = await destinationRead();
      judged = now();
      const { d, rpc: chainRpc } = await enabled(), rpc = bind(chainRpc);
      const head = await headRead(), at = evm.tag(head.number);
      const age = observed.getTime() - head.timestamp * 1000;
      if (age > 120_000 || age < -30_000) fail('UNIVERSAL_STALE_SOURCE_HEAD');
      // BUILD-FLOFI-MULTICHAIN-COVERAGE-001: a Mayan EVM-source route is admitted on its own pins (Forwarder, FastMCTP, Circle, both chains), never
      // Relay's Depository; Relay's routes keep their Depository check exactly as before.
      const mayanEvm = f.providers.includes('mayan') && mayanProvider0()?.executes(quoteRequest(f, inputFacts, outputFacts, owner, recipient)) === true;
      // BUILD-NORA-002: a LayerZero route is admitted on its own pins (the OFT, the endpoint, the peers and the messaging configuration), never Relay's Depository.
      const layerZeroEvm = f.providers.includes('layerzero') && input.providers.layerzero?.refusal(quoteRequest(f, inputFacts, outputFacts, owner, recipient)) === null;
      const depositoryCode = mayanEvm || layerZeroEvm ? null : await depositoryRead();
      // BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P04): before authorization only, a route whose Review fails for a reason of its own (its contracts, its
      // transaction, its simulation, its quote) gives way to the next executable route, as on Solana; the failure is stated in `considered`. A
      // refusal about the owner, the wallet, the balances or the chain is never retried with another provider.
      const { considered: asked, ranked } = await routeRead();
      let notes = asked.map(c => c.outcome === 'SELECTED' ? { ...c, outcome: 'AVAILABLE' as const } : c);
      for (const [index, candidate] of ranked.entries()) {
        try { return await reviewEvmRoute(candidate, selectedIn(notes, candidate)); }
        catch (cause) {
          const code = cause instanceof Error && CODE.test(cause.message) ? cause.message : '';
          if (index === ranked.length - 1 || !ROUTE_OWN_FAILURE.test(code)) throw cause;
          notes = notes.map(c => c.outcome === 'AVAILABLE' && c.routeCommitment === universalRouteCommitment(candidate) ? { ...c, outcome: 'REFUSED' as const, code } : c);
        }
      }
      return fail('UNIVERSAL_NO_EXECUTABLE_ROUTE');
      async function reviewEvmRoute(route: UniversalRoute, considered: ProviderConsideration[]): Promise<UniversalReview> {
        if (route.source.ecosystem !== 'EVM') return fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
        const lzRoute = isLayerZero(route);
        if (isMayan(route)) mayanEvmRouteIntent(route);
        else if (lzRoute) assertLayerZeroRoute(route);
        else if (route.source.deposit.to !== d.relayDepository) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
        const spender = isMayan(route) ? MAYAN_FORWARDER : d.relayDepository;
        const depositoryCodeSha256 = isMayan(route) ? await mayanEvmAdmission(rpc, route, at) : lzRoute ? await layerZeroAdmission(route, at) : depositoryCode ?? await depositoryRead();
        const token = inputFacts.address, amount = BigInt(f.amount);
        // BUILD-FLOFI-MAINNET-EXEC-002: a native-paid order for the owner's WETH is paid by the owner's own unwrap on the pinned contract, then the
        // exact native deposit: no token allowance; the unwrap and the deposit are simulated together and each is proven from its own events.
        const unwrap = route.source.unwrap ?? null, pin = unwrap ? wrappedNativeOf(f.source.chain, unwrap.token) ?? fail('UNIVERSAL_UNEXPECTED_CONTRACT') : null;
        // Review P2: the owner already holds this input as ETH after their own unwrap. A fresh route that no longer takes native ETH for it cannot be
        // paid from what the owner now holds: refused with a code that says so (the ETH stays in the owner's wallet), never a misleading balance error.
        if (unwrapped && !pin) fail('UNIVERSAL_UNWRAP_DONE_ROUTE_CHANGED');
        const pinRead = started(pin ? evm.evmCodeSha256(rpc, pin.address, at) : Promise.resolve(null));
        // A native OFT burns from its caller: a LayerZero send needs no allowance.
        const allowanceRead = started(token && !pin && !lzRoute ? evm.evmAllowance(rpc, token, owner, spender, at) : Promise.resolve(null));
        await pinRead();
        const [[balance, native, nonce], allowance] = await inOrder<[[bigint, bigint, bigint], bigint | null]>([stateRead(), allowanceRead()]);
        const done = Boolean(pin && unwrapped);
        if ((done ? native : balance) < amount) fail(done ? 'UNIVERSAL_INSUFFICIENT_NATIVE' : token ? 'UNIVERSAL_INSUFFICIENT_TOKEN' : 'UNIVERSAL_INSUFFICIENT_NATIVE');
        // BUILD-NORA-002: the messaging fee travels as the send's value; an owner who cannot pay it is told so before any simulation.
        if (lzRoute && native < BigInt(route.source.deposit.value)) fail('UNIVERSAL_INSUFFICIENT_GAS');
        const approvalRequired = token !== null && !pin && !lzRoute && allowance! < amount;
        const plan: evm.EvmCall[] = [...approvalRequired ? [{ purpose: 'APPROVAL' as const, to: token!, data: encodeErc20ApproveExact(spender, amount), value: '0' }] : [],
          ...pin && !done ? [unwrapCall(pin, f.amount)] : [],
          { purpose: 'BRIDGE_DEPOSIT', to: route.source.deposit.to, data: route.source.deposit.data, value: route.source.deposit.value }];
        // The fee price and each call's L1 data-fee bound do not depend on the simulation: they are asked beside it and judged after it.
        const feeRead = started(evm.evmFeePrice(rpc, d, head.baseFee)), l1Reads = plan.map(c => started(evm.evmL1FeeUpperBound(rpc, d, (c.data.length - 2) / 2, at)));
        const simulated = await evm.evmSimulate(rpc, owner, plan, head.number);
        if (pin && !done) assertUnwrapEffects(pin, simulated[0]!.logs, owner, f.amount);
        const { ownerDebit } = depositEffects(route, d, simulated.at(-1)!.logs, owner);
        const { priority, maximum } = await feeRead();
        const calls = await Promise.all(plan.map(async (c, i) => {
          const gasUsed = simulated[i]!.gasUsed, gasLimit = await evm.evmGasLimit(rpc, d, owner, c, gasUsed, at);
          // BUILD-FLOFI-MAINNET-EXEC-002: the reviewed L1 bound carries the same 2× headroom as the execution part's max fee per gas.
          const l1 = await l1Reads[i]!();
          return { ...c, gasUsed: gasUsed.toString(), gasLimit: gasLimit.toString(), l1FeeUpperBoundWei: l1 === null ? null : l1FeeReviewBound(l1).toString() };
        }));
        const gasLimitTotal = calls.reduce((s, c) => s + BigInt(c.gasLimit), 0n), execution = gasLimitTotal * maximum;
        const l1 = calls.map(c => c.l1FeeUpperBoundWei === null ? null : BigInt(c.l1FeeUpperBoundWei));
        const l1Total = l1.every(v => v !== null) ? l1.reduce((s, v) => s + v!, 0n) : null;
        // A LayerZero send also carries its messaging fee (the reviewed value) in the source chain's native coin.
        if (native < execution + (l1Total ?? 0n) + (token && !done ? 0n : amount) + (lzRoute ? BigInt(route.source.deposit.value) : 0n)) fail('UNIVERSAL_INSUFFICIENT_GAS');
        const expiresMs = Math.min(observed.getTime() + D.reviewTtlSeconds * 1000, Date.parse(route.quote.expiresAt));
        if (expiresMs <= judged.getTime()) fail('UNIVERSAL_QUOTE_EXPIRED');
        const expiresAt = new Date(expiresMs).toISOString(), commitment = universalRouteCommitment(route), networkFee = (execution + (l1Total ?? 0n)).toString();
        const artifacts = compileUniversalArtifacts({ workflow, nodeId: f.nodeId, route, routeCommitment: commitment, owner,
          payload: { ecosystem: 'EVM', calls: plan.map(c => ({ purpose: c.purpose, to: c.to, data: c.data, value: c.value })) },
          simulation: { position: { kind: 'BLOCK', height: head.number }, observedAt: observed.toISOString(), networkFeeUpperBound: networkFee }, expiresAt });
        const source: EvmReviewSource = { ecosystem: 'EVM', chainId: d.chainId, block: { number: head.number, hash: head.hash, timestamp: head.timestamp },
          balance: balance.toString(), nativeBalance: native.toString(), allowance: allowance?.toString() ?? null, nonce: nonce.toString(), depositoryCodeSha256,
          approvals: token && !pin && !lzRoute ? [{ token, spender, amount: f.amount, currentAllowance: allowance!.toString(), required: approvalRequired }] : [], calls,
          fees: { maxFeePerGas: maximum.toString(), maxPriorityFeePerGas: priority.toString(), gasLimitTotal: gasLimitTotal.toString(), executionFeeUpperBoundWei: execution.toString(),
            l1FeeUpperBoundWei: l1Total?.toString() ?? null, totalUpperBoundWei: l1Total === null ? null : networkFee },
          simulation: { provenance: 'TRANSACTION_SIMULATION', method: 'eth_simulateV1', block: head.number, calls: simulated.map(s => ({ purpose: s.purpose, gasUsed: s.gasUsed.toString() })),
            orderId: route.order.orderId, ownerDebit: ownerDebit.toString(), notSimulated: ['DESTINATION_DELIVERY', 'SOLVER_BEHAVIOUR', 'REFUND'] } };
        return finishReview({ f, workflow, owner, recipient, kind, route, considered, inputFacts, outputFacts, destination, observed, expiresAt, source, artifacts,
          networkFee, signatures: plan.length });
      }
    }
    const S = D.solana;
    const inputFacts = await inputRead(), outputFacts = await outputRead(), destination = await destinationRead();
    judged = now();
    await verifySolanaCluster(input.solanaRpc, S.genesisHash).catch((cause: unknown) => fail(cause instanceof Error && cause.message === 'SOLANA_WRONG_CLUSTER' ? 'UNIVERSAL_WRONG_CHAIN' : 'UNIVERSAL_RPC_UNAVAILABLE'));
    // BUILD-FLOFI-MAYAN-INTEGRATION-001: Relay's program is admitted for Relay routes only (a Relay-only intent judges it before the route, as before).
    const relayOnly = !f.providers.includes('mayan');
    const relayProgram = started(sol.assertSolanaRelayProgram(input.solanaRpc, S));
    if (relayOnly) await relayProgram();
    const { considered, ranked } = await routeRead();
    // Before authorization only: a route whose Review fails for a reason of its own (its contracts, its transaction, its simulation, its quote)
    // gives way to the next executable route, and the failure is stated in `considered`. A refusal about the owner, the wallet, the balances or
    // the chain is never retried with another provider; nothing is ever substituted after the owner authorized a Review.
    let notes = considered.map(c => c.outcome === 'SELECTED' ? { ...c, outcome: 'AVAILABLE' as const } : c);
    for (const [index, route] of ranked.entries()) {
      try { return await (isMayan(route) ? reviewMayan(route, selectedIn(notes, route)) : reviewRelaySolana(route, selectedIn(notes, route))); }
      catch (cause) {
        const code = cause instanceof Error && CODE.test(cause.message) ? cause.message : '';
        if (index === ranked.length - 1 || !ROUTE_OWN_FAILURE.test(code)) throw cause;
        notes = notes.map(c => c.outcome === 'AVAILABLE' && c.routeCommitment === universalRouteCommitment(route) ? { ...c, outcome: 'REFUSED' as const, code } : c);
      }
    }
    return fail('UNIVERSAL_NO_EXECUTABLE_ROUTE');
    async function reviewMayan(route: UniversalRoute, considered: ProviderConsideration[]): Promise<UniversalReview> {
      const base = bind(evmOf(route.destinationChain).rpc);
      const swift = isMayanSwift(route);
      await (swift ? assertMayanSwiftAdmission(input.solanaRpc, base, route.destinationChain) : assertMayanAdmission(input.solanaRpc, base, route.destinationChain));
      const built = await (swift ? buildMayanSwiftSource(input.solanaRpc, route, S.computeUnitPriceMicroLamports, input.mayanSwiftBuilder ?? mayanProvider().swiftBuilder)
        : buildMayanSolanaSource(input.solanaRpc, route, S.computeUnitPriceMicroLamports, messageAccount)).catch((cause: unknown) => {
        const code = cause instanceof Error ? cause.message : '';
        const noSol = code === 'UNIVERSAL_INSUFFICIENT_SOL_FOR_FEES'
          || code === 'UNIVERSAL_OWNER_NOT_WALLET' && ((cause as Error).cause as { ownerAccount?: unknown } | undefined)?.ownerAccount === 'ABSENT';
        if (input.koraEnabled && noSol) fail('KORA_OPERATION_UNSUPPORTED');
        throw cause;
      });
      const source = built.source;
      const expiresMs = Math.min(observed.getTime() + D.reviewTtlSeconds * 1000, Date.parse(route.quote.expiresAt));
      if (expiresMs <= judged.getTime()) fail('UNIVERSAL_QUOTE_EXPIRED');
      const expiresAt = new Date(expiresMs).toISOString(), commitment = universalRouteCommitment(route);
      const artifacts = compileUniversalArtifacts({ workflow, nodeId: f.nodeId, route, routeCommitment: commitment, owner,
        payload: { ecosystem: 'SOLANA', messageHash: source.messageHash, programId: source.program.id },
        simulation: { position: { kind: 'SLOT', height: source.slot }, observedAt: observed.toISOString(), networkFeeUpperBound: built.networkFee }, expiresAt });
      // Two signatures, one wallet prompt: the owner signs once in the wallet; the message account signs after it in the browser, or signed at Review.
      return finishReview({ f, workflow, owner, recipient, kind, route, considered, inputFacts, outputFacts, destination, observed, expiresAt, source, artifacts,
        networkFee: built.networkFee, signatures: 1 });
    }
    async function reviewRelaySolana(route: UniversalRoute, considered: ProviderConsideration[]): Promise<UniversalReview> {
    const program = await relayProgram();
    if (route.source.ecosystem !== 'SOLANA' || route.source.instruction.programId !== S.relayProgram) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
    const deposit = await sol.simulateSolanaDeposit(input.solanaRpc, S, route, programIdOf(inputFacts)).catch((cause: unknown) => {
      // ADR-0010 §4: the owner's SOL cannot pay the deposit's fee (too little SOL, or no account at all: a wallet that never held SOL); where Kora
      // is offered, say plainly that this step cannot pay it in a token. An account that is not a wallet keeps its own refusal (SOL would not help).
      const code = cause instanceof Error ? cause.message : '';
      const noSol = code === 'UNIVERSAL_INSUFFICIENT_SOL_FOR_FEES'
        || code === 'UNIVERSAL_OWNER_NOT_WALLET' && ((cause as Error).cause as { ownerAccount?: unknown } | undefined)?.ownerAccount === 'ABSENT';
      if (input.koraEnabled && noSol) fail('KORA_OPERATION_UNSUPPORTED');
      throw cause;
    });
    const expiresMs = Math.min(observed.getTime() + D.reviewTtlSeconds * 1000, Date.parse(route.quote.expiresAt));
    if (expiresMs <= judged.getTime()) fail('UNIVERSAL_QUOTE_EXPIRED');
    const expiresAt = new Date(expiresMs).toISOString(), commitment = universalRouteCommitment(route);
    const networkFee = (BigInt(deposit.maximumFeeLamports) + BigInt(deposit.vaultTokenCreationLamports)).toString();
    const artifacts = compileUniversalArtifacts({ workflow, nodeId: f.nodeId, route, routeCommitment: commitment, owner,
      payload: { ecosystem: 'SOLANA', messageHash: deposit.messageHash, programId: S.relayProgram },
      simulation: { position: { kind: 'SLOT', height: deposit.slot }, observedAt: observed.toISOString(), networkFeeUpperBound: networkFee }, expiresAt });
    const source: SolanaReviewSource = { ecosystem: 'SOLANA', slot: deposit.slot, balance: deposit.ownerBalanceBefore, lamports: deposit.ownerLamportsBefore,
      program: { id: S.relayProgram, programData: S.relayProgramData, authority: program.authority, deploymentSlot: program.deploymentSlot },
      message: deposit.message, messageHash: deposit.messageHash, unsignedTransaction: deposit.unsignedTransaction, blockhash: deposit.blockhash,
      lastValidBlockHeight: deposit.lastValidBlockHeight, computeUnitLimit: deposit.computeUnitLimit, computeUnitPrice: deposit.computeUnitPrice,
      estimatedFeeLamports: deposit.estimatedFeeLamports, maximumFeeLamports: deposit.maximumFeeLamports, vaultTokenCreationLamports: deposit.vaultTokenCreationLamports,
      simulation: { provenance: 'TRANSACTION_SIMULATION', method: 'simulateTransaction', slot: deposit.slot, unitsConsumed: deposit.unitsConsumed, orderId: route.order.orderId,
        ownerDebit: deposit.ownerDebit, notSimulated: ['DESTINATION_DELIVERY', 'SOLVER_BEHAVIOUR', 'REFUND'] } };
    return finishReview({ f, workflow, owner, recipient, kind, route, considered, inputFacts, outputFacts, destination, observed, expiresAt, source, artifacts,
      networkFee, signatures: 1 });
    }
  }
  function finishReview(x: { f: ReturnType<typeof intentOf>; workflow: SemanticWorkflow; owner: string; recipient: string; kind: UniversalReview['recipientKind'];
    route: UniversalRoute; considered: ProviderConsideration[]; inputFacts: TokenFacts; outputFacts: TokenFacts; destination: Awaited<ReturnType<typeof destinationObservation>>;
    observed: Date; expiresAt: string; source: EvmReviewSource | SolanaReviewSource; artifacts: UniversalReview['artifacts']; networkFee: string; signatures: number }): UniversalReview {
    const { f, route } = x;
    if (route.depositor !== x.owner || route.recipient !== x.recipient || route.inputAmount !== f.amount || route.sourceChain !== f.source.chain ||
        route.destinationChain !== f.destination.chain || route.inputToken.address !== x.inputFacts.address || route.outputToken.address !== x.outputFacts.address)
      fail('UNIVERSAL_ROUTE_INTENT_MISMATCH');
    const review: Omit<UniversalReview, 'commitment'> = {
      format: 'flofi.universal-bridge-review.v1', owner: x.owner, recipient: x.recipient, recipientKind: x.kind, recipientHasCode: x.destination.hasCode,
      workflowHash: hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(x.workflow))), revision: x.workflow.revision, nodeId: f.nodeId,
      observedAt: x.observed.toISOString(), expiresAt: x.expiresAt,
      intent: { sourceChain: f.sourceChain, destinationChain: f.destinationChain, inputAsset: f.inputAsset, outputAsset: f.outputAsset, amount: f.amount, recipient: f.recipient,
        slippageBps: f.slippageBps, providers: [...f.providers], selection: f.selection },
      selection: { policy: f.selection, selected: route.provider, considered: x.considered }, route, routeCommitment: universalRouteCommitment(route),
      tokens: { input: { ...x.inputFacts, symbol: route.inputToken.symbol }, output: { ...x.outputFacts, symbol: route.outputToken.symbol } },
      source: x.source, destination: { chainId: f.destination.chain, position: x.destination.position, recipientBalance: x.destination.recipientBalance,
        ...x.destination.tokenAccount ? { recipientTokenAccount: x.destination.tokenAccount } : {} },
      deadlines: { reviewExpiresAt: x.expiresAt, quoteExpiresAt: route.quote.expiresAt, orderDeadline: route.order.deadline },
      feePolicy: flofiFeePolicy({ upperBound: x.networkFee, symbol: f.source.native.symbol, decimals: f.source.native.decimals }),
      authorizations: { sourceSignatures: x.signatures, destinationAuthorization: 'NONE' }, artifacts: x.artifacts };
    return { ...review, commitment: universalReviewCommitment(review as UniversalReview) };
  }

  // --- duplicate-effect guards ------------------------------------------------------------------------------------------
  /** Whether the attempt that holds an identity may still use it, or did. */
  const attemptHolds = (holder: UniversalRecord, attemptId: string): boolean => {
    const held = holder.attempts.find(a => a.attemptId === attemptId);
    return Boolean(held && (UNIVERSAL_ACTIVE.includes(held.state) || legacyUnprovenApproval(held)) || held && held.step === 'DEPOSIT' && ['CONFIRMED', 'PENDING'].includes(held.state));
  };
  /** Claims an exclusive identity, then persists while holding it; an entry whose attempt is no longer active (or never persisted) is stale. */
  async function claim<T>(key: string, name: string, code: string, record: UniversalRecord, attemptId: string, inner: () => Promise<T>, holds = attemptHolds): Promise<T> {
    return leases.hold(key, async () => {
      const entry = JSON.stringify({ runId: record.id, attemptId }) + '\n', existing = await log.read(name);
      if (existing === null) { if (!await log.create(name, new TextEncoder().encode(entry))) fail(code); }
      else {
        const prior = JSON.parse(utf8(existing).trimEnd().split('\n').at(-1)!) as { runId: string; attemptId: string };
        if (holds(prior.runId === record.id ? record : await load(prior.runId), prior.attemptId)) fail(code);
        await log.extend(name, new TextEncoder().encode(utf8(existing) + entry), () => undefined);
      }
      return inner();
    });
  }
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-003 (P01): the fees a collection paid are sent by one run. Two tabs can open the same offer, and each makes a workflow, a quote and an order of its own, so none of the
   * claims above tells them apart: this one is of the owner, the collection its workflow names (`collected-fees.ts`) and the coin. It is let go only when that run provably left the money in the wallet, or
   * brought all of it back (`bridgeSpent`). A result nobody knows keeps it. Fees are collected on Solana only, so only a deposit there asks for it. null: the workflow sends no collection.
   */
  const collectedCoin = (record: UniversalRecord): string | null => {
    const collection = collectionOfWorkflow(record.workflow), { route } = record.review;
    return collection && createHash('sha256').update(JSON.stringify([record.owner, collection, route.sourceChain, route.inputToken.address ?? WRAPPED_SOL])).digest('hex').slice(0, 32);
  };
  const COLLECTED_ELSEWHERE = 'UNIVERSAL_COLLECTED_FEES_IN_ANOTHER_RUN', spends = (holder: UniversalRecord) => bridgeSpent(holder, now()) !== null;
  const claimCollected = <T,>(record: UniversalRecord, attemptId: string, inner: () => Promise<T>): Promise<T> => {
    const coin = collectedCoin(record);
    return coin === null ? inner() : claim(`collect-${coin}`, `${coin}.xuni-collect`, COLLECTED_ELSEWHERE, record, attemptId, inner, spends);
  };
  /** The same answer before a Review is made, so that nobody reviews what cannot be signed. It holds nothing: `claimCollected` decides. */
  async function assertCollectedFree(record: UniversalRecord): Promise<void> {
    const coin = record.review.source.ecosystem === 'SOLANA' ? collectedCoin(record) : null, held = coin && await log.read(`${coin}.xuni-collect`);
    if (held && spends(await load((JSON.parse(utf8(held).trimEnd().split('\n').at(-1)!) as { runId: string }).runId))) fail(COLLECTED_ELSEWHERE);
  }
  /** One delivery (or refund) transaction belongs to exactly one run: two identical bridges never reconcile against the same fill. */
  const claimSettlementTx = (kind: 'delivery' | 'refund', hash: string, id: string) => {
    const name = hash.replace(/^0x/, '') + '.xuni-settlement';
    const refusal = 'UNIVERSAL_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN';
    return input.storage.leases.hold('settlement-' + name, async () => {
      // Read the original claim keys under one lease so an older delivery
      // cannot be claimed again as a refund, or vice versa.
      if (await input.storage.log.read(`${kind === 'delivery' ? 'refund' : 'delivery'}-${name}`) !== null) fail(refusal);
      return solanaTransactionClaim(input.storage, `${kind}-${name}`, id, refusal);
    });
  };

  // --- EVM attempts -----------------------------------------------------------------------------------------------------
  function assertRequestFees(review: UniversalReview, tx: EvmTx, rpc: Rpc, d: UniversalEvmDeployment, at: string, invalid: (code: string) => Promise<never>): Promise<void> {
    return withReadScope(bind => readRequestFees(review, tx, bind(rpc), d, at, invalid));
  }
  async function readRequestFees(review: UniversalReview, tx: EvmTx, rpc: Rpc, d: UniversalEvmDeployment, at: string, invalid: (code: string) => Promise<never>): Promise<void> {
    const src = review.source as EvmReviewSource;
    // BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: the six reads of this check are independent of each other. They are asked
    // together and judged one by one in the order they were always judged, so the refusal (and the invalidation it saves) is the same one.
    const chainRead = started(rpc('eth_chainId', [])), blockRead = started(rpc('eth_getBlockByNumber', [at, false]));
    const gasPriceRead = d.nitro ? started(rpc('eth_gasPrice', [])) : null;
    const estimateRead = started(rpc('eth_estimateGas', [{ from: tx.from, to: tx.to, value: tx.value, data: tx.data }, at]));
    const l1Read = started(evm.evmL1FeeUpperBound(rpc, d, (tx.data.length - 2) / 2, at)), balanceRead = started(rpc('eth_getBalance', [tx.from, at]));
    if (evm.quantity(await chainRead()) !== BigInt(d.chainId)) fail('UNIVERSAL_WRONG_CHAIN');
    const block = await blockRead();
    if (!isObject(block)) fail('UNIVERSAL_RPC_INVALID');
    const price = gasPriceRead ? evm.quantity(await gasPriceRead()) : evm.quantity((block as Record<string, unknown>).baseFeePerGas) + BigInt(tx.maxPriorityFeePerGas);
    if (price <= 0n || price > BigInt(tx.maxFeePerGas) || BigInt(tx.maxFeePerGas) > BigInt(src.fees.maxFeePerGas)) return invalid('UNIVERSAL_FEES_CHANGED_REVIEW_REQUIRED');
    const estimate = evm.quantity(await estimateRead());
    if (estimate <= 0n || estimate > BigInt(tx.gas)) return invalid('UNIVERSAL_GAS_CHANGED_REVIEW_REQUIRED');
    const l1 = await l1Read(), reviewed = src.calls.find(c => c.to === tx.to && c.data === tx.data);
    // BUILD-FLOFI-MAINNET-EXEC-002: one authorized network-fee maximum per call (gas × max fee + reviewed L1 bound); the request stands while its
    // fee at the current price and L1 estimate is within it.
    if (!reviewed || l1 === null || reviewed.l1FeeUpperBoundWei === null ||
        !networkFeeWithinAuthorization({ gasLimit: BigInt(tx.gas), maxFeePerGas: BigInt(tx.maxFeePerGas), l1FeeBound: BigInt(reviewed.l1FeeUpperBoundWei) }, { gasPrice: price, l1Fee: l1 }))
      return invalid('UNIVERSAL_L1_FEES_CHANGED_REVIEW_REQUIRED');
    const balance = evm.quantity(await balanceRead());
    if (balance < BigInt(tx.gas) * BigInt(tx.maxFeePerGas) + l1 + BigInt(tx.value)) fail('UNIVERSAL_INSUFFICIENT_GAS');
  }
  /** Bounded, validated evidence of a pre-send nonce refusal. A browser value that is not the attempt's own nonce or a canonical count is dropped. */
  async function nonceCheckOf(record: UniversalRecord, attempt: UniversalEvmAttempt, reported: unknown): Promise<WalletNonceCheck> {
    const r = isObject(reported) ? reported as Record<string, unknown> : {};
    const count = (v: unknown) => typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) ? v : null;
    const wallet = r.reviewed === attempt.nonce ? count(r.wallet) : null;
    const walletRelation = wallet === null ? 'INVALID' as const : BigInt(wallet) < BigInt(attempt.nonce) ? 'WALLET_BEHIND' as const : BigInt(wallet) > BigInt(attempt.nonce) ? 'WALLET_AHEAD' as const : 'ALIGNED' as const;
    let chainLatest: string | null = null, chainPending: string | null = null;
    try {
      const { rpc } = evmOf(record.review.route.sourceChain);
      const [latest, pending] = await Promise.all([rpc('eth_getTransactionCount', [record.owner, 'latest']).then(evm.quantity),
        rpc('eth_getTransactionCount', [record.owner, 'pending']).then(evm.quantity)]);
      chainLatest = latest.toString(); chainPending = pending.toString();
    } catch { /* The refusal stands either way; the chain side is simply unknown. */ }
    return { reviewed: attempt.nonce, wallet, walletRelation, reads: typeof r.reads === 'number' && Number.isInteger(r.reads) && r.reads >= 1 && r.reads <= 3 ? r.reads : 1,
      chainLatest, chainPending, chainRelation: chainRelationOf(attempt.nonce, chainLatest, chainPending), observedAt: now().toISOString() };
  }
  async function beginEvm(record0: UniversalRecord, owner: string): Promise<UniversalBegin> {
    let record = record0;
    const review = record.review, route = review.route, src = review.source as EvmReviewSource, { d, rpc } = evmOf(route.sourceChain);
    const invalidate = async (code: string, changes: readonly RouteChange[] = []): Promise<never> => { await save(deauthorized(record, code, changes, true)); return fail(code); };
    // The provider is asked for its fresh quote while the source chain is read; it is judged where it always was (after the chain state).
    const requote = askRequote(record);
    const head = await evm.evmHead(rpc, d), at = evm.tag(head.number);
    try {
      if (isMayan(route)) { if (await mayanEvmAdmission(rpc, route, at) !== src.depositoryCodeSha256) fail('UNIVERSAL_UNEXPECTED_CONTRACT'); }
      else if (isLayerZero(route)) { assertLayerZeroRoute(route); if (await layerZeroAdmission(route, at) !== src.depositoryCodeSha256) fail('UNIVERSAL_UNEXPECTED_CONTRACT'); }
      else await evm.assertEvmDepository(rpc, d, at, src.depositoryCodeSha256);
    } catch (cause) {
      if ((isMayan(route) || isLayerZero(route)) && cause instanceof Error && /^(PUBLIC_RPC_|UNIVERSAL_RPC_|EVM_OBSERVATION_|UNIVERSAL_NETWORK_NOT_ENABLED)/.test(cause.message)) throw cause;
      return invalidate('UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED');
    }
    const token = route.inputToken.address, amount = BigInt(route.inputAmount), spender = spenderOf(route, d);
    // BUILD-FLOFI-MAINNET-EXEC-002: an unwrapping route asks for the unwrap first; once it is confirmed and reconciled, only the native deposit.
    const unwrap = route.source.ecosystem === 'EVM' ? route.source.unwrap ?? null : null;
    const pin = unwrap ? wrappedNativeOf(route.sourceChain, unwrap.token) ?? fail('UNIVERSAL_UNEXPECTED_CONTRACT') : null;
    const unwrapped = Boolean(pin && record.attempts.some(a => a.step === 'UNWRAP' && a.state === 'CONFIRMED' && a.reconciled));
    const [balance, native, allowance, pendingNonce, latestNonce] = await Promise.all([evm.evmBalance(rpc, owner, token, at), evm.evmBalance(rpc, owner, null, at),
      token && !pin && !isLayerZero(route) ? evm.evmAllowance(rpc, token, owner, spender, at) : Promise.resolve(null), rpc('eth_getTransactionCount', [owner, 'pending']).then(evm.quantity),
      rpc('eth_getTransactionCount', [owner, at]).then(evm.quantity)]);
    if (pendingNonce < latestNonce) fail('UNIVERSAL_RPC_INVALID');
    // The same provider re-quotes the same intent; any material change is ROUTE_CHANGED, never a substitution.
    await revalidateRoute(record, invalidate, requote);
    const step = pin ? unwrapped ? 'DEPOSIT' as const : 'UNWRAP' as const : token !== null && !isLayerZero(route) && allowance! < amount ? 'APPROVAL' as const : 'DEPOSIT' as const;
    const purpose = step === 'APPROVAL' ? 'APPROVAL' : step === 'UNWRAP' ? 'UNWRAP' : 'BRIDGE_DEPOSIT';
    const index = src.calls.findIndex(c => c.purpose === purpose);
    if (index < 0) return invalidate('UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED');
    const remaining = src.calls.slice(index);
    let simulated: Awaited<ReturnType<typeof evm.evmSimulate>>;
    try {
      simulated = await evm.evmSimulate(rpc, owner, remaining, head.number);
      if (step === 'UNWRAP') assertUnwrapEffects(pin!, simulated[0]!.logs, owner, route.inputAmount);
      depositEffects(route, d, simulated.at(-1)!.logs, owner);
    }
    catch (cause) { if (cause instanceof Error && cause.message === 'UNIVERSAL_SIMULATION_UNAVAILABLE') throw cause; return invalidate('UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED'); }
    // After its own unwrap the owner holds the input as native ETH (the deposit's value); before, as the token.
    if ((unwrapped ? native : balance) < amount) fail(unwrapped ? 'UNIVERSAL_INSUFFICIENT_NATIVE' : token ? 'UNIVERSAL_INSUFFICIENT_TOKEN' : 'UNIVERSAL_INSUFFICIENT_NATIVE');
    if (simulated.some((c, i) => c.gasUsed > BigInt(remaining[i]!.gasLimit))) return invalidate('UNIVERSAL_GAS_CHANGED_REVIEW_REQUIRED');
    const reviewed = src.calls[index]!, maxFee = BigInt(src.fees.maxFeePerGas);
    if (native < BigInt(reviewed.gasLimit) * maxFee + BigInt(reviewed.value)) fail('UNIVERSAL_INSUFFICIENT_GAS');
    const tx: EvmTx = { nonce: evm.tag(pendingNonce), chainId: d.chainHex, from: owner, to: reviewed.to, data: reviewed.data, value: evm.tag(BigInt(reviewed.value)), gas: evm.tag(BigInt(reviewed.gasLimit)),
      maxFeePerGas: evm.tag(maxFee), maxPriorityFeePerGas: evm.tag(BigInt(src.fees.maxPriorityFeePerGas)) };
    await assertRequestFees(review, tx, rpc, d, at, invalidate);
    const attempt: UniversalEvmAttempt = { ecosystem: 'EVM', attemptId: `${record.id}.${step.toLowerCase()}.${record.attempts.length + 1}`, step, state: 'PREPARED',
      reviewCommitment: review.commitment, nonce: pendingNonce.toString(), preparedAtBlock: head.number, createdAt: now().toISOString(), tx, transactionHash: null,
      replacementHash: null, receipt: null, reconciled: false, note: null };
    const persist = () => save({ ...record, attempts: [...record.attempts, attempt], error: null });
    const nonceClaim = () => claim(`${d.chainHex}-${owner}-${attempt.nonce}`, `${d.chainHex}-${owner}-${attempt.nonce}.xuni-intent`, 'UNIVERSAL_OWNER_NONCE_IN_USE', record,
      attempt.attemptId, persist);
    record = step === 'DEPOSIT' ? await claim(`order-${route.order.orderId.slice(2, 34)}`, `order-${route.order.orderId.slice(2)}.xuni-order`,
      'UNIVERSAL_ORDER_IN_FLIGHT_SIMULATE_AGAIN', record, attempt.attemptId, nonceClaim) : await nonceClaim();
    return { record, attempt, ecosystem: 'EVM', transaction: tx };
  }
  /** The same provider's fresh quote of the saved intent: a read, asked once per revalidation. */
  const requoteOf = (record: UniversalRecord, f: ReturnType<typeof intentOf>): Promise<UniversalRoute> => {
    const review = record.review, route = review.route;
    const request = { source: f.source, destination: f.destination, inputToken: { ...route.inputToken }, outputToken: { ...route.outputToken }, amount: route.inputAmount,
      owner: route.depositor, recipient: route.recipient, slippageBps: route.slippageBps, nowMs: now().getTime(), reviewTtlSeconds: D.reviewTtlSeconds,
      inputTokenProgram: programIdOf(review.tokens.input) };
    if (isLayerZero(route)) return layerZero().quote(request);
    return isMayan(route) ? mayanProvider().quote(request, undefined, isMayanSwift(route) ? 'SWIFT' : route.order.orderData.mode === 'FAST_MCTP_ORDER') : relay.quote(request);
  };
  /**
   * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: asks that quote ahead of `revalidateRoute`, which still judges it at its own place.
   * Nothing is asked when the revalidation would stop before quoting (an intent that no longer validates, a refused saved output): it then
   * stops there itself, exactly as before.
   */
  function askRequote(record: UniversalRecord): Started<UniversalRoute> | undefined {
    try { const f = intentOf(record.workflow); return relayBitcoinOutputRefusal(record.review.route) ? undefined : started(requoteOf(record, f)); } catch { return undefined; }
  }
  async function revalidateRoute(record: UniversalRecord, invalidate: (code: string, changes?: readonly RouteChange[]) => Promise<never>,
    asked?: Started<UniversalRoute>): Promise<void> {
    const review = record.review, route = review.route, f = intentOf(record.workflow);
    // The wallet receives the saved order even when a fresh candidate improves. Apply current output policy to those saved terms too.
    const outputRefusal = relayBitcoinOutputRefusal(route);
    if (outputRefusal) return invalidate(outputRefusal);
    let fresh: UniversalRoute;
    try {
      fresh = await (asked ? asked() : requoteOf(record, f)).catch(async cause => {
        if (!(cause instanceof Error) || !PASSING.test(cause.message)) throw cause;
        await new Promise(resolve => setTimeout(resolve, REQUOTE_PAUSE_MS));
        return requoteOf(record, f);
      });
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      // The cause goes to the operational log (closed codes only, `failure.ts`), which could not say what the provider had answered.
      if (AVAILABILITY.test(code) || !CODE.test(code)) throw new Error('UNIVERSAL_ROUTE_REVALIDATION_UNAVAILABLE', { cause });
      if (isBitcoin(route.destinationChain) && isBitcoinQuotePolicyRefusal(code)) {
        return invalidate(code);
      }
      return invalidate('ROUTE_CHANGED', ['PROTOCOL_CHANGED']);
    }
    if (now().getTime() >= Date.parse(review.expiresAt)) return invalidate('UNIVERSAL_REVIEW_EXPIRED');
    const changes = [...compareUniversalRoutes(route, fresh, 'REQUOTE')];
    // BUILD-FLOFI-MAYAN-INTEGRATION-001: the redeem fee is signed into the Mayan message; a higher current fee may leave it unredeemed.
    // An EVM-source route also signs Circle's fee cap: a higher current cap may leave the fast transfer unattested.
    if (isMayan(route) && !changes.length) {
      if (!isMayan(fresh) || route.order.orderData.mode !== fresh.order.orderData.mode) changes.push('PROTOCOL_CHANGED');
      else {
        const saved = mayanFeesOf(route), current = mayanFeesOf(fresh);
        if (current.redeemFee > saved.redeemFee || current.circleMaxFee > saved.circleMaxFee || current.refundFee > saved.refundFee) changes.push('FEES_OUT_OF_BOUNDS');
      }
    }
    if (changes.length) await invalidate('ROUTE_CHANGED', changes);
  }
  /** The order's own on-chain identity: a Depository deposit event carrying the order id, found even when the hash was lost (a relayed submission). */
  async function discoverDeposit(rpc: Rpc, d: UniversalEvmDeployment, record: UniversalRecord, attempt: UniversalEvmAttempt): Promise<{ hash: string | null; nextBlock: number }> {
    let from = attempt.depositScanFrom ?? attempt.preparedAtBlock;
    // A Mayan deposit is the owner's own direct transaction (no relayed submission, no Depository log): the owner's nonce finds it.
    if (isMayan(record.review.route)) return { hash: null, nextBlock: from };
    if (isLayerZero(record.review.route)) return discoverLayerZeroSend(rpc, d, record, attempt, from);
    const safe = await evm.evmSafeHead(rpc);
    for (let i = 0; i < SCAN_WINDOWS && from <= safe; i++) {
      const to = Math.min(from + SCAN_BLOCKS - 1, safe);
      const logs = await rpc('eth_getLogs', [{ address: d.relayDepository, fromBlock: evm.tag(from), toBlock: evm.tag(to), topics: [['0x49fed1d0b752ce30eee63c7a81133f3363b532fec5d4d7dd1ccfd005de4555e1',
        '0x8032066556caf3967d8fec4ad22a2d9e1e9576556b2903a0fcd5b1fd201e3477']] }]);
      if (!Array.isArray(logs)) fail('UNIVERSAL_RPC_INVALID');
      for (const entry of logs as unknown[]) {
        if (!isObject(entry)) continue;
        const e = entry as Record<string, unknown>;
        let event: ReturnType<typeof decodeRelayDepositLog>;
        try { event = decodeRelayDepositLog({ address: String(e.address), topics: e.topics as string[], data: String(e.data) }, d.relayDepository); } catch { continue; }
        if (event && event.id === record.review.route.order.orderId && event.from === record.owner) return { hash: String(e.transactionHash).toLowerCase(), nextBlock: from };
      }
      from = to + 1;
    }
    return { hash: null, nextBlock: from };
  }
  /**
   * BUILD-NORA-002: a LayerZero send whose hash the wallet did not return (or returned under another nonce) is found by the source OFT's own `OFTSent`
   * from the owner (an indexed topic), for the reviewed destination and amount, scanned forward from the prepared block to the safe head in bounded
   * windows. A log counts only when its transaction is exactly the reviewed send (from the owner, to the OFT, the reviewed calldata and value, this
   * chain): settlement then proves it as any other hash, and a different nonce still makes the run divergent (UNIVERSAL_NONCE_MISMATCH), never a
   * silent success. A send of the owner that is not that exact transaction (an EIP-7702 batch, another application) is never claimed here: the
   * owner's nonce read reports it (UNIVERSAL_NONCE_CONSUMED_BY_DIFFERENT_TRANSACTION, with its hash) for attention.
   */
  async function discoverLayerZeroSend(rpc: Rpc, d: UniversalEvmDeployment, record: UniversalRecord, attempt: UniversalEvmAttempt, start: number): Promise<{ hash: string | null; nextBlock: number }> {
    const route = record.review.route, owner = record.owner, dstEid = Number(route.order.orderData.dstEid), amount = BigInt(route.inputAmount);
    // A hash the wallet returned that the chain still knows (pending) is this attempt's own: never replaced by a scanned sibling.
    const known = attempt.replacementHash ?? attempt.transactionHash;
    if (known && isObject(await rpc('eth_getTransactionByHash', [known]))) return { hash: null, nextBlock: start };
    const safe = await evm.evmSafeHead(rpc);
    let from = start;
    for (let i = 0; i < SCAN_WINDOWS && from <= safe; i++) {
      const to = Math.min(from + SCAN_BLOCKS - 1, safe);
      const logs = await rpc('eth_getLogs', [{ address: attempt.tx.to, fromBlock: evm.tag(from), toBlock: evm.tag(to), topics: [OFT_SENT_TOPIC, null, '0x' + owner.slice(2).padStart(64, '0')] }]);
      if (!Array.isArray(logs)) fail('UNIVERSAL_RPC_INVALID');
      const shifted: { hash: string; nonce: bigint; guid: string }[] = [];
      for (const entry of logs as unknown[]) {
        if (!isObject(entry) || (entry as Record<string, unknown>).removed === true) continue;
        const e = entry as Record<string, unknown>;
        let sent: ReturnType<typeof decodeOftSentLog>;
        try { sent = decodeOftSentLog({ address: String(e.address), topics: e.topics as string[], data: String(e.data) }, attempt.tx.to); } catch { continue; }
        if (!sent || sent.from !== owner || sent.dstEid !== dstEid || sent.amountSentLD !== amount) continue;
        const hash = String(e.transactionHash).toLowerCase(), tx = await rpc('eth_getTransactionByHash', [hash]);
        // A matching log whose transaction this node cannot return yet: the window is read again next time (the cursor does not pass it).
        if (!isObject(tx)) return { hash: null, nextBlock: from };
        const t = tx as Record<string, unknown>;
        if (Number(evm.quantity(t.chainId)) !== d.chainId || evm.hex(t.from) !== owner || evm.hex(t.to) !== attempt.tx.to || evm.hex(t.input) !== attempt.tx.data ||
            evm.quantity(t.value) !== BigInt(attempt.tx.value)) continue;
        const nonce = evm.quantity(t.nonce);
        if (nonce === BigInt(attempt.nonce)) return { hash, nextBlock: from };
        shifted.push({ hash, nonce, guid: sent.guid });
      }
      // The exact reviewed bytes under another nonce: this attempt's own send only if no other run holds that nonce or that message. Identical sends of
      // two runs (same recipient, amount and fee) are byte-identical; a sibling's is never taken (settlement still makes a shifted own send divergent).
      for (const c of shifted) {
        const intent = await input.storage.log.read(`${d.chainHex}-${owner}-${c.nonce}.xuni-intent`);
        const message = await input.storage.log.read(`layerzero-source-${c.guid.replace(/^0x/, '')}.xuni-source`);
        if (intent === null && (message === null || utf8(message).trimEnd().split('\n').at(-1) === record.id)) return { hash: c.hash, nextBlock: from };
      }
      from = to + 1;
    }
    return { hash: null, nextBlock: from };
  }
  async function settleEvmSource(record: UniversalRecord, attempt: UniversalEvmAttempt, hash: string, raw: Record<string, unknown>): Promise<UniversalRecord> {
    const { d, rpc } = evmOf(record.review.route.sourceChain);
    let facts: evm.EvmReceiptFacts;
    try { facts = await evm.verifyEvmSubmission(rpc, d, { hash, owner: record.owner, to: attempt.tx.to, data: attempt.tx.data, value: BigInt(attempt.tx.value), preBlock: attempt.preparedAtBlock }, raw); }
    catch (cause) {
      if (cause instanceof Error && cause.message === 'RECEIPT_NOT_CANONICAL') return save({ ...record, error: 'UNIVERSAL_RECEIPT_NOT_CANONICAL' });
      if (cause instanceof Error && /^(TRANSACTION_MISMATCH|RECEIPT_INVALID)$/.test(cause.message))
        return save(replaceAttempt(divergent(record, 'UNIVERSAL_TRANSACTION_MISMATCH'), { ...attempt, state: 'RECONCILIATION_REQUIRED', note: 'UNIVERSAL_TRANSACTION_MISMATCH' }));
      throw cause;
    }
    if (facts.direct && facts.nonce !== null && facts.nonce !== BigInt(attempt.nonce))
      return save(replaceAttempt(divergent(record, 'UNIVERSAL_TRANSACTION_MISMATCH'), { ...attempt, state: 'RECONCILIATION_REQUIRED', note: 'UNIVERSAL_NONCE_MISMATCH' }));
    const receipt = { transactionHash: hash, status: facts.status, blockNumber: facts.blockNumber, blockHash: facts.blockHash, from: facts.from, gasCostWei: facts.gasCostWei.toString(),
      submissionKind: facts.direct ? 'DIRECT' as const : 'DELEGATED_SINGLE' as const };
    if (facts.status === 0) {
      if (attempt.step === 'DEPOSIT') return save(replaceAttempt({ ...transition(record, 'FAILED'), verdict: 'FAILED', authorization: null, error: 'UNIVERSAL_DEPOSIT_REVERTED',
        feeObligation: feeObligationFor(record.review.route, 'FAILED', reviewedFeeRate(record.review.feePolicy)) },
        { ...attempt, state: 'REVERTED', transactionHash: attempt.transactionHash ?? hash, receipt, note: 'UNIVERSAL_DEPOSIT_REVERTED' }));
      const reverted = attempt.step === 'UNWRAP' ? 'UNIVERSAL_UNWRAP_REVERTED' : 'UNIVERSAL_APPROVAL_REVERTED';
      return save(replaceAttempt(deauthorized(record, reverted), { ...attempt, state: 'REVERTED', transactionHash: attempt.transactionHash ?? hash, receipt,
        note: reverted }));
    }
    const logs = Array.isArray(raw.logs) ? raw.logs.filter(isObject) as unknown as evm.EvmLog[] : fail('UNIVERSAL_RECEIPT_INVALID');
    // BUILD-FLOFI-MAINNET-EXEC-002 review round 3: a transaction proven on chain drops an earlier uncertainty note (UNIVERSAL_SUBMISSION_UNKNOWN,
    // UNIVERSAL_REPORTED_REJECTED_UNPROVEN), as the router does; its evidence must never call a confirmed request uncertain.
    const confirmed = { ...attempt, state: 'CONFIRMED' as const, transactionHash: attempt.transactionHash ?? hash, receipt, reconciled: true, note: null };
    try {
      if (attempt.step === 'UNWRAP') {
        // BUILD-FLOFI-MAINNET-EXEC-002: proof is the pinned contract's own burn of exactly the input from the owner (the native value is then the owner's).
        const route = record.review.route, pin = route.source.ecosystem === 'EVM' && route.source.unwrap ? wrappedNativeOf(route.sourceChain, route.source.unwrap.token) : null;
        if (!pin) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
        try { assertUnwrapEffects(pin!, logs, record.owner, route.inputAmount); } catch { fail('UNIVERSAL_UNWRAP_MISMATCH'); }
        // Review P2: the burn alone does not prove the owner received the ETH. The owner's native balance across the unwrap's block must have
        // risen by exactly the input minus the fee they paid; any other activity of the owner in that block hides it — recorded, never assumed.
        // Review (round 2): the burn above is the proof; this balance check only isolates the credit. Another transaction of the owner in the
        // same block (a second bridge's deposit), or a node without the historical state, makes it inconclusive — recorded, never a mismatch.
        const credited = await Promise.all([evm.evmBalance(rpc, record.owner, null, evm.tag(facts.blockNumber - 1)), evm.evmBalance(rpc, record.owner, null, evm.tag(facts.blockNumber))])
          .then(([before, after]) => after - before + facts.gasCostWei === BigInt(route.inputAmount), () => false);
        return save(replaceAttempt({ ...record, error: null }, { ...confirmed, ...credited ? {} : { note: 'UNIVERSAL_UNWRAP_NATIVE_CREDIT_NOT_ISOLATED' } }));
      }
      if (attempt.step === 'APPROVAL') {
        // Proof is the approval's own event: exactly the reviewed spender and amount. The allowance may already be consumed by another of the
        // owner's bridges (ERC-20 approvals overwrite); the deposit's begin re-reads it and asks for a new approval if it is short.
        const token = record.review.route.inputToken.address!, word = (a: string) => '0x' + a.slice(2).padStart(64, '0');
        const approvals = logs.filter(l => String(l.address).toLowerCase() === token && String(l.topics?.[0]).toLowerCase() === APPROVAL_TOPIC);
        if (approvals.length !== 1 || String(approvals[0]!.topics[1]).toLowerCase() !== word(record.owner) || String(approvals[0]!.topics[2]).toLowerCase() !== word(spenderOf(record.review.route, d)) ||
            BigInt(String(approvals[0]!.data)) !== BigInt(record.review.route.inputAmount)) fail('UNIVERSAL_APPROVAL_MISMATCH');
        return save(replaceAttempt({ ...record, error: null }, confirmed));
      }
      const { ownerDebit, guid } = depositEffects(record.review.route, d, logs, record.owner);
      const block = await rpc('eth_getBlockByNumber', [evm.tag(facts.blockNumber), false]);
      if (!isObject(block)) fail('UNIVERSAL_RPC_INVALID');
      // BUILD-NORA-002: one LayerZero message (GUID) is the source of exactly one run, whatever found its transaction (the wallet's hash, the owner's
      // nonce or the source log scan); a message another run already holds makes this run divergent, never a second claim on the same burn.
      if (guid) await solanaTransactionClaim(input.storage, `layerzero-source-${guid.replace(/^0x/, '')}.xuni-source`, record.id, 'UNIVERSAL_SOURCE_CLAIMED_BY_ANOTHER_RUN');
      const messagingFee = guid ? await layerZeroFeePaid(rpc, record, attempt, facts) : undefined;
      // BUILD-NORA-002: a LayerZero send records its message GUID (from its own OFTSent), the key of its destination proof.
      const settled: SourceSettlement = { chainId: record.review.route.sourceChain, transactionHash: hash, position: { kind: 'BLOCK', height: facts.blockNumber },
        blockHash: facts.blockHash, timestamp: Number(evm.quantity((block as Record<string, unknown>).timestamp)), orderId: record.review.route.order.orderId,
        ownerDebit: ownerDebit.toString(), final: false, confirmedAt: now().toISOString(), ...guid ? { messageGuid: guid } : {}, ...messagingFee ? { messagingFee } : {} };
      // The authorization is consumed by the confirmed deposit; it can never authorize another one.
      return save(replaceAttempt({ ...transition(record, 'SOURCE_CONFIRMED'), authorization: null, source: settled, error: null }, confirmed));
    } catch (cause) {
      const code = cause instanceof Error && /^UNIVERSAL_[A-Z0-9_]+$/.test(cause.message) ? cause.message : null;
      if (!code || code === 'UNIVERSAL_RPC_INVALID') throw cause;
      return save(replaceAttempt(divergent(record, code), { ...attempt, state: 'RECONCILIATION_REQUIRED', receipt, note: code }));
    }
  }
  /**
   * BUILD-NORA-002: the messaging fee a confirmed LayerZero send paid, derived from the owner's balance. The send's value is the reviewed maximum;
   * EndpointV2 refunds the part the message did not need to the owner in the same transaction. The owner's native balance across the block (before −
   * after − network fee) gives what was paid when this send was the owner's only transaction in that block; any other result, or a node without that
   * historical state, records null (only the maximum sent is then known).
   */
  async function layerZeroFeePaid(rpc: Rpc, record: UniversalRecord, attempt: UniversalEvmAttempt, facts: evm.EvmReceiptFacts) {
    const quoted = universalMessagingFee(record.review.route), sent = BigInt(attempt.tx.value);
    if (quoted === null) return fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    // Isolated only when this send is the owner's one transaction in the block (its nonce moved by exactly one); incoming value in the same block cannot
    // be excluded this way, so the figure is labelled as derived from the owner's balance, never as the endpoint's own accounting.
    const at = [evm.tag(facts.blockNumber - 1), evm.tag(facts.blockNumber)] as const;
    const paid = await Promise.all([evm.evmBalance(rpc, record.owner, null, at[0]), evm.evmBalance(rpc, record.owner, null, at[1]),
      rpc('eth_getTransactionCount', [record.owner, at[0]]).then(evm.quantity), rpc('eth_getTransactionCount', [record.owner, at[1]]).then(evm.quantity)])
      .then(([before, after, n0, n1]) => n1 - n0 === 1n ? before - after - facts.gasCostWei : null, () => null);
    return { quoted: quoted.toString(), sent: sent.toString(), paid: paid !== null && paid > 0n && paid <= sent ? paid.toString() : null };
  }
  async function observeEvmAttempt(recordInput: UniversalRecord, attemptInput: UniversalEvmAttempt): Promise<UniversalRecord> {
    let record = recordInput, attempt = attemptInput;
    const { d, rpc } = evmOf(record.review.route.sourceChain);
    if (attempt.state === 'PREPARED')
      return save(replaceAttempt(deauthorized(record, 'UNIVERSAL_WALLET_NOT_SUBMITTED'), { ...attempt, state: 'CANCELLED', note: 'UNIVERSAL_WALLET_NOT_SUBMITTED' }));
    let hash = attempt.replacementHash ?? attempt.transactionHash;
    let raw = hash ? await rpc('eth_getTransactionReceipt', [hash]) : null;
    let scanError: { cause: unknown } | undefined;
    if (raw === null && attempt.step === 'DEPOSIT') {
      const scan = await discoverDeposit(rpc, d, record, attempt).catch(cause => { scanError = { cause }; return null; });
      // BUILD-NORA-002: a LayerZero source scan records its cursor only per full observation budget (an attempt that never resolves, such as a delegated
      // send left for attention, must not grow the append-only run log with every poll).
      const moved = scan ? scan.nextBlock - (attempt.depositScanFrom ?? attempt.preparedAtBlock) : 0;
      if (scan && moved > 0 && (!isLayerZero(record.review.route) || moved >= LAYERZERO_CURSOR_STEP || scan.hash)) {
        attempt = { ...attempt, depositScanFrom: scan.nextBlock }; record = await save(replaceAttempt(record, attempt)); }
      if (scan?.hash && scan.hash !== hash) {
        const current: UniversalEvmAttempt = { ...attempt, state: 'PENDING', transactionHash: attempt.transactionHash ?? scan.hash,
          replacementHash: attempt.transactionHash !== null && attempt.transactionHash !== scan.hash ? scan.hash : attempt.replacementHash };
        const saved = await save(replaceAttempt({ ...record, error: null }, current)), receipt = await rpc('eth_getTransactionReceipt', [scan.hash]);
        if (!isObject(receipt)) return save({ ...saved, error: 'UNIVERSAL_TRANSACTION_PENDING' });
        return settleEvmSource(saved, current, scan.hash, receipt as Record<string, unknown>);
      }
    }
    if (raw === null) {
      const found = await discoverEvmNonce(rpc, attempt);
      const candidate = found.consumed ? found.tx : found.pendingTx;
      // A log RPC outage need not hide an exact direct transaction. Preserve the outage when the nonce proves no exact candidate
      // because the order scan can still find a relayed deposit even when some other transaction has consumed the nonce.
      const matches = candidate !== null && sameEvmIntent(candidate, attempt.tx, attempt.nonce);
      if (scanError && !matches) throw scanError.cause;
      if (!found.consumed) {
        if (found.pendingTx && matches) {
          const pendingHash = evm.hex(found.pendingTx.hash);
          return save(replaceAttempt({ ...record, error: 'UNIVERSAL_TRANSACTION_PENDING' }, { ...attempt, state: 'PENDING',
            transactionHash: attempt.transactionHash ?? pendingHash,
            replacementHash: attempt.transactionHash && attempt.transactionHash !== pendingHash ? pendingHash : attempt.replacementHash }));
        }
        // Neither an open nonce nor an empty node-local pool excludes a delayed wallet submission.
        return save({ ...record, error: hash ? 'UNIVERSAL_TRANSACTION_PENDING' : found.pendingTx ? 'UNIVERSAL_NONCE_COLLISION_PENDING' : 'UNIVERSAL_TRANSACTION_NOT_OBSERVED' });
      }
      const foundHash = evm.hex(found.tx.hash);
      if (!matches) {
        return save(replaceAttempt({ ...record, error: 'UNIVERSAL_NONCE_CONSUMED_BY_DIFFERENT_TRANSACTION' },
          { ...attempt, state: 'SUBMISSION_RESULT_UNKNOWN', conflictingTransactionHash: foundHash, note: 'UNIVERSAL_NONCE_CONSUMED_BY_DIFFERENT_TRANSACTION' }));
      }
      const current: UniversalEvmAttempt = { ...attempt, state: 'PENDING', transactionHash: attempt.transactionHash ?? foundHash,
        replacementHash: attempt.transactionHash !== null && attempt.transactionHash !== foundHash ? foundHash : attempt.replacementHash };
      hash = foundHash;
      raw = await rpc('eth_getTransactionReceipt', [hash]);
      const saved = await save(replaceAttempt(record, current));
      if (raw === null) return save({ ...saved, error: 'UNIVERSAL_TRANSACTION_PENDING' });
      if (!isObject(raw)) fail('UNIVERSAL_RECEIPT_INVALID');
      return settleEvmSource(saved, current, hash, raw as Record<string, unknown>);
    }
    if (!isObject(raw)) fail('UNIVERSAL_RECEIPT_INVALID');
    return settleEvmSource(record, attempt, hash!, raw as Record<string, unknown>);
  }

  // --- Solana attempts --------------------------------------------------------------------------------------------------
  const blockHeight = async (commitment: 'confirmed' | 'finalized') => {
    const height = await input.solanaRpc('getBlockHeight', [{ commitment }]);
    if (!Number.isSafeInteger(height)) fail('SOLANA_RPC_INVALID');
    return height as number;
  };
  const neverSigned = async (holder: string) => {
    const prior = await load(holder), a = prior.attempts.find(x => x.ecosystem === 'SOLANA' && x.state !== 'CANCELLED');
    return !a && prior.attempts.every(x => x.ecosystem !== 'SOLANA' || x.state === 'CANCELLED' && x.transactionHash === null);
  };
  const claimSolana = (kind: 'message' | 'signature', value: string, id: string) => solanaTransactionClaim(input.storage, `${value.replace(/^0x/, '')}.xuni-${kind}`, id,
    kind === 'message' ? 'UNIVERSAL_DUPLICATE_TRANSACTION_SIMULATE_AGAIN' : 'UNIVERSAL_DUPLICATE_SIGNATURE_NOT_SUBMITTED', kind === 'message' ? neverSigned : undefined);
  async function beginSolana(record0: UniversalRecord): Promise<UniversalBegin> {
    let record = record0;
    const review = record.review, src = review.source as SolanaReviewSource;
    const invalidate = async (code: string, changes: readonly RouteChange[] = []): Promise<never> => { await save(deauthorized(record, code, changes, true)); return fail(code); };
    await revalidateRoute(record, invalidate);
    const height = await blockHeight('confirmed');
    // BUILD-FLOFI-RELIABILITY-FIX-001 (P01): expired, or too close to expiry for the wallet prompt and the network: a fresh quote first.
    if (height >= src.lastValidBlockHeight || !solanaHandoffWindowOpen(height, src.lastValidBlockHeight)) return invalidate('UNIVERSAL_REVIEW_EXPIRED');
    if (isMayan(review.route) && isMayanSwift(review.route)) {
      // BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: the Swift deployments again; the owner is the only signer of the reviewed bytes.
      try { await assertMayanSwiftAdmission(input.solanaRpc, evmOf(review.route.destinationChain).rpc, review.route.destinationChain); }
      catch (cause) { if (cause instanceof Error && cause.message === 'UNIVERSAL_UNEXPECTED_CONTRACT') return invalidate('UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED'); throw cause; }
    } else if (isMayan(review.route)) {
      // BUILD-FLOFI-MAYAN-INTEGRATION-001: the official deployments again, and the exact bytes the wallet will receive.
      try { await assertMayanAdmission(input.solanaRpc, evmOf(review.route.destinationChain).rpc, review.route.destinationChain); }
      catch (cause) { if (cause instanceof Error && cause.message === 'UNIVERSAL_UNEXPECTED_CONTRACT') return invalidate('UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED'); throw cause; }
      try { assertMayanHandoff(review); } catch { return invalidate('UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED'); }
    } else try { await sol.assertSolanaRelayProgram(input.solanaRpc, D.solana); } catch { return invalidate('UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED'); }
    if (now().getTime() >= Date.parse(review.expiresAt)) return invalidate('UNIVERSAL_REVIEW_EXPIRED');
    // The window again, after the admission reads above: what the wallet gets is measured last (BUILD-FLOFI-RELIABILITY-FIX-001).
    const handoff = await blockHeight('confirmed');
    if (!solanaHandoffWindowOpen(handoff, src.lastValidBlockHeight)) return invalidate('UNIVERSAL_REVIEW_EXPIRED');
    await claimSolana('message', src.messageHash, record.id);
    const attempt: UniversalSolanaAttempt = { ecosystem: 'SOLANA', attemptId: `${record.id}.deposit.${record.attempts.length + 1}`, step: 'DEPOSIT', state: 'PREPARED',
      reviewCommitment: review.commitment, createdAt: now().toISOString(), transactionHash: null, reconciled: false, note: null, messageHash: src.messageHash,
      preparedAtHeight: handoff, lastValidBlockHeight: src.lastValidBlockHeight, transaction: null, walletGuard: null, feeLamports: null };
    const route = review.route;
    record = await claim(`order-${route.order.orderId.slice(2, 34)}`, `order-${route.order.orderId.slice(2)}.xuni-order`, 'UNIVERSAL_ORDER_IN_FLIGHT_SIMULATE_AGAIN', record,
      attempt.attemptId, () => claimCollected(record, attempt.attemptId, () => save({ ...record, attempts: [...record.attempts, attempt], error: null })));
    return { record, attempt, ecosystem: 'SOLANA', unsignedTransaction: src.unsignedTransaction, walletChain: D.solana.walletChain };
  }
  async function observeSolanaAttempt(record: UniversalRecord, attempt: UniversalSolanaAttempt): Promise<UniversalRecord> {
    if (attempt.state === 'PREPARED')
      return save(replaceAttempt(deauthorized(record, 'UNIVERSAL_WALLET_NOT_SUBMITTED'), { ...attempt, state: 'CANCELLED', note: 'UNIVERSAL_WALLET_NOT_SUBMITTED' }));
    if (!attempt.transactionHash || !attempt.transaction) return save({ ...record, error: 'UNIVERSAL_TRANSACTION_NOT_OBSERVED' });
    // Past this height an unseen transaction may have expired: MASTER-003 P03, only the chain's proof then says so (`provenSolanaDecision`).
    const finalized = await blockHeight('finalized');
    const statuses = await input.solanaRpc('getSignatureStatuses', [[attempt.transactionHash], { searchTransactionHistory: true }]);
    const values = isObject(statuses) && Array.isArray(statuses.value) && statuses.value.length === 1 ? statuses.value : fail('SOLANA_RPC_INVALID');
    const status = values[0] === null ? null : isObject(values[0]) ? values[0] : fail('SOLANA_RPC_INVALID');
    const pending = attempt.state === 'PENDING' ? attempt : { ...attempt, state: 'PENDING' as const };
    if (status && status.confirmationStatus !== 'finalized') return save(replaceAttempt({ ...record, error: 'UNIVERSAL_AWAITING_SOURCE_FINALITY' }, pending));
    let landed: Awaited<ReturnType<typeof sol.verifySolanaDeposit>>;
    try {
      landed = isMayanSwift(record.review.route) ? await mayanSwiftSourceLanded(input.solanaRpc, record.review.route, attempt.transactionHash, attempt.transaction)
        : isMayan(record.review.route) ? await mayanSourceLanded(input.solanaRpc, record.review, attempt.transactionHash, attempt.transaction)
        : await sol.verifySolanaDeposit(input.solanaRpc, record.review.route, attempt.transactionHash, attempt.transaction, programIdOf(record.review.tokens.input));
    }
    catch (cause) {
      const code = cause instanceof Error && /^UNIVERSAL_[A-Z0-9_]+$/.test(cause.message) ? cause.message : null;
      if (!code) throw cause;
      return save(replaceAttempt(divergent(record, code), { ...pending, state: 'RECONCILIATION_REQUIRED', note: code }));
    }
    if (!landed) {
      if (status) return save(replaceAttempt({ ...record, error: 'UNIVERSAL_AWAITING_SOURCE_FINALITY' }, pending));
      // Proven never to have run, and past its blockhash validity: it never can.
      if (await provenSolanaDecision(input.solanaRpc, finalized > attempt.lastValidBlockHeight ? 'EXPIRED' : 'WAIT', { signature: attempt.transactionHash,
        sinceSlot: (record.review.source as SolanaReviewSource).slot, lastValidBlockHeight: attempt.lastValidBlockHeight }) === 'EXPIRED') {
        const next = { ...attempt, state: 'NOT_FOUND' as const, note: 'UNIVERSAL_TRANSACTION_EXPIRED_NOT_EXECUTED' };
        return save(replaceAttempt(deauthorized(record, next.note, record.routeChanges, true), next));
      }
      // BUILD-FLOFI-RELIABILITY-FIX-001 (P01): not seen yet and still valid: the exact recorded bytes go out again (same signature, at most once).
      if (executionEnabled) await rebroadcastSolanaTransaction(input.solanaRpc, { state: attempt.state, signature: attempt.transactionHash, transaction: attempt.transaction,
        lastValidBlockHeight: attempt.lastValidBlockHeight });
      return save(replaceAttempt({ ...record, error: 'UNIVERSAL_TRANSACTION_NOT_OBSERVED' }, attempt.state === 'SUBMITTING' ? { ...attempt, state: 'SUBMISSION_RESULT_UNKNOWN' } : attempt));
    }
    if (landed.status === 'REVERTED') return save(replaceAttempt({ ...transition(record, 'FAILED'), verdict: 'FAILED', authorization: null, error: 'UNIVERSAL_DEPOSIT_REVERTED',
      feeObligation: feeObligationFor(record.review.route, 'FAILED', reviewedFeeRate(record.review.feePolicy)) },
      { ...pending, state: 'REVERTED', feeLamports: landed.fee.toString(), note: 'UNIVERSAL_DEPOSIT_REVERTED' }));
    const settled: SourceSettlement = { chainId: record.review.route.sourceChain, transactionHash: attempt.transactionHash, position: { kind: 'SLOT', height: landed.slot },
      blockHash: null, timestamp: landed.timestamp, orderId: record.review.route.order.orderId, ownerDebit: landed.ownerDebit.toString(), final: true, confirmedAt: now().toISOString() };
    return save(replaceAttempt({ ...transition(record, 'SOURCE_CONFIRMED'), authorization: null, source: settled, error: null },
      { ...pending, state: 'CONFIRMED', reconciled: true, feeLamports: landed.fee.toString() }));
  }

  // --- settlement -------------------------------------------------------------------------------------------------------
  async function hint(record: UniversalRecord): Promise<ProviderStatusHint | null> {
    try { return isMayan(record.review.route) ? await mayanProvider().status(record.source!.transactionHash) : await relay.status(record.review.route); }
    catch { return null; } // a provider outage never blocks chain observation
  }
  const sameHint = (a: ProviderStatusHint | null, b: ProviderStatusHint | null) => canonical(a && { ...a, rawHash: null }) === canonical(b && { ...b, rawHash: null });
  type Credit = { ok: true; delivery: Omit<DestinationDelivery, 'discoveredBy' | 'final'>; final: boolean } | { ok: false; reason: string };
  async function verifyCredit(chain: string, hash: string, recipient: string, token: UniversalToken, minimum: bigint, order: UniversalRoute['order'],
    allowSettlementExecutor = false): Promise<Credit> {
    const network = universalNetworkOfChain(chain)!;
    if (network.ecosystem === 'EVM') {
      if (!/^0x[0-9a-f]{64}$/.test(hash)) return { ok: false, reason: 'INVALID_HASH' };
      const { d, rpc } = evmOf(chain), check = await evm.verifyEvmCredit(rpc, { hash, chainId: d.chainId, recipient, token: token.address, minimum, orderId: order.orderId,
        requireTokenBinding: allowSettlementExecutor, wrappedNative: allowSettlementExecutor && token.address !== null && isPinnedWrappedNative(chain, token.address),
        nativeAuthority: { solver: order.solver, ...allowSettlementExecutor && d.relaySettlement ? { settlement: d.relaySettlement } : {} } });
      if (!check.ok) return { ok: false, reason: check.reason };
      const safe = await evm.evmSafeHead(rpc);
      if (check.blockNumber > safe && !await evmDeepEnough(rpc, chain, check.blockNumber)) return { ok: false, reason: 'SHALLOW' };
      const canonical = await rpc('eth_getBlockByNumber', [evm.tag(check.blockNumber), false]);
      if (!isObject(canonical) || evm.hex(canonical.hash) !== check.blockHash) return { ok: false, reason: 'NOT_CANONICAL' };
      return { ok: true, final: check.blockNumber <= safe, delivery: { chainId: chain, transactionHash: hash, position: { kind: 'BLOCK', height: check.blockNumber },
        blockHash: check.blockHash, timestamp: check.timestamp, recipient, token: token.address ?? 'native', amount: check.amount.toString(), orderBound: check.orderBound,
        ...(token.address && allowSettlementExecutor ? { orderProof: 'RELAY_EVM_TOKEN_V1' as const } : {}),
        contentHash: check.contentHash } };
    }
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(hash)) return { ok: false, reason: 'INVALID_HASH' };
    const check = await sol.verifySolanaCredit(input.solanaRpc, { signature: hash, recipient, mint: token.address, minimum, orderId: order.orderId });
    if (!check.ok) return { ok: false, reason: check.reason };
    return { ok: true, final: true, delivery: { chainId: chain, transactionHash: hash, position: { kind: 'SLOT', height: check.slot }, blockHash: null, timestamp: check.timestamp,
      recipient, token: token.address ?? 'native', amount: check.amount.toString(), orderBound: check.orderBound, contentHash: check.contentHash } };
  }
  /** The native coin of a chain as a route token (what an unwrapping order is paid, and refunded, in). */
  const nativeToken = (chain: string): UniversalToken => {
    const n = universalNetworkOfChain(chain)!.native;
    return { chainId: chain, kind: 'NATIVE', address: null, decimals: n.decimals, symbol: n.symbol };
  };
  /**
   * BTC-NATIVE-001: a Bitcoin delivery is recorded only when it is final (six confirmations, block proven, both indexers agree), so a shallow
   * Bitcoin reorganization never touches a recorded delivery. Until then a verified, order-bound payment reports its depth (`progress`).
   */
  async function findBitcoinDelivery(record: UniversalRecord, h: ProviderStatusHint, current: ReadonlySet<string>): Promise<{ delivery: DestinationDelivery }
    | { divergent: string } | { waiting: string; progress?: NonNullable<UniversalRecord['bitcoinDelivery']> }> {
    const route = record.review.route, reader = bitcoinObserver();
    let waiting: { waiting: string; progress?: NonNullable<UniversalRecord['bitcoinDelivery']> } | null = null, divergent: string | null = null;
    let unreadable: { cause: unknown } | undefined;
    for (const hash of h.destinationTxHashes) {
      // A hash kept only from an earlier provider response may prove the delivery, but never blocks the current ones (as on EVM/Solana).
      const check = await verifyBitcoinCredit(reader, { txid: hash, recipient: route.recipient, minimum: BigInt(route.minimumOutput), orderId: route.order.orderId })
        .catch(cause => { if (current.has(hash)) unreadable ??= { cause }; return null; });
      if (!check) continue;
      if (check.ok) {
        try { await claimSettlementTx('delivery', hash, record.id); }
        catch (cause) {
          if (!(cause instanceof Error) || cause.message !== 'UNIVERSAL_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN') throw cause;
          divergent = 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN';
          continue;
        }
        return { delivery: { chainId: route.destinationChain, transactionHash: hash, position: { kind: 'BLOCK', height: check.blockHeight }, blockHash: check.blockHash,
          timestamp: check.timestamp, recipient: route.recipient, token: 'native', amount: check.amount.toString(), orderBound: true, discoveredBy: 'PROVIDER_HINT',
          contentHash: check.contentHash, final: true } };
      }
      if (!current.has(hash)) continue;
      if (check.reason === 'UNCONFIRMED' || check.reason === 'AWAITING_CONFIRMATIONS')
        waiting = { waiting: 'UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS', progress: { transactionHash: hash, confirmations: check.confirmations,
          required: reader.finalConfirmations, amount: check.amount.toString(), observedAt: now().toISOString() } };
      // A payment that is short or pays someone else is a divergence only once its transaction is final (a mempool or shallow transaction can still
      // be replaced or reorganized away); until then the run keeps waiting.
      else if ((check.reason === 'BELOW_MINIMUM' || check.reason === 'NO_CREDIT') && check.confirmations >= reader.finalConfirmations)
        divergent ??= check.reason === 'BELOW_MINIMUM' ? 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' : 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH';
      else if (check.reason === 'UNBOUND') waiting ??= { waiting: 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND' };
      else waiting ??= { waiting: 'UNIVERSAL_DESTINATION_PENDING' };
    }
    if (unreadable) throw unreadable.cause;
    // As on EVM: anything still able to become the delivery (a deepening fill) outranks a divergence.
    if (waiting) return waiting;
    return divergent ? { divergent } : { waiting: 'UNIVERSAL_DESTINATION_PENDING' };
  }
  /**
   * `current`: the hashes of the latest provider response. A hash kept only from an earlier response (`retainSettlementHint`) may still prove the
   * delivery, but never adds a wait or a read failure on top of what the latest response says (no endless temporary failure on a stale hash).
   */
  async function findDelivery(record: UniversalRecord, h: ProviderStatusHint, current: ReadonlySet<string>): Promise<{ delivery: DestinationDelivery } | { divergent: string }
    | { waiting: string; progress?: NonNullable<UniversalRecord['bitcoinDelivery']> }> {
    const route = record.review.route;
    if (isBitcoin(route.destinationChain)) return findBitcoinDelivery(record, h, current);
    let waiting: string | null = null, divergent: string | null = null, unreadable: { cause: unknown } | undefined;
    for (const hash of h.destinationTxHashes) {
      const check = await verifyCredit(route.destinationChain, hash, route.recipient, route.outputToken, BigInt(route.minimumOutput), route.order, true)
        .catch(cause => { if (current.has(hash)) unreadable ??= { cause }; return null; });
      if (!check) continue;
      if (!check.ok && !current.has(hash)) continue;
      if (check.ok) {
        try { await claimSettlementTx('delivery', hash, record.id); }
        catch (cause) {
          if (!(cause instanceof Error) || cause.message !== 'UNIVERSAL_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN') throw cause;
          divergent = 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN';
          continue;
        }
        return { delivery: { ...check.delivery, discoveredBy: 'PROVIDER_HINT', final: check.final } };
      }
      if (check.reason === 'BELOW_MINIMUM') divergent ??= 'UNIVERSAL_DELIVERY_BELOW_MINIMUM';
      else if (check.reason === 'NO_CREDIT') divergent ??= 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH';
      else if (check.reason === 'UNVERIFIABLE_NATIVE') waiting = 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE';
      else if (check.reason === 'UNBOUND_NATIVE' || check.reason === 'UNBOUND_TOKEN') waiting ??= 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND';
      else if (check.reason === 'NOT_CANONICAL' || check.reason === 'SHALLOW') waiting ??= 'UNIVERSAL_DESTINATION_PENDING';
    }
    if (unreadable) throw unreadable.cause;
    if (waiting) return { waiting };
    return divergent ? { divergent } : { waiting: 'UNIVERSAL_DESTINATION_PENDING' };
  }
  /** A refund verified on chain: the order allows refunds to the owner on the source chain (input token) or to the recipient on the destination chain. */
  async function findRefund(record: UniversalRecord, h: ProviderStatusHint): Promise<UniversalRecord['refund']> {
    const route = record.review.route;
    // Review P1: an order paid in native ETH after the owner's own unwrap is refunded in what was paid (native), never in the wrapped token.
    const paidIn = route.source.ecosystem === 'EVM' && route.source.unwrap ? nativeToken(route.sourceChain) : route.inputToken;
    // KAN-161: an order that delivers WETH may commit its destination refund in native ETH; the reviewed order says which.
    const candidates: (readonly [string, string, UniversalToken])[] = [[route.sourceChain, route.depositor, paidIn],
      [route.destinationChain, route.recipient, nativeDestinationRefund(route) ? nativeToken(route.destinationChain) : route.outputToken]];
    const orderInputs = route.order.orderData.inputs, orderInput = Array.isArray(orderInputs) ? orderInputs[0] : null;
    const refunds: unknown[] = isObject(orderInput) && Array.isArray(orderInput.refunds) ? orderInput.refunds : [];
    for (const hash of h.refundTxHashes) {
      for (const [chain, recipient, token] of candidates) {
        const network = universalNetworkOfChain(chain)!;
        // A native transfer to the reviewed destination can look identical
        // to a fill. Until the trace or a contract event asserts refund
        // intent, a mutable provider label cannot distinguish them.
        // KAN-161: an order that delivers a token (WETH) is never filled by an order-bound native payment, so that one is not ambiguous.
        // BTC-NATIVE-001: the same holds on Bitcoin, where a refund to the recipient would carry the same order marker as a fill.
        if (chain === route.destinationChain && route.outputToken.kind === 'NATIVE' && token.kind === 'NATIVE' && (network.ecosystem === 'EVM' || network.ecosystem === 'BITCOIN')) continue;
        if (network.ecosystem === 'EVM' ? !/^0x[0-9a-f]{64}$/.test(hash) : !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(hash)) continue;
        const committed = refunds.filter(r => isObject(r) && r.chainId === network.providers.relay.slug);
        if (!committed.length) continue;
        const minimum = committed.reduce<bigint>((bound, r) => isObject(r) && typeof r.minimumAmount === 'string' && /^\d{1,78}$/.test(r.minimumAmount)
          && BigInt(r.minimumAmount) > bound ? BigInt(r.minimumAmount) : bound, 1n);
        let check: Credit;
        try { check = await verifyCredit(chain, hash, recipient, token, minimum, route.order); } catch { continue; }
        if (check.ok && check.final && check.delivery.orderBound) {
          try { await claimSettlementTx('refund', hash, record.id); }
          catch (cause) {
            if (cause instanceof Error && cause.message === 'UNIVERSAL_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN') continue;
            throw cause;
          }
          return { chainId: chain, transactionHash: hash, recipient, token: token.address ?? 'native', amount: check.delivery.amount };
        }
      }
    }
    return null;
  }
  async function sourceFinal(record: UniversalRecord): Promise<boolean | 'REORGANIZED'> {
    const s = record.source!;
    if (s.position.kind !== 'BLOCK') return s.final;
    const { rpc } = evmOf(s.chainId);
    if (!s.final && s.position.height > await evm.evmSafeHead(rpc)) return false;
    const block = await rpc('eth_getBlockByNumber', [evm.tag(s.position.height), false]);
    if (!isObject(block)) fail('UNIVERSAL_RPC_INVALID');
    return evm.hex((block as Record<string, unknown>).hash) === s.blockHash ? true : 'REORGANIZED';
  }
  /**
   * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a verified delivery of this run that is not reconciled yet, and what the next step may count on meanwhile. The source's finality
   * is not asked for it: what the destination delivered does not depend on the source any more. A read that fails changes nothing and never holds the settlement back.
   */
  async function withCredit(record: UniversalRecord, early?: DestinationDelivery): Promise<UniversalRecord> {
    // The delivery a credit was given for is the one it goes on speaking of: when its block is gone the credit is lost, whatever the order brings after it.
    const d = record.destination ?? record.credit?.delivery ?? early, prior = creditOf(record.credit);
    if (!d?.orderBound || d.token !== 'native' && d.position.kind === 'BLOCK' && !isBitcoin(d.chainId) && !d.orderProof) return record;
    const evmBlock = d.position.kind === 'BLOCK' && !isBitcoin(d.chainId);
    const credit = !evmBlock ? d.final ? prior ?? { level: 'FINAL' as const, others: null, at: now().toISOString() } : prior
      : await evmDeliveryCredit(evmOf(d.chainId).rpc, { chain: d.chainId, recipient: d.recipient, token: d.token === 'native' ? null : d.token, amount: d.amount, blockNumber: d.position.height,
        blockHash: d.blockHash! }, prior, d.final, now()).catch(() => prior);
    if (!credit || credit === prior) return record;
    // The network's own coin may have been proven from a trace that names no block: it is derived again from the block that is settled now, as it is before the run reconciles.
    if (record.destination && evmBlock && d.token === 'native' && !d.final && credit.level === 'POSTED') {
      const route = record.review.route, again = await verifyCredit(d.chainId, d.transactionHash, d.recipient, route.outputToken, BigInt(route.minimumOutput), route.order, true).catch(() => null);
      if (!again?.ok || again.delivery.amount !== d.amount || again.delivery.blockHash !== d.blockHash) return record;
    }
    return { ...record, credit: { ...credit, ...record.destination ? {} : { delivery: d } } };
  }
  async function observeSettlement(record0: UniversalRecord): Promise<UniversalRecord> {
    let record = record0;
    const finality = await sourceFinal(record);
    if (finality === 'REORGANIZED') return save(divergent(record, 'UNIVERSAL_SOURCE_REORGANIZED'));
    if (finality && !record.source!.final) record = { ...record, source: { ...record.source!, final: true } };
    if (record.phase === 'SOURCE_CONFIRMED' && record.source!.final) record = transition(record, 'IN_FLIGHT');
    // A repeated hint produces no write. Persist finality before any fallible destination read.
    if (record !== record0) record = await save(record);
    if (!record.destination && isMayan(record.review.route)) {
      const waiting = await observeMayanDelivery(record);
      if (waiting) return waiting;
      record = await load(record.id);
    }
    if (!record.destination && isLayerZero(record.review.route)) {
      const waiting = await observeLayerZeroDelivery(record);
      if (waiting) return waiting;
      record = await load(record.id);
    }
    if (!record.destination) {
      const fresh = await hint(record);
      const h = retainSettlementHint(record.lastHint, fresh);
      // Save the candidate hashes before checking the chains; a transient RPC failure must not make a later sparse status response lose them.
      if (h && !sameHint(h, record.lastHint)) record = await save({ ...record, lastHint: h });
      const bitcoin = isBitcoin(record.review.route.destinationChain);
      const late = now().getTime() - Date.parse(record.source!.confirmedAt) > (bitcoin ? D.bitcoin.deliveryAttentionSeconds : D.deliveryAttentionSeconds) * 1000;
      if (h?.status === 'FILLED') {
        const found = await findDelivery(record, h, new Set(settlementHashes(fresh)));
        if ('divergent' in found) return save(divergent(record, found.divergent));
        if ('delivery' in found) record = await save({ ...transition(record, 'DESTINATION_OBSERVED'), destination: found.delivery, received: found.delivery.amount, error: null });
        else {
          // BTC-NATIVE-001: a verified, order-bound Bitcoin payment already in a block only lacks depth: never "late", just awaiting confirmations.
          const deepening = found.progress !== undefined && found.progress.confirmations >= 1;
          return save({ ...late && !deepening && record.phase !== 'RECOVERY_REQUIRED' ? transition(record, 'RECOVERY_REQUIRED') : record, error: found.waiting,
            ...found.progress ? { bitcoinDelivery: found.progress } : {} });
        }
      } else if (h?.status === 'REFUNDED') {
        const refund = record.source!.final ? await findRefund(record, h) : null;
        // Recovery is recorded before the refund, so the history shows the run left the normal settlement path first.
        if (record.phase !== 'RECOVERY_REQUIRED') record = await save({ ...transition(record, 'RECOVERY_REQUIRED'), error: 'UNIVERSAL_REFUND_NOT_OBSERVED' });
        if (refund) return save({ ...transition(record, 'REFUNDED'), verdict: 'REFUNDED', refund, error: null,
          feeObligation: feeObligationFor(record.review.route, 'REFUNDED', reviewedFeeRate(record.review.feePolicy)) });
        return save({ ...record, error: 'UNIVERSAL_REFUND_NOT_OBSERVED' });
      } else {
        // No delivery yet: past the attention window (or a provider failure report) the run needs attention; it keeps observing and verifies a late fill or a refund.
        if (h?.status === 'FAILED') {
          const error = h.refundFailReason || h.failReason === 'AMOUNT_TOO_LOW_TO_REFUND' || h.failReason === 'REFUND_RECIPIENT_IS_VASP'
            ? 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_NO_AUTOMATIC_REFUND' : 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED';
          return save({ ...(record.phase === 'RECOVERY_REQUIRED' ? record : transition(record, 'RECOVERY_REQUIRED')), error });
        }
        // Only an expected refund can move on to "processing"; a reported refund impossibility stays visible until a fill or refund is verified.
        const refundAfterFailure = record.error === 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED';
        if (!late && fresh?.status === 'PENDING' && (refundAfterFailure || bitcoin && record.source!.final && record.phase !== 'RECOVERY_REQUIRED'))
          return save({ ...record, error: 'UNIVERSAL_PROVIDER_PROCESSING' });
        if (late && record.phase !== 'RECOVERY_REQUIRED')
          return save({ ...transition(record, 'RECOVERY_REQUIRED'), error: 'UNIVERSAL_DELIVERY_DELAYED' });
        if (late && record.error === 'UNIVERSAL_PROVIDER_PROCESSING') return save({ ...record, error: 'UNIVERSAL_DELIVERY_DELAYED' });
        return save({ ...record, error: h?.status === 'DELAYED' ? 'UNIVERSAL_DELIVERY_DELAYED' : record.phase === 'RECOVERY_REQUIRED' ? record.error : 'UNIVERSAL_DESTINATION_PENDING' });
      }
    }
    if (record.destination) {
      const d = record.destination;
      // A Bitcoin delivery is recorded only once final (findBitcoinDelivery); there is nothing further to deepen.
      if (d.position.kind === 'BLOCK' && !isBitcoin(d.chainId)) {
        const { rpc } = evmOf(d.chainId);
        const block = await rpc('eth_getBlockByNumber', [evm.tag(d.position.height), false]);
        if (!isObject(block)) fail('UNIVERSAL_RPC_INVALID');
        if (evm.hex((block as Record<string, unknown>).hash) !== d.blockHash) return save(divergent(record, 'UNIVERSAL_DESTINATION_REORGANIZED'));
        if (!d.final && d.position.height <= await evm.evmSafeHead(rpc)) {
          // A native credit proven from a trace (possibly served by a fallback node, and a callTracer frame carries no block hash) is
          // derived again from the now-final block before it can become evidence. A trace that is temporarily unavailable keeps waiting.
          if (d.token === 'native') {
            const route = record.review.route;
            const again = await verifyCredit(d.chainId, d.transactionHash, d.recipient, route.outputToken, BigInt(route.minimumOutput), route.order, true);
            if (!again.ok) {
              if (['UNVERIFIABLE_NATIVE', 'NOT_CANONICAL', 'SHALLOW'].includes(again.reason)) return save({ ...record, error: 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE' });
              return save(divergent(record, 'UNIVERSAL_DESTINATION_REORGANIZED'));
            }
            if (again.delivery.amount !== d.amount || again.delivery.blockHash !== d.blockHash) return save(divergent(record, 'UNIVERSAL_DESTINATION_REORGANIZED'));
          }
          record = { ...record, destination: { ...d, final: true }, error: null };
        }
      }
    }
    if (record.source!.final && record.destination?.final) {
      const destination = record.destination;
      if (destination.position.kind === 'SLOT' && !destination.orderBound) {
        // Legacy byte observations could omit the memo. Upgrade only the binding of the same, independently re-read credit.
        const route = record.review.route;
        const again = await verifyCredit(route.destinationChain, destination.transactionHash, route.recipient, route.outputToken, BigInt(route.minimumOutput), route.order, true);
        if (!again.ok || !again.final || !again.delivery.orderBound)
          return save({ ...record, error: 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND' });
        if (again.delivery.chainId !== destination.chainId || again.delivery.position.height !== destination.position.height ||
            again.delivery.amount !== destination.amount || again.delivery.token !== destination.token || again.delivery.recipient !== destination.recipient)
          return save(divergent(record, 'UNIVERSAL_DESTINATION_REORGANIZED'));
        record = { ...record, destination: { ...destination, orderBound: true } };
      }
      if (destination.position.kind === 'BLOCK' && destination.token !== 'native' && !destination.orderProof) {
        // A persisted observation from the old verifier may already be final. Prove the order before issuing evidence.
        const route = record.review.route;
        const again = await verifyCredit(destination.chainId, destination.transactionHash, route.recipient, route.outputToken, BigInt(route.minimumOutput), route.order, true);
        if (!again.ok || !again.final) return save({ ...record, error: !again.ok && again.reason === 'UNBOUND_TOKEN'
          ? 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND' : 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE' });
        if (again.delivery.amount !== destination.amount || again.delivery.blockHash !== destination.blockHash)
          return save(divergent(record, 'UNIVERSAL_DESTINATION_REORGANIZED'));
        record = { ...record, destination: { ...destination, orderBound: true, orderProof: 'RELAY_EVM_TOKEN_V1' } };
      }
      const feeObligation = feeObligationFor(record.review.route, 'RECONCILED', reviewedFeeRate(record.review.feePolicy));
      const evidence = buildEvidence(record, feeObligation);
      return save({ ...transition(record, 'RECONCILED'), evidence, verdict: 'RECONCILED', error: null, feeObligation });
    }
    record = await withCredit(record);
    return save({ ...record, error: record.destination ? 'UNIVERSAL_AWAITING_FINALITY' : record.error });
  }
  /**
   * BUILD-FLOFI-MAYAN-INTEGRATION-001: a Mayan run settles only on the proven Base redemption of its own CCTP message (`findMayanDelivery`).
   * Mayan's status is a hint and nothing else: a reported completion is not a delivery, and a reported failure or refund is not a refund (the
   * direct mode has none) — past the attention window the run needs attention and keeps verifying a late redemption; it is never resubmitted.
   * Returns the saved record while waiting or diverged; null once the delivery is saved.
   */
  async function observeMayanDelivery(record0: UniversalRecord): Promise<UniversalRecord | null> {
    let record = record0;
    const fresh = await hint(record), h = retainSettlementHint(record.lastHint, fresh);
    if (h && !sameHint(h, record.lastHint)) record = await save({ ...record, lastHint: h });
    const late = now().getTime() - Date.parse(record.source!.confirmedAt) > D.deliveryAttentionSeconds * 1000;
    const provider = mayanProvider(), route = record.review.route;
    // BUILD-FLOFI-MULTICHAIN-COVERAGE-001: an EVM-source run's deposit is the owner's confirmed EVM transaction (its receipt is re-proven by the verifier).
    const evmSource = route.order.kind === 'MAYAN_FAST_MCTP_EVM_V1';
    const deposit = record.attempts.find(a => a.ecosystem === (evmSource ? 'EVM' : 'SOLANA') && a.step === 'DEPOSIT' && a.state === 'CONFIRMED');
    if (!deposit?.transactionHash || deposit.transactionHash !== record.source!.transactionHash || (!evmSource && !(deposit as UniversalSolanaAttempt).transaction))
      return save(divergent(record, 'UNIVERSAL_TRANSACTION_MISMATCH'));
    const claimDelivery = async (nonce: string, hash: string) => {
      try {
        // The CCTP message (its nonce) and the Base redemption each belong to exactly one run: no duplicate settlement, no unrelated reconciliation.
        await solanaTransactionClaim(input.storage, `mayan-nonce-${nonce.replace(/^0x/, '')}.xuni-settlement`, record.id, 'UNIVERSAL_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN');
        // A Swift refund is a Solana signature: claimed under its own key (never confused with an EVM transaction hash).
        if (hash.startsWith('0x')) await claimSettlementTx('delivery', hash, record.id);
        else await solanaTransactionClaim(input.storage, `mayan-swift-refund-${hash}.xuni-settlement`, record.id, 'UNIVERSAL_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN');
        return true;
      } catch (cause) { if (cause instanceof Error && cause.message === 'UNIVERSAL_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN') return false; throw cause; }
    };
    const find = (read: (rpc: Rpc) => Rpc) => isMayanSwift(route)
      ? findMayanSwiftDelivery({ solana: input.solanaRpc, destination: read(evmOf(route.destinationChain).rpc) }, route, h, claimDelivery)
      : evmSource
      ? findMayanEvmDelivery({ source: evmOf(route.sourceChain).rpc, destination: isEvmChain(route.destinationChain) ? read(evmOf(route.destinationChain).rpc) : null,
        solana: input.solanaRpc, circle: provider.circle, iris: provider.circleIris }, route, record.source!.transactionHash, h, claimDelivery)
      : findMayanDelivery({ solana: input.solanaRpc, base: read(evmOf(route.destinationChain).rpc), circle: provider.circle, iris: provider.circleIris },
        record.review, record.source!.transactionHash, (deposit as UniversalSolanaAttempt).transaction!, h, claimDelivery);
    const found = await find(rpc => rpc);
    if ('divergent' in found) return save(divergent(record, found.divergent));
    if ('delivery' in found) {
      await save({ ...transition(record, 'DESTINATION_OBSERVED'), destination: found.delivery, received: found.delivery.amount, error: null });
      return null;
    }
    // BUILD-FLOFI-MULTICHAIN-COVERAGE-001: an order (payload 3) whose auction did not fulfil it was refunded, by the pinned contract, to the recipient in
    // USDC on the destination chain; proven like a delivery (exactly this message and attestation), recorded as the run's refund.
    if ('refund' in found) {
      if (!record.source!.final) return save({ ...record, error: 'UNIVERSAL_AWAITING_SOURCE_FINALITY' });
      if (record.phase !== 'RECOVERY_REQUIRED') record = await save({ ...transition(record, 'RECOVERY_REQUIRED'), error: 'UNIVERSAL_REFUND_NOT_OBSERVED' });
      return save({ ...transition(record, 'REFUNDED'), verdict: 'REFUNDED', refund: found.refund, error: null,
        feeObligation: feeObligationFor(record.review.route, 'REFUNDED', reviewedFeeRate(record.review.feePolicy)) });
    }
    // The delivery is reported in a block that is not final yet: verified there with the same checks, it is the credit's evidence and nothing else.
    if ((found.waiting === 'UNIVERSAL_AWAITING_FINALITY' || record.credit?.delivery) && isEvmChain(route.destinationChain)) {
      const early = record.credit?.delivery ? null : await find(newestAsSafe).catch(() => null);
      const seen = early && 'delivery' in early ? { ...early.delivery, final: false } : record.credit?.delivery;
      if (seen) record = await withCredit(record, seen);
    }
    const attention = late || h?.status === 'FAILED' || h?.status === 'REFUNDED';
    if (attention && record.phase !== 'RECOVERY_REQUIRED') return save({ ...transition(record, 'RECOVERY_REQUIRED'), error: late ? 'UNIVERSAL_DELIVERY_DELAYED'
      : 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_NO_AUTOMATIC_REFUND' });
    return save({ ...record, error: record.phase === 'RECOVERY_REQUIRED' ? record.error : found.waiting });
  }
  /**
   * BUILD-NORA-002: a LayerZero run settles only on the destination OFT's proven receipt of its own message GUID (layerzero-oft.ts), found by scanning
   * the destination chain (EVM: forward from the Review's destination block with a durable cursor; Solana: the recipient's BRS account). There is no
   * provider status and no refund: past the attention window the run needs attention (the message stays retryable on the destination; LayerZero Scan
   * shows it) and keeps verifying a late delivery; the source is never resubmitted. Returns the saved record while waiting or diverged; null once saved.
   */
  async function observeLayerZeroDelivery(record0: UniversalRecord): Promise<UniversalRecord | null> {
    let record = record0;
    const route = record.review.route, guid = record.source!.messageGuid;
    const deposit = record.attempts.find(a => a.ecosystem === 'EVM' && a.step === 'DEPOSIT' && a.state === 'CONFIRMED');
    if (!guid || !deposit?.transactionHash || deposit.transactionHash !== record.source!.transactionHash) return save(divergent(record, 'UNIVERSAL_TRANSACTION_MISMATCH'));
    const late = now().getTime() - Date.parse(record.source!.confirmedAt) > D.deliveryAttentionSeconds * 1000;
    const position = record.review.destination.position;
    // Claimed by its GUID (unique per message): a delivery transaction may execute several messages, each settling its own run.
    const claimDelivery = async (messageGuid: string) => {
      try { await solanaTransactionClaim(input.storage, `layerzero-guid-${messageGuid.replace(/^0x/, '')}.xuni-settlement`, record.id, 'UNIVERSAL_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN'); return true; }
      catch (cause) { if (cause instanceof Error && cause.message === 'UNIVERSAL_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN') return false; throw cause; }
    };
    let found: Awaited<ReturnType<typeof findLayerZeroDelivery>>;
    try {
      found = await findLayerZeroDelivery(layerZeroDeps, route, guid, position.kind === 'SLOT' ? { slot: position.height }
        : { block: record.layerZeroScanFrom ?? position.height }, claimDelivery);
    } catch (cause) {
      // A destination RPC that cannot serve the scan (no logs, rate limits) must not hide a late message: past the attention window the run still needs
      // attention (LayerZero Scan link), then the read error stands. Nothing is ever marked delivered without the scan.
      if (late && record.phase !== 'RECOVERY_REQUIRED') await save({ ...transition(record, 'RECOVERY_REQUIRED'), error: 'UNIVERSAL_DELIVERY_DELAYED' });
      throw cause;
    }
    if ('divergent' in found) return save(divergent(record, found.divergent));
    if ('delivery' in found) {
      const { chainId, position, final } = found.delivery;
      if (!final && position.kind === 'BLOCK' && !await evmDeepEnough(evmOf(chainId).rpc, chainId, position.height)) return save({ ...record, error: 'UNIVERSAL_DESTINATION_PENDING' });
      await save({ ...transition(record, 'DESTINATION_OBSERVED'), destination: found.delivery, received: found.delivery.amount, error: null });
      return null;
    }
    // The cursor is recorded only once it moved by a full observation's budget (an append-only snapshot per poll would grow the run log without bound).
    if (found.scanFrom !== undefined && found.scanFrom - (record.layerZeroScanFrom ?? position.height) >= LAYERZERO_CURSOR_STEP) record = { ...record, layerZeroScanFrom: found.scanFrom };
    if (late && record.phase !== 'RECOVERY_REQUIRED') return save({ ...transition(record, 'RECOVERY_REQUIRED'), error: 'UNIVERSAL_DELIVERY_DELAYED' });
    return save({ ...record, error: record.phase === 'RECOVERY_REQUIRED' ? record.error : found.waiting });
  }
  function buildEvidence(record: UniversalRecord, feeObligation: NonNullable<UniversalRecord['feeObligation']>): UniversalEvidence {
    const source = record.source!, destination = record.destination!, route = record.review.route, a = record.review.artifacts;
    const evidenceClass = universalEvidenceClass(provenance), network = universalNetworkOfChain(route.sourceChain)!;
    const asset = (t: UniversalToken) => t.kind === 'NATIVE' ? { chainId: t.chainId, nativeId: universalNetworkOfChain(t.chainId)!.native.nativeId, decimals: t.decimals }
      : { chainId: t.chainId, address: t.address!, decimals: t.decimals };
    const networkFee = record.attempts.reduce((sum, x) => sum + (x.ecosystem === 'EVM' ? BigInt(x.receipt?.gasCostWei ?? '0') : BigInt(x.feeLamports ?? '0')), 0n);
    // An unwrapping order was paid in native ETH: its included fees are native (review nit), never reported in the wrapped token.
    const paidIn = route.source.ecosystem === 'EVM' && route.source.unwrap ? nativeToken(route.sourceChain) : route.inputToken;
    const included = route.fees.filter(f => f.included && f.chainId === route.sourceChain && f.token === (paidIn.address ?? 'native')).reduce((s, f) => s + BigInt(f.amount), 0n);
    const transactions = [...record.attempts.filter(x => x.state === 'CONFIRMED' && x.transactionHash).map(x => ({ chain: route.sourceChain, step: x.step,
      transactionHash: x.transactionHash!, explorer: universalExplorerTx(route.sourceChain, x.transactionHash!, D) })),
      { chain: route.destinationChain, step: 'DELIVERY', transactionHash: destination.transactionHash, explorer: universalExplorerTx(route.destinationChain, destination.transactionHash, D) },
      // BUILD-NORA-002: the LayerZero message (DVN verification and destination execution) on LayerZero Scan, keyed by the source transaction.
      ...isLayerZero(route) && source.messageGuid ? [{ chain: route.sourceChain, step: 'LAYERZERO_MESSAGE', transactionHash: source.transactionHash,
        explorer: layerZeroScanUrl(source.transactionHash) }] : []];
    const bundle = validateArtifact('evidence-bundle', { schemaVersion: '1.0.0', evidenceBundleId: record.id + '.evidence', version: 1, supersedes: null,
      semanticWorkflowHash: a.hashes.workflow, artifactSetHash: a.hashes.artifactSet, simulationHash: a.hashes.simulation, policyHash: a.hashes.policy,
      manifestHash: a.hashes.manifest, executionPlanHash: a.hashes.plan, journalHeadHash: digest(record), observedAt: now().toISOString(),
      environment: evidenceClass, outcome: 'RECONCILED',
      receipts: [{ receiptId: source.transactionHash, contentHash: digest(source) }, { receiptId: destination.transactionHash, contentHash: destination.contentHash }],
      differences: [], reconciliation: {
        balances: [{ asset: asset(route.outputToken), amount: destination.amount }], allowances: [], debt: [], positions: [],
        fees: [{ asset: { chainId: route.sourceChain, nativeId: network.native.nativeId, decimals: network.native.decimals }, amount: networkFee.toString() },
          { asset: asset(paidIn), amount: included.toString() },
          // BUILD-NORA-002: the LayerZero messaging fee actually paid, as isolated from the owner's native balance (see layerZeroFeePaid).
          ...source.messagingFee?.paid ? [{ asset: { chainId: route.sourceChain, nativeId: network.native.nativeId, decimals: network.native.decimals }, amount: source.messagingFee.paid }] : []],
        residualAssets: [], ownership: [{ chainId: route.sourceChain, address: record.owner }, { chainId: route.destinationChain, address: route.recipient }],
        limitations: [provenance === 'PUBLIC_MAINNET' ? 'PUBLIC_MAINNET_OWNER_EXECUTED' : 'MOCKED_CHAINS_ONLY',
          destination.orderBound ? 'DELIVERY_REFERENCES_ORDER_ON_CHAIN' : 'DELIVERY_REFERENCED_BY_PROVIDER_STATUS', 'SOURCE_AND_DESTINATION_FINAL',
          // BUILD-FLOFI-MAYAN-INTEGRATION-001: the documented trust model — Circle associates the source transaction with its CCTP message.
          ...route.provider === 'mayan' ? [isMayanSwift(route) ? 'MAYAN_SWIFT_ORDER_HASH_FULFILLED_BY_PINNED_CONTRACT' : 'MAYAN_CIRCLE_SOURCE_ASSOCIATION_TRUSTED'] : [],
          // BUILD-NORA-002: the message is trusted as verified by the pinned DVN set (LayerZero's security model); the GUID binds both receipts.
          ...isLayerZero(route) ? ['LAYERZERO_MESSAGE_GUID_BOUND_DVN_VERIFIED', source.messagingFee?.paid ? 'LAYERZERO_MESSAGING_FEE_PAID_DERIVED_FROM_OWNER_BALANCE'
            : 'LAYERZERO_MESSAGING_FEE_NOT_DERIVED_AT_MOST_VALUE_SENT'] : [],
          'FLOFI_FEE_OBLIGATION_RECORDED_NOT_COLLECTED',
          ...record.attempts.some(x => x.step === 'UNWRAP' && x.note === 'UNIVERSAL_UNWRAP_NATIVE_CREDIT_NOT_ISOLATED') ? ['UNWRAP_NATIVE_CREDIT_NOT_ISOLATED'] : []] },
      evidence: [{ evidenceId: 'route-commitment', kind: 'EXTERNAL_REFERENCE', contentHash: record.review.routeCommitment },
        { evidenceId: 'provider-order', kind: 'EXTERNAL_REFERENCE', contentHash: digest(route.order) },
        { evidenceId: 'source-deposit', kind: 'EXTERNAL_REFERENCE', contentHash: digest(source) },
        { evidenceId: 'destination-delivery', kind: 'EXTERNAL_REFERENCE', contentHash: digest(destination) },
        { evidenceId: 'flofi-fee-obligation', kind: 'EXTERNAL_REFERENCE', contentHash: digest(feeObligation) },
        { evidenceId: 'public-explorer', kind: 'EXTERNAL_REFERENCE', contentHash: digest(transactions.map(t => t.explorer).join('\n')) }] }) as EvidenceBundle;
    return { bundle, bundleHash: hashArtifactBytes('evidence-bundle', new TextEncoder().encode(JSON.stringify(bundle))), evidenceClass,
      route: { provider: route.provider, protocol: route.protocol, routeCommitment: record.review.routeCommitment, orderId: route.order.orderId, manifestHash: a.hashes.manifest },
      source, destination, recipient: route.recipient, minimumOutput: route.minimumOutput, received: destination.amount, feeObligation, transactions, reconciliation: 'RECONCILED',
      observedAt: now().toISOString() };
  }

  return {
    executionEnabled, deployment: D,
    /**
     * Read-only: a new run with fresh quotes, a fresh simulation and a route-bound Manifest for this owner. `messageAccount` (KAN-164): the address of a
     * one-use key the caller holds for a Mayan CCTP message account, to sign after the wallet; no other route uses it.
     */
    async simulate(workflowInput: unknown, ownerInput: string, destinationWallet?: string, messageAccount?: string): Promise<UniversalRecord> {
      const workflow = workflowInput as SemanticWorkflow, review = await buildReview(workflow, ownerInput, destinationWallet, false, messageAccount);
      const record: UniversalRecord = { format: 'flofi.universal-bridge-run.v1', id: 'xuni-' + randomBytes(16).toString('hex'), provenance, workflow, owner: review.owner, review,
        authorization: null, phase: 'PREPARED', attempts: [], source: null, destination: null, refund: null, lastHint: null, routeChanges: [], requote: false, evidence: null,
        verdict: 'PENDING', error: null, received: null, feeObligation: null };
      await assertCollectedFree(record);
      return save(record);
    },
    /** New quote, simulation and Review for the same run; only before any deposit can exist. */
    async refresh(id: string, destinationWallet?: string, messageAccount?: string): Promise<UniversalRecord> { return locked(id, async () => {
      const record = await load(id);
      if (record.verdict !== 'PENDING' || active(record) || !['PREPARED', 'AUTHORIZED'].includes(record.phase) ||
          record.attempts.some(a => a.step === 'DEPOSIT' && !['CANCELLED', 'NOT_FOUND'].includes(a.state))) fail('UNIVERSAL_REFRESH_NOT_ALLOWED');
      const wallet = destinationWallet ?? (record.review.recipientKind === 'CONNECTED_DESTINATION_WALLET' ? record.review.recipient : undefined);
      const unwrapped = record.attempts.some(a => a.step === 'UNWRAP' && a.state === 'CONFIRMED' && a.reconciled);
      const review = await buildReview(record.workflow, record.owner, wallet, unwrapped, messageAccount);
      if (review.owner !== record.owner) fail('UNIVERSAL_WRONG_OWNER');
      return save({ ...record, phase: 'PREPARED', review, authorization: null, error: null, requote: false, routeChanges: compareUniversalRoutes(record.review.route, review.route, 'REQUOTE') });
    }); },
    async review(id: string, commitment: string, workflow: SemanticWorkflow): Promise<UniversalRecord> { return locked(id, async () => {
      const record = await load(id);
      if (isUniversalQuoteSubject(record.owner) || isUniversalQuoteSubject(record.review.recipient)) fail('UNIVERSAL_REVIEW_CHANGED');
      if (!sameWorkflow(workflow, record.workflow)) fail('UNIVERSAL_SEMANTIC_REVISION_CHANGED');
      if (record.verdict !== 'PENDING' || active(record) || record.phase !== 'PREPARED') fail('UNIVERSAL_REVIEW_NOT_ALLOWED');
      if (record.requote) fail('UNIVERSAL_REQUOTE_REQUIRED');
      if (commitment !== record.review.commitment) fail('UNIVERSAL_REVIEW_CHANGED');
      if (now().getTime() >= Date.parse(record.review.expiresAt)) fail('UNIVERSAL_REVIEW_EXPIRED');
      const outputRefusal = relayBitcoinOutputRefusal(record.review.route);
      if (outputRefusal) {
        await save(deauthorized(record, outputRefusal, [], true));
        return fail(outputRefusal);
      }
      return save({ ...record, phase: 'AUTHORIZED', authorization: commitment, error: null });
    }); },
    /** Retires an unused authorization: a workflow edit or a wallet account change in the owner's browser after Review. */
    async invalidate(id: string, reason: 'SEMANTIC_EDIT' | 'WALLET_CHANGED' = 'SEMANTIC_EDIT', commitment?: string): Promise<UniversalRecord> { return locked(id, async () => {
      const record = await load(id);
      if (reason !== 'SEMANTIC_EDIT' && reason !== 'WALLET_CHANGED') fail('UNIVERSAL_INVALIDATION_REASON_INVALID');
      if (commitment !== undefined && commitment !== record.review.commitment) return record;
      return record.authorization && record.phase === 'AUTHORIZED' && !active(record)
        ? save(deauthorized(record, reason === 'WALLET_CHANGED' ? 'UNIVERSAL_WALLET_CHANGED_REVIEW_REQUIRED' : 'UNIVERSAL_SEMANTIC_EDIT_REQUIRES_REVIEW')) : record;
    }); },
    /**
     * Re-verifies the Review against fresh chain state, re-quotes the SAME provider and compares (no fallback of any kind), re-simulates
     * the remaining reviewed calls (EVM), claims the attempt's identities and persists PREPARED with the exact wallet request.
     */
    async begin(id: string, ownerInput: string, workflow: SemanticWorkflow, expectedCommitment?: string): Promise<UniversalBegin> { return locked(id, async () => {
      const record = await load(id);
      if (expectedCommitment !== undefined && record.review.commitment !== expectedCommitment) fail('UNIVERSAL_REVIEW_CHANGED');
      if (isUniversalQuoteSubject(record.owner) || isUniversalQuoteSubject(record.review.recipient)) fail('UNIVERSAL_REVIEW_REQUIRED');
      if (!executionEnabled) fail('UNIVERSAL_EXECUTION_NOT_ENABLED');
      if (!signable(record)) fail('UNIVERSAL_EXECUTION_NOT_ENABLED');
      const network = universalNetworkOfChain(record.review.route.sourceChain)!, owner = canonicalUniversalAddress(network, ownerInput, 'UNIVERSAL_OWNER_INVALID');
      if (owner !== record.owner) fail('UNIVERSAL_WRONG_OWNER');
      if (!sameWorkflow(workflow, record.workflow)) fail('UNIVERSAL_SEMANTIC_REVISION_CHANGED');
      if (record.verdict !== 'PENDING' || UNIVERSAL_SETTLING.includes(record.phase)) fail('UNIVERSAL_DEPOSIT_ALREADY_CONFIRMED');
      if (active(record)) fail('UNIVERSAL_ATTEMPT_ACTIVE_OBSERVE_EXISTING');
      if (record.phase !== 'AUTHORIZED' || record.authorization !== record.review.commitment) fail('UNIVERSAL_REVIEW_REQUIRED');
      if (now().getTime() >= Date.parse(record.review.expiresAt)) { await save(deauthorized(record, 'UNIVERSAL_REVIEW_EXPIRED', [], true)); fail('UNIVERSAL_REVIEW_EXPIRED'); }
      if (record.attempts.some(a => a.step === 'DEPOSIT' && !['CANCELLED', 'NOT_FOUND'].includes(a.state))) fail('UNIVERSAL_DEPOSIT_MAY_EXIST_OBSERVE');
      // A run keeps at most 16 attempts (its log validator refuses more). Retries after pre-send refusals stop cleanly here: a fresh simulation
      // starts a new run of the same workflow (nothing of this one was sent by its cancelled attempts).
      if (record.attempts.length >= 16) fail('UNIVERSAL_ATTEMPT_LIMIT_SIMULATE_AGAIN');
      return network.ecosystem === 'EVM' ? beginEvm(record, owner) : beginSolana(record);
    }); },
    /** EVM: the handoff boundary; SUBMITTING is durable before the browser calls the wallet. */
    async handoff(id: string, expectedAttempt?: string): Promise<UniversalRecord> { return locked(id, async () => {
      const record = await load(id), attempt = record.attempts.at(-1);
      if (expectedAttempt !== undefined && attempt?.attemptId !== expectedAttempt) fail('UNIVERSAL_ATTEMPT_ID_MISMATCH');
      if (isUniversalQuoteSubject(record.owner) || isUniversalQuoteSubject(record.review.recipient)) fail('UNIVERSAL_WALLET_HANDOFF_NOT_AUTHORIZED');
      if (!executionEnabled || !signable(record) || attempt?.ecosystem !== 'EVM' || attempt.state !== 'PREPARED' || record.authorization !== attempt.reviewCommitment ||
          now().getTime() >= Date.parse(record.review.expiresAt)) fail('UNIVERSAL_WALLET_HANDOFF_NOT_AUTHORIZED');
      const a = attempt as UniversalEvmAttempt, { d, rpc } = evmOf(record.review.route.sourceChain);
      const invalidate = async (code: string, changes: readonly RouteChange[] = []): Promise<never> => {
        await save(replaceAttempt(deauthorized(record, code, changes, true), { ...a, state: 'CANCELLED', note: code }));
        return fail(code);
      };
      if (a.step === 'DEPOSIT' && isBitcoin(record.review.route.destinationChain)) {
        await revalidateRoute(record, invalidate);
      } else {
        const outputRefusal = relayBitcoinOutputRefusal(record.review.route);
        if (outputRefusal) return invalidate(outputRefusal);
      }
      const [latest, pending] = await Promise.all([rpc('eth_getTransactionCount', [record.owner, 'latest']).then(evm.quantity),
        rpc('eth_getTransactionCount', [record.owner, 'pending']).then(evm.quantity)]);
      if (pending !== BigInt(a.nonce) || latest > pending) fail('UNIVERSAL_NONCE_CHANGED');
      await assertRequestFees(record.review, a.tx, rpc, d, 'latest', invalidate);
      if (now().getTime() >= Date.parse(record.review.expiresAt)) return invalidate('UNIVERSAL_REVIEW_EXPIRED');
      const next = replaceAttempt(record, { ...a, state: 'SUBMITTING' });
      return save(a.step === 'DEPOSIT' ? transition(next, 'SOURCE_SUBMITTED') : next);
    }); },
    /** EVM wallet result. A hash is recorded once (a repeated identical report is a no-op); ambiguity is observed, never resent. */
    async report(id: string, result: ({ kind: 'HASH'; hash: string } | { kind: 'UNKNOWN' | 'REJECTED'; code?: string }) & { attemptId?: string }): Promise<UniversalRecord> { return locked(id, async () => {
      const record = await load(id), attempt = record.attempts.at(-1);
      if (!attempt || attempt.ecosystem !== 'EVM') fail('UNIVERSAL_ATTEMPT_MISSING');
      const a = attempt as UniversalEvmAttempt;
      if (result.attemptId && result.attemptId !== a.attemptId) {
        // P0 hotfix: the same rule as the certified Router — an identical re-report of an EARLIER attempt's already-recorded hash (the browser's
        // outbox delivering it again) is answered with the record and changes nothing; anything else for an earlier attempt is still refused.
        const earlier = record.attempts.find(item => item.attemptId === result.attemptId);
        if (result.kind === 'HASH' && typeof result.hash === 'string' && earlier?.ecosystem === 'EVM' && earlier.transactionHash && earlier.transactionHash === result.hash.toLowerCase()) return record;
        fail('UNIVERSAL_ATTEMPT_ID_MISMATCH');
      }
      if (result.kind === 'HASH') {
        const hash = result.hash.toLowerCase();
        if (!/^0x[0-9a-f]{64}$/.test(hash)) fail('UNIVERSAL_HASH_INVALID');
        if (a.transactionHash) { if (a.transactionHash !== hash) fail('UNIVERSAL_HASH_DIVERGENT'); return record; }
        if (!['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN'].includes(a.state)) fail('UNIVERSAL_ATTEMPT_STATE_INVALID');
        return save(replaceAttempt({ ...record, error: null }, { ...a, state: 'PENDING', transactionHash: hash }));
      }
      if (a.state !== 'SUBMITTING') return record;
      return save(replaceAttempt({ ...record, error: 'UNIVERSAL_SUBMISSION_UNKNOWN' }, { ...a, state: 'SUBMISSION_RESULT_UNKNOWN',
        note: result.kind === 'REJECTED' ? 'UNIVERSAL_REPORTED_REJECTED_UNPROVEN' : 'UNIVERSAL_SUBMISSION_UNKNOWN' }));
    }); },
    /** Solana: verify the reviewed bytes (or them with verified Lighthouse checks around the deposit, and a fee inside the authorized ceiling: KAN-158) and the owner signature, persist both, then broadcast exactly once. */
    async submit(id: string, signedTransaction: string): Promise<UniversalRecord> { return locked(id, async () => {
      const record = await load(id), attempt = record.attempts.at(-1);
      if (isUniversalQuoteSubject(record.owner) || isUniversalQuoteSubject(record.review.recipient)) fail('UNIVERSAL_WALLET_HANDOFF_NOT_AUTHORIZED');
      if (!executionEnabled || !signable(record) || attempt?.ecosystem !== 'SOLANA' || attempt.state !== 'PREPARED' || record.authorization !== attempt.reviewCommitment)
        fail('UNIVERSAL_WALLET_HANDOFF_NOT_AUTHORIZED');
      const a = attempt as UniversalSolanaAttempt, src = record.review.source as SolanaReviewSource;
      // Provider admission was re-checked when this transaction was prepared, immediately before the wallet prompt (`beginSolana`), and the
      // blockhash bounds the time since. A signed deposit is never discarded for a re-quote: it stays valid until its last valid block height.
      let signed: SignedSolanaTransaction, verified = false;
      try {
        // BUILD-FLOFI-MAYAN-INTEGRATION-001: a Mayan transaction carries the message account's signature beside the owner's, both over the reviewed message.
        signed = isMayan(record.review.route) && !isMayanSwift(record.review.route) ? mayanSignedTransaction(record.review, signedTransaction)
          : verifySignedSolanaSwap({ message: src.message, owner: record.owner, ...src.mayanSwift ? { lookupTables: src.mayanSwift.lookupTables } : {} }, signedTransaction, 'UNIVERSAL',
            { fee: bridgeFeeAuthorization(src), placement: 'AROUND' });
        verified = true;
        if (now().getTime() >= Date.parse(record.review.expiresAt) || await blockHeight('confirmed') >= src.lastValidBlockHeight) fail('UNIVERSAL_QUOTE_STALE');
        await claimSolana('signature', signed.signature, id);
      } catch (cause) {
        // KAN-158: once the wallet's bytes were verified, a node that did not answer is no change of the wallet's.
        const code = cause instanceof Error && CODE.test(cause.message) ? cause.message : null, failure = verified && !code?.startsWith('UNIVERSAL_') ? 'UNIVERSAL_SUBMISSION_CHECK_UNAVAILABLE' : code ?? 'UNIVERSAL_TRANSACTION_CHANGED';
        let change: SolanaWalletChange | undefined;
        if (failure === 'UNIVERSAL_TRANSACTION_CHANGED') try { change = describeSolanaWalletChange(src.message, signedTransaction, src.mayanSwift?.lookupTables ?? {}); } catch { change = undefined; }
        return save(replaceAttempt(deauthorized(record, failure), { ...a, state: 'CANCELLED', note: failure, ...change ? { walletChange: change } : {} }));
      }
      const submitting = await save(replaceAttempt(transition({ ...record, error: null }, 'SOURCE_SUBMITTED'),
        { ...a, state: 'SUBMITTING', transactionHash: signed.signature, transaction: signed.transaction, walletGuard: signed.walletGuard ?? null }));
      const current = submitting.attempts.at(-1) as UniversalSolanaAttempt;
      try {
        const result = await input.solanaRpc('sendTransaction', [signed.transaction, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 10 }]);
        if (result !== signed.signature) fail('UNIVERSAL_SUBMISSION_RESULT_MISMATCH');
        return save(replaceAttempt(submitting, { ...current, state: 'PENDING' }));
      } catch {
        // The signature is durable; observation by signature resolves this. There is never a second deposit.
        return save(replaceAttempt({ ...submitting, error: 'UNIVERSAL_SUBMISSION_UNKNOWN_OBSERVE_EXISTING' }, { ...current, state: 'SUBMISSION_RESULT_UNKNOWN' }));
      }
    }); },
    /** Records a proven pre-broadcast failure or refusal. Anything that may have reached the network stays observation-only. */
    async walletFailure(id: string, diagnostic: UniversalWalletDiagnostic): Promise<UniversalRecord> { return locked(id, async () => {
      const record = await load(id), attempt = record.attempts.at(-1);
      if (diagnostic.attemptId && diagnostic.attemptId !== attempt?.attemptId) fail('UNIVERSAL_ATTEMPT_ID_MISMATCH');
      if (JSON.stringify(diagnostic).length > 65_536 || typeof diagnostic.invoked !== 'boolean' || !Array.isArray(diagnostic.calls) || !/^UNIVERSAL_[A-Z0-9_]{2,70}$/.test(diagnostic.code))
        fail('UNIVERSAL_DIAGNOSTIC_INVALID');
      if (!attempt || attempt.transactionHash) fail('UNIVERSAL_DIAGNOSTIC_NOT_PRE_SUBMISSION');
      if (attempt!.ecosystem === 'SOLANA') {
        // The wallet never returned signed bytes: FloFi holds nothing it could broadcast.
        if (attempt!.state !== 'PREPARED') fail('UNIVERSAL_DIAGNOSTIC_NOT_PRE_SUBMISSION');
        return save(replaceAttempt(deauthorized(record, diagnostic.code), { ...attempt!, state: 'CANCELLED', note: diagnostic.code }));
      }
      const send = diagnostic.calls.find(c => c.submission === true), error = send?.error as { code?: unknown } | undefined;
      const refused = diagnostic.invoked && send !== undefined && send.result === undefined && typeof error?.code === 'number' && error.code === diagnostic.rejectionCode &&
        REFUSALS.includes(error.code);
      if ((!diagnostic.invoked && attempt!.state !== 'PREPARED') || (diagnostic.invoked || send) && !refused || !['PREPARED', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN'].includes(attempt!.state)) fail('UNIVERSAL_DIAGNOSTIC_NOT_PRE_SUBMISSION');
      // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: a pre-send wallet nonce refusal keeps both sides of the disagreement (the wallet's count as the
      // browser read it, FloFi's own latest/pending reads now), so support can tell a lagging wallet view from a real pending transaction.
      const nonceCheck = !diagnostic.invoked && WALLET_NONCE_REFUSAL.test(diagnostic.code)
        ? await nonceCheckOf(record, attempt as UniversalEvmAttempt, diagnostic.nonce) : undefined;
      // A wallet refusal is named by the server from its refusal code (security review), never by a client label that could claim a pre-wallet reason.
      const note = refused ? refusalNote('UNIVERSAL', error!.code as number) : diagnostic.code;
      return save(replaceAttempt(deauthorized(record, note), { ...attempt!, state: 'CANCELLED', note, ...nonceCheck ? { nonceCheck } : {} }));
    }); },
    /**
     * Observation never sends new bytes, even when a wallet response or an earlier worker was lost; it only re-sends the recorded owner-signed bytes
     * of an accepted Solana attempt while their blockhash is valid (`solana-landing.ts`).
     */
    async observe(id: string): Promise<UniversalRecord> { return locked(id, async () => {
      let record = await load(id);
      // Current allowance is an independently pinned read, never the allowance quoted at Review.
      // BUILD-NORA-002: a LayerZero send burns from its caller and grants no allowance: no spender exists to observe (never Relay's Depository).
      const route = record.review.route;
      if (record.review.source.ecosystem === 'EVM' && route.inputToken.address && !isLayerZero(route)) {
        const { rpc, d } = evmOf(route.sourceChain);
        record = await save({ ...record, allowanceObservation: await observeEvmAllowance(rpc,
          { chain: route.sourceChain, owner: record.owner, token: route.inputToken.address, spender: spenderOf(route, d) }, now().toISOString()) });
      }
      const observe = async () => {
        if (record.verdict !== 'PENDING') return record;
        let attempt = active(record);
        if (attempt && legacyUnprovenApproval(attempt)) {
          attempt = { ...attempt, state: 'SUBMISSION_RESULT_UNKNOWN', note: 'UNIVERSAL_LEGACY_TIMEOUT_UNPROVEN' };
          record = await save(replaceAttempt({ ...record, error: 'UNIVERSAL_LEGACY_TIMEOUT_UNPROVEN', authorization: null }, attempt));
        }
        if (attempt) {
          record = attempt.ecosystem === 'EVM' ? await observeEvmAttempt(record, attempt) : await observeSolanaAttempt(record, attempt);
          if (record.verdict !== 'PENDING' || active(record)) return record;
        }
        return UNIVERSAL_SETTLING.includes(record.phase) ? observeSettlement(record) : record;
      };
      try {
        record = await observe();
        const last = record.attempts.at(-1);
        const outcome = record.verdict === 'RECONCILED' ? 'RECONCILED' : record.refund ? 'REFUND_OBSERVED'
          : record.destination ? 'DESTINATION_OBSERVED' : last?.state === 'REVERTED' ? 'REVERTED'
          : last?.state === 'CONFIRMED' ? last.step === 'APPROVAL' ? 'APPROVAL_CONFIRMED' : last.step === 'UNWRAP' ? 'UNWRAP_CONFIRMED' : 'CONFIRMED' : last?.state === 'PENDING' ? 'PENDING'
          : !last || last.state === 'CANCELLED' ? 'NOT_SUBMITTED'
          // BUILD-FLOFI-RELIABILITY-FIX-001 (P01): past its blockhash validity with no status and no finalized transaction it can never land: that is
          // established non-execution (the run stays open for a fresh quote and a new authorization), never an undetermined submission.
          : expiredUnexecuted(last) ? 'NOT_EXECUTED' : 'UNDETERMINED';
        return save({ ...record, observation: { checkedAt: now().toISOString(), outcome,
          reason: record.error ?? (record.destination ? 'UNIVERSAL_DESTINATION_OBSERVED' : record.source ? 'UNIVERSAL_SOURCE_CONFIRMED' : last?.note ?? 'UNIVERSAL_NOT_STARTED') } });
      } catch (cause) {
        const code = cause instanceof Error ? cause.message : '';
        if (!/^(PUBLIC_RPC_|SOLANA_RPC_(?!METHOD_DENIED)|UNIVERSAL_(RPC_|DISCOVERY_|WRONG_CHAIN)|EVM_OBSERVATION_)/.test(code)) throw cause;
        // Discovery may have saved a cursor or a hash before a later RPC failed. Reload that latest snapshot.
        record = await load(id);
        return save({ ...record, observation: { checkedAt: now().toISOString(), outcome: 'TEMPORARY_FAILURE', reason: code } });
      }
    }); },
    load,
  };
}
export type UniversalRouterService = ReturnType<typeof createUniversalRouterService>;
export { solanaAddress };

export type StandaloneCandidate = { provider: 'relay' | 'lifi' | 'across'; workflow: SemanticWorkflow };
type Prepared = UniversalRecord | RouterRecord;
type PreparationResult = { ok: true; value: Prepared } | { ok: false; code: string; correlationId?: string };
type Simulation = (candidate: StandaloneCandidate) => Promise<PreparationResult>;

/** New standalone EVM intents only. Adapters keep their own storage, authorization and
 * reconciliation. Materialize the winner under its native flow, never a Relay-shaped Across run. */
export async function prepareStandaloneBridge(workflow: SemanticWorkflow, owner: string, input: {
  provenance: UniversalProvenance; preview: Simulation; simulate: Simulation;
}): Promise<PreparationResult> {
  const fields = validateUniversalBridgeWorkflow(workflow);
  if (isUniversalQuoteSubject(owner) || !/^0x[0-9a-f]{40}$/.test(owner)) return fail('UNIVERSAL_OWNER_INVALID');
  const certified = certifiedBridgeCandidates(workflow);
  if (!certified.length) return fail('UNIVERSAL_NO_EXECUTABLE_ROUTE');
  const routes: StandaloneCandidate[] = [...fields.providers.includes('relay') ? [{ provider: 'relay' as const, workflow }] : [], ...certified];
  const check = (candidate: StandaloneCandidate, result: PreparationResult) => {
    if (!result.ok) return result;
    const run = result.value;
    if (run.format !== (candidate.provider === 'relay' ? 'flofi.universal-bridge-run.v1' : 'flofi.router-run.v1') ||
        run.provenance !== input.provenance || run.owner !== owner || run.phase !== 'PREPARED' || run.attempts.length ||
        run.authorization !== null || run.review.selection.selected !== candidate.provider ||
        run.review.recipient !== (fields.recipient === 'CONNECTED_OWNER' ? owner : fields.recipient) ||
        JSON.stringify(run.workflow) !== JSON.stringify(candidate.workflow)) return fail('UNIVERSAL_REVIEW_CHANGED');
    return result;
  };
  const previews = routes.length > 1 ? await Promise.all(routes.map(async candidate => check(candidate, await input.preview(candidate)))) : [];
  const refusal = previews.find(result => !result.ok && stopsBridgeSelection(result.code));
  if (refusal) return refusal;
  const prepared = previews.flatMap(result => result.ok ? [result.value] : []);
  let failure = previews.find(result => !result.ok);
  const refreshed: Prepared[] = [];
  for (let remaining = routes.length; remaining > 0; remaining--) {
    const winner = bestPreparedBridge(workflow, prepared, Date.now());
    const candidate = routes.length === 1 ? routes[0] : routes.find(route => route.provider === winner?.review.selection.selected);
    if (!candidate) break;
    if (winner) prepared.splice(prepared.indexOf(winner), 1);
    const result = check(candidate, await input.simulate(candidate));
    if (!result.ok) {
      // Only a new, unsigned preparation may fall through. Never retry an identity or authority refusal.
      if (stopsBridgeSelection(result.code)) return result;
      failure = result;
      continue;
    }
    refreshed.push(result.value);
    const best = bestPreparedBridge(workflow, [...refreshed, ...prepared], Date.now());
    if (best && refreshed.includes(best)) return { ok: true, value: best };
  }
  const fallback = bestPreparedBridge(workflow, refreshed, Date.now());
  return fallback ? { ok: true, value: fallback } : failure ?? { ok: false, code: 'UNIVERSAL_NO_EXECUTABLE_ROUTE' };
}

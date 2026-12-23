// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-TRANSFER-UX-001 coordinator for one owner-signed direct transfer on a Solana cluster (mainnet-beta with real funds, or Devnet).
 * It never holds a key, never signs and broadcasts only the owner's exact reviewed bytes, once:
 *   simulate → Review (owner acceptance) → begin (fresh checks, owner lease, durable PREPARED before the wallet is asked) →
 *   submit (exact bytes + owner signature verified, signature durable, then one broadcast) → observe (signature status, finality,
 *   independent reconciliation of the actual balance movements) → Evidence Bundle.
 * A refused or failed wallet request records that nothing was sent; an unknown submission is only ever observed by its signature, and a
 * blockhash past its last valid block height proves the transfer can never land — so recovery never creates a second transfer.
 */
import { randomBytes } from 'node:crypto';
import { assertExecutionEnabled } from './execution-guard.ts';
import { isAbsolute } from 'node:path';
import { validateAuthoringWorkflow, createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { assertSolanaTransferReview, describeSolanaWalletChange, readSolanaTransferFacts, simulateKoraSolanaTransfer, simulateSolanaTransfer, solanaAddress, solanaTransferIntent,
  SolanaPlatformFeeRefusal,
  verifySignedSolanaTransfer, verifySolanaCluster, type SignedSolanaTransaction, type SolanaRpc, type SolanaTransferProfile, type SolanaTransferReview,
  type SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import { createSolanaTransferRun, prepareSolanaTransferAttempt, recordSolanaTransferRelay, recordSolanaTransferSignature, solanaTransferObservationDecision,
  solanaTransferTransition, validateSolanaTransferRun, createFileExecutionStorage, logMissing, utf8, type ExecutionStorage, type SolanaTransferProvenance,
  type SolanaTransferRun } from '@defi-workflow-engine/reference-executor';
import { buildSolanaTransferEvidence, classifySolanaTransferEvidence, reconcileSolanaTransferAttempt, recoverKoraTransaction, type SolanaTransferEvidenceClass,
  type SolanaTransferObservation } from '@defi-workflow-engine/reference-reconciler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { solanaTransactionClaim } from './solana-transaction-claim.ts';
import { submissionCheckFailure } from './solana-submit-checks.ts';
import { provenSolanaDecision, rebroadcastSolanaTransaction, solanaHandoffWindowOpen } from './solana-landing.ts';
import { assertKoraStillSelected, withKoraFallback, type KoraGas, type KoraRelayOutcome } from '../gas-abstraction/kora/runtime.ts';
import { legStillAuthorized, type IntegratedFeePlan } from '../platform-fee/integrated-leg.ts';

const X = 'SOLANA_TRANSFER';
/** `change`: what the wallet altered in a refused transaction (public keys, counts and hashes only; never its bytes or signatures). */
export type SolanaTransferWalletDiagnostic = { stage: 'CONNECT' | 'SIGN' | 'PREFLIGHT'; code: string; error: unknown; change?: SolanaWalletChange };
export type SolanaTransferRecord = SolanaTransferRun & { observations: SolanaTransferObservation[]; evidence: ReturnType<typeof buildSolanaTransferEvidence> | null;
  error: string | null; evidenceClass: SolanaTransferEvidenceClass; notSubmitted?: boolean; submissionError?: string; walletDiagnostic?: SolanaTransferWalletDiagnostic;
  /**
   * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: why a feeable transfer's Review carries no platform fee leg (the fee is then not charged for this
   * execution, and its Review says so). Absent when the leg is in the Review or nothing was feeable.
   */
  platformFeeNotCollected?: string };
export type SolanaTransferBegin = { record: SolanaTransferRecord; unsignedTransaction: string; walletChain: string };
const code = (cause: unknown, fallback: string) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : fallback;

/** One coordinator per cluster profile; the profile selects the chain, cluster identity, run ids and the real-funds rule. */
export function createSolanaTransferService(input: { profile: SolanaTransferProfile; rpc: SolanaRpc; journalDir?: string; storage?: ExecutionStorage;
  provenance: SolanaTransferProvenance; executionEnabled: boolean; now?: () => number;
  /** ADR-0010 §4: Pimlico's Kora fee payer for an owner whose SOL cannot pay (mainnet SPL tokens only); absent: native gas only, as before. */
  kora?: KoraGas | null;
  /**
   * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the server's integrated platform fee plan for a reviewed workflow (`platform-fee/integrated.ts`, from the
   * trusted server configuration only). Absent: no fee is ever composed (as before).
   */
  feePlan?: ((workflow: SemanticWorkflow) => Promise<IntegratedFeePlan>) | null }) {
  const { profile } = input;
  const kora = profile.realFunds ? input.kora ?? null : null;
  if (input.provenance !== 'MOCKED' && input.provenance !== profile.provenance) throw new Error(`${X}_PROVENANCE_INVALID`);
  // Local mode keeps a journal directory; cloud mode supplies shared durable storage instead.
  if (!input.storage && (!input.journalDir || !isAbsolute(input.journalDir) || input.journalDir.includes('/.git/'))) throw new Error(`${X}_STORAGE_INVALID`);
  const storage = input.storage ?? createFileExecutionStorage(input.journalDir!, `${X}_BUSY`), { log, leases } = storage;
  const idPattern = new RegExp(`^${profile.idPrefix}-[a-f0-9]{32}$`);
  const idCheck = (id: string) => { if (typeof id !== 'string' || !idPattern.test(id)) throw new Error(`${X}_ID_INVALID`); return id; };
  const now = input.now ?? Date.now;
  const assertCluster = () => verifySolanaCluster(input.rpc, profile.genesisHash).catch((cause: unknown) => { throw new Error(`${X}_WRONG_CLUSTER`, { cause }); });
  const path = (id: string) => idCheck(id) + '.jsonl';
  const classify = (record: Pick<SolanaTransferRecord, 'provenance' | 'ownerInitiated' | 'observations'>) =>
    classifySolanaTransferEvidence({ provenance: record.provenance, ownerInitiated: record.ownerInitiated, observation: record.observations.at(-1) ?? null });
  /** Append-only history: every line is a valid run that never rewrites what an earlier line established. */
  const validate = (bytes: Uint8Array) => {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!text.endsWith('\n') || bytes.length > 16_777_216) throw new Error(`${X}_STORE_CORRUPT`);
    let prior: SolanaTransferRecord | null = null;
    for (const line of text.trimEnd().split('\n')) {
      const record = JSON.parse(line) as SolanaTransferRecord;
      validateSolanaTransferRun(record);
      if (record.provenance !== input.provenance || record.review.chain !== profile.chain || record.evidenceClass !== classify(record) ||
          record.notSubmitted && (record.attempt?.signature || record.attempt && record.attempt.state !== 'CANCELLED') ||
          record.evidence && record.verdict !== 'RECONCILED') throw new Error(`${X}_STORE_CORRUPT`);
      if (prior) {
        const prefix = (a: unknown[], b: unknown[]) => b.length >= a.length && JSON.stringify(b.slice(0, a.length)) === JSON.stringify(a);
        if (record.id !== prior.id || record.review.commitment !== prior.review.commitment || !prefix(prior.journal.entries, record.journal.entries) ||
            !prefix(prior.observations, record.observations) || prior.attempt && !record.attempt || prior.verdict !== 'PENDING' && record.verdict !== prior.verdict ||
            prior.attempt?.signature && prior.attempt.signature !== record.attempt?.signature || prior.attempt?.transaction && prior.attempt.transaction !== record.attempt?.transaction ||
            // ADR-0010: a Kora attempt's owner signature and Kora's verified bytes, once recorded, never change either.
            prior.attempt?.kora && prior.attempt.kora.ownerSignature !== record.attempt?.kora?.ownerSignature ||
            prior.attempt?.kora?.signedTransaction && prior.attempt.kora.signedTransaction !== record.attempt?.kora?.signedTransaction ||
            prior.evidence && JSON.stringify(prior.evidence) !== JSON.stringify(record.evidence)) throw new Error(`${X}_STORE_CORRUPT`);
      }
      prior = record;
    }
  };
  const load = async (id: string): Promise<SolanaTransferRecord> => {
    const bytes = await log.read(path(id)); if (!bytes) throw logMissing(path(id)); validate(bytes);
    return JSON.parse(utf8(bytes).trimEnd().split('\n').at(-1)!) as SolanaTransferRecord;
  };
  const save = async (record: SolanaTransferRecord) => {
    const next = { ...record, evidenceClass: classify(record) };
    const prior = utf8(await log.read(path(record.id)));
    await log.extend(path(record.id), new TextEncoder().encode(prior + JSON.stringify(next) + '\n'), validate);
    return next;
  };
  // Cross-process exclusive section: a PID lock directory locally, a fenced lease in shared storage.
  const locked = <T,>(key: string, action: () => Promise<T>): Promise<T> => leases.hold(key, action);
  const blockHeight = async (commitment: 'confirmed' | 'finalized') => {
    const height = await input.rpc('getBlockHeight', [{ commitment }]);
    if (!Number.isSafeInteger(height)) throw new Error('SOLANA_RPC_INVALID');
    return height as number;
  };
  /**
   * HOTFIX-WORKFLOW-CONCURRENCY-001: transaction identity, never owner identity. Each reviewed message (blockhash + instructions) is handed
   * to a wallet for exactly one run and each owner signature belongs to exactly one run; any number of the owner's transfers may be pending.
   * Two identical transfers are two runs with two different messages. The same message twice would be one Solana transaction that lands
   * once, so it needs a fresh Simulate.
   */
  // A message whose holder was cancelled before any signature existed was never broadcast by FloFi; a new run may take it over.
  const neverSigned = async (holder: string) => { const prior = await load(holder); return prior.attempt?.state === 'CANCELLED' && !prior.attempt.signature; };
  const claimTransaction = (kind: 'message' | 'signature', value: string, id: string) => solanaTransactionClaim(storage, `${value.replace(/^0x/, '')}.${profile.idPrefix}-${kind}`, id,
    kind === 'message' ? `${X}_DUPLICATE_TRANSACTION_SIMULATE_AGAIN` : `${X}_DUPLICATE_SIGNATURE_NOT_SUBMITTED`, kind === 'message' ? neverSigned : undefined);
  /**
   * Fresh chain facts just before the wallet is asked: the owner still holds the amount, the fee, any reviewed account deposit and its own
   * rent-exempt reserve; the token, both token accounts and every extension are still acceptable; a recipient account the Review saw is still
   * there (one created since needs no deposit — the idempotent creation is then a no-op). Nothing is signed when any of it changed.
   */
  async function assertStillExecutable(review: SolanaTransferReview): Promise<void> {
    if (review.gas) {
      // ADR-0010: Kora pays the fee and any deposit; the owner's SOL is not needed (its account may not exist). The token checks stay, plus the
      // policy (no SOL arrived since Review), Kora's payment account and the fee the owner repays.
      if (!kora) throw new Error('KORA_NOT_ENABLED');
      const facts = await readSolanaTransferFacts(input.rpc, solanaTransferIntent(review.workflow, review.owner), review.token?.sourceAccount,
        { ownerMayBeAbsent: true, ...review.platformFee ? { platformFee: review.platformFee } : {} });
      const debit = BigInt(review.amount) + BigInt(review.platformFee?.amount ?? '0');
      if (!review.token || !facts.token || BigInt(facts.token.sourceAmount) < debit) throw new Error(`${X}_INSUFFICIENT_TOKEN_BALANCE`);
      if (!review.token.createDestination && facts.token.createDestination) throw new Error(`${X}_DESTINATION_ACCOUNT_CLOSED_REVIEW_REQUIRED`);
      await assertKoraStillSelected(input.rpc, review.owner, review.gas, { account: review.token.sourceAccount, amount: debit });
      return;
    }
    const facts = await readSolanaTransferFacts(input.rpc, solanaTransferIntent(review.workflow, review.owner), review.token?.sourceAccount);
    const amount = BigInt(review.amount), owner = BigInt(facts.state.ownerLamports), reserve = BigInt(facts.state.rentExemptMinimum);
    const deposit = BigInt(review.maximumAccountCreationLamports), leg = review.platformFee ? BigInt(review.platformFee.amount) : 0n;
    // The platform fee leg is debited from the same asset in the same transaction: the wallet must still hold the amount plus the fee.
    if (owner - (review.token ? 0n : amount + leg) - BigInt(review.estimatedFeeLamports) - deposit < reserve) throw new Error(`${X}_INSUFFICIENT_SOL`);
    if (review.token && (!facts.token || BigInt(facts.token.sourceAmount) < amount + leg)) throw new Error(`${X}_INSUFFICIENT_TOKEN_BALANCE`);
    if (review.token && facts.token && !review.token.createDestination && facts.token.createDestination) throw new Error(`${X}_DESTINATION_ACCOUNT_CLOSED_REVIEW_REQUIRED`);
    if (!review.token && !facts.state.recipientExists && amount < reserve) throw new Error(`${X}_AMOUNT_BELOW_RENT_EXEMPT`);
  }
  return {
    load,
    profile,
    executionEnabled: input.executionEnabled,
    /** Read-only: chain facts, the exact message and its simulation. Nothing is signed or sent. */
    async simulate(workflowInput: unknown, owner: string): Promise<SolanaTransferRecord> {
      const workflow = validateAuthoringWorkflow(workflowInput, createBaseSepoliaReviewContext());
      if (workflow.nodes.find(node => node.actionType === 'asset.transfer')?.chainId !== profile.chain) throw new Error(`${X}_NETWORK_UNSUPPORTED`);
      // Native first, exactly as before; the Kora fee payer only for an owner whose SOL cannot pay (ADR-0010 §2, §4).
      const signer = solanaAddress(owner), at = now();
      // The integrated platform fee: the server's plan only (treasury from trusted configuration, amount from the canonical policy). A leg the
      // treasury side cannot take exactly (its account is missing) leaves the transfer available without collection, and says so.
      const plan = input.feePlan ? await input.feePlan(workflow) : null;
      let notCollected: string | null = plan?.kind === 'NOT_COLLECTED' ? plan.code : null;
      // A transfer's fee is added on top, in the transfer's own asset (the compiler's only shape): any other plan is not charged.
      const request = plan?.kind === 'COLLECT' && plan.namespace === 'solana' && plan.treatment === 'ON_TOP'
        ? { treasury: plan.treasury, amount: plan.line.fee, policyId: plan.policyId } : null;
      if (plan?.kind === 'COLLECT' && !request) notCollected = plan.namespace === 'solana' ? 'PLATFORM_FEE_TREATMENT_UNRESOLVED' : 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE';
      const simulate = (platformFee: typeof request) => withKoraFallback(
        () => simulateSolanaTransfer(workflow, signer, input.rpc, at, platformFee ? { platformFee } : {}),
        kora ? () => simulateKoraSolanaTransfer(workflow, signer, input.rpc, kora.port, at, platformFee ? { platformFee } : {}) : null);
      let review: SolanaTransferReview;
      try { review = await simulate(request); }
      catch (cause) {
        if (!request || !(cause instanceof SolanaPlatformFeeRefusal)) throw cause;
        notCollected = cause.code;
        review = await simulate(null);
      }
      const id = `${profile.idPrefix}-` + randomBytes(16).toString('hex');
      return save({ ...createSolanaTransferRun(id, review, input.provenance), observations: [], evidence: null, error: null, evidenceClass: 'PUBLIC_READ_ONLY',
        ...notCollected ? { platformFeeNotCollected: notCollected } : {} });
    },
    async review(id: string, commitment: string, workflow: SemanticWorkflow): Promise<SolanaTransferRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      if (record.attempt || record.review.commitment !== commitment) throw new Error(`${X}_AUTHORIZATION_REPLACED`);
      assertSolanaTransferReview(record.review, workflow, record.review.owner, await blockHeight('confirmed'), now());
      return save({ ...record, authorization: commitment, error: null });
    }); },
    async invalidate(id: string): Promise<SolanaTransferRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: an edit after the run ended concerns the workflow's next Review, never this execution's outcome.
      // The authorization is always withdrawn; the review-required code is recorded only while the run is still pending.
      return record.authorization ? save({ ...record, authorization: null, ...record.verdict === 'PENDING' ? { error: `${X}_SEMANTIC_EDIT_REQUIRES_REVIEW` } : {} }) : record;
    }); },
    async begin(id: string, owner: string, workflow: SemanticWorkflow): Promise<SolanaTransferBegin> { return locked(idCheck(id), async () => {
      if (!input.executionEnabled) throw new Error(profile.realFunds ? `${X}_MAINNET_EXECUTION_NOT_ENABLED` : `${X}_EXECUTION_NOT_ENABLED`);
      const record = await load(id);
      if (record.authorization !== record.review.commitment) throw new Error(`${X}_REVIEW_REQUIRED`);
      if (record.attempt) throw new Error(`${X}_EXISTING_ATTEMPT_OBSERVE_ONLY`);
      await assertCluster();
      const height = await blockHeight('confirmed');
      assertSolanaTransferReview(record.review, workflow, solanaAddress(owner), height, now());
      // BUILD-FLOFI-RELIABILITY-FIX-001: a blockhash too close to expiry is never handed to the wallet (it would expire unexecuted).
      if (!solanaHandoffWindowOpen(height, record.review.lastValidBlockHeight)) throw new Error('SOLANA_TRANSFER_REVIEW_EXPIRED');
      // The reviewed platform fee leg is still exactly what the server would compose now (kill switch, treasury, policy and amount); otherwise a
      // fresh Simulate is required. Nothing is signed with a stale leg.
      if (record.review.platformFee) {
        const plan = input.feePlan ? await input.feePlan(record.review.workflow) : null;
        if (!plan || !legStillAuthorized(record.review.platformFee, plan)) throw new Error('PLATFORM_FEE_CHANGED_SIMULATE_AGAIN');
      }
      await assertStillExecutable(record.review);
      // The window again, after the checks above spent their reads: what the wallet gets is measured last (BUILD-FLOFI-RELIABILITY-FIX-001).
      const handoff = await blockHeight('confirmed');
      if (!solanaHandoffWindowOpen(handoff, record.review.lastValidBlockHeight)) throw new Error('SOLANA_TRANSFER_REVIEW_EXPIRED');
      await claimTransaction('message', record.review.messageHash, id);
      const prepared = await save({ ...record, ...prepareSolanaTransferAttempt(record, handoff), error: null }); // Durable BEFORE the wallet is asked to sign.
      return { record: prepared, unsignedTransaction: record.review.unsignedTransaction, walletChain: profile.walletChain };
    }); },
    /** The wallet never returned signed bytes: no transaction can exist. */
    async walletFailure(id: string, diagnostic: SolanaTransferWalletDiagnostic): Promise<SolanaTransferRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      if (JSON.stringify(diagnostic).length > 16_384 || !new RegExp(`^${X}_[A-Z0-9_]{2,70}$`).test(diagnostic.code)) throw new Error(`${X}_DIAGNOSTIC_INVALID`);
      if (record.attempt && record.attempt.state !== 'PREPARED') throw new Error(`${X}_DIAGNOSTIC_NOT_PRE_SUBMISSION`);
      const cancelled = record.attempt ? solanaTransferTransition(record, 'CANCELLED') : record;
      return save({ ...record, ...cancelled, authorization: null, notSubmitted: Boolean(record.attempt), walletDiagnostic: diagnostic, error: diagnostic.code, submissionError: diagnostic.code });
    }); },
    /** Verify the reviewed bytes (or a verified wallet guard) and the owner signature, persist both, then broadcast once. */
    async submit(id: string, signedTransaction: string): Promise<SolanaTransferRecord> { return locked(idCheck(id), async () => {
      assertExecutionEnabled();
      const record = await load(id);
      if (record.attempt?.state !== 'PREPARED' || record.authorization !== record.review.commitment) throw new Error(`${X}_WALLET_HANDOFF_NOT_AUTHORIZED`);
      let signed: SignedSolanaTransaction;
      try {
        // The reviewed bytes, or the reviewed bytes plus only verified Lighthouse assertions the wallet appended (HOTFIX-PHANTOM-LIGHTHOUSE-001).
        signed = verifySignedSolanaTransfer(record.review, signedTransaction);
      } catch (cause) {
        const failure = code(cause, `${X}_TRANSACTION_CHANGED`);
        // FloFi never broadcasts unverified or mis-signed bytes; the refusal keeps a description of what the wallet changed (never the bytes).
        let change: SolanaWalletChange | undefined;
        if (failure === `${X}_TRANSACTION_CHANGED`) try { change = describeSolanaWalletChange(record.review.message, signedTransaction, {}); } catch { change = undefined; }
        return save({ ...record, ...solanaTransferTransition(record, 'CANCELLED'), authorization: null, notSubmitted: true, error: failure, submissionError: failure,
          walletDiagnostic: { stage: 'SIGN', code: failure, error: { message: failure }, ...change ? { change } : {} } });
      }
      try {
        // Build 003: FloFi's own last checks of verified bytes (solana-submit-checks.ts): a failure here is never reported as a wallet change.
        await assertCluster();
        if (now() >= Date.parse(record.review.expiresAt) || await blockHeight('confirmed') >= record.review.lastValidBlockHeight) throw new Error(`${X}_REVIEW_EXPIRED`);
        await claimTransaction('signature', signed.signature, id);
      } catch (cause) {
        // Never broadcast stale bytes, a signature another execution owns, or bytes FloFi could not finish checking.
        const failure = submissionCheckFailure(cause, X, [`${X}_REVIEW_EXPIRED`, `${X}_DUPLICATE_SIGNATURE_NOT_SUBMITTED`]);
        return save({ ...record, ...solanaTransferTransition(record, 'CANCELLED'), authorization: null, notSubmitted: true, error: failure.code, submissionError: failure.code,
          walletDiagnostic: { stage: 'SIGN', code: failure.code, error: { message: failure.code, cause: failure.cause } } });
      }
      // Durable BEFORE any broadcast: the signature and bytes (Kora: the owner's signature and the owner-signed bytes, the transaction id unknown yet).
      let submitting = await save({ ...record, ...recordSolanaTransferSignature(record, signed), error: null });
      let broadcast = signed;
      const gas = submitting.review.gas;
      if (gas) {
        // ADR-0010 K1: Kora is called only with the verified owner-signed bytes carrying the reviewed payment; its answer is verified and recorded.
        let outcome: KoraRelayOutcome;
        try {
          assertExecutionEnabled();
          outcome = kora ? await kora.relay({ review: { message: submitting.review.message, owner: submitting.review.owner, gas }, ownerSigned: signed.transaction, prefix: X })
            : { kind: 'REFUSED', code: 'KORA_NOT_ENABLED' };
        } catch (cause) { outcome = { kind: 'REFUSED', code: code(cause, 'KORA_TRANSACTION_REFUSED') }; }
        if (outcome.kind === 'REFUSED') {
          // Kora refused before signing (or FloFi never called it): the fee payer's slot is empty, so these bytes can never land. A new Review
          // (a fresh quote, a new signature) is the only way on; nothing is ever re-created from these bytes.
          const unknown = solanaTransferTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN');
          return save({ ...submitting, ...solanaTransferTransition(unknown, 'NOT_FOUND'), verdict: 'NOT_EXECUTED', authorization: null, error: outcome.code,
            submissionError: outcome.code });
        }
        if (outcome.kind === 'UNKNOWN') return save({ ...submitting, ...solanaTransferTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN'),
          error: `${X}_SUBMISSION_UNKNOWN_OBSERVE_EXISTING`, submissionError: outcome.code });
        submitting = await save({ ...submitting, ...recordSolanaTransferRelay(submitting, outcome) });
        broadcast = { ...signed, signature: outcome.signature, transaction: outcome.transaction };
      }
      try {
        assertExecutionEnabled();
        // FloFi broadcasts the exact bytes itself (Kora: the same fully signed bytes Kora returned and also sends): one transaction, at most once.
        const result = await input.rpc('sendTransaction', [broadcast.transaction, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 10 }]);
        if (result !== broadcast.signature) throw new Error(`${X}_SUBMISSION_RESULT_MISMATCH`);
        return save({ ...submitting, ...solanaTransferTransition(submitting, 'PENDING') });
      } catch (cause) {
        // The signature is already durable. Observation by signature resolves this; there is never a second transfer.
        return save({ ...submitting, ...solanaTransferTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN'), error: `${X}_SUBMISSION_UNKNOWN_OBSERVE_EXISTING`,
          submissionError: code(cause, `${X}_RPC_SUBMISSION_FAILED`) });
      }
    }); },
    async observe(id: string): Promise<SolanaTransferRecord> { return locked(idCheck(id), async () => {
      let record = await load(id);
      const attempt = record.attempt;
      if (!attempt || record.verdict !== 'PENDING') return record;
      if (attempt.state === 'PREPARED') {
        const diagnostic: SolanaTransferWalletDiagnostic = { stage: 'SIGN', code: `${X}_WALLET_NOT_SUBMITTED`, error: { message: 'No signed transaction was returned before recovery.' } };
        return save({ ...record, ...solanaTransferTransition(record, 'CANCELLED'), authorization: null, notSubmitted: true, walletDiagnostic: diagnostic, error: diagnostic.code });
      }
      if (attempt.state === 'CANCELLED') return record;
      // Past this height an unseen transaction may have expired: MASTER-003 P03, only the chain's proof then says so (`provenSolanaDecision`).
      const finalizedHeight = await blockHeight('finalized');
      if (record.review.gas && attempt.kora && !attempt.signature) {
        // ADR-0010: Kora's answer was lost. The transaction is found by the owner's recorded signature (read-only), never re-created.
        const recovered = await recoverKoraTransaction(input.rpc, { owner: record.review.owner, ownerSignature: attempt.kora.ownerSignature, ownerSigned: attempt.transaction!,
          feePayer: record.review.gas.feePayer, sinceSlot: record.review.simulationResult.slot, lastValidBlockHeight: record.review.lastValidBlockHeight });
        if (recovered.state !== 'FOUND') {
          if (recovered.state === 'ABSENT' && finalizedHeight > record.review.lastValidBlockHeight) {
            let next: SolanaTransferRun = record;
            if (attempt.state === 'SUBMITTING') next = solanaTransferTransition(next, 'SUBMISSION_RESULT_UNKNOWN');
            return save({ ...record, ...solanaTransferTransition(next, 'NOT_FOUND'), verdict: 'NOT_EXECUTED', authorization: null, error: `${X}_TRANSACTION_EXPIRED_NOT_EXECUTED` });
          }
          return save({ ...record, error: `${X}_TRANSACTION_NOT_OBSERVED` });
        }
        record = await save({ ...record, ...recordSolanaTransferRelay(record, recovered) });
      }
      const observation = await reconcileSolanaTransferAttempt(record.review, record.attempt!, input.rpc);
      // An unavailable, malformed or wrong-cluster response proves nothing about whether a submitted transfer landed.
      if (!observation.found && !observation.absenceVerified) return save({ ...record, error: observation.reason });
      const decision = await provenSolanaDecision(input.rpc, solanaTransferObservationDecision(observation.found, finalizedHeight, record.review.lastValidBlockHeight),
        { signature: record.attempt!.signature, sinceSlot: record.review.simulationResult.slot, lastValidBlockHeight: record.review.lastValidBlockHeight });
      if (decision === 'WAIT') {
        // BUILD-FLOFI-RELIABILITY-FIX-001: not seen yet and still valid: the exact recorded bytes go out again (same signature, at most once).
        const current = record.attempt!;
        if (!observation.found && input.executionEnabled) await rebroadcastSolanaTransaction(input.rpc, { state: current.state, signature: current.signature,
          transaction: record.review.gas ? current.kora?.signedTransaction : current.transaction, lastValidBlockHeight: record.review.lastValidBlockHeight });
        return save({ ...record, error: observation.reason === 'TRANSACTION_NOT_OBSERVED' ? `${X}_TRANSACTION_NOT_OBSERVED` : observation.reason });
      }
      if (decision === 'EXPIRED') {
        let next: SolanaTransferRun = record;
        if (attempt.state === 'SUBMITTING') next = solanaTransferTransition(next, 'SUBMISSION_RESULT_UNKNOWN');
        next = solanaTransferTransition(next, next.attempt!.state === 'PENDING' ? 'EXPIRED' : 'NOT_FOUND');
        return save({ ...record, ...next, verdict: 'NOT_EXECUTED', authorization: null, error: `${X}_TRANSACTION_EXPIRED_NOT_EXECUTED` });
      }
      if (['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN'].includes(attempt.state)) record = { ...record, ...solanaTransferTransition(record, 'PENDING') };
      if (observation.verdict === 'INCONCLUSIVE') return save({ ...record, error: observation.reason });
      const reverted = observation.reason === `${X}_TRANSFER_FAILED`, reconciled = observation.verdict === 'RECONCILED';
      const state = reconciled ? 'CONFIRMED' : reverted ? 'REVERTED' : 'RECONCILIATION_REQUIRED';
      const next = { ...record, ...solanaTransferTransition(record, state, { reconciled }), observations: [...record.observations, observation],
        verdict: reconciled ? 'RECONCILED' as const : 'DIVERGENT' as const, error: reconciled ? null : observation.reason };
      return save(reconciled ? { ...next, evidence: buildSolanaTransferEvidence({ id: next.id, review: next.review, journal: next.journal, provenance: next.provenance,
        ownerInitiated: next.ownerInitiated, observation }) } : next);
    }); },
  };
}
export type SolanaTransferService = ReturnType<typeof createSolanaTransferService>;

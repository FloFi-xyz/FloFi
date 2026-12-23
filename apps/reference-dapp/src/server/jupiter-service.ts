// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { assertExecutionEnabled } from './execution-guard.ts';
import { isAbsolute } from 'node:path';
import { validateAuthoringWorkflow, createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { simulateJupiterSwap, simulateKoraJupiterSwap, assertJupiterReview, verifySignedJupiterTransaction, simulateOrcaDevnetSwap, assertOrcaDevnetReview, verifySignedOrcaDevnetTransaction,
  describeSolanaWalletChange, requireSolanaSwapRuntime, solanaAddress, type JupiterHttp, type SolanaWalletChange, type JupiterReview, type OrcaDevnetReview, type SignedSolanaTransaction,
  type SolanaRpc, type SolanaSwapReview } from '@defi-workflow-engine/reference-compiler';
import { JUPITER_SOLANA_MAINNET, ORCA_WHIRLPOOLS_DEVNET, type SolanaSwapRuntime } from '@defi-workflow-engine/action-registry';
import { createSolanaSwapRun, prepareSolanaSwapAttempt, recordSolanaSwapRelay, recordSolanaSwapSignature, solanaSwapTransition, solanaSwapObservationDecision, validateSolanaSwapRun,
  createFileExecutionStorage, logMissing, utf8, type ExecutionStorage, type SolanaSwapProvenance, type SolanaSwapRun } from '@defi-workflow-engine/reference-executor';
import { reconcileSolanaSwapAttempt, buildSolanaSwapEvidence, classifySolanaSwapEvidence, recoverKoraTransaction, type JupiterObservation,
  type SolanaSwapEvidenceClass } from '@defi-workflow-engine/reference-reconciler';
import { isUniversalQuoteSubject, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { solanaTransactionClaim } from './solana-transaction-claim.ts';
import { submissionCheckFailure } from './solana-submit-checks.ts';
import { assertKoraStillSelected, withKoraFallback, type KoraGas, type KoraRelayOutcome } from '../gas-abstraction/kora/runtime.ts';
import { SolanaPlatformFeeRefusal, decodeTokenAccount, readSolanaAccounts, SOLANA_SYSTEM_PROGRAM_ID, type SolanaPlatformFeeRequest } from '@defi-workflow-engine/reference-compiler';
import { legStillAuthorized, reviewedFeeLeg, type IntegratedFeePlan } from '../platform-fee/integrated-leg.ts';
import { provenSolanaDecision, rebroadcastSolanaTransaction, solanaHandoffWindowOpen } from './solana-landing.ts';

/** `change`: what the wallet altered in a refused transaction (public keys, counts and hashes only; never its bytes or signatures). */
export type JupiterWalletDiagnostic = { stage: 'CONNECT' | 'SIGN' | 'PREFLIGHT'; code: string; error: unknown; change?: SolanaWalletChange };
export type SolanaSwapWalletDiagnostic = JupiterWalletDiagnostic;
export type JupiterRecord = SolanaSwapRun & { observations: JupiterObservation[]; evidence: ReturnType<typeof buildSolanaSwapEvidence> | null; error: string | null;
  evidenceClass: SolanaSwapEvidenceClass; notSubmitted?: boolean; submissionError?: string; walletDiagnostic?: JupiterWalletDiagnostic;
  /** BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: why a feeable swap's Review carries no platform fee leg (then not charged, and its Review says so). */
  platformFeeNotCollected?: string };
export type SolanaSwapRecord = JupiterRecord;
export type JupiterBegin = { record: JupiterRecord; unsignedTransaction: string; walletChain: string };
const code = (cause: unknown, fallback: string) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : fallback;

/** A runtime's provider-specific steps; journal, transaction claims, signature handoff, recovery and reconciliation are shared. */
export type SolanaSwapAdapter = { runtime: SolanaSwapRuntime;
  /** `platformFee`: the integrated FloFi fee leg to deduct inside the transaction (only an adapter that composes one accepts it). */
  simulate(workflow: SemanticWorkflow, owner: string, rpc: SolanaRpc, now: number, platformFee?: SolanaPlatformFeeRequest): Promise<SolanaSwapReview>;
  /** Whether this adapter composes the integrated platform fee leg. */
  readonly collectsPlatformFee?: boolean;
  assertReview(review: SolanaSwapReview, workflow: SemanticWorkflow, owner: string, blockHeight: number, now: number): void;
  verifySigned(review: SolanaSwapReview, signed: unknown): SignedSolanaTransaction };
const reviewOf = <T extends SolanaSwapReview['format']>(review: SolanaSwapReview, format: T, prefix: string) =>
  review.format === format ? review as Extract<SolanaSwapReview, { format: T }> : (() => { throw new Error(prefix + '_AUTHORIZATION_INVALID'); })();
/**
 * ADR-0010 §4: with a Kora runtime (`FLOFI_KORA_TOKEN_GAS=enabled`), a swap the owner's SOL cannot pay for is built again with Pimlico's Kora fee
 * payer and the owner's token repayment; native stays the default and is built first, exactly as before.
 */
export const jupiterAdapter = (http: JupiterHttp, kora: KoraGas | null = null): SolanaSwapAdapter => ({ runtime: requireSolanaSwapRuntime(JUPITER_SOLANA_MAINNET.chain),
  // Both builders receive the same approved budget. The Kora repayment follows the platform leg.
  simulate: (workflow, owner, rpc, now, platformFee) => withKoraFallback(() => simulateJupiterSwap(workflow, owner, http, rpc, now, platformFee ? { platformFee } : {}),
    kora ? () => simulateKoraJupiterSwap(workflow, owner, http, rpc, kora.port, now, platformFee ? { platformFee } : {}) : null),
  collectsPlatformFee: true,
  assertReview: (review, workflow, owner, height, now) => assertJupiterReview(reviewOf(review, 'gryloo.jupiter-review.v1', 'JUPITER') as JupiterReview, workflow, owner, height, now),
  verifySigned: (review, signed) => verifySignedJupiterTransaction(reviewOf(review, 'gryloo.jupiter-review.v1', 'JUPITER') as JupiterReview, signed) });
export const orcaDevnetAdapter = (): SolanaSwapAdapter => ({ runtime: requireSolanaSwapRuntime(ORCA_WHIRLPOOLS_DEVNET.chain),
  simulate: (workflow, owner, rpc, now) => simulateOrcaDevnetSwap(workflow, owner, rpc, now),
  assertReview: (review, workflow, owner, height, now) => assertOrcaDevnetReview(reviewOf(review, 'gryloo.orca-devnet-review.v1', 'DEVNET_SWAP') as OrcaDevnetReview, workflow, owner, height, now),
  verifySigned: (review, signed) => verifySignedOrcaDevnetTransaction(reviewOf(review, 'gryloo.orca-devnet-review.v1', 'DEVNET_SWAP') as OrcaDevnetReview, signed) });

export function createJupiterService(input: { rpc: SolanaRpc; http: JupiterHttp; journalDir?: string; storage?: ExecutionStorage; provenance: 'PUBLIC_MAINNET' | 'MOCKED';
  executionEnabled: boolean; now?: () => number; kora?: KoraGas | null;
  /** BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the server's integrated platform fee plan (trusted configuration only). Absent: never composed. */
  feePlan?: ((workflow: SemanticWorkflow) => Promise<IntegratedFeePlan>) | null }) {
  return createSolanaSwapService({ ...input, adapter: jupiterAdapter(input.http, input.kora ?? null) });
}
/** Solana Devnet through Orca Whirlpools with valueless test tokens. Execution still requires Review, Execute and the owner's wallet signature. */
export function createSolanaDevnetService(input: { rpc: SolanaRpc; journalDir?: string; storage?: ExecutionStorage; provenance: 'PUBLIC_DEVNET' | 'MOCKED'; executionEnabled: boolean; now?: () => number }) {
  return createSolanaSwapService({ ...input, adapter: orcaDevnetAdapter() });
}

export function createSolanaSwapService(input: { adapter: SolanaSwapAdapter; rpc: SolanaRpc; journalDir?: string; storage?: ExecutionStorage; provenance: SolanaSwapProvenance;
  executionEnabled: boolean; now?: () => number; kora?: KoraGas | null; feePlan?: ((workflow: SemanticWorkflow) => Promise<IntegratedFeePlan>) | null }) {
  const { runtime } = input.adapter, X = runtime.codePrefix;
  if (input.provenance !== 'MOCKED' && input.provenance !== runtime.provenance) throw new Error(`${X}_PROVENANCE_INVALID`);
  // Local mode keeps the original journal directory; cloud mode supplies shared durable storage instead.
  if (!input.storage && (!input.journalDir || !isAbsolute(input.journalDir) || input.journalDir.includes('/.git/'))) throw new Error(`${X}_STORAGE_INVALID`);
  const storage = input.storage ?? createFileExecutionStorage(input.journalDir!, `${X}_BUSY`), { log, leases } = storage;
  const idPattern = new RegExp(`^${runtime.idPrefix}-[a-f0-9]{32}$`);
  const idCheck = (id: string) => { if (typeof id !== 'string' || !idPattern.test(id)) throw new Error(`${X}_ID_INVALID`); return id; };
  const now = input.now ?? Date.now;
  const path = (id: string) => idCheck(id) + '.jsonl';
  const validate = (bytes: Uint8Array) => {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!text.endsWith('\n') || bytes.length > 16_777_216) throw new Error(`${X}_STORE_CORRUPT`);
    let prior: JupiterRecord | null = null;
    for (const line of text.trimEnd().split('\n')) {
      const record = JSON.parse(line) as JupiterRecord;
      validateSolanaSwapRun(record);
      if (record.provenance !== input.provenance || record.evidenceClass !== classifySolanaSwapEvidence({ provenance: record.provenance, ownerInitiated: record.ownerInitiated, observation: record.observations.at(-1) ?? null }) ||
          record.notSubmitted && (record.attempt?.signature || record.attempt && record.attempt.state !== 'CANCELLED')) throw new Error(`${X}_STORE_CORRUPT`);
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
  const load = async (id: string): Promise<JupiterRecord> => {
    const bytes = await log.read(path(id)); if (!bytes) throw logMissing(path(id)); validate(bytes);
    return JSON.parse(utf8(bytes).trimEnd().split('\n').at(-1)!) as JupiterRecord;
  };
  const save = async (record: JupiterRecord) => {
    const next = { ...record, evidenceClass: classifySolanaSwapEvidence({ provenance: record.provenance, ownerInitiated: record.ownerInitiated, observation: record.observations.at(-1) ?? null }) };
    const prior = utf8(await log.read(path(record.id)));
    await log.extend(path(record.id), new TextEncoder().encode(prior + JSON.stringify(next) + '\n'), validate);
    return next;
  };
  // Cross-process exclusive section: the original PID lock directory locally, a fenced lease in shared storage.
  const locked = <T,>(key: string, action: () => Promise<T>): Promise<T> => leases.hold(key, action);
  const blockHeight = async (commitment: 'confirmed' | 'finalized') => {
    const height = await input.rpc('getBlockHeight', [{ commitment }]);
    if (!Number.isSafeInteger(height)) throw new Error('SOLANA_RPC_INVALID');
    return height as number;
  };
  /**
   * HOTFIX-WORKFLOW-CONCURRENCY-001: transaction identity, never owner identity. Each reviewed message (blockhash + instructions)
   * is handed to a wallet for exactly one run, and each owner signature belongs to exactly one run, durably and across processes.
   * Any number of the owner's runs may be pending at once; two identical swaps are two runs with two different messages. The same
   * message twice would be the same Solana transaction (Ed25519 is deterministic) and could land only once, so it needs a fresh
   * Simulate instead of being tracked by two runs.
   */
  // A message whose holder was cancelled before any signature existed was never broadcast by FloFi; a new run may take it over.
  const neverSigned = async (holder: string) => { const prior = await load(holder); return prior.attempt?.state === 'CANCELLED' && !prior.attempt.signature; };
  const claimTransaction = (kind: 'message' | 'signature', value: string, id: string) => solanaTransactionClaim(storage, `${value.replace(/^0x/, '')}.${runtime.idPrefix}-${kind}`, id,
    kind === 'message' ? `${X}_DUPLICATE_TRANSACTION_SIMULATE_AGAIN` : `${X}_DUPLICATE_SIGNATURE_NOT_SUBMITTED`, kind === 'message' ? neverSigned : undefined);
  return {
    load,
    executionEnabled: input.executionEnabled,
    async simulate(workflowInput: unknown, owner: string): Promise<JupiterRecord> {
      if (isUniversalQuoteSubject(owner)) throw new Error(`${X}_OWNER_INVALID`);
      const workflow = validateAuthoringWorkflow(workflowInput, createBaseSepoliaReviewContext());
      const signer = solanaAddress(owner), at = now();
      // The integrated platform fee (deducted from the gross amount in the same transaction): the server's plan only. A leg the treasury side or
      // the transaction size cannot take exactly leaves the swap available without collection, and says so.
      const plan = input.feePlan && input.adapter.collectsPlatformFee ? await input.feePlan(workflow) : null;
      let notCollected: string | null = plan?.kind === 'NOT_COLLECTED' ? plan.code : null;
      const request = plan?.kind === 'COLLECT' && plan.namespace === 'solana' && plan.treatment === 'DEDUCTED'
        ? { treasury: plan.treasury, amount: plan.line.fee, policyId: plan.policyId } : null;
      if (plan?.kind === 'COLLECT' && !request) notCollected = 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE';
      let review: SolanaSwapReview | null = null;
      if (request) {
        try { review = await input.adapter.simulate(workflow, signer, input.rpc, at, request); }
        catch (cause) { if (!(cause instanceof SolanaPlatformFeeRefusal)) throw cause; notCollected = cause.code; }
      }
      review ??= await input.adapter.simulate(workflow, signer, input.rpc, at);
      if (request && !reviewedFeeLeg({ review }) && notCollected === null) notCollected = 'PLATFORM_FEE_GAS_MODE_UNSUPPORTED';
      const id = `${runtime.idPrefix}-` + randomBytes(16).toString('hex');
      return save({ ...createSolanaSwapRun(id, review, input.provenance), observations: [], evidence: null, error: null, evidenceClass: 'PUBLIC_READ_ONLY',
        ...notCollected ? { platformFeeNotCollected: notCollected } : {} });
    },
    async review(id: string, commitment: string, workflow: SemanticWorkflow): Promise<JupiterRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      if (isUniversalQuoteSubject(record.review.owner)) throw new Error(`${X}_OWNER_INVALID`);
      if (record.attempt || record.review.commitment !== commitment) throw new Error(`${X}_AUTHORIZATION_REPLACED`);
      input.adapter.assertReview(record.review, workflow, record.review.owner, await blockHeight('confirmed'), now());
      return save({ ...record, authorization: commitment, error: null });
    }); },
    async invalidate(id: string): Promise<JupiterRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: an edit after the run ended concerns the workflow's next Review, never this execution's outcome.
      // The authorization is always withdrawn; the review-required code is recorded only while the run is still pending.
      return record.authorization ? save({ ...record, authorization: null, ...record.verdict === 'PENDING' ? { error: `${X}_SEMANTIC_EDIT_REQUIRES_REVIEW` } : {} }) : record;
    }); },
    async begin(id: string, owner: string, workflow: SemanticWorkflow): Promise<JupiterBegin> { return locked(idCheck(id), async () => {
      if (!input.executionEnabled) throw new Error(runtime.realFunds ? `${X}_MAINNET_EXECUTION_NOT_ENABLED` : `${X}_EXECUTION_NOT_ENABLED`);
      const record = await load(id);
      if (record.authorization !== record.review.commitment) throw new Error(`${X}_REVIEW_REQUIRED`);
      if (isUniversalQuoteSubject(owner) || isUniversalQuoteSubject(record.review.owner)) throw new Error(`${X}_OWNER_INVALID`);
      if (record.attempt) throw new Error(`${X}_EXISTING_ATTEMPT_OBSERVE_ONLY`);
      const height = await blockHeight('confirmed');
      input.adapter.assertReview(record.review, workflow, solanaAddress(owner), height, now());
      // BUILD-FLOFI-RELIABILITY-FIX-001 (P02): a blockhash too close to expiry is never handed to the wallet (it would expire unexecuted).
      if (!solanaHandoffWindowOpen(height, record.review.lastValidBlockHeight)) throw new Error(`${X}_QUOTE_STALE`);
      // The reviewed platform fee leg is still exactly what the server would compose now (kill switch, treasury, policy, amount); otherwise a fresh
      // Simulate is required. Nothing is signed with a stale leg.
      const leg = reviewedFeeLeg(record);
      if (leg) {
        const plan = input.feePlan ? await input.feePlan(record.review.workflow) : null;
        if (!plan || !legStillAuthorized(leg, plan)) throw new Error('PLATFORM_FEE_CHANGED_SIMULATE_AGAIN');
      }
      // ADR-0010: a Kora Review is handed to the wallet only while Kora is configured, the policy would still pick it and the fee is covered.
      const gas = record.review.gas;
      if (gas) {
        if (!input.kora) throw new Error('KORA_NOT_ENABLED');
        await assertKoraStillSelected(input.rpc, record.review.owner, gas, record.review.input.mint === gas.token.mint
          ? { account: record.review.inspection.ownerInputAccount, amount: BigInt(record.review.amount) } : null);
        // BUILD-FLOFI-PRODUCT-EVOLUTION-001 (P03 review): as the Kora transfer does, the treasury account the reviewed leg credits must still exist
        // before Kora's fee payer fronts the network fee; a closed one would fail the whole transaction on chain at the payer's cost.
        const fee = record.review.format === 'gryloo.jupiter-review.v1' ? record.review.platformFee : undefined;
        if (fee) {
          const account = (await readSolanaAccounts(input.rpc, [fee.treasuryAccount ?? fee.treasury])).accounts[0] ?? null;
          const intact = fee.asset.program === 'native' ? account !== null && account.owner === SOLANA_SYSTEM_PROGRAM_ID && account.data.length === 0
            : account !== null && account.owner === fee.tokenProgramId && account.data.length >= 165 && (() => {
              const decoded = decodeTokenAccount(account.data);
              return decoded.owner === fee.treasury && decoded.mint === fee.asset.mint;
            })();
          if (!intact) throw new Error('PLATFORM_FEE_CHANGED_SIMULATE_AGAIN');
        }
      }
      // The window again, after the checks above spent their reads: what the wallet gets is measured last (BUILD-FLOFI-RELIABILITY-FIX-001).
      const handoff = await blockHeight('confirmed');
      if (!solanaHandoffWindowOpen(handoff, record.review.lastValidBlockHeight)) throw new Error(`${X}_QUOTE_STALE`);
      await claimTransaction('message', record.review.messageHash, id);
      const prepared = await save({ ...record, ...prepareSolanaSwapAttempt(record, handoff), error: null }); // Durable BEFORE the wallet is asked to sign.
      return { record: prepared, unsignedTransaction: record.review.unsignedTransaction, walletChain: runtime.walletChain };
    }); },
    /** The wallet never returned signed bytes: no transaction can exist. */
    async walletFailure(id: string, diagnostic: JupiterWalletDiagnostic): Promise<JupiterRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      if (JSON.stringify(diagnostic).length > 16_384 || !new RegExp(`^${X}_[A-Z0-9_]{2,70}$`).test(diagnostic.code)) throw new Error(`${X}_DIAGNOSTIC_INVALID`);
      if (record.attempt && record.attempt.state !== 'PREPARED') throw new Error(`${X}_DIAGNOSTIC_NOT_PRE_SUBMISSION`);
      const cancelled = record.attempt ? solanaSwapTransition(record, 'CANCELLED') : record;
      return save({ ...record, ...cancelled, authorization: null, notSubmitted: Boolean(record.attempt), walletDiagnostic: diagnostic, error: diagnostic.code, submissionError: diagnostic.code });
    }); },
    /**
     * Verify the reviewed bytes (or a verified wallet guard) and the owner signature, persist both, then broadcast once. Observation may re-send
     * those exact bytes of an accepted (PENDING) attempt while the blockhash is valid and execution is enabled (`solana-landing.ts`); never new bytes.
     */
    async submit(id: string, signedTransaction: string): Promise<JupiterRecord> { return locked(idCheck(id), async () => {
      assertExecutionEnabled();
      const record = await load(id);
      if (isUniversalQuoteSubject(record.review.owner)) throw new Error(`${X}_OWNER_INVALID`);
      if (record.attempt?.state !== 'PREPARED' || record.authorization !== record.review.commitment) throw new Error(`${X}_WALLET_HANDOFF_NOT_AUTHORIZED`);
      let signed: SignedSolanaTransaction;
      try {
        // The reviewed bytes, or the reviewed bytes plus only verified Lighthouse assertions the wallet appended (HOTFIX-PHANTOM-LIGHTHOUSE-001).
        signed = input.adapter.verifySigned(record.review, signedTransaction);
      } catch (cause) {
        const failure = code(cause, `${X}_TRANSACTION_CHANGED`);
        // Gryloo never broadcasts unverified, mis-signed or stale bytes; the reviewed blockhash bounds any copy's validity.
        // The refusal keeps a description of what the wallet changed, so the owner sees the real reason; the bytes are not kept.
        let change: SolanaWalletChange | undefined;
        if (failure === `${X}_TRANSACTION_CHANGED`) try { change = describeSolanaWalletChange(record.review.message, signedTransaction, record.review.lookupTables); } catch { change = undefined; }
        return save({ ...record, ...solanaSwapTransition(record, 'CANCELLED'), authorization: null, notSubmitted: true, error: failure, submissionError: failure,
          walletDiagnostic: { stage: 'SIGN', code: failure, error: { message: failure }, ...change ? { change } : {} } });
      }
      try {
        // Build 003: FloFi's own last checks of verified bytes (solana-submit-checks.ts): a failure here is never reported as a wallet change.
        if (now() >= Date.parse(record.review.expiresAt) || await blockHeight('confirmed') >= record.review.lastValidBlockHeight) throw new Error(`${X}_QUOTE_STALE`);
        await claimTransaction('signature', signed.signature, id);
      } catch (cause) {
        // Never broadcast a stale quote, a signature another execution owns, or bytes FloFi could not finish checking.
        const failure = submissionCheckFailure(cause, X, [`${X}_QUOTE_STALE`, `${X}_DUPLICATE_SIGNATURE_NOT_SUBMITTED`]);
        return save({ ...record, ...solanaSwapTransition(record, 'CANCELLED'), authorization: null, notSubmitted: true, error: failure.code, submissionError: failure.code,
          walletDiagnostic: { stage: 'SIGN', code: failure.code, error: { message: failure.code, cause: failure.cause } } });
      }
      // Durable BEFORE any broadcast: the signature and bytes (Kora: the owner's signature and the owner-signed bytes, the transaction id unknown yet).
      let submitting = await save({ ...record, ...recordSolanaSwapSignature(record, signed), error: null });
      let broadcast = signed;
      const gas = submitting.review.gas;
      if (gas) {
        // ADR-0010 K1: Kora is called only with the verified owner-signed bytes carrying the reviewed payment; its answer is verified and recorded.
        let outcome: KoraRelayOutcome;
        try {
          assertExecutionEnabled();
          outcome = input.kora ? await input.kora.relay({ review: { message: submitting.review.message, owner: submitting.review.owner, gas, lookupTables: submitting.review.lookupTables },
            ownerSigned: signed.transaction, prefix: X }) : { kind: 'REFUSED', code: 'KORA_NOT_ENABLED' };
        } catch (cause) { outcome = { kind: 'REFUSED', code: code(cause, 'KORA_TRANSACTION_REFUSED') }; }
        if (outcome.kind === 'REFUSED') {
          // Kora refused before signing (or FloFi never called it): the fee payer's slot is empty, so these bytes can never land. A new Review
          // (a fresh quote, a new signature) is the only way on; nothing is ever re-created from these bytes.
          const unknown = solanaSwapTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN');
          return save({ ...submitting, ...solanaSwapTransition(unknown, 'NOT_FOUND'), verdict: 'NOT_EXECUTED', authorization: null, error: outcome.code, submissionError: outcome.code });
        }
        if (outcome.kind === 'UNKNOWN') return save({ ...submitting, ...solanaSwapTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN'),
          error: `${X}_SUBMISSION_UNKNOWN_OBSERVE_EXISTING`, submissionError: outcome.code });
        submitting = await save({ ...submitting, ...recordSolanaSwapRelay(submitting, outcome) });
        broadcast = { ...signed, signature: outcome.signature, transaction: outcome.transaction };
      }
      try {
        assertExecutionEnabled();
        // FloFi broadcasts the exact bytes itself (Kora: the same fully signed bytes Kora returned and also sends): one transaction, at most once.
        const result = await input.rpc('sendTransaction', [broadcast.transaction, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 10 }]);
        if (result !== broadcast.signature) throw new Error(`${X}_SUBMISSION_RESULT_MISMATCH`);
        return save({ ...submitting, ...solanaSwapTransition(submitting, 'PENDING') });
      } catch (cause) {
        // The signature is already durable. Observation by signature resolves this; there is never a second swap.
        return save({ ...submitting, ...solanaSwapTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN'), error: `${X}_SUBMISSION_UNKNOWN_OBSERVE_EXISTING`,
          submissionError: code(cause, `${X}_RPC_SUBMISSION_FAILED`) });
      }
    }); },
    async observe(id: string): Promise<JupiterRecord> { return locked(idCheck(id), async () => {
      let record = await load(id);
      const attempt = record.attempt;
      if (!attempt || record.verdict !== 'PENDING') return record;
      if (attempt.state === 'PREPARED') {
        const diagnostic: JupiterWalletDiagnostic = { stage: 'SIGN', code: `${X}_WALLET_NOT_SUBMITTED`, error: { message: 'No signed transaction was returned before recovery.' } };
        return save({ ...record, ...solanaSwapTransition(record, 'CANCELLED'), authorization: null, notSubmitted: true, walletDiagnostic: diagnostic, error: diagnostic.code });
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
            let next: SolanaSwapRun = record;
            if (attempt.state === 'SUBMITTING') next = solanaSwapTransition(next, 'SUBMISSION_RESULT_UNKNOWN');
            return save({ ...record, ...solanaSwapTransition(next, 'NOT_FOUND'), verdict: 'NOT_EXECUTED', authorization: null, error: `${X}_TRANSACTION_EXPIRED_NOT_EXECUTED` });
          }
          return save({ ...record, error: `${X}_TRANSACTION_NOT_OBSERVED` });
        }
        record = await save({ ...record, ...recordSolanaSwapRelay(record, recovered) });
      }
      const current = record.attempt!;
      const observation = await reconcileSolanaSwapAttempt(record.review, current, input.rpc);
      const decision = await provenSolanaDecision(input.rpc, solanaSwapObservationDecision(observation.found, finalizedHeight, record.review.lastValidBlockHeight),
        { signature: current.signature, sinceSlot: record.review.simulationResult.slot, lastValidBlockHeight: record.review.lastValidBlockHeight });
      if (decision === 'WAIT') {
        // BUILD-FLOFI-RELIABILITY-FIX-001 (P02): not seen yet and still valid: the exact recorded bytes go out again (same signature, at most once).
        if (!observation.found && input.executionEnabled) await rebroadcastSolanaTransaction(input.rpc, { state: current.state, signature: current.signature,
          transaction: record.review.gas ? current.kora?.signedTransaction : current.transaction, lastValidBlockHeight: record.review.lastValidBlockHeight });
        return save({ ...record, error: observation.reason === 'TRANSACTION_NOT_OBSERVED' ? `${X}_TRANSACTION_NOT_OBSERVED` : observation.reason });
      }
      if (decision === 'EXPIRED') {
        let next: SolanaSwapRun = record;
        if (attempt.state === 'SUBMITTING') next = solanaSwapTransition(next, 'SUBMISSION_RESULT_UNKNOWN');
        next = solanaSwapTransition(next, next.attempt!.state === 'PENDING' ? 'EXPIRED' : 'NOT_FOUND');
        return save({ ...record, ...next, verdict: 'NOT_EXECUTED', authorization: null, error: `${X}_TRANSACTION_EXPIRED_NOT_EXECUTED` });
      }
      if (['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN'].includes(attempt.state)) record = { ...record, ...solanaSwapTransition(record, 'PENDING') };
      if (observation.verdict === 'INCONCLUSIVE') return save({ ...record, error: observation.reason });
      const reverted = observation.reason === `${X}_SWAP_FAILED`, reconciled = observation.verdict === 'RECONCILED';
      const state = reconciled ? 'CONFIRMED' : reverted ? 'REVERTED' : 'RECONCILIATION_REQUIRED';
      const next = { ...record, ...solanaSwapTransition(record, state, { reconciled }), observations: [...record.observations, observation],
        verdict: reconciled ? 'RECONCILED' as const : 'DIVERGENT' as const, error: reconciled ? null : observation.reason };
      return save(reconciled ? { ...next, evidence: buildSolanaSwapEvidence({ id: next.id, review: next.review, journal: next.journal, provenance: next.provenance,
        ownerInitiated: next.ownerInitiated, observation }) } : next);
    }); },
  };
}
export type JupiterService = ReturnType<typeof createSolanaSwapService>;
export type SolanaSwapService = JupiterService;

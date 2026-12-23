// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001 coordinator for one owner-signed Jupiter Perps operation on Solana mainnet-beta: open a market Long or
 * Short with USDC, or close one position in full. It never holds a key and never signs:
 *   simulate (read-only: the protocol's own quote and transaction, inspected and simulated) → Review (owner acceptance of exactly these terms and
 *   bounds) → begin (the transaction built again, inspected and simulated again, refused beyond the accepted bounds; durable PREPARED before the
 *   wallet is asked) → submit (the exact prepared message, a valid owner signature, inside the signing window; signature and bytes durable, then
 *   ONE call to Jupiter's documented execute endpoint, where its keeper co-signs and broadcasts) → observe (NOT_EXECUTED only on the reconciler's
 *   absence proof past the prepared block height; else independent reconciliation of the finalized transaction and of the protocol's own position
 *   account read after it) → Evidence Bundle.
 * A refused or failed wallet request records that nothing was sent. An unknown submission is only ever observed by the owner's signature: never
 * resent, never through the RPC or any other route. Owner execution is a separate explicit deployment opt-in; positions, Simulate and Review stay
 * read-only without it.
 *
 * Platform fee: none. `perp.*` actions are NOT_APPLICABLE in the workflow fee policy (no FloFi fee on collateral or leveraged notional, no
 * builder code); the protocol's own fees are in the Review and are paid inside the protocol's transaction.
 */
import { randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { JUPITER_PERPS_MAINNET as P } from '@defi-workflow-engine/action-registry';
import { createBaseSepoliaReviewContext, validateAuthoringWorkflow } from '@defi-workflow-engine/reference-linter';
import { assertJupiterPerpsReview, executeJupiterPerpsTransaction, prepareJupiterPerpsTransaction, readJupiterPerpsPositions, simulateJupiterPerps, solanaAddress,
  verifySignedJupiterPerps, verifySolanaCluster, type JupiterPerpsHttp, type JupiterPerpsPositions, type JupiterPerpsReview, type SignedJupiterPerpsTransaction,
  type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { createFileExecutionStorage, createJupiterPerpsRun, jupiterPerpsTransition, logMissing, prepareJupiterPerpsAttempt, recordJupiterPerpsSignature, utf8,
  validateJupiterPerpsRun, type ExecutionStorage, type JupiterPerpsProvenance, type JupiterPerpsRun } from '@defi-workflow-engine/reference-executor';
import { buildJupiterPerpsEvidence, classifyJupiterPerpsEvidence, jupiterPerpsAbsenceDecision, reconcileJupiterPerpsAttempt, type JupiterPerpsEvidenceClass,
  type JupiterPerpsObservation } from '@defi-workflow-engine/reference-reconciler';
import { isJupiterPerpsNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { assertExecutionEnabled } from './execution-guard.ts';
import { provenSolanaDecision } from './solana-landing.ts';
import { solanaTransactionClaim } from './solana-transaction-claim.ts';
import { submissionCheckFailure } from './solana-submit-checks.ts';

export { JUPITER_PERPS_DEPLOYMENT, jupiterPerpsExecutionEnabled, jupiterPerpsMode, jupiterPerpsTransport } from './jupiter-perps-deployment.ts';

// ---------------------------------------------------------------------------------------------------------------- records
export type JupiterPerpsWalletDiagnostic = { stage: 'CONNECT' | 'SIGN' | 'PREFLIGHT'; code: string; error: unknown };
export type JupiterPerpsAmountFact = { readonly asset: string; readonly amount: string };
export type JupiterPerpsRecord = JupiterPerpsRun & { error: string | null; evidenceClass: JupiterPerpsEvidenceClass; notSubmitted?: boolean; submissionError?: string;
  walletDiagnostic?: JupiterPerpsWalletDiagnostic;
  /** Reconciled runs only: the USDC the owner actually paid (open) or received (close), raw units. */
  spentAmounts?: readonly JupiterPerpsAmountFact[]; receivedAmounts?: readonly JupiterPerpsAmountFact[] };
/** `signBy`: after this instant a returned signature is refused and never sent (the transaction's blockhash is short-lived). */
export type JupiterPerpsBegin = { record: JupiterPerpsRecord; unsignedTransaction: string; walletChain: string; signBy: string };
export type JupiterPerpsPositionsRead = JupiterPerpsPositions & { readonly provenance: 'PUBLIC_READ_ONLY' | 'MOCKED' };
const X = P.codePrefix;
const code = (cause: unknown, fallback: string) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : fallback;
const UNITS = /^(0|[1-9][0-9]{0,77})$/;
const ID = new RegExp(`^${P.idPrefix}-[a-f0-9]{32}$`);
function amountFacts(review: JupiterPerpsReview, observation: Pick<JupiterPerpsObservation, 'usdcMoved'>) {
  const moved = observation.usdcMoved !== null && UNITS.test(observation.usdcMoved) && observation.usdcMoved !== '0'
    ? [{ asset: `${review.chain}/token:${P.collateral.mint}`, amount: observation.usdcMoved }] : [];
  return review.operation === 'open' ? { spentAmounts: moved, receivedAmounts: [] } : { spentAmounts: [], receivedAmounts: moved };
}
/** Past this journal size a stuck run's error-only changes are no longer appended, so the transitions and verdict still to come always fit. */
const OBSERVE_DIAGNOSTIC_LIMIT = 8_388_608;
const SHARED_READ_LIMIT = 200;
/** The server-side deadline of one read-only `positions` read. */
export const JUPITER_PERPS_READ_DEADLINE_MS = 8_000;

/**
 * `provenance`: `PUBLIC_MAINNET` for the deployed service. `MOCKED` exists only for automated tests that replace `rpc` and `http` in process;
 * no deployment configuration selects it and its runs can never be executed evidence.
 */
export function createJupiterPerpsService(input: { rpc: SolanaRpc; http: JupiterPerpsHttp; journalDir?: string; storage?: ExecutionStorage;
  provenance: JupiterPerpsProvenance; executionEnabled: boolean; now?: () => number; readDeadlineMs?: number }) {
  if (input.provenance !== 'MOCKED' && input.provenance !== P.provenance) throw new Error(`${X}_PROVENANCE_INVALID`);
  // Local mode keeps a journal directory; cloud mode supplies shared durable storage instead.
  if (!input.storage && (!input.journalDir || !isAbsolute(input.journalDir) || input.journalDir.includes('/.git/'))) throw new Error(`${X}_STORAGE_INVALID`);
  const storage = input.storage ?? createFileExecutionStorage(input.journalDir!, `${X}_BUSY`), { log, leases } = storage;
  const idCheck = (id: string) => { if (typeof id !== 'string' || !ID.test(id)) throw new Error(`${X}_ID_INVALID`); return id; };
  const now = input.now ?? Date.now, { rpc, http } = input;
  // Only a genesis hash that differs is another cluster; an RPC that could not answer is unavailability (still fail closed: nothing is sent).
  const assertCluster = () => verifySolanaCluster(rpc, P.genesisHash).catch((cause: unknown) => {
    throw new Error(cause instanceof Error && cause.message === 'SOLANA_WRONG_CLUSTER' ? `${X}_WRONG_CLUSTER` : `${X}_RPC_UNAVAILABLE`, { cause });
  });
  const path = (id: string) => idCheck(id) + '.jsonl';
  const classify = (record: Pick<JupiterPerpsRecord, 'provenance' | 'ownerInitiated' | 'observations'>) =>
    classifyJupiterPerpsEvidence({ provenance: record.provenance, ownerInitiated: record.ownerInitiated, observation: record.observations.at(-1) ?? null });
  const factsHold = (record: JupiterPerpsRecord) => {
    const stated = record.spentAmounts !== undefined || record.receivedAmounts !== undefined, last = record.observations.at(-1) as JupiterPerpsObservation | undefined;
    if (record.verdict !== 'RECONCILED' || !last) return !stated;
    const expected = amountFacts(record.review, last);
    return JSON.stringify(record.spentAmounts) === JSON.stringify(expected.spentAmounts) && JSON.stringify(record.receivedAmounts) === JSON.stringify(expected.receivedAmounts);
  };
  /** Append-only history: every line is a valid run that never rewrites what an earlier line established. */
  const validate = (bytes: Uint8Array) => {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!text.endsWith('\n') || bytes.length > 16_777_216) throw new Error(`${X}_STORE_CORRUPT`);
      let prior: JupiterPerpsRecord | null = null;
      for (const line of text.trimEnd().split('\n')) {
        const record = JSON.parse(line) as JupiterPerpsRecord;
        validateJupiterPerpsRun(record);
        if (record.provenance !== input.provenance || record.review.chain !== P.chain || !ID.test(record.id) || record.evidenceClass !== classify(record) ||
            record.notSubmitted && (record.attempt?.signature || record.attempt && record.attempt.state !== 'CANCELLED') || !factsHold(record)) throw new Error(`${X}_STORE_CORRUPT`);
        if (prior) {
          const prefix = (a: readonly unknown[], b: readonly unknown[]) => b.length >= a.length && JSON.stringify(b.slice(0, a.length)) === JSON.stringify(a);
          if (record.id !== prior.id || record.review.commitment !== prior.review.commitment || !prefix(prior.journal.entries, record.journal.entries) ||
              !prefix(prior.observations, record.observations) || prior.attempt && !record.attempt || prior.verdict !== 'PENDING' && record.verdict !== prior.verdict ||
              prior.attempt && JSON.stringify(prior.attempt.prepared) !== JSON.stringify(record.attempt?.prepared) ||
              prior.attempt?.signature && prior.attempt.signature !== record.attempt?.signature || prior.attempt?.transaction && prior.attempt.transaction !== record.attempt?.transaction ||
              prior.evidence && JSON.stringify(prior.evidence) !== JSON.stringify(record.evidence)) throw new Error(`${X}_STORE_CORRUPT`);
        }
        prior = record;
      }
    } catch (cause) { throw new Error(`${X}_STORE_CORRUPT`, { cause }); }
  };
  const load = async (id: string): Promise<JupiterPerpsRecord> => {
    const bytes = await log.read(path(id)); if (!bytes) throw logMissing(path(id)); validate(bytes);
    return JSON.parse(utf8(bytes).trimEnd().split('\n').at(-1)!) as JupiterPerpsRecord;
  };
  const save = async (record: JupiterPerpsRecord) => {
    const next = { ...record, evidenceClass: classify(record) };
    const prior = utf8(await log.read(path(record.id)));
    await log.extend(path(record.id), new TextEncoder().encode(prior + JSON.stringify(next) + '\n'), validate);
    return next;
  };
  /** An observation that established nothing new appends nothing; a change of the diagnostic alone only while the journal is below its soft limit. */
  const settle = async (stored: JupiterPerpsRecord, record: JupiterPerpsRecord) => {
    const next = { ...record, evidenceClass: classify(record) }, before = JSON.stringify(stored);
    if (JSON.stringify(next) === before) return stored;
    if (JSON.stringify({ ...next, error: stored.error }) === before && ((await log.read(path(stored.id)))?.length ?? 0) > OBSERVE_DIAGNOSTIC_LIMIT) return stored;
    return save(record);
  };
  // Cross-process exclusive section: a PID lock directory locally, a fenced lease in shared storage.
  const locked = <T,>(key: string, action: () => Promise<T>): Promise<T> => leases.hold(key, action);
  /**
   * Transaction identity, never owner identity: each prepared message is handed to a wallet for exactly one run and each owner signature belongs
   * to exactly one run. A message whose holder was cancelled before any signature existed was never sent; a new run may take it over.
   */
  const neverSigned = async (holder: string) => { const prior = await load(holder); return prior.attempt?.state === 'CANCELLED' && !prior.attempt.signature; };
  const claimTransaction = (kind: 'message' | 'signature', value: string, id: string) => solanaTransactionClaim(storage, `${value.replace(/^0x/, '')}.${P.idPrefix}-${kind}`, id,
    kind === 'message' ? `${X}_DUPLICATE_TRANSACTION_SIMULATE_AGAIN` : `${X}_DUPLICATE_SIGNATURE_NOT_SUBMITTED`, kind === 'message' ? neverSigned : undefined);
  const readProvenance = input.provenance === 'MOCKED' ? 'MOCKED' as const : 'PUBLIC_READ_ONLY' as const;
  const readDeadlineMs = input.readDeadlineMs ?? JUPITER_PERPS_READ_DEADLINE_MS;
  const deadlined = <T,>(read: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`${X}_READ_TIMEOUT`)), readDeadlineMs); });
    return Promise.race([read, deadline]).finally(() => clearTimeout(timer));
  };
  // Concurrent identical reads share one API read (nothing is kept after it settles).
  const inflight = new Map<string, Promise<unknown>>();
  const shared = <T,>(key: string, read: () => Promise<T>): Promise<T> => {
    const existing = inflight.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const promise = read();
    if (inflight.size >= SHARED_READ_LIMIT) return promise;
    inflight.set(key, promise);
    const done = () => { if (inflight.get(key) === promise) inflight.delete(key); };
    promise.then(done, done);
    return promise;
  };
  // The read-only surfaces can never reach the execute endpoint, whichever transport they were given.
  const readHttp: JupiterPerpsHttp = request => request.path === P.endpoints.execute ? Promise.reject(new Error(`${X}_API_PATH_DENIED`)) : http(request);
  return {
    load,
    executionEnabled: input.executionEnabled,
    /** Read-only: the owner's open Jupiter Perps positions as the protocol reports them now (every row verified to be the owner's own account). */
    async positions(ownerInput: string): Promise<JupiterPerpsPositionsRead> {
      const owner = solanaAddress(ownerInput);
      return shared(`positions\0${owner}`, () => deadlined(readJupiterPerpsPositions(readHttp, owner, new Date(now()).toISOString())
        .then(read => ({ ...read, provenance: readProvenance }))));
    },
    /** Read-only: the protocol's quote and transaction, inspected and simulated. Nothing is signed or sent. */
    async simulate(workflowInput: unknown, owner: string): Promise<JupiterPerpsRecord> {
      const workflow = validateAuthoringWorkflow(workflowInput, createBaseSepoliaReviewContext());
      // One Perps step is the whole workflow: it is never composed with other steps.
      if (workflow.nodes.length !== 1 || !isJupiterPerpsNode(workflow.nodes[0]!)) throw new Error(`${X}_WORKFLOW_UNSUPPORTED`);
      if (workflow.nodes[0]!.chainId !== P.chain) throw new Error(`${X}_NETWORK_UNSUPPORTED`);
      const at = now(), review = await simulateJupiterPerps({ workflow, owner, rpc, http: readHttp, now: at });
      const run = createJupiterPerpsRun(review, input.provenance, at, `${P.idPrefix}-` + randomBytes(16).toString('hex'));
      return save({ ...run, error: null, evidenceClass: classify(run) });
    },
    async review(id: string, commitment: string, workflow: SemanticWorkflow): Promise<JupiterPerpsRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      if (record.attempt || record.verdict !== 'PENDING' || record.review.commitment !== commitment) throw new Error(`${X}_AUTHORIZATION_REPLACED`);
      assertJupiterPerpsReview(record.review, workflow, record.review.owner, now());
      return save({ ...record, authorization: commitment, error: null });
    }); },
    /** A semantic edit after Review withdraws the authorization, but only while nothing can have been sent. */
    async invalidate(id: string): Promise<JupiterPerpsRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      const open = record.verdict === 'PENDING' && (!record.attempt || record.attempt.state === 'PREPARED');
      return record.authorization && open ? save({ ...record, authorization: null, error: `${X}_SEMANTIC_EDIT_REQUIRES_REVIEW` }) : record;
    }); },
    /**
     * The owner accepted the Review: build the transaction again, inspect and simulate it again, and refuse anything beyond the accepted bounds.
     * A refusal here leaves the run without an attempt (nothing was shown to the wallet); the owner simulates again.
     */
    async begin(id: string, owner: string, workflow: SemanticWorkflow): Promise<JupiterPerpsBegin> { return locked(idCheck(id), async () => {
      if (!input.executionEnabled) throw new Error(`${X}_MAINNET_EXECUTION_NOT_ENABLED`);
      assertExecutionEnabled();
      const record = await load(id);
      if (record.authorization !== record.review.commitment) throw new Error(`${X}_REVIEW_REQUIRED`);
      if (record.attempt) throw new Error(`${X}_EXISTING_ATTEMPT_OBSERVE_ONLY`);
      await assertCluster();
      assertJupiterPerpsReview(record.review, workflow, solanaAddress(owner), now());
      const prepared = await prepareJupiterPerpsTransaction({ review: record.review, rpc, http: readHttp, now: now() });
      await claimTransaction('message', prepared.messageHash, id);
      // Durable BEFORE the wallet is asked to sign.
      const saved = await save({ ...record, ...prepareJupiterPerpsAttempt(record, prepared, now()), error: null });
      return { record: saved, unsignedTransaction: prepared.transaction, walletChain: P.walletChain, signBy: prepared.signBy };
    }); },
    /** The wallet never returned signed bytes: no transaction can exist. */
    async walletFailure(id: string, diagnostic: JupiterPerpsWalletDiagnostic): Promise<JupiterPerpsRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      if (JSON.stringify(diagnostic).length > 16_384 || typeof diagnostic?.code !== 'string' || !new RegExp(`^${X}_[A-Z0-9_]{2,70}$`).test(diagnostic.code))
        throw new Error(`${X}_DIAGNOSTIC_INVALID`);
      if (record.attempt && record.attempt.state !== 'PREPARED') throw new Error(`${X}_DIAGNOSTIC_NOT_PRE_SUBMISSION`);
      const cancelled = record.attempt ? jupiterPerpsTransition(record, 'CANCELLED', {}, now()) : record;
      return save({ ...record, ...cancelled, authorization: null, notSubmitted: Boolean(record.attempt), walletDiagnostic: diagnostic, error: diagnostic.code,
        submissionError: diagnostic.code });
    }); },
    /** Verify the exact prepared message and the owner signature inside the signing window, persist both, then submit once through Jupiter. */
    async submit(id: string, signedTransaction: string): Promise<JupiterPerpsRecord> { return locked(idCheck(id), async () => {
      assertExecutionEnabled();
      if (!input.executionEnabled) throw new Error(`${X}_MAINNET_EXECUTION_NOT_ENABLED`);
      const record = await load(id), attempt = record.attempt;
      if (attempt?.state !== 'PREPARED' || record.authorization !== record.review.commitment) throw new Error(`${X}_WALLET_HANDOFF_NOT_AUTHORIZED`);
      let signed: SignedJupiterPerpsTransaction, submitting: JupiterPerpsRecord;
      let next: ReturnType<typeof recordJupiterPerpsSignature>;
      try {
        signed = verifySignedJupiterPerps(attempt.prepared, record.review.owner, signedTransaction);
        // Refuses a signature that arrives after the signing window: its blockhash may no longer land, and a late answer is never sent.
        next = recordJupiterPerpsSignature(record, signed, now());
      } catch (cause) {
        // Changed bytes, a signature that does not verify or a late signature: FloFi sends nothing.
        const failure = code(cause, `${X}_TRANSACTION_CHANGED`), refusal = failure.startsWith(`${X}_`) ? failure : `${X}_SUBMISSION_NOT_STARTED`;
        return save({ ...record, ...jupiterPerpsTransition(record, 'CANCELLED', {}, now()), authorization: null, notSubmitted: true, error: refusal, submissionError: refusal,
          walletDiagnostic: { stage: 'SIGN', code: refusal, error: { message: refusal } } });
      }
      try {
        // Build 003: FloFi's own last steps for verified bytes (solana-submit-checks.ts): a storage failure is never reported as a wallet change.
        await claimTransaction('signature', signed.signature, id);
        // Durable BEFORE the submission: the owner's signature (the transaction identity) and the exact signed bytes.
        submitting = await save({ ...record, ...next, error: null });
      } catch (cause) {
        // A duplicate, or a signature FloFi could not claim or record: FloFi sends nothing.
        const failure = submissionCheckFailure(cause, X, [`${X}_DUPLICATE_SIGNATURE_NOT_SUBMITTED`]);
        return save({ ...record, ...jupiterPerpsTransition(record, 'CANCELLED', {}, now()), authorization: null, notSubmitted: true, error: failure.code, submissionError: failure.code,
          walletDiagnostic: { stage: 'SIGN', code: failure.code, error: { message: failure.code, cause: failure.cause } } });
      }
      try {
        assertExecutionEnabled();
        // The one submission: Jupiter's documented execute endpoint (its keeper co-signs and broadcasts). Never the RPC, never twice.
        await executeJupiterPerpsTransaction(http, record.review.operation, signed);
        return save({ ...submitting, ...jupiterPerpsTransition(submitting, 'PENDING', {}, now()) });
      } catch (cause) {
        // The signature is already durable. Observation by signature resolves this; there is never a second submission.
        return save({ ...submitting, ...jupiterPerpsTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN', {}, now()), error: `${X}_SUBMISSION_UNKNOWN_OBSERVE_EXISTING`,
          submissionError: code(cause, `${X}_API_SUBMISSION_FAILED`) });
      }
    }); },
    async observe(id: string): Promise<JupiterPerpsRecord> { return locked(idCheck(id), async () => {
      const stored = await load(id);
      let record = stored;
      const attempt = record.attempt;
      if (!attempt || record.verdict !== 'PENDING') return record;
      if (attempt.state === 'PREPARED') {
        const diagnostic: JupiterPerpsWalletDiagnostic = { stage: 'SIGN', code: `${X}_WALLET_NOT_SUBMITTED`, error: { message: 'No signed transaction was returned before recovery.' } };
        return save({ ...record, ...jupiterPerpsTransition(record, 'CANCELLED', {}, now()), authorization: null, notSubmitted: true, walletDiagnostic: diagnostic, error: diagnostic.code });
      }
      if (attempt.state === 'CANCELLED') return record;
      const observation = await reconcileJupiterPerpsAttempt(rpc, { review: record.review, attempt });
      // NOT_EXECUTED only on the reconciler's proof: the signature absent in a status answer at or past the finalized slot, and that finalized
      // block past the height after which the prepared blockhash can no longer land. Anything less proves nothing: WAIT and observe again.
      // MASTER-003 P03: and only while the RPC still serves the attempt's window (a node that pruned it answers "not there" too).
      const decision = await provenSolanaDecision(rpc, jupiterPerpsAbsenceDecision(observation, attempt.prepared.absentAfterBlockHeight),
        { signature: attempt.signature, sinceSlot: attempt.prepared.simulationResult.slot, lastValidBlockHeight: attempt.prepared.absentAfterBlockHeight });
      if (decision === 'WAIT') return settle(stored, { ...record, error: observation.reason === 'TRANSACTION_NOT_OBSERVED' ? `${X}_TRANSACTION_NOT_OBSERVED` : observation.reason });
      if (decision === 'EXPIRED') {
        let next: JupiterPerpsRun = record;
        if (attempt.state === 'SUBMITTING') next = jupiterPerpsTransition(next, 'SUBMISSION_RESULT_UNKNOWN', {}, now());
        next = jupiterPerpsTransition(next, next.attempt!.state === 'PENDING' ? 'EXPIRED' : 'NOT_FOUND', {}, now());
        // The proving observation is kept with the verdict, so "nothing moved" rests on chain facts.
        return save({ ...record, ...next, observations: [...record.observations, observation], verdict: 'NOT_EXECUTED', authorization: null,
          error: `${X}_TRANSACTION_EXPIRED_NOT_EXECUTED` });
      }
      // The transaction is on chain: the submission's own answer no longer matters.
      if (attempt.state === 'SUBMITTING' || attempt.state === 'SUBMISSION_RESULT_UNKNOWN') record = { ...record, ...jupiterPerpsTransition(record, 'PENDING', {}, now()) };
      if (observation.verdict === 'INCONCLUSIVE') return settle(stored, { ...record, error: observation.reason });
      const reconciled = observation.verdict === 'RECONCILED';
      const state = reconciled ? 'CONFIRMED' : observation.transactionFailed ? 'REVERTED' : 'RECONCILIATION_REQUIRED';
      const next: JupiterPerpsRecord = { ...record, ...jupiterPerpsTransition(record, state, { reconciled }, now()), observations: [...record.observations, observation],
        verdict: reconciled ? 'RECONCILED' : 'DIVERGENT', error: reconciled ? null : observation.reason };
      if (!reconciled) return save(next);
      // Verdict, attempt state, observation and evidence are persisted together.
      return save({ ...next, ...amountFacts(next.review, observation), evidence: buildJupiterPerpsEvidence({ id: next.id, review: next.review, prepared: attempt.prepared,
        journal: next.journal, provenance: next.provenance, ownerInitiated: next.ownerInitiated, observation, now: now() }) });
    }); },
    /** Restart recovery: every journal in the store, bounded. */
    async runIds(): Promise<string[]> {
      const names = await log.list(`${P.idPrefix}-`, 1_000);
      return names.filter(n => new RegExp(`^${P.idPrefix}-[a-f0-9]{32}\\.jsonl$`).test(n)).map(n => n.slice(0, -6)).slice(0, 512);
    },
  };
}
export type JupiterPerpsService = ReturnType<typeof createJupiterPerpsService>;

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 coordinator for one owner-signed Solana lending operation (Kamino Lend or Jupiter Lend; one service per
 * protocol profile, each on its own storage). It never holds a key, never signs and broadcasts only the owner's exact reviewed bytes, once:
 *   simulate (read-only) → Review (owner acceptance of exactly this commitment) → begin (fresh checks, the reviewed message claimed, durable PREPARED
 *   before the wallet is asked) → submit (exact bytes or reviewed bytes plus verified Lighthouse assertions, owner signature, expiry; signature and
 *   bytes durable, then one `sendTransaction`) → observe (NOT_EXECUTED only on the reconciler's absence proof: an absent signature in a status
 *   answer at slot S ≥ the finalized slot F, and F's finalized block past the last valid block height; else independent reconciliation of the owner's balance
 *   movements and the position read after landing) → Evidence Bundle.
 * A refused or failed wallet request records that nothing was sent; an unknown submission is only ever observed by its signature and never resent.
 * Mainnet owner execution is a separate explicit deployment opt-in; Simulate, Review, markets and positions stay read-only without it.
 *
 * Platform fee: nothing here collects one. The run keeps its reviewed canonical workflow (`workflow`, `review.workflow`), so the existing
 * single-flow fee path classifies it by the node's action type (supply FEEABLE; borrow / repay / withdraw NOT_APPLICABLE) and the separate
 * post-completion settlement applies unchanged. A reconciled run states what the owner actually moved (`spentAmounts` / `receivedAmounts`,
 * the reconciled operation asset only), the explicit facts workflow bindings and the fee cap already read.
 */
import { randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { SOLANA_LENDING_PROFILES, type SolanaLendingProfile } from '@defi-workflow-engine/action-registry';
import { createBaseSepoliaReviewContext, validateAuthoringWorkflow } from '@defi-workflow-engine/reference-linter';
import { assertSolanaLendingReview, describeSolanaWalletChange, discoverSolanaLendingPositions, readSolanaLendingMarkets, readSolanaLendingPositionAfter,
  simulateSolanaLending, solanaAddress, verifySignedSolanaLending, verifySolanaCluster, type SignedSolanaTransaction, type SolanaLendingDiscovery,
  type SolanaLendingMarketsRead, type SolanaLendingPorts, type SolanaLendingReview, type SolanaRpc, type SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import { createFileExecutionStorage, createSolanaLendingRun, logMissing, prepareSolanaLendingAttempt, recordSolanaLendingSignature,
  solanaLendingTransition, utf8, validateSolanaLendingRun, type ExecutionStorage, type SolanaLendingProvenance, type SolanaLendingRun } from '@defi-workflow-engine/reference-executor';
import { buildSolanaLendingEvidence, classifySolanaLendingEvidence, reconcileSolanaLendingAttempt, solanaLendingAbsenceDecision, type SolanaLendingEvidenceClass,
  type SolanaLendingObservation } from '@defi-workflow-engine/reference-reconciler';
import { isSolanaLendingNode, solanaLendingProtocolOf, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { assertExecutionEnabled } from './execution-guard.ts';
import { provenSolanaDecision } from './solana-landing.ts';
import { solanaTransactionClaim } from './solana-transaction-claim.ts';

// ---------------------------------------------------------------------------------------------------------------- deployment configuration
// The deployment facts live apart from this coordinator (`solana-lending-deployment.ts`) so the read-only surfaces never import it; re-exported here.
export { SOLANA_LENDING_DEPLOYMENT, SOLANA_LENDING_HARNESS, solanaLendingConfiguredMode, solanaLendingExecutionEnabled, solanaLendingMode, solanaLendingProtocolOfFlow,
  solanaLendingTransport, type SolanaLendingFlowName } from './solana-lending-deployment.ts';

// ---------------------------------------------------------------------------------------------------------------- records
/** `change`: what the wallet altered in a refused transaction (public keys, counts and hashes only; never its bytes or signatures). */
export type SolanaLendingWalletDiagnostic = { stage: 'CONNECT' | 'SIGN' | 'PREFLIGHT'; code: string; error: unknown; change?: SolanaWalletChange };
export type SolanaLendingAmountFact = { readonly asset: string; readonly amount: string };
export type SolanaLendingRecord = SolanaLendingRun & { error: string | null; evidenceClass: SolanaLendingEvidenceClass; notSubmitted?: boolean; submissionError?: string;
  walletDiagnostic?: SolanaLendingWalletDiagnostic;
  /** Reconciled runs only: the operation asset the owner actually spent (supply / repay) or received (borrow / withdraw), raw units. */
  spentAmounts?: readonly SolanaLendingAmountFact[]; receivedAmounts?: readonly SolanaLendingAmountFact[] };
export type SolanaLendingBegin = { record: SolanaLendingRecord; unsignedTransaction: string; walletChain: string };
export type SolanaLendingPositionsRead = SolanaLendingDiscovery & { readonly provenance: 'PUBLIC_READ_ONLY' | 'MOCKED' };
const code = (cause: unknown, fallback: string) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : fallback;
const UNITS = /^(0|[1-9][0-9]{0,77})$/;
/**
 * The binding / fee-cap facts of a reconciled observation, keyed like every other Solana amount fact (`<chain>/token:<mint>`; SOL is the wSOL mint).
 * Native SOL is the reconciler's gross operation leg (the network fee and the reviewed account deposits added back), the same convention as the
 * Jupiter swap's native `outputReceived` / `inputSpent`, so a Borrow / Withdraw of SOL funds a later SOL-spending step exactly as a swap's SOL
 * output would; that step's own fee and rent are paid from the wallet and checked by its own Simulate.
 */
function amountFacts(review: SolanaLendingReview, observation: Pick<SolanaLendingObservation, 'assetMoved'>) {
  const moved = observation.assetMoved !== null && UNITS.test(observation.assetMoved) && observation.assetMoved !== '0'
    ? [{ asset: `${review.chain}/token:${review.asset.mint}`, amount: observation.assetMoved }] : [];
  return review.operation === 'supply' || review.operation === 'repay' ? { spentAmounts: moved, receivedAmounts: [] } : { spentAmounts: [], receivedAmounts: moved };
}

/**
 * Half the journal's size limit. A stuck run's observation may keep changing only its diagnostic (an RPC that alternates between rate limits and
 * "not yet visible"); past this size such error-only changes are no longer appended, so the state transitions still to come (at most a handful of
 * lines) and the final verdict always fit and the run can still reconcile.
 */
const OBSERVE_DIAGNOSTIC_LIMIT = 8_388_608;
const SHARED_READ_LIMIT = 200;
/**
 * The server-side deadline of one read-only `markets` / `positions` computation: under the BFF's cloud call (9.5 s of the shared reads' 10 s
 * budget), so the runtime answers a closed `SOLANA_LENDING_READ_TIMEOUT` while the caller still waits, and stops reading for nobody.
 */
export const SOLANA_LENDING_READ_DEADLINE_MS = 8_000;
/** The paced transport's optional per-call context (`createSolanaRpc`, `untilAborted`): a call whose signal has aborted is dropped when its turn comes. */
type PacedRpc = (method: string, params: readonly unknown[], context?: { readonly signal?: AbortSignal }) => Promise<unknown>;

/**
 * One coordinator per protocol profile (Kamino Lend or Jupiter Lend on mainnet-beta). `readRpc` (optional; `rpc` otherwise) carries only the
 * read-only position discovery and `marketsRpc` (optional; `readRpc`, then `rpc` otherwise) only the market reads; neither can ever broadcast.
 * Both reads are bounded by `readDeadlineMs` (default `SOLANA_LENDING_READ_DEADLINE_MS`).
 */
export function createSolanaLendingService(input: { profile: SolanaLendingProfile; rpc: SolanaRpc; readRpc?: SolanaRpc; marketsRpc?: SolanaRpc; journalDir?: string;
  storage?: ExecutionStorage; provenance: SolanaLendingProvenance; executionEnabled: boolean; ports?: SolanaLendingPorts; now?: () => number; readDeadlineMs?: number }) {
  const { profile } = input;
  if (!SOLANA_LENDING_PROFILES.includes(profile)) throw new Error('SOLANA_LENDING_PROFILE_INVALID');
  const X = profile.codePrefix, ports = input.ports ?? {};
  if (input.provenance !== 'MOCKED' && input.provenance !== profile.provenance) throw new Error(`${X}_PROVENANCE_INVALID`);
  // Local mode keeps a journal directory; cloud mode supplies shared durable storage instead.
  if (!input.storage && (!input.journalDir || !isAbsolute(input.journalDir) || input.journalDir.includes('/.git/'))) throw new Error(`${X}_STORAGE_INVALID`);
  const storage = input.storage ?? createFileExecutionStorage(input.journalDir!, `${X}_BUSY`), { log, leases } = storage;
  const idPattern = new RegExp(`^${profile.idPrefix}-[a-f0-9]{32}$`);
  const idCheck = (id: string) => { if (typeof id !== 'string' || !idPattern.test(id)) throw new Error(`${X}_ID_INVALID`); return id; };
  const now = input.now ?? Date.now;
  // Only a genesis hash that differs is another cluster; an RPC that could not answer is unavailability (still fail closed: nothing is sent).
  const assertCluster = () => verifySolanaCluster(input.rpc, profile.genesisHash).catch((cause: unknown) => {
    throw new Error(cause instanceof Error && cause.message === 'SOLANA_WRONG_CLUSTER' ? `${X}_WRONG_CLUSTER` : `${X}_RPC_UNAVAILABLE`, { cause });
  });
  const path = (id: string) => idCheck(id) + '.jsonl';
  const classify = (record: Pick<SolanaLendingRecord, 'provenance' | 'ownerInitiated' | 'observations'>) =>
    classifySolanaLendingEvidence({ provenance: record.provenance, ownerInitiated: record.ownerInitiated, observation: record.observations.at(-1) ?? null });
  const factsHold = (record: SolanaLendingRecord) => {
    const stated = record.spentAmounts !== undefined || record.receivedAmounts !== undefined, last = record.observations.at(-1) as SolanaLendingObservation | undefined;
    if (record.verdict !== 'RECONCILED' || !last) return !stated;
    const expected = amountFacts(record.review, last);
    return JSON.stringify(record.spentAmounts) === JSON.stringify(expected.spentAmounts) && JSON.stringify(record.receivedAmounts) === JSON.stringify(expected.receivedAmounts);
  };
  /** Append-only history: every line is a valid run that never rewrites what an earlier line established. */
  const validate = (bytes: Uint8Array) => {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!text.endsWith('\n') || bytes.length > 16_777_216) throw new Error(`${X}_STORE_CORRUPT`);
      let prior: SolanaLendingRecord | null = null;
      for (const line of text.trimEnd().split('\n')) {
        const record = JSON.parse(line) as SolanaLendingRecord;
        validateSolanaLendingRun(record);
        if (record.provenance !== input.provenance || record.protocol !== profile.protocol || record.review.chain !== profile.chain || !idPattern.test(record.id) ||
            record.evidenceClass !== classify(record) || record.notSubmitted && (record.attempt?.signature || record.attempt && record.attempt.state !== 'CANCELLED') ||
            !factsHold(record)) throw new Error(`${X}_STORE_CORRUPT`);
        if (prior) {
          const prefix = (a: readonly unknown[], b: readonly unknown[]) => b.length >= a.length && JSON.stringify(b.slice(0, a.length)) === JSON.stringify(a);
          if (record.id !== prior.id || record.review.commitment !== prior.review.commitment || !prefix(prior.journal.entries, record.journal.entries) ||
              !prefix(prior.observations, record.observations) || prior.attempt && !record.attempt || prior.verdict !== 'PENDING' && record.verdict !== prior.verdict ||
              prior.attempt?.signature && prior.attempt.signature !== record.attempt?.signature || prior.attempt?.transaction && prior.attempt.transaction !== record.attempt?.transaction ||
              prior.evidence && JSON.stringify(prior.evidence) !== JSON.stringify(record.evidence)) throw new Error(`${X}_STORE_CORRUPT`);
        }
        prior = record;
      }
    } catch (cause) { throw new Error(`${X}_STORE_CORRUPT`, { cause }); }
  };
  const load = async (id: string): Promise<SolanaLendingRecord> => {
    const bytes = await log.read(path(id)); if (!bytes) throw logMissing(path(id)); validate(bytes);
    return JSON.parse(utf8(bytes).trimEnd().split('\n').at(-1)!) as SolanaLendingRecord;
  };
  const save = async (record: SolanaLendingRecord) => {
    const next = { ...record, evidenceClass: classify(record) };
    const prior = utf8(await log.read(path(record.id)));
    await log.extend(path(record.id), new TextEncoder().encode(prior + JSON.stringify(next) + '\n'), validate);
    return next;
  };
  /**
   * An observation that established nothing new (still waiting, unreadable or inconclusive) appends nothing: the stored record is the answer.
   * A changed attempt state or journal is always appended; a change of the diagnostic alone only while the journal is below its soft limit.
   */
  const settle = async (stored: SolanaLendingRecord, record: SolanaLendingRecord) => {
    const next = { ...record, evidenceClass: classify(record) }, before = JSON.stringify(stored);
    if (JSON.stringify(next) === before) return stored;
    if (JSON.stringify({ ...next, error: stored.error }) === before && ((await log.read(path(stored.id)))?.length ?? 0) > OBSERVE_DIAGNOSTIC_LIMIT) return stored;
    return save(record);
  };
  /** A failure after the signed bytes verified: this protocol's own refusal stays itself; an RPC failure (coded or not) is unavailability. */
  const rpcFailure = (cause: unknown) => { const value = code(cause, `${X}_RPC_UNAVAILABLE`); return value.startsWith(`${X}_`) ? value : `${X}_RPC_UNAVAILABLE`; };
  // Cross-process exclusive section: a PID lock directory locally, a fenced lease in shared storage.
  const locked = <T,>(key: string, action: () => Promise<T>): Promise<T> => leases.hold(key, action);
  const blockHeight = async (commitment: 'confirmed' | 'finalized') => {
    const height = await input.rpc('getBlockHeight', [{ commitment }]);
    if (!Number.isSafeInteger(height)) throw new Error('SOLANA_RPC_INVALID');
    return height as number;
  };
  /**
   * Transaction identity, never owner identity (HOTFIX-WORKFLOW-CONCURRENCY-001): each reviewed message is handed to a wallet for exactly one run and
   * each owner signature belongs to exactly one run. The same message twice would be one Solana transaction that lands once, so it needs a fresh
   * Simulate. A message whose holder was cancelled before any signature existed was never broadcast by FloFi; a new run may take it over.
   */
  const neverSigned = async (holder: string) => { const prior = await load(holder); return prior.attempt?.state === 'CANCELLED' && !prior.attempt.signature; };
  const claimTransaction = (kind: 'message' | 'signature', value: string, id: string) => solanaTransactionClaim(storage, `${value.replace(/^0x/, '')}.${profile.idPrefix}-${kind}`, id,
    kind === 'message' ? `${X}_DUPLICATE_TRANSACTION_SIMULATE_AGAIN` : `${X}_DUPLICATE_SIGNATURE_NOT_SUBMITTED`, kind === 'message' ? neverSigned : undefined);
  const readProvenance = input.provenance === 'MOCKED' ? 'MOCKED' as const : 'PUBLIC_READ_ONLY' as const;
  // Discovery has its own transports (never queued ahead of an owner's operation, markets never behind a position discovery) and can never
  // broadcast, whichever transport it was given. A caller's context (a preview's abort signal) travels with each call.
  const readOnly = (transport: SolanaRpc): PacedRpc => (method, params, context) => method === 'sendTransaction' ? Promise.reject(new Error('SOLANA_RPC_METHOD_DENIED'))
    : (transport as PacedRpc)(method, params, context);
  const positionsRpc = readOnly(input.readRpc ?? input.rpc), marketsRpc = readOnly(input.marketsRpc ?? input.readRpc ?? input.rpc);
  const readDeadlineMs = input.readDeadlineMs ?? SOLANA_LENDING_READ_DEADLINE_MS;
  /**
   * One read within its deadline: every call carries the deadline's signal (a call still queued on the paced transport when it passes is dropped,
   * never sent; no call starts after it), and the read itself rejects `SOLANA_LENDING_READ_TIMEOUT` at the deadline whatever is still in flight.
   */
  const deadlined = <T,>(transport: PacedRpc, read: (rpc: SolanaRpc) => Promise<T>): Promise<T> => {
    const stop = new AbortController();
    const rpc: SolanaRpc = (method, params) => stop.signal.aborted ? Promise.reject(new Error('SOLANA_LENDING_READ_TIMEOUT')) : transport(method, params, { signal: stop.signal });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { stop.abort(); reject(new Error('SOLANA_LENDING_READ_TIMEOUT')); }, readDeadlineMs); });
    return Promise.race([read(rpc), deadline]).finally(() => { clearTimeout(timer); stop.abort(); });
  };
  // Concurrent identical reads share one chain read (nothing is kept after it settles: freshness stays the caller's cache policy).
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
  return {
    load,
    profile,
    executionEnabled: input.executionEnabled,
    /** Read-only: every pinned market of this protocol as the chain shows it now (display, comparison and pickers; Simulate re-reads everything). */
    async markets(): Promise<SolanaLendingMarketsRead> {
      return shared('markets', () => deadlined(marketsRpc, rpc => readSolanaLendingMarkets(rpc, [profile.protocol], now(), { provenance: readProvenance })));
    },
    /** Read-only: the owner's positions in this protocol's pinned markets, whether or not FloFi opened them; coverage limits are notices. */
    async positions(ownerInput: string): Promise<SolanaLendingPositionsRead> {
      const owner = solanaAddress(ownerInput);
      return shared(`positions\0${owner}`, () => deadlined(positionsRpc, async rpc => ({ ...await discoverSolanaLendingPositions(rpc, owner, [profile.protocol], now()),
        provenance: readProvenance })));
    },
    /** Read-only: chain facts, the exact message and its simulation. Nothing is signed or sent. */
    async simulate(workflowInput: unknown, owner: string): Promise<SolanaLendingRecord> {
      const workflow = validateAuthoringWorkflow(workflowInput, createBaseSepoliaReviewContext());
      const nodes = workflow.nodes.filter(isSolanaLendingNode);
      // This flow's protocol and cluster only: the other protocol's node belongs to its own flow, storage and runs.
      if (nodes.length !== 1 || solanaLendingProtocolOf(nodes[0]!) !== profile.protocol) throw new Error(`${X}_PROTOCOL_MISMATCH`);
      if (nodes[0]!.chainId !== profile.chain) throw new Error(`${X}_NETWORK_UNSUPPORTED`);
      const at = now(), review = await simulateSolanaLending(workflow, owner, input.rpc, ports, at);
      if (review.protocol !== profile.protocol || review.chain !== profile.chain) throw new Error(`${X}_PROTOCOL_MISMATCH`);
      const run = createSolanaLendingRun(review, input.provenance, at, `${profile.idPrefix}-` + randomBytes(16).toString('hex'));
      return save({ ...run, error: null, evidenceClass: 'PUBLIC_READ_ONLY' });
    },
    async review(id: string, commitment: string, workflow: SemanticWorkflow): Promise<SolanaLendingRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      if (record.attempt || record.verdict !== 'PENDING' || record.review.commitment !== commitment) throw new Error(`${X}_AUTHORIZATION_REPLACED`);
      assertSolanaLendingReview(record.review, workflow, record.review.owner, await blockHeight('confirmed'), now());
      return save({ ...record, authorization: commitment, error: null });
    }); },
    /**
     * A semantic edit after Review withdraws the authorization, but only while nothing can have been sent: the run is still PENDING and has no
     * attempt, or only a PREPARED one (the wallet was asked; no signed bytes reached FloFi). A submitted, observed or settled run keeps its state and
     * diagnostic untouched (its transaction stays observable).
     */
    async invalidate(id: string): Promise<SolanaLendingRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      const open = record.verdict === 'PENDING' && (!record.attempt || record.attempt.state === 'PREPARED');
      return record.authorization && open ? save({ ...record, authorization: null, error: `${X}_SEMANTIC_EDIT_REQUIRES_REVIEW` }) : record;
    }); },
    async begin(id: string, owner: string, workflow: SemanticWorkflow): Promise<SolanaLendingBegin> { return locked(idCheck(id), async () => {
      if (!input.executionEnabled) throw new Error(`${X}_MAINNET_EXECUTION_NOT_ENABLED`);
      assertExecutionEnabled();
      const record = await load(id);
      if (record.authorization !== record.review.commitment) throw new Error(`${X}_REVIEW_REQUIRED`);
      if (record.attempt) throw new Error(`${X}_EXISTING_ATTEMPT_OBSERVE_ONLY`);
      await assertCluster();
      const height = await blockHeight('confirmed'), at = now();
      assertSolanaLendingReview(record.review, workflow, solanaAddress(owner), height, at);
      await claimTransaction('message', record.review.messageHash, id);
      // Durable BEFORE the wallet is asked to sign.
      const prepared = await save({ ...record, ...prepareSolanaLendingAttempt(record, height, at), error: null });
      return { record: prepared, unsignedTransaction: record.review.unsignedTransaction, walletChain: profile.walletChain };
    }); },
    /** The wallet never returned signed bytes: no transaction can exist. */
    async walletFailure(id: string, diagnostic: SolanaLendingWalletDiagnostic): Promise<SolanaLendingRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      if (JSON.stringify(diagnostic).length > 16_384 || typeof diagnostic?.code !== 'string' || !new RegExp(`^${X}_[A-Z0-9_]{2,70}$`).test(diagnostic.code))
        throw new Error(`${X}_DIAGNOSTIC_INVALID`);
      if (record.attempt && record.attempt.state !== 'PREPARED') throw new Error(`${X}_DIAGNOSTIC_NOT_PRE_SUBMISSION`);
      const cancelled = record.attempt ? solanaLendingTransition(record, 'CANCELLED', {}, now()) : record;
      return save({ ...record, ...cancelled, authorization: null, notSubmitted: Boolean(record.attempt), walletDiagnostic: diagnostic, error: diagnostic.code,
        submissionError: diagnostic.code });
    }); },
    /** Verify the reviewed bytes (or a verified wallet guard) and the owner signature, persist both, then broadcast once. */
    async submit(id: string, signedTransaction: string): Promise<SolanaLendingRecord> { return locked(idCheck(id), async () => {
      assertExecutionEnabled();
      if (!input.executionEnabled) throw new Error(`${X}_MAINNET_EXECUTION_NOT_ENABLED`);
      const record = await load(id);
      if (record.attempt?.state !== 'PREPARED' || record.authorization !== record.review.commitment) throw new Error(`${X}_WALLET_HANDOFF_NOT_AUTHORIZED`);
      let signed: SignedSolanaTransaction | null = null;
      try {
        // The reviewed bytes, or the reviewed bytes plus only verified Lighthouse assertions the wallet appended (HOTFIX-PHANTOM-LIGHTHOUSE-001).
        signed = verifySignedSolanaLending(record.review, signedTransaction);
        await assertCluster();
        if (now() >= Date.parse(record.review.expiresAt) || await blockHeight('confirmed') >= record.review.lastValidBlockHeight) throw new Error(`${X}_REVIEW_EXPIRED`);
        await claimTransaction('signature', signed.signature, id);
      } catch (cause) {
        // Only bytes that failed verification are "changed" (with a description of what the wallet altered, never the bytes); once they verified,
        // an RPC that could not answer is unavailability. Either way FloFi never broadcasts unverified, mis-signed or stale bytes: nothing is sent.
        const failure = signed === null ? code(cause, `${X}_TRANSACTION_CHANGED`) : rpcFailure(cause);
        let change: SolanaWalletChange | undefined;
        if (signed === null && failure === `${X}_TRANSACTION_CHANGED`) try { change = describeSolanaWalletChange(record.review.message, signedTransaction, record.review.lookupTables); } catch { change = undefined; }
        return save({ ...record, ...solanaLendingTransition(record, 'CANCELLED', {}, now()), authorization: null, notSubmitted: true, error: failure, submissionError: failure,
          walletDiagnostic: { stage: 'SIGN', code: failure, error: { message: failure }, ...change ? { change } : {} } });
      }
      // Durable BEFORE any broadcast: the owner's signature (the transaction identity) and the exact signed bytes.
      const submitting = await save({ ...record, ...recordSolanaLendingSignature(record, signed!, now()), error: null });
      try {
        assertExecutionEnabled();
        // FloFi broadcasts the exact verified bytes itself: one transaction, at most once.
        const result = await input.rpc('sendTransaction', [signed!.transaction, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 10 }]);
        if (result !== signed!.signature) throw new Error(`${X}_SUBMISSION_RESULT_MISMATCH`);
        return save({ ...submitting, ...solanaLendingTransition(submitting, 'PENDING', {}, now()) });
      } catch (cause) {
        // The signature is already durable. Observation by signature resolves this; there is never a second transaction.
        return save({ ...submitting, ...solanaLendingTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN', {}, now()), error: `${X}_SUBMISSION_UNKNOWN_OBSERVE_EXISTING`,
          submissionError: code(cause, `${X}_RPC_SUBMISSION_FAILED`) });
      }
    }); },
    async observe(id: string): Promise<SolanaLendingRecord> { return locked(idCheck(id), async () => {
      const stored = await load(id);
      let record = stored;
      const attempt = record.attempt;
      if (!attempt || record.verdict !== 'PENDING') return record;
      if (attempt.state === 'PREPARED') {
        const diagnostic: SolanaLendingWalletDiagnostic = { stage: 'SIGN', code: `${X}_WALLET_NOT_SUBMITTED`, error: { message: 'No signed transaction was returned before recovery.' } };
        return save({ ...record, ...solanaLendingTransition(record, 'CANCELLED', {}, now()), authorization: null, notSubmitted: true, walletDiagnostic: diagnostic, error: diagnostic.code });
      }
      if (attempt.state === 'CANCELLED') return record;
      const observation = await reconcileSolanaLendingAttempt(input.rpc, { review: record.review, attempt },
        { readPositionAfter: (rpc, review, minContextSlot) => readSolanaLendingPositionAfter(rpc, review, minContextSlot, now()) });
      // EXPIRED only on the reconciler's proof: the signature absent in a status answer at slot S ≥ the finalized slot F, and F's finalized block past
      // the last valid block height (never a separately read block height, which another, further-ahead node could answer). An unavailable, malformed or
      // wrong-cluster response, or an absence whose block is not available yet, proves nothing: WAIT and observe again.
      // (These waiting / inconclusive branches append only what changed: a stuck run's repeated checks never grow its journal.)
      // MASTER-003 P03: and only while the RPC still serves the attempt's window (a node that pruned it answers "not there" too).
      const decision = await provenSolanaDecision(input.rpc, solanaLendingAbsenceDecision(observation, record.review.lastValidBlockHeight),
        { signature: attempt.signature, sinceSlot: record.review.simulationResult.slot, lastValidBlockHeight: record.review.lastValidBlockHeight });
      if (decision === 'WAIT') return settle(stored, { ...record, error: observation.reason === 'TRANSACTION_NOT_OBSERVED' ? `${X}_TRANSACTION_NOT_OBSERVED` : observation.reason });
      if (decision === 'EXPIRED') {
        let next: SolanaLendingRun = record;
        if (attempt.state === 'SUBMITTING') next = solanaLendingTransition(next, 'SUBMISSION_RESULT_UNKNOWN', {}, now());
        next = solanaLendingTransition(next, next.attempt!.state === 'PENDING' ? 'EXPIRED' : 'NOT_FOUND', {}, now());
        // The proving observation (slot and block height of the absence proof) is kept with the verdict, so "nothing moved" rests on chain facts.
        return save({ ...record, ...next, observations: [...record.observations, observation], verdict: 'NOT_EXECUTED', authorization: null,
          error: `${X}_TRANSACTION_EXPIRED_NOT_EXECUTED` });
      }
      if (attempt.state === 'SUBMITTING' || attempt.state === 'SUBMISSION_RESULT_UNKNOWN') record = { ...record, ...solanaLendingTransition(record, 'PENDING', {}, now()) };
      if (observation.verdict === 'INCONCLUSIVE') return settle(stored, { ...record, error: observation.reason });
      const reconciled = observation.verdict === 'RECONCILED';
      const state = reconciled ? 'CONFIRMED' : observation.transactionFailed ? 'REVERTED' : 'RECONCILIATION_REQUIRED';
      const next: SolanaLendingRecord = { ...record, ...solanaLendingTransition(record, state, { reconciled }, now()), observations: [...record.observations, observation],
        verdict: reconciled ? 'RECONCILED' : 'DIVERGENT', error: reconciled ? null : observation.reason };
      if (!reconciled) return save(next);
      // Verdict, attempt state, observation and evidence are persisted together.
      return save({ ...next, ...amountFacts(next.review, observation), evidence: buildSolanaLendingEvidence({ id: next.id, review: next.review, journal: next.journal,
        provenance: next.provenance, ownerInitiated: next.ownerInitiated, observation, now: now() }) });
    }); },
    /** Restart recovery: every journal in the store, bounded. */
    async runIds(): Promise<string[]> {
      const names = await log.list(`${profile.idPrefix}-`, 1_000);
      return names.filter(n => new RegExp(`^${profile.idPrefix}-[a-f0-9]{32}\\.jsonl$`).test(n)).map(n => n.slice(0, -6)).slice(0, 512);
    },
  };
}
export type SolanaLendingService = ReturnType<typeof createSolanaLendingService>;

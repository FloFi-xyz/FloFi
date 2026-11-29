// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 coordinator for one owner-signed Solana lending operation (Kamino Lend or Jupiter Lend; one service per
 * protocol profile, each on its own storage). It never holds a key, never signs and broadcasts only the owner's exact reviewed bytes, once:
 *   simulate (read-only) → Review (owner acceptance of exactly this commitment) → begin (fresh checks, the reviewed message claimed, durable PREPARED
 *   before the wallet is asked) → submit (exact bytes or reviewed bytes plus verified Lighthouse assertions, owner signature, expiry; signature and
 *   bytes durable, then one `sendTransaction`) → observe (NOT_EXECUTED only on the reconciler's absence proof: an absent signature at the status
 *   answer's own context slot whose finalized block is past the last valid block height; else independent reconciliation of the owner's balance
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
import { JUPITER_LEND_PROGRAM, SOLANA_LENDING_PROFILES, type SolanaLendingProfile } from '@defi-workflow-engine/action-registry';
import { createBaseSepoliaReviewContext, validateAuthoringWorkflow } from '@defi-workflow-engine/reference-linter';
import { assertSolanaLendingReview, describeSolanaWalletChange, discoverSolanaLendingPositions, readSolanaLendingMarkets, readSolanaLendingPositionAfter,
  simulateSolanaLending, solanaAddress, verifySignedSolanaLending, verifySolanaCluster, type SignedSolanaTransaction, type SolanaLendingDiscovery,
  type SolanaLendingMarketsRead, type SolanaLendingPorts, type SolanaLendingReview, type SolanaRpc, type SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import { createFileExecutionStorage, createSolanaLendingRun, logMissing, prepareSolanaLendingAttempt, recordSolanaLendingSignature,
  solanaLendingTransition, utf8, validateSolanaLendingRun, type ExecutionStorage, type SolanaLendingProvenance, type SolanaLendingRun } from '@defi-workflow-engine/reference-executor';
import { buildSolanaLendingEvidence, classifySolanaLendingEvidence, reconcileSolanaLendingAttempt, solanaLendingAbsenceDecision, type SolanaLendingEvidenceClass,
  type SolanaLendingObservation } from '@defi-workflow-engine/reference-reconciler';
import { isSolanaLendingNode, solanaLendingProtocolOf, type SemanticWorkflow, type SolanaLendingProtocol } from '@defi-workflow-engine/workflow-contracts';
import { assertExecutionEnabled } from './execution-guard.ts';
import { solanaTransactionClaim } from './solana-transaction-claim.ts';
import { createSolanaRpc, solanaRpcOverride } from './solana-rpc.ts';
import { createJupiterLendHttp } from './jupiter-lend-http.ts';
import { isHostedDeployment } from './deployment.ts';

type Env = Readonly<Record<string, string | undefined>>;
// ---------------------------------------------------------------------------------------------------------------- deployment configuration
/** The MOCKED closed-replay loopback (e2e/solana-devnet-harness.mjs); never a public network, never mainnet evidence. */
export const SOLANA_LENDING_HARNESS = 'http://127.0.0.1:8552';
export type SolanaLendingFlowName = 'kamino-lending' | 'jupiter-lend';
/**
 * Per-protocol deployment switches (everything off by default; production configuration is not changed by this build):
 * `live` enables read-only Simulate / Review / markets / positions on mainnet-beta; owner execution additionally needs `ownerExecution`;
 * the MOCKED loopback harness wins (and is never used by a hosted deployment).
 */
export const SOLANA_LENDING_DEPLOYMENT: Readonly<Record<SolanaLendingProtocol, { readonly flow: SolanaLendingFlowName; readonly live: string; readonly harness: string;
  readonly ownerExecution: string; readonly journal: string; readonly rpcPath: string; readonly apiPath: string | null; readonly disabledCode: string }>> = Object.freeze({
  'kamino-lend': Object.freeze({ flow: 'kamino-lending', live: 'GRYLOO_KAMINO_LENDING', harness: 'GRYLOO_KAMINO_LENDING_HARNESS', ownerExecution: 'GRYLOO_KAMINO_OWNER_EXECUTION',
    journal: 'GRYLOO_KAMINO_LENDING_JOURNAL', rpcPath: '/kamino-rpc', apiPath: null, disabledCode: 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED' }),
  'jupiter-lend': Object.freeze({ flow: 'jupiter-lend', live: 'GRYLOO_JUPITER_LEND', harness: 'GRYLOO_JUPITER_LEND_HARNESS', ownerExecution: 'GRYLOO_JUPITER_LEND_OWNER_EXECUTION',
    journal: 'GRYLOO_JUPITER_LEND_JOURNAL', rpcPath: '/jupiter-lend-rpc', apiPath: '/jupiter-lend-api', disabledCode: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' }),
});
const profileOf = (protocol: SolanaLendingProtocol): SolanaLendingProfile => {
  const profile = SOLANA_LENDING_PROFILES.find(p => p.protocol === protocol);
  if (!profile) throw new Error('SOLANA_LENDING_PROTOCOL_UNSUPPORTED');
  return profile;
};
/** The protocol of a backend flow name (`kamino-lending` → `kamino-lend`), or null. */
export const solanaLendingProtocolOfFlow = (flow: string): SolanaLendingProtocol | null =>
  flow === 'kamino-lending' ? 'kamino-lend' : flow === 'jupiter-lend' ? 'jupiter-lend' : null;
/** The configured mode: the MOCKED loopback harness wins, then `live`; anything else is off (fail closed). */
export function solanaLendingConfiguredMode(protocol: SolanaLendingProtocol, env: Env): 'live' | 'harness' | 'off' {
  const d = SOLANA_LENDING_DEPLOYMENT[protocol];
  return env[d.harness] === 'MOCKED_LOOPBACK_ONLY' ? 'harness' : env[d.live] === 'live' ? 'live' : 'off';
}
/** The effective mode: a hosted deployment never talks to a loopback harness (a harness gate set there by mistake leaves the flow off). */
export function solanaLendingMode(protocol: SolanaLendingProtocol, env: Env): 'live' | 'harness' | 'off' {
  const mode = solanaLendingConfiguredMode(protocol, env);
  return mode === 'harness' && isHostedDeployment(env) ? 'off' : mode;
}
/** Real-funds owner execution: the harness (MOCKED), or the deployment's explicit owner approval. */
export const solanaLendingExecutionEnabled = (protocol: SolanaLendingProtocol, mode: 'live' | 'harness', env: Env): boolean =>
  mode === 'harness' || env[SOLANA_LENDING_DEPLOYMENT[protocol].ownerExecution] === 'MAINNET_OWNER_APPROVED';
/**
 * The network transport of one protocol: the allowlisted Solana RPC (harness loopback, or `GRYLOO_SOLANA_RPC_URL` / the profile's public RPC) and,
 * for Jupiter Lend, the official Lend API port (harness loopback, or the existing api.jup.ag gateway with the existing `JUPITER_API_KEY`).
 * `readRpc` is a second, independent transport to the same endpoint for the read-only market and position discovery (`markets` / `positions`,
 * including the owner-scoped `getProgramAccounts` lookups), so a slow discovery never queues ahead of an owner's Simulate, submit or observe.
 */
export function solanaLendingTransport(protocol: SolanaLendingProtocol, mode: 'live' | 'harness', env: Env):
  { readonly rpc: SolanaRpc; readonly readRpc: SolanaRpc; readonly ports: SolanaLendingPorts } {
  const profile = profileOf(protocol), d = SOLANA_LENDING_DEPLOYMENT[protocol], harness = mode === 'harness';
  const endpoint = harness ? SOLANA_LENDING_HARNESS + d.rpcPath
    : solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, `${profile.codePrefix}_RPC_CONFIGURATION_INVALID`) ?? profile.rpc;
  const ports: SolanaLendingPorts = d.apiPath === null ? {} : { jupiterLendApi: createJupiterLendHttp(harness ? SOLANA_LENDING_HARNESS + d.apiPath : JUPITER_LEND_PROGRAM.api,
    harness ? undefined : env.JUPITER_API_KEY) };
  return { rpc: createSolanaRpc(endpoint, harness), readRpc: createSolanaRpc(endpoint, harness), ports };
}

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
/** The binding / fee-cap facts of a reconciled observation, keyed like every other Solana amount fact (`<chain>/token:<mint>`; SOL is the wSOL mint). */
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
 * One coordinator per protocol profile (Kamino Lend or Jupiter Lend on mainnet-beta). `readRpc` (optional; `rpc` otherwise) carries only the
 * read-only market and position discovery; it can never broadcast.
 */
export function createSolanaLendingService(input: { profile: SolanaLendingProfile; rpc: SolanaRpc; readRpc?: SolanaRpc; journalDir?: string; storage?: ExecutionStorage;
  provenance: SolanaLendingProvenance; executionEnabled: boolean; ports?: SolanaLendingPorts; now?: () => number }) {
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
  // Discovery has its own transport (never queued ahead of an owner's operation) and can never broadcast, whichever transport it was given.
  const discoveryRpc: SolanaRpc = (method, params) => method === 'sendTransaction' ? Promise.reject(new Error('SOLANA_RPC_METHOD_DENIED'))
    : (input.readRpc ?? input.rpc)(method, params);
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
      return shared('markets', () => readSolanaLendingMarkets(discoveryRpc, [profile.protocol], now(), { provenance: readProvenance }));
    },
    /** Read-only: the owner's positions in this protocol's pinned markets, whether or not FloFi opened them; coverage limits are notices. */
    async positions(ownerInput: string): Promise<SolanaLendingPositionsRead> {
      const owner = solanaAddress(ownerInput);
      return shared(`positions\0${owner}`, async () => ({ ...await discoverSolanaLendingPositions(discoveryRpc, owner, [profile.protocol], now()), provenance: readProvenance }));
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
      // EXPIRED only on the reconciler's proof: the signature absent at the status answer's own context slot, whose finalized block is past the last
      // valid block height (never a separately read block height, which another, further-ahead node could answer). An unavailable, malformed or
      // wrong-cluster response, or an absence whose block is not available yet, proves nothing: WAIT and observe again.
      // (These waiting / inconclusive branches append only what changed: a stuck run's repeated checks never grow its journal.)
      const decision = solanaLendingAbsenceDecision(observation, record.review.lastValidBlockHeight);
      if (decision === 'WAIT') return settle(stored, { ...record, error: observation.reason === 'TRANSACTION_NOT_OBSERVED' ? `${X}_TRANSACTION_NOT_OBSERVED` : observation.reason });
      if (decision === 'EXPIRED') {
        let next: SolanaLendingRun = record;
        if (attempt.state === 'SUBMITTING') next = solanaLendingTransition(next, 'SUBMISSION_RESULT_UNKNOWN', {}, now());
        next = solanaLendingTransition(next, next.attempt!.state === 'PENDING' ? 'EXPIRED' : 'NOT_FOUND', {}, now());
        return save({ ...record, ...next, verdict: 'NOT_EXECUTED', authorization: null, error: `${X}_TRANSACTION_EXPIRED_NOT_EXECUTED` });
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

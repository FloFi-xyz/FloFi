// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { assertExecutionEnabled } from './execution-guard.ts';
import { provenSolanaDecision } from './solana-landing.ts';
import { isAbsolute } from 'node:path';
import { validateAuthoringWorkflow, createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { ORCA_LIQUIDITY_OPERATIONS, ORCA_WHIRLPOOLS_DEVNET_LIQUIDITY, assertSolanaLiquidityReview, inspectSolanaPosition, profileOfLiquidityReview, readSolanaLiquidityPrice,
  simulateSolanaLiquidity, solanaLiquidityIntentProfile, describeSolanaWalletChange, solanaAddress, verifySignedOrcaLiquidityTransaction, type OrcaLiquidityOperation, type SignedSolanaTransaction,
  type OrcaLiquidityReview, type SolanaLiquidityReview, type SolanaRpc, type SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import type { OrcaLiquidityProfile, SolanaLiquidityProfile } from '@defi-workflow-engine/action-registry';
import { createOrcaLiquidityRun, orcaLiquidityAttemptResolved, orcaLiquidityTransition, prepareOrcaLiquidityAttempt, recordOrcaLiquiditySignature,
  solanaSwapObservationDecision, validateOrcaLiquidityRun, createFileExecutionStorage, logMissing, utf8, ORCA_LIQUIDITY_ID, solanaLiquidityIdPrefix, type ExecutionStorage, type OrcaLiquidityRun,
  type OrcaLiquidityProvenance } from '@defi-workflow-engine/reference-executor';
import { buildOrcaLiquidityEvidence, classifyOrcaLiquidityEvidence, reconcileOrcaLiquidityAttempt, type OrcaLiquidityEvidenceClass,
  type OrcaLiquidityObservation, type SolanaLiquidityObservation } from '@defi-workflow-engine/reference-reconciler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { solanaTransactionClaim } from './solana-transaction-claim.ts';
import { recordLiquidityOutcome, type LiquidityOutcome } from './liquidity-lifecycle-telemetry.ts';

/**
 * BUILD-015 Orca Whirlpools liquidity on Solana Devnet; BUILD-SOLANA-MAINNET-001: one service instance per cluster (`profile`), each on its own
 * storage. A service refuses any workflow, record or Review of another cluster. Simulation and Review are read-only. Each lifecycle operation
 * (OPEN, DECREASE_PARTIAL, EXIT, COLLECT) is one reviewed transaction that needs the owner's Execute click and wallet signature;
 * OPEN also carries the client-side position-mint signature, whose secret never reaches this server.
 *
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the owner may manage (DECREASE_PARTIAL, EXIT, COLLECT) a position FloFi did not open, once the chain proves it
 * is manageable: a Whirlpools position on this cluster's verified pool whose single Token-2022 position token the owner's wallet holds without a
 * delegate. The first operation FloFi prepares for it enters it in the owner's registry, exactly like a FloFi-opened position.
 *
 * Durability: the run is persisted before the wallet is asked; the owner's position registry records the position mint
 * when an OPEN attempt is prepared (before any signature), so a restart always recovers the real position and never
 * creates a second one; the fully signed bytes are persisted before the single broadcast; ambiguous submissions are
 * only ever observed, never resubmitted.
 */
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the same service also serves Meteora DLMM, as a further instance with its own profile, storage and run
 * prefix (`dlmmlp-`). The profile selects the engine; a service refuses a Review, workflow or record of any other protocol as it does of another cluster.
 */
/** `change`: what the wallet altered in a refused transaction (public keys, counts and hashes only; never its bytes or signatures). */
export type OrcaLiquidityWalletDiagnostic = { stage: 'CONNECT' | 'SIGN' | 'PREFLIGHT'; code: string; error: unknown; change?: SolanaWalletChange };
export type OrcaLiquidityRecord<R extends SolanaLiquidityReview = OrcaLiquidityReview, O = OrcaLiquidityObservation> = OrcaLiquidityRun<R> & { observations: O[]; evidence: ReturnType<typeof buildOrcaLiquidityEvidence> | null;
  error: string | null; evidenceClass: OrcaLiquidityEvidenceClass; notSubmitted?: boolean; submissionError?: string; walletDiagnostic?: OrcaLiquidityWalletDiagnostic };
/** A run of either Solana liquidity protocol: what a surface that serves both holds. */
export type SolanaLiquidityRecord = OrcaLiquidityRecord<SolanaLiquidityReview, SolanaLiquidityObservation>;
export type OrcaPositionEntry = { positionMint: string; runs: { id: string; operation: OrcaLiquidityOperation; state: string | null; verdict: string; signature: string | null }[];
  status: 'OPEN_PENDING' | 'ACTIVE' | 'EMPTY' | 'CLOSED' | 'NOT_CREATED' | 'UNMANAGEABLE'; liquidity: string | null; tickLower: number | null; tickUpper: number | null;
  feeOwedA: string | null; feeOwedB: string | null; slot: number | null;
  /** UNMANAGEABLE only: why the chain no longer proves this owner may manage it here (e.g. the position token was transferred or delegated). */
  code?: string };
type RegistryLine = { positionMint: string; id: string; operation: OrcaLiquidityOperation };
/** The chain's own verification refusals of a registered position (never a transport failure). */
const UNMANAGEABLE = ['ORCA_POSITION_AUTHORITY_MISMATCH', 'ORCA_POSITION_POOL_MISMATCH', 'ORCA_POSITION_INVALID',
  // The position account is gone (e.g. transferred then closed elsewhere) while the owner's empty token account remains (flofi-liquidity P2-2).
  'ORCA_POSITION_NOT_FOUND',
  // Meteora: locked, lengthened or given rewards in another app.
  'METEORA_POSITION_LOCKED', 'METEORA_POSITION_TOO_LONG', 'ORCA_POSITION_REWARDS_UNSUPPORTED'];
const code = (cause: unknown, fallback: string) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : fallback;
const X = 'ORCA_LIQUIDITY';
/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: why a position the owner names cannot be managed here. `simulate` refuses an unmanageable position with exactly
 * one of these codes (the engine's own verification codes, unchanged), so a caller can explain the refusal without re-reading the chain.
 */
export const ORCA_POSITION_NOT_MANAGEABLE = Object.freeze({
  ORCA_POSITION_UNKNOWN: 'No Orca Whirlpools position exists at this position mint on this cluster.',
  ORCA_POSITION_INVALID: 'The account at the position address is not an Orca Whirlpools position.',
  ORCA_POSITION_POOL_MISMATCH: "The position belongs to another pool than this cluster's verified pool.",
  ORCA_POSITION_AUTHORITY_MISMATCH: 'This wallet does not hold the position token as exactly one Token-2022 token without a delegate (for example a legacy SPL-Token position, or a delegated or transferred position token).',
  ORCA_POSITION_RANGE_MISMATCH: "The authored price range is not the position's own range.",
  ORCA_POSITION_REWARDS_UNSUPPORTED: 'The position has reward tokens owed, which Flofi does not collect.',
  METEORA_POSITION_TOO_LONG: 'The position covers more prices than Flofi manages in one transaction.',
  METEORA_POSITION_LOCKED: 'The position is locked, so its liquidity cannot be removed yet.',
} as const);
export type OrcaPositionNotManageable = keyof typeof ORCA_POSITION_NOT_MANAGEABLE;
/** The not-manageable reason a `simulate` refusal carries, or null when the refusal is something else (a transport error, a stale pool, …). */
export function orcaPositionNotManageable(cause: unknown): OrcaPositionNotManageable | null {
  const value = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  return Object.hasOwn(ORCA_POSITION_NOT_MANAGEABLE, value) ? value as OrcaPositionNotManageable : null;
}

function solanaLiquidityService(input: { rpc: SolanaRpc; journalDir?: string; storage?: ExecutionStorage; provenance: OrcaLiquidityProvenance; executionEnabled: boolean; now?: () => number;
  /** The runtime this service serves; Orca on Devnet unless stated. */ profile?: SolanaLiquidityProfile }) {
  const profile: SolanaLiquidityProfile = input.profile ?? ORCA_WHIRLPOOLS_DEVNET_LIQUIDITY;
  const protocol = profile.protocol === 'meteora-dlmm' ? 'METEORA' as const : 'ORCA' as const;
  if (input.provenance !== 'MOCKED' && input.provenance !== profile.provenance) throw new Error(`ORCA_LIQUIDITY_STORAGE_INVALID`);
  // Local mode keeps the original journal directory; cloud mode supplies shared durable storage instead.
  if (!input.storage && (!input.journalDir || !isAbsolute(input.journalDir) || input.journalDir.includes('/.git/'))) throw new Error(`${X}_STORAGE_INVALID`);
  const storage = input.storage ?? createFileExecutionStorage(input.journalDir!, `${X}_BUSY`), { log, leases } = storage;
  const now = input.now ?? Date.now;
  const idCheck = (id: string) => { if (typeof id !== 'string' || !ORCA_LIQUIDITY_ID.test(id)) throw new Error(`${X}_ID_INVALID`); return id; };
  const path = (id: string) => idCheck(id) + '.jsonl';
  const registryPath = (owner: string) => solanaAddress(owner) + '.orcalp-positions';
  const classify = (record: SolanaLiquidityRecord) => classifyOrcaLiquidityEvidence({ provenance: record.provenance, ownerInitiated: record.ownerInitiated,
    observation: record.observations.at(-1) ?? null });
  const validate = (bytes: Uint8Array) => {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!text.endsWith('\n') || bytes.length > 33_554_432) throw new Error(`${X}_STORE_CORRUPT`);
    let prior: SolanaLiquidityRecord | null = null;
    for (const line of text.trimEnd().split('\n')) {
      const record = JSON.parse(line) as SolanaLiquidityRecord;
      validateOrcaLiquidityRun(record);
      if (record.review.chain !== profile.chain || profileOfLiquidityReview(record.review)?.protocol !== profile.protocol || record.provenance !== input.provenance || record.evidenceClass !== classify(record) ||
          record.notSubmitted && (record.attempt?.signature || record.attempt && record.attempt.state !== 'CANCELLED')) throw new Error(`${X}_STORE_CORRUPT`);
      if (prior) {
        const prefix = (a: unknown[], b: unknown[]) => b.length >= a.length && JSON.stringify(b.slice(0, a.length)) === JSON.stringify(a);
        if (record.id !== prior.id || record.review.commitment !== prior.review.commitment || !prefix(prior.journal.entries, record.journal.entries) ||
            !prefix(prior.observations, record.observations) || prior.attempt && !record.attempt || prior.verdict !== 'PENDING' && record.verdict !== prior.verdict ||
            prior.attempt?.signature && prior.attempt.signature !== record.attempt?.signature || prior.attempt?.transaction && prior.attempt.transaction !== record.attempt?.transaction ||
            prior.evidence && JSON.stringify(prior.evidence) !== JSON.stringify(record.evidence)) throw new Error(`${X}_STORE_CORRUPT`);
      }
      prior = record;
    }
  };
  const load = async (id: string): Promise<SolanaLiquidityRecord> => {
    const bytes = await log.read(path(id)); if (!bytes) throw logMissing(path(id)); validate(bytes);
    return JSON.parse(utf8(bytes).trimEnd().split('\n').at(-1)!) as SolanaLiquidityRecord;
  };
  const save = async (record: SolanaLiquidityRecord) => {
    const next = { ...record, evidenceClass: classify(record) };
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
  const readRegistry = async (owner: string): Promise<RegistryLine[]> => {
    const text = utf8(await log.read(registryPath(owner)));
    return text.trimEnd().split('\n').filter(Boolean).map(line => {
      const value = JSON.parse(line) as RegistryLine;
      if (!ORCA_LIQUIDITY_ID.test(value.id) || !ORCA_LIQUIDITY_OPERATIONS.includes(value.operation)) throw new Error(`${X}_STORE_CORRUPT`);
      solanaAddress(value.positionMint);
      return value;
    });
  };
  const appendRegistry = async (owner: string, line: RegistryLine) => {
    const prior = utf8(await log.read(registryPath(owner)));
    await log.extend(registryPath(owner), new TextEncoder().encode(prior + JSON.stringify(line) + '\n'), bytes => {
      const text = new TextDecoder().decode(bytes);
      if (!text.endsWith('\n')) throw new Error(`${X}_STORE_CORRUPT`);
      for (const l of text.trimEnd().split('\n')) { const v = JSON.parse(l) as RegistryLine; if (!ORCA_LIQUIDITY_ID.test(v.id)) throw new Error(`${X}_STORE_CORRUPT`); }
    });
  };
  /**
   * HOTFIX-WORKFLOW-CONCURRENCY-001: transaction identity, never owner identity. Each reviewed message is handed to a wallet for exactly one
   * run and each owner signature belongs to exactly one run; any number of the owner's position operations may be pending at once. Every
   * OPEN creates its own position at a fresh mint, so independent positions never share an identity.
   */
  // A message whose holder was cancelled before any signature existed was never broadcast by FloFi; a new run may take it over.
  const neverSigned = async (holder: string) => { const prior = await load(holder); return prior.attempt?.state === 'CANCELLED' && !prior.attempt.signature; };
  const claimTransaction = (kind: 'message' | 'signature', value: string, id: string) => solanaTransactionClaim(storage, `${value.replace(/^0x/, '')}.orcalp-${kind}`, id,
    kind === 'message' ? `${X}_DUPLICATE_TRANSACTION_SIMULATE_AGAIN` : `${X}_DUPLICATE_SIGNATURE_NOT_SUBMITTED`, kind === 'message' ? neverSigned : undefined);
  /**
   * Every position of this owner in the registry (Gryloo-created, or discovered on chain and then managed here), with each operation's journal state
   * and the position's current chain state.
   */
  async function positions(ownerInput: string): Promise<OrcaPositionEntry[]> {
    const owner = solanaAddress(ownerInput), lines = await readRegistry(owner);
    const mints = [...new Set(lines.map(l => l.positionMint))];
    const result: OrcaPositionEntry[] = [];
    for (const positionMint of mints) {
      const runs = await Promise.all(lines.filter(l => l.positionMint === positionMint).map(async l => {
        const r = await load(l.id);
        return { id: r.id, operation: r.operation, state: r.attempt?.state ?? null, verdict: r.verdict, signature: r.attempt?.signature ?? null, record: r };
      }));
      // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001 (flofi-liquidity #5): one registered position that no longer verifies (its token transferred, delegated
      // or moved into a farm) is reported as UNMANAGEABLE with its own refusal; it never blocks the owner's other positions or a new OPEN.
      // A read the node never answered still fails the listing (unknown is never reported as a state).
      let chain: Awaited<ReturnType<typeof inspectSolanaPosition>>;
      try { chain = await inspectSolanaPosition(input.rpc, owner, positionMint, profile); }
      catch (cause) {
        const refusal = code(cause, '');
        if (!UNMANAGEABLE.includes(refusal)) throw cause;
        result.push({ positionMint, runs: runs.map(r => ({ id: r.id, operation: r.operation, state: r.state, verdict: r.verdict, signature: r.signature })),
          status: 'UNMANAGEABLE', code: refusal, liquidity: null, tickLower: null, tickUpper: null, feeOwedA: null, feeOwedB: null, slot: null });
        continue;
      }
      const open = runs.find(r => r.operation === 'OPEN');
      const pendingOpen = open && !orcaLiquidityAttemptResolved(open.record);
      const status: OrcaPositionEntry['status'] = chain.exists ? BigInt(chain.position.liquidity) > 0n ? 'ACTIVE' : 'EMPTY'
        : pendingOpen ? 'OPEN_PENDING' : runs.some(r => r.operation === 'EXIT' && r.verdict === 'RECONCILED') ? 'CLOSED' : 'NOT_CREATED';
      result.push({ positionMint, runs: runs.map(r => ({ id: r.id, operation: r.operation, state: r.state, verdict: r.verdict, signature: r.signature })), status, liquidity: chain.exists ? chain.position.liquidity : null,
        tickLower: chain.exists ? chain.position.tickLowerIndex : null, tickUpper: chain.exists ? chain.position.tickUpperIndex : null,
        feeOwedA: chain.exists ? chain.position.feeOwedA : null, feeOwedB: chain.exists ? chain.position.feeOwedB : null, slot: chain.slot });
    }
    return result;
  }
  /** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: content-free outcomes of position management (an OPEN is not management; Devnet is outside the closed network set). */
  const managed = (outcome: LiquidityOutcome, operation: OrcaLiquidityOperation, reason: string | null = null) => {
    if (operation === 'OPEN') return;
    recordLiquidityOutcome({ outcome, protocol, network: profile.network, operation: operation === 'DECREASE_PARTIAL' ? 'DECREASE' : operation, code: reason,
      provenance: input.provenance === 'MOCKED' ? 'MOCKED' : 'PUBLIC_MAINNET' });
  };
  const lifecycleOf = async (owner: string, positionMint: string) => ({ positionMint, operations: await Promise.all((await readRegistry(owner))
    .filter(l => l.positionMint === positionMint).map(async l => { const r = await load(l.id);
      return { id: r.id, operation: r.operation, verdict: r.verdict, state: r.attempt?.state ?? null, signature: r.attempt?.signature ?? null }; })) });
  return {
    load, positions, executionEnabled: input.executionEnabled,
    async price() { return readSolanaLiquidityPrice(input.rpc, profile); },
    async inspect(owner: string, positionMint: string) { return inspectSolanaPosition(input.rpc, solanaAddress(owner), solanaAddress(positionMint), profile); },
    async simulate(workflowInput: unknown, ownerInput: string, request: { operation: OrcaLiquidityOperation; positionMint: string; partBps?: number }): Promise<SolanaLiquidityRecord> {
      const workflow = validateAuthoringWorkflow(workflowInput, createBaseSepoliaReviewContext());
      const owner = solanaAddress(ownerInput), positionMint = solanaAddress(request.positionMint);
      // This service's cluster only: a position on another cluster belongs to that cluster's service, storage and wallet chain.
      if (solanaLiquidityIntentProfile(workflow, owner, profile).profile.chain !== profile.chain) throw new Error('SOLANA_CLUSTER_UNSUPPORTED');
      const known = await positions(owner);
      if (request.operation === 'OPEN') {
        // HOTFIX-WORKFLOW-CONCURRENCY-001: an owner may hold any number of positions on the pool (Orca allows it); each OPEN is a new position
        // at its own fresh mint, whatever the state of the owner's other positions and their operations.
        if (known.some(p => p.positionMint === positionMint)) throw new Error('ORCA_POSITION_MINT_IN_USE');
      } else {
        const entry = known.find(p => p.positionMint === positionMint);
        if (entry) {
          if (entry.status === 'UNMANAGEABLE') throw new Error(entry.code ?? 'ORCA_POSITION_AUTHORITY_MISMATCH');
          if (entry.status === 'OPEN_PENDING') throw new Error(`${X}_OPEN_UNRESOLVED`);
          if (entry.status === 'CLOSED' || entry.status === 'NOT_CREATED') throw new Error('ORCA_POSITION_NOT_FOUND');
        } else {
          // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a position FloFi did not open is manageable only when the chain proves it (Whirlpools-owned position on
          // this cluster's verified pool; the owner's Token-2022 position token account holds exactly 1 with no delegate). Its verification refusals
          // (ORCA_POSITION_AUTHORITY_MISMATCH, ORCA_POSITION_POOL_MISMATCH, ORCA_POSITION_INVALID) pass through unchanged; a mint with no position
          // account behind it is no position at all and stays ORCA_POSITION_UNKNOWN. The engine verifies the same position again in simulation.
          let chain: Awaited<ReturnType<typeof inspectSolanaPosition>>;
          try { chain = await inspectSolanaPosition(input.rpc, owner, positionMint, profile); }
          catch (cause) { throw code(cause, '') === 'ORCA_POSITION_NOT_FOUND' ? new Error('ORCA_POSITION_UNKNOWN') : cause; }
          if (!chain.exists) throw new Error('ORCA_POSITION_UNKNOWN');
        }
      }
      let review: Awaited<ReturnType<typeof simulateSolanaLiquidity>>;
      try {
        review = await simulateSolanaLiquidity(profile, workflow, owner, { operation: request.operation, positionMint, ...request.partBps === undefined ? {} : { partBps: request.partBps } },
          input.rpc, now());
      } catch (cause) { managed('SIMULATION_REJECTED', request.operation, code(cause, `${X}_SIMULATION_FAILED`)); throw cause; }
      managed(request.operation === 'COLLECT' ? 'COLLECTION_PREPARED' : request.operation === 'DECREASE_PARTIAL' ? 'WITHDRAWAL_PREPARED' : 'EXIT_PREPARED', request.operation);
      const id = `${solanaLiquidityIdPrefix(review)}-` + randomBytes(16).toString('hex');
      return save({ ...createOrcaLiquidityRun(id, review, input.provenance), observations: [], evidence: null, error: null, evidenceClass: 'PUBLIC_READ_ONLY' });
    },
    async review(id: string, commitment: string, workflow: SemanticWorkflow): Promise<SolanaLiquidityRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      if (record.attempt || record.review.commitment !== commitment) throw new Error(`${X}_AUTHORIZATION_REPLACED`);
      assertSolanaLiquidityReview(record.review, workflow, record.review.owner, await blockHeight('confirmed'), now());
      return save({ ...record, authorization: commitment, error: null });
    }); },
    async invalidate(id: string): Promise<SolanaLiquidityRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: an edit after the run ended concerns the workflow's next Review, never this execution's outcome.
      // The authorization is always withdrawn; the review-required code is recorded only while the run is still pending.
      return record.authorization ? save({ ...record, authorization: null, ...record.verdict === 'PENDING' ? { error: `${X}_SEMANTIC_EDIT_REQUIRES_REVIEW` } : {} }) : record;
    }); },
    async begin(id: string, ownerInput: string, workflow: SemanticWorkflow) { return locked(idCheck(id), async () => {
      if (!input.executionEnabled) throw new Error(`${X}_EXECUTION_NOT_ENABLED`);
      const record = await load(id);
      if (record.authorization !== record.review.commitment) throw new Error(`${X}_REVIEW_REQUIRED`);
      if (record.attempt) throw new Error(`${X}_EXISTING_ATTEMPT_OBSERVE_ONLY`);
      const height = await blockHeight('confirmed');
      assertSolanaLiquidityReview(record.review, workflow, solanaAddress(ownerInput), height, now());
      // The owner's position registry is appended under a short exclusive section (no lease outlives this call).
      return locked('owner-' + record.review.owner, async () => {
        await claimTransaction('message', record.review.messageHash, id);
        // Position identity is durable before any signature exists.
        await appendRegistry(record.review.owner, { positionMint: record.positionMint, id, operation: record.operation });
        const prepared = await save({ ...record, ...prepareOrcaLiquidityAttempt(record, height), error: null }); // Durable BEFORE the wallet is asked to sign.
        return { record: prepared, unsignedTransaction: record.review.unsignedTransaction, walletChain: profile.walletChain, signers: record.review.signers };
      });
    }); },
    /** The wallet (or the client-side position key) never produced complete signed bytes: no transaction can exist. */
    async walletFailure(id: string, diagnostic: OrcaLiquidityWalletDiagnostic): Promise<SolanaLiquidityRecord> { return locked(idCheck(id), async () => {
      const record = await load(id);
      if (JSON.stringify(diagnostic).length > 16_384 || !new RegExp(`^${X}_[A-Z0-9_]{2,70}$`).test(diagnostic.code)) throw new Error(`${X}_DIAGNOSTIC_INVALID`);
      if (record.attempt && record.attempt.state !== 'PREPARED') throw new Error(`${X}_DIAGNOSTIC_NOT_PRE_SUBMISSION`);
      const cancelled = record.attempt ? orcaLiquidityTransition(record, 'CANCELLED') : record;
      // Telemetry carries a closed FloFi code, never the browser-reported diagnostic text (flofi-data-privacy #2).
      managed('WALLET_HANDOFF_FAILED', record.operation, `${X}_WALLET_NOT_SUBMITTED`);
      return save({ ...record, ...cancelled, authorization: null, notSubmitted: Boolean(record.attempt), walletDiagnostic: diagnostic, error: diagnostic.code, submissionError: diagnostic.code });
    }); },
    /** Verify the reviewed bytes (or a verified wallet guard) and every reviewed signature, persist both, then broadcast once. */
    async submit(id: string, signedTransaction: string): Promise<SolanaLiquidityRecord> { return locked(idCheck(id), async () => {
      assertExecutionEnabled();
      const record = await load(id);
      if (record.attempt?.state !== 'PREPARED' || record.authorization !== record.review.commitment) throw new Error(`${X}_WALLET_HANDOFF_NOT_AUTHORIZED`);
      let signed: SignedSolanaTransaction;
      try {
        // The reviewed bytes, or the reviewed bytes plus only verified Lighthouse assertions the wallet appended (HOTFIX-PHANTOM-LIGHTHOUSE-001).
        signed = verifySignedOrcaLiquidityTransaction(record.review, signedTransaction);
        if (now() >= Date.parse(record.review.expiresAt) || await blockHeight('confirmed') >= record.review.lastValidBlockHeight) throw new Error(`${X}_REVIEW_STALE`);
        await claimTransaction('signature', signed.signature, id);
      } catch (cause) {
        const failure = code(cause, `${X}_TRANSACTION_CHANGED`);
        // Gryloo never broadcasts unverified, mis-signed or stale bytes; the reviewed blockhash bounds any copy's validity.
        // The refusal keeps a description of what the wallet changed, so the owner sees the real reason; the bytes are not kept.
        let change: SolanaWalletChange | undefined;
        if (failure === `${X}_TRANSACTION_CHANGED`) try { change = describeSolanaWalletChange(record.review.message, signedTransaction); } catch { change = undefined; }
        return save({ ...record, ...orcaLiquidityTransition(record, 'CANCELLED'), authorization: null, notSubmitted: true, error: failure, submissionError: failure,
          walletDiagnostic: { stage: 'SIGN', code: failure, error: { message: failure }, ...change ? { change } : {} } });
      }
      const submitting = await save({ ...record, ...recordOrcaLiquiditySignature(record, signed), error: null });
      try {
        assertExecutionEnabled();
        const result = await input.rpc('sendTransaction', [signed.transaction, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 10 }]);
        if (result !== signed.signature) throw new Error(`${X}_SUBMISSION_RESULT_MISMATCH`);
        return save({ ...submitting, ...orcaLiquidityTransition(submitting, 'PENDING') });
      } catch (cause) {
        // The signature is already durable. Observation by signature resolves this; there is never a second transaction.
        return save({ ...submitting, ...orcaLiquidityTransition(submitting, 'SUBMISSION_RESULT_UNKNOWN'), error: `${X}_SUBMISSION_UNKNOWN_OBSERVE_EXISTING`,
          submissionError: code(cause, `${X}_RPC_SUBMISSION_FAILED`) });
      }
    }); },
    async observe(id: string): Promise<SolanaLiquidityRecord> { return locked(idCheck(id), async () => {
      let record = await load(id);
      const attempt = record.attempt;
      if (!attempt || record.verdict !== 'PENDING') return record;
      if (attempt.state === 'PREPARED') {
        const diagnostic: OrcaLiquidityWalletDiagnostic = { stage: 'SIGN', code: `${X}_WALLET_NOT_SUBMITTED`, error: { message: 'No signed transaction was returned before recovery.' } };
        return save({ ...record, ...orcaLiquidityTransition(record, 'CANCELLED'), authorization: null, notSubmitted: true, walletDiagnostic: diagnostic, error: diagnostic.code });
      }
      if (attempt.state === 'CANCELLED') return record;
      // Past this height an unseen transaction may have expired: MASTER-003 P03, only the chain's proof then says so (`provenSolanaDecision`).
      const finalizedHeight = await blockHeight('finalized');
      const observation = await reconcileOrcaLiquidityAttempt(record.review, attempt, input.rpc);
      const decision = await provenSolanaDecision(input.rpc, solanaSwapObservationDecision(observation.found, finalizedHeight, record.review.lastValidBlockHeight),
        { signature: attempt.signature, sinceSlot: record.review.simulationResult.slot, lastValidBlockHeight: record.review.lastValidBlockHeight });
      if (decision === 'WAIT') return save({ ...record, error: observation.reason === 'TRANSACTION_NOT_OBSERVED' ? `${X}_TRANSACTION_NOT_OBSERVED` : observation.reason });
      if (decision === 'EXPIRED') {
        let next: OrcaLiquidityRun<SolanaLiquidityReview> = record;
        if (attempt.state === 'SUBMITTING') next = orcaLiquidityTransition(next, 'SUBMISSION_RESULT_UNKNOWN');
        next = orcaLiquidityTransition(next, next.attempt!.state === 'PENDING' ? 'EXPIRED' : 'NOT_FOUND');
        return save({ ...record, ...next, verdict: 'NOT_EXECUTED', authorization: null, error: `${X}_TRANSACTION_EXPIRED_NOT_EXECUTED` });
      }
      if (['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN'].includes(attempt.state)) record = { ...record, ...orcaLiquidityTransition(record, 'PENDING') };
      if (observation.verdict === 'INCONCLUSIVE') return save({ ...record, error: observation.reason });
      const reconciled = observation.verdict === 'RECONCILED';
      const state = reconciled ? 'CONFIRMED' : observation.transactionFailed ? 'REVERTED' : 'RECONCILIATION_REQUIRED';
      const next = { ...record, ...orcaLiquidityTransition(record, state, { reconciled }), observations: [...record.observations, observation],
        verdict: reconciled ? 'RECONCILED' as const : 'DIVERGENT' as const, error: reconciled ? null : observation.reason };
      managed(reconciled ? 'RECONCILED' : 'RECONCILIATION_REQUIRED', record.operation, reconciled ? null : observation.reason);
      if (!reconciled) return save(next);
      const lifecycle = await lifecycleOf(record.review.owner, record.positionMint);
      return save({ ...next, evidence: buildOrcaLiquidityEvidence({ id: next.id, review: next.review, journal: next.journal, provenance: next.provenance,
        ownerInitiated: next.ownerInitiated, observation, lifecycle }) });
    }); },
    /** Restart recovery: every journal in the store, newest last (bounded). */
    async runIds(): Promise<string[]> {
      const prefix = protocol === 'METEORA' ? 'dlmmlp-' : 'orcalp-', names = await log.list(prefix, 1_000);
      return names.filter(n => n.startsWith(prefix) && /^[a-z]+-[a-f0-9]{32}\.jsonl$/.test(n)).map(n => n.slice(0, -6)).slice(0, 512);
    },
  };
}
type Service = ReturnType<typeof solanaLiquidityService>;
/** The same service, whose records are of one engine. */
type ServiceOf<R> = { [K in keyof Service]: Service[K] extends (...args: infer A) => Promise<infer V> ? (...args: A) => Promise<V extends SolanaLiquidityRecord ? R : V extends { record: SolanaLiquidityRecord } ? Omit<V, 'record'> & { record: R } : V> : Service[K] };
export type OrcaLiquidityService = ServiceOf<OrcaLiquidityRecord>;
export type SolanaLiquidityService = ServiceOf<SolanaLiquidityRecord>;
type ServiceInput = Omit<Parameters<typeof solanaLiquidityService>[0], 'profile'>;
/** The profile alone decides which engine a record can be of, and every record that is read is checked against it. */
export function createOrcaLiquidityService(input: ServiceInput & { profile?: OrcaLiquidityProfile }): OrcaLiquidityService;
export function createOrcaLiquidityService(input: ServiceInput & { profile: SolanaLiquidityProfile }): SolanaLiquidityService;
export function createOrcaLiquidityService(input: ServiceInput & { profile?: SolanaLiquidityProfile }): OrcaLiquidityService | SolanaLiquidityService { return solanaLiquidityService(input) as SolanaLiquidityService; }

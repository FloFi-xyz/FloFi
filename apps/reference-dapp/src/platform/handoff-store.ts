// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-MCP-002 → BUILD-DEVELOPER-001: durable approval handoffs on PostgreSQL — ONE model for every requester kind (migrations 0005
 * and 0006; the table keeps its historical name `mcp_handoffs`).
 *
 * A handoff is an external proposal waiting for its owner on FloFi. It carries no authority: the secret in its URL fragment only lets a
 * browser SEE the proposal; claiming it needs a proven wallet session, and everything after that is FloFi's existing flow (fresh
 * simulation, Strategy Manifest Review, explicit approval, the owner's wallet signature).
 *
 * The requester is generic: `(requester_kind, requester_ref)` is its isolation key. Every requester-scoped operation (lookup, approval
 * session, revocation, listing, the open-request cap and supersession) is limited to it; secret lookups can be limited to the requester
 * kinds of the link scheme that resolved the secret. An MCP requester keeps its account and grant (ref = account id).
 *
 * States move forward only (the database trigger enforces it): PENDING → CLAIMED → APPLIED; EXPIRED, SUPERSEDED, REVOKED and STALE are
 * terminal and never revive. Every transition is a compare-and-set inside one short transaction with a row lock. Expiry is applied
 * lazily, by whoever reads or writes the row next. Only keyed digests of secrets are ever written.
 */
import { recordBoundOrigins } from '../workflow-runs/execution-origins.ts';
import type { Database, Queryable, Row } from '@defi-workflow-engine/cloud-runtime';
import type { ExecutionPlan } from '../mcp/execution.ts';
import type { CloudRun } from '../server/flow-runtime.ts';
import type { SharedBitcoinBridgeFacts } from './bitcoin-bridge-receipt.ts';

/** BUILD-BITCOIN-WALLET-003: a reconciled native BTC transfer's evidence bundle, as its run record stores it (`transfer-service.ts`). */
export type SharedBitcoinEvidence = { readonly bundleHash: string;
  readonly bundle: { readonly environment: string; readonly outcome: string } & Readonly<Record<string, unknown>> };

// BUILD-AUTOMATION-001: AUTOMATION_RULE (migration 0010) — an owner's automation, proposing to that same owner.
// BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: EDITOR_SESSION (migration 0022) — the signed-in FloFi account handing its own Canvas workflow to
// the shared workflow-run flow; its handoffs can only be claimed by a wallet that account holds.
export const APPROVAL_REQUESTER_KINDS = Object.freeze(['MCP_ACCOUNT', 'DEVELOPER_PROJECT', 'CHANNEL_CONVERSATION', 'AUTOMATION_RULE', 'EDITOR_SESSION'] as const);
export type ApprovalRequesterKind = (typeof APPROVAL_REQUESTER_KINDS)[number];
/** A requester's isolation scope. For an MCP account, `ref` is its account id. */
export type RequesterScope = { readonly kind: ApprovalRequesterKind; readonly ref: string };
/** The persisted form of a requester ref (lower-case, so it also fits abuse-limit bucket names). */
export const REQUESTER_REF = /^[a-z][a-z0-9_.:-]{2,95}$/;
export type HandoffStatus = 'PENDING' | 'CLAIMED' | 'APPLIED' | 'EXPIRED' | 'SUPERSEDED' | 'REVOKED' | 'STALE';
export const TERMINAL: readonly HandoffStatus[] = Object.freeze(['EXPIRED', 'SUPERSEDED', 'REVOKED', 'STALE']);
export type WalletRef = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
export type HandoffRecord = {
  readonly handoffId: string;
  readonly requesterKind: ApprovalRequesterKind; readonly requesterRef: string;
  /** Immutable, non-secret facts the requester's claim policy may need; never shown to the owner or returned to the requester. */
  readonly requesterContext: Readonly<Record<string, unknown>>;
  /** MCP requesters only: the pseudonymous account (= requesterRef) and the OAuth grant that made the request; null otherwise. */
  readonly accountId: string | null; readonly grantId: string | null;
  /** The requester's client or application id, and the name the owner sees on /approve. */
  readonly clientId: string; readonly clientName: string;
  readonly strategy: unknown; readonly workflowHash: string; readonly engineVersion: string; readonly networkEnvironment: string;
  readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS'; readonly plan: ExecutionPlan; readonly status: HandoffStatus; readonly claimed: WalletRef | null;
  readonly shareStatus: boolean; readonly runIds: readonly string[]; readonly expiresAt: Date; readonly claimExpiresAt: Date | null; readonly claimedAt: Date | null;
  readonly appliedAt: Date | null; readonly endedAt: Date | null; readonly createdAt: Date; readonly signingExpiresAt: Date | null;
};
export type NewHandoff = Pick<HandoffRecord, 'handoffId' | 'clientId' | 'clientName' | 'strategy' | 'workflowHash' | 'engineVersion' | 'networkEnvironment' |
  'fundsClass' | 'plan' | 'expiresAt'> & {
  readonly requester: RequesterScope;
  /** MCP requesters: the OAuth grant (required); every other kind: null. */
  readonly grantId: string | null;
  readonly requesterContext: Readonly<Record<string, unknown>>;
  readonly secretDigest: Buffer;
};
/** How one requester kind's new handoffs interact with its open ones. */
export type HandoffCreateRules = { readonly maxPending: number; readonly supersedeSameWorkflow: boolean };
export type ClaimDecision = { readonly ok: true; readonly share: boolean } | { readonly ok: false; readonly code: string; readonly stale?: boolean };
export type ClaimResult = { readonly ok: true; readonly handoff: HandoffRecord } | { readonly ok: false; readonly code: string; readonly handoff: HandoffRecord | null };
/** Requester kinds a secret lookup is limited to (the resolving link scheme's kinds); omitted = any kind. */
type Kinds = readonly ApprovalRequesterKind[] | undefined;

export interface HandoffStore {
  /**
   * Creates a PENDING handoff for its requester: expires the requester's lapsed ones, supersedes its older PENDING handoffs of the same
   * workflow when the rules say so, and enforces the requester's open-request cap (`HANDOFF_PENDING_LIMIT`).
   */
  readonly create: (handoff: NewHandoff, now: Date, rules: HandoffCreateRules) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: 'HANDOFF_PENDING_LIMIT' | 'DEVELOPER_PROJECT_DISABLED' }>;
  /** One requester's handoff (never another requester's), with lazy expiry. */
  readonly forRequester: (handoffId: string, requester: RequesterScope, now: Date) => Promise<HandoffRecord | null>;
  /**
   * BUILD-FLOFI-PERFORMANCE-CORE-001: which of these requesters' own handoffs were APPLIED, by handoff id, in two statements instead of one locked
   * transaction each. As `forRequester` does, a lapsed one becomes EXPIRED. APPLIED never changes again, so the answer needs no lock.
   */
  readonly appliedFor: (items: readonly { readonly handoffId: string; readonly requester: RequesterScope }[], now: Date) => Promise<ReadonlyMap<string, HandoffRecord>>;
  /** Read-only recovery of an applied proposal, limited to its proven claimant and this tenant. Never a claim/session capability. */
  readonly forClaimant: (handoffId: string, wallet: WalletRef) => Promise<HandoffRecord | null>;
  /**
   * BUILD-CHAT-E2E-001: a multi-step (SEQUENTIAL) approval's record for its claimant, in any status: its workflow run outlives the claim
   * window. Read-only; every run operation still checks the run's own bound wallets.
   */
  readonly forRunOwner: (handoffId: string, wallet: WalletRef) => Promise<HandoffRecord | null>;
  /** The handoff a browser holds a secret for: the approval secret, or a live approval-session secret. */
  readonly bySecret: (digest: Buffer, now: Date, kinds?: Kinds) => Promise<HandoffRecord | null>;
  /**
   * Claims a PENDING handoff for a proven wallet (or re-opens the same wallet's live claim). `decide` re-verifies the proposal and the
   * requester's claim rules inside the lock; a stale proposal becomes STALE.
   */
  readonly claim: (digest: Buffer, wallet: WalletRef, now: Date, claimSeconds: number, decide: (handoff: HandoffRecord) => ClaimDecision, kinds?: Kinds) => Promise<ClaimResult>;
  /** The claimant applied the re-composed proposal into its FloFi workflow: CLAIMED → APPLIED. */
  readonly apply: (digest: Buffer, wallet: WalletRef, now: Date, kinds?: Kinds) => Promise<ClaimResult>;
  /** The requester withdraws a handoff that is not yet applied: PENDING/CLAIMED → REVOKED. */
  readonly revokeForRequester: (handoffId: string, requester: RequesterScope, now: Date, /** BUILD-FLOFI-UFA-004: only while no workflow run exists for it, decided with its row locked. One that has a run is returned as it is. */ options?: { readonly unstarted?: boolean }) => Promise<HandoffRecord | null>;
  /** A fresh approval-session secret digest for an open handoff of this requester (replaces the previous one). */
  readonly openSession: (handoffId: string, requester: RequesterScope, digest: Buffer, expiresAt: Date, now: Date) => Promise<HandoffRecord | null>;
  /**
   * A shared native Bitcoin transfer run bound to this applied handoff (its Review names the handoff), with its evidence. BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION:
   * for a Bitcoin-origin conversion (`btcx-`), also `bridge`: the allowlisted receipt facts of its record (`bitcoin-bridge-receipt.ts`).
   */
  readonly sharedBitcoinRun?: (handoffId: string, runId: string) => Promise<{ run: CloudRun; owner: string; evidence: SharedBitcoinEvidence | null;
    bridge?: SharedBitcoinBridgeFacts | null; /** The run whose fee this one raises (BUILD-BITCOIN-WALLET-005): another version of the same payment. */ recoveryOf?: string | null } | null>;
  /** Records runs started from this handoff by its claimant (bounded list). */
  readonly bindRuns: (handoffId: string, runIds: readonly string[]) => Promise<void>;
  /** The claimant's choice to share run status with the requester. */
  readonly setSharing: (digest: Buffer, wallet: WalletRef, share: boolean, now: Date, kinds?: Kinds) => Promise<HandoffRecord | null>;
  readonly setLiveDeveloperSharing: (handoffId: string, wallet: WalletRef, share: boolean) => Promise<HandoffRecord | null>;
  readonly setAppliedMcpSharing: (handoffId: string, accountId: string | null, wallet: WalletRef, share: boolean) => Promise<HandoffRecord | null>;
  /** One requester's handoffs, newest first. */
  readonly listForRequester: (requester: RequesterScope, now: Date, limit: number) => Promise<readonly HandoffRecord[]>;
  /** BUILD-MCP-002 forms, kept for its callers: the requester is the MCP account. */
  readonly forAccount: (handoffId: string, accountId: string, now: Date) => Promise<HandoffRecord | null>;
  readonly revoke: (handoffId: string, accountId: string, now: Date) => Promise<HandoffRecord | null>;
  readonly listForAccount: (accountId: string, now: Date, limit: number) => Promise<readonly HandoffRecord[]>;
  readonly purge: (now: Date) => Promise<void>;
}

const date = (value: unknown) => value instanceof Date ? value : new Date(String(value));
const maybeDate = (value: unknown) => value === null || value === undefined ? null : date(value);
const mcpAccount = (accountId: string): RequesterScope => ({ kind: 'MCP_ACCOUNT', ref: accountId });
function recordOf(row: Row): HandoffRecord {
  return { handoffId: String(row.handoff_id), requesterKind: row.requester_kind as ApprovalRequesterKind, requesterRef: String(row.requester_ref),
    requesterContext: (row.requester_context ?? {}) as Record<string, unknown>,
    accountId: row.account_id === null ? null : String(row.account_id), grantId: row.grant_id === null ? null : String(row.grant_id), clientId: String(row.client_id),
    clientName: String(row.client_name), strategy: row.strategy, workflowHash: String(row.workflow_hash), engineVersion: String(row.engine_version),
    networkEnvironment: String(row.network_environment), fundsClass: row.funds_class as HandoffRecord['fundsClass'], plan: row.plan as ExecutionPlan,
    status: row.status as HandoffStatus, claimed: row.claimed_address ? { namespace: row.claimed_namespace as WalletRef['namespace'], address: String(row.claimed_address) } : null,
    shareStatus: row.share_status === true, runIds: (row.run_ids as string[] | null ?? []).map(String), expiresAt: date(row.expires_at),
    claimExpiresAt: maybeDate(row.claim_expires_at), claimedAt: maybeDate(row.claimed_at), appliedAt: maybeDate(row.applied_at), endedAt: maybeDate(row.ended_at),
    createdAt: date(row.created_at), signingExpiresAt: maybeDate(row.signing_expires_at) };
}
/** The status a row has at `now`: PENDING past its expiry, or CLAIMED past its claim window, is EXPIRED. */
const lapsed = (h: HandoffRecord, now: Date) => h.status === 'PENDING' && h.expiresAt <= now || h.status === 'CLAIMED' && (h.claimExpiresAt ?? now) <= now;
async function expireIfLapsed(tx: Queryable, tenantId: string, h: HandoffRecord, now: Date): Promise<HandoffRecord> {
  if (!lapsed(h, now)) return h;
  await tx.query(`UPDATE mcp_handoffs SET status = 'EXPIRED', ended_at = $3 WHERE tenant_id = $1 AND handoff_id = $2 AND status IN ('PENDING', 'CLAIMED')`, [tenantId, h.handoffId, now]);
  return { ...h, status: 'EXPIRED', endedAt: now };
}
const sameWallet = (a: WalletRef | null, b: WalletRef) => a !== null && a.namespace === b.namespace && a.address === b.address;
const BY_DIGEST = `SELECT * FROM mcp_handoffs WHERE tenant_id = $1 AND (secret_digest = $2 OR (signing_digest = $2 AND signing_expires_at > $3))
  AND ($4::text[] IS NULL OR requester_kind = ANY($4::text[])) FOR UPDATE`;
const SCOPED = 'tenant_id = $1 AND handoff_id = $2 AND requester_kind = $3 AND requester_ref = $4';
const kindsOf = (kinds: Kinds) => kinds === undefined ? null : [...kinds];

export function createPgHandoffStore(db: Database, tenantId: string): HandoffStore {
  const locked = async (tx: Queryable, digest: Buffer, now: Date, kinds: Kinds) => {
    const row = (await tx.query(BY_DIGEST, [tenantId, digest, now, kindsOf(kinds)])).rows[0];
    return row ? expireIfLapsed(tx, tenantId, recordOf(row), now) : null;
  };
  const scoped = async (tx: Queryable, handoffId: string, requester: RequesterScope, now: Date) => {
    const row = (await tx.query(`SELECT * FROM mcp_handoffs WHERE ${SCOPED} FOR UPDATE`, [tenantId, handoffId, requester.kind, requester.ref])).rows[0];
    return row ? expireIfLapsed(tx, tenantId, recordOf(row), now) : null;
  };
  const forRequester: HandoffStore['forRequester'] = (handoffId, requester, now) => db.transaction(tx => scoped(tx, handoffId, requester, now));
  const revokeForRequester: HandoffStore['revokeForRequester'] = (handoffId, requester, now, options) => db.transaction(async tx => {
    // The run is looked for after the row's lock was waited for: it must be seen even with another session default.
    if (options?.unstarted) await tx.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    const h = await scoped(tx, handoffId, requester, now);
    if (!h) return null;
    if (h.status !== 'PENDING' && h.status !== 'CLAIMED') return h;
    if (options?.unstarted && (await tx.query('SELECT 1 FROM workflow_runs WHERE tenant_id = $1 AND handoff_id = $2', [tenantId, handoffId])).rows.length) return h;
    await tx.query(`UPDATE mcp_handoffs SET status = 'REVOKED', ended_at = $3 WHERE tenant_id = $1 AND handoff_id = $2`, [tenantId, handoffId, now]);
    return { ...h, status: 'REVOKED', endedAt: now };
  });
  const listForRequester: HandoffStore['listForRequester'] = async (requester, now, limit) => {
    const rows = (await db.query(`SELECT * FROM mcp_handoffs WHERE tenant_id = $1 AND requester_kind = $2 AND requester_ref = $3 ORDER BY created_at DESC LIMIT $4`,
      [tenantId, requester.kind, requester.ref, limit])).rows;
    return rows.map(recordOf).map(h => lapsed(h, now) ? { ...h, status: 'EXPIRED' as const } : h);
  };
  return {
    create: (h, now, rules) => db.transaction(async tx => {
      const mcp = h.requester.kind === 'MCP_ACCOUNT';
      if (h.requester.kind === 'DEVELOPER_PROJECT') {
        const projectId = h.requester.ref.split('.')[0];
        const project = await tx.query("SELECT 1 FROM developer_projects WHERE tenant_id=$1 AND project_id=$2 AND status='ACTIVE' FOR SHARE", [tenantId, projectId]);
        if (!project.rowCount) return { ok: false, code: 'DEVELOPER_PROJECT_DISABLED' } as const;
      }
      // Serialize one requester's handoff creation so its cap and supersession are exact (any requester kind, row or not).
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`flofi.handoff/${tenantId}/${h.requester.kind}/${h.requester.ref}`]);
      await tx.query(`UPDATE mcp_handoffs SET status = 'EXPIRED', ended_at = $4 WHERE tenant_id = $1 AND requester_kind = $2 AND requester_ref = $3
        AND ((status = 'PENDING' AND expires_at <= $4) OR (status = 'CLAIMED' AND claim_expires_at <= $4))`, [tenantId, h.requester.kind, h.requester.ref, now]);
      if (rules.supersedeSameWorkflow) await tx.query(`UPDATE mcp_handoffs SET status = 'SUPERSEDED', ended_at = $5 WHERE tenant_id = $1 AND requester_kind = $2
        AND requester_ref = $3 AND workflow_hash = $4 AND status = 'PENDING'`, [tenantId, h.requester.kind, h.requester.ref, h.workflowHash, now]);
      // Waiting for the owner: unclaimed handoffs, and claimed ones whose workflow run has not ended (a claimed handoff whose run completed,
      // failed, was cancelled or expired waits for nobody; P0: an Editor Authorize that ended its run before the wallet was asked).
      const pending = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM mcp_handoffs h WHERE h.tenant_id = $1 AND h.requester_kind = $2 AND h.requester_ref = $3
        AND (h.status = 'PENDING' OR (h.status = 'CLAIMED' AND NOT EXISTS (SELECT 1 FROM workflow_runs r WHERE r.tenant_id = h.tenant_id
          AND r.handoff_id = h.handoff_id AND r.state IN ('COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED'))))`, [tenantId, h.requester.kind, h.requester.ref])).rows[0]!.n;
      if (pending >= rules.maxPending) return { ok: false, code: 'HANDOFF_PENDING_LIMIT' } as const;
      await tx.query(`INSERT INTO mcp_handoffs (tenant_id, handoff_id, requester_kind, requester_id, requester_context, account_id, grant_id, client_id, client_name,
        secret_digest, strategy, workflow_hash, engine_version, network_environment, funds_class, plan, status, expires_at, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'PENDING', $17, $18, $18)`,
      [tenantId, h.handoffId, h.requester.kind, mcp ? null : h.requester.ref, JSON.stringify(h.requesterContext), mcp ? h.requester.ref : null, h.grantId,
        h.clientId, h.clientName, h.secretDigest, JSON.stringify(h.strategy), h.workflowHash, h.engineVersion, h.networkEnvironment, h.fundsClass,
        JSON.stringify(h.plan), h.expiresAt, now]);
      return { ok: true } as const;
    }),
    forRequester,
    async appliedFor(items, now) {
      if (!items.length) return new Map();
      const values = [tenantId, items.map(item => item.handoffId), items.map(item => item.requester.kind), items.map(item => item.requester.ref)];
      const own = `tenant_id = $1 AND (handoff_id, requester_kind, requester_ref) IN (SELECT * FROM unnest($2::text[], $3::text[], $4::text[]))`;
      await db.query(`UPDATE mcp_handoffs SET status = 'EXPIRED', ended_at = $5 WHERE ${own}
        AND (status = 'PENDING' AND expires_at <= $5 OR status = 'CLAIMED' AND coalesce(claim_expires_at, $5) <= $5)`, [...values, now]);
      const { rows } = await db.query(`SELECT * FROM mcp_handoffs WHERE ${own} AND status = 'APPLIED'`, values);
      return new Map(rows.map(recordOf).map(h => [h.handoffId, h]));
    },
    forClaimant: async (handoffId, wallet) => {
      const row = (await db.query(`SELECT * FROM mcp_handoffs WHERE tenant_id = $1 AND handoff_id = $2
        AND claimed_namespace = $3 AND claimed_address = $4 AND status = 'APPLIED'`, [tenantId, handoffId, wallet.namespace, wallet.address])).rows[0];
      return row ? recordOf(row) : null;
    },
    forRunOwner: async (handoffId, wallet) => {
      const row = (await db.query(`SELECT * FROM mcp_handoffs WHERE tenant_id = $1 AND handoff_id = $2 AND claimed_namespace = $3 AND claimed_address = $4
        AND plan->>'kind' = 'SEQUENTIAL'`, [tenantId, handoffId, wallet.namespace, wallet.address])).rows[0];
      return row ? recordOf(row) : null;
    },
    bySecret: (digest, now, kinds) => db.transaction(tx => locked(tx, digest, now, kinds)),
    claim: (digest, wallet, now, claimSeconds, decide, kinds) => db.transaction(async tx => {
      const h = await locked(tx, digest, now, kinds);
      if (!h) return { ok: false, code: 'HANDOFF_NOT_FOUND', handoff: null };
      if (h.status === 'CLAIMED' || h.status === 'APPLIED') {
        // The same wallet re-opening its own claim (a reload) is idempotent; anyone else is refused.
        return sameWallet(h.claimed, wallet) ? { ok: true, handoff: h } : { ok: false, code: 'HANDOFF_ALREADY_CLAIMED', handoff: null };
      }
      if (h.status !== 'PENDING') return { ok: false, code: `HANDOFF_${h.status}`, handoff: h };
      const decision = decide(h);
      if (!decision.ok) {
        if (decision.stale) {
          await tx.query(`UPDATE mcp_handoffs SET status = 'STALE', ended_at = $3 WHERE tenant_id = $1 AND handoff_id = $2`, [tenantId, h.handoffId, now]);
          return { ok: false, code: 'HANDOFF_STALE', handoff: { ...h, status: 'STALE', endedAt: now } };
        }
        return { ok: false, code: decision.code, handoff: h };
      }
      const claimExpiresAt = new Date(now.getTime() + claimSeconds * 1000);
      await tx.query(`UPDATE mcp_handoffs SET status = 'CLAIMED', claimed_namespace = $3, claimed_address = $4, claimed_at = $5, claim_expires_at = $6, share_status = $7
        WHERE tenant_id = $1 AND handoff_id = $2 AND status = 'PENDING'`, [tenantId, h.handoffId, wallet.namespace, wallet.address, now, claimExpiresAt, decision.share]);
      return { ok: true, handoff: { ...h, status: 'CLAIMED', claimed: wallet, claimedAt: now, claimExpiresAt, shareStatus: decision.share } };
    }),
    apply: (digest, wallet, now, kinds) => db.transaction(async tx => {
      const h = await locked(tx, digest, now, kinds);
      if (!h || !sameWallet(h.claimed, wallet)) return { ok: false, code: 'HANDOFF_NOT_FOUND', handoff: null };
      if (h.status === 'APPLIED') return { ok: true, handoff: h };
      if (h.status !== 'CLAIMED') return { ok: false, code: `HANDOFF_${h.status}`, handoff: h };
      await tx.query(`UPDATE mcp_handoffs SET status = 'APPLIED', applied_at = $3, signing_digest = NULL, signing_expires_at = NULL
        WHERE tenant_id = $1 AND handoff_id = $2 AND status = 'CLAIMED'`, [tenantId, h.handoffId, now]);
      return { ok: true, handoff: { ...h, status: 'APPLIED', appliedAt: now, signingExpiresAt: null } };
    }),
    revokeForRequester,
    openSession: (handoffId, requester, digest, expiresAt, now) => db.transaction(async tx => {
      const h = await scoped(tx, handoffId, requester, now);
      if (!h) return null;
      if (h.status !== 'PENDING' && h.status !== 'CLAIMED') return h;
      await tx.query('UPDATE mcp_handoffs SET signing_digest = $3, signing_expires_at = $4 WHERE tenant_id = $1 AND handoff_id = $2', [tenantId, handoffId, digest, expiresAt]);
      return { ...h, signingExpiresAt: expiresAt };
    }),
    // No wallet projection exists for BTC. Require both the server-bound run id and the immutable approval id in its Review.
    async sharedBitcoinRun(handoffId, runId) {
      const row = (await db.query<{ status: string; provenance: string; error_code: string | null; needs_observation: boolean;
        attention_required: boolean; has_evidence: boolean; created_at: Date; updated_at: Date; owner: string;
        evidence: SharedBitcoinEvidence | null; bridge: SharedBitcoinBridgeFacts | null; recovery_of: string | null }>(`
        SELECT r.status, r.provenance, r.error_code, r.needs_observation, r.attention_required, r.has_evidence, r.created_at, r.updated_at,
          data.record #>> '{review,owner}' AS owner, data.record->'evidence' AS evidence,
          CASE WHEN data.record #>> '{review,recovery,kind}' = 'RBF' THEN data.record #>> '{review,recovery,of}' END AS recovery_of,
          CASE WHEN data.record->>'format' = 'flofi.bitcoin-bridge-run.v1' THEN jsonb_build_object('status', data.record->'status',
            'verdict', data.record->'verdict', 'submittedAt', data.record->'submittedAt', 'destination', data.record #> '{review,destination}',
            'recipient', data.record #> '{review,recipient}', 'amountSats', data.record #> '{review,amountSats}', 'output', data.record #> '{review,output}',
            'expectedOutput', data.record #> '{review,expectedOutput}', 'minimumOutput', data.record #> '{review,minimumOutput}',
            'providerFees', data.record #> '{review,providerFees}', 'deposit', jsonb_build_object('transferId', data.record #> '{review,deposit,transferId}',
              'orderId', data.record #> '{review,deposit,orderId}',
              'txid', data.record #> '{review,deposit,txid}', 'networkFeeSats', data.record #> '{review,deposit,networkFeeSats}',
              'debitSats', data.record #> '{review,deposit,debitSats}'),
            'source', data.record->'source', 'delivery', data.record->'destination', 'refund', data.record->'refund') END AS bridge
        FROM mcp_handoffs h JOIN execution_runs r ON r.tenant_id=h.tenant_id AND r.run_id=ANY(h.run_ids)
        JOIN LATERAL (SELECT split_part(convert_from(bytes,'UTF8'), E'\\n', 1)::jsonb AS record FROM execution_log_segments
          WHERE tenant_id=r.tenant_id AND namespace=r.namespace AND name=r.log_name ORDER BY seq DESC LIMIT 1) data ON true
        WHERE h.tenant_id=$1 AND h.handoff_id=$2 AND h.status='APPLIED' AND (h.share_status OR (h.requester_kind='AUTOMATION_RULE'
            AND h.claimed_address=h.requester_context #>> '{owner,address}' AND h.claimed_namespace=h.requester_context #>> '{owner,namespace}'
            AND data.record->>'account'=h.requester_context->>'bitcoinAccount' AND data.record #>> '{review,owner}'=h.requester_context->>'bitcoinSource'))
          AND h.plan->>'flow'='bitcoin-transfer'
          AND r.flow='bitcoin-transfer' AND r.run_id=$3 AND data.record #>> '{review,handoffId}'=h.handoff_id
          AND data.record->>'id'=r.run_id`, [tenantId, handoffId, runId])).rows[0];
      if (!row) return null;
      return { owner: row.owner, evidence: row.evidence, ...row.bridge ? { bridge: row.bridge } : {}, ...row.recovery_of ? { recoveryOf: row.recovery_of } : {}, run: { runId, workflowId: runId, flow: 'bitcoin-transfer', status: row.status,
        provenance: row.provenance, ownerAccount: null, errorCode: row.error_code, needsObservation: row.needs_observation,
        attentionRequired: row.attention_required, hasEvidence: row.has_evidence, createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(), attempts: [] } };
    },
    async bindRuns(handoffId, runIds) {
      const bound = await db.query<{ requester_kind: string; client_id: string; run_ids: string[] }>(`UPDATE mcp_handoffs
        SET run_ids = (SELECT array_agg(DISTINCT r ORDER BY r) FROM unnest(run_ids || $3::text[]) AS r)
        WHERE tenant_id = $1 AND handoff_id = $2 AND status = 'APPLIED' AND cardinality(run_ids || $3::text[]) <= 16
          AND (requester_kind <> 'AUTOMATION_RULE' OR requester_context->>'tracksSettlement' IS DISTINCT FROM 'true' OR cardinality(run_ids)=0 OR $3::text[] <@ run_ids)
        RETURNING requester_kind, client_id, run_ids`, [tenantId, handoffId, [...runIds]]);
      // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: a run signed through this approval starts from the approval's channel (0037; first record
      // wins, so a run the web app created keeps its own origin). Best effort: the binding above never depends on it.
      const row = bound.rows[0];
      if (row) await recordBoundOrigins(db, tenantId, runIds.filter(id => row.run_ids.includes(id)), { kind: row.requester_kind, clientId: row.client_id });
    },
    setSharing: (digest, wallet, share, now, kinds) => db.transaction(async tx => {
      const h = await locked(tx, digest, now, kinds);
      if (!h || !sameWallet(h.claimed, wallet) || (h.status !== 'CLAIMED' && h.status !== 'APPLIED')) return null;
      if (h.requesterKind === 'MCP_ACCOUNT' && h.status !== 'CLAIMED') return null;
      await tx.query('UPDATE mcp_handoffs SET share_status = $3 WHERE tenant_id = $1 AND handoff_id = $2', [tenantId, h.handoffId, share]);
      return { ...h, shareStatus: share };
    }),
    async setLiveDeveloperSharing(handoffId, wallet, share) {
      const row = (await db.query(`UPDATE mcp_handoffs SET share_status=$5
        WHERE tenant_id=$1 AND handoff_id=$2 AND claimed_namespace=$3 AND claimed_address=$4
          AND status='APPLIED' AND requester_kind='DEVELOPER_PROJECT' AND requester_ref LIKE '%.production'
        RETURNING *`, [tenantId, handoffId, wallet.namespace, wallet.address, share])).rows[0];
      return row ? recordOf(row) : null;
    },
    async setAppliedMcpSharing(handoffId, accountId, wallet, share) {
      const row = (await db.query(`UPDATE mcp_handoffs SET share_status=$6
        WHERE tenant_id=$1 AND handoff_id=$2 AND requester_kind='MCP_ACCOUNT' AND (NOT $6::boolean OR requester_ref=$3)
          AND claimed_namespace=$4 AND claimed_address=$5 AND status='APPLIED'
        RETURNING *`, [tenantId, handoffId, accountId, wallet.namespace, wallet.address, share])).rows[0];
      return row ? recordOf(row) : null;
    },
    listForRequester,
    forAccount: (handoffId, accountId, now) => forRequester(handoffId, mcpAccount(accountId), now),
    revoke: (handoffId, accountId, now) => revokeForRequester(handoffId, mcpAccount(accountId), now),
    listForAccount: (accountId, now, limit) => listForRequester(mcpAccount(accountId), now, limit),
    async purge(now) {
      await db.query('DELETE FROM mcp_handoffs WHERE tenant_id = $1 AND created_at < $2', [tenantId, new Date(now.getTime() - 30 * 86_400_000)]);
    },
  };
}

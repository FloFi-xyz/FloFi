// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-E2E-001: durable workflow runs on PostgreSQL (migration 0015). Concurrency comes from the database, never process memory:
 *
 *   - a run is created once per approval handoff (`UNIQUE (tenant_id, handoff_id)`), so a repeated claim finds the same run;
 *   - every run and step transition is a compare-and-set (run: version + allowed source states; step: allowed source states), and the
 *     triggers of 0015 refuse any backwards move, any change of a bound fact and any deletion;
 *   - choosing the mode is one transaction under the run's row lock: confirm-each-step revokes any unsigned delegated authorization of the
 *     run in the same transaction; a delegated activation (inside the delegation store's own transaction) requires the run still PENDING;
 *   - advancing is a deduplicated durable work item (`workflow-run.advance`, one open item per run).
 *
 * Every query names the tenant; owner reads name the owner too. Nothing stored here is key material, calldata or a signature.
 */
import { CERTIFIED_FORWARD_MIGRATIONS, SHIPPED_MIGRATIONS, type Database, type Queryable, type Row } from '@defi-workflow-engine/cloud-runtime';
import type { StrategyInput, StrategySpec } from '../engine/strategy-spec';
import type { ApprovalRequesterKind, RequesterScope, WalletRef } from '../platform/handoff-store.ts';
import { CLOSED_BATCH_RETRY_MS, CLOSED_BATCH_WATCH_MS, ADVANCE_REARM_COOLDOWN_MS, OWNER_STEP_EXPIRY_GRACE_MS, CIRCLE_OPERATION_NOT_INCLUDED, WALLET_BATCH_ANSWER_RECOVERED, WALLET_BATCH_NOT_EXECUTED, WALLET_BATCH_OUTCOME_UNKNOWN, WALLET_REQUEST_REJECTED, WORKFLOW_RUN_ADVANCE_KIND, canEndWorkflow, groupInFlight, walletBatchUnanswered, type RunMode,
  type RunState, type StepState } from './state-machine.ts';
import type { ExecutionGroup, GroupStrategy, SigningTime } from './execution-groups.ts';
import { plannedGroupCode } from './owner-step-circle.ts';
import { AUTHORIZATION_BOUND, AUTHORIZATION_RENEWED } from './run-authorization.ts';
import { automationFirstStepClosed, automationRequestRefusal, takeUpAutomation } from './automation-gate.ts';
import type { AfterClose } from '../user-funded/groups.ts';
import type { TokenFeePaid } from '../user-funded/gas-payer.ts';
import type { StepCredit } from '../domain/delivery-credit.ts';
import { revenueOriginsActive, type ExecutionOrigin } from './execution-origins.ts';
import { feeAuthorizationsActive, loadFeeAuthorization, recordFeeAuthorization } from '../platform-fee/authorization.ts';
import type { FeeBasis } from '../platform-fee/principal';

export type WalletSet = Readonly<Partial<Record<WalletRef['namespace'], string>>>;
/** How a bound step's amount was resolved (native units of `asset`). */
export type BoundResolution = { readonly amountFrom: number; readonly asset: { readonly chainId: string; readonly address: string; readonly decimals: number };
  readonly cap: string; readonly received: string; readonly used: string;
  /** Position inputs can be funded by two distinct reconciled producer assets. */ readonly additional?: readonly BoundResolution[] };
/** Public reconciled facts of one step (never calldata, keys or signatures). */
export type StepOutcome = {
  /** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: USER_FUNDED_GROUP — the step ran inside an owner-authorized execution group (`executionId` = `<run>:g<k>`). */
  readonly kind: 'OWNER_RUN' | 'DELEGATED_STEP' | 'USER_FUNDED_GROUP'; readonly executionId: string; readonly flow: string | null; readonly status: string;
  readonly provenance?: string;
  readonly transactions: readonly { readonly chain: string; readonly hash: string }[];
  readonly evidence: { readonly environment: string; readonly outcome: string; readonly bundleHash: string | null } | null;
  readonly spent: readonly { readonly asset: string; readonly amount: string }[];
  readonly received: readonly import('./received-amounts.ts').FlowAmount[];
  readonly observedAt: string;
  /**
   * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: what a bridge that is not reconciled yet delivered, and what the next step may count on (`domain/delivery-credit.ts`). Only an UNCERTAIN step has
   * one, and only `funding.ts` reads it: `received` stays empty until the bridge reconciles.
   */
  readonly credit?: StepCredit;
  /** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: network fees actually paid for the group this step ran in, and by whom (always the owner's wallet). */
  readonly gasPaid?: { readonly payer: string; readonly amount: string; readonly unit: 'wei' | 'lamports'; readonly source: string; readonly group: number;
    /** ADR-0010: the payer fronted the native fee and the OWNER paid it back in a token (proven from the same receipt). */
    readonly paidInToken?: TokenFeePaid };
  /** BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the user-funded group's FloFi fee legs as its own reconciliation proved them (never an estimate). */
  readonly platformFee?: Omit<import('../user-funded/evm-reconcile.ts').PlatformFeeProof, 'legs'> & { readonly chain?: string;
    readonly legs: readonly { readonly token: string | null; readonly amount: string; readonly decimals?: number }[] } };
export type OwnerStepOutcome = StepOutcome & { readonly kind: 'OWNER_RUN'; readonly flow: string };
export const OWNER_EXECUTION_CLAIMED = 'WORKFLOW_STEP_EXECUTION_ALREADY_CLAIMED';
/** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: one execution group of a USER_FUNDED run (migration 0023). */
export const GROUP_STATES = ['PLANNED', 'PREPARED', 'AUTHORIZED', 'SUBMITTED', 'RECONCILED', 'FAILED', 'UNCERTAIN', 'BLOCKED', 'SKIPPED', 'EXPIRED'] as const;
export type GroupState = (typeof GROUP_STATES)[number];
export type GroupRecord = {
  readonly runId: string; readonly groupIndex: number; readonly namespace: 'eip155' | 'solana'; readonly chain: string; readonly feePayer: string;
  readonly stepFrom: number; readonly stepTo: number; readonly strategy: GroupStrategy; readonly signing: SigningTime; readonly awaitsDelivery: number | null;
  readonly state: GroupState; readonly prepared: Readonly<Record<string, unknown>> | null; readonly authorization: Readonly<Record<string, unknown>> | null;
  readonly submission: Readonly<Record<string, unknown>> | null; readonly outcome: Readonly<Record<string, unknown>> | null; readonly code: string | null;
  readonly validUntil: Date | null; readonly version: number; readonly updatedAt: Date;
  /** Read only: a closed wallet batch the chain has since proven never ran (`settleClosedBatch`). */ readonly neverRan?: true };
export type GroupPatch = { readonly strategy?: GroupStrategy; readonly signing?: SigningTime; readonly prepared?: Readonly<Record<string, unknown>> | null;
  readonly authorization?: Readonly<Record<string, unknown>> | null; readonly submission?: Readonly<Record<string, unknown>>; readonly outcome?: Readonly<Record<string, unknown>>;
  readonly code?: string | null; readonly validUntil?: Date | null };
export type RunRecord = {
  readonly runId: string; readonly handoffId: string; readonly requester: RequesterScope; readonly owner: WalletRef; readonly wallets: WalletSet;
  readonly strategy: StrategyInput; readonly workflowHash: string; readonly engineVersion: string; readonly stepCount: number; readonly mode: RunMode | null;
  readonly state: RunState; readonly currentStep: number; readonly authorizationId: string | null; readonly code: string | null; readonly completedAt: Date | null;
  readonly expiresAt: Date; readonly version: number; readonly createdAt: Date; readonly updatedAt: Date };
export type RunStepRecord = {
  readonly runId: string; readonly stepIndex: number; readonly state: StepState; readonly flow: string | null; readonly strategy: StrategySpec | null;
  readonly workflowHash: string | null; readonly bound: BoundResolution | null; readonly claimedAt: Date | null; readonly outcome: StepOutcome | null;
  readonly code: string | null; readonly version: number; readonly updatedAt: Date };
export type RunEvent = { readonly stepIndex: number | null; readonly kind: string; readonly code: string | null; readonly detail: Readonly<Record<string, unknown>> | null; readonly at: Date };
export type NewRun = { readonly runId: string; readonly handoffId: string; readonly requester: RequesterScope; readonly owner: WalletRef; readonly wallets: WalletSet;
  readonly strategy: StrategyInput; readonly workflowHash: string; readonly engineVersion: string; readonly stepCount: number; readonly expiresAt: Date;
  /** BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: the channel the run started from (its handoff's requester), recorded once with the run (0037). */
  readonly origin?: ExecutionOrigin;
  /** The closed code of the server-side record that origin came from (default: the approval's requester). */
  readonly originEvidence?: string;
  /** BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion): the platform fee basis the approved Review disclosed (0038), recorded with the run. */
  readonly feeBasis?: FeeBasis };
export type RunPatch = { readonly currentStep?: number; readonly mode?: RunMode; readonly authorizationId?: string; readonly code?: string | null; readonly completedAt?: Date };
export type StepPatch = { readonly flow?: string; readonly strategy?: StrategySpec; readonly workflowHash?: string; readonly bound?: BoundResolution;
  readonly claimedAt?: Date; readonly outcome?: StepOutcome; readonly code?: string | null };

const date = (v: unknown) => v instanceof Date ? v : new Date(String(v));
const maybeDate = (v: unknown) => v === null || v === undefined ? null : date(v);
const str = (v: unknown) => v === null || v === undefined ? null : String(v);
const json = (v: unknown) => v === null || v === undefined ? null : JSON.stringify(v, (_k, x: unknown) => typeof x === 'bigint' ? x.toString() : x);
const refuse = (code: string): never => { throw new Error(code); };

const runOf = (r: Row): RunRecord => ({ runId: String(r.run_id), handoffId: String(r.handoff_id),
  requester: { kind: r.requester_kind as ApprovalRequesterKind, ref: String(r.requester_ref) },
  owner: { namespace: r.owner_namespace as WalletRef['namespace'], address: String(r.owner_account) }, wallets: (r.wallets ?? {}) as WalletSet,
  strategy: r.strategy as StrategyInput, workflowHash: String(r.workflow_hash), engineVersion: String(r.engine_version), stepCount: Number(r.step_count),
  mode: (r.mode ?? null) as RunMode | null, state: r.state as RunState, currentStep: Number(r.current_step), authorizationId: str(r.authorization_id), code: str(r.code),
  completedAt: maybeDate(r.completed_at), expiresAt: date(r.expires_at), version: Number(r.version), createdAt: date(r.created_at), updatedAt: date(r.updated_at) });
const groupOf = (r: Row): GroupRecord => ({ runId: String(r.run_id), groupIndex: Number(r.group_index), namespace: r.namespace as GroupRecord['namespace'],
  chain: String(r.chain), feePayer: String(r.fee_payer), stepFrom: Number(r.step_from), stepTo: Number(r.step_to), strategy: r.strategy as GroupStrategy,
  signing: r.signing as SigningTime, awaitsDelivery: r.awaits_delivery === null || r.awaits_delivery === undefined ? null : Number(r.awaits_delivery), state: r.state as GroupState,
  prepared: (r.prepared ?? null) as GroupRecord['prepared'], authorization: (r.owner_authorization ?? null) as GroupRecord['authorization'],
  submission: (r.submission ?? null) as GroupRecord['submission'], outcome: (r.outcome ?? null) as GroupRecord['outcome'], code: str(r.code),
  validUntil: maybeDate(r.valid_until), version: Number(r.version), updatedAt: date(r.updated_at) });
const stepOf = (r: Row): RunStepRecord => ({ runId: String(r.run_id), stepIndex: Number(r.step_index), state: r.state as StepState, flow: str(r.flow),
  strategy: (r.strategy ?? null) as StrategySpec | null, workflowHash: str(r.workflow_hash), bound: (r.bound ?? null) as BoundResolution | null,
  claimedAt: maybeDate(r.claimed_at), outcome: (r.outcome ?? null) as StepOutcome | null, code: str(r.code), version: Number(r.version), updatedAt: date(r.updated_at) });

/** BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: whether run `r` went past a bridge that delivered and is not reconciled yet. */
const passedStep = (states: string) => `EXISTS (SELECT 1 FROM workflow_run_steps p WHERE p.tenant_id = r.tenant_id AND p.run_id = r.run_id AND p.step_index < r.current_step AND p.state IN (${states}))`;
const PASSED_OPEN = passedStep("'UNCERTAIN'");
const sameCredit = (a: StepCredit | null | undefined, b: StepCredit | null | undefined) => a?.level === b?.level && a?.others === b?.others && a?.at === b?.at
  && (a?.received ?? []).map(f => `${f.asset}=${f.amount}`).join() === (b?.received ?? []).map(f => `${f.asset}=${f.amount}`).join();
/** The append-only fact of a closed group (`recordAfterClose`). */
const AFTER_CLOSE_EVENT = 'GROUP_AFTER_CLOSE';
/** The append-only fact of an unanswered wallet batch's closed window (`recordBatchWindow`). */
const BATCH_WINDOW_EVENT = 'GROUP_BATCH_WINDOW';
/** Whether a paymaster was offered for this batch, or for an earlier request of the same group. An offer only: the wallet may still have paid itself. */
export function sponsoredBatch(prepared: unknown): boolean {
  const p = prepared as { readonly sponsorship?: unknown; readonly superseded?: unknown } | null;
  return Boolean(p?.sponsorship) || Array.isArray(p?.superseded) && p.superseded.some(e => (e as { sponsor?: unknown } | null)?.sponsor);
}
/** A wallet's answer after the stop that says the batch was taken or sent (never its "not sent"): it outweighs a proof that the batch never ran, whenever it arrives. */
const answeredAfterStop = (e: { readonly kind?: unknown; readonly detail?: unknown }) => { const d = e.detail as { batchIdReported?: unknown; hashes?: unknown } | null;
  return e.kind === 'GROUP_ANSWER_AFTER_STOP' && (d?.batchIdReported === true || Number(d?.hashes ?? 0) > 0); };
export function createPgWorkflowRunStore(db: Database, tenantId: string) {
  const event = (tx: Queryable, runId: string, stepIndex: number | null, kind: string, code: string | null = null, detail: Readonly<Record<string, unknown>> | null = null) =>
    tx.query(`INSERT INTO workflow_run_events (tenant_id, run_id, step_index, kind, code, detail) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [tenantId, runId, stepIndex, kind, code, json(detail)]);
  const enqueue = (tx: Queryable, runId: string, delayMs = 0) => tx.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, available_at)
      VALUES ($1, $2, $3, NULL, $4::jsonb, 'READY', now() + make_interval(secs => $5::double precision / 1000))
      ON CONFLICT (tenant_id, kind, dedupe_key) WHERE state IN ('READY', 'LEASED')
        -- KAN-31: a paced wait never delays an owner action's sooner advance (only ever earlier; a leased item is left alone).
        DO UPDATE SET available_at = EXCLUDED.available_at WHERE work_items.state = 'READY' AND EXCLUDED.available_at < work_items.available_at`,
  [tenantId, WORKFLOW_RUN_ADVANCE_KIND, runId, JSON.stringify({ runId }), Math.max(0, Math.round(delayMs))]);
  const lockRun = async (tx: Queryable, runId: string) => {
    const row = (await tx.query('SELECT * FROM workflow_runs WHERE tenant_id = $1 AND run_id = $2 FOR UPDATE', [tenantId, runId])).rows[0];
    return row ? runOf(row) : null;
  };
  const runUpdate = async (tx: Queryable, runId: string, expected: { readonly version: number; readonly from: readonly RunState[] },
    to: RunState, patch: RunPatch, kind: string): Promise<RunRecord | null> => {
    const row = (await tx.query(`UPDATE workflow_runs SET state = $5, version = version + 1, current_step = COALESCE($6, current_step), mode = COALESCE($7, mode),
        authorization_id = COALESCE($8, authorization_id), code = CASE WHEN $9::boolean THEN $10 ELSE code END, completed_at = COALESCE($11, completed_at)
      WHERE tenant_id = $1 AND run_id = $2 AND version = $3 AND state = ANY($4::text[]) RETURNING *`,
    [tenantId, runId, expected.version, [...expected.from], to, patch.currentStep ?? null, patch.mode ?? null, patch.authorizationId ?? null,
      patch.code !== undefined, patch.code ?? null, patch.completedAt ?? null])).rows[0];
    if (!row) return null;
    await event(tx, runId, null, kind, patch.code ?? null, { state: to, ...patch.currentStep !== undefined ? { currentStep: patch.currentStep } : {} });
    return runOf(row);
  };
  /** One step's compare-and-set inside a transaction that already holds the run lock. */
  const stepUpdate = async (tx: Queryable, runId: string, stepIndex: number, from: readonly StepState[], to: StepState, patch: StepPatch, kind: string, claimHeld = false)
    : Promise<RunStepRecord | null> => {
    if (patch.outcome?.kind === 'OWNER_RUN' && !claimHeld) refuse('WORKFLOW_STEP_OWNER_OUTCOME_REQUIRES_CLAIM');
    const row = (await tx.query(`UPDATE workflow_run_steps SET state = $5, version = version + 1, flow = COALESCE($6, flow), strategy = COALESCE($7::jsonb, strategy),
        workflow_hash = COALESCE($8, workflow_hash), bound = COALESCE($9::jsonb, bound), claimed_at = COALESCE($10, claimed_at), outcome = COALESCE($11::jsonb, outcome),
        code = CASE WHEN $12::boolean THEN $13 ELSE code END
      WHERE tenant_id = $1 AND run_id = $2 AND step_index = $3 AND state = ANY($4::text[]) RETURNING *`,
    [tenantId, runId, stepIndex, [...from], to, patch.flow ?? null, json(patch.strategy), patch.workflowHash ?? null, json(patch.bound), patch.claimedAt ?? null,
      json(patch.outcome), patch.code !== undefined, patch.code ?? null])).rows[0];
    if (!row) return null;
    await event(tx, runId, stepIndex, kind, patch.code ?? null, { state: to, ...patch.workflowHash ? { workflowHash: patch.workflowHash } : {},
      ...patch.outcome ? { transactions: patch.outcome.transactions.map(t => t.hash) } : {} });
    return stepOf(row);
  };
  /** One group's compare-and-set inside a transaction that already holds the run lock. */
  const groupUpdate = async (tx: Queryable, runId: string, groupIndex: number, from: readonly GroupState[], to: GroupState, patch: GroupPatch, kind: string,
    expectVersion: number | null): Promise<GroupRecord | null> => {
    const has = (k: keyof GroupPatch) => Object.prototype.hasOwnProperty.call(patch, k);
    const row = (await tx.query(`UPDATE workflow_run_groups SET state = $5, version = version + 1, strategy = COALESCE($6, strategy), signing = COALESCE($7, signing),
        prepared = CASE WHEN $8::boolean THEN $9::jsonb ELSE prepared END, owner_authorization = CASE WHEN $10::boolean THEN $11::jsonb ELSE owner_authorization END,
        submission = COALESCE($12::jsonb, submission), outcome = COALESCE($13::jsonb, outcome), code = CASE WHEN $14::boolean THEN $15 ELSE code END,
        valid_until = CASE WHEN $16::boolean THEN $17::timestamptz ELSE valid_until END
      WHERE tenant_id = $1 AND run_id = $2 AND group_index = $3 AND state = ANY($4::text[]) AND ($18::bigint IS NULL OR version = $18::bigint) RETURNING *`,
    [tenantId, runId, groupIndex, [...from], to, patch.strategy ?? null, patch.signing ?? null, has('prepared'), json(patch.prepared), has('authorization'), json(patch.authorization),
      json(patch.submission), json(patch.outcome), has('code'), patch.code ?? null, has('validUntil'), patch.validUntil ?? null, expectVersion])).rows[0];
    if (!row) return null;
    await event(tx, runId, null, kind, patch.code ?? null, { group: groupIndex, state: to,
      ...patch.submission ? { hashes: (patch.submission as { hashes?: unknown }).hashes ?? null } : {} });
    return groupOf(row);
  };

  /** The facts `recordAfterClose` kept about a run's closed groups; nothing is read unless one of `records` closed that way. */
  const afterClose = async (runId: string, records: readonly { readonly code: string | null }[]) => {
    if (!records.some(x => x.code === CIRCLE_OPERATION_NOT_INCLUDED || x.code === WALLET_BATCH_OUTCOME_UNKNOWN)) return [];
    const { rows } = await db.query(`SELECT kind, code, detail FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 AND kind = ANY($3::text[]) ORDER BY event_id`,
      [tenantId, runId, [AFTER_CLOSE_EVENT, 'GROUP_ANSWER_AFTER_STOP']]);
    const answered = new Set(rows.filter(answeredAfterStop).map(r => (r.detail as { group?: unknown }).group));
    return rows.filter(r => r.kind === AFTER_CLOSE_EVENT && !(r.code === WALLET_BATCH_NOT_EXECUTED && answered.has((r.detail as { group?: unknown }).group)))
      .map(r => ({ ...r.detail as { group: number; chain: string; steps: readonly [number, number]; closedAs?: string }, ...r.detail as Omit<AfterClose, 'code'>, code: String(r.code) }));
  };
  /**
   * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (security review): whether these transactions may count for this group: no other batch of the SAME owner on the same network, in any run, counts one
   * of them. A batch its owner pays has one sender, so nobody else's group can own its transaction: what another person reported, before the chain said whose it is, is never a claim on
   * it. A sponsored batch is an operation inside a bundle that may hold others: its operation identifies it at reconciliation, not the transaction. Under a lock per transaction, so that
   * of two groups claiming one at the same time only one gets it.
   */
  const claimTransactions = async (tx: Queryable, runId: string, groupIndex: number, hashes: readonly string[]): Promise<boolean> => {
    const { rows: [own] } = await tx.query<{ chain: string; fee_payer: string; prepared: { sponsorship?: unknown; superseded?: unknown } | null }>(
      'SELECT chain, fee_payer, prepared FROM workflow_run_groups WHERE tenant_id = $1 AND run_id = $2 AND group_index = $3', [tenantId, runId, groupIndex]);
    if (!own) return false;
    if (sponsoredBatch(own.prepared)) return true;
    for (const hash of [...hashes].sort()) await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['flofi.wallet-batch-transaction', tenantId, own.chain, own.fee_payer, hash])]);
    return (await tx.query(`SELECT 1 FROM workflow_run_groups WHERE tenant_id = $1 AND chain = $5 AND fee_payer = $6 AND submission->'hashes' ?| $2::text[] AND (run_id, group_index) <> ($3, $4) LIMIT 1`,
      [tenantId, [...hashes], runId, groupIndex, own.chain, own.fee_payer])).rows.length === 0;
  };
  /**
   * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): a closed batch whose outcome was unknown, read with what the chain has shown since (`settleClosedBatch`):
   * one that never ran carries the code its run closed with; one that did keeps "unknown" (FloFi never recorded its steps) and names its transaction.
   */
  const provenAtStop = async (tx: Queryable, runId: string, groupIndex: number, preparedAt: string): Promise<boolean> => {
    const { rows } = await tx.query(`SELECT kind, code, detail FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 AND kind = ANY($3::text[]) AND detail->>'group' = $4`,
      [tenantId, runId, [BATCH_WINDOW_EVENT, 'GROUP_ANSWER_AFTER_STOP'], String(groupIndex)]);
    return !rows.some(answeredAfterStop) && rows.some(r => { const d = r.detail as { preparedAt?: unknown; elsewhere?: unknown } | null;
      return r.kind === BATCH_WINDOW_EVENT && r.code === WALLET_BATCH_NOT_EXECUTED && d?.preparedAt === preparedAt && d.elsewhere === false; });
  };
  const settledBatch = (code: string | null, found: { readonly code: string; readonly closedAs?: string } | false | undefined) => code === WALLET_BATCH_OUTCOME_UNKNOWN && found
    && found.code === WALLET_BATCH_NOT_EXECUTED && typeof found.closedAs === 'string' ? found.closedAs : null;

  const authorizationFacts = async (tx: Queryable, runId: string): Promise<readonly Pick<RunEvent, 'kind' | 'detail'>[]> =>
    (await tx.query(`SELECT kind, detail FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 AND kind = ANY($3::text[]) ORDER BY event_id`,
      [tenantId, runId, [AUTHORIZATION_BOUND, AUTHORIZATION_RENEWED]])).rows.map(r => ({ kind: String(r.kind), detail: (r.detail ?? null) as Record<string, unknown> | null }));

  return {
    tenantId,
    /**
     * The run of an approval handoff, created once with all its steps PENDING (the same transaction); a repeated claim returns the existing
     * run unchanged. The caller has already verified the claim (wallet proof, requester rule, re-composition to the same hash).
     */
    create: async (input: NewRun, now: Date, /** BUILD-FLOFI-UFA-004: what must hold for a new run to exist, checked once it is written and before anyone can see it. A refusal leaves nothing. */ holds?: (tx: Queryable, tenantId: string,
      /** BUILD-FLOFI-UFA-006: writes a fact of the new run in the same transaction (what its owner agreed to, `run-authorization.ts`). */ append: (kind: string, detail: Readonly<Record<string, unknown>>) => Promise<void>) => Promise<void>) => {
      // Decided before the transaction: a failed check inside it would abort the run's own transaction.
      const recordOrigin = input.origin !== undefined && await revenueOriginsActive(db);
      const recordFee = input.feeBasis !== undefined && await feeAuthorizationsActive(db);
      return db.transaction(async tx => {
      // One creation at a time for each wallet, always in the same order: a run that checks what its wallets have free sees every run created before it, whatever the session default.
      if (holds) await tx.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      for (const [namespace, address] of Object.entries(input.wallets).toSorted(([a], [b]) => a < b ? -1 : 1)) await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`flofi.workflow-run-wallet/${tenantId}/${namespace}/${address}`]);
      const inserted = (await tx.query(`INSERT INTO workflow_runs (tenant_id, run_id, handoff_id, requester_kind, requester_ref, owner_namespace, owner_account, wallets, strategy,
          workflow_hash, engine_version, step_count, state, expires_at, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12, 'PENDING', $13, $14, $14)
        ON CONFLICT (tenant_id, handoff_id) DO NOTHING RETURNING run_id`,
      [tenantId, input.runId, input.handoffId, input.requester.kind, input.requester.ref, input.owner.namespace, input.owner.address, json(input.wallets),
        json(input.strategy), input.workflowHash, input.engineVersion, input.stepCount, input.expiresAt, now])).rows[0];
      if (inserted) {
        for (let i = 0; i < input.stepCount; i++) await tx.query(`INSERT INTO workflow_run_steps (tenant_id, run_id, step_index, state, created_at, updated_at)
          VALUES ($1, $2, $3, 'PENDING', $4, $4)`, [tenantId, input.runId, i, now]);
        await event(tx, input.runId, null, 'RUN_CREATED', null, { stepCount: input.stepCount, workflowHash: input.workflowHash });
        // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: the run's origin, in the creating transaction (0037 only). Its own savepoint: an origin that
        // cannot be written never rolls the run back (attribution is analytics, never a precondition of an execution).
        if (input.origin && recordOrigin) {
          await tx.query('SAVEPOINT execution_origin');
          try {
            await tx.query(`INSERT INTO execution_origins (tenant_id, workflow_run_id, origin, basis, evidence) VALUES ($1, $2, $3, 'CREATION', $4)
              ON CONFLICT DO NOTHING`, [tenantId, input.runId, input.origin, input.originEvidence ?? 'APPROVAL_REQUESTER']);
            await tx.query('RELEASE SAVEPOINT execution_origin');
          } catch { await tx.query('ROLLBACK TO SAVEPOINT execution_origin'); }
        }
        // The authorized fee basis, in the same transaction and its own savepoint: a basis that cannot be written never rolls the run back, and an
        // execution without one is never charged (fail closed on the revenue side, never on the owner's execution).
        if (input.feeBasis && recordFee) {
          await tx.query('SAVEPOINT platform_fee_authorization');
          try {
            await recordFeeAuthorization(tx, tenantId, { workflowRunId: input.runId }, input.feeBasis, input.workflowHash);
            await tx.query('RELEASE SAVEPOINT platform_fee_authorization');
          } catch { await tx.query('ROLLBACK TO SAVEPOINT platform_fee_authorization'); }
        }
        await holds?.(tx, tenantId, async (kind, detail) => { await event(tx, input.runId, null, kind, null, detail); });
      }
      return runOf((await tx.query('SELECT * FROM workflow_runs WHERE tenant_id = $1 AND handoff_id = $2', [tenantId, input.handoffId])).rows[0]!);
      });
    },
    async byId(runId: string): Promise<RunRecord | null> {
      const row = (await db.query('SELECT * FROM workflow_runs WHERE tenant_id = $1 AND run_id = $2', [tenantId, runId])).rows[0];
      return row ? runOf(row) : null;
    },
    async byHandoff(handoffId: string): Promise<RunRecord | null> {
      const row = (await db.query('SELECT * FROM workflow_runs WHERE tenant_id = $1 AND handoff_id = $2', [tenantId, handoffId])).rows[0];
      return row ? runOf(row) : null;
    },
    /** The runs one of these wallets owns (most recent first). */
    async forOwner(owner: WalletRef, limit = 20): Promise<readonly RunRecord[]> {
      return (await db.query(`SELECT * FROM workflow_runs WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3
        AND NOT EXISTS (SELECT 1 FROM owner_history_visibility h WHERE h.tenant_id=workflow_runs.tenant_id AND h.owner_account=workflow_runs.owner_account AND h.kind='WORKFLOW_RUN' AND h.record_id=workflow_runs.run_id)
        ORDER BY created_at DESC, run_id LIMIT $4`,
        [tenantId, owner.namespace, owner.address, Math.min(Math.max(1, limit), 100)])).rows.map(runOf);
    },
    async steps(runId: string): Promise<readonly RunStepRecord[]> {
      const steps = (await db.query('SELECT * FROM workflow_run_steps WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index', [tenantId, runId])).rows.map(stepOf);
      const later = await afterClose(runId, steps);
      return steps.map(s => {
        const about = later.find(x => x.steps[0] <= s.stepIndex && s.stepIndex <= x.steps[1]), closedAs = settledBatch(s.code, about);
        if (closedAs) return { ...s, code: closedAs };
        const e = s.code === CIRCLE_OPERATION_NOT_INCLUDED && about;
        return e ? { ...s, code: e.code, outcome: s.outcome && { ...s.outcome, transactions: e.transactions.map(hash => ({ chain: e.chain, hash })), ...e.gasPaid ? { gasPaid: { ...e.gasPaid, group: e.group } } : {} } } : s;
      });
    },
    async loadedBoundSteps(wallet: string, flow: string, createdAt: Date): Promise<readonly RunStepRecord[]> {
      return (await db.query(`SELECT s.* FROM workflow_runs r JOIN workflow_run_steps s USING (tenant_id, run_id)
        WHERE r.tenant_id = $1
          AND r.wallets->>(CASE WHEN left($2::text, 2) = '0x' THEN 'eip155' ELSE 'solana' END) = $2
          AND s.flow = $3 AND (s.bound IS NOT NULL OR s.flow = 'crosschain-universal' OR ${passedStep("'UNCERTAIN', 'FAILED'")})
          AND r.mode IN ('CONFIRM_EACH_STEP', 'USER_FUNDED') AND s.claimed_at <= $4::timestamptz + interval '1 second'
          AND (r.current_step >= s.step_index AND r.state IN ('RUNNING', 'ATTENTION') AND s.state IN ('AWAITING_OWNER', 'UNCERTAIN')
            OR $4::timestamptz <= LEAST(r.expires_at, s.updated_at)
            -- Stopped unasked because a bridge before it failed: a page that still shows the step may review it again.
            OR r.state IN ('RUNNING', 'ATTENTION', 'HALTED') AND (s.state = 'BLOCKED' OR s.code = 'WORKFLOW_EARLIER_STEP_FAILED') AND ${passedStep("'FAILED'")} AND $4::timestamptz <= LEAST(r.expires_at, s.updated_at + interval '1 hour'))`, [tenantId, wallet, flow, createdAt])).rows.map(stepOf);
    },
    async events(runId: string, limit = 100): Promise<readonly RunEvent[]> {
      return (await db.query(`SELECT * FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 ORDER BY event_id DESC LIMIT $3`,
        [tenantId, runId, Math.min(Math.max(1, limit), 500)])).rows.reverse().map(r => ({ stepIndex: r.step_index === null ? null : Number(r.step_index),
        kind: String(r.kind), code: str(r.code), detail: (r.detail ?? null) as Record<string, unknown> | null, at: date(r.at) }));
    },
    /** BUILD-FLOFI-UFA-006: what its owner agreed to, and what they agreed to since (`run-authorization.ts`), oldest first. */
    authorizationFacts: (runId: string) => authorizationFacts(db, runId),
    /** Compare-and-set on the run: from one of `from` at exactly `version`. Null when the run moved on (re-read it). */
    async transition(runId: string, expected: { readonly version: number; readonly from: readonly RunState[] }, to: RunState, patch: RunPatch,
      kind = 'RUN_STATE'): Promise<RunRecord | null> {
      return db.transaction(tx => runUpdate(tx, runId, expected, to, patch, kind));
    },
    /** Compare-and-set on one step: from one of `from`. Null when the step is elsewhere. */
    async stepTransition(runId: string, stepIndex: number, from: readonly StepState[], to: StepState, patch: StepPatch, kind = 'STEP_STATE'): Promise<RunStepRecord | null> {
      return db.transaction(async tx => {
        // Serialize step loading with cancellation. A stale continue/worker cannot load a cancelled run.
        const run = await lockRun(tx, runId);
        if (!run || run.state === 'CANCELLED') return null;
        return stepUpdate(tx, runId, stepIndex, from, to, patch, kind);
      });
    },
    /** One wallet execution belongs to one workflow step. Its observed or final outcome is also the durable claim. */
    async settleOwnerStep(runId: string, stepIndex: number, to: 'RECONCILED' | 'FAILED' | 'UNCERTAIN', outcome: OwnerStepOutcome,
      code: string | null): Promise<'RECORDED' | 'CLAIMED' | 'MOVED'> {
      return db.transaction(async tx => {
        // The lookup after the advisory lock must see the other transaction's committed step, even with a different session default.
        await tx.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        const run = await lockRun(tx, runId);
        // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge the run went past before it reconciled is settled too, also while the run is stopped.
        const passed = run !== null && stepIndex < run.currentStep;
        if (!run || !(passed ? ['RUNNING', 'ATTENTION', 'HALTED'] : ['RUNNING', 'ATTENTION']).includes(run.state) || run.currentStep < stepIndex) return 'MOVED';
        const { rows: [step] } = await tx.query<{ state: 'AWAITING_OWNER' | 'UNCERTAIN'; code: string | null; execution_id: string | null; credit: StepCredit | null; observed_at: string | null }>(`
          SELECT state, code, outcome->>'executionId' AS execution_id, outcome->'credit' AS credit, outcome->>'observedAt' AS observed_at FROM workflow_run_steps
          WHERE tenant_id = $1 AND run_id = $2 AND step_index = $3 AND flow = $4 AND state IN ('AWAITING_OWNER', 'UNCERTAIN')`, [tenantId, runId, stepIndex, outcome.flow]);
        if (!step || passed && step.state !== 'UNCERTAIN') return 'MOVED';
        if (step.execution_id && step.execution_id !== outcome.executionId) return 'CLAIMED';
        if (to === 'UNCERTAIN' && step.state === 'UNCERTAIN' && step.execution_id === outcome.executionId && step.code === code
          && sameCredit(step.credit, outcome.credit)) return 'RECORDED';
        // Another observation began later and is recorded already: what it saw of the delivery stands.
        if (to === 'UNCERTAIN' && step.state === 'UNCERTAIN' && step.execution_id === outcome.executionId && Date.parse(step.observed_at ?? '') > Date.parse(outcome.observedAt)) return 'RECORDED';
        const key = JSON.stringify(['flofi.workflow-owner-execution', tenantId, outcome.flow, outcome.executionId]);
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
        const { rows: [claim] } = await tx.query(`SELECT 1 FROM workflow_run_steps
          WHERE tenant_id = $1 AND state IN ('RECONCILED', 'FAILED', 'UNCERTAIN') AND outcome->>'kind' = 'OWNER_RUN'
            AND COALESCE(outcome->>'flow', flow) = $2 AND outcome->>'executionId' = $3 AND (run_id,step_index) <> ($4,$5)
          LIMIT 1`, [tenantId, outcome.flow, outcome.executionId, runId, stepIndex]);
        if (claim) {
          // Persist the contest even if the candidate later drops out of the bounded scan. No subsequent status read can reopen signing.
          if (step.state !== 'UNCERTAIN' || step.code !== OWNER_EXECUTION_CLAIMED)
            await stepUpdate(tx, runId, stepIndex, [step.state], 'UNCERTAIN', { code: OWNER_EXECUTION_CLAIMED }, 'STEP_STATE');
          return 'CLAIMED';
        }
        return await stepUpdate(tx, runId, stepIndex, [step.state], to, { outcome, code }, 'STEP_STATE', true) ? 'RECORDED' : 'MOVED';
      });
    },
    /**
     * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): the owner's browser reports that the wallet REJECTED this group's batch
     * (EIP-1193 4001). Recorded as an append-only fact, never a state change (the owner may still authorize the same request again while it is
     * valid): only for a wallet batch still PREPARED, unanswered, and exactly the preparation the report names (its EIP-5792 id and preparation
     * time). The report proves nothing on its own; `user-funded/decline-proof.ts` checks it against the chain before anything relies on it.
     */
    recordDecline: (runId: string, groupIndex: number, requestId: string, preparedAt: string) => db.transaction(async tx => {
      const run = await lockRun(tx, runId) ?? refuse('WORKFLOW_RUN_NOT_FOUND');
      if (run.state !== 'RUNNING' || run.mode !== 'USER_FUNDED') refuse(`WORKFLOW_RUN_${run.state}`);
      const row = (await tx.query('SELECT * FROM workflow_run_groups WHERE tenant_id = $1 AND run_id = $2 AND group_index = $3 FOR UPDATE', [tenantId, runId, groupIndex])).rows[0];
      const g = row ? groupOf(row) : refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
      const prepared = (g.prepared ?? {}) as { readonly request?: { readonly id?: unknown }; readonly preparedAt?: unknown };
      if (g.state !== 'PREPARED' || g.strategy !== 'EVM_WALLET_BATCH' || g.authorization !== null || prepared.request?.id !== requestId || prepared.preparedAt !== preparedAt)
        refuse('WORKFLOW_RUN_DECLINE_NOT_THIS_REQUEST');
      // One fact per preparation (security review): a repeated report records nothing more.
      const known = (await tx.query(`SELECT 1 FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 AND kind = 'GROUP_WALLET_DECLINED'
        AND detail->>'group' = $3 AND detail->>'requestId' = $4 AND detail->>'preparedAt' = $5 LIMIT 1`, [tenantId, runId, String(groupIndex), requestId, preparedAt])).rows.length > 0;
      if (!known) await event(tx, runId, null, 'GROUP_WALLET_DECLINED', 'WALLET_REQUEST_REJECTED', { group: groupIndex, requestId, preparedAt });
      return g;
    }),
    /**
     * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (security review): a wallet answer (a batch id, transactions or "not sent") arrived for a group
     * that ended unanswered (as a verified rejection, unknown, or proven never run). Kept once as an append-only fact under the run's lock (any state).
     */
    recordAnswerAfterStop: (runId: string, groupIndex: number, detail: { readonly batchIdReported: boolean; readonly hashes: number | null; readonly notSent: boolean | null }) =>
      db.transaction(async tx => {
        if (!await lockRun(tx, runId)) refuse('WORKFLOW_RUN_NOT_FOUND');
        // The same report again (a page asked to retry) adds nothing.
        const kept = { group: groupIndex, ...detail }, known = (await tx.query(`SELECT 1 FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 AND kind = 'GROUP_ANSWER_AFTER_STOP'
          AND detail = $3::jsonb LIMIT 1`, [tenantId, runId, JSON.stringify(kept)])).rows.length > 0;
        if (!known) await event(tx, runId, null, 'GROUP_ANSWER_AFTER_STOP', 'WALLET_BATCH_ANSWERED_AFTER_STOP', kept);
      }),
    /**
     * MASTER-003 (P08): what a finalized block shows of a Circle-paid operation after its group closed as not included (`user-funded/groups.ts`
     * circleAfterClose). Kept once as an append-only fact in any state of the run: a closed group and its steps never change, they are read with it.
     */
    recordAfterClose: (runId: string, groupIndex: number, seen: AfterClose) => db.transaction(async tx => {
      if (!await lockRun(tx, runId)) refuse('WORKFLOW_RUN_NOT_FOUND');
      const row = (await tx.query('SELECT * FROM workflow_run_groups WHERE tenant_id = $1 AND run_id = $2 AND group_index = $3', [tenantId, runId, groupIndex])).rows[0];
      const g = row ? groupOf(row) : refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
      if (g.code !== CIRCLE_OPERATION_NOT_INCLUDED || g.state !== 'FAILED') refuse('WORKFLOW_RUN_GROUP_NOT_CLOSED');
      const known = (await tx.query(`SELECT 1 FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 AND kind = $3 AND detail->>'group' = $4 LIMIT 1`,
        [tenantId, runId, AFTER_CLOSE_EVENT, String(groupIndex)])).rows.length > 0;
      if (!known) await event(tx, runId, null, AFTER_CLOSE_EVENT, seen.code, { group: groupIndex, chain: g.chain, steps: [g.stepFrom, g.stepTo], transactions: seen.transactions, gasPaid: seen.gasPaid });
    }),
    /**
     * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): what the chain showed of one unanswered wallet batch (`user-funded/batch-window.ts`), once for each
     * preparation: the append-only evidence of a run that ends because the batch never ran. Written only when it does.
     */
    recordBatchWindow: (runId: string, groupIndex: number, preparedAt: string, code: string, detail: Readonly<Record<string, unknown>>) => db.transaction(async tx => {
      if (!await lockRun(tx, runId)) refuse('WORKFLOW_RUN_NOT_FOUND');
      const known = (await tx.query(`SELECT 1 FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 AND kind = $3 AND detail->>'group' = $4 AND detail->>'preparedAt' = $5 LIMIT 1`,
        [tenantId, runId, BATCH_WINDOW_EVENT, String(groupIndex), preparedAt])).rows.length > 0;
      if (!known) await event(tx, runId, null, BATCH_WINDOW_EVENT, code, { ...detail, group: groupIndex, preparedAt });
    }),
    /**
     * The answer the wallet never gave, found on chain: the group is AUTHORIZED and SUBMITTED with that transaction in one transaction, only from exactly the
     * row that was read, only while the run is open, and only if no other group of this tenant counts the transaction. Whether it did.
     */
    recoverBatchAnswer: async (runId: string, groupIndex: number, version: number, answer: { readonly batchId: string; readonly hash: string; readonly preparedAt: string; readonly at: Date }): Promise<boolean> =>
      db.transaction(async tx => {
        // The lookup after the transaction's lock must see what another claim committed, whatever the session's default.
        await tx.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        const run = await lockRun(tx, runId);
        if (!run || !['RUNNING', 'ATTENTION'].includes(run.state) || !await claimTransactions(tx, runId, groupIndex, [answer.hash])) return false;
        const at = answer.at.toISOString(), kind = 'EVM_WALLET_BATCH';
        const authorized = await groupUpdate(tx, runId, groupIndex, ['PREPARED'], 'AUTHORIZED', { authorization: { kind, batchId: answer.batchId, at, source: 'CHAIN' }, code: null }, 'GROUP_STATE', version);
        if (!authorized) return false;
        await groupUpdate(tx, runId, groupIndex, ['AUTHORIZED'], 'SUBMITTED', { submission: { kind, batchId: answer.batchId, hashes: [answer.hash], submittedAt: at, source: 'CHAIN' } }, 'GROUP_STATE',
          authorized.version);
        await event(tx, runId, null, BATCH_WINDOW_EVENT, WALLET_BATCH_ANSWER_RECOVERED, { group: groupIndex, preparedAt: answer.preparedAt, hashes: [answer.hash], finding: WALLET_BATCH_ANSWER_RECOVERED });
        return true;
      }),
    /**
     * Whether a batch that was offered sponsorship and paid by its owner after all may count these transactions: `claimTransactions` let its report through because an operation would have
     * identified it. Then one transaction still belongs to one batch of the owner: the one already reconciled from it, else the one reported first.
     */
    countsForThisBatch: async (runId: string, groupIndex: number, hashes: readonly string[]): Promise<boolean> =>
      (await db.query(`SELECT 1 FROM workflow_run_groups g JOIN workflow_run_groups o ON o.tenant_id = g.tenant_id AND o.chain = g.chain AND o.fee_payer = g.fee_payer
          AND (o.run_id, o.group_index) <> (g.run_id, g.group_index) AND o.submission->'hashes' ?| $4::text[]
        WHERE g.tenant_id = $1 AND g.run_id = $2 AND g.group_index = $3
          AND (o.state = 'RECONCILED' OR (o.submission->>'submittedAt', o.run_id, o.group_index) < (g.submission->>'submittedAt', g.run_id, g.group_index)) LIMIT 1`,
      [tenantId, runId, groupIndex, [...hashes]])).rows.length === 0,
    /**
     * What the chain showed of an unanswered batch AFTER its group closed as unknown. Kept once as an append-only fact beside the closed group, as a Circle-paid
     * operation's is (`recordAfterClose`): the group, its steps and the run never change. Refused (false) when the wallet answered after the stop: that answer
     * is evidence of its own, and an operator has to look at both.
     */
    settleClosedBatch: (runId: string, groupIndex: number, preparedAt: string, seen: { readonly code: string; readonly transactions: readonly string[]; readonly detail: Readonly<Record<string, unknown>> }): Promise<boolean> =>
      db.transaction(async tx => {
        const run = await lockRun(tx, runId);
        const row = run && (await tx.query('SELECT * FROM workflow_run_groups WHERE tenant_id = $1 AND run_id = $2 AND group_index = $3', [tenantId, runId, groupIndex])).rows[0], g = row ? groupOf(row) : null;
        if (!run || !g || !['HALTED', 'CANCELLED'].includes(run.state) || !['BLOCKED', 'SKIPPED'].includes(g.state) || g.code !== WALLET_BATCH_OUTCOME_UNKNOWN || g.authorization || g.submission
          || (g.prepared as { preparedAt?: unknown } | null)?.preparedAt !== preparedAt) return false;
        const events = (await tx.query(`SELECT kind, detail FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 AND kind = ANY($3::text[]) AND detail->>'group' = $4`,
          [tenantId, runId, [AFTER_CLOSE_EVENT, 'GROUP_ANSWER_AFTER_STOP'], String(groupIndex)])).rows;
        if (events.some(e => e.kind === AFTER_CLOSE_EVENT)) return false;
        if (seen.code === WALLET_BATCH_NOT_EXECUTED && events.some(answeredAfterStop)) return false;
        if (seen.transactions.length && !await claimTransactions(tx, runId, groupIndex, seen.transactions)) return false;
        await event(tx, runId, null, AFTER_CLOSE_EVENT, seen.code, { ...seen.detail, group: groupIndex, chain: g.chain, steps: [g.stepFrom, g.stepTo], transactions: seen.transactions, gasPaid: null,
          finding: seen.code, closedAs: run.code ?? 'WORKFLOW_RUN_EXPIRED' });
        return true;
      }),
    /** Cancellation and skipping are atomic under the same run lock used by step loading and delegated activation. */
    cancel: (runId: string, version: number, code: string, now: Date = new Date(), options: {
      /**
       * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): groups whose rejected batch the server proved, from the chain, was never
       * sent (`user-funded/decline-proof.ts`). Applied only to exactly that preparation, still unanswered under this lock: the group and its steps
       * say WALLET_REQUEST_REJECTED (nothing was sent) instead of an unknown outcome, and the proof is kept as an append-only fact. Anything else
       * is cancelled exactly as before.
       */
      readonly verifiedDeclines?: ReadonlyMap<number, VerifiedDecline>;
      /**
       * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): groups whose unanswered batch the chain proves never ran, by the preparation it was proven for: ended as
       * any other unsent request, never with an unknown outcome.
       */
      readonly notExecuted?: ReadonlyMap<number, string>;
      /** End the run only if every unanswered wallet batch is one of `verifiedDeclines` here, under the lock; otherwise refuse and change nothing. */
      readonly onlyIfDeclineVerified?: boolean } = {}) => db.transaction(async tx => {
      const run = await lockRun(tx, runId) ?? refuse('WORKFLOW_RUN_NOT_FOUND');
      if (run.version !== version) refuse('WORKFLOW_RUN_CHANGED');
      if (!['PENDING', 'RUNNING', 'HALTED'].includes(run.state)) refuse(`WORKFLOW_RUN_${run.state}`);
      if (run.mode === 'DELEGATED') refuse('WORKFLOW_RUN_REVOKE_REQUIRED');
      const steps = (await tx.query('SELECT * FROM workflow_run_steps WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index FOR UPDATE', [tenantId, runId])).rows.map(stepOf);
      if (!canEndWorkflow(run, steps)) refuse('WORKFLOW_RUN_STEP_IN_FLIGHT');
      const row = (await tx.query(`UPDATE workflow_runs SET state = 'CANCELLED', code = $3, version = version + 1
        WHERE tenant_id = $1 AND run_id = $2 RETURNING *`, [tenantId, runId, code])).rows[0]!;
      // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: a user-funded run ends only while no group may be in flight (signed but not reconciled).
      const outcomeOf = new Map<number, string>();
      if (run.mode === 'USER_FUNDED') {
        const groups = (await tx.query('SELECT * FROM workflow_run_groups WHERE tenant_id = $1 AND run_id = $2 ORDER BY group_index FOR UPDATE', [tenantId, runId])).rows.map(groupOf);
        // The same rule the owner's "End workflow" uses (`groupInFlight`): FloFi never relays a skipped user operation or Solana signature, and
        // the owner is shown how to revoke a signed operation.
        if (groups.some(g => groupInFlight(g, now))) refuse('WORKFLOW_RUN_GROUP_IN_FLIGHT');
        if (options.onlyIfDeclineVerified) {
          const unanswered = groups.filter(g => g.state === 'PREPARED' && walletBatchUnanswered(g));
          const matches = (g: GroupRecord) => { const v = options.verifiedDeclines?.get(g.groupIndex), p = (g.prepared ?? {}) as { request?: { id?: unknown }; preparedAt?: unknown };
            return Boolean(v && p.request?.id === v.requestId && p.preparedAt === v.preparedAt); };
          if (!unanswered.length || !unanswered.every(matches)) refuse('WORKFLOW_RUN_DECLINE_NOT_PROVEN');
        }
        for (const g of groups) if (['PLANNED', 'PREPARED', 'EXPIRED', 'BLOCKED', 'AUTHORIZED'].includes(g.state)) {
          // A wallet batch handed to the owner's wallet whose answer never reached FloFi is past its validity here (else it would be in flight),
          // yet it may have executed before its on-chain deadline: it is still SKIPPED (nothing more of it is sent or taken), but its group and
          // steps say the outcome is unknown, never a plain "not run" (the run's note tells the owner to check the wallet's activity).
          const verified = options.verifiedDeclines?.get(g.groupIndex);
          const prepared = (g.prepared ?? {}) as { readonly request?: { readonly id?: unknown }; readonly preparedAt?: unknown };
          const declined = Boolean(verified && g.state === 'PREPARED' && walletBatchUnanswered(g) && prepared.request?.id === verified.requestId
            && prepared.preparedAt === verified.preparedAt);
          // Proven now, or when the run stopped (`recordBatchWindow`): ending the run later never turns "never ran" back into "may have executed".
          const neverRan = typeof prepared.preparedAt === 'string' && (options.notExecuted?.get(g.groupIndex) === prepared.preparedAt
            || g.state === 'BLOCKED' && walletBatchUnanswered(g) && await provenAtStop(tx, runId, g.groupIndex, prepared.preparedAt));
          const skipped = declined ? WALLET_REQUEST_REJECTED : walletBatchUnanswered(g) && !neverRan ? WALLET_BATCH_OUTCOME_UNKNOWN : code;
          if (skipped !== code) for (let i = g.stepFrom; i <= g.stepTo; i++) outcomeOf.set(i, skipped);
          if (declined) await event(tx, runId, null, 'GROUP_DECLINE_VERIFIED', WALLET_REQUEST_REJECTED, { group: g.groupIndex, requestId: verified!.requestId,
            preparedAt: verified!.preparedAt, ownerNonce: verified!.ownerNonce, fromBlock: verified!.fromBlock, toBlock: verified!.toBlock });
          await tx.query(`UPDATE workflow_run_groups SET state = 'SKIPPED', code = $4, version = version + 1 WHERE tenant_id = $1 AND run_id = $2 AND group_index = $3`,
            [tenantId, runId, g.groupIndex, skipped]);
          await event(tx, runId, null, 'GROUP_STATE', skipped, { group: g.groupIndex, state: 'SKIPPED' });
        }
      }
      for (const step of steps) if (['PENDING', 'READY', 'BLOCKED'].includes(step.state) || (run.mode === 'USER_FUNDED' && step.state === 'DELEGATED')) {
        const skipped = outcomeOf.get(step.stepIndex) ?? code;
        await tx.query(`UPDATE workflow_run_steps SET state = 'SKIPPED', code = $4, version = version + 1
          WHERE tenant_id = $1 AND run_id = $2 AND step_index = $3`, [tenantId, runId, step.stepIndex, skipped]);
        await event(tx, runId, step.stepIndex, 'STEP_STATE', skipped, { state: 'SKIPPED' });
      }
      await event(tx, runId, null, 'RUN_CANCELLED', code, { state: 'CANCELLED' });
      return runOf(row);
    }),
    /**
     * The owner chose to confirm each step: one transaction under the run's lock. The run must still be PENDING without a mode; any unsigned
     * delegated authorization of this run is revoked in the same transaction (it can never be signed later); the run starts RUNNING.
     */
    startConfirm: (runId: string, now: Date) => db.transaction(async tx => {
      const run = await lockRun(tx, runId) ?? refuse('WORKFLOW_RUN_NOT_FOUND');
      if (run.mode === 'CONFIRM_EACH_STEP' && run.state !== 'PENDING') return run;
      if (run.state !== 'PENDING' || run.mode !== null) refuse(`WORKFLOW_RUN_${run.state}`);
      if (run.expiresAt <= now) refuse('WORKFLOW_RUN_EXPIRED');
      const pending = (await tx.query(`SELECT authorization_id FROM delegated_authorizations WHERE tenant_id = $1 AND workflow_run_id = $2 AND state <> 'REVOKED' FOR UPDATE`,
        [tenantId, runId])).rows.map(r => String(r.authorization_id));
      for (const authorizationId of pending) {
        await tx.query(`UPDATE delegated_authorization_revisions SET state = 'REVOKED' WHERE tenant_id = $1 AND authorization_id = $2 AND state IN ('ACTIVE', 'PENDING_SIGNATURE')`,
          [tenantId, authorizationId]);
        await tx.query(`UPDATE delegated_authorizations SET state = 'REVOKED', active_revision = NULL, revoked_at = $3, revoke_code = 'WORKFLOW_RUN_CONFIRM_MODE_CHOSEN',
          version = version + 1 WHERE tenant_id = $1 AND authorization_id = $2`, [tenantId, authorizationId, now]);
      }
      const row = (await tx.query(`UPDATE workflow_runs SET state = 'RUNNING', mode = 'CONFIRM_EACH_STEP', version = version + 1 WHERE tenant_id = $1 AND run_id = $2 RETURNING *`,
        [tenantId, runId])).rows[0]!;
      await event(tx, runId, null, 'MODE_CHOSEN', null, { mode: 'CONFIRM_EACH_STEP', revokedUnsignedAuthorizations: pending.length });
      await enqueue(tx, runId);
      return runOf(row);
    }),
    /**
     * Inside the delegation store's activation transaction (after the passkey assertion verified): the run must still be PENDING without a
     * mode; it becomes DELEGATED and RUNNING, every step DELEGATED, and the delegated execution's work item is enqueued with it.
     */
    async activateDelegatedWithin(tx: Queryable, runId: string, authorizationId: string, executeKind: string): Promise<void> {
      const run = await lockRun(tx, runId) ?? refuse('WORKFLOW_RUN_NOT_FOUND');
      if (run.state !== 'PENDING' || run.mode !== null) refuse(`WORKFLOW_RUN_${run.mode === 'CONFIRM_EACH_STEP' ? 'CONFIRM_MODE_CHOSEN' : run.state}`);
      await tx.query(`UPDATE workflow_runs SET state = 'RUNNING', mode = 'DELEGATED', authorization_id = $3, version = version + 1 WHERE tenant_id = $1 AND run_id = $2`,
        [tenantId, runId, authorizationId]);
      await tx.query(`UPDATE workflow_run_steps SET state = 'DELEGATED', version = version + 1 WHERE tenant_id = $1 AND run_id = $2 AND state = 'PENDING'`, [tenantId, runId]);
      await event(tx, runId, null, 'MODE_CHOSEN', null, { mode: 'DELEGATED', authorizationId });
      await tx.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, available_at) VALUES ($1, $2, $3, NULL, $4::jsonb, 'READY', now())
        ON CONFLICT (tenant_id, kind, dedupe_key) WHERE state IN ('READY', 'LEASED') DO NOTHING`,
      [tenantId, executeKind, runId, JSON.stringify({ workflowRunId: runId, authorizationId })]);
      await enqueue(tx, runId);
    },
    /**
     * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: the owner chose user-funded execution. One transaction under the run's lock: the run must still be
     * PENDING without a mode and unexpired; any unsigned delegated authorization of it is revoked; the run becomes RUNNING in mode
     * USER_FUNDED; its execution groups are inserted PLANNED (the database checks each group's fee payer is the run's own wallet, S1); the
     * steps of every group FloFi executes outside the step's own flow become DELEGATED (observed by the run), the others stay PENDING.
     * BUILD-FLOFI-AUTOMATION-COMPLETE-001: an automation's approval is consumed here too, so its occurrence can never be opened a second time beside a group.
     */
    startUserFunded: (runId: string, groups: readonly ExecutionGroup[], now: Date) => db.transaction(async tx => {
      const run = await lockRun(tx, runId) ?? refuse('WORKFLOW_RUN_NOT_FOUND');
      if (run.mode === 'USER_FUNDED' && run.state !== 'PENDING') return run;
      if (run.state !== 'PENDING' || run.mode !== null) refuse(`WORKFLOW_RUN_${run.mode === 'CONFIRM_EACH_STEP' ? 'CONFIRM_MODE_CHOSEN' : run.state}`);
      if (run.expiresAt <= now) refuse('WORKFLOW_RUN_EXPIRED');
      if (!groups.length || groups[0]!.stepFrom !== 0 || groups.at(-1)!.stepTo !== run.stepCount - 1
        || groups.some((g, i) => g.index !== i || (i > 0 && g.stepFrom !== groups[i - 1]!.stepTo + 1))) refuse('WORKFLOW_GROUPS_INVALID');
      await takeUpAutomation(tx, tenantId, run, now);
      const pending = (await tx.query(`SELECT authorization_id FROM delegated_authorizations WHERE tenant_id = $1 AND workflow_run_id = $2 AND state <> 'REVOKED' FOR UPDATE`,
        [tenantId, runId])).rows.map(r => String(r.authorization_id));
      for (const authorizationId of pending) {
        await tx.query(`UPDATE delegated_authorization_revisions SET state = 'REVOKED' WHERE tenant_id = $1 AND authorization_id = $2 AND state IN ('ACTIVE', 'PENDING_SIGNATURE')`,
          [tenantId, authorizationId]);
        await tx.query(`UPDATE delegated_authorizations SET state = 'REVOKED', active_revision = NULL, revoked_at = $3, revoke_code = 'WORKFLOW_RUN_USER_FUNDED_MODE_CHOSEN',
          version = version + 1 WHERE tenant_id = $1 AND authorization_id = $2`, [tenantId, authorizationId, now]);
      }
      const row = (await tx.query(`UPDATE workflow_runs SET state = 'RUNNING', mode = 'USER_FUNDED', version = version + 1 WHERE tenant_id = $1 AND run_id = $2 RETURNING *`,
        [tenantId, runId])).rows[0]!;
      for (const g of groups) {
        const feePayer = run.wallets[g.namespace] ?? refuse(g.namespace === 'solana' ? 'SOLANA_WALLET_PROOF_REQUIRED' : 'EVM_WALLET_PROOF_REQUIRED');
        // Final review (P3): a FloFi Wallet owner-step group whose fee Circle may pay is planned CIRCLE_ASK_FIRST (owner-step-circle.ts).
        await tx.query(`INSERT INTO workflow_run_groups (tenant_id, run_id, group_index, namespace, chain, fee_payer, step_from, step_to, strategy, signing, awaits_delivery,
            state, code, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'PLANNED', $13, $12, $12)`,
        [tenantId, runId, g.index, g.namespace, g.chain, feePayer, g.stepFrom, g.stepTo, g.strategy, g.signing, g.awaitsDelivery, now, plannedGroupCode(g)]);
        if (g.strategy !== 'EVM_OWNER_STEP' && g.strategy !== 'SOLANA_OWNER_STEP')
          await tx.query(`UPDATE workflow_run_steps SET state = 'DELEGATED', version = version + 1 WHERE tenant_id = $1 AND run_id = $2 AND step_index BETWEEN $3 AND $4
            AND state = 'PENDING'`, [tenantId, runId, g.stepFrom, g.stepTo]);
      }
      await event(tx, runId, null, 'MODE_CHOSEN', null, { mode: 'USER_FUNDED', groups: groups.map(g => ({ index: g.index, strategy: g.strategy, steps: [g.stepFrom, g.stepTo] })),
        revokedUnsignedAuthorizations: pending.length });
      await enqueue(tx, runId);
      return runOf(row);
    }),
    /** BUILD-FLOFI-AUTOMATION-COMPLETE-001 (`automation-gate.ts`): null for every run that is not an automation's. */
    automationRequestRefusal: (run: RunRecord, now: Date) => automationRequestRefusal(db, tenantId, run, now),
    automationFirstStepClosed: (run: RunRecord, now: Date) => automationFirstStepClosed(db, tenantId, run, now),
    async groups(runId: string): Promise<readonly GroupRecord[]> {
      const groups = (await db.query('SELECT * FROM workflow_run_groups WHERE tenant_id = $1 AND run_id = $2 ORDER BY group_index', [tenantId, runId])).rows.map(groupOf);
      // A late positive answer contradicts an earlier verified rejection. Preserve the proof and surface uncertainty.
      if (groups.some(g => g.code === WALLET_REQUEST_REJECTED)) {
        const { rows } = await db.query(`SELECT kind, detail FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 AND kind = 'GROUP_ANSWER_AFTER_STOP'`, [tenantId, runId]);
        for (const [i, group] of groups.entries()) if (group.code === WALLET_REQUEST_REJECTED &&
          rows.some(r => answeredAfterStop(r) && (r.detail as { group?: number }).group === group.groupIndex))
          groups[i] = { ...group, code: WALLET_BATCH_OUTCOME_UNKNOWN };
      }
      const later = await afterClose(runId, groups);
      return groups.map(g => {
        const about = later.find(x => x.group === g.groupIndex), closedAs = settledBatch(g.code, about);
        if (closedAs) return { ...g, code: closedAs, neverRan: true as const };
        if (g.code === WALLET_BATCH_OUTCOME_UNKNOWN && about?.transactions.length) return { ...g, outcome: { ...g.outcome, transactions: about.transactions } };
        const e = g.code === CIRCLE_OPERATION_NOT_INCLUDED && about;
        // Included after all, its operation is no longer one that never was: its transaction and fee are listed instead.
        return e ? { ...g, code: e.code, outcome: { ...g.outcome, ...e.transactions.length ? { transactions: e.transactions, gasPaid: e.gasPaid, notExecuted: [] } : {} } } : g;
      });
    },
    /**
     * Compare-and-set on one group: from one of `from`, under the run lock (serialized with cancellation and step moves). Null when elsewhere.
     * `expectVersion`: also only from exactly that row version (a same-state rewrite, e.g. a wallet batch re-prepared while it stays PREPARED,
     * must never overwrite a concurrent rewrite it did not see).
     */
    async groupTransition(runId: string, groupIndex: number, from: readonly GroupState[], to: GroupState, patch: GroupPatch, kind = 'GROUP_STATE',
      expectVersion: number | null = null): Promise<GroupRecord | null> {
      return db.transaction(async tx => {
        const run = await lockRun(tx, runId);
        if (!run || run.state === 'CANCELLED') return null;
        // The transactions a wallet reports for its batch: one counted for another run can never complete this one too.
        const sent = patch.submission as { readonly kind?: unknown; readonly hashes?: unknown } | undefined;
        if (to === 'SUBMITTED' && sent?.kind === 'EVM_WALLET_BATCH' && Array.isArray(sent.hashes) && sent.hashes.length && !await claimTransactions(tx, runId, groupIndex, sent.hashes.map(String)))
          refuse('EIP5792_RESPONSE_INVALID');
        return groupUpdate(tx, runId, groupIndex, from, to, patch, kind, expectVersion);
      });
    },
    /**
     * Final review (P3): several group and step transitions of ONE run as one unit, under the run lock — all of them, or none. `work` sees the
     * run's steps and groups and makes its transitions through `scope` (each a compare-and-set, exactly as `stepTransition`/`groupTransition`);
     * returning null rolls every one of them back. Null too when the run is gone or cancelled. Used where a group and its steps must never be
     * seen apart (a FloFi Wallet owner-step group switched to one Circle-paid operation, and given back).
     */
    async atomically<T>(runId: string, work: (scope: RunScope) => Promise<T | null>): Promise<T | null> {
      try {
        return await db.transaction(async tx => {
          const run = await lockRun(tx, runId);
          if (!run || run.state === 'CANCELLED') return null;
          const scope: RunScope = {
            run,
            transition: (expected, to, patch, kind = 'RUN_STATE') => runUpdate(tx, runId, expected, to, patch, kind),
            appendEvent: (kind, code, detail) => event(tx, runId, null, kind, code, detail).then(() => undefined),
            authorizationFacts: () => authorizationFacts(tx, runId),
            steps: async id => (await tx.query('SELECT * FROM workflow_run_steps WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index', [tenantId, id])).rows.map(stepOf),
            groups: async id => (await tx.query('SELECT * FROM workflow_run_groups WHERE tenant_id = $1 AND run_id = $2 ORDER BY group_index', [tenantId, id])).rows.map(groupOf),
            stepTransition: (id, stepIndex, from, to, patch, kind = 'STEP_STATE') => id === runId ? stepUpdate(tx, id, stepIndex, from, to, patch, kind) : Promise.resolve(null),
            groupTransition: (id, groupIndex, from, to, patch, kind = 'GROUP_STATE', expectVersion = null) =>
              id === runId ? groupUpdate(tx, id, groupIndex, from, to, patch, kind, expectVersion) : Promise.resolve(null),
          };
          const result = await work(scope);
          if (result === null) throw ROLLED_BACK;
          return result;
        });
      } catch (cause) {
        if (cause === ROLLED_BACK) return null;
        throw cause;
      }
    },
    /** Schedules (or keeps) the run's advance work item. */
    advanceLater: (runId: string, delayMs = 0) => enqueue(db, runId, delayMs),
    /** BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: whether this database accepts a run of ONE step (migration 0032; `singleStepRunsSupported`). */
    singleStepRuns: () => singleStepRunsSupported(db),
    /**
     * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the platform fee authorization this run recorded at creation (0038), or null (none, or the table
     * absent). A user-funded group is charged only under it.
     */
    feeAuthorization: async (runId: string) => {
      const found = await loadFeeAuthorization(db, tenantId, { workflowRunId: runId });
      return found ? { policyId: found.policyId, status: found.status, lines: found.lines } : null;
    },
    /** KAN-31: when the run, a step or a group last changed (its latest append-only event), for the advance handler's no-progress pacing. */
    async lastProgressAt(runId: string): Promise<Date | null> {
      const row = (await db.query('SELECT at FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 ORDER BY event_id DESC LIMIT 1', [tenantId, runId])).rows[0];
      return row ? date(row.at) : null;
    },
    /**
     * BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P01): stopped runs with a wallet batch whose outcome is unknown and that the chain was not asked about conclusively yet
     * (nothing proven beside the closed group, no conclusive look recorded, no late answer of the wallet, which an operator compares), least recently asked first. Each is asked at most once per cooldown, and no longer than
     * `CLOSED_BATCH_WATCH_MS` after it stopped. Reads only: `readClosedBatches` queues the read.
     */
    async closedBatchesToRead(limit: number, now: Date): Promise<readonly string[]> {
      return (await db.query(`SELECT r.run_id FROM workflow_runs r
          LEFT JOIN LATERAL (SELECT max(w.created_at) AS at FROM work_items w WHERE w.tenant_id = r.tenant_id AND w.kind = $2 AND w.dedupe_key = r.run_id) asked ON true
        WHERE r.tenant_id = $1 AND r.state IN ('HALTED', 'CANCELLED') AND r.updated_at > $4::timestamptz - make_interval(secs => $5::double precision / 1000)
          AND (asked.at IS NULL OR asked.at <= $4::timestamptz - make_interval(secs => $6::double precision / 1000))
          AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.tenant_id = r.tenant_id AND w.kind = $2 AND w.dedupe_key = r.run_id AND w.state IN ('READY', 'LEASED'))
          AND EXISTS (SELECT 1 FROM workflow_run_groups g WHERE g.tenant_id = r.tenant_id AND g.run_id = r.run_id AND g.code = $3 AND g.state IN ('BLOCKED', 'SKIPPED')
            AND g.strategy = 'EVM_WALLET_BATCH' AND g.prepared->>'preparedAt' IS NOT NULL AND g.owner_authorization IS NULL AND g.submission IS NULL
            AND NOT EXISTS (SELECT 1 FROM workflow_run_events e WHERE e.tenant_id = g.tenant_id AND e.run_id = g.run_id AND e.detail->>'group' = g.group_index::text
              AND (e.kind = ANY($7::text[]) OR e.kind = 'GROUP_ANSWER_AFTER_STOP' AND (e.detail->>'batchIdReported' = 'true' OR e.detail->>'hashes' ~ '^[1-9][0-9]*$'))))
        ORDER BY asked.at NULLS FIRST, r.run_id LIMIT $8`,
      [tenantId, WORKFLOW_RUN_ADVANCE_KIND, WALLET_BATCH_OUTCOME_UNKNOWN, now, CLOSED_BATCH_WATCH_MS, CLOSED_BATCH_RETRY_MS, [AFTER_CLOSE_EVENT, BATCH_WINDOW_EVENT], Math.min(Math.max(1, limit), 50)])).rows
        .map(r => String(r.run_id));
    },
    /** Queues the worker's own read of a stopped run's unknown batches (`lost-batch-answer.ts`); nothing when the run already has work waiting. */
    readClosedBatches: async (runId: string): Promise<void> => { await db.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, available_at)
        VALUES ($1, $2, $3, NULL, jsonb_build_object('runId', $3::text, 'closedBatches', 'automatic'), 'READY', now())
        ON CONFLICT (tenant_id, kind, dedupe_key) WHERE state IN ('READY', 'LEASED') DO NOTHING`, [tenantId, WORKFLOW_RUN_ADVANCE_KIND, runId]); },
    /**
     * Open runs whose advance item is missing (defense in depth; the sweep re-arms them).
     *
     * BUILD-FLOFI-EXECUTION-RECONCILIATION-002: a run whose newest advance item is DEAD (its observation budget ran out) is NOT re-armed with a fresh
     * budget on every sweep. An owner wait that exhausted its budget before grace ended still needs its final check
     * even if the cooldown crosses that boundary. After a post-grace check, the wait alone is no reason to grant another.
     * Production re-armed two completed bridges 30 times each (15,000 deliveries apiece) and an expired, never-signed owner
     * step 11 times. A stopped run is re-armed only for a legitimate recovery condition:
     *   - progress: the run, a step or a group changed after the item stopped (an owner action or a late wallet answer appended an event);
     *   - expiry: the run expired after the item stopped, so its expiry pass (which ends what nobody signed) still has to run once;
     *   - possibly in flight: something of the run may be on a chain (ATTENTION, an owner-signed, delegated or uncertain current step, a submitted,
     *     uncertain or authorized group) and the item stopped at least ADVANCE_REARM_COOLDOWN_MS ago: late financial evidence is still observed,
     *     but at a bounded rate instead of a fresh budget every minute. BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: so may a bridge the run went past before it reconciled,
     *     also when the run stopped after it: it is settled whatever became of the steps after it.
     * Owner actions re-arm the run themselves (`advanceLater`), whatever stopped before.
     */
    async openWithoutWork(limit = 50, now: Date = new Date()): Promise<readonly string[]> {
      return (await db.query(`SELECT r.run_id FROM workflow_runs r
          LEFT JOIN LATERAL (SELECT w.state, w.completed_at FROM work_items w WHERE w.tenant_id = r.tenant_id AND w.kind = $2 AND w.dedupe_key = r.run_id
            ORDER BY w.id DESC LIMIT 1) last ON true
        WHERE r.tenant_id = $1 AND (r.state IN ('RUNNING', 'ATTENTION') OR r.state = 'HALTED' AND r.mode IS DISTINCT FROM 'DELEGATED' AND ${PASSED_OPEN})
          AND (r.mode IS DISTINCT FROM 'CONFIRM_EACH_STEP' OR r.expires_at <= $4 OR ${PASSED_OPEN} OR EXISTS (
            SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id
              AND s.step_index = r.current_step AND s.state <> 'PENDING'))
          AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.tenant_id = r.tenant_id AND w.kind = $2 AND w.dedupe_key = r.run_id AND w.state IN ('READY', 'LEASED'))
          -- An exhausted or finished post-grace observation is not a new job. Owner actions and new evidence still wake it.
          AND (last.state IS DISTINCT FROM 'DONE' OR last.completed_at < r.expires_at + make_interval(secs => $6::double precision / 1000)
            OR EXISTS (SELECT 1 FROM workflow_run_events e WHERE e.tenant_id = r.tenant_id AND e.run_id = r.run_id AND e.at > last.completed_at)
            OR NOT EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id
              AND s.step_index = r.current_step AND s.state = 'AWAITING_OWNER'))
          AND (last.state IS DISTINCT FROM 'DEAD'
            OR EXISTS (SELECT 1 FROM workflow_run_events e WHERE e.tenant_id = r.tenant_id AND e.run_id = r.run_id AND e.at > last.completed_at)
            OR (r.expires_at <= $4 AND last.completed_at < r.expires_at)
            OR (last.completed_at <= $4::timestamptz - make_interval(secs => $5::double precision / 1000) AND (r.state = 'ATTENTION' OR ${PASSED_OPEN}
              OR EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id AND s.step_index = r.current_step
                AND (s.state IN ('DELEGATED', 'UNCERTAIN') OR (s.state = 'AWAITING_OWNER'
                  AND last.completed_at < r.expires_at + make_interval(secs => $6::double precision / 1000))))
              OR EXISTS (SELECT 1 FROM workflow_run_groups g WHERE g.tenant_id = r.tenant_id AND g.run_id = r.run_id
                AND g.state IN ('SUBMITTED', 'UNCERTAIN', 'AUTHORIZED')))))
        ORDER BY GREATEST(r.updated_at, COALESCE((SELECT max(w.updated_at) FROM work_items w
          WHERE w.tenant_id = r.tenant_id AND w.kind = $2 AND w.dedupe_key = r.run_id), r.updated_at)), r.run_id
        LIMIT $3`, [tenantId, WORKFLOW_RUN_ADVANCE_KIND, Math.min(Math.max(1, limit), 500), now, ADVANCE_REARM_COOLDOWN_MS, OWNER_STEP_EXPIRY_GRACE_MS])).rows.map(r => String(r.run_id));
    },
  };
}
export type WorkflowRunStore = ReturnType<typeof createPgWorkflowRunStore>;
/** A rejected wallet batch the server proved, from the chain, was never sent (`user-funded/decline-proof.ts`), for exactly one preparation. */
export type VerifiedDecline = { readonly requestId: string; readonly preparedAt: string; readonly ownerNonce: string; readonly fromBlock: string; readonly toBlock: string };

/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: migration 0032 (`single_step_runs`) widens `workflow_runs.step_count` from 2..8 to 1..8, so the
 * Editor can run ONE financial card through the user-funded execution groups (one atomic wallet batch). It is certified for the v28 build and
 * applied by an operator command, never by the deployment's own migration (docs/deploy/RELEASE-SINGLE-STEP-RUNS-0032.md). Until the database
 * holds exactly that migration — the certified (or, once shipped, the shipped) identity, version, name and SHA-256 — a single card keeps its
 * own flow: nothing offers a run the database would refuse. Any read failure answers false (fail closed to today's path).
 */
export const SINGLE_STEP_RUNS_VERSION = 32;
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion, owner requirement): single-card runs start only where an attempt the wallet
 * rejected can also be deleted — migration 0033 (`purge_unsubmitted_workflow_run`) must be active together with 0032.
 */
export const WORKFLOW_RUN_PURGE_VERSION = 33;
/** Whether the ledger holds exactly the certified identity (version, name and SHA-256) of migration `version`; false on any doubt or error. */
async function certifiedMigrationActive(db: Queryable, version: number, name: string): Promise<boolean> {
  const identity = SHIPPED_MIGRATIONS.find(m => m.version === version) ?? CERTIFIED_FORWARD_MIGRATIONS.flatMap(c => c.migrations).find(m => m.version === version);
  if (!identity || identity.name !== name) return false;
  try {
    const row = (await db.query('SELECT version, name, sha256 FROM schema_migrations WHERE version = $1', [version])).rows[0];
    return Boolean(row && Number(row.version) === identity.version && row.name === identity.name && row.sha256 === identity.sha256);
  } catch { return false; }
}
export async function singleStepRunsSupported(db: Queryable): Promise<boolean> {
  return await certifiedMigrationActive(db, SINGLE_STEP_RUNS_VERSION, 'single_step_runs') && await certifiedMigrationActive(db, WORKFLOW_RUN_PURGE_VERSION, 'workflow_run_purge');
}
/** What `WorkflowRunStore.atomically` hands its work: one run's reads and compare-and-sets, all inside one transaction under the run lock. */
export type RunScope = {
  readonly run: RunRecord;
  readonly transition: (expected: { readonly version: number; readonly from: readonly RunState[] }, to: RunState, patch: RunPatch, kind?: string) => Promise<RunRecord | null>;
  readonly appendEvent: (kind: string, code: string | null, detail: Readonly<Record<string, unknown>>) => Promise<void>;
  readonly authorizationFacts: () => Promise<readonly Pick<RunEvent, 'kind' | 'detail'>[]>;
  readonly steps: (runId: string) => Promise<readonly RunStepRecord[]>;
  readonly groups: (runId: string) => Promise<readonly GroupRecord[]>;
  readonly stepTransition: (runId: string, stepIndex: number, from: readonly StepState[], to: StepState, patch: StepPatch, kind?: string) => Promise<RunStepRecord | null>;
  readonly groupTransition: (runId: string, groupIndex: number, from: readonly GroupState[], to: GroupState, patch: GroupPatch, kind?: string,
    expectVersion?: number | null) => Promise<GroupRecord | null>;
};
/** The sentinel that rolls an `atomically` transaction back (never escapes the store). */
const ROLLED_BACK = Symbol('ROLLED_BACK');

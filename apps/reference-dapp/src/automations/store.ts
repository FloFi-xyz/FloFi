// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: the durable state of automations (migration 0010), behind one interface with one implementation (PostgreSQL,
 * `pg-store.ts`). Two kinds of caller:
 *
 *   the owner      every read and write names the verified owner (namespace + account); tenant, owner and id are all in each query,
 *                  so a guessed id finds nothing. Owner changes are compare-and-set on the rule's `version`.
 *   the evaluator  `evaluate` locks one rule row, re-checks it is ACTIVE and due, lets the caller decide with reads made inside that
 *                  transaction (limit usage, the source saved workflow), and commits the decision atomically: the rule's new
 *                  schedule/trigger state, at most one occurrence per trigger key (`ON CONFLICT DO NOTHING` on the unique key), the
 *                  history rows and the notification work item. Two evaluators of one rule serialize on the row lock; a retried
 *                  evaluation of an advanced rule is a no-op.
 *
 * Nothing stored here is authority: no key, signature, quote, transaction or approval secret.
 */
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';
import type { StrategyInput } from '../engine/strategy-spec';
import type { Binding, WorkflowSource } from './binding.ts';
import type { AutomationKind, Definition } from './definition.ts';
import type { Spend, Usage } from './limits.ts';
import type { Period } from './schedule.ts';
import type { TriggerState } from './trigger.ts';

export type Owner = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
export type RuleState = 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'ARCHIVED';
export type Attention = 'WORKFLOW_CHANGED' | 'STRATEGY_STALE';
/**
 * BUILD-AUTOMATION-002: `DELEGATED_WITH_LIMITS` rules name their authorization lineage (`authorizationId`); both are immutable, and a delegated
 * rule's occurrences are handed to the delegated executor (`DELEGATED`) instead of waiting for the owner. CONFIRM_EACH_TIME is unchanged.
 */
export type ExecutionMode = 'CONFIRM_EACH_TIME' | 'DELEGATED_WITH_LIMITS';
export type RuleRecord = {
  readonly telegramEnabled?: boolean;
  /** Immutable Chat proposal identity and input digest. A schedule replacement is a different creation. */
  readonly proposal?: { readonly id: string; readonly digest: string };
  readonly ruleId: string; readonly owner: Owner; readonly name: string; readonly kind: AutomationKind; readonly state: RuleState;
  readonly executionMode: ExecutionMode; readonly authorizationId: string | null; readonly definition: Definition; readonly binding: Binding | null; readonly timezone: string;
  readonly nextEvaluationAt: Date | null; readonly scheduleCursor: Date | null; readonly lastEvaluationAt: Date | null; readonly lastOutcome: string | null;
  readonly lastObservation: Readonly<Record<string, unknown>> | null; readonly triggerState: TriggerState; readonly attention: Attention | null;
  readonly expiresAt: Date | null; readonly version: number; readonly createdAt: Date; readonly updatedAt: Date;
};
export type NewRule = Pick<RuleRecord, 'proposal' | 'ruleId' | 'owner' | 'name' | 'kind' | 'definition' | 'binding' | 'timezone' | 'expiresAt'> & {
  readonly nextEvaluationAt: Date; readonly scheduleCursor: Date | null;
  /** Delegated rules only: created PAUSED, bound to their authorization lineage; they become ACTIVE when the owner signs it. */
  readonly delegated?: { readonly authorizationId: string };
  /** A replacement of a PAUSED rule (schedule change) is created PAUSED too: changing a schedule never resumes anything. */
  readonly paused?: boolean };

export type OccurrenceState = 'PENDING_OWNER' | 'APPROVAL_CREATED' | 'COMPLETED' | 'DISMISSED' | 'EXPIRED' | 'DELEGATED';
export type OccurrenceKind = 'SCHEDULE' | 'PRICE' | 'WATCH';
export const OPEN_OCCURRENCE: readonly OccurrenceState[] = Object.freeze(['PENDING_OWNER', 'APPROVAL_CREATED']);
export type OccurrenceRecord = {
  readonly occurrenceId: string; readonly ruleId: string; readonly owner: Owner; readonly triggerKey: string; readonly kind: OccurrenceKind;
  readonly state: OccurrenceState; readonly strategy: StrategyInput | null; readonly workflowHash: string | null; readonly spend: Spend | null;
  readonly observation: Readonly<Record<string, unknown>> | null; readonly dueAt: Date; readonly expiresAt: Date; readonly handoffId: string | null;
  readonly outcome: string | null; readonly decidedAt: Date | null; readonly createdAt: Date; readonly updatedAt: Date;
  /** The workflow run of its approval has begun and not ended: it does not lapse by the hour. */ readonly running?: true;
};
export type NewOccurrence = Pick<OccurrenceRecord, 'occurrenceId' | 'triggerKey' | 'kind' | 'strategy' | 'workflowHash' | 'spend' | 'observation' | 'dueAt' | 'expiresAt'>;
export type EvaluationRecord = { readonly evaluationId: string; readonly ruleId: string; readonly at: Date; readonly outcome: string; readonly triggerKey: string | null;
  readonly occurrenceId: string | null; readonly observation: Readonly<Record<string, unknown>> | null; readonly detail: Readonly<Record<string, unknown>> | null };
export type NewEvaluation = Omit<EvaluationRecord, 'evaluationId' | 'ruleId'>;
export type NotificationRecord = { readonly occurrenceId: string; readonly channel: string; readonly status: 'QUEUED' | 'SKIPPED' | 'FAILED'; readonly code: string | null;
  readonly updatedAt: Date };

/** Reads the evaluator may make inside its locked transaction. */
export type EvaluationReads = {
  /**
   * The rule's counted occurrences in the current periods of its limits (`since` per period), excluding `except` — over the rule's lineage: the
   * rule and every rule it replaced (a schedule change keeps the same limits, so moving a schedule never resets a period or a cooldown).
   */
  readonly usage: (periodStarts: { readonly amount: Date | null; readonly count: Date | null }, except?: string, /** What the rule spends now: what it, or the one it took the place of, spent in another asset is under no cap in this one. */ asset?: string) => Promise<Usage>;
  /** The owner's saved workflow the binding came from: its current hash and version, or null when gone. */
  readonly source: (owner: Owner, source: WorkflowSource) => Promise<{ readonly workflowHash: string; readonly version: number } | null>;
};
/** What one evaluation commits. `occurrence` is inserted only if its trigger key is new; the commit reports whether it was. */
export type EvaluationCommit = {
  readonly nextEvaluationAt: Date; readonly scheduleCursor?: Date; readonly triggerState?: TriggerState; readonly lastOutcome: string;
  readonly lastObservation?: Readonly<Record<string, unknown>> | null; readonly attention?: Attention | null; readonly expire?: boolean;
  readonly occurrence?: NewOccurrence | null; readonly evaluations: readonly NewEvaluation[];
  /** BUILD-FLOFI-POSITION-GUARDIAN-001: the wallet left the account the Guardian was created in. The rule becomes PAUSED and what was waiting for its owner ends with `lastOutcome`. */ readonly pause?: true;
  /** Trigger keys of a Guardian's alerts whose every target is clear again: the ones still waiting end as CONDITION_CLEARED, and with `recovery` a linked chat is told once. */ readonly cleared?: readonly string[];
  /** Trigger keys of alerts whose targets are gone: they end with this outcome, and nobody is told that anything recovered. */ readonly ended?: { readonly keys: readonly string[]; readonly outcome: string };
  /** Trigger keys of alerts whose loans were liquidated since: they end as POSITION_LIQUIDATED, and the occurrence of this same commit tells of it. */ readonly replaced?: readonly string[];
  /** Nothing was read and nothing is said to have been: only the next check and the trigger state change, and the rule keeps its last outcome and the time of its last check. */ readonly postponed?: true;
};
export type EvaluationResult =
  | { readonly kind: 'SKIPPED'; readonly reason: 'NOT_FOUND' | 'NOT_ACTIVE' | 'NOT_DUE' | 'EDITED' }
  | { readonly kind: 'COMMITTED'; readonly rule: RuleRecord; readonly occurrence: OccurrenceRecord | null; readonly duplicate: boolean };

export interface AutomationStore {
  // ── Owner operations ─────────────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * Changes a rule in place. `changed`: what it decided and proposed so far no longer applies, so what is open ends and it starts over. `recheck` (default: `changed`): it is due from
   * `nextEvaluationAt` of `rule` on, and not when it would have been: a Guardian asked to look more often begins now, with everything it had told.
   */
  readonly editRule: (rule: NewRule, expectedVersion: number, telegramEnabled: boolean, changed: boolean, now: Date, recheck?: boolean) => Promise<RuleRecord>;
  /** A new ACTIVE rule; `AUTOMATION_RULE_LIMIT` past `maxRules` non-archived rules for the owner. */
  readonly createRule: (rule: NewRule, now: Date, maxRules: number, within?: (tx: Queryable, rule: RuleRecord) => Promise<void>) => Promise<RuleRecord>;
  readonly listRules: (owner: Owner) => Promise<readonly RuleRecord[]>;
  readonly getRule: (owner: Owner, ruleId: string) => Promise<RuleRecord | null>;
  /** Each of the owner's rules that took the place of another, or was started again from an ended one, with that one (`archiveReplaced`, `linkReused`). Oldest first. */
  readonly continuations: (owner: Owner) => Promise<readonly { readonly ruleId: string; readonly before: string }[]>;
  /**
   * Pause, resume or archive (compare-and-set on `version`): `AUTOMATION_NOT_FOUND`, `AUTOMATION_VERSION_CONFLICT`, or the database's
   * transition refusal. Resuming takes `nextEvaluationAt` (computed from now); archiving expires the rule's open occurrences.
   */
  readonly setState: (owner: Owner, ruleId: string, expectedVersion: number, next: 'ACTIVE' | 'PAUSED' | 'ARCHIVED', now: Date,
    resume?: { readonly nextEvaluationAt: Date; readonly scheduleCursor: Date | null }) => Promise<RuleRecord>;
  /**
   * A schedule change by replacement (the definition itself is immutable, AUTOMATION_RULE_IMMUTABLE). Runs inside `createRule`'s transaction
   * (`within`), after `replacement` was inserted: locks the owner's rule `ruleId`, compare-and-sets its `expectedVersion`, requires it
   * CONFIRM_EACH_TIME, ACTIVE or PAUSED and not waiting for a rebind (`attention`), archives it (its open occurrences end
   * `AUTOMATION_REPLACED`), records the link in both histories (the lineage `usage` follows), and re-counts the owner's live rules against `maxRules` (the caller admits one extra rule into `createRule` because this one leaves).
   * Any refusal rolls the whole replacement back. Returns the archived rule.
   */
  readonly archiveReplaced: (tx: Queryable, owner: Owner, ruleId: string, expectedVersion: number, replacement: RuleRecord, now: Date, maxRules: number) => Promise<RuleRecord>;
  /** Replaces the bound action (owner's explicit rebind) and clears `attention`. */
  readonly rebind: (owner: Owner, ruleId: string, expectedVersion: number, binding: Binding, now: Date) => Promise<RuleRecord>;
  readonly listOccurrences: (owner: Owner, filter: { readonly ruleId?: string; readonly open?: boolean; readonly applied?: boolean; readonly limit: number }, now: Date) => Promise<readonly OccurrenceRecord[]>;
  /** The latest occurrences of these rules that carry an action, at most `perRule` of each and `total` in all, oldest first. */
  readonly actedOccurrences: (owner: Owner, ruleIds: readonly string[], perRule: number, total: number, now: Date) => Promise<readonly OccurrenceRecord[]>;
  readonly getOccurrence: (owner: Owner, occurrenceId: string, now: Date) => Promise<OccurrenceRecord | null>;
  /**
   * When the latest occurrence its owner took up was due, over the rule's lineage: completed, or with an approval that was used. Null when there is none. One that was only proposed,
   * dismissed, opened and never used, or used with nothing paid in the end (never signed, reverted, cancelled) was not taken up.
   */
  readonly lastTaken: (owner: Owner, ruleId: string) => Promise<Date | null>;
  /**
   * Whether another occurrence of the same operation, of any of the owner's automations, may have moved something and has no final result yet: sent, or put in front of a wallet that never answered
   * (`walletBatchUnanswered`). A batch that is known to have run in part has one, and holds nothing back.
   */
  readonly unsettled: (owner: Owner, workflowHash: string, except: string) => Promise<boolean>;
  /** Inside `createRule`'s transaction (`within`): records in both histories that `created` started from the owner's ended rule `ruleId`, which stays ended. The lineage `usage` follows it. */
  readonly linkReused: (tx: Queryable, owner: Owner, ruleId: string, created: RuleRecord, now: Date) => Promise<void>;
  /** `outcomes`: only the records of these, counted by themselves. */
  readonly history: (owner: Owner, ruleId: string, limit: number, outcomes?: readonly string[]) => Promise<readonly EvaluationRecord[]>;
  /** When each of the owner's rules (or `ruleId` alone) last had more than its name or its notifications changed: evidence from before that is about another rule. */
  readonly lastEdits: (owner: Owner, ruleId?: string) => Promise<ReadonlyMap<string, Date>>;
  readonly notifications: (owner: Owner, occurrenceIds: readonly string[]) => Promise<readonly NotificationRecord[]>;
  /** The owner ends an open occurrence: DISMISSED (or COMPLETED for a watch report the owner acted on). */
  /** Ends an open occurrence; with `expectedHandoffId`, only if its handoff is still that one (AUTOMATION_OCCURRENCE_CHANGED otherwise). */
  readonly decide: (owner: Owner, occurrenceId: string, state: 'DISMISSED' | 'COMPLETED', outcome: string, now: Date, expectedHandoffId?: string | null) => Promise<OccurrenceRecord>;
  /**
   * The owner's handoff for an open occurrence: compare-and-set from the handoff it had (`expectedHandoffId`) to `handoffId`, while the
   * rule is ACTIVE with `expectedRuleVersion` and the occurrence open and unexpired; `check` re-validates the limits with reads inside the
   * same locked transaction. Returns the updated occurrence or a closed refusal.
   */
  readonly attachHandoff: (owner: Owner, occurrenceId: string, expected: { readonly handoffId: string | null; readonly ruleVersion: number }, handoffId: string, now: Date,
    check: (rule: RuleRecord, occurrence: OccurrenceRecord, reads: EvaluationReads) => Promise<string | null>) => Promise<{ readonly ok: true; readonly occurrence: OccurrenceRecord } | { readonly ok: false; readonly code: string }>;

  // ── Evaluator and scheduler ──────────────────────────────────────────────────────────────────────────────────────────────
  readonly ruleById: (ruleId: string) => Promise<RuleRecord | null>;
  readonly occurrenceById: (occurrenceId: string) => Promise<OccurrenceRecord | null>;
  /** Inserts one `automation.evaluate` work item per ACTIVE rule due at `now` (deduplicated by rule and due time); returns the count. */
  readonly enqueueDue: (now: Date, limit: number) => Promise<number>;
  /** One more line of history: the owner had a workflow prepared from this rule (`GUARDIAN_PREPARED`). It changes nothing else, and `detail` holds no figure. */
  readonly recordPrepared: (owner: Owner, ruleId: string, occurrenceId: string | null, detail: Readonly<Record<string, string>>, now: Date) => Promise<void>;
  /** One evaluation under the rule's row lock (see the module comment). `decide` must only use `reads` for database access. */
  readonly evaluate: (ruleId: string, now: Date, decide: (rule: RuleRecord, reads: EvaluationReads) => Promise<EvaluationCommit>, observedVersion?: number) => Promise<EvaluationResult>;
  /** Open occurrences past their expiry become EXPIRED; rules past their `expires_at` become EXPIRED. Returns the counts. */
  readonly expireLapsed: (now: Date, limit: number) => Promise<{ readonly occurrences: number; readonly rules: number }>;
  /** APPROVAL_CREATED occurrences whose handoff state the scheduler should look at: the applied ones first, in an order that changes with `pass`. */
  readonly awaitingApproval: (limit: number, pass: number) => Promise<readonly OccurrenceRecord[]>;
  /**
   * APPROVAL_CREATED → COMPLETED once its handoff was applied in the owner's workflow, or once its execution ended. `state`: DISMISSED for one that ended with nothing done, which then counts
   * against no limit. One that did a part of it (EXECUTION_PARTIAL) is completed: what it moved stays counted.
   */
  readonly completeApproval: (occurrenceId: string, handoffId: string, now: Date, outcome?: 'EXECUTION_RECONCILED' | 'EXECUTION_PARTIAL' | 'EXECUTION_FAILED' | 'EXECUTION_CANCELLED' | 'EXECUTION_EXPIRED', state?: 'COMPLETED' | 'DISMISSED') => Promise<boolean>;
  readonly recordNotification: (occurrenceId: string, channel: string, status: NotificationRecord['status'], code: string | null, now: Date) => Promise<void>;
  /** Retention: history older than 90 days, ended occurrences older than 400 days, used or expired link codes. */
  readonly purge: (now: Date) => Promise<void>;
  /** False until migration 0010 is installed: every automation operation then fails closed. */
  readonly schemaInstalled: () => Promise<boolean>;
}

/** Rule limits per owner (non-archived), and history page sizes. */
export const MAX_RULES_PER_OWNER = 25;
/** `listRules` answers the latest ones, ended ones too: an owner with more has older ones that are not in it. */
export const RULES_LISTED = 200;
export const PERIOD_KEYS: readonly Period[] = Object.freeze(['DAY', 'WEEK', 'MONTH']);

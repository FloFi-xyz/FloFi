// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: owner-scoped execution status and evidence reads shared by every surface (moved from the MCP
 * `get_execution_status` / `get_evidence` handlers without change). A run is read only AS one of the wallets the caller may read
 * (granted, linked or shared — the caller decides and names it in `accessBasis`); an absent run and another wallet's run are
 * indistinguishable, so an execution id is never an access grant. Only allowlisted public facts leave: never calldata, unsigned
 * transactions, nonces, Review commitments or journal internals.
 */
import { validateArtifact } from '@defi-workflow-engine/workflow-contracts/schemas';
import type { CloudRun } from '../server/flow-runtime.ts';
import type { McpRuntime as EngineRuntime } from '../mcp/runtime.ts';
import { refuse } from './refusal.ts';
import { firstInOrder, READ_FAN_OUT, started } from './bounded-reads.ts';
import { canonicalRunLifecycle } from '../domain/canonical-execution-status.ts';
// The Developer API reads the same lifecycle through the platform surface.
export { canonicalRunLifecycle };

export type OwnedRun = { readonly run: CloudRun; readonly owner: string };
type Row = Record<string, unknown>;

/** The run as the first of `wallets` that owns it, or `RUN_NOT_FOUND`; a runtime failure is refused with its own code. */
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: the wallets are the caller's own and each read is independent, so up to
 * `READ_FAN_OUT` of them are read ahead of the verdicts. The verdicts are still taken strictly in wallet order: the owner is the first wallet
 * in order that owns the run, and a failed read of an earlier wallet refuses before a later wallet's answer is looked at. A read past the
 * answer is dropped (the sequential loop never made it); one wallet is one read, exactly as before.
 */
export async function findOwnedRun(runtime: EngineRuntime, wallets: readonly string[], executionId: string): Promise<OwnedRun> {
  const found = await firstInOrder(wallets, READ_FAN_OUT, async (wallet): Promise<OwnedRun | null> => {
    const result = await runtime.run(executionId, wallet);
    if (!result.ok) return refuse(result.code);
    return result.value ? { run: result.value, owner: wallet } : null;
  });
  // Absent and not-granted are indistinguishable: an execution id is never an access grant.
  return found ?? refuse('RUN_NOT_FOUND');
}
/** Copies exactly `keys` whose values are scalars, null or dates (as ISO strings); anything else is dropped. */
export const pickRow = (value: unknown, keys: readonly string[]): Row => {
  const source = value && typeof value === 'object' ? value as Row : {}, out: Row = {};
  for (const key of keys) { const v = source[key]; if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) out[key] = v; else if (v instanceof Date) out[key] = v.toISOString(); }
  return out;
};

export type JournalPageRequest = { readonly after?: number | undefined; readonly limit?: number | undefined };

/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Solana lending flows (Kamino Lend, Jupiter Lend), whose repay runs state a repay outcome. */
export const SOLANA_LENDING_FLOWS: ReadonlySet<string> = new Set(['kamino-lending', 'jupiter-lend']);
const REPAY_OUTCOMES: ReadonlySet<unknown> = new Set(['FULLY_REPAID', 'RESIDUAL_DEBT', 'PARTIAL', 'NOT_CONFIRMED']);
export type LendingRepayFacts = { readonly repayOutcome: 'FULLY_REPAID' | 'RESIDUAL_DEBT' | 'PARTIAL' | 'NOT_CONFIRMED' | null; readonly residualDebt: string | null };
/**
 * The repay outcome a Solana lending run's reconciled evidence states, allowlisted (`publicExecution.repayOutcome` / `residualDebt`, raw units of the
 * repaid asset). Only `FULLY_REPAID` means no debt was left (a position read after landing showed none); `RESIDUAL_DEBT` names the debt still owed;
 * `NOT_CONFIRMED` is a repayment whose remaining debt was not verified. Null: nothing stated (not a repay, not reconciled yet, or unreadable) —
 * never "repaid in full".
 */
export function lendingRepayFacts(content: unknown): LendingRepayFacts {
  const execution = content && typeof content === 'object' ? (content as Row).publicExecution : null;
  const facts = execution && typeof execution === 'object' ? execution as Row : {};
  const repayOutcome = REPAY_OUTCOMES.has(facts.repayOutcome) ? facts.repayOutcome as NonNullable<LendingRepayFacts['repayOutcome']> : null;
  const residualDebt = repayOutcome && typeof facts.residualDebt === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(facts.residualDebt) ? facts.residualDebt : null;
  return { repayOutcome, residualDebt };
}
/** The repay facts of an owned Solana lending run (null facts until its evidence exists, or when it cannot be read now). */
async function lendingRepayFactsOf(runtime: EngineRuntime, run: CloudRun, executionId: string, owner: string): Promise<LendingRepayFacts> {
  if (!run.hasEvidence) return { repayOutcome: null, residualDebt: null };
  const evidence = await runtime.evidence(run.flow as Parameters<EngineRuntime['evidence']>[0], executionId, owner);
  return evidence.ok && evidence.value ? lendingRepayFacts(evidence.value.content) : { repayOutcome: null, residualDebt: null };
}
/** Status, attempts and one journal page of an owned run, as FloFi's durable state records them. */
export async function executionStatusView(runtime: EngineRuntime, found: OwnedRun, executionId: string, accessBasis: string, journal: JournalPageRequest = {}) {
  const { run, owner } = found;
  // BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: a Solana lending run's repay evidence does not depend on its journal page, so the
  // two owner-scoped reads start together. The journal is still judged first: its refusal wins, and the evidence read is then dropped.
  const journalPage = started(runtime.journal(executionId, owner, journal.after ?? null, journal.limit ?? 25));
  const repay = SOLANA_LENDING_FLOWS.has(run.flow) ? started(lendingRepayFactsOf(runtime, run, executionId, owner)) : null;
  const page = await journalPage();
  if (!page.ok) return refuse(page.code);
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the canonical lifecycle (domain/canonical-execution-status.ts) beside the flow's own status, so a client
  // never has to infer completion from a hash or a provider answer; `completed` is true only for a reconciled outcome.
  // A Solana lending run also states its repay outcome (allowlisted), so no surface says "repaid in full" unless the evidence does.
  const lending = repay ? await repay() : null;
  return { executionId: run.runId, flow: run.flow, status: run.status, lifecycle: canonicalRunLifecycle(run), provenance: run.provenance, owner, accessBasis,
    ...pickRow(run, ['errorCode', 'needsObservation', 'attentionRequired', 'hasEvidence', 'createdAt', 'updatedAt']), ...lending ?? {},
    attempts: (Array.isArray(run.attempts) ? run.attempts : []).slice(0, 64).map(a => pickRow(a, ['attemptId', 'step', 'state', 'transactionHash', 'reconciled', 'preparedAtBlock', 'updatedAt'])),
    journal: { items: (page.value?.items ?? []).map(e => pickRow(e, ['sequence', 'entryHash', 'level', 'entityId', 'attemptId', 'fromState', 'toState', 'recordedAt'])),
      next: page.value?.next ?? null } };
}

/**
 * The reconciled Evidence Bundle of an owned run with its own environment and outcome, exactly as FloFi recorded them (never
 * upgraded); `canonical` says whether the bundle validated against its schema. No evidence yet → `evidence: null` and a reason.
 */
export async function evidenceView(runtime: EngineRuntime, found: OwnedRun, executionId: string, accessBasis: string) {
  const { run, owner } = found;
  const base = { executionId: run.runId, flow: run.flow, provenance: run.provenance, status: run.status, owner, accessBasis };
  if (!run.hasEvidence) return { ...base, evidence: null, reason: 'NO_RECONCILED_EVIDENCE_YET' as const };
  const record = await runtime.evidence(run.flow as Parameters<EngineRuntime['evidence']>[0], executionId, owner);
  if (!record.ok) return refuse(record.code);
  if (!record.value) return { ...base, evidence: null, reason: 'NO_RECONCILED_EVIDENCE_YET' as const };
  const content = record.value.content as { bundle?: unknown; evidence?: unknown } | null;
  let bundle: unknown = null;
  for (const candidate of [content?.bundle, content?.evidence]) { try { bundle = validateArtifact('evidence-bundle', candidate); break; } catch { /* next */ } }
  return { ...base, evidence: { bundleHash: record.value.bundleHash, environment: record.value.environment, outcome: record.value.outcome, canonicalBundle: bundle,
    canonical: bundle !== null } };
}

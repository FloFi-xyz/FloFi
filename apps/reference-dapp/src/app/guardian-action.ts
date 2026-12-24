// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: the server actions of Guardians, for the Agents page, the Portfolio and the chat. Each one is the operation of the same name in
 * `server/guardian-operation.ts`, wallet by wallet: the wallets and rules a browser names are verified there, on every call, against the wallets this browser proved and the ones its signed-in
 * account holds. They are read by `/api/guardians`, not here: a page's actions run one at a time, and a list must not wait behind one.
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the chat names the account its page was loaded for (`scope`, `page-account.ts`): with another one signed in, nothing is read or changed. Without it each is as it always was.
 *
 * None of these signs, approves or submits anything. `prepareGuardian` returns a draft the owner simulates, reviews and signs in the ordinary flow.
 */
import type { ConditionPreviewView, GuardianChangeView, GuardianPrepareDetail, GuardianPrepareRequest, GuardianRuleRef, PreparedWorkflowView, RuleHistoryView } from '../automations/views';
import type { GuardianSettings } from '../domain/guardian-view';
import type { WorkflowOwner } from '../domain/saved-workflow';
import * as guardians from '../server/guardian-operation';
import { forPageAccount } from './page-account';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };

/** Creates one Guardian in each of these wallets. The same `proposalId` with the same settings never makes a second one: it completes the wallets that are missing. */
export async function createGuardian(draft: GuardianSettings, wallets: readonly WorkflowOwner[], proposalId: string, scope?: string): Promise<Result<GuardianChangeView>> {
  return forPageAccount(scope, () => guardians.createGuardian(draft, wallets, proposalId));
}
/** Gives these rules other settings, each from the version its owner saw. */
export async function editGuardian(rules: readonly GuardianRuleRef[], draft: GuardianSettings, scope?: string): Promise<Result<GuardianChangeView>> {
  return forPageAccount(scope, () => guardians.editGuardian(rules, draft));
}
/** DELETE archives: the rule is never evaluated again, and its history stays. */
export async function changeGuardian(rules: readonly GuardianRuleRef[], change: 'PAUSE' | 'RESUME' | 'DELETE', scope?: string): Promise<Result<GuardianChangeView>> {
  return forPageAccount(scope, () => guardians.changeGuardian(rules, change));
}
export async function guardianHistory(rule: Pick<GuardianRuleRef, 'namespace' | 'address' | 'ruleId'>, scope?: string): Promise<Result<RuleHistoryView>> {
  return forPageAccount(scope, () => guardians.guardianHistory(rule));
}
/** What a Guardian would watch in one wallet now. It saves nothing. A form that previews while its owner types uses `previewGuardianNow` (`guardian-reads.ts`), which holds up no other action. */
export async function previewGuardian(draft: GuardianSettings, wallet: WorkflowOwner): Promise<Result<ConditionPreviewView>> {
  return guardians.previewGuardian(draft, wallet);
}
/** Builds the workflow an alert, a Guardian or a position asks for, from what the server reads of that position now. */
export async function prepareGuardian(owner: WorkflowOwner, request: GuardianPrepareRequest, scope?: string): Promise<Result<PreparedWorkflowView> & { detail?: GuardianPrepareDetail }> {
  return forPageAccount(scope, () => guardians.prepareGuardian(owner, request));
}

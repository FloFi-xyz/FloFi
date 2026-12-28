// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-005: what the chat said the last plan it proposed would cost, for "how much is it in all?" asked before that plan is simulated. It is kept for exactly that plan and those wallets, in
 * this page's memory alone: once one of them changes, or there is a simulation, it answers nothing.
 */
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { Command } from '../domain/commands';
import type { PlanCosts } from '../domain/copilot-conversation';
import { editorReducer } from '../domain/editor';
import type { Workflow } from '../domain/initial-workflow';

const KEPT_MS = 10 * 60_000;
type Wallets = { readonly evm: string | null; readonly solana: string | null };
const whoOf = ({ evm, solana }: Wallets) => `${evm?.toLowerCase() ?? ''}|${solana ?? ''}`;
let last: { readonly plan: string; readonly who: string; readonly costs: PlanCosts; readonly at: number } | null = null;
/** The steps of a workflow with all they hold, apart from its revision. */
const planOf = (workflow: Workflow): string => JSON.stringify(workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).map(({ actionType, chainId, inputs, userConstraints }) => [actionType, chainId, inputs, userConstraints]));

export function rememberPlanCosts(workflow: Workflow, command: Command, context: ReviewContext, wallets: Wallets, costs: PlanCosts): void {
  try { const made = editorReducer({ workflow, error: null }, command, context); last = made.error ? null : { plan: planOf(made.workflow), who: whoOf(wallets), costs, at: Date.now() }; } catch { last = null; }
}
/** The estimate of this very plan, or null. */
export const planCosts = (workflow: Workflow, wallets: Wallets): PlanCosts | null => last && Date.now() - last.at < KEPT_MS && last.who === whoOf(wallets) && last.plan === planOf(workflow) ? last.costs : null;

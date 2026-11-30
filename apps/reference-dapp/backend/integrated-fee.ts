// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the integrated platform fee planner for the API's flow coordinators. The flow registry loads under plain
 * Node at startup; the planner's policy modules load on first use through the backend's source-resolution hook (as `platform-fee-api.ts` does),
 * so the API's startup and `check-schema` never depend on them. The treasury is read from THIS process's trusted environment only.
 */
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { IntegratedFeePlan } from '../src/platform-fee/integrated-leg.ts';
import { collectionBlocker } from '../src/platform-fee/activation.ts';
import { installSourceResolution } from './source-resolution.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Modules = { readonly integrated: typeof import('../src/platform-fee/integrated.ts'); readonly strategy: typeof import('../src/engine/strategy-engine.ts') };
let planner: Promise<Modules> | null = null;
/**
 * `workflowStep`: whether an open workflow run's step expects exactly this reviewed workflow in this flow (the owner runs that step through the
 * flow's own coordinator). Such a step is never charged on its own: its workflow decides (a fee paid by one step would be owed even if a later
 * one failed, and its input may be an earlier step's output). Unknown is treated as a step (never charged).
 */
export function lazyIntegratedFeePlanner(env: Env, workflowStep?: ((workflowHash: string) => Promise<boolean>) | null): (workflow: SemanticWorkflow) => Promise<IntegratedFeePlan> {
  return async workflow => {
    // Collection not active (the default): nothing is loaded and nothing changes for the operation.
    const blocker = collectionBlocker(env);
    if (blocker !== null) return { kind: 'INACTIVE', code: blocker };
    let modules: Modules;
    try { modules = await (planner ??= (installSourceResolution(), Promise.all([import('../src/platform-fee/integrated.ts'), import('../src/engine/strategy-engine.ts')])
      .then(([integrated, strategy]) => ({ integrated, strategy }))
      .catch((cause: unknown) => { planner = null; throw cause; }))); }
    // The planner could not load: the operation stays available and is not charged (the next request tries again).
    catch { return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_PLANNER_UNAVAILABLE', line: null }; }
    // A module that failed to load is never cached: the next request tries again (and is refused, never charged, meanwhile).
    const plan = modules.integrated.integratedFeePlan(env, workflow as never, { supported: true });
    if (plan.kind !== 'COLLECT') return plan;
    // Without the open-run step check a coordinator never composes a leg (it cannot tell a direct execution from a workflow step).
    if (!workflowStep) return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NOT_ONE_TRANSACTION', line: plan.line };
    const step = await (async () => workflowStep(modules.strategy.semanticWorkflowHash(workflow as never)))().catch(() => true);
    return step ? { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NOT_ONE_TRANSACTION', line: plan.line } : plan;
  };
}

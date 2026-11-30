// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the integrated platform fee planner for the API's flow coordinators. The flow registry loads under plain
 * Node at startup; the planner's policy modules load on first use through the backend's source-resolution hook (as `platform-fee-api.ts` does),
 * so the API's startup and `check-schema` never depend on them. The treasury is read from THIS process's trusted environment only.
 */
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { IntegratedFeePlan } from '../src/platform-fee/integrated-leg.ts';
import { installSourceResolution } from './source-resolution.ts';

type Env = Readonly<Record<string, string | undefined>>;
let planner: Promise<typeof import('../src/platform-fee/integrated.ts')> | null = null;
export function lazyIntegratedFeePlanner(env: Env): (workflow: SemanticWorkflow) => Promise<IntegratedFeePlan> {
  return async workflow => {
    const module = await (planner ??= (installSourceResolution(), import('../src/platform-fee/integrated.ts')));
    return module.integratedFeePlan(env, workflow as never, { supported: true });
  };
}

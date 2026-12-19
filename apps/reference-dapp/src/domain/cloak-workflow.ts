// SPDX-License-Identifier: AGPL-3.0-only
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { CanvasExecution } from './canvas-execution';
import { phaseCompletesStep } from './execution-phase';
import type { CloakSeed } from './cloak-intent';

export const privateActions = ['deposit','transfer','withdraw','swap','batch','payroll'] as const;
export type PrivateAction = typeof privateActions[number];
export type PrivateStep = { action: PrivateAction; fields: CloakSeed };

// Only the secured composer resolves fields. Neither a public adapter nor an agent can turn a placeholder into a transaction.
export function privateWorkflow(workflowId: string, revision: number, steps: readonly PrivateStep[]): SemanticWorkflow {
  if (!steps.length || steps.length > 1024) throw new Error('CLOAK_WORKFLOW_INVALID');
  return { schemaVersion: '1.0.0', workflowId, revision, resourceEdges: [], nodes: steps.map(({ action, fields }, index) => {
    if (!privateActions.includes(action) || fields.kind !== (action === 'payroll' ? 'batch' : action)) throw new Error('CLOAK_WORKFLOW_INVALID');
    return { nodeId: 'private-' + (index + 1), actionType: 'privacy.' + action, actionSchemaVersion: '1.0.0',
      chainId: SOLANA_MAINNET_CHAIN, requiredCapabilities: ['privacy.review'], adapterConstraints: { adapters: [], protocols: ['cloak'] },
      inputs: [], expectedOutputs: [], dependencies: index ? ['private-' + index] : [], userConstraints: [], failurePolicy: 'ABORT',
      requiredAuthorizationClass: 'MODE_A', lockedParameters: [], editableBounds: [] };
  }) };
}

export function privateSteps(seed: CloakSeed): PrivateStep[] {
  const steps: PrivateStep[] = [];
  for (let cursor: CloakSeed | undefined = seed; cursor; cursor = cursor.next) {
    if (cursor.kind === 'balance') throw new Error('CLOAK_WORKFLOW_INVALID');
    const { next, ...fields } = cursor;
    void next;
    steps.push({ action: cursor.kind, fields });
  }
  return steps;
}

export type PublicPrefix = { workflowId: string; revision: number; nodes: readonly string[] };
export function publicPrefix(source: { workflowId: string; revision: number; nodes: readonly { nodeId: string; chainId: string }[] }): PublicPrefix | null {
  if (!source.nodes.length || source.nodes.some(n => n.chainId !== SOLANA_MAINNET_CHAIN || n.nodeId.startsWith('private-'))) return null;
  return { workflowId: source.workflowId, revision: source.revision, nodes: source.nodes.map(n => n.nodeId) };
}
export function prefixSettled(required: PublicPrefix, current: PublicPrefix | null, execution: CanvasExecution | null) {
  return samePrefix(required, current) && !!execution?.settled && execution.started &&
    execution.workflowId === required.workflowId && execution.revision === required.revision && required.nodes.every(id => {
      const phase = execution.nodes[id]?.phase;
      return !!phase && phaseCompletesStep(phase);
    });
}

/** In-memory slots only. These IDs do not identify the encrypted workflow, wallet or operations. */
export type PrivateCanvasProjection = {
  slots: { id: string; mount: (host: HTMLDivElement | null) => void }[];
  after: readonly string[];
};

export function samePrefix(required: PublicPrefix, current: PublicPrefix | null) {
  return !!current && current.workflowId === required.workflowId && current.revision === required.revision &&
    current.nodes.length === required.nodes.length && required.nodes.length > 0 && required.nodes.every((id,i) => current.nodes[i] === id);
}

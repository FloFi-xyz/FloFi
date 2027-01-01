// SPDX-License-Identifier: AGPL-3.0-only
import { BITCOIN_MAINNET } from '@defi-workflow-engine/workflow-contracts';
import { EVM_WALLET_NETWORKS } from '../wallet/evm-networks';
import { JUPITER_SOLANA_MAINNET, ORCA_WHIRLPOOLS_DEVNET } from '@defi-workflow-engine/action-registry';
import type { Workflow } from './initial-workflow';
import { routerDetails, ROUTER_NETWORK_OPTIONS } from './router-authoring';

export const WORKFLOW_STAGES = ['Build', 'Simulate', 'Execute'] as const;
export type WorkflowStage = (typeof WORKFLOW_STAGES)[number];
export const STAGE_GUIDANCE: Readonly<Record<WorkflowStage, { purpose: string; detail: string }>> = Object.freeze({
  Build: { purpose: 'Compose your workflow', detail: 'Arrange actions and configure their parameters, then continue to Simulate.' },
  Simulate: { purpose: 'Understand the outcome', detail: 'Inspect the route, expected results and risks. Review the Strategy Manifest before authorizing.' },
  Execute: { purpose: 'Authorize and track execution', detail: 'Confirm each required wallet action, follow reconciliation and inspect the final evidence.' },
});

/** Display only. Unknown chains retain their canonical identity; labels imply no execution capability. */
export function shellChainLabel(chain: string): string {
  if (chain === 'mock:local') return 'Local mock';
  const evm = EVM_WALLET_NETWORKS.find(network => network.chain === chain);
  if (evm) return evm.label;
  for (const option of Object.values(ROUTER_NETWORK_OPTIONS)) {
    if (option.pair.destination.chainId === chain) return option.destinationLabel;
  }
  if (chain === 'eip155:31337') return 'Local fork (31337)';
  if (chain === 'eip155:10') return 'Optimism';
  if (chain === JUPITER_SOLANA_MAINNET.chain) return JUPITER_SOLANA_MAINNET.network;
  // BTC-NATIVE-001: Bitcoin Mainnet, a delivery destination only.
  if (chain === BITCOIN_MAINNET) return 'Bitcoin';
  if (chain === ORCA_WHIRLPOOLS_DEVNET.chain) return ORCA_WHIRLPOOLS_DEVNET.network;
  return chain;
}

/**
 * KAN-122: the network the header may ask the wallet for: the one of the step that now needs its owner. `null` asks for none: the steps are done, what is on screen is a saved
 * run still being checked, or a grouped run whose every request changes the network itself. Without a sequence the workflow's own first network stands (`undefined`).
 */
export function attentionChain({ stepChain, sequence, settled }: { readonly stepChain: string | null; readonly sequence: { readonly finished?: boolean } | null | undefined; readonly settled: boolean }): string | null | undefined {
  return settled || sequence?.finished ? null : sequence ? stepChain : undefined;
}
/** A projection of the existing IR, never an authoring representation or authorization decision. */
export function workflowShellContext(workflow: Workflow) {
  const actions = workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
  const chains = new Set<string>();
  for (const node of actions) {
    chains.add(node.chainId);
    const router = routerDetails(node);
    if (router) chains.add(ROUTER_NETWORK_OPTIONS[router.network].pair.destination.chainId);
  }
  const firstAction = workflow.nodes.find(node => !node.actionType.startsWith('mock-'));
  return {
    workflowId: workflow.workflowId,
    revision: workflow.revision,
    actionCount: actions.length,
    chains: [...chains].map(shellChainLabel),
    requiredChain: firstAction?.chainId ?? null,
  };
}

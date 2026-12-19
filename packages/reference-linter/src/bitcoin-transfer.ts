// SPDX-License-Identifier: AGPL-3.0-only
import { isBitcoinTransferNode, readBitcoinTransferNode, TRANSFER_ACTION, type BitcoinTransferFields, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
/**
 * BUILD-BITCOIN-WALLET-003: one isolated native BTC transfer on Bitcoin Mainnet; templates may coexist, nothing may connect. The source wallet, its
 * spendable outpoints, the fee and the exact transaction are decided and verified by the `bitcoin-transfer` flow at Simulate and Review.
 */
export function validateBitcoinTransferWorkflow(workflow: SemanticWorkflow): BitcoinTransferFields {
  const nodes = workflow.nodes.filter(n => n.actionType === TRANSFER_ACTION);
  if (nodes.length !== 1 || workflow.nodes.some(n => n.actionType !== TRANSFER_ACTION && !n.actionType.startsWith('mock-')) ||
      workflow.resourceEdges.some(e => e.fromNodeId === nodes[0]?.nodeId || e.toNodeId === nodes[0]?.nodeId) ||
      workflow.nodes.some(n => n.dependencies.includes(nodes[0]?.nodeId ?? '')) || nodes[0]!.dependencies.length) throw new Error('BITCOIN_TRANSFER_ISOLATED_ONLY');
  if (!isBitcoinTransferNode(nodes[0]!)) throw new Error('BITCOIN_TRANSFER_PORTS_INVALID');
  return readBitcoinTransferNode(nodes[0]!);
}

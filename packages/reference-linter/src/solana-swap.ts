// SPDX-License-Identifier: AGPL-3.0-only
import { readExactInputSwap, EXACT_INPUT_SWAP_ACTION, createExactInputSwapNode, type SemanticWorkflow, type ExactInputSwapFields } from '@defi-workflow-engine/workflow-contracts';
import { solanaSwapRuntime, solanaSwapTokenOn } from '@defi-workflow-engine/action-registry';

export const isSolanaSwapNode = (node: { actionType: string; chainId: string }) =>
  node.actionType === EXACT_INPUT_SWAP_ACTION && node.chainId.startsWith('solana:');

/**
 * The canonical swap on a verified Solana runtime (mainnet-beta via Jupiter, Devnet via Orca Whirlpools):
 * one isolated node, the runtime's listed mints (or, on mainnet-beta, an exact unlisted mint that Simulate verifies on chain) and its single provider.
 */
export function validateSolanaSwapWorkflow(workflow: SemanticWorkflow): ExactInputSwapFields {
  const nodes = workflow.nodes.filter(isSolanaSwapNode);
  const id = nodes[0]?.nodeId ?? '';
  if (nodes.length !== 1 || workflow.nodes.some(n => n.nodeId !== id && !n.actionType.startsWith('mock-')) ||
      workflow.resourceEdges.some(e => e.fromNodeId === id || e.toNodeId === id) ||
      workflow.nodes.some(n => n.dependencies.includes(id))) throw new Error('SOLANA_SWAP_ISOLATED_ONLY');
  const node = nodes[0]!;
  const fields = readExactInputSwap(node);
  const runtime = solanaSwapRuntime(fields.chain);
  if (!runtime) throw new Error('SOLANA_CLUSTER_UNSUPPORTED');
  const input = solanaSwapTokenOn(fields.chain, fields.input.address, fields.input.decimals), output = solanaSwapTokenOn(fields.chain, fields.output.address, fields.output.decimals);
  if (!input || !output || input.mint === output.mint) throw new Error('SOLANA_MINT_UNSUPPORTED');
  if (fields.protocols.length !== 1 || fields.protocols[0] !== runtime.protocol) throw new Error('SOLANA_SWAP_PROVIDER_UNSUPPORTED');
  if (fields.slippageBps < 1 || fields.slippageBps > runtime.maximumSlippageBps) throw new Error('SOLANA_SLIPPAGE_OUT_OF_RANGE');
  if (BigInt(fields.amount) > BigInt(input.maximumAmount) || (runtime.realFunds ? BigInt(fields.maximumAmount) > BigInt(input.maximumAmount) || BigInt(fields.amount) > BigInt(fields.maximumAmount) : fields.maximumAmount !== input.maximumAmount)) throw new Error('AMOUNT_OUT_OF_RANGE');
  // Closed declaration: the node must be byte-equivalent to the canonical construction.
  const canonical = createExactInputSwapNode(node.nodeId, fields);
  const sorted = (v: unknown): string => JSON.stringify(v, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item);
  if (sorted(node) !== sorted(canonical)) throw new Error('SOLANA_SWAP_DECLARATION_INVALID');
  return fields;
}

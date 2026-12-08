// SPDX-License-Identifier: AGPL-3.0-only
import { isJupiterPerpsNode, readJupiterPerpsNode, type JupiterPerpsFields, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { JUPITER_PERPS_MAINNET, jupiterPerpsMarket } from '@defi-workflow-engine/action-registry';

const fail = (code: string): never => { throw new Error(`JUPITER_PERPS_${code}`); };

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: one isolated Jupiter Perps step on Solana mainnet-beta. Templates may coexist; no other financial node,
 * resource edge or dependency may. The closed canonical node must name the registered network and market; the input collateral of an open and
 * the proceeds of a close are exactly the registry's USDC (mint and decimals; a symbol never selects); the slippage is inside the registry's
 * range. Protocol limits (minimum collateral, leverage range) are not restated here: the protocol answers them at Simulate, where the owner,
 * the position and every amount are read again.
 */
export function validateJupiterPerpsWorkflow(workflow: SemanticWorkflow): JupiterPerpsFields {
  const nodes = workflow.nodes.filter(isJupiterPerpsNode), id = nodes[0]?.nodeId ?? '';
  if (nodes.length !== 1 || workflow.nodes.some(n => n.nodeId !== id && !n.actionType.startsWith('mock-')) ||
      workflow.nodes.filter(n => n.nodeId === id).length !== 1 || workflow.resourceEdges.length || workflow.nodes.some(n => n.dependencies.length)) fail('ISOLATED_ONLY');
  const fields = readJupiterPerpsNode(nodes[0]!), P = JUPITER_PERPS_MAINNET;
  if (fields.chain !== P.chain) fail('NETWORK_UNSUPPORTED');
  if (!jupiterPerpsMarket(fields.market)) fail('MARKET_UNSUPPORTED');
  const token = fields.operation === 'open' ? fields.collateral : fields.receive;
  if (token.mint !== P.collateral.mint || token.decimals !== P.collateral.decimals) fail('ASSET_UNSUPPORTED');
  if (fields.slippageBps < P.minimumSlippageBps || fields.slippageBps > P.maximumSlippageBps) fail('SLIPPAGE_OUT_OF_RANGE');
  return fields;
}

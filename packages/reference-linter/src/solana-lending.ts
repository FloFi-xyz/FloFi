// SPDX-License-Identifier: AGPL-3.0-only
import { isSolanaLendingNode, readSolanaLendingNode, SOLANA_LENDING_DEFAULT_POSITION, type SemanticWorkflow, type SolanaLendingFields } from '@defi-workflow-engine/workflow-contracts';
import { solanaLendingAssetOf, solanaLendingMarket, solanaLendingProfile } from '@defi-workflow-engine/action-registry';

/** The protocols' uint64 "everything" sentinel (Kamino full repay / withdraw-all, Jupiter Lend Earn deposit-all / withdraw-all). */
const U64_MAX = (1n << 64n) - 1n;
const fail = (code: string): never => { throw new Error(`SOLANA_LENDING_${code}`); };

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: one isolated Solana lending step (Kamino Lend or Jupiter Lend) on the shared supply / borrow / repay /
 * withdraw actions. Templates may coexist; nothing may connect to it, depend on it or be depended on. The closed canonical node must name a
 * registered profile and market of its own protocol, an operation that market supports, and exactly the registry asset that operation moves
 * (mint, decimals and token program; a symbol never selects). Everything is re-read from the chain at Simulate.
 */
export function validateSolanaLendingWorkflow(workflow: SemanticWorkflow): SolanaLendingFields {
  const nodes = workflow.nodes.filter(isSolanaLendingNode);
  const id = nodes[0]?.nodeId ?? '';
  // Same isolation as the compiler's intent: one financial node, no resource edges and no dependency anywhere in the workflow.
  if (nodes.length !== 1 || workflow.nodes.some(n => n.nodeId !== id && !n.actionType.startsWith('mock-')) || workflow.nodes.filter(n => n.nodeId === id).length !== 1 ||
      workflow.resourceEdges.length || workflow.nodes.some(n => n.dependencies.length)) fail('ISOLATED_ONLY');
  const fields = readSolanaLendingNode(nodes[0]!);
  const profile = solanaLendingProfile(fields.protocol, fields.chain) ?? fail('NETWORK_UNSUPPORTED');
  // The market address selects the market within its own protocol only: a Kamino reserve is never a Jupiter Lend market, nor the reverse.
  const market = solanaLendingMarket(profile, fields.market) ?? fail('MARKET_UNSUPPORTED');
  if (market.protocol !== fields.protocol) fail('MARKET_UNSUPPORTED');
  const asset = solanaLendingAssetOf(market, fields.operation) ?? fail('OPERATION_UNSUPPORTED');
  if (asset.mint !== fields.asset.mint || asset.decimals !== fields.asset.decimals || asset.program !== fields.asset.program) fail('ASSET_MISMATCH');
  // Jupiter Lend Earn has no position account: its shares are the owner's jlToken balance.
  if (market.product === 'JUPITER_EARN' && fields.position !== SOLANA_LENDING_DEFAULT_POSITION) fail('POSITION_INVALID');
  // A raw amount equal to the protocols' "everything" sentinel would turn an exact amount into a full exit; FULL is its own declared mode.
  const amount = BigInt(fields.amount);
  if (amount <= 0n || amount >= U64_MAX) fail('AMOUNT_OUT_OF_RANGE');
  return fields;
}

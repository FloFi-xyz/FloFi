// SPDX-License-Identifier: AGPL-3.0-only
import { batchPaymentDetails, type BatchPaymentInput } from './batch-payment-authoring';
import { reviewContextForChain, type ReviewContext } from '@defi-workflow-engine/reference-linter';
import { isLendingComposition, LENDING_NODE_IDS, workflowDependencyOrder, type ConcentratedLiquidityManagement } from '@defi-workflow-engine/workflow-contracts';
import type { Workflow } from './initial-workflow';
import { canDeleteCanvasNode } from './canvas-keyboard';
import { SWAP_ACTION, swapDetails } from './swap-authoring';
import { solanaSwapDetails, solanaSwapLabels, type SolanaSwapInput } from './jupiter-authoring';
import { routerDetails, routerInputOf, ROUTER_NETWORK_OPTIONS, ROUTER_ROUTING_LABEL, type RouterBridgeInput, type RouterNetwork } from './router-authoring';
import { universalBridgeDetails, universalInputOf, UNIVERSAL_BRIDGE_ROUTING_LABEL, type UniversalBridgeInput } from './universal-bridge-authoring';
import { borrowDetails, lendingProfileFor, repayDetails, supplyDetails, withdrawDetails, type SupplyInput, type WithdrawInput } from './supply-authoring';
import { aaveEnvironment } from '@defi-workflow-engine/action-registry';
import { uniswapLiquidityDetails, uniswapLiquidityInputOf, type UniswapLiquidityInput } from './uniswap-liquidity-authoring';
import { solanaLiquidityDetails, solanaLiquidityInputOf, type SolanaLiquidityInput } from './solana-liquidity-authoring';
import { lendingDetails, type LendingInput } from './lending-authoring';
import { catalogSwapDetails, type CatalogSwapNetwork } from './catalog-swap-authoring';
import { robinhoodLiquidityDetails, robinhoodLiquidityInputOf, type RobinhoodLiquidityInput } from './robinhood-liquidity-authoring';
import { transferDetails, type RobinhoodTransferInput } from './robinhood-transfer-authoring';
import { networkIdentity } from './network-registry';
import type { LiquidityPositionProtocol } from './liquidity-positions';
import { solanaLendingDetails, type SolanaLendingDetails, type SolanaLendingInput } from './solana-lending-authoring';

/**
 * BUILD-COPILOT-002: ordered, typed descriptions of the canonical workflow's steps, read only from the IR through the
 * existing `*Details` readers. AI-agnostic and read-only: nothing here edits, quotes or observes a chain.
 */
export type StepKind = 'SWAP' | 'BRIDGE' | 'SUPPLY' | 'BORROW' | 'REPAY' | 'WITHDRAW' | 'LIQUIDITY' | 'TRANSFER' | 'BATCH_PAYMENT' | 'TEMPLATE' | 'OTHER';
export type StepDetail =
  | { readonly type: 'EVM_SWAP'; readonly network: 'Base' | 'Base Sepolia' | 'Ethereum Sepolia'; readonly from: 'USDC' | 'WETH'; readonly to: 'USDC' | 'WETH'; readonly amount: string;
      readonly slippage: string }
  | { readonly type: 'SOLANA_SWAP'; readonly input: SolanaSwapInput }
  | { readonly type: 'ROUTER'; readonly input: RouterBridgeInput; readonly network: RouterNetwork }
  /** BUILD-CROSSCHAIN-UNIVERSAL-001: the universal bridge (five mainnets, real funds). */
  | { readonly type: 'UNIVERSAL_BRIDGE'; readonly input: UniversalBridgeInput; readonly inputSymbol?: string; readonly outputSymbol?: string }
  | { readonly type: 'AAVE'; readonly operation: 'SUPPLY' | 'BORROW' | 'REPAY'; readonly input: SupplyInput }
  | { readonly type: 'AAVE_WITHDRAW'; readonly input: WithdrawInput }
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend or Jupiter Lend step (Solana mainnet-beta, real funds). `input` re-authors exactly this
   * step (`createSolanaLendingWorkflowNode`); `details` are its display facts (protocol, registry market, exact asset, amount mode, position).
   */
  | { readonly type: 'SOLANA_LENDING'; readonly operation: 'SUPPLY' | 'BORROW' | 'REPAY' | 'WITHDRAW'; readonly input: SolanaLendingInput; readonly details: SolanaLendingDetails }
  | { readonly type: 'UNISWAP_LIQUIDITY'; readonly input: UniswapLiquidityInput; readonly lowerPrice: string; readonly upperPrice: string }
  | { readonly type: 'ORCA_LIQUIDITY'; readonly input: SolanaLiquidityInput; readonly lowerPrice: string; readonly upperPrice: string }
  /** BUILD-RH-002: a catalog-network swap (Robinhood Chain: USDG, WETH, Stock Tokens; BUILD-BASE-001 Base: its validated catalog). */
  | { readonly type: 'CATALOG_SWAP'; readonly network: CatalogSwapNetwork; readonly from: string; readonly to: string; readonly amount: string; readonly slippage: string }
  /** BUILD-RH-002: a catalog-network Uniswap v3 position on a catalog pair; prices are `priceUnit` (token0 per token1) at the range edges. */
  | { readonly type: 'CATALOG_LIQUIDITY'; readonly input: RobinhoodLiquidityInput; readonly lowerPrice: string; readonly upperPrice: string; readonly priceUnit: string;
      readonly fullRange: boolean }
  /**
   * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: an existing position's management operation, read from the node's canonical marker (collect, remove a
   * share, exit, exit and close). Never a deposit: it is described, explained and simulated as that operation, and no authoring command re-creates it.
   */
  | { readonly type: 'LIQUIDITY_POSITION'; readonly protocol: LiquidityPositionProtocol; readonly chain: string; readonly network: string; readonly tokenA: string;
      readonly tokenB: string; readonly fee: number; readonly management: ConcentratedLiquidityManagement }
  /** BUILD-BASE-001: a transfer (native ETH, or a catalog token on a catalog network) to the connected owner or an explicit recipient. */
  | { readonly type: 'TRANSFER'; readonly input: RobinhoodTransferInput }
  /** BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: one Batch Payment (several recipients, one asset, one mainnet; KAN-20: EVM or Solana). */
  | { readonly type: 'BATCH_PAYMENT'; readonly input: BatchPaymentInput; readonly total: string }
  | { readonly type: 'LENDING_COMPOSITION'; readonly role: 'SUPPLY' | 'BORROW' | 'SWAP'; readonly input: LendingInput }
  | { readonly type: 'TEMPLATE'; readonly template: string }
  | { readonly type: 'OTHER'; readonly actionType: string };
export type WorkflowStep = {
  readonly index: number; readonly nodeId: string; readonly kind: StepKind; readonly detail: StepDetail;
  readonly protocol: string; readonly network: string;
  /** Test tokens (Base Sepolia, Arbitrum Sepolia, Solana Devnet, templates) or real funds; null when unknown. */
  readonly testFunds: boolean | null;
  readonly failurePolicy: string; readonly authorization: string; readonly dependencies: readonly string[]; readonly removable: boolean;
};

const CHAIN_LABEL: Readonly<Record<string, string>> = { 'eip155:8453': 'Base', 'eip155:84532': 'Base Sepolia', 'eip155:42161': 'Arbitrum One',
  'eip155:421614': 'Arbitrum Sepolia', 'eip155:11155111': 'Ethereum Sepolia', 'eip155:4663': 'Robinhood Chain', 'mock:local': 'local template' };
const TEST_CHAINS: ReadonlySet<string> = new Set(['eip155:84532', 'eip155:421614', 'eip155:11155111', 'mock:local']);
const MAIN_CHAINS: ReadonlySet<string> = new Set(['eip155:8453', 'eip155:42161', 'eip155:4663']);
const LENDING_ROLE = { 'lending-supply': 'SUPPLY', 'lending-borrow': 'BORROW', 'lending-swap': 'SWAP' } as const;

type Node = Workflow['nodes'][number];
type Described = Pick<WorkflowStep, 'kind' | 'detail' | 'protocol' | 'network' | 'testFunds'>;
function describe(node: Node, workflow: Workflow, context: ReviewContext): Described {
  const read = <T>(reader: () => T): T | null => { try { return reader(); } catch { return null; } };
  const lending = isLendingComposition(workflow) && (LENDING_NODE_IDS as readonly string[]).includes(node.nodeId) ? lendingDetails(workflow) : null;
  if (lending) {
    const role = LENDING_ROLE[node.nodeId as keyof typeof LENDING_ROLE];
    return { kind: role, detail: { type: 'LENDING_COMPOSITION', role, input: lending }, protocol: role === 'SWAP' ? 'Uniswap v3' : 'Aave V3',
      network: 'Base Sepolia', testFunds: true };
  }
  const solana = read(() => solanaSwapDetails(node));
  if (solana) return { kind: 'SWAP', detail: { type: 'SOLANA_SWAP', input: solana }, protocol: solanaSwapLabels(solana.network).provider,
    network: solana.network, testFunds: solana.network === 'Solana Devnet' };
  const routed = read(() => routerDetails(node));
  if (routed) {
    const option = ROUTER_NETWORK_OPTIONS[routed.network];
    return { kind: 'BRIDGE', detail: { type: 'ROUTER', input: routerInputOf(routed), network: routed.network },
      protocol: `Cross-chain Router (${ROUTER_ROUTING_LABEL[routed.routing]})`, network: `${option.sourceLabel} → ${option.destinationLabel}`,
      testFunds: routed.network === 'testnet' };
  }
  const universal = read(() => universalBridgeDetails(node));
  if (universal) return { kind: 'BRIDGE', detail: { type: 'UNIVERSAL_BRIDGE', input: universalInputOf(universal), inputSymbol: universal.inputSymbol, outputSymbol: universal.outputSymbol },
    protocol: `Universal Cross-chain Router (${UNIVERSAL_BRIDGE_ROUTING_LABEL[universal.routing]})`, network: `${universal.sourceLabel} → ${universal.destinationLabel}`, testFunds: false };
  // Test funds on the testnet Aave profiles; BUILD-BASE-001 Base mainnet lends real funds.
  const lendingTestFunds = (input: { network: string; asset: string }) => {
    // A label the token list resolves differently never crashes the step list; the network alone says whether funds are real.
    try { return aaveEnvironment(lendingProfileFor(input.network, input.asset)) !== 'MAINNET'; } catch { return /Sepolia/i.test(input.network); }
  };
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend / Jupiter Lend steps (the Aave readers below answer null for them).
  const solanaLending = solanaLendingDetails(node);
  if (solanaLending) {
    const operation = solanaLending.action.toUpperCase() as 'SUPPLY' | 'BORROW' | 'REPAY' | 'WITHDRAW';
    const input: SolanaLendingInput = { protocol: solanaLending.protocol, action: solanaLending.action, marketId: solanaLending.marketId, amount: solanaLending.amount,
      mode: solanaLending.mode, position: solanaLending.position };
    return { kind: operation, detail: { type: 'SOLANA_LENDING', operation, input, details: solanaLending }, protocol: solanaLending.providerLabel,
      network: solanaLending.network, testFunds: false };
  }
  const withdrawn = read(() => withdrawDetails(node as Parameters<typeof withdrawDetails>[0]));
  if (withdrawn) return { kind: 'WITHDRAW', detail: { type: 'AAVE_WITHDRAW', input: withdrawn }, protocol: 'Aave V3', network: withdrawn.network, testFunds: lendingTestFunds(withdrawn) };
  for (const [operation, reader] of [['REPAY', repayDetails], ['BORROW', borrowDetails], ['SUPPLY', supplyDetails]] as const) {
    const input = read(() => reader(node as Parameters<typeof reader>[0]));
    if (input) return { kind: operation, detail: { type: 'AAVE', operation, input }, protocol: 'Aave V3', network: input.network, testFunds: lendingTestFunds(input) };
  }
  const uni = read(() => uniswapLiquidityDetails(node));
  if (uni) return { kind: 'LIQUIDITY', detail: { type: 'UNISWAP_LIQUIDITY', input: uniswapLiquidityInputOf(uni), lowerPrice: uni.lowerPrice, upperPrice: uni.upperPrice },
    protocol: uni.provider, network: uni.network, testFunds: true };
  // BUILD-RH-002: catalog networks (real funds: Robinhood Chain, BUILD-BASE-001 Base) — catalog swaps and Uniswap v3 positions on catalog pairs.
  const catalogSwap = read(() => catalogSwapDetails(node));
  if (catalogSwap) return { kind: 'SWAP', detail: { type: 'CATALOG_SWAP', network: catalogSwap.network, from: catalogSwap.from, to: catalogSwap.to,
    amount: catalogSwap.amount, slippage: String(catalogSwap.slippage) }, protocol: 'Uniswap v3', network: catalogSwap.network, testFunds: false };
  const rhPool = read(() => robinhoodLiquidityDetails(node));
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a marked node manages an existing position (its pool fields only identify the position; nothing is deposited).
  // The pair is named in the pool's own token order (token0/token1), as the position list and the position Review name it (`priceUnit` is "token0 per token1").
  const managedPair = rhPool?.management ? rhPool.priceUnit.split(' per ') : null;
  if (rhPool?.management && managedPair?.length === 2) return { kind: 'LIQUIDITY', detail: { type: 'LIQUIDITY_POSITION', protocol: 'UNISWAP_V3', chain: node.chainId,
    network: rhPool.network, tokenA: managedPair[0]!, tokenB: managedPair[1]!, fee: rhPool.fee, management: rhPool.management }, protocol: rhPool.provider, network: rhPool.network,
    testFunds: false };
  if (rhPool) return { kind: 'LIQUIDITY', detail: { type: 'CATALOG_LIQUIDITY', input: robinhoodLiquidityInputOf(rhPool), lowerPrice: rhPool.lowerPrice,
    upperPrice: rhPool.upperPrice, priceUnit: rhPool.priceUnit, fullRange: rhPool.fullRange }, protocol: rhPool.provider, network: rhPool.network, testFunds: false };
  const orca = read(() => solanaLiquidityDetails(node));
  if (orca?.management) return { kind: 'LIQUIDITY', detail: { type: 'LIQUIDITY_POSITION', protocol: orca.provider === 'Meteora DLMM' ? 'METEORA' : 'ORCA', chain: node.chainId, network: orca.network,
    tokenA: 'SOL', tokenB: orca.tokenB, fee: orca.feeTier, management: orca.management },
    protocol: orca.provider, network: orca.network, testFunds: orca.network === 'Solana Devnet' };
  if (orca) return { kind: 'LIQUIDITY', detail: { type: 'ORCA_LIQUIDITY', input: solanaLiquidityInputOf(orca), lowerPrice: orca.lowerPrice, upperPrice: orca.upperPrice },
    protocol: orca.provider, network: orca.network, testFunds: orca.network === 'Solana Devnet' };
  const network = CHAIN_LABEL[node.chainId] ?? node.chainId;
  const testFunds = TEST_CHAINS.has(node.chainId) ? true : MAIN_CHAINS.has(node.chainId) ? false : null;
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment is one typed step (all of its recipients and amounts).
  const batch = read(() => batchPaymentDetails(node as Parameters<typeof batchPaymentDetails>[0]));
  if (batch) return { kind: 'BATCH_PAYMENT', detail: { type: 'BATCH_PAYMENT', input: { network: batch.network, asset: batch.asset, payments: batch.payments }, total: batch.total },
    protocol: 'Batch Payment', network: batch.network, testFunds: false };
  // BUILD-BASE-001: transfers are typed steps (the Copilot refers to and re-authors catalog-network transfers like any other step).
  const transfer = read(() => transferDetails(node as Parameters<typeof transferDetails>[0]));
  if (transfer) return { kind: 'TRANSFER', detail: { type: 'TRANSFER', input: transfer }, protocol: 'Transfer', network: transfer.network,
    testFunds: networkIdentity(node.chainId)?.environment === 'TESTNET' };
  // CoW swaps and the legacy bridges, compositions and transfers keep their own panels; they are described, not typed.
  if (node.actionType === SWAP_ACTION && node.adapterConstraints.protocols.join() === 'uniswap' && ['eip155:8453', 'eip155:84532', 'eip155:11155111'].includes(node.chainId)) {
    const swap = read(() => swapDetails(node, reviewContextForChain(node.chainId, context)));
    if (swap && swap.slippage !== null) return { kind: 'SWAP', detail: { type: 'EVM_SWAP', network: network as 'Base' | 'Base Sepolia' | 'Ethereum Sepolia', from: swap.from, to: swap.to,
      amount: swap.amount, slippage: String(swap.slippage) }, protocol: 'Uniswap v3', network, testFunds };
  }
  if (node.actionType.startsWith('mock-')) return { kind: 'TEMPLATE', detail: { type: 'TEMPLATE', template: node.actionType.slice(5) }, protocol: 'Template (authoring only)',
    network, testFunds: true };
  return { kind: 'OTHER', detail: { type: 'OTHER', actionType: node.actionType }, protocol: node.adapterConstraints.protocols.join(', ') || node.actionType, network, testFunds };
}

/** Steps in canonical IR order, numbered from 1, as the canvas and the Copilot present them. */
export function workflowSteps(workflow: Workflow, context: ReviewContext): readonly WorkflowStep[] {
  const ordered = workflowDependencyOrder(workflow.nodes), actions = ordered.filter(node => !node.actionType.startsWith('mock-'));
  return Object.freeze((actions.length ? actions : ordered).map((node, index) => Object.freeze({ index: index + 1, nodeId: node.nodeId, ...describe(node, workflow, context),
    failurePolicy: node.failurePolicy, authorization: node.requiredAuthorizationClass, dependencies: [...node.dependencies],
    removable: canDeleteCanvasNode(workflow, node.nodeId) })));
}
/** One node's step in a given workflow, which may be a proposal's preview rather than the canonical workflow. */
export function stepOfNode(workflow: Workflow, nodeId: string, context: ReviewContext): WorkflowStep | null {
  return workflowSteps(workflow, context).find(step => step.nodeId === nodeId) ?? null;
}

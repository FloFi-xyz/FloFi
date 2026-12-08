// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_PERPS_MAINNET, jupiterPerpsMarket } from '@defi-workflow-engine/action-registry';
import { createJupiterPerpsNode, isJupiterPerpsNode, readJupiterPerpsNode, type JupiterPerpsMarketId, type JupiterPerpsSideId, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { formatTokenAmount, parseTokenAmount } from './jupiter-authoring';
import { ownDeclaration } from './node-declaration';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the authored fields of one Jupiter Perps step, as the Chat states them and the workflow keeps them.
 *
 *   open   a market Long or Short on SOL, BTC or ETH: the exact USDC the owner pays as input collateral, the leverage the owner asked for and the
 *          maximum slippage on the entry price. Direction and leverage are always the owner's words; nothing is defaulted here.
 *   close  the full close of ONE position the owner holds, named by its on-chain position account (resolved from the protocol's own answer).
 *
 * Jupiter Perps exists only on Solana mainnet-beta in FloFi (real funds). A perps step is its workflow's only financial step: it is never part of
 * a composition or a sequence.
 */
const P = JUPITER_PERPS_MAINNET;
export const JUPITER_PERPS_NETWORK = P.network;
export const JUPITER_PERPS_PROVIDER = P.providerLabel;
export const JUPITER_PERPS_DEFAULT_SLIPPAGE = String(P.defaultSlippageBps);
export type JupiterPerpsOpenInput = { readonly operation: 'open'; readonly market: JupiterPerpsMarketId; readonly side: JupiterPerpsSideId;
  /** Decimal USDC the owner pays as input collateral ("20", "20.5"). */
  readonly collateral: string;
  /** Decimal leverage as asked ("2", "2.5"): at most two decimals. */
  readonly leverage: string;
  /** Maximum slippage on the entry price, in basis points ("200"). */
  readonly slippage: string };
export type JupiterPerpsCloseInput = { readonly operation: 'close'; readonly market: JupiterPerpsMarketId; readonly side: JupiterPerpsSideId;
  /** The owner's position account (base58), as the protocol reported it. */
  readonly position: string; readonly slippage: string };
export type JupiterPerpsInput = JupiterPerpsOpenInput | JupiterPerpsCloseInput;
export type JupiterPerpsDetails = { readonly operation: 'open' | 'close'; readonly market: JupiterPerpsMarketId; readonly marketLabel: string; readonly side: JupiterPerpsSideId;
  readonly collateral: string | null; readonly collateralSymbol: string; readonly leverage: string | null; readonly position: string | null;
  readonly slippage: string; readonly network: string; readonly provider: string; readonly chain: string };

const SLIPPAGE = /^[1-9][0-9]{0,3}$/;
function slippageBps(text: string): number {
  if (typeof text !== 'string' || !SLIPPAGE.test(text)) throw new Error('JUPITER_PERPS_SLIPPAGE_INVALID');
  const bps = Number(text);
  if (bps < P.minimumSlippageBps || bps > P.maximumSlippageBps) throw new Error('JUPITER_PERPS_SLIPPAGE_OUT_OF_RANGE');
  return bps;
}
/** Canonical leverage ("2.0" → "2", "2.50" → "2.5"), or a closed refusal: more than two decimals is never rounded for the owner. */
export function canonicalPerpsLeverage(text: string): string {
  if (typeof text !== 'string' || !/^[0-9]{1,3}(?:\.[0-9]{1,6})?$/.test(text)) throw new Error('JUPITER_PERPS_LEVERAGE_INVALID');
  const [whole, fraction = ''] = text.split('.'), trimmed = fraction.replace(/0+$/, '');
  if (trimmed.length > 2) throw new Error('JUPITER_PERPS_LEVERAGE_PRECISION');
  const value = `${String(Number(whole))}${trimmed ? `.${trimmed}` : ''}`;
  if (Number(value) < 1) throw new Error('JUPITER_PERPS_LEVERAGE_INVALID');
  return value;
}
/** The canonical workflow node of a perps step. Throws a closed `JUPITER_PERPS_*` code for anything the contract does not accept. */
export function createJupiterPerpsWorkflowNode(nodeId: string, input: JupiterPerpsInput): SemanticWorkflow['nodes'][number] {
  if (!input || typeof input !== 'object' || !jupiterPerpsMarket(input.market) || (input.side !== 'long' && input.side !== 'short')) throw new Error('JUPITER_PERPS_INPUT_INVALID');
  const usdc = P.collateral, slippage = slippageBps(input.slippage);
  if (input.operation === 'open') {
    let amount: string;
    try { amount = parseTokenAmount(input.collateral, usdc.decimals); } catch { throw new Error('JUPITER_PERPS_COLLATERAL_INVALID'); }
    return createJupiterPerpsNode(nodeId, { operation: 'open', chain: P.chain, market: input.market, side: input.side,
      collateral: { mint: usdc.mint, decimals: usdc.decimals, amount }, leverage: canonicalPerpsLeverage(input.leverage), slippageBps: slippage });
  }
  if (input.operation !== 'close') throw new Error('JUPITER_PERPS_INPUT_INVALID');
  return createJupiterPerpsNode(nodeId, { operation: 'close', chain: P.chain, market: input.market, side: input.side, position: input.position,
    receive: { mint: usdc.mint, decimals: usdc.decimals }, slippageBps: slippage });
}
type NodeLike = SemanticWorkflow['nodes'][number] | { readonly actionType: string; readonly chainId: string; readonly adapterConstraints?: unknown };
/** The authored fields of a Jupiter Perps node for display, or null for any other node. Never throws. */
export function jupiterPerpsDetails(input: NodeLike): JupiterPerpsDetails | null {
  const node = ownDeclaration(input) as SemanticWorkflow['nodes'][number];
  try {
    if (!node || !('adapterConstraints' in node) || !node.adapterConstraints || !isJupiterPerpsNode(node)) return null;
    const fields = readJupiterPerpsNode({ ...node, dependencies: [] }), market = jupiterPerpsMarket(fields.market);
    if (!market || fields.chain !== P.chain) return null;
    const shared = { market: fields.market, marketLabel: market.label, side: fields.side, collateralSymbol: P.collateral.symbol, slippage: String(fields.slippageBps),
      network: P.network, provider: P.providerLabel, chain: fields.chain };
    if (fields.operation === 'open') {
      if (fields.collateral.mint !== P.collateral.mint || fields.collateral.decimals !== P.collateral.decimals) return null;
      return { ...shared, operation: 'open', collateral: formatTokenAmount(fields.collateral.amount, fields.collateral.decimals), leverage: fields.leverage, position: null };
    }
    if (fields.receive.mint !== P.collateral.mint) return null;
    return { ...shared, operation: 'close', collateral: null, leverage: null, position: fields.position };
  } catch { return null; }
}
/** The workflow's Jupiter Perps steps (in order). */
type WorkflowLike = { readonly nodes: readonly { readonly actionType: string; readonly chainId: string; readonly adapterConstraints?: unknown }[] };
export const jupiterPerpsNodes = <W extends WorkflowLike>(workflow: W): W['nodes'][number][] => workflow.nodes.filter(node => isJupiterPerpsNode(node as never));
/** True when the workflow's only financial step is one Jupiter Perps step (the only shape the perps runtime serves). */
export function isJupiterPerpsWorkflow(workflow: WorkflowLike): boolean {
  const financial = workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
  return financial.length === 1 && jupiterPerpsDetails(financial[0]!) !== null;
}
/** "Open Long" / "Close Short": the step's title (an English catalog key; the interface translates it). */
export const jupiterPerpsTitle = (step: { readonly operation: 'open' | 'close'; readonly side: JupiterPerpsSideId }): string =>
  `${step.operation === 'open' ? 'Open' : 'Close'} ${step.side === 'long' ? 'Long' : 'Short'}`;
/** The input of a perps node (what `AUTHOR_PERP` would carry to author it again), or null. */
export function jupiterPerpsInputOf(node: NodeLike): JupiterPerpsInput | null {
  const d = jupiterPerpsDetails(node);
  if (!d) return null;
  return d.operation === 'open' ? { operation: 'open', market: d.market, side: d.side, collateral: d.collateral!, leverage: d.leverage!, slippage: d.slippage }
    : { operation: 'close', market: d.market, side: d.side, position: d.position!, slippage: d.slippage };
}

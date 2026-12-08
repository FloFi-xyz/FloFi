// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from './canonical.js';
import type { SemanticWorkflow } from './semantic-workflow.js';
/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: one Jupiter Perpetuals operation on Solana mainnet-beta.
 *
 *   perp.position.open   a market long or short: the market (SOL, BTC or ETH), the direction, the exact input collateral the owner pays, the
 *                        leverage the owner asked for and the slippage on the entry price. Direction and leverage are always declared; nothing
 *                        is defaulted.
 *   perp.position.close  the full close of ONE existing position, named by its on-chain position account (never by market alone).
 *
 * The owner is session state (an authored node never names a wallet). Protocol limits (minimum collateral, leverage range) are the protocol's
 * own and are enforced by it at Simulate; this contract only fixes the shape. The node is closed: any extra port, constraint, lock, dependency
 * or non-canonical value is refused.
 */
export const JUPITER_PERPS_PROTOCOL = 'jupiter-perps';
export const JUPITER_PERPS_ADAPTER = 'jupiter.perps';
export const PERP_OPEN_ACTION = 'perp.position.open';
export const PERP_CLOSE_ACTION = 'perp.position.close';
export const JUPITER_PERPS_MARKETS = ['SOL', 'BTC', 'ETH'] as const;
export type JupiterPerpsMarketId = typeof JUPITER_PERPS_MARKETS[number];
export const JUPITER_PERPS_SIDES = ['long', 'short'] as const;
export type JupiterPerpsSideId = typeof JUPITER_PERPS_SIDES[number];

type TokenRef = { readonly mint: string; readonly decimals: number };
export type JupiterPerpsOpenFields = {
  readonly operation: 'open'; readonly chain: string; readonly market: JupiterPerpsMarketId; readonly side: JupiterPerpsSideId;
  /** The token the owner pays (raw units, uint64 > 0). It is the input collateral, not the position size. */
  readonly collateral: TokenRef & { readonly amount: string };
  /** Decimal leverage as the owner asked for it: canonical, at most two decimals (`2`, `2.5`, `10.25`). */
  readonly leverage: string;
  /** Maximum adverse move of the entry price, in basis points. */
  readonly slippageBps: number;
};
export type JupiterPerpsCloseFields = {
  readonly operation: 'close'; readonly chain: string; readonly market: JupiterPerpsMarketId; readonly side: JupiterPerpsSideId;
  /** The owner's position account (base58). */
  readonly position: string;
  /** The token the owner receives. */
  readonly receive: TokenRef;
  /** Maximum adverse move of the exit price, in basis points. */
  readonly slippageBps: number;
};
export type JupiterPerpsFields = JupiterPerpsOpenFields | JupiterPerpsCloseFields;
type Node = SemanticWorkflow['nodes'][number];
type NodeLike = { readonly actionType: string; readonly adapterConstraints: { readonly adapters: readonly { readonly id: string }[] } };

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, CHAIN = /^solana:[1-9A-HJ-NP-Za-km-z]{32}$/, AMOUNT = /^[1-9][0-9]{0,19}$/, U64 = 1n << 64n;
const LEVERAGE = /^[1-9][0-9]{0,2}(\.(?:[0-9]?[1-9]))?$/;
/** True for a Jupiter Perps node: a perps action whose single adapter is `jupiter.perps`. Never true for a swap, transfer or lending node. */
export function isJupiterPerpsNode(node: NodeLike): boolean {
  return (node.actionType === PERP_OPEN_ACTION || node.actionType === PERP_CLOSE_ACTION) && node.adapterConstraints.adapters.length === 1 &&
    node.adapterConstraints.adapters[0]!.id === JUPITER_PERPS_ADAPTER;
}
/** Any perpetuals action, whatever its adapter (fee policy and capability checks key on the action family). */
export const isPerpAction = (actionType: string): boolean => actionType.startsWith('perp.');
const token = (t: TokenRef) => Boolean(t) && typeof t === 'object' && typeof t.mint === 'string' && BASE58.test(t.mint) && Number.isSafeInteger(t.decimals) &&
  t.decimals >= 0 && t.decimals <= 18;
function validFields(f: JupiterPerpsFields): boolean {
  if (!f || typeof f !== 'object' || !CHAIN.test(f.chain) || !JUPITER_PERPS_MARKETS.includes(f.market) || !JUPITER_PERPS_SIDES.includes(f.side) ||
      !Number.isSafeInteger(f.slippageBps) || f.slippageBps < 1 || f.slippageBps > 10_000) return false;
  if (f.operation === 'open') return token(f.collateral) && typeof f.collateral.amount === 'string' && AMOUNT.test(f.collateral.amount) &&
    BigInt(f.collateral.amount) < U64 && typeof f.leverage === 'string' && LEVERAGE.test(f.leverage);
  return f.operation === 'close' && typeof f.position === 'string' && BASE58.test(f.position) && token(f.receive) && f.position !== f.receive.mint;
}
const ordered = (n: Node) => ({ ...n, inputs: [...n.inputs].sort((a, b) => a.name.localeCompare(b.name)) });
export function createJupiterPerpsNode(nodeId: string, fields: JupiterPerpsFields): Node {
  if (!validFields(fields)) throw new Error('JUPITER_PERPS_FIELDS_INVALID');
  const chain = fields.chain;
  const shared = { nodeId, actionSchemaVersion: '1.0.0', chainId: chain, requiredCapabilities: [`${JUPITER_PERPS_PROTOCOL}.${fields.operation}`],
    adapterConstraints: { adapters: [{ id: JUPITER_PERPS_ADAPTER, version: '1.0.0' }], protocols: [JUPITER_PERPS_PROTOCOL] }, expectedOutputs: [], dependencies: [],
    failurePolicy: 'ABORT' as const, requiredAuthorizationClass: 'MODE_A' as const, lockedParameters: [], editableBounds: [] };
  const common: Node['inputs'] = [{ name: 'market', kind: 'IDENTIFIER', value: fields.market }, { name: 'side', kind: 'IDENTIFIER', value: fields.side },
    { name: 'owner', kind: 'IDENTIFIER', value: 'CONNECTED_OWNER' }];
  const slippage = { kind: 'MAXIMUM_SLIPPAGE_BPS' as const, maximumBps: fields.slippageBps };
  if (fields.operation === 'open') {
    const quantity = { asset: { chainId: chain, address: fields.collateral.mint, decimals: fields.collateral.decimals }, amount: fields.collateral.amount };
    return { ...shared, actionType: PERP_OPEN_ACTION, inputs: [{ name: 'collateral', kind: 'QUANTITY', value: quantity },
      { name: 'leverage', kind: 'IDENTIFIER', value: fields.leverage }, ...common], userConstraints: [{ kind: 'MAXIMUM_INPUT', quantity }, slippage] };
  }
  return { ...shared, actionType: PERP_CLOSE_ACTION, inputs: [{ name: 'position', kind: 'ACCOUNT', value: { chainId: chain, address: fields.position } },
    { name: 'receive', kind: 'ASSET', value: { chainId: chain, address: fields.receive.mint, decimals: fields.receive.decimals } }, ...common], userConstraints: [slippage] };
}
/** Closed semantic declaration: the node must be byte-for-byte what `createJupiterPerpsNode` builds from the fields it carries. */
export function readJupiterPerpsNode(node: Node): JupiterPerpsFields {
  if (!isJupiterPerpsNode(node)) throw new Error('JUPITER_PERPS_PORTS_INVALID');
  const port = (name: string) => node.inputs.find(p => p.name === name);
  const market = port('market'), side = port('side');
  const slippage = node.userConstraints.find(c => c.kind === 'MAXIMUM_SLIPPAGE_BPS');
  if (market?.kind !== 'IDENTIFIER' || side?.kind !== 'IDENTIFIER' || slippage?.kind !== 'MAXIMUM_SLIPPAGE_BPS') throw new Error('JUPITER_PERPS_PORTS_INVALID');
  const base = { chain: node.chainId, market: market.value as JupiterPerpsMarketId, side: side.value as JupiterPerpsSideId, slippageBps: slippage.maximumBps };
  let fields: JupiterPerpsFields;
  if (node.actionType === PERP_OPEN_ACTION) {
    const collateral = port('collateral'), leverage = port('leverage');
    if (collateral?.kind !== 'QUANTITY' || !('address' in collateral.value.asset) || collateral.value.asset.chainId !== node.chainId || leverage?.kind !== 'IDENTIFIER')
      throw new Error('JUPITER_PERPS_PORTS_INVALID');
    fields = { operation: 'open', ...base, collateral: { mint: collateral.value.asset.address, decimals: collateral.value.asset.decimals, amount: collateral.value.amount },
      leverage: leverage.value };
  } else {
    const position = port('position'), receive = port('receive');
    if (position?.kind !== 'ACCOUNT' || position.value.chainId !== node.chainId || receive?.kind !== 'ASSET' || !('address' in receive.value) ||
        receive.value.chainId !== node.chainId) throw new Error('JUPITER_PERPS_PORTS_INVALID');
    fields = { operation: 'close', ...base, position: position.value.address, receive: { mint: receive.value.address, decimals: receive.value.decimals } };
  }
  let canonical: Node;
  try { canonical = createJupiterPerpsNode(node.nodeId, fields); } catch { throw new Error('JUPITER_PERPS_DECLARATION_INVALID'); }
  if (canonicalJson(ordered(node)) !== canonicalJson(ordered(canonical))) throw new Error('JUPITER_PERPS_DECLARATION_INVALID');
  return fields;
}

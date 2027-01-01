// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-RH-002: the canonical exact-input swap over a network's official asset catalog (Robinhood Chain: Stock Tokens, USDG and WETH;
 * BUILD-BASE-001: Base, its pinned assets and the validated token list). The same `asset.swap.exact-input` action and ports as every EVM swap; assets are bound by
 * chain + address + decimals and, for an issuer-registered asset (a Robinhood Stock Token), by its official id as well, so
 * a contract or registry change can never silently keep the authored meaning. Pool, fee tier, quote and multiplier
 * state are observations bound at Simulate/Review, never intent.
 */
import { canonicalJson } from './canonical.js';
import { evmNativeAsset, evmNativeNetwork } from './evm-native.js';
import { whereAvalanche } from './network-offer.js';
import type { SemanticWorkflow } from './semantic-workflow.js';
import { DIRECT_SWAP_MAXIMUM_SLIPPAGE_BPS } from './swap.js';

type Node = SemanticWorkflow['nodes'][number];
export const CATALOG_SWAP_ACTION = 'asset.swap.exact-input';
/** Networks whose swaps are authored from the official asset catalog (Robinhood Chain; BUILD-BASE-001 Base). */
export const CATALOG_SWAP_CHAINS: readonly string[] = Object.freeze(['eip155:4663', 'eip155:8453', 'eip155:42161', 'eip155:1', ...whereAvalanche('eip155:43114')]);
const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', BASE_WETH = '0x4200000000000000000000000000000000000006';
/**
 * BUILD-BASE-001: Base's reference pair. USDC ⇄ WETH on Base keeps its BUILD-002 declaration (the reference registry swap, authored by
 * `createSwapNode`) so every existing Base swap keeps its IR and hash; only other catalog pairs are catalog swaps. Public amounts are constrained by their integer encoding and live provider state.
 */
export const CATALOG_SWAP_REFERENCE_PAIRS: Readonly<Record<string, readonly [string, string]>> = Object.freeze({ 'eip155:8453': Object.freeze([BASE_USDC, BASE_WETH] as const) });
export const CATALOG_SWAP_MAXIMUM_SLIPPAGE_BPS = DIRECT_SWAP_MAXIMUM_SLIPPAGE_BPS;
/**
 * BUILD-FLOFI-BRIDGE-LIVE-FIX-003: each catalog network's native coin and its canonical wrapped form come from `evm-native.ts`. The native coin is its own
 * asset — the IR's `{ chainId, nativeId, decimals }`, no contract address — and never the wrapped one; converting between them on one network is a WETH9
 * conversion (deposit / withdraw, exactly 1:1), not a pool swap.
 */
export const CATALOG_SWAP_WETH9: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(CATALOG_SWAP_CHAINS.flatMap(chain => {
  const wrapped = evmNativeNetwork(chain)?.wrapped;
  return wrapped ? [[chain, wrapped]] : [];
})));
/** `address: null` is the network's native coin (its own decimals, no official id); any other value is an ERC-20 contract. */
export type CatalogAssetRef = { readonly chain: string; readonly address: string | null; readonly decimals: number; readonly officialId: string | null };
export type CatalogSwapFields = { readonly chain: string; readonly input: CatalogAssetRef; readonly output: CatalogAssetRef;
  readonly amount: string; readonly slippageBps: number };
/** `SWAP`: a Uniswap v3 exact-input swap (either side may be native ETH); `WRAP` / `UNWRAP`: ETH → WETH9 / WETH9 → ETH through WETH9 itself. */
export type CatalogSwapKind = 'SWAP' | 'WRAP' | 'UNWRAP';
export const isNativeAssetRef = (ref: { readonly address: string | null }) => ref.address === null;
export function catalogSwapKind(fields: Pick<CatalogSwapFields, 'chain' | 'input' | 'output'>): CatalogSwapKind {
  const weth = CATALOG_SWAP_WETH9[fields.chain];
  return fields.input.address === null && fields.output.address === weth ? 'WRAP' : fields.output.address === null && fields.input.address === weth ? 'UNWRAP' : 'SWAP';
}
const ADDRESS = /^0x[0-9a-f]{40}$/, UNITS = /^[1-9][0-9]{0,77}$/, OFFICIAL_ID = /^0x[0-9a-f]{64}$/;
function fail(code: string): never { throw new Error(code); }
/** uint256 token amount encoding limit; pool availability is determined from a real quote and simulation. */
export function catalogSwapMaximumUnits(decimals: number, _chain?: string, _address?: string): string {
  void _chain; void _address;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) fail('CATALOG_SWAP_ASSET_INVALID');
  return (2n ** 256n - 1n).toString();
}
type SwapLike = { readonly actionType: string; readonly chainId: string; readonly inputs?: readonly { readonly name: string; readonly kind: string; readonly value: unknown }[] };
const addressOf = (value: unknown): string | null => value && typeof value === 'object' && 'address' in value && typeof value.address === 'string' ? value.address : null;
/** A swap of exactly a chain's reference pair (Base USDC ⇄ WETH), in either direction. */
export function isReferencePairSwap(node: SwapLike): boolean {
  const pair = CATALOG_SWAP_REFERENCE_PAIRS[node.chainId];
  if (node.actionType !== CATALOG_SWAP_ACTION || !pair || !node.inputs) return false;
  const amount = node.inputs.find(p => p.name === 'amount-in'), out = node.inputs.find(p => p.name === 'asset-out');
  const from = amount?.kind === 'QUANTITY' && amount.value && typeof amount.value === 'object' && 'asset' in amount.value ? addressOf(amount.value.asset) : null;
  const to = out?.kind === 'ASSET' ? addressOf(out.value) : null;
  return from !== null && to !== null && from !== to && pair.includes(from) && pair.includes(to);
}
export const isCatalogSwapNode = (node: SwapLike) =>
  node.actionType === CATALOG_SWAP_ACTION && CATALOG_SWAP_CHAINS.includes(node.chainId) && !isReferencePairSwap(node);

function asset(ref: CatalogAssetRef, chain: string): CatalogAssetRef {
  if (ref && ref.address === null) {
    // The native coin: no contract, the network's own decimals, never an issuer-registered asset.
    const native = evmNativeAsset(chain, 'CATALOG_SWAP_ASSET_INVALID');
    if (ref.chain !== chain || ref.decimals !== native.decimals || ref.officialId !== null) fail('CATALOG_SWAP_ASSET_INVALID');
    return { chain, address: null, decimals: native.decimals, officialId: null };
  }
  if (!ref || ref.chain !== chain || typeof ref.address !== 'string' || !ADDRESS.test(ref.address) || !Number.isSafeInteger(ref.decimals) ||
      ref.decimals < 0 || ref.decimals > 36 || (ref.officialId !== null && (typeof ref.officialId !== 'string' || !OFFICIAL_ID.test(ref.officialId))))
    fail('CATALOG_SWAP_ASSET_INVALID');
  return { chain, address: ref.address, decimals: ref.decimals, officialId: ref.officialId };
}
/** The IR asset of a catalog side: an ERC-20 by chain + address + decimals, or the network's native coin by `nativeId`. */
const irAsset = (ref: CatalogAssetRef) => ref.address === null ? evmNativeAsset(ref.chain, 'CATALOG_SWAP_ASSET_INVALID') : { chainId: ref.chain, address: ref.address, decimals: ref.decimals };
export function createCatalogSwapNode(nodeId: string, fields: CatalogSwapFields): Node {
  if (!CATALOG_SWAP_CHAINS.includes(fields.chain)) fail('CATALOG_SWAP_NETWORK_UNSUPPORTED');
  const input = asset(fields.input, fields.chain), output = asset(fields.output, fields.chain);
  if (input.address === output.address) fail('CATALOG_SWAP_PAIR_INVALID');
  // The reference pair is the BUILD-002 reference swap, never a catalog swap (one declaration per intent).
  const reference = CATALOG_SWAP_REFERENCE_PAIRS[fields.chain];
  if (reference && input.address !== null && output.address !== null && reference.includes(input.address) && reference.includes(output.address)) fail('CATALOG_SWAP_REFERENCE_PAIR');
  const maximum = catalogSwapMaximumUnits(input.decimals, fields.chain, input.address ?? undefined);
  if (typeof fields.amount !== 'string' || !UNITS.test(fields.amount) || BigInt(fields.amount) > BigInt(maximum))
    fail('CATALOG_SWAP_AMOUNT_INVALID');
  const legacyEditingMaximum = fields.chain === 'eip155:8453' && input.address === BASE_USDC ? '1000000000000'
    : fields.chain === 'eip155:8453' && input.address === BASE_WETH ? '1000000000000000000000' : (10n ** BigInt(input.decimals + 9)).toString();
  const editingMaximum = BigInt(fields.amount) > BigInt(legacyEditingMaximum) ? fields.amount : legacyEditingMaximum;
  const kind = catalogSwapKind({ chain: fields.chain, input, output }), conversion = kind !== 'SWAP';
  // A WETH9 conversion is exactly 1:1: it has no pool, no price and no slippage, and its minimum output is the amount itself.
  if (conversion ? fields.slippageBps !== 0 : !Number.isSafeInteger(fields.slippageBps) || fields.slippageBps < 1 || fields.slippageBps > CATALOG_SWAP_MAXIMUM_SLIPPAGE_BPS)
    fail('CATALOG_SWAP_SLIPPAGE_INVALID');
  const inAsset = irAsset(input), outAsset = irAsset(output);
  const quantity = { asset: inAsset, amount: fields.amount };
  return { nodeId, actionType: CATALOG_SWAP_ACTION, actionSchemaVersion: '1.0.0', chainId: fields.chain,
    requiredCapabilities: ['swap.direct-transaction'], adapterConstraints: { adapters: [], protocols: [conversion ? 'weth9' : 'uniswap'] },
    inputs: [{ name: 'amount-in', kind: 'QUANTITY', value: quantity }, { name: 'asset-out', kind: 'ASSET', value: outAsset },
      ...input.officialId ? [{ name: 'asset-in-official-id', kind: 'IDENTIFIER' as const, value: input.officialId }] : [],
      ...output.officialId ? [{ name: 'asset-out-official-id', kind: 'IDENTIFIER' as const, value: output.officialId }] : []],
    expectedOutputs: [{ outputId: 'amount-out', asset: outAsset, minimumAmount: conversion ? fields.amount : '0' }], dependencies: [],
    userConstraints: [{ kind: 'MAXIMUM_INPUT', quantity }, ...conversion ? [] : [{ kind: 'MAXIMUM_SLIPPAGE_BPS' as const, maximumBps: fields.slippageBps }]],
    failurePolicy: 'ABORT', requiredAuthorizationClass: 'MODE_A', lockedParameters: [],
    editableBounds: [{ parameterName: 'amount-in', asset: inAsset, minimumAmount: '1', maximumAmount: editingMaximum }] };
}
/** Closed declaration: the node must be exactly the canonical construction of its own fields. */
export function readCatalogSwapNode(node: Node): CatalogSwapFields {
  if (!isCatalogSwapNode(node)) fail('CATALOG_SWAP_NODE_INVALID');
  const amount = node.inputs.find(p => p.name === 'amount-in'), out = node.inputs.find(p => p.name === 'asset-out');
  const inId = node.inputs.find(p => p.name === 'asset-in-official-id'), outId = node.inputs.find(p => p.name === 'asset-out-official-id');
  const slip = node.userConstraints.find(c => c.kind === 'MAXIMUM_SLIPPAGE_BPS');
  const conversion = node.adapterConstraints.protocols.join() === 'weth9';
  if (amount?.kind !== 'QUANTITY' || out?.kind !== 'ASSET' || (conversion ? slip !== undefined : slip?.kind !== 'MAXIMUM_SLIPPAGE_BPS') ||
      (inId && inId.kind !== 'IDENTIFIER') || (outId && outId.kind !== 'IDENTIFIER')) fail('CATALOG_SWAP_NODE_INVALID');
  // Only the network's own native coin is a native side; any other `nativeId` (or a native asset of another network) is refused by the rebuild.
  const side = (value: { readonly chainId: string; readonly decimals: number } & ({ readonly address: string } | { readonly nativeId: string }), id: typeof inId) =>
    ({ chain: value.chainId, address: 'address' in value ? value.address : value.nativeId === evmNativeNetwork(value.chainId)?.coin.symbol ? null : fail('CATALOG_SWAP_NODE_INVALID'), decimals: value.decimals,
      officialId: id?.kind === 'IDENTIFIER' ? id.value : null });
  const fields: CatalogSwapFields = { chain: node.chainId, amount: amount.value.amount, slippageBps: slip?.kind === 'MAXIMUM_SLIPPAGE_BPS' ? slip.maximumBps : 0,
    input: side(amount.value.asset, inId), output: side(out.value, outId) };
  const rebuilt = createCatalogSwapNode(node.nodeId, fields);
  if (canonicalJson(node) !== canonicalJson(rebuilt)) fail('CATALOG_SWAP_DECLARATION_INVALID');
  return fields;
}

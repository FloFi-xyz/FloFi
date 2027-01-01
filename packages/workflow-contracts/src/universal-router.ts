// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001: the universal Cross-chain Router contract — any of the five FloFi mainnets (Solana, Base,
 * Arbitrum One, Ethereum, Robinhood Chain) as source or destination, any provider-supported asset on either side.
 *
 * Intent lives in the canonical `asset.bridge` node with adapter `flofi.router.universal`: chains, input and output assets,
 * amount, recipient, slippage, the allowed routing providers in preference order and the route selection policy. The node is
 * a closed declaration (it must equal the canonical construction of its own fields). A route is never intent: it is a
 * provider answer normalized into `flofi.universal-route.v1`, verified by the provider's adapter (order hash, transaction
 * bytes, accounts) and bound by its commitment into the Review and the owner's authorization.
 *
 * The BUILD-ROUTER-001 adapter (`flofi.router`, `router.ts`) is unchanged: its pairs, saved workflows and run logs keep
 * their meaning; this contract is additive.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical.js';
import { BRIDGE_ACTION } from './bridge.js';
import type { SemanticWorkflow } from './semantic-workflow.js';
import { feeRecipients, type RouteChange } from './router.js';
import { BITCOIN_MAINNET, canonicalUniversalAddress, canonicalUniversalToken, UNIVERSAL_ROUTE_SELECTIONS, UNIVERSAL_ROUTER_ADAPTER, UNIVERSAL_ROUTER_CAPABILITY,
  UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS, UNIVERSAL_ROUTING_PROVIDERS, universalDestinationAccepts, universalNetworkOfChain, type UniversalNetwork, type UniversalRouteSelection,
  type UniversalRoutingProvider } from './universal-router-networks.js';

export * from './universal-router-networks.js';

const UNITS = /^(0|[1-9][0-9]{0,77})$/, HASH = /^0x[0-9a-f]{64}$/, HEX = /^0x(?:[0-9a-f]{2})*$/;
const U64_MAX = (1n << 64n) - 1n, U256_MAX = (1n << 256n) - 1n;
const fail = (code: string): never => { throw new Error(code); };
type Node = SemanticWorkflow['nodes'][number];

// ---------------------------------------------------------------------------------------------------------------
// Canonical IR node
// ---------------------------------------------------------------------------------------------------------------

/** A native coin (ETH, SOL) or a token contract / SPL mint on the node's network. Decimals are verified on chain at simulation. */
export type UniversalAssetRef = { readonly kind: 'NATIVE'; readonly decimals: number } | { readonly kind: 'TOKEN'; readonly address: string; readonly decimals: number };
/**
 * `CONNECTED_OWNER`: the signing wallet, when source and destination share an ecosystem. `CONNECTED_DESTINATION_WALLET`: across
 * ecosystems (Solana ⇄ EVM), the owner's wallet of the destination ecosystem, connected in the FloFi app and bound as an explicit
 * address at Review. Otherwise an explicit destination-chain address.
 */
export type UniversalRecipient = 'CONNECTED_OWNER' | 'CONNECTED_DESTINATION_WALLET' | string;
export type UniversalBridgeFields = {
  readonly sourceChain: string; readonly destinationChain: string; readonly inputAsset: UniversalAssetRef; readonly outputAsset: UniversalAssetRef;
  readonly amount: string; readonly recipient: UniversalRecipient; readonly slippageBps: number;
  readonly providers: readonly UniversalRoutingProvider[]; readonly selection: UniversalRouteSelection;
};

export function validateUniversalProviders(providers: readonly string[]): readonly UniversalRoutingProvider[] {
  if (!Array.isArray(providers) || providers.length < 1 || providers.length > UNIVERSAL_ROUTING_PROVIDERS.length ||
      new Set(providers).size !== providers.length || providers.some(p => !(UNIVERSAL_ROUTING_PROVIDERS as readonly string[]).includes(p)))
    fail('UNIVERSAL_PROVIDER_POLICY_INVALID');
  return providers as readonly UniversalRoutingProvider[];
}
const networkOf = (chain: string, code: string): UniversalNetwork => universalNetworkOfChain(chain) ?? fail(code);
function assetRef(network: UniversalNetwork, value: UniversalAssetRef, code: string): UniversalAssetRef {
  if (!value || !Number.isSafeInteger(value.decimals) || value.decimals < 0 || value.decimals > 36) fail(code);
  if (value.kind === 'NATIVE') { if (value.decimals !== network.native.decimals) fail(code); return { kind: 'NATIVE', decimals: value.decimals }; }
  if (value.kind !== 'TOKEN') fail(code);
  return { kind: 'TOKEN', address: canonicalUniversalToken(network, value.address, code), decimals: value.decimals };
}
const irAsset = (network: UniversalNetwork, asset: UniversalAssetRef) => asset.kind === 'NATIVE'
  ? { chainId: network.chain, nativeId: network.native.nativeId, decimals: asset.decimals } : { chainId: network.chain, address: asset.address, decimals: asset.decimals };
/** BTC-NATIVE-001: every bitcoin that can ever exist, in satoshis (21 000 000 × 10⁸). */
export const BITCOIN_MAXIMUM_SATOSHIS = 2_100_000_000_000_000n;
/** The largest amount a network's transfers can carry (SPL and lamport amounts are u64; EVM uint256; Bitcoin: the 21M BTC supply in satoshis). */
export const universalAmountCeiling = (network: UniversalNetwork): bigint =>
  network.ecosystem === 'BITCOIN' ? BITCOIN_MAXIMUM_SATOSHIS : network.ecosystem === 'SOLANA' ? U64_MAX : U256_MAX;

export function createUniversalBridgeNode(nodeId: string, fields: UniversalBridgeFields): Node {
  const source = networkOf(fields.sourceChain, 'UNIVERSAL_SOURCE_NETWORK_UNSUPPORTED'), destination = networkOf(fields.destinationChain, 'UNIVERSAL_DESTINATION_NETWORK_UNSUPPORTED');
  if (source.chain === destination.chain) fail('UNIVERSAL_SAME_NETWORK');
  // BTC-NATIVE-001: only native BTC exists on Bitcoin. BUILD-BITCOIN-CROSSCHAIN-004: Bitcoin funds a bridge only through Relay (its route is a PSBT
  // FloFi builds and the owner's proven P2WPKH wallet signs); every other provider is refused for a Bitcoin source.
  if (!source.source) fail('UNIVERSAL_SOURCE_NETWORK_UNSUPPORTED');
  if (source.ecosystem === 'BITCOIN' && fields.providers.some(provider => provider !== 'relay')) fail('UNIVERSAL_BITCOIN_SOURCE_PROVIDER_UNSUPPORTED');
  const input = assetRef(source, fields.inputAsset, 'UNIVERSAL_INPUT_ASSET_INVALID'), output = assetRef(destination, fields.outputAsset, 'UNIVERSAL_OUTPUT_ASSET_INVALID');
  if (!universalDestinationAccepts(destination.key, output.kind === 'TOKEN' ? output.address : null)) fail('UNIVERSAL_OUTPUT_ASSET_UNSUPPORTED');
  if (typeof fields.amount !== 'string' || !UNITS.test(fields.amount) || BigInt(fields.amount) < 1n || BigInt(fields.amount) > universalAmountCeiling(source))
    fail('UNIVERSAL_AMOUNT_OUT_OF_RANGE');
  if (!Number.isSafeInteger(fields.slippageBps) || fields.slippageBps < 1 || fields.slippageBps > UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS) fail('UNIVERSAL_SLIPPAGE_OUT_OF_RANGE');
  const crossEcosystem = source.ecosystem !== destination.ecosystem;
  let recipient: Node['inputs'][number];
  if (fields.recipient === 'CONNECTED_OWNER') {
    if (crossEcosystem) fail('UNIVERSAL_RECIPIENT_REQUIRED_ACROSS_ECOSYSTEMS');
    recipient = { name: 'recipient', kind: 'IDENTIFIER', value: 'CONNECTED_OWNER' };
  } else if (fields.recipient === 'CONNECTED_DESTINATION_WALLET') {
    if (!crossEcosystem) fail('UNIVERSAL_RECIPIENT_INVALID');
    // BTC-NATIVE-001: FloFi connects no Bitcoin wallet: "my wallet" is never inferred; the owner states the Bitcoin address.
    if (destination.ecosystem === 'BITCOIN') fail('UNIVERSAL_BITCOIN_RECIPIENT_REQUIRED');
    recipient = { name: 'recipient', kind: 'IDENTIFIER', value: 'CONNECTED_DESTINATION_WALLET' };
  } else recipient = { name: 'recipient', kind: 'ACCOUNT', value: { chainId: destination.chain,
    address: canonicalUniversalAddress(destination, fields.recipient, 'UNIVERSAL_RECIPIENT_INVALID') } };
  const providers = validateUniversalProviders(fields.providers);
  if (!(UNIVERSAL_ROUTE_SELECTIONS as readonly string[]).includes(fields.selection)) fail('UNIVERSAL_ROUTE_SELECTION_INVALID');
  const inAsset = irAsset(source, input), outAsset = irAsset(destination, output), quantity = { asset: inAsset, amount: fields.amount };
  return { nodeId, actionType: BRIDGE_ACTION, actionSchemaVersion: '1.0.0', chainId: source.chain, requiredCapabilities: [UNIVERSAL_ROUTER_CAPABILITY],
    adapterConstraints: { adapters: [{ ...UNIVERSAL_ROUTER_ADAPTER }], protocols: [...providers] },
    inputs: [{ name: 'amount-in', kind: 'QUANTITY', value: quantity }, { name: 'asset-out', kind: 'ASSET', value: outAsset }, recipient,
      { name: 'route-selection', kind: 'IDENTIFIER', value: fields.selection }],
    expectedOutputs: [{ outputId: 'amount-out', asset: outAsset, minimumAmount: '0' }], dependencies: [],
    userConstraints: [{ kind: 'MAXIMUM_INPUT', quantity }, { kind: 'MAXIMUM_SLIPPAGE_BPS', maximumBps: fields.slippageBps }],
    failurePolicy: 'ABORT', requiredAuthorizationClass: 'MODE_A', lockedParameters: [],
    editableBounds: [{ parameterName: 'amount-in', asset: inAsset, minimumAmount: '1', maximumAmount: universalAmountCeiling(source).toString() }] };
}
export const isUniversalBridgeNode = (node: { readonly actionType: string; readonly adapterConstraints: { readonly adapters: readonly { readonly id: string }[] } }) =>
  node.actionType === BRIDGE_ACTION && node.adapterConstraints.adapters.length === 1 && node.adapterConstraints.adapters[0]!.id === UNIVERSAL_ROUTER_ADAPTER.id;
const refOf = (asset: Record<string, unknown>): UniversalAssetRef => 'nativeId' in asset
  ? { kind: 'NATIVE', decimals: asset.decimals as number } : { kind: 'TOKEN', address: asset.address as string, decimals: asset.decimals as number };
/** Closed declaration: the node must be exactly the canonical construction of its own fields. */
export function readUniversalBridgeNode(node: Node): UniversalBridgeFields {
  if (!isUniversalBridgeNode(node)) fail('UNIVERSAL_NODE_INVALID');
  const amount = node.inputs.find(p => p.name === 'amount-in'), out = node.inputs.find(p => p.name === 'asset-out');
  const recipient = node.inputs.find(p => p.name === 'recipient'), selection = node.inputs.find(p => p.name === 'route-selection');
  const slip = node.userConstraints.find(c => c.kind === 'MAXIMUM_SLIPPAGE_BPS');
  if (amount?.kind !== 'QUANTITY' || out?.kind !== 'ASSET' || selection?.kind !== 'IDENTIFIER' || slip?.kind !== 'MAXIMUM_SLIPPAGE_BPS' || !recipient)
    return fail('UNIVERSAL_NODE_INVALID');
  let recipientValue: UniversalRecipient;
  if (recipient.kind === 'IDENTIFIER' && (recipient.value === 'CONNECTED_OWNER' || recipient.value === 'CONNECTED_DESTINATION_WALLET')) recipientValue = recipient.value;
  else if (recipient.kind === 'ACCOUNT' && recipient.value.chainId === out.value.chainId) recipientValue = recipient.value.address;
  else return fail('UNIVERSAL_RECIPIENT_INVALID');
  const fields: UniversalBridgeFields = { sourceChain: node.chainId, destinationChain: out.value.chainId, inputAsset: refOf(amount.value.asset as Record<string, unknown>),
    outputAsset: refOf(out.value as Record<string, unknown>), amount: amount.value.amount, recipient: recipientValue, slippageBps: slip.maximumBps,
    providers: node.adapterConstraints.protocols as UniversalRoutingProvider[], selection: selection.value as UniversalRouteSelection };
  let rebuilt: Node;
  try { rebuilt = createUniversalBridgeNode(node.nodeId, fields); } catch (cause) { throw cause instanceof Error ? cause : new Error('UNIVERSAL_NODE_INVALID'); }
  if (canonicalJson(node) !== canonicalJson(rebuilt)) fail('UNIVERSAL_DECLARATION_INVALID');
  return fields;
}
/** The one isolated universal bridge node of a workflow, or throws. */
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a universal bridge node funded in native BTC (Relay only) is a Bitcoin-origin bridge. It runs on the native
 * BTC transfer flow (`bitcoin-transfer`, `btcx-` runs: the owner's proven Bitcoin wallet signs FloFi's deposit PSBT), never on the account-wallet
 * universal router. `recipient` is an explicit destination address or `CONNECTED_DESTINATION_WALLET` (bound to the owner's connected EVM or Solana
 * wallet by the surface that runs it).
 */
export type BitcoinOriginBridgeFields = { readonly nodeId: string; readonly destinationChain: string;
  readonly outputAsset: { readonly kind: 'NATIVE' } | { readonly kind: 'TOKEN'; readonly address: string }; readonly outputDecimals: number;
  readonly amountSats: string; readonly recipient: UniversalRecipient; readonly slippageBps: number };
export const isBitcoinOriginBridgeNode = (node: Node): boolean => isUniversalBridgeNode(node) && node.chainId === BITCOIN_MAINNET;
export function readBitcoinOriginBridge(node: Node): BitcoinOriginBridgeFields {
  if (!isBitcoinOriginBridgeNode(node)) fail('BITCOIN_BRIDGE_NODE_INVALID');
  const f = readUniversalBridgeNode(node);
  if (f.inputAsset.kind !== 'NATIVE' || f.providers.length !== 1 || f.providers[0] !== 'relay') fail('BITCOIN_BRIDGE_NODE_INVALID');
  return { nodeId: node.nodeId, destinationChain: f.destinationChain, outputAsset: f.outputAsset.kind === 'NATIVE' ? { kind: 'NATIVE' } : { kind: 'TOKEN', address: f.outputAsset.address },
    outputDecimals: f.outputAsset.decimals, amountSats: f.amount, recipient: f.recipient, slippageBps: f.slippageBps };
}
export function validateUniversalBridgeWorkflow(workflow: SemanticWorkflow): UniversalBridgeFields & { readonly nodeId: string } {
  const node = workflow.nodes[0];
  if (workflow.nodes.length !== 1 || workflow.resourceEdges.length !== 0 || !node || node.dependencies.length !== 0) fail('UNIVERSAL_ISOLATED_ONLY');
  return { ...readUniversalBridgeNode(node!), nodeId: node!.nodeId };
}

// ---------------------------------------------------------------------------------------------------------------
// Canonical route model
// ---------------------------------------------------------------------------------------------------------------

export type UniversalToken = { readonly chainId: string; readonly kind: 'NATIVE' | 'TOKEN'; readonly address: string | null; readonly decimals: number; readonly symbol: string };
/**
 * `included`: deducted inside the quote (the expected output is already net of it). Not included: paid separately by the
 * owner (the source network fee, in the source chain's native coin).
 */
/** BUILD-NORA-002: `MESSAGING_FEE` — LayerZero's messaging fee (DVNs, executor and the destination execution it pays for), quoted on chain and paid by the
 * owner in the source chain's native coin with the source transaction; like the source network fee it is outside the quote (the output is not net of it). */
export type UniversalRouteFeeKind = 'RELAYER_SERVICE' | 'RELAYER_DESTINATION_GAS' | 'INTEGRATOR_THIRD_PARTY' | 'BRIDGE_OTHER' | 'SOURCE_NETWORK_FEE' | 'MESSAGING_FEE';
export type UniversalRouteFee = { readonly kind: UniversalRouteFeeKind; readonly label: string; readonly chainId: string; readonly token: string;
  readonly decimals: number; readonly symbol: string; readonly amount: string; readonly included: boolean; readonly recipient: string | null };
/** BUILD-FLOFI-MAINNET-EXEC-002: `SOURCE_UNWRAP` — the owner's own WETH → native ETH conversion (1:1, the network's pinned wrapped-native contract)
 * on the source chain before a provider order that is paid in native ETH; always the first step, followed by the bridge. */
export type UniversalRouteStep = { readonly kind: 'BRIDGE' | 'DESTINATION_SWAP' | 'SOURCE_UNWRAP'; readonly protocol: string; readonly fromChain: string; readonly toChain: string;
  readonly fromToken: string; readonly toToken: string; readonly amountIn: string; readonly amountOut: string };
export type UniversalSolanaAccount = { readonly pubkey: string; readonly isSigner: boolean; readonly isWritable: boolean };
export type UniversalRouteSource =
  | { readonly ecosystem: 'EVM'; readonly chainId: string;
      /** The exact allowance the deposit needs (token deposits); null for a native deposit. */
      readonly approval: { readonly token: string; readonly spender: string; readonly amount: string } | null;
      readonly deposit: { readonly to: string; readonly data: string; readonly value: string };
      /**
       * BUILD-FLOFI-MAINNET-EXEC-002: present only when the owner's input token is the network's wrapped native token and the provider order is paid
       * in native ETH: the owner first unwraps exactly `amount` of `token` (its own transaction), then the deposit carries that native value. The
       * owner's asset is still the WETH named in the intent; the conversion is shown at Review and executed and proven step by step.
       */
      readonly unwrap?: { readonly token: string; readonly amount: string } }
  | { readonly ecosystem: 'SOLANA'; readonly chainId: string;
      readonly instruction: { readonly programId: string; readonly accounts: readonly UniversalSolanaAccount[]; readonly data: string } }
  /**
   * BUILD-BITCOIN-CROSSCHAIN-004: a native BTC deposit to Relay's Bitcoin depository. What binds it to the order is in the transaction itself: one
   * output paying exactly `amount` satoshis to `depository`, and exactly one OP_RETURN output whose single push is the ASCII text `0x<orderId>`
   * (`memo`, hex). FloFi builds and verifies the transaction (inputs, change, fee) from the owner's verified spendable outputs at Simulate; the
   * route commits only to what the order requires.
   */
  | { readonly ecosystem: 'BITCOIN'; readonly chainId: string; readonly deposit: { readonly depository: string; readonly amount: string; readonly memo: string } };
/** BUILD-BITCOIN-CROSSCHAIN-004: the OP_RETURN data binding a native BTC deposit to a Relay order: the ASCII text `0x<orderId>`, as hex. */
export const relayBitcoinOrderMemo = (orderId: string): string => {
  if (!HASH.test(orderId)) fail('UNIVERSAL_ROUTE_ORDER_INVALID');
  return [...orderId].map(char => char.charCodeAt(0).toString(16).padStart(2, '0')).join('');
};
/**
 * The provider order the source deposit commits to. Relay protocol v2: `orderId` = EIP-712 hashStruct of `orderData`.
 * BUILD-FLOFI-MAYAN-INTEGRATION-001 `MAYAN_FAST_MCTP_V1`: Mayan's direct FAST_MCTP bridge (Circle CCTP V2). `orderId` is the bridge ledger
 * account (32 bytes, derived from the owner and a 16-bit seed), `solver` the Mayan FastMCTP contract that redeems on the destination,
 * `depository` the Mayan Solana program. This mode has no refund path, so it carries no refund targets.
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001 `MAYAN_FAST_MCTP_EVM_V1`: the same direct mode from an EVM source (Base, Arbitrum One, Ethereum) through Mayan's
 * Forwarder. CCTP V2 assigns the message nonce only at attestation, so `orderId` is a fresh FloFi order identity bound to the quote, the owner and
 * random entropy (claimed by one run); `solver` is Mayan FastMCTP and `depository` Mayan's Forwarder. A bridge has no refund target; an order
 * (auction, payload 3) has one: its recipient on the destination chain, in that chain's USDC, if no solver fulfils it before its deadline.
 * BUILD-FLOFI-MULTICHAIN-AUTOMATION-001 `MAYAN_SWIFT_V2`: a Mayan Swift V2 order from Solana (any SPL or native input, optionally swapped on Solana
 * into the order's input token). `orderId` is the Swift order hash (the key the destination contract emits when it fulfils the order),
 * `solver` the pinned Swift EVM contract that fulfils it, `depository` the Swift V2 Solana program. An order no solver fulfils before its
 * deadline is refunded on Solana to the owner, in the order's locked token: exactly one refund target, the depositor on the source chain.
 * BUILD-NORA-002 `LAYERZERO_OFT_V2`: a LayerZero V2 OFT `send` from an EVM source (the token's own contract burns the owner's tokens; its peer mints
 * them on the destination). `orderId` is a fresh FloFi order identity bound to the quote, the owner and random entropy (the LayerZero GUID is assigned
 * on chain and read from the source receipt); `solver` and `depository` are the source OFT. There is no refund: a message that cannot be executed on
 * the destination stays retryable there, never returned to the source.
 */
export type UniversalRouteOrder = { readonly kind: 'RELAY_V2' | 'MAYAN_FAST_MCTP_V1' | 'MAYAN_FAST_MCTP_EVM_V1' | 'MAYAN_SWIFT_V2' | 'LAYERZERO_OFT_V2'; readonly orderId: string; readonly orderData: Readonly<Record<string, unknown>>;
  readonly solver: string; readonly deadline: number; readonly depository: string;
  readonly refunds: readonly { readonly chainId: string; readonly recipient: string; readonly currency: string }[] };
export type UniversalRoute = {
  readonly format: 'flofi.universal-route.v1';
  readonly provider: UniversalRoutingProvider; readonly protocol: string;
  readonly sourceChain: string; readonly destinationChain: string; readonly inputToken: UniversalToken; readonly outputToken: UniversalToken;
  readonly inputAmount: string; readonly expectedOutput: string; readonly minimumOutput: string; readonly slippageBps: number;
  readonly depositor: string; readonly recipient: string; readonly refundAddress: string;
  readonly steps: readonly UniversalRouteStep[]; readonly fees: readonly UniversalRouteFee[];
  readonly source: UniversalRouteSource; readonly order: UniversalRouteOrder;
  /** What else the owner must do on the destination chain. Relay delivers without any destination transaction. */
  readonly destination: { readonly additionalAuthorization: 'NONE' };
  readonly quote: { readonly id: string; readonly rawHash: string; readonly quotedAt: string; readonly expiresAt: string; readonly estimatedDurationSeconds: number };
};

const FEE_KINDS: readonly UniversalRouteFeeKind[] = ['RELAYER_SERVICE', 'RELAYER_DESTINATION_GAS', 'INTEGRATOR_THIRD_PARTY', 'BRIDGE_OTHER', 'SOURCE_NETWORK_FEE', 'MESSAGING_FEE'];
/** Fees the owner pays outside the quote, in the source chain's native coin. */
const OUTSIDE_QUOTE: readonly UniversalRouteFeeKind[] = ['SOURCE_NETWORK_FEE', 'MESSAGING_FEE'];
/** BUILD-NORA-002: the LayerZero OFT `send(SendParam, MessagingFee, address)` selector. */
export const LAYERZERO_OFT_SEND_SELECTOR = '0xc7c7f5b3';
/** The LayerZero messaging fee quoted into a route (the `MESSAGING_FEE` line), or null for any other route. */
export const universalMessagingFee = (route: Pick<UniversalRoute, 'fees'>): bigint | null => {
  const lines = route.fees.filter(f => f.kind === 'MESSAGING_FEE');
  return lines.length === 1 ? BigInt(lines[0]!.amount) : null;
};
const isoTime = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value;
const units = (value: unknown, code = 'UNIVERSAL_ROUTE_AMOUNT_INVALID'): string => typeof value === 'string' && UNITS.test(value) ? value : fail(code);
const symbolOk = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9.$+_-]{1,24}$/.test(value);
/** A token reference on a network: native (`address` null) or a canonical contract/mint. */
export function universalToken(value: UniversalToken, chainId: string, code = 'UNIVERSAL_ROUTE_TOKEN_INVALID'): UniversalToken {
  const network = networkOf(chainId, code);
  if (!value || value.chainId !== chainId || !Number.isSafeInteger(value.decimals) || value.decimals < 0 || value.decimals > 36 || !symbolOk(value.symbol)) fail(code);
  if (value.kind === 'NATIVE') {
    if (value.address !== null || value.decimals !== network.native.decimals) fail(code);
    return { chainId, kind: 'NATIVE', address: null, decimals: value.decimals, symbol: value.symbol };
  }
  if (value.kind !== 'TOKEN') fail(code);
  return { chainId, kind: 'TOKEN', address: canonicalUniversalToken(network, value.address, code), decimals: value.decimals, symbol: value.symbol };
}
/** The asset reference a token denotes (what the IR node carries). */
export const universalAssetOf = (token: UniversalToken): UniversalAssetRef => token.kind === 'NATIVE'
  ? { kind: 'NATIVE', decimals: token.decimals } : { kind: 'TOKEN', address: token.address!, decimals: token.decimals };
const tokenKey = (token: UniversalToken) => token.address ?? 'native';
const sortByJson = <T,>(items: T[]) => items.sort((a, b) => canonicalJson(a) < canonicalJson(b) ? -1 : canonicalJson(a) > canonicalJson(b) ? 1 : 0);

/**
 * Validates and normalizes a universal route: every field typed and bounded, addresses canonical for their ecosystem, fee lines
 * in one deterministic order, minimum ≤ expected, the source transaction on the source chain. Protocol-specific proof (order hash,
 * calldata, derived accounts) is the provider adapter's job and happens before this.
 */
export function canonicalizeUniversalRoute(route: UniversalRoute): UniversalRoute {
  if (!route || route.format !== 'flofi.universal-route.v1') fail('UNIVERSAL_ROUTE_FORMAT_INVALID');
  const source = networkOf(route.sourceChain, 'UNIVERSAL_ROUTE_NETWORK_INVALID'), destination = networkOf(route.destinationChain, 'UNIVERSAL_ROUTE_NETWORK_INVALID');
  if (source.chain === destination.chain || !source.source) fail('UNIVERSAL_ROUTE_NETWORK_INVALID');
  if (!(UNIVERSAL_ROUTING_PROVIDERS as readonly string[]).includes(route.provider)) fail('UNIVERSAL_ROUTE_PROVIDER_INVALID');
  if (typeof route.protocol !== 'string' || !/^[a-z0-9.-]{1,40}$/.test(route.protocol)) fail('UNIVERSAL_ROUTE_PROTOCOL_INVALID');
  const inputToken = universalToken(route.inputToken, source.chain), outputToken = universalToken(route.outputToken, destination.chain);
  if (!universalDestinationAccepts(destination.key, outputToken.address)) fail('UNIVERSAL_ROUTE_NETWORK_INVALID');
  const inputAmount = units(route.inputAmount), expectedOutput = units(route.expectedOutput), minimumOutput = units(route.minimumOutput);
  if (BigInt(inputAmount) < 1n || BigInt(inputAmount) > universalAmountCeiling(source) || BigInt(minimumOutput) < 1n || BigInt(minimumOutput) > BigInt(expectedOutput) ||
      BigInt(expectedOutput) > universalAmountCeiling(destination)) fail('UNIVERSAL_ROUTE_AMOUNT_INVALID');
  if (!Number.isSafeInteger(route.slippageBps) || route.slippageBps < 1 || route.slippageBps > UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS) fail('UNIVERSAL_ROUTE_SLIPPAGE_INVALID');
  // The slippage bound is the owner's: the guaranteed minimum may never be further below the expected output than it allows. A Mayan order (auction)
  // carries its on-chain minimum with at most 8 decimals: the bound is cut to that precision (BUILD-FLOFI-MULTICHAIN-COVERAGE-001), never loosened more.
  const bound = BigInt(expectedOutput) * BigInt(10_000 - route.slippageBps) / 10_000n, orderData = route.order?.orderData as { mode?: unknown } | undefined;
  // A Swift order (BUILD-FLOFI-MULTICHAIN-AUTOMATION-001) carries its minimum at the same 8-decimal precision.
  const step = ((route.order?.kind === 'MAYAN_FAST_MCTP_EVM_V1' || route.order?.kind === 'MAYAN_FAST_MCTP_V1') && orderData?.mode === 'FAST_MCTP_ORDER'
    || route.order?.kind === 'MAYAN_SWIFT_V2') && outputToken.decimals > 8
    ? 10n ** BigInt(outputToken.decimals - 8) : 1n;
  if (BigInt(minimumOutput) < bound - bound % step) fail('UNIVERSAL_ROUTE_MINIMUM_BELOW_SLIPPAGE');
  const depositor = canonicalUniversalAddress(source, route.depositor, 'UNIVERSAL_ROUTE_ADDRESS_INVALID');
  const refundAddress = canonicalUniversalAddress(source, route.refundAddress, 'UNIVERSAL_ROUTE_ADDRESS_INVALID');
  const recipient = canonicalUniversalAddress(destination, route.recipient, 'UNIVERSAL_ROUTE_ADDRESS_INVALID');
  if (refundAddress !== depositor) fail('UNIVERSAL_ROUTE_REFUND_ADDRESS_INVALID');
  const chainToken = (chainId: string, token: string) => {
    if (chainId !== source.chain && chainId !== destination.chain) fail('UNIVERSAL_ROUTE_STEPS_INVALID');
    return token === 'native' ? token : canonicalUniversalToken(networkOf(chainId, 'UNIVERSAL_ROUTE_STEPS_INVALID'), token, 'UNIVERSAL_ROUTE_STEPS_INVALID');
  };
  if (!Array.isArray(route.steps) || route.steps.length < 1 || route.steps.length > 6) fail('UNIVERSAL_ROUTE_STEPS_INVALID');
  const steps = route.steps.map(s => {
    if (!s || !['BRIDGE', 'DESTINATION_SWAP', 'SOURCE_UNWRAP'].includes(s.kind) || typeof s.protocol !== 'string' || !/^[a-z0-9.-]{1,40}$/.test(s.protocol)) fail('UNIVERSAL_ROUTE_STEPS_INVALID');
    return { kind: s.kind, protocol: s.protocol, fromChain: s.fromChain, toChain: s.toChain, fromToken: chainToken(s.fromChain, s.fromToken),
      toToken: chainToken(s.toChain, s.toToken), amountIn: units(s.amountIn), amountOut: units(s.amountOut) };
  });
  const bridges = steps.filter(s => s.kind === 'BRIDGE');
  // BUILD-FLOFI-MAINNET-EXEC-002: an unwrapping route starts with exactly one SOURCE_UNWRAP of the whole input (token → native, 1:1, on the source
  // chain); its bridge then starts from the native coin. Any other route starts with its bridge, from the input token.
  const unwrapSteps = steps.filter(s => s.kind === 'SOURCE_UNWRAP'), unwrapping = unwrapSteps.length > 0, first = unwrapping ? steps[1] : steps[0];
  if (unwrapping && (unwrapSteps.length !== 1 || steps[0]!.kind !== 'SOURCE_UNWRAP' || inputToken.kind !== 'TOKEN' || steps[0]!.fromChain !== source.chain ||
      steps[0]!.toChain !== source.chain || steps[0]!.fromToken !== tokenKey(inputToken) || steps[0]!.toToken !== 'native' || steps[0]!.amountIn !== inputAmount ||
      steps[0]!.amountOut !== inputAmount)) fail('UNIVERSAL_ROUTE_STEPS_INVALID');
  if (bridges.length !== 1 || bridges[0]!.fromChain !== source.chain || bridges[0]!.toChain !== destination.chain || first?.kind !== 'BRIDGE' ||
      first.fromToken !== (unwrapping ? 'native' : tokenKey(inputToken)) || steps.at(-1)!.toToken !== tokenKey(outputToken) || steps.at(-1)!.toChain !== destination.chain ||
      first.amountIn !== inputAmount) fail('UNIVERSAL_ROUTE_STEPS_INVALID');
  if (!Array.isArray(route.fees) || route.fees.length > 16) fail('UNIVERSAL_ROUTE_FEES_INVALID');
  const fees = sortByJson(route.fees.map(f => {
    if (!f || !FEE_KINDS.includes(f.kind) || typeof f.label !== 'string' || f.label.length < 1 || f.label.length > 80 || typeof f.included !== 'boolean' ||
        !Number.isSafeInteger(f.decimals) || f.decimals < 0 || f.decimals > 36 || !symbolOk(f.symbol)) fail('UNIVERSAL_ROUTE_FEES_INVALID');
    const network = networkOf(f.chainId, 'UNIVERSAL_ROUTE_FEES_INVALID');
    if (f.chainId !== source.chain && f.chainId !== destination.chain) fail('UNIVERSAL_ROUTE_FEES_INVALID');
    const token = f.token === 'native' ? 'native' : canonicalUniversalToken(network, f.token, 'UNIVERSAL_ROUTE_FEES_INVALID');
    // The source network fee (and LayerZero's messaging fee) is paid in the source chain's native coin, outside the quote; every other line is inside it.
    const outside = OUTSIDE_QUOTE.includes(f.kind);
    if (outside !== !f.included || outside && (token !== 'native' || f.chainId !== source.chain) || f.kind === 'MESSAGING_FEE' && route.provider !== 'layerzero')
      fail('UNIVERSAL_ROUTE_FEES_INVALID');
    const feeRecipient = f.recipient === null ? null : canonicalUniversalAddress(network, f.recipient, 'UNIVERSAL_ROUTE_FEES_INVALID');
    return { kind: f.kind, label: f.label, chainId: f.chainId, token, decimals: f.decimals, symbol: f.symbol, amount: units(f.amount), included: f.included, recipient: feeRecipient };
  }));
  const s = route.source;
  let sourceTx: UniversalRouteSource;
  if (!s || s.chainId !== source.chain || s.ecosystem !== source.ecosystem) return fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  // BUILD-NORA-002: a LayerZero OFT route is the owner's own `send` on the source token's OFT, from an EVM source: no allowance (a native OFT burns from
  // its caller), exactly one bridge step, and a value that pays the quoted messaging fee (any excess is refunded by the endpoint to the owner).
  const layerZero = route.provider === 'layerzero';
  if (layerZero) {
    const messagingFee = fees.filter(f => f.kind === 'MESSAGING_FEE');
    if (s.ecosystem !== 'EVM' || inputToken.kind !== 'TOKEN' || s.approval !== null || s.unwrap !== undefined || unwrapping || steps.length !== 1 ||
        !s.deposit || typeof s.deposit.value !== 'string' || !UNITS.test(s.deposit.value) || typeof s.deposit.to !== 'string' || s.deposit.to.toLowerCase() !== inputToken.address ||
        typeof s.deposit.data !== 'string' || !s.deposit.data.startsWith(LAYERZERO_OFT_SEND_SELECTOR) || messagingFee.length !== 1 ||
        BigInt(messagingFee[0]!.amount) < 1n || BigInt(messagingFee[0]!.amount) > BigInt(s.deposit.value) || minimumOutput !== expectedOutput)
      fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  }
  if (s.ecosystem === 'EVM' && layerZero) {
    const d = s.deposit;
    if (d.data.length > 100_000 || !HEX.test(d.data)) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    sourceTx = { ecosystem: 'EVM', chainId: source.chain, approval: null, deposit: { to: canonicalUniversalAddress(source, d.to, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID'), data: d.data,
      value: d.value } };
  } else if (s.ecosystem === 'EVM') {
    const d = s.deposit;
    if (!d || typeof d.data !== 'string' || !HEX.test(d.data) || d.data.length < 10 || d.data.length > 100_000 || typeof d.value !== 'string' || !UNITS.test(d.value))
      fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    const to = canonicalUniversalAddress(source, d.to, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    let approval: { token: string; spender: string; amount: string } | null = null;
    let unwrap: { token: string; amount: string } | null = null;
    if (inputToken.kind === 'NATIVE') { if (s.approval !== null || s.unwrap !== undefined || d.value !== inputAmount) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'); }
    else if (s.unwrap !== undefined) {
      // The owner's WETH is unwrapped first; the deposit then carries exactly that native value and needs no token allowance.
      const u = s.unwrap;
      if (!unwrapping || !u || s.approval !== null || d.value !== inputAmount || units(u.amount, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID') !== inputAmount ||
          canonicalUniversalAddress(source, u.token, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID') !== inputToken.address) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
      unwrap = { token: inputToken.address!, amount: inputAmount };
    } else {
      if (d.value !== '0' || !s.approval) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
      approval = { token: canonicalUniversalAddress(source, s.approval!.token, 'UNIVERSAL_ROUTE_APPROVAL_INVALID'),
        spender: canonicalUniversalAddress(source, s.approval!.spender, 'UNIVERSAL_ROUTE_APPROVAL_INVALID'), amount: units(s.approval!.amount, 'UNIVERSAL_ROUTE_APPROVAL_INVALID') };
      if (approval.token !== inputToken.address || approval.amount !== inputAmount || approval.spender !== to) fail('UNIVERSAL_ROUTE_APPROVAL_INVALID');
    }
    if (unwrapping && !unwrap) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    // `unwrap` is written only when present, so every route reviewed before it existed keeps its exact commitment.
    sourceTx = { ecosystem: 'EVM', chainId: source.chain, approval, deposit: { to, data: d.data, value: d.value }, ...unwrap ? { unwrap } : {} };
  } else if (s.ecosystem === 'BITCOIN') {
    // BUILD-BITCOIN-CROSSCHAIN-004: only the native coin, exactly the input amount, to a canonical Bitcoin address, with a memo of the order id's size.
    const d = s.deposit;
    if (unwrapping || inputToken.kind !== 'NATIVE' || !d || units(d.amount, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID') !== inputAmount || typeof d.memo !== 'string'
        || !/^(?:[0-9a-f]{2}){66}$/.test(d.memo)) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    sourceTx = { ecosystem: 'BITCOIN', chainId: source.chain, deposit: { depository: canonicalUniversalAddress(source, d.depository, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID'),
      amount: inputAmount, memo: d.memo } };
  } else {
    if (unwrapping) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    const ix = s.instruction;
    if (!ix || !Array.isArray(ix.accounts) || ix.accounts.length < 1 || ix.accounts.length > 32 || typeof ix.data !== 'string' || !HEX.test(ix.data) || ix.data.length < 18 ||
        ix.data.length > 2_000) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    const programId = canonicalUniversalAddress(source, ix.programId, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    const accounts = ix.accounts.map(a => {
      if (!a || typeof a.isSigner !== 'boolean' || typeof a.isWritable !== 'boolean' || typeof a.pubkey !== 'string') fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
      // System Program and other program ids are legitimate instruction accounts here; only the 32-byte shape is required.
      if (a.pubkey !== '11111111111111111111111111111111') canonicalUniversalAddress(source, a.pubkey, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID');
      return { pubkey: a.pubkey, isSigner: a.isSigner, isWritable: a.isWritable };
    });
    // The owner is the only signer the deposit may require.
    if (accounts.some(a => a.isSigner && a.pubkey !== depositor) || !accounts.some(a => a.isSigner)) fail('UNIVERSAL_ROUTE_SIGNER_INVALID');
    sourceTx = { ecosystem: 'SOLANA', chainId: source.chain, instruction: { programId, accounts, data: ix.data } };
  }
  const o = route.order;
  // A Mayan FAST_MCTP order is refunded only by not executing (no refund target), except an auction order: its recipient, on the destination, in USDC.
  const mayanEvm = o?.kind === 'MAYAN_FAST_MCTP_EVM_V1', mayanSwift = o?.kind === 'MAYAN_SWIFT_V2', mayan = o?.kind === 'MAYAN_FAST_MCTP_V1' || mayanEvm || mayanSwift;
  // BUILD-NORA-002: a LayerZero OFT order belongs to the layerzero provider only, has no refund target, and its solver and depository are the source OFT.
  const lzOrder = o?.kind === 'LAYERZERO_OFT_V2';
  if (lzOrder !== layerZero || lzOrder && (o.refunds?.length !== 0 || sourceTx.ecosystem !== 'EVM' || o.solver !== sourceTx.deposit.to || o.depository !== sourceTx.deposit.to))
    fail('UNIVERSAL_ROUTE_ORDER_INVALID');
  if (!o || (o.kind !== 'RELAY_V2' && !mayan && !lzOrder) || !HASH.test(o.orderId) || !o.orderData || typeof o.orderData !== 'object' || Array.isArray(o.orderData) ||
      typeof o.solver !== 'string' || !/^0x[0-9a-f]{40}$/.test(o.solver) || !Number.isSafeInteger(o.deadline) || o.deadline <= 0 || typeof o.depository !== 'string' ||
      !Array.isArray(o.refunds) || (lzOrder ? false : mayan ? o.refunds.length > 1 || route.provider !== 'mayan' || sourceTx.ecosystem !== (mayanEvm ? 'EVM' : 'SOLANA')
        : o.refunds.length < 1 || o.refunds.length > 4)) fail('UNIVERSAL_ROUTE_ORDER_INVALID');
  if (route.provider === 'mayan' && !mayan) fail('UNIVERSAL_ROUTE_ORDER_INVALID');
  // A native BTC deposit funds only a Relay order, at that order's depository, bound by its own id.
  if (sourceTx.ecosystem === 'BITCOIN' && (o.kind !== 'RELAY_V2' || route.provider !== 'relay' || o.depository !== sourceTx.deposit.depository
      || sourceTx.deposit.memo !== relayBitcoinOrderMemo(o.orderId))) fail('UNIVERSAL_ROUTE_ORDER_INVALID');
  // A Swift order is refunded on the source chain, to the depositor, never anywhere else.
  if (mayanSwift && (o.refunds.length !== 1 || o.refunds[0]?.chainId !== source.chain || o.refunds[0]?.recipient !== depositor)) fail('UNIVERSAL_ROUTE_ORDER_INVALID');
  const order: UniversalRouteOrder = { kind: o.kind, orderId: o.orderId, orderData: JSON.parse(canonicalJson(o.orderData)) as Record<string, unknown>, solver: o.solver,
    deadline: o.deadline, depository: o.depository, refunds: o.refunds.map(r => {
      if (!r || typeof r.chainId !== 'string' || typeof r.recipient !== 'string' || typeof r.currency !== 'string') fail('UNIVERSAL_ROUTE_ORDER_INVALID');
      return { chainId: r.chainId, recipient: r.recipient, currency: r.currency };
    }) };
  if (route.destination?.additionalAuthorization !== 'NONE') fail('UNIVERSAL_ROUTE_DESTINATION_INVALID');
  const q = route.quote;
  if (!q || typeof q.id !== 'string' || q.id.length < 1 || q.id.length > 160 || !HASH.test(q.rawHash) || !isoTime(q.quotedAt) || !isoTime(q.expiresAt) ||
      Date.parse(q.expiresAt) <= Date.parse(q.quotedAt) || !Number.isSafeInteger(q.estimatedDurationSeconds) || q.estimatedDurationSeconds < 0 ||
      q.estimatedDurationSeconds > 86_400) fail('UNIVERSAL_ROUTE_QUOTE_INVALID');
  if (Date.parse(q.expiresAt) > o.deadline * 1000) fail('UNIVERSAL_ROUTE_QUOTE_INVALID');
  return { format: 'flofi.universal-route.v1', provider: route.provider, protocol: route.protocol, sourceChain: source.chain, destinationChain: destination.chain,
    inputToken, outputToken, inputAmount, expectedOutput, minimumOutput, slippageBps: route.slippageBps, depositor, recipient, refundAddress, steps, fees,
    source: sourceTx, order, destination: { additionalAuthorization: 'NONE' },
    quote: { id: q.id, rawHash: q.rawHash, quotedAt: q.quotedAt, expiresAt: q.expiresAt, estimatedDurationSeconds: q.estimatedDurationSeconds } };
}
/** Deterministic route commitment: key order and fee order cannot change it; any material byte does. */
export function universalRouteCommitment(route: UniversalRoute): string {
  return '0x' + createHash('sha256').update('flofi/universal-route-commitment/v1\n' + canonicalJson(canonicalizeUniversalRoute(route))).digest('hex');
}
/**
 * Fees inside the quote, summed per token (chain:token), for comparison. Relay's swap cost is left out: it moves with the market at every quote, is a gain at times, and is already in the output,
 * which is compared by itself. Its v2 quote did not itemize it.
 */
const includedFees = (route: UniversalRoute) => route.fees.filter(f => f.included && !(route.provider === 'relay' && f.kind === 'BRIDGE_OTHER')).reduce<Record<string, bigint>>((sum, f) => {
  const key = `${f.chainId}:${f.token}`; sum[key] = (sum[key] ?? 0n) + BigInt(f.amount); return sum; }, {});
/**
 * Material differences between a reviewed route and a candidate.
 * `REQUOTE`: a fresh quote from the same provider is compared to the reviewed route. Identity, protocol, steps, approvals, targets,
 * value, refund targets and fee recipients must be equal, and the provider must still expect to deliver at least the reviewed
 * guaranteed minimum (else the reviewed order would likely be refunded rather than filled). The executed bytes are still the
 * reviewed bytes; the fresh quote is only evidence that the provider still offers the reviewed route.
 * `EXACT`: any byte of the route, including calldata, order, quote identity and deadlines, is material.
 */
export function compareUniversalRoutes(reviewedInput: UniversalRoute, candidateInput: UniversalRoute, mode: 'REQUOTE' | 'EXACT'): readonly RouteChange[] {
  const a = canonicalizeUniversalRoute(reviewedInput), b = canonicalizeUniversalRoute(candidateInput), changes = new Set<RouteChange>();
  const same = (x: unknown, y: unknown) => canonicalJson(x) === canonicalJson(y);
  if (a.sourceChain !== b.sourceChain || a.destinationChain !== b.destinationChain) changes.add('CHAIN_CHANGED');
  if (!same({ ...a.inputToken, symbol: null }, { ...b.inputToken, symbol: null }) || !same({ ...a.outputToken, symbol: null }, { ...b.outputToken, symbol: null }))
    changes.add('TOKEN_CHANGED');
  if (a.inputAmount !== b.inputAmount) changes.add('AMOUNT_CHANGED');
  if (a.recipient !== b.recipient) changes.add('RECIPIENT_CHANGED');
  if (a.depositor !== b.depositor) changes.add('DEPOSITOR_CHANGED');
  if (a.refundAddress !== b.refundAddress || !same(a.order.refunds.map(r => [r.chainId, r.recipient]), b.order.refunds.map(r => [r.chainId, r.recipient])) ||
      // KAN-161: a Relay order's refund currency is part of what the owner reviewed (WETH or the native coin it wraps).
      a.provider === 'relay' && b.provider === 'relay' && !same(a.order.refunds.map(r => r.currency.toLowerCase()), b.order.refunds.map(r => r.currency.toLowerCase())))
    changes.add('REFUND_ADDRESS_CHANGED');
  if (a.provider !== b.provider) changes.add('PROVIDER_CHANGED');
  if (a.protocol !== b.protocol) changes.add('PROTOCOL_CHANGED');
  const shape = (r: UniversalRoute) => r.steps.map(s => [s.kind, s.protocol, s.fromChain, s.toChain, s.fromToken, s.toToken]);
  if (!same(shape(a), shape(b))) changes.add('STEPS_CHANGED');
  // BUILD-FLOFI-MAINNET-EXEC-002: only lines that pay an identified party are compared (a zero relayer line itemized in one quote only is not
  // a recipient change).
  if (!same(feeRecipients(a), feeRecipients(b))) changes.add('FEE_RECIPIENT_CHANGED');
  if (BigInt(b.expectedOutput) < BigInt(a.minimumOutput)) changes.add('MINIMUM_OUTPUT_DECREASED');
  if (a.slippageBps !== b.slippageBps) changes.add('SLIPPAGE_CHANGED');
  if (a.source.ecosystem !== b.source.ecosystem) changes.add('TRANSACTION_TARGET_CHANGED');
  else if (a.source.ecosystem === 'EVM' && b.source.ecosystem === 'EVM') {
    if (!same(a.source.approval, b.source.approval)) changes.add('APPROVAL_CHANGED');
    if (a.source.deposit.to !== b.source.deposit.to) changes.add('TRANSACTION_TARGET_CHANGED');
    if (a.source.deposit.data.slice(0, 10) !== b.source.deposit.data.slice(0, 10)) changes.add('TRANSACTION_FUNCTION_CHANGED');
    // BUILD-NORA-002: a LayerZero send's value is its messaging fee (with headroom), which moves with gas prices on every quote. A re-quote is judged on
    // the fee alone (below): the reviewed value must still pay the fresh fee. The exact comparison keeps every byte material.
    if (a.source.deposit.value !== b.source.deposit.value && !(mode === 'REQUOTE' && a.provider === 'layerzero' && b.provider === 'layerzero')) changes.add('VALUE_CHANGED');
    if (canonicalJson(a.source.unwrap ?? null) !== canonicalJson(b.source.unwrap ?? null)) changes.add('STEPS_CHANGED');
  } else if (a.source.ecosystem === 'SOLANA' && b.source.ecosystem === 'SOLANA') {
    if (a.source.instruction.programId !== b.source.instruction.programId) changes.add('TRANSACTION_TARGET_CHANGED');
    if (a.source.instruction.data.slice(0, 18) !== b.source.instruction.data.slice(0, 18)) changes.add('TRANSACTION_FUNCTION_CHANGED');
    if (!same(a.source.instruction.accounts.map(x => [x.isSigner, x.isWritable]), b.source.instruction.accounts.map(x => [x.isSigner, x.isWritable])))
      changes.add('TRANSACTION_TARGET_CHANGED');
  } else if (a.source.ecosystem === 'BITCOIN' && b.source.ecosystem === 'BITCOIN') {
    // BUILD-BITCOIN-CROSSCHAIN-004: the depository and the paid amount; the memo follows the order id (compared below, EXACT only).
    if (a.source.deposit.depository !== b.source.deposit.depository) changes.add('TRANSACTION_TARGET_CHANGED');
    if (a.source.deposit.amount !== b.source.deposit.amount) changes.add('VALUE_CHANGED');
  } else changes.add('TRANSACTION_TARGET_CHANGED'); // the two routes are funded on different ecosystems
  if (a.order.depository !== b.order.depository || a.order.kind !== b.order.kind) changes.add('BRIDGE_CONTRACT_CHANGED');
  if (mode === 'EXACT') {
    const data = (r: UniversalRoute) => r.source.ecosystem === 'EVM' ? r.source.deposit.data : r.source.ecosystem === 'BITCOIN' ? r.source.deposit.memo
      : canonicalJson(r.source.instruction);
    if (data(a) !== data(b)) changes.add('CALLDATA_CHANGED');
    if (!same(a.quote, b.quote) || a.expectedOutput !== b.expectedOutput || a.minimumOutput !== b.minimumOutput || !same(a.fees, b.fees) || a.order.orderId !== b.order.orderId)
      changes.add('QUOTE_CHANGED');
    if (a.order.deadline !== b.order.deadline) changes.add('DEADLINE_CHANGED');
  } else {
    const fa = includedFees(a), fb = includedFees(b);
    if (Object.keys(fb).some(k => !(k in fa))) changes.add('FEES_OUT_OF_BOUNDS');
    if (a.provider === 'layerzero' && a.source.ecosystem === 'EVM') {
      const fresh = universalMessagingFee(b);
      if (fresh === null || fresh > BigInt(a.source.deposit.value)) changes.add('FEES_OUT_OF_BOUNDS');
    }
    if (a.destinationChain === BITCOIN_MAINNET && b.destinationChain === BITCOIN_MAINNET) {
      // Check for a worsening provider quote before handing off the original order. Source gas has its own reviewed ceiling.
      if (BigInt(b.minimumOutput) < BigInt(a.minimumOutput)) changes.add('MINIMUM_OUTPUT_DECREASED');
      if (Object.entries(fb).some(([key, amount]) => amount > (fa[key] ?? 0n))) changes.add('FEES_OUT_OF_BOUNDS');
      if (a.order.solver !== b.order.solver) changes.add('PROTOCOL_CHANGED');
    }
  }
  return [...changes].sort();
}

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-MCP-001: the server-safe deterministic engine facade.
 *
 * It composes the functions the DApp already uses — no new authoring semantics:
 *   StrategySpec → the existing typed `Command` (the canvas/chat command set) → `editorReducer` from the initial editor state
 *   with the DApp's own ReviewContext → canonical Semantic Workflow IR (+ `semanticWorkflowHash`) → `lintWorkflow`,
 *   `resolveWorkflowCapability`, `describeProposal`, `summarize`, `workflowSteps`.
 * Pure: no React, network, storage, wallet, clock or model. The same spec always yields the same IR and hash, and that IR is
 * byte-identical to what the DApp authors for the equivalent chat sentence (tested). Nothing here can quote, simulate,
 * authorize, sign or submit; a composed workflow authorizes nothing.
 */
import { baseAssetRegistry, referenceRegistry, resolveWorkflowCapability, UNIVERSAL_ROUTER_DEPLOYMENT, type CapabilityBlocker, type EvidenceMaturity,
  type ExecutionEnvironment } from '@defi-workflow-engine/action-registry';
import { createReviewContext, lintWorkflow, reviewContextForChain, type ReviewContext } from '@defi-workflow-engine/reference-linter';
import { createHash } from 'node:crypto';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { capabilityBlockMessage } from '../domain/capability-view';
import { summarize, type Command } from '../domain/commands';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import type { Workflow } from '../domain/initial-workflow';
import { createSolanaSwapNode, isSolanaTokenReference } from '../domain/jupiter-authoring';
import { createAuthoredLending } from '../domain/lending-authoring';
import { describeProposal } from '../domain/proposal';
import { createRouterNode, routerNetworkOfInput, ROUTER_NETWORK_OPTIONS, type RouterBridgeInput, type RouterDestination, type RouterSource } from '../domain/router-authoring';
import { createUniversalBridgeFromInput, defaultUniversalOutput, layerZeroRegisteredPair, resolveUniversalAsset, universalAssetReference, type UniversalBridgeInput, type UniversalBridgeRouting } from '../domain/universal-bridge-authoring';
import { bitcoinAddressRefusal, BITCOIN_ORIGIN_RELAY_OUTPUTS, bitcoinOriginOutput, isSolanaPublicKey, isUniversalAccountSource, parseBitcoinAddress, UNIVERSAL_NETWORKS, type UniversalNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { networkIdentity } from '../domain/network-registry';
import { authoringAssetSymbol, exactCatalogSymbol } from '../domain/asset-catalogs';
import { createCryptoActionNode, type CryptoActionInput } from '../domain/crypto-action-picker';
import { createAuthoredTransfer, type RobinhoodTransferInput } from '../domain/robinhood-transfer-authoring';
import { BATCH_PAYMENT_BITCOIN_NETWORK, BATCH_PAYMENT_SOLANA_NETWORK, batchRecipientValid, createAuthoredBatchPayment, type BatchPaymentInput } from '../domain/batch-payment-authoring';
import { RECIPIENT_FORMATS } from '../domain/recipient-address';
import { solanaTransferProfileFor } from '../domain/solana-transfer-authoring';
import { SOLANA_MAINNET_TOKENS, solanaTransferAsset } from '@defi-workflow-engine/action-registry';
import { ROBINHOOD_LIQUIDITY_DEFAULT_FEE, ROBINHOOD_LIQUIDITY_DEFAULT_SLIPPAGE } from '../domain/robinhood-liquidity-authoring';
import { createSolanaLiquidityNode, SOLANA_LIQUIDITY_DEFAULT_SLIPPAGE } from '../domain/solana-liquidity-authoring';
import { createAuthoredBorrow, createAuthoredRepay, createAuthoredSupply, createAuthoredWithdraw, lendingProfileFor } from '../domain/supply-authoring';
import { solanaLendingMarketFor, solanaLendingMarketOption, solanaLendingMarketOptions, type SolanaLendingProtocolId } from '../domain/solana-lending-authoring';
import { DEFAULT_SLIPPAGE } from '../domain/slippage-policy';
import { createSwapNode, type Direction } from '../domain/swap-authoring';
import { DEFAULT_SLIPPAGE_BPS, defaultSlippageWithin, formatSlippage } from '../domain/slippage-policy';
import { createUniswapLiquidityNode, uniswapLiquidityProfileFor, type UniswapLiquidityNetwork } from '../domain/uniswap-liquidity-authoring';
import { workflowSteps, type WorkflowStep } from '../domain/workflow-steps';
import { isBitcoinOriginBridge, isBitcoinPayment, isDestinationOnlyNetwork, type DestinationNetworkId, isStrategyInput, isStrategySpec, isStrategyWorkflow, MAX_WORKFLOW_STEPS, strategyInputIssues, strategySpecIssues, NETWORK_IDS, type NetworkId, type SchemaIssue, type StrategyInput,
  type SolanaLendingStrategyProtocol, type StrategySpec } from './strategy-spec';
import { canonicalBindings, validateBindings, type WorkflowBinding, type WorkflowBindingInput } from './workflow-bindings';

/** The DApp's initial ReviewContext (`app/page.tsx`): Base mainnet assets from the reference registry. */
export function dappReviewContext(): ReviewContext {
  return createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id,
    actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry });
}
/** The context the DApp derives for a workflow (`state/workflow-store.tsx`): a testnet swap's own chain, else the initial one. */
export function reviewContextOf(workflow: Workflow): ReviewContext {
  const swapChain = workflow.nodes.find(n => n.actionType === 'asset.swap.exact-input' && (n.chainId === 'eip155:84532' || n.chainId === 'eip155:11155111'))?.chainId;
  return swapChain ? reviewContextForChain(swapChain, dappReviewContext()) : dappReviewContext();
}
/** The canonical `semanticWorkflowHash`, computed exactly as the flows compute it for Review and the Manifest. */
export function semanticWorkflowHash(workflow: Workflow): string {
  return hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow)));
}

/** Network facts the facade needs; labels are the authoring modules' own network names. */
export const NETWORKS: Readonly<Record<NetworkId, { readonly label: string; readonly class: 'MAINNET' | 'TESTNET' | 'DEVNET'; readonly environment: ExecutionEnvironment }>> = Object.freeze(
  Object.fromEntries(NETWORK_IDS.map(key => {
    const identity = networkIdentity(key)!;
    return [key, { label: identity.name, class: key === 'solana-devnet' ? 'DEVNET' : identity.environment,
      environment: identity.environment === 'MAINNET' ? 'MAINNET' : 'PUBLIC_TESTNET' }];
  })) as Record<NetworkId, { label: string; class: 'MAINNET' | 'TESTNET' | 'DEVNET'; environment: ExecutionEnvironment }>);
/** BTC-NATIVE-001: the facts of a bridge destination, Bitcoin Mainnet included (a real-funds mainnet that is never an account network). */
export const destinationNetworkFacts = (id: DestinationNetworkId) => isDestinationOnlyNetwork(id)
  ? { label: 'Bitcoin', class: 'MAINNET' as const, environment: 'MAINNET' as ExecutionEnvironment } : NETWORKS[id];
/**
 * BUILD-BASE-001: the catalog networks (official asset catalog: Robinhood Chain, Base) by strategy id → their authoring network name. Their
 * swaps, positions and transfers are the Canvas's catalog actions; Base's USDC ⇄ WETH swap keeps its BUILD-002 command (hash continuity).
 */
const catalogNetworkName = (network: NetworkId): string | null => { const identity = networkIdentity(network); return identity?.catalog ? identity.name : null; };
const referencePair = (spec: { readonly network: NetworkId; readonly inputAsset: string; readonly outputAsset: string }) => spec.network === 'base' &&
  new Set([spec.inputAsset, spec.outputAsset].map(s => s.toUpperCase())).size === 2 && [spec.inputAsset, spec.outputAsset].every(s => ['USDC', 'WETH'].includes(s.toUpperCase()));
/** The router's chain names of a bridge's networks (BUILD-RH-002: Robinhood Chain in and out of Base and Arbitrum One). */
const ROUTER_CHAIN = Object.freeze(Object.fromEntries(Object.values(ROUTER_NETWORK_OPTIONS).flatMap(option => [
  [networkIdentity(option.sourceLabel)!.key, option.source], [networkIdentity(option.destinationLabel)!.key, option.destination],
])));
const routerChains = (spec: Extract<StrategySpec, { action: 'bridge' }>) =>
  ({ source: ROUTER_CHAIN[spec.sourceNetwork] as RouterSource, destination: ROUTER_CHAIN[spec.destinationNetwork] as RouterDestination });
const ROUTING = { auto: 'AUTO', lifi: 'LIFI', across: 'ACROSS' } as const;
type BridgeSpec = Extract<StrategySpec, { action: 'bridge' }>;
const isUniversalKey = (network: string): network is UniversalNetworkKey => Object.hasOwn(UNIVERSAL_NETWORKS, network);
/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001: a bridge stays on the certified BUILD-ROUTER-001 Router when it is exactly one of its pairs (its source
 * token, its destination token, an EVM recipient) under its own policy (auto, lifi or across): the same command and workflow hash as before.
 * Every other mainnet bridge — Solana in or out, another asset, `best` or `relay` routing — is a universal bridge.
 */
export function isUniversalBridgeSpec(spec: BridgeSpec): boolean {
  if (!isUniversalKey(spec.sourceNetwork) || !isUniversalKey(spec.destinationNetwork) || spec.sourceNetwork === spec.destinationNetwork) return false;
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion is always a universal bridge node (Relay only, run on the native BTC flow).
  if (spec.sourceNetwork === 'bitcoin') return true;
  if (spec.routing === 'best' || spec.routing === 'relay' || spec.routing === 'mayan' || spec.routing === 'layerzero' || isDestinationOnlyNetwork(spec.destinationNetwork)) return true;
  const chains = routerChains(spec), network = chains.source && chains.destination ? routerNetworkOfInput(chains) : null;
  if (!network) return true;
  const pair = ROUTER_NETWORK_OPTIONS[network].pair;
  return bridgeSymbol(spec.sourceNetwork as NetworkId, spec.asset) !== pair.source.symbol ||
    spec.outputAsset !== undefined && bridgeSymbol(spec.destinationNetwork, spec.outputAsset) !== pair.destination.symbol || spec.recipient !== undefined && !/^0x/i.test(spec.recipient);
}
/** A bridge asset's canonical symbol (a catalog name resolves to its symbol); an unresolvable reference is kept as written for the decision. */
function bridgeSymbol(network: NetworkId, reference: string): string {
  try { return isUniversalKey(network) ? resolveUniversalAsset(network, universalAssetReference(network, reference)).symbol : reference; }
  catch { return reference; }
}
const UNIVERSAL_ROUTING: Readonly<Record<NonNullable<BridgeSpec['routing']>, UniversalBridgeRouting>> = { auto: 'BEST', best: 'BEST', relay: 'RELAY', lifi: 'LIFI', mayan: 'MAYAN', across: 'ACROSS',
  layerzero: 'LAYERZERO' };
/**
 * Defaults FloFi applies when a spec omits slippage: the same values the Copilot planners and profiles use. BUILD-FLOFI-PRODUCT-UX-001: the shared
 * product default (1%, `slippage-policy.ts`), within the route's own limit; an explicit `slippageBps` is always kept as written.
 */
export function defaultSlippageBps(spec: StrategySpec): number | null {
  switch (spec.action) {
    case 'bridge': return defaultSlippageWithin(isUniversalBridgeSpec(spec) ? UNIVERSAL_ROUTER_DEPLOYMENT.maximumSlippageBps
      : ROUTER_NETWORK_OPTIONS[routerNetworkOfInput(routerChains(spec)) ?? 'mainnet'].profile.maximumSlippageBps);
    case 'swap': case 'lending_composition': return DEFAULT_SLIPPAGE_BPS;
    case 'add_liquidity': return spec.network === 'solana-devnet' || spec.network === 'solana' ? Number(SOLANA_LIQUIDITY_DEFAULT_SLIPPAGE)
      : catalogNetworkName(spec.network) ? Number(ROBINHOOD_LIQUIDITY_DEFAULT_SLIPPAGE) : uniswapLiquidityProfileFor(NETWORKS[spec.network].label).defaultSlippageBps;
    default: return null;
  }
}
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a strategy's lending protocol (`kamino` / `jupiter-lend`) and the authoring module's protocol id, both ways.
 * The strategy spelling is the published contract (BUILD naming table); the node's protocol is `kamino-lend` / `jupiter-lend`.
 */
export const SOLANA_LENDING_PROTOCOL_OF: Readonly<Record<SolanaLendingStrategyProtocol, SolanaLendingProtocolId>> = Object.freeze({ kamino: 'kamino-lend', 'jupiter-lend': 'jupiter-lend' });
export const SOLANA_LENDING_STRATEGY_PROTOCOL_OF: Readonly<Record<SolanaLendingProtocolId, SolanaLendingStrategyProtocol>> = Object.freeze({ 'kamino-lend': 'kamino', 'jupiter-lend': 'jupiter-lend' });
type LendingSpec = Extract<StrategySpec, { action: 'supply' | 'borrow' | 'repay' | 'withdraw' }>;
export type SolanaLendingSpec = Extract<LendingSpec, { network: 'solana' }>;
export const isSolanaLendingSpec = (spec: StrategySpec): spec is SolanaLendingSpec =>
  (spec.action === 'supply' || spec.action === 'borrow' || spec.action === 'repay' || spec.action === 'withdraw') && spec.network === 'solana';
/**
 * The canonical Solana lending strategy: the registry market made explicit (resolved through the shared authoring module when only the asset was
 * named), the amount mode and the position. A market the protocol does not have for this asset and action, or an asset several of its markets take,
 * is refused with a closed code — never resolved to the nearest market.
 */
function normalizeSolanaLending(spec: SolanaLendingSpec, notes: string[]): SolanaLendingSpec {
  const protocol = SOLANA_LENDING_PROTOCOL_OF[spec.protocol], wanted = spec as SolanaLendingSpec & { market?: string; mode?: 'EXACT' | 'FULL'; position?: string };
  const option = wanted.market !== undefined ? solanaLendingMarketOption(wanted.market, spec.action) : solanaLendingMarketFor(protocol, spec.action, spec.asset);
  if (!option) throw new Error(wanted.market !== undefined ? 'SOLANA_LENDING_MARKET_UNSUPPORTED'
    : solanaLendingMarketOptions(protocol, spec.action).some(o => o.asset.symbol === spec.asset) ? 'SOLANA_LENDING_MARKET_REQUIRED' : 'SOLANA_LENDING_ASSET_UNSUPPORTED');
  if (option.protocol !== protocol) throw new Error('SOLANA_LENDING_MARKET_PROTOCOL_MISMATCH');
  if (option.asset.symbol !== spec.asset) throw new Error('SOLANA_LENDING_MARKET_ASSET_MISMATCH');
  const mode = wanted.mode ?? 'EXACT', position = wanted.position ?? 'DEFAULT';
  if (position !== 'DEFAULT' && option.product === 'JUPITER_EARN') throw new Error('SOLANA_LENDING_POSITION_UNSUPPORTED');
  if (wanted.market === undefined) notes.push(`Market ${option.label} (${option.marketId}): the only ${option.providerLabel} market for ${spec.action} of ${spec.asset}.`);
  if (position === 'DEFAULT' && option.product !== 'JUPITER_EARN') notes.push('Position: the signing wallet\'s single position in this market, bound at Review.');
  if (mode === 'FULL') notes.push(spec.action === 'repay'
    ? `Repay all: ${spec.amount} ${spec.asset} is the most the wallet spends; whether any debt is left is reported after the transaction lands.`
    : `Withdraw all: ${spec.amount} ${spec.asset} is the expected amount; the protocol withdraws the whole position, only when it has no debt.`);
  if (option.product === 'JUPITER_EARN' && spec.action === 'supply') notes.push('A Jupiter Lend Earn deposit earns yield and is never collateral for a loan.');
  return { version: 1, action: spec.action, network: 'solana', protocol: spec.protocol, market: option.marketId, asset: spec.asset, amount: spec.amount,
    ...spec.action === 'repay' || spec.action === 'withdraw' ? { mode } : {}, position } as SolanaLendingSpec;
}
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: the canonical Bitcoin-origin conversion. Native BTC only, from the owner's own Bitcoin wallet (UniSat, signed in
 * FloFi), through Relay only (`routing: relay`: best and auto name no other provider here, every other provider is refused), to an asset of the verified
 * route matrix (`bitcoinOriginOutput`; anything else is refused, never mapped to something nearby). Without a recipient, the owner's connected wallet of
 * the destination network receives it (`CONNECTED_DESTINATION_WALLET`, bound when the owner reviews it in FloFi).
 */
function normalizeBitcoinOrigin(spec: BridgeSpec, slippage: number, notes: string[]): BridgeSpec {
  const destination = spec.destinationNetwork;
  if (!isUniversalAccountSource(destination)) throw new Error('BITCOIN_BRIDGE_DESTINATION_UNSUPPORTED');
  if (resolveUniversalAsset('bitcoin', spec.asset).symbol !== 'BTC') throw new Error('UNIVERSAL_ASSET_UNKNOWN');
  if (spec.routing !== undefined && !['auto', 'best', 'relay'].includes(spec.routing)) throw new Error('UNIVERSAL_BITCOIN_SOURCE_PROVIDER_UNSUPPORTED');
  // The destination asset is read against the verified matrix first (its symbol, or its exact contract/mint@decimals), so an asset Relay was never
  // verified for is refused as such, whatever catalogs are loaded; the catalog must then name that same asset.
  const written = spec.outputAsset?.trim(), explicit = written ? /^([^@\s]+)@([0-9]{1,2})$/.exec(written) : null;
  const verified = written === undefined ? BITCOIN_ORIGIN_RELAY_OUTPUTS[destination].find(o => o.kind === 'NATIVE')
    : BITCOIN_ORIGIN_RELAY_OUTPUTS[destination].find(o => explicit ? o.address !== null && o.decimals === Number(explicit[2])
      && (o.address === explicit[1] || /^0x/.test(o.address) && o.address === explicit[1]!.toLowerCase())
      : o.symbol === written.toUpperCase() || o.kind === 'NATIVE' && destination === 'solana' && written.toUpperCase() === 'SOLANA');
  if (!verified) throw new Error('BITCOIN_BRIDGE_ROUTE_UNSUPPORTED');
  // Its symbol when the network's catalog names exactly that asset by it, else its exact contract/mint@decimals (the same node and hash either way; a
  // catalog that names another token by that symbol, or none, never changes which asset is delivered).
  const same = (asset: { readonly kind: string; readonly decimals: number; readonly address?: string }) => asset.kind === verified.kind && asset.decimals === verified.decimals
    && (asset.kind === 'NATIVE' || bitcoinOriginOutput(destination, { kind: 'TOKEN', address: asset.address ?? null }) === verified);
  const named = (() => { try { return same(resolveUniversalAsset(destination, verified.symbol).asset); } catch { return false; } })();
  const outputAsset = named || verified.address === null ? verified.symbol : `${verified.address}@${verified.decimals}`;
  if (!same(resolveUniversalAsset(destination, outputAsset).asset)) throw new Error('BITCOIN_BRIDGE_ROUTE_UNSUPPORTED');
  const network = UNIVERSAL_NETWORKS[destination], evm = network.ecosystem === 'EVM';
  if (spec.recipient !== undefined && (evm ? !/^0x[0-9a-fA-F]{40}$/.test(spec.recipient) : !isSolanaPublicKey(spec.recipient))) throw new Error('UNIVERSAL_RECIPIENT_INVALID');
  notes.push('Native BTC leaves your own Bitcoin wallet (UniSat, Xverse or Leather): you review the live Relay quote and sign the deposit in FloFi; no agent, chat or channel can sign it.');
  if (spec.routing !== 'relay') notes.push('Routing Relay applied: Relay is the only provider whose native BTC deposit FloFi builds and verifies itself.');
  if (spec.outputAsset === undefined) notes.push(`No destination asset given: ${verified.symbol} on ${network.name} is proposed and shown at Review.`);
  notes.push(spec.recipient === undefined ? `No recipient given: the ${evm ? 'EVM' : 'Solana'} wallet you connect in the FloFi app receives the ${verified.symbol} (bound at Review).`
    : `The ${verified.symbol} is delivered to ${spec.recipient} on ${network.name}.`);
  notes.push(`The deposit is final after six Bitcoin confirmations; the delivery is reported only once verified on ${network.name}, and a refund only once verified on the Bitcoin network.`);
  return { version: 1, action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork: destination, asset: 'BTC', outputAsset, amount: spec.amount, routing: 'relay',
    slippageBps: slippage, ...spec.recipient === undefined ? {} : { recipient: evm ? spec.recipient.toLowerCase() : spec.recipient } };
}
/** Primary network of a spec (the bridge's source). */
// BUILD-BITCOIN-WALLET-003: a native BTC transfer's network is Bitcoin Mainnet (a real-funds mainnet that is never an account network nor a bridge source).
export const strategyNetwork = (spec: StrategySpec): DestinationNetworkId => spec.action === 'bridge' ? spec.sourceNetwork : spec.network;

/** The spec with every default made explicit and addresses lower-cased: its canonical form. */
export function normalizeStrategy(spec: StrategySpec): { readonly strategy: StrategySpec; readonly notes: readonly string[] } {
  const notes: string[] = [], lower = (value: string) => value.toLowerCase();
  const symbol = (network: NetworkId, reference: string) => {
    const identity = networkIdentity(network);
    return identity?.catalog ? authoringAssetSymbol(identity.chain, reference) : reference;
  };
  const reserveSymbol = (network: NetworkId, reference: string) => {
    try { return lendingProfileFor(NETWORKS[network].label, reference).symbol; } catch { return symbol(network, reference); }
  };
  const slippage = 'slippageBps' in spec && spec.slippageBps !== undefined ? spec.slippageBps : defaultSlippageBps(spec);
  if (!('slippageBps' in spec && spec.slippageBps !== undefined) && slippage !== null) notes.push(`Default slippage ${formatSlippage(slippage)} applied.`);
  switch (spec.action) {
    case 'bridge': {
      if (isBitcoinOriginBridge(spec)) return { notes, strategy: normalizeBitcoinOrigin(spec, slippage!, notes) };
      if (isUniversalBridgeSpec(spec)) {
        const source = spec.sourceNetwork as UniversalNetworkKey, destination = spec.destinationNetwork as UniversalNetworkKey;
        // Catalog networks resolve names and symbols exactly as every other action does (same refusals for unknown or unloaded assets).
        const asset = universalAssetReference(source, spec.asset), input = resolveUniversalAsset(source, asset);
        const outputAsset = spec.outputAsset !== undefined ? universalAssetReference(destination, spec.outputAsset) : defaultUniversalOutput(source, input.symbol, destination);
        const output = resolveUniversalAsset(destination, outputAsset);
        const cross = UNIVERSAL_NETWORKS[source].ecosystem !== UNIVERSAL_NETWORKS[destination].ecosystem;
        if (spec.outputAsset === undefined) notes.push(`No destination asset given: ${output.symbol} on ${UNIVERSAL_NETWORKS[destination].name} is proposed and shown at Review.`);
        if (spec.routing === undefined || spec.routing === 'auto') notes.push('Default routing best applied: every provider is asked; the executable route with the highest guaranteed minimum is chosen and shown at Review.');
        // BUILD-NORA-002: beside the BRS LayerZero OFT the automatic choice is judged on total cost; Solana cannot send BRS through it yet.
        if (['auto', 'best'].includes(spec.routing ?? 'auto') && layerZeroRegisteredPair(UNIVERSAL_NETWORKS[source].chain, input.asset,
          UNIVERSAL_NETWORKS[destination].chain, output.asset)) notes.push(source === 'solana'
          ? 'LayerZero cannot send BRS from Solana yet: only another provider\'s route could run, and the Review says so if there is none.'
          : 'BRS also goes through its own LayerZero OFT: routes are compared on total cost (its messaging fee and gas included); if they cannot be compared safely, nothing is chosen and you name the provider.');
        // BTC-NATIVE-001: Bitcoin needs the explicit Bitcoin address (FloFi connects no Bitcoin wallet; "my wallet" is never inferred).
        const bitcoin = UNIVERSAL_NETWORKS[destination].ecosystem === 'BITCOIN';
        if (bitcoin && spec.recipient === undefined) throw new Error('UNIVERSAL_BITCOIN_RECIPIENT_REQUIRED');
        // Only Relay delivers native BTC that FloFi verifies; a policy naming a provider that cannot is refused, never handed off to fail at Simulate.
        if (bitcoin && spec.routing !== undefined && !['auto', 'best', 'relay'].includes(spec.routing)) throw new Error('UNIVERSAL_BITCOIN_ROUTING_UNSUPPORTED');
        if (spec.recipient === undefined) notes.push(cross ? `No recipient given: the ${UNIVERSAL_NETWORKS[destination].ecosystem === 'SOLANA' ? 'Solana' : 'EVM'} wallet you connect in the FloFi app receives the funds (bound at Review).`
          : 'No recipient given: the wallet that signs in the FloFi app receives the funds (bound at Review).');
        if (bitcoin) notes.push('Native BTC on the Bitcoin network is delivered to the Bitcoin address given (never a token such as WBTC or cbBTC); it is final after six confirmations.');
        const evmDestination = UNIVERSAL_NETWORKS[destination].ecosystem === 'EVM';
        if (spec.recipient !== undefined && (evmDestination ? !/^0x[0-9a-fA-F]{40}$/.test(spec.recipient) : bitcoin ? !parseBitcoinAddress(spec.recipient) : !isSolanaPublicKey(spec.recipient)))
          throw new Error(bitcoin ? (bitcoinAddressRefusal(spec.recipient) ?? 'UNIVERSAL_RECIPIENT_INVALID') : 'UNIVERSAL_RECIPIENT_INVALID');
        const recipient = spec.recipient === undefined ? undefined : evmDestination ? lower(spec.recipient) : bitcoin ? parseBitcoinAddress(spec.recipient)!.address : spec.recipient;
        return { notes, strategy: { version: 1, action: 'bridge', sourceNetwork: spec.sourceNetwork, destinationNetwork: spec.destinationNetwork, asset,
          outputAsset, amount: spec.amount, routing: spec.routing === undefined || spec.routing === 'auto' ? 'best' : spec.routing, slippageBps: slippage!,
          ...recipient === undefined ? {} : { recipient } } };
      }
      if (spec.routing === undefined) notes.push('Default routing auto applied: LI.FI first, direct Across only if LI.FI has no reconcilable route.');
      if (spec.recipient === undefined) notes.push('No recipient given: the wallet that signs in the FloFi app receives the funds (bound at Review).');
      const source = spec.sourceNetwork as NetworkId;
      return { notes, strategy: { version: 1, action: 'bridge', sourceNetwork: spec.sourceNetwork, destinationNetwork: spec.destinationNetwork, asset: spec.asset.includes('@') ? bridgeSymbol(source, spec.asset) : symbol(source, spec.asset), amount: spec.amount,
        routing: spec.routing ?? 'auto', slippageBps: slippage!, ...spec.recipient === undefined ? {} : { recipient: lower(spec.recipient) } } };
    }
    case 'swap': {
      // BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (MCP review F1/F2): ChatGPT/Claude pass the user's words. On Solana mainnet "Solana"/"sol" is the coin SOL
      // and "usdc"/"usdt" are USDC/USDT, canonical in the published strategy itself (one meaning, one strategy, one hash). Devnet is unchanged.
      const canonical = (written: string) => {
        if (/^0x/i.test(written)) {
          const identity = networkIdentity(spec.network);
          const [address, decimals] = written.split('@');
          if (!identity?.catalog || identity.environment !== 'MAINNET' || !address || !decimals) return refuse('ASSET_UNKNOWN');
          // The catalog's own refusal (unavailable, decimals mismatch, unknown) first; then the symbol must name this exact asset alone.
          authoringAssetSymbol(identity.chain, written);
          if (!exactCatalogSymbol(identity.chain, address, Number(decimals))) return refuse('ASSET_REFERENCE_AMBIGUOUS');
        }
        if (spec.network !== 'solana') return symbol(spec.network, written);
        // CG-007: an exact SPL mint with its decimals (`mint@decimals`, the `strategyAsset` FloFi's market tools return) is never matched by symbol: SOL,
        // USDC, USDT and (BUILD-NORA-001) BRS at their own mint and decimals read as themselves (one meaning, one hash); any other is kept exactly as written, and Simulate
        // verifies the mint, its token program and its decimals on chain (CG-005).
        if (isSolanaTokenReference(written)) {
          const [mint, decimals] = written.split('@') as [string, string];
          return Object.values(SOLANA_MAINNET_TOKENS).find(token => token.mint === mint && token.decimals === Number(decimals))?.symbol ?? written;
        }
        // BUILD-NORA-001: every listed Solana mainnet token (SOL, USDC, USDT, BRS) reads as its registry symbol.
        const upper = written.toUpperCase(); return upper === 'SOLANA' ? 'SOL' : Object.values(SOLANA_MAINNET_TOKENS).some(token => token.symbol === upper) ? upper : symbol(spec.network, written); };
      return { notes, strategy: { version: 1, action: 'swap', network: spec.network, inputAsset: canonical(spec.inputAsset), outputAsset: canonical(spec.outputAsset), amount: spec.amount, slippageBps: slippage! } };
    }
    // BUILD AAVE-V3-EXPANSION-001: a lending asset is canonical as its Aave market's reserve label (exact identity, independent of whether the
    // network's token catalog is loaded); anything that is not a reserve keeps the catalog resolution and its refusals.
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend / Jupiter Lend on Solana are decided before (and never reach) the Aave reserve reading.
    case 'supply': case 'borrow': case 'repay':
      if (spec.network === 'solana') return { notes, strategy: normalizeSolanaLending(spec, notes) };
      return { notes, strategy: { version: 1, action: spec.action, network: spec.network, asset: reserveSymbol(spec.network, spec.asset), amount: spec.amount, beneficiary: lower(spec.beneficiary) } };
    case 'withdraw':
      if (spec.network === 'solana') return { notes, strategy: normalizeSolanaLending(spec, notes) };
      return { notes, strategy: { version: 1, action: 'withdraw', network: spec.network, asset: reserveSymbol(spec.network, spec.asset), amount: spec.amount } };
    case 'add_liquidity': {
      // BUILD-RH-002: a catalog-network position (Robinhood Chain, BUILD-BASE-001 Base) names its fee tier (default 0.3%); other networks have one pool each.
      const catalog = catalogNetworkName(spec.network) !== null;
      const feeTier = catalog ? spec.feeTier ?? ROBINHOOD_LIQUIDITY_DEFAULT_FEE : spec.feeTier;
      if (catalog && spec.feeTier === undefined) notes.push(`Default fee tier ${ROBINHOOD_LIQUIDITY_DEFAULT_FEE / 10_000}% applied.`);
      // BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the protocol is part of what was asked. Orca, the only one before, stays unsaid, so what was composed before keeps its hash.
      if (spec.protocol && spec.network !== 'solana' && !(spec.network === 'solana-devnet' && spec.protocol === 'orca-whirlpools')) throw new Error('LIQUIDITY_PROTOCOL_UNSUPPORTED');
      const amounts = Object.entries(spec.maxAmounts).map(([reference, amount]) => [symbol(spec.network, reference), amount] as const);
      if (new Set(amounts.map(([asset]) => asset)).size !== amounts.length) throw new Error('INVALID_ASSET_PAIR');
      return { notes, strategy: { version: 1, action: 'add_liquidity', network: spec.network, maxAmounts: Object.fromEntries(amounts),
        range: spec.range.unit === 'full' ? { unit: 'full' } : { unit: spec.range.unit, lower: spec.range.lower, upper: spec.range.upper },
        ...feeTier === undefined ? {} : { feeTier }, ...spec.protocol === 'meteora-dlmm' ? { protocol: spec.protocol } : {}, slippageBps: slippage! } };
    }
    case 'transfer': {
      // BUILD-SOLANA-TRANSFER-UX-001: a Solana transfer always names its destination wallet (kept case-sensitive); a mint states decimals and program.
      if (spec.network === 'solana' || spec.network === 'solana-devnet') {
        if (spec.recipient === undefined) throw new Error('SOLANA_TRANSFER_RECIPIENT_REQUIRED');
        if (/^0x/i.test(spec.recipient)) throw new Error('SOLANA_TRANSFER_RECIPIENT_INVALID');
        // A verified asset is canonical by symbol, whether named by symbol or by its mint (stated decimals/program must then match it).
        const profile = solanaTransferProfileFor(NETWORKS[spec.network].label as 'Solana' | 'Solana Devnet'), known = solanaTransferAsset(profile, spec.asset);
        if (known && known.mint === spec.asset && (spec.decimals !== undefined && spec.decimals !== known.decimals || spec.tokenProgram !== undefined && spec.tokenProgram !== known.program))
          throw new Error('SOLANA_TRANSFER_MINT_DECIMALS_MISMATCH');
        if (known && known.mint !== spec.asset && (spec.decimals !== undefined || spec.tokenProgram !== undefined)) throw new Error('SOLANA_TRANSFER_TOKEN_FIELDS_UNEXPECTED');
        if (!known && (spec.decimals === undefined || spec.tokenProgram === undefined)) throw new Error('SOLANA_TRANSFER_TOKEN_FIELDS_REQUIRED');
        const asset = known?.symbol ?? spec.asset;
        if (known) return { notes, strategy: { version: 1, action: 'transfer', network: spec.network, asset, amount: spec.amount, recipient: spec.recipient } };
        return { notes, strategy: { version: 1, action: 'transfer', network: spec.network, asset, amount: spec.amount, recipient: spec.recipient,
          ...spec.decimals === undefined ? {} : { decimals: spec.decimals }, ...spec.tokenProgram === undefined ? {} : { tokenProgram: spec.tokenProgram } } };
      }
      // BUILD-BITCOIN-WALLET-003: native BTC only, to an explicit Bitcoin Mainnet address (its canonical form; checksum and type verified here).
      if (spec.network === 'bitcoin') {
        if (spec.asset !== 'BTC') throw new Error('BITCOIN_TRANSFER_ASSET_UNSUPPORTED');
        if (spec.decimals !== undefined || spec.tokenProgram !== undefined) throw new Error('TRANSFER_PROFILE_UNSUPPORTED');
        if (spec.recipient === undefined) throw new Error('BITCOIN_TRANSFER_RECIPIENT_REQUIRED');
        const recipient = parseBitcoinAddress(spec.recipient);
        if (!recipient) throw new Error('BITCOIN_ADDRESS_INVALID');
        notes.push('Native BTC on Bitcoin Mainnet: the owner signs in their own Bitcoin wallet; the network fee is estimated live at Simulate, and the owner chooses the fee rate (Economy, Standard, Priority or their own sat/vB) in FloFi, never in a strategy.');
        return { notes, strategy: { version: 1, action: 'transfer', network: 'bitcoin', asset: 'BTC', amount: spec.amount, recipient: recipient.address } };
      }
      if (spec.decimals !== undefined || spec.tokenProgram !== undefined) throw new Error('TRANSFER_PROFILE_UNSUPPORTED');
      if (spec.recipient !== undefined && !/^0x[0-9a-fA-F]{40}$/.test(spec.recipient)) throw new Error('TRANSFER_RECIPIENT_INVALID');
      if (spec.recipient === undefined) notes.push('No recipient given: the wallet that signs in the FloFi app receives the transfer (bound at Review).');
      return { notes, strategy: { version: 1, action: 'transfer', network: spec.network, asset: symbol(spec.network, spec.asset), amount: spec.amount,
        ...spec.recipient === undefined ? {} : { recipient: lower(spec.recipient) } } };
    }
    case 'batch_payment': {
      // KAN-20: a Solana batch keeps every base58 recipient VERBATIM (letter case is part of the key; never lower-cased), each one a wallet key on the
      // Ed25519 curve; a recipient named twice (exactly) is refused, never merged. Its asset is already one of SOL, USDC, USDT (the schema's enum).
      if (spec.network === 'solana') {
        const recipients = spec.recipients.map(line => {
          if (RECIPIENT_FORMATS.solana!.normalize(line.recipient) === null) throw new Error('BATCH_PAYMENT_SOLANA_RECIPIENT_INVALID');
          return { recipient: line.recipient, amount: line.amount };
        });
        if (new Set(recipients.map(line => line.recipient)).size !== recipients.length) throw new Error('BATCH_PAYMENT_DUPLICATE_RECIPIENT');
        notes.push(`Batch Payment of ${recipients.length} recipients on Solana: it runs only as ONE Solana transaction signed by your own wallet (every payment ` +
          'settles, or none does); a wallet or deployment that cannot do that refuses it instead of splitting it into separate transfers.',
          spec.asset === 'SOL' ? 'Network fees are paid in SOL by your own wallet on top of the total; if your SOL cannot cover every payment and the fees, the whole ' +
            'batch is refused before anything is sent.'
            : `Network fees, and a deposit for each recipient who does not hold ${spec.asset} yet, are paid in SOL by your own wallet on top of the total; if your ` +
            'SOL cannot cover them, the whole batch is refused before anything is sent.');
        return { notes, strategy: { version: 1, action: 'batch_payment', network: 'solana', asset: spec.asset, recipients } };
      }
      // BUILD-BITCOIN-WALLET-005 (P04): native BTC to explicit Bitcoin Mainnet addresses, each in its canonical form (checksum and type verified here).
      if (spec.network === 'bitcoin') {
        const recipients = spec.recipients.map(line => {
          const recipient = parseBitcoinAddress(line.recipient);
          if (!recipient) throw new Error('BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID');
          return { recipient: recipient.address, amount: line.amount };
        });
        if (new Set(recipients.map(line => line.recipient)).size !== recipients.length) throw new Error('BATCH_PAYMENT_DUPLICATE_RECIPIENT');
        notes.push(`Batch Payment of ${recipients.length} recipients in native BTC: ONE Bitcoin transaction with one output per recipient, signed by the owner in their own ` +
          'Bitcoin wallet (every payment is sent, or none is).', 'The network fee is estimated live at Simulate and paid in BTC on top of the total: the owner chooses the fee rate (Economy, Standard, Priority or their own sat/vB) in FloFi, never in a strategy.');
        return { notes, strategy: { version: 1, action: 'batch_payment', network: 'bitcoin', asset: 'BTC', recipients } };
      }
      // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: recipients lower-cased, in the person's order; a recipient named twice is refused (never merged).
      const recipients = spec.recipients.map(line => {
        if (!batchRecipientValid(line.recipient)) throw new Error('BATCH_PAYMENT_RECIPIENT_INVALID');
        return { recipient: lower(line.recipient), amount: line.amount };
      });
      if (new Set(recipients.map(line => line.recipient)).size !== recipients.length) throw new Error('BATCH_PAYMENT_DUPLICATE_RECIPIENT');
      notes.push(`Batch Payment of ${recipients.length} recipients: it runs only as one atomic authorization of your own wallet (every payment settles, or none does); ` +
        'a wallet or deployment that cannot do that refuses it instead of splitting it into separate transfers.',
        'Network fees are paid by your own wallet on top of the total; if your balance cannot cover every payment and the fees, the whole batch is refused before anything is sent.');
      if (/^eth$/i.test(spec.asset)) notes.push('ETH is paid to wallets, smart accounts FloFi has reviewed included, and never to contracts; any other recipient is refused before anything is sent.');
      return { notes, strategy: { version: 1, action: 'batch_payment', network: spec.network, asset: symbol(spec.network, spec.asset), recipients } };
    }
    case 'lending_composition': return { notes, strategy: { version: 1, action: 'lending_composition', network: 'base-sepolia', asset: 'USDC', supplyAmount: spec.supplyAmount,
      borrowAmount: spec.borrowAmount, outputAsset: 'WETH', slippageBps: slippage!, owner: lower(spec.owner) } };
  }
}

type Built = { readonly command: Command; readonly check: () => unknown };
class Refusal extends Error {}
const refuse = (code: string): never => { throw new Refusal(code); };
const base = { source: 'CHAT', baseRevision: 0 } as const;
/**
 * A normalized spec → the existing authoring command, plus the builder the reducer will run (called first so a refusal keeps
 * its specific code, as `parseLocalCommand` does). Unsupported combinations are refused, never mapped to something nearby.
 */
function build(spec: StrategySpec, context: ReviewContext): Built {
  const slippage = 'slippageBps' in spec ? String(spec.slippageBps) : '';
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Canvas card's own command (its protocol and registry market selection), so the chat, the Copilot,
  // MCP, the channels and the Developer API author byte-identical IR (the normalized spec always names its market). Never an Aave command.
  if (isSolanaLendingSpec(spec)) {
    const s = spec as SolanaLendingSpec & { market?: string; mode?: 'EXACT' | 'FULL'; position?: string };
    const market = s.market ?? refuse('SOLANA_LENDING_MARKET_REQUIRED');
    const input: CryptoActionInput = { selection: { action: spec.action, network: 'Solana', from: spec.asset, protocol: SOLANA_LENDING_PROTOCOL_OF[spec.protocol], market },
      amount: spec.amount, slippage: DEFAULT_SLIPPAGE, ...s.mode === 'FULL' ? { amountMode: 'FULL' as const } : {},
      ...s.position !== undefined && s.position !== 'DEFAULT' ? { position: s.position } : {} };
    return { command: { ...base, type: 'ADD_CRYPTO_ACTION', input }, check: () => createCryptoActionNode('node-preview', input) };
  }
  switch (spec.action) {
    case 'bridge': {
      if (isUniversalBridgeSpec(spec)) {
        const source = spec.sourceNetwork as UniversalNetworkKey, destination = spec.destinationNetwork as UniversalNetworkKey;
        const input: UniversalBridgeInput = { source, destination, inputAsset: spec.asset,
          outputAsset: spec.outputAsset ?? defaultUniversalOutput(source, resolveUniversalAsset(source, spec.asset).symbol, destination), amount: spec.amount,
          recipient: spec.recipient ?? '', slippage, routing: UNIVERSAL_ROUTING[spec.routing ?? 'best'] };
        return { command: { ...base, type: 'ADD_UNIVERSAL_BRIDGE', input }, check: () => createUniversalBridgeFromInput('node-preview', input) };
      }
      if (spec.routing === 'best' || spec.routing === 'relay' || spec.routing === 'mayan' || spec.routing === 'layerzero' || spec.outputAsset !== undefined) refuse('ROUTER_PAIR_UNSUPPORTED');
      const input: RouterBridgeInput = { ...routerChains(spec), token: spec.asset, amount: spec.amount, recipient: spec.recipient ?? '', slippage,
        routing: ROUTING[(spec.routing ?? 'auto') as keyof typeof ROUTING] };
      return { command: { ...base, type: 'ADD_ROUTER_BRIDGE', input }, check: () => createRouterNode('node-preview', input) };
    }
    case 'swap': {
      if (spec.inputAsset === spec.outputAsset) refuse('INVALID_ASSET_PAIR');
      // BUILD-RH-002: Robinhood Chain swaps the official catalog (USDG, WETH, Stock Tokens), exactly as the Canvas Stocks card and chat author it.
      // BUILD-BASE-001: so does Base (its validated token list), except the USDC ⇄ WETH reference swap below.
      const catalogName = catalogNetworkName(spec.network);
      if (catalogName && !referencePair(spec)) {
        const input: CryptoActionInput = { selection: { action: 'swap', network: catalogName, from: spec.inputAsset, to: spec.outputAsset }, amount: spec.amount, slippage };
        return { command: { ...base, type: 'ADD_CRYPTO_ACTION', input }, check: () => createCryptoActionNode('node-preview', input) };
      }
      if (spec.network === 'solana' || spec.network === 'solana-devnet') {
        const input = { network: NETWORKS[spec.network].label as 'Solana' | 'Solana Devnet', from: spec.inputAsset as never, to: spec.outputAsset as never, amount: spec.amount, slippage };
        return { command: { ...base, type: 'ADD_SOLANA_SWAP', input }, check: () => createSolanaSwapNode('node-preview', input) };
      }
      const pair = `${spec.inputAsset.toUpperCase()}>${spec.outputAsset.toUpperCase()}`;
      const direction: Direction = pair === 'USDC>WETH' ? 'USDC_TO_WETH' : pair === 'WETH>USDC' ? 'WETH_TO_USDC' : refuse('SWAP_ASSET_PAIR_UNSUPPORTED');
      const type = spec.network === 'base' ? 'ADD_SWAP' : spec.network === 'base-sepolia' ? 'ADD_TESTNET_SWAP' : 'ADD_ETHEREUM_SEPOLIA_SWAP';
      const swapContext = spec.network === 'base' ? context : reviewContextForChain(spec.network === 'base-sepolia' ? 'eip155:84532' : 'eip155:11155111', context);
      return { command: { ...base, type, direction, amount: spec.amount, slippage }, check: () => createSwapNode('node-preview', direction, spec.amount, slippage, swapContext) };
    }
    case 'supply': case 'borrow': case 'repay': {
      const profile = lendingProfileFor(NETWORKS[spec.network].label, spec.asset);
      const input = { network: profile.network, asset: profile.symbol, amount: spec.amount, beneficiary: spec.beneficiary };
      const create = spec.action === 'supply' ? createAuthoredSupply : spec.action === 'borrow' ? createAuthoredBorrow : createAuthoredRepay;
      return { command: { ...base, type: spec.action === 'supply' ? 'ADD_SUPPLY' : spec.action === 'borrow' ? 'ADD_BORROW' : 'ADD_REPAY', input }, check: () => create('node-preview', input) };
    }
    case 'withdraw': {
      const profile = lendingProfileFor(NETWORKS[spec.network].label, spec.asset);
      const input = { network: profile.network, asset: profile.symbol, amount: spec.amount, recipient: 'CONNECTED_OWNER' as const };
      return { command: { ...base, type: 'ADD_WITHDRAW', input }, check: () => createAuthoredWithdraw('node-preview', input) };
    }
    case 'add_liquidity': {
      const amounts = spec.maxAmounts, keys = Object.keys(amounts).sort().join();
      const poolNetwork = catalogNetworkName(spec.network);
      if (poolNetwork) {
        // Any two official catalog assets at a standard fee tier: the full range, or explicit ticks. MCP takes catalog ranges as ticks; the chat
        // (BUILD-P1) converts a price or percentage range into the same outward-aligned ticks before composing, so both reach the same IR.
        if (spec.range.unit === 'price') refuse('LIQUIDITY_RANGE_UNIT_UNSUPPORTED');
        const [tokenA, tokenB] = Object.keys(amounts) as [string, string];
        const input: CryptoActionInput = { selection: { action: 'pool', network: poolNetwork, from: tokenA, to: tokenB }, amount: amounts[tokenA]!,
          secondAmount: amounts[tokenB]!, slippage, fee: spec.feeTier ?? ROBINHOOD_LIQUIDITY_DEFAULT_FEE,
          ...spec.range.unit === 'tick' ? { rangeUnit: 'TICK' as const, lower: spec.range.lower, upper: spec.range.upper } : {} };
        return { command: { ...base, type: 'ADD_CRYPTO_ACTION', input }, check: () => createCryptoActionNode('node-preview', input) };
      }
      if (spec.range.unit === 'full') refuse('LIQUIDITY_RANGE_UNIT_UNSUPPORTED');
      if (spec.feeTier !== undefined) refuse('LIQUIDITY_FEE_TIER_UNSUPPORTED');
      const range = spec.range as Extract<typeof spec.range, { lower: string }>;
      const rangeUnit = range.unit === 'price' ? 'PRICE' as const : 'TICK' as const, { lower, upper } = range;
      if (spec.network === 'solana-devnet' || spec.network === 'solana') {
        const devnet = spec.network === 'solana-devnet', quote = devnet ? 'devUSDC' : 'USDC';
        if (keys !== ['SOL', quote].sort().join()) refuse('LIQUIDITY_ASSET_PAIR_UNSUPPORTED');
        const input = { network: devnet ? 'Solana Devnet' as const : 'Solana' as const, maxSol: amounts.SOL!, maxDevUsdc: amounts[quote]!, rangeUnit, lower, upper, slippage, ...spec.protocol === 'meteora-dlmm' ? { provider: 'Meteora DLMM' as const } : {} };
        return { command: { ...base, type: 'ADD_SOLANA_LIQUIDITY', input }, check: () => createSolanaLiquidityNode('node-preview', input) };
      }
      if (keys !== 'USDC,WETH') refuse('LIQUIDITY_ASSET_PAIR_UNSUPPORTED');
      const input = { network: NETWORKS[spec.network].label as UniswapLiquidityNetwork, maxUsdc: amounts.USDC!, maxWeth: amounts.WETH!, rangeUnit, lower, upper, slippage };
      return { command: { ...base, type: 'ADD_UNISWAP_LIQUIDITY', input }, check: () => createUniswapLiquidityNode('node-preview', input) };
    }
    case 'lending_composition': {
      const input = { supply: spec.supplyAmount, borrow: spec.borrowAmount, slippage, owner: spec.owner };
      return { command: { ...base, type: 'AUTHOR_LENDING', input }, check: () => createAuthoredLending('lending-preview', 1, input) };
    }
    case 'batch_payment': {
      const network = spec.network === 'solana' ? BATCH_PAYMENT_SOLANA_NETWORK : spec.network === 'bitcoin' ? BATCH_PAYMENT_BITCOIN_NETWORK : catalogNetworkName(spec.network) ?? refuse('BATCH_PAYMENT_NETWORK_UNSUPPORTED');
      const input: BatchPaymentInput = { network: network as BatchPaymentInput['network'], asset: spec.asset,
        payments: spec.recipients.map(line => ({ recipient: line.recipient, amount: line.amount })) };
      return { command: { ...base, type: 'ADD_BATCH_PAYMENT', input }, check: () => createAuthoredBatchPayment('node-preview', input) };
    }
    case 'transfer': {
      // BUILD-BITCOIN-WALLET-003: the shared Send card on Bitcoin Mainnet (native BTC, an explicit Bitcoin address).
      if (spec.network === 'bitcoin') {
        const input: RobinhoodTransferInput = { network: 'Bitcoin', asset: 'BTC', amount: spec.amount, recipient: spec.recipient ?? refuse('BITCOIN_TRANSFER_RECIPIENT_REQUIRED') };
        return { command: { ...base, type: 'ADD_RH_TRANSFER', input }, check: () => createAuthoredTransfer('node-preview', input) };
      }
      const solana = spec.network === 'solana' || spec.network === 'solana-devnet';
      const input: RobinhoodTransferInput = solana ? { network: NETWORKS[spec.network].label as 'Solana' | 'Solana Devnet', asset: spec.asset, amount: spec.amount,
        recipient: spec.recipient ?? refuse('SOLANA_TRANSFER_RECIPIENT_REQUIRED'), ...spec.decimals === undefined ? {} : { decimals: String(spec.decimals) },
        ...spec.tokenProgram === undefined ? {} : { program: spec.tokenProgram } }
        : { network: (spec.network === 'ethereum-sepolia' || spec.network === 'robinhood-testnet' ? NETWORKS[spec.network].label
          : catalogNetworkName(spec.network) ?? refuse('TRANSFER_PROFILE_UNSUPPORTED')) as RobinhoodTransferInput['network'],
          asset: spec.asset, amount: spec.amount, recipient: spec.recipient ?? 'CONNECTED_OWNER' };
      return { command: { ...base, type: 'ADD_RH_TRANSFER', input }, check: () => createAuthoredTransfer('node-preview', input) };
    }
  }
}

export type ComposeFailure = { readonly ok: false; readonly code: string; readonly issues: readonly SchemaIssue[] };
export type Composition = {
  readonly ok: true; readonly strategy: StrategySpec; readonly command: Command; readonly workflow: Workflow; readonly workflowHash: string;
  readonly context: ReviewContext; readonly steps: readonly WorkflowStep[]; readonly explanation: readonly string[]; readonly summary: string;
  readonly notes: readonly string[]; readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS';
};
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const codeOf = (cause: unknown, fallback: string) => cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback;

/**
 * Untrusted structured intent → the canonical IR revision the DApp would author for it, or a closed refusal code. The
 * reducer starts from the DApp's initial editor state (revision 0), so a composition is always revision 1.
 */
export function composeStrategy(input: unknown): Composition | ComposeFailure {
  if (!isStrategySpec(input)) return { ok: false, code: 'STRATEGY_SCHEMA_INVALID', issues: strategySpecIssues(input) };
  let normalized: ReturnType<typeof normalizeStrategy>;
  try { normalized = normalizeStrategy(input); } catch (cause) { return { ok: false, code: codeOf(cause, 'STRATEGY_UNSUPPORTED'), issues: [] }; }
  const { strategy, notes } = normalized, context = dappReviewContext(), initial: EditorState = initialEditor();
  let built: Built;
  try { built = build(strategy, context); built.check(); }
  catch (cause) { return { ok: false, code: cause instanceof Refusal ? cause.message : codeOf(cause, 'STRATEGY_UNSUPPORTED'), issues: [] }; }
  const after = editorReducer(initial, built.command, context);
  if (after.error) return { ok: false, code: CODE.test(after.error) ? after.error : after.error.split(':')[0]!.trim() || 'STRATEGY_UNSUPPORTED', issues: [] };
  const workflow = after.workflow, workflowContext = reviewContextOf(workflow), steps = workflowSteps(workflow, workflowContext);
  const real = steps.some(step => step.testFunds === false);
  return { ok: true, strategy, command: built.command, workflow, workflowHash: semanticWorkflowHash(workflow), context: workflowContext, steps,
    explanation: describeProposal(initial, after, built.command, context), summary: summarize(workflow, workflowContext), notes,
    fundsClass: real ? 'REAL_FUNDS' : 'TEST_FUNDS' };
}

/** Composition bound to a hash the caller saw earlier: a different hash is a stale or altered strategy, never silently replaced. */
export function composeBound(input: unknown, expectedHash: string | undefined): Composition | ComposeFailure {
  const composed = composeStrategy(input);
  if (composed.ok && expectedHash !== undefined && expectedHash !== composed.workflowHash) return { ok: false, code: 'STRATEGY_WORKFLOW_HASH_MISMATCH', issues: [] };
  return composed;
}

/**
 * BUILD-MCP-002: a step-list workflow (`version: 2`, or a v1 strategy as its one step). Each step is the ordinary single-action
 * composition with its own isolated IR and hash. One step: the workflow IS that step (same canonical strategy, same hash — a v1
 * strategy and a one-step workflow are indistinguishable). Several steps: the canonical strategy is the v2 list of normalized steps
 * and the workflow hash covers the ordered step hashes. The exact Base Sepolia supply → borrow → swap shape is FloFi's existing
 * lending composition and is composed as such (one step, one executor).
 */
export type WorkflowComposition = {
  readonly ok: true; readonly strategy: StrategyInput; readonly workflowHash: string; readonly steps: readonly Composition[];
  readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS'; readonly notes: readonly string[];
  /** BUILD-CHAT-E2E-001: typed amount dependencies between steps (empty: every step has its own fixed amount). */
  readonly bindings: readonly WorkflowBinding[];
  /**
   * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: the Batch Payments of the workflow. `steps` are the executable legs (one transfer per recipient);
   * each batch names its own strategy step (`step`), the inclusive leg range it expands to, and its own semantic composition (the batch node and
   * its hash, which the workflow hash binds). Absent or empty: no batch.
   */
  readonly batches?: readonly BatchOperation[];
};
export type BatchOperation = { readonly step: number; readonly from: number; readonly to: number; readonly composition: Composition;
  readonly network: NetworkId; readonly asset: string; readonly recipients: number };
/**
 * The hash of an ordered list of step hashes (several steps only). BUILD-CHAT-E2E-001: bindings, when present, are part of it;
 * without bindings the hash is byte-for-byte the BUILD-MCP-002 one.
 */
export function workflowSequenceHash(stepHashes: readonly string[], bindings: readonly WorkflowBindingInput[] = [],
  batches: readonly (Pick<BatchOperation, 'step' | 'from' | 'to'> & { readonly workflowHash: string })[] = []): string {
  const body = { contract: 'flofi-strategy-workflow', version: 2, steps: stepHashes, ...bindings.length ? { bindings: canonicalBindings(bindings) } : {},
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: present only with a Batch Payment (every other workflow keeps its hash byte for byte): each batch's
    // own semantic hash (its whole ordered manifest) and the legs it is executed as.
    ...batches.length ? { batches: batches.map(b => ({ step: b.step, legs: [b.from, b.to], workflowHash: b.workflowHash })) } : {} };
  return '0x' + createHash('sha256').update(JSON.stringify(body)).digest('hex');
}
const sameAccount = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Supply → borrow → swap of exactly the borrowed USDC to WETH, all on Base Sepolia for one account: the existing lending composition. */
function collapseLending(steps: readonly StrategySpec[]): readonly StrategySpec[] {
  if (steps.length !== 3) return steps;
  const [supply, borrow, swap] = steps;
  if (supply?.action !== 'supply' || borrow?.action !== 'borrow' || swap?.action !== 'swap') return steps;
  if (supply.network !== 'base-sepolia' || borrow.network !== 'base-sepolia' || swap.network !== 'base-sepolia' || supply.asset !== 'USDC' || borrow.asset !== 'USDC' ||
      swap.inputAsset !== 'USDC' || swap.outputAsset !== 'WETH' || swap.amount !== borrow.amount || !sameAccount(supply.beneficiary, borrow.beneficiary)) return steps;
  return [{ version: 1, action: 'lending_composition', network: 'base-sepolia', asset: 'USDC', supplyAmount: supply.amount, borrowAmount: borrow.amount, outputAsset: 'WETH',
    ...swap.slippageBps === undefined ? {} : { slippageBps: swap.slippageBps }, owner: supply.beneficiary }];
}
/** What a bound step spends, in the engine's own words (one note per binding the caller wrote). */
function bindingNote(b: WorkflowBindingInput): string {
  const step = b.step + 1, from = b.amountFrom + 1;
  if (b.consume === 'ALL') return `Step ${step} spends all of what step ${from} actually delivers (after reconciliation), never more than its own amount and never the wallet's other balance.`;
  if (b.consume === 'PERCENT') return `Step ${step} spends ${(b.bps! / 100).toString()}% of what step ${from} actually delivers (after reconciliation), never more than its own amount.`;
  if (b.consume === 'FIXED') return `Step ${step} spends exactly its own amount from what step ${from} actually delivers (after reconciliation); if step ${from} delivers less, ` +
    'the step stops before anything is signed and a new Review is needed.';
  return `Step ${step} spends what step ${from} actually delivers (after reconciliation), up to its own amount.`;
}
export function composeWorkflow(input: unknown): WorkflowComposition | ComposeFailure {
  if (!isStrategyInput(input)) return { ok: false, code: 'STRATEGY_SCHEMA_INVALID', issues: strategyInputIssues(input) };
  const rawBindings = isStrategyWorkflow(input) ? input.bindings ?? [] : [];
  // A bound workflow is a general sequence: its step indexes are what its bindings name, so it is never collapsed.
  const specs = isStrategyWorkflow(input) ? rawBindings.length ? input.steps.map(step => ({ ...step, version: 1 }) as StrategySpec)
    : collapseLending(input.steps.map(step => ({ ...step, version: 1 }) as StrategySpec)) : [input];
  if (specs.length > 1 && specs.some(isBitcoinPayment))
    return { ok: false, code: 'BITCOIN_TRANSFER_ISOLATED_ONLY', issues: [] };
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion is funded by the owner's own Bitcoin wallet, so it can only START a workflow; the
  // steps after it run on its destination network and may spend what it actually delivered there (a binding: never its estimate).
  const laterBitcoin = specs.findIndex((s, index) => index > 0 && isBitcoinOriginBridge(s));
  if (laterBitcoin > 0) return { ok: false, code: 'BITCOIN_ORIGIN_BRIDGE_FIRST_STEP_ONLY', issues: [{ path: `/steps/${laterBitcoin}`, rule: 'BITCOIN_ORIGIN_BRIDGE_FIRST_STEP_ONLY' }] };
  const steps: Composition[] = [], semantic: Composition[] = [], legStart: number[] = [], batches: BatchOperation[] = [];
  const located = (index: number, issues: readonly SchemaIssue[]) => issues.map(issue => ({ path: specs.length > 1 || isStrategyWorkflow(input)
    ? `/steps/${index}${issue.path === '/' ? '' : issue.path}` : issue.path, rule: issue.rule }));
  for (const [index, spec] of specs.entries()) {
    legStart.push(steps.length);
    const composed = composeStrategy(spec);
    if (!composed.ok) return { ...composed, issues: located(index, composed.issues) };
    semantic.push(composed);
    // BUILD-BITCOIN-WALLET-005 (P04): a Bitcoin batch is ONE transaction of the native BTC flow, so it is one step with no legs.
    if (composed.strategy.action !== 'batch_payment' || composed.strategy.network === 'bitcoin') { steps.push(composed); continue; }
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment executes as its ordered legs, each exactly the transfer of that recipient and amount
    // (the network's own verified transfer declaration); the batch's own composition stays its semantic identity.
    const batch = composed.strategy, from = steps.length;
    for (const [leg, line] of batch.recipients.entries()) {
      const transfer = composeStrategy({ version: 1, action: 'transfer', network: batch.network, asset: batch.asset, amount: line.amount, recipient: line.recipient });
      if (!transfer.ok) return { ...transfer, issues: located(index, transfer.issues.length ? transfer.issues : [{ path: `/recipients/${leg}`, rule: transfer.code }]) };
      steps.push(transfer);
    }
    batches.push({ step: index, from, to: steps.length - 1, composition: composed, network: batch.network, asset: batch.asset, recipients: batch.recipients.length });
  }
  // Every payment of a Batch Payment is one step of the workflow run's budget (its durable schema holds at most MAX_WORKFLOW_STEPS steps).
  if (steps.length > MAX_WORKFLOW_STEPS) return { ok: false, code: 'BATCH_PAYMENT_EXCEEDS_WORKFLOW_STEP_BUDGET',
    issues: [{ path: batches.length && specs.length === 1 && !isStrategyWorkflow(input) ? '/recipients' : '/steps', rule: 'maxItems' }] };
  const fundsClass = steps.some(c => c.fundsClass === 'REAL_FUNDS') ? 'REAL_FUNDS' : 'TEST_FUNDS';
  if (steps.length === 1) return { ok: true, strategy: steps[0]!.strategy, workflowHash: steps[0]!.workflowHash, steps, fundsClass, notes: steps[0]!.notes, bindings: [] };
  // A binding names strategy steps: a Batch Payment consumer binds each of its legs (each spends exactly its own amount, never less); a batch
  // delivers nothing to the owner, so it is never a producer.
  const batchAt = (index: number) => batches.find(b => b.step === index) ?? null;
  const legBindings: (WorkflowBindingInput & { readonly exact?: true })[] = [], rawIndexOf: number[] = [];
  for (const [i, b] of rawBindings.entries()) {
    if (batchAt(b.amountFrom)) return { ok: false, code: 'WORKFLOW_BINDING_PRODUCER_UNSUPPORTED', issues: [{ path: `/bindings/${i}/amountFrom`, rule: 'WORKFLOW_BINDING_PRODUCER_UNSUPPORTED' }] };
    const consumer = batchAt(b.step), producer = legStart[b.amountFrom], target = legStart[b.step];
    if (producer === undefined || target === undefined) return { ok: false, code: 'WORKFLOW_BINDING_INVALID', issues: [{ path: `/bindings/${i}`, rule: 'WORKFLOW_BINDING_INVALID' }] };
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: a Batch Payment always pays each recipient exactly (its own rule); it takes no consumption mode.
    if (consumer && (b.consume !== undefined || b.bps !== undefined)) return { ok: false, code: 'WORKFLOW_BINDING_CONSUMPTION_INVALID',
      issues: [{ path: `/bindings/${i}/consume`, rule: 'WORKFLOW_BINDING_CONSUMPTION_INVALID' }] };
    if (consumer) for (let leg = consumer.from; leg <= consumer.to; leg++) { legBindings.push({ step: leg, amountFrom: producer, exact: true }); rawIndexOf.push(i); }
    else { legBindings.push({ step: target, amountFrom: producer, ...b.consume !== undefined ? { consume: b.consume } : {}, ...b.bps !== undefined ? { bps: b.bps } : {} }); rawIndexOf.push(i); }
  }
  const checked = validateBindings(steps, legBindings);
  // A refusal names the binding the caller wrote (`/bindings/<its index>`), never an index of the expanded legs.
  if (!checked.ok) return { ok: false, code: checked.code, issues: checked.issues.map(issue => ({ ...issue,
    path: issue.path.replace(/^\/bindings\/(\d+)/, (_, leg: string) => `/bindings/${rawIndexOf[Number(leg)] ?? leg}`) })) };
  const exactLegs = new Set(legBindings.filter(b => b.exact).map(b => b.step));
  const bindings = checked.bindings.map(b => exactLegs.has(b.step) ? { ...b, exact: true as const } : b);
  const notes = [...semantic.flatMap((c, i) => c.notes.map(note => `Step ${i + 1}: ${note}`)),
    ...rawBindings.map(b => batchAt(b.step)
      ? `Step ${b.step + 1} pays each recipient exactly their amount from what step ${b.amountFrom + 1} actually delivers (after reconciliation); if that is not enough, nothing is paid and a new Review is needed.`
      : bindingNote(b))];
  if (!batches.length) return { ok: true, strategy: { version: 2, steps: steps.map(c => c.strategy), ...bindings.length ? { bindings: canonicalBindings(bindings) } : {} },
    workflowHash: workflowSequenceHash(steps.map(c => c.workflowHash), bindings), steps, fundsClass, bindings, notes };
  return { ok: true, strategy: { version: 2, steps: semantic.map(c => c.strategy), ...rawBindings.length ? { bindings: canonicalBindings(rawBindings) } : {} },
    workflowHash: workflowSequenceHash(steps.map(c => c.workflowHash), bindings, batches.map(b => ({ step: b.step, from: b.from, to: b.to, workflowHash: b.composition.workflowHash }))),
    steps, fundsClass, bindings, batches, notes };
}
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: the workflow's operations, one per strategy step: a Batch Payment's own semantic composition in place of
 * its legs, every other step as composed. What a person authored (and every surface's parity guard compares); `steps` stays what executes.
 */
export function operationSteps(w: Pick<WorkflowComposition, 'steps' | 'batches'>): readonly Composition[] {
  const out: Composition[] = [];
  for (let leg = 0; leg < w.steps.length; leg++) {
    const batch = (w.batches ?? []).find(b => b.from === leg);
    if (batch) { out.push(batch.composition); leg = batch.to; continue; }
    out.push(w.steps[leg]!);
  }
  return out;
}
export function composeWorkflowBound(input: unknown, expectedHash: string | undefined): WorkflowComposition | ComposeFailure {
  const composed = composeWorkflow(input);
  if (composed.ok && expectedHash !== undefined && expectedHash !== composed.workflowHash) return { ok: false, code: 'STRATEGY_WORKFLOW_HASH_MISMATCH', issues: [] };
  return composed;
}

export type FindingLevel = 'BLOCK' | 'WARNING' | 'INFORMATION';
export type StrategyFinding = { readonly level: FindingLevel; readonly code: string; readonly source: 'LINTER' | 'CAPABILITY' | 'STRATEGY';
  readonly nodeId: string | null; readonly message: string };
export type StrategyReview = {
  readonly environment: ExecutionEnvironment; readonly findings: readonly StrategyFinding[];
  readonly capability: { readonly executionImplementedForOwnerWallet: boolean; readonly evidenceCeiling: EvidenceMaturity | null;
    readonly blockers: readonly (CapabilityBlocker & { readonly message: string })[] };
};
// Blockers that only the owner's own steps in the FloFi app clear (connect, simulate, review, authorize): information, not defects.
const OWNER_STEPS = new Set(['WALLET_NOT_CONNECTED', 'WRONG_WALLET_CHAIN', 'ARTIFACTS_MISSING', 'ARTIFACTS_STALE', 'SIMULATION_REQUIRED', 'AUTHORIZATION_REQUIRED']);

/**
 * The deterministic Strategy Review Engine (§9.1) over a composition: the linter, the capability registry for the network's
 * public environment, and strategy-level warnings. It never approves anything; the owner's Review in the FloFi app does.
 */
export function reviewComposition(composed: Composition): StrategyReview {
  const environment = destinationNetworkFacts(strategyNetwork(composed.strategy)).environment, findings: StrategyFinding[] = [];
  for (const f of lintWorkflow(composed.workflow, composed.context).findings)
    findings.push({ level: f.severity === 'BLOCK' ? 'BLOCK' : 'WARNING', code: f.code, source: 'LINTER', nodeId: f.nodeId, message: f.message });
  const capability = resolveWorkflowCapability(composed.workflow, { environment, runtime: {} });
  const required = new Set(capability.nodes.filter(n => !n.actionType.startsWith('mock-')).map(n => n.nodeId));
  const blockers = capability.blockers.map(b => ({ ...b, message: capabilityBlockMessage(b, capability.nodes.find(n => n.nodeId === b.nodeId)) }));
  for (const b of blockers) {
    if (!required.has(b.nodeId)) continue;
    findings.push({ level: OWNER_STEPS.has(b.code) ? 'INFORMATION' : 'BLOCK', code: b.code, source: 'CAPABILITY', nodeId: b.nodeId, message: b.message });
  }
  const s = composed.strategy;
  if (composed.fundsClass === 'REAL_FUNDS') findings.push({ level: 'WARNING', code: 'REAL_FUNDS', source: 'STRATEGY', nodeId: null,
    message: 'This strategy uses a mainnet: real funds. Nothing executes without the owner\'s Review and wallet signature in the FloFi app.' });
  if ((s.action === 'bridge' || s.action === 'transfer') && s.recipient) findings.push({ level: 'WARNING', code: 'EXPLICIT_RECIPIENT', source: 'STRATEGY', nodeId: null,
    message: `Funds are delivered to ${s.recipient}, not necessarily the signing wallet. Confirm this address belongs to the intended recipient.` });
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: every recipient of a Batch Payment is named, exactly like one transfer's.
  if (s.action === 'batch_payment') for (const line of s.recipients) findings.push({ level: 'WARNING', code: 'EXPLICIT_RECIPIENT', source: 'STRATEGY', nodeId: null,
    message: `${line.amount} ${s.asset} is delivered to ${line.recipient}, not necessarily the signing wallet. Confirm this address belongs to the intended recipient.` });
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend strategy has no beneficiary (the signing wallet owns the position).
  if ((s.action === 'supply' || s.action === 'borrow' || s.action === 'repay') && s.network !== 'solana' && s.beneficiary) {
    // BUILD AAVE-V3-EXPANSION-001: Borrow and Repay always act for the signer, and every expansion reserve (and the Ethereum/Arbitrum USDC
    // profiles) credits only the signer: say so instead of "the signer may differ", so an approval is not claimed by another wallet in vain.
    let ownerOnly = s.action !== 'supply';
    try { ownerOnly ||= 'ownerBeneficiary' in lendingProfileFor(NETWORKS[s.network].label, s.asset); } catch { /* the composition itself refuses an unknown reserve */ }
    findings.push(ownerOnly ? { level: 'WARNING', code: 'BENEFICIARY_MUST_BE_SIGNER', source: 'STRATEGY', nodeId: null,
      message: `This Aave action credits only the wallet that signs: ${s.beneficiary} must be the wallet that signs in the FloFi app, or Simulate refuses it.` }
      : { level: 'WARNING', code: 'EXPLICIT_BENEFICIARY', source: 'STRATEGY', nodeId: null,
        message: `The Aave position of ${s.beneficiary} is affected (onBehalfOf). Confirm it is the intended account; the signer may differ.` });
  }
  if (s.action === 'lending_composition') findings.push({ level: 'WARNING', code: 'DEBT_REMAINS', source: 'STRATEGY', nodeId: null,
    message: 'Debt remains after the swap. If the swap fails, the borrowed USDC and the debt remain; there is no automatic repayment.' });
  findings.push({ level: 'INFORMATION', code: 'OWNER_APPROVAL_REQUIRED', source: 'STRATEGY', nodeId: null,
    message: 'This review authorizes nothing. Execution needs a fresh simulation, the owner\'s Review and the owner\'s wallet signature in the FloFi app.' });
  return { environment, findings, capability: { executionImplementedForOwnerWallet: capability.executionSupported, evidenceCeiling: capability.evidenceCeiling, blockers } };
}

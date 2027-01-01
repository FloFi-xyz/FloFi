// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001: chat, Canvas, MCP and channels author the same canonical universal bridge node (`flofi.router.universal`).
 *
 * The owner chooses the source network, source asset, destination network, destination asset, amount, recipient and slippage, and either
 * lets FloFi pick the route transparently (`BEST`: the executable route with the highest guaranteed minimum) or pins a provider. Assets
 * resolve through FloFi's own catalogs (pinned and server-validated official catalogs on EVM networks, the verified Solana token list), or
 * as an explicit contract/mint written `<address>@<decimals>` (decimals and code are verified on chain at Simulate). Nothing is guessed:
 * an unknown or ambiguous asset is refused; a destination asset FloFi chooses by default is stated in the composition notes and shown at
 * Review before anything is authorized.
 */
import { ownDeclaration } from './node-declaration';
import { layerZeroOftRefusal, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { AVALANCHE_REGISTERED, bitcoinOriginOutput, createUniversalBridgeNode, universalDestinationAccepts, isSolanaPublicKey, parseBitcoinAddress, isUniversalBridgeNode, readUniversalBridgeNode, UNIVERSAL_NETWORKS, universalNetworkOfChain, type UniversalAssetRef,
  isUniversalAccountSource, type UniversalBridgeFields, type UniversalNetworkKey, type UniversalRouteSelection, type UniversalRoutingProvider, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { authoringAssetSymbol, featuredNetworkSymbols, resolveNetworkAsset } from './asset-catalogs';
import { solanaDisplayAsset, resolveSolanaCatalogAsset } from './solana-asset-catalog';
import { routerTokensOf } from './router-authoring';
import { networkIdentity } from './network-registry';
import { formatTokenAmount, parseTokenAmount } from './jupiter-authoring';
import { DEFAULT_SLIPPAGE } from './slippage-policy';

export type UniversalBridgeRouting = 'BEST' | 'RELAY' | 'LIFI' | 'MAYAN' | 'ACROSS' | 'LAYERZERO';
/** Every value is a string so the Canvas form, chat and the editor command validate the same closed shape. */
export type UniversalBridgeInput = { source: UniversalNetworkKey; destination: UniversalNetworkKey; inputAsset: string; outputAsset: string; amount: string;
  /** '' = the connected wallet (same ecosystem) or the connected destination wallet (across ecosystems), bound at Review. */ recipient: string;
  slippage: string; routing: UniversalBridgeRouting };
export const UNIVERSAL_BRIDGE_ROUTING: Readonly<Record<UniversalBridgeRouting, { providers: readonly UniversalRoutingProvider[]; selection: UniversalRouteSelection }>> = Object.freeze({
  BEST: { providers: ['relay', 'lifi', 'mayan', 'across'], selection: 'BEST_MINIMUM_OUTPUT' }, RELAY: { providers: ['relay'], selection: 'PREFERENCE_ORDER' },
  LIFI: { providers: ['lifi'], selection: 'PREFERENCE_ORDER' }, MAYAN: { providers: ['mayan'], selection: 'PREFERENCE_ORDER' }, ACROSS: { providers: ['across'], selection: 'PREFERENCE_ORDER' },
  LAYERZERO: { providers: ['layerzero'], selection: 'PREFERENCE_ORDER' } });
export const UNIVERSAL_BRIDGE_ROUTING_LABEL: Readonly<Record<UniversalBridgeRouting, string>> = Object.freeze({
  BEST: 'Automatic: the executable route with the highest guaranteed minimum', RELAY: 'Relay only', LIFI: 'LI.FI only (quotes; execution not available yet)',
  MAYAN: 'Mayan only (direct USDC bridges; other routes are quotes)', ACROSS: 'Across only (certified Router pairs)',
  LAYERZERO: 'LayerZero OFT only (canonical BRS between Base, Ethereum and Solana)' });
/**
 * BUILD-NORA-002: whether a pair is a registered LayerZero OFT route (canonical BRS on both sides, a verified deployment pair), executable or not.
 * Only such pairs ask LayerZero: every other bridge keeps exactly its earlier providers (and its workflow hash).
 */
export function layerZeroRegisteredPair(source: string, inputAsset: UniversalAssetRef, destination: string, outputAsset: UniversalAssetRef): boolean {
  if (inputAsset.kind !== 'TOKEN' || outputAsset.kind !== 'TOKEN') return false;
  const refusal = layerZeroOftRefusal(source, inputAsset.address, destination, outputAsset.address);
  return refusal !== 'LAYERZERO_ROUTE_NOT_REGISTERED' && refusal !== 'LAYERZERO_ASSET_NOT_REGISTERED';
}
/** The shared 1% authoring default. */
export const UNIVERSAL_BRIDGE_DEFAULT_SLIPPAGE = DEFAULT_SLIPPAGE;
export const UNIVERSAL_BRIDGE_NETWORKS: readonly { readonly key: UniversalNetworkKey; readonly label: string }[] = Object.freeze(
  (Object.keys(UNIVERSAL_NETWORKS) as UniversalNetworkKey[]).map(key => Object.freeze({ key, label: UNIVERSAL_NETWORKS[key].name })));
const fail = (code: string): never => { throw new Error(code); };
const STABLE_USD = ['USDC', 'USDG'];

export type ResolvedUniversalAsset = { readonly asset: UniversalAssetRef; readonly symbol: string };
/** BUILD-FLOFI-PRODUCT-UX-001: the starting source asset when a network is chosen (catalog stablecoin, never a hard-coded three-token list). */
export function defaultUniversalInputAsset(key: UniversalNetworkKey): string {
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: Bitcoin's one asset is native BTC.
  return key === 'bitcoin' ? 'BTC' : key === 'robinhood' ? 'USDG' : 'USDC';
}
/** Whether `reference` resolves on this network (symbol, native coin, or `address@decimals`). */
export function universalAssetResolves(key: UniversalNetworkKey, reference: string): boolean {
  try { resolveUniversalAsset(key, reference); return true; } catch { return false; }
}
/**
 * BUILD-FLOFI-PRODUCT-UX-001: shortcut chips only — never the catalog ceiling. EVM networks use the official catalog's featured symbols
 * (plus the native coin); Solana uses the verified mainnet token set FloFi already resolves for bridges.
 */
export function universalFeaturedAssets(key: UniversalNetworkKey): readonly string[] {
  const network = UNIVERSAL_NETWORKS[key];
  if (network.ecosystem === 'BITCOIN') return Object.freeze(['BTC']);
  if (!universalDestinationAccepts(key, null)) return Object.freeze([defaultUniversalInputAsset(key)]);
  if (network.ecosystem === 'SOLANA') return Object.freeze(['SOL', 'USDC', 'USDT']);
  return Object.freeze([...new Set([network.native.symbol, defaultUniversalInputAsset(key), ...featuredNetworkSymbols(network.chain)])]);
}
/** An asset of a network by symbol (catalogs, case-insensitive), its native coin, or `<address>@<decimals>`. Unknown references are refused. */
export function resolveUniversalAsset(key: UniversalNetworkKey, reference: string): ResolvedUniversalAsset {
  const network = UNIVERSAL_NETWORKS[key];
  if (typeof reference !== 'string' || !reference.trim()) return fail('UNIVERSAL_ASSET_REQUIRED');
  // BTC-NATIVE-001: Bitcoin has exactly one asset, native BTC (never WBTC, cbBTC, tBTC or any token standing in for it).
  if (network.ecosystem === 'BITCOIN') return ['BTC', 'BITCOIN', 'XBT'].includes(reference.trim().toUpperCase())
    ? { asset: { kind: 'NATIVE', decimals: network.native.decimals }, symbol: 'BTC' } : fail('UNIVERSAL_ASSET_UNKNOWN');
  const text = reference.trim(), explicit = /^([^@\s]+)@([0-9]{1,2})$/.exec(text);
  if (explicit) {
    const address = explicit[1]!, decimals = Number(explicit[2]);
    if (network.ecosystem === 'EVM' ? !/^0x[0-9a-fA-F]{40}$/.test(address) : !isSolanaPublicKey(address)) return fail('UNIVERSAL_ASSET_ADDRESS_INVALID');
    const known = network.ecosystem === 'EVM' ? resolveNetworkAsset(network.chain, { address: address.toLowerCase() })
      : Object.values(SOLANA_MAINNET_TOKENS).find(t => t.mint === address) ?? solanaDisplayAsset(address) ?? null;
    if (known && known.decimals !== decimals) return fail('UNIVERSAL_ASSET_DECIMALS_MISMATCH');
    return { asset: { kind: 'TOKEN', address: network.ecosystem === 'EVM' ? address.toLowerCase() : address, decimals }, symbol: known?.symbol ?? 'TOKEN' };
  }
  const symbol = text.toUpperCase();
  // BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: "Solana" written as a token (ChatGPT/Claude MCP clients pass the user's words) is the native coin SOL,
  // never a verified SPL token that happens to carry that display name.
  if (symbol === network.native.symbol || network.ecosystem === 'SOLANA' && symbol === 'SOLANA')
    return { asset: { kind: 'NATIVE', decimals: network.native.decimals }, symbol: network.native.symbol };
  if (network.ecosystem === 'SOLANA') {
    const token = Object.values(SOLANA_MAINNET_TOKENS).find(t => t.symbol === symbol && !t.native) ?? resolveSolanaCatalogAsset(text);
    return token ? { asset: { kind: 'TOKEN', address: token.mint, decimals: token.decimals }, symbol: token.symbol } : fail('UNIVERSAL_ASSET_UNKNOWN');
  }
  const asset = resolveNetworkAsset(network.chain, { symbol: text });
  if (!asset) return fail('UNIVERSAL_ASSET_UNKNOWN');
  return asset.address === null ? { asset: { kind: 'NATIVE', decimals: asset.decimals }, symbol: asset.symbol }
    : { asset: { kind: 'TOKEN', address: asset.address, decimals: asset.decimals }, symbol: asset.symbol };
}
/**
 * The canonical text of an asset the owner wrote, shared by the strategy engine, the chat grammar and the channels so each surface authors
 * the same command: a catalog network's token or company name resolves to its symbol first (the same refusals as every other action), then
 * the asset's symbol, or the explicit `<address>@<decimals>` of a contract/mint (EVM lower-cased).
 */
export function universalAssetReference(key: UniversalNetworkKey, written: string): string {
  const identity = networkIdentity(UNIVERSAL_NETWORKS[key].chain), explicit = /@[0-9]{1,2}$/.test(written.trim());
  const resolved = resolveUniversalAsset(key, identity?.catalog && !explicit ? authoringAssetSymbol(identity.chain, written) : written);
  return (explicit || key === 'solana' && !Object.values(SOLANA_MAINNET_TOKENS).some(t => t.symbol === resolved.symbol)) && resolved.asset.kind === 'TOKEN' ? `${resolved.asset.address}@${resolved.asset.decimals}` : resolved.symbol;
}
/**
 * The destination asset FloFi proposes when the owner names none (always stated in the notes and shown at Review): the same asset when the
 * destination has it; the dollar stablecoin of the destination for USDC/USDG (Robinhood Chain's is USDG); the destination's native coin for
 * a native coin (SOL ⇄ ETH). Anything else requires the owner to name the destination asset.
 */
export function defaultUniversalOutput(source: UniversalNetworkKey, inputSymbol: string, destination: UniversalNetworkKey): string {
  const symbol = inputSymbol.toUpperCase(), dst = UNIVERSAL_NETWORKS[destination];
  if (dst.ecosystem === 'BITCOIN') return 'BTC';
  if (STABLE_USD.includes(symbol)) return destination === 'robinhood' ? 'USDG' : 'USDC';
  // BUILD-FLOFI-AVALANCHE-001: USDC is all a bridge delivers there, so another asset is named by the owner, never swapped for it in silence.
  if (!universalDestinationAccepts(destination, null)) return fail('UNIVERSAL_OUTPUT_ASSET_REQUIRED');
  if (symbol === UNIVERSAL_NETWORKS[source].native.symbol) return dst.native.symbol;
  // 'TOKEN' is the placeholder of an explicit reference FloFi does not know: never a symbol to look up on the destination network.
  if (symbol === 'TOKEN') return fail('UNIVERSAL_OUTPUT_ASSET_REQUIRED');
  try { resolveUniversalAsset(destination, symbol); return symbol; } catch { return fail('UNIVERSAL_OUTPUT_ASSET_REQUIRED'); }
}
/**
 * BUILD-NORA-002: the routing choices a bridge form offers for an input: every choice as before, plus LayerZero only for a registered BRS pair (it
 * is refused for any other asset, so it is never offered there). The current choice always stays listed.
 */
export function universalRoutingOptions(input: Pick<UniversalBridgeInput, 'source' | 'destination' | 'inputAsset' | 'outputAsset' | 'routing'>): readonly UniversalBridgeRouting[] {
  let layerZero = false;
  try {
    const source = UNIVERSAL_NETWORKS[input.source], destination = UNIVERSAL_NETWORKS[input.destination];
    const a = resolveUniversalAsset(input.source, input.inputAsset).asset, b = resolveUniversalAsset(input.destination, input.outputAsset).asset;
    layerZero = !!source && !!destination && a.kind === 'TOKEN' && b.kind === 'TOKEN' && layerZeroOftRefusal(source.chain, a.address, destination.chain, b.address) === null;
  } catch { layerZero = false; }
  return (Object.keys(UNIVERSAL_BRIDGE_ROUTING) as UniversalBridgeRouting[]).filter(k => k !== 'LAYERZERO' || layerZero || input.routing === 'LAYERZERO');
}
/** The canonical fields of a universal bridge input (amount parsed with the input asset's decimals). */
export function universalBridgeFields(input: UniversalBridgeInput): UniversalBridgeFields {
  const source = UNIVERSAL_NETWORKS[input.source] ?? fail('UNIVERSAL_SOURCE_NETWORK_UNSUPPORTED'), destination = UNIVERSAL_NETWORKS[input.destination] ?? fail('UNIVERSAL_DESTINATION_NETWORK_UNSUPPORTED');
  if (source.key === destination.key) fail('UNIVERSAL_SAME_NETWORK');
  const inAsset = resolveUniversalAsset(input.source, input.inputAsset), outAsset = resolveUniversalAsset(input.destination, input.outputAsset);
  let amount: string;
  try { amount = parseTokenAmount(input.amount, inAsset.asset.decimals); } catch { return fail('UNIVERSAL_AMOUNT_INVALID'); }
  if (!/^[1-9][0-9]*$/.test(input.slippage)) fail('UNIVERSAL_SLIPPAGE_OUT_OF_RANGE');
  let routing = UNIVERSAL_BRIDGE_ROUTING[input.routing] ?? fail('UNIVERSAL_ROUTING_INVALID');
  // BTC-NATIVE-001: only Relay delivers native BTC that FloFi verifies (LI.FI, Mayan and Across never execute a Bitcoin delivery).
  if (destination.ecosystem === 'BITCOIN' && !['BEST', 'RELAY'].includes(input.routing)) fail('UNIVERSAL_BITCOIN_ROUTING_UNSUPPORTED');
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): a Bitcoin source is a Bitcoin-origin bridge: Relay only (the best route is Relay's), and only a
  // destination asset of the verified matrix (`BITCOIN_ORIGIN_RELAY_OUTPUTS`); anything else is refused, never guessed.
  if (source.ecosystem === 'BITCOIN') {
    if (!['BEST', 'RELAY'].includes(input.routing)) fail('UNIVERSAL_BITCOIN_SOURCE_PROVIDER_UNSUPPORTED');
    const verified = destination.ecosystem === 'BITCOIN' ? null : bitcoinOriginOutput(destination.key, outAsset.asset);
    if (!verified || verified.decimals !== outAsset.asset.decimals) fail('BITCOIN_BRIDGE_ROUTE_UNSUPPORTED');
    routing = UNIVERSAL_BRIDGE_ROUTING.RELAY;
  }
  // BUILD-NORA-002: the automatic choice also asks LayerZero for a registered BRS pair (the best guaranteed minimum still decides; LayerZero is never
  // forced over another executable route). LayerZero alone is refused for any other pair rather than authored as a route that cannot run.
  const layerZero = layerZeroRegisteredPair(source.chain, inAsset.asset, destination.chain, outAsset.asset);
  if (input.routing === 'LAYERZERO') {
    if (!layerZero) fail('LAYERZERO_ASSET_NOT_REGISTERED');
    // Pinned alone, only a pair FloFi executes (a Solana-source pair is stated by the automatic route, never authored as its only provider).
    const refusal = inAsset.asset.kind === 'TOKEN' && outAsset.asset.kind === 'TOKEN'
      ? layerZeroOftRefusal(source.chain, inAsset.asset.address, destination.chain, outAsset.asset.address) : 'LAYERZERO_ASSET_NOT_REGISTERED';
    if (refusal) fail(refusal);
  }
  if (input.routing === 'BEST' && layerZero) routing = { ...routing, providers: [...routing.providers, 'layerzero'] };
  const cross = source.ecosystem !== destination.ecosystem, recipient = input.recipient.trim();
  return { sourceChain: source.chain, destinationChain: destination.chain, inputAsset: inAsset.asset, outputAsset: outAsset.asset, amount,
    recipient: recipient === '' ? cross ? 'CONNECTED_DESTINATION_WALLET' : 'CONNECTED_OWNER' : recipient, slippageBps: Number(input.slippage),
    providers: [...routing.providers], selection: routing.selection };
}
export function createUniversalBridgeFromInput(nodeId: string, input: UniversalBridgeInput) { return createUniversalBridgeNode(nodeId, universalBridgeFields(input)); }

export type UniversalBridgeDetails = { readonly source: UniversalNetworkKey; readonly destination: UniversalNetworkKey; readonly sourceLabel: string; readonly destinationLabel: string;
  readonly inputSymbol: string; readonly outputSymbol: string; readonly inputDecimals: number; readonly outputDecimals: number; readonly amount: string;
  readonly amountUnits: string; readonly recipient: string; readonly slippage: string; readonly routing: UniversalBridgeRouting; readonly fields: UniversalBridgeFields };
/**
 * BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-06): a truthful, abbreviated identifier for an asset the loaded catalogs cannot name — never a
 * guessed or substituted symbol. The full contract reference stays available in the technical details and in the node itself.
 */
export const abbreviatedAssetReference = (address: string, decimals: number): string =>
  address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}@${decimals}` : `${address}@${decimals}`;
const symbolOf = (key: UniversalNetworkKey, asset: UniversalAssetRef) => {
  const network = UNIVERSAL_NETWORKS[key];
  if (asset.kind === 'NATIVE') return network.native.symbol;
  if (network.ecosystem === 'SOLANA') return Object.values(SOLANA_MAINNET_TOKENS).find(t => t.mint === asset.address)?.symbol ?? solanaDisplayAsset(asset.address)?.symbol ?? abbreviatedAssetReference(asset.address, asset.decimals);
  return resolveNetworkAsset(network.chain, { address: asset.address })?.symbol ?? abbreviatedAssetReference(asset.address, asset.decimals);
};
const routingOf = (fields: UniversalBridgeFields): UniversalBridgeRouting =>
  (Object.keys(UNIVERSAL_BRIDGE_ROUTING) as UniversalBridgeRouting[]).find(k => UNIVERSAL_BRIDGE_ROUTING[k].selection === fields.selection &&
    UNIVERSAL_BRIDGE_ROUTING[k].providers.join() === (k === 'BEST' ? fields.providers.filter(p => p !== 'layerzero') : fields.providers).join()) ?? 'BEST';
/** Readable details of a universal bridge node (labels, symbols, the decimal amount), or null for any other node. */
export function universalBridgeDetails(node: SemanticWorkflow['nodes'][number] | { readonly actionType: string }): UniversalBridgeDetails | null {
  node = ownDeclaration(node);
  if (!('adapterConstraints' in node) || !isUniversalBridgeNode(node)) return null;
  let fields: UniversalBridgeFields;
  try { fields = readUniversalBridgeNode({ ...node, dependencies: [] } as unknown as SemanticWorkflow['nodes'][number]); } catch { return null; }
  const source = universalNetworkOfChain(fields.sourceChain)!.key, destination = universalNetworkOfChain(fields.destinationChain)!.key;
  return { source, destination, sourceLabel: UNIVERSAL_NETWORKS[source].name, destinationLabel: UNIVERSAL_NETWORKS[destination].name,
    inputSymbol: symbolOf(source, fields.inputAsset), outputSymbol: symbolOf(destination, fields.outputAsset), inputDecimals: fields.inputAsset.decimals,
    outputDecimals: fields.outputAsset.decimals, amount: formatTokenAmount(fields.amount, fields.inputAsset.decimals), amountUnits: fields.amount,
    recipient: fields.recipient === 'CONNECTED_OWNER' || fields.recipient === 'CONNECTED_DESTINATION_WALLET' ? '' : fields.recipient, slippage: String(fields.slippageBps),
    routing: routingOf(fields), fields };
}
export const universalInputOf = (d: UniversalBridgeDetails): UniversalBridgeInput => ({ source: d.source, destination: d.destination, inputAsset: d.fields.inputAsset.kind === 'NATIVE' ? d.inputSymbol : `${d.fields.inputAsset.address}@${d.inputDecimals}`,
  outputAsset: d.fields.outputAsset.kind === 'NATIVE' ? d.outputSymbol : `${d.fields.outputAsset.address}@${d.outputDecimals}`, amount: d.amount, recipient: d.recipient, slippage: d.slippage, routing: d.routing });
/** Select by identity in a composition. Without an ID, only an unambiguous bridge is selected. Never changes the workflow. */
export function universalBridgeOfWorkflow(workflow: SemanticWorkflow, nodeId?: string): UniversalBridgeDetails | null {
  if (nodeId !== undefined) {
    const node = workflow.nodes.find(n => n.nodeId === nodeId);
    return node ? universalBridgeDetails(node) : null;
  }
  const bridges = workflow.nodes.map(universalBridgeDetails).filter((d): d is UniversalBridgeDetails => d !== null);
  return bridges.length === 1 ? bridges[0]! : null;
}

/** The Canvas Bridge card's network labels (the certified Router's labels, plus Solana). */
export const UNIVERSAL_CANVAS_LABEL: Readonly<Record<UniversalNetworkKey, string>> = Object.freeze({ solana: 'Solana', base: 'Base', 'arbitrum-one': 'Arbitrum', ethereum: 'Ethereum',
  robinhood: 'Robinhood Chain', bitcoin: 'Bitcoin',
  // BUILD-FLOFI-AVALANCHE-001: the card's menus are made of these, so it is a label only where the build registers the network.
  ...(AVALANCHE_REGISTERED ? { avalanche: 'Avalanche' } : {}) as { avalanche: string } });
export const universalKeyOfCanvasLabel = (label: string): UniversalNetworkKey | null =>
  (Object.keys(UNIVERSAL_CANVAS_LABEL) as UniversalNetworkKey[]).find(key => UNIVERSAL_CANVAS_LABEL[key] === label) ?? null;
/** A Canvas pair the certified Router does not serve but the universal router does (network or asset pair outside its fixed certified routes), or null. */
export function universalCanvasPair(networks: { readonly source: string; readonly destination: string; readonly inputAsset?: string; readonly outputAsset?: string }): { source: UniversalNetworkKey; destination: UniversalNetworkKey } | null {
  const source = universalKeyOfCanvasLabel(networks.source), destination = universalKeyOfCanvasLabel(networks.destination);
  if (!source || !destination || source === destination) return null;
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): a Bitcoin source is a Bitcoin-origin bridge, only to a verified destination network and asset (Relay).
  if (source === 'bitcoin') return bitcoinOriginCanvasPair(destination, networks) ? { source, destination } : null;
  if (!isUniversalAccountSource(source)) return null;
  const legacy = routerTokensOf(networks);
  const same = (key: UniversalNetworkKey, reference: string | undefined, symbol: string) => {
    if (reference === undefined) return true;
    try { return JSON.stringify(resolveUniversalAsset(key, universalAssetReference(key, reference)).asset) === JSON.stringify(resolveUniversalAsset(key, symbol).asset); } catch { return false; }
  };
  return legacy && same(source, networks.inputAsset, legacy.token) && same(destination, networks.outputAsset, legacy.destinationToken) ? null : { source, destination };
}
/** A Bitcoin-origin Canvas pair: native BTC in, and a verified destination network and asset out (the destination's native coin when none is named). */
function bitcoinOriginCanvasPair(destination: UniversalNetworkKey, assets: { readonly inputAsset?: string; readonly outputAsset?: string }): boolean {
  if (!isUniversalAccountSource(destination)) return false;
  try {
    if (assets.inputAsset !== undefined && resolveUniversalAsset('bitcoin', assets.inputAsset).symbol !== 'BTC') return false;
    const output = resolveUniversalAsset(destination, assets.outputAsset !== undefined ? universalAssetReference(destination, assets.outputAsset) : UNIVERSAL_NETWORKS[destination].native.symbol).asset;
    const verified = bitcoinOriginOutput(destination, output);
    return verified !== null && verified.decimals === output.decimals;
  } catch { return false; }
}
/** The universal bridge a new Canvas Bridge card authors for such a pair: the source network's dollar stablecoin and the stated default destination asset. */
export function universalCanvasInput(pair: { source: UniversalNetworkKey; destination: UniversalNetworkKey }, amount: string, assets: { inputAsset?: string; outputAsset?: string } = {}): UniversalBridgeInput {
  const inputAsset = assets.inputAsset ?? defaultUniversalInputAsset(pair.source);
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): a Bitcoin source routes through Relay only (amount in BTC; the destination's native coin by default).
  return { source: pair.source, destination: pair.destination, inputAsset, outputAsset: assets.outputAsset ?? defaultUniversalOutput(pair.source, inputAsset, pair.destination), amount, recipient: '',
    slippage: UNIVERSAL_BRIDGE_DEFAULT_SLIPPAGE, routing: pair.source === 'bitcoin' ? 'RELAY' : 'BEST' };
}

/**
 * The exact chat grammar of a universal bridge (the sentence the Copilot plans into, and what an owner may type):
 * `bridge <amount> <asset> from <network> to <network>[ receive <asset>][ to <recipient>][ via best|relay|LI.FI|Mayan|Across|LayerZero][ slippage <bps> bps]`.
 * A certified Router sentence is parsed first by its own grammar (same command and hash as before); this one serves every other pair of
 * the five mainnets. Assets and the recipient are canonicalized exactly as the strategy engine does; a missing destination asset is the
 * stated default (`defaultUniversalOutput`).
 */
const CHAT_NETWORK: readonly { readonly key: UniversalNetworkKey; readonly pattern: string }[] = (Object.keys(UNIVERSAL_NETWORKS) as UniversalNetworkKey[]).map(key => ({ key,
  pattern: key === 'solana' ? String.raw`Solana(?:[\s-]*mainnet(?:-beta)?)?(?![\s-]*Devnet)`
    // BTC-NATIVE-001: Bitcoin Mainnet (destination only); testnets are never Bitcoin here.
    : key === 'bitcoin' ? String.raw`Bitcoin(?:[\s-]*(?:mainnet|network))?(?![\s-]*(?:testnet|signet|regtest))`
      : networkIdentity(UNIVERSAL_NETWORKS[key].chain)!.chatName!.source }));
const CHAT_NETWORKS = CHAT_NETWORK.map(n => `(?:${n.pattern})`).join('|');
export const UNIVERSAL_CHAT_PATTERN = new RegExp(String.raw`^(?:bridge|move|manda|traga) ([0-9]+(?:\.[0-9]+)?) ([^\x00-\x1f\x7f]{1,160}?) (?:from|da|de|do) (${CHAT_NETWORKS}) (?:to|para) (?:a |o )?(${CHAT_NETWORKS})` +
  String.raw`(?: (?:receive|receiving|recebendo|receber) ([^\x00-\x1f\x7f\s]{1,160}))?(?: (?:to|recipient|para) (0x[0-9a-fA-F]{40}|bc1[0-9a-z]{11,87}|[1-9A-HJ-NP-Za-km-z]{25,44}))?` +
  String.raw`(?: via (best|auto|relay|LI\.FI|LIFI|Mayan|Across|LayerZero))?(?: (?:with )?slippage ([0-9]+) bps)?$`, 'i');
const chatNetwork = (text: string) => CHAT_NETWORK.find(n => new RegExp(`^(?:${n.pattern})$`, 'i').test(text))?.key ?? null;
const CHAT_ROUTING: Readonly<Record<string, UniversalBridgeRouting>> = { best: 'BEST', auto: 'BEST', relay: 'RELAY', 'li.fi': 'LIFI', lifi: 'LIFI', mayan: 'MAYAN', across: 'ACROSS', layerzero: 'LAYERZERO' };
/** A universal bridge sentence as its canonical input, or null when the text is not one. Asset and recipient refusals throw their codes. */
export function parseUniversalChat(text: string): UniversalBridgeInput | null {
  const m = UNIVERSAL_CHAT_PATTERN.exec(text.trim());
  if (!m) return null;
  const source = chatNetwork(m[3]!), destination = chatNetwork(m[4]!);
  if (!source || !destination || source === destination) return null;
  const inputAsset = universalAssetReference(source, m[2]!);
  const outputAsset = m[5] ? universalAssetReference(destination, m[5]) : defaultUniversalOutput(source, resolveUniversalAsset(source, inputAsset).symbol, destination);
  const ecosystem = UNIVERSAL_NETWORKS[destination].ecosystem, evmDestination = ecosystem === 'EVM', written = m[6] ?? '';
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: Bitcoin funds a bridge only as a Bitcoin-origin conversion: native BTC through Relay (best names no other
  // provider here; any other one is refused) to an asset of the verified route matrix, exactly the node the strategy engine composes.
  const bitcoinOrigin = source === 'bitcoin';
  if (bitcoinOrigin) {
    const out = resolveUniversalAsset(destination, outputAsset).asset;
    if (!isUniversalAccountSource(destination) || !bitcoinOriginOutput(destination, out.kind === 'NATIVE' ? { kind: 'NATIVE' } : { kind: 'TOKEN', address: out.address }))
      fail('BITCOIN_BRIDGE_ROUTE_UNSUPPORTED');
    if (m[7] && !['best', 'auto', 'relay'].includes(m[7].toLowerCase())) fail('UNIVERSAL_BITCOIN_SOURCE_PROVIDER_UNSUPPORTED');
  } else if (!isUniversalAccountSource(source)) fail('UNIVERSAL_SOURCE_NETWORK_UNSUPPORTED');
  if (written && (evmDestination ? !/^0x[0-9a-fA-F]{40}$/.test(written) : ecosystem === 'BITCOIN' ? !parseBitcoinAddress(written) : !isSolanaPublicKey(written)))
    fail('UNIVERSAL_RECIPIENT_INVALID');
  return { source, destination, inputAsset, outputAsset, amount: m[1]!,
    recipient: evmDestination ? written.toLowerCase() : ecosystem === 'BITCOIN' && written ? parseBitcoinAddress(written)!.address : written,
    slippage: m[8] ?? UNIVERSAL_BRIDGE_DEFAULT_SLIPPAGE, routing: bitcoinOrigin ? 'RELAY' : CHAT_ROUTING[(m[7] ?? 'best').toLowerCase()]! };
}
/** The exact sentence of a universal bridge input (the inverse of `parseUniversalChat`). */
export function universalChatSentence(input: UniversalBridgeInput): string {
  const via = { BEST: 'best', RELAY: 'relay', LIFI: 'LI.FI', MAYAN: 'Mayan', ACROSS: 'Across', LAYERZERO: 'LayerZero' }[input.routing];
  return `bridge ${input.amount} ${input.inputAsset} from ${UNIVERSAL_NETWORKS[input.source].name} to ${UNIVERSAL_NETWORKS[input.destination].name} receive ${input.outputAsset}` +
    `${input.recipient ? ' to ' + input.recipient : ''} via ${via} slippage ${input.slippage} bps`;
}

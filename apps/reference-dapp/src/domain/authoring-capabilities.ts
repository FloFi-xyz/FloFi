// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BASE-001 (owner addendum): the one capability truth the authoring surfaces describe, generated from the shared registries instead
 * of hand-written lists.
 *
 *  - What can be authored, per action and network: `STRATEGY_EXAMPLES`, the one canonical example per supported action × network that MCP
 *    discovery composes through the real reducer and resolves against the execution capability registry (`engine/capability-catalog.ts`).
 *    The Canvas pickers read the same profile registries; `authoring-capabilities.test.ts` proves the three agree.
 *  - Networks: the network registry (names, environment, Copilot identifiers, official-catalog networks).
 *  - Lending assets and bridge routes: the examples, which a test binds to the Aave profile and Router registries.
 *
 * The natural-language Copilot reads its supported networks per action, its in-app capability text and the model's "What Flofi supports"
 * section from here, so a network or action added to the registries (and its canonical example) is described everywhere at once. Nothing
 * here grants authority or decides deployment enablement: the owner's Review and wallet signature remain the only way anything executes.
 */
import { AAVE_V3_AMOUNT_POLICY, AAVE_V3_LENDING_PROFILES, SOLANA_LENDING_PROFILES, solanaLendingAssetOf } from '@defi-workflow-engine/action-registry';
import { UNIVERSAL_NETWORKS, UNIVERSAL_SOURCE_NETWORK_KEYS, whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import { isBitcoinOriginBridge, isBitcoinPayment, isDestinationOnlyNetwork, type StrategyAction, type StrategySpec } from '../engine/strategy-spec';
export type { StrategyAction };
import { AVALANCHE_EXAMPLES, STRATEGY_EXAMPLES } from '../engine/strategy-examples';
import { NETWORKS, networkIdentity, type CopilotNetworkId, type NetworkIdentity } from './network-registry';
import { agentRolloutAllows, type PendingAgentCapability } from './agent-rollout';
import { activeNetworkScope, networkAllowed } from './network-scope';

export type AuthoringCapability = { readonly action: StrategyAction; readonly network: NetworkIdentity; readonly destination: NetworkIdentity | null;
  /** The example's asset where the action binds one (lending, bridge, transfer, composition); null where any supported pair may be used. */
  readonly asset: string | null; readonly outputAsset: string | null;
  /** A bridge on the certified Cross-chain Router (its example routes `auto`); the Universal Router's other directions (Solana ⇄ EVM) are not. */
  readonly certifiedRoute: boolean;
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending example's protocol (`kamino`, `jupiter-lend`); null for every other capability. */
  readonly protocol: string | null };

const identity = (key: string): NetworkIdentity => networkIdentity(key) ?? (() => { throw new Error(`CAPABILITY_NETWORK_UNKNOWN ${key}`); })();
function capabilityOf(strategy: StrategySpec): AuthoringCapability {
  const s = strategy as StrategySpec & { network?: string; sourceNetwork?: string; destinationNetwork?: string; asset?: string; outputAsset?: string; routing?: string; protocol?: string };
  return Object.freeze({ action: strategy.action, network: identity(s.network ?? s.sourceNetwork!), destination: s.destinationNetwork ? identity(s.destinationNetwork) : null,
    asset: strategy.action === 'swap' || strategy.action === 'add_liquidity' ? null : s.asset ?? null, outputAsset: strategy.action === 'lending_composition' ? s.outputAsset ?? null : null,
    certifiedRoute: strategy.action === 'bridge' && s.routing === 'auto', protocol: typeof s.protocol === 'string' ? s.protocol : null });
}
/** Every supported action × network (× destination), in the canonical examples' order. */
// BTC-NATIVE-001: Buy Bitcoin examples (a destination-only network) are authored by their own deterministic journey (domain/buy-bitcoin.ts), not here.
// BUILD-BITCOIN-WALLET-003: likewise a native BTC Send on Bitcoin Mainnet is read deterministically (chat grammar, Canvas card, channels, MCP and the
// Developer API strategy), never authored by the Copilot model. BUILD-BITCOIN-WALLET-005 (P04): so is a native BTC Batch Payment.
export const isBitcoinTransferExample = (strategy: StrategySpec) => isBitcoinPayment(strategy);
// BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: so is a Bitcoin-origin conversion (the exact chat grammar, the channels' reader, MCP and the Developer API
// strategy): Bitcoin is no Copilot network, and nothing about a Bitcoin wallet is read by a model.
export const AUTHORING_CAPABILITIES: readonly AuthoringCapability[] = Object.freeze([...STRATEGY_EXAMPLES, ...whereAvalanche(...AVALANCHE_EXAMPLES)]
  .filter(example => !(example.strategy.action === 'bridge' && isDestinationOnlyNetwork(example.strategy.destinationNetwork)) && !isBitcoinTransferExample(example.strategy)
    && !isBitcoinOriginBridge(example.strategy))
  .map(example => capabilityOf(example.strategy)));

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];
/**
 * BUILD-FLOFI-MAINNET-PRODUCT-001: the capabilities of the deployment's scope. The public product authors on mainnets only (the Copilot's networks,
 * clarification options, refusals and capability answer all follow); engineering certification keeps every network.
 */
const inScope = (network: NetworkIdentity) => networkAllowed(network.key, activeNetworkScope());
const scopedCapabilities = () => AUTHORING_CAPABILITIES.filter(capability => inScope(capability.network) && (!capability.destination || inScope(capability.destination)));
/** The networks an action can be authored on, in network registry order. */
export const capabilityNetworks = (action: StrategyAction): readonly NetworkIdentity[] =>
  NETWORKS.filter(network => scopedCapabilities().some(capability => capability.action === action && capability.network === network));
/** The networks the Copilot may author an action on: the capability truth without agent rollouts awaiting owner approval (audit A9). */
export const copilotCapabilityNetworks = (action: StrategyAction, approved?: readonly PendingAgentCapability[]): readonly NetworkIdentity[] =>
  capabilityNetworks(action).filter(network => agentRolloutAllows(action, network.key, approved));
/** The same networks as Copilot identifiers (networks the Copilot cannot name are left out). */
export const copilotNetworksFor = (action: StrategyAction, approved?: readonly PendingAgentCapability[]): readonly CopilotNetworkId[] =>
  copilotCapabilityNetworks(action, approved).map(network => network.copilot).filter((id): id is CopilotNetworkId => id !== null);
/** Aave lending offers: the one asset of each network, in first-example order. */
export const lendingOffers = (action: 'supply' | 'borrow' | 'repay' | 'withdraw' = 'supply'): readonly { readonly network: NetworkIdentity; readonly asset: string }[] => {
  // BUILD AAVE-V3-EXPANSION-001: every registered reserve of each in-scope Aave network (its market), in registry order. Live availability
  // (frozen, paused, caps, liquidity) is read at Simulate and shown by the reserve catalog, never assumed from this list.
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Aave only (a Solana lending capability names its protocol; see `solanaLendingOffers`).
  const networks = scopedCapabilities().filter(capability => capability.action === action && capability.asset !== null && capability.protocol === null).map(capability => capability.network);
  return AAVE_V3_LENDING_PROFILES.flatMap(profile => { const network = networks.find(item => item.chain === profile.chain); return network ? [{ network, asset: profile.symbol }] : []; });
};
export type SolanaLendingOffer = { readonly network: NetworkIdentity; readonly protocol: string; readonly providerLabel: string; readonly asset: string;
  readonly marketId: string; readonly label: string; readonly product: string };
/** The registry profile of a strategy protocol (`kamino`, `jupiter-lend`). */
const lendingProfileOfStrategy = (protocol: string) => SOLANA_LENDING_PROFILES.find(profile => profile.protocol === (protocol === 'kamino' ? 'kamino-lend' : protocol)) ?? null;
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Kamino Lend / Jupiter Lend markets of an action whose capability is in scope and whose agent rollout
 * is approved (`approved`: tests only; default `AGENT_ROLLOUT_APPROVED`), one offer per pinned market and the asset it moves for the action, in registry order.
 */
export const solanaLendingOffers = (action: 'supply' | 'borrow' | 'repay' | 'withdraw' = 'supply', approved?: readonly PendingAgentCapability[]): readonly SolanaLendingOffer[] =>
  scopedCapabilities().filter(capability => capability.action === action && capability.protocol !== null &&
    agentRolloutAllows(action, capability.network.key, approved, capability.protocol)).flatMap(capability => {
    const profile = lendingProfileOfStrategy(capability.protocol!);
    return profile ? profile.markets.flatMap(market => {
      const asset = market.operations.includes(action) ? solanaLendingAssetOf(market, action) : null;
      return asset ? [{ network: capability.network, protocol: capability.protocol!, providerLabel: profile.providerLabel, asset: asset.symbol, marketId: market.id,
        label: market.label, product: market.product }] : [];
    }) : [];
  });
/** The Solana lending protocols in scope, by label, each with the assets it offers for an action ("Kamino Lend (SOL, USDC, USDT)"). */
function solanaLendingText(language: Language): string {
  const byProtocol = new Map<string, string[]>();
  for (const offer of solanaLendingOffers('supply')) byProtocol.set(offer.providerLabel, unique([...byProtocol.get(offer.providerLabel) ?? [], offer.asset]));
  return join([...byProtocol].map(([label, assets]) => `${label} (${join(assets, language)})`), language);
}
/** Cross-chain Router routes with their source token. */
export const bridgeOffers = (): readonly { readonly source: NetworkIdentity; readonly destination: NetworkIdentity; readonly asset: string }[] =>
  scopedCapabilities().filter(capability => capability.action === 'bridge' && capability.certifiedRoute)
    .map(capability => ({ source: capability.network, destination: capability.destination!, asset: capability.asset! }));
/** Networks whose swaps, transfers and pools take any asset of their validated official catalog. */
export const catalogCapabilityNetworks = (): readonly NetworkIdentity[] =>
  NETWORKS.filter(network => network.catalog && inScope(network) && (['swap', 'transfer', 'add_liquidity'] as const)
    .every(action => AUTHORING_CAPABILITIES.some(capability => capability.network === network && capability.action === action)));
/** The official-catalog networks by name ("Base, Arbitrum One, Ethereum and Robinhood Chain"). */
export const catalogNetworkNames = (language: 'EN' | 'PT'): string => join(catalogCapabilityNetworks().map(network => network.name), language);

type Language = 'EN' | 'PT';
const join = (items: readonly string[], language: Language) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${language === 'PT' ? 'e' : 'and'} ${items.at(-1)}`;
/** Groups that may themselves contain "and" are separated by commas ("USDC on Base Sepolia and Base, and WBTC on Ethereum Sepolia"). */
const joinGroups = (groups: readonly string[], language: Language) => groups.length > 1 && groups.some(group => / (?:and|e) /.test(group))
  ? `${groups.slice(0, -1).join(', ')}, ${language === 'PT' ? 'e' : 'and'} ${groups.at(-1)}` : join(groups, language);
const names = (networks: readonly NetworkIdentity[], language: Language) => join(networks.map(network => network.name), language);
/** Markets with more listed reserves than this are summarised (count and the first few reserves) rather than listed in full. */
const LENDING_TEXT_LISTED = 4;
function lendingText(language: Language, mainnets = true): string {
  const byAsset = new Map<string, NetworkIdentity[]>(), byNetwork = new Map<NetworkIdentity, string[]>();
  for (const offer of lendingOffers().filter(item => mainnets || item.network.environment !== 'MAINNET')) byNetwork.set(offer.network, [...byNetwork.get(offer.network) ?? [], offer.asset]);
  const markets: string[] = [];
  for (const [network, assets] of byNetwork) {
    if (assets.length === 1) { byAsset.set(assets[0]!, [...byAsset.get(assets[0]!) ?? [], network]); continue; }
    const shown = assets.slice(0, LENDING_TEXT_LISTED).join(', ');
    // No count is stated: the live market decides availability, and the Copilot states only numbers it holds.
    markets.push(language === 'PT' ? `reservas listadas na ${network.name} (${shown} e outras)` : `the listed reserves on ${network.name} (${shown} and more)`);
  }
  return joinGroups([...[...byAsset].map(([asset, networks]) => language === 'PT' ? `${asset} na ${names(networks, 'PT')}` : `${asset} on ${names(networks, 'EN')}`), ...markets], language);
}
const routes = () => bridgeOffers().map(route => `${route.source.name} → ${route.destination.name} (${route.asset})`);
const compositions = () => scopedCapabilities().filter(capability => capability.action === 'lending_composition');
/** The registered bound composition (a Solana Devnet swap funding an Orca position) exists on Devnet only: engineering certification. */
const devnetComposition = () => activeNetworkScope() === 'ENGINEERING';
function compositionText(language: Language): string {
  return join([...compositions().map(capability => language === 'PT'
    ? `Supply → Borrow → Swap do ${capability.asset} emprestado para ${capability.outputAsset} na ${capability.network.name}`
    : `Supply → Borrow → Swap the borrowed ${capability.asset} to ${capability.outputAsset} on ${capability.network.name}`),
    ...devnetComposition() ? [language === 'PT' ? 'Swap → liquidez Orca com o resultado do swap na Solana Devnet' : 'Swap → Orca liquidity funded by the swap output on Solana Devnet'] : []], language);
}
/** The one step combination a workflow may hold (the composition refusal). */
export function compositionOnlyText(language: Language): string {
  return ([...compositions().map(capability => language === 'PT'
    ? `Supply de ${capability.asset} → Borrow de ${capability.asset} → Swap do ${capability.asset} emprestado para ${capability.outputAsset} (Aave V3, ${capability.network.name})`
    : `Supply ${capability.asset} → Borrow ${capability.asset} → Swap the borrowed ${capability.asset} to ${capability.outputAsset} (Aave V3, ${capability.network.name})`),
    // The registered bound composition (action-registry COMPOSITION_BINDINGS): a Solana Devnet swap whose actual output funds an Orca position.
    ...devnetComposition() ? [language === 'PT' ? 'Swap SOL ⇄ devUSDC → liquidez Orca SOL/devUSDC com o resultado do swap (Solana Devnet)'
      : 'Swap SOL ⇄ devUSDC → Orca SOL/devUSDC liquidity funded by the swap output (Solana Devnet)'] : []]).join(language === 'PT' ? ' ou ' : ' or ');
}
const realFunds = () => unique(scopedCapabilities().flatMap(capability => [capability.network, ...capability.destination ? [capability.destination] : []]))
  .filter(network => network.environment === 'MAINNET');

/** BUILD-CROSSCHAIN-UNIVERSAL-001: the universal Cross-chain Router's networks (the five mainnets, any pair). */
// BTC-NATIVE-001: Bitcoin is a destination of the Buy Bitcoin journey only; the any-pair bridge stays between the five account networks.
export const universalNames = (language: Language): string => join(UNIVERSAL_SOURCE_NETWORK_KEYS.map(key => UNIVERSAL_NETWORKS[key].name), language);
/** BUILD-FLOFI-AVALANCHE-001: the network a universal bridge only reaches, said beside the ones it joins. Empty in a build without it. */
export const universalArrivals = (language: Language): string => whereAvalanche(language === 'PT' ? ', e de qualquer uma delas para a Avalanche, onde só chega USDC, nunca a partir dela' : ', and from any of them to Avalanche, where only USDC arrives, never from it').join('');
/** The Copilot's in-app answer to "what can you do", generated from the capability truth. Display copy only. */
export function capabilityText(language: Language): string {
  const catalog = catalogCapabilityNetworks();
  const composed = (language: Language) => compositionText(language) ? `; ${language === 'PT' ? 'e' : 'and'} ${compositionText(language)}` : '';
  if (language === 'PT') return `O Flofi Copilot pode criar: swaps na ${names(copilotCapabilityNetworks('swap'), 'PT')}; transferências na ${names(copilotCapabilityNetworks('transfer'), 'PT')}; ` +
    `bridges pelo Cross-chain Router ${join(routes(), 'PT')}; bridges universais de qualquer ativo conhecido entre ${universalNames('PT')}${universalArrivals('PT')} (a rota é escolhida em tempo real e mostrada na Review); Supply, Borrow, Repay e Withdraw na Aave V3 de ${lendingText('PT')}${solanaLendingCapability('PT')}; liquidez na ` +
    `${names(copilotCapabilityNetworks('add_liquidity'), 'PT')}${composed('PT')}. ${lendingAmountScopeText('PT')} Na ${names(catalog, 'PT')}, swaps, transferências e liquidez aceitam qualquer token ` +
    `do catálogo oficial da rede, pelo símbolo ou pelo nome. Usam fundos reais: ${names(realFunds(), 'PT')}.`;
  return `Flofi Copilot can author: swaps on ${names(copilotCapabilityNetworks('swap'), 'EN')}; transfers on ${names(copilotCapabilityNetworks('transfer'), 'EN')}; ` +
    `Cross-chain Router bridges ${join(routes(), 'EN')}; universal bridges of any known asset between ${universalNames('EN')}${universalArrivals('EN')} (the route is chosen live and shown at Review); Aave V3 Supply, Borrow, Repay and Withdraw of ${lendingText('EN')}${solanaLendingCapability('EN')}; liquidity on ` +
    `${names(copilotCapabilityNetworks('add_liquidity'), 'EN')}${composed('EN')}. ${lendingAmountScopeText('EN')} On ${names(catalog, 'EN')}, swaps, transfers and liquidity take any token ` +
    `of the network's official catalog, by symbol or name. Real funds: ${names(realFunds(), 'EN')}.`;
}
/** The lending refusal: the one asset of each Aave network (`mainnets`: false leaves out real-funds networks, as CopilotIntent V1 does). */
export function lendingOnlyText(language: Language, mainnets: boolean): string {
  const text = lendingText(language, mainnets);
  return language === 'PT' ? `O Flofi suporta a Aave V3 apenas com ${text}.` : `Flofi supports Aave V3 with ${text} only.`;
}
/** Amount variants come from the existing Aave engine policy, never an independent support list. */
export function lendingAmountScopeText(language: Language): string {
  const operations = Object.entries(AAVE_V3_AMOUNT_POLICY).filter(([, policy]) => policy === 'PARTIAL_ONLY').map(([action]) => action);
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the partial-only rule is Aave V3's; Kamino Lend and Jupiter Lend can repay or withdraw a whole position.
  const solana = solanaLendingText(language);
  if (!solana) return language === 'PT' ? `Apenas valores parciais para ${join(operations, language)}; operações totais ou máximas não estão disponíveis.`
    : `Partial amounts only for ${join(operations, language)}; full or maximum operations are unavailable.`;
  return language === 'PT' ? `Na Aave V3, apenas valores parciais para ${join(operations, language)}; na Solana, ${solana} também podem pagar toda a dívida (com o máximo que a carteira gasta) ou retirar toda a posição.`
    : `On Aave V3, partial amounts only for ${join(operations, language)}; on Solana, ${solana} can also repay a whole debt (with the most the wallet spends) or withdraw a whole position.`;
}
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Solana lending protocols in the capability answer, after the Aave markets. */
function solanaLendingCapability(language: Language): string {
  const solana = solanaLendingText(language);
  if (!solana) return '';
  return language === 'PT' ? `; Supply, Borrow, Repay e Withdraw na Solana pelo protocolo que você escolher: ${solana} (um depósito no Jupiter Lend Earn nunca é colateral)`
    : `; Supply, Borrow, Repay and Withdraw on Solana with the protocol you choose: ${solana} (a Jupiter Lend Earn deposit is never collateral)`;
}
/** Every Router route, for the bridge refusal. */
export const routeLabels = (): readonly string[] => bridgeOffers().map(route => `${route.source.name} → ${route.destination.name}`);

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BASE-001 (owner addendum): the network and capability sections of the Copilot model instructions, generated from the same truth as
 * the in-app capability text (`domain/authoring-capabilities.ts`: the canonical examples and the network registry) and MCP discovery
 * (`engine/capability-catalog.ts` `supportedAssets`, for the tokens of networks without an official catalog). The model reads them only to
 * classify a request; FloFi still decides support deterministically for every proposal, so nothing here is authority.
 */
import { NORA_BRS, NORA_BRS_OFT_ROUTES, NORA_BRS_SOURCE, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { UNIVERSAL_NETWORKS, whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import { COPILOT_FEE_TIERS } from '../domain/copilot-intent';
import { COPILOT_POOLS } from '../domain/copilot-authoring';
import { AUTHORING_CAPABILITIES, bridgeOffers, universalArrivals, universalNames, catalogCapabilityNetworks, copilotCapabilityNetworks, lendingAmountScopeText, lendingOffers,
  solanaLendingOffers } from '../domain/authoring-capabilities';
import { declaredNetworkSymbols, resolveNetworkAsset } from '../domain/asset-catalogs';
import { COPILOT_NETWORK_IDS, networkIdentity, networkOfCopilot, type NetworkIdentity } from '../domain/network-registry';
import { ROUTER_NETWORK_OPTIONS } from '../domain/router-authoring';
import { positionNetworksText } from '../domain/copilot-positions';
import { supportedAssets } from '../engine/capability-catalog';
import type { NetworkId, StrategyAction } from '../engine/strategy-spec';
import type { NetworkScope } from '../domain/network-scope';
import { networkScope } from './network-scope.ts';

const join = (items: readonly string[], word = 'and') => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${word} ${items.at(-1)}`;
/**
 * BUILD-NORA-001: BRS identity and denomination, from the registry (nora-brs.ts). Reference data for research and pricing asks; it grants no
 * capability (swap and transfer support come from the lines above, and every route still needs a real provider quote).
 */
const noraBrsLine = `- BRS: ${NORA_BRS.issuer}'s ${NORA_BRS.name}, denominated in ${NORA_BRS.currency} (Brazilian reais), never in US dollars; ${NORA_BRS.decimals} decimals. ` +
  `Solana mint ${NORA_BRS.solana.mint}; Base and Ethereum contract ${NORA_BRS.evm['eip155:8453']}. Never treat 1 BRS as 1 USD or as any fixed USD value: its USD ` +
  'value comes only from market data for that exact mint or contract (research_token). Swaps execute only on a real route: Jupiter on Solana; on Base and Ethereum ' +
  'only a Uniswap v3 pool, checked at quote (BRS pools on other venues are not FloFi routes), so a BRS swap there is refused when no such pool exists. ' +
  'FloFi is not affiliated with Nora, does not mint or redeem BRS, and never promises its value, redemption or liquidity. ' + noraBrsBridgeText();
/**
 * BUILD-NORA-002: BRS bridging through its own LayerZero V2 OFT, from the verified route registry (nora-brs-oft.ts): which directions execute, which
 * do not yet, and what the owner pays. A plain universal bridge of BRS to BRS authors it (the automatic route asks LayerZero for a registered pair).
 */
function noraBrsBridgeText(): string {
  const name = (chain: string) => Object.values(UNIVERSAL_NETWORKS).find(n => n.chain === chain)?.name ?? chain;
  const routes = (status: 'EXECUTABLE' | 'NOT_EXECUTABLE') => join(NORA_BRS_OFT_ROUTES.filter(r => r.status === status).map(r => `${name(r.source)} → ${name(r.destination)}`), 'and');
  return `BRS bridges between its own LayerZero V2 OFT deployments (burn on the source, mint on the destination; provider "layerzero"): FloFi executes ${routes('EXECUTABLE')} ` +
    `as a universal bridge of BRS to BRS; ${routes('NOT_EXECUTABLE')} are verified on chain but FloFi cannot execute them yet (say so; never offer another route as the same thing). ` +
    'Each send pays a LayerZero messaging fee in the source network\'s ETH (quoted on chain at Review, never zero) plus network gas; the amount received equals the amount ' +
    'sent (no dust at 6 shared decimals) but delivery is only confirmed on the destination chain. With automatic routing, a LayerZero route is compared with ' +
    'other routes on total cost (messaging fee and gas included); when that cannot be compared safely FloFi selects nothing and the person chooses the provider ' +
    '(for example "via LayerZero"). No other OFT token is bridged this way.';
}
/** BUILD-NORA-001: the verified Solana mainnet transfer assets, from the transfer registry (SOL, USDC, USDT, BRS). */
const solanaTransferSymbols = join(SOLANA_MAINNET_TRANSFER.assets.map(asset => asset.symbol), 'or');
const names = (networks: readonly NetworkIdentity[]) => join(networks.map(network => network.name));
/** The Copilot identifiers of the networks something can be authored on (as a source or a destination), by environment. */
const ids = (environment: 'MAINNET' | 'TESTNET') => join(COPILOT_NETWORK_IDS.map(id => networkOfCopilot(id))
  .filter(network => network.environment === environment && AUTHORING_CAPABILITIES.some(c => c.network === network || c.destination === network))
  .map(network => `${network.copilot} (${network.name})`));
/**
 * BUILD-FLOFI-MAINNET-PRODUCT-001: the model is told what the deployment's scope offers. The public product describes mainnets only (FloFi still
 * decides deterministically and refuses a test network, `domain/network-scope.ts`); engineering certification keeps every network.
 */
const inScope = (scope: NetworkScope) => (network: NetworkIdentity | null) => scope === 'ENGINEERING' || network?.environment === 'MAINNET';
const scoped = (scope: NetworkScope, action: StrategyAction) => copilotCapabilityNetworks(action).filter(inScope(scope));
/** A Router route with its source token, and the token it arrives as when that differs (from the Router registry). */
function routeText(route: ReturnType<typeof bridgeOffers>[number]): string {
  const option = Object.values(ROUTER_NETWORK_OPTIONS).find(candidate => networkIdentity(candidate.sourceLabel) === route.source && networkIdentity(candidate.destinationLabel) === route.destination);
  const arrives = option && option.pair.destination.symbol !== route.asset ? ` (arrives as ${option.pair.destination.symbol})` : '';
  return `${route.asset} from ${route.source.name} to ${route.destination.name}${arrives}`;
}
/** The symbols MCP discovery lists for an action on a network without an official catalog. */
const tokensOf = (network: NetworkIdentity, action: StrategyAction) => supportedAssets('ENGINEERING', network.key as NetworkId).filter(asset => asset.actions.includes(action)).map(asset => asset.symbol);
/** A few example symbols of a catalog network: its pinned ERC-20s, then its declared shortcuts (stable: no loaded catalog is read). */
// BUILD-NORA-001: an issuer-pinned asset (Nora's BRS) is never offered as a swap example: its own line states where a route can exist.
const examples = (network: NetworkIdentity): string => declaredNetworkSymbols(network.chain)
  .filter(symbol => resolveNetworkAsset(network.chain, { symbol })?.source.provider !== NORA_BRS_SOURCE.provider).slice(0, 5).join(', ');

/** Rule 8: which network identifiers mean real funds and which are test networks (the public product runs none of the latter). */
export const copilotNetworkRule = (scope: NetworkScope = networkScope()): string => scope === 'ENGINEERING'
  ? `${ids('MAINNET')} are mainnets with real funds. ${ids('TESTNET')} are test networks.`
  : `${ids('MAINNET')} are mainnets with real funds. ${ids('TESTNET')} are test networks: Flofi runs on mainnets only and declines them.`;
/** The transfer networks, for the UNSUPPORTED rule. */
export const copilotTransferScope = (scope: NetworkScope = networkScope()): string => names(scoped(scope, 'transfer'));

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend and Jupiter Lend on Solana, one market list per protocol (registry ids and labels), with the
 * protocol vocabulary of the intent (KAMINO_LEND / JUPITER_LEND only when the user named it; "Jupiter" alone is the swap aggregator).
 */
function solanaLendingLine(scope: NetworkScope): string[] {
  const offers = (['supply', 'borrow', 'repay', 'withdraw'] as const).flatMap(action => solanaLendingOffers(action).filter(offer => inScope(scope)(offer.network))
    .map(offer => ({ ...offer, action })));
  if (!offers.length) return [];
  const protocols = [...new Set(offers.map(offer => offer.providerLabel))].map(label => {
    const markets = [...new Map(offers.filter(offer => offer.providerLabel === label).map(offer => [offer.marketId, offer])).values()]
      .map(offer => `${offer.label} [${[...new Set(offers.filter(o => o.marketId === offer.marketId).map(o => o.action.toUpperCase()))].join('/')}]`);
    return `${label}: ${markets.join(', ')}`;
  });
  return [`- SOLANA LENDING: SUPPLY, BORROW, REPAY, WITHDRAW on Solana (network SOLANA, real funds) with protocol KAMINO_LEND (Kamino Lend) or JUPITER_LEND (Jupiter Lend), ` +
    `only when the user named that protocol (null otherwise: FloFi asks or compares, never picks): ${protocols.join('; ')}. A Jupiter Lend Earn deposit is never ` +
    'collateral; a Jupiter Lend Borrow vault takes SOL collateral and lends its own debt asset. "Repay all" / "withdraw all" (or half) of a position are read by ' +
    'FloFi from the verified position; leave amount null for them. beneficiary is always null on Solana (the signing wallet owns the position).'];
}
/** "What Flofi supports": one line per action, every network and route from the capability truth. */
export function copilotSupportsSection(scope: NetworkScope = networkScope()): string {
  const catalog = catalogCapabilityNetworks().filter(inScope(scope)), plain = (action: StrategyAction) => scoped(scope, action).filter(network => !network.catalog);
  const catalogLine = (action: StrategyAction) => catalog.filter(network => scoped(scope, action).includes(network));
  // A catalog network without pools is not among the ones above (they have every action): Avalanche, where the build registers it.
  const swapLine = [...catalogLine('swap'), ...scoped(scope, 'swap').filter(network => network.catalog && !catalog.includes(network))];
  // BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P03): Solana mainnet swaps through Jupiter also take any classic SPL Token mint by its exact reference
  // (`mint@decimals`, CG-005; Simulate verifies the mint on chain). Token-2022 mints are not executable (the supported-program policy is unchanged).
  const swap = [...plain('swap').map(network => `${join(tokensOf(network, 'swap'))} on ${network.name}` + (network.key === 'solana'
    ? ', and on Solana any classic SPL Token mint named by its exact `mint@decimals` reference through Jupiter (a token from FloFi\'s market data or a mint the user pasted; never a Token-2022 mint)' : '')),
    `any two tokens of the official catalog on ${names(swapLine)} (for example ${swapLine.map(network => `${examples(network)} on ${network.name}`).join('; ')})`];
  // BUILD AAVE-V3-EXPANSION-001: one list per Aave market (every registered reserve; live availability is checked at Simulate).
  const lending = new Map<NetworkIdentity, string[]>();
  for (const offer of lendingOffers().filter(offer => inScope(scope)(offer.network))) lending.set(offer.network, [...lending.get(offer.network) ?? [], offer.asset]);
  const pools = plain('add_liquidity').map(network => {
    const pool = network.chain.startsWith('solana:') ? { name: 'Orca', ...COPILOT_POOLS.ORCA,
      ...network.environment === 'MAINNET' ? { quote: 'USDC' } : {} } : { name: 'Uniswap v3', ...COPILOT_POOLS.UNISWAP_V3 };
    // BUILD-P1: the Solana mainnet pool also takes a percentage around its verified price (FloFi reads the pool and computes the bounds).
    const percent = network.environment === 'MAINNET' ? ', a percentage around the current pool price,' : '';
    return `${pool.name} ${join(tokensOf(network, 'add_liquidity'), '/')} on ${network.name} (price range in ${pool.quote} per ${pool.base}${percent} or ticks)`;
  });
  const catalogPools = `Uniswap v3 with any two catalog tokens on ${names(catalogLine('add_liquidity'))} (fee tier ${join(COPILOT_FEE_TIERS.map(String), 'or')} percent; full range, a price range, a percentage around the current pool price, or ticks)`;
  const composition = AUTHORING_CAPABILITIES.filter(capability => capability.action === 'lending_composition' && inScope(scope)(capability.network)).map(capability =>
    `Supply ${capability.asset} on Aave, then Borrow ${capability.asset}, then Swap the borrowed ${capability.asset} to ${capability.outputAsset}, on ${capability.network.name}`);
  return [
    'What Flofi supports (generated from Flofi\'s capability registry; anything else is UNSUPPORTED):',
    `- SWAP: ${swap.join('; ')}.`,
    `- TRANSFER: ETH or any official catalog token on ${names(scoped(scope, 'transfer').filter(network => network.chain.startsWith('eip155:') && network.copilot !== 'AVALANCHE'))}${whereAvalanche(', AVAX or any official catalog token on Avalanche').join('')}, to the connected wallet or an explicit 0x address. ` +
      (scope === 'ENGINEERING' ? `Solana: ${solanaTransferSymbols}; Solana Devnet: SOL or devUSDC.` : `Solana: ${solanaTransferSymbols}.`) +
      ' Solana transfers require an explicit recipient wallet public key in base58, kept case-sensitive. Never substitute the connected wallet.',
    noraBrsLine,
    `- BRIDGE (Cross-chain Router): ${join(bridgeOffers().filter(route => inScope(scope)(route.source) && inScope(scope)(route.destination)).map(routeText), 'or')}; optional LI.FI or Across preference and recipient.`,
    `- BRIDGE (universal Cross-chain Router): any asset Flofi knows, between any two of ${universalNames('EN')}${universalArrivals('EN')} (mainnets, real funds), including Solana in or out; ` +
      'put the source token in asset and the independently requested destination token in outputAsset (null only if unstated), and both networks. ' +
      'Recipient: an explicit 0x address for an EVM destination; for a Solana destination use the exact case-sensitive base58 public key if stated; null otherwise.',
    `- SUPPLY, BORROW, REPAY, WITHDRAW on Aave V3 (asset = one listed reserve of that network's market, by its symbol): ${[...lending].map(([network, assets]) => `${network.name}: ${assets.join(', ')}`).join('; ')}; nothing else. ` +
      `Native ETH is not a reserve (WETH is)${whereAvalanche(', nor is AVAX (WAVAX is)').join('')}. Availability (frozen, paused, caps, liquidity, collateral, health factor) is checked on chain at Simulate. ${lendingAmountScopeText('EN')}`,
    ...solanaLendingLine(scope),
    `- LIQUIDITY: ${[...pools, catalogPools].join('; ')}.`,
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: managing the owner's existing positions, from the runtime registries (catalog Uniswap v3 deployments, the Orca pool).
    `- POSITION (the user's existing liquidity positions, read and selected by FloFi from the connected wallets): list or inspect them, collect fees and owed tokens, ` +
      `remove part of the liquidity, exit (remove all) or close: ${positionNetworksText('EN')}. Each operation is only prepared for the owner's Review and wallet signature.`,
    '- AUTOMATION: SCHEDULED_DCA, PRICE_TRIGGER (USD below/above), DAILY_WATCH using the existing owner-confirmed Automation domain, for ETH, SOL, BTC or any token named by its exact network and address.',
    '- COMPOSITION: ordered sequences of the registered actions, including swaps, bridges, lending, transfers and liquidity. Each step uses its own verified runtime and fresh review; an earlier delivered token can fund a later step.',
    ...composition.length ? [`- Atomic engineering composition: ${join(composition, 'or')}.`] : [],
  ].join('\n');
}

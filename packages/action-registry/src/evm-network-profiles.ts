// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001: one public profile for each EVM mainnet FloFi reads or runs on. It gathers what the shared code asks of a network: who it is, its
 * coin, what prices it, where it is read, what its fees look like and which assets are pinned there. Chat, Portfolio, fees, reads and recovery take these from here, so none of them
 * keeps its own list of networks or assumes a coin.
 *
 * A profile grants nothing. Four questions stay apart, each with its own answer:
 *   who the network is      this profile
 *   what FloFi can run      `execution-capabilities.ts`, one certified row for each action and adapter (`network-capabilities.ts` reads it by network)
 *   what is switched on     each deployment's own gates (`server/catalog-networks.ts`), off by default
 *   what a wallet may do    the explicit lists of FloFi Wallet, delegation, paymaster, gasless and sponsorship, which never follow from a profile
 *
 * Public facts only. A key, a private endpoint or a credential is configuration of the deployment and never belongs here; the usual shapes of one are refused.
 */
import { evmNativeNetwork, whereAvalanche, type EvmNativeCoin } from '@defi-workflow-engine/workflow-contracts';
import { ARBITRUM_ONE, ARBITRUM_ONE_TRANSFER } from './arbitrum-chain.js';
import { AVALANCHE_C_CHAIN, AVALANCHE_C_CHAIN_TRANSFER } from './avalanche-chain.js';
import { ARBITRUM_BASE_ASSETS, AVALANCHE_BASE_ASSETS, BASE_BASE_ASSETS, ETHEREUM_BASE_ASSETS, ROBINHOOD_BASE_ASSETS, type AssetCatalog } from './asset-registry.js';
import { BASE_MAINNET, BASE_MAINNET_TRANSFER } from './base-chain.js';
import { ETHEREUM_MAINNET, ETHEREUM_MAINNET_TRANSFER } from './ethereum-chain.js';
import { ROBINHOOD_CHAIN_MAINNET, ROBINHOOD_MAINNET_TRANSFER } from './robinhood-chain.js';

/** The keys of the profiled mainnets, in the order a portfolio lists them. Adding one makes the compiler ask for its row wherever a network needs its own adapter. */
export type EvmNetworkKey = 'ethereum' | 'base' | 'arbitrum-one' | 'robinhood' | 'avalanche';
/** Avalanche only where the build registers it (`network-offer.ts` in workflow-contracts). */
export const EVM_NETWORK_KEYS: readonly EvmNetworkKey[] = Object.freeze<EvmNetworkKey[]>(['ethereum', 'base', 'arbitrum-one', 'robinhood', ...whereAvalanche('avalanche' as const)]);
/** How a network charges for posting to Ethereum: not at all (`L1`), beside the gas (`OP_STACK`), or inside it (`NITRO`). Another kind of network is a new value, handled where it matters. */
export type EvmFeeModel = 'L1' | 'OP_STACK' | 'NITRO';
export type EvmNetworkProfile = {
  /** Stable key, the same one the strategy schemas and stored records use. */ readonly key: string;
  readonly name: string; /** Other labels FloFi already shows or accepts for it. */ readonly aliases: readonly string[];
  readonly chain: string; readonly chainId: number; readonly chainHex: string; readonly environment: 'MAINNET';
  readonly native: EvmNativeCoin; /** The canonical wrapped form; null where none is verified. */ readonly wrappedNative: string | null;
  /** What prices it. `feed`: the USD feed the native coin follows, or null (then it has no USD value). `coinGecko`: its asset platform and native coin there. */
  readonly pricing: { readonly feed: string | null; readonly coinGecko: { readonly platform: string; readonly native: string } | null };
  /** `endpoint`: the public one. `configuration`: the name its deployment settings carry (`GRYLOO_<name>_RPC_URL`, …). `alchemy`: its subdomain there, for a deployment with a key. */
  readonly rpc: { readonly endpoint: string; readonly configuration: string; readonly alchemy: string | null };
  readonly explorer: string; readonly officialSource: string;
  /** `reserve`: the native coin a Max leaves for fees, in base units; null: none can be stated, so no Max is offered. */
  readonly fees: { readonly model: EvmFeeModel; readonly reserve: bigint | null };
  /** Blocks a mainnet result waits for before it is recorded. */ readonly confirmations: number;
  /** The code-pinned assets. The official catalog of the network is merged over them at run time. */ readonly assets: AssetCatalog;
};

const KEY = /^[a-z][a-z0-9-]{1,30}$/, CONFIGURATION = /^[A-Z][A-Z0-9_]{1,30}$/, SLUG = /^[a-z0-9][a-z0-9-]{0,60}$/, ADDRESS = /^0x[0-9a-f]{40}$/, SYMBOL = /^[A-Z][A-Z0-9]{1,11}$/;
/**
 * A public HTTPS address without anything that looks like a credential: a named host on the default port (never an address, a single label or an internal name), no user, query or fragment, and no
 * long opaque part in the host or the path. It catches the usual shapes of a private endpoint, not every one: the review of the profile is what decides.
 */
function publicUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value), labels = url.hostname.split('.'), opaque = (part: string) => /^[A-Za-z0-9_-]{16,}$/.test(part) && /[0-9]/.test(part) || /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+$/.test(part) || /^[A-Za-z0-9]{24,}$/.test(part);
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.search && !url.hash && labels.length > 1 && /^[a-z]{2,}$/.test(labels.at(-1)!)
    && !['local', 'localhost', 'internal', 'lan', 'home'].includes(labels.at(-1)!) && !labels.some(opaque) && !url.pathname.split('/').some(opaque);
}
const FIELDS = ['key', 'name', 'aliases', 'chain', 'chainId', 'chainHex', 'environment', 'native', 'wrappedNative', 'pricing', 'rpc', 'explorer', 'officialSource', 'fees', 'confirmations', 'assets'];
/** Checks one profile whole and freezes it; the first field that is wrong is named in the refusal. Unknown fields are refused, so nothing private can ride along. */
export function defineEvmNetworkProfile(input: EvmNetworkProfile): EvmNetworkProfile {
  const need = (field: string, valid: boolean) => { if (!valid) throw new Error(`EVM_NETWORK_PROFILE_INVALID:${field}`); };
  const only = (field: string, value: object, names: readonly string[]) => need(field, Object.keys(value).every(name => names.includes(name)));
  const { native, pricing, rpc, fees, assets } = input;
  for (const name of Object.keys(input)) need(name, FIELDS.includes(name));
  only('native', native, ['symbol', 'name', 'decimals', 'slip44']); only('pricing', pricing, ['feed', 'coinGecko']); only('rpc', rpc, ['endpoint', 'configuration', 'alchemy']); only('fees', fees, ['model', 'reserve']);
  need('key', KEY.test(input.key)); need('name', input.name.trim() === input.name && input.name.length > 1); need('aliases', input.aliases.every(alias => alias.trim() === alias && alias.length > 1));
  need('chainId', Number.isSafeInteger(input.chainId) && input.chainId > 0); need('chain', input.chain === `eip155:${input.chainId}`); need('chainHex', input.chainHex === `0x${input.chainId.toString(16)}`);
  need('environment', input.environment === 'MAINNET');
  need('native', SYMBOL.test(native.symbol) && native.name.length > 0 && Number.isInteger(native.decimals) && native.decimals >= 0 && native.decimals <= 36 && Number.isSafeInteger(native.slip44) && native.slip44 >= 0);
  need('pricing', (pricing.feed === null || SYMBOL.test(pricing.feed)) && (pricing.coinGecko === null || SLUG.test(pricing.coinGecko.platform) && SLUG.test(pricing.coinGecko.native)));
  need('rpc', publicUrl(rpc.endpoint) && CONFIGURATION.test(rpc.configuration) && (rpc.alchemy === null || SLUG.test(rpc.alchemy)));
  need('explorer', publicUrl(input.explorer)); need('officialSource', publicUrl(input.officialSource));
  need('fees', ['L1', 'OP_STACK', 'NITRO'].includes(fees.model) && (fees.reserve === null || fees.reserve > 0n)); need('confirmations', Number.isInteger(input.confirmations) && input.confirmations > 0);
  const coin = assets.assets.filter(asset => asset.assetClass === 'NATIVE'), wrapped = assets.assets.filter(asset => asset.assetClass === 'WRAPPED_NATIVE');
  need('assets', assets.chain === input.chain && assets.network === input.name && coin.length === 1 && coin[0]!.symbol === native.symbol && coin[0]!.decimals === native.decimals);
  need('wrappedNative', input.wrappedNative === null ? wrapped.length === 0 : ADDRESS.test(input.wrappedNative) && wrapped.length === 1 && wrapped[0]!.address === input.wrappedNative && wrapped[0]!.decimals === native.decimals);
  return Object.freeze({ ...input, aliases: Object.freeze([...input.aliases]), native: Object.freeze({ ...native }), rpc: Object.freeze({ ...rpc }), fees: Object.freeze({ ...fees }),
    pricing: Object.freeze({ feed: pricing.feed, coinGecko: pricing.coinGecko && Object.freeze({ ...pricing.coinGecko }) }) });
}
export type EvmNetworkRegistry = { readonly profiles: readonly EvmNetworkProfile[]; /** By CAIP-2 chain or chain id. */ readonly of: (chain: string | number | null | undefined) => EvmNetworkProfile | null;
  readonly named: (key: string | null | undefined) => EvmNetworkProfile | null };
/** One registry of validated profiles. A key, chain, name or setting used twice is refused, and so is one symbol for two different coins: a price or a sum would mix them. */
export function createEvmNetworkRegistry(input: readonly EvmNetworkProfile[]): EvmNetworkRegistry {
  const profiles = Object.freeze(input.map(defineEvmNetworkProfile));
  const once = (field: string, values: readonly string[]) => { if (new Set(values).size !== values.length) throw new Error(`EVM_NETWORK_REGISTRY_DUPLICATE:${field}`); };
  once('key', profiles.map(p => p.key)); once('chain', profiles.map(p => p.chain)); once('name', profiles.flatMap(p => [p.name, ...p.aliases])); once('configuration', profiles.map(p => p.rpc.configuration));
  for (const { native } of profiles) if (profiles.some(({ native: other }) => other.symbol === native.symbol && (other.slip44 !== native.slip44 || other.decimals !== native.decimals)))
    throw new Error('EVM_NETWORK_REGISTRY_DUPLICATE:native');
  return Object.freeze({ profiles, of: (chain: string | number | null | undefined) => profiles.find(p => p.chain === chain || p.chainId === chain) ?? null, named: (key: string | null | undefined) => profiles.find(p => p.key === key) ?? null });
}

const ETHER_FEED = 'ETH', ETHER_COIN = 'ethereum';
/** The coin and wrapped form of a registered chain, from the one table the workflow nodes read too. */
const nativeOf = (chain: string) => { const found = evmNativeNetwork(chain); if (!found) throw new Error('EVM_NETWORK_PROFILE_INVALID:native'); return { native: found.coin, wrappedNative: found.wrapped }; };
/**
 * The EVM mainnets FloFi knows, in the order a portfolio lists them. CoinGecko's platforms as its own `/asset_platforms` lists them (read 2026-12-07). The reserves are above a
 * normal fee on purpose: 0.01 ETH covers an approval and a swap on Ethereum at a busy base fee, and 0.0005 ETH does on the others.
 */
const PROFILES: Readonly<Record<EvmNetworkKey, () => EvmNetworkProfile>> = {
  ethereum: () => ({ key: 'ethereum', name: ETHEREUM_MAINNET.name, aliases: ['Ethereum (1)', 'Ethereum Mainnet', 'Ethereum Mainnet (1)'], chain: ETHEREUM_MAINNET.chain, chainId: ETHEREUM_MAINNET.chainId, chainHex: ETHEREUM_MAINNET.chainHex,
    environment: 'MAINNET', ...nativeOf(ETHEREUM_MAINNET.chain), pricing: { feed: ETHER_FEED, coinGecko: { platform: 'ethereum', native: ETHER_COIN } },
    rpc: { endpoint: ETHEREUM_MAINNET.rpc, configuration: 'ETHEREUM', alchemy: 'eth-mainnet' }, explorer: ETHEREUM_MAINNET.explorer, officialSource: ETHEREUM_MAINNET.officialSource,
    fees: { model: 'L1', reserve: 10_000_000_000_000_000n }, confirmations: ETHEREUM_MAINNET_TRANSFER.minimumConfirmations, assets: ETHEREUM_BASE_ASSETS }),
  base: () => ({ key: 'base', name: BASE_MAINNET.name, aliases: ['Base (8453)'], chain: BASE_MAINNET.chain, chainId: BASE_MAINNET.chainId, chainHex: BASE_MAINNET.chainHex,
    environment: 'MAINNET', ...nativeOf(BASE_MAINNET.chain), pricing: { feed: ETHER_FEED, coinGecko: { platform: 'base', native: ETHER_COIN } },
    rpc: { endpoint: BASE_MAINNET.rpc, configuration: 'BASE', alchemy: 'base-mainnet' }, explorer: BASE_MAINNET.explorer, officialSource: BASE_MAINNET.officialSource,
    fees: { model: 'OP_STACK', reserve: 500_000_000_000_000n }, confirmations: BASE_MAINNET_TRANSFER.minimumConfirmations, assets: BASE_BASE_ASSETS }),
  'arbitrum-one': () => ({ key: 'arbitrum-one', name: ARBITRUM_ONE.name, aliases: ['Arbitrum', 'Arbitrum (42161)', 'ARB network', 'ARB rede'], chain: ARBITRUM_ONE.chain, chainId: ARBITRUM_ONE.chainId, chainHex: ARBITRUM_ONE.chainHex,
    environment: 'MAINNET', ...nativeOf(ARBITRUM_ONE.chain), pricing: { feed: ETHER_FEED, coinGecko: { platform: 'arbitrum-one', native: ETHER_COIN } },
    rpc: { endpoint: ARBITRUM_ONE.rpc, configuration: 'ARBITRUM', alchemy: 'arb-mainnet' }, explorer: ARBITRUM_ONE.explorer, officialSource: ARBITRUM_ONE.officialSource,
    fees: { model: 'NITRO', reserve: 500_000_000_000_000n }, confirmations: ARBITRUM_ONE_TRANSFER.minimumConfirmations, assets: ARBITRUM_BASE_ASSETS }),
  robinhood: () => ({ key: 'robinhood', name: ROBINHOOD_CHAIN_MAINNET.name, aliases: ['Robinhood', 'Robinhood Chain (4663)'], chain: ROBINHOOD_CHAIN_MAINNET.chain, chainId: ROBINHOOD_CHAIN_MAINNET.chainId, chainHex: ROBINHOOD_CHAIN_MAINNET.chainHex,
    environment: 'MAINNET', ...nativeOf(ROBINHOOD_CHAIN_MAINNET.chain), pricing: { feed: ETHER_FEED, coinGecko: { platform: 'robinhood', native: ETHER_COIN } },
    rpc: { endpoint: ROBINHOOD_CHAIN_MAINNET.rpc, configuration: 'ROBINHOOD', alchemy: null }, explorer: ROBINHOOD_CHAIN_MAINNET.explorer, officialSource: ROBINHOOD_CHAIN_MAINNET.officialSource,
    fees: { model: 'NITRO', reserve: 500_000_000_000_000n }, confirmations: ROBINHOOD_MAINNET_TRANSFER.minimumConfirmations, assets: ROBINHOOD_BASE_ASSETS }),
  // BUILD-FLOFI-AVALANCHE-001. The reserve is for AVAX: an approval and a swap (about 0.45M gas) at 110 gwei, five times the base fee read on 2027-01-01. No CoinGecko ids: its shared monthly
  // quota is not spent on a network that is still off, so a token without a feed there has no dollar value.
  avalanche: () => ({ key: 'avalanche', name: AVALANCHE_C_CHAIN.name, aliases: ['Avalanche C-Chain', 'Avalanche (43114)'], chain: AVALANCHE_C_CHAIN.chain, chainId: AVALANCHE_C_CHAIN.chainId, chainHex: AVALANCHE_C_CHAIN.chainHex,
    environment: 'MAINNET', ...nativeOf(AVALANCHE_C_CHAIN.chain), pricing: { feed: 'AVAX', coinGecko: null },
    rpc: { endpoint: AVALANCHE_C_CHAIN.rpc, configuration: 'AVALANCHE', alchemy: 'avax-mainnet' }, explorer: AVALANCHE_C_CHAIN.explorer, officialSource: AVALANCHE_C_CHAIN.officialSource,
    fees: { model: 'L1', reserve: 50_000_000_000_000_000n }, confirmations: AVALANCHE_C_CHAIN_TRANSFER.minimumConfirmations, assets: AVALANCHE_BASE_ASSETS }),
};
export const EVM_NETWORKS: EvmNetworkRegistry = createEvmNetworkRegistry(EVM_NETWORK_KEYS.map(key => PROFILES[key]()));

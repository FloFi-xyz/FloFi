// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001: identities of the universal Cross-chain Router — the five FloFi mainnets, their ecosystems,
 * address formats and provider chain identifiers. Dependency-free so schema validation can use it.
 *
 * Provider chain identifiers were read from each provider's own chain list on 2026-10-25: LI.FI `/v1/chains` (Solana
 * 1151111081099710), Relay `/chains` (Solana 792703809, slugs `solana`/`base`/`arbitrum`/`ethereum`/`robinhood`), Mayan
 * `sia.mayan.finance/v6/init` (`solana`/`base`/`arbitrum`/`ethereum`; no Robinhood Chain), Across `available-routes`
 * (EVM only; no Solana route).
 *
 * BTC-NATIVE-001: Bitcoin Mainnet (`bip122:000000000019d6689c085ae165831e93`, CAIP-2): native BTC (8 decimals) delivered to an explicit Bitcoin
 * address. Relay `/chains` lists it as chain 8253038 (`bitcoin`, vm `bvm`, native currency sentinel `bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8`,
 * protocol v2 depository `bc1qzmtn0q92ayejt2hpffvlktcpmyy7vvsd06sefu`); LI.FI as 20000000000001. It has no tokens.
 * BUILD-BITCOIN-CROSSCHAIN-004: Bitcoin is also a SOURCE of native BTC, through Relay only, from an owner-proven P2WPKH wallet that signs a PSBT FloFi
 * builds itself (`UNIVERSAL_BITCOIN_ORIGIN_DESTINATIONS`). It is not one of the five account networks (`UNIVERSAL_SOURCE_NETWORK_KEYS`).
 */
import { parseBitcoinAddress } from './bitcoin-address.js';
import { evmNativeAsset } from './evm-native.js';
import { AVALANCHE_REGISTERED } from './network-offer.js';
export * from './bitcoin-address.js';
export const UNIVERSAL_ROUTER_ADAPTER = Object.freeze({ id: 'flofi.router.universal', version: '1.0.0' } as const);
export const UNIVERSAL_ROUTER_CAPABILITY = 'bridge.universal-route';
/** Routing providers the universal router asks for routes. Order in the IR is the owner's preference (used by `PREFERENCE_ORDER`). */
/**
 * BUILD-NORA-002: `layerzero` — LayerZero V2 OFT, the token issuer's own burn/mint messaging. FloFi executes it only for the verified canonical BRS
 * deployments (`nora-brs-oft.ts` in action-registry); every other asset or network is answered as not executable, never quoted.
 */
export const UNIVERSAL_ROUTING_PROVIDERS = Object.freeze(['relay', 'lifi', 'mayan', 'across', 'layerzero'] as const);
export type UniversalRoutingProvider = typeof UNIVERSAL_ROUTING_PROVIDERS[number];
/** `BEST_MINIMUM_OUTPUT`: the executable route with the highest guaranteed minimum output. `PREFERENCE_ORDER`: the first executable provider in order. */
export const UNIVERSAL_ROUTE_SELECTIONS = Object.freeze(['BEST_MINIMUM_OUTPUT', 'PREFERENCE_ORDER'] as const);
export type UniversalRouteSelection = typeof UNIVERSAL_ROUTE_SELECTIONS[number];
export const UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS = 500;

export type UniversalEcosystem = 'EVM' | 'SOLANA' | 'BITCOIN';
export type UniversalNetworkKey = 'solana' | 'base' | 'arbitrum-one' | 'ethereum' | 'robinhood' | 'bitcoin' | 'avalanche';
/** The five account networks: EVM and Solana bridge sources and destinations. Bitcoin is a source of its own kind, and Avalanche C-Chain is only a destination. */
export type UniversalSourceNetworkKey = Exclude<UniversalNetworkKey, 'bitcoin' | 'avalanche'>;
export type UniversalNetwork = {
  readonly key: UniversalNetworkKey; readonly name: string; readonly chain: string; readonly ecosystem: UniversalEcosystem;
  /** EVM chain id; null on Solana and Bitcoin. */ readonly evmChainId: number | null;
  /** The coin its fees are paid in: `SOL`, `BTC`, or an EVM network's own (`evm-native.ts`). */ readonly native: { readonly nativeId: string; readonly symbol: string; readonly decimals: number };
  /** Whether the network can fund a bridge. BUILD-BITCOIN-CROSSCHAIN-004: true on Bitcoin too (native BTC through Relay; no tokens). */ readonly source: boolean;
  readonly explorer: string;
  readonly providers: { readonly relay: { readonly chainId: number; readonly slug: string }; readonly lifi: { readonly chainId: number };
    readonly mayan: string | null; readonly across: number | null;
    /** BUILD-NORA-002: the LayerZero V2 endpoint id (`eid()` of the chain's EndpointV2), only where a verified OFT deployment is registered. */
    readonly layerzero: number | null };
};
export const SOLANA_MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
/** BTC-NATIVE-001: Bitcoin Mainnet, CAIP-2 `bip122:<first 16 bytes of the genesis block hash>`. */
export const BITCOIN_MAINNET = 'bip122:000000000019d6689c085ae165831e93';
const evmNative = (chain: string) => { const { nativeId, decimals } = evmNativeAsset(chain); return Object.freeze({ nativeId, symbol: nativeId, decimals }); };
export const UNIVERSAL_NETWORKS: Readonly<Record<UniversalNetworkKey, UniversalNetwork>> = Object.freeze({
  solana: Object.freeze({ key: 'solana', name: 'Solana', chain: SOLANA_MAINNET, ecosystem: 'SOLANA', source: true, evmChainId: null,
    native: Object.freeze({ nativeId: 'SOL', symbol: 'SOL', decimals: 9 }), explorer: 'https://solscan.io/',
    providers: Object.freeze({ relay: Object.freeze({ chainId: 792703809, slug: 'solana' }), lifi: Object.freeze({ chainId: 1151111081099710 }), mayan: 'solana', across: null, layerzero: 30168 }) }),
  base: Object.freeze({ key: 'base', name: 'Base', chain: 'eip155:8453', ecosystem: 'EVM', source: true, evmChainId: 8453,
    native: evmNative('eip155:8453'), explorer: 'https://basescan.org/',
    providers: Object.freeze({ relay: Object.freeze({ chainId: 8453, slug: 'base' }), lifi: Object.freeze({ chainId: 8453 }), mayan: 'base', across: 8453, layerzero: 30184 }) }),
  'arbitrum-one': Object.freeze({ key: 'arbitrum-one', name: 'Arbitrum One', chain: 'eip155:42161', ecosystem: 'EVM', source: true, evmChainId: 42161,
    native: evmNative('eip155:42161'), explorer: 'https://arbiscan.io/',
    providers: Object.freeze({ relay: Object.freeze({ chainId: 42161, slug: 'arbitrum' }), lifi: Object.freeze({ chainId: 42161 }), mayan: 'arbitrum', across: 42161, layerzero: null }) }),
  ethereum: Object.freeze({ key: 'ethereum', name: 'Ethereum', chain: 'eip155:1', ecosystem: 'EVM', source: true, evmChainId: 1,
    native: evmNative('eip155:1'), explorer: 'https://etherscan.io/',
    providers: Object.freeze({ relay: Object.freeze({ chainId: 1, slug: 'ethereum' }), lifi: Object.freeze({ chainId: 1 }), mayan: 'ethereum', across: 1, layerzero: 30101 }) }),
  robinhood: Object.freeze({ key: 'robinhood', name: 'Robinhood Chain', chain: 'eip155:4663', ecosystem: 'EVM', source: true, evmChainId: 4663,
    native: evmNative('eip155:4663'), explorer: 'https://robinhoodchain.blockscout.com/',
    providers: Object.freeze({ relay: Object.freeze({ chainId: 4663, slug: 'robinhood' }), lifi: Object.freeze({ chainId: 4663 }), mayan: null, across: 4663, layerzero: null }) }),
  bitcoin: Object.freeze({ key: 'bitcoin', name: 'Bitcoin', chain: BITCOIN_MAINNET, ecosystem: 'BITCOIN', source: true, evmChainId: null,
    native: Object.freeze({ nativeId: 'BTC', symbol: 'BTC', decimals: 8 }), explorer: 'https://mempool.space/',
    providers: Object.freeze({ relay: Object.freeze({ chainId: 8253038, slug: 'bitcoin' }), lifi: Object.freeze({ chainId: 20000000000001 }), mayan: null, across: null, layerzero: null }) }),
  // BUILD-FLOFI-AVALANCHE-001: a destination only (`source: false`). A bridge that starts on a network is simulated whole with `eth_simulateV1`, which no Avalanche endpoint read had on 2027-01-01.
  // Ids from Relay `/chains` the same day. What can arrive there is `UNIVERSAL_DESTINATION_TOKENS`. Absent where the network is not registered (`network-offer.ts`).
  ...(AVALANCHE_REGISTERED ? { avalanche: Object.freeze({ key: 'avalanche', name: 'Avalanche', chain: 'eip155:43114', ecosystem: 'EVM', source: false, evmChainId: 43114,
    native: evmNative('eip155:43114'), explorer: 'https://snowtrace.io/',
    providers: Object.freeze({ relay: Object.freeze({ chainId: 43114, slug: 'avalanche' }), lifi: Object.freeze({ chainId: 43114 }), mayan: null, across: null, layerzero: null }) }) } : {}) as { avalanche: UniversalNetwork },
});
/**
 * BUILD-FLOFI-AVALANCHE-001: the only assets a bridge may deliver on a network that has such a list; a network without one takes any asset its provider quotes, as before. On Avalanche C-Chain it is
 * Circle's USDC, one of the two assets Relay marks as bridged there: its delivery is proven by the receipt alone. Native AVAX is quoted and marked as not bridged, and a fill of it
 * that goes through a contract needs a transaction trace, which the public endpoints do not serve.
 */
export const UNIVERSAL_DESTINATION_TOKENS: Readonly<Partial<Record<UniversalNetworkKey, readonly string[]>>> = Object.freeze({ avalanche: Object.freeze(['0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e']) });
/** Whether a bridge may deliver `asset` on `network`. `null` is the native coin. */
export const universalDestinationAccepts = (network: UniversalNetworkKey, asset: string | null): boolean => {
  const only = UNIVERSAL_DESTINATION_TOKENS[network];
  return only === undefined || asset !== null && only.includes(asset.toLowerCase());
};
export const UNIVERSAL_NETWORK_KEYS = Object.freeze(Object.keys(UNIVERSAL_NETWORKS) as UniversalNetworkKey[]);
export const universalNetworkOfChain = (chain: string): UniversalNetwork | null =>
  Object.values(UNIVERSAL_NETWORKS).find(network => network.chain === chain) ?? null;
/** The five account networks (EVM and Solana). Bitcoin is a source of its own kind (`UNIVERSAL_BITCOIN_ORIGIN_DESTINATIONS`). */
export const UNIVERSAL_SOURCE_NETWORK_KEYS = Object.freeze(UNIVERSAL_NETWORK_KEYS.filter(key => UNIVERSAL_NETWORKS[key].ecosystem !== 'BITCOIN' && UNIVERSAL_NETWORKS[key].source) as UniversalSourceNetworkKey[]);
/**
 * Whether a network funds a Universal Router run from an account wallet (EVM or Solana). Bitcoin is a source of its own kind: a Bitcoin-origin bridge
 * is coordinated with the native BTC transfer engine (BUILD-BITCOIN-CROSSCHAIN-004), never authored as an account-wallet universal bridge.
 */
export const isUniversalAccountSource = (key: string): key is UniversalSourceNetworkKey => (UNIVERSAL_SOURCE_NETWORK_KEYS as readonly string[]).includes(key);
/**
 * BUILD-BITCOIN-CROSSCHAIN-004: the destinations of a native BTC source, every account network. Relay quoted all of them read-only on 2026-12-17
 * (ETH and USDC on Ethereum and Base; ETH, USDC and USDT on Arbitrum One; SOL, USDC and USDT on Solana; ETH and USDG on Robinhood Chain).
 */
export const UNIVERSAL_BITCOIN_ORIGIN_DESTINATIONS: readonly UniversalSourceNetworkKey[] = UNIVERSAL_SOURCE_NETWORK_KEYS;
/** A destination asset of a native BTC source: what Relay quoted (contract or mint as Relay names it, on-chain decimals). */
export type BitcoinOriginOutput = { readonly symbol: 'ETH' | 'SOL' | 'USDC' | 'USDT' | 'USDG'; readonly kind: 'NATIVE' | 'TOKEN'; readonly address: string | null;
  readonly decimals: number };
const out = (symbol: BitcoinOriginOutput['symbol'], decimals: number, address: string | null = null): BitcoinOriginOutput =>
  Object.freeze({ symbol, kind: address === null ? 'NATIVE' : 'TOKEN', address, decimals });
/**
 * BUILD-BITCOIN-CROSSCHAIN-004: the verified Bitcoin-origin route matrix (Relay `/quote/v2`, 100000 sats, every pair quoted with a PSBT deposit step,
 * 2026-12-17). Nothing outside it is offered: an unlisted pair is unsupported, never guessed.
 */
export const BITCOIN_ORIGIN_RELAY_OUTPUTS: Readonly<Record<UniversalSourceNetworkKey, readonly BitcoinOriginOutput[]>> = Object.freeze({
  ethereum: Object.freeze([out('ETH', 18), out('USDC', 6, '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48')]),
  base: Object.freeze([out('ETH', 18), out('USDC', 6, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913')]),
  'arbitrum-one': Object.freeze([out('ETH', 18), out('USDC', 6, '0xaf88d065e77c8cc2239327c5edb3a432268e5831'), out('USDT', 6, '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9')]),
  solana: Object.freeze([out('SOL', 9), out('USDC', 6, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'), out('USDT', 6, 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB')]),
  robinhood: Object.freeze([out('ETH', 18), out('USDG', 6, '0x5fc5360d0400a0fd4f2af552add042d716f1d168')]),
});
/** The verified output of a native BTC route to `destination` matching `asset` (NATIVE, or the token's address), or null when unsupported. */
export function bitcoinOriginOutput(destination: string, asset: { readonly kind: 'NATIVE' | 'TOKEN'; readonly address?: string | null }): BitcoinOriginOutput | null {
  const outputs = (BITCOIN_ORIGIN_RELAY_OUTPUTS as Readonly<Record<string, readonly BitcoinOriginOutput[]>>)[destination];
  if (!outputs || !Object.hasOwn(BITCOIN_ORIGIN_RELAY_OUTPUTS, destination)) return null;
  const address = typeof asset.address === 'string' ? asset.address : null;
  return outputs.find(o => asset.kind === 'NATIVE' ? o.kind === 'NATIVE'
    : o.kind === 'TOKEN' && address !== null && (o.address === address || /^0x/.test(o.address!) && o.address === address.toLowerCase())) ?? null;
}
/** Relay protocol v2's Bitcoin depository (`/chains`, `protocol.v2.depository` of chain 8253038, read 2026-12-17): an MPC-held P2WPKH address. */
export const RELAY_BITCOIN_DEPOSITORY = 'bc1qzmtn0q92ayejt2hpffvlktcpmyy7vvsd06sefu';
/** Every directed combination of two distinct networks between the five account networks (20). Bitcoin destinations are listed apart. */
export const UNIVERSAL_DIRECTED_PAIRS: readonly { readonly source: UniversalSourceNetworkKey; readonly destination: UniversalSourceNetworkKey }[] = Object.freeze(
  UNIVERSAL_SOURCE_NETWORK_KEYS.flatMap(source => UNIVERSAL_SOURCE_NETWORK_KEYS.filter(destination => destination !== source).map(destination => Object.freeze({ source, destination }))));

/**
 * Fixed public quote subjects: the addresses FloFi asks providers to quote for before a wallet is connected, and the read-only preview
 * recipient of a Solana ⇄ EVM bridge. Never an owner, a recipient of real funds or an authorization (the Review always re-quotes for the
 * real owner and recipient). Both are nothing-up-my-sleeve values, so nobody is known to hold a key: EVM = the first 20 bytes of
 * sha256("flofi.universal-router.public-quote-subject.evm.v1"); Solana = sha256("flofi.universal-router.public-quote-subject.solana.v1:0"),
 * a valid Ed25519 point. Ordinary addresses on purpose: Relay replaces a burn address such as 0x…dead with its own recipient and refund
 * address, which FloFi's order verifier then (correctly) refuses, hiding the provider's real availability before a wallet connects.
 */
/** BTC-NATIVE-001: BITCOIN = the P2WPKH address of the first 20 bytes of sha256("flofi.bitcoin.public-quote-subject.p2wpkh.v1"); never a recipient. */
export const UNIVERSAL_QUOTE_SUBJECTS = Object.freeze({ EVM: '0x7e63d8d571a4793941b903ce2f445dcfb1f1090e', SOLANA: 'htEfnEL8TnmfY5huT9CdJhnRN4ze8T5brBunyuP6xXL',
  BITCOIN: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq' } as const);
export function isUniversalQuoteSubject(value: unknown): boolean {
  return typeof value === 'string' && (value === UNIVERSAL_QUOTE_SUBJECTS.SOLANA || value.toLowerCase() === UNIVERSAL_QUOTE_SUBJECTS.EVM ||
    value.toLowerCase() === UNIVERSAL_QUOTE_SUBJECTS.BITCOIN);
}

// --- addresses -------------------------------------------------------------------------------------------------------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** Strict base58 decode (no checksum); null when the text is not canonical base58. */
export function base58Bytes(text: string): Uint8Array | null {
  if (typeof text !== 'string' || text.length === 0 || text.length > 64) return null;
  let n = 0n;
  for (const char of text) { const digit = B58.indexOf(char); if (digit < 0) return null; n = n * 58n + BigInt(digit); }
  const body: number[] = [];
  while (n > 0n) { body.unshift(Number(n % 256n)); n /= 256n; }
  let zeros = 0;
  for (const char of text) { if (char !== '1') break; zeros++; }
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...body]);
}
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const EVM_ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const SOLANA_SYSTEM_PROGRAM = '11111111111111111111111111111111';
/** A Solana public key: canonical base58 of exactly 32 bytes. */
export function isSolanaPublicKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  const bytes = base58Bytes(value);
  return bytes !== null && bytes.length === 32;
}
/**
 * The canonical form of an account address on a network's ecosystem (EVM lowercase hex; Solana exact base58), or throws.
 * The zero address and the System Program id are never accounts that can hold delivered funds.
 */
export function canonicalUniversalAddress(network: UniversalNetwork, value: unknown, code = 'UNIVERSAL_ADDRESS_INVALID'): string {
  // BTC-NATIVE-001: a Bitcoin Mainnet address in its canonical form (see bitcoin-address.ts for the accepted types).
  if (network.ecosystem === 'BITCOIN') return parseBitcoinAddress(value)?.address ?? (() => { throw new Error(code); })();
  if (network.ecosystem === 'EVM') {
    if (typeof value !== 'string' || !EVM_ADDRESS.test(value) || value.toLowerCase() === EVM_ZERO_ADDRESS) throw new Error(code);
    return value.toLowerCase();
  }
  if (!isSolanaPublicKey(value) || value === SOLANA_SYSTEM_PROGRAM) throw new Error(code);
  return value;
}
/** A token contract (EVM) or mint (Solana) address on a network, canonical form, or throws. */
export function canonicalUniversalToken(network: UniversalNetwork, value: unknown, code = 'UNIVERSAL_TOKEN_INVALID'): string {
  // Bitcoin has no tokens: only its native coin can be delivered there.
  if (network.ecosystem === 'BITCOIN') throw new Error(code);
  return canonicalUniversalAddress(network, value, code);
}

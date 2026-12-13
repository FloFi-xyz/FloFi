// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-001 — the typed contracts of CoinGecko's onchain (GeckoTerminal) market data and the rules that read its answers: trending pools of a
 * network, one token's market data, one token's metadata. Read by the server (`server/coingecko-onchain.ts`); informational only: no quote,
 * simulation, review, signature or execution reads these values, and a reference price here never stands in for an executable quote. This
 * module holds no key and no endpoint, so the browser may import it.
 *
 * - A token is named by its canonical identity (network and address), never by its symbol: two tokens with the same symbol stay two tokens.
 *   An answer about another address than the one asked is refused, not substituted.
 * - A missing, malformed or negative figure is null; a figure CoinGecko states as zero stays 0.
 * - Pool figures (a pool's price, liquidity, volume, price change) and token figures (a token's price, FDV, market cap, reserve across its
 *   pools, 24h volume) are kept apart: CoinGecko states price changes per pool only.
 * - Networks are a registry: Solana Mainnet is the first entry, another network is one more entry with its own address rule.
 */
import { ARBITRUM_ONE, BASE_MAINNET, ETHEREUM_MAINNET, ROBINHOOD_CHAIN_MAINNET, SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';

export type OnchainNetwork = {
  /** FloFi's canonical chain id (CAIP-2). */
  readonly chain: string;
  /** CoinGecko's onchain network id (`/onchain/networks`). */
  readonly network: string;
  readonly address: RegExp;
  /** Whether addresses keep their case (Solana's base58) or are compared in lower case (EVM hex). */
  readonly caseSensitive: boolean;
};

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
// CoinGecko onchain IDs differ from asset platform IDs (notably eth and arbitrum).
const evm = ({ chain }: { chain: string }, network: string): OnchainNetwork =>
  Object.freeze({ chain, network, address: /^0x[0-9a-fA-F]{40}$/, caseSensitive: false });
export const ONCHAIN_NETWORKS: Readonly<Record<string, OnchainNetwork>> = Object.freeze({
  [SOLANA_MAINNET_CHAIN]: Object.freeze({ chain: SOLANA_MAINNET_CHAIN, network: 'solana', address: SOLANA_ADDRESS, caseSensitive: true }),
  [BASE_MAINNET.chain]: evm(BASE_MAINNET, 'base'),
  [ETHEREUM_MAINNET.chain]: evm(ETHEREUM_MAINNET, 'eth'),
  [ARBITRUM_ONE.chain]: evm(ARBITRUM_ONE, 'arbitrum'),
  [ROBINHOOD_CHAIN_MAINNET.chain]: evm(ROBINHOOD_CHAIN_MAINNET, 'robinhood'),
});

export const TRENDING_DURATIONS = ['5m', '1h', '6h', '24h'] as const;
export type TrendingDuration = (typeof TRENDING_DURATIONS)[number];
/** CoinGecko pages trending pools 20 at a time; pages beyond 10 need its Analyst plan or above, so they are not asked. */
export const TRENDING_MAX_PAGE = 10;
export const ONCHAIN_WINDOWS = ['m5', 'm15', 'm30', 'h1', 'h6', 'h24'] as const;
export type OnchainWindow = (typeof ONCHAIN_WINDOWS)[number];
export type Windowed = Readonly<Record<OnchainWindow, number | null>>;
/** CG-003: a pool's transaction counts over one window (CoinGecko's `transactions`); null where not stated. */
export type TransactionCounts = { readonly buys: number | null; readonly sells: number | null; readonly buyers: number | null; readonly sellers: number | null };

export type OnchainTokenIdentity = { readonly chain: string; readonly network: string; readonly address: string };
export type OnchainToken = OnchainTokenIdentity & {
  readonly name: string | null; readonly symbol: string | null; readonly decimals: number | null;
  /** CoinGecko's coin id when it maps the token to a coin, else null. */
  readonly coinGeckoCoinId: string | null;
};
export type OnchainDex = { readonly id: string; readonly name: string | null };
/** Pool-level figures: they describe this pool, not the token across its pools. */
export type OnchainPool = {
  readonly chain: string; readonly network: string; readonly address: string; readonly name: string | null;
  readonly dex: OnchainDex | null;
  /** The pool's tokens, by address; name and symbol only when CoinGecko stated them for that exact address. */
  readonly baseToken: OnchainToken | null; readonly quoteToken: OnchainToken | null;
  readonly baseTokenPriceUsd: number | null; readonly quoteTokenPriceUsd: number | null;
  /** The pool's reserve (liquidity) in USD. */
  readonly liquidityUsd: number | null;
  readonly fdvUsd: number | null;
  /** Null when CoinGecko has not verified the token's market cap (it does not substitute FDV). */
  readonly marketCapUsd: number | null;
  readonly priceChangePercentage: Windowed; readonly volumeUsd: Windowed;
  /** CG-003: transaction counts per window, null for a window CoinGecko did not state. */
  readonly transactions: Readonly<Record<OnchainWindow, TransactionCounts | null>>;
  readonly createdAt: string | null;
};
/** One page of a pool list (trending, new, search, megafilter). */
export type OnchainPoolPage = {
  readonly chain: string; readonly network: string; readonly page: number;
  readonly pools: readonly OnchainPool[];
  /** Entries CoinGecko sent that failed validation and were left out. */
  readonly omitted: number;
};
export type OnchainPoolList = OnchainPoolPage & { readonly duration: TrendingDuration };
/** CoinGecko returns up to this many pools per page of a pool list. */
export const POOLS_PER_PAGE = 20;
/** Token-level figures, plus the token's most liquid pools with their own pool-level figures. */
export type OnchainTokenMarket = {
  readonly token: OnchainToken;
  readonly priceUsd: number | null; readonly fdvUsd: number | null; readonly marketCapUsd: number | null;
  /** The token's own reserve across all its pools, in USD (not both sides of its pairs). */
  readonly totalReserveUsd: number | null;
  readonly volume24hUsd: number | null;
  readonly topPools: readonly OnchainPool[];
};
/** Token metadata. CoinGecko leaves it unvetted unless the token is GT Verified (`verified`) or reviewed by CoinGecko. */
export type OnchainTokenMetadata = {
  readonly token: OnchainToken;
  readonly imageUrl: string | null; readonly websites: readonly string[]; readonly description: string | null;
  readonly twitterHandle: string | null; readonly telegramHandle: string | null; readonly discordUrl: string | null;
  readonly categories: readonly string[];
  readonly gtScore: number | null; readonly verified: boolean | null;
  /** Solana: whether the mint still has a mint or freeze authority (CoinGecko's `yes`/`no`); null when not stated. */
  readonly mintAuthority: boolean | null; readonly freezeAuthority: boolean | null;
  readonly holdersCount: number | null;
  /**
   * CG-003: CoinGecko's share of total supply per holder-rank bucket (Solana: `top_10`, `11_20`, `21_40`, `rest`; other networks
   * `top_10`, `11_30`, `31_50`, `rest`), all wallet types included (exchanges, pools, treasuries); null when not stated. Beta data.
   */
  readonly holderDistribution: readonly { readonly bucket: string; readonly percentage: number | null }[] | null;
  readonly holdersUpdatedAt: string | null;
  /** CG-003: CoinGecko's honeypot flag (`yes`, `no`, `unknown`), as stated; not supported on every network. */
  readonly honeypot: 'yes' | 'no' | 'unknown' | null;
  readonly developerAddress: string | null; readonly developerHoldingPercentage: number | null;
  /** CG-003: GT Score components as CoinGecko states them (0 to 100). */
  readonly gtScoreDetails: Readonly<Record<'pool' | 'transaction' | 'creation' | 'info' | 'holders', number | null>> | null;
  /** CG-003: launchpad (bonding curve) status, present for launchpad tokens. */
  readonly launchpad: { readonly graduationPercentage: number | null; readonly completed: boolean | null } | null;
};

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const DECIMAL = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
/** A number CoinGecko sent as a JSON number or a decimal string; anything else is null. */
function decimal(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && DECIMAL.test(value) ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}
const usd = (value: unknown): number | null => { const parsed = decimal(value); return parsed !== null && parsed >= 0 ? parsed : null; };
/** Whether the text holds a control character (tab, line feed and carriage return are allowed in multi-line text). */
const controlled = (value: string, multiline: boolean) => [...value].some(char => {
  const code = char.charCodeAt(0);
  return (code < 0x20 || code === 0x7f) && !(multiline && (code === 0x09 || code === 0x0a || code === 0x0d));
});
const text = (value: unknown, max: number, multiline = false): string | null =>
  typeof value === 'string' && value.trim() && value.length <= max && !controlled(value, multiline) ? value.trim() : null;
const SLUG = /^[a-z0-9][a-z0-9_.-]{0,99}$/i;
const slug = (value: unknown): string | null => typeof value === 'string' && SLUG.test(value) ? value : null;
const httpsUrl = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? value : null; } catch { return null; }
};
const isoDate = (value: unknown): string | null =>
  typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : null;
const windowed = (value: unknown, parse: (value: unknown) => number | null): Windowed => {
  const source = record(value);
  return Object.fromEntries(ONCHAIN_WINDOWS.map(window => [window, parse(source?.[window])])) as Windowed;
};
const yesNo = (value: unknown): boolean | null => value === 'yes' ? true : value === 'no' ? false : null;
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const percentage = (value: unknown): number | null => { const parsed = decimal(value); return parsed !== null && parsed >= 0 && parsed <= 100 ? parsed : null; };
function transactionsOf(value: unknown): Record<OnchainWindow, TransactionCounts | null> {
  const source = record(value);
  return Object.fromEntries(ONCHAIN_WINDOWS.map(window => {
    const counts = record(source?.[window]);
    return [window, counts ? { buys: count(counts.buys), sells: count(counts.sells), buyers: count(counts.buyers), sellers: count(counts.sellers) } : null];
  })) as Record<OnchainWindow, TransactionCounts | null>;
}

export const onchainNetwork = (chain: unknown): OnchainNetwork | null =>
  typeof chain === 'string' && Object.hasOwn(ONCHAIN_NETWORKS, chain) ? ONCHAIN_NETWORKS[chain]! : null;
/** The address in the network's canonical form, or null when it is not one. */
export function onchainAddress(network: OnchainNetwork, value: unknown): string | null {
  if (typeof value !== 'string' || !network.address.test(value)) return null;
  // The zero address is no ERC-20 (a Uniswap v4 pool's native side): never a token identity.
  if (!network.caseSensitive && /^0x0{40}$/i.test(value)) return null;
  return network.caseSensitive ? value : value.toLowerCase();
}
/** The identity a request names, or null (an unsupported network or a malformed address). */
export function onchainTokenIdentity(chain: unknown, address: unknown): OnchainTokenIdentity | null {
  const network = onchainNetwork(chain), canonical = network && onchainAddress(network, address);
  return network && canonical ? { chain: network.chain, network: network.network, address: canonical } : null;
}
/** The address of a CoinGecko resource id (`<network>_<address>`) on this network, or null. */
function resourceAddress(network: OnchainNetwork, id: unknown): string | null {
  const prefix = `${network.network}_`;
  return typeof id === 'string' && id.startsWith(prefix) ? onchainAddress(network, id.slice(prefix.length)) : null;
}
// Uniswap v4 pools use bytes32 IDs. These must never pass the token address validator.
export function onchainPoolAddress(network: OnchainNetwork, value: unknown): string | null {
  return !network.caseSensitive && typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value) ? value.toLowerCase() : onchainAddress(network, value);
}
function poolId(network: OnchainNetwork, id: unknown) {
  const prefix = network.network + '_';
  return typeof id === 'string' && id.startsWith(prefix) ? onchainPoolAddress(network, id.slice(prefix.length)) : null;
}
const bare = (network: OnchainNetwork, address: string): OnchainToken =>
  ({ chain: network.chain, network: network.network, address, name: null, symbol: null, decimals: null, coinGeckoCoinId: null });

/** A token resource whose id and stated address agree, or null. */
function tokenFrom(network: OnchainNetwork, resource: unknown): OnchainToken | null {
  const token = record(resource), attributes = record(token?.attributes), address = resourceAddress(network, token?.id);
  if (token?.type !== 'token' || !attributes || !address || onchainAddress(network, attributes.address) !== address) return null;
  const decimals = attributes.decimals;
  return { chain: network.chain, network: network.network, address, name: text(attributes.name, 200), symbol: text(attributes.symbol, 64),
    decimals: typeof decimals === 'number' && Number.isInteger(decimals) && decimals >= 0 && decimals <= 36 ? decimals : null,
    coinGeckoCoinId: slug(attributes.coingecko_coin_id) };
}
const related = (relationships: Record<string, unknown> | null, name: string): unknown => record(record(relationships?.[name])?.data)?.id;

/** A pool resource whose id and stated address agree, with its tokens and DEX taken from `included` only for exactly their ids. */
function poolFrom(network: OnchainNetwork, resource: unknown, tokens: ReadonlyMap<string, OnchainToken>, dexes: ReadonlyMap<string, string | null>):
  OnchainPool | null {
  const pool = record(resource), attributes = record(pool?.attributes), address = poolId(network, pool?.id);
  if (pool?.type !== 'pool' || !attributes || !address || onchainPoolAddress(network, attributes.address) !== address) return null;
  const relationships = record(pool.relationships);
  const token = (name: string) => { const at = resourceAddress(network, related(relationships, name)); return at ? tokens.get(at) ?? bare(network, at) : null; };
  const dexId = slug(related(relationships, 'dex'));
  return { chain: network.chain, network: network.network, address, name: text(attributes.name, 200),
    dex: dexId ? { id: dexId, name: dexes.get(dexId) ?? null } : null, baseToken: token('base_token'), quoteToken: token('quote_token'),
    baseTokenPriceUsd: usd(attributes.base_token_price_usd), quoteTokenPriceUsd: usd(attributes.quote_token_price_usd),
    liquidityUsd: usd(attributes.reserve_in_usd), fdvUsd: usd(attributes.fdv_usd), marketCapUsd: usd(attributes.market_cap_usd),
    priceChangePercentage: windowed(attributes.price_change_percentage, decimal), volumeUsd: windowed(attributes.volume_usd, usd),
    createdAt: isoDate(attributes.pool_created_at), transactions: transactionsOf(attributes.transactions) };
}
function includedOf(network: OnchainNetwork, included: unknown) {
  const tokens = new Map<string, OnchainToken>(), dexes = new Map<string, string | null>(), pools: unknown[] = [];
  for (const resource of Array.isArray(included) ? included : []) {
    const entry = record(resource);
    if (entry?.type === 'token') { const token = tokenFrom(network, entry); if (token && !tokens.has(token.address)) tokens.set(token.address, token); }
    else if (entry?.type === 'dex') { const id = slug(entry.id); if (id && !dexes.has(id)) dexes.set(id, text(record(entry.attributes)?.name, 200)); }
    else if (entry?.type === 'pool') pools.push(entry);
  }
  return { tokens, dexes, pools };
}

/**
 * A page of pools with `include=base_token,quote_token,dex` (trending, new, search and megafilter answers share this shape), or null when
 * the answer is not that shape. Pools of another network are left out (counted in `omitted`).
 */
export function poolPageFrom(body: unknown, network: OnchainNetwork, page: number): OnchainPoolPage | null {
  const answer = record(body);
  if (!answer || !Array.isArray(answer.data)) return null;
  const { tokens, dexes } = includedOf(network, answer.included), seen = new Set<string>();
  const pools = answer.data.map(entry => poolFrom(network, entry, tokens, dexes))
    .filter((pool): pool is OnchainPool => pool !== null && !seen.has(pool.address) && Boolean(seen.add(pool.address)));
  return { chain: network.chain, network: network.network, page, pools, omitted: answer.data.length - pools.length };
}
/** `/onchain/networks/{network}/trending_pools?include=base_token,quote_token,dex`, or null when the answer is not that shape. */
export function trendingPoolsFrom(body: unknown, network: OnchainNetwork, duration: TrendingDuration, page: number): OnchainPoolList | null {
  const list = poolPageFrom(body, network, page);
  return list && { ...list, duration };
}

/** The `data` resource of a token answer when it is exactly the token asked, or null (never another token's data). */
function askedToken(body: unknown, identity: OnchainTokenIdentity): { data: Record<string, unknown>; token: OnchainToken; network: OnchainNetwork } | null {
  const network = onchainNetwork(identity.chain), data = record(record(body)?.data);
  const token = network && data ? tokenFrom(network, data) : null;
  return network && data && token && token.address === identity.address && network.network === identity.network ? { data, token, network } : null;
}

/** `/onchain/networks/{network}/tokens/{address}?include=top_pools` for this identity, or null. Top pools that do not hold the token are left out. */
export function tokenMarketFrom(body: unknown, identity: OnchainTokenIdentity): OnchainTokenMarket | null {
  const asked = askedToken(body, identity);
  if (!asked) return null;
  const { data, token, network } = asked, attributes = record(data.attributes)!;
  const { tokens, dexes, pools } = includedOf(network, record(body)!.included);
  tokens.set(token.address, token);
  const byAddress = new Map(pools.map(entry => poolFrom(network, entry, tokens, dexes)).filter(pool => pool !== null).map(pool => [pool.address, pool]));
  const ranked = record(record(data.relationships)?.top_pools)?.data;
  const topPools = (Array.isArray(ranked) ? ranked : []).map(entry => byAddress.get(poolId(network, record(entry)?.id) ?? ''))
    .filter((pool): pool is OnchainPool => Boolean(pool && (pool.baseToken?.address === token.address || pool.quoteToken?.address === token.address)))
    .filter((pool, index, all) => all.findIndex(other => other.address === pool.address) === index);
  return { token, priceUsd: usd(attributes.price_usd), fdvUsd: usd(attributes.fdv_usd), marketCapUsd: usd(attributes.market_cap_usd),
    totalReserveUsd: usd(attributes.total_reserve_in_usd), volume24hUsd: usd(record(attributes.volume_usd)?.h24), topPools };
}

/** `/onchain/networks/{network}/tokens/{address}/info` for this identity, or null. */
export function tokenMetadataFrom(body: unknown, identity: OnchainTokenIdentity): OnchainTokenMetadata | null {
  const asked = askedToken(body, identity);
  if (!asked) return null;
  const attributes = record(asked.data.attributes)!;
  const list = <T>(value: unknown, read: (item: unknown) => T | null, max: number) =>
    (Array.isArray(value) ? value : []).map(read).filter((item): item is T => item !== null).slice(0, max);
  const handle = (value: unknown, pattern: RegExp) => typeof value === 'string' && pattern.test(value) ? value : null;
  const score = decimal(attributes.gt_score), holders = record(attributes.holders)?.count;
  return { token: asked.token, imageUrl: httpsUrl(attributes.image_url), websites: list(attributes.websites, httpsUrl, 10),
    description: text(attributes.description, 5_000, true), twitterHandle: handle(attributes.twitter_handle, /^[A-Za-z0-9_]{1,50}$/),
    telegramHandle: handle(attributes.telegram_handle, /^[A-Za-z0-9_]{1,64}$/), discordUrl: httpsUrl(attributes.discord_url),
    categories: list(attributes.categories, item => text(item, 100), 20), gtScore: score !== null && score >= 0 && score <= 100 ? score : null,
    verified: typeof attributes.gt_verified === 'boolean' ? attributes.gt_verified : null,
    mintAuthority: yesNo(attributes.mint_authority), freezeAuthority: yesNo(attributes.freeze_authority),
    holdersCount: count(holders), ...holderDetails(record(attributes.holders)), honeypot: honeypotOf(attributes.is_honeypot),
    developerAddress: onchainAddress(asked.network, attributes.developer_address), developerHoldingPercentage: percentage(attributes.developer_holding_percentage),
    gtScoreDetails: scoreDetails(record(attributes.gt_score_details)), launchpad: launchpadOf(record(attributes.launchpad_details)) };
}
const BUCKET = /^(?:top_\d{1,3}|\d{1,3}_\d{1,3}|rest)$/;
function holderDetails(holders: Record<string, unknown> | null) {
  const distribution = record(holders?.distribution_percentage);
  const buckets = distribution ? Object.entries(distribution).filter(([bucket]) => BUCKET.test(bucket)).slice(0, 8)
    .map(([bucket, value]) => ({ bucket, percentage: percentage(value) })) : [];
  return { holderDistribution: buckets.length ? buckets : null, holdersUpdatedAt: isoDate(holders?.last_updated) };
}
const honeypotOf = (value: unknown) => value === 'yes' || value === 'no' || value === 'unknown' ? value : null;
function scoreDetails(details: Record<string, unknown> | null) {
  if (!details) return null;
  const part = (name: string) => { const parsed = decimal(details[name]); return parsed !== null && parsed >= 0 && parsed <= 100 ? parsed : null; };
  return { pool: part('pool'), transaction: part('transaction'), creation: part('creation'), info: part('info'), holders: part('holders') };
}
const launchpadOf = (details: Record<string, unknown> | null) => details
  ? { graduationPercentage: percentage(details.graduation_percentage), completed: typeof details.completed === 'boolean' ? details.completed : null } : null;

/** CG-003: the value readers above, for the other onchain answers' parsers (`domain/onchain-activity.ts`). */
export const onchainValues = Object.freeze({ record, decimal, usd, text, isoDate, resourceAddress });

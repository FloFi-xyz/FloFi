// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B02): one yield market, whoever reported it. Rates are PERCENT APY as signed decimal strings (`"5.13"` = 5.13%),
 * USD amounts are plain decimal strings. A missing figure is null, never zero. Provider text is untrusted data: it is length-bound and stripped where it
 * is parsed, and it is never an instruction.
 */
export type YieldSource = 'FLOFI_ONCHAIN' | 'DEFILLAMA';
export type YieldCategory = 'LENDING' | 'LIQUIDITY' | 'STAKING' | 'VAULT' | 'OTHER';
export type YieldToken = { /** Normalized address or mint; null for the network's native asset. */ readonly address: string | null; readonly symbol: string | null;
  /** True only when the address is one FloFi's own registry or catalog holds on that network. */ readonly verified: boolean };
/** What FloFi itself can do with the market. Decided from FloFi's registry by exact identity (`domain/yield-execution.ts`), never from the provider. */
export type YieldExecution =
  | { readonly kind: 'EXECUTABLE'; readonly action: 'supply' | 'liquidity'; readonly network: string; readonly asset: string; readonly protocol: string; readonly market: string | null;
      /** The sentence FloFi's own grammar turns into a proposal (it asks for the amount). */ readonly request: string }
  | { readonly kind: 'CLOSED_NOW'; readonly reason: string }
  | { readonly kind: 'RESEARCH_ONLY'; readonly reason: 'PROTOCOL_NOT_INTEGRATED' | 'NETWORK_NOT_SUPPORTED' | 'MARKET_NOT_REGISTERED' | 'ASSET_NOT_REGISTERED' | 'IDENTITY_UNPROVEN' };
export type YieldMarket = {
  /** Stable reference used by conditions and tools: `aave-v3:<network>:<asset address>`, `solana-lending:<market id>`, `defillama:<pool uuid>`. */ readonly id: string;
  readonly source: YieldSource;
  readonly providerId: string | null;
  readonly protocol: string; readonly protocolName: string;
  /** Key of `domain/network-registry.ts`. */ readonly network: string;
  readonly symbol: string;
  readonly tokens: readonly YieldToken[];
  /** The protocol's own market or pool address when FloFi proved it. */ readonly address: string | null;
  readonly category: YieldCategory;
  readonly note: string | null;
  readonly apy: string | null; readonly apyBase: string | null; readonly apyReward: string | null; readonly borrowApy: string | null;
  readonly apyMean30d: string | null;
  readonly tvlUsd: string | null;
  /** What `tvlUsd` measures for this source: a lending TVL from DefiLlama is the liquidity still available, not all deposits. */ readonly tvlBasis: 'SUPPLIED' | 'AVAILABLE_LIQUIDITY' | 'POOL' | null;
  /** What can be withdrawn or borrowed from a lending market now, in USD: the asset the market itself holds, at its oracle's price. Null: the source states none; absent: it was not read. */
  readonly availableUsd?: string | null;
  /** What a reserve of Aave or Kamino Lend still takes under its supply cap, in base units of the asset. Absent: no cap, or a source that states none. */ readonly depositRoom?: string;
  readonly stablecoin: boolean | null; readonly outlier: boolean;
  /** When the source says the figures were true. Null when it does not say: then only `retrievedAt` may be shown, as "retrieved at". */ readonly observedAt: string | null;
  readonly retrievedAt: string;
  readonly execution: YieldExecution;
  /**
   * The second source of a FLOFI_ONCHAIN row: DefiLlama's own reading of the same market, matched by exact identity. `apy` and `apyBase` stay the chain's.
   * `apyReward`, `apyMean30d` and (only when the chain read could not value the market) `tvlUsd` are this source's, and are never added into `apy`.
   */
  readonly enrichment?: YieldEnrichment | null;
  /** The provider states that a deposit is exposed to impermanent loss; null or absent when no source says. */ readonly ilRisk?: boolean | null;
  /** Read from FloFi's loopback test harness: never a live market. */ readonly mocked?: boolean;
};
export type YieldEnrichment = { readonly source: 'DEFILLAMA'; readonly providerId: string; readonly apy: string | null; readonly apyReward: string | null; readonly apyMean30d: string | null;
  readonly tvlUsd: string | null; readonly tvlBasis: YieldMarket['tvlBasis']; readonly observedAt: string | null; readonly retrievedAt: string; readonly stale: boolean };
export type YieldPoint = { readonly at: string; readonly apy: string | null; readonly apyBase: string | null; readonly apyReward: string | null; readonly tvlUsd: string | null };
export type YieldSourceStatus = { readonly source: YieldSource; readonly status: 'OK' | 'STALE' | 'PARTIAL' | 'UNAVAILABLE' | 'DISABLED'; readonly code: string | null; readonly retrievedAt: string | null;
  /** FLOFI_ONCHAIN: each market group read for this answer, so a surface can name the one that failed. */ readonly parts?: readonly YieldSourcePart[] };
export type YieldSourcePart = { readonly protocol: string; readonly network: string; readonly status: 'OK' | 'PARTIAL' | 'UNAVAILABLE' | 'DISABLED'; readonly code: string | null;
  readonly observedAt: string | null };
export type YieldQuery = { readonly asset?: { readonly network: string | null; readonly address: string | null; readonly symbol: string } | null;
  readonly networks?: readonly string[]; readonly protocols?: readonly string[]; readonly categories?: readonly YieldCategory[];
  readonly stablecoinsOnly?: boolean; readonly executableOnly?: boolean; readonly minTvlUsd?: string; readonly sort?: 'APY' | 'TVL'; readonly limit?: number };
export type YieldMarketsResult = { readonly markets: readonly YieldMarket[]; readonly total: number; readonly sources: readonly YieldSourceStatus[]; readonly observedAt: string };
export type YieldHistoryResult = { readonly ok: true; readonly market: string; readonly source: YieldSource; readonly points: readonly YieldPoint[]; readonly retrievedAt: string; readonly stale: boolean }
  | { readonly ok: false; readonly code: 'HISTORY_UNAVAILABLE' | 'MARKET_UNKNOWN' | 'SOURCE_DISABLED' | 'SOURCE_UNAVAILABLE' };
/** The one read port Chat, Telegram, MCP and the automation worker share (`server/yield-service.ts` implements it). None of its methods throws. */
export interface YieldReadPort {
  readonly markets: (query: YieldQuery) => Promise<YieldMarketsResult>;
  /** Exact markets by id; an id that is unknown or whose source failed is absent, with its source's status saying why. */ readonly byId: (ids: readonly string[]) => Promise<YieldMarketsResult>;
  readonly history: (id: string, days: number) => Promise<YieldHistoryResult>;
}

// ── Exact signed decimals ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const DECIMAL = /^(-)?(0|[1-9][0-9]{0,29})(?:\.([0-9]{1,18}))?$/;
/** Every rate and amount above fits this scale, so two of them always compare exactly. */
const SCALE = 18;
function scaled(value: string | null | undefined): bigint | null {
  const match = typeof value === 'string' ? DECIMAL.exec(value) : null;
  if (!match) return null;
  const units = BigInt(match[2]! + (match[3] ?? '').padEnd(SCALE, '0'));
  return match[1] ? -units : units;
}
function decimalText(units: bigint): string {
  const digits = (units < 0n ? -units : units).toString().padStart(SCALE + 1, '0'), whole = digits.slice(0, -SCALE), fraction = digits.slice(-SCALE).replace(/0+$/, '');
  return `${units < 0n ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}
/** -1, 0 or 1; null when either side is missing or malformed, which is never the same as equal. */
export function compareDecimals(a: string | null | undefined, b: string | null | undefined): -1 | 0 | 1 | null {
  const left = scaled(a), right = scaled(b);
  return left === null || right === null ? null : left < right ? -1 : left > right ? 1 : 0;
}
/** `a − b`, signed and exact; null when either is missing. */
export function subtractDecimals(a: string | null | undefined, b: string | null | undefined): string | null {
  const left = scaled(a), right = scaled(b);
  return left === null || right === null ? null : decimalText(left - right);
}
/** `a + b`, signed and exact; null when either is missing. */
export function addDecimals(a: string | null | undefined, b: string | null | undefined): string | null {
  const left = scaled(a), right = scaled(b);
  return left === null || right === null ? null : decimalText(left + right);
}
/** Whether `value` is known and at least `floor`. A missing or malformed side is false: an unknown figure never passes a filter. */
export const decimalAtLeast = (value: string | null | undefined, floor: string | null | undefined): boolean => (compareDecimals(value, floor) ?? -1) >= 0;
/** `part` as thousandths of `whole` (0 to 1000), cut; null when either is missing, `whole` is not positive or `part` is negative. */
export function decimalPerMille(part: string | null | undefined, whole: string | null | undefined): number | null {
  const left = scaled(part), right = scaled(whole);
  if (left === null || right === null || right <= 0n || left < 0n) return null;
  return Number(left >= right ? 1000n : left * 1000n / right);
}
/** Cuts (never rounds) a decimal string to `digits` fractional digits; null when it is not one. */
export function cutDecimal(value: string | null | undefined, digits: number): string | null {
  const units = scaled(value);
  if (units === null || !Number.isInteger(digits) || digits < 0 || digits > SCALE) return null;
  const step = 10n ** BigInt(SCALE - digits);
  return decimalText(units / step * step);
}
/** A decimal string × 10^`digits`, cut (never rounded); null when it is not one. For arithmetic that must round its own way at the end. */
export function decimalUnits(value: string | null | undefined, digits: number): bigint | null {
  const units = cutDecimal(value, digits) === null ? null : scaled(value);
  return units === null ? null : units / 10n ** BigInt(SCALE - digits);
}
/** Fractional digits a rate keeps. */
export const APY_DIGITS = 4;
/** A JSON number as the decimal it was written as (its shortest text, exponent expanded), cut to `digits`; null for anything that is not a finite number. */
export function decimalFromNumber(value: unknown, digits = APY_DIGITS): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const match = /^(-)?(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(value));
  if (!match) return null;
  const all = match[2]! + (match[3] ?? ''), point = match[2]!.length + Number(match[4] ?? 0);
  const whole = (point <= 0 ? '0' : all.slice(0, point).padEnd(point, '0')).replace(/^0+(?=\d)/, ''), fraction = (point <= 0 ? '0'.repeat(-point) + all : all.slice(point)).slice(0, digits);
  return cutDecimal(`${match[1] ?? ''}${whole}${fraction ? `.${fraction}` : ''}`, digits);
}

// ── Identity ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const aaveYieldId = (network: string, asset: string): string => `aave-v3:${network}:${asset.toLowerCase()}`;
export const solanaLendingYieldId = (marketId: string): string => `solana-lending:${marketId}`;
export const providerYieldId = (pool: string): string => `defillama:${pool.toLowerCase()}`;
export type YieldMarketRef = { readonly kind: 'AAVE'; readonly network: string; readonly asset: string } | { readonly kind: 'SOLANA_LENDING'; readonly marketId: string }
  | { readonly kind: 'PROVIDER'; readonly pool: string };
const POOL_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, EVM = /^0x[0-9a-f]{40}$/, BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** The shape of a market id only: whether FloFi registers that market is `domain/yield-execution.ts`'s to say. */
export function parseYieldMarketId(id: unknown): YieldMarketRef | null {
  if (typeof id !== 'string' || id.length > 120) return null;
  const aave = /^aave-v3:([a-z][a-z0-9-]{1,30}):(0x[0-9a-f]{40})$/.exec(id);
  if (aave) return { kind: 'AAVE', network: aave[1]!, asset: aave[2]! };
  const solana = /^solana-lending:([a-z][a-z0-9-]{2,60})$/.exec(id);
  if (solana) return { kind: 'SOLANA_LENDING', marketId: solana[1]! };
  return id.startsWith('defillama:') && POOL_ID.test(id.slice(10)) ? { kind: 'PROVIDER', pool: id.slice(10) } : null;
}
export const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112';
/**
 * One key per exact asset on a network: the lower-case EVM address, the mint as written (base58 is case-sensitive), or `native`. SOL and its wrapped mint are one
 * asset here, because every Solana protocol FloFi lends through takes native SOL and wraps it itself. ETH and WETH stay two assets: no lending step wraps ETH.
 */
export const yieldAssetKey = (network: string, address: string | null): string =>
  address === null || network === 'solana' && address === WRAPPED_SOL_MINT ? 'native' : address.startsWith('0x') ? address.toLowerCase() : address;

// ── Provider rows ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** DefiLlama's exact network names, mapped to FloFi's registry keys. A name outside this list is another network: it is never normalized into one. */
export const PROVIDER_NETWORKS: Readonly<Record<string, string>> = Object.freeze({ Ethereum: 'ethereum', Base: 'base', Arbitrum: 'arbitrum-one', Solana: 'solana',
  'Robinhood Chain': 'robinhood', Bitcoin: 'bitcoin' });
/** One row of the provider's pool list, checked and bounded. What FloFi can do with it is decided later, from FloFi's registry. */
export type ProviderYieldRow = {
  readonly pool: string; readonly network: string; readonly project: string; readonly symbol: string; readonly meta: string | null;
  /** The provider's note is not what `meta` holds: cleaning removed or cut something, up to all of it. Such a note proves no identity, and its absence is not one. */
  readonly metaChanged: boolean;
  /** The underlying assets in the provider's order (null: the network's native asset); empty when any of them is not an address of that network. */
  readonly underlying: readonly (string | null)[];
  /** The market's own address, which only the paid route states; null otherwise. It can refute an identity, and prove one the other fields leave open. */
  readonly marketKey: string | null;
  readonly apy: string | null; readonly apyBase: string | null; readonly apyReward: string | null; readonly apyMean30d: string | null; readonly tvlUsd: string | null;
  readonly multi: boolean; readonly ilRisk: boolean | null; readonly stablecoin: boolean | null; readonly outlier: boolean; readonly observedAt: string | null;
};
export type ProviderYieldRows = { readonly rows: readonly ProviderYieldRow[]; readonly dropped: { readonly otherNetwork: number; readonly malformed: number } };
/** A rate outside this is not a rate; an amount outside it is not a market's. */
const APY_LIMIT = 1_000_000, USD_LIMIT = 1e13;
export const SYMBOL_MAX = 48, NOTE_MAX = 80;
/** From this rate on, or at three times the 30-day mean and ten points above it, a rate is unusual whatever the provider says. */
const UNUSUAL_APY = '100', UNUSUAL_JUMP = '10';
export function unusualApy(apy: string | null, mean30d: string | null): boolean {
  if (decimalAtLeast(apy, UNUSUAL_APY)) return true;
  const jump = subtractDecimals(apy, mean30d), triple = addDecimals(addDecimals(mean30d, mean30d), mean30d);
  return decimalAtLeast(jump, UNUSUAL_JUMP) && decimalAtLeast(apy, triple);
}
/**
 * Provider text as data: control, bidirectional and invisible characters, links and the characters that open markup are removed, whitespace is collapsed
 * and the length is bounded. Channels still escape what they print.
 */
export function providerText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.slice(0, 4096).replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]|[\u{fe00}-\u{fe0f}]|\u{115f}|\u{1160}|\u{3164}/gu, ' ').replace(/(?:https?:\/\/|www\.)\S*/gi, ' ')
    .replace(/[<>`\\]/g, ' ').replace(/\|/g, '·').replace(/\s+/g, ' ').trim();
  const characters = [...clean];
  return characters.length === 0 ? null : characters.length > max ? `${characters.slice(0, max - 1).join('').trimEnd()}…` : clean;
}
const NATIVE_EVM = new Set([`0x${'0'.repeat(40)}`, `0x${'e'.repeat(40)}`]);
/** An underlying as FloFi names it: an address, null for the native asset, or undefined when the text is not an asset of that network. */
function underlyingOf(network: string, value: unknown): string | null | undefined {
  if (typeof value !== 'string') return undefined;
  if (network === 'solana') return BASE58.test(value) ? value : undefined;
  if (network === 'bitcoin') return value === 'coingecko:bitcoin' ? null : undefined;
  const address = value.toLowerCase();
  return !EVM.test(address) ? undefined : NATIVE_EVM.has(address) ? null : address;
}
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
/** A nullable provider number inside its bounds; undefined when the field holds anything else. An absent field is null, never zero. */
function figure(value: unknown, minimum: number, maximum: number, digits = APY_DIGITS): string | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === 'number' && value >= minimum && value <= maximum ? decimalFromNumber(value, digits) : undefined;
}
const flag = (value: unknown): boolean | null | undefined => value === null || value === undefined ? null : typeof value === 'boolean' ? value : undefined;
/** The provider's own time, or null when it states none, states it unreadably or states a future one. It is never replaced by FloFi's clock. */
function statedTime(value: unknown, now: number): string | null {
  const at = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(at) && at > 0 && at <= now + 10 * 60_000 ? new Date(at).toISOString() : null;
}
/** `<address>` or `<address>-<network>`, as the paid route's `poolTokenAddress` and `pool_old` carry it. */
function marketKeyOf(network: string, row: Record<string, unknown>): string | null {
  for (const value of [row.poolTokenAddress, row.pool_old]) {
    const text = typeof value === 'string' ? value.replace(/-[a-z][a-z ]{2,20}$/i, '') : '';
    if (network === 'solana' ? /^[0-9A-Za-z]{32,44}$/.test(text) : EVM.test(text.toLowerCase())) return network === 'solana' ? text : text.toLowerCase();
  }
  return null;
}
export function parseProviderRow(value: unknown, now: number): ProviderYieldRow | 'OTHER_NETWORK' | 'MALFORMED' {
  if (!isRecord(value) || typeof value.chain !== 'string') return 'MALFORMED';
  const network = Object.hasOwn(PROVIDER_NETWORKS, value.chain) ? PROVIDER_NETWORKS[value.chain]! : null;
  if (!network) return 'OTHER_NETWORK';
  const pool = typeof value.pool === 'string' ? value.pool.toLowerCase() : '', project = value.project, symbol = providerText(value.symbol, SYMBOL_MAX);
  if (!POOL_ID.test(pool) || typeof project !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(project) || !symbol) return 'MALFORMED';
  if (value.poolMeta !== null && value.poolMeta !== undefined && typeof value.poolMeta !== 'string') return 'MALFORMED';
  const rate = (field: unknown) => figure(field, -100, APY_LIMIT);
  const apy = rate(value.apy), apyBase = rate(value.apyBase), apyReward = rate(value.apyReward), mean = rate(value.apyMean30d), tvlUsd = figure(value.tvlUsd, 0, USD_LIMIT, 2);
  const outlier = flag(value.outlier), stablecoin = flag(value.stablecoin);
  if (apy === undefined || apyBase === undefined || apyReward === undefined || tvlUsd === undefined || outlier === undefined || stablecoin === undefined) return 'MALFORMED';
  // The mean only judges the current rate: an absurd one says nothing, and does not cost the row its place.
  const apyMean30d = mean ?? null;
  const meta = providerText(value.poolMeta, NOTE_MAX);
  const listed = Array.isArray(value.underlyingTokens) ? value.underlyingTokens.slice(0, 17).map(item => underlyingOf(network, item)) : [];
  const underlying = listed.length > 16 || listed.some(item => item === undefined) ? [] : listed as (string | null)[];
  return { pool, network, project, symbol, meta, metaChanged: meta !== (value.poolMeta ?? null), underlying, marketKey: marketKeyOf(network, value),
    apy, apyBase, apyReward, apyMean30d, tvlUsd, multi: value.exposure === 'multi' || underlying.length > 1,
    ilRisk: value.ilRisk === 'yes' ? true : value.ilRisk === 'no' ? false : null, stablecoin, outlier: outlier === true || unusualApy(apy, apyMean30d),
    observedAt: statedTime(value.timestamp, now) };
}
/** The most rows an answer may hold; the provider lists fewer than a fifth of it. */
const ROWS_MAX = 100_000;
/** The whole pool list, or null when the answer is not one (including one in which no row of FloFi's networks can be read). Dropped rows are counted by why. */
export function parseProviderRows(body: unknown, now: number): ProviderYieldRows | null {
  if (!isRecord(body) || body.status !== 'success' || !Array.isArray(body.data) || body.data.length > ROWS_MAX) return null;
  const rows = new Map<string, ProviderYieldRow>();
  let otherNetwork = 0, malformed = 0;
  for (const item of body.data) {
    const row = parseProviderRow(item, now);
    if (row === 'OTHER_NETWORK') otherNetwork += 1;
    // The pool id is the only key a row has: a second row under the same one could be either, so it is refused.
    else if (row === 'MALFORMED' || rows.has(row.pool)) malformed += 1;
    else rows.set(row.pool, row);
  }
  return rows.size ? { rows: [...rows.values()], dropped: { otherNetwork, malformed } } : null;
}
export const HISTORY_POINTS_MAX = 400;
/** A pool's history: the last reading of each UTC day, oldest first, at most 400 days. Null when the answer is not a chart; empty when it holds no readable point. */
export function parseProviderChart(body: unknown, now: number): readonly YieldPoint[] | null {
  if (!isRecord(body) || body.status !== 'success' || !Array.isArray(body.data) || body.data.length > 20_000) return null;
  const days = new Map<string, YieldPoint>();
  for (const item of body.data) {
    const at = isRecord(item) ? statedTime(item.timestamp, now) : null;
    if (!isRecord(item) || !at) continue;
    const rate = (field: unknown) => figure(field, -100, APY_LIMIT) ?? null;
    const point: YieldPoint = { at, apy: rate(item.apy), apyBase: rate(item.apyBase), apyReward: rate(item.apyReward), tvlUsd: figure(item.tvlUsd, 0, USD_LIMIT, 2) ?? null };
    if (point.apy === null && point.apyBase === null && point.tvlUsd === null) continue;
    const day = at.slice(0, 10), kept = days.get(day);
    if (!kept || kept.at <= at) days.set(day, point);
  }
  return [...days.entries()].sort(([a], [b]) => a < b ? -1 : 1).slice(-HISTORY_POINTS_MAX).map(([, point]) => point);
}

// ── Names and categories ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const PROTOCOL_NAMES: Readonly<Record<string, string>> = Object.freeze({ 'aave-v3': 'Aave V3', 'kamino-lend': 'Kamino Lend', 'jupiter-lend': 'Jupiter Lend', 'uniswap-v3': 'Uniswap v3',
  'uniswap-v4': 'Uniswap v4', 'uniswap-v2': 'Uniswap v2', 'orca-dex': 'Orca', 'raydium-amm': 'Raydium', 'compound-v3': 'Compound V3', 'sparklend': 'SparkLend', 'gmx-evm': 'GMX',
  'ether.fi-stake': 'ether.fi Stake', 'ether.fi-liquid': 'ether.fi Liquid', 'dfdv-staked-sol': 'DFDV Staked SOL' });
/** A readable name for a protocol slug: the known one, else its words capitalized. The slug stays the identity. */
export const protocolNameOf = (protocol: string): string => Object.hasOwn(PROTOCOL_NAMES, protocol) ? PROTOCOL_NAMES[protocol]!
  : protocol.split('-').filter(Boolean).map(word => /^v\d+$/.test(word) ? word.toUpperCase() : word[0]!.toUpperCase() + word.slice(1)).join(' ');
const words = (pattern: string) => new RegExp(`(?:^|[-.])(?:${pattern})(?=$|[-.])`);
// Order matters: a name that says it stakes or lends is taken at its word before what it holds is looked at ("stake-dao-yield" is a vault, so it is listed first).
const VAULTS = new RegExp(`^(?:beefy|yearn|convex|stake-dao|concentrator|harvest|ipor-fusion|lagoon|concrete|superform|upshift|yo-protocol|vesper|makina|gami-labs|mellow|veda|sentora` +
  `|steakhouse|gauntlet|kpk|ember|autofinance|peapods|steer|arcadia|gamma|arrakis|sommelier|badger|origami|cian|spectra-metavaults|yieldnest|hyperbeat|ether\\.fi-liquid)(?:$|[-.])`);
const LENDERS = new RegExp(`^(?:aave|compound|morpho|spark(?:lend)?|euler|moonwell|venus|radiant|silo|benqi|dolomite|save|marginfi|solend|maple|wildcat|gearbox|flux|notional|layerbank|clearpool` +
  `|termmax|loopscale|liquity|frankencoin|crvusd|inverse-finance|fluid-lite|credix|goldfinch|truefi|project-0)(?:$|[-.])`);
const STAKERS = new RegExp(`^(?:lido|rocket-pool|stakewise|stader|jito|marinade|sanctum|renzo|kelp|puffer|frax-ether|meth-protocol|liquid-collective|origin-ether|symbiotic|bedrock|ankr` +
  `|hylo-lsts|blazestake|jpool|laine-sol|kyros|nodedao|eigen|karak|phase|stakingverse|backpack-sol|phantom-sol|save-sol|geth)(?:$|[-.])`);
const LEND = words('lend|lending|borrow|xlend|llamalend|fraxlend|money-market'), STAKE = words('stake|staked|staking|stakes|restaking|lst|lsts'), VAULT = words('vaults?|savings|earn|autocompounder');
/** What a market is, from its protocol, its exposure and its own note. A pool of several assets is liquidity unless its protocol runs it as a vault or lends it. */
export function categoryOf(row: Pick<ProviderYieldRow, 'project' | 'multi' | 'meta'>): YieldCategory {
  const { project } = row;
  if (VAULTS.test(project)) return 'VAULT';
  if (STAKERS.test(project) || STAKE.test(project)) return 'STAKING';
  // A lender's market stays lending when its one asset is itself composite (a principal token, an LP share taken as collateral).
  if (LENDERS.test(project) || LEND.test(project)) return /\b(?:staking|farming)\b/i.test(row.meta ?? '') ? 'OTHER' : 'LENDING';
  if (row.multi) return 'LIQUIDITY';
  return VAULT.test(project) || /\bvault\b/i.test(row.meta ?? '') ? 'VAULT' : 'OTHER';
}

// ── Filter and order ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const YIELD_LIMITS = Object.freeze({ default: 10, max: 50 });
/**
 * Whether a market holds the asked asset. With an address: that exact asset. Without one, the symbol counts only for a token FloFi's registry or catalog names so
 * (or a network's native asset): a stranger's token called USDC is not USDC, and USDC.e is not USDC.
 */
export function holdsAsset(market: Pick<YieldMarket, 'network' | 'tokens'>, asset: NonNullable<YieldQuery['asset']>): boolean {
  if (asset.network !== null && asset.network !== market.network) return false;
  if (asset.address !== null) { const key = yieldAssetKey(market.network, asset.address); return market.tokens.some(token => yieldAssetKey(market.network, token.address) === key); }
  const symbol = asset.symbol.trim().toUpperCase();
  return symbol !== '' && market.tokens.some(token => (token.verified || token.address === null) && token.symbol?.toUpperCase() === symbol);
}
const descending = (a: string | null, b: string | null) => a === null || b === null ? Number(a === null) - Number(b === null) : -(compareDecimals(a, b) ?? 0);
const byId = (a: YieldMarket, b: YieldMarket) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
/**
 * The markets a query asks for, in one stated order. APY: the highest `apy` first, with unusual rates after every other and unknown ones last. TVL: the largest
 * first, unknown last. Ties fall to the other figure, then the id. An order is not advice: it says nothing about which market is better or safer.
 * `apy` is the whole rate a source states, rewards inside it included, because that is the figure shown beside the market. The Solana lending comparison
 * (`compareSolanaLendingMarkets`) answers another question by its own stated rule, the base APR alone, so the two can lead with different markets.
 */
export function selectYieldMarkets(markets: readonly YieldMarket[], query: YieldQuery): { readonly markets: readonly YieldMarket[]; readonly total: number } {
  const matching = markets.filter(market => (!query.asset || holdsAsset(market, query.asset))
    && (!query.networks?.length || query.networks.includes(market.network)) && (!query.protocols?.length || query.protocols.includes(market.protocol))
    && (!query.categories?.length || query.categories.includes(market.category)) && (!query.stablecoinsOnly || market.stablecoin === true)
    && (!query.executableOnly || market.execution.kind === 'EXECUTABLE') && (query.minTvlUsd === undefined || decimalAtLeast(market.tvlUsd, query.minTvlUsd)));
  const sorted = [...matching].sort(query.sort === 'TVL' ? (a, b) => descending(a.tvlUsd, b.tvlUsd) || descending(a.apy, b.apy) || byId(a, b)
    : (a, b) => Number(a.outlier) - Number(b.outlier) || descending(a.apy, b.apy) || descending(a.tvlUsd, b.tvlUsd) || byId(a, b));
  const limit = Number.isInteger(query.limit) ? Math.min(Math.max(query.limit!, 1), YIELD_LIMITS.max) : YIELD_LIMITS.default;
  return { markets: sorted.slice(0, limit), total: matching.length };
}

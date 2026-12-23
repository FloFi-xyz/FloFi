// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03 to B06): the real yield service on closed readers, for the tests of the surfaces that answer from it. Every rate, size and time is INVENTED. The chain
 * readers answer in the shapes of the real ones, for every market FloFi registers; the provider's rows are the shared fixture's (`yield-provider-fixture.ts`). No read of any kind leaves a test.
 */
import { AAVE_V3_MARKETS, SOLANA_LENDING_PROFILES, solanaLendingAssetOf } from '@defi-workflow-engine/action-registry';
import type { AaveMarketCatalog, SolanaLendingMarketsRead, SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import type { CopilotReply } from '../domain/copilot-conversation';
import type { CopilotSession } from '../domain/copilot-session.test-harness';
import { answerYieldRead, yieldReadKey, type YieldAnswer, type YieldRead } from '../domain/yield-chat';
import type { YieldReadPort } from '../domain/yield-market';
import { createDefiLlamaYields } from '../server/defillama-yields';
import { createYieldService } from '../server/yield-service';
import { rawYieldList, rawYieldPoint, YIELD_ROWS, type RawYieldRow } from './yield-provider-fixture';

export const YIELD_NOW = Date.parse('2026-12-20T12:00:00.000Z'), YIELD_AT = new Date(YIELD_NOW).toISOString();
export type YieldFixture = { /** The external provider: off, on, or on and not answering. */ readonly provider?: boolean | 'down'; readonly rows?: readonly RawYieldRow[]; readonly chart?: readonly RawYieldRow[];
  /** Aave's rate of an asset on a chain's network, in percent; null: the reserve could not be read. */ readonly aave?: Readonly<Record<string, number | null>>; /** Reserves closed now, by "network:symbol". */ readonly closed?: readonly string[]; /** Networks whose Aave market does not answer. */ readonly down?: readonly string[];
  /** Kamino or Jupiter Lend that does not answer. */ readonly solanaDown?: readonly string[]; readonly now?: () => number };
const NETWORK: Readonly<Record<string, string>> = { 'eip155:1': 'ethereum', 'eip155:8453': 'base', 'eip155:42161': 'arbitrum-one' };
/** Invented Aave rates: USDC pays 4.1234% on Base, 3.5% on Arbitrum One and 3.02% on Ethereum; WETH 1.9%, USDT 3.8% and everything else 0.0123%. */
const AAVE_RATE: Readonly<Record<string, number>> = { 'base:USDC': 4.1234, 'arbitrum-one:USDC': 3.5, 'ethereum:USDC': 3.02 }, BY_SYMBOL: Readonly<Record<string, number>> = { WETH: 1.9, USDT: 3.8, cbBTC: 0.02 };
function catalog(chain: string, options: YieldFixture): AaveMarketCatalog {
  const market = AAVE_V3_MARKETS.find(item => item.chain === chain)!, network = NETWORK[chain]!;
  return { chain, network, observedAt: YIELD_AT, provenance: 'PUBLIC_MAINNET', unlisted: [], reserves: market.reserves.map(reserve => {
    const key = `${network}:${reserve.symbol}`, given = options.aave?.[key], rate = given ?? AAVE_RATE[key] ?? BY_SYMBOL[reserve.symbol] ?? 0.0123;
    return { asset: reserve.asset, symbol: reserve.symbol, decimals: reserve.decimals, listed: true, verified: true, complete: given !== null, price: '100000000', supplied: (12_500_000n * 10n ** BigInt(reserve.decimals)).toString(), supplyApyPercent: rate, borrowApyPercent: rate + 1.5, borrowingEnabled: true,
      supply: options.closed?.includes(key) ? { available: false, reason: 'SUPPLY_CAP_REACHED' } : { available: true, reason: null } };
  }) } as unknown as AaveMarketCatalog;
}
/** Invented: Kamino pays a 4.60% base APR on USDC, Jupiter Lend Earn 3.00% and 2.00% more in rewards. SOL pays 5.00% and 4.00%. */
const APR: Readonly<Record<string, readonly [base: number, rewards: number | null]>> = { 'kamino-lend:USDC': [460, null], 'kamino-lend:USDT': [310, null], 'kamino-lend:SOL': [500, null], 'jupiter-lend:USDC': [300, 200], 'jupiter-lend:USDT': [250, 0], 'jupiter-lend:SOL': [400, 0] };
function solana(options: YieldFixture): SolanaLendingMarketsRead {
  const down = options.solanaDown ?? [], markets = SOLANA_LENDING_PROFILES.filter(profile => !down.includes(profile.protocol)).flatMap(profile => profile.markets.filter(market => market.product !== 'JUPITER_VAULT').map(market => {
    const asset = solanaLendingAssetOf(market, 'supply')!, [supplyAprBps, rewardsAprBps] = APR[`${profile.protocol}:${asset.symbol}`]!;
    return { marketId: market.id, protocol: profile.protocol, providerLabel: profile.providerLabel, product: market.product, status: 'ACTIVE', asset: { mint: asset.mint, symbol: asset.symbol, decimals: asset.decimals, amount: '0' }, debt: null, operations: ['supply', 'withdraw'], supplyAprBps, borrowAprBps: null, rewardsAprBps,
      incentives: rewardsAprBps === null ? 'NOT_INCLUDED' : 'INCLUDED_SEPARATELY', totalSupply: (8_000_000n * 10n ** BigInt(asset.decimals)).toString(), availableLiquidity: '1', depositCapRemaining: null, price: asset.symbol === 'SOL' ? '200' : '1', priceQuote: 'USD', notes: [], slot: 1, observedAt: YIELD_AT, provenance: 'PUBLIC_MAINNET' } as unknown as SolanaLendingMarketView;
  }));
  return { markets, unavailable: down.map(protocol => ({ protocol, reason: 'SOLANA_RPC_UNAVAILABLE' })) } as unknown as SolanaLendingMarketsRead;
}
/** Thirty invented daily readings, with three days nobody read. */
export const YIELD_CHART: readonly RawYieldRow[] = Array.from({ length: 30 }, (_, day) => rawYieldPoint(new Date(YIELD_NOW - (29 - day) * 86_400_000).toISOString(), Number((3.5 + day * 0.02).toFixed(4)))).filter((_, day) => day < 10 || day > 12);
export function yieldFixture(options: YieldFixture = {}): YieldReadPort {
  const now = options.now ?? (() => YIELD_NOW), rows = options.rows ?? Object.values(YIELD_ROWS), chart = options.chart ?? YIELD_CHART;
  return createYieldService({ now, aave: async chain => options.down?.includes(NETWORK[chain]!) ? { ok: false, code: 'RPC_UNAVAILABLE' } : { ok: true, value: catalog(chain, options) }, solana: async () => solana(options), liquidity: async () => true,
    provider: createDefiLlamaYields({ env: options.provider ? { FLOFI_YIELD_PROVIDER: 'defillama-free' } : {}, now, store: new Map(), fetcher: (async (url: string) => options.provider === 'down' ? Promise.reject(new Error('offline')) : Response.json(url.includes('/chart/') ? { status: 'success', data: chart } : rawYieldList(rows))) as never }) });
}
/** A chat's messages over `port`. The conversation engine is synchronous and the service is not, so a read not made yet stops the message, is made, and the same message is asked again. */
export function yieldChat(session: CopilotSession, port: YieldReadPort | string) {
  const made = new Map<string, YieldAnswer>();
  class Unread extends Error { readonly read: YieldRead; constructor(read: YieldRead) { super('unread'); this.read = read; } }
  session.yieldReader = read => { if (typeof port === 'string') return port; const answer = made.get(yieldReadKey(read)); if (!answer) throw new Unread(read); return answer; };
  return async (text: string, model?: Parameters<CopilotSession['say']>[1]): Promise<CopilotReply | null> => {
    made.clear();
    const { state } = session, asked = session.yieldRequests.length;
    for (;;) try { session.state = state; session.yields = undefined; session.portfolio = undefined; session.yieldRequests.length = asked; return session.say(text, model); }
      catch (cause) { if (!(cause instanceof Unread) || typeof port === 'string') throw cause; made.set(yieldReadKey(cause.read), await answerYieldRead(port, cause.read)); }
  };
}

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
  readonly stablecoin: boolean | null; readonly outlier: boolean;
  /** When the source says the figures were true. Null when it does not say: then only `retrievedAt` may be shown, as "retrieved at". */ readonly observedAt: string | null;
  readonly retrievedAt: string;
  readonly execution: YieldExecution;
};
export type YieldPoint = { readonly at: string; readonly apy: string | null; readonly apyBase: string | null; readonly apyReward: string | null; readonly tvlUsd: string | null };
export type YieldSourceStatus = { readonly source: YieldSource; readonly status: 'OK' | 'STALE' | 'PARTIAL' | 'UNAVAILABLE' | 'DISABLED'; readonly code: string | null; readonly retrievedAt: string | null };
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

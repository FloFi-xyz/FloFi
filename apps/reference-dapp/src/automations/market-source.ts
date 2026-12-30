// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-008 — CoinGecko observations of tokens by network and exact address, for automation conditions and watches. A price is a deterministic
 * input to a comparison and nothing else: this source cannot sign, submit, approve or move anything, and a failed, stale or unusable observation
 * changes no automation state (`trigger.ts` OBSERVATION_STALE).
 *
 * It reads CoinGecko's onchain `token_price` through the CG-001 provider (`server/coingecko-onchain.ts`): the same server-side key and plan
 * (`coinGeckoConfig`, `server/market-overview.ts`), cache, request sharing, retries and rate-limit pauses. Every token on a network in one evaluation is asked in one
 * batched request (up to TOKEN_PRICE_BATCH), and the same mints asked again within CoinGecko's refresh window are served from the provider's cache:
 * several rules watching one token cost one request.
 *
 *   observedAt   CoinGecko's own answer time (its `Date`); an answer without one is not used (PRICE_OBSERVATION_TIME_UNAVAILABLE), never dated by FloFi
 *   priceUsd     CoinGecko's reference price at 18 decimals, cut (never rounded up); a positive price below that precision is refused, never zero
 *   freshness    at most TOKEN_PRICE_MAX_AGE_MS old; an answer the provider serves from its cache after a failed refresh is PRICE_STALE
 *   failures     closed codes only (PRICE_SOURCE_RATE_LIMITED, PRICE_SOURCE_NOT_CONFIGURED, PRICE_NOT_STATED, …): never CoinGecko's text or the key
 *
 * Reference prices only: an occurrence's swap is quoted, simulated and verified on chain again before its owner signs.
 */
import { networkIdentity } from '../domain/network-registry.ts';
import { onchainNetwork } from '../domain/onchain-market.ts';
import { mapBounded, SOURCE_FAN_OUT } from '../platform/bounded-reads.ts';
import { createCoinGeckoOnchainProvider, TOKEN_PRICE_BATCH, type CoinGeckoOnchainProvider, type OnchainRead } from '../server/coingecko-onchain.ts';
import { deploymentCoinGeckoQuota } from '../server/coingecko-quota.ts';
import type { OnchainTokenPrices } from '../domain/onchain-portfolio.ts';
import { parseScaled, priceFromNumber, TOKEN_PRICE_SCALE, truncateDecimal } from './decimal.ts';
import { observationFresh, type PriceFeedAsset, type PriceObservation, type PriceResult, type PriceSource } from './price-source.ts';
import { marketTokenKey, OBSERVED_ASSETS, type MarketToken } from './trigger.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** A token observation is used for at most this long after CoinGecko produced it (CoinGecko refreshes token prices every 60 s on Demo). */
export const TOKEN_PRICE_MAX_AGE_MS = 5 * 60_000;
export type TokenObservation = {
  readonly asset: 'TOKEN'; readonly token: MarketToken; readonly priceUsd: string; readonly observedAt: string; readonly receivedAt: string;
  readonly source: 'COINGECKO' | 'FIXTURE'; readonly evidence: 'PUBLIC_READ_ONLY' | 'MOCKED';
  readonly provenance: { readonly provider: 'coingecko'; readonly api: 'onchain'; readonly network: MarketToken['network']; readonly mint: string; readonly lastTradeAt: string | null };
  /** The token's reserves over all its pools in USD, as CoinGecko states them; absent when it states none. Says how much stands behind the price: only a peg reads it (`guardian-assets.ts`). */
  readonly reserveUsd?: number;
};
export type TokenPriceResult = { readonly ok: true; readonly observation: TokenObservation } | { readonly ok: false; readonly code: string };
export interface TokenPriceSource {
  readonly id: 'coingecko' | 'fixture';
  readonly maxAgeMs: number;
  /** One result per distinct marketTokenKey. Never throws: a failure is a closed code per mint. */
  readonly observe: (tokens: readonly MarketToken[], now: Date) => Promise<ReadonlyMap<string, TokenPriceResult>>;
}
const fail = (code: string): TokenPriceResult => ({ ok: false, code });
/** Fresh: not older than `maxAgeMs` and not more than a minute in the future. */
export const tokenObservationFresh = (o: Pick<TokenObservation, 'observedAt'>, now: Date, maxAgeMs: number) => {
  const at = Date.parse(o.observedAt);
  return Number.isFinite(at) && now.getTime() - at <= maxAgeMs && at - now.getTime() <= 60_000;
};
const CODE = /^[A-Z][A-Z0-9_]{1,60}$/;
function resultOf(read: OnchainRead<OnchainTokenPrices> | null, token: MarketToken, now: Date, maxAgeMs: number, evidence: TokenObservation['evidence']): TokenPriceResult {
  if (!read) return fail('PRICE_SOURCE_ERROR');
  if (read.kind === 'UNSUPPORTED') return fail('PRICE_ASSET_UNSUPPORTED');
  if (read.kind === 'UNAVAILABLE') return fail(CODE.test(read.reason) ? `PRICE_SOURCE_${read.reason}` : 'PRICE_SOURCE_ERROR');
  if (read.kind === 'NOT_FOUND') return fail('PRICE_NOT_STATED');
  // The last valid answer served after a failed refresh is never a current observation.
  if (read.stale) return fail('PRICE_STALE');
  if (read.dated !== true) return fail('PRICE_OBSERVATION_TIME_UNAVAILABLE');
  if (read.source.network !== onchainNetwork(networkIdentity(token.network)?.chain)?.network) return fail('PRICE_SOURCE_RESPONSE_INVALID');
  const entry = read.data.prices.find(price => price.address === token.mint);
  if (!entry) return fail('PRICE_NOT_STATED');
  const priceUsd = truncateDecimal(entry.priceUsd, TOKEN_PRICE_SCALE), units = priceUsd === null ? null : parseScaled(priceUsd, TOKEN_PRICE_SCALE);
  if (priceUsd === null || units === null) return fail('PRICE_SOURCE_RESPONSE_INVALID');
  if (units <= 0n) return fail('PRICE_BELOW_PRECISION');
  const observation: TokenObservation = { asset: 'TOKEN', token, priceUsd, observedAt: read.retrievedAt, receivedAt: now.toISOString(), source: 'COINGECKO',
    evidence, provenance: { provider: 'coingecko', api: 'onchain', network: token.network, mint: token.mint, lastTradeAt: entry.lastTradeAt }, ...entry.totalReserveUsd !== null ? { reserveUsd: entry.totalReserveUsd } : {} };
  return tokenObservationFresh(observation, now, maxAgeMs) ? { ok: true, observation } : fail('PRICE_STALE');
}
/** CoinGecko's onchain token prices through the CG-001 provider (its cache, pauses and plan), batched per evaluation. */
export function coinGeckoTokenSource(provider: Pick<CoinGeckoOnchainProvider, 'tokenPrices'>, evidence: TokenObservation['evidence'],
  maxAgeMs = TOKEN_PRICE_MAX_AGE_MS): TokenPriceSource {
  return Object.freeze({ id: 'coingecko' as const, maxAgeMs, async observe(tokens: readonly MarketToken[], now: Date) {
    const results = new Map<string, TokenPriceResult>(), groups = new Map<string, Map<string, MarketToken>>();
    for (const token of tokens) {
      const chain = networkIdentity(token.network)?.chain;
      if (!chain || !onchainNetwork(chain)) { results.set(marketTokenKey(token), fail('PRICE_ASSET_UNSUPPORTED')); continue; }
      const group = groups.get(chain) ?? new Map<string, MarketToken>();
      const mint = token.network === 'solana' ? token.mint : token.mint.toLowerCase();
      group.set(mint, { ...token, mint });
      groups.set(chain, group);
    }
    // One request per network and batch, as many as before; those of different networks no longer wait for each other.
    const batches = [...groups].flatMap(([chain, group]) => { const addresses = [...group.keys()];
      return Array.from({ length: Math.ceil(addresses.length / TOKEN_PRICE_BATCH) }, (_, i) => ({ chain, group, addresses: addresses.slice(i * TOKEN_PRICE_BATCH, (i + 1) * TOKEN_PRICE_BATCH) })); });
    await mapBounded(batches, SOURCE_FAN_OUT, async ({ chain, group, addresses }) => {
      const read = await provider.tokenPrices({ chain, addresses }).catch(() => null);
      for (const address of addresses) { const token = group.get(address)!; results.set(marketTokenKey(token), resultOf(read, token, now, maxAgeMs, evidence)); }
    });
    return results;
  } });
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-008 (P05): the deployment's price source with every observed asset (ETH, BTC, SOL) it has no Chainlink feed for read from
 * CoinGecko, as the Copilot's price answers already do. Before this, an asset missing from FLOFI_AUTOMATION_CHAINLINK_FEEDS could not be monitored at
 * all, although CoinGecko was configured. One asset has one source: a configured feed is never replaced by CoinGecko when it fails, so a condition is
 * always compared with the same source. `off` and the test fixture stay exactly what they are, and without a usable key nothing is added.
 */
export function completedPriceSource(base: PriceSource, provider: Pick<CoinGeckoOnchainProvider, 'coinPrices' | 'plan' | 'mocked'>): PriceSource {
  const reference: readonly PriceFeedAsset[] = base.id === 'chainlink' && provider.plan() ? OBSERVED_ASSETS.filter(asset => !base.assets.includes(asset)) : [];
  if (!reference.length) return base;
  const refuse = (code: string): PriceResult => ({ ok: false, code });
  return Object.freeze({ id: base.id, maxAgeMs: base.maxAgeMs, assets: Object.freeze([...base.assets, ...reference]), reference: Object.freeze(reference),
    async observe(asset: PriceFeedAsset, now: Date): Promise<PriceResult> {
      if (!reference.includes(asset)) return base.observe(asset, now);
      const read = await provider.coinPrices().catch(() => null);
      if (!read) return refuse('PRICE_SOURCE_ERROR');
      if (read.kind === 'UNAVAILABLE') return refuse(CODE.test(read.reason) ? `PRICE_SOURCE_${read.reason}` : 'PRICE_SOURCE_ERROR');
      if (read.kind !== 'OK') return refuse('PRICE_NOT_STATED');
      if (read.stale) return refuse('PRICE_STALE');
      const price = read.data.find(item => item.symbol === asset), priceUsd = price ? priceFromNumber(price.usd) : null;
      if (!price || !priceUsd) return refuse('PRICE_NOT_STATED');
      // The price's own time, as CoinGecko states it; a price without one is not used.
      if (!price.updatedAt) return refuse('PRICE_OBSERVATION_TIME_UNAVAILABLE');
      const observation: PriceObservation = { asset, priceUsd, observedAt: price.updatedAt, receivedAt: now.toISOString(), source: 'COINGECKO',
        evidence: provider.mocked() ? 'MOCKED' : 'PUBLIC_READ_ONLY', provenance: { provider: 'coingecko' } };
      return observationFresh(observation, now, base.maxAgeMs) ? { ok: true, observation } : refuse('PRICE_STALE');
    } });
}
/**
 * The deployment's token source: CoinGecko, wherever the server-side CoinGecko configuration is usable (the web deployment and the Railway worker
 * read the same CoinGecko key and plan variables, docs/deploy/ENVIRONMENT.md); otherwise none, and a token rule cannot be created (PRICE_ASSET_NOT_OBSERVABLE).
 */
export function tokenSourceOf(env: Env, fetchImpl?: typeof fetch): TokenPriceSource | null { return marketSourcesOf(env, null, fetchImpl).tokens; }
const creationChecks = new WeakMap<object, TokenPriceSource>();
/**
 * BUILD-FLOFI-PRODUCT-FIX-008 (P05): whether a token has a price at all, asked when its rule is created. One provider for all of this process's requests, so
 * they share its one-minute cache and its rate-limit pauses. Never used to evaluate a rule: a check needs the price as of now (`marketSourcesOf`).
 */
export function creationPriceCheck(env: Env): TokenPriceSource | null {
  const held = creationChecks.get(env) ?? tokenSourceOf(env);
  if (held) creationChecks.set(env, held);
  return held;
}
/** Both automation sources over one provider, so they share its key, requests and rate-limit pauses. */
export function marketSourcesOf<Base extends PriceSource | null>(env: Env, base: Base, fetchImpl?: typeof fetch): { readonly price: Base; readonly tokens: TokenPriceSource | null } {
  // CG-009: a check needs the price as of now, so it does not read through Next's shared Data Cache (which answers with the previous check's
  // response while it refreshes); the provider's own one-minute cache still shares a request among the rules of one sweep.
  const provider = createCoinGeckoOnchainProvider({ env, sharedCache: false, ...fetchImpl ? { fetcher: fetchImpl } : { quota: () => deploymentCoinGeckoQuota(env) } });
  // CG-009: an observation read from the browser tests' loopback fixture server is MOCKED evidence, never a public read.
  return { price: (base && completedPriceSource(base, provider)) as Base,
    tokens: provider.plan() ? coinGeckoTokenSource(provider, provider.mocked() ? 'MOCKED' : 'PUBLIC_READ_ONLY') : null };
}

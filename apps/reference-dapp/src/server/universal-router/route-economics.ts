// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-NORA-002: total economic cost of competing bridge routes for `BEST_MINIMUM_OUTPUT` selection.
 *
 * A route's guaranteed minimum already deducts the fees its provider includes in the quote. A LayerZero OFT route also costs a messaging fee paid
 * separately in the source chain's native coin, so ranking by the minimum alone would prefer it whenever the destination amount is higher, however
 * much ETH it costs. When any candidate carries such a fee, routes are compared on two terms that are both known exactly or bounded:
 *  - `minimum`: the guaranteed output (the same token on the same destination for every candidate of one request);
 *  - `native`: everything paid outside the quote in the source chain's native coin (messaging fee and source network fee).
 * A route is ranked ahead without any price only when it dominates (at least the same minimum and at most the same native cost). Otherwise the
 * two terms are converted with verified USD prices only (the deployment's Chainlink feeds, fresh); without both prices the routes cannot be
 * compared safely and nothing is selected (`UNIVERSAL_ROUTES_NOT_COMPARABLE`). No price is assumed, and no market quote is used as a price.
 */
import type { UniversalRoute, UniversalToken } from '@defi-workflow-engine/workflow-contracts';
import { displayPriceAsset } from '../../domain/price-assets.ts';
import { feedMaxAgeMs, observationFresh, type PriceSource } from '../../automations/price-source.ts';
import { parseScaled, PRICE_SCALE } from '../../automations/decimal.ts';

/** The verified USD price of one whole token (10^decimals base units), scaled by 10^PRICE_SCALE; null when no verified, fresh price exists. */
export type UniversalPriceReader = (token: UniversalToken, now: Date) => Promise<bigint | null>;
export type RouteCost = { readonly route: UniversalRoute; readonly minimum: bigint; readonly native: bigint };

/** The deployment's verified price source as a reader of route tokens (native ETH/SOL and the issuer-canonical USDC/USDT only). */
export function verifiedUniversalPrices(source: PriceSource | null): UniversalPriceReader | undefined {
  if (!source) return undefined;
  return async (token, now) => {
    const asset = displayPriceAsset(token.kind === 'NATIVE' ? { chainId: token.chainId, decimals: token.decimals, nativeId: token.symbol }
      : { chainId: token.chainId, decimals: token.decimals, address: token.address ?? '' });
    if (!asset || !source.assets.includes(asset)) return null;
    const result = await source.observe(asset, now).catch(() => null);
    if (!result?.ok || result.observation.asset !== asset || !observationFresh(result.observation, now, feedMaxAgeMs(asset, source.maxAgeMs))) return null;
    const price = parseScaled(result.observation.priceUsd, PRICE_SCALE);
    return price !== null && price > 0n ? price : null;
  };
}

/**
 * What a route costs outside its quote, in the source chain's native coin, and whether that includes a source network fee estimate. Null when any
 * outside-quote fee is in another asset or on another chain (it cannot be added to the rest without a price).
 */
export function outsideQuoteNative(route: UniversalRoute): { readonly amount: bigint; readonly sourceGas: boolean } | null {
  let amount = 0n, sourceGas = false;
  for (const fee of route.fees) {
    if (fee.included) continue;
    if (fee.chainId !== route.sourceChain || fee.token !== 'native') return null;
    amount += BigInt(fee.amount);
    if (fee.kind === 'SOURCE_NETWORK_FEE') sourceGas = true;
  }
  return { amount, sourceGas };
}

/** Routes in order while one dominates the rest (ties keep the given preference order); stops at the first set with no dominant route. */
export function rankByDominance(costs: readonly RouteCost[]): UniversalRoute[] {
  const remaining = [...costs], ranked: UniversalRoute[] = [];
  while (remaining.length) {
    const index = remaining.findIndex(a => remaining.every(b => a.minimum >= b.minimum && a.native <= b.native));
    if (index < 0) break;
    ranked.push(remaining.splice(index, 1)[0]!.route);
  }
  return ranked;
}

/** Routes by net value in USD (guaranteed output minus native cost), with verified prices of both; ties keep the given preference order. */
export function rankByNetValue(costs: readonly RouteCost[], prices: { readonly output: bigint; readonly outputDecimals: number; readonly native: bigint;
  readonly nativeDecimals: number }): UniversalRoute[] {
  // Both terms over the common denominator 10^(outputDecimals + nativeDecimals + PRICE_SCALE): exact integer arithmetic, no rounding.
  const value = (c: RouteCost) => c.minimum * prices.output * 10n ** BigInt(prices.nativeDecimals) - c.native * prices.native * 10n ** BigInt(prices.outputDecimals);
  return costs.map((c, index) => ({ c, index, v: value(c) })).sort((a, b) => a.v === b.v ? a.index - b.index : a.v > b.v ? -1 : 1).map(e => e.c.route);
}

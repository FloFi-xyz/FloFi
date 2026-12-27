// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001 (P01): what is said of a risk, and as what. Invented answers of the sources. */
import { describe, expect, it } from 'vitest';
import type { OnchainTokenMarket, OnchainTokenMetadata } from './onchain-market';
import { lendingEvidence, materialEvidence, nativeEvidence, priceEvidence, tokenEvidence, riskSourceLines, type RiskEvidence, type TokenRisk } from './risk-evidence';

const AT = '2026-12-20T11:58:00.000Z', read = <T>(data: Partial<T>) => ({ data: data as T, retrievedAt: AT });
const metadata = (more: Partial<OnchainTokenMetadata> = {}) => read<OnchainTokenMetadata>({ mintAuthority: true, freezeAuthority: false, honeypot: 'no', holderDistribution: [{ bucket: 'top_10', percentage: 61.234 }], developerHoldingPercentage: null, launchpad: null, ...more });
const market = (...liquidity: readonly (number | null)[]) => read<OnchainTokenMarket>({ topPools: liquidity.map(liquidityUsd => ({ liquidityUsd })) as unknown as OnchainTokenMarket['topPools'] });
/** On Solana, where who can mint or freeze is stated. */
const token = (info: TokenRisk['metadata'], sold: TokenRisk['market'], orderUsd: number | null, network = 'solana') => tokenEvidence({ metadata: info, market: sold }, { network, orderUsd });
const kinds = (items: readonly RiskEvidence[]) => Object.fromEntries(items.map(item => [item.code, item.kind]));

describe('a token', () => {
  it('has what its source states as facts, with its source and time, and FloFi\'s own arithmetic as an estimate', () => {
    const items = token(metadata(), market(200_000, 1_000_000, null), 500);
    expect(kinds(items)).toEqual({ MINT_AUTHORITY: 'FACT', FREEZE_AUTHORITY: 'FACT', HONEYPOT_FLAG: 'FACT', TOP_HOLDERS: 'FACT', POOL_LIQUIDITY: 'FACT', ORDER_SHARE: 'ESTIMATE' });
    expect(items.map(({ values }) => values)).toEqual([{ present: true }, { present: false }, { flagged: false }, { percent: 61.23 }, { largestPoolUsd: 1_000_000 }, { orderUsd: 500, largestPoolUsd: 1_000_000, percent: 0.05 }]); expect(items.every(item => item.source === 'CoinGecko' && item.asOf === AT)).toBe(true);
    expect(token(metadata(), market(1_000_000), 1).at(-1)!.values.percent).toBe(0.0001);
  });
  it('says what no source stated, one thing at a time, and never fills it in', () => {
    const items = token(metadata({ mintAuthority: null, freezeAuthority: null, honeypot: 'unknown', holderDistribution: null }), null, 500); expect(kinds(items)).toEqual({ ISSUER_POWERS: 'UNAVAILABLE', HONEYPOT_FLAG: 'UNAVAILABLE', TOP_HOLDERS: 'UNAVAILABLE', POOL_LIQUIDITY: 'UNAVAILABLE' });
    expect(items.every(({ values, source, asOf }) => !Object.keys(values).length && source === null && asOf === null)).toBe(true); expect(kinds(token(metadata({ mintAuthority: null }), market(null), null))).toMatchObject({ MINT_AUTHORITY: 'UNAVAILABLE', FREEZE_AUTHORITY: 'FACT', POOL_LIQUIDITY: 'UNAVAILABLE' });
    expect(token(null, null, 5)).toEqual([{ kind: 'UNAVAILABLE', code: 'TOKEN_DATA', values: {}, source: null, asOf: null }]);
    // A source that answered that it does not know the token is not a source that failed.
    expect(tokenEvidence({ metadata: null, market: null, unknown: true }, { network: 'solana', orderUsd: 5 })).toMatchObject([{ kind: 'FACT', code: 'TOKEN_DATA', values: { known: false } }]);
  });
  it('beside a strategy keeps what can be done to its holders and what is not known, and leaves out what is only reassuring', () => {
    expect(materialEvidence(token(metadata(), market(1_000_000), 500)).map(({ code }) => code)).toEqual(['MINT_AUTHORITY', 'TOP_HOLDERS', 'ORDER_SHARE']);
    expect(materialEvidence(token(metadata({ mintAuthority: false, honeypot: 'yes', launchpad: { completed: false, graduationPercentage: 40 } }), null, 500)).map(({ code }) => code)).toEqual(['HONEYPOT_FLAG', 'TOP_HOLDERS', 'LAUNCHPAD', 'POOL_LIQUIDITY']);
  });
  it('a pool drained to zero is a fact, and is said beside a strategy; nothing can be a share of it', () => {
    const items = token(metadata({ mintAuthority: false }), market(0, null), 500); expect(items.filter(({ code }) => code === 'POOL_LIQUIDITY' || code === 'ORDER_SHARE')).toMatchObject([{ kind: 'FACT', code: 'POOL_LIQUIDITY', values: { largestPoolUsd: 0 } }]); expect(materialEvidence(items).map(({ code }) => code)).toContain('POOL_LIQUIDITY');
  });
  it('who can mint or freeze is stated for Solana alone: elsewhere the same answer claims nothing', () => {
    for (const answer of [true, false]) expect(kinds(token(metadata({ mintAuthority: answer, freezeAuthority: answer }), market(1), null, 'base')), String(answer)).toEqual({ ISSUER_POWERS: 'UNAVAILABLE', HONEYPOT_FLAG: 'FACT', TOP_HOLDERS: 'FACT', POOL_LIQUIDITY: 'FACT' });
  });
  it('an old answer is said to be old, the holders have their own time, and the line of a source has its oldest reading', () => {
    const old = '2026-12-19T16:00:00.000Z', held = '2026-12-18T00:00:00.000Z', items = tokenEvidence({ metadata: { ...metadata({ holdersUpdatedAt: held }), retrievedAt: old, stale: true }, market: market(1_000) }, { network: 'solana', orderUsd: 5 });
    expect(items.map(({ code, asOf, stale }) => [code, asOf, stale ?? false])).toEqual([['MINT_AUTHORITY', old, true], ['FREEZE_AUTHORITY', old, true], ['HONEYPOT_FLAG', old, true], ['TOP_HOLDERS', held, true], ['POOL_LIQUIDITY', AT, false], ['ORDER_SHARE', AT, false]]);
    expect(riskSourceLines([{ evidence: items }], 'PT')).toEqual(['Fonte: CoinGecko, 2026-12-18 00:00 UTC, última resposta da fonte.']); expect(riskSourceLines([{ evidence: token(metadata(), null, null) }], 'EN')).toEqual(['Source: CoinGecko, 2026-12-20 11:58 UTC.']); expect(riskSourceLines([{ evidence: [] }, {}], 'EN')).toEqual([]);
  });
});
it('a coin of its own network has no issuer; wrapped ether is a contract, and nothing is claimed of it', () => { expect(nativeEvidence('ETH')).toMatchObject({ kind: 'FACT', code: 'NO_ISSUER' }); expect(nativeEvidence('WETH')).toMatchObject({ kind: 'UNAVAILABLE', code: 'ISSUER_POWERS' }); });
it('past prices give the largest fall with its dates and the volatility, or are said to be missing', () => {
  const closes = Array.from({ length: 40 }, (_, at) => ({ day: 20_000 + at, price: at === 10 ? 200 : at === 20 ? 50 : 100 + at % 2 })), [fall, moved] = priceEvidence(closes, 20_039 * 86_400_000);
  expect(fall).toMatchObject({ kind: 'FACT', code: 'LARGEST_FALL', values: { percent: 75, from: '2024-10-04', to: '2024-11-12', high: '2024-10-14', low: '2024-10-24' }, asOf: '2024-11-12' }); expect(moved).toMatchObject({ kind: 'FACT', code: 'VOLATILITY', values: { days: 30 } });
  expect(kinds(priceEvidence([], 0))).toEqual({ PRICE_HISTORY: 'UNAVAILABLE' }); expect(kinds(priceEvidence(closes.slice(-10), 20_039 * 86_400_000))).toMatchObject({ VOLATILITY: 'UNAVAILABLE' });
});
it('a loan has the market\'s own limits, and the fall that liquidates one at the maximum, never above what is known', () => {
  const reserve = { ltvBps: 8_000, liquidationThresholdBps: 8_300, collateralEligible: true, complete: true, listed: true, verified: true, active: true, frozen: false, paused: false, isolated: false };
  // 1 − 80 / 83 = 3.614…%, cut and not rounded up.
  expect(lendingEvidence({ reserve, observedAt: AT })).toMatchObject([{ kind: 'FACT', values: { collateral: true, maxLtvPercent: 80, liquidationThresholdPercent: 83 }, asOf: AT }, { kind: 'ESTIMATE', code: 'LIQUIDATION_FALL', values: { atMaxLtvPercent: 3.61 } }]);
  expect(lendingEvidence({ reserve: { ...reserve, ltvBps: 0 }, observedAt: AT })).toMatchObject([{ values: { collateral: false } }]); for (const none of [null, ...[{ complete: false }, { listed: false }, { verified: false }].map(more => ({ reserve: { ...reserve, ...more }, observedAt: AT }))]) expect(kinds(lendingEvidence(none))).toEqual({ LENDING_LIMITS: 'UNAVAILABLE' });
  // One that takes nothing new now is no collateral, whatever its limits say, and has no "at the maximum".
  for (const more of [{ frozen: true }, { paused: true }, { active: false }]) expect(lendingEvidence({ reserve: { ...reserve, ...more }, observedAt: AT }), JSON.stringify(more)).toMatchObject([{ kind: 'FACT', values: { collateral: false, open: false } }]);
  expect(lendingEvidence({ reserve: { ...reserve, isolated: true }, observedAt: AT, as: 'WETH' })[0]).toMatchObject({ values: { isolated: true, open: true, reserve: 'WETH' } }); expect(lendingEvidence('NOT_LISTED')).toMatchObject([{ kind: 'FACT', values: { listed: false } }]);
});

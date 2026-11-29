// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { createSolanaLendingNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { solanaLendingMarketById, solanaLendingAssetOf } from '@defi-workflow-engine/action-registry';
import { compareSolanaLendingMarkets, kaminoFullRepayCeiling, jupiterLendFullRepayCeiling, simulateSolanaLending, solanaLendingApyBps, solanaLendingFullRepayCeiling, solanaLendingReasonOf, type SolanaLendingMarketView, type SolanaLendingMarketsRead } from '../src/index.js';

const NOW = Date.parse('2026-11-29T03:00:00.000Z');
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', SOL = 'So11111111111111111111111111111111111111112', OWNER = '7CC4PvqjhJUEnhqfwvsLtcMpMBGsDCEJeRZHxW8TBEKD';

function market(marketId: string, patch: Partial<SolanaLendingMarketView> = {}): SolanaLendingMarketView {
  const { profile, market: m } = solanaLendingMarketById(marketId)!;
  const asset = solanaLendingAssetOf(m, 'supply')!, debt = m.product === 'JUPITER_VAULT' ? solanaLendingAssetOf(m, 'borrow')! : null;
  const token = (a: typeof asset) => ({ mint: a.mint, symbol: a.symbol, decimals: a.decimals, amount: '1000000000000' });
  return { protocol: profile.protocol, providerLabel: profile.providerLabel, product: m.product, marketId, market: m.address, label: marketId, status: 'ACTIVE',
    asset: token(asset), debt: debt ? token(debt) : null, operations: ['supply', 'borrow', 'repay', 'withdraw'], supplyAprBps: 400, borrowAprBps: 600, rewardsAprBps: null,
    incentives: 'NOT_INCLUDED', utilizationBps: 7000, totalSupply: '1000000000000', totalBorrow: '700000000000', availableLiquidity: '300000000000', depositCapRemaining: null,
    borrowCapRemaining: null, maxLtvBps: 8000, liquidationThresholdBps: 9000, liquidationMaxLimitBps: null, borrowFactorPct: 100, liquidationPenaltyBps: 500,
    collateralEligible: m.product !== 'JUPITER_EARN', price: '1', priceQuote: 'USD', slot: 475_200_000, observedAt: new Date(NOW - 10_000).toISOString(), provenance: 'PUBLIC_READ_ONLY',
    notes: [], ...patch };
}
const read = (markets: SolanaLendingMarketView[], unavailable: SolanaLendingMarketsRead['unavailable'] = []): SolanaLendingMarketsRead => ({ markets, unavailable });

describe('Solana lending dispatch', () => {
  it('refuses a workflow without exactly one Solana lending node, before any chain read', async () => {
    const rpc = async () => { throw new Error('no RPC expected'); };
    const empty: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'wf', revision: 1, resourceEdges: [], nodes: [] };
    await expect(simulateSolanaLending(empty, OWNER, rpc)).rejects.toThrow('SOLANA_LENDING_DECLARATION_INVALID');
    const { profile, market: m } = solanaLendingMarketById('kamino-main-usdc')!;
    const node = (id: string) => createSolanaLendingNode(id, { chain: profile.chain, protocol: 'kamino-lend', operation: 'supply', market: m.address,
      asset: { mint: USDC, decimals: 6, program: 'spl-token' }, amount: '1000000', mode: 'EXACT', position: 'DEFAULT' });
    await expect(simulateSolanaLending({ ...empty, nodes: [node('a'), node('b')] }, OWNER, rpc)).rejects.toThrow('SOLANA_LENDING_ISOLATED_ONLY');
    // The u64 "everything" sentinel is never an authored amount.
    const max = createSolanaLendingNode('a', { chain: profile.chain, protocol: 'kamino-lend', operation: 'supply', market: m.address,
      asset: { mint: USDC, decimals: 6, program: 'spl-token' }, amount: '18446744073709551615', mode: 'EXACT', position: 'DEFAULT' });
    await expect(simulateSolanaLending({ ...empty, nodes: [max] }, OWNER, rpc)).rejects.toThrow('SOLANA_LENDING_AMOUNT_OUT_OF_RANGE');
  });
  it('proposes a Repay all ceiling with twice the adapter minimum headroom', () => {
    expect(kaminoFullRepayCeiling(20_000_000n)).toBe(20_020_000n);
    expect(solanaLendingFullRepayCeiling('kamino-lend', 20_000_000n)).toBe(20_040_000n);
    expect(solanaLendingFullRepayCeiling('kamino-lend', 1_000n)).toBe(1_020n);
    const jupiter = solanaLendingFullRepayCeiling('jupiter-lend', 30_000_000n);
    expect(jupiter - 30_000_000n).toBe(2n * (jupiterLendFullRepayCeiling(30_000_000n) - 30_000_000n));
    expect(() => solanaLendingFullRepayCeiling('kamino-lend', 0n)).toThrow('SOLANA_LENDING_NO_DEBT');
  });
  it('reports closed reason codes only', () => {
    expect(solanaLendingReasonOf(new Error('KAMINO_LEND_RPC_INVALID'))).toBe('KAMINO_LEND_RPC_INVALID');
    expect(solanaLendingReasonOf(new Error('fetch failed: https://rpc.example/?api-key=secret'))).toBe('SOLANA_LENDING_READ_FAILED');
    expect(solanaLendingReasonOf('x')).toBe('SOLANA_LENDING_READ_FAILED');
  });
});

describe('Solana lending market comparison', () => {
  it('ranks supply by the base APR, shows incentives separately and never ranks them', () => {
    const result = compareSolanaLendingMarkets(read([
      market('kamino-main-usdc', { supplyAprBps: 410 }),
      market('jupiter-lend-earn-usdc', { supplyAprBps: 390, rewardsAprBps: 150, incentives: 'INCLUDED_SEPARATELY' }),
    ]), { operation: 'supply', mint: USDC, now: NOW });
    expect(result.rule).toBe('HIGHEST_BASE_SUPPLY_APR_THEN_LIQUIDITY');
    expect(result.leader).toBe('kamino-main-usdc');
    expect(result.candidates.map(c => [c.marketId, c.rank, c.aprBps, c.rewardsAprBps])).toEqual([['kamino-main-usdc', 1, 410, null], ['jupiter-lend-earn-usdc', 2, 390, 150]]);
    expect(result.candidates[1]).toMatchObject({ collateralEligible: false, apyBps: solanaLendingApyBps(390) });
    expect(result.notes).toEqual(expect.arrayContaining(['RATES_ARE_VARIABLE', 'INCENTIVES_EXCLUDED_FROM_RANKING', 'EARN_NOT_COLLATERAL']));
  });
  it('derives APY from APR by continuous compounding and keeps both', () => {
    expect(solanaLendingApyBps(0)).toBe(0);
    expect(solanaLendingApyBps(500)).toBe(512);
    expect(solanaLendingApyBps(null)).toBeNull();
    // A negative APR (a vault's negative rate magnifier) keeps its sign, rounded toward zero.
    expect(solanaLendingApyBps(-1)).toBe(0);
    expect(solanaLendingApyBps(-500)).toBe(-487);
  });
  it('ranks borrow by the lowest base APR across Kamino reserves and Jupiter vault debt, and lists vault collateral', () => {
    const result = compareSolanaLendingMarkets(read([
      market('kamino-main-usdc', { borrowAprBps: 640 }),
      market('jupiter-lend-vault-1', { borrowAprBps: 590 }),
      market('jupiter-lend-vault-2', { borrowAprBps: 500 }),
    ]), { operation: 'borrow', mint: USDC, now: NOW });
    // Vault 2 lends USDT, not USDC: it never matches a USDC borrow.
    expect(result.candidates.map(c => c.marketId)).toEqual(['jupiter-lend-vault-1', 'kamino-main-usdc']);
    expect(result.candidates[0]).toMatchObject({ rank: 1, collateral: { mint: SOL } });
    const filtered = compareSolanaLendingMarkets(read([market('jupiter-lend-vault-1')]), { operation: 'borrow', mint: USDC, collateralMint: USDC, now: NOW });
    expect(filtered.candidates).toEqual([]);
    expect(filtered.notes[0]).toBe('NO_ELIGIBLE_MARKET');
  });
  it('ranks a negative vault borrow APR (negative rate magnifier) by the same signed value it shows, with a signed APY', () => {
    const result = compareSolanaLendingMarkets(read([market('kamino-main-usdc', { borrowAprBps: 640 }), market('jupiter-lend-vault-1', { borrowAprBps: -120 })]),
      { operation: 'borrow', mint: USDC, now: NOW });
    expect(result.candidates.map(c => [c.marketId, c.rank, c.aprBps, c.apyBps])).toEqual([['jupiter-lend-vault-1', 1, -120, solanaLendingApyBps(-120)],
      ['kamino-main-usdc', 2, 640, solanaLendingApyBps(640)]]);
    expect(result.candidates[0]!.apyBps).toBeLessThan(0);
  });
  it('lists stale, unavailable, mocked, capped and illiquid markets with closed reasons and never ranks them', () => {
    const result = compareSolanaLendingMarkets(read([
      market('kamino-main-usdc', { observedAt: new Date(NOW - 121_000).toISOString() }),
      market('jupiter-lend-earn-usdc', { status: 'UNAVAILABLE' }),
    ], [{ protocol: 'kamino-lend', reason: 'KAMINO_LEND_RPC_INVALID' }]), { operation: 'supply', mint: USDC, now: NOW });
    expect(result.leader).toBeNull();
    expect(result.candidates.map(c => [c.marketId, c.eligible, c.reasons])).toEqual([['jupiter-lend-earn-usdc', false, ['MARKET_UNAVAILABLE']], ['kamino-main-usdc', false, ['STALE']]]);
    expect(result.notes).toEqual(expect.arrayContaining(['NO_ELIGIBLE_MARKET', 'PROTOCOL_UNAVAILABLE:kamino-lend:KAMINO_LEND_RPC_INVALID']));
    const borrow = compareSolanaLendingMarkets(read([
      market('kamino-main-usdc', { availableLiquidity: '100', provenance: 'MOCKED' }),
      market('jupiter-lend-vault-1', { borrowCapRemaining: '50' }),
    ]), { operation: 'borrow', mint: USDC, amount: 101n, now: NOW });
    expect(borrow.candidates.map(c => [c.marketId, c.reasons])).toEqual([['jupiter-lend-vault-1', ['CAP_EXCEEDED']], ['kamino-main-usdc', ['NOT_A_CHAIN_READ', 'LIQUIDITY_INSUFFICIENT']]]);
  });
  it('never ranks a market whose cap has nothing left, or a borrow market with no liquidity, even without an amount', () => {
    const supply = compareSolanaLendingMarkets(read([market('kamino-main-usdc', { depositCapRemaining: '0' }), market('jupiter-lend-earn-usdc')]),
      { operation: 'supply', mint: USDC, now: NOW });
    expect(supply.candidates.map(c => [c.marketId, c.rank, c.reasons])).toEqual([['jupiter-lend-earn-usdc', 1, []], ['kamino-main-usdc', null, ['CAP_EXCEEDED']]]);
    const borrow = compareSolanaLendingMarkets(read([market('kamino-main-usdc', { availableLiquidity: '0' }), market('jupiter-lend-vault-1', { borrowCapRemaining: '0' })]),
      { operation: 'borrow', mint: USDC, now: NOW });
    expect(borrow.candidates.map(c => [c.marketId, c.rank, c.reasons])).toEqual([['jupiter-lend-vault-1', null, ['CAP_EXCEEDED']], ['kamino-main-usdc', null, ['LIQUIDITY_INSUFFICIENT']]]);
    expect([borrow.leader, borrow.notes[0]]).toEqual([null, 'NO_ELIGIBLE_MARKET']);
    // An unread (null) cap or liquidity is not "nothing left": it ranks without an amount, and an amount still needs a known liquidity to borrow.
    const unread = compareSolanaLendingMarkets(read([market('kamino-main-usdc', { availableLiquidity: null, borrowCapRemaining: null })]), { operation: 'borrow', mint: USDC, now: NOW });
    expect(unread.leader).toBe('kamino-main-usdc');
    expect(compareSolanaLendingMarkets(read([market('kamino-main-usdc', { availableLiquidity: null })]), { operation: 'borrow', mint: USDC, amount: 1n, now: NOW }).candidates[0]!.reasons)
      .toEqual(['LIQUIDITY_INSUFFICIENT']);
  });
  it('treats a vault deposit as collateral, listed with its rate but not ranked against yield deposits', () => {
    const result = compareSolanaLendingMarkets(read([market('kamino-main-sol'), market('jupiter-lend-earn-sol'), market('jupiter-lend-vault-1')]),
      { operation: 'supply', mint: SOL, now: NOW });
    expect(result.candidates.find(c => c.marketId === 'jupiter-lend-vault-1')).toMatchObject({ rank: null, eligible: false, reasons: ['COLLATERAL_ONLY'], aprBps: 400 });
    expect(result.candidates.filter(c => c.rank !== null).map(c => c.marketId)).toEqual(['jupiter-lend-earn-sol', 'kamino-main-sol']);
  });
  it('is deterministic: ties break by liquidity, then market id', () => {
    const a = compareSolanaLendingMarkets(read([market('kamino-main-usdc', { availableLiquidity: '5' }), market('jupiter-lend-earn-usdc', { availableLiquidity: '9' })]),
      { operation: 'supply', mint: USDC, now: NOW });
    expect(a.leader).toBe('jupiter-lend-earn-usdc');
    const b = compareSolanaLendingMarkets(read([market('jupiter-lend-earn-usdc'), market('kamino-main-usdc')]), { operation: 'supply', mint: USDC, now: NOW });
    const c = compareSolanaLendingMarkets(read([market('kamino-main-usdc'), market('jupiter-lend-earn-usdc')]), { operation: 'supply', mint: USDC, now: NOW });
    expect(b).toEqual(c);
    expect(() => compareSolanaLendingMarkets(read([]), { operation: 'supply', mint: USDC, amount: 0n, now: NOW })).toThrow('SOLANA_LENDING_COMPARISON_INVALID');
  });
});

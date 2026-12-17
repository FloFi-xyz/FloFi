// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PRODUCT-FIX-002 (P03, P04, P05): Portfolio liquidity card figures, the collect capability, protocol links and stablecoin freshness. */
import { describe, expect, it } from 'vitest';
import { compactDecimal, fullRange, positionValuation, rangeDisplay } from './liquidity-position-display';
import { liquidityPositionOperations, type LiquidityPositionView } from './liquidity-positions';
import { aaveMarketLink, lendingPositionLink, liquidityPositionLink, PROTOCOL_LINK_HOSTS } from './protocol-links';
import { feedMaxAgeMs, FEED_HEARTBEAT_MAX_AGE_MS } from '../automations/price-source';
import { valuePositionAmounts } from '../server/defi-positions';

const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const ref = { protocol: 'UNISWAP_V3', chain: 'eip155:8453', network: 'Base', manager: '0x03a520b32c04bf3beef7beb72e919cf822ed34f1', pool: '0x' + 'a'.repeat(40),
  positionId: '6625476', owner: '0x' + 'b'.repeat(40) } as const;
const valued = (usd: string) => ({ usd, observedAt: new Date(NOW - 1_000).toISOString(), expiresAt: new Date(NOW + 60_000).toISOString() });

describe('P03: compact, readable liquidity figures', () => {
  it('shortens long decimals to six significant figures in the reader\'s separators, never showing a tiny nonzero value as 0', () => {
    expect(compactDecimal('3456.789012345678901234', 'EN')).toBe('3,456.79');
    expect(compactDecimal('3456.789012345678901234', 'PT')).toBe('3.456,79');
    expect(compactDecimal('0.000289201234567891234', 'EN')).toBe('0.000289201');
    expect(compactDecimal('0.000000000000000000000000000000000002', 'EN')).toBe('2 × 10⁻³⁶');
    expect(compactDecimal('0.00000025', 'PT')).toBe('2,5 × 10⁻⁷');
    expect(compactDecimal('0', 'EN')).toBe('0');
    expect(compactDecimal('340256786836388094070642339899681172762184831912.0', 'EN')).toBe('3.403 × 10⁴⁷');
    expect(compactDecimal('2500000000', 'EN')).toBe('2.5B');
  });
  it('names a whole-range position instead of printing its extreme bounds; a real range keeps its short bounds and exact title', () => {
    const view = { ref, feeTier: 500, tickLower: -887_270, tickUpper: 887_270, lowerPrice: '0.0000000000000000000000000000000000000029389', upperPrice: '340256786836388094070642339899681172762184831912' };
    expect(fullRange(view)).toBe(true);
    expect(rangeDisplay(view, 'EN').full).toBe(true);
    expect(fullRange({ ...view, feeTier: 3_000, tickLower: -887_220, tickUpper: 887_220 })).toBe(true);
    const narrow = { ...view, tickLower: -197_000, tickUpper: -195_500, lowerPrice: '3011.123456789012345', upperPrice: '3499.987654321098765' };
    expect(rangeDisplay(narrow, 'EN')).toEqual({ full: false, lower: '3,011.12', upper: '3,499.99', exact: '3011.123456789012345 – 3499.987654321098765' });
    expect(fullRange({ ...ref, ref: { ...ref, protocol: 'ORCA' } as never, feeTier: 0, tickLower: -443_584, tickUpper: 443_584 })).toBe(true);
  });
  it('values a position completely, partially (naming what is unpriced, never as the total) or not at all', () => {
    const weth = { symbol: 'WETH', units: '671728000000000000', valuation: valued('2015.18') };
    const usdc = { symbol: 'USDC', units: '2016460000', valuation: valued('2016.46') };
    expect(positionValuation([weth, usdc], NOW)).toEqual({ kind: 'COMPLETE', usd: '4031.64' });
    expect(positionValuation([weth, { ...usdc, valuation: null }], NOW)).toEqual({ kind: 'PARTIAL', usd: '2015.18', unpriced: ['USDC'] });
    expect(positionValuation([weth, { ...usdc, valuation: { ...valued('1'), expiresAt: new Date(NOW - 1).toISOString() } }], NOW).kind).toBe('PARTIAL');
    expect(positionValuation([{ ...weth, valuation: null }, { ...usdc, units: null, valuation: null }], NOW)).toEqual({ kind: 'NONE', unpriced: ['WETH', 'USDC'] });
  });
  it('values USDC from its own Chainlink feed under the feed\'s 24-hour heartbeat (it was stale under the one-hour default), never assumed $1', () => {
    expect(feedMaxAgeMs('USDC', 3_600_000)).toBe(FEED_HEARTBEAT_MAX_AGE_MS.USDC);
    expect(feedMaxAgeMs('ETH', 3_600_000)).toBe(3_600_000);
    const asset = { address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', symbol: 'USDC', decimals: 6, units: '2016460000' };
    const observation = { asset: 'USDC' as const, priceUsd: '0.99990000', observedAt: new Date(NOW - 6 * 3_600_000).toISOString(), receivedAt: new Date(NOW).toISOString(),
      source: 'CHAINLINK' as const, evidence: 'PUBLIC_READ_ONLY' as const, provenance: {} };
    expect(valuePositionAmounts(asset, observation, 3_600_000, new Date(NOW)).valuation?.usd).toBe('2016.26');
    // Past the heartbeat bound it is stale; an ETH answer six hours old is stale under the configured hour.
    expect(valuePositionAmounts(asset, { ...observation, observedAt: new Date(NOW - 26 * 3_600_000).toISOString() }, 3_600_000, new Date(NOW)).valuation).toBeNull();
    expect(valuePositionAmounts({ ...asset, symbol: 'WETH', decimals: 18, units: '1000000000000000000' }, { ...observation, asset: 'ETH', priceUsd: '3000' }, 3_600_000, new Date(NOW)).valuation).toBeNull();
  });
});

describe('P04: Collect fees is offered only when the protocol would pay something', () => {
  const base = { manageable: { ok: true } as const, liquidity: '1000', recordedOwed: ['0', '0'] as const };
  it('hides Collect when the collect read pays exactly zero and nothing is recorded; keeps Remove and Close', () => {
    expect(liquidityPositionOperations({ ...base, collectable: ['0', '0'] })).toEqual(['DECREASE', 'EXIT']);
    expect(liquidityPositionOperations({ ...base, collectable: ['5', '0'] })).toEqual(['COLLECT', 'DECREASE', 'EXIT']);
    // Not read (Orca, or the read failed): offered, and the simulation decides.
    expect(liquidityPositionOperations({ ...base, collectable: null })).toEqual(['COLLECT', 'DECREASE', 'EXIT']);
    expect(liquidityPositionOperations({ ...base, liquidity: '0', recordedOwed: ['3', '0'], collectable: ['3', '0'] })).toEqual(['COLLECT', 'EXIT']);
  });
});

describe('P05: official protocol links', () => {
  it('deep-links a Uniswap position on its chain, and falls back to the positions list where no chain slug is verified', () => {
    expect(liquidityPositionLink({ ref } as Pick<LiquidityPositionView, 'ref'>)).toEqual({ protocol: 'Uniswap', url: 'https://app.uniswap.org/positions/v3/base/6625476' });
    expect(liquidityPositionLink({ ref: { ...ref, chain: 'eip155:42161' } })?.url).toBe('https://app.uniswap.org/positions/v3/arbitrum/6625476');
    expect(liquidityPositionLink({ ref: { ...ref, chain: 'eip155:1' } })?.url).toBe('https://app.uniswap.org/positions/v3/ethereum/6625476');
    expect(liquidityPositionLink({ ref: { ...ref, chain: 'eip155:4663' } })?.url).toBe('https://app.uniswap.org/positions');
    expect(liquidityPositionLink({ ref: { ...ref, protocol: 'ORCA' } as never })?.url).toBe('https://www.orca.so/portfolio');
  });
  it('links Aave V3 markets, Kamino and Jupiter Lend, only on allowlisted HTTPS hosts and with no owner identifier', () => {
    expect(aaveMarketLink('eip155:8453')?.url).toBe('https://app.aave.com/dashboard?marketName=proto_base_v3');
    expect(aaveMarketLink('eip155:84532')).toBeNull();
    expect(lendingPositionLink({ ref: { kind: 'JUPITER_VAULT' } } as never)?.url).toBe('https://jup.ag/lend/borrow');
    expect(lendingPositionLink({ ref: { kind: 'JUPITER_EARN' } } as never)?.url).toBe('https://jup.ag/lend/earn');
    expect(lendingPositionLink({ ref: { kind: 'KAMINO_OBLIGATION' } } as never)?.url).toBe('https://kamino.com/');
    for (const link of [liquidityPositionLink({ ref }), aaveMarketLink('eip155:1')]) {
      const url = new URL(link!.url);
      expect(url.protocol).toBe('https:');
      expect(PROTOCOL_LINK_HOSTS).toContain(url.hostname);
      expect(link!.url).not.toContain(ref.owner.slice(2));
    }
  });
});

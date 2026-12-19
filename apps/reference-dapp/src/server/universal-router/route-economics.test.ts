// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-NORA-002: route comparison on total economic cost — outside-quote costs, dominance, net value at verified prices only. */
import { describe, expect, it } from 'vitest';
import { NORA_BRS } from '@defi-workflow-engine/action-registry';
import type { UniversalRoute, UniversalRouteFee } from '@defi-workflow-engine/workflow-contracts';
import type { PriceSource } from '../../automations/price-source.ts';
import { outsideQuoteNative, rankByDominance, rankByNetValue, verifiedUniversalPrices } from './route-economics.ts';

const BASE = 'eip155:8453', BRS = NORA_BRS.evm[BASE]!;
const fee = (kind: UniversalRouteFee['kind'], amount: string, included = false, token = 'native', chainId = BASE): UniversalRouteFee =>
  ({ kind, label: kind, chainId, token, decimals: 18, symbol: 'ETH', amount, included, recipient: null });
const route = (id: string, minimumOutput: string, fees: UniversalRouteFee[]) => ({ provider: id, sourceChain: BASE, minimumOutput, fees }) as unknown as UniversalRoute;

describe('BUILD-NORA-002: route economics', () => {
  it('adds only outside-quote fees paid in the source native coin; anything else cannot be added without a price', () => {
    expect(outsideQuoteNative(route('a', '1', [fee('MESSAGING_FEE', '100'), fee('SOURCE_NETWORK_FEE', '5'), fee('RELAYER_SERVICE', '9', true, BRS)])))
      .toEqual({ amount: 105n, sourceGas: true });
    expect(outsideQuoteNative(route('a', '1', [fee('MESSAGING_FEE', '100')]))).toEqual({ amount: 100n, sourceGas: false });
    expect(outsideQuoteNative(route('a', '1', [fee('BRIDGE_OTHER', '7', false, BRS)]))).toBeNull();
    expect(outsideQuoteNative(route('a', '1', [fee('SOURCE_NETWORK_FEE', '7', false, 'native', 'eip155:1')]))).toBeNull();
  });

  it('orders by dominance only as far as one route dominates the rest; ties keep the preference order', () => {
    const a = route('a', '100', []), b = route('b', '99', []), c = route('c', '101', []);
    expect(rankByDominance([{ route: a, minimum: 100n, native: 10n }, { route: b, minimum: 99n, native: 20n }])).toEqual([a, b]);
    expect(rankByDominance([{ route: b, minimum: 100n, native: 10n }, { route: a, minimum: 100n, native: 10n }])).toEqual([b, a]);
    expect(rankByDominance([{ route: a, minimum: 100n, native: 10n }, { route: c, minimum: 101n, native: 20n }])).toEqual([]);
    expect(rankByDominance([{ route: a, minimum: 100n, native: 10n }, { route: b, minimum: 99n, native: 20n }, { route: c, minimum: 101n, native: 30n }]))
      .toEqual([]);
  });

  it('net value: exact integer arithmetic over both tokens\' decimals', () => {
    const lz = route('layerzero', '100000000', []), relay = route('relay', '99500000', []);
    const costs = [{ route: relay, minimum: 99_500_000n, native: 30_000n }, { route: lz, minimum: 100_000_000n, native: 2_321_003_086_776_624n }];
    // BRS at $0.175 (6 decimals), ETH at $3,000 (18 decimals): LayerZero nets ~$10.54, Relay ~$17.41.
    expect(rankByNetValue(costs, { output: 17_500_000n, outputDecimals: 6, native: 300_000_000_000n, nativeDecimals: 18 })).toEqual([relay, lz]);
    expect(rankByNetValue(costs, { output: 17_500_000n, outputDecimals: 6, native: 100_000_000n, nativeDecimals: 18 })).toEqual([lz, relay]);
  });

  it('reads only fresh verified feeds of native ETH/SOL and canonical USDC/USDT; BRS has none', async () => {
    const now = new Date('2026-12-18T15:00:00.000Z');
    const source = (observedAt: string, asset = 'ETH'): PriceSource => ({ id: 'chainlink', maxAgeMs: 3_600_000, assets: ['ETH', 'USDC'],
      observe: async a => ({ ok: true, observation: { asset: asset as 'ETH', priceUsd: a === 'ETH' ? '3000.12345678' : '1', observedAt, receivedAt: observedAt,
        source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY', provenance: {} } }) });
    const eth = { chainId: BASE, kind: 'NATIVE' as const, address: null, decimals: 18, symbol: 'ETH' };
    const brs = { chainId: BASE, kind: 'TOKEN' as const, address: BRS, decimals: 6, symbol: 'BRS' };
    expect(await verifiedUniversalPrices(source('2026-12-18T14:30:00.000Z'))!(eth, now)).toBe(300_012_345_678n);
    expect(await verifiedUniversalPrices(source('2026-12-18T13:00:00.000Z'))!(eth, now)).toBeNull();
    expect(await verifiedUniversalPrices(source('2026-12-18T14:30:00.000Z', 'USDC'))!(eth, now)).toBeNull();
    expect(await verifiedUniversalPrices(source('2026-12-18T14:30:00.000Z'))!(brs, now)).toBeNull();
    expect(verifiedUniversalPrices(null)).toBeUndefined();
  });
});

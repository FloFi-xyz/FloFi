// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { JUPITER_PERPS_ASSETS, JUPITER_PERPS_MAINNET as P, SOLANA_MAINNET_TOKENS as T, executionCapabilityRegistry, jupiterPerpsCollateralCustody, jupiterPerpsMarket,
  jupiterPerpsMarketByCustody, resolveNodeCapability } from '../src/index.js';

const anchor = (kind: 'global' | 'account', name: string) => createHash('sha256').update(`${kind}:${name}`).digest('hex').slice(0, 16);

describe('Jupiter Perps registry profile', () => {
  it('is Solana mainnet-beta, the official Perps API, real funds', () => {
    expect(P).toMatchObject({ cluster: 'mainnet-beta', chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', protocol: 'jupiter-perps', adapterId: 'jupiter.perps', providerLabel: 'Jupiter Perps',
      environment: 'MAINNET', provenance: 'PUBLIC_MAINNET', realFunds: true, api: 'https://perps-api.jup.ag/v2', usdDecimals: 6 });
    expect(P.endpoints).toEqual({ increase: '/positions/increase', decrease: '/positions/decrease', positions: '/positions', execute: '/transaction/execute' });
    expect(P.executeActions).toEqual({ open: 'increase-position', close: 'decrease-position' });
    expect(Object.isFrozen(P) && Object.isFrozen(P.programs) && Object.isFrozen(P.markets) && Object.isFrozen(P.instructions)).toBe(true);
  });
  it('lists SOL, BTC and ETH, and USDC as the only input and proceeds token', () => {
    expect(JUPITER_PERPS_ASSETS).toEqual(['SOL', 'BTC', 'ETH']);
    expect(P.markets.map(m => [m.asset, m.label, m.custody.decimals])).toEqual([['SOL', 'SOL-PERP', 9], ['BTC', 'BTC-PERP', 8], ['ETH', 'ETH-PERP', 8]]);
    expect(P.collateral).toMatchObject({ symbol: 'USDC', mint: T.USDC.mint, decimals: 6 });
    expect(jupiterPerpsMarket('SOL')!.custody.mint).toBe(T.SOL.mint);
    expect(jupiterPerpsMarket('DOGE')).toBeNull();
    for (const m of P.markets) {
      expect(jupiterPerpsMarketByCustody(m.custody.custody)).toBe(m);
      // A long is collateralised by the market token, a short by USDC.
      expect(jupiterPerpsCollateralCustody(m, 'long')).toBe(m.custody);
      expect(jupiterPerpsCollateralCustody(m, 'short')).toBe(P.collateral);
    }
    const addresses = [...P.markets.map(m => m.custody), P.collateral].flatMap(c => [c.custody, c.mint, c.dovesPrice, c.tokenAccount]);
    expect(new Set(addresses).size).toBe(addresses.length);
  });
  it('pins the Anchor discriminators of the only Perps instructions a transaction may carry', () => {
    expect(P.instructions).toEqual({ instantIncreasePosition: anchor('global', 'instant_increase_position'), instantIncreasePositionPreSwap: anchor('global', 'instant_increase_position_pre_swap'),
      setTokenLedger: anchor('global', 'set_token_ledger'), instantDecreasePosition2: anchor('global', 'instant_decrease_position2'), swapWithTokenLedger: anchor('global', 'swap_with_token_ledger') });
    expect(P.positionAccount.discriminator).toBe(anchor('account', 'Position'));
  });
  it('bounds cost and staleness, never the trade', () => {
    expect(P).toMatchObject({ signatures: 3, baseFeeLamports: '5000', defaultSlippageBps: 200, minimumSlippageBps: 1, maximumSlippageBps: 1000, reviewTtlSeconds: 60, signWindowSeconds: 25 });
    expect('minimumCollateral' in P || 'maximumLeverage' in P || 'maximumCollateral' in P).toBe(false);
    expect(P.explorerTx('abc')).toBe('https://solscan.io/tx/abc');
  });
  it('registers both actions for mainnet owner execution and nowhere else', () => {
    const rows = executionCapabilityRegistry.filter(row => row.adapterId === 'jupiter.perps');
    expect(rows.map(row => [row.actionType, row.chainId, row.environment]).sort()).toEqual([['perp.position.close', P.chain, 'MAINNET'], ['perp.position.open', P.chain, 'MAINNET']]);
    const node = (actionType: string, adapter = 'jupiter.perps') => ({ nodeId: 'n', actionType, chainId: P.chain, adapterConstraints: { adapters: [{ id: adapter, version: '1.0.0' }], protocols: ['jupiter-perps'] },
      requiredAuthorizationClass: 'MODE_A' });
    // Owner execution is implemented; none is demonstrated, so no evidence ceiling is claimed.
    expect(resolveNodeCapability(node('perp.position.open') as never, { environment: 'MAINNET' })).toMatchObject({ profile: { adapterId: 'jupiter.perps', evidenceMaturity: null },
      evidenceCeiling: null, blockers: [] });
    for (const environment of ['PUBLIC_TESTNET', 'LOCAL_FORK', 'MOCK'])
      expect(resolveNodeCapability(node('perp.position.open') as never, { environment }).profile).toBeNull();
    expect(resolveNodeCapability(node('perp.position.open', 'hyperliquid.perps') as never, { environment: 'MAINNET' }).profile).toBeNull();
    expect(resolveNodeCapability(node('perp.position.limit') as never, { environment: 'MAINNET' }).profile).toBeNull();
  });
});

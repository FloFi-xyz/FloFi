// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { createSolanaLendingWorkflowNode, lendingProtocolOf, solanaLendingDetails, solanaLendingMarketFor, solanaLendingMarketOptions, solanaLendingSymbols,
  SOLANA_LENDING_PROTOCOL_LABELS } from './solana-lending-authoring';
import { createAuthoredSupply } from './supply-authoring';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
describe('Solana lending authoring', () => {
  it('lists the pinned markets per protocol and action, by exact asset', () => {
    expect(SOLANA_LENDING_PROTOCOL_LABELS).toEqual({ 'kamino-lend': 'Kamino Lend', 'jupiter-lend': 'Jupiter Lend' });
    expect(solanaLendingMarketOptions('kamino-lend', 'supply').map(o => o.marketId)).toEqual(['kamino-main-sol', 'kamino-main-usdc', 'kamino-main-usdt']);
    expect(solanaLendingMarketOptions('jupiter-lend', 'borrow').map(o => [o.marketId, o.asset.symbol, o.collateral?.symbol])).toEqual([
      ['jupiter-lend-vault-1', 'USDC', 'SOL'], ['jupiter-lend-vault-2', 'USDT', 'SOL']]);
    expect(solanaLendingSymbols('jupiter-lend', 'supply')).toEqual(['SOL', 'USDC', 'USDT']);
    expect(solanaLendingMarketOptions('jupiter-lend', 'supply', USDC).map(o => [o.marketId, o.collateralEligible])).toEqual([['jupiter-lend-earn-usdc', false]]);
  });
  it('names a market by symbol only when exactly one exists', () => {
    expect(solanaLendingMarketFor('kamino-lend', 'supply', 'usdc')?.marketId).toBe('kamino-main-usdc');
    // Jupiter Lend SOL deposits exist in Earn and in both Borrow vaults: an explicit choice is required.
    expect(solanaLendingMarketFor('jupiter-lend', 'supply', 'SOL')).toBeNull();
    expect(solanaLendingMarketFor('jupiter-lend', 'supply', 'SOL', 'JUPITER_EARN')?.marketId).toBe('jupiter-lend-earn-sol');
    expect(solanaLendingMarketFor('jupiter-lend', 'supply', 'SOL', 'JUPITER_VAULT', 'USDT')?.marketId).toBe('jupiter-lend-vault-2');
  });
  it('authors the canonical node and reads it back exactly', () => {
    const node = createSolanaLendingWorkflowNode('node-001', { protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '100' });
    expect(node).toMatchObject({ actionType: 'supply', requiredCapabilities: ['kamino-lend.supply'], adapterConstraints: { protocols: ['kamino-lend'] } });
    expect(solanaLendingDetails(node)).toMatchObject({ protocol: 'kamino-lend', providerLabel: 'Kamino Lend', amount: '100', units: '100000000', mode: 'EXACT', position: 'DEFAULT',
      asset: { symbol: 'USDC', mint: USDC, decimals: 6 } });
    const repay = createSolanaLendingWorkflowNode('node-002', { protocol: 'jupiter-lend', action: 'repay', marketId: 'jupiter-lend-vault-1', amount: '25.5', mode: 'FULL' });
    expect(solanaLendingDetails(repay)).toMatchObject({ marketId: 'jupiter-lend-vault-1', action: 'repay', mode: 'FULL', amount: '25.5', asset: { symbol: 'USDC' } });
    expect(lendingProtocolOf(repay)).toBe('jupiter-lend');
  });
  it('refuses wrong protocol, unsupported operation, FULL supply and excess precision with closed codes', () => {
    expect(() => createSolanaLendingWorkflowNode('n', { protocol: 'jupiter-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '1' })).toThrow('SOLANA_LENDING_MARKET_UNSUPPORTED');
    expect(() => createSolanaLendingWorkflowNode('n', { protocol: 'jupiter-lend', action: 'borrow', marketId: 'jupiter-lend-earn-usdc', amount: '1' })).toThrow('SOLANA_LENDING_OPERATION_UNSUPPORTED');
    expect(() => createSolanaLendingWorkflowNode('n', { protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '1', mode: 'FULL' })).toThrow('SOLANA_LENDING_FULL_UNSUPPORTED');
    expect(() => createSolanaLendingWorkflowNode('n', { protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '1.0000001' })).toThrow('SOLANA_LENDING_AMOUNT_PRECISION');
    expect(() => createSolanaLendingWorkflowNode('n', { protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '0' })).toThrow('SOLANA_LENDING_AMOUNT_INVALID');
  });
  it('keeps the two families apart: Aave nodes are never read as Solana lending, and the reverse', () => {
    const aave = createAuthoredSupply('node-001', { network: 'Base', asset: 'USDC', amount: '1', beneficiary: '0x00000000000000000000000000000000000000a1' });
    expect(solanaLendingDetails(aave)).toBeNull();
    expect(lendingProtocolOf(aave)).toBe('aave-v3');
    expect(lendingProtocolOf({ actionType: 'swap', chainId: 'eip155:8453' })).toBeNull();
  });
});

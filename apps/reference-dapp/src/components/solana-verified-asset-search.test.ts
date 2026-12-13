// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { parseJupiterVerifiedCatalog, searchSolanaCatalog } from '../domain/solana-asset-catalog';
const catalog = parseJupiterVerifiedCatalog(JSON.stringify([
  { id: SOLANA_MAINNET_TOKENS.USDC.mint, symbol: 'USDC', name: 'USD Coin', decimals: 6, isVerified: true, tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
  { id: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP', name: 'Jupiter', decimals: 6, isVerified: true, tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
]), '2026-10-26T00:00:00.000Z');
describe('Solana catalog search', () => {
  it('searches the validated source beyond the original three shortcuts', () => {
    expect(searchSolanaCatalog(catalog.assets, 'Jupiter').map(t => t.symbol)).toEqual(['JUP']);
    expect(searchSolanaCatalog(catalog.assets, 'jup')).toHaveLength(1);
  });
  it('searches by mint and does not invent unknown assets', () => {
    expect(searchSolanaCatalog(catalog.assets, SOLANA_MAINNET_TOKENS.USDC.mint)[0]!.symbol).toBe('USDC');
    expect(searchSolanaCatalog(catalog.assets, 'not-a-token')).toEqual([]);
  });
});
// BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P01): the catalog marks a Token-2022 mint as it declares it, so a swap selector can leave it out.
describe('P01 Token-2022 entries of the verified catalog', () => {
  const T22 = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
  const marked = parseJupiterVerifiedCatalog(JSON.stringify([
    { id: SOLANA_MAINNET_TOKENS.USDC.mint, symbol: 'USDC', name: 'USD Coin', decimals: 6, isVerified: true, tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
    { id: T22, symbol: 'PYUSD', name: 'PayPal USD', decimals: 6, isVerified: true, tokenProgram: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' },
  ]), '2026-12-13T00:00:00.000Z');
  it('marks only Token-2022 mints; a classic SPL mint keeps its record unchanged', () => {
    expect(marked.assets.find(t => t.mint === T22)?.program).toBe('TOKEN_2022');
    expect(marked.assets.find(t => t.symbol === 'USDC')).not.toHaveProperty('program');
    const swappable = marked.assets.filter(asset => asset.program !== 'TOKEN_2022');
    expect(searchSolanaCatalog(swappable, 'PayPal')).toEqual([]);
    expect(searchSolanaCatalog(marked.assets, 'PayPal').map(t => t.mint)).toEqual([T22]);
  });
});

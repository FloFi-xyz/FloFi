// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BASE_BASE_ASSETS, ETHEREUM_BASE_ASSETS, ARBITRUM_BASE_ASSETS, ROBINHOOD_BASE_ASSETS, NORA_BRS, NORA_BRS_CHAINS, NORA_BRS_SOURCE, SOLANA_BATCH_PAYMENT,
  SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS, SOLANA_MAINNET_TRANSFER, SOLANA_DEVNET_TOKENS, SOLANA_DEVNET_TRANSFER, catalogAsset, catalogAssetsByName,
  isNoraBrs, parseBaseTokenList, registeredStablecoinCurrency, searchAssets, solanaBatchPaymentAsset, solanaSwapTokenOn, solanaTokenByMint, solanaTransferAsset,
  trustedAssetLogo } from '../src/index.js';

/** BUILD-NORA-001: Nora's BRS as published on https://docs.nora.finance/integrate/addresses (production identities, read 2026-12-18). */
const SOLANA_MINT = 'BRSxQRUaGswjLs7ewcH7uXj3r7SgmfKSSLLXyCKHZtUo';
const EVM = '0x0000006238e3c7797ae71827da303560bae1b125';
// Nora's sandbox identities (devnet, Sepolia, Base Sepolia): a different asset, never registered.
const SANDBOX_MINT = 'BRS2CELW6Cueo2mrMUVvAr5GDT7Pw8TeostC2JLMpBk4', SANDBOX_EVM = '0x0000884179f857221efc49c21bcb94af93ceb125';
const FIXTURE = readFileSync(new URL('./fixtures/base-token-list-fixture.json', import.meta.url), 'utf8');
type Entry = { chainId: number; address: string; name: string; symbol: string; decimals: number };
const withTokens = (extra: Entry[]) => { const payload = JSON.parse(FIXTURE) as { tokens: Entry[] }; payload.tokens.push(...extra); return JSON.stringify(payload); };

describe('BUILD-NORA-001 canonical BRS identity', () => {
  it('names exactly Nora\'s production BRS on Solana, Base and Ethereum, 6 decimals, BRL-denominated', () => {
    expect(NORA_BRS).toMatchObject({ symbol: 'BRS', name: 'Brazilian Real Stablecoin', decimals: 6, currency: 'BRL' });
    expect(NORA_BRS.solana).toEqual({ chain: SOLANA_MAINNET_CHAIN, mint: SOLANA_MINT, tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' });
    expect(NORA_BRS.evm).toEqual({ 'eip155:1': EVM, 'eip155:8453': EVM });
    expect(NORA_BRS_CHAINS).toEqual([SOLANA_MAINNET_CHAIN, 'eip155:1', 'eip155:8453']);
    expect(NORA_BRS_SOURCE.url).toBe('https://docs.nora.finance/integrate/addresses');
    expect(Object.isFrozen(NORA_BRS) && Object.isFrozen(NORA_BRS.evm) && Object.isFrozen(NORA_BRS.solana)).toBe(true);
  });

  it('is identified by chain + address + decimals only: never by symbol, never on another chain, never the sandbox token', () => {
    expect(isNoraBrs(SOLANA_MAINNET_CHAIN, SOLANA_MINT, 6)).toBe(true);
    expect(isNoraBrs('eip155:8453', '0x0000006238e3C7797Ae71827da303560bae1B125', 6)).toBe(true);
    expect(isNoraBrs('eip155:1', EVM)).toBe(true);
    expect(isNoraBrs(SOLANA_MAINNET_CHAIN, SOLANA_MINT, 9)).toBe(false);
    expect(isNoraBrs(SOLANA_MAINNET_CHAIN, SOLANA_MINT.toLowerCase(), 6)).toBe(false);
    // Polygon, Optimism and Arbitrum are outside this build: the same address there is not a registered BRS.
    for (const chain of ['eip155:137', 'eip155:10', 'eip155:42161', 'eip155:84532', 'eip155:11155111']) expect(isNoraBrs(chain, EVM, 6)).toBe(false);
    expect(isNoraBrs('eip155:8453', SANDBOX_EVM, 6)).toBe(false);
    expect(isNoraBrs(SOLANA_MAINNET_CHAIN, SANDBOX_MINT, 6)).toBe(false);
    expect(isNoraBrs('eip155:8453', 'BRS', 6)).toBe(false);
    expect(isNoraBrs('eip155:8453', null, 6)).toBe(false);
  });

  it('records BRL as the currency of the exact BRS identity and of nothing else (USD stablecoins keep their own checks)', () => {
    expect(registeredStablecoinCurrency('eip155:1', EVM, 6)).toBe('BRL');
    expect(registeredStablecoinCurrency(SOLANA_MAINNET_CHAIN, SOLANA_MINT, 6)).toBe('BRL');
    expect(registeredStablecoinCurrency(SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS.USDC.mint, 6)).toBeNull();
    expect(registeredStablecoinCurrency('eip155:8453', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 6)).toBeNull();
  });
});

describe('BUILD-NORA-001 BRS in the existing registries (no new registry)', () => {
  it('pins BRS in the Base and Ethereum catalogs from Nora\'s own source, as a BRL stablecoin with Nora\'s logo', () => {
    for (const catalog of [BASE_BASE_ASSETS, ETHEREUM_BASE_ASSETS]) {
      const brs = catalogAsset(catalog, { symbol: 'brs' })!;
      expect(brs).toMatchObject({ id: `${catalog.chain}/erc20:${EVM}`, kind: 'ERC20', assetClass: 'STABLECOIN', symbol: 'BRS', name: 'Brazilian Real Stablecoin',
        address: EVM, decimals: 6, logoUrl: 'https://static.nora.finance/brs/icon.png', stock: null,
        source: { provider: 'nora.addresses', url: 'https://docs.nora.finance/integrate/addresses', officialId: null } });
      expect(catalogAsset(catalog, { address: EVM.toUpperCase().replace('0X', '0x') })?.symbol).toBe('BRS');
      expect(catalogAssetsByName(catalog, 'brazilian real stablecoin').map(asset => asset.symbol)).toEqual(['BRS']);
      expect(searchAssets(catalog, 'brazilian').map(asset => asset.symbol)).toEqual(['BRS']);
      expect(trustedAssetLogo(brs)).toBe('https://static.nora.finance/brs/icon.png');
      // Nora's logo rule is Nora's: transplanted onto another asset, or another URL on BRS, it is never trusted.
      expect(trustedAssetLogo({ ...catalogAsset(catalog, { symbol: 'USDC' })!, logoUrl: brs.logoUrl })).toBeNull();
      expect(trustedAssetLogo({ ...brs, logoUrl: 'https://static.nora.finance/other/icon.png' })).toBeNull();
      // Provenance names both sources; the existing pins keep theirs.
      expect(catalog.provenance.map(item => item.provider)).toEqual(['flofi.pinned', 'nora.addresses']);
      expect(catalogAsset(catalog, { symbol: 'USDC' })!.source.provider).toBe('flofi.pinned');
    }
    for (const catalog of [ARBITRUM_BASE_ASSETS, ROBINHOOD_BASE_ASSETS]) expect(catalogAsset(catalog, { symbol: 'BRS' })).toBeNull();
  });

  it('fails a token list closed when it lists a counterfeit BRS ticker or Nora\'s address under another identity (ticker collision)', () => {
    const fetched = '2026-12-18T00:00:00.000Z';
    expect(() => parseBaseTokenList(withTokens([{ chainId: 8453, address: '0x1111111111111111111111111111111111111111', name: 'Fake BRS', symbol: 'BRS', decimals: 6 }]), fetched))
      .toThrow('BASE_TOKEN_LIST_PINNED_ASSET_MISMATCH');
    expect(() => parseBaseTokenList(withTokens([{ chainId: 8453, address: '0x0000006238e3C7797Ae71827da303560bae1B125', name: 'Brazilian Real Stablecoin', symbol: 'BRS', decimals: 18 }]), fetched))
      .toThrow('BASE_TOKEN_LIST_PINNED_ASSET_MISMATCH');
    // The same identity in the list merges into the pin, never twice.
    const merged = parseBaseTokenList(withTokens([{ chainId: 8453, address: '0x0000006238e3C7797Ae71827da303560bae1B125', name: 'Brazilian Real Stablecoin', symbol: 'BRS', decimals: 6 }]), fetched);
    expect(merged.assets.filter(asset => asset.symbol === 'BRS')).toHaveLength(1);
    expect(catalogAsset(merged, { symbol: 'BRS' })!.source.provider).toBe('nora.addresses');
  });

  it('extends the Solana mainnet allowlist by exactly the BRS mint (SOL, USDC, USDT stay; Devnet unchanged)', () => {
    expect(Object.keys(SOLANA_MAINNET_TOKENS)).toEqual(['SOL', 'USDC', 'USDT', 'BRS']);
    expect(SOLANA_MAINNET_TOKENS.BRS).toEqual({ symbol: 'BRS', mint: SOLANA_MINT, decimals: 6, native: false, maximumAmount: (2n ** 64n - 1n).toString() });
    expect(SOLANA_MAINNET_TOKENS.USDC.mint).toBe('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    expect(SOLANA_MAINNET_TOKENS.USDT.mint).toBe('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB');
    expect(solanaTokenByMint(SOLANA_MINT)?.symbol).toBe('BRS');
    expect(solanaTokenByMint(SANDBOX_MINT)).toBeNull();
    expect(Object.values(SOLANA_DEVNET_TOKENS).some(token => token.mint === SOLANA_MINT || token.mint === SANDBOX_MINT)).toBe(false);
    // Listed identity is exact: the BRS mint with other decimals is no token.
    expect(solanaSwapTokenOn(SOLANA_MAINNET_CHAIN, SOLANA_MINT, 6)?.symbol).toBe('BRS');
    expect(solanaSwapTokenOn(SOLANA_MAINNET_CHAIN, SOLANA_MINT, 9)).toBeNull();
  });

  it('transfers BRS on Solana as a classic SPL token (TransferChecked, 6 decimals), and pays it in a Solana batch like USDC and USDT', () => {
    expect(solanaTransferAsset(SOLANA_MAINNET_TRANSFER, 'brs')).toEqual({ symbol: 'BRS', label: 'BRS', mint: SOLANA_MINT, decimals: 6, program: 'spl-token' });
    expect(solanaTransferAsset(SOLANA_MAINNET_TRANSFER, SOLANA_MINT)?.symbol).toBe('BRS');
    expect(solanaTransferAsset(SOLANA_DEVNET_TRANSFER, 'BRS')).toBeNull();
    expect(solanaBatchPaymentAsset(SOLANA_MINT)).toMatchObject({ symbol: 'BRS', program: 'spl-token' });
    expect(SOLANA_BATCH_PAYMENT.chain).toBe(SOLANA_MAINNET_CHAIN);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P07): the label a Solana token is shown with, by its exact mint (presentation only). */
import { afterEach, describe, expect, it } from 'vitest';
import { clearSolanaDisplayCatalog, registerSolanaDisplayCatalog } from './solana-asset-catalog';
import { displaySymbolFor, solanaTokenDisplayLabel } from './token-display';
import { solanaSideShown, solanaTokenLabel } from './jupiter-authoring';

const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', COPY = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', FAKE_USDC = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const UNKNOWN = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const asset = (mint: string, symbol: string, decimals = 6) => ({ mint, symbol, name: symbol, decimals, native: false, logoUrl: null });
const register = (assets: ReturnType<typeof asset>[]) => registerSolanaDisplayCatalog({ assets: [asset('So11111111111111111111111111111111111111112', 'SOL', 9), ...assets],
  fetchedAt: new Date(0).toISOString(), source: 'test', contentSha256: '', excludedRecords: 0 });
afterEach(() => clearSolanaDisplayCatalog());

describe('solana token labels', () => {
  it('shows the verified symbol of the exact mint, its short mint only when the symbol is shared, else the honest short mint', () => {
    register([asset(BONK, 'BONK', 5), asset(COPY, 'WIF'), asset(UNKNOWN, 'WIF'), asset(FAKE_USDC, 'USDC')]);
    expect(solanaTokenDisplayLabel(BONK)).toBe('BONK');
    expect(solanaTokenDisplayLabel(COPY)).toBe('WIF (7xKX…gAsU)');
    expect(solanaTokenDisplayLabel(FAKE_USDC)).toBe('USDC (EKpQ…zcjm)');
    expect(solanaTokenDisplayLabel(USDC)).toBe('USDC');
    clearSolanaDisplayCatalog();
    expect(solanaTokenDisplayLabel(BONK)).toBe('DezX…B263');
  });
  it('replaces only FloFi\'s short-mint stand-in for that exact mint', () => {
    register([asset(BONK, 'BONK', 5)]);
    expect(displaySymbolFor(`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:${BONK}`, 'DezX…B263')).toBe('BONK');
    expect(displaySymbolFor(BONK, 'SOMETHING')).toBe('SOMETHING');
    expect(displaySymbolFor(UNKNOWN, 'DezX…B263')).toBe('DezX…B263');
    expect(solanaTokenLabel('Solana', `${BONK}@5`)).toBe('BONK');
    expect(solanaTokenLabel('Solana', 'USDC')).toBe('USDC');
    // Cards and summaries relabel only an exact reference; a listed symbol (mainnet or Devnet) stays exactly as before.
    expect(solanaSideShown(`${BONK}@5`)).toBe('BONK');
    expect(solanaSideShown('SOL')).toBe('SOL');
    expect(solanaSideShown('devUSDC')).toBe('devUSDC');
  });
});

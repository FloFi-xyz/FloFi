// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PRODUCT-FIX-010 (P11): what the page already knows of the wallet, beside the question of which network to swap on.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { setActiveNetworkScope } from './network-scope';
import { networkIdentity } from './network-registry';
import { amountSource } from './amount-shortcuts';
import type { WalletPortfolio } from './wallet-portfolio';
import { networkFunds } from './network-funds';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const OPTIONS = ['Base', 'Arbitrum One'], usdc = amountSource({ asset: 'USDC', network: 'BASE' })!;
const portfolio = (units: string | null, arbitrum: 'READ' | 'UNAVAILABLE' = 'READ', tokens: 'ALL' | 'PARTIAL' | 'NATIVE_ONLY' = 'ALL', unavailableCode: string | null = null) => ({ unlisted: 0, networks: [{ id: 'base', chain: networkIdentity('Base')!.chain, status: 'READ', ecosystem: 'evm', tokens }, { id: 'arbitrum-one', chain: networkIdentity('Arbitrum One')!.chain, status: arbitrum, ecosystem: 'evm', tokens }],
  holdings: units === null ? [] : [{ networkId: 'base', chain: usdc.chain, address: usdc.address, native: false, symbol: 'USDC', decimals: 6, units, displayUnits: units, displayBasis: 'RAW', unavailableCode, valueUsd: null }] }) as unknown as WalletPortfolio;

describe('what the wallet holds of the token on each network offered', () => {
  it('is said on the network that has it, and nowhere else', () => {
    const { held, none } = networkFunds(OPTIONS, 'USDC', portfolio('12500000'), 'PT'); expect([...held]).toEqual([['Base', '12,5 USDC']]); expect(none).toBe(false);
    expect([...networkFunds(OPTIONS, 'USDC', portfolio('12500000'), 'EN').held]).toEqual([['Base', '12.5 USDC']]);
  });
  it('says there is none only when every network offered was read and has none', () => {
    expect(networkFunds(OPTIONS, 'USDC', portfolio(null), 'EN')).toEqual({ held: new Map(), none: true });
    for (const unread of [networkFunds(OPTIONS, 'USDC', portfolio(null, 'UNAVAILABLE'), 'EN'), networkFunds(OPTIONS, 'USDC', null, 'EN'), networkFunds(OPTIONS, 'NOTATOKEN', portfolio(null), 'EN'), networkFunds([...OPTIONS, 'Solana'], 'USDC', portfolio(null), 'EN'),
      // Read, but not every token of it, or not this balance: that is not a zero.
      networkFunds(OPTIONS, 'USDC', portfolio(null, 'READ', 'PARTIAL'), 'EN'), networkFunds(OPTIONS, 'USDC', portfolio(null, 'READ', 'NATIVE_ONLY'), 'EN'), networkFunds(OPTIONS, 'USDC', portfolio('5', 'READ', 'ALL', 'TOKEN_RULE_UNREAD'), 'EN')])
      expect(unread).toEqual({ held: new Map(), none: false });
  });
});

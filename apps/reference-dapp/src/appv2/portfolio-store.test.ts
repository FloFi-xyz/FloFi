// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: the wallet card's value is the exact sum of the values the existing balance read returned for that wallet's networks. Nothing is
// priced here, an unpriced wallet has no value (never zero), and the figure is written as the approved boards write it.
import { describe, expect, it, vi } from 'vitest';
import { partialValuation } from '../domain/wallet-portfolio';
import type { PortfolioHolding, PortfolioNetwork, WalletPortfolio } from '../domain/wallet-portfolio';
import { ecosystemValue, formatUsd, samePortfolioWallet } from './portfolio-store';

vi.mock('../app/portfolio-action', () => ({ walletPortfolio: vi.fn() }));

const network = (id: PortfolioNetwork['id'], ecosystem: PortfolioNetwork['ecosystem']) => ({ id, name: id, chain: id, chainId: null, ecosystem, status: 'READ', provenance: 'PUBLIC_MAINNET',
  observedAt: null, block: null, slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null }) as PortfolioNetwork;
const holding = (networkId: PortfolioHolding['networkId'], valueUsd: string | null) => ({ networkId, chain: networkId, valueUsd }) as PortfolioHolding;
const portfolio = (holdings: PortfolioHolding[]) => ({ networks: [network('ethereum', 'evm'), network('robinhood', 'evm'), network('base', 'evm'), network('arbitrum-one', 'evm'), network('solana', 'solana')], holdings }) as unknown as WalletPortfolio;

describe('APPV2 wallet value', () => {
  it('sums, exactly, the returned values of the wallet\'s own networks only', () => {
    const read = portfolio([holding('base', '512.40'), holding('arbitrum-one', '304.90'), holding('solana', '80.88'), holding('base', null)]);
    expect(ecosystemValue(read, 'evm')).toBe('817.30');
    expect(ecosystemValue(read, 'solana')).toBe('80.88');
  });
  it('counts each holding once across all four EVM mainnets for the displayed wallet', () => {
    const read = { ...portfolio([holding('ethereum', '1.01'), holding('base', '2.02'), holding('base', '2.02'),
      holding('arbitrum-one', '3.03'), holding('robinhood', '4.04'), holding('solana', '99.00')]),
      accounts: [{ ecosystem: 'evm' as const, address: '0xAb' }] };
    expect(samePortfolioWallet(read, 'evm', '0xab')).toBe(true);
    expect(samePortfolioWallet(read, 'evm', '0xcd')).toBe(false);
    expect(ecosystemValue(read, 'evm')).toBe('10.10');
    expect(ecosystemValue({ ...read, networks: read.networks.map(item => item.id === 'base' ? { ...item, status: 'UNAVAILABLE' } : item) }, 'evm')).toBe('8.08');
  });
  it('labels incomplete coverage only in the affected scope and agrees with the aggregate for one wallet', () => {
    const read = { ...portfolio([holding('base', '1.20'), holding('arbitrum-one', '2.55')]), unlisted: 1, pricedTotalUsd: '3.75' };
    expect(ecosystemValue(read, 'evm')).toBe(read.pricedTotalUsd);
    expect(partialValuation(read, 'evm')).toBe(false);
    expect(partialValuation(read, 'solana')).toBe(true);
    expect(partialValuation(read)).toBe(true);
    expect(partialValuation(portfolio([holding('base', null)]), 'evm')).toBe(true);
    expect(partialValuation({ ...read, networks: [network('base', 'evm'), { ...network('ethereum', 'evm'), status: 'UNAVAILABLE' }] }, 'evm')).toBe(true);
  });
  it('has no value, never zero, when nothing of the wallet is priced', () => {
    expect(ecosystemValue(portfolio([holding('base', null)]), 'evm')).toBeNull();
    expect(ecosystemValue(portfolio([]), 'solana')).toBeNull();
  });
  it('writes a value as the approved boards do, in both languages', () => {
    expect(formatUsd('1248.30', 'PT')).toBe('$1.248,30');
    expect(formatUsd('1248.30', 'EN')).toBe('$1,248.30');
  });
});

// BUILD-FLOFI-PRODUCT-FIX-004 (P02/P03): after a run settles, the kept answer is read again once for the same wallets; nothing when no wallet was read.
describe('revalidatePortfolio', () => {
  it('with no wallet read on this page, asks nothing', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const { revalidatePortfolio } = await import('./portfolio-store');
    revalidatePortfolio();
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

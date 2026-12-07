// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: a card's balance and 25% · 50% · 75% · Max. Proven: shown only from the shared read of the card's own signing wallet; never for a card an
// earlier step funds, or whose asset another step spends or delivers; never when the balance is unknown; amounts are exact, rounded down, and a
// native Max keeps the network's existing fee reserve.
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NATIVE_FEE_RESERVE, amountShortcuts } from '../domain/amount-shortcuts';
import type { CardAmountAssistProps } from '../components/composer-card';

const SIGNER = '0x90f5a1b2c3d4e5f60718293a4b5c6d7e8f9ad303', OTHER = '0x1111111111111111111111111111111111111111', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const fixture = vi.hoisted(() => ({ nodes: [] as unknown[], evm: null as string | null, solana: null as string | null, portfolio: null as unknown }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: { nodes: fixture.nodes } } }) }));
vi.mock('./portfolio-store', () => ({ useKeptPortfolio: () => ({ evm: fixture.evm, solana: fixture.solana, portfolio: fixture.portfolio, at: Date.now(), loading: false, failed: false, refresh: vi.fn() }) }));
const { AmountAssist, amountText } = await import('./amount-assist');

const now = new Date().toISOString();
const read = (units: { eth?: string; usdc?: string }) => ({ format: 'flofi.wallet-portfolio.v2', observedAt: now, accounts: [{ ecosystem: 'evm', address: SIGNER }],
  networks: [{ id: 'base', name: 'Base', chain: 'eip155:8453', chainId: 8453, ecosystem: 'evm', status: 'READ', provenance: 'MOCKED', observedAt: now, block: '1', slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null }],
  holdings: [
    ...units.eth ? [{ networkId: 'base', network: 'Base', chain: 'eip155:8453', symbol: 'ETH', name: 'Ether', address: null, decimals: 18, units: units.eth, displayUnits: units.eth, displayBasis: 'RAW', unavailableCode: null, native: true, provenance: 'MOCKED', price: null, valueUsd: null, logo: null }] : [],
    ...units.usdc ? [{ networkId: 'base', network: 'Base', chain: 'eip155:8453', symbol: 'USDC', name: 'USD Coin', address: USDC, decimals: 6, units: units.usdc, displayUnits: units.usdc, displayBasis: 'RAW', unavailableCode: null, native: false, provenance: 'MOCKED', price: null, valueUsd: null, logo: null }] : []],
  pricedTotalUsd: null, unpricedCount: 0, unlisted: 0 });
const props = (over: Partial<CardAmountAssistProps> = {}): CardAmountAssistProps => ({ network: 'Base', token: 'ETH', action: 'SWAP', owner: SIGNER, evmOwner: SIGNER, solanaOwner: null,
  nodeId: 'swap-1', dependent: false, onPick: vi.fn(), ...over });
const render = (over: Partial<CardAmountAssistProps> = {}) => renderToStaticMarkup(createElement(AmountAssist, props(over)));

describe('APPV2 card amount helpers', () => {
  it('show the signing wallet\'s balance and the four shortcuts from the shared read', () => {
    fixture.evm = SIGNER; fixture.portfolio = read({ eth: '412345678900000000' }); fixture.nodes = [];
    const html = render();
    expect(html).toContain('data-amount-balance');
    expect(html).toContain('0.412345… ETH');
    expect(html.match(/data-shortcut="/g)).toHaveLength(4);
    expect(html).toContain('aria-label="Use your maximum: 0.411845 ETH"');
  });
  it('show nothing for another wallet, an unknown balance, a card an earlier step funds, or an asset another step touches', () => {
    fixture.evm = OTHER; fixture.portfolio = read({ eth: '412345678900000000' });
    expect(render()).toBe('');
    fixture.evm = SIGNER; fixture.portfolio = null;
    expect(render()).toBe('');
    fixture.portfolio = read({ eth: '412345678900000000' });
    expect(render({ dependent: true })).toBe('');
    // Another step delivering native ETH on Base (the existing, conservative rule: today's balance says nothing about this card).
    fixture.nodes = [{ nodeId: 'swap-0', actionType: 'asset.swap.exact-input', chainId: 'eip155:8453', userConstraints: [],
      inputs: [{ name: 'asset-out', kind: 'ASSET', value: { chainId: 'eip155:8453', address: null, decimals: 18 } }] }];
    try { expect(render()).toBe(''); } finally { fixture.nodes = []; }
    // The card's own step is never counted against it.
    fixture.nodes = [{ nodeId: 'swap-1', actionType: 'asset.swap.exact-input', chainId: 'eip155:8453', userConstraints: [],
      inputs: [{ name: 'asset-out', kind: 'ASSET', value: { chainId: 'eip155:8453', address: null, decimals: 18 } }] }];
    try { expect(render()).toContain('data-amount-balance'); } finally { fixture.nodes = []; }
  });
  it('a listed token missing from a complete read is a zero (shown, nothing to offer); one named only by its contract is never assumed zero', () => {
    fixture.evm = SIGNER; fixture.portfolio = read({ eth: '1' });
    const html = render({ token: 'USDC' });
    expect(html).toContain('0 USDC');
    expect(html).not.toContain('data-shortcut');
    expect(render({ token: 'USDC', tokenAddress: USDC })).toBe('');
  });
  it('writes exact, rounded-down amounts; a native Max keeps the network\'s existing fee reserve', () => {
    expect(amountText(206172000000000000n, 18)).toBe('0.206172');
    expect(amountText(1250500000n, 6)).toBe('1250.5');
    expect(amountText(0n, 6)).toBeNull();
    const units = 412345678900000000n, reserve = NATIVE_FEE_RESERVE['eip155:8453']!;
    const max = amountShortcuts(units, { decimals: 18, native: true, chain: 'eip155:8453' }).find(item => item.key === 'MAX')!;
    expect(max.units).toBeLessThanOrEqual(units - reserve);
    expect(amountText(max.units, 18)).toBe('0.411845');
  });
});

describe('APPV2 card amount helpers: Solana lending of SOL (final review LENDING-2)', () => {
  it('re-review: a SOL market named by the wrapped-SOL mint shows the native SOL balance, never the wrapped token account, and Max keeps the fee reserve', () => {
    const OWNER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', WSOL = 'So11111111111111111111111111111111111111112';
    const holding = (over: Record<string, unknown>) => ({ networkId: 'solana', network: 'Solana', chain: CHAIN, decimals: 9, displayBasis: 'RAW', unavailableCode: null,
      provenance: 'MOCKED', price: null, valueUsd: null, logo: null, ...over });
    fixture.evm = null; fixture.solana = OWNER; fixture.nodes = [];
    fixture.portfolio = { format: 'flofi.wallet-portfolio.v2', observedAt: now, accounts: [{ ecosystem: 'solana', address: OWNER }],
      networks: [{ id: 'solana', name: 'Solana', chain: CHAIN, chainId: null, ecosystem: 'solana', status: 'READ', provenance: 'MOCKED', observedAt: now, block: null, slot: '1',
        tokens: 'ALL', uncheckedTokens: 0, code: null }],
      holdings: [holding({ symbol: 'SOL', name: 'Solana', address: null, units: '5000000000', displayUnits: '5000000000', native: true }),
        holding({ symbol: 'SOL', name: 'Wrapped SOL', address: WSOL, units: '200000000', displayUnits: '200000000', native: false })],
      pricedTotalUsd: null, unpricedCount: 2, unlisted: 0 };
    try {
      const html = render({ network: 'Solana', token: 'SOL', tokenAddress: WSOL, action: 'SUPPLY', owner: OWNER, evmOwner: null, solanaOwner: OWNER, nodeId: 'supply-1' });
      expect(html).toContain('data-amount-balance');
      expect(html).toContain('5 SOL');
      expect(html).not.toContain('0.2 SOL');
      expect(html).toContain('aria-label="Use your maximum: 4.99 SOL"');
    } finally { fixture.solana = null; }
  });

  it('reads native SOL for a market named by the wrapped-SOL mint, and any other card as it names its asset', async () => {
    const { assistAsset } = await import('./amount-assist');
    const { SOLANA_MAINNET_TOKENS } = await import('@defi-workflow-engine/action-registry');
    expect(assistAsset('SOL', SOLANA_MAINNET_TOKENS.SOL.mint)).toBe('SOL');
    expect(assistAsset('USDC', SOLANA_MAINNET_TOKENS.USDC.mint)).toBe(SOLANA_MAINNET_TOKENS.USDC.mint);
    expect(assistAsset('USDC', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913')).toBe('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
    expect(assistAsset('ETH', undefined)).toBe('ETH');
  });
});

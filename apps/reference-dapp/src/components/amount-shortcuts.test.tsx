// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: the button of a share the person typed says all of it: "everything but 50 USDC" names what stays, in both languages, with the exact amount it writes.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AwaitingAmount } from '../domain/amount-shortcuts';
import { emptyWorkflow } from '../domain/initial-workflow';

const SIGNER = '0x90f5a1b2c3d4e5f60718293a4b5c6d7e8f9ad303', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const f = vi.hoisted(() => ({ language: 'EN' as 'EN' | 'PT' }));
const now = new Date().toISOString(), portfolio = { format: 'flofi.wallet-portfolio.v2', observedAt: now, accounts: [{ ecosystem: 'evm', address: SIGNER }], networks: [{ id: 'base', name: 'Base', chain: 'eip155:8453', chainId: 8453, ecosystem: 'evm', status: 'READ', provenance: 'MOCKED', observedAt: now, block: '1', slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null }],
  holdings: [{ networkId: 'base', network: 'Base', chain: 'eip155:8453', symbol: 'USDC', name: 'USD Coin', address: USDC, decimals: 6, units: '200000000', displayUnits: '200000000', displayBasis: 'RAW', unavailableCode: null, native: false, priceUsd: null, valueUsd: null }], pricedTotalUsd: null, unpricedCount: 0, unlisted: 0 };
vi.mock('../appv2/portfolio-store', async original => ({ ...await original<object>(), useKeptPortfolio: () => ({ evm: SIGNER, solana: null, portfolio, at: Date.now(), loading: false, failed: false, refresh: vi.fn() }) }));
vi.mock('../i18n/locale', async original => { const real = await original<typeof import('../i18n/locale')>(); return { ...real, useLocale: () => ({ language: f.language, t: (value: string, ...args: string[]) => real.translate(f.language, value, ...args) }) }; });
const { AmountShortcuts } = await import('./amount-shortcuts');
const label = (relative: NonNullable<AwaitingAmount['relative']>, language: 'EN' | 'PT') => { f.language = language; const html = renderToStaticMarkup(createElement(AmountShortcuts, { request: { question: 'How much?', action: 'SWAP', asset: 'USDC', network: 'BASE', relative } as AwaitingAmount, evm: SIGNER, solana: null, workflow: emptyWorkflow('w'), disabled: false, stillOpen: () => true, onPick: () => undefined }));
  return /data-shortcut="relative"[^>]*>([^<]*)</.exec(html)?.[1]?.replace(/\u00a0/g, ' '); };

describe('the share the person typed', () => {
  it('says what stays in the wallet', () => {
    expect(label({ kind: 'PERCENT', percent: '100', keep: '50000000' }, 'EN')).toBe('Use all your USDC on Base except 50 USDC: 150 USDC'); expect(label({ kind: 'PERCENT', percent: '100', keep: '50000000' }, 'PT')).toBe('Usar todo o seu USDC na Base, menos 50 USDC: 150 USDC');
  });
  it('is as it was for a part of the balance', () => { expect(label({ kind: 'PERCENT', percent: '25' }, 'EN')).toBe('Use 25% of your USDC on Base: 50 USDC'); expect(label({ kind: 'ALL' }, 'EN')).toBe('Use all your USDC on Base: 200 USDC'); });
});

// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { act, intent } from '../../domain/copilot-session.test-harness';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../../domain/network-scope';
import type { WalletPortfolio } from '../../domain/wallet-portfolio';
import { decideTurn, freshState } from '../core/conversation.ts';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const wallet = { namespace: 'eip155' as const, address: '0x' + '1'.repeat(40) };
const balances = vi.fn(async (): Promise<WalletPortfolio> => {
  const observedAt = new Date().toISOString();
  return { format: 'flofi.wallet-portfolio.v2', accounts: [{ ecosystem: 'evm', address: wallet.address }], observedAt,
    mocked: false, priceSource: null, pricedTotalUsd: null, unlisted: 0, unpricedCount: 1,
    networks: [{ id: 'base', name: 'Base', chain: 'eip155:8453', chainId: 8453, ecosystem: 'evm', status: 'READ', provenance: 'PUBLIC_MAINNET',
      observedAt, block: '1', slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null }],
    holdings: [{ networkId: 'base', network: 'Base', chain: 'eip155:8453', symbol: 'USDC', name: 'USDC',
      address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, units: '100000000', displayUnits: '100000000', displayBasis: 'RAW',
      unavailableCode: null, native: false, provenance: 'PUBLIC_MAINNET', price: null, valueUsd: null, logo: null }] };
});
const turn = (text: string) => ({
  content: { kind: 'TEXT' as const, text }, state: freshState('EN'), optedOut: false, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy',
  portfolio: { wallets: [wallet], tag: 'grant', port: { balances } },
  interpret: async () => ({ ok: false as const, code: 'COPILOT_UNAVAILABLE' }),
  agent: async () => ({ ok: true as const, text: '', lifecycle: null,
    intent: intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' })) }),
});
it('keeps linked balances local to the authorized Telegram chat', async () => {
  const input = turn('my balances');
  expect((await decideTurn({ ...input, portfolio: null })).outcome).toBe('PORTFOLIO_CONSENT_REQUIRED');
  expect((await decideTurn(input)).replies.at(-1)?.text).toContain('100 USDC');
});
it('uses a fresh exact source for a percentage proposal', async () => {
  const out = await decideTurn(turn('Swap half my USDC for ETH on Base'));
  expect(out).toMatchObject({ action: 'PROPOSE', state: { shareWallet: wallet, portfolioTag: 'grant' } });
  expect(JSON.stringify(out.command)).toContain('"50"');
});

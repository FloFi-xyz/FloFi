// SPDX-License-Identifier: AGPL-3.0-only
/**
 * KAN-108 (BUILD-FLOFI-FINANCIAL-RELIABILITY-001, P02): what the private card does with an amount said in dollars. It asks for the quantity of the asset, in words, with the amount empty and Review closed:
 * never the whole balance, never that many of the asset. The account, its balance and the wallet are doubles; nothing is signed and no network is reached.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../privacy/provider', async original => ({ ...await original<typeof import('../privacy/provider')>(), useCloak: () => ({ status: 'ready', address: 'wallet', scan: { amounts: {}, reserved: {}, pendingCount: 0 }, code: null }) }));
vi.mock('./private-schedules', () => ({ PrivateSchedules: () => null, ScheduleButton: () => null }));
vi.mock('./private-deposit-wallet', () => ({ useDepositWallet: () => ({ status: 'LINKED', walletName: '', check: async () => undefined }) }));
const { OperationComposer } = await import('./private-balance');

const card = (initial: Parameters<typeof OperationComposer>[0]['initial'], language: 'EN' | 'PT' = 'EN') => renderToStaticMarkup(<OperationComposer language={language} wallet="wallet" {...initial ? { initial } : {}}/>);
const said = (html: string) => /<p[^>]*data-private-usd=""[^>]*>([^<]*)<\/p>/.exec(html)?.[1] ?? null;
const amount = (html: string) => /<input[^>]*inputMode="decimal"[^>]*value="([^"]*)"|<input[^>]*inputmode="decimal"[^>]*value="([^"]*)"/i.exec(html)?.slice(1).find(value => value !== undefined);
const review = (html: string) => /<button type="submit"[^>]*>/.exec(html)![0];

describe('a private card opened with an amount in dollars', () => {
  it('asks how much of the asset, with nothing filled in and no Review to press', () => {
    for (const [initial, en, pt] of [
      [{ kind: 'deposit', asset: 'SOL', usd: '5' }, 'You said US$5. Enter the amount in SOL.', 'Você disse US$ 5. Informe a quantidade em SOL.'],
      [{ kind: 'swap', output: 'USDC', usd: '7.50' }, 'You said US$7.50. Enter the amount in SOL.', 'Você disse US$ 7,50. Informe a quantidade em SOL.'],
      [{ kind: 'withdraw', usd: '5', ownWallet: true }, 'You said US$5. Choose the asset and enter its amount.', 'Você disse US$ 5. Escolha o ativo e informe a quantidade.'],
    ] as const) {
      const html = card(initial); expect(said(html)).toBe(en); expect(said(card(initial, 'PT'))).toBe(pt);
      expect(amount(html)).toBe(''); expect(review(html)).toContain('disabled'); expect(html).not.toContain('aria-pressed="true"');
      // No coin is shown as chosen while nobody named one: dollars are never taken for USDC.
      expect(/<button[^>]*aria-label="(?:Asset|You receive)"[^>]*>([^<]*)/.exec(html)![1]!.trim()).toBe('asset' in initial ? 'SOL ▾' : 'output' in initial ? 'You receive USDC ▾' : 'Asset ▾');
    }
  });
  it('says nothing of dollars once there is a quantity, or when none were said', () => {
    expect(said(card({ kind: 'deposit', asset: 'SOL', amount: '0.03', usd: '5' }))).toBeNull(); expect(said(card({ kind: 'deposit', asset: 'SOL' }))).toBeNull();
    expect(amount(card({ kind: 'deposit', asset: 'USDC', amount: '5' }))).toBe('5');
    // Dollars of a dollar coin the person named are a quantity, and need no sentence.
    const usdc = card({ kind: 'deposit', asset: 'USDC', amount: '5', usd: '5' }); expect(amount(usdc)).toBe('5'); expect(said(usdc)).toBeNull();
  });
});

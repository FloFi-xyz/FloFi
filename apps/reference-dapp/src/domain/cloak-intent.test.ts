// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { parseCloakIntent } from './cloak-intent';
import { requestsPrivacy } from './copilot-conversation';

describe('BUILD-PRIVACY-004 local Cloak intent', () => {
  it.each([
    ['Deposit 100 USDC into my private balance', { kind: 'deposit', asset: 'USDC', amount: '100' }],
    ['Send 20 USDC privately', { kind: 'transfer', asset: 'USDC', amount: '20' }],
    ['Show my private balance', { kind: 'balance' }],
    ['Withdraw my private SOL', { kind: 'withdraw', asset: 'SOL' }],
    ['Withdraw all my private USDT', { kind: 'withdraw', asset: 'USDT' }],
    ['Swap SOL using Cloak', { kind: 'swap', output: 'USDC' }],
    ['Swap 2 SOL to USDT using Cloak', { kind: 'swap', amount: '2', output: 'USDT' }],
    ['Coloque 200 USDC no meu saldo privado', { kind: 'deposit', asset: 'USDC', amount: '200' }],
    ['Envie 50 USDC de forma privada', { kind: 'transfer', asset: 'USDC', amount: '50' }],
    ['Quanto tenho de saldo privado?', { kind: 'balance' }],
    ['Saque 1,5 SOL do meu saldo privado', { kind: 'withdraw', asset: 'SOL', amount: '1.5' }],
  ])('reads %s', (text, expected) => {
    expect(requestsPrivacy(text)).toBe(true);
    expect(parseCloakIntent(text)).toEqual(expected);
  });

  it('keeps a private recipient and a withdrawal destination exactly as written', () => {
    const cloak = 'cloak_' + '3'.repeat(60), wallet = 'EZcZ7mFpYvAo2dN3cZ5x8Kq1R4u9T6wB2hJ5sL8yP3n';
    expect(parseCloakIntent(`Send 5 USDT privately to ${cloak}`)).toMatchObject({ kind: 'transfer', recipient: cloak });
    expect(parseCloakIntent(`Withdraw 3 USDC from my private balance to ${wallet}`)).toMatchObject({ kind: 'withdraw', recipient: wallet, amount: '3' });
  });

  it('offers nothing for requests Cloak cannot serve', () => {
    for (const text of ['Swap private USDC to SOL using Cloak', 'Bridge my private balance to Base'])
      expect(parseCloakIntent(text)?.kind === 'swap' ? parseCloakIntent(text)!.amount : null).toBeFalsy();
    expect(parseCloakIntent('What is the weather?')).toBeNull();
  });
});

describe('BUILD-PRIVACY-004 handoff links', () => {
  it('round-trips a request through the fragment only', async () => {
    const { cloakHandoffUrl, readCloakHandoff } = await import('./cloak-intent');
    const url = cloakHandoffUrl('https://staging.example', { kind: 'withdraw', asset: 'USDC', amount: '3' });
    expect(url.startsWith('https://staging.example/app/dashboard#cloak=')).toBe(true);
    expect(new URL(url).search).toBe('');
    expect(readCloakHandoff(new URL(url).hash)).toEqual({ kind: 'withdraw', asset: 'USDC', amount: '3' });
  });
  it('refuses anything outside the closed shape', async () => {
    const { readCloakHandoff } = await import('./cloak-intent');
    const encode = (value: unknown) => '#cloak=' + btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    for (const bad of [{ kind: 'drain' }, { kind: 'deposit', asset: 'BONK' }, { kind: 'deposit', amount: '1e9' }, { kind: 'withdraw', recipient: '<script>' },
      { kind: 'deposit', extra: 1 }]) expect(readCloakHandoff(encode(bad))).toBeNull();
    expect(readCloakHandoff('#other=1')).toBeNull();
  });
});

describe('BUILD-PRIVACY-005 chat batch', () => {
  it('turns several private payees into one batch card', () => {
    const a = 'cloak_' + '4'.repeat(60), b = 'cloak_' + '5'.repeat(60);
    expect(parseCloakIntent(`Send 20 USDC to ${a} and 30 USDC to ${b} privately`)).toEqual({ kind: 'batch', asset: 'USDC', lines: `${a} 20\n${b} 30` });
  });
});

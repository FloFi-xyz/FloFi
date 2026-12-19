// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { walletPrincipalOf } from './wallet-principal';

describe('walletPrincipalOf', () => {
  it('normalizes EVM and Solana addresses and refuses anything else', () => {
    const metaMask = '0x' + 'AbCd'.repeat(10);
    expect(walletPrincipalOf(metaMask)).toEqual({ namespace: 'eip155', address: metaMask.toLowerCase() });
    expect(walletPrincipalOf('a'.repeat(32))).toEqual({ namespace: 'solana', address: 'a'.repeat(32) });
    for (const bad of ['', '0x12', 42, null, undefined, 'not a wallet!']) expect(walletPrincipalOf(bad)).toBeNull();
  });
});

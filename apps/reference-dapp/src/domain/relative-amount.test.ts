// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { relativeAnswerIn, relativeAmountIn, relativeBasisPoints } from './relative-amount';
import { relativeShortcut } from './amount-shortcuts';

describe('relative amounts (BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001)', () => {
  it.each(['tudo', 'máximo', 'max', 'all', 'everything', 'tudo de USDC', 'máximo do meu USDC'])('grounds %s in the open amount question', answer =>
    expect(relativeAnswerIn(answer, 'USDC')).toEqual({ kind: 'ALL' }));
  it('keeps a named share and rejects qualifiers, unrelated percentages and other assets', () => {
    expect(relativeAnswerIn('12,5%', 'USDC')).toEqual({ kind: 'PERCENT', percent: '12.5' });
    expect(relativeAmountIn('swap 50% of all my USDC to PEPE', 'USDC')).toEqual({ kind: 'PERCENT', percent: '50' });
    expect(relativeAmountIn('all USDC except 1 USDC', 'USDC')).toBeNull();
    expect(relativeAmountIn('swap all WETH', 'ETH')).toBeNull();
    for (const reply of ['5% APY', 'all ETH', '101%', 'tudo bem', 'all except 1']) expect(relativeAnswerIn(reply, 'USDC')).toBeNull();
  });
  it.each([
    ['Converta todo o USDC que tenho em ETH.', { kind: 'ALL' }], ['Troque toda a minha WETH por USDC', { kind: 'ALL' }],
    ['swap all my USDC to ETH on Base', { kind: 'ALL' }], ['bridge all of the USDC to Arbitrum', { kind: 'ALL' }],
    ['quero trocar tudo que tenho de SOL', { kind: 'ALL' }], ['swap half my ETH for USDC', { kind: 'PERCENT', percent: '50' }],
    ['troque metade do meu SOL por USDC', { kind: 'PERCENT', percent: '50' }], ['swap 25% of my SOL to USDC', { kind: 'PERCENT', percent: '25' }],
    ['troque 12,5% do meu USDC por ETH', { kind: 'PERCENT', percent: '12.5' }], ['100% do meu USDC', { kind: 'ALL' }],
  ])('%s', (text, expected) => expect(relativeAmountIn(text)).toEqual(expected));
  it.each([['swap 50% of my USDC to ETH', '50'], ['troque 10% do meu SOL', '10'], ['swap 90% of my USDC', '90'], ['troque 12,50% do meu USDC', '12.5'],
    ['troque 20 por cento do meu USDC', '20']])('%s keeps the whole number (review: "50" was read as 5)', (text, percent) =>
    expect(relativeAmountIn(text)).toEqual({ kind: 'PERCENT', percent }));
  it('is bound to the token FloFi asks the amount of (specialist review)', () => {
    expect(relativeAmountIn('Converta todo o USDC que tenho em ETH.', 'USDC')).toEqual({ kind: 'ALL' });
    expect(relativeAmountIn('troque metade do meu Solana por USDC', 'SOL')).toEqual({ kind: 'PERCENT', percent: '50' });
    expect(relativeAmountIn('quero trocar tudo que tenho de SOL', 'SOL')).toEqual({ kind: 'ALL' });
    expect(relativeAmountIn('Troque todo o USDC em ETH', 'ETH')).toBeNull();
    expect(relativeAmountIn('Troque USDC por ETH em toda a Base', 'USDC')).toBeNull();
    expect(relativeAmountIn('bridge USDC all the way to Arbitrum', 'USDC')).toBeNull();
    expect(relativeAmountIn('Troque USDC por ETH na Base com o máximo de 1% de slippage', 'USDC')).toBeNull();
    expect(relativeAmountIn('swap 25% of my SOL to USDC', 'USDC')).toBeNull();
  });
  it.each(['swap 1 USDC to ETH with 1% of slippage', 'troque 1 USDC por ETH com slippage de 2%', 'compre ETH todo dia às 9h', 'toda semana compre 10 USDC de ETH',
    'swap 10 USDC to ETH', 'troque 150% do meu USDC', '0% of my USDC'])('%s is not relative', text => expect(relativeAmountIn(text)).toBeNull());
  it('reads percentages as integer hundredths', () => {
    expect(relativeBasisPoints({ kind: 'ALL' })).toBe(10_000n);
    expect(relativeBasisPoints({ kind: 'PERCENT', percent: '12.5' })).toBe(1_250n);
  });
  it('writes the token balance exactly for ALL, rounds percentages down, and keeps the native fee reserve', () => {
    const usdc = { decimals: 6, native: false, chain: 'eip155:8453' };
    expect(relativeShortcut(12_345_678n, usdc, { kind: 'ALL' }).amount).toBe('12.345678');
    expect(relativeShortcut(10_000_001n, usdc, { kind: 'PERCENT', percent: '50' }).amount).toBe('5');
    const eth = { decimals: 18, native: true, chain: 'eip155:8453' };
    // 0.01 ETH minus Base's 0.0005 ETH reserve.
    expect(relativeShortcut(10_000_000_000_000_000n, eth, { kind: 'ALL' }).amount).toBe('0.0095');
    // A balance under the reserve writes nothing: FloFi never proposes an amount the wallet cannot spend with its fees.
    expect(relativeShortcut(400_000_000_000_000n, eth, { kind: 'ALL' }).amount).toBeNull();
    expect(relativeShortcut(0n, usdc, { kind: 'ALL' }).amount).toBeNull();
    // Half of 0.012 ETH on Ethereum is above what its 0.01 ETH reserve leaves: nothing is written (chat review M3), never a silently smaller share.
    expect(relativeShortcut(12_000_000_000_000_000n, { decimals: 18, native: true, chain: 'eip155:1' }, { kind: 'PERCENT', percent: '50' }).amount).toBeNull();
    // A native coin without a defined reserve has no "all".
    expect(relativeShortcut(10n ** 18n, { decimals: 18, native: true, chain: 'eip155:999999' }, { kind: 'ALL' }).amount).toBeNull();
  });
});

// Build 005 (chat "Send all USDC"): the whole-balance phrasings of a Send, in English and Portuguese, bound to the asked token.
describe('Build 005 full-balance Send phrasings', () => {
  it.each(['Send all USDC to wallet', 'Send max USDC', 'send maximum USDC', 'Send 100% of my USDC', 'Enviar todo o USDC', 'enviar o máximo de USDC',
    'saldo máximo de USDC'])('%s is the whole USDC balance', text => {
    expect(relativeAmountIn(text, 'USDC')).toEqual({ kind: 'ALL' });
    expect(relativeAmountIn(text)).toEqual({ kind: 'ALL' });
  });
  it.each(['Send everything', 'send it all', 'send the max', 'Enviar tudo', 'mande tudo para minha outra carteira', 'Enviar o saldo máximo', 'transferir todo o saldo'])(
    '%s (the token named in an earlier message) is the whole balance of the asked token', text => expect(relativeAmountIn(text, 'USDC')).toEqual({ kind: 'ALL' }));
  it('never reads another token, a setting or a plain word as a whole balance', () => {
    expect(relativeAmountIn('Send all USDC to wallet', 'SOL')).toBeNull();
    expect(relativeAmountIn('enviar tudo de SOL', 'USDC')).toBeNull();
    expect(relativeAmountIn('send everything SOL', 'USDC')).toBeNull();
    for (const text of ['swap 10 USDC with max slippage 1%', 'show all networks', 'send 5 USDC on all the way', 'tudo bem, envie 5 USDC', 'tudo certo', 'max price difference 1%',
      'list all positions', 'envie 5 USDC com o máximo de 1% de slippage', 'send 5 USDC'])
      expect(relativeAmountIn(text, 'USDC')).toBeNull();
  });
});

describe('PT and EN wallet shares in exact token units', () => {
  it('keeps decimal percentages beyond basis points and repeating fractions down to the last unit', () => {
    const token = { decimals: 18, native: false, chain: 'eip155:1' };
    const parts = relativeAmountIn('Troque 12,3456789012345678% do meu USDC por SOL', 'USDC')!;
    expect(relativeShortcut(10n ** 18n, token, parts).amount).toBe('0.123456789012345678');
    expect(relativeShortcut(10n ** 18n, token, relativeAnswerIn('dois terços', 'USDC')!).amount).toBe('0.666666666666666666');
    expect(relativeAnswerIn('Use um quarto do meu saldo.', 'USDC')).toEqual({ kind: 'PERCENT', percent: '25' });
    expect(relativeAnswerIn('Transfira tudo que tenho disponível.', 'USDC')).toEqual({ kind: 'ALL' });
    expect(relativeAmountIn('Bridge all my available BRS to Base.', 'BRS')).toEqual({ kind: 'ALL' });
    expect(relativeAmountIn('Swap three quarters of my available SOL', 'SOL')).toEqual({ kind: 'PERCENT', percent: '75' });
  });
  it('declines invalid and ambiguous shares', () => {
    for (const words of ['Swap -20% of my USDC', '100.000000000000001% of my USDC', 'Swap 0% of my USDC',
      'Swap half of my USDC or a quarter of my USDC', 'Troque metade das minhas SOL por USDC'])
      expect(relativeAmountIn(words, 'USDC')).toBeNull();
  });
});

describe('BUILD-FLOFI-PRODUCT-EVOLUTION-001 P02 review: a Solana transfer leaves room for the FloFi fee added on top', () => {
  const usdc = { decimals: 6, native: false, chain: 'solana:mainnet' };
  const sol = { decimals: 9, native: true, chain: 'solana:mainnet' };
  const fee = (amount: bigint) => amount * 80n / 10_000n;
  it('writes the largest "all" whose amount plus the 0.80% fee fits, and never more', () => {
    for (const balance of [100_000_000n, 12_345_678n, 1n, 1_008n, 999_999_999_999n]) {
      const all = relativeShortcut(balance, usdc, { kind: 'ALL' }, { feeOnTop: true });
      if (all.amount === null) { expect(all.units).toBe(0n); continue; }
      expect(all.units + fee(all.units)).toBeLessThanOrEqual(balance);
      expect(all.units + 1n + fee(all.units + 1n)).toBeGreaterThan(balance);
    }
    expect(relativeShortcut(100_000_000n, usdc, { kind: 'ALL' }, { feeOnTop: true }).amount).toBe('99.20635');
    // Native SOL keeps the network reserve first, then the fee room.
    const solAll = relativeShortcut(1_000_000_000n, sol, { kind: 'ALL' }, { feeOnTop: true });
    expect(solAll.units + fee(solAll.units)).toBeLessThanOrEqual(1_000_000_000n - 10_000_000n);
  });
  it('refuses a named share the fee does not fit instead of shrinking it, and leaves other operations unchanged', () => {
    expect(relativeShortcut(100_000_000n, usdc, { kind: 'PERCENT', percent: '99.9' }, { feeOnTop: true })).toMatchObject({ amount: null, shortfall: 'FEE' });
    expect(relativeShortcut(100_000_000n, usdc, { kind: 'PERCENT', percent: '50' }, { feeOnTop: true }).amount).toBe('50');
    expect(relativeShortcut(100_000_000n, usdc, { kind: 'ALL' }).amount).toBe('100');
  });
  it('applies to every transfer by the fee policy (Solana and EVM batches), never to deducted swaps, bridges or supplies', async () => {
    const { feeOnTopFor } = await import('./amount-shortcuts');
    expect(feeOnTopFor({ action: 'TRANSFER' })).toBe(true);
    for (const action of ['SWAP', 'BRIDGE', 'SUPPLY'] as const) expect(feeOnTopFor({ action })).toBe(false);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { createUniversalBridgeFromInput, parseUniversalChat } from './universal-bridge-authoring';
import { answerBuyBitcoin, nextBuyBitcoinStep, readBuyBitcoin, savedOption, type BuyBitcoinDraft } from './buy-bitcoin';

const ADDRESS = 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk';
const step = (draft: BuyBitcoinDraft | null) => nextBuyBitcoinStep(draft!);

describe('BTC-NATIVE-001 Buy Bitcoin conversation (the BUILD examples, EN/PT)', () => {
  it('"Compre 100 USDC em Bitcoin." asks only the network, then the address, then authors the universal bridge to Bitcoin', () => {
    const draft = readBuyBitcoin('Compre 100 USDC em Bitcoin.');
    expect(draft).toMatchObject({ asset: 'USDC', amount: { kind: 'EXACT', value: '100' }, source: null, recipient: null, language: 'PT' });
    const network = step(draft);
    expect(network).toMatchObject({ kind: 'ASK', field: 'source', options: ['Solana', 'Base', 'Arbitrum One', 'Ethereum'] });
    expect(network.kind === 'ASK' && network.text.PT).toBe('Em qual rede está o USDC que você quer usar?');
    const onBase = answerBuyBitcoin(draft!, 'source', 'Base')!;
    expect(step(onBase)).toMatchObject({ kind: 'ASK', field: 'recipient' });
    const ready = step(answerBuyBitcoin(onBase, 'recipient', ADDRESS));
    expect(ready).toMatchObject({ kind: 'READY', sentence: `bridge 100 USDC from Base to Bitcoin receive BTC to ${ADDRESS} via relay slippage 100 bps`,
      input: { source: 'base', destination: 'bitcoin', outputAsset: 'BTC', recipient: ADDRESS, routing: 'RELAY' } });
    // The sentence is the shared grammar: the same command and node as typing it.
    const parsed = parseUniversalChat(ready.kind === 'READY' ? ready.sentence : '')!;
    expect(createUniversalBridgeFromInput('n', parsed).inputs.find(i => i.name === 'recipient')).toMatchObject({ kind: 'ACCOUNT', value: { address: ADDRESS } });
  });
  it('"Converta 0,5 SOL em BTC nativo." and "Convert 0.5 SOL to BTC…" are refused honestly (provider route disabled), suggesting USDC/USDT on Solana', () => {
    for (const text of ['Converta 0,5 SOL em BTC nativo.', 'Convert 0.5 SOL to BTC and send it to my Bitcoin wallet.']) {
      const draft = readBuyBitcoin(text);
      expect(draft).toMatchObject({ asset: 'SOL', source: 'solana', amount: { kind: 'EXACT', value: '0.5' }, recipient: null });
      expect(step(draft)).toMatchObject({ kind: 'REFUSED', code: 'BUY_BITCOIN_SOL_NATIVE_UNAVAILABLE' });
    }
  });
  it('"Troque 25% do meu ETH por Bitcoin." keeps the share for the balance shortcuts and asks the network, then the amount', () => {
    const draft = readBuyBitcoin('Troque 25% do meu ETH por Bitcoin.');
    expect(draft).toMatchObject({ asset: 'ETH', amount: { kind: 'RELATIVE', relative: { kind: 'PERCENT', percent: '25' } } });
    expect(step(draft)).toMatchObject({ kind: 'ASK', field: 'source', options: ['Base', 'Arbitrum One', 'Ethereum', 'Robinhood Chain'] });
    const arbitrum = answerBuyBitcoin(draft!, 'source', 'Arbitrum One')!;
    expect(step(arbitrum)).toMatchObject({ kind: 'ASK', field: 'amount' });
    expect(step(answerBuyBitcoin(arbitrum, 'amount', '0.0125'))).toMatchObject({ kind: 'ASK', field: 'recipient' });
  });
  it('"Compre Bitcoin usando meus USDC da Base." asks the amount; "Compre Bitcoin e envie para minha carteira BTC." never assumes a wallet', () => {
    const base = readBuyBitcoin('Compre Bitcoin usando meus USDC da Base.');
    expect(base).toMatchObject({ asset: 'USDC', source: 'base', amount: null });
    expect(step(base)).toMatchObject({ kind: 'ASK', field: 'amount' });
    const mine = readBuyBitcoin('Compre Bitcoin e envie para minha carteira BTC.');
    expect(mine).toMatchObject({ asset: null, recipient: null });
    expect(step(mine)).toMatchObject({ kind: 'ASK', field: 'asset' });
    const withAll = { ...mine!, asset: 'USDC', source: 'base' as const, amount: { kind: 'EXACT' as const, value: '50' } };
    expect(() => answerBuyBitcoin(withAll, 'recipient', 'minha carteira')).toThrow('BITCOIN_ADDRESS_REQUIRED');
  });
  it('"Buy $100 worth of native Bitcoin using USDC on Base." reads US$100 as 100 USDC and says so', () => {
    const draft = readBuyBitcoin('Buy $100 worth of native Bitcoin using USDC on Base.');
    expect(draft).toMatchObject({ asset: 'USDC', source: 'base', amount: { kind: 'USD', value: '100' }, language: 'EN' });
    const ready = step({ ...draft!, recipient: ADDRESS });
    expect(ready).toMatchObject({ kind: 'READY', input: { amount: '100' } });
    expect(ready.kind === 'READY' && ready.notes.EN[0]).toMatch(/US\$100 is read as 100 USDC/);
    // A dollar amount of a non-stable asset is never priced by FloFi on its own.
    expect(step({ ...draft!, asset: 'ETH', recipient: ADDRESS })).toMatchObject({ kind: 'ASK', field: 'amount' });
  });
  it('reads an address in the request, refuses testnet/EVM/Solana destinations, selling, reais and tokenized BTC', () => {
    expect(readBuyBitcoin(`Buy Bitcoin with 50 USDT on Arbitrum and send it to ${ADDRESS}`)).toMatchObject({ asset: 'USDT', source: 'arbitrum-one', recipient: ADDRESS });
    expect(() => readBuyBitcoin('Compre 100 USDC em Bitcoin para tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toThrow('BITCOIN_ADDRESS_TESTNET');
    expect(() => readBuyBitcoin('Compre 100 USDC em Bitcoin para 0x7e63d8d571a4793941b903ce2f445dcfb1f1090e')).toThrow('BITCOIN_ADDRESS_NOT_BITCOIN');
    expect(() => readBuyBitcoin('Venda 0.1 BTC por USDC')).toThrow('BUY_BITCOIN_SELL_UNSUPPORTED');
    expect(() => readBuyBitcoin('Compre 500 reais de Bitcoin')).toThrow('BUY_BITCOIN_FIAT_AMOUNT');
    expect(readBuyBitcoin('Swap 100 USDC to cbBTC on Base')).toBeNull();
    expect(() => readBuyBitcoin('Buy 0.01 BTC with USDC on Base')).toThrow('BUY_BITCOIN_OUTPUT_AMOUNT');
    expect(() => readBuyBitcoin(`Buy BTC with 100 USDC on Base to ${ADDRESS} or bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4`)).toThrow('BITCOIN_ADDRESS_AMBIGUOUS');
    expect(readBuyBitcoin('Compre Bitcoin com 1.000 USDC na Base')).toMatchObject({ amount: null, asset: 'USDC', source: 'base' });
    expect(readBuyBitcoin('Buy $100 of bitcoin using USDC on Base')).toMatchObject({ amount: { kind: 'USD', value: '100' } });
    expect(readBuyBitcoin('What is the price of Bitcoin?')).toBeNull();
    expect(readBuyBitcoin('bridge 5 USDC from Base to Solana')).toBeNull();
  });
  it('a saved Bitcoin address is offered and picked by its option; amounts keep exact decimal text (no floating point)', () => {
    const saved = [{ label: 'Cold storage', address: ADDRESS }];
    const draft: BuyBitcoinDraft = { source: 'ethereum', asset: 'USDC', amount: { kind: 'EXACT', value: '1234.567891' }, recipient: null, language: 'EN' };
    const ask = nextBuyBitcoinStep(draft, saved);
    expect(ask).toMatchObject({ kind: 'ASK', field: 'recipient', options: [savedOption(saved[0]!)] });
    expect(answerBuyBitcoin(draft, 'recipient', savedOption(saved[0]!), saved)).toMatchObject({ recipient: ADDRESS });
    expect(nextBuyBitcoinStep({ ...draft, recipient: ADDRESS })).toMatchObject({ kind: 'READY', input: { amount: '1234.567891' } });
  });
});

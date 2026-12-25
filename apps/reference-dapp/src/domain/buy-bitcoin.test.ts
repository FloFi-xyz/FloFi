// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { UNIVERSAL_QUOTE_SUBJECTS } from '@defi-workflow-engine/workflow-contracts';
import { STRATEGY_EXAMPLES } from '../engine/strategy-examples';
import { translate } from '../i18n/translate';
import { createUniversalBridgeFromInput, parseUniversalChat } from './universal-bridge-authoring';
import { purchaseBudget, explainPurchase, answerBuyBitcoin, buyBitcoinTurn, BUY_BITCOIN_QUESTION_TTL_MS, nextBuyBitcoinStep, readBuyBitcoin, savedOption, type BuyBitcoinDraft, type BuyBitcoinOpen, type SavedBitcoinAddress } from './buy-bitcoin';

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
  it('"Converta 0,5 SOL em BTC nativo." / "Convert 0.5 SOL to BTC…" are authored like any source: the live quote decides (no hard-coded refusal)', () => {
    for (const text of ['Converta 0,5 SOL em BTC nativo.', 'Convert 0.5 SOL to BTC and send it to my Bitcoin wallet.']) {
      const draft = readBuyBitcoin(text);
      expect(draft).toMatchObject({ asset: 'SOL', source: 'solana', amount: { kind: 'EXACT', value: '0.5' }, recipient: null });
      // "my Bitcoin wallet" is never an address: the address is asked.
      expect(step(draft)).toMatchObject({ kind: 'ASK', field: 'recipient' });
      const ready = step({ ...draft!, recipient: ADDRESS });
      expect(ready).toMatchObject({ kind: 'READY', input: { source: 'solana', inputAsset: 'SOL', destination: 'bitcoin' } });
      expect(ready.kind === 'READY' && ready.notes.EN.join(' ')).toMatch(/Native SOL → BTC depends on the route provider/);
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
    // The irreversible destination is the first note (channels show only the first notes); the dollar reading follows.
    expect(ready.kind === 'READY' && ready.notes.EN[0]).toMatch(/^BTC will be sent to the Bitcoin address bc1/);
    expect(ready.kind === 'READY' && ready.notes.EN[1]).toMatch(/US\$100 is read as 100 USDC/);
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

describe('BTC-NATIVE-001 Buy Bitcoin conversation (chat review findings)', () => {
  const T = 1_800_000_000_000;
  const open = (draft: Partial<BuyBitcoinDraft>, field: BuyBitcoinOpen['field'], openedAt = T): BuyBitcoinOpen =>
    ({ draft: { source: null, asset: null, amount: null, recipient: null, language: 'EN', ...draft }, field, openedAt });
  it('capability examples name FloFi\'s public quote subject as their Bitcoin recipient (refused at Simulate and Review, so a copied example never pays it)', () => {
    const recipients = STRATEGY_EXAMPLES.flatMap(e => e.strategy.action === 'bridge' && e.strategy.destinationNetwork === 'bitcoin' ? [e.strategy.recipient] : []);
    expect(recipients.length).toBe(5);
    expect(new Set(recipients)).toEqual(new Set([UNIVERSAL_QUOTE_SUBJECTS.BITCOIN]));
  });
  it('never reads questions, alerts, schedules, conditions or other requests as a purchase', () => {
    for (const text of ['I want to know the price of bitcoin', 'I want an alert when the price of BTC drops', 'Quanto vale 1 bitcoin em reais?',
      'Compre 100 USDC em Bitcoin toda semana', 'compre 10 USDC de bitcoin todo sábado às 9h', 'compre 10 USDC de bitcoin todos os domingos', 'compre 10 USDC de bitcoin às segundas', 'compre 10 USDC de bitcoin de segunda a sexta', 'buy 10 USDC of bitcoin on Mondays', 'compre 10 USDC de bitcoin 1x por semana', 'buy 10 USDC of BTC everyday at 9am', 'buy 10 USDC of bitcoin hourly', 'buy 10 USDC of bitcoin biweekly', 'compre 10 USDC de bitcoin quinzenalmente às 9h', 'compre 10 USDC de bitcoin nos fins de semana', 'compre 10 USDC de bitcoin de 2 em 2 dias', 'compre 10 USDC de bitcoin dia sim, dia não', 'compre 10 USDC de bitcoin a partir de amanhã, um por dia', 'quero comprar 1 usdc de btc por dia', 'compre 10 USDC de bitcoin por semana', 'Buy bitcoin with 20 USDC per week', 'buy 50 USDC of BTC a month', 'compre bitcoin com 5 USDC todo o dia', 'Buy BTC with 100 USDC on Base when BTC drops below 90k', 'DCA 50 USDC into bitcoin every week',
      'what is bitcoin?', 'bridge 5 USDC from Base to Solana', 'Swap 100 USDC to cbBTC on Base', 'show my BTC chart'])
      expect(readBuyBitcoin(text), text).toBeNull();
    // How long it is kept, or when the person comes back, is no schedule.
    for (const text of ['buy 100 USDC of bitcoin and hold for a month', 'buy 100 USDC of bitcoin, I will wait a week', 'compre 100 USDC de bitcoin, volto daqui a semana que vem']) expect(readBuyBitcoin(text), text).not.toBeNull();
    // Selling another asset FOR BTC is a purchase of BTC; selling BTC is refused.
    expect(readBuyBitcoin('Sell 0.5 ETH for BTC on Arbitrum')).toMatchObject({ asset: 'ETH', source: 'arbitrum-one', amount: { kind: 'EXACT', value: '0.5' } });
    expect(() => readBuyBitcoin('Sell my bitcoin for USDC')).toThrow('BUY_BITCOIN_SELL_UNSUPPORTED');
    expect(() => readBuyBitcoin('Converta 0,1 BTC em USDC')).toThrow('BUY_BITCOIN_SELL_UNSUPPORTED');
  });
  it('decimals below one are amounts (0.125, 0,005), WETH stays WETH, "Solana USDC" spends USDC on Solana', () => {
    expect(readBuyBitcoin('Buy Bitcoin with 0.125 ETH on Base')).toMatchObject({ amount: { kind: 'EXACT', value: '0.125' } });
    expect(answerBuyBitcoin(open({ source: 'base', asset: 'ETH' }, 'amount').draft, 'amount', '0,005')).toMatchObject({ amount: { value: '0.005' } });
    expect(readBuyBitcoin('Buy Bitcoin with 0.1 WETH on Base')).toMatchObject({ asset: 'WETH', source: 'base' });
    expect(nextBuyBitcoinStep({ source: 'base', asset: 'WETH', amount: { kind: 'EXACT', value: '0.1' }, recipient: ADDRESS, language: 'EN' }))
      .toMatchObject({ kind: 'READY', input: { inputAsset: 'WETH' } });
    expect(readBuyBitcoin('Buy Bitcoin with Solana USDC')).toMatchObject({ asset: 'USDC', source: 'solana' });
  });
  it('an invalid amount is asked again with its rule, never an unanswered request', () => {
    expect(nextBuyBitcoinStep({ source: 'base', asset: 'USDC', amount: { kind: 'EXACT', value: '10.1234567' }, recipient: ADDRESS, language: 'EN' }))
      .toMatchObject({ kind: 'ASK', field: 'amount', text: { EN: 'That amount is not valid for USDC: use a positive number with at most 6 decimals.' } });
    const turn = buyBitcoinTurn('0', open({ source: 'base', asset: 'USDC' }, 'amount'), T + 1_000);
    expect(turn).toMatchObject({ kind: 'REFUSED', code: 'BUY_BITCOIN_AMOUNT_INVALID', open: { field: 'amount' } });
  });
  it('a new request replaces the open question; another request or an exact command drops it; a short answer fills it', () => {
    const asked = open({ source: 'ethereum', asset: 'ETH', amount: { kind: 'EXACT', value: '0.02' } }, 'recipient');
    // A new Buy Bitcoin request with its own amount, asset and network is never merged into the old draft.
    expect(buyBitcoinTurn(`Buy Bitcoin with 50 USDC on Base to ${ADDRESS}`, asked, T + 1_000))
      .toMatchObject({ kind: 'READY', input: { source: 'base', inputAsset: 'USDC', amount: '50', recipient: ADDRESS } });
    expect(buyBitcoinTurn('swap 1 USDC to WETH on Base', open({ asset: 'USDC' }, 'source'), T + 1_000)).toEqual({ kind: 'NONE' });
    expect(buyBitcoinTurn(`bridge 5 USDC from Base to Bitcoin receive BTC to ${ADDRESS} via relay`, asked, T + 1_000, { exactCommand: true })).toEqual({ kind: 'NONE' });
    expect(buyBitcoinTurn('swap all my USDC to SOL on Solana', open({ source: 'solana', asset: 'USDC' }, 'amount'), T + 1_000)).toEqual({ kind: 'NONE' });
    expect(buyBitcoinTurn(ADDRESS, asked, T + 1_000)).toMatchObject({ kind: 'READY', input: { source: 'ethereum', inputAsset: 'ETH', amount: '0.02', recipient: ADDRESS } });
  });
  it('cancel ends it; an answer after the question lapsed is not an answer; unusable answers keep the question open', () => {
    const asked = open({ source: 'base', asset: 'USDC' }, 'amount');
    expect(buyBitcoinTurn('cancelar', asked, T + 1_000)).toMatchObject({ kind: 'CANCELLED' });
    expect(buyBitcoinTurn('50', asked, T + BUY_BITCOIN_QUESTION_TTL_MS + 1)).toEqual({ kind: 'NONE' });
    expect(buyBitcoinTurn('25%', asked, T + 1_000)).toMatchObject({ kind: 'ASK', open: { field: 'amount', draft: { amount: { kind: 'RELATIVE', relative: { kind: 'PERCENT', percent: '25' } } } } });
    expect(buyBitcoinTurn('$100', asked, T + 1_000)).toMatchObject({ kind: 'ASK', open: { field: 'recipient', draft: { amount: { kind: 'USD', value: '100' } } } });
    expect(buyBitcoinTurn('DAI', open({}, 'asset'), T + 1_000)).toMatchObject({ kind: 'REFUSED', code: 'BUY_BITCOIN_ASSET_UNSUPPORTED', open: { field: 'asset' } });
    expect(buyBitcoinTurn('Polygon', open({ asset: 'USDC' }, 'source'), T + 1_000)).toMatchObject({ kind: 'REFUSED', code: 'BUY_BITCOIN_NETWORK_UNSUPPORTED', open: { field: 'source' },
      text: { EN: 'That network is not available for buying Bitcoin with this asset. Choose one of: Solana, Base, Arbitrum One, Ethereum.' } });
    expect(buyBitcoinTurn('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', open({ source: 'base', asset: 'USDC', amount: { kind: 'EXACT', value: '5' } }, 'recipient'), T + 1_000))
      .toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_ADDRESS_TESTNET', open: { field: 'recipient' } });
  });
});

describe('BTC-NATIVE-001 Bitcoin Address Book in the web chat (saved Bitcoin addresses at the address question)', () => {
  const T = 1_800_000_000_000, LEGACY = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
  const saved = [{ label: 'Cofre frio', address: ADDRESS }, { label: 'Ana BTC', address: LEGACY }];
  it('offers each saved address as an option and accepts picking one by its option or typing its saved name; never assumes one', () => {
    const asked = buyBitcoinTurn('Buy Bitcoin with 50 USDC on Base', null, T, { saved });
    expect(asked).toMatchObject({ kind: 'ASK', open: { field: 'recipient', draft: { recipient: null } }, options: saved.map(savedOption) });
    const open = asked.kind === 'ASK' ? asked.open : null;
    expect(buyBitcoinTurn(savedOption(saved[1]!), open, T + 1_000, { saved })).toMatchObject({ kind: 'READY',
      input: { source: 'base', destination: 'bitcoin', outputAsset: 'BTC', amount: '50', recipient: LEGACY } });
    expect(buyBitcoinTurn('cofre frio', open, T + 1_000, { saved })).toMatchObject({ kind: 'READY', input: { recipient: ADDRESS } });
    // A pasted address still works beside the saved ones.
    expect(buyBitcoinTurn(LEGACY, open, T + 1_000, { saved })).toMatchObject({ kind: 'READY', input: { recipient: LEGACY } });
    // Without the account's list (chat channels: no verified account link) a saved name is not an address, and nothing is offered.
    expect(buyBitcoinTurn('Cofre frio', open, T + 1_000)).toEqual({ kind: 'NONE' });
    expect(buyBitcoinTurn('Buy Bitcoin with 50 USDC on Base', null, T)).toMatchObject({ kind: 'ASK', options: [] });
  });
  it('a saved address option or name at the open address question is resolved first, however long the name (never forwarded elsewhere)', () => {
    const saved = [{ label: 'Ana e Joao conta conjunta BTC cold storage', address: ADDRESS }];
    const T = 1_800_000_000_000;
    const asked: BuyBitcoinOpen = { draft: { source: 'base', asset: 'USDC', amount: { kind: 'EXACT', value: '50' }, recipient: null, language: 'EN' }, field: 'recipient', openedAt: T };
    for (const reply of [savedOption(saved[0]!), 'ana e joao conta conjunta btc cold storage'])
      expect(buyBitcoinTurn(reply, asked, T + 1_000, { saved }), reply).toMatchObject({ kind: 'READY', input: { recipient: ADDRESS } });
  });
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): `receiveOnly` is the FloFi embedded Bitcoin wallet, whose spending has no safe signature yet.
  it('choosing a wallet FloFi cannot spend from adds one note after its address, in both languages; the question and every other choice stay as they were', () => {
    const EN = 'FloFi cannot send or bridge from this Bitcoin wallet yet: to spend, export its key or connect UniSat, Xverse or Leather.';
    const PT = 'A FloFi ainda não consegue enviar nem fazer bridge a partir desta carteira Bitcoin: para gastar, exporte a chave ou conecte a UniSat, a Xverse ou a Leather.';
    const connected = [{ label: 'UniSat', address: LEGACY }, { label: 'FloFi Wallet', address: ADDRESS, receiveOnly: true }];
    const asked = buyBitcoinTurn('Buy Bitcoin with 50 USDC on Base', null, T, { saved: connected });
    expect(asked).toMatchObject({ kind: 'ASK', options: connected.map(savedOption), text: { EN: 'Which Bitcoin address should receive the BTC?', PT: 'Qual endereço Bitcoin deve receber o BTC?' } });
    const open = asked.kind === 'ASK' ? asked.open : null;
    const notes = (reply: string, saved: readonly SavedBitcoinAddress[]) => {
      const turn = buyBitcoinTurn(reply, open, T + 1_000, { saved });
      return turn.kind === 'READY' ? turn.notes : null;
    };
    const plain = notes(savedOption(connected[0]!), connected)!, told = notes(savedOption(connected[1]!), connected)!;
    expect(plain.EN.join(' ')).not.toContain('cannot send or bridge');
    expect(told.EN).toEqual([`BTC will be sent to the Bitcoin address ${ADDRESS}. Check it: a Bitcoin payment cannot be reversed.`, EN, ...plain.EN.slice(1)]);
    expect(told.PT).toEqual([`O BTC será enviado ao endereço Bitcoin ${ADDRESS}. Confira: um pagamento em Bitcoin não pode ser revertido.`, PT, ...plain.PT.slice(1)]);
    // The web chat answers with the address of the option picked, not its label.
    expect(notes(ADDRESS, connected)).toEqual(told);
    // The interface passes notes through its own translator: this one keeps the conversation's language on a Portuguese page, as the other notes do.
    expect(translate('PT', EN)).toBe(EN);
  });
});

describe('purchase comparison before authoring', () => {
  it.each(['quero comprar 0,003 btc com meus 50 usdc', 'Buy 0.003 Bitcoin with my 50 USDC'])('retains both quantities in %s', text => {
    const p = purchaseBudget(text, 'Arbitrum')!;
    expect(p).toMatchObject({ desired: '0.003', budget: '50', input: 'USDC', output: 'BTC', source: 'arbitrum-one' });
    const answer = explainPurchase(p, { expected: '0.0005', minimum: '0.00049', inputDecimals: 6, outputDecimals: 8,
      provider: 'Relay', fees: [{ amount: '100000', symbol: 'USDC', decimals: 6, included: true }] }, 'PT');
    expect(answer).toContain('insuficiente');
    expect(answer).toContain('300 USDC');
    expect(answer).toContain('0.0005 BTC');
    expect(answer).toContain('0.1 USDC');
    expect(answer).toContain('Só a entrada é fixa');
  });
  it.each(['WBTC', 'cbBTC', 'ETH'])('keeps %s distinct and honors explicit source', asset => {
    expect(purchaseBudget(`buy 0.1 ${asset} using 50 USDC on Base`, 'Arbitrum')).toMatchObject({ output: asset.toUpperCase(), source: 'base' });
  });
});

it('respects explicit unsupported networks and reads a budget preceding the desired amount', () => {
  for (const network of ['Polygon', 'Arbitrum Sepolia']) expect(purchaseBudget(`buy 0.003 BTC with 50 USDC on ${network}`, 'Arbitrum')?.source).toBeUndefined();
  expect(purchaseBudget('I have 50 USDC and want to buy 0.003 native BTC', 'Arbitrum')).toMatchObject({ output: 'BTC', budget: '50', desired: '0.003' });
});

it('uses a named source alias over the selected network and keeps a separately stated budget', () => {
  expect(purchaseBudget('buy 0.003 BTC, I have 50 USDC on ARB network', 'Base')).toMatchObject({ source: 'arbitrum-one', budget: '50' });
});

it('does not count a structured identifier as a second purchase amount', () => {
  for (const id of ['0x1234567890abcdef1234567890abcdef12345678', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', ADDRESS, '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa']) {
    expect(purchaseBudget('Quero comprar 100 USDT em ETH na Arbitrum.\nEndereço: ' + id)).toBeNull();
    expect(purchaseBudget('Buy 0.5 ETH on Base, address: ' + id)).toBeNull();
    expect(purchaseBudget('buy 0.5 ETH using 50 USDC on Base to ' + id)).toMatchObject({ budget: '50', desired: '0.5', input: 'USDC', output: 'ETH' });
  }
});

it('a new ETH purchase never fills the missing BTC network or recipient slot', () => {
  const now = 1_800_000_000_000;
  const first = buyBitcoinTurn('Quero comprar 100 USDT em Bitcoin, rede nativa.', null, now);
  expect(first).toMatchObject({ kind: 'ASK', open: { draft: { asset: 'USDT', recipient: null, amount: { kind: 'EXACT', value: '100' } } } });
  if (first.kind !== 'ASK') throw new Error('Missing native BTC question');
  for (const text of ['comprar 0.5 ETH na Arbitrum', 'buy ETH on Arbitrum', 'quero comprar ETH na Arbitrum'])
    expect(buyBitcoinTurn(text, first.open, now + 1)).toEqual({ kind: 'NONE' });
});

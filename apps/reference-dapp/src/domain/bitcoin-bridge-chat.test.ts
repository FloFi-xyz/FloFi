// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { BITCOIN_ORIGIN_RELAY_OUTPUTS, UNIVERSAL_NETWORKS, UNIVERSAL_QUOTE_SUBJECTS } from '@defi-workflow-engine/workflow-contracts';
import { bitcoinBridgeChatTurn, type BitcoinBridgeChatTurn } from './bitcoin-bridge-chat';
import { bitcoinSendChatTurn } from './bitcoin-send-chat';

const EVM = '0x1111111111111111111111111111111111111111', SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const connected = { EVM, SOLANA };
const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', SOLANA_USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const card = (text: string, options: Parameters<typeof bitcoinBridgeChatTurn>[1] = { connected }) => {
  const turn = bitcoinBridgeChatTurn(text, options);
  if (turn?.kind !== 'CARD' || turn.card.intent !== 'BRIDGE') throw new Error(`expected a bridge card for ${text}: ${JSON.stringify(turn)}`);
  return { ...turn, card: turn.card };
};
const ask = (turn: BitcoinBridgeChatTurn | null) => { if (turn?.kind !== 'ASK') throw new Error(`expected a question: ${JSON.stringify(turn)}`); return turn; };

describe('Bitcoin-origin conversions in the chat (deterministic, EN/PT)', () => {
  it('reads the owner\'s words in English and Portuguese into a locked request on the verified matrix', () => {
    expect(card('convert 0.01 BTC to SOL').card).toEqual({ intent: 'BRIDGE', destination: 'solana', symbol: 'SOL', request: {
      destinationChain: UNIVERSAL_NETWORKS.solana.chain, outputAsset: { kind: 'NATIVE' }, amount: { kind: 'SATS', sats: '1000000' }, recipient: SOLANA } });
    expect(card('bridge 50000 sats to USDC on Base').card).toEqual({ intent: 'BRIDGE', destination: 'base', symbol: 'USDC', request: {
      destinationChain: 'eip155:8453', outputAsset: { kind: 'TOKEN', address: BASE_USDC }, amount: { kind: 'SATS', sats: '50000' }, recipient: EVM } });
    expect(card('swap half my bitcoin for ETH on Arbitrum').card).toMatchObject({ destination: 'arbitrum-one', symbol: 'ETH',
      request: { destinationChain: 'eip155:42161', outputAsset: { kind: 'NATIVE' }, amount: { kind: 'PERCENT', percent: 50 } } });
    expect(card('send all my BTC to Solana as USDT').card).toMatchObject({ destination: 'solana', symbol: 'USDT',
      request: { outputAsset: { kind: 'TOKEN', address: SOLANA_USDT }, amount: { kind: 'PERCENT', percent: 100 }, recipient: SOLANA } });
    expect(card('Converta metade do meu Bitcoin em SOL').card).toMatchObject({ destination: 'solana', symbol: 'SOL', request: { amount: { kind: 'PERCENT', percent: 50 } } });
    expect(card('trocar 0,005 BTC por USDC na Base').card).toMatchObject({ destination: 'base', symbol: 'USDC', request: { amount: { kind: 'SATS', sats: '500000' } } });
    expect(card('converter todo o meu bitcoin em ETH na Ethereum').card).toMatchObject({ destination: 'ethereum', symbol: 'ETH',
      request: { destinationChain: 'eip155:1', amount: { kind: 'PERCENT', percent: 100 } } });
    expect(card('ponte de 20% do meu BTC para USDG na Robinhood').card).toMatchObject({ destination: 'robinhood', symbol: 'USDG',
      request: { destinationChain: 'eip155:4663', outputAsset: { kind: 'TOKEN', address: BITCOIN_ORIGIN_RELAY_OUTPUTS.robinhood[1]!.address }, amount: { kind: 'PERCENT', percent: 20 } } });
    // The exact universal grammar from Bitcoin reads the same way (Relay only, its slippage kept).
    expect(card('bridge 0.01 BTC from Bitcoin to Base receive USDC via relay slippage 50 bps').card.request).toMatchObject({ amount: { kind: 'SATS', sats: '1000000' }, slippageBps: 50 });
    expect(card('convert 0.01 BTC to USDC on Base with 1% slippage').card.request).toMatchObject({ amount: { kind: 'SATS', sats: '1000000' }, slippageBps: 100 });
  });

  it('reads every amount kind: fixed BTC, sats, a percentage, half and max', () => {
    expect(card('convert 0.5 BTC to SOL').card.request.amount).toEqual({ kind: 'SATS', sats: '50000000' });
    expect(card('converta 0,0001 BTC em SOL').card.request.amount).toEqual({ kind: 'SATS', sats: '10000' });
    expect(card('convert 25000 sats to SOL').card.request.amount).toEqual({ kind: 'SATS', sats: '25000' });
    expect(card('convert 10.000 satoshis to SOL').card.request.amount).toEqual({ kind: 'SATS', sats: '10000' });
    expect(card('convert 30% of my BTC to SOL').card.request.amount).toEqual({ kind: 'PERCENT', percent: 30 });
    expect(card('convert half of my bitcoin to SOL').card.request.amount).toEqual({ kind: 'PERCENT', percent: 50 });
    expect(card('convert max BTC to SOL').card.request.amount).toEqual({ kind: 'PERCENT', percent: 100 });
    expect(card('converta tudo do meu bitcoin em SOL').card.request.amount).toEqual({ kind: 'PERCENT', percent: 100 });
    expect(bitcoinBridgeChatTurn('convert 0.000000001 BTC to SOL', { connected })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_TRANSFER_AMOUNT_INVALID' });
  });

  it('names the network only when the asset exists on one verified network, and asks otherwise listing only verified networks', () => {
    expect(card('convert 0.01 BTC to USDG').card.destination).toBe('robinhood');
    expect(card('convert 0.01 BTC to SOL').card.destination).toBe('solana');
    const usdc = ask(bitcoinBridgeChatTurn('convert 0.01 BTC to USDC', { connected }));
    expect(usdc.options).toEqual(['Solana', 'Base', 'Arbitrum One', 'Ethereum']);
    expect(usdc.text.EN).toBe('Which network should receive the USDC? From Bitcoin, FloFi delivers USDC on Solana, Base, Arbitrum One and Ethereum.');
    expect(usdc.text.PT).toBe('Em qual rede você quer receber o USDC? A partir do Bitcoin, a FloFi entrega USDC na Solana, Base, Arbitrum One e Ethereum.');
    expect(ask(bitcoinBridgeChatTurn('swap 0.01 BTC for ETH', { connected })).options).toEqual(['Base', 'Arbitrum One', 'Ethereum', 'Robinhood Chain']);
    expect(ask(bitcoinBridgeChatTurn('convert 0.01 BTC to USDT', { connected })).options).toEqual(['Solana', 'Arbitrum One']);
    // The answer completes the same request; a network the asset does not have is not an answer.
    const base = bitcoinBridgeChatTurn('Base', { open: usdc.open, connected });
    expect(base).toMatchObject({ kind: 'CARD', card: { destination: 'base', symbol: 'USDC', request: { amount: { kind: 'SATS', sats: '1000000' }, recipient: EVM } } });
    expect(bitcoinBridgeChatTurn('Arbitrum One', { open: usdc.open, connected })).toMatchObject({ kind: 'CARD', card: { destination: 'arbitrum-one' } });
    expect(bitcoinBridgeChatTurn('Robinhood Chain', { open: usdc.open, connected })).toBeNull();
    // A network without an asset receives its native coin, stated in the notes.
    const native = card('convert 0.01 BTC to Base');
    expect(native.card).toMatchObject({ destination: 'base', symbol: 'ETH', request: { outputAsset: { kind: 'NATIVE' } } });
    expect(native.notes.EN[0]).toBe('You did not name the asset to receive: FloFi chose ETH, the native coin of Base. To receive USDC, ask again naming it.');
    expect(native.notes.PT[0]).toMatch(/^Você não citou o ativo a receber: a FloFi escolheu ETH/);
    // A conversion with an amount and no destination asks where it goes.
    expect(ask(bitcoinBridgeChatTurn('convert 0.01 BTC', { connected })).options).toEqual(['Solana', 'Base', 'Arbitrum One', 'Ethereum', 'Robinhood Chain']);
  });

  it('asks for a missing amount, and reads the answer (BTC, sats, a percentage, half, max)', () => {
    const open = ask(bitcoinBridgeChatTurn('convert my bitcoin to SOL', { connected }));
    expect(open.open).toMatchObject({ field: 'amount', destination: 'solana' });
    expect(open.text.EN).toBe('How much bitcoin should FloFi convert to SOL on Solana? Write an amount in BTC or sats, a percentage, half or max.');
    for (const [answer, amount] of [['0.002 BTC', { kind: 'SATS', sats: '200000' }], ['0,002', { kind: 'SATS', sats: '200000' }], ['50000 sats', { kind: 'SATS', sats: '50000' }],
      ['40%', { kind: 'PERCENT', percent: 40 }], ['metade', { kind: 'PERCENT', percent: 50 }], ['max', { kind: 'PERCENT', percent: 100 }]] as const)
      expect(bitcoinBridgeChatTurn(answer, { open: open.open, connected }), answer).toMatchObject({ kind: 'CARD', card: { request: { amount } } });
    expect(bitcoinBridgeChatTurn('what is the weather', { open: open.open, connected })).toBeNull();
  });

  it('delivers to an explicit address of the destination network, else the connected wallet of its ecosystem, else asks (never assumed)', () => {
    const explicit = '0x2222222222222222222222222222222222222222';
    expect(card(`bridge 0.01 BTC to USDC on Base to ${explicit}`).card.request.recipient).toBe(explicit);
    expect(card(`convert 0.01 BTC to SOL to ${SOLANA}`, { connected: {} }).card.request.recipient).toBe(SOLANA);
    expect(bitcoinBridgeChatTurn(`bridge 0.01 BTC to Base to ${SOLANA}`, { connected })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_RECIPIENT_INVALID' });
    expect(bitcoinBridgeChatTurn(`bridge 0.01 BTC to Base to ${explicit} or ${EVM}`, { connected })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_RECIPIENT_AMBIGUOUS' });
    // FloFi's public quote subject is never a recipient.
    expect(ask(bitcoinBridgeChatTurn('convert 0.01 BTC to SOL', { connected: { SOLANA: UNIVERSAL_QUOTE_SUBJECTS.SOLANA } })).open.field).toBe('recipient');
    const missing = ask(bitcoinBridgeChatTurn('convert 0.01 BTC to SOL', { connected: { EVM } }));
    expect(missing.open).toMatchObject({ field: 'recipient', destination: 'solana', amount: { kind: 'SATS', sats: '1000000' } });
    expect(missing.text.EN).toBe('Which Solana address receives the SOL? Connect your Solana wallet and say “done”, or write the address. Nothing was prepared.');
    expect(ask(bitcoinBridgeChatTurn('done', { open: missing.open, connected: { EVM } })).text.EN).toMatch(/^No Solana wallet is connected yet/);
    expect(bitcoinBridgeChatTurn('pronto', { open: missing.open, connected })).toMatchObject({ kind: 'CARD', card: { request: { recipient: SOLANA } } });
    expect(bitcoinBridgeChatTurn(SOLANA, { open: missing.open, connected: {} })).toMatchObject({ kind: 'CARD', card: { request: { recipient: SOLANA } } });
    expect(bitcoinBridgeChatTurn('cancel that please now', { open: missing.open, connected })).toBeNull();
    // The card's text names the route and the recipient; the network fee, Relay's fees and the output are left to the live Review.
    const shown = card('bridge 50000 sats to USDC on Base');
    expect(shown.text.EN).toBe('Here is your conversion from Bitcoin: 0.0005 BTC to USDC on Base, delivered to your connected EVM wallet 0x1111…1111. Choose Get quote: FloFi asks Relay for a live route and shows the Review (Bitcoin network fee, Relay’s fees, expected and minimum USDC, total debit). You then approve and sign one Bitcoin transaction in UniSat. Nothing is sent before you sign.');
    expect(shown.text.PT).toMatch(/^Aqui está a sua conversão a partir do Bitcoin: 0,0005 BTC em USDC na rede Base, entregue em sua carteira EVM conectada 0x1111…1111\./);
  });

  it('answers unsupported pairs, assets, networks and providers clearly with the supported list', () => {
    const list = 'Solana (SOL, USDC, USDT), Base (ETH, USDC), Arbitrum One (ETH, USDC, USDT), Ethereum (ETH, USDC) and Robinhood Chain (ETH, USDG)';
    expect(bitcoinBridgeChatTurn('convert 0.01 BTC to USDG on Base', { connected })).toEqual({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_ROUTE_UNSUPPORTED', text: {
      EN: `USDG on Base is not available from Bitcoin. From Bitcoin, FloFi converts native BTC through Relay to ${list}. Nothing was prepared.`,
      PT: `USDG na rede Base não está disponível a partir do Bitcoin. A partir do Bitcoin, a FloFi converte BTC nativo pela Relay para ${list.replace(' and ', ' e ')}. Nada foi preparado.` } });
    expect(bitcoinBridgeChatTurn('convert 0.01 BTC to SOL on Base', { connected })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_ROUTE_UNSUPPORTED' });
    expect(bitcoinBridgeChatTurn('convert 0.01 BTC to WETH on Base', { connected })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_ASSET_UNSUPPORTED' });
    expect(bitcoinBridgeChatTurn('bridge 0.01 BTC to Polygon', { connected })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_NETWORK_UNSUPPORTED' });
    expect(bitcoinBridgeChatTurn('convert 0.01 BTC to SOL via Mayan', { connected })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_PROVIDER_UNSUPPORTED' });
    expect(bitcoinBridgeChatTurn('convert 0.01 BTC to USDC and USDT on Solana', { connected })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_ASSET_AMBIGUOUS' });
    expect(bitcoinBridgeChatTurn('convert 0.01 BTC to USDC on Base or Solana', { connected })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_NETWORK_AMBIGUOUS' });
    expect(bitcoinBridgeChatTurn('convert 0.01 BTC to USDC on Base with 9% slippage', { connected })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_SLIPPAGE_OUT_OF_RANGE' });
  });

  it('answers status questions with the latest run (EN/PT), and after a Bitcoin-origin card without naming bitcoin', () => {
    for (const text of ['status of my bitcoin bridge', 'como está minha conversão de bitcoin?', 'Where is my BTC bridge?', 'acompanhar minha ponte de bitcoin'])
      expect(bitcoinBridgeChatTurn(text), text).toMatchObject({ kind: 'CARD', card: { intent: 'STATUS' } });
    expect(bitcoinBridgeChatTurn('como está minha conversão?')).toBeNull();
    expect(bitcoinBridgeChatTurn('como está minha conversão?', { recentBridge: true })).toMatchObject({ kind: 'CARD', card: { intent: 'STATUS' } });
    // A native transfer's confirmations stay with the Bitcoin transfer card.
    expect(bitcoinBridgeChatTurn('Show my Bitcoin transfer confirmations')).toBeNull();
  });

  it('leaves native sends, fee questions, buying BTC, wrapped bitcoin, DeFi flows and Lightning to their own readers', () => {
    const ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
    for (const text of [`Send 0.001 BTC to ${ADDRESS}`, 'Envie 10.000 satoshis para este endereço', 'Send half of my Bitcoin balance', 'Envie todo meu Bitcoin disponível',
      'Send BTC to Maria', 'Quanto custa enviar Bitcoin agora?', 'How much bitcoin can I send?', 'Mostre as confirmações da minha transferência',
      'Buy Bitcoin with 50 USDC on Base', 'Compre Bitcoin com 100 USDC', 'Convert 100 USDC to BTC', 'Bridge USDC to Bitcoin', 'Send 0.1 WBTC to Base',
      'Withdraw 0.01 BTC from Aave on Ethereum', 'Supply BTC on Aave', 'Send 1000 sats over lightning to Ethereum', 'What is the price of Bitcoin?', 'convert BTC to 100 USDC on Base']) {
      expect(bitcoinBridgeChatTurn(text, { connected }), text).toBeNull();
    }
    // The native send reader itself is unchanged for those messages.
    expect(bitcoinSendChatTurn(`Send 0.001 BTC to ${ADDRESS}`)).toMatchObject({ kind: 'CARD', card: { intent: 'SEND', recipient: ADDRESS } });
  });
});

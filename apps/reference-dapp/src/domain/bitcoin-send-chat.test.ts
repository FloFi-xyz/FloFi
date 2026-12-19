// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { bitcoinSendChatTurn } from './bitcoin-send-chat';

const ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const card = (text: string, options?: Parameters<typeof bitcoinSendChatTurn>[1]) => {
  const turn = bitcoinSendChatTurn(text, options);
  if (turn?.kind !== 'CARD') throw new Error(`expected a card for ${text}: ${JSON.stringify(turn)}`);
  return turn;
};

describe('native Bitcoin transfer requests in the chat (deterministic, EN/PT)', () => {
  it('pre-fills exact BTC and satoshi amounts and a validated recipient, never a guessed one', () => {
    expect(card(`Send 0.001 BTC to ${ADDRESS}`).card).toEqual({ intent: 'SEND', recipient: ADDRESS, amount: { kind: 'SATS', sats: '100000' } });
    expect(card(`Envie 10.000 satoshis para ${ADDRESS}`).card).toEqual({ intent: 'SEND', recipient: ADDRESS, amount: { kind: 'SATS', sats: '10000' } });
    expect(card('Envie 0,0005 BTC para este endereço').card).toEqual({ intent: 'SEND', amount: { kind: 'SATS', sats: '50000' } });
    expect(card('Send 0.001 BTC to this address.').card).toEqual({ intent: 'SEND', amount: { kind: 'SATS', sats: '100000' } });
    const invalid = card('Send 0.000000001 BTC');
    expect(invalid.card).toEqual({ intent: 'SEND' });
    expect(invalid.notes.EN[0]).toMatch(/at most 8 decimal places/);
  });

  it('reads shares of the spendable balance (half, all, percentages) for the server to resolve', () => {
    expect(card('Send half of my Bitcoin balance').card.amount).toEqual({ kind: 'PERCENT', percent: 50 });
    expect(card('Envie todo meu Bitcoin disponível').card.amount).toEqual({ kind: 'PERCENT', percent: 100 });
    expect(card('Send 25% of my BTC').card.amount).toEqual({ kind: 'PERCENT', percent: 25 });
  });

  it('uses a saved Bitcoin recipient only when exactly one is named', () => {
    const saved = [{ label: 'Maria', address: ADDRESS }, { label: 'Cofre', address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' }];
    expect(card('Send 0.01 BTC to Maria', { saved }).card.recipient).toBe(ADDRESS);
    expect(card('Envie 0,01 BTC para a maría', { saved }).card.recipient).toBe(ADDRESS);
    expect(card('Send BTC to my saved recipient', { saved }).card.recipient).toBeUndefined();
  });

  it('answers fee, spendable and confirmation questions with a live card instead of invented numbers', () => {
    expect(card('Quanto custa enviar Bitcoin agora?').card).toEqual({ intent: 'FEE' });
    expect(card('How much does it cost to send BTC?').card).toEqual({ intent: 'FEE' });
    expect(card('Quanto Bitcoin posso enviar?').card).toEqual({ intent: 'SPENDABLE' });
    expect(card('How much bitcoin can I send?').card).toEqual({ intent: 'SPENDABLE' });
    expect(card('Show my Bitcoin transfer confirmations').card).toEqual({ intent: 'STATUS' });
    // Without "Bitcoin" only after a Bitcoin transfer card in this conversation.
    expect(bitcoinSendChatTurn('Mostre as confirmações da minha transferência')).toBeNull();
    expect(card('Mostre as confirmações da minha transferência', { recentBitcoin: true }).card).toEqual({ intent: 'STATUS' });
  });

  it('refuses testnet, invalid and multiple addresses, BTC-origin routes, swaps and Lightning without preparing anything', () => {
    expect(bitcoinSendChatTurn('Send 0.001 BTC to tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_ADDRESS_NOT_MAINNET' });
    expect(bitcoinSendChatTurn('Send 0.001 BTC to bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyx')).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_ADDRESS_INVALID' });
    expect(bitcoinSendChatTurn(`Send 0.001 BTC to ${ADDRESS} and bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4`)).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_RECIPIENT_AMBIGUOUS' });
    for (const text of ['Send 0.01 BTC to Base', 'Envie meu bitcoin para a Solana', 'Transfer my BTC and convert it to ETH', 'Send 1000 sats over lightning to Ethereum'])
      expect(bitcoinSendChatTurn(text), text).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_ORIGIN_ROUTE_UNAVAILABLE' });
  });

  it('leaves buying BTC, wrapped bitcoin and other assets to their own flows', () => {
    for (const text of ['Buy Bitcoin with 50 USDC on Base', 'Compre Bitcoin com 100 USDC', 'Send 0.1 WBTC to 0x1111111111111111111111111111111111111111',
      'Send cbBTC on Base', 'Swap my BTC for USDC', 'Withdraw 0.01 BTC from Aave on Ethereum', 'withdraw my bitcoin from Kamino',
      'send USDC from Base to my bitcoin address ' + ADDRESS, 'Supply BTC on Aave', 'Send 50 USDC to Bitcoin address ' + ADDRESS, 'Send 0.1 ETH to Maria', 'What is the price of Bitcoin?', 'Bridge USDC to Bitcoin'])
      expect(bitcoinSendChatTurn(text), text).toBeNull();
  });
});

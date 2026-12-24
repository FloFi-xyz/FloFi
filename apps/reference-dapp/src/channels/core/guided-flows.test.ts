// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the Bitcoin flows of a chat channel, from the agent's typed call, and the sentence reader's rule that a conversion is
 * proposed only when it is the whole message (audit channels §3 and §9.3). The model is scripted; nothing is sent or signed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { guidedCall } from '../../server/copilot-guided-tools';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../../domain/intelligence/intelligence.test-harness';
import { parseLocalCommand } from '../../domain/commands';
import { initialEditor } from '../../domain/editor';
import { setActiveNetworkScope } from '../../domain/network-scope';
import { composeStrategy, dappReviewContext } from '../../engine/strategy-engine';
import { bitcoinOriginChannelTurn } from './bitcoin-origin.ts';
import { decideTurn, freshState } from './conversation.ts';
import { guidedChannelTurn } from './guided-flows.ts';

beforeAll(() => registerFixtureCatalogs());
afterAll(() => resetNetworkCatalogs());
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));
afterEach(() => setActiveNetworkScope(null));
const EVM = '0x1111111111111111111111111111111111111111', SOLANA = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH', BTC = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const turn = (said: string, value: unknown, addressText = said) => {
  const read = guidedCall(JSON.stringify(value), 'TELEGRAM');
  if (!read.ok) throw new Error(JSON.stringify(read.output));
  return guidedChannelTurn(read.asked, { text: said, addressText, language: 'PT', nowMs: 1_000 });
};

describe('a typed call in a channel', () => {
  it('converts: the same canonical strategy as the sentence, and what is missing is said', () => {
    const typed = turn('pega 0,01 de bitcoin e me dá em USDC na Base', { action: 'BITCOIN_CONVERT', asset: 'usdc', network: 'BASE', amount: '0.01', amountUnit: 'BTC' });
    expect(typed).toEqual({ kind: 'CONVERT', readings: [], turn: bitcoinOriginChannelTurn('convert 0.01 BTC to USDC on Base') });
    const convert = (said: string, value: Record<string, unknown>) => { const got = turn(said, { action: 'BITCOIN_CONVERT', ...value }); if (got.kind !== 'CONVERT') throw new Error(got.kind); return got.turn; };
    const amount = { amount: '0.01', amountUnit: 'BTC' };
    expect(convert(`0.01 BTC to ${SOLANA}, slippage 2%`, { asset: 'SOL', ...amount, recipient: SOLANA, slippage: '200' })).toMatchObject({ kind: 'READY', spec: { destinationNetwork: 'solana', outputAsset: 'SOL', recipient: SOLANA, slippageBps: 200 } });
    const ready = convert('0.01 BTC to SOL slippage 2%', { asset: 'SOL', ...amount, slippage: '200' });
    expect(ready.kind === 'READY' && composeStrategy(ready.spec)).toMatchObject({ ok: true });
    for (const [said, value, code] of [['0.01 BTC to USDC', { asset: 'USDC', ...amount }, 'BITCOIN_ORIGIN_NETWORK_REQUIRED'], ['0.01 BTC', amount, 'BITCOIN_ORIGIN_DESTINATION_REQUIRED'], ['to SOL', { asset: 'SOL', ...amount }, 'BITCOIN_ORIGIN_AMOUNT_REQUIRED'],
      ['half of it to SOL', { asset: 'SOL', share: { kind: 'PERCENT', value: '50' }, amountSaid: 'half of it' }, 'BITCOIN_ORIGIN_EXACT_AMOUNT_REQUIRED'], ['0.01 BTC to WETH', { asset: 'WETH', ...amount }, 'BITCOIN_ORIGIN_DESTINATION_REQUIRED'],
      ['0.01 BTC to WETH on Base', { asset: 'WETH', network: 'BASE', ...amount }, 'BITCOIN_BRIDGE_ROUTE_UNSUPPORTED'], ['0.000000001 BTC to SOL', { asset: 'SOL', amount: '0.000000001', amountUnit: 'BTC' }, 'BITCOIN_TRANSFER_AMOUNT_INVALID'],
      ['0.01 BTC to SOL for Ana', { asset: 'SOL', ...amount, recipientRef: 'NAMED' }, 'BITCOIN_ORIGIN_RECIPIENT_REQUIRED'], ['0.01 BTC to SOL', { asset: 'SOL', ...amount, slippage: '900' }, 'BITCOIN_BRIDGE_SLIPPAGE_OUT_OF_RANGE'],
      [`0.01 BTC to SOL to ${EVM}`, { asset: 'SOL', ...amount, recipient: EVM }, 'UNIVERSAL_RECIPIENT_INVALID']] as const) {
      const got = convert(said, value);
      expect(got, said).toMatchObject({ kind: 'REFUSED', code });
      if (got.kind === 'REFUSED') { expect(got.text.PT, said).not.toBe(got.text.EN); expect(got.text.EN.length).toBeGreaterThan(10); }
    }
  });
  it('delivers no other asset, network or wallet than the ones they wrote', () => {
    const typed = { action: 'BITCOIN_CONVERT', asset: 'USDC', network: 'BASE', amount: '0.01', amountUnit: 'BTC' };
    for (const [said, value, code] of [['0.01 BTC em USDC na Base', { asset: 'ETH' }, 'BITCOIN_ORIGIN_DESTINATION_REQUIRED'], ['0.01 BTC em USDC na Base', { network: 'ARBITRUM' }, 'BITCOIN_ORIGIN_NETWORK_REQUIRED'],
      ['0.01 BTC em USDC na Base pra Dora', { recipientName: 'Dora' }, 'BITCOIN_ORIGIN_RECIPIENT_REQUIRED']] as const) expect(turn(said, { ...typed, ...value }), code).toMatchObject({ kind: 'CONVERT', turn: { kind: 'REFUSED', code } });
  });
  it('sends: one exact transfer in FloFi\'s own grammar, or the way to write one', () => {
    const send = turn(`repassa cinquenta mil sats pra ${BTC}`, { action: 'BITCOIN_SEND', amount: '50000', amountUnit: 'SATS', amountSaid: 'cinquenta mil sats', recipient: BTC });
    expect(send).toEqual({ kind: 'SEND', readings: ['“cinquenta mil sats” → 50000 sats'], sentence: `send 0.0005 BTC on Bitcoin to ${BTC}` });
    if (send.kind === 'SEND') expect(parseLocalCommand(send.sentence, initialEditor().workflow, dappReviewContext(), null)).toMatchObject({ type: 'ADD_RH_TRANSFER', input: { network: 'Bitcoin' } });
    for (const value of [{ amount: '0.01', amountUnit: 'BTC' }, { recipient: BTC }, { recipientRef: 'NAMED', amount: '0.01', amountUnit: 'BTC' }, { share: { kind: 'ALL' }, amountSaid: 'tudo', recipient: BTC }])
      expect(turn(`tudo, 0.01 BTC ${BTC} pra Ana`, { action: 'BITCOIN_SEND', ...value }), JSON.stringify(value)).toMatchObject({ kind: 'REPLY', code: 'BITCOIN_TRANSFER_EXACT_REQUIRED', text: { PT: expect.stringMatching(/^Informe um valor exato/) } });
    expect(turn('0.01 BTC to a friend', { action: 'BITCOIN_SEND', amount: '0.01', amountUnit: 'BTC', recipient: BTC })).toMatchObject({ kind: 'REPLY', code: 'BITCOIN_TRANSFER_EXACT_REQUIRED' });
  });
  it('buys: the same journey, one question at a time', () => {
    expect(turn('gasta 100 USDC', { action: 'BITCOIN_BUY', asset: 'USDC', amount: '100', amountUnit: 'ASSET' })).toMatchObject({ kind: 'BUY', turn: { kind: 'ASK', open: { field: 'source', openedAt: 1_000, draft: { language: 'PT' } } } });
    expect(turn(`100 USDC da Base pra ${BTC}`, { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '100', amountUnit: 'ASSET', recipient: BTC })).toMatchObject({ kind: 'BUY', turn: { kind: 'READY', input: { source: 'base', recipient: BTC } } });
  });
  it('says where the rest is: the balance, the fee and Jupiter Perps are in the app', () => {
    expect(turn('quanto dá pra mandar?', { action: 'BITCOIN_STATUS', about: 'SPENDABLE' })).toMatchObject({ kind: 'REPLY', code: 'BITCOIN_STATUS_IN_APP' });
    expect(turn('taxa agora?', { action: 'BITCOIN_STATUS', about: 'FEE' })).toMatchObject({ kind: 'REPLY', code: 'BITCOIN_FEE_IN_APP' });
    // The tool does not offer it here; an ask that arrives anyway is answered, not run.
    expect(guidedChannelTurn({ action: 'PERPS_OPEN', market: 'SOL' }, { text: '', addressText: '', language: 'EN', nowMs: 0 })).toMatchObject({ kind: 'REPLY', code: 'GUIDED_FLOW_NOT_HERE', text: { EN: expect.stringMatching(/web app/) } });
  });
});

describe('the sentence reader proposes a conversion only when it is the whole message', () => {
  const ONE = 'BITCOIN_ORIGIN_ONE_CONVERSION_ONLY';
  it.each([
    // Reproduced in the audit: each was proposed as a one-time conversion, its other half dropped.
    'convert 0.01 BTC to USDC on Base every Monday', 'convert 0.01 BTC to USDC on Base when BTC hits 150k', 'convert 0.01 BTC to USDC on Base and then lend it',
    'converta 0,01 BTC em SOL na Solana e depois manda metade pra Ana',
    // Not in the audit.
    'convert 0.01 BTC to USDC on Base for Ana', 'swap 0.002 BTC for SOL with 1% slippage', 'troque 25.000 sats por USDC na Base se cair', 'mande 0,001 BTC para a Base em ETH amanhã', 'convert 0.01 BTC to USDC on Base but not now',
    // Where the bitcoin is said to come from is not where the conversion is delivered.
    'convert 0.01 BTC from Base to USDC', 'converta 0,01 BTC da Base em USDC', `convert 0.01 BTC from my wallet ${EVM} to USDC on Base`,
    'converta 0,01 BTC em USDC na Base toda sexta', `convert 0.01 BTC to USDC on Base to ${EVM} and tell me`,
  ])('"%s" proposes nothing', async text => {
    expect(bitcoinOriginChannelTurn(text)).toMatchObject({ kind: 'REFUSED', code: ONE, text: { EN: expect.stringMatching(/Send only the conversion/), PT: expect.stringMatching(/Envie só a conversão/) } });
    const decided = await decideTurn({ content: { kind: 'TEXT', text }, state: freshState('EN'), optedOut: false, interpret: async () => { throw new Error('unexpected model call'); }, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy' });
    expect(decided).toMatchObject({ action: 'REPLY', outcome: ONE, command: null });
  });
  it.each(['convert 0.01 BTC to USDC on Base', 'convert 0.01 BTC to USDC on Base to my connected wallet', 'converta 0,01 BTC em USDC da Base', 'converta 0,01 BTC em USDC na rede da Base', 'please convert 0.01 BTC into USDC on the Base network', 'convert 0.01 BTC to USDC on Base to my wallet, please', 'swap 0.01 BTC for ETH on Arbitrum One via Relay', 'bridge 50000 sats to ETH on Robinhood Chain now',
    'por favor converta 0,01 BTC em USDC na rede Base', 'mande 0,001 BTC para a Arbitrum em USDT', `converta 0,01 BTC em USDC na Solana para ${SOLANA}`, `convert 0.01 BTC to USDC on Base to ${EVM}`])('"%s" is still proposed', text => {
    expect(bitcoinOriginChannelTurn(text)).toMatchObject({ kind: 'READY', spec: { action: 'bridge', sourceNetwork: 'bitcoin' } });
  });
});

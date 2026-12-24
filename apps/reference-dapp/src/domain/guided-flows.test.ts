// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what FloFi does with the typed arguments of `start_guided_flow`. The model is scripted: each case pairs a person's
 * sentence, in words no reader of FloFi knows, with the call a model makes of it. No model, wallet, network or provider is reached.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from './intelligence/intelligence.test-harness';
import { bitcoinBridgeChatTurn, type BitcoinBridgeChatTurn } from './bitcoin-bridge-chat';
import { bitcoinSendChatTurn } from './bitcoin-send-chat';
import { buyBitcoinTurn, savedOption } from './buy-bitcoin';
import { guidedFlowOf, guidedRecall, guidedTurn, readGuidedCall, GUIDED_ACTIONS, GUIDED_CHANNEL_ACTIONS, type GuidedAsk, type GuidedEnvironment } from './guided-flows';
import type { JupiterPerpsOpenInput } from './jupiter-perps-authoring';
import { decidePerpsTurn } from './jupiter-perps-chat';
import type { SavedRecipient } from './saved-recipients';

beforeAll(registerFixtureCatalogs);
afterAll(resetNetworkCatalogs);
const BTC = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', BTC_2 = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', TESTNET = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const EVM = '0x1111111111111111111111111111111111111111', EVM_2 = '0x2222222222222222222222222222222222222222', SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const saved = (id: string, label: string, address: string, ecosystem: SavedRecipient['ecosystem']): SavedRecipient => ({ id, label, address, ecosystem, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
const ANA = saved('a', 'Ana', BTC, 'BITCOIN'), CAIO = saved('c', 'Caio', EVM_2, 'EVM'), COFRE = saved('f', 'Cofre', BTC_2, 'BITCOIN');
const plan: JupiterPerpsOpenInput = { operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' };
const env = (text: string, extra: Partial<GuidedEnvironment> = {}): GuidedEnvironment => ({ text, addressText: text, language: 'EN', nowMs: 1_000, ...extra });
const call = (value: unknown): GuidedAsk => { const read = readGuidedCall(value); if (!read.ok) throw new Error(`${read.code} ${read.field}`); return read.call; };
const turn = (said: string, value: unknown, extra: Partial<GuidedEnvironment> = {}) => guidedTurn(call(value), env(said, extra));

describe('the call: closed fields, a code and the field for anything else', () => {
  it('keeps what was settled, drops nulls and empties, and reads its own result to the same call', () => {
    for (const value of [{ action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '020.50', leverage: null, slippage: '' }, { action: 'BITCOIN_BUY', asset: 'USDC', share: { kind: 'PERCENT', value: '25%' }, recipientRef: '[#2]' },
      { action: 'PERPS_CHANGE', changeBy: { field: 'LEVERAGE', op: 'INCREASE', value: '1' } }, { action: 'BITCOIN_SEND', recipientName: 'Ana' }, { action: 'BITCOIN_STATUS', about: 'FEE' }]) {
      const read = readGuidedCall({ ...value, ...'collateral' in value ? { collateral: '20.50' } : {} });
      expect(read.ok, JSON.stringify(value)).toBe(true);
      if (read.ok) expect(readGuidedCall(JSON.parse(JSON.stringify(read.call)))).toEqual(read);
    }
    expect(call({ action: 'PERPS_OPEN', market: 'SOL', leverage: null, collateral: '20.50' })).toEqual({ action: 'PERPS_OPEN', market: 'SOL', collateral: '20.5' });
    expect(call({ action: 'BITCOIN_SEND', recipientName: '[saved recipient]' })).toEqual({ action: 'BITCOIN_SEND', recipientRef: 'NAMED' });
  });
  it.each([
    [null, 'GUIDED_ARGUMENTS_INVALID', 'arguments'], [[], 'GUIDED_ARGUMENTS_INVALID', 'arguments'], [{}, 'GUIDED_ACTION_UNKNOWN', 'action'], [{ action: 'PERPS_LIMIT_ORDER' }, 'GUIDED_ACTION_UNKNOWN', 'action'],
    [{ action: 'PERPS_OPEN', wallet: 'x' }, 'GUIDED_FIELD_UNKNOWN', 'wallet'],
    // "Close 10 USDC of it": the part that cannot be done is told to the model, never dropped from a full close.
    [{ action: 'PERPS_CLOSE', portion: 'ALL', collateral: '10' }, 'GUIDED_FIELD_NOT_FOR_ACTION', 'collateral'], [{ action: 'PERPS_CLOSE', market: 'SOL' }, 'GUIDED_FIELD_REQUIRED', 'portion'],
    [{ action: 'BITCOIN_STATUS' }, 'GUIDED_FIELD_REQUIRED', 'about'], [{ action: 'BITCOIN_SEND', amount: '0.1' }, 'GUIDED_FIELD_REQUIRED', 'amountUnit'],
    [{ action: 'BITCOIN_SEND', amount: '50', amountUnit: 'USD' }, 'GUIDED_FIELD_INVALID', 'amountUnit'], [{ action: 'BITCOIN_CONVERT', amount: '50', amountUnit: 'ASSET' }, 'GUIDED_FIELD_INVALID', 'amountUnit'],
    [{ action: 'BITCOIN_BUY', amount: '1', amountUnit: 'ASSET', share: { kind: 'ALL' } }, 'GUIDED_FIELDS_CONFLICT', 'share'], [{ action: 'BITCOIN_SEND', recipient: BTC, recipientRef: '#1' }, 'GUIDED_FIELDS_CONFLICT', 'recipientRef'],
    [{ action: 'BITCOIN_SEND', recipientRef: 'SELF', recipientName: 'Ana' }, 'GUIDED_FIELDS_CONFLICT', 'recipientName'],
    [{ action: 'PERPS_CHANGE', collateral: '30', changeBy: { field: 'COLLATERAL', op: 'INCREASE', value: '5' } }, 'GUIDED_FIELDS_CONFLICT', 'changeBy'],
    [{ action: 'PERPS_CHANGE', changeBy: { field: 'LEVERAGE', op: 'MULTIPLY', value: '20', unit: 'PERCENT' } }, 'GUIDED_FIELD_INVALID', 'changeBy'],
    [{ action: 'PERPS_CHANGE', changeBy: { field: 'SIZE', op: 'INCREASE', value: '1' } }, 'GUIDED_FIELD_INVALID', 'changeBy'],
    [{ action: 'PERPS_OPEN', collateral: '-5' }, 'GUIDED_FIELD_INVALID', 'collateral'], [{ action: 'PERPS_OPEN', collateral: '0' }, 'GUIDED_FIELD_INVALID', 'collateral'], [{ action: 'PERPS_OPEN', collateral: 20 }, 'GUIDED_FIELD_INVALID', 'collateral'],
    [{ action: 'PERPS_OPEN', leverage: '2x' }, 'GUIDED_FIELD_INVALID', 'leverage'], [{ action: 'PERPS_OPEN', market: 'DOGE' }, 'GUIDED_FIELD_INVALID', 'market'], [{ action: 'BITCOIN_BUY', network: 'POLYGON' }, 'GUIDED_FIELD_INVALID', 'network'],
    [{ action: 'BITCOIN_SEND', share: { kind: 'PERCENT', value: '150' } }, 'GUIDED_FIELD_INVALID', 'share'], [{ action: 'BITCOIN_BUY', share: { kind: 'ALL_EXCEPT', value: '5' } }, 'GUIDED_FIELD_INVALID', 'share'],
    [{ action: 'BITCOIN_SEND', recipient: 'my friend' }, 'GUIDED_FIELD_INVALID', 'recipient'], [{ action: 'BITCOIN_SEND', recipientRef: 'Ana' }, 'GUIDED_FIELD_INVALID', 'recipientRef'],
  ])('%j → %s (%s)', (value, code, field) => { expect(readGuidedCall(value)).toEqual({ ok: false, code, field }); });
  it('a surface refuses the flows it does not have', () => {
    expect(readGuidedCall({ action: 'PERPS_OPEN' }, GUIDED_CHANNEL_ACTIONS)).toEqual({ ok: false, code: 'GUIDED_ACTION_NOT_HERE', field: 'action' });
    expect(readGuidedCall({ action: 'BITCOIN_BUY' }, GUIDED_CHANNEL_ACTIONS).ok).toBe(true);
    expect(GUIDED_ACTIONS.filter(action => !(GUIDED_CHANNEL_ACTIONS as readonly string[]).includes(action))).toEqual(['PERPS_OPEN', 'PERPS_CLOSE', 'PERPS_POSITIONS', 'PERPS_CHANGE']);
  });
});

describe('Jupiter Perps: the turn the sentence reader gives, from words it does not know', () => {
  it('opens with what was said, in any of the three languages, and shows how a number in words was read', () => {
    const open = decidePerpsTurn('Open a SOL long with 20 USDC collateral and 2x leverage.', null);
    // None of these is read by the sentence reader.
    expect(turn('quero ficar comprado em solana: 20 dólares, 2 vezes', { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20', leverage: '2' })).toEqual({ flow: 'PERPS', readings: [], turn: open });
    expect(turn('get me long Solana with twenty bucks, doubled', { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20', amountSaid: 'twenty bucks', leverage: '2', leverageSaid: 'doubled' }))
      .toEqual({ flow: 'PERPS', readings: ['“twenty bucks” → 20 USDC', '“doubled” → 2x'], turn: open });
    expect(turn('un short de bitcoin con treinta USDC, a 5 veces', { action: 'PERPS_OPEN', market: 'BTC', side: 'SHORT', collateral: '30', amountSaid: 'treinta USDC', leverage: '5' }))
      .toMatchObject({ readings: ['“treinta USDC” → 30 USDC'], turn: { kind: 'OPEN', input: { market: 'BTC', side: 'short', collateral: '30', leverage: '5', slippage: '200' } } });
  });
  it('asks for a direction or a market written nowhere, in the flow\'s own words, and takes what they say to that question', () => {
    const typed = { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20', leverage: '2' }, side = { turn: { kind: 'ASK', open: { kind: 'OPEN', field: 'side', draft: { market: 'SOL', collateral: '20', leverage: '2' } }, text: { EN: expect.stringMatching(/^Long or Short/) } } };
    for (const said of ['SOL 20 USDC 2x', 'quero apostar que a solana sobe: 20 dólares, 2 vezes', 'bet 20 bucks that Solana goes up, 2x', 'abre um vendido de SOL com 20 USDC e 2x', 'abre un corto de SOL con 20 USDC a 2x']) expect(turn(said, typed), said).toMatchObject(side);
    expect(turn('open a long with 20 USDC at 2x', typed)).toMatchObject({ turn: { kind: 'ASK', open: { field: 'market', draft: { side: 'long' } } } });
    // The words the flow's own reader takes, and those of an earlier message, are theirs.
    for (const [said, value] of [['abre um comprado de SOL com 20 USDC e 2x', 'LONG'], ['quero estar vendida em SOL, 20 USDC, 2x', 'SHORT'], ['abre un corto de SOL con 20 USDC a 2x', 'SHORT'], ['una posición larga en SOL, 20 USDC, 2x', 'LONG']] as const) expect(turn(said, { ...typed, side: value }), said).toMatchObject({ readings: [], turn: { kind: 'OPEN', input: { side: value.toLowerCase() } } });
    expect(turn('20 USDC, 2x then', typed, { addressText: 'I would like a SOL long\n20 USDC, 2x then' })).toMatchObject({ turn: { kind: 'OPEN' } });
    // It is asked once: said to that question in other words it is taken, and shown; what the message contradicts is not.
    expect(turn('SOL 20 USDC 2x\nque suba', typed, { answers: 'side' })).toMatchObject({ readings: ['“que suba” → Long'], turn: { kind: 'OPEN', input: { side: 'long' } } });
    expect(turn('SOL 20 USDC 2x\nshort', typed, { answers: 'side' })).toMatchObject(side); expect(turn('SOL 20 USDC 2x\nque suba', typed, { answers: 'market' })).toMatchObject(side);
    // Of the plan being changed, what it holds already needs no words; a new direction does. A close is named by them too.
    expect(turn('add 5 usdc', { action: 'PERPS_CHANGE', market: 'SOL', side: 'LONG', changeBy: { field: 'COLLATERAL', op: 'INCREASE', value: '5' } }, { perpsPlan: plan })).toMatchObject({ turn: { kind: 'OPEN', edited: ['collateral'] } });
    expect(turn('flip it', { action: 'PERPS_CHANGE', side: 'SHORT' }, { perpsPlan: plan })).toMatchObject({ turn: { kind: 'ASK', open: { kind: 'EDIT' } } }); expect(turn('flip it\nthe other way round', { action: 'PERPS_CHANGE', side: 'SHORT' }, { perpsPlan: plan, answers: 'EDIT' })).toMatchObject({ readings: ['“the other way round” → Short'], turn: { kind: 'OPEN', edited: ['side'] } });
    // A close leaves out what is written nowhere, so the flow closes the only position there is, or asks which.
    for (const [said, value, request] of [['close my position', { market: 'SOL' }, { market: null, side: null }], ['close my position', { market: 'SOL', side: 'LONG' }, { market: null, side: null }], ['fecha minha posição de SOL', { market: 'SOL', side: 'LONG' }, { market: 'SOL', side: null }], ['cierra mi corto', { market: 'BTC', side: 'SHORT' }, { market: null, side: 'short' }]] as const)
      expect(turn(said, { action: 'PERPS_CLOSE', portion: 'ALL', ...value }), said).toMatchObject({ turn: { kind: 'CLOSE', request } });
    expect(turn('fecha meu vendido de SOL', { action: 'PERPS_CLOSE', portion: 'ALL', market: 'SOL', side: 'LONG' })).toMatchObject({ turn: { kind: 'REFUSED' } });
  });
  it('keeps the operation when the message holds another one (engine §3.3: it asked "Which market" and lost both)', () => {
    expect(turn('open a SOL long with 20 USDC and 2x, then swap 10 USDC to ETH', { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20', leverage: '2' })).toMatchObject({ turn: { kind: 'OPEN', input: plan } });
  });
  it('asks for a value nobody gave, never the model\'s own', () => {
    const typed = { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20', leverage: '3' };
    expect(turn('long solana com 20 usdc', typed)).toMatchObject({ readings: [], turn: { kind: 'ASK', open: { kind: 'OPEN', field: 'leverage', draft: { market: 'SOL', side: 'long', collateral: '20' } } } });
    // A quote that is not theirs, or that writes another number, supports nothing.
    for (const leverageSaid of ['bem alavancado', '20 usdc', '2']) expect(turn('long solana com 20 usdc', { ...typed, leverageSaid }), leverageSaid).toMatchObject({ readings: [], turn: { kind: 'ASK', open: { field: 'leverage' } } });
    expect(turn('abre pra mim', { action: 'PERPS_OPEN' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'market' }, options: { EN: ['SOL', 'BTC', 'ETH'] } } });
    expect(turn('SOL 20 USDC 2x', { action: 'PERPS_OPEN', market: 'SOL', collateral: '20', leverage: '2' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'side' } } });
    // Written as a percentage, or as a negative number: not that amount.
    expect(turn('long sol with 25% of my money at 2x', { ...typed, collateral: '25', leverage: '2' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'collateral' } } });
    expect(turn('long sol with -5 USDC at 2x', { ...typed, collateral: '5', amountSaid: '-5 USDC', leverage: '2' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'collateral' } } });
    // An earlier message of theirs counts.
    expect(turn('make it a long then', { ...typed, leverage: '2' }, { addressText: 'I have 20 USDC for solana, 2x\nmake it a long then' })).toMatchObject({ turn: { kind: 'OPEN' } });
  });
  it('refuses what the flow refuses: a leverage it cannot take, a slippage out of range or that nobody stated', () => {
    const typed = { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20', leverage: '2' }, words = 'long sol 20 usdc 2x 0.5x 2.555x';
    expect(turn(words, { ...typed, leverage: '0.5' })).toMatchObject({ turn: { kind: 'REFUSED', open: { kind: 'OPEN', field: 'leverage', draft: { collateral: '20' } } } });
    expect(turn(words, { ...typed, leverage: '2.555' })).toMatchObject({ turn: { kind: 'REFUSED' } });
    expect(turn(`${words} slippage 1%`, { ...typed, slippage: '100' })).toMatchObject({ turn: { kind: 'OPEN', input: { slippage: '100' } } });
    expect(turn(`${words}, deslizamento de um por cento`, { ...typed, slippage: '100', slippageSaid: 'um por cento' })).toMatchObject({ readings: ['“um por cento” → 1%'], turn: { kind: 'OPEN', input: { slippage: '100' } } });
    for (const [text, slippage] of [[words, '100'], [`${words} slippage 50%`, '5000']] as const) expect(turn(text, { ...typed, slippage }), slippage).toMatchObject({ turn: { kind: 'REFUSED', text: { EN: expect.stringMatching(/^Slippage must be between/) } } });
    // The flow's own default, sent back by the model, is the default: stated with the plan as always.
    expect(turn(words, { ...typed, slippage: '200' })).toMatchObject({ turn: { kind: 'OPEN', input: { slippage: '200' } } });
  });
  it('closes in full only, and lists or answers about the positions', () => {
    expect(turn('encerra tudo que eu tenho de solana comprado', { action: 'PERPS_CLOSE', portion: 'ALL', market: 'SOL', side: 'LONG' })).toEqual({ flow: 'PERPS', readings: [], turn: decidePerpsTurn('close my SOL long position', null) });
    expect(turn('ciérrala', { action: 'PERPS_CLOSE', portion: 'ALL' })).toMatchObject({ turn: { kind: 'CLOSE', request: { market: null, side: null, slippage: '200' } } });
    expect(turn('take a third of it off the table', { action: 'PERPS_CLOSE', portion: 'PART' })).toMatchObject({ turn: { kind: 'REFUSED', text: { EN: expect.stringMatching(/^Only a full close/) } } });
    expect(turn('o que eu tenho aberto lá?', { action: 'PERPS_POSITIONS' })).toMatchObject({ turn: { kind: 'POSITIONS' } });
    expect(turn('como vai meu lucro no bitcoin?', { action: 'PERPS_POSITIONS', topic: 'PNL', market: 'BTC' })).toMatchObject({ turn: { kind: 'INFO', request: { topic: 'PNL', market: 'BTC', side: null } } });
  });
  it('changes the prepared plan: a new value, or a change FloFi computes', () => {
    const change = (said: string, value: Record<string, unknown>, extra: Partial<GuidedEnvironment> = {}) => turn(said, { action: 'PERPS_CHANGE', ...value }, { perpsPlan: plan, ...extra }).turn;
    expect(change('pensando bem, 30 e vendido', { collateral: '30', side: 'SHORT' })).toMatchObject({ kind: 'OPEN', input: { ...plan, collateral: '30', side: 'short' }, edited: ['side', 'collateral'] });
    // "Increase by" and "change to" are two operations; the model never does the sum.
    expect(change('put 5 more in', { changeBy: { field: 'COLLATERAL', op: 'INCREASE', value: '5' } })).toMatchObject({ kind: 'OPEN', input: { ...plan, collateral: '25' }, edited: ['collateral'] });
    expect(change('um ponto a menos de alavancagem', { changeBy: { field: 'LEVERAGE', op: 'DECREASE', value: '1' }, leverageSaid: 'um ponto' })).toMatchObject({ kind: 'OPEN', input: { ...plan, leverage: '1' } });
    expect(change('duplica el colateral', { changeBy: { field: 'COLLATERAL', op: 'MULTIPLY', value: '2' }, amountSaid: 'duplica' })).toMatchObject({ kind: 'OPEN', input: { ...plan, collateral: '40' } });
    expect(change('10% a mais', { changeBy: { field: 'COLLATERAL', op: 'INCREASE', value: '10', unit: 'PERCENT' } })).toMatchObject({ kind: 'OPEN', input: { ...plan, collateral: '22' } });
    expect(change('add 5 usdc and use 3x', { changeBy: { field: 'COLLATERAL', op: 'INCREASE', value: '5' }, leverage: '3' })).toMatchObject({ kind: 'OPEN', input: { ...plan, collateral: '25', leverage: '3' }, edited: ['collateral', 'leverage'] });
    expect(change('add 5 usdc, keep it long', { changeBy: { field: 'COLLATERAL', op: 'INCREASE', value: '5' }, side: 'LONG' })).toMatchObject({ kind: 'OPEN', input: { ...plan, collateral: '25' }, edited: ['collateral'] });
  });
  it('leaves the plan as it is when a change is not exact, not theirs, or has no plan', () => {
    const change = (said: string, value: Record<string, unknown>, extra: Partial<GuidedEnvironment> = {}) => turn(said, { action: 'PERPS_CHANGE', ...value }, { perpsPlan: plan, ...extra }).turn;
    expect(change('take 20 out', { changeBy: { field: 'COLLATERAL', op: 'DECREASE', value: '20' } })).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/more than 0 USDC/) } });
    // 2x and 0.7% more is 2.014x, which the protocol's two decimals cannot hold: never rounded for them.
    expect(change('0.7% more leverage', { changeBy: { field: 'LEVERAGE', op: 'INCREASE', value: '0.7', unit: 'PERCENT' } })).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/at most two decimals/) } });
    expect(change('2x please', { leverage: '2' })).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/already the plan/) } });
    // One value of two is not theirs: nothing is changed, and FloFi asks what should be.
    expect(change('3x', { leverage: '3', collateral: '50' })).toMatchObject({ kind: 'ASK', open: { kind: 'EDIT', plan, value: null } });
    expect(change('change it', {})).toMatchObject({ kind: 'ASK', open: { kind: 'EDIT' } });
    for (const perpsPlan of [null, undefined]) expect(change('3x', { leverage: '3' }, { perpsPlan: perpsPlan as null })).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/no prepared Jupiter Perps plan/), PT: expect.stringMatching(/Não há um plano/) } });
  });
});

describe('Buy Bitcoin: one question at a time, from typed values', () => {
  it('reads the same purchase as the sentence, in words the sentence reader does not know', () => {
    const said = `me arruma uns bitcoins, pode gastar 100 USDC da Base, manda pra ${BTC}`;
    expect(buyBitcoinTurn(said, null, 1_000)).toEqual({ kind: 'NONE' });
    const typed = turn(said, { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '100', amountUnit: 'ASSET', recipient: BTC }, { language: 'PT' });
    expect(typed).toEqual({ flow: 'BITCOIN_BUY', readings: [], turn: buyBitcoinTurn(`Compre Bitcoin com 100 USDC na Base para ${BTC}`, null, 1_000) });
    expect(typed.turn).toMatchObject({ kind: 'READY', sentence: `bridge 100 USDC from Base to Bitcoin receive BTC to ${BTC} via relay slippage 100 bps` });
  });
  it('does not lose the purchase beside another request, and asks where it goes (engine §3.3)', () => {
    expect(turn('buy 100 USDC of Bitcoin on Base and send 10 USDC to Ana', { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '100', amountUnit: 'ASSET' }, { savedBitcoin: [{ label: 'Ana', address: BTC }] }))
      .toMatchObject({ turn: { kind: 'ASK', open: { field: 'recipient', draft: { asset: 'USDC', source: 'base', amount: { kind: 'EXACT', value: '100' } } }, options: [savedOption({ label: 'Ana', address: BTC })] } });
  });
  it('asks for each thing nobody settled: token, network, amount', () => {
    expect(turn('quero uns satoshis', { action: 'BITCOIN_BUY' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'asset' }, options: ['USDC', 'ETH', 'USDT'] } });
    expect(turn('con mis USDC', { action: 'BITCOIN_BUY', asset: 'USDC' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'source' }, options: ['Solana', 'Base', 'Arbitrum One', 'Ethereum'] } });
    // An amount the model made up, and one whose token nobody named, are asked.
    expect(turn('with my USDC on Base', { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '50', amountUnit: 'ASSET' })).toMatchObject({ readings: [], turn: { kind: 'ASK', open: { field: 'amount', draft: { amount: null } } } });
    expect(turn('buy 100 worth of bitcoin', { action: 'BITCOIN_BUY', amount: '100', amountUnit: 'ASSET' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'asset', draft: { amount: null } } } });
    expect(turn('gasta 0,5 sol', { action: 'BITCOIN_BUY', asset: 'SOL', amount: '0.5', amountUnit: 'ASSET' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'recipient', draft: { source: 'solana' } } } });
    expect(turn('pay with DOGE', { action: 'BITCOIN_BUY', asset: 'DOGE' })).toMatchObject({ turn: { kind: 'REFUSED', code: 'BUY_BITCOIN_ASSET_UNSUPPORTED', open: null } });
  });
  it('keeps a share for the balance FloFi reads, only when they said it', () => {
    const buy = (said: string, share: unknown, amountSaid?: string) => turn(said, { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', share, ...amountSaid ? { amountSaid } : {} });
    expect(buy('la mitad de mis USDC de Base', { kind: 'PERCENT', value: '50' }, 'la mitad')).toMatchObject({ readings: ['“la mitad” → 50%'], turn: { kind: 'ASK', open: { field: 'amount', draft: { amount: { kind: 'RELATIVE', relative: { kind: 'PERCENT', percent: '50' } } } } } });
    expect(buy('25% of my USDC on Base', { kind: 'PERCENT', value: '25' })).toMatchObject({ readings: [], turn: { open: { draft: { amount: { relative: { percent: '25' } } } } } });
    expect(buy('everything but 25%', { kind: 'ALL_EXCEPT', value: '25%' })).toMatchObject({ turn: { open: { draft: { amount: { relative: { kind: 'PERCENT', percent: '75' } } } } } });
    expect(buy('1/3 of it', { kind: 'FRACTION', value: '1/3' })).toMatchObject({ turn: { open: { draft: { amount: { relative: { kind: 'FRACTION', numerator: '1', denominator: '3' } } } } } });
    // The critique's §1.2: "all" the person never said, or a share the model chose, is not taken.
    expect(buy('use my USDC on Base, just a small part of it', { kind: 'ALL' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'amount', draft: { amount: null } } } });
    expect(buy('50 USDC on Base', { kind: 'PERCENT', value: '50' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'amount', draft: { amount: null } } } });
  });
  it('never turns a quantity of bitcoin into an amount to spend, and reads dollars as today', () => {
    for (const [amount, amountUnit] of [['0.01', 'BTC'], ['50000', 'SATS']] as const) expect(turn(`I want ${amount}`, { action: 'BITCOIN_BUY', asset: 'USDC', amount, amountUnit })).toMatchObject({ turn: { kind: 'REFUSED', code: 'BUY_BITCOIN_OUTPUT_AMOUNT' } });
    expect(turn(`cem dólares, da Base, pra ${BTC}`, { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '100', amountUnit: 'USD', amountSaid: 'cem dólares', recipient: BTC }))
      .toMatchObject({ readings: ['“cem dólares” → US$100'], turn: { kind: 'READY', input: { amount: '100' }, notes: { EN: expect.arrayContaining([expect.stringMatching(/^US\$100 is read as 100 USDC/)]) } } });
    expect(turn('100 dollars of my ETH on Base', { action: 'BITCOIN_BUY', asset: 'ETH', network: 'BASE', amount: '100', amountUnit: 'USD' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'amount' }, text: { EN: expect.stringMatching(/How much ETH should I use/) } } });
  });
  it('takes only an address they wrote or saved, and asks between two', () => {
    const buy = (said: string, value: Record<string, unknown>, extra: Partial<GuidedEnvironment> = {}) => turn(said, { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '10', amountUnit: 'ASSET', ...value }, extra).turn;
    expect(buy('10 USDC', { recipient: BTC })).toMatchObject({ kind: 'ASK', open: { field: 'recipient' } });
    // One character away from what they wrote is not what they wrote.
    expect(buy(`10 USDC to ${BTC_2}`, { recipient: BTC })).toMatchObject({ kind: 'ASK', open: { field: 'recipient' } });
    expect(buy(`10 USDC to ${BTC} or ${BTC_2}`, { recipient: BTC })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_ADDRESS_AMBIGUOUS', open: { field: 'recipient', draft: { recipient: null } } });
    expect(buy(`10 USDC to ${TESTNET}`, { recipient: TESTNET })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_ADDRESS_TESTNET', open: { field: 'recipient' } });
    expect(buy(`10 USDC to ${EVM}`, { recipient: EVM })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_ADDRESS_NOT_BITCOIN' });
    // "Send it there" with one earlier address, and with two.
    expect(buy('10 USDC, same address', { recipient: BTC }, { addressText: `mine is ${BTC}\n10 USDC, same address` })).toMatchObject({ kind: 'READY', input: { recipient: BTC } });
    expect(buy('10 USDC, same address', { recipient: BTC }, { addressText: `mine is ${BTC}, hers ${BTC_2}\n10 USDC, same address` })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_ADDRESS_AMBIGUOUS' });
    expect(buy(`10 USDC to bitcoin:${BTC}.`, { recipient: BTC })).toMatchObject({ kind: 'READY' });
    // Their own wallet is never assumed: the question offers what they have.
    expect(buy('10 USDC to my wallet', { recipientRef: 'SELF' }, { savedBitcoin: [{ label: 'UniSat', address: BTC }] })).toMatchObject({ kind: 'ASK', open: { field: 'recipient' }, options: [savedOption({ label: 'UniSat', address: BTC })] });
  });
  it('resolves a marked or named contact itself', () => {
    const recipients = [ANA, CAIO, COFRE], buy = (said: string, value: Record<string, unknown>, extra: Partial<GuidedEnvironment> = {}) =>
      turn(said, { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '10', amountUnit: 'ASSET', ...value }, { recipients, marked: [CAIO, COFRE], ...extra }).turn;
    expect(buy('10 USDC pro Cofre', { recipientRef: '#2' })).toMatchObject({ kind: 'READY', input: { recipient: BTC_2 } });
    expect(buy('10 USDC pra Ana', { recipientRef: 'NAMED' })).toMatchObject({ kind: 'READY', input: { recipient: BTC } });
    expect(buy('10 USDC pro cofre', { recipientName: 'Cofre' })).toMatchObject({ kind: 'READY', input: { recipient: BTC_2 } });
    // Another network's address, a marker nobody has, one removed since, and two names in one message: asked.
    for (const recipientRef of ['#1', '#9']) expect(buy('10 USDC', { recipientRef }), recipientRef).toMatchObject({ kind: 'ASK', open: { field: 'recipient' } });
    expect(buy('10 USDC pro Cofre', { recipientRef: '#2' }, { recipients: [ANA] })).toMatchObject({ kind: 'ASK', open: { field: 'recipient' } });
    expect(buy('10 USDC, a Ana e o Cofre pediram', { recipientRef: 'NAMED' })).toMatchObject({ kind: 'ASK', open: { field: 'recipient' } });
  });
});

describe('Send Bitcoin and its questions', () => {
  it('fills the card with what was said and leaves the rest to it', () => {
    expect(turn(`repassa 0,001 pra ${BTC}`, { action: 'BITCOIN_SEND', amount: '0.001', amountUnit: 'BTC', recipient: BTC })).toEqual({ flow: 'BITCOIN_SEND', readings: [], turn: bitcoinSendChatTurn(`Send 0.001 BTC to ${BTC}`) });
    expect(turn('shoot fifty thousand sats over to Ana', { action: 'BITCOIN_SEND', amount: '50000', amountUnit: 'SATS', amountSaid: 'fifty thousand sats', recipientRef: 'NAMED' }, { recipients: [ANA, CAIO] }))
      .toMatchObject({ readings: ['“fifty thousand sats” → 50000 sats'], turn: { kind: 'CARD', card: { intent: 'SEND', recipient: BTC, amount: { kind: 'SATS', sats: '50000' } } } });
    expect(turn('50k sats', { action: 'BITCOIN_SEND', amount: '50000', amountUnit: 'SATS', amountSaid: '50k sats' })).toMatchObject({ readings: ['“50k sats” → 50000 sats'], turn: { card: { amount: { sats: '50000' } } } });
    expect(turn('manda um pouco de bitcoin', { action: 'BITCOIN_SEND', amount: '0.01', amountUnit: 'BTC' })).toMatchObject({ readings: [], turn: { kind: 'CARD', card: { intent: 'SEND' }, notes: { EN: [] } } });
    expect(turn('la mitad', { action: 'BITCOIN_SEND', share: { kind: 'FRACTION', value: '1/2' }, amountSaid: 'la mitad' })).toMatchObject({ turn: { card: { amount: { kind: 'PERCENT', percent: 50 } } } });
    // A third is not a whole percentage of the balance: said, never rounded.
    expect(turn('1/3 of my bitcoin', { action: 'BITCOIN_SEND', share: { kind: 'FRACTION', value: '1/3' } })).toMatchObject({ turn: { card: { intent: 'SEND' }, notes: { EN: [expect.stringMatching(/amount was not read/)] } } });
  });
  it('never sends to an address or a contact it cannot identify', () => {
    const send = (said: string, value: Record<string, unknown>, extra: Partial<GuidedEnvironment> = {}) => turn(said, { action: 'BITCOIN_SEND', ...value }, extra).turn;
    const blank = { kind: 'CARD', card: { intent: 'SEND' } };
    expect(send('send it', { recipient: BTC })).toMatchObject(blank);
    expect((send('send it', { recipient: BTC }) as { card: { recipient?: string } }).card.recipient).toBeUndefined();
    // "Ana asked me to send it to someone else": the model says nobody was settled, and no name in the message fills it.
    expect((send('Ana asked me to send 0.01 BTC to someone else', { amount: '0.01', amountUnit: 'BTC' }, { recipients: [ANA] }) as { card: { recipient?: string } }).card.recipient).toBeUndefined();
    expect(send(`to ${BTC} and ${BTC_2}`, { recipient: BTC })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_RECIPIENT_AMBIGUOUS' });
    expect(send(`to ${TESTNET}`, { recipient: TESTNET })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_ADDRESS_NOT_MAINNET' });
    expect(send('pra Ana e pro Cofre', { recipientRef: 'NAMED' }, { recipients: [ANA, COFRE] })).toMatchObject({ ...blank, notes: { EN: [expect.stringMatching(/More than one saved recipient/)] } });
  });
  it('answers the status, the fee and what can be sent with the live cards', () => {
    expect(turn('já caiu?', { action: 'BITCOIN_STATUS', about: 'TRANSFER' })).toMatchObject({ flow: 'BITCOIN_SEND', turn: { kind: 'CARD', card: { intent: 'STATUS' } } });
    expect(turn('¿cuánto cobra la red ahora?', { action: 'BITCOIN_STATUS', about: 'FEE' })).toMatchObject({ turn: { card: { intent: 'FEE' } } });
    expect(turn('how much could leave my wallet today', { action: 'BITCOIN_STATUS', about: 'SPENDABLE' })).toMatchObject({ turn: { card: { intent: 'SPENDABLE' } } });
    expect(turn('and the swap from bitcoin?', { action: 'BITCOIN_STATUS', about: 'CONVERSION' })).toEqual({ flow: 'BITCOIN_CONVERT', readings: [], turn: bitcoinBridgeChatTurn('status of my bitcoin bridge') });
  });
});

describe('Convert Bitcoin', () => {
  const connected = { EVM, SOLANA };
  it('gives the card of the same sentence', () => {
    expect(turn('pega 0,01 BTC e me devolve em USDC lá na Base', { action: 'BITCOIN_CONVERT', asset: 'USDC', network: 'BASE', amount: '0.01', amountUnit: 'BTC' }, { connected }))
      .toEqual({ flow: 'BITCOIN_CONVERT', readings: [], turn: bitcoinBridgeChatTurn('convert 0.01 BTC to USDC on Base', { connected }) });
    expect(turn('0.01 BTC to SOL, 1% slippage', { action: 'BITCOIN_CONVERT', asset: 'SOL', amount: '0.01', amountUnit: 'BTC', slippage: '100' }, { connected })).toMatchObject({ turn: { kind: 'CARD', card: { destination: 'solana', request: { recipient: SOLANA, slippageBps: 100 } } } });
    expect(turn('0.01 BTC to SOL, slippage 9%', { action: 'BITCOIN_CONVERT', asset: 'SOL', amount: '0.01', amountUnit: 'BTC', slippage: '900' }, { connected })).toMatchObject({ turn: { kind: 'REFUSED', code: 'BITCOIN_BRIDGE_SLIPPAGE_OUT_OF_RANGE' } });
  });
  it('asks for the network, the amount and the wallet as always', () => {
    expect(turn('0.01 BTC into dollars', { action: 'BITCOIN_CONVERT', asset: 'USDC', amount: '0.01', amountUnit: 'BTC' }, { connected })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'network', symbol: 'USDC', amount: { kind: 'SATS', sats: '1000000' } } } });
    expect(turn('to SOL', { action: 'BITCOIN_CONVERT', asset: 'SOL', amount: '1', amountUnit: 'BTC' }, { connected })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'amount', destination: 'solana' } } });
    expect(turn('0.01 BTC to SOL', { action: 'BITCOIN_CONVERT', asset: 'SOL', amount: '0.01', amountUnit: 'BTC' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'recipient' } } });
    for (const [asset, network, code] of [['WETH', 'BASE', 'BITCOIN_BRIDGE_ASSET_UNSUPPORTED'], ['SOL', 'BASE', 'BITCOIN_BRIDGE_ROUTE_UNSUPPORTED']] as const)
      expect(turn('0.01 BTC', { action: 'BITCOIN_CONVERT', asset, network, amount: '0.01', amountUnit: 'BTC' }, { connected }), asset).toMatchObject({ turn: { kind: 'REFUSED', code } });
  });
  it('never delivers to their own wallet what they meant for someone else', () => {
    const convert = (said: string, value: Record<string, unknown>, extra: Partial<GuidedEnvironment> = {}) => turn(said, { action: 'BITCOIN_CONVERT', asset: 'USDC', network: 'BASE', amount: '0.01', amountUnit: 'BTC', ...value }, { connected, ...extra }).turn;
    expect(convert('0.01 BTC to USDC on Base for Caio', { recipientRef: 'NAMED' }, { recipients: [ANA, CAIO] })).toMatchObject({ kind: 'CARD', card: { request: { recipient: EVM_2 } } });
    for (const [said, value] of [['0.01 BTC for Bruno', { recipientRef: 'NAMED' }], ['0.01 BTC for Ana', { recipientRef: '#1' }], ['0.01 BTC to someone', { recipient: EVM_2 }]] as const)
      expect(convert(said, value, { recipients: [ANA, CAIO], marked: [ANA] }), said).toMatchObject({ kind: 'ASK', open: { field: 'recipient' } });
    expect(convert(`0.01 BTC to ${EVM} or ${EVM_2}`, { recipient: EVM })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_RECIPIENT_AMBIGUOUS' });
    expect(convert('0.01 BTC to my wallet', { recipientRef: 'SELF' })).toMatchObject({ kind: 'CARD', card: { request: { recipient: EVM } } });
    // A contact the request names is not their own wallet, whichever way the call says it; "my wallet", answered to that question, is.
    for (const value of [{ recipientRef: 'SELF' }, {}]) expect(convert('0.01 BTC to USDC on Base for Caio', value, { recipients: [ANA, CAIO] }), JSON.stringify(value)).toMatchObject({ kind: 'ASK', open: { field: 'recipient' } });
    expect(convert('0.01 BTC to USDC on Base for Caio\nmy own wallet', { recipientRef: 'SELF' }, { recipients: [ANA, CAIO] })).toMatchObject({ kind: 'CARD', card: { request: { recipient: EVM } } });
    expect(convert('0.01 BTC to USDC on Base', {}, { recipients: [ANA, CAIO] })).toMatchObject({ kind: 'CARD', card: { request: { recipient: EVM } } });
  });
});

describe('a typed value that is not what they wrote', () => {
  const recipients = [ANA, CAIO, COFRE], connected = { EVM, SOLANA };
  const open = (said: string, value: Record<string, unknown>) => turn(said, { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', ...value });
  const buy = (said: string, value: Record<string, unknown>, extra: Partial<GuidedEnvironment> = {}) => turn(said, { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', ...value }, extra);
  const sats = (said: string, value: Record<string, unknown>, extra: Partial<GuidedEnvironment> = {}) => { const got = turn(said, { action: 'BITCOIN_SEND', ...value }, extra).turn as { card: { recipient?: string; amount?: unknown } }; return got.card; };
  const convert = (said: string, value: Record<string, unknown>, extra: Partial<GuidedEnvironment> = {}) => turn(said, { action: 'BITCOIN_CONVERT', asset: 'USDC', network: 'BASE', amount: '0.01', amountUnit: 'BTC', ...value }, { connected, ...extra }).turn;
  it('a figure is never a thousand times itself, or the figure of something else', () => {
    // A bare 50 quoted for 50,000, and "50 mil" typed as 50.
    for (const [said, amountSaid] of [['long sol with 50, 3x', '50'], ['long sol with 50 USDC, 3x', '50 USDC'], ['long sol con 50 dólares, 3x', '50 dólares']] as const) expect(open(said, { collateral: '50000', leverage: '3', amountSaid }), said).toMatchObject({ readings: [], turn: { kind: 'ASK', open: { field: 'collateral' } } });
    for (const said of ['long de sol com 50 mil usdc, 3x', 'long sol with 50k usdc, 3x']) expect(open(said, { collateral: '50', leverage: '3' }), said).toMatchObject({ turn: { kind: 'ASK', open: { field: 'collateral' } } });
    expect(open('long de sol com 50 mil usdc, 3x', { collateral: '50000', leverage: '3', amountSaid: '50 mil usdc' })).toMatchObject({ readings: ['“50 mil usdc” → 50000 USDC'], turn: { kind: 'OPEN', input: { collateral: '50000' } } });
    // One number is not two values: "2x" is no collateral, "5 USDC" no leverage, 10:30 neither.
    expect(open('long sol 2x', { collateral: '2', leverage: '2' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'collateral', draft: { leverage: '2' } } } });
    expect(open('long sol with 5 USDC', { collateral: '5', leverage: '5' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'leverage', draft: { collateral: '5' } } } });
    expect(open('long sol with 20 usdc at 10:30', { collateral: '20', leverage: '10' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'leverage' } } });
    expect(open('long sol with 1 SOL of collateral at 3x', { collateral: '1', leverage: '3' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'collateral' } } });
    expect(open('long sol 2x with 2 usdc', { collateral: '2', leverage: '2' })).toMatchObject({ turn: { kind: 'OPEN' } });
    expect(open('long sol, 3 usdc, three times', { collateral: '3', leverage: '3', leverageSaid: 'three times' })).toMatchObject({ readings: ['“three times” → 3x'], turn: { kind: 'OPEN' } });
    expect(open('long sol, 20usdc x5', { collateral: '20', leverage: '5' })).toMatchObject({ turn: { kind: 'OPEN', input: { leverage: '5' } } });
    // "1.000" is one or a thousand: read as their language writes it, and asked otherwise.
    expect(turn('long de sol com 1.000 usdc e 2x', { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '1000', leverage: '2' }, { language: 'PT' })).toMatchObject({ turn: { kind: 'OPEN', input: { collateral: '1000' } } });
    for (const collateral of ['1', '1000']) expect(open('long sol with 1.000 USDC at 2x', { collateral, leverage: '2' }), collateral).toMatchObject({ turn: { kind: 'ASK', open: { field: 'collateral' } } });
    // Words that only name the market or the token say no number.
    expect(open('long sol please', { collateral: '100', leverage: '10', amountSaid: 'long sol', leverageSaid: 'sol' })).toMatchObject({ readings: [], turn: { kind: 'ASK', open: { field: 'collateral' } } });
    expect(buy('buy bitcoin with my USDC on Base', { share: { kind: 'ALL' }, amountSaid: 'USDC' })).toMatchObject({ readings: [], turn: { open: { field: 'amount', draft: { amount: null } } } });
  });
  it('an amount of a token is no share of the balance, no dollars and no other unit of bitcoin', () => {
    for (const amountSaid of ['50 USDC', '50']) expect(buy('buy bitcoin with 50 USDC on Base', { share: { kind: 'PERCENT', value: '50' }, amountSaid }), amountSaid).toMatchObject({ readings: [], turn: { open: { field: 'amount', draft: { amount: null } } } });
    expect(buy('gasta el 25 por ciento de mis USDC en Base', { share: { kind: 'PERCENT', value: '25' }, amountSaid: '25 por ciento' })).toMatchObject({ readings: ['“25 por ciento” → 25%'], turn: { open: { draft: { amount: { relative: { percent: '25' } } } } } });
    expect(buy('$100 of my ETH on Base', { asset: 'ETH', amount: '100', amountUnit: 'ASSET' })).toMatchObject({ turn: { open: { draft: { asset: 'ETH', amount: null } } } });
    expect(buy('compra 100 reais de bitcoin com USDC da Base', { amount: '100', amountUnit: 'USD' })).toMatchObject({ turn: { open: { field: 'amount', draft: { amount: null } } } });
    // A hundred million apart, and dollars that are neither.
    for (const [said, amount, amountUnit] of [['send 5000 satoshis', '5000', 'BTC'], ['send 5000 sats', '5000', 'BTC'], ['send 1 BTC', '1', 'SATS'], ['send 2 bitcoins', '2', 'SATS'], ['send $50 of bitcoin', '50', 'SATS'], ['send 50 USDC', '50', 'BTC'], ['manda 50 mil sats', '50', 'SATS']] as const)
      expect(sats(said, { amount, amountUnit }).amount, said).toBeUndefined();
    expect(sats('send 5000 satoshis', { amount: '5000', amountUnit: 'SATS' }).amount).toEqual({ kind: 'SATS', sats: '5000' });
  });
  it('a slippage is never a hundred times theirs, more or less', () => {
    for (const [said, slippage, slippageSaid] of [['0.01 BTC to USDC on Base, 5 bps max', '500', '5 bps'], ['0.01 BTC to USDC on Base with 1% max', '1', '1%']] as const)
      expect(convert(said, { slippage, slippageSaid }), said).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_SLIPPAGE_OUT_OF_RANGE' });
    for (const [said, slippage, slippageSaid] of [['0.01 BTC to USDC on Base, 50bps', '50', '50bps'], ['0.01 BTC a USDC en Base, 1 por ciento de deslizamiento', '100', '1 por ciento'], ['0,01 BTC em USDC na Base, no máximo 0,5% de perda', '50', '0,5%']] as const)
      expect(convert(said, { slippage, slippageSaid }), said).toMatchObject({ kind: 'CARD', card: { request: { slippageBps: Number(slippage) } } });
  });
  it('pays only a contact they named, at the address FloFi showed', () => {
    const amount = { amount: '0.01', amountUnit: 'BTC' };
    // A name nobody wrote, and a marker for one contact while the request names another.
    expect(sats('send 0.01 BTC to Cofre', { ...amount, recipientRef: 'NAMED', recipientName: 'Ana' }, { recipients }).recipient).toBeUndefined();
    expect(sats('manda 0,01 BTC pro Cofre', { ...amount, recipientRef: '#1' }, { recipients, marked: [ANA, COFRE] }).recipient).toBeUndefined();
    expect(sats('a Ana pediu 0,01 BTC, manda pro Cofre', { ...amount, recipientRef: '#2' }, { recipients, marked: [ANA, COFRE] }).recipient).toBe(BTC_2);
    // The contact's address changed since its marker was given: used only when they name the contact again.
    const moved = [{ ...ANA, address: BTC_2 }];
    expect(sats('manda 0,01 BTC pra lá', { ...amount, recipientRef: '#1' }, { recipients: moved, marked: [ANA] }).recipient).toBeUndefined();
    expect(sats('manda 0,01 BTC pra Ana', { ...amount, recipientRef: '#1' }, { recipients: moved, marked: [ANA] }).recipient).toBe(BTC_2);
    // An address of an earlier message does not stand in for the contact this one names.
    expect(sats('send 0.01 BTC to Ana', { ...amount, recipient: BTC_2 }, { recipients, addressText: `is ${BTC_2} valid?\nsend 0.01 BTC to Ana` }).recipient).toBeUndefined();
  });
  it('someone FloFi cannot identify is asked for until there is an address, whatever is answered first', () => {
    const next = (turned: ReturnType<typeof convert>, answer: string) => { const got = turned as BitcoinBridgeChatTurn; if (got.kind !== 'ASK') throw new Error(got.kind); return bitcoinBridgeChatTurn(answer, { open: got.open, connected }); };
    const noAmount = convert('convert bitcoin to USDC on Base for Dora', { amount: null, amountUnit: null, recipientName: 'Dora' }), noNetwork = convert('0.01 BTC to USDC for Dora', { network: null, recipientName: 'Dora' });
    for (const [got, answer] of [[noAmount, '0.01 BTC'], [noNetwork, 'Base']] as const) {
      const asked = next(got, answer)!;
      expect(asked, answer).toMatchObject({ kind: 'ASK', open: { field: 'recipient' }, text: { EN: 'Which Base address receives the USDC? Write the address.', PT: 'Qual endereço da rede Base recebe o USDC? Informe o endereço.' } });
      // "Done" says their own wallet is connected, which is not who they named; an address answers it.
      expect(next(asked, 'ok')).toBeNull(); expect(next(asked, EVM_2)).toMatchObject({ kind: 'CARD', card: { request: { recipient: EVM_2 } } });
    }
    // Their own wallet answers as before when they named no one.
    expect(next(convert('convert bitcoin to USDC on Base', { amount: null, amountUnit: null }), '0.01 BTC')).toMatchObject({ kind: 'CARD', card: { request: { recipient: EVM } } });
  });
  it('a market, a direction, a token or a network their request contradicts is asked, never taken', () => {
    expect(turn('long ETH', { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'market', draft: { side: 'long' } } } });
    expect(turn('abre um short de sol', { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG' })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'side', draft: { market: 'SOL' } } } });
    for (const value of [{ side: 'SHORT' }, { market: 'BTC' }]) expect(turn('close my sol long', { action: 'PERPS_CLOSE', portion: 'ALL', ...value }), JSON.stringify(value)).toMatchObject({ turn: { kind: 'REFUSED', text: { EN: expect.stringMatching(/^Name the one position to close/) } } });
    expect(turn('lucro do sol', { action: 'PERPS_POSITIONS', topic: 'PNL', market: 'ETH' })).toMatchObject({ turn: { kind: 'INFO', request: { market: null } } });
    expect(turn('troca pra eth', { action: 'PERPS_CHANGE', market: 'BTC' }, { perpsPlan: plan })).toMatchObject({ turn: { kind: 'ASK', open: { kind: 'EDIT', plan } } });
    // What they are leaving is no contradiction.
    expect(turn('inverte, não quero mais long, quero short', { action: 'PERPS_CHANGE', side: 'SHORT' }, { perpsPlan: plan })).toMatchObject({ turn: { kind: 'OPEN', input: { side: 'short' } } });
    expect(turn('troca o SOL por BTC', { action: 'PERPS_CHANGE', market: 'BTC' }, { perpsPlan: plan })).toMatchObject({ turn: { kind: 'OPEN', input: { market: 'BTC' } } });
    expect(turn('inverte, não quero mais long', { action: 'PERPS_CHANGE', side: 'SHORT' }, { perpsPlan: plan })).toMatchObject({ turn: { kind: 'ASK', open: { kind: 'EDIT', plan } } });
    const amount = { amount: '100', amountUnit: 'ASSET' };
    for (const [said, network] of [['100 USDC on Base', 'ARBITRUM'], ['100 USDC on Polygon', 'BASE'], ['100 USDC on Base Sepolia', 'BASE']] as const) expect(buy(said, { ...amount, network }), said).toMatchObject({ turn: { kind: 'ASK', open: { field: 'source', draft: { source: null } } } });
    expect(buy('100 USDC, not the ones on Base, the Arbitrum ones', { ...amount, network: 'ARBITRUM' })).toMatchObject({ turn: { open: { field: 'recipient', draft: { source: 'arbitrum-one' } } } });
    expect(buy('buy bitcoin with 100 USDC', { ...amount, asset: 'ETH', network: null })).toMatchObject({ turn: { kind: 'ASK', open: { field: 'asset', draft: { amount: null } } } });
    // Without an asset the conversion would deliver the network's own coin: it is asked by name.
    expect(convert('0.01 BTC to USDC on Base', { asset: 'ETH' })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_ASSET_REQUIRED', text: { PT: expect.stringMatching(/^Informe o ativo a receber/) } });
    expect(convert('0.01 BTC to USDC on Base', { network: 'ARBITRUM' })).toMatchObject({ kind: 'ASK', open: { field: 'network' } });
    // One they wrote and the call leaves out is not said not to have been named, nor replaced by that coin.
    for (const said of ['0.01 BTC to USDC on Base', '0,01 BTC em usdc na Base']) expect(convert(said, { asset: null }), said).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_ASSET_REQUIRED' });
    expect(convert('0.01 BTC to Base', { asset: null })).toMatchObject({ kind: 'CARD', card: { symbol: 'ETH' }, notes: { EN: [expect.stringMatching(/^You did not name the asset/)] } });
  });
  it('a token that lives on one network is not taken there when their request names another', () => {
    for (const network of ['SOLANA', null]) {
      expect(convert('0.01 BTC to SOL on Base', { asset: 'SOL', network }), String(network)).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BRIDGE_ROUTE_UNSUPPORTED', text: { EN: expect.stringMatching(/^SOL on Base/) } }); expect(convert('0.01 BTC to SOL on Polygon', { asset: 'SOL', network }), String(network)).toMatchObject({ kind: 'REFUSED' });
      expect(convert('0.01 BTC to SOL on Solana', { asset: 'SOL', network }), String(network)).toMatchObject({ kind: 'CARD', card: { destination: 'solana' } }); expect(convert('0.01 BTC to SOL', { asset: 'SOL', network }), String(network)).toMatchObject({ kind: 'CARD', card: { destination: 'solana' } });
      expect(buy('buy bitcoin with 1 SOL on Base', { asset: 'SOL', network, amount: '1', amountUnit: 'ASSET' }), String(network)).toMatchObject({ turn: { kind: 'ASK', open: { field: 'source' }, options: ['Solana'] } }); expect(buy('buy bitcoin with 1 SOL on Polygon', { asset: 'SOL', network, amount: '1', amountUnit: 'ASSET' }).turn.kind, String(network)).not.toBe('READY');
      expect(buy('buy bitcoin with 1 SOL', { asset: 'SOL', network, amount: '1', amountUnit: 'ASSET' }), String(network)).toMatchObject({ turn: { kind: 'ASK', open: { field: 'recipient', draft: { source: 'solana' } } } });
    }
  });
});

describe('what the surface and the transcript keep', () => {
  it('names the flow that answers each call', () => {
    const flows = [['PERPS_OPEN', 'PERPS'], ['PERPS_CLOSE', 'PERPS'], ['PERPS_POSITIONS', 'PERPS'], ['PERPS_CHANGE', 'PERPS'], ['BITCOIN_BUY', 'BITCOIN_BUY'], ['BITCOIN_SEND', 'BITCOIN_SEND'], ['BITCOIN_CONVERT', 'BITCOIN_CONVERT']] as const;
    for (const [action, flow] of flows) { const asked = call({ action, ...action === 'PERPS_CLOSE' ? { portion: 'ALL' } : {} }); expect(guidedFlowOf(asked), action).toBe(flow); expect(guidedTurn(asked, env('x')).flow).toBe(flow); }
    expect(guidedFlowOf({ action: 'BITCOIN_STATUS', about: 'CONVERSION' })).toBe('BITCOIN_CONVERT'); expect(guidedFlowOf({ action: 'BITCOIN_STATUS', about: 'FEE' })).toBe('BITCOIN_SEND');
  });
  it('keeps a line without an amount, an address, a position or a balance', () => {
    const turns = [turn(`10 USDC da Base pra ${BTC}`, { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '10', amountUnit: 'ASSET', recipient: BTC }), turn('0.01 BTC to SOL', { action: 'BITCOIN_CONVERT', asset: 'SOL', amount: '0.01', amountUnit: 'BTC' }, { connected: { SOLANA } }),
      turn('long sol 20 usdc', { action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20' }), turn('0.01 BTC to USDG on Base', { action: 'BITCOIN_CONVERT', asset: 'USDG', network: 'BASE', amount: '0.01', amountUnit: 'BTC' })];
    const lines = turns.map(guidedRecall);
    expect(lines).toEqual([expect.stringMatching(/private/), expect.stringMatching(/private/), 'FloFi asked the user for the leverage of the Jupiter Perps request. Their next message may answer it.', expect.stringMatching(/why it could not go on/)]);
    for (const line of lines) expect(line).not.toMatch(/\d|bc1|0x|USDC|SOL/);
    // A close resolved against the wallet's positions lists them: the line says only that a question was asked.
    expect(guidedRecall({ flow: 'PERPS', turn: { kind: 'ASK', open: { kind: 'CLOSE', candidates: [{ market: 'SOL', sizeUsd: '40' }] } } })).toBe('FloFi asked the user one question about the Jupiter Perps request. Their next message may answer it.');
    expect(guidedRecall({ flow: 'BITCOIN_BUY', turn: { kind: 'ASK', open: { field: 'source' } } })).toMatch(/for the network of the Bitcoin purchase/);
  });
});

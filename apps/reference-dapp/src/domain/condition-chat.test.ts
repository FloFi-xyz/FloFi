// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04, C07): conditions in the real conversation engine, with a scripted model that fails the test when it is asked without need. The portfolio is the closed
// fixture (invented wallets and balances) and the market lists are invented; nothing here reads a network.
import { describe, expect, it } from 'vitest';
import type { AutomationInput } from '../automations/definition';
import { FIXTURE_CBBTC, FIXTURE_EVM, FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { readAutomationHandoff } from './automation-link';
import { OWN_CLOCK_ZONE } from './automation-zone';
import { conditionSentence } from './condition-authoring';
import { groundAutomationDraft } from './copilot-automation';
import { automationText, conditionPendingOf, MAX_CONDITION_QUESTIONS, saysMore } from './condition-chat';
import { expressionOfInput } from './condition-edit';
import { automationCreated, automationDismissed, type ConditionRead, type CopilotReply } from './copilot-conversation';
import { CopilotSession } from './copilot-session.test-harness';

const PAGE = '/app/automations';
const session = (over: Partial<CopilotSession> = {}) => Object.assign(new CopilotSession([], FIXTURE_EVM), { surface: 'WEB', timezone: 'UTC', ...over });
const sentence = (reply: CopilotReply | null | undefined, language: 'EN' | 'PT' = 'EN') => { const input = reply?.automation; if (input?.kind !== 'PRICE_TRIGGER') throw new Error(`no condition: ${reply?.kind} ${reply?.text}`); return conditionSentence(expressionOfInput(input), language, input.timezone); };
const snapshot = fixtureSnapshot();
/** The web chat's reader over the fixture: the owner's snapshot, and no market besides FloFi's own. */
const own = (read: ConditionRead) => ({ markets: read.markets.map(({ network, search }) => ({ network, search, markets: [], more: false, complete: true })), ...read.portfolio ? { portfolio: { ok: true as const, snapshot } } : {} });

describe('an alert is proposed from the person’s words, with no model', () => {
  it.each([
    ['Notify me when ETH falls below $3,000', 'If the ETH price is below $3,000.'], ['Notify me when BTC rises above $100,000', 'If the BTC price is above $100,000.'], ['Notify me if SOL is not above $100', 'If not (the SOL price is above $100).'],
    ['Notify me if ETH falls below $3,000 and BTC below $90,000, or if SOL is below $100', 'If (the ETH price is below $3,000 and the BTC price is below $90,000) or the SOL price is below $100.'],
  ])('%s', (words, expected) => {
    const reply = session().say(words);
    expect(reply).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { kind: 'PRICE_TRIGGER', action: null } }); expect(sentence(reply)).toBe(expected);
  });
  it('in Portuguese too, with its name and answer', () => {
    const reply = session().say('Me avise se o ETH cair abaixo de $3.000 ou o BTC abaixo de $90.000');
    expect(sentence(reply, 'PT')).toBe('Se o preço de ETH está abaixo de $3.000 ou o preço de BTC está abaixo de $90.000.');
    expect(reply!.automation!.name).toBe('Alerta: ETH, BTC'); expect(reply!.text).toMatch(/^Este é um rascunho|Criar automação|automação/);
  });
  it('a question, a plain mention and "do not" are not alerts', () => {
    for (const words of ['How do I get notified when ETH falls below $3,000?', 'ETH fell below $3,000 yesterday', 'Do not notify me when ETH falls below $3,000']) expect(() => session().say(words), words).toThrow(/unexpected model call/);
  });
  it('a source FloFi does not read is said and proposes nothing', () => {
    const reply = session().say('Notify me when gas is below 20 gwei');
    expect(reply).toMatchObject({ kind: 'UNSUPPORTED' }); expect(reply!.text).toContain('FloFi cannot check “gas”.'); expect(reply!.automation).toBeUndefined();
  });
});

describe('what asks to be told later, and what asks something now', () => {
  it.each(['Watch ETH every day at 9am', 'Monitor ETH every day at 9am', 'Watch BTC every Monday at 9am', 'Acompanhe o ETH todo dia às 9h', 'Me avise o preço do ETH todo dia às 9h', 'Notify me of the ETH price every day at 9am'])('%s is a report on a schedule, for the assistant to read', words => expect(() => session().say(words)).toThrow(/unexpected model call/));
  it.each(['Tell me the markets that pay more than 5% on USDC', 'tell me if ETH is above $3,000', 'quero saber se o ETH está acima de $3.000 agora', 'I want to know if ETH is below $3,000', 'Tell me what happens if ETH falls below $3,000', 'Is there an alert for ETH below $3,000', 'Monitor Solana tokens with liquidity above $1 million',
    'Delete my alert for ETH below $3,000', 'tell me if my portfolio is above $1,000', 'quero saber se meu saldo de USDC está abaixo de $50', 'I want to know if my health factor is below 1.5'])('%s is not an alert', words => expect(() => session({ conditionReader: own }).say(words)).toThrow(/unexpected model call/));
  it.each([['Tell me when ETH falls below $3,000', 'If the ETH price is below $3,000.'], ['tell me if ETH falls below $3,000', 'If the ETH price is below $3,000.'], ['me diga se o ETH estiver abaixo de $3.000', 'If the ETH price is below $3,000.'], ['quero saber quando o ETH cair abaixo de $3.000', 'If the ETH price is below $3,000.'],
    ['Can you tell me if ETH falls below $3,000?', 'If the ETH price is below $3,000.']])('%s is', (words, expected) => expect(sentence(session().say(words))).toBe(expected));
});

describe('FloFi’s question and its answer', () => {
  it('completes the same request, and only the next message may', () => {
    const s = session(), asked = s.say('Notify me if ETH falls below 3000 and BTC below 90000');
    expect(asked).toMatchObject({ kind: 'ANSWER', options: ['In US dollars'] });
    expect(sentence(s.say('In US dollars'))).toBe('If the ETH price is below $3,000 and the BTC price is below $90,000.');
    const other = session(); other.say('Notify me if ETH falls below 3000');
    expect(() => other.say('what can you do with lending?')).toThrow(/unexpected model call/);
    expect(other.state.conditionAsk ?? null).not.toBeNull(); // the turn did not finish: nothing was lost
    other.say('what can you do with lending?', { version: '2', language: 'EN', kind: 'QUESTION', topic: 'CAPABILITIES', target: null, answer: null });
    expect(other.state.conditionAsk ?? null).toBeNull();
  });
  it('a part that cannot be checked is left out only when the person says so', () => {
    const s = session(), asked = s.say('Notify me if ETH rises above $4,000 and volume rises');
    expect(asked!.text).toBe('FloFi understood: the ETH price is above $4,000.\nFloFi cannot check “volume”.');
    expect(asked!.options).toEqual(['Go on without that']);
    expect(sentence(s.say('Go on without that'))).toBe('If the ETH price is above $4,000.');
  });
  it(`asks at most ${MAX_CONDITION_QUESTIONS} times, then opens the form with what was understood`, () => {
    const s = session(), asked = s.say('Notify me if ETH falls 5% and BTC crosses $90,000');
    expect(asked!.text).toMatch(/FloFi still needs:\n• the US dollar price .*\n• whether .* above or below/); expect(s.state.conditionAsk!.asked).toBe(1);
    s.state = { ...s.state, conditionAsk: { ...s.state.conditionAsk!, asked: MAX_CONDITION_QUESTIONS } };
    const reply = s.say('$3,000');
    expect(reply!.automation).toBeUndefined(); expect(s.state.conditionAsk ?? null).toBeNull(); expect(reply!.text).toContain('Something is still missing.');
    expect(readAutomationHandoff(reply!.link!.path.slice(PAGE.length))).toMatchObject({ complete: false, root: { op: 'AND', nodes: [{ metric: 'PRICE_CHANGE', value: '-5', reference: '3000' }, { metric: 'PRICE', value: '', subject: { asset: 'BTC' } }] } });
  });
});

describe('a change to the proposal on screen', () => {
  const first = 'Notify me if ETH falls below $3,000 and BTC below $90,000';
  it('is shown whole, message after message', () => {
    const s = session(); s.say(first);
    expect(sentence(s.say('make ETH 2,800'))).toBe('If the ETH price is below $2,800 and the BTC price is below $90,000.');
    expect(sentence(s.say('and SOL below $100'))).toBe('If the ETH price is below $2,800 and the BTC price is below $90,000 and the SOL price is below $100.');
    expect(sentence(s.say('troca o e por ou'))).toBe('If the ETH price is below $2,800 or the BTC price is below $90,000 or the SOL price is below $100.');
    const last = s.say('tira a condição do SOL')!;
    expect(sentence(last)).toBe('If the ETH price is below $2,800 or the BTC price is below $90,000.');
    expect(last.text).toMatch(/condi[tç]/i);
  });
  it('asks which one when it is not clear, and the answer changes that one', () => {
    const s = session(); s.say(first);
    const asked = s.say('make it 2,800'); expect(asked!.options).toEqual(['1', '2']); expect(asked!.automation).toBeUndefined();
    expect(sentence(s.say('1'))).toBe('If the ETH price is below $2,800 and the BTC price is below $90,000.');
  });
  it('comes back after a reload: the state is plain data', () => {
    const s = session(); s.say(first);
    const later = session(); later.state = JSON.parse(JSON.stringify(s.state)) as typeof s.state;
    expect(sentence(later.say('make BTC 85k'))).toBe('If the ETH price is below $3,000 and the BTC price is below $85,000.');
  });
  it('is called by what it watches after the change', () => {
    const s = session(); expect(s.say('Notify me if ETH falls below $3,000 and BTC below $90,000')!.automation!.name).toBe('Alert: ETH, BTC'); expect(s.say('remove ETH')!.automation!.name).toBe('Alert: BTC'); expect(s.say('add SOL below $100')!.text).toBeTruthy();
    const pt = session(); pt.say('Me avise se o ETH cair abaixo de $3.000 ou o BTC abaixo de $90.000'); expect(pt.say('make BTC 85k')!.automation!.name).toBe('Alerta: ETH, BTC');
  });
  it('a workflow step prepared after it, saved or not, is what "make it 200" is about', () => {
    for (const saved of [false, true]) { const s = session(); s.say('Notify me when ETH falls below $3,000'); if (saved) s.state = automationCreated(s.state); expect(s.say('swap 100 USDC for ETH on Base')).toBeNull(); expect(s.pending).not.toBeNull(); expect(s.state.automation ?? null).toBeNull(); expect(() => s.say('make it 200')).toThrow(/unexpected model call/); }
  });
  it('a dismissed proposal is no longer changed, and a saved one says where it is edited', () => {
    const s = session(); s.say(first); s.state = automationDismissed(s.state);
    expect(() => s.say('make ETH 2,800')).toThrow(/unexpected model call/);
    const saved = session(); saved.say(first); saved.state = automationCreated(saved.state);
    const reply = saved.say('make ETH 2,800');
    expect(reply).toMatchObject({ kind: 'ANSWER', link: { path: PAGE } }); expect(reply!.automation).toBeUndefined(); expect(reply!.text).toContain('already saved');
  });
  it('a bare number after something else was answered is not its new value, before or after it is created', () => {
    const answer = { version: '2', language: 'EN', kind: 'QUESTION', topic: 'AUTOMATIONS', target: null, answer: null };
    const s = session(); s.say('Notify me if ETH falls below $3,000'); expect(sentence(s.say('2,900'))).toBe('If the ETH price is below $2,900.');
    s.say('how often do you look at the price?', answer); expect(() => s.say('2')).toThrow(/unexpected model call/); expect(sentence(s.say('make it 2,800'))).toBe('If the ETH price is below $2,800.');
    const saved = session(); saved.say('Notify me if ETH falls below $3,000'); saved.state = automationCreated(saved.state); for (const text of ['2', '100', '2024']) expect(() => saved.say(text), text).toThrow(/unexpected model call/);
  });
  it('a new alert is a new one', () => { const s = session(); s.say(first); expect(sentence(s.say('Notify me when SOL falls below $100'))).toBe('If the SOL price is below $100.'); });
});

describe('what names something is looked up by the surface', () => {
  it('a market of FloFi’s own list needs no reader; a surface that reads asks for the list first', () => {
    expect(sentence(session().say('Notify me if the APY of Aave USDC on Base falls below 4%'))).toBe('If the APY of Aave V3 USDC on Base is below 4%.');
    const s = session({ conditionReader: own }), reply = s.say('Notify me if the APY of Morpho USDC on Base falls below 4%');
    expect(s.conditionRequests).toEqual([{ markets: [{ network: 'base', search: '' }], portfolio: false }]);
    expect(reply!.text).toContain('another market, because FloFi finds no USDC market of Morpho on Base'); expect(reply!.automation).toBeUndefined();
  });
  it('a holding is resolved in the browser, from the snapshot of the connected wallets', () => {
    const s = session({ conditionReader: own, portfolioReader: () => ({ ok: false, code: 'UNUSED' }) as never }), reply = s.say('Notify me if my USDC on Base falls below $50');
    expect(s.conditionRequests).toEqual([{ markets: [], portfolio: true }]);
    expect(reply).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { expression: { root: { metric: 'BALANCE_USD', value: '50', subject: { network: 'base', address: FIXTURE_USDC, symbol: 'USDC', decimals: 6 } } } } });
    expect(reply!.automation!.name).not.toMatch(/50|0x/);
  });
  it('"monitor my position and tell me if my health factor ..." is about the health factor: the position is where, not a second comparison', () => {
    for (const words of ['Monitor my Aave position and tell me if my health factor drops below 1.5', 'Monitor my Aave position and tell me if my health factor drops below 1.5.', 'Monitor my Aave position. Tell me if my health factor drops below 1.5',
      'Monitor my Aave position on Base, and notify me when my health factor is below 1.5', 'Monitore minha posição na Aave e me avise se meu fator de saúde cair abaixo de 1,5', 'Monitore minha posição na Aave e me avise se o fator de saúde cair abaixo de 1,5']) {
      const reply = session({ conditionReader: own, portfolioReader: () => ({ ok: false, code: 'UNUSED' }) as never }).say(words)!;
      expect(reply, words).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { action: null, expression: { root: { op: 'IS', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.5', subject: { protocol: 'Aave V3', network: 'base' } } } } });
      expect(reply.text, words).not.toMatch(/US dollars|dólares/);
    }
  });
  it('an amount names what it counts', () => {
    const s = session({ conditionReader: own, portfolioReader: () => ({ ok: false, code: 'UNUSED' }) as never });
    for (const [words, comparison] of [['Notify me when I have more than 100 USDC on Base', 'GT'], ['Me avise quando eu tiver menos de 100 USDC na Base', 'LT']] as const) expect(s.say(words)!.automation, words).toMatchObject({ expression: { root: { metric: 'BALANCE', comparison, value: '100', subject: { address: FIXTURE_USDC } } } });
  });
  it('what was not read is said, and a token is never taken by its symbol alone', () => {
    const FAKE = `0x${'e'.repeat(40)}`, held = (address: string, over = {}) => fixtureRow({ symbol: 'USDC', address, units: '100000000', usd: '1', group: 'USDC', ...over }), fake = (over = {}) => held(FAKE, { catalog: false, discovery: 'INDEXER', ...over });
    const network = (name: string, status: 'COMPLETE' | 'UNAVAILABLE' = 'COMPLETE') => ({ wallet: 0, network: name, status, discovery: status, observedAt: status === 'COMPLETE' ? '2026-12-20T12:00:00.000Z' : null, code: status === 'COMPLETE' ? null : 'PORTFOLIO_RPC_UNAVAILABLE' });
    const over = (rows: readonly unknown[], networks?: readonly unknown[]) => { const wallet = fixtureSnapshot({ rows, ...networks ? { networks } : {} } as never); return session({ conditionReader: (read: ConditionRead) => ({ markets: [], ...read.portfolio ? { portfolio: { ok: true as const, snapshot: wallet } } : {} }), portfolioReader: () => ({ ok: false, code: 'UNUSED' }) as never }); };
    const words = 'Notify me if my USDC falls below $50';
    // The official token wins over one that uses its name; alone, the other one is shown by its address and asked about.
    expect(over([held(FIXTURE_USDC), fake()]).say(words)!.automation).toMatchObject({ expression: { root: { subject: { address: FIXTURE_USDC } } } });
    const only = over([fake()]), asked = only.say(words)!; expect(asked.automation).toBeUndefined(); expect(asked.text).toContain('USDC (0xeeee…eeee) · Base'); expect(only.say('1')!.automation).toMatchObject({ expression: { root: { subject: { address: FAKE } } } });
    // Arbitrum was not read: Base is offered, never taken as the only one.
    const partly = over([held(FIXTURE_USDC)], [network('base'), network('arbitrum-one', 'UNAVAILABLE')]), part = partly.say(words)!;
    expect(part.automation).toBeUndefined(); expect(part.text).toContain('because FloFi could not read your balances on Arbitrum One now'); expect(part.options).toEqual(['Base']); expect(partly.say('Base')!.automation).toMatchObject({ expression: { root: { subject: { network: 'base', address: FIXTURE_USDC } } } });
    const unknown = over([held(FIXTURE_USDC), held('0xaf88d065e77c8cc2239327c5edb3a432268e5831', { network: 'arbitrum-one', units: null })], [network('base'), network('arbitrum-one')]).say(words)!; expect(unknown.options).toEqual(['Base', 'Arbitrum One']);
  });
  it('a position is not taken as the only one while part of them was not read', () => {
    const { protocols } = fixtureInput(), wallet = fixtureSnapshot({ protocols: [...protocols, { wallet: 0, network: 'ethereum', protocol: 'Aave V3', status: 'UNAVAILABLE', observedAt: null, lending: true, gap: 'MISSING' }] } as never);
    const s = session({ conditionReader: (read: ConditionRead) => ({ markets: [], ...read.portfolio ? { portfolio: { ok: true as const, snapshot: wallet } } : {} }), portfolioReader: () => ({ ok: false, code: 'UNUSED' }) as never });
    const asked = s.say('Notify me if my health factor falls below 1.5')!; expect(asked.automation).toBeUndefined(); expect(asked.text).toContain('because FloFi could not read all of your positions now');
    expect(s.say('1')!.automation).toMatchObject({ expression: { root: { metric: 'HEALTH_FACTOR', subject: { network: 'base' } } } });
  });
  it('the position chosen is that position, whatever a later read lists: another one is never taken for its number', () => {
    const { protocols, risk } = fixtureInput(), at = (networks: readonly string[]) => fixtureSnapshot({ rows: networks.map(network => fixtureRow({ network, kind: 'SUPPLIED', symbol: 'USDC', address: FIXTURE_USDC, units: '1000000000', usd: '1', group: 'USDC', protocol: 'Aave V3', positionId: `${network}:Aave V3`, discovery: 'POSITION' })),
      protocols: networks.map(network => ({ ...protocols[0]!, network })), risk: networks.map(network => ({ ...risk[0]!, network, positionId: `${network}:Aave V3` })) } as never);
    let read = at(['ethereum', 'base', 'arbitrum-one']); const s = session({ conditionReader: (asked: ConditionRead) => ({ markets: [], ...asked.portfolio ? { portfolio: { ok: true as const, snapshot: read } } : {} }), portfolioReader: () => ({ ok: false, code: 'UNUSED' }) as never });
    const asked = s.say('Notify me if my health factor falls below 1.5')!; expect(asked.options).toEqual(['1', '2', '3']); expect(asked.text).toMatch(/2\. Aave V3 · Base/);
    // Ethereum is not in the next read: the second row is Arbitrum now, and Base is what was chosen.
    read = at(['base', 'arbitrum-one']); expect(s.say('2')!.automation).toMatchObject({ expression: { root: { subject: { network: 'base' } } } });
    const gone = session({ conditionReader: (wanted: ConditionRead) => ({ markets: [], ...wanted.portfolio ? { portfolio: { ok: true as const, snapshot: read } } : {} }), portfolioReader: () => ({ ok: false, code: 'UNUSED' }) as never }); read = at(['ethereum', 'base']); gone.say('Notify me if my health factor falls below 1.5'); read = at(['base', 'arbitrum-one']); expect(gone.say('1')!.automation).toBeUndefined();
  });
  it('one that is not there is said; a surface without wallets opens the form', () => {
    const s = session({ conditionReader: own, portfolioReader: () => ({ ok: false, code: 'UNUSED' }) as never });
    expect(s.say('Notify me if my DOGE on Base falls below $50')!.automation).toBeUndefined();
    const chat = session({ surface: 'TELEGRAM' }), reply = chat.say('Notify me if my USDC on Base falls below $50 and ETH is below $3,000')!;
    expect(reply.automation).toBeUndefined(); expect(reply.text).toContain('Choose what is yours in the form');
    expect(readAutomationHandoff(reply.link!.path.slice(PAGE.length))).toMatchObject({ complete: false, root: { op: 'AND', nodes: [{ metric: 'BALANCE_USD', subject: null, value: '50' }, { metric: 'PRICE', value: '3000', subject: { asset: 'ETH' } }] } });
  });
});

describe('nothing the person holds reaches a model', () => {
  /** Every balance, price, address and position of the fixture, as it is written in the snapshot. */
  const secrets = [FIXTURE_USDC, FIXTURE_CBBTC, 'eip155:8453:Aave V3', '7162', '5662', '100000000', '1500000000', '5000000'];
  it('after an alert on a holding, a question about it and a question that lists positions', () => {
    const s = session({ conditionReader: own, portfolioReader: () => ({ ok: false, code: 'UNUSED' }) as never });
    s.say('Notify me if my USDC on Base falls below $50'); s.say('make it 40'); s.say('Notify me if my health factor falls below 1.5'); s.say('Notify me if my DOGE on Base falls below $50');
    let sent = '';
    s.say('and what would you do about it?', request => { sent = JSON.stringify(request); return { ok: true, intent: { version: '2', language: 'EN', kind: 'QUESTION', topic: 'OTHER', target: null, answer: 'ok' } } as never; });
    expect(sent.length).toBeGreaterThan(100);
    for (const secret of secrets) expect(sent, secret).not.toContain(secret);
    // The transcript says what FloFi did; the questions it asked are not repeated.
    expect(sent).not.toMatch(/FloFi understood|because FloFi finds/);
  });
  it('a question that may name a position is kept as what FloFi did', () => {
    const s = session({ conditionReader: own, portfolioReader: () => ({ ok: false, code: 'UNUSED' }) as never });
    for (const words of ['Notify me if my DOGE on Base falls below $50', 'Notify me when gas is below 20 gwei', 'Notify me if ETH falls below 3000']) expect(s.say(words)!.recall, words).toMatch(/^Flofi /);
  });
});

describe('a condition with a trade', () => {
  const draft = { kind: 'PRICE_TRIGGER', asset: 'ETH', side: 'BUY', network: 'BASE', amount: '10', spendAsset: 'USDC', time: null, condition: 'PRICE_BELOW', threshold: '3000', percent: null, frequency: null, weekday: null, timezone: null };
  const intent = (over = {}) => ({ version: '2', language: 'EN', kind: 'AUTOMATION', draft: { ...draft, ...over } });
  it('keeps every part of the condition, whatever the model says of it', () => {
    const reply = session().say('If ETH falls below $3,000 and BTC is not above $90,000, buy 10 USDC of ETH on Base', intent());
    expect(sentence(reply)).toBe('If the ETH price is below $3,000 and not (the BTC price is above $90,000).');
    expect(reply!.automation).toMatchObject({ action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10' }, limits: { maxAmountPerExecution: '10' } });
  });
  it('its question keeps the trade the model read, and no model is asked again', () => {
    const s = session(), asked = s.say('If ETH falls below $3,000 and BTC below $90,000 or SOL below $100, buy 10 USDC of ETH on Base', intent());
    expect(asked!.options).toEqual(['1', '2']); expect(asked!.automation).toBeUndefined();
    const reply = s.say('1');
    expect(sentence(reply)).toBe('If (the ETH price is below $3,000 and the BTC price is below $90,000) or the SOL price is below $100.');
    expect(reply!.automation).toMatchObject({ action: { side: 'BUY', amount: '10', network: 'base' } });
  });
  describe('the answer about the trade is about the trade', () => {
    const open = (over = {}) => intent({ amount: null, spendAsset: null, ...over }), none = { condition: null, threshold: null };
    it.each(['10 USDC', 'use 10 USDC', 'spend 10 USDC', '10 USDC please', "let's do 10 USDC", '10 USDC on Base'])('%s', answer => {
      const s = session(); expect(s.say('Buy ETH on Base if ETH falls below $3,000', open())).toMatchObject({ kind: 'CLARIFICATION' });
      expect(s.say(answer, intent())!.automation).toMatchObject({ condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 }, action: { side: 'BUY', amount: '10', network: 'base', slippageBps: 100 } });
    });
    it.each(['10 USDC', 'usa 10 USDC', 'pode ser 10 USDC', 'gasta 10 USDC', '10 USDC por favor'])('%s, em português', answer => {
      const s = session(); s.say('Compre ETH na Base se o ETH cair abaixo de $3.000', { ...open(), language: 'PT' });
      expect(s.say(answer, { ...intent(), language: 'PT' })!.automation).toMatchObject({ condition: { type: 'PRICE_BELOW', threshold: '3000' }, action: { amount: '10' } });
    });
    it('the network of one, and the amount of a longer condition', () => {
      const s = session(); s.say('Buy 10 USDC of ETH if ETH falls below $3,000', intent({ network: null })); expect(s.say('Base', intent())!.automation).toMatchObject({ condition: { threshold: '3000' }, action: { network: 'base' } });
      const long = session(); long.say('Buy ETH on Base if ETH falls below $3,000 and BTC falls below $90,000 on weekdays', open(none));
      expect(sentence(long.say('10 USDC', intent(none)))).toBe('If the ETH price is below $3,000 and the BTC price is below $90,000 and (the day is Mon to Fri (UTC)).');
    });
    it('what an answer adds to the condition joins it, and what nothing takes is said', () => {
      const answered = (text: string) => { const s = session(); s.say('Buy ETH on Base if ETH falls below $3,000', open()); return s.say(text, intent(none))!; };
      expect(sentence(answered('10 USDC, only on weekdays'))).toBe('If the ETH price is below $3,000 and (the day is Mon to Fri (UTC)).');
      expect(sentence(answered('10 USDC and only if BTC is above $90,000'))).toBe('If the ETH price is below $3,000 and the BTC price is above $90,000.');
      for (const [text, said] of [['10 USDC every week', 'every week'], ['10 USDC and send it to my other wallet', 'send'], ['10 USDC of ETH and 10 USDC of BTC', 'BTC']] as const) { const reply = answered(text); expect(reply.automation, text).toBeUndefined(); expect(reply.text, text).toContain(`“${said}”`); }
    });
  });
  describe('every word of the trade is used, or said', () => {
    const CTX = { language: 'EN' as const, timezone: 'UTC', now: Date.now(), reads: { markets: false, portfolio: false, tokens: false }, owners: [], market: null };
    const ground = (text: string, over = {}) => groundAutomationDraft({ ...draft, ...over } as never, text, 'UTC', Date.now(), 'EN', text, { ctx: CTX, messages: [text], shown: null });
    const ONE = 'Buy 10 USDC of ETH on Base if ETH falls below $3,000', TWO = 'If ETH falls below $3,000 and BTC falls below $90,000 buy 10 USDC of ETH on Base', none = { condition: null, threshold: null };
    it.each(['and send it to 0x1111111111111111111111111111111111111111', 'and supply it on Aave', 'and sell 1 ETH at $4,000', 'and swap 5 USDC to SOL', 'and buy 10 USDC of BTC', 'e venda a $4.000', ', otherwise sell'])('a second step is another automation: … %s', more => {
      const got = ground(`${ONE} ${more}`); expect(got.kind).toBe('CLARIFICATION'); if (got.kind === 'CLARIFICATION') expect(got.message).toBe('An automation prepares one trade. Which one should it be? Write the whole request with only that one.');
    });
    it.each([['every week', 'every week'], ['twice', 'twice'], ['up to 5 times', '5 times'], ['and Arbitrum', 'Arbitrum'], ['and 10 USDC of BTC', 'BTC'], ['with my Solana wallet', 'Solana'], ['on Uniswap', 'Uniswap'], ['for 3 days', 'for 3 days']])('… %s is said', (more, said) => {
      const got = ground(`${TWO} ${more}`, none); expect(got.kind).toBe('CLARIFICATION'); if (got.kind === 'CLARIFICATION') expect(got.message).toMatch(new RegExp(`“[^”]*${said}”`));
    });
    it.each([[`${ONE} with 0.5% slippage`, {}, 50], [`${TWO}, max slippage 0.1%`, none, 10], [`${TWO} with 5% slippage`, none, 500], [ONE, {}, 100]])('%s: the limit is the person’s', (text, over, slippageBps) => expect(ground(text, over)).toMatchObject({ kind: 'PROPOSAL', input: { action: { slippageBps, amount: '10' } } }));
    it('a limit over time is said not to be in the proposal, which is as it was without it', () => {
      const plain = ground(ONE), capped = ground(`${ONE}, max 200 USDC a week`); if (plain.kind !== 'PROPOSAL' || capped.kind !== 'PROPOSAL') throw new Error('proposal');
      expect(capped.input).toEqual(plain.input); expect(plain.notes).toBeUndefined(); expect(capped.notes).toEqual(['Not included: “max 200 USDC a week”. Set limits on the Automations page.']);
    });
  });
  it('an alert told in two messages is about the asset already named', () => {
    const alert = { ...draft, side: null, network: null, amount: null, spendAsset: null };
    const reply = groundAutomationDraft(alert as never, 'Notify me about ETH\nwhen it falls below $3,000 and BTC is above $90,000', 'UTC', Date.now(), 'EN', 'when it falls below $3,000 and BTC is above $90,000',
      { ctx: { language: 'EN', timezone: 'UTC', now: Date.now(), reads: { markets: false, portfolio: false, tokens: false }, owners: [], market: null }, messages: ['Notify me about ETH', 'when it falls below $3,000 and BTC is above $90,000'], shown: null });
    expect(reply).toMatchObject({ kind: 'PROPOSAL', input: { action: null } });
    if (reply.kind === 'PROPOSAL' && reply.input.kind === 'PRICE_TRIGGER') expect(conditionSentence(expressionOfInput(reply.input), 'EN', 'UTC')).toBe('If the ETH price is below $3,000 and the BTC price is above $90,000.');
  });
  it('is never offered as automatic within limits: the input has no such mode', () => {
    const reply = session().say('If ETH falls below $3,000 and BTC is below $90,000, buy 10 USDC of ETH on Base', intent());
    expect(JSON.stringify(reply!.automation)).not.toMatch(/DELEGATED|executionMode/);
  });
});

describe('what a chat without a card says', () => {
  const proposal = (words: string, timezone = 'UTC'): AutomationInput => session({ timezone }).say(words)!.automation!;
  it('the whole condition, how often it is checked and what happens', () => {
    expect(automationText(proposal('Notify me if ETH falls below $3,000 or BTC is not above $90,000'), 'EN')).toBe('If the ETH price is below $3,000 or not (the BTC price is above $90,000).\nChecked every 15 minutes.\nWhen it becomes true, FloFi notifies you.');
    expect(automationText(proposal('Me avise se o ETH cair abaixo de $3.000 só em dias úteis das 9 às 18', OWN_CLOCK_ZONE), 'PT')).toBe('Se o preço de ETH está abaixo de $3.000 e (o horário está entre 09:00 e 18:00, seg a sex (seu fuso)).\n'
      + 'Verificado a cada 15 minutos.\nQuando for verdade, o FloFi avisa você.');
    // With no hour in it, the time zone is not spoken of; one the person asked for is written as it is.
    expect(automationText(proposal('Notify me if ETH falls below $3,000 or BTC is above $90,000', OWN_CLOCK_ZONE), 'EN')).not.toMatch(/time zone|UTC/);
    expect(automationText(proposal('Me avise se o ETH cair abaixo de $3.000 só em dias úteis das 9 às 18'), 'PT')).toContain('seg a sex (UTC)).');
  });
  it('a question kept by a channel is read back whole or not at all', () => {
    const s = session(); s.say('Notify me if ETH falls below 3000');
    const kept = JSON.parse(JSON.stringify(s.state.conditionAsk)) as Record<string, unknown>;
    expect(conditionPendingOf(kept)).toEqual(s.state.conditionAsk);
    for (const broken of [null, 'x', { ...kept, request: 7 }, { ...kept, asked: 'many' }, { ...kept, needs: [{}] }, { ...kept, choices: 'all' }, { ...kept, drop: [[-1, 2]] }, { ...kept, trade: { kind: 'SCHEDULED_DCA' } }]) expect(conditionPendingOf(broken)).toBeNull();
  });
  it('knows when a message holds more than one price condition', () => {
    for (const words of ['Notify me when WOJAK does not rise above $1', 'Notify me when WOJAK rises above $1 and volume rises', 'Notify me if WOJAK is above $1 for 2 hours', 'Notify me if WOJAK is above $1 or below $0.5']) expect(saysMore(words), words).toBe(true);
    for (const words of ["Notify me when it isn't above $2", 'Notify me when it fails to rise above $2', 'Notify me when its market cap rises above $2 million', 'Me avise quando ele deixar de estar acima de $2', 'Buy 10 USDC of it when it drops below $2 and not on weekends', 'Buy 10 USDC of it when it drops below $2 and send it to my other wallet', 'Notify me when it rises above $2 today'])
      expect(saysMore(words, { token: { address: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', symbol: 'WIF', name: 'dogwifhat', decimals: 6 } }), words).toBe(true);
    // The side read has to be the side said.
    expect(saysMore('Notify me when $2 is above WOJAK', { below: false })).toBe(true); expect(saysMore('Notify me when $2 is above WOJAK', { below: true })).toBe(false);
    for (const words of ['Notify me when WOJAK rises above $1', 'Notify me when WOJAK drops 10% from now', 'Buy 10 USDC of WOJAK every Monday at 9am']) expect(saysMore(words), words).toBe(false);
  });
});

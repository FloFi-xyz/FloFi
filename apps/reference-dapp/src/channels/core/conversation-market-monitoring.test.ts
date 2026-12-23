// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P04): in Telegram, "yes" to the one token FloFi listed names that token for the alert or the recurring purchase asked
 * for. It is never an authorization: nothing is created, and the same word with no such question open gets the zero-authority notice.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../../domain/asset-catalogs';
import type { CopilotAgentRequest, CopilotAgentResult } from '../../domain/copilot-agent';
import { marketAskKey, type CopilotMarketFacts, type MarketDiscoveryView } from '../../domain/market-intelligence-chat';
import { baseCatalog } from '../../server/base-mainnet.test-harness';
import { readAutomationHandoff } from '../../domain/automation-link';
import { decideTurn, freshState, parseState, type TurnDecision } from './conversation.ts';

const BASE = 'eip155:8453', CBBTC = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf';
/** What a search answers on one network: the one cbBTC contract on Base, nothing elsewhere. */
const found = (listed: boolean) => ({ mode: 'search', outcome: listed ? 'OK' : 'EMPTY', coverage: {}, counts: {}, retrievedAt: '2026-12-22T00:00:00.000Z', rows: listed ? [{
  token: { chain: BASE, address: CBBTC, symbol: 'cbBTC', name: 'Coinbase Wrapped BTC', decimals: 8 }, pool: { address: '0x' + '12'.repeat(20), name: 'cbBTC / USDC', dex: 'uniswap-v3' },
  liquidityUsd: 1, volume24hUsd: 1, priceChange24h: 0, fdvUsd: null, marketCapUsd: null, ageHours: 1 }] : [] }) as unknown as MarketDiscoveryView;
function telegram() {
  let state = freshState('EN');
  return { get state() { return state; }, say: async (text: string): Promise<TurnDecision> => {
    const decided = await decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, interpret: async () => { throw new Error('unexpected model call'); }, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy', surface: 'TELEGRAM',
      market: async (read, facts): Promise<CopilotMarketFacts> => read.kind !== 'DISCOVER' ? facts ?? {} : { ...facts, discoveries: (read.ask.chains ?? [read.ask.chain!]).map(chain => {
        const ask = Object.fromEntries(Object.entries(read.ask).filter(([name]) => name !== 'chains')) as Omit<typeof read.ask, 'chains'>;
        return { key: marketAskKey({ ...ask, chain }), view: found(chain === BASE) };
      }) } });
    state = parseState(JSON.stringify(decided.state), 'EN');
    return decided;
  } };
}
describe('a token confirmed in Telegram', () => {
  it.each(['yes', 'sim'])('"%s" picks the one token FloFi listed; without that question it is refused as an authorization', async word => {
    const chat = telegram();
    expect(await chat.say(word)).toMatchObject({ outcome: 'AUTHORIZATION_REFUSED' });
    const asked = await chat.say('Notify me when cbBTC rises above $200000');
    expect(asked.replies.map(reply => reply.text).join('\n')).toContain('Is this the one? Answer "yes"');
    const picked = await chat.say(word), said = picked.replies.map(reply => reply.text).join('\n');
    expect(picked.outcome).not.toBe('AUTHORIZATION_REFUSED'); expect(picked.command).toBeNull();
    expect(said).toMatch(/To create this automation, open Automations|Para criar esta automação, abra Automações/);
    // The question is answered: the same word again authorizes nothing.
    expect(await chat.say(word)).toMatchObject({ outcome: 'AUTHORIZATION_REFUSED', command: null });
  });
  it.each(['swap 1 USDC to WETH on Base Sepolia slippage 50 bps', 'link'])('after "%s" the token question is over: "yes" is refused as an authorization again', async between => {
    const chat = telegram();
    await chat.say('swap 2 USDC to WETH on Base Sepolia slippage 50 bps');
    expect((await chat.say('Notify me when cbBTC rises above $200000')).replies.map(reply => reply.text).join('\n')).toContain('Is this the one?');
    await chat.say(between);
    expect(await chat.say('yes')).toMatchObject({ outcome: 'AUTHORIZATION_REFUSED', command: null });
  });
});

/**
 * Owner report of 2026-12-23, the messages exactly as they were written. FloFi asked "only follow it, or prepare a trade?" about a request for a price notification, searched for a token called "operação", kept
 * the first answer whatever the person said next, and gave up. The model is scripted (what it reads of each message); what is checked is what FloFi does with it.
 */
describe('a daily report on BTC and then a daily purchase, in Telegram', () => {
  beforeEach(() => registerNetworkCatalog(baseCatalog())); afterEach(() => resetNetworkCatalogs());
  const form = (link: string | null) => readAutomationHandoff((link ?? '').slice('/app/automations'.length));
  const REPORT = { kind: 'DAILY_WATCH', side: null }, PURCHASE = { kind: 'SCHEDULED_DCA', side: 'BUY', amount: '1', spendAsset: 'USDC' };
  const read = (patch: object): CopilotAgentResult => ({ ok: true, text: '', lifecycle: null, intent: { version: '2', language: 'PT', kind: 'AUTOMATION', draft: { kind: 'SCHEDULED_DCA', asset: 'BTC', side: null, network: null, amount: null,
    spendAsset: null, time: '09:00', condition: null, threshold: null, percent: null, frequency: 'DAILY', weekday: null, timezone: null, ...patch } } });
  function chat() {
    let state = freshState('PT');
    const searched: string[] = [], asked: string[] = [];
    return { searched, asked, get state() { return state; }, say: async (text: string, ...answers: CopilotAgentResult[]) => {
      const agent = async (request: CopilotAgentRequest): Promise<CopilotAgentResult> => { if (request.engine) asked.push(request.engine.text); const next = answers.shift(); if (next) return next; if (request.engine) return { ok: true, text: request.engine.text, intent: null, lifecycle: null }; throw new Error('unexpected model call'); };
      const decided = await decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, interpret: async () => { throw new Error('unexpected interpreter call'); }, agent, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy', surface: 'TELEGRAM',
        market: async (request, facts): Promise<CopilotMarketFacts> => { if (request.kind !== 'DISCOVER') return facts ?? {}; searched.push(request.ask.query!); return { ...facts, discoveries: (request.ask.chains ?? [request.ask.chain!]).map(chain => {
          const ask = Object.fromEntries(Object.entries(request.ask).filter(([name]) => name !== 'chains')) as Omit<typeof request.ask, 'chains'>;
          return { key: marketAskKey({ ...ask, chain }), view: found(chain === BASE && /^cbbtc$/i.test(request.ask.query!)) };
        }) }; } });
      state = parseState(JSON.stringify(decided.state), 'PT');
      return { outcome: decided.outcome, command: decided.command, text: decided.replies.map(reply => reply.text).join('\n'), link: decided.replies.at(-1)!.link?.url ?? null };
    } };
  }
  it('proposes the report at once, then the purchase, and asks only which token', async () => {
    const c = chat(), report = await c.say('quero criar uma automação de BTC, notificacao de preço diariamente as 9h da manhã', read(REPORT));
    expect(report).toMatchObject({ outcome: 'COPILOT_AUTOMATION_PROPOSAL', command: null, link: expect.stringMatching(/^\/app\/automations#/) });
    // Nine o'clock is nine on the person's own clock: the form reads it where they open the link.
    expect(report.text).toContain('um relatório do preço de BTC, todos os dias às 09:00 (seu fuso).'); expect(report.text).not.toContain('(UTC)'); expect(form(report.link)).toMatchObject({ deviceZone: true, input: { schedule: { time: '09:00' } } });
    // "Operação" is no token, "1USDC" is an amount, and BTC and the hour are the ones just said: only the network is missing.
    const purchase = await c.say('pode preparar uma operação de compra 1USDC por dia', read(PURCHASE));
    expect(purchase.outcome).toBe('COPILOT_CLARIFICATION'); expect(c.asked).toEqual(['Which network should this automation use? Name the test network or mainnet explicitly.']); expect(c.searched).toEqual([]);
    // The answer completes that purchase, with no model and no other question.
    const proposed = await c.say('pode ser na Base cbBTC');
    expect(proposed).toMatchObject({ outcome: 'COPILOT_AUTOMATION_PROPOSAL', command: null, link: expect.stringMatching(/^\/app\/automations#/) });
    expect(proposed.text).toContain('uma compra de cbBTC com 1 USDC na Base, todos os dias às 09:00 (seu fuso).'); expect(c.searched).toEqual(['cbBTC']); expect(form(proposed.link)).toMatchObject({ deviceZone: true });
  });
  it('a time zone the person names is theirs: a place, a code or UTC itself', async () => {
    for (const [said, zone] of [['no horário de Brasília', 'America/Sao_Paulo'], ['horário de Lisboa', 'Europe/Lisbon'], ['BRT', 'America/Sao_Paulo'], ['UTC', 'UTC']] as const) {
      const c = chat(), { text, link } = await c.say(`compre 1 USDC de cbBTC na Base todo dia às 9h ${said}`);
      expect(text, said).toContain(`todos os dias às 09:00 (${zone}).`); expect(text, said).not.toContain('seu aparelho'); expect(form(link), said).toMatchObject({ input: { schedule: { timezone: zone } } }); expect(form(link), said).not.toHaveProperty('deviceZone');
    }
    const own = chat(), { text, link } = await own.say('compre 1 USDC de cbBTC na Base todo dia às 9h no meu horário'); expect(text).toContain('às 09:00 (seu fuso).'); expect(form(link)).toMatchObject({ deviceZone: true });
  });
  const TEXT = (text: string): CopilotAgentResult => ({ ok: true, text, intent: null, lifecycle: null }), ETH = (patch: object = {}) => read({ ...PURCHASE, asset: 'ETH', network: 'BASE', amount: '10', ...patch });
  it('the clock of a proposal stays with it: a question about another one changes nothing, and neither does a long conversation', async () => {
    for (const [open, change, hour] of [[(c: ReturnType<typeof chat>) => c.say('compre 10 USDC de ETH na Base todo dia às 9h UTC', ETH()), (c: ReturnType<typeof chat>) => c.say('prefiro às 10h', ETH({ time: '10:00' })), '10:00'], [(c: ReturnType<typeof chat>) => c.say('compre 1 USDC de cbBTC na Base todo dia às 9h UTC'), (c: ReturnType<typeof chat>) => c.say('às 10h'), '10:00'],
      [(c: ReturnType<typeof chat>) => c.say('me avise quando o BTC cair abaixo de $60000 entre 9h e 18h UTC'), (c: ReturnType<typeof chat>) => c.say('muda para $55000'), '09:00']] as const) {
      const c = chat(); expect((await open(c)).text).toContain('(UTC)'); expect((await c.say('que horas é isso no meu horário?', TEXT('Depende do seu fuso.'))).outcome).toBe('COPILOT_ANSWER');
      const { text, link } = await change(c); expect(text, hour).toContain(hour); expect(text).toContain('(UTC)'); expect(text).not.toContain('seu fuso'); expect(form(link)).not.toHaveProperty('deviceZone');
    }
    const long = chat(); await long.say('compre 1 USDC de cbBTC na Base todo dia às 9h UTC'); for (let hour = 10; hour < 22; hour++) expect((await long.say(`às ${hour}h`)).text).toContain(`todos os dias às ${hour}:00 (UTC).`);
    expect((await long.say('às 9h no meu fuso')).text).toContain('às 09:00 (seu fuso).'); expect((await long.say('às 10h')).text).toContain('às 10:00 (seu fuso).');
  });
  it('UTC in a question is not the clock of the request after it, nor is the one of another automation', async () => {
    const c = chat(); await c.say('que horas são agora em UTC?', TEXT('São 14h.')); expect((await c.say('compre 1 USDC de cbBTC na Base todo dia às 9h')).text).toContain('às 09:00 (seu fuso).');
    const two = chat(); expect((await two.say('compre 1 USDC de cbBTC na Base todo dia às 9h UTC')).text).toContain('(UTC)'); expect((await two.say('compre 5 USDC de cbBTC na Base toda segunda às 10h')).text).toContain('às 10:00 (seu fuso)');
  });
  it('two clocks in one message are one moment, and the hour goes with its own', async () => {
    for (const [said, time, zone] of [['às 12h UTC (9h no meu horário)', '12:00', 'UTC'], ['às 9h no meu horário (12h UTC)', '09:00', 'seu fuso']] as const) {
      expect((await chat().say(`compre 1 USDC de cbBTC na Base todo dia ${said}`)).text, said).toContain(`às ${time} (${zone}).`);
      expect((await chat().say(`compre 10 USDC de ETH na Base todo dia ${said}`, ETH({ time, timezone: zone === 'UTC' ? 'UTC' : null }))).text, said).toContain(`às ${time} (${zone}).`);
    }
    // What the model answers with UTC because it knows no time zone is still the person's own hour.
    expect((await chat().say('compre 10 USDC de ETH na Base todo dia às 9h', ETH({ timezone: 'UTC' }))).text).toContain('às 09:00 (seu fuso).'); expect((await chat().say('compre 10 USDC de ETH na Base todo dia sem falta às 9h UTC', ETH({ timezone: 'UTC' }))).text).toContain('às 09:00 (UTC).');
  });
  it('a condition says its hours as a purchase does, and the person’s own clock by name', async () => {
    for (const said of ['entre 9h e 18h no meu horário', 'entre 9:00h e 18:00h', 'entre 9h e 18h', 'entre 9h00min e 18h (no meu fuso)', 'entre 9h e 18h (horário local)']) { const { text, link } = await chat().say(`me avise quando o BTC cair abaixo de $60000 ${said}`); expect(text, said).toContain('o horário está entre 09:00 e 18:00, todos os dias (seu fuso)'); expect(form(link), said).toMatchObject({ deviceZone: true }); }
    for (const zone of ['GMT-3', '(GMT-03:00)', '(horário de Brasília)', 'BRT']) expect((await chat().say(`me avise quando o BTC cair abaixo de $60000 entre 9h30min e 18h ${zone}`)).text, zone).toContain('entre 09:30 e 18:00, todos os dias (America/Sao_Paulo)');
    expect((await chat().say('me avise quando o BTC cair abaixo de $60000 entre 9h e 18h (UTC)')).text).toContain('todos os dias (UTC)');
    const c = chat(); await c.say('me avise quando o BTC cair abaixo de $60000 entre 9h e 18h UTC'); const own = await c.say('entre 10h e 19h no meu horário'); expect(own.text).toContain('entre 10:00 e 19:00, todos os dias (seu fuso)'); expect(form(own.link)).toMatchObject({ deviceZone: true });
  });
  it('a purchase it proposed is still open to a change after an answer about something else', async () => {
    const c = chat(); await c.say('compre 1 USDC de cbBTC na Base todo dia às 9h'); await c.say('quanto é a taxa?', TEXT('Sai do valor da própria compra.')); expect((await c.say('muda para 20 USDC')).text).toContain('uma compra de cbBTC com 20 USDC na Base, todos os dias às 09:00 (seu fuso).');
  });
  it('"prepare a purchase" answers "only check, or prepare a trade?"', async () => {
    const c = chat();
    expect((await c.say('quero uma automação diária de BTC às 9h', read(REPORT))).text).toContain('only check the asset, or prepare a trade?');
    expect((await c.say('acompanhar e preparar compra diaria de 1 usdc', read(PURCHASE))).text).toContain('Which network should this automation use?');
    expect((await c.say('pode ser na Base cbBTC')).text).toContain('uma compra de cbBTC com 1 USDC na Base, todos os dias às 09:00');
  });
  it('answers that each say something new never run out of questions, and the last word says how to write the whole of it', async () => {
    const c = chat(), empty = { ...PURCHASE, amount: null, spendAsset: null, side: null, asset: null, time: null, frequency: null };
    await c.say('quero uma automação', read(empty)); await c.say('de compra', read({ ...empty, side: 'BUY' })); await c.say('BTC', read({ ...empty, side: 'BUY', asset: 'BTC' }));
    await c.say('todo dia', read({ ...empty, side: 'BUY', frequency: 'DAILY' }));
    expect((await c.say('1 USDC', read({ ...PURCHASE, time: null }))).text).toContain('Which network should this automation use?');
    for (let i = 0; i < 2; i++) expect((await c.say('hmm', read({ ...PURCHASE, time: null }))).outcome).toBe('COPILOT_CLARIFICATION');
    const stopped = await c.say('hmm', read({ ...PURCHASE, time: null }));
    expect(stopped.outcome).toBe('COPILOT_FAILED'); expect(stopped.text).toContain('“compre 10 USDC de ETH na Base todo dia às 9h”');
  });
});

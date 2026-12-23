// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C07): the link that opens the Automations form filled in. It is a fragment, holds nothing of a wallet, and is worth nothing until FloFi's own validation reads it.
import { describe, expect, it } from 'vitest';
import type { AutomationInput } from '../automations/definition';
import { automationHandoffPath, HANDOFF_MAX, isAutomationHandoff, readAutomationHandoff } from './automation-link';
import { inTimeZone, OWN_CLOCK_ZONE } from './automation-zone';
import { draftOf, type DraftNode } from './condition-draft';
import { conditionSentence, readCondition, readyCondition, type ConditionContext } from './condition-authoring';

const ctx: ConditionContext = { language: 'EN', timezone: 'UTC', now: Date.parse('2026-12-23T12:00:00Z'), reads: { markets: false, portfolio: false, tokens: false }, owners: [], market: null };
const limits = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
const input = (words: string): AutomationInput => { const ready = readyCondition(readCondition(words, ctx), ctx); if (!ready.ok) throw new Error(words); return { version: 1, kind: 'PRICE_TRIGGER', name: 'Alert: ETH', timezone: 'UTC', expression: ready.value.expression, action: null, limits, expiresAt: null } as AutomationInput; };
const expressionOf = (words: string) => { const made = input(words); return made.kind === 'PRICE_TRIGGER' ? made.expression!.root : null!; };
const PAGE = '/app/automations', open = (path: string) => readAutomationHandoff(path.slice(PAGE.length));
const encode = (value: unknown) => `#automation=${Buffer.from(JSON.stringify(value)).toString('base64url')}`;
const decode = (path: string) => JSON.parse(Buffer.from(path.split('#automation=')[1]!, 'base64url').toString()) as Record<string, unknown>;

describe('a finished automation', () => {
  it('opens with exactly what was understood', () => {
    const made = input('Notify me if (ETH is below $3,000 and BTC is below $90,000) or (SOL is not above $100 for 2 hours)'), path = automationHandoffPath({ input: made })!;
    expect(path.startsWith(`${PAGE}#automation=`)).toBe(true); expect(path).not.toContain('?'); expect(path.length).toBeLessThanOrEqual(HANDOFF_MAX);
    expect(isAutomationHandoff(path)).toBe(true);
    expect(open(path)).toEqual({ input: made, complete: true });
  });
  it('a schedule and a trade open too; Bitcoin’s own address never leaves the chat', () => {
    const dca = { version: 1, kind: 'SCHEDULED_DCA', name: 'ETH DCA', schedule: { frequency: 'WEEKLY', weekday: 5, time: '10:00', timezone: 'UTC' }, action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '20', slippageBps: 100 },
      limits: { ...limits, maxAmountPerExecution: '20' }, expiresAt: null } as unknown as AutomationInput;
    expect(open(automationHandoffPath({ input: dca })!)).toEqual({ input: dca, complete: true });
    const bitcoin = { ...dca, action: { kind: 'ROUTE', asset: 'BTC', side: 'BUY', network: 'base', amount: '20', quote: 'USDC', recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', slippageBps: 100 } } as unknown as AutomationInput;
    expect(automationHandoffPath({ input: bitcoin })).toBeNull();
  });
});
describe('hours of whoever opens it', () => {
  const daily = { version: 1, kind: 'DAILY_WATCH', name: 'BTC report', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, watch: { assets: ['BTC'] }, expiresAt: null } as unknown as AutomationInput;
  const eth = { ...draftOf(expressionOf('Notify me if ETH falls below $3,000')), value: '' } as DraftNode, unfinished = { name: 'Alert', timezone: 'UTC', checkEveryMinutes: 15, root: eth };
  it('a chat that knows no time zone says so in its link, finished or not', () => {
    const own = [automationHandoffPath({ input: inTimeZone(daily, OWN_CLOCK_ZONE) })!, automationHandoffPath({ ...unfinished, timezone: OWN_CLOCK_ZONE })!] as const;
    expect(open(own[0])).toEqual({ input: daily, complete: true, deviceZone: true }); expect(open(own[1])).toEqual({ complete: false, ...unfinished, action: null, deviceZone: true }); expect(own.every(isAutomationHandoff)).toBe(true);
    // UTC the person asked for is UTC wherever the link is opened.
    for (const path of [automationHandoffPath({ input: daily })!, automationHandoffPath(unfinished)!]) expect(open(path)).not.toHaveProperty('deviceZone');
  });
  it('a zone the person named is theirs', () => {
    const lisbon = { ...daily, schedule: { ...(daily as { schedule: object }).schedule, timezone: 'Europe/Lisbon' } } as unknown as AutomationInput;
    expect(open(automationHandoffPath({ input: lisbon })!)).toEqual({ input: lisbon, complete: true });
  });
  it('a link says it one way only', () => {
    for (const zone of ['UTC', 'America/Sao_Paulo', '', null, 1, true]) expect(readAutomationHandoff(encode({ v: 1, input: daily, zone })), String(zone)).toBeNull();
    expect(readAutomationHandoff(encode({ v: 1, input: { ...daily, schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'Europe/Lisbon' } }, zone: 'DEVICE' }))).toBeNull(); expect(readAutomationHandoff(encode({ v: 1, input: daily, zone: 'DEVICE', more: 1 }))).toBeNull();
    for (const value of [[], 'x', null]) expect(readAutomationHandoff(encode(value))).toBeNull();
  });
});
describe('what is the person’s own is left out', () => {
  const holding = { op: 'IS', id: 'c1', metric: 'BALANCE_USD', comparison: 'LT', value: '500', subject: { network: 'base', address: null, symbol: 'ETH', decimals: 18 } };
  it('a holding and a position open as a part to choose, with nothing of the wallet in the link', () => {
    const made = { ...input('Notify me if ETH falls below $3,000'), expression: { version: 1, checkEveryMinutes: 15, root: { op: 'AND', id: 'g1', nodes: [holding, { op: 'IS', id: 'c2', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.5', subject: { protocol: 'aave-v3', network: 'base', positionId: 'eip155:8453:secret-position' } }] } } } as unknown as AutomationInput;
    const path = automationHandoffPath({ input: made })!, found = open(path);
    expect(JSON.stringify(decode(path))).not.toMatch(/secret-position|"decimals"|"subject":\{/);
    expect(found).toMatchObject({ complete: false, root: { op: 'AND', nodes: [{ metric: 'BALANCE_USD', subject: null, value: '500' }, { metric: 'HEALTH_FACTOR', subject: null, value: '1.5' }] } });
  });
  it('a part with its number still missing keeps what it is about', () => {
    const eth = { ...draftOf(expressionOf('Notify me if ETH falls below $3,000')), value: '' } as DraftNode, path = automationHandoffPath({ name: 'Alert', timezone: 'UTC', checkEveryMinutes: 15, root: eth })!;
    expect(open(path)).toEqual({ complete: false, name: 'Alert', timezone: 'UTC', checkEveryMinutes: 15, root: eth, action: null });
    expect(automationHandoffPath({ name: 'Alert', timezone: 'UTC', checkEveryMinutes: 15, root: { ...eth, subject: { asset: 'DOGE' } } as unknown as DraftNode })).toBeNull();
  });
  it('a link that names one is not opened', () => {
    expect(readAutomationHandoff(encode({ v: 1, input: { ...input('Notify me if ETH falls below $3,000'), expression: { version: 1, checkEveryMinutes: 15, root: holding } } }))).toBeNull();
    expect(readAutomationHandoff(encode({ v: 1, name: 'A', timezone: 'UTC', every: 15, root: { ...holding, right: null, reference: '', days: '' }, action: null }))).toBeNull();
  });
});
describe('a link somebody else wrote holds nothing FloFi’s chat would not', () => {
  const made = input('Notify me if ETH falls below $3,000') as unknown as Record<string, unknown>, FAKE = `0x${'e'.repeat(40)}`, USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
  const buy = (over: Record<string, unknown> = {}) => ({ kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 100, ...over }), trade = (over = {}, spent = '10') => ({ ...made, action: buy(over), limits: { ...limits, maxAmountPerExecution: spent } });
  const opened = (value: unknown) => readAutomationHandoff(encode({ v: 1, input: value }));
  it('a trade as the chat writes it opens', () => { expect(opened(trade())).toMatchObject({ complete: true }); expect(opened(trade({ slippageBps: 50 }))).toMatchObject({ complete: true }); });
  it.each<readonly [string, unknown]>([
    ['a wide slippage', trade({ slippageBps: 5000 })], ['a limit of its own', { ...made, limits: { ...limits, cooldownMinutes: 60 } }], ['another amount as its limit', trade({}, '1000')], ['an end', { ...made, expiresAt: '2030-01-01T00:00:00.000Z' }],
    ['a name that reorders itself', { ...made, name: '\u202Eevil' }], ['an invisible character', { ...made, name: 'Al\u200Bert' }],
    ['a token under the name of another', trade({ asset: 'TOKEN', token: { network: 'base', mint: FAKE, symbol: 'USDC', decimals: 6 } })],
    ['a price of such a token', { ...made, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'PRICE', comparison: 'LT', value: '1', subject: { asset: 'TOKEN', token: { network: 'base', mint: FAKE, symbol: 'USDC', decimals: 6 } } } } }],
  ])('%s', (_, value) => expect(opened(value)).toBeNull());
  it('on Solana too: a known symbol on another mint is refused, and one no official list confirms opens by its address alone', () => {
    const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', token = (mint: string, symbol: string, decimals = 6) => ({ network: 'solana', mint, symbol, decimals });
    const dca = (item: unknown) => ({ version: 1, kind: 'SCHEDULED_DCA', name: 'Purchase', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, action: buy({ asset: 'TOKEN', network: 'solana', token: item }), limits: { ...limits, maxAmountPerExecution: '10' }, expiresAt: null });
    expect(opened(dca(token(MINT, 'USDC')))).toBeNull(); expect(opened(dca(token(MINT, 'JUP')))).toMatchObject({ complete: true, input: { action: { token: { mint: MINT, symbol: null } } } });
    const price = (item: unknown) => ({ ...made, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'PRICE', comparison: 'LT', value: '1', subject: { asset: 'TOKEN', token: item } } } });
    expect(opened(price(token(MINT, 'JUP')))).toMatchObject({ input: { expression: { root: { subject: { token: { mint: MINT, symbol: null } } } } } }); expect(opened(price(token(SOLANA_USDC, 'USDC')))).toMatchObject({ input: { expression: { root: { subject: { token: { symbol: 'USDC' } } } } } });
    // A network whose list is not loaded says nothing for the symbol either.
    expect(opened(price({ network: 'base', mint: FAKE, symbol: 'NEWCOIN', decimals: 18 }))).toMatchObject({ input: { expression: { root: { subject: { token: { symbol: null } } } } } });
  });
  it('the token a symbol does name opens', () => expect(opened({ ...made, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'PRICE', comparison: 'LT', value: '1', subject: { asset: 'TOKEN', token: { network: 'base', mint: USDC, symbol: 'USDC', decimals: 6 } } } } })).toMatchObject({ complete: true }));
  it('an unfinished one is held to the same', () => {
    const unfinished = (over: Record<string, unknown>) => readAutomationHandoff(encode({ v: 1, name: 'Alert', timezone: 'UTC', every: 15, root: { ...draftOf(expressionOf('Notify me if ETH falls below $3,000')), value: '' }, action: null, ...over }));
    expect(unfinished({})).toMatchObject({ complete: false }); expect(unfinished({ action: buy() })).toMatchObject({ complete: false });
    expect(unfinished({ name: '\u202Eevil' })).toBeNull(); expect(unfinished({ action: buy({ slippageBps: 5000 }) })).toBeNull();
  });
  it('a name given to a market is dropped: the market is its id', () => {
    const id = 'defillama:11111111-1111-4111-8111-111111111111', found = opened({ ...made, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'APY', comparison: 'LT', value: '4', subject: { kind: 'MARKET', id, label: 'Aave V3 USDC on Base (safe)' } } } });
    expect(found).toMatchObject({ complete: true, input: { expression: { root: { subject: { kind: 'MARKET', id } } } } }); expect(JSON.stringify(found)).not.toContain('safe');
  });
  it('a wider slippage asked in the chat leaves it at the usual one, to be raised in the form', () => {
    const path = automationHandoffPath({ input: trade({ slippageBps: 500 }) as unknown as AutomationInput })!; expect(open(path)).toMatchObject({ complete: true, input: { action: { slippageBps: 100 } } });
  });
});
describe('anything FloFi would not have written is no link', () => {
  const good = automationHandoffPath({ input: input('Notify me if ETH falls below $3,000') })!, payload = decode(good) as { v: number; input: Record<string, unknown> };
  it.each<readonly [string, unknown]>([
    ['another version', { ...payload, v: 2 }], ['an extra field', { ...payload, note: 'x' }], ['an extra field inside', { ...payload, input: { ...payload.input, owner: '0x1' } }], ['a delegated mode', { ...payload, input: { ...payload.input, executionMode: 'DELEGATED' } }],
    ['a number that is not one', { ...payload, input: { ...payload.input, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'PRICE', comparison: 'LT', value: '1e9', subject: { asset: 'ETH' } } } } }],
    ['an unknown metric', { ...payload, input: { ...payload.input, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'VOLUME', comparison: 'LT', value: '1', subject: { asset: 'ETH' } } } } }],
    ['a list', [payload]], ['nothing', null],
  ])('%s', (_, value) => expect(readAutomationHandoff(encode(value))).toBeNull());
  it('another spelling, another page, a query and a longer one', () => {
    const fragment = good.slice(PAGE.length);
    expect(readAutomationHandoff(`${fragment}=`)).toBeNull(); expect(readAutomationHandoff(`#automation=${Buffer.from(` ${JSON.stringify(payload)}`).toString('base64url')}`)).toBeNull();
    expect(readAutomationHandoff(fragment.replace('#', '?'))).toBeNull(); expect(readAutomationHandoff(`${fragment}${'A'.repeat(HANDOFF_MAX)}`)).toBeNull();
    for (const path of [good.replace(PAGE, '/app/settings'), `https://evil.example${good}`, good.replace('#', '?x=1#'), `${PAGE}#automation=`]) expect(isAutomationHandoff(path), path).toBe(false);
  });
  it('a condition too long for a link has none', () => {
    const nodes = Array.from({ length: 8 }, (_, i) => ({ op: 'IS', id: `c${i + 1}`, metric: 'PRICE', comparison: 'LT', value: `${1000 + i}`, subject: { asset: 'TOKEN', token: { network: 'base', mint: `0x${String(i).repeat(40)}`, symbol: `TOKENWITHALONGNAME${i}`, decimals: 18 } } }));
    expect(automationHandoffPath({ input: { ...input('Notify me if ETH falls below $3,000'), expression: { version: 1, checkEveryMinutes: 15, root: { op: 'OR', id: 'g1', nodes } } } as unknown as AutomationInput })).toBeNull();
  });
  it('the sentence of the form is the sentence of the chat', () => {
    const found = open(good); if (!found?.complete || found.input.kind !== 'PRICE_TRIGGER' || !found.input.expression) throw new Error('link');
    expect(conditionSentence(found.input.expression, 'EN', 'UTC')).toBe('If the ETH price is below $3,000.');
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): every sentence of the corpus, in English and Portuguese, read by the reader of Guardians and by its neighbours. What a reader must never do is take a message that is
// another one's, or drop a word that changes what was asked. The portfolio is the closed fixture; nothing here reads a network.
import { describe, expect, it } from 'vitest';
import type { Language } from '../i18n/language';
import { FIXTURE_EVM, FIXTURE_SOLANA, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { leavesOf } from '../automations/expression';
import { conditionRequest } from './condition-chat';
import { expressionOfInput } from './condition-edit';
import { lifecycleRequest } from './conversation-lifecycle';
import { CopilotSession } from './copilot-session.test-harness';
import { guardianDrafts } from './guardian-authoring';
import { GUARDIAN_OPS, guardianIntent, type GuardianContext } from './guardian-intent';
import { APART, ASSETS, CHANGED, FOLLOWED, LEFT, LENDING, LIQUIDITY, MANAGED, OPEN, OWNER, readingOf, SPOKEN, type GuardianPair } from './guardian-intent.corpus';
import { marketLocalTurn } from './market-intelligence-chat';
import { marketMonitorTurn } from './market-monitoring-chat';
import { ownFundsIntent, portfolioIntent } from './portfolio-intent';
import { lendingLocalTurn } from './solana-lending-copilot';
import { yieldIntent } from './yield-chat';

const GROUPS: Readonly<Record<string, readonly GuardianPair[]>> = { OWNER, MANAGED, LENDING, LIQUIDITY, ASSETS, OPEN, CHANGED, SPOKEN };
const LAST: NonNullable<GuardianContext['last']> = { ids: ['a', 'b', 'c'] };
const read = (text: string, language: Language = 'EN', last: GuardianContext['last'] = null) => { const intent = guardianIntent(text, { language, last }); return readingOf(intent, intent?.draft ? guardianDrafts(text, intent, language) : []); };
const both = (pairs: readonly GuardianPair[]) => pairs.flatMap(([en, pt, reading]) => [...en ? [{ text: en, language: 'EN' as const, reading }] : [], ...pt ? [{ text: pt, language: 'PT' as const, reading }] : []]);
const ALONE = Object.values(GROUPS).flatMap(both), FOLLOWING = both(FOLLOWED), OTHERS = Object.values(LEFT).flat();

describe('what people ask of their Guardians', () => {
  it.each(Object.entries(GROUPS))('%s: each sentence says the same in both languages', (_, pairs) => {
    expect(both(pairs).flatMap(({ text, language, reading }) => { const got = read(text, language); return got === reading ? [] : [`${text}: ${got}, not ${reading}`]; })).toEqual([]);
  });
  it('covers every operation in both languages, with hundreds of sentences', () => {
    expect(ALONE.length + FOLLOWING.length).toBeGreaterThanOrEqual(500); expect(OTHERS.length + APART.length).toBeGreaterThanOrEqual(220);
    expect(new Set([...ALONE, ...FOLLOWING].map(item => item.text)).size).toBe(ALONE.length + FOLLOWING.length);
    for (const op of GUARDIAN_OPS) for (const language of ['EN', 'PT'] as const) expect(ALONE.filter(item => item.language === language && item.reading.startsWith(op)).length, `${op} ${language}`).toBeGreaterThanOrEqual(op === 'EDIT' || op === 'PREPARE' || op === 'ATTENTION' || op === 'STATUS' || op === 'RESUME' || op === 'DELETE' ? 5 : 9);
  });
  it('needs no language to be told: the words say it, and a number is read as that language writes it', () => {
    for (const { text, language, reading } of ALONE) expect(read(text, language === 'EN' ? 'PT' : 'EN'), text).toBe(reading);
  });
  it('capitals, missing accents, spaces and politeness change nothing', () => {
    const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (const { text, language, reading } of ALONE) for (const said of [plain(text), `  ${text}  `, language === 'EN' ? `Hey FloFi, ${text}` : `Oi FloFi, ${text}`, language === 'EN' ? `Please ${text}` : `Por favor, ${text}`]) expect(read(said, language), said).toBe(reading);
    expect(read('NOTIFY ME WHEN MY POOL GOES OUT OF RANGE')).toBe('CREATE LIQUIDITY · price is out of range'); expect(read('PAUSE TODOS OS MEUS GUARDIÕES', 'PT')).toBe('PAUSE all');
  });
});

describe('after a list of Guardians', () => {
  it('a place, a pronoun or a short question is about that list', () => {
    expect(FOLLOWING.flatMap(({ text, language, reading }) => { const got = read(text, language, LAST); return got === reading ? [] : [`${text}: ${got}, not ${reading}`]; })).toEqual([]);
  });
  it('and means nothing here without one', () => {
    const own = new Set(['ATTENTION it']);
    expect(FOLLOWING.filter(({ text, language, reading }) => !own.has(reading) && read(text, language) !== 'null').map(item => item.text)).toEqual([]);
  });
  it('a place the list does not have is still said, for FloFi to answer', () => { expect(guardianIntent('pause the 7th', { last: LAST })).toMatchObject({ op: 'PAUSE', ordinals: [7], followUp: true }); });
  it('a bare verb is about the one shown on its own, and never about one of several', () => {
    for (const text of ['pause', 'pausa', 'resume', 'delete', 'prepare']) { expect(guardianIntent(text, { last: LAST }), text).toBeNull(); expect(guardianIntent(text, { last: { ...LAST, focus: 'b' } }), text).toMatchObject({ followUp: true }); expect(guardianIntent(text, { last: { ids: ['a'] } }), text).not.toBeNull(); expect(guardianIntent(text), text).toBeNull(); }
    // These also dismiss what FloFi is asking, or end what it is saying.
    for (const text of ['stop', 'cancel', 'para', 'cancela isso', 'discard it']) expect(guardianIntent(text, { last: { ids: ['a'] } }), text).toBeNull();
  });
  it('another subject is not about it, whatever was shown before', () => {
    expect(APART.flatMap(text => { const got = read(text, 'EN', LAST); return got === 'null' ? [] : [`${text}: ${got}`]; })).toEqual([]);
    expect([...LEFT.PORTFOLIO, ...LEFT.YIELD, ...LEFT.CONDITION, ...LEFT.MARKET, ...LEFT.AUTOMATION, ...LEFT.TOKEN, ...LEFT.QUESTION, ...LEFT.ORDER].flatMap(text => { const got = read(text, 'EN', LAST); return got === 'null' ? [] : [`${text}: ${got}`]; })).toEqual([]);
  });
  it('the kinds that were shown say what a number may be', () => {
    expect(guardianIntent('change it to 100 USDC', { last: { ...LAST, types: ['LENDING'] } })).toBeNull(); expect(guardianIntent('change it to 100 USDC', { last: { ...LAST, types: ['IDLE'] } })).toMatchObject({ op: 'EDIT', types: ['IDLE'], draft: { change: { amount: { value: '100', unit: 'ASSET', symbol: 'USDC' } } } });
  });
});

describe('nobody takes a message from anybody', () => {
  it('what belongs to another reader, or is one word away from a request, is left alone', () => { expect(OTHERS.flatMap(text => { const got = read(text); return got === 'null' ? [] : [`${text}: ${got}`]; })).toEqual([]); });
  /** The condition reader over the fixture: one Aave position, a Solana wallet, and FloFi's own list of markets. */
  const condition = (text: string, language: Language) => conditionRequest(text, { language, timezone: 'UTC', now: Date.parse('2026-12-23T12:00:00Z'), reads: { markets: false, portfolio: true, tokens: false }, owners: [{ namespace: 'eip155', address: FIXTURE_EVM }, { namespace: 'solana', address: FIXTURE_SOLANA }], market: null, facts: { portfolio: { ok: true, snapshot: fixtureSnapshot() } } });
  const neighbours = (text: string) => ({ portfolio: portfolioIntent(text), ownFunds: ownFundsIntent(text), yields: yieldIntent(text), monitor: marketMonitorTurn(text, null), market: marketLocalTurn(text, null), lending: lendingLocalTurn(text), lifecycle: lifecycleRequest(text) });
  it('no neighbour reads a sentence about Guardians', () => {
    expect(ALONE.flatMap(({ text }) => Object.entries(neighbours(text)).flatMap(([name, value]) => value === null ? [] : [`${text}: ${name} ${JSON.stringify(value).slice(0, 80)}`]))).toEqual([]);
  });
  it('the reader of conditions says the same numbers of the ones both can read, or asks', () => {
    let agreed = 0;
    for (const { text, language } of ALONE) {
      const other = condition(text, language), intent = guardianIntent(text, { language });
      if (other?.kind !== 'PROPOSAL' || !intent) continue;
      // What a Guardian asks about it does not say yet, and FloFi's starting point is nobody's number.
      const all = guardianDrafts(text, intent, language), drafts = all.filter(draft => !draft.assumed.includes('CONDITION')); if (all.some(draft => draft.missing.length)) continue;
      // The rate of a position has one name in a condition, and one of its own for a market and for a pool in a Guardian.
      const said = (leaves: readonly { readonly metric: string; readonly comparison: string; readonly value: string }[]) => leaves.map(leaf => [leaf.metric.replace(/^(?:POSITION|POOL)_APY$/, 'MARKET_APY'), leaf.comparison, leaf.value].join(' ')).sort();
      expect(said(drafts.flatMap(draft => draft.expression ? leavesOf(draft.expression.root) : [])), text).toEqual(said(leavesOf(expressionOfInput(other.input as never).root))); agreed++;
    }
    expect(agreed).toBeGreaterThanOrEqual(20);
  });
  it('each neighbour still reads its own', () => {
    expect(LEFT.PORTFOLIO.filter(text => portfolioIntent(text) === null)).toEqual([]); expect(LEFT.YIELD.filter(text => yieldIntent(text) === null)).toEqual([]);
    expect(LEFT.CONDITION.filter(text => condition(text, /\b(?:me|se)\b/i.test(text) && !/\bme (?:if|when)\b/i.test(text) ? 'PT' : 'EN') === null)).toEqual([]); expect(LEFT.MARKET.filter(text => marketMonitorTurn(text, null) === null)).toEqual([]);
  });
  it('automations keep their own words, and a Guardian is none of them', () => {
    const say = (text: string) => new CopilotSession([]).say(text, { version: '2', language: 'EN', kind: 'QUESTION', topic: 'OTHER', target: null, answer: 'ok' });
    for (const text of LEFT.AUTOMATION) expect(say(text)?.kind, text).toBe('AUTOMATION_MANAGE');
    for (const [en, pt] of [...OWNER, ...MANAGED]) for (const text of [en, pt]) if (text) expect(say(text)?.kind, text).not.toBe('AUTOMATION_MANAGE');
  });
});

describe('a word FloFi does not know is never dropped', () => {
  it('one foreign word anywhere makes the message somebody else\'s, and "except" beside a time turns it round', () => {
    const kept: string[] = [];
    for (const { text, language, reading, last } of [...ALONE.map(item => ({ ...item, last: null })), ...FOLLOWING.map(item => ({ ...item, last: LAST }))]) { const words = text.split(' ');
      for (const word of language === 'EN' ? ['banana', 'except', 'unless'] : ['banana', 'exceto', 'talvez']) for (let i = 0; i <= words.length; i++) { const said = [...words.slice(0, i), word, ...words.slice(i)].join(' '), got = read(said, language, last); if (got !== 'null' && (!word.startsWith('exce') || got === reading)) kept.push(`${said}: ${got}`); } }
    expect(kept).toEqual([]);
  });
  it('a "not" before the verb takes the request back: "do not monitor" is to stop, and nothing else is claimed', () => {
    const kept: string[] = [];
    for (const { text, language, last } of [...ALONE.map(item => ({ ...item, last: null })), ...FOLLOWING.map(item => ({ ...item, last: LAST }))]) for (const not of language === 'EN' ? ['Do not', "Don't", 'Never', 'I do not want you to'] : ['Não', 'Nunca', 'Não quero que você', 'Eu não quero']) {
      const said = `${not} ${text[0]!.toLowerCase()}${text.slice(1)}`, was = guardianIntent(text, { language, last })!.op, now = guardianIntent(said, { language, last });
      if (now && !(now.op === 'PAUSE' && was === 'CREATE')) kept.push(`${said}: ${read(said, language, last)}`);
    }
    expect(kept).toEqual([]);
  });
  it('a message that only repeats a word is read as fast as any other', () => {
    guardianIntent('Monitor my pool'); guardianIntent('Monitore minha pool e me avise', { language: 'PT' });
    const words = [...new Set(ALONE.flatMap(item => item.text.toLowerCase().split(' ')))], from = performance.now(), spent = (limit: number) => performance.now() - from < limit;
    for (const word of [...words, 'a the', 'the my', 'a sua', 'goes out of the', 'close to a', 'more of my', '1 hour', '1,']) { for (const length of [60, 240, 499]) guardianIntent(`${word} `.repeat(Math.ceil(length / (word.length + 1))).slice(0, length)); if (!spent(20_000)) throw new Error(`too slow at “${word}”`); }
    expect(spent(20_000)).toBe(true);
  });
  it('is bounded, and reads no address', () => {
    expect(guardianIntent(`Pause my Guardians ${'and my Guardians '.repeat(40)}`)).toBeNull(); expect(guardianIntent('')).toBeNull(); expect(guardianIntent('   ')).toBeNull();
    for (const address of [FIXTURE_EVM, FIXTURE_SOLANA]) for (const text of [`Create a Guardian for ${address}`, `Pause my Guardians on ${address}`]) expect(guardianIntent(text), text).toBeNull();
  });
});

describe('what it returns is closed', () => {
  it('holds no word, name or address of the person: only what FloFi knows by name, symbols, and their numbers', () => {
    const KNOWN = { networks: ['arbitrum-one', 'base', 'ethereum', 'robinhood', 'solana'], protocols: ['Aave V3', 'Jupiter Lend', 'Kamino Lend', 'Orca Whirlpools', 'Uniswap V3'], types: ['IDLE', 'LENDING', 'LIQUIDITY', 'REWARDS', 'STABLECOIN', 'YIELD'] } as const;
    for (const { text, language } of ALONE) { const intent = guardianIntent(text, { language })!, { draft: _draft, ...rest } = intent; void _draft;
      for (const key of ['networks', 'protocols', 'types'] as const) for (const item of intent[key] ?? []) expect(KNOWN[key] as readonly string[], text).toContain(item);
      for (const symbol of intent.assets ?? []) expect(symbol, text).toMatch(/^[A-Z][A-Z0-9.]{1,11}$/);
      expect(Object.keys(rest).every(key => ['op', 'types', 'networks', 'protocols', 'assets', 'all', 'ordinals', 'state', 'days', 'also', 'unread', 'followUp'].includes(key)), text).toBe(true);
      // Without its draft an intent has no figure at all, so it can be kept beside a message.
      expect(JSON.stringify(rest).replace(/"(?:ordinals|days)":\[?[\d,]+\]?|USD[A-Z]*|V3/g, ''), text).not.toMatch(/\d/); }
  });
  it('a protocol or a network FloFi does not read is named, never taken for another', () => {
    expect(guardianIntent('Create a Guardian for my Curve pool')).toMatchObject({ op: 'CREATE', types: ['LIQUIDITY'], unread: { kind: 'PROTOCOL', name: 'Curve' } }); expect(guardianIntent('Create a Guardian for my Meteora pool')).toMatchObject({ op: 'CREATE', types: ['LIQUIDITY'], protocols: ['Meteora DLMM'] }); expect(guardianIntent('Create a Guardian for my Raydium pool')).toMatchObject({ op: 'CREATE', types: ['LIQUIDITY'], protocols: ['Raydium CLMM'] }); expect(guardianIntent('Mostra meus guardians na Polygon')).toMatchObject({ op: 'LIST', unread: { kind: 'NETWORK', name: 'Polygon' } });
    expect(guardianIntent('Monitor my Uniswap v4 position')).toMatchObject({ unread: { kind: 'PROTOCOL', name: 'Uniswap V4' } });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P02, P04 to P07, P09): what the chat answers about the person's own portfolio and a target, on the web and in Telegram; the link between the two; and the values of the card that
 * watches it. Invented balances, added up by the real snapshot builder.
 */
import { describe, expect, it } from 'vitest';
import { FIXTURE_CBBTC, FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import type { TargetAllocation } from '../automations/allocation';
import { allocationAskOf, type AllocationAsk } from './allocation-ask';
import { allocationAnswer, type AllocationGiven } from './allocation-chat';
import { allocationLinkPath, isAllocationLink, readAllocationLink } from './allocation-link';
import { checkedSettings, guardianCardOf, guardianFields, ontoSaved, withGuardianField, withWallets, withWeights, type GuardianDraftCard, type PortfolioScope } from './guardian-card';
import { guardianChanges } from './guardian-link';
import { guardianEditedBy, guardianLacks, readGuardianCall } from './guardian-spec';
import type { PortfolioReport } from './portfolio-chat';
import type { SnapshotInput, SnapshotRowInput } from './portfolio-snapshot';

const NOW = Date.parse('2026-12-20T12:00:00Z'), MIX: TargetAllocation = [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 3_000 }, { coin: 'SOL', bps: 2_000 }], base = fixtureInput();
const usdc = (units: string, more: Partial<SnapshotRowInput> = {}) => fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units, usd: '1', group: 'USDC', ...more }), eth = (units: string, more: Partial<SnapshotRowInput> = {}) => fixtureRow({ symbol: 'ETH', decimals: 18, units, usd: '4000', group: 'ETH', ...more });
const report = (rows: readonly SnapshotRowInput[], more: Partial<SnapshotInput> = {}): PortfolioReport => ({ snapshot: fixtureSnapshot({ rows, protocols: [], risk: [], ...more }), omittedWallets: 0, bitcoin: 'NONE' }) as PortfolioReport;
const given = (rows: readonly SnapshotRowInput[] = [usdc('10000000000'), eth('1000000000000000000')], more: Partial<AllocationGiven> = {}, input: Partial<SnapshotInput> = {}): AllocationGiven => ({ report: report(rows, input), memory: null, language: 'EN', place: 'WEB', timezone: 'America/Sao_Paulo', now: NOW, ...more });
const ask = (op: AllocationAsk['op'], more: Partial<AllocationAsk> = {}): AllocationAsk => ({ op, target: MIX, ...op === 'MONITOR' ? { monitor: { drift: '5', frequency: 'MONTHLY' } } : {}, ...more });
const draft = (of: ReturnType<typeof allocationAnswer>): GuardianDraftCard => { const [card] = of.cards; if (card?.kind !== 'DRAFT') throw new Error('no card'); return card; };

describe('the answer', () => {
  it('compares and says what would change, with no button and no figure for the model', () => {
    const { text, recall, cards, link, memory } = allocationAnswer(ask('COMPARE'), given()); expect([cards, link]).toEqual([[], null]); expect(memory).toMatchObject({ allocations: [{ id: 1, target: MIX }], shown: [1] });
    // $10,000 of USDC and $4,000 of ether on Base: 50/30/20 of $14,000 is $7,000, $4,200 and $2,800, and SOL is not there.
    for (const part of ['| BTC | 0% | 50% |', '| ETH | 28.57% | 30% |', '| USDC | 71.43% | 0% |', 'Available in your wallets: $14,000.00', 'into cbBTC, about $7,000.00', 'into ETH, about $200.00', 'Not solved by swaps: $2,800.00']) expect(text).toContain(part); expect(recall).not.toMatch(/\$|71|28|14,000/);
  });
  it('puts one button for each network where there is something to swap, with exactly what the text says, and never one for native bitcoin', () => {
    const rows = [usdc('10000000000'), fixtureRow({ network: 'arbitrum-one', symbol: 'USDC', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', units: '5000000000', usd: '1', group: 'USDC' })], { cards, text } = allocationAnswer(ask('PREPARE'), given(rows)); const [card] = cards; if (card?.kind !== 'PICK') throw new Error('no buttons');
    expect(card.items.map(({ label }) => label)).toEqual(['Base: USDC → cbBTC, USDC → ETH', 'Arbitrum One: USDC → ETH']); expect(text).toContain('Arbitrum One: 2,000 USDC into ETH, about $2,000.00');
    for (const { then } of card.items) { if (then.op !== 'PREPARE' || then.request.from !== 'ALLOCATION') throw new Error(then.op); const { network, swaps } = then.request; for (const { sell, buy, units } of swaps) { expect(sell.startsWith(`${network}:`) && buy.startsWith(`${network}:`)).toBe(true); expect(BigInt(units)).toBeGreaterThan(0n); } }
    expect(allocationAnswer(ask('PREPARE'), given([fixtureRow({ wallet: 3, network: 'bitcoin', symbol: 'BTC', decimals: 8, units: '100000000', usd: '100000', group: 'BTC' })], {}, { wallets: [...base.wallets, { namespace: 'bip122', address: 'bc1qfixture', verified: true, origin: 'CONNECTED' }] })).cards).toEqual([]);
  });
  it('plans nothing beside a network it did not read, and says which one', () => {
    const networks = base.networks.map(item => item.network === 'ethereum' ? { ...item, status: 'UNAVAILABLE' as const, discovery: 'UNAVAILABLE' as const } : item);
    for (const place of ['WEB', 'TELEGRAM'] as const) for (const op of ['COMPARE', 'PREPARE'] as const) {
      const { text, cards, link, recall } = allocationAnswer(ask(op), given([usdc('1000000000')], { place }, { networks })); expect([cards, link]).toEqual([[], null]);
      for (const part of ['partial', 'No reading now: Ethereum', 'The adjustments need the whole portfolio.']) expect(text).toContain(part); expect(text).not.toMatch(/into ETH|Prepare the adjustments/); expect(recall).toContain('could not read'); expect(recall).not.toMatch(/Ethereum|\$/);
    }
    expect(allocationAnswer(ask('COMPARE'), given([usdc('1000000000'), fixtureRow({ symbol: 'GIFT', address: `0x${'e'.repeat(40)}`, units: '1', catalog: false, discovery: 'INDEXER', unpriced: 'NO_PRICE' })])).text).toContain('Not counted: 1 token without a price');
  });
  it('sends when the balances were read, not the age of a price: the button of a card just drawn is no old plan', () => {
    const [card] = allocationAnswer(ask('PREPARE'), given([usdc('10000000000', { price: { usd: '1', source: 'CHAINLINK', observedAt: '2026-12-20T01:00:00.000Z' } })])).cards; if (card?.kind !== 'PICK') throw new Error('no card');
    expect(card.items.map(({ then }) => then.op === 'PREPARE' && then.request.from === 'ALLOCATION' && then.request.observedAt)).toEqual(['2026-12-20T12:00:00.000Z']);
  });
  it('does not repeat a comparison that is on screen already, and says it whole for an allocation nobody saw', () => {
    const seen = allocationAnswer(ask('COMPARE'), given()).memory; expect(allocationAnswer(ask('PREPARE'), given(undefined, { memory: seen })).text).not.toContain('| Asset |'); expect(allocationAnswer(ask('PREPARE'), given()).text).toContain('| Asset |');
    expect(allocationAnswer(ask('PREPARE', { target: [{ coin: 'ETH', bps: 10_000 }] }), given(undefined, { memory: seen })).text).toContain('| Asset |');
  });
  it('says nothing about empty wallets but that they are, in both languages', () => { for (const language of ['EN', 'PT'] as const) { const { text, cards } = allocationAnswer(ask('PREPARE'), given([], { language })); expect(cards).toEqual([]); expect(text).not.toMatch(/undefined|NaN|\{\d\}|\|/); } });
  it('a chat without wallets gets a link to the same answer, which holds the target and nothing of what they have', () => {
    for (const op of ['PREPARE', 'MONITOR'] as const) { const { cards, link } = allocationAnswer(ask(op), given(undefined, { place: 'TELEGRAM' })); expect(cards).toEqual([]); expect(readAllocationLink(link!.path.slice('/app'.length))).toEqual(ask(op)); expect(atob(link!.path.split('=')[1]!.replace(/-/g, '+').replace(/_/g, '/'))).not.toMatch(/14000|0x|units/); }
    expect(allocationAnswer(ask('MONITOR'), given(undefined, { place: 'TELEGRAM' })).text).toContain('Every month on day 20 at 09:00 (America/Sao_Paulo), you are told if an asset is more than 5 points away.');
    expect(allocationAnswer(ask('COMPARE'), given(undefined, { place: 'TELEGRAM' })).link).toBeNull(); expect(allocationAnswer(ask('PREPARE'), given([], { place: 'TELEGRAM' })).link).toBeNull();
  });
});

describe('the card that watches it', () => {
  it('starts on the day it is asked, watches every wallet that can be watched, and marks what nobody said', () => {
    const card = draft(allocationAnswer(ask('MONITOR'), given())), { settings } = card; expect(settings).toMatchObject({ type: 'ALLOCATION', mode: 'PREPARE', recovery: false, telegram: true, timezone: 'America/Sao_Paulo', recipe: { kind: 'ALLOCATE' }, schedule: { frequency: 'MONTHLY', time: '09:00', monthDays: [20] }, scope: { kind: 'PORTFOLIO', target: MIX, only: false } });
    expect((settings.scope as PortfolioScope).wallets).toHaveLength(base.wallets.length); expect(card.starts).toEqual(['day', 'slippage']); expect(draft(allocationAnswer(ask('MONITOR', { monitor: { drift: '5', guessed: true, frequency: 'MONTHLY' } }), given())).starts).toEqual(['is:c1', 'day', 'slippage']); expect(guardianCardOf(JSON.parse(JSON.stringify({ proposalId: 'a'.repeat(26), key: 'k', card })))).toMatchObject({ card: { kind: 'DRAFT', settings } });
    const said = draft(allocationAnswer(ask('MONITOR', { only: true, monitor: { drift: '2.5', frequency: 'WEEKLY', weekday: 1, time: '18:30', notifyOnly: true, telegram: false } }), given())); expect(said.settings).toMatchObject({ mode: 'NOTIFY', recipe: null, telegram: false, schedule: { frequency: 'WEEKLY', weekday: 1, time: '18:30' }, scope: { only: true } }); expect(said.starts).toEqual([]);
    expect(guardianFields(settings, 'PT').map(field => [field.id, field.value])).toEqual([['is:c1', '5'], ['day', '20'], ['slippage', '0,5']].map(([id, value]) => id === 'slippage' ? [id, guardianFields(settings, 'PT').at(-1)!.value] : [id, value]));
  });
  it('watches at most as many wallets as one Guardian holds, and says so', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ namespace: 'eip155' as const, address: `0x${String(i + 1).repeat(40)}`, verified: true, origin: 'CONNECTED' as const })), answer = allocationAnswer(ask('MONITOR'), given([usdc('10000000000')], {}, { wallets: many }));
    expect((draft(answer).settings.scope as PortfolioScope).wallets).toHaveLength(6); expect(answer.text).toContain('at most 6 wallets, and you have 8'); expect(guardianCardOf(JSON.parse(JSON.stringify({ proposalId: 'a'.repeat(26), key: 'k', card: draft(answer) })))).not.toBeNull();
  });
  it('takes new weights only while they add up to exactly 100%, and an asset at zero leaves the target', () => {
    const { settings } = draft(allocationAnswer(ask('MONITOR'), given())), scope = settings.scope as PortfolioScope;
    expect(withWeights(settings, scope, MIX, { BTC: '40' })).toEqual({ settings: null, totalBps: 9_000 }); expect(withWeights(settings, scope, MIX, { BTC: 'x' })).toEqual({ settings: null, totalBps: null }); expect(withWeights(settings, scope, MIX, { BTC: '50.001', ETH: '29.999' }).settings).toBeNull();
    const next = withWeights(settings, scope, MIX, { BTC: '40,5', ETH: '59,5', SOL: '0' }).settings!; expect(next).toMatchObject({ name: 'Allocation Guardian · 40.5% BTC, 59.5% ETH', scope: { target: [{ coin: 'BTC', bps: 4_050 }, { coin: 'ETH', bps: 5_950 }] } });
    // The asset can come back: what was shown is what it started with.
    expect(withWeights(next, next.scope as PortfolioScope, MIX, { BTC: '40', ETH: '40', SOL: '20' }).settings).toMatchObject({ name: 'Allocation Guardian · 40% BTC, 40% ETH, 20% SOL' }); expect(withWeights({ ...settings, name: 'Mine' }, scope, MIX, { BTC: '30', ETH: '50' }).settings).toMatchObject({ name: 'Mine' });
    expect(withWallets(settings, scope, [])).toBeNull(); expect(withWallets(settings, scope, scope.wallets.slice(0, 1))).toMatchObject({ scope: { wallets: [scope.wallets[0]] } }); expect(withGuardianField(settings, { id: 'day' }, '32')).toBeNull(); expect(withGuardianField(settings, { id: 'day' }, '5')).toMatchObject({ schedule: { monthDays: [5] } }); expect(withGuardianField(settings, { id: 'is:c1' }, '0')).toBeNull();
  });
  it('says every setting that would change of the Guardian they have, under the name they gave it', () => {
    const before = draft(allocationAnswer(ask('MONITOR'), given())).settings, now = draft(allocationAnswer(ask('MONITOR', { target: [{ coin: 'BTC', bps: 4_000 }, { coin: 'ETH', bps: 6_000 }], monitor: { drift: '3', frequency: 'MONTHLY', monthDay: 1 } }), given())).settings;
    expect(guardianChanges(before, now, 'EN').map(({ label, was, now: then }) => [label, was, then])).toEqual([['Target allocation', '50% BTC, 30% ETH, 20% SOL', '40% BTC, 60% ETH'], ['When', 'Every month on day 20 at 09:00 (America/Sao_Paulo)', 'Every month on day 1 at 09:00 (America/Sao_Paulo)'], ['Difference accepted', '5 percentage points', '3 percentage points']]);
    expect(ontoSaved(now, { ...before, name: 'Long term' }).name).toBe('Long term'); expect(ontoSaved(now, before).name).toBe(now.name);
  });
});

describe('the link', () => {
  const token = { network: 'base' as const, mint: FIXTURE_CBBTC, symbol: 'cbBTC', decimals: 8 };
  it('is read in one spelling only, closed, and never gives a token a name of its own', () => {
    const path = allocationLinkPath(ask('PREPARE', { target: [{ token: { ...token, symbol: 'FREE-MONEY' }, bps: 4_000 }, { coin: 'ETH', bps: 6_000 }] }))!; expect(isAllocationLink(path)).toBe(true); expect(JSON.stringify(readAllocationLink(path.slice('/app'.length)))).not.toContain('FREE');
    const of = (value: unknown) => `#allocation=${btoa(JSON.stringify(value)).replace(/=+$/, '')}`;
    for (const hash of ['', '#allocation=', '#allocation=%%%', `${path.slice(4)}=`, of({ v: 2, ask: ask('PREPARE') }), of({ v: 1, ask: { ...ask('PREPARE'), wallet: OTHER } }), of({ v: 1, ask: { ...ask('PREPARE'), target: [{ coin: 'BTC', bps: 1 }] } }), of({ v: 1, ask: { op: 'EXECUTE', target: MIX } })]) expect(readAllocationLink(hash), hash).toBeNull();
    for (const url of ['/app', 'https://evil.example/app#allocation=x', '/app/agents#allocation=x', `//evil.example${path}`]) expect(isAllocationLink(url)).toBe(false);
  });
  it('an ask is closed for whoever sends it to the page', () => { const guessed = ask('MONITOR', { monitor: { drift: '5', guessed: true, frequency: 'MONTHLY' } }); expect(allocationAskOf(guessed)).toEqual(guessed); expect(allocationAskOf({ ...guessed, monitor: { ...guessed.monitor, guessed: 'yes' } })).toBeNull();
    expect(allocationAskOf(ask('MONITOR'))).toEqual(ask('MONITOR')); for (const wrong of [null, [], { op: 'COMPARE' }, { ...ask('COMPARE'), monitor: { drift: '5', frequency: 'MONTHLY' } }, { ...ask('MONITOR'), monitor: { drift: '5', frequency: 'HOURLY' } }, { ...ask('MONITOR'), monitor: { drift: '1e3', frequency: 'MONTHLY' } }, { ...ask('COMPARE'), only: 'yes' }]) expect(allocationAskOf(wrong), JSON.stringify(wrong)).toBeNull(); });
});
const OTHER = `0x${'8'.repeat(40)}`;
describe('the same Guardian named in words, by the tool every Guardian has', () => {
  const settings = () => draft(allocationAnswer(ask('MONITOR'), given())).settings, edited = (set: Parameters<typeof guardianEditedBy>[1]) => guardianEditedBy(settings(), set), whole = (set: Parameters<typeof guardianEditedBy>[1]) => { const next = edited(set); return next.ok ? checkedSettings({ ...settings(), ...next.value }) : null; };
  it('takes a new difference and keeps its target and its day; what it has no use for is never saved as something else', () => {
    expect(readGuardianCall({ op: 'PAUSE', which: { ref: 'MATCHING' }, where: { types: ['ALLOCATION'] } })).toMatchObject({ ok: true }); expect(readGuardianCall({ op: 'CREATE', guardians: [{ type: 'ALLOCATION' }] })).toMatchObject({ ok: false });
    const value = settings(); expect(whole({ threshold: { value: '3', unit: 'POINTS' } })).toMatchObject({ scope: value.scope, schedule: value.schedule, expression: { root: { metric: 'ALLOCATION_DRIFT', value: '3' } } }); expect(whole({ mode: 'NOTIFY' })).toMatchObject({ mode: 'NOTIFY', recipe: null, schedule: value.schedule });
    for (const set of [{ sustainedMinutes: 60 }, { during: { weekdays: [1] } }, { conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '70' }] }] as never[]) expect(whole(set), JSON.stringify(set)).toBeNull();
  });
  it('says that it looks on its own days when it is asked for an interval', () => {
    const asked = edited({ checkEveryMinutes: 60 } as never); if (asked.ok) throw new Error('taken'); expect(asked.missing[0]).toMatchObject({ code: 'TIME', metric: 'ALLOCATION_DRIFT' });
    expect(guardianLacks(asked.missing[0]!, { checkEveryMinutes: 60 }, 'EN')).toContain('on the days of its schedule');
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): a condition while it is written: nothing of a stored one is lost, nothing missing is filled in, and no step leaves the limits. */
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { EXPRESSION_LIMITS, expressionText, METRICS, nodesOf, parseExpression, type ConditionNode, type Expression } from '../automations/expression';
import type { RuleView } from '../automations/views';
import { portuguese } from '../i18n/pt';
import { addCards, addHold, addNot, changeCard, checkDraft, draftOf, draftSentence, expressionTokens, fits, holdingChoices, idMaker, marketLabel, METRIC_GROUPS, moveCard, newPredicate, positionChoices, positionStates, readableRule, removeModifier,
  ruleCondition, ruleConditionText, setCore, setHold, signedMetric, sourcesOf, startingPredicate, subjectKind, unreadPart, unwrap, withMetric, type DraftNode, type DraftPredicate } from './condition-draft';
import type { PortfolioSnapshot, SnapshotRow } from './portfolio-snapshot';

const NOW = Date.parse('2027-01-05T10:00:00Z'), TZ = 'America/Sao_Paulo', OWNER = { namespace: 'eip155', address: '0x' + 'a'.repeat(40) };
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', CBBTC = { network: 'base' as const, mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' };
const price = (id: string, asset: 'ETH' | 'BTC', value: string): ConditionNode => ({ op: 'IS', id, metric: 'PRICE', comparison: 'LT', value, subject: { asset } });
/** Every kind of node an expression has, in the order a person could have written it (or a chat proposed it). */
const WHOLE: Expression = { version: 1, checkEveryMinutes: 15, root: { op: 'OR', id: 'root', nodes: [
  { op: 'SUSTAINED', id: 'held', minutes: 45, node: { op: 'AND', id: 'both', nodes: [price('eth', 'ETH', '3000'), price('btc', 'BTC', '90000')] } },
  { op: 'NOT', id: 'never', node: { op: 'SUSTAINED', id: 'long', minutes: 30, node: { op: 'IS', id: 'gap', metric: 'APY_DIFFERENCE', comparison: 'GTE', value: '1.5', subject: { kind: 'BEST_EXECUTABLE', asset: 'USDC', networks: ['base'],
    except: `aave-v3:base:${USDC}` }, right: { kind: 'MARKET', id: `aave-v3:base:${USDC}` } } } },
  { op: 'IS', id: 'fall', metric: 'PRICE_CHANGE', comparison: 'LTE', value: '-5', subject: { asset: 'TOKEN', token: CBBTC }, reference: '90000' },
  { op: 'IS', id: 'own', metric: 'BALANCE', comparison: 'GT', value: '10', subject: { network: 'base', address: USDC, symbol: 'USDC', decimals: 6 } },
  { op: 'IS', id: 'safe', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.5', subject: { protocol: 'Aave V3', network: 'base', positionId: 'eip155:8453:Aave V3' } },
  { op: 'DURING', id: 'office', weekdays: [1, 2], from: '09:00', to: '24:00' }] } };

describe('a stored condition as a draft', () => {
  it('gives back exactly the same expression, whatever it holds: opening one to edit it loses nothing', () => {
    expect(parseExpression(WHOLE)).toEqual(WHOLE);
    const check = checkDraft(draftOf(WHOLE.root), WHOLE.checkEveryMinutes, TZ, NOW);
    expect(check).toEqual({ ok: true, expression: WHOLE });
    expect(draftSentence(draftOf(WHOLE.root), 15, 'EN', TZ)).toEqual({ text: expressionText(WHOLE, 'EN', TZ), complete: true });
    expect(draftSentence(draftOf(WHOLE.root), 15, 'PT', TZ)).toEqual({ text: expressionText(WHOLE, 'PT', TZ), complete: true });
  });
  it('keeps every other part when one is changed, moved or said not to be so', () => {
    const root = draftOf(WHOLE.root), edited = checkDraft(setCore<DraftPredicate>(root, 'eth', p => ({ ...p, value: '2500' })), 15, TZ, NOW);
    expect(edited.ok && nodesOf(edited.expression.root).filter(node => !isDeepStrictEqual(node, nodesOf(WHOLE.root).find(old => old.id === node.id))).map(node => node.id)).toEqual(['root', 'held', 'both', 'eth']);
    const moved = moveCard(root, 'both', 1);
    expect(unwrap(moved).core).toMatchObject({ nodes: [{ id: 'never' }, { id: 'held' }, { id: 'fall' }, { id: 'own' }, { id: 'safe' }, { id: 'office' }] });
    expect(moveCard(root, 'both', -1)).toBe(root); expect(moveCard(root, 'office', 1)).toBe(root);
    expect(moveCard(root, 'btc', -1)).toMatchObject({ nodes: [{ id: 'held', node: { nodes: [{ id: 'btc' }, { id: 'eth' }] } }, {}, {}, {}, {}, {}] });
  });
});
describe('writing a condition', () => {
  it('turns one condition into "all of these", and a group left with one member back into it', () => {
    const one = newPredicate('c1'), two = addCards(one, null, [newPredicate('c2')]);
    expect(two).toMatchObject({ op: 'AND', id: 'g1', nodes: [{ id: 'c1' }, { id: 'c2' }] });
    expect(addCards(two, null, [newPredicate('c3')])).toMatchObject({ id: 'g1', nodes: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }] });
    expect(changeCard(two, 'c1', () => null)).toEqual(newPredicate('c2'));
    // The modifiers of the group stay on what is left of it.
    expect(changeCard(addNot(two, 'g1'), 'c2', () => null)).toMatchObject({ op: 'NOT', node: { id: 'c1' } });
    // "For a time" directly inside "for a time" is no condition: the group stays, and says that it needs another member.
    const nested = addHold(addCards(addHold(one, 'c1', '30'), null, [newPredicate('c2')]), 'g1', '60'), left = changeCard(nested, 'c2', () => null)!;
    expect(left).toMatchObject({ op: 'SUSTAINED', node: { op: 'AND', nodes: [{ op: 'SUSTAINED' }] } });
    const check = checkDraft(left, 15, TZ, NOW);
    expect(!check.ok && check.issues.get('g1')).toEqual({ text: 'A group needs at least two conditions. Add one, or remove the group.', field: 'part' });
  });
  it('says "not" of the condition inside the time it must hold, and takes either away without touching the other', () => {
    const p = { ...newPredicate('c1'), value: '3000' }, held = addNot(addHold(p, 'c1', '30'), 'c1');
    expect(held).toMatchObject({ op: 'SUSTAINED', minutes: '30', node: { op: 'NOT', node: { id: 'c1' } } });
    expect(addHold(addNot(p, 'c1'), 'c1', '30')).toEqual(held);
    const [hold, not] = unwrap(held).modifiers;
    expect(removeModifier(held, 'c1', not!.id)).toMatchObject({ op: 'SUSTAINED', node: { id: 'c1' } }); expect(removeModifier(held, 'c1', hold!.id)).toMatchObject({ op: 'NOT', node: { id: 'c1' } });
    expect(draftSentence(setHold(held, 'c1', hold!.id, '45'), 15, 'EN', TZ).text).toBe('(not (the ETH price is below $3,000)) at every check for 45 minutes');
  });
  it('never offers a step past the limits of an expression', () => {
    let root: DraftNode = newPredicate('c1');
    for (let n = 2; n <= EXPRESSION_LIMITS.predicates; n++) root = addCards(root, null, [newPredicate(idMaker(root)('c'))]);
    expect(fits(root)).toBe(true); expect(fits(addCards(root, null, [newPredicate('c9')]))).toBe(false);
    let deep: DraftNode = { op: 'AND', id: 'g1', nodes: [newPredicate('c1'), { op: 'OR', id: 'g2', nodes: [newPredicate('c2'), { op: 'AND', id: 'g3', nodes: [newPredicate('c3'), newPredicate('c4')] }] }] };
    expect(fits(deep)).toBe(true); deep = addNot(deep, 'c3'); expect(fits(deep)).toBe(false);
  });
  it('keeps what was chosen when the metric changes to one about the same thing, and never carries a number into another unit', () => {
    const p: DraftPredicate = { ...newPredicate('c1', 'PRICE', { asset: 'BTC' }), value: '90000', comparison: 'GT' };
    expect(withMetric(p, 'PRICE_CHANGE')).toMatchObject({ metric: 'PRICE_CHANGE', subject: { asset: 'BTC' }, comparison: 'GT', value: '' });
    const market = { kind: 'MARKET' as const, id: `aave-v3:base:${USDC}` }, apy: DraftPredicate = { ...newPredicate('c1', 'APY', market), value: '5' };
    expect(withMetric(apy, 'APY_BASE')).toMatchObject({ subject: market, value: '5' }); expect(withMetric(apy, 'TVL')).toMatchObject({ subject: market, value: '' });
    expect(withMetric({ ...apy, subject: { kind: 'BEST_EXECUTABLE', asset: 'USDC', networks: [], except: null } }, 'TVL').subject).toBeNull();
    expect(withMetric(p, 'BALANCE').subject).toBeNull(); expect(withMetric(p, 'IN_RANGE')).toMatchObject({ comparison: 'LT', value: '1' });
    // Every metric the engine knows has a place in the list and a kind of subject.
    expect(METRIC_GROUPS.flatMap(group => group.metrics).toSorted()).toEqual([...METRICS].toSorted());
    for (const metric of METRICS) expect(subjectKind(metric)).toBeTruthy();
  });
});
describe('what is still missing', () => {
  const issue = (p: Partial<DraftPredicate>, every = 15) => { const check = checkDraft({ ...newPredicate('c1'), ...p }, every, TZ, NOW); return check.ok ? null : check.issues.get('c1')?.text; };
  it('is said for each part, in words, and nothing is filled in for the person', () => {
    expect(issue({ value: '3000' })).toBeNull(); expect(issue({})).toBe('Enter a number.');
    for (const value of ['3,000', '3000.', '03000', 'abc', '1e3']) expect(issue({ value }), value).toBe('Write the number with a point for decimals and nothing between thousands, for example 1234.5.');
    expect(issue({ value: '0' })).toMatch(/^Check the numbers of the condition/); expect(issue({ value: '1.123456789' })).toMatch(/^Check the numbers/);
    expect(issue({ value: '1', subject: { asset: 'TOKEN', token: null } })).toBe('Choose the token.');
    expect(issue({ metric: 'PRICE_CHANGE', value: '-5' })).toBe('Enter the reference price.');
    expect(issue({ metric: 'APY', value: '5', subject: null })).toBe('Choose the market.'); expect(issue({ metric: 'APY', value: '5', subject: { kind: 'MARKET', id: '' } })).toBe('Choose the market.');
    expect(issue({ metric: 'BALANCE', value: '5', subject: null })).toBe('Choose the asset.'); expect(issue({ metric: 'LTV', value: '5', subject: null })).toBe('Choose the position.');
    expect(issue({ metric: 'NETWORK_ALLOCATION', value: '5', subject: null })).toBe('Choose the network.');
    expect(issue({ metric: 'PRICE_DIFFERENCE', value: '5', subject: { asset: 'ETH' }, right: { asset: 'ETH' } })).toBe('Choose two different sides to compare.');
    expect(issue({ metric: 'TVL_CHANGE', value: '5', days: '400', subject: { kind: 'MARKET', id: `aave-v3:base:${USDC}` } })).toBe('Enter a number of days from 1 to 365.');
  });
  it('names the field each problem is about, so no other field is marked wrong', () => {
    const field = (p: Partial<DraftPredicate>) => { const check = checkDraft({ ...newPredicate('c1'), ...p }, 15, TZ, NOW); return check.ok ? null : check.issues.get('c1')?.field; };
    expect(field({})).toBe('value'); expect(field({ value: '0' })).toBe('value'); expect(field({ metric: 'APY', value: '5', subject: null })).toBe('subject'); expect(field({ metric: 'PRICE_DIFFERENCE', value: '1', right: { asset: 'ETH' } })).toBe('subject');
    expect(field({ metric: 'PRICE_CHANGE', value: '-5', reference: '3,000' })).toBe('reference'); expect(field({ metric: 'PRICE_CHANGE', value: '-5', reference: '1.123456789' })).toBe('reference'); expect(field({ metric: 'PRICE_CHANGE', value: '-500', reference: '3000' })).toBe('value');
    expect(field({ metric: 'TVL_CHANGE', value: '5', days: '0', subject: { kind: 'MARKET', id: `aave-v3:base:${USDC}` } })).toBe('days');
  });
  it('covers a time too short to observe, a window no check meets, and a window alone', () => {
    const p = { ...newPredicate('c1'), value: '3000' }, held = checkDraft(addHold(p, 'c1', '10'), 15, TZ, NOW);
    expect(!held.ok && [...held.issues]).toEqual([['s1', { text: expect.stringMatching(/at least one check interval/), field: 'minutes' }]]);
    const window = (from: string, to: string): DraftNode => ({ op: 'DURING', id: 'w1', weekdays: [1], from, to }), at = (node: DraftNode, every: number) => { const check = checkDraft(addCards(p, null, [node]), every, TZ, NOW); return check.ok ? null : check.issues.get('w1')?.text; };
    expect(at(window('09:00', '18:00'), 15)).toBeNull(); expect(at(window('09:00', '09:00'), 15)).toMatch(/days and times/); expect(at(window('09:01', '09:03'), 1440)).toMatch(/No check falls inside/);
    expect(checkDraft(window('09:00', '18:00'), 15, TZ, NOW)).toMatchObject({ ok: false, message: 'Add at least one condition besides the days and times.' });
  });
  it('shows as "…" in the sentence, and a shortened address is not mistaken for a gap', () => {
    const root = addCards({ ...newPredicate('c1'), value: '3000' }, null, [newPredicate('c2', 'APY'), { op: 'DURING', id: 'w1', weekdays: [], from: '09:00', to: '18:00' }]);
    expect(draftSentence(root, 15, 'EN', TZ)).toEqual({ text: 'the ETH price is below $3,000 and … and …', complete: false });
    expect(draftSentence(addHold({ ...newPredicate('c1'), value: '3000' }, 'c1', ''), 15, 'PT', TZ)).toEqual({ text: 'o preço de ETH está abaixo de $3.000 em todas as verificações por …', complete: false });
    const token = draftSentence({ ...newPredicate('c1', 'PRICE', { asset: 'TOKEN', token: { ...CBBTC, symbol: null } }), value: '1' }, 15, 'EN', TZ);
    expect(token.text).toContain('…'); expect(token.complete).toBe(true);
  });
  it('says every one of its messages in Portuguese too', () => {
    const said = new Set<string>(), collect = (root: DraftNode, every = 15) => { const check = checkDraft(root, every, TZ, NOW); if (!check.ok) for (const text of [check.message, ...[...check.issues.values()].map(issue => issue.text)]) said.add(text); };
    for (const metric of METRICS) for (const value of ['', '1,5', '1']) for (const subject of [null, { asset: 'TOKEN', token: null } as const, { asset: 'ETH' } as const]) collect({ ...newPredicate('c1', metric, subject), value, days: value ? '7' : '0', right: { asset: 'ETH' } });
    collect({ op: 'DURING', id: 'w1', weekdays: [1], from: '09:00', to: '18:00' }); collect({ op: 'AND', id: 'g1', nodes: [newPredicate('c1')] });
    const foreign = checkDraft({ ...newPredicate('c1', 'NETWORK_ALLOCATION', { network: 'base' }), value: '1' }, 15, TZ, NOW, 'solana'); if (!foreign.ok) said.add(foreign.issues.get('c1')!.text);
    expect(said.size).toBeGreaterThan(10);
    for (const text of [...said, ...METRIC_GROUPS.map(group => group.label)]) expect(Object.hasOwn(portuguese, text), text).toBe(true);
  });
});
describe('a comparison of the owner’s wallet under a wallet of the other kind', () => {
  const position = { protocol: 'Aave V3', network: 'base', positionId: 'eip155:8453:Aave V3' }, holding = { network: 'base', address: USDC, symbol: 'USDC', decimals: 6 };
  const under = (p: DraftNode, namespace?: string) => { const check = checkDraft(p, 15, TZ, NOW, namespace); return check.ok ? 'ok' : [...check.issues].map(([id, issue]) => [id, issue.field, issue.text]); };
  const refused = [['c1', 'subject', 'The wallet this automation belongs to does not use that network. Choose something of this wallet, or remove this condition.']];
  it('is said on its card: it could never be read, so it is not carried over in silence', () => {
    for (const p of [{ ...newPredicate('c1', 'HEALTH_FACTOR', position), value: '1.5' }, { ...newPredicate('c1', 'NETWORK_ALLOCATION', { network: 'base' }), value: '10' }, { ...newPredicate('c1', 'BALANCE', holding), value: '1' }]) {
      expect(under(p, 'solana'), p.metric).toEqual(refused); expect(under(p, 'eip155'), p.metric).toBe('ok'); expect(under(p), p.metric).toBe('ok');
    }
    const sol = { ...newPredicate('c1', 'BALANCE_USD', { network: 'solana', address: null, symbol: 'SOL', decimals: 9 }), value: '1' }; expect(under(sol, 'eip155')).toEqual(refused); expect(under(sol, 'solana')).toBe('ok');
  });
  it('a price or a market of any network is no wallet’s, and stays', () => {
    expect(under({ ...newPredicate('c1', 'PRICE', { asset: 'TOKEN', token: CBBTC }), value: '1' }, 'solana')).toBe('ok');
    expect(under({ ...newPredicate('c1', 'APY', { kind: 'MARKET', id: `aave-v3:base:${USDC}` }), value: '5' }, 'solana')).toBe('ok'); expect(under({ ...newPredicate('c1', 'NET_USD'), value: '5' }, 'solana')).toBe('ok');
  });
});
describe('a new comparison', () => {
  it('starts with something this deployment reads', () => {
    const of = (observable: readonly string[], conditionMetrics: readonly string[], tokenPrices: object | null = null) => { const { metric, subject } = startingPredicate('c1', { observable, conditionMetrics, tokenPrices } as never); return [metric, subject]; };
    expect(of(['ETH', 'BTC'], ['PRICE', 'APY'])).toEqual(['PRICE', { asset: 'ETH' }]); expect(of(['BTC'], ['PRICE'])).toEqual(['PRICE', { asset: 'BTC' }]);
    expect(of([], ['PRICE'], { source: 'coingecko' })).toEqual(['PRICE', { asset: 'TOKEN', token: null }]); expect(of([], ['TVL', 'APY', 'HEALTH_FACTOR'])).toEqual(['APY', null]); expect(of([], ['IDLE_USD'])).toEqual(['IDLE_USD', { wallet: 'OWNER' }]);
  });
});
describe('where a comparison is read from, and which tokens it names', () => {
  it('names the source this deployment uses for it', () => {
    const capabilities = { priceSource: 'chainlink', referencePrices: ['SOL'], tokenPrices: { source: 'coingecko', maxAgeSeconds: 900, minCheckEveryMinutes: 5 } } as const, of = (p: Partial<DraftPredicate>) => sourcesOf({ ...newPredicate('c1'), ...p }, capabilities);
    expect(of({})).toEqual(['CHAINLINK']); expect(of({ subject: { asset: 'SOL' } })).toEqual(['COINGECKO']); expect(of({ metric: 'PRICE_DIFFERENCE', right: { asset: 'TOKEN', token: CBBTC } })).toEqual(['CHAINLINK', 'COINGECKO']);
    expect(of({ metric: 'APY', subject: { kind: 'MARKET', id: `aave-v3:base:${USDC}` } })).toEqual(['FLOFI_ONCHAIN']); expect(of({ metric: 'APY', subject: { kind: 'MARKET', id: 'defillama:00000000-0000-4000-8000-000000000001' } })).toEqual(['DEFILLAMA']);
    expect(of({ metric: 'NET_USD', subject: { wallet: 'OWNER' } })).toEqual(['FLOFI_PORTFOLIO']); expect(sourcesOf(newPredicate('c1'), { priceSource: 'fixture' })).toEqual(['FIXTURE']);
  });
  it('lists every exact token once, so the last look shows each whole address', () => { expect(expressionTokens(WHOLE).map(token => token.mint)).toEqual([CBBTC.mint, USDC]); });
  it('cuts a provider’s market name between characters, to what a condition keeps', () => {
    expect(marketLabel({ symbol: 'USDC', protocolName: 'Example Vaults' })).toBe('USDC · Example Vaults'); const long = marketLabel({ symbol: 'A'.repeat(36), protocolName: '😀😀' });
    expect(long).toBe(`${'A'.repeat(36)} ·`); expect(marketLabel({ symbol: 'A'.repeat(39), protocolName: '😀' }).isWellFormed()).toBe(true);
    expect(checkDraft({ ...newPredicate('c1', 'APY', { kind: 'MARKET', id: 'defillama:00000000-0000-4000-8000-000000000001', label: long }), value: '1' }, 15, TZ, NOW).ok).toBe(true);
  });
  it('marks the metrics whose number can be negative', () => { expect(METRICS.filter(signedMetric)).toEqual(expect.arrayContaining(['PRICE_CHANGE', 'NET_USD'])); expect(signedMetric('PRICE')).toBe(false); });
});
describe('the wallet that will own the automation, as choices', () => {
  const asset = (address: string | null, symbol: string, decimals: number) => ({ key: `base:${address ?? 'native'}`, group: symbol, address, symbol, name: null, decimals, logo: null });
  const row = (patch: Partial<SnapshotRow>): SnapshotRow => ({ wallet: 1, network: 'base', kind: 'LIQUID', protocol: null, positionId: null, asset: asset(USDC, 'USDC', 6), units: '1500000', price: null, valueUsd: null, unpriced: null, discovery: 'CATALOG', catalog: true, apyPercent: null, ...patch });
  const snapshot = { wallets: [{ namespace: 'eip155', address: '0x' + 'b'.repeat(40), verified: true, origin: 'CONNECTED' }, { namespace: 'eip155', address: '0x' + 'A'.repeat(40), verified: true, origin: 'ACCOUNT' }], rows: [
    row({}), row({ asset: asset(null, 'ETH', 18), units: '2000000000000000000' }), row({ asset: asset(CBBTC.mint, 'cbBTC', 8), units: null }), row({ wallet: 0, asset: asset('0x4200000000000000000000000000000000000006', 'WETH', 18) }),
    row({ asset: asset('0x' + '1'.repeat(40), 'FREE-MONEY', 18), unpriced: 'SUSPECTED_SPAM' }), row({ network: 'bitcoin', asset: asset(null, 'BTC', 8) }),
    row({ kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3' }), row({ kind: 'DEBT', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: asset('0x4200000000000000000000000000000000000006', 'WETH', 18) }),
    row({ kind: 'LIQUIDITY', protocol: 'Uniswap v3', positionId: 'eip155:8453:Uniswap v3:77' }), row({ wallet: 0, kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'eip155:1:Aave V3', network: 'ethereum' })] } as unknown as PortfolioSnapshot;
  it('offers only that wallet’s assets, by network and address, never spam or another wallet’s, and each network’s own coin', () => {
    const choices = holdingChoices(snapshot, OWNER);
    expect(choices.map(choice => [choice.subject.network, choice.subject.address, choice.subject.symbol, choice.balance])).toEqual([['base', USDC, 'USDC', '1.5'], ['base', null, 'ETH', '2'], ['base', CBBTC.mint, 'cbBTC', null],
      ['ethereum', null, 'ETH', null], ['arbitrum-one', null, 'ETH', null], ['robinhood', null, 'ETH', null]]);
    // Without a snapshot the coins can still be named; nothing is said to be held.
    expect(holdingChoices(null, { namespace: 'solana', address: 'x' })).toEqual([{ subject: { network: 'solana', address: null, symbol: 'SOL', decimals: 9 }, balance: null }]);
    for (const { subject } of choices) expect(checkDraft({ ...newPredicate('c1', 'BALANCE', subject), value: '1' }, 15, TZ, NOW).ok).toBe(true);
  });
  it('offers its positions for the metrics each one states', () => {
    const [aave, pool, ...rest] = positionChoices(snapshot, OWNER);
    expect(rest).toEqual([]); expect(aave).toMatchObject({ subject: { protocol: 'Aave V3', network: 'base', positionId: 'eip155:8453:Aave V3' }, assets: ['USDC', 'WETH'] });
    expect(['HEALTH_FACTOR', 'LTV', 'POSITION_APY', 'POSITION_USD', 'COLLECTABLE_FEES_USD'].map(metric => positionStates(aave!, metric as never))).toEqual([true, true, true, true, false]);
    expect(['HEALTH_FACTOR', 'POSITION_USD', 'COLLECTABLE_FEES_USD'].map(metric => positionStates(pool!, metric as never))).toEqual([false, true, true]);
  });
  it('a position with two deposits has no one APY to compare, and keeps every other figure', () => {
    const weth = asset('0x4200000000000000000000000000000000000006', 'WETH', 18), two = { ...snapshot, rows: [...snapshot.rows, row({ kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: weth })] } as unknown as PortfolioSnapshot;
    const [aave] = positionChoices(two, OWNER); expect(aave).toMatchObject({ supplied: 2, assets: ['USDC', 'WETH'] });
    expect(['HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE', 'POSITION_APY', 'POSITION_USD'].map(metric => positionStates(aave!, metric as never))).toEqual([true, true, true, false, true]);
  });
  it('a balance too small for six decimals is shown whole, never as 0', () => {
    const of = (units: string) => holdingChoices({ ...snapshot, rows: [row({ asset: asset(CBBTC.mint, 'cbBTC', 8), units })] } as unknown as PortfolioSnapshot, OWNER)[0]!.balance;
    expect(of('9')).toBe('0.00000009'); expect(of('123456789')).toBe('1.234567'); expect(of('0')).toBe('0');
  });
  it('knows which networks of that wallet were not read whole, and not another wallet’s', () => {
    const network = (patch: object) => ({ wallet: 1, network: 'base', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: null, code: null, ...patch }), scan = (patch: object) => ({ wallet: 1, network: 'base', protocol: 'Aave V3', status: 'COMPLETE', observedAt: null, ...patch });
    const of = (networks: object[], protocols: object[]) => { const read = { ...snapshot, coverage: { networks, protocols } } as unknown as PortfolioSnapshot; return [unreadPart(read, OWNER, 'ASSETS'), unreadPart(read, OWNER, 'POSITIONS')]; };
    const none = { networks: [], temporary: false }, base = { networks: ['base'], temporary: true };
    expect(of([network({})], [scan({})])).toEqual([none, none]); expect(of([network({})], [scan({ status: 'UNAVAILABLE', debtUnknown: true })])).toEqual([none, base]);
    expect(of([network({ status: 'UNAVAILABLE' })], [])).toEqual([base, base]); expect(of([network({ discovery: 'PARTIAL' })], [scan({})])).toEqual([base, none]);
    // Another wallet of the account, a network that is off, a market that does not exist there and a class of loans that is never searched are no gap of this one.
    expect(of([network({ wallet: 0, status: 'UNAVAILABLE' }), network({ status: 'NOT_ENABLED' }), network({ discovery: 'NOT_CONFIGURED' })], [scan({ wallet: 0, status: 'UNAVAILABLE' }), scan({ status: 'UNSUPPORTED' }), scan({ protocol: 'Kamino Lend', status: 'PARTIAL' })])).toEqual([none, none]);
    expect(of([network({})], [scan({ status: 'PARTIAL', debtUnknown: true })])[1]).toEqual(base); expect(of([network({})], [scan({ protocol: 'Uniswap v3', status: 'PARTIAL' })])[1]).toEqual(base);
    // A protocol this deployment has switched off is missing too, and reading again changes nothing.
    expect(of([network({})], [scan({ status: 'UNSUPPORTED', notServed: true })])[1]).toEqual({ networks: ['base'], temporary: false });
    expect(unreadPart({ ...snapshot, coverage: { networks: [], protocols: [] } } as unknown as PortfolioSnapshot, { namespace: 'solana', address: 'x' }, 'POSITIONS')).toEqual({ networks: ['solana'], temporary: true }); expect(unreadPart(null, OWNER, 'ASSETS')).toEqual(none);
  });
});
describe('a saved rule’s condition', () => {
  const rule = (expression: unknown, text?: { EN: string; PT: string }) => ({ expression, ...text ? { expressionText: text } : {}, timezone: TZ }) as RuleView;
  it('is read whole, or said to be from a newer FloFi, never cut to what this page knows', () => {
    expect(ruleCondition(rule(undefined))).toEqual({ kind: 'NONE' }); expect(ruleCondition(rule(WHOLE))).toEqual({ kind: 'READABLE', expression: WHOLE }); expect(ruleCondition(rule(null))).toEqual({ kind: 'NEWER' });
    // The API can already read a metric this page does not know: its own words are shown.
    const newer = { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'VOLATILITY', comparison: 'GT', value: '1', subject: {} } }, words = { EN: 'the volatility is above 1%', PT: 'a volatilidade está acima de 1%' };
    expect(ruleCondition(rule(newer))).toEqual({ kind: 'NEWER' }); expect(ruleConditionText(rule(newer, words), 'PT')).toBe('Se a volatilidade está acima de 1%');
    expect(ruleConditionText(rule(null), 'EN')).toBe('This condition needs a newer version of FloFi. It is not checked'); expect(ruleConditionText(rule(WHOLE), 'EN')).toBe(`If ${expressionText(WHOLE, 'EN', TZ)}`); expect(ruleConditionText(rule(undefined), 'EN')).toBe('');
    // Text written by the shared wording gets the same answer: a rule this page cannot read whole is a newer one, not half a sentence.
    expect(readableRule(rule(newer, words)).expression).toBeNull(); const kept = rule(WHOLE); expect(readableRule(kept)).toBe(kept);
  });
});

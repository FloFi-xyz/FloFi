// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-006 (P01, P04): the terms a person agrees to say all that is material of a plan, change when any of it does, and never turn what is not known into a cost of zero or a guarantee. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dappReviewContext } from '../engine/strategy-engine';
import { resetNetworkCatalogs } from './asset-catalogs';
import { authorizationTerms, changesOf, limitHolds, provenSpend, shownLimit, shownPlan, signaturesAtLeast, termsText, withChanges, type AuthorizationTerms, type PreparedTerms, type ShownPlan, type TermFee } from './authorization-terms';
import { parseLocalCommand } from './commands';
import { editorReducer } from './editor';
import { initialWorkflow } from './initial-workflow';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from './network-scope';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const context = dappReviewContext(), OWNER = '0x1111111111111111111111111111111111111111', PEDRO = '0x6666666666666666666666666666666666666666', ANA = '0x7777777777777777777777777777777777777777', WHO = { evm: OWNER, solana: '7YttLkHDoNj9wyDur5pM1ejNaAvT9X4eqaYcHQqtj2G5' };
const BASE_USDC = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', ARBITRUM_USDC = 'arbitrum-one:0xaf88d065e77c8cc2239327c5edb3a432268e5831';
/** 205 USDC of Arbitrum come to Base, and 500 leave Base for somebody, exactly. */
function plan(recipient = PEDRO, amount = '500', bridged = '205') {
  const steps = [`bridge ${bridged} USDC from Arbitrum One to Base via auto slippage 100 bps`, `send ${amount} USDC on Base to ${recipient}`].map(text => parseLocalCommand(text, initialWorkflow(), context, OWNER));
  const made = editorReducer({ workflow: initialWorkflow(), error: null }, { type: 'ADD_SEQUENCE', steps, source: 'CHAT', baseRevision: 0, exactLast: true } as never, context); expect(made.error).toBeNull(); return made.workflow;
}
const coin = (network: string, most: string | null = '2000000000000000', usd: string | null = '4000000'): TermFee => ({ way: 'NATIVE', asset: `${network}:native`, symbol: 'ETH', most, usd, asks: null });
const token = (asset: string, most: string): TermFee => ({ way: 'TOKEN', asset, symbol: 'USDC', most, usd: '300000', asks: null });
const SHOWN: ShownPlan = { brings: [{ expected: '204500000', least: '202400000' }, null], fees: [coin('arbitrum-one'), coin('base')], more: [0, 0], routes: '500000', cost: '8500000' };
const terms = (shown: ShownPlan | null = SHOWN, workflow = plan(), limit: { units: string; most: string } | null = null) => authorizationTerms(workflow, WHO, shown, limit)!;

describe('the terms of a plan', () => {
  it('say what leaves each balance at most, whom it reaches, what waits for what and how many times a wallet asks', () => {
    expect(terms()).toMatchObject({ wallets: { eip155: OWNER }, steps: [{ action: 'BRIDGE', network: 'arbitrum-one', to: 'base', spends: [{ asset: ARBITRUM_USDC, units: '205000000' }], brings: { asset: BASE_USDC, expected: '204500000', least: '202400000' }, recipient: null, uses: [] },
      { action: 'TRANSFER', network: 'base', to: null, spends: [{ asset: BASE_USDC, units: '500000000' }], exact: true, brings: null, recipient: PEDRO, uses: [0] }],
    // What the bridge is sure to bring does not leave the balance there: 500 less 202.4, and FloFi's 4 on top of the payment.
    budget: [{ asset: ARBITRUM_USDC, units: '205000000' }, { asset: BASE_USDC, units: '301600000' }], routes: { asset: BASE_USDC, units: '500000' }, cost: '8500000', walletAsks: 2 });
    expect(terms().wallets).not.toHaveProperty('solana');
  });
  it('count a fee a token pays as money that leaves that balance', () => {
    expect(terms({ ...SHOWN, fees: [coin('arbitrum-one'), token(BASE_USDC, '3120000')], more: [0, 1] })).toMatchObject({ budget: [{ units: '205000000' }, { asset: BASE_USDC, units: '304720000' }], walletAsks: 3 });
    // Of a balance that no step spends too.
    expect(terms({ ...SHOWN, fees: [token('arbitrum-one:0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9', '500000'), coin('base')] }).budget.map(item => item.asset)).toContain('arbitrum-one:0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9');
  });
  it('leave what nobody quoted unknown, and count on nothing of it', () => {
    const blind = terms(null); expect(blind.steps[0]!.brings).toMatchObject({ expected: null, least: null }); expect(blind.fees.map(fee => [fee.way, fee.most, fee.usd])).toEqual([['UNKNOWN', null, null], ['UNKNOWN', null, null]]); expect(blind).toMatchObject({ cost: null, routes: null });
    // With no minimum, all of the payment may have to come from the balance that is there.
    expect(blind.budget).toMatchObject([{ units: '205000000' }, { asset: BASE_USDC, units: '504000000' }]);
    // Figures of another plan are not this one's.
    expect(termsText(authorizationTerms(plan(), WHO, { ...SHOWN, brings: [null], fees: [coin('base')], more: [0] })!)).toBe(termsText(blind));
  });
  it('are of the wallets they name, and nobody agrees to them without one', () => {
    expect(authorizationTerms(plan(), { ...WHO, evm: null }, SHOWN)).toBeNull(); expect(authorizationTerms(initialWorkflow(), WHO, null)).toBeNull(); expect(authorizationTerms(plan(), { ...WHO, evm: OWNER.toUpperCase().replace('0X', '0x') }, SHOWN)!.wallets.eip155).toBe(OWNER);
  });
  it('change with every material part of the plan, and not with a name', () => {
    const same = termsText(terms()); expect(termsText(terms({ ...SHOWN }, plan()))).toBe(same); expect(termsText({ ...terms(), steps: terms().steps.map(step => ({ ...step, spends: step.spends.map(item => ({ ...item, symbol: 'FAKE' })) })) })).toBe(same);
    const other: readonly AuthorizationTerms[] = [terms(SHOWN, plan(ANA)), terms(SHOWN, plan(PEDRO, '501')), terms(SHOWN, plan(PEDRO, '500', '206')), terms({ ...SHOWN, brings: [{ expected: '204500000', least: '202300000' }, null] }), terms({ ...SHOWN, fees: [coin('arbitrum-one'), coin('base', '3000000000000000')] }),
      terms(SHOWN, plan(), { units: '520000000', most: '510000000' }), authorizationTerms(plan(), { ...WHO, evm: ANA }, SHOWN)!];
    expect(new Set([same, ...other.map(termsText)]).size).toBe(other.length + 1);
  });
  it('take figures a page sent only in their own form', () => {
    expect(shownPlan(SHOWN, 2)).toEqual(SHOWN); expect(shownLimit({ units: '5', most: '4', more: 1 })).toEqual({ units: '5', most: '4' });
    for (const bad of [null, 'x', { ...SHOWN, brings: [{ expected: '1', least: '2' }, null] }, { ...SHOWN, brings: [{ expected: '1', least: '0' }, null] }, { ...SHOWN, fees: [] }, { ...SHOWN, fees: [coin('base'), { ...coin('base'), way: 'FREE' }] }, { ...SHOWN, fees: [coin('base'), { ...coin('base'), asset: '<b>' }] }, { ...SHOWN, more: [0, 9] }, { ...SHOWN, routes: '-1' }, { ...SHOWN, cost: 1 }]) expect(shownPlan(bad, 2), JSON.stringify(bad)).toBeNull();
    expect(shownPlan(SHOWN, 3)).toBeNull(); for (const bad of [null, {}, { units: '0', most: '0' }, { units: '1.5', most: '1' }]) expect(shownLimit(bad)).toBeNull();
  });
  it('hold a limit only when every fee is known and it all fits', () => {
    const limit = { units: '510000000', most: '509000000' }; expect(limitHolds(terms())).toBe(true); expect(limitHolds(terms(SHOWN, plan(), limit))).toBe(true); expect(limitHolds(terms(SHOWN, plan(), { ...limit, most: '510000001' }))).toBe(false);
    expect(limitHolds(terms(null, plan(), limit))).toBe(false); expect(limitHolds(terms({ ...SHOWN, fees: [coin('arbitrum-one'), coin('base', null)] }, plan(), limit))).toBe(false);
  });
  it('BUILD-FLOFI-HARDENING-002 (P01): prove no limit with a figure below what they take of that very asset themselves', () => {
    const at = (most: string, shown = SHOWN) => limitHolds(terms(shown, plan(), { units: '510000000', most })), circle = { ...SHOWN, fees: [coin('arbitrum-one'), token(BASE_USDC, '3120000')] };
    // 500, and FloFi's 4 on top of them. A page that left either out is not believed.
    expect(provenSpend(terms(SHOWN, plan(), { units: '510000000', most: '1' }))).toBe(504_000_000n); expect([at('504000000'), at('503999999'), at('0')]).toEqual([true, false, false]);
    // So is a fee that the same token pays. One in the same token of another network, and gas, are not in it: nothing here says what they are worth.
    expect([at('507120000', circle), at('507119999', circle)]).toEqual([true, false]); expect(at('504000000', { ...SHOWN, fees: [token(ARBITRUM_USDC, '3120000'), coin('base')] })).toBe(true);
  });
  it('count a wallet once for steps in a row on one EVM network, and once for each on Solana', () => {
    const on = (...networks: string[]) => networks.map(network => ({ network, solana: network === 'solana' })); expect(signaturesAtLeast(on('base', 'base', 'arbitrum-one'))).toBe(2); expect(signaturesAtLeast(on('solana', 'solana', 'base'))).toBe(3); expect(signaturesAtLeast(on('base', 'base'), [1, 1])).toBe(2); expect(signaturesAtLeast(on('base', 'solana'), [1, 0])).toBe(3);
  });
});

describe('what is prepared, beside what was agreed', () => {
  const step = (index: number, more: Partial<PreparedTerms['steps'][number]> = {}) => ({ index, minimum: null, recipient: null, spend: null, ...more }), bridge = (least: string, asset = BASE_USDC) => ({ steps: [step(0, { minimum: { asset, units: least }, spend: { asset: ARBITRUM_USDC, units: '205000000' } })], fee: null });
  const fee = (index: number, asset: string, most: string, paid = true): PreparedTerms => ({ steps: [step(index)], fee: { asset, most, token: paid } });
  it('BUILD-FLOFI-HARDENING-002 (P01): is not what was agreed when FloFi takes more than its rate, or takes it from another asset', () => {
    const pay = (asset: string, units: string) => ({ steps: [step(1, { spend: { asset: BASE_USDC, units: '500000000' }, recipient: PEDRO })], fee: null, platform: [{ asset, units }] });
    expect(changesOf(terms(), pay(BASE_USDC, '4000000'))).toEqual([]); expect(changesOf(terms(), pay(BASE_USDC, '4000001'))).toBe('MISMATCH'); expect(changesOf(terms(), pay('base:native', '1'))).toBe('MISMATCH');
    // It is taken of both payments together: of 150 units it is 1, where each 75 alone rounds down to nothing.
    const two = { ...terms(), steps: [0, 1].map(() => ({ ...terms().steps[1]!, uses: [], spends: [{ ...terms().steps[1]!.spends[0]!, units: '75' }] })) }, both = (units: string): PreparedTerms => ({ steps: [step(0), step(1)], fee: null, platform: [{ asset: BASE_USDC, units }] }); expect(changesOf(two, both('1'))).toEqual([]); expect(changesOf(two, both('2'))).toBe('MISMATCH');
  });
  it('is agreed already when it is as good, and asked about when it brings less or nobody had said how much', () => {
    expect(changesOf(terms(), bridge('202400000'))).toEqual([]); expect(changesOf(terms(), bridge('203000000'))).toEqual([]);
    expect(changesOf(terms(), bridge('202399999'))).toEqual([{ step: 0, through: 0, kind: 'MINIMUM', agreed: '202400000', now: '202399999', asset: BASE_USDC, decimals: 6, symbol: 'USDC' }]); expect(changesOf(terms(null), bridge('203000000'))).toMatchObject([{ kind: 'MINIMUM', agreed: null, now: '203000000' }]);
  });
  it('is never agreed to when it is another asset, a larger amount, not the exact one, or somebody else', () => {
    const pays = (recipient: string, units = '500000000', asset = BASE_USDC): PreparedTerms => ({ steps: [step(1, { recipient, spend: { asset, units } })], fee: null }); expect(changesOf(terms(), pays(PEDRO))).toEqual([]);
    for (const other of [bridge('202400000', ARBITRUM_USDC), pays(ANA), pays(PEDRO, '500000001'), pays(PEDRO, '499999999'), pays(PEDRO, '500000000', ARBITRUM_USDC), { steps: [step(7)], fee: null }, { steps: [step(0, { spend: { asset: ARBITRUM_USDC, units: '205000001' } })], fee: null }]) expect(changesOf(terms(), other), JSON.stringify(other)).toBe('MISMATCH');
  });
  it('asks about a fee a token pays beyond what was set aside, or where the coin was to pay it', () => {
    const paid = terms({ ...SHOWN, fees: [coin('arbitrum-one'), token(BASE_USDC, '3000000')] }); expect(changesOf(paid, fee(1, BASE_USDC, '3000000'))).toEqual([]); expect(changesOf(paid, fee(1, BASE_USDC, '3000001'))).toMatchObject([{ step: 1, kind: 'FEE', agreed: '3000000', now: '3000001', symbol: 'USDC', decimals: 6 }]);
    expect(changesOf(terms(), fee(1, BASE_USDC, '1'))).toMatchObject([{ kind: 'FEE', agreed: null, now: '1' }]); expect(changesOf(terms(null), fee(1, BASE_USDC, '1'))).toMatchObject([{ kind: 'FEE', agreed: null }]);
    // The coin's fee was an estimate and the wallet shows it: it is a bound only inside a limit.
    const more = fee(1, 'base:native', '9000000000000000', false); expect(changesOf(terms(), more)).toEqual([]); expect(changesOf(terms(SHOWN, plan(), { units: '510000000', most: '509000000' }), more)).toMatchObject([{ kind: 'FEE', agreed: '2000000000000000', now: '9000000000000000', symbol: 'ETH', decimals: 18 }]);
  });
  it('is held to the new bound once it was agreed to, and to the others as before', () => {
    const [change] = changesOf(terms(), bridge('201000000')) as Exclude<ReturnType<typeof changesOf>, 'MISMATCH'>, now = withChanges(terms(), [change!, { step: 1, through: 1, kind: 'FEE', agreed: null, now: '500000', asset: BASE_USDC, decimals: 6, symbol: 'USDC' }]);
    expect(changesOf(now, bridge('201000000'))).toEqual([]); expect(changesOf(now, bridge('200999999'))).toHaveLength(1); expect(changesOf(now, { ...fee(1, BASE_USDC, '500000'), steps: [step(1)] })).toEqual([]); expect(now.fees[1]).toMatchObject({ way: 'TOKEN', asset: BASE_USDC, most: '500000' }); expect(now.fees[0]).toEqual(terms().fees[0]); expect(now.steps[1]).toEqual(terms().steps[1]);
  });
  it('is one fee for the whole group: what was agreed to replaces it, and is not added to what its other steps had', () => {
    const both = (most: string): PreparedTerms => ({ steps: [step(0, { minimum: { asset: BASE_USDC, units: '202400000' } }), step(1)], fee: { asset: BASE_USDC, most, token: true } }), paid = terms({ ...SHOWN, fees: [token(BASE_USDC, '500000'), token(BASE_USDC, '500000')] });
    expect(changesOf(paid, both('1000000'))).toEqual([]); const asked = changesOf(paid, both('1500000')); expect(asked).toMatchObject([{ step: 0, through: 1, kind: 'FEE', agreed: '1000000', now: '1500000' }]);
    const now = withChanges(paid, asked as Exclude<typeof asked, 'MISMATCH'>); expect(changesOf(now, both('1500000'))).toEqual([]); expect(changesOf(now, both('1500001'))).toMatchObject([{ agreed: '1500000' }]); expect(now.fees.map(item => item.most)).toEqual(['1500000', '0']);
  });
  it('is not what was agreed when it says no minimum where there was one, or pays its fee with something unknown; and names the token it is', () => {
    expect(changesOf(terms(), { steps: [step(0)], fee: null })).toBe('MISMATCH'); expect(changesOf(terms(null), { steps: [step(0)], fee: null })).toEqual([]); expect(changesOf(terms(), fee(1, 'base:0x9999999999999999999999999999999999999999', '1'))).toBe('MISMATCH');
    expect(changesOf(terms(), fee(1, 'solana:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', '700000'))).toMatchObject([{ kind: 'FEE', symbol: 'USDT', decimals: 6 }]);
  });
});

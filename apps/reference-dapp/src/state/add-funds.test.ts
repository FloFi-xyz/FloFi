// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: one purchase from the press to the payment page and back. The server's actions and the provider are doubles; the order of the steps and what is left after a failure are the product's. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrivyRamp } from '../ramp/privy-moonpay';
import { PRIVY_MOONPAY, rampProvider } from '../ramp/providers';
import type { RampProviderView, RampView } from '../ramp/views';

const f = vi.hoisted(() => ({ calls: [] as string[], codes: {} as Record<string, string>, rows: [] as unknown[] }));
vi.mock('../app/ramp-action', () => {
  const answer = (name: string, value: () => unknown) => async (...given: unknown[]) => { f.calls.push(`${name} ${JSON.stringify(given)}`); return f.codes[name] ? { ok: false, code: f.codes[name] } : { ok: true, value: value() }; };
  return { startRamp: answer('start', () => f.rows[0]), bindRamp: answer('bind', () => ({ ...f.rows[0] as object, state: 'AWAITING_PAYMENT', reference: 'ses-1' })), cancelRamp: answer('cancel', () => f.rows[0]), reportRamp: answer('report', () => f.rows[0]), rampOverview: answer('read', () => ({ providers: [], appId: null, wallets: [], operations: f.rows })) };
});
const { followDelay, followPurchases, giveUp, learnRamps, ramps, shownMoney, startPurchase, typedMoney, underWay } = await import('./add-funds');

const known = rampProvider(PRIVY_MOONPAY)!, base = known.routes[0]!, wallet = `0x${'1'.repeat(40)}`;
const provider = { id: known.id, name: known.name, fiat: known.fiat, methods: known.methods, routes: known.routes, test: false } as unknown as RampProviderView;
const view = (over: Partial<RampView> = {}): RampView => ({ id: `ramp_${'a'.repeat(26)}`, provider: known.id, test: false, fiat: 'BRL', amount: '500.00', method: 'PIX', route: base, wallet, state: 'CREATED', reference: null, received: null, tx: null, code: null, createdAt: '2027-01-02T12:00:00.000Z', updatedAt: '2027-01-02T12:00:00.000Z', ...over } as RampView);
const ramp = (over: Partial<PrivyRamp> = {}): PrivyRamp => ({ quote: async () => ({ status: 'AVAILABLE', paymentMethod: 'pix_instant_payment' }), session: async () => ({ url: 'https://buy.moonpay.com/?s=1', reference: 'ses-1' }), status: async () => null, ...over } as PrivyRamp);
const page = () => { const went: string[] = []; return { went, go: (url: string) => { went.push(url); }, close: () => { went.push('CLOSED'); } }; };
const asked = { provider, routeId: 'base-usdc', amount: '500', wallet }, names = () => f.calls.map(call => call.split(' ')[0]);
const buy = (own: PrivyRamp, at = page()) => startPurchase(own, asked, 'press-1', at, 'scope', 'https://flofi.invalid/app/dashboard').then(done => ({ done, at, code: null as string | null }), (cause: Error) => ({ done: null, at, code: cause.message }));
beforeEach(() => { f.calls = []; f.codes = {}; f.rows = [view()]; });

describe('typed money', () => {
  it('is read as the page’s language writes it, and never as the other one’s', () => {
    for (const [text, language, amount] of [['500', 'PT', '500'], ['1.000', 'PT', '1000'], ['1.000,50', 'PT', '1000.50'], ['R$ 50,5', 'PT', '50.50'], ['1,000.50', 'EN', '1000.50'], ['0500', 'PT', '500'], ['10.50', 'PT', '10.50'], ['10,5', 'EN', '10.50']] as const) expect(typedMoney(text, language), text).toBe(amount);
    for (const [text, language] of [['1,000', 'PT'], ['1.000', 'EN'], ['0', 'PT'], ['0,00', 'PT'], ['-5', 'PT'], ['1.00.', 'PT'], ['5e3', 'PT'], ['', 'PT'], ['1,2,3', 'PT']] as const) expect(typedMoney(text, language), text).toBeNull();
    expect(typedMoney(shownMoney('1000.50', 'PT'), 'PT')).toBe('1000.50');
  });
});
describe('a purchase', () => {
  it('is written down before the provider opens it, and its reference is kept before the page is', async () => {
    const { done, at } = await buy(ramp()); expect(names()).toEqual(['start', 'bind']); expect(at.went).toEqual(['https://buy.moonpay.com/?s=1']); expect(done!.view).toMatchObject({ state: 'AWAITING_PAYMENT', reference: 'ses-1' });
    expect(f.calls[0]).toContain(JSON.stringify({ provider: known.id, fiat: 'BRL', amount: '500', method: 'PIX', route: 'base-usdc', wallet }));
  });
  it('is not started at all when the provider has no PIX for it, or does not answer', async () => {
    for (const [quote, code] of [[async () => ({ status: 'NOT_OFFERED' }), 'RAMP_METHOD_NOT_OFFERED'], [async () => { throw new Error('down'); }, 'RAMP_QUOTE_UNAVAILABLE'], [async () => { throw new Error('RAMP_SIGN_IN_REQUIRED'); }, 'RAMP_SIGN_IN_REQUIRED']] as const) { f.calls = []; const got = await buy(ramp({ quote } as unknown as Partial<PrivyRamp>)); expect(got.code).toBe(code); expect(got.at.went).toEqual(['CLOSED']); expect(names()).toEqual([]); }
  });
  it('that could not be opened or kept leaves no window and nothing under way', async () => {
    const failed = await buy(ramp({ session: async () => { throw new Error('boom https://secret'); } })); expect(failed.code).toBe('RAMP_UNAVAILABLE'); expect(failed.at.went).toEqual(['CLOSED']); expect(names()).toEqual(['start', 'cancel']);
    f.calls = []; f.codes = { bind: 'RAMP_REFERENCE_TAKEN' }; const unkept = await buy(ramp()); expect(unkept.code).toBe('RAMP_REFERENCE_TAKEN'); expect(unkept.at.went).toEqual(['CLOSED']); expect(names()).toEqual(['start', 'bind', 'cancel']);
    f.calls = []; f.codes = { start: 'RAMP_ALREADY_OPEN' }; const second = await buy(ramp()); expect(second.code).toBe('RAMP_ALREADY_OPEN'); expect(names()).toEqual(['start']);
  });
});
describe('following it', () => {
  const waiting = view({ state: 'AWAITING_PAYMENT', reference: 'ses-1' });
  it('asks the provider only of what is not paid yet, and reports only what is new', async () => {
    const status = vi.fn(async () => ({ signal: 'AWAITING_PAYMENT' as const, transaction: null })); await followPurchases(ramp({ status }), [waiting, view({ id: 'x', state: 'PAID', reference: 'ses-2' }), view({ id: 'y', state: 'CREATED' })], 'scope'); expect(status).toHaveBeenCalledTimes(1); expect(names()).toEqual(['read']);
    f.calls = []; await followPurchases(ramp({ status: async () => ({ signal: 'PAID', transaction: null }) }), [waiting], 'scope'); expect(names()).toEqual(['report', 'read']);
    f.calls = []; await followPurchases(ramp({ status: async () => { throw new Error('down'); } }), [waiting], 'scope'); expect(names()).toEqual(['read']);
  });
  it('knows that funds arrived once, whoever read it, and only when the server found them', () => {
    const known = (over: Partial<RampView>) => learnRamps('scope', { overview: { providers: [], appId: null, wallets: [], operations: [view({ reference: 'ses-1', ...over })] } });
    known({ state: 'DELIVERED' }); expect(ramps('scope').arrived).toBeNull(); known({ state: 'AWAITING_PAYMENT' }); known({ state: 'PAID' }); expect(ramps('scope').arrived).toBeNull();
    known({ state: 'DELIVERED', received: '88000000' }); expect(ramps('scope').arrived).toMatchObject({ received: '88000000' }); learnRamps('scope', { arrived: null }); known({ state: 'DELIVERED' }); expect(ramps('scope').arrived).toBeNull(); expect(ramps('another').overview).toBeNull();
  });
  it('asks again about one that ended unpaid only when told to, and not for ever', async () => {
    vi.useFakeTimers(); vi.setSystemTime(Date.parse('2027-01-03T12:00:00Z')); const status = vi.fn(async () => ({ signal: 'PAID' as const, transaction: null })), ended = [view({ state: 'EXPIRED', reference: 'ses-1' }), view({ id: 'c', state: 'CANCELLED', reference: 'ses-2' }), view({ id: 'n', state: 'CANCELLED' }), view({ id: 'f', state: 'FAILED', reference: 'ses-3' }), view({ id: 'p', state: 'PAID', code: 'RAMP_DELIVERY_NOT_SEEN', reference: 'ses-4' })];
    try { await followPurchases(ramp({ status }), ended, 'scope'); expect(status).not.toHaveBeenCalled(); await followPurchases(ramp({ status }), ended, 'scope', true); expect(status).toHaveBeenCalledTimes(4); expect(names().filter(name => name === 'report')).toHaveLength(3);
      vi.setSystemTime(Date.parse('2027-01-20T12:00:00Z')); await followPurchases(ramp({ status }), ended, 'scope', true); expect(status).toHaveBeenCalledTimes(4); } finally { vi.useRealTimers(); }
  });
  it('cancels only after the provider was asked, and never what was paid meanwhile', async () => {
    const open = { providers: [], appId: 'app', wallets: [], operations: [waiting] } as never; learnRamps('scope', { overview: open }); f.rows = [waiting]; await giveUp(ramp(), waiting, 'scope'); expect(names()).toEqual(['read', 'cancel']);
    f.calls = []; learnRamps('scope', { overview: open }); f.rows = [view({ state: 'PAID', reference: 'ses-1' })]; await giveUp(ramp({ status: async () => ({ signal: 'PAID', transaction: null }) }), waiting, 'scope'); expect(names()).toEqual(['report', 'read']); expect(ramps('scope').overview!.operations[0]!.state).toBe('PAID');
  });
  it('looks often only while somebody is paying, and stops when it is over', () => {
    expect([0, 23, 24, 60].map(followDelay)).toEqual([5_000, 5_000, 15_000, 60_000]);
    for (const [state, over, yes] of [['AWAITING_PAYMENT', {}, true], ['PROCESSING', {}, true], ['PAID', {}, true], ['PAID', { code: 'RAMP_DELIVERY_NOT_SEEN' }, false], ['PAID', { test: true }, false], ['DELIVERED', {}, false], ['EXPIRED', {}, false], ['CANCELLED', {}, false], ['REFUNDED', {}, false], ['CREATED', {}, false]] as const) expect(underWay(view({ state, ...over } as Partial<RampView>)), state).toBe(yes);
  });
});

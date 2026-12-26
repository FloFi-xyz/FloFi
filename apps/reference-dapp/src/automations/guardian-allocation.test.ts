// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P05, P09): a Guardian of an allocation: how it is stored, what one check of it reads, and when its owner is told again. Invented balances, added up by the real snapshot builder; no
 * database, no network.
 */
import { describe, expect, it, vi } from 'vitest';
import { FIXTURE_CBBTC, FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import type { SnapshotInput, SnapshotRowInput } from '../domain/portfolio-snapshot';
import type { TargetAllocation } from './allocation.ts';
import type { ReadSources } from './condition-observer.ts';
import { allocationGuardian } from './guardian-allocation.ts';
import { stepGuardian, unreadChecks } from './guardian-evaluator.ts';
import { GRD } from './guardian-evaluator.test-harness.ts';
import { allocationSwapsOf, guardianPreset, readGuardian, type Guardian, type GuardianOwner, type GuardianScope } from './guardian.ts';

const NOW = new Date('2026-10-08T12:00:00Z'), MIX: TargetAllocation = [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 3_000 }, { coin: 'SOL', bps: 2_000 }];
const base = fixtureInput(), own = (at: number): GuardianOwner => { const { namespace, address } = base.wallets[at]!; return { namespace: namespace as GuardianOwner['namespace'], address }; };
const EVM = own(0), SOLANA = own(1);
const portfolio = (wallets: readonly GuardianOwner[] = [EVM, SOLANA], over: Partial<Extract<GuardianScope, { kind: 'PORTFOLIO' }>> = {}): GuardianScope => ({ kind: 'PORTFOLIO', wallets, target: MIX, only: false, ...over });
const allocation = (over: Partial<Guardian> = {}): Guardian => ({ version: 1, id: GRD, account: null, type: 'ALLOCATION', ...guardianPreset('ALLOCATION'), mode: 'PREPARE', scope: portfolio(), recipe: { kind: 'ALLOCATE', slippageBps: 50 },
  schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [1] }, ...over });
const code = (value: unknown) => { const read = readGuardian(value); return read.ok ? null : read.code; };

describe('a stored Guardian of an allocation', () => {
  it('is read back exactly, its wallets in one order and one spelling', () => {
    const read = readGuardian(JSON.parse(JSON.stringify(allocation({ scope: portfolio([SOLANA, { ...EVM, address: EVM.address.toUpperCase().replace('0X', '0x') }]) })))) as { ok: true; guardian: Guardian };
    expect(read).toMatchObject({ ok: true, guardian: { scope: { wallets: [{ ...EVM, address: EVM.address.toLowerCase() }, SOLANA], target: MIX, only: false }, schedule: { frequency: 'MONTHLY', monthDays: [1] } } });
    expect(readGuardian(read.guardian)).toEqual(read);
  });
  it('has a target of exactly 100%, wallets of its own, a schedule, and one question: how far it is', () => {
    expect(code(allocation({ schedule: undefined as never }))).not.toBeNull();
    expect(code(allocation({ schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [32] } }))).toBe('AUTOMATION_SCHEDULE_INVALID');
    for (const scope of [portfolio([]), portfolio([EVM, EVM]), portfolio([EVM], { target: [{ coin: 'BTC', bps: 9_999 }] }), { kind: 'WALLET', networks: [], protocols: [], assets: [] }]) expect(code(allocation({ scope: scope as GuardianScope }))).toBe('GUARDIAN_SCOPE_INVALID');
    expect(code(allocation({ scope: { ...portfolio(), extra: 1 } as never }))).toBe('GUARDIAN_INVALID');
    const is = (metric: string, comparison: string, value = '5') => allocation({ expression: { version: 1, checkEveryMinutes: 1_440, root: { op: 'IS', id: 'c1', metric, comparison, value } } as never });
    expect(code(is('ALLOCATION_DRIFT', 'LT'))).toBe('GUARDIAN_CONDITION_INVALID'); expect(code(is('LTV', 'GT'))).not.toBeNull(); expect(code(is('ALLOCATION_DRIFT', 'GT', '0'))).not.toBeNull(); expect(code(is('ALLOCATION_DRIFT', 'GTE', '2.5'))).toBeNull();
    // No other Guardian has a schedule, a portfolio or this figure.
    const loan = { version: 1, id: GRD, account: null, type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, recipe: null, ...guardianPreset('LENDING') };
    expect(code(loan)).toBeNull(); expect(code({ ...loan, schedule: allocation().schedule })).toBe('GUARDIAN_INVALID'); expect(code({ ...loan, scope: portfolio() })).toBe('GUARDIAN_SCOPE_INVALID');
  });
  it('reads the swaps a person pressed as data: exact units of assets of one network, each sold once', () => {
    const swap = { sell: `base:${FIXTURE_USDC}`, buy: 'base:native', units: '1000000' };
    expect(allocationSwapsOf([swap], 'base')).toEqual([swap]);
    for (const wrong of [[], null, [{ ...swap, units: '0' }], [{ ...swap, units: '1.5' }], [{ ...swap, units: '-1' }], [{ ...swap, buy: swap.sell }], [{ ...swap, buy: 'ethereum:native' }], [{ ...swap, to: '0x' }], [swap, swap], Array.from({ length: 9 }, () => swap)]) expect(allocationSwapsOf(wrong, 'base'), JSON.stringify(wrong)).toBeNull();
  });
});

const usdc = (units: string, more: Partial<SnapshotRowInput> = {}) => fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units, usd: '1', group: 'USDC', ...more });
const cbBtc = (units: string) => fixtureRow({ symbol: 'cbBTC', address: FIXTURE_CBBTC, decimals: 8, units, usd: '100000' });
const sol = (units: string) => fixtureRow({ wallet: 0, network: 'solana', symbol: 'SOL', decimals: 9, units, usd: '200', group: 'SOL' });
/** Each wallet read by itself, as a check does: one that is asked for and not here did not answer. */
function sourcesOf(held: Readonly<Record<string, readonly SnapshotRowInput[] | string>>, more: Partial<SnapshotInput> = {}) {
  const snapshot = vi.fn(async ({ namespace, address }: { namespace: string; address: string }) => { const rows = held[namespace]!, wallet = base.wallets.find(item => item.namespace === namespace && item.address.toLowerCase() === address.toLowerCase())!;
    return typeof rows === 'string' ? { ok: false as const, code: rows } : { ok: true as const, snapshot: fixtureSnapshot({ wallets: [wallet], rows, protocols: [], risk: [], ...more }) }; });
  return { snapshot, sources: { snapshot } as unknown as ReadSources };
}
const observe = (sources: ReadSources, guardian = allocation()) => allocationGuardian({ owner: EVM, guardian, now: NOW }, sources);
const drift = (found: Awaited<ReturnType<typeof observe>>) => found.targets[0]?.readings.get('c1');

describe('one check of it', () => {
  it('measures all its wallets as one portfolio, and works out the swaps there would be', async () => {
    // $5,000 cbBTC and $3,000 USDC on Base, $2,000 SOL on Solana: ether is missing whole, and the dollars are there to buy it.
    const { snapshot, sources } = sourcesOf({ eip155: [cbBtc('5000000'), usdc('3000000000')], solana: [sol('10000000000')] }), found = await observe(sources);
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(found).toMatchObject({ scan: 'COMPLETE', code: null, targets: [{ state: 'OPEN', subject: { key: 'portfolio', network: 'portfolio', label: '50% BTC, 30% ETH, 20% SOL' } }] });
    expect(drift(found)).toMatchObject({ ok: true, value: '30', source: 'FLOFI_PORTFOLIO' });
    expect(found.swaps).toEqual([{ wallet: expect.objectContaining({ namespace: 'eip155' }), network: 'base', usd: '3000.00', label: 'USDC → ETH', swaps: [{ sell: `base:${FIXTURE_USDC}`, buy: 'base:native', units: '3000000000' }] }]);
  });
  it('knows nothing while any part of it is missing: no figure, no swap, and the reason', async () => {
    expect(await observe(sourcesOf({ eip155: [usdc('1000000')], solana: 'PORTFOLIO_UNAVAILABLE' }).sources)).toEqual({ scan: 'UNAVAILABLE', code: 'PORTFOLIO_UNAVAILABLE', targets: [] });
    expect(await observe(sourcesOf({ eip155: 'PORTFOLIO_BUSY', solana: [] }).sources)).toMatchObject({ scan: 'UNAVAILABLE', busy: true });
    const unpriced = await observe(sourcesOf({ eip155: [cbBtc('5000000'), fixtureRow({ symbol: 'WEIRD', address: `0x${'d'.repeat(40)}`, units: '7000000', unpriced: 'PRICES_UNAVAILABLE' })], solana: [sol('1')] }).sources);
    expect(unpriced).toMatchObject({ scan: 'PARTIAL', code: 'PORTFOLIO_PARTIAL', swaps: [] }); expect(drift(unpriced)).toMatchObject({ ok: false, code: 'PORTFOLIO_PARTIAL' });
    // Anyone can send a token nobody prices: it silences nothing.
    const sent = await observe(sourcesOf({ eip155: [usdc('8000000000'), fixtureRow({ symbol: 'GIFT', address: `0x${'e'.repeat(40)}`, units: '1', catalog: false, discovery: 'INDEXER', unpriced: 'NO_PRICE' })], solana: [sol('10000000000')] }).sources); expect(sent).toMatchObject({ scan: 'COMPLETE', code: null }); expect(drift(sent)).toMatchObject({ ok: true });
    const off = await observe(sourcesOf({ eip155: [cbBtc('5000000')], solana: [sol('1')] }, { networks: base.networks.map(item => item.network === 'ethereum' ? { ...item, status: 'UNAVAILABLE', discovery: 'UNAVAILABLE' } : item) }).sources);
    expect(drift(off)).toMatchObject({ ok: false, code: 'PORTFOLIO_NETWORK_UNAVAILABLE' });
  });
  it('has no difference to tell of empty wallets, and that is an answer and not a gap', async () => {
    const found = await observe(sourcesOf({ eip155: [], solana: [] }).sources), step = stepGuardian(allocation(), found, { epoch: 0, armed: true } as never, { version: 1, now: NOW, timezone: 'UTC' })!;
    expect(drift(found)).toMatchObject({ ok: false, code: 'ALLOCATION_EMPTY' }); expect(step.crossed).toEqual([]); expect(unreadChecks(step.state)).toBe(0);
  });
});

describe('when its owner is told', () => {
  const DAY = 86_400_000, at = (days: number) => new Date(NOW.getTime() + days * DAY);
  const seen = async (away: boolean) => observe(sourcesOf({ eip155: away ? [usdc('8000000000')] : [cbBtc('5000000'), fixtureRow({ symbol: 'ETH', decimals: 18, units: '750000000000000000', usd: '4000', group: 'ETH' })], solana: [sol('10000000000')] }).sources);
  const step = (found: Awaited<ReturnType<typeof seen>>, state: unknown, day: number, guardian = allocation()) => stepGuardian(guardian, found, state as never, { version: 1, now: at(day), timezone: 'UTC' })!;
  it('once for each run that finds it away, and never twice while the alert of the last one is open', async () => {
    const away = await seen(true), first = step(away, { epoch: 0, armed: true }, 0), same = step(away, first.state, 0.05), next = step(away, same.state, 30);
    expect(first.crossed).toHaveLength(1); expect(same.crossed).toEqual([]); expect(next.crossed).toHaveLength(1);
    // The new alert takes the place of the one before, which lapsed: there is never more than one proposal to act on, and nothing was liquidated.
    expect(next.lapsed).toHaveLength(1); expect([next.replaced, next.ended]).toEqual([[], []]);
    // A Guardian without a schedule is told of the same thing once, however long it lasts.
    const { schedule: _none, ...always } = allocation(); void _none; const steady = step(away, { epoch: 0, armed: true }, 0, always as Guardian);
    expect(step(away, steady.state, 30, always as Guardian).crossed).toEqual([]);
  });
  it('and not at all once it is back inside what they accept', async () => {
    const first = step(await seen(true), { epoch: 0, armed: true }, 0), back = step(await seen(false), first.state, 30);
    expect(back.crossed).toEqual([]); expect(back.cleared).toHaveLength(1);
  });
  it('a check that read nothing changes nothing', async () => {
    const first = step(await seen(true), { epoch: 0, armed: true }, 0), blind = step({ scan: 'UNAVAILABLE', code: 'PORTFOLIO_UNAVAILABLE', targets: [] }, first.state, 30);
    expect([blind.crossed, blind.cleared, blind.ended]).toEqual([[], [], []]); expect(unreadChecks(blind.state)).toBe(1);
  });
});

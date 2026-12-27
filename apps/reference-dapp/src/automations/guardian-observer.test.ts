// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: what a Guardian of loans, pools and fees reads of its own wallet (every position, rate and price invented; the shapes are the real contracts). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PortfolioSnapshot, PortfolioSnapshotResult, SnapshotProtocolCoverage, SnapshotRisk, SnapshotRow } from '../domain/portfolio-snapshot.ts';
import type { YieldMarket, YieldMarketsResult, YieldReadPort } from '../domain/yield-market.ts';
import { OWNER_A, OWNER_B } from './automation.test-harness.ts';
import { createConditionObserver, createReadSources, MAX_AGE_MS, MEMO_MS, type ConditionObserverDeps, type PortfolioReader } from './condition-observer.ts';
import { evaluateExpression, type Reading } from './expression.ts';
import { balance } from './expression.test-harness.ts';
import { targetKey, targetMark, type Guardian, type GuardianExpression, type GuardianMetric, type GuardianObserved, type GuardianPredicate, type GuardianType } from './guardian.ts';
import { followedMarks, stepGuardian } from './guardian-evaluator.ts';
import { createGuardianObserver, impermanentLoss, poolRate, rangeDistance } from './guardian-observer.ts';
import type { TokenPriceSource } from './market-source.ts';
import { OFF_SOURCE, type PriceSource } from './price-source.ts';
import { INITIAL_TRIGGER_STATE, marketTokenKey } from './trigger.ts';

const NOW = new Date('2026-10-08T10:00:00.000Z'), later = (ms: number) => new Date(NOW.getTime() + ms), ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString(), SCANNED = ago(20_000);
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', WETH = '0x4200000000000000000000000000000000000006', SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
type Wallet = { readonly namespace: string; readonly address: string };
const MINT_WITHOUT_PRICE = 'NoPriceTestMint1111111111111111111111111111';
const SOL: Wallet = { namespace: 'solana', address: '7EYnhQoR9YM3N7UoaKRoA44Uy8JeaZV3qyouov87awMs' };
type Row = Partial<Omit<SnapshotRow, 'asset'>> & { readonly symbol?: string; readonly address?: string };
const row = ({ symbol = 'USDC', address = USDC, network = 'base', ...patch }: Row): SnapshotRow => ({ wallet: 0, network, kind: 'SUPPLIED', protocol: 'Aave V3',
  positionId: 'eip155:8453:Aave V3', units: '1000000', price: null, valueUsd: '1.00', unpriced: null,
  discovery: 'POSITION', catalog: true, apyPercent: null, ...patch, asset: { key: `${network}:${address}`, group: symbol, address, symbol, name: null, decimals: 6, logo: null } });
const scan = (protocol: string, network = 'base', patch: Partial<SnapshotProtocolCoverage> = {}): SnapshotProtocolCoverage => ({ wallet: 0, network, protocol, status: 'COMPLETE', observedAt: SCANNED, ...patch });
const risk = (positionId: string, patch: Partial<SnapshotRisk> = {}): SnapshotRisk => ({ wallet: 0, network: 'base', protocol: 'Aave V3', positionId, healthFactor: null, ltvBps: null, liquidationLtvBps: null, ...patch });
const snapshotOf = (rows: readonly SnapshotRow[], protocols: readonly SnapshotProtocolCoverage[], patch: Partial<PortfolioSnapshot> = {}, owner: Wallet = OWNER_A): PortfolioSnapshot => ({
  format: 'flofi.portfolio-snapshot.v1', observedAt: NOW.toISOString(), oldestObservedAt: SCANNED, wallets: [{ namespace: owner.namespace as 'eip155', address: owner.address, verified: true, origin: 'ACCOUNT' }],
  rows, parts: 'POSITIONS', totals: { grossUsd: null, walletUsd: null, defiUsd: null, debtUsd: null, netUsd: null, complete: false },
  allocation: { byNetwork: [], byAsset: [], byProtocol: [], byWallet: [] }, risk: [], coverage: { networks: [], protocols, unpricedCount: 0, suspectedSpamCount: 0, privateBalances: 'NOT_INCLUDED' }, mocked: false, ...patch });

const is = (metric: GuardianMetric, comparison: GuardianPredicate['comparison'] = 'GT', value = '1', more: Partial<GuardianPredicate> = {}): GuardianPredicate => ({ op: 'IS', id: metric, metric, comparison, value, ...more });
const every = (...leaves: GuardianPredicate[]): GuardianExpression => ({ version: 1, checkEveryMinutes: 15, root: leaves.length === 1 ? leaves[0]! : { op: 'AND', id: 'all', nodes: leaves } });
const WALLET: Guardian['scope'] = { kind: 'WALLET', networks: [], protocols: [], assets: [] }, wallet = (patch: Partial<Extract<Guardian['scope'], { kind: 'WALLET' }>>): Guardian['scope'] => ({ ...WALLET, ...patch }) as Guardian['scope'];
const position = (network: string, protocol: string, positionId: string): Guardian['scope'] => ({ kind: 'POSITION', network, protocol, positionId, asset: null });
const guardian = (type: GuardianType, scope: Guardian['scope'], ...leaves: GuardianPredicate[]): Guardian =>
  ({ version: 1, id: `grd_${'a'.repeat(26)}`, account: null, type, mode: 'NOTIFY', scope, expression: every(...leaves), cooldownMinutes: 0, recovery: false, recipe: null });
const observerOf = (deps: Partial<ConditionObserverDeps>) => {
  const own: ConditionObserverDeps = { price: OFF_SOURCE, tokens: null, ...deps }, sources = createReadSources(own);
  return { sources, guardians: createGuardianObserver({ ...own, sources }), rules: createConditionObserver(own, sources) };
};
const reads = (snapshot: PortfolioSnapshot | PortfolioSnapshotResult): PortfolioReader => async () => 'format' in snapshot ? { ok: true, snapshot } : snapshot;
const see = (snapshot: PortfolioSnapshot | PortfolioSnapshotResult, watched: Guardian, deps: Partial<ConditionObserverDeps> = {}, owner: Wallet = OWNER_A) =>
  observerOf({ portfolio: reads(snapshot), ...deps }).guardians.observe({ owner, guardian: watched, now: NOW });
const said = (reading: Reading | undefined) => !reading ? 'MISSING' : reading.ok ? reading.unbounded ?? reading.value : reading.code;
/** Each target by its position id with what was read of it, in the order of the comparisons. */
const told = (seen: GuardianObserved) => Object.fromEntries(seen.targets.map(target => [target.subject.positionId, [...target.readings.values()].map(said)]));
/** The ones a Guardian that follows nothing yet would take on. */
const taken = (seen: GuardianObserved) => seen.targets.filter(target => !target.aside && !target.unvalued);
afterEach(() => { vi.useRealTimers(); });

const AAVE = 'eip155:8453:Aave V3', ARBITRUM = 'eip155:42161:Aave V3', KAMINO = `${SOLANA}:kamino-lend:KAMINO_OBLIGATION:Ob1`, VAULT = `${SOLANA}:jupiter-lend:JUPITER_VAULT:Va1`;
const EARN = `${SOLANA}:jupiter-lend:JUPITER_EARN:9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D`;
const eth = { symbol: 'WETH', address: WETH };
/** An Aave account with two deposits and two debts. */
const loan = [row({ ...eth, valueUsd: '3000.00', apyPercent: '1.5' }), row({ valueUsd: '1000.00', apyPercent: '4.3' }),
  row({ kind: 'DEBT', valueUsd: '1200.00', apyPercent: '5.12' }), row({ kind: 'DEBT', ...eth, valueUsd: '300.50', apyPercent: '2.75' })];
const loanRisk = risk(AAVE, { healthFactor: '1.8042', ltvBps: 3752, liquidationLtvBps: 8000 });
const evmScans = [scan('Aave V3'), scan('Aave V3', 'arbitrum-one'), scan('Uniswap V3'), scan('Aave V3', 'robinhood', { status: 'UNSUPPORTED', observedAt: null })];
const solana = (positionId: string, protocol: string, patch: Row) => row({ network: 'solana', protocol, positionId, ...patch });
const solanaScans = [scan('Orca Whirlpools', 'solana'), scan('Kamino Lend', 'solana'), scan('Jupiter Lend', 'solana')];

describe('what a deployment can offer', () => {
  it('is what it has a source for, of every type of Guardian', () => {
    const port = {} as YieldReadPort, price: PriceSource = { ...OFF_SOURCE, id: 'chainlink', assets: ['USDC'] };
    expect([...observerOf({}).guardians.metrics()]).toEqual([]);
    expect([...observerOf({ portfolio: reads(snapshotOf([], [])) }).guardians.metrics()]).toEqual(['HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE', 'COLLATERAL_USD', 'DEBT_USD', 'BORROW_APY', 'SUPPLY_APY',
      'IN_RANGE', 'RANGE_DISTANCE', 'POSITION_USD', 'POOL_TVL_USD', 'FEES_USD', 'EXPOSURE_USD', 'ALLOCATION_DRIFT']);
    const metrics = observerOf({ portfolio: reads(snapshotOf([], [])), yields: port, price }).guardians.metrics();
    for (const metric of ['MARKET_LIQUIDITY_USD', 'PEG_DEVIATION', 'BETTER_APY'] as const) expect(metrics).toContain(metric);
  });
  it('gives the other three types to their own reader, with the same shared reads', async () => {
    const answer: GuardianObserved = { scan: 'COMPLETE', code: null, targets: [] }, assets = vi.fn(async () => answer), own: ConditionObserverDeps = { price: OFF_SOURCE, tokens: null }, sources = createReadSources(own);
    const observer = createGuardianObserver({ ...own, sources, assets }), watched = guardian('STABLECOIN', WALLET, is('PEG_DEVIATION'));
    expect(await observer.observe({ owner: OWNER_A, guardian: watched, now: NOW })).toBe(answer);
    expect(assets).toHaveBeenCalledWith({ owner: OWNER_A, guardian: watched, now: NOW }, sources, expect.objectContaining({ price: OFF_SOURCE, tokens: null, commitments: null }));
    assets.mockRejectedValueOnce(new Error('https://key@host'));
    expect(await observer.observe({ owner: OWNER_A, guardian: watched, now: NOW })).toEqual({ scan: 'UNAVAILABLE', code: 'READING_FAILED', targets: [] });
  });
});

describe('loans', () => {
  it('watches every loan of the wallet, whatever order the snapshot lists them in, and a deposit that backs no debt only where a comparison is about deposits', async () => {
    const rows = [solana(KAMINO, 'Kamino Lend', { symbol: 'SOL' }), solana(KAMINO, 'Kamino Lend', { kind: 'DEBT' }), solana(EARN, 'Jupiter Lend', { collateral: false }),
      solana(VAULT, 'Jupiter Lend', { symbol: 'SOL' }), solana(VAULT, 'Jupiter Lend', { kind: 'DEBT', symbol: 'USDT' })];
    const at = { network: 'solana', protocol: 'Kamino Lend' }, risks = [risk(KAMINO, { ...at, ltvBps: 6_000, liquidationLtvBps: 7_500 }), risk(VAULT, { ...at, protocol: 'Jupiter Lend', ltvBps: 8_100, liquidationLtvBps: 8_000 })];
    const watched = guardian('LENDING', WALLET, is('LIQUIDATION_DISTANCE', 'LT', '20'), is('LTV'), is('HEALTH_FACTOR', 'LT', '1.5')), one = await see(snapshotOf(rows, solanaScans, { risk: risks }, SOL), watched, {}, SOL);
    expect(one).toMatchObject({ scan: 'COMPLETE', code: null });
    expect(taken(one).map(({ subject, state }) => [subject.label, subject.network, subject.protocol, state])).toEqual([['Jupiter Lend · SOL/USDT', 'solana', 'Jupiter Lend', 'OPEN'],
      ['Kamino Lend · SOL/USDC', 'solana', 'Kamino Lend', 'OPEN']]);
    // Past its limit the distance is negative; only Aave states a health factor, and nobody else's ratio is turned into one.
    expect(told({ ...one, targets: taken(one) })).toEqual({ [VAULT]: ['-1.25', '81', 'POSITION_RISK_NOT_STATED'], [KAMINO]: ['20', '60', 'POSITION_RISK_NOT_STATED'] });
    expect(one.targets[0]!.subject.key).toBe(targetKey(one.targets[0]!.subject));
    // The deposit is there, for a Guardian that already follows it: a loan its owner repaid.
    expect(one.targets.filter(target => target.aside).map(target => target.subject.positionId)).toEqual([EARN]);
    const other = await see(snapshotOf([...rows].reverse(), solanaScans, { risk: [...risks].reverse() }, SOL), watched, {}, SOL);
    expect(taken(other).map(target => target.subject.positionId)).toEqual([VAULT, KAMINO]);
    const about = async (leaf: GuardianPredicate) => taken(await see(snapshotOf(rows, solanaScans, { risk: risks }, SOL), guardian('LENDING', WALLET, leaf), {}, SOL)).map(target => target.subject.positionId);
    expect([await about(is('SUPPLY_APY')), await about(is('COLLATERAL_USD', 'LT', '1000'))]).toEqual([[EARN, VAULT, KAMINO], [VAULT, KAMINO]]);
  });
  it('reads each figure as its protocol states it, and sums exactly', async () => {
    const watched = guardian('LENDING', WALLET, is('HEALTH_FACTOR'), is('LTV'), is('LIQUIDATION_DISTANCE'), is('COLLATERAL_USD'));
    const seen = await see(snapshotOf(loan, evmScans, { risk: [loanRisk] }), watched), more = await see(snapshotOf(loan, evmScans, { risk: [loanRisk] }), guardian('LENDING', WALLET, is('DEBT_USD'), is('BORROW_APY'), is('SUPPLY_APY')));
    expect(told(seen)).toEqual({ [AAVE]: ['1.8042', '37.52', '53.1', '4000'] });
    // The dearest debt; and (3000 × 1.5 + 1000 × 4.3) ÷ 4000.
    expect(told(more)).toEqual({ [AAVE]: ['1500.5', '5.12', '2.2'] });
    expect(seen.targets[0]!.readings.get('HEALTH_FACTOR')).toEqual({ ok: true, value: '1.8042', observedAt: SCANNED, source: 'FLOFI_PORTFOLIO', evidence: 'PUBLIC_READ_ONLY' });
  });
  it('weighs deposits without rounding a rate across a threshold, keeps a negative one, and does not guess a missing one', async () => {
    const rate = async (...deposits: Row[]) => told(await see(snapshotOf(deposits.map(deposit => row({ units: '5', ...deposit })), evmScans), guardian('LENDING', WALLET, is('SUPPLY_APY'))))[AAVE]![0]!;
    // 5.000000001 is above 5 and stays above it; 4.9999999999 is not.
    const above = await rate({ valueUsd: '1.00', apyPercent: '5' }, { valueUsd: '0.01', apyPercent: '5.000000101' }), below = await rate({ valueUsd: '1.00', apyPercent: '5' }, { valueUsd: '0.01', apyPercent: '4.99999999' });
    expect([Number(above) > 5, Number(below) < 5]).toEqual([true, true]);
    expect(await rate({ valueUsd: '100.00', apyPercent: '-1.2' }, { valueUsd: '100.00', apyPercent: '0.2' })).toBe('-0.5');
    // A deposit paid its rewards into itself earns the whole rate. One deposit needs no value.
    expect(await rate({ apyPercent: '3.04', apyRewardedPercent: '5.12', valueUsd: null, unpriced: 'NO_PRICE' })).toBe('5.12');
    expect(await rate({ apyPercent: '3', valueUsd: '1.00' }, { apyPercent: null, valueUsd: '1.00' })).toBe('YIELD_NOT_STATED');
    expect(await rate({ apyPercent: '3', valueUsd: '1.00' }, { apyPercent: '4', valueUsd: null, unpriced: 'PRICES_UNAVAILABLE' })).toBe('PRICES_UNAVAILABLE');
    // What was withdrawn to nothing weighs nothing.
    expect(await rate({ apyPercent: '3', valueUsd: '1.00' }, { apyPercent: null, units: '0', valueUsd: '0.00' })).toBe('3');
    const debts = (...costs: (string | null)[]) => see(snapshotOf(costs.map(apyPercent => row({ kind: 'DEBT', apyPercent })), evmScans), guardian('LENDING', WALLET, is('BORROW_APY'))).then(told);
    expect([await debts('-0.24', '-1.5'), await debts('12', null)]).toEqual([{ [AAVE]: ['-0.24'] }, { [AAVE]: ['YIELD_NOT_STATED'] }]);
  });
  it('a loan that was repaid is safe, and its rate can clear a condition and never meet one', async () => {
    const free = snapshotOf(loan.slice(0, 2), evmScans), here = position('base', 'Aave V3', AAVE), ask = async (...leaves: GuardianPredicate[]) => (await see(free, guardian('LENDING', here, ...leaves))).targets[0]!.readings;
    const read = await ask(is('HEALTH_FACTOR', 'LT', '1.5'), is('LTV'), is('LIQUIDATION_DISTANCE'), is('DEBT_USD'));
    expect([...read.values()].map(said)).toEqual(['POSITION_NO_DEBT', '0', '100', '0']);
    const truth = async (leaf: GuardianPredicate) => evaluateExpression(every(leaf), await ask(leaf), { now: NOW.getTime(), timezone: 'UTC' }).truth;
    expect([await truth(is('HEALTH_FACTOR', 'LT', '1.5')), await truth(is('BORROW_APY', 'GT', '8'))]).toEqual(['FALSE', 'FALSE']);
    expect([await truth(is('BORROW_APY', 'LT', '3')), await truth(is('BORROW_APY', 'GTE', '2', { change: true }))]).toEqual(['UNKNOWN', 'UNKNOWN']);
    // Over the whole wallet it is no loan to take on any more, and one that is followed reads that it is safe: its alert ends as a recovery and not as a position that is gone.
    expect(await see(free, guardian('LENDING', WALLET, is('HEALTH_FACTOR', 'LT', '1.5')))).toMatchObject({ scan: 'COMPLETE', code: null, targets: [{ aside: true, state: 'OPEN' }] });
  });
  it('is worth what it owes, and a deposit without a debt what is in it: a free place goes to the largest', async () => {
    const at = { network: 'arbitrum-one', positionId: ARBITRUM }, worth = async (rows: readonly SnapshotRow[], scans = evmScans, more: Partial<PortfolioSnapshot> = {}) => Object.fromEntries((await see(snapshotOf(rows, scans, more), guardian('LENDING', WALLET, is('SUPPLY_APY')))).targets.map(target => [target.subject.positionId, target.worth ?? null]));
    expect(await worth([...loan, row({ ...at, valueUsd: '900.00' })])).toEqual({ [AAVE]: '1500.5', [ARBITRUM]: '900' });
    // A debt without a price, one that only its risk proves, and an account that was not read whole.
    expect(await worth([...loan, row({ kind: 'DEBT', valueUsd: null, unpriced: 'NO_PRICE' })])).toEqual({ [AAVE]: null });
    expect(await worth(loan.slice(0, 1), evmScans, { risk: [loanRisk] })).toEqual({ [AAVE]: null });
    expect(await worth(loan, [scan('Aave V3', 'base', { status: 'PARTIAL', debtUnknown: true })])).toEqual({ [AAVE]: null });
  });
  it('a deposit that backs no debt is not collateral, and one nobody could tell leaves the sum unknown', async () => {
    const backing = async (...rows: SnapshotRow[]) => told(await see(snapshotOf(rows, evmScans, { risk: [loanRisk] }), guardian('LENDING', WALLET, is('COLLATERAL_USD'))))[AAVE];
    expect(await backing(row({ valueUsd: '3000.00' }), row({ ...eth, valueUsd: '500.00', collateral: false }))).toEqual(['3000']);
    expect(await backing(row({ valueUsd: '3000.00' }), row({ ...eth, valueUsd: '500.00', collateral: null }))).toEqual(['POSITION_COLLATERAL_NOT_READ']);
  });
  it('a risk computed from prices past their age is unknown with its reason', async () => {
    const at = { network: 'solana', protocol: 'Kamino Lend' }, rows = [solana(KAMINO, 'Kamino Lend', {}), solana(KAMINO, 'Kamino Lend', { kind: 'DEBT', valueUsd: null, unpriced: 'NO_PRICE' })];
    const seen = await see(snapshotOf(rows, solanaScans, { risk: [risk(KAMINO, { ...at, unread: 'KAMINO_PRICES_STALE' })] }, SOL), guardian('LENDING', WALLET, is('LTV'), is('LIQUIDATION_DISTANCE', 'LT', '20'), is('DEBT_USD')), {}, SOL);
    expect(told(seen)).toEqual({ [KAMINO]: ['KAMINO_PRICES_STALE', 'KAMINO_PRICES_STALE', 'NO_PRICE'] });
  });
});

describe('one position', () => {
  const both = [...loan, row({ network: 'arbitrum-one', positionId: ARBITRUM, valueUsd: '9.00' }), row({ network: 'arbitrum-one', positionId: ARBITRUM, kind: 'DEBT', valueUsd: '5.00' })];
  it('is that one or nothing: never the same protocol on another network, never another id', async () => {
    const snapshot = snapshotOf(both, evmScans, { risk: [loanRisk] }), of = (network: string, protocol: string, id: string) => see(snapshot, guardian('LENDING', position(network, protocol, id), is('DEBT_USD')));
    expect(told(await of('base', 'Aave V3', AAVE))).toEqual({ [AAVE]: ['1500.5'] });
    expect(told(await of('arbitrum-one', 'Aave V3', ARBITRUM))).toEqual({ [ARBITRUM]: ['5'] });
    // Gone: its own scan was read whole and does not list it. The ones beside it are not offered in its place.
    for (const [network, id] of [['base', `${AAVE} `], ['base', ARBITRUM], ['arbitrum-one', AAVE]] as const) expect(await of(network, 'Aave V3', id), id).toEqual({ scan: 'COMPLETE', code: null, targets: [] });
    expect(await of('base', 'Uniswap V3', AAVE)).toMatchObject({ scan: 'UNAVAILABLE', targets: [] });
  });
  it('waits only for its own scan', async () => {
    const watched = guardian('LENDING', position('base', 'Aave V3', AAVE), is('DEBT_USD'));
    const down = (network: string) => evmScans.map(item => item.network === network && item.protocol === 'Aave V3' ? { ...item, status: 'UNAVAILABLE' as const, observedAt: null } : item);
    expect(await see(snapshotOf(both, down('arbitrum-one')), watched)).toMatchObject({ scan: 'COMPLETE', targets: [{ state: 'OPEN' }] });
    expect(await see(snapshotOf([], down('base')), watched)).toEqual({ scan: 'UNAVAILABLE', code: 'POSITIONS_UNAVAILABLE', targets: [] });
  });
  it('filters a wallet by network, protocol and asset', async () => {
    const snapshot = snapshotOf(both, evmScans, { risk: [loanRisk] }), ids = async (scope: Guardian['scope']) => (await see(snapshot, guardian('LENDING', scope, is('DEBT_USD')))).targets.map(target => target.subject.positionId);
    expect([await ids(WALLET), await ids(wallet({ networks: ['arbitrum-one'] })), await ids(wallet({ protocols: ['Kamino Lend'] })), await ids(wallet({ assets: [`base:${WETH}`] }))]).toEqual([[ARBITRUM, AAVE], [ARBITRUM], [], [AAVE]]);
  });
});

describe('what a scan proves', () => {
  const watched = guardian('LENDING', WALLET, is('DEBT_USD'), is('HEALTH_FACTOR', 'LT', '1.5'));
  it('a position of a partial scan that is listed is read, and one that is not was not proved gone', async () => {
    // Part of an Aave account was not read: its ratio is the pool's own and stands, its sums do not.
    const partly = [scan('Aave V3', 'base', { status: 'PARTIAL', debtUnknown: true }), scan('Aave V3', 'arbitrum-one')];
    const seen = await see(snapshotOf(loan.slice(0, 1), partly, { risk: [loanRisk] }), watched);
    expect(seen).toMatchObject({ scan: 'PARTIAL', code: 'POSITIONS_UNAVAILABLE' });
    expect(told(seen)).toEqual({ [AAVE]: ['POSITIONS_UNAVAILABLE', '1.8042'] });
    // Not even one of its rows: the risk alone says that there is a loan.
    expect(told(await see(snapshotOf([], partly, { risk: [loanRisk] }), watched))).toEqual({ [AAVE]: ['POSITIONS_UNAVAILABLE', '1.8042'] });
    // Nothing states a debt, and part was not read: it may owe.
    expect(told(await see(snapshotOf(loan.slice(0, 1), partly), guardian('LENDING', position('base', 'Aave V3', AAVE), is('LTV'))))).toEqual({ [AAVE]: ['POSITIONS_UNAVAILABLE'] });
    expect(await see(snapshotOf([], partly), watched)).toEqual({ scan: 'PARTIAL', code: 'POSITIONS_UNAVAILABLE', targets: [] });
  });
  it('a Solana position is read whole beside others that were not, and obligations nobody searched are not gone', async () => {
    const rows = [solana(KAMINO, 'Kamino Lend', {}), solana(KAMINO, 'Kamino Lend', { kind: 'DEBT', valueUsd: '40.00' })], ask = (patch: Partial<SnapshotProtocolCoverage>) =>
      see(snapshotOf(rows, [solanaScans[0]!, { ...solanaScans[1]!, ...patch }, solanaScans[2]!], {}, SOL), guardian('LENDING', WALLET, is('DEBT_USD')), {}, SOL);
    // The snapshot's totals accept a class of obligations it never searches. Whether a watched one is still there they do not say.
    expect(await ask({ status: 'PARTIAL' })).toMatchObject({ scan: 'PARTIAL', targets: [{ readings: new Map([['DEBT_USD', expect.objectContaining({ value: '40' })]]) }] });
    expect(await ask({ status: 'PARTIAL', accounted: true })).toMatchObject({ scan: 'COMPLETE', code: null });
  });
  it('a pool position anyone could have sent is set aside: dust, or tokens nobody verified; one nobody can say is worth a dollar is only counted', async () => {
    const pool = (id: string, one: Row, two: Row = one, fee: Row | null = null) => [one, two].map((side, i) => row({ ...i ? {} : eth, protocol: 'Uniswap V3', positionId: id, kind: 'LIQUIDITY', rangeState: 'IN_RANGE', ...side }))
      .concat(fee ? [row({ protocol: 'Uniswap V3', positionId: id, kind: 'COLLECTABLE_FEE', ...fee })] : []);
    const none = { valueUsd: null, unpriced: 'PRICES_UNAVAILABLE' } as const, inPool = (poolValueUsd: string): Row => ({ ...none, poolVerified: true, poolValueUsd });
    const rows = [...pool('big', { valueUsd: '900.10' }), ...pool('unknown', { valueUsd: '0.10' }, none), ...pool('blank', none), ...pool('half known', { valueUsd: '900.10' }, none), ...pool('in its pool', { units: '0', valueUsd: '0.00', poolVerified: true }, inPool('2500.00')),
      ...pool('dust in its pool', { units: '0', valueUsd: '0.00', poolVerified: true }, inPool('0.02')), ...pool('dust', { valueUsd: '0.49' }), ...pool('dollar', { valueUsd: '1.00' }, { units: '0', valueUsd: null, unpriced: 'NO_PRICE' }),
      ...pool('strange', { valueUsd: '5000.00', catalog: false }), ...pool('half', { valueUsd: '5000.00' }, { valueUsd: '5000.00', catalog: false }), ...pool('verified', { valueUsd: '7.00', catalog: false, poolVerified: true })];
    const places = async (type: GuardianType, scope: Guardian['scope'], leaf: GuardianPredicate, of = rows) => Object.fromEntries((await see(snapshotOf(of, evmScans), guardian(type, scope, leaf))).targets.map(target => [target.subject.positionId, [target.worth ?? null, target.aside ? 'ASIDE' : target.unvalued ? 'COUNTED' : 'TAKEN']]));
    expect(await places('LIQUIDITY', WALLET, is('IN_RANGE', 'LT'))).toEqual({ big: ['1800.2', 'TAKEN'], unknown: [null, 'COUNTED'], blank: [null, 'COUNTED'], 'half known': ['900.1', 'TAKEN'], 'in its pool': ['2500', 'TAKEN'], 'dust in its pool': ['0.02', 'ASIDE'], dust: ['0.98', 'ASIDE'], dollar: ['1', 'TAKEN'],
      strange: ['10000', 'ASIDE'], half: ['10000', 'ASIDE'], verified: ['14', 'TAKEN'] });
    // The one position its owner named is followed whatever it is worth, and whatever it holds.
    for (const id of ['dust', 'strange', 'unknown']) expect(await places('LIQUIDITY', position('base', 'Uniswap V3', id), is('IN_RANGE', 'LT'))).toEqual({ [id]: [null, 'TAKEN'] });
    // Fees count for a Guardian of fees: they wait in a position whose liquidity is gone.
    const empty = { units: '0', valueUsd: '0.00' }, fees = [...pool('left', empty, empty, { valueUsd: '30.00' }), ...pool('cents', empty, empty, { valueUsd: '0.30' })];
    expect(await places('REWARDS', WALLET, is('FEES_USD'), fees)).toEqual({ left: ['30', 'TAKEN'], cents: ['0.3', 'ASIDE'] });
  });
  it('a pool of two tokens without a feed asks the market what it is worth, only until it is followed', async () => {
    const CB = `0x${'c'.repeat(40)}`, WB = `0x${'d'.repeat(40)}`, none = { valueUsd: null, unpriced: 'PRICES_UNAVAILABLE' } as const, asked: string[][] = [];
    const pool = (id: string, ...units: readonly [string, string]) => units.map((value, i) => row({ symbol: i ? 'WBTC' : 'cbBTC', address: i ? WB : CB, protocol: 'Uniswap V3', positionId: id, kind: 'LIQUIDITY', rangeState: 'IN_RANGE', units: value, ...none }));
    const market = (usd: string | null): TokenPriceSource => ({ id: 'fixture', maxAgeMs: 900_000, observe: async tokens => { asked.push(tokens.map(token => token.mint)); return new Map(tokens.map(token => [marketTokenKey(token), usd === null ? { ok: false, code: 'PRICE_SOURCE_RATE_LIMITED' }
      : { ok: true, observation: { asset: 'TOKEN', token, priceUsd: usd, observedAt: NOW.toISOString(), receivedAt: NOW.toISOString(), source: 'FIXTURE', evidence: 'MOCKED', provenance: { provider: 'coingecko', api: 'onchain', network: token.network, mint: token.mint, lastTradeAt: null } } }] as const)); } });
    const watched = guardian('LIQUIDITY', WALLET, is('IN_RANGE', 'LT')), rows = [...pool('real', '20000', '10000'), ...pool('dust', '3', '2')];
    const places = async (usd: string | null, more: { readonly known?: ReadonlySet<string> } = {}, of: Guardian = watched) => Object.fromEntries((await observerOf({ portfolio: reads(snapshotOf(rows, evmScans)), tokens: market(usd) }).guardians.observe({ owner: OWNER_A, guardian: of, now: NOW, ...more }))
      .targets.map(target => [target.subject.positionId, [target.worth ?? null, target.aside ? 'ASIDE' : target.unvalued ? 'COUNTED' : 'TAKEN']]));
    // Six decimals here: 0.02 and 0.01 of a coin at 100,000 dollars. One request for both tokens of both positions.
    expect(await places('100000')).toEqual({ real: ['3000', 'TAKEN'], dust: ['0.5', 'ASIDE'] }); expect(asked).toEqual([[CB, WB]]);
    // The market did not answer: nobody knows, so it is counted and asked again at the next check.
    expect(await places(null)).toEqual({ real: [null, 'COUNTED'], dust: [null, 'COUNTED'] }); expect(asked).toHaveLength(2);
    // The one it follows asks nothing more, and neither does a Guardian of one position.
    const marks = (...ids: readonly string[]) => new Set(ids.map(positionId => targetMark(targetKey({ network: 'base', protocol: 'Uniswap V3', positionId, asset: null }))));
    expect(await places('100000', { known: marks('real', 'dust') })).toEqual({ real: [null, 'COUNTED'], dust: [null, 'COUNTED'] }); await places('100000', {}, guardian('LIQUIDITY', position('base', 'Uniswap V3', 'real'), is('IN_RANGE', 'LT'))); expect(asked).toHaveLength(2);
    // Two checks of the whole rule: taken on by what the market said, kept when it says nothing.
    let state = INITIAL_TRIGGER_STATE; const check = async (usd: string | null) => { const known = followedMarks(watched, state), seen = await observerOf({ portfolio: reads(snapshotOf(rows, evmScans)), tokens: market(usd) }).guardians.observe({ owner: OWNER_A, guardian: watched, now: NOW, known });
      const step = stepGuardian(watched, seen, state, { version: 1, now: NOW, timezone: 'UTC' })!; state = step.state; return [step.report.targets.map(target => target.positionId), step.report.untracked]; };
    expect(await check('100000')).toEqual([['real'], 0]); expect([...followedMarks(watched, state)]).toEqual([...marks('real')]); expect(await check(null)).toEqual([['real'], 1]);
    for (const broken of [null, { guard: 'x' }, { ...state, guard: { v: 1, t: { nothex: [] } } }]) expect(followedMarks(watched, broken).size).toBe(0);
  });
  it('a value only its own pool gives a position never comes before one that a feed or the market values, and the market is asked about it', async () => {
    const CB = `0x${'c'.repeat(40)}`, watched = guardian('LIQUIDITY', WALLET, is('IN_RANGE', 'LT')), asked: string[][] = [];
    const market = (usd: string | null): TokenPriceSource => ({ id: 'fixture', maxAgeMs: 900_000, observe: async tokens => { asked.push(tokens.map(token => token.mint)); return new Map(tokens.map(token => [marketTokenKey(token), usd === null ? { ok: false, code: 'PRICE_SOURCE_RATE_LIMITED' }
      : { ok: true, observation: { asset: 'TOKEN', token, priceUsd: usd, observedAt: NOW.toISOString(), receivedAt: NOW.toISOString(), source: 'FIXTURE', evidence: 'MOCKED', provenance: { provider: 'coingecko', api: 'onchain', network: token.network, mint: token.mint, lastTradeAt: null } } }] as const)); } });
    const of = (id: string, one: Row, two: Row) => [one, two].map((side, i) => row({ ...i ? { symbol: 'cbBTC', address: CB } : eth, protocol: 'Uniswap V3', positionId: id, kind: 'LIQUIDITY', rangeState: 'IN_RANGE', poolVerified: true, ...side })), nothing = { units: '0', valueUsd: '0.00' };
    // Anyone can open the pool of two listed tokens at a price nobody would pay: thirty cents of cbBTC are "worth" all the ether in it.
    const sent = Array.from({ length: 12 }, (_, i) => of(`sent${i}`, nothing, { units: '3', valueUsd: null, unpriced: 'PRICES_UNAVAILABLE', poolValueUsd: '120.00' })).flat(), owned = [['small', '50.00'], ['middle', '90.00'], ['large', '5000.00']].flatMap(([id, valueUsd]) => of(id!, { valueUsd: valueUsd! }, nothing));
    const taken = async (usd: string | null, rows = [...sent, ...owned]) => { const seen = await observerOf({ portfolio: reads(snapshotOf(rows, evmScans)), tokens: market(usd) }).guardians.observe({ owner: OWNER_A, guardian: watched, now: NOW });
      const step = stepGuardian(watched, seen, INITIAL_TRIGGER_STATE, { version: 1, now: NOW, timezone: 'UTC' })!; return [step.report.targets.map(target => target.positionId).sort(), step.report.untracked]; };
    // The market says that they are dust: none of them is taken on.
    expect(await taken('100000')).toEqual([['large', 'middle', 'small'], 0]); expect(asked).toEqual([[CB]]);
    // It says nothing: the owner's own three come first, whatever the others claim.
    const [followed, left] = await taken(null) as [string[], number]; expect(followed).toEqual(expect.arrayContaining(['large', 'middle', 'small'])); expect(followed).toHaveLength(10); expect(left).toBe(5);
    // One of the owner's that only its pool values is followed too, behind them, by what its pool says.
    const own = of('in its pool', nothing, { units: '9000', valueUsd: null, unpriced: 'PRICES_UNAVAILABLE', poolValueUsd: '9000.00' }); expect((await taken(null, [...sent, ...owned, ...own]))[0]).toContain('in its pool');
  });
  it('strangers\' positions without a known value alert nobody and leave the places to the ones their owner opens', async () => {
    const watched = guardian('LIQUIDITY', WALLET, is('IN_RANGE', 'LT')), of = (id: string, ...sides: [Row, Row]) => sides.map((side, i) => row({ ...i ? { symbol: 'cbBTC', address: `0x${'c'.repeat(40)}` } : eth, protocol: 'Uniswap V3', positionId: id, kind: 'LIQUIDITY', rangeState: 'IN_RANGE', ...side }));
    const real = ['a', 'b', 'c'].flatMap(id => of(id, { valueUsd: '500.00' }, { valueUsd: null, unpriced: 'PRICES_UNAVAILABLE' })), later = of('later', { valueUsd: '3000.00' }, { units: '0', valueUsd: '0.00' });
    const sent = Array.from({ length: 8 }, (_, i) => of(`dust${i}`, { units: '0', valueUsd: '0.00', rangeState: 'BELOW_RANGE' }, { units: '3', valueUsd: null, unpriced: 'PRICES_UNAVAILABLE', rangeState: 'BELOW_RANGE' })).flat();
    let state = INITIAL_TRIGGER_STATE;
    const check = async (rows: readonly SnapshotRow[]) => { const step = stepGuardian(watched, await see(snapshotOf(rows, evmScans), watched), state, { version: 1, now: NOW, timezone: 'UTC' })!; state = step.state; return [step.outcome, step.report.targets.map(target => target.positionId), step.report.untracked]; };
    expect(await check(real)).toEqual(['CONDITION_NOT_MET', ['a', 'b', 'c'], 0]);
    expect(await check([...real, ...sent])).toEqual(['CONDITION_NOT_MET', ['a', 'b', 'c'], 8]);
    expect(await check([...real, ...sent, ...later])).toEqual(['CONDITION_NOT_MET', ['a', 'b', 'c', 'later'], 8]);
    // One it follows keeps its place when its value stops being known.
    expect(await check([...real.map(item => ({ ...item, valueUsd: null, unpriced: 'PRICES_UNAVAILABLE' as const })), ...later])).toEqual(['CONDITION_NOT_MET', ['a', 'b', 'c', 'later'], 0]);
  });
  it('a position in a pool FloFi never lists does not keep the one that was closed', async () => {
    const pools = async (patch: Partial<SnapshotProtocolCoverage>) => (await see(snapshotOf([], [{ ...solanaScans[0]!, status: 'PARTIAL', ...patch }], {}, SOL), guardian('LIQUIDITY', WALLET, is('IN_RANGE', 'LT')), {}, SOL)).scan;
    expect([await pools({}), await pools({ otherPools: true })]).toEqual(['PARTIAL', 'COMPLETE']);
  });
  it('nothing was read, a network is off, a protocol is not served: each is its own answer', async () => {
    const off = (network: string, patch = {}) => evmScans.map(item => item.network === network ? { ...item, status: 'UNSUPPORTED' as const, observedAt: null, ...patch } : item);
    const of = async (protocols: SnapshotProtocolCoverage[], scope: Guardian['scope'] = WALLET) => (await see(snapshotOf([], protocols), guardian('LENDING', scope, is('DEBT_USD')))).scan;
    expect(await of(evmScans.map(item => ({ ...item, status: 'UNAVAILABLE', observedAt: null })))).toBe('UNAVAILABLE');
    expect(await see(snapshotOf([], [scan('Aave V3', 'base', { status: 'WALLET_UNVERIFIED' })]), watched)).toMatchObject({ scan: 'UNAVAILABLE', code: 'PORTFOLIO_WALLET_UNVERIFIED' });
    // A network that is off here is outside "all my wallet", and a gap for whoever named it. One without such a market is neither.
    expect([await of(off('arbitrum-one')), await of(evmScans, wallet({ networks: ['base', 'robinhood'] }))]).toEqual(['COMPLETE', 'COMPLETE']);
    expect([await of(off('arbitrum-one'), wallet({ networks: ['base', 'arbitrum-one'] })), await of(off('arbitrum-one', { notServed: true }))]).toEqual(['PARTIAL', 'PARTIAL']);
    expect([await of(off('arbitrum-one'), wallet({ networks: ['arbitrum-one'] })), await of(evmScans, wallet({ networks: ['robinhood'] }))]).toEqual(['UNAVAILABLE', 'UNAVAILABLE']);
  });
  it('an old scan is no proof and no figure', async () => {
    const seen = await see(snapshotOf(loan, evmScans.map(item => ({ ...item, observedAt: ago(MAX_AGE_MS.portfolio + 1) })), { risk: [loanRisk] }), watched);
    expect(seen.scan).toBe('PARTIAL');
    expect(told(seen)).toEqual({ [AAVE]: ['PORTFOLIO_STALE', 'PORTFOLIO_STALE'] });
  });
});

describe('a liquidation', () => {
  const gone = { liquidated: [{ wallet: 0, network: 'solana', protocol: 'Jupiter Lend', positionId: VAULT }] };
  const scans = [solanaScans[0]!, solanaScans[1]!, { ...solanaScans[2]!, status: 'PARTIAL' as const, debtUnknown: true, accounted: true as const }];
  const watched = (scope: Guardian['scope']) => guardian('LENDING', scope, is('LIQUIDATION_DISTANCE', 'LT', '20'));
  it('is a target that says so, not a position that went missing', async () => {
    const seen = await see(snapshotOf([], scans, gone, SOL), watched(WALLET), {}, SOL);
    expect(seen).toMatchObject({ scan: 'COMPLETE', code: null, targets: [{ state: 'LIQUIDATED', subject: { label: 'Jupiter Lend', network: 'solana', protocol: 'Jupiter Lend', positionId: VAULT } }] });
    expect(told(seen)).toEqual({ [VAULT]: ['POSITION_LIQUIDATED'] });
  });
  it('is found under the id the position had, by the Guardian of that position and by no other', async () => {
    const snapshot = snapshotOf([], scans, gone, SOL), other = VAULT.replace('Va1', 'Va2');
    expect((await see(snapshot, watched(position('solana', 'Jupiter Lend', VAULT)), {}, SOL)).targets).toMatchObject([{ state: 'LIQUIDATED' }]);
    expect(await see(snapshot, watched(position('solana', 'Jupiter Lend', other)), {}, SOL)).toEqual({ scan: 'COMPLETE', code: null, targets: [] });
    // What it held is not known, so a filter of assets does not hide it; one of another protocol does.
    expect((await see(snapshot, watched(wallet({ assets: [`solana:${USDC}`] })), {}, SOL)).targets).toHaveLength(1);
    expect((await see(snapshot, watched(wallet({ protocols: ['Kamino Lend'] })), {}, SOL)).targets).toHaveLength(0);
  });
  it('is also the reason an ordinary condition on that position has no value', async () => {
    const { rules } = observerOf({ portfolio: reads(snapshotOf([], scans, gone, SOL)) });
    const ltv = (id: string, positionId: string) => ({ op: 'IS', id, metric: 'LTV', comparison: 'GT', value: '70', subject: { protocol: 'Jupiter Lend', network: 'solana', positionId } }) as const;
    const read = await rules.observe({ owner: SOL, now: NOW, predicates: [ltv('a', VAULT), ltv('b', `${VAULT}x`)] });
    expect([...read.values()].map(said)).toEqual(['POSITION_LIQUIDATED', 'POSITIONS_UNAVAILABLE']);
  });
});

const NFT = (id: number) => `eip155:8453:Uniswap V3:${id}`;
/** A WETH/USDC position: two rows with the same range, and what collecting would pay. */
type Two = readonly [string | null, string | null];
function pool(id: number, input: { readonly range?: Partial<NonNullable<SnapshotRow['range']>> | null; readonly state?: SnapshotRow['rangeState']; readonly units?: Two; readonly values?: Two;
  readonly fees?: readonly (string | null)[]; readonly recorded?: true; readonly tvl?: string | null } = {}): SnapshotRow[] {
  const { range = {}, state = 'IN_RANGE', units = ['5', '6'], values = ['100.00', '50.25'], fees = ['1.10', '0.00'], recorded, tvl = '8000000.00' } = input;
  const own = { protocol: 'Uniswap V3', positionId: NFT(id) }, worth = (valueUsd: string | null) => ({ valueUsd, unpriced: valueUsd === null ? 'NO_PRICE' as const : null });
  const facts = { kind: 'LIQUIDITY' as const, rangeState: state, poolTvlUsd: tvl, ...range ? { range: { lower: '2000', upper: '4000', current: '3000', base: 'WETH', quote: 'USDC', full: false, ...range } } : {} };
  return [row({ ...own, ...facts, ...eth, units: units[0], ...worth(values[0]) }), row({ ...own, ...facts, units: units[1], ...worth(values[1]) }),
    ...fees.map((valueUsd, i) => row({ ...own, kind: 'COLLECTABLE_FEE', ...i ? {} : eth, units: valueUsd === '0.00' ? '0' : '7', ...worth(valueUsd), ...recorded ? { recorded } : {} }))];
}

describe('what an Aave account can claim', () => {
  const OP = '0x' + '4'.repeat(40), due = (...rewards: readonly object[]) => async () => ({ ok: true as const, rewards: rewards as never, observedAt: SCANNED });
  let usdcPrice = '1';
  const tokens = { id: 'fixture', maxAgeMs: 600_000, observe: async (asked: readonly { readonly mint: string }[]) => new Map(asked.map(token => [`base:${token.mint}`, token.mint === USDC || token.mint === WETH
    ? { ok: true, observation: { priceUsd: token.mint === USDC ? usdcPrice : '3000', observedAt: SCANNED, source: 'COINGECKO', evidence: 'PUBLIC_READ_ONLY' } } : { ok: false, code: 'PRICE_NOT_STATED' }])) } as never;
  const claim = async (rewards: Parameters<typeof createGuardianObserver>[0]['rewards'], rows: readonly SnapshotRow[] = loan, usdc = '1') => { usdcPrice = usdc; const own: ConditionObserverDeps = { price: OFF_SOURCE, tokens, portfolio: reads(snapshotOf(rows, evmScans, { risk: [loanRisk] })) }, sources = createReadSources(own);
    return told(await createGuardianObserver({ ...own, sources, ...rewards ? { rewards } : {} }).observe({ owner: OWNER_A, guardian: guardian('LENDING', WALLET, is('CLAIMABLE_USD', 'GT', '10')), now: NOW }))[AAVE]?.[0]; };
  it('is every reward at its own price, an aToken at its reserve\'s, and nothing when the contract says so', async () => {
    const asked: unknown[] = [], read = due({ address: '0x' + 'a'.repeat(40), units: '12500000', decimals: 6, underlying: USDC }, { address: WETH, units: '1000000000000000', decimals: 18, underlying: null });
    expect(await claim(async (...input) => { asked.push(input.slice(0, 2)); return read(); })).toBe('15.5'); expect(asked).toEqual([['base', OWNER_A.address]]);
    // Every digit of an 18-decimal amount and of its price counts, and none makes it unreadable.
    expect(await claim(due({ address: '0x' + 'a'.repeat(40), units: '1234567890123456789', decimals: 18, underlying: USDC }), loan, '0.312345678901234')).toBe('0.38');
    expect(await claim(due())).toBe('0');
  });
  it('is unknown when one of them has no price or the contract did not answer, never the part that is known', async () => {
    expect(await claim(due({ address: WETH, units: '1000000000000000', decimals: 18, underlying: null }, { address: OP, units: '1', decimals: 18, underlying: null }))).toBe('PRICE_NOT_STATED');
    expect(await claim(async () => ({ ok: false, code: 'AAVE_REWARDS_UNAVAILABLE' }))).toBe('AAVE_REWARDS_UNAVAILABLE'); expect(await claim(async () => { throw new Error('down'); })).toBe('AAVE_REWARDS_UNAVAILABLE');
    // A loan whose rewards nobody said were read has no figure, however empty the snapshot is of them.
    expect(told(await see(snapshotOf([solana(KAMINO, 'Kamino Lend', { valueUsd: '10.00' })], solanaScans, {}, SOL), guardian('LENDING', WALLET, is('CLAIMABLE_USD', 'GT', '10')), {}, SOL))).toEqual({ [KAMINO]: ['REWARDS_UNAVAILABLE'] });
  });
});

describe('what a position on Solana can claim', () => {
  const KMNO = 'KmnoTestMint11111111111111111111111111111111', CLMM = `${SOLANA}:Raydium CLMM:Nft1`, held = solana(KAMINO, 'Kamino Lend', { valueUsd: '10.00' });
  const tokens = { id: 'fixture', maxAgeMs: 600_000, observe: async (asked: readonly { readonly mint: string }[]) => new Map(asked.map(token => [token.mint, token.mint === KMNO ? { ok: true, observation: { priceUsd: '0.05', observedAt: SCANNED, source: 'COINGECKO', evidence: 'PUBLIC_READ_ONLY' } } : { ok: false, code: 'PRICE_NOT_STATED' }])) } as never;
  const reward = (units: string, patch: Row = {}) => solana(KAMINO, 'Kamino Lend', { kind: 'REWARD', symbol: 'KMNO', address: KMNO, units, valueUsd: null, unpriced: 'NO_PRICE', ...patch });
  const was = (code: string | null, positionId = KAMINO, protocol = 'Kamino Lend') => ({ rewards: [{ wallet: 0, network: 'solana', protocol, positionId, code }] });
  const claim = async (rows: readonly SnapshotRow[], patch: Partial<PortfolioSnapshot>, type: GuardianType = 'LENDING', value = '10') => Object.values<readonly string[]>(told(await see(snapshotOf(rows, [...solanaScans, scan('Raydium CLMM', 'solana')], patch, SOL), guardian(type, WALLET, is('CLAIMABLE_USD', 'GT', value)), { tokens }, SOL)))[0]?.[0];
  it('is what the protocol owes it now at the price of its token, and nothing only when it was read as nothing', async () => {
    // 400 KMNO at five cents.
    expect(await claim([held, reward('400000000')], was(null))).toBe('20'); expect(await claim([held, reward('0')], was(null))).toBe('0'); expect(await claim([held], was(null))).toBe('0');
    expect(await claim([held, reward('400000000')], was('KAMINO_FARMS_UNAVAILABLE'))).toBe('REWARDS_UNAVAILABLE'); expect(await claim([held], {})).toBe('REWARDS_UNAVAILABLE');
    expect(await claim([held, reward('1', { address: MINT_WITHOUT_PRICE })], was(null))).toBe('PRICE_NOT_STATED');
  });
  it('leaves out what the protocol does not let be claimed yet, and of a part that is only recorded says no more than that it is at least that', async () => {
    expect(await claim([held, reward('400000000', { waiting: true }), reward('100000000')], was(null))).toBe('5');
    expect([await claim([held, reward('400000000', { recorded: true })], was(null)), await claim([held, reward('400000000', { recorded: true })], was(null), 'LENDING', '30')]).toEqual(['20', 'REWARDS_RECORDED_ONLY']);
  });
  it('is no part of what the loan is worth, and another position\'s is not this one\'s', async () => {
    const other = `${KAMINO}x`, seen = await see(snapshotOf([held, reward('400000000', { positionId: other })], solanaScans, was(null), SOL), guardian('LENDING', WALLET, is('CLAIMABLE_USD', 'GT', '10'), is('COLLATERAL_USD', 'GT', '1')), { tokens }, SOL);
    expect(told(seen)).toEqual({ [KAMINO]: ['0', '10'] });
  });
  it('Jupiter Lend pays into the deposit itself, and that is what is said of it', async () => {
    expect(await claim([solana(EARN, 'Jupiter Lend', { collateral: false })], {})).toBe('REWARDS_IN_DEPOSIT');
    // A vault states none, which is another thing.
    expect(await claim([solana(VAULT, 'Jupiter Lend', { symbol: 'SOL' })], {})).toBe('REWARDS_NOT_READ');
  });
  it('of a pool position is Raydium\'s own reward, apart from its fees, also when its liquidity is locked for good; the pools FloFi opens positions in state none', async () => {
    const sides = pool(7).filter(item => item.kind === 'LIQUIDITY').map(item => ({ ...item, network: 'solana', protocol: 'Raydium CLMM', positionId: CLMM, locked: true as const })), owed = reward('400000000', { protocol: 'Raydium CLMM', positionId: CLMM });
    expect(await claim([...sides, owed], was(null, CLMM, 'Raydium CLMM'), 'LIQUIDITY')).toBe('20');
    // Whoever opens a pool chooses what it pays: a token FloFi does not list is worth nothing anybody can state.
    expect(await claim([...sides, { ...owed, catalog: false }], was(null, CLMM, 'Raydium CLMM'), 'LIQUIDITY')).toBe('NO_PRICE');
    expect(told(await see(snapshotOf(pool(7), evmScans), guardian('LIQUIDITY', WALLET, is('CLAIMABLE_USD', 'GT', '10'))))).toEqual({ [NFT(7)]: ['REWARDS_NOT_READ'] });
  });
});

describe('what a pool pays, and what its price move cost a position', () => {
  const POOL = '0x' + '9'.repeat(40), CHAIN = 'eip155:8453';
  // 1 WETH and 3,000 USDC of liquidity 77, in a 0.05% pool where a quarter of the fee is not the liquidity's.
  const position = (weth: string, usdc: string, price: string, patch: { readonly fee?: null; readonly liquidity?: string } = {}) => pool(7, { units: [weth, usdc] }).map((item, i) => item.kind !== 'LIQUIDITY' ? item
    : { ...item, asset: { ...item.asset, decimals: i ? 6 : 18 }, pool: { address: POOL, side: (i ? 1 : 0) as 0 | 1, liquidity: patch.liquidity ?? '77', base: 0 as const, price, fee: patch.fee === null ? null : { tier: 500, lpBps: 7_500 } } });
  const volume = { ok: true, volumeUsd: 4_000_000, observedAt: SCANNED, source: 'COINGECKO', mocked: false } as const, opened = { liquidity: '77', amounts: ['1000000000000000000', '3000000000'] as const, tokens: [WETH, USDC] as const, openedAt: null };
  const seeWith = (rows: SnapshotRow[], leaf: GuardianPredicate, deps: Partial<Parameters<typeof createGuardianObserver>[0]>) => { const own: ConditionObserverDeps = { price: OFF_SOURCE, tokens: null, portfolio: reads(snapshotOf(rows, evmScans)) }, sources = createReadSources(own);
    return createGuardianObserver({ ...own, sources, ...deps }).observe({ owner: OWNER_A, guardian: guardian('LIQUIDITY', WALLET, leaf), now: NOW }).then(seen => told(seen)[NFT(7)]?.[0]); };
  it('the fee rate is the pool\'s last day over what it holds, for a year, and only what goes to the liquidity', async () => {
    const asked: string[] = [], volumes = async (chain: string, address: string) => { asked.push(`${chain} ${address}`); return volume; }, rate = is('POOL_APY', 'LT', '5');
    // $4,000,000 × 0.05% × 75% × 365 ÷ $8,000,000.
    expect(await seeWith(position('1', '1', '3000'), rate, { volumes })).toBe('6.8438'); expect(asked).toEqual([`${CHAIN} ${POOL}`]);
    expect(await seeWith(position('1', '1', '3000', { fee: null }), rate, { volumes })).toBe('POOL_FEE_NOT_FIXED');
    expect(await seeWith(position('1', '1', '3000'), rate, { volumes: async () => ({ ok: false, code: 'POOL_VOLUME_NOT_STATED' }) })).toBe('POOL_VOLUME_NOT_STATED');
    expect(await seeWith(position('1', '1', '3000').map(item => ({ ...item, poolTvlUsd: null })), rate, { volumes })).toBe('POOL_TVL_NOT_READ');
    // A deployment without the source offers no such figure, and never works one out from something else.
    expect(await seeWith(position('1', '1', '3000'), rate, {})).toBe('POOL_VOLUME_UNAVAILABLE'); const bare = observerOf({ portfolio: reads(snapshotOf([], evmScans)) }).guardians.metrics(); expect([bare.has('POOL_APY'), bare.has('IMPERMANENT_LOSS')]).toEqual([false, false]);
    expect([poolRate({ tier: 500, lpBps: 10_000 }, 0, '10'), poolRate({ tier: 500, lpBps: 10_000 }, 1, '0')]).toEqual(['0', null]);
  });
  it('the fees collected in FloFi and the ones to collect are one figure at today\'s prices, only where the records account for its liquidity', async () => {
    const tokens = { id: 'fixture', maxAgeMs: 600_000, observe: async (asked: readonly { readonly mint: string }[]) => new Map(asked.map(token => [`base:${token.mint}`, { ok: true, observation: { priceUsd: token.mint === USDC ? '1' : '3000', observedAt: SCANNED, source: 'COINGECKO', evidence: 'PUBLIC_READ_ONLY' } }])) } as never;
    const earned = async (record: object, rows = position('1', '1', '3000'), value = '1') => { const own: ConditionObserverDeps = { price: OFF_SOURCE, tokens, portfolio: reads(snapshotOf(rows, evmScans)) };
      return told(await createGuardianObserver({ ...own, sources: createReadSources(own), openings: async () => ({ ok: true, byPosition: new Map([[NFT(7), { ...opened, ...record }]]) }) }).observe({ owner: OWNER_A, guardian: guardian('LIQUIDITY', WALLET, is('FEES_EARNED_USD', 'GT', value)), now: NOW }))[NFT(7)]?.[0]; };
    const fees = position('1', '1', '3000').map(item => item.kind !== 'COLLECTABLE_FEE' ? item : { ...item, units: item.asset.address === WETH ? '1000000000000000' : '2000000', asset: { ...item.asset, decimals: item.asset.address === WETH ? 18 : 6 } });
    // Collected 0.002 WETH and 4 USDC, waiting 0.001 WETH and 2 USDC.
    expect(await earned({ collected: ['2000000000000000', '4000000'] }, fees)).toBe('15');
    expect(await earned({}, fees)).toBe('FEES_RECORD_INCOMPLETE'); expect(await earned({ collected: ['0', '0'], liquidity: '78' }, fees)).toBe('OPENING_CHANGED');
    // Below the threshold it is a figure too. Without a word on what waits, or only on what was recorded, it is the least there is.
    const collected = { collected: ['2000000000000000', '4000000'] }, silent = fees.filter(item => item.kind === 'LIQUIDITY'), recorded = fees.map(item => item.kind === 'COLLECTABLE_FEE' ? { ...item, recorded: true as const } : item); expect(await earned(collected, fees, '20')).toBe('15');
    expect([await earned(collected, silent), await earned(collected, silent, '20'), await earned(collected, recorded), await earned(collected, recorded, '20')]).toEqual(['10', 'POSITION_FEES_RECORDED_ONLY', '15', 'POSITION_FEES_RECORDED_ONLY']);
    // A run settled after the position was read may have collected what still counts as waiting there.
    const before = new Date(Date.parse(SCANNED) - 1_000).toISOString(); expect([await earned({ ...collected, changedAt: before }, fees), await earned({ ...collected, changedAt: SCANNED }, fees), await earned({ ...collected, changedAt: null }, fees)]).toEqual(['15', 'PORTFOLIO_STALE', 'PORTFOLIO_STALE']);
  });
  it('the loss is against having kept what opened it, at the pool\'s price alone, and is nothing when the price is where it was', async () => {
    const openings = async () => ({ ok: true as const, byPosition: new Map([[NFT(7), opened]]) }), loss = is('IMPERMANENT_LOSS', 'GT', '1');
    // The price went from 3,000 to 12,000: a full-range position holds half the ETH and twice the USDC, 20% less than keeping both.
    expect(await seeWith(position('500000000000000000', '6000000000', '12000'), loss, { openings })).toBe('20');
    expect(await seeWith(position('1000000000000000000', '3000000000', '3000'), loss, { openings })).toBe('0');
    // The same pool, read the other way round.
    expect(impermanentLoss(['6000000000', '500000000000000000'], ['3000000000', '1000000000000000000'], [6, 18], 1, '12000')).toBe('20');
    expect(await seeWith(position('1', '1', '3000', { liquidity: '78' }), loss, { openings })).toBe('OPENING_CHANGED');
    expect(await seeWith(position('1', '1', '3000'), loss, { openings: async () => ({ ok: true, byPosition: new Map() }) })).toBe('OPENING_NOT_RECORDED');
    expect(await seeWith(position('1', '1', '3000'), loss, { openings: async () => { throw new Error('down'); } })).toBe('OPENINGS_UNAVAILABLE');
  });
});

describe('pools', () => {
  const figures = [is('IN_RANGE', 'LT', '1'), is('RANGE_DISTANCE', 'LT', '5'), is('POSITION_USD'), is('POOL_TVL_USD')], pools = (...rows: SnapshotRow[][]) => snapshotOf(rows.flat(), evmScans);
  it('reads several positions at once, and one that could not be read costs only itself', async () => {
    const unread = pool(8, { state: null, range: null, units: [null, null], values: [null, null], tvl: null }), outside = pool(9, { state: 'ABOVE_RANGE', range: { current: '4400' }, units: ['0', '9'], values: ['0.00', '90.00'] });
    const seen = await see(pools(pool(7), unread, outside), guardian('LIQUIDITY', WALLET, ...figures));
    expect(seen.scan).toBe('COMPLETE');
    expect(told(seen)).toEqual({ [NFT(7)]: ['1', '33.333333331', '150.25', '8000000'], [NFT(8)]: ['POSITION_RANGE_NOT_READ', 'POSITION_RANGE_NOT_READ', 'NO_PRICE', 'POOL_TVL_NOT_READ'], [NFT(9)]: ['0', '0', '90', '8000000'] });
    expect(seen.targets.map(target => target.subject.label)).toEqual(['WETH/USDC', 'WETH/USDC', 'WETH/USDC']);
  });
  it('measures the distance to the nearest edge on both sides, and nothing outside', () => {
    const range = { lower: '2000', upper: '4000', current: '3900', base: 'WETH', quote: 'USDC', full: false };
    // 100 of 3,900 above it; 100 of 2,100 below it.
    expect([rangeDistance(range), rangeDistance({ ...range, current: '2100' })]).toEqual(['2.564102561', '4.761904761']);
    expect([rangeDistance({ ...range, current: '4000' }), rangeDistance({ ...range, current: '1999.99' }), rangeDistance({ ...range, current: '4000.01' })]).toEqual(['0', '0', '0']);
    expect([rangeDistance({ ...range, current: null }), rangeDistance({ ...range, full: true })]).toEqual([null, null]);
  });
  it('is outside when the pool says so, also where a price cut at eight digits still looks inside', async () => {
    const seen = await see(pools(pool(7, { state: 'ABOVE_RANGE', range: { current: '3999.9999' } }), pool(8, { range: { current: '3999.9999' } })), guardian('LIQUIDITY', WALLET, is('RANGE_DISTANCE', 'LT', '5')));
    expect(told(seen)).toEqual({ [NFT(7)]: ['0'], [NFT(8)]: ['0.000002501'] });
  });
  it('a position over the whole pool has no edge to come near: that is an answer', async () => {
    const leaf = is('RANGE_DISTANCE', 'LT', '5'), seen = await see(pools(pool(7, { range: { full: true } })), guardian('LIQUIDITY', WALLET, leaf)), { readings } = seen.targets[0]!;
    expect([...readings.values()].map(said)).toEqual(['POSITION_FULL_RANGE']);
    expect(evaluateExpression(every(leaf), readings, { now: NOW.getTime(), timezone: 'UTC' }).truth).toBe('FALSE');
  });
  it('a position whose liquidity was taken out is no pool position any more, and still has fees to collect', async () => {
    const emptied = pools(pool(7, { units: ['0', '0'], values: ['0.00', '0.00'], fees: ['12.00', '3.50'] }), pool(8, { units: ['0', '0'], values: ['0.00', '0.00'], fees: ['0.00', '0.00'] }));
    for (const scope of [WALLET, position('base', 'Uniswap V3', NFT(7))]) expect(await see(emptied, guardian('LIQUIDITY', scope, is('IN_RANGE', 'LT', '1')))).toEqual({ scan: 'COMPLETE', code: null, targets: [] });
    expect(told(await see(emptied, guardian('REWARDS', WALLET, is('FEES_USD', 'GT', '10'))))).toEqual({ [NFT(7)]: ['15.5'] });
  });
  it('reads fees that went back to zero as zero, and fees nobody read as unknown', async () => {
    const fees = async (input: Parameters<typeof pool>[1], leaf = is('FEES_USD', 'GT', '20')) => told(await see(pools(pool(7, input)), guardian('REWARDS', WALLET, leaf)))[NFT(7)]![0];
    expect([await fees({ fees: ['30.00', '1.00'] }), await fees({ fees: ['0.00', '0.00'] }), await fees({ fees: [] }), await fees({ fees: ['30.00', null] })]).toEqual(['31', '0', 'POSITION_FEES_NOT_READ', 'NO_PRICE']);
  });
  it('fees a protocol only recorded can be more: they settle a comparison only where more would not change it', async () => {
    const fees = async (usd: string, comparison: GuardianPredicate['comparison']) => told(await see(pools(pool(7, { fees: [usd], recorded: true })), guardian('REWARDS', WALLET, is('FEES_USD', comparison, '20'))))[NFT(7)]![0];
    expect([await fees('25.00', 'GT'), await fees('5.00', 'GT'), await fees('20.00', 'GT'), await fees('20.00', 'GTE')]).toEqual(['25', 'POSITION_FEES_RECORDED_ONLY', 'POSITION_FEES_RECORDED_ONLY', '20']);
    expect([await fees('25.00', 'LT'), await fees('5.00', 'LT'), await fees('20.00', 'LT'), await fees('20.00', 'LTE')]).toEqual(['25', 'POSITION_FEES_RECORDED_ONLY', '20', 'POSITION_FEES_RECORDED_ONLY']);
  });
});

describe('what a market still has', () => {
  const at = { source: 'FLOFI_ONCHAIN', retrievedAt: NOW.toISOString() } as const;
  const lenders = (available: Readonly<Record<string, string | null | undefined>>): YieldReadPort => ({
    history: async () => ({ ok: false, code: 'HISTORY_UNAVAILABLE' }), markets: async () => { throw new Error('not asked'); },
    byId: async ids => ({ observedAt: NOW.toISOString(), total: 0, sources: [{ ...at, status: 'OK', code: null }], markets: ids.filter(id => id in available).map(id =>
      ({ id, ...at, network: 'base', observedAt: ago(5_000), apy: '4', ...available[id] === undefined ? {} : { availableUsd: available[id] } }) as unknown as YieldMarket) } satisfies YieldMarketsResult) });
  const usdcMarket = `aave-v3:base:${USDC}`, wethMarket = `aave-v3:base:${WETH}`, watched = guardian('LENDING', WALLET, is('MARKET_LIQUIDITY_USD', 'LT', '1000000')), snapshot = snapshotOf(loan, evmScans, { risk: [loanRisk] });
  it('is the lowest among the markets of its deposits, and unknown where one does not say', async () => {
    const seen = await see(snapshot, watched, { yields: lenders({ [usdcMarket]: '900000.50', [wethMarket]: '4000000.00' }) });
    expect(seen.targets[0]!.readings.get('MARKET_LIQUIDITY_USD')).toEqual({ ok: true, value: '900000.5', observedAt: ago(5_000), source: 'FLOFI_ONCHAIN', evidence: 'PUBLIC_READ_ONLY' });
    const other = async (weth: { readonly [market: string]: null | undefined }) => told(await see(snapshot, watched, { yields: lenders({ [usdcMarket]: '1.00', ...weth }) }))[AAVE];
    expect([await other({ [wethMarket]: null }), await other({ [wethMarket]: undefined }), await other({})]).toEqual([['LIQUIDITY_NOT_STATED'], ['LIQUIDITY_NOT_STATED'], ['YIELD_MARKET_NOT_FOUND']]);
    // A Jupiter Lend vault is in no market a source states.
    const vault = snapshotOf([solana(VAULT, 'Jupiter Lend', { symbol: 'SOL' }), solana(VAULT, 'Jupiter Lend', { kind: 'DEBT' })], solanaScans, {}, SOL);
    expect(told(await see(vault, watched, { yields: lenders({}) }, SOL))).toEqual({ [VAULT]: ['LIQUIDITY_NOT_STATED'] });
  });
  it('is asked only when it is compared', async () => {
    const yields = lenders({}), asked = vi.spyOn(yields, 'byId');
    await see(snapshot, guardian('LENDING', WALLET, is('DEBT_USD')), { yields });
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('the owner\'s own wallet, read once', () => {
  const watched = guardian('LENDING', WALLET, is('HEALTH_FACTOR', 'LT', '1.5'));
  const mine = (address: string) => snapshotOf(loan, evmScans, { risk: [{ ...loanRisk, healthFactor: address === OWNER_A.address ? '1.8' : '1.1' }] }, { namespace: 'eip155', address });
  it('refuses an answer about any other wallet, a stale one and one that failed', async () => {
    const nothing = (code: string) => ({ scan: 'UNAVAILABLE', code, targets: [] });
    expect(await see(mine(OWNER_A.address), watched, {}, OWNER_B)).toEqual(nothing('PORTFOLIO_WALLET_MISMATCH'));
    const two = mine(OWNER_A.address);
    expect(await see({ ...two, wallets: [...two.wallets, ...two.wallets] }, watched)).toEqual(nothing('PORTFOLIO_WALLET_MISMATCH'));
    expect(await see({ ...two, observedAt: ago(MAX_AGE_MS.portfolio + 1) }, watched)).toEqual(nothing('PORTFOLIO_STALE'));
    expect(await see({ ok: false, code: 'secret at https://key@host' }, watched)).toEqual(nothing('READING_FAILED'));
    expect(await see({ ok: false, code: 'X' }, watched, { portfolio: async () => { throw new Error('https://key@host'); } })).toEqual(nothing('PORTFOLIO_SOURCE_ERROR'));
    expect(await see({ ok: false, code: 'X' }, watched, { portfolio: null })).toEqual(nothing('PORTFOLIO_UNAVAILABLE'));
  });
  it('says apart that this process had no room to read', async () => {
    for (const code of ['PORTFOLIO_BUSY', 'POSITION_SCAN_BUSY']) expect(await see({ ok: false, code }, watched)).toEqual({ scan: 'UNAVAILABLE', code, busy: true, targets: [] });
    expect(await see({ ok: false, code: 'PORTFOLIO_READ_TIMEOUT' }, watched)).not.toHaveProperty('busy');
  });
  it('asks for the positions alone, once for every Guardian of a wallet, and never mixes two wallets', async () => {
    const portfolio = vi.fn(async ({ address }: { address: string }): Promise<PortfolioSnapshotResult> => ({ ok: true, snapshot: mine(address) })), { guardians } = observerOf({ portfolio, slotWaitMs: 15_000 });
    const ask = (owner: typeof OWNER_A, now = NOW, item = watched) => guardians.observe({ owner, guardian: item, now }).then(seen => told(seen)[AAVE]![0]);
    expect(await Promise.all([ask(OWNER_A), ask(OWNER_B), ask(OWNER_A, later(1_000)), ask(OWNER_A, NOW, guardian('LENDING', position('base', 'Aave V3', AAVE), is('LTV')))])).toEqual(['1.8', '1.1', '1.8', '37.52']);
    expect(portfolio.mock.calls).toEqual([OWNER_A, OWNER_B].map(({ address }) => [{ namespace: 'eip155', address }, { parts: 'POSITIONS', slotWaitMs: 15_000 }]));
    await ask(OWNER_A, later(MEMO_MS.ok + 1));
    expect(portfolio).toHaveBeenCalledTimes(3);
  });
  it('shares the whole snapshot a rule already asked for, also while it is being read, and asks for itself when that one failed', async () => {
    const { parts, ...own } = mine(OWNER_A.address), whole: PortfolioSnapshot = { ...own, rows: [...loan, row({ kind: 'LIQUID', protocol: null, positionId: null, units: '600000000' })] };
    expect(parts).toBe('POSITIONS');
    let answer: PortfolioSnapshotResult = { ok: true, snapshot: whole };
    const portfolio = vi.fn<PortfolioReader>(async (_wallet, ask) => ask?.parts === 'POSITIONS' ? { ok: true, snapshot: mine(OWNER_A.address) } : answer);
    const together = async () => {
      const { rules, guardians } = observerOf({ portfolio }), rule = rules.observe({ owner: OWNER_A, predicates: [balance('a', 'GT', '1')], now: NOW });
      const [read] = await Promise.all([rule, guardians.observe({ owner: OWNER_A, guardian: watched, now: NOW })]);
      return [said(read.get('a')), portfolio.mock.calls.map(([, ask]) => ask?.parts ?? 'ALL')];
    };
    expect((await together())[1]).toEqual(['ALL']);
    portfolio.mockClear(); answer = { ok: false, code: 'PORTFOLIO_BUSY' };
    expect(await together()).toEqual(['PORTFOLIO_BUSY', ['ALL', 'POSITIONS']]);
    // One whose scans did not run says nothing of the positions.
    portfolio.mockClear(); answer = { ok: true, snapshot: { ...whole, coverage: { ...whole.coverage, protocols: whole.coverage.protocols.map(item => ({ ...item, status: 'UNAVAILABLE', observedAt: null })) } } };
    expect((await together())[1]).toEqual(['ALL', 'POSITIONS']);
  });
  it('a read that never ends is a coded failure after its budget, which grows with the wait it was given', async () => {
    vi.useFakeTimers({ now: NOW });
    const never = () => new Promise<never>(() => undefined);
    const settled = async (slotWaitMs: number | undefined, ms: number) => {
      const { guardians } = observerOf({ portfolio: never, ...slotWaitMs ? { slotWaitMs } : {} }), done: GuardianObserved[] = [];
      void guardians.observe({ owner: OWNER_A, guardian: watched, now: NOW }).then(seen => { done.push(seen); });
      await vi.advanceTimersByTimeAsync(ms);
      return done[0] ?? null;
    };
    expect(await settled(undefined, 30_000)).toMatchObject({ scan: 'UNAVAILABLE', code: 'PORTFOLIO_SOURCE_TIMEOUT' });
    expect(await settled(15_000, 30_000)).toBeNull();
    expect(await settled(15_000, 45_000)).toMatchObject({ code: 'PORTFOLIO_SOURCE_TIMEOUT' });
  });
});

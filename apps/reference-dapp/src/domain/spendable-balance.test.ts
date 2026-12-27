// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-002: what of a person's money can be used. Invented wallets, balances and records; every figure is worked out by hand here. */
import { describe, expect, it } from 'vitest';
import { FIXTURE_AT, FIXTURE_CBBTC, FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import type { BitcoinHoldings } from './bitcoin-holdings';
import type { PortfolioSnapshot, SnapshotHolds, SnapshotInput, SnapshotRowInput } from './portfolio-snapshot';
import { signedCents } from './portfolio-intelligence';
import { amountUnits, assetBalances, balanceOverview, balanceSources, HELD_PARTS, spendCheck, type BalanceSource } from './spendable-balance';

const ETH_USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', WSOL = 'So11111111111111111111111111111111111111112', WETH = '0x4200000000000000000000000000000000000006';
const read = (wallet: number, held: SnapshotHolds['held'] = [], inTransit: SnapshotHolds['inTransit'] = []): SnapshotHolds => ({ wallet, code: null, held, inTransit });
const need = (asset: string, units: string, sent = '0', operations = 1) => ({ asset, units, sent, operations });
const usdc = (units: string, more: Partial<SnapshotRowInput> = {}) => fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units, usd: '1', group: 'USDC', ...more });
const snapshotOf = (rows: readonly SnapshotRowInput[], more: Partial<SnapshotInput> = {}): PortfolioSnapshot => fixtureSnapshot({ rows, holds: [read(0), read(1), read(2)], ...more });
const only = (snapshot: PortfolioSnapshot): BalanceSource => { const list = balanceSources(snapshot); expect(list).toHaveLength(1); return list[0]!; };
const sumOf = (source: BalanceSource) => HELD_PARTS.reduce((sum, part) => sum + source.held[part], source.free ?? 0n);

describe('one asset in one wallet on one network', () => {
  it('is free but for what open work needs, what the issuer froze and what is left for network fees', () => {
    expect(only(snapshotOf([usdc('100000000')], { holds: [read(0, [need(`base:${FIXTURE_USDC}`, '40000000', '0', 2)])] }))).toMatchObject({ units: 100_000_000n, free: 60_000_000n, least: 60_000_000n, most: 60_000_000n, gap: null, operations: 2, held: { reserved: 40_000_000n }, freeCents: 6_000n, observedAt: FIXTURE_AT });
    // Base keeps 0.0005 ETH for fees; less than that is all kept.
    const eth = (units: string) => only(snapshotOf([fixtureRow({ symbol: 'ETH', decimals: 18, units, usd: '4000', group: 'ETH' })]));
    expect(eth('10000000000000000')).toMatchObject({ free: 9_500_000_000_000_000n, held: { networkFees: 500_000_000_000_000n } }); expect(eth('400000000000000')).toMatchObject({ free: 0n, held: { networkFees: 400_000_000_000_000n }, gap: null });
    expect(only(snapshotOf([fixtureRow({ wallet: 1, network: 'solana', symbol: 'USDC', address: SOL_USDC, units: '9000000', usd: '1', frozenUnits: '2000000' })]))).toMatchObject({ free: 7_000_000n, held: { frozen: 2_000_000n } });
  });
  it('is never more than its balance, whatever open work asks for', () => {
    expect(only(snapshotOf([usdc('100')], { holds: [read(0, [need(`base:${FIXTURE_USDC}`, '900')])] }))).toMatchObject({ free: 0n, held: { reserved: 100n }, least: 0n, most: 0n });
  });
  it('that was sent and is not settled may still be there: the bounds are apart, and the figure is the lower one', () => {
    expect(only(snapshotOf([usdc('100')], { holds: [read(0, [need(`base:${FIXTURE_USDC}`, '40', '30')])] }))).toMatchObject({ free: 60n, least: 60n, most: 90n, gap: 'OPERATION_UNSETTLED' });
  });
  it('says nothing is sure where nobody read what is held, and tells a wallet that is not proven from a read that failed', () => {
    for (const holds of [[], [{ ...read(0), code: 'HOLDS_UNAVAILABLE' }]]) expect(only(fixtureSnapshot({ rows: [usdc('100')], holds }))).toMatchObject({ free: 100n, least: 0n, most: 100n, gap: 'HOLDS_NOT_READ' });
    expect(only(fixtureSnapshot({ rows: [usdc('100')], holds: [], wallets: fixtureInput().wallets.map(wallet => ({ ...wallet, verified: false })) })).gap).toBe('WALLET_NOT_PROVEN');
  });
  it('that was not read is unknown, and never zero', () => {
    expect(only(snapshotOf([usdc('0', { units: null })]))).toMatchObject({ units: null, free: null, least: 0n, most: null, gap: 'BALANCE_NOT_READ', valueCents: null });
    expect(balanceOverview(snapshotOf([usdc('0', { units: null })]))).toMatchObject({ availableUsd: null, complete: false, gaps: ['BALANCE_NOT_READ'] });
  });
  it('of a share or a scaled token states no free part, and a token outside FloFi\'s list is held and not usable', () => {
    expect(only(snapshotOf([usdc('100', { displayUnits: '105' })]))).toMatchObject({ free: 0n, held: { unknown: 100n }, most: 100n, gap: 'OWN_RULES' });
    expect(only(snapshotOf([usdc('100', { catalog: false, discovery: 'INDEXER' })]))).toMatchObject({ free: 0n, held: { unusable: 100n }, most: 0n, gap: null });
    expect(balanceSources(snapshotOf([usdc('100', { catalog: false, unpriced: 'SUSPECTED_SPAM' }), usdc('100', { kind: 'RECEIPT' })]))).toEqual([]);
  });
  it('SOL and its wrapped token are one identity to the engine: what is needed is taken once, from the coin first', () => {
    const rows = [fixtureRow({ wallet: 1, network: 'solana', symbol: 'SOL', decimals: 9, units: '100000000' }), fixtureRow({ wallet: 1, network: 'solana', symbol: 'wSOL', address: WSOL, decimals: 9, units: '50000000' })];
    const of = (units: string) => balanceSources(snapshotOf(rows, { holds: [read(1, [need('solana:native', units)])] })).map(source => [source.held.reserved, source.held.networkFees, source.free]);
    expect(of('60000000')).toEqual([[60_000_000n, 10_000_000n, 30_000_000n], [0n, 0n, 50_000_000n]]); expect(of('120000000')).toEqual([[100_000_000n, 0n, 0n], [20_000_000n, 0n, 30_000_000n]]);
  });
});

describe('bitcoin', () => {
  const holding = (part: Partial<BitcoinHoldings>): BitcoinHoldings => ({ wallet: 0, confirmedSats: '1000', pendingSats: '-50', spendableSats: '600', reservedSats: '300', protectedSats: '100', observedAt: FIXTURE_AT, code: null, ...part });
  const of = (bitcoin: readonly BitcoinHoldings[]) => only(snapshotOf([fixtureRow({ network: 'bitcoin', symbol: 'BTC', decimals: 8, units: '1000', usd: '100000' })], { holds: [], bitcoin,
    wallets: [{ namespace: 'bip122', address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', verified: true, origin: 'CONNECTED' }], networks: [{ wallet: 0, network: 'bitcoin', status: 'COMPLETE', discovery: 'UNSUPPORTED', observedAt: FIXTURE_AT, code: null }], protocols: [], risk: [] }));
  it('has its plain, reserved and protected outputs, which are the confirmed balance and nothing of the mempool', () => {
    expect(of([holding({})])).toMatchObject({ free: 600n, least: 600n, most: 600n, gap: null, held: { reserved: 300n, protected: 100n, networkFees: 0n } });
  });
  it('is unknown where its outputs were not read or are of another moment, and not usable in a wallet that only receives', () => {
    for (const list of [[], [holding({ spendableSats: null, reservedSats: null, protectedSats: null, code: 'BITCOIN_SPENDABLE_NOT_READ' })], [holding({ spendableSats: '601' })]]) expect(of(list)).toMatchObject({ free: 0n, held: { unknown: 1_000n }, least: 0n, most: 1_000n, gap: 'BITCOIN_NOT_READ' });
    expect(of([holding({ spendableSats: null, reservedSats: null, protectedSats: null, code: 'BITCOIN_WALLET_SIGNING_UNAVAILABLE' })])).toMatchObject({ held: { unusable: 1_000n }, most: 0n, gap: null });
  });
});

describe('all of it', () => {
  it('each amount is in one class only, and the classes add up to what the snapshot says is in the wallets, to the cent', () => {
    const snapshot = snapshotOf([...fixtureInput().rows, usdc('33333333', { wallet: 2, frozenUnits: '1' })], { holds: [read(0, [need(`base:${FIXTURE_USDC}`, '40000001', '7')]), read(1), read(2, [need(`base:${FIXTURE_USDC}`, '3333')])] });
    const sources = balanceSources(snapshot), overview = balanceOverview(snapshot, sources);
    for (const source of sources) { expect(sumOf(source)).toBe(source.units); expect(HELD_PARTS.reduce((sum, part) => sum + source.heldCents![part], source.freeCents!)).toBe(source.valueCents); }
    expect(HELD_PARTS.reduce((sum, part) => sum + signedCents(overview.heldUsd[part])!, signedCents(overview.availableUsd)!)).toBe(signedCents(snapshot.totals.walletUsd));
    // What is deposited, owed or could be collected is no money to pay with: it is in none of them.
    expect(overview).toMatchObject({ deployedUsd: '5000.00', heldUsd: { unusable: '12.00', networkFees: '42.00', reserved: '40.00' } }); expect(sources.map(source => source.asset.symbol)).not.toContain('cbBTC');
  });
  it('holds for any balance, price and need: nothing is lost, counted twice or free beyond the bounds', () => {
    let seed = 7; const next = (limit: number) => { seed = seed * 48_271 % 2_147_483_647; return seed % limit; };
    for (let i = 0; i < 400; i++) {
      const units = String(BigInt(next(2_000_000_000)) * BigInt(1 + next(1_000))), frozen = next(4) ? undefined : String(next(1_000_000_000)), sent = next(1_000_000), price = `${next(5_000)}.${String(next(1_000_000)).padStart(6, '0')}`;
      const source = only(snapshotOf([usdc(units, { price: { usd: price, source: 'COINGECKO', observedAt: FIXTURE_AT }, ...frozen === undefined ? {} : { frozenUnits: frozen } })], { holds: [read(0, [need(`base:${FIXTURE_USDC}`, String(sent + next(2_000_000_000)), String(sent))])] }));
      expect(sumOf(source)).toBe(BigInt(units)); expect(source.least <= source.free! && source.free! <= source.most! && source.most! <= source.units!).toBe(true);
      if (source.valueCents !== null) { const cents = [source.freeCents!, ...HELD_PARTS.map(part => source.heldCents![part])]; expect(cents.every(value => value >= 0n)).toBe(true); expect(cents.reduce((a, b) => a + b, 0n)).toBe(source.valueCents); }
    }
  });
  it('is complete only when everything it covers was read, and zero only then', () => {
    expect(balanceOverview(snapshotOf([usdc('100000000')]))).toMatchObject({ availableUsd: '100.00', complete: true, gaps: [] }); expect(balanceOverview(snapshotOf([]))).toMatchObject({ availableUsd: '0.00', complete: true });
    const down = fixtureInput().networks.map(item => item.network === 'ethereum' ? { ...item, status: 'UNAVAILABLE' as const, code: 'PORTFOLIO_RPC_UNAVAILABLE' } : item);
    expect(balanceOverview(snapshotOf([], { networks: down }))).toMatchObject({ availableUsd: null, complete: false, gaps: ['NETWORK_NOT_READ'] }); expect(balanceOverview(snapshotOf([usdc('100000000')], { networks: down }))).toMatchObject({ availableUsd: '100.00', complete: false });
    expect(balanceOverview(snapshotOf([usdc('5', { price: null, unpriced: 'PRICES_UNAVAILABLE' })]))).toMatchObject({ availableUsd: null, gaps: ['NO_PRICE'] });
    // A question about Base is not made partial by Ethereum.
    expect(balanceOverview(snapshotOf([usdc('100000000')], { networks: down }), undefined, item => item.network === 'base').complete).toBe(true);
  });
  it('says apart what is on its way and what is locked for good, which are in no total', () => {
    const snapshot = snapshotOf([usdc('100000000'), usdc('7000000', { kind: 'LIQUIDITY', protocol: 'Raydium CLMM', positionId: 'p', locked: true })], { holds: [read(0, [], [{ asset: `base:${FIXTURE_USDC}`, units: '25000000', from: 'base', to: 'solana' }])] });
    expect(balanceOverview(snapshot)).toMatchObject({ availableUsd: '100.00', lockedUsd: '7.00', deployedUsd: '0.00', inTransit: [{ wallet: 0, units: '25000000', from: 'base', to: 'solana' }] });
  });
});

describe('one asset over several networks', () => {
  const rows = [usdc('100000000'), usdc('50000000', { wallet: 2, network: 'ethereum', asset: fixtureRow({ network: 'ethereum', symbol: 'USDC', address: ETH_USDC }).asset }), fixtureRow({ wallet: 1, network: 'solana', symbol: 'USDC', address: SOL_USDC, units: '25000000', usd: '1' }),
    // The same letters at another address, and ether beside its wrapped form.
    fixtureRow({ symbol: 'USDC', address: '0x' + 'e'.repeat(40), units: '999000000', usd: '1' }), fixtureRow({ symbol: 'ETH', decimals: 18, units: '1000000000000000000', usd: '4000' }), fixtureRow({ symbol: 'WETH', address: WETH, decimals: 18, units: '2000000000000000000', usd: '4000' })];
  const groups = assetBalances(balanceSources(snapshotOf(rows))), one = (identity: string) => groups.find(group => group.identity === identity)!;
  it('is one line only where the issuer is proven to be the same, with each network and contract still its own', () => {
    expect(one('USDC')).toMatchObject({ units: 175_000_000n, free: 175_000_000n }); expect(one('USDC').sources.map(source => [source.wallet, source.network, source.asset.address])).toEqual([[0, 'base', FIXTURE_USDC], [2, 'ethereum', ETH_USDC], [1, 'solana', SOL_USDC]]);
    expect(one(`base:0x${'e'.repeat(40)}`).units).toBe(999_000_000n); expect(one('ETH').units).toBe(10n ** 18n); expect(one('WETH').units).toBe(2n * 10n ** 18n);
  });
  it('an amount has to be in one wallet on one network: together is another answer, and what was not read is no "no"', () => {
    const list = one('USDC').sources, ask = (amount: string, whole = true, from = list) => spendCheck(from, amount, whole);
    expect(ask('80')).toMatchObject({ verdict: 'ENOUGH', sources: [{ network: 'base' }] }); expect(ask('25')!.sources).toHaveLength(3); expect(ask('150')).toMatchObject({ verdict: 'SPLIT' }); expect(ask('176')).toMatchObject({ verdict: 'NOT_ENOUGH' }); expect(ask('176', false)).toMatchObject({ verdict: 'UNKNOWN', sources: [] });
    expect(ask('0')).toBeNull(); expect(ask('0.0000001')).toBeNull(); expect(ask('1e3')).toBeNull();
    // Between the bounds nobody can say; below and above them the answer is sure.
    const unsure = balanceSources(snapshotOf([usdc('100000000')], { holds: [read(0, [need(`base:${FIXTURE_USDC}`, '40000000', '30000000')])] }));
    expect(['60', '75', '90', '91'].map(amount => ask(amount, true, unsure as BalanceSource[])!.verdict)).toEqual(['ENOUGH', 'UNKNOWN', 'UNKNOWN', 'NOT_ENOUGH']);
    const unproven = balanceSources(fixtureSnapshot({ rows: [usdc('100000000')], holds: [] })) as BalanceSource[]; expect(['1', '101'].map(amount => ask(amount, true, unproven)!.verdict)).toEqual(['UNKNOWN', 'NOT_ENOUGH']);
    // An unread balance may have it.
    expect(ask('500', true, [...list, ...balanceSources(snapshotOf([usdc('0', { units: null })]))] as BalanceSource[])!.verdict).toBe('UNKNOWN');
  });
  it('writes an amount exactly, and refuses one finer than the asset', () => {
    expect([amountUnits('12.5', 6), amountUnits('0012.500000', 6), amountUnits('1.0000001', 6), amountUnits('-1', 6), amountUnits('1,5', 6), amountUnits('1', 18)]).toEqual([12_500_000n, 12_500_000n, null, null, null, 10n ** 18n]);
  });
  it('a deposit, a pool or a wrapped bitcoin never makes a balance of another asset', () => {
    const list = assetBalances(balanceSources(snapshotOf([fixtureRow({ symbol: 'cbBTC', address: FIXTURE_CBBTC, decimals: 8, units: '5', usd: '100000' }), usdc('9', { kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'a' })]))); expect(list.map(item => item.identity)).toEqual([`base:${FIXTURE_CBBTC}`]);
  });
});

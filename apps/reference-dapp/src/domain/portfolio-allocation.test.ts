// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P02, P04, P09): the shares of a portfolio against a target, and the plan that rebalances it. Invented balances, added up by the real snapshot builder. */
import { describe, expect, it } from 'vitest';
import { formsOf, sameAllocation, targetAllocationOf, type TargetAllocation } from '../automations/allocation';
import { FIXTURE_CBBTC, FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import type { SnapshotInput, SnapshotRowInput } from './portfolio-snapshot';
import { measureAllocation, targetCents } from './portfolio-allocation';
import { planRebalance, REBALANCE_STEPS_MAX } from './portfolio-rebalance';

const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', WBTC = '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f';
const usdc = (units: string, more: Partial<SnapshotRowInput> = {}) => fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units, usd: '1', group: 'USDC', ...more });
const eth = (units: string, more: Partial<SnapshotRowInput> = {}) => fixtureRow({ symbol: 'ETH', decimals: 18, units, usd: '4000', group: 'ETH', ...more });
const sol = (units: string) => fixtureRow({ wallet: 1, network: 'solana', symbol: 'SOL', decimals: 9, units, usd: '200', group: 'SOL' });
const solUsdc = (units: string) => fixtureRow({ wallet: 1, network: 'solana', symbol: 'USDC', address: SOL_USDC, units, usd: '1', group: 'USDC' });
const cbBtc = (units: string) => fixtureRow({ symbol: 'cbBTC', address: FIXTURE_CBBTC, decimals: 8, units, usd: '100000' });
const btc = (units: string) => fixtureRow({ wallet: 3, network: 'bitcoin', symbol: 'BTC', decimals: 8, units, usd: '100000', group: 'BTC' });
const base = fixtureInput(), holding = (rows: readonly SnapshotRowInput[], more: Partial<SnapshotInput> = {}) => fixtureSnapshot({ rows, protocols: [], risk: [],
  wallets: [...base.wallets, { namespace: 'bip122', address: 'bc1qfixture', verified: true, origin: 'CONNECTED' }], ...more });
const MIX: TargetAllocation = [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 3_000 }, { coin: 'SOL', bps: 2_000 }];
const measured = (rows: readonly SnapshotRowInput[], target = MIX, more: Partial<SnapshotInput> = {}) => measureAllocation([holding(rows, more)], target);
const swaps = (rows: readonly SnapshotRowInput[], target = MIX) => planRebalance(measured(rows, target)).places.map(place => `${place.network}: ${place.swaps.map(({ from, to, units, cents }) => `${units} ${from.symbol} > ${to.symbol} ${cents}`).join(', ')}`);

describe('a target allocation', () => {
  it('is read only when it adds up to exactly 100%, names each asset once and holds no other field', () => {
    expect(targetAllocationOf(MIX)).toEqual(MIX);
    for (const wrong of [[], [{ coin: 'BTC', bps: 9_999 }], [{ coin: 'BTC', bps: 5_000 }, { coin: 'BTC', bps: 5_000 }], [{ coin: 'DOGE', bps: 10_000 }], [{ coin: 'BTC', bps: 10_000, note: 'x' }], [{ coin: 'BTC', bps: 10_000.5 }], [{ coin: 'BTC', bps: '10000' }],
      [{ token: { network: 'base', mint: '0x123', decimals: 18, symbol: 'X' }, bps: 10_000 }], [{ coin: 'BTC', token: { network: 'base', mint: FIXTURE_CBBTC, decimals: 8, symbol: 'cbBTC' }, bps: 10_000 }], null, 'BTC']) expect(targetAllocationOf(wrong)).toBeNull();
    expect(sameAllocation(MIX, MIX.toReversed())).toBe(true); expect(sameAllocation(MIX, [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 5_000 }])).toBe(false);
  });
  it('knows what a coin is on each network by verified address', () => {
    expect(formsOf({ coin: 'BTC' }).filter(form => form.network === 'base').map(form => form.address)[0]).toBe(FIXTURE_CBBTC); expect(formsOf({ coin: 'BTC' }).find(form => form.network === 'arbitrum-one')?.address).toBe(WBTC);
    expect(formsOf({ coin: 'USDC' }).map(form => form.key)).toContain(`solana:${SOL_USDC}`); expect(formsOf({ coin: 'SOL' })).toHaveLength(1);
  });
});

describe('what the wallets hold against it', () => {
  it('counts liquid balances alone, over every network and wallet, and says the rest apart', () => {
    // $5,000 cbBTC, $3,000 ETH on two networks, $2,000 SOL: exactly the target. What is in Aave, and what is owed, is no part of it.
    const found = measureAllocation([fixtureSnapshot({ rows: [cbBtc('5000000'), eth('500000000000000000'), eth('250000000000000000', { wallet: 2, network: 'ethereum' }), sol('10000000000'), ...base.rows.filter(row => row.protocol === 'Aave V3')] })], MIX);
    expect(found.lines.map(({ symbol, cents, share, drift }) => [symbol, cents, share, drift])).toEqual([['BTC', 500_000n, '50', '0'], ['ETH', 300_000n, '30', '0'], ['SOL', 200_000n, '20', '0']]);
    expect(found).toMatchObject({ totalCents: 1_000_000n, drift: '0', gaps: [], apart: { inProtocols: 500_000n, debt: 150_000n, frozen: 0n } }); expect(found.byNetwork.map(({ network, share }) => [network, share])).toEqual([['base', '70'], ['solana', '20'], ['ethereum', '10']]);
    expect(planRebalance(found)).toMatchObject({ places: [], balanced: true, unresolvedCents: 0n });
  });
  it('gives an asset the target does not name a target of zero, and leaves it out when only the named ones count', () => {
    const rows = [usdc('4000000000'), eth('1000000000000000000')], whole = measured(rows), named = measureAllocation([holding(rows)], MIX, { only: true });
    expect(whole.lines.map(({ symbol, share, drift }) => [symbol, share, drift])).toEqual([['BTC', '0', '-50'], ['ETH', '50', '20'], ['SOL', '0', '-20'], ['USDC', '50', '50']]); expect(whole.drift).toBe('50'); expect(whole.stablecoinShare).toBe('50');
    expect(named.lines.map(({ symbol, share }) => [symbol, share])).toEqual([['BTC', '0'], ['ETH', '100'], ['SOL', '0']]);
  });
  it('never counts a token by its symbol: another contract called cbBTC or USDC is another asset', () => {
    const fake = fixtureRow({ symbol: 'cbBTC', address: `0x${'9'.repeat(40)}`, decimals: 8, units: '5000000', usd: '100000' }), found = measured([fake, eth('1250000000000000000')]);
    expect(found.lines.map(({ target, symbol, share }) => [target?.coin ?? null, symbol, share])).toEqual([['BTC', 'BTC', '0'], ['ETH', 'ETH', '50'], ['SOL', 'SOL', '0'], [null, 'cbBTC', '50']]);
  });
  it('says what is missing instead of valuing it, and takes a frozen part out of what can be moved', () => {
    const rows = [usdc('1000000000', { frozenUnits: '400000000' }), fixtureRow({ symbol: 'WEIRD', address: `0x${'d'.repeat(40)}`, units: '7000000', unpriced: 'PRICES_UNAVAILABLE' })];
    const found = measured(rows, MIX, { networks: base.networks.map(item => item.network === 'ethereum' ? { ...item, status: 'UNAVAILABLE', discovery: 'UNAVAILABLE' } : item) });
    expect(found).toMatchObject({ totalCents: 60_000n, gaps: ['BALANCE_WITHOUT_PRICE', 'NETWORK_NOT_READ'] }); expect(found.apart.frozen).toBe(40_000n);
    expect(measured([])).toMatchObject({ totalCents: 0n, drift: null, farthest: null }); expect(planRebalance(measured([])).places).toEqual([]);
  });
  it('leaves apart a token nobody prices, which anyone can send, and misses one of the catalog or of the target', () => {
    const sent = fixtureRow({ symbol: 'GIFT', address: `0x${'e'.repeat(40)}`, units: '1', catalog: false, discovery: 'INDEXER', unpriced: 'NO_PRICE' }), found = measured([usdc('1000000000'), sent]);
    expect(found).toMatchObject({ gaps: [], unread: { networks: [], symbols: [] }, apart: { unpriced: 1 } }); expect(measured([usdc('1000000000'), { ...sent, catalog: true }])).toMatchObject({ gaps: ['BALANCE_WITHOUT_PRICE'], unread: { symbols: ['GIFT'] } });
    expect(measured([usdc('1000000000'), sent], [{ coin: 'BTC', bps: 5_000 }, { token: { network: 'base', mint: `0x${'e'.repeat(40)}`, decimals: 6, symbol: 'GIFT' }, bps: 5_000 }]).gaps).toEqual(['BALANCE_WITHOUT_PRICE']);
  });
  it('names the networks that did not answer; what the search for other tokens missed is of no matter among known coins alone', () => {
    const networks = base.networks.map(item => item.network === 'ethereum' ? { ...item, discovery: 'PARTIAL' as const } : item), rows = [usdc('1000000000')];
    expect(measured(rows, MIX, { networks })).toMatchObject({ gaps: ['TOKENS_NOT_READ'], unread: { networks: ['ethereum'] } }); expect(measureAllocation([holding(rows, { networks })], MIX, { only: true }).gaps).toEqual([]);
  });
  it('is as old as its balances, whatever the age of the price of a coin whose feed moves once a day', () => {
    const old = usdc('1000000000', { price: { usd: '1', source: 'CHAINLINK', observedAt: '2026-12-20T01:00:00.000Z' } }), found = measured([old]); expect(found.observedAt).toBe('2026-12-20T01:00:00.000Z'); expect(found.readAt).toBe('2026-12-20T12:00:00.000Z');
  });
  it('splits the total to whole cents that add up to it, whatever the weights', () => {
    const thirds: TargetAllocation = [{ coin: 'BTC', bps: 3_333 }, { coin: 'ETH', bps: 3_333 }, { coin: 'SOL', bps: 3_334 }], found = measured([usdc('100010000')], thirds), cents = targetCents(found);
    expect(cents.reduce((sum, item) => sum + item, 0n)).toBe(found.totalCents); expect(cents).toEqual([3_333n, 3_333n, 3_335n, 0n]);
  });
});

describe('the plan that rebalances it', () => {
  it('swaps on the network the surplus is on, into what the asset is there, and never crosses a network', () => {
    // $10,000: $8,000 USDC on Base, $2,000 USDC on Solana. BTC and ETH are bought on Base, SOL on Solana.
    expect(swaps([usdc('8000000000'), solUsdc('2000000000')])).toEqual(['base: 5000000000 USDC > cbBTC 500000, 3000000000 USDC > ETH 300000', 'solana: 2000000000 USDC > SOL 200000']);
    const plan = planRebalance(measured([usdc('10000000000')]));
    expect(plan.places.map(place => place.network)).toEqual(['base']); expect(plan).toMatchObject({ unresolvedCents: 200_000n, reasons: ['OTHER_NETWORK'], driftAfter: '20', balanced: false });
  });
  it('finds the swaps that leave the least undone, when one choice would strand another', () => {
    // Solana can only buy SOL with its dollars; if the dollars of Base were not enough for BTC and ETH too, nothing else could pay for them.
    const plan = planRebalance(measured([usdc('5000000000'), solUsdc('2000000000'), eth('750000000000000000')]));
    expect(plan.unresolvedCents).toBe(0n); expect(plan.driftAfter).toBe('0'); expect(plan.places.flatMap(place => place.swaps.map(swap => `${swap.from.symbol}>${swap.to.symbol}`))).toEqual(['USDC>cbBTC', 'USDC>SOL']);
  });
  it('keeps the coin a network needs for fees, sells no native bitcoin, and says both', () => {
    const all: TargetAllocation = [{ coin: 'USDC', bps: 10_000 }], gas = planRebalance(measured([eth('1000000000000000000', { wallet: 2, network: 'ethereum' })], all));
    expect(gas.places[0]!.swaps[0]!.units).toBe(990_000_000_000_000_000n); expect(gas).toMatchObject({ unresolvedCents: 4_000n, reasons: ['KEPT_FOR_FEES'] });
    expect(planRebalance(measured([btc('10000000')], all))).toMatchObject({ places: [], unresolvedCents: 1_000_000n, reasons: ['NO_SWAP'] });
  });
  it('buys the wrapped bitcoin the wallet holds there already, and sells every last unit of what leaves', () => {
    const tbtc = formsOf({ coin: 'BTC' }).filter(form => form.network === 'base').at(-1)!, held = fixtureRow({ symbol: tbtc.symbol, address: tbtc.address, decimals: tbtc.decimals, units: (10n ** BigInt(tbtc.decimals) / 1_000n).toString(), usd: '100000' });
    const plan = planRebalance(measured([held, usdc('123456789')], [{ coin: 'BTC', bps: 10_000 }]));
    expect(plan.places[0]!.swaps).toMatchObject([{ from: { symbol: 'USDC' }, to: { key: tbtc.key }, units: 123_456_789n }]); expect(plan.balanced).toBe(false); expect(plan.unresolvedCents).toBe(0n);
  });
  it('leaves what is worth less than a swap, a token outside the catalog, and more steps than a workflow holds', () => {
    expect(planRebalance(measured([usdc('500000')], [{ coin: 'ETH', bps: 10_000 }]))).toMatchObject({ places: [], balanced: true });
    const unknown = fixtureRow({ symbol: 'NOPE', address: `0x${'a'.repeat(40)}`, decimals: 18, units: '100000000000000000000', usd: '1', catalog: false, discovery: 'INDEXER' });
    expect(planRebalance(measured([unknown], [{ coin: 'ETH', bps: 10_000 }]))).toMatchObject({ places: [], reasons: ['NO_SWAP'], unresolvedCents: 10_000n });
    const many = Array.from({ length: 10 }, (_, i) => fixtureRow({ symbol: `T${i}`, address: `0x${String(i + 1).repeat(40).slice(0, 40)}`, decimals: 6, units: String((i + 2) * 1_000_000), usd: '1' })), plan = planRebalance(measured(many, [{ coin: 'ETH', bps: 10_000 }]));
    expect(plan.places[0]!.swaps).toHaveLength(REBALANCE_STEPS_MAX); expect(plan.reasons).toEqual(['TOO_MANY']); expect(plan.unresolvedCents).toBe(500n);
  });
  it('is the same plan for the same portfolio, never spends more than is held, and adds up to the cent', () => {
    let seed = 7; const next = (max: number) => { seed = seed * 1_103_515_245 + 12_345 & 0x7fffffff; return seed % max; };
    for (let round = 0; round < 60; round++) {
      const rows = [usdc(String(next(9_000_000_000))), solUsdc(String(next(9_000_000_000))), eth(String(BigInt(next(2_000_000)) * 10n ** 12n)), eth(String(BigInt(next(2_000_000)) * 10n ** 12n), { wallet: 2, network: 'ethereum' }), sol(String(next(2_000_000_000)) + '0'), cbBtc(String(next(9_000_000))), btc(String(next(900_000)))];
      const [a, b] = [1 + next(9_000), 0], c = 1 + next(9_999 - a), target: TargetAllocation = [{ coin: 'BTC', bps: a + b }, { coin: 'ETH', bps: c }, ...a + c < 10_000 ? [{ coin: 'SOL' as const, bps: 10_000 - a - c }] : []], found = measured(rows, target), plan = planRebalance(found);
      expect(JSON.stringify(plan, (_, v: unknown) => typeof v === 'bigint' ? String(v) : v)).toBe(JSON.stringify(planRebalance(measured(rows, target)), (_, v: unknown) => typeof v === 'bigint' ? String(v) : v));
      expect(plan.lines.reduce((sum, line) => sum + line.afterCents, 0n)).toBe(found.totalCents); expect(plan.lines.reduce((sum, line) => sum + line.excessCents, 0n)).toBe(0n);
      for (const { wallet, network, swaps: made } of plan.places) for (const key of new Set(made.map(swap => swap.from.key))) {
        const held = found.lines.flatMap(line => line.holdings).filter(item => item.network === network && item.asset.key === key && item.wallet.address === wallet.address).reduce((sum, item) => sum + item.units, 0n);
        expect(made.filter(swap => swap.from.key === key).reduce((sum, swap) => sum + swap.units, 0n) <= held).toBe(true); expect(made.every(swap => swap.from.network === network && swap.to.network === network && swap.units > 0n)).toBe(true);
      }
      // No asset is taken past its target in either direction.
      for (const { line, targetCents: wanted, afterCents } of plan.lines) expect(line.cents >= wanted ? afterCents >= wanted : afterCents <= wanted).toBe(true);
    }
  });
});

describe('what a rebalance does not swap', () => {
  const SOL_ONLY: TargetAllocation = [{ coin: 'SOL', bps: 10_000 }], solana = (symbol: string, address: string, units: string, usd: string, group?: string) => fixtureRow({ wallet: 1, network: 'solana', symbol, address, units, usd, ...group ? { group } : {} });
  it('a token no prepared workflow can name stays, and the others are swapped without it', () => {
    // One of them in the list would refuse the whole workflow: a token of Solana's verified list, and SOL wrapped in its own account.
    const jup = solana('JUP', 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', '50000000', '1'), wrapped = fixtureRow({ wallet: 1, network: 'solana', symbol: 'WSOL', address: 'So11111111111111111111111111111111111111112', decimals: 9, units: '1000000000', usd: '200', group: 'SOL' });
    expect(swaps([solUsdc('1000000000'), jup], SOL_ONLY)).toEqual(['solana: 1000000000 USDC > SOL 100000']); expect(planRebalance(measured([solUsdc('1000000000'), jup], SOL_ONLY))).toMatchObject({ unresolvedCents: 5_000n, reasons: ['NO_SWAP'] });
    expect(planRebalance(measured([wrapped], [{ coin: 'USDC', bps: 10_000 }]))).toMatchObject({ places: [], reasons: ['NO_SWAP'] });
    const stock = fixtureRow({ network: 'robinhood', symbol: 'PLTR', address: `0x${'7'.repeat(40)}`, decimals: 18, units: '1000000000000000000', usd: '100' }); expect(planRebalance(measured([stock], [{ coin: 'ETH', bps: 10_000 }]))).toMatchObject({ places: [], reasons: ['NO_SWAP'] });
  });
  it('an asset that no swap can buy is not said to be on another network', () => {
    const target: TargetAllocation = [{ token: { network: 'solana', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', decimals: 6, symbol: 'JUP' }, bps: 10_000 }];
    expect(planRebalance(measured([solUsdc('1000000000')], target))).toMatchObject({ places: [], unresolvedCents: 100_000n, reasons: ['NO_SWAP'] });
  });
  it('always says why something is left, also when it is many small ones or more swaps than one workflow holds', () => {
    const small = [1, 2, 3].map(i => fixtureRow({ symbol: `T${i}`, address: `0x${String(i).repeat(40)}`, units: '900000', usd: '1', catalog: false, discovery: 'INDEXER' }));
    expect(planRebalance(measured([eth('25000000000000000'), ...small], [{ coin: 'ETH', bps: 10_000 }]))).toMatchObject({ places: [], unresolvedCents: 270n, balanced: false, reasons: ['TOO_SMALL'] });
    const many = Array.from({ length: REBALANCE_STEPS_MAX + 1 }, (_, i) => fixtureRow({ symbol: `T${i}`, address: `0x${(i + 1).toString(16).repeat(40)}`, units: '100000000', usd: '1' }));
    expect(planRebalance(measured([...many, solUsdc('1000000000')], [{ coin: 'ETH', bps: 10_000 }])).reasons).toEqual(['OTHER_NETWORK', 'TOO_MANY']); expect(planRebalance(measured(many, [{ coin: 'ETH', bps: 10_000 }])).reasons).toEqual(['TOO_MANY']);
  });
});

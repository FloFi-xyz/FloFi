// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P02): the amounts a Guardian prepares for a loan, against the repository's own engines and never against themselves. Aave: the estimators Review
 * runs (`estimateRepay`, `estimateWithdraw`) and Aave's own account aggregates, over many deterministic accounts. Kamino and Jupiter Lend: the real compilers simulating the exact
 * amount on their MOCKED chains, seeded with mainnet account bytes. No network, no wallet.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AAVE_V3_MARKETS, aaveReserveProfile, JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET, type AaveLendingProfile, type SolanaLendingMarket } from '@defi-workflow-engine/action-registry';
import { aaveAccountTotals, borrowHealthFactor, createMockedJupiterLendChain, createMockedKaminoChain, createMockedSolanaWallet, discoverAaveReserves, discoverSolanaLendingPositions, estimateRepay, estimateWithdraw,
  readSolanaLendingMarkets, reserveFlags, simulateJupiterLending, simulateKaminoLending, type AavePosition, type BorrowState, type JupiterVaultPositionView, type KaminoObligationView, type MockedJupiterLendOptions,
  type SolanaLendingMarketView, type SupplyState } from '@defi-workflow-engine/reference-compiler';
import { createSolanaLendingNode, type SemanticWorkflow, type SolanaLendingOperation } from '@defi-workflow-engine/workflow-contracts';
import { aaveReserveConfig, createAaveMarketFixture, type AaveFixturePosition, type AaveFixtureReserve } from '../../../../packages/reference-compiler/test/aave-market-fixture';
import { solanaLendingJson } from '../server/solana-lending-reads';
import { solanaLendingPositionView } from '../server/defi-positions-solana-lending';
import type { LendingPositionView } from './solana-lending-positions';
import { aaveLoan, afterCollateral, afterRepay, atGoal, keepsMargin, measured, REPAY_DUST, repayUnits, restoreOptions, solanaLoan, withdrawUnits, type Loan, type LoanAsset, type LoanView, type RestoreGoal } from './lending-restore';

/** A deterministic stream: the same accounts on every run. */
function stream(seed: bigint) {
  let state = seed;
  const next = () => (state = (state * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n)) >> 11n;
  return { below: (limit: bigint) => next() % limit, between: (low: bigint, high: bigint) => low + next() % (high - low + 1n), pick: <T,>(list: readonly T[]) => list[Number(next() % BigInt(list.length))]! };
}
const WAD = 10n ** 18n, RAY = 10n ** 27n, health = (value: string) => { const [whole = '0', part = ''] = value.split('.'); return BigInt(whole + part.padEnd(18, '0')); };
const viewOf = (read: ReturnType<typeof aaveLoan>): LoanView => { if (!read.ok) throw new Error(read.code); return read.view; };

// ── Aave ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const CHAIN = 'eip155:8453', OWNER = `0x${'2'.repeat(40)}`;
const profileOf = (symbol: string) => aaveReserveProfile(CHAIN, AAVE_V3_MARKETS.find(m => m.chain === CHAIN)!.reserves.find(r => r.symbol === symbol)!.asset);
const TOKENS = ['WETH', 'USDC', 'cbBTC', 'GHO'].map(profileOf);
type Held = { readonly profile: AaveLendingProfile; readonly supplied: bigint; readonly debt: bigint; readonly collateral: boolean; readonly price: bigint; readonly lt: bigint; readonly index: bigint };
const configOf = (held: Held) => aaveReserveConfig({ ltvBps: Number(held.lt - 300n), liquidationThresholdBps: Number(held.lt), decimals: held.profile.decimals });
/** The account Aave reports for these reserves, read by FloFi's own market reader from a scripted market. */
async function marketOf(held: readonly Held[], change: { readonly eMode?: bigint; readonly reserve?: Partial<AaveFixtureReserve>; readonly extra?: readonly string[] } = {}) {
  const reserves = new Map(held.map(h => [h.profile.asset, { config: configOf(h), price: h.price, ...change.reserve } as AaveFixtureReserve]));
  const positions = new Map(held.map(h => [h.profile.asset, { supplied: h.supplied, debt: h.debt, collateral: h.collateral, wallet: 0n } as AaveFixturePosition]));
  const fixture = createAaveMarketFixture(CHAIN, { reserves, account: { owner: OWNER, positions, ...change.eMode !== undefined ? { eMode: change.eMode } : {} }, ...change.extra ? { extraListed: change.extra } : {} });
  return discoverAaveReserves(fixture.rpc, CHAIN, OWNER);
}
/** The state Review reads for one reserve of the same account, shares and index included. */
function stateOf(held: readonly Held[], own: Held): SupplyState {
  const totals = aaveAccountTotals(held.map(h => ({ collateral: h.collateral, supplied: h.supplied, debt: h.debt, price: h.price, scale: 10n ** BigInt(h.profile.decimals), ltv: h.lt - 300n, liquidationThreshold: h.lt })));
  const bits = held.reduce((sum, h) => sum | (h.collateral && h.supplied ? 2n : 0n) << 2n * BigInt(h.profile.reserveId) | (h.debt ? 1n : 0n) << 2n * BigInt(h.profile.reserveId), 0n);
  const config = configOf(own).toString();
  const positions = held.filter(h => h !== own && (h.supplied > 0n && h.collateral || h.debt > 0n)).map((h): AavePosition => ({ reserveId: String(h.profile.reserveId), asset: h.profile.asset, decimals: String(h.profile.decimals),
    collateral: h.collateral && h.supplied > 0n, borrowing: h.debt > 0n, supplied: h.supplied.toString(), debt: h.debt.toString(), price: h.price.toString(), ltvBps: String(h.lt - 300n), liquidationThresholdBps: String(h.lt),
    debtCeiling: '0', siloed: false, reserveConfiguration: configOf(h).toString() }));
  const shares = (units: bigint) => (units * RAY + own.index - 1n) / own.index;
  const borrow = { collateralBase: totals.collateralBase.toString(), debtBase: totals.debtBase.toString(), availableBorrowBase: '0', liquidationThresholdBps: totals.liquidationThresholdBps.toString(), ltvBps: totals.ltvBps.toString(),
    healthFactor: borrowHealthFactor(totals.collateralBase.toString(), totals.liquidationThresholdBps.toString(), totals.debtBase.toString()), price: own.price.toString(), baseCurrencyUnit: '100000000', reserveConfiguration: config,
    userConfiguration: bits.toString(), liquidity: (10n ** 40n).toString(), debt: own.debt.toString(), scaledDebt: shares(own.debt).toString(), debtIndex: own.index.toString(), variableDebtToken: own.profile.variableDebtToken, eMode: '0',
    debtTotalSupply: '0', codeHash: '0x00', ...positions.length ? { positions } : {} } satisfies BorrowState;
  return { block: 1, blockHash: `0x${'1'.repeat(64)}`, account: OWNER, allowance: '0', balance: '0', nativeBalance: '0', nonce: '0', gasPrice: '1', scaledPosition: shares(own.supplied).toString(), position: own.supplied.toString(),
    index: own.index.toString(), deploymentHash: '0x00', observedAt: '2026-12-23T00:00:00.000Z', reserveConfiguration: config, borrow };
}
/** The account after `change` base units of one reserve entered it, by Aave's own aggregates. */
function healthAfterSupply(held: readonly Held[], own: Held, change: bigint): { readonly factor: bigint; readonly debt: bigint; readonly worth: bigint } {
  const t = aaveAccountTotals(held.map(h => ({ collateral: h.collateral, supplied: h.supplied + (h === own ? change : 0n), debt: h.debt, price: h.price, scale: 10n ** BigInt(h.profile.decimals), ltv: h.lt - 300n, liquidationThreshold: h.lt })));
  return { factor: BigInt(borrowHealthFactor(t.collateralBase.toString(), t.liquidationThresholdBps.toString(), t.debtBase.toString())), debt: t.debtBase, worth: t.collateralBase };
}
/** An account with two or three reserves: what backs it is worth between $1,000 and $1,000,000, and it is between healthy and close to its liquidation. */
function account(random: ReturnType<typeof stream>): readonly Held[] {
  const price = { WETH: random.between(1_000n, 5_000n), USDC: 1n, cbBTC: random.between(40_000n, 150_000n), GHO: 1n } as Record<string, bigint>;
  const units = (profile: AaveLendingProfile, usd: bigint, at: bigint) => usd * 10n ** BigInt(profile.decimals + 8) / at;
  const made = TOKENS.slice(0, Number(random.between(2n, 4n))).map(profile => ({ profile, price: price[profile.symbol]! * 10n ** 8n + random.below(10n ** 6n), lt: random.between(6_500n, 8_900n), index: RAY + random.below(RAY) }));
  const collateral = made.map((m, i) => i === 0 || random.below(2n) === 1n ? units(m.profile, random.between(1_000n, 1_000_000n), m.price) + random.below(1_000n) : 0n);
  const worth = made.reduce((sum, m, i) => sum + collateral[i]! * m.price * m.lt / 10n ** BigInt(m.profile.decimals + 12), 0n);
  // The debts together weigh between a fifth of what would liquidate the account and nearly all of it.
  const total = worth * random.between(200n, 990n) / 1_000n, split = random.below(2n) === 1n ? random.between(100n, 900n) : 1_000n, last = made.length - 1;
  return made.map((m, i) => ({ ...m, supplied: collateral[i]!, collateral: collateral[i]! > 0n, debt: i === last ? units(m.profile, total * split / 1_000n, m.price) : i === last - 1 && split < 1_000n ? units(m.profile, total * (1_000n - split) / 1_000n, m.price) : 0n }));
}
const GOALS: readonly RestoreGoal[] = ['1.05', '1.2', '1.5', '1.7533', '2', '3', '10'].map(value => ({ metric: 'HEALTH_FACTOR', value }));

describe('Aave V3: the least that takes the account to its owner\'s target', () => {
  it('repays what the estimator of Review then measures at the target, and one part in two thousand less does not reach it', async () => {
    const random = stream(11n);
    let reached = 0, refused = 0;
    for (let round = 0; round < 120; round += 1) {
      const held = account(random), view = viewOf(aaveLoan(await marketOf(held))), goal = random.pick(GOALS), target = health(goal.value);
      for (const own of held.filter(h => h.debt > 0n)) {
        const item = view.debts.find(debt => debt.address === own.profile.asset)!, state = stateOf(held, own).borrow!, amount = repayUnits(view.loan, goal, item.leg, REPAY_DUST);
        if (atGoal(view.loan, goal)) { expect(BigInt(state.healthFactor)).toBeGreaterThanOrEqual(target); continue; }
        if (amount === null) {
          // Even all that Aave lets FloFi repay of this debt leaves the account short of the target.
          refused += 1;
          if (own.debt > REPAY_DUST + 3n) expect(BigInt(estimateRepay((own.debt - REPAY_DUST - 3n).toString(), state, own.profile).healthFactorAfter)).toBeLessThan(target * 10_002n / 10_000n);
          continue;
        }
        reached += 1;
        expect(BigInt(estimateRepay(amount.toString(), state, own.profile).healthFactorAfter), `${round} ${own.profile.symbol} ${goal.value}`).toBeGreaterThanOrEqual(target);
        const less = amount - own.debt / 2_000n - 10n;
        if (less > 0n) expect(BigInt(estimateRepay(less.toString(), state, own.profile).healthFactorAfter), `${round} least`).toBeLessThan(target);
      }
    }
    expect([reached > 60, refused > 5]).toEqual([true, true]);
  });

  it('adds collateral until Aave\'s own aggregates are at the target, and one part in a thousand less does not reach it', async () => {
    const random = stream(23n);
    let reached = 0;
    for (let round = 0; round < 120; round += 1) {
      const held = account(random), view = viewOf(aaveLoan(await marketOf(held))), goal = random.pick(GOALS), target = health(goal.value);
      if (atGoal(view.loan, goal)) continue;
      const options = restoreOptions(view, 'ADD_COLLATERAL', goal);
      expect(options.map(option => option.item.address).sort()).toEqual(held.filter(h => h.collateral).map(h => h.profile.asset).sort());
      for (const option of options) {
        const own = held.find(h => h.profile.asset === option.item.address)!, after = healthAfterSupply(held, own, option.units);
        reached += 1;
        expect(after.factor, `${round} ${own.profile.symbol} ${goal.value}`).toBeGreaterThanOrEqual(target);
        // The interest room and what the protocol's average can lose are all that is added beyond the exact amount.
        const slack = (after.worth / 1_000n) * 10n ** BigInt(own.profile.decimals) / own.price + 10n;
        if (option.units > slack) expect(healthAfterSupply(held, own, option.units - slack).factor, `${round} least`).toBeLessThan(target);
        expect(health(measured(option.after, 'HEALTH_FACTOR')!)).toBeLessThanOrEqual(after.factor + WAD / 10_000n);
      }
    }
    expect(reached).toBeGreaterThan(80);
  });

  it('reaches a loan-to-value target too, by a repayment or by collateral', async () => {
    const random = stream(37n);
    let reached = 0;
    for (let round = 0; round < 60; round += 1) {
      const held = account(random), view = viewOf(aaveLoan(await marketOf(held))), goal: RestoreGoal = { metric: 'LTV', value: random.pick(['12.5', '30', '45', '60.25']) };
      const bps = health(goal.value) / 10n ** 14n;
      if (atGoal(view.loan, goal)) continue;
      for (const kind of ['REPAY', 'ADD_COLLATERAL'] as const) for (const option of restoreOptions(view, kind, goal)) {
        const own = held.find(h => h.profile.asset === option.item.address)!;
        const debt = kind === 'REPAY' ? BigInt(estimateRepay(option.units.toString(), stateOf(held, own).borrow!, own.profile).debtAfterBase) : healthAfterSupply(held, own, 0n).debt;
        const worth = kind === 'REPAY' ? healthAfterSupply(held, own, 0n).worth : healthAfterSupply(held, own, option.units).worth;
        reached += 1;
        expect(debt * 1_000_000n, `${round} ${kind}`).toBeLessThanOrEqual(worth * bps);
        expect(debt * 1_000_000n * 1_002n, `${round} ${kind} least`).toBeGreaterThan(worth * bps * 1_000n);
      }
    }
    expect(reached).toBeGreaterThan(40);
  });

  it('takes out at most what the withdrawal estimator accepts, also after the collateral lost half a percent of its price', async () => {
    const random = stream(41n);
    let partial = 0, none = 0;
    for (let round = 0; round < 160; round += 1) {
      const held = account(random), view = viewOf(aaveLoan(await marketOf(held)));
      for (const item of view.collateral) {
        const own = held.find(h => h.profile.asset === item.address)!, amount = withdrawUnits(view.loan, item.leg), state = stateOf(held, own);
        // A hundredth of what the debt needs behind it is left on purpose; well beyond it the estimator refuses as well.
        const more = amount + view.loan.debt / 30n * 10n ** BigInt(own.profile.decimals) / own.price;
        if (more < own.supplied) expect(() => estimateWithdraw(more.toString(), state, own.profile), `${round} most`).toThrow('WITHDRAW_UNSAFE_HEALTH_FACTOR');
        if (amount === 0n) { none += 1; continue; }
        const taken = amount < own.supplied ? amount : own.supplied - REPAY_DUST;
        expect(BigInt(estimateWithdraw(taken.toString(), state, own.profile).healthFactorAfter), `${round}`).toBeGreaterThanOrEqual(2n * WAD);
        if (amount === own.supplied) continue;
        partial += 1;
        const fallen = held.map(h => h.collateral ? { ...h, price: h.price * 995n / 1_000n } : h), same = fallen.find(h => h.profile.asset === own.profile.asset)!;
        // A coin that is also the debt fell with it, and then the account only got better.
        if (!own.debt) expect(() => estimateWithdraw(taken.toString(), stateOf(fallen, same), own.profile), `${round} drift`).not.toThrow();
      }
    }
    expect([partial > 10, none > 40]).toEqual([true, true]);
  });

  it('does not read an account it only knows in part, one in E-Mode, or one without a price', async () => {
    const held = account(stream(5n)), listed = held.map(h => h.profile.asset);
    expect(aaveLoan(await marketOf(held)).ok).toBe(true);
    expect(aaveLoan(await marketOf(held, { eMode: 1n }))).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_EMODE' });
    // An asset FloFi does not register, in which nobody could say the account holds nothing.
    expect(aaveLoan(await marketOf(held, { extra: [`0x${'9'.repeat(40)}`] }))).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_POSITION_UNREADABLE' });
    expect(aaveLoan(await marketOf(held, { reserve: { price: null } }))).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_POSITION_UNREADABLE' });
    const nobody = { ...await marketOf(held) } as { account?: unknown };
    delete nobody.account;
    expect(aaveLoan(nobody as Parameters<typeof aaveLoan>[0]).ok).toBe(false);
    expect(new Set(listed).size).toBe(held.length);
  });

  it('keeps a reserve that is full, paused or no collateral out of the choices, and still repays a frozen one', async () => {
    const [weth, usdc] = [TOKENS[0]!, TOKENS[1]!], held: readonly Held[] = [{ profile: weth, supplied: 10n ** 18n, debt: 0n, collateral: true, price: 3_000n * 10n ** 8n, lt: 8_300n, index: RAY },
      { profile: usdc, supplied: 500_000_000n, debt: 2_000_000_000n, collateral: false, price: 10n ** 8n, lt: 7_800n, index: RAY }], goal: RestoreGoal = { metric: 'HEALTH_FACTOR', value: '2' };
    const base = aaveReserveConfig({ ltvBps: 8_000, liquidationThresholdBps: 8_300, decimals: 18 });
    const read = async (config: bigint, scaledSupply = 0n) => viewOf(aaveLoan(await discoverAaveReserves(createAaveMarketFixture(CHAIN, { reserves: new Map([[weth.asset, { config, price: 3_000n * 10n ** 8n, scaledSupply }],
      [usdc.asset, { config: aaveReserveConfig({ ltvBps: 7_500, liquidationThresholdBps: 7_800, decimals: 6, frozen: true }), price: 10n ** 8n }]]), account: { owner: OWNER, positions: new Map(held.map(h => [h.profile.asset, { supplied: h.supplied,
      debt: h.debt, collateral: h.collateral, wallet: 0n }])) } }).rpc, CHAIN, OWNER)));
    const open = await read(base);
    expect(open.idle.map(item => item.symbol)).toEqual(['USDC']);
    expect(restoreOptions(open, 'ADD_COLLATERAL', goal).map(option => option.item.symbol)).toEqual(['WETH']);
    expect(restoreOptions(open, 'REPAY', goal).map(option => option.item.symbol)).toEqual(['USDC']);
    // 1,000 WETH is the cap and all but one hundredth of a WETH is used.
    const capped = await read(aaveReserveConfig({ ltvBps: 8_000, liquidationThresholdBps: 8_300, decimals: 18, supplyCap: 1_000n }), 999_990n * 10n ** 15n);
    expect(capped.collateral[0]!.takes).toBe(10n ** 16n);
    expect(restoreOptions(capped, 'ADD_COLLATERAL', goal)).toEqual([]);
    expect(reserveFlags(base).liquidationThreshold).toBe(8_300n);
  });
});

// ── Solana ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const market = (id: string) => [...KAMINO_LEND_MAINNET.markets, ...JUPITER_LEND_MAINNET.markets].find(item => item.id === id)!;
function lendingWorkflow(target: SolanaLendingMarket, operation: SolanaLendingOperation, amount: bigint, position: string): SemanticWorkflow {
  const asset = target.product === 'JUPITER_VAULT' ? operation === 'supply' || operation === 'withdraw' ? target.collateral : target.debt : target.asset;
  return { schemaVersion: '1.0.0', workflowId: 'wf-restore', revision: 1, resourceEdges: [], nodes: [createSolanaLendingNode('node-001', { chain: KAMINO_LEND_MAINNET.chain, protocol: target.protocol, operation, market: target.address,
    asset: { mint: asset.mint, decimals: asset.decimals, program: 'spl-token' }, amount: amount.toString(), mode: 'EXACT', position })] } as SemanticWorkflow;
}
type Rpc = Parameters<typeof readSolanaLendingMarkets>[0];
async function readSolana(rpc: Rpc, owner: string, protocol: 'kamino-lend' | 'jupiter-lend', now: number): Promise<{ readonly position: LendingPositionView; readonly markets: readonly SolanaLendingMarketView[]; readonly view: LoanView }> {
  const read = solanaLendingJson(await readSolanaLendingMarkets(rpc, [protocol], now, { provenance: 'MOCKED' }));
  const found = solanaLendingJson(await discoverSolanaLendingPositions(rpc, owner, [protocol], now)).positions[0]!;
  const byMarket = new Map(read.markets.map(item => [item.marketId, item])), position = solanaLendingPositionView(found, owner, { byMarket, observedAt: null, slot: null, unavailable: null }, new Date(now))!;
  return { position, markets: read.markets, view: viewOf(solanaLoan(position, read.markets)) };
}
const only = (options: readonly { readonly item: LoanAsset; readonly units: bigint; readonly after: Loan }[]) => { expect(options).toHaveLength(1); return options[0]!; };

describe('Kamino Lend: the same amounts, simulated by the real compiler on the MOCKED Main Market', () => {
  // The moment of the captured reserves: Kamino's own age limit makes a later price an old one, which FloFi does not read.
  const NOW = Date.parse('2026-11-29T03:32:00.000Z'), SOL = market('kamino-main-sol'), USDC = market('kamino-main-usdc'), USDT = market('kamino-main-usdt');
  function setup(borrows: readonly { readonly reserve: string; readonly amount: bigint }[]) {
    const chain = createMockedKaminoChain(), { owner } = createMockedSolanaWallet();
    chain.fundWallet(owner, 500_000_000_000n);
    for (const item of [USDC, USDT]) chain.fundToken(owner, (item as { asset: { mint: string } }).asset.mint, 1_000_000_000_000n);
    chain.seedObligation(owner, { deposits: [{ reserve: SOL.address, liquidity: 20_000_000_000n }], borrows });
    return { chain, owner };
  }
  it.each(['20', '30', '37.5', '49.99'])('repays the USDC debt, or adds SOL, down to a loan-to-value of %s%%', async value => {
    const { chain, owner } = setup([{ reserve: USDC.address, amount: 1_500_000_000n }]), { position, view } = await readSolana(chain.rpc, owner, 'kamino-lend', NOW);
    const goal: RestoreGoal = { metric: 'LTV', value };
    const before = BigInt(position.risk.model === 'KAMINO_LTV' ? position.risk.ltvBps! : 0), goalBps = health(value) / 10n ** 16n;
    expect(before).toBeGreaterThan(goalBps);
    expect(atGoal(view.loan, goal)).toBe(false);
    for (const [kind, operation, target] of [['REPAY', 'repay', USDC], ['ADD_COLLATERAL', 'supply', SOL]] as const) {
      const option = only(restoreOptions(view, kind, goal));
      const simulate = (amount: bigint) => simulateKaminoLending(lendingWorkflow(target, operation, amount, position.ref.positionId), owner, chain.rpc, NOW);
      const after = (await simulate(option.units)).after as KaminoObligationView, less = (await simulate(option.units * 995n / 1_000n)).after as KaminoObligationView;
      expect(after.ltvBps, kind).toBeLessThanOrEqual(Number(goalBps));
      expect(less.ltvBps!, `${kind} least`).toBeGreaterThanOrEqual(Number(goalBps));
      expect(measured(option.after, 'LTV')).toMatch(/^[0-9]{1,2}(?:\.[0-9]{1,4})?$/);
    }
  });
  it('weighs a debt by its borrow factor, names no choice when neither debt is enough by itself, and gives both when either is', async () => {
    const { chain, owner } = setup([{ reserve: USDC.address, amount: 700_000_000n }, { reserve: USDT.address, amount: 700_000_000n }]);
    const { position, view } = await readSolana(chain.rpc, owner, 'kamino-lend', NOW);
    const measuredBps = position.risk.model === 'KAMINO_LTV' ? position.risk.ltvBps! : 0;
    expect(health(measured(view.loan, 'LTV')!) / 10n ** 16n - BigInt(measuredBps)).toBeLessThanOrEqual(1n);
    const near: RestoreGoal = { metric: 'LTV', value: String((BigInt(measuredBps) * 4n / 5n) / 100n) };
    expect(restoreOptions(view, 'REPAY', near).map(option => option.item.symbol).sort()).toEqual(['USDC', 'USDT']);
    expect(restoreOptions(view, 'REPAY', { metric: 'LTV', value: '5' })).toEqual([]);
  });
  it('takes out no more collateral than Kamino\'s own check of FloFi\'s margin accepts', async () => {
    const { chain, owner } = setup([{ reserve: USDC.address, amount: 300_000_000n }]), { position, view } = await readSolana(chain.rpc, owner, 'kamino-lend', NOW);
    const amount = withdrawUnits(view.loan, view.collateral[0]!.leg);
    expect(amount).toBeGreaterThan(0n);
    const simulate = (units: bigint) => simulateKaminoLending(lendingWorkflow(SOL, 'withdraw', units, position.ref.positionId), owner, chain.rpc, NOW);
    expect((await simulate(amount)).risk).toMatchObject({ applies: true, passed: true });
    await expect(simulate(amount * 103n / 100n)).rejects.toThrow('KAMINO_LEND_RISK_LIMIT_EXCEEDED');
  });
  it('is unreadable when a rate the weight needs was not read, or when FloFi cannot manage the obligation', async () => {
    const { chain, owner } = setup([{ reserve: USDC.address, amount: 300_000_000n }]), { position, markets } = await readSolana(chain.rpc, owner, 'kamino-lend', NOW);
    expect(solanaLoan(position, [])).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_POSITION_UNREADABLE' });
    expect(solanaLoan({ ...position, manageable: false }, markets).ok).toBe(false);
    expect(solanaLoan({ ...position, supplied: position.supplied.map(entry => ({ ...entry, units: null })) }, markets).ok).toBe(false);
    // An old price makes the loan unreadable, and a deposit nobody borrowed against is still only its amount.
    expect(solanaLoan({ ...position, supplied: position.supplied.map(entry => ({ ...entry, valueUsd: null })), collateralValue: null }, markets).ok).toBe(false);
    const free = solanaLoan({ ...position, borrowed: [], collateralValue: null, supplied: position.supplied.map(entry => ({ ...entry, valueUsd: null })) }, markets);
    expect(free.ok && free.view.idle.map(item => [item.market, item.leg.units])).toEqual([['kamino-main-sol', BigInt(position.supplied[0]!.units!)]]);
  });
});

describe('Jupiter Lend: the same amounts, simulated by the real compiler on the MOCKED vaults', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../../../packages/reference-compiler/test/fixtures/jupiter-lend-mainnet-accounts.json', import.meta.url), 'utf8')) as { capturedAt: string; accounts: NonNullable<MockedJupiterLendOptions['seed']> };
  const VAULT = market('jupiter-lend-vault-1');
  function setup(debt: bigint) {
    const chain = createMockedJupiterLendChain({ seed: fixture.accounts, nowSeconds: Math.floor(Date.parse(fixture.capturedAt) / 1000) + 120 }), { owner } = createMockedSolanaWallet();
    const now = Number(chain.state.now) * 1000;
    chain.fundWallet(owner, 500_000_000_000n);
    chain.fundToken(owner, VAULT.product === 'JUPITER_VAULT' ? VAULT.debt.mint : '', 1_000_000_000_000n);
    chain.createPosition(owner, 1, { collateral: 20_000_000_000n, debt });
    return { chain, owner, now };
  }
  it.each(['15', '25', '33.3', '40'])('repays the vault\'s debt, or adds its collateral, down to a debt ratio of %s%%', async value => {
    const { chain, owner, now } = setup(1_300_000_000n), { position, view } = await readSolana(chain.rpc, owner, 'jupiter-lend', now), goal: RestoreGoal = { metric: 'LTV', value };
    const goalBps = Number(health(value) / 10n ** 16n);
    expect(atGoal(view.loan, goal)).toBe(false);
    for (const [kind, operation] of [['REPAY', 'repay'], ['ADD_COLLATERAL', 'supply']] as const) {
      const option = only(restoreOptions(view, kind, goal));
      const simulate = (amount: bigint) => simulateJupiterLending(lendingWorkflow(VAULT, operation, amount, position.ref.positionId), owner, chain.rpc, chain.ports, now);
      const after = (await simulate(option.units)).after as JupiterVaultPositionView, less = (await simulate(option.units * 99n / 100n)).after as JupiterVaultPositionView;
      expect(after.debtRatioBps, kind).toBeLessThanOrEqual(goalBps);
      expect(less.debtRatioBps!, `${kind} least`).toBeGreaterThanOrEqual(goalBps);
    }
  });
  it('takes out no more collateral than the vault\'s margin accepts, and all of it without a debt', async () => {
    const { chain, owner, now } = setup(300_000_000n), { position, view } = await readSolana(chain.rpc, owner, 'jupiter-lend', now), amount = withdrawUnits(view.loan, view.collateral[0]!.leg);
    const simulate = (units: bigint) => simulateJupiterLending(lendingWorkflow(VAULT, 'withdraw', units, position.ref.positionId), owner, chain.rpc, chain.ports, now);
    expect((await simulate(amount)).risk).toMatchObject({ applies: true, passed: true });
    await expect(simulate(amount * 103n / 100n)).rejects.toThrow('JUPITER_LEND_RISK_LIMIT_EXCEEDED');
    const free = setup(0n), whole = await readSolana(free.chain.rpc, free.owner, 'jupiter-lend', free.now);
    expect([whole.view.loan.debt, withdrawUnits(whole.view.loan, whole.view.idle[0]!.leg)]).toEqual([0n, BigInt(whole.position.supplied[0]!.units!)]);
  });
});

describe('the arithmetic at its edges', () => {
  const loan: Loan = { worth: 1_000_00000000n, debt: 500_00000000n, thresholdBps: 8_000n }, leg = { units: 500_000_000n, num: 100_000_000n, den: 1_000_000n, weightBps: 10_000n };
  it('says a figure cut on the careful side, and none where there is none', () => {
    expect([measured(loan, 'HEALTH_FACTOR'), measured(loan, 'LTV')]).toEqual(['1.6', '50']);
    expect(measured({ ...loan, debt: 300_00000001n }, 'HEALTH_FACTOR')).toBe('2.6666');
    expect(measured({ ...loan, debt: 333_33333333n }, 'LTV')).toBe('33.3334');
    expect(measured({ ...loan, debt: 0n }, 'LTV')).toBeNull();
  });
  it('is at the goal exactly at it, and moves by what was repaid or added', () => {
    expect([atGoal(loan, { metric: 'HEALTH_FACTOR', value: '1.6' }), atGoal(loan, { metric: 'HEALTH_FACTOR', value: '1.6001' }), atGoal(loan, { metric: 'LTV', value: '50' }), atGoal(loan, { metric: 'LTV', value: '49.9999' })]).toEqual([true, false, true, false]);
    expect(afterRepay(loan, leg, 100_000_000n).debt).toBe(400_00000000n);
    expect(afterCollateral(loan, { ...leg, weightBps: 8_000n }, 1_000_000_000n)).toEqual({ worth: 2_000_00000000n, debt: loan.debt, thresholdBps: 8_000n });
    expect(afterCollateral(loan, { ...leg, weightBps: 8_000n }, -1_000_000_000n)).toEqual({ worth: 0n, debt: loan.debt, thresholdBps: 0n });
  });
  it('keeps the margin with a hundredth to spare', () => {
    expect([keepsMargin({ ...loan, debt: 396_00000000n }), keepsMargin({ ...loan, debt: 397_00000000n }), keepsMargin({ ...loan, debt: 0n })]).toEqual([true, false, true]);
    expect(withdrawUnits({ ...loan, debt: 397_00000000n }, { ...leg, weightBps: 8_000n })).toBe(0n);
  });
  it('refuses a goal it cannot read', () => {
    for (const value of ['0', '', '-1', '1e3', '1,5']) expect(() => atGoal(loan, { metric: 'LTV', value }), value).toThrow('GUARDIAN_PREPARE_GOAL_INVALID');
  });
});

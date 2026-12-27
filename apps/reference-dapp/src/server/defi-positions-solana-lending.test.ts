// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (Dashboard): Kamino Lend and Jupiter Lend positions as Dashboard scans, read only through the shared lending
 * reads, served by the MOCKED closed-replay chains behind a fetch double at the harness loopback addresses. No public network is contacted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET, type JupiterEarnMarket, type KaminoReserveMarket } from '@defi-workflow-engine/action-registry';
import { createMockedJupiterLendChain, createMockedKaminoChain, createMockedSolanaWallet, simulateSolanaLending, solanaLendingFullRepayCeiling } from '@defi-workflow-engine/reference-compiler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { PositionScan } from '../domain/defi-positions';
import { lendingPositionChoice, lendingPositionKey, lendingPositionTargets, type LendingPositionView } from '../domain/solana-lending-positions';
import { createSolanaLendingWorkflowNode } from '../domain/solana-lending-authoring';
import { holdingAmount, lendingHoldings, type LendingPositionsRead } from '../domain/solana-lending-copilot';
import { parseTokenAmount } from '../domain/jupiter-authoring';
import { forgetWalletPositions, readWalletPositions } from './defi-positions';
import { positionScanCache } from './defi-positions-cache';
import { forgetSolanaLendingPositionsAfter, solanaLendingPositionScan, solanaLendingRewards, solanaLendingScan } from './defi-positions-solana-lending';
import { forgetSolanaLendingReads, solanaLendingMarketsRead, solanaLendingPositionsRead } from './solana-lending-reads';

const NOW_S = Math.floor(Date.parse('2026-11-29T04:00:00.000Z') / 1000), SOL = 1_000_000_000n, NOW = new Date('2026-11-29T04:00:00.000Z');
/** Seconds after the replayed Kamino reserves were last refreshed. */
const REFRESHED = new Date('2026-11-29T03:31:30.000Z');
const reserveOf = (id: string) => (KAMINO_LEND_MAINNET.markets.find(m => m.id === id) as KaminoReserveMarket).reserve;
const EARN_USDC = JUPITER_LEND_MAINNET.markets.find(m => m.id === 'jupiter-lend-earn-usdc') as JupiterEarnMarket;
const KAMINO = { GRYLOO_KAMINO_LENDING_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, JUPITER = { GRYLOO_JUPITER_LEND_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, BOTH = { ...KAMINO, ...JUPITER };
const json = (value: unknown) => JSON.stringify(value, (_k, v: unknown) => typeof v === 'bigint' ? v.toString() : v);

function loopback(options: { kaminoAccounts?: 'DENIED'; jupiterProgramAccounts?: 'DENIED'; jupiterDown?: boolean } = {}) {
  const kamino = createMockedKaminoChain(options.kaminoAccounts ? { programAccounts: options.kaminoAccounts } : {});
  const jupiter = createMockedJupiterLendChain({ nowSeconds: NOW_S }), urls = new Set<string>();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    urls.add(String(url));
    const path = new URL(url).pathname, request = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
    if (path === '/jupiter-lend-rpc' && options.jupiterDown) return new Response('down', { status: 503 });
    if (path === '/jupiter-lend-rpc' && options.jupiterProgramAccounts && request.method === 'getProgramAccounts')
      return new Response(json({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'method not allowed' } }));
    const chain = path === '/kamino-rpc' ? kamino : path === '/jupiter-lend-rpc' ? jupiter : null;
    if (!chain) return new Response('no route', { status: 404 });
    try { return new Response(json({ jsonrpc: '2.0', id: request.id, result: await chain.rpc(request.method, request.params ?? []) })); }
    catch (cause) { return new Response(json({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: (cause as Error).message } })); }
  }));
  return { kamino, jupiter, urls };
}
const viewsOf = (scan: PositionScan) => [...new Map(scan.positions.filter(p => p.lending).map(p => [p.lending!.ref.positionId, p.lending!])).values()];
beforeEach(() => { forgetSolanaLendingReads(); positionScanCache.clear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); forgetSolanaLendingReads(); positionScanCache.clear(); });

describe('Dashboard lending scans (Kamino Lend, Jupiter Lend)', () => {
  it('Kamino Lend: an obligation opened outside FloFi, with supplied and borrowed rows, protocol-native LTV risk, APR from the market read and a Repay all ceiling', async () => {
    // The replayed reserves were refreshed at 03:31 and allow a price of two minutes: the clock is theirs, or the loan would have no risk that is current.
    vi.useFakeTimers({ now: REFRESHED, toFake: ['Date'] });
    const { kamino } = loopback(), owner = createMockedSolanaWallet().owner;
    const obligation = kamino.seedObligation(owner, { deposits: [{ reserve: reserveOf('kamino-main-sol'), liquidity: 10n * SOL }], borrows: [{ reserve: reserveOf('kamino-main-usdc'), amount: 100_000_000n }] });
    const scan = await solanaLendingScan('kamino-lend', owner, KAMINO, REFRESHED);
    expect(scan).toMatchObject({ protocol: 'Kamino Lend', network: 'Solana', chain: KAMINO_LEND_MAINNET.chain, status: 'COMPLETE', provenance: 'MOCKED' });
    expect(scan.risk).toBeUndefined();
    expect(scan.positions.map(p => [p.type, p.assets.map(a => a.symbol), p.collateralEnabled ?? null])).toEqual([['SUPPLIED', ['SOL'], true], ['VARIABLE_DEBT', ['USDC'], null]]);
    const [view] = viewsOf(scan) as [LendingPositionView];
    expect(view).toMatchObject({ ref: { protocol: 'kamino-lend', kind: 'KAMINO_OBLIGATION', positionId: obligation, owner }, marketId: null, label: 'Kamino Main Market',
      manageable: true, readOnly: null, risk: { model: 'KAMINO_LTV' } });
    if (view.risk.model !== 'KAMINO_LTV') throw new Error('risk model');
    for (const value of [view.risk.ltvBps, view.risk.maxLtvBps, view.risk.liquidationLtvBps]) expect(value).toEqual(expect.any(Number));
    expect(view.risk.ltvBps!).toBeLessThan(view.risk.maxLtvBps!);
    expect(view.risk.maxLtvBps!).toBeLessThanOrEqual(view.risk.liquidationLtvBps!);
    const markets = await solanaLendingMarketsRead(KAMINO, ['kamino-lend']);
    const rate = (id: string) => markets.markets.find(m => m.marketId === id)!;
    expect(view.supplied[0]).toMatchObject({ marketId: 'kamino-main-sol', units: expect.any(String), aprBps: rate('kamino-main-sol').supplyAprBps, withdrawableUnits: null });
    expect(view.borrowed[0]).toMatchObject({ marketId: 'kamino-main-usdc', aprBps: rate('kamino-main-usdc').borrowAprBps,
      repayAllUnits: solanaLendingFullRepayCeiling('kamino-lend', BigInt(view.borrowed[0]!.units!)).toString() });
    expect(view.collateralValue).toMatchObject({ kind: 'USD' });
    expect(view.debtValue).toMatchObject({ kind: 'USD' });
    expect(view.borrowCapacity).toMatchObject({ kind: 'USD' });
    expect(view.identifiers).toEqual([{ kind: 'OBLIGATION', value: obligation }, { kind: 'LENDING_MARKET', value: expect.any(String) }]);
    expect(view.slot).toEqual(expect.any(Number));
    expect(view.ratesObservedAt).toEqual(expect.any(String));
    expect(scan.observedAt).toEqual(expect.any(String));
    // Never an Aave-style health factor, anywhere in the scan.
    expect(JSON.stringify(scan)).not.toMatch(/healthFactor/i);
  });

  it('BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002: Kamino Lend states what its farms owe the obligation, once, at the chain\'s own time; one it cannot read is unread; Jupiter Lend Earn pays into the deposit', async () => {
    vi.useFakeTimers({ now: REFRESHED, toFake: ['Date'] });
    const { kamino, jupiter } = loopback(), owner = createMockedSolanaWallet().owner, sol = reserveOf('kamino-main-sol'), farm = kamino.reserve(sol)!.farmCollateral, unix = Math.floor(REFRESHED.getTime() / 1_000);
    const obligation = kamino.seedObligation(owner, { deposits: [{ reserve: sol, liquidity: 10n * SOL }], borrows: [{ reserve: reserveOf('kamino-main-usdc'), amount: 100_000_000n }] });
    const read = async () => { forgetSolanaLendingReads(); return (await solanaLendingScan('kamino-lend', owner, KAMINO, REFRESHED)).positions.map(position => position.rewards); };
    // The farm of the deposit answers and those of the other registered reserves do not: the obligation is unread, never owed what one of them says alone.
    const others = ['kamino-main-usdc', 'kamino-main-usdt'].map(id => kamino.reserve(reserveOf(id))!.farmCollateral);
    kamino.seedFarm(farm, obligation, { mint: EARN_USDC.asset.mint, decimals: 6, unix, since: unix - 100, perSecond: 1_000n, totalStake: 40n, stake: 10n, unclaimed: 7n, feeBps: 200n });
    expect((await read())[0]).toEqual({ state: 'UNREAD', code: 'KAMINO_FARMS_FARM_INVALID' }); for (const other of others) kamino.seedFarm(other, obligation, { mint: EARN_USDC.asset.mint, decimals: 6, unix, feeBps: 200n });
    // A quarter of 100,000 and the 7 already issued, less 2%; on the first of the two rows alone.
    expect(await read()).toEqual([{ state: 'READ', observedAt: REFRESHED.toISOString(), items: [{ address: EARN_USDC.asset.mint, symbol: 'USDC', decimals: 6, units: String(25_007n - 25_007n * 200n / 10_000n) }] }, undefined]);
    kamino.seedFarm(farm, obligation, { mint: EARN_USDC.asset.mint, decimals: 6, unix, unclaimed: 7n, minimumClaimInterval: 60n, lastClaim: BigInt(unix) - 5n });
    expect((await read())[0]).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ units: '7', waiting: true }), expect.objectContaining({ units: '0' })]) });
    jupiter.fundToken(owner, EARN_USDC.fTokenMint, 5_000_000n);
    expect((await solanaLendingScan('jupiter-lend', owner, JUPITER, NOW)).positions.map(position => position.rewards)).toEqual([{ state: 'IN_DEPOSIT' }]);
  });
  it('an answer about rewards that is not whole is unread, never zero', () => {
    const view = { model: 'KAMINO_OBLIGATION' } as never, of = (rewards: unknown) => solanaLendingRewards({ protocol: 'kamino-lend', marketId: null, manageable: false, view: { ...view as object, rewards } as never });
    const good = { ok: true, observedAt: NOW.toISOString(), slot: 1, rewards: [{ mint: EARN_USDC.asset.mint, decimals: 6, units: '5', feeUnits: '0', atLeast: true, waiting: false }] };
    expect(of(good)).toEqual({ state: 'READ', observedAt: NOW.toISOString(), items: [{ address: EARN_USDC.asset.mint, symbol: 'USDC', decimals: 6, units: '5', recorded: true }] });
    for (const bad of [undefined, null, { ok: false, code: 'https://key@host' }, { ...good, observedAt: 'x' }, { ...good, rewards: [{ ...good.rewards[0], units: '-1' }] }, { ...good, rewards: [{ ...good.rewards[0], mint: 'x' }] }, { ...good, rewards: 'none' }]) expect(of(bad)).toEqual({ state: 'UNREAD', code: 'KAMINO_FARMS_UNAVAILABLE' });
    expect(of({ ok: false, code: 'KAMINO_FARMS_FARM_INVALID' })).toEqual({ state: 'UNREAD', code: 'KAMINO_FARMS_FARM_INVALID' });
  });
  it('Jupiter Lend: an Earn deposit (not collateral, no risk metric, withdrawable now) and a Borrow vault position (debt ratio vs collateral factor vs liquidation threshold)', async () => {
    const { jupiter } = loopback(), owner = createMockedSolanaWallet().owner;
    jupiter.fundWallet(owner, SOL);
    jupiter.fundToken(owner, EARN_USDC.fTokenMint, 5_000_000n);
    const created = jupiter.createPosition(owner, 1, { collateral: SOL, debt: 10_000_000n });
    const scan = await solanaLendingScan('jupiter-lend', owner, JUPITER, NOW);
    expect(scan).toMatchObject({ protocol: 'Jupiter Lend', status: 'COMPLETE', provenance: 'MOCKED' });
    const views = viewsOf(scan), earn = views.find(v => v.ref.kind === 'JUPITER_EARN')!, vault = views.find(v => v.ref.kind === 'JUPITER_VAULT')!;
    expect(earn).toMatchObject({ ref: { positionId: EARN_USDC.fTokenMint }, marketId: 'jupiter-lend-earn-usdc', label: 'Jupiter Lend Earn · USDC', risk: { model: 'NONE' },
      collateralValue: null, debtValue: null, borrowCapacity: null, borrowed: [], manageable: true });
    expect(earn.supplied[0]).toMatchObject({ symbol: 'USDC', units: expect.stringMatching(/^[1-9][0-9]*$/), aprBps: expect.any(Number) });
    expect(earn.supplied[0]!.withdrawableUnits).toEqual(expect.stringMatching(/^[0-9]+$/));
    expect(earn.identifiers.map(id => id.kind)).toEqual(['SHARE_MINT', 'SHARE_ACCOUNT', 'SHARES']);
    expect(scan.positions.find(p => p.lending === earn || p.lending?.ref.kind === 'JUPITER_EARN')).toMatchObject({ type: 'SUPPLIED', collateralEnabled: false });
    expect(vault).toMatchObject({ ref: { positionId: created.position }, marketId: 'jupiter-lend-vault-1', label: 'Jupiter Lend Borrow · SOL/USDC', manageable: true,
      risk: { model: 'JUPITER_VAULT_RATIO', debtRatioBps: expect.any(Number), collateralFactorBps: expect.any(Number), liquidationThresholdBps: expect.any(Number) } });
    expect(vault.identifiers.map(id => id.kind)).toEqual(['VAULT', 'POSITION', 'POSITION_NFT', 'POSITION_MINT']);
    expect(vault.borrowed[0]).toMatchObject({ symbol: 'USDC', repayAllUnits: solanaLendingFullRepayCeiling('jupiter-lend', BigInt(vault.borrowed[0]!.units!)).toString() });
    // With debt, what can be withdrawn depends on the debt: not computed here (Simulate checks it), never shown as the whole collateral.
    expect(vault.supplied[0]!.withdrawableUnits).toBeNull();
    expect(vault.collateralValue).toMatchObject({ kind: 'TOKEN', symbol: 'USDC' });
    expect(BigInt((vault.borrowCapacity as { units: string }).units)).toBeLessThan(BigInt((vault.collateralValue as { units: string }).units));
    expect(JSON.stringify(scan)).not.toMatch(/healthFactor/i);
  });

  it('partial coverage is PARTIAL with its closed notice, never "none": Kamino vanilla ids only; Jupiter Lend vault discovery refused while Earn is still shown', async () => {
    const { kamino, jupiter } = loopback({ kaminoAccounts: 'DENIED', jupiterProgramAccounts: 'DENIED' }), owner = createMockedSolanaWallet().owner;
    kamino.seedObligation(owner, { deposits: [{ reserve: reserveOf('kamino-main-usdc'), liquidity: 50_000_000n }] });
    const kaminoScan = await solanaLendingScan('kamino-lend', owner, KAMINO, NOW);
    expect(kaminoScan).toMatchObject({ status: 'PARTIAL', notices: [{ code: 'KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY', position: null }] });
    expect(viewsOf(kaminoScan)).toHaveLength(1);
    // No obligation at all: still PARTIAL (the other obligation kinds were not checked), never an empty COMPLETE.
    const nobody = createMockedSolanaWallet().owner;
    expect(await solanaLendingScan('kamino-lend', nobody, KAMINO, NOW)).toMatchObject({ status: 'PARTIAL', positions: [] });
    jupiter.fundWallet(owner, SOL);
    jupiter.fundToken(owner, EARN_USDC.fTokenMint, 5_000_000n);
    jupiter.createPosition(owner, 1, { collateral: SOL, debt: 10_000_000n });
    const jupiterScan = await solanaLendingScan('jupiter-lend', owner, JUPITER, NOW);
    expect(jupiterScan.status).toBe('PARTIAL');
    expect(jupiterScan.notices).toEqual([{ code: 'JUPITER_LEND_POSITION_DISCOVERY_UNAVAILABLE', position: null }]);
    expect(viewsOf(jupiterScan).map(v => v.ref.kind)).toEqual(['JUPITER_EARN']);
  });

  it('a protocol that cannot be read is UNAVAILABLE (never "No positions"); a disabled flow is NETWORK_UNAVAILABLE without any read; MOCKED never reaches a hosted deployment', async () => {
    const { urls } = loopback({ jupiterDown: true }), owner = createMockedSolanaWallet().owner;
    expect(await solanaLendingScan('jupiter-lend', owner, JUPITER, NOW)).toMatchObject({ status: 'UNAVAILABLE', positions: [], notices: [{ code: expect.any(String), position: null }] });
    urls.clear();
    expect(await solanaLendingScan('kamino-lend', owner, {}, NOW)).toEqual({ protocol: 'Kamino Lend', network: 'Solana', chain: KAMINO_LEND_MAINNET.chain,
      status: 'NETWORK_UNAVAILABLE', observedAt: null, provenance: null, positions: [] });
    // A hosted deployment never reads the loopback harness (here: no runtime configured, so nothing is read at all).
    const hosted = await solanaLendingScan('jupiter-lend', owner, { ...JUPITER, VERCEL: '1', DATABASE_URL: '' }, NOW);
    expect(hosted).toMatchObject({ provenance: null, positions: [] });
    expect(['UNAVAILABLE', 'NETWORK_UNAVAILABLE']).toContain(hosted.status);
    expect([...urls]).toEqual([]);
    // A MOCKED answer (e.g. from a misconfigured runtime) is never shown on a hosted deployment, and an answer without provenance is never shown as live.
    const mocked = { positions: [], notices: [], complete: true, provenance: { 'kamino-lend': 'MOCKED' as const } };
    expect(solanaLendingPositionScan('kamino-lend', owner, mocked, null, { now: NOW, hosted: true })).toMatchObject({ status: 'UNAVAILABLE', provenance: null });
    expect(solanaLendingPositionScan('kamino-lend', owner, { ...mocked, provenance: {} }, null, { now: NOW, hosted: false })).toMatchObject({ status: 'UNAVAILABLE' });
    expect(solanaLendingPositionScan('kamino-lend', owner, mocked, null, { now: NOW, hosted: false })).toMatchObject({ status: 'COMPLETE', provenance: 'MOCKED', positions: [] });
    expect(solanaLendingPositionScan('kamino-lend', owner, null, null, { now: NOW, hosted: false })).toMatchObject({ status: 'UNAVAILABLE' });
  });

  it('rates that cannot be read are "unavailable" (null, never zero) and make the scan PARTIAL; unread vault oracle values are null too', async () => {
    const { kamino, jupiter } = loopback(), owner = createMockedSolanaWallet().owner;
    kamino.seedObligation(owner, { deposits: [{ reserve: reserveOf('kamino-main-sol'), liquidity: 2n * SOL }] });
    jupiter.fundWallet(owner, SOL);
    jupiter.createPosition(owner, 2, { collateral: SOL, debt: 10_000_000n });
    const kaminoRead = await solanaLendingPositionsRead(KAMINO, owner, ['kamino-lend']);
    const scan = solanaLendingPositionScan('kamino-lend', owner, kaminoRead, { markets: [], unavailable: [{ protocol: 'kamino-lend', reason: 'SOLANA_LENDING_READ_TIMEOUT' }] },
      { now: NOW, hosted: false });
    expect(scan).toMatchObject({ status: 'PARTIAL', notices: [{ code: 'SOLANA_LENDING_RATES_UNAVAILABLE', position: null }] });
    const [view] = viewsOf(scan) as [LendingPositionView];
    expect(view).toMatchObject({ ratesObservedAt: null, ratesSlot: null, supplied: [{ aprBps: null, withdrawableUnits: null }] });
    const jupiterRead = await solanaLendingPositionsRead(JUPITER, owner, ['jupiter-lend']);
    const unpriced = { ...jupiterRead, positions: jupiterRead.positions.map(p => ({ ...p, view: { ...p.view, oraclePrice: null, debtRatioBps: null } })) };
    const vault = viewsOf(solanaLendingPositionScan('jupiter-lend', owner, unpriced, null, { now: NOW, hosted: false }))[0]!;
    expect(vault).toMatchObject({ marketId: 'jupiter-lend-vault-2', collateralValue: null, borrowCapacity: null, risk: { debtRatioBps: null } });
    expect(vault.debtValue).toMatchObject({ kind: 'TOKEN', symbol: 'USDT' });
  });

  it('a negative vault rate stays signed (never "unavailable"); a vault NFT outside the owner ATA is read-only; a liquidated position is a notice with its address', async () => {
    const { jupiter } = loopback(), owner = createMockedSolanaWallet().owner;
    jupiter.fundWallet(owner, SOL);
    const away = jupiter.createPosition(owner, 1, { collateral: SOL, debt: 10_000_000n, holderAccount: createMockedSolanaWallet().owner });
    const liquidated = jupiter.createPosition(owner, 2, { collateral: SOL, debt: 20_000_000n, liquidated: true });
    const read = await solanaLendingPositionsRead(JUPITER, owner, ['jupiter-lend']);
    const markets = await solanaLendingMarketsRead(JUPITER, ['jupiter-lend']);
    const negative = { ...markets, markets: markets.markets.map(m => m.marketId === 'jupiter-lend-vault-1' ? { ...m, borrowAprBps: -120 } : m) };
    const scan = solanaLendingPositionScan('jupiter-lend', owner, read, negative, { now: NOW, hosted: false });
    expect(scan).toMatchObject({ status: 'PARTIAL', notices: [{ code: 'JUPITER_LEND_POSITION_LIQUIDATED', position: liquidated.position }] });
    // It is carried under the key it had while it was listed, so whoever watched it finds it.
    expect(scan.liquidated).toEqual([lendingPositionKey({ protocol: 'jupiter-lend', chain: JUPITER_LEND_MAINNET.chain, kind: 'JUPITER_VAULT', positionId: liquidated.position, owner })]);
    const [vault] = viewsOf(scan) as [LendingPositionView];
    expect(vault).toMatchObject({ ref: { positionId: away.position }, manageable: false, readOnly: 'NOT_MANAGEABLE', borrowed: [{ aprBps: -120 }] });
    // Not known whether it was liquidated is not liquidated; nor is one left out for any other reason, one nobody could name, or one of the other protocol.
    const notice = (reason: string, position: string | null, protocol: 'jupiter-lend' | 'kamino-lend' = 'jupiter-lend') => ({ protocol, reason: `JUPITER_LEND_${reason}`, position });
    const others = [...['LIQUIDATION_STATE_UNKNOWN', 'VAULT_NOT_SUPPORTED', 'SHARES_NOT_IN_OWNER_ATA'].map(reason => notice(reason, liquidated.position)), notice('POSITION_LIQUIDATED', null),
      notice('POSITION_LIQUIDATED', 'not an address'), notice('POSITION_LIQUIDATED', liquidated.position, 'kamino-lend')];
    for (const other of others) expect(solanaLendingPositionScan('jupiter-lend', owner, { ...read, notices: [other] }, negative, { now: NOW, hosted: false }), JSON.stringify(other)).not.toHaveProperty('liquidated');
  });

  it('BUILD-FLOFI-POSITION-GUARDIAN-001: a loan whose reserves say that their price is too old has no risk figure now, and keeps its amounts and rates', async () => {
    vi.useFakeTimers({ now: REFRESHED, toFake: ['Date'] });
    const { kamino } = loopback(), owner = createMockedSolanaWallet().owner, saver = createMockedSolanaWallet().owner;
    kamino.seedObligation(owner, { deposits: [{ reserve: reserveOf('kamino-main-sol'), liquidity: 10n * SOL }], borrows: [{ reserve: reserveOf('kamino-main-usdc'), amount: 100_000_000n }] });
    kamino.seedObligation(saver, { deposits: [{ reserve: reserveOf('kamino-main-sol'), liquidity: 10n * SOL }] });
    const read = async (of = owner) => {
      forgetSolanaLendingReads();
      const scan = await solanaLendingScan('kamino-lend', of, KAMINO, new Date());
      return { scan, view: viewsOf(scan)[0]!, prices: scan.positions.flatMap(position => position.assets.map(asset => asset.oraclePriceUsd !== undefined)) };
    };
    expect(await read()).toMatchObject({ view: { risk: { ltvBps: expect.any(Number) }, collateralValue: { kind: 'USD' } }, prices: [true, true] });
    // SOL allows two minutes and USDC three: at two and a half only the collateral's price is old, and the ratio rests on both.
    vi.setSystemTime(new Date('2026-11-29T03:33:50.000Z'));
    const half = await read();
    expect(half.view.risk).toEqual({ model: 'KAMINO_LTV', ltvBps: null, maxLtvBps: null, liquidationLtvBps: null, unread: 'KAMINO_PRICES_STALE' });
    expect(half.view).toMatchObject({ collateralValue: null, debtValue: { kind: 'USD' }, borrowCapacity: null, supplied: [{ units: expect.any(String), valueUsd: null, aprBps: expect.any(Number) }],
      borrowed: [{ valueUsd: expect.any(String) }] });
    expect(half).toMatchObject({ scan: { status: 'COMPLETE' }, prices: [false, true] });
    // Without a debt no price can make it worse.
    expect((await read(saver)).view.risk).toMatchObject({ ltvBps: 0 });
  });

  it('BUILD-FLOFI-POSITION-GUARDIAN-001: the age of a price is known for every reserve and without the markets read, and one nobody knows is not a current price', async () => {
    vi.useFakeTimers({ now: REFRESHED, toFake: ['Date'] });
    const { kamino } = loopback(), owner = createMockedSolanaWallet().owner, LATE = new Date('2026-11-29T03:40:00.000Z');
    kamino.seedObligation(owner, { deposits: [{ reserve: reserveOf('kamino-main-sol'), liquidity: 10n * SOL }], borrows: [{ reserve: reserveOf('kamino-main-usdc'), amount: 100_000_000n }] });
    const read = await solanaLendingPositionsRead(KAMINO, owner, ['kamino-lend']), markets = await solanaLendingMarketsRead(KAMINO, ['kamino-lend']), found = read.positions[0]!, view = found.view;
    if (view.model !== 'KAMINO_OBLIGATION') throw new Error('model');
    const risk = (now: Date, rates: typeof markets | null, deposit: object = {}) => {
      const scan = solanaLendingPositionScan('kamino-lend', owner, { ...read, positions: [{ ...found, view: { ...view, deposits: view.deposits.map(entry => ({ ...entry, ...deposit })) } }] }, rates, { now, hosted: false });
      return viewsOf(scan)[0]!.risk;
    };
    const stale = { model: 'KAMINO_LTV', ltvBps: null, maxLtvBps: null, liquidationLtvBps: null, unread: 'KAMINO_PRICES_STALE' };
    // The markets read failed: the scan is still accounted for, so what it says of the loan must be current.
    expect([risk(REFRESHED, null), risk(LATE, null)]).toEqual([expect.objectContaining({ ltvBps: expect.any(Number) }), stale]);
    // A reserve FloFi does not register (a liquid staking token as collateral), with the time its own reserve allows.
    const other = { reserve: createMockedSolanaWallet().owner, symbol: null }, until = (at: string) => ({ ...other, priceValidUntil: Date.parse(at) / 1_000 });
    expect([risk(REFRESHED, markets, until('2026-11-29T03:31:30.000Z')), risk(REFRESHED, markets, until('2026-11-29T03:31:29.000Z'))]).toEqual([expect.objectContaining({ ltvBps: expect.any(Number) }), stale]);
    expect(risk(REFRESHED, markets, { ...other, priceValidUntil: undefined })).toEqual(stale);
  });

  it('"Withdraw all" from the Dashboard and from Chat expects exactly the deposit as read (rounded down), never more, and Simulate accepts that amount', async () => {
    // The read path's clock is the MOCKED chain's (a public chain's Clock moves with it; see the report on clock lag).
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const { kamino, jupiter } = loopback(), owner = createMockedSolanaWallet().owner;
    kamino.fundWallet(owner, SOL);
    jupiter.fundWallet(owner, SOL);
    // Odd amounts: the protocols' exchange rates make the deposit's value a fraction of a base unit that discovery rounds down.
    kamino.seedObligation(owner, { deposits: [{ reserve: reserveOf('kamino-main-sol'), liquidity: 1_234_567_891n }] });
    jupiter.fundToken(owner, EARN_USDC.fTokenMint, 5_000_003n);
    const cases = [{ protocol: 'kamino-lend', env: KAMINO, rpc: kamino.rpc, ports: {} }, { protocol: 'jupiter-lend', env: JUPITER, rpc: jupiter.rpc, ports: jupiter.ports }] as const;
    for (const { protocol, env, rpc, ports } of cases) {
      const read = await solanaLendingPositionsRead(env, owner, [protocol]);
      const view = viewsOf(solanaLendingPositionScan(protocol, owner, read, await solanaLendingMarketsRead(env, [protocol]), { now: NOW, hosted: false }))[0]!;
      const target = lendingPositionTargets(view).find(item => item.action === 'WITHDRAW_ALL')!;
      const found = read.positions[0]!.view, discovered = found.model === 'KAMINO_OBLIGATION' ? found.deposits[0]!.amount : found.model === 'JUPITER_EARN' ? found.underlying.amount : null;
      // Dashboard: the expected amount is the discovery view's own (floored) amount, which is what the position row shows.
      expect(parseTokenAmount(target.amount!, target.decimals)).toBe(discovered);
      expect(view.supplied.find(entry => entry.marketId === target.marketId)!.units).toBe(discovered);
      // Chat ("withdraw all my …"): the same amount from the same read.
      const [holding] = lendingHoldings(read as unknown as LendingPositionsRead, 'withdraw', protocol);
      expect(holdingAmount(holding!, 'withdraw', 'FULL')).toBe(target.amount);
      // Simulate (closed replay) accepts it: the protocol's FULL withdraw refuses an expected amount above the deposit.
      const choice = lendingPositionChoice(view, target);
      const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: `withdraw-all-${protocol}`, revision: 1, resourceEdges: [],
        nodes: [createSolanaLendingWorkflowNode('node-001', choice)] };
      const review = await simulateSolanaLending(workflow, owner, rpc, ports, NOW.getTime());
      expect(review).toMatchObject({ operation: 'withdraw', mode: 'FULL' });
      expect(BigInt(review.minimumReceive)).toBe(BigInt(discovered!));
    }
    vi.useRealTimers();
  });

  it('an obligation in an elevation group is shown read-only: no action is offered for it', async () => {
    const { kamino } = loopback(), owner = createMockedSolanaWallet().owner;
    kamino.seedObligation(owner, { elevationGroup: 1, deposits: [{ reserve: reserveOf('kamino-main-sol'), liquidity: 2n * SOL }] });
    const scan = await solanaLendingScan('kamino-lend', owner, KAMINO, NOW);
    const views = viewsOf(scan);
    // Elevation group 1 exists in the Main Market snapshot: the obligation is recomputed with its group's parameters, for display only.
    expect(scan.status).toBe('COMPLETE');
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ manageable: false, readOnly: 'ELEVATION_GROUP', risk: { model: 'KAMINO_LTV' } });
    expect(views[0]!.identifiers).toContainEqual({ kind: 'ELEVATION_GROUP', value: '1' });
    expect(lendingPositionTargets(views[0]!)).toEqual([]);
    // A group the market does not define is reported with its closed reason, never silently dropped.
    const other = createMockedSolanaWallet().owner;
    kamino.seedObligation(other, { elevationGroup: 250, deposits: [{ reserve: reserveOf('kamino-main-sol'), liquidity: 2n * SOL }] });
    const unknown = await solanaLendingScan('kamino-lend', other, KAMINO, NOW);
    expect(unknown).toMatchObject({ status: 'PARTIAL', positions: [], notices: [{ code: 'KAMINO_LEND_ELEVATION_GROUP_UNKNOWN', position: expect.any(String) }] });
  });

  it('the Dashboard scans a Solana wallet for Orca, Kamino Lend and Jupiter Lend under one budget, reading only the loopback harness, never valuing MOCKED data', async () => {
    for (const key of ['API_BASE_URL', 'FLOFI_RUNTIME', 'DATABASE_URL', 'VERCEL', 'RAILWAY_PROJECT_ID', 'RAILWAY_ENVIRONMENT_ID', 'FLOFI_DEPLOYMENT', 'GRYLOO_ORCA_MAINNET',
      'GRYLOO_ORCA_MAINNET_HARNESS', 'GRYLOO_SOLANA_RPC_URL', 'GRYLOO_KAMINO_LENDING', 'GRYLOO_JUPITER_LEND']) vi.stubEnv(key, undefined);
    for (const [key, value] of Object.entries(BOTH)) vi.stubEnv(key, value);
    const { kamino, jupiter, urls } = loopback(), owner = createMockedSolanaWallet().owner;
    kamino.seedObligation(owner, { deposits: [{ reserve: reserveOf('kamino-main-usdt'), liquidity: 5_000_000n }] });
    jupiter.fundWallet(owner, SOL);
    jupiter.fundToken(owner, EARN_USDC.fTokenMint, 1_000_000n);
    const scans = await readWalletPositions({ namespace: 'solana', address: owner });
    expect(scans.map(s => [s.protocol, s.status, s.provenance])).toEqual([['Orca Whirlpools', 'NETWORK_UNAVAILABLE', null], ['Raydium CLMM', 'NETWORK_UNAVAILABLE', null], ['Kamino Lend', 'COMPLETE', 'MOCKED'],
      ['Jupiter Lend', 'COMPLETE', 'MOCKED']]);
    expect(scans.flatMap(s => s.positions).flatMap(p => p.assets).every(a => a.valuation === null)).toBe(true);
    expect([...urls].every(url => url.startsWith('http://127.0.0.1:8552/'))).toBe(true);
    // Served from the wallet's cache until a lending run of that owner settles.
    expect(readWalletPositions({ namespace: 'solana', address: owner })).toBe(readWalletPositions({ namespace: 'solana', address: owner }));
    expect(forgetWalletPositions({ namespace: 'solana', address: owner }, Number.NaN)).toBe(false);
  });

  it('a settled lending run drops its owner\'s cached Dashboard scan (and the shared lending reads on observe); a pending run, another protocol or a refusal drops nothing', async () => {
    loopback();
    const owner = createMockedSolanaWallet().owner, wallet = { namespace: 'solana' as const, address: owner };
    const settledAt = new Date(Date.now() + 1_000).toISOString();
    const record = (verdict: string, protocol = 'kamino-lend') => ({ ok: true as const, value: { protocol, verdict, review: { owner },
      journal: { entries: [{ recordedAt: '2026-11-29T03:00:00.000Z' }, { recordedAt: settledAt }] } } });
    const cached = () => positionScanCache.has(`solana:${owner}`);
    await readWalletPositions(wallet);
    expect(cached()).toBe(true);
    for (const [method, answer] of [['observe', record('PENDING')], ['observe', record('RECONCILED', 'jupiter-lend')], ['simulate', record('RECONCILED')],
      ['observe', { ok: false as const, code: 'KAMINO_LEND_BUSY' }], ['observe', { ok: true as const, value: null }]] as const) {
      expect(forgetSolanaLendingPositionsAfter('kamino-lend', method, answer)).toBe(answer);
      expect(cached()).toBe(true);
    }
    const settled = record('RECONCILED');
    expect(forgetSolanaLendingPositionsAfter('kamino-lend', 'status', settled)).toBe(settled);
    expect(cached()).toBe(false);
    // A scan started after the verdict was recorded already shows the new position and is kept.
    await readWalletPositions(wallet);
    expect(forgetSolanaLendingPositionsAfter('kamino-lend', 'observe', { ok: true, value: { ...settled.value, journal: { entries: [{ recordedAt: '2026-11-29T03:00:00.000Z' }] } } }))
      .toMatchObject({ ok: true });
    expect(cached()).toBe(true);
  });
});

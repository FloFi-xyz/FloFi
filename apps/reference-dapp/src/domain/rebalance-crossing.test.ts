// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-008 (P04): the part of a rebalance that is on another network, as bridges its owner allows one by one. Invented balances, added up by the real snapshot builder. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TargetAllocation } from '../automations/allocation';
import { dappReviewContext } from '../engine/strategy-engine';
import { FIXTURE_SOLANA, FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { allocationAnswer } from './allocation-chat';
import { resetNetworkCatalogs } from './asset-catalogs';
import { parseLocalCommand } from './commands';
import { crossingChosen, optionChosen } from './copilot-conversation';
import { initialWorkflow } from './initial-workflow';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from './network-scope';
import { measureAllocation } from './portfolio-allocation';
import type { PortfolioReport } from './portfolio-chat';
import { planRebalance } from './portfolio-rebalance';
import type { SnapshotInput, SnapshotRowInput } from './portfolio-snapshot';
import { crossingButton, crossingButtonRequest, planCrossings } from './rebalance-crossing';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const base = fixtureInput(), OWNER = base.wallets[0]!.address, usdc = (units: string, more: Partial<SnapshotRowInput> = {}) => fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units, usd: '1', group: 'USDC', ...more }), eth = (units: string) => fixtureRow({ symbol: 'ETH', decimals: 18, units, usd: '4000', group: 'ETH' }), sol = (units: string) => fixtureRow({ wallet: 1, network: 'solana', symbol: 'SOL', decimals: 9, units, usd: '200', group: 'SOL' });
const HALF: TargetAllocation = [{ coin: 'ETH', bps: 5_000 }, { coin: 'SOL', bps: 5_000 }], wallets = [base.wallets[0]!, { namespace: 'solana', address: FIXTURE_SOLANA, verified: true, origin: 'CONNECTED' }] as never, who = { evm: OWNER, solana: FIXTURE_SOLANA };
const holds = (held: readonly object[] = []) => [0, 1].map(wallet => ({ wallet, code: null, held: wallet ? [] : held, inTransit: [] })) as never;
const across = (rows: readonly SnapshotRowInput[], target = HALF, more: Partial<SnapshotInput> = {}, signers: { evm: string | null; solana: string | null } = who) => { const snapshot = fixtureSnapshot({ rows, protocols: [], risk: [], wallets, networks: base.networks.filter(item => item.wallet < 2), holds: holds(), ...more } as never), measured = measureAllocation([snapshot], target); return { plan: planRebalance(measured), crossings: planCrossings(measured, planRebalance(measured), snapshot, signers) }; };

describe('what no swap solves', () => {
  it('goes from the surplus on one network to the shortfall on another, after every swap that needs no bridge', () => {
    // $10,000 of USDC on Base: half of it buys ether there, and the SOL half exists only on Solana.
    const { plan, crossings } = across([usdc('10000000000'), sol('100000000')]); expect(plan.places.map(place => place.swaps.map(({ from, to }) => `${from.symbol} > ${to.symbol}`))).toEqual([['USDC > ETH']]); expect(plan.reasons).toContain('OTHER_NETWORK');
    expect(crossings!.crossings.map(({ from, to, amount }) => [from.network, from.symbol, to.network, to.symbol, amount])).toEqual([['base', 'USDC', 'solana', 'SOL', '4990']]); expect(crossings!.unresolvedCents).toBeLessThan(100n); expect(crossings!.driftAfter).toBe('0'); expect(Number(plan.driftAfter)).toBeGreaterThan(49);
  });
  it('spends only what is free: not what other work holds, not the coin kept for fees, and nothing that is not above its target', () => {
    const held = { holds: holds([{ asset: `base:${FIXTURE_USDC}`, units: '4000000000', sent: '0', operations: 1 }]) }, { crossings } = across([usdc('5000000000')], [{ coin: 'SOL', bps: 10_000 }], held); expect(crossings!.crossings[0]!.amount).toBe('1000'); expect(crossings!.unresolvedCents).toBe(400_000n);
    const coin = across([eth('1000000000000000000')], [{ coin: 'SOL', bps: 10_000 }]).crossings!.crossings[0]!; expect(coin.units).toBeLessThan(10n ** 18n); expect(across([eth('1000000000000000000'), sol('20000000000')]).crossings).toBeNull();
  });
  it('is nothing for a wallet that does not sign here, a side without a wallet, or a portfolio read in part', () => {
    const rows = [usdc('10000000000')]; expect(across(rows, HALF, {}, { evm: '0x9999999999999999999999999999999999999999', solana: FIXTURE_SOLANA }).crossings).toBeNull(); expect(across(rows, HALF, {}, { evm: OWNER, solana: null }).crossings).toBeNull();
    expect(across(rows, HALF, { networks: base.networks.filter(item => item.wallet < 2).map(item => item.network === 'ethereum' ? { ...item, status: 'UNAVAILABLE' } : item) as never }).crossings).toBeNull();
  });
});
describe('the button', () => {
  const crossing = () => across([usdc('10000500000')], [{ coin: 'SOL', bps: 10_000 }]).crossings!.crossings[0]!;
  it('is an ordinary bridge of the exact grammar in both languages, for that amount and by the best route, and the history keeps no figure of it', () => {
    expect([crossingButton(crossing(), 'PT'), crossingButton(crossing(), 'EN')]).toEqual(['Levar 10000,5 USDC da Base para SOL na Solana', 'Move 10000.5 USDC on Base to SOL on Solana']);
    for (const language of ['PT', 'EN'] as const) { const label = crossingButton(crossing(), language), request = crossingButtonRequest(label)!; expect(request.amount).toBe('10000.5'); expect(parseLocalCommand(request.sentence, initialWorkflow(), dappReviewContext(), OWNER)).toMatchObject({ type: 'ADD_UNIVERSAL_BRIDGE', input: { source: 'base', destination: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '10000.5', routing: 'BEST' } }); expect(crossingChosen(label)).toBe('[chose to move part of the portfolio to another network]');
      // The same words typed are a request like any other, and the model reads them.
      expect(optionChosen(label)).toBeNull(); }
    for (const other of ['Levar 10 USDC da Base', 'Move 10 USDC on Base to SOL on Base', 'Move ten USDC on Base to SOL on Solana', 'Move 10 USDC on Base Sepolia to SOL on Solana', 'Levar 10 USDC da Base para SOL na Solana agora']) expect(crossingButtonRequest(other)).toBeNull();
  });
  it('is offered on the web to the owner who asked to prepare it, beside what it would solve, and nowhere else', () => {
    const report = { snapshot: fixtureSnapshot({ rows: [usdc('10000000000')], protocols: [], risk: [], wallets, networks: base.networks.filter(item => item.wallet < 2), holds: holds() } as never), omittedWallets: 0, bitcoin: 'NONE' } as PortfolioReport, given = { report, memory: null, language: 'PT' as const, place: 'WEB' as const, timezone: 'UTC', now: Date.parse('2026-12-20T12:00:00Z'), signers: who };
    const prepared = allocationAnswer({ op: 'PREPARE', target: HALF }, given); expect(prepared.options).toEqual(['Levar 5000 USDC da Base para SOL na Solana']); expect(prepared.text).toContain('Entre redes, se você permitir: 5.000 USDC da Base para SOL na Solana, cerca de'); expect(prepared.text).not.toContain('não faz ponte'); expect(prepared.recall).not.toMatch(/5\.?000/);
    expect(allocationAnswer({ op: 'COMPARE', target: HALF }, given).options).toEqual([]); const elsewhere = allocationAnswer({ op: 'PREPARE', target: HALF }, { ...given, place: 'TELEGRAM' }); expect(elsewhere.options).toEqual([]); expect(elsewhere.text).toContain('não faz ponte');
  });
});

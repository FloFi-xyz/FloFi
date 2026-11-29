// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (Dashboard): a lending position's actions are capability-driven (only what was read), and each one authors
 * exactly one step through `createSolanaLendingWorkflowNode`, bound to that position's protocol, one of its own markets and its explicit position
 * address — never another market, never another protocol. Repay all authors the scan's ceiling as a FULL repay; Withdraw all only without debt.
 */
import { describe, expect, it } from 'vitest';
import { JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET } from '@defi-workflow-engine/action-registry';
import { createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import { editorReducer, initialEditor } from './editor';
import type { Command } from './commands';
import { cryptoReviewContext } from './crypto-action-picker';
import { lendingProtocolOf, solanaLendingDetails } from './solana-lending-authoring';
import { lendingPositionActions, lendingPositionChoice, lendingPositionCommandInput, lendingPositionPreparationRefusal, lendingPositionTargets,
  type LendingPositionAmount, type LendingPositionView } from './solana-lending-positions';

const OWNER = createMockedSolanaWallet().owner, OBLIGATION = createMockedSolanaWallet().owner, VAULT_POSITION = createMockedSolanaWallet().owner;
const WSOL = 'So11111111111111111111111111111111111111112', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', JL_USDC = '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D';
const amount = (patch: Partial<LendingPositionAmount> & Pick<LendingPositionAmount, 'marketId' | 'symbol' | 'mint' | 'decimals' | 'units'>): LendingPositionAmount =>
  ({ valueUsd: null, aprBps: null, rewardsAprBps: null, withdrawableUnits: null, repayAllUnits: null, ...patch });
const base = { identifiers: [], collateralValue: null, debtValue: null, borrowCapacity: null, manageable: true, readOnly: null, slot: 1, ratesObservedAt: null, ratesSlot: null } as const;
const kamino = (patch: Partial<LendingPositionView> = {}): LendingPositionView => ({ ...base,
  ref: { protocol: 'kamino-lend', chain: KAMINO_LEND_MAINNET.chain, kind: 'KAMINO_OBLIGATION', positionId: OBLIGATION, owner: OWNER }, marketId: null, label: 'Kamino Main Market',
  supplied: [amount({ marketId: 'kamino-main-sol', symbol: 'SOL', mint: WSOL, decimals: 9, units: '2000000000' })],
  borrowed: [amount({ marketId: 'kamino-main-usdc', symbol: 'USDC', mint: USDC, decimals: 6, units: '100000000', repayAllUnits: '100200000' })],
  risk: { model: 'KAMINO_LTV', ltvBps: 3_333, maxLtvBps: 7_400, liquidationLtvBps: 7_500 }, ...patch });
const vault = (patch: Partial<LendingPositionView> = {}): LendingPositionView => ({ ...base,
  ref: { protocol: 'jupiter-lend', chain: JUPITER_LEND_MAINNET.chain, kind: 'JUPITER_VAULT', positionId: VAULT_POSITION, owner: OWNER }, marketId: 'jupiter-lend-vault-1',
  label: 'Jupiter Lend Borrow · SOL/USDC', supplied: [amount({ marketId: 'jupiter-lend-vault-1', symbol: 'SOL', mint: WSOL, decimals: 9, units: '1000000000' })],
  borrowed: [amount({ marketId: 'jupiter-lend-vault-1', symbol: 'USDC', mint: USDC, decimals: 6, units: '10000000', repayAllUnits: '10000500' })],
  risk: { model: 'JUPITER_VAULT_RATIO', debtRatioBps: 1_000, collateralFactorBps: 7_500, liquidationThresholdBps: 8_000, liquidationMaxLimitBps: 9_000 }, ...patch });
const earn = (patch: Partial<LendingPositionView> = {}): LendingPositionView => ({ ...base,
  ref: { protocol: 'jupiter-lend', chain: JUPITER_LEND_MAINNET.chain, kind: 'JUPITER_EARN', positionId: JL_USDC, owner: OWNER }, marketId: 'jupiter-lend-earn-usdc',
  label: 'Jupiter Lend Earn · USDC', supplied: [amount({ marketId: 'jupiter-lend-earn-usdc', symbol: 'USDC', mint: USDC, decimals: 6, units: '5000000' })], borrowed: [],
  risk: { model: 'NONE' }, ...patch });
const summary = (view: LendingPositionView) => lendingPositionTargets(view).map(t => [t.action, t.marketId, t.mode, t.amount]);
/** Commit the prepared choice exactly as the Dashboard's Editor hand-off does and read the node back. */
function author(view: LendingPositionView, action: Parameters<typeof lendingPositionChoice>[1]['action'], marketId: string, typed?: string) {
  const choice = lendingPositionChoice(view, { action, marketId }, typed), input = lendingPositionCommandInput(choice);
  const state = editorReducer(initialEditor(), { type: 'ADD_CRYPTO_ACTION', input, source: 'CANVAS', baseRevision: 0 } as Command, cryptoReviewContext('Solana'));
  expect(state.error).toBeNull();
  const node = state.workflow.nodes.find(n => n.actionType === choice.action)!;
  return { choice, node, details: solanaLendingDetails(node)! };
}

describe('Dashboard lending position actions', () => {
  it('a Kamino Lend obligation offers Add supply / Borrow on the pinned reserves, Repay and Repay all on what it owes, Withdraw on what it holds; no Withdraw all with debt', () => {
    expect(summary(kamino())).toEqual([
      ['SUPPLY', 'kamino-main-sol', 'EXACT', null], ['SUPPLY', 'kamino-main-usdc', 'EXACT', null], ['SUPPLY', 'kamino-main-usdt', 'EXACT', null],
      ['BORROW', 'kamino-main-sol', 'EXACT', null], ['BORROW', 'kamino-main-usdc', 'EXACT', null], ['BORROW', 'kamino-main-usdt', 'EXACT', null],
      ['REPAY', 'kamino-main-usdc', 'EXACT', null], ['WITHDRAW', 'kamino-main-sol', 'EXACT', null], ['REPAY_ALL', 'kamino-main-usdc', 'FULL', '100.2']]);
    // No debt (read as none): Withdraw all, of exactly what it holds now. No collateral: no Borrow.
    const repaid = kamino({ borrowed: [] });
    expect(lendingPositionActions(repaid)).toEqual(['SUPPLY', 'BORROW', 'WITHDRAW', 'WITHDRAW_ALL']);
    expect(summary(repaid).find(t => t[0] === 'WITHDRAW_ALL')).toEqual(['WITHDRAW_ALL', 'kamino-main-sol', 'FULL', '2']);
    expect(lendingPositionActions(kamino({ supplied: [], borrowed: [] }))).toEqual(['SUPPLY']);
    // An unread debt is never assumed to be none, and an unread amount offers nothing for it.
    const unread = kamino({ borrowed: [amount({ marketId: 'kamino-main-usdc', symbol: 'USDC', mint: USDC, decimals: 6, units: null })] });
    expect(lendingPositionActions(unread)).toEqual(['SUPPLY', 'BORROW', 'WITHDRAW']);
    // Repay all only with the ceiling the scan computed.
    expect(lendingPositionActions(kamino({ borrowed: [amount({ marketId: 'kamino-main-usdc', symbol: 'USDC', mint: USDC, decimals: 6, units: '1' })] }))).not.toContain('REPAY_ALL');
    // Read-only positions (an elevation group, another market, …) offer nothing.
    expect(lendingPositionTargets(kamino({ manageable: false, readOnly: 'ELEVATION_GROUP' }))).toEqual([]);
  });

  it('each Kamino action authors one step bound to this obligation and the chosen reserve; Repay all is a FULL repay with the proposed ceiling', () => {
    const repay = author(kamino(), 'REPAY', 'kamino-main-usdc', '25');
    expect(repay.choice).toEqual({ protocol: 'kamino-lend', action: 'repay', marketId: 'kamino-main-usdc', amount: '25', position: OBLIGATION });
    expect(repay.details).toMatchObject({ protocol: 'kamino-lend', marketId: 'kamino-main-usdc', action: 'repay', mode: 'EXACT', units: '25000000', position: OBLIGATION });
    expect(lendingProtocolOf(repay.node)).toBe('kamino-lend');
    const all = author(kamino(), 'REPAY_ALL', 'kamino-main-usdc');
    expect(all.choice).toEqual({ protocol: 'kamino-lend', action: 'repay', marketId: 'kamino-main-usdc', amount: '100.2', mode: 'FULL', position: OBLIGATION });
    expect(all.details).toMatchObject({ mode: 'FULL', units: '100200000', position: OBLIGATION });
    expect(author(kamino(), 'SUPPLY', 'kamino-main-usdt', '7.5').details).toMatchObject({ marketId: 'kamino-main-usdt', action: 'supply', units: '7500000', position: OBLIGATION });
    expect(author(kamino({ borrowed: [] }), 'WITHDRAW_ALL', 'kamino-main-sol').details).toMatchObject({ action: 'withdraw', mode: 'FULL', units: '2000000000' });
  });

  it('refuses an amount that is empty, zero or too precise, and any market or action this position does not offer (another protocol\'s market included)', () => {
    for (const typed of ['', '0', 'abc', '-1']) expect(() => lendingPositionChoice(kamino(), { action: 'REPAY', marketId: 'kamino-main-usdc' }, typed), typed).toThrow('SOLANA_LENDING_AMOUNT_INVALID');
    expect(() => lendingPositionChoice(kamino(), { action: 'REPAY', marketId: 'kamino-main-usdc' }, '1.0000001')).toThrow('SOLANA_LENDING_AMOUNT_PRECISION');
    for (const target of [{ action: 'REPAY', marketId: 'kamino-main-sol' }, { action: 'SUPPLY', marketId: 'jupiter-lend-earn-usdc' }, { action: 'WITHDRAW_ALL', marketId: 'kamino-main-sol' },
      { action: 'BORROW', marketId: 'jupiter-lend-vault-1' }] as const)
      expect(() => lendingPositionChoice(kamino(), target, '1'), JSON.stringify(target)).toThrow('SOLANA_LENDING_POSITION_ACTION_UNAVAILABLE');
    expect(() => lendingPositionCommandInput({ protocol: 'jupiter-lend', action: 'supply', marketId: 'kamino-main-sol', amount: '1' })).toThrow('SOLANA_LENDING_MARKET_UNSUPPORTED');
  });

  it('a Jupiter Lend vault position: its own collateral and debt only, bound to its Position account; an Earn deposit has no position to bind', () => {
    expect(summary(vault())).toEqual([['SUPPLY', 'jupiter-lend-vault-1', 'EXACT', null], ['BORROW', 'jupiter-lend-vault-1', 'EXACT', null],
      ['REPAY', 'jupiter-lend-vault-1', 'EXACT', null], ['WITHDRAW', 'jupiter-lend-vault-1', 'EXACT', null], ['REPAY_ALL', 'jupiter-lend-vault-1', 'FULL', '10.0005']]);
    const borrow = author(vault(), 'BORROW', 'jupiter-lend-vault-1', '3');
    expect(borrow.details).toMatchObject({ protocol: 'jupiter-lend', marketId: 'jupiter-lend-vault-1', action: 'borrow', asset: { symbol: 'USDC' }, position: VAULT_POSITION });
    const collateral = author(vault(), 'SUPPLY', 'jupiter-lend-vault-1', '0.5');
    expect(collateral.details).toMatchObject({ action: 'supply', asset: { symbol: 'SOL' }, units: '500000000', position: VAULT_POSITION });
    expect(lendingPositionActions(vault({ borrowed: [amount({ marketId: 'jupiter-lend-vault-1', symbol: 'USDC', mint: USDC, decimals: 6, units: '0' })] })))
      .toEqual(['SUPPLY', 'BORROW', 'WITHDRAW', 'WITHDRAW_ALL']);
    expect(summary(earn())).toEqual([['SUPPLY', 'jupiter-lend-earn-usdc', 'EXACT', null], ['WITHDRAW', 'jupiter-lend-earn-usdc', 'EXACT', null],
      ['WITHDRAW_ALL', 'jupiter-lend-earn-usdc', 'FULL', '5']]);
    const all = author(earn(), 'WITHDRAW_ALL', 'jupiter-lend-earn-usdc');
    expect(all.choice).toEqual({ protocol: 'jupiter-lend', action: 'withdraw', marketId: 'jupiter-lend-earn-usdc', amount: '5', mode: 'FULL' });
    expect(all.details).toMatchObject({ product: 'JUPITER_EARN', mode: 'FULL', position: 'DEFAULT' });
    expect(lendingPositionActions(earn({ supplied: [amount({ marketId: 'jupiter-lend-earn-usdc', symbol: 'USDC', mint: USDC, decimals: 6, units: null })] }))).toEqual(['SUPPLY']);
  });

  it('the open workflow decides: never changed while it is executed; a workflow with other steps asks for a new workflow; an empty one takes the step', () => {
    expect(lendingPositionPreparationRefusal({ nodes: [] }, true)).toBe('POSITION_WORKFLOW_EXECUTING');
    expect(lendingPositionPreparationRefusal({ nodes: [{ actionType: 'supply' }] }, false)).toBe('POSITION_WORKFLOW_HAS_OTHER_STEPS');
    expect(lendingPositionPreparationRefusal({ nodes: [{ actionType: 'mock-start' }] }, false)).toBeNull();
    expect(lendingPositionPreparationRefusal(initialEditor().workflow, false)).toBeNull();
  });
});

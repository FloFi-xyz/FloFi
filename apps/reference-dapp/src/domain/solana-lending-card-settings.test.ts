// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (cards review follow-up): the Solana lending step's Settings edits (FULL, explicit position) as the
 * ordinary SET_CRYPTO_ACTION they dispatch, the closed codes the owner reads, a card moved off Solana lending, the FULL summary lines, the
 * fee facts (Supply FEEABLE; Borrow / Repay / Withdraw not applicable) and the borrow cap a card shows. Pure: no network, nothing signed.
 */
import { describe, expect, it } from 'vitest';
import type { SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { editorReducer, initialEditor, type EditorState } from './editor';
import type { Command } from './commands';
import { createCryptoActionNode, cryptoInputOf, cryptoReviewContext, selectCryptoNetwork, type CryptoSelection } from './crypto-action-picker';
import { canvasAmountCommand, canvasAmountMessage, solanaLendingKept, solanaLendingSettingsInput } from './canvas-action-setup';
import { composerSummary, solanaLendingDetailLine } from './composer-presentation';
import { platformFeeFacts } from './assistant-facts';
import { lendingCardFunding, solanaLendingCardCatalog } from './lending-card-catalog';
import { solanaLendingDetails, solanaLendingMarketOption } from './solana-lending-authoring';

const OWNER = '0x1111111111111111111111111111111111111111', POSITION = 'Fm7mfcbKeHsUo2u8nDWjpcAfNudKk7XqzGu1QW8k6PJx';
const context = cryptoReviewContext('Solana'), USDC_RESERVE = solanaLendingMarketOption('kamino-main-usdc', 'borrow')!.market;
const selection = (action: CryptoSelection['action'], market: string, from: string, protocol: 'kamino-lend' | 'jupiter-lend' = market.startsWith('kamino') ? 'kamino-lend' : 'jupiter-lend'): CryptoSelection =>
  ({ action, network: 'Solana', from, protocol, market });
function add(sel: CryptoSelection, amount = '10'): EditorState {
  const state = editorReducer(initialEditor(), { type: 'ADD_CRYPTO_ACTION', input: { selection: sel, amount, slippage: '50', beneficiary: OWNER }, source: 'CANVAS', baseRevision: 0 } as Command, context);
  expect(state.error).toBeNull();
  return state;
}
const step = (state: EditorState) => state.workflow.nodes.find(node => !node.actionType.startsWith('mock-'))!;
/** What the Settings form dispatches for one change, through the same reducer guard it applies first. */
function settings(state: EditorState, change: Parameters<typeof solanaLendingSettingsInput>[1]): EditorState {
  const node = step(state), input = cryptoInputOf(node)!;
  return editorReducer(state, { type: 'SET_CRYPTO_ACTION', nodeId: node.nodeId, input: solanaLendingSettingsInput(input, change), source: 'CANVAS', baseRevision: state.workflow.revision } as Command, context);
}

describe('Solana lending step Settings (cards review follow-up)', () => {
  it('the FULL toggle and an explicit position are each one SET_CRYPTO_ACTION of the same step; clearing them returns to EXACT / DEFAULT', () => {
    let state = add(selection('repay', 'kamino-main-usdc', 'USDC'), '25');
    state = settings(state, { amountMode: 'FULL' });
    expect(state.error).toBeNull();
    expect(solanaLendingDetails(step(state))).toMatchObject({ action: 'repay', mode: 'FULL', units: '25000000', position: 'DEFAULT' });
    state = settings(state, { position: ` ${POSITION} ` });
    expect(solanaLendingDetails(step(state))).toMatchObject({ mode: 'FULL', position: POSITION });
    state = settings(settings(state, { amountMode: null }), { position: null });
    expect(solanaLendingDetails(step(state))).toMatchObject({ mode: 'EXACT', position: 'DEFAULT' });
  });

  it('a card amount edit of a "repay all" / "withdraw all" step keeps FULL: the typed amount is the new ceiling / expected amount', () => {
    for (const [sel, amount] of [[selection('repay', 'kamino-main-usdc', 'USDC'), '60'], [selection('withdraw', 'jupiter-lend-earn-usdc', 'USDC'), '15']] as const) {
      const state = settings(settings(add(sel, '25'), { amountMode: 'FULL' }), sel.action === 'repay' ? { position: POSITION } : { amountMode: 'FULL' });
      const id = step(state).nodeId, command = canvasAmountCommand(state, null, { [id]: amount }, id, context) as Extract<Command, { type: 'SET_CRYPTO_ACTION' }>;
      expect(command).toMatchObject({ type: 'SET_CRYPTO_ACTION', nodeId: id, input: { amount, amountMode: 'FULL', selection: { market: sel.market } } });
      const edited = editorReducer(state, command, context);
      expect(edited.error).toBeNull();
      expect(solanaLendingDetails(step(edited))).toMatchObject({ mode: 'FULL', amount, position: sel.action === 'repay' ? POSITION : 'DEFAULT' });
    }
  });

  it('refusals are closed codes the owner reads in plain words: an EVM address, an Earn position, FULL on a Supply', () => {
    const repay = add(selection('repay', 'kamino-main-usdc', 'USDC'));
    let caught: unknown;
    try { settings(repay, { position: '0x' + '2'.repeat(40) }); } catch (cause) { caught = cause; }
    expect((caught as Error).message).toBe('SOLANA_LENDING_POSITION_INVALID');
    expect(canvasAmountMessage(caught)).toBe('Enter a valid Solana position address (a Kamino Lend obligation or a Jupiter Lend vault position).');
    // The Settings form never offers these (an Earn step has no position field; FULL is offered for Repay and Withdraw only); the reducer still
    // refuses them and leaves the step unchanged, and the node constructor names the closed code.
    const earnState = add(selection('withdraw', 'jupiter-lend-earn-usdc', 'USDC')), earn = settings(earnState, { position: POSITION });
    expect(earn.error).toBe('INVALID_COMMAND');
    expect(earn.workflow).toBe(earnState.workflow);
    expect(() => createCryptoActionNode('node-x', { ...cryptoInputOf(step(earnState))!, position: POSITION })).toThrow('SOLANA_LENDING_POSITION_UNSUPPORTED');
    expect(canvasAmountMessage(new Error('SOLANA_LENDING_POSITION_UNSUPPORTED'))).toBe('A Jupiter Lend Earn deposit has no position to choose. Use your connected wallet’s Earn deposit.');
    const supplyState = add(selection('supply', 'kamino-main-usdc', 'USDC'));
    expect(settings(supplyState, { amountMode: 'FULL' })).toMatchObject({ error: 'INVALID_COMMAND', workflow: supplyState.workflow });
    expect(() => createCryptoActionNode('node-x', { ...cryptoInputOf(step(supplyState))!, amountMode: 'FULL' })).toThrow('SOLANA_LENDING_FULL_UNSUPPORTED');
    expect(canvasAmountMessage(new Error('SOLANA_LENDING_FULL_UNSUPPORTED'))).toBe('Only Repay and Withdraw can use the whole position. Enter an exact amount.');
    // Fields a lending step cannot carry are refused, never silently dropped.
    expect(() => createCryptoActionNode('node-x', { ...cryptoInputOf(step(supplyState))!, recipient: POSITION })).toThrow('SOLANA_LENDING_FIELDS_UNSUPPORTED');
    expect(canvasAmountMessage(new Error('SOLANA_LENDING_MARKET_UNSUPPORTED'))).toBe('This market is not available for this action. Choose another market.');
  });

  it('a card moved off Solana lending keeps neither FULL nor a position (the Aave edit applies); a market switch keeps FULL and drops the position', () => {
    const state = settings(settings(add(selection('repay', 'kamino-main-usdc', 'USDC'), '25'), { amountMode: 'FULL' }), { position: POSITION });
    const input = cryptoInputOf(step(state))!;
    expect(input).toMatchObject({ amountMode: 'FULL', position: POSITION });
    const aave = selectCryptoNetwork('repay', 'Base', input.selection);
    expect(aave).not.toHaveProperty('protocol');
    const kept = solanaLendingKept(input, aave);
    expect(kept).not.toHaveProperty('amountMode');
    expect(kept).not.toHaveProperty('position');
    const moved = editorReducer(state, { type: 'SET_CRYPTO_ACTION', nodeId: step(state).nodeId, input: { ...kept, selection: aave, beneficiary: OWNER }, source: 'CANVAS',
      baseRevision: state.workflow.revision } as Command, cryptoReviewContext('Base'));
    expect(moved.error).toBeNull();
    expect(solanaLendingDetails(step(moved))).toBeNull();
    expect(step(moved).chainId).toBe('eip155:8453');
    // Another market of the same protocol: FULL stays the owner's choice, the position (bound to the old market) does not.
    const usdt = solanaLendingKept(input, selection('repay', 'kamino-main-usdt', 'USDT'));
    expect(usdt).toMatchObject({ amountMode: 'FULL' });
    expect(usdt).not.toHaveProperty('position');
    // Nothing moved: the very same input.
    expect(solanaLendingKept(input, input.selection)).toBe(input);
  });

  it('a FULL step\'s summary says what its amount is: the most a Repay all spends, what a Withdraw all expects — never the amount repaid', () => {
    const repay = settings(add(selection('repay', 'kamino-main-usdc', 'USDC'), '100.2'), { amountMode: 'FULL' });
    expect(composerSummary(repay.workflow, step(repay), context)).toMatchObject({ provider: 'Kamino Lend', amountKind: 'MAXIMUM',
      detail: expect.stringContaining('Repay all · spends at most 100.2 USDC') });
    const withdraw = settings(add(selection('withdraw', 'jupiter-lend-earn-usdc', 'USDC'), '5'), { amountMode: 'FULL' });
    expect(composerSummary(withdraw.workflow, step(withdraw), context)).toMatchObject({ provider: 'Jupiter Lend', amountKind: 'EXPECTED',
      detail: expect.stringContaining('Withdraw all · expected 5 USDC') });
    const exact = add(selection('repay', 'kamino-main-usdc', 'USDC'), '3');
    expect(composerSummary(exact.workflow, step(exact), context).amountKind).toBeUndefined();
    expect(solanaLendingDetailLine({ action: 'supply', mode: 'FULL' }, '1 SOL', 'tail')).toBe('tail');
    expect(solanaLendingDetailLine({ action: 'repay', mode: 'FULL' }, null, 'tail')).toBe('Repay all · tail');
  });

  it('fee facts: a Solana lending Supply is FEEABLE at 0.80% of its amount; Borrow, Repay and Withdraw are not applicable', () => {
    const supply = add(selection('supply', 'kamino-main-usdc', 'USDC'), '100');
    expect(platformFeeFacts(supply.workflow, context)).toMatchObject({ status: 'FEEABLE', amounts: [expect.stringMatching(/^0\.8 USDC$|^0\.80 USDC$/)] });
    for (const [action, market, from] of [['borrow', 'kamino-main-usdc', 'USDC'], ['repay', 'jupiter-lend-vault-1', 'USDC'], ['withdraw', 'jupiter-lend-earn-sol', 'SOL']] as const)
      expect(platformFeeFacts(add(selection(action, market, from), '1').workflow, context).status, action).toBe('NOT_APPLICABLE');
  });

  it('a Borrow card shows the remaining borrow cap only when it was read as a number; a cap read as 0 closes the market; Supply never shows a borrow cap', () => {
    const view = (borrowCapRemaining: string | null): SolanaLendingMarketView => ({ protocol: 'kamino-lend', providerLabel: 'Kamino Lend', product: 'KAMINO_RESERVE',
      marketId: 'kamino-main-usdc', market: USDC_RESERVE, label: 'Kamino Main Market · USDC', status: 'ACTIVE',
      asset: { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', decimals: 6, amount: '0' }, debt: null, operations: ['supply', 'borrow', 'repay', 'withdraw'],
      supplyAprBps: 400, borrowAprBps: 600, rewardsAprBps: null, incentives: 'NOT_INCLUDED', utilizationBps: 7_000, totalSupply: '1', totalBorrow: '1', availableLiquidity: '1000000000000',
      depositCapRemaining: null, borrowCapRemaining, maxLtvBps: 8_000, liquidationThresholdBps: 8_500, liquidationMaxLimitBps: null, borrowFactorPct: 100, liquidationPenaltyBps: 500,
      collateralEligible: true, price: '1', priceQuote: 'USD', slot: 1, observedAt: '2026-11-29T04:00:00.000Z', provenance: 'MOCKED', notes: [] });
    const entry = (kind: 'borrow' | 'supply', cap: string | null) =>
      solanaLendingCardCatalog(kind, 'kamino-lend', { markets: [view(cap)], failed: false, loading: false }).entries.find(e => e.marketId === 'kamino-main-usdc')!;
    expect(entry('borrow', '5000000')).toMatchObject({ live: true, selectable: true, borrowCap: { units: '5000000', symbol: 'USDC', decimals: 6 } });
    expect(entry('borrow', '0')).toMatchObject({ live: true, selectable: false, reason: 'CAP_REACHED' });
    expect(entry('supply', '5000000').borrowCap).toBeNull();
    expect(entry('borrow', null)).toMatchObject({ live: true, borrowCap: null });
    // Loading claims nothing: no facts, neither "unavailable".
    expect(solanaLendingCardCatalog('borrow', 'kamino-lend', { markets: null, failed: false, loading: true }).state).toBe('LOADING');
  });

  it('funding: a same-protocol market switch names the new market, not the protocol it already was on', () => {
    const saved = selection('supply', 'jupiter-lend-earn-sol', 'SOL'), draft = selection('supply', 'jupiter-lend-vault-1', 'SOL');
    const sequence = { steps: [{ nodeId: 'node-002', fundedBy: null }, { nodeId: 'node-003', fundedBy: 0 }] };
    expect(lendingCardFunding(sequence, 'node-003', ['node-002', 'node-003'], saved, draft)).toMatchObject({ changed: false, protocolChanged: 'Jupiter Lend Borrow · SOL/USDC' });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (cards): the same Supply / Borrow / Repay / Withdraw cards on Solana with a protocol (Kamino Lend /
 * Jupiter Lend) and a market choice. A selection names its protocol and registry market (never a symbol alone), authors the protocol's canonical
 * node and round-trips through the card; Aave selections, readers and forms never see a Solana node, and a protocol switch never keeps the other
 * protocol's adapter. MOCKED closed replay only (the compiler's in-memory chains): nothing here reaches a network or a wallet.
 */
import { describe, expect, it } from 'vitest';
import { createMockedJupiterLendChain, createMockedKaminoChain, readSolanaLendingMarkets, solanaLendingApyBps, type SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { readSupplyNode } from '@defi-workflow-engine/workflow-contracts';
import { createCryptoActionNode, cryptoInputOf, cryptoNetworks, cryptoProfile, cryptoReviewContext, cryptoSelectionOf, cryptoTokenOptions, followOnSelection, lendingMarketChoices,
  lendingProtocols, newCardProfile, selectCryptoMarket, selectCryptoNetwork, selectCryptoProtocol, selectCryptoToken, solanaOnlyLendingStart, validCryptoSelection,
  type CryptoSelection } from './crypto-action-picker';
import { editorReducer, initialEditor } from './editor';
import { editorHistoryReducer, initialEditorHistory, type EditorHistory } from './editor-history';
import { actionReviewValue, canEditCanvasAmount, canvasAmountCommand, setupSummary } from './canvas-action-setup';
import { borrowDetails, lendingAmountLabel, lendingNodeAsset, repayDetails, supplyDetails, withdrawDetails } from './supply-authoring';
import { composerSummary } from './composer-presentation';
import { lendingCardFunding, SOLANA_CARD_MARKET_NOTE_TEXT, solanaLendingCardApyBps, solanaLendingCardCatalog, solanaLiveMarket } from './lending-card-catalog';
import { solanaLendingDetails, solanaLendingMarketOption, solanaLendingMarketFor } from './solana-lending-authoring';
import { workflowSteps } from './workflow-steps';
import { solanaLendingMarketsOf } from '../state/solana-lending-reads';

const context = cryptoReviewContext('Solana');
const OWNER = '0x1111111111111111111111111111111111111111';
const NOW_S = Math.floor(Date.parse('2026-11-29T04:00:00.000Z') / 1000);
const sol = (action: 'supply' | 'borrow' | 'repay' | 'withdraw', protocol: 'kamino-lend' | 'jupiter-lend', market: string): CryptoSelection => {
  const option = solanaLendingMarketOption(market, action)!;
  return { action, network: 'Solana', from: option.asset.symbol, protocol, market };
};
const node = (selection: CryptoSelection, amount = '1', extra: { amountMode?: 'FULL'; position?: string } = {}) =>
  createCryptoActionNode('node-002', { selection, amount, slippage: '50', beneficiary: OWNER, ...extra });
const workflowWith = (...nodes: ReturnType<typeof createCryptoActionNode>[]) => ({ ...initialEditor().workflow, nodes });

describe('the lending card picker on Solana: one profile per protocol, the EVM cards unchanged', () => {
  it.each(['supply', 'borrow', 'repay', 'withdraw'] as const)('%s offers Kamino Lend and Jupiter Lend on Solana mainnet only, after the Aave markets', action => {
    const solana = cryptoNetworks(action, 'mainnet').filter(profile => profile.network === 'Solana');
    expect(solana.map(profile => [profile.provider, profile.protocol])).toEqual([['Kamino Lend', 'kamino-lend'], ['Jupiter Lend', 'jupiter-lend']]);
    expect(solana[0]!.tokens).toEqual(['SOL', 'USDC', 'USDT']);
    // Jupiter Lend borrows and repays only the vault debt assets (USDC, USDT against SOL); Earn and the vaults' SOL collateral are supply / withdraw.
    expect(solana[1]!.tokens).toEqual(action === 'borrow' || action === 'repay' ? ['USDC', 'USDT'] : ['SOL', 'USDC', 'USDT']);
    expect(cryptoNetworks(action, 'testnet').some(profile => profile.protocol)).toBe(false);
    expect(lendingProtocols(action, 'Solana')).toEqual([{ id: 'kamino-lend', label: 'Kamino Lend' }, { id: 'jupiter-lend', label: 'Jupiter Lend' }]);
    expect(lendingProtocols(action, 'Base')).toEqual([]);
    // An EVM lending selection is exactly {action, network, from}: no protocol or market key, before or after a token pick.
    expect(selectCryptoToken(selectCryptoNetwork(action, 'Base'), 'source', 'USDC')).toEqual({ action, network: 'Base', from: 'USDC' });
    expect(cryptoProfile(selectCryptoNetwork(action, 'Base'))?.provider).toBe('Aave V3');
  });
  it('starts on Kamino Lend, keeps the asset across a network or protocol switch, and refuses mixed selections', () => {
    expect(selectCryptoNetwork('supply', 'Solana')).toEqual({ action: 'supply', network: 'Solana', from: 'SOL', protocol: 'kamino-lend', market: 'kamino-main-sol' });
    const fromBase = selectCryptoNetwork('supply', 'Solana', { action: 'supply', network: 'Base', from: 'USDC' });
    expect(fromBase).toEqual({ action: 'supply', network: 'Solana', from: 'USDC', protocol: 'kamino-lend', market: 'kamino-main-usdc' });
    const jupiter = selectCryptoProtocol(fromBase, 'jupiter-lend');
    expect(jupiter).toEqual({ action: 'supply', network: 'Solana', from: 'USDC', protocol: 'jupiter-lend', market: 'jupiter-lend-earn-usdc' });
    expect(cryptoProfile(jupiter)?.provider).toBe('Jupiter Lend');
    expect(selectCryptoProtocol(jupiter, 'kamino-lend')).toEqual(fromBase);
    // Jupiter Lend cannot borrow SOL: the switch lands on its first borrow market (the SOL/USDC vault's USDC debt), never a Kamino market.
    expect(selectCryptoProtocol(selectCryptoNetwork('borrow', 'Solana'), 'jupiter-lend')).toEqual({ action: 'borrow', network: 'Solana', from: 'USDC', protocol: 'jupiter-lend', market: 'jupiter-lend-vault-1' });
    expect(() => selectCryptoProtocol({ action: 'supply', network: 'Base', from: 'USDC' }, 'kamino-lend')).toThrow('ACTION_PROTOCOL_UNSUPPORTED');
    expect(validCryptoSelection({ action: 'supply', network: 'Base', from: 'USDC', protocol: 'kamino-lend', market: 'kamino-main-usdc' })).toBe(false);
    expect(validCryptoSelection({ action: 'supply', network: 'Solana', from: 'USDC', protocol: 'kamino-lend', market: 'jupiter-lend-earn-usdc' })).toBe(false);
    expect(validCryptoSelection({ action: 'supply', network: 'Solana', from: 'SOL', protocol: 'kamino-lend', market: 'kamino-main-usdc' })).toBe(false);
    expect(validCryptoSelection({ action: 'supply', network: 'Solana', from: 'USDC' })).toBe(false);
    expect(validCryptoSelection({ action: 'borrow', network: 'Solana', from: 'SOL', protocol: 'jupiter-lend', market: 'jupiter-lend-earn-sol' })).toBe(false);
    expect(validCryptoSelection({ action: 'supply', network: 'Base', from: 'USDC', protocol: undefined } as unknown as CryptoSelection)).toBe(false);
    expect(validCryptoSelection(fromBase) && validCryptoSelection(jupiter)).toBe(true);
    expect(cryptoTokenOptions(jupiter, 'source')).toEqual(['SOL', 'USDC', 'USDT']);
    expect(cryptoTokenOptions(jupiter, 'destination')).toEqual([]);
  });
  it('a symbol with several markets is an explicit choice: Jupiter Lend SOL supply (Earn, SOL/USDC vault, SOL/USDT vault)', () => {
    const earn = selectCryptoProtocol(selectCryptoNetwork('supply', 'Solana'), 'jupiter-lend');
    expect(earn.market).toBe('jupiter-lend-earn-sol');
    expect(lendingMarketChoices(earn).map(option => option.marketId)).toEqual(['jupiter-lend-earn-sol', 'jupiter-lend-vault-1', 'jupiter-lend-vault-2']);
    expect(solanaLendingMarketFor('jupiter-lend', 'supply', 'SOL')).toBeNull();
    const vault = selectCryptoMarket(earn, 'jupiter-lend-vault-2');
    expect(vault).toEqual({ action: 'supply', network: 'Solana', from: 'SOL', protocol: 'jupiter-lend', market: 'jupiter-lend-vault-2' });
    // Picking the same symbol keeps the chosen market; picking another symbol moves to that symbol's market; a market id is taken exactly.
    expect(selectCryptoToken(vault, 'source', 'SOL')).toEqual(vault);
    expect(selectCryptoToken(vault, 'source', 'USDC').market).toBe('jupiter-lend-earn-usdc');
    expect(selectCryptoToken(vault, 'source', 'jupiter-lend-vault-1').market).toBe('jupiter-lend-vault-1');
    expect(() => selectCryptoToken(vault, 'source', 'kamino-main-sol')).toThrow('ACTION_TOKEN_UNSUPPORTED');
    expect(() => selectCryptoMarket(vault, 'kamino-main-sol')).toThrow('ACTION_TOKEN_UNSUPPORTED');
    expect(() => selectCryptoToken(vault, 'destination', 'USDC')).toThrow('ACTION_TOKEN_UNSUPPORTED');
    // Borrow: USDC is the SOL/USDC vault, USDT the SOL/USDT vault — one market each, chosen by the asset.
    const borrow = selectCryptoProtocol(selectCryptoNetwork('borrow', 'Solana'), 'jupiter-lend');
    expect(lendingMarketChoices(borrow).map(option => option.marketId)).toEqual(['jupiter-lend-vault-1']);
    expect(selectCryptoToken(borrow, 'source', 'USDT').market).toBe('jupiter-lend-vault-2');
  });
});

describe('the card authors the protocol\'s canonical node and reads it back', () => {
  it.each([['supply', 'kamino-lend', 'kamino-main-usdc'], ['borrow', 'jupiter-lend', 'jupiter-lend-vault-2'], ['repay', 'kamino-lend', 'kamino-main-sol'],
    ['withdraw', 'jupiter-lend', 'jupiter-lend-earn-usdt']] as const)('%s on %s (%s) round-trips selection, amount, mode and position', (action, protocol, market) => {
    const selection = sol(action, protocol, market), authored = node(selection, '2.5');
    expect(authored.adapterConstraints.protocols).toEqual([protocol]);
    expect(solanaLendingDetails(authored)).toMatchObject({ protocol, marketId: market, action, amount: '2.5', mode: 'EXACT', position: 'DEFAULT' });
    // Same keys in the same order: re-picking the saved market is recognised as no edit (editor-history compares JSON).
    expect(JSON.stringify(cryptoSelectionOf(authored))).toBe(JSON.stringify(selection));
    expect(cryptoInputOf(authored)).toEqual({ selection, amount: '2.5', slippage: '100' });
    if (action === 'repay' || action === 'withdraw') {
      const full = node(selection, '3', { amountMode: 'FULL' });
      expect(solanaLendingDetails(full)?.mode).toBe('FULL');
      expect(cryptoInputOf(full)).toMatchObject({ amountMode: 'FULL', amount: '3' });
      expect(createCryptoActionNode('again', cryptoInputOf(full)!)).toEqual({ ...full, nodeId: 'again' });
    } else expect(() => node(selection, '3', { amountMode: 'FULL' })).toThrow('SOLANA_LENDING_FULL_UNSUPPORTED');
  });
  it('keeps an explicit position; refuses Solana-only fields on any other action and an invalid amount', () => {
    const position = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';
    const explicit = node(sol('withdraw', 'kamino-lend', 'kamino-main-sol'), '1', { position });
    expect(cryptoInputOf(explicit)?.position).toBe(position);
    expect(() => createCryptoActionNode('x', { selection: selectCryptoNetwork('supply', 'Base'), amount: '1', slippage: '50', beneficiary: OWNER, amountMode: 'FULL' }))
      .toThrow('ACTION_ASSETS_UNSUPPORTED');
    expect(() => createCryptoActionNode('x', { selection: selectCryptoNetwork('supply', 'Base'), amount: '1', slippage: '50', beneficiary: OWNER, position }))
      .toThrow('ACTION_ASSETS_UNSUPPORTED');
    expect(() => node(sol('supply', 'kamino-lend', 'kamino-main-usdc'), '0.0000001')).toThrow('SOLANA_LENDING_AMOUNT_PRECISION');
    expect(() => node(sol('supply', 'kamino-lend', 'kamino-main-usdc'), '0')).toThrow('SOLANA_LENDING_AMOUNT_INVALID');
  });
  it('Swap SOL → USDC on Solana seeds Supply USDC (by mint and decimals); Swap USDC → SOL seeds Supply SOL', () => {
    const toUsdc = createCryptoActionNode('swap', { selection: { action: 'swap', network: 'Solana', from: 'SOL', to: 'USDC' }, amount: '1', slippage: '50' });
    expect(followOnSelection(workflowWith(toUsdc), 'supply', 'mainnet')).toEqual({ selection: sol('supply', 'kamino-lend', 'kamino-main-usdc') });
    const toSol = createCryptoActionNode('swap', { selection: { action: 'swap', network: 'Solana', from: 'USDC', to: 'SOL' }, amount: '1', slippage: '50' });
    expect(followOnSelection(workflowWith(toSol), 'supply', 'mainnet')).toEqual({ selection: sol('supply', 'kamino-lend', 'kamino-main-sol') });
  });
});

describe('Aave readers never decode a Solana lending node', () => {
  it.each([['supply', 'kamino-main-usdc'], ['borrow', 'kamino-main-usdt'], ['repay', 'kamino-main-sol'], ['withdraw', 'kamino-main-usdc']] as const)('%s (%s): every Aave reader answers null', (action, market) => {
    const authored = node(sol(action, 'kamino-lend', market));
    expect(() => readSupplyNode(authored)).toThrow();
    for (const reader of [supplyDetails, borrowDetails, repayDetails, withdrawDetails, lendingNodeAsset, lendingAmountLabel]) expect(reader(authored)).toBeNull();
    expect(() => composerSummary(workflowWith(authored), authored, context)).not.toThrow();
    expect(canEditCanvasAmount(authored, context, workflowWith(authored))).toBe(true);
  });
  it('composer labels name the protocol, the exact amount and the market; an Earn withdrawal changes no collateral', () => {
    const kamino = node(sol('supply', 'kamino-lend', 'kamino-main-usdc'), '1');
    expect(composerSummary(workflowWith(kamino), kamino, context)).toMatchObject({ action: 'Supply', provider: 'Kamino Lend', chain: 'Solana', amount: '1 USDC',
      detail: 'Kamino Main Market · USDC', risk: undefined });
    const vault = node(sol('borrow', 'jupiter-lend', 'jupiter-lend-vault-1'), '5');
    expect(composerSummary(workflowWith(vault), vault, context)).toMatchObject({ action: 'Borrow', provider: 'Jupiter Lend', amount: '5 USDC', detail: 'Jupiter Lend Borrow · SOL/USDC', risk: 'Variable debt' });
    const earn = node(sol('withdraw', 'jupiter-lend', 'jupiter-lend-earn-sol'), '0.5');
    expect(composerSummary(workflowWith(earn), earn, context)).toMatchObject({ provider: 'Jupiter Lend', amount: '0.5 SOL', risk: undefined });
    const collateral = node(sol('withdraw', 'kamino-lend', 'kamino-main-sol'), '0.5');
    expect(composerSummary(workflowWith(collateral), collateral, context).risk).toBe('Collateral change');
    // A new card names its provider and market before anything is authored.
    expect(setupSummary({ id: 'setup', action: 'supply', amount: '2', beneficiary: OWNER, cryptoSelection: sol('supply', 'jupiter-lend', 'jupiter-lend-vault-1') }, context))
      .toMatchObject({ provider: 'Jupiter Lend', chain: 'Solana', amount: '2 SOL', detail: 'Jupiter Lend Borrow · SOL/USDC' });
  });
  it('the step list types a Solana lending step (protocol, market, real funds), never as Aave', () => {
    const vault = node(sol('borrow', 'jupiter-lend', 'jupiter-lend-vault-2'), '7');
    const [step] = workflowSteps(workflowWith(vault), context);
    expect(step).toMatchObject({ kind: 'BORROW', protocol: 'Jupiter Lend', network: 'Solana', testFunds: false,
      detail: { type: 'SOLANA_LENDING', operation: 'BORROW', input: { protocol: 'jupiter-lend', action: 'borrow', marketId: 'jupiter-lend-vault-2', amount: '7', mode: 'EXACT', position: 'DEFAULT' } } });
  });
});

describe('editing a Solana lending card', () => {
  function added(selection: CryptoSelection, amount: string): EditorHistory {
    const state = editorReducer(initialEditor(), { type: 'ADD_CRYPTO_ACTION', input: { selection, amount, slippage: '50' }, source: 'CANVAS', baseRevision: 0 }, context);
    expect(state.error).toBeNull();
    return { ...initialEditorHistory(), editor: state };
  }
  function commit(state: EditorHistory, id: string): EditorHistory {
    const command = canvasAmountCommand(state.editor, state.actionSetup, state.amountInputs, id, context, state.bridgeNetworkInputs, state.cryptoSelections, state.recipientInputs);
    const authoringAmount = actionReviewValue(state.actionSetup, id, state.amountInputs[id], state.bridgeNetworkInputs[id], state.cryptoSelections[id], state.recipientInputs[id])!;
    return editorHistoryReducer(state, { type: 'COMMAND', command, context, authoringId: id, authoringAmount });
  }
  it('a protocol switch keeps the amount of the same asset and never carries Kamino\'s adapter onto the Jupiter Lend node', () => {
    let state = added(sol('supply', 'kamino-lend', 'kamino-main-usdc'), '10');
    const id = state.editor.workflow.nodes.find(item => item.actionType === 'supply')!.nodeId;
    const kamino = state.editor.workflow.nodes.find(item => item.nodeId === id)!;
    state = editorHistoryReducer(state, { type: 'EDIT_CRYPTO_SELECTION', id, selection: selectCryptoProtocol(cryptoSelectionOf(kamino)!, 'jupiter-lend'), context });
    expect(state.amountInputs[id]).toBe('10');
    state = commit(state, id);
    const jupiter = state.editor.workflow.nodes.find(item => item.nodeId === id)!;
    expect(state.editor.workflow.revision).toBe(2);
    expect(jupiter.adapterConstraints).toEqual({ adapters: [{ id: 'jupiter.lend', version: '1.0.0' }], protocols: ['jupiter-lend'] });
    expect(jupiter.requiredCapabilities).toEqual(['jupiter-lend.supply']);
    expect(solanaLendingDetails(jupiter)).toMatchObject({ protocol: 'jupiter-lend', marketId: 'jupiter-lend-earn-usdc', amount: '10' });
    // The reducer directly: Jupiter Lend → Kamino Lend on the same chain and action keeps nothing of the replaced protocol.
    const back = editorReducer(state.editor, { type: 'SET_CRYPTO_ACTION', nodeId: id, input: { selection: sol('supply', 'kamino-lend', 'kamino-main-usdc'), amount: '10', slippage: '50' },
      source: 'CANVAS', baseRevision: state.editor.workflow.revision }, context);
    expect(back.error).toBeNull();
    expect(back.workflow.nodes.find(item => item.nodeId === id)!.adapterConstraints).toEqual(kamino.adapterConstraints);
  });
  it('a market switch to another asset clears the amount (USDC vault → USDT vault); an amount-only edit keeps protocol, market, mode and position', () => {
    let state = added(sol('repay', 'jupiter-lend', 'jupiter-lend-vault-1'), '4');
    const id = state.editor.workflow.nodes.find(item => item.actionType === 'repay')!.nodeId;
    state = editorHistoryReducer(state, { type: 'EDIT_CRYPTO_SELECTION', id, selection: sol('repay', 'jupiter-lend', 'jupiter-lend-vault-2'), context });
    expect(state.amountInputs[id]).toBe('');
    // Picking the saved market again is no edit at all.
    state = editorHistoryReducer(state, { type: 'EDIT_CRYPTO_SELECTION', id, selection: sol('repay', 'jupiter-lend', 'jupiter-lend-vault-1'), context });
    expect(state.cryptoSelections[id]).toBeUndefined();
    const full = editorReducer(state.editor, { type: 'SET_CRYPTO_ACTION', nodeId: id, input: { selection: sol('repay', 'jupiter-lend', 'jupiter-lend-vault-1'), amount: '4', slippage: '50',
      amountMode: 'FULL', position: '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF' }, source: 'CANVAS', baseRevision: state.editor.workflow.revision }, context);
    expect(full.error).toBeNull();
    state = { ...state, editor: full };
    state = editorHistoryReducer(state, { type: 'EDIT_CANVAS_AMOUNT', id, amount: '6', context });
    state = commit(state, id);
    expect(solanaLendingDetails(state.editor.workflow.nodes.find(item => item.nodeId === id)!)).toMatchObject({ marketId: 'jupiter-lend-vault-1', amount: '6', mode: 'FULL',
      position: '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF' });
    // A market switch drops the explicit position (it belongs to the old market) but keeps FULL.
    state = editorHistoryReducer(state, { type: 'EDIT_CRYPTO_SELECTION', id, selection: sol('repay', 'jupiter-lend', 'jupiter-lend-vault-2'), context });
    state = editorHistoryReducer(state, { type: 'EDIT_CANVAS_AMOUNT', id, amount: '2', context });
    state = commit(state, id);
    expect(solanaLendingDetails(state.editor.workflow.nodes.find(item => item.nodeId === id)!)).toMatchObject({ marketId: 'jupiter-lend-vault-2', amount: '2', mode: 'FULL', position: 'DEFAULT' });
  });
  it('funding: a protocol switch that keeps the delivered asset still funds the step; another asset does not', () => {
    const sequence = { steps: [{ nodeId: 'swap', fundedBy: null }, { nodeId: 'lend', fundedBy: 0 }] }, order = ['swap', 'lend'];
    const saved = sol('supply', 'kamino-lend', 'kamino-main-usdc');
    expect(lendingCardFunding(sequence, 'lend', order, saved)).toEqual({ step: 1, symbol: 'USDC', network: 'Solana', changed: false });
    expect(lendingCardFunding(sequence, 'lend', order, saved, sol('supply', 'jupiter-lend', 'jupiter-lend-earn-usdc')))
      .toEqual({ step: 1, symbol: 'USDC', network: 'Solana', changed: false, protocolChanged: 'Jupiter Lend Earn · USDC' });
    expect(lendingCardFunding(sequence, 'lend', order, saved, sol('supply', 'kamino-lend', 'kamino-main-usdt'))).toMatchObject({ changed: true });
    expect(lendingCardFunding(sequence, 'lend', order, { action: 'supply', network: 'Base', from: 'USDC' }, { action: 'supply', network: 'Base', from: 'USDC' }))
      .toEqual({ step: 1, symbol: 'USDC', network: 'Base', changed: false });
  });
});

describe('the Solana lending card catalog (MOCKED chain reads)', () => {
  it('Kamino Lend: every Main Market reserve read on chain, base APR with its derived APY, liquidity in its own asset, collateral parameters', async () => {
    const read = await readSolanaLendingMarkets(createMockedKaminoChain().rpc, ['kamino-lend'], Date.now(), { provenance: 'MOCKED' });
    expect(read.unavailable).toEqual([]);
    const supply = solanaLendingCardCatalog('supply', 'kamino-lend', { markets: read.markets, failed: false, loading: false });
    expect(supply).toMatchObject({ state: 'LIVE', provenance: 'MOCKED' });
    expect(supply.entries.map(entry => entry.marketId)).toEqual(['kamino-main-sol', 'kamino-main-usdc', 'kamino-main-usdt']);
    for (const entry of supply.entries) {
      const view = read.markets.find(item => item.marketId === entry.marketId)!;
      expect(entry).toMatchObject({ live: true, rate: 'SUPPLY', aprBps: view.supplyAprBps, apyBps: solanaLendingApyBps(view.supplyAprBps), provenance: 'MOCKED',
        incentives: view.incentives, collateralEligible: true, slot: view.slot, observedAt: view.observedAt });
      expect(entry.collateral).toEqual({ maxLtvBps: view.maxLtvBps, liquidationThresholdBps: view.liquidationThresholdBps });
      expect(entry.liquidity?.kind).toBe('DEPOSIT_CAP');
    }
    const borrow = solanaLendingCardCatalog('borrow', 'kamino-lend', { markets: read.markets, failed: false, loading: false });
    const usdc = borrow.entries.find(entry => entry.marketId === 'kamino-main-usdc')!, view = read.markets.find(item => item.marketId === 'kamino-main-usdc')!;
    expect(usdc).toMatchObject({ rate: 'BORROW', aprBps: view.borrowAprBps, liquidity: { kind: 'AVAILABLE', units: view.availableLiquidity, symbol: 'USDC', decimals: 6 }, collateral: null });
  });
  it('Jupiter Lend: Earn is never collateral, a vault\'s liquidity is its debt asset, rewards stay separate', async () => {
    const read = await readSolanaLendingMarkets(createMockedJupiterLendChain({ nowSeconds: NOW_S }).rpc, ['jupiter-lend'], NOW_S * 1000, { provenance: 'MOCKED' });
    expect(read.unavailable).toEqual([]);
    const supply = solanaLendingCardCatalog('supply', 'jupiter-lend', { markets: read.markets, failed: false, loading: false });
    expect(supply.entries.map(entry => [entry.marketId, entry.symbol, entry.product])).toEqual([['jupiter-lend-earn-sol', 'SOL', 'JUPITER_EARN'], ['jupiter-lend-earn-usdc', 'USDC', 'JUPITER_EARN'],
      ['jupiter-lend-earn-usdt', 'USDT', 'JUPITER_EARN'], ['jupiter-lend-vault-1', 'SOL', 'JUPITER_VAULT'], ['jupiter-lend-vault-2', 'SOL', 'JUPITER_VAULT']]);
    const earn = supply.entries[0]!, earnView = read.markets.find(item => item.marketId === 'jupiter-lend-earn-sol')!;
    expect(earn).toMatchObject({ live: true, collateralEligible: false, collateral: null, aprBps: earnView.supplyAprBps });
    expect(earn.rewardsAprBps).toBe(earnView.incentives === 'INCLUDED_SEPARATELY' ? earnView.rewardsAprBps : null);
    const vault = solanaLendingCardCatalog('withdraw', 'jupiter-lend', { markets: read.markets, failed: false, loading: false }).entries.find(entry => entry.marketId === 'jupiter-lend-vault-1')!;
    expect(vault).toMatchObject({ pair: ['SOL', 'USDC'], liquidity: null, collateralEligible: true });
    const borrow = solanaLendingCardCatalog('borrow', 'jupiter-lend', { markets: read.markets, failed: false, loading: false }).entries;
    expect(borrow.map(entry => [entry.marketId, entry.symbol, entry.liquidity?.symbol])).toEqual([['jupiter-lend-vault-1', 'USDC', 'USDC'], ['jupiter-lend-vault-2', 'USDT', 'USDT']]);
  });
  it('an unread or unmatched market claims nothing (never zero), stays selectable, and an inactive one is closed', () => {
    const option = solanaLendingMarketOption('kamino-main-usdc', 'supply')!;
    const view = (overrides: Partial<SolanaLendingMarketView> = {}): SolanaLendingMarketView => ({ protocol: 'kamino-lend', providerLabel: 'Kamino Lend', product: 'KAMINO_RESERVE',
      marketId: option.marketId, market: option.market, label: option.label, status: 'ACTIVE', asset: { mint: option.asset.mint, symbol: 'USDC', decimals: 6, amount: '0' }, debt: null,
      operations: ['supply', 'borrow', 'repay', 'withdraw'], supplyAprBps: 520, borrowAprBps: 710, rewardsAprBps: null, incentives: 'NOT_INCLUDED', utilizationBps: 7300,
      totalSupply: '1000', totalBorrow: '730', availableLiquidity: '270', depositCapRemaining: null, borrowCapRemaining: null, maxLtvBps: 8000, liquidationThresholdBps: 8500,
      liquidationMaxLimitBps: null, borrowFactorPct: 100, liquidationPenaltyBps: 500, collateralEligible: true, price: '1', priceQuote: 'USD', slot: 1, observedAt: '2026-11-29T04:00:00.000Z',
      provenance: 'MOCKED', notes: [], ...overrides });
    expect(solanaLendingCardApyBps(520)).toBe(solanaLendingApyBps(520));
    expect([0, 1, 999, 10_000, 25_000, -1, -120, -500].every(bps => solanaLendingCardApyBps(bps) === solanaLendingApyBps(bps))).toBe(true);
    expect(solanaLendingCardApyBps(-500)).toBeLessThan(0);
    expect(solanaLendingCardApyBps(null)).toBeNull();
    // Another market's view (same symbol, other address) never lends its facts.
    expect(solanaLiveMarket([view({ market: 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ5a' })], option)).toBeNull();
    const loading = solanaLendingCardCatalog('supply', 'kamino-lend', { markets: null, failed: false, loading: true });
    expect(loading.state).toBe('LOADING');
    const failed = solanaLendingCardCatalog('supply', 'kamino-lend', { markets: null, failed: true, loading: false });
    expect(failed.state).toBe('UNAVAILABLE');
    expect(failed.entries.every(entry => !entry.live && entry.selectable && entry.aprBps === null && entry.apyBps === null && entry.utilizationBps === null)).toBe(true);
    const unread = solanaLendingCardCatalog('supply', 'kamino-lend', { markets: [view({ supplyAprBps: null, utilizationBps: null })], failed: false, loading: false })
      .entries.find(entry => entry.marketId === 'kamino-main-usdc')!;
    expect(unread).toMatchObject({ live: true, aprBps: null, apyBps: null, utilizationBps: null, incentives: 'NOT_INCLUDED' });
    const closed = solanaLendingCardCatalog('supply', 'kamino-lend', { markets: [view({ status: 'UNAVAILABLE' })], failed: false, loading: false })
      .entries.find(entry => entry.marketId === 'kamino-main-usdc')!;
    expect(closed).toMatchObject({ selectable: false, reason: 'MARKET_UNAVAILABLE' });
  });
  it('a negative APR read on chain is shown signed (never "unavailable"); a Borrow card states why borrowing is not offered (closed market notes)', () => {
    const option = solanaLendingMarketOption('jupiter-lend-vault-1', 'supply')!, kamino = solanaLendingMarketOption('kamino-main-usdc', 'borrow')!;
    const view = (base: NonNullable<ReturnType<typeof solanaLendingMarketOption>>, overrides: Partial<SolanaLendingMarketView>): SolanaLendingMarketView => ({
      protocol: base.protocol, providerLabel: base.providerLabel as SolanaLendingMarketView['providerLabel'], product: base.product, marketId: base.marketId, market: base.market, label: base.label, status: 'ACTIVE',
      asset: { mint: (base.collateral ?? base.asset).mint, symbol: (base.collateral ?? base.asset).symbol, decimals: (base.collateral ?? base.asset).decimals, amount: '0' },
      debt: base.debt ? { mint: base.debt.mint, symbol: base.debt.symbol, decimals: base.debt.decimals, amount: '0' } : null,
      operations: ['supply', 'borrow', 'repay', 'withdraw'], supplyAprBps: 100, borrowAprBps: 700, rewardsAprBps: null, incentives: 'NONE', utilizationBps: 5000,
      totalSupply: '1', totalBorrow: '0', availableLiquidity: '1', depositCapRemaining: null, borrowCapRemaining: null, maxLtvBps: 8000, liquidationThresholdBps: 8500,
      liquidationMaxLimitBps: 9000, borrowFactorPct: 100, liquidationPenaltyBps: 100, collateralEligible: true, price: '1', priceQuote: 'USD', slot: 1,
      observedAt: '2026-11-29T04:00:00.000Z', provenance: 'MOCKED', notes: [], ...overrides });
    const negative = solanaLendingCardCatalog('supply', 'jupiter-lend', { markets: [view(option, { supplyAprBps: -125 })], failed: false, loading: false })
      .entries.find(entry => entry.marketId === 'jupiter-lend-vault-1')!;
    // The derived APY keeps the APR's sign (the same derivation as the compiler's comparison, which ranks by the same signed value).
    expect(negative).toMatchObject({ live: true, aprBps: -125, apyBps: solanaLendingCardApyBps(-125), notes: [] });
    expect(negative.apyBps).toBe(-124);
    const blocked = solanaLendingCardCatalog('borrow', 'kamino-lend', { markets: [view(kamino, { operations: ['supply', 'repay', 'withdraw'],
      notes: ['INCENTIVES_NOT_INCLUDED', 'UTILIZATION_BORROW_BLOCKED', 'BORROW_FEE_UNSUPPORTED'] })], failed: false, loading: false })
      .entries.find(entry => entry.marketId === 'kamino-main-usdc')!;
    expect(blocked).toMatchObject({ selectable: false, reason: 'OPERATION_UNSUPPORTED', notes: ['BORROW_FEE_UNSUPPORTED', 'UTILIZATION_BORROW_BLOCKED'] });
    expect(SOLANA_CARD_MARKET_NOTE_TEXT.BORROW_FEE_UNSUPPORTED).toMatch(/borrow fee that FloFi does not include/);
    // A Supply card never carries the borrow notes.
    expect(solanaLendingCardCatalog('supply', 'kamino-lend', { markets: [view(solanaLendingMarketOption('kamino-main-usdc', 'supply')!, { notes: ['BORROW_FEE_UNSUPPORTED'] })],
      failed: false, loading: false }).entries.find(entry => entry.marketId === 'kamino-main-usdc')!.notes).toEqual([]);
  });
  it('the card read accepts the shared server read only for its own protocol, and a disabled flow is a failure with its code', () => {
    const kaminoView = { protocol: 'kamino-lend', marketId: 'kamino-main-usdc', market: 'x', asset: { mint: 'm', decimals: 6 }, operations: [], status: 'ACTIVE', provenance: 'MOCKED' };
    expect(solanaLendingMarketsOf({ markets: [kaminoView, { ...kaminoView, protocol: 'jupiter-lend' }], unavailable: [] }, 'kamino-lend')).toMatchObject({ failed: false, markets: [kaminoView] });
    expect(solanaLendingMarketsOf({ ok: true, value: { markets: [kaminoView], unavailable: [] } }, 'kamino-lend').markets).toHaveLength(1);
    expect(solanaLendingMarketsOf({ markets: [], unavailable: [{ protocol: 'jupiter-lend', reason: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' }] }, 'jupiter-lend'))
      .toEqual({ markets: null, failed: true, code: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' });
    expect(solanaLendingMarketsOf({ ok: false, code: 'KAMINO_LEND_SERVICE_UNAVAILABLE' }, 'kamino-lend')).toEqual({ markets: null, failed: true, code: 'KAMINO_LEND_SERVICE_UNAVAILABLE' });
    expect(solanaLendingMarketsOf('nonsense', 'kamino-lend')).toEqual({ markets: null, failed: true, code: null });
  });
});

// Final UX review UX-M3: an owner connected with a Solana mainnet wallet and no EVM account gets a new lending card on Solana (its first protocol),
// not on an Aave network; an owner with an EVM account keeps exactly the previous default.
describe('a new lending card of an owner connected with Solana only', () => {
  const BASE = 'eip155:8453';
  it('starts on Solana (Kamino Lend first) only without an EVM account and with a Solana mainnet session; every other default is unchanged', () => {
    for (const action of ['supply', 'borrow', 'repay', 'withdraw'] as const) {
      expect(newCardProfile(action, 'mainnet', { evmAccount: null, evmChain: null, solanaMainnet: true }), action).toMatchObject({ network: 'Solana', protocol: 'kamino-lend' });
      // An EVM owner: the wallet's own network when it serves the action, else the environment's first network (as before).
      expect(newCardProfile(action, 'mainnet', { evmAccount: OWNER, evmChain: BASE, solanaMainnet: true })?.chain, action).toBe(BASE);
      expect(newCardProfile(action, 'mainnet', { evmAccount: OWNER, evmChain: null, solanaMainnet: true }), action).toEqual(cryptoNetworks(action, 'mainnet')[0]);
      // No wallet at all: the environment's first network.
      expect(newCardProfile(action, 'mainnet', { evmAccount: null, evmChain: null, solanaMainnet: false }), action).toEqual(cryptoNetworks(action, 'mainnet')[0]);
    }
    expect(cryptoNetworks('supply', 'mainnet')[0]!.network).not.toBe('Solana');
    // Not a lending card: unchanged.
    expect(newCardProfile('swap', 'mainnet', { evmAccount: null, evmChain: null, solanaMainnet: true })).toEqual(cryptoNetworks('swap', 'mainnet')[0]);
    expect(solanaOnlyLendingStart('supply', 'mainnet', { evmAccount: OWNER, solanaMainnet: true })).toBeNull();
    expect(solanaOnlyLendingStart('supply', 'mainnet', { evmAccount: null, solanaMainnet: false })).toBeNull();
    expect(solanaOnlyLendingStart('swap', 'mainnet', { evmAccount: null, solanaMainnet: true })).toBeNull();
  });
  it('a Supply / Borrow / Repay card starts on that Solana market without an EVM beneficiary and authors the owner-only node; any other start still needs one', () => {
    const selection = solanaOnlyLendingStart('supply', 'mainnet', { evmAccount: null, solanaMainnet: true })!;
    expect(selection).toMatchObject({ action: 'supply', network: 'Solana', protocol: 'kamino-lend' });
    const position = { x: 90, y: 90 };
    let state = editorHistoryReducer(initialEditorHistory(), { type: 'START_ACTION_SETUP', action: 'supply', position, environment: 'mainnet', selection });
    expect(state.actionSetup).toMatchObject({ action: 'supply', cryptoSelection: selection, beneficiary: '' });
    const id = state.actionSetup!.id;
    state = editorHistoryReducer(state, { type: 'EDIT_CANVAS_AMOUNT', id, amount: '5', context });
    const command = canvasAmountCommand(state.editor, state.actionSetup, state.amountInputs, id, context, state.bridgeNetworkInputs, state.cryptoSelections, state.recipientInputs);
    state = editorHistoryReducer(state, { type: 'COMMAND', command, context, authoringId: id,
      authoringAmount: actionReviewValue(state.actionSetup, id, state.amountInputs[id], undefined, state.cryptoSelections[id], state.recipientInputs[id])! });
    const authored = state.editor.workflow.nodes.find(item => item.actionType === 'supply')!;
    expect(solanaLendingDetails(authored)).toMatchObject({ protocol: 'kamino-lend', marketId: selection.market, amount: '5', position: 'DEFAULT' });
    // Without a Solana lending start (or with an Aave one), a Supply / Borrow / Repay card still needs its EVM beneficiary.
    for (const refused of [undefined, selectCryptoNetwork('supply', 'Base')]) {
      const initial = initialEditorHistory();
      expect(editorHistoryReducer(initial, { type: 'START_ACTION_SETUP', action: 'supply', position, ...refused ? { selection: refused } : {} })).toBe(initial);
    }
    // A selection of another action is never a start.
    const initial = initialEditorHistory();
    expect(editorHistoryReducer(initial, { type: 'START_ACTION_SETUP', action: 'borrow', position, selection })).toBe(initial);
  });
});

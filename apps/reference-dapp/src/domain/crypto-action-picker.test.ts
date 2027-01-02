// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { cryptoNetworks, selectCryptoNetwork, selectCryptoToken, cryptoTokenOptions, createCryptoActionNode, cryptoInputOf, validCryptoSelection, cryptoReviewContext, canSelectCryptoAssets, followOnSelection, type CryptoAction } from './crypto-action-picker';
import { checkRecipient } from './recipient-address';
import { editorReducer, initialEditor } from './editor';
import { editorHistoryReducer, initialEditorHistory } from './editor-history';
import { canvasAmountCommand, actionReviewValue } from './canvas-action-setup';
import { createUniversalBridgeFromInput } from './universal-bridge-authoring';
import { classifyWalletEnvironment } from '../wallet/environment';
import { registerNetworkCatalog, resetNetworkCatalogs } from './asset-catalogs';
import { officialCatalog } from '../server/robinhood-mainnet.test-harness';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

// BUILD-RH-002: a Robinhood Chain pool pairs USDG with a Stock Token, which only the official catalog resolves (the committed capture).
beforeAll(() => registerNetworkCatalog(officialCatalog()));
afterAll(() => resetNetworkCatalogs());

const owner = '0x1111111111111111111111111111111111111111', context = cryptoReviewContext('Base Sepolia');
const actions: CryptoAction[] = ['swap', 'pool', 'supply', 'borrow', 'repay', 'withdraw'];
const workflowWith = (...nodes: ReturnType<typeof createCryptoActionNode>[]) => ({ ...initialEditor().workflow, nodes });

describe('new actions inherit the unique predecessor’s canonical output', () => {
  it('seeds Send from an Arbitrum swap and keeps an explicit replacement when editing the new card', () => {
    const swap = createCryptoActionNode('swap', { selection: { action: 'swap', network: 'Arbitrum One', from: 'USDC', to: 'WETH' }, amount: '1', slippage: '50' });
    const workflow = workflowWith(swap), history = { ...initialEditorHistory(), editor: { workflow, error: null } };
    const started = editorHistoryReducer(history, { type: 'START_ACTION_SETUP', action: 'transfer', position: { x: 5, y: 10 }, environment: 'mainnet' });
    expect(started.actionSetup?.cryptoSelection).toEqual({ action: 'transfer', network: 'Arbitrum One', from: 'WETH' });
    const manual = { action: 'transfer' as const, network: 'Base', from: 'USDC' };
    const edited = editorHistoryReducer(started, { type: 'EDIT_CRYPTO_SELECTION', id: started.actionSetup!.id, selection: manual, context });
    expect(edited.actionSetup?.cryptoSelection).toEqual(manual);
    expect(edited.editor.workflow).toBe(workflow);
  });

  it('matches a lending reserve by address and decimals', () => {
    const swap = createCryptoActionNode('swap', { selection: { action: 'swap', network: 'Base', from: 'USDC', to: 'WETH' }, amount: '1', slippage: '50' });
    expect(followOnSelection(workflowWith(swap), 'supply', 'mainnet')).toEqual({ selection: { action: 'supply', network: 'Base', from: 'WETH' } });
    const wrong = { ...swap, inputs: swap.inputs.map(input => input.name === 'asset-out' && input.kind === 'ASSET'
      ? { ...input, value: { ...input.value, decimals: 6 } } : input) };
    expect(followOnSelection(workflowWith(wrong), 'supply', 'mainnet')).toMatchObject({ issue: 'asset' });
  });

  it.each([['arbitrum-one', 'Arbitrum One'], ['solana', 'Solana']] as const)('uses the declared %s delivery, rather than the Base source', (destination, network) => {
    const bridge = createUniversalBridgeFromInput('bridge', { source: 'base', destination, inputAsset: 'USDC', outputAsset: 'USDC', amount: '1', recipient: '', slippage: '50', routing: 'BEST' });
    expect(followOnSelection(workflowWith(bridge), 'transfer', 'mainnet')).toEqual({ selection: { action: 'transfer', network, from: 'USDC' } });
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (intentional change): Supply exists on Solana now (Kamino Lend first), matched by the delivered
    // USDC mint and decimals — before this build the follow-on Supply had no Solana network ({ issue: 'network' }).
    if (destination === 'solana') expect(followOnSelection(workflowWith(bridge), 'supply', 'mainnet'))
      .toEqual({ selection: { action: 'supply', network: 'Solana', from: 'USDC', protocol: 'kamino-lend', market: 'kamino-main-usdc' } });
    expect(followOnSelection(workflowWith(bridge, { ...bridge, nodeId: 'separate' }), 'transfer', 'mainnet')).toEqual({ issue: 'ambiguous' });
  });
});
function input(action: CryptoAction, network: string) { return { selection: selectCryptoNetwork(action, network), amount: '0.1', secondAmount: '0.01', slippage: '50', beneficiary: owner }; }
function assetChains(node: ReturnType<typeof createCryptoActionNode>) {
  const chains: string[] = [];
  const visit = (value: unknown) => { if (!value || typeof value !== 'object') return; for (const [key, nested] of Object.entries(value)) { if (key === 'chainId' && typeof nested === 'string') chains.push(nested); else visit(nested); } };
  visit(node.inputs); visit(node.expectedOutputs); return chains;
}

describe('one network per crypto action', () => {
  it('authors Bitcoin Mainnet Send with an exact native amount and explicit address', () => {
    const recipient = '1BoatSLRHtKNngkdXEeobR76b53LETtpyT';
    expect(cryptoNetworks('transfer', 'mainnet')).toContainEqual(expect.objectContaining({ network: 'Bitcoin', tokens: ['BTC'] }));
    expect(cryptoNetworks('transfer', 'testnet').some(profile => profile.network === 'Bitcoin')).toBe(false);
    const selection = selectCryptoNetwork('transfer', 'Bitcoin');
    expect(checkRecipient('Bitcoin', recipient)).toEqual({ ok: true, recipient });
    expect(checkRecipient('Bitcoin', recipient.toLowerCase()).ok).toBe(false);
    const fields = { selection, amount: '0.00012345', slippage: '0.5' };
    expect(() => createCryptoActionNode('send', fields)).toThrow('BITCOIN_TRANSFER_RECIPIENT_REQUIRED');
    const initial = initialEditor();
    const command = canvasAmountCommand(initial, { id: 'send', action: 'transfer', cryptoSelection: selection, amount: fields.amount, cryptoRecipient: recipient }, {}, 'send', context);
    const authored = editorReducer(initial, command, context);
    expect(authored.error).toBeNull();
    expect(cryptoInputOf(authored.workflow.nodes.at(-1)!)).toMatchObject({ selection, amount: fields.amount, recipient });
  });

  it.each(actions)('%s uses the shared wallet classifier and never mixes environments', action => {
    for (const environment of ['mainnet', 'testnet'] as const) {
      const profiles = cryptoNetworks(action, environment);
      expect(profiles.every(profile => classifyWalletEnvironment(profile.chain) === environment)).toBe(true);
    }
    expect(cryptoNetworks(action, 'unknown')).toEqual([]);
  });
  // BUILD-BASE-001 (intentional change): Base mainnet USDC (real funds) joins the two test deployments.
  it.each(['supply', 'borrow', 'repay', 'withdraw'] as const)('%s exposes the pinned Aave deployments', action => {
    expect(cryptoNetworks(action, 'testnet').map(profile => [profile.network, profile.tokens])).toEqual([['Base Sepolia', ['USDC']], ['Ethereum Sepolia', ['WBTC']]]);
    // BUILD AAVE-V3-EXPANSION-001: each mainnet market lists every registered reserve, its original verified USDC first.
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (intentional change): the Aave markets are the EVM profiles; Solana adds one profile per protocol after them.
    const mainnet = cryptoNetworks(action, 'mainnet');
    expect(mainnet.filter(profile => profile.chain.startsWith('eip155:')).map(profile => [profile.network, profile.tokens.length, profile.tokens[0]])).toEqual([['Base', 15, 'USDC'], ['Arbitrum One', 20, 'USDC'], ['Ethereum', 67, 'USDC'], ...whereAvalanche(['Avalanche', 18, 'USDC'])]);
    expect(mainnet.filter(profile => !profile.chain.startsWith('eip155:')).map(profile => [profile.network, profile.provider, profile.protocol])).toEqual([['Solana', 'Kamino Lend', 'kamino-lend'], ['Solana', 'Jupiter Lend', 'jupiter-lend']]);
    expect(mainnet.filter(profile => profile.chain.startsWith('eip155:')).every(profile => profile.provider === 'Aave V3' && !('protocol' in profile))).toBe(true);
    expect(cryptoNetworks(action, 'mainnet').find(profile => profile.network === 'Base')?.tokens).toEqual(expect.arrayContaining(['WETH', 'cbBTC', 'GHO', 'USDbC']));
    const base = createCryptoActionNode('base', input(action, 'Base'));
    expect(base.chainId).toBe('eip155:8453');
    expect(cryptoInputOf(base)?.selection).toEqual(selectCryptoNetwork(action, 'Base'));
    expect(() => selectCryptoNetwork(action, 'Solana Devnet')).toThrow('ACTION_NETWORK_UNSUPPORTED');
    const node = createCryptoActionNode('asset', input(action, 'Base Sepolia'));
    expect(node.chainId).toBe('eip155:84532');
    expect(cryptoInputOf(node)?.selection).toEqual(selectCryptoNetwork(action, 'Base Sepolia'));
    expect(assetChains(node).every(chain => chain === node.chainId)).toBe(true);
    const ethereum = createCryptoActionNode('ethereum', input(action, 'Ethereum Sepolia'));
    expect(ethereum.chainId).toBe('eip155:11155111');
    expect(cryptoInputOf(ethereum)?.selection).toEqual(selectCryptoNetwork(action, 'Ethereum Sepolia'));
    expect(assetChains(ethereum).every(chain => chain === ethereum.chainId)).toBe(true);
  });
  it.each(['swap', 'pool'] as const)('%s moves both assets and refreshes token options together', action => {
    const original = selectCryptoNetwork(action, 'Base Sepolia');
    const next = selectCryptoNetwork(action, 'Solana Devnet', original);
    expect([next.from, next.to]).toEqual(['SOL', 'devUSDC']);
    expect(cryptoTokenOptions(next, 'source')).not.toContain('WETH');
    expect(cryptoTokenOptions(next, 'destination')).not.toContain('USDC');
    for (const network of cryptoNetworks(action, 'mainnet').concat(cryptoNetworks(action, 'testnet')).map(profile => profile.network)) {
      const node = createCryptoActionNode('assets', input(action, network));
      expect(assetChains(node).length).toBeGreaterThan(0);
      expect(assetChains(node).every(chain => chain === node.chainId)).toBe(true);
      expect(cryptoInputOf(node)?.selection.network).toBe(network);
    }
  });
  it('lets swap assets change independently while retaining a single action network', () => {
    const initial = selectCryptoNetwork('swap', 'Solana');
    const next = selectCryptoToken(initial, 'destination', 'USDT');
    expect(next).toEqual({ action: 'swap', network: 'Solana', from: 'SOL', to: 'USDT' });
    const reverse = selectCryptoToken(next, 'source', 'USDT');
    expect(reverse.from).toBe('USDT'); expect(reverse.to).toBe('SOL'); expect(reverse.network).toBe('Solana');
  });
  it('advertises registered Arbitrum swaps without advertising unsupported pool adapters and pairs', () => {
    expect(cryptoNetworks('swap', 'mainnet').map(profile => profile.network)).toEqual(['Base', 'Solana', 'Robinhood Chain', 'Arbitrum One', 'Ethereum', ...whereAvalanche('Avalanche')]);
    // BUILD-RH-002: Robinhood Chain pools (official catalog pairs) join Base on mainnet. BUILD-SOLANA-MAINNET-001 (intentional change): Orca Whirlpools
    // SOL/USDC 0.30% on Solana mainnet-beta joins them; it is the one verified pair there.
    expect(cryptoNetworks('pool', 'mainnet').map(profile => profile.network)).toEqual(['Base', 'Solana', 'Robinhood Chain', 'Arbitrum One', 'Ethereum']);
    expect(selectCryptoNetwork('pool', 'Solana')).toEqual({ action: 'pool', network: 'Solana', from: 'SOL', to: 'USDC' });
    expect(validCryptoSelection({ action: 'pool', network: 'Solana', from: 'SOL', to: 'devUSDC' })).toBe(false);
    expect(validCryptoSelection({ action: 'pool', network: 'Base Sepolia', from: 'WETH', to: 'USDC' })).toBe(false);
  });
  it('rejects per-asset networks instead of allowing a hidden cross-chain swap', () => {
    const unsupported = { ...selectCryptoNetwork('swap', 'Base'), destinationNetwork: 'Arbitrum' };
    expect(validCryptoSelection(unsupported)).toBe(false);
    expect(() => createCryptoActionNode('bad', { ...input('swap', 'Base'), selection: unsupported })).toThrow('ACTION_ASSETS_UNSUPPORTED');
  });
  it('preserves node identity, amounts, and lock/dependency validation when editing its network', () => {
    const before = editorReducer(initialEditor(), { type: 'ADD_CRYPTO_ACTION', input: input('swap', 'Base Sepolia'), source: 'CANVAS', baseRevision: 0 }, context);
    expect(before.error).toBeNull();
    const old = before.workflow.nodes.find(node => node.actionType === 'asset.swap.exact-input')!;
    const after = editorReducer(before, { type: 'SET_CRYPTO_ACTION', nodeId: old.nodeId, input: input('swap', 'Solana Devnet'), source: 'CANVAS', baseRevision: 1 }, context);
    expect(after.error).toBeNull();
    const node = after.workflow.nodes.find(node => node.nodeId === old.nodeId)!;
    expect(cryptoInputOf(node)?.amount).toBe('0.1'); expect(classifyWalletEnvironment(node.chainId)).toBe('testnet'); expect(node.chainId).toBe(cryptoNetworks('swap', 'testnet').find(profile => profile.network === 'Solana Devnet')!.chain);
    const locked = { ...old, lockedParameters: [old.inputs.find(input => input.kind === 'QUANTITY')!] };
    expect(canSelectCryptoAssets(locked, before.workflow)).toBe(false);
    const rejected = editorReducer({ ...before, workflow: { ...before.workflow, nodes: [locked] } }, { type: 'SET_CRYPTO_ACTION', nodeId: old.nodeId, input: input('swap', 'Solana Devnet'), source: 'CANVAS', baseRevision: 1 }, context);
    expect(rejected.error).toBe('ACTION_SELECTION_LOCKED');
  });
  // BUILD-BASE-001 (intentional change): the Base Pool card authors the canonical catalog position; the BUILD-006 fork-only position is a
  // legacy declaration the picker never edits or converts.
  it('retains provider constraints, and never converts the legacy fork-only Base position', () => {
    const baseContext = cryptoReviewContext('Base');
    const cow = editorReducer(initialEditor(), { type: 'ADD_COW_SWAP', direction: 'USDC_TO_WETH', amount: '1', slippage: '50', source: 'CANVAS', baseRevision: 0 }, baseContext);
    const swap = cow.workflow.nodes.find(node => node.actionType === 'asset.swap.exact-input')!;
    const changed = editorReducer(cow, { type: 'SET_CRYPTO_ACTION', nodeId: swap.nodeId, input: { ...input('swap', 'Base'), amount: '2' }, source: 'CANVAS', baseRevision: 1 }, baseContext);
    expect(changed.error).toBeNull();
    expect(changed.workflow.nodes.find(node => node.nodeId === swap.nodeId)?.adapterConstraints).toEqual(swap.adapterConstraints);
    const pool = editorReducer(initialEditor(), { type: 'ADD_CRYPTO_ACTION', input: input('pool', 'Base'), source: 'CANVAS', baseRevision: 0 }, baseContext);
    expect(pool.error).toBeNull();
    expect(pool.workflow.nodes.map(node => [node.actionType, node.chainId])).toContainEqual(['asset.liquidity.concentrated', 'eip155:8453']);
    const legacy = editorReducer(initialEditor(), { type: 'ADD_LIQUIDITY', input: { weth: '0.1', usdc: '100', tickLower: '-887270', tickUpper: '887270', recipient: owner,
      minimumWeth: '0', minimumUsdc: '0' }, source: 'CHAT', baseRevision: 0 }, baseContext);
    const position = legacy.workflow.nodes.find(node => node.actionType === 'asset.liquidity.uniswap-v3')!;
    const converted = editorReducer(legacy, { type: 'SET_CRYPTO_ACTION', nodeId: position.nodeId, input: { ...input('pool', 'Base'), amount: '0.2' }, source: 'CANVAS', baseRevision: 1 }, baseContext);
    expect(converted.error).toBe('ACTION_SELECTION_LOCKED'); expect(converted.workflow).toBe(legacy.workflow);
  });
  it('invalidates a reviewed selection and restores the entire selection through undo', () => {
    let state = editorHistoryReducer(initialEditorHistory(), { type: 'START_ACTION_SETUP', action: 'swap', position: { x: 0, y: 0 }, beneficiary: owner });
    const id = state.actionSetup!.id;
    state = editorHistoryReducer(state, { type: 'EDIT_CRYPTO_SELECTION', id, selection: selectCryptoNetwork('swap', 'Base Sepolia'), context });
    state = editorHistoryReducer(state, { type: 'EDIT_CANVAS_AMOUNT', id, amount: '1', context });
    const command = canvasAmountCommand(state.editor, state.actionSetup, state.amountInputs, id, context);
    const authoringAmount = actionReviewValue(state.actionSetup, id, undefined)!;
    const changed = editorHistoryReducer(state, { type: 'EDIT_CRYPTO_SELECTION', id, selection: selectCryptoNetwork('swap', 'Solana Devnet'), context });
    expect(editorHistoryReducer(changed, { type: 'COMMAND', command, context, authoringId: id, authoringAmount })).toBe(changed);
    const undone = editorHistoryReducer(changed, { type: 'UNDO' });
    expect(undone.actionSetup?.cryptoSelection).toEqual(state.actionSetup?.cryptoSelection);
  });
});

// KAN-39: a card's tokens come from its own network's profile, never from the connected wallet; a Solana Send card changes its asset like any other.
describe('KAN-39 token selection by the operation network', () => {
  it('changes a Solana Send card asset (it used to keep SOL whatever was picked), on the card and through the editor', () => {
    const solana = selectCryptoNetwork('transfer', 'Solana');
    expect(cryptoTokenOptions(solana, 'source')).toEqual(['SOL', 'USDC', 'USDT', 'BRS']);
    expect(selectCryptoToken(solana, 'source', 'USDC')).toEqual({ action: 'transfer', network: 'Solana', from: 'USDC' });
    expect(selectCryptoToken({ ...solana, from: 'USDC' }, 'source', 'USDT')).toEqual({ action: 'transfer', network: 'Solana', from: 'USDT' });
    expect(() => selectCryptoToken(solana, 'source', 'WETH')).toThrow('ACTION_TOKEN_UNSUPPORTED');
    // A Send has no destination asset: that side never changes the selection.
    expect(selectCryptoToken(solana, 'destination', 'USDC')).toBe(solana);
    const started = editorHistoryReducer(initialEditorHistory(), { type: 'START_ACTION_SETUP', action: 'transfer', position: { x: 0, y: 0 }, environment: 'mainnet' });
    const id = started.actionSetup!.id;
    const onSolana = editorHistoryReducer(started, { type: 'EDIT_CRYPTO_SELECTION', id, selection: selectCryptoNetwork('transfer', 'Solana', started.actionSetup!.cryptoSelection), context });
    const usdc = editorHistoryReducer(onSolana, { type: 'EDIT_CRYPTO_SELECTION', id, selection: selectCryptoToken(onSolana.actionSetup!.cryptoSelection!, 'source', 'USDC'), context });
    expect(usdc.actionSetup?.cryptoSelection).toEqual({ action: 'transfer', network: 'Solana', from: 'USDC' });
  });
  it('keeps catalog-network Send cards (Base, Arbitrum One, Ethereum, Robinhood Chain) and their searched assets unchanged', () => {
    for (const network of ['Base', 'Arbitrum One', 'Ethereum', 'Robinhood Chain']) {
      const selection = selectCryptoNetwork('transfer', network), other = cryptoTokenOptions(selection, 'source').find(token => token !== selection.from)!;
      expect(selectCryptoToken(selection, 'source', other)).toEqual({ action: 'transfer', network, from: other });
    }
  });
  it('offers each mainnet swap network its own tokens on both sides, whatever network a wallet is on', () => {
    const networks = cryptoNetworks('swap', 'mainnet').map(profile => profile.network);
    expect(networks).toEqual(expect.arrayContaining(['Solana', 'Arbitrum One', 'Base', 'Ethereum', 'Robinhood Chain']));
    const solana = selectCryptoNetwork('swap', 'Solana');
    expect(selectCryptoToken(solana, 'destination', 'USDT')).toEqual({ action: 'swap', network: 'Solana', from: 'SOL', to: 'USDT' });
    expect(selectCryptoToken(solana, 'source', 'USDT')).toEqual({ action: 'swap', network: 'Solana', from: 'USDT', to: 'USDC' });
    const arbitrum = selectCryptoNetwork('swap', 'Arbitrum One');
    expect(selectCryptoToken(arbitrum, 'source', 'WETH')).toEqual({ action: 'swap', network: 'Arbitrum One', from: 'WETH', to: 'USDC' });
  });
  it('drops tokens the new network does not offer when a card changes network', () => {
    const solanaSend = { action: 'transfer' as const, network: 'Solana', from: 'USDT' };
    expect(selectCryptoNetwork('transfer', 'Base', solanaSend).from).not.toBe('USDT');
    expect(validCryptoSelection(selectCryptoNetwork('transfer', 'Base', solanaSend))).toBe(true);
    const baseSwap = selectCryptoNetwork('swap', 'Base');
    const moved = selectCryptoNetwork('swap', 'Solana', { ...baseSwap, from: 'WETH' });
    expect(cryptoTokenOptions(moved, 'source')).toContain(moved.from);
    expect(moved.to && cryptoTokenOptions(moved, 'destination')).toContain(moved.to);
    expect(validCryptoSelection(moved)).toBe(true);
  });
});

// BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P01): a Solana mainnet swap card is no longer limited to SOL, USDC and USDT. A token picked from the
// verified Solana catalog search is its exact `mint@decimals`; authoring keeps that mint and decimals, and Devnet (no unlisted mints) refuses it.
describe('P01 Solana swap card: exact mints from the verified catalog search', () => {
  const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263@5';
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  it('selects an unlisted SPL mint on either side, keeps it exactly and authors the Jupiter node with that mint and decimals', () => {
    const start = selectCryptoNetwork('swap', 'Solana');
    const to = selectCryptoToken(start, 'destination', BONK);
    expect(to.to).toBe(BONK);
    expect(validCryptoSelection(to)).toBe(true);
    const node = createCryptoActionNode('node-bonk', { selection: to, amount: '0.5', slippage: '50' });
    expect(JSON.stringify(node)).toContain('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263');
    expect(cryptoInputOf(node)?.selection).toMatchObject({ action: 'swap', network: 'Solana', to: BONK });
    const from = selectCryptoToken(start, 'source', BONK);
    expect(from.from).toBe(BONK);
    expect(validCryptoSelection(from)).toBe(true);
  });
  it('a listed token named by its mint stays its listed symbol; wrong decimals, a malformed mint or Devnet are refused', () => {
    const start = selectCryptoNetwork('swap', 'Solana');
    expect(selectCryptoToken(start, 'destination', `${USDC_MINT}@6`).to).toBe('USDC');
    expect(() => selectCryptoToken(start, 'destination', `${USDC_MINT}@9`)).toThrow('ACTION_TOKEN_UNSUPPORTED');
    expect(() => selectCryptoToken(start, 'destination', 'not-a-mint@6')).toThrow('ACTION_TOKEN_UNSUPPORTED');
    expect(() => selectCryptoToken(start, 'destination', 'BONK')).toThrow('ACTION_TOKEN_UNSUPPORTED');
    expect(() => selectCryptoToken(selectCryptoNetwork('swap', 'Solana Devnet'), 'destination', BONK)).toThrow('ACTION_TOKEN_UNSUPPORTED');
    // The shortcuts stay the quick-access tokens; the chosen mint is not added to them as a raw reference.
    expect(cryptoTokenOptions(selectCryptoToken(start, 'destination', BONK), 'destination')).toEqual(cryptoTokenOptions(start, 'destination'));
  });
  it('other operations on Solana keep their own supported assets (a transfer never takes an unverified mint from this search)', () => {
    expect(() => selectCryptoToken(selectCryptoNetwork('transfer', 'Solana'), 'source', BONK)).toThrow('ACTION_TOKEN_UNSUPPORTED');
  });
});
describe('the two protocols that have SOL/USDC on Solana', () => {
  const orca = selectCryptoNetwork('pool', 'Solana'), meteora = { ...orca, pool: 'Meteora DLMM' as const }, input = { amount: '0.01', secondAmount: '1', rangeUnit: 'PRICE' as const, lower: '118', upper: '128', slippage: '100' };
  it('Solana is offered once, as Orca; Meteora is a choice of its card, kept through every read of the step', () => {
    expect(cryptoNetworks('pool', 'mainnet').filter(item => item.network === 'Solana').map(item => item.provider)).toEqual(['Orca Whirlpools']); expect(orca).not.toHaveProperty('pool');
    const protocols = (value: unknown) => (value as { adapterConstraints: { protocols: string[] } }).adapterConstraints.protocols, node = createCryptoActionNode('node-001', { selection: meteora, ...input }); expect(protocols(node)).toEqual(['meteora-dlmm']);
    const read = cryptoInputOf(node)!; expect(read.selection).toEqual(meteora); expect(protocols(createCryptoActionNode('node-001', { ...read, amount: '0.02' }))).toEqual(['meteora-dlmm']);
    expect(selectCryptoToken(meteora, 'source', 'SOL')).toEqual(meteora); expect(selectCryptoNetwork('pool', 'Solana', meteora)).toEqual(meteora); expect(selectCryptoNetwork('pool', 'Base', meteora)).not.toHaveProperty('pool');
    expect(cryptoInputOf(createCryptoActionNode('node-001', { selection: orca, ...input }))!.selection).toEqual(orca);
  });
  it('is no choice anywhere else, and a range wider than one position is refused, never narrowed', () => {
    for (const other of [{ ...meteora, network: 'Solana Devnet' }, { ...meteora, network: 'Base' }, { ...meteora, action: 'swap' as const }, { ...meteora, pool: 'Raydium' as never }]) expect(validCryptoSelection(other)).toBe(false);
    expect(validCryptoSelection(meteora)).toBe(true); expect(() => createCryptoActionNode('node-001', { selection: meteora, ...input, lower: '50', upper: '300' })).toThrow('METEORA_PRICE_RANGE_TOO_WIDE');
  });
});

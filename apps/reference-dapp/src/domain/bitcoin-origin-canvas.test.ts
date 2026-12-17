// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): Bitcoin as a source of the existing Universal Bridge card. The card authors the canonical universal
 * bridge node (native BTC, Relay only, the verified matrix), the runtime selection gives it its own kind (never the account-wallet universal engine)
 * and the Canvas runs it with the Bridge from Bitcoin panel's locked request. Account-wallet universal bridges are unchanged.
 */
import { describe, expect, it } from 'vitest';
import { isBitcoinOriginBridgeNode, UNIVERSAL_NETWORKS, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createUniversalBridgeFromInput, defaultUniversalInputAsset, parseUniversalChat, universalBridgeDetails, universalBridgeFields, universalCanvasInput,
  universalCanvasPair } from './universal-bridge-authoring';
import { invertCanvasBridgeNetworks } from './canvas-action-setup';
import { bridgeNetworksFor } from './workflow-propagation';
import { bitcoinOriginBridgeDetails, bitcoinOriginLockedRequest } from './bitcoin-bridge-authoring';
import { bridgeEstimateRequest } from './bridge-estimate';
import { selectOwnerRuntime, type HeldRun, type OwnerRuntimeSignals } from './runtime-selection';
import { initialWorkflow, type Workflow } from './initial-workflow';

const EVM = '0x1111111111111111111111111111111111111111', BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const bitcoinToBase = (outputAsset = 'USDC', recipient = '') => createUniversalBridgeFromInput('node-btc', { ...universalCanvasInput({ source: 'bitcoin', destination: 'base' }, '0.01',
  { outputAsset }), recipient });
const workflowOf = (node: SemanticWorkflow['nodes'][number]): Workflow => ({ ...initialWorkflow(), revision: 1, nodes: [node] }) as unknown as Workflow;
const none: HeldRun = { recovered: false, workflow: null };
const signals = (universal: HeldRun = none): OwnerRuntimeSignals => ({ recoveryShell: true, solanaTransfer: none, transfer: none, lending: none, uniswapLiquidity: none, router: none,
  universal, solanaComposition: none, solanaLiquidity: none, jupiter: none, supply: { ...none, operation: null },
  publicSwap: { recoveryOnly: false, workflow: null, continuedApproval: false }, baseReferenceServed: false });

describe('Bitcoin as a source of the Universal Bridge card', () => {
  it('pairs Bitcoin only with a verified destination network and asset (Relay\'s matrix), and keeps account-wallet pairs unchanged', () => {
    expect(universalCanvasPair({ source: 'Bitcoin', destination: 'Base' })).toEqual({ source: 'bitcoin', destination: 'base' });
    expect(universalCanvasPair({ source: 'Bitcoin', destination: 'Solana', inputAsset: 'BTC', outputAsset: 'USDT' })).toEqual({ source: 'bitcoin', destination: 'solana' });
    expect(universalCanvasPair({ source: 'Bitcoin', destination: 'Robinhood Chain', outputAsset: 'USDG' })).toEqual({ source: 'bitcoin', destination: 'robinhood' });
    for (const networks of [{ source: 'Bitcoin', destination: 'Base', outputAsset: 'USDG' }, { source: 'Bitcoin', destination: 'Base', outputAsset: 'WETH' },
      { source: 'Bitcoin', destination: 'Base', inputAsset: 'USDC' }, { source: 'Bitcoin', destination: 'Bitcoin' }, { source: 'Bitcoin', destination: 'Base', outputAsset: '' }])
      expect(universalCanvasPair(networks), JSON.stringify(networks)).toBeNull();
    expect(universalCanvasPair({ source: 'Solana', destination: 'Base' })).toEqual({ source: 'solana', destination: 'base' });
    expect(universalCanvasPair({ source: 'Base', destination: 'Bitcoin' })).toEqual({ source: 'base', destination: 'bitcoin' });
    expect(defaultUniversalInputAsset('bitcoin')).toBe('BTC');
    // The exact chat grammar reads a Bitcoin source too (StrategySpec/MCP parity): Relay only, the destination's native coin when no asset is named.
    expect(parseUniversalChat('bridge 0.01 BTC from Bitcoin to Base')).toMatchObject({ source: 'bitcoin', destination: 'base', inputAsset: 'BTC', outputAsset: 'ETH',
      amount: '0.01', routing: 'RELAY' });
  });

  it('authors the canonical node: native BTC in sats, Relay only, the destination\'s native coin by default, the connected destination wallet', () => {
    expect(universalCanvasInput({ source: 'bitcoin', destination: 'base' }, '0.01')).toEqual({ source: 'bitcoin', destination: 'base', inputAsset: 'BTC', outputAsset: 'ETH',
      amount: '0.01', recipient: '', slippage: '100', routing: 'RELAY' });
    const node = bitcoinToBase();
    expect(isBitcoinOriginBridgeNode(node)).toBe(true);
    expect(node.adapterConstraints.protocols).toEqual(['relay']);
    expect(universalBridgeDetails(node)).toMatchObject({ source: 'bitcoin', destination: 'base', inputSymbol: 'BTC', outputSymbol: 'USDC', amount: '0.01', amountUnits: '1000000', routing: 'RELAY' });
    // BEST is Relay for a Bitcoin source; any other provider, or an asset outside the matrix, is refused.
    const input = universalCanvasInput({ source: 'bitcoin', destination: 'base' }, '0.01', { outputAsset: 'USDC' });
    expect(universalBridgeFields({ ...input, routing: 'BEST' })).toMatchObject({ providers: ['relay'], selection: 'PREFERENCE_ORDER', recipient: 'CONNECTED_DESTINATION_WALLET' });
    expect(() => universalBridgeFields({ ...input, routing: 'LIFI' })).toThrow('UNIVERSAL_BITCOIN_SOURCE_PROVIDER_UNSUPPORTED');
    expect(() => universalBridgeFields({ ...input, outputAsset: 'WETH' })).toThrow('BITCOIN_BRIDGE_ROUTE_UNSUPPORTED');
    expect(() => universalBridgeFields({ ...input, amount: '0.000000001' })).toThrow('UNIVERSAL_AMOUNT_INVALID');
    // Account-wallet universal bridges keep BEST across the four providers.
    expect(universalBridgeFields(universalCanvasInput({ source: 'solana', destination: 'base' }, '5'))).toMatchObject({ providers: ['relay', 'lifi', 'mayan', 'across'] });
  });

  it('inverts with a Buy Bitcoin card and never starts a follow-on card from Bitcoin', () => {
    expect(invertCanvasBridgeNetworks({ source: 'Bitcoin', destination: 'Base', inputAsset: 'BTC', outputAsset: 'USDC' }))
      .toEqual({ source: 'Base', destination: 'Bitcoin', inputAsset: 'USDC', outputAsset: 'BTC' });
    expect(invertCanvasBridgeNetworks({ source: 'Base', destination: 'Bitcoin', inputAsset: 'USDC', outputAsset: 'BTC' }))
      .toEqual({ source: 'Bitcoin', destination: 'Base', inputAsset: 'BTC', outputAsset: 'USDC' });
    // An inversion into an unverified Bitcoin-origin asset is not offered.
    expect(invertCanvasBridgeNetworks({ source: 'Base', destination: 'Bitcoin', inputAsset: 'WETH', outputAsset: 'BTC' })).toBeNull();
    expect(bridgeNetworksFor({ chainId: UNIVERSAL_NETWORKS.bitcoin.chain, address: null, decimals: 8 })).toEqual({ issue: 'network' });
  });

  it('gives a lone Bitcoin-origin node its own runtime kind, never the account-wallet universal engine (even with a recovered universal run)', () => {
    const workflow = workflowOf(bitcoinToBase());
    expect(selectOwnerRuntime(workflow, signals())).toMatchObject({ kind: 'bitcoin-bridge', bitcoinBridgePath: true, universalPath: false, routerPath: false });
    expect(selectOwnerRuntime(workflow, signals({ recovered: true, workflow }))).toMatchObject({ kind: 'bitcoin-bridge', universalPath: false });
    const account = workflowOf(createUniversalBridgeFromInput('node-sol', universalCanvasInput({ source: 'solana', destination: 'base' }, '5')));
    expect(selectOwnerRuntime(account, signals())).toMatchObject({ kind: 'universal', bitcoinBridgePath: false, universalPath: true });
  });

  it('runs the reviewed node as the Bridge from Bitcoin panel\'s locked request (the connected destination wallet bound, never assumed)', () => {
    const details = bitcoinOriginBridgeDetails(bitcoinToBase())!;
    expect(details).toMatchObject({ destination: 'base', destinationLabel: 'Base', ecosystem: 'EVM', amountSats: '1000000', recipient: 'CONNECTED_DESTINATION_WALLET',
      output: { symbol: 'USDC', address: BASE_USDC } });
    expect(bitcoinOriginLockedRequest(details, null)).toBeNull();
    expect(bitcoinOriginLockedRequest(details, EVM)).toEqual({ destinationChain: 'eip155:8453', outputAsset: { kind: 'TOKEN', address: BASE_USDC },
      amount: { kind: 'SATS', sats: '1000000' }, recipient: EVM, slippageBps: 100 });
    const typed = '0x2222222222222222222222222222222222222222';
    expect(bitcoinOriginLockedRequest(bitcoinOriginBridgeDetails(bitcoinToBase('USDC', typed))!, EVM)).toMatchObject({ recipient: typed });
    // Any other node is not a Bitcoin-origin bridge.
    expect(bitcoinOriginBridgeDetails(createUniversalBridgeFromInput('node-sol', universalCanvasInput({ source: 'solana', destination: 'base' }, '5')))).toBeNull();
  });

  it('quotes a Bitcoin source on the Canvas without ever sending an account wallet as the Bitcoin owner', () => {
    expect(bridgeEstimateRequest(bitcoinToBase(), EVM, EVM)).toEqual({ source: 'bitcoin', destination: 'base', inputToken: { kind: 'NATIVE' },
      outputToken: { kind: 'TOKEN', address: BASE_USDC, decimals: 6, symbol: 'USDC' }, amount: '1000000', slippageBps: 100, providers: ['relay'], recipient: EVM });
  });
});

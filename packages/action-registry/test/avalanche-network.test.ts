// SPDX-License-Identifier: Apache-2.0
/** BUILD-FLOFI-AVALANCHE-001: who Avalanche C-Chain is, what has a certified row there and what does not. The addresses are written out, so a change to one fails against a literal. */
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.NEXT_PUBLIC_FLOFI_AVALANCHE = 'on'; });
import { createCatalogSwapNode, createNativeTransferNode, createUniversalBridgeNode, evmNativeAsset, UNIVERSAL_DIRECTED_PAIRS, UNIVERSAL_NETWORKS, UNIVERSAL_SOURCE_NETWORK_KEYS, universalDestinationAccepts,
  type UniversalBridgeFields } from '@defi-workflow-engine/workflow-contracts';
import { AAVE_V3_AVALANCHE, AVALANCHE_BASE_ASSETS, AVALANCHE_C_CHAIN, AVALANCHE_C_CHAIN_TRANSFER, avalancheAddChainParameters, catalogAsset, EVM_NETWORKS, networkCapabilities, networkExecutes, parseAvalancheTokenList,
  uniswapCatalogDeployment, UNISWAP_V3_AVALANCHE, uniswapV3PoolAddress, universalEvmDeployment } from '../src/index.js';

const CHAIN = 'eip155:43114', WAVAX = '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7', USDC = '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e';
const OWNER = `0x${'11'.repeat(20)}`;

describe('Avalanche C-Chain', () => {
  it('is one chain, 43114, whose coin is AVAX and never ether', () => {
    expect(AVALANCHE_C_CHAIN).toMatchObject({ chain: CHAIN, chainId: 43114, chainHex: `0x${(43114).toString(16)}`, environment: 'MAINNET' });
    expect(evmNativeAsset(CHAIN)).toEqual({ chainId: CHAIN, nativeId: 'AVAX', decimals: 18 });
    const profile = EVM_NETWORKS.of(43114)!; expect(profile.native.slip44).toBe(9005); expect(profile.fees.model).toBe('L1');
    expect(EVM_NETWORKS.profiles.filter(({ native }) => native.symbol === 'AVAX').map(({ key }) => key)).toEqual(['avalanche']);
    for (const other of ['eip155:43113', 'eip155:43115']) expect(EVM_NETWORKS.of(other)).toBeNull();
    expect(avalancheAddChainParameters()).toMatchObject({ chainId: '0xa86a', nativeCurrency: { symbol: 'AVAX', decimals: 18 }, rpcUrls: ['https://api.avax.network/ext/bc/C/rpc'] });
  });
  it('pins AVAX, WAVAX and Circle’s USDC, and no ETH', () => {
    expect(AVALANCHE_BASE_ASSETS.assets.map(({ symbol, address, decimals }) => [symbol, address, decimals])).toEqual([['AVAX', null, 18], ['USDC', USDC, 6], ['WAVAX', WAVAX, 18]]);
    expect(AVALANCHE_BASE_ASSETS.assets.some(({ symbol }) => symbol === 'ETH' || symbol === 'WETH')).toBe(false);
  });
  it('keeps every gas margin under the half-limit charge', () => {
    // The chain charges at least half of the limit, so a limit above 200% of the estimate would cost more than the call.
    expect(AVALANCHE_C_CHAIN_TRANSFER.gasLimitMarginPercent).toBeLessThan(200);
  });
  it('reads only its own tokens from the curated list, and refuses a pinned symbol at another address', () => {
    const token = (chainId: number, symbol: string, address: string, decimals = 18) => ({ chainId, symbol, name: symbol, address, decimals });
    const list = (...tokens: object[]) => JSON.stringify({ name: 'Uniswap Labs Default', timestamp: '2026-12-01T00:00:00.000Z', version: { major: 1, minor: 0, patch: 0 }, tokens });
    const joe = '0x6e84a6216eA6dACC71eE8E6b0a5B7322EEbC0fDd', now = '2027-01-01T00:00:00.000Z';
    const catalog = parseAvalancheTokenList(list(token(43114, 'JOE', joe), token(1, 'UNI', '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984')), now);
    expect(catalogAsset(catalog, { symbol: 'JOE' })).toMatchObject({ chain: CHAIN, address: joe.toLowerCase() }); expect(catalogAsset(catalog, { symbol: 'UNI' })).toBeNull();
    expect(() => parseAvalancheTokenList(list(token(43114, 'USDC', joe, 6)), now)).toThrow('AVALANCHE_TOKEN_LIST_PINNED_ASSET_MISMATCH');
  });
});

describe('what can run there', () => {
  it('has a row for sends, swaps, the WAVAX conversion and Aave, each without claimed evidence, and for nothing else', () => {
    const rows = networkCapabilities(CHAIN);
    expect(rows.map(row => `${row.actionType}:${row.adapterId}`).sort()).toEqual(['asset.swap.exact-input:uniswap.v3', 'asset.swap.exact-input:weth9.wrap', 'asset.transfer:evm.native-transfer', 'asset.transfer:evm.token-transfer',
      'borrow:aave-v3', 'repay:aave-v3', 'supply:aave-v3', 'withdraw:aave-v3']);
    for (const row of rows) { expect(row.evidenceMaturity).toBeNull(); expect(row.authorizationModes).toEqual(['A']); }
    // Simulated with eth_simulateV1, which its nodes do not have.
    for (const action of ['asset.bridge', 'asset.liquidity.concentrated', 'asset.transfer.batch']) expect(networkExecutes(CHAIN, action)).toBe(false);
    expect(uniswapCatalogDeployment(CHAIN)).toBeNull();
  });
  it('derives the pools the chain itself answered, from its own factory', () => {
    const pool = (fee: number) => uniswapV3PoolAddress(UNISWAP_V3_AVALANCHE.factory, UNISWAP_V3_AVALANCHE.poolInitCodeHash, WAVAX, USDC, fee);
    expect([100, 500, 3000, 10000].map(pool)).toEqual(['0x1951bd56e82cc1edfec8546c3202ecbcc5b74a29', '0xfae3f424a0a47706811521e3ee268f00cfb5c45e', '0x0e663593657b064e1bae76d28625df5d0ebd4421', '0xd18384f4398bf5415902ad5d87eaa96549fd4f1e']);
    expect(UNISWAP_V3_AVALANCHE).toMatchObject({ weth: WAVAX, usdc: USDC, chainId: 43114 });
  });
  it('writes AVAX in a send and a swap, and refuses ether’s wrapped address as its own', () => {
    expect(JSON.stringify(createNativeTransferNode('send', { chain: CHAIN, amount: '1000', recipient: OWNER }))).toContain('{"chainId":"eip155:43114","nativeId":"AVAX","decimals":18}');
    const avax = { chain: CHAIN, address: null, decimals: 18, officialId: null }, usdc = { chain: CHAIN, address: USDC, decimals: 6, officialId: null };
    expect(JSON.stringify(createCatalogSwapNode('swap', { chain: CHAIN, amount: '1000', slippageBps: 50, input: avax, output: usdc }))).not.toContain('ETH');
  });
  it('lends on Aave’s own Avalanche market', () => {
    expect(AAVE_V3_AVALANCHE).toMatchObject({ chain: CHAIN, asset: USDC, reserveId: 2, poolRevision: 12, ownerBeneficiary: true, validateSupplyCap: true, l1DataFee: false });
  });
});

describe('a bridge', () => {
  const fields = (change: Partial<UniversalBridgeFields> = {}): UniversalBridgeFields => ({ sourceChain: 'eip155:42161', destinationChain: CHAIN, inputAsset: { kind: 'TOKEN', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6 },
    outputAsset: { kind: 'TOKEN', address: USDC, decimals: 6 }, amount: '20000000', recipient: 'CONNECTED_OWNER', slippageBps: 50, providers: ['relay'], selection: 'PREFERENCE_ORDER', ...change });
  it('can arrive with USDC, and with nothing else', () => {
    expect(createUniversalBridgeNode('bridge', fields()).expectedOutputs[0]!.asset).toEqual({ chainId: CHAIN, address: USDC, decimals: 6 });
    for (const outputAsset of [{ kind: 'NATIVE', decimals: 18 }, { kind: 'TOKEN', address: WAVAX, decimals: 18 }, { kind: 'TOKEN', address: '0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7', decimals: 6 }] as const)
      expect(() => createUniversalBridgeNode('bridge', fields({ outputAsset }))).toThrow('UNIVERSAL_OUTPUT_ASSET_UNSUPPORTED');
    expect(universalDestinationAccepts('avalanche', null)).toBe(false); expect(universalDestinationAccepts('base', null)).toBe(true);
  });
  it('cannot start there, and the pairs of the other networks are the same twenty', () => {
    expect(() => createUniversalBridgeNode('bridge', fields({ sourceChain: CHAIN, destinationChain: 'eip155:42161', inputAsset: { kind: 'TOKEN', address: USDC, decimals: 6 },
      outputAsset: { kind: 'TOKEN', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6 } }))).toThrow('UNIVERSAL_SOURCE_NETWORK_UNSUPPORTED');
    expect(UNIVERSAL_NETWORKS.avalanche.source).toBe(false); expect(UNIVERSAL_SOURCE_NETWORK_KEYS).toEqual(['solana', 'base', 'arbitrum-one', 'ethereum', 'robinhood']); expect(UNIVERSAL_DIRECTED_PAIRS).toHaveLength(20);
    expect(universalEvmDeployment(CHAIN)).toMatchObject({ chainId: 43114, l1DataFee: false, nitro: false, relaySettlement: { executors: ['0xf70da97812cb96acdf810712aa562db8dfa3dbef'] } });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AVALANCHE-001: the app with Avalanche C-Chain registered. Its coin is AVAX wherever a coin is said, its gates are its own, and every list that grants something names it or leaves it
 * out on purpose. `avalanche-off.test.ts` is the same app without it, which is how it is built by default.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.NEXT_PUBLIC_FLOFI_AVALANCHE = 'on'; });
import { AVALANCHE_C_CHAIN, EVM_NETWORK_KEYS, EVM_NETWORKS, TOKEN_LIST_NETWORKS } from '@defi-workflow-engine/action-registry';
import { bindStrategy } from './automations/binding';
import { parseFeeds } from './automations/config';
import { readPlan } from './automations/plan';
import { CANVAS_BRIDGE_NETWORK_OPTIONS, validSetupDraft } from './domain/canvas-action-setup';
import { universalCanvasPair } from './domain/universal-bridge-authoring';
import { supportedNetworks } from './engine/capability-catalog';
import { AVALANCHE_EXAMPLES } from './engine/strategy-examples';
import { deploymentGate } from './mcp/execution';
import type { McpRuntime } from './mcp/runtime';
import { readNetworkFeeFacts } from './server/network-fee-facts';
import { destinationInventoryOn, resolveDestinationWallet } from './domain/destination-wallet';
import { FLOFI_WALLET_BRIDGE_ISSUE, floFiWalletBridgeIssue } from './domain/flofi-wallet-bridge';
import { CATALOG_SWAP_CHAINS, UNIVERSAL_NETWORKS } from '@defi-workflow-engine/workflow-contracts';
import { flowMode, FLOWS, type FlowName } from '../backend/flows';
import { PRIVY_EVM_CHAINS } from './accounts/privy-client';
import { nativeAsset } from './automations/expression';
import { SUPPLY_NETWORKS } from './automations/supply';
import { MARKET_NETWORKS } from './automations/trigger';
import { AUTOMATION_WALLET_CHAINS } from './delegation/automation-wallet';
import { MAINNET_DELEGATION_CHAINS } from './delegation/profiles';
import { BATCH_PAYMENT_NETWORKS } from './domain/batch-payment-authoring';
import { AUTOMATION_AAVE_MARKETS } from './domain/automation-markets';
import { etherWordings, inCoinOf, wrappedSymbolOf } from './domain/coin-words';
import { cryptoNetworks, type CryptoAction } from './domain/crypto-action-picker';
import { FUNDS_NETWORKS } from './domain/market-execution';
import { nativeReserveOf } from './domain/native-reserve';
import { nativeCoinOf, networkIdentity, networkOfCopilot, NETWORKS } from './domain/network-registry';
import { ONCHAIN_NETWORKS } from './domain/onchain-market';
import { displayPriceAsset } from './domain/price-assets';
import { feeAmountText } from './domain/token-fee';
import { YIELD_NETWORKS } from './domain/yield-chat';
import { NETWORK_IDS } from './engine/strategy-spec';
import { CIRCLE_GAS_CHAINS } from './gas-abstraction/config';
import { TOKEN_GAS_BY_CHAIN } from './gas-abstraction/mechanism';
import { SPONSORABLE_EVM_CHAINS } from './gas-sponsorship/config';
import { translate } from './i18n/translate';
import { INTEGRATED_FEE_NETWORKS } from './platform-fee/integrated-leg';
import { CATALOG_NETWORK_IDS, CATALOG_NETWORKS, catalogNetworkOfRun } from './server/catalog-networks';
import { evmRpcOverride } from './server/evm-rpc-configuration';
import { managedEvmNetwork } from './server/managed-wallet-evm';
import { universalDestinationOpen } from './server/universal-router/runtime';
import { USER_FUNDED_MAINNET_CHAINS } from './user-funded/config';
import { AUTHORIZATION_CHAINS } from './wallet-app/protocol';
import { EVM_WALLET_NETWORKS } from './wallet/evm-networks';
import { FLOFI_WALLET_EVM_CHAIN_IDS } from './wallet/flofi-signing';

const CHAIN = AVALANCHE_C_CHAIN.chain, WAVAX = '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7', FLOW_NAMES = ['avalanche-swap', 'avalanche-mainnet-transfer', 'avalanche-aave'] as const;
afterEach(() => { vi.unstubAllGlobals(); });

describe('its coin', () => {
  it('is AVAX in names, amounts, fees and reserves, and is never priced as ether', () => {
    for (const value of [CHAIN, 'avalanche', 'Avalanche', 'Avalanche C-Chain']) expect(networkIdentity(value)?.chain, value).toBe(CHAIN);
    expect(nativeCoinOf(CHAIN)).toEqual({ symbol: 'AVAX', decimals: 18, feed: 'AVAX' }); expect(nativeAsset('avalanche')).toEqual({ symbol: 'AVAX', decimals: 18 });
    expect(feeAmountText('1500000000000000', 'wei', null, 'up', CHAIN)).toBe('0.0015 AVAX'); expect(nativeReserveOf('avalanche')).toBe(50_000_000_000_000_000n);
    expect(displayPriceAsset({ chainId: CHAIN, nativeId: 'AVAX', decimals: 18 })).toBe('AVAX'); expect(displayPriceAsset({ chainId: CHAIN, address: WAVAX, decimals: 18 })).toBe('AVAX');
    expect(displayPriceAsset({ chainId: CHAIN, nativeId: 'ETH', decimals: 18 })).toBeNull(); expect(displayPriceAsset({ chainId: 'eip155:1', nativeId: 'AVAX', decimals: 18 })).toBeNull();
    // Avalanche's bridged ether is a token of its own, which no feed of FloFi names.
    expect(displayPriceAsset({ chainId: CHAIN, address: '0x49d5c2bdffac6ce2bfdb6640f4f80f226bc10bab', decimals: 18 })).toBeNull();
  });
  it('takes the place of ETH in a sentence said of this network only', () => {
    expect(inCoinOf(CHAIN, 'Keep some ETH for the network fee. WETH is a token.')).toBe('Keep some AVAX for the network fee. WAVAX is a token.'); expect(wrappedSymbolOf(CHAIN)).toBe('WAVAX');
    for (const chain of ['eip155:1', 'eip155:8453', 'eip155:42161', 'eip155:4663', 'eip155:56', null, undefined]) expect(inCoinOf(chain, 'ETH and WETH')).toBe('ETH and WETH');
    for (const { chain, native, assets } of EVM_NETWORKS.profiles) { expect(inCoinOf(chain, 'ETH')).toBe(native.symbol); expect(wrappedSymbolOf(chain)).toBe(assets.assets.find(asset => asset.assetClass === 'WRAPPED_NATIVE')?.symbol ?? 'WETH'); }
    expect(inCoinOf(CHAIN, 'WETHe, ETHx')).toBe('WETHe, ETHx'); expect(etherWordings('Swap USDC')).toEqual([]);
  });
  it('is said in Portuguese too, from the sentence written for ether', () => {
    expect(translate('PT', 'ETH, including fee margin.')).toBe('ETH, incluindo margem de comissão.'); expect(translate('PT', 'AVAX, including fee margin.')).toBe('AVAX, incluindo margem de comissão.'); expect(translate('EN', 'AVAX, including fee margin.')).toBe('AVAX, including fee margin.');
    expect(etherWordings('1 AVAX')[0]!.back('1 ETH')).toBe('1 AVAX');
  });
});

describe('its gates', () => {
  const live = { GRYLOO_AVALANCHE_MAINNET: 'live' }, owner = { ...live, GRYLOO_AVALANCHE_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' };
  const others = Object.fromEntries(['BASE', 'ARBITRUM', 'ETHEREUM', 'ROBINHOOD'].flatMap(name => [[`GRYLOO_${name}_MAINNET`, 'live'], [`GRYLOO_${name}_OWNER_EXECUTION`, 'MAINNET_OWNER_APPROVED'], [`GRYLOO_${name}_RPC_URL`, `https://${name.toLowerCase()}.example`]]));
  it('are off by default, opened by no other network’s setting, and execution has its own', () => {
    const { mode, ownerExecutionEnabled } = CATALOG_NETWORKS.avalanche;
    for (const flow of FLOW_NAMES) { expect(flowMode(flow, {})).toBe('off'); expect(flowMode(flow, others)).toBe('off'); expect(flowMode(flow, live)).toBe('live'); }
    expect(mode(others)).toBe('off'); expect(ownerExecutionEnabled('live', live)).toBe(false); expect(ownerExecutionEnabled('live', { ...live, ...others })).toBe(false); expect(ownerExecutionEnabled('live', owner)).toBe(true);
    for (const flow of ['ethereum-swap', 'base-aave', 'arbitrum-mainnet-transfer'] as const) expect(flowMode(flow, owner)).toBe('off');
    expect(evmRpcOverride(43114, others)).toBeUndefined();
  });
  it('also hold a bridge that arrives there, and no other destination', () => {
    const open = (env: Record<string, string>) => (['REVIEW', 'SIGN'] as const).map(use => universalDestinationOpen('live', env)(CHAIN, use));
    expect(open({})).toEqual([false, false]); expect(open(live)).toEqual([true, false]); expect(open(owner)).toEqual([true, true]); expect(open({ GRYLOO_AVALANCHE_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' })).toEqual([false, false]);
    for (const { chain } of Object.values(UNIVERSAL_NETWORKS).filter(({ key }) => key !== 'avalanche')) expect(universalDestinationOpen('live', {})(chain, 'SIGN')).toBe(true);
  });
  it('refuse an endpoint of another chain, and a send from the server', async () => {
    const answer = (result: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result })))), rpc = () => CATALOG_NETWORKS.avalanche.rpc('live', {});
    for (const chain of ['0x1', '0xa4b1', '0xa869']) { answer(chain); await expect(rpc()('eth_chainId', []), chain).rejects.toThrow('WRONG_PROVIDER_CHAIN'); }
    answer('0xa86a'); await expect(rpc()('eth_chainId', [])).resolves.toBe('0xa86a'); await expect(rpc()('eth_sendRawTransaction', [])).rejects.toThrow('PUBLIC_RPC_METHOD_DENIED');
  });
  it('name its runs apart from every other network’s', () => {
    expect(catalogNetworkOfRun(`avs-${'a'.repeat(32)}`, 'swap')?.chain).toBe(CHAIN); expect(catalogNetworkOfRun(`avt-${'a'.repeat(32)}`, 'transfer')?.chain).toBe(CHAIN);
    const prefixes = CATALOG_NETWORK_IDS.flatMap(id => Object.values(CATALOG_NETWORKS[id].prefixes).filter(Boolean)); expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const flow of FLOW_NAMES) expect(Object.hasOwn(FLOWS, flow)).toBe(true); expect(Object.keys(FLOWS).filter(flow => flow.startsWith('avalanche')) as FlowName[]).toEqual([...FLOW_NAMES]);
  });
});

describe('where it is offered', () => {
  it('sends, swaps and lends; no pool, and nothing on a test network', () => {
    const offered = (action: CryptoAction) => cryptoNetworks(action, 'mainnet').some(({ chain }) => chain === CHAIN);
    expect((['transfer', 'swap', 'supply', 'borrow', 'repay', 'withdraw', 'pool'] as const).map(offered)).toEqual([true, true, true, true, true, true, false]);
    expect(NETWORKS.find(({ key }) => key === 'avalanche')).toMatchObject({ environment: 'MAINNET', name: 'Avalanche' });
    expect(CATALOG_NETWORKS.avalanche.flows.liquidity).toBeNull(); expect(BATCH_PAYMENT_NETWORKS).toHaveLength(6); expect(BATCH_PAYMENT_NETWORKS).not.toContain('Avalanche');
  });
  /** The lists of `network-onboarding.test.ts`. `in`: the network is there. `out`: it was left out, and why is in the report. */
  it.each<[string, readonly string[], 'in' | 'out']>([
    ['swaps', CATALOG_SWAP_CHAINS, 'in'], ['bridge networks', Object.values(UNIVERSAL_NETWORKS).map(({ chain }) => chain), 'in'], ['catalog networks', CATALOG_NETWORK_IDS.map(id => CATALOG_NETWORKS[id].chain), 'in'],
    ['networks a wallet can change to', EVM_WALLET_NETWORKS.map(({ chain }) => chain), 'in'], ['strategy networks', NETWORK_IDS.map(key => networkIdentity(key)!.chain), 'in'], ['token lists', TOKEN_LIST_NETWORKS.map(({ pinned }) => pinned.chain), 'in'],
    ['FloFi Wallet signatures', [...FLOFI_WALLET_EVM_CHAIN_IDS].map(id => `eip155:${id}`), 'out'], ['Privy networks', PRIVY_EVM_CHAINS.map(({ id }) => `eip155:${id}`), 'out'], ['EIP-7702 authorizations', [...AUTHORIZATION_CHAINS].map(id => `eip155:${id}`), 'out'],
    ['grouped confirmations', USER_FUNDED_MAINNET_CHAINS, 'out'], ['sponsorship', SPONSORABLE_EVM_CHAINS.map(id => `eip155:${id}`), 'out'], ['fees in a token', Object.keys(TOKEN_GAS_BY_CHAIN), 'out'], ['Circle’s paymaster', CIRCLE_GAS_CHAINS, 'out'],
    ['FloFi’s fee', Object.keys(INTEGRATED_FEE_NETWORKS), 'out'], ['automation wallets', AUTOMATION_WALLET_CHAINS, 'out'], ['delegation', MAINNET_DELEGATION_CHAINS, 'out'], ['rules on a market', MARKET_NETWORKS.map(key => networkIdentity(key)!.chain), 'out'],
    ['scheduled deposits', SUPPLY_NETWORKS.map(key => networkIdentity(key)!.chain), 'out'], ['Guardian and yield markets', AUTOMATION_AAVE_MARKETS.map(({ chain }) => chain), 'out'], ['yield search', YIELD_NETWORKS.map(key => networkIdentity(key)!.chain), 'out'],
    ['token research', Object.keys(ONCHAIN_NETWORKS), 'out'], ['orders from research', FUNDS_NETWORKS.map(id => networkOfCopilot(id).chain), 'out'],
  ])('%s', (_name, list, place) => {
    expect(list.includes(CHAIN)).toBe(place === 'in');
  });
  it('a FloFi Wallet has no signer there, is never filled in as what receives there, and is told before the first step', () => {
    expect(managedEvmNetwork(43114)).toBeNull();
    const own = { ecosystem: 'evm' as const, address: `0x${'aa'.repeat(20)}`, providerName: 'FloFi Wallet', source: 'ACCOUNT' as const }, other = { ...own, address: `0x${'bb'.repeat(20)}`, providerName: 'MetaMask', source: 'SAVED' as const };
    const inventory = { session: [], account: [own], saved: [other] }; expect(resolveDestinationWallet('evm', inventory)).toMatchObject({ kind: 'RESOLVED', wallet: own });
    expect(resolveDestinationWallet('evm', destinationInventoryOn(CHAIN, inventory))).toMatchObject({ kind: 'RESOLVED', wallet: other }); expect(resolveDestinationWallet('evm', destinationInventoryOn(CHAIN, { ...inventory, saved: [] }))).toEqual({ kind: 'NONE' });
    for (const { chain } of EVM_NETWORKS.profiles.filter(({ key }) => key !== 'avalanche')) expect(destinationInventoryOn(chain, inventory)).toBe(inventory);
    const issue = (signerIsFloFiWallet: boolean, chains: readonly string[]) => floFiWalletBridgeIssue({ kind: 'public', signerIsFloFiWallet, groupedRun: false, executing: false, ecosystem: 'evm', chains });
    expect(issue(true, ['eip155:8453', CHAIN])).toBe(FLOFI_WALLET_BRIDGE_ISSUE.network); expect(issue(true, ['eip155:8453', 'eip155:1', 'eip155:84532'])).toBeNull(); expect(issue(false, [CHAIN])).toBeNull();
  });
  it('is a destination of the Canvas’s bridge card, never a source, and a draft of one is kept over a reload', () => {
    expect(CANVAS_BRIDGE_NETWORK_OPTIONS.destination).toContain('Avalanche'); expect(CANVAS_BRIDGE_NETWORK_OPTIONS.source).not.toContain('Avalanche'); expect(universalCanvasPair({ source: 'Arbitrum', destination: 'Avalanche' })).toEqual({ source: 'arbitrum-one', destination: 'avalanche' });
    expect(universalCanvasPair({ source: 'Avalanche', destination: 'Base' })).toBeNull(); const draft = { action: 'bridge', amount: '5', networks: { source: 'Arbitrum', destination: 'Avalanche' } }; expect(validSetupDraft(draft)).toMatchObject(draft);
  });
  it('no rule repeats an action there, on its own, in a plan or as a bridge that arrives', () => {
    for (const { id, strategy } of AVALANCHE_EXAMPLES) { const spec = strategy.action === 'transfer' ? { ...strategy, recipient: `0x${'12'.repeat(20)}` } : strategy; expect(bindStrategy(spec), id).toMatchObject({ ok: false }); expect(readPlan(spec), id).toMatchObject({ ok: false }); }
  });
  it('its fee is known to a plan that ends there, from its own endpoint, once its gate is open', async () => {
    const asked: string[] = []; vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { asked.push(new URL(url).host); return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: String(init.body).includes('eth_chainId') ? '0xa86a' : '0x4a817c896' })); }));
    expect((await readNetworkFeeFacts({})).gasPrice).toEqual({}); expect(asked).toEqual([]); expect((await readNetworkFeeFacts({ GRYLOO_AVALANCHE_MAINNET: 'live' })).gasPrice).toEqual({ [CHAIN]: BigInt('0x4a817c896').toString() }); expect(new Set(asked)).toEqual(new Set(['api.avax.network']));
  });
  it('is handed off only where its owner could sign, and discovery says a bridge starts elsewhere', async () => {
    const plan = { flow: 'crosschain-universal' as const, networks: ['base', 'avalanche'] as const }, info = (closedDestinations?: { review: string[]; sign: string[] }) => ({ kind: 'remote', mode: async () => 'live', info: async () => ({ executionEnabled: true, ...closedDestinations ? { closedDestinations } : {} }) }) as unknown as McpRuntime;
    expect(await deploymentGate(plan, info({ review: [], sign: ['avalanche'] }), false)).toMatchObject({ enabled: false, reason: 'NETWORK_NOT_ENABLED_IN_DEPLOYMENT' }); expect(await deploymentGate(plan, info(), false)).toMatchObject({ enabled: true });
    expect(await deploymentGate({ ...plan, networks: ['base', 'ethereum'] }, info({ review: ['avalanche'], sign: ['avalanche'] }), false)).toMatchObject({ enabled: true });
    const actions = supportedNetworks('PUBLIC_MAINNET').find(({ id }) => id === 'avalanche')!.actions; expect([...actions].sort()).toEqual(['borrow', 'repay', 'supply', 'swap', 'transfer', 'withdraw']);
  });
  it('a feed for AVAX is read', () => { expect(parseFeeds('ETH=0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70,AVAX=0xE70f2D34Fd04046aaEC26a198A35dD8F2dF5cd92')).toHaveProperty('AVAX', '0xe70f2d34fd04046aaec26a198a35dd8f2df5cd92'); });
  it('is the last of the networks, so the order of the others did not change', () => {
    expect(EVM_NETWORK_KEYS.at(-1)).toBe('avalanche'); expect(EVM_NETWORKS.profiles.map(({ key }) => key)).toEqual([...EVM_NETWORK_KEYS]); expect(CATALOG_NETWORK_IDS).toEqual(['robinhood', 'base', 'arbitrum-one', 'ethereum', 'avalanche']);
  });
});

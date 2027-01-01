// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001 (P05): the shared modules with a fifth EVM network registered, whose coin is not ether. Nothing below was changed for it: the registry has
 * one more profile and that is all. It shows what a profile brings by itself (identity, coin, fees, reserve, assets, reads), and what it does not (any action, any wallet's permission).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SYNTHETIC_DOLLAR } from './test-utils/synthetic-network';

vi.mock('@defi-workflow-engine/action-registry', async importOriginal => {
  const real = await importOriginal<typeof import('@defi-workflow-engine/action-registry')>(), { syntheticNetwork } = await import('./test-utils/synthetic-network');
  return { ...real, EVM_NETWORKS: real.createEvmNetworkRegistry([...real.EVM_NETWORKS.profiles, syntheticNetwork(real.createAssetCatalog)]) };
});

// The market provider's own network id is one of the lists below: given here, so that the pricing after it can be tested.
vi.mock('./domain/onchain-market', async importOriginal => {
  const real = await importOriginal<typeof import('./domain/onchain-market')>();
  return { ...real, onchainNetwork: (chain: unknown) => chain === 'eip155:990099' ? { chain, network: 'synthetic', address: /^0x[0-9a-fA-F]{40}$/, caseSensitive: false } : real.onchainNetwork(chain) };
});

import { EVM_NETWORK_KEYS, EVM_NETWORKS, executionCapabilityRegistry, networkCapabilities, networkExecutes, NATIVE_TRANSFER_PROFILES, TOKEN_LIST_NETWORKS } from '@defi-workflow-engine/action-registry';
import { CATALOG_SWAP_CHAINS, evmNativeAsset, isUniversalQuoteSubject, UNIVERSAL_NETWORKS, universalNetworkOfChain, whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import { nativeAsset } from './automations/expression';
import { MARKET_NETWORKS } from './automations/trigger';
import { AUTOMATION_WALLET_CHAINS } from './delegation/automation-wallet';
import { stepCapability } from './delegation/capabilities';
import { MAINNET_DELEGATION_CHAINS } from './delegation/profiles';
import { resolveAssetReference, resolveNetworkAsset } from './domain/asset-catalogs';
import { feeAsset, termKey } from './domain/authorization-terms';
import { createAuthoredBatchPayment } from './domain/batch-payment-authoring';
import { MARKET_ASSET_PLATFORMS } from './domain/market-asset';
import { feeWay, networkFee, networkLines, totalOf, type FeeStep } from './domain/network-fees';
import { nativeReserveOf } from './domain/native-reserve';
import { nativeCoinOf, nativeUnitOf, networkIdentity, NETWORKS } from './domain/network-registry';
import { realFundsTemplate } from './domain/network-scope';
import { displayPriceAsset, issuerAsset, knownPriceDecimals, onSeveralNetworks } from './domain/price-assets';
import { nativeEvidence } from './domain/risk-evidence';
import { createAuthoredTransfer, parseTransferAmount } from './domain/robinhood-transfer-authoring';
import { FUNDS_NETWORKS } from './domain/market-execution';
import { DEXSCREENER_CHAINS } from './domain/dexscreener-market';
import { ONCHAIN_NETWORKS } from './domain/onchain-market';
import { networkOfCopilot } from './domain/network-registry';
import { YIELD_NETWORKS } from './domain/yield-chat';
import { NETWORK_IDS } from './engine/strategy-spec';
import { createPortfolioIntelligence } from './server/portfolio-intelligence';
import { EVM_WALLET_NETWORKS } from './wallet/evm-networks';
import { AUTHORIZATION_CHAINS } from './wallet-app/protocol';
import { PRIVY_EVM_CHAINS } from './accounts/privy-client';
import { feeAmountText, nativeFeeTotals } from './domain/token-fee';
import { feePrices } from './domain/funding-plan';
import { networkLabel } from './workflow-runs/run-step-phase';
import { CIRCLE_GAS_CHAINS } from './gas-abstraction/config';
import { TOKEN_GAS_BY_CHAIN } from './gas-abstraction/mechanism';
import { SPONSORABLE_EVM_CHAINS } from './gas-sponsorship/config';
import { EVM_SWAP_FLOWS } from './platform/approval-workflow-results';
import { INTEGRATED_FEE_NETWORKS } from './platform-fee/integrated-leg';
import { bridgeRpcUrls } from './server/bridge-read-rpc';
import { CATALOG_NETWORK_IDS, CATALOG_NETWORKS, catalogNetworkOfChain, catalogNetworkOfFlow } from './server/catalog-networks';
import { createEvmCatalogRuntime } from './server/evm-catalog-runtime';
import { evmRpcOverride } from './server/evm-rpc-configuration';
import { managedEvmNetwork } from './server/managed-wallet-evm';
import { USER_FUNDED_MAINNET_CHAINS } from './user-funded/config';
import { FLOFI_WALLET_EVM_CHAIN_IDS } from './wallet/flofi-signing';

const SYN = EVM_NETWORKS.of('eip155:990099')!;
const network = networkIdentity(SYN.chain)!, native = { chainId: SYN.chain, nativeId: 'SYN', decimals: 12 };
const step = (change: Partial<FeeStep> = {}): FeeStep => ({ action: 'TRANSFER', network, spends: { chainId: SYN.chain, address: null, decimals: 12 }, amount: 1_000_000_000_000n, inPlan: false, ...change });
const facts = { gasPrice: { [SYN.chain]: '1000' }, circle: [], kora: [], gasless: [], bridges: [] } as unknown as Parameters<typeof networkFee>[1];
afterEach(() => { vi.unstubAllGlobals(); });

describe('a registered profile, with no change to the shared modules', () => {
  it('names the network and its own coin everywhere it is asked', () => {
    expect(EVM_NETWORKS.of(990099)?.name).toBe('Synthetic Chain');
    for (const value of [SYN.chain, SYN.key, SYN.name, 'Synthetic Mainnet']) expect(networkIdentity(value)).toBe(network);
    expect(nativeCoinOf(SYN.chain)).toEqual({ symbol: 'SYN', decimals: 12, feed: null });
    expect(nativeAsset(SYN.key)).toEqual({ symbol: 'SYN', decimals: 12 }); expect(feeAsset(termKey(SYN.key, null))).toEqual({ symbol: 'SYN', decimals: 12 });
    expect(networkLabel(SYN.chain)).toBe('Synthetic Chain'); expect(realFundsTemplate(SYN.chain)?.slice(1)).toEqual(['Synthetic Chain', 'SYN']);
    expect(feeAmountText('1500000000000', 'wei', null, 'up', SYN.chain)).toBe('1.5 SYN');
  });
  it('never prices its coin as ether, nor adds the two together', () => {
    expect(displayPriceAsset(native)).toBeNull(); expect(displayPriceAsset({ chainId: SYN.chain, decimals: 12, address: SYN.wrappedNative! })).toBeNull();
    for (const decimals of [12, 18]) expect(displayPriceAsset({ chainId: SYN.chain, nativeId: 'ETH', decimals })).toBeNull();
    expect(issuerAsset(SYN.key, null)).toBeNull(); expect(issuerAsset(SYN.key, SYN.wrappedNative)).toBeNull(); expect(onSeveralNetworks(SYN.key, null)).toBe(false);
    expect(knownPriceDecimals(SYN.chain, SYN.wrappedNative!)).toBe(12); expect(MARKET_ASSET_PLATFORMS[SYN.chain]).toEqual({ platform: 'synthetic', native: 'synthetic' });
    expect(nativeEvidence('ETH', SYN.key)).toEqual(nativeEvidence('NOT-A-COIN', SYN.key));
    // A token that calls itself USDC there is not the dollar FloFi knows.
    expect(displayPriceAsset({ chainId: SYN.chain, decimals: 6, address: SYNTHETIC_DOLLAR })).toBeNull();
  });
  it('counts its fee in its coin: with no price the dollars are unknown, and with one they are right', () => {
    const cost = networkFee(step(), facts, { ETH: '3000', SOL: '150' });
    expect(cost.native).toBeGreaterThan(0n); expect(cost.usd).toBeNull();
    const way = feeWay(step(), { native: 5_000_000_000_000n, tokens: [] }, facts, { ETH: '3000' });
    expect(way).toMatchObject({ coin: 'SYN', network: 'Synthetic Chain', kind: 'NATIVE', usd: null });
    expect(networkLines([way])).toEqual([{ kind: 'NETWORK', certainty: 'UNKNOWN', usd: null, inside: false, paid: { symbol: 'SYN', network: 'Synthetic Chain' } }]); expect(totalOf(networkLines([way]))).toBeNull();
    // 12 decimals: the units times $2, in millionths of a dollar, rounded up.
    expect(networkFee(step(), facts, { ETH: '3000', SYN: '2' }).usd).toBe((cost.native! * 2n * 1_000_000n + 10n ** 12n - 1n) / 10n ** 12n);
  });
  it('keeps each coin’s price and total to itself when a wallet has both', () => {
    const row = (network: string, usd: string | null) => ({ network, asset: { address: null }, price: usd === null ? null : { usd } });
    const prices = (...rows: ReturnType<typeof row>[]) => feePrices({ rows } as unknown as Parameters<typeof feePrices>[0], { SOL: '150' });
    expect(prices(row(SYN.key, '2'), row('ethereum', '3000'))).toEqual({ SYN: '2', ETH: '3000', SOL: '150' });
    // Held first and priced alone, it used to be taken as the price of ether.
    expect(prices(row(SYN.key, '2'))).toEqual({ SYN: '2', SOL: '150' }); expect(prices(row(SYN.key, null), row('base', '3000'))).toEqual({ ETH: '3000', SOL: '150' });
    expect(nativeFeeTotals([{ chain: 'eip155:1', wei: '5' }, { chain: SYN.chain, wei: '7' }, { chain: 'eip155:8453', wei: '6' }])).toEqual([{ chain: 'eip155:1', wei: '11' }, { chain: SYN.chain, wei: '7' }]);
  });
  it('is not read at the price of ether by the portfolio, even just after ether was', async () => {
    const asked: string[] = [], native = async ({ chain }: { readonly chain: string }) => { asked.push(chain); return chain === 'eip155:1' ? { kind: 'FOUND', asset: { usd: 3000, updatedAt: new Date().toISOString(), change24h: null } } : null; };
    const { references } = createPortfolioIntelligence({ native, provider: { tokenPrices: vi.fn() } } as unknown as Parameters<typeof createPortfolioIntelligence>[0]);
    const quotes = await references([{ chain: 'eip155:1', address: null }, { chain: 'eip155:8453', address: null }]);
    expect(quotes({ chain: 'eip155:8453', address: null })).toMatchObject({ quote: { priceUsd: '3000' } }); expect(asked).toEqual(['eip155:1']);
    expect((await references([{ chain: SYN.chain, address: null }]))({ chain: SYN.chain, address: null })).toEqual({ unvalued: 'PRICES_UNAVAILABLE' }); expect(asked).toEqual(['eip155:1', SYN.chain]);
  });
  it('writes an amount in the decimals of its coin, as it is read back', () => {
    const profile = { ...NATIVE_TRANSFER_PROFILES[0]!, chain: SYN.chain, maximumValueWei: '5000000000000' } as unknown as Parameters<typeof parseTransferAmount>[1];
    expect(parseTransferAmount('1', profile)).toBe('1000000000000'); expect(parseTransferAmount('0.000000000001', profile)).toBe('1');
    for (const amount of ['0.0000000000001', '5.1', '0', '1.', '-1']) expect(() => parseTransferAmount(amount, profile), amount).toThrow('TRANSFER_AMOUNT_INVALID');
  });
  it('leaves for fees what its profile says, and nothing where it says nothing', () => {
    expect(nativeReserveOf(SYN.key)).toBe(5_000_000_000n); expect(nativeReserveOf('ethereum')).toBe(10_000_000_000_000_000n);
    expect(nativeReserveOf('ethereum-sepolia')).toBeNull(); expect(nativeReserveOf('bitcoin')).toBeNull();
  });
  it('resolves its own assets and no other network’s', () => {
    expect(resolveNetworkAsset(SYN.chain, { symbol: 'SYN' })).toMatchObject({ kind: 'NATIVE', decimals: 12 }); expect(resolveAssetReference(SYN.chain, 'WSYN')).toMatchObject({ kind: 'FOUND' });
    for (const symbol of ['ETH', 'WETH']) { expect(resolveNetworkAsset(SYN.chain, { symbol })).toBeNull(); expect(resolveAssetReference(SYN.chain, symbol).kind).not.toBe('FOUND'); }
  });
  it('gives a chain nobody registered no coin and no name, in place of ether', () => {
    for (const chain of ['eip155:990100', 'eip155:56']) { expect(nativeCoinOf(chain)).toBeNull(); expect(nativeUnitOf(chain)).toEqual({ symbol: 'base units', decimals: 0 }); }
    expect(() => evmNativeAsset('eip155:990100')).toThrow('EVM_NATIVE_ASSET_UNREGISTERED'); expect(() => nativeAsset('unknown')).toThrow('CONDITION_SUBJECT_INVALID');
  });
});

describe('what a profile does not bring', () => {
  it('no certified action, so nothing can be authored or quoted there', () => {
    expect(networkCapabilities(SYN.chain)).toEqual([]);
    for (const actionType of new Set(executionCapabilityRegistry.map(row => row.actionType))) expect(networkExecutes(SYN.chain, actionType)).toBe(false);
    expect(() => createAuthoredTransfer('step', { network: SYN.name as never, asset: 'SYN', amount: '1', recipient: 'CONNECTED_OWNER' })).toThrow('TRANSFER_PROFILE_UNSUPPORTED');
    expect(() => createAuthoredBatchPayment('step', { network: SYN.name as never, asset: 'SYN', payments: [] })).toThrow('BATCH_PAYMENT_NETWORK_UNSUPPORTED');
    expect(universalNetworkOfChain(SYN.chain)).toBeNull(); expect(CATALOG_SWAP_CHAINS).not.toContain(SYN.chain); expect(isUniversalQuoteSubject).toBeTypeOf('function');
  });
  it('no option in the product: no menu, chat name, catalog flow or market reads it until its row is written', () => {
    expect(NETWORKS.some(({ key }) => key === SYN.key)).toBe(false); expect(network).toMatchObject({ catalog: false, copilot: null, mention: null, chatName: null, mark: null });
    expect(catalogNetworkOfChain(SYN.chain)).toBeNull(); expect(CATALOG_NETWORK_IDS).toEqual(['robinhood', 'base', 'arbitrum-one', 'ethereum', ...whereAvalanche('avalanche')]); expect(MARKET_NETWORKS as readonly string[]).not.toContain(SYN.key);
    expect(catalogNetworkOfFlow('synthetic-swap')).toBeNull(); expect(catalogNetworkOfFlow('robinhood-aave')).toBeNull(); expect(catalogNetworkOfFlow('base-aave')?.id).toBe('base');
  });
  it('a mainnet’s swap flow has the name the platform expects of its profile, since the platform cannot read the server’s table', () => {
    for (const id of CATALOG_NETWORK_IDS) expect(CATALOG_NETWORKS[id].flows.swap).toBe(`${EVM_NETWORKS.named(id)!.rpc.configuration.toLowerCase()}-swap`);
    expect([...EVM_SWAP_FLOWS].sort()).toEqual(['base-sepolia-swap', 'synthetic-swap', ...CATALOG_NETWORK_IDS.map(id => CATALOG_NETWORKS[id].flows.swap)].sort());
  });
  it('no permission: signing, delegation, paymaster, gasless, sponsorship and fees keep their own lists', () => {
    expect(managedEvmNetwork(990099)).toBeNull(); expect(FLOFI_WALLET_EVM_CHAIN_IDS.has(990099)).toBe(false); expect(SPONSORABLE_EVM_CHAINS).not.toContain(990099);
    for (const list of [AUTOMATION_WALLET_CHAINS, MAINNET_DELEGATION_CHAINS, USER_FUNDED_MAINNET_CHAINS, CIRCLE_GAS_CHAINS, Object.keys(TOKEN_GAS_BY_CHAIN), Object.keys(INTEGRATED_FEE_NETWORKS)]) expect(list).not.toContain(SYN.chain);
    // A mainnet the delegation list does not name is refused as real funds, never let through as a test network.
    const swap = { action: 'swap', namespace: 'eip155', chain: SYN.chain, adapterId: 'uniswap-v3', inputs: [], outputs: [], strategy: { action: 'swap' } } as unknown as Parameters<typeof stepCapability>[0];
    expect(stepCapability(swap, 'PRODUCTION')).toMatchObject({ ok: false, code: 'MAINNET_DELEGATION_DISABLED' });
  });
});

describe('its reads, through the common runtime', () => {
  const runtime = createEvmCatalogRuntime(SYN, { tokenList: { url: 'https://lists.synthetic.example/tokens.json', maximumBytes: 1000 }, parse: () => SYN.assets, userAgent: 'FloFi-test/1' });
  const answers = (chainId: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: chainId }))));
  it('are off until the deployment says so, and execution has its own gate', () => {
    expect(runtime.mode({})).toBe('off'); expect(runtime.mode({ GRYLOO_SYNTHETIC_MAINNET: 'live' })).toBe('live'); expect(runtime.mode({ GRYLOO_BASE_MAINNET: 'live' })).toBe('off');
    expect(runtime.ownerExecutionEnabled('live', { GRYLOO_SYNTHETIC_MAINNET: 'live' })).toBe(false);
    expect(() => runtime.endpoint('harness', {})).toThrow('SYNTHETIC_MAINNET_NOT_ENABLED');
  });
  it('refuse the endpoint of another network, a send and a setting that is not a plain HTTPS address', async () => {
    answers('0x2105'); await expect(runtime.rpc('live', {})('eth_chainId', [])).rejects.toThrow('WRONG_PROVIDER_CHAIN');
    answers(SYN.chainHex); await expect(runtime.rpc('live', {})('eth_chainId', [])).resolves.toBe(SYN.chainHex);
    await expect(runtime.rpc('live', {})('eth_sendRawTransaction', [])).rejects.toThrow('PUBLIC_RPC_METHOD_DENIED');
    for (const url of ['http://rpc.synthetic.example', Object.assign(new URL('https://rpc.synthetic.example'), { username: 'user', password: 'x' }).href, 'not a url']) expect(() => runtime.endpoint('live', { GRYLOO_SYNTHETIC_RPC_URL: url })).toThrow('SYNTHETIC_RPC_CONFIGURATION_INVALID');
  });
  it('use the network’s own settings, never another’s: an unknown chain is refused where it used to be read through Arbitrum’s endpoint', () => {
    const env = { GRYLOO_ETHEREUM_RPC_URL: 'https://one.example', GRYLOO_BASE_RPC_URL: 'https://base.example', GRYLOO_ARBITRUM_RPC_URL: 'https://arbitrum.example', GRYLOO_ROBINHOOD_RPC_URL: 'https://robinhood.example' };
    expect([1, 8453, 42161, 4663].map(chain => evmRpcOverride(chain, env))).toEqual(Object.values(env)); expect(evmRpcOverride(SYN.chain, env)).toBeUndefined();
    expect(() => evmRpcOverride(990100, env)).toThrow('EVM_NETWORK_UNREGISTERED');
    expect(bridgeRpcUrls(990099, 'https://rpc.synthetic.example', { ...env, GRYLOO_ALCHEMY_API_KEY: 'k' })).toEqual(['https://rpc.synthetic.example/']);
  });
});

/**
 * Lists that stay written out because they grant something, or because their order is part of a public schema. A key added to `EVM_NETWORK_KEYS` fails here with the file to decide on: add it there,
 * or name it as an exception with the reason. The compiler asks for the rest (`Record<EvmNetworkKey, …>`).
 */
describe('the lists a new network has to be decided on, one by one', () => {
  /** BUILD-FLOFI-AVALANCHE-001 leaves Avalanche out of these, where the build registers it: nothing it grants is certified there. */
  const AVALANCHE = whereAvalanche('avalanche');
  const chains = (keys: readonly string[]) => keys.map(key => EVM_NETWORKS.named(key)!.chain), all = chains(EVM_NETWORK_KEYS);
  it.each<[string, readonly string[], readonly string[]]>([
    ['packages/workflow-contracts/src/catalog-swap.ts CATALOG_SWAP_CHAINS', CATALOG_SWAP_CHAINS, []],
    ['packages/workflow-contracts/src/universal-router-networks.ts UNIVERSAL_NETWORKS', Object.values(UNIVERSAL_NETWORKS).map(({ chain }) => chain), []],
    ['automations/trigger.ts MARKET_NETWORKS', MARKET_NETWORKS.map(key => networkIdentity(key)!.chain), AVALANCHE],
    ['server/catalog-networks.ts CATALOG_NETWORKS', CATALOG_NETWORK_IDS.map(key => networkIdentity(key)!.chain), []],
    ['wallet/flofi-signing.ts FLOFI_WALLET_EVM_CHAIN_IDS', [...FLOFI_WALLET_EVM_CHAIN_IDS].map(id => `eip155:${id}`), AVALANCHE],
    ['user-funded/config.ts USER_FUNDED_MAINNET_CHAINS', USER_FUNDED_MAINNET_CHAINS, AVALANCHE],
    ['gas-sponsorship/config.ts SPONSORABLE_EVM_CHAINS', SPONSORABLE_EVM_CHAINS.map(id => `eip155:${id}`), AVALANCHE],
    ['gas-abstraction/mechanism.ts TOKEN_GAS_BY_CHAIN', Object.keys(TOKEN_GAS_BY_CHAIN), AVALANCHE],
    ['platform-fee/integrated-leg.ts INTEGRATED_FEE_NETWORKS', Object.keys(INTEGRATED_FEE_NETWORKS), AVALANCHE],
    ['wallet/evm-networks.ts EVM_WALLET_NETWORKS', EVM_WALLET_NETWORKS.map(({ chain }) => chain), []],
    ['wallet-app/protocol.ts AUTHORIZATION_CHAINS', [...AUTHORIZATION_CHAINS].map(id => `eip155:${id}`), AVALANCHE],
    ['accounts/privy-client.tsx PRIVY_EVM_CHAINS', PRIVY_EVM_CHAINS.map(({ id }) => `eip155:${id}`), AVALANCHE],
    ['engine/strategy-spec.ts NETWORK_IDS', NETWORK_IDS.map(key => networkIdentity(key)!.chain), []],
    ['domain/yield-chat.ts YIELD_NETWORKS', YIELD_NETWORKS.map(key => networkIdentity(key)!.chain), AVALANCHE],
    ['domain/onchain-market.ts ONCHAIN_NETWORKS', Object.keys(ONCHAIN_NETWORKS), AVALANCHE],
    ['domain/dexscreener-market.ts DEXSCREENER_CHAINS', Object.values(ONCHAIN_NETWORKS).filter(({ network }) => Object.hasOwn(DEXSCREENER_CHAINS, network)).map(({ chain }) => chain), AVALANCHE],
    ['domain/market-execution.ts FUNDS_NETWORKS', FUNDS_NETWORKS.map(id => networkOfCopilot(id).chain), AVALANCHE],
    // Robinhood Chain's catalog is its Stock Token registry, not a token list.
    ['packages/action-registry/src/token-list-networks.ts TOKEN_LIST_NETWORKS', TOKEN_LIST_NETWORKS.map(({ pinned }) => pinned.chain), ['robinhood']],
    // Robinhood Chain: Circle's paymaster and Aave V3 are not there, and MetaMask's delegation framework has no deployment.
    ['gas-abstraction/config.ts CIRCLE_GAS_CHAINS', CIRCLE_GAS_CHAINS, ['robinhood', ...AVALANCHE]],
    ['delegation/automation-wallet.ts AUTOMATION_WALLET_CHAINS', AUTOMATION_WALLET_CHAINS, ['robinhood', ...AVALANCHE]],
    ['delegation/profiles.ts MAINNET_DELEGATION_CHAINS', MAINNET_DELEGATION_CHAINS, ['robinhood', ...AVALANCHE]],
  ])('%s', (_file, list, exceptions) => {
    expect(all.filter(chain => !list.includes(chain))).toEqual(chains(exceptions));
  });
});

it('keeps the synthetic network out of the product', () => {
  const root = import.meta.dirname, importers = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => /\.tsx?$/.test(file) && readFileSync(join(root, file), 'utf8').includes('synthetic-network'));
  expect(importers.filter(file => !file.endsWith('.test.ts') && !file.endsWith('.test.tsx'))).toEqual([]);
});

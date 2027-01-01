// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-MCP-001: one canonical, composable example strategy per supported action and network. They document the contract
 * and are what `capability-catalog.ts` composes to derive each row's capabilities from the real IR and registry. The
 * placeholder account is a valid non-zero address used only to compose; it is never simulated or shown as a recipient.
 */
import type { StrategySpec } from './strategy-spec';

const EXAMPLE_ACCOUNT = '0x0000000000000000000000000000000000000001';
/** BUILD-SOLANA-TRANSFER-UX-001: a valid Ed25519 wallet key (sha256("flofi-example-recipient") seed) used only to compose; never simulated. */
const EXAMPLE_SOLANA_RECIPIENT = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH';
/**
 * KAN-20: two distinct Solana wallet keys used only to compose a Solana Batch Payment; never simulated or paid. The second is the Ed25519 public key of
 * the seed sha256("flofi-example-batch-recipient-1"), the same derivation as `EXAMPLE_SOLANA_RECIPIENT` (on the curve).
 */
const EXAMPLE_SOLANA_PAYEES = [EXAMPLE_SOLANA_RECIPIENT, '92yJ8DJi8fbWhAjeK39QZWR1skhE39MzE4etRiWMzntw'] as const;
/** BUILD-BITCOIN-WALLET-005 (P04): the P2WPKH address of the first 20 bytes of sha256("flofi-example-bitcoin-payee"): nobody is known to hold its key. */
const EXAMPLE_BITCOIN_PAYEE = 'bc1qcg3j7eq9qdj7ymd8wcw35jeasdjk63sud6lyk8';
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: two distinct illustrative recipients used only to compose a Batch Payment; never simulated or paid. Ordinary
 * lower-case addresses outside the precompile range (0x…01..0x…ff, which a Batch Payment refuses as a payee: nobody holds their keys).
 */
const EXAMPLE_PAYEES = ['0x1234567890abcdef1234567890abcdef12345678', '0xabcdef0123456789abcdef0123456789abcdef01'] as const;
const batch = (network: 'robinhood' | 'base' | 'arbitrum-one' | 'ethereum', asset: string, amounts: readonly [string, string]): StrategySpec =>
  ({ action: 'batch_payment', network, asset, recipients: EXAMPLE_PAYEES.map((recipient, i) => ({ recipient, amount: amounts[i]! })) });
export const STRATEGY_EXAMPLES: readonly { readonly id: string; readonly strategy: StrategySpec }[] = Object.freeze([
  { id: 'bridge-base-sepolia-arbitrum-sepolia', strategy: { action: 'bridge', sourceNetwork: 'base-sepolia', destinationNetwork: 'arbitrum-sepolia', asset: 'USDC', amount: '5', routing: 'auto' } },
  { id: 'bridge-base-arbitrum-one', strategy: { action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', amount: '5', routing: 'auto' } },
  { id: 'swap-base', strategy: { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '2', slippageBps: 50 } },
  { id: 'swap-base-sepolia', strategy: { action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '1', slippageBps: 50 } },
  { id: 'swap-ethereum-sepolia', strategy: { action: 'swap', network: 'ethereum-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '1', slippageBps: 50 } },
  { id: 'swap-solana', strategy: { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '1', slippageBps: 50 } },
  { id: 'swap-solana-devnet', strategy: { action: 'swap', network: 'solana-devnet', inputAsset: 'devUSDC', outputAsset: 'SOL', amount: '1', slippageBps: 50 } },
  { id: 'transfer-bitcoin', strategy: { action: 'transfer', network: 'bitcoin', asset: 'BTC', amount: '0.001', recipient: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq' } },
  // BUILD-BITCOIN-WALLET-005 (P04): FloFi's public Bitcoin quote subject and a second address derived the same way; never simulated or paid.
  { id: 'batch-payment-bitcoin', strategy: { action: 'batch_payment', network: 'bitcoin', asset: 'BTC',
    recipients: [{ recipient: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq', amount: '0.001' }, { recipient: EXAMPLE_BITCOIN_PAYEE, amount: '0.002' }] } },
  { id: 'transfer-solana', strategy: { action: 'transfer', network: 'solana', asset: 'USDC', amount: '1', recipient: EXAMPLE_SOLANA_RECIPIENT } },
  { id: 'batch-payment-solana', strategy: { action: 'batch_payment', network: 'solana', asset: 'USDC',
    recipients: [{ recipient: EXAMPLE_SOLANA_PAYEES[0], amount: '1' }, { recipient: EXAMPLE_SOLANA_PAYEES[1], amount: '2' }] } },
  { id: 'transfer-solana-devnet', strategy: { action: 'transfer', network: 'solana-devnet', asset: 'SOL', amount: '0.01', recipient: EXAMPLE_SOLANA_RECIPIENT } },
  { id: 'transfer-ethereum-sepolia', strategy: { action: 'transfer', network: 'ethereum-sepolia', asset: 'ETH', amount: '0.000001' } },
  { id: 'transfer-robinhood-testnet', strategy: { action: 'transfer', network: 'robinhood-testnet', asset: 'ETH', amount: '0.000001' } },
  ...(['supply', 'borrow', 'repay'] as const).flatMap(action => [
    { id: `${action}-base-sepolia`, strategy: { action, network: 'base-sepolia', asset: 'USDC', amount: '1', beneficiary: EXAMPLE_ACCOUNT } as StrategySpec },
    { id: `${action}-ethereum-sepolia`, strategy: { action, network: 'ethereum-sepolia', asset: 'WBTC', amount: '0.001', beneficiary: EXAMPLE_ACCOUNT } as StrategySpec }]),
  { id: 'withdraw-base-sepolia', strategy: { action: 'withdraw', network: 'base-sepolia', asset: 'USDC', amount: '1' } },
  { id: 'withdraw-ethereum-sepolia', strategy: { action: 'withdraw', network: 'ethereum-sepolia', asset: 'WBTC', amount: '0.001' } },
  { id: 'add-liquidity-base-sepolia', strategy: { action: 'add_liquidity', network: 'base-sepolia', maxAmounts: { USDC: '10', WETH: '0.005' },
    range: { unit: 'tick', lower: '189960', upper: '200040' } } },
  { id: 'add-liquidity-ethereum-sepolia', strategy: { action: 'add_liquidity', network: 'ethereum-sepolia', maxAmounts: { USDC: '10', WETH: '0.005' },
    range: { unit: 'tick', lower: '189960', upper: '200040' } } },
  { id: 'add-liquidity-solana-devnet', strategy: { action: 'add_liquidity', network: 'solana-devnet', maxAmounts: { SOL: '0.01', devUSDC: '0.3' },
    range: { unit: 'tick', lower: '-29952', upper: '-25600' } } },
  { id: 'add-liquidity-solana', strategy: { action: 'add_liquidity', network: 'solana', maxAmounts: { SOL: '0.01', USDC: '0.3' },
    range: { unit: 'tick', lower: '-29952', upper: '-25600' } } },
  { id: 'add-liquidity-solana-meteora', strategy: { action: 'add_liquidity', network: 'solana', maxAmounts: { SOL: '0.01', USDC: '1' },
    range: { unit: 'price', lower: '118', upper: '128' }, protocol: 'meteora-dlmm' } },
  { id: 'lending-composition-base-sepolia', strategy: { action: 'lending_composition', network: 'base-sepolia', asset: 'USDC', supplyAmount: '10', borrowAmount: '2',
    outputAsset: 'WETH', owner: EXAMPLE_ACCOUNT } },
  // BUILD-RH-002: Robinhood Chain (real funds). Examples use the code-pinned USDG and WETH so they compose without the registry; a Stock Token
  // (e.g. `outputAsset: 'TSLA'`) is named the same way once the official registry is loaded.
  // BTC-NATIVE-001: Buy Bitcoin — native BTC on Bitcoin Mainnet to an explicit Bitcoin address (sha256-derived public example address; nobody is known
  // to hold its key), from each source network and asset whose Relay route was verified live on 2026-11-30.
  ...([['base', 'USDC'], ['arbitrum-one', 'USDC'], ['ethereum', 'USDC'], ['robinhood', 'ETH'], ['solana', 'USDC']] as const).map(([sourceNetwork, asset]) => ({
    id: `buy-bitcoin-${sourceNetwork}-${asset.toLowerCase()}`, strategy: { action: 'bridge' as const, sourceNetwork, destinationNetwork: 'bitcoin' as const, asset, outputAsset: 'BTC',
      // The example recipient is FloFi's public Bitcoin quote subject (written as data: this module imports nothing): valid in shape, refused at Simulate and Review, so a copied example never pays it.
      amount: asset === 'ETH' ? '0.01' : '50', routing: 'relay' as const, recipient: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq' } })), // = UNIVERSAL_QUOTE_SUBJECTS.BITCOIN (buy-bitcoin.test.ts)
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: Bitcoin-origin conversions — native BTC from the owner's own UniSat wallet through Relay to each account network's
  // native coin (the verified route matrix); the owner's connected wallet of the destination network receives it.
  ...([['base', 'ETH'], ['arbitrum-one', 'ETH'], ['ethereum', 'ETH'], ['robinhood', 'ETH'], ['solana', 'SOL']] as const).map(([destinationNetwork, outputAsset]) => ({
    id: `bitcoin-origin-${destinationNetwork}-${outputAsset.toLowerCase()}`, strategy: { action: 'bridge' as const, sourceNetwork: 'bitcoin' as const, destinationNetwork, asset: 'BTC',
      outputAsset, amount: '0.001', routing: 'relay' as const } })),
  { id: 'bridge-base-robinhood', strategy: { action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'robinhood', asset: 'USDC', amount: '5', routing: 'auto' } },
  { id: 'bridge-robinhood-base', strategy: { action: 'bridge', sourceNetwork: 'robinhood', destinationNetwork: 'base', asset: 'USDG', amount: '5', routing: 'auto' } },
  { id: 'bridge-arbitrum-robinhood', strategy: { action: 'bridge', sourceNetwork: 'arbitrum-one', destinationNetwork: 'robinhood', asset: 'USDC', amount: '5', routing: 'auto' } },
  { id: 'bridge-robinhood-arbitrum', strategy: { action: 'bridge', sourceNetwork: 'robinhood', destinationNetwork: 'arbitrum-one', asset: 'USDG', amount: '5', routing: 'auto' } },
  { id: 'swap-robinhood', strategy: { action: 'swap', network: 'robinhood', inputAsset: 'USDG', outputAsset: 'WETH', amount: '10', slippageBps: 50 } },
  { id: 'add-liquidity-robinhood', strategy: { action: 'add_liquidity', network: 'robinhood', maxAmounts: { USDG: '10', WETH: '0.003' }, range: { unit: 'full' }, feeTier: 100 } },
  { id: 'transfer-robinhood', strategy: { action: 'transfer', network: 'robinhood', asset: 'USDG', amount: '1' } },
  { id: 'batch-payment-robinhood', strategy: batch('robinhood', 'USDG', ['1', '2']) },
  // BUILD-BASE-001: Base mainnet (real funds) as a catalog network. Examples use the code-pinned ETH/USDC/WETH so they compose without the token
  // list; any token-list symbol (e.g. `outputAsset: 'cbBTC'`) is named the same way once the validated list is loaded. `swap-base` above is
  // the USDC ⇄ WETH reference swap (BUILD-002 declaration).
  { id: 'bridge-arbitrum-base', strategy: { action: 'bridge', sourceNetwork: 'arbitrum-one', destinationNetwork: 'base', asset: 'USDC', amount: '5', routing: 'auto' } },
  { id: 'add-liquidity-base', strategy: { action: 'add_liquidity', network: 'base', maxAmounts: { USDC: '10', WETH: '0.003' }, range: { unit: 'full' }, feeTier: 500 } },
  { id: 'transfer-base', strategy: { action: 'transfer', network: 'base', asset: 'USDC', amount: '1' } },
  { id: 'batch-payment-base', strategy: batch('base', 'USDC', ['25', '50']) },
  ...(['supply', 'borrow', 'repay'] as const).map(action =>
    ({ id: `${action}-base`, strategy: { action, network: 'base', asset: 'USDC', amount: '1', beneficiary: EXAMPLE_ACCOUNT } as StrategySpec })),
  { id: 'withdraw-base', strategy: { action: 'withdraw', network: 'base', asset: 'USDC', amount: '1' } },
  ...(['supply', 'borrow', 'repay'] as const).map(action =>
    ({ id: `${action}-arbitrum`, strategy: { action, network: 'arbitrum-one', asset: 'USDC', amount: '1', beneficiary: EXAMPLE_ACCOUNT } as StrategySpec })),
  { id: 'withdraw-arbitrum', strategy: { action: 'withdraw', network: 'arbitrum-one', asset: 'USDC', amount: '1' } },
  { id: 'swap-arbitrum', strategy: { action: 'swap', network: 'arbitrum-one', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10', slippageBps: 50 } },
  { id: 'transfer-arbitrum', strategy: { action: 'transfer', network: 'arbitrum-one', asset: 'USDC', amount: '5' } },
  { id: 'batch-payment-arbitrum', strategy: batch('arbitrum-one', 'USDC', ['5', '10']) },
  { id: 'add-liquidity-arbitrum', strategy: { action: 'add_liquidity', network: 'arbitrum-one', maxAmounts: { USDC: '10', WETH: '0.003' }, range: { unit: 'full' }, feeTier: 500 } },
  ...(['supply', 'borrow', 'repay'] as const).map(action =>
    ({ id: `${action}-ethereum`, strategy: { action, network: 'ethereum', asset: 'USDC', amount: '1', beneficiary: EXAMPLE_ACCOUNT } as StrategySpec })),
  { id: 'withdraw-ethereum', strategy: { action: 'withdraw', network: 'ethereum', asset: 'USDC', amount: '1' } },
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend (Main Market USDC reserve) and Jupiter Lend (Earn USDC for supply/withdraw; the Borrow vault
  // SOL/USDC for borrow/repay) on Solana mainnet-beta, real funds. Each names only its asset: the market is the protocol's one market for that asset and
  // action, made explicit by the canonical strategy. The signing wallet owns the position (no beneficiary).
  ...(['kamino', 'jupiter-lend'] as const).flatMap(protocol => (['supply', 'borrow', 'repay', 'withdraw'] as const).map(action =>
    ({ id: `${action}-solana-${protocol}`, strategy: { action, network: 'solana', protocol, asset: 'USDC', amount: '1' } as StrategySpec }))),
  { id: 'swap-ethereum', strategy: { action: 'swap', network: 'ethereum', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10', slippageBps: 50 } },
  { id: 'transfer-ethereum', strategy: { action: 'transfer', network: 'ethereum', asset: 'USDC', amount: '5' } },
  { id: 'batch-payment-ethereum', strategy: batch('ethereum', 'USDC', ['5', '10']) },
  { id: 'add-liquidity-ethereum', strategy: { action: 'add_liquidity', network: 'ethereum', maxAmounts: { USDC: '10', WETH: '0.003' }, range: { unit: 'full' }, feeTier: 500 } },
  { id: 'bridge-ethereum-base', strategy: { action: 'bridge', sourceNetwork: 'ethereum', destinationNetwork: 'base', asset: 'USDC', amount: '5', routing: 'auto' } },
  { id: 'bridge-base-ethereum', strategy: { action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'ethereum', asset: 'USDC', amount: '5', routing: 'auto' } },
  { id: 'bridge-ethereum-arbitrum', strategy: { action: 'bridge', sourceNetwork: 'ethereum', destinationNetwork: 'arbitrum-one', asset: 'USDC', amount: '5', routing: 'auto' } },
  { id: 'bridge-arbitrum-ethereum', strategy: { action: 'bridge', sourceNetwork: 'arbitrum-one', destinationNetwork: 'ethereum', asset: 'USDC', amount: '5', routing: 'auto' } },
  { id: 'bridge-ethereum-robinhood', strategy: { action: 'bridge', sourceNetwork: 'ethereum', destinationNetwork: 'robinhood', asset: 'USDC', amount: '5', routing: 'auto' } },
  { id: 'bridge-robinhood-ethereum', strategy: { action: 'bridge', sourceNetwork: 'robinhood', destinationNetwork: 'ethereum', asset: 'USDG', amount: '5', routing: 'auto' } },
  // P0 catalog reliability: the Universal Router's EVM ⇄ Solana directions. compose_strategy accepted all 20 directed pairs and production simulated a
  // Solana → Base USDC route (Relay, 2026-11-08), but discovery listed none of them: the catalog now reports what the engine composes. Whether a
  // provider route exists for a given amount is still answered at Simulate (UNIVERSAL_NO_ROUTE otherwise); nothing here claims execution evidence.
  ...(['base', 'arbitrum-one', 'ethereum', 'robinhood'] as const).flatMap(evm => [
    { id: `bridge-solana-${evm}`, strategy: { action: 'bridge', sourceNetwork: 'solana', destinationNetwork: evm, asset: 'USDC', amount: '5', routing: 'best' } as StrategySpec },
    { id: `bridge-${evm}-solana`, strategy: { action: 'bridge', sourceNetwork: evm, destinationNetwork: 'solana', asset: evm === 'robinhood' ? 'USDG' : 'USDC', amount: '5', routing: 'best' } as StrategySpec },
  ]),
  // BUILD-FLOFI-POST-257-HOTFIX-001 (P0-3): the Universal Bridge between EVM mainnets with a destination asset of its own, e.g. ETH on Base → USDC
  // on Arbitrum One as ONE bridge step (the route converts in flight). Discovery listed only the certified USDC/USDG Router pairs, so a host
  // model split such a request into a swap plus a bridge. Route availability for an amount is still answered at Simulate.
  ...(['base', 'arbitrum-one', 'ethereum', 'robinhood'] as const).flatMap(source => (['base', 'arbitrum-one', 'ethereum', 'robinhood'] as const)
    .filter(destination => destination !== source).map(destination => ({ id: `bridge-${source}-${destination}-native-to-stable`, strategy: { action: 'bridge',
      sourceNetwork: source, destinationNetwork: destination, asset: 'ETH', outputAsset: destination === 'robinhood' ? 'USDG' : 'USDC', amount: '0.001',
      routing: 'best' } as StrategySpec }))),
]);
/**
 * BUILD-FLOFI-AVALANCHE-001: what runs on Avalanche C-Chain, apart from the list above because only a build that registers the network reads it (`whereAvalanche(...AVALANCHE_EXAMPLES)`). A bridge only
 * arrives there, with USDC; liquidity and batch payments are not certified.
 */
export const AVALANCHE_EXAMPLES: readonly { readonly id: string; readonly strategy: StrategySpec }[] = Object.freeze([
  { id: 'swap-avalanche', strategy: { action: 'swap', network: 'avalanche', inputAsset: 'USDC', outputAsset: 'WAVAX', amount: '10', slippageBps: 50 } },
  { id: 'transfer-avalanche', strategy: { action: 'transfer', network: 'avalanche', asset: 'AVAX', amount: '0.1' } },
  ...(['supply', 'borrow', 'repay'] as const).map(action =>
    ({ id: `${action}-avalanche`, strategy: { action, network: 'avalanche', asset: 'USDC', amount: '1', beneficiary: EXAMPLE_ACCOUNT } as StrategySpec })),
  { id: 'withdraw-avalanche', strategy: { action: 'withdraw', network: 'avalanche', asset: 'USDC', amount: '1' } },
  ...(['base', 'arbitrum-one', 'ethereum', 'robinhood', 'solana'] as const).map(source => ({ id: `bridge-${source}-avalanche`, strategy: { action: 'bridge', sourceNetwork: source,
    destinationNetwork: 'avalanche', asset: source === 'robinhood' ? 'USDG' : 'USDC', outputAsset: 'USDC', amount: '5', routing: 'best' } as StrategySpec })),
]);

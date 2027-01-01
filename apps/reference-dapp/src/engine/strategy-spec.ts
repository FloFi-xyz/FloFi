// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-MCP-001: the typed strategy contract of the deterministic engine facade (`strategy-engine.ts`).
 *
 * A strategy spec is structured intent — action, network names, asset symbols or whole catalog names, decimal amounts and the user's own
 * parameters. It never carries an execution target, chain id, adapter, calldata, nonce, signature or key. Bridge token references may carry
 * address@decimals, verified on chain at Simulate; other assets use their catalog symbols or names. FloFi
 * resolves every network and asset to its registered profile, exactly as chat and canvas authoring do. The schema is
 * closed (no additional properties anywhere) and versioned (`version: 1`); a client carries the spec between calls and
 * FloFi re-derives the canonical Semantic Workflow IR from it each time.
 */
import { Type, type Static, type TSchema } from '@sinclair/typebox';
import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv';
import { SOLANA_LENDING_PROFILES } from '@defi-workflow-engine/action-registry';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

/** Networks by stable MCP identifier. Chain ids come from the registries (see `capability-catalog.ts`). */
/** BUILD-RH-002: `robinhood` is Robinhood Chain mainnet (4663, real funds); its assets are the official catalog's (USDG, WETH, Stock Tokens).
 *  BUILD-BASE-001: `base` is Base mainnet (8453, real funds), likewise a catalog network (pinned ETH/USDC/WETH plus the validated token list). */
export type NetworkId = 'base' | 'base-sepolia' | 'arbitrum-one' | 'ethereum' | 'arbitrum-sepolia' | 'ethereum-sepolia' | 'solana' | 'solana-devnet' | 'robinhood' | 'robinhood-testnet' | 'avalanche';
/** BUILD-FLOFI-AVALANCHE-001: `avalanche` (C-Chain, 43114, real funds) is in this list and in the schemas below only where the build registers it; without it they are what they were, byte for byte. */
export const NETWORK_IDS: readonly NetworkId[] = Object.freeze<NetworkId[]>(['base', 'base-sepolia', 'arbitrum-one', 'ethereum', 'arbitrum-sepolia', 'ethereum-sepolia', 'solana', 'solana-devnet', 'robinhood', 'robinhood-testnet',
  ...whereAvalanche('avalanche' as const)]);
const AVALANCHE = whereAvalanche('avalanche' as const);
const ARRIVES_ONLY = whereAvalanche(' avalanche = Avalanche C-Chain: only USDC arrives (outputAsset "USDC"), and no bridge starts there.').join('');
/**
 * BTC-NATIVE-001: destination-only networks — a bridge may deliver there, nothing else names them (no account, no source, no catalog):
 * `bitcoin` is Bitcoin Mainnet (native BTC to an explicit Bitcoin address; real funds).
 */
export const DESTINATION_ONLY_NETWORK_IDS = ['bitcoin'] as const;
export type DestinationNetworkId = NetworkId | (typeof DESTINATION_ONLY_NETWORK_IDS)[number];
export const isDestinationOnlyNetwork = (id: unknown): id is (typeof DESTINATION_ONLY_NETWORK_IDS)[number] => (DESTINATION_ONLY_NETWORK_IDS as readonly unknown[]).includes(id);
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: Bitcoin is also a bridge source (a Bitcoin-origin conversion, Relay only, signed by the owner's own UniSat wallet
 * in FloFi). It stays no account network: no other action names it as a source, and only a native BTC transfer names it as its network.
 */
export const BITCOIN_ORIGIN_SOURCE_IDS = ['bitcoin'] as const;
export type BridgeSourceNetworkId = NetworkId | (typeof BITCOIN_ORIGIN_SOURCE_IDS)[number];
/** BUILD-BITCOIN-WALLET-005 (P04): whether a strategy is a payment on Bitcoin Mainnet itself: one native BTC transfer, or one batch of them. */
export const isBitcoinPayment = (spec: { readonly action: string; readonly network?: unknown }): boolean =>
  (spec.action === 'transfer' || spec.action === 'batch_payment') && spec.network === 'bitcoin';
/** Whether a bridge strategy is funded in native BTC from the owner's Bitcoin wallet (its source is Bitcoin Mainnet). */
export const isBitcoinOriginBridge = (spec: { readonly action: string; readonly sourceNetwork?: unknown }): boolean => spec.action === 'bridge' && spec.sourceNetwork === 'bitcoin';
/**
 * BUILD-FLOFI-MAINNET-PRODUCT-001: the test networks. The engine composes them (CI and engineering certification), but the public product's
 * schema never offers them and every public surface refuses them (`platform/strategy.ts`, `domain/network-scope.ts`).
 */
export const TEST_NETWORK_IDS: readonly NetworkId[] = Object.freeze(['base-sepolia', 'arbitrum-sepolia', 'ethereum-sepolia', 'solana-devnet', 'robinhood-testnet']);
/** The networks a public client may name: every mainnet, in `NETWORK_IDS` order. */
export const PUBLIC_NETWORK_IDS: readonly NetworkId[] = Object.freeze(NETWORK_IDS.filter(id => !TEST_NETWORK_IDS.includes(id)));
export const STRATEGY_ACTIONS = ['bridge', 'swap', 'supply', 'borrow', 'repay', 'withdraw', 'add_liquidity', 'lending_composition', 'transfer', 'batch_payment'] as const;
export type StrategyAction = (typeof STRATEGY_ACTIONS)[number];
/** The public actions: the lending composition exists only on Base Sepolia, so the Mainnet-only product has none. */
export const PUBLIC_STRATEGY_ACTIONS: readonly StrategyAction[] = Object.freeze(STRATEGY_ACTIONS.filter(action => action !== 'lending_composition'));
export const ASSET_SYMBOLS = ['USDC', 'WETH', 'WBTC', 'SOL', 'USDT', 'devUSDC'] as const;
/** `devUSDC` is the Solana Devnet test token. */
const PUBLIC_ASSET_SYMBOLS = ASSET_SYMBOLS.filter(symbol => symbol !== 'devUSDC');

const enumOf = <T extends readonly string[]>(values: T, description: string) =>
  Type.Union(values.map(value => Type.Literal(value)) as never, { description }) as unknown as TSchema & { static: T[number] };
const Decimal = (description: string) => Type.String({ pattern: '^(0|[1-9][0-9]{0,29})(\\.[0-9]{1,18})?$', maxLength: 48, description });
const EvmAddress = (description: string) => Type.String({ pattern: '^0x[0-9a-fA-F]{40}$', minLength: 42, maxLength: 42, description });
/** BUILD-SOLANA-TRANSFER-UX-001: a base58 Solana public key (case-sensitive); decoded to exactly 32 bytes at composition. */
const SolanaAddress = (description: string) => Type.String({ pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$', minLength: 32, maxLength: 44, description });
/** BTC-NATIVE-001: a Bitcoin Mainnet address (P2PKH 1…, P2SH 3…, Bech32 bc1q…, Taproot bc1p…); its checksum and type are verified at composition. */
const BitcoinAddress = Type.String({ pattern: '^(?:bc1[02-9ac-hj-np-z]{11,71}|BC1[02-9AC-HJ-NP-Z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{24,34})$', minLength: 26, maxLength: 74,
  description: 'Bitcoin Mainnet recipient address, exactly as the user wrote it.' });
const Slippage = Type.Integer({ minimum: 0, maximum: 10_000, description: 'Maximum slippage in basis points (100 = 1%). Omit to start at FloFi\'s default of 100 bps (1%); each action enforces its own maximum.' });
const Version = Type.Literal(1, { description: 'Strategy contract version. Omit or 1.' });
/**
 * An asset symbol or whole name resolves only in the selected network's validated catalog at composition.
 * Unknown, ambiguous, unloaded and foreign-chain references are refused, never guessed. Never an address.
 */
const CatalogSymbol = Type.String({ pattern: '^(?!0[xX][0-9a-fA-F])[^\\x00-\\x1f\\x7f]{1,160}$', maxLength: 160,
  description: 'A symbol or whole name of the selected network\'s validated official catalog, matched case-insensitively; unknown, ambiguous and foreign-chain references are refused. Never a contract address.' });
const strict = { additionalProperties: false } as const;
/** CG-007: a Solana swap asset named by its exact mint and decimals, as FloFi's market tools return it (`strategyAsset`). */
const SolanaTokenReference = Type.String({ pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}@(0|[1-9][0-9]{0,2})$', maxLength: 48,
  description: 'Network "solana" only: an exact SPL token mint with its decimals (`mint@decimals`), as FloFi\'s market data returns it (`strategyAsset`). ' +
    'Never resolved by symbol; Simulate verifies the mint, its token program and its decimals on chain.' });

const CatalogTokenReference = Type.String({ pattern: '^0x[0-9a-fA-F]{40}@(0|[1-9][0-9]?)$', maxLength: 45,
  description: 'Exact contract@decimals of an ERC-20 in the selected mainnet swap catalog. The catalog must confirm the entire reference.' });

const bridgeAsset = (description: string) => Type.Union([CatalogSymbol, Type.String({
  pattern: '^(?:0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})@[0-9]{1,2}$', maxLength: 48,
  description: 'Explicit bridge token contract or mint with decimals, verified on chain at Simulate; never an execution target.' })], { description });
// BUILD-FLOFI-POST-257-HOTFIX-001 (P0-3): the bridge contract says what the engine already does, so a host model never splits a cross-asset
// bridge into a swap plus a bridge (which also forced it to invent a cap for the second step).
const BridgeAsset = bridgeAsset('Asset spent on sourceNetwork: its native coin (ETH, SOL) or a catalog token (USDC, WETH, …).');
const BridgeOutputAsset = bridgeAsset('Asset received on destinationNetwork when it differs from `asset` (e.g. ETH on base → USDC on arbitrum-one). ' +
  'The route converts it in flight: this is ONE bridge step (a Universal Bridge card); never add a separate swap step and never invent an amount for it. ' +
  'Omit to receive the same asset (USDC/USDG → the destination\'s dollar stablecoin, a native coin → the destination\'s native coin).');
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: `bitcoin` as a bridge SOURCE is a Bitcoin-origin conversion: native BTC from the owner's own proven UniSat
 * wallet (signed in FloFi, never by an agent) through Relay only, to an asset of the verified route matrix (`BITCOIN_ORIGIN_RELAY_OUTPUTS`).
 */
const BITCOIN_ORIGIN_SOURCE_TEXT = 'bitcoin = Bitcoin Mainnet as the source: native BTC (asset "BTC") from the owner\'s own Bitcoin wallet, signed in FloFi, through Relay only, ' +
  'to ETH or USDC on ethereum and base, ETH, USDC or USDT on arbitrum-one, SOL, USDC or USDT on solana, ETH or USDG on robinhood. Omit recipient to deliver to the ' +
  'owner\'s connected wallet of the destination network.';
const Bridge = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('bridge'),
  sourceNetwork: enumOf(['base-sepolia', 'base', 'arbitrum-one', 'robinhood', 'ethereum', 'solana', 'bitcoin'] as const, 'Source network. Every mainnet (solana, base, arbitrum-one, ethereum, ' +
    'robinhood) bridges to every other mainnet (real funds); base-sepolia pairs only with arbitrum-sepolia (test USDC). Routes are discovered live and shown with their provider at Review. ' +
    BITCOIN_ORIGIN_SOURCE_TEXT),
  destinationNetwork: enumOf(['arbitrum-sepolia', 'arbitrum-one', 'robinhood', 'base', 'ethereum', 'solana', 'bitcoin', ...AVALANCHE] as const, 'Destination network (a different network from the source). ' +
    'bitcoin = Bitcoin Mainnet: buys NATIVE BTC (outputAsset "BTC", never WBTC/cbBTC) delivered to an explicit Bitcoin `recipient` address, which is required.' + ARRIVES_ONLY),
  asset: BridgeAsset,
  amount: Decimal('Source token amount as a decimal string, e.g. "5".'),
  /** BUILD-CROSSCHAIN-UNIVERSAL-001 */
  outputAsset: Type.Optional(BridgeOutputAsset),
  routing: Type.Optional(enumOf(['auto', 'best', 'relay', 'lifi', 'mayan', 'across', 'layerzero'] as const, 'Provider policy. auto = the certified Router (LI.FI first, then direct Across) for its USDC/USDG EVM pairs, ' +
    'otherwise best; best = every provider is asked and the executable route with the highest guaranteed minimum is chosen (beside a LayerZero route, the lowest total cost, ' +
    'its messaging fee and gas included; refused as UNIVERSAL_ROUTES_NOT_COMPARABLE when that cannot be compared safely); relay, lifi, mayan, across = only that provider ' +
    '(execution eligibility is checked separately); layerzero = only the LayerZero OFT, for canonical BRS → BRS between base, ethereum and solana (from base or ethereum). Default auto.')),
  slippageBps: Type.Optional(Slippage),
  recipient: Type.Optional(Type.Union([EvmAddress('EVM destination recipient.'), SolanaAddress('Solana destination recipient wallet.'), BitcoinAddress],
    { description: 'Destination recipient in the destination network\'s address format. Omit to deliver to the signing wallet (same ecosystem) or to the wallet of the destination ' +
    'ecosystem connected in the FloFi app (Solana ⇄ EVM), bound at Review. Required for bitcoin: copy the Bitcoin Mainnet address exactly as the user wrote it; never infer "my wallet".' })),
}, strict);
const Swap = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('swap'),
  network: enumOf(['base', 'base-sepolia', 'ethereum-sepolia', 'solana', 'solana-devnet', 'robinhood', 'arbitrum-one', 'ethereum', ...AVALANCHE] as const,
    'Swap network. Assets, protocols and runtime support are validated against the shared registries; mainnet uses real funds.'),
  inputAsset: Type.Union([enumOf(ASSET_SYMBOLS, 'Asset spent.'), CatalogSymbol, SolanaTokenReference, CatalogTokenReference]),
  outputAsset: Type.Union([enumOf(ASSET_SYMBOLS, 'Asset received.'), CatalogSymbol, SolanaTokenReference, CatalogTokenReference]),
  amount: Decimal('Exact input amount as a decimal string.'), slippageBps: Type.Optional(Slippage),
}, strict);
const Lending = (action: 'supply' | 'borrow' | 'repay', who: string) => Type.Object({
  version: Type.Optional(Version), action: Type.Literal(action),
  network: enumOf(['base-sepolia', 'ethereum-sepolia', 'base', 'arbitrum-one', 'ethereum', ...AVALANCHE] as const, 'Aave V3 network: base-sepolia lends test USDC, ethereum-sepolia lends test WBTC; base, arbitrum-one and ethereum lend every listed reserve of their Aave V3 Core market (real funds; asset by its reserve symbol, availability checked on chain at Simulate).'),
  asset: CatalogSymbol,
  amount: Decimal('Amount as a decimal string.'),
  beneficiary: EvmAddress(who),
}, strict);
const Withdraw = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('withdraw'),
  network: enumOf(['base-sepolia', 'ethereum-sepolia', 'base', 'arbitrum-one', 'ethereum', ...AVALANCHE] as const, 'Aave V3 network (base and arbitrum-one: real funds).'), asset: CatalogSymbol,
  amount: Decimal('Amount as a decimal string. The recipient is always the wallet that signs.'),
}, strict);
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Supply / Borrow / Repay / Withdraw on Solana mainnet-beta through the protocol the person chose
 * (`kamino` = Kamino Lend Main Market, `jupiter-lend` = Jupiter Lend Earn and Borrow vaults). It composes through the one shared authoring module
 * (`domain/solana-lending-authoring.ts`), exactly as the Canvas card and the chat author it. The signing wallet owns the position (there is no
 * beneficiary); a market is a pinned registry id; FULL is only a Repay (amount = the most the wallet spends) or a Withdraw (amount = expected).
 */
export const SOLANA_LENDING_STRATEGY_PROTOCOLS = ['kamino', 'jupiter-lend'] as const;
export type SolanaLendingStrategyProtocol = (typeof SOLANA_LENDING_STRATEGY_PROTOCOLS)[number];
export const SOLANA_LENDING_STRATEGY_ASSETS = ['SOL', 'USDC', 'USDT'] as const;
/** The pinned registry markets (action-registry `SOLANA_LENDING_PROFILES`), in registry order. */
export const SOLANA_LENDING_MARKET_IDS: readonly string[] = Object.freeze(SOLANA_LENDING_PROFILES.flatMap(profile => profile.markets.map(market => market.id)));
const SOLANA_LENDING_MARKET = Type.Optional(enumOf(SOLANA_LENDING_MARKET_IDS as readonly string[], 'The registry market. Omit when the protocol has exactly one market ' +
  'for this asset and action; required otherwise (Jupiter Lend SOL: jupiter-lend-earn-sol, or the Borrow vault jupiter-lend-vault-1 SOL/USDC or ' +
  'jupiter-lend-vault-2 SOL/USDT). An ambiguous request is refused, never resolved to a market.'));
const SOLANA_LENDING_POSITION = Type.Optional(Type.Union([Type.Literal('DEFAULT', { description: 'The signing wallet\'s single position in this market, bound at Review (default).' }),
  SolanaAddress('An existing position of the signing wallet: a Kamino Lend obligation or a Jupiter Lend vault position (Earn has none).')],
{ description: 'Which of the signing wallet\'s positions; omit for its single position in this market. There is no beneficiary: the wallet that signs owns the position.' }));
const solanaLendingFields = (action: 'supply' | 'borrow' | 'repay' | 'withdraw') => ({
  version: Type.Optional(Version), action: Type.Literal(action),
  network: Type.Literal('solana', { description: 'Solana mainnet-beta (real funds): Kamino Lend or Jupiter Lend. Ethereum, Base and Arbitrum One lend through Aave V3 (no protocol field).' }),
  protocol: enumOf(SOLANA_LENDING_STRATEGY_PROTOCOLS, 'The lending protocol the person explicitly chose: kamino (Kamino Lend Main Market reserves SOL, USDC, USDT) or ' +
    'jupiter-lend (Jupiter Lend Earn deposits of SOL, USDC, USDT — never collateral — and Borrow vaults: SOL collateral with USDC or USDT debt). Never pick one ' +
    'for the person: when they named none, ask which one. Never state or compare rates yourself: the FloFi app and its web chat show the live comparison.'),
  asset: enumOf(SOLANA_LENDING_STRATEGY_ASSETS, action === 'borrow' || action === 'repay' ? 'The borrowed asset (SOL, USDC or USDT; a Jupiter Lend vault borrows USDC or USDT).'
    : 'The supplied asset (SOL, USDC or USDT; SOL is lent as wrapped SOL from and back to the wallet\'s native balance).'),
  market: SOLANA_LENDING_MARKET,
  amount: Decimal(action === 'repay' ? 'Amount as a decimal string. With mode FULL: the most the wallet spends (the protocol repays the whole debt, never more than this).'
    : action === 'withdraw' ? 'Amount as a decimal string. With mode FULL: the amount expected (the protocol withdraws the whole position; only when it has no debt).'
    : 'Amount as a decimal string.'),
  position: SOLANA_LENDING_POSITION,
});
/** Supply and Borrow always move an exact amount. */
const SolanaLending = (action: 'supply' | 'borrow') => Type.Object(solanaLendingFields(action), strict);
/** Repay and Withdraw may take the whole position (`mode: FULL`). */
const SolanaLendingFull = (action: 'repay' | 'withdraw') => Type.Object({ ...solanaLendingFields(action),
  mode: Type.Optional(enumOf(['EXACT', 'FULL'] as const, action === 'repay'
    ? 'EXACT (default): repay exactly amount. FULL: repay the whole debt, spending at most amount; any debt still left is reported after it lands.'
    : 'EXACT (default): withdraw exactly amount. FULL: withdraw the whole position (amount is the expected amount).')) }, strict);
const SOLANA_LENDING_BRANCH_TEXT = 'A lending action: Aave V3 on an EVM network (with its beneficiary), or Kamino Lend / Jupiter Lend on solana (with the chosen protocol).';
const Bound = Type.String({ pattern: '^-?(0|[1-9][0-9]{0,29})(\\.[0-9]{1,18})?$', maxLength: 48 });
/** Which program holds a position on Solana. Every other network has one, so naming one there is refused. */
export const SOLANA_LIQUIDITY_PROTOCOLS = ['orca-whirlpools', 'meteora-dlmm'] as const;
const LiquidityProtocol = Type.Optional(enumOf(SOLANA_LIQUIDITY_PROTOCOLS, 'solana only: the protocol the person named. Default orca-whirlpools. meteora-dlmm: Meteora SOL/USDC, up to 70 prices for one position (about 7% on each side of the current price).'));
const Liquidity = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('add_liquidity'),
  network: enumOf(['base-sepolia', 'ethereum-sepolia', 'solana', 'solana-devnet', 'robinhood', 'base', 'arbitrum-one', 'ethereum'] as const, 'Uniswap v3 USDC/WETH on base-sepolia or ethereum-sepolia; Orca ' +
    'SOL/USDC on solana (real funds), SOL/devUSDC on solana-devnet; on catalog networks, Uniswap v3 on two catalog ERC-20 assets at feeTier (real funds), only when the factory pool exists.'),
  maxAmounts: Type.Record(CatalogSymbol, Decimal('Maximum deposit of this asset.'),
    { minProperties: 2, maxProperties: 2, description: 'Maximum deposit of each pool asset (limits, not amounts to spend); exactly the pool\'s two assets by symbol or whole catalog name: ' +
      'USDC and WETH, SOL and devUSDC, or two official catalog symbols on a supported catalog network.' }),
  range: Type.Union([
    Type.Object({ unit: enumOf(['price', 'tick'] as const, 'price: quote per base asset (USDC per WETH, devUSDC per SOL); tick: aligned tick indexes.'),
      lower: Bound, upper: Bound }, strict),
    Type.Object({ unit: Type.Literal('full', { description: 'Catalog networks: the widest usable range of the selected fee tier.' }) }, strict)]),
  feeTier: Type.Optional(Type.Union([Type.Literal(100), Type.Literal(500), Type.Literal(3000), Type.Literal(10000)],
    { description: 'Catalog networks: the Uniswap v3 fee tier in hundredths of a basis point (3000 = 0.3%). Default 3000; a missing pool is refused.' })),
  protocol: LiquidityProtocol,
  slippageBps: Type.Optional(Slippage),
}, strict);
const LendingComposition = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('lending_composition'),
  network: Type.Literal('base-sepolia', { description: 'The composition runs on Base Sepolia only.' }),
  asset: Type.Literal('USDC', { description: 'Supplied and borrowed asset (Aave V3 test USDC).' }),
  supplyAmount: Decimal('USDC supplied to Aave.'), borrowAmount: Decimal('USDC borrowed from Aave; exactly this amount is swapped.'),
  outputAsset: Type.Literal('WETH', { description: 'The borrowed USDC is swapped to WETH on Uniswap v3.' }),
  slippageBps: Type.Optional(Slippage),
  owner: EvmAddress('The wallet that supplies, borrows and receives WETH. Debt remains after the swap.'),
}, strict);

/** BUILD-RH-002: a transfer on Robinhood Chain (real funds): native ETH or an official catalog asset, to the signing wallet or a recipient. BUILD-BASE-001: and Base. */
const Transfer = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('transfer'),
  network: enumOf(['robinhood', 'base', 'arbitrum-one', 'ethereum', 'solana', 'solana-devnet', 'ethereum-sepolia', 'robinhood-testnet', 'bitcoin', ...AVALANCHE] as const, 'The network of this same-chain transfer. ' +
    'robinhood, base, arbitrum-one, ethereum, solana and bitcoin move real funds; solana-devnet moves valueless test tokens. ethereum-sepolia and robinhood-testnet support native test-ETH self-transfers only. ' +
    'bitcoin: native BTC on Bitcoin Mainnet only (never WBTC or another token), to an explicit Bitcoin address, signed in the owner\'s own Bitcoin wallet. Converting BTC to an asset of another network is a bridge with sourceNetwork bitcoin, never a transfer.'),
  asset: Type.Union([Type.Literal('ETH'), Type.Literal('SOL'), Type.Literal('BTC'), CatalogSymbol], { description: 'EVM: native ETH, or a symbol or whole name of the selected network\'s ' +
    'validated official catalog. Solana: SOL, USDC, USDT or BRS (solana-devnet: SOL or devUSDC), or an SPL token mint address together with decimals and tokenProgram. Bitcoin: BTC only.' }),
  amount: Decimal('Amount as a decimal string.'),
  recipient: Type.Optional(Type.Union([EvmAddress('EVM recipient.'), SolanaAddress('Solana recipient wallet address.'), BitcoinAddress], { description: 'Recipient. EVM: omit to transfer ' +
    'to the wallet that signs in the FloFi app (bound at Review). Solana and Bitcoin: required — the destination address; FloFi never substitutes the signing wallet.' })),
  decimals: Type.Optional(Type.Integer({ minimum: 0, maximum: 18, description: 'Solana SPL mint transfers only: the token\'s decimals (verified on chain).' })),
  tokenProgram: Type.Optional(enumOf(['spl-token', 'token-2022'] as const, 'Solana SPL mint transfers only: the token program (verified on chain).')),
}, strict);
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (WS02): one Batch Payment: one source wallet, one mainnet (EVM, or Solana for SOL, USDC, USDT and BRS; KAN-20), one asset, 2..8 recipients each with its
 * own exact amount. It is ONE operation (one step of a workflow) whose ordered manifest the workflow hash binds; FloFi executes it only as one atomic
 * authorization of the owner's own wallet (every payment settles, or none does), and refuses it where that is not available. Each recipient counts
 * as one step of the workflow's 8-step budget.
 */
export const BATCH_PAYMENT_NETWORK_IDS = ['robinhood', 'base', 'arbitrum-one', 'ethereum'] as const;
const BATCH_PAYMENT_RECIPIENTS_DESCRIPTION = 'Ordered payments, each one recipient and its amount. Two to eight; ' +
  'each recipient counts as one step of the workflow\'s 8-step budget. One recipient is a transfer. Never drop, merge, reorder or shorten a recipient ' +
  'the person asked for: more than eight is refused; the person decides which to remove.';
const BatchPaymentLine = Type.Object({
  recipient: EvmAddress('Recipient wallet address, exactly as the person gave it. Never invent, guess or substitute one; each recipient at most once. ' +
    'EIP-55: an all-lower-case or all-upper-case address carries no checksum; a mixed-case address must be its exact checksum encoding (a mistyped ' +
    'letter is refused, never corrected). Never the zero address or a reserved system address (0x…001 to 0x…fff, which holds precompiles).'),
  amount: Decimal('This recipient\'s exact amount, as a decimal string (the same amount for each recipient only when the person asked for equal amounts).'),
}, strict);
const BatchPayment = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('batch_payment'),
  network: enumOf(BATCH_PAYMENT_NETWORK_IDS, 'The EVM mainnet of this same-network batch (real funds). For Solana, use network "solana"; for native BTC, network "bitcoin".'),
  asset: Type.Union([Type.Literal('ETH'), CatalogSymbol], { description: 'Native ETH, or a symbol or whole name of the network\'s validated official catalog ' +
    '(Stock Tokens are not paid in batches). Every recipient receives this one asset.' }),
  recipients: Type.Array(BatchPaymentLine, { minItems: 2, maxItems: 8, description: BATCH_PAYMENT_RECIPIENTS_DESCRIPTION }),
}, strict);
/**
 * KAN-20: a Solana mainnet-beta Batch Payment of SOL, USDC, USDT or BRS (the verified Solana transfer registry): ONE atomic transaction the owner's own
 * wallet signs. Recipients are base58 wallet keys kept exactly as given (letter case is part of the key).
 */
export const SOLANA_BATCH_PAYMENT_ASSET_IDS = ['SOL', 'USDC', 'USDT', 'BRS'] as const;
const SolanaBatchPaymentLine = Type.Object({
  recipient: SolanaAddress('Recipient Solana wallet address (base58), exactly as the person gave it: letter case matters, never change, shorten or lower-case it. ' +
    'Never invent, guess or substitute one; each recipient at most once. Never the paying wallet itself, a program, a sysvar or a token mint.'),
  amount: Decimal('This recipient\'s exact amount, as a decimal string, at most 9 decimals for SOL and 6 for USDC, USDT or BRS (the same amount for each recipient only when the person asked for equal amounts).'),
}, strict);
const SolanaBatchPayment = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('batch_payment'),
  network: Type.Literal('solana', { description: 'Solana mainnet-beta (real funds).' }),
  asset: enumOf(SOLANA_BATCH_PAYMENT_ASSET_IDS, 'SOL, or USDC, USDT or BRS (SPL Token; BRS is Nora\'s Brazilian real stablecoin). Every recipient receives this one asset; no other Solana token is paid in a batch.'),
  recipients: Type.Array(SolanaBatchPaymentLine, { minItems: 2, maxItems: 8, description: BATCH_PAYMENT_RECIPIENTS_DESCRIPTION }),
}, strict);
/**
 * BUILD-BITCOIN-WALLET-005 (P04): a native BTC Batch Payment on Bitcoin Mainnet: ONE transaction of the owner's own Bitcoin wallet with one output per
 * recipient. It is one standalone operation (never a step of a longer workflow), so its recipients are not legs.
 */
const BitcoinBatchPaymentLine = Type.Object({
  recipient: BitcoinAddress,
  amount: Decimal('This recipient\'s exact amount in BTC, as a decimal string with at most 8 decimals (10,000 satoshis is "0.0001"; the same amount for each recipient only when the person asked for equal amounts).'),
}, strict);
const BitcoinBatchPayment = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('batch_payment'),
  network: Type.Literal('bitcoin', { description: 'Bitcoin Mainnet (real funds). A Bitcoin batch is a standalone operation: it is never combined with other steps.' }),
  asset: Type.Literal('BTC', { description: 'Native BTC, the one asset of a Bitcoin batch (never WBTC, cbBTC or another token).' }),
  recipients: Type.Array(BitcoinBatchPaymentLine, { minItems: 2, maxItems: 8, description: BATCH_PAYMENT_RECIPIENTS_DESCRIPTION }),
}, strict);
const BatchPayments = Type.Union([BatchPayment, SolanaBatchPayment, BitcoinBatchPayment], { description: 'One Batch Payment: one source wallet, one network, one asset, 2 to 8 recipients, ' +
  'executed only as one atomic authorization of the owner\'s own wallet.' });
// BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: each lending action is the unchanged Aave member or the Solana lending member (as Batch Payment is).
const lendingBranch = <E extends TSchema, S extends TSchema>(evm: E, solana: S) => Type.Union([evm, solana], { description: SOLANA_LENDING_BRANCH_TEXT });
const AAVE_MEMBERS = Object.freeze({ supply: Lending('supply', 'Account credited with the supplied position.'),
  borrow: Lending('borrow', 'Account whose debt the borrow creates (onBehalfOf).'), repay: Lending('repay', 'Account whose debt is repaid (onBehalfOf).'), withdraw: Withdraw });
const SOLANA_LENDING_MEMBERS = Object.freeze({ supply: SolanaLending('supply'), borrow: SolanaLending('borrow'), repay: SolanaLendingFull('repay'), withdraw: SolanaLendingFull('withdraw') });
const BRANCHES = Object.freeze({ bridge: Bridge, swap: Swap, supply: lendingBranch(AAVE_MEMBERS.supply, SOLANA_LENDING_MEMBERS.supply),
  borrow: lendingBranch(AAVE_MEMBERS.borrow, SOLANA_LENDING_MEMBERS.borrow), repay: lendingBranch(AAVE_MEMBERS.repay, SOLANA_LENDING_MEMBERS.repay),
  withdraw: lendingBranch(AAVE_MEMBERS.withdraw, SOLANA_LENDING_MEMBERS.withdraw), add_liquidity: Liquidity, lending_composition: LendingComposition, transfer: Transfer,
  batch_payment: BatchPayments }) satisfies Readonly<Record<StrategyAction, TSchema>>;
export const StrategySpecSchema = Type.Union(Object.values(BRANCHES), { description: 'A FloFi strategy: structured intent only. FloFi maps it to registered profiles.' });
export type StrategySpec = Static<typeof StrategySpecSchema>;

/**
 * BUILD-MCP-002: the step-list contract (`version: 2`). A workflow is an ordered list of 1–8 steps, each a single-action strategy.
 * One step is exactly the v1 strategy (same normalization, same workflow hash): a single transaction is a one-step workflow.
 * Each step keeps its own isolated IR (FloFi's authoring rules keep every publicly executable capability alone in its workflow);
 * the workflow hash of several steps covers their ordered step hashes. Which sequences execute is an execution-plan fact (BUILD-CHAT-E2E-001:
 * `SEQUENTIAL`, run step by step by a workflow run), never a schema change.
 */
export const MAX_WORKFLOW_STEPS = 8;
/**
 * BUILD-CHAT-E2E-001: a typed dependency between two steps. The step's own amount becomes a cap; the amount used is
 * min(cap, the actual reconciled amount of the step's input asset that the earlier step delivered to the owner).
 */
export const WorkflowBindingSchema = Type.Object({
  step: Type.Integer({ minimum: 1, maximum: MAX_WORKFLOW_STEPS - 1, description: 'The dependent step (0-based index). Its amount is a cap, and must be an amount ' +
    'the person stated. A cross-chain change of asset is never a binding: it is one bridge step with `outputAsset`.' }),
  amountFrom: Type.Integer({ minimum: 0, maximum: MAX_WORKFLOW_STEPS - 2, description: 'An earlier step (0-based index) whose actual reconciled output of the ' +
    'dependent step\'s input asset funds it: min(cap, received). Never an estimate.' }),
  consume: Type.Optional(Type.Union([Type.Literal('ALL'), Type.Literal('PERCENT'), Type.Literal('FIXED')], { description: 'Optional: how much of the earlier ' +
    'step\'s actual output the dependent step spends. ALL: all of it, up to the step\'s amount. PERCENT: `bps` of it, up to the step\'s amount. FIXED: exactly ' +
    'the step\'s amount, refused before signing when the earlier step delivered less. Never the wallet\'s other balance. Absent: up to the step\'s amount.' })),
  bps: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000, description: 'With `consume: PERCENT` only: the share of the earlier step\'s actual output, ' +
    'in basis points (5000 = half).' })),
}, strict);
export const StrategyWorkflowSchema = Type.Object({
  version: Type.Literal(2, { description: 'Step-list workflow contract.' }),
  steps: Type.Array(Type.Union(Object.values(BRANCHES)), { minItems: 1, maxItems: MAX_WORKFLOW_STEPS,
    description: 'Ordered steps, each one single-action strategy (the same objects as version 1). Executed in this order; each step starts only after the previous one is confirmed on chain.' }),
  bindings: Type.Optional(Type.Array(WorkflowBindingSchema, { minItems: 1, maxItems: 2 * (MAX_WORKFLOW_STEPS - 1),
    description: 'Optional typed dependencies: a step spends what an earlier step actually delivered (capped by its own amount). The input asset must be exactly the earlier step\'s output token. A liquidity step may bind each of its two distinct deposits.' })),
}, strict);
export type StrategyWorkflow = Static<typeof StrategyWorkflowSchema>;
/** What a client may send: a v1 single-action strategy or a v2 step list. */
export const StrategyInputSchema = Type.Union([...Object.values(BRANCHES), StrategyWorkflowSchema],
  { description: 'A FloFi strategy (version 1, one action) or workflow (version 2, ordered steps): structured intent only.' });
export type StrategyInput = StrategySpec | StrategyWorkflow;
export const isStrategyWorkflow = (value: StrategyInput): value is StrategyWorkflow => (value as { version?: unknown }).version === 2;

/**
 * BUILD-FLOFI-MAINNET-PRODUCT-001: the same contract as the public product offers it (MCP tools, the Developer API): the identical fields and
 * rules, with every network a mainnet (real funds). A public strategy is always a valid strategy of the full contract, so it composes to the
 * same canonical IR and workflow hash; the test networks and the Base Sepolia lending composition are simply not offered.
 */
const PUBLIC_EVM_LENDING = ['base', 'arbitrum-one', 'ethereum', ...AVALANCHE] as const;
// One bridge contract across public MCP, Developer API and the engineering engine.
const PublicBridge = Type.Object({
  ...Bridge.properties,
  sourceNetwork: enumOf([...PUBLIC_NETWORK_IDS.filter(id => id !== 'avalanche'), ...BITCOIN_ORIGIN_SOURCE_IDS], 'Source mainnet. All 20 directed pairs are representable; provider eligibility is discovered separately. ' +
    BITCOIN_ORIGIN_SOURCE_TEXT),
  destinationNetwork: enumOf([...PUBLIC_NETWORK_IDS, ...DESTINATION_ONLY_NETWORK_IDS], 'Destination mainnet, different from the source. bitcoin = Bitcoin Mainnet: ' +
    'buys native BTC (outputAsset "BTC") delivered to the required Bitcoin `recipient` address.' + ARRIVES_ONLY),
}, strict);
const PublicSwap = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('swap'),
  network: enumOf(['base', 'solana', 'robinhood', 'arbitrum-one', 'ethereum', ...AVALANCHE] as const,
    'Swap network (real funds). Assets, protocols and runtime support are validated against the shared registries.'),
  inputAsset: Type.Union([enumOf(PUBLIC_ASSET_SYMBOLS, 'Asset spent.'), CatalogSymbol, SolanaTokenReference, CatalogTokenReference]),
  outputAsset: Type.Union([enumOf(PUBLIC_ASSET_SYMBOLS, 'Asset received.'), CatalogSymbol, SolanaTokenReference, CatalogTokenReference]),
  amount: Decimal('Exact input amount as a decimal string.'), slippageBps: Type.Optional(Slippage),
}, strict);
const PublicLending = (action: 'supply' | 'borrow' | 'repay', who: string) => Type.Object({
  version: Type.Optional(Version), action: Type.Literal(action),
  network: enumOf(PUBLIC_EVM_LENDING, 'Aave V3 network (real funds): every listed reserve of the Aave V3 Core market on base, arbitrum-one and ethereum (asset by its reserve symbol; availability checked on chain at Simulate).'),
  asset: CatalogSymbol,
  amount: Decimal('Amount as a decimal string.'),
  beneficiary: EvmAddress(who),
}, strict);
const PublicWithdraw = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('withdraw'),
  network: enumOf(PUBLIC_EVM_LENDING, 'Aave V3 network (real funds).'), asset: CatalogSymbol,
  amount: Decimal('Amount as a decimal string. The recipient is always the wallet that signs.'),
}, strict);
const PublicLiquidity = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('add_liquidity'),
  network: enumOf(['solana', 'robinhood', 'base', 'arbitrum-one', 'ethereum'] as const, 'Real funds. Orca or Meteora SOL/USDC on solana; on the catalog networks (base, arbitrum-one, ' +
    'ethereum, robinhood), Uniswap v3 on two catalog ERC-20 assets at feeTier, only when the factory pool exists.'),
  maxAmounts: Type.Record(CatalogSymbol, Decimal('Maximum deposit of this asset.'),
    { minProperties: 2, maxProperties: 2, description: 'Maximum deposit of each pool asset (limits, not amounts to spend); exactly the pool\'s two assets by symbol or whole catalog name: ' +
      'SOL and USDC on solana, or two official catalog symbols on a catalog network.' }),
  range: Type.Union([
    Type.Object({ unit: enumOf(['price', 'tick'] as const, 'price: USDC per SOL (solana only); tick: aligned tick indexes.'),
      lower: Bound, upper: Bound }, strict),
    Type.Object({ unit: Type.Literal('full', { description: 'Catalog networks: the widest usable range of the selected fee tier.' }) }, strict)]),
  feeTier: Type.Optional(Type.Union([Type.Literal(100), Type.Literal(500), Type.Literal(3000), Type.Literal(10000)],
    { description: 'Catalog networks: the Uniswap v3 fee tier in hundredths of a basis point (3000 = 0.3%). Default 3000; a missing pool is refused.' })),
  protocol: LiquidityProtocol,
  slippageBps: Type.Optional(Slippage),
}, strict);
const PublicTransfer = Type.Object({
  version: Type.Optional(Version), action: Type.Literal('transfer'),
  network: enumOf(['robinhood', 'base', 'arbitrum-one', 'ethereum', 'solana', 'bitcoin', ...AVALANCHE] as const, 'The network of this same-chain transfer (real funds). bitcoin: native BTC on ' +
    'Bitcoin Mainnet only (never WBTC or another token), to an explicit Bitcoin address, signed in the owner\'s own Bitcoin wallet. Converting BTC to an asset of another network is a bridge with sourceNetwork bitcoin, never a transfer.'),
  asset: Type.Union([Type.Literal('ETH'), Type.Literal('SOL'), Type.Literal('BTC'), CatalogSymbol], { description: 'EVM: native ETH, or a symbol or whole name of the selected network\'s ' +
    'validated official catalog. Solana: SOL, USDC, USDT or BRS, or an SPL token mint address together with decimals and tokenProgram. Bitcoin: BTC only.' }),
  amount: Decimal('Amount as a decimal string.'),
  recipient: Type.Optional(Type.Union([EvmAddress('EVM recipient.'), SolanaAddress('Solana recipient wallet address.'), BitcoinAddress], { description: 'Recipient. EVM: omit to transfer ' +
    'to the wallet that signs in the FloFi app (bound at Review). Solana and Bitcoin: required — the destination address; FloFi never substitutes the signing wallet.' })),
  decimals: Type.Optional(Type.Integer({ minimum: 0, maximum: 18, description: 'Solana SPL mint transfers only: the token\'s decimals (verified on chain).' })),
  tokenProgram: Type.Optional(enumOf(['spl-token', 'token-2022'] as const, 'Solana SPL mint transfers only: the token program (verified on chain).')),
}, strict);
const PUBLIC_BRANCHES = Object.freeze({ bridge: PublicBridge, swap: PublicSwap,
  supply: lendingBranch(PublicLending('supply', 'Account credited with the supplied position.'), SOLANA_LENDING_MEMBERS.supply),
  borrow: lendingBranch(PublicLending('borrow', 'Account whose debt the borrow creates (onBehalfOf).'), SOLANA_LENDING_MEMBERS.borrow),
  repay: lendingBranch(PublicLending('repay', 'Account whose debt is repaid (onBehalfOf).'), SOLANA_LENDING_MEMBERS.repay),
  withdraw: lendingBranch(PublicWithdraw, SOLANA_LENDING_MEMBERS.withdraw), add_liquidity: PublicLiquidity, transfer: PublicTransfer, batch_payment: BatchPayments });
type SchemaMember = { readonly required?: readonly string[]; readonly properties?: Readonly<Record<string, { readonly const?: unknown; readonly anyOf?: readonly { readonly const?: unknown }[] }>> };
/** The networks a schema member names (its `network` literal or enum). */
const memberNetworks = (member: SchemaMember): readonly unknown[] => {
  const network = member.properties?.network;
  return network ? network.anyOf ? network.anyOf.map(item => item.const) : [network.const] : [];
};
/**
 * BUILD-FLOFI-INTELLIGENCE-001: the fields a strategy of `action` must carry, read from the canonical schema branch (the public contract when the
 * action is public, else the engineering one) — the Capability API's "required parameters" are never a separate hand-written list.
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: with a `network`, the member that network selects (Aave on Base needs a beneficiary; Kamino Lend on
 * Solana needs the protocol); without one, what every member requires. A network only the engineering contract names (an engineering test
 * network such as base-sepolia) selects its member there, before intersecting, so Aave lending on it keeps its `beneficiary`.
 */
export function strategyRequiredFields(action: StrategyAction, network?: string): readonly string[] {
  const membersOf = (branch: TSchema) => (branch as { anyOf?: readonly SchemaMember[] }).anyOf ?? [branch as SchemaMember];
  const select = (members: readonly SchemaMember[]) => network === undefined ? [] : members.filter(member => memberNetworks(member).includes(network));
  const branch = (PUBLIC_BRANCHES as Readonly<Record<string, TSchema>>)[action] ?? BRANCHES[action];
  // KAN-20: a branch that is a union of objects (the EVM and the Solana Batch Payment) requires what every member requires.
  const all = membersOf(branch), engineering = select(membersOf(BRANCHES[action]));
  const selected = select(all).length ? select(all) : engineering;
  const members = selected.length ? selected : all;
  const required = members.map(member => member.required ?? []).reduce((every, next) => every.filter(field => next.includes(field)));
  return Object.freeze(required.filter(field => field !== 'action' && field !== 'version'));
}
export const PublicStrategyWorkflowSchema = Type.Object({
  version: Type.Literal(2, { description: 'Step-list workflow contract.' }),
  steps: Type.Array(Type.Union(Object.values(PUBLIC_BRANCHES)), { minItems: 1, maxItems: MAX_WORKFLOW_STEPS,
    description: 'Ordered steps, each one single-action strategy (the same objects as version 1). Executed in this order; each step starts only after the previous one is confirmed on chain.' }),
  bindings: Type.Optional(Type.Array(WorkflowBindingSchema, { minItems: 1, maxItems: 2 * (MAX_WORKFLOW_STEPS - 1),
    description: 'Optional typed dependencies: a step spends what an earlier step actually delivered (capped by its own amount). The input asset must be exactly the earlier step\'s output token. A liquidity step may bind each of its two distinct deposits.' })),
}, strict);
/** What a public client may send: a mainnet v1 strategy or v2 step list. */
export const PublicStrategyInputSchema = Type.Union([...Object.values(PUBLIC_BRANCHES), PublicStrategyWorkflowSchema],
  { description: 'A FloFi strategy (version 1, one action) or workflow (version 2, ordered steps) on mainnets (real funds): structured intent only.' });

const ajv = new Ajv({ strict: true, allErrors: true, coerceTypes: false, removeAdditional: false, useDefaults: false, ownProperties: true });
/** A schema violation as a path and a rule; never the offending value. */
export type SchemaIssue = { readonly path: string; readonly rule: string };
// An unexpected key is named only when it looks like a plain field name, so a secret pasted as a key is never echoed.
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
function issueOf(error: ErrorObject): SchemaIssue {
  // `additionalProperty` comes from the input (named only when it looks like a field); `missingProperty` comes from the schema.
  const key = error.keyword === 'additionalProperties' ? (error.params as { additionalProperty?: unknown }).additionalProperty
    : error.keyword === 'required' ? (error.params as { missingProperty?: unknown }).missingProperty : undefined;
  return { path: (error.instancePath || '') + (typeof key === 'string' && FIELD_NAME.test(key) ? `/${key}` : '') || '/', rule: error.keyword };
}
const unique = (issues: readonly SchemaIssue[]) => [...new Map(issues.map(i => [`${i.path}\0${i.rule}`, i])).values()];
/**
 * One compiled validator per schema object, shared by the facade and the MCP tool adapters. BUILD-FLOFI-PERFORMANCE-001: compiled on its first
 * check and kept, not when this module loads (every page and function that imports the strategy facade paid every branch's code generation
 * on its cold start). Same Ajv instance, options and schema, so what it accepts and reports is unchanged. A schema Ajv refuses fails closed
 * at every check, as an import failure did: its compile error is kept per schema object (not per caller: the MCP adapters build their own
 * `compileSchema` on every request) and rethrown, because Ajv caches a schema before checking it and compiling it again could succeed.
 * strategy-spec-validators.test.ts and mcp/tool-schemas.test.ts compile every one.
 */
const compiledSchemas = new WeakMap<TSchema, ValidateFunction | Error>();
export function compileSchema<T>(schema: TSchema): { readonly check: (value: unknown) => value is T; readonly issues: (value: unknown) => readonly SchemaIssue[] } {
  const validator = (): ValidateFunction<T> => {
    let compiled = compiledSchemas.get(schema);
    if (compiled === undefined) {
      try { compiled = ajv.compile<T>(schema); } catch (error) { compiled = error instanceof Error ? error : new Error(String(error)); }
      compiledSchemas.set(schema, compiled);
    }
    if (compiled instanceof Error) throw compiled;
    return compiled as ValidateFunction<T>;
  };
  return { check: (value): value is T => validator()(value),
    issues: value => { const validate = validator(); return validate(value) ? [] : unique((validate.errors ?? []).map(issueOf)); } };
}
const union = compileSchema<StrategySpec>(StrategySpecSchema);
const inputUnion = compileSchema<StrategyInput>(StrategyInputSchema);
const branches = Object.fromEntries(Object.entries(BRANCHES).map(([action, schema]) => [action, compileSchema<StrategySpec>(schema)])) as
  Readonly<Record<StrategyAction, ReturnType<typeof compileSchema<StrategySpec>>>>;
/**
 * KAN-20: a Batch Payment is reported against the one member its network names (Solana, Bitcoin, else the EVM one), never against both: the union would add the
 * other member's errors and its `anyOf`, so an EVM batch keeps exactly its own issues and a Solana batch gets only the Solana member's.
 */
const batchPaymentMembers = { evm: compileSchema<StrategySpec>(BatchPayment), solana: compileSchema<StrategySpec>(SolanaBatchPayment),
  bitcoin: compileSchema<StrategySpec>(BitcoinBatchPayment) } as const;
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: likewise a lending action is reported against the Solana lending member on `solana` — or when it names a
 * `protocol` and no network, or a network that is not an Aave one (a protocol is only a Solana lending field) — else against the Aave one.
 */
const lendingMembers = Object.fromEntries((['supply', 'borrow', 'repay', 'withdraw'] as const).map(action => [action,
  { evm: compileSchema<StrategySpec>(AAVE_MEMBERS[action]), solana: compileSchema<StrategySpec>(SOLANA_LENDING_MEMBERS[action]) }])) as
  Readonly<Record<'supply' | 'borrow' | 'repay' | 'withdraw', { readonly evm: ReturnType<typeof compileSchema<StrategySpec>>; readonly solana: ReturnType<typeof compileSchema<StrategySpec>> }>>;
export const isStrategySpec = union.check;
/** Every violation of a strategy spec, reported against its own action's schema (not the whole union). */
export function strategySpecIssues(value: unknown): readonly SchemaIssue[] {
  if (union.check(value)) return [];
  const action = value && typeof value === 'object' && !Array.isArray(value) ? (value as { action?: unknown }).action : undefined;
  if (typeof action !== 'string' || !Object.hasOwn(branches, action)) return [{ path: '/action', rule: 'enum' }];
  if (action === 'batch_payment') { const { network } = value as { network?: unknown }; return batchPaymentMembers[network === 'solana' || network === 'bitcoin' ? network : 'evm'].issues(value); }
  if (action === 'supply' || action === 'borrow' || action === 'repay' || action === 'withdraw') {
    const { network } = value as { network?: unknown }, protocol = Object.hasOwn(value as object, 'protocol');
    const aave = memberNetworks(AAVE_MEMBERS[action] as SchemaMember).includes(network);
    return lendingMembers[action][network === 'solana' || protocol && !aave ? 'solana' : 'evm'].issues(value);
  }
  return branches[action as StrategyAction].issues(value);
}

export const isStrategyInput = inputUnion.check;
/** Every violation of a v1 strategy or a v2 workflow; a step is reported against its own action's schema at `/steps/<i>`. */
export function strategyInputIssues(value: unknown): readonly SchemaIssue[] {
  if (inputUnion.check(value)) return [];
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as { version?: unknown; steps?: unknown } : null;
  if (record?.version !== 2) return strategySpecIssues(value);
  const extra = Object.keys(record).filter(k => k !== 'version' && k !== 'steps' && k !== 'bindings');
  if (extra.length) return [{ path: '/', rule: 'additionalProperties' }];
  if (!Array.isArray(record.steps)) return [{ path: '/steps', rule: 'type' }];
  if (record.steps.length < 1 || record.steps.length > MAX_WORKFLOW_STEPS) return [{ path: '/steps', rule: record.steps.length < 1 ? 'minItems' : 'maxItems' }];
  const steps = record.steps.flatMap((step, i) => strategySpecIssues(step).map(issue => ({ path: `/steps/${i}` + (issue.path === '/' ? '' : issue.path), rule: issue.rule })));
  const raw = (record as { bindings?: unknown }).bindings;
  if (raw === undefined) return steps;
  if (!Array.isArray(raw)) return [...steps, { path: '/bindings', rule: 'type' }];
  if (raw.length < 1 || raw.length > 2 * (MAX_WORKFLOW_STEPS - 1)) return [...steps, { path: '/bindings', rule: raw.length < 1 ? 'minItems' : 'maxItems' }];
  return [...steps, ...raw.flatMap((b, i) => bindingIssues(b).map(issue => ({ path: `/bindings/${i}` + (issue.path === '/' ? '' : issue.path), rule: issue.rule })))];
}
const binding = compileSchema<Static<typeof WorkflowBindingSchema>>(WorkflowBindingSchema);
const bindingIssues = (value: unknown): readonly SchemaIssue[] => binding.issues(value);

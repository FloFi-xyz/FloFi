# Adding an EVM network

For FloFi developers. A new EVM mainnet needs one profile, the adapters that are really its own, and certified rows for what it can run. Names, coin, prices, fees, reserves and reads follow from the profile. What does not follow is written below, list by list.
Solana and Bitcoin keep their own runtimes and do not use this guide.

## Four questions, four places

| Question | Where it is answered | What it gives |
| --- | --- | --- |
| Who is the network? | `EVM_NETWORKS` in `packages/action-registry/src/evm-network-profiles.ts` | name, coin, price, fees, reserve, public RPC, pinned assets |
| What can FloFi run there? | `packages/action-registry/src/execution-capabilities.ts`, read by `networkCapabilities` and `networkExecutes` | one certified row for each action and adapter |
| Is it switched on? | the deployment's gates, through `server/catalog-networks.ts` | off unless the variable says so |
| What may a wallet or provider do? | the explicit lists below | signing, delegation, paymaster, sponsorship, fees |

**A profile grants nothing.** A registered network with no certified row has no action, no menu entry and no signature. A provider's quote is not proof of support either.

## Steps

Paths are relative to `apps/reference-dapp/src` unless they begin with a root folder.

1. **Coin.** Add the chain to `EVM_NATIVE_NETWORKS` (`packages/workflow-contracts/src/evm-native.ts`): symbol, decimals, SLIP-44 number and the verified wrapped contract. The symbol is also the coin's `nativeId` in the workflow, so it cannot change later without changing hashes.
2. **Chain record.** `packages/action-registry/src/<network>-chain.ts`: chain constants, transfer profile and pinned base assets, with the official source.
3. **Profile.** Add the key to `EVM_NETWORK_KEYS` and its row to `PROFILES`. The compiler then asks for every `Record<EvmNetworkKey, …>` that needs a row.
4. **Token list.** `packages/action-registry/src/<network>-token-list.ts` with its parser, its row in `TOKEN_LIST_NETWORKS` and the logo hosts it may use in `asset-logo-rules.ts`. Without the row, the app refuses the catalog the server read (`ASSET_CATALOG_INVALID`) and offers only the pinned assets.
5. **Runtime.** `server/<network>-mainnet.ts` calls `createEvmCatalogRuntime(profile, { tokenList, parse, userAgent })`, and `server/catalog-networks.ts` gets one row. Reads, chain check, pacing, catalog cache and both gates come with it.
6. **Presentation.** Its row in `domain/network-registry.ts`: mark, Copilot id and the words that name it. Until then it has a monogram and no message reaches it.
7. **Protocols.** For each one: the deployment record with code hashes, the adapter only if the protocol is new, and its row in `execution-capabilities.ts`.
8. **Lists.** Run `network-onboarding.test.ts`. It goes through the lists marked ✓ below and fails with the file's name for each one the network is not in. Decide each, or declare the exception with its reason. The others in the table have to be read by hand.
9. **Proof.** The certification criteria below.

## A network that is not released yet

Avalanche C-Chain is registered only when `NEXT_PUBLIC_FLOFI_AVALANCHE=on` (`packages/workflow-contracts/src/network-offer.ts`). Without it no registry has a row for it, so menus, schemas, chat and hashes are the ones of before (`avalanche-off.test.ts`). `whereAvalanche(…)` adds
a row to a list only in that build. The matrix below is the default build's. With the switch on, the network adds the rows of [its build record](../builds/BUILD-FLOFI-AVALANCHE-001.md), and `avalanche-network.test.ts` says which explicit lists it is in.

Three things it taught:

- **A node without `eth_simulateV1`** cannot prove a pool deposit, a grouped payment or a bridge that starts there. Ask for the method before certifying those.
- **A fee charged on the gas limit.** Avalanche charges at least half of the limit, so a margin of 200% or more costs real money.
- **A coin that is not ether.** Sentences that say ETH go through `inCoinOf(chain, text)` (`domain/coin-words.ts`).

## Example profile

This is the network the tests use (`test-utils/synthetic-network.ts`). It does not exist and is never published.

```ts
{ key: 'synthetic', name: 'Synthetic Chain', aliases: ['Synthetic Mainnet'],
  chain: 'eip155:990099', chainId: 990099, chainHex: '0xf1b93', environment: 'MAINNET',
  native: { symbol: 'SYN', name: 'Synthetic', decimals: 12, slip44: 990099 },   // not ether, not 18 decimals
  wrappedNative: '0xabab…',                                                     // null when none is verified
  pricing: { feed: null, coinGecko: { platform: 'synthetic', native: 'synthetic' } }, // no feed: no dollar value
  rpc: { endpoint: 'https://rpc.synthetic.example', configuration: 'SYNTHETIC', alchemy: null },
  explorer: 'https://explorer.synthetic.example', officialSource: 'https://docs.synthetic.example/network',
  fees: { model: 'L1', reserve: 5_000_000_000n },                               // null: no Max is offered
  confirmations: 12, assets: SYNTHETIC_BASE_ASSETS }
```

A wrong or unknown field is refused by name (`EVM_NETWORK_PROFILE_INVALID:<field>`), and so is a URL with the usual shape of a private endpoint: an address, a port, an internal name, a user, a query or a long opaque part. That check does not catch everything, so the review of the profile still has to. The registry refuses a repeated key, chain, name or setting, and one symbol for two different coins.

- **Indexer.** `alchemy: null` means nobody lists the wallet's other tokens or its history there: both say so, and nothing is asked.
- **Price.** `feed` is one of the feeds FloFi reads (`DISPLAY_PRICE_ASSETS` in `domain/price-assets.ts`). A coin without one shows "unknown" and is never priced as another. A new feed is a separate change, with its own source.
- **Fees.** `L1`, `OP_STACK` (posting is charged beside the gas) or `NITRO` (inside it). Another kind of network needs a new value and its own estimate.

## Settings of a deployment

`<NAME>` is the profile's `rpc.configuration`. No key, private endpoint or credential goes in a profile.

| Variable | Effect |
| --- | --- |
| `GRYLOO_<NAME>_MAINNET=live` | catalog, quotes, simulation and Review |
| `GRYLOO_<NAME>_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` | the owner can also sign and send |
| `GRYLOO_<NAME>_RPC_URL` | the deployment's own HTTPS endpoint |
| `GRYLOO_<NAME>_FALLBACK_RPC_URLS` | other endpoints of the same chain |
| `GRYLOO_<NAME>_JOURNAL` | where the in-process journal is kept |
| `GRYLOO_ALCHEMY_API_KEY` | also serves it when the profile names Alchemy's subdomain |

## Lists that are decided one by one

They grant something, name a provider's own id, or have an order that is part of a public schema, so they do not follow from the profile.

| List | File | |
| --- | --- | --- |
| FloFi Wallet's networks | `wallet/flofi-signing.ts` | ✓ |
| Its flow names and cancellation gas; its networks in the summary before a signature | `wallet/flofi-signing.ts`; `server/managed-signing.ts` | |
| EIP-7702 authorizations in the mobile app | `wallet-app/protocol.ts` | ✓ |
| Networks given to Privy; networks a wallet can be switched to | `accounts/privy-client.tsx`; `wallet/evm-networks.ts` | ✓ |
| Automation wallet; older delegation | `delegation/automation-wallet.ts`; `delegation/profiles.ts` | ✓ |
| Networks without MetaMask's delegation framework | `delegation/capabilities.ts` | |
| One confirmation for a group | `user-funded/config.ts` | ✓ |
| Fees in tokens; Circle; sponsorship | `gas-abstraction/mechanism.ts`; `gas-abstraction/config.ts`; `gas-sponsorship/config.ts` | ✓ |
| FloFi's fee | `platform-fee/integrated-leg.ts` | ✓ |
| FloFi's fee inside a swap | `server/public-testnet-service.ts`; `server/guardian-prepare-build.ts` | |
| Swap and universal router networks | `packages/workflow-contracts/src/catalog-swap.ts` and `universal-router-networks.ts` | ✓ |
| Bridge provider ids | `server/universal-router/` (one adapter for each provider) | |
| Token list | `packages/action-registry/src/token-list-networks.ts` | ✓ |
| Market data ids: CoinGecko onchain and DEX Screener; market orders | `domain/onchain-market.ts`; `domain/dexscreener-market.ts`; `domain/market-execution.ts` | ✓ |
| Strategy networks; market and yield networks | `engine/strategy-spec.ts` (`NETWORK_IDS`); `automations/trigger.ts`; `domain/yield-chat.ts` | ✓ |
| The networks of each action in the public schemas | `engine/strategy-spec.ts`; `automations/definition.ts` and `binding.ts` | |

## Capability matrix

Made from the code. `network-capability-matrix.test.ts` fails when this table and the code differ. It says what is implemented, not what a deployment has switched on. Rows marked EVM read lists that only name EVM networks; Solana and Bitcoin have their own.

<!-- matrix:start -->
| Action · adapter | Ethereum | Base | Arbitrum One | Robinhood Chain | Solana | Bitcoin |
| --- | --- | --- | --- | --- | --- | --- |
| `asset.bridge` · flofi.router | yes | yes | yes | yes | – | – |
| `asset.bridge` · flofi.router.universal | yes | yes | yes | yes | yes | yes |
| `asset.liquidity.concentrated` · meteora.dlmm-mainnet-liquidity | – | – | – | – | yes | – |
| `asset.liquidity.concentrated` · orca.whirlpools-mainnet-liquidity | – | – | – | – | yes | – |
| `asset.liquidity.concentrated` · uniswap.v3 | yes | yes | yes | yes | – | – |
| `asset.swap.exact-input` · jupiter.swap-v2 | – | – | – | – | yes | – |
| `asset.swap.exact-input` · uniswap.v3 | yes | yes | yes | yes | – | – |
| `asset.swap.exact-input` · weth9.wrap | yes | yes | yes | yes | – | – |
| `asset.transfer.batch` · bitcoin.batch-payment | – | – | – | – | – | yes |
| `asset.transfer.batch` · evm.batch-payment | yes | yes | yes | yes | – | – |
| `asset.transfer.batch` · solana.batch-payment | – | – | – | – | yes | – |
| `asset.transfer` · bitcoin.p2wpkh-transfer | – | – | – | – | – | yes |
| `asset.transfer` · evm.native-transfer | yes | yes | yes | yes | – | – |
| `asset.transfer` · evm.token-transfer | yes | yes | yes | yes | – | – |
| `asset.transfer` · solana.spl-transfer | – | – | – | – | yes | – |
| `asset.transfer` · solana.system-transfer | – | – | – | – | yes | – |
| `borrow` · aave-v3 | yes | yes | yes | – | – | – |
| `borrow` · jupiter.lend | – | – | – | – | yes | – |
| `borrow` · kamino.klend | – | – | – | – | yes | – |
| `perp.position.close` · jupiter.perps | – | – | – | – | yes | – |
| `perp.position.open` · jupiter.perps | – | – | – | – | yes | – |
| `repay` · aave-v3 | yes | yes | yes | – | – | – |
| `repay` · jupiter.lend | – | – | – | – | yes | – |
| `repay` · kamino.klend | – | – | – | – | yes | – |
| `supply` · aave-v3 | yes | yes | yes | – | – | – |
| `supply` · jupiter.lend | – | – | – | – | yes | – |
| `supply` · kamino.klend | – | – | – | – | yes | – |
| `withdraw` · aave-v3 | yes | yes | yes | – | – | – |
| `withdraw` · jupiter.lend | – | – | – | – | yes | – |
| `withdraw` · kamino.klend | – | – | – | – | yes | – |

| Wallet or provider | Ethereum | Base | Arbitrum One | Robinhood Chain | Solana | Bitcoin |
| --- | --- | --- | --- | --- | --- | --- |
| FloFi Wallet signs (EVM) | yes | yes | yes | yes | – | – |
| One confirmation for a group of steps | yes | yes | yes | yes | yes | – |
| Automation wallet (EVM; ADR-0012, off by default) | yes | yes | yes | – | – | – |
| Fee in USDC through Circle | yes | yes | yes | – | – | – |
| Fee in a token by any mechanism | yes | yes | yes | yes | yes | – |
| Sponsorship (EVM) | yes | yes | yes | yes | – | – |
| FloFi fee inside the transaction | yes | yes | yes | yes | yes | – |
<!-- matrix:end -->

## Verifying a deployment

Read-only, with public endpoints and no signature.

1. `eth_chainId` of the public RPC equals the profile's. Two independent official sources give the same number.
2. Wrapped coin: the router's `WETH9()` returns it (`scripts/verify-native-eth.mjs`).
3. Each protocol contract: address from the protocol's own deployment list, runtime code hash pinned, and the factory, router and quoter point at each other.
4. Each pinned token: code present, `decimals()` and `symbol()` as recorded, and an issuer's page for a stablecoin.
5. Fees: one real receipt read back, to confirm the fee model.

## Certification criteria

A network is ready to be proposed when all of these are true. The owner decides to switch it on.

- Profile, coin and chain record are validated, and the literal parity test of the other networks did not change.
- An RPC of another chain is refused (`WRONG_PROVIDER_CHAIN`), and so is a wrong contract, recipient or amount.
- For each action: author, quote, simulate, Review, authorize, execute, reconcile, recover and evidence, on a closed fork or loopback.
- A lost response, a repeated request and a reorganization neither send twice nor report success.
- A missing price, gas price, balance or catalog reads as unknown, never as zero or as ETH.
- Chat, Canvas, MCP and Telegram offer the same actions, in Portuguese and English.
- Every explicit list was decided. CircleCI is green. A small real transaction by the owner is recorded apart from CI.

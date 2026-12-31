# BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001

Base `19e8b78d` (main after [#413](https://github.com/FloFi-xyz/FloFi/pull/413), certified). Adding an EVM network used to mean finding every module that listed the four current ones or assumed ether. It now means one
profile, the network's real adapters and its certified rows. No new network, protocol, dependency, migration, variable or permission, and no change to screens or texts. Paths are relative to
`apps/reference-dapp/src` unless they begin with a root folder. The guide for developers is [NETWORK-ONBOARDING.md](../engineering/NETWORK-ONBOARDING.md).

## P01 · One profile for each network

- `packages/workflow-contracts/src/evm-native.ts`: the coin of each EVM network, with its decimals, SLIP-44 number and wrapped contract. A chain that is not there has no coin. It used to be given ETH.
- `packages/action-registry/src/evm-network-profiles.ts`: `EVM_NETWORKS`, a validated and frozen profile for Ethereum, Base, Arbitrum One and Robinhood Chain. A wrong field, an unknown field or a URL that looks as if it carried a key is refused.
- `packages/action-registry/src/network-capabilities.ts`: the certified rows read by network. The Action Registry is still the only record of what FloFi can run.
- `domain/network-registry.ts` keeps how a network is shown and named, and takes the rest from the profile.

Keys, names, aliases, contracts, variables and gates are the same.

## P02 · One runtime

- `createEvmCatalogRuntime` takes the profile. `server/catalog-networks.ts` has one short row for each network, and the cloud gates read it.
- `server/evm-rpc-configuration.ts` finds a deployment's own endpoint. **Defect found:** the Universal Router, the certified Router and Aave each ended their list of chains in Arbitrum's setting, so a chain missing from it would have been read through
  Arbitrum's endpoint. It is refused now. None of today's networks was affected, and the chain check would have caught the first answer.
- The official catalog loaders were written four times (chat, Canvas, MCP, automations). They are one.
- `managedEvmNetwork` follows FloFi Wallet's own list, no longer the list of catalogs, so a new catalog network cannot be signed or broadcast for by accident.

## P03 · The coin is not always ether

Prices, fees, reserves, available balance, plans, terms, reservations and native amounts take the coin of their own network.

- The price of a coin is looked up by the coin. A funding plan used the first priced EVM coin as the price of all of them, and the portfolio kept one quote for every EVM coin.
- Two coins are the same only when their SLIP-44 number is. Symbols and decimals decide nothing.
- With no feed, the dollar value is unknown and the total says so. With no reserve in the profile, no Max is offered.
- A fee estimate over several networks adds amounts only of the same coin.
- What FloFi Wallet shows before a signature names the coin of that network.

Fees, reserves, limits and financial policy have the same values.

## P04 · Shared capabilities

Chat, Canvas, Portfolio, funding, Market Insights, automations, Guardian, MCP, Telegram and execution read names, networks, prices, confirmations, fee models and pinned assets from the profile. The lists that grant something stay written out: FloFi
Wallet, Privy, delegation, paymaster, gasless, sponsorship and FloFi's fee. So do those whose order is part of a public schema.

One of them got safer: the list of mainnets that delegation refuses by default is now every mainnet in the registry. A new one missing from the old list would have been treated as a test network.

## Before and after

| Point | Before | After |
| --- | --- | --- |
| Coin of an EVM network | `'ETH'` and 18 written in the nodes, compiler, reconciler, services and screens | `evm-native.ts` |
| Wrapped contract | 2 tables | `evm-native.ts` |
| Fee reserve, confirmations, fee model | 1, 3 and 6 tables | the profile |
| Deployment endpoint of a chain | 3 ladders and 2 tables | `evmRpcOverride` and the profile |
| Loaders of the official catalogs | 4 copies | `authoringCatalogLoaders` |
| Alchemy subdomain | 3 tables | the profile |
| CoinGecko platform; price anchors | 2 tables | the profile |
| Names for display | 5 tables | the profile |
| Swap flows of the catalog networks | 3 lists | the row in `CATALOG_NETWORKS` |
| Gates of the catalog flows | 15 flow names compared one by one | the row in `CATALOG_NETWORKS` |

## P05 · Evidence

- **Parity, before and after.** A dump of about 1 MB was taken from the untouched base: identities, lookups, reserves, a grid of prices and fees, flows by environment, nodes as JSON, contracts and capabilities. Compared again at the end, the only differences are the
  two new functions in each catalog row and the coin of Bitcoin and Solana Devnet in one helper, which used to answer ETH. No product path was found that reached that answer.
- **Literal parity.** `packages/action-registry/test/evm-network-profiles.test.ts` has the four profiles written by hand. `packages/workflow-contracts/test/evm-native.test.ts` has the JSON of the native asset, byte for byte, so stored and signed workflows keep their hash.
- **A fifth network, only in tests.** `network-onboarding.test.ts` registers a network whose coin has 12 decimals and is not ether, with no other change. Identity, coin, fee, reserve, assets and reads are right. It has no action, menu, signature or paymaster, and an RPC of another chain is refused.
- **Lists.** The same test goes through 21 explicit lists and names the file when a network is missing from one. The guide says which lists it cannot check.
- **Matrix.** `network-capability-matrix.test.ts` compares the document's table with the code.

## Checks run before the pull request

- Typecheck, lint, schema exports, and all 2,361 unit tests of the packages.
- The unit tests of the app that import a changed module (about 480 files of 1,222). The network was closed: only loopback existed.
- Two existing tests changed. `domain/arbitrum-core.test.ts` read the network's chain facts from a field that only two networks had: the same facts are checked in the profile, where they moved. `server/ethereum-sepolia-transfer.test.ts` built a send on an unregistered chain, which is now refused when the node is made: it checks that, and hands the service a draft moved to that chain, which the service still refuses with the same code.
- Left to CircleCI: the browser and fork suites, and most PostgreSQL ones. No live-model acceptance was made.
- The first pipeline found three things the local selection had missed, all corrected here: that test; `platform/approval-workflow-results.ts` importing the server's network table, which the platform may not do; and the network table taking each swap runtime from an object, not from the module's export that two PostgreSQL suites replace with a double's code pins. The deployed pins were never affected. The 16 PostgreSQL files around the change then passed on a disposable local database.

## Review

One round, twelve reviewers: workflow, security, protocol integrations, wallet execution, swap, transfers, bridge, lending, liquidity, MCP, automations and fees. Chat, frontend, data and infrastructure were left out, because no text, screen, stored record or pipeline changed. Each finding was checked against the code before anything changed.

- **Fixed, a regression of this build:** the Review of a send, in an older draft that starts with a template step, would have shown "base units" for ETH. It has a test now.
- **Fixed, for a fifth network only:** the shared quote of the portfolio, amounts written with 18 decimals and read with the coin's own, the coin in the evidence of a fee, activity and token discovery without an indexer, private endpoints accepted in a profile, and a guide that did not name the token list and said the test covered every list.
- **Not changed, already on main and outside this scope.** They are for the owner to decide:
  1. `backend/flows.ts` accepts only type 2 transactions for `managed-wallet-evm` `broadcast`, while a FloFi Wallet's first batch is a type 4. Where the web tier uses the cloud API, that broadcast would be refused after the owner signed. Read in the code, not reproduced on a deployment.
  2. The authoring catalogs do not check whether the deployment is hosted before they accept a network's loopback harness variable. It reads only, and it needs that variable to be set in production.
  3. On Base, cancelling an operation from a FloFi Wallet shows "Max network cost" without the "before the L1 data fee" the other lines carry (`server/managed-signing.ts`).

## What a real network still needs

A profile alone brings identity and reads. Still separate work, each with its own proof: the token list and its parser, the protocol deployments with code hashes, certified rows, bridge provider ids, a price feed when the coin has none, a fee estimate when
it is not one of the three known models, its mark and words in Portuguese and English, and each explicit list.

## Avalanche, when it is asked for

Not started here. The order would be:

1. Coin AVAX, 18 decimals, its SLIP-44 number and wrapped contract, checked against official sources. A coin with ether's decimals is still another coin.
2. A price feed for AVAX. FloFi reads ETH, SOL, USDC and USDT today, so without it every amount in AVAX has no dollar value.
3. The fee model. It does not post to Ethereum, so `L1` is the candidate; a real receipt must confirm it.
4. Chain record, profile and runtime. Reads only, with both gates off.
5. Transfers first, then swap, bridge and lending, one certified row at a time.
6. Each explicit list decided by the owner, then the certification criteria of the guide.

## Limits and what was not done

- The labels of the send form (`components/robinhood-transfer-panel.tsx`) and one sentence of its simulation still say ETH. They are keys of the PT/EN catalogs, so a network with another coin needs its own strings there before sends are offered on it.
- Some texts say ETH on purpose, because they belong to features that exist only on networks that use it (Circle's paymaster, first use of a FloFi Wallet address, the certified Router pairs). They must be reviewed if such a feature reaches a network with another coin.
- Adapters fixed to one chain keep its values: the Across and cross-chain liquidity artifacts, the lending composition and the local fork.
- `nativeId` is the coin's symbol. Changing a symbol later changes hashes.
- Seen and left as they are, because fixing them would change what people see: `components/canvas-automation.tsx` has a mistyped Solana chain id, `domain/workflow-steps.ts` does not name Ethereum, and the channels' label table lacks Robinhood Chain.
- No funds, signature, load test or paid provider was used. Nothing was read from a live network for this build.

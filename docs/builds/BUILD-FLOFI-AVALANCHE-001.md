# BUILD-FLOFI-AVALANCHE-001

Base `0a6173ca` (main after [#420](https://github.com/FloFi-xyz/FloFi/pull/420), 24 of 24 statuses green). Avalanche C-Chain on the profiles of #414, and three public documents.
No new dependency, provider, paid service, table, migration, signing authority or fee. Paths are relative to `apps/reference-dapp/src` unless they begin with a root folder.

**Nothing is active.** The network is registered only when `NEXT_PUBLIC_FLOFI_AVALANCHE=on`. A default build has it in no menu, schema, flow or chat grammar, and every hash and list of the other networks is the one of before (`avalanche-off.test.ts`; no existing expectation was changed for it).

| Evidence | What it proves |
| --- | --- |
| **Local** (chain doubles, loopback, closed replay) | the code does what it says. MOCKED |
| **Read-only, mainnet, 2027-01-01** (public endpoints) | the contracts, decimals, pools, fees and Relay quotes named below are real |
| **Pending** | a transaction signed by an owner, a keyed endpoint, a real wallet extension, a live model. None was made |

## What can run

| Action | Path | State | Why |
| --- | --- | --- | --- |
| Send AVAX and ERC-20 tokens | the transfer service | ready to activate | Local lifecycle, lost answer, wrong chain, wrong owner |
| Swap, AVAX included | Uniswap v3, SwapRouter02 | ready to activate | Four pools of AVAX/USDC read. Exact approval, minimum and recovery tested |
| AVAX ⇄ WAVAX | the wrapped contract | ready to activate | the swap flow's own conversion |
| Supply, borrow, repay, withdraw | Aave V3, 18 reserves | ready to activate | USDC and USDt give **no borrowing power** there (LTV 0). Six reserves are frozen and refuse a deposit |
| Bridge **to** Avalanche, in USDC | Relay, from Arbitrum, Base, Ethereum, Robinhood Chain and Solana | ready to activate | Real quotes read. Minimum, refund and lost answer tested. Delivery is proved on chain |
| Bridge **to** Avalanche, in AVAX or another asset | – | off | Relay does not bridge AVAX, and FloFi could not prove its arrival on a node without traces |
| Bridge **from** Avalanche | – | off | `eth_simulateV1` is missing, and Relay's own route leaves through a contract FloFi does not verify |
| Liquidity; one payment to many | – | off | both are simulated with `eth_simulateV1` |
| Automations, Guardians, yield search, token research | – | off | not asked for, and not certified |

| Wallet | Avalanche | Why |
| --- | --- | --- |
| MetaMask and the other injected EVM wallets | yes | FloFi asks them to add or change to chain `0xa86a`, and each transaction carries it. Tested with doubles, not with a real extension |
| Ledger through one of them | as that wallet allows | not tested |
| FloFi Wallet (Privy) | no | signing there, and its authority contract, are not proved. It is told so before the first step, and is never filled in as what receives a bridge there |
| One confirmation for several steps, fee in a token, sponsorship, automation wallet, delegation | no | each is a list of its own; none was widened |
| FloFi's fee | not collected | its contract and policy do not name the network. None is announced or held back either |

Composition works as on the other networks: swap → bridge to Avalanche → supply is one workflow, and the deposit waits for the proved delivery. No time, pause, click or question was added.

## Decisions worth reading

- **AVAX is AVAX.** Amounts, reserve for fees (0.05), Max, Review, receipts and both languages say AVAX. A text written for ether goes through `domain/coin-words.ts`. Its price is Chainlink's AVAX/USD on Base, from the source FloFi already has. Without that feed the value is "unavailable".
- **Fees.** The chain charges at least half of the gas limit (45 receipts read). FloFi's margin is 150%, under the 200% at which the margin would cost money.
- **One implementation upgrade.** Aave's pool on Avalanche changed since the address book's snapshot. The new address, its revision (12) and the executor are recorded in `packages/action-registry/src/aave-v3-testnet.ts`. Another upgrade is refused until it is reviewed.
- **A bridge waits for the network's gates.** Money never arrives where the deployment does not let its owner move it. They are asked at discovery, handoff, Review, preparation and when the transaction leaves.
- **Said before signing.** Using the USDC that arrives needs AVAX, which FloFi cannot bring. A deposit of USDC or USDt there is no collateral. Each is a warning in its Review.
- **Rules and Guardians do not see the network.** It is dropped from what they read, so it is in no total or alert of theirs. The wallet is still read there with the other networks, so its public address reaches that network's endpoint.
- **Recovery.** Blocks take about 1.4 seconds (read 2027-01-01), so the search for a lost Aave answer goes on from where it stopped, as on Arbitrum. Public nodes answered for state 5,000 blocks old. A dedicated endpoint should too.

## Turning it on, and off

Values are the same in Vercel web, `flofi-api` and `flofi-worker`. Full table: [ENVIRONMENT.md §4a](../deploy/ENVIRONMENT.md).

| Step | Variable | Approval |
| --- | --- | --- |
| 1 | `GRYLOO_AVALANCHE_RPC_URL` (a keyed endpoint) | owner: credential. The public one works and is rate limited |
| 2 | `NEXT_PUBLIC_FLOFI_AVALANCHE=on`: API and worker first, then a new web build | owner |
| 3 | `AVAX=0xE70f2D34Fd04046aaEC26a198A35dD8F2dF5cd92` added to `FLOFI_AUTOMATION_CHAINLINK_FEEDS` | owner |
| 4 | `GRYLOO_AVALANCHE_MAINNET=live`: reads, quotes, Simulate, Review | owner |
| 5 | `GRYLOO_AVALANCHE_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`: signing | **owner, real funds** |

After step 5, one small transaction of each kind by the owner, recorded apart from CI: send, swap, supply and withdraw, then a bridge.

**Off:** close step 5 first and wait until no Avalanche run is open: steps 4 and 2 are what reads and reconciles them. Then close step 4. **That is off: keep step 2 on for good once anybody used the network.** Without it a finished bridge to Avalanche can no longer be opened, and one on its way would be given up by the worker. Before any code older than this build runs again, take the AVAX feed out (it refuses a list that has it) and make sure no run is open.

## Reviews

Sixteen read-only reviewers, one round. What they found and the code confirmed is fixed and, where it could be, tested. The ones that mattered most:

- a default build listed Avalanche in the Canvas's bridge menus;
- a bridge signed by, or received in, a FloFi Wallet could leave USDC where that wallet cannot sign;
- the model was not told that swaps there and bridges to it exist;
- an AVAX feed set before the registration would have disabled every automation;
- Guardians still followed a loan on Avalanche;
- a payment held back a FloFi fee nobody collects;
- removing the registration would make past bridges unreadable, so the way off changed.

Left as it is, because it belongs to every network: a deposit that is no collateral cannot be withdrawn while the account's health factor is under 2 (`packages/reference-compiler/src/withdraw.ts`).

## Documents

- **README.** States three things apart: in the public beta, implemented and off, not supported. Meteora, automation wallets, scheduled Solana payments, Relay v3, cross-network funding and the Guardian types were missing.
- **News.** "Meet FloFi Guardians" / "Conheça os Guardians da FloFi". An article can now have links to the product at its end.
- **FloFi for Developers.** Availability is four short rows in place of a paragraph. Avalanche is named as not active. No API, scope, SDK or webhook changed.

| | Desktop | Phone |
| --- | --- | --- |
| Article | [image](evidence/avalanche-001/article-pt-desktop.png) | [image](evidence/avalanche-001/article-pt-mobile.png) |
| Developers | [image](evidence/avalanche-001/developers-en-desktop.png) | [image](evidence/avalanche-001/developers-en-mobile.png) |
| News | [image](evidence/avalanche-001/news-en-desktop.png) | [image](evidence/avalanche-001/news-en-mobile.png) |

## Limits

- **CI runs the default build.** The new suites register the network for themselves. The app's existing unit suites were also run once, locally, with it registered: 20,378 passed and 112 failed. Three groups were defects and were fixed: batch payments offered the network, chat examples
  carried an import they may not, and the FloFi Wallet pages loaded the registry. The rest compare a list, a count or a generated document with the default build's. They are to be updated when the network becomes part of it: among them `openapi.json` and the capability matrices.
- **Run locally on the default build:** 22,934 unit tests, after the last fix of two that had failed, 78 PostgreSQL tests of what holds money back, and the browser tests of the public pages. The schema export, forks and the other browser and database suites are CircleCI's.
- **No logo** at the time. BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001 added the mark.
- **The chat's tools grow by about 160 characters** when it is on, over the ceiling a test sets for the default build. BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001 measured 340 in the instructions, set the ceiling for a build that has the network, and made the whole unit suite pass with it on.
- **A tip of zero.** The nodes suggested 150 wei. If one answers 0, a swap or a send is refused, as on Ethereum.
- **Uniswap positions on Avalanche are not read.** Asked about them, FloFi says so.
- The Alchemy subdomain for history (`avax-mainnet`) was not checked with a key. Without it, tokens outside the catalog and history say they are not read.

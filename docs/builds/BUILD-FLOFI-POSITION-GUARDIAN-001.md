# BUILD-FLOFI-POSITION-GUARDIAN-001: implementation report

Branch `build/flofi-position-guardian-001`, from `origin/main` `c28f549e` (PR 361). Model, behaviour and limits:
[POSITION-GUARDIAN.md](../engineering/POSITION-GUARDIAN.md). Certification is CircleCI's, on the commit of the pull request.

## 1. Scope

| Part | State |
| --- | --- |
| P01 Foundation | Done. A Guardian is an automation rule with `definition.guardian`, one rule per wallet, one state per target. Delete archives |
| P02 Lending | Done for Aave V3, Kamino Lend and Jupiter Lend. Repay, add collateral and withdraw |
| P03 Liquidity | Done for Uniswap v3 and Orca SOL/USDC. A rebalance is two workflows. Not done: Raydium (no reader), pool yield and impermanent loss (no source) |
| P04 Stablecoins | Done for USD coins. Not done: euro and real pegs (no reference price) |
| P05 Yield | Done over the markets FloFi reads on chain. DefiLlama stays off |
| P06 Idle capital | Done, per asset and network. Not done: a sum across networks |
| P07 Rewards | Collectable fees. Not done: Aave and Kamino rewards (nothing here reads or claims them) |
| P08 Conditions | Done: the same grammar, truths and clocks, now generic |
| P09 Chat | Done: the same answers with an agent, an interpreter and no model |
| P10, P11 Agents and Portfolio | Done. The Automations page lists the same rule and links to Agents |
| P12 Notifications | Done. Figures reach a Telegram chat only under the portfolio consent |
| P13 MCP | Done: read, draft and propose. A change is a link its owner confirms, as the OAuth consent says |
| P14 Worker | Done, below |
| P15 Security | Done: no new authority, scope, key or execution path |
| P16 Documentation | Done: old navigation names in answers, stale statements, three files nothing imported |
| P17 Tests | Done in the existing suites and browser profiles |

## 2. Reused

The rules, occurrences, history and notification tables, the worker and its sweep, the condition grammar, the portfolio snapshot and position
readers, the yield service, Chainlink and CoinGecko, the action registry, compiler, simulation, review and signing path, Channel Core, the MCP
server and the V2 components. No new table, migration, service, dependency, environment variable or OAuth scope.

## 3. Requests

| Read | Budget |
| --- | --- |
| A wallet | one read shared by the rules of that wallet for 30 s, two at once per process. Loan, pool and fee Guardians ask for positions only: no balance, token index or CoinGecko request |
| Markets | the existing caches, shared by every Guardian of a process |
| Pegs | Chainlink first. CoinGecko only for coins without a feed, or away from the peg |
| No room for a read | tried again in a minute, at most three times in a row |
| Next check | the owner's interval, or sooner near a threshold, never under 5 minutes |

## 4. Defects of the base fixed on the way

- Settlement messages of native Bitcoin and Solana proposals were never sent, and those proposals never completed: the outbox refused their key.
- With two linked chats the second one got nothing.
- "Fees to collect" never read zero, so a condition on it did not come back after a collection.
- Ordinary conditions could not use "in its price range", although the snapshot had it.
- A liquidated Jupiter Lend position was left out in silence.
- The public request counter gave up before an idle instance could connect to the database, so most requests of a quiet site went uncounted.
- A long page let the window scroll into an empty area below it (`appv2/shell.module.css`): the page now holds its own absolutely placed words.
- A "Monitor my Aave position and tell me if my health factor…" sentence asked about dollars.

## 5. Not verified

No live RPC, price provider, Telegram or model was used in tests. Nothing was signed or sent on mainnet. A rebalance through a reconciled exit
is proved from scripted run records, not in a browser. The amounts of a prepared step stay out of the chat's context card; after a reload that is so
also for an amount the person changed, because which ones are theirs is only known on the page where they changed it.

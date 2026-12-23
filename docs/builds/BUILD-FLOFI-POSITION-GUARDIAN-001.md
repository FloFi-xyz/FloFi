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
| A wallet | one read shared by the rules of that wallet for 30 s, two at once per process. Loan, pool and fee Guardians ask for positions only: no balance or token index |
| New pool positions of two tokens without a feed | CoinGecko, for those tokens, until the position is followed: at most 20 in one batch |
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
- An automation asked for over several messages, in the web chat and in Telegram (owner report of 2026-12-23): "prepare a purchase" could never answer "only check the asset, or prepare a trade?", because the first
  reading of a closed choice always stood; a price notification was taken for a trade to ask about; "operação" was searched as a token; "1USDC" and "às 15h30," were not read; a token named after the rest
  ("cbBTC on Base") never completed the purchase; and "buy BTC … por dia" opened a single purchase of Bitcoin. Tests: `domain/copilot-automation.test.ts`, `domain/market-monitoring-chat.test.ts`,
  `channels/core/conversation-market-monitoring.test.ts` (the reported conversation, message by message).
- An hour said in Telegram was saved in UTC, because a chat knows no device: "09:00" opened the form as 09:00 UTC. It is now the person's own hour: the form opens it in the zone of their device, unless they
  asked for UTC or named a zone. That clock travels with the proposal as a zone of its own (`OWN_CLOCK_ZONE`), so a later question about UTC never moves it. Every automation card offers UTC beside Brazil and
  Lisbon: the Canvas card, the proposal in the chat and the Automations form (`domain/automation-zone.ts`). A zone chosen on the chat card is kept by the history as a line that no surface shows.
- "100 USDC no total", "tenho 300 USDC" and "300 USDC por mês" were proposed as each purchase. What each one spends is asked (`domain/automation-amount.ts`), whoever read the request. Two hours, a clock with no name
  ("GMT-5") and a token found on several networks are asked too, and the answers FloFi suggests ("o 1º", a network) pick one.
- Owner decision of 2026-12-23, on the automation proposal in the chat and the Review step of the form: figures and short labels only. The sentences about what an execution, a limit or a creation does not
  authorize are gone (the chat message above the card and the mode chosen in the form say it once), a limit nobody set is not listed, the wallet is a row, and "Scheduled DCA" is "Recurring buy" as elsewhere.
- Hours are read by one reader in both paths of the chat, with "meio-dia", "8 e meia da noite", "half past 8" and "8 p.m.". One that can be two ("12 da manhã") is asked.
- A rejection in the wallet was reported from `/approve` only for a payment, so the next step of a prepared rebalance waited for it for ever.
- A "Monitor my Aave position and tell me if my health factor…" sentence asked about dollars.

## 5. Not verified

No live RPC, price provider, Telegram or model was used in tests. Nothing was signed or sent on mainnet. A rebalance through a reconciled exit
is proved from scripted run records, not in a browser. The amounts of a prepared step stay out of the chat's context card; after a reload that is so
also for an amount the person changed, because which ones are theirs is only known on the page where they changed it.

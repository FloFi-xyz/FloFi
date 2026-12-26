# BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: a recurring purchase on past prices, in the chat

Branch `claude/optimistic-keller-p56m47`, from `origin/main` `410b4543`. Paths are relative to `apps/reference-dapp/src`. Certification is CircleCI's, on the commit of the pull request.

A person asks what a recurring purchase would have come to, compares another day or frequency, changes one part, and asks for the automation of the one they chose. The agent reads the request and calls one typed
tool. The figures are worked out in TypeScript. The automation is the existing proposal, with its button, its review and the wallet's signature.

No second agent, engine, provider, dependency, migration or environment variable was added. `FLOFI_KNOWLEDGE` (pull request 374) plays no part: the tool works with it off.

## 1. Status of the evidence (read this first)

| Item | State |
| --- | --- |
| Calculation, comparison, gaps, calendar, chat, automation | Proven with invented closes and scripted model answers |
| **Coverage of the real provider (P02)** | **PENDING. The build had no CoinGecko key, so no live history was read.** Section 4 has the command |
| **A real model choosing the tool and its fields** | **NOT RUN.** The scenario `tested-then-automated` is in the owner-run evaluation |

## 2. What was reused

| From | Used as it was |
| --- | --- |
| #370 | `automations/schedule.ts` (slots, zones, clock changes), `server/price-history.ts` (daily closes, one request for each asset, pauses), `price-series.ts`, `decimal.ts` |
| #373 | Agent loop, tool catalogue, declared outputs, tool sets, refusals with a next step, `propose_automations` and `proposeRules` |
| Market tools | CoinGecko configuration and key rules, the chat's market limits, the official asset catalogs |
| Yield tools | The pattern of a card FloFi writes itself beside the model's words, kept in the conversation by a closed memory |

Small changes to shared code: one price history for each process (`deploymentPriceHistory`), so conditions and backtests share its answers and its pauses. `exact` on a comparison row of FloFi's own blocks. A
check that drops a sentence whose amount or percentage nothing in the turn gave (`withoutOtherFigures`).

## 3. How it works

| Part | Where |
| --- | --- |
| The scenario in closed fields, a change of one part, the letters, the hand-over to an automation | `domain/backtest-scenario.ts` |
| The simulation | `domain/backtest.ts` |
| The card in English and Portuguese, for the web and Telegram | `domain/backtest-text.ts` |
| The tool `backtest_recurring_buy` (web and Telegram, read only, opens with the automations) | `server/copilot-backtest-tool.ts` |

**When.** The purchases are the slots of `nextSlotAfter`, the function the worker uses, from the first minute of the first local day to the last minute of the last one, never after now.

**Price.** CoinGecko's daily close: the price at 00:00 UTC. [Its documentation](https://docs.coingecko.com/reference/coins-id-market-chart) says that a close is available after 00:35 UTC. A purchase uses the newest
close already published at its time, so one at 00:10 UTC pays the close of the day before. The card says that the price is one reference a day.

**Value.** Everything bought, at the close known when the period ends, or now while it is open. The card shows that date and price. While the period is open and the close of today has not arrived, the one before
is used with its own date. The percentage is over the total put in.

**Precision.** Amounts, prices and quantities are integers at 18 decimals. A quantity is cut to the asset's decimals. Money is rounded once, to the cent.

**Same total.** The total of the first scenario over the number of purchases of the other, cut to six decimals. The totals then differ by less than a millionth of a dollar for each purchase. The card says from
which amount to which. Going back to the first frequency gives the first amount again. Taking the part of a period that has prices changes no amount, because the purchases without a price put nothing in. Without
that request each purchase keeps its amount and the card shows the different totals.

**All at once.** Only when asked. It buys the whole total at the first purchase's price, and the card says that it assumes all of the money was there that day.

**Costs.** Gas, protocol fees and slippage of past days are not known, and the result is marked as before costs. Where FloFi charges its fee, today's rate on these purchases is a separate line marked as an estimate,
in no other figure. A dollar stablecoin counts as one dollar, which the card says.

**Missing prices.** The period stays the one asked for. The card names the history there is, the purchases without a price and the longest part that can be tested. Another period needs the person to accept it.

**What nobody said.** Asset, amount, frequency, weekday and period are asked for. The time defaults to 09:00, as in every automation form, and the zone is the device's. Both are said on the card. The zone goes to
FloFi's server for the calendar and never to the model's provider, also when a refused automation goes back to it. A device on a zone no automation can use (`Etc/GMT+3`) keeps its chat, and its backtests are
counted in UTC. Telegram knows no zone, so its hours are counted in UTC too, and the card says so.

**What the person saw.** Only a scenario whose card was shown is remembered, six at most. A card that has no room in the reply is not shown, its letter is not kept, and the model is told so.

**The automation.** `propose_automations` takes the letter of a scenario. FloFi fills in the asset, amount, days, time, zone and first date, and refuses a value that was not tested. The page holds the rule against its
own memory. An amount the person did not type is accepted only for a scenario that was on screen when they wrote: a scenario tested in the same message still needs an amount of theirs. Everything after that is the
existing path: network and route are checked as they are today, and the card says that the test is past and that each purchase will have its own quote, costs and review. In Telegram it also says that the test
counted in UTC and that the automation will use the person's own zone.

**The words beside the card.** A sentence with an amount or a percentage that nothing in the turn gave is dropped. What a cited document or FloFi's own reviewed text says stays.

**Limits of a request.** The scenarios that come back with a request are read again under the limits of a new one (731 days, six scenarios). A read costs the chat's market limits one unit for each asset, before
anything is worked out.

## 4. Coverage of the real history

`server/price-history.live.test.ts` reads ETH, BTC, SOL and one official token on each of Base, Arbitrum One, Ethereum and Solana with the deployment's own reader, and prints the first and last close, how many there
are, the days without one and whether ninety days can be tested. It asks nothing without a key and never prints it.

```bash
COINGECKO_API_KEY=… COINGECKO_API_PLAN=demo pnpm vitest run apps/reference-dapp/src/server/price-history.live.test.ts
```

Until then: the reader asks for 92 days and the tool takes the days that come back as the limit. A longer period is answered as a gap, never shortened.

## 5. Acceptance

| Case of the build | Evidence |
| --- | --- |
| Same calendar in the backtest and in the automation, clock changes included | `backtest.test.ts`: New York and Lisbon going back, Lisbon going forward over the very time, each against the worker's `dueAt` on the validated rule |
| Same total stays fair when the number of purchases changes | `backtest.test.ts`: 13 against 7 purchases, equal totals, and equal results at a flat price |
| Gaps are explicit, and only prices known at each purchase are used | `backtest.test.ts`: multiplying every later price by ten moves no earlier purchase |
| One part changes, the others stay, and the automation is the chosen scenario | `backtest-scenario.test.ts`, `semantic-web.test.ts`, `semantic-telegram.test.ts`, `chat-agent.spec.ts` (in the browser, up to the proposal) |
| Estimates, unknown costs and the past are told apart | `copilot-backtest-tool.test.ts` |
| Two proposals never mix clocks, and a corrected proposal keeps the scenarios of its message | `semantic-web.test.ts`, `semantic-telegram.test.ts` |
| Fixtures stay in tests | `test-utils/backtest-fixture.ts`. A deployment without a provider answers `PRICE_HISTORY_NOT_ENABLED` |

## 6. Limits that remain

- One asset for each scenario, weekly or every 14 days, paid in dollars or a dollar stablecoin. "Quinzenal" is every 14 days here, never twice a month.
- About 90 days of history. The provider may still correct a close of the last two days.
- One price a day: two times of the same day usually give the same result.
- For some minutes after 00:35 UTC the provider's answer may still lack the newest close. A purchase of those minutes is then a gap, never priced with an older close.
- A Solana token other than SOL has to be found in the conversation first, because FloFi has no official symbol catalog there.
- The check of the words beside the card reads figures, not meaning: a wrong sentence without a figure, or with one written in words, stays.
- WhatsApp and MCP do not have the tool.
- With the automations open a request is about 2,400 characters longer, and 290 on every web or Telegram turn.

Out of scope, for later builds: lending, yields, rebalancing, grids, parameter search, longer periods and any execution without the owner.

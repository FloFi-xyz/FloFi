# BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001: risks on request, and a purchase that depends on the price

Branch `claude/festive-wright-l6upuv`, from `origin/main` `2ab68060` (merge of [PR 382](https://github.com/FloFi-xyz/FloFi/pull/382), certified). Scope is P01 to P03 of the owner's request. Paths are relative to `apps/reference-dapp/src`.
Certification is CircleCI's, on the commit of the pull request.

No agent, engine, scheduler, provider, dependency, migration, environment variable, contract, fee or signing permission was added. Nothing has to be switched on.

## 1. Status of the evidence (read this first)

| Item | State |
| --- | --- |
| Rules, capital, gaps, cards, risk items, Review warnings, proposal | Proven with invented closes and answers, and scripted model rounds |
| An automation decides on the same dates as its test | Proven with the worker's own decision code over invented closes, on three time zones. **No worker ran one on live prices** |
| **How far back the configured CoinGecko plan goes, and what its terms allow** | **NOT PROVEN.** No key, and CoinGecko's sites were not reachable from the build. The window stays at 92 days. Section 6 has the command |
| **A real model choosing `check_risks`, or the fields of a rule** | **NOT RUN.** `ruled-then-automated` is in the owner-run evaluation |
| Production | Nothing was read, changed or run there |

## 2. What was reused

| From | Used as it was |
| --- | --- |
| #376, #378 | The calendar, the closes known at an instant, exact decimals, the conversation's memory of tests, the cards, the check of the words beside them |
| #370 | `seriesFigure` (change and volatility over days), conditions, time windows, the proposal card, the worker and its limits |
| Market tools, #361 | CoinGecko's token info and token market with their cache and pauses; the Aave V3 reserves the lending pages read |
| Review | The projection every Review is drawn from, and the 3% line FloFi already drew for slippage |

New parts: `domain/buy-rule.ts` (the rule), `domain/value-curve.ts` (largest fall and volatility, taken out of the allocation test and shared), `domain/risk-evidence.ts`, `server/token-risk.ts` and `server/copilot-risk-tool.ts`.

## 3. Requirements

| Requirement | State |
| --- | --- |
| P01 on request | `check_risks`, web and Telegram, read only, in a tool set of its own. Each item is a FACT, an ESTIMATE or UNAVAILABLE, with source and time. No score |
| P01 simple requests | No added model call, provider call or RPC. Section 5 |
| P01 before authorizing | The Review says when the quote's own price impact is above 3%, with the figure, and says a price difference limit above 3% on every Review, a workflow of several steps included, and not only on one panel. Neither blocks. Loans keep the figures and limits they had |
| P02 fixed against dynamic | Price, change over days, distance from the high, distance from the average (trend) and volatility. Same capital and dates |
| P02 figures | Return, final value, largest fall, volatility, money not invested. FloFi's fee is an estimate apart; gas, protocol fees and slippage are said to be unknown |
| P02 longer window | Not extended: see section 1 |
| P03 risk beside a comparison | One line for each token, only in a comparison or beside a rule: what CoinGecko states, FloFi's estimate and what is not available, each said as such |
| P03 automation | Offered only where one does the same. The rest says why and stays an analysis |

## 4. How it works

**Rule.** On each date of the calendar one comparison is asked. When it holds the date buys an amount, or some times the usual one; when it does not, the usual amount or nothing. Every number is asked for when nobody said it, and one the person
did not write is shown to be checked. FloFi never looks for the values that would have done best.

**No look-ahead.** The figure is worked out at the close the purchase would pay and older ones. A test multiplies every later price by ten and no earlier decision moves. A close that is missing makes the date a gap, never "it did not hold".

**Capital.** Beside another purchase a rule has the same capital; over another period, in proportion to the dates; alone, what the usual amount would use on every date, which the card says. A date buys no more than what is left. What is not
invested stays in the final value as dollars, without yield. The percentages, the largest fall and the volatility are of the whole capital.

**Automation.** A rule becomes a condition: its weekday, six hours from its time, and its comparison. It is offered only when all of these hold:

- the figure is the change or the volatility over days, which conditions read with the same function from the same closes (a price condition reads the live price);
- the other dates buy nothing, it is weekly, and no capital limited it;
- the six hours are on one published close, and away from the hours a change of the clocks can repeat. From São Paulo that is 03:00 to 15:20.

Six hours is how long a proposal stays open: the condition is asked again when its owner opens it.

**No result, no claim.** A scenario without prices, dates or a purchase can no longer become an automation "from its test". This also corrects purchases that are always the same, which main allowed. The person can still ask for the automation
itself. Scenarios kept in a conversation from before this build have to be tested once more first.

**What is kept.** The conversation keeps, with each tested scenario, its rule, its capital, and whether the test had a result or used all the capital. They stay where the scenarios already were, with the same retention and deletion: the browser tab, the account
history of who turned it on, and the state of a Telegram chat. The rule and the capital go to the model provider with the scenario on later turns. The time zone of the device does not, unless the person named it.

**Older versions.** Scenarios with a rule are kept apart in the conversation, so a version from before rules does not take one for a purchase that is always the same.

**Risk on request.** Each source has its own wait and its own failure, and takes nothing away from the others. A source that did not answer now and gave its last answer is said to be old, and the line of a source has its oldest reading.
A reserve that Aave paused, froze or closed is no collateral whatever its limits say. One that Aave lists and FloFi does not know is unavailable, and not "not listed".

## 5. Tokens and latency

Characters of the fixed part of a request, measured here and on main. About four are one token, and providers cache this part.

| Request | Web | Telegram | WhatsApp |
| --- | --- | --- | --- |
| Nothing open | 77,925 → 78,092 (+0.2%) | 68,484 → 68,651 (+0.2%) | no change |
| Every tool | 110,164 → 112,220 (+1.9%) | 100,723 → 102,779 (+2.0%) | no change |

- **Model calls.** None added to a request that asks for neither. On a lean start a question about risk takes one round more, to open the tool.
- **Upstream.** A plain test asks what it asked. A comparison of a token adds two CoinGecko requests, cached by the provider, admitted on their own, and waited for at most 1.5 seconds after the figures are ready. ETH, BTC and SOL add none.
- **Computation**, in this container: a test 1.4 ms (p95 1.8 ms), with a rule 1.5 ms (p95 2.1 ms).

The latency of a real provider was not measured: no paid call was made.

## 6. For the owner

Nothing to activate. To decide on a longer window, run this with the deployment's key and read CoinGecko's terms for your plan. It prints the first close the plan gives when a year is asked:

```bash
COINGECKO_API_KEY=… COINGECKO_API_PLAN=demo pnpm vitest run apps/reference-dapp/src/server/price-history.live.test.ts
```

## 7. Limits that remain

- **Price impact is said only for Solana swaps**: the quotes of the other networks state none. Jupiter's figure is read as a fraction, as FloFi already showed it. The recorded quotes all state zero, so the sign of a loss was not seen in a real one: the size alone decides, and the sentence does not say which way.
- With 92 days of history, a rule over 7 days cannot be worked out for the first date of "the last 90 days". The card says so and offers the part it can test.
- Who can mint, pause or freeze an EVM token has no source here and is said to be unavailable. CoinGecko states it for Solana.
- Aave's limits are those outside E-Mode, and the answer says so to the model. FloFi reads Aave on Ethereum, Base and Arbitrum One.
- An automation with a condition that is created less than a minute before its time, or inside its hours, starts the next week.
- When the provider lacks the close of the day, a condition reads the day before, as every condition does. The test calls that date a gap.
- A person can add limits to an automation from a test, as before. They are on its card, and can make it buy less often.
- **During a deploy or a rollback**, a conversation whose only tests have a rule is not read by the version from before this build. A new tab against an old server gets an error until it is reloaded, an old tab shows no card for such a test, and an old Telegram
  instance forgets those scenarios.
- When the person asks for the automation of a test on a zone they did not name, a refusal tells the model that no automation does it. That hints at the hour of the device, never at its zone by name.
- After an approval landed, the approval page still shows the limit but not its sentence, like every other note there. A Solana group authorized on that page shows no price impact.
- No browser or server test creates an automation from a rule: the browser profile has no price history, so its card refuses it, as it should. The proposal and the condition are proven in unit tests.
- The owner-run evaluation does not serve the tool that tests an allocation, so its two allocation scenarios cannot be scored there. That was so before this build.
- WhatsApp and MCP have neither the tool nor the test.
- Seen and left as they were, out of this scope: four scenarios with a purchase all at once do not fit one table and are written as lines; at most three scenarios of one card have a button; the scrolling table of a comparison has no keyboard focus.

## 8. Reviews

One round each, read only: automations, workflow, chat, security, frontend-ux, protocol-integrations, channels, data-privacy, wallet-execution and infrastructure-ci. Every finding was checked against the code before it was acted on.

| Reviewer | What it found that changed the build |
| --- | --- |
| Automations | A scenario without a result could become an automation "from its test". A capital that ended in the test had an automation that would go on buying. The hours of the condition were shorter than the life of its proposal, and near the close or a clock change |
| Workflow | An older version could read a rule as a purchase that is always the same. A capital above the limit of an amount |
| Chat | The agent did not give the risk tool its conversation, so every call was refused. Amounts a person said were rescaled when another part changed |
| Security | A limiter that failed during a comparison on Telegram was an unhandled rejection |
| Protocol integrations | Old answers were not said to be old. A reserve that is paused or frozen was shown as collateral. One that Aave lists and FloFi does not know was "not listed". A pool with no liquidity was "not available" |
| Frontend | A browser journey that could not pass, and one that depended on the day of the week. Facts and estimates in one line. Sentences that were wrong or unclear |
| Wallet execution | The second and later steps of a workflow, and the bridge from Bitcoin, were authorized without the warning. Nothing changes what is signed, bound or asked of a wallet |
| Data privacy | The answer to the model told roughly on which clock the device is. This record did not say what is kept |
| Channels | Four scenarios with rules are too long for one Telegram message, and the model was told to stop. It is now told to ask for fewer |
| Infrastructure | The new evaluation scenario had no held-out phrases, which fails certification, and the owner-run evaluation played it on prices that never fall |

Not accepted: asking the person to check the days and the multiple of a rule when they are not in figures ("a week", "double" are how people say them, and the card shows both). Left as limits in section 7: what was there before this build or needs a real quote.

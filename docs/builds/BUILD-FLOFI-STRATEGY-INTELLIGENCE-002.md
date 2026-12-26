# BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: a target allocation, compared, tested, prepared and watched

Branch `build/flofi-strategy-intelligence-002`, from `origin/main` `a6a78ec` (pull requests 376 and 377 included, certified on CircleCI). Paths are relative to `apps/reference-dapp/src`. Certification is
CircleCI's, on the commit of the pull request.

A person writes a target ("50% BTC, 30% ETH, 20% SOL"). FloFi compares it with what their wallets have available, tests it on past prices, works out the swaps, and can watch it every month. The model reads the
request and calls one of two typed tools. Every figure is worked out in TypeScript. Nothing is created without a button, and nothing is sent without Simulate, Review and the wallet's own signature.

This is the allocation of a whole portfolio. The rebalance of a liquidity position (`domain/liquidity-rebalance.ts`, `manage_guardians`) is another thing and did not change.

No agent, engine, provider, dependency, migration, environment variable, contract, custody or signing permission was added. `FLOFI_KNOWLEDGE` and DefiLlama play no part: everything here works with them off.

## 0. Status of the evidence (read this first)

| Item | State |
| --- | --- |
| Arithmetic, planner, past prices, Guardian, isolation, consent, chat, cards | Proven with invented balances and closes, scripted model answers and a disposable PostgreSQL |
| **Coverage of the real price history** | **PENDING.** The build had no CoinGecko key. Section 3 has the command |
| **A real model choosing the tools and their fields** | **NOT RUN.** Two scenarios and two wrong calls are in the owner-run evaluation |
| **A prepared rebalance simulated against a network, signed or sent** | **NOT RUN.** The builder ran the real engine, editor and gates on mocked balances |

## 1. Components reused

| From | Used as it was |
| --- | --- |
| #361 | The portfolio snapshot, its verified asset groups, its coverage and its reads. No second reader of wallets |
| #362 | Guardian rules, versions, edits, alerts, history, notifications, the preparation service and its gates, the cards of the chat and the Agents page |
| #369, #370 | The automation calendar, the daily price history with its cache and pauses, exact decimals |
| #373 | The agent loop, the catalogue, declared answers, tool sets, refusals with a next step |
| #376 | The closes known at an instant, the time zones, the conversation memory of tests, the check of the words beside a card |
| Swaps | The registered swap flows, their catalogs, the gas reserve and what open workflows need |

New parts: the target (`automations/allocation.ts`), the comparison and the planner (`domain/portfolio-allocation.ts`, `domain/portfolio-rebalance.ts`), the test (`domain/portfolio-backtest.ts`), the reading of a
call (`domain/portfolio-target.ts`, `domain/allocation-ask.ts`), the answers (`domain/portfolio-strategy-text.ts`, `domain/allocation-chat.ts`, `domain/allocation-link.ts`), the two tools
(`server/copilot-allocation-tool.ts`) and what a Guardian of a target reads (`automations/guardian-allocation.ts`).

## 2. Requirements

| Requirement | State |
| --- | --- |
| P01 reuse | Done, section 1 |
| P02 allocation, networks, stablecoins, concentration, drift, available balances | Done. Concentration is the share of each asset and the largest difference |
| P03 held and monthly tests: return, largest fall, volatility, drift, final value | Done |
| P04 adjustments, amounts, what is left and why, routes, simulation, review, signature | Done for swaps inside one wallet and network. **Costs:** FloFi's own fee is shown before the workflow opens; the route, its price and the network cost come from Simulate |
| P05 schedule, drift, wallets, notifications, fresh read, one proposal | Done |
| P06 the six examples in Portuguese and English, with corrections | Done with scripted answers |
| P07 web and Telegram, light and dark, phone and desktop | Done. In Telegram a comparison and a test are answered in the chat; preparing and watching are links that open the same answer in FloFi |
| P08 shared reads, scoped tools, measurement | Done, section 6 |
| P09 tests | Done, section 7 |

Gaps, on purpose or not yet:

- No bridge. What is on another network is said to be left over, with how much and why.
- Native bitcoin is counted and never swapped or watched. A Guardian reads EVM and Solana wallets.
- A rebalance on Solana swaps SOL, USDC, USDT and BRS, and on Robinhood Chain never sells a Stock Token. Any other token stays as it is and is named as the reason, because one token the builder cannot name would refuse
  the whole workflow.
- The gas reserve is the one every surface uses, sized for one swap. A plan of many swaps on Ethereum in a busy hour can run out before its last ones: the run then stops at that step.
- Bitcoin on an EVM network is a wrapped token (WBTC, cbBTC, tBTC or LBTC). The card and the button name the one that is bought.
- One press prepares one wallet on one network. With several, the person repeats it, and the rest is worked out again from what is there.
- WhatsApp and MCP have neither tool. WhatsApp shows no portfolio.
- The Agents page changes, pauses and deletes one of these Guardians. It is created in the chat.

## 3. Historical data coverage

The same as #376: CoinGecko's daily closes for about 92 days, one request for each asset, shared by every column and every other reader of the process. A period with a price missing at the purchase, a rebalance or the
end is answered as a gap, with the longest part that can be tested. It is never shortened, and no price is carried over. A day one asset has no close is left out of the curve and counted on the card.

The coverage of the configured provider is still to be read by the owner:

```bash
COINGECKO_API_KEY=… COINGECKO_API_PLAN=demo pnpm vitest run apps/reference-dapp/src/server/price-history.live.test.ts
```

## 4. Methodology

**Target.** Whole hundredths of a percent that add up to exactly 100%. Nothing is normalized. A percentage has to be the person's: in their digits, as it was in an allocation they change, or in their own words quoted
by the model and found in their messages. A quote that FloFi reads whole and that says another number, or none ("BTC and ETH"), proves nothing. Words FloFi does not know ("half and half") are taken as the model read
them, and the target is on screen before anything is pressed. Otherwise the call is refused and the model asks. The difference a Guardian
accepts is marked on its card as a starting point when they did not write it.

**Identity.** A coin is a list of verified addresses, or one token by network and contract. Wrapped ether counts as ether. A target that names a coin and one of its own forms
(BTC and cbBTC) is refused, because one balance would answer for both. A symbol alone never says what a balance is.

**What counts.** Balances available in the wallets. What is supplied, borrowed, in a pool or frozen is said apart and never counted or spent. By default an asset the target does not name has a target of zero. On request
only the named ones count.

**Drift.** The share of each asset minus its target, in percentage points. The figure a Guardian compares is the largest one. A network that was not read, or a balance whose price could not be asked
for, makes it unknown for a Guardian. In the chat the comparison is "partial", says what is missing, and plans no swap: with a part missing, a swap could go the wrong way. A token outside the catalog that nobody prices is
said apart and stops nothing, because anybody can send one.

**Planner.** Each target is split to whole cents that add up to the total. The swaps are a maximum flow from what is above to what is below, inside one wallet and network, so no possible swap is left out. Ties fall in one
fixed order. The gas reserve stays. Below $1 nothing is swapped. A workflow holds eight steps.

**Test.** At least 7 days and at most 731. The whole capital is bought at the first local date and time, with the newest close already published then. MONTHLY puts it back on the target at each slot of the automations' monthly calendar. The value is
taken every day. The largest fall is on that curve. The volatility is the sample deviation of daily returns times √365. Every column has the same capital and dates. No cost is in it, and the card says so. Without an
amount from the person it starts from $1,000, which the card also says.

## 5. Security and authorization

- **The model** gets no balance, share, amount or address of the person's. It hears that FloFi has the request. The tests read the bytes of every request.
- **A press** sends the swaps that were shown. The server reads them as data, refuses a plan whose balances were read more than 15 minutes ago, reads the balances again, takes away the reserve and what open workflows need, and prepares exactly them or
  nothing. It answers a draft for the editor, which holds no authority.
- **Wallets.** A Guardian can watch up to six wallets of one FloFi account. Each is asked for as it is saved, at every check and at every preparation. One that left ends the whole Guardian, because a share of what is left
  would be another number. Without an account it watches its own wallet only.
- **Who sees it.** Whoever proved only one of its wallets can pause or delete it, and sees none of the others, no figure, alert or check, and is told so. Changing it or preparing its swaps takes a session of its account. The same holds for
  a Telegram chat whose grant does not cover them all, and for MCP.
- **Notifications.** Telegram gets the figures only while every wallet of the portfolio is granted, asked again at the moment of each send. Otherwise it gets the alert without them.
- **No double proposal.** One rule watches the portfolio, from one wallet. One alert is open at a time. An alert ends after 72 hours, and a later run that still finds the portfolio away tells of it again: every month, every
  week, or every third day of a daily one.
- **A link** from Telegram holds the target and nothing of what the person has. Anybody can write one: it is read in one spelling, shows the comparison, and does nothing by itself.

## 6. Tokens and latency

Characters of the fixed part of a request (instructions and tools), against `origin/main`. About four characters are one token. Providers cache this part between turns.

| Request | Web | Telegram | WhatsApp |
| --- | --- | --- | --- |
| Nothing open | 77,506 → 77,925 (+0.5%) | 68,065 → 68,484 (+0.6%) | no change |
| Work in progress | 105,041 → 106,190 (+1.1%) | 95,600 → 96,749 (+1.2%) | no change |
| Every tool | 105,041 → 110,164 (+4.9%) | 95,600 → 100,723 (+5.4%) | no change |

OpenAI on the web starts with nothing open. Anthropic and the channels send every tool on every turn, so the last row is theirs: about 1,300 tokens more, in the cached part.

- **Model calls.** None added to any other request. On a lean start the first question about an allocation takes one more round, to open the tools. A comparison, a preparation and a Guardian end the turn there. A test takes one
  more round for the model's words.
- **Computation**, in this container: comparison and plan over 120 balances 5.5 ms (p95 7.6 ms); a test with four columns over 90 days 5.3 ms (p95 7.3 ms).
- **Reads.** A comparison is the one portfolio read of the page. A test asks once for each asset. A scheduled check shares the wallet read of every other Guardian of that wallet.

The latency of a real provider was not measured: no paid model call was made.

## 7. Tests

| Case | Evidence |
| --- | --- |
| Exact arithmetic, 100% totals, partial coverage, unsupported swaps, identity by address | `domain/portfolio-allocation.test.ts` |
| No look-ahead, gaps, monthly calendar, capital and dates | `domain/portfolio-backtest.test.ts` |
| Percentages only the person wrote, corrections, limits, one read for each asset, one agent turn | `server/copilot-allocation-tool.test.ts` |
| Answers, buttons, links, card values | `domain/allocation-chat.test.ts` |
| Stored form, one check, when the owner is told again | `automations/guardian-allocation.test.ts` |
| Who sees a Guardian of several wallets | `automations/portfolio-shown.test.ts`, `server/automation-operation.test.ts` |
| Accounts, sessions, a wallet that left, schedule, retries, preparation, stale plans, on PostgreSQL | `automations/guardian-allocation.pg.test.ts` |
| Figures only with every grant | `automations/notify.pg.test.ts`, `channels/core/delivery.test.ts` |
| The workflow on five networks, short balances, reserves, open work, disabled swaps | `server/guardian-prepare-allocation.test.ts` |
| Conversations on both surfaces, and wrong calls | `evaluation/semantic-web.test.ts`, `semantic-telegram.test.ts`, `semantic-refusals.test.ts` |
| The journey in a browser, to the stored rule and its edit on the Agents page | `e2e/chat-agent.spec.ts` |

The suites of #376 pass unchanged but for the names of the shared memory.

One review round (workflow, automations, security) ran on this build. Its findings were checked in the code and fixed, each with a test, except three:

- The gas reserve for a plan of several swaps (section 2). It is one table for every surface, and another build's to change.
- A daily Guardian tells again on the third day and not on the next one. An alert is open for 72 hours, and there is one at a time.
- Digits count as the person's wherever they wrote them, so "90 days" would allow a 90%, and a quote with a word FloFi does not know can stand for any percentage. A list of phrases would be the model's work done
  twice. The weights still have to add up to 100%, and the person reads the target before pressing anything.

The security reviewer then read the fixes. Four findings were closed. What it found in them is fixed too: an edit made from a view without the other wallets, silence taken for quiet, and figures from before the wallets
changed.

## 8. Owner decisions and activation

- Nothing to switch on: no flag, variable or migration. Editing a Guardian needs migration 0048, as before.
- Deploy the worker before the web, as for every new Guardian. An older worker puts one of these off and changes nothing.
- Run the live price coverage (section 3) and, when you want, the paid evaluation with the scenarios `allocation-tested` and `allocation-compared-then-watched`.
- Try one small real rebalance through Simulate and Review before announcing it.
- Decide whether what sits on another network should ever be bridged for a rebalance. This build never does it.

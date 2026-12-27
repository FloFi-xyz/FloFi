# DeFi intelligence: portfolio, yields and conditions

How FloFi answers "how much do I have", "where can this earn" and "tell me when" from one set of reads. Written for
engineers and operators. Build record: [BUILD-FLOFI-DEFI-INTELLIGENCE-001](../builds/BUILD-FLOFI-DEFI-INTELLIGENCE-001.md).
Paths are relative to `apps/reference-dapp/src`.

Everything here reads. Nothing signs, submits, approves, holds a key or grants a permission. A person's figures are drawn by
FloFi and never sent to an AI model.

## 1. Portfolio

| Piece | File | What it does |
| --- | --- | --- |
| Contract and arithmetic | `domain/portfolio-snapshot.ts` | `flofi.portfolio-snapshot.v1`, exact cents, no I/O |
| What can be used | `domain/spendable-balance.ts` | One source per wallet, network and asset, split into free and held parts that add up to the balance, no I/O |
| What open work holds | `server/wallet-holds.ts` | FloFi's own records of a proven wallet, database only: `automations/commitments.ts` plus operations asked for, landed and on their way |
| Composer | `server/portfolio-service.ts` | `readPortfolioSnapshot({ wallets, admit, settled })`, up to 6 wallets the caller already authorized |
| Balances | `server/wallet-portfolio.ts`, `server/bitcoin-wallet/read.ts` | Ethereum, Base, Arbitrum One, Robinhood Chain, Solana, Bitcoin |
| Positions | `server/defi-positions*.ts` | Aave V3, Uniswap v3, Kamino Lend, Jupiter Lend, Orca |
| Tokens outside the catalog | `server/token-discovery.ts` | ERC-20 through Alchemy as a list of candidate addresses, re-read on chain. SPL and Token-2022 from the accounts already read |
| Prices | `server/portfolio-intelligence.ts` | One policy, below |
| Browser | `server/portfolio-web.ts`, `/api/dashboard/snapshot`, `state/portfolio-snapshot.ts` | The chat and the Portfolio page |
| Telegram and MCP | `server/portfolio-reads.ts` | `deploymentPortfolioPort().snapshot(wallets)`, with the wallets of that channel's own consent |

**The numbers.** Gross is wallet plus DeFi. Net is gross minus debt. Collectable fees and rewards are listed and not added. A
receipt token (an aToken, a vault share, a debt token) is never added, because the position it stands for already is.

**What is missing stays missing.** An amount without a price has no value, never zero. A part that was not read whole is null when
nothing in it could be priced, and the snapshot says `complete: false` whenever something that should count was not read. Net is
withheld while a debt is unpriced, a lending protocol did not answer, or a wallet is not proven. Coverage names each network and
protocol with its state.

**One price policy.** A verified Chainlink feed first, then CoinGecko by exact contract or mint, then the protocol's own oracle for a
position asset neither can price. Never by symbol. Prices without a time, or older than the policy allows, value nothing.

**Tokens outside the catalog.** They are listed, and count only with at least $10,000 of stated reserves and a value no larger than
those reserves. Text that lures or copies a known symbol marks a token as suspected spam: counted apart, never hidden without
saying so. Discovery never makes a token executable, and a discovered token is in no picker or percentage.

**Which wallets.** The caller decides. On the web: the connected wallets, then the wallets this browser proved or the account holds.
Telegram: the wallets of the portfolio grant. MCP: the wallets proven at `/connections`. The three sets can differ, so the same total is
promised for the same wallets only. A wallet that is not proven gets its public balances and no positions.

**Limits.** 20 s for reads and about 10 s more for prices. One slow network or protocol costs only itself. Balances are held 30 s when
complete and 5 s when not. A settled transaction drops the wallet's entries. Up to 180 tokens outside the catalog are read per
network; past that the network is partial.

### What can be used

`balanceSources` splits each balance of the snapshot into free, reserved, network fees, frozen, protected, unusable and unknown. The
parts add up to the balance in base units, and their values to the row's cents. A source also carries the least and the most that can be
free. They differ when an operation was sent and nobody knows its result, or when FloFi's records were not read. `spendCheck` answers
"do I have enough" from one source at a time and says "not known" between the two bounds. The same asset on several networks is one line
only where `issuerAsset` proves the issuer. The chat, Telegram, the Portfolio page, `get_portfolio` and the idle balance Guardian share
this subtraction. The figure is an estimate: Simulate, Review and the wallet decide. See the
[build record](../builds/BUILD-FLOFI-UFA-002.md).

### Why the chat used to refuse

"Quanto que eu tenho no meu portfolio?" was answered with "FloFi cannot show that here". Three causes had to meet:

1. The phrase matcher on the web needed the ask word right next to the verb. "Quanto tenho" matched, "quanto que eu tenho" did not.
   On 169 ways to ask it recognised 28, while Telegram's separate matcher recognised 153.
2. What it missed went to the model, which had no portfolio tool on the web. Telegram had one.
3. The prompt told the model to say FloFi cannot show what no tool returns. It did as told, on both providers.

Earlier fixes added phrases to one of the two matchers. The fix was structural: one classifier for both surfaces, a tool with no
figures in it that lets the model ask FloFi to show the report, and a check after the model that replaces a refusal with the report.

BUILD-FLOFI-AI-ORCHESTRATION-001 finishes it. With the agent on, a typed question goes to the model, which calls `show_portfolio_report`
or `show_portfolio_yield`, and FloFi reads and draws the report. The classifier and the check after the model serve pressed buttons, turns without an
agent and a failed provider. The model never receives a figure on any of these paths.

## 2. Yields

| Piece | File | What it does |
| --- | --- | --- |
| Contract, parsing, order | `domain/yield-market.ts` | `YieldMarket`, percent APY as exact decimal text, null is not zero |
| Can FloFi act on it | `domain/yield-execution.ts` | `EXECUTABLE`, `CLOSED_NOW` or `RESEARCH_ONLY`, by exact identity |
| Against a portfolio | `domain/yield-comparison.ts` | Idle assets, current positions, alternatives, gross difference |
| Service | `server/yield-service.ts` | `yieldService(env)`: `markets`, `byId`, `history`, `health` |
| Outside provider | `server/defillama-yields.ts`, `server/yield-provider-config.ts` | Off by default |

**Two sources.** `FLOFI_ONCHAIN` is always on: Aave V3 on Ethereum, Base and Arbitrum One, Kamino Lend and Jupiter Lend on Solana, read
from the chain. `DEFILLAMA` adds every other market of FloFi's networks, daily history and reward estimates when the owner enables it.
When a provider row is proved to be a market read on chain, the two are one row: the chain states the rate, the provider's figures are
kept apart and named.

**Why the provider is off by default.** DefiLlama's documentation says the free `/pools` and `/chart` endpoints are deprecated and will shut
down; the replacement needs a paid plan. Its terms (24 June 2025) limit use to personal, non-commercial purposes and forbid republishing
without written consent. So the default is `off`, and on 2026-12-23 the owner chose to launch that way. Turning it on is the owner's decision, per
deployment, and needs no release of code. Everything except broad discovery and history works without it.

**Executable means proved.** The contract address or mint, the market and the network must match FloFi's registry, the deployment must
serve the flow, and the reserve must be open now. A provider, a symbol or a model never decides it. An executable market opens the
ordinary request ("Supply USDC to Aave on Base") and goes through the same compiler, simulation, review and signature as any other.

**Words.** Figures and short labels, one line for the source and its time. Results are sorted, not recommended. The highest rate is never called the best or the safest. Unusual rates sort last. A
comparison states a gross yearly difference and says that costs are unknown unless each one was verified.

**In the chat.** With the agent on, the model reads the question, in any language, and calls the yield tools below. Without it, or when the provider
fails, one reader (`domain/yield-chat.ts`) takes "where can I earn on USDC?", "compare Aave and Kamino", "what does the 2nd pay?",
the history of a market and "where can my own assets earn?", in English and Portuguese, on the web and on Telegram.
A follow-up means the list on screen. Only market ids are kept, and every rate is read again. A deposit in a listed market becomes the
ordinary request, checked against the protocol and network that were asked for: when they disagree, FloFi asks. The model has the same reads
as tools (`server/copilot-yield-tools.ts`): it receives public figures, the person sees FloFi's own card, and a rate it writes that no tool
read is removed. For the person's own assets it can only ask FloFi to show the answer, and it never receives what the answer says.

**Upstream budget** (provider on): one list request an hour per process, about 13 MB and streamed under a 40 MB cap, revalidated with its
ETag. One request per pool chart an hour. Served as stale for up to 6 hours, then unavailable. Three failures open the circuit for 15
minutes; a refusal pauses every request for 15 minutes or the longer `Retry-After`, up to an hour.

## 3. Conditions

A price rule may hold one condition, as before, or an expression of several. The expression lives in `definition.expression` of the same
rule, evaluated by the same worker, with the same limits, proposals, notifications and history. There is no new table and no migration.

```
Expression  = { version: 1, checkEveryMinutes, root }
root        = IS (a comparison) | DURING (a time window) | AND | OR | NOT | SUSTAINED (true for at least N minutes)
Limits      = 8 comparisons, 16 nodes, 4 levels, 7 days of sustained time
```

| Family | Metrics |
| --- | --- |
| Market | price, change from a reference, difference between two assets, distance of a coin from its currency (dollar, euro, real) |
| Price history | change, volatility, EWMA volatility and beta over a stated number of days, from daily closes |
| Yield | APY, base APY, rewards APY, APY difference, TVL. TVL change only with a provider that has history |
| Portfolio | balance, its value, the same asset added over the wallet's networks, share of an asset or network, value outside positions, value in DeFi, debt, net value |
| Position | health factor, loan-to-value, distance to liquidation, APY, value, fees to collect, in its price range |
| Time | a daily window in the rule's time zone |

**Price history** (`domain/price-series.ts`, `server/price-history.ts`) reads CoinGecko's daily closes, taken at 00:00 UTC, one request per asset and day. The window is stated by the person, 7 to 90 days (beta from 14), and is
never chosen for them. Returns are logarithmic, only between two consecutive days, and two assets are compared on the same days. Volatility is the sample deviation times √365. EWMA weighs each return by 0.94 per day of
age, normalized. More than one day in ten missing, a newest close older than two days, or a price that did not move is unknown, never a figure. None of them is a forecast.

**Added over networks** (`TOTAL_BALANCE`, `TOTAL_BALANCE_USD`) is one asset of one issuer, by the exact address of each network, from one snapshot. Each row counts once. A network that could not be read makes it unknown.
Bridged or wrapped versions are other assets.

Not offered, because no source states them to a server: the private balance in Cloak, which lives in the person's unlocked browser. Conditions about each position of a wallet, one by one, are
[Position Guardians](POSITION-GUARDIAN.md).

**Written in plain language.** "Notify me if ETH is below $3,000 or BTC is not above $90,000, only on weekdays" is described by the model in closed
fields (`propose_automations`, up to three rules a call): comparisons, times, ALL, ANY, NOT and HOLDS as a flat list of nodes, a trade, a schedule and limits.
FloFi's compiler (`domain/automation-rules.ts`) resolves each part and builds the expression above, checked by the one validator every surface uses. It
understands nothing: a part that is missing or does not read goes back to the model with a code and a field, and only the person can give a missing value. A
number that is not in the person's messages is marked beside the proposal. An asset written nowhere, beside a written one that nothing uses, is asked about, and so is
an amount to spend that nobody said. Two alerts that do not depend on each other are two rules. A position or token that
can be several of theirs is a choice of buttons, and the model does not see it.

Without an agent, or for a read when the provider failed, FloFi's own reader (`domain/condition-authoring.ts`) takes the sentence in English and
Portuguese as before: every word becomes a part of the condition, is asked about, or is named as something FloFi cannot check.

The proposal shows the whole sentence, the values now and where they are read from, and Create saves exactly that expression. A message can change it ("make
it 2,800", "troca o e por ou"). A saved one is changed by naming only what changes (`change_automation`): `domain/automation-changes.ts` keeps the rest and
its ids, computes "by 100" and "to 100" apart, and a card shows before and after. Telegram answers with the sentence and a
link that opens the Automations form filled in. The link holds no address, holding or position, is validated again when it opens, and creates
nothing by itself. A token in it keeps its symbol only when an official list gives that symbol to its address.

**Three answers.** Every comparison is true, false or unknown, combined as in Kleene logic: false decides an AND, true decides an OR, and
otherwise unknown stays unknown. A figure that was not read, is too old, is partial or is missing is unknown. **Unknown changes no state,
consumes no crossing, creates no proposal and authorizes nothing.** No code is generated or executed: an expression is data read by one
closed walk.

**Age.** Prices keep their source's bound. A rate or balance read on chain: 10 minutes. The provider's list: 3 hours. Its history: 2 days.

**Sustained time** is stored with the rule version in `trigger_state`. It survives a worker restart. It starts again after an edit, a resume
or a gap longer than two checks. After a gap it stays unknown until the whole time was watched, so downtime never creates a second proposal.
In a new rule the time counts from the first check: that is enough to wait for it, and never enough to say that it did not hold, so under a
"not" it is unknown too. A part whose time was complete before a pause or an edit waits for a new crossing.

**A condition grants nothing.** When it holds, FloFi records one occurrence and asks the owner. When the owner opens it, the expression is
evaluated again: `CONDITION_NO_LONGER_MET` or `CONDITION_UNKNOWN` refuse it. Simulation, review and the wallet's own signature follow as
always. An expression can never be delegated.

**Scheduling.** The worker's sweep finds due rules every 60 seconds, as before. Rules that watch the same thing share one read for 30
seconds; a wallet's snapshot is shared only among that owner's rules. Two portfolio reads run at once per process, so many wallet rules due
together can read unknown until the next check.

**Privacy.** Comparisons on a wallet are marked private. The owner sees their values. Notifications, explanations and MCP withhold them, and
MCP also withholds whether such a rule holds. A Guardian's alert may carry them to a Telegram chat that holds the portfolio consent.

## 4. Boundaries

- A figure of a person's money never enters a prompt, a tool result, a transcript, memory or a log. The model can only ask FloFi to show a
  private report.
- Provider text is untrusted data: control and invisible characters are removed, length is bounded, and no provider text reaches an error.
- An address nobody proved in this browser gets public balances only, at most 20 snapshots a minute per client.
- Addresses go to the deployment's RPC providers and, for tokens outside the catalog and the History, to Alchemy. CoinGecko receives contracts
  and mints. DefiLlama receives no address of a person.
- Only `server/defillama-yields.ts` names the provider's host (`server/provider-boundary.test.ts`).
- Cloak balances live in the person's unlocked browser and are never part of a server snapshot, which says so.

## 5. Configuration

No migration. Two optional variables, both unset by default. See [ENVIRONMENT.md](../deploy/ENVIRONMENT.md).

| Variable | Value | Where |
| --- | --- | --- |
| `FLOFI_YIELD_PROVIDER` | `off` (default), `defillama-free`, `defillama-pro` | Vercel, Railway API and Railway worker, the same on all three |
| `FLOFI_DEFILLAMA_API_KEY` | secret, for `defillama-pro` only | the same three |

`GRYLOO_ALCHEMY_API_KEY`, already used by the History, also finds ERC-20 tokens outside the catalog. Without it the portfolio says those
tokens were not looked for.

## 6. Known limits

- Six wallets per snapshot. The rest are counted, not read.
- Robinhood Chain has no indexed token source: tokens outside its catalog are not found.
- Rewards to claim are read from the programs of Aave, Kamino and Raydium, listed apart from every total, and said to be unread when they are. A rewards **rate** is the provider's, when it is on, and is never added to the chain's rate.
- Where a lending flow is switched off in a deployment, net value is withheld on that network, because a debt there could not be seen.
- Telegram and MCP know the lending markets FloFi reads on chain. For another protocol, a condition is written on the Automations page.
- FloFi's own reader, used without an agent, asks about numbers in words ("three thousand"), "up 10%" and "20% below now", and reads no Spanish.
- Private (Cloak) balances are shown by the Portfolio page from the person's own browser and are not in the snapshot.

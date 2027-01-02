# BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001

One pull request over `main` at `d4511e7d` (#422): Avalanche ready to be turned on, fewer and shorter RPC reads, the fee said as it is charged, and two parts of KAN-158 added on 2027-01-01: a workflow that stops halfway, and an answer in the chat that was read as amounts. Nothing was activated, no variable, hosted setting or record was changed, and nothing was signed or sent.

## 1. Avalanche: ready to be turned on

With `NEXT_PUBLIC_FLOFI_AVALANCHE=on`, the unit suite of unmodified `main` had 106 failures of 23,102. Each was read: **none was a product defect.** All of them compared a list, a count, a generated document or a text with the default build's.

They now follow the registration (`whereAvalanche`), so the same suite certifies both builds. What is still left out on purpose is written in the tests by name: automations, yields, FloFi Wallet, market data and history, batch payments, liquidity, a bridge that starts there, and collecting the FloFi fee in AVAX.

| Unit suite | Passed | Failed |
| --- | --- | --- |
| On, before | 22,994 | 106 |
| On, after | 23,137 in the full run | 0 left, as said below |
| Off, after | CircleCI runs it on this pull request | |

The full run with the network on (2027-01-01) had 42 failures. 36 were tests over their 5 seconds on a loaded computer, and one followed from such a delay; all of them passed when run again. Three of them need more than 5 seconds on that computer even alone, on unmodified `main` too, and passed with a longer limit. One was a sentence this pull request had dropped ("Nothing is retried automatically"), put back. The other four need a real network or Anvil and are not part of the unit suite. 172 tests were skipped there: they ask for PostgreSQL or an explicit flag, and are no pass.

- **The logo.** Avalanche and AVAX had a monogram. They have their mark now, in the app and on the landing. The landing names the network only in the build that turns it on, so it never announces one that does not work. Source and digest: `public/brand/crypto/sources.md`.
- **The chat's prompt.** It was estimated at 160 more characters. Measured, the instructions grow by 340 on each channel, the lean tools by up to 36 and the opened ones by up to 72. The test's ceiling grows by that and only where the network is registered. The default build's ceilings did not move.
- **Generated documents** (`openapi.json`, the capability and settlement matrices) state the default build. With the network on, the test compares everything but the network's own entries.

### Turning it on, after the merge

The steps, and the way off, are in [BUILD-FLOFI-AVALANCHE-001](BUILD-FLOFI-AVALANCHE-001.md#turning-it-on-and-off). Step 1, the Alchemy endpoint, is already set in the three environments (validated by the operator, not read here). What is left, in order:

1. Merge and deploy with everything off. Nothing visible changes.
2. `NEXT_PUBLIC_FLOFI_AVALANCHE=on` in the API and the worker, and then in the web with a **new build**: it is inlined.
3. `GRYLOO_AVALANCHE_MAINNET=live` in API, worker and embedded web.
4. Look at the landing's logo, the Portfolio, quotes, Simulate and Review.
5. `GRYLOO_AVALANCHE_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`: the owner's decision, with real funds.
6. One small transaction of each kind by the owner.
7. In its own pull request, regenerate the public API document and the matrices with the network in them.

## 2. RPC

The dedicated profile (25 ms between starts, six at once) is an operator setting, made apart. **Its gain is not in these figures: before and after run with the same profile.**

- **The chain and Multicall3 are asked once.** The snapshot, token discovery and the position scan asked the same endpoint for its chain and for the same contract code on each visit (`server/endpoint-memory.ts`). The chain is kept for a minute, for display reads only. The code of immutable contracts is kept for ten minutes, as the fact cache the swaps use. Another endpoint is another key: it is verified before its first read.
- **Never kept:** another chain, a failure, no code, a code other than the pinned one, an account's code, an EIP-7702 delegation, balances, allowances, prices, quotes, blocks. A Review, a signature, an execution and a reconciliation ask for the chain themselves, as before. `GRYLOO_DEPLOYMENT_FACT_CACHE=off` turns this off as well.
- **Identical reads in one Review envelope travel once** (same method, parameters, block, caller and moment).
- **Independent reads go side by side.** The Portfolio's balance chunks, all of one block, and the reads Aave's Review already asked for together. Steps that wait for an earlier answer still do. Only where the profile allows more than one at a time: a public endpoint keeps its pace.

### Measured locally

A simulated node that takes 60 ms to answer, over the real clients: `FLOFI_RPC_MEASURE=1 pnpm exec vitest run apps/reference-dapp/src/server/rpc-read-efficiency.test.ts --reporter=verbose --silent=false`. One idle machine, two runs of each, which differed by 3% at most; the second is shown. **These are not production figures**, and no production load test was made.

| Read | Endpoint | Calls | Repeated | Most at once | Wait in the queue, summed | Time |
| --- | --- | --- | --- | --- | --- | --- |
| Portfolio and discovery, first visit | dedicated | 9 → 8 | 2 → 1 | 1 → 3 | 0 → 78 ms | 566 → 430 ms |
| Portfolio and discovery, next visit | dedicated | 9 → 6 | 2 → 1 | 1 → 3 | 0 → 77 ms | 557 → 301 ms |
| Portfolio and discovery, first visit | public | 9 → 8 | 2 → 1 | 1 → 1 | 1,512 → 2,071 ms | 2,066 → 1,816 ms |
| Portfolio and discovery, next visit | public | 9 → 6 | 2 → 1 | 1 → 1 | 1,701 → 1,880 ms | 2,255 → 1,500 ms |
| Aave supply Review | dedicated | 30 → 30 | 0 → 0 | 1 → 3 | 8,675 → 3,564 ms | 2,229 → 1,539 ms |
| Aave supply Review | public | 30 → 30 | 0 → 0 | 1 → 1 | 23,937 → 23,908 ms | 4,459 → 4,478 ms |
| A batched Review whose reads overlap | dedicated | 6 → 3 | 3 → 0 | 1 → 1 | 0 → 0 | 62 → 62 ms |

`eth_chainId` goes from 2 to 1 on the first visit and to none on the next. The queue wait is a sum over the reads: in the Portfolio it grows because its chunks now ask together, while the whole takes less time.

Aave's Review makes the same 30 reads: none is redundant, so what changes is the wait. Solana's Portfolio was left alone: its client is serial by design.

To confirm in production, compare the same endpoint's `eth_chainId` and `eth_getCode` counts for equal periods, after the operator's profile change has settled.

## 3. FloFi's fee

Production collects it: the public app says `platformFeeCollection: true`. The Terms still said that the beta charges nothing.

**Policy** (`flofi-platform-fee/v3-80bps-integrated`): 0.80% of the capital a person brings in. Taken out of the amount in a swap, a bridge or a deposit; added on top in a transfer. Capital that an earlier step of the same workflow produced is not charged again.

### Where it is charged, with collection on

| Network | Action | Wallet and mode | How |
| --- | --- | --- | --- |
| Ethereum, Base, Arbitrum | swap (Uniswap) | own wallet, in its own transaction | out of the amount |
| Ethereum, Base, Arbitrum, Robinhood | whole workflow in one batch, no bridge, one step included | EIP-7702 account already verified, or an upgraded FloFi Wallet (not its single transfer), authorized in the Editor | out of a swap or deposit, on top of a transfer |
| Solana | send SOL or a token | own wallet | on top |
| Solana | swap (Jupiter) | own wallet | out of the amount |
| Ethereum, Base, Arbitrum | automatic swap | automation wallet, where the deployment enables its swaps | out of the amount |

On Solana, only when the treasury can receive that token and the transaction has room for it. Otherwise the operation goes without the fee, and its Review shows none.

### Eligible, and not charged: collecting it is not supported

| Network | Action or mode |
| --- | --- |
| Robinhood | swap outside a batch |
| Every EVM network | wrap and unwrap; a send or an Aave deposit outside a batch |
| Every EVM network | batch of an account that would have to be upgraded first; of more than 16 calls, or that cannot be simulated whole; with Circle's USDC gas; prepared again after it expired (except FloFi Wallet's own); with the same asset both swapped and deposited, or the treasury as a recipient |
| Every network | bridges |
| Solana | lending deposits; batch payments and groups signed together |
| Every network | steps of an open run; workflow runs signed on an approval page, asked by MCP or a channel; automatic transfers and deposits |
| Avalanche, testnets | everything |

A one-step Solana swap or send handed to an approval page is not a run: it keeps its own flow, and is charged as above. An automatic swap on Solana is refused while collection is on: it cannot carry the fee.

### Not applicable

Stock Tokens, borrow, repay, withdraw, liquidity, perpetuals, lending compositions and Bitcoin. An action the policy does not know is never charged.

Gas, protocol and bridge fees are not FloFi's. They are shown on their own lines.

### What was wrong, and is fixed

- **The Terms** (clause 8, PT and EN, version of January 1, 2027), the site's FAQ, the developers' page and the chat's answers. They said that nothing is charged.
- **The Canvas Review did not name the fee.** One step on its own showed the budget or the total that included it, without the fee's own line. It shows `FloFi fee (0.80%)` and its amount now. The chat's card already did.
- **A completed workflow could be recorded as a fee on an incomplete one.** The worker starts without the official token catalogs. A completed run of a token that exists only there could not be read back, and was recorded for good as `PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW`. The same happened to a token listed after the worker had loaded its catalog. The worker now reads the catalog again first, and waits if it cannot. Runs that wait no longer use up the pass's limit of 200, so they never hold back later ones. **Rows already recorded were not touched**, and whether this explains each of them was not checked: it needs the production ledger.

A fee on a workflow that really stopped is also possible, and expected: it travels in the step's own transaction. When the steps are signed one at a time and the second fails, the first and its fee have already happened.

No double charge within a transaction, no amount signed other than the one in the Review, and no deduction that does not reach the treasury was found by reading the code. Real receipts were not compared.

### For the owner to decide

1. **Steps signed one at a time are each charged**, also on capital an earlier step produced: swap 100 USDC to SOL and then send that SOL pays 0.80% twice. This is the recorded decision 5 of [BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001](BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001.md), and it is at odds with charging only what is brought in. It was kept, and the Terms say it.
2. **A refund** when a workflow stops after a charged step: there is no rule. None was written.
3. **Charging where it is not supported yet**: each row above is a commercial decision.
4. **Telling people.** Clause 14 of the Terms promises a notice on the site and by email of a material change. This one is for the people responsible to assess. Nothing was sent or published.

Also seen and left: "Max" on a plain EVM send holds back the 0.80% that is not charged there (it stays in the wallet).

## 4. KAN-158: a workflow that stops halfway

**The case** (comments 10401 and 10402). Six steps. The swap of 0.005 SOL delivered 0.30112 USDC. The bridge from Solana to Arbitrum then showed "Cancelled" with no reason, and the summary said that no funds had moved.

**Why the bridge stopped.** From the run's own record and the API's log, read only, for that run alone:

| UTC | What happened |
| --- | --- |
| 19:55:03 to 19:55:08 | simulated, reviewed and prepared; the route was Relay |
| 19:55:10 | the wallet's answer arrived, was refused as `UNIVERSAL_TRANSACTION_CHANGED`, and nothing was broadcast |

Nobody cancelled it. Phantom had changed the transaction after the Review: two of its Lighthouse checks before the deposit, two after it, and a compute limit of 42,656 in place of 30,748 at the same price. The payer, the signers, the validity window and the deposit were the reviewed ones. FloFi accepts such checks only after the reviewed instructions, and this deposit authorizes no change of its fee settings. The refusal is what the rule says.

**What was wrong, and is fixed**

- **It read as cancelled.** It is "not submitted" now, with the reason the record proves: which setting the wallet changed, from what to what.
- **There was no way on.** The step offers "Refresh & review": a new quote, a new Review and a new signature for that step alone. The steps that are done are never offered again.
- **The whole spoke with the words of one step.** In a workflow with finished steps, Execute and the chat now say that it is partially completed, that those steps moved their funds and are not repeated, and where to continue. "Continue from step N" is said only where the page has the button for it.
- **A bridge declined in the wallet** offers the same "Refresh & review", as a swap or a transfer already did.
- **0.5 USDC became 0.30112.** A step spends at most what the step before it delivered. That rule is right and did not change, and there was a new Review. What was missing was the difference: the card and the next step now say "You asked for 0.5 USDC. Step 1 left 0.30112 USDC, so this step uses 0.30112 USDC."
- **Uniswap, left over from #422.** A collection, a withdrawal or an exit that completed is proven again after a reload with another step added. Only the record of an opened position was accepted. Today the editor keeps a position operation in a workflow of its own, so this is met by one reopened after a reload and by a plan that already mixes them.

### For the owner to decide

**Accepting what Phantom did here.** The next deposit can be refused for the same reason: the same wallet may add the same checks. Two rules would have to change, both about which signed bytes FloFi broadcasts:

1. Lighthouse checks also *before* the reviewed instructions, decoded and read-only as the ones after them.
2. The fee ceiling of KAN-163, which liquidity on Orca already has, for the bridge's deposit: shown in the Review and authorized, and never passed. In this case the difference was 596 lamports (0.0000006 SOL).

It was not done: it changes what a signature authorizes.

## 5. KAN-158: "only steps 1 to 4"

The chat offered to build only steps 1 to 4 and read the answer as the amounts 1 and 4 (comment 10399). The model had understood. What misread it was FloFi's check that an amount is one the person wrote. It already skipped "step 2"; it now skips a list or a range of steps as well, and a range the chat itself has just numbered ("1 a 4"). A figure with its token is still an amount ("steps 1 and 2, 4 SOL"), and so is "change step 1 to 4". No model call, route or architecture was added. Tested in PT and EN with a scripted model; a live model was not run.

## Limits

**Not covered here**

- A bridge deposit from Solana through Phantom can still be refused, until the owner decides section 4.
- No wallet, live model or production node was used. The timings are of a simulated node on one computer.
- In a list of steps, an amount that happens to be the next number ("steps 1, 2, 3 each") is read as a step.
- The stopped workflow was tested, not seen in the real Canvas with a wallet. The landing and the Terms were seen at 390 and 1440 px.
- The Avalanche logo is on the landing only where `NEXT_PUBLIC_FLOFI_AVALANCHE=on`.

**Found and left as they were** (older than this pull request)

- Borrow, Repay and Withdraw are recorded as divergent when the node has the receipt but not yet the transaction.
- A failed run whose proven fee has no decimals, with its catalog missing, is recorded as waived.
- A token taken off the official list, or a run on a network no longer registered, waits in the ledger for good.
- "Max" holds back 0.80% on a plain EVM transfer.
- A step that reverted on chain, or a request declined after its approval had landed, has no button to go on from there: only "Create new workflow".
- Portuguese amounts in the older rows of a step (and in the new sentence beside them) use a decimal point.
- The chat's sentence for a stopped step speaks of "steps before it" and "after it" at the first and last step too.
- The record of a completed step is matched by workflow and step, not by the step's full content; the saved pointer is.

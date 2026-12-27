# BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002: Solana's gate, and the rewards and fees positions are owed

Branch `claude/festive-wright-l6upuv`, from `origin/main` `c4ee2439` (merge of [PR 385](https://github.com/FloFi-xyz/FloFi/pull/385), certified). Two independent blocks, P01 and P02. Paths are relative to
`apps/reference-dapp/src` unless they say otherwise. No migration, no new variable, no new contract. Nothing was merged, deployed, signed for a real network or changed on a hosted service.

## 1. Result

| | State |
|---|---|
| **P01** Automatic payments and swaps on Solana | **Blocked, as before.** Privy still cannot hold what one transaction adds up to. The way out that needs no new program or key is written, partly proved and **waits for the owner's approval** ([ADR-0013](../adr/ADR-0013-solana-reserved-runs.md)) |
| **P02** Rewards of Kamino Lend | Read, per obligation |
| **P02** Rewards of Jupiter Lend | Stated for what they are: paid into the deposit, nothing to claim |
| **P02** Raydium: fees up to now, pool rewards, locked positions | Read |
| **P02** Impermanent loss and earned fees | Extended to positions reduced in FloFi. Everywhere else still "not known" |
| **P02** In Portfolio, chat, Guardian, Telegram and MCP | One snapshot, the same figures |

<a id="p01"></a>
## 2. P01: Solana

**The gate failed again, on current sources.** Privy evaluates each instruction alone. Its newest SDK (`@privy-io/node` 0.43.0, 2026-12-04) has four Solana conditions, all about one instruction; adding up signatures is still EVM only;
its policies cannot evaluate its own swap action. The details and links are in ADR-0013. So `FLOFI_AUTOMATION_WALLET_SOLANA` stays ignored on a real runtime and the adapter refuses, exactly as build 003 left it. No code of the blocked path changed.

**What was looked for and found.** Privy's conditions do reach the **source account** of a token transfer, and the time. If each run waits in its own account, with exactly its amount, the SPL Token program itself refuses a second one, and a time window
per run keeps two runs from being signed together. By design that holds scheduled payments; Privy's half of it has no real answer yet. It does not fully work for swaps or for a price trigger that repeats. It changes how the owner funds an automation, so it was not built.

| Evidence | Kind |
|---|---|
| Two valid instructions that exceed one run are signed by the documented rule, for a SOL payment, a USDC payment and swaps both ways, and refused only by FloFi's own reading | Local test, provider double |
| Two transfers from a reserved account are undone whole; one pays exactly one run; closing a SOL account twice is undone | Local virtual machine with the real SPL Token program. No network, no funds |
| Privy accepts or refuses any of it | **None. No real provider answer exists** |

**Prepared for the owner:** `delegation/automation-wallet-solana-acceptance.ts` prints the policy and every unsigned transaction with the expected answer, for a test app with an empty wallet. Nothing Privy signs there can be executed, because the
blockhash is no block's. `solanaAccepted` says yes only if Privy refuses the deciding cases for the policy too; an error is no refusal. A test reads the SDK FloFi has installed (0.36.0) and fails when an upgrade brings a total for Solana signatures or another condition.

**The 0.80% fee** stays as it is: collected on manual Solana swaps, and part of no automatic one, because there is none.

<a id="p02"></a>
## 3. P02: what positions are owed

| Item | How | Source |
|---|---|---|
| Kamino rewards | The farms program's own arithmetic at the chain's own time, less its fee on a claim. The farms of its deposits and debts and of the three reserves FloFi registers, each once. Read beside the obligation in two requests, 3 s at most and never past the fifth second of the read | [Kamino-Finance/kfarms](https://github.com/Kamino-Finance/kfarms), `farm_operations.rs` |
| Raydium fees and rewards | Growth inside the range from the pool, both ticks, the position and the clock, all of one slot. A reward is never more than its vault holds | [raydium-io/raydium-clmm](https://github.com/raydium-io/raydium-clmm), `tick_array.rs`, `pool.rs`, `personal_position.rs` |
| Raydium locked positions | The wallet's fee NFT names the lock, the lock names the position, and the locking program holds the position's NFT. Any link missing and the position is not shown | `@raydium-io/raydium-sdk-v2` 0.2.89-alpha |
| Aave rewards | The reader of build COMPLETE-001, unchanged. Its answer is now in the portfolio too, not only in the Guardian | `server/aave-rewards.ts` |
| Impermanent loss | FloFi's own withdrawals after the opening are chained: the liquidity each one says it left has to match. What is left is compared with the same share of what went in | `server/position-openings.ts` |
| Total of fees collected in FloFi and still to collect | What each FloFi run paid beyond principal, plus what waits now, at today's prices. Its name says what it counts, because a collection made elsewhere leaves no trace here. A new figure of the pool Guardian | same |

**Checked against the protocols' own code.** Test accounts are written with Kamino's and Raydium's own published encoders, and the amounts are compared with their own functions. Those values are synthetic.

**Read once on mainnet, on 2026-12-27**, public accounts only, no key and nothing sent. No address is kept here.

| Read | Result |
|---|---|
| Kamino Main Market | 58 reserves, 27 farms, all decoded. 7 were paying, and none of the 27 follows the oracle price |
| 3 real Kamino stakes, against Kamino's own function | equal, one of them above zero (12,750,078 units both ways) |
| 6 real Raydium positions of pools that pay a reward, against Raydium's own SDK | fees and rewards equal in all 6, above zero in 2 |
| A real locked Raydium position, from the wallet that holds the fee NFT | found and marked locked. The position recorded 0 fees and was owed 1,144,351 and 67,070 units, which is the gap this build closes |

**What each surface says**

- Never in a total: rewards and fees are apart, as fees already were. Liquidity locked for good is listed with its value and is in no total, because nobody can take it out.
- **Zero, unknown and partly known are three things.** Zero is said only when the program said so. Unread rewards are named ("The rewards of these positions could not be read"), and make the sum partial. A figure that is the least there is shows "≥".
- A reward that the protocol does not let be claimed yet says so, and does not count for an alert on what can be claimed.
- No model call was added. The chat answers these questions with the same content-free tool.
- **Guardian:** "rewards to claim" now works for Kamino loans and Raydium positions, beside Aave. "Total of fees collected in FloFi and still to collect" is new. Asking for either where it cannot be known is refused with the reason.

## 4. Not done, and why

- **Claims, exits, rebalancing on their own:** not in scope. FloFi has no claim action.
- **Points and campaigns** outside a protocol's program (Merkl, Kamino seasons, Jupiter promotions): no verifiable on-chain source. Not mentioned as zero anywhere.
- **Rewards left in the farm of another Kamino reserve** after the obligation left it: not looked for. Those of the reserves FloFi registers are. Nor are those of an obligation that was closed.
- **Token-2022 transfer fees:** a token that charges one pays its owner a little less than the fees and rewards shown for a Raydium position.
- **Kamino farms priced by its oracle:** only what they already issued is stated, as the least.
- **Liquidity added after the opening, or changed outside FloFi:** still no benchmark. Rebuilding it needs the chain's full event history.
- **Rate of return of a position:** not calculated. Nothing gives it without assuming a cost or a period.
- **Orca:** fees stay the recorded ones. The request named Raydium.
- **Raydium farms (staking of the older pools):** not read. A concentrated position is not staked: its rewards are the pool's, which are read.
- **Aave rewards** are asked only where the wallet has a position now. What an account still has to claim after it withdrew everything is not looked for, and the page does not say so.
- **Known before this build and left as it was:** a wallet with more than 100 automation permissions sees the newest 100 when it chooses an automation wallet.

## 5. Migrations, variables, order, rollback

No migration and no variable. Order: **worker, API, Web**, so that nobody can save a Guardian the worker cannot read yet. An API from before this build says nothing of Kamino rewards, and the page then says that they could not be read.

Rollback is the previous deployment, and nothing is stored in a new form, with one exception: a Guardian saved with a new figure (the total of fees, or rewards of a pool). An older worker cannot read any of its conditions, so **that whole Guardian stops watching, without
telling its owner**, and looks again every hour. It goes on by itself when the worker is forward again. A Guardian of rewards on Kamino keeps running and finds them unknown.

## 6. Review and checks

One round of the eleven reviews the impact report requires, three at a time, read only. Every finding was checked in the code first.

| Review | What it changed |
|---|---|
| Security, liquidity | A pool anyone can open cannot raise an alert with a token of its own: that reward has no price unless FloFi lists the token. Locked liquidity left every sum. A huge mint account or a node that does not answer cannot take the positions with it |
| Lending | Rewards still owed after leaving a registered reserve are read, and waiting for them never costs the positions their time. What can be claimed now and what cannot yet are two amounts |
| Automations | A figure the protocol does not state no longer shows as "could not be read". The new fees figure says what it counts, so it works above and below. A figure that could never be read is refused when the Guardian is made or edited |
| Protocol integrations | The extra Raydium reads follow the time the scan really has. "At least zero" is partial and not "nothing to collect" |
| Workflow | A registered reserve in use on one side is asked about on both. No new data reaches Simulate, Review, signing or reconciliation |
| MCP | Positions say `locked` and their rewards. The sum is partial when a protocol did not answer |
| Chat | Somebody whose only MEME is in locked liquidity is not told that they have none. Actions are offered only where there are any |
| Wallet execution | `solanaAccepted` takes only a refusal for the policy, of every case. Selling SOL twice is asked as two whole runs. ADR-0013 names two more things a stolen key could do |
| Frontend | "Partial" has its reason also without a mouse, an unread reward is a dash, and the Guardian form offers to prepare nothing on Raydium |
| Infrastructure | The new suites are required, one test no longer depends on the speed of the machine, and the order of deployment is worker first |

Not changed after a review, on purpose: Aave rewards left behind by a wallet with no position there are not looked for (section 4), and an alert on the rewards of a farm that follows Kamino's oracle price may not clear by itself after a claim. None of the 27 farms read
was one of those.

**Checks:** the affected unit suites and PostgreSQL suites, the types of the whole app and a production build ran locally. The page was looked at on desktop and on a phone, with invented figures. CircleCI certifies the revision.

**Not checked:** Privy with a real app, the readers under real load, and the alerts with real messages.

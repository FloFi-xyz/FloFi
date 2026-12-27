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
blockhash is no block's. `solanaAccepted` says yes only if the deciding cases are refused too. A test reads the SDK FloFi has installed (0.36.0) and fails when an upgrade brings a total for Solana signatures.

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
| Fees earned since a position was opened | What each FloFi run paid beyond principal, plus what waits now, at today's prices. It is the least there is, because a collection made elsewhere leaves no trace here, so it can prove "more than" and never "less than". A new figure of the pool Guardian | same |

**Checked against the protocols' own code.** Test accounts are written with Kamino's and Raydium's own published encoders, and the amounts are compared with their own functions. Values are synthetic: no live account was read.

**What each surface says**

- Never in a total: rewards and fees are apart, as fees already were. Liquidity locked for good is listed with its value and is in no total, because nobody can take it out.
- **Zero, unknown and partly known are three things.** Zero is said only when the program said so. Unread rewards are named ("The rewards of these positions could not be read"), and make the sum partial. A figure that is the least there is shows "≥".
- A reward that the protocol does not let be claimed yet says so, and does not count for an alert on what can be claimed.
- No model call was added. The chat answers these questions with the same content-free tool.
- **Guardian:** "rewards to claim" now works for Kamino loans and Raydium positions, beside Aave. "Fees earned since it was opened" is new. Asking for either where it cannot be known is refused with the reason.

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
- **Aave rewards** are asked only where the wallet has a position now.
- **Known before this build and left as it was:** a wallet with more than 100 automation permissions sees the newest 100 when it chooses an automation wallet.

## 5. Migrations, variables, order, rollback

No migration and no variable. Order: API first, then worker and Web, as usual. An API from before this build says nothing of Kamino rewards, and the page then says that they could not be read. Rollback is the previous deployment: nothing is stored in a new form, except
that a Guardian created with a new figure is read by an older worker as a condition it does not know, and waits.

## 6. Review and checks

REVIEW_TABLE

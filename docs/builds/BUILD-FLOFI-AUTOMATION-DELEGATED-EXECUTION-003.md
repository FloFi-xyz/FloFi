# BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-003: the FloFi fee on automatic swaps, and Solana's total

Branch `build/flofi-automation-delegated-execution-003`, from `origin/main` `b26ae0ae` (merge of [PR 380](https://github.com/FloFi-xyz/FloFi/pull/380), certified). Scope is P01 to P03 of the owner's request.
The decision is the third amendment of [ADR-0012](../adr/ADR-0012-automation-wallets.md). Paths are relative to `apps/reference-dapp/src`. No migration, no new variable, no new contract. Nothing was merged, deployed, signed for a real network or changed on a hosted service.

## 1. Where each family stands

| | Implemented | Tested with doubles | Read-only on public networks | Validated on the real Privy | State |
|---|---|---|---|---|---|
| Swaps on Base, Ethereum, Arbitrum One, with the 0.80% fee | yes | yes | yes, the exact shape on each network | **no** | Off by default. Can be turned on after the runbook's §4 passes |
| Solana: refusing more than one run in a transaction | FloFi's own check only | yes, and also that Privy's rules as documented would **sign** it | not applicable | **no** | **Blocked in code.** Privy cannot hold the total |
| Sends and Aave deposits of #379 | unchanged | yes | - | as before this build | Unchanged |

"Tested with doubles" says nothing about how Privy behaves. CircleCI on the last commit certifies the code, not the provider.

<a id="p01"></a>
## 2. P01: the fee

**What blocked it.** The fee has to be in the swap's own transaction, or it could be charged for a swap that failed, or skipped. The router does that with `multicall(uint256,bytes[])`, a list of encoded calls that a policy cannot read.

**What solved it.** The list does not have to be readable if there is only one it can be. Its count, offsets and lengths are fixed, and each call starts 28 bytes into a word, so its length and selector end one word and every argument after them is whole.
The call is then 24 words (22 when ETH is sold). The policy names a function with those words whose selector is the router's `0x5ae401dc` (`swapWithFee_wre1ddr1`, `swapEthWithFee_5o1qxgr1`, found by search, as #380 did) and gives each word its condition.

| Word | Condition |
|---|---|
| Count, offsets, lengths, selectors, padding | equal |
| Both tokens, owner, net amount, fee (twice), treasury, price limit | equal |
| Least to receive | at least the owner's |
| Deadline | at most the last day |
| Pool of the pair | free, as in #380: the router only reaches pools of its own factory for this pair |

- **Amounts.** `platform-fee/policy.ts`, `DEDUCTED`: 100 USDC is 0.80 of fee and 99.20 swapped, in whole native units. Gas is apart. There is no second rate, treasury, switch or ledger.
- **Bound at every step.** The fee, its treasury and policy are part of the calls (`SwapCall.fee`) that the owner's wallet signs and Privy's policy is made from, and of the limits the passkey signs (`limits.platformFee`). The plan of each run must repeat them.
- **Checked again** before each signature and each broadcast (`automation-wallet-fee.ts`): switch off, another treasury or another policy stops the run with `PLATFORM_FEE_CHANGED`. Nothing is swapped without the fee instead.
- **Not twice, not alone.** One transaction does both or neither. The stored bytes and nonce are the ones of #379, so a second delivery or a restart sends the same transaction or none.
- **Only what settled.** Settlement needs, in the finalized receipt, the net amount in the pool, the exact fee taken and at least that much given to the treasury. For ETH, the wrapped ether's own events show the fee wrapped and unwrapped, and the address paid is
  in the signed bytes: that payment has no event of its own. It is settled for the fee its owner accepted, even if FloFi's changes meanwhile. The settled step keeps the proof, and Admin → Revenue reads it (`platform-fee/ledger.ts`), once, under Automation. That is why there is no migration.
- **Without collection** a new automatic swap has no fee, as a manual one. A permission given that way is never charged later.
- **Too small to charge.** Where 0.80% is less than one native unit there is no fee, as in a manual swap.
- **Screen.** One line with the fee and the net amount in the setup, in the limits and in the history. PT and EN.

**Proof on public networks, read-only.** `eth_simulateV1` with invented addresses and balances, on Base, Ethereum and Arbitrum One: 100 USDC put 99.2 in the pool, exactly 0.8 in the treasury and WETH in the owner's wallet; a minimum too high undid everything, fee included;
0.01 ETH swapped 0.00992 and left the treasury able to spend 0.00008 ETH. Gas was 168,000 to 218,000. Nothing was signed or sent. What the contracts of each network wrote in these simulations, selling USDC, WETH and ETH,
is what the settlement is tested against (`automation-wallet-fee.test.ts`). The whole journey, from the setup to the history, is tested on Base only.

<a id="p02"></a>
## 3. P02: Solana's total

Privy evaluates each instruction by itself. It documents no condition on their number or their sum. Its aggregations are for EVM signatures, over 1 to 72 hours, and count after signing. So two sends that are each allowed are allowed together.

- The double says so too: `instructionPolicyAllows`, the rules as Privy documents them, **signs** the message with two valid sends. A separate oracle (`allowsSolana`) and FloFi's own reading of the message (`exactlyMessage`) refuse it, before any signature or broadcast. Tests cover the valid
  transaction, two sends over the total, an extra or repeated instruction, and another destination.
- That is not enough to turn it on: a stolen key does not pass through FloFi's check. So `FLOFI_AUTOMATION_WALLET_SOLANA` is ignored on a real runtime, with a warning, and the adapter refuses to create the permission.
- On a real runtime a Solana automation says automatic mode is not available there, and nothing is created. What its fee would be is worked out only with the doubles.
- What #380 supports (programs, venues, assets) stays in the code as it was.

<a id="p03"></a>
## 4. P03: readiness

- **Acceptance** is a command, not a description: `delegation/automation-wallet-acceptance.ts` prints the policy and 56 unsigned cases (50 when ETH is sold) for a network, each with the expected answer. The tests run the same cases against the double. The steps, and the case that decides Solana, are in
  [AUTOMATION-WALLETS.md §4](../deploy/AUTOMATION-WALLETS.md).
- **Rollout** (worker, API, Web), fee settings, checks per network, `GRYLOO_SOLANA_RPC_URL` reuse and stops are in §3 and §5 of that page.
- An authorization interrupted before it was finished can be cancelled, and its key removed, from the screen.

## 5. Review

One round, read-only, by the ten specialists the impact report requires. Each finding was checked in the code before it was fixed.

| Specialist | Result |
|---|---|
| Security | Nothing can be signed under the policy but this swap with its exact fee. Three low: one corrected here, one in §7 (two tabs), one not accepted (below) |
| Payments | Fee computed, bound, taken and counted once. Four low, fixed |
| Wallet execution | Two low, fixed: settling no longer depends on the rate of the day, and is tested on the three networks |
| Automations | Three low: two fixed. One is on main already: a wallet found with code at its address keeps FloFi's key, and the screen offers no way to remove it |
| Frontend | Five: the history shows fee and net in the format of the page's language, a changed fee is shown before anything is created, and a closed setup no longer asks to finish revoking |
| Workflow | One high, in a line written during the review: it compared the fee by the order of its keys and would have refused every swap with one. Fixed before any commit |
| Data and privacy | No migration needed, tenant and permissions right. One low, in the runbook, fixed |
| Infrastructure | Four low, in the runbook and the coverage manifest, fixed |
| Swap | No findings |
| Admin analytics | One low, left as it is on main: Revenue counts a single swap under "Charged workflow runs". Amounts are right |

Not accepted: showing the treasury's address in the review of limits. A manual swap does not show it either, and the owner asked for a compact line.

## 6. What the owner has to do before turning swaps on

1. In a separate Privy test app, with an empty wallet, run the acceptance cases for Base, Ethereum and Arbitrum One.
2. Make the fee settings the same on the worker, the API and embedded Web.
3. Privacy notice and retention, as the runbook's §1 already asks.
4. Then `FLOFI_AUTOMATION_WALLET_SWAPS=enabled`, worker first.

Solana needs Privy to offer a limit on the whole transaction, or the owner's approval of another authority.

## 7. Limits and what is weak

- **Privy documents no limit on conditions per rule or on the size of a policy.** This one has 27 conditions in a rule and about 30 KB. If Privy refuses it, swaps with a fee stay off: it fails closed.
- Changing the treasury or the fee policy stops every automatic swap that carries a fee until its owner sets it up again. The policy at Privy is made for one treasury, and only the owner can change it.
- With a stolen FloFi key, the permitted swap could run sooner and more often, each time with its exact fee to the treasury and the rest to the owner. This is #380's risk, unchanged.
- ~~With two tabs open on the same new wallet, one can add FloFi's key for a setup the other already cancelled, and the screen then refuses to remove that key.~~ Corrected after this build. A new setup takes that key off and uses the same wallet, and so does the button of the wallet's last setup, under
  Credentials on the Passkeys page. It is still refused where any key on the wallet is not FloFi's, has no policy, or has one that is not of a closed setup of that wallet and account. Before adding its key, a page asks again if its setup is still open. What remains, all of it with nothing signed and
  no funds moved: the key can still arrive in the moment after that answer; if the newer setup had already become a permission and been revoked by then, FloFi cannot take the late key off and a new setup uses another wallet; and a removal offered while another page finishes its setup stops that automation.
- If a stranger leaves tokens in the router, the treasury gets them with the fee. Only the fee is recorded.
- The browser journeys run with the fee not collected. The setup with a fee was looked at rendered, and is not in a browser suite.

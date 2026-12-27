# BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002: automatic swaps, Solana, and three visual fixes

Branch `claude/sleepy-lamport-qmsohy`, from `origin/main` `9d77a3ca` (merge of [PR 379](https://github.com/FloFi-xyz/FloFi/pull/379), certified). Scope is P01 to P05 of the owner's request.
The decision is the amendment of [ADR-0012](../adr/ADR-0012-automation-wallets.md). Paths are relative to `apps/reference-dapp/src`.

**Every new permission is off by default, each part with its own switch.** What production runs since #379 is read as before, with the same policies, statements and limits (pinned by a test). Two things of it change with the deploy: the three visual
adjustments and shorter reasons, and one check before sending. That check asked the gas signed to repeat the estimate of the moment with all of its margin, which could withhold a run on Arbitrum One. It now asks it to cover that estimate with a tenth to spare. No live authorization, transaction, paid call, migration, key or hosted
setting was touched. CircleCI `governance` and `certification` on the last commit of the pull request certify this build. No local result here stands in for them.

## 1. What can be automatic now

| Action | Networks | Assets | Trigger |
|---|---|---|---|
| Send an ERC-20, deposit in Aave V3 (#379, unchanged) | Ethereum, Base, Arbitrum One | tokens with a market in the Aave V3 registry | as before |
| **Swap** (buy or sell, recurring or by price) | Ethereum, Base, Arbitrum One | the same tokens, and ETH as what is sold | any schedule, or one price condition |
| **Send** | Solana | SOL, USDC, USDT, BRS | the same |
| **Swap through Jupiter** | Solana | the same four | the same |

Still "Ask every time", each with one short sentence on the screen: buying ETH itself ("Choose WETH"), a pair outside the lists, more than one step, saved workflows used whole, conditions with several parts, Guardians,
Bitcoin, bridges, Token-2022. The owner's wallet has to be of the network the automation runs on.

<a id="p01"></a>
## 2. P01: what enforces the limits, and how it was shown

Nothing was assumed about Privy. Each claim is from its documentation, its official SDK (0.36.0) or its OpenAPI description, or was left out.

### EVM

| Question | Finding |
|---|---|
| Can a policy read a field inside a struct? | The documentation shows `function.argument` with a flat ABI and nothing about a path into a struct. So it is **not** relied on |
| Can the swap be limited without that? | Yes. Every field of `exactInputSingle`'s struct is static, so the ABI encodes it as the same seven words that seven flat arguments give. Only the selector differs. The policy names a function with seven arguments whose selector is the router's `0x04e45aaf`. The two encodings are held against each other in `delegation/automation-wallet.pg.test.ts` |
| What if Privy does not decode it that way? | No condition holds, no rule allows it, and it refuses. The feature does not work, and nothing is at risk |
| Can the output go straight to the owner's main wallet? | Yes. `eth_simulateV1` on public nodes of the three networks (approve and swap of 25 USDC, and ETH in) ended in success with the output in a third address. Read-only: nothing was signed or sent |
| Buying ETH | Needs `multicall(bytes[])` to unwrap. A policy cannot read inside it. **Refused**, with WETH suggested |
| LI.FI, Universal Router, V2 paths | The output token or the path is inside an array or bytes. **Refused** |

### Solana

| Question | Finding |
|---|---|
| Is a transaction with several instructions limited? | Privy evaluates every instruction, and each needs a rule that allows it |
| Can a Jupiter swap be limited? | Yes, with `solana_instruction_data` and an Anchor IDL: arguments and named accounts. The IDL is the one Jupiter publishes on-chain, cut to `route_v2` and the venues used (about 5 KB for each condition, under the limits of 32 KB and 128 KB) |
| Addresses in lookup tables | Privy cannot read them and refuses. FloFi keeps every address the policy reads out of the tables |
| Wrapping SOL | `SyncNative` is not a documented condition. FloFi funds the account before it opens it, so it is not needed |
| Do the real shapes run? | `simulateTransaction` on mainnet with public wallets and no signature: USDC to SOL into a third wallet, USDC to USDT into an account that did not exist, and SOL to USDC. All without error, 564 to 977 bytes |

**Not proved here:** that Privy's enclave evaluates these conditions as its documentation says. It is a check on a real app before each part is turned on ([AUTOMATION-WALLETS.md](../deploy/AUTOMATION-WALLETS.md) §4).

Nothing needed a new contract, custody, a broad permission or another security model, so nothing was stopped for approval. What could not be limited was refused.

## 3. P02 and P03: how a run goes

- **Before a signature** FloFi re-reads the authorization, the rule and Privy's record, reads balances, takes a fresh quote, simulates the exact calls, checks fee, budget and frequency, and reserves.
- **EVM swap:** the best pool of the pair that can fill the whole amount. The minimum is the higher of the owner's and the quote less the slippage. The exact approval and the swap are signed together and leave one behind the other. The price is read again before they leave: if it left the minimum, nothing is sent.
- **Solana:** one transaction, all or nothing. What it does is read back instruction by instruction before it is signed. It dies with its blockhash in about a minute, so a run that did not get in ends by itself.
- **Settlement** is read from the finalized chain: the transfers of the pool, or the balances of the transaction. The card shows what was spent and what arrived.
- **Fees** are paid by the automation wallet, in ETH or SOL, up to the ceiling the owner signs. FloFi pays none and, on these swaps, charges none. On Solana the ceiling also counts what each token account the run opens has to
  hold, about 0.002 SOL. The screen says so. That amount stays in the account: the payee's, the owner's or the wallet's own.

### Data

New receivers and new content, for the owner's approval of the notice: **Jupiter** gets, for each swap on Solana, the automation wallet, the address or account of the owner that is paid, the pair, the amount and the slippage. The price shown before anything is
authorized is asked for a neutral address. The **Solana RPC** gets both wallets and the message. The policy at **Privy** now also holds the asset bought and the owner's minimum. Logs, Telegram and the chat's model get none of it. The published notice is unchanged.

## 4. P04 and P05: what people see

- The Automations page and the chat card offer the choice for what is supported. The reason beside a choice that is not possible is one short sentence.
- The limits gain **"Least to receive per run"**, required for a swap, beside what one run would bring now. On Solana the screen also says the highest minimum a run can meet, because there the max price difference counts against it.
- P05.1: the long explanation under the two choices is gone. P05.2: the page has no subtitle, in either variant. P05.3: with nothing automatic yet, the card is a title, a counter, Refresh and one quiet line, no taller than "Your automations" above it.
- Found by the browser journey and fixed: the form did not say what it held when it opened, so the automatic choice looked available until something was touched.
- The chat card keeps its own line when automatic is chosen, since the request was about the page.
- **Chat evaluation:** no new tool. The capability is reached by the existing `propose_automations` card. The chat still cannot grant, resume or widen.

## 5. Production checklist

Merging turns on no network, action or permission. Keep the variables of #379 as they are.

| Step | Swaps on Ethereum, Base, Arbitrum One | Solana |
|---|---|---|
| Migration | none (0051 is already needed by #379) | none |
| Variables (Web, API and Worker) | `FLOFI_AUTOMATION_WALLET_SWAPS=enabled` | `FLOFI_AUTOMATION_WALLET_SOLANA=enabled`, `FLOFI_DELEGATION_RPC_SOLANA` (https). With swaps also `JUPITER_API_KEY` in the Worker, as the API has it |
| Not to do | | do not add Solana to `FLOFI_AUTOMATION_WALLET_CHAINS` |
| Privy | nothing new: same app, same authorization key | embedded wallets for Solana on, as they already are for the FloFi Wallet |
| Before people use it | the checks of [AUTOMATION-WALLETS.md](../deploy/AUTOMATION-WALLETS.md) §4 for swaps, on a test app and with a few dollars of the owner's | the same, for Solana |
| Owner's decision | no FloFi fee on automatic swaps; the privacy notice approval #379 already asked for | the same |
| Order | deploy the worker and the API before the web; then turn it on in the worker, the API and the web, in that order | the same |
| To go back | remove the variable, the worker first | the same, and keep the RPC while anybody has such a wallet |
| Never | deploy a version older than this one while somebody has a swap authorization | the same, with a Solana wallet |

## 6. Certified, and not

| | |
|---|---|
| **CI, on the last commit** | the policy FloFi writes, against a double that evaluates it as documented; each refusal; schedules, price, budget, pause, revocation, expiry, restart, duplicated deliveries, settlement and return on PostgreSQL; the EVM journey in the browser, with its panels measured on a desktop and on two phone widths; that the policies of #379 are byte for byte the same |
| **Not CI** | Privy evaluating these conditions on a real app; real prices, liquidity, Uniswap and Jupiter answers; real funds; a live model proposing these automations; the Solana journey in a browser (it is covered by PostgreSQL tests with doubles); the browser profile with swaps off (that is covered on PostgreSQL) |

## 7. Review

One round of nine specialists, all that the impact report requires. Each finding was checked against the code before anything was changed. The fixes have tests and were not reviewed again.

| Reviewer | Confirmed and fixed |
|---|---|
| Security | an account whose owner signed it away could be paid (Solana); signed bytes were shown to the node before the owner's permission was read again; the EVM policy did not fix the price limit; Compute Budget had no ceiling; the Jupiter rule did not name the bought mint; the wallet's own SOL was not checked after the simulation; a payee that is not a wallet |
| Wallet execution | large lookup tables did not fit the stored plan, so the run never signed (**high**); a node one block behind ended a run; SOL sent to an unopened account blocked every run; expiry was concluded from two answers of different nodes; a busy node was read as one that cannot simulate; the posting cost on Arbitrum One was missing from the gas |
| Swap | a pool that can fill only a part gave a price; a failed read was taken as "no pool"; the minimum means something else on Solana, and the screen did not say so |
| Automations | turning Solana off left its wallets without a way back (**high**); the first Solana simulation asked for more SOL than the run needs; one bad route ended a week; the card said "funded" when the network would refuse; resuming with swaps off |
| Frontend | operations the server refuses looked available; a send to one's own wallet was described as a deposit; the balance message contradicted itself; the price could be missing in silence |
| Payments | what a token account keeps was charged as "network fee" without saying so; the fee shown for a swap on Solana could be under what the run needs; the ceiling was not held again before sending; the receipt left that amount out |
| Data and privacy | deleting an account did not stop the Solana automations of a wallet it holds; the price preview told Jupiter whose wallet it was; no document said what Jupiter receives |
| Infrastructure | a key Jupiter refuses held the run for a day; no order to turn on or rule against going back to an older version; the phone widths were not measured in CI; the test that protects the current configuration was not required |
| Workflow | wrapped SOL sent as a token became a payment in SOL; one contract had two names on the same screen |

Rejected or left out, with the reason:

- An unused smaller approval of USDT on Ethereum (swap reviewer): only by a direct call that reuses a wallet, and it ends in a refused run. Listed below.
- Found in what #379 already had, and not touched because the request asks for these adjustments only: the time zone can be changed while the automatic setup is open and restarts it; a decimal comma in the limits is refused without naming the field; the focus goes back to the deposit
  sentence when the page refreshes; a failed read is described as "not turned on yet"; some setup errors show their code.

### Local evidence

- PostgreSQL 16 on loopback, with doubles of Privy, Uniswap, Jupiter, Base and Solana: 49 tests of the EVM automation wallet (36 of them from #379), 26 of the Solana one, and the inherited delegation and account suites. All passed.
- The unit suites the change touches passed. ESLint on the changed files, the full typecheck and the application build passed.
- The five journeys of the `delegated-execution` profile passed in Chromium, with the panels measured at 1440, 390 and 360 px. **They ran with a temporary configuration without the synthetic fork server**, which these journeys do not use: the pinned Anvil binary could not be downloaded in
  this environment. CI runs the profile as it is.
- Read-only calls to public endpoints: quotes and simulations with public or neutral addresses. No signature, transaction, paid call or credential.

## 8. Limitations and what is still weak

- An EVM swap signed at a price that leaves before it is sent, and does not come back in ten minutes, needs its owner, as any signed and unsent run since #379. Swaps will meet it more often than payments.
- On the EVM networks a run that finds an unused approval smaller than its amount, for USDT on Ethereum, is refused by the token. It takes a wallet reused by a direct call for a larger amount after a failed swap: the product always creates another wallet.
- The residual risks of a stolen FloFi key are wider with swaps. They are in the ADR.

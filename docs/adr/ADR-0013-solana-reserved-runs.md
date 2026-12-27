# ADR-0013 — Holding a Solana automation to one run: one reserved account per run

Date: 2026-12-27. **Status: proposed. Not approved, not implemented, nothing here can be turned on.** Written by BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002, whose request was to document the smallest
alternative if the approved authority cannot hold the total, and not to build it without the owner's approval. [ADR-0012](./ADR-0012-automation-wallets.md) stands as it is, and Solana stays blocked in code.

## The problem

Privy evaluates each instruction of a Solana transaction alone. Two payments that are each allowed are allowed together, so a stolen FloFi key could spend several runs at once. Checked again on 2026-12-27 against
`@privy-io/node` 0.43.0 (2026-12-04; FloFi has 0.36.0) and Privy's documentation:

| Looked for | Found |
|---|---|
| A condition on the whole transaction: how many instructions, their sum, an exact message, what the balance loses | None. Four Solana condition sources, all about one instruction. Every instruction [must be allowed on its own](https://docs.privy.io/controls/policies/overview) |
| Adding up signatures (`aggregations`) | EVM only (`eth_signTransaction`, `eth_signUserOperation`), and counted after signing |
| Privy's own [`transfer` action](https://docs.privy.io/wallets/actions/transfer/policies) | A policy can hold the asset, amount and destination of the request, on Solana too. Payments only (option B) |
| A condition on a message (`message.content`) | For messages, not transactions. An exact one would also need an account with a durable nonce for each run, and whether Privy signs a transaction that way is not documented. Not proposed |
| Privy's own swap action | [Policies cannot evaluate swaps yet](https://docs.privy.io/controls/policies/example-policies/granular-mfa). It also takes up to 0.25% and has no place for FloFi's fee |

Privy's pages were read through a search service, because this environment cannot open that site. The types of the SDK were read directly.

## Options

| | Holds one run on chain or at signing | New program or key | Payments | Swaps | What changes |
|---|---|---|---|---|---|
| **A. One reserved account per run** | By design: the SPL Token program, and a time window per run at Privy (not proved there) | No | Yes | Partly | The owner funds every run at the start, in separate accounts |
| B. Privy's `transfer` action | Yes, per request | No | Yes | No | Privy builds and sends the transaction: FloFi has no bytes to check or to keep before it is sent |
| C. A [Squads v4 spending limit](https://github.com/Squads-Protocol/v4/blob/main/programs/squads_multisig_program/src/instructions/spending_limit_use.rs) | Yes: amount per period, recipients and mint | Uses an existing program | Yes | No | The money moves to a Squads vault: another custody |
| D. A FloFi program | Yes | Yes | Yes | Yes | A program to write, audit, own and upgrade |
| E. Wait for Privy | - | No | - | - | Solana stays blocked |

**Recommendation: A for payments, after the owner approves it. E for swaps.**

## Option A

The approved wallet, policy, key, passkey and scheduler stay. What changes is where the money waits.

1. At setup the owner's main wallet signs one or more transactions that open one token account for each run, owned by the automation wallet, each with exactly the amount of one run. SOL waits as wrapped SOL.
2. The policy has one rule per run: from **that** account, to the recipient, that amount, from the time of the run until the next one. Privy documents conditions on `TransferChecked.source`, `CloseAccount.account` and time.
   The window is from the time of a run, included, to the time of the next, not included, so two rules are never open together.
3. A token run is one `TransferChecked`, after the `CreateIdempotent` of ADR-0012 that proves the recipient's account still is the recipient's. That instruction keeps its own rule, and costs the wallet SOL when the account is new.
   A SOL run is one `CloseAccount` to the recipient, which delivers every lamport of the account.

| A stolen FloFi key tries | What stops it |
|---|---|
| the same run twice in a transaction, or two parts that exceed it | the account has only one run in it: the second instruction fails and the whole transaction is undone |
| the same run again later | the account is empty or closed (see the refill below) |
| two runs in one transaction | Privy: at any moment only one run's rule is open |
| a run before its time | Privy: its rule is not open yet. Under ADR-0012 the schedule is FloFi's check alone |
| another recipient, mint, program or authority | Privy, as in ADR-0012 |
| putting money of one account into another | Privy: no rule pays into a reserved account |

| A stolen FloFi key can still | Until |
|---|---|
| send a run that is due and that the owner paused, or that FloFi held back for its budget, its fee or a failed simulation. Those are FloFi's checks, as in ADR-0012 | the signer is removed at Privy, which is what pausing would have to do here |
| send the run of a price trigger before its price is reached. That run has no known time, so its window is open from the start | the run is sent or the last day passes |
| send again a token run whose account somebody refilled inside its window. A token account stays open when it is empty | the window ends. The owner's screen would never pay into one twice |
| send more SOL than one run when somebody put more in the account. `CloseAccount` names no amount, so the rule fixes the account and the recipient and not how much | - (it can only reach the recipient) |
| spend the SOL kept for network fees and for opening the recipient's account | it is gone |

**Evidence so far.** The first two rows were run once against the real SPL Token program (its 134,080 bytes, in the local virtual machine `litesvm` 0.3.3; no network, no funds). FloFi does not depend on that machine and the script is not kept, so this has to become a test if the option is approved:

| Transaction | Result |
|---|---|
| two transfers of one run each from the account of one run | undone, nothing moved |
| one transfer | paid exactly one run |
| the same transfer later | undone |
| two accounts of different runs together | **paid both**: this is why the time window is part of the design |
| a SOL account closed twice in one transaction | undone, nothing moved |
| closed once | paid 250,000,000 of 250,000,000 lamports |

The time window and the conditions on the source account are Privy's, and **no real Privy answer exists for them**.

**What it does not do**

- **Price triggers** have no known time, so their runs cannot have separate windows. Only a trigger that runs once fits.
- **Swaps.** A rule of a swap carries about 47 KB of instruction definitions, and a policy takes 128 KB, so at most two runs. With one swap rule and a working account, runs that came due and were held back could still be swapped
  together, within the schedule and not within one run. FloFi's fee would also be a second instruction that can be signed alone, unless Jupiter's own fee fields are used and Privy can hold the account that receives it. Neither is proved.
- **Fees.** The SOL for network fees is apart, and a stolen key can still waste it, as in ADR-0012.
- **Topping up** later needs the owner to authorize again. A run that was missed stays in its account until the owner takes it back.
- Each account sets aside 0.00203928 SOL. For a token the owner gets it back when closing. For SOL it is part of what is paid.
- How many rules Privy takes in one policy is not documented. It limits how many runs one authorization can have.

## Before building it

1. The owner's approval of this ADR, or of another option. It includes two changes to ADR-0012: pausing would remove the signer at Privy instead of only stopping FloFi, and the main wallet would sign a new kind of setup, which opens and funds one account per run.
2. In a test app, with empty wallets: Privy accepts a policy with one rule per run, signs a run inside its window, and refuses it before, after, from another account and beside another run.
3. The privacy notice, which already names Privy and the Solana RPC.
4. The number of runs one authorization may have, and what the owner sees of money that is set aside.

Turning it off would be as in ADR-0012: nothing new starts, and the owner closes the accounts with their own signature.

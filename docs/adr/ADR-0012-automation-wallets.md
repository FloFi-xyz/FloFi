# ADR-0012 — "Automatic within limits" from the owner's own automation wallet

Date: 2026-12-26. Status: mechanism approved by the owner on 2026-12-26 ("Carteira de automação"), off by default; merged in PR #379.
Amended 2026-12-27 by BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002, which the owner asked for: swaps and Solana, below. The amendment takes effect when the owner merges it, and each part has its own switch, off by default.
Amended 2026-12-27 by BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-003, which the owner asked for: the FloFi fee on EVM swaps, and Solana kept off in code. It takes effect when the owner merges it.
Keeps [ADR-0008](./ADR-0008-user-funded-execution.md) invariant S1 and [ADR-0009](./ADR-0009-network-fee-sponsorship.md) as they are.

## Context

"Automatic within limits" (BUILD-AUTOMATION-002) was retired because FloFi's shared executor sent and paid for each run. The option stayed on the
screen, disabled. The owner asked for it to work: authorize one narrow automation once, then have each due run execute without another signature,
with limits enforced where the transaction is signed and not only in FloFi's screens or scheduler.

What was checked first, against documentation and source:

| Mechanism | Why it does not serve here |
| --- | --- |
| ERC-7710 delegation asked of MetaMask by a site (the existing adapter) | MetaMask refuses it for its own accounts: "External signature requests cannot sign delegations for internal accounts" |
| ERC-7715 permissions | limit amount, period and expiry; not the recipient or the action |
| A FloFi executor or shared signer | retired: it breaks S1 and holds one authority over many people |
| A pre-signed transaction | not a reusable permission: nonce, gas and state are of another moment |
| SPL delegate, Cloak, Bitcoin, bridges | recipient or program are not limited by the permission, or nothing equivalent exists |

## Decision

1. **A second embedded wallet of the owner, for one automation.** The person creates it in their FloFi account (Privy). It is a plain account (no
   code), it holds only what they deposit, and it pays its own network fees. FloFi never holds its key and cannot export it. It is never the
   person's main wallet, and the main wallet never receives a FloFi key: the browser interface and the server both refuse it.
2. **FloFi's key signs only under a policy the owner owns.** The person adds FloFi's authorization key to that wallet with one policy
   (`policy_ids` override). The policy's owner is the wallet's owner, so neither FloFi's app secret nor its key can change it. It allows
   `eth_signTransaction` only, and only this: the network, the token contract, one exact function, the recipient (or, for Aave, the credited
   wallet, which is the owner's main wallet), at most the amount of one run, zero native value, before the last day. Every other method, typed
   data and messages included, has no rule and is refused.
3. **Two proofs from the owner.** The automation wallet signs an EIP-712 statement that names the policy, its hash, the workflow hash, the fee
   ceiling, the last day and the passkey. The passkey then signs the authorization manifest with every limit. Both are recomputed before a run.
4. **What enforces what**, shown in the review and stored in the manifest:

   | Limit | Enforced by |
   | --- | --- |
   | network, contract, function, recipient, amount of one transaction, last day | Privy's policy, before it signs |
   | total that can ever be spent, fees included | the balance of the automation wallet |
   | when it runs, budget and runs per period, network fee, one run at a time, exact workflow, simulation | FloFi, before it asks for a signature |

   The trigger (schedule or price) is evaluated off-chain by FloFi, and the product says so.
5. **One run.** The worker re-reads the authorization, the rule, Privy's record of the wallet, its owner, its only signer and the policy, the
   balances and the fee, simulates, reserves the budget, asks for one signature, checks that the bytes are exactly what it asked for, stores
   them, checks again that nothing was paused or revoked, and broadcasts. A broadcast is repeated only with the same bytes and only for ten
   minutes; after that it is uncertain, the owner is told, and no other run of that wallet starts until it settles.
6. **Scope of the first version.** Recurring ERC-20 transfers and Aave V3 deposits, on Ethereum, Base and Arbitrum One, for tokens with a market in
   the Aave V3 registry, on a schedule or under one price condition.
7. **Off by default**, per deployment and per network, and unavailable without migration 0051.

## Not decided here, and refused

- Native ETH as the asset sent, saved workflows, several steps, conditions with several parts, Guardians, Bitcoin and bridges.
- Sponsorship of these transactions.

## Amendment: swaps and Solana (2026-12-27)

The mechanism does not change: a second wallet of the owner, a policy only the owner can change, FloFi's key that signs under it, two proofs, one run at a time. What is added is what that policy may say.
The evidence (documents, official SDK, read-only simulations on public networks) is in [the build record](../builds/BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002.md#p01).

### Swaps on Ethereum, Base and Arbitrum One

One swap of a fixed pair per run, `exactInputSingle` on the pinned Uniswap V3 router, straight into the owner's main wallet.

- The first version refused this because the arguments are inside a struct and Privy documents none. Every field of this struct has a fixed size, so its bytes are the same as seven arguments side by side. The
  policy names a function with those seven arguments and the router's own selector. It relies on nothing undocumented: a decoder that does not find the function finds no value, and the signature is refused.
- The policy fixes the router, the network, both tokens, who receives, the amount, **the least that may be received**, no price limit, the ETH sent and the last day. The owner types that minimum; it is required.
- For each run FloFi reads the best pool of the pair and asks for the higher of the owner's minimum and the fresh quote less the slippage.
- **Refused:** buying ETH itself. The router pays in WETH, and unwrapping it takes another list of encoded calls, which this policy does not have. The screen says to choose WETH. Selling ETH is allowed: the value and the amount are both exact.
- **Refused:** aggregators and routers that take the output token or a path inside a list or bytes (LI.FI, Universal Router, V2 paths), because the policy cannot see them.
- The FloFi fee: see the amendment of build 003 below.

### Solana

Sends of SOL or of a listed SPL token, and swaps through Jupiter (`route_v2`) into the owner's main wallet. The wallet is a Solana embedded wallet of the same person, one per automation.

- Privy evaluates **every instruction** of a Solana transaction, and one that no rule allows refuses all of it. The rules are the exact transfer, or the exact swap (accounts, both mints, amount, quoted amount, slippage, no
  extra fee), the token accounts it needs by address, the wrapping of SOL inside the transaction, and the two Compute Budget instructions up to a ceiling. `Approve`, `SetAuthority`, a durable nonce or any other
  program has no rule.
- Addresses the policy reads are kept out of lookup tables, because Privy refuses what it cannot see.
- Swaps use four pinned venues (Whirlpool, Raydium CLMM, Raydium CP, Meteora DLMM), which the policy's decoder knows. Another venue is not signed.
- An account to be paid is always proved to belong to its owner in the same transaction.
- **Refused:** Token-2022, tokens not on FloFi's list, and paying an address that is not a wallet.

### What enforces what, for these

| Limit | Enforced by |
| --- | --- |
| network, program or router, pair, recipient, amount, least received (EVM); quoted amount and slippage under it (Solana), last day | Privy's policy, before it signs |
| the least that arrives | the router, or Jupiter's program, in the transaction itself |
| the most one Solana transaction can bid in fees | Privy's policy |
| total that can ever be spent, fees included | the balance of the automation wallet |
| slippage under a fresh quote (EVM), when it runs, budget and runs per period, network fee per run, one run at a time, simulation | FloFi, before it asks for a signature |

## Amendment: the FloFi fee, and Solana's total (build 003, 2026-12-27)

Evidence: [the build record](../builds/BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-003.md).

**An automatic EVM swap carries the same 0.80% as a manual one, in the same transaction.** This replaces what build 002 said, that a policy cannot read a list of calls. It cannot read any list, and it can hold one.

- The transaction is the pinned router's `multicall(uint256,bytes[])` with three calls: the swap of the net amount into the owner's wallet, and the router's two calls that take the fee and pay it to the treasury. If one fails, all of it is undone.
- Its number of calls, their places and their lengths are fixed, and each starts 28 bytes into a word. Every argument is then a whole word, and the call is a row of 24 words (22 when ETH is sold). The policy names a function with those words and the
  router's own selector, as for the plain swap, and holds each by its value: count, offsets, lengths, selectors, both tokens, owner, net amount, fee and treasury. **Only three are the run's:** the pool of the pair, a minimum at or above the owner's, and a
  deadline at or before the last day. No other list of calls, no transfer to the treasury and no approval is allowed.
- The treasury, the fee, the net amount and the fee policy are in the calls the owner's wallet signs, in the policy at Privy and in the limits the passkey signs. FloFi asks before each signature and each broadcast if they are still the ones in
  force. If not, nothing is sent. The fee is never changed or left out for them.
- The amount per run, the approval and the budget count what leaves the wallet, the fee in it. The network fee is apart.
- A fee counts as revenue when the finalized transaction's events show it. The settled step is the record, so no table was added.
- Such a swap now has a deadline. FloFi sets 30 minutes, and one that was signed and not mined dies with it. The policy allows no later than the last day.

**Solana stays off, in code.** Privy evaluates each instruction and nothing holds their sum, so a stolen key could put several valid payments in one transaction. FloFi's own check is not a substitute. It needs a condition of Privy's on the whole transaction, or
an authority this decision does not have. BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002 looked again at Privy's current SDK and documentation and found neither, so nothing here changes.
[ADR-0013](./ADR-0013-solana-reserved-runs.md) proposes the smallest way out for payments, and is not approved.

## Consequences and residual risk

- **Privy is trusted** to keep the wallet key in its enclave and to evaluate the policy. That it reads a swap's calldata and a Solana instruction as documented is proved here against doubles only, and on a real app before each
  part is turned on ([AUTOMATION-WALLETS.md](../deploy/AUTOMATION-WALLETS.md) §4). FloFi checks Privy's record before each run, and cannot
  check the enclave.
- **A stolen FloFi authorization key** can make the permitted payment to the permitted recipient, at most the balance of the wallet and until the last
  day, faster than the schedule. It cannot send anything anywhere else. Budget, frequency and fee ceiling are FloFi's own checks, so they do not
  hold against that key. The fee ceiling too: an EVM policy has no fee field, so the wallet's ETH could be spent on fees. With swaps this matters more: the ETH or SOL there can be what is being sold and not only the
  fee. On Solana the policy caps what one transaction bids, about 0.07 SOL, and not how many there are.
- **With swaps, a stolen key** can also swap sooner and more often than the schedule, at any price down to the owner's minimum, and could be paid by others for doing it. What is bought always reaches the owner's
  wallet, and never less than the minimum per run. So the minimum is the limit that matters, and the product asks the owner to write it.
- **A swap without the FloFi fee has no deadline** in its bytes: this function of the router takes none. One that was signed and not mined stays valid at its signed minimum until its nonce is used. On Solana the transaction dies with its
  blockhash, in about a minute.
- **On Solana the minimum counts the slippage.** The policy can hold the quote and the slippage, not their product, so a run needs a quote high enough that the slippage still leaves the owner's minimum. The screen shows
  the highest minimum a run can meet now.
- **A compromised FloFi server that holds a person's live Privy access token** could act as that person at Privy, as it already could for the FloFi
  Wallet. This decision neither adds nor removes that.
- **Privy's aggregate limits** (rolling windows) are documented as disaster prevention with a 72-hour maximum, so they are not used as a budget.
- Revoking takes effect in FloFi at once. The key leaves the wallet only when the person removes it, and only Privy's answer is called "revoked".
- What was already broadcast cannot be taken back.

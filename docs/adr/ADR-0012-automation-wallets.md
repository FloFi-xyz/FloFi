# ADR-0012 — "Automatic within limits" from the owner's own automation wallet

Date: 2026-12-26. Status: mechanism approved by the owner on 2026-12-26 ("Carteira de automação"), off by default; the PR is under review.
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

- **Swaps.** The recipient of a Uniswap V3 swap is inside a struct argument. Privy's documentation does not say a policy can read one, so the limit
  cannot be proved. They stay refused until it is proved on a real app.
- Native ETH as the asset sent, saved workflows, several steps, conditions with several parts, Guardians, Solana, Bitcoin and bridges.
- Sponsorship of these transactions.

## Consequences and residual risk

- **Privy is trusted** to keep the wallet key in its enclave and to evaluate the policy. FloFi checks Privy's record before each run, and cannot
  check the enclave.
- **A stolen FloFi authorization key** can make the permitted payment to the permitted recipient, at most the balance of the wallet and until the last
  day, faster than the schedule. It cannot send anything anywhere else. Budget, frequency and fee ceiling are FloFi's own checks, so they do not
  hold against that key. The fee ceiling too: a policy has no fee field, so the wallet's ETH could be spent on fees.
- **A compromised FloFi server that holds a person's live Privy access token** could act as that person at Privy, as it already could for the FloFi
  Wallet. This decision neither adds nor removes that.
- **Privy's aggregate limits** (rolling windows) are documented as disaster prevention with a 72-hour maximum, so they are not used as a budget.
- Revoking takes effect in FloFi at once. The key leaves the wallet only when the person removes it, and only Privy's answer is called "revoked".
- What was already broadcast cannot be taken back.

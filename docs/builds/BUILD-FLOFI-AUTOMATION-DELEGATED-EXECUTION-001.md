# BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001: "Automatic within limits" that works

Branch `build/flofi-automation-delegated-execution-001`, from `origin/main` `95ece62` (merge of [PR 378](https://github.com/FloFi-xyz/FloFi/pull/378), certified). Scope is P01 to P06 of the
owner's request: the residual of KAN-110. The mechanism was approved by the owner on 2026-12-26 ([ADR-0012](../adr/ADR-0012-automation-wallets.md)). Paths are relative to `apps/reference-dapp/src`.

**CHECKPOINT, NOT FINISHED.** This record describes commit `d166338`. The branch is past it, with review fixes half done: [what is left](BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001-HANDOFF.md).

**Status at `d166338`: implemented and tested against doubles, not certified. Off by default. Never authorized or executed live.** Nothing here applied a migration, set a flag, created a key, changed Privy or moved funds.
CircleCI `governance` and `certification` on the last commit of the pull request certify this build. No local result here stands in for them.

## 1. What can be automatic

| Owner's wallet | Action | Networks | Assets | Trigger |
|---|---|---|---|---|
| Any EVM wallet (MetaMask, FloFi Wallet), signed in to a FloFi account | Repeat one ERC-20 transfer | Ethereum, Base, Arbitrum One, each turned on by the deployment | tokens with a market in the Aave V3 registry | any schedule, or one price condition |
| The same | Deposit in Aave V3, credited to the owner's wallet | the same | the same | a schedule |

Refused, each with its own sentence on the screen: swaps, ETH itself, more than one step, saved workflows used whole, conditions with several parts, Guardians, alerts, Solana, Bitcoin, bridges.
"Ask every time" stays the default for all of them and is unchanged.

## 2. How it is enforced

| Limit | By | Evidence |
|---|---|---|
| network, contract, function, recipient or credited wallet, amount of one transaction, no native value, last day | the policy at Privy, owned by the wallet's owner | `delegation/automation-wallet.pg.test.ts`: the double evaluates the policy FloFi writes and refuses each variation |
| total ever spent, fees included | the balance of the automation wallet | the same |
| schedule or condition, budget and runs per period, fee, one at a time, exact workflow, simulation | FloFi's executor, before it asks for a signature, in one transaction with the reservation | the same, and `delegation/executor.pg.test.ts` |

- **Fee payer:** the automation wallet. ADR-0008 S1 holds with no exception, and the store refuses bytes that name another payer.
- **Consent:** the limits are typed by the owner (none is filled in), the automation wallet signs a statement of the policy, and the passkey signs the manifest. Another amount, payee, fee or last day is another authorization.
- **Off-chain part, said on the review:** when it runs, the budget per period and the fee are FloFi's checks.
- **Never twice:** one execution per occurrence, one signature, the same bytes on a retry, no broadcast after ten minutes. A run without a confirmed result holds the next ones.
- **Stopping:** pause and revoke are read again before the signature is stored and before it is sent. "Revocation requested" and "revoked" are different states, and only Privy's answer makes the second.

## 3. Surfaces

| Surface | What it does |
|---|---|
| Automations | the choice in the same form, the reason when it is not possible, limits, setup, review, deposit; a card with scope, budget left, next run, balance, runs, pause, resume, revoke, return of funds |
| Chat | the same choice and setup on the proposal card. The model grants, resumes and widens nothing |
| Canvas | the state of an automatic rule, pause, and the way to Automations. "Automate this workflow" reads swaps, so it says why they cannot be automatic |
| Passkeys | every permission, with revoke |
| Telegram | one notice of how a run ended: the name and the result, no amount, address or balance. Its button only opens FloFi |
| MCP | explains the mode. It cannot grant, renew, resume or read a wallet of it |

**Chat evaluation:** the capability is reached through the existing `propose_automations` card and explained through the automation FAQ. **Gap:** the chat has no tool to read the budget left or the balance of an automation wallet,
and says to open Automations. On purpose: balances and amounts are not sent to the model provider.

## 4. What changed in what existed

- Migration `0051_automation_wallets` (additive, optional, not applied): the mechanism's name in two checks and one partial unique index.
- An automation wallet is not listed as a wallet of the FloFi account (`accounts/privy-server.ts`, `accounts/privy-client.tsx`).
- Governance: one narrow exception in `AGENTS.md` and `docs/SCOPE_GUARD.md`, pointing to ADR-0012.
- The screens of the retired executor's authoring flow, unreachable since ADR-0008, were removed. Existing authority of it can still be seen and revoked.
- `e2e/delegated-execution.spec.ts`: two expected sentences changed with the product's text, and one journey was added. No test was removed or skipped.

## 5. Not proved, and residual risk

- **That Privy evaluates the policy as documented.** The double does what the documentation says. Section 4 of [AUTOMATION-WALLETS.md](../deploy/AUTOMATION-WALLETS.md) is the check on a real app, before people use it.
- **That the owner's Privy app runs in the TEE**, which signers and policies need.
- The residual risks of ADR-0012: a stolen FloFi key could repeat the permitted payment faster, up to the balance; and the wallet's ETH could be spent on fees.
- The deposit is a manual transfer to the address shown. There is no assisted top-up.
- Real fork evidence of a transfer or a deposit from this executor was not produced; the chain here is a double.

## 6. Activation, by the owner

In order: check the TEE, apply 0051, create Privy's authorization key, set the variables for one network, run the checks on a real app, then open it to people. All of it is in
[AUTOMATION-WALLETS.md](../deploy/AUTOMATION-WALLETS.md).

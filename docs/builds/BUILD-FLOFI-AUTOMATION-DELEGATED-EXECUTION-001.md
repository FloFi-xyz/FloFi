# BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001: "Automatic within limits" that works

Branch `build/flofi-automation-delegated-execution-001`, from `origin/main` `95ece62` (merge of [PR 378](https://github.com/FloFi-xyz/FloFi/pull/378), certified). Scope is P01 to P06 of the
owner's request: the residual of KAN-110. The mechanism was approved by the owner on 2026-12-26 ([ADR-0012](../adr/ADR-0012-automation-wallets.md)). Paths are relative to `apps/reference-dapp/src`.

**Off by default. Offline implementation for PR [#379](https://github.com/FloFi-xyz/FloFi/pull/379).** No live authorization, execution, migration, key creation, provider change or deployment. CircleCI `governance` and `certification` on the last commit of the pull request certify this build. No local result here stands in for them.

## 1. What can be automatic

| Owner's wallet | Action | Networks | Assets | Trigger |
|---|---|---|---|---|
| Any EVM wallet (MetaMask, FloFi Wallet), with a verified wallet session and a signed-in FloFi account linked to the Privy user | Repeat one ERC-20 transfer | Ethereum, Base, Arbitrum One, each turned on by the deployment | tokens with a market in the Aave V3 registry | any schedule, or one price condition |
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
- **Never twice:** one execution per occurrence, one persisted set of signed bytes, with a separate exact approval when Aave needs it. Only missing transactions can be rebroadcast, byte for byte, within ten minutes. A run without a confirmed result holds the next ones.
- **Stopping:** pause and revoke are read again before the signature is stored and before it is sent. "Revocation requested" and "revoked" are different states, and only Privy's answer makes the second.

## 3. Surfaces

| Surface | What it does |
|---|---|
| Automations | the choice in the same form, the reason when it is not possible, limits, setup, review, deposit; a card with scope, budget left, next run, balance, runs, pause, resume, revoke, return of funds |
| Chat | the same choice and setup on the proposal card. The model grants, resumes and widens nothing |
| Canvas | the state of an automatic rule, pause, and the way to Automations. "Automate this workflow" reads swaps, so it says why they cannot be automatic |
| Passkeys | every permission, with revoke |
| Telegram | a status or attention message for a linked chat. The button opens FloFi. No free-text rule name, amount, address or balance |
| MCP | explains the mode. It cannot grant, renew, resume or read a wallet of it |

**Chat evaluation:** the capability is reached through the existing `propose_automations` card and explained through the automation FAQ. **Gap:** the chat has no tool to read the budget left or the balance of an automation wallet,
and says to open Automations. On purpose: balances and amounts are not sent to the model provider.

## 4. What changed in what existed

- Migration `0051_automation_wallets` (additive, optional, not applied): the mechanism's name in two checks and one partial unique index.
- An automation wallet is not listed as a wallet of the FloFi account (`accounts/privy-server.ts`, `accounts/privy-client.tsx`).
- Governance: one narrow exception in `AGENTS.md` and `docs/SCOPE_GUARD.md`, pointing to ADR-0012.
- The screens of the retired executor's authoring flow, unreachable since ADR-0008, were removed. Existing authority of it can still be seen and revoked.
- `e2e/delegated-execution.spec.ts`: two expected sentences changed with the product's text, and one journey was added. No test was removed or skipped.

## 5. Review and recovery

The continuation retains the partial fixes in `1d0bd54e`. It addresses the prior security, wallet, workflow, frontend and MCP findings and the automations, chat, channels, infrastructure, privacy, transfer, lending and admin reviews. The local review hook cannot attest to Codex reviewer sessions. No specialist report certifies execution.

- The access token is verified against the signed-in Privy user and discarded. Enrollment checks the secondary wallet index and sole ownership. The executor checks the signed manifest, workflow, trigger, rule version, passkey, current Privy policy, price where applicable and authorization before sending. The worker alone can receive the authorization key.
- Deletion locks the account, stops its grants and authorizations, pauses the rules and writes the events before removing the account in one PostgreSQL transaction. Removing an external wallet with a live grant is refused. Deletion cannot remove a provider signer, recall a broadcast or return funds. Return tokens before ETH and finish revocation before deleting.
- Before sending, the driver simulates the remaining calls again. The original USDC markets receive the same treasury-inclusive cap accounting as the newer reserves. Base USDC checks the registered Pool implementation, revision, provider and oracle. Base receipts require the L1 fee.
- An interrupted signing review can be reopened. An uncertain submission retains its reservation. An approval alone does not count as a deposit. The owner can replace a pending transaction with a signed return at the same nonce. Budget release on replacement needs finalized nonce evidence and a second receipt lookup. Receipts must match a finalized block. A late outcome supersedes pending Telegram attention.
- `closing` keeps owner recovery and reconciliation available while blocking new authority and automatic submissions. The former executor, treasury and nonce fillers stay retired.

### Data and approval

Privy receives wallet and signer identifiers and a policy containing the network, permitted contracts, methods, token, amount, destination and validity. FloFi retains the local account link, grant and policy references, signed authorization evidence, execution history, transaction artifacts and budget ledger for audit and settlement. Deleting the login does not erase those records. Migration 0051 adds no retention clock. The admin privacy inventory counts delegated executions. The published notice remains unchanged pending owner approval of disclosure and retention terms.

### Local evidence

- Focused Vitest run across 15 files with PostgreSQL 18 on loopback, 804 tests passed. This includes database privileges, proof and policy rejection, account deletion, stale price, simultaneous deliveries, restarts, blocked steps, partial deposits, revocation, closing mode and Telegram delivery.
- Supplemental Vitest coverage exercised finality, the L1 fee, the Base implementation slot, accrued treasury, an interrupted Telegram delivery and MCP explanations. The initial MCP copy assertion failed and the corrected four-file run passed all 37 tests. Runs overlap.
- The application build, ESLint on changed TypeScript sources and the guarded `delegated-execution` browser profile passed locally. The four Chromium journeys use the loopback Privy emulator and synthetic chains. Desktop and mobile checks include 360 px. A local TCP connect timeout was needed when Playwright probed unused ports in the VM.
- No production credentials, real provider calls, live-model tests or financial transactions were used.

## 6. Not proved, and residual risk

- **That Privy evaluates the policy as documented.** The double does what the documentation says. Section 4 of [AUTOMATION-WALLETS.md](../deploy/AUTOMATION-WALLETS.md) is the check on a real app, before people use it.
- **That the owner's Privy app runs in the TEE**, which signers and policies need.
- The residual risks of ADR-0012: a stolen FloFi key could repeat the permitted payment faster, up to the balance; and the wallet's ETH could be spent on fees.
- The deposit is a manual transfer to the address shown. There is no assisted top-up.
- Real fork evidence of a transfer or a deposit from this executor was not produced; the chain here is a double.

## 7. Activation, by the owner

Approve the privacy notice and retention terms, confirm the TEE, apply 0051, create Privy's authorization key, set the variables for one network, run the checks on a real app, then open it to people. All of it is in
[AUTOMATION-WALLETS.md](../deploy/AUTOMATION-WALLETS.md).

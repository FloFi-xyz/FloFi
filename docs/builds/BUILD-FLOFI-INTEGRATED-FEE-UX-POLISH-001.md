# BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001

Two workstreams, one PR: **WS01** integrated collection of the existing 0.80% FloFi platform fee, and **WS02** four restricted UI fixes.
Evidence levels: unit tests, PostgreSQL 18.6 suites and MOCKED loopback chains only. Nothing was signed or submitted with real funds;
production collection stays **off** (§10). Mocks prove FloFi's logic, never public execution.

## 1. WS01 — what changed

The fee is no longer a separate payment after the execution. It is **one more exact debit of the operation's own asset, to the configured
treasury, inside the same transaction (or atomic batch) the owner already signs**. It lands with the operation or not at all, so a failed,
rejected, cancelled or expired execution never pays. The separate "Pay" step is removed from the product; the API's `settle` route answers
`PLATFORM_FEE_SETTLEMENT_RETIRED` and opens nothing; the retired opener (`startSettlement` and its planner) was deleted. An attempt opened before
this release would still be reconciled from its transfer's record (`reconcileSettlements`, unchanged), never resent.

Reused, not rebuilt: the policy module (rate, principal, exclusions), the 0037 ledger and its trigger, the 0038 authorizations, execution origins,
the Admin revenue panel (collected = what verified transactions moved), the treasury configuration and the activation conditions.

### 1.1 Policy (`platform-fee/policy.ts`)

| | |
|---|---|
| Identity | `flofi-platform-fee/v3-80bps-integrated`, effective 2026-11-30T00:00:00Z (`v2-80bps` stays a recognised historical identity; it never collected anything) |
| Rate / basis | unchanged: floor(principal × 80 / 10 000) per exact asset, native units; principal = funds the owner independently introduces; derived capital is never charged twice; gas, provider and protocol fees excluded; borrow, repay, withdraw, liquidity, lending composition and Stock Token swaps stay not applicable |
| Why a new identity | the collection mechanism changes what the operation receives (gross-budget deduction), so authorizations under v2 are not reused |
| `DEDUCTED` (swap, bridge, supply) | the entered amount is a **gross budget**: fee = 0.80% of it, the operation receives the rest; total wallet debit = the budget (100 USDC → fee 0.80 → swap 99.20) |
| `ON_TOP` (transfer, Batch Payment legs) | the recipient amount is exact and never reduced; total wallet debit = amount + fee |

`platformFeeAmounts(entered, treatment)` returns the four figures the Review distinguishes: gross budget, feeable principal, net operation
amount, total wallet debit.

### 1.2 Server plan (`platform-fee/integrated.ts`, `integrated-leg.ts`)

For each execution the server decides `COLLECT` (treasury, amount, policy), `NOT_COLLECTED` (feeable but this combination cannot carry it: the
reason is stored and the Review says the fee is not charged), `INACTIVE` (kill switch or any activation condition) or `NONE` (nothing feeable).
The treasury comes **only** from `FLOFI_PLATFORM_FEE_TREASURY_EVM` / `_SOLANA` of the running process (validated: checksummed EVM, canonical
base58 on-curve Solana, never the zero/System address, never the owner or the operation's counterparty); the amount only from the canonical
policy over the server-held reviewed workflow. No client, model or workflow input can name a recipient or an amount.

Before any wallet request (`begin`, or a re-quote at Execute), the reviewed leg is compared with the plan **now**: same policy, same treasury,
same amount. The kill switch, a treasury change or a policy change refuses the request (`PLATFORM_FEE_CHANGED_SIMULATE_AGAIN` /
`QUOTE_CHANGED_REVIEW_REQUIRED`); the next Simulate carries no leg (or the new one) and says so.

### 1.3 Ledger and settlement (`ledger.ts`, `integrated-settlement.ts`, no migration)

* Accrual runs whenever accounting is active (no longer only while collection is on), so a fee collected before the switch was turned off is
  still recorded.
* An execution is **DUE** only if its reviewed transaction carried the leg. A feeable execution without it was never charged: it is recorded
  `UNSUPPORTED` with reason `PLATFORM_FEE_NOT_COLLECTED` and its estimated lines (estimated ≠ owed ≠ collected).
* A worker pass turns a DUE row into **COLLECTED** only from the execution's own reconciled proof: the Solana observation's `platformFee`, the EVM
  swap outcome's `platformFee`, or the user-funded group outcome's `platformFee`, each of which exists only after the chain showed the treasury
  credited exactly the reviewed amount. The proven amount must equal the authorized (0038) fee and the final ledger line of that asset; anything
  else becomes `COLLECTION_FAILED` + attention with what verifiably moved, never COLLECTED. DUE → COLLECTION_PENDING → COLLECTED happens in one
  database transaction under the 0037 compare-and-set trigger: concurrent passes collect once.
* 0038 authorizations: a single flow's authorization is recorded at Review binding only when its transaction carries the leg and the leg equals
  the canonical basis; a workflow run's is recorded at creation (unchanged, only while collection is active). A run's batch carries a leg ONLY
  under that authorization (same policy, same lines); a run created while collection was off is never charged, even if collection is on when
  its group is prepared.
* A workflow run is DUE only when its single group's RECONCILED outcome carries the verified proof (the artifact that actually executed, not the
  group's latest preparation); the proof must equal the authorized fee capped by the final basis. Only v3 rows are settled. The pass records the
  group's proof on each reconciled step's outcome, which accrual reads (the operator role `admin_operations` reads `workflow_run_steps`, never
  `workflow_run_groups`: no privilege change).
* Batch Review binding: a batch carries the leg only when the owner's Review showed it as charged — the Editor's whole-workflow Review prepares the
  first group and shows "FloFi fee (0.80%)" in "Fees and permissions"; Authorize binds `firstGroupPlatformFee: 'CHARGED'`, and only that
  preparation looks up the run's authorization. Approval pages, channels, MCP and any preparation again after expiry carry no leg.
* Owner decision 3 — a fee verifiably collected in a workflow that did not complete (a run FAILED/CANCELLED/EXPIRED, steps not all reconciled, or a
  proof on only part of it): accrual records a DUE row with exactly the proven lines and reason `PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW`;
  settlement moves it to `COLLECTION_FAILED` with attention and the proven transactions (Admin counts what moved). Never COLLECTED, never charged
  again, never refunded automatically (the owner's support decision). A run that failed without a proven fee stays WAIVED as before. Single flows
  record a fee proof only on full reconciliation (a reverted or divergent single flow carries none and stays WAIVED as before).
* Owner decision 2 — DUE rows that cannot settle yet (no proof, an unreadable record) never starve eligible ones: each pass pages from a per-process
  keyset cursor (`updated_at`, then the row id) that wraps around, so every DUE row is examined within ceil(rows / limit) passes; a row's own
  failure counts as pending and never stops the pass. Processing stays bounded per pass; exactly-once comes from the 0037 compare-and-set.

## 2. Collection matrix

| Network | Flow / provider | Operations | Wallets | Mechanism | Owner signatures | Atomicity | Treatment |
|---|---|---|---|---|---|---|---|
| Solana mainnet-beta | `solana-transfer` (FloFi-built) | SOL, SPL Token, Token-2022 transfers | Phantom, Solflare, FloFi Wallet (Privy), any Wallet Standard `solana:signTransaction` | System `Transfer` or `TransferChecked` to the treasury (its existing ATA) in the same v0 message | 1 | one transaction | on top |
| Solana mainnet-beta | `jupiter-swap` (Jupiter Swap API v2 `/build`, instructions) | SOL/USDC/USDT swaps | same | Jupiter quoted and built for the net amount; fee leg of the input asset appended to the same message (route account budget 56 to keep the size limit) | 1 | one transaction | deducted |
| Ethereum, Base, Arbitrum One | catalog swap (Uniswap v3 SwapRouter02, direct) | ERC-20-input and native-ETH-input swaps | MetaMask EOA; EIP-7702-delegated EOA (same transaction path) | `multicall(deadline, [exactInputSingle(net), pull(tokenIn, fee), sweepToken(tokenIn, fee, treasury)])`; native ETH: `value = gross`, `wrapETH(fee)` + `unwrapWETH9(fee, treasury)` | 1 (plus one exact approval of the gross amount when the allowance is short — unchanged pattern) | the swap transaction | deducted |
| Ethereum, Base, Arbitrum One, Robinhood Chain | user-funded group: EIP-5792 `wallet_sendCalls` (atomic) or the owner's ERC-4337 user operation | a whole workflow on one chain, no bridge: swaps, Aave supply, transfers, Batch Payments, multistep | the owner's account must **already** be the verified MetaMask EIP-7702 smart account (never the `atomic: ready` upgrade of a plain EOA; no other delegation or contract wallet) | `PLATFORM_FEE` call (ERC-20 transfer or native value to the treasury) after every step. Per asset: deducted from the ONE gross-budget step whose own input is the whole principal of that asset (no fixed/exact consumer of its output), or on top when every step introducing it is exact-value | 1 | one batch / one operation | deducted or on top |

Reconciliation per mechanism: Solana — finalized balances of the exact signed bytes, owner debit = amount + fee (or gross), treasury credit =
fee; EVM swap — the swap's own receipt: exactly one owner→router pull of the fee and one router→treasury sweep ≥ fee (or one router wrap of the
fee and one unwrap ≥ fee), then the unchanged swap checks with the net amount; EVM batch — a declared `OUT` leg of exactly the fee to exactly the
treasury (an undeclared outflow, a missing leg or another amount is `UNMATCHED`, never reconciled).

## 3. Not collected (operation stays available, the Review says "not charged", the reason is stored)

| Combination | Reason code | Why |
|---|---|---|
| Multistep or cross-chain workflows executed step by step, or across several groups (a bridge ends a group) | `PLATFORM_FEE_NOT_ONE_TRANSACTION` / `PLATFORM_FEE_NOT_COLLECTED` (ledger) | a fee paid by an early step would be owed even if a later step failed |
| A batch containing a bridge | `PLATFORM_FEE_BRIDGE_NOT_INTEGRATED` | the delivery can be refunded after the source batch landed |
| A run created while collection was off (no 0038 authorization), or under another policy | `PLATFORM_FEE_NOT_AUTHORIZED` | its approval Review showed the fee as not charged |
| One asset introduced both by a gross-budget step and an exact-value step, a partly derived input, or a deducted step whose output a fixed/exact consumer spends | `PLATFORM_FEE_TREATMENT_UNRESOLVED` | a budget would pay another step's fee, or a bound payment would no longer be covered |
| Circle-paid (USDC) network fees, ADR-0010 | `PLATFORM_FEE_GAS_MODE_UNSUPPORTED` | the permit cap and paymaster prefund do not account for the leg |
| A wallet batch the leg would push past 16 calls | `PLATFORM_FEE_TRANSACTION_TOO_LARGE` | EIP-5792 call limit |
| Plain EOA batch that would need the `atomic: ready` smart-account upgrade, or an account with any other code | `PLATFORM_FEE_ACCOUNT_UPGRADE_NOT_ALLOWED` | never a new delegation for a fee; only the verified delegator |
| Plain EOA transfers (ETH, ERC-20) and Aave supply (approve + supply, two transactions) | flow not integrated | no atomic single-signature path without a contract or a delegation |
| Bridges: universal (Relay EVM/Solana), certified Router (LI.FI-over-Across, Across) | flow not integrated | Relay app fees accrue to a provider-held balance (custody); LI.FI's FeeForwarder recipient and Across app fees were not verified against their live contracts; every bridge's owner-debit check is exactly one debit |
| Solana lending (Kamino Lend, Jupiter Lend) supply | flow not integrated | would change those protocols' instruction allowlists and exact deltas (out of this build's no-interference constraint) |
| Solana Batch Payment and Solana multistep groups (several transactions) | flow not integrated / not one transaction | sign-all groups are several transactions |
| Kora token-paid Solana fees (ADR-0010) | `PLATFORM_FEE_GAS_MODE_UNSUPPORTED` | Kora's repayment must be the last instruction; leg not composed there yet |
| Robinhood Chain swaps (incl. 0x Gasless) | `PLATFORM_FEE_ROUTER_NOT_VERIFIED` | the router's `pull`/`sweepToken` were not verified on that deployment |
| WETH9 wrap/unwrap conversions | `PLATFORM_FEE_CONVERSION_NOT_COLLECTED` | not a pool swap |
| Treasury account missing (Solana wallet or its token ATA) | `PLATFORM_FEE_TREASURY_ACCOUNT_UNAVAILABLE` | the owner never pays FloFi's account rent |
| A Jupiter message that would exceed the size limit with the leg | `PLATFORM_FEE_TRANSACTION_TOO_LARGE` | never squeezed |
| Test networks, Devnet, MOCKED-only providers | network not collectable | mainnets only |

There is no fallback to a separate payment anywhere.

## 4. Security properties (verified by tests)

Treasury only from server configuration and re-validated per network; fee amount, asset, network and treasury bound into the exact bytes the
wallet signs (Solana message hash, EVM calldata digest and manifest hash, batch calls) and re-checked before any wallet request (single flows),
and for a user operation also before FloFi accepts the owner's signature and again before it relays (`groupFeeStillCollectable`: a changed
treasury, policy or the kill switch expires the preparation or blocks the group with nothing sent); tenant and
wallet isolation unchanged (owner-scoped records and ledger rows); no new allowance beyond the reviewed gross amount, no unlimited approval;
nonce reservation, unknown-outcome handling and finality unchanged (a possibly submitted transaction is only ever observed); revenue recorded
only from reconciled on-chain proof; a fee-carrying execution is never itself charged again (the leg belongs to no step; fee settlement transfers
remain excluded); the kill switch refuses new legs and reviewed-but-unsigned legs; historical ledger rows are untouched.

## 5. Database compatibility

No migration. Production schema 39 (0037 ledger, 0038 authorizations) already accepts everything this build writes: the v3 policy id matches the
`^flofi-platform-fee/[a-z0-9.-]{1,40}$` CHECK; integrated collection uses the existing DUE → COLLECTION_PENDING → COLLECTED edges with the
execution's own transaction in `collection.transactions`; accrual reads the proof from `workflow_run_steps.outcome` (0015, already granted to
every role that accrues); settlement (runtime role) reads `workflow_run_groups` (0023, already granted). Production was verified by the owner
before this release: `platform_fee_ledger` has zero rows, `FLOFI_PLATFORM_FEE_ACCOUNTING_FROM` is unset, collection is off — so there are no v2
rows to migrate; historical rows of any policy are kept and never transitioned by v3 settlement.

Release compatibility holds **before activation** (an older release never sees a v3 row it must act on). Once collection has run, rolling back
below this release requires, in order: `FLOFI_PLATFORM_FEE_COLLECTION=off`; no `platform-fee-accrue` from an older build (it would account
v3-era executions under v2 semantics); and waiting until every fee-carrying group and single flow has reconciled or passed its deadline (an
older worker does not know the `PLATFORM_FEE` call or relay re-check).

## 6. WS02 — four UI fixes

1. **Solana lending segmented controls** (`globals.css`): the protocol and market selectors fill the card's width in equal segments of one height
   (26 px), labels centered, no dead space after the last option, no clipping; colours, states and the card's size are unchanged.
2. **Market information** (`lending-reserve-status.tsx`): compact aligned metric rows (Supply/Borrow APR, Est. APY, Rewards APR, Utilization,
   Remaining deposit cap / Available liquidity, Remaining borrow cap, Max LTV, Liquidation LTV / threshold, Collateral, Isolated vault). The
   qualifications (base rate read on chain, APY derived and not a promise, incentives excluded, Earn is never collateral) are hints (hover title
   + screen-reader text). The option rows show the short market name and the base APR. Review risk lines are untouched.
3. **Freshness**: "Updated at HH:MM UTC" / "Atualizado às HH:MM UTC" from the read's own time (none when unread), "Refresh values" /
   "Atualizar valores", and "Outdated values" / "Valores desatualizados" past two minutes. The slot and exact instant stay on the element
   (`data-slot`, `dateTime`). Freshness checks, the refresh read, loading/error states and the revalidation at Simulate are unchanged.
4. **Landing language selector** (`site-preferences.tsx`): pressing the label text or the row's padding no longer moves focus out of the menu (which
   closed it before the click), so the whole row chooses the language; pointer cursor on the radio too. Radio semantics, keyboard navigation,
   focus rings and persistence are unchanged.

### 6.1 Before / after (MOCKED loopback fixtures, Chromium, origin/main 85f784e7 vs this branch)

Measured segment widths in the 234 px control: protocol 113 / 113 px (was sized to content), market 75 / 75 / 75 px (was 48 / 81 / 80 px),
all 26 px high, no overflow, card width unchanged (264 px). Landing: pressing the "Português" label text switched the page language only after
this fix (before: `html lang` stayed `en`; after: `pt-BR`), also covered by `e2e/site.spec.ts`.

| | Before | After |
|---|---|---|
| Lending card, segmented controls (EN, light) | ![before](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/before-card-first-EN-light.png) | ![after](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/after-card-first-EN-light.png) |
| Lending card (PT, dark) | ![before](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/before-card-first-PT-dark.png) | ![after](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/after-card-first-PT-dark.png) |
| Market information (EN, light) | ![before](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/before-facts-jupiter-earn-EN-light.png) | ![after](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/after-facts-jupiter-earn-EN-light.png) |
| Market information (PT, light) | ![before](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/before-facts-jupiter-earn-PT-light.png) | ![after](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/after-facts-jupiter-earn-PT-light.png) |
| Market information (EN, dark) | ![before](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/before-facts-jupiter-earn-EN-dark.png) | ![after](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/after-facts-jupiter-earn-EN-dark.png) |
| Market picker (EN, light) | ![before](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/before-picker-jupiter-EN-light.png) | ![after](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/after-picker-jupiter-EN-light.png) |
| Market options (PT, light) | ![before](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/before-options-jupiter-PT-light.png) | ![after](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/after-options-jupiter-PT-light.png) |
| Landing language menu (EN) | ![before](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/before-landing-menu-EN.png) | ![after](./BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001/after-landing-menu-EN.png) |

## 7. Production activation

The treasury variables are already configured (Railway api, Railway worker, Vercel production); they are not requested again. Collection is
inactive until the three remaining variables are set on **the same three targets**:

1. Confirm the treasury accounts exist: the Solana treasury wallet and its USDC/USDT associated token accounts (classic SPL Token). The EVM
   treasury is an EOA (native ETH fees on Base/Arbitrum/Ethereum are sent to it).
2. Deploy this release (schema 39 unchanged; no migration).
3. Set `FLOFI_PLATFORM_FEE_POLICY_APPROVAL` to the approved financial policy reference (e.g. `FIN-2026-12-01`).
4. Set `FLOFI_PLATFORM_FEE_ACCOUNTING_FROM` to the activation instant in UTC (`2026-12-01T00:00:00Z` or later; never earlier than the deploy).
5. Set `FLOFI_PLATFORM_FEE_COLLECTION=on` last. Redeploy/restart so every process reads it. In the same release, update the fixed sentence
   "FloFi is not currently collecting this fee" / "No momento, a FloFi não cobra essa taxa" (`site-copy.ts` FAQ), the README's "not active"
   wording, and the assistant's general cost answer "not charged at this time" / "não cobrada no momento" (`domain/assistant-answers.ts`
   `fee` / `feeRecorded` / `feeUnknown`, used when no current Review charges it), which describe the state before activation. A Review that charges
   the fee is already answered as charged.
6. Verify: the Admin fee panel shows collection active (no blocker code); a Review of a supported operation shows "FloFi fee (0.80%)" as charged
   with Budget/Operation amount (deducted) or Recipient receives/Total from your wallet (on top).
7. Kill switch and rollback: `FLOFI_PLATFORM_FEE_COLLECTION=off` only (new Reviews carry no leg; reviewed-but-unsigned single-flow legs and user
   operations are refused before the wallet or the relay). Keep `FLOFI_PLATFORM_FEE_ACCOUNTING_FROM` unchanged once collection has run, so fees
   already signed into transactions are still recorded.

No real-funds transaction was made by this build; the first real collection is the owner's own signed execution after activation.

## 8. Residual risks and follow-ups (reported, not changed)

* A wallet batch is answered only after the wallet sent it; its leg is decided at preparation, so the kill switch stops new batch preparations
  and every user operation, but cannot recall a batch request already open in the owner's wallet. That window is bounded on chain: every
  wallet batch expires at its preparation's validity (a swap's own deadline, else a leading `DEADLINE_GUARD`, `user-funded/evm-calls.ts`).
* A user operation the owner signed is BLOCKED before relay (`PLATFORM_FEE_CHANGED_PREPARE_AGAIN`) if collection was switched off or the
  treasury changed in between; a signed, blocked group is not resumable, so the owner ends the run and reviews again (nothing was sent).
* A user operation whose submission was already recorded is resent by reconciliation with the same signed bytes, without a new fee re-check
  (they may already be at the bundler; resending never changes them).
* A workflow run's collection records the proven amount and transaction, not the treasury it reached (the proof itself is verified on chain);
  a treasury rotation is visible only in the group outcome.
* A wallet that ignores `atomicRequired` and executes the calls one by one could land the trailing fee transfer after an earlier step reverted.
  The batch is then a MISMATCH (never revenue) but nothing flags the fee as refundable. Only the verified MetaMask smart account is charged,
  which honours atomic batches.
* The collected asset is taken from the ledger line, not re-read from the proof; today both come from the same reviewed node (hardening).
* Owner decision 4 — Jupiter routes that need more than 56 accounts with the leg: left outside this build. Such a `/build` failure fails the
  Simulate (the operation can be retried); it never carries a leg or is charged silently, and a route that does not fit (`TOO_LARGE`) runs
  uncharged with its reason.
* Owner decision 5 — the Editor's step-by-step sequences (no workflow run) keep their existing behaviour: each step is its own single-flow
  execution, Reviewed, signed and (when collection is active and the step's own transaction carries the leg) charged on its own, as its Review
  shows; the Editor never presents them as one fee-bearing workflow. A step of an OPEN workflow run executed through its own flow is never
  charged on its own (the API checks the run's step by flow and reviewed workflow hash; any doubt means not charged). That check is
  tenant-wide, not per owner: another owner's identical open step only ever makes a direct execution uncharged.
* The Admin fee panel still labels DUE as "Accrued estimate, not collected"; under v3 a DUE row's fee was carried in its transaction and awaits
  proof (Admin copy, outside this build).
* Platform fee shown on the public swap panel: "You pay" is the gross amount; the panel has no separate fee row (the Review carries it).

## 9. Unrelated findings (reported, not changed)

* `src/server/base-liquidity.test.ts` "a run at its 16-attempt limit refuses before reserving the owner's nonce…" times out (5 s) on this WSL
  host both on this branch and on `origin/main` 85f784e7 (same command, `npx vitest run apps/reference-dapp/src/server/base-liquidity.test.ts
  -t "16-attempt limit"`, from the repository root): local-environment behaviour, not this change. The test is unchanged and not weakened; it
  passed in this branch's earlier full run on the same host. CircleCI is the authority.
* `src/admin/rollout.pg.test.ts` "during the migration: … a lock it needs is waited for at most 5 s …" times out against this host's disposable
  PostgreSQL both on this branch and on `origin/main` 85f784e7 (same command): local-environment behaviour, unchanged and not weakened.

* Running a reference-dapp test file from `apps/reference-dapp` instead of the repository root drops the root Vitest config's
  `FLOFI_NETWORK_SCOPE=ENGINEERING_TESTNETS`, so `authorization-plan.test.ts` fails there (5 tests); it passes from the root as CI runs it.
* Execution-side top-up of a dependent exact/fixed consumer from additional wallet funds (WS01 §4 last paragraph) is **not** delivered: the
  consumption rule (`engine/workflow-bindings.ts`) deliberately never spends other funds, and changing it touches every resolver (confirm runs,
  user-funded groups, delegated runs, the Editor sequence). The fee side is already correct (a step combining derived and own funds is
  PARTLY_DERIVED; only the own part is principal).

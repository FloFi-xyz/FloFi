# BUILD-FLOFI-EXECUTION-RECONCILIATION-002

Corrective build: execution reconciliation, workflow lifecycle, worker reliability and Admin consistency. Branch
`build/execution-reconciliation-002` from `origin/main` `444a5a3`. Nothing here was merged, deployed, repaired in production or executed with
funds. Production was read only (Neon `READ ONLY` transactions on branch `production`, Railway worker logs, public JSON-RPC reads). No new
end-user UI element was added; existing components show corrected states.

## 1. Production inventory (refreshed 2026-12-14, read-only)

| Fact | Count |
|---|---:|
| PUBLIC_MAINNET execution records | 206 (11 owner accounts) |
| Reconciled / reverted / unknown submission / pending | 94 / 3 / 2 / 1 |
| Reconciled with `attention_required` | 1 |
| DEAD work items | 97 (`workflow-run.advance` 74, `reconcile` 13, `evidence.archive` 10) |
| Open `workflow-run.advance` item | 1 (READY, 240 deliveries) |
| Workflow runs: RUNNING / HALTED | 1 / 3 |

The audit baseline matched. One more record surfaced in the DEAD set: a universal bridge (`xuni-752c…079b`) whose stopped check was superseded by
its own reconciliation (RECONCILED, evidence archived); it is historical.

## 2. Records, independent verification and outcome

Chain facts were read from two public providers where each served the data (Base: `mainnet.base.org` and `base-rpc.publicnode.com`; Arbitrum One:
`arb1.arbitrum.io`; Ethereum: `ethereum-rpc.publicnode.com`, which serves transactions but not these receipts nor archive state).

| Record | Verified on chain | Root cause | Outcome |
|---|---|---|---|
| A `bat-b405…def0` Base transfer | Receipt status 1 at block 68,217,633 on both Base providers, below the finalized head. Direct type-2 transaction at the reserved nonce 88, exactly one USDC `Transfer` owner → recipient of 100,000 (0.1 USDC). Owner is EIP-7702-delegated to the reviewed DeleGator. Independent relay scan (424 `eth_getLogs` requests, 2,117,316 blocks from the prepared block to the head): **zero** `RedeemedDelegation` logs for the owner, so no relayed duplicate. | The duplicate-relay scan restarted from the prepared block on every observation. Its window (2.1 M Base blocks) exceeded what one observation may read (400 requests), and any refused read (`-32011` rate limit, range caps) discarded all progress. It could never complete, so a verified receipt stayed PENDING until the budget ran out twice. | **Reconcilable**: verified transfer, no duplicate found. Reconciliation path below (no resend). |
| B `ars-1de2…0fd24` Arbitrum swap | Approval status 1 (500,000 → 0 allowance today, consumed by later swaps). Swap status 0, block timestamp 55 s after its SwapRouter02 `multicall` deadline. | On-chain deadline equalled the 60 s Review expiry; the request may be prepared with only 15 s left; inclusion came after it. | **Failed (reverted)**; approval and its gas remain recorded. No obligation. |
| C `bas-5e43…6334` Base swap | Approval status 1; swap status 0. `eth_call` replay at the parent block on both Base providers: `execution reverted: Transaction too old`; included 58 s after the deadline. Allowance of 0.5 USDC to SwapRouter02 still present. | Same. | **Failed (reverted)**. The remaining allowance is the owner's to keep or revoke; never revoked automatically. |
| D `ets-c928…d614e8` Ethereum swap (other owner) | Both transactions in canonical blocks; swap included 45 s after its deadline (receipt status from FloFi's record; this provider withholds old receipts). Allowance 3 USDC remains of 8 approved. | Same. | **Failed (reverted)**. |
| E `xuni-3794…1d21` universal bridge | Conflicting nonce-60 transaction: status 1 on `mainnet.base.org`, an `approve(0x1231…4eae, 1 USDC)`: another FloFi run's own confirmed approval (`xroute-3e24…`), different spender. Reviewed spender `0x4cd0…bc31` allowance today 0. FloFi's alternate-nonce scan completed through block 65,834,048 with no candidate. No deposit attempt exists. | Historical server-side 15-minute inference released nonce 60 (fixed by FIX-FINANCIAL-EXECUTION-TRUTH-001); a later run reused it. Stable conflicts already escalate with bounded backoff; repeated checks came from operator re-inspections (`execution.resume-observation`, 5 times). | **Bridge not executed** (no deposit was ever requested). Reviewed approval not observed and zero allowance today, but a broadcast beyond the scanned range cannot be excluded by the existing proof: kept **UNKNOWN** in FloFi. |
| F `xroute-a096…fd32` router bridge | Conflicting nonce-29 transaction `approve(SwapRouter02, 2 USDC)`: another FloFi run's confirmed swap approval (`ars-1963…`). Reviewed spender (LI.FI) allowance today 0. Alternate-nonce scan complete through 527,518,846, no candidate. | Same class. | Same as E: deposit never requested; approval kept **UNKNOWN**. |
| G `wfr_ihgd…f6m25` expired workflow | No `ethereum-swap` execution run exists for the owner since the step was loaded (no prepare, no wallet request). | Confirm-mode AWAITING_OWNER steps were observed forever: expiry applied only to PENDING/READY steps, and the sweep re-armed every stopped item with a fresh 500-delivery budget (10 items, 5,240 deliveries). | **Nothing was prepared or submitted.** The fix blocks it (`WORKFLOW_RUN_EXPIRED`) on its next pass; the run FAILS as expired. |
| H `wfr_dnp6…o7it`, `wfr_zsdj…4tfl` wallet batches | Both batches: deadline guard + native transfer to the same recipient. Owner ETH balance from `zsdj`'s preparation to past both deadlines dropped by exactly one transaction: 0.001 ETH plus its fee (1,000,552,383,828,861 wei), a plain type-2 transfer at nonce 34, block 62,134,073, inside `dnp6`'s validity, to the reviewed recipient. | No wallet answer was recorded; the existing decline proof cannot prove native-transfer batches (no logs) nor any batch once the owner transacts again. | `zsdj` (0.003 ETH): **not executed within its executable window** (balance conservation). `dnp6` (0.001 ETH): **the reviewed effect occurred once**, by a transaction outside the batch shape; attribution to the request is not provable. Both stay **UNKNOWN** in FloFi (no reviewed path records such proofs); now listed in Support as "Wallet batch outcome unknown". |
| I `jupiter-afb4…f3` | Reconciled, evidence archived 2026-10-25. Flag set by a stopped `evidence.archive` (item 53) before the bundle was archived. Error code written when an unrelated workflow edit invalidated the run's authorization after reconciliation. | (1) Jupiter/Solana transfer/Orca/transfer `invalidate` wrote the review-required code on final records. (2) Nothing released a flag whose cause was later resolved. | Stale. Portfolio shows Completed once the flag is released by the audited repair (dry run selects this run only). |
| J `wfr_w4xo…ndlndx` (testnet) | Step 0 reconciled on Base Sepolia (two transactions, evidence recorded). | Step 1 recomposition failed (`WORKFLOW_RUN_STALE`); run expired 2026-10-30. | **Partial completion, final** (HALTED, not resumable after expiry). Not listed in the Portfolio (MCP-requested run). No change. |

## 3. Worker behaviour

| Before | After |
|---|---|
| The workflow sweep re-armed any open run without a READY/LEASED item, including runs whose item had just exhausted its budget: 30 fresh items for each of two bridges (15,000 deliveries apiece, every ~3 h before KAN-31 pacing). | A run whose newest advance item is DEAD is re-armed only for a legitimate condition: progress after the stop, its expiry pass once, or something possibly in flight (ATTENTION, AWAITING_OWNER/DELEGATED/UNCERTAIN step, SUBMITTED/UNCERTAIN/AUTHORIZED group) after a 6 h cooldown. Owner actions re-arm directly as before. |
| Stalled waits: 10 min after 1 h without change. | Unchanged up to 24 h; after a day without change, 30 min. Passes per day for a stalled 60 s wait: 1,440 → 144 → 48 (unit test). Never scheduled past the run's expiry. |
| Expired confirm-mode owner steps never prepared: observed indefinitely. | Blocked after expiry + 24 h when the flow recorded no run for the step (and the candidate list was not truncated); any recorded flow run keeps it observed. |
| Relay duplicate scan: up to 400 `eth_getLogs` per observation from the prepared block, progress lost on any refusal. | A candidate-free prefix is kept, capped at the `finalized` block read before the scan, monotonic and validated by the store (bound to the submitted attempt); refused reads keep earlier progress; no `finalized` block keeps nothing. Mid-window progress stays in the worker process and is written to the journal every 20,000 blocks, on completion or on refusal (`relayCleanScan`). Second observation of a 4,100-block capped window: under 40 log reads instead of 400; a 60,000-block window under a 10-block provider reconciles in at most 12 journal lines (tests). |
| A flag set by stopped archives stayed after the bundle was archived. | The archive handler releases it in one statement when every stopped task of the run was an archive, the bundle exists, and the run is not observed (logged `evidence.attention_released`). |

Evidence and reconcile handlers, leases, dedupe keys, the 500-delivery/7-day budget and retry classification are unchanged. No cost saving is
claimed beyond the measured request counts above.

## 4. Historical versus active DEAD items (production, read-only, rules of this build)

| Kind | Owner state | Items | Classification |
|---|---|---:|---|
| `workflow-run.advance` | workflow COMPLETED | 60 | Historical (no longer listed as active Support incidents) |
| `evidence.archive` | run reconciled/completed, bundle archived | 10 | Historical (Support already resolves them from the store) |
| `reconcile` | run reconciled, evidence archived | 1 | Historical |
| `reconcile` | A, PENDING and observed | 2 | Active until the resumed check reconciles it |
| `reconcile` | E/F, outcome unknown | 10 | Active (financial outcome unknown; administratively closed is shown separately) |
| `workflow-run.advance` | H, HALTED with unknown wallet batch | 4 | History as tasks; the two runs are now Support incidents "Wallet batch outcome unknown" |
| `workflow-run.advance` | G, RUNNING past expiry | 10 | Active until the deployed worker blocks the step; then historical |

No historical row is deleted.

## 5. Admin consistency

Administrative incident lifecycle, financial outcome, observation lifecycle, evidence archival and owner obligation stay separate: closure
(`SUPPORT_INCIDENT_LIFECYCLE` CLOSED for E and F on 2026-12-04) moves an incident to "Administratively closed" while its outcome remains
"Outcome unknown" and `needs_observation` stays true. Changes: stopped `workflow-run.advance` items of runs that are no longer observed are not
active background-task incidents (previously they would reappear once their later completed item was pruned after 14 days); halted runs with
`WALLET_BATCH_OUTCOME_UNKNOWN` are listed as workflow-run incidents with outcome unknown, high severity, pointing to the existing read-only wallet
batch check. No Admin section, control or action was added.

## 6. Portfolio

- A reverted main action after a confirmed approval is canonical `REVERTED` (final), not `PARTIALLY_COMPLETED`. Only an earlier confirmed non-approval
  action makes a run partially completed; an attempt without a step name counts as an action (fail closed). Developer API v1 responses are
  unchanged (old and new values have the same `final` and `completed`); the MCP execution-status `lifecycle.status` changes for such runs (enum
  values unchanged). Approval status on MCP and channels keeps its previous reading of a settled run with a review-required code (its strict
  evidence check never passes on that code).
- A durable, receipt-proven `REVERTED` run with no observation, no flag and no unknown result keeps "Failed", its message and the existing landed
  label "Approval confirmed · main action failed", and leaves the attention section.
- A settled run's workflow review-required code (`*_SEMANTIC_EDIT_REQUIRES_REVIEW`, `*_WALLET_CHANGED_REVIEW_REQUIRED`) is not that execution's
  attention item. Raw attention flags still show until released.
- Unresolved, observed, flagged and genuinely partial runs stay in the attention section (tests).

## 7. Swap deadline

`onchainSwapDeadline(expiresAt)` = Review expiry + 600 s for every SwapRouter02 transaction FloFi builds (owner preflight, prepared swap, plain
path). The Review still expires at 60 s and no request is prepared after it; the reviewed minimum output still bounds price.

## 8. Historical repair (requires separate owner authorization)

| Record | Mechanism | Dry run (production, read-only) | Expected after |
|---|---|---|---|
| A | Existing audited `admin-cli reconcile-history --run bat-b40545cf450dc5c602469db6c606def0` (Support `execution.resume-observation`, read-only re-observation; precondition `DEAD:OBSERVATION_BUDGET_EXHAUSTED`) after this build is deployed to the worker | Eligible by the registry rule (attention flagged by a transient stop) | RECONCILED with evidence once the persisted scan reaches the head; flag cleared by the recovery's own rule. No transaction. |
| I | New `admin-cli release-attention --run jupiter-afb4e4129e0bcbaa279b6249de2393f3 --apply --approval-ref <REF>` | Selects exactly this run (stopped item 53, bundle archived 2026-10-25) | `attention_required` false; status, code, attempts, evidence and the stopped item unchanged; one audit event |
| G | None needed | — | The deployed worker's next pass on its READY item blocks the step (`WORKFLOW_RUN_EXPIRED`), run FAILED |
| B, C, D | None (presentation follows the shared rule) | — | Failed, out of the attention section |
| E, F, H | None: proof insufficient for FloFi's existing mechanisms | — | Remain UNKNOWN |

Idempotency: `release-attention` re-checks under a row lock and skips a run no longer eligible; `reconcile-history` uses Support's
idempotency key per approval reference. Rollback: `release-attention` only clears a flag the stopped archive set (re-setting it would require
an explicit statement; nothing else changed); a resumed check changes nothing but observation.

Production application (after deploy of API + worker, with owner approval):

```bash
node apps/reference-dapp/backend/admin-cli.ts release-attention --tenant default
```

```bash
node apps/reference-dapp/backend/admin-cli.ts release-attention --tenant default --run jupiter-afb4e4129e0bcbaa279b6249de2393f3 --apply --approval-ref <REF>
```

```bash
node apps/reference-dapp/backend/admin-cli.ts reconcile-history --tenant default --run bat-b40545cf450dc5c602469db6c606def0 --apply --approval-ref <REF> --reason "Resume read-only check after relay scan cursor fix"
```

## 9. Migrations and configuration

No migration, environment variable, Railway, Vercel, Neon or RPC configuration change. The transfer record gains an optional field validated by
the store; older binaries ignore it (rollback safe). The worker role already holds the privileges used.

## 10. Remaining external blockers

- E, F: no proof mechanism can exclude a broadcast of the reviewed approval beyond the scanned range; outcome stays UNKNOWN.
- H: native-transfer wallet batches emit no logs; a balance-conservation proof anchored at the batch deadline (verified manually here) is not an
  existing reviewed mechanism. `dnp6`'s matching transfer cannot be attributed to the request. Both stay UNKNOWN.
- D: the Ethereum receipt status relies on FloFi's recorded receipt; the public provider withheld it (the deadline overrun is independent).
- Public RPC rate limits (`mainnet.base.org` `-32011`) still apply to production observation if that provider is configured.

Accepted residual risks (specialist review, low):

- Swap deadline: on Base and Robinhood (no reviewed nonce), a wallet that reports an explicit refusal (4001) for a swap it actually broadcast
  leaves that transaction executable for up to 600 s more than before, while the same Review may prepare a retry. Owner-bound networks are
  covered by the nonce reservation and the relayed-duplicate scan; every execution is still bounded by the reviewed minimum output.
- Relay scan prefix: a provider that answers an empty `eth_getLogs` for blocks it has not indexed, below the `finalized` block it reports,
  would be trusted once and not re-read. A complete scan within one observation already trusted each such read once; the prefix is capped at
  the finalized block, any log ends it, and nothing is kept without a finalized block.

- Expired owner step: a step's flow page has no server gate tied to the workflow run. A page kept open more than a day past a seven-day window
  could still prepare and sign after the step was blocked; that flow run is reconciled and listed by its own flow, while the workflow run reads
  "expired". The 24 h margin keeps this to that case.

### Specialist review dispositions

| Reviewer | Finding | Disposition |
|---|---|---|
| flofi-workflow | Archive handler's release never fired (its own LEASED task counted as open) | Fixed: the running task id is excluded; PG test |
| flofi-workflow | Release did not check status | Fixed: settled statuses only; PG test |
| flofi-workflow | Expired step could be blocked while its page can still prepare | Margin raised to 24 h; residual documented above |
| flofi-workflow | `truncated` blind to listing caps | Checked: both listings return 25 (> 16 candidates); comment and PG test added |
| flofi-security | Release vs concurrent dead-letter race | Fixed: lock the run row, then evaluate the predicate in a fresh statement (worker and CLI) |
| flofi-security | `invalidate` left authorization on final records | Fixed: authorization always withdrawn; code only while PENDING |
| flofi-security | Cursor not bound to the attempt | Fixed: `validate` requires a submitted attempt and `from` equal to its first executable block |
| flofi-security, flofi-swap | Longer deadline after a misreported refusal | Owner-bound networks: a new swap is refused while the refused attempt's nonce is unconfirmed and pending in the pool. Base/Robinhood and the already-mined case: accepted residual (above) |
| flofi-swap | Prefix trusts one empty read | Accepted residual (above) |
| flofi-swap | No test of the Base multicall deadline | Added (base-swap.test.ts) |
| flofi-developers | Approval status would read a settled review-code run as "not reconciled yet" forever | Fixed locally in `runState` (previous reading kept); unit test |
| flofi-developers | Report overstated the reach of the lifecycle change | Reworded (section 6) |
| flofi-developers | Developer API `reconciled` / webhook for review-code runs (pre-existing) | Not changed; would need a versioned partner change |
| flofi-admin-analytics | Incident page said "no open condition" for the new wallet-batch incident | Fixed: list and page share `UNKNOWN_WALLET_BATCH_RUN`; PG test |
| flofi-admin-analytics | An ended (CANCELLED) run with an unknown batch would vanish | Fixed: HALTED and CANCELLED runs with the code stay incidents; PG test |
| flofi-admin-analytics | Lifecycle text claimed an audited registered recovery for every cleared flag | Reworded |
| flofi-admin-analytics | Release ignored attempts awaiting reconciliation | Fixed: excluded |
| flofi-admin-analytics | Two inaccurate Support texts | Fixed |
| flofi-admin-analytics | Test-network wallet-batch incidents shown as production (environment null), System Health `dead24h` counts stopped advances of ended runs, release leaves `updated_at` | Accepted (pre-existing patterns or by design: the release changes only the flag; owner reads re-fetch summaries) |
| flofi-transfer-payments | Relayed transfers kept re-reading from their own relay | Fixed: the run's own verified, claimed transaction does not end the prefix; test |
| flofi-transfer-payments | A journal line per observation could approach the 16 MiB cap (a line is 25–36 KB) | Fixed: mid-window progress kept in the process; written every 20,000 blocks, on completion or on refusal; bounded-lines test |
| flofi-transfer-payments | Finalized read after the scan | Fixed: read before the scan and used as the cap |
| flofi-transfer-payments | Tests for store tampering and invalidate on final records | Added |

## 11. Rollout and rollback

Deploy API and worker together (ordinary deploy). Order does not matter for safety: an older worker keeps the old re-arm behaviour; an older API
reads the new transfer field as absent. A swap Review created by the previous release (deadline equal to its expiry, 60 s TTL) that is executed
after the deploy is refused once with `OWNER_STATE_CHANGED_REVIEW_REQUIRED` and presents a new Review (fails closed). Rollback is an ordinary
redeploy of the previous release; nothing written by this build needs reverting.

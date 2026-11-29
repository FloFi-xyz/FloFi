# BUILD-FLOFI-HISTORY-RECONCILIATION-LANDING-001 (KAN-31)

Six owner-authorized corrections, nothing else: FIX-01 historical pending records, FIX-02 Your workflows / Seus fluxos presentation,
FIX-03 one FAQ question removed, FIX-04 pricing answer, FIX-05 landing channel badge and protocol marks, FIX-06 README.

Base: `main` 70fe3afde668 (PR #264, production). No migration, dependency, configuration, infrastructure, fee-policy, authentication or
wallet change. **No production record was mutated by this build and no recovery was applied.** Local tests and read-only production
reads are not public execution or certification.

Privacy: production records are named by labels (E1–E3 executions, W1–W5 workflow runs). Identifiers, exact times, chain pairs and
transaction details are omitted because, at this mainnet volume, they could link a record to a wallet on chain. The owner holds the
label map outside the repository.

## 1. FIX-01 investigation (read-only, production, 2026-11-28/29)

Access: the operator role `DATABASE_ADMIN_OPERATIONS_URL` in `REPEATABLE READ READ ONLY` transactions (ad-hoc reads rolled back; the
CLI dry run commits a read-only transaction), Railway worker logs (read-only CLI) and public chain RPCs. This role cannot read
`workflow_run_steps`, `workflow_run_groups`, `workflow_run_events`, `owner_history_visibility` or `execution_nonce_conflicts`; findings
that depend on them say so.

### Aggregate inventory

| Scope | Total | Still observed | Attention |
| --- | ---: | ---: | ---: |
| Executions, PUBLIC_MAINNET | 178 | 3 | 2 |
| Executions, PUBLIC_TESTNET / PUBLIC_DEVNET | 33 / 10 | 0 | 0 |
| Workflow runs on MAINNET handoffs, open | 5 | — | 2 |
| `reconcile` jobs: READY / DONE / DEAD | 2 / 86 / 8 | | |
| `workflow-run.advance` jobs: READY / DONE / DEAD | 5 / 8 / 63 | | |

Every mainnet execution and every History-listed single-card run was projected through History's own mapping (`projectDashboardRun`) on
`main` and on this branch. The 178 executions project as 69 Completed, 9 Completed with attention, 2 Partially completed, 72 Not started
(simulated or reviewed only), 23 Transaction not submitted on `main` (on this branch 19 Canceled, 2 Expired, 2 Transaction not submitted),
2 Unresolved and 1 In progress. None of the other 175 still asks for observation. **Seven records present as pending in History**, plus
one MCP run outside History:

| Label | Kind | Created | Presented | Root cause | Classification |
| --- | --- | --- | --- | --- | --- |
| E1 | Bridge (legacy router) | late Oct | Unresolved | Approval nonce consumed by a different transaction; its check already stopped for operator review | Legitimately unresolved: operator review |
| E2 | Bridge (universal) | late Oct | Unresolved | Same class, but the investigation needs historical chain state the RPC lacks: `INSUFFICIENT_CHAIN_EVIDENCE` with an identical fingerprint 1,366 times, a class that never escalated, re-observed across four 500-delivery jobs | **Code fix** (escalation); then legitimately unresolved: operator review |
| E3 | Bridge (universal), native delivery | late Nov | In progress | `UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE`: the delivery is a settlement-contract call (not a plain transfer), so only a transaction trace proves the credit, and no configured or public endpoint for that destination chain serves traces | Legitimately unresolved: needs a trace-capable RPC (owner decision) |
| W1 | Single-card bridge | late Nov | Needs attention | Source batch reconciled; destination observation unreadable on every pass, retried every ~15 s (stored code `DELEGATION_RPC_UNAVAILABLE`, current pass code `BRIDGE_AWAITING_DELIVERY`) | Legitimately unresolved (funds moved on the source chain); **retry cadence fixed**; operator to inspect its groups |
| W2 | Single-card bridge | late Nov | Needs attention | Submitted batch; its source-chain reads fail at the transport level on every pass (`DELEGATION_RPC_UNAVAILABLE`), retried every ~20 s | Legitimately unresolved (funds may have moved); **retry cadence fixed**; operator to check that chain's read RPC |
| W3, W4 | Single-card transfers | late Nov | In progress | Waiting for the owner's signature (`OWNER_SIGNS_GROUP`) until the run's 7-day expiry | Open until expiry. At expiry, if nothing was handed to the wallet, **they now read Expired** (they would have read Needs attention); a wallet batch handed out and never answered halts as Unresolved (outcome unknown) |
| W5 | MCP swap (not in History) | late Nov | — | Confirm-each-step, its step handed to the owner and never signed (60 s re-check) | Stays observed after its expiry (paced); whether it should end is an owner decision (§8) |

The owner-supplied worker jobs map to these runs: 4092 = W2, 4091 = W1, 4088 = W5, 4062 = a W3/W4 transfer. Each job dies at 500
deliveries (`OBSERVATION_BUDGET_EXHAUSTED`) and the sweep re-arms a fresh one, so the 15–60 s retries never ended (W1 went from 353 to 486
deliveries in about 50 minutes while this build was investigated). No job held an expired lease. No owner example dated Nov 22 matched an
open record (it may have been reconciled or archived since).

## 2. Code-level fixes (FIX-01)

All reuse the canonical mechanisms; none prepares, signs, submits or replays a transaction, and none records an outcome without
transaction-specific final evidence.

| Root cause | Fix | Regression tests |
| --- | --- | --- |
| Never-readable approval nonce conflicts re-observed forever (E2) | `nonceConflictPacing`: an APPROVAL conflict whose stored row is itself `INSUFFICIENT_CHAIN_EVIDENCE` escalates for operator review after 4 unchanged checks, **a week** since first investigated and no later step open (a day-long RPC outage never stops a fresh conflict). Outcome stays UNKNOWN; Admin says "Chain evidence unavailable and unchanged" and names the archive state an RPC must serve | `nonce-conflict.test.ts` |
| Workflow waits retried every 15–60 s for days (W1–W5) | `workflow-run.advance`: once nothing of the run (run, step or group event) changed for 1 h, a wait of ≥ 15 s is retried at least every 10 min; never past an open run's expiry; tight cadences (< 15 s) untouched; observation never stops. An owner action pulls a paced READY job earlier (never later; a leased job is untouched) | `worker-transient.test.ts`, `confirm-run.pg.test.ts` |
| Owner waits re-armed by every sweep | `openWithoutWork` re-arms a confirm run waiting for its owner only once it expired | `confirm-run.pg.test.ts` |
| Crash windows strand a parent behind a blocked step | Stop only after the step was blocked (an owner's load never loses to the expiry pass); a blocked confirm-mode step heals its parent; Resume is one transaction | `confirm-run.pg.test.ts`, `run-view-resumable.test.ts` |
| Unsigned single cards stopped at expiry read "Needs attention" (W3, W4 on expiry) | History reads Expired only when step 0 is provably blocked unsigned (the history read flags attention otherwise) | `run-mapping.test.ts`, `list-runs-single-card.pg.test.ts` |
| Provider hashes lost on sparse responses | Universal bridge keeps FILLED/REFUNDED candidates and persists them before chain reads; FAILED or the opposite settlement status supersedes them (a refund hash is never checked as a fill nor the reverse); a hash kept only from an earlier answer may prove a delivery but never adds a wait or a read failure | `service.test.ts` |
| One unreadable provider hash hid a verified delivery | Per-hash read errors no longer abort the other candidates (an unreadable hash beside a divergent one stays a temporary failure) | `service.test.ts` |
| An order-log outage hid an exact deposit | The exact nonce transaction is still checked; a nonce spent by another transaction stays a temporary failure while the scan cannot run | `service.test.ts` |
| A finalized Solana deposit whose status the node dropped stayed NOT_OBSERVED | The finalized transaction settles the source | `service.test.ts` |
| A pruned block read as a reorganization (router) | Temporary history gap on both legs, never `RECONCILIATION_REQUIRED` | `router-service.test.ts` |

Each bridge and router KAN-31 test fails against `main`'s implementation and passes with the fix.

Inherited from the interrupted session and **reverted** after review: the Solana payout order-binding requirement (both real Relay→Solana
deliveries reconciled in production are unbound, so every such bridge would have stayed pending), a 512-slot `getBlocks` absence scan, a
per-observation Solana cluster check, an unsafe-block NO_CREDIT change, an all-requester `currentStep` expiry check and an "OPEN past expiry
→ ATTENTION" rule (both reach live MCP/channel signing surfaces and need an owner decision, see §8).

## 3. Historical recovery procedure and dry run

`reconcile-history` (admin CLI) keeps its audited apply (`execution.resume-observation` only: re-queues the run's own reconcile task under
its identity, with approval reference, reason, state token, idempotency key, rate limit and audit). Added: `--all-flows`, `--run ID`,
`--after-run ID` cursor; the dry run reads one `REPEATABLE READ READ ONLY` snapshot (nested transactions stay in it; writes fail with
SQLSTATE 25006; the tenant row is never written); **an apply needs explicit or default incident-class codes, or one named run** (never every
observed run of a flow);
a read-only list of open mainnet workflow runs with their advance job and why each is open (no recovery action applies to them; a running
run's text never promises its expiry outcome, because its step may already be in the owner's wallet), with a count of excluded run ids and a
truncation flag. Admin's incident and code texts no longer call an escalation of never-readable evidence a verified investigation.

Production dry run (read-only, 2026-11-29, CLI at `671fdfb2`, production at `70fe3afde668`):
[`production-dry-run.json`](BUILD-FLOFI-HISTORY-RECONCILIATION-LANDING-001/production-dry-run.json)

| Label | Disposition | Recommendation |
| --- | --- | --- |
| E1 | ELIGIBLE | Do not apply: a re-check finds the same evidence and stops again. Operator review of the conflicting transaction. |
| E2 | ALREADY_OBSERVING | No apply needed: after deployment its next check escalates to operator review. |
| E3 | ALREADY_OBSERVING | After a trace-capable RPC for its destination chain is configured (owner decision): if its check has stopped by then, `--run` it. |
| W1–W5 | listed | No recovery action: observed by the worker; W1 and W2 need an operator to read their groups; W3–W5 need their steps read before concluding what expiry will do. |

**Records recovered in production by this build: none.** Records for which a recovery is meaningful today: none (see recommendations).

Commands (operator shell; `DATABASE_ADMIN_OPERATIONS_URL` set in the environment and never printed; a checkout of the deployed commit with
Node 24.21.0, `pnpm install --frozen-lockfile --ignore-scripts` and the workspace packages built, e.g. `pnpm exec turbo run build
--filter='./packages/*'`):

```sh
# Dry run, read-only, all mainnet flows (repeat with --after-run <next> while "next" is set)
node apps/reference-dapp/backend/admin-cli.ts reconcile-history --tenant default --all-flows --limit 100
# One run, after its prerequisite exists (e.g. a trace-capable RPC for E3)
node apps/reference-dapp/backend/admin-cli.ts reconcile-history --tenant default --run <run id>            # dry run
node apps/reference-dapp/backend/admin-cli.ts reconcile-history --tenant default --run <run id> --apply \
  --approval-ref <owner approval> --reason "<why>"                                                         # separate owner authorization
```

Safeguards: read-only dry run; apply needs an approval reference and a reason, goes through the Support & Recovery registry and only
re-queues an observation. Rollback: an apply changes no financial record; a queued check runs read-only to completion or until its budget
(it cannot be cancelled from the Admin); the apply also clears the stopped-check flag where allowed and leaves an audit record. Code
rollback: revert this PR; no schema or data migration is involved.

### Deployment notes (no deployment is part of this build)

A merge to `main` deploys `flofi-api` and `flofi-worker` automatically (Railway triggers on `main`, verified read-only 2026-11-29, not
waiting for CI) and the web through Vercel. The pacing, nonce-conflict, sweep and bridge fixes run in the worker; the History read
`GET /v1/runs/:id?view=history` and the pull-forward run in the API. Until both carry this build, Open on a single-card record reads "not
found" (no data effect), and a paced job may wait up to 10 minutes after an owner action; keep the API and the worker on the same commit.

Post-deploy checks (read-only): worker logs show `workflow_run.stalled_wait` for W1–W5 and their `workflow-run.advance` jobs become due
about 10 minutes apart; E2's next check logs `escalate: true` and its job goes DEAD with `NONCE_CONFLICT_STABLE_OPERATOR_REVIEW`.

## 4. FIX-02 Your workflows / Seus fluxos

Presentation only; durable states are unchanged. One badge component with the canonical treatments: Salvo (neutral), Em curso (clock),
Concluído (checkmark), Requer atenção and Por resolver (warning), Falhou (failure icon), Cancelado and Expirado (neutral), Reembolsado
(its own outlined accent tag); Parcialmente concluído and the unknown-outcome states keep their distinctions. Open on every record:
single-card runs open an owner-scoped read-only summary; a durable record opened from Your workflows returns there; the current run keeps
its live view; a saved workflow (executed or not) reopens on the Canvas. A saved workflow whose last run is settled with evidence reads
Concluído like the equivalent record; otherwise "Execução registrada" (no outcome claim). Cancelled/expired requests are neutral and not
filed under Requer atenção; "Executado" stays the historical category. "+" marks every count whose source has more pages. The History
refresh polls open single-card runs. Opening a record never executes it.

Before/after (`history-before-*.png`, `history-after-*.png`): the real components with the product CSS, fed with records shaped like the
production classes above, with synthetic names and dates.

## 5. FIX-03 to FIX-06

- FIX-03: "A FloFi tem auditoria de segurança?" / "Has FloFi had a security audit?" removed; all other answers and disclaimers remain.
- FIX-04: pricing answer verified against `platform-fee/policy.ts` and `activation.ts`; production schema ledger at 36 (re-checked
  2026-11-28 23:25 UTC), so collection is fail-closed and the copy says FloFi is not currently collecting the fee. The activation runbook
  lists this copy for update before collection is switched on.
- FIX-05: Claude and ChatGPT read Beta in both languages. Aave and Jupiter marks from their brand kits, Orca's own site icon (sources and
  SHA-256 in `public/brand/site/source.md`, enforced by `site.spec.ts`); Uniswap reuses the verified UNI mark. No layout, timing, size or
  reduced-motion change (`site-before-*` / `site-after-*`).
- FIX-06: README screenshot replaced by an anonymous production capture of `/app` (wallet not connected, no account data).

## 6. Specialist reviews

Read-only FloFi specialists, in batches of at most three, each with the scoped diff and its domain context: six on earlier heads, then the
two remaining primary owners (admin-analytics, wallet-execution) on the final head. Every blocker and major finding is fixed; no blocker
remains. The other eleven domains own no changed file (selected only through the coverage-map governance change and shared-core
dependencies) and were not invoked; the cross-domain items they would own (MCP/channel signing surfaces) were reverted to `main`.

| Domain | Result | Applied |
| --- | --- | --- |
| flofi-security | 0 blocker/major; 2 minor, 1 nit | Read-only snapshot for the dry run; apply scope guard; typed SQL fragment helper; the single-card read gated to the History view so MCP/Developer `findOwnedRun` keeps `main`'s behavior (route test) |
| flofi-bridge | 0 blocker/major; 3 minor, 4 nits | FAILED supersedes kept hashes; earlier-only hashes cannot loop; week-long window before a never-readable conflict escalates; denied Solana method not temporary; Admin wording; seven missing tests added |
| flofi-workflow | 0 blocker/major; 5 minor, 5 nits | Heal limited to confirm mode (a user-funded resume race); two live-surface changes reverted (§8); Expired only with a blocked step; pull-forward; one clock; stop log restored; test fixture cleanup |
| flofi-frontend-ux | 1 blocker, 1 major, 6 minor, 7 nits | Stale FAQ e2e assertion fixed; Open workflow restored; inherited filter regrouping reverted; current-run view kept; Refunded treatment; one Expirado label; Editor pointer restored; Cancelado wording |
| flofi-data-privacy | 1 major, 3 minor, 5 nits | This report and the evidence relabelled and coarsened; screenshots re-rendered with synthetic data; CLI revision recorded; wording corrected; SQL branch coverage; no-op enqueue writes skipped; inventory counts/truncation |
| flofi-infrastructure-ci | 1 major, 4 minor, 2 nits | Deploy behavior verified and documented; provenance test covers the protocol marks; leased-job test; command preconditions; source.md wording |
| flofi-admin-analytics (owner, final head) | 1 major, 3 minor, 2 nits | Inventory never promises a running run's expiry outcome (its step may be in the owner's wallet); a never-started class; Support incident and code texts for never-readable evidence (PT included); report wording on rollback, apply guard and E3 |
| flofi-wallet-execution (owner, final head) | 0 blocker/major; 3 minor, 2 nits | Never-readable escalation requires an ERC-20 approve payload and no own wallet-reported hash; a later replacement hash counts; one coverage gap recorded below |

## 7. Gates and certification

Local (WSL, Node 24.21.0, PostgreSQL 18.6), on the final application code:

| Gate | Result |
| --- | --- |
| `pnpm check` (typecheck, lint, production build, schema drift, unit) | typecheck, lint, build and schema drift pass; the first full unit run found 3 failures (two inherited tests not updated for the canonical Failed/Canceled/Expired rules and Resume's atomic scope), fixed and re-run below |
| Full unit suite (`pnpm test`) | 11,058 passed, 2 skipped (the baseline's two skips), 866 files |
| Full PostgreSQL stage (`pnpm test:postgres`) | 1,126 passed in 164 files; `agent_guard.py verify-results --stage postgres`: PASS (89 required suites) |
| Guarded browser profiles | `default-product-2` 112 passed (site, FAQ, dashboard specs), `workflow-acceptance` 6 passed, `owner-history` 16 passed. The first two ran in a private network namespace because closed 127.0.0.1 ports hang on this host (`E2E_PORT_OCCUPIED:8545` before any test) |
| `governance_lite.py` + its 21 unittests, `agent_guard.py check`, `git diff --check` | pass |
| Owner-review corrections after the full runs (admin support texts, inventory classes, escalation hardening) | admin + i18n unit 218 passed, `nonce-conflict.test.ts` 32 passed, `historical-reconciliation.pg.test.ts` 4 passed, typecheck and lint clean; the full suites run again in CircleCI on the final head |

Each KAN-31 regression test was checked against `main`'s implementation where it guards a code fix (bridge and router tests fail
there). CircleCI is the certification authority; the certified head and pipeline are recorded on the pull request.

## 8. Owner decisions and separately documented findings (not changed here)

- E3: native deliveries through the settlement contract need a trace-capable RPC for that destination chain (owner decision, already noted
  in BUILD-FLOFI-FINOPS-AUTOMATED-SYNC-002).
- W1/W2: the operations role cannot read workflow groups/steps/events, so their stored progress (deposit id, scan cursor, batch receipt) was
  not inspected; W2's chain read RPC fails at the transport level on every pass and should be checked (not inspected: it may embed a key).
- A confirm-each-step step handed to the owner and never signed stays open after the run's expiry (observed, now paced). Whether such a run
  should end, and how it is worded on MCP/channel surfaces, is an owner decision (reverted here).
- Pre-existing: a user-funded run left RUNNING behind a BLOCKED group after a crash is not healed; Solana NOT_FOUND after blockhash expiry
  relies on one node's history depth.
- Library rows have no error flags, so a reconciled run the record calls "Completed with attention" reads Concluído there; "Execução
  registrada" is outside the enumerated labels. The FAQ "Posso usar pelo ChatGPT ou pelo Claude?" still answers "Sim, em teste" (copy
  outside FIX-05's literal scope).
- Coverage gap: no backend PostgreSQL test drives the reconcile worker's nonce-conflict path end to end, so the one-line wiring that passes
  the stored classification to the pacing (`backend/app.ts`) is pinned by review and unit tests only.
- New nested lookups on `work_items` by dedupe key (sweep ordering, recovery inventory) use no index beyond the partial open-dedupe one;
  acceptable at today's size.
- Privacy (pre-existing, not changed here): earlier build reports and test fixtures already in the public repository name some of these
  production records by full identifier, with times, block numbers and an explorer link. This build adds no identifier; whether to redact
  those earlier documents (git history keeps them) is an owner decision.

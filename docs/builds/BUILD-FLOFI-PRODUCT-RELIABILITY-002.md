# BUILD-FLOFI-PRODUCT-RELIABILITY-002

Base `bcc2f0b2` after [#411](https://github.com/FloFi-xyz/FloFi/pull/411). Local evidence uses fixtures, isolated PostgreSQL and closed replay. No new chat capability, migration, infrastructure change, permission, signature or public submission.

## P01 · KAN-162

The evidence projection rendered every Aave amount as six-decimal USDC. The same 15,000,000,000,000 atomic units mean **0.000015 WETH** at 18 decimals. Resolve the reserve by reviewed chain and asset, never by the previous swap's input. Match the reconciled observation by transaction hash. For a verified Supply the matched logs prove the supplied amount; the interest-bearing position can change by a different amount. Neither display value funds another step.

On reload, reconstruct the final Supply from the already verified status read, not the browser pointer. Hide it if the connected wallet changes. `execution-evidence`, `sequence-restore` and `execute-workspace` cover registered precisions, mismatched records, owner changes and PT/EN rendering.

## P02 · KAN-161

No Relay change. The `relay-provider` fixtures exercise Base ETH and WETH to Arbitrum WETH, including the constrained native refund alternative; `incident-replay` checks the router credit and recipient. Sequence restoration preserves the completed prefix. ETH → WETH acceptance was reported by the owner; WETH → WETH still needs owner acceptance. Replay is not settlement evidence. KAN-158 remains an acceptance cycle.

## P03 · Recovery and historical records

An `AWAITING_OWNER` step alone could qualify for a new budget after every cooldown. The PostgreSQL regression models 481 deliveries and an exhausted age limit. After expiry plus the existing 24-hour grace, an unchanged wait without outstanding requests can stop polling without claiming that nothing was sent. If a cooldown crosses that boundary, the final expiry check still runs. Missing preparation with conclusive coverage follows the existing expiry rule. A possible submission still requires reconciliation.

A recorded decline alone is insufficient. For a single-step user-funded wallet batch the worker checks the exact preparation after validity plus the two-minute margin, verifies non-execution on chain and rechecks under lock. A positive late answer overrides the rejection in the read model, including submitted-only history. `expiry-observation` and `single-card-run` cover these paths.

For the historical cases, an authorized operator should:

1. Inspect the tenant-scoped run, step, group, preparation, event order, last work item, expiry and existing transaction evidence read-only. Match the owner's wallet and network. Keep identifiers and payloads out of public reports.
2. For the exhausted wait, leave `DEAD` intact. Check for later evidence or an in-flight submission through the normal status and reconciliation paths. An ambiguous record can remain open without a fresh budget. Never infer cancellation from age.
3. For a reported refusal, inspect the normal worker result or the owner's existing end-workflow path. Only a matching verified decline supports “nothing sent”. If evidence conflicts or is unavailable, retain the record for investigation and compare wallet activity with chain receipts. Do not resubmit, re-sign, edit history or force a terminal state.

## P04 · FinOps

- [CircleCI Usage Export v2](https://circleci.com/docs/api/v2/#tag/Usage): personal `Circle-Token` with organization usage access, inclusive UTC bounds, up to 31 days per request. POST creates a job; poll by ID and merge all CSV parts by job ID. A sanitized cancelled job reproduced rejection of null markers in optional dimensions and counters. A missing or malformed executed-job total is still invalid. Credits are usage, not invoiced money. The exact production payload was not available.
- [Vercel FOCUS](https://vercel.com/docs/rest-api/billing/list-focus-billing-charges): bearer token with billing access to the selected team. One JSONL stream, no page cursor. Request the inclusive start and exclusive end at Los Angeles midnight, independently converted to UTC. The old UTC-only parser rejected valid rows. Fixtures cover 23- and 25-hour days and reject UTC-midnight rows, mixed clocks and duplicate costs. Project attribution remains partial; unavailable data is not a zero bill.

No credential change was established as necessary. If access fails, the operator should verify the existing token's role and scope without sharing it. No live billing import was performed.

## P05 · API and RPC

In the mocked `flow-runtime` burst, ten mode and ten public reserve reads went from 20 remote calls to 2. Sharing is per process, limited to overlapping requests within 100 ms and matching context. No result survives completion. The next mode read sees `off`; wallet and fresh reads remain independent. This is not a production latency estimate.

The PostgreSQL `expression` regression shows independent last-edit and notification queries now overlap instead of waiting on each other. `automation.overview_read` records the duration by query group. No schedule or financial decision is cached.

Base swap previews depend on catalog resolution, RPC transport and pacing. The public client serializes starts at least 250 ms apart: 14 sequential envelopes alone can span 3.25 s before the last response. Batching, retries and provider latency affect the actual count. Compare `flow.preview` wall time with `flow.preview_catalog`, `flow.preview_rpc` or `flow.quote_rpc`, and `flow.reserves_rpc` for Aave. Provider and paced durations are cumulative and overlap; do not add them. Compare `reconcile.observed.observation_ms` with `reconcile.transfer_wait.proposed_delay_ms` separately: the latter is a scheduled wait, not RPC latency. Attributing any particular historical slow preview needs correlated telemetry. No production load test or replica change.

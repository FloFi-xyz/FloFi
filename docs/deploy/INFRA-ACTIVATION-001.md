# Infrastructure activation runbook (BUILD-FLOFI-INFRA-HARDENING-001)

For the owner, in WSL. **Nothing here was executed.** Part 1 only reads. Every step of Part 2 changes a provider and needs the owner's decision. The steps are independent, and the order is the safe one.
The release itself needs none of them: merging is enough for the TLS policy, the package cache, the skipped previews, the polls and the worker stop. **Do the check "Before the merge" first.**

Commands follow the providers' documentation of 2026-12-26 and were not run against FloFi's accounts. Never paste a connection string, token or password into a chat, an issue or a report.

| | Target |
| --- | --- |
| Vercel | team `team_absG3FziUYYbVkInIRrJDUYU`, project `flofi` |
| Railway | project `e0ea4b67-f266-48e9-bab9-a7e5dfe55887`, environment `production`, services `flofi-api` and `flofi-worker` |
| Neon | project `wandering-mode-28938220`, database `flofi`, production branch as named in [DATABASE-LEAST-PRIVILEGE.md](DATABASE-LEAST-PRIVILEGE.md) |

## Prerequisites

Vercel Owner or Billing role, Railway workspace admin, Neon organization admin, `psql` 18. Sign in with each CLI's own browser login:

```bash
vercel login
```

```bash
railway login
```

```bash
neon auth
```

For `psql`, use a `PGSERVICE` entry with the **direct** owner host and a protected passfile, plus `sslmode=verify-full` and `sslrootcert=system`. With `sslmode=require` alone `psql` does not verify the server.

## Before the merge: the four connection strings

A string that asks for an unverified connection works today and is refused by this release. Railway's pre-deploy check catches it for the API only. On Vercel, and in the FinOps loop, it would fail at run time.

| Where | Variables |
| --- | --- |
| Vercel, Production and Preview | `DATABASE_URL`, `DATABASE_ADMIN_URL` |
| Railway `flofi-api` and `flofi-worker` | `DATABASE_URL`, and `DATABASE_FINOPS_WORKER_URL` on the worker |

In each dashboard, look only at the end of the value, after the `?`. Vercel does not show a variable marked Sensitive: if you are not sure of one, enter the string again from Neon with `sslmode=verify-full` at the end. `sslmode=require`, `verify-ca`, `verify-full` or no `sslmode` are all fine. `sslmode=disable` or `sslmode=no-verify`, and a `ssl=0`, `ssl=false` or `ssl=no-verify` without any `sslmode`, must become
`sslmode=verify-full` first. A variable named `NODE_TLS_REJECT_UNAUTHORIZED` with the value `0` must not exist. The SSL warnings in the present logs show that at least one string says `require`, `prefer` or `verify-ca`, which is fine.

## Part 1: read only

**R1. Vercel.** Budgets and this cycle's spend:

```bash
vercel billing budgets list --scope team_absG3FziUYYbVkInIRrJDUYU
```

```bash
vercel billing budgets inspect --project flofi --scope team_absG3FziUYYbVkInIRrJDUYU
```

In the dashboard, project `flofi`: *Settings → Build and Deployment* (build machine, concurrency), *Settings → Deployment Protection* (previews), *Firewall* (rules and rate limits), *Settings → Domains*, *Settings → Environment Variables* (names only), and
one deployment's build log, where Turbo prints `cache hit` or `cache miss` for each package and says whether Remote Cache is on.

**R2. Railway.** Usage and the present limits:

```bash
railway usage projects
```

```bash
railway usage limit status
```

In the dashboard, `flofi-worker` → *Settings → Deploy → Teardown*: the draining time must be above 120 s (130 is documented). `deploy/railway/worker.railway.json` says 90, and it wins if the service reads that file. A shorter time cuts a
long drain: nothing is lost, but its items wait up to 60 s for another worker.

**R3. Neon.** The present limit, then the database:

```bash
neon orgs list
```

```bash
neon orgs spending-limit get --org-id "$NEON_ORG_ID"
```

```bash
psql -X -v ON_ERROR_STOP=1 --single-transaction -c "SET TRANSACTION READ ONLY" \
  -c "SELECT max(version) AS schema_version, count(*) AS entries FROM schema_migrations" \
  -c "SELECT rolname, rolconfig FROM pg_roles WHERE rolname LIKE 'flofi%' ORDER BY 1" \
  -c "SELECT usename, state, count(*), max(now() - xact_start) AS oldest_transaction FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1, 2 ORDER BY 1, 2"
```

The audit of roles and grants is the first command of [DATABASE-LEAST-PRIVILEGE.md](DATABASE-LEAST-PRIVILEGE.md#commands).

## Part 2: changes

### M1. Least-privilege database logins

- **Target**: Neon production, database `flofi`. **Status**: READY FOR ACTIVATION if R3 shows the logins or grants missing.
- **Why**: the web, the worker, the console and the operator each hold only what they use. A leaked runtime credential cannot change the schema, the migration ledger, existing Admin audit events or the purge tombstones.
- **Depends on**: the policy accepts only a database at migration 0050. If production has not applied it (the assistant's documents, [BUILD-FLOFI-AGENTIC-RAG-001](../builds/BUILD-FLOFI-AGENTIC-RAG-001.md)), that comes first.
- **Risk**: a missing grant stops a function. Rehearse on an isolated branch.
- **Procedure, verification and rollback**: [DATABASE-LEAST-PRIVILEGE.md](DATABASE-LEAST-PRIVILEGE.md), in its own order.

### M2. Time limits on the runtime login

- **Target**: Neon production, role `flofi_runtime`. **Why**: an instance that dies or is suspended inside a transaction can hold its locks. The application sets 30 s per statement when it connects, which Neon's
  transaction pooler does not guarantee per client. **Benefit**: the server ends such a transaction by itself.
- **Risk**: low. The application's transactions are short and never wait for a network call. The migration login is not changed. Existing pooled connections keep the old value until they close.
- **Rehearsed** on a disposable PostgreSQL 18: set, read back and reset.

```bash
psql -X -v ON_ERROR_STOP=1 --single-transaction \
  -c "ALTER ROLE flofi_runtime SET idle_in_transaction_session_timeout = '60s'" \
  -c "ALTER ROLE flofi_runtime SET statement_timeout = '30s'"
```

- **Verify**: repeat R3's query. For a day, the logs show no `sql_state` `25P03` or `57014`. The retention passes do not log that field, so check them by their result: both counts stay 0.

```bash
psql -X -v ON_ERROR_STOP=1 --single-transaction -c "SET TRANSACTION READ ONLY" \
  -c "SELECT count(*) AS late_payloads FROM channel_events WHERE status = 'PENDING' AND payload_ciphertext IS NOT NULL AND received_at < now() - interval '20 minutes'" \
  -c "SELECT count(*) AS late_messages FROM channel_outbox WHERE status = 'PENDING' AND body_ciphertext IS NOT NULL AND created_at < now() - interval '20 minutes'"
```

- **Rollback**:

```bash
psql -X -v ON_ERROR_STOP=1 --single-transaction \
  -c "ALTER ROLE flofi_runtime RESET idle_in_transaction_session_timeout" \
  -c "ALTER ROLE flofi_runtime RESET statement_timeout"
```

### Cost alerts: how the amounts were chosen

One observation per provider exists, so these are first values: twice the observed cycle where only the present spend is known (Vercel, Neon), and 1.4 times the projection where there is one (Railway). The amounts are not in this public
repository. Set them in your shell, in whole dollars. Review them after two full cycles, and raise them on purpose when usage grows with users. **All three only notify.** Never add `--pause` (Vercel), a hard limit (Railway) or suspension (Neon) to
production: each of them stops automations and people's executions.

| | Variable | Notifies at | Look at first |
| --- | --- | --- | --- |
| Vercel, project | `VERCEL_ALERT` | 50, 75 and 100% | Deployments per day, build CPU minutes per deployment, then function CPU and invocations |
| Railway, workspace | `RAILWAY_ALERT` | 100% | Memory of `flofi-worker`, restarts, `work items waiting longer than 5 minutes` in Admin → Health |
| Neon, organization | `NEON_ALERT` | 80 and 100% | Compute hours per project, staging first, then storage and history |

Growth is expected when deployments or active users grew in the same week. It is abnormal when cost per deployment, or compute hours at the same traffic, rises by half.

### M3. Vercel budget

- **Target**: project `flofi`. **Risk**: none for the service: without `--pause` nothing stops.

```bash
vercel billing budgets set --project flofi --amount "$VERCEL_ALERT" --scope team_absG3FziUYYbVkInIRrJDUYU
```

- **Verify**: `inspect` (R1) shows the amount and **pause off**. **Rollback**: `vercel billing budgets remove --project flofi --scope team_absG3FziUYYbVkInIRrJDUYU`.

### M4. Railway e-mail alert

- **Target**: the workspace. Only the soft value is sent. An omitted hard limit keeps what it was, so check R2 first and remove a hard limit that production could reach.

```bash
railway usage limit update --soft "$RAILWAY_ALERT"
```

- **Verify**: R2. **Rollback**: `railway usage limit update --soft 0`.

### M5. Neon spending notification

- **Target**: the organization, all projects together. **A new limit suspends the databases by default**: `--suspend-on-limit=false` is required.

```bash
neon orgs spending-limit set --amount "$NEON_ALERT" --suspend-on-limit=false --org-id "$NEON_ORG_ID"
```

- **Verify at once**: R3 shows suspension off. **Rollback**: remove the limit in Console → Billing → Spending limit.

### M6. Billing in FloFi's own console

- **Target**: `flofi-worker`, production. Reads the three billing APIs once a day and shows them in Admin → FinOps. **Risk**: three read-only billing tokens on the worker.
- **Procedure, verification and rollback**: [ENVIRONMENT.md](ENVIRONMENT.md), the `FLOFI_FINOPS_*` variables, and [the build's rollout](../builds/BUILD-FLOFI-FINOPS-AUTOMATED-SYNC-002.md).

### S1. Staging compute (a decision, not a recommendation to act now)

`flofi-staging`'s worker keeps staging's Neon compute awake by design. If staging may rest between tests, stop its worker in the Railway dashboard, confirm in Neon that the compute suspends after its idle timeout, and redeploy the worker before the next test.
Automations and reconciliation on staging stand still meanwhile. Rollback: redeploy the worker.

## After the merge

1. The usual order applies: Railway (API and worker) before Vercel.
2. `/readyz` on the API answers 200 and the worker logs `worker.starting`. A start that ends in `DATABASE_TLS_REQUIRED` or `DATABASE_URL_INVALID` means that the connection string asks for an unverified connection or is malformed, or that `NODE_TLS_REJECT_UNAUTHORIZED=0` is set: correct that variable. Never weaken the policy.
3. New Vercel instances log `platform_state.ready` and no `SECURITY WARNING: The SSL modes`.
4. **Rollback of the release**: revert the merge commit. No data, schema or provider setting depends on it.

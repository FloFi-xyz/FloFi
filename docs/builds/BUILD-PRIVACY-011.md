# BUILD-PRIVACY-011 · Staging integration and 012 handoff

The integration starts at staging `504962925c12252f01e3a639a3b7d1f78bc59da1` and incorporates certified main `cf7a6aee1ef6fd5ad8da6c3910f666470545353e`. Their common ancestor is `924c910f2f34a2c37c86c28a2bdda7a92e271f6b`. The branch keeps main's Bitcoin wallet and routes, Nora BRS, Admin V2 and PostHog, open product access, accounts, Chat, editor, notifications, automations, portfolio and DeFi changes. No Flight enrollment is required. Automatic synchronization remains off.

## Database operator procedure

Use only with owner approval per environment. Keep the migration connection out of web, worker and reader services.

1. Rehearse on an isolated PostgreSQL 18 restore. Confirm the direct endpoint, database, owner, tenant, available space, active locks and backup retention. Take a consistent backup and verify a restore including encrypted journals, schedules, campaign mail and follow-ups. Record protected row counts. Pause campaign dispatch, schedule workers and new operations. Keep pending signatures and reservations intact.
2. Install compatible readers for web, API, worker and operator first. Drain older processes. Check readiness and run `SELECT version,name,sha256 FROM schema_migrations ORDER BY version;`. Match every row to the [certificate](../deploy/SCHEMA-COMPATIBILITY.md#39-certificate-0046-convergence). Stop on gaps, drift or unknown entries. An empty installation first uses the standard cloud runtime migration through 28, then the owner CLI commands below in order, only for missing versions through 44.
3. From repository root, provide the direct owner URL through `DATABASE_MIGRATION_URL`. Use `node apps/reference-dapp/backend/admin-cli.ts COMMAND --preview-branch staging` for staging. The future production invocation replaces the final two arguments with `--tenant default`. Each command is separate. Stop and inspect after any failure.

| Versions | Commands in order |
| --- | --- |
| 29–32 | finops-migrate, finops-sync-migrate, position-purge-migrate, single-step-runs-migrate |
| 33–36 | workflow-run-purge-migrate, developer-projects-migrate, studio-migrate, studio-certification-migrate |
| 37–40 | revenue-origins-migrate, revenue-collection-migrate, lending-purge-migrate, bitcoin-recipients-migrate |
| 41–44 | bitcoin-wallet-links-migrate, conversation-history-migrate, transfer-messages-migrate, account-notifications-migrate |
| Exact 44 | privacy-journal-migrate then flight-followups-migrate |
| 45 privacy_journal | flight-followups-migrate |
| 45 flight_followups | privacy-journal-migrate |
| Certified 46 | Neither needed. Repeating either verifies the ledger and applies nothing. |

Both original 0045 SQL files retain their bytes. The missing file runs at ledger version 46. The runner verifies the selected history under the migration lock. A timeout or interrupted acknowledgement calls for rereading the ledger, resolving contention and repeating only the missing command. Never delete or renumber records. Verify the 46-row history, both sets of tables, preserved counts, API readiness, worker startup and CLI no-op before releasing traffic.

4. Only at 46 follow [the role procedure and exact psql invocations](../deploy/DATABASE-LEAST-PRIVILEGE.md#prepare-and-activate-on-neon) in audit, stage, authorized enforce and read-only verification order. Check tenant isolation and denied changes to sealed schedule data. Only cadence, lifecycle, next due and update time are mutable on schedule rows. Keep Admin, runtime, operations and FinOps connections separate.
5. On trouble keep dispatch paused. Roll application code back only to a binary accepting both histories through 46. Keep encrypted data and reconcile all submitted or unknown outcomes. For corruption, restore separately and reconcile subsequent writes and chain outcomes before any owner-approved cutover. Neither old 45 binary can serve 46.

## Product and operational limits

- P03–04 use the product asset picker, scoped balances and private workflow cards. Solana public prerequisites must settle before deposit. Private steps run sequentially with explicit reviews. A withdrawal pays a public Solana address. No automatic downstream public spend or cross-chain private execution is inferred. Save and reopen encrypted drafts with the same account and wallet. Public workflow payloads cannot carry private fields.
- P05 keeps EN/PT private intent and corrections local. Ambiguous requests need clarification. Chat can review directly. A channel handoff carries the operation kind. Use exit or sair to leave private context. Cancel still revokes live approvals.
- P07 gates the managed wallet prompt on account, session, linked wallet, commitment, amount, transaction instructions, simulated debit, fee bound, expiry, pause and exclusive claim. A lost acknowledgement can consume a claim. Never repeat an uncertain submission. Keep the existing derivation and wallet. The server cannot spend private notes.
- P08 preserves reservations on conflicting evidence. Refresh with the original wallet. A single signed deposit can be closed as expired only after finalized expiry, invalid blockhash, absent markers and a later verified scan with no note. Missing legacy evidence, multiple signatures or an unverified relay can require manual investigation. Check outcome on Canvas can fence an interrupted single step before preparation. Partial batches use History for recovery. Never rerun the original list. Schedules require owner approval on each occurrence. A release must match its authorization attempt. A closed browser after schedule authorization can leave a reserved run. Do not delete history to resolve it.

## P06 staging read service

Default Preview builds require `VERCEL_ENV=preview`, `VERCEL_GIT_COMMIT_REF=staging` and the real full `VERCEL_GIT_COMMIT_SHA`. Leave Vercel protection enabled. A protected origin can reject cookie-free reads before the app. Session-linked reads require an explicit choice on unlock. The optional separate reader avoids sending those reads through the Preview wall.

1. Build the workspace packages at this revision. On a dedicated Railway staging service run `node apps/reference-dapp/backend/cloak-reads.ts`. Use Railway-supplied project/environment IDs and PORT. Set `FLOFI_DEPLOYMENT_ENVIRONMENT=staging`, `TENANT_ID=pv-staging-e919a753`, `FLOFI_PUBLIC_ORIGIN` to the exact HTTPS staging **web** origin without a trailing slash and `GRYLOO_SOLANA_RPC_URL` to a server-only Solana Mainnet endpoint. Give it a new dedicated `FLOFI_CLOAK_READ_SECRET` of 32 random bytes encoded as 64 lowercase hex characters. No Vercel metadata, wallet/session keys, API auth token, database connection, analytics or tracing agent.
2. Set the identical secret server-side on the staging web app and `FLOFI_CLOAK_READ_ORIGIN` to the reader's bare HTTPS origin at web build and runtime. Rebuild. Only the origin belongs in client configuration. To revert remove both web settings together and rebuild. Never embed a provider credential or deployment bypass. A browser provider would need restricted credentials and an explicit provider trust decision.
3. Verify exact-origin CORS, rejected cookies, invalid passes, prohibited methods and no transaction forwarding on the reader. Test one clean unlock with no linked consent. Check throttling across users (240 requests per minute shared per reader instance), 401, 429, upstream failures and index lag. Monitor aggregate durations and error classes only. Inspect hosted Vercel, Railway, PostHog, provider logs and error exports with synthetic data before activation. Disable body, header and session replay capture on these paths. Hosted retention has not been independently verified.

The protected web app issues a short-lived cohort pass. The reader sees network metadata, timing and RPC parameters that can identify an account. Public deposits and simulations remain session-bound. The index, relay and RPC providers have their own visibility. This offers no anonymity or unlinkability guarantee.

## P09–10 and BUILD-PRIVACY-012

Use CircleCI certification for the exact PR head including the staging bundle and browser journeys, ordinary bundle exclusion, security, dependency, PostgreSQL, static, unit, fork and public product gates. Keep the scoped SDK 0.2.26 admission, patched graph, AGPL application boundary, source offer and third-party notices. Reassess admission before production. Existing production compilation and session gates exclude Cloak. Activation requires a separate reviewed change in 012. Do not spoof Preview metadata. Confirm approved disclosures, hosting and log retention, monitoring, grants and emergency pause before enabling any new environment. The existing `FLOFI_EXECUTION_PAUSED` switch affects public execution too. Coordinate incidents with the owner.

Owner acceptance requires both FloFi Wallet and Wallet Standard. Verify original account recovery across devices, cancel and reject prompts, review fees and public visibility, then independently reconcile each owner-approved deposit, private payment, withdrawal and supported SOL swap with chain evidence and recovered notes. Interrupt a batch and a scheduled review, verify no duplicate prompt or payment and recover only outstanding recipients. Inspect Chat and Canvas continuity and public Portfolio isolation. Record only redacted results. No financial acceptance is implied by fixtures, read-only observations, browser checks or CI.

### Local evidence before publication

The focused PostgreSQL 18 run passed 37 tests across seven files, including both 45 histories with data, concurrent convergence, privileges and the previously failing user-funded run. The initial wider run lost its final log on a host restart. The focused Chat, Telegram, authorization, RPC, journal and operations run passed 163 tests across seven files. Typecheck passed 17 targets, schema export verification passed 11 exports, and the governance self-tests passed 24 cases. The registry audit reported no known vulnerabilities. These observations do not replace the CircleCI ledger. Use the PR checks for the final revision and browser measurements. No live database change or financial transaction was performed.

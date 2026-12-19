# BUILD-PRIVACY-012 · Cloak production candidate

**Hold public activation.** The owner must record financial acceptance, operational evidence and separate approvals for merge, migration and activation. This runbook does not authorize changes. Use the PR's CircleCI ledger for the exact reviewed SHA and recheck main after manual merge. Never enable automatic staging synchronization.

## P01–P09 release record

| Phase | Evidence and remaining gate |
| --- | --- |
| P01 | Dedicated branch from staging `a696954e176b3183fc43e6aecc9ff8320633a8a0`. Includes #336 `de5b116a96541c159837df82131d339d7f5ff484` and fetched main `cf7a6aee1ef6fd5ad8da6c3910f666470545353e`. Main had no additional commits at intake. |
| P02 | Opt-in production bundle, canonical origin, revision, signed-in scope and schema checks. No Flight, owner or amount gate. Disabled by default. |
| P03 | Both live histories verified read-only below. Restore, operator approval, convergence, effective grants and postchecks pending. |
| P04 | Provider inventory and partial probes below. Verify web secrets in situ, capacity and retention. |
| P05 | Signing, recovery, isolation, disclosure and source checks below. Hosted policies and owner distribution review pending. |
| P06 | No documented owner financial acceptance located in 009–011, #336 or repository issue search. All financial rows below pending. |
| P07 | Require all CircleCI jobs including both enabled builds, ordinary build exclusion, public browser shards, supply chain, governance, static, unit, PostgreSQL, fork and consolidated certification. No result from another SHA transfers. |
| P08 | No merge, live migration, deployment or activation by the agent. |
| P09 | Pre-release HTTPS root returned 200. Post-deployment verification and monitoring pending. |

Preserve Bitcoin and crosschain, Nora, Admin V2, PostHog, Agentic Chat, optional Canvas, Portfolio, wallets, channels, Automations, MCP and public DeFi. No change to public action registries or signing authority in the release delta. Use the public suites and postchecks to verify behavior. A green PR alone cannot establish release.

## Read-only inventory on 2026-12-19

GitHub reported Vercel and both Railway deployments successful for each baseline. Both Railway API and worker pairs use matching endpoint, database and login within each environment. Neon endpoints differ. Each runtime connection reported PostgreSQL 18.7, database `flofi`, role `flofi_runtime`, expected tenant present and no ledger UPDATE. All 45 ordered identities per database passed the shipped schemaCompatibility check and file digests. Both original 0045 files are unchanged.

| Target | Owner | Tenant | Ledger tip | Journal table | Missing command |
| --- | --- | --- | --- | --- | --- |
| Staging | flofi_staging_owner | pv-staging-e919a753 | 45 privacy_journal | present | flight-followups-migrate |
| Production | flofi_owner | default | 45 flight_followups | absent | privacy-journal-migrate |

Railway API RPCs returned the Solana Mainnet genesis hash in both environments. API and worker list Solana RPC and Jupiter configuration with Automations enabled. Production has the canonical public origin. The worker does not need the automation signing secret. Vercel production lists GRYLOO_SOLANA_RPC_URL, JUPITER_API_KEY, Privy ID and secret, database, automation, analytics, Telegram and MCP variables. MCP OAuth access reports open. Sensitive values are masked. Name presence cannot establish web endpoint parity, quotas, Telegram eligibility or working credentials. The public Cloak index head returned HTTP 200. Verify index lag, pinned circuit download, relay availability, Jupiter quotes, linked wallets, Privy domain consent and both notification paths before activation. Never use public transaction submissions as probes.

Use existing same-origin cookie-free pass reads on the public domain. Neither Cloak read variable was listed for production. No dedicated reader is justified by the protected Preview's sign-in wall. Keep both FLOFI_CLOAK_READ_ORIGIN and FLOFI_CLOAK_READ_SECRET unset in production. For the optional staging-only reader follow [011](BUILD-PRIVACY-011.md). Never copy Preview secrets, cookies, bypasses, data or provider keys to production.

## Phase 1 · Compatible deployment with production Cloak off

1. Re-fetch main and staging. Check the reviewed SHA, all PR checks and the staged acceptance record. Obtain explicit owner authorization. Confirm the production switch is absent on all services. The owner merges manually. Check main certification and verify commit provenance of the Vercel production deployment and both Railway services. Confirm staging is running 011 or newer compatible binaries. Include every web function, API replica, worker, scheduler and operator shell. Drain older deployments and queues before migration. Check Railway pre-deploy `schema.compatible`, API `/readyz`, worker heartbeat, account access, Admin and public journeys. Stop on a mismatch.
2. Separately for staging first and production second, confirm the direct Neon project, branch, owner, database, tenant, capacity and locks. Record backup ID, retention and restore time. Rehearse on an isolated restore of that environment. Validate encrypted records, reservations, schedules, occurrences, campaign mail and follow-ups by protected counts and digests before and after. Never expose row contents. Preserve tenant, canonical origin, session secret, wallet and derivation. Do not copy staging to production. Pause dispatch, new operations and scheduled work, drain active writers and keep submitted attempts for reconciliation.
3. In a trusted Bash shell at the reviewed revision with built packages, select the direct owner service via PGSERVICE and protected passfile and inject DATABASE_MIGRATION_URL for **the same endpoint** via the operator secret store. Never supply that URL to hosted services. Use PostgreSQL 18 psql. Run this preflight again just before each authorized step.

```bash
set -euo pipefail
set +x
: "${PGSERVICE:?direct owner service}" "${DATABASE_MIGRATION_URL:?owner URL required}"
psql -X -v ON_ERROR_STOP=1 <<'SQL'
BEGIN READ ONLY;
SELECT current_database(),current_user,session_user,pg_get_userbyid(datdba)
FROM pg_database WHERE datname=current_database();
SELECT tenant_id FROM tenants WHERE tenant_id IN ('pv-staging-e919a753','default');
SELECT version,name,sha256 FROM schema_migrations ORDER BY version;
SELECT to_regclass('flofi_account_privacy_records'),to_regclass('flight_followups');
ROLLBACK;
SQL
```

Check every row against [certificate 39](../deploy/SCHEMA-COMPATIBILITY.md#39-certificate-0046-convergence). Halt on drift, gaps or changed history. Keep direct URLs out of arguments and logs. Only after approval for that database, choose the block matching the verified tip. Execute commands individually. At 46 both commands verify without applying migrations.

```bash
# Staging only, after verified 45 privacy_journal
owner=flofi_staging_owner
node apps/reference-dapp/backend/admin-cli.ts flight-followups-migrate --preview-branch staging
# Verify 46 and both no-ops
node apps/reference-dapp/backend/admin-cli.ts privacy-journal-migrate --preview-branch staging
node apps/reference-dapp/backend/admin-cli.ts flight-followups-migrate --preview-branch staging
```

```bash
# Production only, fresh shell after verified 45 flight_followups
owner=flofi_owner
node apps/reference-dapp/backend/admin-cli.ts privacy-journal-migrate --tenant default
# Verify 46 and both no-ops
node apps/reference-dapp/backend/admin-cli.ts flight-followups-migrate --tenant default
node apps/reference-dapp/backend/admin-cli.ts privacy-journal-migrate --tenant default
```

4. Reread the ledger before no-op checks and after any interrupted acknowledgment. At 46 follow [the full role and consumer procedure](../deploy/DATABASE-LEAST-PRIVILEGE.md#prepare-and-activate-on-neon). Confirm role names, membership, owners and prior protections. Select the corresponding owner above even for an already converged database. Use the following helper for each separate step. Stage only after the audit, verify dedicated logins and consumers, then obtain approval to enforce. Preserve narrow schedule column permissions. Never use owner defaults to restore service.

```bash
flofi_acl_step() {
  local dir=docs/deploy/database-privileges mode=$1
  local -a begin=() change=()
  case "$owner" in flofi_owner|flofi_staging_owner) ;; *) return 1 ;; esac
  case "$mode" in
    audit) begin=(-c 'SET TRANSACTION READ ONLY') ;;
    stage|enforce) change=(-f "$dir/apply.sql") ;;
    verify) mode=enforce; begin=(-c 'SET TRANSACTION READ ONLY') ;;
    *) return 1 ;;
  esac
  psql -X -v ON_ERROR_STOP=1 --single-transaction "${begin[@]}" \
    -c "SET LOCAL flofi_acl.owner = '$owner'" -c "SET LOCAL flofi_acl.mode = '$mode'" \
    -f "$dir/policy.sql" "${change[@]}" -f "$dir/verify.sql"
}
flofi_acl_step audit
# After audit and topology review, run separately
# flofi_acl_step stage
# After consumer smoke checks and owner authorization
# flofi_acl_step enforce
# flofi_acl_step verify
```

Archive protected evidence for all four steps. Verify 46, tenant isolation, journal access, denied sealed-column mutations on the restore, Admin, operations and FinOps, API and worker readiness before releasing traffic. Validate ordinary operations with Cloak still off.

## Acceptance and distribution gates

For each case record staging revision, wallet family/version, device class, time, reviewer, redacted outcome, recovery and a restricted evidence reference. Keep addresses, signatures, amounts, prompts, transaction IDs and credentials out of PRs. The owner alone authorizes wallet prompts. No fixtures or read-only observations satisfy these rows.

- Wallet Standard and FloFi Wallet / Privy on desktop and mobile, rejection, deterministic unlock, private balance recovery with the original wallet on another device and isolation after account change.
- SOL, USDC and USDT deposits with reviewed fees, private payment and recipient recovery, public withdrawals and swaps from private SOL to public USDC or USDT. Independently compare finality, debits and recovered notes. No other private swap route is implied.
- Interrupt a payment and a confidential payroll batch. Verify reservation and duplicate refusal across devices. Reconcile only outstanding recipients. Test scheduled approval, pause and cancellation, Chat corrections, Canvas save/reopen, Portfolio separation and Telegram/MCP action-only links.

The browser derives credentials, processes notes and seals records. Wallet signatures for derivation can unlock funds. Never disclose them. Privy handles managed signing, RPC sees public simulation and account reads, Jupiter sees quote inputs, Cloak processes index and relay traffic. Network, timing, wallet, status, schedule metadata and public chain activity can link users. No anonymity guarantee. Passes are short-lived and read-only. Check rejected cookies, invalid passes, cross-origin requests, unsupported methods, unsigned or altered transactions, 429s and provider quotas across instances. Per-instance limits alone cannot bound the fleet. Only linked signed deposits or validated lookup transactions may be forwarded. Review claim loss and uncertain outcomes require reconciliation.

Before activation record actual log fields, access, retention and deletion windows for Vercel, Railway, Neon backups, PostHog, RPC, Privy, Jupiter, Cloak and error/tracing exports. These hosted policies remain unverified. Use synthetic markers to confirm no request bodies, headers, replay, confidential values or private workflow details reach analytics, support exports, public workflows or external AI. Check EN/PT disclosures and obtain owner approval.

SDK 0.2.26 remains pinned to the AGPL reference app. Preserve scoped GPL proving dependencies, patch, notices and texts. The repository is public and the staging notices were anonymously readable. The release adds exact revision source and notices before unlock and on /privacy. Verify both links anonymously at the deployed SHA, including preferred source, dependency archives, patches, build scripts and installation instructions. Retain accessible copies per [distribution checklist](../../THIRD_PARTY_NOTICES.md#cloak-source-distribution). Block distribution on missing source or notices. Dependency admission is technical evidence only.

## Phase 2 · Owner-authorized activation and monitoring

After all evidence and explicit activation approval, use the same certified code. In WSL, from a trusted CLI session, set only the intended production variables. Confirm main source and provider metadata first. Never set Vercel system metadata manually. Use the Vercel dashboard to rebuild the exact main deployment with current environment and verify the source SHA. Railway variable changes trigger deployments. Check source, schema and readiness for each.

```bash
printf %s enabled | vercel env add FLOFI_CLOAK_PRODUCTION -p flofi -e production --no-sensitive
# After the authorized web rebuild, enable production handoffs and schedule processing
for service in flofi-api flofi-worker; do
  railway variable set -p e0ea4b67-f266-48e9-bab9-a7e5dfe55887 -e production -s "$service" FLOFI_CLOAK_PRODUCTION=enabled
done
```

No RPC change is indicated. If replacement is required and separately authorized, pipe the new production-only secret from a protected environment without tracing. Use `printf %s "$NEW_RPC" | vercel env add GRYLOO_SOLANA_RPC_URL -p flofi -e production --sensitive --force` and, for the selected Railway service only, `printf %s "$NEW_RPC" | railway variable set -p e0ea4b67-f266-48e9-bab9-a7e5dfe55887 -e production -s "$service" --stdin GRYLOO_SOLANA_RPC_URL`. Recheck Mainnet genesis, capacity and provider restrictions. Do not replace working endpoints speculatively.

Verify flofi.xyz, canonical-host restrictions, ordinary authenticated access without enrollment, Portfolio, both wallet types, read-only recovery, Chat, Canvas, payroll, schedule approvals, Telegram and MCP discovery. Smoke-test public financial planning without submission. Monitor aggregate readiness, latency, RPC 401/403/429/5xx, index lag, permission errors, worker backlog, pending reconciliation and private sweep failures. Escalate unexpected prompts, privacy leaks, stale balances or duplicate attempts immediately.

For scoped pause use `printf %s true | vercel env add FLOFI_CLOAK_PAUSED -p flofi -e production --no-sensitive --force` and rebuild immediately. Verify old URLs are inaccessible. Keep recovery and read paths available. Provider changes take effect on redeploy and cannot recall signatures already released. For urgent containment restrict affected deployments at the edge. For full withdrawal set FLOFI_CLOAK_PRODUCTION to disabled on all three services using the activation commands with disabled and Vercel --force. Roll forward or restore only a known schema-46-compatible release. Never revert migrations or delete journals, open claims, reservations or submitted attempts. Reconcile unknown outcomes with the same account and wallet before retry. Restore corruption separately and reconcile subsequent writes and chain outcomes before any owner-approved cutover.

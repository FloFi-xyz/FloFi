# BUILD-ADMIN-V2-001 owner rollout

## Order and access

1. After certification and owner review, roll out the build carrying the 0046 certificate to Vercel, Railway API, worker and operator tooling. Verify readiness on the existing schema. Builds through 0044 refuse a 0045 database. Check the migration ledger and a restorable backup before proceeding.
2. On exact schema 44, in a trusted WSL shell with the direct owner connection in `DATABASE_MIGRATION_URL`, run from repository root
   ```bash
   (cd apps/reference-dapp && node backend/admin-cli.ts flight-followups-migrate --tenant default)
   ```
   Run it with the campaign paused or in a quiet window: it briefly locks the outbox (see the certificate). After a lock timeout, simply rerun. This command installs only follow-ups. Complete [both migrations](../builds/BUILD-PRIVACY-011.md) before applying grants. If behind, use each earlier owner procedure first. Verify the [certificate](SCHEMA-COMPATIBILITY.md#39-certificate-0046-convergence) and apply and verify the [schema 46 role policy](DATABASE-LEAST-PRIVILEGE.md). Admin reads subscriber eligibility, Bitcoin links and follow-ups, inserts requests and audits. Only the existing worker or trusted Flight CLI binds requests to the outbox. No provider credentials are needed in Admin.
3. Review campaign pause, queued historical work, reserves, quotas, domain verification and the existing [Resend setup](FLIGHT-EMAIL-RESEND.md) before enabling any worker. Enabling delivery can release **all** due campaign mail. Keep `RESEND_API_KEY` on the sending service, with the existing `FLOFI_FLIGHT_ACCESS_SECRET` shared with Vercel for unsubscribe. Preserve `FLOFI_EMAIL_DAILY_LIMIT`, `FLOFI_EMAIL_MONTHLY_LIMIT`, `FLOFI_EMAIL_EXTERNAL_DAILY_RESERVE`, `FLOFI_EMAIL_EXTERNAL_MONTHLY_RESERVE`, `FLOFI_EMAIL_PER_SECOND`, `FLOFI_PUBLIC_ORIGIN`, `FLOFI_EMAIL_FROM` and `FLOFI_EMAIL_REPLY_TO`. No new provider or fee configuration is required.
4. In System → Closed campaigns → Flight FloFi, OPERATOR can preview up to 10,000 eligible contacts across all matching pages, or one contact. Only send Flight updates covered by the original notice. Account login alone grants no permission. Imported contacts require explicit campaign consent. Reapplying filters clears drafts. Review expires after five minutes. Identical trimmed copy is excluded per recipient while retained. A batch that exceeds available quota is held whole. Narrow filters before sending oversized batches. QUEUED awaits pickup. SENT proves provider acceptance only. Check FAILED, HELD and UNKNOWN against the existing outbox procedure before taking action. Message text may contain personal data. Do not include credentials or financial details.

## Analytics

Use a dedicated FloFi PostHog project with recording, autocapture, experiments and heatmaps off, and a data retention period set in its settings (the policy refers to the project's retention). No SDK script is injected. Only Vercel needs the seven settings below. Use the existing project if suitably scoped. No live connectivity is implied by a successful build. Generate `FLOFI_POSTHOG_SECRET` once with `openssl rand -hex 32` in your own terminal and keep it in your password manager: erasure requests need it, Vercel cannot show a sensitive value again, and rotating it splits every person's history. From the linked Vercel project in WSL (checked with Vercel CLI 68), add the missing values without echoing them; existing names are reported and skipped, to be changed only with `vercel env update NAME production --sensitive`. Redeploy after owner review.

```bash
existing=$(vercel env ls production 2>/dev/null)
for key in FLOFI_POSTHOG_HOST FLOFI_POSTHOG_PROJECT_ID FLOFI_POSTHOG_TOKEN FLOFI_POSTHOG_SECRET FLOFI_POSTHOG_READ_KEY FLOFI_ANALYTICS_TEAM_ACCOUNT_IDS FLOFI_ANALYTICS_TEAM_WALLETS
do
  if printf '%s\n' "$existing" | grep -qw -- "$key"; then echo "$key already set: skipped"; continue; fi
  read -r -s -p "$key: " value
  printf '\n'
  if [ -n "$value" ]; then printf %s "$value" | vercel env add "$key" production --sensitive; fi
  unset value
done
unset existing
```

Use `https://eu.i.posthog.com` or `https://us.i.posthog.com`, the numeric project ID, ingestion token, a stable high-entropy secret of at least 32 characters and a project-restricted credential with query read access. The two team lists are comma-separated canonical account IDs and verified wallet addresses, or literal `none` only after confirming an empty list. Missing or invalid lists disable activity and collection. They also hide the acquisition report. Every report, past periods included, leaves out these accounts and the anonymous visits made in the same browser and consent before they signed in, whoever made them. List a member's account ID, not only a wallet: an account known only by its wallet returns to the reports if that wallet is unlinked. Visits from before this release in browsers whose earlier cursor was already dropped cannot be recovered. Events are not deleted. Once a team account signs in from a browser that accepted analytics, that browser is marked for that consent, and its signed-out visits are not collected. A browser the team never signed in from cannot be recognized. Sign in once from each, after its account is in the list, and again after accepting cookies again. Store all values server-side. No PostHog variable is needed on Railway. If the existing worker lacks Resend configuration, use the linked Railway project and the actual worker service name (checked with Railway CLI 5.90). `--skip-deploys` only postpones a change: the next worker deploy applies it.

```bash
read -r -p 'Railway worker service name: ' worker
for key in RESEND_API_KEY FLOFI_FLIGHT_ACCESS_SECRET
do
  read -r -s -p "$key (leave empty to preserve): " value
  printf '\n'
  if [ -n "$value" ]; then
    printf %s "$value" | railway variable set "$key" --stdin --service "$worker" --environment production --skip-deploys || break
  fi
  unset value
done
unset value
```

Set `FLOFI_FLIGHT_EMAIL=enabled` only as a separate, deliberate step after reviewing the queue (step 3), for example `railway variable set FLOFI_FLIGHT_EMAIL=enabled --service "$worker" --environment production`, because it releases all due campaign mail. Do not rotate an existing access secret during setup. Use synthetic data in disposable local tests. For owner verification check a consented test visit and aggregate read in the intended project, with no financial operation or email required.

## Analytics erasure

On an erasure or withdrawal request for a signed-in account, compute its PostHog distinct ID in a trusted shell from the repository root, entering the account ID and the existing secret without echoing them, then delete that person with its events in the intended project (PostHog → Persons, or the persons API with a personal key scoped to that project).

```bash
read -r -p 'Account ID: ' account
read -r -s -p 'FLOFI_POSTHOG_SECRET: ' secret; printf '\n'
ACCOUNT="$account" SECRET="$secret" node -e 'const c=require("node:crypto");console.log(c.createHmac("sha256",process.env.SECRET).update(JSON.stringify(["account","default",process.env.ACCOUNT])).digest("hex"))'
unset account secret
```

Replace `default` with the deployment tenant if it differs. Anonymous visits that were never linked to a sign-in cannot be found once the browser's cookies are cleared, and expire under the project retention period. Follow-up emails held for more than seven days are withdrawn by the existing housekeeping.

## Reading the numbers

- Sources are X, LinkedIn, Instagram, WhatsApp, LCC, Partners, Direct, Other and Unknown, from `utm_source` (`x`, `twitter`, `linkedin`, `instagram`, `ig`, `whatsapp`, `lcc`, `partner`, `partners`, `direct`) or else the referring site (LCC has only its links). A visit keeps the source it was recorded with. Those recorded as Other before these names existed, and the temporary links with `utm_source=other`, stay Other: the event does not say which source it was.
- Inventory counts canonical accounts and current verified links separately. EVM addresses span networks. Active wallets are distinct Mainnet execution owners with confirmed completion in the UTC interval. Bitcoin link inventory does not imply Bitcoin execution attribution. Account activity needs a retained link at completion. New means first observed qualifying completion in retained history. Returning means a prior completion plus activity in range. Missing links, owners, unavailable data and truncated reports are labelled. Team exclusions apply to acquisition activity. Anonymous visits cannot be classified as team until sign-in.
- Channel attribution uses persisted creation origins, approved corrections and handoffs. Prepare responses can nest executionId in quote. Bridge simulations use bridgeSimulate. Both are now recognized for future writes. Unknown historical traffic stays unknown. Workflow charts group by creation time. Activity uses reconciled completion timestamps: the fee ledger's recorded completion where readable, otherwise the latest projection update for individual runs.
- The policy rate is 80 basis points on eligible independently introduced principal. Integrated network support covers Ethereum, Base, Arbitrum One, Robinhood Chain and Solana. Bitcoin is outside integrated collection. Multi-transaction groups are ineligible. Only verified collected amounts appear as received, separated by network and asset. No conversion or inferred profit. Eligibility and local configuration cannot establish live API activation. A missing network can also mean no verified collection in range.
- After opt-in, the first-party observer sends site_visited and account_connected, then workflow_simulated, workflow_authorized, workflow_submitted and workflow_completed from committed server records. Only the signed-in account's linked-wallet Mainnet web runs qualify, and only those created between two consecutive observations of the same browser and sign-in at most three minutes apart, that is while the consenting page was visibly open. The analytics Route Handler signs up to 16 such run references for 12 hours into an HttpOnly cookie bound to the session and grant. No simulation, authorization or execution request reads or writes analytics state. API and worker facts are read on a subsequent eligible visit or visible app refresh (90 seconds). Visit sources are reported by the browser and can be self-declared by a scripted client, so treat source counts as indicative; connection and workflow stages cannot be forged. Closing the browser, revocation, unauthenticated activity, unsupported paths or missing evidence can leave stages unobserved. No historical backfill. The funnel counts distinct consenting people in order within the selected interval, with first-touch source. Cache freshness is five minutes with a stale fallback for less than one hour. No optional event is needed for execution.
- System uses existing health, incident, queue, worker and Copilot reports. Request-local traces without a retained aggregate, including chat time to first token, stay in operational logs. No new monitoring backend or Next telemetry is enabled.

CLI and API references are [Vercel environment variables](https://vercel.com/docs/cli/env), [Railway variables](https://docs.railway.com/cli/variable), [PostHog batch capture](https://posthog.com/docs/api/capture) and [aggregate queries](https://posthog.com/docs/api/queries).

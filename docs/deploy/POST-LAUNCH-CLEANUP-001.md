# BUILD-POST-LAUNCH-CLEANUP-001 — closed-beta retirement: configuration cleanup

FloFi is a public mainnet product. The closed-beta access gate is removed from the web BFF (Vercel), the Railway API and the Railway
workers. No application code reads these variables any more, so leaving them set is harmless; removing them is housekeeping.

No database migration is required. No table, row or relationship is dropped: `flight_beta_grants`, `flight_beta_wallets`,
`flight_beta_mcp_accounts` and every Flight campaign table stay as historical records (Admin keeps showing the list, its statuses and the
email history). `flight_beta_mcp_accounts` is still written at MCP consent: it links an MCP account to the FloFi account signed in in that
browser (identity only, never access).

## Variables that are no longer read

| Variable | Where it may be set |
| --- | --- |
| `FLOFI_BETA_ACCESS` | Vercel (Production, Preview), Railway API, Railway worker |
| `FLOFI_BETA_EARLY_ACCESS_ACCOUNTS` | Vercel (Production, Preview), Railway API, Railway worker |
| `FLOFI_BETA_EARLY_ACCESS_TENANT` | Vercel (Production, Preview), Railway API, Railway worker |

Keep every other variable, in particular email (`RESEND_API_KEY`, sender settings, `FLOFI_FLIGHT_ACCESS_SECRET`), authentication (Privy,
`FLOFI_SESSION_SECRET`), database and Admin settings.

Note for the Developer API: live mode no longer requires `FLOFI_BETA_ACCESS=open`; its other prerequisites are unchanged
(`docs/deploy/DEVELOPER.md`).

## Owner commands (WSL), after the merged deployment is verified

Run only with owner approval. Check first which variables exist; remove only the three names above.

```bash
vercel env ls production
```

```bash
vercel env rm FLOFI_BETA_ACCESS production
```

```bash
vercel env rm FLOFI_BETA_ACCESS preview
```

```bash
vercel env rm FLOFI_BETA_EARLY_ACCESS_ACCOUNTS production
```

```bash
vercel env rm FLOFI_BETA_EARLY_ACCESS_TENANT production
```

For each Railway service (API and worker), with the project linked (`railway link`); replace `<service>` with the service name
(`railway variable delete` needs a current Railway CLI; run `railway upgrade` first if the command is unknown):

```bash
railway variables --service <service>
```

```bash
railway variable delete FLOFI_BETA_ACCESS --service <service>
```

```bash
railway variable delete FLOFI_BETA_EARLY_ACCESS_ACCOUNTS --service <service>
```

```bash
railway variable delete FLOFI_BETA_EARLY_ACCESS_TENANT --service <service>
```

A `vercel env rm` or `railway variable delete` that reports the variable does not exist needs no action. Removing a variable can start a
new deployment; that is expected and changes no behavior.

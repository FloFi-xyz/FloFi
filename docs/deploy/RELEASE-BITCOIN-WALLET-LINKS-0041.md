# FloFi: verified Bitcoin wallet links (BUILD-BITCOIN-WALLET-002; migration 0041)

Status: **prepared and certified in this build, not applied anywhere.** Nothing in this build migrates a database to 0041. The ordinary
deployment migration (`migrate`, the Railway API pre-deploy, the Vercel preview bootstrap) still ships schema 28. Only the operator command below,
run by the owner, can apply 0041.

A verified external Bitcoin wallet is shown only to the browser session that proved it: FloFi keeps the proven Native SegWit payment address in
a sealed, session-bound cookie and asks for a new signed-message proof in another session, before and after 0041. Until 0041 is applied, the database
records only the proof's single-use digest. Once the ledger holds exactly the 0041 identity below (version, name and SHA-256), each proof also records a durable
account link: an address can belong to only one account in a tenant, and a session proof for an address that is no longer the account's link is
not shown.

## Identities

| | Version | Name | SHA-256 |
| --- | --- | --- | --- |
| Shipped by this build (unchanged) | 28 | `saved_recipients` | `ee73e909b6747c47c0bca877c8621d55229348177f0e7c6d68e47000a8fca64f` |
| Certified earlier (optional, each with its own procedure) | 29–40 | `finops_ledger` … `bitcoin_recipients` | see `CERTIFIED_FORWARD_MIGRATIONS` |
| **Certified by this build** | 41 | `bitcoin_wallet_links` | `135b284c540fd73a8b6ca4b810ed271350d43d98a58375494797b5fd43616dea` |

Exact bytes: `packages/cloud-runtime/optional-migrations/0041_bitcoin_wallet_links.sql`. Assessment:
[SCHEMA-COMPATIBILITY.md §33](./SCHEMA-COMPATIBILITY.md#33-certificate-0041_bitcoin_wallet_links). Emergency reversal:
[RELEASE-BITCOIN-WALLET-LINKS-0041.reversal.sql](./RELEASE-BITCOIN-WALLET-LINKS-0041.reversal.sql). Migrations 0001–0040 are unchanged.

**Numbering.** 0029–0040 are certified (and optional) ahead of the shipped history, so this table is 0041 and can only follow them. The
`bitcoin-wallet-links-migrate` command never applies 0029–0040 implicitly and refuses any schema below 40
(`BITCOIN_WALLET_LINKS_REQUIRES_SCHEMA_40`). Re-read the production ledger read-only before activation; nothing here assumes a state it has not read.

## How Release A and Release B map to this BUILD

- **Release A = this pull request, merged and deployed.** It contains the certificate entry (base 28, extended with 0041), the frozen SQL in
  `optional-migrations/`, `certificate-0041.pg.test.ts`, SCHEMA-COMPATIBILITY §33, the `bitcoin-wallet-links-migrate` operator command, the
  least-privilege policy pinned to the schema-41 ledger, and the wallet code that uses the table only when 0041 is in the ledger.
  `SHIPPED_MIGRATIONS` stays at 28, so **deploying it applies nothing**.
- **Release B = the owner-run activation**: `bitcoin-wallet-links-migrate` on exact schema 40, only after every database consumer (web, API,
  worker, admin, preview bootstrap) runs Release A and a disposable rehearsal passed. It is never part of a deploy.

Skipping Release A, by applying 0041 while any consumer still runs the 0040-era certificate, takes that consumer down: it refuses schema 41 on
every cold start (`MIGRATION_HISTORY_MISMATCH`).

## What 0041 allows, and what it never allows

0041 adds one empty table, `flofi_bitcoin_wallet_links (tenant_id, account_id, address, linked_at)`:

- one link per account (primary key) and one account per address in a tenant (unique key);
- the address is a lower-case Bech32 Native SegWit (P2WPKH, `bc1q` + 38 characters) public address;
- the foreign key to `flofi_accounts` cascades on account deletion.

The application writes a link only after verifying a fresh, single-use signed-message proof (BIP-137 compact signature whose compressed key
hashes to the address's witness program) bound to the signed-in account, its session, the domain and a five-minute expiry. The proof digest is
recorded in `flofi_account_used_proofs`, so a replay is refused. Reading the address for balances and QR codes requires the session proof and,
with 0041, the matching link. The table holds no key, seed, signature, message or balance. It grants no spending authority: FloFi never signs for, and
cannot move funds from, a linked address.

## Stages

1. **Certificate rollout (Release A).** Merge and deploy this build to every database consumer: Vercel Production, the Railway API, the Railway
   worker, any preview sharing a database and every operator CLI checkout. Confirm each deployment's commit and that each reports
   `schema.compatible` at version 40. A consumer left on the 0040-era certificate would refuse schema 41 after activation.
2. **Rehearsal on a dedicated disposable Neon branch** (never a shared Preview database). From the reviewed checkout, with a direct
   `DATABASE_MIGRATION_URL` for that branch in the operator shell only (never committed, never pasted into chat or logs): record the read-only
   verification below, run the command of stage 3, record the verification again, apply this build's least-privilege policy if the branch uses
   it, restart the API and worker against the branch and confirm they start. Then run the emergency reversal on the same branch and confirm the
   schema-40 catalog returns. **Delete the rehearsal branch once verified:** it is a copy of production personal data and must not outlive the
   rehearsal.
3. **Activation (Release B, owner decision, not authorized by this build).** Precondition: production is at **exactly schema 40** (re-read
   `schema_migrations` read-only first) and stage 1 holds everywhere. Take a Neon restore point. Then, with the direct production
   `DATABASE_MIGRATION_URL`:

   ```
   node apps/reference-dapp/backend/admin-cli.ts bitcoin-wallet-links-migrate --tenant default
   ```

   The result is `{"tenantId":"default","applied":[41]}`; a rerun answers `"applied":[]`. The command checks schema compatibility, refuses below
   schema 40, verifies the file's SHA-256 against the certificate (`BITCOIN_WALLET_LINKS_MIGRATION_DIGEST_MISMATCH`,
   `BITCOIN_WALLET_LINKS_MIGRATION_NOT_CERTIFIED`) and applies only 0041 in one transaction under the migration advisory lock. Its foreign key
   takes a SHARE ROW EXCLUSIVE lock on `flofi_accounts` for the duration of the transaction, so first sign-ins, onboarding and account deletion
   wait briefly; on its five-second lock timeout it rolls back completely and can be retried in a quieter moment. The restore point exists only
   to undo a failed activation before any link is written; delete it once activation is verified.
4. **Least privilege, in the same window.** If the database enforces the least-privilege policy, re-apply this build's policy (pinned to the
   schema-41 ledger) immediately after stage 3. Until it is applied the runtime role has no privilege on the new table; this build then keeps
   working exactly as on schema 40 (it uses links only when the ledger holds 0041 and the connection holds the grants it needs: SELECT, INSERT,
   DELETE and UPDATE of `address` and `linked_at`). No other role receives access.
5. **Verification (read-only).**

   ```sql
   SELECT version, name, sha256 FROM schema_migrations WHERE version >= 40 ORDER BY version;
   SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'flofi_bitcoin_wallet_links'::regclass ORDER BY conname;
   SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'flofi_bitcoin_wallet_links' ORDER BY indexname;
   SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_name = 'flofi_bitcoin_wallet_links' ORDER BY 1, 2;
   SELECT count(*) FROM flofi_bitcoin_wallet_links;
   ```

   Expected constraints: the address CHECK (`^bc1q[02-9ac-hj-np-z]{38}$`), the primary key `(tenant_id, account_id)`, the foreign key to
   `flofi_accounts(tenant_id, account_id) ON DELETE CASCADE`, `UNIQUE (tenant_id, address)` and, on PostgreSQL 18, one NOT NULL constraint per
   column. Expected indexes: `flofi_bitcoin_wallet_links_pkey` and `flofi_bitcoin_wallet_links_tenant_id_address_key`.

## Rollback

- **Before Release B:** any earlier build that serves schema 40.
- **After activation, application rollback:** only to a build carrying this certificate (this release or later). A build whose certificate
  stops at 0040 refuses schema 41 (`MIGRATION_HISTORY_MISMATCH`) and must not be deployed.
- **Never revert the certificate after activation.** `main` auto-deploys the Railway API, the Railway worker and Vercel. Once 0041 is applied, a
  revert of this build on `main` must keep the 0041 certificate entry (`CERTIFIED_FORWARD_MIGRATIONS`), the frozen SQL and their pins, and
  revert feature code only. Otherwise every component refuses schema 41 at its next cold start (an outage). Certificates are never removed
  (§2 of SCHEMA-COMPATIBILITY.md); run the emergency reversal first if the schema itself must go back.
- **A partial revert after activation must keep the disconnect path.** While any link exists, a revert keeps the code that reads and removes a
  link (`bitcoinWalletLink`, `unlinkBitcoinWallet` and the disconnect action) and the retirement blocker, and removes only new links. Otherwise
  owners could no longer remove an association short of deleting their account. A full revert needs the emergency reversal first.
- **Emergency reversal (owner decision, last resort):** valid only while 0041 is the newest migration and no link exists
  (`NOT_CERTIFIED_0041_HEAD`, `BITCOIN_WALLET_LINKS_PRESENT`); it never deletes a link. Run
  `psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f docs/deploy/RELEASE-BITCOIN-WALLET-LINKS-0041.reversal.sql`. Dropping the table also
  removes its foreign-key triggers on `flofi_accounts`, which takes a brief exclusive lock on that table (five-second lock timeout). Afterwards
  re-apply the schema-40 least-privilege policy of the previous release (`git show 4b546b43:docs/deploy/database-privileges/policy.sql`, ledger
  `0c57e152…`). Asserted on disposable PostgreSQL by `certificate-0041.pg.test.ts`, which runs this exact file.
- Never edit the ledger by hand, delete links on owners' behalf, or run other ad hoc DDL.

## Privacy

A link associates a public Bitcoin address with a FloFi account. It is removed when the owner disconnects the wallet or deletes the account
(foreign-key cascade). The duplicate-account retirement check treats a link as a wallet, so a retirement never orphans it.

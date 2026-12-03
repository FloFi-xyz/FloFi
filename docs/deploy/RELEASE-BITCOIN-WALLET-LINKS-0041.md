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
| **Certified by this build** | 41 | `bitcoin_wallet_links` | `539817f7e7ce91778112440c1c971d8e44a4cb7fcd0d73a28cbb04d719090e03` |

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

1. **Certificate rollout (Release A).** Merge and deploy this build to every consumer. Confirm each reports `schema.compatible` at version 40.
2. **Rehearsal.** On a disposable branch of the production database, run the command below and the verification queries. Then run the
   reversal script on the same branch and confirm the schema-40 catalog returns.
3. **Activation (Release B, owner only).** With `DATABASE_MIGRATION_URL` set to the direct owner connection:

   ```
   node apps/reference-dapp/backend/admin-cli.ts bitcoin-wallet-links-migrate --tenant default
   ```

   The result is `{"tenantId":"default","applied":[41]}`; a rerun answers `"applied":[]`. A lock timeout (five seconds on `flofi_accounts`
   for the foreign key) rolls the transaction back completely and can be retried in a quieter moment.
4. **Least privilege.** If the database uses the least-privilege policy, re-apply this build's policy, now pinned to the schema-41 ledger. The
   runtime role receives SELECT, INSERT and DELETE on the new table and UPDATE on `address` and `linked_at` (the upsert). No other role has access.
5. **Verification (read-only).**

   ```sql
   SELECT version, name, sha256 FROM schema_migrations WHERE version >= 40 ORDER BY version;
   SELECT count(*) FROM flofi_bitcoin_wallet_links;
   ```

## Rollback

- Application rollback after Release A and before Release B: any earlier build that serves schema 40.
- After Release B: builds whose certificate stops at 0040 refuse schema 41. Roll back to a build that carries this certificate, or run the
  emergency reversal. The reversal refuses while any link exists (`BITCOIN_WALLET_LINKS_PRESENT`) and only when 0041 is the ledger head
  (`NOT_CERTIFIED_0041_HEAD`). Then re-apply the schema-40 least-privilege policy of the previous release.

## Privacy

A link associates a public Bitcoin address with a FloFi account. It is removed when the owner disconnects the wallet or deletes the account
(foreign-key cascade). The duplicate-account retirement check treats a link as a wallet, so a retirement never orphans it.

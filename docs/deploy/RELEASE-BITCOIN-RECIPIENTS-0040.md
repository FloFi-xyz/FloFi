# FloFi: Bitcoin addresses in Saved Recipients (BTC-NATIVE-001; migration 0040)

Status: **prepared and certified in this build, not applied anywhere.** Nothing in this build migrates a database to 0040. The ordinary
deployment migration (`migrate`, the Railway API pre-deploy, the Vercel preview bootstrap) still ships schema 28. Only the operator command below,
run by the owner, can apply 0040.

Until 0040 is applied, saving a Bitcoin address in the Address Book answers `RECIPIENT_ECOSYSTEM_UNAVAILABLE` before any write, and nothing is
saved. EVM and Solana recipients keep working exactly as before, and Buy Bitcoin still takes a Bitcoin address typed or pasted by the owner.
This build offers Bitcoin recipients only once the ledger holds exactly the 0040 identity below (version, name and SHA-256).

## Identities

| | Version | Name | SHA-256 |
| --- | --- | --- | --- |
| Shipped by this build (unchanged) | 28 | `saved_recipients` | `ee73e909b6747c47c0bca877c8621d55229348177f0e7c6d68e47000a8fca64f` |
| Certified earlier (optional, each with its own procedure) | 29–39 | `finops_ledger` … `lending_history_purge` | see `CERTIFIED_FORWARD_MIGRATIONS` |
| **Certified by this build** | 40 | `bitcoin_recipients` | `eb8d1d7c5c29dc92b89a2bdc644f624c00eb9df55389d4181aaef7f66cddc682` |

Exact bytes: `packages/cloud-runtime/optional-migrations/0040_bitcoin_recipients.sql`. Assessment:
[SCHEMA-COMPATIBILITY.md §32](./SCHEMA-COMPATIBILITY.md#32-certificate-0040_bitcoin_recipients). Emergency reversal:
[RELEASE-BITCOIN-RECIPIENTS-0040.reversal.sql](./RELEASE-BITCOIN-RECIPIENTS-0040.reversal.sql). Migration 0028 is immutable and unchanged.

**Numbering.** Migration numbers are one linear history, and 0029–0039 are certified (and optional) ahead of the shipped history. So the
Bitcoin extension is 0040 and can only follow them. Applying 0029–0039 is the owner's decision, each with its own procedure. The 0040 command
never applies them implicitly and refuses any schema below 39 (`BITCOIN_RECIPIENTS_REQUIRES_SCHEMA_39`). No document records production at schema 39: 0039 (lending
history purge, [RELEASE-LENDING-PURGE-0039.md](./RELEASE-LENDING-PURGE-0039.md)) is documented as not applied, so the last documented
production state is schema 38 at most. Activating 0040 therefore first needs the owner's separate decision on 0039 (its own procedure).
Re-read the ledger read-only before activation (stage 4); nothing here assumes a state it has not read.

## How Release A and Release B map to this BUILD

The certified process ([SCHEMA-COMPATIBILITY.md §2](./SCHEMA-COMPATIBILITY.md#2-certificates), checklist) has two releases. Release A ships the
certificate **before** the migration is applied. Release B applies the migration once every consumer runs Release A. For the optional migrations
(0029 onward), both releases use the same pull request, and they are kept as two separate steps:

- **Release A = this pull request, merged and deployed.** It contains:
  - the certificate entry (`CERTIFIED_FORWARD_MIGRATIONS`, base 28, extended with 0040);
  - the frozen SQL in `optional-migrations/`;
  - `certificate-0040.pg.test.ts` and SCHEMA-COMPATIBILITY §32;
  - the `bitcoin-recipients-migrate` operator command;
  - the Bitcoin Address Book code, gated off until 0040 is in the ledger.

  `SHIPPED_MIGRATIONS` stays at 28 and `packages/cloud-runtime/migrations/` is unchanged, so **deploying it applies nothing**
  (`migrate.applied versions=none`).
- **Release B = the owner-run activation** (stage 4 below): `bitcoin-recipients-migrate` on exact schema 39, only after every database consumer
  runs Release A (stage 2) and a disposable rehearsal passed (stage 3). It is never part of a deploy. The SQL is not copied into `migrations/`:
  that directory must stay contiguous from 0001 (`loadMigrations`), and 0029–0039 are not shipped either.

Skipping Release A, by applying 0040 while any consumer still runs the 0039-era certificate, takes that consumer down: it refuses schema 40 on
every cold start (`MIGRATION_HISTORY_MISMATCH`).

## What 0040 allows, and what it never allows

Allowed after 0040: an account saves a canonical Bitcoin Mainnet address under the ecosystem `BITCOIN`, with a name, exactly like an EVM or
Solana recipient:
- lower-case Bech32 `bc1q…` (P2WPKH, P2WSH) or Bech32m `bc1p…` (P2TR);
- the exact Base58Check text of a `1…` (P2PKH) or `3…` (P2SH) address.

The database checks the shape. The application checks the checksum, version, witness program and Taproot key with `parseBitcoinAddress` before
writing, and stores valid all-upper-case Bech32 in lower case.

Never: testnet, signet or regtest addresses (`tb1…`, `bcrt1…`, `m…`, `n…`, `2…`), mixed-case Bech32, other witness versions, an EVM or Solana
address under `BITCOIN`, or any change to an existing row. A saved recipient is a name for a public address only. It is never a key, custody, an
allowlist entry or an authority to send. Every use re-checks the address and shows it in full at Review, and the owner's own wallet signs.

## Configuration

**No variable is required** for 0040. The Bitcoin network switches of this BUILD (`GRYLOO_BITCOIN_ESPLORA_URLS`, `FLOFI_HANDOFF_BITCOIN`; see
[ENVIRONMENT.md](./ENVIRONMENT.md)) are independent of this migration.

## Staged rollout (each stage needs the previous one; production stages need the owner's explicit approval)

1. **Release (Release A: the pull request, after the owner merges it).** It ships the certificate, the migration file, the
   `bitcoin-recipients-migrate` operator command and the Bitcoin Address Book code (gated). `SHIPPED_MIGRATIONS` stays at 28; deploying applies
   nothing.
2. **Every database consumer runs this release.** That means Vercel Production, the Railway API, the Railway worker, any preview sharing a
   database, and every operator CLI checkout: the 0039-era certificate refuses schema 40, so a consumer left behind would stop serving after
   activation. Confirm each deployment's commit (Vercel `/api/flofi/readiness` → `deployment.commit`; Railway deployment logs).
3. **Rehearsal on a dedicated disposable Neon branch** (never a shared Preview database). From the reviewed checkout, with a direct
   `DATABASE_MIGRATION_URL` for that branch in the operator shell only (never committed, never pasted into chat or logs):
   - bring the branch to exactly schema 39 with the existing commands, if it is not there yet (each is its own owner decision);
   - record the read-only verification below (before);
   - `node apps/reference-dapp/backend/admin-cli.ts bitcoin-recipients-migrate --tenant default` (with `DATABASE_MIGRATION_URL` pointing at the
     rehearsal branch, a copy of production) → `{ "applied": [40] }`; a rerun → `{ "applied": [] }`. `--preview-branch` is only for an empty
     dedicated preview database: it refuses a production copy (`PREVIEW_DATABASE_NOT_DEDICATED`), by design;
   - record the read-only verification again (after) and compare it with the expectations below;
   - apply this build's least-privilege policy ([DATABASE-LEAST-PRIVILEGE.md](./DATABASE-LEAST-PRIVILEGE.md)) if the branch uses it;
   - restart the API and worker against the branch and confirm they start (schema compatible). Signed in on that branch only, save one Bitcoin
     recipient (expect it listed as Bitcoin) and one EVM recipient (unchanged behaviour), then remove both;
   - delete the rehearsal branch once verified: it is a copy of production personal data (account recipients) and must not outlive the
     rehearsal.
4. **Production activation (Release B; owner decision, not authorized by this build).**
   - Precondition: production is at **exactly schema 39** (re-read `schema_migrations` read-only first) and stage 2 holds everywhere.
   - Take a Neon restore point or branch.
   - From the reviewed checkout, with the direct production `DATABASE_MIGRATION_URL` (never committed, never pasted into chat or logs), run:

     ```sh
     node apps/reference-dapp/backend/admin-cli.ts bitcoin-recipients-migrate --tenant default
     ```

     Expected output: `{ "tenantId": "default", "applied": [40] }`; a rerun prints `"applied": []`.
   - What the command does: it checks schema compatibility and refuses below schema 39. It verifies the file's SHA-256 against the certificate
     (`BITCOIN_RECIPIENTS_MIGRATION_DIGEST_MISMATCH`, `BITCOIN_RECIPIENTS_MIGRATION_NOT_CERTIFIED`). It takes the standard migration advisory lock,
     verifies the whole ledger and applies only 0040 in one transaction. On its 5 s lock timeout (a long transaction holding
     `flofi_account_recipients`) it rolls back completely and can be retried in a quieter moment.
   - Verify with the read-only queries below and compare them with the rehearsal's.
   - Re-apply the least-privilege policy, now pinned to the schema-40 ledger.
   - The restore point exists only to undo a failed activation **before any Bitcoin recipient is saved**. Restoring it later would discard
     recipients saved (and deletions made) since, so delete that branch once activation is verified.
5. **Availability.** Within 30 s of activation (the per-process availability cache), each running process offers Bitcoin recipients. No flag
   changes.

## Verification (read-only)

```sql
SELECT version, name, sha256 FROM schema_migrations WHERE version >= 28 ORDER BY version;
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
  WHERE conrelid = 'flofi_account_recipients'::regclass AND contype = 'c' ORDER BY conname;
SELECT ecosystem, count(*) FROM flofi_account_recipients GROUP BY ecosystem ORDER BY ecosystem;
```

Expected:
- **Ledger.** It ends with `40 | bitcoin_recipients | eb8d1d7c5c29dc92b89a2bdc644f624c00eb9df55389d4181aaef7f66cddc682`.
- **CHECK constraints.** The same five names before and after: `flofi_account_recipients_check`, `flofi_account_recipients_ecosystem_check`,
  `flofi_account_recipients_label_check`, `flofi_account_recipients_label_key_check` and `flofi_account_recipients_recipient_id_check`.
- **Changed definitions.** Only two change:
  - `flofi_account_recipients_ecosystem_check` goes from `CHECK ((ecosystem = ANY (ARRAY['EVM'::text, 'SOLANA'::text])))` to
    `CHECK ((ecosystem = ANY (ARRAY['EVM'::text, 'SOLANA'::text, 'BITCOIN'::text])))`;
  - `flofi_account_recipients_check` becomes its previous text with exactly one added branch before the final two parentheses:
    `OR ((ecosystem = 'BITCOIN'::text) AND ((address ~ '^bc1q([02-9ac-hj-np-z]{38}|[02-9ac-hj-np-z]{58})$'::text) OR (address ~
    '^bc1p[02-9ac-hj-np-z]{58}$'::text) OR (address ~ '^1[1-9A-HJ-NP-Za-km-z]{25,33}$'::text) OR (address ~ '^3[1-9A-HJ-NP-Za-km-z]{33}$'::text)))`.
- **Row counts.** The per-ecosystem counts are unchanged by the activation.

These renderings come from PostgreSQL's deparser and are asserted by `certificate-0040.pg.test.ts`. Record the rehearsal's own output on the
Neon version and compare production against it. Any other difference stops the activation.

## Rollback

- **Before activation:** any build is a rollback target exactly as before (schema unchanged).
- **After activation, application rollback:** only to a build carrying this certificate (this release or later). An older build refuses schema 40
  (`MIGRATION_HISTORY_MISMATCH`) and must not be deployed. Bitcoin recipients saved meanwhile stay in the table. A build without Bitcoin
  recipient support does not show them (its strict reader drops them), and they reappear when a Bitcoin-aware build serves again.
- **Never revert the certificate after activation.** `main` auto-deploys the Railway API/worker and Vercel. Once 0040 is applied, a revert of
  BTC-NATIVE-001 on `main` must keep the 0040 certificate entry (`CERTIFIED_FORWARD_MIGRATIONS`), the frozen SQL and their pins; revert feature
  code only. Otherwise every component refuses schema 40 at its next cold start (an outage). Certificates are never removed (§2 of
  SCHEMA-COMPATIBILITY.md); run the emergency reversal first if the schema itself must go back.
- **Stopping new Bitcoin recipients:** this build has no separate switch for it. Owners can remove their own Bitcoin recipients at any time. The
  schema-level stop is the emergency reversal below.
- **A partial revert after activation must keep reading Bitcoin recipients.** A build whose strict reader drops BITCOIN rows hides them from their
  owners while the rows still exist: owners can no longer see, rename or remove them; they still count toward the 100-recipient limit and keep
  their names reserved (`RECIPIENT_LABEL_TAKEN`); and they are no longer masked before a model sees the conversation (the masking promise of
  `domain/saved-recipients.ts`). Account deletion still removes them. So once any BITCOIN row exists, a revert keeps `BITCOIN` in the saved-
  recipient reader, list, remove and masking paths and removes only the save path; a full revert needs the emergency reversal first (which
  requires no BITCOIN row).
- **Emergency reversal (owner decision, last resort):** valid **only while 0040 is the newest migration and no saved recipient has the ecosystem
  `BITCOIN`**. It never deletes a recipient: re-narrowing the checks with Bitcoin rows present would fail, and removing owners' saved data is not
  this procedure's decision. Run `RELEASE-BITCOIN-RECIPIENTS-0040.reversal.sql` in one session with the migration connection (for example
  `psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f docs/deploy/RELEASE-BITCOIN-RECIPIENTS-0040.reversal.sql`). The script:
  - takes the migration runner's advisory lock;
  - refuses unless 0040 (exact identity) is the newest migration (`NOT_CERTIFIED_0040_HEAD`);
  - locks `flofi_account_recipients` and refuses if any Bitcoin recipient exists (`BITCOIN_RECIPIENTS_PRESENT`);
  - restores 0028's two CHECK constraints byte for byte and removes only the 0040 ledger row.

  On any refusal or error the transaction aborts and nothing changes. Afterwards the 0039-era certificate serves the database again. Then
  re-apply the schema-39 least-privilege policy of the previous release (`git show 1e3d7990:docs/deploy/database-privileges/policy.sql`; this
  build's policy is pinned to the schema-40 ledger). Asserted on disposable PostgreSQL by `certificate-0040.pg.test.ts`, which runs this exact file (pending its first CI run when this document was written).
- Never edit the ledger by hand, delete recipients on owners' behalf, or run other ad hoc DDL.

## Evidence and limits

The suites are written for disposable loopback PostgreSQL 18 (the CI postgres stage): `packages/cloud-runtime/test/certificate-0040.pg.test.ts`
and `apps/reference-dapp/backend/bitcoin-recipients-migrate.pg.test.ts` (see §32). They were **not run in the engineering environment**, which has
no PostgreSQL server; the CI certification is their evidence. No production, preview or Neon database was touched. No migration was applied
outside disposable test databases, and no environment variable, gate or fee policy changed.

# FloFi: private transfer messages (V2-UX-TRANSFERS-002; migration 0043)

Status: **prepared and certified in this build, not applied anywhere, not activated.** Nothing in this build migrates a database to 0043. The
ordinary deployment migration (`migrate`, the Railway API pre-deploy, the Vercel preview bootstrap) still ships schema 28. Only the operator
command below, run by the owner, can apply 0043, and the feature stays dark until the owner also provisions `FLOFI_TRANSFER_MESSAGE_SECRET`.
This build never applies 0043 to production or staging.

A sender can attach a short private message ("Pagamento do seu caderno") to one of their own FloFi token transfers. Without this release
(schema 42, or no key) the Send card's message field says private messages are not available yet, a transfer that carries one is stopped
before anything is prepared or sent, and **transfers without a message behave exactly as before**: such a transfer never waits for, depends on or
carries a message.

## Identities

| | Version | Name | SHA-256 |
| --- | --- | --- | --- |
| Shipped by this build (unchanged) | 28 | `saved_recipients` | `ee73e909b6747c47c0bca877c8621d55229348177f0e7c6d68e47000a8fca64f` |
| Certified earlier (optional, each with its own procedure) | 29–42 | `finops_ledger` … `conversation_history` | see `CERTIFIED_FORWARD_MIGRATIONS` |
| **Certified by this build** | 43 | `transfer_messages` | `f0071c6af8a4ca8c9e3bd77789b5c6d382a3aaa5d5d811544136691bb3e9483f` |

Exact bytes: `packages/cloud-runtime/optional-migrations/0043_transfer_messages.sql`. Assessment:
[SCHEMA-COMPATIBILITY.md §35](./SCHEMA-COMPATIBILITY.md#35-certificate-0043_transfer_messages). Emergency reversal:
[RELEASE-TRANSFER-MESSAGES-0043.reversal.sql](./RELEASE-TRANSFER-MESSAGES-0043.reversal.sql). Migrations 0001–0042 are unchanged.

`transfer-messages-migrate` never applies 0029–0042 implicitly and refuses any schema below 42 (`TRANSFER_MESSAGES_REQUIRES_SCHEMA_42`).
Re-read the production ledger read-only before activation; nothing here assumes a state it has not read.

## How Release A and Release B map to this build

- **Release A = this change, merged and deployed.** It contains the certificate entry (base 28, extended with 0043), the frozen SQL in
  `optional-migrations/`, `certificate-0043.pg.test.ts`, SCHEMA-COMPATIBILITY §35, the `transfer-messages-migrate` operator command, the
  least-privilege policy pinned to the schema-43 ledger, and the store and server actions, which act only when 0043 is in the ledger with its
  exact identity, the runtime role holds every grant they use and the sealing key is set. `SHIPPED_MIGRATIONS` stays at 28, so **deploying it
  applies nothing**, and without 0043 or the key it reads and writes nothing (`TRANSFER_MESSAGES_UNAVAILABLE`).
- **Release B = the owner-run activation**: `transfer-messages-migrate` on exact schema 42, after every database consumer (web, API, worker,
  admin, preview bootstrap) runs Release A and a disposable rehearsal passed, then the policy re-applied, then `FLOFI_TRANSFER_MESSAGE_SECRET`
  provisioned on the web deployment. It is never part of a deploy.

Applying 0043 while any consumer still runs the 0042-era certificate takes that consumer down: it refuses schema 43 on every cold start
(`MIGRATION_HISTORY_MISMATCH`).

## What 0043 holds, and what it never holds

One empty table, `flofi_transfer_messages`, keyed by `(tenant_id, run_id)`: one message per transfer run. Each row holds the run (the sender's
FloFi execution record of the transfer), the sender's and the recipient's wallets (namespace `eip155` or `solana`; EVM addresses in lower case),
the network (CAIP-2), the sealing key generation (1), the sealed message, the confirmed transaction (an EVM hash in lower case or a Solana
signature; null until confirmed) and the creation, update and confirmation times. The database refuses any other shape, and a transaction id
without its confirmation time (or the reverse). There is no foreign key and no account id: nothing pre-existing is referenced or locked.

**Encryption.** The message is sealed by the application (`apps/reference-dapp/src/accounts/transfer-message-store.ts`, with the channel seal of
`src/channels/core/crypto.ts`: AES-256-GCM, random IV, authenticated data = tenant | table | run | column) under a key derived with HKDF
(`flofi/transfer-messages/seal/v1`) from the dedicated `FLOFI_TRANSFER_MESSAGE_SECRET`. That secret must be 32–512 characters with no surrounding
spaces, **generated fresh, and different from every other FloFi secret** (the store refuses a value equal to any secret it compares, including
`FLOFI_CONVERSATION_SECRET` and `FLOFI_ADMIN_SESSION_SECRET`; the Admin console refuses an admin key equal to it); otherwise the feature stays
unavailable. This is application-level encryption with a server-held key, not end-to-end: FloFi's servers open a message to show it to a party.
A sealed value moved to another row or tenant does not open. In clear: the run, both wallets, the network, the transaction and the times. There
is no plaintext copy and no plaintext index of a message.

**Who reads it.** Verified wallet ownership only, never an account id: the sender's wallet from the moment the message is attached, and the
recipient's wallet only once `transaction_id` is set, which happens only from the sender's own execution record when it shows the transfer
reconciled (never from a hash the browser sends). The recipient need not have a FloFi account when the message is written. Any other wallet finds
nothing. The sender can replace the message only before the transfer is confirmed (`TRANSFER_MESSAGE_LOCKED` afterwards).

**Never on chain, never authority.** The message is not part of the workflow, its IR, saved plans, approval or share links, MCP or channel
handoffs, the transaction, its calldata or a Solana memo; in chat it is taken out of the sentence before the sentence reaches the assistant. No
column holds a key, a phrase, a credential, a signature, a signing payload, an authorization, a quote or an execution record, and no flow reads
this table to simulate, review, sign or execute. A message that may hold a private key or recovery phrase is refused, as for kept conversations.

## Bounds (technical, not product limits)

| Bound | Value | Why |
| --- | --- | --- |
| One message | 280 characters (at most 1,120 UTF-8 bytes); sealed size 29–1,148 bytes (column check) | A note, not a document; bounds one row. |
| Messages per run | one (primary key `(tenant_id, run_id)`) | A message belongs to exactly one transfer run. |
| Lookups | at most 100 transactions per page of wallet activity | Bounds decryption work per request. |

## Stages

1. **Certificate rollout (Release A).** Merge and deploy to every database consumer (Vercel Production, the Railway API, the Railway worker,
   any preview sharing a database and every operator CLI checkout). Confirm each deployment's commit and that each reports `schema.compatible`
   at version 42.
2. **Rehearsal on a dedicated disposable Neon branch** (never a shared Preview database), from the reviewed checkout, with a direct
   `DATABASE_MIGRATION_URL` for that branch in the operator shell only (never committed, never pasted into chat or logs): record the read-only
   verification below, run the command of stage 3, record it again, apply this build's least-privilege policy if the branch uses it, restart
   the API and worker against it and confirm they start. Then run the emergency reversal and confirm the schema-42 catalog returns. **Delete the
   rehearsal branch once verified.**
3. **Activation (Release B, owner decision, not authorized by this build).** Precondition: production at **exactly schema 42** (re-read
   `schema_migrations` read-only first) and stage 1 everywhere. Take a Neon restore point, then:

   ```
   node apps/reference-dapp/backend/admin-cli.ts transfer-messages-migrate --tenant default
   ```

   The result is `{"tenantId":"default","applied":[43]}`; a rerun answers `"applied":[]`. The command checks schema compatibility, refuses below
   schema 42, verifies the file's SHA-256 against the certificate (`TRANSFER_MESSAGES_MIGRATION_DIGEST_MISMATCH`,
   `TRANSFER_MESSAGES_MIGRATION_NOT_CERTIFIED`) and applies only 0043 in one transaction under the migration advisory lock. It locks no
   existing table; on its five-second lock timeout it rolls back completely and can be retried later. Delete the restore point once activation
   is verified.
4. **Least privilege, in the same window.** Re-apply this build's policy (pinned to the schema-43 ledger). Until then the runtime role has no
   privilege on the new table and the store answers `TRANSFER_MESSAGES_UNAVAILABLE`. The runtime role receives SELECT and INSERT on
   `flofi_transfer_messages` and UPDATE of `content_sealed`, `updated_at`, `transaction_id` and `confirmed_at` only; no DELETE, no TRUNCATE.
   No other role has access.
5. **Key (owner).** Generate a new random secret in the owner's secret manager (for example `openssl rand -hex 32`) and set
   `FLOFI_TRANSFER_MESSAGE_SECRET` on the web deployment only. Never reuse another secret, print it, paste it into chat or commit it. Losing it
   makes every kept message unreadable; rotating it is not supported by this build (key version 1 only) and would need a reviewed re-seal
   procedure. Without the key nothing is read or written and transfers are unaffected.
6. **Verification (read-only).**

   ```sql
   SELECT version, name, sha256 FROM schema_migrations WHERE version >= 42 ORDER BY version;
   SELECT conname FROM pg_constraint WHERE conrelid = 'flofi_transfer_messages'::regclass ORDER BY 1;
   SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_name = 'flofi_transfer_messages' ORDER BY 1, 2;
   SELECT grantee, column_name, privilege_type FROM information_schema.column_privileges WHERE table_name = 'flofi_transfer_messages'
     AND privilege_type = 'UPDATE' ORDER BY 1, 2;
   SELECT count(*) FROM flofi_transfer_messages;
   ```

## Deletion, retention and backups

- **Retention (open owner decision).** A message is kept until an owner-approved procedure removes it. The runtime role cannot delete one, there
  is no automatic expiry, and deleting a FloFi account does not remove a message its wallets sent or received (rows are keyed by run and wallet,
  not by account). The retention period, an erasure procedure for a sender or recipient, the legal basis and the privacy notice text are owner
  and counsel decisions not taken here.
- **Backups (limitation).** Copies remain, sealed, in Neon point-in-time recovery history, in its automatic snapshots, in any restore point taken
  for a release and in any branch created from production, until that window passes or the copy is deleted. Anyone holding both a backup and
  `FLOFI_TRANSFER_MESSAGE_SECRET` could open those copies, so the secret is held to the same standard as the database credentials.
- **No other use.** Messages are not used for personalization, training, profiling or learning, and the store logs no message; errors carry
  closed codes only.

## Rollback

- **Before Release B:** any earlier build that serves schema 42.
- **After activation, application rollback:** only to a build carrying this certificate. A build whose certificate stops at 0042 refuses
  schema 43 and must not be deployed. **Never revert the certificate after activation** (`main` auto-deploys the API, the worker and Vercel):
  a revert keeps the 0043 certificate entry, the frozen SQL and their pins, and reverts feature code only. Removing
  `FLOFI_TRANSFER_MESSAGE_SECRET` is the quick way to stop all reading and writing of messages without deleting anything; on Vercel an
  environment change reaches only new deployments, so it takes effect after the Production deployment is redeployed or promoted.
- **Emergency reversal (owner decision, last resort):** valid only while 0043 is the newest migration and no message exists, confirmed or not
  (`NOT_CERTIFIED_0043_HEAD`, `TRANSFER_MESSAGES_PRESENT`); it never deletes one. Run
  `psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f docs/deploy/RELEASE-TRANSFER-MESSAGES-0043.reversal.sql`, then re-apply the
  schema-42 least-privilege policy of the previous release (`git show a648e0df:docs/deploy/database-privileges/policy.sql`, ledger
  `35da2de3…`). Asserted on disposable PostgreSQL by `certificate-0043.pg.test.ts`, which runs this exact file.
- Never edit the ledger by hand, delete messages on people's behalf, or run other ad hoc DDL.

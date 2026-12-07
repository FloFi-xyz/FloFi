# FloFi: durable conversation history (BUILD-FLOFI-CONVERSATION-HISTORY-001; migration 0042)

Status: **prepared and certified in this build, not applied anywhere, not activated.** Nothing in this build migrates a database to 0042. The
ordinary deployment migration (`migrate`, the Railway API pre-deploy, the Vercel preview bootstrap) still ships schema 28. Only the operator
command below, run by the owner, can apply 0042, and the feature stays dark until the owner also provisions `FLOFI_CONVERSATION_SECRET`.

FloFi V2 (`/app`) lists a person's conversations in Recentes. Without this release (or with history off) that list lives in the page of the
current visit only. With it, a signed-in account that turns **Keep my conversations** on in Privacy & memory keeps its conversations in its
account: title, messages and a restorable state (the plan, whether the Canvas was open, and at most one open authoring question). The previous
presentation's chat (the rollback surface, `FLOFI_APP_SURFACE=legacy`) and its tab-scoped `sessionStorage` copy are unchanged.

## Identities

| | Version | Name | SHA-256 |
| --- | --- | --- | --- |
| Shipped by this build (unchanged) | 28 | `saved_recipients` | `ee73e909b6747c47c0bca877c8621d55229348177f0e7c6d68e47000a8fca64f` |
| Certified earlier (optional, each with its own procedure) | 29–41 | `finops_ledger` … `bitcoin_wallet_links` | see `CERTIFIED_FORWARD_MIGRATIONS` |
| **Certified by this build** | 42 | `conversation_history` | `9cfe708908ac11c085f85e115430da01a15ab9cceea987da9f612eccff3f6fa1` |

Exact bytes: `packages/cloud-runtime/optional-migrations/0042_conversation_history.sql`. Assessment:
[SCHEMA-COMPATIBILITY.md §34](./SCHEMA-COMPATIBILITY.md#34-certificate-0042_conversation_history). Emergency reversal:
[RELEASE-CONVERSATION-HISTORY-0042.reversal.sql](./RELEASE-CONVERSATION-HISTORY-0042.reversal.sql). Migrations 0001–0041 are unchanged.

`conversation-history-migrate` never applies 0029–0041 implicitly and refuses any schema below 41 (`CONVERSATION_HISTORY_REQUIRES_SCHEMA_41`).
Re-read the production ledger read-only before activation; nothing here assumes a state it has not read.

## How Release A and Release B map to this BUILD

- **Release A = this change, merged and deployed.** It contains the certificate entry (base 28, extended with 0042), the frozen SQL in
  `optional-migrations/`, `certificate-0042.pg.test.ts`, SCHEMA-COMPATIBILITY §34, the `conversation-history-migrate` operator command, the
  least-privilege policy pinned to the schema-42 ledger, the store and server actions, and the V2 code that uses them only when 0042 is in the
  ledger with its exact identity, the runtime role holds every grant it needs and the sealing key is set. `SHIPPED_MIGRATIONS` stays at 28, so
  **deploying it applies nothing**, and without the key it reads and writes nothing (`CONVERSATIONS_UNAVAILABLE`).
- **Release B = the owner-run activation**: `conversation-history-migrate` on exact schema 41, after every database consumer (web, API, worker,
  admin, preview bootstrap) runs Release A and a disposable rehearsal passed, then the policy re-applied, then `FLOFI_CONVERSATION_SECRET`
  provisioned on the web deployment. It is never part of a deploy.

Applying 0042 while any consumer still runs the 0041-era certificate takes that consumer down: it refuses schema 42 on every cold start
(`MIGRATION_HISTORY_MISMATCH`).

## What 0042 holds, and what it never holds

Three empty tables, each keyed by `(tenant_id, account_id, …)` with foreign keys that cascade on account deletion:

- `flofi_account_conversation_settings`: the person's choice (`history_enabled`, off unless they turn it on), the notice version they saw and
  when they chose. One row per account; turning history off keeps the row and deletes nothing.
- `flofi_account_conversations`: a conversation's own identity (`cnv_` + 26 base32, minted in the browser, never a workflow id), its sealed
  title, whether the person renamed it, when it was pinned, its sealed state, the state's version (compare-and-set), its message count and its
  creation and activity times.
- `flofi_account_conversation_messages`: one sealed message per `seq` (assigned by the server under a row lock), with the writer's idempotency
  reference (`<writer nonce>:<message id>`, unique per conversation) so a retried batch never duplicates a message.

**Encryption.** Titles, states and messages are sealed by the application with the channel seal (`src/channels/core/crypto.ts`: AES-256-GCM,
random IV, authenticated data = tenant | table | row identity | column; for a message the row identity includes its `seq`) under a key derived
with HKDF (`flofi/conversations/seal/v1`) from the dedicated `FLOFI_CONVERSATION_SECRET`. That secret must be 32–512 characters with no
surrounding spaces and differ from every other server secret FloFi reads (the Admin console's list, `FLOFI_ADMIN_SESSION_SECRET` and the other
service keys; the Privy app secret, the Mercado Pago token and the 0x key are read only by their own modules and are not compared, so the key is
always generated fresh), otherwise the feature stays unavailable. This is application-level encryption with a server-held key, not end-to-end: FloFi's servers open content to show it
to the signed-in account. A sealed value moved to another row, account or tenant does not open. In clear: identifiers, creation/activity/update
times, message counts, the pin time, whether a title was renamed, each message's time and writer reference (`<page nonce>:<number>`, which shows
how many page loads wrote), and the choice record (on/off, notice version, time). There is **no plaintext index of any content**: title search
decrypts the account's own titles on the server, in memory, per request; message text is not searchable.

**Never kept.** Anything the person wrote (every field of their message) that may hold a private key, recovery phrase or other secret — the
chat's own rule, plus twelve nearly distinct word-list-shaped words anywhere in a sentence — and any model message that may hold one, is not
written, never titles a conversation (the first message that may be kept does) and is refused as a rename or a plan name. Messages are kept in
the chat's historical form: answer buttons, the open question, the amount question and focus are stripped; a Review summary the chat displayed is
kept as text (it authorizes nothing). The state never holds a proposal, a Review binding, a quote, a simulation, an approval, an authorization, a
wallet request, a signature or an execution continuation. Its at most one question is an **authoring** question, kept only with the message that
asked it (never a later confirmation or Review message) and the person's message it answers (it is reopened only after that same message), and
cleaned on write and read (`clarificationShape`): FloFi's question without any Review, focus or link; the Copilot's request allow-listed (its kept
fields only, its intent read again under the model contract's parser; never saved-recipient masks — a request of a conversation that masked a saved
recipient's name, or that names one of the page's saved recipients in a turn that never reached the model, is not kept at all —, a failure count, an offer, a Batch Payment hold, an automation, learned meanings, a referent, or an answer
that fills or points at a pending or earlier proposal); an exact Send's destination and the Buy Bitcoin question only with the plan and wallet they
were asked against (until answered, also when saved again from another page). Every string of it is scanned for secrets; a question that may hold
one is dropped and the plan still kept.

**Restoring never acts.** A reopened plan is the saved-plan shape (`validateSavedWorkflow`) and must be simulated and reviewed again; nothing is
simulated, reviewed, signed or sent when a conversation opens. A restored Copilot question comes back **unbound** and answers nothing until the
chat binds it to exactly the same plan (identity, revision and content digest), the same wallet and network, and no pending proposal; any other
context answers it as stale (`COPILOT_CONTEXT_CHANGED`). A restored destination or Buy Bitcoin question is answered only in its plan and wallet
(otherwise the message is read as a new request), and a Buy Bitcoin question past its own 15-minute validity does not come back. A Copilot question
is not reopened where the Copilot cannot interpret (and is closed if the page learns that only after reopening it). FloFi's own lifecycle questions
(add another or review, confirm the workflow, execute now) are never kept.

**What the writer guarantees (`appv2/conversation-sync.ts`).** A conversation deleted in a visit is never written again in it (a deletion that
races a creation deletes the new record again). Turning history on keeps only what follows: conversations this visit already had are offered in
Privacy & memory (“Keep them”), never uploaded by themselves — also when this page never read history as off (a choice recorded after the page
began counts as made in this visit) — and what is said while history is off is never written later, not even after it is turned on again (a batch
the server refuses because history was turned off elsewhere is never sent again either), and a conversation in which something was said while
it was off keeps no open question for the rest of the visit (its text may hold what was said then). After another account signs in elsewhere,
the page also reads no history any more (no list, search, conversation or download) until it is loaded again. A change arriving while a write runs is folded into one
more write of the newest snapshot; the write scheduled for the conversation shown runs at once when the person leaves it (another conversation, or
the page: then it is only started, and the browser may end a request of a page that is closing) instead of being dropped; a conversation being
kept by “Keep them” is written by nothing else meanwhile. After a state conflict, the other device's newer state stands (this page writes no state for that conversation until it is reopened);
after a reopen, no state is written until the Editor shows the plan that was read. V2 conversations are never copied to the tab's sessionStorage
(the `/app` tab copy is unchanged).

**Ownership and isolation.** The account is the verified FloFi session of the request (sealed HttpOnly cookie plus the unrevoked server row),
never an argument and never a wallet; the embedded approval route is refused. Every statement is scoped to `(tenant_id, account_id)` from that
session. Every write and deletion also names the account the page was loaded for (the opaque `server/conversation-scope.ts` digest): when the
request's session is another account — another tab signed in to it — it changes nothing (`ACCOUNT_SESSION_CHANGED`), and that page writes nothing
more. New content (turning history on, creating, appending, saving the state, renaming, pinning) also passes the closed-beta Flight gate
(`withFlightProductAccess`), as other new product use does; reading, turning history off and deleting need the session only.

## Storage limits (technical, not product limits)

There is no limit on how many conversations an account keeps, how many messages a conversation holds, or how long they are kept.

| Bound | Value | Why |
| --- | --- | --- |
| Title | 80 characters, one line | What the sidebar can show; longer first messages are cut with an ellipsis. Rename has the same rule. |
| One message | 65,000 bytes of JSON before sealing (column check 65,536 sealed) | Far above a chat message; bounds one row. A larger message drops its Review summary first, then is not kept. |
| One state | 512 KiB of JSON before sealing | A plan plus one question; bounds the single state row rewritten on each change. |
| One append | 50 messages and 768,000 bytes of JSON per request, enforced by the store (`CONVERSATION_INVALID`) as well as the writer | Fits the Server Action body limit (1 MB by default; `next.config.ts` does not raise it); a longer backlog is sent in several requests. |
| One read page | 2,000,000 bytes of message JSON per page of a conversation or of the download | Well under the 4.5 MB response limit of a hosted function; reopening and the download page through the rest. |
| List page / search results | 50 per page (all pinned first, without a cap), 50 results; query 80 characters | Response size. "Show more" pages through the rest. |
| Writes | 600 per account per 10 minutes (bucket `conversations:<account>`) | Bounds the request rate, not the bytes: at most 600 × 768,000 ≈ 460 MB of message JSON per account per 10 minutes. Measured on disposable PostgreSQL 18 (2026-12-06): a maximum append grows the tables by ~858 KB and writes ~854 KB of WAL, so the worst case is ~515 MB stored and ~513 MB of WAL per account per 10 minutes. |
| Reads that open content | 1,200 per account per 10 minutes (bucket `conversations-read:`): a page of the list, a search, a page of a conversation, a page of the download | Bounds decryption work per account. |
| Erasure | 600 per account per 10 minutes (bucket `conversations-erase:`): turning history off, deleting one or all | Separate, so writes or reads never block turning off or deleting. |
| Guest visit copy | `sessionStorage` of the tab, 30 minutes, read once by the first signed-in page | Only so a guest can choose to keep this visit's conversations after signing in; never uploaded without that choice. |

Title search decrypts the account's titles in batches of 500 per request, so its cost grows linearly with the number of kept conversations. There
is no per-account byte quota: the owner may want operator monitoring of table growth (decision pending, not added here). Representative sizes
(same measurement): a typical message is its JSON plus 28 bytes sealed (12-byte IV, 16-byte tag), e.g. 61 → 89 bytes; a one-step plan's state
is ~1.5 KB and a three-step plan's ~4 KB; a retried append adds nothing.

## Stages

1. **Certificate rollout (Release A).** Merge and deploy to every database consumer (Vercel Production, the Railway API, the Railway worker,
   any preview sharing a database and every operator CLI checkout). Confirm each deployment's commit and that each reports `schema.compatible`
   at version 41.
2. **Rehearsal on a dedicated disposable Neon branch** (never a shared Preview database), from the reviewed checkout, with a direct
   `DATABASE_MIGRATION_URL` for that branch in the operator shell only (never committed, never pasted into chat or logs): record the read-only
   verification below, run the command of stage 3, record it again, apply this build's least-privilege policy if the branch uses it, restart
   the API and worker against it and confirm they start. Then run the emergency reversal and confirm the schema-41 catalog returns. **Delete the
   rehearsal branch once verified.**
3. **Activation (Release B, owner decision, not authorized by this build).** Precondition: production at **exactly schema 41** (re-read
   `schema_migrations` read-only first) and stage 1 everywhere. Take a Neon restore point, then:

   ```
   node apps/reference-dapp/backend/admin-cli.ts conversation-history-migrate --tenant default
   ```

   The result is `{"tenantId":"default","applied":[42]}`; a rerun answers `"applied":[]`. The restore point exists only to undo a failed
   activation before anything is kept: delete it once activation is verified (it is a copy of production personal data). The command checks schema compatibility, refuses below
   schema 41, verifies the file's SHA-256 against the certificate (`CONVERSATION_HISTORY_MIGRATION_DIGEST_MISMATCH`,
   `CONVERSATION_HISTORY_MIGRATION_NOT_CERTIFIED`) and applies only 0042 in one transaction under the migration advisory lock. Its foreign keys
   take a SHARE ROW EXCLUSIVE lock on `flofi_accounts`; on its five-second lock timeout it rolls back completely and can be retried later.
4. **Least privilege, in the same window.** Re-apply this build's policy (pinned to the schema-42 ledger). Until then the runtime role has no
   privilege on the new tables and the store answers `CONVERSATIONS_UNAVAILABLE`. The runtime role receives SELECT, INSERT and DELETE on
   conversations; SELECT and INSERT on settings and messages; UPDATE of `history_enabled`, `notice_version`, `changed_at` (settings) and of
   `title_sealed`, `title_custom`, `pinned_at`, `state_sealed`, `state_version`, `message_count`, `last_activity_at`, `updated_at`
   (conversations). Messages are never updated or deleted one by one; they leave with their conversation. No other role has access.
5. **Key (owner).** Generate a new random secret in the owner's secret manager and set `FLOFI_CONVERSATION_SECRET` on the web deployment only.
   Never reuse another secret, print it, paste it into chat or commit it. Losing it makes every kept conversation unreadable; rotating it is not
   supported by this build (key version 1 only) and would need a reviewed re-seal procedure. Without the key, people can still turn history off
   and delete everything kept (Privacy & memory shows the count and Delete all), but cannot read or download it.
6. **Verification (read-only).**

   ```sql
   SELECT version, name, sha256 FROM schema_migrations WHERE version >= 41 ORDER BY version;
   SELECT conrelid::regclass, conname FROM pg_constraint WHERE conrelid::regclass::text LIKE 'flofi_account_conversation%' ORDER BY 1, 2;
   SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants WHERE table_name LIKE 'flofi_account_conversation%' ORDER BY 1, 2, 3;
   SELECT (SELECT count(*) FROM flofi_account_conversation_settings), (SELECT count(*) FROM flofi_account_conversations),
          (SELECT count(*) FROM flofi_account_conversation_messages);
   ```

## Deletion, retention and backups

- **Retention.** Kept until the person deletes it or deletes the account. There is no automatic expiry, and turning history off deletes nothing.
- **Deleting** one conversation, or all of them, removes their rows (messages cascade) at once; it never touches saved plans, execution records,
  evidence or operations in progress, which are not conversation rows. The person's choice is kept so the switch stays as they left it.
- **Account deletion** removes the choice, every conversation and every message (foreign-key cascade). The duplicate-account retirement check
  treats a kept conversation as data (`CONVERSATIONS`), so retiring an account never silently discards one.
- **Access / download.** The person downloads, from Privacy & memory, one JSON file with their choice record and everything kept of each
  conversation (title and whether renamed, pin time, its times — created, last activity, last change — message count and state version, every
  message with its time and writer reference, the plan, the Canvas and the open question), fetched in pages bounded in bytes and in work (at most
  one batch of 50 conversations per page). It needs the key; deleting does not.
- **Owner and counsel (open).** The legal basis for this processing (consent, given the explicit opt-in, is the natural candidate), the privacy
  notice's version date and any announcement of the change, and an operator procedure for an access or erasure request from someone who can no
  longer sign in (this build forbids deleting conversations on people's behalf; account deletion removes them). None is decided here.
- **Backups (limitation).** A deletion takes effect in the live database only. Copies remain, sealed, in Neon point-in-time recovery history, in
  Neon's automatic snapshots, in any restore point taken for a release and in any branch created from production, until that window passes or the
  copy is deleted. Configuration read on 2026-12-06 (read-only, Neon project `Flofi`, branch `production`): point-in-time history 604,800 s (7
  days); automatic snapshots daily at 06:00, each kept 2,592,000 s (30 days). Restore-point and rehearsal branches of production persist until
  someone deletes them; several existed that day. The owner decides a deletion rule for those branches and confirms the windows before the
  disclosure is final (this build changes none of them). Anyone holding both a backup and
  `FLOFI_CONVERSATION_SECRET` could open those copies, so the secret is held to the same standard as the database credentials.
- **No other use.** Keeping a conversation does not enable personalization, training, profiling or learning. Copilot learning stays governed
  only by its own setting (`docs/security/LEARNING-PRIVACY.md`); nothing reads conversation tables for it. The store logs no title, message or
  plan; errors carry closed codes only.

## Rollback

- **Before Release B:** any earlier build that serves schema 41.
- **After activation, application rollback:** only to a build carrying this certificate. A build whose certificate stops at 0041 refuses
  schema 42 and must not be deployed. **Never revert the certificate after activation** (`main` auto-deploys the API, the worker and Vercel):
  a revert keeps the 0042 certificate entry, the frozen SQL and their pins, and the account deletion path, and reverts feature code only.
  Removing `FLOFI_CONVERSATION_SECRET` is the quick way to stop all reading and writing of content everywhere without deleting anything
  (people can still turn history off and delete what is kept); on Vercel an environment change reaches only new deployments, so it takes
  effect after the Production deployment is redeployed or promoted.
- **Emergency reversal (owner decision, last resort):** valid only while 0042 is the newest migration and no setting, conversation or message
  exists (`NOT_CERTIFIED_0042_HEAD`, `CONVERSATION_HISTORY_PRESENT`); it never deletes one. Run
  `psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f docs/deploy/RELEASE-CONVERSATION-HISTORY-0042.reversal.sql`, then re-apply the
  schema-41 least-privilege policy of the previous release (`git show 8c8f5c4a:docs/deploy/database-privileges/policy.sql`, ledger
  `8e23f265…`). Asserted on disposable PostgreSQL by `certificate-0042.pg.test.ts`, which runs this exact file.
- Never edit the ledger by hand, delete conversations on people's behalf, or run other ad hoc DDL.

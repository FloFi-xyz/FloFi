-- SPDX-License-Identifier: AGPL-3.0-only
-- BUILD-FLOFI-CONVERSATION-HISTORY-001 0042: a FloFi account's conversation history, kept only when the person turns it on. Additive: three new
-- tables with the indexes of their own keys. No existing relation, function, trigger, CHECK or index changes, and no existing row is read.
--
-- Opt-in: `flofi_account_conversation_settings` records the person's own choice (and the version of the disclosure they accepted). The runtime
-- writes a conversation only while that choice is on; turning it off stops new writes and deletes nothing.
--
-- Content is sealed by the application (AES-256-GCM under a key derived from a dedicated server secret, bound to tenant, table, row and
-- column): the title, each message and the conversation's restorable state (the plan and an open authoring question). There is no plaintext
-- copy and no plaintext index of any of them; title search decrypts the person's own titles in the server's memory. What stays readable is
-- what the rows need to be ordered and kept apart: identifiers, times, counts and whether a title was written by the person or pinned.
--
-- Nothing here is financial authority: no column holds a key, a phrase, a credential, a signature, a signing payload, an authorization, a quote
-- or an execution record, and no flow reads these tables to simulate, review, sign or execute.
--
-- Scoped per account and removed with it (ON DELETE CASCADE): deleting a FloFi account deletes its conversations. Saved plans, execution
-- records and their evidence are other tables and are never touched by deleting a conversation.
--
-- Rolling deployments: the foreign keys briefly take a SHARE ROW EXCLUSIVE lock on `flofi_accounts` (the new tables are empty, so nothing is
-- scanned). If that lock cannot be taken within 5 s, the migration fails and rolls back entirely instead of queueing sign-ins behind it.
SET LOCAL lock_timeout = '5s';

CREATE TABLE flofi_account_conversation_settings (
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  -- The person's choice. Absent row: never chosen, which is off.
  history_enabled boolean NOT NULL,
  -- The conversation-history disclosure the person saw when they last changed the choice.
  notice_version smallint NOT NULL CHECK (notice_version BETWEEN 1 AND 1000),
  changed_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES flofi_accounts (tenant_id, account_id) ON DELETE CASCADE
);

CREATE TABLE flofi_account_conversations (
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  -- Minted by the person's browser when the conversation begins (128 random bits): stable, and unrelated to any workflow identity.
  conversation_id text NOT NULL CHECK (conversation_id ~ '^cnv_[a-z2-7]{26}$'),
  -- The sealing key generation of every sealed value of this conversation and its messages (one generation today).
  key_version smallint NOT NULL CHECK (key_version = 1),
  -- AES-256-GCM: 12-byte IV, 16-byte tag, ciphertext. A title is at most 80 characters (≤ 320 UTF-8 bytes).
  title_sealed bytea NOT NULL CHECK (octet_length(title_sealed) BETWEEN 29 AND 348),
  -- Whether the person wrote the title (rename); otherwise it is their first message, shortened.
  title_custom boolean NOT NULL,
  pinned_at timestamptz,
  -- The restorable state: the plan as the person last left it (a validated workflow, at most 256 KiB) with its name, whether the Canvas was
  -- open, and at most one open authoring question. At most 512 KiB of plaintext.
  state_sealed bytea CHECK (state_sealed IS NULL OR octet_length(state_sealed) BETWEEN 29 AND 524316),
  -- Incremented by every state write (concurrency: a stale writer is refused).
  state_version bigint NOT NULL CHECK (state_version >= 0),
  message_count integer NOT NULL CHECK (message_count >= 0),
  created_at timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, account_id, conversation_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES flofi_accounts (tenant_id, account_id) ON DELETE CASCADE
);
-- Recentes: this account's conversations by latest activity.
CREATE INDEX flofi_account_conversations_recent ON flofi_account_conversations (tenant_id, account_id, last_activity_at DESC, conversation_id);

CREATE TABLE flofi_account_conversation_messages (
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  conversation_id text NOT NULL,
  -- The message's place in the conversation, assigned by the server in arrival order (several devices interleave; none is lost).
  seq integer NOT NULL CHECK (seq >= 1),
  -- The writer's idempotency reference (its random page nonce and its own message number): a retried append never adds a second copy.
  client_ref text NOT NULL CHECK (client_ref ~ '^[a-z2-7]{26}:[0-9]{1,9}$'),
  key_version smallint NOT NULL CHECK (key_version = 1),
  -- One message as the chat showed it, sealed: at most 64 KiB in all.
  content_sealed bytea NOT NULL CHECK (octet_length(content_sealed) BETWEEN 29 AND 65536),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, account_id, conversation_id, seq),
  CONSTRAINT flofi_account_conversation_messages_client_ref UNIQUE (tenant_id, account_id, conversation_id, client_ref),
  FOREIGN KEY (tenant_id, account_id, conversation_id) REFERENCES flofi_account_conversations (tenant_id, account_id, conversation_id) ON DELETE CASCADE
);

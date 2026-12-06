-- SPDX-License-Identifier: AGPL-3.0-only
-- Emergency reversal of 0042_conversation_history (owner decision only; see RELEASE-CONVERSATION-HISTORY-0042.md). One transaction, run from the
-- reviewed checkout with the direct migration connection. It refuses unless 0042 (exact identity) is the database's newest migration and no
-- account has a conversation-history choice, a conversation or a message (it never deletes one). It drops only the three tables 0042 created,
-- with their constraints and indexes, and removes only the 0042 ledger row; no other row, table, index, function, trigger or privilege is
-- touched. Afterwards re-apply the schema-41 least-privilege policy of the previous release.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- The migration runner's own advisory lock: no concurrent runner can add a migration between the check below and the ledger change.
SELECT pg_advisory_xact_lock(7340032001);
DO $$ BEGIN
  IF (SELECT max(version) FROM schema_migrations) <> 42 OR NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 42 AND name = 'conversation_history'
    AND sha256 = '9cfe708908ac11c085f85e115430da01a15ab9cceea987da9f612eccff3f6fa1') THEN RAISE EXCEPTION 'NOT_CERTIFIED_0042_HEAD'; END IF;
END $$;
-- Nothing can be written between the check below and the drop.
LOCK TABLE flofi_account_conversation_settings, flofi_account_conversations, flofi_account_conversation_messages IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM flofi_account_conversation_settings) OR EXISTS (SELECT 1 FROM flofi_account_conversations)
    OR EXISTS (SELECT 1 FROM flofi_account_conversation_messages) THEN RAISE EXCEPTION 'CONVERSATION_HISTORY_PRESENT'; END IF;
END $$;
DROP TABLE flofi_account_conversation_messages;
DROP TABLE flofi_account_conversations;
DROP TABLE flofi_account_conversation_settings;
DELETE FROM schema_migrations WHERE version = 42 AND name = 'conversation_history'
  AND sha256 = '9cfe708908ac11c085f85e115430da01a15ab9cceea987da9f612eccff3f6fa1';
COMMIT;

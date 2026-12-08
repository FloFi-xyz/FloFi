-- SPDX-License-Identifier: AGPL-3.0-only
-- Emergency reversal of 0043_transfer_messages (owner decision only; see RELEASE-TRANSFER-MESSAGES-0043.md). One transaction, run from the
-- reviewed checkout with the direct migration connection. It refuses unless 0043 (exact identity) is the database's newest migration and no
-- transfer message exists, confirmed or not (it never deletes one). It drops only the table 0043 created, with its constraints and indexes, and
-- removes only the 0043 ledger row; no other row, table, index, function, trigger or privilege is touched. Afterwards re-apply the schema-42
-- least-privilege policy of the previous release.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- The migration runner's own advisory lock: no concurrent runner can add a migration between the check below and the ledger change.
SELECT pg_advisory_xact_lock(7340032001);
DO $$ BEGIN
  IF (SELECT max(version) FROM schema_migrations) <> 43 OR NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 43 AND name = 'transfer_messages'
    AND sha256 = 'f0071c6af8a4ca8c9e3bd77789b5c6d382a3aaa5d5d811544136691bb3e9483f') THEN RAISE EXCEPTION 'NOT_CERTIFIED_0043_HEAD'; END IF;
END $$;
-- Nothing can be written between the check below and the drop.
LOCK TABLE flofi_transfer_messages IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM flofi_transfer_messages) THEN RAISE EXCEPTION 'TRANSFER_MESSAGES_PRESENT'; END IF;
END $$;
DROP TABLE flofi_transfer_messages;
DELETE FROM schema_migrations WHERE version = 43 AND name = 'transfer_messages'
  AND sha256 = 'f0071c6af8a4ca8c9e3bd77789b5c6d382a3aaa5d5d811544136691bb3e9483f';
COMMIT;

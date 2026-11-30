-- SPDX-License-Identifier: AGPL-3.0-only
-- Emergency reversal of 0040_bitcoin_recipients (owner decision only; see RELEASE-BITCOIN-RECIPIENTS-0040.md). One transaction, run from the
-- reviewed checkout with the direct migration connection. It refuses unless 0040 (exact identity) is the database's newest migration and no
-- saved recipient has the ecosystem BITCOIN (it never deletes one: re-narrowing the checks would otherwise fail on those rows). It restores
-- 0028's two CHECK constraints on flofi_account_recipients byte for byte and removes only the 0040 ledger row; no other row, table, index,
-- function, trigger or privilege is touched. Afterwards re-apply the schema-39 least-privilege policy of the previous release.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- The migration runner's own advisory lock: no concurrent runner can add a migration between the check below and the ledger change.
SELECT pg_advisory_xact_lock(7340032001);
DO $$ BEGIN
  IF (SELECT max(version) FROM schema_migrations) <> 40 OR NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 40 AND name = 'bitcoin_recipients'
    AND sha256 = 'eb8d1d7c5c29dc92b89a2bdc644f624c00eb9df55389d4181aaef7f66cddc682') THEN RAISE EXCEPTION 'NOT_CERTIFIED_0040_HEAD'; END IF;
END $$;
-- No Bitcoin recipient can be saved between the check below and the constraint change.
LOCK TABLE flofi_account_recipients IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM flofi_account_recipients WHERE ecosystem = 'BITCOIN') THEN RAISE EXCEPTION 'BITCOIN_RECIPIENTS_PRESENT'; END IF;
END $$;
ALTER TABLE flofi_account_recipients
  DROP CONSTRAINT flofi_account_recipients_ecosystem_check,
  ADD CONSTRAINT flofi_account_recipients_ecosystem_check CHECK (ecosystem IN ('EVM', 'SOLANA')),
  DROP CONSTRAINT flofi_account_recipients_check,
  ADD CONSTRAINT flofi_account_recipients_check CHECK ((ecosystem = 'EVM' AND address ~ '^0x[0-9a-f]{40}$' AND address <> '0x0000000000000000000000000000000000000000')
    OR (ecosystem = 'SOLANA' AND address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' AND address <> '11111111111111111111111111111111'));
DELETE FROM schema_migrations WHERE version = 40 AND name = 'bitcoin_recipients'
  AND sha256 = 'eb8d1d7c5c29dc92b89a2bdc644f624c00eb9df55389d4181aaef7f66cddc682';
COMMIT;

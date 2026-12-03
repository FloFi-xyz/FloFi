-- SPDX-License-Identifier: AGPL-3.0-only
-- Emergency reversal of 0041_bitcoin_wallet_links (owner decision only; see RELEASE-BITCOIN-WALLET-LINKS-0041.md). One transaction, run from the
-- reviewed checkout with the direct migration connection. It refuses unless 0041 (exact identity) is the database's newest migration and no
-- account holds a Bitcoin wallet link (it never deletes one). It drops only the table 0041 created, with its constraints and indexes, and removes
-- only the 0041 ledger row; no other row, table, index, function, trigger or privilege is touched. Afterwards re-apply the schema-40
-- least-privilege policy of the previous release.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- The migration runner's own advisory lock: no concurrent runner can add a migration between the check below and the ledger change.
SELECT pg_advisory_xact_lock(7340032001);
DO $$ BEGIN
  IF (SELECT max(version) FROM schema_migrations) <> 41 OR NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 41 AND name = 'bitcoin_wallet_links'
    AND sha256 = '135b284c540fd73a8b6ca4b810ed271350d43d98a58375494797b5fd43616dea') THEN RAISE EXCEPTION 'NOT_CERTIFIED_0041_HEAD'; END IF;
END $$;
-- No wallet can be linked between the check below and the drop.
LOCK TABLE flofi_bitcoin_wallet_links IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM flofi_bitcoin_wallet_links) THEN RAISE EXCEPTION 'BITCOIN_WALLET_LINKS_PRESENT'; END IF;
END $$;
DROP TABLE flofi_bitcoin_wallet_links;
DELETE FROM schema_migrations WHERE version = 41 AND name = 'bitcoin_wallet_links'
  AND sha256 = '135b284c540fd73a8b6ca4b810ed271350d43d98a58375494797b5fd43616dea';
COMMIT;

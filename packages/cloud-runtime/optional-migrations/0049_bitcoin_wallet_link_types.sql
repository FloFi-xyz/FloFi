-- SPDX-License-Identifier: AGPL-3.0-only
-- BUILD-BITCOIN-WALLET-005: 0041's durable links for the two other address types an owner signs from, Nested SegWit (3...) and Taproot (bc1p...).
-- One CHECK is widened: every address 0041 accepted stays valid. No table, column, key, row or privilege changes.
SET LOCAL lock_timeout = '5s';

ALTER TABLE flofi_bitcoin_wallet_links DROP CONSTRAINT flofi_bitcoin_wallet_links_address_check;
ALTER TABLE flofi_bitcoin_wallet_links ADD CONSTRAINT flofi_bitcoin_wallet_links_address_check
  CHECK (address ~ '^(bc1q[02-9ac-hj-np-z]{38}|bc1p[02-9ac-hj-np-z]{58}|3[1-9A-HJ-NP-Za-km-z]{25,34})$');

-- SPDX-License-Identifier: AGPL-3.0-only
-- BUILD-PRIVACY-008 (P03/P07) 0045: a FloFi account's Cloak operation journal, kept for its history across devices and for exclusive claims that
-- stop the same reviewed operation from running twice on two devices. Additive: one new table with the index of its own key. No existing relation,
-- function, trigger, CHECK or index changes, and no existing row is read.
--
-- End-to-end sealed: the browser derives the record names (HMAC) and the content key (AES-256-GCM) from the person's own wallet signature, which
-- never reaches FloFi. The server stores opaque names and ciphertext; it cannot read an amount, asset, counterparty, signature, note or state, and it
-- holds no key, phrase, credential, signing payload, authorization or spending secret. What stays readable is what rows need to be kept apart and
-- bounded: the account, an opaque name, the ciphertext size and two times.
--
-- Scoped per account and removed with it (ON DELETE CASCADE). The person deletes their records from FloFi; nothing else reads them.
--
-- Rolling deployments: the foreign key briefly takes a SHARE ROW EXCLUSIVE lock on `flofi_accounts` (the new table is empty, so nothing is
-- scanned). If that lock cannot be taken within 5 s, the migration fails and rolls back entirely instead of queueing sign-ins behind it.
SET LOCAL lock_timeout = '5s';

CREATE TABLE flofi_account_privacy_records (
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  -- `<namespace>:<kind>:<name>`, each name an unpadded base64url HMAC-SHA-256 minted by the browser. Kinds: an operation record, an exclusive
  -- claim on a reviewed digest, or a reserved input.
  record_key text NOT NULL CHECK (record_key ~ '^[A-Za-z0-9_-]{43}:(op|claim|input):[A-Za-z0-9_-]{43}$'),
  -- Base64 of a 12-byte IV followed by AES-256-GCM ciphertext and tag, sealed by the browser.
  sealed text NOT NULL CHECK (sealed ~ '^[A-Za-z0-9+/]+={0,2}$' AND length(sealed) BETWEEN 40 AND 8192),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, account_id, record_key),
  FOREIGN KEY (tenant_id, account_id) REFERENCES flofi_accounts (tenant_id, account_id) ON DELETE CASCADE
);

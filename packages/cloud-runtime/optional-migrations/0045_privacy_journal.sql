-- SPDX-License-Identifier: AGPL-3.0-only
-- BUILD-PRIVACY-008 (P03/P04/P07) 0045: a FloFi account's Cloak operation journal, kept for its history across devices and for exclusive claims
-- that stop the same reviewed operation from running twice on two devices; and its private schedules, whose due occurrences ask the owner to
-- authorize a fresh operation (approve-later: nothing here can execute). Additive: three new tables with the indexes of their own keys. No existing
-- relation, function, trigger, CHECK or index changes, and no existing row is read.
--
-- End-to-end sealed: the browser derives the record names (HMAC) and the content key (AES-256-GCM) from the person's own wallet signature, which
-- never reaches FloFi. The server stores opaque names and ciphertext; it cannot read an amount, asset, counterparty, signature, note or state, and it
-- holds no key, phrase, credential, signing payload, authorization or spending secret. What stays readable is what rows need to be kept apart and
-- bounded: the account, an opaque name, the ciphertext size and two times.
--
-- A private schedule keeps only its cadence readable (frequency, local time, zone, state, next due time): the operation it prepares (asset, amount,
-- recipients) is sealed by the browser like a journal record. The worker reads the cadence to raise a due occurrence and a notification that names
-- no amount or counterparty; the owner's browser unseals the operation, prepares it afresh and asks for a new Review and wallet signature.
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

CREATE TABLE flofi_account_private_schedules (
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  schedule_id text NOT NULL CHECK (schedule_id ~ '^pvs_[a-z2-7]{26}$'),
  frequency text NOT NULL CHECK (frequency IN ('DAILY', 'WEEKLY', 'MONTHLY')),
  -- ISO weekday for WEEKLY; day of the month (1–28, every month has it) for MONTHLY.
  weekday smallint CHECK (weekday BETWEEN 1 AND 7),
  monthday smallint CHECK (monthday BETWEEN 1 AND 28),
  local_time text NOT NULL CHECK (local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone text NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  state text NOT NULL CHECK (state IN ('ACTIVE', 'PAUSED', 'CANCELLED', 'EXPIRED')),
  -- Base64 of a 12-byte IV followed by AES-256-GCM ciphertext and tag, sealed by the browser: the operation this schedule prepares.
  sealed text NOT NULL CHECK (sealed ~ '^[A-Za-z0-9+/]+={0,2}$' AND length(sealed) BETWEEN 40 AND 8192),
  next_due_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT flofi_account_private_schedules_weekday CHECK ((frequency = 'WEEKLY') = (weekday IS NOT NULL)),
  CONSTRAINT flofi_account_private_schedules_monthday CHECK ((frequency = 'MONTHLY') = (monthday IS NOT NULL)),
  CONSTRAINT flofi_account_private_schedules_due CHECK (state <> 'ACTIVE' OR next_due_at IS NOT NULL),
  PRIMARY KEY (tenant_id, account_id, schedule_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES flofi_accounts (tenant_id, account_id) ON DELETE CASCADE
);
CREATE INDEX flofi_account_private_schedules_due ON flofi_account_private_schedules (tenant_id, next_due_at) WHERE state = 'ACTIVE';

CREATE TABLE flofi_account_private_occurrences (
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  schedule_id text NOT NULL,
  -- One occurrence per schedule and due time: the worker may run twice, the owner is asked once.
  due_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('PENDING', 'AUTHORIZED', 'DISMISSED', 'EXPIRED')),
  expires_at timestamptz NOT NULL,
  notified_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT flofi_account_private_occurrences_window CHECK (expires_at > due_at),
  PRIMARY KEY (tenant_id, account_id, schedule_id, due_at),
  FOREIGN KEY (tenant_id, account_id, schedule_id) REFERENCES flofi_account_private_schedules (tenant_id, account_id, schedule_id) ON DELETE CASCADE
);
CREATE INDEX flofi_account_private_occurrences_open ON flofi_account_private_occurrences (tenant_id, expires_at) WHERE state = 'PENDING';

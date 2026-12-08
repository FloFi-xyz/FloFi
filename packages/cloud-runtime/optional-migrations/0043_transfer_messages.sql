-- SPDX-License-Identifier: AGPL-3.0-only
-- V2-UX-TRANSFERS-002 0043: a private message a sender attaches to one of their own FloFi transfers, read in FloFi only by that sender and, once
-- the transfer is confirmed, by its recipient. Additive: one new table with the indexes of its own keys. No existing relation, function, trigger,
-- CHECK or index changes, and no existing row is read.
--
-- Never on chain: the message is not part of the workflow, the transaction, its calldata or a Solana memo; it exists only here, sealed by the
-- application (AES-256-GCM under a key derived from a dedicated server secret, bound to tenant, table, row and column). There is no plaintext copy
-- and no plaintext index of it. What stays readable is what the rows need to be found and kept apart: the run, both wallets, the network, the
-- confirmed transaction and times.
--
-- Who reads a message is decided by verified wallet ownership, never by an account id: the sender's wallet, and the recipient's wallet once
-- `transaction_id` is set. `transaction_id` is written once, from the sender's own execution record when it shows the transfer reconciled; until
-- then only the sender reads the message. The recipient need not have a FloFi account when the message is written.
--
-- Nothing here is financial authority: no column holds a key, a phrase, a credential, a signature, a signing payload, an authorization, a quote
-- or an execution record, and no flow reads this table to simulate, review, sign or execute.
SET LOCAL lock_timeout = '5s';

CREATE TABLE flofi_transfer_messages (
  tenant_id text NOT NULL,
  -- The sender's FloFi execution record of the transfer: one message per transfer run.
  run_id text NOT NULL CHECK (run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  sender_namespace text NOT NULL CHECK (sender_namespace IN ('eip155', 'solana')),
  sender_address text NOT NULL,
  recipient_namespace text NOT NULL CHECK (recipient_namespace IN ('eip155', 'solana')),
  recipient_address text NOT NULL,
  -- The transfer's network (CAIP-2).
  chain text NOT NULL CHECK (chain ~ '^(eip155:[1-9][0-9]{0,11}|solana:[1-9A-HJ-NP-Za-km-z]{32})$'),
  -- The sealing key generation (one generation today).
  key_version smallint NOT NULL CHECK (key_version = 1),
  -- AES-256-GCM: 12-byte IV, 16-byte tag, ciphertext. A message is at most 280 characters (≤ 1120 UTF-8 bytes).
  content_sealed bytea NOT NULL CHECK (octet_length(content_sealed) BETWEEN 29 AND 1148),
  -- The confirmed transaction (an EVM hash in lower case, or a Solana signature), from the sender's execution record; null until then.
  transaction_id text CHECK (transaction_id IS NULL OR transaction_id ~ '^0x[0-9a-f]{64}$' OR transaction_id ~ '^[1-9A-HJ-NP-Za-km-z]{64,88}$'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  CONSTRAINT flofi_transfer_messages_sender_shape CHECK ((sender_namespace = 'eip155' AND sender_address ~ '^0x[0-9a-f]{40}$')
    OR (sender_namespace = 'solana' AND sender_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$')),
  CONSTRAINT flofi_transfer_messages_recipient_shape CHECK ((recipient_namespace = 'eip155' AND recipient_address ~ '^0x[0-9a-f]{40}$')
    OR (recipient_namespace = 'solana' AND recipient_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$')),
  CONSTRAINT flofi_transfer_messages_confirmation CHECK ((transaction_id IS NULL) = (confirmed_at IS NULL)),
  PRIMARY KEY (tenant_id, run_id)
);
-- A recipient's confirmed messages by transaction, and a sender's.
CREATE INDEX flofi_transfer_messages_recipient ON flofi_transfer_messages (tenant_id, recipient_namespace, recipient_address, transaction_id)
  WHERE transaction_id IS NOT NULL;
CREATE INDEX flofi_transfer_messages_sender ON flofi_transfer_messages (tenant_id, sender_namespace, sender_address, transaction_id);

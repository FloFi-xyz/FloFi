-- SPDX-License-Identifier: AGPL-3.0-only
-- BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06) 0044: automation notifications linked once per FloFi account. Additive: two new tables with the
-- indexes of their own keys. No existing relation, column, function, trigger, CHECK or index changes.
--
-- A FloFi account links ONE chat per channel (Telegram) for automation notifications. The chat then receives the notifications of every wallet
-- the account verifiably holds, decided at delivery time from `flofi_account_wallets` (each address belongs to at most one account per tenant):
-- a wallet removed from the account stops notifying through it at once. A link grants notification only, never authority: nothing here is read
-- to simulate, review, sign or execute. Wallet-level links (0010) stay for a wallet that belongs to no account and are never guessed onto one.
--
-- Existing wallet-level links move to the account only where ownership is established unambiguously: the linked wallet is one of that
-- account's verified wallets and it is that account's only wallet-level link on the channel. Every other link stays exactly as it is.
-- No automation, occurrence, schedule, condition or notification record is read or changed.
SET LOCAL lock_timeout = '5s';

-- One-time account link codes (keyed digest only, short-lived, consumed once), as automation_link_codes is for a wallet.
CREATE TABLE automation_account_link_codes (
  tenant_id text NOT NULL,
  code_digest bytea NOT NULL CHECK (octet_length(code_digest) = 32),
  account_id text NOT NULL CHECK (account_id ~ '^acct_[0-9a-f]{32}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, code_digest),
  FOREIGN KEY (tenant_id, account_id) REFERENCES flofi_accounts (tenant_id, account_id) ON DELETE CASCADE,
  CHECK (expires_at > created_at)
);
CREATE INDEX automation_account_link_codes_account ON automation_account_link_codes (tenant_id, account_id, created_at DESC);

-- An account's linked chat per channel; a chat is linked to at most one account.
CREATE TABLE automation_account_notification_targets (
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  channel text NOT NULL CHECK (channel ~ '^[A-Z][A-Z0-9_]{1,31}$'),
  conversation_id text NOT NULL,
  linked_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, account_id, channel),
  UNIQUE (tenant_id, conversation_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES flofi_accounts (tenant_id, account_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES channel_conversations (tenant_id, conversation_id) ON DELETE CASCADE,
  CHECK (expires_at > linked_at)
);

-- Unambiguous wallet-level links become the account's link (the same chat, link time and expiry); the moved wallet rows are removed so one
-- chat is never notified twice. Ambiguous or account-less links are left untouched.
WITH candidates AS (
  SELECT t.tenant_id, w.account_id, t.channel, t.conversation_id, t.linked_at, t.expires_at,
    count(*) OVER (PARTITION BY t.tenant_id, w.account_id, t.channel) AS per_account
  FROM automation_notification_targets t
  JOIN flofi_account_wallets w ON w.tenant_id = t.tenant_id AND w.address = t.owner_account
    AND w.ecosystem = CASE t.owner_namespace WHEN 'eip155' THEN 'EVM' WHEN 'solana' THEN 'SOLANA' END
), moved AS (
  INSERT INTO automation_account_notification_targets (tenant_id, account_id, channel, conversation_id, linked_at, expires_at)
  SELECT tenant_id, account_id, channel, conversation_id, linked_at, expires_at FROM candidates WHERE per_account = 1
  RETURNING tenant_id, conversation_id
)
DELETE FROM automation_notification_targets t USING moved m WHERE t.tenant_id = m.tenant_id AND t.conversation_id = m.conversation_id;

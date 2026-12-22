-- SPDX-License-Identifier: AGPL-3.0-only
-- An explicit read grant belongs to one account link. Removing or replacing
-- that link (including STOP and account deletion) erases the grant too.
SET LOCAL lock_timeout = '5s';
CREATE TABLE telegram_portfolio_grants (
  tenant_id text NOT NULL,
  conversation_id text NOT NULL,
  grant_id uuid NOT NULL,
  granted_at timestamptz,
  PRIMARY KEY (tenant_id, conversation_id),
  FOREIGN KEY (tenant_id, conversation_id)
    REFERENCES automation_account_notification_targets (tenant_id, conversation_id) ON DELETE CASCADE
);

-- SPDX-License-Identifier: AGPL-3.0-only
-- Preserve every historical template and row. Only the worker can bind a request to an outbox row.
SET LOCAL lock_timeout = '5s';
ALTER TABLE flight_emails DROP CONSTRAINT flight_emails_template_check;
ALTER TABLE flight_emails ADD CONSTRAINT flight_emails_template_check CHECK (template IN
  ('EARLY_LIST', 'LIST_CONFIRMATION', 'EVE', 'GROUP_BOARDING', 'ACCESS_REQUESTED', 'CARD_FOUNDING', 'CARD_PASSENGER', 'NEXT_FLIGHT', 'CREATOR_INVITE')
  OR (template = 'FOLLOW_UP' AND category = 'CAMPAIGN' AND entry_id IS NOT NULL AND template_version = 1));

CREATE TABLE flight_followups (
  tenant_id text NOT NULL,
  entry_id text NOT NULL,
  batch_key text NOT NULL CHECK (batch_key ~ '^follow-[a-f0-9]{32}$'),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 160 AND subject !~ '[[:cntrl:]]'),
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  email_id text,
  PRIMARY KEY (tenant_id, batch_key, entry_id),
  UNIQUE (tenant_id, email_id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES flight_list_entries (tenant_id, entry_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, email_id) REFERENCES flight_emails (tenant_id, email_id) ON DELETE CASCADE
);
CREATE INDEX flight_followups_recent ON flight_followups (tenant_id, created_at DESC);

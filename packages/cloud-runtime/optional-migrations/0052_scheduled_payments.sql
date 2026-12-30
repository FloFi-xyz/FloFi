-- SPDX-License-Identifier: AGPL-3.0-only
-- BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): scheduled Solana payments that the owner's wallet signed in advance. Two new tables; nothing that exists changes.
-- `signed` is the signed payment, sealed by the application (AES-256-GCM). It exists only while the payment can still be made: the CHECKs hold that, whatever the code does. The owner's signature is part of it, so
-- `signature` is written only when the payment is sent and public.
-- `account_id`: the FloFi account the plan was made in, if any, so that deleting the account stops it. Not a reference: the plan outlives the account, because it is what finds the owner's deposits.
-- `seen_slot`: the last slot in which its deposits were seen on the network. Only a later one can say that they are gone.
SET LOCAL lock_timeout = '5s';

CREATE TABLE scheduled_payment_plans (
  tenant_id      text        NOT NULL REFERENCES tenants(tenant_id),
  plan_id        text        NOT NULL CHECK (plan_id ~ '^sp_[a-z2-7]{16}$'),
  owner_account  text        NOT NULL CHECK (owner_account ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  recipient      text        NOT NULL CHECK (recipient ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' AND recipient <> owner_account),
  mint           text        CHECK (mint ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  decimals       smallint    NOT NULL CHECK (decimals BETWEEN 0 AND 18),
  amount         numeric(20) NOT NULL CHECK (amount > 0),
  dates          jsonb       NOT NULL,
  state          text        NOT NULL CHECK (state IN ('DRAFT', 'SIGNING', 'ACTIVE', 'PAUSED', 'CANCELLING', 'CANCELLED', 'FINISHED', 'CLOSED')),
  version        integer     NOT NULL DEFAULT 1 CHECK (version > 0),
  seal           text        CHECK (seal ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  request        jsonb,
  account_id     text,
  seen_slot      bigint      CHECK (seen_slot > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, plan_id),
  CHECK (state NOT IN ('ACTIVE', 'PAUSED') OR seal IS NOT NULL)
);
CREATE INDEX scheduled_payment_plans_owner ON scheduled_payment_plans (tenant_id, owner_account, created_at DESC);
CREATE INDEX scheduled_payment_plans_ended ON scheduled_payment_plans (tenant_id, updated_at) WHERE state IN ('CANCELLED', 'CLOSED');

CREATE TABLE scheduled_payments (
  tenant_id      text        NOT NULL,
  plan_id        text        NOT NULL,
  position       smallint    NOT NULL CHECK (position BETWEEN 0 AND 11),
  not_before     timestamptz NOT NULL,
  not_after      timestamptz NOT NULL,
  nonce_account  text        NOT NULL,
  nonce_value    text,
  signature      text,
  signed         text,
  state          text        NOT NULL DEFAULT 'UNSIGNED' CHECK (state IN ('UNSIGNED', 'WAITING', 'SENT', 'PAID', 'FAILED', 'MISSED', 'REVOKED', 'UNCERTAIN')),
  code           text        CHECK (code ~ '^[A-Z][A-Z0-9_]{2,80}$'),
  next_at        timestamptz,
  lease_until    timestamptz,
  sent_at        timestamptz,
  over_at        timestamptz,
  PRIMARY KEY (tenant_id, plan_id, position),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES scheduled_payment_plans (tenant_id, plan_id) ON DELETE CASCADE,
  CHECK (not_after > not_before),
  CHECK (state <> 'WAITING' OR (signed IS NOT NULL AND nonce_value IS NOT NULL AND signature IS NULL)),
  CHECK (signed IS NULL OR state IN ('WAITING', 'SENT')),
  CHECK (state NOT IN ('SENT', 'PAID', 'UNCERTAIN') OR (nonce_value IS NOT NULL AND signature IS NOT NULL)),
  CHECK ((state IN ('PAID', 'FAILED', 'MISSED', 'REVOKED', 'UNCERTAIN')) = (over_at IS NOT NULL))
);
-- One payment, one signature, one nonce account: the same signed payment cannot be stored twice.
CREATE UNIQUE INDEX scheduled_payments_signature ON scheduled_payments (signature) WHERE signature IS NOT NULL;
CREATE UNIQUE INDEX scheduled_payments_nonce_account ON scheduled_payments (nonce_account);
CREATE INDEX scheduled_payments_due ON scheduled_payments (tenant_id, next_at) WHERE state IN ('WAITING', 'SENT');

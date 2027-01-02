-- SPDX-License-Identifier: AGPL-3.0-only
-- BUILD-FLOFI-UNIVERSAL-ONRAMP-001: purchases of crypto with fiat money made with a provider, and later sales. One new table; nothing that exists changes.
-- FloFi holds none of the fiat money. No document, payer, card, PIX key or PIX code is here, nor any token of the provider: only what was asked for, the provider's reference, and the transfer read on chain.
-- `request_key`: minted by the page for one press, so a repeated request finds the same operation.
-- `state`: what the provider says moves it forward. DELIVERED is written only with the transfer that FloFi read on the network, and one transfer is the delivery of one operation (the unique index).
-- `from_position`: the block the operation was written down at, on a network whose logs are read by block. A transfer before it is never its delivery.
SET LOCAL lock_timeout = '5s';

CREATE TABLE ramp_operations (
  tenant_id        text        NOT NULL,
  operation_id     text        NOT NULL CHECK (operation_id ~ '^ramp_[a-z2-7]{26}$'),
  account_id       text        NOT NULL,
  request_key      text        NOT NULL CHECK (request_key ~ '^[A-Za-z0-9-]{16,64}$'),
  direction        text        NOT NULL CHECK (direction IN ('ON', 'OFF')),
  provider         text        NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]{2,39}$'),
  environment      text        NOT NULL CHECK (environment IN ('sandbox', 'production')),
  fiat_currency    text        NOT NULL CHECK (fiat_currency ~ '^[A-Z]{3}$'),
  fiat_minor       bigint      NOT NULL CHECK (fiat_minor > 0),
  payment_method   text        NOT NULL CHECK (payment_method ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  network          text        NOT NULL CHECK (network ~ '^(eip155|solana):[A-Za-z0-9]{1,64}$'),
  asset            text        NOT NULL CHECK (asset ~ '^(0x[0-9a-f]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$'),
  wallet           text        NOT NULL CHECK (wallet ~ '^(0x[0-9a-f]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$'),
  from_position    bigint      CHECK (from_position > 0),
  scanned_position bigint      CHECK (scanned_position >= from_position),
  state            text        NOT NULL DEFAULT 'CREATED' CHECK (state IN ('CREATED', 'AWAITING_PAYMENT', 'PROCESSING', 'PAID', 'DELIVERED', 'EXPIRED', 'CANCELLED', 'FAILED', 'REFUNDED')),
  code             text        CHECK (code ~ '^[A-Z][A-Z0-9_]{2,80}$'),
  provider_ref     text        CHECK (provider_ref ~ '^[A-Za-z0-9._:-]{1,200}$'),
  provider_tx      text        CHECK (provider_tx ~ '^[A-Za-z0-9._:-]{1,200}$'),
  delivered_tx     text        CHECK (delivered_tx ~ '^(0x[0-9a-f]{64}|[1-9A-HJ-NP-Za-km-z]{64,90})$'),
  delivered_index  integer     CHECK (delivered_index >= 0),
  delivered_amount numeric(78) CHECK (delivered_amount > 0),
  paid_at          timestamptz,
  checks           smallint    NOT NULL DEFAULT 0 CHECK (checks >= 0),
  next_check_at    timestamptz,
  lease_until      timestamptz,
  notice_at        timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, operation_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES flofi_accounts (tenant_id, account_id) ON DELETE CASCADE,
  CHECK ((state = 'DELIVERED') = (delivered_tx IS NOT NULL AND delivered_index IS NOT NULL AND delivered_amount IS NOT NULL)),
  CHECK (state = 'DELIVERED' OR (delivered_tx IS NULL AND delivered_index IS NULL AND delivered_amount IS NULL)),
  CHECK (state NOT IN ('PAID', 'DELIVERED') OR paid_at IS NOT NULL),
  CHECK (next_check_at IS NULL OR state = 'PAID'),
  -- A test payment sends nothing to a real network.
  CHECK (environment = 'production' OR state <> 'DELIVERED')
);
CREATE UNIQUE INDEX ramp_operations_request ON ramp_operations (tenant_id, account_id, request_key);
CREATE UNIQUE INDEX ramp_operations_provider_ref ON ramp_operations (tenant_id, provider, environment, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE UNIQUE INDEX ramp_operations_delivery ON ramp_operations (tenant_id, network, delivered_tx, delivered_index) WHERE delivered_tx IS NOT NULL;
CREATE INDEX ramp_operations_account ON ramp_operations (tenant_id, account_id, created_at DESC);
CREATE INDEX ramp_operations_due ON ramp_operations (tenant_id, next_check_at) WHERE next_check_at IS NOT NULL;

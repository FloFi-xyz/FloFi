-- SPDX-License-Identifier: AGPL-3.0-only
-- BUILD-BITCOIN-WALLET-002: verified external Bitcoin Mainnet wallet associations.
SET LOCAL lock_timeout = '5s';

CREATE TABLE flofi_bitcoin_wallet_links (
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  address text NOT NULL CHECK (address ~ '^bc1q[02-9ac-hj-np-z]{38}$'),
  linked_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, account_id),
  UNIQUE (tenant_id, address),
  FOREIGN KEY (tenant_id, account_id) REFERENCES flofi_accounts (tenant_id, account_id) ON DELETE CASCADE
);

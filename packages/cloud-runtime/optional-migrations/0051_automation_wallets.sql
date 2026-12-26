-- SPDX-License-Identifier: AGPL-3.0-only
-- BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): automation wallets. Two CHECKs of 0011 that list the known mechanisms admit one more, and one partial unique
-- index gives an automation wallet a single live grant. Every row 0011 accepted stays valid. No table, column, row, trigger or privilege changes.
SET LOCAL lock_timeout = '5s';

ALTER TABLE credential_grants DROP CONSTRAINT credential_grants_mechanism_check;
ALTER TABLE credential_grants ADD CONSTRAINT credential_grants_mechanism_check
  CHECK (mechanism IN ('EVM_ERC7710_METAMASK_V1_3', 'SOLANA_SPL_DELEGATE_V1', 'EVM_PRIVY_AUTOMATION_WALLET_V1'));
ALTER TABLE delegated_execution_steps DROP CONSTRAINT delegated_execution_steps_mechanism_check;
ALTER TABLE delegated_execution_steps ADD CONSTRAINT delegated_execution_steps_mechanism_check
  CHECK (mechanism IN ('EVM_ERC7710_METAMASK_V1_3', 'SOLANA_SPL_DELEGATE_V1', 'EVM_PRIVY_AUTOMATION_WALLET_V1'));

CREATE UNIQUE INDEX credential_grants_automation_wallet ON credential_grants (session_address)
  WHERE mechanism = 'EVM_PRIVY_AUTOMATION_WALLET_V1' AND state IN ('PENDING_SIGNATURE', 'ACTIVE', 'UNCERTAIN', 'REVOCATION_REQUESTED');

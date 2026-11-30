-- SPDX-License-Identifier: AGPL-3.0-only
-- BTC-NATIVE-001 0040: Saved Recipients (0028's address book) may also hold a Bitcoin Mainnet address, under a third ecosystem, BITCOIN.
-- Expand only: the two CHECK constraints 0028 put on `flofi_account_recipients` are widened in ONE ALTER TABLE statement, each dropped and
-- re-added under its own PostgreSQL-generated name, exactly as 0019/0022/0032 widened theirs. The column check
-- `flofi_account_recipients_ecosystem_check` gains 'BITCOIN'; the table check `flofi_account_recipients_check` keeps 0028's EVM and SOLANA
-- branches byte for byte and gains one BITCOIN branch. No table, column, index, function, trigger, privilege or row is added, changed or
-- removed. No row is written; the only read is the constraints' validation scan, and every row valid under 0028–0039 is valid under this
-- migration unchanged, so that scan cannot fail on existing data. Builds before this one never write BITCOIN (their strict reader drops any
-- row that is not EVM or SOLANA), so nothing they write depends on the widened checks.
--
-- A BITCOIN address is stored in its canonical Mainnet form only: lower-case `bc1q` followed by 38 (P2WPKH) or 58 (P2WSH) characters, or
-- `bc1p` followed by 58 (P2TR), all in the Bech32 alphabet (no 1, b, i or o after the separator); or the exact Base58Check text of a P2PKH
-- (`1…`, 26 to 34 characters) or P2SH (`3…`, exactly 34 characters) address. The database checks the shape only. Before writing, the application also verifies the checksum, the witness
-- version and program, the Base58Check version byte and that a Taproot key is a valid secp256k1 x-only point, as it verifies EIP-55 and the
-- Solana on-curve key for 0028. Upper- or mixed-case Bech32, testnet, signet and regtest addresses and other witness versions are refused. A
-- saved recipient is still only a name for a public address: no key, no custody claim, no authority to send.
--
-- Rolling deployments: re-adding the checks takes an ACCESS EXCLUSIVE lock on `flofi_account_recipients` for one short validation scan, so
-- recipient reads and writes and an account deletion's cascade wait for it. If that lock cannot be taken within 5 s, the migration fails and
-- rolls back entirely. See docs/deploy/SCHEMA-COMPATIBILITY.md §32 (certificate 0040_bitcoin_recipients).
SET LOCAL lock_timeout = '5s';

ALTER TABLE flofi_account_recipients
  DROP CONSTRAINT flofi_account_recipients_ecosystem_check,
  ADD CONSTRAINT flofi_account_recipients_ecosystem_check CHECK (ecosystem IN ('EVM', 'SOLANA', 'BITCOIN')),
  DROP CONSTRAINT flofi_account_recipients_check,
  ADD CONSTRAINT flofi_account_recipients_check CHECK ((ecosystem = 'EVM' AND address ~ '^0x[0-9a-f]{40}$' AND address <> '0x0000000000000000000000000000000000000000')
    OR (ecosystem = 'SOLANA' AND address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' AND address <> '11111111111111111111111111111111')
    OR (ecosystem = 'BITCOIN' AND (address ~ '^bc1q([02-9ac-hj-np-z]{38}|[02-9ac-hj-np-z]{58})$' OR address ~ '^bc1p[02-9ac-hj-np-z]{58}$'
      OR address ~ '^1[1-9A-HJ-NP-Za-km-z]{25,33}$' OR address ~ '^3[1-9A-HJ-NP-Za-km-z]{33}$')));

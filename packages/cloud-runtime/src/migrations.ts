// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Version-controlled schema migrations. Files `migrations/NNNN_name.sql` apply in numeric order, each in its
 * own transaction, serialized across concurrent runners by a transaction-scoped advisory lock. The SHA-256 of
 * every applied file is recorded; an edited, missing or reordered migration fails closed. Application
 * processes never migrate implicitly: they call `assertSchemaCompatible` and refuse to start when behind.
 *
 * BUILD-DB-COMPAT-001: a database AHEAD of a build is served only under an explicit forward-compatibility
 * certificate of that build (`CERTIFIED_FORWARD_MIGRATIONS`), which pins every newer migration to its exact
 * identity. Nothing is inferred from a version number or from SQL: an unknown, edited or reordered newer
 * migration fails closed exactly as before, and a runner never changes a database that is ahead of it.
 * See docs/deploy/SCHEMA-COMPATIBILITY.md.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database, Queryable } from './db.js';

export type Migration = { readonly version: number; readonly name: string; readonly sql: string; readonly sha256: string };
/** What the schema check compares: a migration's identity without its SQL. */
export type MigrationIdentity = Pick<Migration, 'version' | 'name' | 'sha256'>;
// A path computation, not a bundler asset reference: bundled serverless functions never read it (they use SHIPPED_MIGRATIONS).
export const MIGRATIONS_DIRECTORY = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
/**
 * BUILD-CLOUD-PARITY-001: the identities of the migrations this package ships, so a bundled serverless function (where the
 * `migrations/` directory is not next to the code) can still verify the schema. A unit test proves it equals the SQL files;
 * migrating still reads the files.
 */
export const SHIPPED_MIGRATIONS: readonly MigrationIdentity[] = Object.freeze([
  { version: 1, name: 'execution_core', sha256: '66f8f10018153ea96209c6d83e16dc8fc85649792b64c69cdbb217a34ab3890e' },
  { version: 2, name: 'swap_attempt_states', sha256: 'ec0486c47f6ec6e1f24824e58eb92a1cf25f53457097c9e417da94a6a16733be' },
  { version: 3, name: 'solana_identities', sha256: 'a79ac40c257d6618762ec56ffbfb54d0d5e40771a569da74051805dfb3a2c365' },
  { version: 4, name: 'owner_run_history', sha256: 'be6edd07d29fd741a421c925a87f0bd0274904244e8a43c36be78e9d3b90bc9a' },
  { version: 5, name: 'mcp_oauth', sha256: '7130a683de4f7e7ec28158cfcf2022f1fdc9583b6f47b540f39f97b4803115da' },
  { version: 6, name: 'approval_requesters', sha256: '00c9efc7d09f473c9fd2067c04c149762d7a2061f6f8bf9faf0a5a53a766736c' },
  { version: 7, name: 'developer_platform', sha256: 'b70b6a4ab0e0d82414ba3363eb5b6909cf652fc41a768652c6ce0237de6e26be' },
  { version: 8, name: 'saved_workflows', sha256: '608eac6117a6d12f8c5f1bbe1deb4e9b783d8172ba70a1e35ba017e6fcab700d' },
  { version: 9, name: 'channel_conversations', sha256: '4bd8e0659f7465bc67ede38621770959f43b6e2b20ddf113fbc01c21b9f0b8f1' },
  { version: 10, name: 'automations', sha256: '33eabd57e662b422243305c7fb64580f37a86c314c34990a370a214837d1fa12' },
  { version: 11, name: 'delegated_execution', sha256: '0c6572af43ffe278df7724241ae30b1d1c15ab59b85941e2266b1b3294220202' },
  { version: 12, name: 'admin_control_plane', sha256: '25556fbfd8e45acf0e692fc340eee56fa2f064f4106225960d63e3da9c303af2' },
  { version: 13, name: 'copilot_learning', sha256: '109be0d34ea5b21ae42b1fda2c4e7fe87254a21ef1264a8235d57e8f1823bfc0' },
  { version: 14, name: 'learning_automatic', sha256: '624884d98407383c7093f6a56885ec13001614ddb9e2dcc2ac203451b519314e' },
  { version: 15, name: 'workflow_runs', sha256: '5dfefcf7465d874da5880ae5a082f7f47e28ede51adfdef46dbbe3e3f7ba945f' },
  { version: 16, name: 'owner_history_purge', sha256: 'a3c258cadd9d7865ad9d36d63ec0921fc47455bb3651c201074f3b0486b4be6f' },
  { version: 17, name: 'copilot_metrics', sha256: 'c20a07de7bb504cbb8d95776796a0e6b412a1130c0539aee3449ceb6f89c45bf' },
  { version: 18, name: 'flofi_accounts', sha256: '0919a57a5af80a1376ada213bb00ac5db79c434ab7a9ff0ebea50e6a9664ae75' },
  { version: 19, name: 'privy_accounts', sha256: 'aea36e602ba918a195d4bd110fda3b29459816fb76c25e0ddfdd29099847cab6' },
  { version: 20, name: 'flight_flofi', sha256: 'a7ce1f42753017de90eede9784a205bcd3b6fa0134b26eecb530dc2e505b2892' },
  // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: workflow grants (wallet-signed, no passkey) and WALLET_WORKFLOW revisions (additive).
  { version: 21, name: 'workflow_grants', sha256: '07a789dc1b6fb10c2fe46430342845946fbc1f06e176cbbab78102d66ed044a7' },
  // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: widens the two requester-kind CHECKs for EDITOR_SESSION (additive, no data change).
  { version: 22, name: 'editor_requester', sha256: 'f5b05c8bd32bf70bfa95e2b6ecc075b909f604334a13188c1651c2bd31e16d43' },
  // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: USER_FUNDED run mode (two 0015 CHECKs widened) and workflow_run_groups (new table, own triggers). Additive.
  { version: 23, name: 'user_funded_groups', sha256: 'aea46318eee01184af97a814bb88a19dd0a1ad60e9b64b6079de39d7a6b7594e' },
  // BUILD-FLOFI-FLIGHT-LAUNCH-001: Flight FloFi launch completion (email outbox, access links and codes, claims, unsubscribe, card public ids). Additive.
  { version: 24, name: 'flight_launch', sha256: 'a9def02ddd0ec6ccd89181dc51d9f7f50a20b9265feec8b236abd9e4a3fa7bc0' },
  // BUILD-FLOFI-FLIGHT-GATE-002: beta grants, invite expiry/revocation and Google Forms provenance.
  { version: 25, name: 'flight_gate', sha256: 'f150b1259014b90d6dbe249ad43d23b3a13ccfb9c53a0f0cc214200d7866abc0' },
  { version: 26, name: 'flight_early_list', sha256: '51fc9c3195ba179a4068b7c66a267216ed102d0a65f1c59a6e94fd8fb34f10c8' },
  // BUILD-FLOFI-RECONCILIATION-PRIVACY-UX-001: nonce-conflict diagnostics and Support privacy controls (six new tables, own triggers). Additive.
  { version: 27, name: 'reconciliation_privacy', sha256: '6edd545c5f7076aa85468c52e79a198df187af71001793695675527f5f96c069' },
  // BUILD-FLOFI-UNIFIED-COPILOT-001 Release B: one new table, flofi_account_recipients (an account's saved names for public addresses). Additive.
  { version: 28, name: 'saved_recipients', sha256: 'ee73e909b6747c47c0bca877c8621d55229348177f0e7c6d68e47000a8fca64f' },
].map(migration => Object.freeze(migration)));

/**
 * BUILD-DB-COMPAT-001: a reviewed statement that an application build whose shipped history ends exactly at `base` keeps working,
 * unchanged, on a database that also has `migrations` applied (contiguous from `base.version + 1`). Each identity is the exact
 * migration that will be released: a certificate is written one release before its migration ships, because an old build can only
 * verify bytes it knew when it was built. `assessment` names the evidence a reviewer checked.
 */
export type ForwardCompatibilityCertificate = {
  readonly base: MigrationIdentity; readonly migrations: readonly MigrationIdentity[]; readonly assessment: string };
/**
 * The certificates this package carries. Only the one whose `base` is a build's newest shipped migration applies to that build;
 * the others are the record of earlier releases (a unit test proves every certified migration that has since shipped is
 * byte-identical to what was certified).
 */
export const CERTIFIED_FORWARD_MIGRATIONS: readonly ForwardCompatibilityCertificate[] = Object.freeze([
  {
    // FinOps is optional at v28. 0029 adds the ledger and 0030 adds
    // isolated schedules and meter snapshots. Neither is applied by default.
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: 0031 redefines only 0016's snapshot predicate so owner-requested disposal also recognizes
    // provably unstarted Uniswap position-management simulations. Applied by an operator command on exact schema 30; never by default.
    // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: 0032 widens only 0015's `workflow_runs_step_count_check` from 2..8 to 1..8, so the Editor can
    // run one financial card as a one-step user-funded workflow run. Applied by an operator command on exact schema 31; never by default.
    // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): 0033 adds a tombstone and a private permit table and one checked procedure,
    // and redefines only the body of 0015's `workflow_run_append_only` (same refusal; a DELETE passes only under that procedure's permit), so an
    // owner can delete a single-card attempt that provably never reached a chain. Applied by an operator command on exact schema 32; never by default.
    // 0035 adds Studio proposals. 0036 adds append-only decisions and publication events.
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: 0037 adds execution_origins, execution_origin_corrections and platform_fee_ledger (three new tables,
    // own non-SECURITY-DEFINER triggers; nothing pre-existing changes). Applied by an operator command on exact schema 36; never by default.
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion): 0038 adds platform_fee_authorizations (one new table, its own non-SECURITY-DEFINER
    // trigger; nothing pre-existing changes). Applied by an operator command on exact schema 37; never by default.
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: 0039 redefines only the snapshot predicate as 0031 left it, so owner-requested disposal also recognizes
    // provably unstarted Kamino Lend / Jupiter Lend simulations (`gryloo.solana-lending-run.v1`). Applied by an operator command on exact schema 38;
    // never by default.
    // BTC-NATIVE-001: 0040 widens only 0028's two CHECKs on flofi_account_recipients (ecosystem, and the ecosystem/address shape) so the address book
    // can also hold a canonical Bitcoin Mainnet address (BITCOIN); the EVM and SOLANA branches stay byte for byte and no row changes. Applied by an
    // operator command on exact schema 39; never by default.
    // BUILD-FLOFI-CONVERSATION-HISTORY-001: 0042 adds three new tables (an account's opt-in conversation history: its choice, its conversations and
    // their messages, every content column sealed by the application), each removed with its account; nothing pre-existing changes. Applied by an
    // operator command on exact schema 41; never by default.
    // V2-UX-TRANSFERS-002: 0043 adds one new table (a sender's private message attached to their own FloFi transfer run, sealed by the application)
    // with the two indexes of its own keys; nothing pre-existing changes. Applied by an operator command on exact schema 42; never by default.
    // BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): 0044 adds two new tables (account-level automation notification links and their one-time
    // codes) with the indexes of their own keys, and moves a wallet-level link to its account only where `flofi_account_wallets` establishes the
    // owner unambiguously; nothing pre-existing changes shape. Applied by an operator command on exact schema 43; never by default.
    // BUILD-PRIVACY-008 (P03/P07): 0045 adds one new table (an account's Cloak operation journal: browser-minted HMAC names and browser-sealed
    // ciphertext only, removed with its account); nothing pre-existing changes. Applied by an operator command on exact schema 44; never by default.
    // BUILD-BITCOIN-WALLET-005: 0049 widens only 0041's address CHECK, so an account can durably link the Nested SegWit (3…) or Taproot (bc1p…) address
    // its wallet signs from; every address 0041 accepted stays valid and no row changes. Applied by an operator command on exact schema 48; never by default.
    // BUILD-FLOFI-AGENTIC-RAG-001: 0050 adds four new tables of published documentation (no tenant, account or customer data); nothing pre-existing changes.
    // Applied by an operator command on exact schema 49; never by default.
    // BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001: 0051 widens only 0011's two mechanism CHECKs (credential_grants, delegated_execution_steps) for automation wallets and
    // adds one partial unique index over rows no earlier build can write. Applied by an operator command on exact schema 50; never by default.
    // BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): 0052 adds two new tables (scheduled Solana payment plans and their payments, signed in advance by their owner and sealed by the application); nothing pre-existing
    // changes. Applied by an operator command on exact schema 51; never by default.
    // BUILD-FLOFI-UNIVERSAL-ONRAMP-001: 0053 adds one new table (an account's purchases with fiat money: what was asked for, the provider's reference and the transfer read on chain), removed with its account;
    // nothing pre-existing changes. Applied by an operator command on exact schema 52; never by default.
    base: { version: 28, name: 'saved_recipients', sha256: 'ee73e909b6747c47c0bca877c8621d55229348177f0e7c6d68e47000a8fca64f' },
    migrations: [{ version: 29, name: 'finops_ledger', sha256: '9c04f837b7409622b6b485a21facafb25ce1d579ea2bd492ae859e71795c8de7' },
      { version: 30, name: 'finops_sync', sha256: '63b3c6ca82f69787fcb1d5527b7e3fe28b93b01cc8f5af0df85cc8efd597508b' },
      { version: 31, name: 'position_history_purge', sha256: 'c7d4a08223df2a3d5f32d70902d1d5b2efd5ec961b67f146ea20c2a4afeb898d' },
      { version: 32, name: 'single_step_runs', sha256: '1f388788b8e788fcc412585b38569260acea1e1cb24ec2cab3f2208270e5d14c' },
      { version: 33, name: 'workflow_run_purge', sha256: '26b8a6dbf15dddbca24924e10bf8748748691c400fcb0c70e1d63038607be2c2' },
      { version: 34, name: 'developer_project_ownership', sha256: '7c698ed7779703abdd6110b39802aa0dad50c74798d6b1eb11a5e35bb4ea1485' },
      { version: 35, name: 'studio_integrations', sha256: '50d4b1c5f08af4ea0ab59e58cdab9e873c00110c9851e8ed1ddd4ff4714e19fb' },
      { version: 36, name: 'studio_certification', sha256: '47d9ab5d5c1736cdfcd2b1110433e5caba9055ec2e90dfd313b7ed1a4e429aa3' },
      { version: 37, name: 'execution_origins_platform_fees', sha256: '03e82a3120d3d71c32f5315dcaf39d86bbc2266d00264a024884e0b4eecd7074' },
      { version: 38, name: 'platform_fee_authorizations', sha256: '1e6fe62635642fca5266c43e019193be6092fdba36d2e87abc3fae46438ee69f' },
      { version: 39, name: 'lending_history_purge', sha256: '41e7f8e0c981a69ffe1ab3513a6069e8a2386eac107ba81a9c935beb1fa9e916' },
      { version: 40, name: 'bitcoin_recipients', sha256: 'eb8d1d7c5c29dc92b89a2bdc644f624c00eb9df55389d4181aaef7f66cddc682' },
      { version: 41, name: 'bitcoin_wallet_links', sha256: '135b284c540fd73a8b6ca4b810ed271350d43d98a58375494797b5fd43616dea' },
      { version: 42, name: 'conversation_history', sha256: '9cfe708908ac11c085f85e115430da01a15ab9cceea987da9f612eccff3f6fa1' },
      { version: 43, name: 'transfer_messages', sha256: 'f0071c6af8a4ca8c9e3bd77789b5c6d382a3aaa5d5d811544136691bb3e9483f' },
      { version: 44, name: 'account_notification_links', sha256: '8fdb3cb9e644b4de69ea05ded3562529f84118ffcc5877caeca254096c3544c9' },
      { version: 45, name: 'privacy_journal', sha256: 'af881d90a1b57c34c9087eddb9fe220916323b1d8fc9e5f0b79899e871f7821a' },
      { version: 46, name: 'flight_followups', sha256: 'f3546f1736f729e26caa173ff51d76b94945103bc15dc3d1d358e582d288d539' },
      { version: 47, name: 'telegram_portfolio_grants', sha256: '401854c14573dd546aac69e62774e3b6da31aa50f2945f973d39478563640ef9' },
      { version: 48, name: 'automation_edits', sha256: '623424b2ffd49a3b04010c9ed9fda64f771b2d10309dab73fcd93a5c318dd877' },
      { version: 49, name: 'bitcoin_wallet_link_types', sha256: 'bf9a6d6c4d7caf1b16e7a62292e99dba22398cb4c64391c5f521c4bb1d96e25b' },
      { version: 50, name: 'knowledge', sha256: 'aa943d984117a32f300f80086455644b089c55231d3261679368b0bae904c4d3' },
      { version: 51, name: 'automation_wallets', sha256: 'fc0e0c1c638dedae3eb99afde39d42bef9b449a5007e9b67158598f61aba9faf' },
      { version: 52, name: 'scheduled_payments', sha256: '8cc2091e7b141255401bffb03fbdd0fe727deceeaf69a69ff91cec5bad51dd2c' },
      { version: 53, name: 'ramp_operations', sha256: '5465342565500b1efdf0fc55159433526f9e70e125569fc7f101195466f7a427' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#39-certificate-0046-convergence',
  },
  {
    // BUILD-FLOFI-UNIFIED-COPILOT-001 (Release A): the v27 build keeps working on a database with 0028 — one new table, flofi_account_recipients
    // (an account's saved recipients: public addresses and names), with a foreign key to flofi_accounts ON DELETE CASCADE; nothing pre-existing
    // changes. This certificate must be deployed to every database consumer BEFORE any build that ships 0028 migrates.
    base: { version: 27, name: 'reconciliation_privacy', sha256: '6edd545c5f7076aa85468c52e79a198df187af71001793695675527f5f96c069' },
    migrations: [{ version: 28, name: 'saved_recipients', sha256: 'ee73e909b6747c47c0bca877c8621d55229348177f0e7c6d68e47000a8fca64f' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#20-certificate-0028_saved_recipients',
  },
  {
    // BUILD-FLOFI-RECONCILIATION-PRIVACY-UX-001 (Release A): the v26 build keeps working on a database with 0027 — six new tables with their own
    // functions, triggers and indexes (nonce-conflict diagnostics; Support privacy controls); nothing pre-existing changes. This certificate must
    // be deployed to every database consumer BEFORE any build that ships 0027 migrates.
    base: { version: 26, name: 'flight_early_list', sha256: '51fc9c3195ba179a4068b7c66a267216ed102d0a65f1c59a6e94fd8fb34f10c8' },
    migrations: [{ version: 27, name: 'reconciliation_privacy', sha256: '6edd545c5f7076aa85468c52e79a198df187af71001793695675527f5f96c069' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#19-certificate-0027_reconciliation_privacy',
  },
  {
    // The v24 compatibility release must ship this certificate BEFORE applying 0025/0026 to shared infrastructure.
    base: { version: 24, name: 'flight_launch', sha256: 'a9def02ddd0ec6ccd89181dc51d9f7f50a20b9265feec8b236abd9e4a3fa7bc0' },
    migrations: [{ version: 25, name: 'flight_gate', sha256: 'f150b1259014b90d6dbe249ad43d23b3a13ccfb9c53a0f0cc214200d7866abc0' },
      { version: 26, name: 'flight_early_list', sha256: '51fc9c3195ba179a4068b7c66a267216ed102d0a65f1c59a6e94fd8fb34f10c8' }],
    assessment: 'docs/deploy/FLIGHT-GATE-002-ROLLOUT.md#database-releases-and-simultaneous-binaries',
  },
  {
    // BUILD-FLOFI-FLIGHT-LAUNCH-001 (Release A): the v23 build keeps working on a database with 0024 — seven new flight_* tables, two nullable
    // columns on flight_passes, one nullable column on flight_invites and two partial unique indexes; nothing else changes.
    base: { version: 23, name: 'user_funded_groups', sha256: 'aea46318eee01184af97a814bb88a19dd0a1ad60e9b64b6079de39d7a6b7594e' },
    migrations: [{ version: 24, name: 'flight_launch', sha256: 'a9def02ddd0ec6ccd89181dc51d9f7f50a20b9265feec8b236abd9e4a3fa7bc0' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#18-certificate-0024_flight_launch',
  }, {
    // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 (Release A): the v22 build keeps working on a database with 0023 — two workflow_runs CHECKs widened
    // (USER_FUNDED mode, without a delegated authorization) and a new workflow_run_groups table with its own functions and triggers.
    base: { version: 22, name: 'editor_requester', sha256: 'f5b05c8bd32bf70bfa95e2b6ecc075b909f604334a13188c1651c2bd31e16d43' },
    migrations: [{ version: 23, name: 'user_funded_groups', sha256: 'aea46318eee01184af97a814bb88a19dd0a1ad60e9b64b6079de39d7a6b7594e' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#17-certificate-0023_user_funded_groups',
  }, {
    // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: wallet-signed workflow grants (0021: credential_grants.passkey_id nullable for EVM
    // workflow grants only, WALLET_WORKFLOW revisions) and the Editor requester kind (0022: two requester-kind CHECKs widened). Additive.
    base: { version: 20, name: 'flight_flofi', sha256: 'a7ce1f42753017de90eede9784a205bcd3b6fa0134b26eecb530dc2e505b2892' },
    migrations: [{ version: 21, name: 'workflow_grants', sha256: '07a789dc1b6fb10c2fe46430342845946fbc1f06e176cbbab78102d66ed044a7' },
      { version: 22, name: 'editor_requester', sha256: 'f5b05c8bd32bf70bfa95e2b6ecc075b909f604334a13188c1651c2bd31e16d43' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#15-certificate-0021_workflow_grants',
  }, {
    // BUILD-FLOFI-FLIGHT-001: eight new flight_* tables (Flight FloFi campaign); nothing on any pre-existing relation, function, trigger or index.
    base: { version: 19, name: 'privy_accounts', sha256: 'aea36e602ba918a195d4bd110fda3b29459816fb76c25e0ddfdd29099847cab6' },
    migrations: [{ version: 20, name: 'flight_flofi', sha256: 'a7ce1f42753017de90eede9784a205bcd3b6fa0134b26eecb530dc2e505b2892' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#14-certificate-0020_flight_flofi',
  }, {
    // BUILD-FLOFI-PRIVY-UX-001: widens four 0018 CHECK constraints for Privy identities and Privy-managed wallets (additive, no data change).
    base: { version: 18, name: 'flofi_accounts', sha256: '0919a57a5af80a1376ada213bb00ac5db79c434ab7a9ff0ebea50e6a9664ae75' },
    migrations: [{ version: 19, name: 'privy_accounts', sha256: 'aea36e602ba918a195d4bd110fda3b29459816fb76c25e0ddfdd29099847cab6' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#13-certificate-0019_privy_accounts',
  }, {
    base: { version: 17, name: 'copilot_metrics', sha256: 'c20a07de7bb504cbb8d95776796a0e6b412a1130c0539aee3449ceb6f89c45bf' },
    // BUILD-FLOFI-AUTH-WALLETS-001: six new flofi_account* tables; nothing on any pre-existing relation, function, trigger or index.
    migrations: [{ version: 18, name: 'flofi_accounts', sha256: '0919a57a5af80a1376ada213bb00ac5db79c434ab7a9ff0ebea50e6a9664ae75' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#12-certificate-0018_flofi_accounts',
  },
  {
    base: { version: 16, name: 'owner_history_purge', sha256: 'a3c258cadd9d7865ad9d36d63ec0921fc47455bb3651c201074f3b0486b4be6f' },
    migrations: [{ version: 17, name: 'copilot_metrics', sha256: 'c20a07de7bb504cbb8d95776796a0e6b412a1130c0539aee3449ceb6f89c45bf' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#11-certificate-0017_copilot_metrics',
  },
  {
    base: { version: 15, name: 'workflow_runs', sha256: '5dfefcf7465d874da5880ae5a082f7f47e28ede51adfdef46dbbe3e3f7ba945f' },
    migrations: [{ version: 16, name: 'owner_history_purge', sha256: 'a3c258cadd9d7865ad9d36d63ec0921fc47455bb3651c201074f3b0486b4be6f' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#10-certificate-0016_owner_history_purge',
  },
  {
    base: { version: 11, name: 'delegated_execution', sha256: '0c6572af43ffe278df7724241ae30b1d1c15ab59b85941e2266b1b3294220202' },
    // BUILD-ADMIN-001 at 53b1a8b: five new admin_* tables and one new index on automation_evaluations; no existing object changes.
    migrations: [{ version: 12, name: 'admin_control_plane', sha256: '25556fbfd8e45acf0e692fc340eee56fa2f064f4106225960d63e3da9c303af2' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#3-certificate-0012_admin_control_plane',
  },
  {
    base: { version: 12, name: 'admin_control_plane', sha256: '25556fbfd8e45acf0e692fc340eee56fa2f064f4106225960d63e3da9c303af2' },
    // BUILD-CHAT-LEARNING-001: seven new learning_* tables with their own functions and triggers; nothing on any pre-existing relation.
    migrations: [{ version: 13, name: 'copilot_learning', sha256: '109be0d34ea5b21ae42b1fda2c4e7fe87254a21ef1264a8235d57e8f1823bfc0' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#7-certificate-0013_copilot_learning',
  },
  {
    base: { version: 13, name: 'copilot_learning', sha256: '109be0d34ea5b21ae42b1fda2c4e7fe87254a21ef1264a8235d57e8f1823bfc0' },
    // BUILD-CHAT-LEARNING-002: two new learning_* tables (automatic-learning choices, evidence) with foreign keys to learning_subjects (ON DELETE CASCADE).
    migrations: [{ version: 14, name: 'learning_automatic', sha256: '624884d98407383c7093f6a56885ec13001614ddb9e2dcc2ac203451b519314e' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#8-certificate-0014_learning_automatic',
  },
  {
    base: { version: 14, name: 'learning_automatic', sha256: '624884d98407383c7093f6a56885ec13001614ddb9e2dcc2ac203451b519314e' },
    // BUILD-CHAT-E2E-001: three new workflow_run* tables; two delegated_* tables gain a nullable workflow-run source (rule/occurrence columns become
    // nullable, new column, checks, foreign keys, one index, one column-scoped trigger). No pre-existing function, trigger or index is redefined.
    migrations: [{ version: 15, name: 'workflow_runs', sha256: '5dfefcf7465d874da5880ae5a082f7f47e28ede51adfdef46dbbe3e3f7ba945f' }],
    assessment: 'docs/deploy/SCHEMA-COMPATIBILITY.md#9-certificate-0015_workflow_runs',
  },
].map(certificate => Object.freeze({ base: Object.freeze(certificate.base),
  migrations: Object.freeze(certificate.migrations.map(migration => Object.freeze(migration))), assessment: certificate.assessment })));

/** Both historical heads are immutable. Reissue only the other file at 46 with its original digest.
 * The alternate path is available solely on the reviewed base-28 certificate, never inferred from unknown ledger rows. */
const canonical = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const flightHistory = Object.freeze([...canonical.migrations.slice(0, 16),
  Object.freeze({ ...canonical.migrations[17]!, version: 45 }),
  Object.freeze({ ...canonical.migrations[16]!, version: 46 }), ...canonical.migrations.slice(18)]);
export function certifiedForwardHistory(flightFirst: boolean): readonly MigrationIdentity[] {
  return flightFirst ? flightHistory : canonical.migrations;
}

/** Location of the exact SQL for a migration a forward certificate pins. Only explicit tools apply this SQL. */
export function forwardMigrationSqlUrl(identity: MigrationIdentity): URL {
  if (!Number.isSafeInteger(identity.version) || identity.version < 1 || !/^[a-z0-9_]+$/.test(identity.name)) {
    throw new Error('MIGRATION_IDENTITY_INVALID');
  }
  const reissued = identity.version === 46 && [canonical.migrations[17]!, flightHistory[17]!].some(m => sameIdentity(m, identity));
  const filename = String(reissued ? 45 : identity.version).padStart(4, '0') + '_' + identity.name + '.sql';
  const directory = identity.version < 35 ? '../test/fixtures/' : '../optional-migrations/';
  return new URL(directory + filename, import.meta.url);
}

/** What a schema check established: the database's version, this build's, and the certified newer migrations in between. */
export type SchemaCompatibility = { readonly version: number; readonly application: number; readonly forward: readonly MigrationIdentity[] };
export type SchemaCompatibilityState = 'exact' | 'certified-ahead' | 'behind' | 'uncertified-ahead' | 'invalid-history' | 'unavailable';
export class SchemaCompatibilityError extends Error {
  readonly state: SchemaCompatibilityState;
  constructor(message: string, state: SchemaCompatibilityState, cause: unknown) {
    super(message, { cause });
    this.state = state;
  }
}
const FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/;
const LOCK_ID = 7_340_032_001; // Constant advisory lock key for migration runners.

// BUILD-FLOFI-VERCEL-STORAGE-001: `turbopackIgnore` keeps Next's tracer from treating this runtime-chosen directory as "the whole
// project": without it every function that imports this package shipped the entire app directory (e2e screenshots, sources,
// public assets). Serverless functions never call this (they use SHIPPED_MIGRATIONS); the migrate command reads the files on disk.
export async function loadMigrations(directory = MIGRATIONS_DIRECTORY): Promise<readonly Migration[]> {
  const files = (await readdir(/*turbopackIgnore: true*/ directory)).filter(file => file.endsWith('.sql')).sort();
  const migrations = await Promise.all(files.map(async (file, index) => {
    const match = FILE.exec(file);
    if (!match || Number(match[1]) !== index + 1) throw new Error('MIGRATION_SEQUENCE_INVALID');
    const sql = await readFile(/*turbopackIgnore: true*/ `${directory}/${file}`, 'utf8');
    return { version: Number(match[1]), name: match[2]!, sql, sha256: createHash('sha256').update(sql).digest('hex') };
  }));
  return Object.freeze(migrations);
}

const LEDGER = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version integer PRIMARY KEY CHECK (version >= 1), name text NOT NULL, sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz NOT NULL DEFAULT now())`;

type Applied = { version: number; name: string; sha256: string };
function verifyPrefix(applied: readonly Applied[], migrations: readonly MigrationIdentity[]): void {
  for (const [index, row] of applied.entries()) {
    const expected = migrations[index];
    if (!expected || row.version !== expected.version || row.name !== expected.name || row.sha256 !== expected.sha256)
      throw new Error('MIGRATION_HISTORY_MISMATCH');
  }
}

const SHA256 = /^[0-9a-f]{64}$/, NAME = /^[a-z0-9_]+$/;
const sameIdentity = (a: MigrationIdentity, b: MigrationIdentity) => a.version === b.version && a.name === b.name && a.sha256 === b.sha256;
const wellFormed = (m: MigrationIdentity) => Number.isSafeInteger(m.version) && m.version >= 1
  && typeof m.name === 'string' && NAME.test(m.name) && typeof m.sha256 === 'string' && SHA256.test(m.sha256);
/** The one certificate for the build whose newest shipped migration is `head`, if any. A malformed or ambiguous manifest fails closed. */
function certificateFor(head: MigrationIdentity | undefined, certificates: readonly ForwardCompatibilityCertificate[]): ForwardCompatibilityCertificate | undefined {
  if (!head) return undefined;
  const matching = certificates.filter(certificate => sameIdentity(certificate.base, head));
  if (matching.length > 1) throw new Error('MIGRATION_CERTIFICATE_INVALID');
  const certificate = matching[0];
  if (certificate && (!wellFormed(certificate.base) || !certificate.migrations.length
    || certificate.migrations.some((m, index) => !wellFormed(m) || m.version !== certificate.base.version + index + 1)))
    throw new Error('MIGRATION_CERTIFICATE_INVALID');
  return certificate;
}

/**
 * Whether a build that ships `shipped` may serve on a database whose ledger (ordered by version) is `applied`. Its known history must
 * match exactly (version, name, SHA-256). Behind it: `SCHEMA_NOT_MIGRATED`. Ahead of it: only when this build's certificate names
 * every newer row exactly and in order; any other newer row — unknown, edited, renamed, out of sequence — is `MIGRATION_HISTORY_MISMATCH`.
 * With no applicable certificate this is exactly `assertSchemaCurrent`'s rule.
 */
export function schemaCompatibility(applied: readonly MigrationIdentity[], shipped: readonly MigrationIdentity[],
  certificates: readonly ForwardCompatibilityCertificate[] = CERTIFIED_FORWARD_MIGRATIONS): SchemaCompatibility {
  verifyPrefix(applied.slice(0, shipped.length), shipped);
  if (applied.length < shipped.length) throw new Error('SCHEMA_NOT_MIGRATED');
  const newer = applied.slice(shipped.length);
  if (newer.length) {
    const certificate = certificateFor(shipped.at(-1), certificates);
    const flightFirst = certificate === canonical && applied[44]?.name === 'flight_followups';
    verifyPrefix(newer, flightFirst ? flightHistory : certificate?.migrations ?? []);
  }
  return Object.freeze({ version: applied.length, application: shipped.length,
    forward: Object.freeze(newer.map(({ version, name, sha256 }) => Object.freeze({ version, name, sha256 }))) });
}

function schemaHistoryFailure(applied: readonly MigrationIdentity[], shipped: readonly MigrationIdentity[], code: string): SchemaCompatibilityState {
  if (code === 'SCHEMA_NOT_MIGRATED') return 'behind';
  if (code !== 'MIGRATION_HISTORY_MISMATCH' || applied.length <= shipped.length
    || applied.some((row, index) => row.version !== index + 1 || !wellFormed(row))) return 'invalid-history';
  return shipped.every((row, index) => sameIdentity(row, applied[index]!)) ? 'uncertified-ahead' : 'invalid-history';
}

export function schemaCompatibilityState(applied: readonly MigrationIdentity[], shipped = SHIPPED_MIGRATIONS,
  certificates = CERTIFIED_FORWARD_MIGRATIONS): SchemaCompatibilityState {
  try {
    return schemaCompatibility(applied, shipped, certificates).forward.length ? 'certified-ahead' : 'exact';
  } catch (error) {
    return schemaHistoryFailure(applied, shipped, error instanceof Error ? error.message : '');
  }
}

export const schemaLedgerMissing = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '42P01';

/**
 * Applies every pending migration. Safe to run concurrently and repeatedly; returns the versions applied now. A database ahead of
 * this runner is never changed: it is left untouched when this build is certified for every newer migration (nothing to apply; a
 * rollback to this build can still run its deploy step), and fails closed with `MIGRATION_HISTORY_MISMATCH` otherwise.
 */
export async function migrate(db: Database, migrations?: readonly Migration[],
  certificates: readonly ForwardCompatibilityCertificate[] = CERTIFIED_FORWARD_MIGRATIONS): Promise<readonly number[]> {
  const all = migrations ?? await loadMigrations();
  const appliedNow: number[] = [];
  for (;;) {
    const done = await db.transaction(async tx => {
      await tx.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ID]);
      await tx.query(LEDGER);
      const applied = (await tx.query<Applied>('SELECT version, name, sha256 FROM schema_migrations ORDER BY version')).rows;
      if (applied.length > all.length) { schemaCompatibility(applied, all, certificates); return true; }
      verifyPrefix(applied, all);
      const next = all[applied.length];
      if (!next) return true;
      await tx.query(next.sql);
      await tx.query('INSERT INTO schema_migrations (version, name, sha256) VALUES ($1, $2, $3)', [next.version, next.name, next.sha256]);
      appliedNow.push(next.version);
      return false;
    });
    if (done) return appliedNow;
  }
}

/** Fails closed unless the database has exactly the migrations this build ships. */
export async function assertSchemaCurrent(db: Database, migrations?: readonly MigrationIdentity[]): Promise<number> {
  const all = migrations ?? await loadMigrations();
  let applied: Applied[];
  try { applied = (await db.query<Applied>('SELECT version, name, sha256 FROM schema_migrations ORDER BY version')).rows; }
  catch (cause) { throw new Error('SCHEMA_NOT_MIGRATED', { cause }); }
  verifyPrefix(applied, all);
  if (applied.length !== all.length) throw new Error('SCHEMA_NOT_MIGRATED');
  return applied.length;
}

/**
 * BUILD-DB-COMPAT-001: the application readiness check. Fails closed unless the database has exactly the migrations this build ships,
 * or those followed only by newer migrations this build's certificate names exactly (`schemaCompatibility`). It reads the ledger and
 * never changes the database.
 */
export async function assertSchemaCompatible(db: Queryable, migrations?: readonly MigrationIdentity[],
  certificates: readonly ForwardCompatibilityCertificate[] = CERTIFIED_FORWARD_MIGRATIONS): Promise<SchemaCompatibility> {
  const all = migrations ?? await loadMigrations();
  let applied: Applied[];
  try { applied = (await db.query<Applied>('SELECT version, name, sha256 FROM schema_migrations ORDER BY version')).rows; }
  catch (cause) { throw new SchemaCompatibilityError('SCHEMA_NOT_MIGRATED', schemaLedgerMissing(cause) ? 'behind' : 'unavailable', cause); }
  try { return schemaCompatibility(applied, all, certificates); }
  catch (cause) {
    if (!(cause instanceof Error)) throw cause;
    throw new SchemaCompatibilityError(cause.message, schemaHistoryFailure(applied, all, cause.message), cause);
  }
}

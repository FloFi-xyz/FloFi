// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../../packages/cloud-runtime/test/pg-harness.ts';
import { loadUserMetrics, teamAccounts, teamMembership } from './users.ts';

let test: TestDatabase;
const from = new Date('2026-09-10T00:00:00Z'), to = new Date('2026-09-11T00:00:00Z');
const prior = new Date(from.getTime() - 1);
const account = (i: number) => 'acct_' + String(i).padStart(32, '0');
const address = (i: number) => '0x' + String(i).padStart(40, '0');
const team = { FLOFI_ANALYTICS_TEAM_ACCOUNT_IDS: account(3), FLOFI_ANALYTICS_TEAM_WALLETS: address(4) };

beforeAll(async () => {
  test = await createTestDatabase();
  const { db } = test;
  for (const id of [1, 2, 3, 4, 5]) {
    await db.query("INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)", [account(id)]);
    await db.query(`INSERT INTO flofi_account_wallets
      (tenant_id, account_id, ecosystem, address, origin, provider, provider_name, export, label, created_at)
      VALUES ('default', $1, 'EVM', $2, 'EXTERNAL', 'external', 'Fixture', 'NONE', 'External', $3)`,
    [account(id), address(id), id === 5 ? to : prior]);
  }
  const solana = 'B'.repeat(44);
  for (const id of [1, 4]) {
    await db.query(`INSERT INTO flofi_account_wallets
      (tenant_id, account_id, ecosystem, address, origin, provider, provider_name, export, label, created_at)
      VALUES ('default', $1, 'SOLANA', $2, 'GENERATED', 'privy', 'Privy', 'PRIVATE_KEY', 'Embedded', $3)`,
    [account(id), id === 1 ? solana : 'C'.repeat(44), prior]);
  }
  let sequence = 0;
  async function run(wallet: string | null, at: Date, status = 'RECONCILED', observe = false, environment = 'PUBLIC_MAINNET') {
    const id = 'run-' + sequence++;
    await db.query("INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', $1)", [id]);
    await db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256)
      VALUES ('default', 'transfer', $1, 'RUN', 1, 1, 2, $2)`, [id + '.jsonl', 'a'.repeat(64)]);
    await db.query(`INSERT INTO execution_runs (tenant_id, run_id, namespace, log_name, workflow_id, flow, owner_account,
      status, provenance, needs_observation, has_evidence, log_version, created_at, updated_at)
      VALUES ('default', $1, 'transfer', $2, $1, 'transfer', $3, $4, $5, $6, true, 1, $7, $8)`,
    [id, id + '.jsonl', wallet, status, environment, observe, prior, at]);
  }
  await run(address(1), prior);
  await run(address(1), from);
  await run(solana, from);
  await run(address(2), prior, 'PENDING');
  await run(address(2), prior, 'RECONCILED', true);
  await run(address(2), prior, 'RECONCILED', false, 'MOCKED');
  await run(address(2), from);
  await run(address(2), from);
  await run(address(3), from);
  await run('C'.repeat(44), from);
  await run(address(5), from);
  await run(null, from);
  await run(address(6), to);
});
afterAll(async () => { await test?.drop(); });

it('deduplicates across wallets, excludes the team and uses only verified links at completion', async () => {
  const host = { db: test.db, tenantId: 'default' };
  expect(await teamMembership(host, account(3), team)).toBe('TEAM');
  expect(await teamMembership(host, account(4), team)).toBe('TEAM');
  expect(await teamMembership(host, account(1), team)).toBe('OUTSIDE');
  expect(await teamMembership(host, account(1), {})).toBe('UNKNOWN');
  // The listed account, and the one that holds a listed wallet.
  expect([...(await teamAccounts(host, team))!].sort()).toEqual([account(3), account(4)]);
  expect(await teamAccounts(host, {})).toBeNull();
  const metrics = await loadUserMetrics(host, { from, to }, team);
  expect(metrics).toMatchObject({ accounts: 5, wallets: 7, multiWalletAccounts: 2, evm: 5, solana: 2, privy: 2, external: 5,
    activeAccounts: 2, activeWallets: 4, newAccounts: 1, returningAccounts: 1, unlinked: 1, unattributed: 1 });
  expect(await loadUserMetrics(host, { from, to }, {})).toMatchObject({ accounts: 5, activeWallets: null, activeAccounts: null });
  expect(await loadUserMetrics({ ...host, tenantId: 'another' }, { from, to }, team)).toMatchObject({ accounts: 0, activeWallets: 0 });
});

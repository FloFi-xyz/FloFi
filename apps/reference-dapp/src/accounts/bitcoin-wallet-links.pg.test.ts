// SPDX-License-Identifier: AGPL-3.0-only
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, createDatabase, forwardMigrationSqlUrl, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { createAccountStore } from './account-store.ts';

const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const nextAddress = 'bc1q8h8s4zd9y0lkrx334aqnj4ykqs220ss735a3gh';
const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(item => item.base.version === 28)!;
let database: TestDatabase;

beforeAll(async () => { database = await createTestDatabase({ migrated: false }); });
afterAll(async () => { await database?.drop(); });

it('serves schema 40 without wallet links and pins the opt-in schema 41 association to the tenant and account', async () => {
  const { db } = database;
  const chain = [...await loadMigrations(), ...await Promise.all(certificate.migrations.map(async identity =>
    ({ ...identity, sql: await readFile(forwardMigrationSqlUrl(identity), 'utf8') })))];
  await migrate(db, chain.slice(0, 40));
  await db.query("INSERT INTO tenants (tenant_id) VALUES ('default'), ('other') ON CONFLICT DO NOTHING");
  const store = createAccountStore(db, 'default'), otherTenant = createAccountStore(db, 'other');
  const first = await store.signIn({ kind: 'google', subject: 'account-first', label: null });
  const second = await store.signIn({ kind: 'google', subject: 'account-second', label: null });
  const other = await otherTenant.signIn({ kind: 'google', subject: 'account-other', label: null });
  const now = new Date(), expiresAt = new Date(now.getTime() + 300_000);
  const proof = (n: number, wallet = address) => ({ proof: n.toString(16).padStart(64, '0'), address: wallet, expiresAt });

  await store.linkBitcoinWallet(first, proof(1), now);
  expect(await store.bitcoinWalletLink(first.accountId)).toBeNull();
  expect(await assertSchemaCompatible(db)).toMatchObject({ version: 40, application: 28 });
  // Schema 41 exactly (0042, conversation history, is certified after it and not part of this case).
  await migrate(db, chain.slice(0, 41));
  expect(await assertSchemaCompatible(db)).toMatchObject({ version: 41, application: 28 });
  await expect(assertSchemaCompatible(db, undefined, [{ ...certificate, migrations: certificate.migrations.filter(m => m.version < 41) }])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
  expect(await store.bitcoinWalletLink(first.accountId)).toEqual({ address: null });
  await expect(store.linkBitcoinWallet(first, proof(1), now)).rejects.toThrow('BITCOIN_WALLET_PROOF_USED');

  const results = await Promise.allSettled([store.linkBitcoinWallet(first, proof(2), now), store.linkBitcoinWallet(second, proof(3), now)]);
  const rejected = results.find(item => item.status === 'rejected');
  expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1);
  expect(rejected).toMatchObject({ reason: { message: 'BITCOIN_WALLET_ALREADY_LINKED' } });
  const [owner, unlinked] = results[0]!.status === 'fulfilled' ? [first, second] : [second, first];
  expect(await store.bitcoinWalletLink(owner.accountId)).toEqual({ address });
  expect(await store.bitcoinWalletLink(unlinked.accountId)).toEqual({ address: null });
  expect(await store.retirementBlockers(owner.accountId)).toContain('WALLETS');
  // BUILD-BITCOIN-WALLET-003: an account whose Bitcoin transfer index exists holds financial records: it is never retired as an empty duplicate.
  expect(await store.retirementBlockers(unlinked.accountId)).not.toContain('HISTORY');
  await db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256)
    VALUES ('default', 'bitcoin-transfer', $1::text || '.btc-transfers', 'INTENT', 1, 1, 39, repeat('0', 64))`, [unlinked.accountId]);
  expect(await store.retirementBlockers(unlinked.accountId)).toContain('HISTORY');
  expect(await otherTenant.retirementBlockers(unlinked.accountId)).not.toContain('HISTORY');
  await expect(otherTenant.linkBitcoinWallet(other, proof(4), now)).resolves.toBeUndefined();
  await expect(store.linkBitcoinWallet({ ...owner, sessionId: other.sessionId }, proof(5, nextAddress), now)).rejects.toThrow('ACCOUNT_SESSION_REQUIRED');
  await store.linkBitcoinWallet(owner, proof(5, nextAddress), now);
  expect(await store.bitcoinWalletLink(owner.accountId)).toEqual({ address: nextAddress });
  await store.unlinkBitcoinWallet(owner.accountId);
  expect(await store.bitcoinWalletLink(owner.accountId)).toEqual({ address: null });
  expect(await otherTenant.bitcoinWalletLink(other.accountId)).toEqual({ address });
  await otherTenant.deleteAccount(other.accountId);
  expect(await otherTenant.bitcoinWalletLink(other.accountId)).toEqual({ address: null });
});

it('behaves as schema 40 while the runtime lacks the 0041 grants (after activation, before the re-applied least-privilege policy)', async () => {
  const t = await createTestDatabase({ migrated: false });
  const role = `flofi_links_probe_${Math.random().toString(36).slice(2, 10)}`;
  let limited: ReturnType<typeof createDatabase> | undefined;
  try {
    const chain = [...await loadMigrations(), ...await Promise.all(certificate.migrations.map(async identity =>
      ({ ...identity, sql: await readFile(forwardMigrationSqlUrl(identity), 'utf8') })))];
    await migrate(t.db, chain);
    await t.db.query("INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING");
    const owner = createAccountStore(t.db, 'default');
    const account = await owner.signIn({ kind: 'google', subject: 'grant-window', label: null });
    // A runtime that can read and write the existing tables but has no privilege on the new one, as an enforced schema-40 policy leaves it.
    await t.db.query(`CREATE ROLE ${role} NOLOGIN; GRANT USAGE ON SCHEMA public TO ${role};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}; REVOKE ALL ON flofi_bitcoin_wallet_links FROM ${role};
      GRANT ${role} TO CURRENT_USER`);
    const url = new URL(t.url);
    url.searchParams.set('options', `-c role=${role}`);
    limited = createDatabase({ connectionString: url.toString(), maxConnections: 1 });
    const runtime = createAccountStore(limited, 'default');
    expect(await runtime.bitcoinWalletLink(account.accountId)).toBeNull();
    expect(await runtime.retirementBlockers(account.accountId)).not.toContain('WALLETS');
    const now = new Date();
    await expect(runtime.linkBitcoinWallet(account, { proof: 'f'.repeat(64), address, expiresAt: new Date(now.getTime() + 300_000) }, now)).resolves.toBeUndefined();
    await expect(runtime.unlinkBitcoinWallet(account.accountId)).resolves.toBeUndefined();
    // Nothing was written to the new table; the owner connection (full grants) sees no link.
    expect(await owner.bitcoinWalletLink(account.accountId)).toEqual({ address: null });
  } finally {
    await limited?.close();
    await t.drop();
    await createTestDatabase({ migrated: false }).then(async cleanup => {
      try { await cleanup.db.query(`DROP ROLE IF EXISTS ${role}`); } finally { await cleanup.drop(); }
    });
  }
});

it('BUILD-BITCOIN-WALLET-005: links a Taproot or Nested SegWit address with the account only on the exact schema 49; before it the proof is spent and nothing is stored', async () => {
  const t = await createTestDatabase({ migrated: false });
  try {
    const chain = [...await loadMigrations(), ...await Promise.all(certificate.migrations.map(async identity => ({ ...identity, sql: await readFile(forwardMigrationSqlUrl(identity), 'utf8') })))];
    await migrate(t.db, chain.slice(0, 48));
    await t.db.query("INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING");
    const store = createAccountStore(t.db, 'default'), account = await store.signIn({ kind: 'google', subject: 'link-types', label: null });
    const taproot = 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk', nested = '37TWZfPEzpM3eUNqHHL2YKhiQxEpPLiat6', now = new Date();
    const proof = (n: number, wallet: string) => ({ proof: n.toString(16).padStart(64, '0'), address: wallet, expiresAt: new Date(now.getTime() + 300_000) });
    expect([await store.bitcoinWalletLinkable(address), await store.bitcoinWalletLinkable(taproot), await store.bitcoinWalletLinkable(nested)]).toEqual([true, false, false]);
    await store.linkBitcoinWallet(account, proof(1, taproot), now);
    expect(await store.bitcoinWalletLink(account.accountId)).toEqual({ address: null });
    // Nor is the wallet it replaces left linked: Telegram and automations would go on reading the old one.
    await store.linkBitcoinWallet(account, proof(5, address), now); expect(await store.bitcoinWalletLink(account.accountId)).toEqual({ address });
    await store.linkBitcoinWallet(account, proof(6, nested), now); expect(await store.bitcoinWalletLink(account.accountId)).toEqual({ address: null });
    await migrate(t.db, chain.slice(0, 49));
    for (const [n, wallet] of [[2, taproot], [3, nested], [4, address]] as const) {
      expect(await store.bitcoinWalletLinkable(wallet)).toBe(true);
      await store.linkBitcoinWallet(account, proof(n, wallet), now);
      expect(await store.bitcoinWalletLink(account.accountId)).toEqual({ address: wallet });
    }
  } finally { await t.drop(); }
});

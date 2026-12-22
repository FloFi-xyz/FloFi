// SPDX-License-Identifier: AGPL-3.0-only
// Only the request transport and database binding are doubles. Session seals, revocation, wallet links and the deposit gate are real.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { certifiedForwardHistory, SHIPPED_MIGRATIONS, type MigrationIdentity } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness';
import { ACCOUNT_SESSION_COOKIE, sealAccountSession, type AccountSessionToken } from '../accounts/account-session';
import { createAccountStore } from '../accounts/account-store';
import { cloakExecutionGate } from '../app/cloak-execution-action';
import { currentPrivacyScope, currentPrivacyWallet } from './session';

let database: TestDatabase, cookie: string;
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: database.db, tenantId: 'default' }) }));
let host = '127.0.0.1';
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host, 'x-flofi-pathname': '/app' }),
  cookies: async () => ({ get: (name: string) => name.endsWith(ACCOUNT_SESSION_COOKIE) ? { value: cookie } : undefined }),
}));

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv('DATABASE_URL', database.url);
  vi.stubEnv('FLOFI_SESSION_SECRET', randomBytes(32).toString('hex'));
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging');
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'a'.repeat(40));
  vi.stubEnv('FLOFI_CLOAK_REVISION', 'a'.repeat(40));
});
afterAll(async () => { vi.unstubAllEnvs(); await database?.drop(); });

async function useSession(session: AccountSessionToken) {
  cookie = sealAccountSession(process.env, session, '127.0.0.1', new Date());
  const scope = await currentPrivacyScope();
  expect(scope).toBeTruthy();
  return scope!;
}

const address = 'So11111111111111111111111111111111111111112';
const external = { address, ecosystem: 'solana', origin: 'external', provider: 'phantom', providerName: 'Phantom', providerResource: null, label: 'Phantom' } as const;
const unlinked = { ok: false, code: 'CLOAK_WALLET_NOT_LINKED' };

it('keeps a verified Solana sign-in identity when the same account returns by email, excluding conflicting records', async () => {
  const store = createAccountStore(database.db, 'default');
  const solana = { kind: 'solana', subject: address, label: null } as const;
  const email = { kind: 'email', subject: 'owner@example.com', label: null } as const;
  const user = { privyUser: 'did:privy:walletowner', identities: [solana, email] };
  const first = await store.signInPrivy({ ...user, method: 'solana', login: solana });
  const scope = await useSession({ ...first, loginWallet: address });
  expect(await cloakExecutionGate(scope, address)).toEqual({ ok: true });
  await store.revokeSession(first);
  const returning = await store.signInPrivy({ ...user, method: 'email', login: email });
  expect(await useSession(returning)).toEqual(scope);
  expect(await store.wallets(returning.accountId)).toEqual([]);
  expect(await cloakExecutionGate(scope, address)).toEqual({ ok: true });
  expect(await currentPrivacyWallet(address)).toBe(true); // the RPC payer guard
  expect(await cloakExecutionGate(scope, address.replace('S', 's'))).toEqual(unlinked);

  const other = await store.signIn({ kind: 'email', subject: 'other@example.com', label: null });
  const otherScope = await useSession(other);
  expect(await cloakExecutionGate(scope, address)).toEqual({ ok: false, code: 'CLOAK_SESSION_CHANGED' });
  expect(await cloakExecutionGate(otherScope, address)).toEqual(unlinked);
  // Two independently persisted ownership records disagree. Neither account can fund a deposit.
  await store.saveWallet(other.accountId, external);
  expect(await cloakExecutionGate(otherScope, address)).toEqual(unlinked);
  await useSession(returning);
  expect(await cloakExecutionGate(scope, address)).toEqual(unlinked);
  await store.removeWallet(other.accountId, 'solana', address);
  expect(await cloakExecutionGate(scope, address)).toEqual({ ok: true });
  await store.revokeSession(returning);
  expect(await currentPrivacyWallet(address)).toBe(false);
  expect(await cloakExecutionGate(scope, address)).toEqual({ ok: false, code: 'CLOAK_UNAVAILABLE' });
});

// BUILD-FLOFI-PRODUCT-FIX-009 (P05): production stood on schema 47 while this gate asked for "the newest migration is 46", so the ghost opened a panel
// with only "Check again" for every account and wallet, and no retry could change the answer.
it('production serves private mode on every certified schema that holds its two migrations, in either order, and on no other', async () => {
  const store = createAccountStore(database.db, 'default');
  const session = await store.signIn({ kind: 'email', subject: 'schema@example.com', label: null });
  /** The whole certified history, as the platform pool requires it, up to a version; then whatever a case replaces or adds. */
  const ledger = async (flightFirst: boolean, upTo: number, ...changed: readonly MigrationIdentity[]) => {
    const rows = new Map(certifiedForwardHistory(flightFirst).filter(m => m.version <= upTo).map(m => [m.version, m]));
    for (const row of changed) rows.set(row.version, row);
    await database.db.query('DELETE FROM schema_migrations WHERE version > $1', [SHIPPED_MIGRATIONS.length]);
    for (const { version, name, sha256 } of rows.values()) await database.db.query('INSERT INTO schema_migrations (version, name, sha256) VALUES ($1, $2, $3)', [version, name, sha256]);
  };
  const journal = certifiedForwardHistory(false).find(m => m.version === 45)!;
  await database.db.query('CREATE TABLE flofi_account_privacy_records (fixture int)');
  for (const [key, value] of Object.entries({ VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main', FLOFI_CLOAK_PRODUCTION: 'enabled', FLOFI_PUBLIC_ORIGIN: 'https://flofi.xyz' })) vi.stubEnv(key, value);
  host = 'flofi.xyz';
  cookie = sealAccountSession(process.env, session, host, new Date());
  try {
    await ledger(true, 47);
    expect(await currentPrivacyScope()).toBeTruthy();
    await ledger(false, 47);
    expect(await currentPrivacyScope()).toBeTruthy();
    await ledger(false, 46);
    expect(await currentPrivacyScope()).toBeTruthy();
    // Not converged, another file under the same name, one of the two twice, or the ledger without the table: still closed.
    await ledger(false, 45);
    expect(await currentPrivacyScope()).toBeNull();
    await ledger(false, 47, { version: 46, name: 'flight_followups', sha256: 'f'.repeat(64) });
    expect(await currentPrivacyScope()).toBeNull();
    await ledger(false, 47, { ...journal, version: 46 });
    expect(await currentPrivacyScope()).toBeNull();
    // A migration this build does not certify, applied while the server already runs: closed on the next request, as the previous gate was.
    await ledger(false, 47, { version: 48, name: 'uncertified', sha256: 'a'.repeat(64) });
    expect(await currentPrivacyScope()).toBeNull();
    await ledger(false, 47);
    await database.db.query('DROP TABLE flofi_account_privacy_records');
    expect(await currentPrivacyScope()).toBeNull();
  } finally {
    host = '127.0.0.1';
    for (const [key, value] of Object.entries({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging', FLOFI_CLOAK_PRODUCTION: undefined, FLOFI_PUBLIC_ORIGIN: undefined })) vi.stubEnv(key, value);
    await database.db.query('DELETE FROM schema_migrations WHERE version > $1', [SHIPPED_MIGRATIONS.length]);
  }
});

it('honours a linked external wallet only until removal', async () => {
  const store = createAccountStore(database.db, 'default');
  const session = await store.signIn({ kind: 'email', subject: 'linked@example.com', label: null });
  const scope = await useSession(session), payer = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
  await store.saveWallet(session.accountId, { ...external, address: payer });
  expect(await cloakExecutionGate(scope, payer)).toEqual({ ok: true });
  await store.removeWallet(session.accountId, 'solana', payer);
  expect(await cloakExecutionGate(scope, payer)).toEqual(unlinked);
});

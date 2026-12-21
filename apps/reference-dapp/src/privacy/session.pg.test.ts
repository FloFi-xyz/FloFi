// SPDX-License-Identifier: AGPL-3.0-only
// Only the request transport and database binding are doubles. Session seals, revocation, wallet links and the deposit gate are real.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness';
import { ACCOUNT_SESSION_COOKIE, sealAccountSession, type AccountSessionToken } from '../accounts/account-session';
import { createAccountStore } from '../accounts/account-store';
import { cloakExecutionGate } from '../app/cloak-execution-action';
import { currentPrivacyScope, currentPrivacyWallet } from './session';

let database: TestDatabase, cookie: string;
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: database.db, tenantId: 'default' }) }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: '127.0.0.1', 'x-flofi-pathname': '/app' }),
  cookies: async () => ({ get: (name: string) => name === ACCOUNT_SESSION_COOKIE ? { value: cookie } : undefined }),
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

it('honours a linked external wallet only until removal', async () => {
  const store = createAccountStore(database.db, 'default');
  const session = await store.signIn({ kind: 'email', subject: 'linked@example.com', label: null });
  const scope = await useSession(session), payer = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
  await store.saveWallet(session.accountId, { ...external, address: payer });
  expect(await cloakExecutionGate(scope, payer)).toEqual({ ok: true });
  await store.removeWallet(session.accountId, 'solana', payer);
  expect(await cloakExecutionGate(scope, payer)).toEqual(unlinked);
});

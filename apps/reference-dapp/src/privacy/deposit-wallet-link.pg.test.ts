// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): the production defect's server path, end to end. An account signed in by email meets a Solana
// wallet it does not hold; the deposit prerequisite says so; only that wallet's own fresh Sign-In With Solana proof links it; the deposit gate
// then accepts it, and keeps accepting it after the next email sign-in. Only the request transport and the database binding are doubles:
// account sessions, wallet proofs, the account store, linking and the gate are real.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness';
import { ACCOUNT_SESSION_COOKIE, sealAccountSession, type AccountSessionToken } from '../accounts/account-session';
import { createAccountStore } from '../accounts/account-store';
import { cloakDepositWalletStatus, cloakExecutionGate } from '../app/cloak-execution-action';
import { linkSolanaDepositWallet, privateReauthEmail, privySignIn } from '../app/account-action';
import { issueWalletChallenge, SOLANA_SESSION_COOKIE, verifySolanaSignIn, solanaChallengeMessage } from '../server/wallet-session';
import { currentPrivacyScope } from './session';

let database: TestDatabase, cookie = '', solanaCookie: string | undefined;
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: database.db, tenantId: 'default' }) }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: '127.0.0.1', 'x-flofi-pathname': '/app' }),
  cookies: async () => ({
    get: (name: string) => name === ACCOUNT_SESSION_COOKIE ? { value: cookie } : name === SOLANA_SESSION_COOKIE && solanaCookie ? { value: solanaCookie } : undefined,
    set: () => undefined }),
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
beforeEach(() => { solanaCookie = undefined; });

async function useSession(session: AccountSessionToken) {
  cookie = sealAccountSession(process.env, session, '127.0.0.1', new Date());
  const scope = await currentPrivacyScope();
  expect(scope).toBeTruthy();
  return scope!;
}
/** This browser's ownership proof of `wallet`: the server's own challenge, signed by that wallet's key (a message, never a transaction). */
function prove(wallet: ReturnType<typeof createMockedSolanaWallet>) {
  const now = new Date(), domain = '127.0.0.1', uri = 'http://127.0.0.1';
  const { token } = issueWalletChallenge(process.env, { domain, uri, now });
  const message = solanaChallengeMessage(process.env, { challengeToken: token, domain, uri, address: wallet.owner, now });
  const signature = Buffer.from(wallet.signMessage(new TextEncoder().encode(message))).toString('base64');
  solanaCookie = verifySolanaSignIn(process.env, { challengeToken: token, domain, uri, address: wallet.owner, signature, now }).token;
}
const unlinked = { ok: false, code: 'CLOAK_WALLET_NOT_LINKED' };

it('links the email account\'s new Solana wallet only by that wallet\'s fresh proof; the gate then accepts it across sign-ins', async () => {
  const store = createAccountStore(database.db, 'default');
  const session = await store.signIn({ kind: 'email', subject: 'depositor@example.com', label: null });
  const scope = await useSession(session), wallet = createMockedSolanaWallet(), other = createMockedSolanaWallet();
  // Connected and unlocked in a browser says nothing about the account: the production refusal, and the prerequisite that now precedes it.
  expect(await cloakExecutionGate(scope, wallet.owner)).toEqual(unlinked);
  expect(await cloakDepositWalletStatus(scope, wallet.owner)).toBe('VERIFY');
  // No proof in this browser, or a proof of another wallet (switched during verification): nothing is linked.
  expect(await linkSolanaDepositWallet(scope, wallet.owner, 'MetaMask', 'MetaMask')).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
  prove(other);
  expect(await linkSolanaDepositWallet(scope, wallet.owner, 'MetaMask', 'MetaMask')).toEqual({ ok: false, code: 'WALLET_PROOF_OTHER_WALLET' });
  expect(await store.walletAddresses(session.accountId)).toEqual([]);
  // The wallet's own proof saves it as an external wallet of this account (public metadata, never exportable). It does not become a sign-in
  // identity: it is no way into the account, and removing it removes it.
  prove(wallet);
  expect(await linkSolanaDepositWallet(scope, wallet.owner, 'MetaMask', 'MetaMask')).toEqual({ ok: true, value: null });
  expect(await store.walletAddresses(session.accountId)).toEqual([{ namespace: 'solana', address: wallet.owner }]);
  expect((await store.wallets(session.accountId)).map(item => [item.address, item.origin, item.providerName])).toEqual([[wallet.owner, 'external', 'MetaMask']]);
  expect((await database.db.query('SELECT kind FROM flofi_account_identities WHERE subject=$1', [wallet.owner])).rows).toEqual([]);
  // Linking again is idempotent.
  expect(await linkSolanaDepositWallet(scope, wallet.owner, 'MetaMask', 'MetaMask')).toEqual({ ok: true, value: null });
  expect(await cloakDepositWalletStatus(scope, wallet.owner)).toBe('LINKED');
  expect(await cloakExecutionGate(scope, wallet.owner)).toEqual({ ok: true });
  // A later email sign-in, with no wallet proof in the browser any more: still the same account, still linked, no new proof needed.
  await store.revokeSession(session);
  solanaCookie = undefined;
  const returning = await store.signIn({ kind: 'email', subject: 'depositor@example.com', label: null });
  expect(returning.accountId).toBe(session.accountId);
  await useSession(returning);
  expect(await cloakDepositWalletStatus(scope, wallet.owner)).toBe('LINKED');
  expect(await cloakExecutionGate(scope, wallet.owner)).toEqual({ ok: true });
  // The other wallet was never linked by its proof for a different expected address.
  expect(await cloakExecutionGate(scope, other.owner)).toEqual(unlinked);
  // Removed from the account's wallets: the gate refuses it again, and nothing of it is left behind.
  await store.removeWallet(returning.accountId, 'solana', wallet.owner);
  expect(await store.walletAddresses(returning.accountId)).toEqual([]);
  expect(await cloakExecutionGate(scope, wallet.owner)).toEqual(unlinked);
  expect(await cloakDepositWalletStatus(scope, wallet.owner)).toBe('VERIFY');
});

it('links only to the account the deposit was checked for, and only with a proof made during this sign-in', async () => {
  const store = createAccountStore(database.db, 'default'), wallet = createMockedSolanaWallet();
  const first = await store.signIn({ kind: 'email', subject: 'first@example.com', label: null });
  const scope = await useSession(first);
  expect(await cloakDepositWalletStatus(scope, wallet.owner)).toBe('VERIFY');
  // The wallet is proven while this account is signed in; then another account signs in in this browser (another tab).
  prove(wallet);
  const second = await store.signIn({ kind: 'email', subject: 'second@example.com', label: null }, new Date(Date.now() + 2_000));
  await useSession(second);
  // The deposit was checked for the first account: the link never reaches the second one.
  expect(await linkSolanaDepositWallet(scope, wallet.owner, 'Phantom', 'Phantom')).toEqual({ ok: false, code: 'CLOAK_SESSION_CHANGED' });
  // Even for the second account's own scope, the proof predates its sign-in: stale, nothing linked.
  const secondScope = await currentPrivacyScope();
  expect(await linkSolanaDepositWallet(secondScope!, wallet.owner, 'Phantom', 'Phantom')).toEqual({ ok: false, code: 'WALLET_PROOF_STALE' });
  expect(await store.walletAddresses(first.accountId)).toEqual([]);
  expect(await store.walletAddresses(second.accountId)).toEqual([]);
  // A saved FloFi Wallet of the account is never relinked as an external wallet.
  const managed = createMockedSolanaWallet();
  await store.saveWallet(first.accountId, { address: managed.owner, ecosystem: 'solana', origin: 'generated', provider: 'privy', providerName: 'FloFi Wallet', providerResource: null, label: 'FloFi Wallet' });
  await useSession(first);
  prove(managed);
  expect(await linkSolanaDepositWallet(scope, managed.owner, 'Phantom', 'Phantom')).toEqual({ ok: true, value: null });
  expect((await store.wallets(first.accountId)).map(item => [item.address, item.origin])).toEqual([[managed.owner, 'generated']]);
});

it('never takes a wallet another account holds, needs a recent sign-in, and never answers for another session', async () => {
  const store = createAccountStore(database.db, 'default'), wallet = createMockedSolanaWallet();
  const holder = await store.signIn({ kind: 'email', subject: 'holder@example.com', label: null });
  await store.linkIdentity(holder.accountId, { kind: 'solana', subject: wallet.owner, label: null });
  const session = await store.signIn({ kind: 'email', subject: 'visitor@example.com', label: null });
  const scope = await useSession(session);
  // Before the wallet's own proof, nothing says another account holds it.
  expect(await cloakDepositWalletStatus(scope, wallet.owner)).toBe('VERIFY');
  prove(wallet);
  expect(await linkSolanaDepositWallet(scope, wallet.owner, 'Phantom', 'Phantom')).toEqual({ ok: false, code: 'ACCOUNT_IDENTITY_LINKED_ELSEWHERE' });
  expect(await store.walletAddresses(session.accountId)).toEqual([]);
  expect(await store.walletAddresses(holder.accountId)).toEqual([{ namespace: 'solana', address: wallet.owner }]);
  expect(await cloakExecutionGate(scope, wallet.owner)).toEqual(unlinked);
  // A saved wallet of another account is refused the same way, before any identity is written.
  const saved = createMockedSolanaWallet();
  await store.saveWallet(holder.accountId, { address: saved.owner, ecosystem: 'solana', origin: 'external', provider: 'phantom', providerName: 'Phantom', providerResource: null, label: 'Phantom' });
  prove(saved);
  expect(await linkSolanaDepositWallet(scope, saved.owner, 'Phantom', 'Phantom')).toEqual({ ok: false, code: 'ACCOUNT_WALLET_LINKED_ELSEWHERE' });
  expect(await store.walletAddresses(session.accountId)).toEqual([]);
  // A sign-in older than the account's step-up window: confirm the account first; linking is refused until then.
  const fresh = createMockedSolanaWallet();
  await useSession(await store.signIn({ kind: 'email', subject: 'visitor@example.com', label: null }, new Date(Date.now() - 3_600_000)));
  expect(await cloakDepositWalletStatus(scope, fresh.owner)).toBe('CONFIRM_ACCOUNT');
  expect(await privateReauthEmail(scope)).toEqual({ ok: true, value: 'visitor@example.com' });
  prove(fresh);
  expect(await linkSolanaDepositWallet(scope, fresh.owner, 'Phantom', 'Phantom')).toEqual({ ok: false, code: 'ACCOUNT_REAUTHENTICATION_REQUIRED' });
  expect(await store.walletAddresses(session.accountId)).toEqual([]);
  // Another account's session, or no session at all: never an answer about this account.
  const other = await store.signIn({ kind: 'email', subject: 'someone@example.com', label: null });
  await useSession(other);
  expect(await cloakDepositWalletStatus(scope, fresh.owner)).toBe('SESSION_CHANGED');
  expect(await privateReauthEmail(scope)).toEqual({ ok: false, code: 'CLOAK_SESSION_CHANGED' });
  expect(await privySignIn('', '/app', { mode: 'reauth', privateScope: scope })).toEqual({ ok: false, code: 'CLOAK_SESSION_CHANGED' });
  expect(await store.verifySession(other)).toBe(true);
  expect(await store.walletAddresses(other.accountId)).toEqual([]);
  await store.revokeSession(other);
  expect(await privySignIn('', '/app', { mode: 'reauth', privateScope: scope })).toEqual({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' });
  // BUILD-FLOFI-PRODUCT-FIX-009 (P05): a session that ended says so (signing in is the step), never "unavailable", which a retry cannot change.
  expect(await cloakDepositWalletStatus(scope, fresh.owner)).toBe('SIGNED_OUT');
  await useSession(session);
  expect(await cloakDepositWalletStatus(scope, 'not an address')).toBe('UNAVAILABLE');
  vi.stubEnv('FLOFI_CLOAK_REVISION', '');
  expect(await cloakDepositWalletStatus(scope, fresh.owner)).toBe('UNAVAILABLE');
  vi.stubEnv('FLOFI_CLOAK_REVISION', 'a'.repeat(40));
});

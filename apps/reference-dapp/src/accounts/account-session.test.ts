// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { freshlyAuthenticated, newBitcoinWalletChallenge, newOidcFlow, readAccountSession, readBitcoinWalletChallenge, readBitcoinWalletSession,
  readEmailFlow, readOidcFlow, safeReturnPath, sealAccountSession, sealBitcoinWalletSession, sealEmailFlow, sealOidcFlow, type AccountSessionToken } from './account-session';

const env = { FLOFI_SESSION_SECRET: 'k'.repeat(40) }, other = { FLOFI_SESSION_SECRET: 'z'.repeat(40) };
const now = new Date('2026-10-31T12:00:00.000Z'), at = Math.floor(now.getTime() / 1000);
const session: AccountSessionToken = { accountId: 'acct_' + 'a'.repeat(32), sessionId: 'b'.repeat(32), method: 'google', authenticatedAt: at, expiresAt: at + 3600 };
const key = '02' + 'c'.repeat(64);

it('binds a Bitcoin ownership proof to its account, browser session, host and expiry', () => {
  const domain = 'flofi.xyz', address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const { challenge, message } = newBitcoinWalletChallenge(env, session, domain, address, now);
  const wallet = { address, wallet: 'XVERSE' as const, publicKey: null }, cookie = sealBitcoinWalletSession(env, session, domain, wallet);
  expect(readBitcoinWalletChallenge(env, session, domain, challenge, now)).toMatchObject({ address, message, proof: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(readBitcoinWalletSession(env, session, domain, cookie, now)).toEqual(wallet);
  expect(readBitcoinWalletSession(env, session, domain, challenge, now)).toBeNull();
  expect(readBitcoinWalletChallenge(env, session, domain, cookie, now)).toBeNull();
  for (const [principal, host] of [[{ ...session, sessionId: 'c'.repeat(32) }, domain],
    [{ ...session, accountId: 'acct_' + 'f'.repeat(32) }, domain], [session, 'preview.flofi.xyz']] as const) {
    expect(readBitcoinWalletChallenge(env, principal, host, challenge, now)).toBeNull();
    expect(readBitcoinWalletSession(env, principal, host, cookie, now)).toBeNull();
  }
  expect(readBitcoinWalletChallenge(env, session, domain, challenge, new Date(now.getTime() + 300_001))).toBeNull();
  expect(readBitcoinWalletSession(env, session, domain, cookie, new Date(now.getTime() + 3_600_001))).toBeNull();
});

describe('sealed account session cookie', () => {
  it('round-trips only for the same key, host and lifetime', () => {
    const token = sealAccountSession(env, session, 'flofi.xyz', now);
    expect(readAccountSession(env, token, now, 'flofi.xyz')).toEqual(session);
    expect(readAccountSession(other, token, now, 'flofi.xyz')).toBeNull();
    expect(readAccountSession(env, token, now, 'preview.flofi.xyz')).toBeNull();
    expect(readAccountSession(env, token, new Date((at + 3601) * 1000), 'flofi.xyz')).toBeNull();
    const [kind, body, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), a: 'acct_' + 'f'.repeat(32) })).toString('base64url');
    expect(readAccountSession(env, `${kind}.${forged}.${mac}`, now, 'flofi.xyz')).toBeNull();
    expect(readAccountSession(env, undefined, now, 'flofi.xyz')).toBeNull();
  });
  it('carries only the session claims: no provider key, token or secret', () => {
    const token = sealAccountSession(env, { ...session, managedKey: key, managedUntil: at + 600 } as typeof session, 'flofi.xyz', now);
    expect(readAccountSession(env, token, now, 'flofi.xyz')).toEqual(session);
    expect(Buffer.from(token.split('.')[1]!, 'base64url').toString()).not.toMatch(/token|secret|private|seed|mnemonic|"k"/i);
  });
  it('refuses to seal malformed sessions and requires a recent sign-in for sensitive actions', () => {
    expect(() => sealAccountSession(env, { ...session, accountId: 'acct_x' }, 'flofi.xyz', now)).toThrow('ACCOUNT_SESSION_INVALID');
    expect(freshlyAuthenticated(session, new Date((at + 600) * 1000))).toBe(true);
    expect(freshlyAuthenticated(session, new Date((at + 601) * 1000))).toBe(false);
  });
});

describe('sign-in flow cookies', () => {
  it('binds the OIDC nonce to the browser session key, or to a random value', () => {
    const bound = newOidcFlow('google', key, 'sign-in', '/app');
    expect(bound.nonce).toBe(createHash('sha256').update(key).digest('hex'));
    expect(bound.linkSession).toBeNull();
    const plain = newOidcFlow('apple', null, 'sign-in', '/app');
    expect(plain.nonce).not.toBe(newOidcFlow('apple', null, 'sign-in', '/app').nonce);
    expect(() => newOidcFlow('google', 'not-a-key', 'sign-in', '/app')).toThrow('ACCOUNT_SESSION_KEY_INVALID');
    const token = sealOidcFlow(env, bound, 'flofi.xyz', now);
    expect(readOidcFlow(env, token, now, 'flofi.xyz')).toEqual(bound);
    expect(readOidcFlow(env, token, new Date(now.getTime() + 601_000), 'flofi.xyz')).toBeNull();
    // A flow cookie is never read as an account session, or the reverse.
    expect(readAccountSession(env, token, now, 'flofi.xyz')).toBeNull();
    expect(readOidcFlow(env, sealAccountSession(env, session, 'flofi.xyz', now), now, 'flofi.xyz')).toBeNull();
  });
  it('keeps only the challenge id in the email cookie: no address, provider id or code', () => {
    const token = sealEmailFlow(env, { challengeId: 'c'.repeat(32), intent: 'sign-in', returnTo: '/app' }, 'flofi.xyz', now);
    expect(readEmailFlow(env, token, now, 'flofi.xyz')).toEqual({ challengeId: 'c'.repeat(32), intent: 'sign-in', returnTo: '/app' });
    expect(Object.keys(JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString())).sort()).toEqual(['c', 'd', 'e', 'r', 'u']);
    expect(() => sealEmailFlow(env, { challengeId: 'x', intent: 'sign-in', returnTo: '/app' }, 'flofi.xyz', now)).toThrow('EMAIL_CHALLENGE_INVALID');
  });
  it('carries a link session only for link flows', () => {
    const linked = newOidcFlow('apple', key, 'link', '/app/credentials', session), plain = newOidcFlow('apple', key, 'sign-in', '/app', session);
    expect(readOidcFlow(env, sealOidcFlow(env, linked, 'flofi.xyz', now), now, 'flofi.xyz')?.linkSession).toEqual(session);
    expect(readOidcFlow(env, sealOidcFlow(env, plain, 'flofi.xyz', now), now, 'flofi.xyz')?.linkSession).toBeNull();
  });
  it('only returns to FloFi app paths (no open redirect)', () => {
    expect(['/app', '/app/credentials', '/onboarding/wallets', '/app?x=1', '/board', '/board?board=1'].map(safeReturnPath))
      .toEqual(['/app', '/app/credentials', '/onboarding/wallets', '/app?x=1', '/board', '/board?board=1']);
    expect(['https://evil.example', '//evil.example', '/\\evil', '/docs', '/application', 'javascript:alert(1)', null, '/boarding', '//board', '/board\\x']
      .map(safeReturnPath)).toEqual(Array(10).fill('/app'));
    // Dot and empty segments would resolve elsewhere (`/board/../..//evil.example` is `//evil.example` as a path): refused.
    expect(['/board/../..//evil.example', '/app/..', '/app/../docs', '/board/./x', '/board/%2e%2e/%2E%2E/x', '/app//x', '/board/.']
      .map(safeReturnPath)).toEqual(Array(7).fill('/app'));
    expect(['/app/x.y', '/board?next=a.b', '/app/v1.2/x'].map(safeReturnPath)).toEqual(['/app/x.y', '/board?next=a.b', '/app/v1.2/x']);
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): returns to /approve and /connections as exact values only, through every way a sign-in carries its return', () => {
    for (const page of ['/approve', '/connections']) {
      expect(safeReturnPath(page)).toBe(page);
      // Nothing under them, no query, no fragment, no look-alike, no other origin and no encoded spelling.
      const refused = [`${page}/x`, `${page}/`, `${page}?x=1`, `${page}?`, `${page}#x`, `${page}#flofi_hs_${'A'.repeat(43)}`, `${page}d`, `/${page}`, `${page}/..`, `/x/..${page}`, `/.${page}`,
        `/mcp${page}`, `${page} `, ` ${page}`, `${page}\n`, page.toUpperCase(), page.slice(1), `https://evil.example${page}`, `//evil.example${page}`, `/\\evil.example${page}`,
        encodeURIComponent(page), `/%${page.charCodeAt(1).toString(16)}${page.slice(2)}`, `${page}%2Fx`, `${page}%3Fx=1`, `${page}%23x`, `${page}%00`, `/%2F${page.slice(1)}`, `/%2e${page}`, [page], { toString: () => page }];
      expect(refused.map(safeReturnPath)).toEqual(refused.map(() => '/app'));
      const oidc = newOidcFlow('google', null, 'sign-in', page);
      expect(readOidcFlow(env, sealOidcFlow(env, oidc, 'flofi.xyz', now), now, 'flofi.xyz')?.returnTo).toBe(page);
      const email = (returnTo: string) => readEmailFlow(env, sealEmailFlow(env, { challengeId: 'c'.repeat(32), intent: 'sign-in', returnTo }, 'flofi.xyz', now), now, 'flofi.xyz')?.returnTo;
      expect([email(page), email(`${page}?x=1`)]).toEqual([page, '/app']);
    }
  });
});

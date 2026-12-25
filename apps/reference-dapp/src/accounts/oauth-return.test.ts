// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P01). Privy accepts only the exact address registered for the app as an OAuth return ("Redirect URL is not allowed" otherwise: a query is another
 * address). The SDK sends the page's whole address unless told otherwise, so Google failed at once on `/login?move=1`, `/login?returnTo=…` and Sign-in methods. Every OAuth start now
 * returns to `/login` alone, and what the page was doing is kept in this tab until then.
 */
import { describe, expect, it } from 'vitest';
import { floFiPrivyConfig } from './privy-client';
import { keepSignIn, LINK_PAGE, linkReturnAddress, oauthReturnUrl, takeSignIn } from './oauth-return';

const NOW = Date.parse('2026-12-24T19:53:00.000Z'), OAUTH = 'privy_oauth_code=c0de&privy_oauth_state=st4te&privy_oauth_provider=google';
const tab = () => { const held = new Map<string, string>(); return { getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => { held.set(key, value); }, removeItem: (key: string) => { held.delete(key); }, held }; };

describe('one registered return address for every OAuth start', () => {
  it('is the sign-in page with no query, and Privy is told so', () => {
    expect(oauthReturnUrl('https://flofi.xyz')).toBe('https://flofi.xyz/login');
    expect(floFiPrivyConfig({ apple: false }, 'https://flofi.xyz').customOAuthRedirectUrl).toBe('https://flofi.xyz/login');
    // Rendered on the server there is no page to return to: nothing is claimed.
    expect(floFiPrivyConfig({ apple: false })).not.toHaveProperty('customOAuthRedirectUrl');
  });
});

describe('what the sign-in page was doing survives the round trip to Google', () => {
  it.each([['?move=1', 'move', '/app'], ['?returnTo=%2Fapp%2Fcredentials', null, '/app/credentials'], ['?reauth=1&privateAccess=1', 'reauth', '/app'], ['', null, '/app']] as const)('%s', (search, mode, returnTo) => {
    const storage = tab(); keepSignIn(storage, { search, mode, returnTo }, NOW);
    expect(takeSignIn(storage, `?${OAUTH}`, NOW + 60_000)).toEqual({ search: `?${[search.slice(1), OAUTH].filter(Boolean).join('&')}`, mode, returnTo });
    // Read once: a later return never resumes it.
    expect(takeSignIn(storage, `?${OAUTH}`, NOW + 60_000)).toBeNull();
  });
  it('an earlier error or an earlier return is not kept, and the provider\'s own answer always wins', () => {
    const storage = tab(); keepSignIn(storage, { search: '?move=1&error=PRIVY_USER_CANCELLED&privy_oauth_code=old', mode: 'move', returnTo: '/app' }, NOW);
    expect(takeSignIn(storage, `?${OAUTH}`, NOW)).toMatchObject({ search: `?move=1&${OAUTH}` });
    keepSignIn(storage, { search: '?move=1', mode: 'move', returnTo: '/app' }, NOW); expect((takeSignIn(storage, `?${OAUTH}`, NOW) as { search: string }).search).toBe(`?move=1&${OAUTH}`);
  });
  it('is lost, never an ordinary sign-in, once it is older than the move it may belong to, or when it is not what this page wrote', () => {
    const storage = tab(); keepSignIn(storage, { search: '?move=1', mode: 'move', returnTo: '/app' }, NOW);
    expect(takeSignIn(storage, `?${OAUTH}`, NOW + 15 * 60_000 + 1)).toBe('LOST');
    for (const bad of ['{', 'null', '{"search":7}', JSON.stringify({ search: '?move=1', mode: 'admin', returnTo: '/app', at: NOW }), JSON.stringify({ search: '', mode: null, returnTo: 'https://elsewhere.example', at: NOW }),
      JSON.stringify({ search: '', mode: null, returnTo: '//elsewhere.example', at: NOW })]) {
      storage.setItem('flofi.sign-in-return', bad); expect(takeSignIn(storage, `?${OAUTH}`, NOW), bad).toBe('LOST');
    }
  });
  it('a sign-in that could not be kept is not started: the return would forget what it was for', () => {
    const full = { ...tab(), setItem: () => { throw new Error('QuotaExceededError'); } };
    expect(() => keepSignIn(full, { search: '?move=1', mode: 'move', returnTo: '/app' }, NOW)).toThrow('PRIVY_UNAVAILABLE');
  });
});

describe('a link that started in Sign-in methods goes back there', () => {
  it('with the provider\'s answer and nothing else, only while a link is waiting for it', () => {
    expect(linkReturnAddress(`?${OAUTH}&returnTo=%2Fapp&x=1`, true)).toBe(`${LINK_PAGE}?${OAUTH}`);
    expect(linkReturnAddress(`?${OAUTH}`, false)).toBeNull(); expect(linkReturnAddress('?returnTo=%2Fapp', true)).toBeNull();
  });
});

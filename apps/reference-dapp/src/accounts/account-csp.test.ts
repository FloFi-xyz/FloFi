// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTH-WALLETS-001 / BUILD-FLOFI-PRIVY-UX-001: the sign-in and wallet onboarding policy is strict, scoped to those pages and fails
// closed; beyond FloFi it allows only Privy's own origins (src/accounts/privy-hosts.ts).
import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_PAGE_PATHS, accountPagePolicy, cspNonce, isAccountPage, isProductPage, productPagePolicy } from './account-csp';
import { config } from '../proxy';
import { proxy } from '../proxy';
import { NextRequest } from 'next/server';

const directives = (policy: string) => new Map(policy.split('; ').map(entry => { const [name, ...values] = entry.split(' '); return [name, values.join(' ')]; }));

describe('account page Content Security Policy', () => {
  it('runs only nonce-bearing scripts and what they load, talks only to FloFi and Privy and is never framed', () => {
    const nonce = cspNonce(), policy = directives(accountPagePolicy(nonce));
    // 'unsafe-eval' is for the shared Ajv validators' code generation (account-csp.ts); no inline script, other host, scheme or
    // 'strict-dynamic' is allowed: a script inserted at runtime must still come from FloFi itself.
    expect(policy.get('script-src')).toBe(`'self' 'nonce-${nonce}' 'unsafe-eval'`);
    expect(policy.get('script-src-attr')).toBe("'none'");
    expect(policy.get('script-src')).not.toMatch(/unsafe-inline|unsafe-hashes|\*|https?:|data:|blob:/);
    expect(policy.get('default-src')).toBe("'self'");
    expect(policy.get('connect-src')).toBe("'self' https://auth.privy.io https://*.rpc.privy.systems wss://*.rpc.privy.systems https://rpc.mainnet.chain.robinhood.com wss://www.walletlink.org");
    expect(policy.get('connect-src')).not.toMatch(/walletconnect|turnkey|\*\.privy\.io|https:(?:\s|$)/);
    expect(policy.get('object-src')).toBe("'none'");
    expect(policy.get('base-uri')).toBe("'none'");
    expect(policy.get('form-action')).toBe("'self'");
    expect(policy.get('frame-ancestors')).toBe("'none'");
    expect(policy.get('worker-src')).toBe("'self'");
    expect(policy.get('img-src')).toBe("'self' data: blob: https://auth.privy.io");
  });

  it('frames only Privy’s isolated wallet frame and, when the owner enables it, Privy’s bot check — never FloFi Wallet or anything else', () => {
    const policy = directives(accountPagePolicy(cspNonce()));
    expect(policy.get('frame-src')).toBe('https://auth.privy.io https://challenges.cloudflare.com https://hcaptcha.com https://*.hcaptcha.com');
    expect(policy.get('child-src')).toBe(policy.get('frame-src'));
  });
  it('uses a fresh 128-bit nonce per request and refuses a malformed one', () => {
    const nonces = new Set(Array.from({ length: 64 }, cspNonce));
    expect(nonces.size).toBe(64);
    for (const nonce of nonces) expect(Buffer.from(nonce, 'base64')).toHaveLength(16);
    for (const bad of ['', 'abc', "x' 'unsafe-inline", `${cspNonce()}; script-src *`]) expect(() => accountPagePolicy(bad)).toThrow('CSP_NONCE_INVALID');
  });

  it('applies to sign-in and wallet onboarding only', () => {
    for (const path of ['/login', '/onboarding', '/onboarding/wallets']) expect(isAccountPage(path)).toBe(true);
    for (const path of ['/', '/app', '/app/credentials', '/approve', '/mcp/approve', '/loginx', '/onboardingx', '/docs']) expect(isAccountPage(path)).toBe(false);
    expect(ACCOUNT_PAGE_PATHS).toEqual(['/login', '/onboarding', '/onboarding/:path*', '/account/sign-in-methods']);
    // The proxy sees every request except Next.js's immutable build output, so the wallet host can refuse everything else (wallet-origin.test.ts).
    expect(config.matcher).toEqual(['/((?!_next/static|_next/image).*)']);
  });
});

describe('product page Content Security Policy (BUILD-FLOFI-PRIVY-UX-001: every product page hosts the Privy signer)', () => {
  it('protects the whole product origin, including public, admin and unknown/error paths', () => {
    for (const path of ['/', '/docs', '/privacy', '/admin', '/admin/login', '/admin/access', '/unknown-page', '/favicon.ico']) {
      const response = proxy(new NextRequest(`https://flofi.xyz${path}`, { headers: { host: 'flofi.xyz', 'x-flofi-pathname': '/mcp/approve' } }));
      const policy = directives(response.headers.get('content-security-policy')!);
      // BUILD-FLOFI-SECURITY-HARDENING-001: the Admin console runs without 'unsafe-eval' (no workflow validators there).
      expect(policy.get('script-src'), path).toMatch(path.startsWith('/admin') ? /^'self' 'nonce-[A-Za-z0-9+/]{22}=='$/ : /^'self' 'nonce-[A-Za-z0-9+/]{22}==' 'unsafe-eval'$/);
      expect(policy.get('form-action'), path).toBe("'self'");
      expect(policy.get('script-src-attr'), path).toBe("'none'");
      expect(policy.get('base-uri'), path).toBe("'none'");
      expect(policy.get('frame-ancestors'), path).toBe("'none'");
      expect(response.headers.get('x-middleware-request-content-security-policy'), path).toBe(response.headers.get('content-security-policy'));
      expect(response.headers.get('x-middleware-request-x-flofi-pathname'), path).toBe(path);
    }
    // OAuth loopback landing stays without a nonce script policy so the embedded MCP e2e host can setContent its fixture.
    const callback = proxy(new NextRequest('https://flofi.xyz/mcp-e2e-callback', { headers: { host: 'flofi.xyz' } }));
    expect(callback.headers.get('content-security-policy')).toBeNull();
  });
  it('runs only FloFi’s own scripts, talks only to FloFi and Privy, and keeps each page’s framing rule', () => {
    const nonce = cspNonce(), workspace = directives(productPagePolicy(nonce, { frameAncestors: null }, {}));
    expect(workspace.get('script-src')).toBe(`'self' 'nonce-${nonce}' 'unsafe-eval'`);
    expect(workspace.get('script-src-attr')).toBe("'none'");
    expect(workspace.get('object-src')).toBe("'none'");
    expect(workspace.get('base-uri')).toBe("'none'");
    expect(workspace.get('connect-src')).toBe("'self' https://auth.privy.io https://*.rpc.privy.systems wss://*.rpc.privy.systems https://rpc.mainnet.chain.robinhood.com wss://www.walletlink.org");
    expect(workspace.has('frame-ancestors')).toBe(false);
    // No payment SDK, analytics or other third party: Mercado Pago runs only on the card origin (src/server/card-origin.ts).
    expect(productPagePolicy(nonce, { frameAncestors: null }, {})).not.toMatch(/mercadopago|strict-dynamic|unsafe-inline/);
    expect(directives(productPagePolicy(nonce, { frameAncestors: "'none'" }, {})).get('frame-ancestors')).toBe("'none'");
    expect(() => productPagePolicy("x' 'unsafe-inline", { frameAncestors: null }, {})).toThrow('CSP_NONCE_INVALID');
  });
  it('allows Privy’s bot-protection loader only on /login and only when the deployment declares it', () => {
    const nonce = cspNonce();
    expect(directives(accountPagePolicy(nonce, { FLOFI_PRIVY_BOT_PROTECTION: 'turnstile' }, { signIn: true })).get('script-src'))
      .toBe(`'self' 'nonce-${nonce}' 'unsafe-eval' https://challenges.cloudflare.com`);
    // Never on the private-key import screen (or any other onboarding page) or the product.
    expect(directives(accountPagePolicy(nonce, { FLOFI_PRIVY_BOT_PROTECTION: 'turnstile' })).get('script-src')).toBe(`'self' 'nonce-${nonce}' 'unsafe-eval'`);
    expect(directives(productPagePolicy(nonce, { frameAncestors: null }, { FLOFI_PRIVY_BOT_PROTECTION: 'turnstile' })).get('script-src')).toBe(`'self' 'nonce-${nonce}' 'unsafe-eval'`);
    const hcaptcha = directives(accountPagePolicy(nonce, { FLOFI_PRIVY_BOT_PROTECTION: 'hcaptcha' }, { signIn: true }));
    expect(hcaptcha.get('script-src')).toBe(`'self' 'nonce-${nonce}' 'unsafe-eval' https://hcaptcha.com https://*.hcaptcha.com`);
    expect(hcaptcha.get('connect-src')).toMatch(/https:\/\/hcaptcha\.com https:\/\/\*\.hcaptcha\.com$/);
    for (const value of ['yes', 'recaptcha', '']) expect(directives(accountPagePolicy(nonce, { FLOFI_PRIVY_BOT_PROTECTION: value }, { signIn: true })).get('script-src')).toBe(`'self' 'nonce-${nonce}' 'unsafe-eval'`);
  });
  it('BUILD-FLOFI-SECURITY-HARDENING-001: forms stay on FloFi everywhere; the Admin console runs without eval; hCaptcha styles only on /login', () => {
    const nonce = cspNonce();
    for (const policy of [productPagePolicy(nonce, { frameAncestors: null }, {}), productPagePolicy(nonce, { frameAncestors: "'none'", evaluation: false }, {}),
      accountPagePolicy(nonce, {}), accountPagePolicy(nonce, {}, { signIn: true })]) expect(directives(policy).get('form-action')).toBe("'self'");
    expect(directives(productPagePolicy(nonce, { frameAncestors: "'none'", evaluation: false }, {})).get('script-src')).toBe(`'self' 'nonce-${nonce}'`);
    for (const path of ['/admin', '/admin/login', '/admin/finops/report']) {
      const policy = directives(proxy(new NextRequest(`https://flofi.xyz${path}`, { headers: { host: 'flofi.xyz' } })).headers.get('content-security-policy') ?? '');
      expect(policy.get('script-src'), path).toBe(policy.get('script-src')!.replace(" 'unsafe-eval'", ''));
      expect(policy.get('script-src'), path).toMatch(/^'self' 'nonce-[A-Za-z0-9+/]{22}=='$/);
      expect(policy.get('frame-ancestors'), path).toBe("'none'");
    }
    // The OAuth consent form sends its own CSP. Machine routes retain the generic proxy headers.
    const policyFor = (path: string) => proxy(new NextRequest(`https://flofi.xyz${path}`, { headers: { host: 'flofi.xyz' } })).headers.get('content-security-policy');
    expect(policyFor('/oauth/authorize')).toBeNull();
    for (const path of ['/oauth/token', '/oauth/register', '/oauth/revoke']) expect(policyFor(path), path).toContain("form-action 'self'");
    // Pages that can navigate client-side into the workspace keep the validators' eval.
    for (const path of ['/', '/docs', '/app', '/developers/console'])
      expect(proxy(new NextRequest(`https://flofi.xyz${path}`, { headers: { host: 'flofi.xyz' } })).headers.get('content-security-policy'), path).toContain("'unsafe-eval'");
    expect(directives(accountPagePolicy(nonce, { FLOFI_PRIVY_BOT_PROTECTION: 'hcaptcha' }, { signIn: true })).get('style-src'))
      .toBe("'self' 'unsafe-inline' https://hcaptcha.com https://*.hcaptcha.com");
    expect(directives(accountPagePolicy(nonce, { FLOFI_PRIVY_BOT_PROTECTION: 'hcaptcha' })).get('style-src')).toBe("'self' 'unsafe-inline'");
    expect(directives(accountPagePolicy(nonce, { FLOFI_PRIVY_BOT_PROTECTION: 'turnstile' }, { signIn: true })).get('style-src')).toBe("'self' 'unsafe-inline'");
  });
  it('APPV2: every /app page is V2, never framed, and keeps the headers of Credentials (My account, key export, connections)', async () => {
    const answer = (path: string) => proxy(new NextRequest(`https://flofi.xyz${path}`, { headers: { host: 'flofi.xyz' } }));
    const frame = (path: string) => directives(answer(path).headers.get('content-security-policy') ?? '').get('frame-ancestors');
    for (const path of ['/app', '/app/credentials', '/connections', '/approve', '/app/agents', '/app/workflows', '/app/dashboard', '/app/dashboard/runs/x', '/app/privacy'])
      expect(frame(path), path).toBe("'none'");
    // V2 is drawn by /app's own pages: no rewrite, and the pathname the server trusts is the browser's.
    for (const path of ['/app', '/app/workflows']) {
      expect(answer(path).headers.get('x-middleware-rewrite'), path).toBeNull();
      expect(answer(path).headers.get('x-middleware-request-x-flofi-pathname'), path).toBe(path);
    }
    const { default: nextConfig } = await import('../../next.config');
    const rules = await nextConfig.headers!();
    const headersOf = (source: string) => Object.fromEntries((rules.find(rule => rule.source === source)?.headers ?? []).map(header => [header.key, header.value]));
    for (const source of ['/app', '/app/:path+']) {
      expect(headersOf(source), source).toEqual(headersOf('/app/credentials'));
      expect(headersOf(source), source).toMatchObject({ 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
      expect(headersOf(source)['Content-Security-Policy'], source).toContain("frame-ancestors 'none'");
    }
    expect(rules.some(rule => rule.source.startsWith('/app/v2'))).toBe(false);
  });
  it('V2 official release: a former /app/v2 address redirects to the same /app page with its query, on every method, and is never served', () => {
    const answer = (path: string, method = 'GET') => proxy(new NextRequest(`https://flofi.xyz${path}`, { method, headers: { host: 'flofi.xyz' } }));
    for (const [former, page] of [['/app/v2', '/app'], ['/app/v2/workflows', '/app/workflows'], ['/app/v2/dashboard/runs/run-1?from=telegram&x=1', '/app/dashboard/runs/run-1?from=telegram&x=1'],
      ['/app/v2/dashboard?tab=history', '/app/dashboard?tab=history'], ['/app/v2/credentials', '/app/credentials'], ['/app/v2/privacy', '/app/privacy']] as const) {
      const response = answer(former);
      expect(response.status, former).toBe(307);
      expect(response.headers.get('location'), former).toBe(`https://flofi.xyz${page}`);
      expect(response.headers.get('x-middleware-rewrite'), former).toBeNull();
    }
    expect(answer('/app/v2/automations', 'POST').status).toBe(307);
    // A lookalike is an ordinary /app path, not a former address.
    expect(answer('/app/v2x').status).toBe(200);
    expect(answer('/app/v2x').headers.get('location')).toBeNull();
    // /app itself is served, never redirected (and never to /app/v2).
    for (const path of ['/app', '/app/workflows', '/app/dashboard/runs/x']) { expect(answer(path).status, path).toBe(200); expect(answer(path).headers.get('location'), path).toBeNull(); }
  });
  it('V2 official release: rolled back (the exact value only), /app keeps the framing rule the previous presentation always had; nothing is rewritten', () => {
    const answer = (path: string) => proxy(new NextRequest(`https://flofi.xyz${path}`, { headers: { host: 'flofi.xyz' } }));
    const frame = (path: string) => directives(answer(path).headers.get('content-security-policy') ?? '').get('frame-ancestors');
    try {
      for (const value of ['', 'v2', 'LEGACY', 'true']) {
        vi.stubEnv('FLOFI_APP_SURFACE', value);
        for (const path of ['/app', '/app/workflows']) expect(frame(path), `${value} ${path}`).toBe("'none'");
      }
      vi.stubEnv('FLOFI_APP_SURFACE', 'legacy');
      // Its own framing rules, unchanged: only Credentials (and the pages outside /app) are never framed.
      for (const path of ['/app/credentials', '/connections', '/approve']) expect(frame(path), path).toBe("'none'");
      for (const path of ['/app', '/app/agents', '/app/dashboard', '/app/workflows']) expect(frame(path), path).toBe("'self'");
      for (const path of ['/app', '/app/workflows', '/app/dashboard/runs/x?y=1', '/approve', '/connections', '/mcp/approve', '/', '/login']) {
        const response = answer(path);
        expect(response.headers.get('x-middleware-rewrite'), path).toBeNull();
        expect(response.headers.get('location'), path).toBeNull();
        expect(response.headers.get('content-security-policy'), path).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]{22}=='/);
      }
      expect(answer('/app').headers.get('x-middleware-request-x-flofi-pathname')).toBe('/app');
      // A former V2 address still lands on /app.
      expect(answer('/app/v2/workflows').headers.get('location')).toBe('https://flofi.xyz/app/workflows');
    } finally { vi.unstubAllEnvs(); }
  });
  it('covers every page of the product layout and nothing else', () => {
    for (const path of ['/app', '/app/credentials', '/app/dashboard/runs/x', '/approve', '/connections', '/mcp/approve', '/__engineering']) expect(isProductPage(path), path).toBe(true);
    for (const path of ['/', '/login', '/onboarding/wallets', '/docs', '/privacy', '/admin', '/apps', '/approved', '/card-entry']) expect(isProductPage(path), path).toBe(false);
  });
});

it('allows Cloak index and public RPC reads only on enabled product documents', () => {
  const sources = (path: string) => directives(proxy(new NextRequest('https://preview.example' + path,
    { headers: { host: 'preview.example' } })).headers.get('content-security-policy') ?? '').get('connect-src');
  try {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging');
    for (const page of ['/app', '/app/dashboard']) {
      expect(sources(page)).toContain('https://api.cloak.ag');
      expect(sources(page)).toContain('https://storage.googleapis.com/cloak-circuits/circuits/0.2.0/');
      expect(sources(page)).not.toMatch(/https:\/\/storage\.googleapis\.com(?:\/)?(?:\s|$)/);
      // BUILD-PRIVACY-009: the public RPC refuses browser origins; Cloak reads Solana through FloFi's same-origin route.
      expect(sources(page)).not.toContain('api.mainnet-beta.solana.com');
    }
    for (const page of ['/app/credentials', '/login', '/mcp/approve']) expect(sources(page)).not.toContain('cloak.ag');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'feature');
    expect(sources('/app')).not.toContain('cloak.ag');
    expect(sources('/app')).not.toContain('api.mainnet-beta.solana.com');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging');
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(sources('/app')).not.toContain('cloak.ag');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', '1'.repeat(40));
    vi.stubEnv('FLOFI_PUBLIC_ORIGIN', 'https://flofi.xyz');
    vi.stubEnv('FLOFI_CLOAK_PRODUCTION', 'enabled');
    expect(sources('/app')).toContain('https://api.cloak.ag');
    expect(sources('/app/credentials')).not.toContain('cloak.ag');
    expect(sources('/app')).not.toContain('api.mainnet-beta.solana.com');
  } finally { vi.unstubAllEnvs(); }
});

it('allows blob workers only for the enabled Cloak product, never as scripts', () => {
  const env = { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging' };
  const policy = (privacyReads: boolean, enabled = true) => directives(productPagePolicy(cspNonce(),
    { frameAncestors: null, privacyReads }, enabled ? env : {}));
  expect(policy(true).get('worker-src')).toBe("'self' blob:");
  expect(policy(true).get('script-src')).not.toContain('blob:');
  expect(policy(false).has('worker-src')).toBe(false);
  expect(policy(true, false).has('worker-src')).toBe(false);
});

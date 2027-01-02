// SPDX-License-Identifier: AGPL-3.0-only
import type { NextConfig } from 'next';
import { PRIVY_CONNECT_SOURCES } from './src/accounts/privy-hosts.ts';
import { cloakBuildRevision, cloakReadOrigin } from './src/privacy/build-gate.ts';

/**
 * BUILD-FLOFI-PRIVY-UX-001: optional `@privy-io/react-auth` packages that FloFi removes (pnpm-workspace.yaml overrides) resolve to a module
 * that refuses to run (src/vendor/privy-removed-dependency.ts). Privy imports them only inside features FloFi never turns on.
 */
const PRIVY_REMOVED = './src/vendor/privy-removed-dependency.ts';
export const PRIVY_REMOVED_DEPENDENCIES = Object.freeze(['@walletconnect/ethereum-provider', '@walletconnect/universal-provider',
  '@x402/core/schemas', '@x402/core/utils', '@x402/evm/exact/v1/client', '@stripe/crypto']);
/** The only repository files server code reads at runtime by path (relative to this app): Copilot replay and recorded Base observations. */
export const RUNTIME_FIXTURES = Object.freeze(['./e2e/copilot/replay.json', './e2e/copilot/replay-v2.json', './e2e/observations/base-recorded-observations.json']);
export const TRACE_EXCLUDES = Object.freeze(['./e2e/visual-evidence/**', './e2e/fork/**', './e2e/**/*.ts', './src/**/testdata/**', './src/**/*.fixture.json',
  './src/**/*.ts', './src/**/*.tsx', './backend/**', './public/**']);

const config: NextConfig = {
  reactStrictMode: true,
  // BUILD-PRIVACY-002: inlined at build time; empty unless the deployment qualifies, which compiles the Cloak panel and SDK out.
  env: { FLOFI_CLOAK_READ_ENDPOINT: cloakReadOrigin(process.env), FLOFI_CLOAK_REVISION: cloakBuildRevision(process.env) },
  turbopack: { resolveAlias: Object.fromEntries(PRIVY_REMOVED_DEPENDENCIES.map(name => [name, PRIVY_REMOVED])) },
  poweredByHeader: false,
  images: { unoptimized: true },
  // CI containers can expose the host CPU count. Bound page-generation workers to keep the build and PostgreSQL inside the runner's memory budget.
  // CircleCI never restores `.next/cache` (docs/engineering/CI.md): writing it took 11 seconds of every build, and the artifact leaves it out.
  ...(process.env.CI ? { experimental: { cpus: 2, ...(process.env.CIRCLECI === 'true' && !process.env.VERCEL ? { turbopackFileSystemCacheForBuild: false } : {}) } } : {}),
  // BUILD-FLOFI-ENGINEERING-EFFICIENCY-002: `next build` repeats the whole-project type check (118 of the CI build's 234 seconds, three builds per
  // pipeline). CircleCI's builds leave it to certification-static, which checks the same tsconfig with the generated route types and which the
  // certification requires. The switch never reaches a hosted deployment, and every other build still checks types itself.
  ...(process.env.FLOFI_CI_TYPECHECK === 'certification-static' && process.env.CIRCLECI === 'true' && !process.env.VERCEL ? { typescript: { ignoreBuildErrors: true } } : {}),
  // Optional isolated preview output: keep the owner's existing .next/dev server running.
  distDir: process.env.FLOFI_DOCS_PREVIEW === 'true' ? '.next-docs' : process.env.FLOFI_MOTION_PREVIEW === 'true' ? '.next-motion' : '.next',
  ...(process.env.FLOFI_DOCS_PREVIEW === 'true' ? { typescript: { tsconfigPath: 'tsconfig.docs-preview.json' } } : {}),
  // BUILD-CLOUD-PARITY-001: committed, read-only replay fixtures read at runtime (`FLOFI_COPILOT=replay`, recorded Base observation
  // replay) ship with the serverless functions, so those modes behave on a Vercel deployment as they do locally.
  // BUILD-FLOFI-VERCEL-STORAGE-001: every function, as before. Until now the whole-project trace (packages/cloud-runtime
  // loadMigrations) also put them, with 89 MB of e2e evidence, in the Channels, MCP and API functions; these 0.3 MB are all that stays.
  // scripts/function_traces.py fails the production build if a function ships anything else from e2e/, src/ or public/.
  outputFileTracingIncludes: { '/**': [...RUNTIME_FIXTURES] },
  // What the tracer still guesses from runtime-chosen journal paths (`<dir>/<id>.json` matches every JSON file of the app; Router
  // journals match `router-*`) but no function reads: e2e evidence and fork transcripts, test data, TypeScript sources and tests
  // (functions run the compiled .next/server chunks) and public/ (served by the CDN). Never a RUNTIME_FIXTURES path.
  outputFileTracingExcludes: { '/**': [...TRACE_EXCLUDES] },
  // The browser may connect only to its own origin (read-only Base reads run on the local server) and Privy. Credentials → Add card frames
  // the card origin, where Mercado Pago's Secure Fields SDK talks to Mercado Pago (src/server/card-origin.ts); card data is typed only
  // inside the provider's own cross-origin iframes there.
  async headers() {
    // BUILD-MCP-002: the approval and connections pages hold a handoff secret or account choices: never framed, cached, indexed or referred.
    const sensitive = [{ key: 'X-Frame-Options', value: 'DENY' }, { key: 'Content-Security-Policy', value: "connect-src 'self'; frame-ancestors 'none'" },
      { key: 'Referrer-Policy', value: 'no-referrer' }, { key: 'X-Robots-Tag', value: 'noindex, nofollow' }, { key: 'Cache-Control', value: 'no-store' }];
    // BUILD-FLOFI-PRIVY-UX-001: Privy's API, wallet-frame and RPC origins (src/accounts/privy-hosts.ts), for sign-in and signing. Mercado Pago
    // is gone from this origin: card entry runs only on the card origin (src/server/card-origin.ts). Pages hosting the Privy signer get the
    // proxy's complete nonce policy instead (src/accounts/account-csp.ts), which replaces this one. `nosniff` everywhere: with a
    // `script-src 'self'` policy no same-origin response that is not JavaScript can ever run as a script.
    const privyConnect = PRIVY_CONNECT_SOURCES.join(' ');
    // Keep wallet, authentication and payment providers' device permissions at the browser defaults.
    const permissions = 'midi=(), magnetometer=(), gyroscope=(), accelerometer=(), browsing-topics=()';
    // BUILD-FLOFI-SECURITY-HARDENING-001: Next.js keeps the first Content-Security-Policy a response receives, so this default policy would replace
    // the complete policies the OAuth endpoints and the native signing transit pages send themselves (no script or one hashed script, forms only to
    // FloFi and the client's redirect origin). Those paths get only their own; every other path keeps this default.
    return [{ source: '/:path*', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Permissions-Policy', value: permissions }] },
      { source: '/:path((?!oauth/authorize$|api/native-signing/).*)', headers: [{ key: 'Content-Security-Policy', value: `connect-src 'self' ${privyConnect}` }] },
      { source: '/developers/console', headers: sensitive }, { source: '/approve', headers: sensitive }, { source: '/connections', headers: sensitive },
      // BUILD-FLOFI-AUTH-WALLETS-001: sign-in, wallet onboarding and Credentials (wallet import/export) are never framed by another site.
      // BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: Sign-in methods (linking, duplicate-account move) too.
      // APPV2 (owner authorization, 2026-12-06): every V2 route keeps the same headers as Credentials — each one can open My account, with its
      // private-key export and account deletion, and /app/agents shows the connections' wallet links and approval requests (as /connections).
      // The V2 workspace hosts Privy's frame, so Privy's origins stay connectable exactly as on /app/credentials. Nothing frames /app.
      // V2 official release: V2 is served at /app, so these are every /app page (`/app/credentials` stays listed: the rule the others equal).
      ...['/login', '/onboarding', '/onboarding/:path*', '/app/credentials', '/account/sign-in-methods', '/app', '/app/:path+'].map(source => ({ source, headers: [{ key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Content-Security-Policy', value: `connect-src 'self' ${privyConnect}; frame-ancestors 'none'` }, { key: 'Referrer-Policy', value: 'no-referrer' },
        // BUILD-FLOFI-PRIVY-UX-001: never kept in a cache, so Back after Disconnect cannot show a signed-in page again.
        { key: 'Cache-Control', value: 'no-store' }] })),
      // BUILD-ADMIN-001: the private console and its APIs are never framed, cached, indexed or referred either.
      { source: '/admin', headers: sensitive }, { source: '/admin/:path*', headers: sensitive }];
  },
};

export default config;

/**
 * BUILD-002 compatibility shim for a declaration defect in next@16.3.5.
 *
 * The published Next declaration references URLPatternInput and
 * URLPatternOptions as globals, while TypeScript 5.9.3 and the installed
 * @types/node@24.13.4 do not provide both names globally.
 *
 * This is type-only. It does not install or polyfill URLPattern and has no
 * runtime effect. Remove and re-review it when Next, TypeScript, or Node type
 * versions change.
 * Re-reviewed on next@16.4.6 (BUILD UX POLISH 004): its declarations
 * (dist/server/web/spec-extension/url-pattern.d.ts) still reference both names.
 */
declare global {
  type URLPatternInput = string | URLPatternInit;
  type URLPatternOptions = import("node:url").URLPatternOptions;
}

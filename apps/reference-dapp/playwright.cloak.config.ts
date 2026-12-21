// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-012: browser journeys of both enabled variants (Cloak compiled in), on the V2 app. Run by scripts/ci-cloak-bundle.sh
 * right after that variant is built, never against the production-equivalent build. It reuses the disposable sign-in, Solana and database
 * harnesses of the auth suite. The legacy wallet-origin stand-in (account-harness) is not started: nothing in these journeys reaches it.
 *
 * Isolation: the browser reaches only this server (e2e/cloak.staging.ts aborts every other HTTP origin, closes every WebSocket and answers
 * the Cloak note index and FloFi's Solana RPC path from fixtures), and the web server processes refuse every TCP connection that is not to
 * loopback (e2e/cloak-loopback.mjs).
 *
 * Origin: the journeys run at https://cloak.flofi.test, which Chromium maps to 127.0.0.1 and a loopback TLS front (e2e/cloak-tls-front.mjs)
 * serves. The pinned Cloak SDK refuses a Solana RPC served by this machine, and FloFi treats every name but loopback as https with `Secure`
 * cookies, so a plain loopback origin can neither scan nor stay signed in. Certificate errors are ignored for this context only.
 */
import { randomBytes } from 'node:crypto';
import { defineConfig } from '@playwright/test';
import auth from './playwright.auth-wallets.config';
import { E2E_APP_ORIGIN, E2E_APP_PORT, E2E_CLOAK_ORIGIN, E2E_CLOAK_PORT, returningVisitor } from './e2e/app-origin';

import { cloakBuildRevision } from './src/privacy/build-gate';

if (!cloakBuildRevision(process.env)) throw Error('CLOAK_ENABLED_BROWSER_ONLY');
process.env.FLOFI_CLOAK_E2E = 'MOCKED_LOOPBACK_ONLY';
// Sign-in happens under the loopback name (FloFi's Privy stand-in is accepted nowhere else); the journeys run under the mapped name.
const signIn = returningVisitor(E2E_APP_ORIGIN), journeys = returningVisitor(E2E_CLOAK_ORIGIN);
const managed = returningVisitor(`https://127.0.0.1:${E2E_CLOAK_PORT}`);
// Only this disposable harness shares the generated cookie key between the test worker and its loopback app.
// This lets the test seed a real, sealed >10-minute-old session without changing a production clock or freshness check.
if (process.env.TEST_WORKER_INDEX === undefined) process.env.FLOFI_CLOAK_TEST_SESSION = randomBytes(32).toString('hex');
const guard = { NODE_OPTIONS: '--import=' + new URL('./e2e/cloak-loopback.mjs', import.meta.url).href };
export default defineConfig({ ...auth, testMatch: 'cloak.staging.ts',
  use: { ...auth.use, baseURL: E2E_CLOAK_ORIGIN, ignoreHTTPSErrors: true,
    storageState: { cookies: [...signIn.cookies, ...journeys.cookies], origins: [...signIn.origins, ...journeys.origins, ...managed.origins] },
    launchOptions: { ...auth.use?.launchOptions, args: [`--host-resolver-rules=MAP ${new URL(E2E_CLOAK_ORIGIN).hostname} 127.0.0.1`] } },
  webServer: [
    ...(Array.isArray(auth.webServer) ? auth.webServer : []).filter(server => server.command !== 'node e2e/account-harness.ts').map(server => ({
      ...server, env: { ...server.env, ...guard,
        ...server.command.includes('reference-dapp start') ? { FLOFI_SESSION_SECRET: process.env.FLOFI_CLOAK_TEST_SESSION! } : {},
        ...process.env.VERCEL_ENV === 'production' ? { FLOFI_PUBLIC_ORIGIN: 'https://flofi.xyz' } : {}, FLOFI_APP_SURFACE: '', FLOFI_NETWORK_SCOPE: '', FLOFI_ENGINEERING_UI: '' } })),
    { command: 'node e2e/cloak-tls-front.mjs', url: `https://127.0.0.1:${E2E_CLOAK_PORT}/__cloak-tls-front`, ignoreHTTPSErrors: true, reuseExistingServer: false,
      timeout: 30_000, env: { ...guard, FLOFI_CLOAK_TLS_PORT: String(E2E_CLOAK_PORT), FLOFI_CLOAK_TLS_TARGET_PORT: String(E2E_APP_PORT) } },
  ],
});

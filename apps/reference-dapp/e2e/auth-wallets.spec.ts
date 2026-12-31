// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTH-WALLETS-001 / BUILD-FLOFI-PRIVY-UX-001: landing → Privy sign-in (Google, email code, Web3 wallet) → Add your wallets
 * (one-click EVM/Solana creation, the dedicated private-key import screen, addresses in their cards) → app, Disconnect back to /login, My
 * wallets (Privy and legacy FloFi Wallet), and Privy-backed signing of a reviewed Solana mainnet swap (Jupiter) and a reviewed Base mainnet
 * transfer behind FloFi's reviewed-attempt gate, with refusals for what matches no Review or names a test network.
 * MOCKED loopback providers only (playwright.auth-wallets.config.ts): Privy is the loopback stand-in (e2e/privy-emulator.ts and its browser
 * half e2e/privy-emulator-client.js), Solana/Jupiter and Base are mainnet-shaped loopback harnesses. This proves FloFi's own flows, server
 * verification, isolation and authorization, never the live Privy, Google or chain services. Screenshots go to the test output directory.
 */
import { test as base, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'vite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
import { base58Encode } from '@defi-workflow-engine/reference-compiler';
import { createNativeTransferNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { E2E_APP_ORIGIN, answeredProductTour, browserWallet, chooseLanguage, revealCanvas, signInChoices, signInMethod } from './app-origin';
import { openSimulationDetails } from './fixtures';
import { logOut, ROLLBACK_SHELL } from './build-entry-navigation';
import { authorSolanaSwap, chooseSolanaWallet, jupiterControl } from './jupiter-fixtures';
import { PRIVY_WALLET_LIST } from '../src/accounts/privy-hosts';
import { PRIVACY_NOTICE_COOKIE } from '../src/domain/privacy-notice';
import { accountPagePolicy, cspNonce } from '../src/accounts/account-csp';
import { createAccountStore } from '../src/accounts/account-store';
import { claimAttempt, signingDeps } from '../src/app/flofi-wallet-signing';
import { CATALOG_NETWORKS, localCatalogNetworkMode } from '../src/server/catalog-networks';
import { createJupiterService } from '../src/server/jupiter-service';
import { createJupiterHttp } from '../src/server/jupiter-http';
import { decodeSignedEip1559, resolveManagedSigning } from '../src/server/managed-signing';
import { createManagedWalletEvm, expectedBroadcast } from '../src/server/managed-wallet-evm';
import { createRobinhoodTransferService } from '../src/server/robinhood-transfer-service';
import { createSolanaRpc } from '../src/server/solana-rpc';
import { parseSigningContext } from '../src/wallet/flofi-signing';

const harness = process.env.FLOFI_ACCOUNT_HARNESS_ORIGIN ?? '';
/** The legacy FloFi Wallet (export only): the same loopback server under another host name, i.e. another origin. */
const WALLET = process.env.FLOFI_E2E_WALLET_ORIGIN ?? '';
const PRIVY = process.env.FLOFI_PRIVY_EMULATOR_ORIGIN ?? '';
const CLIENT_SCRIPT = fileURLToPath(new URL('./privy-emulator-client.js', import.meta.url));
const allowed = new Set([E2E_APP_ORIGIN, WALLET, harness, harness.replace(/:(\d+)$/, (_, p: string) => `:${Number(p) + 1}`), harness.replace(/:(\d+)$/, (_, p: string) => `:${Number(p) + 2}`)]);
/** Closed loop: the app (and the legacy wallet origin) only; the Privy stand-in is reached through the app origin's routed `/__privy-e2e/*`. */
const test = base.extend<{ guard: string[] }>({
  guard: [async ({ context }, use) => {
    const unexpected: string[] = [];
    await context.route('**/*', async route => {
      let origin = '';
      try { origin = new URL(route.request().url()).origin; } catch { /* invalid URL is refused */ }
      if (allowed.has(origin)) await route.continue(); else { unexpected.push(route.request().url()); await route.abort('blockedbyclient'); }
    });
    await use(unexpected);
    expect(unexpected).toEqual([]);
  }, { auto: true }],
});
test.skip(process.env.FLOFI_AUTH_WALLETS_E2E !== 'MOCKED_LOOPBACK_ONLY', 'Runs only under playwright.auth-wallets.config.ts');
test.describe.configure({ mode: 'serial' });

type Identity = { readonly google?: string; readonly email?: string; readonly wallet?: { readonly address: string; readonly chain?: 'ethereum' | 'solana' } };
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: false });
const db = () => createDatabase({ connectionString: process.env.FLOFI_E2E_DATABASE_URL!, maxConnections: 1 });
async function query<T>(sql: string, values: unknown[] = []): Promise<T[]> {
  const database = db();
  try { return (await database.query(sql, values)).rows as T[]; } finally { await database.close(); }
}
const privyStats = async () => await (await fetch(`${PRIVY}/__e2e/stats`)).json() as { signatures: number; imports: number; creations: number; exports: number; logins: number };
const privyUser = async (by: { google?: string; email?: string }) => await (await fetch(`${PRIVY}/__e2e/user?${new URLSearchParams(by as Record<string, string>)}`)).json() as
  { id: string; wallets: string[]; tokens: number } | null;

/** The MOCKED Privy stand-in for this browser context: its browser half, the routed `/__privy-e2e/*` and the identity a sign-in will use. */
async function setup(page: Page, identity: Identity, { theme = 'dark', language = 'EN', tour = false }: { theme?: 'dark' | 'light'; language?: 'EN' | 'PT'; tour?: boolean } = {}) {
  const context = page.context();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // P01: every account here is new; only the tour's own test meets the first-access tour.
  if (!tour) await answeredProductTour(context);
  await context.route(`${E2E_APP_ORIGIN}/__privy-e2e/**`, async route => {
    const path = new URL(route.request().url()).pathname.slice('/__privy-e2e/'.length);
    const response = await fetch(`${PRIVY}/client/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: route.request().postData() ?? '{}' });
    await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
  });
  await context.addInitScript({ path: CLIENT_SCRIPT });
  await context.addInitScript(({ identity, theme, language }) => {
    (window as unknown as { __FLOFI_PRIVY_E2E_IDENTITY__: unknown }).__FLOFI_PRIVY_E2E_IDENTITY__ = identity;
    localStorage.setItem('flofi.theme', theme); localStorage.setItem('flofi.language', language);
  }, { identity, theme, language });
}
async function googleSignIn(page: Page) {
  await page.goto('/login');
  await (await signInMethod(page, 'Google')).click();
}
const accountCookie = async (context: BrowserContext) => (await context.cookies()).find(cookie => cookie.name === 'flofi_account_session');
const card = (page: Page, ecosystem: 'evm' | 'solana') => page.locator(`section[data-ecosystem="${ecosystem}"]`);
/** Every request this page sends to FloFi's own origin, with its body (to prove what never leaves the browser for FloFi). */
function recordAppRequests(context: BrowserContext) {
  const sent: { url: string; body: string; headers: string }[] = [];
  context.on('request', request => { if (request.url().startsWith(E2E_APP_ORIGIN) && !request.url().includes('/__privy-e2e/')) sent.push({ url: request.url(),
    body: request.postData() ?? '', headers: JSON.stringify(request.headers()) }); });
  return sent;
}
const privyDialog = (page: Page) => page.getByRole('dialog', { name: 'Privy confirmation (MOCKED)' });
/** This browser's Privy session token (the stand-in's) and whether the stand-in still accepts it. */
const privyToken = (page: Page) => page.evaluate(() => localStorage.getItem('flofi-e2e-privy-token'));
const privyAccepts = async (token: string | null) => (await fetch(`${PRIVY}/client/user`, { method: 'POST', body: JSON.stringify({ token }) })).ok;

test('the actual pinned Privy catalog hook needs no WalletConnect permission in a clean browser', async ({ page }) => {
  // No Privy emulator here: execute the installed SDK hook. Only its app-config context is a fixture.
  // This isolates catalog behavior; the remaining tests cover FloFi's auth/signing flows with loopback providers.
  const require = createRequire(import.meta.url), sdk = dirname(require.resolve('@privy-io/react-auth'));
  // The SDK's private file names change between releases; what a module exports is what this test is about. Exactly one must hold each.
  const holding = (marker: string) => { const found = readdirSync(sdk).filter(name => name.endsWith('.js') && readFileSync(join(sdk, name), 'utf8').includes(marker));
    expect(found, marker).toHaveLength(1); return found[0]!; };
  const guards = join(sdk, holding('exports.shouldFetchWcRegistryListings=')), context = holding('exports.useAppConfig=');
  const result = await build({ configFile: false, logLevel: 'error',
    plugins: [{ name: 'isolated-privy-catalog', enforce: 'pre',
      resolveId(id, importer) {
        if (id === 'catalog-probe' || id.endsWith('/catalog-probe')) return '\0catalog-probe';
        if (importer === guards && id.includes(context)) return '\0catalog-context';
      },
      load(id) {
        if (id === '\0catalog-context') return 'export const useAppConfig = () => ({walletConnectCloudProjectId: "fixture-only"});';
        if (id === '\0catalog-probe') return `
          import React, {useEffect} from ${JSON.stringify(require.resolve('react'))};
          import {createRoot} from ${JSON.stringify(require.resolve('react-dom/client'))};
          import {useExternalWalletListings, shouldFetchWcRegistryListings} from ${JSON.stringify(guards)};
          export function mount(list) {
            function Probe() {
              const enabled = shouldFetchWcRegistryListings(list);
              useExternalWalletListings(enabled);
              useEffect(() => { document.body.dataset.catalog = String(enabled); }, []);
              return null;
            }
            createRoot(document.getElementById('probe')).render(React.createElement(Probe));
          }`;
      } }],
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, minify: false, lib: { entry: 'catalog-probe', name: 'CatalogProbe', formats: ['iife'] } } });
  const outputs = Array.isArray(result) ? result : [result];
  const entry = outputs.flatMap(output => 'output' in output ? output.output : []).find(output => output.type === 'chunk' && output.isEntry);
  if (!entry || entry.type !== 'chunk') throw Error('CATALOG_PROBE_BUNDLE_MISSING');
  expect(entry.code).toContain('fixture-only'); // Fail if SDK/CJS changes bypass the isolated context fixture.
  const nonce = cspNonce(), policy = accountPagePolicy(nonce, {});
  expect(policy).not.toMatch(/walletconnect/);
  await page.route('**/__catalog-probe.js', route => route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: entry.code }));
  await page.route('**/__catalog-probe', route => route.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': policy },
    body: '<!doctype html><div id="probe"></div><script src="/__catalog-probe.js"></script>' }));
  const list = PRIVY_WALLET_LIST;
  const evidence: unknown[] = [];
  const cdp = await page.context().newCDPSession(page), initiators: unknown[] = [];
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', event => {
    if (event.request.url.startsWith('https://explorer-api.walletconnect.com/')) initiators.push({ url: event.request.url, initiator: event.initiator });
  });
  for (const legacy of [true, false]) {
    await page.goto('/__catalog-probe');
    await page.evaluate(() => {
      const violations: string[] = [];
      (window as unknown as { catalogViolations: string[] }).catalogViolations = violations;
      document.addEventListener('securitypolicyviolation', event => violations.push(event.blockedURI));
    });
    await page.evaluate(list => (window as unknown as { CatalogProbe: { mount(list: string[]): void } }).CatalogProbe.mount(list),
      legacy ? [...list, 'metamask', 'phantom', 'rabby_wallet', 'solflare', 'backpack'] : [...list]);
    await expect(page.locator('body')).toHaveAttribute('data-catalog', String(legacy));
    if (legacy) await expect.poll(() => page.evaluate(() => (window as unknown as { catalogViolations: string[] }).catalogViolations))
      .toContain('https://explorer-api.walletconnect.com/v3/wallets?projectId=fixture-only');
    // React effects and their resulting browser events have run before the negative assertion.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const violations = await page.evaluate(() => (window as unknown as { catalogViolations: string[] }).catalogViolations);
    if (!legacy) expect(violations).toEqual([]);
    evidence.push({ legacy, violations });
  }
  const evidencePath = test.info().outputPath('actual-sdk-catalog-csp.json');
  await writeFile(evidencePath, JSON.stringify({ evidence, initiators }, null, 2));
  await test.info().attach('actual-sdk-catalog-csp.json', { path: evidencePath, contentType: 'application/json' });
});

test('every product-origin document carries a fresh nonce, including public and error pages, and blocks injected inline script', async ({ page }) => {
  await setup(page, {});
  const nonces = new Set<string>();
  for (const path of ['/', '/docs', '/privacy', '/unknown-privy-security-test', '/login']) {
    const response = await page.goto(path);
    expect(response!.status()).toBe(path.startsWith('/unknown') ? 404 : 200);
    const policy = response!.headers()['content-security-policy']!;
    const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/]{22}==)'/.exec(policy)?.[1];
    expect(nonce, path).toBeTruthy();
    expect(nonces.has(nonce!), path).toBe(false);
    nonces.add(nonce!);
    expect(policy, path).toContain("script-src-attr 'none'");
    expect(policy, path).not.toMatch(/strict-dynamic|script-src[^;]*unsafe-inline/);
    // Inspect the nonce property: browsers deliberately hide the attribute value from getAttribute.
    const inline = await page.locator('script:not([src])').evaluateAll(scripts => scripts.map(script => (script as HTMLScriptElement).nonce));
    expect(inline.length, path).toBeGreaterThan(0);
    expect(inline.every(value => value === nonce), path).toBe(true);
    const ran = await page.evaluate(() => {
      const script = document.createElement('script');
      script.textContent = 'window.__flofiInjectedScriptRan = true';
      document.body.append(script);
      return (window as { __flofiInjectedScriptRan?: boolean }).__flofiInjectedScriptRan;
    });
    expect(ran, path).toBeUndefined();
  }
  await expect(await signInMethod(page, 'Google')).toBeEnabled();
});

test('the landing opens sign-in with exactly Google, Email and the browser wallet through Privy (desktop, mobile, PT/EN, light/dark)', async ({ page, request }) => {
  await setup(page, {});
  await page.goto('/');
  await page.goto('/login');
  // The approved /login: Google and Email behind "Create a wallet with email or Google"; the wallet sign-in (the provider's chooser) beside it.
  await (await signInMethod(page, 'Google')).waitFor();
  const methods = page.getByRole('group', { name: 'Sign-in methods' });
  await expect(methods.getByRole('button')).toHaveText(['Google', 'Email']);
  for (const button of [...await methods.getByRole('button').all(), browserWallet(page)]) await expect(button).toBeEnabled();
  // MASTER-003 P09: one wallet row; the second one opened the same chooser.
  await expect(browserWallet(page)).toHaveCount(1); await expect(browserWallet(page)).toContainText('MetaMask, Rabby…');
  await expect(page.getByRole('button', { name: 'Other wallets' })).toHaveCount(0);
  await expect(page.getByText(/turnkey/i)).toHaveCount(0);
  await shot(page, '01-login-desktop-dark');
  // The account pages' nonce policy allows Privy's API and wallet frame, and nothing else outside FloFi.
  const csp = (await request.get('/login')).headers()['content-security-policy']!;
  // Only FloFi's own scripts (BUILD-FLOFI-PRIVY-UX-001): a nonce and 'self', no 'strict-dynamic', no other host (no bot check declared here).
  expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]{22}==' 'unsafe-eval'; /);
  expect(csp).not.toContain('strict-dynamic');
  expect(csp).toContain("connect-src 'self' https://auth.privy.io https://*.rpc.privy.systems wss://*.rpc.privy.systems");
  expect(csp).toContain('frame-src https://auth.privy.io');
  expect(csp).not.toMatch(/walletconnect|turnkey/i);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, '02-login-mobile-dark');
  // A later init script runs after setup's own, so the next load is light; Portuguese is chosen through the authoritative language cookie
  // (P0 hotfix, locale contract: storage alone no longer overrides the suite's English cookie).
  await page.context().addInitScript(() => { localStorage.setItem('flofi.theme', 'light'); localStorage.setItem('flofi.language', 'PT'); });
  await chooseLanguage(page.context(), 'PT');
  await page.reload();
  await (await signInMethod(page, 'Google')).waitFor();
  await expect(page.getByRole('group', { name: 'Métodos de login' }).getByRole('button')).toHaveText(['Google', 'Email']);
  await expect(browserWallet(page)).toContainText('Carteira do navegador');
  await expect(browserWallet(page)).toBeEnabled(); await expect(page.getByRole('button', { name: 'Outras carteiras' })).toHaveCount(0);
  await shot(page, '03-login-mobile-light-pt');
});

test('Google sign-in, then one click per ecosystem creates a real Privy wallet, shown at once in its card; no second sign-in or extra window', async ({ page, context }) => {
  await setup(page, { google: 'e2e-ana' });
  const pages: Page[] = [];
  context.on('page', opened => pages.push(opened));
  await googleSignIn(page);
  await expect(page).toHaveURL('/app');
  await page.goto('/onboarding/wallets?create=1');
  expect(await accountCookie(context)).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
  await expect(page.getByRole('heading', { name: 'Add your wallets' })).toBeVisible();
  // The informational FloFi Wallet card is gone; each ecosystem card has Create wallet and Import key; nothing exists yet.
  await expect(page.getByText('Your wallets open in FloFi Wallet')).toHaveCount(0);
  for (const ecosystem of ['evm', 'solana'] as const) {
    await expect(card(page, ecosystem).getByRole('button', { name: /Create wallet/ })).toBeEnabled();
    await expect(card(page, ecosystem).getByRole('link', { name: /Import key/ })).toHaveCount(0);
  }
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
  await shot(page, '04-add-wallets-empty');

  const before = await privyStats();
  await card(page, 'evm').getByRole('button', { name: /Create wallet/ }).click();
  await expect(card(page, 'evm').locator('[data-wallet-address]')).toHaveAttribute('data-wallet-address', /^0x[0-9a-f]{40}$/);
  const evm = (await card(page, 'evm').locator('[data-wallet-address]').getAttribute('data-wallet-address'))!;
  // Done once: the card says so and offers no second Create (BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 P1-01: the address shows once, shortened,
  // with a copy button; the full address is never repeated in a row above the card).
  await expect(card(page, 'evm').getByRole('group', { name: /Wallet created/ })).toBeVisible();
  await expect(card(page, 'evm').getByRole('button', { name: /Create wallet/ })).toHaveCount(0);
  await expect(card(page, 'evm').getByText(evm, { exact: true })).toHaveCount(0);
  await expect(card(page, 'evm').getByRole('button', { name: /^Copy .* address$/ })).toHaveCount(1);
  await card(page, 'solana').getByRole('button', { name: /Create wallet/ }).click();
  await expect(card(page, 'solana').locator('[data-wallet-address]')).toHaveAttribute('data-wallet-address', /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  const solana = (await card(page, 'solana').locator('[data-wallet-address]').getAttribute('data-wallet-address'))!;
  expect(await privyStats()).toMatchObject({ creations: before.creations + 2, logins: before.logins });
  // No second Google sign-in, no unlock screen, no extra window: still one page, still on Add your wallets.
  expect(pages).toEqual([]);
  await expect(page).toHaveURL('/onboarding/wallets?create=1');
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
  await shot(page, '05-add-wallets-created');

  // Saved only after FloFi's server confirmed with Privy that this account's own Privy user holds them.
  const rows = await query<{ ecosystem: string; address: string; origin: string; provider: string; export: string; provider_resource: string | null }>(
    "SELECT ecosystem, address, origin, provider, export, provider_resource FROM flofi_account_wallets WHERE provider='privy' ORDER BY ecosystem");
  expect(rows).toEqual([{ ecosystem: 'EVM', address: evm, origin: 'GENERATED', provider: 'privy', export: 'PRIVATE_KEY', provider_resource: expect.stringMatching(/^ew/) },
    { ecosystem: 'SOLANA', address: solana, origin: 'GENERATED', provider: 'privy', export: 'PRIVATE_KEY', provider_resource: expect.stringMatching(/^sw/) }]);
  expect((await privyUser({ google: 'e2e-ana' }))!.wallets.sort()).toEqual([evm, solana].sort());
  // A refresh keeps both, from the account.
  await page.reload();
  await expect(card(page, 'evm').locator(`[data-wallet-address="${evm}"]`)).toBeVisible();
  await expect(card(page, 'solana').locator(`[data-wallet-address="${solana}"]`)).toBeVisible();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL('/app');
  expect(await query("SELECT onboarding FROM flofi_accounts a JOIN flofi_account_identities i USING (tenant_id, account_id) WHERE i.kind='GOOGLE' AND i.subject='e2e-ana'"))
    .toEqual([{ onboarding: 'COMPLETED' }]);
});

test('embedded export hands focus to the provider and recovers after cancel, close and failure', async ({ page, context }) => {
  await setup(page, { google: 'e2e-export' });
  await googleSignIn(page);
  await expect(page).toHaveURL('/app');
  await page.goto('/onboarding/wallets?create=1');
  await card(page, 'evm').getByRole('button', { name: /Create wallet/ }).click();
  await card(page, 'solana').getByRole('button', { name: /Create wallet/ }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL('/app');
  await page.goto('/app/credentials');
  const wallets = page.getByRole('region', { name: 'Wallets', exact: true });
  const evm = wallets.getByRole('article', { name: /, Ethereum$/ });
  const solana = wallets.getByRole('article', { name: /, Solana$/ });
  const menu = evm.getByRole('button', { name: /More actions/ });
  const confirmation = page.getByRole('dialog', { name: 'Export wallet', exact: true });
  const provider = privyDialog(page);
  const before = await privyStats();

  await menu.click();
  await evm.getByRole('menuitem', { name: /^Export / }).click();
  const publicAddress = await confirmation.locator('code').innerText();
  expect(publicAddress).toMatch(/^0x[a-fA-F0-9]{40}$/);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await confirmation.getByRole('button', { name: /^Copy .* address$/ }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(publicAddress);
  expect(await confirmation.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await confirmation.getByRole('button', { name: 'Export private key', exact: true }).click();
  await expect(confirmation).toBeHidden();
  await expect(provider).toHaveCount(1);
  // The emulator does not make the rest of the page inert. Exercise the duplicate guard.
  await solana.getByRole('button', { name: /More actions/ }).click();
  await solana.getByRole('menuitem', { name: /^Export / }).click();
  await expect(provider).toHaveCount(1);
  await expect(confirmation).toBeHidden();
  await provider.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirmation.getByRole('alert')).toContainText('You closed the window');
  await expect(confirmation.getByRole('button', { name: 'Export private key', exact: true })).toBeEnabled();

  await confirmation.getByRole('button', { name: 'Export private key', exact: true }).click();
  await provider.getByRole('button', { name: 'Approve' }).click();
  await expect(confirmation.getByRole('status')).toHaveText('Export screen closed.');
  expect(await privyStats()).toMatchObject({ exports: before.exports + 1 });

  await context.route('**/__privy-e2e/wallets/export', route => route.fulfill({ status: 503,
    contentType: 'application/json', body: JSON.stringify({ error: 'UNRECOGNIZED_PROVIDER_DETAIL' }) }));
  await confirmation.getByRole('button', { name: 'Export private key', exact: true }).click();
  await provider.getByRole('button', { name: 'Approve' }).click();
  await expect(confirmation.getByRole('alert')).toHaveText('The wallet provider could not complete export. Try again.');
  await expect(page.getByText('UNRECOGNIZED_PROVIDER_DETAIL')).toHaveCount(0);
  await confirmation.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(menu).toBeFocused();
  expect(context.pages()).toHaveLength(1);

  await context.unroute('**/__privy-e2e/wallets/export');
  await solana.getByRole('button', { name: /More actions/ }).click();
  await solana.getByRole('menuitem', { name: /^Export / }).click();
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 360, height: 740 });
  const solanaAddress = await confirmation.locator('code').innerText();
  expect(solanaAddress).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  await confirmation.getByRole('button', { name: /^Copy .* address$/ }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(solanaAddress);
  expect(await confirmation.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await confirmation.getByRole('button', { name: 'Export private key', exact: true }).click();
  await provider.getByRole('button', { name: 'Approve' }).click();
  await expect(confirmation.getByRole('status')).toHaveText('Export screen closed.');
  await confirmation.getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize(viewport);

  await page.clock.install();
  await page.evaluate(() => {
    const driver = (window as unknown as { __FLOFI_PRIVY_E2E__: { exportWallet(): Promise<void> } }).__FLOFI_PRIVY_E2E__;
    driver.exportWallet = () => new Promise(() => undefined);
  });
  await menu.click();
  await evm.getByRole('menuitem', { name: /^Export / }).click();
  await confirmation.getByRole('button', { name: 'Export private key', exact: true }).click();
  await page.clock.fastForward(45_001);
  await expect(evm.getByRole('alert')).toContainText('If the secure screen never opens');
  await expect(evm.getByText('Continue in the export screen…')).toHaveCount(0);
  await evm.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(menu).toBeFocused();
  await menu.click();
  await evm.getByRole('menuitem', { name: /^Export / }).click();
  await expect(confirmation).toHaveCount(0);
});

test('Import key: a dedicated FloFi screen per ecosystem; the key goes only to Privy and never to FloFi, its storage or its database', async ({ page, context }) => {
  await setup(page, { google: 'e2e-ana' });
  const sent = recordAppRequests(context);
  await googleSignIn(page);
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app/credentials');
  await page.getByRole('button', { name: 'Import wallet', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import EVM wallet' }).click();
  await expect(page).toHaveURL('/onboarding/wallets/import/evm');
  await expect(page.getByRole('heading', { name: 'Import your EVM wallet' })).toBeVisible();
  const form = page.getByRole('form', { name: 'Import EVM wallet' });
  await expect(form.getByLabel('Wallet name')).toHaveValue('Imported EVM wallet');
  // A masked text field (never a password field a browser offers to save), with autocomplete off and nothing that names it for a form.
  const keyField = form.getByLabel('Private key');
  await expect(keyField).toHaveAttribute('type', 'text');
  await expect(keyField).toHaveAttribute('autocomplete', 'off');
  await expect(keyField).not.toHaveAttribute('name');
  expect(await keyField.evaluate(element => getComputedStyle(element).getPropertyValue('-webkit-text-security'))).toBe('disc');
  await shot(page, '06-import-evm');
  // A malformed key is refused before Privy is asked.
  await form.getByLabel('Private key').fill('not a key');
  await form.getByRole('button', { name: 'Import wallet' }).click();
  await expect(page.locator('p[role="alert"]')).toHaveText('That does not look like a private key for this network. Nothing was imported.');
  await expect(form.getByLabel('Private key')).toHaveValue('');
  const evmKey = `0x${randomBytes(32).toString('hex')}`;
  await form.getByLabel('Wallet name').fill('My Rabby key');
  await form.getByLabel('Private key').fill(evmKey);
  await form.getByRole('button', { name: 'Import wallet' }).click();
  await expect(page).toHaveURL('/app/credentials');
  const imported = page.getByRole('article', { name: /My Rabby key/ });
  await expect(imported).toHaveAttribute('data-origin', 'imported');

  // Solana: a 64-byte base58 secret key, as Phantom exports it.
  const pair = generateKeyPairSync('ed25519'), der = pair.privateKey.export({ type: 'pkcs8', format: 'der' }), spki = pair.publicKey.export({ type: 'spki', format: 'der' });
  const solanaKey = base58Encode(Buffer.concat([der.subarray(der.length - 32), spki.subarray(spki.length - 32)]));
  await page.getByRole('button', { name: 'Import wallet', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import Solana wallet' }).click();
  await expect(page).toHaveURL('/onboarding/wallets/import/solana');
  await page.getByLabel('Private key').fill(solanaKey);
  await page.getByRole('button', { name: 'Import wallet' }).click();
  await expect(page).toHaveURL('/app/credentials');
  await expect(page.getByRole('article', { name: /Imported Solana wallet/ })).toHaveAttribute('data-origin', 'imported');
  expect(await query("SELECT origin FROM flofi_account_wallets WHERE address=$1", [base58Encode(spki.subarray(spki.length - 32))])).toEqual([{ origin: 'IMPORTED' }]);

  // Neither key ever reached FloFi: no request to FloFi's origin, no browser storage, no database row carries it.
  for (const key of [evmKey, evmKey.slice(2), solanaKey]) {
    expect(sent.filter(request => request.body.includes(key) || request.url.includes(key) || request.headers.includes(key))).toEqual([]);
    expect(await page.evaluate(value => JSON.stringify({ ...localStorage }).includes(value) || JSON.stringify({ ...sessionStorage }).includes(value) || document.cookie.includes(value), key)).toBe(false);
    expect(await query('SELECT 1 FROM flofi_account_wallets t WHERE to_jsonb(t)::text LIKE $1', [`%${key}%`])).toEqual([]);
  }
  expect(await query("SELECT label, origin, export FROM flofi_account_wallets WHERE label='My Rabby key'")).toEqual([{ label: 'My Rabby key', origin: 'IMPORTED', export: 'PRIVATE_KEY' }]);
});

// BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P10): Portuguese has the longest labels of the pair and of its menus.
test('Import wallet stands beside Add wallet in the Wallets header; both menus stay on a phone screen and My account still reaches it', async ({ page }) => {
  await setup(page, { google: 'e2e-ana' });
  await chooseLanguage(page.context(), 'PT');
  await googleSignIn(page);
  await expect(page).toHaveURL(/\/app$/);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/app/credentials#import-wallet');
  const wallets = page.getByRole('region', { name: 'Carteiras', exact: true }), heading = wallets.getByRole('heading', { name: 'Carteiras', exact: true });
  const add = wallets.getByRole('button', { name: 'Adicionar carteira', exact: true }), bring = wallets.getByRole('button', { name: 'Importar carteira', exact: true });
  await expect(bring).toBeInViewport({ ratio: 1 });
  expect(await bring.evaluate(button => button.closest('#import-wallet') !== null && button.closest('.ux-panel-head') !== null)).toBe(true);
  const [title, first, second] = [(await heading.boundingBox())!, (await add.boundingBox())!, (await bring.boundingBox())!];
  expect({ y: second.y, height: second.height }).toEqual({ y: first.y, height: first.height });
  expect(second.x).toBeGreaterThan(first.x + first.width);
  // The same header row as the title.
  expect(Math.abs(first.y + first.height / 2 - title.y - title.height / 2)).toBeLessThanOrEqual(2);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [button, actions] of [[add, ['Conectar uma carteira que você já tem', 'Criar carteira']], [bring, ['Importar carteira EVM', 'Importar carteira Solana']]] as const) {
      await button.click();
      const menu = wallets.getByRole('menu').filter({ visible: true });
      await expect(menu.getByRole('menuitem')).toHaveText([...actions]);
      const box = (await menu.boundingBox())!;
      expect(box.x, `${actions[0]} at ${width}px`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${actions[0]} at ${width}px`).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await expect(button).toBeFocused();
    }
  }
});

test('a wallet whose save never finished is recovered on the next visit, and Create never makes a second one', async ({ page }) => {
  await setup(page, { google: 'e2e-bruno' });
  await googleSignIn(page);
  await expect(page).toHaveURL('/app');
  await page.goto('/onboarding/wallets?create=1');
  // Privy holds a wallet for this person that FloFi never saved (the tab closed during Create).
  const user = await privyUser({ google: 'e2e-bruno' });
  const { address } = await (await fetch(`${PRIVY}/__e2e/wallet`, { method: 'POST', body: JSON.stringify({ user: user!.id, ecosystem: 'evm' }) })).json() as { address: string };
  await page.reload();
  await expect(card(page, 'evm').locator(`[data-wallet-address="${address}"]`)).toBeVisible();
  await expect(card(page, 'evm').getByRole('group', { name: /Wallet created/ })).toBeVisible();
  await expect(card(page, 'evm').getByRole('button', { name: /Create wallet/ })).toHaveCount(0);
  expect((await privyUser({ google: 'e2e-bruno' }))!.wallets).toEqual([address]);
});

// The account wallet lifecycle and auto-connect are off in engineering certification (deterministic wallets): this journey certifies the public
// product and is DEFINED only in its own runner profile (`auth-wallets-public`, PUBLIC_MAINNET; scripts/guarded-release-browser.mjs). The default
// profile neither runs nor skips it, and a public profile missing its scope finds no test and fails (infrastructure-ci review).
// The wallet slot of the shell this profile serves: V2's sidebar wallet card, or the rollback header's group.
const v2Shell = !ROLLBACK_SHELL;
const walletPanel = (page: Page) => v2Shell ? page.locator('[data-appv2] aside [data-state]') : page.getByRole('group', { name: 'Wallet connection' });
async function expectWalletAddress(panel: Locator, address: string | RegExp, options?: { timeout: number }) {
  if (v2Shell) await expect(panel.getByText(address, { exact: true })).toHaveCount(1, options);
  else await expect(panel.locator('[data-wallet-address]')).toHaveAttribute('data-wallet-address', address, options);
}
async function expectPhantom(panel: Locator) {
  if (v2Shell) await expect(panel.locator('span[title^="Phantom · "]')).toHaveCount(1);
  else await expect(panel.locator('.header-wallet-provider')).toHaveAttribute('title', 'Phantom');
}

if (process.env.FLOFI_E2E_NETWORK_SCOPE === 'PUBLIC_MAINNET') test('BUILD-FLOFI-BETA-UX-INTELLIGENCE-001: a Google user who signs in gets both wallets in /app automatically, connected and copyable, without Credentials', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: E2E_APP_ORIGIN });
  await setup(page, { google: 'e2e-beta-ux' });
  const before = await privyStats();
  await googleSignIn(page);
  await expect(page.getByRole('heading', { name: 'Add your wallets' })).toHaveCount(0);
  await expect(page).toHaveURL(/\/app$/);
  const header = walletPanel(page);
  // Never "Wallet not connected" while FloFi sets the account's wallets up; then the account's own EVM wallet is connected.
  await expectWalletAddress(header, /^0x[0-9a-f]{40}$/, { timeout: 30_000 });
  await expect(header.getByText('Wallet not connected')).toHaveCount(0);
  if (v2Shell) await expect(header).toHaveAttribute('data-state', 'connected');
  const user = await privyUser({ google: 'e2e-beta-ux' });
  expect(user!.wallets).toHaveLength(2);
  expect(await privyStats()).toMatchObject({ creations: before.creations + 2, signatures: before.signatures });
  const saved = await query<{ ecosystem: string; address: string }>(`SELECT ecosystem, address FROM flofi_account_wallets WHERE provider='privy' AND account_id IN
    (SELECT account_id FROM flofi_account_identities WHERE kind='GOOGLE' AND subject='e2e-beta-ux') ORDER BY ecosystem`);
  expect(saved.map(row => row.ecosystem.toLowerCase())).toEqual(['evm', 'solana']);
  const evm = await header.getByText(/^0x[0-9a-f]{40}$/).innerText();
  expect(saved.map(row => row.address)).toContain(evm);
  // Copy puts the full public address on the clipboard (never the shortened text).
  await header.getByRole('button', { name: 'Copy full address' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(evm);
  await shot(page, 'beta-ux-01-app-wallet-ready');
  // A reload restores the same wallets: nothing new is created, Credentials was never needed.
  await page.reload();
  await expectWalletAddress(header, evm, { timeout: 30_000 });
  expect((await privyUser({ google: 'e2e-beta-ux' }))!.wallets).toEqual(user!.wallets);
});

test('email code sign-in through Privy reaches the existing FloFi account of that address; a wrong code signs nobody in', async ({ page, context }) => {
  // An account from before Privy: its verified email identity, onboarding finished.
  const database = db();
  let accountId: string;
  try {
    const store = createAccountStore(database, 'default'), signed = await store.signIn({ kind: 'email', subject: 'carla@flofi-e2e.test', label: 'carla@flofi-e2e.test' });
    await store.setOnboarding(signed.accountId, 'completed');
    await store.revokeSession(signed);
    accountId = signed.accountId;
  } finally { await database.close(); }
  await setup(page, { email: 'carla@flofi-e2e.test' });
  await page.goto('/login');
  await (await signInMethod(page, 'Email')).click();
  await page.getByLabel('Email address').fill('carla@flofi-e2e.test');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel(/Enter the 6-digit code/).fill('000000');
  await page.getByRole('button', { name: 'Verify and continue' }).click();
  await expect(page.locator('p[role="alert"]')).toHaveText('That code is not valid or has expired. Request a new one.');
  expect(await accountCookie(context)).toBeUndefined();
  await page.getByRole('button', { name: 'Send a new code' }).click();
  await page.getByLabel(/Enter the 6-digit code/).fill('135790');
  await page.getByRole('button', { name: 'Verify and continue' }).click();
  await expect(page).toHaveURL('/app');
  expect(await query<{ kind: string }>('SELECT kind FROM flofi_account_identities WHERE account_id=$1 ORDER BY kind', [accountId])).toEqual([{ kind: 'EMAIL' }, { kind: 'PRIVY' }]);
  expect(await query('SELECT method FROM flofi_account_sessions WHERE account_id=$1 AND revoked_at IS NULL', [accountId])).toEqual([{ method: 'EMAIL' }]);
});

test('HOTFIX-FLOFI-PRODUCTION-RECOVERY-001: a /login page from an earlier deployment says so, signs nobody in and the next attempt completes', async ({ page, context }) => {
  // Production (2026-11-14): a page loaded before a deploy calls the previous deployment's Server Action id; the new deployment answers
  // exactly this (409, x-nextjs-action-not-found). It used to end in "Sign-in did not complete. Try again." on every retry in that tab.
  await setup(page, { email: 'skew@flofi-e2e.test' });
  let refused = 0;
  // Only FloFi's own /login document and its Server Action calls (never the Privy stand-in's routed /__privy-e2e/login).
  await page.route(url => url.pathname === '/login', async route => {
    const request = route.request();
    if (request.method() === 'POST' && request.headers()['next-action'] && refused === 0) {
      refused += 1;
      return route.fulfill({ status: 409, headers: { 'x-nextjs-action-not-found': '1', 'content-type': 'text/plain' }, body: 'Server Action unavailable.' });
    }
    return route.continue();
  });
  await page.goto('/login?returnTo=%2Fapp');
  await (await signInMethod(page, 'Email')).click();
  await page.getByLabel('Email address').fill('skew@flofi-e2e.test');
  await Promise.all([page.waitForResponse(/__privy-e2e\/send-code/), page.getByRole('button', { name: 'Email me a code' }).click()]);
  await page.getByLabel(/Enter the 6-digit code/).fill('135790');
  await page.getByRole('button', { name: 'Verify and continue' }).click();
  // The current deployment's page, saying why; no FloFi session and no Privy session are left behind.
  await expect(page).toHaveURL(/\/login\?error=SIGN_IN_PAGE_OUTDATED&returnTo=%2Fapp$/);
  await expect(page.locator('p[role="alert"]')).toHaveText('FloFi was updated while you were signing in. Nothing was signed in. Sign in again.');
  expect(refused).toBe(1);
  expect(await accountCookie(context)).toBeUndefined();
  expect(await privyAccepts(await privyToken(page))).toBe(false);
  // Signing in again on the reloaded page completes.
  await (await signInMethod(page, 'Email')).click();
  await page.getByLabel('Email address').fill('skew@flofi-e2e.test');
  await Promise.all([page.waitForResponse(/__privy-e2e\/send-code/), page.getByRole('button', { name: 'Email me a code' }).click()]);
  await page.getByLabel(/Enter the 6-digit code/).fill('135790');
  await page.getByRole('button', { name: 'Verify and continue' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  expect(await accountCookie(context)).toBeDefined();
});

test('BETA-UX-INTELLIGENCE: Web3 Wallet sign-in through Privy keeps the account identity and follows a wallet-native switch in the header (T05)', async ({ page }) => {
  const address = `0x${randomBytes(20).toString('hex')}`, replacement = `0x${randomBytes(20).toString('hex')}`;
  await setup(page, { wallet: { address } });
  await page.addInitScript(({ address, replacement }) => {
    const switched = () => window.sessionStorage.getItem('wallet-header:evm-switched') === '1';
    const accounts = () => [switched() ? replacement : address];
    const listeners = new Map<string, Set<(accounts: string[]) => void>>();
    Object.assign(window, {
      ethereum: { isMetaMask: true, request({ method }: { method: string }) {
        if (method === 'eth_accounts') return Promise.resolve(accounts());
        if (method === 'eth_chainId') return Promise.resolve(switched() ? '0xa4b1' : '0x2105');
        return Promise.reject(Error('Only passive wallet methods are allowed'));
      }, on(event: string, listener: (accounts: string[]) => void) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(listener);
      }, removeListener(event: string, listener: (accounts: string[]) => void) { listeners.get(event)?.delete(listener); } },
      switchWalletHeaderAccount() {
        sessionStorage.setItem('wallet-header:evm-switched', '1');
        for (const listener of listeners.get('accountsChanged') ?? []) listener(accounts());
      },
    });
  }, { address, replacement });
  await page.goto('/login');
  await browserWallet(page).click();
  // BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 (P1-05): a wallet sign-in needs no "Add your wallets"; no embedded wallet is created for it.
  await expect(page).toHaveURL('/app');
  const [row] = await query<{ account_id: string }>("SELECT account_id FROM flofi_account_identities WHERE kind='EIP155' AND subject=$1", [address]);
  expect(row).toBeTruthy();
  expect(await query("SELECT 1 FROM flofi_account_wallets WHERE address=$1 AND provider='privy'", [address])).toEqual([]);
  const header = walletPanel(page);
  await expectWalletAddress(header, address);
  await expect(header.getByText(v2Shell ? 'Base' : '· Base', { exact: true })).toBeVisible();
  // Privy's external wallets never become ready (a blocked frame or an outage): the live direct session of the sign-in wallet is shown
  // again after the restore window, never left as "Wallet not connected".
  await page.evaluate(() => (window as unknown as { __FLOFI_PRIVY_E2E__: { setExternalWallets: (snapshot: unknown) => void } })
    .__FLOFI_PRIVY_E2E__.setExternalWallets({ ready: { evm: false, solana: false }, connected: [] }));
  await expectWalletAddress(header, address, { timeout: 10_000 });
  await expect(header.getByText(v2Shell ? 'Base' : '· Base', { exact: true })).toBeVisible();
  await expect(header.getByText('Wallet not connected')).toHaveCount(0);
  if (v2Shell) await expect(header).toHaveAttribute('data-state', 'connected');
  await page.evaluate(() => (window as unknown as { switchWalletHeaderAccount: () => void }).switchWalletHeaderAccount());
  await expectWalletAddress(header, replacement);
  await expect(header.getByText(v2Shell ? 'Arbitrum' : '· Arbitrum', { exact: true })).toBeVisible();
  await page.reload();
  await expectWalletAddress(header, replacement);
  await expect(header.getByText(v2Shell ? 'Arbitrum' : '· Arbitrum', { exact: true })).toBeVisible();
  expect(await query("SELECT 1 FROM flofi_account_identities WHERE kind='EIP155' AND subject=$1", [replacement])).toEqual([]);
});

test('BETA-UX-INTELLIGENCE: Privy Solana login keeps the header on the verified wallet through mixed-wallet hydration, refresh and re-login', async ({ page, context }) => {
  const address = base58Encode(randomBytes(32)), replacement = base58Encode(randomBytes(32)), baseAddress = `0x${randomBytes(20).toString('hex')}`;
  await setup(page, { wallet: { address, chain: 'solana' } });
  await context.addInitScript(({ address, baseAddress, replacement }) => {
    // A previous EVM connection answers immediately. The Solana wallet belongs to Privy's connector, with no direct Phantom session.
    const calls: string[] = [], shown: string[] = [], solanaReads: Array<boolean | undefined> = [];
    const provider = { isMetaMask: true, request({ method }: { method: string }) {
      calls.push(method);
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return Promise.resolve([baseAddress]);
      if (method === 'eth_chainId') return Promise.resolve('0x2105');
      return Promise.reject(Error('Only passive wallet requests are allowed'));
    } };
    Object.assign(window, { privySolanaConnector: {}, ethereum: provider, walletHeaderEvidence: { calls, shown, solanaReads } });
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: {
      provider, info: { uuid: '5d1b0a68-1f19-4c55-8b7f-000000000001', name: 'MetaMask', rdns: 'io.metamask' },
    } }));
    window.addEventListener('eip6963:requestProvider', announce);
    if (sessionStorage.getItem('wallet-header:restore-phantom') === '1') {
      const chains = ['solana:mainnet'], accounts = [{ address, chains, features: ['solana:signTransaction'] }];
      const other = [{ ...accounts[0]!, address: replacement }];
      const listeners = new Set<(event: { accounts: typeof accounts }) => void>();
      const publish = (next: typeof accounts) => { for (const listener of listeners) listener({ accounts: next }); };
      let authorized = false;
      const wallet = { name: 'Phantom', chains, accounts: [], features: {
        'standard:connect': { async connect(options?: { silent?: boolean }) {
          solanaReads.push(options?.silent);
          if (!options?.silent) throw Error('Only a silent Solana reconnect is allowed');
          if (!authorized) publish(other);
          return { accounts: authorized ? accounts : other };
        } },
        'standard:events': { on(_: string, listener: (event: { accounts: typeof accounts }) => void) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        } },
        'solana:signTransaction': { signTransaction: () => { throw Error('Header cannot sign'); } },
      } };
      Object.assign(window, { unlockPrivySolana: () => { authorized = true; publish(accounts); }, switchPrivySolana: () => publish(other) });
      window.addEventListener('wallet-standard:app-ready', event => (event as CustomEvent).detail.register(wallet));
    }
    new MutationObserver(() => {
      // V2 names the provider in the identity's title only, so the title is recorded with the text.
      const slot = document.querySelector('.header-wallet, [data-appv2] aside [data-state]');
      const current = slot ? `${slot.textContent ?? ''} ${slot.querySelector('span[title]')?.getAttribute('title') ?? ''}`.trim() : null;
      if (current && shown.at(-1) !== current) shown.push(current);
    }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['title'] });
  }, { address, baseAddress, replacement });
  const header = walletPanel(page);
  const setSolanaReady = (ready: boolean, selectedAddress = address) => page.evaluate(({ selectedAddress, baseAddress, ready }) => {
    const { __FLOFI_PRIVY_E2E__: driver, privySolanaConnector } = window as unknown as {
      __FLOFI_PRIVY_E2E__: { setExternalWallets: (snapshot: unknown) => void }; privySolanaConnector: object };
    driver.setExternalWallets({ ready: { evm: true, solana: ready }, connected: [
      { ecosystem: 'evm', address: baseAddress, name: 'MetaMask', icon: null, chainId: '0x2105' },
      ...ready ? [{ ecosystem: 'solana', address: selectedAddress, name: 'Phantom', icon: null, chainId: null, connectionRef: privySolanaConnector }] : [],
    ] });
  }, { selectedAddress, baseAddress, ready });
  const signIn = async () => {
    await page.goto('/login');
    await browserWallet(page).click();
    await expect(page).toHaveURL('/app');
  };
  const assertHeader = async () => {
    await setSolanaReady(false);
    await expect(header.getByText('Restoring wallet…')).toBeVisible();
    await setSolanaReady(true);
    await expectWalletAddress(header, address);
    await expectPhantom(header);
    await expect(header.getByText('Solana', { exact: true })).toBeVisible();
    const evidence = await page.evaluate(() => (window as unknown as { walletHeaderEvidence: { calls: string[]; shown: string[] } }).walletHeaderEvidence);
    expect(evidence.shown.join('\n')).not.toMatch(/Base|MetaMask/);
    expect(evidence.calls.filter(method => method !== 'eth_accounts' && method !== 'eth_chainId')).toEqual([]);
  };
  await signIn();
  await assertHeader();
  await page.evaluate(() => sessionStorage.setItem('wallet-header:restore-phantom', '1'));
  await page.reload();
  // On refresh, Privy reports no active Solana account. The exact remembered provider can restore display silently.
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { walletHeaderEvidence: { solanaReads: boolean[] } }).walletHeaderEvidence.solanaReads.length)).toBe(2);
  await page.evaluate(() => (window as unknown as { unlockPrivySolana: () => void }).unlockPrivySolana());
  await expectWalletAddress(header, address);
  await expectPhantom(header);
  await expect(header.getByText('Solana', { exact: true })).toBeVisible();
  const restored = await page.evaluate(() => (window as unknown as { walletHeaderEvidence: { shown: string[]; solanaReads: boolean[] } }).walletHeaderEvidence);
  expect(restored.shown.join('\n')).not.toMatch(/Base|MetaMask/);
  expect(restored.solanaReads).toEqual([true, true, true]);
  await page.evaluate(() => (window as unknown as { switchPrivySolana: () => void }).switchPrivySolana());
  await expectWalletAddress(header, replacement);
  await expect(header.getByText('Solana', { exact: true })).toBeVisible();
  // An explicit switch in Credentials takes precedence over the earlier sign-in wallet and stays selected after refresh.
  await page.goto('/app/credentials');
  await page.getByRole('button', { name: 'Add wallet', exact: true }).and(page.locator('[aria-haspopup="menu"]')).click();
  await page.getByRole('menuitem', { name: 'Connect a wallet you already have', exact: true }).click();
  await page.getByRole('button', { name: 'MetaMask on Ethereum', exact: true }).click();
  await expectWalletAddress(header, baseAddress);
  await expect(header.getByText(v2Shell ? 'Base' : '· Base', { exact: true })).toBeVisible();
  await page.reload();
  await setSolanaReady(true);
  await expectWalletAddress(header, baseAddress);
  await logOut(page);
  await expect(page).toHaveURL('/login');
  await signIn();
  await assertHeader();
  await setSolanaReady(true, replacement);
  await expectWalletAddress(header, replacement);
  await expect(header.getByText('Solana', { exact: true })).toBeVisible();
  await page.reload();
  await setSolanaReady(true, replacement);
  await expectWalletAddress(header, replacement);
});

/**
 * BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): a NEW account's first access opens the four-step tour over the real V2 elements, once consent was
 * answered; Back, Next and Try an example work (the example is written, never sent); completed and skipped are kept for the account across a
 * reload; at phone width the sidebar's steps point at the menu button, and the card stays on screen. V2 only: defined in the public-scope
 * profile (auth-wallets-public), which serves the public network scope; the auth-wallets profile neither runs nor skips it. Each journey is its own test on the suite's
 * guarded browser context (loopback only).
 */
const tourCard = (page: Page) => page.locator('[data-tour-layer] [role="dialog"]');
/** The spotlight's ring is centred on the element; both are measured afresh each time (the page may still settle, e.g. a notice above it). */
async function expectSpotlightOn(page: Page, target: Locator) {
  const ring = page.locator('[data-tour-ring]');
  await expect.poll(async () => {
    const [r, box] = await Promise.all([ring.boundingBox(), target.boundingBox()]);
    if (!r || !box) return `ring ${JSON.stringify(r)} target ${JSON.stringify(box)}`;
    const dx = Math.round(r.x + r.width / 2 - (box.x + box.width / 2)), dy = Math.round(r.y + r.height / 2 - (box.y + box.height / 2));
    return Math.abs(dx) < 8 && Math.abs(dy) < 8 ? 'centred' : `off by ${dx},${dy}: ring ${JSON.stringify(r)} target ${JSON.stringify(box)}`;
  }).toBe('centred');
}
async function expectCardInView(page: Page) {
  const box = (await tourCard(page).boundingBox())!, view = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width); expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
/** The tour stays closed: the start of the conversation is ready and idle, and well past the moment the tour would have opened. */
async function expectNoTour(page: Page) {
  await page.locator('[data-appv2][data-area="chat"] main#workspace[data-ready]').waitFor();
  await page.waitForTimeout(5000);
  await expect(tourCard(page)).toHaveCount(0);
}
async function newAccountAtApp(page: Page, google: string, options: Parameters<typeof setup>[2], { consent = 'answered' }: { consent?: 'answered' | 'unanswered' } = {}) {
  expect(ROLLBACK_SHELL, 'the tour profile must serve V2').toBe(false);
  await setup(page, { google }, { ...options, tour: true });
  await page.goto('/login');
  // The suite visits as a returning visitor who answered the Privacy & Memory notice; the consent-first journey starts without that answer.
  if (consent === 'unanswered') await page.context().clearCookies({ name: PRIVACY_NOTICE_COOKIE });
  // The language cookie is authoritative (the suite starts in English): set it the way the language menu does.
  if (options?.language) await chooseLanguage(page.context(), options.language);
  await (await signInMethod(page, 'Google')).click();
  await expect(page).toHaveURL('/app');
}
if (process.env.FLOFI_E2E_NETWORK_SCOPE === 'PUBLIC_MAINNET') test('ONBOARDING-RESPONSIVE: a new account’s first access opens the tour over real V2 elements, once, after consent (desktop)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await newAccountAtApp(page, 'e2e-tour-desktop', { theme: 'light' }, { consent: 'unanswered' });
  const card = tourCard(page), app = page.locator('[data-appv2]');
  // Consent first: the Privacy & Memory notice is open and the tour waits behind it until it is answered.
  const notice = page.getByRole('dialog', { name: 'Privacy & Memory' });
  await expect(notice).toBeVisible();
  await page.locator('[data-appv2] main#workspace[data-ready]').waitFor();
  await page.waitForTimeout(3000);
  await expect(card).toHaveCount(0);
  await notice.getByRole('button', { name: 'Not now' }).click();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toHaveAccessibleName('Your wallets, in one place');
  await expectSpotlightOn(page, app.locator('[data-tour="wallets"]'));
  await expectCardInView(page);
  // A modal layer: what is under the dim is inert until the tour closes.
  expect(await page.locator('[data-appv2] > aside').evaluate(element => (element as HTMLElement).inert)).toBe(true);
  await card.getByRole('button', { name: 'Next' }).click();
  await expect(card).toHaveAccessibleName('See every step');
  await expectSpotlightOn(page, app.locator('[data-tour="canvas"]'));
  await card.getByRole('button', { name: 'Back' }).click();
  await expect(card).toHaveAccessibleName('Your wallets, in one place');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(card).toHaveAccessibleName('Automate what you repeat');
  await expectSpotlightOn(page, app.locator('[data-tour="automations"]'));
  await card.getByRole('button', { name: 'Next' }).click();
  await expect(card).toHaveAccessibleName('What do you want to do first?');
  await expect(card.getByRole('button', { name: 'Skip' })).toHaveCount(0);
  await expectSpotlightOn(page, app.locator('[data-tour="chat"]'));
  await expectCardInView(page);
  const sent: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.postData()?.includes('What can I do with FloFi?')) sent.push(request.url()); });
  // Held Enter on "Try an example": the example is written, focus goes to the composer, and the key's repeats send nothing.
  await card.getByRole('button', { name: 'Try an example' }).focus();
  await page.keyboard.down('Enter');
  await page.waitForTimeout(1200);
  await page.keyboard.up('Enter');
  await expect(card).toHaveCount(0);
  const composer = app.getByRole('textbox', { name: 'Describe the operation' });
  await expect(composer).toHaveValue('What can I do with FloFi?');
  await expect(composer).toBeFocused();
  await expect(page.locator('[data-appv2]')).toHaveAttribute('data-area', 'chat');
  expect(sent).toEqual([]);
  // Completed: never again for this account in this browser.
  await composer.fill('');
  await page.reload();
  await expectNoTour(page);
});
if (process.env.FLOFI_E2E_NETWORK_SCOPE === 'PUBLIC_MAINNET') test('ONBOARDING-RESPONSIVE: at phone width in Portuguese and dark, the tour points at the menu button, stays on screen, and Escape skips it for good', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await newAccountAtApp(page, 'e2e-tour-phone', { theme: 'dark', language: 'PT' });
  const card = tourCard(page);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toHaveAccessibleName('Suas carteiras, em um só lugar');
  await expect(card).toContainText('Abra o menu para encontrá-las.');
  await expectSpotlightOn(page, page.locator('[data-appv2] [data-tour="menu"]'));
  await expectCardInView(page);
  await card.getByRole('button', { name: 'Próxima' }).click();
  await expect(card).toHaveAccessibleName('Veja cada passo');
  await expectCardInView(page);
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(page.locator('[data-tour="chat"] textarea')).toBeFocused();
  await page.reload();
  await expectNoTour(page);
});

/**
 * BUILD-FLOFI-UX-POLISH-001: a new account completes the home tour, then meets the contextual Canvas tour once (over the real Add step button; the
 * private step only where Cloak is offered); Support replays the tour for the account whatever it did before, over what is on screen, Canvas
 * tour included; Account and sign-in keeps its Log out row whole; Delete account asks in a centred modal dialog that Cancel and Escape dismiss
 * without deleting anything. V2 only (the public profile).
 */
/** Walks a tour to its end, one step at a time (each click waits for the next step or for the tour to close); its step titles. */
async function walkTour(page: Page) {
  const card = tourCard(page), seen: string[] = [];
  await expect(card).toBeVisible({ timeout: 15_000 });
  for (let i = 0; i < 8 && await card.count(); i++) {
    const title = (await card.locator('h2').textContent())!.trim();
    seen.push(title);
    await card.getByRole('button', { name: /^(Next|Done)$/ }).last().click();
    await expect.poll(async () => await card.count() === 0 || (await card.locator('h2').textContent())?.trim() !== title).toBe(true);
  }
  await expect(card).toHaveCount(0);
  return seen;
}
async function openMyAccount(page: Page, section: 'My account' | 'Support') {
  await page.getByRole('button', { name: 'Open wallet menu' }).click();
  await page.getByRole('menuitem', { name: section }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(1);
}
if (process.env.FLOFI_E2E_NETWORK_SCOPE === 'PUBLIC_MAINNET') test('ONBOARDING-RESPONSIVE (UX polish): Support replays the tour, the Canvas tour opens once, Log out stays whole and deletion asks in a dialog', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await newAccountAtApp(page, 'e2e-ux-polish', { theme: 'light' });
  const app = page.locator('[data-appv2]'), card = tourCard(page);
  // The home tour, completed (the example is not taken).
  expect(await walkTour(page)).toEqual(['Your wallets, in one place', 'See every step', 'Automate what you repeat', 'What do you want to do first?']);
  // The first Canvas: the contextual tour over the real Add step button (its private step only where Cloak is offered), once.
  await app.getByRole('button', { name: 'Build on the canvas' }).click();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toHaveAccessibleName('Build your workflow');
  await expectSpotlightOn(page, app.locator('[data-tour="add-step"]'));
  const canvasSteps = await walkTour(page);
  expect(canvasSteps[0]).toBe('Build your workflow');
  expect(canvasSteps.length).toBeLessThanOrEqual(2);
  if (canvasSteps.length === 2) expect(canvasSteps[1]).toBe('Private workflows');
  await page.reload();
  await revealCanvas(page);
  await page.waitForTimeout(5000);
  await expect(card).toHaveCount(0);
  // Support → Product tour: Minha conta closes, the tour starts at its first step over what is on screen, and the Canvas tour follows.
  await openMyAccount(page, 'Support');
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByText('Learn how to use FloFi.')).toBeVisible();
  await panel.getByRole('button', { name: 'Start tour' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  // On the Canvas, the home steps on screen (the sidebar's), then the Canvas tour.
  expect(await walkTour(page)).toEqual(['Your wallets, in one place', 'Automate what you repeat']);
  await expect(card).toHaveAccessibleName('Build your workflow', { timeout: 15_000 });
  expect((await walkTour(page))[0]).toBe('Build your workflow');
  // Account and sign-in, in a short window: the Log out row is whole inside its group, above the danger section (the group never shrinks).
  await page.setViewportSize({ width: 1280, height: 560 });
  await openMyAccount(page, 'My account');
  await page.getByRole('tab', { name: 'Account and sign-in' }).click();
  const logout = panel.getByRole('button', { name: 'Log out' });
  await expect(logout).toBeVisible();
  expect(await logout.evaluate(button => { const group = button.closest('[class*="group"]')!; const row = button.closest('[class*="row"]')!.getBoundingClientRect(), box = group.getBoundingClientRect();
    return row.bottom <= box.bottom + 1 && group.scrollHeight <= group.clientHeight + 1; })).toBe(true);
  // Delete account: a centred modal dialog (focus on Cancel); Escape, then Cancel, dismiss it; the account is untouched.
  const live = "SELECT (SELECT count(*) FROM flofi_accounts)::text AS n, (SELECT count(*) FROM flofi_account_sessions WHERE revoked_at IS NULL)::text AS s";
  const [before] = await query<{ n: string; s: string }>(live);
  const remove = panel.getByRole('button', { name: 'Delete account', exact: true });
  await remove.click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete your account?' });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  const box = (await confirm.boundingBox())!, view = page.viewportSize()!;
  expect(Math.abs(box.x + box.width / 2 - view.width / 2)).toBeLessThan(4);
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Account and sign-in' })).toBeVisible();
  await expect(remove).toBeFocused();
  await remove.click();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  const [after] = await query<{ n: string; s: string }>(live);
  expect(after).toEqual(before);
  expect(await accountCookie(page.context())).toBeTruthy();
});

test('BUILD-FLOFI-UX-FIX-003: the wallet menu and My account open at their final size, signed in or not, and never reflow', async ({ page, context }) => {
  await setup(page, { google: 'e2e-menu' });
  await googleSignIn(page);
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app');
  const menu = page.getByRole('menu', { name: 'Wallet menu', exact: true }), dialog = page.locator('dialog[open]').filter({ has: page.getByRole('tab', { name: 'Account and sign-in' }) });
  const settled = async (surface: Locator) => {
    await expect(surface).toBeVisible();
    const opened = (await surface.boundingBox())!;
    await page.waitForTimeout(1500);
    expect((await surface.boundingBox())!).toEqual(opened);
    return opened;
  };
  const openAndMeasure = async () => {
    await page.getByRole('button', { name: 'Open wallet menu', exact: true }).click();
    const opened = await settled(menu);
    await menu.getByRole('menuitem', { name: 'My account', exact: true }).click();
    const account = await settled(dialog);
    await dialog.getByRole('tab', { name: 'Account and sign-in' }).click();
    return { menu: opened, account };
  };
  const signedIn = await openAndMeasure();
  await expect(dialog.getByRole('tabpanel').getByRole('link', { name: 'Sign in', exact: true })).toHaveCount(0);
  // Signed out (cookie gone): the same menu and dialog at the same size, and the account section offers Sign in.
  await context.clearCookies({ name: 'flofi_account_session' });
  await page.reload();
  const signedOut = await openAndMeasure();
  await expect(dialog.getByRole('tabpanel').getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
  expect(signedOut.menu.width).toBe(signedIn.menu.width); expect(signedOut.account).toEqual(signedIn.account);
});

test('BUILD-FLOFI-UX-FIX-003: Settings opens with its final rows and size — My account when signed in, Sign in otherwise — and never reflows', { tag: '@rollback' }, async ({ page, context }) => {
  await setup(page, { google: 'e2e-menu' });
  await googleSignIn(page);
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app');
  const settings = page.getByRole('button', { name: 'Settings', exact: true }), menu = page.getByRole('group', { name: 'Settings options', exact: true });
  const openAndMeasure = async () => {
    await settings.click();
    await expect(menu).toBeVisible();
    const opened = (await menu.boundingBox())!;
    // The account row exists from the first frame (a placeholder until the shared, prefetched session check answers); nothing is added later.
    expect(await menu.locator('.header-settings-pending, a[href="/app/credentials"], a[href="/login"]').count()).toBe(1);
    await page.waitForTimeout(1500);
    const settled = (await menu.boundingBox())!;
    expect(settled).toEqual(opened);
    return settled;
  };
  const signedIn = await openAndMeasure();
  await expect(menu.getByRole('link', { name: 'My account', exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Sign in', exact: true })).toHaveCount(0);
  await settings.press('Escape');
  // Signed out (cookie gone): the same menu says Sign in, at the same fixed width.
  await context.clearCookies({ name: 'flofi_account_session' });
  await page.reload();
  const signedOut = await openAndMeasure();
  await expect(menu.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'My account', exact: true })).toHaveCount(0);
  expect(signedOut.width).toBe(signedIn.width);
});

test('Disconnect revokes the session, logs out of Privy and lands on /login; Back and a reload never sign anyone in again', async ({ page, context }) => {
  await setup(page, { google: 'e2e-ana' });
  await googleSignIn(page);
  await expect(page).toHaveURL(/\/app$/);
  const session = (await accountCookie(context))!, token = await privyToken(page);
  expect(await privyAccepts(token)).toBe(true);
  const ANA = "account_id IN (SELECT account_id FROM flofi_account_identities WHERE kind='GOOGLE' AND subject='e2e-ana')";
  const live = async () => (await query<{ n: number }>(`SELECT count(*)::int AS n FROM flofi_account_sessions WHERE revoked_at IS NULL AND ${ANA}`))[0]!.n;
  const wallets = async () => (await query<{ n: number }>(`SELECT count(*)::int AS n FROM flofi_account_wallets WHERE ${ANA}`))[0]!.n;
  const [liveBefore, walletsBefore] = [await live(), await wallets()];
  await page.goto('/app/credentials');
  await expect(page.getByRole('region', { name: 'Wallets', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'My wallets' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open wallet menu', exact: true }).click();
  // BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 (P1-04): one session action, no separate Sign out. BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F):
  // signed in, the wallet menu offers it as "Log out"; a wallet-only "Disconnect" is never shown instead.
  const walletMenu = page.getByRole('menu', { name: 'Wallet menu', exact: true });
  await expect(walletMenu.getByRole('menuitem', { name: 'Log out', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: /^(Sign out|Disconnect)$/ }).or(page.getByRole('menuitem', { name: /^(Sign out|Disconnect)$/ }))).toHaveCount(0);
  await page.keyboard.press('Escape');
  await logOut(page);
  await expect(page).toHaveURL('/login');
  expect(await accountCookie(context)).toBeUndefined();
  expect(await privyAccepts(token)).toBe(false);
  expect(await privyToken(page)).toBeNull();
  // This browser's session record is revoked; other browsers of the account keep theirs (Disconnect is per browser).
  expect(await live()).toBe(liveBefore - 1);
  // The old cookie is useless even if replayed: its server-side record is revoked.
  await context.addCookies([{ ...session, sameSite: 'Lax' }]);
  await page.goto('/onboarding/wallets');
  await expect(page).toHaveURL(/\/login/);
  await context.clearCookies({ name: 'flofi_account_session' });
  // Back never shows the signed-in pages again, and /login stays a sign-in page.
  await page.goBack();
  await expect(page.getByRole('region', { name: 'Wallets', exact: true }).getByText('Sign in to save wallet addresses')).toBeVisible({ timeout: 15_000 }).catch(async () => {
    await expect(page).toHaveURL(/\/login/);
  });
  await page.goto('/login');
  await page.reload();
  await expect(signInChoices(page)).toBeVisible();
  expect(await accountCookie(context)).toBeUndefined();
  // Nothing about the account, its wallets or history was deleted.
  expect(await wallets()).toBe(walletsBefore);
});

test('signer pages render Privy from the server render on (no remount, no false "not configured" text)', async ({ page }) => {
  await setup(page, { email: 'keep@flofi-e2e.test' });
  const html = await (await page.request.get('/login')).text();
  expect(html).not.toContain('not configured on this deployment');
  expect(html).not.toContain('Sign-in is unavailable here.');
  // The page stays mounted once loaded: what is typed survives Privy becoming ready, and the document is never reloaded.
  await page.goto('/login');
  await (await signInMethod(page, 'Email')).click();
  await page.getByLabel('Email address').fill('keep@flofi-e2e.test');
  await expect(page.getByRole('button', { name: 'Email me a code' })).toBeEnabled();
  await expect(page.getByLabel('Email address')).toHaveValue('keep@flofi-e2e.test');
  expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type)).toBe('navigate');
});

test('a Privy session left in the browser is never reused by /login on its own', async ({ page, context }) => {
  await setup(page, { google: 'e2e-ana' });
  await googleSignIn(page);
  await expect(page).toHaveURL(/\/app$/);
  const token = await privyToken(page);
  expect(await privyAccepts(token)).toBe(true);
  // The FloFi session ends (cookie gone) while the Privy session stays in this browser.
  await context.clearCookies({ name: 'flofi_account_session' });
  await page.goto('/login');
  await expect(signInChoices(page)).toBeVisible();
  await expect.poll(async () => privyAccepts(token)).toBe(false);
  expect(await accountCookie(context)).toBeUndefined();
  // Not even through a URL that looks like Privy's OAuth return: a session that already existed is ended, never signed in.
  await googleSignIn(page);
  await expect(page).toHaveURL(/\/app$/);
  const second = await privyToken(page);
  expect(await privyAccepts(second)).toBe(true);
  await context.clearCookies({ name: 'flofi_account_session' });
  // Hold the provider's logout response past the readiness timeout. Methods must stay disabled until Privy reports signed out.
  const logout = Promise.withResolvers<void>();
  await page.route('**/__privy-e2e/logout', async route => { await logout.promise; await route.fallback(); });
  // The sign-in choices (their row, which opens Google and Email; and the wallet) stay disabled until Privy reports signed out.
  const google = signInChoices(page);
  try {
    await Promise.all([
      page.waitForRequest('**/__privy-e2e/logout', { timeout: 15_000 }),
      page.goto('/login?privy_oauth_code=e2e-crafted&privy_oauth_state=e2e-crafted'),
    ]);
    await expect(page).toHaveURL('/login');
    await expect(google).toBeDisabled();
    await expect(page.getByRole('alert').filter({ hasText: 'The wallet provider could not be reached' })).toBeVisible();
    await expect(google).toBeDisabled();
    expect(await privyAccepts(second)).toBe(true);
  } finally { logout.resolve(); }
  await expect.poll(async () => privyAccepts(second)).toBe(false);
  await expect(google).toBeEnabled();
  await expect(browserWallet(page)).toBeEnabled();
  await expect(await signInMethod(page, 'Google')).toBeEnabled();
  expect(await accountCookie(context)).toBeUndefined();

  // The test provider never completes a redirect. FloFi abandons the old document, preserving the intended destination for the next attempt.
  const response = await page.goto('/login?returnTo=%2Fapp%2Fcredentials&privy_oauth_code=e2e-unanswered&privy_oauth_state=e2e-unanswered');
  const document = await response!.text();
  expect(document).toContain('data-signing-in="true"');
  expect(document).not.toContain('Create a wallet with email or Google');
  expect(document).not.toContain('aria-label="Sign-in methods"');
  await expect(page.getByText('Signing you in…', { exact: true })).toBeVisible();
  await expect(page).toHaveURL('/login?returnTo=%2Fapp%2Fcredentials&error=PRIVY_SIGN_IN_INTERRUPTED', { timeout: 30_000 });
  await expect(page.getByRole('alert').filter({ hasText: 'Sign-in was interrupted' })).toBeVisible();
  await expect(google).toBeEnabled();
  expect(await accountCookie(context)).toBeUndefined();
});

// --- Privy-backed signing behind FloFi's reviewed-attempt gate (MOCKED loopback mainnet harnesses) ---
const JUPITER_RUN = /^jupiter-[a-f0-9]{32}$/, BASE_TRANSFER_RUN = /^bat-[a-f0-9]{32}$/, SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
function mockedJournal(flow: 'jupiter' | 'base'): string {
  const [gate, journal, prefix] = flow === 'jupiter' ? [process.env.GRYLOO_JUPITER_E2E, process.env.GRYLOO_JUPITER_JOURNAL, 'gryloo-build014-']
    : [process.env.GRYLOO_BASE_MAINNET_E2E, process.env.GRYLOO_BASE_JOURNAL, 'gryloo-base-001-'];
  if (gate !== 'MOCKED_LOOPBACK_ONLY' || !journal?.startsWith(join(tmpdir(), prefix))) throw Error('MOCK_MAINNET_DENIED');
  return journal;
}
const JUPITER_HARNESS = 'http://127.0.0.1:8551';
const jupiterSwapService = () => createJupiterService({ journalDir: mockedJournal('jupiter'), provenance: 'MOCKED', executionEnabled: true,
  rpc: createSolanaRpc(`${JUPITER_HARNESS}/rpc`, true), http: createJupiterHttp(`${JUPITER_HARNESS}/swap/v2/build`, undefined) });
const BASE_HARNESS_ENV = Object.freeze({ GRYLOO_BASE_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY' });
function baseTransferService() {
  const network = CATALOG_NETWORKS.base;
  expect(localCatalogNetworkMode(network, BASE_HARNESS_ENV)).toBe('harness');
  return createRobinhoodTransferService({ journalDir: join(mockedJournal('base'), 'mainnet-transfer'), idPrefix: network.prefixes.transfer, provenance: 'MOCKED',
    rpcs: { [network.chain]: network.rpc('harness', BASE_HARNESS_ENV) }, catalogFor: network.catalogFor('harness'), executionEnabled: network.ownerExecutionEnabled('harness', BASE_HARNESS_ENV) });
}
const managedEvm = () => createManagedWalletEvm({ env: BASE_HARNESS_ENV, mode: network => localCatalogNetworkMode(network, BASE_HARNESS_ENV) });
const baseChain = async (body: Record<string, unknown>) => (await (await fetch('http://127.0.0.1:8562/__harness/chain', { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as { result: unknown }).result;
const definition = (scope: Locator, label: string) => scope.getByRole('term').filter({ hasText: new RegExp(`^${label.replace(/[()]/g, '\\$&')}$`) })
  .locator('xpath=following-sibling::dd[1]');
const jupiterPanel = (page: Page) => page.getByRole('region', { name: 'Jupiter swap', exact: true });
type Answer = { ok: boolean; code?: string; result?: { signedTransaction?: string } };
/** One request through FloFi's own signing path on this page (src/wallet/flofi-privy-signer.ts): FloFi's gate, then Privy's confirmation. */
async function requestThroughFloFi(page: Page, request: Record<string, unknown>): Promise<Answer> {
  await page.waitForFunction(() => Boolean((window as unknown as { __FLOFI_PRIVY_E2E__?: { flofi?: unknown } }).__FLOFI_PRIVY_E2E__?.flofi));
  return page.evaluate(request => (window as unknown as { __FLOFI_PRIVY_E2E__: { flofi: { request(r: unknown): Promise<unknown> } } }).__FLOFI_PRIVY_E2E__.flofi.request(request)
    .then(result => ({ ok: true, result }), (error: Error) => ({ ok: false, code: error.message })), request) as Promise<Answer>;
}
async function signedInWithWallets(page: Page, google: string) {
  await setup(page, { google });
  await googleSignIn(page);
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/onboarding/wallets?create=1');
  for (const ecosystem of ['evm', 'solana'] as const) {
    const create = card(page, ecosystem).getByRole('button', { name: /Create wallet/ }), done = card(page, ecosystem).getByRole('group', { name: /Wallet created/ });
    // Wait until Privy is ready here (Create enabled) or the wallet already exists, then create it once.
    await expect.poll(async () => await done.count() > 0 || await create.isEnabled()).toBe(true);
    if (await done.count() === 0) await create.click();
    await expect(card(page, ecosystem).locator('[data-wallet-address]').first()).toBeVisible();
  }
  const evm = (await card(page, 'evm').locator('[data-wallet-address]').first().getAttribute('data-wallet-address'))!;
  const solana = (await card(page, 'solana').locator('[data-wallet-address]').first().getAttribute('data-wallet-address'))!;
  return { evm, solana };
}

test('a reviewed Solana mainnet swap (Jupiter) is signed by the person’s Privy wallet after FloFi’s gate; FloFi submits and reconciles it', async ({ page }) => {
  const { solana: owner } = await signedInWithWallets(page, 'e2e-dora');
  expect(owner).toMatch(SOLANA_ADDRESS);
  await rm(mockedJournal('jupiter'), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await page.goto('/app');
  await authorSolanaSwap(page);
  await page.getByRole('button', { name: 'Simulate workflow' }).click();
  await openSimulationDetails(page);
  // The person's Privy Solana wallet is offered as "FloFi Wallet" next to Phantom & co.; connecting shares its public address only.
  await chooseSolanaWallet(jupiterPanel(page), 'FloFi Wallet');
  await expect(jupiterPanel(page).locator('p', { hasText: 'Wallet connected:' }).locator('span')).toHaveText(owner);
  await jupiterControl({ action: 'reset', owner });
  await jupiterPanel(page).getByRole('button', { name: 'Simulate swap' }).click();
  await expect(definition(jupiterPanel(page), 'Provider')).toHaveText('Jupiter');
  const runId = await page.evaluate(() => (JSON.parse(localStorage.getItem('gryloo:build014:jupiter') ?? 'null') as { id?: string } | null)?.id ?? '');
  expect(runId).toMatch(JUPITER_RUN);
  // The owner's Review acceptance and Execute's durable attempt (the product UI does not authorize MOCKED results).
  const service = jupiterSwapService(), run = await service.load(runId);
  expect(run).toMatchObject({ provenance: 'MOCKED', review: { owner, chain: JUPITER_SOLANA_MAINNET.chain, cluster: 'mainnet-beta' } });
  await service.review(runId, run.review.commitment, run.review.workflow);
  const { unsignedTransaction } = await service.begin(runId, owner, run.review.workflow);
  const before = await privyStats();

  // Refused before Privy is asked (nothing claimed, nothing signed): one changed byte, the exact bytes without FloFi's binding, Devnet.
  const tampered = Buffer.from(unsignedTransaction, 'base64');
  tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0x01;
  for (const [request, code] of [
    [{ op: 'solana_sign_transaction', address: owner, chain: 'solana:mainnet', transaction: tampered.toString('base64'), signing: { flow: 'jupiter-swap', runId } }, /^FLOFI_WALLET_NO_MATCHING_REVIEW$/],
    [{ op: 'solana_sign_transaction', address: owner, chain: 'solana:mainnet', transaction: unsignedTransaction }, /^FLOFI_WALLET_REQUEST_INVALID$/],
    [{ op: 'solana_sign_transaction', address: owner, chain: 'solana:devnet', transaction: unsignedTransaction, signing: { flow: 'jupiter-swap', runId } },
      /^FLOFI_WALLET_(REQUEST_INVALID|NETWORK_UNSUPPORTED|NO_MATCHING_REVIEW)$/],
  ] as const) expect((await requestThroughFloFi(page, request)).code, JSON.stringify(request.chain)).toMatch(code);
  await expect(privyDialog(page)).toHaveCount(0);
  expect((await privyStats()).signatures).toBe(before.signatures);

  const answered = requestThroughFloFi(page, { op: 'solana_sign_transaction', address: owner, chain: 'solana:mainnet', transaction: unsignedTransaction,
    signing: { flow: 'jupiter-swap', runId } });
  // Privy's confirmation shows FloFi's server summary of the reviewed attempt (built from its own Review), and signs only on Approve.
  const dialog = privyDialog(page);
  await expect(dialog).toContainText('FloFi reviewed strategy');
  await expect(dialog).toContainText('Solana (real funds)');
  await expect(dialog).toContainText('You pay: 10 USDC');
  await expect(dialog).toContainText(`FloFi run ${runId}`);
  expect((await privyStats()).signatures).toBe(before.signatures);
  await shot(page, '07-privy-confirm-solana');
  await dialog.getByRole('button', { name: 'Approve' }).click();
  const answer = await answered;
  expect(answer.ok).toBe(true);
  const signed = Buffer.from(answer.result!.signedTransaction!, 'base64'), unsigned = Buffer.from(unsignedTransaction, 'base64');
  expect(signed.length).toBe(unsigned.length);
  expect(signed.subarray(65).equals(unsigned.subarray(65))).toBe(true);
  expect(signed.subarray(1, 65).some(byte => byte !== 0)).toBe(true);
  expect(await jupiterControl({ action: 'sent' })).toBe(0);
  // One signature per reviewed attempt: the same request again is refused before Privy is asked.
  expect(await requestThroughFloFi(page, { op: 'solana_sign_transaction', address: owner, chain: 'solana:mainnet', transaction: unsignedTransaction,
    signing: { flow: 'jupiter-swap', runId } })).toMatchObject({ ok: false, code: 'FLOFI_WALLET_ALREADY_SIGNED' });
  await expect(privyDialog(page)).toHaveCount(0);
  // FloFi's own submit verifies the signed bytes against the Review, broadcasts them once and reconciles independently.
  let record = await service.submit(runId, answer.result!.signedTransaction!);
  expect(record.attempt).toMatchObject({ state: 'PENDING', signature: base58Encode(signed.subarray(1, 65)) });
  for (let poll = 0; poll < 10 && !record.evidence; poll++) record = await service.observe(runId);
  expect(record).toMatchObject({ verdict: 'RECONCILED', provenance: 'MOCKED', evidenceClass: 'MOCKED', attempt: { state: 'CONFIRMED' } });
  expect(await jupiterControl({ action: 'sent' })).toBe(1);
  expect((await privyStats()).signatures).toBe(before.signatures + 1);
});

test('a reviewed Base mainnet transfer: a test network or other bytes are refused before Privy; Cancel signs nothing; FloFi broadcasts and reconciles', async ({ page }) => {
  const { evm: owner } = await signedInWithWallets(page, 'e2e-dora');
  await page.goto('/app');
  await rm(join(mockedJournal('base'), 'mainnet-transfer'), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await baseChain({ action: 'reset', owner, wei: (10n ** 16n).toString() });
  const service = baseTransferService();
  const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, resourceEdges: [],
    nodes: [createNativeTransferNode('node-002', { chain: 'eip155:8453', amount: '1000000000000000', recipient: '0x3333333333333333333333333333333333333333' })] };
  const simulated = await service.simulate(workflow, owner), runId = simulated.id;
  expect(runId).toMatch(BASE_TRANSFER_RUN);
  await service.review(runId, simulated.review.commitment, workflow);
  const { record: prepared, transaction } = await service.begin(runId, owner, workflow);
  await service.handoff(runId);
  const tx = { from: owner, to: transaction.to, value: transaction.value, data: transaction.data, chainId: transaction.chainId,
    nonce: `0x${BigInt(prepared.attempt!.nonce).toString(16)}`, gas: transaction.gas, maxFeePerGas: transaction.maxFeePerGas, maxPriorityFeePerGas: transaction.maxPriorityFeePerGas };
  const signing = { flow: 'base-mainnet-transfer', runId }, before = await privyStats();

  // Refused before Privy is asked: Base Sepolia (84532), other bytes, no FloFi binding.
  for (const [request, code] of [[{ op: 'evm_sign_transaction', address: owner, tx: { ...tx, chainId: '0x14a34' }, signing }, /^FLOFI_WALLET_(NO_MATCHING_REVIEW|NETWORK_UNSUPPORTED)$/],
    [{ op: 'evm_sign_transaction', address: owner, tx: { ...tx, value: '0x1' }, signing }, /^FLOFI_WALLET_NO_MATCHING_REVIEW$/],
    [{ op: 'evm_sign_transaction', address: owner, tx }, /^FLOFI_WALLET_REQUEST_INVALID$/]] as const) {
    expect((await requestThroughFloFi(page, request)).code).toMatch(code);
  }
  await expect(privyDialog(page)).toHaveCount(0);
  expect((await privyStats()).signatures).toBe(before.signatures);

  // Cancel in Privy's confirmation: a rejection (nothing signed), and that attempt cannot be signed again: simulate again to retry.
  const cancelled = requestThroughFloFi(page, { op: 'evm_sign_transaction', address: owner, tx, signing });
  await expect(privyDialog(page)).toContainText('Base (real funds)');
  await expect(privyDialog(page)).toContainText(`FloFi run ${runId}`);
  await privyDialog(page).getByRole('button', { name: 'Cancel' }).click();
  expect(await cancelled).toMatchObject({ ok: false, code: 'FLOFI_WALLET_REJECTED' });
  expect((await privyStats()).signatures).toBe(before.signatures);
  expect(await requestThroughFloFi(page, { op: 'evm_sign_transaction', address: owner, tx, signing })).toMatchObject({ ok: false, code: 'FLOFI_WALLET_ALREADY_SIGNED' });

  // A fresh reviewed attempt is signed after Approve, then broadcast once by FloFi and reconciled. (The cancelled attempt keeps its nonce
  // reserved, as FloFi's transfer service does until it is proven unsubmitted; the MOCKED journal is reset to start that fresh attempt.)
  await rm(join(mockedJournal('base'), 'mainnet-transfer'), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  const again = await service.simulate(workflow, owner), next = again.id;
  await service.review(next, again.review.commitment, workflow);
  const { record: attempt, transaction: second } = await service.begin(next, owner, workflow);
  await service.handoff(next);
  const tx2 = { from: owner, to: second.to, value: second.value, data: second.data, chainId: second.chainId, nonce: `0x${BigInt(attempt.attempt!.nonce).toString(16)}`,
    gas: second.gas, maxFeePerGas: second.maxFeePerGas, maxPriorityFeePerGas: second.maxPriorityFeePerGas };
  const answered = requestThroughFloFi(page, { op: 'evm_sign_transaction', address: owner, tx: tx2, signing: { flow: 'base-mainnet-transfer', runId: next } });
  await expect(privyDialog(page)).toContainText('You send: 0.001 ETH');
  await shot(page, '08-privy-confirm-base');
  await privyDialog(page).getByRole('button', { name: 'Approve' }).click();
  const answer = await answered;
  expect(answer.ok).toBe(true);
  const raw = answer.result!.signedTransaction!, decoded = decodeSignedEip1559(raw)!;
  // Exactly the nine fields FloFi's gate approved (the signer drops anything else before it returns), signed by the owner.
  expect(decoded.tx).toEqual({ from: owner, to: tx2.to.toLowerCase(), value: BigInt(tx2.value), data: tx2.data.toLowerCase(), chainId: 8453n, nonce: BigInt(tx2.nonce),
    gas: BigInt(tx2.gas), maxFeePerGas: BigInt(tx2.maxFeePerGas), maxPriorityFeePerGas: BigInt(tx2.maxPriorityFeePerGas) });
  const database = db();
  try {
    const store = createAccountStore(database, 'default'), accountId = (await store.walletHolder('evm', owner))!;
    const resolved = await resolveManagedSigning(parseSigningContext({ flow: 'base-mainnet-transfer', runId: next })!, { ecosystem: 'evm', tx: decoded.tx },
      { ...signingDeps(await store.wallets(accountId)), load: async () => await service.load(next), filledBoundedAtSigning: true });
    expect(resolved).toMatchObject({ ok: true, value: { owner, evm: { chainId: 8453 } } });
    const match = (resolved as Extract<typeof resolved, { ok: true }>).value;
    expect(await claimAttempt(store, 'broadcast', match.attempt, match.expiresAtMs)).toBe(true);
    // One broadcast per reviewed attempt.
    expect(await claimAttempt(store, 'broadcast', match.attempt, match.expiresAtMs)).toBe(false);
    expect(await managedEvm().broadcast('0x2105', raw.toLowerCase(), expectedBroadcast(decoded.tx, decoded.hash))).toEqual({ kind: 'HASH', hash: decoded.hash });
  } finally { await database.close(); }
  await service.report(next, { kind: 'HASH', hash: decoded.hash });
  await baseChain({ action: 'mine', blocks: 2 });
  const record = await service.observe(next);
  expect(record).toMatchObject({ verdict: 'RECONCILED', provenance: 'MOCKED', attempt: { state: 'CONFIRMED', transactionHash: decoded.hash } });
  expect((await privyStats()).signatures).toBe(before.signatures + 1);
});

test('a legacy FloFi Wallet (Turnkey) wallet stays listed with its address, export-only, when its account signs in with Privy', async ({ page }) => {
  const address = `0x${randomBytes(20).toString('hex')}`;
  const database = db();
  try {
    const store = createAccountStore(database, 'default'), signed = await store.signIn({ kind: 'google', subject: 'e2e-legacy', label: null });
    await store.setOnboarding(signed.accountId, 'completed');
    await store.setWalletOrganization(signed.accountId, { provider: 'turnkey', organization: 'org-e2e-legacy01', user: 'user-e2e-legacy01', login: 'google' });
    await store.saveWallet(signed.accountId, { ecosystem: 'evm', address, origin: 'generated', provider: 'turnkey', providerName: 'FloFi wallet', providerResource: 'wallet-e2e-legacy01', label: 'EVM wallet' });
    await store.revokeSession(signed);
  } finally { await database.close(); }
  await setup(page, { google: 'e2e-legacy' });
  await googleSignIn(page);
  await expect(page).toHaveURL('/app');
  await page.goto('/app/credentials');
  const legacy = page.getByRole('region', { name: 'Wallets', exact: true }).locator('article', { hasText: address.slice(0, 6) });
  await expect(legacy).toContainText('Legacy FloFi Wallet');
  await expect(legacy).toContainText('Wallets created in the earlier FloFi Wallet can be exported, not used to sign.');
  await page.evaluate(() => { window.open = () => null; });
  await legacy.getByRole('button', { name: /More actions/ }).click();
  await legacy.getByRole('menuitem', { name: /^Export / }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export wallet', exact: true });
  const exportKey = exportDialog.getByRole('button', { name: 'Export private key in FloFi Wallet', exact: true });
  await exportKey.click();
  await expect(exportDialog.getByRole('alert')).toContainText('Allow pop-ups for FloFi');
  await expect(exportKey).toBeEnabled();
  await exportDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.goto('/onboarding/wallets?create=1');
  await expect(card(page, 'evm').locator(`[data-wallet-address="${address}"]`)).toContainText('Legacy FloFi Wallet');
  expect(await query('SELECT provider, origin, export, provider_resource FROM flofi_account_wallets WHERE address=$1', [address]))
    .toEqual([{ provider: 'turnkey', origin: 'GENERATED', export: 'RECOVERY_PHRASE', provider_resource: 'wallet-e2e-legacy01' }]);
});

test('the legacy FloFi Wallet origin serves only its own export-only routes; the product origin holds no wallet key', async ({ page, request }) => {
  expect(WALLET).toMatch(/^http:\/\/localhost:\d+$/);
  expect((await request.get(`${WALLET}/app`)).status()).toBe(404);
  expect((await request.get(`${WALLET}/login`)).status()).toBe(404);
  expect((await request.get(`${E2E_APP_ORIGIN}/wallet`)).status()).toBe(404);
  expect((await request.post(`${WALLET}/wallet`, { headers: { 'next-action': '0'.repeat(42) } })).status()).toBe(404);
  // Nothing new is saved or signed there any more.
  expect((await request.post(`${WALLET}/api/wallet/wallets`, { headers: { origin: WALLET, 'sec-fetch-site': 'same-origin' }, data: { ids: [] } })).status()).toBe(410);
  expect((await request.post(`${WALLET}/api/wallet/sign-context`, { headers: { origin: WALLET, 'sec-fetch-site': 'same-origin' }, data: {} })).status()).toBe(404);
  await setup(page, {});
  await page.goto('/app');
  expect(await page.evaluate(async () => (await indexedDB.databases()).map(database => database.name))).not.toContain('TurnkeyStamperDB');
});

test('the database holds no secret-shaped value for any account', async () => {
  // `export` is a capability label (NONE / RECOVERY_PHRASE / PRIVATE_KEY), not secret material: every other value is scanned.
  const rows = await query<{ row: string }>(`SELECT (to_jsonb(t) - 'export')::text AS row FROM (SELECT * FROM flofi_account_wallets) t UNION ALL
    SELECT to_jsonb(t)::text FROM (SELECT * FROM flofi_account_identities) t UNION ALL SELECT to_jsonb(t)::text FROM (SELECT * FROM flofi_accounts) t
    UNION ALL SELECT to_jsonb(t)::text FROM (SELECT * FROM flofi_account_sessions) t`);
  expect(rows.length).toBeGreaterThan(5);
  // JWT shape (header.payload), not a bare `eyJ` substring — base58 Solana addresses can contain `eYj`.
  for (const { row } of rows) expect(String(row)).not.toMatch(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|mnemonic|private.?key|\bseed\b|secret|0x[0-9a-f]{64}/i);
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The one loopback origin the browser suites serve and visit the reference app on. Playwright's `baseURL`, its
 * `webServer.url`, the Next.js `PORT` and every fixture's same-origin check derive from it.
 *
 * `FLOFI_E2E_APP_PORT` lets CI use an isolated port when another server already holds 3000 on a shared runner; unset
 * keeps the release isolated on 3108. The value is strict: decimal digits without sign, spaces or leading zeros, an unprivileged port
 * (1024–65535), and never one of the suites' own loopback harness or fork ports.
 */
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { PRIVACY_NOTICE_COOKIE, PRIVACY_NOTICE_VERSION } from '../src/domain/privacy-notice.ts';
import { COOKIE_CHOICE_COOKIE, COOKIE_CHOICE_VERSION } from '../src/domain/cookie-choice.ts';
import { LANGUAGE_COOKIE, type Language } from '../src/i18n/language.ts';

export const E2E_DEFAULT_APP_PORT = 3000;
/** Loopback ports the browser suites already bind (MOCKED harnesses, synthetic and replayed forks). */
export const E2E_RESERVED_PORTS: readonly number[] = Object.freeze([8545, 8546, 8547, 8549, 8551, 8552, 8553, 8554, 8555, 8556, 8557, 8560, 8562, 8567, 8581, 8591]);

export function e2eAppPort(value: string | undefined): number {
  if (value === undefined) return E2E_DEFAULT_APP_PORT;
  if (!/^[1-9][0-9]{3,4}$/.test(value)) throw new Error('FLOFI_E2E_APP_PORT_INVALID');
  const port = Number(value);
  if (port < 1024 || port > 65535 || E2E_RESERVED_PORTS.includes(port)) throw new Error('FLOFI_E2E_APP_PORT_INVALID');
  return port;
}
export const e2eAppOrigin = (port: number) => `http://127.0.0.1:${port}`;

export const E2E_APP_PORT = e2eAppPort(process.env.FLOFI_E2E_APP_PORT ?? process.env.FLOFI_E2E_PORT ?? '3108');
export const E2E_APP_ORIGIN = e2eAppOrigin(E2E_APP_PORT);
/**
 * BUILD-PRIVACY-010 P10: the origin the staging Cloak suite's browser uses for the same loopback server: https, under a name Chromium maps
 * to 127.0.0.1 (playwright.cloak.config.ts and its TLS front, e2e/cloak-tls-front.mjs). The pinned Cloak SDK refuses a production-relay
 * build whose Solana RPC is served by this machine, and FloFi's RPC path is same-origin, so that suite cannot run under a loopback name;
 * FloFi in turn serves any other name as https with `Secure` cookies. No public DNS is involved: `.test` never resolves.
 */
export const E2E_CLOAK_PORT = 8591;
export const E2E_CLOAK_ORIGIN = `https://cloak.flofi.test:${E2E_CLOAK_PORT}`;
/** BUILD-FLOFI-PRIVY-UX-001: the card origin of the MOCKED card suite, the same server under its other loopback name (another origin). */
export const E2E_CARD_ORIGIN = `http://localhost:${E2E_APP_PORT}`;
// Preserve release isolation and the earlier harness API; CI's canonical variable takes precedence.
export const APP_PORT = String(E2E_APP_PORT);
export const APP_ORIGIN = E2E_APP_ORIGIN;

/**
 * The shell a suite's server draws at /app. Only the runner's rollback profiles (FLOFI_E2E_ROLLBACK=1, scripts/guarded-release-browser.mjs)
 * ask for the previous one; every other value is an explicit empty switch, so the server is V2 and never inherits a rollback from the host.
 */
export const e2eAppSurface = (rollback: string | undefined): 'legacy' | '' => rollback === '1' ? 'legacy' : '';
export const E2E_APP_SURFACE_ENV: Readonly<Record<string, string>> = { FLOFI_APP_SURFACE: e2eAppSurface(process.env.FLOFI_E2E_ROLLBACK) };

/**
 * BUILD-FLOFI-MAINNET-PRODUCT-001: the app the browser suites serve. The existing suites certify every engine, test networks included, so they run the
 * isolated engineering scope (a local, loopback-only server: FLOFI_NETWORK_SCOPE is ignored on any hosted deployment). A suite that certifies the
 * public product itself sets FLOFI_E2E_NETWORK_SCOPE=PUBLIC_MAINNET and the app runs exactly as deployed: Mainnet only, no opt-in.
 */
export function e2eNetworkScopeEnv(value = process.env.FLOFI_E2E_NETWORK_SCOPE): Record<string, string> {
  if (value === undefined || value === 'ENGINEERING') return { ...E2E_APP_SURFACE_ENV, FLOFI_NETWORK_SCOPE: 'ENGINEERING_TESTNETS' };
  // An explicit empty value: nothing the parent shell exported can opt this server into engineering.
  if (value === 'PUBLIC_MAINNET') return { ...E2E_APP_SURFACE_ENV, FLOFI_NETWORK_SCOPE: '' };
  throw new Error('FLOFI_E2E_NETWORK_SCOPE_INVALID');
}

/**
 * BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: the browser suites visit /app as a returning visitor who already answered the first-access Privacy &
 * Memory notice ("not now": nothing is consented, so no suite's memory or learning changes). The notice's own suite starts without it.
 */
export function answeredPrivacyNotice(origin: string = E2E_APP_ORIGIN) {
  const url = new URL(origin);
  return { cookies: [{ name: PRIVACY_NOTICE_COOKIE, value: `${PRIVACY_NOTICE_VERSION}.NOT_NOW`, domain: url.hostname, path: '/', expires: -1, httpOnly: false,
    secure: url.protocol === 'https:', sameSite: 'Lax' as const }, answeredCookieNotice(origin)], origins: [] };
}
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: the same returning visitor already answered the compact cookie notice ("Reject all": nothing optional runs),
 * so no suite's page carries the bottom-right card over its controls. The notice's own suite starts without it.
 */
export function answeredCookieNotice(origin: string = E2E_APP_ORIGIN) {
  const url = new URL(origin);
  return { name: COOKIE_CHOICE_COOKIE, value: `${COOKIE_CHOICE_VERSION}.REJECTED`, domain: url.hostname, path: '/', expires: -1, httpOnly: false,
    secure: url.protocol === 'https:', sameSite: 'Lax' as const };
}

/**
 * BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): a suite that signs NEW FloFi accounts in, written before the first-access tour existed, visits as
 * someone who already skipped it: the tour's own record (`src/appv2/tour-state.ts`, keyed by the account's opaque scope, which the test cannot
 * compute) reads as skipped in this browser context. Test-only; the product has no such switch. The tour's own test runs without it.
 */
export async function answeredProductTour(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function getItem(this: Storage, key: string) {
      return key.startsWith('flofi:v2-tour:') ? '{"outcome":"SKIPPED"}' : read.call(this, key);
    };
  });
}
/**
 * BUILD-FLOFI-SITE-001: a visitor with no saved language gets the product default (`DEFAULT_LANGUAGE`, English since BUILD-FLOFI-LAUNCH-001). The suites, written against the English
 * interface, visit as a returning visitor who saved English: the product's own `flofi_language` preference, exactly what Preferences writes.
 * The default-language tests start from `answeredPrivacyNotice` alone, and a suite that needs Portuguese still sets it the way a visitor does.
 */
export function returningVisitor(origin: string = E2E_APP_ORIGIN, language: Language | null = 'EN') {
  const state = answeredPrivacyNotice(origin);
  if (!language) return state;
  const url = new URL(origin);
  return { ...state, cookies: [...state.cookies, { name: LANGUAGE_COOKIE, value: language, domain: url.hostname, path: '/', expires: -1, httpOnly: false,
    secure: url.protocol === 'https:', sameSite: 'Lax' as const }] };
}
/**
 * P0 hotfix (locale contract, `src/i18n/language.ts`): choose the interface language the way the language menu does, by writing the
 * authoritative preference cookie (the page aligns its storage mirror to it). A value written to storage alone no longer overrides the cookie
 * every suite starts with (`returningVisitor`), so a suite that needs another language sets it here, then (re)loads the page.
 */
export async function chooseLanguage(context: { addCookies(cookies: readonly Record<string, unknown>[]): Promise<void> }, language: Language,
  origin: string = E2E_APP_ORIGIN): Promise<void> {
  const url = new URL(origin);
  await context.addCookies([{ name: LANGUAGE_COOKIE, value: language, domain: url.hostname, path: '/', expires: -1, httpOnly: false,
    secure: url.protocol === 'https:', sameSite: 'Lax' }]);
}

/**
 * The approved /login (owner, 2026-12-05; `src/appv2/login.tsx`): Google, Apple and Email are offered behind "Create a wallet with email or
 * Google" (one row that opens them; "Sign in with email or Google" in a step-up or while joining accounts), and the wallet sign-in is "Browser wallet" (the provider's own chooser). EN and PT.
 */
export const signInChoices = (page: Page): Locator => page.getByRole('button', { name: /^(Create a wallet with email or Google|Criar carteira com email ou Google|Sign in with email or Google|Entrar com email ou Google)/ });
/** One email/social sign-in method, its row opened first when it is closed. */
export async function signInMethod(page: Page, name: 'Google' | 'Apple' | 'Email'): Promise<Locator> {
  const choices = signInChoices(page);
  if (await choices.getAttribute('aria-expanded') !== 'true') await choices.click();
  return page.getByRole('group', { name: /^(Sign-in methods|Métodos de login)$/ }).getByRole('button', { name, exact: true });
}
/** The wallet sign-in (the wallet provider's own chooser). */
export const browserWallet = (page: Page): Locator => page.getByRole('button', { name: /^(Browser wallet|Carteira do navegador)/ });

/** V2 alone. A restored plan may already have the Canvas open. */
export async function openV2Canvas(page: Page, reload = false) {
  if (reload) await page.reload();
  else await page.goto('/app');
  await revealCanvas(page);
}

export async function revealCanvas(page: Page) {
  const app = page.locator('[data-appv2]');
  const open = app.getByRole('button', { name: /^(Build on the canvas|Montar no canvas|Open canvas|Abrir canvas)$/ });
  const canvas = app.locator('[data-canvas="open"]');
  await open.or(canvas).first().waitFor();
  if (!await canvas.isVisible()) {
    // The start page counts a press only once the shell is interactive, as the previous shell is inert until then: by that time a
    // Canvas this browser remembered is back, so "Build on the canvas" opens it instead of an empty plan. A workflow with a run to show leaves
    // the start page by itself meanwhile.
    await page.locator('[data-appv2][data-area="chat"] main#workspace[data-ready], [data-appv2]:not([data-area="chat"])').first().waitFor();
    await open.click();
  }
  await canvas.waitFor();
}

export async function addStep(page: Page, name: string) {
  await page.getByRole('button', { name: /^(Add step|Adicionar passo)$/ }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

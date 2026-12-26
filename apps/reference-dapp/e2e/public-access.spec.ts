// SPDX-License-Identifier: AGPL-3.0-only
// Public access, legacy account proofs and shared legal navigation. Disposable loopback database and mocked Privy only.
import { test as base, expect, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
import { codeFor, codeHash, linkTokenFor, sha256Hex, tokenIdFor, unsubscribeTokenFor } from '../src/flight/access';
import { E2E_APP_ORIGIN, answeredProductTour, browserWallet, returningVisitor, signInMethod } from './app-origin';

const PRIVY = process.env.FLOFI_PRIVY_EMULATOR_ORIGIN ?? '';
const harness = process.env.FLOFI_ACCOUNT_HARNESS_ORIGIN ?? '';
const WALLET = process.env.FLOFI_E2E_WALLET_ORIGIN ?? '';
const CLIENT_SCRIPT = fileURLToPath(new URL('./privy-emulator-client.js', import.meta.url));
const EMAIL_CODE = '135790';
const allowed = new Set([E2E_APP_ORIGIN, WALLET, harness]);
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

test.beforeAll(() => {
  expect(process.env.FLOFI_AUTH_WALLETS_E2E).toBe('MOCKED_LOOPBACK_ONLY');
  expect(process.env.FLOFI_E2E_PUBLIC_ACCESS).toBe('MOCKED_LOOPBACK_ONLY');
  expect(process.env.FLOFI_E2E_NETWORK_SCOPE ?? 'ENGINEERING').toBe('ENGINEERING');
  expect(process.env.FLOFI_E2E_ACCESS_SECRET).toBeTruthy();
});
// P01: these accounts are new; the first-access tour has its own test (auth-wallets.spec.ts).
test.beforeEach(async ({ context }) => { await answeredProductTour(context); });

const run = `${randomBytes(3).toString('hex')}`;
const ETH_SOL = 'Swap my ETH, bring it to Solana and add liquidity on Orca';

async function query<T>(sql: string, values: unknown[] = []): Promise<T[]> {
  const db = createDatabase({ connectionString: process.env.FLOFI_E2E_DATABASE_URL!, maxConnections: 1 });
  try { return (await db.query(sql, values)).rows as T[]; } finally { await db.close(); }
}
async function privy(page: Page, identity: { email?: string; wallet?: { address: string; chain?: 'ethereum' | 'solana' }; google?: string; googleEmail?: string;
  /** BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: the method a "Link Google" links to the signed-in user. */ link?: { google?: string; googleEmail?: string } }) {
  const context = page.context();
  await context.route(`${E2E_APP_ORIGIN}/__privy-e2e/**`, async route => {
    const path = new URL(route.request().url()).pathname.slice('/__privy-e2e/'.length);
    const response = await fetch(`${PRIVY}/client/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: route.request().postData() ?? '{}' });
    await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
  });
  await context.addInitScript({ path: CLIENT_SCRIPT });
  await context.addInitScript(identity => { (window as unknown as { __FLOFI_PRIVY_E2E_IDENTITY__: unknown }).__FLOFI_PRIVY_E2E_IDENTITY__ = identity; }, identity);
}
async function emailSignIn(page: Page, email: string) {
  await (await signInMethod(page, 'Email')).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel(/Enter the 6-digit code/).fill(EMAIL_CODE);
  await page.getByRole('button', { name: 'Verify and continue' }).click();
}
/** Sign-in goes straight to the requested page; the account then creates its Solana wallet on the page Credentials links, and continues. */
async function createSolanaWalletAndContinue(page: Page) {
  await expect(page).toHaveURL(/\/board/);
  await page.goto('/onboarding/wallets?create=1');
  const card = page.locator('section[data-ecosystem="solana"]'), create = card.getByRole('button', { name: /Create wallet/ });
  await expect.poll(async () => await card.getByRole('group', { name: /Wallet created/ }).count() > 0 || await create.isEnabled()).toBe(true);
  if (await card.getByRole('group', { name: /Wallet created/ }).count() === 0) await create.click();
  await expect(card.locator('[data-wallet-address]').first()).toBeVisible();
  const address = (await card.locator('[data-wallet-address]').first().getAttribute('data-wallet-address'))!;
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  // Onboarding navigates on its own (to /app, or back to /board after "Board now"); wait for it before the next navigation.
  await expect(page).not.toHaveURL(/\/onboarding\//);
  await page.waitForLoadState('load');
  return address;
}
async function signInFromBoard(page: Page, email: string) {
  await page.goto('/login?returnTo=%2Fboard');
  await emailSignIn(page, email);
  // Signed in only once FloFi has left sign-in (straight to /board, for a new account too).
  await expect(page).not.toHaveURL(/\/login/);
  await page.waitForLoadState('load');
}
/**
 * Nothing sideways at this width: the document does not scroll, and (since the page clips its own overflow) every visible heading,
 * text, control and split-flap row of the page lies inside the viewport. Decorative art (aria-hidden) may bleed off the edge.
 */
async function noOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('main h1, main h2, main p, main a, main button, main input, main label, main li, main [role="img"], main [role="timer"]')]
    .filter(element => !element.closest('[aria-hidden="true"]') && element.getClientRects().length > 0)
    .filter(element => { const box = element.getBoundingClientRect(); return box.width > 1 && (box.left < -1 || box.right > innerWidth + 1); })
    .map(element => `${element.tagName.toLowerCase()} “${(element.getAttribute('aria-label') ?? element.textContent ?? '').trim().slice(0, 40)}”`))).toEqual([]);
}
/** The same page at phone widths (the narrowest supported and a common one). */
async function fitsPhones(page: Page) {
  const size = page.viewportSize();
  for (const width of [320, 360]) { await page.setViewportSize({ width, height: 800 }); await noOverflow(page); }
  if (size) await page.setViewportSize(size);
}
/** Evidence: a full-page screenshot of each state, kept with the run's results (CircleCI stores them as artifacts). */
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

/** Language selection is a presentation preference; it never grants campaign or wallet authority. */
async function chooseLanguage(page: Page, value: 'EN' | 'PT', place: 'header' | 'footer' = 'header') {
  const scope = page.locator(place);
  const trigger = scope.getByRole('button', { name: /^(Language|Idioma)$/ });
  await trigger.click();
  await scope.getByRole('menuitem', { name: /^(Language|Idioma)/ }).click();
  await scope.getByRole('menuitemradio', { name: value === 'EN' ? 'English' : 'Português' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', value === 'EN' ? 'en' : 'pt-BR');
}

/** No public aggregate count of people anywhere (BUILD-FLOFI-FLIGHT-LAUNCH-001): page text, server HTML and the anonymous state API. */
const COUNT = /\d[\d.,]*\s*(ON THE LIST|BOARDED|NA LISTA|EMBARCARAM|EMBARCOU)|FOUNDING SEATS LEFT|ASSENTOS FOUNDING RESTANTES|\b(OF|DE) 100\b|\b100 \/ 100\b/i;
async function noCounters(page: Page) {
  // Visible text, every accessible name (split-flap rows carry their whole text as one: a count drawn in flaps is caught there), and the
  // server-rendered HTML.
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(COUNT);
  const labels = await page.locator('[aria-label]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') ?? ''));
  for (const label of labels) expect(label).not.toMatch(COUNT);
  const html = await (await page.request.get(page.url())).text();
  expect(html.replace(/<[^>]+>/g, ' ')).not.toMatch(COUNT);
  const state = await page.evaluate(async () => await (await fetch('/api/board/state')).json() as Record<string, unknown>);
  expect(Object.keys(state)).not.toContain('counters');
  expect(JSON.stringify(state)).not.toMatch(/onList|foundingLeft|foundingTaken|"boarded":\d/);
}

// A pre-existing list entry can still hand an editable request to V2. No campaign enrollment or invitation.
test('email sign-in preserves a pending request as a chat draft without wallet setup', async ({ page }) => {
  const email = `draft-${run}@flofi-e2e.test`;
  await query(`INSERT INTO flight_list_entries (tenant_id, entry_id, email, flight, language, notice)
    VALUES ('default', $1, $2, 'FIRST', 'EN', '2026-11-05')`, [`fle_${randomBytes(16).toString('hex')}`, email]);
  await privy(page, { email });
  await page.goto('/board');
  await noCounters(page);
  await page.locator('#routes').getByRole('button', { name: 'Use this route' }).nth(1).click();
  await expect(page.getByLabel(/Where you’re going/)).toHaveValue(ETH_SOL);
  await page.getByRole('button', { name: 'Board now' }).click();
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fboard%3Fboard%3D1$/);
  await emailSignIn(page, email);
  // A new account goes directly back to the requested board without wallet setup.
  await expect(page.getByRole('heading', { name: 'Add your wallets' })).toHaveCount(0);
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.locator('[data-appv2][data-area="chat"] textarea')).toHaveValue(ETH_SOL);
  await page.goto('/board');
  // No pass without the server's own record of a simulation: a request naming any workflow (or carrying a route) is refused.
  const forged = await page.evaluate(async () => (await fetch('/api/board/pass', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workflowId: 'forged' }) })).json());
  expect(forged).toEqual({ ok: false, code: 'FLIGHT_SIMULATION_NOT_FOUND' });
  expect(await page.evaluate(async () => (await fetch('/api/board/pass', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workflowId: 'x'.repeat(201) }) })).status)).toBe(400);
});

/** An access email's link and code, as the worker would derive and record them (the test inserts the digests the worker would). */
async function accessEmail(email: string, generatedAt = Date.now()) {
  const secret = process.env.FLOFI_E2E_ACCESS_SECRET!, emailId = `fem_${randomBytes(16).toString('hex')}`, tokenId = tokenIdFor(secret, emailId);
  const link = linkTokenFor(secret, emailId), code = codeFor(secret, emailId);
  await query(`INSERT INTO flight_access_tokens (tenant_id, token_id, entry_id, purpose, link_hash, code_hash, created_at, link_expires_at, code_expires_at)
    SELECT 'default', $1, entry_id, 'BOARDING', $2, $3, $5::timestamptz, $5::timestamptz + interval '72 hours', $5::timestamptz + interval '72 hours'
    FROM flight_list_entries WHERE email = $4`, [tokenId, sha256Hex(link), codeHash(secret, tokenId, code), email, new Date(generatedAt).toISOString()]);
  return { link, code, tokenId };
}

test('Existing access proofs: opening the link consumes nothing, Continue proves the address once; a code works on another device; unsubscribe is one click', async ({ browser }) => {
  const FREE = `free-${run}@flofi-e2e.test`, LISTED = `listed-${run}@flofi-e2e.test`, OTHER = `other-${run}@flofi-e2e.test`, CODED = `coded-${run}@flofi-e2e.test`;
  for (const email of [LISTED, CODED]) await query(`INSERT INTO flight_list_entries (tenant_id, entry_id, email, flight, language, notice) VALUES ('default', $1, $2, 'FIRST', 'EN', '2026-11-05')`,
    [`fle_${randomBytes(16).toString('hex')}`, email]);
  const ctx = await browser.newContext({ baseURL: E2E_APP_ORIGIN, storageState: returningVisitor(E2E_APP_ORIGIN) }), page = await ctx.newPage();
  try {
    // Signed in with an address that is not on the list (a different login email): not on the list.
    await privy(page, { email: FREE });
    await signInFromBoard(page, FREE);
    await createSolanaWalletAndContinue(page);
    await page.goto('/board');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Not on the list. Yet.');
    // The email's link: the page only offers "Continue"; a scanner or preview that opens it consumes nothing.
    const { link, tokenId } = await accessEmail(LISTED, Date.now() - 71 * 3_600_000);
    await page.goto(`/board/access#t=${link}`);
    await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();
    expect(await query(`SELECT consumed_at FROM flight_access_tokens WHERE token_id = $1`, [tokenId])).toEqual([{ consumed_at: null }]);
    const scanner = await page.request.get(`/board/access#t=${link}`);
    expect(scanner.status()).toBe(200);
    expect(await query(`SELECT consumed_at FROM flight_access_tokens WHERE token_id = $1`, [tokenId])).toEqual([{ consumed_at: null }]);
    // The page names the address the link proves (masked), before the person confirms.
    await expect(page.locator('main')).toContainText(`This link is for l***@flofi-e2e.test.`);
    await page.setViewportSize({ width: 390, height: 900 });
    await noOverflow(page);
    await shot(page, 'access-continue-390');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Continue' }).click();
    // Proven: the entry is now this account's, and "Board now" continues to /app.
    await expect(page).toHaveURL(/\/app$/);
    expect(await query(`SELECT count(*)::int AS n FROM flight_access_claims c JOIN flight_list_entries e ON e.entry_id = c.entry_id WHERE e.email = $1`, [LISTED])).toEqual([{ n: 1 }]);
    // The link works once: a used link cannot be confirmed again (the page says so and offers a new link).
    await page.goto(`/board/access#t=${link}`);
    await expect(page.locator('p[role="alert"]')).toHaveText('That link or code is not valid. Ask for a new one.');
    await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Send me a link and a code' })).toBeVisible();
  } finally { await ctx.close(); }
  // Another device: signed in there with yet another address, the person types the listed address and the six-digit code.
  const other = await browser.newContext({ baseURL: E2E_APP_ORIGIN, storageState: returningVisitor(E2E_APP_ORIGIN) }), device = await other.newPage();
  try {
    await privy(device, { email: OTHER });
    await signInFromBoard(device, OTHER);
    await createSolanaWalletAndContinue(device);
    await device.goto('/board');
    await expect(device.getByRole('heading', { level: 1 })).toHaveText('Not on the list. Yet.');
    const { code } = await accessEmail(CODED, Date.now() - 16 * 60_000);
    await device.getByLabel('Your beta-list email').fill(CODED);
    await device.getByLabel('6-digit code').fill(code === '000000' ? '111111' : '000000');
    await device.getByRole('button', { name: 'Use code' }).click();
    await expect(device.locator('p[role="alert"]')).toHaveText('That link or code is not valid. Ask for a new one.');
    await device.getByLabel('6-digit code').fill(code);
    await device.getByRole('button', { name: 'Use code' }).click();
    await expect(device.getByRole('heading', { level: 1 })).toHaveText('Say where you’re going.');
    // The "send me a link" form answers the same for any address and never says whether it is listed.
    const ask = (email: string) => device.evaluate(async address => (await fetch('/api/board/access/request', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: address, language: 'EN' }) })).text(), email);
    expect(await ask(`nobody-${run}@flofi-e2e.test`)).toBe(await ask(LISTED));
  } finally { await other.close(); }
  // Unsubscribe: opening the page changes nothing; the click suppresses the recipient of that email.
  const emailId = `fem_${randomBytes(16).toString('hex')}`;
  await query(`INSERT INTO flight_emails (tenant_id, email_id, dedupe_key, template, template_version, category, recipient, language, trigger, not_before, next_attempt_at)
    VALUES ('default', $1, $2, 'NEXT_FLIGHT', 1, 'CAMPAIGN', $3, 'EN', 'browser_test', now() + interval '1 day', now() + interval '1 day')`, [emailId, `e2e:${emailId}`, OTHER]);
  const viewer = await browser.newContext({ baseURL: E2E_APP_ORIGIN, storageState: returningVisitor(E2E_APP_ORIGIN) }), unsub = await viewer.newPage();
  try {
    await unsub.goto(`/board/unsubscribe?t=${unsubscribeTokenFor(process.env.FLOFI_E2E_ACCESS_SECRET!, emailId, OTHER)}`);
    expect(await query(`SELECT count(*)::int AS n FROM flight_email_suppressions`)).toEqual([{ n: 0 }]);
    await unsub.getByRole('button', { name: 'Unsubscribe' }).click();
    await expect(unsub.getByRole('status')).toHaveText('Done. You won’t get Flight FloFi campaign emails any more.');
    expect(await query(`SELECT state, status_reason FROM flight_emails WHERE email_id = $1`, [emailId])).toEqual([{ state: 'CANCELLED', status_reason: 'UNSUBSCRIBED' }]);
    await unsub.goto(`/board/unsubscribe?t=fem_00000000000000000000000000000000.${'0'.repeat(64)}.AAAAAAAAAAAAAAAAAAAAAA`);
    await unsub.getByRole('button', { name: 'Unsubscribe' }).click();
    await expect(unsub.locator('p[role="alert"]')).toHaveText('This unsubscribe link is not valid.');
  } finally { await viewer.close(); }
});

test('public navigation, risk disclosure and persistent language choice', async ({ page, request }) => {
  await page.goto('/board');
  const footer = page.getByRole('navigation', { name: 'Footer navigation' });
  for (const [name, href] of [['Terms', '/terms'], ['Privacy', '/privacy'], ['Risks', '/terms#risks'], ['Discord', 'https://discord.gg/36rEhdUa'], ['X', 'https://x.com/FloFi_xyz']] as const)
    await expect(footer.getByRole('link', { name, exact: true })).toHaveAttribute('href', href);
  for (const path of ['/terms', '/privacy', '/docs/security', '/', '/login']) expect((await request.get(path)).status(), path).toBe(200);
  await expect(page.locator('footer')).toContainText('DeFi involves risk. A simulation does not guarantee price or outcome.');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Board now' })).toHaveCount(0);
  // The compact menu shares the product's persistent language preference.
  await page.goto('/board');
  await chooseLanguage(page, 'PT');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await page.reload();
  await fitsPhones(page);
  await noCounters(page);
  await chooseLanguage(page, 'EN');
  await page.goto('/app');
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'FloFi navigation', exact: true })).toBeVisible();
});

test('compact language menus fit header and footer at phone and desktop widths, persist EN/PT, and support keyboard and pointer dismissal', async ({ page, context }) => {
  await page.goto('/board');
  for (const language of ['EN', 'PT'] as const) {
    if (language === 'PT') await chooseLanguage(page, language);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await noOverflow(page);
      for (const place of ['header', 'footer'] as const) {
        const scope = page.locator(place), trigger = scope.getByRole('button', { name: language === 'PT' ? 'Idioma' : 'Language', exact: true });
        await trigger.scrollIntoViewIfNeeded();
        const box = await trigger.boundingBox();
        expect(box?.width).toBe(44);
        expect(box?.height).toBe(44);
        // A full touch target with no decorative circle or border.
        await expect(trigger).toHaveCSS('border-top-width', '0px');
        await expect(trigger).toHaveCSS('border-radius', '6px');
        // Visual comparison: reconstruct only PR #178's exact trigger declarations on the same isolated page.
        // This is a CSS baseline, not evidence of a historical deployment or a second production build.
        const before = await page.addStyleTag({ content: `button.${await trigger.getAttribute('class')}{
          width:48px!important;border:2px solid rgba(255,255,255,.5)!important;border-radius:999px!important;
          padding:0 8px!important;font-size:24px!important;line-height:1}` });
        await expect(trigger).toHaveCSS('border-top-width', '2px');
        await page.screenshot({ path: test.info().outputPath(`language-${language}-${width}-${place}-pr178-trigger.png`) });
        await before.evaluate(element => element.parentNode?.removeChild(element));
        await expect(trigger).toHaveCSS('border-top-width', '0px');
        await trigger.hover();
        await page.screenshot({ path: test.info().outputPath(`language-${language}-${width}-${place}-hover.png`) });
        await trigger.focus();
        await page.screenshot({ path: test.info().outputPath(`language-${language}-${width}-${place}-focus.png`) });
        await trigger.press('ArrowDown');
        const category = scope.getByRole('menuitem', { name: language === 'PT' ? 'Idioma' : 'Language', exact: true });
        await expect(category).toBeFocused();
        await category.press('ArrowRight');
        const selected = scope.getByRole('menuitemradio', { name: language === 'PT' ? 'Português' : 'English' });
        await expect(selected).toBeFocused();
        await expect(selected).toHaveAttribute('aria-checked', 'true');
        await expect(scope.getByRole('menuitemradio', { checked: true })).toHaveCount(1);
        const panel = scope.locator('[role="menu"]').first(), panelBox = await panel.boundingBox(), anchor = await trigger.boundingBox();
        expect(panelBox!.x).toBeGreaterThanOrEqual(0);
        expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(width);
        if (place === 'footer') expect(panelBox!.y + panelBox!.height).toBeLessThan(anchor!.y);
        else expect(panelBox!.y).toBeGreaterThan(anchor!.y + anchor!.height);
        await page.screenshot({ path: test.info().outputPath(`language-${language}-${width}-${place}-open.png`) });
        await selected.press('End');
        await expect(scope.getByRole('menuitemradio', { name: 'Português' })).toBeFocused();
        await page.keyboard.press('Home');
        await expect(scope.getByRole('menuitemradio', { name: 'English' })).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(scope.getByRole('menuitemradio', { name: 'Português' })).toBeFocused();
        await page.keyboard.press('ArrowLeft');
        await expect(category).toBeFocused();
        await expect(scope.getByRole('menuitemradio')).toHaveCount(0);
        await category.press('Tab');
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await expect(trigger).not.toBeFocused();
        await trigger.focus(); await trigger.press('ArrowDown');
        await expect(category).toBeFocused();
        await category.press('Escape');
        await expect(trigger).toBeFocused();
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await page.screenshot({ path: test.info().outputPath(`language-${language}-${width}-${place}-closed.png`) });
        await trigger.click();
        await scope.getByRole('menuitem', { name: language === 'PT' ? 'Idioma' : 'Language', exact: true }).click();
        // A real pointer outside the panel closes it without stealing focus.
        await scope.click({ position: { x: 2, y: 2 } });
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      }
    }
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', language === 'PT' ? 'pt-BR' : 'en');
  }
  // Selecting from the upward footer menu updates both instances and survives reload.
  await chooseLanguage(page, 'EN', 'footer');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  const compactTouch = await context.browser()!.newContext({ baseURL: E2E_APP_ORIGIN, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    storageState: returningVisitor(E2E_APP_ORIGIN) });
  try {
    const touch = await compactTouch.newPage();
    await touch.route('**/*', route => new URL(route.request().url()).origin === E2E_APP_ORIGIN ? route.continue() : route.abort('blockedbyclient'));
    await touch.goto('/board');
    for (const place of ['header', 'footer'] as const) {
      const scope = touch.locator(place);
      await scope.getByRole('button', { name: /^(Language|Idioma)$/ }).tap();
      await scope.getByRole('menuitem', { name: /^(Language|Idioma)/ }).tap();
      await expect(scope.getByRole('menuitemradio', { name: 'Português' })).toBeVisible();
      await touch.screenshot({ path: test.info().outputPath(`language-390-${place}-touch-open.png`) });
      await scope.getByRole('menuitemradio', { name: 'Português' }).tap();
      await expect(scope.getByRole('button', { name: 'Idioma', exact: true })).toHaveAttribute('aria-expanded', 'false');
      await touch.screenshot({ path: test.info().outputPath(`language-PT-390-${place}-touch.png`) });
    }
  } finally { await compactTouch.close(); }
});

test('Terms and Privacy stay public, display one selected language, and preserve the risk and campaign links', async ({ page }) => {
  for (const language of ['EN', 'PT'] as const) {
    const termsTitle = language === 'PT' ? 'Termos de Uso' : 'Terms of Use', privacyTitle = language === 'PT' ? 'Política de Privacidade' : 'Privacy Policy';
    const termsResponse = await page.goto('/terms');
    expect(termsResponse?.status()).toBe(200);
    if (language === 'PT') await chooseLanguage(page, 'PT');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(termsTitle);
    await expect(page.locator('main')).not.toContainText(language === 'PT' ? 'Terms of Use' : 'Termos de Uso');
    await expect(page.locator('#risks h2')).toHaveText(language === 'PT' ? '6. Riscos' : '6. Risks');
    await expect(page.locator('main')).not.toContainText(language === 'PT' ? 'valor máximo' : 'maximum value');
    await expect(page.locator('main')).toContainText('flofi.xyz@gmail.com');
    await expect(page.locator('footer').getByRole('link', { name: language === 'PT' ? 'Privacidade' : 'Privacy', exact: true })).toHaveAttribute('href', '/privacy');
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 }); await noOverflow(page);
    }
    const privacyResponse = await page.goto('/privacy');
    expect(privacyResponse?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(privacyTitle);
    await expect(page.locator('main')).not.toContainText(language === 'PT' ? 'Privacy Policy' : 'Política de Privacidade');
    await expect(page.locator(language === 'PT' ? '#campanha-flight-flofi' : '#flight-flofi')).toContainText(language === 'PT' ? 'contadores diários' : 'daily counters');
    await expect(page.locator('footer').getByRole('link', { name: language === 'PT' ? 'Termos' : 'Terms', exact: true })).toHaveAttribute('href', '/terms');
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 }); await noOverflow(page);
    }
    await shot(page, `privacy-${language}`);
  }
});

/**
 * BUILD-POST-LAUNCH-CLEANUP-001: the public product has no closed-beta gate. A visitor opens /app (no hop to /board, no BETA_* refusal), and a
 * returning Web3 wallet sign-in opens the same FloFi account again (one account, one more session), with no boarding.
 */
test('public product: /app opens without boarding and a returning wallet sign-in reaches the same account', async ({ page, browser }) => {
  const post = (p: Page, path: string, data: object) => p.evaluate(async ({ path, data }) => {
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    return { status: response.status, body: await response.text() };
  }, { path, data });
  await page.goto('/app');
  await expect(page).toHaveURL('/app');
  await expect(page.locator('[data-appv2]')).toBeVisible();
  const anonymous = await post(page, '/api/build-estimate', {});
  expect(anonymous.status).not.toBe(403);
  expect(anonymous.body).not.toMatch(/BETA_/);

  const address = '11111111111111111111111111111112';
  await privy(page, { wallet: { address, chain: 'solana' } });
  await page.goto('/login?returnTo=%2Fapp');
  await browserWallet(page).click();
  await expect(page).toHaveURL('/app');
  await expect(page.locator('[data-appv2]')).toBeVisible();
  const [owner] = await query<{ account_id: string }>(`SELECT account_id FROM flofi_account_identities WHERE kind = 'SOLANA' AND subject = $1`, [address]);
  expect(owner).toBeTruthy();
  expect(await query('SELECT account_id FROM flight_beta_grants WHERE account_id = $1', [owner!.account_id])).toEqual([]);

  const returning = await browser.newContext({ baseURL: E2E_APP_ORIGIN, storageState: returningVisitor(E2E_APP_ORIGIN) });
  try {
    const later = await returning.newPage();
    await privy(later, { wallet: { address, chain: 'solana' } });
    await later.goto('/login');
    await browserWallet(later).click();
    await expect(later).toHaveURL('/app');
    await expect(later.locator('[data-appv2]')).toBeVisible();
    // One account for the wallet, with a second session of its own (no duplicate account was created).
    expect(await query(`SELECT count(DISTINCT account_id)::int AS n FROM flofi_account_identities WHERE kind = 'SOLANA' AND subject = $1`, [address])).toEqual([{ n: 1 }]);
    expect(await query(`SELECT method FROM flofi_account_sessions WHERE account_id = $1 AND method = 'SOLANA'`, [owner!.account_id])).toEqual([{ method: 'SOLANA' }, { method: 'SOLANA' }]);
    await shot(later, 'public-returning-wallet');
  } finally { await returning.close(); }
});

/**
 * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001 (P0), migrated to the public product by BUILD-POST-LAUNCH-CLEANUP-001: a person who signed in with a Web3
 * wallet and proved their email later signs in with Google (same address). FloFi asks before creating a duplicate; the explicit move (proof of
 * BOTH accounts) closes the empty one, audited; Google is linked to the first account through the sign-in provider and then opens it, with
 * everything that account holds unchanged. A claimed address asking for a link gets its sign-in method by email, with the same public answer.
 */
test('one account across sign-in methods: no silent duplicate, explicit move, linked Google, holdings unchanged, sign-in recovery', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const owner = `owner-${run}@gmail.com`, wallet = `0x${randomBytes(20).toString('hex')}`, google = `owner-g-${run}`;
  const post = (p: Page, path: string, data: object) => p.evaluate(async ({ path, data }) => {
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    return { status: response.status, body: await response.text() };
  }, { path, data });
  // The owner signs in with a Web3 wallet and proves their listed email with an emailed code (a claim this account now holds).
  await query(`INSERT INTO flight_list_entries (tenant_id, entry_id, email, flight, language, notice) VALUES ('default', $1, $2, 'FIRST', 'EN', '2026-11-05')`,
    [`fle_${randomBytes(16).toString('hex')}`, owner]);
  await privy(page, { wallet: { address: wallet } });
  await page.goto('/login?returnTo=%2Fboard');
  await browserWallet(page).click();
  await expect(page).toHaveURL('/board');
  const { code } = await accessEmail(owner);
  expect((await post(page, '/api/board/access/code', { email: owner, code })).status).toBe(200);
  expect((await post(page, '/api/board/board', {})).status).toBe(200);
  const [main] = await query<{ account_id: string }>(`SELECT account_id FROM flofi_account_identities WHERE kind = 'EIP155' AND subject = $1`, [wallet]);
  expect(await query(`SELECT count(*)::int AS n FROM flight_access_claims WHERE account_id = $1`, [main!.account_id])).toEqual([{ n: 1 }]);
  // Everything the account holds (what a retirement checks, and its sign-in identities other than the Google the recovery adds).
  const holdings = async () => {
    const rows: unknown[] = [];
    for (const sql of [
      `SELECT to_jsonb(t) AS row FROM flofi_account_wallets t WHERE account_id = $1 ORDER BY to_jsonb(t)::text`,
      `SELECT to_jsonb(t) AS row FROM flofi_account_recipients t WHERE account_id = $1 ORDER BY to_jsonb(t)::text`,
      `SELECT to_jsonb(t) AS row FROM flight_passes t WHERE account_id = $1 ORDER BY to_jsonb(t)::text`,
      `SELECT to_jsonb(t) AS row FROM flight_access_claims t WHERE account_id = $1 ORDER BY to_jsonb(t)::text`,
      `SELECT kind, subject FROM flofi_account_identities WHERE account_id = $1 AND kind <> 'GOOGLE' ORDER BY kind, subject`,
    ]) rows.push(await query(sql, [main!.account_id]));
    return rows;
  };
  const before = await holdings();

  // Later, the same person signs in with Google (same address): FloFi asks instead of silently creating a second account.
  const later = await browser.newContext({ baseURL: E2E_APP_ORIGIN, storageState: returningVisitor(E2E_APP_ORIGIN) });
  try {
    const duplicate = await later.newPage();
    await privy(duplicate, { google, googleEmail: owner, wallet: { address: wallet }, link: { google, googleEmail: owner } });
    await duplicate.goto('/login?returnTo=%2Fapp');
    await (await signInMethod(duplicate, 'Google')).click();
    const question = duplicate.locator('[data-existing-account="true"]');
    await expect(question).toContainText('This email already belongs to a FloFi account.');
    await expect(question).toContainText('Web3 wallet');
    await expect(question).not.toContainText(wallet);
    await shot(duplicate, 'identity-existing-account-question');
    // Bring this Google sign-in to the first account: the (empty) duplicate is created and its move started, then the first account proves itself.
    await question.getByRole('button', { name: 'Add this sign-in to that account' }).click();
    await expect(duplicate).toHaveURL(/\/login\?move=1$/);
    await expect(duplicate.locator('[data-sign-in-mode="move"]')).toContainText('Sign in to the account that keeps everything');
    await browserWallet(duplicate).click();
    await expect(duplicate).toHaveURL('/account/sign-in-methods');
    const confirm = duplicate.locator('[data-move-confirm="true"]');
    await expect(confirm).toContainText('Close the duplicate account?');
    await expect(confirm).toContainText('o***@gmail.com');
    await shot(duplicate, 'identity-move-confirmation');
    await confirm.getByRole('checkbox', { name: 'I understand the duplicate account will be closed for good.' }).check();
    await confirm.getByRole('button', { name: 'Close it and continue' }).click();
    await expect(duplicate.locator('[data-move-done="true"]')).toContainText('The duplicate account is closed.');
    // No account holds the duplicate's Privy user any more; nothing moved to the first account; the closure is audited.
    expect(await query(`SELECT count(*)::int AS n FROM flofi_account_identities WHERE kind = 'GOOGLE' AND subject = $1`, [google])).toEqual([{ n: 0 }]);
    expect(await query(`SELECT count(*)::int AS n FROM admin_audit_events WHERE kind = 'ACCOUNT_DUPLICATE_RETIRED' AND detail->>'kept' = $1`, [main!.account_id])).toEqual([{ n: 1 }]);
    // Link Google to the first account (a recent sign-in; FloFi's server adopts what the provider linked).
    await duplicate.getByRole('button', { name: 'Link Google' }).click();
    await expect(duplicate.getByRole('status').filter({ hasText: 'Linked. You can now sign in with it.' })).toBeVisible();
    await expect(duplicate.getByRole('list', { name: 'Sign-in methods' })).toContainText('Google');
    await shot(duplicate, 'identity-google-linked');
    expect(await query(`SELECT account_id FROM flofi_account_identities WHERE kind = 'GOOGLE' AND subject = $1`, [google])).toEqual([{ account_id: main!.account_id }]);
  } finally { await later.close(); }

  // Google now opens the first account, straight into the product, with everything it held.
  const returning = await browser.newContext({ baseURL: E2E_APP_ORIGIN, storageState: returningVisitor(E2E_APP_ORIGIN) });
  try {
    const again = await returning.newPage();
    await privy(again, { google, googleEmail: owner });
    await again.goto('/login');
    await (await signInMethod(again, 'Google')).click();
    await expect(again).toHaveURL('/app');
    await expect(again.locator('[data-appv2]')).toBeVisible();
    expect(await query(`SELECT account_id FROM flofi_account_sessions WHERE method = 'GOOGLE' AND account_id = $1 LIMIT 1`, [main!.account_id])).toEqual([{ account_id: main!.account_id }]);
    expect(await holdings()).toEqual(before);
  } finally { await returning.close(); }

  // A claimed address asking for a link gets its sign-in method by email; the public answer is the same as for any address.
  const unknown = await post(page, '/api/board/access/request', { email: `nobody-id-${run}@flofi-e2e.test`, language: 'EN' });
  const listed = `waiting-id-${run}@flofi-e2e.test`;
  await query(`INSERT INTO flight_list_entries (tenant_id, entry_id, email, flight, language, notice) VALUES ('default', $1, $2, 'FIRST', 'EN', '2026-11-05')`,
    [`fle_${randomBytes(16).toString('hex')}`, listed]);
  const waiting = await post(page, '/api/board/access/request', { email: listed, language: 'EN' });
  const recovered = await post(page, '/api/board/access/request', { email: owner, language: 'EN' });
  expect(new Set([unknown, waiting, recovered].map(answer => JSON.stringify(answer))).size).toBe(1);
  expect(await query(`SELECT trigger, template_version FROM flight_emails WHERE recipient = $1 AND template = 'ACCESS_REQUESTED'`, [owner]))
    .toEqual([{ trigger: 'access_recovery', template_version: 100 }]);
});

// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, assertNoFinancialCanvasAction, sendChatCommand } from './fixtures';
import { editorSectionAction, editorSteps, openBuilder, openEditorSection, showMobilePane, expectNoSidewaysScroll, canvasColumn } from './build-entry-navigation';

const widths = [320, 375, 390, 430, 768, 1024, 1440];
async function noOverflow(page: import('@playwright/test').Page) {
  // Right after a client-side navigation one frame can still be mid-transition; the settled layout must not overflow.
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

// A new visitor (no saved language) gets English first (BUILD-FLOFI-LAUNCH-001); the other suites visit with English saved.
test.describe('as a new visitor', () => {
test.use({ savedLanguage: null });
for (const width of widths) {
  // BUILD-FLOFI-LAUNCH-001: `/` is the team-approved launch landing (English first). "Entrar / Open" opens sign-in, from where the builder stays reachable
  // without an account, and the language the visitor chooses there is the product's own preference.
  test(`landing, keyboard navigation and product entry at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Tell FloFi: I want to swap, bridge, deposit, add liquidity or transfer.', exact: true })).toBeVisible();
    await expect(page.locator('.app-shell')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Execute workflow', exact: true })).toHaveCount(0);
    expect(await page.locator('main section[id]').evaluateAll(items => items.map(item => item.id))).toEqual(['top', 'dor', 'como-funciona', 'hoje', 'seguranca', 'perguntas', 'entrar']);
    await expect(page.locator('main')).not.toContainText(/devnet|testnet|sepolia|mock|sandbox|synthetic|simulated.only|test.funds/i);
    await expect(page.locator('a[href*="cluster=devnet"]')).toHaveCount(0);
    // The site's artwork loads lazily; ask every image to load now, then require each to have decoded.
    await page.locator('main img').evaluateAll(images => images.forEach(img => { (img as HTMLImageElement).loading = 'eager'; }));
    await expect.poll(() => page.locator('main img').evaluateAll(images => images
      .filter(img => !(img as HTMLImageElement).complete || (img as HTMLImageElement).naturalWidth === 0)
      .map(img => img.getAttribute('src')))).toEqual([]);
    await expect(page.getByRole('link', { name: 'Docs', exact: true }).first()).toHaveAttribute('href', '/docs');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#conteudo')).toBeFocused();
    await noOverflow(page);
    // Portuguese is one choice away, and the choice is the product's own preference; back to English for the entry below.
    await page.getByRole('button', { name: 'Preferences', exact: true }).click();
    await page.getByRole('radio', { name: 'Português', exact: true }).check();
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'O que dá para pedir hoje.' })).toBeVisible();
    await page.getByRole('button', { name: 'Preferências', exact: true }).click();
    await page.getByRole('radio', { name: 'English', exact: true }).check();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'What you can ask for today.' })).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/devnet|testnet|sepolia|mock|sandbox|synthetic|test.funds/i);
    const entry = page.locator('header a[href="/login"]');
    await expect(entry).toBeVisible();
    await entry.click();
    // BUILD-FLOFI-AUTH-WALLETS-001: the landing opens sign-in first; the builder stays reachable without an account.
    await expect(page).toHaveURL('/login');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await noOverflow(page);
    // The approved /login: its FloFi mark returns to where sign-in began (/app by default), so the builder stays reachable without an account.
    await page.getByRole('link', { name: 'FloFi', exact: true }).click();
    await expect(page).toHaveURL('/app');
    await expect(page.locator('[data-appv2][data-area="chat"] main#workspace[data-ready]')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expectNoSidewaysScroll(page, page.locator('[data-appv2] main#workspace'));
    expect(errors).toEqual([]);
  });
}
});

// P0 approved UX (board 16 §7–§8): touch sizing (44 px targets, a 16 px chat field that keeps mobile browsers from zooming on focus) applies to coarse
// pointers, so these phone-width checks run as a touch screen does (`hasTouch`), not as a narrow mouse window.
test.describe('on a touch screen', () => {
test.use({ hasTouch: true });
for (const width of [320, 375, 390, 430]) {
  test(`the phone's composer, wallet dialog and closed steps answer touch at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await openBuilder(page);
    await showMobilePane(page, 'conversation');
    const input = page.getByLabel('Describe your flow');
    // Two product findings are not certified here: V2 draws this field at 15 px (mobile Safari zooms on focus below 16 px) and its Canvas header
    // buttons at 36 to 40 px (the touch rule is 44 px). The previous shell's 16 px and 44 px are asserted below, on rollback.
    await input.tap();
    await expect(input).toBeFocused();
    await input.fill('Swap 2 USDC to WETH on Base Sepolia slippage 50 bps');
    await page.getByRole('button', { name: 'Send message', exact: true }).tap();
    await expect(page.getByRole('log', { name: 'Conversation' }).locator('.message').last()).toContainText('Swap added to your workflow: 2 USDC');
    await showMobilePane(page, 'plan');
    await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
    const card = page.locator('.build-flow-surface .composer-card');
    expect((await card.boundingBox())!.width).toBeGreaterThanOrEqual(180);
    // The Canvas header's controls never overlap on a phone.
    const controls = page.getByRole('button', { name: /^(Undo|Redo|More plan actions|Add step)$/ });
    await expect(controls).toHaveCount(4);
    const boxes = await controls.evaluateAll(buttons => buttons.map(button => { const { x, y, width, height } = button.getBoundingClientRect(); return { x, y, width, height }; }));
    for (let index = 1; index < boxes.length; index++) {
      const previous = boxes[index - 1]!, current = boxes[index]!;
      expect(current.y >= previous.y + previous.height || current.x >= previous.x + previous.width).toBe(true);
    }
    await expectNoSidewaysScroll(page, canvasColumn(page));
    // Nothing was simulated, so Execute is not eligible. A touch owner has no hover tooltip: tapping the closed step says why, inside the
    // viewport, and opens nothing (aria-disabled: the tap is forced past Playwright's enabled check, as a finger is).
    const execute = editorSectionAction(page, 'Execute');
    await expect(execute).toHaveAccessibleName(/^Execute ?: Simulate the workflow first$/);
    await execute.tap({ force: true });
    const notice = editorSteps(page).getByRole('status');
    await expect(notice).toHaveText('Simulate the workflow first');
    const noticeBox = (await notice.boundingBox())!;
    expect(noticeBox.x).toBeGreaterThanOrEqual(0); expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(width);
    await expect(page.getByRole('main', { name: 'Execution workspace', exact: true })).toHaveCount(0);
    await assertNoFinancialCanvasAction(page);
    // The wallet dialog opens from the sidebar, fits the phone, never edits the plan behind it and closes with Escape.
    await page.getByRole('button', { name: 'Open sidebar', exact: true }).tap();
    await page.getByRole('button', { name: 'Connect Wallet', exact: true }).tap();
    const dialog = page.getByRole('dialog', { name: 'Connect a wallet', exact: true });
    await expect(dialog).toContainText('never approves a transaction');
    const dialogBox = (await dialog.boundingBox())!;
    expect(dialogBox.x).toBeGreaterThanOrEqual(0); expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(width);
    await page.keyboard.press('Delete');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(card).toHaveCount(1);
    await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
    // Focus returns to the control that opened the dialog.
    await expect(page.getByRole('button', { name: 'Connect Wallet', exact: true })).toBeFocused();
  });

  test(`touch controls, proposal and wallet dismissal at ${width}px`, { tag: '@rollback' }, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await openBuilder(page);
    const tools = page.getByRole('toolbar', { name: 'Canvas tools' });
    const pool = tools.getByRole('button', { name: 'Add pool', exact: true });
    await expect(pool).toBeVisible();
    const poolBox = (await pool.boundingBox())!;
    expect(poolBox.width).toBeGreaterThanOrEqual(44);
    expect(poolBox.height).toBeGreaterThanOrEqual(44);
    expect(poolBox.x + poolBox.width).toBeLessThanOrEqual(width);
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (E11): the phone navigation is a Plan / Conversation switch (one pane at a time, both mounted).
    const shortcuts = page.getByRole('navigation', { name: 'Editor navigation' });
    await shortcuts.getByRole('tab', { name: 'Conversation', exact: true }).click();
    await expect(shortcuts.getByRole('tab', { name: 'Conversation', exact: true })).toHaveAttribute('aria-selected', 'true');
    const input = page.getByLabel('Describe your flow');
    await input.focus();
    await expect(input).toBeFocused();
    await expect(input).toHaveCSS('font-size', '16px');
    await input.fill('Swap 2 USDC to WETH on Base Sepolia slippage 50 bps');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    // BUILD-FLOFI-CONVERSATIONAL-001: the chat commits the request at once (no proposal to apply).
    await expect(page.getByRole('log', { name: 'Conversation' }).locator('.message').last()).toContainText('Swap added to your workflow: 2 USDC');
    await shortcuts.getByRole('tab', { name: 'Plan', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Workflow canvas', exact: true })).toBeVisible();
    await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
    const cardBox = (await page.locator('.build-flow-surface .composer-card').boundingBox())!;
    expect(cardBox.width).toBeGreaterThanOrEqual(180);
    // P0 approved UX (board 04): the former "Workflow utilities" group is gone — Undo, Redo and ··· sit in the Canvas header (Duplicate and Delete
    // float above a selected card); those header controls never overlap on a phone either.
    const utilities = page.locator('.build-canvas-head .canvas-head-actions');
    await expect(utilities.getByRole('button')).toHaveCount(3);
    const utilityBoxes = await utilities.getByRole('button').evaluateAll(buttons => buttons.map(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return { x, y, width, height };
    }));
    for (let index = 1; index < utilityBoxes.length; index++) {
      const previous = utilityBoxes[index - 1]!, current = utilityBoxes[index]!;
      expect(current.y >= previous.y + previous.height || current.x >= previous.x + previous.width).toBe(true);
    }
    if (process.env.FLOFI_BRAND_EVIDENCE && [320,390].includes(width)) await page.screenshot({ path: `e2e/visual-evidence/build-brand-ux-001/after-build-${width}.png`, fullPage: true });
    await noOverflow(page);
    await page.getByRole('button', { name: 'Connect Wallet', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect a wallet', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('never approves a transaction');
    const dialogBox = (await dialog.boundingBox())!;
    expect(dialogBox.x).toBeGreaterThanOrEqual(0);
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(width);
    await page.keyboard.press('Delete');
    await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(1);
    await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.build-flow-surface .composer-card')).toHaveClass(/active/);
    await expect(page.getByRole('button', { name: 'Connect Wallet', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    // Board 03b: the drawer's first item is New workflow (the Chat entry), then Editor and Dashboard.
    await expect(page.getByRole('link', { name: 'New workflow', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toBeFocused();
    await openEditorSection(page, 'Simulate');
    await expect(page.getByRole('main', { name: 'Simulation workspace', exact: true })).toBeVisible();
    await page.getByRole('navigation', { name: 'Simulation workspace navigation', exact: true }).getByRole('button', { name: 'Review', exact: true }).click();
    // P0 approved UX (board 06): on a phone the shortcut opens the collapsed Review panel and focuses it (the Simulation Summary sits in its
    // Technical details).
    await expect(page.locator('.review-panel-approved')).toBeFocused();
    await noOverflow(page);
    // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, section 03): nothing was simulated, so Execute is not yet eligible. A touch owner has no hover
    // tooltip: tapping the closed step shows why, inside the phone viewport, and opens nothing (aria-disabled: the tap is forced past
    // Playwright's enabled check, as a finger is).
    const execute = editorSectionAction(page, 'Execute');
    await expect(execute).toHaveAccessibleName(/^Execute ?: Simulate the workflow first$/);
    await execute.tap({ force: true });
    const notice = editorSteps(page).getByRole('status');
    await expect(notice).toHaveText('Simulate the workflow first');
    const noticeBox = (await notice.boundingBox())!;
    expect(noticeBox.x).toBeGreaterThanOrEqual(0); expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(width);
    await expect(page.getByRole('main', { name: 'Simulation workspace', exact: true })).toBeVisible();
    await expect(page.getByRole('main', { name: 'Execution workspace', exact: true })).toHaveCount(0);
    await assertNoFinancialCanvasAction(page);
    await noOverflow(page);
  });
}
});

// BUILD-FLOFI-SITE-001: the approved site has no scroll-driven motion; every section is visible and nothing is pinned.
test('the landing shows every section at once, without pinning', async ({ page }) => {
  await page.goto('/');
  for (const section of await page.locator('main section').all()) expect(await section.evaluate(element => getComputedStyle(element).opacity)).toBe('1');
  expect(await page.locator('main').evaluate(element => [...element.querySelectorAll('*')].filter(item => getComputedStyle(item).position === 'sticky').length)).toBe(0);
});

test('desktop workflow showcase uses the actual builder', async ({ page }) => {
  await openBuilder(page);
  await sendChatCommand(page, 'Swap 2 USDC to WETH on Base Sepolia slippage 50 bps');
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  if (process.env.FLOFI_BRAND_EVIDENCE) await page.screenshot({ path: 'e2e/visual-evidence/build-brand-ux-001/after-build-1440.png', fullPage: true });
});

test('the landing scrolls naturally through its sections with motion allowed', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const id of ['dor', 'como-funciona', 'hoje', 'seguranca', 'perguntas', 'entrar']) {
      await page.locator(`#${id}`).scrollIntoViewIfNeeded();
      await expect(page.locator(`#${id}`)).toBeInViewport();
    }
    await noOverflow(page);
  }
});

test('all migrated product routes remain accessible and sensitive routes retain their headers', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const path of ['/app', '/app/agents', '/app/credentials', '/app/dashboard',
    '/app/dashboard/runs/recovery-audit', '/app/passkeys', '/app/workflows']) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    // Every product route keeps the shell and its navigation.
    await expect(page.locator('[data-appv2]')).toBeVisible();
    await expect(page.locator('[data-appv2] aside').getByRole('link', { name: 'Portfolio', exact: true })).toBeVisible();
    // A record's route tells a visitor without its wallet nothing about it, and offers nothing to sign.
    if (path.includes('/runs/')) await expect(page.locator('main#workspace')).not.toContainText('recovery-audit');
    await expect(page.getByRole('button', { name: /^(Authorize in wallet|Execute workflow)$/ })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Tell FloFi: I want to swap, bridge, deposit, add liquidity or transfer.', exact: true })).toHaveCount(0);
  }
  for (const path of ['/approve', '/connections']) {
    const response = (await page.goto(path))!;
    expect(response.status()).toBe(200);
    const headers = response.headers();
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(headers['cache-control']).toContain('no-store');
    await expect(page.locator('[data-appv2] aside')).toHaveCount(0);
    await expect(editorSteps(page)).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Workflow canvas', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Authorize in wallet', exact: true })).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

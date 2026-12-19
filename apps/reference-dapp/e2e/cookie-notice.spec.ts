// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: the compact cookie notice. A first visit shows a small card at the bottom right (no backdrop, no modal, no
 * full-width banner) with the Privacy Policy and Cookie Policy links and "Reject all" / "Accept all"; the answer is kept in a first-party cookie,
 * the server stops rendering the notice and it never comes back. Every other suite visits as a returning visitor who already answered.
 */
import { expect, test, type Page } from '@playwright/test';
import { E2E_APP_ORIGIN, returningVisitor } from './app-origin';
import { COOKIE_CHOICE_COOKIE } from '../src/domain/cookie-choice';

const firstVisit = () => { const state = returningVisitor(E2E_APP_ORIGIN); return { ...state, cookies: state.cookies.filter(cookie => cookie.name !== COOKIE_CHOICE_COOKIE) }; };
test.use({ storageState: firstVisit() });
const notice = (page: Page) => page.getByRole('region', { name: 'Cookie preferences' });
const answer = async (page: Page) => (await page.context().cookies()).find(cookie => cookie.name === COOKIE_CHOICE_COOKIE) ?? null;

test('a first visit shows the compact card at the bottom right; Reject all is kept and the notice never returns', async ({ page }) => {
  await page.goto('/');
  const card = notice(page);
  await expect(card).toBeVisible();
  await expect(card).toContainText('We never use advertising cookies.');
  await expect(card.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy');
  await expect(card.getByRole('link', { name: 'Cookie Policy' })).toHaveAttribute('href', '/privacy#privacy-10');
  const box = (await card.boundingBox())!, viewport = page.viewportSize()!;
  expect(viewport.width - (box.x + box.width)).toBeGreaterThanOrEqual(8);
  expect(viewport.width - (box.x + box.width)).toBeLessThanOrEqual(24);
  expect(viewport.height - (box.y + box.height)).toBeLessThanOrEqual(24);
  expect(box.width).toBeLessThanOrEqual(360);
  // No modal and no backdrop: the page behind it stays usable.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(card).toHaveCSS('position', 'fixed');
  await card.getByRole('button', { name: 'Reject all' }).click();
  await expect(card).toHaveCount(0);
  // The page writes document.cookie; the browser's store receives it asynchronously (as privacy-notice.spec.ts reads it).
  await expect.poll(async () => (await answer(page))?.value ?? null).toBe('2.REJECTED');
  expect(await answer(page)).toMatchObject({ path: '/', sameSite: 'Lax' });
  // A visitor who answered never sees it again, on any page.
  for (const path of ['/', '/privacy']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await expect(notice(page)).toHaveCount(0);
  }
});

test('Accept all is kept too, and the Cookie Policy link opens the policy\'s Cookies section', async ({ page }) => {
  await page.goto('/privacy');
  const card = notice(page);
  await card.getByRole('link', { name: 'Cookie Policy' }).click();
  await expect(page).toHaveURL(/\/privacy#privacy-10$/);
  await expect(page.locator('#privacy-10')).toContainText('Cookies');
  await notice(page).getByRole('button', { name: 'Accept all' }).click();
  await expect(notice(page)).toHaveCount(0);
  await expect.poll(async () => (await answer(page))?.value ?? null).toBe('2.ACCEPTED');
  await page.reload();
  await expect(notice(page)).toHaveCount(0);
});

test('on a phone the notice stays a compact card above the bottom edge, with both answers reachable, in light and dark', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['light', 'dark'] as const) {
    await page.addInitScript(value => { try { localStorage.setItem('flofi.theme', value); } catch { /* ignored */ } }, theme);
    await page.goto('/privacy');
    const card = notice(page), box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(390 - (box.x + box.width)).toBeGreaterThanOrEqual(8);
    expect(844 - (box.y + box.height)).toBeLessThanOrEqual(16);
    expect(box.height).toBeLessThan(260);
    for (const name of ['Reject all', 'Accept all']) {
      const button = (await card.getByRole('button', { name }).boundingBox())!;
      expect(button.height).toBeGreaterThanOrEqual(44);
    }
  }
});

test('Portuguese visitors read the notice in Portuguese', async ({ page, context }) => {
  await context.addCookies([{ name: 'flofi_language', value: 'PT', url: E2E_APP_ORIGIN }]);
  await page.goto('/privacy');
  const card = page.getByRole('region', { name: 'Preferências de cookies' });
  await expect(card.getByRole('button', { name: 'Rejeitar todos' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Aceitar todos' })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Política de Cookies' })).toHaveAttribute('href', '/privacy#privacy-10');
});

test('legacy consent never enables analytics, and withdrawing stops future observations', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/analytics') calls.push(request.method());
  });
  await page.context().addCookies([{ name: COOKIE_CHOICE_COOKIE, value: '1.ACCEPTED', url: E2E_APP_ORIGIN }]);
  await page.goto('/privacy');
  await expect(notice(page)).toBeVisible();
  expect(calls).toEqual([]);
  await notice(page).getByRole('button', { name: 'Accept all' }).click();
  await expect.poll(() => calls).toEqual(['POST']);
  await page.getByRole('button', { name: 'Change cookie preferences' }).click();
  await notice(page).getByRole('button', { name: 'Reject all' }).click();
  await expect.poll(() => calls).toEqual(['POST', 'DELETE']);
  await page.reload();
  await page.waitForLoadState('networkidle');
  expect(calls).toEqual(['POST', 'DELETE']);
  expect((await page.context().cookies()).some(c => c.name.endsWith('flofi_measure'))).toBe(false);
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UX-POLISH-001 (P04): every section of V2 at a phone's, a tablet's and a desktop's width, in both themes: nothing wider than the screen, no control outside
 * it, no word cut without its ellipsis. Light in English, dark in Portuguese. The sections hold little: long lists, the Canvas and the Execute card have suites of their own. Runs on the `automations` harness (loopback, fixture prices, disposable PostgreSQL); the wallet only proves itself, nothing is signed.
 *
 * FLOFI_UX_EVIDENCE_DIR=<dir> also saves a picture of each (local evidence only, never set in CI).
 */
import type { Page } from '@playwright/test';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet.ts';
import { fixtureSnapshot } from '../src/test-utils/portfolio-snapshot-fixture';
import { assertAutomationHarness } from './automation-fixtures';
import { chooseLanguage } from './app-origin';
import { chooseTheme } from './build-entry-navigation';
import { test, expect, expectAutomationSession } from './fixtures';
import { installJourneyWallet, walletRequests } from './journey-fixtures';

const EVIDENCE = process.env.FLOFI_UX_EVIDENCE_DIR ?? null;
const WIDTHS = [[320, 740], [390, 844], [768, 1024], [1024, 768], [1440, 900]] as const;
const SECTIONS = [['home', '/app'], ['portfolio', '/app/dashboard'], ['plans', '/app/workflows'], ['automations', '/app/automations'], ['agents', '/app/agents'], ['credentials', '/app/credentials']] as const;

/** What does not fit: the page or its main column scrolling sideways, a visible control past the screen's edge (unless a box of its own scrolls it), and text cut with no ellipsis. */
export const misfits = (page: Page) => page.evaluate(() => {
  const found: string[] = [], root = document.documentElement, main = document.querySelector<HTMLElement>('main#workspace, [data-area] main') ?? document.body;
  if (root.scrollWidth > innerWidth) found.push(`page ${root.scrollWidth} > ${innerWidth}`);
  // V2's frame hides what overflows sideways, so its boxes are asked: a hidden overflow is still one.
  for (let at: HTMLElement | null = main; at; at = at.parentElement) if (at.clientWidth && at.scrollWidth > at.clientWidth + 1) found.push(`frame ${at.scrollWidth} > ${at.clientWidth}`);
  const said = (element: Element) => `${element.tagName.toLowerCase()} "${(element.textContent ?? '').trim().slice(0, 50)}"`;
  const scrolled = (element: Element) => { for (let at = element.parentElement; at; at = at.parentElement) if (/auto|scroll/.test(getComputedStyle(at).overflowX) && at.scrollWidth > at.clientWidth) return true; return false; };
  /** Kept for a screen reader only (a phone's table head). */
  const unseen = (element: Element) => { for (let at: Element | null = element; at; at = at.parentElement) { const style = getComputedStyle(at); if (style.position === 'absolute' && style.clip !== 'auto') return true; } return false; };
  for (const element of main.querySelectorAll<HTMLElement>('*')) {
    const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    if (!box.width || !box.height || style.visibility === 'hidden' || element.closest('.sr-only, [inert], [aria-hidden="true"], .react-flow') || box.height <= 1 || box.width <= 1 || unseen(element)) continue;
    const own = [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim());
    if ((own || element.matches('a, button, input, select, textarea, img, svg')) && !scrolled(element) && (box.right > innerWidth + 1 || box.left < -1)) found.push(`outside ${said(element)} ${Math.round(box.left)}–${Math.round(box.right)}`);
    const card = element.parentElement!.closest('li, section, p, td')?.getBoundingClientRect();
    if (element.matches('span, strong, small, a, button') && card && !scrolled(element) && box.right > card.right + 1 && style.position !== 'absolute') found.push(`past its box ${said(element)}`);
    if (own && element.scrollWidth > element.clientWidth + 1 && style.display !== 'inline' && /hidden|clip/.test(style.overflowX) && style.textOverflow !== 'ellipsis' && !element.matches('input, select, textarea')) found.push(`cut ${said(element)}`);
  }
  return [...new Set(found)];
});

test.beforeAll(() => assertAutomationHarness());
test('every section fits a phone, a tablet and a desktop, light and dark', async ({ page, networkGuard }) => {
  test.setTimeout(240_000);
  const owner = createTestWallet(), address = owner.address.toLowerCase();
  await installJourneyWallet(page, [owner], { chain: '0x14a34' });
  await page.route('**/api/dashboard/portfolio', route => route.fulfill({ json: { ok: false, code: 'PORTFOLIO_BUSY' } }));
  await page.route('**/api/dashboard/positions', route => route.fulfill({ json: { ok: true, value: [] } }));
  await page.route('**/api/dashboard/snapshot', route => { const snapshot = fixtureSnapshot();
    return route.fulfill({ json: { ok: true, snapshot: { ...snapshot, wallets: snapshot.wallets.map((wallet, i) => i === 0 ? { ...wallet, address } : wallet) }, omittedWallets: 0, bitcoin: 'NONE' } }); });
  await page.goto('/app/automations');
  await expectAutomationSession(page, page.getByRole('region', { name: 'Automations', exact: true }), owner.address);
  const wrong: Record<string, string[]> = {};
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 }); await page.goto('/app/dashboard'); await chooseTheme(page, theme);
    if (theme === 'dark') await chooseLanguage(page.context(), 'PT');
    for (const [name, path] of SECTIONS) {
      await page.goto(path); await page.waitForLoadState('networkidle');
      for (const [width, height] of WIDTHS) {
        await page.setViewportSize({ width, height }); await page.waitForTimeout(150);
        const found = await misfits(page); if (found.length) wrong[`${name} ${theme} ${width}`] = found;
        if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/${name}-${theme}-${width}.png` });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  }
  expect(wrong).toEqual({});
  expect((await walletRequests(page)).filter(method => /send|signTypedData/i.test(method))).toEqual([]);
  networkGuard.assertClean();
});

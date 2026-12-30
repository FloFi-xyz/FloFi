// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UX-POLISH-001 (P04): every section of V2 at a phone's, a tablet's and a desktop's width, in both themes: nothing wider than the screen, no control outside
 * it, no word cut without its ellipsis. Light in English, dark in Portuguese. The sections hold little: long lists, the Canvas and the Execute card have suites of their own. Runs on the `automations` harness (loopback, fixture prices, disposable PostgreSQL); the wallet only proves itself, nothing is signed.
 *
 * FLOFI_UX_EVIDENCE_DIR=<dir> also saves a picture of each (local evidence only, never set in CI).
 */
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet.ts';
import { fixtureSnapshot } from '../src/test-utils/portfolio-snapshot-fixture';
import { assertAutomationHarness } from './automation-fixtures';
import { chooseLanguage } from './app-origin';
import { chooseTheme } from './build-entry-navigation';
import { test, expect, expectAutomationSession } from './fixtures';
import { installJourneyWallet, walletRequests } from './journey-fixtures';
import { misfits } from './misfits';

const EVIDENCE = process.env.FLOFI_UX_EVIDENCE_DIR ?? null;
const WIDTHS = [[320, 740], [390, 844], [768, 1024], [1024, 768], [1440, 900]] as const;
const SECTIONS = [['home', '/app'], ['portfolio', '/app/dashboard'], ['plans', '/app/workflows'], ['automations', '/app/automations'], ['agents', '/app/agents'], ['credentials', '/app/credentials']] as const;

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

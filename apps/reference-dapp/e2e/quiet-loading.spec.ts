// SPDX-License-Identifier: AGPL-3.0-only
// Owner request of 2026-12-23: a page never shows one text while it loads and another when it is done. Every text a person can see on V2's pages from the first paint on is recorded
// while their reads are held back, so a loading line, an early "none" or a figure that changes is caught however short it is. Closed replay: invented answers, no wallet request.
import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { fixtureSnapshot } from '../src/test-utils/portfolio-snapshot-fixture';
import { installJourneyWallet } from './journey-fixtures';

const HELD_MS = 1_200;
const held = () => new Promise(resolve => setTimeout(resolve, HELD_MS));
/** Every different text drawn in the page's main region, in order. What only a screen reader gets (clipped to one pixel) is not drawn. */
async function recordTexts(page: Page) {
  await page.addInitScript(() => {
    const seen: string[] = []; (window as unknown as { seenTexts: string[] }).seenTexts = seen;
    const read = () => {
      const root = document.querySelector('main#workspace'); if (!root) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), parts: string[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const box = node.parentElement!.getBoundingClientRect(), text = node.textContent!.replace(/\u00a0/g, ' ').trim();
        if (text && box.width > 1 && box.height > 1) parts.push(text);
      }
      const text = parts.join(' '); if (text && text !== seen.at(-1)) seen.push(text);
    };
    new MutationObserver(read).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  return () => page.evaluate(() => (window as unknown as { seenTexts: string[] }).seenTexts);
}
const LOADING = /Loading|Checking|Reading|Restoring|Scanning|Refreshing/;

test('Agents: the answer takes its place once, with no loading line and no early "none"', async ({ page, networkGuard }) => {
  await page.route('**/api/app/reads?read=*', async route => {
    const read = new URL(route.request().url()).searchParams.get('read');
    const value = read === 'assistants' ? { ok: true, value: { endpoint: 'https://flofi.xyz/api/mcp', connected: [] } } : read === 'connections' ? { ok: true, value: { links: [], approvals: [] } } : null;
    if (!value) return route.fallback();
    await held(); await route.fulfill({ json: { ok: true, value } });
  });
  const texts = await recordTexts(page); await page.goto('/app/agents');
  const waiting = page.getByRole('region', { name: 'Requests waiting for your signature', exact: true }), before = await waiting.boundingBox();
  await expect(waiting).toContainText('No request is waiting.'); await expect(page.getByRole('region', { name: 'Connected agents', exact: true })).toContainText('No agent connected yet.');
  // The box is where it was, as tall as it was.
  expect(await waiting.boundingBox()).toEqual(before);
  const seen = await texts(); expect(seen.filter(text => LOADING.test(text))).toEqual([]); expect(seen.length, seen.join('\n---\n')).toBeLessThanOrEqual(3);
  networkGuard.assertClean();
});

test('Portfolio: no other total, label or state comes before the figures', async ({ page, networkGuard }) => {
  const owner = createTestWallet(), address = owner.address.toLowerCase(); await installJourneyWallet(page, [owner], { chain: '0x2105' });
  await page.route('**/api/dashboard/portfolio', route => route.fulfill({ json: { ok: false, code: 'PORTFOLIO_BUSY' } }));
  await page.route('**/api/dashboard/positions', route => route.fulfill({ json: { ok: true, value: [] } }));
  await page.route('**/api/dashboard/snapshot', async route => { await held(); const snapshot = fixtureSnapshot();
    await route.fulfill({ json: { ok: true, snapshot: { ...snapshot, wallets: snapshot.wallets.map((wallet, i) => i === 0 ? { ...wallet, address } : wallet) }, omittedWallets: 0, bitcoin: 'NONE' } }); });
  const texts = await recordTexts(page); await page.goto('/app/dashboard');
  const lead = page.getByRole('region', { name: 'Net worth', exact: true }), assets = page.getByRole('region', { name: 'Assets', exact: true }).first();
  await expect(lead).toBeVisible(); const before = [await lead.boundingBox(), (await assets.boundingBox())?.y];
  await expect(lead).toContainText('$5,662.00');
  // The figure takes the place that was kept for it: nothing above the assets moves.
  expect([await lead.boundingBox(), (await assets.boundingBox())?.y]).toEqual(before);
  const seen = await texts(), early = seen.filter(text => !text.includes('$5,662.00'));
  expect(early.filter(text => /\$|Total balance|Partial|Not known/.test(text))).toEqual([]); expect(early.filter(text => LOADING.test(text))).toEqual([]);
  networkGuard.assertClean();
});

test('Saved plans: nothing under the heading until the list is known, and then all of it', async ({ page, networkGuard }) => {
  await installJourneyWallet(page, [createTestWallet()], { chain: '0x2105' });
  // The list is a server action of this page: held back, and then answered by the page's own server.
  await page.route('**/app/workflows', async route => { if (route.request().method() === 'POST') await held(); await route.fallback(); });
  const texts = await recordTexts(page); await page.goto('/app/workflows');
  await expect(page.getByRole('button', { name: /Save an operation you repeat/ })).toBeVisible();
  const seen = await texts(); expect(seen.filter(text => LOADING.test(text))).toEqual([]);
  // The invitation never stands alone first: whatever the read says is there with it.
  expect(seen.filter(text => text.includes('Save an operation you repeat')).length, seen.join('\n---\n')).toBe(1);
  networkGuard.assertClean();
});

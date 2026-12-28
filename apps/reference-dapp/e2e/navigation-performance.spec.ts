// SPDX-License-Identifier: AGPL-3.0-only
/**
 * FLOFI-PRODUCT-FIX-013 (measurement): what opening each page of a verified wallet costs, and what coming back to the tab (a wallet's own window takes the focus and gives it back) does to
 * the next visit. Runs on the `automations` browser profile (disposable PostgreSQL, fixture prices, loopback reads; nothing is signed but the ownership message). Every request of the app
 * waits LATENCY_MS, the same on every build, so a read made twice or a queue of Server Actions shows as it does over a network.
 *
 * A manual measurement, not part of a CI browser profile: run it on the base and on the branch with the same environment. Written to `.tmp/navigation-performance-<FLOFI_PERF_LABEL>.json`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page, Request } from '@playwright/test';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet.ts';
import { fixtureSnapshot } from '../src/test-utils/portfolio-snapshot-fixture';
import { assertAutomationHarness } from './automation-fixtures';
import { test, expect, expectAutomationSession } from './fixtures';
import { installJourneyWallet } from './journey-fixtures';

const LATENCY_MS = 150, SAMPLES = 3;
const PAGES = [['Portfolio', '/app/dashboard'], ['Automations', '/app/automations'], ['Agents', '/app/agents'], ['Credentials', '/app/credentials'], ['Saved plans', '/app/workflows']] as const;
const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
/** The app's own data requests: its GET routes and its Server Actions (a page's code and its RSC payload are not reads). */
const nameOf = (request: Request): string | null => {
  const url = new URL(request.url());
  if (request.method() === 'POST' && request.headers()['next-action']) return `action:${request.headers()['next-action']!.slice(0, 8)}`;
  return url.pathname.startsWith('/api/') ? `${url.pathname.slice(5)}${url.searchParams.get('read') ? `:${url.searchParams.get('read')}` : ''}${url.searchParams.get('scope') ? `:${url.searchParams.get('scope')}` : ''}` : null;
};
/** The page has its answer: its region is drawn and holds no words of a wait (they are in the document from the start, for a screen reader). */
const settled = (page: Page, heading: string) => page.waitForFunction(title => {
  const main = document.querySelector('main#workspace');
  return Boolean(main && [...main.querySelectorAll('h1')].some(item => item.textContent?.includes(title)) && !/Loading|Checking|Reading your|Restoring|Scanning|Refreshing/.test(main.textContent ?? ''));
}, heading, { polling: 'raf', timeout: 30_000 });

/**
 * How much of the page is there before any answer can be: the share of the words of its settled content that the frame at 100 ms holds, with every read delayed LATENCY_MS (150). `ms` waits for
 * every background read to end, so it does not tell content drawn at once and refreshed behind from a page that waits.
 */
const watch = (page: Page) => page.evaluate(() => {
  const frames: { at: number; text: string }[] = [], start = performance.now(); (window as unknown as { __frames: typeof frames }).__frames = frames;
  const look = () => { const text = document.querySelector('main#workspace')?.textContent ?? ''; if (frames.at(-1)?.text !== text) frames.push({ at: performance.now() - start, text }); if (performance.now() - start < 3_000) requestAnimationFrame(look); };
  look();
});
const drawnEarly = (page: Page) => page.evaluate(() => {
  const frames = (window as unknown as { __frames: { at: number; text: string }[] }).__frames, words = (text: string) => new Set(text.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const last = [...words(frames.at(-1)!.text)], early = words(frames.filter(frame => frame.at <= 100).at(-1)?.text ?? '');
  return Math.round(100 * last.filter(word => early.has(word)).length / last.length);
});

test.describe('navigation performance (measurement)', () => {
  test.beforeAll(() => assertAutomationHarness());
  test('opening, moving between and coming back to the pages of a verified wallet', async ({ page }) => {
    test.setTimeout(240_000);
    const owner = createTestWallet(), address = owner.address.toLowerCase();
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    await page.goto('/app/automations');
    await expectAutomationSession(page, page.getByRole('region', { name: 'Automations', exact: true }), owner.address);
    const delayed = async () => { await new Promise(resolve => setTimeout(resolve, LATENCY_MS)); };
    await page.route(url => url.pathname.startsWith('/api/') || url.pathname.startsWith('/app'), async route => { if (nameOf(route.request())) await delayed(); await route.fallback(); });
    await page.route('**/api/dashboard/portfolio', async route => { await delayed(); await route.fulfill({ json: { ok: false, code: 'PORTFOLIO_BUSY' } }); });
    await page.route('**/api/dashboard/positions', async route => { await delayed(); await route.fulfill({ json: { ok: true, value: [] } }); });
    await page.route('**/api/dashboard/snapshot', async route => { await delayed(); const snapshot = fixtureSnapshot();
      await route.fulfill({ json: { ok: true, snapshot: { ...snapshot, wallets: snapshot.wallets.map((wallet, i) => i === 0 ? { ...wallet, address } : wallet) }, omittedWallets: 0, bitcoin: 'NONE' } }); });
    let seen: string[] = [];
    page.on('request', request => { const name = nameOf(request); if (name) seen.push(name); });
    const measure = async (heading: string, open: () => Promise<unknown>, quietMs: number) => {
      seen = []; const start = Date.now(); await open(); await settled(page, heading);
      const ms = Date.now() - start, before = seen.length; await page.waitForTimeout(quietMs);
      const counts: Record<string, number> = {}; for (const name of seen) counts[name] = (counts[name] ?? 0) + 1;
      return { ms, readsUntilUseful: before, reads: seen.length, repeated: Object.values(counts).reduce((sum, count) => sum + count - 1, 0),
        sessionReads: seen.filter(name => /-session$/.test(name)).length, counts, drawnAt100: null as number | null };
    };
    const link = (name: string) => page.getByRole('navigation', { name: 'Main', exact: true }).getByRole('link', { name: new RegExp(`^${name}`) });
    const back = () => page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
    type Sample = Awaited<ReturnType<typeof measure>>;
    const summary: Record<string, { cold: Sample[]; returned: Sample[] }> = {};
    for (const [name, path] of PAGES) {
      const cold: Sample[] = [];
      for (let i = 0; i < SAMPLES; i++) cold.push(await measure(name, () => page.goto(path, { waitUntil: 'commit' }), 1_200));
      summary[name] = { cold, returned: [] };
    }
    // Every page was visited; the tab is left and come back to; each page is opened again. The address, not the pointer, opens it, so no early read of a hover hides the wait.
    for (const [name] of PAGES) { await link(name).focus(); await page.keyboard.press('Enter'); await settled(page, name); }
    for (let i = 0; i < SAMPLES; i++) for (const [name] of PAGES) {
      await link('Agents').focus(); await page.keyboard.press('Enter'); if (name === 'Agents') { await link('Saved plans').focus(); await page.keyboard.press('Enter'); await settled(page, 'Saved plans'); } else await settled(page, 'Agents');
      await back(); await page.waitForTimeout(600);
      const sample = await measure(name, async () => { await watch(page); await link(name).evaluate(element => (element as HTMLElement).click()); }, 500);
      summary[name]!.returned.push({ ...sample, drawnAt100: await drawnEarly(page) });
    }
    const settings: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      await page.goto('/app/agents'); await settled(page, 'Agents'); await page.waitForTimeout(600);
      await page.getByRole('button', { name: 'Open wallet menu' }).click();
      const start = Date.now(); await page.getByRole('menuitem', { name: 'My account' }).click();
      const panel = page.locator('dialog[open]'); await panel.getByRole('tab', { name: 'Account and sign-in' }).click();
      await page.waitForFunction(() => { const dialog = document.querySelector('dialog[open]'); return dialog && !/Checking your FloFi session/.test(dialog.textContent ?? ''); }, undefined, { polling: 'raf' });
      settings.push(Date.now() - start);
    }
    const rows = Object.fromEntries(Object.entries(summary).map(([name, { cold, returned }]) => [name, Object.fromEntries(([['cold', cold], ['returned', returned]] as const).map(([kind, samples]) =>
      [kind, { ms: median(samples.map(s => s.ms)), reads: median(samples.map(s => s.reads)), repeated: median(samples.map(s => s.repeated)), sessionReads: median(samples.map(s => s.sessionReads)), drawnAt100: kind === 'cold' ? null : median(samples.map(s => s.drawnAt100!)) }]))]));
    const result = { latencyMs: LATENCY_MS, rows, settingsMs: median(settings), samples: summary };
    mkdirSync('.tmp', { recursive: true });
    writeFileSync(`.tmp/navigation-performance-${process.env.FLOFI_PERF_LABEL ?? 'build'}.json`, JSON.stringify(result, null, 2));
    console.log('NAVIGATION_PERFORMANCE', JSON.stringify({ rows, settingsMs: result.settingsMs }));
    expect(Object.keys(rows)).toHaveLength(PAGES.length);
  });
});

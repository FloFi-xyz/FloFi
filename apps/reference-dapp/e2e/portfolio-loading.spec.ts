// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UX-POLISH-001 (P05, measurement): what the Portfolio shows, and when, while each of its reads takes its own time. The connected wallets' balances answer
 * first, the whole portfolio and the positions later, and the execution history last: nothing on the page may wait for a read it does not draw. Times are measured inside
 * the page from the navigation. Runs on the `automations` browser profile (loopback only); every figure is a fixture and nothing is signed.
 *
 * A manual measurement, not part of a CI browser profile: run it on the base and on the branch. Written to `.tmp/portfolio-loading-<FLOFI_PERF_LABEL>.json`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet.ts';
import { fixtureSnapshot } from '../src/test-utils/portfolio-snapshot-fixture';
import { test, expect } from './fixtures';
import { installJourneyWallet } from './journey-fixtures';

const SAMPLES = 5, WAIT = { balances: 400, snapshot: 6_000, positions: 1_500, history: 2_500 } as const;
const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

test('Portfolio: when the structure, the balances and the whole portfolio are on screen', async ({ page }) => {
  test.setTimeout(120_000);
  const owner = createTestWallet(), address = owner.address.toLowerCase(), later = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  await installJourneyWallet(page, [owner], { chain: '0x2105' });
  await page.route('**/api/dashboard/portfolio', async route => { await later(WAIT.balances); await route.fulfill({ json: { ok: true, portfolio: { format: 'flofi.wallet-portfolio.v2', observedAt: '2026-12-20T12:00:00.000Z',
    accounts: [{ ecosystem: 'evm', address }],
    networks: [{ id: 'base', name: 'Base', chain: 'eip155:8453', chainId: 8453, ecosystem: 'evm', status: 'READ', provenance: 'PUBLIC_MAINNET', observedAt: '2026-12-20T12:00:00.000Z', block: '1', slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null }],
    holdings: [{ networkId: 'base', network: 'Base', chain: 'eip155:8453', symbol: 'USDC', name: 'USD Coin', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, units: '100000000', displayUnits: '100000000', displayBasis: 'RAW', unavailableCode: null,
      native: false, provenance: 'PUBLIC_MAINNET', price: { usd: '1', source: 'CHAINLINK', observedAt: '2026-12-20T11:59:00.000Z' }, valueUsd: '100.00', logo: null }],
    pricedTotalUsd: '100.00', unpricedCount: 0, unlisted: 0, priceSource: 'CHAINLINK', mocked: false } } }).catch(() => undefined); });
  await page.route('**/api/dashboard/positions', async route => { await later(WAIT.positions); await route.fulfill({ json: { ok: true, value: route.request().headers()['x-flofi-account'] ? [] : [{ namespace: 'eip155', address }] } }).catch(() => undefined); });
  await page.route('**/api/dashboard/snapshot', async route => { await later(WAIT.snapshot); const snapshot = fixtureSnapshot();
    await route.fulfill({ json: { ok: true, snapshot: { ...snapshot, wallets: snapshot.wallets.map((wallet, i) => i === 0 ? { ...wallet, address } : wallet) }, omittedWallets: 0, bitcoin: 'NONE' } }).catch(() => undefined); });
  await page.route('**/api/dashboard/history?**', async route => { await later(WAIT.history); await route.fallback(); });
  await page.addInitScript(() => {
    const marks: Record<string, number> = {}; (window as unknown as { __marks: typeof marks }).__marks = marks;
    const seen = (name: string, there: boolean) => { if (there) marks[name] ??= Math.round(performance.now()); };
    const look = () => {
      const main = document.querySelector('main#workspace'), table = main?.querySelector('table');
      seen('structure', Boolean(main?.querySelector('h1') && [...main.querySelectorAll('h2')].some(item => item.textContent === 'Assets')));
      seen('balances', Boolean(table?.querySelector('tbody tr')));
      seen('whole', (table?.querySelectorAll('tbody tr').length ?? 0) > 1);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  const samples: Record<string, number>[] = [], requests: Record<string, number>[] = [];
  page.on('request', request => { const { pathname, searchParams } = new URL(request.url()), current = requests.at(-1), name = [pathname, searchParams.get('read')].filter(Boolean).join(':'); if (current && pathname.startsWith('/api/')) current[name] = (current[name] ?? 0) + 1; });
  for (let i = 0; i < SAMPLES; i++) {
    requests.push({});
    await page.goto('/app/dashboard', { waitUntil: 'commit' });
    await page.waitForFunction(() => (window as unknown as { __marks?: Record<string, number> }).__marks?.whole !== undefined, undefined, { timeout: 30_000 });
    samples.push(await page.evaluate(() => (window as unknown as { __marks: Record<string, number> }).__marks));
  }
  const result = { waits: WAIT, median: Object.fromEntries(['structure', 'balances', 'whole'].map(name => [name, median(samples.map(sample => sample[name]!))])), samples, requests: requests.at(-1) };
  mkdirSync('.tmp', { recursive: true });
  writeFileSync(`.tmp/portfolio-loading-${process.env.FLOFI_PERF_LABEL ?? 'build'}.json`, JSON.stringify(result, null, 2));
  console.log('PORTFOLIO_LOADING', JSON.stringify(result));
  expect(samples).toHaveLength(SAMPLES);
});

// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from './fixtures';
import { chooseTheme as theme, openHarnessHost, expectNoSidewaysScroll } from './build-entry-navigation';
import { build } from 'vite';
import { appModuleStub } from './app-module-stub';
import { transferMessagesUnavailable } from './transfer-messages-unavailable';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { reviewOwner } from '../src/test-utils/review-fixture';

// The real workspace, projections and shell run against explicit, isolated deferred reads.
// Server reads and wallet signing are replaced only in this browser fixture bundle.
let bundle: string, bundleCss: string;
const other = '0x' + '2'.repeat(40), errors = new WeakMap<Page, string[]>();
test.beforeAll(async () => {
  const compiled = '../node_modules/next/dist/compiled/', aliases: Record<string, string> = {};
  for (const [name, path] of Object.entries({ 'node:crypto': 'crypto-browserify/index.js', buffer: 'buffer/index.js', 'node:buffer': 'buffer/index.js', stream: 'stream-browserify/index.js', events: 'events/events.js', string_decoder: 'string_decoder/string_decoder.js', util: 'util/util.js', vm: 'vm-browserify/index.js', process: 'process/browser.js' })) {
    aliases[name] = fileURLToPath(new URL(`${compiled}${path}`, import.meta.url));
  }
  const result = await build({ root: fileURLToPath(new URL('../../../', import.meta.url)), configFile: false, logLevel: 'error', resolve: { alias: aliases },
    plugins: [transferMessagesUnavailable, { name: 'isolated-dashboard-acceptance-reads', enforce: 'pre',
      resolveId(id) {
        // BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (PERF-01): one record's reads moved to a GET route client; the same isolated fixture serves them.
        if (id.endsWith('/app/dashboard-action') || id.endsWith('/app/dashboard-reads')) return '\0dashboard-acceptance-reads';
        if (id.endsWith('/state/build009-wallet-store')) return '\0dashboard-acceptance-wallet';
        if (id.endsWith('/app/wallet-session-action')) return '\0dashboard-acceptance-signing';
        // KAN-158: the way from a run's page back to the conversation that keeps its workflow. Here nobody has one.
        if (id.endsWith('/app/conversation-action') || id.endsWith('/app/run-record-action')) return '\0dashboard-acceptance-resume';
      },
      load(id) {
        if (id === '\0dashboard-acceptance-reads') return appModuleStub(['dashboard-action', 'dashboard-reads'], 'export const dashboardSnapshot = (account, cursor) => window.flofiWorkspaceAcceptance.read(account, null, cursor); export const dashboardRunDetail = (account, runId) => window.flofiWorkspaceAcceptance.read(account, runId); export const runHistoryDisposition = async () => ({ ok: true, disposition: "VISIBLE" }); export const changeRunHistory = () => { throw Error("Unexpected fixture history mutation"); };');
        if (id === '\0dashboard-acceptance-resume') return appModuleStub(['conversation-action', 'run-record-action'], 'export const conversationOfWorkflow = async () => ({ ok: true, value: null }); export const sentRunsOfWorkflow = async () => ({ ok: true, value: [] });');
        if (id === '\0dashboard-acceptance-wallet') return 'export const useBuild009Wallet = () => ({}); export const injected = () => null;';
        if (id === '\0dashboard-acceptance-signing') return appModuleStub(['wallet-session-action'], 'export const walletSignInChallenge = () => { throw new Error("Unexpected fixture signing"); }; export const walletSignIn = walletSignInChallenge; export const walletSessionStatus = () => { throw new Error("Unexpected fixture session read"); }; export const solanaSessionStatus = walletSessionStatus;');
      },
    }],
    define: { 'process.env.NODE_ENV': '"production"', __dirname: '"/"', global: 'globalThis' },
    build: { write: false, minify: false, rolldownOptions: { transform: { inject: { Buffer: ['buffer', 'Buffer'], process: 'process' } } },
      lib: { entry: fileURLToPath(new URL('../src/test-utils/dashboard-workspace-acceptance-harness.tsx', import.meta.url)), name: 'FloFiFinalDashboardAcceptance', formats: ['iife'] } } });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(output => 'output' in output ? output.output : []);
  const entry = outputs.find(output => output.type === 'chunk' && output.isEntry);
  bundleCss = outputs.filter(output => output.type === 'asset' && output.fileName.endsWith('.css')).map(output => output.type === 'asset' ? String(output.source) : '').join('\n');
  if (!entry || entry.type !== 'chunk') throw new Error('Final Dashboard acceptance bundle missing');
  bundle = entry.code;
});
async function mount(page: Page, details = false) {
  await page.evaluate(value => {
    const main = document.querySelector<HTMLElement>('.app-shell > .main')!;
    for (const child of Array.from(main.children)) (child as HTMLElement).style.display = 'none';
    const root = document.createElement('div'); main.append(root);
    const acceptance = (window as unknown as { FloFiFinalDashboardAcceptance: { mount(element: HTMLElement): void; mountDetails(element: HTMLElement): void } }).FloFiFinalDashboardAcceptance;
    acceptance[value ? 'mountDetails' : 'mount'](root);
  }, details);
  // React renders after `mount` returns, and the harness offers its controls from its first render: nothing reads them before that.
  await page.waitForFunction(value => Boolean(value ? window.flofiRunDetailAcceptance : window.flofiWorkspaceAcceptance), details);
}
const workspace = (page: Page) => page.locator('.main > div:visible .dashboard-workspace');
/** BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: the history list (paging, refresh, wallet changes) now renders in Your workflows. */
const records = (page: Page) => page.evaluate(() => window.flofiWorkspaceAcceptance.view('records'));
async function reads(page: Page, count: number) {
  await expect.poll(() => page.evaluate(() => window.flofiWorkspaceAcceptance.requests().length)).toBe(count);
}
test.beforeEach(async ({ page }) => {
  const found: string[] = []; errors.set(page, found); page.on('pageerror', error => found.push(error.message));
  await openHarnessHost(page); await theme(page, 'light');
  await page.route('**/__ux006e-acceptance.js', route => route.fulfill({ contentType: 'application/javascript', body: bundle }));
  await page.addStyleTag({ content: bundleCss });
  await page.addScriptTag({ url: '/__ux006e-acceptance.js' }); await mount(page); await reads(page, 1);
});
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });
// P0 approved UX (board 11): the records are rows of Your workflows' one list (`.ux-workflow-rows`); a row's Open names its workflow
// ("Open record: Swap"), and "No workflows executed yet" is the list's empty line.
test('loads all 75 history records in bounded pages, keeps loaded records during a failed page and retries the same cursor',async({page})=>{
  await records(page);
  const index=workspace(page),rows=index.locator('.ux-workflow-rows > li'),more=index.getByRole('button',{name:'Load more history',exact:true});
  await page.evaluate(()=>window.flofiWorkspaceAcceptance.respond(0,'page')); await expect(rows).toHaveCount(25);
  await more.click(); await reads(page,2);
  await expect(index.getByRole('button',{name:'Loading execution history…',exact:true})).toBeDisabled();
  await page.evaluate(()=>window.flofiWorkspaceAcceptance.respond(1,'unavailable')); await expect(rows).toHaveCount(25);
  await expect(index.getByRole('status')).toContainText('Try again');
  await more.click(); await reads(page,3); await page.evaluate(()=>window.flofiWorkspaceAcceptance.respond(2,'page')); await expect(rows).toHaveCount(50);
  await more.click(); await reads(page,4); await page.evaluate(()=>window.flofiWorkspaceAcceptance.respond(3,'page')); await expect(rows).toHaveCount(75);
  await expect(more).toHaveCount(0);
  expect(await page.evaluate(()=>window.flofiWorkspaceAcceptance.requests().map(r=>r.cursor))).toEqual([null,'25','25','50']);
  expect(await page.evaluate(()=>window.flofiWorkspaceAcceptance.navigation())).toEqual([]);
});
test('a pending history page from another wallet cannot populate the current wallet',async({page})=>{
  await records(page);
  const index=workspace(page);
  await page.evaluate(()=>window.flofiWorkspaceAcceptance.respond(0,'page'));
  await index.getByRole('button',{name:'Load more history',exact:true}).click(); await reads(page,2);
  await page.evaluate(value=>window.flofiWorkspaceAcceptance.wallet(value),other); await reads(page,3);
  await page.evaluate(()=>window.flofiWorkspaceAcceptance.respond(1,'page'));
  await expect(index.locator('.ux-workflow-rows > li')).toHaveCount(0);
  await page.evaluate(()=>window.flofiWorkspaceAcceptance.respond(2,'empty'));
  await expect(index.getByText('No workflows executed yet',{exact:true})).toBeVisible();
});

test('loading and refresh never present a misleading empty account; source and verification states stay distinct', async ({ page }) => {
  await records(page);
  const index = workspace(page);
  await expect(index.getByRole('status')).toContainText('Loading execution history');
  await expect(index.getByText('No workflows executed yet', { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(0, 'owned'));
  await expect(index.getByRole('link', { name: 'Open record: Swap', exact: true })).toBeVisible();
  await index.getByRole('button', { name: 'Refresh history', exact: true }).click(); await reads(page, 2);
  await expect(index.getByRole('status')).toContainText('Loading execution history');
  await expect(index.getByText('No workflows executed yet', { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(1, 'unavailable'));
  await expect(index.getByRole('status')).toContainText('Execution history temporarily unavailable');
  await index.getByRole('button', { name: 'Refresh history', exact: true }).click(); await reads(page, 3);
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(2, 'verify'));
  await expect(index.getByRole('button', { name: 'Verify wallet for history', exact: true })).toBeVisible();
  await expect(index.getByText('No workflows executed yet', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.flofiWorkspaceAcceptance.requests().every(request => request.account === '0x1111111111111111111111111111111111111111'))).toBe(true);
});

test('wallet changes immediately hide loaded history and ignore late responses from previous owners', async ({ page }) => {
  await records(page);
  const index = workspace(page), run = index.getByRole('link', { name: 'Open record: Swap', exact: true });
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(0, 'owned')); await expect(run).toBeVisible();
  await page.evaluate(value => window.flofiWorkspaceAcceptance.wallet(value), other); await reads(page, 2);
  await expect(run).toHaveCount(0); await expect(index.getByRole('status')).toContainText('Loading execution history');
  await page.evaluate(value => window.flofiWorkspaceAcceptance.wallet(value), reviewOwner); await reads(page, 3);
  // The existing same-owner cache can be shown again after returning to that wallet.
  await expect(run).toBeVisible();
  const owned = await index.innerText();
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(1, 'unrelated'));
  expect(await index.innerText()).toBe(owned);
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(2, 'owned')); await expect(run).toBeVisible();
  await page.evaluate(value => window.flofiWorkspaceAcceptance.wallet(value), other); await reads(page, 4);
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(3, 'unrelated'));
  await expect(run).toHaveCount(0); await expect(index.getByText('No workflows executed yet', { exact: true })).toBeVisible();
  await page.evaluate(() => { window.flofiWorkspaceAcceptance.wallet(null); window.flofiWorkspaceAcceptance.view('dashboard'); });
  await expect(index.getByRole('status')).toContainText('Connect your wallet');
  await expect(index.locator('.ux-record')).toHaveCount(0);
  expect(await page.evaluate(() => window.flofiWorkspaceAcceptance.requests().length)).toBe(4);
});

test('saved detail responses cannot leak amounts, evidence or owner identifiers across wallet changes', async ({ page }) => {
  await records(page);
  const detail = workspace(page);
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(0, 'owned'));
  await detail.getByRole('link', { name: 'Open record: Swap', exact: true }).click(); await reads(page, 2);
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(1, 'owned'));
  // V2 UX cleanup 001: the record page is its receipt; the amount is read there, and must not survive a change of wallet.
  await expect(detail.locator('.execution-receipt')).toContainText('0.0243 WETH');
  await expect(detail.getByRole('button', { name: /^(Retry|Authorize in wallet|Open current execution)$/ })).toHaveCount(0);
  await page.evaluate(value => window.flofiWorkspaceAcceptance.wallet(value), other); await reads(page, 3);
  await expect(detail.getByRole('heading', { name: 'Loading execution…', exact: true })).toBeVisible();
  await expect(detail.locator('.execution-receipt')).toHaveCount(0);
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(2, 'unrelated'));
  await expect(detail.getByRole('heading', { name: 'Execution details temporarily unavailable', exact: true })).toBeVisible();
  expect(await detail.innerText()).not.toMatch(/0\.0243|fixture-evidence-bundle|11111111/);
  await detail.getByRole('button', { name: 'Reload details', exact: true }).click(); await reads(page, 4);
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(3, 'not-found'));
  await expect(detail.getByRole('heading', { name: 'Run not found', exact: true })).toBeVisible();
  await expect(detail).toContainText('This execution is unavailable for the connected wallet');
  expect(await detail.innerText()).not.toMatch(/0\.0243|fixture-evidence-bundle|11111111/);
  await page.evaluate(() => window.flofiWorkspaceAcceptance.wallet(null));
  await expect(detail.getByRole('heading', { name: 'Connect the wallet used for this execution', exact: true })).toBeVisible();
});

test('current-run navigation remains a read-only path to Execute and survives unavailable saved history', async ({ page }) => {
  const index = workspace(page);
  await page.evaluate(() => { window.flofiWorkspaceAcceptance.respond(0, 'unavailable'); window.flofiWorkspaceAcceptance.current(); });
  await expect(index.locator('.dashboard-current')).toContainText('In progress');
  await index.locator('.dashboard-current').getByRole('link').click();
  // BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: the record opens on its receipt. V2 UX cleanup 001: no Technical details; the receipt's own
  // "Open current execution" says it is the current one.
  await expect(index.locator('.execution-receipt')).toBeVisible();
  await expect(index.locator('details.execution-receipt-technical')).toHaveCount(0);
  await expect(index.locator('.execution-receipt').getByRole('button', { name: 'Open current execution', exact: true })).toBeVisible();
  await index.getByRole('button', { name: 'Open current execution', exact: true }).click();
  expect(await page.evaluate(() => window.flofiWorkspaceAcceptance.navigation())).toEqual(['/app/dashboard/runs/fixture-detail-run', 'Execute']);
  await index.getByRole('button', { name: 'Back to Dashboard' }).click(); await reads(page, 2);
  await expect(index.locator('.dashboard-current')).toContainText('In progress');
  await page.evaluate(() => window.flofiWorkspaceAcceptance.respond(1, 'unavailable'));
  await expect(index.getByRole('status')).toContainText('Execution history temporarily unavailable');
  await expect(index.locator('.dashboard-current')).toBeVisible();
  // P0 approved UX (board 10): while an execution is current, the Dashboard offers that run (not a second "Create workflow"); the Editor is the
  // drawer's. Nothing here navigated anywhere else.
  await expect(index.getByRole('button', { name: /^(Build workflow|Create workflow)$/ })).toHaveCount(0);
  expect(await page.evaluate(() => window.flofiWorkspaceAcceptance.navigation())).toEqual(['/app/dashboard/runs/fixture-detail-run', 'Execute', '/app/dashboard']);
});

for (const value of ['light', 'dark'] as const) test(`${value} long recorded amounts and costs fit acceptance widths, with no Technical details`, async ({ page }) => {
  await mount(page, true); await theme(page, value);
  const detail = workspace(page);
  for (const mode of ['completed', 'bridge-completed', 'cow-pending'] as const) {
    await page.evaluate(value => { window.flofiRunDetailAcceptance.show(value); window.flofiRunDetailAcceptance.longTitle(); window.flofiRunDetailAcceptance.longValues(); }, mode);
    // BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: a one-step receipt is titled by its operation. V2 UX cleanup 001: the record's timeline is not shown.
    await expect(detail.locator('details.execution-receipt-technical')).toHaveCount(0); await expect(detail).not.toContainText('Technical details');
    // R06/R07 (intentional): a long recorded amount reads at six significant digits; its exact recorded value is one tap away (named and titled).
    const short = detail.locator('.token-amount-short').filter({ visible: true }).first();
    await expect(short).toBeVisible();
    expect((await short.getAttribute('title'))!.replace(/\D/g, '')).toContain('9'.repeat(60));
    for (const width of [320, 375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await expectNoSidewaysScroll(page, detail);
      await expect(detail.getByRole('button', { name: 'Back to Dashboard' })).toBeVisible();
    }
    await page.setViewportSize({ width: 320, height: 1000 });
    await expectNoSidewaysScroll(page, detail);
    await expect(detail.getByRole('button', { name: /^(Authorize in wallet|Retry|Continue execution)$/ })).toHaveCount(0);
    await page.screenshot({ style: 'nextjs-portal{display:none}', path: `.tmp/ux006e-long-${mode}-${value}-320.png`, fullPage: true });
  }
});

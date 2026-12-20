// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, assertNoFinancialCanvasAction, AUTHORIZE_IN_WALLET } from './fixtures';
import { build } from 'vite';
import { fileURLToPath } from 'node:url';
import { configureCanvasAction } from './composer-authoring-fixtures';
import type { Page } from '@playwright/test';
import { reviewNow } from '../src/test-utils/review-fixture';
import { editorSectionAction, editorSteps, expectBuilderReady, expectEditorSection, openBuilder, openEditorSection, openPublicReviewPanel, reloadBuilder, addCanvasStep, walletInfo, chooseActionNetwork, onV2 } from './build-entry-navigation';

// Mount Execute with a real read-only canvas to verify native clicks, expiry and wallet updates.
// These normalized fixtures do not claim to exercise RPC or wallet signatures.
let bundle: string;
const browserErrors = new WeakMap<Page, string[]>();
// P0 approved UX (board 03b): the former Dashboard | Chat | Editor stage tabs are gone; the Editor's Create → Simulate → Execute stepper sits in the
// top bar, so it is the stage navigation whose labels must fit their controls at every width.
// On a narrow screen only the current step shows its label (the others keep it for assistive technology only), so what is measured is the
// step's visible content.
async function expectStageNavigationFits(page: Page) {
  const stages = await editorSteps(page).locator('button').evaluateAll(buttons => buttons.map(button => {
    const box = button.getBoundingClientRect();
    const shown = [...button.children].map(child => child.getBoundingClientRect()).filter(rect => rect.width > 1 && rect.height > 1);
    return { label: button.textContent, left: box.left, right: box.right, contentLeft: Math.min(...shown.map(rect => rect.left)), contentRight: Math.max(...shown.map(rect => rect.right)) };
  }));
  for (const stage of stages) {
    expect(stage.contentLeft, stage.label ?? '').toBeGreaterThanOrEqual(stage.left);
    expect(stage.contentRight, stage.label ?? '').toBeLessThanOrEqual(stage.right);
  }
}
test.beforeAll(async () => {
  const result = await build({ root: fileURLToPath(new URL('../../../', import.meta.url)), configFile: false, logLevel: 'error',
    // Use the same SHA implementation that Next provides to these client components.
    resolve: { alias: {
      '../state/workflow-store': fileURLToPath(new URL('../src/test-utils/execute-acceptance-workflow.tsx', import.meta.url)),
      '../state/capability-store': fileURLToPath(new URL('../src/test-utils/execute-acceptance-workflow.tsx', import.meta.url)),
      '../state/uniswap-liquidity-store': fileURLToPath(new URL('../src/test-utils/execute-acceptance-workflow.tsx', import.meta.url)),
      '../state/solana-liquidity-store': fileURLToPath(new URL('../src/test-utils/execute-acceptance-workflow.tsx', import.meta.url)),
      '../state/asset-catalog-store': fileURLToPath(new URL('../src/test-utils/execute-acceptance-workflow.tsx', import.meta.url)),
      '../state/aave-reserve-reads': fileURLToPath(new URL('../src/test-utils/execute-acceptance-workflow.tsx', import.meta.url)),
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Solana lending cards' shared live market read (it calls a Next server action) stays unread.
      '../state/solana-lending-reads': fileURLToPath(new URL('../src/test-utils/execute-acceptance-workflow.tsx', import.meta.url)),
      '../app/solana-asset-catalog-action': fileURLToPath(new URL('../src/test-utils/execute-acceptance-workflow.tsx', import.meta.url)),
      // The fee line's server action (collection off in this acceptance: it renders nothing).
      '../app/platform-fee-action': fileURLToPath(new URL('../src/test-utils/execute-acceptance-workflow.tsx', import.meta.url)),
      // The fee settlement hook signs through the transfer server actions (server-only modules): not part of this acceptance.
      '../state/platform-fee-settlement': fileURLToPath(new URL('../src/test-utils/execute-acceptance-workflow.tsx', import.meta.url)),
      'node:crypto': fileURLToPath(new URL('../node_modules/next/dist/compiled/crypto-browserify/index.js', import.meta.url)),
      buffer: fileURLToPath(new URL('../node_modules/next/dist/compiled/buffer/index.js', import.meta.url)),
      'node:buffer': fileURLToPath(new URL('../node_modules/next/dist/compiled/buffer/index.js', import.meta.url)),
      stream: fileURLToPath(new URL('../node_modules/next/dist/compiled/stream-browserify/index.js', import.meta.url)),
      events: fileURLToPath(new URL('../node_modules/next/dist/compiled/events/events.js', import.meta.url)),
      string_decoder: fileURLToPath(new URL('../node_modules/next/dist/compiled/string_decoder/string_decoder.js', import.meta.url)),
      util: fileURLToPath(new URL('../node_modules/next/dist/compiled/util/util.js', import.meta.url)),
      vm: fileURLToPath(new URL('../node_modules/next/dist/compiled/vm-browserify/index.js', import.meta.url)),
      process: fileURLToPath(new URL('../node_modules/next/dist/compiled/process/browser.js', import.meta.url)),
    } },
    // Match Next's production build so Vite drops the staging-only Cloak imports and their server actions.
    define: { 'process.env.FLOFI_CLOAK_REVISION': '""', 'process.env.NODE_ENV': '"production"', __dirname: '"/"', global: 'globalThis' },
    build: { write: false, minify: false,
      rolldownOptions: { transform: { inject: { Buffer: ['buffer', 'Buffer'], process: 'process' } } },
      lib: { entry: fileURLToPath(new URL('../src/test-utils/execute-acceptance-harness.tsx', import.meta.url)), name: 'FloFiExecuteAcceptance', formats: ['iife'] } } });
  const outputs = Array.isArray(result) ? result : [result];
  const entry = outputs.flatMap(output => 'output' in output ? output.output : []).find(output => output.type === 'chunk' && output.isEntry);
  if (!entry || entry.type !== 'chunk') throw new Error('Acceptance component bundle missing');
  bundle = entry.code;
});
test.beforeEach(async ({ page }) => {
  const errors: string[] = []; browserErrors.set(page, errors);
  page.on('pageerror', error => errors.push(error.message));
  await openBuilder(page);
  await expectBuilderReady(page);
  const styles = await page.locator('head link[rel="stylesheet"]').evaluateAll(links => links.map(link => link.outerHTML).join(''));
  const fontClasses = await page.locator('html').getAttribute('class');
  await page.clock.install({ time: reviewNow });
  await page.route('**/__ux005-acceptance.js', route => route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: bundle }));
  // A fresh document avoids leaving the Next shell's mounted roots and effects alive.
  await page.route('**/__ux005-acceptance', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><html class="${fontClasses ?? ''}" data-theme="light"><head><meta charset="utf-8">${styles}</head><body><div class="app-shell"><main class="main" aria-label="Execution workspace"><div id="acceptance-root"></div></main></div><script src="/__ux005-acceptance.js"></script></body></html>` }));
  await page.goto('/__ux005-acceptance');
  await page.evaluate(() => (window as unknown as { FloFiExecuteAcceptance: { mount(element: HTMLElement): void } }).FloFiExecuteAcceptance.mount(document.getElementById('acceptance-root')!));
  await expect.poll(async () => errors.length > 0 || await page.locator('.execution-summary').count() > 0).toBe(true);
  expect(errors).toEqual([]);
  // The fixture's Review is accepted: the one owner action is the execution request itself.
  await expect(page.locator('.canvas-primary-action button[data-lifecycle-action="execute"]')).toHaveText(AUTHORIZE_IN_WALLET);
  await expect(page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true })).toBeEnabled();
  await page.waitForFunction(() => Boolean(window.flofiExecuteAcceptance));
});
test.afterEach(({ page }) => { expect(browserErrors.get(page)).toEqual([]); });
/**
 * BUILD-SOLANA-TRANSFER-UX-001: an unaccepted but approvable Review keeps the one owner action as Review acceptance ("approve"), never the
 * accepted execution request. With `click`, the fixture's acceptance does not land (its `approve` leaves the Review unaccepted), so the
 * Authorize chain must end without a wallet request.
 */
async function expectReviewAcceptanceRequired(page: Page, click = false) {
  const primary = page.locator('.canvas-primary-action');
  await expect(primary).toHaveCount(1);
  await expect(primary.locator('button[data-lifecycle-action="execute"], button[data-lifecycle-action="continue"]')).toHaveCount(0);
  const authorize = primary.locator('button[data-lifecycle-action="approve"]');
  await expect(authorize).toHaveText(AUTHORIZE_IN_WALLET);
  await expect(page.locator('.execution-summary button.primary')).toHaveCount(0);
  if (!click) return;
  const before = (await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed;
  await authorize.click();
  await expect(primary.locator('button[data-lifecycle-action="approve"]')).toBeEnabled();
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(before);
}

test('Dark authorization attention follows real approval, invalidation and expiry without changing readiness', async ({ page }) => {
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  const execute = page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true });
  await expect(execute).toBeEnabled();
  await expect(page.locator('.execution-authorization-attention')).toHaveCount(0);
  for (const change of ['unapproved', 'wallet'] as const) {
    await page.evaluate(value => window.flofiExecuteAcceptance.transition(value), change);
    if (change === 'unapproved') await expectReviewAcceptanceRequired(page); else await assertNoFinancialCanvasAction(page);
    await expect(page.locator('.execution-authorization-attention')).toHaveCSS('background-color', 'rgb(51, 39, 15)');
    await expect(page.locator('.execution-authorization-attention')).toHaveCSS('color', 'rgb(245, 185, 74)');
    await expect(page.locator('.simulation-validity strong')).toHaveCSS('color', 'rgb(245, 185, 74)');
    await page.evaluate(() => window.flofiExecuteAcceptance.transition('valid'));
    await expect(execute).toBeEnabled();
    await expect(page.locator('.execution-authorization-attention')).toHaveCount(0);
  }
  await page.clock.setSystemTime(reviewNow + 120_001);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.execution-authorization-attention')).toHaveText('Expired');
  await expect(page.locator('.simulation-validity')).toHaveCSS('background-color', 'rgb(51, 39, 15)');
  await expect(page.locator('.simulation-validity strong')).toHaveCSS('color', 'rgb(245, 185, 74)');
  await expect(page.locator('.canvas-primary-action button.primary')).toHaveCSS('color', 'rgb(164, 171, 184)');
  await expect(page.locator('.canvas-primary-action button.primary')).toHaveCSS('opacity', '1');
  await assertNoFinancialCanvasAction(page);
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
  await page.screenshot({ path: '.tmp/ux007-team3-authorization-dark.png', fullPage: true });
});

test('execution starts only on an explicit native click and cannot be repeated', async ({ page }) => {
  const execute = page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true });
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
  await execute.focus(); await execute.press('Enter');
  await assertNoFinancialCanvasAction(page); await expect(page.getByRole('complementary', { name: 'Execution Summary' })).toContainText('Execution already started');
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(1);
});
test('expiry updates readiness without navigation and is rechecked at the click boundary', async ({ page }) => {
  const execute = page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true });
  await page.clock.setSystemTime(reviewNow + 120_001);
  await execute.click(); expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await assertNoFinancialCanvasAction(page); await expect(page.getByRole('complementary', { name: 'Execution Summary' })).toContainText('Simulation expired');
  await page.locator('.execute-actions').getByRole('button', { name: 'Simulate again', exact: true }).click();
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).simulated).toBe(1);
});
test('authorization, wallet, network and workflow transitions stay fail-closed', async ({ page }) => {
  const execute = page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true });
  for (const change of ['unapproved', 'blocked', 'wallet', 'network', 'unknown', 'workflow'] as const) {
    await page.evaluate(() => window.flofiExecuteAcceptance.transition('valid'));
    await expect(execute).toBeEnabled();
    await page.evaluate(value => window.flofiExecuteAcceptance.transition(value), change);
    if (change === 'unapproved') await expectReviewAcceptanceRequired(page, true); else await assertNoFinancialCanvasAction(page);
    if (change === 'wallet') await expect(page.locator('.execution-summary')).toContainText('0x2222…2222');
    if (change === 'network') { await expect(page.locator('.execution-summary')).toContainText('Arbitrum'); await expect(page.locator('.execution-summary')).toContainText('Mainnet'); }
    if (change === 'unknown') { await expect(page.locator('.execution-summary')).toContainText('Unknown network'); await expect(page.locator('.execution-summary')).not.toContainText('Mainnet'); }
  }
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});
for (const theme of ['light', 'dark']) test(`${theme} plan, brand icons and responsive workspace`, async ({ page }) => {
  await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
  await expect(page.locator('.execute-heading')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Run your workflow', exact: true })).toHaveCount(0);
  await expect(page.getByText('Check the plan and connected wallet before starting.', { exact: true })).toHaveCount(0);
  const graph = page.getByRole('region', { name: 'Execution workflow graph', exact: true });
  await expect(graph).toHaveAttribute('data-viewport', 'fitted');
  await expect(graph.locator('.composer-amount')).toHaveText('100 USDC');
  await expect(graph.locator('.composer-card input,.composer-card select')).toHaveCount(0);
  for (const label of ['Action settings', 'Advanced Settings', 'Delete', 'Duplicate', 'Undo', 'Redo']) await expect(graph.getByRole('button', { name: label, exact: true })).toHaveCount(0);
  expect(await graph.locator('img.brand-icon').evaluateAll(images => images.every(image => getComputedStyle(image).filter === 'none'))).toBe(true);
  const iconSize = await page.locator('.execution-summary img.brand-icon').evaluate(image => ({ width: image.getBoundingClientRect().width, height: image.getBoundingClientRect().height, filter: getComputedStyle(image).filter }));
  expect(iconSize).toEqual({ width: 18, height: 18, filter: 'none' });
  const canvas = page.locator('.simulation-workflow-canvas');
  await expect(canvas.getByRole('button', { name: 'Back to the Canvas', exact: true })).toBeVisible();
  await expect(canvas.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true })).toBeVisible();
  await expect(page.locator('.execution-summary').getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true })).toHaveCount(0);
  const ctaStyle = await page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true }).evaluate(button => ({ height: button.getBoundingClientRect().height, radius: getComputedStyle(button).borderRadius }));
  expect(ctaStyle.height).toBeGreaterThanOrEqual(42); expect(ctaStyle.radius).toBe('7px');
  for (const width of [1440, 1280, 1024, 820, 768, 390, 375, 320]) {
    await page.setViewportSize({ width, height: 900 });
    // CSS resizes before React Flow's resize handlers commit the navigator mode.
    // Wait for the read-only canvas's existing 1024/400px modes to match its actual
    // pane, then keep every geometry assertion below independent and unchanged.
    await expect.poll(() => graph.evaluate(element => {
      const pane = element.querySelector<HTMLElement>('.react-flow')!;
      const navigator = element.querySelector<HTMLElement>('.canvas-navigator')!;
      return navigator.dataset.compact === String(pane.offsetWidth < 1024)
        && navigator.dataset.narrow === String(pane.offsetWidth < 400);
    }), { message: 'Canvas navigator has consumed the current pane resize' }).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const spacing = await page.locator('.execute-workspace').evaluate(element => {
      const main = element.closest('main')!;
      return { top: element.getBoundingClientRect().top, gridTop: element.querySelector('.execute-workspace-grid')!.getBoundingClientRect().top, contentTop: main.getBoundingClientRect().top + parseFloat(getComputedStyle(main).paddingTop) };
    });
    expect(spacing.gridTop).toBe(spacing.top); expect(spacing.top).toBe(spacing.contentTop);
    const plan = await page.getByRole('region', { name: 'Execution plan', exact: true }).boundingBox();
    const summary = await page.getByRole('complementary', { name: 'Execution Summary' }).boundingBox();
    expect(plan).not.toBeNull(); expect(summary).not.toBeNull();
    expect(plan!.y).toBe(spacing.gridTop);
    if (width > 900) expect(plan!.x + plan!.width).toBeLessThan(summary!.x);
    else expect(plan!.y + plan!.height).toBeLessThan(summary!.y);
    await expect(page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true })).toBeEnabled();
    const boxes = await canvas.evaluate(element => {
      const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
      const back = [...element.querySelectorAll('button')].find(b => b.textContent === 'Back to the Canvas')!;
      const execute = [...element.querySelectorAll('button')].find(b => b.textContent === 'Authorize in wallet')!;
      return { back: rect(back), execute: rect(execute), surface: rect(element.querySelector('.flow-surface')!), controls: rect(element.querySelector('.canvas-navigator')!), footer: rect(element.querySelector('.canvas-foot')!), attributions: element.querySelectorAll('.react-flow__attribution').length };
    });
    expect(boxes.back.left).toBeLessThan(boxes.execute.left); expect(boxes.back.right).toBeLessThanOrEqual(boxes.execute.left);
    expect(Math.abs(boxes.back.top - boxes.execute.top)).toBeLessThan(2);
    expect(boxes.controls.right <= boxes.back.left || boxes.controls.bottom <= boxes.back.top, JSON.stringify({ width, boxes })).toBe(true);
    expect(boxes.back.left).toBeGreaterThan(boxes.surface.left);
    expect(boxes.execute.bottom).toBeLessThan(boxes.footer.top);
    // HOTFIX-P1-UI-OVERFLOW-AND-ATTRIBUTION-001: no React Flow attribution can sit over the canvas's actions any more (`proOptions.hideAttribution`).
    expect(boxes.attributions).toBe(0);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: `.tmp/ux005e-canvas-${theme}.png`, fullPage: true });
  await page.getByRole('button', { name: 'Back to the Canvas', exact: true }).click();
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).edited).toBe(1);
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});

test('the real shell preserves Build and embedded Review while Execute stays read-only and idle', async ({ page }) => {
  await page.addInitScript(() => {
    const requests: string[] = [];
    Object.assign(window, { executeWorkspaceRequests: requests, ethereum: {
      isMetaMask: true,
      async request({ method }: { method: string }) {
        requests.push(method);
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x1111111111111111111111111111111111111111'];
        if (method === 'eth_chainId') return '0x14a34';
        throw Error(`Unexpected wallet method: ${method}`);
      }, on() {}, removeListener() {},
    } });
  });
  await openBuilder(page);
  // This provider already exposes an account. Wait for the shared wallet's passive reuse;
  // the transient Connect button disappears during hydration.
  await expect(walletInfo(page)).toBeVisible();
  await addCanvasStep(page, 'swap');
  await page.locator('.composer-card').getByRole('button', { name: 'Select source token', exact: true }).click();
  await chooseActionNetwork(page, 'Base Sepolia');
  await page.getByRole('button', { name: 'Hide token picker', exact: true }).click();
  await configureCanvasAction(page, '2.5');
  // This idle-shell check has no RPC fixture. Navigation exposes the read-only
  // summary; financial simulation is covered by the dedicated swap acceptance.
  await openEditorSection(page, 'Simulate');
  // V2 UX cleanup 001 (owner-authorized): the chat-first Review panel has no Technical details, so the Review & Authorization summary
  // (#simulation-review) is not part of the public workspace at all.
  await openPublicReviewPanel(page);
  await expect(page.locator('#simulation-review')).toHaveCount(0);
  await expect(editorSteps(page).getByRole('button', { name: 'Review', exact: true })).toHaveCount(0);
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, section 03, intentional change): with nothing simulated Execute is not yet eligible; its step stays
  // in the Editor header, closed, saying why — so no idle execution surface is reachable and nothing can be authorized. The read-only idle
  // checks (layout at every width, both themes, no financial action, no wallet request) run on the stage that is open: Simulate.
  await expect(editorSectionAction(page, 'Execute')).toHaveAttribute('aria-disabled', 'true');
  await expect(editorSectionAction(page, 'Execute')).toHaveAccessibleName(/^Execute ?: Simulate the workflow first$/);
  await expect(page.locator('.execute-workspace, .execute-heading')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Execution Summary', exact: true })).toHaveCount(0);
  await expect(page.locator('details.execution-details, details.execute-technical')).toHaveCount(0);
  const graph = page.getByRole('region', { name: 'Simulation workflow graph', exact: true });
  await expect(graph).toHaveAttribute('data-viewport', 'fitted');
  await expect(graph.locator('.composer-amount')).toHaveText('2.5 USDC');
  await expect(graph.locator('.composer-card input,.composer-card select')).toHaveCount(0);
  // The wallet, network and environment lines live in the Dashboard. P0 approved UX (board 03b): the header's passive "Workflow network" label is
  // gone (its row stays empty while the wallet is on the workflow's network); the simulation graph's card and the Canvas header chip name it.
  // The wallet is on the workflow's network: the previous header keeps its network row empty; V2's wallet card names that network.
  if (await onV2(page)) await expect(walletInfo(page)).toHaveAttribute('title', /Base Sepolia/);
  else await expect(page.locator('.shell-network-row')).toHaveAttribute('data-empty', 'true');
  await expect(graph).toContainText('Base Sepolia');
  await assertNoFinancialCanvasAction(page);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
    await expectEditorSection(page, 'Simulate'); await expect(editorSteps(page).locator('[data-step-look="current"]')).toHaveCount(1);
    for (const width of [1440, 1024, 768, 375, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expectStageNavigationFits(page);
      await assertNoFinancialCanvasAction(page);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(await page.evaluate(() => (window as unknown as { executeWorkspaceRequests: string[] }).executeWorkspaceRequests.filter(method => /send|sign/i.test(method)))).toEqual([]);
  await openPublicReviewPanel(page); await expect(page.locator('#simulation-review')).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 900 }); await expectStageNavigationFits(page);
  // P0 approved UX (board 06): the chat-first Simulate section has no "Back to the Canvas" of its own; the stepper's Create returns to it.
  await openEditorSection(page, 'Build');
  await expectStageNavigationFits(page);
  await expect(page.locator('.build-flow-surface .composer-card')).toBeVisible();
  // The workflow's network: the previous Canvas header lists it as a chip; on V2 the card itself names it.
  if (await onV2(page)) await expect(page.locator('.build-flow-surface .composer-card')).toContainText('Base Sepolia');
  else await expect(page.getByRole('list', { name: 'Workflow networks', exact: true })).toContainText('Base Sepolia');
  await expect(page.getByRole('textbox', { name: 'Source amount (USDC)', exact: true })).toHaveValue('2.5');
});

// Lifecycle acceptance uses real record shapes and native DOM interactions, without RPC submission.
test('synchronous repeated clicks cannot duplicate a request before runtime state catches up', async ({ page }) => {
  await page.evaluate(() => { window.flofiExecuteAcceptance.holdStart(); const button = [...document.querySelectorAll('button')].find(b => b.textContent === 'Authorize in wallet')!; button.click(); button.click(); });
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(1);
  await assertNoFinancialCanvasAction(page);
  await expect(page.locator('.canvas-primary-action')).toContainText('Waiting for wallet…');
});
test('approval, submitted action and confirmation remain ordered with explicit continuation', async ({ page }) => {
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('approval-pending'));
  const plan = page.getByRole('region', { name: 'Execution plan', exact: true });
  await expect(plan).toContainText('Approve USDC'); await expect(plan).toContainText('Pending confirmation'); await expect(plan).toContainText('Waiting');
  await expect(page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Execution in progress', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Check status', exact: true })).toHaveClass('primary');
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('approval-confirmed'));
  const next = page.getByRole('button', { name: 'Continue to swap', exact: true }); await expect(next).toBeEnabled();
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
  await page.evaluate(() => { const button = [...document.querySelectorAll('button')].find(b => b.textContent === 'Continue to swap')!; button.click(); button.click(); });
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(1);
  await expect(next).toHaveCount(0);
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('swap-pending')); await expect(plan).toContainText('Pending confirmation');
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('swap-confirmed')); await expect(plan).toContainText('Confirmed');
  await expect(page.locator('.execution-summary')).toContainText('1 of 1');
  await expect(page.locator('.execution-summary')).toContainText('Execution completed');
  await expect(page.getByRole('button', { name: 'Return to the Canvas', exact: true })).toBeEnabled();
});
test('failure, uncertainty and restored execution never regain the initial Execute CTA', async ({ page }) => {
  for (const state of ['failed', 'uncertain', 'restored'] as const) {
    await page.evaluate(value => window.flofiExecuteAcceptance.lifecycle(value), state);
    await expect(page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true })).toHaveCount(0);
    if (state === 'failed') {
      // This fixture already confirmed its approval; the failed swap cannot erase that financial effect.
      await expect(page.locator('.execution-summary')).toContainText('Execution partially completed');
      await expect(page.locator('.execution-summary')).toContainText('0 of 1');
      await expect(page.locator('.execution-plan')).toContainText('Confirmed');
      await expect(page.locator('.execution-plan')).toContainText('Transaction reverted');
    }
    if (state === 'uncertain') { await expect(page.locator('.execution-summary')).toContainText('Execution status unresolved'); await expect(page.getByRole('button', { name: /Retry|Check confirmation|Continue to/ })).toHaveCount(0); }
    if (state === 'restored') await expect(page.getByRole('region', { name: 'Execution plan', exact: true })).toContainText('No new request has been sent');
  }
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});

for (const theme of ['light', 'dark']) test(`${theme} final evidence, actual values, copy and secondary technical records`, async ({ page }) => {
  await page.evaluate(value => { document.documentElement.dataset.theme = value; window.flofiExecuteAcceptance.evidence('reconciled'); }, theme);
  const summary = page.getByRole('complementary', { name: 'Execution result summary' });
  await expect(summary).toContainText('Execution completed'); await expect(summary).toContainText('0.0003 ETH'); await expect(summary).toContainText('1 step reconciled');
  const plan = page.getByRole('region', { name: 'Execution plan', exact: true });
  await expect(plan).toContainText('Actual received'); await expect(plan).toContainText('0.0243 WETH');
  await expect(plan).toContainText('0.025 WETH'); await expect(plan).toContainText('Planned'); await expect(plan).toContainText('Actual');
  await expect(plan).toContainText('Approval transaction'); await expect(plan).toContainText('Action transaction');
  // BUILD0-UX-001: Execute has no technical disclosure; the run's record and evidence are in the Dashboard (dashboard-run-details.spec.ts).
  await expect(page.locator('.execute-technical')).toHaveCount(0);
  await expect(page.getByText('Current execution record', { exact: true })).toHaveCount(0);
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText(value: string) { Object.assign(window, { copiedExecutionIdentifier: value }); } } }); });
  await plan.getByRole('button', { name: `Copy transaction ${'0x' + 'b'.repeat(64)}`, exact: true }).click();
  await expect(plan.getByRole('button', { name: `Copy transaction ${'0x' + 'b'.repeat(64)}`, exact: true })).toHaveText('Copied');
  expect(await page.evaluate(() => (window as unknown as { copiedExecutionIdentifier: string }).copiedExecutionIdentifier)).toBe('0x' + 'b'.repeat(64));
  for (const width of [1280, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await plan.locator('img.brand-icon').evaluateAll(images => images.every(image => getComputedStyle(image).filter === 'none'))).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 1000 }); await page.screenshot({ path: `.tmp/ux005e-result-${theme}.png`, fullPage: true });
  await expect(page.getByRole('button', { name: /Retry|Continue to|Authorize in wallet/ })).toHaveCount(0);
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});

test('bridge source evidence does not claim destination settlement before reconciliation', async ({ page }) => {
  await page.evaluate(() => window.flofiExecuteAcceptance.evidence('bridge-pending'));
  const plan = page.getByRole('region', { name: 'Execution plan', exact: true });
  await expect(plan).toContainText('Source transaction'); await expect(plan).toContainText('Executed input');
  await expect(plan.locator('.execution-step-context img.brand-icon')).toHaveCount(2);
  expect(await plan.locator('.execution-step-context img.brand-icon').evaluateAll(images => images.map(image => ({ width: image.getBoundingClientRect().width, height: image.getBoundingClientRect().height, filter: getComputedStyle(image).filter })))).toEqual([{ width: 18, height: 18, filter: 'none' }, { width: 18, height: 18, filter: 'none' }]);
  await expect(plan).not.toContainText('Actual received'); await expect(page.locator('.execution-summary')).not.toContainText('Execution completed');
  await page.evaluate(() => window.flofiExecuteAcceptance.evidence('bridge-reconciled'));
  await expect(plan).toContainText('Destination transaction'); await expect(plan).toContainText('Reconciled'); await expect(plan).toContainText('4.89 USDC');
  await expect(plan.getByRole('link', { name: 'View transaction' })).toHaveCount(2);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
    await page.setViewportSize({ width: 820, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
test('signed order IDs and long provider references stay distinct from transaction hashes', async ({ page }) => {
  await page.evaluate(() => window.flofiExecuteAcceptance.evidence('cow-pending'));
  const plan = page.getByRole('region', { name: 'Execution plan', exact: true });
  await expect(plan).toContainText('Order ID'); await expect(plan).toContainText('Settlement pending');
  await expect(plan).toContainText('Orderbook reports bought'); await expect(plan).toContainText('await settlement verification');
  await expect(plan).not.toContainText('Scripted received');
  await expect(plan).not.toContainText('Action transaction'); await expect(plan.getByRole('link', { name: 'View transaction' })).toHaveCount(0);
  await expect(page.locator('.execution-summary')).not.toContainText('Execution completed');
  await page.evaluate(() => window.flofiExecuteAcceptance.evidence('cow-reconciled'));
  await expect(plan).toContainText('Reconciled'); await expect(page.locator('.execution-summary')).toContainText('No public settlement or funds are observed');
  await expect(plan).toContainText('Scripted received'); await expect(plan).toContainText('0.0243 WETH');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
    await page.setViewportSize({ width: 390, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await expect(page.getByRole('button', { name: /Retry|Authorize in wallet/ })).toHaveCount(0);
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});
test('partial, declined, attention and recovered results retain their actual step truth', async ({ page }) => {
  await page.evaluate(() => window.flofiExecuteAcceptance.evidence('partial'));
  await expect(page.locator('.execution-summary')).toContainText('Execution partially completed'); await expect(page.locator('.execution-summary')).toContainText('1 of 2');
  await expect(page.locator('.execution-step').nth(0)).toContainText('Reconciled'); await expect(page.locator('.execution-step').nth(1)).toContainText('Transaction reverted');
  await expect(page.locator('.execution-summary')).not.toContainText('Execution completed');
  await page.evaluate(() => window.flofiExecuteAcceptance.evidence('declined'));
  await expect(page.locator('.execution-summary')).toContainText('Execution partially completed');
  await expect(page.locator('.execution-summary')).toContainText('0 of 1');
  await expect(page.locator('.execution-summary')).toContainText('An earlier approval is confirmed');
  await expect(page.locator('.execution-summary')).toContainText('0.0001 ETH');
  await expect(page.locator('.execution-summary')).not.toContainText('nothing reached the network');
  await expect(page.locator('.execution-plan')).toContainText('Wallet confirmation was declined');
  await expect(page.locator('.execution-plan')).not.toContainText('Action transaction');
  await page.evaluate(() => window.flofiExecuteAcceptance.evidence('attention'));
  await expect(page.locator('.execution-summary')).toContainText('Execution completed with attention');
  await page.evaluate(() => window.flofiExecuteAcceptance.evidence('recovered'));
  await expect(page.locator('.execution-summary')).toContainText('2 of 2'); await expect(page.locator('.execution-summary')).toContainText('1 step recovered');
  await expect(page.locator('.execution-evidence-recovered')).toHaveText('Recovered');
  await expect(page.getByRole('button', { name: /Retry|Authorize in wallet|Continue to/ })).toHaveCount(0);
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});
for (const theme of ['light', 'dark']) test(`${theme} execution timeline, long hashes and stacked widths`, async ({ page }) => {
  await page.evaluate(value => { document.documentElement.dataset.theme = value; window.flofiExecuteAcceptance.lifecycle('swap-pending'); }, theme);
  for (const width of [1440, 1280, 1024, 820, 768, 375, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const plan = await page.getByRole('region', { name: 'Execution plan', exact: true }).boundingBox();
    const summary = await page.getByRole('complementary', { name: 'Execution Summary' }).boundingBox();
    if (width > 900) expect(plan!.x + plan!.width).toBeLessThan(summary!.x); else expect(plan!.y + plan!.height).toBeLessThan(summary!.y);
    const brandStyle = await page.locator('.execution-step-context .brand-icon').evaluate(image => ({ filter: getComputedStyle(image).filter, width: image.getBoundingClientRect().width }));
    expect(brandStyle).toEqual({ filter: 'none', width: 18 });
    await expect(page.getByRole('button', { name: 'Check status', exact: true })).toBeVisible();
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: `.tmp/ux005e-recovery-${theme}.png`, fullPage: true });
});

test('wallet, network, workflow and expiry invalidate a next request without discarding recorded progress', async ({ page }) => {
  for (const value of ['wallet', 'network', 'workflow', 'disconnect'] as const) {
    await page.evaluate(() => { window.flofiExecuteAcceptance.transition('valid'); window.flofiExecuteAcceptance.lifecycle('approval-confirmed'); });
    await expect(page.getByRole('button', { name: 'Continue to swap', exact: true })).toBeEnabled();
    await page.evaluate(change => window.flofiExecuteAcceptance.binding(change), value);
    await expect(page.getByRole('button', { name: 'Continue to swap', exact: true })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Execution plan', exact: true })).toContainText('Approve USDC');
    await expect(page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true })).toHaveCount(0);
  }
  await page.evaluate(() => { window.flofiExecuteAcceptance.transition('valid'); window.flofiExecuteAcceptance.lifecycle('approval-confirmed'); });
  await expect(page.getByRole('button', { name: 'Continue to swap', exact: true })).toBeEnabled();
  await page.clock.setSystemTime(reviewNow + 120_001);
  await page.getByRole('button', { name: 'Continue to swap', exact: true }).click();
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: 'Continue to swap', exact: true })).toHaveCount(0);
});

test('status checks are explicit, locked and can confirm the recorded run without resubmission', async ({ page }) => {
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('restored'));
  const check = page.getByRole('button', { name: 'Recover execution', exact: true });
  await expect(check).toBeEnabled();
  await page.evaluate(() => { const button = [...document.querySelectorAll('button')].find(b => b.textContent === 'Recover execution')!; button.click(); button.click(); });
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).checked).toBe(1);
  await expect(page.locator('.canvas-primary-action [data-lifecycle-action="status"]')).toHaveText('Reconciling…');
  await expect(page.locator('.execution-summary')).toContainText('Checking execution status');
  await expect(page.locator('.execution-timeline')).toContainText('Checking status');
  await expect(page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true })).toHaveCount(0);
  await page.clock.resume();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
    await page.screenshot({ path: `.tmp/ux005e-checking-${theme}.png`, fullPage: true, animations: 'disabled', timeout: 10000 });
  }
  await page.evaluate(() => window.flofiExecuteAcceptance.finishCheck());
  await expect(page.locator('.execution-summary')).toContainText('Execution completed');
  await expect(page.locator('.execution-summary')).toContainText('1 of 1');
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});
test('an unresolved or unsuccessful check preserves uncertainty and never offers retry', async ({ page }) => {
  for (const outcome of ['uncertain', 'error'] as const) {
    await page.evaluate(value => { window.flofiExecuteAcceptance.transition('valid'); window.flofiExecuteAcceptance.lifecycle('restored'); window.flofiExecuteAcceptance.checkOutcome(value); }, outcome);
    await page.getByRole('button', { name: 'Recover execution', exact: true }).click();
    await page.evaluate(() => window.flofiExecuteAcceptance.finishCheck());
    if (outcome === 'uncertain') await expect(page.locator('.execution-summary')).toContainText('Execution status unresolved');
    else { await expect(page.locator('.execution-summary')).toContainText('Unable to check execution status'); await expect(page.locator('.execution-timeline')).toContainText('Pending confirmation'); }
    await expect(page.getByRole('button', { name: /Retry|Try again|Authorize in wallet/ })).toHaveCount(0);
  }
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});
test('remount after reload keeps the same pending record and its confirmed approval', async ({ page }) => {
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('restored'));
  await reloadBuilder(page);
  await page.evaluate(() => (window as unknown as { FloFiExecuteAcceptance: { mount(element: HTMLElement): void } }).FloFiExecuteAcceptance.mount(document.getElementById('acceptance-root')!));
  await expect(page.locator('.execution-timeline')).toContainText('Approve USDC');
  await expect(page.locator('.execution-timeline')).toContainText('Pending confirmation');
  await expect(page.locator('.execution-summary')).toContainText('Current execution restored');
  await expect(page.getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true })).toHaveCount(0);
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});

test('wallet interaction, submission and confirmation show only recorded lifecycle truth', async ({ page }) => {
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('wallet'));
  await expect(page.locator('.execution-summary')).toContainText('Waiting for wallet…');
  await expect(page.locator('.execution-summary')).toContainText('Confirm or decline the reviewed request');
  await expect(page.locator('.execution-timeline')).toContainText('Confirm in wallet');
  await expect(page.getByRole('button', { name: /Continue to|Authorize in wallet|Check status|Retry/ })).toHaveCount(0);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
    await page.screenshot({ path: `.tmp/ux005e-wallet-${theme}.png`, fullPage: true });
  }
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('submitting'));
  // A restored handoff without a live wallet request or a hash has an unknown submission result.
  await expect(page.locator('.execution-summary')).toContainText('Execution status unresolved');
  await expect(page.locator('.execution-timeline')).toContainText('Execution status uncertain');
  await expect(page.locator('.execution-timeline')).not.toContainText('Action transaction');
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('submitted'));
  await expect(page.locator('.execution-timeline')).toContainText('Transaction submitted');
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('swap-pending'));
  await expect(page.locator('.execution-timeline')).toContainText('Pending confirmation');
  await expect(page.locator('.execution-timeline')).toContainText('Planned');
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('swap-confirmed'));
  await expect(page.locator('.execution-summary')).toContainText('Execution completed');
  await expect(page.locator('.execution-timeline')).not.toContainText('Actual received');
  await expect(page.getByRole('group', { name: 'Planned and actual values' })).toHaveCount(0);
  await expect(page.locator('.execution-summary')).not.toContainText('Known network cost');
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});

test('safe status checks and continuation each have one primary Canvas action', async ({ page }) => {
  await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('restored'));
  const summary = page.locator('.execution-summary'), primary = page.locator('.canvas-primary-action');
  await expect(summary.locator('button.primary')).toHaveCount(0);
  await expect(primary.getByRole('button', { name: 'Recover execution', exact: true })).toHaveClass('primary');
  await expect(primary.locator('button.primary')).toHaveCount(1);
  await expect(summary).not.toContainText('Authorization');
  await primary.getByRole('button', { name: 'Recover execution', exact: true }).click();
  await expect(primary.locator('[data-lifecycle-action="status"]')).toHaveText('Reconciling…');
  await expect(primary.locator('button.primary')).toHaveCount(0);
  await page.evaluate(() => window.flofiExecuteAcceptance.finishCheck());
  await expect(primary.locator('[data-lifecycle-action="status"]')).toHaveText('Execution completed');
  await expect(primary.locator('button.primary')).toHaveCount(0);
  await expect(summary.getByRole('button', { name: 'Return to the Canvas', exact: true })).toBeEnabled();
  await page.evaluate(() => { window.flofiExecuteAcceptance.transition('valid'); window.flofiExecuteAcceptance.lifecycle('approval-confirmed'); });
  await expect(primary.locator('button.primary')).toHaveCount(1);
  await expect(primary.getByRole('button', { name: 'Continue to swap', exact: true })).toHaveClass('primary');
  await expect(summary.locator('button.primary')).toHaveCount(0);
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});

test('transaction links and copy confirmation work with the keyboard', async ({ page }) => {
  await page.evaluate(() => window.flofiExecuteAcceptance.evidence('reconciled'));
  // BUILD0-UX-001: no technical disclosure on Execute; the timeline keeps each transaction's copy and explorer controls.
  await expect(page.locator('.execute-technical')).toHaveCount(0);
  const hash = '0x' + 'b'.repeat(64);
  const plan = page.getByRole('region', { name: 'Execution plan', exact: true });
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText(value: string) { Object.assign(window, { copiedExecutionIdentifier: value }); } } }); });
  const copy = plan.getByRole('button', { name: `Copy transaction ${hash}`, exact: true });
  await copy.focus(); await copy.press('Enter');
  await expect(copy).toHaveText('Copied'); await expect(plan.getByRole('status').filter({ hasText: 'Action transaction copied.' })).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as { copiedExecutionIdentifier: string }).copiedExecutionIdentifier)).toBe(hash);
  await copy.press('Tab'); const link = plan.getByRole('link', { name: 'View transaction' }).last(); await expect(link).toBeFocused();
  expect(await link.evaluate(element => getComputedStyle(element).outlineWidth)).toBe('2px');
  await expect(link).toHaveAttribute('href', new RegExp(`/tx/${hash}$`));
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});

test('copy fallback and long workflow names stay inside their containers in both themes', async ({ page }) => {
  await page.evaluate(() => { window.flofiExecuteAcceptance.workflowName('A workflow with an unusually long name ' + 'w'.repeat(180)); window.flofiExecuteAcceptance.evidence('bridge-reconciled'); });
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText() { throw Error('Clipboard unavailable'); } } }); });
  const plan = page.getByRole('region', { name: 'Execution plan', exact: true });
  await plan.getByRole('button', { name: /Copy Provider reference/ }).click();
  await expect(plan.getByRole('status').filter({ hasText: 'Copy unavailable.' })).toHaveCount(1);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
    for (const width of [1280, 820, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.screenshot({ path: `.tmp/ux005e-long-values-${theme}.png`, fullPage: true });
  }
  await page.evaluate(() => window.flofiExecuteAcceptance.transition('valid'));
  await expect(page.getByRole('region', { name: 'Execution workflow graph', exact: true })).toHaveAttribute('data-viewport', 'fitted');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});

test('primary Execute copy stays human-readable across progress, recovery and result states', async ({ page }) => {
  const assertProductCopy = async () => {
    await expect(page.locator('.execute-heading')).toHaveCount(0);
    const visible = await page.locator('.execute-workspace').innerText();
    expect(visible).not.toMatch(/\b(artifact|canonical|runtime|journal|projection|digest|payload|schema|internal|synthetic|mock|debug|cursor|envelope)\b/i);
    await expect(page.getByRole('button', { name: /Retry|Try again/ })).toHaveCount(0);
  };
  await assertProductCopy();
  for (const state of ['wallet', 'submitting', 'submitted', 'approval-confirmed', 'restored', 'uncertain', 'failed'] as const) {
    await page.evaluate(value => window.flofiExecuteAcceptance.lifecycle(value), state); await assertProductCopy();
  }
  for (const state of ['reconciled', 'partial', 'declined', 'attention', 'recovered', 'bridge-pending', 'bridge-reconciled', 'cow-pending', 'cow-reconciled'] as const) {
    await page.evaluate(value => window.flofiExecuteAcceptance.evidence(value), state); await assertProductCopy();
  }
  expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
});

for (const width of [320, 375, 390, 430]) {
  test(`mobile transaction evidence and status remain readable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await page.evaluate(() => window.flofiExecuteAcceptance.evidence('bridge-reconciled'));
    const plan = page.getByRole('region', { name: 'Execution plan', exact: true });
    await expect(plan).toContainText('Reconciled');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const result = await page.locator('.execution-transaction').evaluateAll(items => items.every(item => item.getBoundingClientRect().right <= innerWidth));
    expect(result).toBe(true);
    expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
  });
}

// BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: with the shell's Canvas execution, Execute keeps the SAME Canvas during the run — the cards and their
// links change color from the recorded state only, never move or resize — and the step timeline stays reachable under Execution details.
test.describe('Live Canvas', () => {
  const cards = (page: Page) => page.locator('.simulate-flow-surface .composer-card');
  const states = (page: Page) => cards(page).evaluateAll(list => list.map(card => card.getAttribute('data-execution')));
  const boxes = (page: Page) => cards(page).evaluateAll(list => list.map(card => { const r = card.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }));
  for (const theme of ['light', 'dark'] as const) test(`${theme}: the same three cards progress neutral → blue → green without moving`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    // The frame before the run (the execution plan) and during it is the same grid child with the same size: nothing jumps when the run starts.
    const frame = () => page.locator('.simulate-canvas').evaluate(element => { const r = element.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; });
    await page.evaluate(() => window.flofiExecuteAcceptance.liveCanvas(true));
    const plan = await frame();
    await page.evaluate(value => { document.documentElement.dataset.theme = value; window.flofiExecuteAcceptance.evidence('progress-0'); }, theme);
    const graph = page.getByRole('region', { name: 'Execution workflow graph', exact: true });
    await expect(graph).toBeVisible(); await expect(cards(page)).toHaveCount(3);
    await expect(page.locator('.execution-timeline')).toBeHidden();
    await expect(page.locator('.execution-details-disclosure')).not.toHaveAttribute('open', '');
    await expect.poll(() => states(page)).toEqual(['pending', 'waiting', 'waiting']);
    await expect(page.locator('.simulate-canvas')).toHaveAttribute('data-execution', 'live');
    expect(await frame()).toEqual(plan);
    const first = await boxes(page);
    await page.screenshot({ path: `.tmp/live-canvas-0-${theme}.png` });
    const expected = [['done', 'pending', 'waiting'], ['done', 'done', 'pending'], ['done', 'done', 'done']];
    for (const [index, scenario] of (['progress-1', 'progress-2', 'progress-3'] as const).entries()) {
      await page.evaluate(value => window.flofiExecuteAcceptance.evidence(value), scenario);
      await expect.poll(() => states(page)).toEqual(expected[index]);
      // The same cards: same positions and sizes at every step.
      expect(await boxes(page)).toEqual(first);
      await page.screenshot({ path: `.tmp/live-canvas-${index + 1}-${theme}.png` });
    }
    await expect(page.locator('.simulate-canvas')).toHaveAttribute('data-execution', 'settled');
    await expect(page.locator('.canvas-execution-badge[data-visual="done"]')).toHaveCount(3);
    await expect(page.locator('.react-flow__edge.canvas-execution-edge-done')).toHaveCount(2);
    const green = await cards(page).first().evaluate(card => getComputedStyle(card).borderTopColor);
    expect(green).not.toBe(await page.locator('.simulate-canvas').evaluate(frame => getComputedStyle(frame).borderTopColor));
    // Execution UX regression fixes: a clean final result is read in the compact result of the status panel beside the Canvas; the long
    // Execution details below it stay collapsed (no scrolling to understand the result). Every recorded transaction stays one click away.
    const details = page.locator('.execution-details-disclosure');
    await expect(details).not.toHaveAttribute('open', '');
    await expect(page.locator('.execution-summary [data-execution-result="compact"]')).toBeVisible();
    await details.locator('summary').click(); await expect(details).toHaveAttribute('open', '');
    await expect(page.getByRole('region', { name: 'Execution details', exact: true })).toContainText('Supply');
    expect((await page.evaluate(() => window.flofiExecuteAcceptance.counts())).executed).toBe(0);
  });
  test('a failed step is red beside its completed dependency; nothing completed is reset; details open with the failure', async ({ page }) => {
    await page.evaluate(() => { window.flofiExecuteAcceptance.liveCanvas(true); window.flofiExecuteAcceptance.evidence('progress-failed'); });
    await expect.poll(() => states(page)).toEqual(['done', 'failed', 'waiting']);
    await expect(page.locator('.react-flow__edge.canvas-execution-edge-failed')).toHaveCount(1);
    await expect(page.locator('.execution-details-disclosure')).toHaveAttribute('open', '');
    await expect(page.locator('.canvas-execution-badge[data-visual="failed"]')).toContainText('Failed');
    await page.screenshot({ path: '.tmp/live-canvas-failed.png' });
  });
  test('reduced motion stops the execution animation; phones keep the page within the screen', async ({ page }) => {
    await page.evaluate(() => { window.flofiExecuteAcceptance.liveCanvas(true); window.flofiExecuteAcceptance.evidence('progress-1'); });
    await expect.poll(() => states(page)).toEqual(['done', 'pending', 'waiting']);
    // The connection into the step in flight animates when motion is allowed, and stops under the reduced-motion preference.
    const flowing = page.locator('.react-flow__edge.canvas-execution-edge-active path.react-flow__edge-path').first();
    const animation = () => flowing.evaluate(path => getComputedStyle(path).animationName);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect.poll(animation).toBe('canvas-exec-flow');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(animation).toBe('none');
    await page.setViewportSize({ width: 390, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: '.tmp/live-canvas-mobile.png', fullPage: true });
  });
  test('without a Canvas execution covering the run, the timeline stays the view (chat-first and saved runs keep working)', async ({ page }) => {
    await page.evaluate(() => window.flofiExecuteAcceptance.lifecycle('approval-pending'));
    await expect(page.getByRole('region', { name: 'Execution plan', exact: true })).toContainText('Approve USDC');
    await expect(page.locator('.execution-details-disclosure')).toHaveCount(0);
    // The view before this build, for the same three-step record: the timeline replaces the Canvas.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => window.flofiExecuteAcceptance.evidence('progress-1'));
    await expect(page.locator('.execution-timeline')).toBeVisible(); await expect(page.locator('.simulate-flow-surface')).toHaveCount(0);
    await page.screenshot({ path: '.tmp/live-canvas-before-timeline.png' });
  });
});

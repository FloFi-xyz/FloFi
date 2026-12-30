// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001 (P0): a new browser visit of V2 starts at Home with nothing of an earlier one, whatever was left on the Canvas,
 * and only a tab the browser itself brings back continues its own workflow. A new visit is a page of a tab without a session of its own: this tab's
 * storage gone, or a tab opened after the others closed. The run of an executed workflow is proven beside these, in execution-continuity.spec.ts (the
 * same profile). The wallet is only connected here: it is asked for no signature, and nothing is simulated or sent.
 */
import type { Page } from '@playwright/test';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { expect, test } from './fixtures';
import { guardedContext, installJourneyWallet, walletRequests } from './journey-fixtures';
import { addCanvasStep, chooseActionNetwork, newVisit, openBuilder } from './build-entry-navigation';
import { revealCanvas } from './app-origin';

const cards = (page: Page) => page.locator('.build-flow-surface .composer-card');
const amount = (page: Page) => cards(page).first().getByRole('textbox', { name: 'Source amount (USDC)', exact: true });
/** The tab's own Canvas record: the account, the conversation, the workflow's identity, revision and steps. */
const record = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('flofi:editor-workflow:v1') ?? 'null') as { thread: string; workflowId: string; workflow: { nodes: unknown[] } | null } | null);
const remembered = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('flofi:v2-last-workflow:')).map(key => localStorage.getItem(key)!));
async function authorSwap(page: Page, value: string) {
  await addCanvasStep(page, 'swap');
  await cards(page).first().getByRole('button', { name: 'Select source token', exact: true }).click();
  await chooseActionNetwork(page, 'Base Sepolia');
  await page.getByRole('button', { name: 'Hide token picker', exact: true }).click();
  await amount(page).fill(value);
  await amount(page).press('Enter');
  await expect.poll(async () => JSON.stringify((await record(page))?.workflow ?? null)).toContain(`${value}000000`);
}
/** The scripted wallet a test network's cards need, already connected in this browser; any financial request fails the test. */
const connect = (page: Page) => installJourneyWallet(page, [WALLET], { transactionControl: async () => { throw Error('FINANCIAL_REQUEST_FORBIDDEN'); } });
const WALLET = createTestWallet(), ASKING = /^(personal_sign|eth_sign.*|eth_sendTransaction|wallet_sendCalls)$/;
/** Home, with no plan, step count, simulation, Review or run of an earlier workflow, and an empty Canvas behind it. */
async function expectEmptyVisit(page: Page) {
  const app = page.locator('[data-appv2]');
  await expect(app).toHaveAttribute('data-area', 'chat');
  await expect(page.getByRole('heading', { name: 'What do you want to do?' })).toBeVisible();
  // Long enough for anything a runtime still reads back to land.
  await page.waitForTimeout(1_500);
  await expect(app).toHaveAttribute('data-area', 'chat');
  await expect(app.getByText(/^Your (last )?workflow/)).toHaveCount(0);
  await expect(app.getByRole('region', { name: /^PLAN/ })).toHaveCount(0);
  await expect(app.getByRole('button', { name: /^(Simulate (workflow|again)|Continue to authorization|Authorize)/ })).toHaveCount(0);
  await revealCanvas(page);
  await expect(page.locator('.build-flow-surface .canvas-empty')).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
}

test('new visit: Home opens empty, with no trace of the workflow the last one left', async ({ page, networkGuard }) => {
  await connect(page);
  await openBuilder(page);
  await authorSwap(page, '1');
  const left = await record(page);
  // As a version before this one left it: the browser-wide record is not read, and goes.
  const editor = await page.evaluate(() => sessionStorage.getItem('flofi:editor-workflow:v1')!), [scope, conversation] = left!.thread.split('|');
  await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), ['flofi:v2-last-workflow:v1:' + scope, JSON.stringify({ format: 'flofi.v2-last-workflow.v1', savedAt: Date.now(), conversation, kept: false, editor })]);
  await newVisit(page);
  await expectEmptyVisit(page);
  expect(await remembered(page)).toEqual([]);
  expect((await record(page))?.workflowId).not.toBe(left!.workflowId);
  expect((await record(page))?.thread).not.toBe(left!.thread);
  expect((await walletRequests(page)).filter(method => ASKING.test(method))).toEqual([]);
  networkGuard.assertClean();
});

test('new visit: tabs never exchange workflows, open or closed', async ({ browser }) => {
  // One browser, several tabs: a context of its own (the shared fixture's treats a second page as a popup).
  const { context, unexpected } = await guardedContext(browser), page = await context.newPage();
  await connect(page);
  await openBuilder(page);
  await authorSwap(page, '1');
  const first = await record(page), second = await context.newPage();
  await connect(second);
  await second.goto('/app');
  await expectEmptyVisit(second);
  expect((await record(second))!.thread).not.toBe(first!.thread);
  expect(await record(page)).toEqual(first);
  await authorSwap(second, '2');
  await page.close(); await second.close();
  const third = await context.newPage();
  await connect(third);
  await third.goto('/app');
  await expectEmptyVisit(third);
  expect(unexpected).toEqual([]);
  await context.close();
});

test('new visit: a reload and a page the browser brings back continue their own workflow; the address opened again starts a new conversation', async ({ page, networkGuard }) => {
  await connect(page);
  await openBuilder(page);
  await authorSwap(page, '1');
  const left = await record(page);
  await page.reload();
  await revealCanvas(page);
  await expect(amount(page)).toHaveValue('1');
  expect(await record(page)).toEqual(left);
  // Back to a page that was not kept in memory: the browser opens it again as it reopens a closed tab, or restores its last session.
  await page.goto('/flofi-logo.png');
  await page.goBack();
  await revealCanvas(page);
  await expect(amount(page)).toHaveValue('1');
  expect(await record(page)).toEqual(left);
  await page.goto('/app');
  await expectEmptyVisit(page);
  networkGuard.assertClean();
});

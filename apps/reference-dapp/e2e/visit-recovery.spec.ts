// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-009 (P01): what a new browser visit of V2 continues, and what it leaves alone. A new visit is a page of a tab without a
 * session of its own: this tab's storage gone, or a tab opened after the others closed. The run of an executed workflow is proven beside these, in
 * execution-continuity.spec.ts (the same profile). The wallet is only connected here: it is asked for no signature, and nothing is simulated or sent.
 */
import type { Page } from '@playwright/test';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { expect, test } from './fixtures';
import { guardedContext, installJourneyWallet, walletRequests } from './journey-fixtures';
import { addCanvasStep, chooseActionNetwork, newVisit, openBuilder } from './build-entry-navigation';
import { openV2Canvas, revealCanvas } from './app-origin';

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
  await expect.poll(async () => (await remembered(page)).join()).toContain((await record(page))!.workflowId);
}
/** The scripted wallet a test network's cards need, already connected in this browser; any financial request fails the test. */
const connect = (page: Page) => installJourneyWallet(page, [WALLET], { transactionControl: async () => { throw Error('FINANCIAL_REQUEST_FORBIDDEN'); } });
const WALLET = createTestWallet(), ASKING = /^(personal_sign|eth_sign.*|eth_sendTransaction|wallet_sendCalls)$/;
/** The page just opened continues nothing. */
async function expectEmptyVisit(page: Page) {
  await revealCanvas(page);
  await expect(page.locator('.build-flow-surface .canvas-empty')).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
}

test('new visit: the workflow on the Canvas comes back whole in its own conversation, and a new conversation is the newer choice', async ({ page, networkGuard }) => {
  await connect(page);
  await openBuilder(page);
  await authorSwap(page, '1');
  const left = await record(page);
  await newVisit(page);
  // A plan nobody started stays behind the start page, which says it is there.
  await expect(page.locator('[data-appv2]')).toHaveAttribute('data-area', 'chat');
  await expect(page.getByText('Your workflow already has 1 step. A new request is added to it.', { exact: true })).toBeVisible();
  expect(await record(page)).toEqual(left);
  await page.getByRole('button', { name: 'Build on the canvas', exact: true }).click();
  await expect(cards(page)).toHaveCount(1);
  await expect(amount(page)).toHaveValue('1');
  // The later workflow of the same browser, in a conversation of its own, is the one to come back; the first one never does again.
  await page.locator('[data-appv2] aside').getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect.poll(() => remembered(page)).toEqual([]);
  await page.getByRole('button', { name: 'Build on the canvas', exact: true }).click();
  await authorSwap(page, '2');
  const later = await record(page);
  expect(later!.workflowId).not.toBe(left!.workflowId); expect(later!.thread).not.toBe(left!.thread);
  await newVisit(page);
  await revealCanvas(page);
  await expect(amount(page)).toHaveValue('2');
  expect(await record(page)).toEqual(later);
  // A new conversation left empty: the next visit starts empty too.
  await page.locator('[data-appv2] aside').getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect.poll(() => remembered(page)).toEqual([]);
  await newVisit(page);
  await expectEmptyVisit(page);
  expect((await walletRequests(page)).filter(method => ASKING.test(method))).toEqual([]);
  networkGuard.assertClean();
});

test('new visit: a conversation another tab shows stays there, and the newest workflow comes back once the tabs are gone', async ({ browser }) => {
  // One browser, several tabs: a context of its own (the shared fixture's treats a second page as a popup).
  const { context, unexpected } = await guardedContext(browser), page = await context.newPage();
  await connect(page);
  await openBuilder(page);
  await authorSwap(page, '1');
  const first = await record(page);
  // A second tab while the first is open: its own, empty conversation.
  const second = await context.newPage();
  await connect(second);
  await second.goto('/app');
  await expectEmptyVisit(second);
  expect((await record(second))!.thread).not.toBe(first!.thread);
  expect(await record(page)).toEqual(first);
  await authorSwap(second, '2');
  const newest = await record(second);
  // The older tab is only looked at again: it changes nothing, so it does not become the newest.
  await page.bringToFront();
  await page.getByRole('button', { name: 'Close canvas', exact: true }).click();
  await page.close(); await second.close();
  const third = await context.newPage();
  await connect(third);
  await openV2Canvas(third);
  await expect(amount(third)).toHaveValue('2');
  expect(await record(third)).toEqual(newest);
  expect(unexpected).toEqual([]);
  await context.close();
});

test('new visit: a page the browser brings back continues its own workflow, and the address opened again in the same visit starts a new conversation', async ({ page, networkGuard }) => {
  await connect(page);
  await openBuilder(page);
  await authorSwap(page, '1');
  const left = await record(page);
  // Back to a page that was not kept in memory: the browser opens it again as it reopens a closed tab, or restores its last session.
  await page.goto('/flofi-logo.png');
  await page.goBack();
  await revealCanvas(page);
  await expect(amount(page)).toHaveValue('1');
  expect(await record(page)).toEqual(left);
  await page.goto('/app');
  await expectEmptyVisit(page);
  // Nothing was authored since: the workflow is still the one the next visit continues.
  await newVisit(page);
  await revealCanvas(page);
  await expect(amount(page)).toHaveValue('1');
  expect(await record(page)).toEqual(left);
  networkGuard.assertClean();
});

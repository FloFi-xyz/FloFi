// SPDX-License-Identifier: AGPL-3.0-only
/** Real public-swap UI/API/durable runtime, synthetic loopback RPC and explicit scripted owner confirmations. No public broadcast. */
import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect, AUTHORIZE_REVIEW, openReview, runAction, simulateStageAction } from './fixtures';
import { installJourneyWallet, synchronizeWallet, walletRequests } from './journey-fixtures';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { validateArtifact } from '@defi-workflow-engine/workflow-contracts/schemas';
import { validatePublicRunLog, type PublicRun } from '../src/server/public-testnet-service';
import { type EditorSection, openBuilder, openEditorSection, reloadBuilder, addCanvasStep, chooseActionNetwork, expectWalletProvider, walletInfo, continueToBuilder, newVisit } from './build-entry-navigation';

test.skip(process.env.FLOFI_SWAP_EXECUTION_E2E !== 'MOCKED_LOOPBACK_ONLY', 'Requires the opt-in loopback swap execution harness');
test.setTimeout(90_000);
const stage = (page: Page, name: EditorSection) => openEditorSection(page, name);
const summary = (page: Page) => page.locator('.execution-summary, .execution-navigation');
const falseWalletChange = 'Wallet changed. Simulate and review this workflow again with the connected wallet.';
const pointer = (page: Page) => page.evaluate(() => localStorage.getItem('gryloo:public-testnet-execution-id'));
/**
 * BUILD-FLOFI-PRODUCT-FIX-009 (P01): the run of a new visit is also the wallet's own record: Execution history lists it once the wallet is verified,
 * which signs a message only. The Canvas itself is checked before this, on the page the visit opened.
 */
async function expectNewVisitHistory(page: Page, view: 'Executed' | 'Needs attention', status?: string) {
  await page.getByRole('button', { name: 'Open wallet menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'My account', exact: true }).click();
  await page.getByRole('tab', { name: 'Execution history', exact: true }).click();
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('button', { name: 'Verify wallet', exact: true }).click();
  await expect(panel.getByRole('group', { name: 'History view', exact: true }).getByRole('button', { name: new RegExp(`^${view}`) })).toContainText('1', { timeout: 30_000 });
  if (status) await expect(panel).toContainText(status);
  await page.keyboard.press('Escape');
}
/** BUILD-SOLANA-TRANSFER-UX-001: the one owner action after a simulation (Review acceptance, then the wallet request). */
// BUILD-FLOFI-UX-EDITOR-FINOPS-001 (C1): "Execute workflow" where the Review covers the whole workflow, "Authorize in wallet" during a run.
const authorize = (page: Page) => runAction(page).getByRole('button', { name: AUTHORIZE_REVIEW });
async function durable(id: string) {
  const url = process.env.FLOFI_E2E_DATABASE_URL!;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)) throw Error('LOOPBACK_DATABASE_REQUIRED');
  const db = createDatabase({ connectionString: url, maxConnections: 1 });
  try {
    const runs = (await db.query('SELECT status, has_evidence FROM execution_runs WHERE run_id = $1', [id])).rows;
    const attempts = (await db.query('SELECT step, state, reconciled FROM execution_attempts WHERE run_id = $1 ORDER BY step', [id])).rows;
    // Reconciliation persists the bundle in the run log in the same transaction.
    // evidence_objects is a later worker archive; this browser harness runs the API.
    const segments = (await db.query<{ bytes: Buffer }>(`SELECT s.bytes FROM execution_log_segments s JOIN execution_runs r
      ON s.tenant_id = r.tenant_id AND s.namespace = r.namespace AND s.name = r.log_name
      WHERE r.run_id = $1 ORDER BY s.seq`, [id])).rows;
    const bytes = Buffer.concat(segments.map(segment => segment.bytes));
    validatePublicRunLog(bytes);
    const run = JSON.parse(bytes.toString().trimEnd().split('\n').at(-1)!) as PublicRun;
    expect(run.quote.executionId).toBe(id);
    const evidence = run.outcome ? [{ outcome: run.outcome.evidence.outcome }] : [];
    if (run.outcome) {
      validateArtifact('evidence-bundle', run.outcome.evidence);
      expect(hashArtifactBytes('evidence-bundle', new TextEncoder().encode(JSON.stringify(run.outcome.evidence)))).toBe(run.outcome.evidenceBundleHash);
      expect(run.outcome).toMatchObject({ inputSpent: '1000000', outputReceived: '500000000000000', allowanceAfter: '0' });
    }
    return { runs, attempts, evidence };
  } finally { await db.close(); }
}
async function control(request: APIRequestContext, method: string, params: unknown[] = []) {
  const response = await request.post('https://127.0.0.1:8558/control', { ignoreHTTPSErrors: true, data: { jsonrpc: '2.0', id: 1, method, params } });
  expect(response.ok()).toBe(true);
  return (await response.json() as { result: unknown }).result;
}
async function setup(page: Page, request: APIRequestContext, loseAt = 0) {
  await control(request, 'MOCK_reset');
  const confirmations: (() => void)[] = [];
  let requested = 0;
  await installJourneyWallet(page, [createTestWallet()], { transactionControl: async (method, params) => {
    if (method !== 'MOCK_send') throw Error('MOCK_METHOD_DENIED');
    const number = ++requested;
    await new Promise<void>(resolve => confirmations.push(resolve));
    const hash = await control(request, method, params);
    if (number === loseAt) throw Error('MOCK_WALLET_RESPONSE_LOST');
    return hash;
  } });
  // Announce the same scripted provider as MetaMask, as in the production sequence.
  await page.addInitScript(() => window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
    detail: { provider: (window as Window & { ethereum?: unknown }).ethereum, info: { rdns: 'io.metamask', name: 'MetaMask', uuid: 'continuity-metamask' } },
  }))));
  await openBuilder(page);
  await expectWalletProvider(page, 'MetaMask');
  await expect(walletInfo(page)).toHaveAttribute('title', /Base Sepolia/);
  await addCanvasStep(page, 'swap');
  const card = page.locator('.build-flow-surface .composer-card').first();
  await card.getByRole('button', { name: 'Select source token', exact: true }).click();
  await chooseActionNetwork(page, 'Base Sepolia');
  await page.getByRole('button', { name: 'Hide token picker', exact: true }).click();
  await card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true }).fill('1');
  await card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true }).press('Enter');
  await stage(page, 'Simulate');
  await page.getByRole('button', { name: 'Simulate workflow', exact: true }).click();
  // The fresh simulation offers one owner action; nothing is accepted or requested from the wallet until the owner clicks it.
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (B2/C1): "Continue to authorization" (UX-05; Simulate → Execute) only navigates; the Review is authorized on Execute.
  await openReview(page);
  await expect(authorize(page)).toBeEnabled();
  await expect(authorize(page)).toHaveAttribute('data-lifecycle-action', 'approve');
  expect(requested).toBe(0);
  return {
    requested: () => requested,
    confirm: async () => { await expect.poll(() => confirmations.length).toBe(1); confirmations.shift()!(); },
    sends: () => control(request, 'MOCK_sends'),
  };
}

test('production regression: same MetaMask/account/Base Sepolia → approval CONFIRMED → harmless sync → explicit swap → reconciled evidence', async ({ page, request, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request), id = await pointer(page);
  // Two clicks in one browser turn: Review acceptance and the first wallet request happen once.
  if (await authorize(page).getAttribute('aria-haspopup') === 'dialog') await authorize(page).click();
  const confirm = page.locator('.step-review[open] [data-confirm-step]');
  await (await confirm.count() ? confirm : authorize(page)).evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect.poll(owner.requested).toBe(1);
  await expect(summary(page)).toContainText('Waiting for wallet…');
  await page.waitForTimeout(300); expect(owner.requested()).toBe(1);
  expect(await owner.sends()).toBe(0);
  // Wallet extension sync during interaction, followed by owner confirmation of approval.
  await synchronizeWallet(page); await owner.confirm();
  // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P04): the card beside the Canvas states the run; no technical disclosure repeats it.
  await expect(page.locator('.execution-details-disclosure')).toHaveCount(0);
  await expect.poll(() => durable(id!), { timeout: 30_000 }).toMatchObject({ runs: [{ status: 'CONFIRMED', has_evidence: false }], attempts: [{ step: 'APPROVAL', state: 'CONFIRMED', reconciled: true }], evidence: [] });
  expect(await owner.sends()).toBe(1);
  await synchronizeWallet(page);
  await expect(summary(page)).not.toContainText(falseWalletChange);
  const next = runAction(page).getByRole('button', { name: 'Continue to swap', exact: true });
  await expect(next).toBeEnabled();
  // A settled approval has no unresolved status check. Navigation/rerenders
  // must never repeat it or submit the still-unattempted swap.
  await expect(runAction(page).getByRole('button', { name: 'Check status', exact: true })).toHaveCount(0);
  // V2 UX cleanup 001: the public Simulate panel has no Review & Authorization summary; no false wallet change is said anywhere on the page.
  await stage(page, 'Simulate'); await expect(page.locator('main')).not.toContainText(falseWalletChange);
  await stage(page, 'Execute'); await expect(next).toBeEnabled();
  expect(await pointer(page)).toBe(id); expect(await owner.sends()).toBe(1); expect(owner.requested()).toBe(1);
  // Two clicks in one browser turn exercise the existing request lock.
  await next.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect.poll(owner.requested).toBe(2);
  await expect(summary(page)).toContainText('Waiting for wallet…');
  expect(await owner.sends()).toBe(1);
  await synchronizeWallet(page); await owner.confirm();
  await expect(summary(page)).toContainText('Execution completed');
  // P07: the card itself says it completed, with the amount the record proved.
  await expect(page.locator('.canvas-execution-badge[data-visual="done"]')).toHaveCount(1);
  await expect(page.locator('.simulation-workflow-canvas .composer-card').first()).toContainText('0.0005');
  expect(await owner.sends()).toBe(2);
  expect(await durable(id!)).toEqual({ runs: [{ status: 'RECONCILED', has_evidence: true }], attempts: [
    { step: 'APPROVAL', state: 'CONFIRMED', reconciled: true }, { step: 'SWAP', state: 'CONFIRMED', reconciled: true },
  ], evidence: [{ outcome: 'RECONCILED' }] });
  expect((await walletRequests(page)).filter(method => method === 'eth_sendTransaction')).toHaveLength(2);
  // BUILD0-UX-001: no technical disclosure on Execute: the timeline keeps both transactions (copy and explorer), the Dashboard keeps the record.
  await expect(page.getByText('View technical details', { exact: true })).toHaveCount(0);
  // A clean result is read in the compact result beside the Canvas, with both transactions one press from their explorer.
  await expect(summary(page).getByRole('link', { name: /View token approval/ })).toHaveCount(1);
  await expect(summary(page).getByRole('link', { name: /View transaction/ })).toHaveCount(1);
  await expect(summary(page).getByRole('button', { name: 'View in dashboard', exact: true })).toBeVisible();
  await reloadBuilder(page); await stage(page, 'Execute');
  await expect(summary(page)).toContainText('Execution completed');
  await expect(page.getByRole('main', { name: 'Execution workspace', exact: true })).toContainText('Showing the saved execution.');
  expect(await pointer(page)).toBe(id); expect(await owner.sends()).toBe(2); expect(owner.requested()).toBe(2);
  // P0 hotfix (execution continuity, production 2026-11-12: "at the end the Editor showed an empty workflow"): a new visit (this tab's session
  // gone) keeps the Editor's Canvas this browser remembered — never an empty Editor after a run — and, the Canvas being exactly that run's
  // workflow, its final result (observation only). Before the hotfix (BUILD-SOLANA-MAINNET-001 requirement E) a new visit started empty; this
  // assertion pinned that behaviour, which is the defect fixed here. Its durable record and pointer are untouched and nothing is resent.
  // BUILD-FLOFI-PRODUCT-FIX-009 (P01): V2 does the same, in the workflow's own conversation: its plan says it completed, and its Canvas is one press away.
  const canvas = await page.evaluate(() => sessionStorage.getItem('flofi:editor-workflow:v1'));
  await newVisit(page);
  // A fresh automatic visit starts at Home. Explicitly opening the Canvas still shows the completed plan and evidence.
  await expect(page.getByRole('heading', { name: 'What do you want to do?' })).toBeVisible();
  await expect(page.getByText('Your last workflow has ended and is still on the canvas. A new request starts its own.', { exact: true })).toBeVisible({ timeout: 30_000 });
  await continueToBuilder(page);
  await page.getByRole('button', { name: 'Close canvas', exact: true }).click();
  await expect(page.getByRole('region', { name: 'PLAN · 1 step · Base Sepolia', exact: true })).toContainText('Completed', { timeout: 30_000 });
  await continueToBuilder(page);
  await stage(page, 'Build');
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(1);
  await expect(page.locator('.build-flow-surface .canvas-empty')).toHaveCount(0);
  await stage(page, 'Execute');
  await expect(summary(page)).toContainText('Execution completed', { timeout: 30_000 });
  await expect(page.getByRole('main', { name: 'Execution workspace', exact: true })).not.toContainText(/Review required|Simulate again/);
  // The same workflow in the same conversation: the tab's Canvas record (its account, conversation, identity and steps) is what the last visit left.
  expect(await page.evaluate(() => sessionStorage.getItem('flofi:editor-workflow:v1'))).toBe(canvas);
  await expectNewVisitHistory(page, 'Executed');
  await page.waitForTimeout(2_000);
  expect(await pointer(page)).toBe(id); expect(await owner.sends()).toBe(2); expect(owner.requested()).toBe(2);
  expect((await durable(id!)).runs).toEqual([{ status: 'RECONCILED', has_evidence: true }]);
  // A later visit whose runtime follows another run by then (it keeps one pointer: a swap made on an approval page moves it). The workflow's own record of
  // its run still says it completed: it is not offered again.
  const app = page.locator('[data-appv2]'), simulate = app.getByRole('button', { name: /^Simulate (workflow|again)$/ });
  // Disconnect in the external provider without logging out of FloFi. The next visit still starts at Home.
  await page.evaluate(() => (window as unknown as { flofiJourneyWallet: { disconnect(): void } }).flofiJourneyWallet.disconnect());
  await expect(walletInfo(page)).toHaveCount(0);
  await newVisit(page, () => localStorage.removeItem('gryloo:public-testnet-execution-id'));
  await expect(page.getByRole('heading', { name: 'What do you want to do?' })).toBeVisible();
  await expect(page.getByText('Your last workflow has ended and is still on the canvas. A new request starts its own.', { exact: true })).toBeVisible({ timeout: 30_000 });
  await continueToBuilder(page); await stage(page, 'Build');
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(1);
  await expect(app.getByText('Execution completed', { exact: true }).first()).toBeVisible();
  await expect(simulate).toHaveCount(0);
  // Its record cannot be read: said, and withheld until it can be (never offered as if it had not run).
  await newVisit(page, () => { const key = Object.keys(localStorage).find(item => item.startsWith('flofi:sequence-run:v1:'))!, value = JSON.parse(localStorage.getItem(key)!) as { completed: { runKey: string }[] };
    value.completed[0]!.runKey = value.completed[0]!.runKey.replace(/.{8}$/, '00000000'); localStorage.setItem(key, JSON.stringify(value)); });
  const unread = app.getByText('Step 1 not confirmed', { exact: true });
  await expect(unread.first()).toBeVisible({ timeout: 30_000 });
  await expect(simulate).toHaveCount(0);
  await continueToBuilder(page); await stage(page, 'Build');
  await app.getByRole('button', { name: 'Check status', exact: true }).first().click();
  await expect(unread.first()).toBeVisible();
  await expect(simulate).toHaveCount(0);
  // One action has no "It did not run": nothing on this page offers that action again.
  await expect(app.getByRole('button', { name: 'It did not run', exact: true })).toHaveCount(0);
  expect(await owner.sends()).toBe(2); expect(owner.requested()).toBe(2);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

test('reload after confirmed approval recovers the same run and refreshes its quote without resending approval', async ({ page, request }) => {
  const owner = await setup(page, request), id = await pointer(page);
  await authorize(page).click();
  if (await page.locator('.step-review[open]').count()) await page.locator('.step-review[open] [data-confirm-step]').click(); await owner.confirm();
  await expect(runAction(page).getByRole('button', { name: 'Continue to swap', exact: true })).toBeEnabled();
  await reloadBuilder(page); await stage(page, 'Execute');
  await expect(summary(page)).toContainText('Current execution restored');
  expect(await pointer(page)).toBe(id); expect(await owner.sends()).toBe(1);
  await expect(runAction(page).getByRole('button', { name: 'Continue to swap', exact: true })).toHaveCount(0);
  await stage(page, 'Simulate');
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (B2): Simulate's one action, before a valid result, is in its contextual panel (the simulated canvas
  // carries no action; the footer only leads to Execute).
  await simulateStageAction(page).getByRole('button', { name: 'Simulate again', exact: true }).click();
  // BUILD-SOLANA-TRANSFER-UX-001: the one owner action accepts the refreshed Review and makes the swap's wallet request; the confirmed
  // approval is never requested again. "Continue to authorization" (UX-05) opens that Review on Execute (navigation only).
  await openReview(page);
  await expect(authorize(page)).toBeEnabled(); expect(owner.requested()).toBe(1);
  await authorize(page).click();
  if (await page.locator('.step-review[open]').count()) await page.locator('.step-review[open] [data-confirm-step]').click();
  await expect.poll(owner.requested).toBe(2);
  expect(await pointer(page)).toBe(id); expect(await owner.sends()).toBe(1);
  await expect(runAction(page).getByRole('button', { name: 'Continue to swap', exact: true })).toHaveCount(0);
  await owner.confirm();
  await expect(summary(page)).toContainText('Execution completed');
  expect(await owner.sends()).toBe(2); expect(owner.requested()).toBe(2);
});

test('lost second wallet response stays uncertain across sync and reload and never blindly retries', async ({ page, request }) => {
  const owner = await setup(page, request, 2), id = await pointer(page);
  await authorize(page).click();
  if (await page.locator('.step-review[open]').count()) await page.locator('.step-review[open] [data-confirm-step]').click(); await owner.confirm();
  const next = runAction(page).getByRole('button', { name: 'Continue to swap', exact: true });
  await expect(next).toBeEnabled(); await next.click(); await owner.confirm();
  await expect(summary(page)).toContainText('Execution status unresolved');
  await synchronizeWallet(page);
  await expect(runAction(page).getByRole('button', { name: /Continue to|Authorize in wallet|Authorize workflow|Execute workflow|Sign and execute|Approve token use|Retry|Try again/ })).toHaveCount(0);
  expect((await durable(id!)).attempts).toMatchObject([{ step: 'APPROVAL', state: 'CONFIRMED' }, { step: 'SWAP', state: 'UNKNOWN' }]);
  expect(await owner.sends()).toBe(2); expect(owner.requested()).toBe(2);
  // BUILD-SOLANA-MAINNET-001 (requirement E): even on a new visit (no tab session), an execution that still needs the owner is brought back to observe.
  // Its workflow opens by itself: a run that needs attention is never left behind the start page.
  await newVisit(page);
  await expect(page.locator('[data-appv2]')).toHaveAttribute('data-area', 'editor', { timeout: 30_000 });
  await continueToBuilder(page); await stage(page, 'Execute');
  await expect(summary(page)).toContainText('Execution status unresolved');
  await expect(runAction(page).getByRole('button', { name: /Continue to|Authorize in wallet|Authorize workflow|Execute workflow|Sign and execute|Approve token use|Retry|Try again/ })).toHaveCount(0);
  await expectNewVisitHistory(page, 'Needs attention', 'Unresolved');
  expect(await pointer(page)).toBe(id); expect(await owner.sends()).toBe(2); expect(owner.requested()).toBe(2);
  await expect(runAction(page).getByRole('button', { name: /Continue to|Authorize in wallet|Authorize workflow|Execute workflow|Sign and execute|Approve token use|Retry|Try again/ })).toHaveCount(0);
});

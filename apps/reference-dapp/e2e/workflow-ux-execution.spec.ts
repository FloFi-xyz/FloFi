// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-ARB-001 Phase 7 — UX-003 (locked processing CTA) and UX-004 (Create new workflow) on the real public-swap UI/API/durable runtime,
 * with the synthetic loopback RPC and explicit scripted owner confirmations of the execution-continuity harness. MOCKED; no public broadcast.
 */
import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect, AUTHORIZE_REVIEW, SIMULATE_AGAIN, expectSimulationValid, lifecycleAction, openReview, readWorkflowIr, openFirstActionSettings, signingDetails } from './fixtures';
import { installJourneyWallet, walletRequests } from './journey-fixtures';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
import { editorSectionAction, expectEditorSection, openBuilder, openEditorSection, openPublicReviewPanel, reloadBuilder, addCanvasStep, chooseActionNetwork, walletSlot, walletInfo, expectWalletProvider, workflowStepCount, workflowNameHeading, ROLLBACK_SHELL } from './build-entry-navigation';

test.skip(process.env.FLOFI_SWAP_EXECUTION_E2E !== 'MOCKED_LOOPBACK_ONLY', 'Requires the opt-in loopback swap execution harness');
test.setTimeout(90_000);
const summary = (page: Page) => page.locator('.execution-summary, .execution-navigation');
/** BUILD0-UX-001: the chat-first Execute status panel (always visible) offers Create new workflow beside Return to Build. */
const createNew = (page: Page) => page.locator('.execution-status-panel, [data-v2-foot]').getByRole('button', { name: 'Create new workflow', exact: true });
// BUILD-FLOFI-UX-EDITOR-FINOPS-001: the stage's one lifecycle action (the footer, an execution's timeline, or the Simulate panel before a result).
const cta = (page: Page) => lifecycleAction(page);
const processing = (page: Page) => cta(page).locator('[data-lifecycle-action="processing"]');
/** BUILD-SOLANA-TRANSFER-UX-001: the one owner action after a simulation (Review acceptance, then the wallet request); on the public Editor's
 * Execute it reads "Execute workflow" (BUILD-FLOFI-UX-EDITOR-FINOPS-001, C1). */
const authorize = (page: Page) => cta(page).getByRole('button', { name: AUTHORIZE_REVIEW });
/** One explicit click accepts the fresh Review and makes exactly the next wallet request; nothing is requested before it. "Continue to authorization"
 * (Simulate → Execute) only navigates. */
async function authorizeInWallet(page: Page, owner: Awaited<ReturnType<typeof setup>>, count: number) {
  await openReview(page, { timeout: 30_000 });
  await expect(authorize(page)).toBeEnabled({ timeout: 30_000 });
  await expect(authorize(page)).toHaveAttribute('data-lifecycle-action', 'approve');
  expect(owner.requested()).toBe(count - 1);
  await authorize(page).click();
  await expect(page.locator('dialog.step-review')).toHaveCount(0);
  await expectWaitingForWallet(page, owner, count);
}
async function control(request: APIRequestContext, method: string, params: unknown[] = []) {
  const response = await request.post('https://127.0.0.1:8558/control', { ignoreHTTPSErrors: true, data: { jsonrpc: '2.0', id: 1, method, params } });
  expect(response.ok()).toBe(true);
  return (await response.json() as { result: unknown }).result;
}
/** Every wallet send waits for the test; `decline` turns that request into the wallet's EIP-1193 user rejection (code 4001). */
async function setup(page: Page, request: APIRequestContext, options: { decline?: number; lose?: number } = {}) {
  await control(request, 'MOCK_reset');
  const confirmations: (() => void)[] = []; let requested = 0;
  await installJourneyWallet(page, [createTestWallet()], { transactionControl: async (method, params) => {
    if (method !== 'MOCK_send') throw Error('MOCK_METHOD_DENIED');
    const number = ++requested;
    await new Promise<void>(resolve => confirmations.push(resolve));
    if (number === options.decline) throw Error('MOCK_USER_REJECTED');
    const hash = await control(request, method, params);
    if (number === options.lose) throw Error('MOCK_WALLET_RESPONSE_LOST');
    return hash;
  } });
  await page.addInitScript(() => {
    const w = window as unknown as { ethereum: { request(input: unknown): Promise<unknown> } }, original = w.ethereum.request;
    w.ethereum.request = async input => {
      try { return await original(input); } catch (error) {
        if (String((error as Error)?.message ?? error).includes('MOCK_USER_REJECTED')) throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
        throw error;
      }
    };
    window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
      detail: { provider: w.ethereum, info: { rdns: 'io.metamask', name: 'MetaMask', uuid: 'workflow-ux-metamask' } } })));
  });
  // UX-003: hold the server actions of one Simulate so its in-progress state can be observed.
  let gate: Promise<void> | null = null, release: () => void = () => undefined, held = 0;
  await page.route(url => url.pathname.startsWith('/app'), async route => {
    if (gate && route.request().method() === 'POST' && route.request().headers()['next-action']) { held++; await gate; }
    await route.fallback();
  });
  await openBuilder(page);
  const wallet = walletSlot(page);
  await expectWalletProvider(page, 'MetaMask');
  await expect(walletInfo(page)).toHaveAttribute('title', /Base Sepolia/);
  await buildSwap(page);
  await openEditorSection(page, 'Simulate');
  return {
    wallet, requested: () => requested, sends: () => control(request, 'MOCK_sends'),
    confirm: async () => { await expect.poll(() => confirmations.length).toBe(1); confirmations.shift()!(); },
    hold: () => { held = 0; gate = new Promise<void>(resolve => { release = () => { gate = null; resolve(); }; }); }, release: () => release(), held: () => held,
  };
}
/** The Base Sepolia USDC → WETH swap: the amount applies on Enter (BUILD-FIX-UX-001), with no Review/Apply step. */
async function buildSwap(page: Page) {
  await addCanvasStep(page, 'swap');
  const card = page.locator('.build-flow-surface .composer-card').first();
  await card.getByRole('button', { name: 'Select source token', exact: true }).click();
  await chooseActionNetwork(page, 'Base Sepolia');
  await page.getByRole('button', { name: 'Hide token picker', exact: true }).click();
  await card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true }).fill('1');
  await card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true }).press('Enter');
  await expect(workflowStepCount(page)).toHaveText('1 step');
  await expect(card.getByRole('button', { name: /^(Review|Apply) amount$/ })).toHaveCount(0);
}
const pointer = (page: Page) => page.evaluate(() => localStorage.getItem('gryloo:public-testnet-execution-id'));
/** The durable record of one run (loopback database only): it is never deleted or rewritten by a later workflow. */
async function durableAttempts(id: string) {
  const url = process.env.FLOFI_E2E_DATABASE_URL!;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)) throw Error('LOOPBACK_DATABASE_REQUIRED');
  const db = createDatabase({ connectionString: url, maxConnections: 1 });
  try { return (await db.query<{ step: string; state: string }>('SELECT step, state FROM execution_attempts WHERE run_id = $1 ORDER BY step', [id])).rows; }
  finally { await db.close(); }
}
/** A fresh simulation, then the one explicit Authorize (Review acceptance + wallet request): the next wallet request is a new, separate one. */
async function simulateReviewExecute(page: Page, owner: Awaited<ReturnType<typeof setup>>, count: number) {
  const simulate = cta(page).getByRole('button', { name: SIMULATE_AGAIN });
  await expect(simulate).toBeEnabled({ timeout: 30_000 }); await simulate.click();
  await authorizeInWallet(page, owner, count);
  await expect(summary(page)).not.toContainText(/Transaction not submitted|Execution already started/);
}
async function confirmApprovalAndSwap(page: Page, owner: Awaited<ReturnType<typeof setup>>, count: number) {
  await owner.confirm();
  const next = cta(page).getByRole('button', { name: 'Continue to swap', exact: true });
  await expect(next).toBeEnabled(); await next.click(); await expectWaitingForWallet(page, owner, count + 1);
  await owner.confirm();
  await expect(summary(page)).toContainText('Execution completed');
}
/** Legacy test-network swaps cannot discover a hashless send. Their financial CTA stays locked while navigation remains available. */
async function expectWaitingForWallet(page: Page, owner: Awaited<ReturnType<typeof setup>>, count: number) {
  await expect.poll(owner.requested).toBe(count);
  await expect(summary(page)).toContainText('Waiting for wallet…');
  await expect(processing(page)).toHaveAccessibleName('Waiting for wallet…'); await expect(processing(page)).toBeDisabled();
  await expect(processing(page)).toHaveAttribute('aria-busy', 'true');
  await processing(page).click({ force: true }); await processing(page).evaluate(button => (button as HTMLButtonElement).click());
  await openEditorSection(page, 'Build'); await openEditorSection(page, 'Execute');
  await expect(cta(page).locator('[data-lifecycle-action="approve"], [data-lifecycle-action="execute"], [data-lifecycle-action="continue"]')).toHaveCount(0);
  await page.waitForTimeout(300); expect(owner.requested()).toBe(count);
}
async function simulateAndExecute(page: Page, owner: Awaited<ReturnType<typeof setup>>) {
  // UX-003 Simulate: the same CTA becomes a locked, active "Simulating workflow…" button; no loose sentence, no second simulation.
  // Hold only after the page's own availability reads have enabled Simulate (a cold server answers them late).
  const simulate = cta(page).getByRole('button', { name: 'Simulate workflow', exact: true });
  await expect(simulate).toBeEnabled({ timeout: 30_000 });
  owner.hold(); await simulate.click();
  await expect(processing(page)).toHaveAccessibleName('Simulating workflow…'); await expect(processing(page)).toBeDisabled();
  await expect(processing(page)).toHaveAttribute('aria-busy', 'true');
  await expect(cta(page).locator('[data-lifecycle-action="status"]')).toHaveCount(0);
  await expect.poll(owner.held).toBeGreaterThan(0); const held = owner.held();
  await processing(page).click({ force: true }); await page.waitForTimeout(300);
  expect(owner.held()).toBe(held);
  owner.release();
  await expect(processing(page)).toHaveCount(0);
  await authorizeInWallet(page, owner, 1);
}
async function expectCleanNewWorkflow(page: Page, owner: Awaited<ReturnType<typeof setup>>, before: { workflowId: string; requested: number; sends: unknown }) {
  await expectEditorSection(page, 'Build');
  await expect(page.locator('.build-flow-surface .canvas-empty')).toContainText('Start your workflow');
  await expect(workflowStepCount(page)).toHaveText('0 steps');
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Review proposed change:/ })).toHaveCount(0);
  await expect(workflowNameHeading(page)).toHaveText('Your Workflow');
  await expect(page.getByRole('log', { name: 'Conversation' }).locator('.message')).toHaveCount(1);
  const fresh = JSON.parse(await readWorkflowIr(page)) as { workflowId: string; revision: number; nodes: { actionType: string }[] };
  expect(fresh.revision).toBe(0); expect(fresh.workflowId).not.toBe(before.workflowId); expect(fresh.workflowId).toMatch(/^workflow-[0-9a-f-]{36}$/);
  expect(fresh.nodes.every(node => node.actionType.startsWith('mock-'))).toBe(true);
  // The wallet connection and session stay; no wallet request or send happens.
  await expectWalletProvider(page, 'MetaMask');
  await expect(walletInfo(page)).toHaveAttribute('title', /Base Sepolia/);
  expect(owner.requested()).toBe(before.requested); expect(await owner.sends()).toEqual(before.sends);
  // No stale simulation, Review or execution result belongs to the new workflow. BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, section 03): with nothing
  // on the Canvas, Simulate and Execute are not yet eligible, so neither can show an earlier workflow's simulation, Review or result.
  await expect(editorSectionAction(page, 'Simulate')).toHaveAccessibleName(/^Simulate ?: Add an action to your workflow first$/);
  await expect(editorSectionAction(page, 'Execute')).toHaveAccessibleName(/^Execute ?: Simulate the workflow first$/);
  await expect(page.getByRole('button', { name: /Approve|Sign and execute|Execute workflow|Authorize in wallet|Authorize workflow/ })).toHaveCount(0);
  await expect(summary(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create new workflow', exact: true })).toHaveCount(0);
}

test('UX-003/UX-004: completed run — locked CTAs, Return to the Canvas keeps the workflow, Create new workflow starts clean', async ({ page, request, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request);
  await simulateAndExecute(page, owner);
  await owner.confirm();
  const next = cta(page).getByRole('button', { name: 'Continue to swap', exact: true });
  await expect(next).toBeEnabled(); await expect(processing(page)).toHaveCount(0);
  await next.click(); await expectWaitingForWallet(page, owner, 2);
  await owner.confirm();
  await expect(summary(page)).toContainText('Execution completed'); await expect(processing(page)).toHaveCount(0);
  const create = createNew(page);
  await expect(create).toBeVisible(); await expect(summary(page).getByRole('button', { name: 'Back to Canvas', exact: true })).toBeVisible();
  // Return to Build keeps editing the same workflow; the result stays available.
  const authored = await readWorkflowIr(page);
  await summary(page).getByRole('button', { name: 'Back to Canvas', exact: true }).click();
  await expectEditorSection(page, 'Build');
  expect(await readWorkflowIr(page)).toBe(authored); await expect(workflowStepCount(page)).toHaveText('1 step');
  // The old workflow's conversation must not survive a new workflow (BUILD-FLOFI-CONVERSATIONAL-001: the chat reports the recorded result and
  // offers Create new workflow; it never simulates over a completed run).
  await page.locator('#mock-prompt').fill('Review workflow'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByRole('log', { name: 'Conversation' }).locator('.message').last()).toContainText('Execution completed');
  await expect(page.getByRole('log', { name: 'Conversation' }).getByRole('button', { name: 'Create new workflow', exact: true })).toBeVisible();
  expect(owner.requested()).toBe(2);
  await openEditorSection(page, 'Execute'); await expect(summary(page)).toContainText('Execution completed');
  const before = { workflowId: (JSON.parse(authored) as { workflowId: string }).workflowId, requested: owner.requested(), sends: await owner.sends() };
  await createNew(page).click();
  await expectCleanNewWorkflow(page, owner, before);
  expect((await walletRequests(page)).filter(method => method === 'eth_sendTransaction')).toHaveLength(2);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

test('P0 hotfix: a completed run keeps its Canvas and result across a reload; only Create new workflow clears the remembered Canvas', async ({ page, request, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request);
  await simulateAndExecute(page, owner);
  await confirmApprovalAndSwap(page, owner, 1);
  const authored = JSON.parse(await readWorkflowIr(page)) as { workflowId: string };
  // A reload (and a full-page navigation back to /app) never leaves the Editor empty after a run: same card, same identity, same result.
  await reloadBuilder(page);
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(1);
  expect((JSON.parse(await readWorkflowIr(page)) as { workflowId: string }).workflowId).toBe(authored.workflowId);
  await openEditorSection(page, 'Execute');
  await expect(summary(page)).toContainText('Execution completed', { timeout: 30_000 });
  await expect(page.getByRole('main', { name: 'Execution workspace', exact: true })).not.toContainText(/Review required|Simulate again/);
  expect(owner.requested()).toBe(2);
  // The owner's explicit Create new workflow is what clears it: the next reload starts from that clean, empty workflow.
  await createNew(page).click();
  await expectEditorSection(page, 'Build');
  const fresh = (JSON.parse(await readWorkflowIr(page)) as { workflowId: string }).workflowId;
  expect(fresh).not.toBe(authored.workflowId);
  await reloadBuilder(page);
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(0);
  await expect(page.locator('.build-flow-surface .canvas-empty')).toContainText('Start your workflow');
  expect(owner.requested()).toBe(2); expect(await owner.sends()).toBe(2);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

test('BUILD-FLOFI-PRODUCT-FIX-008 (P06): the next operation asked for in the same conversation is its own workflow, executed once, kept across a reload', async ({ page, request, networkGuard }) => {
  test.setTimeout(150_000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request), chat = page.getByRole('log', { name: 'Conversation' });
  const send = async (text: string) => { await page.locator('#mock-prompt').fill(text); await page.getByRole('button', { name: 'Send message', exact: true }).click(); };
  const shown = async () => JSON.parse(await readWorkflowIr(page)) as { workflowId: string; revision: number; nodes: unknown[] };
  await simulateAndExecute(page, owner);
  await confirmApprovalAndSwap(page, owner, 1);
  const first = await shown(), firstRun = await pointer(page), said = chat.locator('.message');
  // A question about the finished workflow leaves it on the Canvas.
  await send('Did it work?'); await expect(said.last()).toContainText('confirmed and reconciled on-chain');
  expect((await shown()).workflowId).toBe(first.workflowId);

  // A new operation: a fresh workflow with this one step, in the same conversation. Nothing was cleared by hand and nothing asked for.
  await send('swap 2 USDC to WETH on Base Sepolia slippage 100 bps');
  await expect(said.last()).toContainText('Swap added to your workflow: 2 USDC');
  await expect(said.last()).toContainText('This is a new workflow. The previous one stays in Execution history, and its plan in Saved plans if this wallet is verified.');
  await expect(chat).toContainText('Did it work?');
  await expect(workflowStepCount(page)).toHaveText('1 step');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const second = await shown();
  expect(second.workflowId).not.toBe(first.workflowId); expect(second).toMatchObject({ revision: 1 }); expect(second.nodes).toHaveLength(1);
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(1);
  // None of the first run's state is its own: it is not simulated, reviewed, authorized or completed, and no request was made for it.
  await expect(cta(page).getByRole('button', { name: /^Simulate (workflow|again)$/ })).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByText('Execution completed', { exact: true })).toHaveCount(0);
  expect(owner.requested()).toBe(2); expect(await owner.sends()).toBe(2);

  // The current workflow survives a reload (a signed-in account's thread does too: conversation-sync.test.ts); the first run's result does not come back onto it.
  await reloadBuilder(page);
  expect(await shown()).toEqual(second);
  await expectWalletProvider(page, 'MetaMask');
  await openEditorSection(page, 'Simulate');

  // It runs by its own simulation, Review and wallet confirmations: exactly two more requests, and the first run's record is untouched.
  await simulateReviewExecute(page, owner, 3);
  await confirmApprovalAndSwap(page, owner, 3);
  expect(owner.requested()).toBe(4); expect(await owner.sends()).toBe(4);
  const secondRun = await pointer(page);
  expect(secondRun).not.toBe(firstRun);
  for (const run of [firstRun!, secondRun!]) expect((await durableAttempts(run)).map(attempt => attempt.state)).toEqual(['CONFIRMED', 'CONFIRMED']);

  // And a third, right after the second.
  await send('swap 3 USDC to WETH on Base Sepolia slippage 100 bps');
  await expect(said.last()).toContainText('Swap added to your workflow: 3 USDC');
  const third = await shown();
  expect([first.workflowId, second.workflowId]).not.toContain(third.workflowId); expect(third.nodes).toHaveLength(1);
  expect(owner.requested()).toBe(4);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

test('UX-003/UX-004: a declined wallet request resolves the locked CTA and offers Create new workflow', async ({ page, request, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request, { decline: 1 });
  await simulateAndExecute(page, owner);
  await owner.confirm();
  await expect(summary(page)).toContainText('Transaction not submitted'); await expect(processing(page)).toHaveCount(0);
  expect(await owner.sends()).toBe(0);
  const before = { workflowId: (JSON.parse(await readWorkflowIr(page)) as { workflowId: string }).workflowId, requested: owner.requested(), sends: await owner.sends() };
  await createNew(page).click();
  await expectCleanNewWorkflow(page, owner, before);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

test('UX-004: an unresolved wallet response is never offered Create new workflow', async ({ page, request, networkGuard }) => {
  const owner = await setup(page, request, { lose: 1 });
  await simulateAndExecute(page, owner);
  await owner.confirm();
  await expect(summary(page)).toContainText(/unresolved|uncertain/i); await expect(processing(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create new workflow', exact: true })).toHaveCount(0);
  networkGuard.assertClean();
});

/**
 * BUILD-FIX-UX-001 (reported): after a declined wallet request, Create new workflow and the same swap with the same wallet were stuck on
 * the previous run ("Execution needs attention", "Cannot proceed"). The new workflow now gets its own simulation, Review and wallet request.
 */
test('BUILD-FIX-UX-001: declined request → Create new workflow → same swap → fresh Review and a new wallet request; the declined run stays recorded', async ({ page, request, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request, { decline: 1 });
  await simulateAndExecute(page, owner);
  await owner.confirm();
  await expect(summary(page)).toContainText('Transaction not submitted'); expect(await owner.sends()).toBe(0);
  const declined = await pointer(page), first = JSON.parse(await readWorkflowIr(page)) as { workflowId: string };
  expect(declined).toMatch(/^pub-[0-9a-f]{24}$/);
  // A definitively declined request is a concluded attempt, never a recovery: no "Recover execution", and starting over is offered.
  await expect(cta(page).filter({ hasText: /Recover execution|Execution needs attention/ })).toHaveCount(0);
  await expect(cta(page).getByRole('button', { name: SIMULATE_AGAIN })).toBeEnabled();
  await createNew(page).click();
  await expectCleanNewWorkflow(page, owner, { workflowId: first.workflowId, requested: 1, sends: 0 });
  await buildSwap(page);
  const fresh = JSON.parse(await readWorkflowIr(page)) as { workflowId: string; revision: number };
  expect(fresh.workflowId).not.toBe(first.workflowId); expect(fresh.revision).toBe(1);
  // No stale execution state belongs to the new workflow, on any stage.
  await expect(cta(page).getByRole('button', { name: /^Simulate (workflow|again)$/ })).toBeEnabled({ timeout: 30_000 });
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001: Execute fails open while the runtime still holds a record that keeps its own words (here the declined
  // attempt, until the next simulation replaces it); opened, it shows nothing of that record for the new workflow.
  await openEditorSection(page, 'Execute');
  await expect(summary(page)).not.toContainText(/Transaction not submitted|Execution already started|Result Summary|wallet request was cancelled/);
  await openEditorSection(page, 'Simulate');
  // Nothing was sent while starting over; the next request is a new, explicitly confirmed one with the same connected wallet.
  expect(owner.requested()).toBe(1); expect(await owner.sends()).toBe(0);
  await simulateReviewExecute(page, owner, 2);
  const second = await pointer(page);
  expect(second).not.toBe(declined);
  await confirmApprovalAndSwap(page, owner, 2);
  expect(await owner.sends()).toBe(2); expect(owner.requested()).toBe(3);
  await expectWalletProvider(page, 'MetaMask');
  await expect(walletInfo(page)).toHaveAttribute('title', /Base Sepolia/);
  // The declined attempt remains recorded exactly as it was; the new run is separate.
  expect(await durableAttempts(declined!)).toEqual([{ step: 'APPROVAL', state: 'REJECTED' }]);
  expect((await durableAttempts(second!)).map(a => a.state)).toEqual(['CONFIRMED', 'CONFIRMED']);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

test('BUILD-FIX-UX-001: a declined request restored after reload offers Simulate again (not recovery); the same swap executes with a new wallet request', async ({ page, request, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request, { decline: 1 });
  await simulateAndExecute(page, owner);
  await owner.confirm();
  await expect(summary(page)).toContainText('Transaction not submitted');
  const declined = await pointer(page), authored = JSON.parse(await readWorkflowIr(page)) as { workflowId: string };
  await reloadBuilder(page);
  await expectWalletProvider(page, 'MetaMask');
  await expect(walletInfo(page)).toHaveAttribute('title', /Base Sepolia/);
  // The recorded run is restored into the untouched draft as a result, with no recovery and no request.
  await expect(cta(page).getByRole('button', { name: SIMULATE_AGAIN })).toBeEnabled({ timeout: 30_000 });
  await expect(cta(page)).not.toContainText('Recover execution');
  expect((JSON.parse(await readWorkflowIr(page)) as { workflowId: string }).workflowId).toBe(authored.workflowId);
  await openEditorSection(page, 'Execute');
  await expect(summary(page)).toContainText('Transaction not submitted');
  await expect(createNew(page)).toBeVisible();
  expect(owner.requested()).toBe(1); expect(await owner.sends()).toBe(0);
  // Navigating away and back does not resurrect recovery either.
  await openEditorSection(page, 'Build'); await openEditorSection(page, 'Simulate');
  await simulateReviewExecute(page, owner, 2);
  expect(await pointer(page)).not.toBe(declined);
  await confirmApprovalAndSwap(page, owner, 2);
  expect(await owner.sends()).toBe(2);
  expect(await durableAttempts(declined!)).toEqual([{ step: 'APPROVAL', state: 'REJECTED' }]);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

type SwapIr = { revision: number; nodes: { actionType: string; inputs: { name: string; value: { amount?: string } }[]; userConstraints: { kind: string; maximumBps?: number }[] }[] };
const swapIr = async (page: Page) => (JSON.parse(await readWorkflowIr(page)) as SwapIr).nodes.find(node => node.actionType === 'asset.swap.exact-input')!;
const slippageOf = async (page: Page) => (await swapIr(page)).userConstraints.find(c => c.kind === 'MAXIMUM_SLIPPAGE_BPS')!.maximumBps;
/**
 * V2 UX cleanup 001 (owner-authorized): the public panels have no Technical details, so the applied limit is read from what they state: the
 * expected receipt and the minimum the slippage limit guarantees (minimum = expected × (1 − limit), each shown at six significant digits).
 */
function appliedLimit(text: string): string | null {
  const expected = /(?:→|Estimated receipt|Quoted output)\s*≈?\s*([0-9][0-9.]*)/.exec(text)?.[1], minimum = /(?:Minimum you receive|Estimated minimum)\s*([0-9][0-9.]*)/.exec(text)?.[1];
  return expected && minimum ? `${((1 - Number(minimum) / Number(expected)) * 100).toFixed(2)}%` : null;
}
/** The applied limit everywhere the owner reads it: the card's action settings, the simulation, and the Review that authorizes it. */
async function simulateAndReadLimits(page: Page) {
  await openEditorSection(page, 'Simulate');
  const simulate = cta(page).getByRole('button', { name: /^Simulate (workflow|again)$/ });
  await expect(simulate).toBeEnabled({ timeout: 30_000 }); await simulate.click();
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (B2): the valid result is read on Simulate; "Continue to authorization" (UX-05) (to Execute) is offered, nothing is accepted.
  await expectSimulationValid(page, { timeout: 30_000 });
  // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: the card states what is expected; the minimum the limit guarantees is in the details of that amount.
  const dock = await openPublicReviewPanel(page), details = page.locator('.value-details-panel:popover-open');
  await dock.getByRole('button', { name: 'Amount details', exact: true }).click();
  await expect(details.locator('dt').first()).toBeVisible();
  const text = `${await dock.locator('.simulation-facts-rows').first().innerText()}\n${await details.innerText()}`;
  await page.keyboard.press('Escape');
  // The Review the owner authorizes (Execute, C1) states the same minimum for the same limit; nothing is accepted or requested by opening it.
  await openReview(page, { timeout: 30_000 });
  const review = await signingDetails(page);
  await expect(review.details).not.toContainText('Technical details');
  const maximum = appliedLimit(await review.details.innerText());
  await review.close();
  return { slippage: appliedLimit(text), maximum, text };
}

test('BUILD-FIX-UX-001: a new swap starts at 100 bps; slippage and amount apply directly and each fresh simulation and Review uses them', async ({ page, request, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request);
  await openEditorSection(page, 'Build');
  expect(await slippageOf(page)).toBe(100);
  await openFirstActionSettings(page);
  // The previous card settings offer the field in percent with presets and an "Applied limit" line. V2 draws the same setting as one
  // compact field (components/price-difference-input.tsx): a value applies on Enter, and the field itself shows the applied limit.
  const inspector = page.getByRole('dialog', { name: 'Action settings', exact: true });
  const field = ROLLBACK_SHELL ? inspector.getByLabel('Max price difference (%)', { exact: true }) : inspector.getByRole('textbox', { name: 'Max price difference', exact: true });
  const choose = async (percent: string) => {
    if (ROLLBACK_SHELL) await inspector.getByRole('button', { name: `${percent}%`, exact: true }).click();
    else { await field.fill(percent); await field.press('Enter'); }
  };
  const expectApplied = async (percent: string) => {
    await expect(field).toHaveValue(percent);
    if (ROLLBACK_SHELL) await expect(inspector).toContainText(`Applied limit: ${percent}%`);
  };
  await expectApplied('1');
  // Execution UX regression fixes: the presets read 1%, 2.5% and 5% (never "Manual …"), and one click populates the field AND applies the value
  // to the action (a new revision). There is no separate Apply button.
  await expect(inspector.getByRole('button', { name: 'Apply max price difference', exact: true })).toHaveCount(0);
  await expect(inspector.getByRole('button', { name: /^Manual/ })).toHaveCount(0);
  if (ROLLBACK_SHELL) await expect(inspector.getByRole('button', { name: '2.5%', exact: true })).toBeVisible();
  await choose('5');
  await expectApplied('5');
  await expect(inspector).toContainText('Above 3%, the price can move substantially against you');
  await expect.poll(() => slippageOf(page)).toBe(500);
  await choose('1');
  await expectApplied('1');
  await expect.poll(() => slippageOf(page)).toBe(100);
  // Invalid values are refused with a reason and never silently reverted or applied.
  // Board 16: the limit is typed in percent; 0.125% has no whole basis-point value and is refused, never rounded.
  for (const bad of ['0', '5.01', 'abc', '0.125']) {
    await field.fill(bad); await field.press('Enter');
    await expect(inspector.getByRole('alert')).toContainText(/Enter (a max price difference from 0\.01% to 5%|the max price difference as a percentage)/);
    await expect(field).toHaveValue(bad); await expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(await slippageOf(page)).toBe(100);
  }
  // BUILD-FLOFI-PRODUCT-FIX-006 (P03): while the card shows a value the step does not have, Simulate waits, so it never runs with another number than
  // the one on screen. A valid value opens it again.
  await expect(editorSectionAction(page, 'Simulate')).toBeDisabled();
  await choose('1');
  await expectApplied('1');
  await expect(editorSectionAction(page, 'Simulate')).toBeEnabled();
  const first = await simulateAndReadLimits(page);
  expect(first.slippage).toBe('1.00%');
  // A slippage edit is one ordinary edit: it applies to the workflow and retires the earlier simulation and Review.
  await openEditorSection(page, 'Build'); await openFirstActionSettings(page);
  // A typed value is applied once committed (Enter), with no extra click.
  await field.fill('0.75'); await field.press('Enter');
  await expectApplied('0.75');
  await expect.poll(() => slippageOf(page)).toBe(75);
  await expect(authorize(page)).toHaveCount(0);
  const seventyFive = await simulateAndReadLimits(page);
  expect(seventyFive.slippage).toBe('0.75%');
  // The Review (Strategy Manifest) authorizes exactly the applied limit.
  expect(first.maximum).toBe('1.00%'); expect(seventyFive.maximum).toBe('0.75%');
  await openEditorSection(page, 'Build'); await openFirstActionSettings(page);
  await field.fill('1'); await field.press('Enter');
  expect(await slippageOf(page)).toBe(100);
  // An amount edit applies on Enter; the earlier Review can no longer authorize anything, and the fresh simulation uses the new amount.
  const card = page.locator('.build-flow-surface .composer-card').first(), amount = card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true });
  await amount.fill('2'); await amount.press('Enter');
  expect((await swapIr(page)).inputs.find(input => input.name === 'amount-in')!.value.amount).toBe('2000000');
  await expect(authorize(page)).toHaveCount(0);
  const two = await simulateAndReadLimits(page);
  expect(two.slippage).toBe('1.00%'); expect(two.maximum).toBe('1.00%'); expect(two.text).toContain('2 USDC');
  await authorizeInWallet(page, owner, 1);
  await owner.confirm();
  expect(errors).toEqual([]); networkGuard.assertClean();
});

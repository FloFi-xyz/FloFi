// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CHAT-E2E-FIX-002 — a workflow of several owner-wallet actions, run from the FloFi chat as an ordered sequence of one-action steps:
 * every step is simulated with its own runtime, presented in the chat beside the whole ordered workflow, confirmed, signed in the wallet and
 * reconciled before the next step is simulated; a funded step spends what the earlier step actually delivered. Before this build such a workflow
 * could not be simulated at all (each runtime serves one action). Blocks (an unapplied Canvas amount, the wallet on another network, too little
 * balance, no provider quote) are resolved or explained in the chat.
 *
 * Runs on the execution-continuity harness (real public-swap UI/API/durable runtime, synthetic loopback RPC that prices USDC ⇄ WETH both ways,
 * scripted owner confirmations): MOCKED, no public provider, RPC or broadcast; a chat message is never a signature.
 */
import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect, readWorkflowIr, AUTHORIZE_REVIEW, runAction, signingDetails } from './fixtures';
import { installJourneyWallet, walletRequests } from './journey-fixtures';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { expectEditorSection, openBuilder, openEditorSection, openSimulationReviewPanel, reloadBuilder, showMobilePane, expectWalletProvider, ROLLBACK_SHELL, expectNoSidewaysScroll } from './build-entry-navigation';

test.skip(process.env.FLOFI_SWAP_EXECUTION_E2E !== 'MOCKED_LOOPBACK_ONLY', 'Requires the opt-in loopback swap execution harness');
test.setTimeout(180_000);
const BASE_SEPOLIA = '0x14a34', ARBITRUM_SEPOLIA = '0x66eee';
const chat = (page: Page) => page.locator('.chat-messages[role="log"]');
/** FloFi's latest message (the live execution card, always last in the log, is not a message). */
const flofi = (page: Page) => chat(page).locator('.message:not(.you):not(.conversation-execution-message)').last();
const cards = (page: Page) => page.locator('.build-flow-surface .composer-card');
async function say(page: Page, text: string) {
  // E11 (A10): on a phone the chat is the Conversation pane.
  await showMobilePane(page, 'conversation');
  await page.locator('#mock-prompt').fill(text);
  await page.locator('.chat-form button[type=submit]').click();
}
async function pick(page: Page, option: string) { await flofi(page).getByRole('button', { name: option, exact: true }).click(); }
async function control(request: APIRequestContext, method: string, params: unknown[] = []) {
  const response = await request.post('https://127.0.0.1:8558/control', { ignoreHTTPSErrors: true, data: { jsonrpc: '2.0', id: 1, method, params } });
  expect(response.ok()).toBe(true);
  return (await response.json() as { result: unknown }).result;
}
/** Every wallet send waits for the test; the wallet starts on `chain`. */
async function setup(page: Page, request: APIRequestContext, options: { chain?: string } = {}) {
  await control(request, 'MOCK_reset');
  const confirmations: (() => void)[] = []; let requested = 0;
  const owner = createTestWallet();
  await installJourneyWallet(page, [owner], { chain: options.chain ?? BASE_SEPOLIA, transactionControl: async (method, params) => {
    if (method !== 'MOCK_send') throw Error('MOCK_METHOD_DENIED');
    requested += 1;
    await new Promise<void>(resolve => confirmations.push(resolve));
    return control(request, method, params);
  } });
  await page.addInitScript(() => {
    const w = window as unknown as { ethereum: unknown };
    window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
      detail: { provider: w.ethereum, info: { rdns: 'io.metamask', name: 'MetaMask', uuid: 'chat-sequence-metamask' } } })));
  });
  await openBuilder(page);
  await expectWalletProvider(page, 'MetaMask');
  return { requested: () => requested, sends: () => control(request, 'MOCK_sends'),
    confirm: async () => { await expect.poll(() => confirmations.length).toBe(1); confirmations.shift()!(); } };
}
/** The runtime's availability read has answered (a cold server answers it late). */
async function runtimeReady(page: Page) {
  await expect(page.locator(':is(.canvas-primary-action, .workflow-control) [data-lifecycle-action="simulate"]')).toBeEnabled({ timeout: 30_000 });
}
async function added(page: Page, sentence: string, text: RegExp | string) {
  await say(page, sentence);
  await expect(flofi(page)).toContainText(text);
}
/** Confirms the open Review and execution questions, then confirms every wallet request of the step (approval, then the swap). */
async function executeStep(page: Page, owner: Awaited<ReturnType<typeof setup>>, step: number, total: number) {
  await expect(flofi(page)).toContainText(step === 1 ? 'Do you confirm this workflow?' : `Do you confirm step ${step} of ${total}?`, { timeout: 30_000 });
  await pick(page, 'Yes, I confirm');
  await expect(flofi(page)).toContainText(`Would you like to execute step ${step} of ${total} now?`);
  const before = owner.requested();
  const inExecute = await page.locator('.compact-execution').count() > 0;
  if (inExecute) {
    await expect(flofi(page).getByRole('button', { name: 'Yes, execute', exact: true })).toHaveCount(0);
    await page.locator('[data-canvas-close]').click();
    await page.locator('.chat-step-action button[data-wallet-action]').click();
    await expect(page.locator('dialog.step-review')).toHaveCount(0);
    await page.locator('[data-open-canvas]').click();
  } else await pick(page, 'Yes, execute');
  await expect.poll(owner.requested).toBe(before + 1);
  await owner.confirm();
  // BUILD-FLOFI-E2E-RELIABILITY-001: FloFi names what landed (an approval is never the swap) and what has not been sent yet.
  await expect(flofi(page)).toContainText(/Approve \w+ is confirmed on-chain\. An approval only allows the spend; it is not the action itself\./, { timeout: 30_000 });
  await expect(flofi(page)).toContainText('Swap has not been sent yet and needs its own confirmation in your wallet. Continue to your wallet?');
  if (inExecute) await page.locator('.canvas-step-action').getByRole('button', { name: 'Continue to swap' }).click();
  else await pick(page, 'Continue');
  await expect.poll(owner.requested).toBe(before + 2);
  await owner.confirm();
}

test('V2 chat signs each swap in its row and preserves the pending request across Canvas navigation', async ({ page, request, networkGuard }, testInfo) => {
  const owner = await setup(page, request);
  await added(page, 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 1 USDC');
  await added(page, 'swap 0.001 WETH to USDC on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 0.001 WETH');
  await runtimeReady(page);
  await page.locator('[data-canvas-close]').click({ timeout: 10_000 });
  await pick(page, 'Review workflow');
  const plan = chat(page).locator('.copilot-after');
  const button = plan.locator('.chat-step-action button[data-lifecycle-action="conversation-wallet"]');
  for (const step of [0, 1]) {
    await expect(flofi(page)).toContainText(`Here is the review of step ${step + 1} of 2.`, { timeout: 45_000 });
    await pick(page, 'Yes, I confirm');
    for (const requestIndex of [1, 2]) {
      await expect(button).toHaveCount(1, { timeout: 45_000 });
      await expect(plan.locator('ol > li').nth(step).locator('.chat-step-action button[data-lifecycle-action="conversation-wallet"]')).toBeEnabled();
      if (requestIndex === 1) await page.screenshot({ path: testInfo.outputPath(`chat-step-${step + 1}.png`) });
      await button.click();
      const requests = 2 * step + requestIndex;
      await expect.poll(owner.requested).toBe(requests);
      if (requests === 1) {
        await page.locator('[data-open-canvas]').click({ timeout: 10_000 });
        await page.locator('[data-canvas-close]').click({ timeout: 10_000 });
        await expect(plan).toHaveCount(1);
        expect(owner.requested()).toBe(requests);
      }
      await owner.confirm();
    }
    await expect(plan.locator('[data-step-state="done"]')).toHaveCount(step + 1, { timeout: 45_000 });
    await expect(plan).toContainText('0.0005');
  }
  await expect(button).toHaveCount(0);
  await expect(plan.getByRole('button', { name: 'View in dashboard' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('chat-complete.png') });
  expect(await owner.sends()).toBe(4);
  networkGuard.assertClean();
});

test('Swap → Swap funded by the first: each step simulated, confirmed, signed and reconciled in order; the second spends what the first delivered', async ({ page, request, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request);
  await added(page, 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 1 USDC');
  await added(page, 'swap 0.001 WETH to USDC on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 0.001 WETH');
  await expect(cards(page)).toHaveCount(2);
  const authored = JSON.stringify(JSON.parse(await readWorkflowIr(page)));
  await runtimeReady(page);
  await pick(page, 'Review workflow');
  // The whole workflow is reviewed in the chat: step 1 simulated now, step 2 funded by it and simulated after step 1 reconciles.
  await expect(flofi(page)).toContainText('Here is the review of step 1 of 2.', { timeout: 30_000 });
  const review = flofi(page).getByRole('region', { name: 'Workflow review', exact: true });
  await expect(review.locator('[data-sequence-state]')).toHaveCount(2);
  await expect(review.locator('[data-sequence-state="CURRENT"]')).toContainText('1. Swap');
  await expect(review.locator('[data-sequence-state="NEXT"]')).toContainText('Uses up to 0.001 WETH from step 1');
  // The compact figures are visible; the owner had Technical details removed from this card.
  await expect(review.locator('[data-sequence-state="CURRENT"]')).toContainText('Minimum'); await expect(review).toContainText('Network fee');
  await expect(review).not.toContainText('Technical details');
  await expect(review).toContainText('2 separate wallet transactions');
  await expectEditorSection(page, 'Build');
  // The Canvas action names the step it serves: a step's result never reads as the whole workflow's.
  // V2 states it in its short form (appv2/concise-text.ts); the chat's Review above already says each step is confirmed on its own.
  await expect(page.locator('.canvas-sequence-note')).toContainText(ROLLBACK_SHELL
    ? 'Confirm each step · Step 1 of 2: Swap. Each step is simulated, reviewed and confirmed in your wallet on its own, in order; this result covers this step only.'
    : 'Step 1 of 2: Swap');
  expect(owner.requested()).toBe(0);
  await executeStep(page, owner, 1, 2);
  // Step 1 reconciled: FloFi says what it delivered and simulates step 2 by itself (read-only), bound to that delivery.
  await expect(chat(page)).toContainText('Step 1 of 2 completed: 0.0005 WETH received.', { timeout: 45_000 });
  await expect(flofi(page)).toContainText('Here is the review of step 2 of 2.', { timeout: 45_000 });
  const second = flofi(page).getByRole('region', { name: 'Workflow review', exact: true });
  await expect(second.locator('[data-sequence-state="COMPLETED"]')).toContainText('Completed · 0.0005 WETH received');
  await expect(second.locator('[data-sequence-state="CURRENT"]')).toContainText('0.0005 WETH');
  await expect(page.locator('.canvas-sequence-note')).toContainText(ROLLBACK_SHELL ? 'Step 2 of 2: Swap.' : 'Step 2 of 2: Swap');
  // KAN-158: step 1 delivered less than step 2 was asked to spend, and the Review says so with both figures.
  await expect(second.locator('[data-sequence-state="CURRENT"]')).toContainText('You asked for 0.001 WETH. Step 1 left 0.0005 WETH, so this step uses 0.0005 WETH.');
  // The canonical workflow is unchanged: the bound amount is the step's runtime input, never an edit of the owner's workflow.
  expect(JSON.stringify(JSON.parse(await readWorkflowIr(page)))).toBe(authored);
  await executeStep(page, owner, 2, 2);
  await expect(chat(page)).toContainText('All 2 steps completed.', { timeout: 45_000 });
  await expect(page.locator('.canvas-sequence-note')).toHaveText('All 2 steps completed.');
  expect(await owner.sends()).toBe(4);
  expect((await walletRequests(page)).filter(method => method === 'eth_sendTransaction')).toHaveLength(4);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

/**
 * P0 hotfix (execution continuity, production 2026-11-12: after the Swap the UI returned to Simulate; the count stayed 0 beside confirmed
 * transactions; "Review required" after a step executed; an empty Editor at the end). The step-by-step workflow behaves as ONE workflow: Execute
 * continues step 2 in place (its own fresh Review inline, one owner click opens its wallet request), "X of N steps completed" counts the whole
 * workflow and reaches N of N only after the last reconciliation, nothing reads "Review required" / "Simulate again" after completion, and a
 * reload mid-sequence or after completion keeps the Canvas and the progress. Every wallet request still waits for the scripted owner.
 */
test('P0 hotfix: step 2 continues in Execute without the Simulate stage; N of N only after reconciliation; reloads keep the Canvas and the progress', async ({ page, request, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request);
  await added(page, 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 1 USDC');
  await added(page, 'swap 0.001 WETH to USDC on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 0.001 WETH');
  await expect(cards(page)).toHaveCount(2);
  const authored = JSON.parse(await readWorkflowIr(page)) as { workflowId: string };
  await runtimeReady(page);
  await pick(page, 'Review workflow');
  // The owner follows the run in Execute while answering the chat (the chat stays beside the stage).
  await openEditorSection(page, 'Execute');
  const workspace = page.getByRole('main', { name: 'Execution workspace', exact: true });
  // P05: the cards count the workflow; no panel repeats it in writing.
  const count = workspace.locator('.execution-status-progress');
  await executeStep(page, owner, 1, 2);
  // Step 1 reconciled: the stage stays Execute and step 2 continues here — simulated by FloFi (read-only), presented inline, never "Review required".
  const next = page.locator('.execution-navigation [data-sequence-step="2/2"]');
  await expect(workspace.locator('.canvas-step-action button[data-wallet-action]')).toBeEnabled({ timeout: 45_000 });
  await expectEditorSection(page, 'Execute');
  // P07: what step 1 delivered is on its own card, proven by its record; the panel says only what step 2 will do.
  const stepCards = workspace.locator('.simulation-workflow-canvas .composer-card');
  await expect(stepCards.first()).toContainText('You received'); await expect(stepCards.first()).toContainText('0.0005');
  await expect(next).toHaveAttribute('data-continuation-status', 'READY', { timeout: 45_000 });
  // What step 2 will sign is one press away beside its button; the card beside the Canvas does not say it again. KAN-158: what it does say, once and before
  // the signature, is that the step spends less than was asked.
  const panel = page.locator('.execution-navigation'), reduced = panel.locator('[data-funding-reduced]');
  await expect(reduced).toHaveText('You asked for 0.001 WETH. Step 1 left 0.0005 WETH, so this step uses 0.0005 WETH.'); await expect(reduced).toBeVisible();
  expect((await panel.innerText()).replace(await reduced.innerText(), '')).not.toContain('0.0005');
  const { details, close } = await signingDetails(page);
  await expect(details).toContainText('0.0005 WETH'); await expect(details).toContainText('Minimum you receive');
  await close();
  await expect(next).toContainText('1 of 2 steps completed'); await expect(count).toHaveCount(0);
  // The card of step 2 reads the step that will be signed: what was delivered, not the 0.001 WETH written before anything ran.
  await expect(stepCards.nth(1)).toContainText('0.0005'); await expect(stepCards.nth(1)).not.toContainText('0.001');
  await expect(workspace.locator('.execution-status-panel')).toHaveCount(0);
  await expect(workspace).not.toContainText(/Review required|Simulate again|Back to simulation|Workflow changed/);
  expect(owner.requested()).toBe(2); expect(await owner.sends()).toBe(2);

  await page.keyboard.press('Escape');
  // Reload mid-sequence: the Canvas (both cards, same identity) and the progress come back; step 1 is never offered again. After a reload FloFi
  // does not simulate by itself: the owner's click simulates step 2 here, still in Execute.
  await reloadBuilder(page);
  await expect(cards(page)).toHaveCount(2);
  expect((JSON.parse(await readWorkflowIr(page)) as { workflowId: string }).workflowId).toBe(authored.workflowId);
  await openEditorSection(page, 'Execute');
  const resumed = page.locator('.execution-navigation [data-sequence-step="2/2"]');
  await expect(resumed).toBeAttached({ timeout: 45_000 });
  await expect(resumed).toContainText('1 of 2 steps completed');
  await expect(workspace.locator('.canvas-execution-badge[data-visual="done"]')).toHaveCount(1);
  if (await resumed.getAttribute('data-continuation-status') !== 'READY') {
    const simulate = runAction(page).getByRole('button', { name: /^Simulate (workflow|again)$/ });
    await expect(simulate).toBeEnabled({ timeout: 30_000 }); await simulate.click();
  }
  await expect(resumed).toHaveAttribute('data-continuation-status', 'READY', { timeout: 45_000 });
  await expectEditorSection(page, 'Execute');
  await expect(workspace).not.toContainText(/Review required|Back to simulation|Workflow changed/);
  expect(owner.requested()).toBe(2);

  // One owner click accepts step 2's own fresh Review and opens its wallet request; the stage stays Execute.
  await runAction(page).getByRole('button', { name: AUTHORIZE_REVIEW }).click();
  await expect(page.locator('dialog.step-review')).toHaveCount(0);
  await expect.poll(owner.requested).toBe(3);
  // The chat follows the same execution: a Review authorized here never reads there as one that lapsed.
  await expect(chat(page)).not.toContainText('This review can no longer be authorized');
  await expectEditorSection(page, 'Execute');
  await owner.confirm();
  const go = runAction(page).getByRole('button', { name: 'Continue to swap', exact: true });
  await expect(go).toBeEnabled({ timeout: 30_000 });
  // Step 2's approval is confirmed: the step is not reconciled, so the whole workflow still counts 1 of 2.
  await expect(workspace.locator('.canvas-execution-badge[data-visual="done"]')).toHaveCount(1);
  await go.click(); await expect.poll(owner.requested).toBe(4);
  await owner.confirm();
  // N of N only once the last step reconciled; the workflow is Completed with every step and nothing asks for a Review again.
  await expect(workspace.locator('.canvas-execution-badge[data-visual="done"]')).toHaveCount(2, { timeout: 45_000 });
  await expect(workspace).toContainText('Execution completed');
  // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P07): step 2 spent the 0.0005 WETH step 1 delivered, not the 0.001 written before; so says its card.
  await expect(workspace.locator('.composer-card').nth(1)).toContainText('0.0005'); await expect(workspace.locator('.composer-card').nth(1)).not.toContainText('0.001');
  // A finished workflow leaves no question open about its last step.
  await expect(page.getByRole('button', { name: 'Yes, I confirm', exact: true })).toHaveCount(0);
  await expect(workspace).not.toContainText(/Review required|Simulate again|Workflow changed/);
  await expect(runAction(page).locator('[data-lifecycle-action="simulate"]')).toHaveCount(0);
  expect(await owner.sends()).toBe(4);

  // Reload after completion: the Canvas and the completed progress stay; nothing is simulated, offered or sent again.
  await reloadBuilder(page);
  await expect(cards(page)).toHaveCount(2);
  await openEditorSection(page, 'Execute');
  await expect(workspace.locator('.canvas-execution-badge[data-visual="done"]')).toHaveCount(2, { timeout: 45_000 });
  await expect(page.getByRole('main', { name: 'Execution workspace', exact: true })).not.toContainText(/Review required|Simulate again|Workflow changed/);
  await expect(runAction(page).locator('[data-lifecycle-action="simulate"], [data-lifecycle-action="approve"]')).toHaveCount(0);
  await page.waitForTimeout(1_000);
  expect(owner.requested()).toBe(4); expect(await owner.sends()).toBe(4);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

test('P0 hotfix: while a step executes, asking to review or continue answers with the workflow status and next action, never "can\'t start the review"', async ({ page, request, networkGuard }) => {
  const owner = await setup(page, request);
  await added(page, 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 1 USDC');
  await added(page, 'swap 0.001 WETH to USDC on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 0.001 WETH');
  await runtimeReady(page);
  await pick(page, 'Review workflow');
  await expect(flofi(page)).toContainText('Do you confirm this workflow?', { timeout: 30_000 });
  await pick(page, 'Yes, I confirm');
  await pick(page, 'Yes, execute');
  await expect.poll(owner.requested).toBe(1);
  // The wallet is asking for step 1's approval: "continue" and "review workflow" say where the workflow stands and what to do now.
  for (const text of ['continue', 'Review workflow']) {
    await say(page, text);
    await expect(flofi(page)).toContainText('This workflow is executing: 0 of 2 steps completed');
    await expect(flofi(page)).toContainText('Confirm or decline the request in your wallet.');
    await expect(flofi(page)).not.toContainText(/can’t start the review|Simulate/);
  }
  expect(owner.requested()).toBe(1); expect(await owner.sends()).toBe(0);
  networkGuard.assertClean();
});

test('independent steps: an unapplied Canvas amount is resolved in the chat, then the real simulation runs without leaving the chat', async ({ page, request, networkGuard }) => {
  const owner = await setup(page, request);
  await added(page, 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 1 USDC');
  await added(page, 'swap 2 USDC to WETH on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 2 USDC');
  await runtimeReady(page);
  // An amount typed on step 2's card that cannot be applied (a valid draft is applied as soon as the card loses focus) blocks every simulation;
  // the chat names it — step, action, typed value — instead of failing, and changes nothing without an explicit answer.
  const amount = cards(page).nth(1).getByRole('textbox', { name: 'Source amount (USDC)', exact: true });
  await amount.fill('0');
  await say(page, 'Review workflow');
  await expect(flofi(page)).toContainText('Step 2 (Swap) has an amount you typed but did not apply: 0 USDC.');
  await expect(flofi(page)).toContainText('Should I apply it before reviewing the workflow?');
  await pick(page, 'Apply it');
  await expect(flofi(page)).toContainText('That amount cannot be applied: Enter a valid amount greater than 0.');
  // A Portuguese request is understood. A09 (intentional): it is answered in Portuguese, whatever the interface language (English here).
  await say(page, 'revisar workflow');
  await expect(flofi(page)).toContainText('A etapa 2 (Trocar) tem um montante digitado que não foi aplicado: 0 USDC.');
  await pick(page, 'Descartar');
  await expect(chat(page)).toContainText('Descartado. A etapa mantém o montante anterior.');
  await expect(flofi(page)).toContainText('Esta é a revisão da etapa 1 de 2.', { timeout: 30_000 });
  // Independent steps: step 2 is not funded by step 1, and both keep exactly their authored amounts.
  await expect(flofi(page).locator('[data-sequence-state="NEXT"]')).not.toContainText('from step');
  const workflow = JSON.parse(await readWorkflowIr(page)) as { nodes: { userConstraints: { kind: string; quantity?: { amount: string } }[] }[] };
  expect(workflow.nodes.map(node => node.userConstraints.find(c => c.kind === 'MAXIMUM_INPUT')?.quantity?.amount)).toEqual(['1000000', '2000000']);
  expect(owner.requested()).toBe(0); networkGuard.assertClean();
});

test('the wallet on another network than the step: the chat offers the existing network switch and continues the review by itself', async ({ page, request, networkGuard }) => {
  const owner = await setup(page, request, { chain: ARBITRUM_SEPOLIA });
  await added(page, 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 1 USDC');
  await added(page, 'swap 0.001 WETH to USDC on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 0.001 WETH');
  await say(page, 'Review workflow');
  await expect(flofi(page)).toContainText('but this step runs on Base Sepolia. Switch your wallet to Base Sepolia; I will continue the review once it is done.');
  await pick(page, 'Switch to Base Sepolia');
  await expect(chat(page)).toContainText('Your wallet is now on Base Sepolia. Continuing the review.', { timeout: 30_000 });
  await expect(flofi(page)).toContainText('Here is the review of step 1 of 2.', { timeout: 30_000 });
  expect((await walletRequests(page)).filter(method => method === 'wallet_switchEthereumChain')).toHaveLength(1);
  expect(owner.requested()).toBe(0); networkGuard.assertClean();
});

test('too little balance and a missing provider quote are explained exactly; nothing is signed or sent', async ({ page, request, networkGuard }) => {
  const owner = await setup(page, request);
  await added(page, 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 1 USDC');
  await added(page, 'swap 0.001 WETH to USDC on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 0.001 WETH');
  await runtimeReady(page);
  await control(request, 'MOCK_quotes', ['unavailable']);
  await pick(page, 'Review workflow');
  await expect(flofi(page)).toContainText('The simulation did not produce a review:', { timeout: 60_000 });
  await expect(flofi(page)).not.toContainText('Do you confirm');
  await control(request, 'MOCK_quotes', ['available']);
  // 0.1 USDC for a 1 USDC step: the wallet request never starts; the chat says why and nothing is sent.
  await control(request, 'MOCK_balance', ['100000']);
  await say(page, 'Review workflow');
  await expect(flofi(page)).toContainText('Here is the review of step 1 of 2.', { timeout: 30_000 });
  await pick(page, 'Yes, I confirm'); await pick(page, 'Yes, execute');
  await expect(chat(page)).toContainText('The wallet request could not start, and nothing was sent. Your available balance is too low for this workflow.', { timeout: 30_000 });
  await page.waitForTimeout(500);
  expect(owner.requested()).toBe(0); expect(await owner.sends()).toBe(0);
  await expect(chat(page)).not.toContainText('Step 1 of 2 completed');
  networkGuard.assertClean();
});

for (const width of [1920, 1440, 1280, 1024, 390, 375]) test(`chat-first layout at ${width}px: no third column beside the chat, summaries optional, nothing overflows`, async ({ page, request, networkGuard }, testInfo) => {
  await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
  const owner = await setup(page, request);
  await added(page, 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 1 USDC');
  await added(page, 'swap 0.001 WETH to USDC on Base Sepolia slippage 50 bps', 'Swap added to your workflow: 0.001 WETH');
  await runtimeReady(page);
  await say(page, 'Review workflow');
  await expect(flofi(page)).toContainText('Here is the review of step 1 of 2.', { timeout: 30_000 });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  // The Review in the chat never overflows its own column.
  expect(await flofi(page).locator('.conversation-review').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath(`build-${width}.png`) });
  for (const [name, grid, summary, details] of [['Simulate', '.simulate-workspace-grid', '.simulation-summary', '.review-panel-technical'],
    ['Execute', '.execute-workspace-grid', ROLLBACK_SHELL ? '.execution-summary' : '.execution-navigation', null]] as const) {
    await openEditorSection(page, name);
    await expect(page.locator(grid)).toBeVisible();
    if (name === 'Simulate') {
      // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (B2): Simulate's panel states the simulation result (the Review is authorized on Execute).
      if (ROLLBACK_SHELL) await expect(page.getByRole('complementary', { name: 'Simulation result', exact: true })).toHaveCount(1);
      // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: V2's card holds three facts at every width.
      else await expect(page.locator('.canvas-review-dock [data-simulation-fact]')).toHaveCount(3);
      await expect(page.locator('.simulation-workflow-canvas .canvas-review-dock')).toHaveCount(1);
    }
    // BUILD0-UX-001: Execute shows its short status panel instead of collapsed details (and no technical disclosure).
    if (details) { await expect(page.locator(summary)).toHaveCount(0); await openSimulationReviewPanel(page); await expect(page.locator(details)).toHaveCount(0); }
    else { await expect(page.locator(summary)).toBeVisible(); await expect(page.locator('.execution-details, .execute-technical')).toHaveCount(0); }
    if (ROLLBACK_SHELL) {
      // One column: the canvas (or timeline) frame — never a column of its own beside the chat. P0 hotfix (Simulate layout): on Simulate the
      // Review panel (no authorize control) is docked INSIDE the Canvas frame at every width. V2 UX cleanup 001 (owner-authorized): the panel has
      // no Technical details, and the Simulation Summary is not part of the public workspace.
      expect((await page.locator(grid).evaluate(element => getComputedStyle(element).gridTemplateColumns)).trim().split(/\s+/)).toHaveLength(1);
      // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (E11, P2-04, A10, intentional): up to 800 px the chat is the Conversation pane of the Plan /
      // Conversation switch (never stacked below the stage); the stage is the Plan pane.
      if (width <= 800) { await expect(page.locator('.stage-with-chat > .copilot')).toBeHidden(); await showMobilePane(page, 'conversation'); }
      const chatBox = (await page.locator('.stage-with-chat > .copilot').boundingBox())!;
      expect(chatBox.width).toBeGreaterThanOrEqual(Math.min(300, width - 32));
      // Wide screens keep the chat beside the stage; narrower screens stack it below, at full width.
      if (width > 800) {
        const stageBox = (await page.locator('.stage-with-chat > .main').boundingBox())!;
        if (width > 1280) expect(chatBox.x).toBeGreaterThanOrEqual(stageBox.x + stageBox.width - 1); else expect(chatBox.y).toBeGreaterThanOrEqual(stageBox.y + stageBox.height - 1);
      } else await expect(page.locator(grid)).toBeHidden();
      await page.locator('.stage-with-chat #mock-prompt').scrollIntoViewIfNeeded();
      await expect(page.locator('.stage-with-chat #mock-prompt')).toBeVisible();
      expect(await overflow()).toBeLessThanOrEqual(0);
    } else {
      // V2: two columns and never a third, the conversation left of the Canvas; the stage and its docked panel are inside the Canvas
      // column. On a phone the Canvas takes the whole width and the conversation is reached by closing it.
      const editor = page.locator('[data-appv2] [data-canvas="open"]'), chatColumn = page.locator('#mock-prompt').locator('xpath=ancestor::section[1]');
      expect((await editor.evaluate(element => getComputedStyle(element).gridTemplateColumns)).trim().split(/\s+/)).toHaveLength(2);
      const stageBox = (await page.locator(grid).boundingBox())!;
      if (width > 800) {
        const chatBox = (await chatColumn.boundingBox())!;
        expect(chatBox.width).toBeGreaterThanOrEqual(300);
        expect(chatBox.x + chatBox.width).toBeLessThanOrEqual(stageBox.x + 1);
        expect(stageBox.x + stageBox.width).toBeLessThanOrEqual(width + 1);
      } else {
        await expect(page.locator('#mock-prompt')).toBeHidden();
        expect(stageBox.x).toBeGreaterThanOrEqual(0); expect(stageBox.x + stageBox.width).toBeLessThanOrEqual(width + 1);
        await showMobilePane(page, 'conversation');
      }
      await page.locator('#mock-prompt').scrollIntoViewIfNeeded();
      await expect(page.locator('#mock-prompt')).toBeVisible();
      await expectNoSidewaysScroll(page, page.locator('#mock-prompt'));
    }
    await page.screenshot({ path: testInfo.outputPath(`${name.toLowerCase()}-${width}.png`), fullPage: true });
    await showMobilePane(page, 'plan');
  }
  expect(owner.requested()).toBe(0); networkGuard.assertClean();
});

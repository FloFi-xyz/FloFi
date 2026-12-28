// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CONVERSATIONAL-001 — the whole workflow through the FloFi chat: a chat request becomes a card at once (no proposal), "Review workflow"
 * runs the real simulation without leaving Build, the chat presents that Review, then asks for the workflow confirmation and, separately, for
 * execution; only the second explicit answer opens the existing wallet request. Follow-up comes from the durable record. Runs on the
 * execution-continuity harness (real public-swap UI/API/durable runtime, synthetic loopback RPC, scripted owner confirmations): MOCKED, no
 * public provider, RPC or broadcast; a chat message is never a signature.
 */
import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect, readWorkflowIr } from './fixtures';
import { installJourneyWallet, walletRequests } from './journey-fixtures';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { expectEditorSection, openBuilder, openEditorSection, showMobilePane, expectWalletProvider, walletInfo, submitEntryRequest, onV2, expectNoSidewaysScroll } from './build-entry-navigation';
import { chooseLanguage, revealCanvas } from './app-origin';

test.skip(process.env.FLOFI_SWAP_EXECUTION_E2E !== 'MOCKED_LOOPBACK_ONLY', 'Requires the opt-in loopback swap execution harness');
test.setTimeout(120_000);
/** The conversation log (by class: its accessible name is translated in Portuguese). */
const chat = (page: Page) => page.locator('.chat-messages[role="log"]');
/** FloFi's latest message. BUILD0-UX-001: the chat has no execution report card; the class stays excluded for older builds' markup. */
const flofi = (page: Page) => chat(page).locator('.message:not(.you):not(.conversation-execution-message)').last();
const cards = (page: Page) => page.locator('.build-flow-surface .composer-card');
/** BUILD0-UX-001: the removed execution report card (steps, operations, networks, hashes); the chat keeps FloFi's short messages only. */
const executionCard = (page: Page) => chat(page).locator('.conversation-execution');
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
/** Every wallet send waits for the test; `decline` makes that request the wallet's user rejection; `lose` loses the wallet's response. */
async function setup(page: Page, request: APIRequestContext, options: { decline?: number; lose?: number; language?: 'PT'; viewport?: { width: number; height: number }; entry?: boolean } = {}) {
  await control(request, 'MOCK_reset');
  const confirmations: (() => void)[] = []; let requested = 0;
  const owner = createTestWallet(), other = createTestWallet();
  await installJourneyWallet(page, [owner, other], { transactionControl: async (method, params) => {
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
      detail: { provider: w.ethereum, info: { rdns: 'io.metamask', name: 'MetaMask', uuid: 'conversational-metamask' } } })));
  });
  // P0 hotfix (locale contract): the language cookie is authoritative (storage alone no longer overrides the suite's English cookie).
  if (options.language) await chooseLanguage(page.context(), options.language);
  if (options.viewport) await page.setViewportSize(options.viewport);
  // BUILD0-UX-001: `entry` keeps the visit on Build 0, where the owner's first request is typed.
  if (options.entry) await page.goto('/app'); else await openBuilder(page);
  await expectWalletProvider(page, 'MetaMask');
  await expect(walletInfo(page)).toHaveAttribute('title', /Base Sepolia/);
  return { owner: owner.address, other: other.address, requested: () => requested, sends: () => control(request, 'MOCK_sends'),
    confirm: async () => { await expect.poll(() => confirmations.length).toBe(1); confirmations.shift()!(); } };
}
/** "Swap 1 USDC to WETH on Base Sepolia" through the chat: the card appears at once, with no proposal to accept. */
async function chatSwap(page: Page, amount = '1') {
  await say(page, `swap ${amount} USDC to WETH on Base Sepolia slippage 50 bps`);
  await expect(flofi(page)).toContainText(`Swap added to your workflow: ${amount} USDC`);
  await expect(flofi(page)).toContainText('Would you like to add another action or review your workflow?');
  await expect(page.getByRole('button', { name: /^Review proposed change:/ })).toHaveCount(0);
}
/** The runtime's availability read has answered (a cold server answers it late; asked earlier, the chat says it is unavailable). */
async function runtimeReady(page: Page) {
  await expect(page.locator('.canvas-primary-action [data-lifecycle-action="simulate"]')).toBeEnabled({ timeout: 30_000 });
}
/** "Review workflow": the real simulation runs without leaving Build, and the chat presents the Review with its confirmation question. */
async function chatReview(page: Page, option = 'Review workflow') {
  await runtimeReady(page);
  await pick(page, option);
  await expect(chat(page)).toContainText(/Simulating your workflow|Simulando o seu (fluxo|workflow)/);
  await expect(flofi(page)).toContainText(/Do you confirm this workflow\?|Você confirma este workflow\?/, { timeout: 30_000 });
  await expectEditorSection(page, 'Build');
}

test('Build 0 request → card at once → Review in chat → workflow confirmation → separate execution confirmation → wallet → reconciliation', async ({ page, request, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const owner = await setup(page, request, { entry: true });
  // BUILD0-UX-001: the first request is typed in Build 0; the same conversation commits it and continues in the Build 1 chat.
  await submitEntryRequest(page, 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps');
  await expectEditorSection(page, 'Build');
  await expect(chat(page).locator('.message.you > p')).toHaveText(['swap 1 USDC to WETH on Base Sepolia slippage 50 bps']);
  await expect(flofi(page)).toContainText('Swap added to your workflow: 1 USDC');
  await expect(flofi(page)).toContainText('Would you like to add another action or review your workflow?');
  await expect(page.getByRole('button', { name: /^Review proposed change:/ })).toHaveCount(0);
  await expect(cards(page)).toHaveCount(1);
  const authored = JSON.parse(await readWorkflowIr(page)) as { revision: number; nodes: { actionType: string }[] };
  expect(authored.revision).toBe(1); expect(authored.nodes.filter(node => node.actionType === 'asset.swap.exact-input')).toHaveLength(1);
  await expect(page.locator('.copilot')).toHaveAttribute('data-conversation-phase', 'READY_TO_REVIEW');
  await chatReview(page);
  // The chat's Review shows the simulation's own values, the same the Simulate stage presents; nothing is invented.
  const review = flofi(page).getByRole('region', { name: 'Workflow review', exact: true });
  // KAN-127c: compact figures stay visible; Technical details stay collapsed until opened.
  await expect(review).toContainText('1 USDC'); await expect(review).toContainText('Minimum');
  await expect(review.locator('dt', { hasText: /^Network fee$/ }).first().locator('xpath=following-sibling::dd')).toHaveText('Not provided by this simulation');
  await expect(review.locator('details.conversation-review-technical')).toHaveCount(1);
  await expect(review.locator('details.conversation-review-technical')).not.toHaveAttribute('open');
  const received = (await review.locator('dt', { hasText: /^Receives$/ }).first().locator('xpath=following-sibling::dd').innerText()).replace(/^≈\s*/, '').trim();
  expect(received).toMatch(/^\d+(\.\d+)? WETH$/);
  await openEditorSection(page, 'Simulate');
  await expect(page.locator('.simulation-workflow-canvas .canvas-review-dock')).toContainText(received.split(' ')[0]!);
  // The conversation survives stage navigation, with its open question.
  const messages = await chat(page).locator('.message').count();
  await openEditorSection(page, 'Execute'); await openEditorSection(page, 'Build');
  await expect(chat(page).locator('.message')).toHaveCount(messages);
  await expect(page.locator('.copilot')).toHaveAttribute('data-conversation-phase', 'AWAITING_WORKFLOW_CONFIRMATION');
  // An unclear answer changes nothing.
  await say(page, 'yes but make it 2 USDC');
  await expect(flofi(page)).toContainText('Please answer yes or no.');
  await pick(page, 'Yes, I confirm');
  await expect(flofi(page)).toContainText('Nothing has been signed or sent.');
  await expect(flofi(page)).toContainText('Would you like to execute this workflow now?');
  await page.waitForTimeout(300); expect(owner.requested()).toBe(0);
  await pick(page, 'Yes, execute');
  // The existing Authorize-in-wallet control: Review acceptance and exactly the first wallet request.
  await expect.poll(owner.requested).toBe(1);
  await expect(chat(page)).toContainText('Preparing your reviewed wallet request: FloFi re-checks the quote, your wallet and its network first. Then confirm or reject it in your wallet; FloFi never signs for you.');
  await expect(page.locator('.copilot')).toHaveAttribute('data-conversation-phase', 'AWAITING_WALLET');
  await owner.confirm();
  // The approval is confirmed; the swap is a separate wallet request, asked for separately.
  // BUILD-FLOFI-E2E-RELIABILITY-001: FloFi names what landed (an approval is never the swap) and what has not been sent yet.
  await expect(flofi(page)).toContainText('Approve USDC is confirmed on-chain. An approval only allows the spend; it is not the action itself.', { timeout: 30_000 });
  await expect(flofi(page)).toContainText('Swap has not been sent yet and needs its own confirmation in your wallet. Continue to your wallet?');
  await page.waitForTimeout(300); expect(owner.requested()).toBe(1);
  await pick(page, 'Continue');
  await expect.poll(owner.requested).toBe(2);
  await owner.confirm();
  await expect(flofi(page)).toContainText('Execution completed', { timeout: 30_000 });
  // BUILD0-UX-001: no execution report in the chat (no step list, operations or transaction hashes); Execute and the Dashboard keep the record.
  await expect(executionCard(page)).toHaveCount(0);
  // BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004 (owner requirement): the completion message links its transactions on the explorer, only as that
  // message's own "View transaction" links — never a hash, an operation list or any other transaction link.
  await expect(chat(page).locator('code, .conversation-execution-operations')).toHaveCount(0);
  expect(await chat(page).locator('a[href*="/tx/"]').evaluateAll(links => links.filter(link => !link.closest('.copilot-explorer-link')).length)).toBe(0);
  await expect(chat(page).locator('.copilot-explorer-link a[href*="/tx/"]').first()).toHaveText(/^View transaction/);
  await expect(chat(page)).not.toContainText(/steps confirmed|Current step|Action transaction|Approval transaction/);
  await page.screenshot({ path: '.tmp/build0-chat-after-execution.png' });
  await openEditorSection(page, 'Execute');
  await expect(page.locator('.execution-status-panel')).toContainText('Execution completed');
  await page.screenshot({ path: '.tmp/build0-execute-result.png', fullPage: true });
  await expect(page.locator('.execution-status-panel')).toContainText('1 of 1');
  // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P04): the transactions are the card's own explorer links, not a technical list beside it.
  await expect(page.locator('.execution-status-panel').getByRole('link', { name: /View transaction/ })).toHaveCount(1);
  await expect(page.getByText(/^(Result details|View technical details)$/)).toHaveCount(0);
  await page.getByRole('button', { name: 'View in Dashboard', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/dashboard$/);
  expect(await owner.sends()).toBe(2);
  expect((await walletRequests(page)).filter(method => method === 'eth_sendTransaction')).toHaveLength(2);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

test('a correction retires the Review; a second action keeps the first; an unsupported pair is explained; a declined wallet request is not submitted', async ({ page, request, networkGuard }) => {
  const owner = await setup(page, request, { decline: 1 });
  await chatSwap(page);
  await chatReview(page);
  await pick(page, 'No');
  await expect(flofi(page)).toContainText('Nothing was signed or sent.');
  // Correcting the reviewed step through the chat changes the revision and retires that Review.
  const nodeId = (JSON.parse(await readWorkflowIr(page)) as { nodes: { nodeId: string; actionType: string }[] }).nodes.find(node => node.actionType === 'asset.swap.exact-input')!.nodeId;
  await say(page, `set ${nodeId} amount 3`);
  // P1-03 (intentional): an edit is said as what changed, before → after.
  await expect(flofi(page)).toContainText('Swap: 1 → 3 USDC.');
  await expect(flofi(page)).toContainText('Any earlier simulation or review of this workflow no longer applies.');
  const corrected = JSON.parse(await readWorkflowIr(page)) as { revision: number; nodes: { nodeId: string }[] };
  expect(corrected.revision).toBe(2);
  // A second action keeps the first exactly as it is.
  await pick(page, 'Add another action');
  await expect(flofi(page)).toContainText('Describe the next action');
  await say(page, 'swap 2 USDC to WETH on Base Sepolia slippage 50 bps');
  await expect(flofi(page)).toContainText('Swap added to your workflow: 2 USDC');
  await expect(cards(page)).toHaveCount(2);
  const both = JSON.parse(await readWorkflowIr(page)) as { nodes: { nodeId: string }[] };
  expect(both.nodes.find(node => node.nodeId === nodeId)).toEqual(corrected.nodes.find(node => node.nodeId === nodeId));
  // BUILD-FLOFI-CHAT-E2E-FIX-002: two independent swaps run as a sequence (no runtime serves them as one route): the review lists both actions,
  // simulates step 1 now and step 2 after step 1 reconciles. Declining it changes nothing.
  await pick(page, 'Review workflow');
  await expect(flofi(page)).toContainText('Here is the review of step 1 of 2.', { timeout: 30_000 });
  await expect(flofi(page).locator('[data-sequence-state]')).toHaveCount(2);
  await expect(flofi(page)).toContainText('Do you confirm this workflow?');
  await pick(page, 'No');
  expect(owner.requested()).toBe(0);
  // The chat's Undo removes the second action only.
  await say(page, 'undo');
  await expect(flofi(page)).toContainText('Undone.');
  await expect(cards(page)).toHaveCount(1);
  await chatReview(page, 'Review workflow');
  await pick(page, 'Yes, I confirm'); await pick(page, 'Yes, execute');
  await expect.poll(owner.requested).toBe(1);
  await owner.confirm();
  // The wallet declined: nothing was submitted, and the chat never reports an execution (FloFi says so in one short message).
  await expect(flofi(page)).toContainText('Transaction not submitted', { timeout: 30_000 });
  await expect(executionCard(page)).toHaveCount(0);
  await expect(chat(page)).not.toContainText('Execution completed');
  expect(await owner.sends()).toBe(0);
  networkGuard.assertClean();
});

test('another wallet never inherits a confirmation: the open question is retired, the conversation stays, and a stale "yes" executes nothing', async ({ page, request, networkGuard }) => {
  const owner = await setup(page, request);
  await chatSwap(page);
  await chatReview(page);
  await pick(page, 'Yes, I confirm');
  await expect(flofi(page)).toContainText('Would you like to execute this workflow now?');
  const before = await chat(page).locator('.message:not(.conversation-execution-message)').count();
  await page.evaluate(address => (window as unknown as { flofiJourneyWallet: { switchAccount(address: string): void } }).flofiJourneyWallet.switchAccount(address), owner.other);
  // HOTFIX-P1-FLIGHT-ACCESS-AND-CHAT-RECOVERY-001 (production 2026-11-16): the conversation belongs to the account and the workflow, never to a
  // wallet, so a wallet switch no longer wipes it (the reported chat loss). What must never carry over still does not:
  // the open confirmation was bound to the previous wallet and is retired at once, its answer buttons are gone, and FloFi says why.
  await expect(flofi(page)).toContainText('The connected wallet changed, so the confirmation no longer applies.', { timeout: 15_000 });
  await expect(chat(page).locator('.message:not(.conversation-execution-message)')).toHaveCount(before + 1);
  await expect(chat(page).getByRole('button', { name: 'Yes, execute', exact: true })).toHaveCount(0);
  // A stale typed "yes" executes nothing: execution needs a fresh Review with this wallet and both confirmations again.
  await say(page, 'Yes, execute');
  await expect(chat(page).locator('.message:not(.conversation-execution-message)')).toHaveCount(before + 3);
  await page.waitForTimeout(500);
  await expect(page.locator('.copilot')).not.toHaveAttribute('data-conversation-phase', 'AWAITING_WALLET');
  await expect(chat(page)).not.toContainText('Preparing your reviewed wallet request');
  expect(owner.requested()).toBe(0); expect(await owner.sends()).toBe(0);
  networkGuard.assertClean();
});

test('an unresolved wallet response restored after reload is followed read-only: no duplicate submission', async ({ page, request, networkGuard }) => {
  const owner = await setup(page, request, { lose: 1 });
  await chatSwap(page);
  await chatReview(page);
  await pick(page, 'Yes, I confirm'); await pick(page, 'Yes, execute');
  await expect.poll(owner.requested).toBe(1);
  await owner.confirm();
  await expect(flofi(page)).toContainText(/unresolved|uncertain/i, { timeout: 30_000 });
  const sends = await owner.sends();
  await page.reload();
  // BUILD0-UX-001: the recovered run never stays behind Build 0: the visit opens Build 1 with the chat following it. V2 reopens the
  // plan's conversation (its Editor area, never the blank start); its Canvas then opens on Create.
  if (await onV2(page)) { await expect(page.locator('[data-appv2]')).toHaveAttribute('data-area', 'editor', { timeout: 30_000 }); await revealCanvas(page); }
  await expectEditorSection(page, 'Build', { timeout: 30_000 });
  await expect(chat(page)).toContainText('FloFi restored this workflow’s execution from its saved record.', { timeout: 30_000 });
  await expect(flofi(page)).toContainText(/unresolved|uncertain/i);
  await expect(executionCard(page)).toHaveCount(0);
  // Only observation is offered; asking for the status or a new review never resends anything.
  await say(page, 'check status');
  await say(page, 'Review workflow');
  await page.waitForTimeout(1_000);
  expect(owner.requested()).toBe(1); expect(await owner.sends()).toEqual(sends);
  await expect(chat(page).getByRole('button', { name: /Yes, execute|Continue/ })).toHaveCount(0);
  networkGuard.assertClean();
});

for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) test(`Portuguese chat journey at ${viewport.width}px: card, Review and confirmation questions in PT-BR`, async ({ page, request, networkGuard }) => {
  const owner = await setup(page, request, { language: 'PT', viewport });
  await say(page, 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps');
  await expect(flofi(page)).toContainText('Quer adicionar outra ação ou revisar o seu fluxo?');
  await runtimeReady(page);
  await say(page, 'Revisar workflow');
  await expect(flofi(page)).toContainText('Você confirma este fluxo?', { timeout: 30_000 });
  await expect(flofi(page).locator('.conversation-review')).toHaveAttribute('aria-label', 'Revisão do fluxo');
  await expect(flofi(page).locator('.conversation-review')).toContainText('Mínimo');
  await expect(flofi(page).locator('.conversation-review details.conversation-review-technical summary')).toHaveText('Detalhes técnicos');
  await expect(flofi(page).locator('.conversation-review details.conversation-review-technical')).not.toHaveAttribute('open');
  await pick(page, 'Sim, confirmo');
  await expect(flofi(page)).toContainText('Quer executar este fluxo agora?');
  await pick(page, 'Agora não');
  await expect(flofi(page)).toContainText('Nada foi assinado nem enviado.');
  expect(owner.requested()).toBe(0);
  // The chat stays usable on every stage, and the layout never scrolls sideways.
  // BUILD-FLOFI-CHAT-EDITOR-UX-001: Simulate is the Editor's simulation section. BUILD-FLOFI-BUILDER-UX-002: it opens from the Editor's
  // Criar → Simular → Executar stepper, which replaced the footer's section buttons with the same target.
  // P0 approved UX (board 03b): the stepper sits in the top bar (the former tabs are gone).
  await openEditorSection(page, 'Simulate');
  // E11 (A10, intentional): on a phone the chat is the Conversation pane of the Plan / Conversation switch.
  await showMobilePane(page, 'conversation');
  await expect(page.locator(await onV2(page) ? '#mock-prompt' : '.stage-with-chat #mock-prompt')).toBeVisible();
  await expectNoSidewaysScroll(page, page.locator('#mock-prompt'));
  networkGuard.assertClean();
});

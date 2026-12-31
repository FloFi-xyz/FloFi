// SPDX-License-Identifier: AGPL-3.0-only
/** FloFi-side host contracts, never live ChatGPT/Claude or wallet apps. Network guard permits loopback app traffic only. */
import { test, expect } from '@playwright/test';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet.ts';
import { AUTHORIZE_IN_WALLET, proveConnectedEvmWallet, signingSurface } from './fixtures';
import { guardedContext, installJourneyWallet, journeySends, walletRequests } from './journey-fixtures';
import { assertMcpHarness, connectViaBrowser, hostLog, mcpClient, openHost, panelHtmlOf } from './mcp-fixtures';
import { routerControl } from './router-fixtures';

const strategy = { action: 'bridge', sourceNetwork: 'base-sepolia', destinationNetwork: 'arbitrum-sepolia', asset: 'USDC', amount: '1' };
test.beforeAll(assertMcpHarness);
test.setTimeout(90_000);

for (const hostName of ['ChatGPT fixture', 'Claude fixture']) {
  test(`${hostName}: private panel handoff, nonsecret browser fallback, proof-loaded proposal and consumed-link recovery`, async ({ browser }) => {
    const owner = createTestWallet();
    await routerControl('MOCK_reset', [{ network: 'testnet', owner: owner.address, wallets: [] }]);
    const { context, unexpected } = await guardedContext(browser), consent = await context.newPage();
    const client = mcpClient(context.request, (await connectViaBrowser(consent, context.request)).accessToken);
    const composed = await client.tool('compose_strategy', { strategy });
    const result = await client.toolResult('request_user_approval', { strategy, workflowHash: composed.workflowHash });
    expect(JSON.stringify(result.content) + JSON.stringify(result.structuredContent)).not.toContain('flofi_hs_');
    const fallback = String(result.structuredContent!.approvalUrl);
    expect(fallback).toMatch(/\/approve#apr_[a-z2-7]{26}$/);
    const host = await context.newPage();
    const panel = await openHost(host, client, await panelHtmlOf(client, 'ui://flofi/approval-panel-chat-first-v3.html'), {}, result, { hostName });
    await expect(panel.getByRole('button', { name: 'Open FloFi in MetaMask' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Open FloFi in Phantom' })).toHaveCount(0);
    const elsewhere = await guardedContext(browser), stranger = await elsewhere.context.newPage();
    await stranger.goto(fallback);
    await expect(stranger.locator('.approval-page [role=alert]')).toHaveText('Use the FloFi account connected to your assistant.');
    // P0 approved UX (board 03b): no product navigation here — neither the Editor stepper nor the ☰ drawer (the former stage tabs are gone).
    await expect(stranger.getByRole('navigation', { name: 'Editor steps' })).toHaveCount(0);
    await expect(stranger.getByRole('button', { name: 'Open navigation' })).toHaveCount(0);
    // A normal browser with the original OAuth account opens the universal fallback without asking the model for a capability.
    const page = await context.newPage(); await installJourneyWallet(page, [owner]);
    await page.goto(fallback);
    // BUILD-FLOFI-UX-UI-002: the proposal's compact notice inside the normal workspace. BUILD-SOLANA-TRANSFER-UX-001: the link opens the
    // minimal signing surface, which already lists the exact requested action.
    const region = page.getByRole('region', { name: /^Proposal from / });
    await expect(region).toContainText('Nothing is authorized yet.');
    await expect(signingSurface(page).getByRole('list', { name: 'Requested actions' })).toContainText('Base Sepolia');
    await region.getByText('Open with a mobile wallet', { exact: true }).click();
    const metaMask = new URL((await region.getByRole('link', { name: 'Open FloFi in MetaMask', exact: true }).getAttribute('href'))!);
    expect(metaMask.hash).toMatch(/^#flofi_hs_/);
    expect(metaMask.pathname + metaMask.search).not.toContain('flofi_hs_');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Rejecting here (V2-MCP-APPROVAL-UX-003: the card's "Reject request", the request's own close) grants nothing, and reopening the original
    // reference remains possible before it is consumed.
    await signingSurface(page).getByRole('button', { name: 'Reject request', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Request rejected' })).toBeVisible();
    expect(await journeySends()).toBe(0);
    const reopened = await page.goto(fallback);
    expect(reopened?.status() ?? 200).toBe(200);
    await expect(region).toContainText('Nothing is authorized yet.');
    // Simulate an interruption after the server sees the exact workflow but before the client receives the apply result.
    let interrupted = false;
    await page.route('**/approve', async route => {
      const body = route.request().postData() ?? '';
      // The apply call carries the link's secret and the workflow; the workspace's own actions (now on a populated Canvas) carry no secret.
      if (!interrupted && route.request().headers()['next-action'] && body.includes('"workflowId"') && body.includes('flofi_hs_')) {
        interrupted = true; const response = await route.fetch(); expect(response.status()).toBe(200); await route.abort('failed');
      } else await route.continue();
    });
    // The proof loads the proposal at once: claim, restore, apply (whose response is lost here).
    await proveConnectedEvmWallet(page, region, owner.address);
    await expect(region.getByRole('alert')).toHaveText('Approval status unconfirmed. Reload to check.');
    await page.unroute('**/approve');
    // After a reload the consumed session is recovered for its proven owner, restored only on the owner's explicit choice.
    await page.reload();
    await expect(region).toContainText('This proposal is already in a FloFi workflow for your wallet.');
    await region.getByRole('button', { name: 'Restore proposal' }).click();
    await expect(region.getByRole('status')).toContainText('Proposal restored for its proven owner.');
    // The restored proposal gets FloFi's own fresh read-only simulation; MOCKED evidence keeps the one owner action disabled.
    await expect(signingSurface(page).getByRole('button', { name: AUTHORIZE_IN_WALLET, exact: true })).toBeDisabled({ timeout: 30_000 });
    expect(await walletRequests(page)).not.toContain('eth_sendTransaction');
    expect(await journeySends()).toBe(0);
    // Browser history may restore the same consumed fragment. Only its existing proven owner can reconstruct it.
    const consumed = await page.evaluate(() => sessionStorage.getItem('flofi.approval.secret'));
    await page.goto(new URL(`/approve#${consumed}`, fallback).href);
    await expect(region).toContainText('Nothing is authorized yet.');
    // A different presented link must clear the old recovery hint, even in that proven owner's tab.
    await page.goto(new URL('/approve#flofi_hs_' + 'x'.repeat(43), fallback).href);
    await expect(page.locator('.approval-page [role=alert]')).toHaveText('Approval link not found.');
    await expect(region).toHaveCount(0);
    await panel.getByRole('button', { name: 'Refresh status' }).click();
    await expect.poll(async () => (await hostLog(host)).modelContext.length).toBeGreaterThan(0);
    expect(JSON.stringify((await hostLog(host)).modelContext)).not.toMatch(/flofi_hs_|approvalUrl|walletLinks/);
    expect([...unexpected, ...elsewhere.unexpected]).toEqual([]);
    await elsewhere.context.close(); await context.close();
  });
}

test('a delayed apply response cannot restore the previous proposal after another link is presented', async ({ browser }) => {
  const owner = createTestWallet();
  await routerControl('MOCK_reset', [{ network: 'testnet', owner: owner.address, wallets: [] }]);
  const { context, unexpected } = await guardedContext(browser), consent = await context.newPage();
  const client = mcpClient(context.request, (await connectViaBrowser(consent, context.request)).accessToken);
  const composed = await client.tool('compose_strategy', { strategy });
  const result = await client.toolResult('request_user_approval', { strategy, workflowHash: composed.workflowHash });
  const page = await context.newPage(); await installJourneyWallet(page, [owner]);
  await page.goto(String(result.structuredContent!.approvalUrl));
  const region = page.getByRole('region', { name: /^Proposal from / });
  await expect(region).toContainText('Nothing is authorized yet.');
  let releaseApply!: () => void, notifyApplied!: () => void;
  const held = new Promise<void>(resolve => { releaseApply = resolve; });
  const applied = new Promise<void>(resolve => { notifyApplied = resolve; });
  await page.route('**/approve', async route => {
    const body = route.request().postData() ?? '';
    if (route.request().headers()['next-action'] && body.includes('"workflowId"') && body.includes('flofi_hs_')) {
      const response = await route.fetch(); expect(response.status()).toBe(200);
      notifyApplied(); await held; await route.fulfill({ response });
    } else await route.continue();
  });
  try {
    // The proof starts the claim and apply; the apply response is held while another link is presented.
    await proveConnectedEvmWallet(page, region, owner.address);
    await applied;
    // Keep the component mounted while the old response is in flight.
    await page.evaluate(() => { window.location.hash = 'flofi_hs_' + 'x'.repeat(43); });
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('flofi.approval.id'))).toBeNull();
    releaseApply();
    await expect(page.getByRole('heading', { name: 'Open this link from your assistant' })).toBeVisible();
    await expect(page.locator('.approval-page [role=alert]')).toHaveText('Approval link not found.');
    await expect(region).toHaveCount(0);
    // P0 approved UX (board 03b): no product navigation here — neither the Editor stepper nor the ☰ drawer (the former stage tabs are gone).
    await expect(page.getByRole('navigation', { name: 'Editor steps' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open navigation' })).toHaveCount(0);
    expect(await journeySends()).toBe(0);
    expect(await walletRequests(page)).not.toContain('eth_sendTransaction');
    expect(unexpected).toEqual([]);
  } finally { releaseApply(); await context.close(); }
});

test('host link refusal leaves a usable private fallback and concurrent clicks mint only one session', async ({ browser }) => {
  const { context, unexpected } = await guardedContext(browser), consent = await context.newPage();
  const client = mcpClient(context.request, (await connectViaBrowser(consent, context.request)).accessToken);
  const composed = await client.tool('compose_strategy', { strategy });
  const result = await client.toolResult('request_user_approval', { strategy, workflowHash: composed.workflowHash });
  const host = await context.newPage();
  const panel = await openHost(host, client, await panelHtmlOf(client, 'ui://flofi/approval-panel-chat-first-v3.html'), {}, result, { openLinkRefused: true });
  await panel.getByRole('button', { name: 'Open FloFi', exact: true }).evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect(panel.getByText('OPEN_LINK_REFUSED', { exact: true })).toBeVisible();
  const log = await hostLog(host);
  expect(log.toolCalls.filter(name => name === 'open_approval_session')).toHaveLength(1);
  await expect(panel.locator('code')).toHaveText(log.openLinks[0]!);
  expect(unexpected).toEqual([]); await context.close();
});

test('a rejected wallet proof leaves the proposal unclaimed and can be retried without any spend authorization', async ({ browser }) => {
  const owner = createTestWallet();
  await routerControl('MOCK_reset', [{ network: 'testnet', owner: owner.address, wallets: [] }]);
  const { context, unexpected } = await guardedContext(browser), consent = await context.newPage();
  const client = mcpClient(context.request, (await connectViaBrowser(consent, context.request)).accessToken);
  const composed = await client.tool('compose_strategy', { strategy });
  const result = await client.toolResult('request_user_approval', { strategy, workflowHash: composed.workflowHash });
  const page = await context.newPage(); await installJourneyWallet(page, [owner]);
  await page.goto(String(result.structuredContent!.approvalUrl));
  const region = page.getByRole('region', { name: /^Proposal from / });
  await expect(region).toContainText('Nothing is authorized yet.');
  await page.evaluate(() => {
    const provider = (window as unknown as { ethereum: { request(input: { method: string }): Promise<unknown> } }).ethereum;
    const original = provider.request;
    let rejected = false;
    provider.request = input => {
      if (input.method === 'personal_sign' && !rejected) { rejected = true; return Promise.reject(Object.assign(new Error('Rejected'), { code: 4001 })); }
      return original(input);
    };
  });
  await proveConnectedEvmWallet(page, region, owner.address);
  // BUILD-FLOFI-MAINNET-PRODUCT-001 (F): the wallet's decline (4001) is named in plain words, never as a code.
  await expect(region.getByRole('alert')).toContainText('You declined the request in your wallet. Nothing was signed.');
  // Nothing was claimed or loaded: the signing surface offers no simulation or authorization.
  await expect(signingSurface(page)).toBeVisible();
  await expect(page.locator('button[data-lifecycle-action]:enabled')).toHaveCount(0);
  expect(await client.tool('get_approval_status', { approvalId: result.structuredContent!.approvalId })).toMatchObject({ status: 'PENDING', claimed: false, authority: 'NONE' });
  await proveConnectedEvmWallet(page, region, owner.address);
  // The retried proof loads the proposal; still nothing is signed or sent.
  await expect(region.getByRole('status')).toContainText('Ready for your review.');
  expect(await client.tool('get_approval_status', { approvalId: result.structuredContent!.approvalId })).toMatchObject({ claimed: true, applied: true, authority: 'NONE' });
  expect(await journeySends()).toBe(0);
  expect(await walletRequests(page)).not.toContain('eth_sendTransaction');
  expect(unexpected).toEqual([]); await context.close();
});

test('progress reporting projects public facts even when a host returns unexpected fields', async ({ browser }) => {
  const { context, unexpected } = await guardedContext(browser), consent = await context.newPage();
  const client = mcpClient(context.request, (await connectViaBrowser(consent, context.request)).accessToken);
  const composed = await client.tool('compose_strategy', { strategy });
  const result = await client.toolResult('request_user_approval', { strategy, workflowHash: composed.workflowHash });
  const fake = { ...client, toolResult: async () => ({ structuredContent: { ok: true, status: 'APPLIED', runs: [{ executionId: 'run-test',
    flow: 'crosschain-router-testnet', status: 'RECONCILED', reconciled: true, terminal: true, evidenceEnvironment: 'MOCKED',
    evidenceBundleHash: '0x' + 'a'.repeat(64), approvalUrl: 'flofi_hs_' + 'x'.repeat(43), signature: 'hidden', transaction: 'hidden' }] } }) };
  const host = await context.newPage();
  const panel = await openHost(host, fake, await panelHtmlOf(client, 'ui://flofi/approval-panel-chat-first-v3.html'), {}, result);
  await panel.getByRole('button', { name: 'Refresh status' }).click();
  await expect.poll(async () => (await hostLog(host)).modelContext.length).toBe(1);
  expect(JSON.stringify((await hostLog(host)).modelContext)).not.toMatch(/flofi_hs_|hidden|approvalUrl|signature|transaction/);
  expect(JSON.stringify((await hostLog(host)).modelContext)).toContain('MOCKED');
  expect(unexpected).toEqual([]); await context.close();
});

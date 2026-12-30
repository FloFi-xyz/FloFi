// SPDX-License-Identifier: AGPL-3.0-only
/** Real product/API/service code; synthetic loopback read responses. No financial execution claim. */
import { test, expect, continueToAuthorization, runAction, AUTHORIZE_REVIEW, simulationFacts } from './fixtures';
import { installJourneyWallet, walletRequests, setWalletChain } from './journey-fixtures';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { hashArtifactBytes, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { expectEditorSection, openBuilder, openEditorSection, openPublicReviewPanel, addCanvasStep, walletInfo, switchLanguage, chooseActionNetwork } from './build-entry-navigation';

const AUTORIZAR = /^(Assinar e executar|Autorizar uso do token)$/;
for (const [network, chain] of [['Base Sepolia', '0x14a34'], ['Ethereum Sepolia', '0xaa36a7']] as const) {
  test(`${network}: Canvas → real read client estimate → Simulate → Review; locale preserves authority and wallet changes invalidate it`, async ({ page, request, networkGuard }) => {
    test.setTimeout(90_000);
    if (process.env.FLOFI_SWAP_READ_E2E !== 'MOCKED_LOOPBACK_ONLY') throw Error('READ_HARNESS_REQUIRED');
    const owner = createTestWallet(); await installJourneyWallet(page, [owner], { chain });
    const workflows: SemanticWorkflow[] = [];
    page.on('request', event => { if (event.url().endsWith('/api/build-estimate')) workflows.push(event.postDataJSON().workflow as SemanticWorkflow); });
    await openBuilder(page);
    // BUILD-FLOFI-PRODUCT-UX-001: compact chrome shows the short address; network stays in the title tooltip.
    await expect(walletInfo(page)).toHaveAttribute('title', new RegExp(network));
    await addCanvasStep(page, 'swap');
    const card = page.locator('.build-flow-surface .composer-card').first();
    await card.getByRole('button', { name: 'Select source token', exact: true }).click();
    await chooseActionNetwork(page, network);
    await page.getByRole('button', { name: 'Hide token picker', exact: true }).click();
    await card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true }).fill('1');
    await card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true }).press('Enter');
    await expect(card.locator('.composer-destination-box')).toContainText('0.0005');
    await expect(card.locator('.composer-provider')).toHaveText('Uniswap V3');
    await expect(card.locator('.composer-provider')).toHaveAttribute('title', 'Estimate from Uniswap V3');
    await expect(card).not.toContainText(/Approximate|Simulate before review/);
    await expect(card.locator('.composer-quote-note')).toHaveCount(0);
    await expect.poll(() => workflows.length).toBeGreaterThan(0);
    const workflow = workflows.at(-1)!, revision = await page.locator('.summary-bar').getAttribute('data-workflow-revision');
    const hash = hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow)));
    await openEditorSection(page, 'Simulate');
    // V2 UX cleanup 001 (owner-authorized): the public Review panel has no Technical details; the simulated result is read on the panel itself.
    // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: the card beside the Canvas comes with the result.
    await expect(page.locator('.canvas-review-dock')).toHaveCount(0);
    const primary = runAction(page);
    await page.getByRole('button', { name: 'Simulate workflow', exact: true }).click();
    await expect(simulationFacts(page)).toBeVisible({ timeout: 30_000 });
    const panel = await openPublicReviewPanel(page);
    await expect(panel).toContainText('0.0005 WETH');
    await expect(panel).not.toContainText('The workflow has changed.');
    // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, B2) / UX-05: Simulate states the result with no authorization; its one next action, "Continue to
    // authorization" (in V2 the footer's, under the Canvas), opens Execute (C1), where the one owner action, "Execute workflow" (Review acceptance, then the wallet request), is offered. This read-only
    // acceptance never clicks it: nothing is accepted or requested, and locale and wallet changes act on the fresh Review's authority.
    await expect(page.getByRole('button', { name: /^Authorize (in wallet|workflow)$/ })).toHaveCount(0);
    const reviewOperation = continueToAuthorization(page);
    await expect(reviewOperation).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Continue to authorization', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: AUTHORIZE_REVIEW })).toHaveCount(0);
    // The decision row the panel states for a swap (its minimum); the manifest's limits are no longer shown publicly, and no engineering surface is.
    await expect(panel).not.toContainText(/Minimum you receive|Estimated minimum/);
    await panel.getByRole('button', { name: 'Amount details', exact: true }).click();
    await expect(page.locator('.value-details-panel:popover-open')).toContainText(/Minimum you receive|Estimated minimum/);
    await page.keyboard.press('Escape');
    await expect(panel.getByRole('button', { name: /^Authorize/ })).toHaveCount(0);
    await expect(page.locator('main pre, .simulation-technical, .review-workspace, .review-authorization-details')).toHaveCount(0);
    // Quote arrival does not edit the IR or semantic revision.
    await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', revision!);
    expect(hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflows.at(-1))))).toBe(hash);
    await reviewOperation.click();
    await expectEditorSection(page, 'Execute');
    await expect(primary.getByRole('button', { name: AUTHORIZE_REVIEW })).toBeEnabled();
    await expect(page.getByRole('button', { name: AUTHORIZE_REVIEW })).toHaveCount(1);
    const before = await walletRequests(page);
    expect(before).not.toContain('eth_sendTransaction');
    await switchLanguage(page, 'PT');
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await expect(primary.getByRole('button', { name: AUTORIZAR })).toBeEnabled();
    expect(await walletRequests(page)).toEqual(before);
    await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', revision!);
    // Returning to the reviewed network cannot revive authorization.
    await setWalletChain(page, '0x1');
    await expect(primary.getByRole('button', { name: AUTORIZAR })).toHaveCount(0);
    await setWalletChain(page, chain);
    await expect(primary.getByRole('button', { name: AUTORIZAR })).toHaveCount(0);
    // C2 wording on Execute: the Review must be refreshed (the step's "Simulate again", nothing sent).
    await expect(primary.getByRole('button', { name: 'Atualizar revisão', exact: true })).toBeVisible();
    expect(await walletRequests(page)).not.toContain('eth_sendTransaction');
    const reads = await request.get('https://127.0.0.1:8558/', { ignoreHTTPSErrors: true });
    expect((await reads.json()).methods.every((method: string) => ['eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call'].includes(method))).toBe(true);
    networkGuard.assertClean();
  });
}

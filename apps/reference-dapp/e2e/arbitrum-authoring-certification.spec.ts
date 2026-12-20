// SPDX-License-Identifier: AGPL-3.0-only
/** Normal /app Copilot beside Canvas, committed model replay, no substituted server actions and no financial authority. */
import { test, expect, assertPassiveWallet, installPassiveWallet, readWorkflowIr, CHAT_COMMITTED } from './fixtures';
import { replayProviderLogos, expectReviewedImagesOnly } from './asset-logo-replay';
import { ARBITRUM_CERTIFICATION_CASES as cases } from '../src/domain/arbitrum-certification.cases';
import { composeStrategy, semanticWorkflowHash } from '../src/engine/strategy-engine';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { openBuilder, addCanvasStep, onV2 } from './build-entry-navigation';

function expectWorkspaceMeaning(actual: SemanticWorkflow, before: SemanticWorkflow, canonical: SemanticWorkflow) {
  // Workspace UUIDs are hash-bound product identities. Standalone MCP uses workflow-local; do not claim equal raw hashes.
  expect(actual.workflowId).toBe(before.workflowId);
  expect(actual.workflowId).not.toBe(canonical.workflowId);
  const expected = { ...canonical, workflowId: before.workflowId };
  expect(actual).toEqual(expected);
  expect(semanticWorkflowHash(actual)).toBe(semanticWorkflowHash(expected));
  expect(semanticWorkflowHash(actual)).not.toBe(semanticWorkflowHash(canonical));
}

for (const c of cases) test(c.id + ': normal Copilot proposal → Apply → matching Canvas IR/hash', async ({ page, networkGuard }) => {
  await replayProviderLogos(page); await installPassiveWallet(page, '0xa4b1'); await openBuilder(page);
  const conversation = page.getByRole('log', { name: 'Conversation' });
  await expect(conversation).toContainText('Hi FloFier!');
  await expect(page.getByLabel('Describe your flow')).toBeVisible();
  const before = JSON.parse(await readWorkflowIr(page)) as SemanticWorkflow;
  await page.locator('#mock-prompt').fill('Please ' + c.text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const answer = conversation.locator('.message.ai').last();
  await expect(answer).toContainText('Interpreted as “' + c.sentence + '”');
  await expect(answer.locator('small')).toHaveText('FLOFI COPILOT · AI');
  // BUILD-FLOFI-CONVERSATIONAL-001: the interpretation is committed at once (no Apply step) and FloFi says so.
  await expect(answer).toContainText(CHAT_COMMITTED);
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
  const composed = composeStrategy(c.strategy); expect(composed.ok).toBe(true); if (!composed.ok) throw Error(composed.code);
  const workflow = JSON.parse(await readWorkflowIr(page)) as SemanticWorkflow;
  expectWorkspaceMeaning(workflow, before, structuredClone(composed.workflow) as SemanticWorkflow);
  const card = page.locator('.build-flow-surface .composer-card').first();
  await expect(card.getByRole('img', { name: /Arbitrum.*network/ }).first()).toBeVisible();
  await expectReviewedImagesOnly(page); await assertPassiveWallet(page); networkGuard.assertClean();
});

for (const c of cases.filter(c => ['Swap', 'Native Transfer', 'Supply'].includes(c.id))) test(c.id + ': Portuguese natural Copilot reaches the same Canvas', async ({ page, networkGuard }) => {
  await replayProviderLogos(page); await installPassiveWallet(page, '0xa4b1'); await openBuilder(page);
  await expect(page.getByRole('log', { name: 'Conversation' })).toContainText('Hi FloFier!');
  const before = JSON.parse(await readWorkflowIr(page)) as SemanticWorkflow;
  await page.locator('#mock-prompt').fill('Por favor, ' + c.pt);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const answer = page.getByRole('log', { name: 'Conversation' }).locator('.message.ai').last();
  // A09 (intentional): a Portuguese request is understood and answered in Portuguese, whatever the interface language (English here); the
  // canonical sentence stays the exact grammar.
  await expect(answer).toContainText('Interpretado como “' + c.sentence + '”');
  await expect(answer).toContainText(CHAT_COMMITTED);
  const composed = composeStrategy(c.strategy); expect(composed.ok).toBe(true); if (!composed.ok) throw Error(composed.code);
  expectWorkspaceMeaning(JSON.parse(await readWorkflowIr(page)) as SemanticWorkflow, before, structuredClone(composed.workflow) as SemanticWorkflow);
  await assertPassiveWallet(page); networkGuard.assertClean();
});

// BUILD AAVE-V3-EXPANSION-001: every listed reserve of the Arbitrum Aave V3 market is authorable; WETH is no longer refused.
test('a registered non-USDC Aave reserve is authored from Chat: Please supply 1 WETH to Aave on Arbitrum', async ({ page, networkGuard }) => {
  await replayProviderLogos(page); await installPassiveWallet(page, '0xa4b1'); await openBuilder(page);
  await page.locator('#mock-prompt').fill('Please supply 1 WETH to Aave on Arbitrum'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const answer = page.getByRole('log', { name: 'Conversation' }).locator('.message.ai').last();
  await expect(answer).toContainText('Supply added to your workflow: 1 WETH'); await expect(answer).toContainText('Aave V3');
  await expect(answer).not.toContainText(/COPILOT_|ASSET_|SUPPLY_|UNISWAP_/);
  await assertPassiveWallet(page); networkGuard.assertClean();
});

for (const [text, explanation] of [
  ['Please repay all 10 USDC debt on Arbitrum', 'partial'],
  ['Provide liquidity for USDC and WETH on Arbitrum', 'maximum amounts'],
  ['Please provide 10 USDC and 0.005 WETH liquidity on Arbitrum fee 0.02%', 'registered fee tiers'],
]) test('honest refusal/clarification without a proposal: ' + text, async ({ page, networkGuard }) => {
  await replayProviderLogos(page); await installPassiveWallet(page, '0xa4b1'); await openBuilder(page);
  await page.locator('#mock-prompt').fill(text!); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const answer = page.getByRole('log', { name: 'Conversation' }).locator('.message.ai').last();
  await expect(answer).toContainText(explanation!); await expect(answer).not.toContainText(/COPILOT_|ASSET_|SUPPLY_|UNISWAP_/);
  await expect(page.getByRole('button', { name: /^Review proposed change:/ })).toHaveCount(0);
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '0');
  await assertPassiveWallet(page); networkGuard.assertClean();
});

test('the existing generic network picker offers Arbitrum and chain-bound pinned assets with its existing mark', async ({ page, networkGuard }) => {
  await replayProviderLogos(page); await installPassiveWallet(page, '0xa4b1'); await openBuilder(page);
  await addCanvasStep(page, 'swap');
  const card = page.locator('.build-flow-surface .composer-card').first();
  await card.getByRole('button', { name: 'Select destination token', exact: true }).click();
  if (await onV2(page)) {
    // V2 draws the same picker as its token dialog: the network is chosen in its "Choose network" menu and then named by its button.
    const picker = page.getByRole('dialog', { name: 'Select a token', exact: true }), chosen = picker.getByRole('button', { name: /^Choose network: / });
    await chosen.click();
    const arbitrum = picker.getByRole('menu', { name: 'Choose network', exact: true }).getByRole('menuitemradio', { name: 'Arbitrum One', exact: true });
    await expect(arbitrum).toBeVisible(); await expect(arbitrum.locator('img')).toHaveAttribute('src', '/brand/crypto/arbitrum.png');
    await arbitrum.click(); await expect(chosen).toHaveAttribute('title', 'Arbitrum One');
    for (const symbol of ['USDC', 'WETH']) await expect(picker.getByRole('group', { name: 'Common tokens', exact: true }).getByRole('button', { name: symbol, exact: true })).toHaveCount(1);
    await expect(chosen.locator('img')).toHaveAttribute('src', '/brand/crypto/arbitrum.png');
  } else {
    const networks = page.getByRole('region', { name: 'Action network picker', exact: true });
    const arbitrum = networks.getByRole('button', { name: 'Arbitrum One', exact: true });
    await expect(arbitrum).toBeVisible(); await arbitrum.click(); await expect(arbitrum).toHaveAttribute('aria-pressed', 'true');
    const picker = page.getByRole('region', { name: 'Destination token picker', exact: true });
    for (const symbol of ['USDC', 'WETH']) await expect(picker.getByRole('radio', { name: symbol, exact: true })).toHaveCount(1);
    await expect(arbitrum.locator('img')).toHaveAttribute('src', '/brand/crypto/arbitrum.png');
  }
  await expectReviewedImagesOnly(page); await assertPassiveWallet(page); networkGuard.assertClean();
});

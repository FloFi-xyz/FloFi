// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, readWorkflowIr, applyPendingProposal } from './fixtures';
import { installSupplyWallet, supplySendCount, SUPPLY_OWNER } from './supply-fixtures';
import { configureCanvasAction, configureCanvasPool } from './composer-authoring-fixtures';
import { openBuilder, openEditorSection, openPublicReviewPanel, simulationReviewPanel } from './build-entry-navigation';
import { chooseLanguage } from './app-origin';

for (const action of ['swap', 'bridge', 'supply', 'borrow', 'repay', 'withdraw', 'pool', 'lending', 'transfer']) test(`Canvas parity without Advanced action setup: ${action}`, async ({ page }) => {
  // The wallet accepts an explicit network switch (only the Robinhood Chain Testnet Send asks for one).
  await installSupplyWallet(page, { switching: 'KNOWN' }); await openBuilder(page);
  // Supply/Borrow/Repay and Supply → Borrow → Swap bind the connected owner as beneficiary: a click before the wallet's passive
  // reconnect resolves is refused ("Connect your wallet…") and creates no proposal, so wait for the connected wallet first.
  // PRODUCT-FIX-004 (test change for owner review): this harness is the mocked Supply service, which cannot simulate a swap.
  // The swap this test used to add left the panel in a transient state that it asserted before the simulation answered;
  // with capabilities answering sooner the panel settles first and the old assertions raced. The step is now the action the
  // harness does simulate, added once the wallet is connected, so the same assertions run against a settled panel.
  await expect(page.locator('.build009-wallet-info')).toHaveAttribute('title', new RegExp(SUPPLY_OWNER, 'i'));
  await expect(page.getByText('Advanced action setup', { exact: true })).toHaveCount(0);
  // UX-005: the canonical `transfer` action is presented as Send.
  await page.getByRole('button', { name: action === 'lending' ? 'Add Supply → Borrow → Swap' : action === 'transfer' ? 'Add send' : `Add ${action}`, exact: true }).click();
  const card = page.locator('.build-flow-surface .composer-card').last();
  if (action === 'transfer') {
    // P0 workflow execution: a Send applies directly on Enter (no Review/Apply proposal).
    await card.getByRole('textbox', { name: 'Source amount (ETH)', exact: true }).fill('0.000001');
    await card.getByRole('textbox', { name: 'Source amount (ETH)', exact: true }).press('Enter');
  } else if (action === 'pool') await configureCanvasPool(page);
  else if (action === 'lending') await applyPendingProposal(page);
  else await configureCanvasAction(page, '1');
  const workflow = JSON.parse(await readWorkflowIr(page));
  const types = workflow.nodes.map((node: { actionType: string }) => node.actionType);
  const expected = ({ swap: 'asset.swap.exact-input', bridge: 'asset.bridge', pool: 'asset.liquidity.position', transfer: 'asset.transfer' } as Record<string, string>)[action] ?? action;
  if (action === 'pool') expect(types.some((type: string) => type.startsWith('asset.liquidity.'))).toBe(true);
  else if (action === 'lending') expect(types).toEqual(['supply', 'borrow', 'asset.swap.exact-input']);
  else expect(types).toContain(expected);
  const primary = page.locator('.canvas-primary-action');
  // BUILD-SOLANA-TRANSFER-UX-001: a connected wallet on another network (this wallet is on Base Sepolia; Send defaults to Robinhood Chain
  // Testnet) is first asked to switch, through an explicit, non-financial owner action; then the workflow can be simulated.
  if (action === 'transfer') await primary.getByRole('button', { name: 'Switch to Robinhood Chain Testnet', exact: true }).click();
  await expect(primary.getByRole('button', { name: 'Simulate workflow', exact: true })).toBeVisible();
  expect(await supplySendCount(page)).toBe(0);
  // Adding an action grants no Review or execution authority.
  await expect(page.getByRole('button', { name: 'Authorize in wallet', exact: true })).toHaveCount(0);
});

test('normal Simulate has concise safety details and no engineering or duplicate lifecycle workspace, desktop and mobile', async ({ page }) => {
  await installSupplyWallet(page); await openBuilder(page);
  // BUILD-FLOFI-PRODUCT-FIX-004 (test change for owner review): a step this profile can simulate (its MOCKED supply harness). A Base Sepolia swap
  // is not served here; the test passed with one only while the deployment's availability answer was still on its way (it arrived ~0.5 s after the
  // assertion, behind ~37 serial server actions), and the panel then said "Simulation unavailable". With the answer now arriving at once, the step
  // must be one the profile serves, added once the wallet is connected. The panel assertions are unchanged.
  await expect(page.locator('.build009-wallet-info')).toHaveAttribute('title', new RegExp(SUPPLY_OWNER, 'i'));
  await page.getByRole('button', { name: 'Add supply', exact: true }).click(); await configureCanvasAction(page, '1');
  await page.getByRole('button', { name: 'Add supply', exact: true }).click(); await configureCanvasAction(page, '1');
  await openEditorSection(page, 'Simulate');
  // V2 UX cleanup 001 (owner-authorized): the public Review panel has no Technical details; it lists the operations as configured.
  const panel = await openPublicReviewPanel(page);
  await expect(panel.locator('.operation-summary').first()).toBeVisible();
  for (const selector of ['.review-workspace', '.simulation-technical', '.review-technical', '[data-workflow-ir]', '.observation-panel']) await expect(page.locator(selector)).toHaveCount(0);
  for (const text of ['Advanced action setup', 'Generate mocked artifacts', 'ARTIFACTS: EMPTY', 'ARTIFACTS: CURRENT', 'Base read-only observation', 'NOT EVIDENCE · NOT AN AUTHORIZATION INPUT']) await expect(page.getByText(text, { exact: true })).toHaveCount(0);
  await expect(page.locator('main pre')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /^Authorize/ })).toHaveCount(0);
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, B2) / UX-05: Simulate's ONE primary action (Simulate workflow) is in its contextual panel; the
    // footer states the status only (no action of its own); the simulated canvas carries no action.
    const graph = page.locator('.simulate-flow-surface'), footer = page.locator('footer.summary-bar'), action = simulationReviewPanel(page).locator('.simulation-panel-action');
    await expect(graph.locator('.canvas-primary-action')).toHaveCount(0);
    await expect(simulationReviewPanel(page).getByRole('button', { name: 'Simulate workflow', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Simulate workflow', exact: true })).toHaveCount(1);
    await expect(footer.locator('button[data-lifecycle-action]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^(Review operation|Continue to authorization)$/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Authorize (in wallet|workflow)$/ })).toHaveCount(0);
    // The panel re-lays itself out after a resize (beside the graph, then under it): the geometry is read once it is laid out, and every
    // bound must hold on one and the same reading (a box read mid-remount is null, never a pass).
    await expect(action).toBeVisible();
    await expect(async () => {
      const surface = await simulationReviewPanel(page).boundingBox(), button = await action.boundingBox();
      expect(surface).not.toBeNull(); expect(button).not.toBeNull();
      expect(button!.x).toBeGreaterThanOrEqual(surface!.x - 1); expect(button!.x + button!.width).toBeLessThanOrEqual(surface!.x + surface!.width + 1);
      expect(button!.y + button!.height).toBeLessThanOrEqual(surface!.y + surface!.height + 1);
    }).toPass({ timeout: 10_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.screenshot({ path: `.tmp/canvas-automation-simulate-${width}.png`, fullPage: true });
  }
});

test('engineering harness is explicitly invoked separately from the normal workspace', async ({ page }) => {
  await page.goto('/__engineering');
  await expect(page.getByText('Advanced action setup', { exact: true })).toBeVisible();
  await openEditorSection(page, 'Simulate');
  const details = page.locator('.simulation-technical'); await details.locator('> summary').click();
  await expect(page.getByRole('region', { name: 'Authorization technical details', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Generate mocked artifacts for revision/ })).toBeVisible();
  await expect(page.getByText('Base read-only observation', { exact: true })).toBeVisible();
});

for (const network of ['Robinhood Chain Testnet', 'Ethereum Sepolia']) test(`Canvas native transfer authors and edits the supported self-transfer on ${network}`, async ({ page }) => {
  await installSupplyWallet(page); await openBuilder(page);
  await page.getByRole('button', { name: 'Add send', exact: true }).click();
  const card = page.locator('.build-flow-surface .composer-card');
  await card.getByRole('button', { name: 'Select source token', exact: true }).click();
  const picker = page.getByRole('region', { name: 'Source asset picker', exact: true });
  await picker.getByRole('button', { name: network, exact: true }).click();
  await picker.getByRole('button', { name: 'Hide token picker', exact: true }).click();
  const amount = card.getByRole('textbox', { name: 'Source amount (ETH)', exact: true });
  for (const [index, value] of ['0.000001', '0.000002'].entries()) {
    await amount.fill(value); await amount.press('Enter');
    await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', String(index + 1));
    // P0 approved UX (board 16 §9): titles name the network without its chain number.
    await expect(card.getByRole('button', { name: 'Select source token', exact: true })).toHaveAttribute('title', `ETH on ${network}`);
  }
  const workflow = JSON.parse(await readWorkflowIr(page));
  const transfer = workflow.nodes.find((node: { actionType: string }) => node.actionType === 'asset.transfer');
  expect(transfer).toMatchObject({ actionType: 'asset.transfer', chainId: network === 'Ethereum Sepolia' ? 'eip155:11155111' : 'eip155:46630' });
  await card.getByRole('button', { name: 'Action settings', exact: true }).click();
  const inspector = page.getByRole('dialog', { name: 'Action settings', exact: true });
  await expect(inspector.getByRole('heading', { name: 'Send settings', exact: true })).toBeVisible();
  await expect(inspector).toContainText('Recipient: your connected owner wallet');
  await expect(page.getByText('Advanced action setup', { exact: true })).toHaveCount(0);
});

for (const action of ['swap', 'pool']) test(`Solana Devnet ${action} remains authored in the normal Canvas`, async ({ page }) => {
  await installSupplyWallet(page); await openBuilder(page);
  await page.getByRole('button', { name: `Add ${action}`, exact: true }).click();
  const card = page.locator('.build-flow-surface .composer-card');
  await card.getByRole('button', { name: 'Select source token', exact: true }).click();
  const picker = page.getByRole('region', { name: 'Source asset picker', exact: true });
  await picker.getByRole('button', { name: 'Solana Devnet', exact: true }).click();
  await picker.getByRole('button', { name: 'Hide token picker', exact: true }).click();
  await card.getByRole('textbox').first().fill('0.1');
  if (action === 'pool') await card.getByRole('textbox').nth(1).fill('2');
  // BUILD-FIX-UX-001: a swap amount applies on Enter; the Pool card keeps its own Review/Apply of the whole position.
  if (action === 'pool') {
    await card.getByRole('button', { name: 'Review', exact: true }).click();
    await card.getByRole('button', { name: 'Apply', exact: true }).click();
  } else await card.getByRole('textbox').first().press('Enter');
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
  const workflow = JSON.parse(await readWorkflowIr(page));
  const node = workflow.nodes.find((node: { actionType: string }) => node.actionType === (action === 'swap' ? 'asset.swap.exact-input' : 'asset.liquidity.concentrated'));
  expect(node.chainId).toMatch(/^solana:/);
  expect(node.actionType).toBe(action === 'swap' ? 'asset.swap.exact-input' : 'asset.liquidity.concentrated');
  await expect(page.locator('.canvas-primary-action').getByRole('button', { name: 'Simulate workflow', exact: true })).toBeVisible();
});

test('new Send authoring controls and lifecycle copy use Portuguese', async ({ page }) => {
  await installSupplyWallet(page, { switching: 'KNOWN' });
  // P0 hotfix (locale contract): the language cookie is authoritative (storage alone no longer overrides the suite's English cookie).
  await chooseLanguage(page.context(), 'PT');
  await openBuilder(page);
  await page.getByRole('button', { name: 'Adicionar envio', exact: true }).click();
  const card = page.locator('.build-flow-surface .composer-card');
  // P0 workflow execution: the Send applies directly on Enter, in Portuguese too (no "Rever alteração" / "Aplicar proposta").
  await card.getByRole('textbox', { name: 'Valor de origem (ETH)', exact: true }).fill('0.000001');
  await card.getByRole('textbox', { name: 'Valor de origem (ETH)', exact: true }).press('Enter');
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
  await expect(card.getByRole('button', { name: 'Aplicar proposta', exact: true })).toHaveCount(0);
  // The explicit network switch (the wallet is on Base Sepolia), then the lifecycle CTA, both in Portuguese.
  await expect(page.locator('.canvas-primary-action button')).toHaveText('Trocar para Robinhood Chain Testnet');
  await page.locator('.canvas-primary-action button').click();
  await expect(page.locator('.canvas-primary-action button')).toHaveText('Simular fluxo');
  expect(await supplySendCount(page)).toBe(0);
  await expect(page.getByText('Review Send change', { exact: true })).toHaveCount(0);
});
